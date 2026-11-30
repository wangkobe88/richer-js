#!/usr/bin/env node
/**
 * T270 对拍包构建（一次性 tmp 脚本；2026-11-30 用户看实验 4fba02a1 票 0xb96de1cf…7777：「下跌止损……在 debounce 的时候，
 * 价格已经开始回升了。给下跌止损带上一些限制吧，至少不要卖在『买入』点位/价格超短期上涨上」）。
 *
 * 案源：最低点那笔 tick 下跌止损F 首次成立进确认窗（低市值 1000ms·1tick·上限 3s）→ 静默 5 秒**零证据** → 一笔 0.296B 买入
 * 拉起 +10% 时到上限强制 fire，重评用的是上一笔 tick 的陈旧快照 → 按 +9.19% 全卖（信号正好落在那笔买入上）。
 * 门层过滤臂（第六门 blockIfUptrend / blockIfBuyTick，代码侧）在强制 fire 时刻看到的仍是陈旧快照，拦不住它——
 * 零证据盲卖是**触发层确认窗的上限**（策略包 sellDebounce.maxWaitMs）：低 / 地板市值的 A/B（byType）与全类型的 F 现行 3 秒。
 *
 * 本脚本只管这一半：对拍包 `t270-ab-main-noblind` = 库里主包 trading-standard-v1 **当前版**只改三条下跌止损腿的确认窗上限
 *   3000 → 60000 ms（与同包其余确认窗腿 / 中等及以上市值的 A/B 同值）——零证据不盲卖，等下一笔 tick 作为证据再重评；
 *   断流（再无 tick）交给断流止损腿（55s，优先级 0 立即卖）。冻结时间 / 证据数 / 其余卖腿 / 买腿 / modules 逐键相同（断言）。
 * 用法：node scripts/tmp-t270-ab-packs.cjs            本地 dry-run：以当前部署脚本 PACK_DEFINITION 为底预览
 *       node scripts/tmp-t270-ab-packs.cjs --commit   182：以库内主包当前版为底，写库（同名 definition 相同=SKIP，不同=版本 +1）
 * ※ 主包 v82（2026-11-30 用户看完八臂对拍后裁定采用「零证据不盲卖」）起已含本改动：此后以库内主包为底再跑，会因
 *   「确认窗不是现行 1000ms·1tick·上限 3000ms」拒绝建包（预期行为——主包已是 60s）；对拍包 v1（id 2cdc625f）留档，
 *   buildNoBlindPack 另作部署前置校验用（新主包定义 ≡ v81 + 本改动）。
 */
'use strict';
const path = require('path');

const PACK_NAME = 't270-ab-main-noblind';
/** 三条下跌止损腿（T265 卖出体系：A 15s·15% / B 任意腿龄·25% / F 5s·15%）的确认窗上限改法 */
const OLD_MAX_WAIT = 3000;
const NEW_MAX_WAIT = 60000;
/** 腿 id → 取 / 改上限的定位（byType 条目=低 / 地板市值；F 无 byType=基础三键） */
const TARGETS = [
    { leg: 'downtrendStopA', byType: ['low_cap', 'normal'] },
    { leg: 'downtrendStopB', byType: ['low_cap', 'normal'] },
    { leg: 'downtrendStopF', byType: null },
];

const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : (v && typeof v === 'object')
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
const clone = (o) => JSON.parse(JSON.stringify(o));

/** 定位一条腿里现行上限为 3000 的确认窗条目（byType 指定类型 / 基础三键）——形状不对返回 null（调用方 throw） */
function windowOf(leg, typeName) {
    const sd = leg && leg.sellDebounce;
    if (!sd || typeof sd !== 'object') return null;
    if (typeName) return sd.byType && sd.byType[typeName] ? sd.byType[typeName] : null;
    return sd;
}

/** 主包定义 → 对拍包定义（只改三条下跌止损腿的确认窗上限；形状不对直接 throw——宁可不建也不建出错包） */
function buildNoBlindPack(mainDef) {
    if (!mainDef || !Array.isArray(mainDef.sellLegs)) throw new Error('主包定义缺 sellLegs');
    const def = clone(mainDef);
    const changes = [];
    for (const t of TARGETS) {
        const leg = def.sellLegs.find((l) => l.id === t.leg);
        if (!leg) throw new Error(`主包内无 ${t.leg} 腿——本脚本按 T265 卖出体系的下跌止损腿写，拒绝建包`);
        if (!/fallLegSec/.test(String(leg.condition))) throw new Error(`${t.leg} 条件不含 fallLegSec（不是下跌止损腿）：${leg.condition}——拒绝建包`);
        const wins = t.byType ? t.byType.map((tn) => ({ tn, w: windowOf(leg, tn) })) : [{ tn: null, w: windowOf(leg, null) }];
        for (const { tn, w } of wins) {
            if (!w) throw new Error(`${t.leg} 的确认窗条目缺失（${tn || '基础三键'}）——拒绝建包`);
            if (w.maxWaitMs !== OLD_MAX_WAIT || w.debounceMs !== 1000 || w.minTicks !== 1) {
                throw new Error(`${t.leg}${tn ? '.' + tn : ''} 确认窗不是现行 1000ms·1tick·上限 ${OLD_MAX_WAIT}ms，实际 ${JSON.stringify(w)}——拒绝建包`);
            }
            w.maxWaitMs = NEW_MAX_WAIT;
            changes.push(`${t.leg}${tn ? '.' + tn : ''}`);
        }
    }
    // 断言：除这几处 maxWaitMs 外逐键相同
    const a = clone(mainDef); const b = clone(def);
    const strip = (d) => { for (const t of TARGETS) { const l = d.sellLegs.find((x) => x.id === t.leg); if (t.byType) for (const tn of t.byType) delete l.sellDebounce.byType[tn].maxWaitMs; else delete l.sellDebounce.maxWaitMs; } };
    strip(a); strip(b);
    if (!same(a, b)) throw new Error('断言失败：对拍包与主包不止差三条下跌止损腿的确认窗上限');
    return { def, changes };
}

async function main() {
    const argv = process.argv.slice(2);
    const commit = argv.includes('--commit');
    const { validatePack } = require('../src/web/services/StrategyLibraryService');
    let mainDef; let mainVersion = '(部署脚本)';
    let svc = null;
    if (commit) {
        const { StrategyLibraryService } = require('../src/web/services/StrategyLibraryService');
        svc = new StrategyLibraryService({ info() {}, warn() {}, error() {} });
        const items = await svc.list();
        const main = items.find((it) => it.name === 'trading-standard-v1');
        if (!main) throw new Error('库内无主包 trading-standard-v1');
        mainDef = main.definition; mainVersion = `库 v${main.version}`;
    } else {
        mainDef = require('./deploy-trading-strategy.cjs').PACK_DEFINITION;
    }
    let built;
    try { built = buildNoBlindPack(mainDef); } catch (e) {
        // 底包已含本改动（主包 v82 起）或形状不符：干净退出，不抛堆栈
        console.error(`拒绝建包：${e.message}`);
        process.exit(1);
    }
    const { def, changes } = built;
    const v = validatePack(def);
    console.log(`底=主包 ${mainVersion}（买 ${mainDef.buyLegs.length} / 卖 ${mainDef.sellLegs.length} 腿）→ ${PACK_NAME}`);
    console.log(`  下跌止损腿确认窗上限 ${OLD_MAX_WAIT} → ${NEW_MAX_WAIT} ms（${changes.length} 处）：${changes.join(' / ')}`);
    console.log(`  validatePack=${v.valid ? 'ok' : 'FAIL ' + v.errors.join('; ')}｜其余逐键相同`);
    if (!v.valid) process.exit(1);
    if (!commit) { console.log('\n[dry] 未写库（--commit 在 182 执行；以库内主包当前版为底）'); return; }
    const cur = (await svc.list()).find((it) => it.name === PACK_NAME);
    const desc = `T270 对拍包（2026-11-30）：主包 ${mainVersion} 只改下跌止损 A/B/F 的确认窗上限 3000 → ${NEW_MAX_WAIT} ms（低 / 地板市值 byType 与全类型 F）——零证据不盲卖，等下一笔 tick 重评；用户「下跌止损……在 debounce 的时候，价格已经开始回升了……至少不要卖在『买入』点位/价格超短期上涨上」（票 0xb96de1cf…7777）`;
    if (!cur) {
        const row = await svc.create({ name: PACK_NAME, description: desc, definition: def });
        console.log(`✅ 已创建 ${PACK_NAME} v${row.version}（id=${row.id}）`);
    } else if (same(cur.definition, def)) {
        console.log(`SKIP ${PACK_NAME} v${cur.version} definition 无变化（id=${cur.id}）`);
    } else {
        const row = await svc.update(cur.id, { name: PACK_NAME, description: desc, definition: def, expectedVersion: cur.version });
        console.log(`✅ 已更新 ${PACK_NAME} v${cur.version} → v${row.version}（id=${row.id}）`);
    }
}

if (require.main === module) {
    main().then(() => process.exit(0)).catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
}
module.exports = { buildNoBlindPack, windowOf, TARGETS, OLD_MAX_WAIT, NEW_MAX_WAIT, PACK_NAME };
