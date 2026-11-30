#!/usr/bin/env node
// T266 引擎 A/B 用的 TPA 门激活补丁开关（只在 182 的 worktree richer-js-t266 内使用，不并主线）：
//   on  = resolveGateActivation 的 tpa 缺省 active（等价于所有 pointType policy 写 tpaCheck:'active'）
//   off = 还原
// 用法：node scripts/tmp-t266-tpa-patch.cjs on|off
'use strict';
const fs = require('fs');
const path = require('path');
const f = path.join(__dirname, '..', 'src', 'trading-engine', 'core', 'gate-layer.js');
const FROM = "tpa: p.tpaCheck === 'active' ? 'active' : 'skip',";
const TO = "tpa: 'active', // T266 A/B 激活补丁（worktree 内，不并主线）";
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
