#!/usr/bin/env node
// T266 引擎 A/B 准备工具（182；worktree richer-js-t266 内用）
//   inspect                         基线实验配置 / 集合成员 / token_profiles 现状 取证
//   backup                          集合票 token_profiles 重跑前备份（logs/token-profiles-before-t266-coll.json）
//   set-tpa-config <expId> <days> [scoreThr] [ratioThr=0.3]
//                                    写实验配置 tpaGate.profileLookbackDays（jsonb 对象整体写回；把误存成字符串的 config 一并修正）；
//                                    给 scoreThr 时同时写 tpaGate.lines（门线=实验级配置 resolveTpaLines，不需要改代码）
//   show-config <expId>             读回实验 config（校验是对象而不是字符串）
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const fs = require('fs');
const { dbManager } = require('../src/services/dbManager');
const a = process.argv.slice(2);
const cmd = a[0];
const BASE = '9c4cf824-27cb-4fda-a90d-183746c46dab';   // T264 集合窗基线（T265 各臂的克隆源）
const parseCfg = (raw) => (raw != null && typeof raw === 'string' ? JSON.parse(raw) : raw);
(async () => {
  const db = dbManager.getClient();
  if (cmd === 'inspect') {
    const { data: ex } = await db.from('experiments').select('id,experiment_name,status,config').eq('id', BASE).limit(1);
    const c = parseCfg(ex[0].config);
    console.log('基线实验:', ex[0].experiment_name, ex[0].status);
    console.log('  strategyId:', c.strategyId, ' backtest:', JSON.stringify(c.backtest));
    console.log('  pointTypes:', JSON.stringify(c.pointTypes), ' sellPointTypes:', JSON.stringify(c.sellPointTypes), ' tpaGate:', JSON.stringify(c.tpaGate));
    const coll = c.backtest && c.backtest.caseCollectionId;
    const { data: ct } = await db.from('case_collection_tokens').select('token_address,sync_state').eq('collection_id', coll);
    console.log('  集合', coll, '成员票:', (ct || []).length, ' synced:', (ct || []).filter(x => x.sync_state === 'synced').length);
    const { count } = await db.from('experiment_tokens').select('id', { count: 'exact', head: true }).eq('experiment_id', BASE);
    console.log('  基线 experiment_tokens 行数:', count);
    const { data: lib } = await db.from('strategy_library').select('id,name,version').eq('name', 'trading-standard-v1').limit(1);
    console.log('  主包:', lib && lib[0] && (lib[0].name + ' v' + lib[0].version + ' ' + lib[0].id.slice(0, 8)));
    const { data: exs } = await db.from('experiments').select('id,status').in('status', ['running', 'pending', 'initializing']).limit(10);
    console.log('  运行中的实验:', (exs || []).length);
  } else if (cmd === 'backup') {
    const { data: ex } = await db.from('experiments').select('config').eq('id', BASE).limit(1);
    const coll = parseCfg(ex[0].config).backtest.caseCollectionId;
    const { data: ct } = await db.from('case_collection_tokens').select('token_address').eq('collection_id', coll);
    const toks = ct.map(x => x.token_address);
    const rows = [];
    for (let i = 0; i < toks.length; i += 50) {   // ⚠地址 .in 批 50：单次 579 地址超 URL 上限会静默返回空
      const { data, error } = await db.from('token_profiles').select('*').in('token_address', toks.slice(i, i + 50));
      if (error) throw new Error('token_profiles 备份查询失败: ' + error.message);
      rows.push(...(data || []));
    }
    const out = '/home/ubuntu/richer-js-t266/logs/token-profiles-before-t266-coll.json';
    fs.writeFileSync(out, JSON.stringify(rows));
    console.log('备份', rows.length, '行 →', out);
  } else if (cmd === 'set-tpa-config') {
    const id = a[1]; const days = Number(a[2]);
    const thr = a[3] != null ? Number(a[3]) : null;          // 缺省不写 lines（=服务缺省线 2 / 0.3）
    const rthr = a[4] != null ? Number(a[4]) : null;
    if (!id || !Number.isFinite(days)) throw new Error('用法: set-tpa-config <experimentId> <profileLookbackDays> [scoreThr] [ratioThr]');
    if (thr != null && !Number.isFinite(thr)) throw new Error('scoreThr 非法: ' + a[3]);
    if (rthr != null && !Number.isFinite(rthr)) throw new Error('ratioThr 非法: ' + a[4]);
    const { data: cur } = await db.from('experiments').select('config').eq('id', id).limit(1);
    if (!cur || !cur[0]) throw new Error('实验不存在 ' + id);
    const wasString = typeof cur[0].config === 'string';
    const c = parseCfg(cur[0].config);
    c.tpaGate = { ...(c.tpaGate || {}), profileLookbackDays: days };
    if (thr != null) c.tpaGate.lines = { scoreThr: thr, ratioThr: rthr != null ? rthr : 0.3 };
    // ★config 以 jsonb 对象整体写回（首版误用 JSON.stringify → 整份 config 存成字符串，引擎读不到 backtest 口径启动即败）
    const { data, error } = await db.from('experiments').update({ config: c }).eq('id', id).select('id,config');
    if (error) throw new Error(error.message);
    const raw = data[0].config;
    const after = parseCfg(raw);
    if (typeof raw !== 'object') throw new Error('写回后 config 仍是字符串（类型=' + typeof raw + '）');
    console.log('已写', id.slice(0, 8), (wasString ? '（原为字符串，已修正为对象）' : ''), 'tpaGate =', JSON.stringify(after.tpaGate),
      '| config 类型:', typeof raw, '| strategyId:', after.strategyId, '| caseCollectionId:', after.backtest && after.backtest.caseCollectionId);
  } else if (cmd === 'show-config') {
    const { data } = await db.from('experiments').select('id,status,config').eq('id', a[1]).limit(1);
    const raw = data[0].config;
    console.log(a[1].slice(0, 8), data[0].status, 'config 类型:', typeof raw, '| keys:', Object.keys(parseCfg(raw)).join(','));
  } else { console.error('未知子命令'); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
