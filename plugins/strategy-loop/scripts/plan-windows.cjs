#!/usr/bin/env node
'use strict';
/**
 * 每日策略闭环：计算最近 N 个连续 48h 回测窗口（默认 5 个 = 10 天，w0 最新、w4 最早）。
 * 只做时间计算，不读数据库、不写业务表。
 *
 * 用法：
 *   node plan-windows.cjs [--anchor 2026-12-20T12:00:00Z] [--windows 5] [--hours 48] [--out plan.json]
 * 缺省 anchor = 当前 UTC 时间向下取整到小时（--anchor now 同义）。
 */
const fs = require('fs');
const path = require('path');

function floorToHour(ms) {
  const H = 3600 * 1000;
  return Math.floor(ms / H) * H;
}

function iso(ms) {
  return new Date(ms).toISOString().replace(/\.000Z$/, 'Z');
}

function computeWindowPlan({ anchorMs, count = 5, hours = 48 }) {
  if (!Number.isFinite(anchorMs)) throw new Error('anchor 非法');
  if (!Number.isInteger(count) || count < 1) throw new Error('windows 必须为正整数');
  if (!Number.isFinite(hours) || hours <= 0) throw new Error('hours 必须为正数');
  const spanMs = hours * 3600 * 1000;
  const windows = [];
  for (let i = 0; i < count; i++) {
    const endMs = anchorMs - i * spanMs;
    const startMs = endMs - spanMs;
    windows.push({
      key: `w${i}`,
      start: iso(startMs),
      end: iso(endMs),
      startMs,
      endMs,
      hours,
    });
  }
  return {
    version: 1,
    anchor: iso(anchorMs),
    anchorMs,
    count,
    windowHours: hours,
    totalDays: (count * hours) / 24,
    timezone: 'UTC',
    windows,
    generatedAt: new Date().toISOString(),
  };
}

function parseArgs(argv) {
  const out = { count: 5, hours: 48 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--anchor') out.anchor = argv[++i];
    else if (a === '--windows') out.count = Number(argv[++i]);
    else if (a === '--hours') out.hours = Number(argv[++i]);
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('用法：node plan-windows.cjs [--anchor ISO|now] [--windows 5] [--hours 48] [--out plan.json]');
    return;
  }
  let anchorMs;
  let anchorArg = args.anchor;
  if (!anchorArg) {
    // 缺省优先用配置固定锚（五窗不随每次运行漂移，便于跨轮对比）；无配置才回落当前整点
    try {
      const { loadMergedConfig } = require('./config.cjs');
      const cfg = loadMergedConfig();
      anchorArg = (cfg.windows && cfg.windows.anchor) || 'now';
    } catch (_) {
      anchorArg = 'now';
    }
  }
  if (!anchorArg || anchorArg === 'now') {
    anchorMs = floorToHour(Date.now());
  } else {
    anchorMs = Date.parse(anchorArg);
    if (!Number.isFinite(anchorMs)) throw new Error(`无法解析 --anchor: ${anchorArg}`);
  }
  if (anchorArg && anchorArg !== 'now' && !anchorArg.includes('T')) {
    // Date.parse 对无时分秒日期会按本地时区；拒绝模糊输入，要求完整 ISO
    throw new Error('--anchor 须为完整 ISO 时间（含 T 与时区），如 2026-12-20T12:00:00Z');
  }
  const plan = computeWindowPlan({ anchorMs, count: args.count, hours: args.hours });
  const json = JSON.stringify(plan, null, 2);
  if (args.out) {
    const abs = path.resolve(args.out);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, json + '\n');
    console.log(`PLAN_OK ${abs}`);
    for (const w of plan.windows) console.log(`${w.key} ${w.start} ~ ${w.end}`);
  } else {
    console.log(json);
  }
}

module.exports = { computeWindowPlan, floorToHour, iso, parseArgs };

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error('FATAL ' + (e.stack || e.message));
    process.exit(1);
  }
}
