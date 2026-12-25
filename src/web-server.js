#!/usr/bin/env node
'use strict';

// JS 旧版运行时封存入口（2026-12-25）：原始实现已迁入 legacy/js/runtime/src/web-server.js。
// 被 oracle 录制脚本 require 时保持可加载；直接 node src/web-server.js 启动需显式启用。
if (require.main === module && process.env.RICHER_ENABLE_LEGACY_JS !== '1') {
  console.error('⛔ JS 旧版运行时已封存（Rust 为默认语言），默认禁止触发。');
  console.error('   请使用默认 Rust 入口：bin/richer-web（npm run web）。');
  console.error('   仅在明确指令下才可显式启用：RICHER_ENABLE_LEGACY_JS=1 node legacy/js/runtime/src/web-server.js');
  process.exit(2);
}
module.exports = require('../legacy/js/runtime/src/web-server.js');
