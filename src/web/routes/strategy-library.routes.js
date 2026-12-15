/**
 * 策略库 API 路由（策略库二期 / T202，2026-11-20）
 *
 * 九端点：GET list / GET module-versions / GET point-types / GET sell-point-types / GET :id / POST / PUT :id（乐观并发
 * 409）/ DELETE :id / GET :id/usage。
 *
 * 条目 = 完整交易策略包（definition jsonb：buyLegs/sellLegs + stallClose +
 * burstCooldown + modules 版本键）；实验创建页经本路由选包，实验 config 只存
 * strategyId。
 *
 * ⚠️ 表 RLS service_role-only——全部走 dbManager.getClient()（service key）。
 * ⚠️ GET /module-versions 必须注册在 GET /:id 之前（express 按注册序匹配，
 *    否则 'module-versions' 会被当作 :id 吞掉；/point-types、/sell-point-types 同理）。
 */

const express = require('express');
const router = express.Router();

const { StrategyLibraryService } = require('../services/StrategyLibraryService');
const { listModuleVersions } = require('../../market-analysis/module-registry');

const service = new StrategyLibraryService();

/** 统一错误响应：err.status（400/404/409）优先，否则 500 */
function fail(res, error, fallbackStatus = 500) {
    const status = error.status || fallbackStatus;
    res.status(status).json({ success: false, error: error.message });
}

/**
 * GET /api/strategy-library
 * 策略包列表（含买/卖腿数与被引用数）
 */
router.get('/', async (req, res) => {
    try {
        const items = await service.list();
        res.json({ success: true, data: items });
    } catch (error) {
        fail(res, error);
    }
});

/**
 * GET /api/strategy-library/module-versions
 * 检测模块版本键清单（代码注册表单一真相源——库页 modules 下拉用；
 * 页面硬编码会漂移，一律从这里取）
 */
router.get('/module-versions', async (req, res) => {
    try {
        res.json({ success: true, data: listModuleVersions() });
    } catch (error) {
        fail(res, error);
    }
});

/**
 * GET /api/strategy-library/point-types
 * 点位类型注册表（代码注册表 point-type-router 单一真相源——创建页「点位类型激活」
 * 开关用；页面硬编码会漂移）：{ version, types: [{id, label, active}] }
 * active=注册表缺省；实验级覆盖=config.pointTypes.active（T242）
 * ?include=condition（2026-11-27，信号页 ⓪类型通路卡「判据表达式+逐子句因子 chips」用）：
 * 逐类型附 condition 判据原文（null=兜底）。缺省不带——创建页开关只需要 {id,label,active}
 * （形状锁：_test_point_types_picker C2）
 */
router.get('/point-types', async (req, res) => {
    try {
        const { POINT_TYPE_VERSION, POINT_TYPES } = require('../../market-analysis/point-type-router');
        const withCondition = String((req.query && req.query.include) || '').split(',').includes('condition');
        res.json({
            success: true,
            data: {
                version: POINT_TYPE_VERSION,
                types: POINT_TYPES.map((t) => (withCondition
                    ? { id: t.id, label: t.label, active: t.active === true, condition: t.condition ?? null }
                    : { id: t.id, label: t.label, active: t.active === true })),
            },
        });
    } catch (error) {
        fail(res, error);
    }
});

/**
 * GET /api/strategy-library/sell-point-types
 * 卖出点位类型注册表（代码注册表 sell-point-type-router 单一真相源；SPT2=按市值五档 / SPT6=加极高市值档≥40，
 * 2026-11-29 用户裁定「由基于『自己盈利多少』改为不同的市值区间……因子表达式使用 BNB 市值，
 * 但是备注中补充一下美元市值」）——信号页卖信号⓪类型卡 / 🛡 卖出过滤门卡的数据源
 * （页面硬编码会漂移）：
 *   { version, types: [{id, label, active, policy, note, condition?}], gates, lines, labels }
 * policy=该类型的门激活集（未列出的门=激活）；note=美元备注（判据本身是 BNB 市值）；
 * condition 仅 ?include=condition 时附（判据原文=注册表市值线）；gates=卖出过滤门注册表
 * （门 id → 名称 + policy 维度键）；lines=市值线（BNB：megaCapBnb 40 / ultraCapBnb 27 / highCapBnb 13.4 / midCapBnb 8.1 / lowCapBnb 6）；labels=门行豁免/未激活原因码文案。
 * ⚠ 字面路由须注册在 GET /:id 之前（否则被当作 :id 吞掉）。
 */
router.get('/sell-point-types', async (req, res) => {
    try {
        const {
            SELL_POINT_TYPE_VERSION, SELL_POINT_TYPES, SELL_CAP_LINES, SELL_CAP_USD_PER_BNB, sellPointTypeConditionText,
        } = require('../../market-analysis/sell-point-type-router');
        const {
            SELL_GATE_CHAIN, SELL_GATES, SELL_GATE_EXEMPT_LABELS, SELL_GATE_OFFBY_LABELS,
        } = require('../../trading-engine/core/sell-gate-layer');
        const withCondition = String((req.query && req.query.include) || '').split(',').includes('condition');
        res.json({
            success: true,
            data: {
                version: SELL_POINT_TYPE_VERSION,
                types: SELL_POINT_TYPES.map((t) => ({
                    id: t.id,
                    label: t.label,
                    active: t.active === true,
                    policy: { ...t.policy },
                    note: t.note,
                    ...(withCondition ? { condition: sellPointTypeConditionText(t) } : {}),
                })),
                gates: SELL_GATE_CHAIN.map((id) => ({ id, label: SELL_GATES[id].label, policyKey: SELL_GATES[id].policyKey, kind: SELL_GATES[id].kind || 'filter' })),
                lines: { ...SELL_CAP_LINES, usdPerBnb: SELL_CAP_USD_PER_BNB },
                labels: { exempt: { ...SELL_GATE_EXEMPT_LABELS }, offBy: { ...SELL_GATE_OFFBY_LABELS } },
            },
        });
    } catch (error) {
        fail(res, error);
    }
});

/**
 * GET /api/strategy-library/:id
 * 单策略包
 */
router.get('/:id', async (req, res) => {
    try {
        const item = await service.getById(req.params.id);
        res.json({ success: true, data: item });
    } catch (error) {
        fail(res, error, 404);
    }
});

/**
 * POST /api/strategy-library
 * 新建策略包 { name, description, definition }
 */
router.post('/', async (req, res) => {
    try {
        const { name, description = '', definition } = req.body || {};
        if (!name || typeof name !== 'string' || name.trim() === '') {
            return res.status(400).json({ success: false, error: 'name 必填' });
        }
        if (definition === undefined) {
            return res.status(400).json({ success: false, error: 'definition 必填（策略包：buyLegs/sellLegs/burstCooldown/modules——断流卖出=T233 腿化卖腿）' });
        }
        const item = await service.create({ name, description, definition });
        res.status(201).json({ success: true, data: item });
    } catch (error) {
        fail(res, error);
    }
});

/**
 * PUT /api/strategy-library/:id
 * 更新策略包 { name, description, definition, expectedVersion }
 * 「启动时取最新」语义：改动在引用实验下次启动生效
 */
router.put('/:id', async (req, res) => {
    try {
        const { name, description = '', definition, expectedVersion } = req.body || {};
        if (!name || typeof name !== 'string' || name.trim() === '') {
            return res.status(400).json({ success: false, error: 'name 必填' });
        }
        if (!Number.isInteger(expectedVersion)) {
            return res.status(400).json({ success: false, error: 'expectedVersion 必填（乐观并发）' });
        }
        if (definition === undefined) {
            return res.status(400).json({ success: false, error: 'definition 必填（策略包：buyLegs/sellLegs/burstCooldown/modules——断流卖出=T233 腿化卖腿）' });
        }
        const item = await service.update(req.params.id, { name, description, definition, expectedVersion });
        res.json({ success: true, data: item });
    } catch (error) {
        fail(res, error);
    }
});

/**
 * DELETE /api/strategy-library/:id
 * 删除策略包（只影响下次启动的实验；响应带删除前被引用数）
 */
router.delete('/:id', async (req, res) => {
    try {
        const result = await service.remove(req.params.id);
        res.json({ success: true, data: result });
    } catch (error) {
        fail(res, error);
    }
});

/**
 * GET /api/strategy-library/:id/usage
 * 被引用明细（引用该策略包的实验 id 列表）
 */
router.get('/:id/usage', async (req, res) => {
    try {
        const result = await service.getUsage(req.params.id);
        res.json({ success: true, data: result });
    } catch (error) {
        fail(res, error);
    }
});

module.exports = router;
