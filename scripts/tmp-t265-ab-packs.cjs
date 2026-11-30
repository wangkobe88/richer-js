#!/usr/bin/env node
/**
 * T265 卖出体系重整对拍包构建（一次性 tmp 脚本；2026-11-30 用户「请完成本策略修改，然后进行回测验证，
 * 我预计这个策略在早期还是会有很多问题，我们随后一一修正」）。
 *
 * 对拍=换包（腿不可内联）。主包 trading-standard-v1 本体 = v78（9 腿），不另建包；本脚本只建参照/归因包：
 *   v77  t265-ab-v77-frozen    主包 v77 定义原样冻结（卖腿取 git af5e0054 的 PACK_DEFINITION——部署 v78 后库里
 *                              不再有 v77，库不存历史版）。断言：买腿与 modules 同当前部署脚本逐键相同（对拍只差卖腿）
 *   nspk t265-ab-v78-nospike   v78 去掉尖刺上涨腿（归因：尖刺腿净贡献）
 *   nstb t265-ab-v78-nostopB   v78 去掉下跌止损B（归因：短腿深跌腿净贡献）
 *   ——第二批（集合窗首拍：v78 − v77 = −2.42pt，头部赢家被下跌止损在正常回撤里清仓）——
 *   nodt t265-ab-v78-nodowntrend  v78 去掉下跌止损 A+B（两条下跌止损的合计净贡献）
 *   dtls t265-ab-v78-downtrend-lossonly  下跌止损 A/B 加 profitPercent <= 0（只在亏损时止损=原 T257 腿的亏损语义；候选修正①）
 *   dtgd t265-ab-v78-downtrend-gradexempt  下跌止损 A/B 加 (graduationProgress IS NULL OR graduationProgress < 0.6)（临近毕业的强势票
 *                                      不吃 15%/25% 回撤止损——w1003 首拍变差前 7 票里 6 票在 v77 是毕业离场；候选修正②）
 *
 * 引擎语义说明：T265 引擎改动「被卖出过滤门拦截的卖腿按 cooldownSec 起冷却」是全局的——v77 冻结包里
 * 带 cooldownSec 的 4 条腿（收益100%止盈 80s / -25 减 1 卡 60s / 高点停滞 60s / -15 锁盈 300s）在**新代码**上
 * 被拦后也会进冷却，与 v77 时代的真实行为（被拦后每 tick 重试）不同。因此 v77 臂要跑两条：
 *   · 旧代码（worktree af5e0054）+ 冻结包 = 用户实际经历过的「改前」
 *   · 新代码 + 冻结包 = 隔离引擎改动；两者接近 ⇒ 新代码上 v77↔v78 的差可全部归于卖腿
 *
 * 用法：node scripts/tmp-t265-ab-packs.cjs [--only v77,nspk] [--commit]
 *   缺省 dry-run（本地可跑：打印各包相对当前部署脚本的差异）；--commit 写库（182 跑）——同名条目已存在且
 *   definition 相同=SKIP，不同=按 expectedVersion 更新。
 */
'use strict';

const path = require('path');
const { execFileSync } = require('child_process');
const Module = require('module');
const { PACK_DEFINITION } = require('./deploy-trading-strategy.cjs');

const V77_COMMIT = 'af5e0054'; // T263 落地提交（主包 v77 定义所在）

/** git <commit>:scripts/deploy-trading-strategy.cjs → 以 scripts/ 下的虚拟文件名 _compile（相对 require 可解析） */
function loadPackAt(commit) {
  const repo = path.resolve(__dirname, '..');
  const src = execFileSync('git', ['show', `${commit}:scripts/deploy-trading-strategy.cjs`], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const file = path.join(__dirname, `__t265_frozen_${commit}_deploy.cjs`);
  const m = new Module(file, null);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(src, file);
  return m.exports.PACK_DEFINITION;
}

const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : (v && typeof v === 'object')
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
const clone = (o) => JSON.parse(JSON.stringify(o));

const ARMS = {
  v77: { name: 't265-ab-v77-frozen', build: () => {
    if (!Array.isArray(PACK_DEFINITION.sellLegs) || PACK_DEFINITION.sellLegs.length !== 9) {
      throw new Error(`形状守卫：本脚本按主包 v78（卖 9 腿）写；当前部署脚本卖 ${PACK_DEFINITION.sellLegs && PACK_DEFINITION.sellLegs.length} 腿`);
    }
    const v77 = loadPackAt(V77_COMMIT);
    if (!Array.isArray(v77.sellLegs) || v77.sellLegs.length !== 20) throw new Error(`v77 源形状异常：卖腿 ${v77 && v77.sellLegs && v77.sellLegs.length} 条（期望 20）`);
    if (!same(v77.buyLegs, PACK_DEFINITION.buyLegs)) throw new Error('v77 买腿 ≠ 当前部署脚本买腿——对拍不再只差卖腿，拒绝建包');
    if (!same(v77.modules, PACK_DEFINITION.modules)) throw new Error('v77 modules ≠ 当前部署脚本 modules——对拍不再只差卖腿，拒绝建包');
    for (const k of new Set([...Object.keys(v77), ...Object.keys(PACK_DEFINITION)])) {
      if (k === 'sellLegs' || k === 'buyLegs' || k === 'modules') continue;
      if (!same(v77[k], PACK_DEFINITION[k])) throw new Error(`v77 顶层键 ${k} ≠ 当前部署脚本——对拍不再只差卖腿，拒绝建包`);
    }
    const def = clone(v77);
    const changed = [`卖腿 ← v77（${V77_COMMIT}）20 腿原样：${v77.sellLegs.map((l, i) => `[${i}]${l.id || `P${l.priority}`}`).join(' ')}`];
    return { definition: def, changed };
  } },
  nspk: { name: 't265-ab-v78-nospike', build: () => dropLeg('spikeUpTrim') },
  nstb: { name: 't265-ab-v78-nostopB', build: () => dropLeg('downtrendStopB') },
  nodt: { name: 't265-ab-v78-nodowntrend', build: () => { const r = dropLeg('downtrendStopB'); const a = dropLegIn(r.definition, 'downtrendStopA'); return { definition: r.definition, changed: [...a.changed, ...r.changed] }; } },
  dtls: { name: 't265-ab-v78-downtrend-lossonly', build: () => {
    const def = clone(PACK_DEFINITION);
    const changed = [];
    for (const [legId, base] of [['downtrendStopA', 'fallLegSec >= 15 AND fallLegDepthPct >= 15'], ['downtrendStopB', 'fallLegSec >= 0 AND fallLegDepthPct >= 25']]) {
      const l = def.sellLegs.find((x) => x.id === legId);
      if (!l || l.condition !== base) throw new Error(legId + ' 条件不是 T265 首版形状：' + (l && l.condition));
      l.condition = base + ' AND profitPercent <= 0';
      l.description = '[T265 归因臂·只在亏损时止损] ' + l.description;
      changed.push(legId + ' 条件 → ' + l.condition);
    }
    return { definition: def, changed };
  } },
  dtgd: { name: 't265-ab-v78-downtrend-gradexempt', build: () => {
    const def = clone(PACK_DEFINITION);
    const changed = [];
    for (const [legId, base] of [['downtrendStopA', 'fallLegSec >= 15 AND fallLegDepthPct >= 15'], ['downtrendStopB', 'fallLegSec >= 0 AND fallLegDepthPct >= 25']]) {
      const l = def.sellLegs.find((x) => x.id === legId);
      if (!l || l.condition !== base) throw new Error(legId + ' 条件不是 T265 首版形状：' + (l && l.condition));
      l.condition = base + ' AND (graduationProgress IS NULL OR graduationProgress < 0.6)';
      l.description = '[T265 归因臂·临近毕业豁免回撤止损] ' + l.description;
      changed.push(legId + ' 条件 → ' + l.condition);
    }
    return { definition: def, changed };
  } },
};

function dropLegIn(def, legId) {
  const i = def.sellLegs.findIndex((l) => l.id === legId);
  if (i < 0) throw new Error(`包内无腿 ${legId}`);
  const removed = def.sellLegs.splice(i, 1)[0];
  return { changed: [`删 [${i}]${legId}（${removed.name}；${removed.condition}）→ 余 ${def.sellLegs.length} 腿`] };
}
function dropLeg(legId) {
  const def = clone(PACK_DEFINITION);
  return { definition: def, changed: dropLegIn(def, legId).changed };
}

/** 纯函数：当前部署脚本 PACK_DEFINITION → 臂 definition（深拷贝） */
function buildArm(key) {
  const arm = ARMS[key];
  if (!arm) throw new Error(`未知臂 ${key}（可用：${Object.keys(ARMS).join('/')}）`);
  const { definition, changed } = arm.build();
  return { name: arm.name, definition, changed };
}

async function main() {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--only');
  const keys = i >= 0 ? argv[i + 1].split(',').map((s) => s.trim()).filter(Boolean) : Object.keys(ARMS);
  const commit = argv.includes('--commit');
  const { validatePack } = require('../src/web/services/StrategyLibraryService');
  const built = keys.map((k) => buildArm(k));
  for (const b of built) {
    const v = validatePack(b.definition);
    console.log(`\n${b.name} | validatePack=${v.valid ? 'ok' : 'FAIL ' + v.errors.join('; ')} | 买 ${b.definition.buyLegs.length} 腿 / 卖 ${b.definition.sellLegs.length} 腿:`);
    for (const c of b.changed) console.log('    ' + c);
    console.log('    卖腿序列：' + b.definition.sellLegs.map((l, idx) => `${idx}:${l.id || `P${l.priority}`}`).join(' '));
    if (!v.valid) process.exit(1);
  }
  if (!commit) { console.log('\n[dry] 未写库（--commit 在 182 执行）'); return; }
  const { StrategyLibraryService } = require('../src/web/services/StrategyLibraryService');
  const svc = new StrategyLibraryService({ info() {}, warn() {}, error() {} });
  const items = await svc.list();
  for (const b of built) {
    const desc = `T265 卖出体系重整对拍包（2026-11-30）：${b.changed.join('；')}`;
    const cur = items.find((it) => it.name === b.name);
    if (!cur) {
      const row = await svc.create({ name: b.name, description: desc, definition: b.definition });
      console.log(`✅ 已创建 ${b.name} v${row.version}（id=${row.id}）`);
    } else if (same(cur.definition, b.definition)) {
      console.log(`SKIP ${b.name} v${cur.version} definition 无变化（id=${cur.id}）`);
    } else {
      const row = await svc.update(cur.id, { name: b.name, description: desc, definition: b.definition, expectedVersion: cur.version });
      console.log(`✅ 已更新 ${b.name} v${cur.version} → v${row.version}（id=${row.id}）`);
    }
  }
}

if (require.main === module) {
  main().then(() => process.exit(0)).catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
}
module.exports = { ARMS, buildArm, loadPackAt, V77_COMMIT };
