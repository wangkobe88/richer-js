#!/usr/bin/env node
'use strict';
/**
 * M2 配套模块（TickCache / WriteBuffer / Stats / round-pnl / Hourly / parallel-plan）
 * JS oracle fixtures 录制器。零 DB 零网络。
 *
 * 用法：node scripts/rust-parity/record-m2-cache-stats-fixtures.cjs [--out <dir>] [--self-check] [--only <domain>]
 * 输出：rust/fixtures/backtest/...（每个域一文件，内含 fixtures 数组；index.json 汇总）。
 *
 * 期望值全部来自真实 JS 模块执行（require 仓库模块 + fake Supabase/tmp 目录/冻结时钟），
 * 不手算任何期望；编码沿用 scripts/rust-parity/core-fixture-codec.cjs。
 * 详见 docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md §2.11/§3.9/§4.6/§5.5。
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'backtest');
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/record-m2-cache-stats-fixtures.cjs';
const SPEC_REL = 'docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md';

const H = require('./m2-cache-stats-harness.cjs');
const { encode, decode, validateEncoded, sha256Hex, sha1Hex } = H;

const SPEC_SHA256 = sha256Hex(fs.readFileSync(path.join(ROOT, SPEC_REL)));
const SPEC_SHA_NOTE = SPEC_SHA256.startsWith('863f27e8')
  ? 'spec v2 (QA PASS) sha256=863f27e8ccc6d67cb16e1be09ec7ee63b4bf1f38f4d489f9d15723c079590dd4'
  : '任务消息引用 spec v2 sha256=863f27e8…；录制时仓库 HEAD 为 spec v2.1 sha256=663febc26694811986d71ff23180308183c043e73ea72188c98c44534b98b0ad（commit f6f7ce05：graduation hash 样例校正 + NaN 精确边界/控制字符小写 hex/DB 文本规范化澄清）。fixture 对齐当前 HEAD v2.1 并含其修正。';
const MODULE_PATHS = {
  tick_cache: 'src/trading-engine/core/BacktestTickCache.js',
  write_buffer: 'src/trading-engine/backtest/BacktestWriteBuffer.js',
  stats: 'src/web/services/ExperimentStatsService.js',
  round_pnl: 'scripts/tmp-round-pnl.cjs',
  hourly_stats: 'src/web/services/ExperimentHourlyStatsService.js',
  planner: 'scripts/lib/backtest-parallel-plan.cjs',
  engine: 'src/trading-engine/implementations/BacktestEngine.js',
  token_create_meta: 'src/trading-engine/core/token-create-meta.js',
};
const MODULE_SHA256 = Object.fromEntries(Object.entries(MODULE_PATHS).map(([k, rel]) => [k, sha256Hex(fs.readFileSync(path.join(ROOT, rel))) ]));

// ───────────────────────── TickCache 输入构造 ─────────────────────────

const T0 = Date.UTC(2026, 11, 14, 7, 50, 0);
const T1 = Date.UTC(2026, 11, 16, 7, 50, 0);
const WINDOW_SCOPE = `win-${new Date(T0).toISOString().toLowerCase().replace(/[^a-z0-9]/g, '')}_${new Date(T1).toISOString().toLowerCase().replace(/[^a-z0-9]/g, '')}`;

function synthRow(id, bn, logIdx) {
  return {
    id,
    token_address: '0xAAA',
    trade_type: 'buy',
    trader_address: '0xT',
    sender_address: '0xS',
    price_bnb: '1.25e-8',
    price_usd: '7.5e-6',
    bnb_amount: '0.01',
    token_amount: '800000',
    block_number: bn,
    block_time: '2026-12-14T07:50:00+00:00',
    tx_hash: '0x' + String(id).padStart(64, '0'),
    log_index: logIdx,
    price_outlier: false,
    platform: 'fourmeme',
    quote_token: null,
  };
}
const R1 = synthRow(1, 1000001, 1);
const R2 = synthRow(2, 1000002, 2);
const R3 = synthRow(3, 1000003, 3);
const R4 = synthRow(4, 1000004, 4);
const R5 = synthRow(5, 1000005, 5);
const R1T = JSON.stringify(R1);
const R2T = JSON.stringify(R2);
const R3T = JSON.stringify(R3);
const R4T = JSON.stringify(R4);
const R5T = JSON.stringify(R5);

function minRow(id, token, platform, extra = {}) {
  return Object.assign({ id, token_address: token, platform }, extra);
}

function buildTickCacheDefs() {
  const defs = [];

  // 1) bt.tick_cache.sample_js_base
  defs.push({
    id: 'bt.tick_cache.sample_js_base',
    op: 'tick_cache.sample_js_base',
    description: '真实存量 JS 缓存样本（case-b052ea7e.../flap.jsonl.gz + meta）逐字节字段：sha256/字节数/头尾/首尾行/meta 全字段/行 id 严格递增；另供 index.json 登记 182 large path。',
    sourceTest: 'spec §2.2.1 / §2.11 / QA §0.2',
    input: {
      path: 'data/tick-cache/backtest/case-b052ea7e-7659-4600-967a-a69faa899e63/flap.jsonl.gz',
      nHead: 3,
      nTail: 3,
    },
    notes: {
      payloadSha256Expected: '63ce944ff1e034d6c2146336ff0dc8f6e9ebaba42ea8be1991c9ff00a0e7caef',
      compressedBytesPolicy: '压缩字节允许实现不同（TC-OQ-1）；解压 payload 必须逐字节同 sha256；行文本 RawValue 透传不重序列化',
      largeFixturePath182Template: '<REMOTE_182_WT>/data/tick-cache/backtest/case-b052ea7e-7659-4600-967a-a69faa899e63/flap.jsonl.gz',
      note: 'fixture 只保存元数据+首尾 3 行，不内嵌 2.99MB 样本；完整样本通过 index.json largeFixtures 登记（绝对路径用 <REMOTE_182_WT> 占位，不写死主机路径）',
    },
  });

  // 2) bt.tick_cache.json_serialization
  const specialStr = 'quote" back\\ nl\n tab\t cr\r bs\b ff\f ctrl\u0001 vt\u000b us\u001f sep\u2028 para\u2029 中文 😀';
  defs.push({
    id: 'bt.tick_cache.json_serialization',
    op: 'tick_cache.json_serialization',
    description: 'JS JSON.stringify 数字/字符串边界（B1）：整数浮点去 .0、1e20 十进制、1e21 指数、-0→0、1e-6/1e-7、真实样本小数、控制字符小写 uXXXX、非 ASCII 原样、NaN/Infinity→null、对象键序；parse→stringify 规范化；cache MISS 写 payload 逐字节。',
    sourceTest: 'spec §2.2.1 L170-173 / §2.11 / QA §0.7',
    input: {
      stringifyCases: [
        { label: 'integers_floats', value: { a: 1.0, b: 100.0, c: 0, d: -1.5 } },
        { label: 'big_small_decimals', value: { a: 1e20, b: 1e21, c: -0.0, d: 1e-6, e: 1e-7, f: 0.000001 } },
        { label: 'real_sample_numbers', value: { price_bnb: 5.612148472697304e-9, price_usd: 0.0000044013061271390045 } },
        { label: 'nonfinite', value: { nan: NaN, inf: Infinity, ninf: -Infinity } },
        { label: 'strings_escape', value: { s: specialStr } },
        { label: 'nested_and_key_order', value: { z: 1, a: { b: [1, 2.0, 'x'], c: { d: true } }, m: null } },
        { label: 'string_numeric_rows', value: { price_bnb: '1.25e-8', price_usd: '7.5e-6', bnb_amount: '0.01', token_amount: '800000' } },
      ],
      parseStringifyCases: [
        { label: 'real_sample_first_line', line: '{"id":1320765,"token_address":"0xb6a4ee76fc04fdeae4f550fcb6cfb92ef5237777","trade_type":"buy","trader_address":"0x162eb2b988573ad43e89bbbbf0c025e3b09df503","sender_address":"0x162eb2b988573ad43e89bbbbf0c025e3b09df503","price_bnb":5.612148472697304e-9,"price_usd":0.0000044013061271390045,"bnb_amount":0.6152581620847319,"token_amount":121972173.46331687,"block_number":125626963,"block_time":"2026-10-04T06:18:12+00:00","tx_hash":"0xeeffa22f321caff7dd9dfbeb2ca8f16ef6bb6d4dde9683480f410836f2c4e895","log_index":106,"price_outlier":false,"platform":"flap","quote_token":"0x20d6015660b3fe52e6690a889b5c51f69902ce0e"}\n' },
        { label: 'postgrest_exponent_style', line: '{"id":1,"price_usd":4.4013061271390045e-06,"n":1.25e-08}\n' },
        { label: 'zero_and_negzero_tokens', line: '{"a":-0.0,"b":1.0,"c":1e+20}\n' },
      ],
      sidecarNumeric: {
        createdAtSec: 1797233860.316,
        totalSupply: 1000000000,
        launchPriceBnb: 5.612148472697304e-9,
        tsMs: 1760054400000,
        fundsBnb: 0.0000044013061271390045,
        tiny: 1e-7,
        huge: 1e21,
        negZero: -0,
      },
      cacheWrite: {
        scope: 'json-ser-scope',
        platform: 'fourmeme',
        addresses: ['0xAAA', '0xBBB'],
        columnsTag: 'id, token_address',
        rowsText: [
          '{"id":3,"price_usd":0.0000044013061271390045,"price_bnb":5.612148472697304e-9,"name":"中文😀","ctrl":"\\u0001\\u001f","negZero":-0.0,"intFloat":1.0}\n',
          '{"id":1,"price_usd":"4.4013061271390045e-06","flag":true,"quote_token":null}\n',
          '{"id":2,"price_usd":1e20,"small":1e-7,"nested":{"a":1.0,"b":4.4013061271390045e-06}}\n',
          '{"id":4,"price_usd":4.4013061271390045e-06,"n":1.25e-08}\n',
        ],
      },
    },
  });

  // 3) bt.tick_cache.synthetic_miss_stale_frozen
  defs.push({
    id: 'bt.tick_cache.synthetic_miss_stale_frozen',
    op: 'tick_cache.flows',
    description: 'spec §2.9 合成 2+2 行完整链路：乱序 MISS→排序落盘；STALE 增量走 delta 侧车（base 不动）；frozen 只读 base+delta；payload/delta 字节 sha256 + meta 全字段。',
    sourceTest: 'spec §2.9 / §2.11',
    input: {
      cases: [{
        name: 'synthetic',
        scope: 'syn-scope',
        platform: 'fourmeme',
        addresses: ['0xAAA'],
        columnsTag: null,
        includePayloadText: true,
        runs: [
          {
            name: 'miss',
            script: {
              fetchRows: [{ afterId: 0, rowsText: [R2T, R1T] }],
              probeMaxId: [],
              anchorExists: [],
            },
          },
          {
            name: 'stale',
            script: {
              fetchRows: [{ afterId: 2, rowsText: [R4T, R3T] }],
              probeMaxId: [{ value: 4 }],
              anchorExists: [],
            },
          },
          {
            name: 'frozen',
            args: { frozen: true },
            script: { fetchRows: [], probeMaxId: [], anchorExists: [] },
          },
        ],
      }],
    },
    notes: {
      specPayloadSha256: '4fcf04e723fbd02c1c08486a213d9ba2e5a4e204979e26457ff115c56bf9887c',
      specDeltaSha256: '9ec5ffb8a7b7a7ccc00dc6c966c5d462233b4a6e514d62152240311ca7002486',
      expectedPayloadBytes: 810,
      gzipBytesPolicy: 'JS oracle gzipBytes 按实际 Node 写文件记录；Rust 写侧 gzipBytes 须等于自身实际文件 size（压缩流字节不比对，TC-OQ-1）',
    },
  });

  // 4) bt.tick_cache.empty
  defs.push({
    id: 'bt.tick_cache.empty',
    op: 'tick_cache.flows',
    description: '空集：MISS fetchRows=[] → 空 base gzip + meta{0,0}；再读 probe null → FRESH 空数组（不调 anchorExists、不打日志）；frozen 读空集。',
    sourceTest: 'spec §2.9 第 2 条 / §2.11',
    input: {
      cases: [{
        name: 'empty',
        scope: 'empty-scope',
        platform: 'fourmeme',
        addresses: ['0xAAA'],
        columnsTag: null,
        includePayloadText: true,
        runs: [
          { name: 'miss_empty', script: { fetchRows: [{ afterId: 0, rowsText: [] }], probeMaxId: [], anchorExists: [] } },
          { name: 'fresh_empty', script: { fetchRows: [], probeMaxId: [{ value: null }], anchorExists: [] } },
          { name: 'frozen_empty', args: { frozen: true }, script: { fetchRows: [], probeMaxId: [], anchorExists: [] } },
        ],
      }],
    },
    notes: {
      jsOracleEmptyGzipBytes: 20,
      jsOracleEmptyGzipHex: '1f8b080000000000001303000000000000000000',
      note: 'Rust 写空 base 只需合法 gzip、解压 0 字节、CRC/ISIZE 合法、meta.gzipBytes=实际 size（20 字节仅 JS oracle）',
    },
  });

  // 5) bt.tick_cache.delta_cases
  const rawRows = [
    { id: 11, token_address: '0xRAW', trade_type: 'buy', trader_address: '0xT', sender_address: '0xS', price_bnb: 5.612148472697304e-9, price_usd: 0.0000044013061271390045, bnb_amount: 0.1, token_amount: 100, block_number: 1, block_time: '2026-12-14T07:50:01+00:00', tx_hash: '0x' + 'a'.repeat(64), log_index: 1, price_outlier: false, platform: 'fourmeme', quote_token: null },
    { id: 12, token_address: '0xRAW', trade_type: 'sell', trader_address: '0xT', sender_address: '0xS', price_bnb: 1.0, price_usd: 1e20, bnb_amount: -0.0, token_amount: 0, block_number: 2, block_time: '2026-12-14T07:50:02+00:00', tx_hash: '0x' + 'b'.repeat(64), log_index: 2, price_outlier: false, platform: 'fourmeme', quote_token: null },
    { id: 13, token_address: '0xRAW', trade_type: 'buy', trader_address: '0xT', sender_address: '0xS', price_bnb: 1e-7, price_usd: 0.000001, bnb_amount: 0.2, token_amount: 200, block_number: 3, block_time: '2026-12-14T07:50:03+00:00', tx_hash: '0x' + 'c'.repeat(64), log_index: 3, price_outlier: true, platform: 'fourmeme', quote_token: null },
    { id: 14, token_address: '0xRAW', trade_type: 'sell', trader_address: '0xT', sender_address: '0xS', price_bnb: 1e21, price_usd: 1e-6, bnb_amount: 0.3, token_amount: 300, block_number: 4, block_time: '2026-12-14T07:50:04+00:00', tx_hash: '0x' + 'd'.repeat(64), log_index: 4, price_outlier: false, platform: 'fourmeme', quote_token: null },
  ].map((r) => JSON.stringify(r));

  const deltaCases = [{
    name: 'v1_meta_old_shape',
    scope: 'v1-scope', platform: 'fourmeme', addresses: ['0xAAA'],
    runs: [
      { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
    ],
  }];
  deltaCases[0].runs.push({
    name: 'stale_from_v1',
    fileOps: [{ op: 'mutateJson', path: 'v1-scope/fourmeme.meta.json', mutate: [
      { op: 'del', path: ['baseMaxId'] }, { op: 'del', path: ['baseRows'] }, { op: 'del', path: ['deltaRows'] } ] }],
    script: { fetchRows: [{ afterId: 2, rowsText: [R3T] }], probeMaxId: [{ value: 3 }], anchorExists: [] },
  });
  deltaCases[0].runs.push({
    name: 'fresh_after_v1_delta',
    script: { fetchRows: [], probeMaxId: [{ value: null }], anchorExists: [{ value: true }] },
  });
  deltaCases.push({
    name: 'torn_tail_maxrows_and_heal',
    scope: 'torn-scope', platform: 'fourmeme', addresses: ['0xAAA'],
    runs: [
      { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
      { name: 'stale_add_two', script: { fetchRows: [{ afterId: 2, rowsText: [R4T, R3T] }], probeMaxId: [{ value: 4 }], anchorExists: [] } },
      { name: 'append_torn_then_fresh', fileOps: [{ op: 'appendText', path: 'torn-scope/fourmeme.delta.jsonl', text: '{"id":999,"torn":truncated' }],
        script: { fetchRows: [], probeMaxId: [{ value: null }], anchorExists: [{ value: true }] } },
      { name: 'stale_heals_delta', script: { fetchRows: [{ afterId: 4, rowsText: [R5T] }], probeMaxId: [{ value: 5 }], anchorExists: [] } },
    ],
  });
  deltaCases.push({
    name: 'delta_truncated_corrupt_drop_miss',
    scope: 'trunc-scope', platform: 'fourmeme', addresses: ['0xAAA'],
    runs: [
      { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
      { name: 'stale_add_two', script: { fetchRows: [{ afterId: 2, rowsText: [R3T, R4T] }], probeMaxId: [{ value: 4 }], anchorExists: [] } },
      { name: 'truncate_then_fresh', fileOps: [{ op: 'writeText', path: 'trunc-scope/fourmeme.delta.jsonl', text: R3T + '\n' }],
        script: {
          fetchRows: [{ afterId: 0, rowsText: [R1T, R2T, R3T, R4T] }],
          probeMaxId: [{ value: null }],
          anchorExists: [{ value: true }],
        } },
    ],
  });
  deltaCases.push({
    name: 'delta_missing_mismatch_drop_miss',
    scope: 'missdelta-scope', platform: 'fourmeme', addresses: ['0xAAA'],
    runs: [
      { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
      { name: 'stale_add_two', script: { fetchRows: [{ afterId: 2, rowsText: [R3T, R4T] }], probeMaxId: [{ value: 4 }], anchorExists: [] } },
      { name: 'delete_delta_then_fresh', fileOps: [{ op: 'delete', path: 'missdelta-scope/fourmeme.delta.jsonl' }],
        script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T, R3T, R4T] }], probeMaxId: [], anchorExists: [] } },
    ],
  });
  deltaCases.push({
    name: 'compaction_threshold_2',
    scope: 'compact-scope', platform: 'fourmeme', addresses: ['0xAAA'],
    includePayloadText: true,
    options: { deltaCompactionRows: 2 },
    runs: [
      { name: 'base_raw', script: { fetchRows: [{ afterId: 0, rowsText: [rawRows[0], rawRows[1]] }], probeMaxId: [], anchorExists: [] } },
      { name: 'stale_compacts', script: { fetchRows: [{ afterId: 12, rowsText: [rawRows[3], rawRows[2]] }], probeMaxId: [{ value: 14 }], anchorExists: [] } },
    ],
  });
  deltaCases.push({
    name: 'delta_write_fail_eisdir',
    scope: 'eisdir-scope', platform: 'fourmeme', addresses: ['0xAAA'],
    runs: [
      { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
      { name: 'stale_delta_write_fails', fileOps: [{ op: 'mkdir', path: 'eisdir-scope/fourmeme.delta.jsonl.<PID>.tmp' }],
        script: { fetchRows: [{ afterId: 2, rowsText: [R3T] }], probeMaxId: [{ value: 3 }], anchorExists: [] } },
    ],
  });
  defs.push({
    id: 'bt.tick_cache.delta_cases',
    op: 'tick_cache.flows',
    description: 'delta 侧车全分支：v1 旧 meta 缺省迁移并追加；撕裂尾读满即停 + STALE 自愈重写；delta 截短→损坏 drop+MISS；delta 缺失→失配 drop+MISS；压缩阈值 2 全量合并（delta 清除/meta 归零）且原始行字节跨 compaction 不变；delta 写失败 EISDIR fail-loud + meta 原状。',
    sourceTest: 'spec §2.5 / §2.9 / §2.11 / _test_backtest_tick_cache S 段',
    input: { cases: deltaCases },
  });

  // 6) bt.tick_cache.frozen_errors
  const frozenErrorCases = [
    {
      name: 'missing_data_and_meta',
      scope: 'fz-missing', platform: 'fourmeme', addresses: ['0xAAA'],
      runs: [{ name: 'frozen', args: { frozen: true }, script: { fetchRows: [], probeMaxId: [], anchorExists: [] } }],
    },
    {
      name: 'missing_base_only',
      scope: 'fz-nobase', platform: 'fourmeme', addresses: ['0xAAA'],
      runs: [
        { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
        { name: 'frozen', args: { frozen: true }, fileOps: [{ op: 'delete', path: 'fz-nobase/fourmeme.jsonl.gz' }],
          script: { fetchRows: [], probeMaxId: [], anchorExists: [] } },
      ],
    },
    {
      name: 'missing_meta_only',
      scope: 'fz-nometa', platform: 'fourmeme', addresses: ['0xAAA'],
      runs: [
        { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
        { name: 'frozen', args: { frozen: true }, fileOps: [{ op: 'delete', path: 'fz-nometa/fourmeme.meta.json' }],
          script: { fetchRows: [], probeMaxId: [], anchorExists: [] } },
      ],
    },
    {
      name: 'gzip_size_mismatch',
      scope: 'fz-size', platform: 'fourmeme', addresses: ['0xAAA'],
      runs: [
        { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
        { name: 'frozen', args: { frozen: true }, fileOps: [{ op: 'mutateJson', path: 'fz-size/fourmeme.meta.json', mutate: [{ op: 'set', path: ['gzipBytes'], value: 1 }] }],
          script: { fetchRows: [], probeMaxId: [], anchorExists: [] } },
      ],
    },
    {
      name: 'missing_gzipBytes_tc_oq_6',
      scope: 'fz-nogzipbytes', platform: 'fourmeme', addresses: ['0xAAA'],
      runs: [
        { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
        { name: 'frozen', args: { frozen: true }, fileOps: [{ op: 'mutateJson', path: 'fz-nogzipbytes/fourmeme.meta.json', mutate: [{ op: 'del', path: ['gzipBytes'] }] }],
          script: { fetchRows: [], probeMaxId: [], anchorExists: [] } },
      ],
    },
    {
      name: 'columns_tag_mismatch',
      scope: 'fz-cols', platform: 'fourmeme', addresses: ['0xAAA'], columnsTag: 'colA',
      runs: [
        { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
        { name: 'frozen', args: { frozen: true, columnsTag: 'colB' }, script: { fetchRows: [], probeMaxId: [], anchorExists: [] } },
      ],
    },
    {
      name: 'delta_missing',
      scope: 'fz-nodelta', platform: 'fourmeme', addresses: ['0xAAA'],
      runs: [
        { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
        { name: 'stale', script: { fetchRows: [{ afterId: 2, rowsText: [R3T] }], probeMaxId: [{ value: 3 }], anchorExists: [] } },
        { name: 'frozen', args: { frozen: true }, fileOps: [{ op: 'delete', path: 'fz-nodelta/fourmeme.delta.jsonl' }],
          script: { fetchRows: [], probeMaxId: [], anchorExists: [] } },
      ],
    },
    {
      name: 'base_rows_mismatch',
      scope: 'fz-baserows', platform: 'fourmeme', addresses: ['0xAAA'],
      runs: [
        { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
        { name: 'frozen', args: { frozen: true }, fileOps: [{ op: 'mutateJson', path: 'fz-baserows/fourmeme.meta.json', mutate: [
          { op: 'set', path: ['baseRows'], value: 5 }, { op: 'set', path: ['deltaRows'], value: 0 }, { op: 'set', path: ['rows'], value: 5 } ] }],
          script: { fetchRows: [], probeMaxId: [], anchorExists: [] } },
      ],
    },
    {
      name: 'total_rows_mismatch',
      scope: 'fz-totalrows', platform: 'fourmeme', addresses: ['0xAAA'],
      runs: [
        { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
        { name: 'frozen', args: { frozen: true }, fileOps: [{ op: 'mutateJson', path: 'fz-totalrows/fourmeme.meta.json', mutate: [{ op: 'set', path: ['rows'], value: 99 }] }],
          script: { fetchRows: [], probeMaxId: [], anchorExists: [] } },
      ],
    },
    {
      name: 'corrupt_gzip',
      scope: 'fz-corruptgz', platform: 'fourmeme', addresses: ['0xAAA'],
      runs: [
        { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
        { name: 'frozen', args: { frozen: true }, fileOps: [
          { op: 'writeB64', path: 'fz-corruptgz/fourmeme.jsonl.gz', b64: Buffer.from('corrupt-gz').toString('base64') },
          { op: 'mutateJson', path: 'fz-corruptgz/fourmeme.meta.json', mutate: [{ op: 'set', path: ['gzipBytes'], value: 10 }] },
        ], script: { fetchRows: [], probeMaxId: [], anchorExists: [] } },
      ],
    },
    {
      name: 'corrupt_delta_short',
      scope: 'fz-shortdelta', platform: 'fourmeme', addresses: ['0xAAA'],
      runs: [
        { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
        { name: 'stale', script: { fetchRows: [{ afterId: 2, rowsText: [R3T, R4T] }], probeMaxId: [{ value: 4 }], anchorExists: [] } },
        { name: 'frozen', args: { frozen: true }, fileOps: [{ op: 'writeText', path: 'fz-shortdelta/fourmeme.delta.jsonl', text: R3T + '\n' }],
          script: { fetchRows: [], probeMaxId: [], anchorExists: [] } },
      ],
    },
    {
      name: 'corrupt_delta_json',
      scope: 'fz-badjsondelta', platform: 'fourmeme', addresses: ['0xAAA'],
      runs: [
        { name: 'base', script: { fetchRows: [{ afterId: 0, rowsText: [R1T, R2T] }], probeMaxId: [], anchorExists: [] } },
        { name: 'stale', script: { fetchRows: [{ afterId: 2, rowsText: [R3T] }], probeMaxId: [{ value: 3 }], anchorExists: [] } },
        { name: 'frozen', args: { frozen: true }, fileOps: [{ op: 'writeText', path: 'fz-badjsondelta/fourmeme.delta.jsonl', text: '{bad json\n' }],
          script: { fetchRows: [], probeMaxId: [], anchorExists: [] } },
      ],
    },
    {
      name: 'frozen_with_force_refresh',
      scope: 'fz-mutex', platform: 'fourmeme', addresses: ['0xAAA'],
      runs: [{ name: 'frozen', args: { frozen: true, forceRefresh: true }, script: { fetchRows: [], probeMaxId: [], anchorExists: [] } }],
    },
  ];
  defs.push({
    id: 'bt.tick_cache.frozen_errors',
    op: 'tick_cache.flows',
    description: 'frozen 只读模式 fail-loud 全条：缺 base/meta、gzipBytes 失配（含缺失 TC-OQ-6）、columnsTag 不符、缺 delta、base 行数不符、总行数/元数据不自洽（meta 自洽校验先拦→不可用，见 notes）、坏 gzip、delta 截短/坏 JSON、frozen+forceRefresh 互斥；逐条错误文案 + 不删文件/不建目录。',
    sourceTest: 'spec §2.3 / §2.6 / §2.11 / _test_backtest_load_fast A',
    notes: {
      totalRowsBranchNote: 'JS _readMeta 已强制 baseRows+deltaRows===rows 且 frozen 校验 base.length===baseRows、delta 读取恰好 deltaRows 行（空行跳过），故「总行数不符」分支在合法 meta 下结构不可达；fixture total_rows_mismatch 实际命中 _readMeta 自洽拒绝 → frozen 不可用（meta=false）。Rust 应保留防御分支但不期待可达。',
    },
    input: { cases: frozenErrorCases },
  });

  // 7) bt.tick_cache.meta_invalid
  const metaInvalidCases = [
    { name: 'bad_json', kind: 'readMeta', metaText: '{bad json', columnsTag: null },
    { name: 'missing_version', kind: 'readMeta', meta: { maxId: 1, rows: 1 }, columnsTag: null },
    { name: 'wrong_version', kind: 'readMeta', meta: { version: 2, maxId: 1, rows: 1 }, columnsTag: null },
    { name: 'maxId_string', kind: 'readMeta', meta: { version: 1, maxId: '5', rows: 1 }, columnsTag: null },
    { name: 'rows_missing', kind: 'readMeta', meta: { version: 1, maxId: 1 }, columnsTag: null },
    { name: 'columns_tag_mismatch', kind: 'readMeta', meta: { version: 1, maxId: 1, rows: 1, columnsTag: 'old' }, columnsTag: 'new' },
    { name: 'columns_tag_ignored_when_arg_null', kind: 'readMeta', meta: { version: 1, maxId: 1, rows: 1, columnsTag: 'old' }, columnsTag: null },
    { name: 'delta_sum_mismatch', kind: 'readMeta', meta: { version: 1, maxId: 3, rows: 3, baseMaxId: 2, baseRows: 2, deltaRows: 2 }, columnsTag: null },
    { name: 'partial_delta_fields', kind: 'readMeta', meta: { version: 1, maxId: 2, rows: 2, baseRows: 2 }, columnsTag: null },
    { name: 'negative_delta_rows', kind: 'readMeta', meta: { version: 1, maxId: 2, rows: 2, baseMaxId: 2, baseRows: 2, deltaRows: -1 }, columnsTag: null },
    { name: 'v1_old_shape_defaults', kind: 'readMeta', meta: { version: 1, maxId: 7, rows: 4 }, columnsTag: null },
    { name: 'valid_delta_fields', kind: 'readMeta', meta: { version: 1, maxId: 9, rows: 5, gzipBytes: 20, columnsTag: 'c', baseMaxId: 7, baseRows: 4, deltaRows: 1, deltaBytes: 120 }, columnsTag: 'c' },
    { name: 'gzipBytes_missing_still_parses', kind: 'readMeta', meta: { version: 1, maxId: 1, rows: 1 }, columnsTag: null },
    {
      name: 'validate_row_ids',
      kind: 'validateRowId',
      rows: [
        { id: 1 }, { id: '5' }, { id: null }, {}, null, { id: -1 },
        { id: NaN }, { id: Infinity }, { id: -Infinity },
        { id: Number.MAX_SAFE_INTEGER + 1000 }, { id: Number.MAX_SAFE_INTEGER },
      ],
    },
    { name: 'meta_json_roundtrip', kind: 'metaJsonRoundtrip', scope: 'meta-json', filename: 'sample.json', obj: { version: 1, entries: [['0xA', { x: 1 }]], note: '中文😀', undef: undefined, negZero: -0 } },
    { name: 'meta_json_missing', kind: 'metaJsonMissing', scope: 'meta-json', filename: 'nope.json' },
    { name: 'meta_json_corrupt', kind: 'metaJsonCorrupt', scope: 'meta-json', filename: 'bad.json', text: '{bad' },
    {
      name: 'get_or_fetch_validation',
      kind: 'getOrFetchValidation',
      cases: [
        { label: 'arg_missing', arg: undefined, d: undefined },
        { label: 'arg_string', arg: undefined, d: 'x' },
        { label: 'missing_platform', arg: 'platform', value: undefined },
        { label: 'missing_source', arg: 'sourceExperimentId', value: '' },
        { label: 'missing_fetchRows', arg: 'fetchRows', value: undefined },
        { label: 'missing_probeMaxId', arg: 'probeMaxId', value: null },
        { label: 'missing_anchorExists', arg: 'anchorExists', value: 'x' },
        { label: 'frozen_force_mutex', arg: undefined, d: { sourceExperimentId: 's', platform: 'fourmeme', addresses: ['0xA'], frozen: true, forceRefresh: true } },
      ],
    },
    {
      name: 'has_clear_platform',
      kind: 'hasClear',
      scope: 'hc-scope',
      preexisting: [
        { op: 'writeText', path: 'hc-scope/fourmeme.jsonl.gz', text: 'gz' },
        { op: 'writeText', path: 'hc-scope/fourmeme.meta.json', text: '{}' },
        { op: 'writeText', path: 'hc-scope/fourmeme.delta.jsonl', text: '' },
        { op: 'writeText', path: 'hc-scope/flap.jsonl.gz', text: 'flap' },
        { op: 'writeText', path: 'hc-scope/token-meta-x.json', text: '{}' },
      ],
      steps: [
        { op: 'has', scope: 'hc-scope', platform: 'fourmeme' },
        { op: 'has', scope: 'hc-scope', platform: 'flap' },
        { op: 'has', scope: 'hc-scope', platform: 'gang' },
        { op: 'clear', scope: 'hc-scope', platform: 'fourmeme' },
        { op: 'snapshot' },
      ],
    },
    {
      name: 'clear_whole_scope',
      kind: 'hasClear',
      scope: 'hc2-scope',
      preexisting: [
        { op: 'writeText', path: 'hc2-scope/fourmeme.jsonl.gz', text: 'gz' },
        { op: 'writeText', path: 'hc2-scope/fourmeme.meta.json', text: '{}' },
        { op: 'writeText', path: 'hc2-scope/token-meta-x.json', text: '{}' },
        { op: 'writeText', path: 'other-scope/keep.jsonl.gz', text: 'keep' },
      ],
      steps: [
        { op: 'has', scope: 'hc2-scope', platform: 'fourmeme' },
        { op: 'clear', scope: 'hc2-scope' },
        { op: 'snapshot' },
        { op: 'has', scope: 'hc2-scope', platform: 'fourmeme' },
      ],
    },
  ];
  // 清理 get_or_fetch_validation 的 d 直接用 undefined 的方法调用：harness 分支 v.arg undefined 时用 v.d
  defs.push({
    id: 'bt.tick_cache.meta_invalid',
    op: 'tick_cache.helpers',
    description: 'meta 校验全分支（坏 JSON/缺 version/maxId 字符串/columnsTag/partial delta/总数不自洽/负数/v1 旧默认/gzipBytes 缺失仍可 parse）；_validateRowId 边界；readMetaJson/writeMetaJson；getOrFetch 四道入参校验与 frozen+forceRefresh 互斥；has/clear 平台级与整 scope 清理。',
    sourceTest: 'spec §2.2.3 / §2.3 / §2.8 / §2.9 / §2.11',
    input: { cases: metaInvalidCases },
  });

  // 8) bt.tick_cache.concurrent_dedup
  defs.push({
    id: 'bt.tick_cache.concurrent_dedup',
    op: 'tick_cache.concurrent_dedup',
    description: '同 key 并发 getOrFetch 共享同一 Promise/结果对象引用（fetch 只调一次；后到参数 addresses/columnsTag 被忽略 TC-OQ-3）；完成后 _pendingWrites 清空。',
    sourceTest: 'spec §2.3 / §2.13 TC-OQ-3 / _test_backtest_tick_cache M',
    input: {
      scope: 'dedup-scope',
      platform: 'fourmeme',
      call1: { addresses: ['0xA'], columnsTag: 'col1', rowsText: [R1T, R2T], probeValue: 2 },
      call2: { addresses: ['0xB', '0xC'], columnsTag: 'col2', rowsText: [R5T], probeValue: 9 },
    },
  });

  // 9) bt.tick_cache.probe_shapes
  const pRows40 = Array.from({ length: 40 }, (_, i) => minRow(i + 1, '0xA', 'fourmeme'));
  const addr60 = Array.from({ length: 60 }, (_, i) => '0xA' + String(i).padStart(2, '0'));
  const rows60 = [
    minRow(10, addr60[10], 'fourmeme'),
    minRow(55, addr60[55], 'fourmeme'),
  ];
  const rows1200A = Array.from({ length: 1200 }, (_, i) => minRow(i + 1, '0xA', 'fourmeme'));
  const rows600Each = [
    ...Array.from({ length: 600 }, (_, i) => minRow(i + 1, '0xA', 'fourmeme')),
    ...Array.from({ length: 600 }, (_, i) => minRow(i + 601, '0xB', 'fourmeme')),
  ];
  const probeCases = [
    { name: 'probe_anchored', method: 'probeIncrementalTickId', rows: [minRow(1, '0xA', 'fourmeme'), minRow(5, '0xA', 'fourmeme')], addresses: ['0xA'], platform: 'fourmeme', afterId: 2 },
    { name: 'probe_unanchored', method: 'probeIncrementalTickId', rows: [minRow(1, '0xA', 'fourmeme'), minRow(5, '0xA', 'fourmeme')], addresses: ['0xA'], platform: 'fourmeme', afterId: 0 },
    { name: 'probe_no_rows', method: 'probeIncrementalTickId', rows: [minRow(1, '0xA', 'fourmeme')], addresses: ['0xA'], platform: 'fourmeme', afterId: 1 },
    { name: 'probe_empty_addresses', method: 'probeIncrementalTickId', rows: [], addresses: [], platform: 'fourmeme', afterId: 0 },
    { name: 'probe_two_chunks_60addr', method: 'probeIncrementalTickId', rows: rows60, addresses: addr60, platform: 'fourmeme', afterId: 0 },
    {
      name: 'probe_fail_3_attempts', method: 'probeIncrementalTickId', rows: [minRow(1, '0xA', 'fourmeme')], addresses: ['0xA'], platform: 'fourmeme', afterId: 0,
      failRules: [{ kind: 'probe', times: 3, mode: 'error', error: { message: 'probe timeout' } }],
    },
    { name: 'anchor_exists_true', method: 'anchorRowExists', rows: [minRow(5, '0xA', 'fourmeme')], id: 5 },
    { name: 'anchor_exists_false', method: 'anchorRowExists', rows: [minRow(5, '0xA', 'fourmeme')], id: 6 },
    { name: 'anchor_exists_error', method: 'anchorRowExists', rows: [minRow(5, '0xA', 'fourmeme')], id: 5, failRules: [{ kind: 'anchor', times: 1, mode: 'error', error: { message: 'anchor boom' } }] },
    { name: 'head_tick_id', method: 'fetchHeadTickId', rows: [minRow(1, '0xA', 'fourmeme'), minRow(3, '0xA', 'fourmeme')] },
    { name: 'head_tick_id_empty', method: 'fetchHeadTickId', rows: [] },
    { name: 'head_tick_id_fail_3_attempts', method: 'fetchHeadTickId', rows: [minRow(1, '0xA', 'fourmeme')], failRules: [{ kind: 'head', times: 3, mode: 'error', error: { message: 'head timeout' } }] },
    { name: 'fetch_small_40', method: 'fetchPlatformTicksRows', rows: pRows40, addresses: ['0xA'], platform: 'fourmeme', afterId: 0, priorRowCount: 0 },
    { name: 'fetch_afterId_5', method: 'fetchPlatformTicksRows', rows: Array.from({ length: 10 }, (_, i) => minRow(i + 1, '0xA', 'fourmeme')), addresses: ['0xA'], platform: 'fourmeme', afterId: 5, priorRowCount: 0 },
    {
      name: 'fetch_head_anchor_closed', method: 'fetchPlatformTicksRows', rows: pRows40, addresses: ['0xA'], platform: 'fourmeme', afterId: 0, priorRowCount: 0,
      injectRowOnFirstCount: minRow(41, '0xA', 'fourmeme'),
    },
    { name: 'fetch_count_gt_1000_split', method: 'fetchPlatformTicksRows', rows: rows600Each, addresses: ['0xA', '0xB'], platform: 'fourmeme', afterId: 0, priorRowCount: 0 },
    { name: 'fetch_single_token_keyset', method: 'fetchPlatformTicksRows', rows: rows1200A, addresses: ['0xA'], platform: 'fourmeme', afterId: 0, priorRowCount: 0 },
    {
      name: 'fetch_count_mismatch_single', method: 'fetchPlatformTicksRows', rows: Array.from({ length: 30 }, (_, i) => minRow(i + 1, '0xA', 'fourmeme')),
      addresses: ['0xA'], platform: 'fourmeme', afterId: 0, priorRowCount: 0, countPad: 3,
    },
    {
      name: 'fetch_count_mismatch_two_tokens', method: 'fetchPlatformTicksRows',
      rows: [...Array.from({ length: 10 }, (_, i) => minRow(i + 1, '0xA', 'fourmeme')), ...Array.from({ length: 10 }, (_, i) => minRow(i + 11, '0xB', 'fourmeme'))],
      addresses: ['0xA', '0xB'], platform: 'fourmeme', afterId: 0, priorRowCount: 0, countPad: 3,
    },
    { name: 'fetch_max_tick_rows', method: 'fetchPlatformTicksRows', rows: pRows40, addresses: ['0xA'], platform: 'fourmeme', afterId: 0, priorRowCount: 0, maxTickRows: 10 },
    {
      name: 'fetch_count_null', method: 'fetchPlatformTicksRows', rows: pRows40.slice(0, 5), addresses: ['0xA'], platform: 'fourmeme', afterId: 0, priorRowCount: 0,
      failRules: [{ kind: 'count', times: 1, mode: 'countNull', error: { message: 'unused' } }],
    },
    {
      name: 'fetch_count_fail_3_attempts', method: 'fetchPlatformTicksRows', rows: pRows40.slice(0, 5), addresses: ['0xA'], platform: 'fourmeme', afterId: 0, priorRowCount: 0,
      failRules: [{ kind: 'count', times: 3, mode: 'error', error: { message: 'count timeout' } }],
    },
    {
      name: 'fetch_keyset_fail_3_attempts', method: 'fetchPlatformTicksRows', rows: rows1200A.slice(0, 1005), addresses: ['0xA'], platform: 'fourmeme', afterId: 0, priorRowCount: 0,
      failRules: [{ kind: 'keyset', times: 3, mode: 'error', error: { message: 'keyset timeout' } }],
    },
    {
      name: 'fetch_case_channel_collection_id', method: 'fetchPlatformTicksRows',
      rows: Array.from({ length: 5 }, (_, i) => minRow(i + 1, '0xA', 'fourmeme', { collection_id: 'COLL-1' })),
      addresses: ['0xA'], platform: 'fourmeme', afterId: 0, priorRowCount: 0, caseCollectionId: 'COLL-1',
    },
  ];
  defs.push({
    id: 'bt.tick_cache.probe_shapes',
    op: 'tick_cache.probe_shapes',
    description: '引擎装载查询形状与故障注入：anchored/un-anchored 探针（无 ORDER BY）、锚行核验、headAnchor 闭区间（装载中途新写入不进本批）、count≤1000 一次拉全、count>1000 拆半、单 token keyset 分页+对账、count 失配 fail-loud、maxTickRows 抛错（非截断）、count null 形状异常、探针/head/count/keyset 失败最多尝试 3 次=1初试+2重试（timerDelays [1000,1000]）、Case 通道 collection_id 注入。',
    sourceTest: 'spec §2.4 / §2.11 / _test_backtest_tick_cache Q/R 段',
    input: { cases: probeCases },
  });

  // 10) bt.tick_cache.engine_load
  const engRows = [];
  let eid = 1;
  function engRow(token, platform, tsMs, extra = {}) {
    const id = eid++;
    return Object.assign({
      id,
      token_address: token,
      trade_type: id % 2 ? 'buy' : 'sell',
      trader_address: '0xtrader' + id,
      sender_address: id % 3 === 0 ? null : '0xsender' + id,
      price_bnb: 0.000001 * id,
      price_usd: 0.0007 * id,
      bnb_amount: 0.05 * id,
      token_amount: 1000 * id,
      block_number: 5000000 - id, // 故意与 id 反向，验证链序排序
      block_time: new Date(tsMs).toISOString(),
      tx_hash: '0x' + String(id).padStart(64, '0'),
      log_index: (id % 4) + 1,
      price_outlier: id % 5 === 0,
      platform,
      quote_token: platform === 'flap' && id % 4 === 0 ? '0xquote' : null,
    }, extra);
  }
  // id 1..20，链序按 block_number 升序 = id 倒序；时间在窗内/窗外混合
  for (let i = 1; i <= 20; i++) {
    const platform = i % 2 === 0 ? 'flap' : 'fourmeme';
    const token = i <= 10 ? '0xaaa' : '0xbbb';
    const tsMs = T0 + (i - 1) * 600000; // 每 10min 一行，第 20 行 = T0+114min
    engRows.push(engRow(token, platform, tsMs));
  }
  // 额外：sender null / quote_token 行已在生成器里
  const engCases = [
    {
      name: 'direct_both_platform_chain_order_window_strip',
      platforms: ['fourmeme', 'flap'],
      addresses: ['0xaaa', '0xbbb'],
      sourceExperimentId: 'exp-src',
      startTimeFilter: T0 + 600000,
      endTimeFilter: T0 + 1800000,
      tokenAddressFilter: null,
      backtestConfig: { sourceExperimentId: 'exp-src', cacheEnabled: false, stripSenderAddress: true },
      rows: engRows,
      phases: [{ name: 'direct' }],
    },
    {
      name: 'warm_then_frozen_token_filter',
      platforms: ['fourmeme', 'flap'],
      addresses: ['0xaaa', '0xbbb'],
      sourceExperimentId: 'exp-src',
      startTimeFilter: null,
      endTimeFilter: null,
      tokenAddressFilter: ['0xaaa'],
      backtestConfig: { sourceExperimentId: 'exp-src' },
      rows: engRows,
      phases: [{ name: 'warm' }, { name: 'frozen', frozen: true }],
    },
    {
      name: 'warm_then_env_frozen',
      platforms: ['fourmeme'],
      addresses: ['0xaaa', '0xbbb'],
      sourceExperimentId: null,
      tickCacheScopeKey: WINDOW_SCOPE,
      startTimeFilter: T0,
      endTimeFilter: T1,
      tokenAddressFilter: null,
      backtestConfig: {},
      rows: engRows.filter((r) => r.platform === 'fourmeme'),
      phases: [{ name: 'warm' }, { name: 'env_frozen', envFrozen: true }],
    },
    {
      name: 'frozen_and_cacheEnabled_false_mutex',
      platforms: ['fourmeme'],
      addresses: ['0xaaa'],
      sourceExperimentId: 'exp-src',
      backtestConfig: { sourceExperimentId: 'exp-src', cacheEnabled: false, frozenTickCache: true },
      rows: engRows.filter((r) => r.platform === 'fourmeme'),
      phases: [{ name: 'mutex' }],
    },
    {
      name: 'constructor_mutex_frozen_and_forceRefresh',
      platforms: ['fourmeme'],
      addresses: ['0xaaa'],
      sourceExperimentId: 'exp-src',
      backtestConfig: { cacheEnabled: true, frozenTickCache: true, forceRefreshCache: true },
      rows: engRows.filter((r) => r.platform === 'fourmeme'),
      phases: [{ name: 'mutex' }],
    },
  ];
  defs.push({
    id: 'bt.tick_cache.engine_load',
    op: 'tick_cache.engine_load',
    description: '引擎装载接缝：cacheEnabled=false 直拉（双平台并行、链序排序、闭区间时间窗过滤、stripSenderAddress、quote_token 透传）；缓存 warm→frozen 共享快照 + tokenAddressFilter 二次过滤 + processedDataPoints 不双计；窗口 scope 通道 env BACKTEST_TICK_CACHE_FROZEN=1；构造期缓存互斥（frozenTickCache ∧ cacheEnabled=false / forceRefreshCache=true）用真实 BacktestEngine 构造守卫源码求值 fail-fast，logs/queries/artifacts 全空。',
    sourceTest: 'spec §2.7 / §2.6 / §2.11 B8 / _test_backtest_load_fast D',
    notes: {
      ordering: '双平台并行装载的日志/查询完成序依赖磁盘 I/O 完成序（JS 真实并发不可确定）——fixture 对 logs 各数组与 queries 数组排序后记录（内容取自真实 JS 执行）；ticks 已由 _loadWssTicks chain-order 排序确定。',
      constructorMutex: 'constructor_mutex_frozen_and_forceRefresh 的 error 来自 BacktestEngine.js 构造函数守卫源码块（new Function 执行，非手写文案）；Rust load_wss_ticks 构造期互斥须同文案且不触 I/O。',
    },
    input: { cases: engCases },
  });

  // ── bt.tick_cache.sidecars（token-meta + graduation）──
  const tmDatasetNormal = [
    {
      id: 1, token_address: '0xB', platform: 'fourmeme', block_time: new Date(T0 + 5000).toISOString(),
      payload: { symbol: 'B', name: 'B name', creator: '0xcB', totalSupply: '1000000', gradAmtBnb: '20', txHash: '0xtB', launchPriceBnb: 1e-8 },
    },
    {
      id: 2, token_address: '0xA', platform: 'fourmeme', block_time: new Date(T0 + 9000).toISOString(),
      payload: { symbol: 'A-late', name: 'A late', creator: '0xcA', totalSupply: 500000, gradAmtBnb: 0, launchPriceBnb: '1e-8', txHash: '0xtA' },
    },
    {
      id: 3, token_address: '0xA', platform: 'fourmeme', block_time: new Date(T0 + 7000).toISOString(),
      payload: { symbol: 'A-early', name: 'A early', creator: '0xcA2', totalSupply: 700000, gradAmtBnb: '12.5', txHash: '0xtA2', launchPriceBnb: 2.5e-8 },
    },
    {
      id: 4, token_address: '0xC', platform: 'fourmeme', block_time: '2026-12-15T99:99:99Z',
      payload: { symbol: 'C', name: 'C', totalSupply: 123, gradAmtBnb: -5, txHash: '', launchPriceBnb: 3e-9 },
    },
    {
      id: 5, token_address: '0xS', platform: 'fourmeme', block_time: new Date(T0 + 8000).toISOString(),
      payload: { symbol: 'S-four', name: 'S4', creator: '0xcS', totalSupply: 1, gradAmtBnb: 5, txHash: '0xtS' },
    },
    {
      id: 6, token_address: '0xS', platform: 'flap', block_time: new Date(T0 + 8500).toISOString(),
      payload: { symbol: 'S-flap', name: 'Sf', creator: '0xcSf', launchPriceBnb: 4e-9, gradAmtBnb: 7 },
    },
    {
      id: 7, token_address: '0xF', platform: 'flap', block_time: new Date(T0 + 12000).toISOString(),
      payload: { symbol: 'F', name: 'F', creator: '0xcF' },
    },
  ];
  const tmInput = {
    cases: [
      {
        name: 'normal_both_duplicates_then_frozen',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme', 'flap'],
        phases: [
          { name: 'normal', dataset: { tokenCreate: tmDatasetNormal } },
          { name: 'frozen', frozen: true, dataset: { tokenCreate: [] } },
        ],
      },
      {
        name: 'duplicate_equal_block_time_keeps_first',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        phases: [{
          name: 'normal',
          dataset: {
            tokenCreate: [
              { id: 1, token_address: '0xX', platform: 'fourmeme', block_time: new Date(T0 + 1000).toISOString(), payload: { symbol: 'FIRST', name: 'F1', creator: '0xc1', totalSupply: 1 } },
              { id: 2, token_address: '0xX', platform: 'fourmeme', block_time: new Date(T0 + 1000).toISOString(), payload: { symbol: 'SECOND', name: 'F2', creator: '0xc2', totalSupply: 2 } },
            ],
          },
        }],
      },
      {
        name: 'gang_total_supply_constant',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['gang'],
        phases: [{
          name: 'normal',
          dataset: {
            tokenCreate: [
              { id: 1, token_address: '0xG', platform: 'gang', block_time: new Date(T0 + 1000).toISOString(), payload: { symbol: 'G', name: 'G', creator: '0xcG', totalSupply: 42, gradAmtBnb: 15, txHash: '0xtG' } },
            ],
          },
        }],
      },
      {
        name: 'empty_window_then_frozen',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['flap'],
        phases: [
          { name: 'normal', dataset: { tokenCreate: [] } },
          { name: 'frozen', frozen: true, dataset: { tokenCreate: [] } },
        ],
      },
      {
        name: 'retry_three_attempts',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        phases: [{
          name: 'normal',
          dataset: { tokenCreate: [tmDatasetNormal[0]] },
          script: { rules: [{ kind: 'tokenCreate', platform: 'fourmeme', times: 2, mode: 'error', error: { message: 'token create boom' } }] },
        }],
      },
      {
        name: 'retry_exhausted',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        phases: [{
          name: 'normal',
          dataset: { tokenCreate: [tmDatasetNormal[0]] },
          script: { rules: [{ kind: 'tokenCreate', platform: 'fourmeme', times: 3, mode: 'error', error: { message: 'token create boom' } }] },
        }],
      },
      {
        name: 'count_null',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        phases: [{
          name: 'normal',
          dataset: { tokenCreate: [tmDatasetNormal[0]] },
          script: { countNull: true },
        }],
      },
      {
        name: 'count_mismatch',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        phases: [{
          name: 'normal',
          dataset: { tokenCreate: [tmDatasetNormal[0]] },
          script: { countPad: 2 },
        }],
      },
      {
        name: 'bisection_count_gt_1000',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        phases: [{
          name: 'normal_summary',
          summaryOnly: true,
          dataset: {
            tokenCreateGenerator: { count: 1001, platform: 'fourmeme', startMs: T0, endMs: T1, prefix: '0xbulk', startId: 1 },
          },
        }],
      },
      {
        name: 'source_experiment_channel_no_sidecar',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'], sourceExperimentId: 'src-1',
        phases: [{
          name: 'normal',
          dataset: { tokenCreate: [tmDatasetNormal[0]] },
        }],
      },
      {
        name: 'frozen_missing',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        phases: [{ name: 'frozen', frozen: true, dataset: { tokenCreate: [] } }],
      },
      {
        name: 'frozen_corrupt',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        phases: [{ name: 'frozen', frozen: true, dataset: { tokenCreate: [] }, preSidecarSpec: { rawText: '{bad json' } }],
      },
      {
        name: 'frozen_shape_mutations',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        phases: [
          { name: 'warm', dataset: { tokenCreate: [tmDatasetNormal[0]] } },
          { name: 'frozen_version_wrong', frozen: true, preSidecarSpec: { baseFromExisting: true, mutate: [{ op: 'set', path: ['version'], value: 2 }] } },
          { name: 'restore_and_frozen_scope_wrong', frozen: true, preSidecarSpec: { baseFromExisting: true, mutate: [{ op: 'set', path: ['version'], value: 1 }, { op: 'set', path: ['scopeKey'], value: 'WRONG' }] } },
          { name: 'frozen_platformKey_wrong', frozen: true, preSidecarSpec: { baseFromExisting: true, mutate: [{ op: 'set', path: ['scopeKey'], value: WINDOW_SCOPE }, { op: 'set', path: ['platformKey'], value: 'flap' }] } },
          { name: 'frozen_startMs_wrong', frozen: true, preSidecarSpec: { baseFromExisting: true, mutate: [{ op: 'set', path: ['platformKey'], value: 'fourmeme' }, { op: 'set', path: ['startMs'], value: T0 - 1 }] } },
          { name: 'frozen_endMs_wrong', frozen: true, preSidecarSpec: { baseFromExisting: true, mutate: [{ op: 'set', path: ['startMs'], value: T0 }, { op: 'set', path: ['endMs'], value: T1 + 1 }] } },
          { name: 'frozen_entries_not_array', frozen: true, preSidecarSpec: { baseFromExisting: true, mutate: [{ op: 'set', path: ['endMs'], value: T1 }, { op: 'set', path: ['entries'], value: {} }] } },
          { name: 'frozen_platformCounts_missing', frozen: true, preSidecarSpec: { baseFromExisting: true, mutate: [{ op: 'set', path: ['entries'], value: [] }, { op: 'del', path: ['platformCounts'] }] } },
          { name: 'frozen_platform_count_missing_key', frozen: true, preSidecarSpec: { baseFromExisting: true, mutate: [{ op: 'set', path: ['platformCounts'], value: { flap: 0 } }] } },
        ],
      },
      {
        name: 'frozen_entry_invalid_shapes',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        phases: [
          { name: 'warm', dataset: { tokenCreate: [tmDatasetNormal[0]] } },
          { name: 'entry_not_array', frozen: true, preSidecarSpec: { baseFromExisting: true, mutate: [{ op: 'set', path: ['entries'], value: [{ not: 'array' }] }] } },
          { name: 'entry_len_not_2', frozen: true, preSidecarSpec: { baseFromExisting: true, mutate: [{ op: 'set', path: ['entries'], value: [['0xA', {}, 'extra']] }] } },
          { name: 'entry1_null', frozen: true, preSidecarSpec: { baseFromExisting: true, mutate: [{ op: 'set', path: ['entries'], value: [['0xA', null]] }] } },
          { name: 'entry1_number', frozen: true, preSidecarSpec: { baseFromExisting: true, mutate: [{ op: 'set', path: ['entries'], value: [['0xA', 5]] }] } },
        ],
      },
      {
        name: 'hash_name_spec_sample',
        scopeKey: 'win-20261010t000000000z_20261012t000000000z', startMs: 1791590400000, endMs: 1791763200000, platforms: ['fourmeme', 'flap'],
        phases: [{ name: 'normal', dataset: { tokenCreate: [] } }],
      },
      {
        name: 'frozen_entry0_non_string_valid',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        phases: [
          { name: 'warm', dataset: { tokenCreate: [tmDatasetNormal[0]] } },
          {
            name: 'frozen', frozen: true,
            preSidecarSpec: {
              baseFromExisting: true,
              mutate: [
                { op: 'set', path: ['platformCounts'], value: { fourmeme: 5 } },
                { op: 'set', path: ['entries'], value: [
                  [42, { symbol: 'num', name: 'N', platform: 'fourmeme', createdAtSec: 1, totalSupply: 1, creator: null, graduationThresholdBnb: null, createTxHash: null, launchPriceBnb: null }],
                  [null, { symbol: 'nil', name: 'N', platform: 'fourmeme', createdAtSec: 2, totalSupply: 1, creator: null, graduationThresholdBnb: null, createTxHash: null, launchPriceBnb: null }],
                  [{ a: 1 }, { symbol: 'obj', name: 'N', platform: 'fourmeme', createdAtSec: 3, totalSupply: 1, creator: null, graduationThresholdBnb: null, createTxHash: null, launchPriceBnb: null }],
                  ['0xA', { symbol: 'first', name: 'N', platform: 'fourmeme', createdAtSec: 4, totalSupply: 1, creator: null, graduationThresholdBnb: null, createTxHash: null, launchPriceBnb: null }],
                  ['0xA', { symbol: 'second', name: 'N', platform: 'fourmeme', createdAtSec: 5, totalSupply: 1, creator: null, graduationThresholdBnb: null, createTxHash: null, launchPriceBnb: null }],
                ] },
              ],
            },
          },
        ],
      },
    ],
  };

  const gradAddresses60 = Array.from({ length: 60 }, (_, i) => '0xT' + String(i).padStart(2, '0'));
  const gradDatasetNormal = [
    { token_address: '0xT00', payload: { blockTimeMs: T0 + 5000, fundsBnb: 15.2, quoteToken: null }, block_time: new Date(T0 + 5000).toISOString() },
    { token_address: '0xT55', payload: { blockTimeMs: T0 + 5000, fundsBnb: 0, quoteToken: '' }, block_time: new Date(T0 + 5000).toISOString() },
    { token_address: '0xT01', payload: { fundsBnb: '3.5', quoteToken: '0xQ' }, block_time: new Date(T0 + 3000).toISOString() },
    { token_address: '0xT02', payload: { fundsBnb: 1 }, block_time: null },
    { token_address: '0xT03', payload: { blockTimeMs: T0, fundsBnb: 1 }, block_time: new Date(T0).toISOString() },
    { token_address: '0xT04', payload: { blockTimeMs: T1, fundsBnb: 2 }, block_time: new Date(T1).toISOString() },
    { token_address: '0xT05', payload: { blockTimeMs: T0 - 1, fundsBnb: 1 }, block_time: new Date(T0 - 1).toISOString() },
    { token_address: '0xT06', payload: { blockTimeMs: T1 + 1, fundsBnb: 1 }, block_time: new Date(T1 + 1).toISOString() },
    { token_address: '0xT07', payload: { blockTimeMs: T0 + 5000, fundsBnb: -2, quoteToken: 0 }, block_time: new Date(T0 + 5000).toISOString() },
    { token_address: '0xT08', payload: { blockTimeMs: T0 + 5000, fundsBnb: '', quoteToken: null }, block_time: new Date(T0 + 5000).toISOString() },
  ];
  const gradInput = {
    cases: [
      {
        name: 'normal_batch50_fields_then_frozen',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme', 'flap'],
        tokenMetaAddresses: gradAddresses60,
        phases: [
          { name: 'normal', dataset: { graduation: gradDatasetNormal } },
          { name: 'frozen', frozen: true, dataset: { graduation: [] } },
        ],
      },
      {
        name: 'retry_three_attempts',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        tokenMetaAddresses: ['0xA'],
        phases: [{
          name: 'normal',
          dataset: { graduation: [{ token_address: '0xA', payload: { blockTimeMs: T0 + 1000, fundsBnb: 1 }, block_time: new Date(T0 + 1000).toISOString() }] },
          script: { rules: [{ kind: 'graduation', times: 2, mode: 'error', error: { message: 'grad query boom' } }] },
        }],
      },
      {
        name: 'retry_exhausted',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        tokenMetaAddresses: ['0xA'],
        phases: [{
          name: 'normal',
          dataset: { graduation: [] },
          script: { rules: [{ kind: 'graduation', times: 3, mode: 'error', error: { message: 'grad query boom' } }] },
        }],
      },
      {
        name: 'case_channel_events_and_collection_id',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'], caseCollectionId: 'COLL-X',
        tokenMetaAddresses: ['0xA', '0xB'],
        phases: [{
          name: 'normal',
          dataset: { graduation: [{ token_address: '0xA', payload: { blockTimeMs: T0 + 1000, fundsBnb: 5 }, block_time: new Date(T0 + 1000).toISOString() }] },
        }],
      },
      {
        name: 'case_channel_retry_exhausted_message_wss_events',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'], caseCollectionId: 'COLL-X',
        tokenMetaAddresses: ['0xA'],
        phases: [{
          name: 'normal',
          dataset: { graduation: [] },
          script: { rules: [{ kind: 'graduation', times: 3, mode: 'error', error: { message: 'case grad boom' } }] },
        }],
      },
      {
        name: 'source_experiment_channel_no_sidecar',
        scopeKey: null, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        tokenMetaAddresses: ['0xA'],
        phases: [{
          name: 'normal',
          dataset: { graduation: [{ token_address: '0xA', payload: { blockTimeMs: T0 + 1000, fundsBnb: 1 }, block_time: new Date(T0 + 1000).toISOString() }] },
        }],
      },
      {
        name: 'frozen_missing',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        tokenMetaAddresses: ['0xA'],
        phases: [{ name: 'frozen', frozen: true, dataset: { graduation: [] } }],
      },
      {
        name: 'frozen_corrupt',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        tokenMetaAddresses: ['0xA'],
        phases: [{ name: 'frozen', frozen: true, dataset: { graduation: [] }, preSidecarSpec: { rawText: '{bad json' } }],
      },
      (() => {
        const addrDigestA = H.sha1Hex('0xA');
        const baseGrad = (over = {}) => Object.assign({
          version: 1,
          scopeKey: WINDOW_SCOPE,
          platformKey: 'fourmeme',
          startMs: T0,
          endMs: T1,
          addrDigest: addrDigestA,
          savedAt: '2026-12-24T08:37:40.316Z',
          events: [{ token: '0xA', tsMs: T0 + 1000, fundsBnb: 1, quoteToken: null }],
        }, over);
        const mk = (name, over) => ({
          name, frozen: true, dataset: { graduation: [] },
          preSidecarSpec: { base: baseGrad(over) },
        });
        return {
          name: 'frozen_shape_entry_and_quirk_cases',
          scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
          tokenMetaAddresses: ['0xA'],
          phases: [
            { name: 'warm', dataset: { graduation: [{ token_address: '0xA', payload: { blockTimeMs: T0 + 1000, fundsBnb: 1 }, block_time: new Date(T0 + 1000).toISOString() }] } },
            mk('version_wrong', { version: 2 }),
            mk('addrDigest_wrong', { addrDigest: 'deadbeef' }),
            mk('platformKey_wrong', { platformKey: 'gang' }),
            mk('startMs_wrong', { startMs: T0 - 1 }),
            mk('endMs_wrong', { endMs: T1 + 1 }),
            mk('events_not_array', { events: {} }),
            mk('entry_token_not_string', { events: [{ token: 5, tsMs: T0 + 1 }] }),
            mk('entry_ts_not_finite', { events: [{ token: '0xA', tsMs: 'x' }] }),
            mk('entry_null', { events: [null] }),
            mk('scopeKey_mismatch_quirk_still_loads', { scopeKey: 'DIFFERENT-SCOPE' }),
            mk('missing_fields_default_null', { events: [{ token: '0xA', tsMs: T0 + 1 }] }),
            mk('same_ts_stable_order', { events: [{ token: '0xB', tsMs: T0 + 5000 }, { token: '0xA', tsMs: T0 + 5000 }, { token: '0xC', tsMs: T0 + 1000 }] }),
          ],
        };
      })(),
      {
        name: 'hash_name_spec_sample',
        scopeKey: 'win-20261010t000000000z_20261012t000000000z', startMs: 1791590400000, endMs: 1791763200000, platforms: ['fourmeme', 'flap'],
        tokenMetaAddresses: ['0xBBB', '0xAAA'],
        phases: [{ name: 'normal', dataset: { graduation: [] } }],
      },
      {
        name: 'frozen_token_set_changed_digest_missing',
        scopeKey: WINDOW_SCOPE, startMs: T0, endMs: T1, platforms: ['fourmeme'],
        tokenMetaAddresses: ['0xA', '0xB'],
        phases: [
          { name: 'warm', dataset: { graduation: [{ token_address: '0xA', payload: { blockTimeMs: T0 + 1000, fundsBnb: 1 }, block_time: new Date(T0 + 1000).toISOString() }] } },
          { name: 'frozen_subset_addresses', frozen: true, tokenMetaAddresses: ['0xA'], dataset: { graduation: [] } },
        ],
      },
    ],
  };
  defs.push({
    id: 'bt.tick_cache.sidecars',
    op: 'tick_cache.sidecars',
    description: '窗口 token 元数据 sidecar + graduation sidecar（真实 BacktestEngine.prototype 方法 + fake wss_events/case_events）：正常查询/9键映射（flap/gang totalSupply 1e9、launchPriceBnb 仅 number、gradAmtBnb Number||null、createdAtSec NaN→sidecar null）、同地址不同 block_time 取最早值保持首次插入序、同刻保留先吸收、跨平台同地址 entries 保留/_tokenMeta 后者覆盖、platformCounts 键序、空窗口 warn+空 sidecar、最多尝试 3 次(2×1000ms)、count null/对账失配、count>1000 ms 二分（1001 票摘要）、源实验通道不写 sidecar；frozen 读零 DB 且 _tokenMeta 写入序一致；frozen 缺/坏/形状不符/缺平台计数/entry 形状（entry[0] 任意 JSON 键合法）fail-loud；graduation 批 50/2 批、blockTimeMs 优先/回落 block_time/皆缺跳过 WARN、窗口闭区间边界、fundsBnb Number||null（0/空串→null、负保留）、quoteToken ?? null、同 ts 稳定排序、case_events+collection_id、源实验通道无 sidecar、frozen 缺/坏/形状/entry 校验、不校验 scopeKey quirk、同 ts 稳定序、token 集变化 digest 不符缺文件。',
    sourceTest: 'spec §2.2.4 / §2.2.5 / §2.11 / _test_backtest_load_fast B/C',
    notes: {
      generator: 'bisection_count_gt_1000 的 token_create 数据集由 tokenCreateGenerator 确定性生成：i=0..count-1，block_time=new Date(startMs + floor(i*(endMs-startMs)/count)).toISOString()，token_address=prefix+padStart(i,6,"0")，platform，payload={symbol:"S"+i,name:"N"+i,creator:"0xc"+i,totalSupply:1000000,txHash:"0xt"+i}；相位 summaryOnly 只记录 tokenMetaSummary（size/first/last/keysSha256）与无文本 artifacts。',
      entry0KeySemantics: 'frozen entries 校验只查长度2且 entry[1] 为真值 object；entry[0] 任意 JSON 值直接作 Map 键；对象键按引用相等（每 entry 新对象不合并）；fixture 覆盖 42/null/object/字符串重复键。',
    },
    input: { tokenMeta: tmInput, graduation: gradInput },
  });

  return defs;
}

function buildWriteBufferDefs() {
  const defs = [];

  // opts_coercion
  const optsCases = [];
  const addOpt = (label, opts, probeRetry) => optsCases.push({ label, opts, ...(probeRetry ? { probeRetry } : {}) });
  addOpt('default_no_opts', {});
  addOpt('maxAttempts_str_3', { dbWriteMaxAttempts: '3' }, { row: { id: 's1', experiment_id: 'exp', metadata: {} } });
  addOpt('maxAttempts_str_2', { dbWriteMaxAttempts: '2' }, { row: { id: 's1', experiment_id: 'exp', metadata: {} } });
  addOpt('maxAttempts_true', { dbWriteMaxAttempts: true });
  addOpt('maxAttempts_null', { dbWriteMaxAttempts: null });
  addOpt('maxAttempts_false', { dbWriteMaxAttempts: false });
  addOpt('maxAttempts_0', { dbWriteMaxAttempts: 0 });
  addOpt('maxAttempts_-1', { dbWriteMaxAttempts: -1 });
  addOpt('maxAttempts_1.5', { dbWriteMaxAttempts: 1.5 });
  addOpt('maxAttempts_3.5', { dbWriteMaxAttempts: 3.5 });
  addOpt('maxAttempts_empty_str', { dbWriteMaxAttempts: '' });
  addOpt('maxAttempts_empty_arr', { dbWriteMaxAttempts: [] });
  addOpt('maxAttempts_undefined', { dbWriteMaxAttempts: undefined });
  addOpt('retryBase_str_250', { dbWriteRetryBaseMs: '250' });
  addOpt('retryBase_null', { dbWriteRetryBaseMs: null });
  addOpt('retryBase_false', { dbWriteRetryBaseMs: false });
  addOpt('retryBase_-1', { dbWriteRetryBaseMs: -1 });
  addOpt('retryBase_abc', { dbWriteRetryBaseMs: 'abc' });
  addOpt('retryBase_true', { dbWriteRetryBaseMs: true });
  addOpt('retryBase_empty_str', { dbWriteRetryBaseMs: '' });
  addOpt('retryBase_empty_arr', { dbWriteRetryBaseMs: [] });
  addOpt('retryBase_undefined', { dbWriteRetryBaseMs: undefined });
  addOpt('retryBase_1.5', { dbWriteRetryBaseMs: 1.5 });
  addOpt('retryBase_3.5', { dbWriteRetryBaseMs: 3.5 });
  addOpt('retryBase_0', { dbWriteRetryBaseMs: 0 });
  addOpt('conc_str_4', { signalUpdateConcurrency: '4' });
  addOpt('conc_true', { signalUpdateConcurrency: true });
  addOpt('conc_null', { signalUpdateConcurrency: null });
  addOpt('conc_false', { signalUpdateConcurrency: false });
  addOpt('conc_0', { signalUpdateConcurrency: 0 });
  addOpt('conc_3.5', { signalUpdateConcurrency: 3.5 });
  addOpt('conc_empty_str', { signalUpdateConcurrency: '' });
  addOpt('conc_empty_arr', { signalUpdateConcurrency: [] });
  addOpt('conc_undefined', { signalUpdateConcurrency: undefined });
  defs.push({
    id: 'bt.write_buffer.opts_coercion',
    op: 'write_buffer.opts_coercion',
    description: 'WriteBuffer 构造 opts 先 Number(v) 强转再判：maxAttempts/conc 正整数 else 缺省；retryBase 有限且>=0 else 500（含 1.5/3.5 保留、null/false/0/空串/[]→0、字符串数字→数、true→1）；含 maxAttempts=\'2\'/\'3\' 下的实际调用次数与重试延迟。',
    sourceTest: 'spec §3.1 / §3.9 / QA B2 + v2.1',
    input: { cases: optsCases },
  });

  // queue_swap
  defs.push({
    id: 'bt.write_buffer.queue_swap',
    op: 'write_buffer.scenario',
    description: 'flush swap-then-write：flush 挂起期间 add 落新数组；并发 flush B 排队等 A 完成后再 swap/写；await 收尾后 pending 清零、_flushChain 置空、写序 A→B 保持 signals 先于 update。',
    sourceTest: 'spec §3.3 / §3.9 / _test_backtest_write_buffer_async A/B/C',
    input: {
      experimentId: 'exp',
      opts: { dbWriteRetryBaseMs: 0 },
      actions: [
        { op: 'addSignalInsert', row: { id: 'a1', experiment_id: 'exp', metadata: { p: 1 } } },
        { op: 'pause' },
        { op: 'startFlush', tag: 'A' },
        { op: 'inspect' },
        { op: 'addSignalInsert', row: { id: 'b1', experiment_id: 'exp', metadata: { p: 2 } } },
        { op: 'addSignalUpdate', signalId: 'b1', updateData: { metadata: { trend: 1 } } },
        { op: 'startFlush', tag: 'B' },
        { op: 'resume' },
        { op: 'awaitFlush', tag: 'A' },
        { op: 'awaitFlush', tag: 'B' },
        { op: 'inspect' },
      ],
    },
  });

  // meta_merge
  defs.push({
    id: 'bt.write_buffer.meta_merge',
    op: 'write_buffer.scenario',
    description: 'metadata 浅合并：同批 insert+两次 update（insertRow 就地合并、update 键优先、非 metadata 字段合并）；无 metadata update 不触碰 insertRow/acc；跨批 update 经 _signalMetaAcc 携带初始键；insert 无 metadata 不播种；纯 update 无 insert 也累积。',
    sourceTest: 'spec §3.2 / §3.9',
    input: {
      experimentId: 'exp',
      opts: { dbWriteRetryBaseMs: 0 },
      actions: [
        { op: 'addSignalInsert', row: { id: 's1', experiment_id: 'exp', metadata: { price: 100, strategyId: 'x' } } },
        { op: 'addSignalUpdate', signalId: 's1', updateData: { metadata: { a: 1 }, executed: false } },
        { op: 'addSignalUpdate', signalId: 's1', updateData: { metadata: { a: 2, b: 3 } } },
        { op: 'addSignalInsert', row: { id: 's2', experiment_id: 'exp' } },
        { op: 'addSignalUpdate', signalId: 's2', updateData: { executed: true } },
        { op: 'addSignalInsert', row: { id: 's3', experiment_id: 'exp', metadata: { k: 'v' } } },
        { op: 'addSignalInsert', row: { id: 's4', experiment_id: 'exp', metadata: { price: 1 } } },
        { op: 'inspect' },
        { op: 'flush' },
        { op: 'addSignalUpdate', signalId: 's3', updateData: { metadata: { later: 9 } } },
        { op: 'addSignalUpdate', signalId: 's1', updateData: { metadata: { c: 4 }, executed: true } },
        { op: 'flush' },
        { op: 'inspect' },
      ],
    },
  });

  // batch_sizes
  const signalBatch = Array.from({ length: 250 }, (_, i) => ({ op: 'addSignalInsert', row: { id: `s${i + 1}`, experiment_id: 'exp', metadata: {} } }));
  const tradeBatch = Array.from({ length: 600 }, (_, i) => ({ op: 'addTradeInsert', row: { id: `tr${i + 1}`, experiment_id: 'exp' } }));
  const snapBatch = Array.from({ length: 600 }, (_, i) => ({ op: 'addSnapshotInsert', row: { id: `p${i + 1}`, experiment_id: 'exp' } }));
  const tokenBatch = Array.from({ length: 600 }, (_, i) => ({ op: 'addTokenInsert', row: { id: `tok${i + 1}`, experiment_id: 'exp' } }));
  defs.push({
    id: 'bt.write_buffer.batch_sizes',
    op: 'write_buffer.scenario',
    description: '批次切分与计数：250 strategy_signals → 批 [100,100,50]；600 trades/snapshots/tokenInserts → [500,100]；总 inserted 计数精确。',
    sourceTest: 'spec §3.1 / §3.4 / §3.9 / _test_backtest_write_buffer_async J',
    input: {
      experimentId: 'exp',
      opts: { dbWriteRetryBaseMs: 0 },
      compactRows: true,
      skipAddActions: true,
      actions: [...signalBatch, ...tradeBatch, ...snapBatch, ...tokenBatch, { op: 'flush' }],
    },
  });

  // retry_table
  const retryErrors = [
    { label: 'fetch_failed', error: { message: 'fetch failed' } },
    { label: 'pg_23505_unique', error: { message: 'x', code: '23505' } },
    { label: 'pgrst_timeout_PGRST000', error: { message: 'timeout', code: 'PGRST000' } },
    { label: 'pgrst_timeout_PGRST500', error: { message: 'timeout', code: 'PGRST500' } },
    { label: 'statement_timeout_57014', error: { message: 'x', code: '57014' } },
    { label: 'status_429', error: { message: 'x', status: 429 } },
    { label: 'status_500', error: { message: 'x', status: 500 } },
    { label: 'status_400', error: { message: 'x', status: 400 } },
    { label: 'request_aborted', error: { message: 'request aborted' } },
    { label: 'pg_42703_column', error: { message: 'column does not exist', code: '42703' } },
    { label: 'pg_22000_data', error: { message: 'timeout in message but 22', code: '22000' } },
    { label: 'thrown_fetch_failed', mode: 'throw', error: { message: 'fetch failed' } },
    { label: 'thrown_23505', mode: 'throw', error: { message: 'dup', code: '23505' } },
    { label: 'base_250_delays', error: { message: 'fetch failed' }, opts: { dbWriteRetryBaseMs: 250 }, maxAttemptsOpt: 4 },
    { label: 'maxAttempts_5_delays', error: { message: 'network' }, opts: { dbWriteRetryBaseMs: 500, dbWriteMaxAttempts: 5 } },
  ];
  defs.push({
    id: 'bt.write_buffer.retry_table',
    op: 'write_buffer.retry_table',
    description: 'isTransientDbError + _dbCallWithRetry 十类错误表（含返回值 error 与 throw 两种形态、22xxx/23xxx 优先、PGRST+timeout 例外、57014、status 408/425/429/5xx、msg 正则）；attempts 次数、WARN 文案、22xxx 不重试；重试延迟序列记录于 timerDelays（虚拟定时器）。',
    sourceTest: 'spec §3.5 / §3.9 / _test_backtest_write_buffer_async K/M/P',
    input: { cases: retryErrors },
  });

  // fail_downgrade
  defs.push({
    id: 'bt.write_buffer.fail_downgrade',
    op: 'write_buffer.scenario',
    description: '确定性批插错误降级逐条：批级 1 条 ERROR；坏行单条 ERROR 含 id=bad 与超 50 字符列 reason(110)；好行照常落库；inserted 计数=成功行数。',
    sourceTest: 'spec §3.6 / §3.9 / _test_backtest_write_buffer_async F/I',
    input: {
      experimentId: 'exp',
      opts: { dbWriteRetryBaseMs: 0 },
      dbConfig: {
        errors: [
          { kind: 'insert', table: 'strategy_signals', callIndex: 1, mode: 'error', error: { message: 'value too long for type character varying(50)' }, times: 1 },
          { kind: 'insert', table: 'strategy_signals', recordId: 'bad', mode: 'error', error: { message: 'value too long for type character varying(50)' }, times: 10 },
        ],
      },
      actions: [
        { op: 'addSignalInsert', row: { id: 'bad', experiment_id: 'exp', reason: 'x'.repeat(110), metadata: { a: 1 } } },
        { op: 'addSignalInsert', row: { id: 'good', experiment_id: 'exp', reason: 'ok', metadata: { b: 2 } } },
        { op: 'flush' },
      ],
    },
  });

  // transient_exhausted
  defs.push({
    id: 'bt.write_buffer.transient_exhausted',
    op: 'write_buffer.scenario',
    description: '批插瞬断重试耗尽（maxAttempts=3）：不降级逐条（3 行 trades => 仅 3 次批插调用）、2 WARN（瞬断重试 1/3、2/3）+ 1 ERROR 含「已尝试3次」、tradesInserted=0、延迟 [500,1000]。',
    sourceTest: 'spec §3.5 / §3.6 / §3.9 / _test_backtest_write_buffer_async O',
    input: {
      experimentId: 'exp',
      opts: { dbWriteMaxAttempts: 3, dbWriteRetryBaseMs: 500 },
      dbConfig: { errors: [{ kind: 'insert', table: 'trades', mode: 'error', error: { message: 'fetch failed' }, times: 99 }] },
      actions: [
        { op: 'addTradeInsert', row: { id: 't1', experiment_id: 'exp' } },
        { op: 'addTradeInsert', row: { id: 't2', experiment_id: 'exp' } },
        { op: 'addTradeInsert', row: { id: 't3', experiment_id: 'exp' } },
        { op: 'flush' },
      ],
    },
  });

  // update_pool
  const updActions = [];
  for (let i = 1; i <= 40; i++) {
    updActions.push({ op: 'addSignalUpdate', signalId: `s${i}`, updateData: { metadata: { n: i } } });
  }
  updActions.push({ op: 'flush' });
  defs.push({
    id: 'bt.write_buffer.update_pool',
    op: 'write_buffer.scenario',
    description: '信号更新有界并发 worker pool（并发帽 4）：40 条更新混合失败——s3 确定性 42703 单次失败 1 ERROR；s7 瞬断失败 3 次后第 4 次成功（3 WARN 0 ERROR）；其余直接成功；maxUpdateActive ≤4 且 >1；updated=39。完成序不做对拍（WB-OQ-4）。',
    sourceTest: 'spec §3.6 / §3.9 / WB-OQ-4 / _test_backtest_write_buffer_async L/M',
    input: {
      experimentId: 'exp',
      opts: { signalUpdateConcurrency: 4, dbWriteRetryBaseMs: 0, dbWriteMaxAttempts: 4 },
      dbConfig: {
        errors: [
          { kind: 'update', table: 'strategy_signals', signalId: 's3', mode: 'error', error: { message: 'column does not exist', code: '42703' }, times: 1 },
          { kind: 'update', table: 'strategy_signals', signalId: 's7', mode: 'error', error: { message: 'fetch failed' }, times: 3 },
        ],
      },
      actions: updActions,
    },
    notes: { wbOq4: '并发 worker 完成/写库顺序不保证；Rust 对拍断言请求集合、每 signalId 一条 update、maxUpdateActive≤4 且>1、updated 计数与日志集合。' },
  });

  // token_status_order
  defs.push({
    id: 'bt.write_buffer.token_status_order',
    op: 'write_buffer.scenario',
    description: 'token 状态更新严格按入队序串行（同 token monitoring→bought→sold→bought 多轮迁移保序）；一条确定性失败记 ERROR 后继续后续；updated_at 用注入时钟 ISO；updated=4 / 5。',
    sourceTest: 'spec §3.6 / §3.9',
    input: {
      experimentId: 'exp',
      opts: { dbWriteRetryBaseMs: 0 },
      dbConfig: {
        errors: [{ kind: 'update', table: 'experiment_tokens', tokenAddress: '0xB', mode: 'error', error: { message: 'status boom' }, times: 1 }],
      },
      actions: [
        { op: 'addTokenStatusUpdate', entry: { experimentId: 'exp', tokenAddress: '0xA', status: 'monitoring' } },
        { op: 'addTokenStatusUpdate', entry: { experimentId: 'exp', tokenAddress: '0xA', status: 'bought' } },
        { op: 'addTokenStatusUpdate', entry: { experimentId: 'exp', tokenAddress: '0xB', status: 'bought' } },
        { op: 'addTokenStatusUpdate', entry: { experimentId: 'exp', tokenAddress: '0xA', status: 'sold' } },
        { op: 'addTokenStatusUpdate', entry: { experimentId: 'exp', tokenAddress: '0xA', status: 'bought' } },
        { op: 'flush' },
      ],
    },
  });

  // empty_flush
  defs.push({
    id: 'bt.write_buffer.empty_flush',
    op: 'write_buffer.scenario',
    description: '空 pending flush：stats 全 0/errors []/durationMs=0，零写调用、零日志。',
    sourceTest: 'spec §3.4 / §3.9 / _test_backtest_write_buffer_async E',
    input: {
      experimentId: 'exp',
      opts: { dbWriteRetryBaseMs: 0 },
      actions: [{ op: 'flush' }],
    },
  });

  // do_flush_phase_order
  defs.push({
    id: 'bt.write_buffer.do_flush_phase_order',
    op: 'write_buffer.scenario',
    description: 'flush 四阶段全序：signals INSERT 先完成 → trades/snapshots/experiment_tokens INSERT 并行 → signal UPDATE → token status UPDATE；stats 字段顺序/日志模板。',
    sourceTest: 'spec §3.4 / §3.9',
    input: {
      experimentId: 'exp',
      opts: { dbWriteRetryBaseMs: 0 },
      actions: [
        { op: 'addSignalInsert', row: { id: 's1', experiment_id: 'exp', metadata: { p: 1 } } },
        { op: 'addSignalUpdate', signalId: 's1', updateData: { metadata: { x: 1 } } },
        { op: 'addTradeInsert', row: { id: 'tr1', experiment_id: 'exp', signal_id: 's1' } },
        { op: 'addSnapshotInsert', row: { id: 'p1', experiment_id: 'exp' } },
        { op: 'addTokenInsert', row: { id: 'tok1', experiment_id: 'exp' } },
        { op: 'addTokenStatusUpdate', entry: { experimentId: 'exp', tokenAddress: '0xA', status: 'bought' } },
        { op: 'flush' },
      ],
    },
  });

  // disabled_paths
  defs.push({
    id: 'bt.write_buffer.disabled_paths',
    op: 'write_buffer.disabled_paths',
    description: 'writeBufferEnabled=false 逐字现状（B6）：信号 update 静默丢弃（_bufferSignalUpdate 空操作，_updateSignalStatus/_updateSignalMetadata 转发无落库；enabled 对照有调用）；TradeSignal.save/Trade.save 直写成功与错误文案；saveToken/updateTokenStatus 失败吞错返回 false 仅 data-service logger（实验日志无 ERROR）、23505 返回 true；_createPortfolioSnapshot 关闭缓冲直写真实时钟快照+ERROR 文案、开启缓冲用虚拟时间入 buffer。',
    sourceTest: 'spec §3.7 #7 / §3.9 / QA B6',
    input: {},
  });

  return defs;
}

function buildStatsDefs() {
  const defs = [];
  const TS = '2026-10-04T22:18:20+00:00';
  const u = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const mk = (o) => Object.assign({
    token_address: '0xT', trade_direction: 'buy', status: 'success', trade_status: 'success',
    input_amount: 0, output_amount: 0, unit_price: 1, created_at: TS, executed_at: TS, id: u(1),
  }, o);

  const casesBasic = [
    {
      label: 'basic_buy_sell',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(1), input_amount: 0.4, output_amount: 31688.0557, executed_at: '2026-10-12T19:29:54.417+00:00' }),
        mk({ id: u(2), trade_direction: 'sell', input_amount: 31688.0557, output_amount: 0.2998, executed_at: '2026-10-12T19:29:54.420+00:00' }),
      ],
    },
    {
      label: 'oversell_without_buy',
      tokenAddress: '0xT',
      trades: [mk({ id: u(3), trade_direction: 'sell', input_amount: 100, output_amount: 0.5 })],
    },
    {
      label: 'zero_output_buy_skipped',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(4), input_amount: 0.5, output_amount: 0, created_at: '2026-10-04T22:18:00+00:00', executed_at: '2026-10-04T22:18:00+00:00' }),
        mk({ id: u(5), input_amount: 0.1, output_amount: 100, created_at: '2026-10-04T22:18:10+00:00', executed_at: '2026-10-04T22:18:10+00:00' }),
        mk({ id: u(6), trade_direction: 'sell', input_amount: 100, output_amount: 0.15, created_at: '2026-10-04T22:18:20+00:00', executed_at: '2026-10-04T22:18:20+00:00' }),
      ],
    },
    {
      label: 'failed_rows_filtered',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(7), input_amount: 0.2, output_amount: 100, created_at: '2026-10-04T22:18:00+00:00' }),
        mk({ id: u(8), trade_direction: 'sell', input_amount: 100, output_amount: 0.1, status: 'failed', trade_status: 'failed', success: false, created_at: '2026-10-04T22:18:10+00:00' }),
      ],
    },
    {
      label: 'dust_threshold_1e8',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(9), input_amount: 1, output_amount: 1, created_at: '2026-10-04T22:18:00+00:00' }),
        mk({ id: u(10), trade_direction: 'sell', input_amount: 1 - 5e-9, output_amount: 0.5, created_at: '2026-10-04T22:18:10+00:00' }),
      ],
    },
    {
      label: 'consecutive_sells',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(11), input_amount: 0.2, output_amount: 2000, created_at: '2026-10-04T22:18:00+00:00' }),
        mk({ id: u(12), trade_direction: 'sell', input_amount: 500, output_amount: 0.10, created_at: '2026-10-04T22:18:30+00:00' }),
        mk({ id: u(13), trade_direction: 'sell', input_amount: 1500, output_amount: 0.45, created_at: '2026-10-04T22:18:40+00:00' }),
      ],
    },
    {
      label: 'input_invalid_output_valid_totalReceived_ok',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(14), input_amount: 1, output_amount: 10, created_at: '2026-10-04T22:18:00+00:00' }),
        mk({ id: u(15), trade_direction: 'sell', input_amount: 'abc', output_amount: 0.5, created_at: '2026-10-04T22:18:10+00:00' }),
      ],
    },
    {
      label: 'output_invalid_totalReceived_NaN',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(16), input_amount: 1, output_amount: 10, created_at: '2026-10-04T22:18:00+00:00' }),
        mk({ id: u(17), trade_direction: 'sell', input_amount: 10, output_amount: 'abc', created_at: '2026-10-04T22:18:10+00:00' }),
      ],
    },
    {
      label: 'parseFloat_0_5abc',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(18), input_amount: 1, output_amount: 10, created_at: '2026-10-04T22:18:00+00:00' }),
        mk({ id: u(19), trade_direction: 'sell', input_amount: '0.5abc', output_amount: 0.5, created_at: '2026-10-04T22:18:10+00:00' }),
      ],
    },
    {
      label: 'string_numeric_inputs',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(20), input_amount: '0.2', output_amount: '1000', created_at: '2026-10-04T22:18:00+00:00' }),
        mk({ id: u(21), trade_direction: 'sell', input_amount: '1000', output_amount: '0.15', created_at: '2026-10-04T22:18:10+00:00' }),
      ],
    },
    {
      label: 'direction_fallback_buy_action',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(22), trade_direction: undefined, direction: 'BUY', input_amount: 0.2, output_amount: 100, created_at: '2026-10-04T22:18:00+00:00' }),
        mk({ id: u(23), trade_direction: undefined, action: 'sell', input_amount: 100, output_amount: 0.15, created_at: '2026-10-04T22:18:10+00:00' }),
      ],
    },
    {
      label: 'only_failed_rows_returns_null',
      tokenAddress: '0xT',
      trades: [mk({ id: u(24), status: 'failed', trade_status: 'failed' })],
    },
    { label: 'no_trades_returns_null', tokenAddress: '0xNONE', trades: [] },
  ];
  defs.push({
    id: 'bt.stats.token_pnl_basic',
    op: 'stats.token_pnl',
    description: 'ExperimentStatsService.calculateTokenPnL 六场景 + 空值/失败过滤/超卖/零输出跳过/尘阈值 1e-8/连卖 + parseFloat vs Number 边界（v2.1 分开：input 非法 output 合法 totalReceived 正常 vs output 非法 NaN；\'0.5abc\'）；方向 fallback trade_direction||direction||action。',
    sourceTest: 'spec §4.1.2 / §4.6 / v2.1',
    input: { cases: casesBasic },
  });

  // order cases
  const orderCases = [
    {
      label: 'A1_buy_first_exec_tie',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(101), input_amount: 0.4, output_amount: 31688.0557, created_at: TS, executed_at: '2026-10-12T19:29:54.417+00:00' }),
        mk({ id: u(102), trade_direction: 'sell', input_amount: 31688.0557, output_amount: 0.2998, created_at: TS, executed_at: '2026-10-12T19:29:54.420+00:00' }),
      ],
    },
    {
      label: 'A1_returned_order_reversed',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(102), trade_direction: 'sell', input_amount: 31688.0557, output_amount: 0.2998, created_at: TS, executed_at: '2026-10-12T19:29:54.420+00:00' }),
        mk({ id: u(101), input_amount: 0.4, output_amount: 31688.0557, created_at: TS, executed_at: '2026-10-12T19:29:54.417+00:00' }),
      ],
    },
    {
      label: 'A2_executed_at_overrides_id_buy_first',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(999), input_amount: 0.4, output_amount: 31688.0557, created_at: TS, executed_at: '2026-10-12T19:29:54.417+00:00' }),
        mk({ id: u(1), trade_direction: 'sell', input_amount: 31688.0557, output_amount: 0.2998, created_at: TS, executed_at: '2026-10-12T19:29:54.420+00:00' }),
      ],
    },
    {
      label: 'A3_sell_executed_first_emptysell',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(201), input_amount: 0.4, output_amount: 31688.0557, created_at: TS, executed_at: '2026-10-12T19:29:54.420+00:00' }),
        mk({ id: u(202), trade_direction: 'sell', input_amount: 31688.0557, output_amount: 0.2998, created_at: TS, executed_at: '2026-10-12T19:29:54.417+00:00' }),
      ],
    },
    {
      label: 'B1_executed_missing_id_tie_buy_low_id',
      tokenAddress: '0xT',
      trades: [
        mk({ id: '00000000-0000-4000-8000-000000000001', input_amount: 0.2, output_amount: 1000, created_at: TS, executed_at: null }),
        mk({ id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', trade_direction: 'sell', input_amount: 1000, output_amount: 0.15, created_at: TS, executed_at: null }),
      ],
    },
    {
      label: 'B1_executed_missing_id_tie_reversed_input',
      tokenAddress: '0xT',
      trades: [
        mk({ id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', trade_direction: 'sell', input_amount: 1000, output_amount: 0.15, created_at: TS, executed_at: null }),
        mk({ id: '00000000-0000-4000-8000-000000000001', input_amount: 0.2, output_amount: 1000, created_at: TS, executed_at: null }),
      ],
    },
    {
      label: 'B2_partial_executed_missing_finite',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(301), input_amount: 0.4, output_amount: 31688.0557, created_at: TS, executed_at: null }),
        mk({ id: u(302), trade_direction: 'sell', input_amount: 31688.0557, output_amount: 0.2998, created_at: TS, executed_at: '2026-10-12T19:29:54.420+00:00' }),
      ],
    },
    {
      label: 'C_created_at_priority_over_executed_at',
      tokenAddress: '0xT',
      trades: [
        mk({ id: u(401), input_amount: 0.1, output_amount: 100, created_at: '2026-10-01T00:00:00+00:00', executed_at: '2026-10-12T01:00:00+00:00' }),
        mk({ id: u(402), trade_direction: 'sell', input_amount: 100, output_amount: 0.15, created_at: '2026-10-01T01:00:00+00:00', executed_at: '2026-10-12T00:30:00+00:00' }),
      ],
    },
  ];
  defs.push({
    id: 'bt.stats.token_pnl_order',
    op: 'stats.token_pnl',
    description: 'calculateTokenPnL 三级排序 tie-breaker：created_at||executed_at → executed_at||0 → id.localeCompare（UUID 小写，固定码点/字节序）；返回序漂移免疫；buy 先 -25.05 vs sell 先 +74.95；executed_at 反序/缺失/部分缺失/created_at 优先于 executed_at。',
    sourceTest: 'spec §4.1.2 / §4.0 #2#3 / _test_experiment_stats_fifo A/B/C',
    input: { cases: orderCases },
  });

  defs.push({
    id: 'bt.stats.from_returns',
    op: 'stats.from_returns',
    description: 'calculateStatsFromReturns：8 字段精确值；总收益含未实现成本（remainingCost）quirk；空数组全 0；totalSpent=0→totalReturn=0；returnRate=0 既不胜也不负。',
    sourceTest: 'spec §4.1.3 / §4.6',
    input: {
      cases: [
        {
          label: 'spec_sample',
          tokenReturns: [
            { returnRate: 0, totalSpent: 1, totalReceived: 1.2, remainingCost: 0 },
            { returnRate: -10, totalSpent: 2, totalReceived: 1.8, remainingCost: 0 },
            { returnRate: 25, totalSpent: 1, totalReceived: 0, remainingCost: 1.25 },
          ],
        },
        { label: 'empty', tokenReturns: [] },
        { label: 'totalSpent_zero', tokenReturns: [{ returnRate: 0, totalSpent: 0, totalReceived: 1, remainingCost: 0 }] },
        { label: 'negative_and_remaining', tokenReturns: [{ returnRate: -50, totalSpent: 1, totalReceived: 0.5, remainingCost: 0 }, { returnRate: 10, totalSpent: 2, totalReceived: 1, remainingCost: 1.2 }] },
      ],
    },
  });

  const expCases = [
    { name: 'getTrades_error_42P01', mode: 'getTrades', experimentId: 'exp', trades: [], rules: [{ kind: 'tradesSelect', times: 1, mode: 'error', error: { message: 'relation does not exist', code: '42P01' } }] },
    { name: 'getTrades_error_PGRST116', mode: 'getTrades', experimentId: 'exp', trades: [], rules: [{ kind: 'tradesSelect', times: 1, mode: 'error', error: { message: 'no rows', code: 'PGRST116' } }] },
    { name: 'getTrades_error_other', mode: 'getTrades', experimentId: 'exp', trades: [], rules: [{ kind: 'tradesSelect', times: 1, mode: 'error', error: { message: 'permission denied', code: '42501' } }] },
    {
      name: 'calculateExperimentStats_empty',
      mode: 'calculateExperimentStats', experimentId: 'exp', rows: [],
    },
    {
      name: 'calculateExperimentStats_only_failed_rows',
      mode: 'calculateExperimentStats', experimentId: 'exp',
      rows: [mk({ id: u(501), token_address: '0xF', status: 'failed', trade_status: 'failed' })],
    },
    {
      name: 'calculateExperimentStats_two_tokens',
      mode: 'calculateExperimentStats', experimentId: 'exp',
      rows: [
        mk({ id: u(601), token_address: '0xT1', input_amount: 0.2, output_amount: 1000, created_at: '2026-10-03T01:00:00Z', executed_at: '2026-10-03T01:00:00Z' }),
        mk({ id: u(602), token_address: '0xT1', trade_direction: 'sell', input_amount: 1000, output_amount: 0.3, created_at: '2026-10-03T01:01:00Z', executed_at: '2026-10-03T01:01:00Z' }),
        mk({ id: u(603), token_address: '0xT2', input_amount: 1, output_amount: 10, created_at: '2026-10-03T01:02:00Z', executed_at: '2026-10-03T01:02:00Z' }),
        mk({ id: u(604), token_address: '0xT3', status: 'failed', trade_status: 'failed', created_at: '2026-10-03T01:03:00Z' }),
      ],
    },
    {
      name: 'calculateExperimentStats_getTrades_throws',
      mode: 'calculateExperimentStats', experimentId: 'exp', getTradesThrows: 'boom getTrades',
    },
  ];
  defs.push({
    id: 'bt.stats.experiment_empty',
    op: 'stats.experiment',
    description: 'getTrades 错误码语义（42P01/PGRST116→[]；其它 throw「查询交易数据失败: ...」）+ 查询形状；calculateExperimentStats 空/仅失败行（过滤 null）/两票收益/异常先 console.error 再 rethrow；9 字段（calculatedAt 冻结时钟）。',
    sourceTest: 'spec §4.1.1 / §4.6',
    input: { cases: expCases },
  });

  // get_trades_paging: 1003 rows
  const pagingRows = [];
  const baseTs = Date.UTC(2026, 9, 1, 0, 0, 0);
  for (let i = 1; i <= 1003; i++) {
    pagingRows.push({
      id: i,
      experiment_id: 'exp',
      token_address: i % 3 === 0 ? '0xt2' : '0xt1',
      status: 'success',
      trade_status: 'success',
      created_at: new Date(baseTs + i * 1000).toISOString(),
    });
  }
  defs.push({
    id: 'bt.stats.get_trades_paging',
    op: 'stats.experiment',
    description: 'getTrades offset 分页（pageSize=1000）：1003 行 → 2 次查询（range 0..999 / 1000..1999），拼接序保持；JS 现行查询形状仅 order created_at asc（无 id tie）登记 divergence，严格对拍默认见 spec §4.0 #4。',
    sourceTest: 'spec §4.1.1 / §4.0 #4 / §4.6 / ST-OQ-4',
    notes: { jsDivergence: 'JS 现行 .order(\'created_at\',{ascending:true}) 无 id 次级键；严格对拍默认 _created_at ASC, id ASC_；fixture 输入同刻行不跨页。' },
    input: {
      cases: [
        { name: 'paging_1003_rows', mode: 'getTrades', experimentId: 'exp', trades: pagingRows },
      ],
    },
  });

  const logCases = [
    { label: 'spec_sample', stats: { tokenCount: 3, winRate: 33.33333333333333, bnbChange: 0.25, totalReturn: 6.25 } },
    { label: 'negative_values', stats: { tokenCount: 2, winRate: 50, bnbChange: -0.1234, totalReturn: -2.345 } },
    { label: 'neg_zero_and_zero', stats: { tokenCount: 1, winRate: 0, bnbChange: -0, totalReturn: -0 } },
    { label: 'rounding_boundaries', stats: { tokenCount: 4, winRate: 12.25, bnbChange: 1234.56789, totalReturn: 99.999 } },
    { label: 'strings_into_number', stats: { tokenCount: 1, winRate: '33.3333', bnbChange: '0.25', totalReturn: '6.25' } },
  ];
  const toFixedCases = [
    { x: 0.005, digits: 2 }, { x: 1.005, digits: 2 }, { x: 2.5, digits: 0 }, { x: -2.5, digits: 0 },
    { x: -0, digits: 4 }, { x: 33.33333333333333, digits: 1 }, { x: 0.25, digits: 4 }, { x: 6.25, digits: 2 },
    { x: -0.1234, digits: 4 }, { x: -2.345, digits: 2 }, { x: 1234.56789, digits: 4 }, { x: -1e-9, digits: 4 },
  ];
  defs.push({
    id: 'bt.stats.log_format',
    op: 'stats.log_format',
    description: '回测结束 stats 日志模板（直接从 BacktestEngine.js 抽取模板表达式由 JS 求值）+ Number.toFixed 舍入边界（0.005→0.01、1.005→1.00、2.5→3、-2.5→-3、-0→0.0000）+ 正负号 -0>=0 前置 +。',
    sourceTest: 'spec §4.1.4 / §4.6',
    input: { cases: logCases, toFixedCases },
  });

  // round_pnl
  let rid = 0;
  const ridUuid = () => `11111111-1111-4111-8111-${String(++rid).padStart(12, '0')}`;
  const rt = (o) => Object.assign({
    id: ridUuid(), token_address: 'T', trade_direction: 'buy', status: 'success', trade_status: 'success', success: true,
    input_amount: 0, output_amount: 0, unit_price: 1, created_at: '2026-10-03T01:00:00Z', executed_at: undefined,
  }, o);
  const roundCases = [
    {
      label: 'A_two_rounds',
      classify: 'byRoundNo',
      tokenAddress: 'T',
      trades: [
        rt({ token_address: 'T', input_amount: 0.2, output_amount: 1000, created_at: '2026-10-03T01:00:00Z', executed_at: '2026-10-03T01:00:00.001Z' }),
        rt({ token_address: 'T', trade_direction: 'sell', input_amount: 1000, output_amount: 0.15, created_at: '2026-10-03T01:01:00Z', executed_at: '2026-10-03T01:01:00.001Z' }),
        rt({ token_address: 'T', input_amount: 0.2, output_amount: 800, created_at: '2026-10-03T01:02:00Z', executed_at: '2026-10-03T01:02:00.001Z' }),
        rt({ token_address: 'T', trade_direction: 'sell', input_amount: 800, output_amount: 0.28, created_at: '2026-10-03T01:03:00Z', executed_at: '2026-10-03T01:03:00.001Z' }),
      ],
    },
    {
      label: 'B_consecutive_sells',
      classify: 'byRoundNo',
      tokenAddress: 'T',
      trades: [
        rt({ token_address: 'T', input_amount: 0.2, output_amount: 2000, created_at: '2026-10-03T01:00:00Z', executed_at: '2026-10-03T01:00:00.001Z' }),
        rt({ token_address: 'T', trade_direction: 'sell', input_amount: 500, output_amount: 0.10, created_at: '2026-10-03T01:00:30Z', executed_at: '2026-10-03T01:00:30.001Z' }),
        rt({ token_address: 'T', trade_direction: 'sell', input_amount: 1500, output_amount: 0.45, created_at: '2026-10-03T01:00:40Z', executed_at: '2026-10-03T01:00:40.001Z' }),
      ],
    },
    {
      label: 'C_partial_sell_and_reentry',
      classify: 'byRoundNo',
      tokenAddress: 'T',
      trades: [
        rt({ token_address: 'T', input_amount: 0.2, output_amount: 2000, created_at: '2026-10-03T01:00:00Z', executed_at: '2026-10-03T01:00:00.001Z' }),
        rt({ token_address: 'T', trade_direction: 'sell', input_amount: 1000, output_amount: 0.22, created_at: '2026-10-03T01:00:30Z', executed_at: '2026-10-03T01:00:30.001Z' }),
        rt({ token_address: 'T', input_amount: 0.2, output_amount: 900, created_at: '2026-10-03T01:00:31Z', executed_at: '2026-10-03T01:00:31.001Z' }),
        rt({ token_address: 'T', trade_direction: 'sell', input_amount: 1000, output_amount: 0.18, created_at: '2026-10-03T01:00:50Z', executed_at: '2026-10-03T01:00:50.001Z' }),
        rt({ token_address: 'T', trade_direction: 'sell', input_amount: 900, output_amount: 0.24, created_at: '2026-10-03T01:00:55Z', executed_at: '2026-10-03T01:00:55.001Z' }),
      ],
    },
    {
      label: 'D_open_position',
      classify: 'byRoundNo',
      tokenAddress: 'T',
      trades: [
        rt({ token_address: 'T', input_amount: 0.2, output_amount: 1000, created_at: '2026-10-03T01:00:00Z', executed_at: '2026-10-03T01:00:00.001Z' }),
        rt({ token_address: 'T', trade_direction: 'sell', input_amount: 400, output_amount: 0.05, created_at: '2026-10-03T01:01:00Z', executed_at: '2026-10-03T01:01:00.001Z' }),
      ],
    },
    {
      label: 'E_same_second_orders_by_executed_at',
      classify: 'byRoundNo',
      tokenAddress: 'T',
      trades: (() => {
        const tb = '2026-10-03T01:00:00Z';
        const b1 = rt({ id: 'ffffffff-0000-4000-8000-000000000004', token_address: 'T', input_amount: 0.2, output_amount: 1000, created_at: tb, executed_at: '2026-10-03T01:00:00.001Z' });
        const s1 = rt({ id: 'ffffffff-0000-4000-8000-000000000003', token_address: 'T', trade_direction: 'sell', input_amount: 1000, output_amount: 0.15, created_at: tb, executed_at: '2026-10-03T01:00:00.002Z' });
        const b2 = rt({ id: '00000000-0000-4000-8000-000000000001', token_address: 'T', input_amount: 0.2, output_amount: 800, created_at: tb, executed_at: '2026-10-03T01:00:00.003Z' });
        const s2 = rt({ id: '11111111-0000-4000-8000-000000000001', token_address: 'T', trade_direction: 'sell', input_amount: 800, output_amount: 0.28, created_at: tb, executed_at: '2026-10-03T01:00:00.004Z' });
        return [s2, b2, s1, b1];
      })(),
    },
    {
      label: 'F_unmatched_signal_unknown',
      classify: 'allNull',
      tokenAddress: 'T',
      trades: [
        rt({ token_address: 'T', input_amount: 0.2, output_amount: 1000, created_at: '2026-10-03T01:00:00Z', executed_at: '2026-10-03T01:00:00.001Z' }),
        rt({ token_address: 'T', trade_direction: 'sell', input_amount: 1000, output_amount: 0.30, created_at: '2026-10-03T01:02:00Z', executed_at: '2026-10-03T01:02:00.001Z' }),
      ],
    },
    {
      label: 'dust_divergence_1e8_vs_1e11',
      classify: 'byRoundNo',
      tokenAddress: 'T',
      trades: [
        rt({ token_address: 'T', input_amount: 1, output_amount: 1, created_at: '2026-10-03T01:00:00Z', executed_at: '2026-10-03T01:00:00.001Z' }),
        rt({ token_address: 'T', trade_direction: 'sell', input_amount: 1 - 5e-9, output_amount: 0.5, created_at: '2026-10-03T01:01:00Z', executed_at: '2026-10-03T01:01:00.001Z' }),
      ],
    },
  ];

  // attributeExperiment cases
  const expId = '12345678-aaaa-4000-8000-000000000001';
  const sigRow = (id, token, sym, type, createdAt) => ({
    id, experiment_id: expId, token_address: token, token_symbol: sym, action: 'buy', executed: true,
    created_at: createdAt, metadata: { pointType: { type } },
  });
  const tradeRow = (id, token, dir, inp, out, createdAt, execAt, extra = {}) => ({
    id, experiment_id: expId, token_address: token, trade_direction: dir, status: 'success', trade_status: 'success',
    success: true, input_amount: inp, output_amount: out, created_at: createdAt, executed_at: execAt, ...extra,
  });
  const attrCases = [
    {
      name: 'normal_two_tokens_and_print_table',
      expId,
      printTableTitle: '回合口径分类型：',
      trades: [
        tradeRow('22222222-0000-4000-8000-000000000001', '0xT1', 'buy', 0.2, 1000, '2026-10-03T01:00:00Z', '2026-10-03T01:00:00.001Z'),
        tradeRow('22222222-0000-4000-8000-000000000002', '0xT1', 'sell', 1000, 0.3, '2026-10-03T01:01:00Z', '2026-10-03T01:01:00.001Z'),
        tradeRow('22222222-0000-4000-8000-000000000003', '0xT2', 'buy', 0.2, 500, '2026-10-03T01:00:10Z', '2026-10-03T01:00:10.001Z'),
        tradeRow('22222222-0000-4000-8000-000000000004', '0xT2', 'sell', 500, 0.15, '2026-10-03T01:00:20Z', '2026-10-03T01:00:20.001Z'),
      ],
      signals: [
        sigRow(1, '0xT1', 'T1', 'firstType', '2026-10-03T01:00:00.000Z'),
        sigRow(2, '0xT2', 'T2', 'reentryType', '2026-10-03T01:00:10.500Z'),
      ],
    },
    {
      name: 'dust_reconcile_throws',
      expId,
      trades: [
        tradeRow('33333333-0000-4000-8000-000000000001', '0xDust', 'buy', 1, 1, '2026-10-03T01:00:00Z', '2026-10-03T01:00:00.001Z'),
        tradeRow('33333333-0000-4000-8000-000000000002', '0xDust', 'sell', 1 - 5e-9, 0.5, '2026-10-03T01:01:00Z', '2026-10-03T01:01:00.001Z'),
      ],
      signals: [sigRow(3, '0xDust', 'DST', 'dustType', '2026-10-03T01:00:00.000Z')],
    },
    {
      name: 'signal_match_3000ms_strict_and_consumption',
      expId,
      trades: [
        tradeRow('44444444-0000-4000-8000-000000000001', '0xT3', 'buy', 0.2, 1000, '2026-10-03T02:00:00Z', '2026-10-03T02:00:00.001Z'),
        tradeRow('44444444-0000-4000-8000-000000000002', '0xT3', 'buy', 0.2, 1000, '2026-10-03T02:00:10Z', '2026-10-03T02:00:10.001Z'),
      ],
      signals: [
        sigRow(10, '0xT3', 'T3', 'match_first', '2026-10-03T02:00:00.500Z'),
        sigRow(11, '0xT3', 'T3', 'strict_3000_unused', '2026-10-03T02:00:13.000Z'),
        sigRow(12, '0xT3', 'T3', 'far_unused', '2026-10-03T02:00:25.000Z'),
      ],
    },
    {
      name: 'success_flag_mismatch_precheck_throws',
      expId,
      trades: [
        tradeRow('55555555-0000-4000-8000-000000000001', '0xT4', 'buy', 0.2, 1000, '2026-10-03T01:00:00Z', '2026-10-03T01:00:00.001Z', { success: false }),
      ],
      signals: [],
    },
  ];
  defs.push({
    id: 'bt.round_pnl',
    op: 'round_pnl',
    description: 'attributeRounds A–F 事故反证（连卖/分批回补/未平仓/同秒 executed_at/未匹配 unknown）+ dust 分歧固化（官方 1e-8 vs 归因 1e-11：diff=4.999999969612645e-9 > EPS 1e-9 → reconcileThrows）+ attributeExperiment 逐票对账（normal/打印表/尘对账 throw/±3000ms 严格小于与信号消耗/成功字段不一致预检 throw）。',
    sourceTest: 'spec §4.2 / §4.6 / §4.0 #5 / _test_round_pnl A–F',
    input: { roundCases, attributeExperimentCases: attrCases },
  });

  return defs;
}

function buildHourlyDefs() {
  const defs = [];
  const iso = (s) => new Date(s).toISOString();
  const expand = ['both', 'gang', 'flap', 'fourmeme', 'weird', null, undefined, ''];
  const heat = [
    { scope: 'fourmeme', newTokens: 150, gradTotal: 0 },
    { scope: 'fourmeme', newTokens: 149, gradTotal: 0 },
    { scope: 'fourmeme', newTokens: 60, gradTotal: 0 },
    { scope: 'fourmeme', newTokens: 59, gradTotal: 0 },
    { scope: 'fourmeme', newTokens: 15, gradTotal: 0 },
    { scope: 'fourmeme', newTokens: 14, gradTotal: 0 },
    { scope: 'flap', newTokens: 30, gradTotal: 0 },
    { scope: 'flap', newTokens: 0, gradTotal: 6 },
    { scope: 'total', newTokens: 180, gradTotal: 0 },
    { scope: 'total', newTokens: 0, gradTotal: 36 },
    { scope: 'gang', newTokens: 10, gradTotal: null },
    { scope: 'gang', newTokens: 0, gradTotal: 1 },
    { scope: 'gang', newTokens: 12, gradTotal: 0 },
    { scope: 'fourmeme', newTokens: 12, gradTotal: 0 },
    { scope: 'x', newTokens: 1, gradTotal: 1 },
    { scope: 'flap', newTokens: null, gradTotal: 0 },
  ];
  const tokensRows = [
    { platform: 'fourmeme', discovered_at: iso('2026-11-18T01:10:00Z') },
    { platform: 'fourmeme', discovered_at: iso('2026-11-18T01:50:00Z') },
    { platform: 'flap', discovered_at: iso('2026-11-18T02:20:00Z') },
    { platform: 'flap', discovered_at: null },
    { platform: 'flap', discovered_at: 'not-a-date' },
    { platform: null, discovered_at: iso('2026-11-18T03:00:00Z') },
    { platform: undefined, discovered_at: iso('2026-11-18T03:30:00Z') },
    { platform: 'fourmeme', discovered_at: '' },
  ];
  const gradRows = [
    { platform: 'fourmeme', token_address: '0xt1', block_time: iso('2026-11-18T04:00:00Z') },
    { platform: 'fourmeme', token_address: '0xother', block_time: iso('2026-11-18T04:30:00Z') },
    { platform: 'flap', token_address: '0xt1', block_time: null },
    { platform: 'flap', token_address: '0xt1', block_time: 'bad' },
    { platform: null, token_address: '0xt1', block_time: iso('2026-11-18T05:00:00Z') },
  ];
  const H = (s) => Date.parse(s);
  const tokensByHour1 = [[H('2026-11-18T01:00:00Z'), [['fourmeme', 2]]]];
  const gradsByHour1 = [[H('2026-11-18T01:00:00Z'), [['flap', { total: 1, discovered: 1 }]]]];
  // summary hours built explicitly
  const mkHours = (configs) => configs.map((c) => ({
    hourStart: c.hourStart,
    platforms: c.platforms,
    total: c.total,
    heat: c.heat,
  }));
  const pureInput = {
    expandPlatforms: expand,
    computeHeatLabel: heat,
    bucketTokensByHour: [
      { label: 'cross_hour_platform_null', rows: tokensRows },
      { label: 'empty', rows: [] },
    ],
    bucketGraduationsByHour: [
      { label: 'intersection_union', rows: gradRows, discoveredSet: ['0xt1'] },
      { label: 'empty', rows: [], discoveredSet: [] },
    ],
    buildHourSeries: [
      {
        label: 'spec_3_buckets_failed_flap',
        startMs: H('2026-11-18T01:10:00Z'), endMs: H('2026-11-18T03:20:00Z'),
        tokensByHour: [[H('2026-11-18T01:00:00Z'), [['fourmeme', 2]]], [H('2026-11-18T02:00:00Z'), [['flap', 1]]]],
        gradsByHour: [[H('2026-11-18T01:00:00Z'), [['flap', { total: 1, discovered: 1 }]]]],
        failed: ['flap'], platformList: ['fourmeme', 'flap'],
      },
      {
        label: 'unit_A4_00_30_to_03_00_no_platform_list',
        startMs: H('2026-11-18T00:30:00Z'), endMs: H('2026-11-18T03:00:00Z'),
        tokensByHour: tokensByHour1, gradsByHour: gradsByHour1, failed: ['flap'], platformList: null,
      },
      {
        label: 'end_exclusive_full_hour',
        startMs: H('2026-11-18T01:00:00Z'), endMs: H('2026-11-18T03:00:00Z'),
        tokensByHour: [], gradsByHour: [], failed: [], platformList: ['fourmeme'],
      },
      { label: 'end_le_start_empty', startMs: H('2026-11-18T03:00:00Z'), endMs: H('2026-11-18T03:00:00Z'), tokensByHour: [], gradsByHour: [], failed: [], platformList: [] },
    ],
    mergeHourBuckets: [
      {
        label: '4h_grid_alignment',
        granularityHours: 4,
        hours: [10, 11, 12].map((h) => ({
          hourStart: iso(`2026-11-18T${String(h).padStart(2, '0')}:00:00Z`),
          platforms: { fourmeme: { newTokens: h - 7, gradTotal: 0, gradDiscovered: 0 } },
          total: { newTokens: h - 7, gradTotal: 0, gradDiscovered: 0 },
          heat: {},
        })),
      },
      {
        label: '1d_cross_day_no_merge',
        granularityHours: 24,
        hours: [
          { hourStart: iso('2026-11-18T23:00:00Z'), platforms: { fourmeme: { newTokens: 1, gradTotal: 0, gradDiscovered: 0 } }, total: { newTokens: 1, gradTotal: 0, gradDiscovered: 0 }, heat: {} },
          { hourStart: iso('2026-11-19T01:00:00Z'), platforms: { fourmeme: { newTokens: 2, gradTotal: 0, gradDiscovered: 0 } }, total: { newTokens: 2, gradTotal: 0, gradDiscovered: 0 }, heat: {} },
        ],
      },
      {
        label: 'null_propagation',
        granularityHours: 4,
        hours: [
          { hourStart: iso('2026-11-18T10:00:00Z'), platforms: { fourmeme: { newTokens: 8, gradTotal: null, gradDiscovered: null } }, total: { newTokens: 8, gradTotal: null, gradDiscovered: null }, heat: {} },
          { hourStart: iso('2026-11-18T11:00:00Z'), platforms: { fourmeme: { newTokens: 8, gradTotal: 2, gradDiscovered: 2 } }, total: { newTokens: 8, gradTotal: 2, gradDiscovered: 2 }, heat: {} },
        ],
      },
      {
        label: 'heat_recomputed_after_merge',
        granularityHours: 4,
        hours: [
          { hourStart: iso('2026-11-18T10:00:00Z'), platforms: { fourmeme: { newTokens: 35, gradTotal: 0, gradDiscovered: 0 } }, total: { newTokens: 35, gradTotal: 0, gradDiscovered: 0 }, heat: {} },
          { hourStart: iso('2026-11-18T11:00:00Z'), platforms: { fourmeme: { newTokens: 35, gradTotal: 0, gradDiscovered: 0 } }, total: { newTokens: 35, gradTotal: 0, gradDiscovered: 0 }, heat: {} },
        ],
      },
      {
        label: 'granularity_invalid_0_falls_back_1h',
        granularityHours: 0,
        hours: [
          { hourStart: iso('2026-11-18T10:00:00Z'), platforms: { fourmeme: { newTokens: 1, gradTotal: 0, gradDiscovered: 0 } }, total: { newTokens: 1, gradTotal: 0, gradDiscovered: 0 }, heat: {} },
          { hourStart: iso('2026-11-18T11:00:00Z'), platforms: { fourmeme: { newTokens: 2, gradTotal: 0, gradDiscovered: 0 } }, total: { newTokens: 2, gradTotal: 0, gradDiscovered: 0 }, heat: {} },
        ],
      },
      { label: 'empty', granularityHours: 4, hours: [] },
    ],
    buildSummary: [
      {
        label: 'peak_tie_keeps_first_and_platforms_total_dup',
        platforms: ['fourmeme', 'flap'],
        hours: mkHours([
          { hourStart: iso('2026-11-18T01:00:00Z'), platforms: { fourmeme: { newTokens: 10, gradTotal: 0, gradDiscovered: 0 }, flap: { newTokens: 0, gradTotal: 0, gradDiscovered: 0 } }, total: { newTokens: 10, gradTotal: 0, gradDiscovered: 0 }, heat: { fourmeme: 'cold', flap: 'cold', total: 'cold' } },
          { hourStart: iso('2026-11-18T02:00:00Z'), platforms: { fourmeme: { newTokens: 5, gradTotal: 1, gradDiscovered: 0 }, flap: { newTokens: 0, gradTotal: 0, gradDiscovered: 0 } }, total: { newTokens: 5, gradTotal: 1, gradDiscovered: 0 }, heat: { fourmeme: 'cold', flap: 'cold', total: 'cold' } },
          { hourStart: iso('2026-11-18T03:00:00Z'), platforms: { fourmeme: { newTokens: 10, gradTotal: 0, gradDiscovered: 0 }, flap: { newTokens: 0, gradTotal: 0, gradDiscovered: 0 } }, total: { newTokens: 10, gradTotal: 0, gradDiscovered: 0 }, heat: { fourmeme: 'cold', flap: 'cold', total: 'cold' } },
        ]),
      },
      {
        label: 'all_total_grad_null_peak_null',
        platforms: ['fourmeme'],
        hours: mkHours([
          { hourStart: iso('2026-11-18T01:00:00Z'), platforms: { fourmeme: { newTokens: 2, gradTotal: null, gradDiscovered: null } }, total: { newTokens: 2, gradTotal: null, gradDiscovered: null }, heat: { fourmeme: null, total: null } },
          { hourStart: iso('2026-11-18T02:00:00Z'), platforms: { fourmeme: { newTokens: 2, gradTotal: 5, gradDiscovered: 1 } }, total: { newTokens: 2, gradTotal: null, gradDiscovered: null }, heat: { fourmeme: 'cold', total: null } },
        ]),
      },
      {
        label: 'empty_hours',
        platforms: ['fourmeme', 'flap'],
        hours: [],
      },
    ],
  };
  defs.push({
    id: 'bt.hourly_stats.pure',
    op: 'hourly_stats.pure',
    description: 'ExperimentHourlyStatsService 纯函数：expandPlatforms/computeHeatLabel 阈值边界与 null 传播/bucketTokensByHour/bucketGraduationsByHour/buildHourSeries（首尾整点桶、end 排他、failed 平台 null 传播到 total/heat）/mergeHourBuckets（4h/1d 网格、null 传播、heat 重算、granularity 非法回落 1h）/buildSummary（heatCounts、peakHour 平手保先、全 null→null、platforms 含 total 键重复）。',
    sourceTest: 'spec §4.3 / §4.6 / _test_experiment_hourly_stats A 段',
    input: pureInput,
  });

  // orchestration cases
  const baseRow = (over = {}) => Object.assign({
    id: 'exp-1', experiment_name: '测试实验', trading_mode: 'virtual', status: 'completed',
    started_at: '2026-11-18T00:30:00Z', stopped_at: '2026-11-18T12:00:00Z',
    created_at: '2026-11-18T00:20:00Z', config: { platform: 'both' },
  }, over);
  const baseGradRows = [
    { platform: 'fourmeme', token_address: '0xt1', block_time: iso('2026-11-18T04:00:00Z') },
    { platform: 'fourmeme', token_address: '0xother', block_time: iso('2026-11-18T04:30:00Z') },
    { platform: 'flap', token_address: '0xt3', block_time: iso('2026-11-18T05:00:00Z') },
  ];
  const baseTokenRows = [
    { token_address: '0xt1', platform: 'fourmeme', discovered_at: iso('2026-11-18T01:10:00Z') },
    { token_address: '0xt2', platform: 'fourmeme', discovered_at: iso('2026-11-18T02:20:00Z') },
    { token_address: '0xt3', platform: 'flap', discovered_at: iso('2026-11-18T03:30:00Z') },
    { token_address: '0xt4', platform: 'flap', discovered_at: null },
  ];
  const orchCases = [
    {
      name: 'normal_both_experiment',
      script: { experimentsRow: baseRow(), tokenPages: [baseTokenRows], gradRows: baseGradRows },
    },
    {
      name: 'backtest_source_experiment_empty_tokens',
      script: {
        experimentsRow: baseRow({ config: { platform: 'fourmeme', backtest: { sourceExperimentId: 'SRC1', startTime: '2026-11-18T02:00:00Z', endTime: '2026-11-18T05:00:00Z' } } }),
        tokenPages: [[]], gradRows: [],
      },
    },
    {
      name: 'dirty_window_missing_start_source_platform_both',
      script: {
        experimentsRow: baseRow({ started_at: null, created_at: 'bad', config: { platform: 'both' } }),
        tokenPages: [[]], gradRows: [],
      },
    },
    {
      name: 'dirty_window_end_le_start',
      script: {
        experimentsRow: baseRow({ started_at: '2026-11-18T12:00:00Z', stopped_at: '2026-11-18T12:00:00Z', created_at: '2026-11-18T12:00:00Z' }),
        tokenPages: [[]], gradRows: [],
      },
    },
    {
      name: 'platform_set_from_valid_tokensByHour',
      script: {
        experimentsRow: baseRow({ started_at: '2026-11-18T01:00:00Z', stopped_at: '2026-11-18T02:00:00Z', config: { platform: 'fourmeme' } }),
        tokenPages: [[
          { token_address: '0xa', platform: 'fourmeme', discovered_at: iso('2026-11-18T01:10:00Z') },
          { token_address: '0xb', platform: 'flap', discovered_at: iso('2026-11-18T01:20:00Z') },
          { token_address: '0xc', platform: 'gang', discovered_at: null },
        ]],
        gradRows: [],
      },
    },
    {
      name: 'grad_mismatch_platform_error_null_propagation',
      script: {
        experimentsRow: baseRow(),
        tokenPages: [baseTokenRows],
        gradFail: { fourmeme: { always: true, mismatch: true, mismatchCount: 5 } },
        gradRows: baseGradRows.filter((r) => r.platform === 'flap'),
      },
    },
    {
      name: 'grad_count_null_platform_error',
      script: {
        experimentsRow: baseRow(),
        tokenPages: [baseTokenRows],
        gradFail: { flap: { times: 1, countNull: true } },
        gradRows: baseGradRows,
      },
    },
    {
      name: 'grad_retry_two_failures_then_success',
      script: {
        experimentsRow: baseRow({ started_at: '2026-11-18T01:00:00Z', stopped_at: '2026-11-18T02:00:00Z', config: { platform: 'fourmeme' } }),
        tokenPages: [[]],
        gradFail: { fourmeme: { times: 2, error: { message: 'grad transient' } } },
        gradRows: [{ platform: 'fourmeme', token_address: '0xg', block_time: iso('2026-11-18T01:10:00Z') }],
      },
    },
    {
      name: 'grad_fail_three_attempts',
      script: {
        experimentsRow: baseRow({ started_at: '2026-11-18T01:00:00Z', stopped_at: '2026-11-18T02:00:00Z', config: { platform: 'fourmeme' } }),
        tokenPages: [[]],
        gradFail: { fourmeme: { always: true, error: { message: 'grad boom' } } },
        gradRows: [],
      },
    },
    {
      name: 'grad_bisection_count_gt_1000',
      includeFullHours: false,
      script: {
        experimentsRow: baseRow({ started_at: '2026-11-18T01:00:00Z', stopped_at: '2026-11-18T02:00:00Z', config: { platform: 'fourmeme' } }),
        tokenPages: [[]],
        gradBulk: { platform: 'fourmeme', count: 1200, startMs: Date.parse('2026-11-18T01:00:00Z'), endMs: Date.parse('2026-11-18T01:15:00Z'), prefix: '0xbulk' },
      },
    },
    {
      name: 'token_pages_30_full_truncated',
      includeFullHours: false,
      compactCalls: true,
      script: {
        experimentsRow: baseRow({ started_at: '2026-11-18T01:00:00Z', stopped_at: '2026-11-18T02:00:00Z', config: { platform: 'fourmeme' } }),
        tokenPagesRepeat: { pages: 30, perPage: 1000, platform: 'fourmeme', discovered_at: iso('2026-11-18T01:10:00Z'), token_addressPrefix: '0xp' },
        gradRows: [],
      },
    },
    {
      name: 'cache_hit_and_refresh',
      callsPlan: [{}, {}, { refresh: true }],
      script: { experimentsRow: baseRow(), tokenPages: [baseTokenRows], gradRows: baseGradRows },
    },
    {
      name: 'metadata_error_with_message_suffix',
      script: { experimentsRow: null, experimentsError: { message: 'db down' } },
    },
    {
      name: 'window_clamped_45d',
      includeFullHours: false,
      compactCalls: true,
      script: {
        experimentsRow: baseRow({ started_at: '2026-01-01T00:00:00Z', stopped_at: '2026-03-01T00:00:00Z', config: { platform: 'fourmeme' } }),
        tokenPages: [[]], gradRows: [],
      },
    },
  ];
  defs.push({
    id: 'bt.hourly_stats.orchestration',
    op: 'hourly_stats.orchestration',
    description: 'Hourly 编排（假 client）：普通 both 12 桶/双口径；backtest source+config 窗口；dirty window（windowSource=missing、summary 平台取 expandPlatforms）；平台集来自 tokensByHour 有效行（无效 discovered_at 不带平台）；毕业失配/count null/重试最多3次(2×1000ms)/耗尽平台失败 null 传播；count>1000 ms 二分；token 30 满页截断（恰 30000 行）；缓存 60s HIT 与 refresh；元数据错误文案含（message）且顶层 status=404；45d clamp（windowEndSource=clamped）；查询红线（wss_events 无 order、单平台 eq）；每条结果带 logs{info,warn,error}（StubLogger 第三参 message，真实服务调用）。',
    sourceTest: 'spec §4.3 / §4.6 / QA B4 + B7 / 非阻断#6',
    input: { cases: orchCases },
  });
  return defs;
}

function buildPlannerDefs() {
  const s = Date.UTC(2026, 11, 14, 7, 50, 0);
  const e = Date.UTC(2026, 11, 16, 7, 50, 0);
  const scopeCases = [
    { label: 'window', experimentId: 'id1', config: { backtest: { startTime: new Date(s).toISOString(), endTime: new Date(e).toISOString() } } },
    { label: 'source', experimentId: 'id2', config: { backtest: { sourceExperimentId: 'src-abc' } } },
    { label: 'case_upper', experimentId: 'id3', config: { backtest: { caseCollectionId: 'ABCD-UUID' } } },
    { label: 'bad_times_fallback_exp', experimentId: 'id4', config: { backtest: { startTime: 'bad', endTime: 'bad2' } } },
    { label: 'cacheEnabled_false_not_freezable', experimentId: 'id5', config: { backtest: { sourceExperimentId: 's', cacheEnabled: false } } },
    { label: 'priority_source_case_window', experimentId: 'id6', config: { backtest: { sourceExperimentId: 'S', caseCollectionId: 'C', startTime: new Date(s).toISOString(), endTime: new Date(e).toISOString() } } },
    { label: 'priority_case_over_window', experimentId: 'id7', config: { backtest: { caseCollectionId: 'AbC', startTime: new Date(s).toISOString(), endTime: new Date(e).toISOString() } } },
    { label: 'empty_source_falls_through', experimentId: 'id8', config: { backtest: { sourceExperimentId: '', caseCollectionId: 'Xy', startTime: '', endTime: '' } } },
    { label: 'no_config', experimentId: 'id9', config: null },
    { label: 'start_only_fallback_exp', experimentId: 'id10', config: { backtest: { startTime: new Date(s).toISOString() } } },
  ];
  const keyCases = [
    { kind: 'window', label: 'spec_window', startMs: s, endMs: e },
    { kind: 'window', label: 'ms_precision', startMs: s + 123, endMs: e + 456 },
    { kind: 'case', label: 'case_upper', id: 'ABCD-UUID' },
  ];
  const tasks = (spec) => spec.map(([id, scope, freezable]) => (freezable === undefined ? { id, scope } : { id, scope, freezable }));
  const plannerScenarios = [
    {
      name: 'auto_basic_B1_to_B11',
      mode: 'auto',
      tasks: tasks([['A1', 'A'], ['A2', 'A'], ['B1', 'B'], ['B2', 'B']]),
      steps: [
        { op: 'startNext' }, { op: 'startNext' }, { op: 'next' },
        { op: 'finish', taskId: 'A1', ok: true },
        { op: 'startNext' }, { op: 'next' },
        { op: 'finish', taskId: 'B1', ok: true },
        { op: 'startNext' }, { op: 'state' },
        { op: 'finish', taskId: 'A2', ok: true }, { op: 'state' },
        { op: 'finish', taskId: 'B2', ok: true }, { op: 'state' },
      ],
    },
    {
      name: 'auto_concurrent_frozen_same_scope',
      mode: 'auto',
      tasks: tasks([['A1', 'A'], ['A2', 'A'], ['A3', 'A']]),
      steps: [
        { op: 'startNext' }, { op: 'finish', taskId: 'A1', ok: true },
        { op: 'startNext' }, { op: 'startNext' }, { op: 'state' },
        { op: 'finish', taskId: 'A3', ok: true },
        { op: 'finish', taskId: 'A2', ok: true }, { op: 'state' },
      ],
    },
    {
      name: 'off_mode_serial_same_scope_parallel_diff',
      mode: 'off',
      tasks: tasks([['A1', 'A'], ['A2', 'A'], ['B1', 'B']]),
      steps: [
        { op: 'startNext' }, { op: 'startNext' }, { op: 'next' },
        { op: 'finish', taskId: 'A1', ok: true },
        { op: 'startNext' }, { op: 'finish', taskId: 'B1', ok: true },
        { op: 'finish', taskId: 'A2', ok: true }, { op: 'state' },
      ],
    },
    {
      name: 'all_mode_all_frozen_and_nonfreezable_waits',
      mode: 'all',
      tasks: tasks([['A1', 'A'], ['A2', 'A'], ['B1', 'B', false]]),
      steps: [
        { op: 'startNext' }, { op: 'startNext' }, { op: 'next' }, { op: 'state' },
        { op: 'finish', taskId: 'A1', ok: true },
        { op: 'finish', taskId: 'A2', ok: true },
        { op: 'startNext' }, { op: 'finish', taskId: 'B1', ok: true }, { op: 'state' },
      ],
    },
    {
      name: 'all_nonfreezable_same_scope_waits',
      mode: 'all',
      tasks: tasks([['A1', 'A'], ['A2', 'A', false]]),
      steps: [
        { op: 'startNext' }, { op: 'startNext' }, { op: 'next' }, { op: 'state' },
        { op: 'finish', taskId: 'A1', ok: true },
        { op: 'startNext' }, { op: 'finish', taskId: 'A2', ok: true }, { op: 'state' },
      ],
    },
    {
      name: 'auto_warm_fail_then_retry_D1_D4',
      mode: 'auto',
      tasks: tasks([['A1', 'A'], ['A2', 'A'], ['A3', 'A']]),
      steps: [
        { op: 'startNext' }, { op: 'finish', taskId: 'A1', ok: false }, { op: 'state' },
        { op: 'startNext' }, { op: 'next' },
        { op: 'finish', taskId: 'A2', ok: true },
        { op: 'startNext' }, { op: 'finish', taskId: 'A3', ok: true }, { op: 'state' },
      ],
    },
    {
      name: 'auto_frozen_fail_invalidates_snapshot_D7_D8',
      mode: 'auto',
      tasks: tasks([['A1', 'A'], ['A2', 'A'], ['A3', 'A']]),
      steps: [
        { op: 'startNext' }, { op: 'finish', taskId: 'A1', ok: true },
        { op: 'startNext' }, { op: 'finish', taskId: 'A2', ok: false }, { op: 'state' },
        { op: 'startNext' }, { op: 'finish', taskId: 'A3', ok: true }, { op: 'state' },
      ],
    },
    {
      name: 'auto_frozen_running_blocks_nonfreezable_D5_D6',
      mode: 'auto',
      tasks: tasks([['A1', 'A'], ['A2', 'A'], ['A3', 'A', false]]),
      steps: [
        { op: 'startNext' }, { op: 'finish', taskId: 'A1', ok: true },
        { op: 'startNext' }, { op: 'next' },
        { op: 'finish', taskId: 'A2', ok: true },
        { op: 'startNext' }, { op: 'finish', taskId: 'A3', ok: true }, { op: 'state' },
      ],
    },
    {
      name: 'auto_nonfreezable_serial',
      mode: 'auto',
      tasks: tasks([['A1', 'A', false], ['A2', 'A', false]]),
      steps: [
        { op: 'startNext' }, { op: 'next' },
        { op: 'finish', taskId: 'A1', ok: true },
        { op: 'startNext' }, { op: 'finish', taskId: 'A2', ok: true }, { op: 'state' },
      ],
    },
    {
      name: 'error_onStart_non_pending',
      mode: 'auto',
      tasks: tasks([['A1', 'A']]),
      steps: [
        { op: 'startTask', taskId: 'A1', frozen: false },
        { op: 'startTask', taskId: 'A1', frozen: false },
      ],
    },
    {
      name: 'error_onFinish_non_running',
      mode: 'auto',
      tasks: tasks([['A1', 'A']]),
      steps: [{ op: 'finish', taskId: 'A1', ok: true }],
    },
    {
      name: 'ok_nonboolean_false',
      mode: 'auto',
      tasks: tasks([['A1', 'A'], ['A2', 'A']]),
      steps: [
        { op: 'startNext' }, { op: 'finish', taskId: 'A1', ok: 1 }, { op: 'state' },
        { op: 'startNext' }, { op: 'finish', taskId: 'A2', ok: 'true' }, { op: 'state' },
      ],
    },
    {
      name: 'invalid_mode_throws',
      mode: 'bogus',
      tasks: tasks([['A1', 'A']]),
      steps: [],
    },
    {
      name: 'empty_tasks_allDone',
      mode: 'auto',
      tasks: [],
      steps: [{ op: 'next' }, { op: 'state' }],
    },
  ];
  const runnerLog = (id, opts = {}) => {
    const lines = [
      `[2026-12-24T00:00:00.000Z] [INFO][BacktestEngine][${id}] ✅ 回放完成，耗时 1.0s | 初始 1 → 最终 2 BNB | 收益 +1.0 | 信号 2/3 | 交易 1（成功 1 失败 0）| 预载 0`,
      `[2026-12-24T00:00:01.000Z] [INFO][BacktestEngine][${id}] 📊 收益统计已写入: 3 票 | 胜率 33.3% | 净额 +0.2500 BNB | 收益率 +6.25%`,
      `[2026-12-24T00:00:00.500Z] [INFO][AbstractTradingEngine][${id}] 📦 策略包解析 | trading-standard-v1 v185 | 买3/30 腿 卖8/21 腿`,
      `[2026-12-24T00:00:00.600Z] [INFO][AbstractTradingEngine][${id}] 🧭 pointType 模块启用 | PT333`,
      `[2026-12-24T00:00:00.700Z] [INFO][AbstractTradingEngine][${id}] 🧭 pointType 激活（注册表缺省）| 激活 normal,market_maker_regular_pit | 未激活 x | 专属腿停用 none`,
      `[2026-12-24T00:00:00.800Z] [INFO][AbstractTradingEngine][${id}] 🧭 点位类型 停用提示 | 未激活 some_type`,
    ];
    return lines.join('\n') + '\n';
  };
  const runnerParseCases = [
    {
      name: 'ok_full_frozen_elapsed_round',
      task: { id: 'exp1', scope: 'win-20261214t075000000z_20261216t075000000z' },
      frozen: true, code: 0, signal: null, timedOut: false, elapsedMs: 1234,
      logFiles: [{ name: 'experiment-exp1-2026-12-24.log', content: runnerLog('exp1'), mtimeMs: Date.UTC(2026, 11, 24, 1, 0, 0) }],
    },
    {
      name: 'ok_warm_elapsed_round_1500',
      task: { id: 'exp2', scope: 'src:src-abc' },
      frozen: false, code: 0, signal: null, timedOut: false, elapsedMs: 1500,
      logFiles: [{ name: 'experiment-exp2-2026-12-24.log', content: runnerLog('exp2'), mtimeMs: Date.UTC(2026, 11, 24, 1, 0, 0) }],
    },
    {
      name: 'markers_nonzero_no_stats',
      task: { id: 'exp3', scope: 'exp:exp3' },
      frozen: false, code: 0, signal: null, timedOut: false, elapsedMs: 1000,
      logFiles: [{
        name: 'experiment-exp3-2026-12-24.log',
        content: [
          '[t] [ERROR][BacktestEngine][exp3] 回放执行失败: boom',
          '[t] [WARN][x][exp3] 回放代币落库失败 | tok1',
          '[t] [WARN][x][exp3] 因子卖出过滤拦截行落库失败（已吞）',
          '[t] [WARN][x][exp3] 因子门异常（fail-open 放行） | a',
          '[t] [WARN][x][exp3] 因子门异常（fail-open 放行） | b',
          '[t] [WARN][x][exp3] 因子门异常（fail-open 放行） | c',
          '[t] [ERROR][BacktestEngine][exp3] second error line',
          '[t] [INFO][x][exp3] 📦 策略包解析 | trading-standard-v1 v185 | ok',
          '[t] [INFO][x][exp3] 🧭 pointType 模块启用 | PT333',
        ].join('\n') + '\n',
        mtimeMs: Date.UTC(2026, 11, 24, 1, 0, 0),
      }],
    },
    {
      name: 'missing_pack_pt_and_no_stats',
      task: { id: 'exp4', scope: 'exp:exp4' },
      frozen: true, code: 0, signal: null, timedOut: false, elapsedMs: 0,
      logFiles: [{
        name: 'experiment-exp4-2026-12-24.log',
        content: '[t] [INFO][x][exp4] something else\n',
        mtimeMs: Date.UTC(2026, 11, 24, 1, 0, 0),
      }],
    },
    {
      name: 'timedout_signal_kill',
      task: { id: 'exp5', scope: 'exp:exp5' },
      frozen: false, code: null, signal: 'SIGTERM', timedOut: true, elapsedMs: 3600000,
      logFiles: [{ name: 'experiment-exp5-2026-12-24.log', content: runnerLog('exp5'), mtimeMs: Date.UTC(2026, 11, 24, 1, 0, 0) }],
    },
    {
      name: 'missing_log_short_shape',
      task: { id: 'exp6', scope: 'exp:exp6' },
      frozen: false, code: 0, signal: null, timedOut: false, elapsedMs: 500,
      logFiles: [],
    },
    {
      name: 'newest_log_by_mtime',
      task: { id: 'exp7', scope: 'exp:exp7' },
      frozen: false, code: 0, signal: null, timedOut: false, elapsedMs: 2000,
      logFiles: [
        { name: 'experiment-exp7-2026-12-23.log', content: '[old] no markers\n', mtimeMs: Date.UTC(2026, 11, 23, 1, 0, 0) },
        { name: 'experiment-exp7-2026-12-24.log', content: runnerLog('exp7'), mtimeMs: Date.UTC(2026, 11, 24, 2, 0, 0) },
      ],
    },
    {
      name: 'chinese_emoji_utf16_truncation',
      task: { id: 'exp8', scope: 'win-20261214t075000000z_20261216t075000000z' },
      frozen: true, code: 0, signal: null, timedOut: false, elapsedMs: 1234,
      logFiles: [{
        name: 'experiment-exp8-2026-12-24.log',
        content: [
          '[t] [INFO][x][exp8] ✅ 回放完成 | 中文😀',
          '[t] [INFO][x][exp8] 📊 收益统计已写入: 1 票 | 胜率 100.0% | 净额 +0.1000 BNB | 收益率 +10.00%',
          `[t] [INFO][x][exp8] 📦 策略包解析 | trading-standard-v1 v185 | ${'中文😀abc'.repeat(40)}`,
          `[t] [INFO][x][exp8] 🧭 pointType 模块启用 | PT333 | ${'中文😀xyz'.repeat(30)}`,
          `[t] [INFO][x][exp8] 🧭 点位类型 激活 | ${'甲😀乙'.repeat(120)}`,
          `[t] [INFO][x][exp8] 🧭 pointType 不激活 | ${'丙😀丁'.repeat(120)}`,
          `[t] [INFO][x][exp8] 🧭 点位类型 停用 | 3`,
          `[t] [INFO][x][exp8] 🧭 pointType 激活 | 4`,
          `[t] [INFO][x][exp8] 🧭 点位类型 激活 | 5-should-be-sliced-off`,
        ].join('\n') + '\n',
        mtimeMs: Date.UTC(2026, 11, 24, 1, 0, 0),
      }],
    },
  ];
  const plannerDef = {
    id: 'bt.runner.scope_planner',
    op: 'runner.scope_planner',
    description: 'backtest-parallel-plan 纯调度：windowScopeKey ≡ BacktestEngine.buildWindowCacheScopeKey；computeTaskScope 全分支（src:<id> / case:<lower> ≠ case-<lower>、src 原样、window、exp fallback、cacheEnabled=false、优先级 source>case>window、空串跳过）；createPlanner auto/off/all 状态机真值表（warm 串行、warm 成功→frozen 并发、warm 失败→重 warm、frozen 失败→snapshotReady 作废、frozen 运行阻塞非冻结、非 freezable 串行、all 非 freezable 等待）、onStart/onFinish 错误文案、ok===true 严格、非法 FROZEN_MODE throw、空任务 allDone。',
    sourceTest: 'spec §5.1 / §5.5 / _test_backtest_parallel_runner A–D',
    input: { scopeCases, keyCases, plannerScenarios },
  };
  const runnerParseDef = {
    id: 'bt.runner.task_result_parse',
    op: 'runner.task_result_parse',
    description: 'run-backtests-parallel.cjs collectTaskResult 日志解析（真实源码函数求值 + fake fs/logs/git）：完整性三条 E/W/G 逐行 includes 计数；lastLineWith/afterLastMarker/afterLastBracket 截取 STATS/REPLAY/PACK(260)/PT(200)/TYPES(前4行 each300 多行)；doneText 字段顺序；失败 note 文案（退出码/三条/无收益统计/无主包/无 PT/超时）；LOG=NONE 短形状；最新 mtime 日志选择（>= 后到覆盖）；中文/emoji .slice UTF-16 截断；elapsed Math.round 与 summaryLine。',
    sourceTest: 'spec §5.2.4 / §5.5 / QA §5',
    notes: {
      paths: 'outPath 使用真实 runner 公式 path.join(LOG_DIR, `run-parallel-${TAG}-${task.id}.out`)（TAG=tag）；doneText 内 LOG= 路径规范化为 __TMP__/wt/logs/...；git rev-parse 由 mock 返回 abc1234。',
      serialDiff: 'serial 脚本的 grep/sed/cut 解析为 shell 实现（未导出，无单测）；本 fixture 覆盖 parallel 规则（与 serial 等价性依赖 sed 贪婪/cut 字节差异，见 spec §5.3 差异表与 RN-OQ-12）。',
    },
    input: { cases: runnerParseCases },
  };
  return [plannerDef, runnerParseDef];
}

/* __MORE_DOMAINS__ */

async function main() {
  const args = process.argv.slice(2);
  let outDir = OUT_DIR;
  let selfCheck = false;
  let only = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' && args[i + 1]) outDir = path.resolve(args[++i]);
    else if (args[i] === '--self-check') selfCheck = true;
    else if (args[i] === '--only' && args[i + 1]) only = args[++i];
    else if (args[i] === '--help' || args[i] === '-h') {
      console.log('用法: node scripts/rust-parity/record-m2-cache-stats-fixtures.cjs [--out <dir>] [--self-check] [--only <domain>]');
      process.exit(0);
    }
  }
  // OUT_DIR 固定用于 buildFixtureFile，--out 通过覆盖宏实现
  console.log(`spec sha256 = ${SPEC_SHA256}`);
  if (!SPEC_SHA256.startsWith('863f27e8') && !SPEC_SHA256.startsWith('663febc2')) {
    console.warn(`⚠️ spec sha256 不在已知基线（v2=863f27e8 / v2.1=663febc2）: ${SPEC_SHA256}`);
  }
  const files = [];
  const domains = [];
  if (!only || only === 'tick_cache' || only === 'tick-cache') {
    domains.push({
      domain: 'tick-cache',
      relFile: 'tick-cache/tick_cache.json',
      module: 'richer-backtest.tick_cache',
      jsModules: [
        'src/trading-engine/core/BacktestTickCache.js',
        'src/trading-engine/implementations/BacktestEngine.js',
        'src/trading-engine/core/token-create-meta.js',
      ],
      defs: buildTickCacheDefs(),
    });
  }
  if (!only || only === 'write_buffer' || only === 'write-buffer') {
    domains.push({
      domain: 'write-buffer',
      relFile: 'write-buffer/write_buffer.json',
      module: 'richer-backtest.write_buffer',
      jsModules: [
        'src/trading-engine/backtest/BacktestWriteBuffer.js',
        'src/trading-engine/implementations/BacktestEngine.js',
        'src/trading-engine/entities/TradeSignal.js',
        'src/trading-engine/entities/Trade.js',
        'src/web/services/ExperimentDataService.js',
      ],
      defs: buildWriteBufferDefs(),
    });
  }
  if (!only || only === 'stats' || only === 'round_pnl') {
    domains.push({
      domain: 'stats',
      relFile: 'stats/stats.json',
      module: 'richer-backtest.stats',
      jsModules: [
        'src/web/services/ExperimentStatsService.js',
        'scripts/tmp-round-pnl.cjs',
        'src/trading-engine/implementations/BacktestEngine.js',
      ],
      defs: buildStatsDefs(),
    });
  }
  if (!only || only === 'hourly' || only === 'hourly_stats') {
    domains.push({
      domain: 'hourly',
      relFile: 'hourly/hourly_stats.json',
      module: 'richer-web.hourly_stats',
      jsModules: [
        'src/web/services/ExperimentHourlyStatsService.js',
      ],
      defs: buildHourlyDefs(),
    });
  }
  if (!only || only === 'runner' || only === 'planner') {
    domains.push({
      domain: 'runner',
      relFile: 'runner/scope_planner.json',
      module: 'richer-cli.parallel_plan',
      jsModules: [
        'scripts/lib/backtest-parallel-plan.cjs',
        'src/trading-engine/implementations/BacktestEngine.js',
      ],
      defs: buildPlannerDefs(),
    });
  }
  const written = [];
  for (const d of domains) {
    const abs = path.join(outDir, d.relFile);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const fixtures = [];
    const summaries = [];
    for (const def of d.defs) {
      if (!def.id) throw new Error('fixture 缺 id');
      const inputEnc = encode(def.input);
      validateEncoded(inputEnc);
      const expectedEnc = await H.executeFixtureDef({ op: def.op, input: def.input });
      validateEncoded(expectedEnc);
      fixtures.push({ id: def.id, op: def.op, description: def.description, sourceTest: def.sourceTest || null, notes: def.notes || null, input: inputEnc, expected: expectedEnc });
      summaries.push({ id: def.id, op: def.op, expectedBytes: Buffer.byteLength(JSON.stringify(expectedEnc), 'utf8') });
    }
    const doc = {
      schemaVersion: 1,
      file: d.relFile,
      module: d.module,
      jsModule: d.jsModules,
      baselineCommit: BASELINE_COMMIT,
      generatedBy: GENERATED_BY,
      spec: SPEC_REL,
      specSha256: SPEC_SHA256,
      specShaNote: SPEC_SHA_NOTE,
      jsModuleSha256: Object.fromEntries(d.jsModules.map((rel) => [rel, sha256Hex(fs.readFileSync(path.join(ROOT, rel)))])),
      clock: { frozenNowMs: H.FROZEN_NOW_MS, frozenNowIso: H.FROZEN_NOW_ISO, tz: 'UTC', tzOffset: 0, timerPolicy: 'setTimeout 请求延迟记录到 timerDelays 后立即触发（虚拟定时器）' },
      tolerance: { nonFloat: 'exact', floatAbs: 1e-9, floatRel: 1e-9, note: '非浮点/整数/布尔/字符串/数组序严格；浮点 abs/rel ≤1e-9；缺失键 ≠ null' },
      fixtures,
    };
    fs.writeFileSync(abs, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    const bytes = fs.statSync(abs).size;
    const sha = sha256Hex(fs.readFileSync(abs));
    written.push({ domain: d.domain, file: d.relFile, bytes, sha256: sha, fixtureCount: fixtures.length, fixtures: summaries });
    console.log(`  [${d.domain}] ${d.relFile}: ${fixtures.length} fixtures / ${bytes} bytes / sha256=${sha.slice(0, 16)}…`);
    for (const s of summaries) console.log(`      - ${s.id} (${s.op}) expected≈${s.expectedBytes}B`);
  }
  // index.json
  if (!only) {
    const index = {
      schemaVersion: 1,
      generatedBy: GENERATED_BY,
      baselineCommit: BASELINE_COMMIT,
      spec: SPEC_REL,
      specSha256: SPEC_SHA256,
      specShaNote: SPEC_SHA_NOTE,
      clock: { frozenNowMs: H.FROZEN_NOW_MS, frozenNowIso: H.FROZEN_NOW_ISO, tz: 'UTC' },
      encoding: {
        codec: 'scripts/rust-parity/core-fixture-codec.cjs',
        conventions: 'NaN/±Infinity/-0→$jsNumber; undefined→$jsUndefined; Set→$jsSet; Map→$jsMap; Error→$jsThrow',
      },
      rustHarnessGuide: {
        general: '每个 fixture 含 {id, op, input(编码), expected(编码)}；expected 为 JS oracle 原始返回值编码，Rust 侧直接解码/解释对比；缺失键≠null；浮点 abs/rel ≤1e-9，其余严格。',
        ops: {
          'tick_cache.sample_js_base': '输出 {gzipBytes,gzipSha256,payloadBytes,payloadSha256,lineCount,newlineCount,headerHex10,trailerHex8,metaRaw,metaSha256,meta,firstLines,lastLines,firstRow,lastRow,idsStrictlyIncreasing,firstId,lastId}；input.path 为仓库相对路径；完整 2.99MB 样本路径见 largeFixtures（<REMOTE_182_WT> 占位）。',
          'tick_cache.json_serialization': 'stringifyCases/parseStringifyCases/sidecarNumeric 为 JSON.stringify 逐字节文本；cacheWrite 为真实 BacktestTickCache MISS 落盘 payload 文本/sha/bytes/meta/artifacts。',
          'tick_cache.concurrent_dedup': '同 key 两并发 getOrFetch：fetch1Calls/fetch2Calls、sameResultRef、sameRowsRef、r1/r2、pendingBeforeRelease/pendingAfter。',
          'runner.task_result_parse': 'results[].{out{ok,result{ok,doneText,logPath,summaryLine}|error},noteLines}；真实 collectTaskResult 源码函数在 fake fs/process/execSync 下执行；outPath=run-parallel-<TAG>-<task.id>.out（TAG=tag）；LOG 路径规范化为 __TMP__；noteLines 含 frozen 时钟 ISO。',
          'tick_cache.flows': 'input.cases[].runs[]: 真实 BacktestTickCache.getOrFetch 脚本。run.outcome {ok,result{source,rows}|error}；calls 为脚本回调调用序；logs 三参日志；artifacts {files[{path,bytes,sha256?,text?,json?,payloadBytes,payloadSha256?,payloadText?,headerHex10,trailerHex8,gunzipError?}],dirs}（path 相对缓存根；__TMP__ 占位）；scopeDirExists。Rust 写侧 gzipBytes 按自身实际 size 自洽，比对 payload 字节/sha 与 meta 除 gzipBytes 外字段。',
          'tick_cache.helpers': 'readMeta/validateRowId/metaJson*/hasClear/getOrFetchValidation 直调结果。',
          'tick_cache.sidecars': 'tokenMeta/graduation 两组 phases：驱动真实 _loadTokenMetadataFromEvents/_loadGraduationEvents；artifacts 内 sidecar 文件 text 为逐字节契约（savedAt 已冻结）；queries 含表名/操作序；frozen phase 断言 queries=[] & getClientCalls=0。',
          'tick_cache.probe_shapes': 'results[].{queries[{table,kind,ops,outcome,dataLength,count,error}],outcome{ok,result{rowCount,idsSha256,firstId,lastId,rows?}|error},processedDataPoints,logs,timerDelays}；kind∈probe/anchor/head/count/keyset。timerDelays 为虚拟 setTimeout 请求延迟序列（最多尝试3次=1初试+2重试→[1000,1000]）。',
          'tick_cache.engine_load': 'phases 顺序执行 _loadWssTicks；outcome.ticks 为组装后的回放 tick 对象（无 block_time）；processedDataPoints；logs/queries 已按内容排序（并发完成序不可确定）；artifacts。',
          'write_buffer.opts_coercion': 'results[].{fields,_dbWrite*,_signalUpdateConcurrency, probeRetry?{stats,calls,callsCount,logs,timerDelays}}。',
          'write_buffer.scenario': 'actions 为按序动作与执行结果（flush stats/ok）；finalState/pending/metaAcc；calls 为每次 mock DB 调用（含重试与错误 outcome）；writes 成功写；logs；timerDelays；updatePool.maxUpdateActive；compactRows 时大数组压缩为 {rowCount,firstRow,lastRow}。',
          'write_buffer.retry_table': 'cases[].result{ok,error,attempts}, logs, timerDelays（默认 base500→[500,1000,2000]）。',
          'write_buffer.disabled_paths': '固定结构：engineSignalUpdatesDisabled/Enabled（_bufferSignalUpdate/_updateSignalStatus/_updateSignalMetadata）、tradeSignalSaveOk/Err、tradeSaveErr、dataService*（saveToken/updateTokenStatus 吞错+logger）、portfolioSnapshotDisabled/Enabled（真实时钟 vs 虚拟时间、ERROR 文案）。',
          'stats.token_pnl': 'cases[].out.value = calculateTokenPnL 返回或 null（$jsNumber 编码 NaN/-0）。',
          'stats.from_returns': 'calculateStatsFromReturns 8 字段。',
          'stats.experiment': 'getTrades 结果摘要（rowCount/idsSha256/firstRow/lastRow/rows?≤20）或 calculateExperimentStats 9 字段；queries 为查询形状；consoleErrors 捕获 console.error 文本。',
          'stats.log_format': 'rendered 为真实 BacktestEngine 模板表达式求值文本；toFixedCases 为 JS Number.toFixed 舍入与 x>=0 判定；templateSource 原文。',
          'round_pnl': 'roundResults[].{value(rounds/tokenPnl/spent/received/remainingCost),official,officialPnl,diff,reconcileThrows}；attributeExperimentResults 含 byType/perToken/st/unmatched/printedLines/queries 或 $jsThrow 对账错误。',
          'hourly_stats.pure': '7 个导出纯函数输入输出；Map 转有序 [key,[...]] 数组。',
          'hourly_stats.orchestration': 'results[].{out{ok,result|steps|error},calls(或 compactCalls 摘要含 anyOrderOnWssEvents),timerDelays,logs{info,warn,error},status?(仅错误带 status 时，如 metadata 404)}；logs 为 StubLogger 记录的第三参 message；assert wss_events never has order（experiment_tokens 允许 order）。',
          'runner.scope_planner': 'scopeResults/buildKeys（含 planner windowScopeKey vs engine buildWindowCacheScopeKey）/plannerResults 逐步 steps + final state。',
        },
      },
      files: written.map((w) => ({ domain: w.domain, file: w.file, bytes: w.bytes, sha256: w.sha256, fixtureCount: w.fixtureCount, fixtureIds: w.fixtures.map((f) => f.id) })),
      largeFixtures: [
        {
          id: 'bt.tick_cache.sample_js_base',
          path182Template: '<REMOTE_182_WT>/data/tick-cache/backtest/case-b052ea7e-7659-4600-967a-a69faa899e63/flap.jsonl.gz',
          localRelativePath: 'data/tick-cache/backtest/case-b052ea7e-7659-4600-967a-a69faa899e63/flap.jsonl.gz',
          bytes: 2994727,
          sha256: 'c5c915e1c999a1595c84c442ba8717fe9d64f96f1236a3e6267b443d37ce1276',
          payloadBytes: 16264477,
          payloadSha256: '63ce944ff1e034d6c2146336ff0dc8f6e9ebaba42ea8be1991c9ff00a0e7caef',
          metaSha256: 'eb40b3f949ded9ad9a9b88344335a292a8ffe222d51d645d8540fea049b8d90a',
          note: '2.99MB 存量样本不进 git；小样本头尾行与全字段在 tick-cache/tick_cache.json 的 bt.tick_cache.sample_js_base',
        },
      ],
    };
    fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(index, null, 2) + '\n', 'utf8');
    console.log(`  [index] index.json 已写`);
  }
  if (selfCheck) {
    console.log('自检：逐 fixture 解码输入重放并比对 expected …');
    let total = 0;
    let bad = 0;
    for (const d of domains) {
      const doc = JSON.parse(fs.readFileSync(path.join(outDir, d.relFile), 'utf8'));
      for (const fx of doc.fixtures) {
        total += 1;
        const r = await H.replayFixture(fx);
        if (!r.same) {
          bad += 1;
          console.error(`  ✗ 重放不一致: ${fx.id}`);
          const a = JSON.stringify(r.got);
          const b = JSON.stringify(r.expected);
          for (let i = 0; i < Math.max(a.length, b.length); i++) {
            if (a[i] !== b[i]) { console.error(`    首差 @${i}: got=${a.slice(Math.max(0, i - 80), i + 120)} exp=${b.slice(Math.max(0, i - 80), i + 120)}`); break; }
          }
        } else {
          console.log(`  ✓ 重放一致 ${fx.id}`);
        }
      }
    }
    console.log(`自检结果: ${total - bad}/${total} 一致`);
    if (bad > 0) process.exit(1);
  }
}

if (require.main === module) {
  main().catch((e) => { console.error('录制失败:', e); process.exit(1); });
}

module.exports = { buildTickCacheDefs, synthRow, T0, T1, WINDOW_SCOPE };
