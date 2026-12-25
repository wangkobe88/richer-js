#!/usr/bin/env node
// T342 做市币「破位即卖」卖臂对拍包——主包 trading-standard-v1 库内最新版整包克隆，卖腿数组末位追加一条腿，其余买腿 / 卖腿 / modules 原样；建完回读断言。
//   2026-12-16 用户看 w48-1 `4b8c5310` 信号页 TESLA 0x48e4cfd9…7777（早买待确认 18:32:03 买、18:32:11 下跌止损F 被 mid_cap 强下跌趋势门拦、活跃度随后崩塌 21s+52s 无成交、拖到 18:33:28 才被下跌止损A 卖在 −35.7%）
//   「做市币，应该构建一个破位（完全失去做市币性质）即卖的卖臂，至少活跃度下跌太严重，应该卖出」。
// 新增卖腿 mmBreakdownExit（位置 id sell_17_1，priority 1，bypassDebounce 立即全清）：
//   (做市买入类型) AND profitPercent <= -10 AND (actTotalBnb < 1.4 OR (tradesPerSecSinceLaunch < 1.5 AND blockGapLe1Pct16 < 80))
//   活跃度跌破做市币最小入场口径 1.4（mm_early_confirm actTotalBnb>=1.4 / 普通做市币 >=2.5）＝活跃度崩跌；或 速率+每块有交易节奏同时跌破做市币判据（tps<1.5 ∧ gap16<80）＝做市性质失效；且已浮亏 ≥10%。
// 用法：cd <工作树> && RJ_ROOT=<工作树> node scripts/tmp-t342-ab-pack.cjs     幂等：同名同定义 → SKIP；输出 PACK_RESULT=<json>
'use strict';
const path = require('path');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config/.env') });
const { StrategyLibraryService } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { marketMakerBuyTypeCondition } = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
const PACK_NAME = 't342-mm-breakdown-arm';
const COND = `(${marketMakerBuyTypeCondition()}) AND profitPercent <= -10 AND (actTotalBnb < 1.4 OR (tradesPerSecSinceLaunch < 1.5 AND blockGapLe1Pct16 < 80))`;
const LEG = {
    id: 'mmBreakdownExit',
    name: '做市币破位-失活浮亏全清',
    cards: 'all',
    action: 'sell',
    priority: 1,
    condition: COND,
    cooldownSec: 10,
    description: '【T342 做市币破位即卖（对拍臂）】做市币买入的仓位（boughtByPointType ∈ 做市三类型）∧ 浮亏 ≥10% ∧（近 10 秒成交额 actTotalBnb < 1.4〔跌破做市币最小入场活跃度口径〕或 做市速率+每块有交易节奏同时失效〔tradesPerSecSinceLaunch < 1.5 ∧ blockGapLe1Pct16 < 80〕）→ 立即全清。纯活跃度/节奏崩跌在赢家回调期也会出现（静默后 regain），故须叠加浮亏条件；w48 四窗静态 30 回合 29 亏 1 盈，Δ +0.4696 B（须引擎 A/B 验证）。',
    maxExecutions: null,
    bypassDebounce: true,
};
const sameDef = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const norm = (v) => JSON.stringify((function sk(x) { if (Array.isArray(x)) return x.map(sk); if (x && typeof x === 'object') { const o = {}; for (const k of Object.keys(x).sort()) o[k] = sk(x[k]); return o; } return x; })(v));
(async () => {
    const svc = new StrategyLibraryService();
    const db = svc._client();
    const base = await db.from('strategy_library').select('id,name,version,definition').eq('name', 'trading-standard-v1').limit(1);
    if (base.error) throw new Error(base.error.message);
    const src = base.data[0];
    if (src.definition.sellLegs.length !== 17 || src.definition.buyLegs.length !== 23 || src.version !== 133) {
        throw new Error(`主包形状不是 v133 的 23 买 / 17 卖（实际 ${src.definition.buyLegs.length} / ${src.definition.sellLegs.length}，v${src.version}）——主包演进后本工具的断言要重核`);
    }
    if (src.definition.sellLegs.some((l) => l.id === LEG.id)) throw new Error('主包已有 ' + LEG.id);
    const def = JSON.parse(JSON.stringify(src.definition));
    def.sellLegs.push(JSON.parse(JSON.stringify(LEG)));
    const expected = JSON.parse(JSON.stringify(src.definition));
    const check = (d2) => d2.sellLegs.length === expected.sellLegs.length + 1
        && sameDef(d2.sellLegs.slice(0, -1), expected.sellLegs)
        && norm(d2.sellLegs[d2.sellLegs.length - 1]) === norm(LEG);
    const restOk = (d2) => sameDef(d2.buyLegs, expected.buyLegs) && sameDef(d2.modules, expected.modules);
    const cur = await db.from('strategy_library').select('id,name,version,definition').eq('name', PACK_NAME).limit(1);
    if (cur.error) throw new Error(cur.error.message);
    if (cur.data.length) {
        const c = cur.data[0];
        const ok = check(c.definition) && restOk(c.definition);
        console.log('PACK_RESULT=' + JSON.stringify({ action: ok ? 'SKIP' : 'NAME_CONFLICT', packId: c.id, name: PACK_NAME, version: c.version, baseVersion: src.version }));
        process.exit(ok ? 0 : 2);
    }
    const row = await svc.create({ name: PACK_NAME, description: `T342 做市币破位即卖卖臂（mmBreakdownExit 追加末位）（基底=主包 ${src.name} v${src.version}；对拍包）`, definition: def });
    const back = await db.from('strategy_library').select('id,name,version,definition').eq('id', row.id).limit(1);
    if (back.error) throw new Error(back.error.message);
    const d2 = back.data[0];
    if (!check(d2.definition) || !restOk(d2.definition)) throw new Error('回读：对拍包与「主包 + mmBreakdownExit」不一致');
    console.log('PACK_RESULT=' + JSON.stringify({ action: 'CREATE', packId: row.id, name: PACK_NAME, version: row.version, baseVersion: src.version, basePackId: src.id, buyLegs: d2.definition.buyLegs.length, sellLegs: d2.definition.sellLegs.length, legId: LEG.id, condition: COND }));
    process.exit(0);
})().catch((e) => { console.error('PACK_FATAL ' + (e.stack || e.message)); process.exit(1); });
