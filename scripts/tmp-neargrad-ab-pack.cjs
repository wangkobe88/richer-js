#!/usr/bin/env node
// P-20261223-0157-near-grad-rebase A/B 临时策略包构建脚本（182 跑；不部署/不修改主包 trading-standard-v1 v184）：
//   - 基底 = 主包 trading-standard-v1 v184 definition（DB 实际 21 买 / 40 卖；canonical sha256 断言；
//     注意代码 PACK_DEFINITION 含 T467 S1 未部署 P41 为 22 买，DB v184 仍是 T466 部署的 21 买）
//   - 买腿数组末位追加 P42（priority 42 / pointType near_graduation_mm / buyPhase first / cards 4 /
//     maxExecutions null / signalGate 同 P31〔maxTriggers 3 / triggerCooldownSec 30 / bpPassLevels
//     [good,neutral] / fpRetry 0 / recheckCondition null〕；condition 与注册表 near_graduation_mm 逐字同文）
//   - 卖腿数组总数不变（40），其中 30 条通用卖腿 + 4 条弱庄检测腿 condition 末尾追加排除子句
//     `AND (boughtByPointType IS NULL OR boughtByPointType != 'near_graduation_mm')`
//     （对既有类型与 boughtByPointType=NULL 手工买恒真=逐位等价；对 near_graduation_mm 恒假=纯持有）
//   - 6 条正向 boughtByPointType/前提腿（mmShapeBreak / mmBreakdownExit / mmStrongShapeLostExit /
//     mmInnerTradesExit / dipBounceExit / premiseFailExit）保持原样（对 near_graduation_mm 恒假）
//   - 不新增任何卖腿（无 nearGradDeepStop）；不改 sell-gate-layer.js；不改主包 v184/deploy 脚本
// 用法：cd <工作树> && RJ_ROOT=<工作树> node scripts/tmp-neargrad-ab-pack.cjs     幂等：同名同定义 → SKIP；输出 PACK_RESULT=<json>
'use strict';
const path = require('path');
const crypto = require('crypto');

const PACK_NAME = 'trading-standard-v1-neargrad-v2-ab';
const BASE_PACK_NAME = 'trading-standard-v1';
const BASE_VERSION_EXPECTED = 184;
const BASE_BUY_LEGS_EXPECTED = 21;
const BASE_SELL_LEGS_EXPECTED = 40;
// 主包 trading-standard-v1 v184 definition canonical（键排序）sha256——A/B 期间前后硬断言不变
const BASE_DEFINITION_SHA256 = 'f4c8b86683cb4f2049a62b78b9a108ea2e96f7804015f53f39a06c5ffce6cb43'; // DB v184（21 买/40 卖，T466 部署；无 T467 未部署 P41）

const EXCLUSION_CLAUSE = "(boughtByPointType IS NULL OR boughtByPointType != 'near_graduation_mm')";
const GENERIC_EXCLUDED_30 = Object.freeze([
    'stallStop',
    'profitLockExitMega', 'profitLockExitUltra', 'profitLockExitHigh', 'profitLockExitMid', 'profitLockExitLow',
    'downtrendStopAMm', 'downtrendStopAUltra', 'downtrendStopAHigh', 'downtrendStopAMid', 'downtrendStopALow', 'downtrendStopAFloor',
    'downtrendStopBMm', 'downtrendStopBUltra', 'downtrendStopBHigh', 'downtrendStopBMid', 'downtrendStopBLow', 'downtrendStopBFloor',
    'downtrendStopFMm', 'downtrendStopFUltra', 'downtrendStopFHigh', 'downtrendStopFMid', 'downtrendStopFLow',
    'hardStopLoss', 'graduationTakeProfit1', 'spikeUpTrim', 'profitTakeProfit100',
    'highProfitNoBackingExit', 'entrySmallSellBundleExit', 'bundlePumpExit',
]);
const WEAK_ZHUANG_EXCLUDED_4 = Object.freeze([
    'weakZhuangTime60', 'weakZhuangTime180', 'weakZhuangTime300', 'weakZhuangProfit50',
]);
const STRUCTURALLY_FALSE_6 = Object.freeze([
    'mmShapeBreak', 'mmBreakdownExit', 'mmStrongShapeLostExit', 'mmInnerTradesExit', 'dipBounceExit', 'premiseFailExit',
]);
const EXCLUDED_34 = Object.freeze([...GENERIC_EXCLUDED_30, ...WEAK_ZHUANG_EXCLUDED_4]);

/** 排除子句追加：整体加括号包住原 condition（stallStop 为顶层 OR，必须整体括起再 AND） */
function appendExclusion(condition) {
    return '(' + condition + ') AND ' + EXCLUSION_CLAUSE;
}

function sortKeys(v) {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === 'object') {
        const out = {};
        for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
        return out;
    }
    return v;
}
function sha256Canonical(obj) {
    return crypto.createHash('sha256').update(JSON.stringify(sortKeys(obj))).digest('hex');
}

function buildP42Leg() {
    const { NEAR_GRADUATION_MM_CONDITION } = require('../src/market-analysis/point-type-router');
    return {
        action: 'buy',
        priority: 42,
        pointType: 'near_graduation_mm',
        condition: NEAR_GRADUATION_MM_CONDITION,
        maxExecutions: null,
        buyPhase: 'first',
        signalGate: {
            maxTriggers: 3,
            recheckCondition: null,
            fpRetry: 0,
            bpPassLevels: ['good', 'neutral'],
            triggerCooldownSec: 30,
        },
        description: '内盘后期做市币-临近毕业（P-20261223-0157-near-grad-mm A/B 临时包 P42；priority 42 / buyPhase first / cards 4 / maxExecutions null / signalGate 同 P31；condition 与注册表 near_graduation_mm 逐字同文：flap BNB 盘 ∧ graduationProgress∈[0.7,0.95) ∧ actTotalBnb30s>=2 ∧ devSelfBuySupplyPct>=5；policy 全豁+塞单门；active:false 试验期；纯持有=临时包 34 条主包卖腿追加 boughtByPointType 排除子句，无 nearGradDeepStop）',
        cards: 4,
    };
}

/**
 * 纯函数：从主包 v184 definition 构造临时 A/B 包 definition。
 * 断言 base 形状（买 21 / 卖 40、卖腿 id 集合恰为 30 通用 + 4 弱庄 + 6 正向、无 P42）。
 */
function buildTempPackDefinition(baseDefinition) {
    if (!baseDefinition || !Array.isArray(baseDefinition.buyLegs) || !Array.isArray(baseDefinition.sellLegs)) {
        throw new Error('基底 definition 缺 buyLegs/sellLegs');
    }
    if (baseDefinition.buyLegs.length !== BASE_BUY_LEGS_EXPECTED || baseDefinition.sellLegs.length !== BASE_SELL_LEGS_EXPECTED) {
        throw new Error(`基底形状不是 v184 的 ${BASE_BUY_LEGS_EXPECTED} 买 / ${BASE_SELL_LEGS_EXPECTED} 卖（实际 ${baseDefinition.buyLegs.length} / ${baseDefinition.sellLegs.length}）`);
    }
    if (baseDefinition.buyLegs.some((l) => l.priority === 42 || l.pointType === 'near_graduation_mm')) {
        throw new Error('基底已含 P42/near_graduation_mm——主包 v184 不应含本类型');
    }
    const sellIds = baseDefinition.sellLegs.map((l) => l.id);
    if (new Set(sellIds).size !== sellIds.length) throw new Error('基底卖腿 id 重复');
    const expectedSell = new Set([...GENERIC_EXCLUDED_30, ...WEAK_ZHUANG_EXCLUDED_4, ...STRUCTURALLY_FALSE_6]);
    if (expectedSell.size !== 40) throw new Error('内部分类清单不是 40 条（30+4+6）');
    for (const id of sellIds) {
        if (!expectedSell.has(id)) throw new Error(`基底卖腿清单与 40 条处置清单不符：多出 ${id}`);
    }
    for (const id of expectedSell) {
        if (!sellIds.includes(id)) throw new Error(`基底卖腿清单与 40 条处置清单不符：缺 ${id}`);
    }
    const excluded = new Set(EXCLUDED_34);
    const def = JSON.parse(JSON.stringify(baseDefinition));
    // 买腿：末位追加 P42
    def.buyLegs.push(buildP42Leg());
    // 卖腿：34 条追加排除子句；6 条不变
    for (const leg of def.sellLegs) {
        if (excluded.has(leg.id)) leg.condition = appendExclusion(leg.condition);
    }
    return def;
}

async function main() {
    const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
    require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config/.env') });
    const { StrategyLibraryService, validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
    const svc = new StrategyLibraryService();
    const db = svc._client();
    // 1. 读主包 v184 + 形状/哈希硬断言
    const base = await db.from('strategy_library').select('id,name,version,definition').eq('name', BASE_PACK_NAME).limit(1);
    if (base.error) throw new Error(base.error.message);
    const src = base.data[0];
    if (!src) throw new Error('主包 trading-standard-v1 不存在');
    if (src.version !== BASE_VERSION_EXPECTED) throw new Error(`主包版本不是 v${BASE_VERSION_EXPECTED}（实际 v${src.version}）`);
    const baseHash = sha256Canonical(src.definition);
    if (baseHash !== BASE_DEFINITION_SHA256) {
        throw new Error(`主包 v184 definition 哈希不符（期望 ${BASE_DEFINITION_SHA256}，实际 ${baseHash}）——主包可能已变更，拒建临时包`);
    }
    const def = buildTempPackDefinition(src.definition);
    const check = validatePack(def);
    if (!check.valid) throw new Error('临时包 validatePack 失败：' + check.errors.join('；'));
    const defHash = sha256Canonical(def);
    const DESC = `P-20261223-0157-near-grad-mm（near_graduation_mm v2 A/B 临时包；base=trading-standard-v1 v184 hash=${BASE_DEFINITION_SHA256}；追加 P42 买腿 + 34 条主包卖腿追加 boughtByPointType 排除子句〔30 通用 + 4 弱庄检测〕；6 条正向腿不变；40 卖腿总数不变；无 nearGradDeepStop；主包 v184 不部署/不修改）`;
    // 2. 同名幂等 / 冲突
    const cur = await db.from('strategy_library').select('id,name,version,definition').eq('name', PACK_NAME).limit(1);
    if (cur.error) throw new Error(cur.error.message);
    const assertTempDef = (d2) => {
        if (sha256Canonical(d2) !== defHash) throw new Error('回读：临时包 definition 与期望不一致');
        if (d2.buyLegs.length !== 22 || d2.sellLegs.length !== 40) throw new Error(`回读：腿数不符（${d2.buyLegs.length} 买 / ${d2.sellLegs.length} 卖）`);
        const p42 = d2.buyLegs[d2.buyLegs.length - 1];
        if (p42.priority !== 42 || p42.pointType !== 'near_graduation_mm') throw new Error('回读：末位买腿不是 P42');
        const nearCond = buildP42Leg().condition;
        if (p42.condition !== nearCond) throw new Error('回读：P42 condition 与注册表不同文');
        const baseSellById = new Map(src.definition.sellLegs.map((l) => [l.id, l]));
        for (const leg of d2.sellLegs) {
            const old = baseSellById.get(leg.id);
            if (!old) throw new Error('回读：出现未知卖腿 ' + leg.id);
            if (EXCLUDED_34.includes(leg.id)) {
                if (leg.condition !== appendExclusion(old.condition)) throw new Error('回读：排除子句不符 ' + leg.id);
            } else if (leg.condition !== old.condition) {
                throw new Error('回读：正向腿不应改动 ' + leg.id);
            }
            const { condition: _a, ...restNew } = leg;
            const { condition: _b, ...restOld } = old;
            if (JSON.stringify(sortKeys(restNew)) !== JSON.stringify(sortKeys(restOld))) {
                throw new Error('回读：卖腿除 condition 外字段被改动 ' + leg.id);
            }
        }
        const { buyLegs: _b1, sellLegs: _s1, ...restRest } = d2;
        const { buyLegs: _b2, sellLegs: _s2, ...restOrig } = src.definition;
        if (JSON.stringify(sortKeys(restRest)) !== JSON.stringify(sortKeys(restOrig))) throw new Error('回读：burstCooldown/modules 被改动');
    };
    const readBackMain = async () => {
        const r = await db.from('strategy_library').select('id,name,version,definition').eq('id', src.id).limit(1);
        if (r.error) throw new Error(r.error.message);
        const m = r.data[0];
        if (m.version !== BASE_VERSION_EXPECTED) throw new Error(`创建后主包版本变为 v${m.version}（应保持 v${BASE_VERSION_EXPECTED}）`);
        if (sha256Canonical(m.definition) !== BASE_DEFINITION_SHA256) throw new Error('创建后主包 definition 哈希变化——主包须保持 v184 不动');
    };
    if (cur.data.length) {
        const c = cur.data[0];
        if (sha256Canonical(c.definition) !== defHash) {
            throw new Error(`临时包 ${PACK_NAME} 已存在但 definition 不同（v${c.version}）——人工核对后再处理，不自动覆盖`);
        }
        assertTempDef(c.definition);
        await readBackMain();
        console.log('PACK_RESULT=' + JSON.stringify({
            action: 'SKIP', packId: c.id, name: PACK_NAME, version: c.version, baseVersion: src.version,
            basePackId: src.id, baseHash, definitionHash: defHash, buyLegs: c.definition.buyLegs.length,
            sellLegs: c.definition.sellLegs.length, excludedSellLegs: EXCLUDED_34.length,
        }));
        process.exit(0);
    }
    const row = await svc.create({ name: PACK_NAME, description: DESC, definition: def });
    const back = await db.from('strategy_library').select('id,name,version,definition').eq('id', row.id).limit(1);
    if (back.error) throw new Error(back.error.message);
    const d2 = back.data[0];
    assertTempDef(d2.definition);
    await readBackMain();
    console.log('PACK_RESULT=' + JSON.stringify({
        action: 'CREATE', packId: row.id, name: PACK_NAME, version: row.version, baseVersion: src.version,
        basePackId: src.id, baseHash, definitionHash: defHash, buyLegs: d2.definition.buyLegs.length,
        sellLegs: d2.definition.sellLegs.length, excludedSellLegs: EXCLUDED_34.length,
        p42Condition: d2.definition.buyLegs[d2.definition.buyLegs.length - 1].condition,
        mainPackHash: BASE_DEFINITION_SHA256,
    }));
    process.exit(0);
}

if (require.main === module) {
    main().catch((e) => { console.error('PACK_FATAL ' + (e.stack || e.message)); process.exit(1); });
}

module.exports = {
    PACK_NAME,
    BASE_PACK_NAME,
    BASE_VERSION_EXPECTED,
    BASE_BUY_LEGS_EXPECTED,
    BASE_SELL_LEGS_EXPECTED,
    BASE_DEFINITION_SHA256,
    EXCLUSION_CLAUSE,
    GENERIC_EXCLUDED_30,
    WEAK_ZHUANG_EXCLUDED_4,
    STRUCTURALLY_FALSE_6,
    EXCLUDED_34,
    appendExclusion,
    buildP42Leg,
    buildTempPackDefinition,
    sha256Canonical,
};
