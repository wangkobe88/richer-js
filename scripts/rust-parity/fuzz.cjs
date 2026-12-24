#!/usr/bin/env node
// 差分 fuzz 驱动（M0 骨架；M1 起按模块接入 JS oracle 与 Rust 二进制）。
'use strict';
const usage = () => {
    console.log('用法: node scripts/rust-parity/fuzz.cjs --module <strategy.condition|fa|analysis|backtest> --cases <N> [--seed <n>]');
    console.log('状态: M0 仅占位——JS oracle 与 Rust 回放器在 M1/M3 对应 crate 交付后接入。');
};
const argv = process.argv.slice(2);
if (!argv.length || argv.includes('--help') || argv.includes('-h')) { usage(); process.exit(0); }
console.error('NOT_READY M0: fuzz 模块接入随 M1 交付（见 docs/rust-migration/README.md）');
process.exit(2);
