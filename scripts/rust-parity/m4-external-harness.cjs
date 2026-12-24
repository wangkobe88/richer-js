'use strict';
/**
 * M4 external-market JS oracle harness（零 DB 零网络，固定时钟 UTC）。
 *
 * 与既有 M1/M2/M3 harness 一致：所有期望由真实 JS 模块执行得出；本文件只提供 fakes/ops。
 * 复用 scripts/rust-parity/core-fixture-codec.cjs 的既有编码（$jsNumber/$jsUndefined/$jsSet/$jsMap/
 * $jsThrow/$jsBigInt），并按 M4 external-market spec r3 §7.1 在 harness 侧扩展 `$jsDecimal`：
 *   {"$jsDecimal":{"str":"<Decimal.toString()>","precision":20|60}}
 * （core-fixture-codec.cjs 不在本任务允许修改范围，扩展由本 harness 的
 *   encodeExt/decodeExt/validateEncodedExt 承载，并在 rust/fixtures/collector/external-market/index.json
 *   的 encoding.codecExtension 中明文说明；不改 core codec 文件。）
 *
 * 关键特性：
 *   - 真实 ethers 从 M4_ETHERS_DIR 或 /private/tmp/rec-work/node_modules/ethers 加载（iCloud dataless
 *     防护），并安装 Module._load 钩子让仓库内目标模块 require('ethers') 命中同一份真实 ethers。
 *   - fake clock + fake timers（确定性 setTimeout/setInterval + unref 标记）。
 *   - fake WebSocket：require.cache[require.resolve('ws')] 替换 + Module._load('ws') 兜底 +
 *     删除 require.resolve(ankr-ws-client.js) 缓存重新捕获（spec §7.2 / QA R2）。
 *   - 方法级 RPC 响应表 → ethers 兼容 provider `{getBlockNumber(), call(tx)}`（spec §7.2 / QA R3）：
 *     按 tx.to 选 ABI → Interface.parseTransaction 解码 method/args → 归一化 blockTag
 *     （undefined→'latest'，0 保留 0）→ 查方法级表 → encodeFunctionResult / throw / 缺项 fail-loud。
 *   - 独立子进程/每次 fresh require 隔离模块级缓存（QUOTE_DECIMALS 等，spec §7.2 / E8）。
 *
 * 不修改仓库任何产品 JS；所有 fakes 场景结束恢复 globals/env/require cache/Module._load。
 */

process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');
const { EventEmitter } = require('events');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const BASELINE_COMMIT = '093732b360a3301b47c136114567afcf3b8284df';
const BASELINE_COMMIT_SHORT = '093732b3';
const SPEC_REL = 'docs/rust-migration/specs/richer-collector/external-market.md';
const FIXTURE_DIR_REL = 'rust/fixtures/collector/external-market';
const DEFAULT_START_MS = 1700000000000; // 2023-11-14T22:13:20.000Z
const REAL_SET_IMMEDIATE = setImmediate;
const REAL_TIMERS = { setTimeout, clearTimeout, setInterval, clearInterval, now: Date.now };

const codec = require('./core-fixture-codec.cjs');
const { sha256, JS_NUMBER_VALUES, JS_BIGINT_RE } = codec;

// ───────────────────────────── ethers（物化副本优先） ─────────────────────────────

function loadRealEthers() {
    const cands = [];
    if (process.env.M4_ETHERS_DIR) cands.push(process.env.M4_ETHERS_DIR);
    cands.push('/private/tmp/rec-work/node_modules/ethers');
    cands.push(path.join(ROOT, 'node_modules', 'ethers'));
    for (const dir of cands) {
        try {
            const pkgPath = path.join(dir, 'package.json');
            const mainPath = path.join(dir, 'lib.commonjs', 'index.js');
            if (!fs.existsSync(pkgPath) || !fs.existsSync(mainPath)) continue;
            const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
            if (pkg.version !== '6.16.0') continue;
            return require(mainPath);
        } catch (_) { /* try next */ }
    }
    return require('ethers');
}

const realEthers = loadRealEthers();

// 安装 ethers 钩子（目标模块 require('ethers') 一律命中真实 ethers；避免 Desktop dataless）
const _origModuleLoad = Module._load;
function _ethersLoadHook(request, parent, isMain) {
    if (request === 'ethers') return realEthers;
    return _origModuleLoad.apply(this, arguments);
}
Module._load = _ethersLoadHook;

// ───────────────────────────── small utils ─────────────────────────────

function repoPath(rel) { return path.join(ROOT, rel); }
function readRepo(rel) { return fs.readFileSync(repoPath(rel), 'utf8'); }
function lc(a) { return String(a || '').toLowerCase(); }
function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v)
        && !(v instanceof Set) && !(v instanceof Map) && !(v instanceof Error);
}
function deferred() {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}
async function flushMicrotasks(rounds = 4) {
    for (let i = 0; i < rounds; i++) await new Promise((r) => REAL_SET_IMMEDIATE(r));
}
function serializeError(err) {
    const out = { name: err && err.name ? String(err.name) : 'Error', message: String(err && err.message !== undefined ? err.message : err) };
    if (err && err.code !== undefined) out.code = err.code;
    return out;
}
function throwSpecToError(spec) {
    const err = new Error(spec && spec.message !== undefined ? String(spec.message) : '');
    err.name = (spec && spec.name) || 'Error';
    if (spec && spec.code !== undefined) err.code = spec.code;
    return err;
}
function withEnvSync(vars, fn) {
    const names = Object.keys(vars || {});
    const saved = {};
    for (const k of names) {
        saved[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
        const v = vars[k];
        if (v === undefined || v === null) delete process.env[k];
        else process.env[k] = String(v);
    }
    try { return fn(); } finally {
        for (const k of names) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
    }
}
async function withEnv(vars, fn) {
    const names = Object.keys(vars || {});
    const saved = {};
    for (const k of names) {
        saved[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
        const v = vars[k];
        if (v === undefined || v === null) delete process.env[k];
        else process.env[k] = String(v);
    }
    try { return await fn(); } finally {
        for (const k of names) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
    }
}
/** 禁止外呼防线：替换 fetch / http(s).request / net.connect，触网即 throw。 */
function installNoNetworkGuard() {
    const hits = [];
    const guard = (what) => () => { hits.push(what); throw new Error(`M4 fixture: network forbidden (${what})`); };
    try { globalThis.fetch = guard('fetch'); } catch (_) { /* ignore */ }
    try {
        const http = require('http');
        const https = require('https');
        http.request = guard('http.request');
        http.get = guard('http.get');
        https.request = guard('https.request');
        https.get = guard('https.get');
    } catch (_) { /* ignore */ }
    try {
        const net = require('net');
        net.connect = guard('net.connect');
        net.createConnection = guard('net.createConnection');
    } catch (_) { /* ignore */ }
    return { hits };
}

// ───────────────────────────── codec 扩展：$jsDecimal ─────────────────────────────

const Decimal20 = require('decimal.js');
const Decimal60 = Decimal20.clone({ precision: 60 });

function isDecimalLike(v) {
    return v !== null && typeof v === 'object'
        && v.constructor && v.constructor.name === 'Decimal'
        && typeof v.toNumber === 'function' && typeof v.toFixed === 'function'
        && typeof v.toString === 'function' && typeof v.isFinite === 'function'
        && 's' in v && 'e' in v && 'd' in v;
}
function decimalPrecision(v) {
    const p = v && v.constructor ? v.constructor.precision : undefined;
    return typeof p === 'number' ? p : 20;
}
function encodeDecimalValue(v) {
    const precision = decimalPrecision(v);
    if (precision !== 20 && precision !== 60) {
        throw new Error(`encodeExt: $jsDecimal precision 仅支持 20|60，实际 ${precision}`);
    }
    return { $jsDecimal: { str: v.toString(), precision } };
}
function _convertDecimals(v, path) {
    if (isDecimalLike(v)) return encodeDecimalValue(v);
    if (v === null || typeof v !== 'object') return v;
    if (v instanceof Error) return v;
    if (Array.isArray(v)) return v.map((x, i) => _convertDecimals(x, `${path}[${i}]`));
    if (v instanceof Set) return new Set([...v].map((x, i) => _convertDecimals(x, `${path}.$jsSet[${i}]`)));
    if (v instanceof Map) {
        return new Map([...v.entries()].map(([k, val], i) => [
            _convertDecimals(k, `${path}.$jsMap[${i}][0]`),
            _convertDecimals(val, `${path}.$jsMap[${i}][1]`),
        ]));
    }
    if (isPlainObject(v)) {
        const out = {};
        for (const k of Object.keys(v)) out[k] = _convertDecimals(v[k], `${path}.${k}`);
        return out;
    }
    return v;
}
/** 扩展编码：Decimal 实例 → $jsDecimal；其余交给 core-fixture-codec.encode */
function encodeExt(value, path = '$') {
    return codec.encode(_convertDecimals(value, path), path);
}
/** 扩展解码：$jsDecimal → 对应 precision 的 Decimal 实例；其余递归处理 */
function decodeExt(value, path = '$') {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map((v, i) => decodeExt(v, `${path}[${i}]`));
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0].startsWith('$js')) {
        const k = keys[0];
        const v = value[k];
        if (k === '$jsDecimal') {
            if (!isPlainObject(v)) throw new Error(`decodeExt: 非法 $jsDecimal (${path})`);
            const ks = Object.keys(v).sort().join(',');
            if (ks !== 'precision,str') throw new Error(`decodeExt: $jsDecimal 键须为 str,precision (${path})`);
            if (typeof v.str !== 'string') throw new Error(`decodeExt: $jsDecimal.str 须为字符串 (${path})`);
            if (v.precision !== 20 && v.precision !== 60) throw new Error(`decodeExt: $jsDecimal.precision 仅支持 20|60 (${path})`);
            const D = v.precision === 60 ? Decimal60 : Decimal20;
            return new D(v.str);
        }
        if (k === '$jsSet') {
            if (!Array.isArray(v)) throw new Error(`decodeExt: $jsSet 须为数组 (${path})`);
            return new Set(v.map((x, i) => decodeExt(x, `${path}.$jsSet[${i}]`)));
        }
        if (k === '$jsMap') {
            if (!Array.isArray(v)) throw new Error(`decodeExt: $jsMap 须为数组 (${path})`);
            return new Map(v.map((pair, i) => {
                if (!Array.isArray(pair) || pair.length !== 2) throw new Error(`decodeExt: $jsMap 条目须为 [k,v] (${path}[${i}])`);
                return [decodeExt(pair[0], `${path}.$jsMap[${i}][0]`), decodeExt(pair[1], `${path}.$jsMap[${i}][1]`)];
            }));
        }
        if (k === '$jsNumber' || k === '$jsUndefined' || k === '$jsBigInt' || k === '$jsThrow') {
            return codec.decode(value, path);
        }
        throw new Error(`decodeExt: 未知编码键 ${k} (${path})`);
    }
    if (keys.some((k) => k.startsWith('$js'))) {
        throw new Error(`decodeExt: $js 编码必须单键 (${path})`);
    }
    const out = {};
    for (const k of keys) out[k] = decodeExt(value[k], `${path}.${k}`);
    return out;
}
/** 扩展校验：$jsDecimal 单键结构 + 可解析 + precision 20|60；$jsSet/$jsMap 递归校验；其余委托 core codec */
function validateEncodedExt(value, path = '$') {
    if (value === null) return;
    const t = typeof value;
    if (t === 'number') {
        if (!Number.isFinite(value)) throw new Error(`validateEncodedExt: 裸非有限数 (${path})`);
        return;
    }
    if (t === 'string' || t === 'boolean') return;
    if (t !== 'object') throw new Error(`validateEncodedExt: 非法类型 ${t} (${path})`);
    if (Array.isArray(value)) { value.forEach((v, i) => validateEncodedExt(v, `${path}[${i}]`)); return; }
    const keys = Object.keys(value);
    if (keys.some((k) => k.startsWith('$js'))) {
        if (keys.length !== 1) throw new Error(`validateEncodedExt: $js 编码必须单键 (${path})`);
        const k = keys[0];
        const v = value[k];
        if (k === '$jsDecimal') {
            if (!isPlainObject(v)) throw new Error(`validateEncodedExt: 非法 $jsDecimal (${path})`);
            const ks = Object.keys(v).sort().join(',');
            if (ks !== 'precision,str') throw new Error(`validateEncodedExt: $jsDecimal 键须为 str,precision (${path})`);
            if (typeof v.str !== 'string') throw new Error(`validateEncodedExt: $jsDecimal.str 须为字符串 (${path})`);
            if (v.precision !== 20 && v.precision !== 60) throw new Error(`validateEncodedExt: $jsDecimal.precision 仅支持 20|60 (${path})`);
            const D = v.precision === 60 ? Decimal60 : Decimal20;
            try { new D(v.str); } catch (e) { throw new Error(`validateEncodedExt: $jsDecimal.str 不可解析 ${JSON.stringify(v.str)} (${path}): ${e.message}`); }
            return;
        }
        if (k === '$jsSet') {
            if (!Array.isArray(v)) throw new Error(`validateEncodedExt: $jsSet 须为数组 (${path})`);
            v.forEach((x, i) => validateEncodedExt(x, `${path}.$jsSet[${i}]`));
            return;
        }
        if (k === '$jsMap') {
            if (!Array.isArray(v)) throw new Error(`validateEncodedExt: $jsMap 须为数组 (${path})`);
            v.forEach((pair, i) => {
                if (!Array.isArray(pair) || pair.length !== 2) throw new Error(`validateEncodedExt: $jsMap 条目须为 [k,v] (${path}[${i}])`);
                validateEncodedExt(pair[0], `${path}.$jsMap[${i}][0]`);
                validateEncodedExt(pair[1], `${path}.$jsMap[${i}][1]`);
            });
            return;
        }
        if (k === '$jsNumber' || k === '$jsUndefined' || k === '$jsBigInt' || k === '$jsThrow') {
            codec.validateEncoded(value, path);
            return;
        }
        throw new Error(`validateEncodedExt: 未知 $js 编码键 ${k} (${path})`);
    }
    for (const k of keys) validateEncodedExt(value[k], `${path}.${k}`);
}

// ───────────────────────────── 稳定序列化 / path leak ─────────────────────────────

function prettySerialize(v, indent = 0) {
    const pad = '  '.repeat(indent);
    if (v === null) return 'null';
    const t = typeof v;
    if (t !== 'object') {
        const j = JSON.stringify(v);
        if (j === undefined) throw new Error('prettySerialize: undefined 值不可序列化');
        return j;
    }
    const compact = JSON.stringify(v);
    if (compact !== undefined && compact.length <= 4500) return compact;
    if (Array.isArray(v)) {
        if (v.length === 0) return '[]';
        return '[\n' + v.map((x) => `${pad}  ${prettySerialize(x, indent + 1)}`).join(',\n') + `\n${pad}]`;
    }
    const keys = Object.keys(v);
    if (!keys.length) return '{}';
    return '{\n' + keys.map((k) => `${pad}  ${JSON.stringify(k)}: ${prettySerialize(v[k], indent + 1)}`).join(',\n') + `\n${pad}}`;
}
function serializeDoc(v) { return prettySerialize(v, 0) + '\n'; }
function assertNoPathLeak(text, label) {
    const forbidden = [ROOT, '/Users/', '/private/tmp', 'C:\\Users', 'Desktop/Codes'];
    for (const needle of forbidden) {
        if (text.includes(needle)) throw new Error(`${label}: 检测到本地路径泄漏 ${needle}`);
    }
    // /home/ 只允许 spec §7.3 明文规定的 182 远端大 fixture 路径
    const homeHits = text.match(/\/home\/[A-Za-z0-9._-]+/g) || [];
    for (const h of homeHits) {
        if (h !== '/home/ubuntu') throw new Error(`${label}: 检测到路径泄漏 ${h}`);
    }
}

// ───────────────────────────── fake clock / timers ─────────────────────────────

function createFakeRuntime(startMs = DEFAULT_START_MS) {
    let now = startMs;
    let seq = 0;
    let nextId = 1;
    const timers = new Map();
    const errors = [];
    let installed = false;

    function schedule(kind, cb, ms, args) {
        const delay = Number(ms);
        const due = now + (Number.isFinite(delay) ? Math.max(delay, 0) : 0);
        const handle = {
            id: nextId++,
            kind,
            due,
            interval: kind === 'interval' ? (Number.isFinite(delay) ? Math.max(delay, 0) : 0) : null,
            cb,
            args: args || [],
            seq: seq++,
            unrefed: false,
            unref() { this.unrefed = true; return this; },
            ref() { this.unrefed = false; return this; },
            hasRef() { return !this.unrefed; },
        };
        timers.set(handle.id, handle);
        return handle;
    }
    function clear(handleOrId) {
        if (handleOrId === null || handleOrId === undefined) return;
        const id = typeof handleOrId === 'object' ? handleOrId.id : handleOrId;
        timers.delete(id);
    }
    function install() {
        if (installed) return;
        installed = true;
        Date.now = () => now;
        global.setTimeout = (cb, ms, ...args) => schedule('timeout', cb, ms, args);
        global.clearTimeout = clear;
        global.setInterval = (cb, ms, ...args) => schedule('interval', cb, ms, args);
        global.clearInterval = clear;
    }
    function restore() {
        if (!installed) return;
        installed = false;
        Date.now = REAL_TIMERS.now;
        global.setTimeout = REAL_TIMERS.setTimeout;
        global.clearTimeout = REAL_TIMERS.clearTimeout;
        global.setInterval = REAL_TIMERS.setInterval;
        global.clearInterval = REAL_TIMERS.clearInterval;
    }
    function set(ms) { now = ms; }
    function advanceClock(ms) { now += ms; }
    function listTimers() {
        return [...timers.values()]
            .sort((a, b) => (a.due - b.due) || (a.seq - b.seq))
            .map((t) => ({
                kind: t.kind,
                due: t.due,
                ...(t.kind === 'interval' ? { interval: t.interval } : {}),
                unrefed: t.unrefed,
            }));
    }
    async function advance(ms) {
        const target = now + ms;
        let guard = 0;
        while (true) {
            let next = null;
            for (const t of timers.values()) {
                if (t.due <= target && (!next || t.due < next.due || (t.due === next.due && t.seq < next.seq))) next = t;
            }
            if (!next) break;
            if (++guard > 20000) throw new Error('fake timer guard exceeded');
            now = next.due;
            if (next.kind === 'interval') {
                const stepMs = next.interval > 0 ? next.interval : 1;
                next.due = now + stepMs;
                next.seq = seq++;
            } else {
                timers.delete(next.id);
            }
            try { next.cb(...next.args); } catch (err) { errors.push(serializeError(err)); }
            await flushMicrotasks(2);
        }
        now = target;
        await flushMicrotasks(2);
        return now;
    }
    return {
        install, restore, set, advanceClock, advance, listTimers,
        get now() { return now; },
        get errors() { return errors; },
        timers,
    };
}

// ───────────────────────────── fake WebSocket ─────────────────────────────

class FakeWebSocket {
    constructor(url) {
        this.url = url;
        this.readyState = FakeWebSocket.CONNECTING;
        this._listeners = new Map();
        this.framesSent = [];
        this.pingCount = 0;
        this.closeCalls = 0;
        this.terminateCalls = 0;
        this.removedListeners = 0;
        this.constructor.instances.push(this);
    }
    on(event, cb) {
        if (!this._listeners.has(event)) this._listeners.set(event, []);
        this._listeners.get(event).push(cb);
        return this;
    }
    once(event, cb) {
        const wrapped = (...args) => { this.removeListener(event, wrapped); cb(...args); };
        return this.on(event, wrapped);
    }
    removeListener(event, cb) {
        const arr = this._listeners.get(event);
        if (!arr) return this;
        const idx = arr.indexOf(cb);
        if (idx >= 0) { arr.splice(idx, 1); this.removedListeners++; }
        return this;
    }
    removeAllListeners(event) {
        if (event === undefined) {
            for (const arr of this._listeners.values()) this.removedListeners += arr.length;
            this._listeners.clear();
        } else {
            const arr = this._listeners.get(event) || [];
            this.removedListeners += arr.length;
            this._listeners.delete(event);
        }
        return this;
    }
    listenerCount(event) { return (this._listeners.get(event) || []).length; }
    _emit(event, ...args) {
        const arr = (this._listeners.get(event) || []).slice();
        for (const cb of arr) cb(...args);
    }
    send(str) { this.framesSent.push(String(str)); }
    ping() { this.pingCount++; }
    close() {
        this.closeCalls++;
        this.readyState = this.readyState === FakeWebSocket.CONNECTING ? FakeWebSocket.CLOSED : FakeWebSocket.CLOSING;
    }
    terminate() { this.terminateCalls++; this.readyState = FakeWebSocket.CLOSED; }
    // test drivers
    _open() { this.readyState = FakeWebSocket.OPEN; this._emit('open'); }
    _message(data) { this._emit('message', typeof data === 'string' ? Buffer.from(data, 'utf8') : data); }
    _close(code = 1006, reason = '') { this.readyState = FakeWebSocket.CLOSED; this._emit('close', code, reason); }
    _error(err) { this._emit('error', err); }
}
FakeWebSocket.CONNECTING = 0;
FakeWebSocket.OPEN = 1;
FakeWebSocket.CLOSING = 2;
FakeWebSocket.CLOSED = 3;
FakeWebSocket.instances = [];

/**
 * 安装 fake ws + 重载 ankr-ws-client.js（fresh 捕获 FakeWebSocket）。
 * 返回 { AnkrWsClient, restore }；必须 try/finally restore。
 */
function installFakeWsModule(FakeWS) {
    const wsPath = require.resolve('ws');
    const clientPath = path.resolve(ROOT, 'src/collectors/external-market/ankr-ws-client.js');
    const prevWs = require.cache[wsPath];
    const prevClient = require.cache[clientPath];
    const prevLoad = Module._load;
    require.cache[wsPath] = { id: wsPath, filename: wsPath, loaded: true, exports: FakeWS };
    Module._load = function (request, parent, isMain) {
        if (request === 'ws') return FakeWS;
        return prevLoad.apply(this, arguments);
    };
    delete require.cache[clientPath];
    let mod;
    try {
        mod = require(clientPath);
    } catch (err) {
        Module._load = prevLoad;
        if (prevWs) require.cache[wsPath] = prevWs; else delete require.cache[wsPath];
        if (prevClient) require.cache[clientPath] = prevClient; else delete require.cache[clientPath];
        throw err;
    }
    function restore() {
        Module._load = prevLoad;
        if (prevWs) require.cache[wsPath] = prevWs; else delete require.cache[wsPath];
        delete require.cache[clientPath];
        if (prevClient) require.cache[clientPath] = prevClient;
    }
    return { AnkrWsClient: mod.AnkrWsClient, restore };
}

// ───────────────────────────── 方法级 RPC → ethers provider adapter ─────────────────────────────

function normalizeArgValue(v) {
    if (typeof v === 'bigint') return v.toString();
    if (typeof v === 'number') return String(v);
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') {
        if (/^0x[0-9a-fA-F]{40}$/.test(v)) return v.toLowerCase();
        return v;
    }
    if (Array.isArray(v)) return v.map(normalizeArgValue);
    if (v && typeof v === 'object') {
        const out = {};
        for (const k of Object.keys(v)) out[k] = normalizeArgValue(v[k]);
        return out;
    }
    return v;
}
function argsEqual(a, b) {
    const na = normalizeArgValue(a);
    const nb = normalizeArgValue(b);
    return JSON.stringify(na) === JSON.stringify(nb);
}
function coerceForParamType(type, v) {
    if (typeof type !== 'string') return v;
    if (type.startsWith('uint') || type.startsWith('int')) {
        if (typeof v === 'bigint') return v;
        return BigInt(String(v));
    }
    if (type === 'bool') return Boolean(v);
    if (type === 'address' || type === 'string') return String(v);
    if (type.endsWith('[]')) {
        const inner = type.slice(0, -2);
        return Array.isArray(v) ? v.map((x) => coerceForParamType(inner, x)) : [];
    }
    if (type.startsWith('tuple')) {
        if (Array.isArray(v)) return v.map((x, i) => coerceForParamType(type, x));
        if (v && typeof v === 'object') {
            const out = {};
            for (const k of Object.keys(v)) out[k] = coerceForParamType(type, v[k]);
            return out;
        }
    }
    return v;
}
function coerceOutputs(frag, result) {
    const outputs = frag.outputs || [];
    if (!Array.isArray(result)) result = [result];
    if (outputs.length === 1 && result.length === 1) {
        return [coerceForParamType(outputs[0].type, result[0])];
    }
    return outputs.map((o, i) => coerceForParamType(o.type, result[i]));
}

/**
 * 构造 ethers 兼容 provider：{ getBlockNumber(), call(tx), calls }。
 * script: { blockNumber, blockNumberError?, pairAddresses?, poolAddresses?, abiByAddress?, responses?, defaults? }
 * responses entries: { method, args, block, result } | { method, args, block, error:{name,message,code?} }
 */
function createScriptedProvider(script, opts) {
    const abi = opts && opts.abi;
    const chain = opts && opts.chain;
    if (!abi || !chain) throw new Error('createScriptedProvider: opts.abi 与 opts.chain 必填');
    const calls = [];
    const responses = (script && script.responses) || [];
    const defaults = (script && script.defaults) || {};
    const pairSet = new Set(((script && script.pairAddresses) || []).map(lc));
    const poolSet = new Set(((script && script.poolAddresses) || []).map(lc));
    const abiByAddress = {};
    for (const [addr, name] of Object.entries((script && script.abiByAddress) || {})) abiByAddress[lc(addr)] = name;
    const ifaceCache = {};
    function ifaceForKind(kind) {
        if (!ifaceCache[kind]) ifaceCache[kind] = new realEthers.Interface(abi[kind]);
        return ifaceCache[kind];
    }
    function abiKindsFor(to) {
        const kinds = [];
        if (abiByAddress[to]) kinds.push(abiByAddress[to]);
        if (to === lc(chain.v2Factory)) kinds.push('FACTORY_V2');
        if ((chain.v3Factories || []).map(lc).includes(to)) kinds.push('FACTORY_V3');
        if (pairSet.has(to)) kinds.push('PAIR');
        if (poolSet.has(to)) kinds.push('POOL_V3');
        kinds.push('ERC20');
        return [...new Set(kinds)];
    }
    function decodeTx(tx) {
        const to = lc(tx && tx.to);
        const data = tx && tx.data;
        for (const kind of abiKindsFor(to)) {
            const iface = ifaceForKind(kind);
            let parsed;
            try { parsed = iface.parseTransaction({ data }); } catch (_) { parsed = null; }
            if (parsed) return { iface, kind, parsed };
        }
        throw new Error(`fixture provider: cannot decode calldata to=${to} data=${data}`);
    }
    function makeResult(iface, parsed, result) {
        const frag = iface.getFunction(parsed.name) || parsed.fragment;
        const coerced = coerceOutputs(frag, result);
        return iface.encodeFunctionResult(parsed.name, coerced);
    }
    const provider = {
        calls,
        getBlockNumber: async () => {
            calls.push({ to: null, method: 'getBlockNumber', args: [], block: null });
            if (script && script.blockNumberError) throw throwSpecToError(script.blockNumberError);
            return script && script.blockNumber !== undefined ? script.blockNumber : 0;
        },
        call: async (tx) => {
            const to = lc(tx && tx.to);
            const block = tx && tx.blockTag === undefined ? 'latest' : Number(tx.blockTag);
            const { iface, parsed } = decodeTx(tx);
            const method = parsed.name;
            const args = (parsed.args || []).map(normalizeArgValue);
            calls.push({ to, method, args, block });
            const hit = responses.find((r) => r.method === method
                && (!r.to || lc(r.to) === to)
                && argsEqual(r.args || [], args)
                && (r.block === block || r.block === '*'
                    || (r.block === undefined && block === 'latest')));
            if (hit) {
                if (hit.error || hit.throw) throw throwSpecToError(hit.error || hit.throw);
                return makeResult(iface, parsed, hit.result);
            }
            if (Object.prototype.hasOwnProperty.call(defaults, method)) {
                const d = defaults[method];
                if (d && typeof d === 'object' && !Array.isArray(d) && (d.error || d.throw)) {
                    throw throwSpecToError(d.error || d.throw);
                }
                return makeResult(iface, parsed, d);
            }
            throw new Error(`fixture provider: no response for ${method}(${args.join(',')}) to=${to} block=${block}`);
        },
    };
    return provider;
}

// ───────────────────────────── fakes: watcher client / logger / db ─────────────────────────────

function makeFakeWatcherClient(opts = {}) {
    const c = new EventEmitter();
    c.subs = [];
    c.removed = [];
    c.connected = false;
    c.connectCalls = 0;
    c.stopCalls = 0;
    c.connect = () => { c.connectCalls++; c.connected = true; };
    c.stop = () => { c.stopCalls++; c.connected = false; };
    c.isOpen = () => c.connected;
    c.addSubscription = async (name, params) => {
        c.subs.push({ name, params });
        if (opts.addSubscriptionError) throw throwSpecToError(opts.addSubscriptionError);
        return opts.subId || `sub-${name}`;
    };
    c.removeSubscription = (name) => { c.removed.push(name); return true; };
    return c;
}

function makeCaptureLogger(opts = {}) {
    const logs = [];
    const throwLevels = opts.throwLevels || (opts.throwLevel ? [opts.throwLevel] : []);
    const mk = (level) => (...args) => {
        logs.push({ level, args: args.map((a) => (typeof a === 'string' ? a : String(a))) });
        if (throwLevels.includes(level)) throw new Error(`logger(${level}) boom`);
    };
    return { logs, info: mk('info'), warn: mk('warn'), error: mk('error'), debug: mk('debug') };
}

function makeFakeDbClient({ rows = [], error = null, onQuery = null, filterToken = true } = {}) {
    const queries = [];
    function newQuery() {
        const state = { eq: {} };
        const q = {
            select: (cols) => { queries.push({ op: 'select', cols }); return q; },
            eq: (k, v) => { queries.push({ op: 'eq', k, v }); state.eq[k] = v; return q; },
            in: (k, v) => { queries.push({ op: 'in', k, v }); return q; },
            limit: (n) => { queries.push({ op: 'limit', n }); return q; },
            then: (resolve, reject) => {
                let data = rows;
                if (filterToken && state.eq.token_address !== undefined) {
                    const want = String(state.eq.token_address).toLowerCase();
                    data = rows.filter((r) => !r.token_address || String(r.token_address).toLowerCase() === want);
                }
                const out = error ? { data: null, error: { message: error } } : { data, error: null };
                if (onQuery) onQuery(queries.slice());
                return Promise.resolve(out).then(resolve, reject);
            },
        };
        return q;
    }
    return {
        queries,
        client: {
            from: (table) => { queries.push({ op: 'from', table }); return newQuery(); },
        },
    };
}

/** 模块缓存替换（require.cache 以 resolved path 为键；不修改产品文件） */
function withModuleStub(relPath, exportsObj, fn) {
    const resolved = require.resolve(path.isAbsolute(relPath) ? relPath : repoPath(relPath));
    const prev = require.cache[resolved];
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsObj };
    let result;
    try {
        result = fn();
    } catch (e) {
        if (prev) require.cache[resolved] = prev; else delete require.cache[resolved];
        throw e;
    }
    if (result && typeof result.then === 'function') {
        return result.finally(() => {
            if (prev) require.cache[resolved] = prev; else delete require.cache[resolved];
        });
    }
    if (prev) require.cache[resolved] = prev; else delete require.cache[resolved];
    return result;
}
function reloadRepoModule(relPath) {
    const resolved = require.resolve(repoPath(relPath));
    delete require.cache[resolved];
    return require(resolved);
}

// ───────────────────────────── 目标模块加载（fresh。所有 require 走真实源码） ─────────────────────────────

function loadChainConfigs() { return require(repoPath('src/collectors/external-market/chain-configs.js')); }
function loadSwapDecoder() { return require(repoPath('src/collectors/external-market/swap-decoder.js')); }
function loadPoolDiscoveryFresh() {
    return reloadRepoModule('src/collectors/external-market/pool-discovery.js');
}
function loadWatcherClass() {
    return require(repoPath('src/collectors/external-market-watcher.js')).ExternalMarketWatcher;
}
function loadTrailingExit() {
    return require(repoPath('src/trading-engine/core/external-trailing-exit.js'));
}
function loadEngineClass() {
    return require(repoPath('src/trading-engine/implementations/FourMemeWssTradingEngine.js')).FourMemeWssTradingEngine;
}

// ───────────────────────────── pure ops ─────────────────────────────

function runJsCallExport(input) {
    const mod = require(repoPath(input.module));
    const fn = mod[input.fn];
    if (typeof fn !== 'function') throw new Error(`js.callExport: ${input.module}.${input.fn} 不是函数`);
    const args = Array.isArray(input.args) ? input.args : [];
    const call = () => fn(...args);
    if (input.env) return withEnvSync(input.env, call);
    return call();
}
function runJsGetExports(input) {
    const mod = require(repoPath(input.module));
    const out = {};
    for (const name of input.names || []) {
        if (!(name in mod)) throw new Error(`js.getExports: ${input.module} 缺少导出 ${name}`);
        out[name] = mod[name];
    }
    return out;
}
function runDecimalSteps(input) {
    const precision = input.precision === 60 ? 60 : 20;
    const D = precision === 60 ? Decimal60 : Decimal20;
    let cur = null;
    const results = [];
    for (let i = 0; i < (input.steps || []).length; i++) {
        const step = input.steps[i];
        try {
            if (step.op === 'new') {
                const arg = Object.prototype.hasOwnProperty.call(step, 'value') ? step.value : undefined;
                cur = arg instanceof Object && isDecimalLike(arg) ? new D(arg) : new D(arg);
                results.push({ op: 'new', ok: true, value: cur });
            } else if (step.op === 'newFromCurrent') {
                const target = step.precision === 60 ? Decimal60 : Decimal20;
                cur = new target(cur);
                results.push({ op: 'newFromCurrent', ok: true, precision: step.precision, value: cur });
            } else if (step.op === 'plus' || step.op === 'minus' || step.op === 'times' || step.op === 'div' || step.op === 'pow') {
                cur = cur[step.op](step.value);
                results.push({ op: step.op, ok: true, value: cur });
            } else if (step.op === 'gte' || step.op === 'gt' || step.op === 'lte' || step.op === 'lt' || step.op === 'eq') {
                results.push({ op: step.op, ok: true, value: cur[step.op](step.value) });
            } else if (step.op === 'isZero' || step.op === 'isFinite') {
                results.push({ op: step.op, ok: true, value: cur[step.op]() });
            } else if (step.op === 'toNumber') {
                results.push({ op: step.op, ok: true, value: cur.toNumber() });
            } else if (step.op === 'toFixed') {
                results.push({ op: step.op, ok: true, value: cur.toFixed(step.places === undefined ? 0 : step.places) });
            } else if (step.op === 'toString') {
                results.push({ op: step.op, ok: true, value: cur.toString() });
            } else {
                throw new Error(`decimal.steps: 未知 step.op ${step.op}`);
            }
        } catch (err) {
            results.push({ op: step.op, ok: false, error: serializeError(err) });
            break;
        }
    }
    return { precision, results };
}
function stripCodeComments(text) {
    return text
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}
function runSourceScan(input) {
    const rawText = readRepo(input.file);
    const text = input.stripComments ? stripCodeComments(rawText) : rawText;
    const needles = input.needles || [];
    const needleHits = {};
    for (const n of needles) {
        const count = text.split(n).length - 1;
        needleHits[n] = count;
    }
    const requires = [...text.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
    return {
        file: input.file,
        bytes: Buffer.byteLength(rawText, 'utf8'),
        sha256: sha256(rawText),
        stripped: !!input.stripComments,
        needleHits,
        requires: [...new Set(requires)].sort(),
    };
}
function runT322Replay(input) {
    const cc = loadChainConfigs();
    const sd = loadSwapDecoder();
    const pool = {
        token: '0x00000000000000000000000000000000000000a1',
        quote: '0x00000000000000000000000000000000000000b2',
        token0: '0x00000000000000000000000000000000000000a1',
        token1: '0x00000000000000000000000000000000000000b2',
        decimals0: 18,
        decimals1: 18,
    };
    const D60 = sd.Decimal;
    const spot = sd.spotFromReserves(pool, 10n ** 25n, 1092950000000000000n); // token=1e7, quote=1.09295 → 1.09295e-7
    const rate = new D60(input.rateStr);
    const priceBnb = spot.times(rate);
    return {
        chain: cc.CHAINS.bsc.key,
        priceQuote: spot,
        quoteRateBnb: rate,
        priceBnb,
        priceBnbStr: priceBnb.toString(),
    };
}

// ───────────────────────────── pool-discovery ops ─────────────────────────────

function poolMakeProvider(input, cc, mods) {
    if (!input.providerScript) throw new Error('pool op 需要 input.providerScript');
    return createScriptedProvider(input.providerScript, { abi: cc.ABI, chain: cc.CHAINS.bsc });
}
function poolFakeNow(nowMs, fn) {
    if (nowMs === undefined || nowMs === null) return fn();
    const prev = Date.now;
    Date.now = () => nowMs;
    try { return fn(); } finally { Date.now = prev; }
}
function summarizeProviderCalls(calls) {
    const byMethod = {};
    for (const c of calls) {
        const m = c.method;
        if (!byMethod[m]) byMethod[m] = { count: 0, targets: [], blockTags: [], argsList: [] };
        const e = byMethod[m];
        e.count++;
        const t = c.to === null || c.to === undefined ? null : c.to;
        if (t && !e.targets.includes(t)) e.targets.push(t);
        const bt = String(c.block);
        if (!e.blockTags.includes(bt)) e.blockTags.push(bt);
        if (e.count <= 5) e.argsList.push(c.args);
    }
    return { total: calls.length, byMethod };
}
async function runPoolOp(op, input) {
    const cc = loadChainConfigs();
    const sd = loadSwapDecoder();
    const pd = loadPoolDiscoveryFresh(); // 每次 fresh reload 隔离 QUOTE_DECIMALS（spec §7.2/E8）
    const chain = cc.CHAINS.bsc;

    if (op === 'pool.constants') {
        return {
            DEFAULTS: pd.DEFAULTS,
            DEFAULTS_FROZEN: Object.isFrozen(pd.DEFAULTS),
            REASONS: pd.REASONS,
            REASONS_FROZEN: Object.isFrozen(pd.REASONS),
            ZERO: pd.ZERO,
            CHAINS_SAME_REF: pd.CHAINS === cc.CHAINS,
            exportedKeys: Object.keys(pd).sort(),
        };
    }
    if (op === 'pool.readDecimals') {
        const provider = poolMakeProvider(input, cc, { sd, pd });
        let cache = null;
        if (input.cacheSeed) cache = new Map(Object.entries(input.cacheSeed));
        const hasTag = Object.prototype.hasOwnProperty.call(input, 'blockTag');
        const first = await pd.readDecimals(provider, input.address, cache, ...(hasTag ? [input.blockTag] : []));
        let second;
        if (input.callTwice) {
            second = await pd.readDecimals(provider, input.address, cache, ...(hasTag ? [input.blockTag] : []));
        }
        return {
            first,
            ...(input.callTwice ? { second } : {}),
            cache: cache ? [...cache.entries()] : null,
            calls: provider.calls,
        };
    }
    if (op === 'pool.readV2State') {
        const provider = poolMakeProvider(input, cc, { sd, pd });
        const hasTag = Object.prototype.hasOwnProperty.call(input, 'blockTag');
        const result = await pd.readV2State(provider, input.pairAddress, ...(hasTag ? [input.blockTag] : []));
        return { result, calls: provider.calls };
    }
    if (op === 'pool.readV3State') {
        const provider = poolMakeProvider(input, cc, { sd, pd });
        const hasTag = Object.prototype.hasOwnProperty.call(input, 'blockTag');
        const result = await pd.readV3State(provider, input.poolAddress, ...(hasTag ? [input.blockTag] : []));
        return { result, calls: provider.calls };
    }
    if (op === 'pool.anchorPool') {
        const provider = poolMakeProvider(input, cc, { sd, pd });
        const pool = Object.assign({}, input.pool);
        const cache = input.cacheSeed ? new Map(Object.entries(input.cacheSeed)) : new Map();
        const hasTag = Object.prototype.hasOwnProperty.call(input, 'blockTag');
        const result = await pd.anchorPool(provider, pool, cache, ...(hasTag ? [input.blockTag] : []));
        return { pool: result, sameRef: result === pool, cache: [...cache.entries()], calls: provider.calls };
    }
    if (op === 'pool.readPoolSpot') {
        const provider = poolMakeProvider(input, cc, { sd, pd });
        const hasTag = Object.prototype.hasOwnProperty.call(input, 'blockTag');
        const result = await pd.readPoolSpot(provider, input.pool, ...(hasTag ? [input.blockTag] : []));
        return { result, calls: provider.calls };
    }
    if (op === 'pool.resolveQuoteRatePool') {
        const provider = poolMakeProvider(input, cc, { sd, pd });
        const cache = new Map();
        for (const [q, spec] of Object.entries(input.cacheSeed || {})) {
            cache.set(lc(q), { pool: { marker: spec.marker || 'seeded' }, rate: new sd.Decimal(spec.rateStr) });
        }
        const first = await pd.resolveQuoteRatePool(provider, chain, input.quote, cache);
        let second = null;
        let sameRef = null;
        let reloaded = false;
        if (input.repeatCalls && input.repeatCalls > 1) {
            second = await pd.resolveQuoteRatePool(provider, chain, input.quote, cache);
            sameRef = second === first;
        }
        if (input.reloadBetween) {
            const pd2 = loadPoolDiscoveryFresh(); // 独立重载：隔离模块级 QUOTE_DECIMALS（spec §7.2/E8）
            second = await pd2.resolveQuoteRatePool(provider, chain, input.quote, new Map());
            reloaded = true;
            sameRef = null;
        }
        return {
            first,
            ...(second !== null ? { second } : {}),
            ...(sameRef !== null ? { sameRef } : {}),
            ...(reloaded ? { reloaded } : {}),
            cacheKeys: [...cache.keys()],
            cacheSize: cache.size,
            calls: provider.calls,
        };
    }
    if (op === 'pool.resolveQuoteRateBnb') {
        const provider = poolMakeProvider(input, cc, { sd, pd });
        const cache = new Map();
        const rate = await pd.resolveQuoteRateBnb(provider, chain, input.quote, cache);
        return { rate, cacheKeys: [...cache.keys()], calls: provider.calls };
    }
    if (op === 'pool.enumerateCandidates') {
        const provider = poolMakeProvider(input, cc, { sd, pd });
        const candidates = await pd.enumerateCandidates(provider, chain, input.token, {
            isNative: !!input.isNative,
            extraQuotes: input.extraQuotes || undefined,
        });
        return { candidates, calls: provider.calls };
    }
    if (op === 'pool.discoverMainPool' || op === 'pool.discoverNativeRate') {
        const provider = poolMakeProvider(input, cc, { sd, pd });
        const o = Object.assign({}, input.options || {});
        if (o.bnbUsdStr !== undefined) { o.bnbUsd = new sd.Decimal(o.bnbUsdStr); delete o.bnbUsdStr; }
        if (o.decimalsCacheSeed) { o.decimalsCache = new Map(Object.entries(o.decimalsCacheSeed)); delete o.decimalsCacheSeed; }
        if (o.quoteRatesSeed) {
            o.quoteRates = new Map(Object.entries(o.quoteRatesSeed).map(([q, spec]) => [lc(q), { pool: { marker: spec.marker || 'seeded' }, rate: new sd.Decimal(spec.rateStr) }]));
            delete o.quoteRatesSeed;
        }
        const run = op === 'pool.discoverMainPool'
            ? () => pd.discoverMainPool(provider, chain, input.tokenAddress, o)
            : () => pd.discoverNativeRate(provider, chain, o);
        const result = (input.nowMs !== undefined && input.nowMs !== null)
            ? await withFakeNowAsync(input.nowMs, run)
            : await run();
        if (input.fullCalls === true) return { result, calls: provider.calls };
        return { result, callsSummary: summarizeProviderCalls(provider.calls) };
    }
    if (op === 'pool.createProvider') {
        const opts = input.opts || {};
        const p = pd.createProvider(input.httpUrl || 'http://127.0.0.1:8545', chain, opts);
        const pDefault = pd.createProvider(input.httpUrl || 'http://127.0.0.1:8545', chain);
        const srcText = readRepo('src/collectors/external-market/pool-discovery.js');
        const out = {
            timeoutMs: p._timeoutMs,
            connTimeout: p._getConnection().timeout,
            defaultTimeoutMs: pDefault._timeoutMs,
            defaultConnTimeout: pDefault._getConnection ? pDefault._getConnection().timeout : null,
            ctorName: p.constructor && p.constructor.name,
            ownKeyHasTimeout: Object.prototype.hasOwnProperty.call(p, '_timeoutMs'),
            sourceLocks: {
                batchMaxCount1: /batchMaxCount:\s*1/.test(srcText),
                staticNetworkTrue: /staticNetwork:\s*true/.test(srcText),
                createsTimeoutClass: /new TimedJsonRpcProvider\(/.test(srcText),
            },
            networkCalls: 'none (staticNetwork:true constructor only)',
        };
        try { if (typeof p.destroy === 'function') await p.destroy(); } catch (_) { /* ignore */ }
        try { if (typeof pDefault.destroy === 'function') await pDefault.destroy(); } catch (_) { /* ignore */ }
        return out;
    }
    throw new Error(`未知 pool op: ${op}`);
}

// ───────────────────────────── ankr-ws-client scenario ─────────────────────────────

function wsSnapshot(client, FakeWS, rt, events, pendingCalls) {
    const instances = FakeWS.instances || [];
    const last = instances[instances.length - 1] || null;
    return {
        isOpen: client ? client.isOpen() : null,
        lastMessageAt: client ? client.getLastMessageAt() : null,
        maskedUrl: client ? client.maskedUrl() : null,
        stats: client ? client.stats : null,
        events: events ? events.slice() : [],
        pendingCalls: pendingCalls ? pendingCalls.map((p) => ({ label: p.label, settled: p.settled })) : [],
        wsInstances: instances.map((w) => ({
            url: w.url,
            readyState: w.readyState,
            framesSent: w.framesSent.slice(),
            pingCount: w.pingCount,
            closeCalls: w.closeCalls,
            terminateCalls: w.terminateCalls,
            removedListeners: w.removedListeners,
            listeners: ['open', 'message', 'error', 'close'].map((ev) => [ev, w.listenerCount(ev)]),
        })),
        timers: rt ? rt.listTimers() : [],
        internal: client ? {
            pendingCount: client._pending.size,
            subs: [...client._subs.values()].map((s) => ({
                name: s.name, params: s.params, subId: s.subId, requested: s.requested, waiters: s.waiters.length,
            })),
            subById: [...client._subById.entries()],
            reconnectDelay: client._reconnectDelay,
            hasReconnectTimer: !!client._reconnectTimer,
            stopped: client._stopped,
            connectingSince: client._connectingSince,
        } : null,
        now: rt ? rt.now : null,
    };
}

async function runWsClientScenario(input) {
    class FakeWS extends FakeWebSocket {}
    FakeWS.instances = [];
    FakeWS.CONNECTING = 0; FakeWS.OPEN = 1; FakeWS.CLOSING = 2; FakeWS.CLOSED = 3;
    const rt = createFakeRuntime(input.startMs === undefined ? DEFAULT_START_MS : input.startMs);
    const fake = installFakeWsModule(FakeWS);
    rt.install();
    const events = [];
    const pendingCalls = [];
    let client = null;
    const stepOutcomes = [];
    const attachEvents = (c) => {
        const rec = (name) => (...args) => {
            events.push({
                event: name,
                args: args.map((a) => {
                    if (a instanceof Error) return serializeError(a);
                    return a;
                }),
            });
        };
        for (const ev of ['open', 'close', 'error', 'subscribed', 'subscribeError', 'notification',
            'unknownNotification', 'unknownFrame', 'heartbeatDown', 'reconnectScheduled']) {
            c.on(ev, rec(ev));
        }
    };
    try {
        for (let i = 0; i < (input.steps || []).length; i++) {
            const step = input.steps[i];
            const out = { op: step.op };
            try {
                if (step.op === 'construct') {
                    const opts = Object.assign({}, step.opts || {});
                    client = new fake.AnkrWsClient(opts);
                    attachEvents(client);
                    out.ok = true;
                    out.result = {
                        stats: Object.assign({}, client.stats),
                        maskedUrl: client.maskedUrl(),
                        isOpen: client.isOpen(),
                        lastMessageAt: client.getLastMessageAt(),
                        internal: {
                            pingMs: client._pingMs,
                            heartbeatMs: client._heartbeatMs,
                            rpcTimeoutMs: client._rpcTimeoutMs,
                            subAckMs: client._subAckMs,
                            reconnectMinMs: client._reconnectMinMs,
                            reconnectMaxMs: client._reconnectMaxMs,
                            connectTimeoutMs: client._connectTimeoutMs,
                            subscribeMethod: client._subscribeMethod,
                            unsubscribeMethod: client._unsubscribeMethod,
                            notificationMethod: client._notificationMethod,
                        },
                    };
                } else if (step.op === 'connect') {
                    client.connect();
                    await flushMicrotasks();
                    out.ok = true;
                    out.result = { wsCount: FakeWS.instances.length, isOpen: client.isOpen(), connectingSince: client._connectingSince };
                } else if (step.op === 'advance') {
                    const now = await rt.advance(step.ms);
                    out.ok = true;
                    out.result = { now, wsCount: FakeWS.instances.length, timers: rt.listTimers() };
                } else if (step.op === 'ws.emit') {
                    const ws = step.index !== undefined ? FakeWS.instances[step.index] : FakeWS.instances[FakeWS.instances.length - 1];
                    if (!ws) throw new Error('ws.emit: 无 ws 实例');
                    if (step.event === 'open') ws._open();
                    else if (step.event === 'message') ws._message(step.data);
                    else if (step.event === 'close') ws._close(step.code, step.reason === undefined ? '' : step.reason);
                    else if (step.event === 'error') ws._error(step.message !== undefined ? new Error(step.message) : (step.error || new Error('boom')));
                    else throw new Error(`ws.emit: 未知 event ${step.event}`);
                    await flushMicrotasks();
                    out.ok = true;
                    out.result = { wsCount: FakeWS.instances.length, readyState: ws.readyState, frames: ws.framesSent.length, now: rt.now };
                } else if (step.op === 'ws.setState') {
                    const ws = FakeWS.instances[FakeWS.instances.length - 1];
                    if (!ws) throw new Error('ws.setState: 无 ws 实例');
                    ws.readyState = FakeWS[step.state];
                    out.ok = true;
                    out.result = { readyState: ws.readyState };
                } else if (step.op === 'call') {
                    const method = step.method;
                    if (typeof client[method] !== 'function') throw new Error(`call: client.${method} 不是函数`);
                    const args = step.args || [];
                    const ret = client[method](...args);
                    if (step.await === false) {
                        const entry = { label: step.label || `call-${i}`, promise: ret, settled: null };
                        const p = Promise.resolve(ret).then(
                            (value) => { entry.settled = { ok: true, value: value === undefined ? null : value }; return entry.settled; },
                            (err) => { entry.settled = { ok: false, error: serializeError(err) }; return entry.settled; },
                        );
                        entry.promise = p;
                        pendingCalls.push(entry);
                        out.ok = true;
                        out.result = { started: true, label: entry.label };
                    } else {
                        const value = await ret;
                        out.ok = true;
                        out.result = value === undefined ? null : value;
                    }
                } else if (step.op === 'awaitCall') {
                    const entry = step.label !== undefined
                        ? pendingCalls.find((p) => p.label === step.label)
                        : pendingCalls[step.index === undefined ? pendingCalls.length - 1 : step.index];
                    if (!entry) throw new Error(`awaitCall: 未找到 pending call (${step.label ?? step.index})`);
                    const settled = await entry.promise;
                    if (settled.ok) { out.ok = true; out.result = settled.value; }
                    else { out.ok = false; out.error = settled.error; }
                } else if (step.op === 'snapshot') {
                    out.ok = true;
                    out.result = wsSnapshot(client, FakeWS, rt, events, pendingCalls);
                } else if (step.op === 'getField') {
                    const pathParts = String(step.path || '').split('.');
                    let v = client;
                    for (const part of pathParts) v = v == null ? undefined : v[part];
                    out.ok = true;
                    out.result = v;
                } else {
                    throw new Error(`wsclient.scenario: 未知 step.op ${step.op}`);
                }
            } catch (err) {
                out.ok = false;
                out.error = serializeError(err);
            }
            if (step.capture) out.snapshot = wsSnapshot(client, FakeWS, rt, events, pendingCalls);
            stepOutcomes.push(out);
        }
        const finalSnapshot = wsSnapshot(client, FakeWS, rt, events, pendingCalls);
        return { steps: stepOutcomes, final: finalSnapshot };
    } finally {
        rt.restore();
        fake.restore();
    }
}

// ───────────────────────────── watcher scenarios ─────────────────────────────

function watchSummary(w) {
    if (!w) return null;
    return {
        token: w.token,
        pair: w.pair,
        quote: w.quote,
        platform: w.platform,
        pool: w.pool,
        reserve0: w.reserve0,
        reserve1: w.reserve1,
        cursor: w.cursor,
        active: w.active,
        lastEmitTx: w.lastEmitTx,
        lastPriceQuote: w.lastPriceQuote,
        lastPriceBnb: w.lastPriceBnb,
        lastEventAt: w.lastEventAt,
        lastError: w.lastError,
    };
}
function watcherSnapshot(watcher, wsClient, prices, quoteRateCalls, logger, rt, provider, summaryCalls) {
    const watches = {};
    for (const [t, w] of watcher._watches.entries()) watches[t] = watchSummary(w);
    return {
        getStats: watcher.getStats(),
        watches,
        pairToToken: [...watcher._pairToToken.entries()],
        quoteRateCache: [...watcher._quoteRateCache.entries()].map(([q, v]) => ({ quote: q, rate: v.rate, atMs: v.atMs })),
        decimalsCache: [...watcher._decimalsCache.entries()],
        prices,
        client: {
            subs: wsClient.subs,
            removed: wsClient.removed,
            connectCalls: wsClient.connectCalls,
            stopCalls: wsClient.stopCalls,
            connected: wsClient.connected,
        },
        logs: logger.logs,
        quoteRateCalls,
        providerCalls: provider ? (summaryCalls ? summarizeProviderCalls(provider.calls) : provider.calls) : null,
        timers: rt.listTimers(),
        now: rt.now,
        started: watcher._started,
        stopped: watcher._stopped,
    };
}
function runWatcherCtor(input) {
    const cc = loadChainConfigs();
    const { ExternalMarketWatcher } = require(repoPath('src/collectors/external-market-watcher.js'));
    const { AnkrWsClient } = require(repoPath('src/collectors/external-market/ankr-ws-client.js'));
    const envVars = input.env && Object.prototype.hasOwnProperty.call(input.env, 'ANKR_WS_URL')
        ? { ANKR_WS_URL: input.env.ANKR_WS_URL } : {};
    return withEnvSync(envVars, () => {
        const wsClient = input.injectWsClient ? makeFakeWatcherClient() : null;
        const provider = input.injectProvider ? {
            getBlockNumber: async () => { throw new Error('dummy provider getBlockNumber unused'); },
            call: async () => { throw new Error('dummy provider call unused'); },
        } : null;
        try {
            const opts = {
                config: input.config || {},
                logger: makeCaptureLogger(),
                experimentId: input.experimentId || 'exp-ctor',
                chain: cc.CHAINS.bsc,
                onPrice: () => {},
            };
            if (wsClient) opts.wsClient = wsClient;
            if (provider) opts.provider = provider;
            const w = new ExternalMarketWatcher(opts);
            const clientKind = wsClient && w._client === wsClient ? 'injected'
                : (w._client instanceof AnkrWsClient ? 'AnkrWsClient' : 'unknown');
            const providerKind = provider && w._provider === provider ? 'injected'
                : (w._provider && w._provider.constructor ? w._provider.constructor.name : 'unknown');
            const out = {
                ok: true,
                result: {
                    clientKind,
                    providerKind,
                    hasFactoryV2: !!w._factoryV2,
                    fetchTimeoutMs: w._fetchTimeoutMs,
                    quoteRateTtlMs: w._quoteRateTtlMs,
                    pingIntervalMs: w._pingIntervalMs,
                    clientUrlMasked: w._client && typeof w._client.maskedUrl === 'function' ? w._client.maskedUrl() : null,
                    clientPingMs: w._client && w._client._pingMs !== undefined ? w._client._pingMs : null,
                    providerTimeoutMs: w._provider && w._provider._timeoutMs !== undefined ? w._provider._timeoutMs : null,
                },
            };
            if (w._provider && typeof w._provider.destroy === 'function') {
                try { const p = w._provider.destroy(); if (p && p.catch) p.catch(() => {}); } catch (_) { /* ignore */ }
            }
            return out;
        } catch (err) {
            return { ok: false, error: serializeError(err) };
        }
    });
}

async function runWatcherScenario(input) {
    const cc = loadChainConfigs();
    const sd = loadSwapDecoder();
    const { ExternalMarketWatcher } = require(repoPath('src/collectors/external-market-watcher.js'));
    const rt = createFakeRuntime(input.startMs === undefined ? DEFAULT_START_MS : input.startMs);
    const provider = createScriptedProvider(input.providerScript || { responses: [], defaults: {} }, {
        abi: cc.ABI, chain: cc.CHAINS.bsc,
    });
    const wsClient = makeFakeWatcherClient(input.wsClient || {});
    const logger = makeCaptureLogger(input.logger || {});
    const prices = [];
    const quoteRateCalls = [];
    const deferreds = [];
    const stepOutcomes = [];
    rt.install();
    try {
        const watcher = new ExternalMarketWatcher({
            config: input.config || {},
            logger,
            experimentId: input.experimentId || 'exp-em',
            chain: cc.CHAINS.bsc,
            provider,
            wsClient,
            onPrice: (evt) => prices.push(evt),
        });
        if (input.discoveryOverride === 'empty') {
            watcher._discoverV2Pair = async () => ({});
        } else if (input.discoveryOverride && typeof input.discoveryOverride === 'object' && input.discoveryOverride.error) {
            watcher._discoverV2Pair = async () => { throw throwSpecToError(input.discoveryOverride.error); };
        } else if (input.discoveryOverride && typeof input.discoveryOverride === 'object' && input.discoveryOverride.return) {
            const ret = input.discoveryOverride.return;
            watcher._discoverV2Pair = async () => ret;
        }
        if (input.readDecimalsOverride !== undefined && input.readDecimalsOverride !== null) {
            const rdo = input.readDecimalsOverride;
            watcher._readDecimals = async (address) => {
                if (typeof rdo === 'number') return rdo;
                const key = lc(address);
                if (!Object.prototype.hasOwnProperty.call(rdo, key)) throw new Error(`readDecimals override miss ${key}`);
                return rdo[key];
            };
        }
        if (input.quoteRateOverride !== undefined && input.quoteRateOverride !== null) {
            watcher._getQuoteRate = async (quote) => {
                quoteRateCalls.push({ quote: lc(quote), deferred: false });
                return new sd.Decimal(input.quoteRateOverride);
            };
        } else if (input.deferredQuoteRate) {
            watcher._getQuoteRate = async (quote) => {
                const d = deferred();
                const idx = deferreds.length;
                deferreds.push(d);
                quoteRateCalls.push({ quote: lc(quote), deferred: true, index: idx });
                return d.promise;
            };
        }
        for (let i = 0; i < (input.steps || []).length; i++) {
            const step = input.steps[i];
            const out = { op: step.op };
            try {
                if (step.op === 'start') {
                    watcher.start();
                    out.ok = true;
                    out.result = { started: watcher._started, stopClientCalls: wsClient.connectCalls };
                } else if (step.op === 'stop') {
                    watcher.stop();
                    out.ok = true;
                    out.result = {
                        stopped: watcher._stopped, started: watcher._started,
                        watchesSize: watcher._watches.size, pairToTokenSize: watcher._pairToToken.size,
                        quoteRateCacheSize: watcher._quoteRateCache.size,
                        decimalsCacheSize: watcher._decimalsCache.size,
                        stats: watcher.getStats(),
                    };
                } else if (step.op === 'watch') {
                    try {
                        const w = await watcher.watch(step.args || {});
                        await flushMicrotasks();
                        out.ok = true;
                        out.result = { watch: { pair: w.pair, quote: w.quote, platform: w.platform, active: w.active, cursor: w.cursor }, client: { subs: wsClient.subs, removed: wsClient.removed } };
                    } catch (err) {
                        await flushMicrotasks();
                        out.ok = false;
                        out.error = serializeError(err);
                        out.result = {
                            stats: watcher.getStats(),
                            watchesSize: watcher._watches.size,
                            pairToTokenSize: watcher._pairToToken.size,
                            client: { subs: wsClient.subs, removed: wsClient.removed },
                        };
                    }
                } else if (step.op === 'unwatch') {
                    const ret = watcher.unwatch(step.token);
                    out.ok = true;
                    out.result = { ret, removed: wsClient.removed.slice() };
                } else if (step.op === 'emitSubscribed') {
                    wsClient.emit('subscribed', step.name, step.subId);
                    await flushMicrotasks();
                    out.ok = true;
                    out.result = {
                        anchorCount: watcher.stats.anchorCount,
                        cursor: step.token && watcher.getWatch(step.token) ? watcher.getWatch(step.token).cursor : null,
                        logsTail: logger.logs.slice(-2),
                    };
                } else if (step.op === 'emitNotification') {
                    wsClient.emit('notification', step.name, step.log);
                    await flushMicrotasks(step.flushRounds || 4);
                    out.ok = true;
                    out.result = {
                        pricesCount: prices.length,
                        quoteRateCalls: quoteRateCalls.slice(),
                    };
                } else if (step.op === 'resolveDeferred') {
                    const d = deferreds[step.index];
                    if (!d) throw new Error(`resolveDeferred: 不存在 deferred[${step.index}]`);
                    d.resolve(new sd.Decimal(step.value));
                    await flushMicrotasks(step.flushRounds || 6);
                    out.ok = true;
                    out.result = {
                        pricesCount: prices.length,
                        quoteRateCalls: quoteRateCalls.slice(),
                    };
                } else if (step.op === 'flush') {
                    await flushMicrotasks(step.rounds || 8);
                    out.ok = true;
                    out.result = { pricesCount: prices.length, quoteRateCalls: quoteRateCalls.slice() };
                } else if (step.op === 'clientEmitError') {
                    wsClient.emit('error', new Error(step.message));
                    await flushMicrotasks();
                    out.ok = true;
                    out.result = { logsTail: logger.logs.slice(-2) };
                } else if (step.op === 'clientEmitClose') {
                    wsClient.emit('close', step.why);
                    await flushMicrotasks();
                    out.ok = true;
                    out.result = { logsTail: logger.logs.slice(-2) };
                } else if (step.op === 'setClock') {
                    rt.set(step.nowMs);
                    out.ok = true;
                    out.result = { now: rt.now };
                } else if (step.op === 'getStats') {
                    out.ok = true;
                    out.result = watcher.getStats();
                } else if (step.op === 'getWatch') {
                    out.ok = true;
                    out.result = watchSummary(watcher.getWatch(step.token));
                } else if (step.op === 'isWatching') {
                    out.ok = true;
                    out.result = watcher.isWatching(step.token);
                } else if (step.op === 'snapshot') {
                    out.ok = true;
                    out.result = watcherSnapshot(watcher, wsClient, prices, quoteRateCalls, logger, rt, provider, !!input.providerCallsSummary);
                } else {
                    throw new Error(`watcher.scenario: 未知 step.op ${step.op}`);
                }
            } catch (err) {
                out.ok = false;
                out.error = serializeError(err);
            }
            if (step.capture) out.snapshot = watcherSnapshot(watcher, wsClient, prices, quoteRateCalls, logger, rt, provider, !!input.providerCallsSummary);
            stepOutcomes.push(out);
        }
        const final = watcherSnapshot(watcher, wsClient, prices, quoteRateCalls, logger, rt, provider, !!input.providerCallsSummary);
        return { steps: stepOutcomes, final };
    } finally {
        rt.restore();
    }
}

// ───────────────────────────── engine wiring runners ─────────────────────────────

let _engineCls = null;
function engineClass() {
    if (!_engineCls) _engineCls = loadEngineClass();
    return _engineCls;
}
async function withFakeNowAsync(nowMs, fn) {
    if (nowMs === undefined || nowMs === null) return fn();
    const prev = Date.now;
    Date.now = () => nowMs;
    try { return await fn(); } finally { Date.now = prev; }
}
function mapToObj(map) {
    const o = {};
    if (!map) return o;
    for (const [k, v] of map.entries()) o[k] = v;
    return o;
}
function stateArraysToMaps(input) {
    const init = input.initial || {};
    const states = new Map();
    for (const [k, v] of Object.entries(init.states || {})) states.set(lc(k), v);
    const watchInfo = new Map();
    for (const [k, v] of Object.entries(init.watchInfo || {})) watchInfo.set(lc(k), v);
    const alerted = new Map();
    for (const [k, v] of Object.entries(init.alerted || {})) alerted.set(lc(k), v);
    const managed = new Set((init.managed || []).map(lc));
    return { managed, states, watchInfo, alerted };
}
function makeEngineStub(overrides = {}) {
    const proto = engineClass().prototype;
    const eng = Object.create(proto);
    const alerts = [];
    const emitCalls = [];
    const logger = overrides.logger || makeCaptureLogger();
    const defaults = {
        _isLive: true,
        _experimentId: 'exp-em',
        logger,
        _externalMarketWatcher: null,
        _externalMarketEnabled: false,
        _externalDrawdownSellPct: 25,
        _externalMarketRetryMs: 15000,
        _externalManagedTokens: new Set(),
        _externalTrailingStates: new Map(),
        _externalWatchInfo: new Map(),
        _externalAlerted: new Map(),
        _sellingTokens: new Set(),
        _buyingTokens: new Set(),
        _sellCooldownUntil: new Map(),
        _sellFailStreak: new Map(),
        _manualSellLocks: new Set(),
        _tokenCards: new Map(),
        _roundLedger: new Map(),
        _tokenStatusWriteChains: new Map(),
        _factorAggregator: {
            getTokenState: () => null,
            buildFactorMap: () => ({}),
            noteGraduation: () => {},
            clearBuyState: () => {},
        },
        _tokenPool: {
            getToken: () => null,
            addCompletedPair: () => {},
            markAsSold: () => {},
        },
        _getHolding: () => null,
        _getAllHoldings: () => [],
        _getBnbUsd: () => 400,
        _liveSlippagePct: 1,
        _liveMaxGasPriceGwei: 5,
        _liveMinOutRatio: 0.99,
        _dustCloseValueBnb: 0,
        dataService: { updateTokenStatus: async () => {} },
    };
    const emitResult = Object.prototype.hasOwnProperty.call(overrides, '__emitResult')
        ? overrides.__emitResult : { success: true };
    const cleanOverrides = Object.assign({}, overrides);
    delete cleanOverrides.__emitResult;
    Object.assign(eng, defaults, cleanOverrides);
    if (!Object.prototype.hasOwnProperty.call(cleanOverrides, '__alerts')) {
        eng._notifyLiveAlert = async (title, message) => { alerts.push({ title, message }); };
    }
    if (!Object.prototype.hasOwnProperty.call(cleanOverrides, '_emitSellSignal')) {
        eng._emitSellSignal = async (...args) => { emitCalls.push(args); return emitResult; };
    }
    eng.__alerts = alerts;
    eng.__emitCalls = emitCalls;
    eng.__logger = logger;
    return eng;
}
function summarizeEmitArgs(args) {
    const [token, strategy, factors, tick, sellGate, debounce] = args;
    return {
        token: token ? { token: token.token, symbol: token.symbol, status: token.status, chain: token.chain } : null,
        strategy,
        factors,
        tick: tick === undefined ? null : tick,
        sellGate: sellGate === undefined ? null : sellGate,
        debounce: debounce === undefined ? null : debounce,
    };
}
function engineSnapshot(eng, extra = {}) {
    return Object.assign({
        managed: [...eng._externalManagedTokens].sort(),
        trailingStates: mapToObj(eng._externalTrailingStates),
        watchInfo: mapToObj(eng._externalWatchInfo),
        alerted: mapToObj(eng._externalAlerted),
        watchPendingSize: eng._externalWatchPending ? eng._externalWatchPending.size : null,
        enabled: eng._externalMarketEnabled,
        watcherPresent: !!eng._externalMarketWatcher,
    }, extra);
}
function makeEngineFakeWatcher(spec = {}) {
    const state = {
        watched: new Set((spec.initiallyWatching || []).map(lc)),
        watchCalls: [],
        unwatchCalls: [],
        getWatchCalls: [],
        watchPairs: {},
        attemptIndex: 0,
    };
    const attempts = spec.watchAttempts || [];
    const wbnb = spec.wbnb || loadChainConfigs().CHAINS.bsc.wbnb;
    const watcher = {
        chain: { wbnb },
        isWatching: (t) => state.watched.has(lc(t)),
        watch: async (p) => {
            state.watchCalls.push(p);
            const a = attempts.length ? attempts[Math.min(state.attemptIndex++, attempts.length - 1)] : { pair: spec.pair || '0xpair', quote: spec.quote || wbnb, platform: p.platform };
            if (a && a.error) throw throwSpecToError(a.error);
            const w = {
                token: lc(p.token),
                pair: lc(a.pair),
                quote: lc(a.quote),
                platform: a.platform !== undefined ? a.platform : (p.platform || null),
            };
            state.watched.add(lc(p.token));
            state.watchPairs[lc(p.token)] = w;
            return w;
        },
        getWatch: (t) => {
            state.getWatchCalls.push(lc(t));
            return state.watchPairs[lc(t)] || null;
        },
        unwatch: (t) => {
            state.unwatchCalls.push(t);
            state.watched.delete(lc(t));
            delete state.watchPairs[lc(t)];
            return true;
        },
    };
    return { watcher, state };
}

async function runEngineInit(input) {
    const platforms = input.wsPlatforms || ['fourmeme'];
    const stubCalls = { construct: 0, start: 0 };
    let stubOpts = null;
    const envVars = input.env && Object.prototype.hasOwnProperty.call(input.env, 'ANKR_WS_URL')
        ? { ANKR_WS_URL: input.env.ANKR_WS_URL } : {};
    return withEnv(envVars, async () => {
        const eng = makeEngineStub({
            _isLive: input.isLive !== undefined ? input.isLive : true,
            _wsPlatforms: () => platforms,
            _mergedWsConfig: () => (Object.prototype.hasOwnProperty.call(input, 'externalMarket')
                ? { externalMarket: input.externalMarket } : {}),
        });
        const priceCalls = [];
        eng._onExternalMarketPrice = async (evt) => { priceCalls.push(evt); };
        const logs = eng.__logger.logs;
        const alerts = eng.__alerts;
        const run = () => eng._initExternalMarketWatcher();
        const mode = input.watcherMode || 'stub';
        if (mode === 'stub' || mode === 'stub-throw-ctor' || mode === 'stub-throw-start') {
            class StubWatcher {
                constructor(opts) {
                    stubCalls.construct++;
                    stubOpts = opts;
                    if (mode === 'stub-throw-ctor') throw throwSpecToError(input.stubError || { name: 'Error', message: 'stub ctor boom' });
                    this.chain = { wbnb: loadChainConfigs().CHAINS.bsc.wbnb };
                }
                start() {
                    stubCalls.start++;
                    if (mode === 'stub-throw-start') throw throwSpecToError(input.stubError || { name: 'Error', message: 'stub start boom' });
                }
                stop() {}
            }
            withModuleStub('src/collectors/external-market-watcher.js', { ExternalMarketWatcher: StubWatcher }, run);
        } else {
            // real module：仅用于缺 env 的构造失败路径（不 start，不触网）
            run();
        }
        await flushMicrotasks();
        let onPriceResult = null;
        if (input.invokeOnPrice && stubOpts && typeof stubOpts.onPrice === 'function') {
            const ret = stubOpts.onPrice(input.invokeOnPrice);
            if (ret && typeof ret.catch === 'function') {
                try { await ret; } catch (e) { onPriceResult = serializeError(e); }
            }
            await flushMicrotasks();
        }
        return {
            ok: true,
            result: {
                watcherSet: !!eng._externalMarketWatcher,
                enabled: eng._externalMarketEnabled,
                retryMs: eng._externalMarketRetryMs === undefined ? null : eng._externalMarketRetryMs,
                drawdownPct: eng._externalDrawdownSellPct,
                stubCalls,
                stubOpts: stubOpts ? {
                    config: stubOpts.config,
                    experimentId: stubOpts.experimentId,
                    hasOnPrice: typeof stubOpts.onPrice === 'function',
                } : null,
                priceCalls,
                onPriceResult,
                logs,
                alerts,
            },
        };
    });
}

async function runEngineArm(input) {
    const chainWbnb = loadChainConfigs().CHAINS.bsc.wbnb;
    const init = stateArraysToMaps(input);
    const fw = makeEngineFakeWatcher({
        wbnb: chainWbnb,
        watchAttempts: input.watchAttempts || [],
        initiallyWatching: input.initiallyWatching || [],
        pair: input.pair,
        quote: input.quote,
    });
    const token = lc(input.token);
    const eng = makeEngineStub({
        _externalMarketWatcher: input.watcherPresent === false ? null : fw.watcher,
        _externalManagedTokens: init.managed,
        _externalTrailingStates: init.states,
        _externalWatchInfo: init.watchInfo,
        _externalAlerted: init.alerted,
        _tokenPool: { getToken: (t) => ({ token: t, symbol: input.tokenSymbol || 'TOK' }) },
    });
    const optsList = input.attempts || [{}];
    const attemptsOut = [];
    for (let i = 0; i < optsList.length; i++) {
        const r = await eng._armExternalMarketWatch(token, optsList[i] || {});
        await flushMicrotasks();
        attemptsOut.push({
            result: r,
            managed: [...eng._externalManagedTokens].sort(),
            trailingStates: mapToObj(eng._externalTrailingStates),
            watchInfo: mapToObj(eng._externalWatchInfo),
            alerted: mapToObj(eng._externalAlerted),
            watchCallsCount: fw.state.watchCalls.length,
        });
    }
    let concurrent = null;
    if (input.concurrent) {
        const d = deferred();
        fw.state.watchCalls.length = 0;
        fw.state.watched.clear();
        fw.watcher.watch = async (p) => {
            fw.state.watchCalls.push(p);
            return d.promise;
        };
        const p1 = eng._armExternalMarketWatch(token, input.concurrentOpts || { quoteToken: '0xq', platform: 'flap' });
        const p2 = eng._armExternalMarketWatch(token, input.concurrentOpts || { quoteToken: '0xq', platform: 'flap' });
        await flushMicrotasks();
        const watchCallsAfterStart = fw.state.watchCalls.length;
        const w = { token, pair: input.quote ? ('0x' + '33'.repeat(20)) : ('0x' + '77'.repeat(20)), quote: '0xq', platform: 'flap' };
        d.resolve(w);
        const r1 = await p1;
        const r2 = await p2;
        concurrent = {
            watchCallsAfterStart,
            results: [r1, r2],
            watchCalls: fw.state.watchCalls,
            trailingStates: mapToObj(eng._externalTrailingStates),
            pendingSize: eng._externalWatchPending ? eng._externalWatchPending.size : null,
        };
    }
    return {
        attempts: attemptsOut,
        ...(concurrent ? { concurrent } : {}),
        watchCalls: fw.state.watchCalls,
        unwatchCalls: fw.state.unwatchCalls,
        final: engineSnapshot(eng),
        logs: eng.__logger.logs,
        alerts: eng.__alerts,
    };
}

async function runEngineDisarm(input) {
    const init = stateArraysToMaps(input);
    const chainWbnb = loadChainConfigs().CHAINS.bsc.wbnb;
    const fw = makeEngineFakeWatcher({ wbnb: chainWbnb });
    const eng = makeEngineStub({
        _externalMarketWatcher: input.watcherPresent === false ? null : {
            unwatch: (t) => { fw.state.unwatchCalls.push(t); if (input.unwatchThrows) throw new Error(input.unwatchThrows); return true; },
        },
        _externalManagedTokens: init.managed,
        _externalTrailingStates: init.states,
        _externalWatchInfo: init.watchInfo,
        _externalAlerted: init.alerted,
    });
    eng._disarmExternalMarketWatch(input.token);
    await flushMicrotasks();
    return {
        unwatchCalls: fw.state.unwatchCalls,
        snapshot: engineSnapshot(eng),
        logs: eng.__logger.logs,
        alerts: eng.__alerts,
    };
}

async function runEngineRetry(input) {
    const chainWbnb = loadChainConfigs().CHAINS.bsc.wbnb;
    const init = stateArraysToMaps(input);
    const nowMs = input.nowMs === undefined ? DEFAULT_START_MS : input.nowMs;
    const fw = makeEngineFakeWatcher({
        wbnb: chainWbnb,
        initiallyWatching: input.watching || [],
        watchAttempts: [{ pair: '0xpair', quote: '0xquote', platform: 'flap' }],
    });
    if (Object.keys(input.watchScript || {}).length) {
        fw.watcher.watch = async (p) => {
            fw.state.watchCalls.push(p);
            const a = input.watchScript[lc(p.token)];
            if (!a) throw new Error(`no watchScript for ${p.token}`);
            if (a.error) throw throwSpecToError(a.error);
            fw.state.watched.add(lc(p.token));
            const w = { token: lc(p.token), pair: lc(a.pair), quote: lc(a.quote), platform: a.platform || p.platform };
            fw.state.watchPairs[lc(p.token)] = w;
            return w;
        };
    }
    const tokens = input.tokens || {};
    const holdings = input.holdings || {};
    const eng = makeEngineStub({
        _externalMarketWatcher: input.watcherPresent === false ? null : fw.watcher,
        _externalManagedTokens: init.managed,
        _externalTrailingStates: init.states,
        _externalWatchInfo: init.watchInfo,
        _externalAlerted: init.alerted,
        _externalMarketEnabled: true,
        _isLive: true,
        _externalDrawdownSellPct: input.drawdownPct === undefined ? 25 : input.drawdownPct,
        _getHolding: (t) => holdings[lc(t)] || null,
        _tokenPool: {
            getToken: (t) => tokens[lc(t)] || { token: lc(t), symbol: 'TOK', status: 'bought', chain: 'bsc', buyPrice: 1, buyTime: nowMs - 10000 },
        },
        _getBnbUsd: () => (input.bnbUsd === undefined ? 100 : input.bnbUsd),
        _factorAggregator: { buildFactorMap: () => input.faFactors || {} },
        __emitResult: input.emitResult === undefined ? { success: false, reason: 'test-fail' } : input.emitResult,
    });
    await withFakeNowAsync(nowMs, async () => { await eng._retryExternalMarketWatcher(); await flushMicrotasks(); });
    return {
        watchCalls: fw.state.watchCalls,
        unwatchCalls: fw.state.unwatchCalls,
        emits: eng.__emitCalls.map(summarizeEmitArgs),
        snapshot: engineSnapshot(eng),
        logs: eng.__logger.logs,
        alerts: eng.__alerts,
    };
}

async function runEngineOnPrice(input) {
    const chainWbnb = loadChainConfigs().CHAINS.bsc.wbnb;
    const init = stateArraysToMaps(input);
    const nowMs = input.nowMs === undefined ? DEFAULT_START_MS : input.nowMs;
    const fw = makeEngineFakeWatcher({ wbnb: chainWbnb });
    const tokenAddr = lc(input.token || (input.evt && input.evt.tokenAddress) || '0x00000000000000000000000000000000000000a1');
    const holding = Object.prototype.hasOwnProperty.call(input, 'holding') ? input.holding : { amount: 100 };
    const tokenInfo = input.tokenInfo || { token: tokenAddr, symbol: 'TOK', status: 'bought', chain: 'bsc', buyPrice: 1, buyTime: nowMs - 10000 };
    const eng = makeEngineStub({
        _externalMarketWatcher: input.watcherPresent === false ? null : fw.watcher,
        _externalMarketEnabled: input.enabled !== undefined ? input.enabled : true,
        _isLive: input.isLive !== undefined ? input.isLive : true,
        _externalDrawdownSellPct: input.drawdownPct === undefined ? 25 : input.drawdownPct,
        _externalManagedTokens: init.managed,
        _externalTrailingStates: init.states,
        _externalWatchInfo: init.watchInfo,
        _externalAlerted: init.alerted,
        _getHolding: (t) => (lc(t) === tokenAddr ? holding : null),
        _tokenPool: { getToken: (t) => (lc(t) === tokenAddr ? tokenInfo : null) },
        _getBnbUsd: () => (input.bnbUsd === undefined ? 100 : input.bnbUsd),
        _factorAggregator: {
            buildFactorMap: () => {
                if (input.buildFactorThrows) throw new Error('FA boom');
                return input.faFactors || {};
            },
        },
        __emitResult: input.emitResult === undefined ? { success: true } : input.emitResult,
    });
    const evt = Object.assign({ tokenAddress: tokenAddr }, input.evt || {});
    await withFakeNowAsync(nowMs, async () => { await eng._onExternalMarketPrice(evt); await flushMicrotasks(); });
    return {
        emits: eng.__emitCalls.map(summarizeEmitArgs),
        unwatchCalls: fw.state.unwatchCalls,
        snapshot: engineSnapshot(eng),
        logs: eng.__logger.logs,
        alerts: eng.__alerts,
    };
}

async function runEngineTrigger(input) {
    const chainWbnb = loadChainConfigs().CHAINS.bsc.wbnb;
    const init = stateArraysToMaps(input);
    const nowMs = input.nowMs === undefined ? DEFAULT_START_MS : input.nowMs;
    const fw = makeEngineFakeWatcher({ wbnb: chainWbnb });
    const tokenAddr = lc(input.token || '0xd1ad9487454b67e8ed79124388d7e4ec994a7777');
    const holding = Object.prototype.hasOwnProperty.call(input, 'holding') ? input.holding : { amount: 100 };
    const tokenInfo = input.tokenInfo || { token: tokenAddr, symbol: 'TOK', status: 'bought', chain: 'bsc', buyPrice: 1, buyTime: nowMs - 10000 };
    const selling = new Set(input.selling ? [tokenAddr] : []);
    const buying = new Set(input.buying ? [tokenAddr] : []);
    const cooldown = new Map();
    if (input.cooldownUntil !== undefined) cooldown.set(tokenAddr, input.cooldownUntil);
    const eng = makeEngineStub({
        _externalMarketWatcher: input.watcherPresent === false ? null : fw.watcher,
        _externalMarketEnabled: input.enabled !== undefined ? input.enabled : true,
        _isLive: input.isLive !== undefined ? input.isLive : true,
        _externalDrawdownSellPct: input.drawdownPct === undefined ? 25 : input.drawdownPct,
        _externalManagedTokens: init.managed,
        _externalTrailingStates: init.states,
        _externalWatchInfo: init.watchInfo,
        _externalAlerted: init.alerted,
        _sellingTokens: selling,
        _buyingTokens: buying,
        _sellCooldownUntil: cooldown,
        _getHolding: () => holding,
        _tokenPool: { getToken: () => tokenInfo },
        _getBnbUsd: () => (input.bnbUsd === undefined ? 400 : input.bnbUsd),
        _factorAggregator: {
            buildFactorMap: () => {
                if (input.buildFactorThrows) throw new Error('FA boom');
                return input.faFactors || {};
            },
        },
        __emitResult: input.emitResult === undefined ? { success: true } : input.emitResult,
    });
    const evt = input.evt ? Object.assign({}, input.evt) : null;
    const stateArg = input.state === undefined ? (init.states.get(tokenAddr) || {}) : input.state;
    let result;
    await withFakeNowAsync(nowMs, async () => {
        result = await eng._triggerExternalTrailingExitSell(tokenAddr, evt, stateArg);
        await flushMicrotasks();
    });
    return {
        result,
        emits: eng.__emitCalls.map(summarizeEmitArgs),
        unwatchCalls: fw.state.unwatchCalls,
        snapshot: engineSnapshot(eng),
        logs: eng.__logger.logs,
        alerts: eng.__alerts,
    };
}

async function runEngineLiveGraduatedInfo(input) {
    const fakeDb = makeFakeDbClient({ rows: input.db && input.db.rows ? input.db.rows : [], error: input.db ? input.db.error : null });
    const eng = makeEngineStub({
        _factorAggregator: { getTokenState: () => (input.faState === undefined ? null : input.faState) },
    });
    const result = await withModuleStub('src/services/dbManager.js', {
        dbManager: { getClient: () => fakeDb.client },
    }, () => eng._liveGraduatedInfo(input.token));
    return { result, queries: fakeDb.queries, logs: eng.__logger.logs };
}

async function runEngineRestore(input) {
    const armCalls = [];
    const overrides = {
        _externalMarketWatcher: input.watcherPresent === false ? null : {},
        _getAllHoldings: () => (input.holdings || []).map((h) => Object.assign({}, h)),
        _tokenPool: {
            getToken: (t) => (input.tokens && input.tokens[lc(t)]) || { platform: null },
        },
        _armExternalMarketWatch: async (t, opts) => { armCalls.push({ token: lc(t), opts: opts || {} }); return true; },
    };
    if (!input.useDbStub) {
        overrides._liveGraduatedInfo = async (t) => {
            const gi = (input.giByToken || {})[lc(t)];
            if (!gi) return { graduated: false, quoteToken: null };
            if (gi.throw) throw new Error(gi.throw);
            return gi.value ? gi.value : gi;
        };
    }
    const eng = makeEngineStub(overrides);
    let dbQueries = null;
    if (input.useDbStub) {
        const fakeDb = makeFakeDbClient({ rows: input.db && input.db.rows ? input.db.rows : [], error: input.db ? input.db.error : null });
        eng._factorAggregator = {
            getTokenState: (t) => {
                const states = input.faStates || {};
                const key = lc(t);
                return Object.prototype.hasOwnProperty.call(states, key) ? states[key] : null;
            },
            buildFactorMap: () => ({}),
            noteGraduation: () => {},
            clearBuyState: () => {},
        };
        await withModuleStub('src/services/dbManager.js', {
            dbManager: { getClient: () => fakeDb.client },
        }, () => eng._registerGraduatedHoldingsForExternalMarket());
        dbQueries = fakeDb.queries;
    } else {
        await eng._registerGraduatedHoldingsForExternalMarket();
    }
    await flushMicrotasks();
    return { armCalls, logs: eng.__logger.logs, alerts: eng.__alerts, ...(dbQueries ? { dbQueries } : {}) };
}

async function runEnginePcsOptions(input) {
    const pcsSell = [];
    const innerSell = [];
    const pcsTrader = {
        sellToken: async (addr, amount, options) => {
            pcsSell.push({ addr, amount: amount.toString(), options });
            return input.sellResult || { success: false, error: 'captured' };
        },
    };
    const innerTrader = {
        sellToken: async (addr, amount, options) => {
            innerSell.push({ addr, amount: amount.toString(), options });
            return input.sellResult || { success: false, error: 'captured' };
        },
    };
    let ensureCalls = 0;
    const eng = makeEngineStub({
        _isLive: true,
        _liveSlippagePct: input.liveSlippagePct === undefined ? 1 : input.liveSlippagePct,
        _liveMaxGasPriceGwei: input.liveMaxGasPriceGwei === undefined ? 5 : input.liveMaxGasPriceGwei,
        _liveMinOutRatio: input.liveMinOutRatio === undefined ? 0.99 : input.liveMinOutRatio,
        _dustCloseValueBnb: input.dustCloseValueBnb === undefined ? 0 : input.dustCloseValueBnb,
        _getOnChainTokenBalance: async () => (input.onChainQty === undefined ? null : input.onChainQty),
        _liveGraduatedInfo: async () => Object.assign({ graduated: false, quoteToken: null }, input.gradInfo || {}),
        _getBnbUsd: () => (input.bnbUsd === undefined ? 400 : input.bnbUsd),
        _graduatedManualIntercept: () => !!input.graduatedManual,
        _getHolding: () => input.holding || { amount: input.holdingAmount ?? '1000000000000000000' },
        _liveTraderFor: () => innerTrader,
        _pcsTrader: input.graduatedManual ? null : pcsTrader,
        _ensurePcsTrader: async () => { ensureCalls++; eng._pcsTrader = pcsTrader; return pcsTrader; },
        __emitResult: { success: false, error: 'unused' },
    });
    const signal = Object.assign({
        tokenAddress: input.token || '0xd1ad9487454b67e8ed79124388d7e4ec994a7777',
        symbol: 'TOK', chain: 'bsc', price: input.signalPrice === undefined ? 1 : input.signalPrice,
    }, input.signal || {});
    const holding = input.holding || { amount: input.holdingAmount ?? '1000000000000000000', averagePurchasePrice: 1 };
    const result = await withFakeNowAsync(input.nowMs || DEFAULT_START_MS, async () =>
        eng._executeSellLive(signal, input.signalId === undefined ? 'sig-1' : input.signalId, input.metadata || {}, holding, input.sellPct === undefined ? 1 : input.sellPct, input.traderOverride || null));
    return {
        result,
        pcsSell,
        innerSell,
        ensureCalls,
        logs: eng.__logger.logs,
        alerts: eng.__alerts,
    };
}

async function runEngineSuppress(input) {
    const point = input.point;
    const TOKEN = lc(input.token || '0xd1ad9487454b67e8ed79124388d7e4ec994a7777');
    const calls = {};
    const tick = (k) => { calls[k] = (calls[k] || 0) + 1; };
    const nowMs = input.nowMs === undefined ? DEFAULT_START_MS : input.nowMs;
    if (point === 'scanBurstCooldown') {
        const eng = makeEngineStub({
            _burstCooldown: {},
            _isLive: input.isLive !== undefined ? input.isLive : true,
            _externalManagedTokens: new Set((input.managed ? [TOKEN] : [])),
            _getAllHoldings: () => [{ tokenAddress: TOKEN }],
            _tokenPool: { getToken: () => ({ token: TOKEN, status: 'bought', symbol: 'TOK' }) },
            _factorAggregator: {
                getBurstCooldownView: () => { tick('getBurstCooldownView'); return null; },
                buildFactorMap: () => { tick('buildFactorMap'); return {}; },
            },
        });
        await eng._scanBurstCooldown();
        return { point, calls, snapshot: engineSnapshot(eng), logs: eng.__logger.logs };
    }
    if (point === 'scanStalledSellLegs') {
        const eng = makeEngineStub({
            _stalledSellLegScanEnabled: true,
            _stalledScanAfterSec: 60,
            _isLive: input.isLive !== undefined ? input.isLive : true,
            _externalManagedTokens: new Set((input.managed ? [TOKEN] : [])),
            _getAllHoldings: () => [{ tokenAddress: TOKEN }],
            _tokenPool: { getToken: () => ({ token: TOKEN, status: 'bought', symbol: 'TOK' }) },
            _factorAggregator: {
                getTokenState: () => { tick('getTokenState'); return null; },
                buildFactorMap: () => { tick('buildFactorMap'); return {}; },
            },
        });
        await eng._scanStalledSellLegs();
        return { point, calls, snapshot: engineSnapshot(eng), logs: eng.__logger.logs };
    }
    if (point === 'scanHoldingsStopLoss') {
        const eng = makeEngineStub({
            _isLive: input.isLive !== undefined ? input.isLive : true,
            _sellLegScanEnabled: false,
            _externalManagedTokens: new Set((input.managed ? [TOKEN] : [])),
            _getAllHoldings: () => [{ tokenAddress: TOKEN }],
            _tokenPool: { getToken: () => ({ token: TOKEN, status: 'bought', symbol: 'TOK' }) },
            _stopLossHit: () => { tick('stopLossHit'); return null; },
            _factorAggregator: {
                buildFactorMap: () => { tick('buildFactorMap'); return {}; },
                getTokenState: () => { tick('getTokenState'); return null; },
            },
        });
        await eng._scanHoldingsStopLoss();
        return { point, calls, snapshot: engineSnapshot(eng), logs: eng.__logger.logs };
    }
    if (point === 'evaluateSellPath') {
        const eng = makeEngineStub({
            _isLive: input.isLive !== undefined ? input.isLive : true,
            _externalManagedTokens: new Set((input.managed ? [TOKEN] : [])),
            _tokenPool: { getToken: () => ({ token: TOKEN, status: 'bought', symbol: 'TOK' }) },
            _strategyEngine: { evaluate: () => { tick('evaluate'); return null; } },
            _sellConfirmDebouncer: { clear: () => tick('debouncerClear') },
        });
        const result = await eng._evaluateSellPath(TOKEN, {}, null);
        return { point, result, calls, snapshot: engineSnapshot(eng), logs: eng.__logger.logs };
    }
    if (point === 'reconfirmAndSell') {
        const eng = makeEngineStub({
            _isLive: input.isLive !== undefined ? input.isLive : true,
            _externalManagedTokens: new Set((input.managed ? [TOKEN] : [])),
            _strategyEngine: { evaluate: () => { tick('evaluate'); return null; } },
        });
        const result = await eng._reconfirmAndSell({ token: TOKEN, symbol: 'TOK', chain: 'bsc' }, {}, null);
        return { point, result, calls, snapshot: engineSnapshot(eng), logs: eng.__logger.logs };
    }
    if (point === 'emitSellSignal') {
        const cooldown = new Map();
        if (input.cooldownMs) cooldown.set(TOKEN, nowMs + input.cooldownMs);
        const eng = makeEngineStub({
            _isLive: input.isLive !== undefined ? input.isLive : true,
            _manualSellLocks: new Set(),
            _externalManagedTokens: new Set((input.managed ? [TOKEN] : [])),
            _sellCooldownUntil: cooldown,
            _tokenPool: { getToken: () => ({ token: TOKEN, status: 'bought', symbol: 'TOK', chain: 'bsc' }) },
        });
        const strategy = input.strategy || { id: 'stall', name: '断流止损' };
        delete eng._emitSellSignal; // 使用原型真实方法测接管闸（makeEngineStub 默认换成捕获桩）
        let result;
        await withFakeNowAsync(nowMs, async () => { result = await eng._emitSellSignal({ token: TOKEN, symbol: 'TOK', chain: 'bsc' }, strategy, {}, null); });
        return { point, result, calls, snapshot: engineSnapshot(eng), logs: eng.__logger.logs };
    }
    if (point === 'executeSell') {
        let holdingAmt = input.holdingAmount === undefined ? 100 : input.holdingAmount;
        const updates = [];
        const chainWbnb = loadChainConfigs().CHAINS.bsc.wbnb;
        const fw = makeEngineFakeWatcher({ wbnb: chainWbnb });
        const eng = makeEngineStub({
            _isLive: true,
            _externalMarketWatcher: fw.watcher,
            _externalManagedTokens: new Set((input.managed ? [TOKEN] : [])),
            _externalTrailingStates: new Map([[TOKEN, { peakPriceBnb: '100', lastPriceBnb: '90' }]]),
            _externalWatchInfo: new Map([[TOKEN, { quoteToken: '0xq' }]]),
            _externalAlerted: new Map([[TOKEN, 'WATCH_FAILED']]),
            _getHolding: () => ({ amount: holdingAmt }),
            _getBnbUsd: () => 400,
            _executeSellLive: async () => {
                if (input.simulateClose !== false) holdingAmt = 0;
                return Object.assign({ success: true, qtySold: 100, bnbReceived: 0.5, priceUsd: 1 }, input.sellLiveResult || {});
            },
            _tokenPool: {
                getToken: () => ({ token: TOKEN, symbol: 'TOK', chain: 'bsc', buyTime: nowMs - 1000 }),
                addCompletedPair: () => tick('addCompletedPair'),
                markAsSold: () => tick('markAsSold'),
            },
            dataService: { updateTokenStatus: async (...a) => { updates.push(a); } },
            _factorAggregator: { clearBuyState: () => tick('clearBuyState') },
        });
        let result;
        await withFakeNowAsync(nowMs, async () => {
            result = await eng._executeSell({ tokenAddress: TOKEN, symbol: 'TOK', chain: 'bsc', price: 1, sellPercentage: 1 }, 'sig-1', {}, null);
            await flushMicrotasks();
        });
        return { point, result, calls, updates, unwatchCalls: fw.state.unwatchCalls, snapshot: engineSnapshot(eng), logs: eng.__logger.logs };
    }
    throw new Error(`未知 suppression point: ${point}`);
}

async function runEngineGraduation(input) {
    const noteCalls = [];
    const armCalls = [];
    const gradSellCalls = [];
    const info = input.info || {};
    const tokenAddr = lc(info.token || input.token || '0xd1ad9487454b67e8ed79124388d7e4ec994a7777');
    const token = input.tokenInfo === null ? null : Object.assign({
        token: tokenAddr, symbol: 'TOK', status: 'bought', platform: input.tokenPlatform || 'flap',
    }, input.tokenInfo || {});
    const qty = input.qty === undefined ? 100 : input.qty;
    const eng = makeEngineStub({
        _isLive: input.isLive !== undefined ? input.isLive : true,
        _wsPlatforms: () => input.wsPlatforms || ['fourmeme'],
        _externalMarketWatcher: input.watcherPresent === false ? null : {},
        _externalMarketEnabled: input.watcherPresent !== false,
        _tokenPool: { getToken: () => token },
        _getHolding: () => (qty > 0 ? { amount: qty } : null),
        _factorAggregator: { noteGraduation: (inf) => noteCalls.push(inf) },
        _armExternalMarketWatch: async (t, opts) => { armCalls.push({ token: lc(t), opts: opts || {} }); return true; },
        _emitGraduationSell: async (tok, inf) => { gradSellCalls.push({ token: tok, info: inf }); },
    });
    eng._handleGraduation(info);
    await flushMicrotasks();
    return {
        noteCalls,
        armCalls,
        gradSellCalls,
        alerts: eng.__alerts,
        logs: eng.__logger.logs,
        snapshot: engineSnapshot(eng),
    };
}

async function runEngineOp(op, input) {
    if (op === 'engine.config') {
        const cfg = JSON.parse(readRepo('config/default.json'));
        return {
            fourmemeWs: cfg.fourmemeWs && cfg.fourmemeWs.externalMarket,
            flapWs: cfg.flapWs && cfg.flapWs.externalMarket,
        };
    }
    if (op === 'engine.init') return runEngineInit(input);
    if (op === 'engine.arm') return runEngineArm(input);
    if (op === 'engine.disarm') return runEngineDisarm(input);
    if (op === 'engine.retry') return runEngineRetry(input);
    if (op === 'engine.onPrice') return runEngineOnPrice(input);
    if (op === 'engine.trigger') return runEngineTrigger(input);
    if (op === 'engine.liveGraduatedInfo') return runEngineLiveGraduatedInfo(input);
    if (op === 'engine.restore') return runEngineRestore(input);
    if (op === 'engine.pcsOptions') return runEnginePcsOptions(input);
    if (op === 'engine.suppress') return runEngineSuppress(input);
    if (op === 'engine.graduation') return runEngineGraduation(input);
    throw new Error(`未知 engine op: ${op}`);
}

module.exports = {
    ROOT, BASELINE_COMMIT, BASELINE_COMMIT_SHORT, SPEC_REL, FIXTURE_DIR_REL, DEFAULT_START_MS,
    codec, encodeExt, decodeExt, validateEncodedExt, encodeDecimalValue, decodeDecimal: (str, precision = 20) => new (precision === 60 ? Decimal60 : Decimal20)(str),
    isDecimalLike, decimalPrecision, Decimal20, Decimal60,
    sha256, repoPath, readRepo, lc, isPlainObject, deferred, flushMicrotasks,
    serializeError, throwSpecToError, withEnvSync, withEnv, installNoNetworkGuard,
    prettySerialize, serializeDoc, assertNoPathLeak,
    createFakeRuntime, FakeWebSocket, installFakeWsModule,
    createScriptedProvider, normalizeArgValue, argsEqual,
    makeFakeWatcherClient, makeCaptureLogger, makeFakeDbClient,
    withModuleStub, reloadRepoModule,
    realEthers, Module,
    loadChainConfigs, loadSwapDecoder, loadPoolDiscoveryFresh, loadWatcherClass, loadTrailingExit, loadEngineClass,
    runJsCallExport, runJsGetExports, runDecimalSteps, runSourceScan, runT322Replay,
    runPoolOp, runWsClientScenario, runWatcherCtor, runWatcherScenario, runEngineOp,
};
