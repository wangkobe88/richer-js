#!/usr/bin/env node
/**
 * daily-model-update stdout 解析单测（本地零 DB 零 env）
 *
 * fixture = build-token-profiles / build-wallet-profiles 实测输出行（协议行行号见 lib/parse.js 头注）。
 * 改子进程 console.log 文案必须同步 lib/parse.js + 本 fixture——本测是协议漂移的唯一防线
 * （漂移后果：metrics 静默 null，页面显 —）。
 *
 * 运行：node test/_test_daily_parse_summary.cjs（退出码 0=全过）
 */
'use strict';

const assert = require('assert');
const { parseTokenProfileRun, parseWalletProfilesRun, parseSybilScanRun, parseSybilBuildRun } = require('../scripts/daily-model-update/lib/parse');

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}

// ── step3 fixture：协议行刻意放在输出中间（验证 ^…$ 的 /m 多行锚定，非串首）──
// 分类行格式 = 2 空格 + padEnd(16) + 1 空格 + padStart(4)（build-token-profiles.cjs :160）
const step3Out = [
  '[build-token-profiles] virtual 实验 572033ad-xxxx 处理中（sc=bsc-v2）',
  '拉取全史 ticks ...',
  'token 全集 1234',
  'ticks 456789 / 1200 token（34567ms）',
  '── 分类分布 ──',
  '  wash             123',
  '  high_mcap_wash    45',
  '  normal           900',
  '  pump_dump         66',
  '  low_activity     100',
  '写入 token_profiles 1234 行（source=offline, bsc-v2.4）',
  '完成',
].join('\n');

// ── step4 fixture：含 :164 进度行 `  upsert 200/12345`（doneM 反例锚点）──
const step4Out = [
  '[GlobalTickCache] STALE: 复用 1200000 行，增量拉取 ...',
  '[阶段1] stale 1234567 行 / 45.6 万 trader / HF(count≥3)=12345 / 89s',
  '[阶段2] HF 钱包 64 磁盘桶 spill ...',
  '[阶段3] 8901 token → 有分类行 7654（85.9%）/ 1s',
  '[阶段4] 12345 个 HF 钱包 profile / 45s',
  '  upsert 200/12345',
  '  upsert 12000/12345',
  '=== 完成 === upsert 12345 行（threshold=3 days=14）/ offline cache 已失效 / 总耗时 123s',
].join('\n');

console.log('== parseTokenProfileRun（step3）==');
check('tokens=1234（中间行 /m 锚定）', () => {
  assert.strictEqual(parseTokenProfileRun(step3Out).tokens, 1234);
});
check('ticks/tokens_with_ticks/fetch_ms', () => {
  const r = parseTokenProfileRun(step3Out);
  assert.strictEqual(r.ticks, 456789);
  assert.strictEqual(r.tokens_with_ticks, 1200);
  assert.strictEqual(r.fetch_ms, 34567);
});
check('written=1234 + classifier_version=bsc-v2.4', () => {
  const r = parseTokenProfileRun(step3Out);
  assert.strictEqual(r.written, 1234);
  assert.strictEqual(r.classifier_version, 'bsc-v2.4');
});
check('category_counts 五类全中（含 high_mcap_wash 下划线长名）', () => {
  const c = parseTokenProfileRun(step3Out).category_counts;
  assert.deepStrictEqual(c, {
    wash: 123, high_mcap_wash: 45, normal: 900, pump_dump: 66, low_activity: 100,
  });
});
check('反例：`── 分类分布 ──` 表头行不被 catRe 匹配', () => {
  const c = parseTokenProfileRun('── 分类分布 ──\n  wash   1').category_counts;
  assert.strictEqual(c['──'], undefined);
  assert.strictEqual(c.wash, 1);
});
check('反例：无缩进的分类样行（若子进程改缩进）不被匹配', () => {
  const c = parseTokenProfileRun('wash   1\n  wash   2').category_counts;
  // 无缩进行不匹配 ^ {2} 锚定；有缩进行的值不被前者污染
  assert.deepStrictEqual(c, { wash: 2 });
});
check('容错：无关输出全 null、category_counts 空', () => {
  const r = parseTokenProfileRun('完全无关的输出\n另一行');
  assert.strictEqual(r.tokens, null);
  assert.strictEqual(r.ticks, null);
  assert.strictEqual(r.written, null);
  assert.strictEqual(r.classifier_version, null);
  assert.deepStrictEqual(r.category_counts, {});
});

console.log('== parseWalletProfilesRun（step4）==');
check('cache_source=stale / rows_scanned / threshold / high_freq_found', () => {
  const r = parseWalletProfilesRun(step4Out);
  assert.strictEqual(r.cache_source, 'stale');
  assert.strictEqual(r.rows_scanned, 1234567);
  assert.strictEqual(r.threshold, 3);
  assert.strictEqual(r.high_freq_found, 12345);
});
check('tp_tokens=8901 / tp_hit=7654', () => {
  const r = parseWalletProfilesRun(step4Out);
  assert.strictEqual(r.tp_tokens, 8901);
  assert.strictEqual(r.tp_hit, 7654);
});
check('hf_profiles=12345', () => {
  assert.strictEqual(parseWalletProfilesRun(step4Out).hf_profiles, 12345);
});
check('★upserted=12345：`  upsert 200/12345` 进度行不被误认为完成行', () => {
  // doneM 靠 `=== 完成 ===` 前缀锚定；若误匹配进度行会得 200
  assert.strictEqual(parseWalletProfilesRun(step4Out).upserted, 12345);
});
check('反例：只有进度行无完成行 → upserted=null（协议漂移显式暴露）', () => {
  const out = '[阶段4] 100 个 HF 钱包 profile / 1s\n  upsert 50/100';
  assert.strictEqual(parseWalletProfilesRun(out).upserted, null);
});
check('容错：无关输出全 null（threshold 缺省 3）', () => {
  const r = parseWalletProfilesRun('无关输出');
  assert.strictEqual(r.cache_source, null);
  assert.strictEqual(r.rows_scanned, null);
  assert.strictEqual(r.high_freq_found, null);
  assert.strictEqual(r.tp_tokens, null);
  assert.strictEqual(r.hf_profiles, null);
  assert.strictEqual(r.upserted, null);
  assert.strictEqual(r.threshold, 3);
});

// ── step5 fixtures：scan-copy-trade-clusters / build-sybil-clusters 实测协议行（2026-12-22 14d 重扫）──
const sybilScanOut = [
  '[参数] days=14 minTokens=5 blockWin=5 sellWin=8 commit=false',
  '[拉取] 500000 行（内存 406887），0.5 min',
  '[拉取] 完成：DB 4494487 行 → 内存 3628398 行（362.8 万，3.8 min）',
  '[Pass1] 钱包 81167 → 活跃（>= 5 token）19895',
  '[Pass2] token 首买索引 34644，配对评估 1,573,556 次，pair 总数 827,188',
  '[缓存] pair 统计 dump → /home/ubuntu/richer-js/data/offline-cache/copy-trade-pairs.json.gz（827,188 对，12.8 MB）',
  '（dry-run：未写名单文件。矩阵选档后带参数加 --commit 重跑）',
].join('\n');

const sybilBuildOut = [
  '[警告] 无',
  'pair 缓存: 827188 条（days=14，wallets 统计 19895 个）',
  '判据模式: edgeMode=and (一档两比>=0.7 / 二档两比>=0.85)',
  '一档强边(co>=50 且 同步卖>=0.7 且 等额>=0.7): 1709 条',
  '二档强边(co>=20 且 同步卖>=0.85 且 等额>=0.85): 1206 条',
  '分发号(零买入纯卖 tokens>=50): 148 个',
  '大簇(size>=3): 250 个，钱包并集（含分发号）1388 个',
  '簇大小分布: 99:1 30:1 24:1',
  'Top10 簇:',
  '  #0 size=99 maxCo=864 pairs=340 0xaa…',
  '乌龟案探针 0x3719…: 未命中（簇可能滑出 14 天窗）',
  '已写入 /home/ubuntu/richer-js/config/rosters/sybil-clusters.json（250 簇 + 148 分发号 / 1388 钱包）',
].join('\n');

console.log('== parseSybilScanRun（step5 第一段）==');
check('DB/内存行、活跃钱包/阈值、pairs 去逗号', () => {
  const r = parseSybilScanRun(sybilScanOut);
  assert.strictEqual(r.rows_db, 4494487);
  assert.strictEqual(r.rows_memory, 3628398);
  assert.strictEqual(r.wallets_seen, 81167);
  assert.strictEqual(r.min_tokens, 5);
  assert.strictEqual(r.active_wallets, 19895);
  assert.strictEqual(r.tokens_indexed, 34644);
  assert.strictEqual(r.pair_evals, 1573556);
  assert.strictEqual(r.pairs, 827188);
  assert.strictEqual(r.cache_mb, 12.8);
});
check('容错：无关输出全 null', () => {
  const r = parseSybilScanRun('无关输出');
  assert.strictEqual(r.rows_db, null);
  assert.strictEqual(r.pairs, null);
  assert.strictEqual(r.active_wallets, null);
});

console.log('== parseSybilBuildRun（step5 第二段）==');
check('缓存/edgeMode/强边/分发号/簇/写入数', () => {
  const r = parseSybilBuildRun(sybilBuildOut);
  assert.strictEqual(r.cache_pairs, 827188);
  assert.strictEqual(r.source_days, 14);
  assert.strictEqual(r.wallets_stat_count, 19895);
  assert.strictEqual(r.edge_mode, 'and');
  assert.strictEqual(r.tier1_edges, 1709);
  assert.strictEqual(r.tier2_edges, 1206);
  assert.strictEqual(r.dist_tokens, 50);
  assert.strictEqual(r.distributors, 148);
  assert.strictEqual(r.min_size, 3);
  assert.strictEqual(r.clusters, 250);
  assert.strictEqual(r.wallets, 1388);
  assert.strictEqual(r.written_clusters, 250);
  assert.strictEqual(r.written_distributors, 148);
  assert.strictEqual(r.written_wallets, 1388);
});
check('容错：无关输出全 null', () => {
  const r = parseSybilBuildRun('无关输出');
  assert.strictEqual(r.clusters, null);
  assert.strictEqual(r.wallets, null);
  assert.strictEqual(r.edge_mode, null);
});
check('老缓存无 wallets 段也可解析（wallets_stat_count=null）', () => {
  const r = parseSybilBuildRun('pair 缓存: 10 条（days=14，wallets 统计 无（老缓存））\n判据模式: edgeMode=and');
  assert.strictEqual(r.cache_pairs, 10);
  assert.strictEqual(r.wallets_stat_count, null);
  assert.strictEqual(r.edge_mode, 'and');
});

console.log('== step5 例行接线源码锁（run-daily/lib/db/step5/README/UI）==');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const rd = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
check('db.js STEPS 含 step5 且 METRIC_KEYS 含 step5_sybil_clusters', () => {
  const s = rd('scripts/daily-model-update/lib/db.js');
  assert.ok(s.includes("const STEPS = ['step3', 'step4', 'step5'];"));
  assert.ok(s.includes("step5: 'step5_sybil_clusters'"));
});
check('run-daily.js 注册 step5 模块', () => {
  const s = rd('scripts/daily-model-update/run-daily.js');
  assert.ok(s.includes('step5: require(\'./steps/step5-update-sybil-clusters\')'));
});
check('step5 子脚本依赖过去 14 天 + AND 默认 + 自动 commit/push', () => {
  const s = rd('scripts/daily-model-update/steps/step5-update-sybil-clusters.js');
  assert.ok(s.includes('scan-copy-trade-clusters.cjs --days 14'));
  assert.ok(s.includes('build-sybil-clusters.cjs --commit'));
  assert.ok(s.includes("git('push origin main')"));
  assert.ok(s.includes('commit -m'));
  assert.ok(!s.includes('--days 30'));
});
check('build-sybil 默认 edgeMode=and（AND 双高判据）+ or 仅显式回退', () => {
  const s = rd('scripts/build-sybil-clusters.cjs');
  assert.ok(s.includes("edgeMode = 'and'"));
  assert.ok(s.includes("argStr('--edge-mode', 'and')"));
  assert.ok(s.includes("andRatio = 0.7"));
  assert.ok(s.includes("tier2AndRatio = 0.85"));
});
check('README / model-metrics 模板与前端含 step5', () => {
  assert.ok(rd('scripts/daily-model-update/README.md').includes('step5'));
  assert.ok(rd('src/web/templates/model_metrics.html').includes('step5 sybil 名单'));
  assert.ok(rd('src/web/static/js/model_metrics.js').includes('step5_sybil_clusters'));
});
check('cron wrapper 注释提到 step5（内存口径）', () => {
  assert.ok(rd('scripts/daily-model-update/cron-run-daily.sh').includes('step5'));
});

if (failed) {
  console.error(`\nFAIL: ${failed} 项未过`);
  process.exit(1);
}
console.log('\nALL PASS');
