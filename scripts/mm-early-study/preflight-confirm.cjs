#!/usr/bin/env node
/**
 * T319 续二 A/B 跑前预检（182 隔离工作树【打过注册表补丁】；只读 DB）：八条实验行的配置是否就是要对拍的那两臂。
 *   base = 主包 v122 钉包 + 实验级停用 mm_early_confirm → 机制不启用
 *   arm  = 对拍包 + mm_early_confirm 激活 → 机制启用
 * 同窗口 base/arm 两条实验的 config 除 strategyId / strategyResolved / pointTypes 外须逐字相同（单变量：只差包 + 类型激活）。
 * 用法：node scripts/mm-early-study/preflight-confirm.cjs base:<id> arm:<id> …   （实验名须为 t319x2-{base|arm}-<窗口>）
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../config/.env') });
const ROOT = path.join(__dirname, '..', '..');
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const DEF = require('./ab-definition-confirm.cjs');
const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const EP = require(path.join(ROOT, 'src/trading-engine/core/entry-premise.js'));
const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys) : (v && typeof v === 'object')
  ? Object.keys(v).sort().reduce((o, k) => { o[k] = sortKeys(v[k]); return o; }, {}) : v;
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));

(async () => {
  const db = await dbManager.getClient();
  const packs = new Map();
  const pack = async (id) => {
    if (!packs.has(id)) {
      const r = await db.from('strategy_library').select('id,name,version,definition').eq('id', id).single();
      if (r.error || !r.data) throw new Error(`策略包读取失败 ${id}: ${r.error && r.error.message}`);
      packs.set(id, r.data);
    }
    return packs.get(id);
  };
  const rows = [];
  let bad = 0;
  for (const spec of process.argv.slice(2)) {
    const role = spec.slice(0, spec.indexOf(':')); const id = spec.slice(spec.indexOf(':') + 1);
    const r = await db.from('experiments').select('id,experiment_name,trading_mode,status,config').eq('id', id).single();
    if (r.error || !r.data) throw new Error(`实验读取失败 ${id}: ${r.error && r.error.message}`);
    const e = r.data; const cfg = e.config || {};
    const eName = e.experiment_name || '';   // 列名 experiment_name（experiments 表无 name 列）
    const m = /^t319x2-(base|arm)-([a-z0-9]+)$/.exec(eName);
    const p = await pack(cfg.strategyId);
    const override = R.resolvePointTypeOverride(cfg.pointTypes);
    const active = R.effectivePointTypeActive(override);
    const en = EP.resolveEnginePremise(R.POINT_TYPES, active, p.definition.buyLegs);
    const expectPackName = role === 'arm' ? DEF.PACK_NAME : 't316bt-main-v122-pt163';
    const checks = {
      role: !!m && m[1] === role,
      backtestStopped: e.trading_mode === 'backtest' && (e.status === 'stopped' || e.status == null),
      pack: p.name === expectPackName && (role === 'arm' ? p.definition.buyLegs.length === DEF.BASE_BUY + 1 : p.id === DEF.BASE_PACK_ID),
      typeActive: active[DEF.TYPE_ID] === (role === 'arm'),
      mechanism: en.enabled === (role === 'arm'),
      earlyLegBound: role === 'arm' ? p.definition.buyLegs.filter((l) => l.pointType === DEF.TYPE_ID).length === 1 : true,
    };
    if (Object.values(checks).some((v) => !v)) bad++;
    rows.push({ role, win: m ? m[2] : '?', id, cfg, checks });
    console.log(`PREFLIGHT ${role}:${id} name=${eName} pack=${p.name} v${p.version} 机制启用=${en.enabled} 早买类型激活=${active[DEF.TYPE_ID]} 激活来源=${override ? '实验级覆盖' : '注册表缺省'} `
      + (Object.values(checks).every((v) => v) ? 'OK' : 'BAD ' + JSON.stringify(checks)));
  }
  // 同窗口两条实验：config 只差 strategyId / strategyResolved / pointTypes
  const byWin = new Map();
  for (const x of rows) { if (!byWin.has(x.win)) byWin.set(x.win, {}); byWin.get(x.win)[x.role] = x; }
  for (const [win, g] of byWin) {
    if (!g.base || !g.arm) { console.log(`PREFLIGHT 窗口 ${win}：缺 base 或 arm 一侧`); bad++; continue; }
    const strip = (c) => { const o = JSON.parse(JSON.stringify(c)); delete o.strategyId; delete o.strategyResolved; delete o.pointTypes; return o; };
    const only = g.arm.cfg.pointTypes && g.base.cfg.pointTypes
      ? Object.keys({ ...g.arm.cfg.pointTypes.active, ...g.base.cfg.pointTypes.active }).filter((k) => g.arm.cfg.pointTypes.active[k] !== g.base.cfg.pointTypes.active[k])
      : ['(一侧无 pointTypes 段)'];
    const okCfg = same(strip(g.arm.cfg), strip(g.base.cfg));
    const okDiff = JSON.stringify(only) === JSON.stringify([DEF.TYPE_ID]) && g.base.cfg.pointTypes.active[DEF.TYPE_ID] === false
      && (g.arm.cfg.pointTypes === undefined || g.arm.cfg.pointTypes === null || g.arm.cfg.pointTypes.active[DEF.TYPE_ID] === true);
    if (!okCfg || !okDiff) bad++;
    console.log(`PREFLIGHT 窗口 ${win}：其余 config 逐字相同=${okCfg} ｜ 类型激活只差 ${JSON.stringify(only)}（须恰为 [${DEF.TYPE_ID}]）=${okDiff}`);
  }
  console.log(bad ? `PREFLIGHT_FAIL ${bad}` : `PREFLIGHT_OK n=${rows.length}`);
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('PREFLIGHT_ERR ' + (e.stack || e)); process.exit(1); });
