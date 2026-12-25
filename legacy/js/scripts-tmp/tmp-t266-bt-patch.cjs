#!/usr/bin/env node
// T266 验证用补丁开关（只在 182 的 worktree richer-js-t266 内使用，不并主线）：
//   回测引擎给 TPA 注入钱包 ticks 索引前，给 tick 对象补 block_time。
//   背景：BacktestEngine._loadWssTicks 组装的 tick 对象只带 timestamp、不带 block_time；
//   TpaGateService._fetchWalletTicksBatch / buildProfileFromTicks 按 t.block_time 取时间 → 缺字段的行
//   被静默过滤（NaN 比较）= 钱包画像恒空；只有被门层 memPullTicksFromIndex（T148d）就地补过的行可见。
//   on  = 在 setWalletTicksIndex 之前按 timestamp 就地补 block_time
//   off = 还原
// 用法：node scripts/tmp-t266-bt-patch.cjs on|off
'use strict';
const fs = require('fs');
const path = require('path');
const f = path.join(__dirname, '..', 'src', 'trading-engine', 'implementations', 'BacktestEngine.js');
const FROM = "    if (tpa) {\n      const traders = tpa.setWalletTicksIndex(this._ticks);";
const TO = "    if (tpa) {\n      for (const _t of this._ticks) if (!_t.block_time && _t.timestamp != null) _t.block_time = new Date(_t.timestamp).toISOString(); // T266 验证补丁（worktree 内，不并主线）\n      const traders = tpa.setWalletTicksIndex(this._ticks);";
const mode = process.argv[2];
const s = fs.readFileSync(f, 'utf8');
if (mode === 'on') {
  if (s.includes(TO)) { console.log('already patched'); process.exit(0); }
  if (s.split(FROM).length !== 2) { console.error('anchor not found (exactly once required)'); process.exit(1); }
  fs.writeFileSync(f, s.replace(FROM, TO));
  console.log('patched on');
} else if (mode === 'off') {
  if (s.includes(TO)) { fs.writeFileSync(f, s.replace(TO, FROM)); console.log('patched off'); }
  else console.log('not patched');
} else { console.error('usage: on|off'); process.exit(1); }
