#!/usr/bin/env node
// T343 从买入后最高点回撤分市值四档止损卖臂——主包 trading-standard-v1 库内最新版整包克隆，
// 卖腿数组末位追加四条腿，其余买腿 / 卖腿 / modules 原样；建完回读断言；同名已存在且定义不同 → version+1 更新。
//   2026-12-16 用户看 w48-1 `4b8c5310` 信号页 金羊 0x1730fbd05e79ce40b5aea11567fc8bbb3c7a7777：
//   10:14:27 买 4 卡 @5.44e-6、10:14:34 峰 +15.75%、10:14:39 回撤 -15.1%（F 被 mid_cap 强下跌趋势门拦）、
//   10:14:47 同秒砸到回撤 -33.9%、10:14:53 下跌止损B 才 -35.2% 全清 →「实在卖的太晚了，按道理应该是在 10:14:47 这个时间点就得卖」
//   「增加几个卖腿，从最高点下跌 15%/25%/35%/45% 触发」。
// 用户 2026-12-16 裁定（初版 → 修改版）：
//   ① 四条腿都是全清（cards:'all'）；现时 marketCap 动态分档：
//      初版 v1：>=13.4 → 15% / 8.1~13.4 → 25% / 6~8.1 → 35% / <6 或 NULL → 45%
//      **v2（用户 12-16 二改「档位再松一点吧」）**：>=40 → 15% / 27~40 → 25% / 13.4~27 → 35% / <13.4 或 NULL → 45%
//   ② 不设浮盈门槛（买入后最高价没涨、从买价回撤达线即触发）
//   ③ 最高点口径=买入后最高价 drawdownFromHighestSinceLastBuy（含买入时价格）
//   ④ 全部持仓生效（不限于做市系）
//   ⑤ 确认窗 2500ms · ≥3 tick · 上限 60s（bypassDebounce=false）
//   ⑥ 被卖出过滤门拦下后按腿冷却 60s（担忧触发频繁；持续下跌还有其它同类腿触发）
//   ⑦ 经过信号过滤（普通卖腿，走 factorSellFilter 统一过滤门层，不做硬出口）
// 用法：cd <工作树> && RJ_ROOT=<工作树> node scripts/tmp-t343-dd-ab-pack.cjs     幂等：同名同定义 → SKIP；输出 PACK_RESULT=<json>
'use strict';
const path = require('path');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config/.env') });
const { StrategyLibraryService } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const PACK_NAME = 't343-dd-ab-pack';
const DD_KEY = 'drawdownFromHighestSinceLastBuy';
const COMMON = {
    action: 'sell',
    priority: 1,
    cards: 'all',
    maxExecutions: null,
    cooldownSec: 60,
    bypassDebounce: false,
    sellDebounce: { debounceMs: 2500, minTicks: 3, maxWaitMs: 60000 },
};
const HEAD = 'T343 从买入后最高点回撤分市值四档止损（2026-12-16 用户看 w48-1 `4b8c5310` 金羊 0x1730fbd0…7777 信号页后提案「增加几个卖腿，从最高点下跌 15%/25%/35%/45% 触发」「实在卖的太晚了，按道理应该是在 10:14:47 这个时间点就得卖」；二改「档位再松一点吧，marketCap >= 13.4 也是 -35，再高一档对应 -25，再高一档才是 -15」）：';
const LEGS = [
    {
        ...COMMON,
        id: 'drawdownStop15',
        name: '回撤止损-极高市值(>=40)回撤15%全清',
        condition: `marketCap >= 40 AND ${DD_KEY} <= -15`,
        description: HEAD + '极高市值档（marketCap >= 40 BNB，mega 线）自买入以来最高价回撤 >=15% 全清（`drawdownFromHighestSinceLastBuy`：买入后最高价含买入时价格与挂单期冲高，任意接受价轨 outlier/chainLate 不推进）。不设浮盈门槛；全部持仓类型生效；现时 marketCap 动态分档（>=40 → 15% / 27~40 → 25% / 13.4~27 → 35% / <13.4 或 NULL → 45%，四档互斥完备）。确认窗 2500ms·≥3tick·上限 60s；被卖出过滤门拦下后按腿冷却 60s；priority 1 追加卖腿数组末位（位置 id sell_17_1，既有 17 腿位置 id 零漂移）；走 factorSellFilter 统一过滤门层（在场门按卖出点位类型 policy）。案源：10:14:27 买 4 卡 @5.44e-6、10:14:34 峰 6.30e-6（+15.75%）、10:14:39 回撤 -15.1%（下跌止损F 被 mid_cap 强下跌趋势门拦）、10:14:47 同秒回撤 -25.6%~-33.9%、10:14:53 下跌止损B 才 -35.2% 全清。',
    },
    {
        ...COMMON,
        id: 'drawdownStop25',
        name: '回撤止损-超高市值(27~40)回撤25%全清',
        condition: `marketCap >= 27 AND marketCap < 40 AND ${DD_KEY} <= -25`,
        description: HEAD + '超高市值档（27 <= marketCap < 40 BNB，ultra 线）自买入以来最高价回撤 >=25% 全清；不设浮盈门槛、全部持仓类型、现时 marketCap 分档。其余同极高市值档（确认窗 2500ms·≥3tick·上限 60s、冷却 60s、priority 1 追加数组末位、走 factorSellFilter 统一过滤门层；位置 id sell_18_1）。',
    },
    {
        ...COMMON,
        id: 'drawdownStop35',
        name: '回撤止损-高市值(13.4~27)回撤35%全清',
        condition: `marketCap >= 13.4 AND marketCap < 27 AND ${DD_KEY} <= -35`,
        description: HEAD + '高市值档（13.4 <= marketCap < 27 BNB，high 线）自买入以来最高价回撤 >=35% 全清；不设浮盈门槛、全部持仓类型、现时 marketCap 分档。其余同极高市值档（确认窗 2500ms·≥3tick·上限 60s、冷却 60s、priority 1 追加数组末位、走 factorSellFilter 统一过滤门层；位置 id sell_19_1）。',
    },
    {
        ...COMMON,
        id: 'drawdownStop45',
        name: '回撤止损-中低地板市值(<13.4)回撤45%全清',
        condition: `(marketCap < 13.4 OR marketCap IS NULL) AND ${DD_KEY} <= -45`,
        description: HEAD + '中·低·地板市值档（marketCap < 13.4 BNB 或不可得）自买入以来最高价回撤 >=45% 全清；不设浮盈门槛、全部持仓类型、现时 marketCap 分档。其余同极高市值档（确认窗 2500ms·≥3tick·上限 60s、冷却 60s、priority 1 追加数组末位、走 factorSellFilter 统一过滤门层；位置 id sell_20_1）。四档市值互斥完备、阈值逐档走高（15/25/35/45）。',
    },
];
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
    const def = JSON.parse(JSON.stringify(src.definition));
    for (const l of LEGS) {
        if (def.sellLegs.some((x) => x.id === l.id)) throw new Error('主包已有 ' + l.id);
        def.sellLegs.push(JSON.parse(JSON.stringify(l)));
    }
    const expected = JSON.parse(JSON.stringify(src.definition));
    const check = (d2) => d2.sellLegs.length === expected.sellLegs.length + LEGS.length
        && sameDef(d2.sellLegs.slice(0, -LEGS.length), expected.sellLegs)
        && LEGS.every((l, i) => norm(d2.sellLegs[d2.sellLegs.length - LEGS.length + i]) === norm(l));
    const restOk = (d2) => sameDef(d2.buyLegs, expected.buyLegs) && sameDef(d2.modules, expected.modules);
    const DESC = `T343 从买入后最高点回撤分市值四档止损（drawdownStop15/25/35/45 追加末位；>=40:-15 / 27~40:-25 / 13.4~27:-35 / <13.4:-45；二改松档版）（基底=主包 ${src.name} v${src.version}；对拍包）`;
    const cur = await db.from('strategy_library').select('id,name,version,definition').eq('name', PACK_NAME).limit(1);
    if (cur.error) throw new Error(cur.error.message);
    if (cur.data.length) {
        const c = cur.data[0];
        const ok = check(c.definition) && restOk(c.definition);
        if (ok) {
            console.log('PACK_RESULT=' + JSON.stringify({ action: 'SKIP', packId: c.id, name: PACK_NAME, version: c.version, baseVersion: src.version }));
            process.exit(0);
        }
        const row = await svc.update(c.id, { name: PACK_NAME, description: DESC, definition: def, expectedVersion: c.version });
        const back = await db.from('strategy_library').select('id,name,version,definition').eq('id', c.id).limit(1);
        if (back.error) throw new Error(back.error.message);
        const d2 = back.data[0];
        if (!check(d2.definition) || !restOk(d2.definition)) throw new Error('回读：更新后对拍包与「主包 + 四回撤腿」不一致');
        console.log('PACK_RESULT=' + JSON.stringify({ action: 'UPDATE', packId: c.id, name: PACK_NAME, fromVersion: c.version, version: row ? row.version : d2.version, baseVersion: src.version, sellLegs: d2.definition.sellLegs.length, legIds: LEGS.map((l) => l.id), conditions: LEGS.map((l) => l.condition) }));
        process.exit(0);
    }
    const row = await svc.create({ name: PACK_NAME, description: DESC, definition: def });
    const back = await db.from('strategy_library').select('id,name,version,definition').eq('id', row.id).limit(1);
    if (back.error) throw new Error(back.error.message);
    const d2 = back.data[0];
    if (!check(d2.definition) || !restOk(d2.definition)) throw new Error('回读：对拍包与「主包 + 四回撤腿」不一致');
    console.log('PACK_RESULT=' + JSON.stringify({ action: 'CREATE', packId: row.id, name: PACK_NAME, version: row.version, baseVersion: src.version, basePackId: src.id, buyLegs: d2.definition.buyLegs.length, sellLegs: d2.definition.sellLegs.length, legIds: LEGS.map((l) => l.id), conditions: LEGS.map((l) => l.condition) }));
    process.exit(0);
})().catch((e) => { console.error('PACK_FATAL ' + (e.stack || e.message)); process.exit(1); });
