'use strict';
// T290 对拍包派生（182；只动 strategy_library 里一个独立条目 t290-ab-endpass，不碰主包）：
//   定义 = 库里主包 trading-standard-v1 现行版 的定义，仅给持续上涨臂（P19）尾门的 T252 时间集中度门加放行臂——
//   贴着买点的一波流（riseConcentrationEndPct >= 85）不再被起点切门（riseConcentrationPct < 85）拦。
//   ⚠ 注册表两条类型判据（steady_trend_climb / suspected_weak_zhuang）含同款尾门，须由对拍臂工作树的
//     tmp-t290-ab-patch.cjs 同步加放行臂——否则放行的信号归类时判据不满足，落后续类型 / normal 丢弃。
//   缺省 dry-run：打印主包版本 / P19 现行条件 / 改后条件 / 库内主包 vs 工作树部署脚本逐腿差异 / validatePack；--commit 才写库。
const path = require('path');
const ROOT = process.cwd();
require('dotenv').config({ path: path.join(ROOT, 'config/.env') });
const COMMIT = process.argv.includes('--commit');
const NAME = 't290-ab-endpass';
const OLD = 'AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL)';
const NEW = 'AND ((riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) OR riseConcentrationEndPct >= 85)';
const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys) : (v && typeof v === 'object') ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
(async () => {
    const { StrategyLibraryService, validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService'));
    const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
    const svc = new StrategyLibraryService();
    const list = await svc.list();
    const main = list.find((x) => x.name === 'trading-standard-v1');
    if (!main) throw new Error('主包不存在');
    const full = await svc.getById(main.id);
    const def = JSON.parse(JSON.stringify(full.definition));
    const hits = def.buyLegs.filter((l) => String(l.condition || '').includes('riseConcentrationPct'));
    console.log(`主包 trading-standard-v1 v${full.version}（id ${main.id}）| 买腿 ${def.buyLegs.length} / 卖腿 ${def.sellLegs.length} | 含 riseConcentrationPct 的买腿 ${hits.length} 条`);
    if (hits.length !== 1) throw new Error(`含 riseConcentrationPct 的买腿应恰为 1 条（P19），实际 ${hits.length}——派生前提变了，中止`);
    const leg = hits[0];
    if (leg.pointType !== 'steady_trend_climb' || leg.priority !== 19) throw new Error(`命中腿不是 P19 持续上涨臂：pointType=${leg.pointType} priority=${leg.priority}`);
    console.log(`P19（priority ${leg.priority}｜${String(leg.label || leg.name || '').slice(0, 40)}）现行条件共 ${String(leg.condition).length} 字符，尾段:\n  …${String(leg.condition).slice(-150)}`);
    if (String(leg.condition).split(OLD).length !== 2) throw new Error('P19 条件里 T252 尾门不是恰好一处——派生前提变了，中止');
    // 库内主包 vs 工作树部署脚本：逐腿/逐顶层键差异（确认库内主包与工作树代码同代）
    const diffs = [];
    for (const side of ['buyLegs', 'sellLegs']) {
        const a = def[side], b = PACK_DEFINITION[side];
        if (a.length !== b.length) diffs.push(`${side} 腿数 ${a.length} ≠ ${b.length}`);
        for (let i = 0; i < Math.min(a.length, b.length); i++) if (!same(a[i], b[i])) diffs.push(`${side}[${i}] ${a[i].id || ''}: ${Object.keys({ ...a[i], ...b[i] }).filter((k) => !same(a[i][k], b[i][k])).join(',')}`);
    }
    for (const k of new Set([...Object.keys(def), ...Object.keys(PACK_DEFINITION)])) if (k !== 'buyLegs' && k !== 'sellLegs' && !same(def[k], PACK_DEFINITION[k])) diffs.push(`顶层键 ${k}`);
    console.log(`库内主包 vs 工作树部署脚本差异 ${diffs.length} 处:`); for (const d of diffs) console.log('   · ' + d);
    leg.condition = String(leg.condition).replace(OLD, NEW);
    leg.description = String(leg.description || '') + '｜T290 对拍（2026-12-02 用户「之前的算法是不是有可能误伤涨幅靠近尾巴的好票」→「可以，起吧」）：T252 时间集中度尾门加放行臂——riseConcentrationEndPct >= 85（10 秒一波流贴着买点）不受起点切门管；对拍包 ' + NAME + ' = 主包 v' + full.version + ' 仅改本腿条件';
    console.log(`P19 改后条件尾段:\n  …${leg.condition.slice(-200)}`);
    const changed = def.buyLegs.filter((l, i) => !same(l, full.definition.buyLegs[i]));
    console.log(`相对主包改动的买腿 ${changed.length} 条（${changed.map((l) => 'P' + l.priority).join('/')}）| 卖腿改动 ${def.sellLegs.filter((l, i) => !same(l, full.definition.sellLegs[i])).length} 条`);
    if (changed.length !== 1 || changed[0].priority !== 19) throw new Error('改动面不是恰一条 P19——中止');
    const check = validatePack(def);
    console.log('validatePack:', check.valid ? '通过' : '失败 ' + JSON.stringify(check.errors));
    if (!check.valid) process.exit(1);
    if (!COMMIT) { console.log(`[dry] 未写库（--commit 写入条目 ${NAME}）`); process.exit(0); }
    const cur = list.find((x) => x.name === NAME);
    if (!cur) { const row = await svc.create({ name: NAME, description: 'T290 持续上涨臂 T252 尾门放行臂对拍包（主包 v' + full.version + ' 仅改 P19 尾门：OR riseConcentrationEndPct >= 85）', definition: def }); console.log(`✅ 已创建 ${NAME} v${row.version} id=${row.id}`); }
    else { const f2 = await svc.getById(cur.id); if (same(f2.definition, def)) { console.log(`SKIP ${NAME} v${f2.version} 定义无变化 id=${cur.id}`); process.exit(0); } const row = await svc.update(cur.id, { name: NAME, definition: def, expectedVersion: f2.version }); console.log(`✅ 已更新 ${NAME} v${f2.version} → v${row.version} id=${cur.id}`); }
    process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
