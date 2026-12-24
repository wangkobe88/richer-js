#!/usr/bin/env node
// JS 侧 Rust CLI 驱动：定位/构建 richer-cli，批量喂 `parity condition` 用例
// （stdin JSONL → stdout JSONL）与 `parity condition-bench` 基准规格。
// 零 DB 零网络；不实现任何策略语义（语义全在 richer-strategy 公共 API）。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST = path.join(ROOT, 'rust', 'Cargo.toml');
const BIN_CANDIDATES = [
    path.join(ROOT, 'rust', 'target', 'release', 'richer'),
    path.join(ROOT, 'rust', 'target', 'release', 'richer.exe'),
];
const SOURCE_DIRS = [
    path.join(ROOT, 'rust', 'crates', 'richer-cli'),
    path.join(ROOT, 'rust', 'crates', 'richer-strategy'),
    path.join(ROOT, 'rust', 'crates', 'richer-core'),
];

function cargoBin() {
    if (process.env.CARGO) return process.env.CARGO;
    const homeCargo = path.join(os.homedir(), '.cargo', 'bin', 'cargo');
    if (fs.existsSync(homeCargo)) return homeCargo;
    return 'cargo';
}

function rustcBin() {
    const c = cargoBin();
    if (path.isAbsolute(c)) {
        const rc = path.join(path.dirname(c), 'rustc');
        if (fs.existsSync(rc)) return rc;
    }
    return 'rustc';
}

function walkNewestMtime(dir) {
    let newest = 0;
    let stack = [dir];
    while (stack.length) {
        const cur = stack.pop();
        let entries;
        try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
        for (const ent of entries) {
            const p = path.join(cur, ent.name);
            if (ent.isDirectory()) {
                if (ent.name === 'target' || ent.name === 'node_modules') continue;
                stack.push(p);
            } else if (/\.(rs|toml)$/.test(ent.name)) {
                try { newest = Math.max(newest, fs.statSync(p).mtimeMs); } catch { /* ignore */ }
            }
        }
    }
    return newest;
}

function findPrebuilt() {
    for (const p of BIN_CANDIDATES) {
        if (fs.existsSync(p)) return p;
    }
    return null;
}

function needsBuild(binPath) {
    if (!binPath) return true;
    const binMtime = fs.statSync(binPath).mtimeMs;
    let newest = 0;
    for (const d of SOURCE_DIRS) newest = Math.max(newest, walkNewestMtime(d));
    if (fs.existsSync(path.join(ROOT, 'rust', 'Cargo.toml'))) {
        newest = Math.max(newest, fs.statSync(path.join(ROOT, 'rust', 'Cargo.toml')).mtimeMs);
    }
    return newest > binMtime;
}

function buildCli(opts = {}) {
    const release = opts.release !== false;
    const args = ['build', '--manifest-path', MANIFEST, '-p', 'richer-cli'];
    if (release) args.push('--release');
    const r = spawnSync(cargoBin(), args, {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 64 * 1024 * 1024,
    });
    if (r.error) throw new Error(`cargo build 失败: ${r.error.message}`);
    if (r.status !== 0) {
        throw new Error(`cargo build -p richer-cli 失败 (exit ${r.status}):\n${(r.stderr || '').slice(-4000)}`);
    }
    return release
        ? path.join(ROOT, 'rust', 'target', 'release', 'richer')
        : path.join(ROOT, 'rust', 'target', 'debug', 'richer');
}

/**
 * 解析 richer-cli 二进制路径。
 * - env RICHER_CLI_BIN 显式指定 → 直接用（绝不自动构建）
 * - 否则 release 二进制缺失/源文件更新 → cargo build --release -p richer-cli
 * - opts.noBuild=true → 只查找已有二进制，缺失则 throw
 */
function resolveCli(opts = {}) {
    if (process.env.RICHER_CLI_BIN) {
        const p = process.env.RICHER_CLI_BIN;
        if (!fs.existsSync(p)) throw new Error(`RICHER_CLI_BIN 不存在: ${p}`);
        return { bin: p, built: false, source: 'env' };
    }
    let existing = findPrebuilt();
    if (opts.noBuild) {
        if (!existing) throw new Error('未找到 richer-cli release 二进制且 --no-build 生效');
        return { bin: existing, built: false, source: 'existing' };
    }
    if (existing && !needsBuild(existing)) {
        return { bin: existing, built: false, source: 'fresh' };
    }
    const bin = buildCli({ release: opts.release !== false });
    if (!fs.existsSync(bin)) throw new Error(`构建完成但未找到二进制: ${bin}`);
    return { bin, built: true, source: 'built' };
}

function parseJsonl(stdout) {
    const lines = stdout.split('\n');
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        try {
            out.push(JSON.parse(line));
        } catch (e) {
            throw new Error(`Rust CLI stdout 第 ${i + 1} 行不是合法 JSON: ${e.message}; line=${line.slice(0, 200)}`);
        }
    }
    return out;
}

/**
 * 批量回放 `parity condition`。
 * cases: [{id, op, input}]（id 必须唯一；input 为 schemaVersion 1 编码协议形状）。
 * 返回 { byId: Map<id, {result?, error?}>, wallMs, status, stderr, records }
 */
function runConditionCases(cases, opts = {}) {
    const { bin, built } = resolveCli(opts);
    const seen = new Set();
    for (const c of cases) {
        const id = String(c.id);
        if (seen.has(id)) throw new Error(`runConditionCases: 重复 id ${id}`);
        seen.add(id);
    }
    const payload = cases.map((c) => JSON.stringify(c)).join('\n') + '\n';
    const t0 = process.hrtime.bigint();
    const r = spawnSync(bin, ['parity', 'condition'], {
        cwd: ROOT,
        input: payload,
        encoding: 'utf8',
        maxBuffer: 512 * 1024 * 1024,
    });
    const wallMs = Number(process.hrtime.bigint() - t0) / 1e6;
    if (r.error) throw new Error(`spawn ${bin} 失败: ${r.error.message}`);
    if (r.status === 2) {
        throw new Error(`richer parity condition 输入/用法错误 (exit 2): ${(r.stderr || '').trim().slice(-2000)}`);
    }
    if (r.status !== 0 && r.status !== 1) {
        throw new Error(`richer parity condition 异常退出 (exit ${r.status}): ${(r.stderr || '').trim().slice(-2000)}`);
    }
    const records = parseJsonl(r.stdout || '');
    const byId = new Map();
    for (const rec of records) {
        if (rec.id === undefined || rec.id === null) throw new Error('Rust CLI 输出缺 id 字段');
        byId.set(String(rec.id), rec);
    }
    if (byId.size !== cases.length) {
        throw new Error(`Rust CLI 输出条数不符: 期望 ${cases.length} 实得 ${byId.size}`);
    }
    for (const c of cases) {
        if (!byId.has(String(c.id))) throw new Error(`Rust CLI 输出缺用例 ${c.id}`);
    }
    return { byId, wallMs, status: r.status, stderr: r.stderr || '', records, bin, built };
}

/**
 * 运行 `parity condition-bench`：spec = {expressions:[...], frames:[{factors,knownKeys?}], iters, warmup, modes}。
 * 返回 { data, wallMs, status, stderr, bin, built }。
 */
function runConditionBench(spec, opts = {}) {
    const { bin, built } = resolveCli(opts);
    const payload = JSON.stringify(spec);
    const t0 = process.hrtime.bigint();
    const r = spawnSync(bin, ['parity', 'condition-bench'], {
        cwd: ROOT,
        input: payload,
        encoding: 'utf8',
        maxBuffer: 128 * 1024 * 1024,
    });
    const wallMs = Number(process.hrtime.bigint() - t0) / 1e6;
    if (r.error) throw new Error(`spawn ${bin} 失败: ${r.error.message}`);
    if (r.status !== 0) {
        throw new Error(`richer parity condition-bench 失败 (exit ${r.status}): ${(r.stderr || '').trim().slice(-2000)}`);
    }
    let data;
    try {
        data = JSON.parse(r.stdout || '');
    } catch (e) {
        throw new Error(`richer parity condition-bench stdout 不是合法 JSON: ${e.message}`);
    }
    return { data, wallMs, status: r.status, stderr: r.stderr || '', bin, built };
}

function rustcVersion() {
    const r = spawnSync(rustcBin(), ['--version'], { encoding: 'utf8' });
    if (r.status === 0) return (r.stdout || '').trim();
    return 'unknown';
}

module.exports = {
    ROOT,
    resolveCli,
    runConditionCases,
    runConditionBench,
    rustcVersion,
    parseJsonl,
};
