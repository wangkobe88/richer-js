#!/usr/bin/env node
// T315：某实验里由指定腿发出的买信号（按 signalGate.legId 归因——不受点位类型「首匹配」影响：
// P24 发出的信号可能被排在前面的 unfired_low_activity / steady_trend_climb 等类型先认领，
// 按类型=early_liquidity_entry 归因会漏掉这部分成交），每信号一条瘦身记录 + fire 时刻留痕。
// 182 跑，只读：①窄列按腿过滤取清单 → ②按 id 分批取整份 metadata → 瘦身落 gzip（每行一个 json）。
// 瘦身记录键：{ id, a=token_address, sym, at=created_at, ex=executed, reason=腿标签, type=点位类型, snap, tf, fc, af, bp, gl, cheat, price, sg }
//   tf   = trendFactors（fire 时刻因子白名单快照，任何类型都有）
//   snap = pointType.snapshot（只含所归类型的判据键）
//   fc   = factorCheck 留痕：全豁免类型下 computed.arms = 「照算不拦」时正常全臂链会命中的臂、computed.reason = 首个拒因
//   gl   = gateLayer（primary = 实际首个有效拒）；af = actFrontGate；bp = 买点门摘要
// 用法：node scripts/tmp-t315-p24.cjs <expId> [legId 缺省 buy_20_24]   → logs/t315b-p24-<exp 前 8 位>.json.gz + 末行 P24_SUMMARY=
//       放在仓库外运行：cd <工作树> && RJ_ROOT=<工作树> OUT=<输出文件> node /tmp/tmp-t315-p24.cjs <expId>
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config', '.env') });
const { dbManager } = require(path.join(ROOT, 'src', 'services', 'dbManager.js'));

(async () => {
  const db = dbManager.getClient();
  const EXP = process.argv[2];
  const LEG = process.argv[3] || 'buy_20_24';
  if (!EXP) { console.error('用法：node tmp-t315-p24.cjs <expId> [legId]'); process.exit(2); }
  const OUT = process.env.OUT || path.join(ROOT, 'logs', 't315b-p24-' + EXP.slice(0, 8) + '.json.gz');
  const narrow = [];
  for (let off = 0; ; off += 1000) {
    // 键名互不重名：表列 reason（腿标签）/ legId / type
    const r = await db.from('strategy_signals')
      .select('id,token_address,token_symbol,created_at,executed,reason,metadata->signalGate->>legId,metadata->pointType->>type')
      .eq('experiment_id', EXP).eq('action', 'buy').eq('metadata->signalGate->>legId', LEG).order('id').range(off, off + 999);
    if (r.error) throw new Error('窄列：' + r.error.message);
    narrow.push(...r.data);
    if (r.data.length < 1000) break;
  }
  const full = new Map();
  for (let i = 0; i < narrow.length; i += 50) {
    const ids = narrow.slice(i, i + 50).map((x) => x.id);
    const r = await db.from('strategy_signals').select('id,metadata').in('id', ids);
    if (r.error) throw new Error('整份：' + r.error.message);
    for (const x of r.data) full.set(x.id, x.metadata);
  }
  const types = {}, unexec = {};
  let ex = 0, miss = 0;
  const lines = [];
  for (const n of narrow) {
    const md = full.get(n.id);
    if (md === undefined) { miss++; continue; }
    if (n.executed) ex++;
    types[n.type] = (types[n.type] || 0) + 1;
    const gl = md.gateLayer || null;
    const bp = md.buyPoint || null;
    const primaryCode = gl && gl.primary && gl.primary.code ? gl.primary.code : (bp && bp.status ? 'bp:' + bp.status : '(无)');
    if (!n.executed) unexec[primaryCode] = (unexec[primaryCode] || 0) + 1;
    const fc = md.factorCheck || {};
    lines.push(JSON.stringify({
      id: n.id, a: n.token_address, sym: n.token_symbol, at: n.created_at, ex: n.executed, reason: n.reason, type: n.type,
      snap: (md.pointType || {}).snapshot || null, tf: md.trendFactors || {}, price: md.price, sg: md.signalGate || null,
      fc: { pass: fc.pass, status: fc.status, reason: fc.reason, computed: fc.computed || null, rawHits: fc.rawHits || null, arms: fc.arms || null },
      af: md.actFrontGate || null, gl,
      bp: bp ? { status: bp.status, passed: bp.passed, policy: bp.policy, stuffingEqWallets: bp.stuffingEqWallets, assessment: bp.assessment } : null,
      cheat: (md.cheatCheck && md.cheatCheck.computed) || null,
    }));
  }
  const summary = { exp: EXP, leg: LEG, signals: narrow.length, executed: ex, metadataMissing: miss, tokens: new Set(narrow.map((x) => x.token_address)).size, types, unexecutedBy: unexec };
  fs.writeFileSync(OUT, zlib.gzipSync(lines.join('\n') + (lines.length ? '\n' : '')));
  console.log(JSON.stringify(summary));
  console.log('P24_SUMMARY=' + JSON.stringify(summary));
  console.log('写出 ' + OUT + ' ' + fs.statSync(OUT).size + ' 字节（gzip）');
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
