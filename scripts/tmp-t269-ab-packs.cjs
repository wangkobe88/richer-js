#!/usr/bin/env node
/**
 * T269 对拍包构建（一次性 tmp 脚本；2026-11-30 用户看缺省臂实验 c1f5ccc9 逐票复盘后的两条裁定）。
 *
 * 用户：「…0xe7e80e9c…7777 在 16:49:17 算是一个快速高拉点位，这个点位能不能识别出来，卖一卡」
 *       「…0x6aa17c23…7777 13:03:41 这种快速拉升点位，要卖一张卡」
 * 现行尖刺上涨腿 = `chg5Pct >= 30 AND profitPercent >= 20`（卖 1 卡）。两张票暴露两个缺口：
 *   ① Gigacz 0x6aa1…7777：+82s 尖刺腿触发（chg5 已过 30），被 famous_hold 拦——门侧豁免（类型 policy spikeExempt='active'，代码侧，本脚本不涉及）；
 *   ② 너드 캣 0xe7e8…7777：+147.8s 那波 10 秒 +37 个点，chg5 最高约 +21.6%（5 秒窗口里基价跟着抬高）——没过 30 线。
 * 本脚本只管 ②：把尖刺腿条件加一条「10 秒涨幅」OR 臂——
 *   `(chg5Pct >= 30 AND profitPercent >= 20) OR (chg10Pct >= 20 AND profitPercent >= 50)`
 *   （10 秒涨 ≥20% 且浮盈 ≥50%——「快速高拉」；浮盈门槛比 5 秒臂高，避免刚入场的小波动就卖卡）。
 * 对拍=换包（腿不可内联）：产物包 `t269-ab-main-spk` = 库里主包 trading-standard-v1 **当前版**只改这一条腿的条件
 * （其余买腿 / 卖腿 / modules 逐键相同——断言）。
 * 用法：node scripts/tmp-t269-ab-packs.cjs            本地 dry-run：以当前部署脚本 PACK_DEFINITION 为底预览
 *       node scripts/tmp-t269-ab-packs.cjs --commit   182：以库内主包当前版为底，写库（同名 definition 相同=SKIP，不同=版本 +1）
 */
'use strict';
const path = require('path');

const SPK_ORIGINAL = 'chg5Pct >= 30 AND profitPercent >= 20';
const SPK_EXTENDED = '(chg5Pct >= 30 AND profitPercent >= 20) OR (chg10Pct >= 20 AND profitPercent >= 50)';
const PACK_NAME = 't269-ab-main-spk';

const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : (v && typeof v === 'object')
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
const clone = (o) => JSON.parse(JSON.stringify(o));

/** 主包定义 → 对拍包定义（只改尖刺腿条件；形状不对直接 throw——宁可不建也不建出错包） */
function buildSpkPack(mainDef) {
    if (!mainDef || !Array.isArray(mainDef.sellLegs)) throw new Error('主包定义缺 sellLegs');
    const def = clone(mainDef);
    const idx = def.sellLegs.findIndex((l) => l.id === 'spikeUpTrim');
    if (idx < 0) throw new Error('主包内无 spikeUpTrim 腿——本脚本按尖刺上涨腿写，拒绝建包');
    const leg = def.sellLegs[idx];
    if (leg.condition !== SPK_ORIGINAL) throw new Error(`尖刺腿条件不是现行原文（${SPK_ORIGINAL}），实际：${leg.condition}——拒绝建包`);
    if (leg.cards !== 1) throw new Error(`尖刺腿 cards=${leg.cards}（本脚本按「卖 1 卡」写），拒绝建包`);
    leg.condition = SPK_EXTENDED;
    leg.name = '尖刺上涨-冲高落袋1卡（含10秒快速高拉臂）';
    // 断言：除这一条腿的 condition/name 外，逐键相同
    const a = clone(mainDef); const b = clone(def);
    delete a.sellLegs[idx].condition; delete b.sellLegs[idx].condition; delete a.sellLegs[idx].name; delete b.sellLegs[idx].name;
    if (!same(a, b)) throw new Error('断言失败：对拍包与主包不止差尖刺腿条件');
    return def;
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
    const def = buildSpkPack(mainDef);
    const v = validatePack(def);
    console.log(`底=主包 ${mainVersion}（买 ${mainDef.buyLegs.length} / 卖 ${mainDef.sellLegs.length} 腿）→ ${PACK_NAME}`);
    console.log(`  尖刺上涨腿条件：${SPK_ORIGINAL}`);
    console.log(`            改为：${SPK_EXTENDED}`);
    console.log(`  validatePack=${v.valid ? 'ok' : 'FAIL ' + v.errors.join('; ')}｜其余逐键相同`);
    if (!v.valid) process.exit(1);
    if (!commit) { console.log('\n[dry] 未写库（--commit 在 182 执行；以库内主包当前版为底）'); return; }
    const cur = (await svc.list()).find((it) => it.name === PACK_NAME);
    const desc = `T269 对拍包（2026-11-30）：主包 ${mainVersion} 只改尖刺上涨腿条件——加 10 秒快速高拉 OR 臂（chg10Pct >= 20 AND profitPercent >= 50）；用户「这种快速拉升点位，要卖一张卡」（너드 캣 0xe7e8…7777 16:49:17：10 秒 +37 个点、chg5 最高约 21.6% 没过 30 线）`;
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
module.exports = { buildSpkPack, SPK_ORIGINAL, SPK_EXTENDED, PACK_NAME };
