// 对拍 patch（临时）：给 armDevUnwound 加票龄上限 DEV_UNWOUND_MAX_AGE_SEC。
// 幂等：已 patch 过则只更新 N 值；变体切换传新 N 即可。
// 用法：node tmp-devunwound-patch.cjs <N秒>    （在 182 隔离工作树内跑，改 src/market-analysis/factor-pre-buy-check.js）
'use strict';
const fs = require('fs');
const N = Number(process.argv[2]);
if (!Number.isFinite(N) || N <= 0) { console.error('用法: node tmp-devunwound-patch.cjs <N秒>'); process.exit(1); }
const f = 'src/market-analysis/factor-pre-buy-check.js';
let src = fs.readFileSync(f, 'utf8');

// 1) 常量：幂等——已有则更新值，没有则插入
if (/const DEV_UNWOUND_MAX_AGE_SEC = [0-9]+;/.test(src)) {
    src = src.replace(/const DEV_UNWOUND_MAX_AGE_SEC = [0-9]+;/, `const DEV_UNWOUND_MAX_AGE_SEC = ${N};`);
} else {
    const anchor = 'const DEV_UNWOUND_RETAIN_DUST_PCT = 1;';
    if (!src.includes(anchor)) { console.error('锚1未找到（RETAIN_DUST_PCT）'); process.exit(1); }
    src = src.replace(anchor, `${anchor}\nconst DEV_UNWOUND_MAX_AGE_SEC = ${N}; // 对拍臂：票龄上限（>N 秒不拦，无论清仓/持有）`);
}

// 2) hit 逻辑：只在首次 patch 时改（已含 ageOk 则跳过）
const hitOld = '    const hit = selfBuy >= DEV_UNWOUND_MIN_SELFBUY_PCT && holdOk !== null\n        && (holdOk >= selfBuy * (DEV_UNWOUND_RETAIN_HIGH_PCT / 100) || holdOk <= DEV_UNWOUND_RETAIN_DUST_PCT);';
if (src.includes(hitOld)) {
    const hitNew = '    const ageOk = typeof f.tokenAgeSec === \'number\' && Number.isFinite(f.tokenAgeSec) ? f.tokenAgeSec : null;\n    const hit = ageOk !== null && ageOk <= DEV_UNWOUND_MAX_AGE_SEC\n        && selfBuy >= DEV_UNWOUND_MIN_SELFBUY_PCT && holdOk !== null\n        && (holdOk >= selfBuy * (DEV_UNWOUND_RETAIN_HIGH_PCT / 100) || holdOk <= DEV_UNWOUND_RETAIN_DUST_PCT);';
    src = src.replace(hitOld, hitNew);
} else if (!src.includes('ageOk !== null && ageOk <= DEV_UNWOUND_MAX_AGE_SEC')) {
    console.error('锚2未找到（hit 行），且无 ageOk——状态异常'); process.exit(1);
}

fs.writeFileSync(f, src);

// 验证
const v = fs.readFileSync(f, 'utf8');
const ok1 = v.includes(`const DEV_UNWOUND_MAX_AGE_SEC = ${N};`);
const ok2 = v.includes('ageOk !== null && ageOk <= DEV_UNWOUND_MAX_AGE_SEC');
console.log(`patch 完成：DEV_UNWOUND_MAX_AGE_SEC=${N} | 常量=${ok1} | hit条件=${ok2}`);
if (!ok1 || !ok2) { console.error('验证失败'); process.exit(1); }
