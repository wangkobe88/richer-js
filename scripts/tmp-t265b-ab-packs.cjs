#!/usr/bin/env node
/**
 * T265 续二 对拍包构建（一次性 tmp 脚本；2026-11-30 用户看基线实验 0e30e845 逐票复盘后的六条反馈修正）。
 *
 * 对拍=换包（腿不可内联）。本轮修正先不升主包——用独立包跑，定稿后才把主包升到 v79：
 *   v78  t265b-ab-v78-frozen   主包 v78 定义冻结（git 87dd9794 的 PACK_DEFINITION——部署 v79 后库里不再有 v78）。
 *                              「同代码基线臂」：新代码 + v78 包 + 基线当时的门层状态 ⇒ 与基线实验 0e30e845 逐笔相同
 *   v79a t265b-ab-v79          续二**首版**（F 5s·10% + A/B byType）——引擎 A/B 否证（F 在 10~15% 的浅回调里把后来的
 *                              赢家提前卖了，对「无 F」−0.31pt）。库内条目保持首版内容：fixoff / fixflt / fixext 三臂
 *                              实验引用它，**不再更新**（库不存历史版，更新会让这三臂的页面漂移）
 *   nof  t265b-ab-v79-nof      去掉下跌止损F（只留 A/B byType）——隔离 F 的净贡献
 *   f15  t265b-ab-v79-f15      **定稿形状**：F 只缩腿龄不降深度（fallLegSec >= 5 AND fallLegDepthPct >= 15——用户原话
 *                              「下跌腿可能 15 秒有点长」=腿龄；深度未提）= 主包 v79 本体（部署后与主包只差名称）
 * 中等市值强下跌线 / 第七门是代码侧注册表 policy（不进包）；第七门两模式经实验级 config.sellPointTypes.policy
 * （clone --sell-policy）启用。断言：v78 冻结包与当前部署脚本只差 sellLegs（买腿 / modules / 其余顶层键逐键相同）。
 *
 * 用法：node scripts/tmp-t265b-ab-packs.cjs [--only v78,nof,f15] [--check-lib] [--commit]
 *   缺省 dry-run（本地可跑）；--check-lib 把 v78 冻结包 / 定稿形状与库里当前主包 definition 逐键比对（182 跑：
 *   部署 v79 前「主包 ≡ v78 冻结包」应为 true，部署后「主包 ≡ 定稿形状」应为 true）；--commit 写库（182 跑；
 *   同名条目 definition 相同=SKIP，不同=版本 +1）。
 */
'use strict';

const { PACK_DEFINITION } = require('./deploy-trading-strategy.cjs');
const { loadPackAt } = require('./tmp-t265-ab-packs.cjs');

const V78_COMMIT = '87dd9794'; // T265 续 SG2 基线之后、T265 续二之前的最后一个提交（主包 v78 定义所在）
const F_FINAL = 'fallLegSec >= 5 AND fallLegDepthPct >= 15'; // 定稿 F（与 A 同深度、只缩腿龄）

const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : (v && typeof v === 'object')
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
const clone = (o) => JSON.parse(JSON.stringify(o));

function assertOnlySellLegsDiffer(frozen, tag) {
  if (!same(frozen.buyLegs, PACK_DEFINITION.buyLegs)) throw new Error(`${tag} 买腿 ≠ 当前部署脚本买腿——对拍不再只差卖腿，拒绝建包`);
  if (!same(frozen.modules, PACK_DEFINITION.modules)) throw new Error(`${tag} modules ≠ 当前部署脚本 modules——对拍不再只差卖腿，拒绝建包`);
  for (const k of new Set([...Object.keys(frozen), ...Object.keys(PACK_DEFINITION)])) {
    if (k === 'sellLegs' || k === 'buyLegs' || k === 'modules') continue;
    if (!same(frozen[k], PACK_DEFINITION[k])) throw new Error(`${tag} 顶层键 ${k} ≠ 当前部署脚本——对拍不再只差卖腿，拒绝建包`);
  }
}

function assertV79Shape() {
  if (!Array.isArray(PACK_DEFINITION.sellLegs) || PACK_DEFINITION.sellLegs.length !== 10) {
    throw new Error(`形状守卫：本脚本按主包 v79（卖 10 腿）写；当前部署脚本卖 ${PACK_DEFINITION.sellLegs && PACK_DEFINITION.sellLegs.length} 腿`);
  }
  const f = PACK_DEFINITION.sellLegs[9];
  if (!f || f.id !== 'downtrendStopF' || f.condition !== F_FINAL) {
    throw new Error(`形状守卫：卖腿 [9] 应为追加在末位的 downtrendStopF（定稿 ${F_FINAL}），实际 ${f && f.condition}`);
  }
}
function dropLegIn(def, legId) {
  const i = def.sellLegs.findIndex((l) => l.id === legId);
  if (i < 0) throw new Error(`包内无腿 ${legId}`);
  const removed = def.sellLegs.splice(i, 1)[0];
  return `删 [${i}]${legId}（${removed.name}；${removed.condition}）→ 余 ${def.sellLegs.length} 腿`;
}
const byTypeNote = (def) => ['downtrendStopA', 'downtrendStopB'].map((id) => { const l = def.sellLegs.find((x) => x.id === id); return `${id} byType=${JSON.stringify(l.sellDebounce.byType)}`; });

const ARMS = {
  v78: { name: 't265b-ab-v78-frozen', build: () => {
    const v78 = loadPackAt(V78_COMMIT);
    if (!Array.isArray(v78.sellLegs) || v78.sellLegs.length !== 9) throw new Error(`v78 源形状异常：卖腿 ${v78 && v78.sellLegs && v78.sellLegs.length} 条（期望 9）`);
    if (v78.sellLegs.some((l) => l.id === 'downtrendStopF')) throw new Error('v78 源已含下跌止损F——提交号取错');
    assertOnlySellLegsDiffer(v78, 'v78');
    const changed = [`卖腿 ← 主包 v78（${V78_COMMIT}）9 腿原样：${v78.sellLegs.map((l, i) => `[${i}]${l.id || `P${l.priority}`}`).join(' ')}`];
    return { definition: clone(v78), changed };
  } },
  v79a: { name: 't265b-ab-v79', build: () => {
    assertV79Shape();
    const def = clone(PACK_DEFINITION);
    const f = def.sellLegs[9];
    f.condition = 'fallLegSec >= 5 AND fallLegDepthPct >= 10';
    f.name = '下跌止损F-短腿快跌全清';
    const changed = ['续二首版形状：[9] downtrendStopF fallLegSec >= 5 AND fallLegDepthPct >= 10（已否证：对「无 F」−0.31pt）', ...byTypeNote(def)];
    return { definition: def, changed };
  } },
  nof: { name: 't265b-ab-v79-nof', build: () => {
    assertV79Shape();
    const def = clone(PACK_DEFINITION);
    const r = dropLegIn(def, 'downtrendStopF');
    return { definition: def, changed: ['定稿形状去掉下跌止损F（按类型确认窗保留）', r, ...byTypeNote(def)] };
  } },
  f15: { name: 't265b-ab-v79-f15', build: () => {
    assertV79Shape();
    const def = clone(PACK_DEFINITION);
    const f = def.sellLegs[9];
    return { definition: def, changed: [`定稿形状（=主包 v79 本体）：[9] ${f.id}（${f.condition}；1000ms·1tick·上限 3s；P1 追加末位）`, ...byTypeNote(def)] };
  } },
};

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
  if (!commit && !argv.includes('--check-lib')) { console.log('\n[dry] 未写库（--commit / --check-lib 在 182 执行）'); return; }
  const { StrategyLibraryService } = require('../src/web/services/StrategyLibraryService');
  const svc = new StrategyLibraryService({ info() {}, warn() {}, error() {} });
  const items = await svc.list();
  if (argv.includes('--check-lib')) {
    const main = items.find((it) => it.name === 'trading-standard-v1');
    const v78 = built.find((b) => b.name === 't265b-ab-v78-frozen') || buildArm('v78');
    const f15 = built.find((b) => b.name === 't265b-ab-v79-f15') || buildArm('f15');
    console.log(`\n[check-lib] 库内主包 trading-standard-v1 v${main && main.version}（卖 ${main && main.definition.sellLegs.length} 腿）`);
    console.log(`[check-lib] 主包 ≡ v78 冻结包：${main && same(main.definition, v78.definition)}（部署 v79 前应为 true=冻结包就是基线实验实际跑的定义）`);
    console.log(`[check-lib] 主包 ≡ 定稿形状（当前部署脚本 PACK_DEFINITION）：${main && same(main.definition, f15.definition)}（部署 v79 后应为 true）`);
    const libV79a = items.find((it) => it.name === 't265b-ab-v79');
    if (libV79a) {
      const v79a = built.find((b) => b.name === 't265b-ab-v79') || buildArm('v79a');
      console.log(`[check-lib] 库内首版对拍包 t265b-ab-v79 v${libV79a.version} ≡ 首版形状：${same(libV79a.definition, v79a.definition)}（应恒为 true——三臂实验引用它，不更新）`);
    }
    return;
  }
  for (const b of built) {
    const desc = `T265 续二对拍包（2026-11-30）：${b.changed.join('；')}`;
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
module.exports = { ARMS, buildArm, V78_COMMIT, F_FINAL };
