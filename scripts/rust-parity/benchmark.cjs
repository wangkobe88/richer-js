#!/usr/bin/env node
// 性能基准驱动（M0 骨架；M2 回测引擎接入后启用）。
'use strict';
const usage = () => {
    console.log('用法: node scripts/rust-parity/benchmark.cjs --engine js|rust --window <startIso> <endIso> [--json]');
    console.log('状态: M0 仅占位——回测引擎 M2 接入后记录 wall-clock / CPU / RSS 并对比 JS 基线。');
};
const argv = process.argv.slice(2);
if (!argv.length || argv.includes('--help') || argv.includes('-h')) { usage(); process.exit(0); }
console.error('NOT_READY M0: benchmark 随 M2 回测引擎接入');
process.exit(2);
