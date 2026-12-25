#!/usr/bin/env node
// T360 高点回撤锁利卖腿对拍包——主包 trading-standard-v1 库内 v136 整包克隆，卖腿数组末位追加
// profitLockExit（高点回撤锁利-即刻全清），其余买腿/卖腿/modules 原样；建完回读断言。
//   2026-12-17 用户看 w0 普通做市币 ONE 0x79659c9b…7777（+179.7% 峰值回吐到 −2.3% 卖出）后裁定：
//   「增加锁定利润的机制……范围只做市即可……用市值更加合适，高市值允许的下跌小一些……全卖」。
// 用法：cd <工作树> && RJ_ROOT=<工作树> node scripts/tmp-t360-arm-pack.cjs     幂等：同名同定义 → SKIP；输出 PACK_RESULT=<json>
'use strict';
const path = require('path');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config/.env') });
const { StrategyLibraryService } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { PROFIT_LOCK_SELL_LEG } = require(path.join(ROOT, 'src/market-analysis/profit-lock-exit.js'));
const PACK_NAME = 't360-profitlock-arm';
const BASE_VERSION_EXPECTED = 136;
const sameDef = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const norm = (v) => JSON.stringify((function sk(x) {
    if (Array.isArray(x)) return x.map(sk);
    if (x && typeof x === 'object') { const o = {}; for (const k of Object.keys(x).sort()) o[k] = sk(x[k]); return o; }
    return x;
})(v));
(async () => {
    const svc = new StrategyLibraryService();
    const db = svc._client();
    const base = await db.from('strategy_library').select('id,name,version,definition').eq('name', 'trading-standard-v1').limit(1);
    if (base.error) throw new Error(base.error.message);
    const src = base.data[0];
    if (!src) throw new Error('主包 trading-standard-v1 不存在');
    if (src.version !== BASE_VERSION_EXPECTED) {
        throw new Error(`主包版本不是 v${BASE_VERSION_EXPECTED}（实际 v${src.version}）——对拍基底须与四窗基线 t357c-arm-w48-* 同包；请先核对主包演进`);
    }
    if (src.definition.sellLegs.length !== 18 || src.definition.buyLegs.length !== 24) {
        throw new Error(`主包形状不是 v136 的 24 买 / 18 卖（实际 ${src.definition.buyLegs.length} / ${src.definition.sellLegs.length}）`);
    }
    if (src.definition.sellLegs.some((l) => l.id === PROFIT_LOCK_SELL_LEG.id)) throw new Error('主包已有 ' + PROFIT_LOCK_SELL_LEG.id);
    const leg = JSON.parse(JSON.stringify(PROFIT_LOCK_SELL_LEG));
    const def = JSON.parse(JSON.stringify(src.definition));
    def.sellLegs.push(leg);
    const expected = JSON.parse(JSON.stringify(src.definition));
    const check = (d2) => d2.sellLegs.length === expected.sellLegs.length + 1
        && sameDef(d2.sellLegs.slice(0, -1), expected.sellLegs)
        && norm(d2.sellLegs[d2.sellLegs.length - 1]) === norm(leg);
    const restOk = (d2) => sameDef(d2.buyLegs, expected.buyLegs) && sameDef(d2.modules, expected.modules);
    const cur = await db.from('strategy_library').select('id,name,version,definition').eq('name', PACK_NAME).limit(1);
    if (cur.error) throw new Error(cur.error.message);
    if (cur.data.length) {
        const c = cur.data[0];
        const ok = check(c.definition) && restOk(c.definition);
        console.log('PACK_RESULT=' + JSON.stringify({ action: ok ? 'SKIP' : 'NAME_CONFLICT', packId: c.id, name: PACK_NAME, version: c.version, baseVersion: src.version }));
        process.exit(ok ? 0 : 2);
    }
    const row = await svc.create({
        name: PACK_NAME,
        description: `T360 高点回撤锁利卖腿（profitLockExit 追加末位；只做市三类型；按持仓期峰市值分档自峰回撤线 40:12/27:15/13.4:20/8.1:25/6:30/<6:40；全清立即卖；门层签名豁免 famous/smart/machine）（基底=主包 ${src.name} v${src.version}；对拍包）`,
        definition: def,
    });
    const back = await db.from('strategy_library').select('id,name,version,definition').eq('id', row.id).limit(1);
    if (back.error) throw new Error(back.error.message);
    const d2 = back.data[0];
    if (!check(d2.definition) || !restOk(d2.definition)) throw new Error('回读：对拍包与「主包 v136 + profitLockExit」不一致');
    console.log('PACK_RESULT=' + JSON.stringify({
        action: 'CREATE', packId: row.id, name: PACK_NAME, version: row.version, baseVersion: src.version, basePackId: src.id,
        buyLegs: d2.definition.buyLegs.length, sellLegs: d2.definition.sellLegs.length, legIndex: d2.definition.sellLegs.length - 1,
        legId: leg.id, condition: leg.condition,
    }));
    process.exit(0);
})().catch((e) => { console.error('PACK_FATAL ' + (e.stack || e.message)); process.exit(1); });
