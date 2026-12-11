// 新三窗「因子过滤」审计·本地分析公共库——读 audit.cjs 的产物 audit-<窗>.jsonl.gz
//   目录缺省 = 仓库下 logs/mm-audit-20261210/（新基线三窗：金狗 68 e151b162 / w1 6d8ca970 / w2 16e26b91）；换别的实验时用环境变量 MM_AUDIT_DIR 指到新目录
//   ★装载即打印「数据身份行」（每窗的实验 id / 信号数 / 成交票数 / Σpnl / 买点定位口径）：分析前先跟官方口径对一遍再往下看——
//     2026-12-11：临时核对脚本没带 MM_AUDIT_DIR、读的是缺省目录里的旧基线数据，被当成「加候选 C 臂」的新基线看了一轮。
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const ROOT = path.resolve(__dirname, '..', '..');
const AUDIT_DIR = process.env.MM_AUDIT_DIR || path.join(ROOT, 'logs/mm-audit-20261210');
const WIN = ['coll', 'w1', 'w2'];
const WINNAME = { coll: '金狗 68', w1: '窗口一', w2: '窗口二' };
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(AUDIT_DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const DATA = Object.fromEntries(WIN.map((w) => [w, load(w)]));
/** 每窗的取数摘要（audit.cjs 写的 *.summary.json；首版产物没有=旧口径，提示重取） */
const SUMMARY = Object.fromEntries(WIN.map((w) => {
    const f = path.join(AUDIT_DIR, `audit-${w}.jsonl.gz.summary.json`);
    let s = null;
    try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { s = null; }
    return [w, s];
}));
for (const w of WIN) {
    const rows = DATA[w], s = SUMMARY[w];
    const ex = rows.filter((r) => r.exec);
    const pnl = ex.reduce((a, r) => a + (Number.isFinite(r.pnl) ? r.pnl : 0), 0);
    const asis = rows.reduce((o, r) => { const k = r.asis || '（无标记·首版时刻截）'; o[k] = (o[k] || 0) + 1; return o; }, {});
    console.log(`[审计数据 ${WINNAME[w]}] 目录 ${path.basename(AUDIT_DIR)}｜实验 ${s ? s.exp : '（无摘要：首版产物，买点=时刻截口径，须重取）'}｜信号 ${rows.length}｜成交 ${ex.length} 条 / ${new Set(ex.map((r) => r.a)).size} 票｜Σpnl ${pnl.toFixed(4)}${s && Number.isFinite(s.sumPnl) && Math.abs(s.sumPnl - pnl) > 1e-4 ? `（⚠与摘要 ${s.sumPnl.toFixed(4)} 不符）` : ''}｜买点定位 ${Object.entries(asis).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join('、')}`);
}
const TYPE_SHORT = {
    market_maker_regular_pit: '普通做市币', market_maker_rhythm_pit: '强势做市币', steady_trend_climb: '持续上涨', smart_money_trend_climb: '聪明钱持续上涨',
    suspected_weak_zhuang: '疑似弱庄', unfired_low_activity: '未火低活', high_activity_pullback_low: '高活跃度回调', strongbacker_solo_dance: '独舞',
    famous_holder_cold_pit: 'Famous 冷寂坑', famous_conviction_pit: 'Famous 信念坑', stall_recovery_reentry: '断流回补', downtrend_recovery_reentry: '下跌回补',
    stall_reignition_reentry: '再点火回补', normal: 'normal（丢弃）', slow_develop_early: '缓慢发育早期', activity_mid: '中活跃度', activity_burst: 'burst 涌入',
    famous_participation_pit: 'Famous 参与坑', early_liquidity_entry: '前期流动性充裕', even_liquidity_release: '流动性均匀释放', null: '（无类型）',
};
const ts = (t) => TYPE_SHORT[t] || t || '（无类型）';
const f4 = (x) => (x >= 0 ? '+' : '') + (Number.isFinite(x) ? x.toFixed(4) : 'NaN');
const f1 = (x) => (x >= 0 ? '+' : '') + (Number.isFinite(x) ? x.toFixed(1) : 'NaN');
const pct = (a, b) => (b ? (a / b * 100).toFixed(1) : '0.0') + '%';
/** 一组信号的结局汇总：n / 不同票数 / 已实现盈亏 / 事后走势 */
function summarize(rows) {
    const toks = new Set(rows.map((r) => r.a));
    const ex = rows.filter((r) => r.exec && Number.isFinite(r.pnl));
    const withOc = rows.filter((r) => r.oc && r.oc.entry && !r.oc.stale);
    const mean = (k) => (withOc.length ? withOc.reduce((s, r) => s + r.oc[k], 0) / withOc.length : NaN);
    const big = withOc.filter((r) => r.oc.max600 >= 50).length;
    const win300 = withOc.filter((r) => r.oc.ret300 > 0).length;
    return {
        n: rows.length, toks: toks.size, ex: ex.length, pnl: ex.reduce((s, r) => s + r.pnl, 0),
        ocN: withOc.length, ret300: mean('ret300'), ret600: mean('ret600'), max600: mean('max600'), min600: mean('min600'), win300, big,
        hyp300: withOc.reduce((s, r) => s + 0.2 * r.oc.ret300 / 100, 0),
        bigRows: withOc.filter((r) => r.oc.max600 >= 50).sort((a, b) => b.oc.max600 - a.oc.max600),
    };
}
/** 信号的结局类别 */
function outcome(r) {
    if (r.exec) return 'exec';
    const x = r.xr || '';
    if (/未归入任何点位类型/.test(x)) return 'drop_type';
    if (/^act_front/.test(x)) return 'af';
    if (/^factor_gate/.test(x)) return 'fp';
    if (/^bp_gate/.test(x)) return 'bp';
    if (/^cheat/.test(x)) return 'cheat';
    return 'other';
}
module.exports = { ROOT, AUDIT_DIR, WIN, WINNAME, DATA, SUMMARY, TYPE_SHORT, ts, f4, f1, pct, summarize, outcome };
