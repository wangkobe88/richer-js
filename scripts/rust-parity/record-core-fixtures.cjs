#!/usr/bin/env node
'use strict';
/**
 * M1-T3 core 纯模块 JS oracle fixture 录制器（零 DB 零网络）。
 *
 * 用法：node scripts/rust-parity/record-core-fixtures.cjs
 * 输出：rust/fixtures/core/*.json（schemaVersion 1，协议见
 *       docs/rust-migration/specs/richer-core/core-pure-modules.md §13 与 condition-evaluator.md §3.2）
 * 所有 expected 均由真实 require JS 源码模块运行得出；real 模式用假 Date.now/setTimeout
 * （§3.5 FakeScheduler 步进协议），零真实 sleep。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'core');
const BASELINE_COMMIT = '093732b3';

const { encode, decode, validateEncoded, sha256 } = require('./core-fixture-codec.cjs');
const H = require('./core-fixture-harness.cjs');
const { S, runSingleCase, runStateCase, hasOwn, randomTicksForRun } = H;

const CORE = path.join(ROOT, 'src', 'trading-engine', 'core');
const MODULES = {
  'block-clock': {
    file: 'block-clock.json',
    module: 'richer-core.block-clock',
    jsModule: 'src/trading-engine/core/block-clock.js',
    mod: require(path.join(CORE, 'block-clock.js')),
  },
  'sell-debounce': {
    file: 'sell-debounce.json',
    module: 'richer-core.sell-debounce',
    jsModule: 'src/trading-engine/core/sell-debounce.js',
    mod: require(path.join(CORE, 'sell-debounce.js')),
  },
  'replay-yield': {
    file: 'replay-yield.json',
    module: 'richer-core.replay-yield',
    jsModule: 'src/trading-engine/core/replay-yield.js',
    mod: require(path.join(CORE, 'replay-yield.js')),
  },
  'sell-confirm-debouncer': {
    file: 'sell-confirm-debouncer.json',
    module: 'richer-core.sell-confirm-debouncer',
    jsModule: 'src/trading-engine/core/SellConfirmDebouncer.js',
    mod: require(path.join(CORE, 'SellConfirmDebouncer.js')),
  },
  'tick-debouncer': {
    file: 'tick-debouncer.json',
    module: 'richer-core.tick-debouncer',
    jsModule: 'src/trading-engine/core/TickDebouncer.js',
    mod: require(path.join(CORE, 'TickDebouncer.js')),
  },
  'buy-signal-throttle': {
    file: 'buy-signal-throttle.json',
    module: 'richer-core.buy-signal-throttle',
    jsModule: 'src/trading-engine/core/BuySignalThrottle.js',
    mod: require(path.join(CORE, 'BuySignalThrottle.js')),
  },
  'fp-retry-tracker': {
    file: 'fp-retry-tracker.json',
    module: 'richer-core.fp-retry-tracker',
    jsModule: 'src/trading-engine/core/FpRetryTracker.js',
    mod: require(path.join(CORE, 'FpRetryTracker.js')),
  },
  'platforms': {
    file: 'platforms.json',
    module: 'richer-core.platforms',
    jsModule: 'src/trading-engine/core/platforms.js',
    mod: require(path.join(CORE, 'platforms.js')),
  },
};

// ───────────────────────── case 构建辅助 ─────────────────────────
function makeSingle(modKey, def) {
  const m = MODULES[modKey];
  const c = {
    id: def.id,
    sourceTest: def.sourceTest,
    description: def.description,
    op: def.op,
  };
  if (def.jsOnly) c.jsOnly = def.jsOnly;
  if (hasOwn(def, 'ctor')) c.ctor = encode(def.ctor);
  c.input = encode(hasOwn(def, 'input') ? def.input : {});
  c.expected = runSingleCase(modKey, m.mod, c);
  return c;
}
function makeState(modKey, def) {
  const m = MODULES[modKey];
  const c = {
    id: def.id,
    sourceTest: def.sourceTest,
    description: def.description,
    ctor: encode(hasOwn(def, 'ctor') ? def.ctor : {}),
    steps: def.steps.map((s) => encode(s)),
  };
  if (def.onFireThrows) c.onFireThrows = true;
  c.expected = runStateCase(modKey, m.mod, c);
  return c;
}

// ══════════════════════════════════════════════════════════════════════
// 1. block-clock.json
// ══════════════════════════════════════════════════════════════════════
function buildBlockClockCases() {
  const out = [];
  const src = 'test/_test_backtest_block_clock.cjs';
  out.push(makeSingle('block-clock', {
    id: 'block_clock_default_constant', sourceTest: `${src}#A0`,
    description: 'DEFAULT_BLOCK_INTERVAL_MS 常量 = 450（BSC 协议出环节拍 0.45s）',
    op: 'DEFAULT_BLOCK_INTERVAL_MS', input: {},
  }));

  // 构造护栏
  for (const [suffix, val, desc] of [
    ['0', 0, '0'], ['neg1', -1, '-1'], ['1000', 1000, '1000'], ['1500', 1500, '1500'],
    ['null', null, 'null'], ['str_x', 'x', "'x'"], ['nan', NaN, 'NaN'], ['inf', Infinity, 'Infinity'],
    ['str_0', '0', "'0'（字符串强转 0 仍拒）"], ['str_1000', '1000', "'1000'（字符串强转 1000 仍拒）"],
  ]) {
    out.push(makeSingle('block-clock', {
      id: `block_clock_ctor_invalid_${suffix}`, sourceTest: `${src}#A10/A17c`,
      description: `构造护栏：blockIntervalMs=${desc} 不在 (0,1000) → throw（逐字 message）`,
      op: 'ctor', ctor: { blockIntervalMs: val }, input: {},
    }));
  }
  for (const [suffix, ctor, desc] of [
    ['250', { blockIntervalMs: 250 }, '250'], ['450', { blockIntervalMs: 450 }, '450'],
    ['440', { blockIntervalMs: 440 }, '440'],
    ['default_missing', undefined, '缺省（无 opts）'], ['default_undefined', { blockIntervalMs: undefined }, 'blockIntervalMs undefined'],
  ]) {
    const def = {
      id: `block_clock_ctor_valid_${suffix}`, sourceTest: `${src}#A10b`,
      description: `构造合法：blockIntervalMs=${desc}；读回 blockIntervalMs 字段`,
      op: 'ctor', input: {},
    };
    if (ctor !== undefined) def.ctor = ctor;
    out.push(makeSingle('block-clock', def));
  }

  // 真值表 A1~A5
  out.push(makeState('block-clock', {
    id: 'block_clock_truth_table_A1_A5', sourceTest: `${src}#A1-A5`,
    description: '真值表：首块锚秒初/同块同刻/同秒 +450/+900/越过秒末回钳 S+999/跨秒续推 S+1449',
    ctor: {}, steps: [
      { op: 'timeOf', blockNumber: 100, blockTimeMs: S, capture: 'stats' },
      { op: 'timeOf', blockNumber: 100, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 100, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 101, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 102, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 103, blockTimeMs: S, capture: 'stats' },
      { op: 'timeOf', blockNumber: 104, blockTimeMs: S + 1000, capture: 'stats' },
      { op: 'checkCadence' },
    ],
  }));

  // 秒边界 A6
  out.push(makeState('block-clock', {
    id: 'block_clock_second_boundary_A6', sourceTest: `${src}#A6`,
    description: '秒边界抬升：202 的节拍 900 未到下一秒而 block_time 已跨秒 → 抬到下一秒起点（整数秒对齐 block_time）',
    ctor: {}, steps: [
      { op: 'timeOf', blockNumber: 200, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 201, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 202, blockTimeMs: S + 1000, capture: 'stats' },
      { op: 'timeOf', blockNumber: 203, blockTimeMs: S + 1000 },
      { op: 'checkCadence' },
    ],
  }));

  // 块号倒退重锚 A7
  out.push(makeState('block-clock', {
    id: 'block_clock_reanchor_A7', sourceTest: `${src}#A7`,
    description: '块号倒退（输入未按真序）→ 重锚到该块所在秒起点并 reanchored++',
    ctor: {}, steps: [
      { op: 'timeOf', blockNumber: 300, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 301, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 299, blockTimeMs: S + 5000, capture: 'stats' },
    ],
  }));

  // timeRegress A8
  out.push(makeState('block-clock', {
    id: 'block_clock_time_regress_A8', sourceTest: `${src}#A8`,
    description: 'block_time 倒退：timeRegress++ 但仍继续计算；s 夹到 0 → 落在上一块所在秒内（S+1450，vt 不倒退）',
    ctor: {}, steps: [
      { op: 'timeOf', blockNumber: 400, blockTimeMs: S + 1000, capture: 'stats' },
      { op: 'timeOf', blockNumber: 401, blockTimeMs: S, capture: 'stats' },
    ],
  }));
  out.push(makeState('block-clock', {
    id: 'block_clock_time_regress_lastphase999', sourceTest: `${src}#A8`,
    description: 'timeRegress + lastPhase=999：回钳到 S+1999 后块时间退回同秒 → 再次回钳 S+1999，gap=0',
    ctor: {}, steps: [
      { op: 'timeOf', blockNumber: 400, blockTimeMs: S + 1000 },
      { op: 'timeOf', blockNumber: 401, blockTimeMs: S + 1000 },
      { op: 'timeOf', blockNumber: 402, blockTimeMs: S + 1000 },
      { op: 'timeOf', blockNumber: 403, blockTimeMs: S + 1000, capture: 'stats' },
      { op: 'timeOf', blockNumber: 404, blockTimeMs: S, capture: 'stats' },
    ],
  }));

  // noblock A9
  out.push(makeState('block-clock', {
    id: 'block_clock_noblock_A9', sourceTest: `${src}#A9`,
    description: '缺块号（null/undefined/NaN）：原样返回 blockTimeMs（不取整秒），noBlock++，时钟状态不变',
    ctor: {}, steps: [
      { op: 'timeOf', blockNumber: null, blockTimeMs: S + 123, capture: 'stats' },
      { op: 'timeOf', blockTimeMs: S + 456, capture: 'stats' }, // blockNumber 键缺席 = undefined
      { op: 'timeOf', blockNumber: NaN, blockTimeMs: S + 7, capture: 'stats' },
      { op: 'checkCadence' },
    ],
  }));
  out.push(makeState('block-clock', {
    id: 'block_clock_noblock_coercion', sourceTest: `${src}#A9`,
    description: "blockNumber ''/false 经 Number() 为 0（非 null 且有限）→ 进入正常分支（首块锚 S、同块再调返回 S）",
    ctor: {}, steps: [
      { op: 'timeOf', blockNumber: '', blockTimeMs: S + 9, capture: 'stats' },
      { op: 'timeOf', blockNumber: false, blockTimeMs: S + 10 },
      { op: 'timeOf', blockNumber: 1, blockTimeMs: S + 500 },
    ],
  }));

  // annotate
  out.push(makeSingle('block-clock', {
    id: 'block_clock_annotate_skip', sourceTest: `${src}#A段 annotate`,
    description: 'annotate：跳过 null 元素 / timestamp null / timestamp 缺键（不产生 noBlock）；timestamp=0 合法；同块多笔同 vt；缺 block_number 原样返回并写入 vt；覆盖预存 vt',
    op: 'annotate', input: {
      ticks: [
        null,
        { block_number: 100, timestamp: null },
        { block_number: 100 },
        { block_number: 100, timestamp: S, tag: 'a' },
        { block_number: 100, timestamp: S, tag: 'b' },
        { block_number: 101, timestamp: S, tag: 'c' },
        { block_number: 102, timestamp: S + 1000, tag: 'd', vt: 12345 },
        { timestamp: S + 2000, tag: 'noblock' },
      ],
    },
  }));
  out.push(makeSingle('block-clock', {
    id: 'block_clock_annotate_zero_timestamp', sourceTest: `${src}#A段 annotate`,
    description: 'timestamp=0 合法（0 == null 为 false）：首块锚 0、同块返回 0、下一块 +450',
    op: 'annotate', input: {
      ticks: [
        { block_number: 1, timestamp: 0, tag: 'zero1' },
        { block_number: 1, timestamp: 0, tag: 'zero2' },
        { block_number: 2, timestamp: 0, tag: 'next' },
      ],
    },
  }));
  out.push(makeSingle('block-clock', {
    id: 'block_clock_annotate_reannotate', sourceTest: `${src}#A段 annotate`,
    description: '同一 tick 重复 annotate：覆盖 vt（写入计数每次 1，stats.blocks 不翻倍）',
    op: 'annotate', input: {
      ticks: [{ block_number: 100, timestamp: S, vt: 999 }],
      repeat: 2,
    },
  }));

  // cadence
  out.push(makeState('block-clock', {
    id: 'block_clock_cadence_empty', sourceTest: `${src}#A16d`,
    description: '未喂任何块：checkCadence {ok:true, clampDownRatio:0, blocks:0, clampDown:0}；键名 camelCase',
    ctor: {}, steps: [
      { op: 'stats' },
      { op: 'checkCadence', capture: 'stats' },
    ],
  }));
  const mkCadenceStream = (n, targetClampDown) => {
    const steps = [];
    let lastSec = S;
    let p = 0;
    let block = 1000;
    let clamps = 0;
    steps.push({ op: 'timeOf', blockNumber: block++, blockTimeMs: lastSec });
    while (steps.length < n) {
      if (clamps < targetClampDown && p >= 550) {
        steps.push({ op: 'timeOf', blockNumber: block++, blockTimeMs: lastSec });
        p = 999;
        clamps++;
        continue;
      }
      if (p + 450 < 1000) {
        steps.push({ op: 'timeOf', blockNumber: block++, blockTimeMs: lastSec });
        p = p + 450;
      } else {
        const nextSec = lastSec + 1000;
        steps.push({ op: 'timeOf', blockNumber: block++, blockTimeMs: nextSec });
        p = p + 450 - 1000;
        lastSec = nextSec;
      }
    }
    steps.push({ op: 'checkCadence', capture: 'stats' });
    return steps;
  };
  for (const [idSuffix, n, k] of [
    ['blocks100_clampDown1_ok_true', 100, 1],
    ['blocks100_clampDown2_ok_false', 100, 2],
    ['blocks200_clampDown2_ok_true', 200, 2],
    ['blocks200_clampDown3_ok_false', 200, 3],
  ]) {
    out.push(makeState('block-clock', {
      id: `block_clock_cadence_${idSuffix}`, sourceTest: `${src}#A16d`,
      description: `节拍校验边界：blocks=${n}, clampDown=${k}（ok = ratio <= 0.01 含端）`,
      ctor: {}, steps: mkCadenceStream(n, k),
    }));
  }

  // 随机真值流
  const randomInput = {
    seed: 20261206, runs: 200, blocks: 400, firstBlockNumber: 1000,
    intervalMs: 450, jitterMs: 1, startTs: S,
    minGapBoundMs: 400, convergeAfterBlocks: 20, convergeTolMs: 60,
  };
  out.push(makeSingle('block-clock', {
    id: 'block_clock_random_streams', sourceTest: `${src}#A11-A15`,
    description: '随机真值流 200×400（mulberry32 seed=20261206，±1ms 抖动）：汇总统计 allSecOk/mono/gapOk/convergeOk/maxOffAfter20/minGap（minGap>=400 仅该流经验性质，非实现不变量）',
    op: 'randomStreams', input: randomInput,
  }));
  const run0Ticks = randomTicksForRun(randomInput, 0);
  out.push(makeState('block-clock', {
    id: 'block_clock_random_stream_run0', sourceTest: `${src}#A11-A15`,
    description: '随机真值流确定性子集：run0 的 400 个 timeOf 逐步真值（seed=20261206；算法见 randomStreams 输入）',
    ctor: {},
    steps: run0Ticks.map((t) => ({ op: 'timeOf', blockNumber: t.blockNumber, blockTimeMs: t.blockTimeMs })),
  }));

  // 停顿流 / 440ms
  out.push(makeSingle('block-clock', {
    id: 'block_clock_stall_stream', sourceTest: `${src}#A16`,
    description: '含停顿真实流（N=20000，每 400 块 +1s 停顿，起始 S+300）：协议 450 回钳 0、minGap>=450、checkCadence ok；流内平均间隔（≈452.5）当节拍 → 回钳 >1%、校验失败（事故反证）',
    op: 'stallStream', input: {
      N: 20000, stallEvery: 400, firstBlockNumber: 70000000,
      startMs: S + 300, intervalMs: 450, stallExtraMs: 1000,
    },
  }));
  out.push(makeSingle('block-clock', {
    id: 'block_clock_fast_stream_440', sourceTest: `${src}#A17/A17b`,
    description: '真实出块 440ms（N=8000）：节拍 450 回钳 >1% 校验失败；显式 blockIntervalMs=440 校验通过',
    op: 'fastStream440', input: {
      N: 8000, firstBlockNumber: 80000000, startMs: S + 300,
      intervalMs: 440, overrideIntervalMs: 440,
    },
  }));

  // Q5 字符串强转 quirk
  out.push(makeState('block-clock', {
    id: 'block_clock_quirk_string_interval_250', sourceTest: `${src}#A10b`,
    description: "Q5：new BlockClock({blockIntervalMs:'250'}) 接受（JS ToNumber 参与运算），行为同 250",
    ctor: { blockIntervalMs: '250' }, steps: [
      { op: 'timeOf', blockNumber: 1, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 2, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 3, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 4, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 5, blockTimeMs: S, capture: 'stats' },
    ],
  }));
  out.push(makeState('block-clock', {
    id: 'block_clock_quirk_string_interval_450', sourceTest: `${src}#A10b`,
    description: "Q5：new BlockClock({blockIntervalMs:'450'}) 接受，行为同 450",
    ctor: { blockIntervalMs: '450' }, steps: [
      { op: 'timeOf', blockNumber: 100, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 101, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 102, blockTimeMs: S },
    ],
  }));
  out.push(makeState('block-clock', {
    id: 'block_clock_quirk_timeof_string_block', sourceTest: `${src}#A段`,
    description: "Q5：timeOf('100', S) 经 Number() 接受数字串；timeOf('abc', S+500) 为 noBlock 原样返回",
    ctor: {}, steps: [
      { op: 'timeOf', blockNumber: '100', blockTimeMs: S },
      { op: 'timeOf', blockNumber: '101', blockTimeMs: S },
      { op: 'timeOf', blockNumber: 'abc', blockTimeMs: S + 500, capture: 'stats' },
      { op: 'timeOf', blockNumber: '102', blockTimeMs: S },
    ],
  }));

  // 同秒连续回钳（新增必锁反证）
  out.push(makeState('block-clock', {
    id: 'block_clock_consecutive_clamp_down', sourceTest: `${src}#A4`,
    description: '同秒连续回钳：(100..105, S) → S, S+450, S+900, S+999, S+999, S+999；103→104→105 gap=0，clampDown=3',
    ctor: {}, steps: [
      { op: 'timeOf', blockNumber: 100, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 101, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 102, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 103, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 104, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 105, blockTimeMs: S, capture: 'stats' },
    ],
  }));
  out.push(makeState('block-clock', {
    id: 'block_clock_consecutive_clamp_down_cross_sec', sourceTest: `${src}#A4-A5`,
    description: '同秒两次回钳后跨秒：103→S+999、104→S+999；105 在 S+1000 → S+1449（无钳制），clampDown 仍 2',
    ctor: {}, steps: [
      { op: 'timeOf', blockNumber: 100, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 101, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 102, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 103, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 104, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 105, blockTimeMs: S + 1000, capture: 'stats' },
    ],
  }));

  // clampUp / regress gap
  out.push(makeState('block-clock', {
    id: 'block_clock_clamp_up_and_regress_gap__clamp_up', sourceTest: `${src}#A6`,
    description: 'clampUp：节拍落后于秒边界 → 抬到当前秒初（gap=550 增大）',
    ctor: {}, steps: [
      { op: 'timeOf', blockNumber: 200, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 201, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 202, blockTimeMs: S + 1000, capture: 'stats' },
    ],
  }));
  out.push(makeState('block-clock', {
    id: 'block_clock_clamp_up_and_regress_gap__time_regress', sourceTest: `${src}#A8`,
    description: 'timeRegress：vt 落在上一块所在秒（S+1450），单调不减',
    ctor: {}, steps: [
      { op: 'timeOf', blockNumber: 400, blockTimeMs: S + 1000 },
      { op: 'timeOf', blockNumber: 401, blockTimeMs: S, capture: 'stats' },
    ],
  }));
  out.push(makeState('block-clock', {
    id: 'block_clock_clamp_up_and_regress_gap__same_sec_anchor', sourceTest: `${src}#A段`,
    description: '首块锚秒初时同秒下一块：S+1000 → S+1450（不回钳）',
    ctor: {}, steps: [
      { op: 'timeOf', blockNumber: 500, blockTimeMs: S + 1000 },
      { op: 'timeOf', blockNumber: 501, blockTimeMs: S + 1000, capture: 'stats' },
    ],
  }));

  // serde camelCase
  out.push(makeState('block-clock', {
    id: 'block_clock_serde_camel_case', sourceTest: `${src}#A段`,
    description: 'stats 键 clampUp/clampDown/timeRegress/noBlock；checkCadence 键 clampDownRatio（serde rename_all=camelCase 对拍）',
    ctor: {}, steps: [
      { op: 'timeOf', blockNumber: 100, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 101, blockTimeMs: S },
      { op: 'timeOf', blockNumber: 102, blockTimeMs: S },
      { op: 'stats' },
      { op: 'checkCadence' },
    ],
  }));
  return out;
}

// ══════════════════════════════════════════════════════════════════════
// 2. sell-debounce.json
// ══════════════════════════════════════════════════════════════════════
function buildSellDebounceCases() {
  const out = [];
  const src = 'test/_test_sell_debounce_leg_config.cjs';
  const W = { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000 };
  const WF = { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 };
  const WM = { debounceMs: 8000, minTicks: 5, maxWaitMs: 60000 };
  const BT = { low_cap: WF, mid_cap: WM };

  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_retired_keys_constant', sourceTest: `${src}#B13`,
    description: 'RETIRED_WS_SELL_DEBOUNCE_KEYS 常量顺序',
    op: 'RETIRED_WS_SELL_DEBOUNCE_KEYS', input: {},
  }));
  for (const [suffix, ws, desc] of [
    ['all', { sellDebounceMs: 3500, foo: 1, sellDebounceMinTicks: 5, sellDebounceMaxWaitMs: 1 }, '全键+杂键'],
    ['suffix', { sellDebounceMinTicks: 5 }, '仅后缀键'],
    ['empty', {}, '空对象'],
    ['null', null, 'null'],
    ['string', 'x', '字符串'],
    ['array', [1, 2], '数组按对象处理'],
    ['null_value', { sellDebounceMaxWaitMs: null }, '键值 null 仍在场'],
    ['empty_string_value', { sellDebounceMs: '' }, '键值空串仍在场'],
    ['undefined_value', { sellDebounceMs: undefined, sellDebounceMaxWaitMs: 0 }, '键值 undefined 仍在场（自有键）'],
  ]) {
    out.push(makeSingle('sell-debounce', {
      id: `sell_debounce_retired_keys_${suffix}`, sourceTest: `${src}#B13`,
      description: `退役键探测：${desc}（只看 hasOwnProperty，值无关，固定顺序）`,
      op: 'retiredSellDebounceKeys', input: { wsSection: ws },
    }));
  }

  for (const [suffix, mode] of [['real', 'real'], ['virtual', 'virtual'], ['arbitrary', 'weird']]) {
    out.push(makeSingle('sell-debounce', {
      id: `sell_debounce_ctor_params_${suffix}`, sourceTest: `${src}#B12`,
      description: `sellDebouncerCtorParams 中性占位（mode=${mode} 原样透传；onFire 原样透传为 js-only 断言：cp.onFire === input fn）`,
      op: 'sellDebouncerCtorParams', input: { mode }, jsOnly: ['onFire===input'],
    }));
  }

  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_bypass_trace', sourceTest: `${src}#B4`,
    description: '立即卖留痕 {mode:"bypass"}',
    op: 'sellDebounceBypassTrace', input: {},
  }));

  // resolve bypass
  const by = { id: 's1', action: 'sell', bypassDebounce: true, sellDebounce: null };
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_resolve_bypass', sourceTest: `${src}#B1`,
    description: '旁路腿 → {immediate:true, params:null, typeKey:null}',
    op: 'resolveSellLegDebounce', input: { strategy: by },
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_resolve_bypass_with_bytype', sourceTest: `${src}#B16`,
    description: '旁路腿即便带覆盖表仍 immediate（typeKey 恒 null）',
    op: 'resolveSellLegDebounce',
    input: { strategy: { ...by, sellDebounceByType: { mid_cap: WM } }, typeKey: 'mid_cap' },
  }));

  // resolve window
  const win = { id: 's2', action: 'sell', bypassDebounce: false, sellDebounce: { ...W } };
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_resolve_window', sourceTest: `${src}#B2`,
    description: '确认窗腿 → 三键副本 {debounceMs,minTicks,maxWaitMs}，typeKey null',
    op: 'resolveSellLegDebounce', input: { strategy: win },
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_resolve_window_typekey_null', sourceTest: `${src}#B15`,
    description: 'typeKey=null → 不做覆盖查找，基础三键 typeKey=null',
    op: 'resolveSellLegDebounce', input: { strategy: { ...win, sellDebounceByType: { low_cap: WF } }, typeKey: null },
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_resolve_window_typekey_empty', sourceTest: `${src}#B15`,
    description: "typeKey=''（falsy）→ 不查覆盖表，基础窗 typeKey null",
    op: 'resolveSellLegDebounce', input: { strategy: { ...win, sellDebounceByType: { '': WF } }, typeKey: '' },
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_resolve_window_no_range_check', sourceTest: `${src}#B2`,
    description: 'resolveSellLegDebounce 只读不验：debounceMs=999999 / minTicks=1.5 形状合法即放行（装载校验才拒启）',
    op: 'resolveSellLegDebounce',
    input: { strategy: { id: 's_nr', action: 'sell', bypassDebounce: false, sellDebounce: { debounceMs: 999999, minTicks: 1.5, maxWaitMs: 1000 } } },
  }));

  // invalid throws
  const invalidCases = [
    ['no_config', { id: 's3', action: 'sell' }, '无任何配置'],
    ['partial', { id: 's4', action: 'sell', sellDebounce: { minTicks: 8 } }, '部分段'],
    ['debounce_zero', { id: 's5', action: 'sell', sellDebounce: { debounceMs: 0, minTicks: 0, maxWaitMs: 120000 } }, 'debounceMs=0'],
    ['bypass_string', { id: 's6', action: 'sell', bypassDebounce: 'true' }, "bypassDebounce:'true' 非严格 true"],
    ['bypass_one', { id: 's6b', action: 'sell', bypassDebounce: 1 }, 'bypassDebounce:1'],
    ['null_strategy', null, 'strategy=null'],
    ['empty_object', {}, 'strategy={}（id 缺失文案 ?，sellDebounce undefined）'],
    ['sellDebounce_null', { id: 's7', action: 'sell', sellDebounce: null }, 'sellDebounce:null'],
    ['sellDebounce_empty_obj', { id: 's8', action: 'sell', sellDebounce: {} }, 'sellDebounce:{}'],
    ['sellDebounce_string', { id: 's9', action: 'sell', sellDebounce: 'x' }, "sellDebounce:'x'"],
    ['sellDebounce_array', { id: 's10', action: 'sell', sellDebounce: [] }, 'sellDebounce:[]（数组非窗口参数）'],
    ['missing_keys', { id: 's11', action: 'sell', sellDebounce: { debounceMs: 100 } }, 'sellDebounce 缺 minTicks/maxWaitMs'],
    ['string_numbers', { id: 's12', action: 'sell', sellDebounce: { debounceMs: '3500', minTicks: '5', maxWaitMs: '120000' } }, '字符串数字不认（Number.isFinite）'],
    ['minTicks_negative', { id: 's13', action: 'sell', sellDebounce: { debounceMs: 100, minTicks: -1, maxWaitMs: 1000 } }, 'minTicks<0'],
    ['maxWait_negative', { id: 's14', action: 'sell', sellDebounce: { debounceMs: 100, minTicks: 0, maxWaitMs: -1 } }, 'maxWaitMs<0'],
    ['strategy_missing', undefined, 'strategy 缺省（undefined）'],
  ];
  for (const [suffix, strategy, desc] of invalidCases) {
    const input = strategy === undefined ? {} : { strategy };
    out.push(makeSingle('sell-debounce', {
      id: `sell_debounce_resolve_invalid_${suffix}`, sourceTest: `${src}#B3`,
      description: `非法卖腿配置不兜底 → throw：${desc}（逐字 message 含 id/JSON 段）`,
      op: 'resolveSellLegDebounce', input,
    }));
  }

  // 7 个 sellPointType id 全覆盖 + 未知/空串/null/数字 typeKey
  const btAll = {
    market_maker_loss: { debounceMs: 1100, minTicks: 1, maxWaitMs: 60000 },
    mega_cap: { debounceMs: 1200, minTicks: 2, maxWaitMs: 61000 },
    ultra_cap: { debounceMs: 1300, minTicks: 3, maxWaitMs: 62000 },
    high_cap: { debounceMs: 1400, minTicks: 4, maxWaitMs: 63000 },
    mid_cap: { debounceMs: 8000, minTicks: 5, maxWaitMs: 60000 },
    low_cap: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 },
    normal: { debounceMs: 1600, minTicks: 1, maxWaitMs: 60000 },
  };
  const btLoaded = { id: 's7', action: 'sell', bypassDebounce: false, sellDebounce: { ...W }, sellDebounceByType: btAll };
  for (const id of ['market_maker_loss', 'mega_cap', 'ultra_cap', 'high_cap', 'mid_cap', 'low_cap', 'normal']) {
    out.push(makeSingle('sell-debounce', {
      id: `sell_debounce_resolve_bytype_${id}`, sourceTest: `${src}#B14`,
      description: `按类型覆盖命中 ${id}：返回该类型三键副本 + typeKey='${id}'`,
      op: 'resolveSellLegDebounce', input: { strategy: btLoaded, typeKey: id },
    }));
  }
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_resolve_bytype_raw', sourceTest: `${src}#B14`,
    description: '原始腿读 sellDebounce.byType（段内）→ 命中 low_cap + typeKey',
    op: 'resolveSellLegDebounce',
    input: { strategy: { id: 's8', action: 'sell', sellDebounce: { ...W, byType: BT } }, typeKey: 'low_cap' },
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_resolve_bytype_unknown', sourceTest: `${src}#B15`,
    description: "未知类型 'unknown_cap' → 基础三键 typeKey null",
    op: 'resolveSellLegDebounce', input: { strategy: btLoaded, typeKey: 'unknown_cap' },
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_resolve_bytype_illegal_override', sourceTest: `${src}#B17`,
    description: '覆盖条目非法（debounceMs:0 / 字符串）视同无覆盖 → 回落基础三键 typeKey null，不抛',
    op: 'resolveSellLegDebounce',
    input: {
      strategy: {
        id: 's9', action: 'sell', sellDebounce: { ...W },
        sellDebounceByType: { mid_cap: { debounceMs: 0, minTicks: 1, maxWaitMs: 3000 }, ultra_cap: 'x' },
      },
      typeKey: 'mid_cap',
    },
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_resolve_bytype_illegal_override_str', sourceTest: `${src}#B17`,
    description: '覆盖条目为字符串 → 回落基础三键 typeKey null',
    op: 'resolveSellLegDebounce',
    input: {
      strategy: {
        id: 's9b', action: 'sell', sellDebounce: { ...W },
        sellDebounceByType: { ultra_cap: 'x' },
      },
      typeKey: 'ultra_cap',
    },
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_resolve_bytype_priority_loaded_over_raw', sourceTest: `${src}#B14`,
    description: '同时有 sellDebounceByType 与 sellDebounce.byType：只读前者（loaded 覆盖优先）',
    op: 'resolveSellLegDebounce',
    input: {
      strategy: {
        id: 's10', action: 'sell', sellDebounce: { ...W, byType: { low_cap: { debounceMs: 2222, minTicks: 9, maxWaitMs: 99 } } },
        sellDebounceByType: btAll,
      },
      typeKey: 'low_cap',
    },
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_resolve_bytype_empty_no_fallback', sourceTest: `${src}#B14`,
    description: 'sellDebounceByType:{} 优先且不回落 raw byType（空对象即无覆盖 → 基础三键）',
    op: 'resolveSellLegDebounce',
    input: {
      strategy: {
        id: 's11', action: 'sell', sellDebounce: { ...W, byType: { low_cap: { debounceMs: 2222, minTicks: 9, maxWaitMs: 99 } } },
        sellDebounceByType: {},
      },
      typeKey: 'low_cap',
    },
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_bytype_priority_null_fallback_raw', sourceTest: `${src}#B14`,
    description: 'sellDebounceByType:null → falsy 回落 raw sellDebounce.byType（用 null 而非 {}）',
    op: 'resolveSellLegDebounce',
    input: {
      strategy: {
        id: 's12', action: 'sell', sellDebounce: { ...W, byType: { low_cap: { debounceMs: 2222, minTicks: 9, maxWaitMs: 99 } } },
        sellDebounceByType: null,
      },
      typeKey: 'low_cap',
    },
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_resolve_typekey_number_quirk', sourceTest: `${src}#B20`,
    description: 'Q9 quirk：typeKey=数字 5 → JS hasOwnProperty 命中 "5" 并返回原 number 5（jsOnly；Rust adapter 归一为字符串 "5"）',
    op: 'resolveSellLegDebounce',
    input: {
      strategy: {
        id: 's13', action: 'sell', sellDebounce: { ...W },
        sellDebounceByType: { 5: { debounceMs: 555, minTicks: 1, maxWaitMs: 5000 } },
      },
      typeKey: 5,
    },
    jsOnly: true,
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_resolve_typekey_string_5', sourceTest: `${src}#B20`,
    description: "Q9：typeKey='5' 字符串命中 '5' 覆盖 → typeKey '5'（Rust 对拍主路径）",
    op: 'resolveSellLegDebounce',
    input: {
      strategy: {
        id: 's14', action: 'sell', sellDebounce: { ...W },
        sellDebounceByType: { 5: { debounceMs: 555, minTicks: 1, maxWaitMs: 5000 } },
      },
      typeKey: '5',
    },
  }));

  // sellLegDebounceByType direct
  for (const [suffix, strategy, desc] of [
    ['null', null, 'null'], ['undefined', undefined, '缺省 undefined'], ['string', 'x', '字符串'],
    ['loaded', { sellDebounceByType: btAll, sellDebounce: { ...W } }, 'loaded sellDebounceByType'],
    ['raw', { sellDebounce: { ...W, byType: BT } }, 'raw sellDebounce.byType'],
    ['loaded_priority', { sellDebounceByType: { a: WF }, sellDebounce: { ...W, byType: BT } }, '两者并存只读 loaded'],
    ['loaded_null_fallback', { sellDebounceByType: null, sellDebounce: { ...W, byType: BT } }, 'loaded null 回落 raw'],
    ['no_bytype', { sellDebounce: { ...W } }, '无覆盖表 → null'],
  ]) {
    const input = strategy === undefined ? {} : { strategy };
    out.push(makeSingle('sell-debounce', {
      id: `sell_debounce_bytype_direct_${suffix}`, sourceTest: `${src}#B14`,
      description: `sellLegDebounceByType：${desc}`,
      op: 'sellLegDebounceByType', input,
    }));
  }

  // fire trace
  const infoBase = { startTs: 1000, ticksSeen: 6, debounceMs: 3500, minTicks: 5, maxWaitMs: 120000, forced: false };
  const fireCases = [
    ['base', infoBase, 4512, '基础确认窗（非强制不带 forced 键）'],
    ['forced', { ...infoBase, ticksSeen: 3, forced: true }, 120003, '到等待上限强制 fire → forced:true'],
    ['clock_regress', { ...infoBase, startTs: 5000 }, 4512, '时钟回拨 waitMs 下限 0'],
    ['round_half_0_5', { ...infoBase, startTs: 1000 }, 1000.5, '半毫秒舍入 diff=0.5 → 1'],
    ['round_half_1_5', { ...infoBase, startTs: 1000 }, 1001.5, '半毫秒舍入 diff=1.5 → 2'],
    ['round_neg_half', { ...infoBase, startTs: 1000 }, 999.5, '负半毫秒 → waitMs 0'],
    ['type_mid_cap', { ...infoBase, typeKey: 'mid_cap' }, 4512, '覆盖窗 typeKey 命中 → 追加 type'],
    ['type_empty_string', { ...infoBase, typeKey: '' }, 4512, "typeKey='' falsy 不带 type 键"],
    ['type_zero', { ...infoBase, typeKey: 0 }, 4512, 'typeKey=0 falsy 不带 type 键'],
    ['type_null', { ...infoBase, typeKey: null }, 4512, 'typeKey=null 不带 type 键'],
    ['forced_one', { ...infoBase, forced: 1 }, 4512, 'forced:1 非严格 true 不带 forced 键'],
    ['ticks_zero', { ...infoBase, ticksSeen: 0 }, 4512, 'ticksSeen=0'],
  ];
  for (const [suffix, info, fireTs, desc] of fireCases) {
    out.push(makeSingle('sell-debounce', {
      id: `sell_debounce_fire_trace_${suffix}`, sourceTest: `${src}#B5-B7/B20`,
      description: `sellDebounceFireTrace：${desc}`,
      op: 'sellDebounceFireTrace', input: { info, fireTs },
    }));
  }

  // summarize
  const legsSample = [
    { id: 'a', action: 'sell', bypassDebounce: true, sellDebounce: null },
    { id: 'b', action: 'sell', bypassDebounce: true, sellDebounce: null },
    { id: 'c', action: 'sell', bypassDebounce: false, sellDebounce: { ...W } },
    { id: 'd', action: 'sell', bypassDebounce: false, sellDebounce: { debounceMs: 2000, minTicks: 0, maxWaitMs: 120000 } },
    { id: 'e', action: 'sell', bypassDebounce: false, sellDebounce: { debounceMs: 3500, minTicks: 8, maxWaitMs: 120000 } },
    { id: 'f', action: 'buy', bypassDebounce: false, sellDebounce: null },
  ];
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_summarize_sample', sourceTest: `${src}#B8`,
    description: '摘要样例（旁路×2 + 2000/3500×5/3500×8；买腿忽略；旁路最前）',
    op: 'summarizeSellLegDebounce', input: { strategies: legsSample },
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_summarize_bytype', sourceTest: `${src}#B19`,
    description: '摘要带按类型覆盖（low_cap:… + mid_cap:…；基础窗×2）',
    op: 'summarizeSellLegDebounce', input: { strategies: [btLoaded, win] },
  }));
  for (const [suffix, strategies, desc] of [
    ['empty', [], '空列表 → 空串'],
    ['null', null, 'null → 空串'],
    ['buy_only', [{ id: 'b', action: 'buy' }], '只有买腿 → 空串'],
    ['bypass_only', [{ id: 'a', action: 'sell', bypassDebounce: true }], '只有旁路腿'],
  ]) {
    out.push(makeSingle('sell-debounce', {
      id: `sell_debounce_summarize_${suffix}`, sourceTest: `${src}#B9`,
      description: `摘要边界：${desc}`,
      op: 'summarizeSellLegDebounce', input: { strategies },
    }));
  }
  const sortLegs = [
    { id: 'b1', action: 'sell', bypassDebounce: true, sellDebounce: null },
    { id: 'b2', action: 'sell', bypassDebounce: true, sellDebounce: null },
    { id: 'w1', action: 'sell', bypassDebounce: false, sellDebounce: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 } },
    { id: 'w2', action: 'sell', bypassDebounce: false, sellDebounce: { debounceMs: 1500, minTicks: 3, maxWaitMs: 60000 } },
    { id: 'w3', action: 'sell', bypassDebounce: false, sellDebounce: { debounceMs: 2500, minTicks: 3, maxWaitMs: 60000 } },
    { id: 'w4', action: 'sell', bypassDebounce: false, sellDebounce: { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000 } },
    { id: 'w5', action: 'sell', bypassDebounce: false, sellDebounce: { debounceMs: 3500, minTicks: 8, maxWaitMs: 120000 } },
    { id: 'w6', action: 'sell', bypassDebounce: false, sellDebounce: { debounceMs: 8000, minTicks: 5, maxWaitMs: 60000 } },
    { id: 'w7', action: 'sell', bypassDebounce: false, sellDebounce: { debounceMs: 800, minTicks: 1, maxWaitMs: 60000 } },
    { id: 'w8', action: 'sell', bypassDebounce: false, sellDebounce: { debounceMs: 1500, minTicks: 3, maxWaitMs: 1500 } },
  ];
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_summarize_sorting_boundary', sourceTest: `${src}#B8`,
    description: '排序边界（Q6）：localeCompare 下 冻结8000ms 排在 冻结800ms 前；1000/1500/2500/3500×2 证据数；1500ms 上限 round → 2s',
    op: 'summarizeSellLegDebounce', input: { strategies: sortLegs },
  }));
  const byTypeSkipLegs = [
    { id: 'skip', action: 'sell', bypassDebounce: true, sellDebounceByType: { low_cap: WF } },
    { id: 'keep', action: 'sell', bypassDebounce: false, sellDebounce: { ...W }, sellDebounceByType: { low_cap: WF, mid_cap: WM } },
    { id: 'keep2', action: 'sell', bypassDebounce: false, sellDebounce: { ...W }, sellDebounceByType: { mid_cap: WM } },
    { id: 'empty_loaded', action: 'sell', bypassDebounce: false, sellDebounce: { ...W, byType: { low_cap: WF } }, sellDebounceByType: {} },
  ];
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_summarize_bytype_second_pass', sourceTest: `${src}#B19`,
    description: '按类型覆盖第二趟：严格旁路腿跳过不统计；bypass:false 腿计入并累加；sellDebounceByType:{} 不回落 raw byType',
    op: 'summarizeSellLegDebounce', input: { strategies: byTypeSkipLegs },
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_summarize_invalid_leg_throws', sourceTest: `${src}#B3`,
    description: '摘要遇非法卖腿 → resolveSellLegDebounce 抛错（不兜底）',
    op: 'summarizeSellLegDebounce',
    input: { strategies: [{ id: 'bad', action: 'sell' }] },
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_summarize_mixed_invalid_throws', sourceTest: `${src}#B3`,
    description: '摘要混合合法+非法卖腿 → 遇非法即抛（message 指向该腿 id）',
    op: 'summarizeSellLegDebounce',
    input: { strategies: [by, { id: 'bad2', action: 'sell', sellDebounce: { minTicks: 8 } }] },
  }));

  // 主包 F21（40 腿）：从 deploy-trading-strategy.cjs PACK_DEFINITION.sellLegs 投影（加 action:'sell'）
  const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
  const packSellLegs = PACK_DEFINITION.sellLegs.map((l) => ({
    id: l.id, action: 'sell', bypassDebounce: l.bypassDebounce, sellDebounce: l.sellDebounce,
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_summarize_main_pack_40', sourceTest: `${src}#F21`,
    description: '主包 40 卖腿全量摘要逐字（PACK_DEFINITION.sellLegs 投影 id/action:sell/bypassDebounce/sellDebounce；期望由真实 JS 模块运行得出）',
    op: 'summarizeSellLegDebounce', input: { strategies: packSellLegs },
  }));
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_max_window_main_pack_40', sourceTest: `${src}#F22`,
    description: '主包 40 卖腿最大冻结时间（含 byType 覆盖窗）= 8000',
    op: 'maxSellDebounceMs', input: { strategies: packSellLegs },
  }));

  // max window
  const btRaw = { id: 's8', action: 'sell', sellDebounce: { ...W, byType: BT } };
  for (const [suffix, strategies, desc] of [
    ['sample', legsSample, '样例 legs 最大 3500（买腿忽略）'],
    ['bytype_loaded', [btLoaded], 'loaded byType 覆盖窗 8000 > 基础 3500'],
    ['bytype_raw', [btRaw], 'raw sellDebounce.byType 覆盖窗 8000'],
    ['bypass_only', [{ id: 'x', action: 'sell', bypassDebounce: true, sellDebounce: null }], '只有旁路 → 0'],
    ['empty', [], '空列表 → 0'],
    ['null', null, 'null → 0'],
    ['bypass_with_bytype', [{ id: 'x', action: 'sell', bypassDebounce: true, sellDebounceByType: { high_cap: { debounceMs: 9000, minTicks: 1, maxWaitMs: 60000 } } }], '旁路腿带合法 byType 仍计入（第二趟无条件）'],
    ['maxwait_not_counted', [{ id: 'x', action: 'sell', bypassDebounce: false, sellDebounce: { debounceMs: 2000, minTicks: 1, maxWaitMs: 120000 } }], '只算 debounceMs 不计 maxWaitMs'],
    ['empty_loaded_no_raw', [{ id: 'x', action: 'sell', bypassDebounce: false, sellDebounce: { ...W, byType: { low_cap: { debounceMs: 9000, minTicks: 1, maxWaitMs: 60000 } } }, sellDebounceByType: {} }], 'sellDebounceByType:{} 不回落 raw byType'],
  ]) {
    out.push(makeSingle('sell-debounce', {
      id: `sell_debounce_max_window_${suffix}`, sourceTest: `${src}#B10-B11/B18`,
      description: `maxSellDebounceMs：${desc}`,
      op: 'maxSellDebounceMs', input: { strategies },
    }));
  }
  out.push(makeSingle('sell-debounce', {
    id: 'sell_debounce_max_window_invalid_leg_throws', sourceTest: `${src}#B3`,
    description: 'maxSellDebounceMs 遇非法卖腿 → throw',
    op: 'maxSellDebounceMs', input: { strategies: [{ id: 'bad', action: 'sell' }] },
  }));

  return out;
}

// ══════════════════════════════════════════════════════════════════════
// 3. replay-yield.json
// ══════════════════════════════════════════════════════════════════════
function buildReplayYieldCases() {
  const out = [];
  const src = 'test/_test_replay_yield.cjs';
  out.push(makeSingle('replay-yield', {
    id: 'ry_default_constant', sourceTest: `${src}#B5`,
    description: 'REPLAY_YIELD_SLICE_MS 常量 = 8',
    op: 'REPLAY_YIELD_SLICE_MS', input: {},
  }));
  const ctorCases = [
    ['default', undefined, '缺省 opts → sliceMs 8'],
    ['empty_obj', {}, '{} → sliceMs 8'],
    ['undefined_slice', { sliceMs: undefined }, 'sliceMs undefined → 默认 8'],
    ['fraction', { sliceMs: 2.5 }, '合法小数 sliceMs 2.5'],
  ];
  for (const [suffix, ctor, desc] of ctorCases) {
    const def = {
      id: `ry_validation_${suffix}`, sourceTest: `${src}#B5`,
      description: `createReplayYielder 合法构造：${desc}`,
      op: 'createReplayYielder', input: {},
    };
    if (ctor !== undefined) def.ctor = ctor;
    out.push(makeSingle('replay-yield', def));
  }
  for (const [suffix, val, desc] of [
    ['0', 0, '0'], ['neg1', -1, '-1'], ['nan', NaN, 'NaN'], ['inf', Infinity, 'Infinity'],
    ['str8', '8', "'8'（字符串）"], ['null', null, 'null'],
  ]) {
    out.push(makeSingle('replay-yield', {
      id: `ry_validation_invalid_${suffix}`, sourceTest: `${src}#B5`,
      description: `createReplayYielder 非法 sliceMs=${desc} → throw 逐字 message`,
      op: 'createReplayYielder', ctor: { sliceMs: val }, input: {},
    }));
  }

  out.push(makeState('replay-yield', {
    id: 'ry_slice_sequence_B1_B3', sourceTest: `${src}#B1-B3`,
    description: '首 tick 恒让出（gap 0）；片内 +0/+7 不调度；恰 +8 让出 gap=8；stats 逐步',
    ctor: { sliceMs: 8 }, steps: [
      { op: 'tick', nowMs: 1000 },
      { op: 'stats' },
      { op: 'complete', gapMs: 0, completionNowMs: 1000 },
      { op: 'stats', capture: 'stats' },
      { op: 'tick', nowMs: 1000 },
      { op: 'tick', nowMs: 1007 },
      { op: 'tick', nowMs: 1008 },
      { op: 'complete', gapMs: 8, completionNowMs: 1008 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('replay-yield', {
    id: 'ry_request_vs_completion_B4', sourceTest: `${src}#B4`,
    description: 'gap 取请求时刻、片起点取完成时刻：1028 请求 gap=20，完成于 1400 → 1407 未到片、1408 到片',
    ctor: { sliceMs: 8 }, steps: [
      { op: 'tick', nowMs: 1000 },
      { op: 'complete', gapMs: 0, completionNowMs: 1000 },
      { op: 'tick', nowMs: 1008 },
      { op: 'complete', gapMs: 8, completionNowMs: 1008 },
      { op: 'tick', nowMs: 1015 },
      { op: 'tick', nowMs: 1028 },
      { op: 'complete', gapMs: 20, completionNowMs: 1400 },
      { op: 'stats' },
      { op: 'tick', nowMs: 1407 },
      { op: 'tick', nowMs: 1408 },
      { op: 'complete', gapMs: 8, completionNowMs: 1408 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('replay-yield', {
    id: 'ry_clock_regress', sourceTest: `${src}#B4`,
    description: '时钟回拨（t < lastYieldMs）：返回 undefined 不抛，maxGap 不变',
    ctor: { sliceMs: 8 }, steps: [
      { op: 'tick', nowMs: 1000 },
      { op: 'complete', gapMs: 0, completionNowMs: 1000 },
      { op: 'tick', nowMs: 1008 },
      { op: 'complete', gapMs: 8, completionNowMs: 1008 },
      { op: 'tick', nowMs: 500 },
      { op: 'tick', nowMs: 1007 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('replay-yield', {
    id: 'ry_fake_scheduler_protocol', sourceTest: `${src}#B1-B3`,
    description: '假调度器两阶段协议：tick 只调度（yields 不变）、complete 执行回调（yields++/maxGap）',
    ctor: { sliceMs: 8 }, steps: [
      { op: 'tick', nowMs: 1000 },
      { op: 'stats' },
      { op: 'complete', gapMs: 0, completionNowMs: 1000 },
      { op: 'stats' },
      { op: 'tick', nowMs: 1008 },
      { op: 'stats' },
      { op: 'complete', gapMs: 8, completionNowMs: 1008 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('replay-yield', {
    id: 'ry_boundaries_extra_slice_fraction', sourceTest: `${src}#B2-B4`,
    description: 'sliceMs=2.5：diff 2<2.5 不调度；diff 2.5 恰到片调度 gap=2.5',
    ctor: { sliceMs: 2.5 }, steps: [
      { op: 'tick', nowMs: 1000 },
      { op: 'complete', gapMs: 0, completionNowMs: 1000 },
      { op: 'tick', nowMs: 1002 },
      { op: 'tick', nowMs: 1002.5 },
      { op: 'complete', gapMs: 2.5, completionNowMs: 1002.5 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('replay-yield', {
    id: 'ry_boundaries_extra_completion_regress', sourceTest: `${src}#B4`,
    description: '完成时刻早于请求时刻：片起点=完成时刻 900（回拨），907 未到片、908 到片',
    ctor: { sliceMs: 8 }, steps: [
      { op: 'tick', nowMs: 1000 },
      { op: 'complete', gapMs: 0, completionNowMs: 900 },
      { op: 'stats' },
      { op: 'tick', nowMs: 907 },
      { op: 'tick', nowMs: 908 },
      { op: 'complete', gapMs: 8, completionNowMs: 908 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('replay-yield', {
    id: 'ry_boundaries_extra_first_tick_nan', sourceTest: `${src}#B1`,
    description: '非生产域 quirk：首 tick 永不看 now（now=NaN 仍调度 gap 0）；完成时刻 NaN → lastYieldMs=NaN；下一 tick NaN 比较 false 仍调度 gap=NaN（maxGap 不更新）',
    ctor: { sliceMs: 8 }, steps: [
      { op: 'tick', nowMs: NaN },
      { op: 'complete', gapMs: 0, completionNowMs: NaN },
      { op: 'stats' },
      { op: 'tick', nowMs: 100 },
      { op: 'complete', gapMs: NaN, completionNowMs: 100 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('replay-yield', {
    id: 'ry_boundaries_extra_infinity', sourceTest: `${src}#B4`,
    description: '非生产域 quirk：now=-Infinity 首 tick 调度；完成后 lastYield=-Infinity，下一 tick 0 差 Infinity 调度 gap=Infinity → maxGapMs=Infinity',
    ctor: { sliceMs: 8 }, steps: [
      { op: 'tick', nowMs: -Infinity },
      { op: 'complete', gapMs: 0, completionNowMs: -Infinity },
      { op: 'stats' },
      { op: 'tick', nowMs: 0 },
      { op: 'complete', gapMs: Infinity, completionNowMs: 0 },
      { op: 'stats' },
    ],
  }));
  out.push(makeSingle('replay-yield', {
    id: 'ry_no_yield_decision_neutral_C2', sourceTest: `${src}#C2`,
    description: '决策中性 C2 确定性模拟（4000 tick×37ms，eval 每 50 tick 一次）：开/关让出处理日志逐位相同；虚拟时钟不变；观测 yields/maxGap 仅由注入时钟决定',
    op: 'decisionNeutralC2',
    input: { count: 4000, startTs: S, stepMs: 37, sliceMs: 1, evalMod: 50, evalResidue: 37 },
  }));
  out.push(makeSingle('replay-yield', {
    id: 'ry_log_format', sourceTest: `${src}#D4`,
    description: '收尾日志字符串格式（模板取自 BacktestEngine 源码）：事件循环让出=3次(最长占用20ms)',
    op: 'logFormat', input: { yields: 3, maxGapMs: 20 },
  }));
  out.push(makeSingle('replay-yield', {
    id: 'ry_stats_fresh_object', sourceTest: `${src}#B4`,
    description: 'stats() 每次返回新对象：外部改第一次返回值不影响第二次（jsOnly 引用语义断言）',
    op: 'statsFresh', input: { sliceMs: 8 }, jsOnly: true,
  }));
  return out;
}

// ══════════════════════════════════════════════════════════════════════
// 4. sell-confirm-debouncer.json
// ══════════════════════════════════════════════════════════════════════
function buildSellConfirmCases() {
  const out = [];
  const src = 'test/_test_sell_debounce_mechanisms.cjs';
  const srcLeg = 'test/_test_sell_debounce_leg_config.cjs';
  const tick = (timestamp, extra = {}) => ({ timestamp, ...extra });
  const lt = (txHash, logIndex, ts) => ({ txHash, logIndex, timestamp: ts });

  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_virtual_basic', sourceTest: `${src}#1`,
    description: 'virtual 基础：首真起计、二触不重置（suppressed=1）、advance startTs+9999 不 fire、startTs+10000 fire、fire 带首真 tick、fireTs=advance 时刻、pending 清空',
    ctor: { debounceMs: 10000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'TOK_A', tick: tick(1000), capture: 'pending' },
      { op: 'touch', token: 'TOK_A', tick: tick(6000), capture: 'stats' },
      { op: 'size' },
      { op: 'advance', nowTs: 10999 },
      { op: 'size' },
      { op: 'advance', nowTs: 11000, capture: 'pending' },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_virtual_clear_and_multi_token', sourceTest: `${src}#1`,
    description: 'virtual clear 永不 fire；多 token 独立起算（Map 插入序快照）',
    ctor: { debounceMs: 10000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'X', tick: tick(5000) },
      { op: 'clear', token: 'X' },
      { op: 'touch', token: 'T_C', tick: tick(100) },
      { op: 'touch', token: 'T_D', tick: tick(200), capture: 'pending' },
      { op: 'advance', nowTs: 10100 },
      { op: 'size' },
      { op: 'advance', nowTs: 10200 },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_debounce_zero_touch_fire_virtual', sourceTest: `${src}#1`,
    description: 'virtual debounceMs=0：touch 即 fire（fireTs=tick.timestamp，3 参回调无 info 键，不建 pending）',
    ctor: { debounceMs: 0, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T_E', tick: tick(7777), capture: 'stats' },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_debounce_zero_legopts_virtual', sourceTest: `${src}#1`,
    description: 'virtual 腿级 debounceMs=0：touch 即 fire（3 参无 info）',
    ctor: { debounceMs: 5000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T_E2', tick: tick(8888), legOpts: { debounceMs: 0 }, capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_debounce_zero_touch_fire_real', sourceTest: `${src}#1`,
    description: 'real debounceMs=0：touch 即 fire，fireTs=Date.now（假钟 12345），3 参无 info，不挂 timer/pending',
    ctor: { debounceMs: 0, mode: 'real' }, steps: [
      { op: 'advanceClock', toMs: 12345 },
      { op: 'touch', token: 'T_ER', tick: tick(1), capture: 'stats' },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));

  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_dual_gate_virtual', sourceTest: `${src}#双门`,
    description: 'virtual 双门 AND：时间到证据不足（ticks=1<2）不 fire；凑齐第 2 证据后 advance fire 非强制',
    ctor: { debounceMs: 10000, minTicks: 2, maxWaitMs: 60000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T_V1', tick: tick(1000) },
      { op: 'touch', token: 'T_V1', tick: tick(5000), capture: 'pending' },
      { op: 'advance', nowTs: 12000 },
      { op: 'size' },
      { op: 'touch', token: 'T_V1', tick: tick(12500), capture: 'pending' },
      { op: 'advance', nowTs: 13000, capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_dual_gate_virtual_force', sourceTest: `${src}#双门`,
    description: 'virtual 双门 + maxWait 强制：minTicks=5,maxWait=30000，advance 20000 不 fire，31000 强制 fire forced=true',
    ctor: { debounceMs: 10000, minTicks: 5, maxWaitMs: 30000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T_V2', tick: tick(0) },
      { op: 'touch', token: 'T_V2', tick: tick(5000) },
      { op: 'advance', nowTs: 20000 },
      { op: 'size' },
      { op: 'advance', nowTs: 31000, capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_dual_gate_virtual_min0', sourceTest: `${src}#双门`,
    description: 'virtual minTicks=0 纯时间语义：9999 不 fire，10000 fire 非 force',
    ctor: { debounceMs: 10000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T_V3', tick: tick(0) },
      { op: 'advance', nowTs: 9999 },
      { op: 'size' },
      { op: 'advance', nowTs: 10000, capture: 'stats' },
    ],
  }));

  // T270
  const T0 = 1791015635000;
  const BUY = T0 + 5000;
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_t270_virtual_blind_fire', sourceTest: `${src}#T270`,
    description: 'T270 virtual 事故现场：上限 3s + 零证据，advance(T0+1000) 不 fire，买入 tick 到达 advance(BUY) 强制 fire（ticksSeen=0, fireTs=BUY）',
    ctor: { debounceMs: 0, minTicks: 0, maxWaitMs: 120000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T270', tick: tick(T0), legOpts: { debounceMs: 1000, minTicks: 1, maxWaitMs: 3000 } },
      { op: 'advance', nowTs: T0 + 1000 },
      { op: 'size' },
      { op: 'advance', nowTs: BUY, capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_t270_virtual_counter_scene', sourceTest: `${src}#T270`,
    description: 'T270 对拍臂上限 60s：BUY 时零证据不强制 fire；BUY 作证据后 advance BUY+1 非强制 fire（ticksSeen=1）',
    ctor: { debounceMs: 0, minTicks: 0, maxWaitMs: 120000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T270', tick: tick(T0), legOpts: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 } },
      { op: 'advance', nowTs: BUY },
      { op: 'size' },
      { op: 'touch', token: 'T270', tick: { timestamp: BUY, tx_hash: '0x3ac060a2', log_index: 42 }, legOpts: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 } },
      { op: 'advance', nowTs: BUY + 1, capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_t270_virtual_dead_ticket', sourceTest: `${src}#T270`,
    description: 'T270 死票：上限 60s 内零证据不 fire；到 T0+60000 强制 fire forced=true',
    ctor: { debounceMs: 0, minTicks: 0, maxWaitMs: 120000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T270', tick: tick(T0), legOpts: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 } },
      { op: 'advance', nowTs: T0 + 59999 },
      { op: 'size' },
      { op: 'advance', nowTs: T0 + 60000, capture: 'stats' },
    ],
  }));

  // T109 dedup
  const t1 = lt('0xaaa', 10, 1000);
  const t2 = lt('0xbbb', 20, 5000);
  const t3 = lt('0xccc', 30, 9000);
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_dedup_t109', sourceTest: `${src}#T109`,
    description: 'T109 双投递去重：3 真笔×双投递 deduped=3/suppressed=2；时间到证据 2<5 不 fire；补 3 笔新 tick 凑满 5 才 fire',
    ctor: { debounceMs: 10000, minTicks: 5, maxWaitMs: 60000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'DEDUP', tick: t1 },
      { op: 'touch', token: 'DEDUP', tick: t1 },
      { op: 'touch', token: 'DEDUP', tick: t2 },
      { op: 'touch', token: 'DEDUP', tick: t2 },
      { op: 'touch', token: 'DEDUP', tick: t3 },
      { op: 'touch', token: 'DEDUP', tick: t3, capture: 'stats' },
      { op: 'touch', token: 'DEDUP', tick: t3, capture: 'pending' },
      { op: 'advance', nowTs: 11000 },
      { op: 'size' },
      { op: 'touch', token: 'DEDUP', tick: lt('0xddd', 40, 12000) },
      { op: 'touch', token: 'DEDUP', tick: lt('0xeee', 50, 13000) },
      { op: 'touch', token: 'DEDUP', tick: lt('0xfff', 60, 14000) },
      { op: 'advance', nowTs: 15000, capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_dedup_t109_same_tx_diff_log', sourceTest: `${src}#T109`,
    description: '同 txHash 不同 logIndex（聚合交易多事件）= 独立证据，各计一份',
    ctor: { debounceMs: 100, minTicks: 1, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'AGG', tick: lt('0xsame', 1, 0) },
      { op: 'touch', token: 'AGG', tick: lt('0xsame', 2, 50), capture: 'pending' },
      { op: 'advance', nowTs: 200, capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_dedup_t109_snake_case', sourceTest: `${src}#T109`,
    description: 'snake_case 键（回测 tick）同 tx_hash:log_index 去重；新 log_index 才是证据',
    ctor: { debounceMs: 100, minTicks: 1, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'BT', tick: { tx_hash: '0xzzz', log_index: 7, timestamp: 0, token_address: 'T' } },
      { op: 'touch', token: 'BT', tick: { tx_hash: '0xzzz', log_index: 7, timestamp: 50 }, capture: 'stats' },
      { op: 'advance', nowTs: 50 },
      { op: 'size' },
      { op: 'touch', token: 'BT', tick: { tx_hash: '0xzzz', log_index: 8, timestamp: 60 } },
      { op: 'advance', nowTs: 200, capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_dedup_t109_nokey', sourceTest: `${src}#T109`,
    description: '无链上键 tick 按独立证据计（3 笔凑 minTicks=2 fire）',
    ctor: { debounceMs: 100, minTicks: 2, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'NOKEY', tick: tick(0) },
      { op: 'touch', token: 'NOKEY', tick: tick(50) },
      { op: 'touch', token: 'NOKEY', tick: tick(60), capture: 'pending' },
      { op: 'advance', nowTs: 300, capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_dedup_t109_key_fallbacks', sourceTest: `${src}#3`,
    description: "identity 回退：txHash='' 回退 tx_hash；logIndex=null 回退 log_index；logIndex=0 有效；同 key 去重",
    ctor: { debounceMs: 100, minTicks: 1, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'FB', tick: { txHash: '', tx_hash: '0xreal', logIndex: null, log_index: 0, timestamp: 0 } },
      { op: 'touch', token: 'FB', tick: { txHash: '', tx_hash: '0xreal', logIndex: null, log_index: 0, timestamp: 20 }, capture: 'stats' },
      { op: 'touch', token: 'FB', tick: { txHash: '0xzero', logIndex: 0, timestamp: 30 } },
      { op: 'touch', token: 'FB', tick: { txHash: '0xzero', logIndex: 0, timestamp: 40 }, capture: 'stats' },
      { op: 'touch', token: 'FB', tick: { txHash: '0xzero', logIndex: 1, timestamp: 50 }, capture: 'pending' },
    ],
  }));

  // T109b interleaved
  const ilvTicks = [
    lt('0xblk453', 58, 0), lt('0xblk454', 50, 1000), lt('0xblk459', 59, 3000),
    lt('0xblk461', 113, 5000), lt('0xblk461', 138, 5200), lt('0xblk463', 51, 7000),
  ];
  const ilvSteps = [
    { op: 'touch', token: 'ILV', tick: ilvTicks[0] },
    { op: 'touch', token: 'ILV', tick: ilvTicks[1] },
    { op: 'touch', token: 'ILV', tick: ilvTicks[2] },
    { op: 'touch', token: 'ILV', tick: ilvTicks[1] },
    { op: 'touch', token: 'ILV', tick: ilvTicks[0] },
    { op: 'touch', token: 'ILV', tick: ilvTicks[3] },
    { op: 'touch', token: 'ILV', tick: ilvTicks[4] },
    { op: 'touch', token: 'ILV', tick: ilvTicks[2] },
    { op: 'touch', token: 'ILV', tick: ilvTicks[5] },
    { op: 'touch', token: 'ILV', tick: ilvTicks[3] },
    { op: 'touch', token: 'ILV', tick: ilvTicks[4] },
    { op: 'touch', token: 'ILV', tick: ilvTicks[5], capture: 'pending' },
    { op: 'stats' },
    { op: 'advance', nowTs: 10500 },
    { op: 'size' },
  ];
  for (let i = 0; i < 5; i++) ilvSteps.push({ op: 'touch', token: 'ILV', tick: lt('0xnew' + i, i, 12000 + i * 100) });
  ilvSteps.push({ op: 'advance', nowTs: 13000, capture: 'stats' });
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_dedup_interleaved_t109b', sourceTest: `${src}#T109b`,
    description: 'T109b 0x1cffe 交错回推：6 真笔×12 交错投递 → ticksSeen=5, deduped=6, minTicks=10 不 fire；补 5 笔新 → 10 证据 fire',
    ctor: { debounceMs: 3500, minTicks: 10, maxWaitMs: 120000, mode: 'virtual' }, steps: ilvSteps,
  }));
  const capSteps = [{ op: 'touch', token: 'CAP', tick: lt('0xc0', 0, 0) }];
  for (let i = 1; i <= 30; i++) capSteps.push({ op: 'touch', token: 'CAP', tick: lt('0xc' + i, i, i) });
  capSteps.push({ op: 'size', capture: 'pending' });
  capSteps.push({ op: 'touch', token: 'CAP', tick: lt('0xc30', 30, 31), capture: 'pending' });
  capSteps.push({ op: 'advance', nowTs: 200000, capture: 'stats' });
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_seen_keys_order_and_bound', sourceTest: `${src}#T109b`,
    description: 'seenKeys 插入序 + 有界 ≤minTicks+1：arm c0 + 30 新 key → Set 仅 [c0,c1,c2,c3]（4 个），ticksSeen=31（封顶后重复 c30 不再拦）',
    ctor: { debounceMs: 100000, minTicks: 3, maxWaitMs: 1000000, mode: 'virtual' }, steps: capSteps,
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_seen_keys_cap_min0', sourceTest: `${src}#T109b`,
    description: 'minTicks=0：arm 有 key 时 seenKeys size=1 > 0 永不再加（旧 key 重复仍去重）；arm 无 key 时 size=0 可加一次到 1',
    ctor: { debounceMs: 100000, minTicks: 0, maxWaitMs: 1000000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'M0A', tick: lt('a', 0, 0) },
      { op: 'touch', token: 'M0A', tick: lt('b', 1, 1), capture: 'pending' },
      { op: 'touch', token: 'M0B', tick: tick(0) },
      { op: 'touch', token: 'M0B', tick: lt('k', 1, 1), capture: 'pending' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_arm_key_preoccupy', sourceTest: `${src}#T109b`,
    description: 'arm tick 自身 key 预占 seenKeys：arm wallet 段回推 deduped=1 不凑证据；新 tick 才是第一份证据',
    ctor: { debounceMs: 100, minTicks: 1, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'ARM', tick: lt('0xarm', 5, 0) },
      { op: 'touch', token: 'ARM', tick: lt('0xarm', 5, 1), capture: 'stats' },
      { op: 'touch', token: 'ARM', tick: lt('0xnext', 6, 50), capture: 'pending' },
      { op: 'advance', nowTs: 200, capture: 'stats' },
    ],
  }));

  // null scan (real fake timers)
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_null_scan_real', sourceTest: `${src}#T109`,
    description: 'real 扫描 null：clock1000 touch(null) 起 pending（startTs=1000）；再 touch null 不增 ticksSeen；clock1120 debounce timer 到点证据 0<2 转等待不 fire；回流真 tick 凑齐即时 fire（fireTs=1120）',
    ctor: { debounceMs: 40, minTicks: 2, maxWaitMs: 5000, mode: 'real' }, steps: [
      { op: 'advanceClock', toMs: 1000 },
      { op: 'touch', token: 'SCAN', tick: null, capture: 'pending' },
      { op: 'touch', token: 'SCAN', tick: null },
      { op: 'touch', token: 'SCAN', tick: null, capture: 'stats' },
      { op: 'advanceClock', toMs: 1120 },
      { op: 'fireNextDue', capture: 'pending' },
      { op: 'size' },
      { op: 'touch', token: 'SCAN', tick: lt('0xrt', 1, 200), capture: 'pending' },
      { op: 'touch', token: 'SCAN', tick: lt('0xrt2', 2, 210), capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_null_scan_virtual_first_noop', sourceTest: `${src}#T109`,
    description: 'virtual 首次 touch(null)：无 timestamp 无法起算 → no-op（不建 pending、stats 不变）',
    ctor: { debounceMs: 100, minTicks: 0, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'SCANV', tick: null, capture: 'stats' },
      { op: 'advance', nowTs: 999999 },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_null_scan_virtual_pending', sourceTest: `${src}#T109`,
    description: 'virtual 已 pending 后 touch(null)：suppressed++、不增证据、不 fire；advance 到时间窗 fire（ticksSeen=0, minTicks=0）',
    ctor: { debounceMs: 10000, minTicks: 0, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'SCANVP', tick: tick(1000) },
      { op: 'touch', token: 'SCANVP', tick: null, capture: 'pending' },
      { op: 'stats' },
      { op: 'advance', nowTs: 11000, capture: 'stats' },
    ],
  }));

  // leg override
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_leg_override', sourceTest: `${src}#T109`,
    description: '腿级 minTicks=4 首真固化：窗内低门腿 touch 不改门；证据 2<4 不 fire；凑满 4 fire',
    ctor: { debounceMs: 100, minTicks: 2, maxWaitMs: 60000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'LEG_A', tick: lt('0x1', 1, 0), legOpts: { minTicks: 4 } },
      { op: 'touch', token: 'LEG_A', tick: lt('0x2', 1, 10), legOpts: { minTicks: 1 } },
      { op: 'touch', token: 'LEG_A', tick: lt('0x3', 1, 20), capture: 'pending' },
      { op: 'advance', nowTs: 200 },
      { op: 'size' },
      { op: 'touch', token: 'LEG_A', tick: lt('0x4', 1, 300) },
      { op: 'touch', token: 'LEG_A', tick: lt('0x5', 1, 310), capture: 'pending' },
      { op: 'advance', nowTs: 400, capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_leg_override_ctor_fallback', sourceTest: `${src}#T109`,
    description: '未带 legOpts 回落构造门（minTicks=2）：2 证据后 advance fire',
    ctor: { debounceMs: 100, minTicks: 2, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'LEG_B', tick: lt('0xa', 1, 1000) },
      { op: 'touch', token: 'LEG_B', tick: lt('0xb', 1, 1010) },
      { op: 'touch', token: 'LEG_B', tick: lt('0xc', 1, 1020), capture: 'pending' },
      { op: 'advance', nowTs: 2000, capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_leg_override_debounce_extend', sourceTest: `${src}#T109`,
    description: '腿级 debounceMs=300 延长窗口：250ms 不 fire，301ms fire',
    ctor: { debounceMs: 100, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'LEG_C', tick: lt('0xd', 1, 0), legOpts: { debounceMs: 300 } },
      { op: 'advance', nowTs: 250 },
      { op: 'size' },
      { op: 'advance', nowTs: 301, capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_leg_override_maxwait', sourceTest: `${src}#T109`,
    description: '腿级 maxWaitMs=5000 强制逃生门用 entry 值：4999 不 fire，5001 强制 fire',
    ctor: { debounceMs: 10000, minTicks: 5, maxWaitMs: 60000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'LEG_D', tick: lt('0xe', 1, 0), legOpts: { maxWaitMs: 5000 } },
      { op: 'advance', nowTs: 4999 },
      { op: 'size' },
      { op: 'advance', nowTs: 5001, capture: 'stats' },
    ],
  }));

  // fire snapshot C2/C7 + typeKey normalization
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_fire_snapshot_c2', sourceTest: `${srcLeg}#C1-C2`,
    description: 'C 段 fire 快照：首真固化三键 + 窗内后到不同腿参数不改门 + 重复 tick 去重；advance 1101 fire，info 快照 {startTs:1000,ticksSeen:1,debounceMs:100,minTicks:1,maxWaitMs:5000,forced:false,typeKey:null}',
    ctor: { debounceMs: 0, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T', tick: { txHash: '0xa', logIndex: 1, timestamp: 1000 }, legOpts: { debounceMs: 100, minTicks: 1, maxWaitMs: 5000 } },
      { op: 'touch', token: 'T', tick: { txHash: '0xb', logIndex: 2, timestamp: 1100 }, legOpts: { debounceMs: 999, minTicks: 99, maxWaitMs: 1 } },
      { op: 'touch', token: 'T', tick: { txHash: '0xa', logIndex: 1, timestamp: 1200 }, legOpts: { debounceMs: 1 }, capture: 'pending' },
      { op: 'advance', nowTs: 1101, capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_fire_snapshot_c7', sourceTest: `${srcLeg}#C7`,
    description: 'C7 覆盖窗：首真固化 mid_cap 8000/2/60000 + typeKey，窗内 low_cap/无 typeKey touch 不改门；advance 9000 fire 带 typeKey=mid_cap',
    ctor: { debounceMs: 0, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T', tick: { txHash: '0xa', logIndex: 1, timestamp: 1000 }, legOpts: { debounceMs: 8000, minTicks: 2, maxWaitMs: 60000, typeKey: 'mid_cap' } },
      { op: 'touch', token: 'T', tick: { txHash: '0xb', logIndex: 2, timestamp: 1100 }, legOpts: { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000, typeKey: 'low_cap' } },
      { op: 'touch', token: 'T', tick: { txHash: '0xc', logIndex: 3, timestamp: 1300 }, legOpts: { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000 }, capture: 'pending' },
      { op: 'advance', nowTs: 9000, capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_type_key_normalization', sourceTest: `${srcLeg}#B20`,
    description: "_touchTypeKey：数字 5→'5'、'' 保留为 ''、null/缺省→null；各 token 分别 advance fire 带出 info.typeKey",
    ctor: { debounceMs: 0, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'K1', tick: tick(0), legOpts: { debounceMs: 100, typeKey: 5 } },
      { op: 'touch', token: 'K2', tick: tick(0), legOpts: { debounceMs: 100, typeKey: '' } },
      { op: 'touch', token: 'K3', tick: tick(0), legOpts: { debounceMs: 100, typeKey: null } },
      { op: 'touch', token: 'K4', tick: tick(0), legOpts: { debounceMs: 100 }, capture: 'pending' },
      { op: 'advance', nowTs: 100, capture: 'stats' },
    ],
  }));

  // real fake timer cases
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_real_fake_timer_basic', sourceTest: `${src}#双门`,
    description: 'real 假钟假 timer：debounce 200/minTicks3/maxWait5000，首真+2 证据；advance 260 fireNextDue 时间到证据不足转等待；第 4 证据 touch 即时 fire（fireTs=260）',
    ctor: { debounceMs: 200, minTicks: 3, maxWaitMs: 5000, mode: 'real' }, steps: [
      { op: 'touch', token: 'T_G', tick: tick(1) },
      { op: 'touch', token: 'T_G', tick: tick(2) },
      { op: 'touch', token: 'T_G', tick: tick(3), capture: 'pending' },
      { op: 'advanceClock', toMs: 260 },
      { op: 'fireNextDue' },
      { op: 'size' },
      { op: 'touch', token: 'T_G', tick: tick(4), legOpts: { debounceMs: 200, minTicks: 3, maxWaitMs: 5000 }, capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_real_fake_timer_time_not_reached', sourceTest: `${src}#双门`,
    description: 'real 双门 AND：证据已凑齐但时间未到（debounce 200）不提前 fire；advance 到 200 timer 到点 fire',
    ctor: { debounceMs: 200, minTicks: 1, maxWaitMs: 5000, mode: 'real' }, steps: [
      { op: 'touch', token: 'T_H', tick: tick(1) },
      { op: 'touch', token: 'T_H', tick: tick(2), capture: 'pending' },
      { op: 'advanceClock', toMs: 100 },
      { op: 'runUntilIdle' },
      { op: 'size' },
      { op: 'advanceClock', toMs: 200 },
      { op: 'fireNextDue', capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_real_fake_timer_maxwait_force', sourceTest: `${src}#双门`,
    description: 'real maxWait 强制：debounce 30/minTicks5/maxWait150；advance 60 debounce timer 到点证据1<5转等待；advance 150 max timer 强制 fire forced=true',
    ctor: { debounceMs: 30, minTicks: 5, maxWaitMs: 150, mode: 'real' }, steps: [
      { op: 'touch', token: 'T_I', tick: tick(1) },
      { op: 'touch', token: 'T_I', tick: tick(2), capture: 'pending' },
      { op: 'advanceClock', toMs: 60 },
      { op: 'fireNextDue' },
      { op: 'size' },
      { op: 'advanceClock', toMs: 150 },
      { op: 'fireNextDue', capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_real_fake_timer_clear_cancels_wait', sourceTest: `${src}#双门`,
    description: 'real clear 取消转等待项：两 timer 全清，maxWait 不再触发',
    ctor: { debounceMs: 30, minTicks: 5, maxWaitMs: 150, mode: 'real' }, steps: [
      { op: 'touch', token: 'T_J', tick: tick(1) },
      { op: 'advanceClock', toMs: 60 },
      { op: 'fireNextDue', capture: 'pending' },
      { op: 'clear', token: 'T_J' },
      { op: 'size' },
      { op: 'advanceClock', toMs: 150 },
      { op: 'runUntilIdle' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_real_fake_timer_min0_pure_time', sourceTest: `${src}#双门`,
    description: 'real minTicks=0 纯时间语义：debounce 40 timer 到点即 fire 非强制',
    ctor: { debounceMs: 40, mode: 'real' }, steps: [
      { op: 'touch', token: 'T_K', tick: tick(1) },
      { op: 'advanceClock', toMs: 90 },
      { op: 'fireNextDue', capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_real_fake_timer_clear_all', sourceTest: `${src}#1`,
    description: 'real clearAll：清全部 timer + pending，不 fire，stats 保留',
    ctor: { debounceMs: 40, mode: 'real' }, steps: [
      { op: 'touch', token: 'X', tick: tick(1) },
      { op: 'touch', token: 'Y', tick: tick(2) },
      { op: 'clearAll' },
      { op: 'size' },
      { op: 'advanceClock', toMs: 100 },
      { op: 'runUntilIdle' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_real_fake_timer_existing_tick_frozen', sourceTest: `${src}#T109`,
    description: 'real existing.tick 不随后续 touch 更新：fire 回调恒带首真 tick（tick1）',
    ctor: { debounceMs: 200, minTicks: 2, maxWaitMs: 5000, mode: 'real' }, steps: [
      { op: 'touch', token: 'T_FIX', tick: { timestamp: 1, tag: 'tick1' } },
      { op: 'touch', token: 'T_FIX', tick: { timestamp: 2, tag: 'tick2' }, capture: 'pending' },
      { op: 'advanceClock', toMs: 210 },
      { op: 'fireNextDue' },
      { op: 'touch', token: 'T_FIX', tick: { timestamp: 3, tag: 'tick3' }, capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_real_fake_timer_reentry_new_window', sourceTest: `${src}#1`,
    description: 'fire 后同 token 再 touch 起新窗（JS _fire 先清 timer/删 pending 再 onFire；顺序等价于下一步 touch）：两次 fire 相隔 100ms',
    ctor: { debounceMs: 100, minTicks: 0, mode: 'real' }, steps: [
      { op: 'touch', token: 'T_RE', tick: { timestamp: 1, tag: 'first' } },
      { op: 'advanceClock', toMs: 100 },
      { op: 'fireNextDue', capture: 'stats' },
      { op: 'touch', token: 'T_RE', tick: { timestamp: 2, tag: 'second' }, capture: 'pending' },
      { op: 'advanceClock', toMs: 200 },
      { op: 'fireNextDue', capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_leg_zero_debounce_real', sourceTest: `${src}#T109`,
    description: 'real 腿级 debounceMs=0 即时 fire（3 参，fireTs=Date.now 假钟 100）',
    ctor: { debounceMs: 5000, mode: 'real' }, steps: [
      { op: 'advanceClock', toMs: 100 },
      { op: 'touch', token: 'LEG_R', tick: lt('0xf', 1, 1), legOpts: { debounceMs: 0 }, capture: 'stats' },
      { op: 'size' },
    ],
  }));

  // undefined / NaN debounce (Q11)
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_undefined_debounce_virtual', sourceTest: `${srcLeg}#C6`,
    description: 'Q11 virtual debounceMs=undefined：建 pending（debounceMs 编码 $jsUndefined、armed=false）；advance 1e9 永不 fire（timeOk 恒 false），pending 留存',
    ctor: { debounceMs: undefined, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'U1', tick: tick(1000), capture: 'pending' },
      { op: 'advance', nowTs: 1000000000 },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_undefined_debounce_virtual_force', sourceTest: `${srcLeg}#C4`,
    description: 'Q11 virtual debounceMs=undefined + minTicks=2,maxWait=30000：advance 31000 强制 fire forced=true（ticksSeen=0）',
    ctor: { debounceMs: undefined, minTicks: 2, maxWaitMs: 30000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'U2', tick: tick(1000), capture: 'pending' },
      { op: 'advance', nowTs: 31000, capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_undefined_debounce_real', sourceTest: `${srcLeg}#C6`,
    description: 'Q11 real debounceMs=undefined：setTimeout(fn, undefined) 归一 0ms → runUntilIdle 到点调 _tryFire 但 timeOk=false 不 fire；minTicks=0 永不 fire',
    ctor: { debounceMs: undefined, mode: 'real' }, steps: [
      { op: 'touch', token: 'U3', tick: tick(1), capture: 'pending' },
      { op: 'runUntilIdle' },
      { op: 'size' },
      { op: 'advanceClock', toMs: 5000 },
      { op: 'runUntilIdle' },
      { op: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_undefined_debounce_real_force', sourceTest: `${srcLeg}#C6`,
    description: 'Q11 real debounceMs=undefined + minTicks=2,maxWait=30000：debounce timer(0ms) 到点不 fire；advanceClock 30000 后 maxTimer 强制 fire forced=true',
    ctor: { debounceMs: undefined, minTicks: 2, maxWaitMs: 30000, mode: 'real' }, steps: [
      { op: 'touch', token: 'U4', tick: tick(1), capture: 'pending' },
      { op: 'runUntilIdle' },
      { op: 'size' },
      { op: 'advanceClock', toMs: 30000 },
      { op: 'fireNextDue', capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_nan_debounce_virtual', sourceTest: `${srcLeg}#C6`,
    description: 'Q11 debounceMs=NaN 与 undefined 同构：advance 1e9 不 fire；armed+maxWait 到点强制 fire',
    ctor: { debounceMs: NaN, minTicks: 1, maxWaitMs: 5000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'NAN1', tick: tick(0), capture: 'pending' },
      { op: 'advance', nowTs: 1000000000 },
      { op: 'size' },
      { op: 'advance', nowTs: 5000, capture: 'stats' },
    ],
  }));

  // boundary matrix
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_boundary_debounce_zero_virtual_null_tick_throws', sourceTest: `${srcLeg}#C6`,
    description: 'virtual debounceMs<=0 且 tick=null：读 tick.timestamp 抛 TypeError（按 JS 原样不兜底；message 逐字）',
    ctor: { debounceMs: 0, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'TZ', tick: null },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_boundary_debounce_zero_real_null_tick_ok', sourceTest: `${srcLeg}#C6`,
    description: 'real debounceMs<=0 且 tick=null：不抛，fireTs=Date.now 假钟 500，tick 透传 null（3 参无 info）',
    ctor: { debounceMs: 0, mode: 'real' }, steps: [
      { op: 'advanceClock', toMs: 500 },
      { op: 'touch', token: 'TZR', tick: null, capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_boundary_negative_debounce_virtual', sourceTest: `${srcLeg}#C6`,
    description: 'virtual debounceMs=-5 <=0：touch 即 fire，fireTs=tick.timestamp，3 参无 info',
    ctor: { debounceMs: -5, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'TN', tick: tick(1000), capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_boundary_exact_time', sourceTest: `${src}#双门`,
    description: 'timeOk 含端：elapsed 恰 == debounceMs（100）即 fire',
    ctor: { debounceMs: 100, minTicks: 0, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'ET', tick: tick(1000) },
      { op: 'advance', nowTs: 1099 },
      { op: 'size' },
      { op: 'advance', nowTs: 1100, capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_boundary_maxwait_exact', sourceTest: `${src}#双门`,
    description: 'maxWait 含端：nowTs-startTs 恰 == maxWaitMs（30000）→ 强制 fire forced=true',
    ctor: { debounceMs: 10000, minTicks: 5, maxWaitMs: 30000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'MW', tick: tick(0) },
      { op: 'advance', nowTs: 29999 },
      { op: 'size' },
      { op: 'advance', nowTs: 30000, capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_boundary_maxwait_zero_neg_nan', sourceTest: `${src}#双门`,
    description: 'maxWaitMs=0/负/NaN 关闭强制门：armed 且无证据时 advance 巨大仍不 fire（timeOk 过但 ticksOk 假）',
    ctor: { debounceMs: 100, minTicks: 2, maxWaitMs: 0, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'MW0', tick: tick(0) },
      { op: 'advance', nowTs: 1000000000 },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_boundary_maxwait_negative', sourceTest: `${src}#双门`,
    description: 'maxWaitMs=-5 关闭强制门：advance 巨大不 fire',
    ctor: { debounceMs: 100, minTicks: 2, maxWaitMs: -5, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'MWN', tick: tick(0) },
      { op: 'advance', nowTs: 1000000000 },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_boundary_maxwait_nan', sourceTest: `${src}#双门`,
    description: 'maxWaitMs=NaN 关闭强制门：advance 巨大不 fire',
    ctor: { debounceMs: 100, minTicks: 2, maxWaitMs: NaN, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'MWNA', tick: tick(0) },
      { op: 'advance', nowTs: 1000000000 },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_boundary_maxwait_default_120000', sourceTest: `${src}#双门`,
    description: 'maxWaitMs 缺省 120000：advance 119999 不 fire，advance 120000 强制 fire',
    ctor: { debounceMs: 1000, minTicks: 1, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'MWD', tick: tick(0) },
      { op: 'advance', nowTs: 119999 },
      { op: 'size' },
      { op: 'advance', nowTs: 120000, capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_boundary_minTicks_undefined', sourceTest: `${src}#双门`,
    description: 'minTicks=undefined 触发构造缺省 0（纯时间语义）：debounce 100 到点 fire',
    ctor: { debounceMs: 100, minTicks: undefined, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'MTU', tick: tick(0), capture: 'pending' },
      { op: 'advance', nowTs: 100, capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_maxwait_lt_debounce', sourceTest: `${src}#双门`,
    description: 'maxWaitMs < debounceMs（10000/5000,minTicks1）：advance 5000 时 force 条件真 → 强制 fire（即使 timeOk 未到）',
    ctor: { debounceMs: 10000, minTicks: 1, maxWaitMs: 5000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'MWLT', tick: tick(0) },
      { op: 'advance', nowTs: 5000, capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_maxwait_lt_debounce_min0', sourceTest: `${src}#双门`,
    description: 'maxWaitMs < debounceMs 但 minTicks=0（armed=false）：force 恒 false；advance 5000 不 fire，10000 时间门 fire 非强制',
    ctor: { debounceMs: 10000, minTicks: 0, maxWaitMs: 5000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'MWLT0', tick: tick(0) },
      { op: 'advance', nowTs: 5000 },
      { op: 'size' },
      { op: 'advance', nowTs: 10000, capture: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_onfire_throws_state_cleared', sourceTest: `${srcLeg}#C6`,
    description: 'onFire 抛错（case 级 onFireThrows 钩子）：异常向上传播（advance 步 transcript 记 throw），此时 pending 已删、stats.fired 已增',
    ctor: { debounceMs: 100, minTicks: 0, mode: 'virtual' }, onFireThrows: true, steps: [
      { op: 'touch', token: 'THR', tick: tick(0) },
      { op: 'advance', nowTs: 100 },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('sell-confirm-debouncer', {
    id: 'scd_clear_keeps_stats', sourceTest: `${src}#1`,
    description: 'clear/clearAll 不清 stats 四计数（fired/suppressed/forceFired/deduped 保留）',
    ctor: { debounceMs: 100, minTicks: 1, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'A', tick: lt('k1', 1, 0) },
      { op: 'touch', token: 'A', tick: lt('k1', 1, 10) },
      { op: 'touch', token: 'A', tick: lt('k2', 1, 20) },
      { op: 'advance', nowTs: 200, capture: 'stats' },
      { op: 'touch', token: 'B', tick: tick(0) },
      { op: 'clear', token: 'B' },
      { op: 'touch', token: 'C', tick: tick(0) },
      { op: 'clearAll' },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));

  return out;
}

// ══════════════════════════════════════════════════════════════════════
// 5. tick-debouncer.json
// ══════════════════════════════════════════════════════════════════════
function buildTickDebouncerCases() {
  const out = [];
  const src = 'test/_test_tick_debouncer.cjs';
  const srcBc = 'test/_test_backtest_block_clock.cjs';
  const tick = (timestamp, extra = {}) => ({ timestamp, ...extra });

  out.push(makeState('tick-debouncer', {
    id: 'td_due_settlement_A', sourceTest: `${src}#A`,
    description: 'A 事故现场反证：touch 25000，advance 25100 不 fire，advance 35000 → fireTs=到期时刻 25200（非 35000），tick=25000',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: '0x76b0', tick: tick(25000), capture: 'pending' },
      { op: 'advance', nowTs: 25100 },
      { op: 'size' },
      { op: 'advance', nowTs: 35000, capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_burst_reset_B', sourceTest: `${src}#B`,
    description: 'B burst 内重置：touch 25000/25100；advance 25250 不 fire；advance 25300 → fireTs=25300（tick 取末笔 25100，suppressed=1）',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: '0xa', tick: tick(25000) },
      { op: 'touch', token: '0xa', tick: tick(25100), capture: 'pending' },
      { op: 'advance', nowTs: 25250 },
      { op: 'size' },
      { op: 'advance', nowTs: 25300, capture: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_maxwait_C', sourceTest: `${src}#C`,
    description: 'C maxWait 到期：touch 0/300/600/900，debounce200 maxWait1000，advance1200 → fireTs=min(1100,1000)=1000',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: '0xa', tick: tick(0) },
      { op: 'touch', token: '0xa', tick: tick(300) },
      { op: 'touch', token: '0xa', tick: tick(600) },
      { op: 'touch', token: '0xa', tick: tick(900), capture: 'pending' },
      { op: 'advance', nowTs: 1200, capture: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_maxwait_C3', sourceTest: `${src}#C`,
    description: 'C3 持续 touch 推迟静默腿：debounce500 maxWait1000 touch 0/990，advance1001 → burst 腿先到期 fireTs=1000',
    ctor: { debounceMs: 500, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: '0xa', tick: tick(0) },
      { op: 'touch', token: '0xa', tick: tick(990), capture: 'pending' },
      { op: 'advance', nowTs: 1001, capture: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_multi_token_D', sourceTest: `${src}#D`,
    description: 'D 多 token 各自到期：debounce200 maxWait0；a@1000、b@5000；advance10000 → 快照插入序 fire a(1200) 后 b(5200)',
    ctor: { debounceMs: 200, maxWaitMs: 0, mode: 'virtual' }, steps: [
      { op: 'touch', token: '0xa', tick: tick(1000) },
      { op: 'touch', token: '0xb', tick: tick(5000), capture: 'pending' },
      { op: 'advance', nowTs: 10000, capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_immediate_virtual_E', sourceTest: `${src}#E`,
    description: 'E debounceMs=0 virtual：touch 即 fire，fireTs=tick.timestamp=77000，3 参，无 pending',
    ctor: { debounceMs: 0, maxWaitMs: 0, mode: 'virtual' }, steps: [
      { op: 'touch', token: '0xa', tick: tick(77000), capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_immediate_real_E', sourceTest: `${src}#E`,
    description: 'E debounceMs=0 real：touch 即 fire，fireTs=Date.now 假钟 1234，不挂 timer',
    ctor: { debounceMs: 0, maxWaitMs: 0, mode: 'real' }, steps: [
      { op: 'advanceClock', toMs: 1234 },
      { op: 'touch', token: '0xa', tick: tick(1), capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_real_noop_advance_E', sourceTest: `${src}#E`,
    description: 'E real 模式 advance no-op：touch 后 advance(999999) 不触发 fire（timer 驱动域外），pending 保留',
    ctor: { debounceMs: 200, maxWaitMs: 0, mode: 'real' }, steps: [
      { op: 'touch', token: '0xb', tick: tick(1), capture: 'pending' },
      { op: 'advance', nowTs: 999999 },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_clear_no_fire_E', sourceTest: `${src}#E`,
    description: 'E virtual clear 不 fire：touch 后 clear 再 advance 巨大无 fire',
    ctor: { debounceMs: 200, maxWaitMs: 0, mode: 'virtual' }, steps: [
      { op: 'touch', token: '0xc', tick: tick(1000) },
      { op: 'clear', token: '0xc' },
      { op: 'advance', nowTs: 999999 },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_tail_drain_F', sourceTest: `${src}#F`,
    description: 'F 尾 drain：lastTickTs=60000 touch，advance(660000=lastTickTs+10min) → fireTs=60200（非推进时刻），tick.timestamp=60000',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: '0xa', tick: tick(60000), capture: 'pending' },
      { op: 'advance', nowTs: 60000 + 10 * 60 * 1000, capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_touch_ts_C9', sourceTest: `${srcBc}#C9`,
    description: 'touchTs 第三参：touch({timestamp:1}, 999999) 用 touchTs 计 burstStart/lastTouch；advance 1000199 → fireTs 1000199',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: '0xa', tick: tick(1), touchTs: 999999, capture: 'pending' },
      { op: 'advance', nowTs: 1000198 },
      { op: 'size' },
      { op: 'advance', nowTs: 1000199, capture: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_touch_ts_zero', sourceTest: `${srcBc}#C9`,
    description: 'touchTs=0 合法不回退（burstStart=lastTouch=0）；advance 200 到期 fireTs=200',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: '0xa', tick: tick(1), touchTs: 0, capture: 'pending' },
      { op: 'advance', nowTs: 200, capture: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_touch_ts_null', sourceTest: `${srcBc}#C9`,
    description: 'touchTs=null 不回退（=== undefined 才回退）：burstStart=lastTouch=null；advance 1e9 → sinceBurst>=maxWait，fireTs=min(null+200=200, null+1000=1000)=200',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: '0xa', tick: tick(1), touchTs: null, capture: 'pending' },
      { op: 'advance', nowTs: 1000000000, capture: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_touch_ts_undefined', sourceTest: `${srcBc}#C9`,
    description: 'touchTs 显式 undefined 回退 tick.timestamp（burstStart=1）；advance 201 到期 fireTs=201',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: '0xa', tick: tick(1), touchTs: undefined, capture: 'pending' },
      { op: 'advance', nowTs: 201, capture: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_touch_ts_decimal', sourceTest: `${srcBc}#C9`,
    description: 'touchTs 小数原样参与 f64 运算：touchTs=1000.5，advance 1200.5 → fireTs 1200.5',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: '0xa', tick: tick(0), touchTs: 1000.5, capture: 'pending' },
      { op: 'advance', nowTs: 1200.5, capture: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_touch_ts_null_zero_debounce', sourceTest: `${srcBc}#C9`,
    description: 'debounceMs<=0 且 virtual touchTs=null：即时 fireTs=null（不做数值化）',
    ctor: { debounceMs: 0, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: '0xa', tick: tick(1), touchTs: null, capture: 'stats' },
    ],
  }));

  // block clock integration (sats shape)
  const blockClock = MODULES['block-clock'].mod;
  const satsTicks = () => {
    const mk = (li, blk, sec) => ({
      token_address: '0xsats', block_number: blk, timestamp: S + sec * 1000,
      tx_hash: `0x${blk}_${li}`, log_index: li,
    });
    return [mk(1, 1000, 0), mk(2, 1000, 0), mk(3, 1000, 0), mk(1, 1001, 0), mk(1, 1002, 1)];
  };
  const annotated = satsTicks();
  new blockClock.BlockClock().annotate(annotated);
  const vts = annotated.map((t) => t.vt);
  const buildClockSteps = (debounceMs, useVt) => {
    const steps = [];
    for (let i = 0; i < annotated.length; i++) {
      const tn = useVt ? vts[i] : annotated[i].timestamp;
      steps.push({ op: 'advance', nowTs: tn });
      steps.push({ op: 'touch', token: '0xsats', tick: tick(annotated[i].timestamp, { block: annotated[i].block_number }), touchTs: useVt ? vts[i] : undefined });
    }
    steps.push({ op: 'advance', nowTs: annotated[annotated.length - 1].timestamp + 10 * 60 * 1000, capture: 'stats' });
    return steps;
  };
  out.push(makeState('tick-debouncer', {
    id: 'td_block_clock_integration_200', sourceTest: `${srcBc}#B2`,
    description: '块时钟整合（sats 5 tick，vt=S,S,S,S+450,S+1000；debounce200 maxWait1000）：按块评估 3 次 fire（S+200/S+650/S+1200）',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: buildClockSteps(200, true),
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_block_clock_integration_600', sourceTest: `${srcBc}#B3`,
    description: '块时钟整合 debounce600>块间隔450：跨块合并 2 次 fire（首次 S+1000=min(450+600,0+1000)，尾 S+1200）',
    ctor: { debounceMs: 600, maxWaitMs: 1000, mode: 'virtual' }, steps: buildClockSteps(600, true),
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_block_clock_off_seconds_200', sourceTest: `${srcBc}#B1`,
    description: '时钟关（整秒）同参数 debounce200 maxWait1000：同秒 4 笔合并，2 次 fire（S+200 / S+1200）',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: buildClockSteps(200, false),
  }));

  // real fake timer cases
  out.push(makeState('tick-debouncer', {
    id: 'td_real_fake_timer_basic', sourceTest: `${srcBc}#C9b`,
    description: 'real 假钟假 timer：debounce200 maxWait1000；首 touch 设 debounce+maxWait；二 touch 只重置 debounce、保留 maxTimer 起点；先到者 fire 清另一，取最新 tick',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'real' }, steps: [
      { op: 'touch', token: 'T', tick: tick(1, { tag: 'first' }), touchTs: 999999, capture: 'pending' },
      { op: 'touch', token: 'T', tick: tick(2, { tag: 'second' }), touchTs: 2000000, capture: 'pending' },
      { op: 'advanceClock', toMs: 100 },
      { op: 'runUntilIdle' },
      { op: 'advanceClock', toMs: 200 },
      { op: 'fireNextDue', capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_real_fake_timer_same_due_order', sourceTest: `${src}#real`,
    description: 'real 同刻 due（debounce200=maxWait200）：debounce 先注册（seq1）先触发并清 maxTimer（seq2）；二次 fireNextDue 为 null',
    ctor: { debounceMs: 200, maxWaitMs: 200, mode: 'real' }, steps: [
      { op: 'touch', token: 'T', tick: tick(1), capture: 'pending' },
      { op: 'advanceClock', toMs: 200 },
      { op: 'fireNextDue' },
      { op: 'fireNextDue' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_real_fake_timer_maxwait_wins', sourceTest: `${src}#real`,
    description: 'real maxTimer 先到：debounce500 maxWait1000；clock700 二 touch 把 debounce 推到 1200，clock1000 maxTimer 到期 fire（清 debounce，取最新 tick）',
    ctor: { debounceMs: 500, maxWaitMs: 1000, mode: 'real' }, steps: [
      { op: 'touch', token: 'T', tick: tick(1, { tag: 'one' }) },
      { op: 'advanceClock', toMs: 700 },
      { op: 'touch', token: 'T', tick: tick(2, { tag: 'two' }), capture: 'pending' },
      { op: 'advanceClock', toMs: 1000 },
      { op: 'fireNextDue', capture: 'stats' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_real_fake_timer_clear_all', sourceTest: `${src}#E`,
    description: 'real clear/clearAll 清 timer 不 fire；stats 保留',
    ctor: { debounceMs: 40, maxWaitMs: 1000, mode: 'real' }, steps: [
      { op: 'touch', token: 'X', tick: tick(1) },
      { op: 'touch', token: 'Y', tick: tick(2) },
      { op: 'clear', token: 'X', capture: 'pending' },
      { op: 'clearAll' },
      { op: 'advanceClock', toMs: 2000 },
      { op: 'runUntilIdle' },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_real_fake_timer_tick_null', sourceTest: `${src}#E`,
    description: 'real tick=null 合法透传：pending.tick=null；timer 到点 fire tick=null',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'real' }, steps: [
      { op: 'touch', token: 'T', tick: null, capture: 'pending' },
      { op: 'advanceClock', toMs: 200 },
      { op: 'fireNextDue', capture: 'stats' },
      { op: 'size' },
    ],
  }));

  out.push(makeState('tick-debouncer', {
    id: 'td_boundary_virtual_tick_null_throws', sourceTest: `${src}#E`,
    description: 'virtual tick=null（正常分支）：读 tick.timestamp 抛 TypeError（message 逐字）',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T', tick: null },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_boundary_virtual_tick_null_zero_debounce_throws', sourceTest: `${src}#E`,
    description: 'virtual debounceMs<=0 且 tick=null：立即路径读 tick.timestamp 抛 TypeError',
    ctor: { debounceMs: 0, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T', tick: null },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_boundary_debounce_undefined', sourceTest: `${src}#E`,
    description: 'debounceMs 缺省（undefined）且 maxWaitMs 缺省：undefined<=0 false 建 pending；advance 巨大不到期（silent>=undefined false、maxWait undefined>0 false）',
    ctor: { mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T', tick: tick(0), capture: 'pending' },
      { op: 'advance', nowTs: 1000000000 },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_boundary_debounce_undefined_with_maxwait', sourceTest: `${src}#E`,
    description: 'quirk：debounceMs=undefined + maxWaitMs=1000 → advance 巨大时 burst 腿到期，fireTs=Math.min(NaN,1000)=NaN（$jsNumber NaN）',
    ctor: { maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T', tick: tick(0), capture: 'pending' },
      { op: 'advance', nowTs: 1000000000, capture: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_boundary_debounce_undefined_real', sourceTest: `${src}#E`,
    description: 'real debounceMs=undefined：setTimeout(fn, undefined) 归一 0ms，runUntilIdle 立即 fire（fireTs=Date.now 0）',
    ctor: { maxWaitMs: 1000, mode: 'real' }, steps: [
      { op: 'touch', token: 'T', tick: tick(1), capture: 'pending' },
      { op: 'runUntilIdle', capture: 'stats' },
      { op: 'size' },
    ],
  }));
  for (const [suffix, maxWaitMs, desc] of [
    ['zero', 0, '0'], ['neg', -1, '-1'], ['nan', NaN, 'NaN'],
  ]) {
    out.push(makeState('tick-debouncer', {
      id: `td_boundary_maxwait_${suffix}`, sourceTest: `${src}#E`,
      description: `maxWaitMs=${desc} 关闭 maxWait：debounce 500 touch 0，advance 499 不 fire，advance 500 fireTs=500`,
      ctor: { debounceMs: 500, maxWaitMs, mode: 'virtual' }, steps: [
        { op: 'touch', token: 'T', tick: tick(0) },
        { op: 'advance', nowTs: 499 },
        { op: 'size' },
        { op: 'advance', nowTs: 500, capture: 'stats' },
      ],
    }));
  }
  out.push(makeState('tick-debouncer', {
    id: 'td_boundary_maxwait_undefined', sourceTest: `${src}#E`,
    description: 'maxWaitMs 缺省（undefined）：maxWaitMs>0 false 关闭 maxWait；advance 500 到期 fireTs=500',
    ctor: { debounceMs: 500, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T', tick: tick(0) },
      { op: 'advance', nowTs: 500, capture: 'stats' },
    ],
  }));

  out.push(makeState('tick-debouncer', {
    id: 'td_multi_token_order', sourceTest: `${src}#D`,
    description: '多 token 插入序：先插 B(ts500) 后插 A(ts100)，advance 1000 回调顺序 B(700) 再 A(300)（按快照插入序非到期先后）',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'B', tick: tick(500) },
      { op: 'touch', token: 'A', tick: tick(100), capture: 'pending' },
      { op: 'advance', nowTs: 1000, capture: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_advance_new_entry_not_in_sweep', sourceTest: `${src}#E`,
    description: 'advance 后新 touch 的新 entry 留待下一趟：touch A/B 后 advance 1000 两者 fire；再 touch A 500 起新窗，advance 700 fire',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'A', tick: tick(0) },
      { op: 'touch', token: 'B', tick: tick(100) },
      { op: 'advance', nowTs: 1000, capture: 'stats' },
      { op: 'touch', token: 'A', tick: tick(500), capture: 'pending' },
      { op: 'advance', nowTs: 700, capture: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_clear_keeps_stats', sourceTest: `${src}#E`,
    description: 'clear/clearAll 不 fire 不重置 stats：先 fire 1 次再 clear/clearAll，stats.fired 保留',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'A', tick: tick(0) },
      { op: 'advance', nowTs: 300, capture: 'stats' },
      { op: 'touch', token: 'B', tick: tick(0) },
      { op: 'clear', token: 'B' },
      { op: 'touch', token: 'C', tick: tick(0) },
      { op: 'clearAll' },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_onfire_throws_state_cleared', sourceTest: `${src}#E`,
    description: 'onFire 抛错（case 级 onFireThrows 钩子）：异常向上传播（advance transcript 记 throw），旧 entry 已删、stats.fired 已增',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, onFireThrows: true, steps: [
      { op: 'touch', token: 'T', tick: tick(0) },
      { op: 'advance', nowTs: 300 },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_maxwait_boundary', sourceTest: `${src}#E`,
    description: '到期判定全闭区间：advance 恰 now-lastTouch==debounceMs（200）到期 fireTs=200',
    ctor: { debounceMs: 200, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T', tick: tick(0) },
      { op: 'advance', nowTs: 199 },
      { op: 'size' },
      { op: 'advance', nowTs: 200, capture: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_maxwait_boundary_burst_exact_silent_lt', sourceTest: `${src}#E`,
    description: 'burst 闭区间恰线：debounce500 maxWait500 touch 0/100，advance 500 → silent 400<500 但 sinceBurst 500>=500 到期，fireTs=min(600,500)=500',
    ctor: { debounceMs: 500, maxWaitMs: 500, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T', tick: tick(0) },
      { op: 'touch', token: 'T', tick: tick(100), capture: 'pending' },
      { op: 'advance', nowTs: 500, capture: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_maxwait_boundary_equal_legs', sourceTest: `${src}#E`,
    description: 'fireTs=min(dueSilent, dueBurst) 两腿相等：debounce500=maxWait500 touch 0，advance 500 → fireTs 500',
    ctor: { debounceMs: 500, maxWaitMs: 500, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T', tick: tick(0) },
      { op: 'advance', nowTs: 500, capture: 'stats' },
    ],
  }));
  out.push(makeState('tick-debouncer', {
    id: 'td_maxwait_boundary_burst_only', sourceTest: `${src}#E`,
    description: 'burst 闭区间 + lastTouch 重置：debounce500 maxWait1000；touch 0/400，advance899 不 fire，advance900 → silent500，dueSilent900 < dueBurst1000，fireTs=900',
    ctor: { debounceMs: 500, maxWaitMs: 1000, mode: 'virtual' }, steps: [
      { op: 'touch', token: 'T', tick: tick(0) },
      { op: 'touch', token: 'T', tick: tick(400), capture: 'pending' },
      { op: 'advance', nowTs: 899 },
      { op: 'size' },
      { op: 'advance', nowTs: 900, capture: 'stats' },
    ],
  }));
  return out;
}

// ══════════════════════════════════════════════════════════════════════
// 6. buy-signal-throttle.json
// ══════════════════════════════════════════════════════════════════════
function buildBuySignalThrottleCases() {
  const out = [];
  const src = 'test/_test_buy_signal_throttle.cjs';
  const srcJ = 'test/_test_entry_premise.cjs#J1-J2b';
  const ADDR = '0xpremise';
  const T0 = 1700000000000;

  for (const [suffix, ctor, desc] of [
    ['omitted', {}, '全缺省 → 3000/5/0'],
    ['undefined_explicit', { cooldownMs: undefined, maxPerToken: undefined, cooldownTicks: undefined }, '显式 undefined → 缺省'],
    ['nan_infinity', { cooldownMs: NaN, maxPerToken: Infinity, cooldownTicks: NaN }, 'NaN/Infinity → 缺省'],
    ['neg_zero', { cooldownMs: -1, maxPerToken: 0, cooldownTicks: 0 }, '-1/0/0 → 0/0/0'],
    ['floor', { cooldownMs: 0.9, maxPerToken: 2.9, cooldownTicks: 3.9 }, '小数向下取整 → 0/2/3'],
    ['string_null', { cooldownMs: '3000', maxPerToken: null, cooldownTicks: true }, "字符串/null/true 非有限 → 缺省 3000/5/0"],
    ['neg_infinity', { cooldownMs: -Infinity, maxPerToken: 'x', cooldownTicks: undefined }, '-Infinity/字符串/undefined → 缺省'],
  ]) {
    out.push(makeSingle('buy-signal-throttle', {
      id: `bst_ctor_${suffix}`, sourceTest: `${src}#A5`,
      description: `构造参数归一（Number.isFinite ? max(0,floor) : 缺省）：${desc}`,
      op: 'ctor', ctor, input: {},
    }));
  }

  out.push(makeState('buy-signal-throttle', {
    id: 'bst_cooldown_boundary_A1', sourceTest: `${src}#A1`,
    description: '冷却半开窗边界：首放行；+2999 拦（reason 精确）；+3000 放行；+3001 拦；cooldownDropped=2',
    ctor: { cooldownMs: 3000, maxPerToken: 5 }, steps: [
      { op: 'admit', token: '0xa', now: 1000000 },
      { op: 'admit', token: '0xa', now: 1002999 },
      { op: 'admit', token: '0xa', now: 1003000 },
      { op: 'admit', token: '0xa', now: 1003001 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_blocked_no_record_A2', sourceTest: `${src}#A2`,
    description: '被拦不记账：1000 放、1500/2500/3500 拦、4000 距首发恰 3000 放（fireCount=2，锚未续窗）',
    ctor: { cooldownMs: 3000, maxPerToken: 5 }, steps: [
      { op: 'admit', token: '0xa', now: 1000 },
      { op: 'admit', token: '0xa', now: 1500 },
      { op: 'admit', token: '0xa', now: 2500 },
      { op: 'admit', token: '0xa', now: 3500 },
      { op: 'admit', token: '0xa', now: 4000 },
      { op: 'stats' },
    ],
  }));
  const capSteps = [];
  for (let i = 0; i < 5; i++) capSteps.push({ op: 'admit', token: '0xb', now: i });
  capSteps.push({ op: 'admit', token: '0xb', now: 9999 });
  capSteps.push({ op: 'admit', token: '0xb', now: 99999 });
  capSteps.push({ op: 'stats' });
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_cap_A3', sourceTest: `${src}#A3`,
    description: '次数帽：cooldown 0/max 5，连发 5 次全过，第 6 次拦 cap；capDropped=2',
    ctor: { cooldownMs: 0, maxPerToken: 5 }, steps: capSteps,
  }));
  const disabledSteps = [];
  for (let i = 0; i < 20; i++) disabledSteps.push({ op: 'admit', token: '0xc', now: i });
  disabledSteps.push({ op: 'stats' });
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_disabled_A4', sourceTest: `${src}#A4`,
    description: '0/0 双关：同刻连发 20 次全过不限',
    ctor: { cooldownMs: 0, maxPerToken: 0 }, steps: disabledSteps,
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_disabled_negative_A4', sourceTest: `${src}#A4`,
    description: '负 cooldownMs 归一 0 关闭：同刻两次均放行',
    ctor: { cooldownMs: -1, maxPerToken: 5 }, steps: [
      { op: 'admit', token: '0xd', now: 1 },
      { op: 'admit', token: '0xd', now: 1 },
      { op: 'stats' },
    ],
  }));
  const defCapSteps = [];
  for (let i = 0; i < 5; i++) defCapSteps.push({ op: 'admit', token: '0xe', now: i * 10000 });
  defCapSteps.push({ op: 'admit', token: '0xe', now: 999999 });
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_first_offer_pass_and_cap_A5', sourceTest: `${src}#A5`,
    description: '首发射放行 + 缺省冷却下 5 次后第 6 次被 cap 拦（fireCount 封顶 5）',
    ctor: {}, steps: defCapSteps,
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_token_isolation_clear_A6_A7', sourceTest: `${src}#A6-A7`,
    description: 'token 隔离 + clear：两 token 独立；被拦计数保留；clear 后 size 0 且重发放行 fireCount=1，观测计数不清零',
    ctor: { cooldownMs: 3000, maxPerToken: 5 }, steps: [
      { op: 'admit', token: '0xf1', now: 1000 },
      { op: 'admit', token: '0xf2', now: 1000 },
      { op: 'admit', token: '0xf2', now: 1001, capture: 'stats' },
      { op: 'clear' },
      { op: 'size' },
      { op: 'stats' },
      { op: 'admit', token: '0xf1', now: 1001 },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_tick_gate_A9', sourceTest: `${src}#A9`,
    description: 'tick 双门 AND：首放行；时间过 tick 不足拦（tickDropped）；tick 过时间不足拦（cooldownDropped）；双过放行',
    ctor: { cooldownMs: 3000, maxPerToken: 0, cooldownTicks: 10 }, steps: [
      { op: 'admit', token: '0xa', now: 0, tickCount: 100 },
      { op: 'admit', token: '0xa', now: 4000, tickCount: 105 },
      { op: 'admit', token: '0xa', now: 2000, tickCount: 200 },
      { op: 'admit', token: '0xa', now: 3000, tickCount: 110 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_tick_gate_halfopen_A9', sourceTest: `${src}#A9`,
    description: 'tick 半开窗边界（时间门关）：+9 ticks 拦，恰 +10 ticks 放行',
    ctor: { cooldownMs: 0, maxPerToken: 0, cooldownTicks: 10 }, steps: [
      { op: 'admit', token: '0xb', now: 0, tickCount: 100 },
      { op: 'admit', token: '0xb', now: 999999, tickCount: 109 },
      { op: 'admit', token: '0xb', now: 999999, tickCount: 110 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_tick_gate_blocked_no_tick_anchor_A9', sourceTest: `${src}#A9`,
    description: '被拦不记 tick 锚：+5/+8 两笔被拦后，+10（110-100）恰过',
    ctor: { cooldownMs: 0, maxPerToken: 0, cooldownTicks: 10 }, steps: [
      { op: 'admit', token: '0xc', now: 0, tickCount: 100 },
      { op: 'admit', token: '0xc', now: 500, tickCount: 105 },
      { op: 'admit', token: '0xc', now: 6000, tickCount: 108 },
      { op: 'admit', token: '0xc', now: 6000, tickCount: 110 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_tick_gate_first_tick0_A9', sourceTest: `${src}#A9`,
    description: '首发射 tickCount=0 放行（lastFireTicks=-Infinity 锚）',
    ctor: { cooldownMs: 0, maxPerToken: 0, cooldownTicks: 10 }, steps: [
      { op: 'admit', token: '0xd', now: 0, tickCount: 0 },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_tick_gate_missing_tickcount_fail_open', sourceTest: `${src}#A9`,
    description: 'tickCount 缺失/undefined/NaN → 跳过 tick 门 fail-open 且不误计 tickDropped',
    ctor: { cooldownMs: 0, maxPerToken: 0, cooldownTicks: 10 }, steps: [
      { op: 'admit', token: '0xe', now: 0, tickCount: 100 },
      { op: 'admit', token: '0xe', now: 1 },
      { op: 'admit', token: '0xe', now: 2, tickCount: NaN },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_tick_gate_disabled_A9', sourceTest: `${src}#A9`,
    description: 'cooldownTicks=0 关闭 tick 门：同 tickCount 连发过、tc 回退也不拦',
    ctor: { cooldownMs: 0, maxPerToken: 0, cooldownTicks: 0 }, steps: [
      { op: 'admit', token: '0xf', now: 0, tickCount: 100 },
      { op: 'admit', token: '0xf', now: 1, tickCount: 100 },
      { op: 'admit', token: '0xf', now: 2, tickCount: 50 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_tick_gate_default_off', sourceTest: `${src}#A5`,
    description: 'cooldownTicks 缺省 0 关闭：同 tickCount 连发过',
    ctor: { cooldownMs: 0, maxPerToken: 0 }, steps: [
      { op: 'admit', token: '0xf0', now: 0, tickCount: 100 },
      { op: 'admit', token: '0xf0', now: 1, tickCount: 100 },
    ],
  }));

  // unanchor J1/J2/J2b + 边界
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_unanchor_J1', sourceTest: srcJ,
    description: 'J1 oracle：admit(1000) 放行 → unanchor(1000) true → admit(1500) 放行 fireCount2 → admit(2000) 拦 → 再 unanchor(1000) false',
    ctor: { cooldownMs: 3000, maxPerToken: 5, cooldownTicks: 0 }, steps: [
      { op: 'admit', token: ADDR, now: 1000 },
      { op: 'unanchor', token: ADDR, emissionMs: 1000 },
      { op: 'admit', token: ADDR, now: 1500 },
      { op: 'admit', token: ADDR, now: 2000 },
      { op: 'unanchor', token: ADDR, emissionMs: 1000 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_unanchor_J1_cap', sourceTest: srcJ,
    description: 'J1 次数帽场景：cap=2，admit(0) 撤锚 → admit(1) 放行 fireCount2 → admit(99999) 帽拦（fireCount 不回退）',
    ctor: { cooldownMs: 3000, maxPerToken: 2, cooldownTicks: 0 }, steps: [
      { op: 'admit', token: ADDR, now: 0 },
      { op: 'unanchor', token: ADDR, emissionMs: 0 },
      { op: 'admit', token: ADDR, now: 1 },
      { op: 'admit', token: ADDR, now: 99999 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_unanchor_J2_bad', sourceTest: srcJ,
    description: 'J2 事故现场：不撤回时 admit(1000)→admit(1600) 拦且 reason 含冷却中',
    ctor: { cooldownMs: 3000, maxPerToken: 5, cooldownTicks: 0 }, steps: [
      { op: 'admit', token: ADDR, now: 1000 },
      { op: 'admit', token: ADDR, now: 1600 },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_unanchor_J2_good', sourceTest: srcJ,
    description: 'J2 修复臂：admit(1000) 后 unanchor(1000)，1600 确认腿放行',
    ctor: { cooldownMs: 3000, maxPerToken: 5, cooldownTicks: 0 }, steps: [
      { op: 'admit', token: ADDR, now: 1000 },
      { op: 'unanchor', token: ADDR, emissionMs: 1000 },
      { op: 'admit', token: ADDR, now: 1600 },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_unanchor_J2b', sourceTest: srcJ,
    description: 'J2b 撤回只认刚发射那一次：未知票/早于锚/超 2s/NaN/undefined 全 false 且锚不动 → 2500 拦、4000 放行',
    ctor: { cooldownMs: 3000, maxPerToken: 5, cooldownTicks: 0 }, steps: [
      { op: 'unanchor', token: '0xnone', emissionMs: 1000 },
      { op: 'admit', token: ADDR, now: 1000 },
      { op: 'unanchor', token: ADDR, emissionMs: 999 },
      { op: 'unanchor', token: ADDR, emissionMs: 3001 },
      { op: 'unanchor', token: ADDR, emissionMs: NaN },
      { op: 'unanchor', token: ADDR, emissionMs: undefined },
      { op: 'admit', token: ADDR, now: 2500 },
      { op: 'admit', token: ADDR, now: 4000 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_unanchor_only_latest', sourceTest: `${srcJ}`,
    description: '两次 admit 后只撤最近一次：restore 到上一次锚；已撤过再撤 false',
    ctor: { cooldownMs: 3000, maxPerToken: 5, cooldownTicks: 0 }, steps: [
      { op: 'admit', token: 'T', now: 1000 },
      { op: 'admit', token: 'T', now: 5000 },
      { op: 'unanchor', token: 'T', emissionMs: 5000 },
      { op: 'admit', token: 'T', now: 5001 },
      { op: 'unanchor', token: 'T', emissionMs: 5001 },
      { op: 'unanchor', token: 'T', emissionMs: 1000 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_unanchor_first_emission_restores_minus_inf', sourceTest: `${srcJ}`,
    description: '撤回首次发射 → 锚回 −Infinity（下一次 admit 立即可发）；随后 prev 为 -Infinity，再撤可恢复 -Infinity',
    ctor: { cooldownMs: 3000, maxPerToken: 5, cooldownTicks: 0 }, steps: [
      { op: 'admit', token: 'T', now: 1000 },
      { op: 'unanchor', token: 'T', emissionMs: 1000 },
      { op: 'admit', token: 'T', now: 1001 },
      { op: 'admit', token: 'T', now: 1002 },
      { op: 'unanchor', token: 'T', emissionMs: 1001 },
      { op: 'admit', token: 'T', now: 1003 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_unanchor_window_edges', sourceTest: srcJ,
    description: 'unanchor 窗口含端：diff=2000 允许；diff=2001 拒且锚不动（3999 拦、4000 放行）',
    ctor: { cooldownMs: 3000, maxPerToken: 5, cooldownTicks: 0 }, steps: [
      { op: 'admit', token: 'A', now: 1000 },
      { op: 'unanchor', token: 'A', emissionMs: 3000 },
      { op: 'admit', token: 'A', now: 3001 },
      { op: 'admit', token: 'U', now: 1000 },
      { op: 'unanchor', token: 'U', emissionMs: 3001 },
      { op: 'admit', token: 'U', now: 3999 },
      { op: 'admit', token: 'U', now: 4000 },
      { op: 'stats' },
    ],
  }));
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_unanchor_invalid_emission_types', sourceTest: srcJ,
    description: 'emissionMs 非 number/非有限拒绝：字符串/Infinity/-Infinity/null/true 全 false',
    ctor: { cooldownMs: 3000, maxPerToken: 5, cooldownTicks: 0 }, steps: [
      { op: 'admit', token: 'S1', now: 1000 },
      { op: 'unanchor', token: 'S1', emissionMs: '1000' },
      { op: 'admit', token: 'S2', now: 1000 },
      { op: 'unanchor', token: 'S2', emissionMs: Infinity },
      { op: 'admit', token: 'S3', now: 1000 },
      { op: 'unanchor', token: 'S3', emissionMs: -Infinity },
      { op: 'admit', token: 'S4', now: 1000 },
      { op: 'unanchor', token: 'S4', emissionMs: null },
      { op: 'admit', token: 'S5', now: 1000 },
      { op: 'unanchor', token: 'S5', emissionMs: true },
    ],
  }));

  out.push(makeState('buy-signal-throttle', {
    id: 'bst_reason_strings', sourceTest: `${src}#A1-A3`,
    description: 'reason 精确文案与数值格式化：冷却 diff 2999.5→round 3000；负差→0；tick diff 9.6→round 10；cap 已发/上限',
    ctor: { cooldownMs: 3000, maxPerToken: 2, cooldownTicks: 10 }, steps: [
      { op: 'admit', token: 'R', now: 1000, tickCount: 100 },
      { op: 'admit', token: 'R', now: 3999.5, tickCount: 100 },
      { op: 'admit', token: 'R', now: 900, tickCount: 105 },
      { op: 'admit', token: 'R2', now: 0, tickCount: 100 },
      { op: 'admit', token: 'R2', now: 3000, tickCount: 109.6 },
      { op: 'admit', token: 'R2', now: 4000, tickCount: 110 },
      { op: 'admit', token: 'R2', now: 999999, tickCount: 999 },
      { op: 'stats' },
    ],
  }));

  // 被拦不建 state / 仅成功 token 计 size
  out.push(makeState('buy-signal-throttle', {
    id: 'bst_blocked_no_state_size', sourceTest: `${src}#A6`,
    description: '被拦不建新 state：多 token 中仅首次放行者入 Map（size 只计成功 token）；帽/冷却/ticks 拦均不加 state',
    ctor: { cooldownMs: 3000, maxPerToken: 1, cooldownTicks: 10 }, steps: [
      { op: 'admit', token: 'A', now: 0, tickCount: 100 },
      { op: 'admit', token: 'A', now: 10, tickCount: 100 },
      { op: 'admit', token: 'A', now: 99999, tickCount: 200 },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));
  return out;
}

// ══════════════════════════════════════════════════════════════════════
// 7. fp-retry-tracker.json
// ══════════════════════════════════════════════════════════════════════
function buildFpRetryTrackerCases() {
  const out = [];
  const src = 'test/_test_fp_retry_gate.cjs';
  const T0 = 1700000000000;

  for (const [suffix, hasCtor, ctor, desc] of [
    ['defaults_omitted', false, undefined, '缺省构造 → spacingMs=200, horizonMs=30000'],
    ['defaults_empty', true, {}, '{} → 200/30000'],
    ['custom_spacing', true, { spacingMs: 2000 }, '{spacingMs:2000} → 2000/30000'],
    ['custom_horizon', true, { horizonMs: 1000 }, '{horizonMs:1000} → 200/1000'],
    ['no_validation_nan', true, { spacingMs: NaN, horizonMs: 'x' }, '构造无校验：NaN/字符串直接存（$jsNumber NaN / "x"）'],
  ]) {
    const def = {
      id: `fpr_ctor_${suffix}`, sourceTest: `${src}#B`,
      description: `构造：${desc}`,
      op: 'ctor', input: {},
    };
    if (hasCtor) def.ctor = ctor;
    out.push(makeSingle('fp-retry-tracker', def));
  }

  out.push(makeState('fp-retry-tracker', {
    id: 'fpr_register_noop', sourceTest: `${src}#B`,
    description: 'register no-op：budget 0/-1/1.5/NaN/undefined/"x"/null 与 signalId undefined/null 均返回 null；已登记 pending 不被 no-op 覆盖；budget "2"/true 经 Number() 强转生效；signalId 0/""/false 合法',
    ctor: {}, steps: [
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's1', budget: 0, nowMs: T0 } },
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's1', budget: -1, nowMs: T0 } },
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's1', budget: 1.5, nowMs: T0 } },
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's1', budget: NaN, nowMs: T0 } },
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's1', budget: Infinity, nowMs: T0 } },
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's1', nowMs: T0 } },
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's1', budget: 'x', nowMs: T0 } },
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's1', budget: null, nowMs: T0 } },
      { op: 'register', token: 't', payload: { legId: 'L', signalId: null, budget: 2, nowMs: T0 } },
      { op: 'register', token: 't', payload: { legId: 'L', budget: 2, nowMs: T0 } },
      { op: 'pendingOf', token: 't' },
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's1', budget: 2, nowMs: T0, strategyName: 'leg0' } },
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's2', budget: 0, nowMs: T0 + 10 } },
      { op: 'pendingOf', token: 't' },
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's2', budget: '2', nowMs: T0 + 20 } },
      { op: 'register', token: 'u', payload: { legId: 'L', signalId: 'su', budget: true, nowMs: T0 } },
      { op: 'register', token: 'v', payload: { legId: 'L', signalId: 'sv', budget: '', nowMs: T0 } },
      { op: 'register', token: 'w', payload: { legId: 'L', signalId: 0, budget: 2, nowMs: T0 } },
      { op: 'register', token: 'x', payload: { legId: 'L', signalId: '', budget: 2, nowMs: T0 } },
      { op: 'register', token: 'y', payload: { legId: 'L', signalId: false, budget: 2, nowMs: T0 } },
      { op: 'size' },
      { op: 'stats' },
    ],
  }));

  out.push(makeState('fp-retry-tracker', {
    id: 'fpr_state_machine_B', sourceTest: `${src}#B`,
    description: 'B 状态机：登记 pending(rem2)；+100 null；+200 eval；拒一次 rem1 attempts 留痕；+399 null；+400 eval；新信号覆盖 pending；拒耗尽清 pending；pass 清 pending；expired 带 budget/attempts 拷贝且 pending 仍在',
    ctor: {}, steps: [
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's1', budget: 2, nowMs: T0, strategyName: 'leg0' } },
      { op: 'tickCheck', token: 't', nowMs: T0 + 100 },
      { op: 'tickCheck', token: 't', nowMs: T0 + 200 },
      { op: 'recordResult', token: 't', pass: false, reason: 'launch_fail_dead', nowMs: T0 + 200 },
      { op: 'pendingOf', token: 't' },
      { op: 'tickCheck', token: 't', nowMs: T0 + 399 },
      { op: 'tickCheck', token: 't', nowMs: T0 + 400 },
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's2', budget: 1, nowMs: T0 + 3500, strategyName: 'leg0' } },
      { op: 'pendingOf', token: 't' },
      { op: 'recordResult', token: 't', pass: false, reason: 'tail_no_buyer_pressure', nowMs: T0 + 6000 },
      { op: 'pendingOf', token: 't' },
      { op: 'register', token: 'u', payload: { legId: 'L', signalId: 's3', budget: 2, nowMs: T0 } },
      { op: 'recordResult', token: 'u', pass: true, reason: null, nowMs: T0 + 2100 },
      { op: 'pendingOf', token: 'u' },
      { op: 'tickCheck', token: 'u', nowMs: T0 + 9999 },
      { op: 'register', token: 'v', payload: { legId: 'L', signalId: 's4', budget: 3, nowMs: T0 } },
      { op: 'tickCheck', token: 'v', nowMs: T0 + 31000 },
      { op: 'pendingOf', token: 'v' },
      { op: 'clear', token: 'v' },
      { op: 'pendingOf', token: 'v' },
      { op: 'size' },
    ],
  }));

  out.push(makeState('fp-retry-tracker', {
    id: 'fpr_horizon_boundaries', sourceTest: `${src}#B`,
    description: '地平线边界：+30000 不 expired（按 spacing 返回 eval）；+30001 expired（优先于 eval）；spacing 恰等 eval、差 1 null；tickCheck 不改 lastEvalAt',
    ctor: {}, steps: [
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's1', budget: 1, nowMs: T0 } },
      { op: 'tickCheck', token: 't', nowMs: T0 + 30000 },
      { op: 'tickCheck', token: 't', nowMs: T0 + 30001 },
      { op: 'pendingOf', token: 't' },
      { op: 'register', token: 'u', payload: { legId: 'L', signalId: 's2', budget: 1, nowMs: T0 } },
      { op: 'tickCheck', token: 'u', nowMs: T0 + 199 },
      { op: 'tickCheck', token: 'u', nowMs: T0 + 200 },
      { op: 'tickCheck', token: 'u', nowMs: T0 + 200 },
      { op: 'pendingOf', token: 'u' },
    ],
  }));

  out.push(makeState('fp-retry-tracker', {
    id: 'fpr_note_skip', sourceTest: `${src}#E`,
    description: 'noteSkip：无 pending no-op；多次 +1；不动 lastEvalAt/remaining；recordResult 不重置 skips；clear/clearAll',
    ctor: {}, steps: [
      { op: 'noteSkip', token: 'missing' },
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's1', budget: 2, nowMs: T0 } },
      { op: 'noteSkip', token: 't' },
      { op: 'noteSkip', token: 't' },
      { op: 'pendingOf', token: 't' },
      { op: 'tickCheck', token: 't', nowMs: T0 + 200 },
      { op: 'recordResult', token: 't', pass: false, reason: 'x', nowMs: T0 + 200 },
      { op: 'pendingOf', token: 't' },
      { op: 'clear', token: 't' },
      { op: 'pendingOf', token: 't' },
      { op: 'register', token: 'a', payload: { legId: 'L', signalId: 's', budget: 1, nowMs: T0 } },
      { op: 'register', token: 'b', payload: { legId: 'L', signalId: 's', budget: 1, nowMs: T0 } },
      { op: 'clearAll' },
      { op: 'size' },
    ],
  }));

  const tB6 = 1762300218000;
  const T = (sec) => tB6 + sec * 1000;
  out.push(makeState('fp-retry-tracker', {
    id: 'fpr_case_b6ee_old_2s', sourceTest: `${src}#C`,
    description: 'T203c 事故反证：旧 spacingMs=2000，拒后 +0.8/+1.8/+1.9s 三笔 tick 全不评，+31.8s expired（attempts 空）',
    ctor: { spacingMs: 2000 }, steps: [
      { op: 'register', token: 'b6ee', payload: { legId: 'L', signalId: 's0', budget: 1, nowMs: tB6 } },
      { op: 'tickCheck', token: 'b6ee', nowMs: T(0.8) },
      { op: 'tickCheck', token: 'b6ee', nowMs: T(1.8) },
      { op: 'tickCheck', token: 'b6ee', nowMs: T(1.9) },
      { op: 'tickCheck', token: 'b6ee', nowMs: T(31.8) },
      { op: 'pendingOf', token: 'b6ee' },
    ],
  }));
  out.push(makeState('fp-retry-tracker', {
    id: 'fpr_case_b6ee_new_200ms', sourceTest: `${src}#C`,
    description: 'T203c 修复臂：缺省 200ms + budget 2；+0.8s eval 拒（remaining1），+1.8s eval 过（清 pending，attempts 2 条）',
    ctor: {}, steps: [
      { op: 'register', token: 'b6ee', payload: { legId: 'buy_0_1', signalId: 'sig1', budget: 2, nowMs: tB6 } },
      { op: 'tickCheck', token: 'b6ee', nowMs: T(0.8) },
      { op: 'recordResult', token: 'b6ee', pass: false, reason: 'launch_fail_dead', nowMs: T(0.8) },
      { op: 'tickCheck', token: 'b6ee', nowMs: T(1.8) },
      { op: 'recordResult', token: 'b6ee', pass: true, reason: null, nowMs: T(1.8) },
      { op: 'pendingOf', token: 'b6ee' },
      { op: 'size' },
    ],
  }));
  out.push(makeState('fp-retry-tracker', {
    id: 'fpr_case_b6ee_budget1', sourceTest: `${src}#C`,
    description: 'budget 1 反证：+0.8s 拒即耗尽清 pending，+1.8s 无预算可评（tickCheck null）',
    ctor: {}, steps: [
      { op: 'register', token: 'b6ee', payload: { legId: 'buy_0_1', signalId: 'sig1', budget: 1, nowMs: tB6 } },
      { op: 'tickCheck', token: 'b6ee', nowMs: T(0.8) },
      { op: 'recordResult', token: 'b6ee', pass: false, reason: 'launch_fail_dead', nowMs: T(0.8) },
      { op: 'pendingOf', token: 'b6ee' },
      { op: 'tickCheck', token: 'b6ee', nowMs: T(1.8) },
    ],
  }));

  // reason falsy / non-scalar truthy / pass truthy
  const reasonSteps = [];
  const falsyReasons = [
    ['empty_string', ''], ['zero', 0], ['false', false], ['null', null],
    ['undefined', undefined], ['nan', NaN],
  ];
  for (const [name, reason] of falsyReasons) {
    const tok = `f_${name}`;
    reasonSteps.push({ op: 'register', token: tok, payload: { legId: 'L', signalId: 's', budget: 2, nowMs: T0 } });
    reasonSteps.push({ op: 'recordResult', token: tok, pass: false, reason, nowMs: T0 + 200 });
  }
  const truthyReasons = [
    ['str', 'x'], ['one', 1], ['true', true], ['obj', { a: 1 }], ['arr', [1, 2]],
  ];
  for (const [name, reason] of truthyReasons) {
    const tok = `t_${name}`;
    reasonSteps.push({ op: 'register', token: tok, payload: { legId: 'L', signalId: 's', budget: 2, nowMs: T0 } });
    reasonSteps.push({ op: 'recordResult', token: tok, pass: false, reason, nowMs: T0 + 200 });
  }
  reasonSteps.push({ op: 'register', token: 'p_one', payload: { legId: 'L', signalId: 's', budget: 2, nowMs: T0 } });
  reasonSteps.push({ op: 'recordResult', token: 'p_one', pass: 1, reason: 'x', nowMs: T0 + 200 });
  reasonSteps.push({ op: 'register', token: 'p_str', payload: { legId: 'L', signalId: 's', budget: 2, nowMs: T0 } });
  reasonSteps.push({ op: 'recordResult', token: 'p_str', pass: 'x', reason: 'x', nowMs: T0 + 200 });
  reasonSteps.push({ op: 'register', token: 'p_zero', payload: { legId: 'L', signalId: 's', budget: 2, nowMs: T0 } });
  reasonSteps.push({ op: 'recordResult', token: 'p_zero', pass: 0, reason: 'x', nowMs: T0 + 200 });
  reasonSteps.push({ op: 'size' });
  out.push(makeState('fp-retry-tracker', {
    id: 'fpr_reason_falsy_and_truthy', sourceTest: `${src}#B`,
    description: 'Q8 quirk：reason || null（falsy→null，非空字符串/数字 1/true/对象/数组原样保留）；if(pass) truthy（1/"x" 走 pass 分支 verdict pass、返回 pass:true；0 走 reject）',
    ctor: {}, steps: reasonSteps,
  }));

  out.push(makeState('fp-retry-tracker', {
    id: 'fpr_ctor_and_noop_reset', sourceTest: `${src}#B`,
    description: '覆盖与 clear：同 token 有效 register 覆盖旧 pending；clear/clearAll 清条目后 pendingOf null',
    ctor: {}, steps: [
      { op: 'register', token: 'p', payload: { legId: 'L1', signalId: 's1', budget: 2, nowMs: T0 } },
      { op: 'register', token: 'q', payload: { legId: 'L2', signalId: 's2', budget: 1, nowMs: T0 } },
      { op: 'register', token: 'p', payload: { legId: 'L3', signalId: 's3', budget: 3, nowMs: T0 + 500 } },
      { op: 'pendingOf', token: 'p' },
      { op: 'clear', token: 'p' },
      { op: 'pendingOf', token: 'p' },
      { op: 'pendingOf', token: 'q' },
      { op: 'clearAll' },
      { op: 'pendingOf', token: 'q' },
      { op: 'size' },
    ],
  }));

  out.push(makeState('fp-retry-tracker', {
    id: 'fpr_tickcheck_boundaries', sourceTest: `${src}#B`,
    description: 'tickCheck 纯读：重复调不更新 lastEvalAt；expired 优先于 eval（spacing 已到且超地平线 → expired）；差 1 边界',
    ctor: {}, steps: [
      { op: 'register', token: 't', payload: { legId: 'L', signalId: 's', budget: 2, nowMs: T0 } },
      { op: 'tickCheck', token: 't', nowMs: T0 + 199 },
      { op: 'tickCheck', token: 't', nowMs: T0 + 200 },
      { op: 'tickCheck', token: 't', nowMs: T0 + 200 },
      { op: 'pendingOf', token: 't' },
      { op: 'tickCheck', token: 't', nowMs: T0 + 30000 },
      { op: 'tickCheck', token: 't', nowMs: T0 + 30001 },
      { op: 'pendingOf', token: 't' },
    ],
  }));

  out.push(makeState('fp-retry-tracker', {
    id: 'fpr_note_skip_and_exhaust', sourceTest: `${src}#E`,
    description: 'noteSkip 只在 pending 生命周期内；耗尽（remaining 恰 1→0）自动清 pending；后续 recordResult/tickCheck null',
    ctor: {}, steps: [
      { op: 'register', token: 'x', payload: { legId: 'L', signalId: 's', budget: 1, nowMs: T0 } },
      { op: 'noteSkip', token: 'x' },
      { op: 'recordResult', token: 'x', pass: false, reason: 'r', nowMs: T0 + 200 },
      { op: 'pendingOf', token: 'x' },
      { op: 'recordResult', token: 'x', pass: false, reason: 'r', nowMs: T0 + 400 },
      { op: 'tickCheck', token: 'x', nowMs: T0 + 600 },
      { op: 'size' },
    ],
  }));
  return out;
}

// ══════════════════════════════════════════════════════════════════════
// 8. platforms.json
// ══════════════════════════════════════════════════════════════════════
function buildPlatformsCases() {
  const out = [];
  const src = 'test/_test_gang_architecture.cjs#A';
  out.push(makeSingle('platforms', {
    id: 'platforms_dual_constant', sourceTest: src,
    description: "DUAL_PLATFORM 常量 = 'both'",
    op: 'DUAL_PLATFORM', input: {},
  }));
  const stringInputs = [
    ['both', 'both'], ['fourmeme', 'fourmeme'], ['flap', 'flap'], ['gang', 'gang'],
    ['BOTH', 'BOTH'], ['Both', 'Both'], ['empty', ''], ['space_fourmeme', ' fourmeme'],
    ['trailing_space', 'fourmeme '], ['flap_space', 'flap '],
  ];
  for (const [suffix, platform] of stringInputs) {
    out.push(makeSingle('platforms', {
      id: `platforms_resolve_${suffix}`, sourceTest: src,
      description: `resolvePlatforms(${JSON.stringify(platform)}) 全等比较（大小写敏感）`,
      op: 'resolvePlatforms', input: { platform },
    }));
  }
  out.push(makeSingle('platforms', {
    id: 'platforms_resolve_no_arg', sourceTest: src,
    description: 'resolvePlatforms() 无参（undefined）→ fourmeme',
    op: 'resolvePlatforms', input: {},
  }));
  out.push(makeSingle('platforms', {
    id: 'platforms_resolve_explicit_undefined', sourceTest: src,
    description: 'resolvePlatforms(undefined) 显式 undefined → fourmeme',
    op: 'resolvePlatforms', input: { platform: undefined },
  }));
  const rawInputs = [
    ['null', null], ['number_0', 0], ['number_1', 1], ['true', true], ['false', false],
    ['object', {}], ['array', []], ['nan', NaN], ['infinity', Infinity], ['neg_infinity', -Infinity],
  ];
  for (const [suffix, value] of rawInputs) {
    out.push(makeSingle('platforms', {
      id: `platforms_resolve_raw_${suffix}`, sourceTest: src,
      description: `resolvePlatformsRaw(${suffix}) 非字符串输入 → fourmeme，不抛错`,
      op: 'resolvePlatformsRaw', input: { value },
    }));
  }
  out.push(makeSingle('platforms', {
    id: 'platforms_returns_new_array', sourceTest: src,
    description: '每次调用返回独立数组（两次引用不同；改第一次不影响下次）— jsOnly 引用身份断言',
    op: 'resolvePlatformsNewArray', input: { platform: 'both' }, jsOnly: true,
  }));
  return out;
}

// ══════════════════════════════════════════════════════════════════════
// 验证与落盘
// ══════════════════════════════════════════════════════════════════════
function verifyFixture(fixture, filePath) {
  const required = ['schemaVersion', 'file', 'module', 'jsModule', 'baselineCommit', 'fixtures'];
  for (const k of required) if (!hasOwn(fixture, k)) throw new Error(`${filePath}: 缺头字段 ${k}`);
  if (fixture.schemaVersion !== 1) throw new Error(`${filePath}: schemaVersion 须为 1`);
  validateEncoded(fixture, '$');
  if (!Array.isArray(fixture.fixtures) || fixture.fixtures.length === 0) throw new Error(`${filePath}: fixtures 为空`);
  const ids = new Set();
  for (const c of fixture.fixtures) {
    if (!c.id || ids.has(c.id)) throw new Error(`${filePath}: 重复/缺失 case id ${c.id}`);
    ids.add(c.id);
    for (const k of ['id', 'sourceTest', 'description']) if (!hasOwn(c, k)) throw new Error(`${c.id}: 缺 ${k}`);
    const isState = hasOwn(c, 'steps');
    if (isState) {
      if (!hasOwn(c, 'ctor')) throw new Error(`${c.id}: state case 缺 ctor`);
      if (!c.expected || !Array.isArray(c.expected.transcript)) throw new Error(`${c.id}: 缺 expected.transcript`);
      if (c.expected.transcript.length !== c.steps.length) throw new Error(`${c.id}: transcript 长度≠steps`);
      for (let i = 0; i < c.steps.length; i++) {
        const t = c.expected.transcript[i];
        if (!hasOwn(t, 'returns') && !hasOwn(t, 'throw')) throw new Error(`${c.id}[${i}]: transcript 条目缺 returns/throw`);
        if (hasOwn(c.steps[i], 'capture') && !hasOwn(t, 'snapshot')) throw new Error(`${c.id}[${i}]: capture 但缺 snapshot`);
      }
      if (!hasOwn(c.expected, 'final')) throw new Error(`${c.id}: state case 缺 expected.final`);
    } else {
      if (!hasOwn(c, 'op')) throw new Error(`${c.id}: 缺 op`);
      if (!hasOwn(c, 'input')) throw new Error(`${c.id}: 缺 input`);
      if (!hasOwn(c, 'expected')) throw new Error(`${c.id}: 缺 expected`);
    }
  }
}

function writeFixture(modKey, cases) {
  const m = MODULES[modKey];
  const fixture = {
    schemaVersion: 1,
    file: m.file,
    module: m.module,
    jsModule: m.jsModule,
    baselineCommit: BASELINE_COMMIT,
    fixtures: cases,
  };
  verifyFixture(fixture, m.file);
  const text = `${JSON.stringify(fixture, null, 2)}\n`;
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const filePath = path.join(OUT_DIR, m.file);
  fs.writeFileSync(filePath, text, 'utf8');
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  validateEncoded(parsed, m.file);
  verifyFixture(parsed, m.file);
  return { file: m.file, count: cases.length, bytes: Buffer.byteLength(text, 'utf8'), sha256: sha256(text) };
}

function main() {
  const builders = [
    ['block-clock', buildBlockClockCases],
    ['sell-debounce', buildSellDebounceCases],
    ['replay-yield', buildReplayYieldCases],
    ['sell-confirm-debouncer', buildSellConfirmCases],
    ['tick-debouncer', buildTickDebouncerCases],
    ['buy-signal-throttle', buildBuySignalThrottleCases],
    ['fp-retry-tracker', buildFpRetryTrackerCases],
    ['platforms', buildPlatformsCases],
  ];
  const results = [];
  for (const [modKey, builder] of builders) {
    const cases = builder();
    results.push(writeFixture(modKey, cases));
  }
  console.log(`core fixtures recorded → ${path.relative(ROOT, OUT_DIR)}/`);
  let total = 0;
  for (const r of results) {
    total += r.count;
    console.log(`  ${r.file.padEnd(30)} cases=${String(r.count).padStart(4)} bytes=${String(r.bytes).padStart(7)} sha256=${r.sha256}`);
  }
  console.log(`  TOTAL cases=${total} files=${results.length}`);
}

if (require.main === module) main();
module.exports = { buildBlockClockCases, buildSellDebounceCases, buildReplayYieldCases, buildSellConfirmCases, buildTickDebouncerCases, buildBuySignalThrottleCases, buildFpRetryTrackerCases, buildPlatformsCases };
