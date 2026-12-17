#!/usr/bin/env node
// T360 修订（T360b）对拍包：基底 = 主包 trading-standard-v1 v137 整包快照。
//   - t360b-ctl-v137        ：主包 v137 定义逐字快照（冻结 ctl 基线，防主包后续版本漂移）
//   - t360b-profitlock-arm  ：主包 v137 + 卖腿数组末位追加 profitLockExit（三档：≥40 −15% / 27~40 −20% / 13.4~27 −25%；<13.4 不触发）
// 幂等：同名同定义 → SKIP；输出 PACK_RESULT=<json>
'use strict';
const path = require('path');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config/.env') });
const { StrategyLibraryService } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { PROFIT_LOCK_SELL_LEG } = require(path.join(ROOT, 'src/market-analysis/profit-lock-exit.js'));
const BASE_NAME = 'trading-standard-v1';
const BASE_VERSION_EXPECTED = 137;
const CTL_NAME = 't360b-ctl-v137';
const ARM_NAME = 't360b-profitlock-arm';
const sameDef = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const norm = (v) => JSON.stringify((function sk(x) {
    if (Array.isArray(x)) return x.map(sk);
    if (x && typeof x === 'object') { const o = {}; for (const k of Object.keys(x).sort()) o[k] = sk(x[k]); return o; }
    return x;
})(v));
async function ensurePack(svc, db, name, description, definition, verify) {
    const cur = await db.from('strategy_library').select('id,name,version,definition').eq('name', name).limit(1);
    if (cur.error) throw new Error(cur.error.message);
    if (cur.data.length) {
        const c = cur.data[0];
        const ok = verify(c.definition);
        console.log(`PACK_RESULT=${JSON.stringify({ action: ok ? 'SKIP' : 'NAME_CONFLICT', packId: c.id, name, version: c.version })}`);
        if (!ok) throw new Error(`${name} 同名但定义与本次目标不一致（拒用）`);
        return c.id;
    }
    const row = await svc.create({ name, description, definition });
    const back = await db.from('strategy_library').select('id,name,version,definition').eq('id', row.id).limit(1);
    if (back.error) throw new Error(back.error.message);
    const d2 = back.data[0];
    if (!verify(d2.definition)) throw new Error(`回读 ${name} 定义与目标不一致`);
    console.log(`PACK_RESULT=${JSON.stringify({ action: 'CREATE', packId: row.id, name, version: row.version })}`);
    return row.id;
}
(async () => {
    const svc = new StrategyLibraryService();
    const db = svc._client();
    const base = await db.from('strategy_library').select('id,name,version,definition').eq('name', BASE_NAME).limit(1);
    if (base.error) throw new Error(base.error.message);
    const src = base.data[0];
    if (!src) throw new Error('主包 trading-standard-v1 不存在');
    if (src.version !== BASE_VERSION_EXPECTED) {
        throw new Error(`主包版本不是 v${BASE_VERSION_EXPECTED}（实际 v${src.version}）——对拍基底须为 v137`);
    }
    if (src.definition.sellLegs.length !== 18 || src.definition.buyLegs.length !== 24) {
        throw new Error(`主包形状不是 v137 的 24 买 / 18 卖（实际 ${src.definition.buyLegs.length} / ${src.definition.sellLegs.length}）`);
    }
    if (src.definition.sellLegs.some((l) => l.id === PROFIT_LOCK_SELL_LEG.id)) throw new Error('主包已有 ' + PROFIT_LOCK_SELL_LEG.id);
    const srcDef = JSON.parse(JSON.stringify(src.definition));
    const ctlVerify = (d2) => norm(d2) === norm(srcDef);
    const leg = JSON.parse(JSON.stringify(PROFIT_LOCK_SELL_LEG));
    const armDef = JSON.parse(JSON.stringify(src.definition));
    armDef.sellLegs.push(leg);
    const armVerify = (d2) => d2.sellLegs.length === srcDef.sellLegs.length + 1
        && sameDef(d2.sellLegs.slice(0, -1), srcDef.sellLegs)
        && norm(d2.sellLegs[d2.sellLegs.length - 1]) === norm(leg)
        && sameDef(d2.buyLegs, srcDef.buyLegs) && sameDef(d2.modules, srcDef.modules);
    await ensurePack(svc, db, CTL_NAME,
        `T360 修订对拍 ctl 快照（基底=主包 ${src.name} v${src.version} 逐字副本；冻结基线）`,
        JSON.parse(JSON.stringify(src.definition)), ctlVerify);
    await ensurePack(svc, db, ARM_NAME,
        `T360 修订对拍臂（基底=主包 ${src.name} v${src.version} + profitLockExit 追加末位；三档 ≥40−15/27−20/13.4−25；<13.4 不触发；全清即刻；门层签名豁免 famous/smart/machine）`,
        armDef, armVerify);
    process.exit(0);
})().catch((e) => { console.error('PACK_FATAL ' + (e.stack || e.message)); process.exit(1); });
