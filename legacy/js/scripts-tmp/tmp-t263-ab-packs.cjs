#!/usr/bin/env node
/**
 * T263 对拍包构建（一次性 tmp 脚本；2026-11-29 用户「普通情况应该是 冻结 1500ms · ≥3 tick · 上限 60s……
 * 这个也是我拍的，我建议回测一下」+「其它卖出臂，难道都是 冻结 3500ms · ≥5 tick · 上限 120s？」）。
 *
 * 基底=部署脚本 PACK_DEFINITION（主包 v77），按臂改卖腿去抖后建成独立库条目（对拍=换包；腿不可内联）：
 *   a1 t263-ab-a1-ordinary1500   12 条「普通窗」腿（v76 无腿级配置、继承引擎级缺省的 10 条 + 下跌趋势确认腿）→ 1500ms/3tick/60s
 *   a2 t263-ab-a2-trendlost1500  只有下跌趋势确认腿 → 1500ms/3tick/60s
 *   a3 t263-ab-a3-trendlost-bypass 下跌趋势确认腿 → 立即卖（v76 行为，参照臂）
 *   a4 t263-ab-a4-all1500        15 条确认窗腿全 → 1500ms/3tick/60s（探索性：含止损 -30 / pump / famous 三类特殊腿）
 *   a5 t263-ab-a5-ordinary-pure1500 12 条普通窗腿 → 1500ms/0tick/60s（纯时间 1.5s：拆「时间」因子）
 *   a6 t263-ab-a6-ordinary-t3only    12 条普通窗腿 → 3500ms/3tick/120s（只把证据门 5→3：拆「tick」因子）
 *     ——a0 首跑实测：确认窗腿实际等待 100% 超过 3.5s 窗口（均值 9~29s、中位 4.5~23s）＝卡在 5 笔 tick 证据门上，
 *       冻结时间本身几乎不起作用；a5/a6 用来拆分 1500/3/60 里三个数各自的贡献。
 *   a7 t263-ab-a7-trendlost-pure1500 只有下跌趋势确认腿 → 1500ms/0tick/60s（纯时间 1.5s：该腿「冻结 1.5 秒」的最接近形态，介于立即卖与 1500/3/60 之间）
 *   a8 t263-ab-a8-stoploss1500    只有止损 -30 → 1500ms/3tick/60s（崩盘型腿：w1003 实测 8tick 证据门让它均价 −42% 才成交）
 *   a9 t263-ab-a9-crashlegs         两条崩盘型腿：下跌趋势确认 → 立即卖 + 止损 -30 → 1500/3/60（其余腿不动）
 *   a0=主包 v77 原样（不另建包）。
 * 用法：node scripts/tmp-t263-ab-packs.cjs [--only a1,a2] [--commit]
 *   缺省 dry-run（本地可跑：只打印各臂相对主包的逐腿差异）；--commit 写库（182 跑）——同名条目已存在且
 *   definition 相同=SKIP，不同=按 expectedVersion 更新。
 */
'use strict';

const { PACK_DEFINITION } = require('./deploy-trading-strategy.cjs');

// T265 形状守卫（2026-11-30）：本脚本按主包 v77 的 20 腿形状写死数组下标；卖出体系重整后主包是
// 9 腿——下标全部错位，照跑会建出「改错腿」的对拍包。T263 续对拍已完成（台账留档），脚本留档不再
// 使用；T265 的对拍包走 scripts/tmp-t265-ab-packs.cjs。
if (!Array.isArray(PACK_DEFINITION.sellLegs) || PACK_DEFINITION.sellLegs.length !== 20) {
  throw new Error(`形状守卫：tmp-t263-ab-packs.cjs 只适用于主包 v77（卖 20 腿）；当前部署脚本卖 `
    + `${PACK_DEFINITION.sellLegs && PACK_DEFINITION.sellLegs.length} 腿（T265 卖出体系重整后）——下标错位，拒绝执行`);
}

const ORD = { debounceMs: 1500, minTicks: 3, maxWaitMs: 60000 };
// 主包 sellLegs 数组下标（v77 形状，20 腿）
const TRENDLOST = 3;
const INHERITED = [5, 7, 8, 9, 10, 11, 12, 13, 14, 15];   // v76 无腿级配置（继承引擎级缺省 3500/5/120s）
const SPECIAL = [4, 6, 16, 18];                            // v76 腿上显式写过：止损 3500/8、pump 2000/2、famous 进场/trim A 2000 纯时间
const BYPASS = [0, 1, 2, 17, 19];
const ARMS = {
  a1: { name: 't263-ab-a1-ordinary1500', window: [...INHERITED, TRENDLOST], bypass: [] },
  a2: { name: 't263-ab-a2-trendlost1500', window: [TRENDLOST], bypass: [] },
  a3: { name: 't263-ab-a3-trendlost-bypass', window: [], bypass: [TRENDLOST] },
  a4: { name: 't263-ab-a4-all1500', window: [...INHERITED, TRENDLOST, ...SPECIAL], bypass: [] },
  a5: { name: 't263-ab-a5-ordinary-pure1500', window: [...INHERITED, TRENDLOST], bypass: [], win: { debounceMs: 1500, minTicks: 0, maxWaitMs: 60000 } },
  a6: { name: 't263-ab-a6-ordinary-t3only', window: [...INHERITED, TRENDLOST], bypass: [], win: { debounceMs: 3500, minTicks: 3, maxWaitMs: 120000 } },
  a7: { name: 't263-ab-a7-trendlost-pure1500', window: [TRENDLOST], bypass: [], win: { debounceMs: 1500, minTicks: 0, maxWaitMs: 60000 } },
  a8: { name: 't263-ab-a8-stoploss1500', window: [4], bypass: [] },
  a9: { name: 't263-ab-a9-crashlegs', window: [4], bypass: [TRENDLOST] },
};

/** 纯函数：主包 definition → 臂 definition（深拷贝；只动点名的卖腿去抖两键） */
function buildArm(key) {
  const arm = ARMS[key];
  if (!arm) throw new Error(`未知臂 ${key}（可用：${Object.keys(ARMS).join('/')}）`);
  const def = JSON.parse(JSON.stringify(PACK_DEFINITION));
  const changed = [];
  for (const i of arm.window) {
    const leg = def.sellLegs[i];
    if (leg.bypassDebounce === true) { leg.bypassDebounce = false; }
    const win = arm.win || ORD;
    leg.sellDebounce = { ...win };
    changed.push(`[${i}]${leg.id ? `(${leg.id})` : `P${leg.priority}`} → ${win.debounceMs}ms/${win.minTicks}tick/${win.maxWaitMs / 1000}s`);
  }
  for (const i of arm.bypass) {
    const leg = def.sellLegs[i];
    delete leg.sellDebounce;
    leg.bypassDebounce = true;
    changed.push(`[${i}]${leg.id ? `(${leg.id})` : `P${leg.priority}`} → 立即卖（旁路）`);
  }
  return { name: arm.name, definition: def, changed };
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
    console.log(`\n${b.name} | validatePack=${v.valid ? 'ok' : 'FAIL ' + v.errors.join('; ')} | 相对主包 v77 改 ${b.changed.length} 腿:`);
    for (const c of b.changed) console.log('    ' + c);
    if (!v.valid) process.exit(1);
  }
  if (!commit) { console.log('\n[dry] 未写库（--commit 在 182 执行）'); return; }
  const { StrategyLibraryService } = require('../src/web/services/StrategyLibraryService');
  const svc = new StrategyLibraryService({ info() {}, warn() {}, error() {} });
  const norm = (o) => JSON.stringify(sortKeys(o));
  function sortKeys(v) {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
    return v;
  }
  const items = await svc.list();
  for (const b of built) {
    const desc = `T263 卖腿去抖对拍臂（2026-11-29）：相对主包 v77 改 ${b.changed.length} 条卖腿去抖——${b.changed.join('；')}`;
    const cur = items.find((it) => it.name === b.name);
    if (!cur) {
      const row = await svc.create({ name: b.name, description: desc, definition: b.definition });
      console.log(`✅ 已创建 ${b.name} v${row.version}（id=${row.id}）`);
    } else if (norm(cur.definition) === norm(b.definition)) {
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
module.exports = { ARMS, ORD, buildArm };
