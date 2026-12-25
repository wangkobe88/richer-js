#!/usr/bin/env node
// 核对实验行的点位类型激活表（182 对拍工作树内跑，只读单行）：有效激活集是否恰等于期望清单。
// 用法：node scripts/tmp-noconv-exptypes.cjs <实验id> <期望激活的类型,逗号分隔>
// 背景（T313 续十三 续二，2026-12-10）：存量实验大多带显式 config.pointTypes.active（全注册表布尔表），
// 注册表缺省对它们不生效（T242：实验级覆盖优先）——对拍「只差实验级开关」时必须核对产物配置，
// 否则会出现「注册表关了、实验里还开着」的假零效应。有效表走引擎同款入口
// resolvePointTypeOverride → effectivePointTypeActive（未列出的类型沿用注册表缺省）。
const path = require('path');
if (require.main === module) {
  const { runToolDispatch } = require('./lib/richer-tool-dispatch.cjs');
  const _dispatch = runToolDispatch({
    name: 'tmp-noconv-exptypes',
    wt: path.join(__dirname, '..'),
    argv: process.argv.slice(2),
    rustArgs: (args) => ['exp-types', ...args],
  });
  if (_dispatch.handled) process.exit(_dispatch.exitCode);
}

require('dotenv').config({ path: path.join(__dirname, '..', 'config/.env') });
const { dbManager } = require(path.join(__dirname, '..', 'src/services/dbManager.js'));
const R = require(path.join(__dirname, '..', 'src/market-analysis/point-type-router.js'));
(async () => {
    const [EXP, CSV] = process.argv.slice(2);
    if (!EXP || !CSV) { console.error('用法：tmp-noconv-exptypes.cjs <实验id> <期望激活的类型,逗号分隔>'); process.exit(2); }
    const want = CSV.split(',').map((s) => s.trim()).filter(Boolean).sort();
    if (new Set(want).size !== want.length) { console.error('期望清单有重复'); process.exit(2); }
    const db = dbManager.getClient();
    const e = await db.from('experiments').select('id,experiment_name,config').eq('id', EXP).limit(1);
    if (e.error || !e.data.length) { console.error('EXP_MISSING ' + (e.error && e.error.message)); process.exit(4); }
    const x = e.data[0];
    const cfg = x.config || {};
    const override = R.resolvePointTypeOverride(cfg.pointTypes);
    const eff = R.effectivePointTypeActive(override);
    const got = Object.keys(eff).filter((k) => eff[k] === true).sort();
    const same = JSON.stringify(got) === JSON.stringify(want);
    console.log('EXP_POINTTYPES id=' + x.id + ' name=' + x.experiment_name + ' source=' + (override ? 'override' : 'registry') + ' PT=' + R.POINT_TYPE_VERSION);
    console.log('EXP_POINTTYPES active=' + got.join(',') + (same ? ' ✓' : ' ｜期望=' + want.join(',')));
    process.exit(same ? 0 : 8);
})().catch((err) => { console.error('EXC ' + err.message); process.exit(1); });
