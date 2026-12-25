#!/usr/bin/env node
/**
 * 金狗漏买定位工具纯函数单测（2026-12-06）——零 DB 零网络：
 * 只测 scripts/golden-dog-miss/lib.mjs 的纯函数（selectGoldenDogs /
 * computeLegsAgeUnion / classifyMissBySignals / normalizeSignal /
 * classifyZeroSignalSubBucket / legsForReplay / pickEarliestShouldBuy / toCsv）。
 *
 * 用法：node test/_test_golden_dog_miss.cjs
 */
'use strict';

const path = require('path');

let passed = 0;
const check = (name, cond, detail) => {
  console.log(`${cond ? '✅' : '❌'} ${name}`);
  if (!cond) { console.error(`   失败详情: ${detail || ''}`); process.exit(1); }
  passed++;
};

async function main() {
  const libPath = path.resolve(__dirname, '../scripts/golden-dog-miss/lib.mjs');
  const {
    selectGoldenDogs, computeLegsAgeUnion, classifyMissBySignals, normalizeSignal,
    classifyZeroSignalSubBucket, legsForReplay, pickEarliestShouldBuy, toCsv,
    DEFAULT_MIN_GAIN, DEFAULT_EXCLUDE_CATEGORIES,
    FAST_GRADUATION_BELOW_BLOCKS, isFastGraduation,
  } = await import(libPath);

  // ── 圈金狗过滤 ──
  const profs = [
    { address: '0xa', category: 'quality', max_change_percent: 800, peak_mcap_usd: 9000 },
    { address: '0xb', category: 'wash', max_change_percent: 900, peak_mcap_usd: 5000 },
    { address: '0xc', category: 'high_mcap_wash', max_change_percent: 700, peak_mcap_usd: 20000 },
    { address: '0xd', category: 'pump_dump', max_change_percent: 600, peak_mcap_usd: 8000 },
    { address: '0xe', category: 'normal', max_change_percent: 499, peak_mcap_usd: 7000 }, // 恰低于阈值
    { address: '0xf', category: 'quality', max_change_percent: 500, peak_mcap_usd: 8000 }, // 恰线
    { address: '0x0', category: 'normal', max_change_percent: null },                        // 无涨幅
  ];
  const sel = selectGoldenDogs(profs);
  check('圈金狗：默认阈值 500 且剔 wash/high_mcap_wash/pump_dump', sel.length === 2 && sel[0].address === '0xa' && sel[1].address === '0xf',
    JSON.stringify(sel.map((s) => s.address)));
  check('圈金狗：涨幅降序', sel[0].max_change_percent === 800 && sel[1].max_change_percent === 500, JSON.stringify(sel));

  const selAll = selectGoldenDogs(profs, { minGain: 400, excludeCategories: [] });
  check('圈金狗：minGain=400 且不剔任何分类 → 6 只有涨幅票', selAll.length === 6, `got ${selAll.length}`);
  check('圈金狗：null 涨幅恒被滤', !selAll.some((s) => s.address === '0x0'), 'null 涨幅不应入选');

  // 分类缺失不能判定不是流水盘/高市值流水盘/拉高出货 → 不列入金狗（须先补 profile）
  const missingCat = [
    { address: '0xm', category: null, max_change_percent: 900, peak_mcap_usd: 20000 },
    { address: '0xq', category: 'quality', max_change_percent: 600, peak_mcap_usd: 9000 },
  ];
  const selMc = selectGoldenDogs(missingCat);
  check('圈金狗：分类缺失（profile 未补全）不列入金狗', selMc.length === 1 && selMc[0].address === '0xq', JSON.stringify(selMc.map((x) => x.address)));

  // 快出内盘：token_create 块 → graduation 块跨度 <4 块才排除；4~100 块算金狗（用户修正）
  check('快出内盘阈值：<4 块', FAST_GRADUATION_BELOW_BLOCKS === 4);
  check('快出内盘：0/3 块 → 排除', isFastGraduation({ createBlock: 1000, graduationBlock: 1000 }) === true
    && isFastGraduation({ createBlock: 1000, graduationBlock: 1003 }) === true);
  check('快出内盘：4/49/51/100 块 → 不排除（算金狗）', isFastGraduation({ createBlock: 1000, graduationBlock: 1004 }) === false
    && isFastGraduation({ createBlock: 1000, graduationBlock: 1049 }) === false
    && isFastGraduation({ createBlock: 1000, graduationBlock: 1051 }) === false
    && isFastGraduation({ createBlock: 1000, graduationBlock: 1100 }) === false);
  check('快出内盘：无毕业事件/缺块号/负跨度 → 不排除（fail-open）', isFastGraduation({ createBlock: 1000, graduationBlock: null }) === false
    && isFastGraduation({ createBlock: null, graduationBlock: 1050 }) === false
    && isFastGraduation({}) === false && isFastGraduation({ createBlock: 1050, graduationBlock: 1000 }) === false);

  // ── age 区间并集 ──
  const u1 = computeLegsAgeUnion([{ condition: 'age >= 0.25 AND age <= 20' }]);
  check('age 并集：单腿 AND 提取 [0.25, 20]', u1 && u1.minAgeMinutes === 0.25 && u1.maxAgeMinutes === 20, JSON.stringify(u1));

  const u2 = computeLegsAgeUnion([
    { condition: 'tokenAgeSec >= 15' },     // 下界 0.25
    { condition: 'tokenAgeSec <= 1200' },   // 仅上界 20（下界无界）
  ]);
  check('age 并集：tokenAgeSec 秒口径 /60 归一；无下界臂 → 并集下界 -Infinity、上界 Infinity',
    u2 && u2.minAgeMinutes === -Infinity && u2.maxAgeMinutes === Infinity, JSON.stringify(u2));

  const u3 = computeLegsAgeUnion([{ condition: 'age >= 0.25 OR holders IS NULL' }]);
  check('age 并集：OR 无约束臂 → null（不 prefilter）', u3 === null, JSON.stringify(u3));

  const u4 = computeLegsAgeUnion([]);
  check('age 并集：空腿 → null', u4 === null, JSON.stringify(u4));

  const u5 = computeLegsAgeUnion([{ condition: 'age >= 0.25' }]);
  check('age 并集：单下界 → maxAgeMinutes=Infinity', u5 && u5.maxAgeMinutes === Infinity && u5.minAgeMinutes === 0.25, JSON.stringify(u5));

  // ── normalizeSignal + classifyMissBySignals ──
  const mkSig = (over) => normalizeSignal({
    executed: false,
    metadata: {
      signalGate: { legId: 'P19', triggerNo: 1 },
      pointType: { type: 'steady_trend_climb', label: 'x', version: 'PT138' },
      gateLayer: {
        pass: false,
        primary: { gate: 'factor', code: 'factor_gate_tiny_buy_crowd' },
        pointType: { type: 'steady_trend_climb' },
      },
      factorCheck: {
        pass: false,
        gates: [
          { id: 'a', group: 'fp', label: '臂A', value: 'x', hit: true, activated: true, blocked: true, code: 'factor_gate_tiny_buy_crowd' },
          { id: 'b', group: 'af', label: 'AF', value: 'act=low', hit: true, activated: false, blocked: false },
        ],
      },
      ...over,
    },
  });

  const blockedSig = mkSig();
  check('normalizeSignal：统一门层段提取（pass/primaryCode/blockedCount/pointType）',
    blockedSig.pass === false && blockedSig.primaryCode === 'factor_gate_tiny_buy_crowd'
    && blockedSig.blockedCount === 1 && blockedSig.pointType === 'steady_trend_climb'
    && blockedSig.triggerNo === 1 && blockedSig.legId === 'P19', JSON.stringify(blockedSig));

  const oldChainSig = normalizeSignal({ executed: false, metadata: { signalGate: {} } });
  check('normalizeSignal：旧链（无 gateLayer）pass/primaryCode 为 null', oldChainSig.pass === null && oldChainSig.primaryCode === null && oldChainSig.blockedCount === 0, JSON.stringify(oldChainSig));

  // A 已买入（bought）
  check('分桶 A：bought → 已买入', classifyMissBySignals({ bought: true, signals: [] }).bucket === 'A');
  // A 已买入（executed 信号）
  check('分桶 A：有 executed 信号但 bought=false → 归已买入', classifyMissBySignals({ bought: false, signals: [normalizeSignal({ executed: true, metadata: {} })] }).bucket === 'A');
  // B 被门链拒
  const b = classifyMissBySignals({ bought: false, signals: [blockedSig] });
  check('分桶 B：有信号被门链拒 → primaryCode', b.bucket === 'B' && b.primaryCode === 'factor_gate_tiny_buy_crowd' && b.blockedCount === 1, JSON.stringify(b));
  // C 过门未成交
  const passedSig = normalizeSignal({ executed: false, metadata: { gateLayer: { pass: true, primary: null }, factorCheck: { gates: [] } } });
  check('分桶 C：过门未成交', classifyMissBySignals({ bought: false, signals: [passedSig] }).bucket === 'C');
  // D 零信号
  check('分桶 D：零信号', classifyMissBySignals({ bought: false, signals: [] }).bucket === 'D');

  // ── 零信号子桶 ──
  check('零信号子桶 D1：出生太晚', classifyZeroSignalSubBucket({ bornTooLate: true, minEvaluableAgeMs: 15000, observedAgeMs: 10000 }).sub === 'D1');
  check('零信号子桶 D2：未达可评估年龄', classifyZeroSignalSubBucket({ bornTooLate: false, minEvaluableAgeMs: 15000, observedAgeMs: 10000 }).sub === 'D2');
  check('零信号子桶 D2：无下界（0）→ 不进 D2', classifyZeroSignalSubBucket({ bornTooLate: false, minEvaluableAgeMs: 0, observedAgeMs: 10000 }).sub === 'D3_OR_D4');
  check('零信号子桶 D3_OR_D4：已达年龄', classifyZeroSignalSubBucket({ bornTooLate: false, minEvaluableAgeMs: 15000, observedAgeMs: 30000 }).sub === 'D3_OR_D4');

  // ── legsForReplay / pickEarliestShouldBuy ──
  const { legs, byId } = legsForReplay([
    { priority: 19, condition: 'x', pointType: 'steady_trend_climb', description: '持续上涨' },
    { id: 'ladder_t0', priority: 0, condition: 'y' }, // 无 pointType
  ]);
  check('legsForReplay：缺 id 合成 P<priority>，保留 pointType', legs[0].id === 'P19' && legs[0].pointType === 'steady_trend_climb' && legs[1].id === 'ladder_t0' && legs[1].pointType === null, JSON.stringify(legs));
  check('legsForReplay：byId 索引', byId.get('P19').description === '持续上涨' && byId.get('ladder_t0') != null);

  check('pickEarliestShouldBuy：零命中 → null', pickEarliestShouldBuy([], byId) === null);
  const hits = [
    { legId: 'ladder_t0', priority: 0, tsIso: '2026-12-01T00:00:05.000Z', priceBnb: 1, anchorTickCount: 3 },
    { legId: 'P19', priority: 19, tsIso: '2026-12-01T00:00:08.000Z', priceBnb: 2, anchorTickCount: 5 },
  ];
  const sb = pickEarliestShouldBuy(hits, byId);
  check('pickEarliestShouldBuy：取最早命中 + 类型映射', sb.legId === 'ladder_t0' && sb.pointType === null && sb.tsIso === hits[0].tsIso, JSON.stringify(sb));
  const sb2 = pickEarliestShouldBuy([hits[1]], byId);
  check('pickEarliestShouldBuy：绑定腿映射 pointType label', sb2.pointType === 'steady_trend_climb' && typeof sb2.pointTypeLabel === 'string', JSON.stringify(sb2));

  // ── toCsv ──
  const csv = toCsv([{ a: 'x', b: '含,逗号' }, { a: 'y', b: null }], [{ key: 'a', label: '列A' }, { key: 'b', label: '列B' }]);
  check('toCsv：BOM 前缀', csv.charCodeAt(0) === 0xFEFF, '首字符非 BOM');
  check('toCsv：引号转义 + 空值', csv.includes('"含,逗号"') && csv.includes('y,\n') && !csv.includes('null') && csv.endsWith('\n'), JSON.stringify(csv));

  console.log(`\n全部通过：${passed} 条断言`);
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
