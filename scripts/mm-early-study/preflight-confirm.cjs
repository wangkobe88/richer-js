#!/usr/bin/env node
/**
 * T319 续二 A/B 跑前预检（182 隔离工作树【打过注册表补丁】；只读 DB）：八条实验行的配置是否就是要对拍的那两臂。
 *   base = 主包 v122 钉包 + 实验级停用 mm_early_confirm → 机制不启用
 *   arm  = 对拍包 + mm_early_confirm 激活 → 机制启用
 *   done = 该窗口的基线已在上一批跑完（status=completed）：只核「已完成 + 配置与实验臂成对」，**不重跑**——
 *          重跑已完成的回测行会让它的信号行翻倍（预检的 backtestStopped 正是为此拦的；补跑某窗实验臂时用它配对）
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
    const isDone = role === 'done';   // 已跑完的基线：只核已完成，不重跑
    const checks = {
      role: !!m && m[1] === (isDone ? 'base' : role),
      backtestStopped: e.trading_mode === 'backtest' && (isDone ? e.status === 'completed' : (e.status === 'stopped' || e.status == null)),
      pack: p.name === expectPackName && (role === 'arm' ? p.definition.buyLegs.length === DEF.BASE_BUY + 1 : p.id === DEF.BASE_PACK_ID),
      typeActive: active[DEF.TYPE_ID] === (role === 'arm'),
      mechanism: en.enabled === (role === 'arm'),
      earlyLegBound: role === 'arm' ? p.definition.buyLegs.filter((l) => l.pointType === DEF.TYPE_ID).length === 1 : true,
    };
    if (Object.values(checks).some((v) => !v)) bad++;
    rows.push({ role: isDone ? 'base' : role, win: m ? m[2] : '?', id, cfg, checks });
    console.log(`PREFLIGHT ${role}:${id} name=${eName} pack=${p.name} v${p.version} 机制启用=${en.enabled} 早买类型激活=${active[DEF.TYPE_ID]} 激活来源=${override ? '实验级覆盖' : '注册表缺省'} `
      + (Object.values(checks).every((v) => v) ? 'OK' : 'BAD ' + JSON.stringify(checks)));
  }
  // 同窗口两条实验：config 只差 strategyId / strategyResolved / pointTypes
  const byWin = new Map();
  for (const x of rows) { if (!byWin.has(x.win)) byWin.set(x.win, {}); byWin.get(x.win)[x.role] = x; }
  for (const [win, g] of byWin) {
    if (!g.base || !g.arm) { console.log(`PREFLIGHT 窗口 ${win}：缺 base 或 arm 一侧`); bad++; continue; }
    // config.name / strategyId / strategyResolved / pointTypes 之外须逐字相同（对拍只差包 + 类型激活）
    const strip = (c) => { const o = JSON.parse(JSON.stringify(c)); for (const k of ['name', 'strategyId', 'strategyResolved', 'pointTypes']) delete o[k]; return o; };
    // 类型激活按**有效激活表**比（base=实验级显式表停用早买类型；arm=无 pointTypes 段=注册表缺省含早买类型）
    const tb = R.effectivePointTypeActive(R.resolvePointTypeOverride(g.base.cfg.pointTypes));
    const ta = R.effectivePointTypeActive(R.resolvePointTypeOverride(g.arm.cfg.pointTypes));
    const only = Object.keys(ta).filter((k) => ta[k] !== tb[k]);
    const okCfg = same(strip(g.arm.cfg), strip(g.base.cfg));
    const okDiff = JSON.stringify(only) === JSON.stringify([DEF.TYPE_ID]) && tb[DEF.TYPE_ID] === false && ta[DEF.TYPE_ID] === true;
    if (!okCfg || !okDiff) bad++;
    console.log(`PREFLIGHT 窗口 ${win}：其余 config 逐字相同=${okCfg} ｜ 类型激活只差 ${JSON.stringify(only)}（须恰为 [${DEF.TYPE_ID}]）=${okDiff}`);
  }
  console.log(bad ? `PREFLIGHT_FAIL ${bad}` : `PREFLIGHT_OK n=${rows.length}`);
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('PREFLIGHT_ERR ' + (e.stack || e)); process.exit(1); });
