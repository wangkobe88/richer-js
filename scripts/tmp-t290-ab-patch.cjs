#!/usr/bin/env node
// T290 对拍臂注册表补丁（幂等；在 182 的对拍臂工作树里执行后本地提交，不进 main）：
//   steady_trend_climb / suspected_weak_zhuang 两条类型判据里的 T252 尾门 `(riseConcentrationPct < 85 OR riseConcentrationPct IS NULL)`
//   同步加放行臂 → `((riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) OR riseConcentrationEndPct >= 85)`
//   （与对拍包 t290-ab-endpass 的 P19 腿条件同串；两处都改=保持「弱庄 ⊂ steady」的子集优先关系）；
//   POINT_TYPE_VERSION → <基底版本>-AB290（不写死版本号：取工作树现行串加后缀，与正式版区分，strategyResolved 审计与信号留痕可辨）。
//   用法：node scripts/tmp-t290-ab-patch.cjs [--root <工作树>]                                  打补丁（已打过=无操作）
//         node scripts/tmp-t290-ab-patch.cjs --check --expect base|ab [--base-version X] [--root …]  闸门：只断言不写，失败退出非零
//           --base-version X：闸门加严——base 臂版本串必须恰为 X，ab 臂必须恰为 X-AB290
'use strict';
const fs = require('fs');
const path = require('path');

const arg = (k) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
const CHECK = process.argv.includes('--check');
const EXPECT = arg('--expect');
const BASEVER = arg('--base-version');
const ROOT = path.resolve(arg('--root') || process.cwd());
const FILE = path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js');
const OLD = '(riseConcentrationPct < 85 OR riseConcentrationPct IS NULL)';
const PASS = 'OR riseConcentrationEndPct >= 85)';
const NEW = '((riseConcentrationPct < 85 OR riseConcentrationPct IS NULL) OR riseConcentrationEndPct >= 85)';
const SUFFIX = '-AB290';
const VER_RE = /const POINT_TYPE_VERSION = '([^']+)';/;
const TYPES = ['steady_trend_climb', 'suspected_weak_zhuang'];
const count = (s, sub) => s.split(sub).length - 1;

// 断言工作树现状：expect=base（未打补丁）/ ab（已打）；失败抛错
function verify(expect) {
    const src = fs.readFileSync(FILE, 'utf8');
    delete require.cache[require.resolve(FILE)];
    const R = require(FILE);
    const byId = new Map(R.POINT_TYPES.map((t) => [t.id, t]));
    const errs = [];
    const passN = count(src, PASS), ver = String(R.POINT_TYPE_VERSION), m = VER_RE.exec(src);
    if (!m) errs.push('找不到 POINT_TYPE_VERSION 常量定义');
    if (expect === 'base') {
        if (passN !== 0) errs.push(`base 臂不应含放行臂，实际 ${passN} 处`);
        if (ver.endsWith(SUFFIX)) errs.push(`base 臂 POINT_TYPE_VERSION 不应带 ${SUFFIX}，实际 ${ver}`);
        if (BASEVER && ver !== BASEVER) errs.push(`base 臂 POINT_TYPE_VERSION 应为 ${BASEVER}，实际 ${ver}`);
    } else if (expect === 'ab') {
        if (passN !== 2) errs.push(`ab 臂放行臂应恰 2 处，实际 ${passN} 处`);
        if (!ver.endsWith(SUFFIX)) errs.push(`ab 臂 POINT_TYPE_VERSION 应带 ${SUFFIX}，实际 ${ver}`);
        if (BASEVER && ver !== BASEVER + SUFFIX) errs.push(`ab 臂 POINT_TYPE_VERSION 应为 ${BASEVER}${SUFFIX}，实际 ${ver}`);
    } else errs.push('--expect 须为 base|ab');
    for (const id of TYPES) {
        const t = byId.get(id);
        if (!t) { errs.push(`注册表缺类型 ${id}`); continue; }
        const c = String(t.condition || '');
        const want = expect === 'ab' ? NEW : OLD;
        if (count(c, want) !== 1) errs.push(`${id} 判据应恰含 1 处「${want}」，实际 ${count(c, want)}`);
        if (expect === 'base' && count(c, 'riseConcentrationEndPct') !== 0) errs.push(`${id} 判据不应含 riseConcentrationEndPct`);
    }
    // 因子键：两条判据 + 对拍包腿条件引用的键都在 FA 键集里（未知因子三防线会拒启，先行拦）
    const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
    const keys = new FA({}, { info() {}, warn() {}, error() {} }).getFactorKeys();
    for (const k of ['riseConcentrationPct', 'riseConcentrationEndPct']) if (!keys.has(k)) errs.push(`FA 因子键集缺 ${k}`);
    if (errs.length) throw new Error(errs.join('；'));
    return { passN, ver, conds: TYPES.map((id) => ({ id, tail: String(byId.get(id).condition).slice(-118) })) };
}

try {
    if (CHECK) {
        const v = verify(EXPECT);
        for (const c of v.conds) console.log(`  ${c.id} 判据尾: …${c.tail}`);
        console.log(`GATE-OK arm=${EXPECT} POINT_TYPE_VERSION=${v.ver} 放行臂=${v.passN} 处 FA键(riseConcentrationPct,riseConcentrationEndPct)=在位 root=${ROOT}`);
        process.exit(0);
    }
    let src = fs.readFileSync(FILE, 'utf8');
    if (count(src, PASS) === 2 && VER_RE.exec(src) && VER_RE.exec(src)[1].endsWith(SUFFIX)) { verify('ab'); console.log('已打过补丁（幂等，无操作）'); process.exit(0); }
    const errs = [];
    const mv = VER_RE.exec(src);
    if (!mv) errs.push('找不到 POINT_TYPE_VERSION 常量定义');
    else if (mv[1].endsWith(SUFFIX)) errs.push(`版本串已是 ${mv[1]} 但放行臂只有 ${count(src, PASS)} 处——半打状态，拒绝继续`);
    if (count(src, PASS) !== 0) errs.push(`放行臂已出现 ${count(src, PASS)} 处——与未打补丁前提不符`);
    if (count(src, OLD) !== 2) errs.push(`T252 尾门应恰 2 处，实际 ${count(src, OLD)}`);
    if (count(src, 'riseConcentrationEndPct') !== 0) errs.push('文件里已有 riseConcentrationEndPct——与未打补丁前提不符');
    if (errs.length) throw new Error(errs.join('；'));
    src = src.split(OLD).join(NEW).replace(mv[0], `const POINT_TYPE_VERSION = '${mv[1]}${SUFFIX}';`);
    fs.writeFileSync(FILE, src);
    verify('ab');
    console.log(`已打补丁：两条类型判据尾门加放行臂 ×2 + POINT_TYPE_VERSION ${mv[1]} → ${mv[1]}${SUFFIX}`);
} catch (e) {
    console.error('GATE-FAIL ' + (e && e.message ? e.message : e));
    process.exit(1);
}
