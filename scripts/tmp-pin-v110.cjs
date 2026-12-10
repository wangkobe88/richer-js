#!/usr/bin/env node
// 把「现行虚拟实验 da5547de 正在跑的主包版本」钉成一个独立的策略库条目（不碰主包条目）。
//   da5547de 启动于提交 989ba53a（= 它启动时的 origin/main），横幅「trading-standard-v1 v110」——库内 v110 definition
//   与该提交的部署脚本产物逐字相同（当时核对过）；库里只存最新版（现已被 v111 / v112 覆盖），所以从 git 取定义另存一条。
//   用法（在一个已 checkout 到 989ba53a 的工作树里跑，旧代码算 STALL_LEG_CONDITION）：RJ_ROOT=<工作树> node scripts/tmp-pin-v110.cjs
//   幂等：同名条目已在库且 definition 相同 → 复用并打印 id；不同 → 报错不写。
'use strict';
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const COMMIT = '989ba53a';
const NAME = 'baseline-incumbent-v110-pt141';
const DESC = '基线专用·钉住版：现行虚拟实验 da5547de-16e9-4053-9a81-3a169c7999c5 正在跑的主包版本 v110（= 提交 989ba53a 的 scripts/deploy-trading-strategy.cjs 产物；主包条目 2026-12-10 已升 v111 / v112，库里不存历史版）。配合 989ba53a 的代码（注册表 PT141 / FP72 / SPT3）与 da5547de 的实验配置 = 现行在跑策略的忠实复现，供「新三窗」两窗基线回测对照用。';
(async () => {
    const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: R }).toString().trim();
    if (!head.startsWith(COMMIT.slice(0, 7))) throw new Error(`须在 ${COMMIT} 的工作树里跑（现 HEAD=${head}）`);
    const src = execFileSync('git', ['show', `${COMMIT}:scripts/deploy-trading-strategy.cjs`], { cwd: R, maxBuffer: 1 << 26 }).toString();
    const tmp = path.join(R, 'scripts', '.tmp-deploy-989ba53a.cjs');
    fs.writeFileSync(tmp, src);
    let PACK;
    try { PACK = require(tmp).PACK_DEFINITION; } finally { fs.unlinkSync(tmp); }
    const p20 = PACK.buyLegs.find((l) => l.priority === 20);
    const g = (id) => PACK.sellLegs.find((l) => l.id === id).condition;
    const ok = PACK.buyLegs.length === 24 && PACK.sellLegs.length === 18
        && p20 && p20.pointType === 'market_maker_rhythm_pit' && p20.condition.includes('bundleBlockDensityPct >= 55') && p20.condition.includes('firstBlockBuyShare < 0.25')
        && !PACK.buyLegs.some((l) => l.pointType === 'market_maker_regular_pit')
        && g('mmShapeBreak') === "boughtByPointType == 'market_maker_rhythm_pit' AND blockGapLe1Pct64 < 75 AND profitPercent <= -20"
        && g('hardStopLoss') === "profitPercent <= -30 AND (boughtByPointType != 'market_maker_rhythm_pit' OR boughtByPointType IS NULL)"
        && JSON.stringify(PACK.modules) === JSON.stringify({ factorCheck: 'v1', cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2', pointType: 'v1' });
    if (!ok) throw new Error('取到的定义不像 v110：' + JSON.stringify({ buy: PACK.buyLegs.length, sell: PACK.sellLegs.length, p20: p20 && p20.condition.slice(0, 80), modules: PACK.modules }));
    const { StrategyLibraryService } = require(path.join(R, 'src/web/services/StrategyLibraryService.js'));
    const svc = new StrategyLibraryService();
    const norm = (v) => JSON.stringify((function sk(x) { if (Array.isArray(x)) return x.map(sk); if (x && typeof x === 'object') { const o = {}; for (const k of Object.keys(x).sort()) o[k] = sk(x[k]); return o; } return x; })(v));
    const list = await svc.list();
    const cur = list.find((x) => x.name === NAME);
    if (cur) {
        const full = await svc.getById(cur.id);
        if (norm(full.definition) !== norm(PACK)) throw new Error(`库里已有同名条目 ${cur.id} 但 definition 与 ${COMMIT} 的产物不同——不写`);
        console.log(`PINNED_PACK_REUSE id=${cur.id} name=${NAME} v${full.version}（definition 与 ${COMMIT} 产物逐字相同）`);
        return;
    }
    const row = await svc.create({ name: NAME, description: DESC, definition: PACK });
    const full = await svc.getById(row.id);
    if (norm(full.definition) !== norm(PACK)) throw new Error('回读 definition ≠ 写入');
    console.log(`PINNED_PACK id=${row.id} name=${NAME} v${row.version}｜买 ${full.definition.buyLegs.length} 腿 / 卖 ${full.definition.sellLegs.length} 腿｜P20=旧做市判据｜来源提交 ${COMMIT}`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
