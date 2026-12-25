#!/usr/bin/env node
'use strict';

// JS 旧版运行时封存入口（2026-12-25）：原始实现已迁入 legacy/js/runtime/main.js。
// 没有明确指令不得触发；默认一律使用 Rust：bin/richer-cli / bin/richer-web。
// 仅明确回退 / oracle 时：RICHER_ENABLE_LEGACY_JS=1 node legacy/js/runtime/main.js ...
if (process.env.RICHER_ENABLE_LEGACY_JS !== '1') {
  console.error('⛔ JS 旧版运行时已封存（Rust 为默认语言），默认禁止触发。');
  console.error('   请使用默认 Rust 入口：bin/richer-cli start-experiment -e <id>（或 npm start -- start-experiment -e <id>）/ bin/richer-web。');
  console.error('   仅在明确指令下才可显式启用：RICHER_ENABLE_LEGACY_JS=1 node legacy/js/runtime/main.js ...');
  process.exit(2);
}
require('./legacy/js/runtime/main.js');
