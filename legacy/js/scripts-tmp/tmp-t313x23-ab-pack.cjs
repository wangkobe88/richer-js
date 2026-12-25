#!/usr/bin/env node
// T313 续二十三：做市币卖出侧对拍包——主包 trading-standard-v1 库内最新版整包克隆，只动下面说的地方，其余买腿 / 卖腿 / modules 原样；建完回读断言。
//   2026-12-11 用户「好，你试试卖出侧的改进吧」。
// 变体（每个是一条独立的策略库条目，对拍实验行用 clone --pack 指向它；对照 = 主包现行版的七条臂基线）：
//   nomm     捆绑拉盘离场腿（bundlePumpExit）加「买入点位类型不是做市币」——普通做市币的「同块钱包成对买入-台阶式拉盘」正是这条腿的触发形状，
//            落地后的新基线里它在做市币仓位上两窗触发 6 + 8 次（台账 T313 续二十三）。
//   none     捆绑拉盘离场腿整条不触发（参照：看这条腿现行总的贡献）。
//   faststop 卖腿数组末位追加「做市币买入后快止损」：买入后 60 秒内浮亏 ≤ −15% 且最新一笔是卖出 → 立即全清
//            （位置 id sell_18_1；逐秒路径的静态模拟三窗皆负——引擎复核用）。
// 用法：cd <工作树> && RJ_ROOT=<工作树> node scripts/tmp-t313x23-ab-pack.cjs <nomm|none|faststop>     幂等：同名同定义 → SKIP；输出 PACK_RESULT=<json>
'use strict';
const path = require('path');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config/.env') });
const { StrategyLibraryService } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { marketMakerBuyTypeCondition, notMarketMakerBuyTypeCondition } = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
const BP_CURRENT = 'entryBundleBuyClusters >= 2 AND entryBundlePairGapSec <= 30 AND anchorTickIsBuy == 0 AND (marketCap < 27 OR marketCap IS NULL)';
const BP_NOMM = `${BP_CURRENT} AND ((${notMarketMakerBuyTypeCondition()}) OR boughtByPointType IS NULL)`;
const BP_NONE = 'entryBundleBuyClusters >= 999999';
const FASTSTOP_COND = `(${marketMakerBuyTypeCondition()}) AND realHoldDuration <= 60 AND profitPercent <= -15 AND anchorTickIsBuy == 0`;
const FASTSTOP_LEG = {
    id: 'mmFastStop', name: '做市币买入后快止损-浮亏全清', action: 'sell', priority: 1,
    condition: FASTSTOP_COND, cards: 'all', maxExecutions: null, cooldownSec: 10, bypassDebounce: true,
    description: '【T313 续二十三 对拍臂·引擎复核用】做市币买入的仓位：买入后 60 秒内浮亏 ≤ −15% ∧ 最新一笔 tick 是卖出 → 立即全清。逐秒路径的静态模拟三窗皆负（做市币买入后先跌 10%~20% 再拉起来的赢家太多），本臂只用来让引擎确认这个结论，不拟落地。',
};
const VARIANTS = {
    nomm: { name: 't313x23-bp-nomm', desc: '捆绑拉盘离场腿：做市币买入的仓位不走这条腿', apply: (def) => { const i = bpIdx(def); if (def.sellLegs[i].condition !== BP_CURRENT) throw new Error('主包捆绑拉盘离场腿 condition 与预期现行文不同：' + def.sellLegs[i].condition); def.sellLegs[i].condition = BP_NOMM; return { i }; } },
    none: { name: 't313x23-bp-none', desc: '捆绑拉盘离场腿：整条不触发（参照）', apply: (def) => { const i = bpIdx(def); if (def.sellLegs[i].condition !== BP_CURRENT) throw new Error('主包捆绑拉盘离场腿 condition 与预期现行文不同：' + def.sellLegs[i].condition); def.sellLegs[i].condition = BP_NONE; return { i }; } },
    faststop: { name: 't313x23-faststop', desc: '卖腿末位追加「做市币买入后快止损」（60 秒内浮亏 ≤ −15% 立即全清）', apply: (def) => { if (def.sellLegs.some((l) => l.id === 'mmFastStop')) throw new Error('主包已有 mmFastStop'); def.sellLegs.push(JSON.parse(JSON.stringify(FASTSTOP_LEG))); return { i: def.sellLegs.length - 1 }; } },
};
const key = String(process.argv[2] || '').trim();
const V = VARIANTS[key];
if (!V) { console.error('用法：node scripts/tmp-t313x23-ab-pack.cjs <' + Object.keys(VARIANTS).join('|') + '>'); process.exit(2); }
const sameDef = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// 库里回读的腿键序由服务归一（id / name / cards / action / priority / condition / …）——新追加的腿要按键无关比较
const norm = (v) => JSON.stringify((function sk(x) { if (Array.isArray(x)) return x.map(sk); if (x && typeof x === 'object') { const o = {}; for (const k of Object.keys(x).sort()) o[k] = sk(x[k]); return o; } return x; })(v));
function bpIdx(def) {
    const hits = def.sellLegs.map((l, i) => (String(l.condition || '').includes('entryBundleBuyClusters') ? i : -1)).filter((i) => i >= 0);
    if (hits.length !== 1) throw new Error('主包卖腿里含 entryBundleBuyClusters 的腿须恰一条（实际 ' + hits.length + '）');
    return hits[0];
}
(async () => {
    const svc = new StrategyLibraryService();
    const db = svc._client();
    const base = await db.from('strategy_library').select('id,name,version,definition').eq('name', 'trading-standard-v1').limit(1);
    if (base.error) throw new Error(base.error.message);
    const src = base.data[0];
    if (src.definition.sellLegs.length !== 18 || src.definition.buyLegs.length !== 25) throw new Error(`主包形状不是 v112 的 25 买 / 18 卖（实际 ${src.definition.buyLegs.length} / ${src.definition.sellLegs.length}，v${src.version}）——主包演进后本工具的断言要重核`);
    const def = JSON.parse(JSON.stringify(src.definition));
    const { i } = V.apply(def);
    const expected = JSON.parse(JSON.stringify(src.definition));
    // 变体一致性：库里已有同名条目时，逐腿比对（改条件的腿 = 目标文；其余腿 / 买腿 / modules 与主包逐字相同）
    const check = (d2) => {
        if (key === 'faststop') {
            return d2.sellLegs.length === expected.sellLegs.length + 1 && sameDef(d2.sellLegs.slice(0, -1), expected.sellLegs) && norm(d2.sellLegs[d2.sellLegs.length - 1]) === norm(FASTSTOP_LEG);
        }
        return d2.sellLegs.length === expected.sellLegs.length && d2.sellLegs.every((l, k) => (k === i ? l.condition === def.sellLegs[i].condition : sameDef(l, expected.sellLegs[k])));
    };
    const restOk = (d2) => sameDef(d2.buyLegs, expected.buyLegs) && sameDef(d2.modules, expected.modules);
    const cur = await db.from('strategy_library').select('id,name,version,definition').eq('name', V.name).limit(1);
    if (cur.error) throw new Error(cur.error.message);
    if (cur.data.length) {
        const c = cur.data[0];
        const ok = check(c.definition) && restOk(c.definition);
        console.log('PACK_RESULT=' + JSON.stringify({ action: ok ? 'SKIP' : 'NAME_CONFLICT', variant: key, packId: c.id, name: V.name, version: c.version, baseVersion: src.version }));
        process.exit(ok ? 0 : 2);
    }
    const row = await svc.create({ name: V.name, description: `${V.desc}（基底=主包 ${src.name} v${src.version}；T313 续二十三 对拍包）`, definition: def });
    const back = await db.from('strategy_library').select('id,name,version,definition').eq('id', row.id).limit(1);
    if (back.error) throw new Error(back.error.message);
    const d2 = back.data[0];
    if (!check(d2.definition) || !restOk(d2.definition)) throw new Error('回读：对拍包与「主包 + 本变体」不一致');
    console.log('PACK_RESULT=' + JSON.stringify({ action: 'CREATE', variant: key, packId: row.id, name: V.name, version: row.version, baseVersion: src.version, basePackId: src.id, buyLegs: d2.definition.buyLegs.length, sellLegs: d2.definition.sellLegs.length, legIndex: i, condition: key === 'faststop' ? FASTSTOP_COND : d2.definition.sellLegs[i].condition }));
    process.exit(0);
})().catch((e) => { console.error('PACK_FATAL ' + (e.stack || e.message)); process.exit(1); });
