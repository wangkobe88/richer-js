#!/usr/bin/env node
// Build a small evidence summary for the 182 real-window JS↔Rust parity run
// from the exported compare JSONs + run logs. Run inside the 182 worktree
// after exports/compares (paths fixed to /home/ubuntu/m2parity-out).
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = process.env.M2PARITY_OUT || '/home/ubuntu/m2parity-out';
const ROOT = process.cwd();
const files = [
    'cmp-exact-js-relwarm.json', 'cmp-diag-js-relwarm.json',
    'cmp-exact-js-relfrozen.json', 'cmp-diag-js-relfrozen.json',
    'cmp-exact-warm-frozen.json', 'cmp-diag-warm-frozen.json',
];
const out = {
    targetCommit: 'b0da6d05c4ea369183352554f1461a4499062318',
    window: { start: '2026-12-23T00:00:00Z', end: '2026-12-24T04:40:00Z', hours: 28.67 },
    experiments: {
        jsWarm: '23460660-e661-40e8-ba1a-1bf57357c3de',
        rustWarm: 'a714ff92-549f-40b2-8ed4-1b3fde520c04',
        rustFrozen: 'e4b81b8c-aab0-49eb-9e9f-ddcac101e019',
        debugAborted: '37c2b5a4-1be1-4a97-a983-fef58702feed',
        debugFrozenUnused: '68e158d9-6495-4f09-af49-c94edb7a44a3',
    },
    compares: {},
};
function groupsOf(j) {
    const g = {};
    for (const d of j.diffs || []) {
        const p = String(d.path || '').replace(/\[js#\d+\/rust#\d+\]/g, '[]').replace(/\[\d+\]/g, '[*]');
        const k = `${p} | ${d.reason}`;
        g[k] = (g[k] || 0) + 1;
    }
    return g;
}
for (const f of files) {
    const j = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
    out.compares[f] = {
        equal: j.equal,
        diffCount: j.diffCount,
        shown: j.shown,
        relations: j.sections.relations,
        ignoredHits: j.ignored.hits,
        rows: Object.fromEntries(Object.entries(j.sections.rows).map(([k, v]) => [k, {
            js: v.js, rust: v.rust, matched: v.matched, missing: v.missing, extra: v.extra,
        }])),
        diffGroups: groupsOf(j),
    };
}
const exactFullPath = path.join(DIR, 'cmp-exact-full-js-relwarm.json');
if (fs.existsSync(exactFullPath)) {
    const j = JSON.parse(fs.readFileSync(exactFullPath, 'utf8'));
    out.compares['cmp-exact-full-js-relwarm.json'] = {
        equal: j.equal, diffCount: j.diffCount, shown: j.shown, diffGroups: groupsOf(j),
    };
}
function logLines(file, needle) {
    const p = path.join(ROOT, file);
    if (!fs.existsSync(p)) return [];
    return fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.includes(needle)).map((l) => l.trim());
}
function countLines(file, needle) {
    const p = path.join(ROOT, file);
    if (!fs.existsSync(p)) return null;
    return fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.includes(needle)).length;
}
out.integrityLogs = {};
for (const [name, file] of [
    ['jsWarm', 'logs/m2parity-js-run.out'],
    ['rustWarm', 'logs/m2parity-rust-relwarm-run.out'],
    ['rustFrozen', 'logs/m2parity-rust-relfrozen-run.out'],
]) {
    out.integrityLogs[name] = {
        file,
        ERROR: countLines(file, '[ERROR]'),
        WRITE_FAIL: countLines(file, '落库失败'),
        GATE_EXC: countLines(file, '因子门异常'),
        replayLine: logLines(file, '回放完成，耗时').pop() || null,
        statsLine: logLines(file, '收益统计已写入').pop() || null,
    };
}
function milestones(file) {
    const p = path.join(ROOT, file);
    const out = {};
    for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
        const m = line.match(/回放进度: (\d+)\/\d+.*信号=(\d+) 交易=(\d+)/);
        if (m) out[Number(m[1])] = [Number(m[2]), Number(m[3])];
    }
    return out;
}
const ms = {
    js: milestones('logs/m2parity-js-run.out'),
    warm: milestones('logs/m2parity-rust-relwarm-run.out'),
    frozen: milestones('logs/m2parity-rust-relfrozen-run.out'),
};
function milestoneCmp(a, b) {
    const common = Object.keys(a).filter((k) => k in b).map(Number).sort((x, y) => x - y);
    const diffs = common.filter((k) => a[k][0] !== b[k][0] || a[k][1] !== b[k][1]);
    return { common: common.length, diffs: diffs.length };
}
out.milestoneParity = {
    js_vs_warm: milestoneCmp(ms.js, ms.warm),
    js_vs_frozen: milestoneCmp(ms.js, ms.frozen),
    warm_vs_frozen: milestoneCmp(ms.warm, ms.frozen),
};
out.frozenLoadLines = logLines('logs/m2parity-rust-relfrozen-run.out', 'frozen').slice(0, 10);
out.warmLoadLines = logLines('logs/m2parity-rust-relwarm-run.out', '装载锚定')
    .concat(logLines('logs/m2parity-rust-relwarm-run.out', 'stale'))
    .slice(0, 10);
const outPath = path.join(DIR, 'evidence-summary.json');
fs.writeFileSync(outPath, JSON.stringify(out, null, 1));
console.log(JSON.stringify({ ok: true, outPath, bytes: fs.statSync(outPath).size }));
