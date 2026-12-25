#!/usr/bin/env node
/**
 * build-machine-wallets-roster — 从 gmgn_wallet_profiles 再生 config/rosters/machine-wallets.json
 *
 * 口径（T345 2026-12-16 用户裁定）：
 *   - 取 tags ∩ {arbitrager, sandwich_bot} 的钱包（= 原 v1 名单的同名定义；v1 的 dex_bot 在现表从未出现过，
 *     旧 609 址全部带 arbitrager 或 sandwich_bot；wash_trader 刻意不含——那 23 个 wash-only 多为 KOL/高频
 *     刷量号（token_num 中位 1208 vs 258），对倒净流无方向含义且带入噪声）。
 *   - 静态快照（FA 进程启动时 loadMachineWallets 读取；不热更，改完/重启生效；回测与实时/虚拟共用同一份）。
 *   - ⚠ machineNetBuy180 的旧臂 high_hold_machine_net_buy 已在新名单下退役（FP99/PT188）——
 *     新名单下该键高端值是正收益（全阈值域命中集净额恒为正），不要再拿旧 0.149 线直接启用。
 *
 * 用法（182 或本地小表读取均可；service key，dbManager.getClient）：
 *   node scripts/build-machine-wallets-roster.cjs              # 默认 dry-run：打印将写入的数量/差异/校验
 *   node scripts/build-machine-wallets-roster.cjs --write      # 写 config/rosters/machine-wallets.json（version+1）
 *   node scripts/build-machine-wallets-roster.cjs --write --version 2 --date 2026-12-16
 */
'use strict';
if (require.main === module) {
  const { runToolDispatch } = require('./lib/richer-tool-dispatch.cjs');
  const _dispatch = runToolDispatch({
    name: 'build-machine-wallets-roster',
    wt: require('path').join(__dirname, '..'),
    argv: process.argv.slice(2),
    rustArgs: (args) => ['build-machine-wallets-roster', ...args],
  });
  if (_dispatch.handled) process.exit(_dispatch.exitCode);
}
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config/.env') });

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return def;
  const v = process.argv[i + 1];
  return (v && !v.startsWith('--')) ? v : true;
}
const WRITE = arg('write', false) === true || arg('write', false) === 'true';
const TAGS = ['arbitrager', 'sandwich_bot'];
const ROSTER_PATH = path.join(ROOT, 'config', 'rosters', 'machine-wallets.json');
const DATE = String(arg('date', new Date().toISOString().slice(0, 10)));

function isAddr(a) { return /^0x[0-9a-f]{40}$/.test(a); }

async function main() {
  const { dbManager } = require(path.join(ROOT, 'src/services/dbManager.js'));
  const db = dbManager.getClient();
  const rows = [];
  let after = null;
  for (;;) {
    let q = db.from('gmgn_wallet_profiles').select('address,tags').order('address').limit(1000);
    if (after) q = q.gt('address', after);
    const { data, error } = await q;
    if (error) throw new Error(`gmgn_wallet_profiles 读取失败: ${error.message}`);
    if (!data || !data.length) break;
    rows.push(...data);
    after = data[data.length - 1].address;
    if (data.length < 1000) break;
  }
  const lower = (s) => String(s || '').toLowerCase();
  const wallets = [...new Set(rows
    .filter((r) => Array.isArray(r.tags) && r.tags.some((t) => TAGS.includes(t)))
    .map((r) => lower(r.address))
    .filter(Boolean))].sort();
  const bad = wallets.filter((w) => !isAddr(w));
  if (bad.length) throw new Error(`名单含非法地址 ${bad.length} 个: ${bad.slice(0, 3).join(',')}`);

  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(ROSTER_PATH, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const prevSet = new Set((prev && Array.isArray(prev.wallets) ? prev.wallets : []).map(lower));
  const added = wallets.filter((w) => !prevSet.has(w)).length;
  const removed = [...prevSet].filter((w) => !wallets.includes(w)).length;
  const version = Number(arg('version', (prev && prev.version ? prev.version : 0) + 1));
  const note = `机器钱包名单（GMGN 画像库 gmgn_wallet_profiles tags={${TAGS.join(',')}} 提取，2026-12-16 T345 更新快照；`
    + `v1=2026-11-24 609 址快照〔dex_bot/arbitrager/sandwich_bot，dex_bot 标签现表从未出现，实际=arbitrager/sandwich_bot〕；`
    + `本快照 ${DATE} 生成 ${wallets.length} 址静态快照，不含 wash_trader；winrate 中位 0.23，信号价值=吸筹流方向非钱包质量）`;
  const payload = { version, note, wallets };
  console.log(`tableRows=${rows.length} tags={${TAGS.join(',')}} wallets=${wallets.length}`
    + ` | prev=${prev ? `${prev.version} (${(prev.wallets || []).length}址)` : '无'} added=${added} removed=${removed}`);
  console.log(`note=${note}`);
  if (!WRITE) {
    console.log('[dry] 未写文件（加 --write 写入）');
    return;
  }
  fs.writeFileSync(ROSTER_PATH, JSON.stringify(payload, null, 2) + '\n');
  const back = JSON.parse(fs.readFileSync(ROSTER_PATH, 'utf8'));
  if (back.version !== version || back.wallets.length !== wallets.length) throw new Error('写回校验失败');
  console.log(`WROTE ${ROSTER_PATH} version=${back.version} wallets=${back.wallets.length}`);
}

main().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
