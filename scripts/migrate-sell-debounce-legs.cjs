#!/usr/bin/env node
/**
 * 存量策略包卖腿去抖迁移脚本（T263 2026-11-29 用户裁定「debounce 不要搞什么引擎级默认策略，每一个卖腿
 * 都要有自己的 debounce 策略跟冻结时间，都得配置，全部作为卖出策略的一部分」）。
 *
 * 背景：T263 起卖腿去抖无引擎级缺省——每条卖腿必须显式二选一（bypassDebounce:true 立即卖 /
 * sellDebounce 三键齐全确认窗），缺配置的包引擎拒启（_resolveStrategyPack 启动防线逐腿点名）。
 * T263 前的包是旧口径（腿级逐键覆盖实验级缺省 fourmemeWs.sellDebounce*），本脚本把旧口径腿
 * **按旧口径下的实际生效值**补成显式配置——迁移前后行为不变：
 *   - 已合规（旁路 / 三键齐全）                     → 不动
 *   - 部分段（如 {minTicks:8}）                     → 缺键补「引擎级缺省」（--debounce-ms/--min-ticks/--max-wait-ms）
 *   - 完全没配                                       → 整段=「引擎级缺省」（缺省 3500ms / 5 tick / 120s——
 *                                                      2026-11-29 实测现存 59 个实验〔回测 55 + 实盘 4〕全部是
 *                                                      sellDebounceMs 缺省 3500 + sellDebounceMinTicks:5 + 上限 120s）
 *   - 旧口径 debounceMs:0（=立即卖）                 → bypassDebounce:true、删 sellDebounce
 *   - 旁路与 sellDebounce 并存 / 段形状非法           → 不自动改（conflict / invalid，逐条点名留给人裁）
 *
 * 主包 trading-standard-v1 不经本脚本（内容唯一来源=deploy-trading-strategy.cjs，v77 起逐腿显式）——缺省跳过，
 * --include-main 才处理。同名 upsert：definition 有变化 version+1（StrategyLibraryService.update，乐观并发 +
 * validatePack 预检）；「启动时取最新」——引用该包的实验重启后生效。
 *
 * 用法：
 *   node scripts/migrate-sell-debounce-legs.cjs [--name <包名|uuid>]… [--exclude <包名,包名>]
 *        [--debounce-ms 3500] [--min-ticks 5] [--max-wait-ms 120000] [--include-main] [--commit]
 *   缺省 dry-run（只读 + 打印迁移计划，本地可跑）；--commit 写库（182 跑）。
 */
'use strict';
if (require.main === module) {
  const { runToolDispatch } = require('./lib/richer-tool-dispatch.cjs');
  const _dispatch = runToolDispatch({
    name: 'migrate-sell-debounce-legs',
    wt: require('path').join(__dirname, '..'),
    argv: process.argv.slice(2),
    rustArgs: (args) => ['strategy', 'migrate-debounce', ...args],
  });
  if (_dispatch.handled) process.exit(_dispatch.exitCode);
}

const { normalizeSellLegDebounce } = require('../src/strategies/StrategyEngine');

/** 旧口径「引擎级缺省」的补齐值（=现行实验实际生效值；可用命令行覆盖） */
const DEFAULT_FILL = Object.freeze({ debounceMs: 3500, minTicks: 5, maxWaitMs: 120000 });

/**
 * 单腿迁移（纯函数，零 DB）。
 * @param {Object} leg - 卖腿原始配置
 * @param {{debounceMs:number,minTicks:number,maxWaitMs:number}} fill - 引擎级缺省补齐值
 * @returns {{leg: Object, action: 'ok'|'fill'|'bypass0'|'conflict'|'invalid', from: string, to: string}}
 *   leg：迁移后的腿（action=ok 时=原对象引用；其余=新对象，原腿不被改动）
 */
function migrateSellLeg(leg, fill) {
  const l = leg && typeof leg === 'object' && !Array.isArray(leg) ? leg : {};
  const fmt = (sd) => (sd && typeof sd === 'object' && Object.keys(sd).length > 0 ? JSON.stringify(sd) : '∅');
  if (!normalizeSellLegDebounce(l).error) {
    return { leg: l, action: 'ok', from: '', to: '' };
  }
  const bypass = l.bypassDebounce === true;
  const sd = l.sellDebounce;
  const sdIsObj = sd != null && typeof sd === 'object' && !Array.isArray(sd);
  const from = `${bypass ? '旁路' : '非旁路'} sellDebounce=${fmt(sd)}`;
  // 旁路 ∧ 段非空：并存冲突——不猜（立即卖 / 确认窗语义相反），留给人裁
  if (bypass && sdIsObj && Object.keys(sd).length > 0) {
    return { leg: l, action: 'conflict', from, to: '（旁路与确认窗并存，不自动改）' };
  }
  // 段形状/值非法（未知键 / 越界 / 非对象）：不自动改
  if (sd != null) {
    if (!sdIsObj) return { leg: l, action: 'invalid', from, to: '（sellDebounce 非对象，不自动改）' };
    const keys = Object.keys(sd);
    if (keys.some((k) => !['debounceMs', 'minTicks', 'maxWaitMs'].includes(k))) {
      return { leg: l, action: 'invalid', from, to: '（sellDebounce 含未知键，不自动改）' };
    }
    const seg = normalizeSellLegDebounce({ sellDebounce: sd }).error;
    // 三键缺齐以外的错误（非法值）= 不自动改；「三键须齐全 / 未配置」才往下补
    if (seg && !seg.includes('三键须齐全') && !seg.includes('卖腿未配置去抖')) {
      return { leg: l, action: 'invalid', from, to: `（${seg}，不自动改）` };
    }
    // 旧口径 debounceMs:0 = 去抖关闭 = 立即卖 → 显式旁路
    if (Number(sd.debounceMs) === 0) {
      const next = { ...l };
      delete next.sellDebounce;
      next.bypassDebounce = true;
      return { leg: next, action: 'bypass0', from, to: 'bypassDebounce:true（旧口径 debounceMs:0=立即卖）' };
    }
  }
  // 补齐缺键（旧口径下缺键回落引擎级缺省——显式化后行为不变）
  const next = { ...l };
  delete next.bypassDebounce;
  next.sellDebounce = {
    debounceMs: sdIsObj && sd.debounceMs != null ? Number(sd.debounceMs) : fill.debounceMs,
    minTicks: sdIsObj && sd.minTicks != null ? Number(sd.minTicks) : fill.minTicks,
    maxWaitMs: sdIsObj && sd.maxWaitMs != null ? Number(sd.maxWaitMs) : fill.maxWaitMs,
  };
  return { leg: next, action: 'fill', from, to: JSON.stringify(next.sellDebounce) };
}

/**
 * 整包卖腿迁移（纯函数，零 DB）。
 * @returns {{sellLegs: Array, changed: boolean, counts: {ok:number,fill:number,bypass0:number,conflict:number,invalid:number}, rows: Array}}
 */
function migratePackSellLegs(sellLegs, fill) {
  const rows = [];
  const out = [];
  const counts = { ok: 0, fill: 0, bypass0: 0, conflict: 0, invalid: 0 };
  (Array.isArray(sellLegs) ? sellLegs : []).forEach((leg, i) => {
    const r = migrateSellLeg(leg, fill);
    out.push(r.leg);
    counts[r.action]++;
    rows.push({ index: i, id: (leg && leg.id) || null, priority: leg && leg.priority, ...r, leg: undefined });
  });
  // 迁移后整包校验：任一腿仍不合规（conflict/invalid）→ 不算可写
  const bad = out.filter((l) => normalizeSellLegDebounce(l).error).length;
  return { sellLegs: out, changed: out.some((l, i) => l !== sellLegs[i]), counts, rows, remainingBad: bad };
}

function argOf(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
function argList(flag) {
  const out = [];
  for (let i = 0; i < process.argv.length; i++) if (process.argv[i] === flag && process.argv[i + 1] != null) out.push(process.argv[++i]);
  return out;
}

async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('用法: node scripts/migrate-sell-debounce-legs.cjs [--name <包名|uuid>]… [--exclude <包名,包名>] [--debounce-ms 3500] [--min-ticks 5] [--max-wait-ms 120000] [--include-main] [--commit]');
    return;
  }
  const fill = {
    debounceMs: argOf('--debounce-ms') != null ? Number(argOf('--debounce-ms')) : DEFAULT_FILL.debounceMs,
    minTicks: argOf('--min-ticks') != null ? Number(argOf('--min-ticks')) : DEFAULT_FILL.minTicks,
    maxWaitMs: argOf('--max-wait-ms') != null ? Number(argOf('--max-wait-ms')) : DEFAULT_FILL.maxWaitMs,
  };
  if (!(fill.debounceMs > 0) || !(fill.minTicks >= 0) || !(fill.maxWaitMs >= 0)) {
    throw new Error(`补齐值非法: ${JSON.stringify(fill)}（debounceMs 须 >0）`);
  }
  const { StrategyLibraryService } = require('../src/web/services/StrategyLibraryService');
  const { ENTRY_NAME } = require('./deploy-trading-strategy.cjs');
  const svc = new StrategyLibraryService({ info() {}, warn() {}, error() {} });
  const items = await svc.list();
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const only = argList('--name');
  const exclude = new Set((argOf('--exclude') || '').split(',').map((s) => s.trim()).filter(Boolean));
  const includeMain = process.argv.includes('--include-main');
  const targets = items.filter((it) => {
    if (only.length > 0 && !only.some((n) => n === it.name || (UUID_RE.test(n) && n === it.id))) return false;
    if (exclude.has(it.name) || exclude.has(it.id)) return false;
    if (!includeMain && it.name === ENTRY_NAME) return false;
    return true;
  });
  const skippedMain = items.filter((it) => it.name === ENTRY_NAME && !targets.includes(it)).length;
  console.log(`策略库 ${items.length} 个包 | 本次处理 ${targets.length} 个${skippedMain ? `（主包 ${ENTRY_NAME} 缺省跳过——走 deploy-trading-strategy.cjs）` : ''} | 补齐值 ${JSON.stringify(fill)}`);
  const commit = process.argv.includes('--commit');
  const plan = [];
  for (const it of targets) {
    const def = it.definition || {};
    const m = migratePackSellLegs(def.sellLegs, fill);
    const tag = `${it.name} v${it.version}（id=${it.id}，被 ${it.usageCount} 个实验引用）`;
    if (!m.changed) {
      console.log(`\n✓ ${tag} | 卖 ${def.sellLegs.length} 腿已全部合规，无需迁移`);
      continue;
    }
    const c = m.counts;
    console.log(`\n▶ ${tag} | 卖 ${def.sellLegs.length} 腿：已合规 ${c.ok} · 补齐 ${c.fill} · debounceMs:0→旁路 ${c.bypass0} · 冲突 ${c.conflict} · 非法 ${c.invalid}`);
    for (const r of m.rows.filter((x) => x.action !== 'ok')) {
      console.log(`    [${r.index}] ${r.id ? `(${r.id}) ` : ''}P${r.priority ?? '-'} ${r.action.padEnd(8)} ${r.from} → ${r.to}`);
    }
    if (m.remainingBad > 0) {
      console.log(`    ⚠ 迁移后仍有 ${m.remainingBad} 条卖腿不合规（冲突 / 非法不自动改）——本包不写库，请在策略库页逐腿处理后重跑`);
      continue;
    }
    const nextDef = { ...def, sellLegs: m.sellLegs };
    const { validatePack } = require('../src/web/services/StrategyLibraryService');
    const check = validatePack(nextDef);
    if (!check.valid) {
      console.log(`    ⚠ 迁移后 validatePack 仍不过（与去抖无关的既有问题）——本包不写库:\n      - ${check.errors.slice(0, 5).join('\n      - ')}`);
      continue;
    }
    plan.push({ item: it, nextDef });
  }
  console.log('');
  if (plan.length === 0) {
    console.log('没有可写的迁移（全部合规，或剩余冲突/非法腿须人工处理）');
    return;
  }
  if (!commit) {
    console.log(`[dry] ${plan.length} 个包待写（逐包 version+1）——加 --commit 在 182 执行写入：${plan.map((p) => p.item.name).join(' / ')}`);
    return;
  }
  // 写库前全量备份受影响行（id/name/version/description/definition）——回滚=按备份 PUT 回原 definition
  // （expectedVersion=备份 version+1）；同名 upsert 语义下 definition 还原即版本再 +1
  const fs = require('fs');
  const path = require('path');
  const backupFile = path.join(__dirname, '..', 'logs', `sell-debounce-migration-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.mkdirSync(path.dirname(backupFile), { recursive: true });
  fs.writeFileSync(backupFile, JSON.stringify({
    createdAt: new Date().toISOString(), fill,
    rows: plan.map((p) => ({ id: p.item.id, name: p.item.name, version: p.item.version, description: p.item.description || '', definition: p.item.definition })),
  }, null, 1));
  console.log(`备份已写: ${backupFile}（${plan.length} 行）`);
  for (const p of plan) {
    const row = await svc.update(p.item.id, {
      name: p.item.name,
      description: p.item.description || '',
      definition: p.nextDef,
      expectedVersion: p.item.version,
    });
    console.log(`✅ 已迁移: ${p.item.name} v${p.item.version} → v${row.version}（引用实验重启后生效；迁移前后各腿去抖生效值不变）`);
  }
}

if (require.main === module) {
  main().then(() => process.exit(0)).catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
}
module.exports = { DEFAULT_FILL, migrateSellLeg, migratePackSellLegs };
