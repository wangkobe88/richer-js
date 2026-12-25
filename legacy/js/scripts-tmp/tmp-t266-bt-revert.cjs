#!/usr/bin/env node
// T266 中性对拍用补丁开关（只在 182 的 worktree richer-js-t266 内使用，不并主线）：
//   临时去掉 BacktestEngine._runLoadPipeline 里的 ensureTicksBlockTime 调用（= 修复前行为），
//   用来对拍「TPA 不激活的实验，修复前后成交 / 信号逐笔相同」。
//   on  = 去掉修复调用；off = 还原
// 用法：node scripts/tmp-t266-bt-revert.cjs on|off
'use strict';
const fs = require('fs');
const path = require('path');
const f = path.join(__dirname, '..', 'src', 'trading-engine', 'implementations', 'BacktestEngine.js');
const FROM = "      const annotated = ensureTicksBlockTime(this._ticks);";
const TO = "      const annotated = 0; // T266 中性对拍：临时去掉修复（worktree 内，不并主线）";
const mode = process.argv[2];
const s = fs.readFileSync(f, 'utf8');
if (mode === 'on') {
  if (s.includes(TO)) { console.log('already reverted'); process.exit(0); }
  if (s.split(FROM).length !== 2) { console.error('anchor not found (exactly once required)'); process.exit(1); }
  fs.writeFileSync(f, s.replace(FROM, TO));
  console.log('fix reverted (on)');
} else if (mode === 'off') {
  if (s.includes(TO)) { fs.writeFileSync(f, s.replace(TO, FROM)); console.log('restored (off)'); }
  else console.log('not reverted');
} else { console.error('usage: on|off'); process.exit(1); }
