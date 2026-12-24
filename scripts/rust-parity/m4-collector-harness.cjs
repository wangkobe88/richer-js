'use strict';
/**
 * M4 collector-core（FM/FL/SR/RE/WR/BF）JS oracle fixture harness（零 DB 零网络）。
 *
 * 设计约定（与 M1/M2/M3 harness 一致，代码复用既有 scripts/rust-parity/core-fixture-codec.cjs）：
 *   - 所有期望均来自真实 JS 模块执行；本文件只提供 fakes/ops，不手写/推算期望。
 *   - 每个场景在沙箱内运行：Module._load 拦截 ws/ethers/dbManager/latency-trace/BlockchainConfig/dotenv，
 *     假 Date.now / setTimeout / setInterval / setImmediate，假 WebSocket / JsonRpcProvider / Contract /
 *     Supabase client / TokenPool / FactorAggregator。
 *   - 不修改仓库里任何产品 JS；场景结束恢复 globals、env、Module._load 与 require 缓存。
 *   - 值编码统一 core-fixture-codec（$jsNumber/$jsUndefined/$jsSet/$jsMap/$jsThrow/$jsBigInt），
 *     不自造 $nonFinite/$bigint（见 index.json 的 encodingNote）。
 *   - 场景 ops 采用 spec §13.3 op 词表；每个 expectId 的 op 结果由 recorder 写入 fixture.expect。
 *   - 无真墙钟/无真实网络：未匹配到 canned 规则的 RPC 调用直接 throw（fail-loud）。
 */

process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const BASELINE_COMMIT = '093732b3';
const SPEC_REL = 'docs/rust-migration/specs/richer-collector/collector-core.md';
const DEFAULT_START_MS = 1760000000000;

const codec = require('./core-fixture-codec.cjs');
const { encode, decode, validateEncoded } = codec;
const sha256Hex = codec.sha256;

// 真实 ethers（在安装 Module._load 钩子前加载；保留 AbiCoder/id/formatEther 等真实现）
// 本机 Desktop 可能处于 iCloud dataless 态（读取会阻塞）：允许显式 M4_ETHERS_DIR 或已物化同版本副本回退，
// 不改仓库 node_modules；常规机器直接 require('ethers')。
function loadRealEthers() {
    const cands = [];
    if (process.env.M4_ETHERS_DIR) cands.push(process.env.M4_ETHERS_DIR);
    cands.push('/private/tmp/rec-work/node_modules/ethers');
    for (const dir of cands) {
        try {
            const pkgPath = path.join(dir, 'package.json');
            const mainPath = path.join(dir, 'lib.commonjs/index.js');
            if (!fs.existsSync(pkgPath) || !fs.existsSync(mainPath)) continue;
            const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
            if (pkg.version !== '6.16.0') continue;
            return require(mainPath);
        } catch (_) { /* try next */ }
    }
    return require('ethers');
}
const realEthers = loadRealEthers();

const { compareJson } = require('./compare.cjs');

// ───────────── 小工具 ─────────────

function cloneJS(v) {
    if (v === undefined) return undefined;
    return decode(encode(v));
}

function canonical(v) {
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === 'object') {
        const out = {};
        for (const k of Object.keys(v).sort()) out[k] = canonical(v[k]);
        return out;
    }
    return v;
}

function canonicalString(v) {
    return JSON.stringify(canonical(v));
}

function deepEqualJS(a, b) {
    if (a === b) return true;
    if (typeof a !== typeof b) return false;
    if (typeof a === 'bigint') return a === b;
    if (typeof a === 'number') {
        if (Number.isNaN(a) && Number.isNaN(b)) return true;
        if (Object.is(a, -0) || Object.is(b, -0)) return Object.is(a, b);
        return a === b;
    }
    if (a === null || b === null || a === undefined || b === undefined) return a === b;
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) if (!deepEqualJS(a[i], b[i])) return false;
        return true;
    }
    if (a instanceof Map && b instanceof Map) {
        if (a.size !== b.size) return false;
        const ea = [...a.entries()], eb = [...b.entries()];
        for (let i = 0; i < ea.length; i++) {
            if (!deepEqualJS(ea[i][0], eb[i][0]) || !deepEqualJS(ea[i][1], eb[i][1])) return false;
        }
        return true;
    }
    if (a instanceof Set && b instanceof Set) {
        if (a.size !== b.size) return false;
        const ea = [...a], eb = [...b];
        for (let i = 0; i < ea.length; i++) if (!deepEqualJS(ea[i], eb[i])) return false;
        return true;
    }
    if (a instanceof Error || b instanceof Error) {
        return a instanceof Error && b instanceof Error && a.name === b.name && a.message === b.message;
    }
    if (typeof a === 'object') {
        const ka = Object.keys(a), kb = Object.keys(b);
        if (ka.length !== kb.length) return false;
        for (const k of ka) {
            if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
            if (!deepEqualJS(a[k], b[k])) return false;
        }
        return true;
    }
    return false;
}

function fmtNum(v) {
    if (typeof v === 'bigint') return `${v}n`;
    if (Object.is(v, -0)) return '-0';
    try { return JSON.stringify(v); } catch { return String(v); }
}

function matchValue(actual, expected) {
    if (expected === undefined) return true;
    return deepEqualJS(actual, expected);
}

function parseAbiFunctionNames(abi) {
    const names = [];
    if (!Array.isArray(abi)) return names;
    for (const item of abi) {
        const s = typeof item === 'string' ? item : (item && item.type === 'function' ? `${item.name}(` : '');
        const m = /function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(s) || /^([A-Za-z_$][\w$]*)\s*\(/.exec(s);
        if (m) names.push(m[1]);
    }
    return names;
}

function hostOf(url) {
    try { return new URL(url).host; } catch { return 'unknown'; }
}

function makeStdLogger(logs, extra = {}) {
    const push = (level) => (...args) => {
        // JS logger 约定：(expId, tag, message, ...data)；只捕获 tag/message（避免 stats 对象重复膨胀）
        let tag = '';
        let msg = '';
        if (typeof args[1] === 'string') tag = args[1];
        if (args.length >= 3) {
            msg = typeof args[2] === 'string' ? args[2] : (() => {
                try { return JSON.stringify(args[2], (k, v) => (typeof v === 'bigint' ? `${v}n` : v)); }
                catch (_) { return String(args[2]); }
            })();
        } else if (typeof args[0] === 'string') {
            msg = args[0];
        }
        logs.push({ level, tag, msg });
    };
    return {
        logs,
        info: push('info'),
        warn: push('warn'),
        error: push('error'),
        debug: push('debug'),
        log: push('info'),
        setExperimentId() { /* noop */ },
        ...extra,
    };
}

// ───────────── FakeScheduler（虚拟时钟 + 定时器 + immediate） ─────────────

class FakeScheduler {
    constructor(startMs = DEFAULT_START_MS) {
        this.now = startMs;
        this.seq = 0;
        this.timers = new Map();
        this.immediates = [];
        this.events = [];
        this.errors = [];
        this._installed = false;
        this._orig = null;
        this._realSetImmediate = global.setImmediate;
    }

    install() {
        if (this._installed) return;
        this._orig = {
            now: Date.now,
            setTimeout: global.setTimeout,
            clearTimeout: global.clearTimeout,
            setInterval: global.setInterval,
            clearInterval: global.clearInterval,
            setImmediate: global.setImmediate,
            clearImmediate: global.clearImmediate,
        };
        this._realSetImmediate = this._orig.setImmediate;
        Date.now = () => this.now;
        global.setTimeout = (cb, ms) => this._schedule('timeout', cb, ms, 0);
        global.clearTimeout = (h) => this._clear(h);
        global.setInterval = (cb, ms) => this._schedule('interval', cb, ms, ms);
        global.clearInterval = (h) => this._clear(h);
        global.setImmediate = (cb) => this._scheduleImmediate(cb);
        global.clearImmediate = (h) => this._clearImmediate(h);
        this._installed = true;
    }

    restore() {
        if (!this._installed) return;
        Date.now = this._orig.now;
        global.setTimeout = this._orig.setTimeout;
        global.clearTimeout = this._orig.clearTimeout;
        global.setInterval = this._orig.setInterval;
        global.clearInterval = this._orig.clearInterval;
        global.setImmediate = this._orig.setImmediate;
        global.clearImmediate = this._orig.clearImmediate;
        this._installed = false;
    }

    _normDelay(ms) {
        let d;
        if (ms === undefined || ms === null) d = 0;
        else if (typeof ms === 'number') d = ms;
        else d = Number(ms);
        if (Number.isNaN(d) || d === -Infinity) d = 0;
        if (d < 0) d = 0;
        return d;
    }

    _schedule(kind, cb, ms, interval) {
        const id = ++this.seq;
        const delay = this._normDelay(ms);
        const due = delay === Infinity ? Infinity : this.now + delay;
        const handle = { __fakeTimer: true, id, unref() { return this; }, ref() { return this; } };
        const timer = { id, kind, cb, delayMs: delay, intervalMs: interval, dueMs: due, handle, cleared: false };
        this.timers.set(id, timer);
        this.events.push({ event: 'schedule', id, kind, delayMs: delay, dueMs: due });
        return handle;
    }

    _clear(handle) {
        const id = typeof handle === 'object' && handle ? handle.id : handle;
        const t = this.timers.get(id);
        if (!t) return;
        t.cleared = true;
        this.timers.delete(id);
        this.events.push({ event: 'clear', id, kind: t.kind, dueMs: t.dueMs });
    }

    _scheduleImmediate(cb) {
        const id = ++this.seq;
        const handle = { __fakeImmediate: true, id };
        this.immediates.push({ id, cb, handle, cancelled: false, ran: false });
        this.events.push({ event: 'schedule', id, kind: 'immediate', delayMs: 0, dueMs: this.now });
        return handle;
    }

    _clearImmediate(handle) {
        const id = typeof handle === 'object' && handle ? handle.id : handle;
        for (const im of this.immediates) if (im.id === id) im.cancelled = true;
    }

    earliestDue() {
        let best = null;
        for (const t of this.timers.values()) {
            if (t.cleared) continue;
            if (t.dueMs === Infinity) continue;
            if (!best || t.dueMs < best.dueMs || (t.dueMs === best.dueMs && t.id < best.id)) best = t;
        }
        return best;
    }

    fire(timer) {
        if (!timer || timer.cleared) return;
        if (timer.kind === 'interval') {
            timer.dueMs = timer.dueMs + (timer.intervalMs > 0 ? timer.intervalMs : 1);
            // interval 保持活性；本次触发先记录
            this.events.push({ event: 'fire', id: timer.id, kind: 'interval', atMs: this.now });
            try { timer.cb(); } catch (err) { this.errors.push({ id: timer.id, kind: 'interval', name: err && err.name, message: err && err.message }); }
            return;
        }
        this.timers.delete(timer.id);
        this.events.push({ event: 'fire', id: timer.id, kind: 'timeout', atMs: this.now });
        try { timer.cb(); } catch (err) { this.errors.push({ id: timer.id, kind: 'timeout', name: err && err.name, message: err && err.message }); }
    }

    flushImmediates() {
        let guard = 0;
        while (this.immediates.length > 0) {
            const batch = this.immediates;
            this.immediates = [];
            for (const im of batch) {
                if (im.cancelled || im.ran) continue;
                im.ran = true;
                this.events.push({ event: 'fire', id: im.id, kind: 'immediate', atMs: this.now });
                try { im.cb(); } catch (err) { this.errors.push({ id: im.id, kind: 'immediate', name: err && err.name, message: err && err.message }); }
            }
            if (++guard > 10000) throw new Error('FakeScheduler flushImmediates guard');
        }
    }

    snapshot() {
        const active = [...this.timers.values()]
            .filter((t) => !t.cleared)
            .sort((a, b) => a.id - b.id)
            .map((t) => ({ id: t.id, kind: t.kind, dueMs: t.dueMs, delayMs: t.delayMs }));
        return { now: this.now, active, events: this.events.slice(), errors: this.errors.slice() };
    }
}

// ───────────── FakeChain（RPC rules / Contract / Provider / 路由） ─────────────

class FakeProvider {
    constructor(chain, url, network, options) {
        this._chain = chain;
        this.url = url;
        this.network = network;
        this.options = options;
        this._idx = chain.registerProvider(url, network, options);
        this.connection = { url };
        this.destroyed = false;
    }

    send(method, params) {
        return this._chain.dispatch({
            kind: 'provider', channel: 'send', method, params: params || [], provider: this, url: this.url, urlIndex: this._idx,
        });
    }

    getTransaction(txHash) {
        return this._chain.dispatch({
            kind: 'provider', channel: 'getTransaction', method: 'getTransaction', params: [txHash], provider: this, url: this.url, urlIndex: this._idx,
        });
    }

    getBlockNumber() {
        return this._chain.dispatch({
            kind: 'provider', channel: 'getBlockNumber', method: 'getBlockNumber', params: [], provider: this, url: this.url, urlIndex: this._idx,
        });
    }

    getLogs(filter) {
        return this._chain.dispatch({
            kind: 'provider', channel: 'getLogs', method: 'getLogs', params: [filter], provider: this, url: this.url, urlIndex: this._idx,
        });
    }

    getBlock(blockNumber) {
        return this._chain.dispatch({
            kind: 'provider', channel: 'getBlock', method: 'getBlock', params: [blockNumber], provider: this, url: this.url, urlIndex: this._idx,
        });
    }

    call(tx) {
        return this._chain.dispatch({
            kind: 'provider', channel: 'call', method: 'eth_call', params: [tx], provider: this, url: this.url, urlIndex: this._idx,
        });
    }

    destroy() {
        this.destroyed = true;
        this._chain.destroyedProviders.push(this._idx);
    }
}

class FakeContract {
    constructor(chain, address, abi, provider) {
        this._chain = chain;
        this.address = address;
        this.abi = abi;
        this.provider = provider;
        this._fns = parseAbiFunctionNames(abi);
        this._target = undefined;
        return new Proxy(this, {
            get(target, prop) {
                if (prop in target) return target[prop];
                if (typeof prop === 'string' && target._fns.includes(prop)) {
                    return (...args) => target._chain.dispatch({
                        kind: 'contract',
                        channel: prop,
                        method: prop,
                        to: String(target.address || '').toLowerCase(),
                        address: target.address,
                        args,
                        provider: target.provider,
                        url: target.provider && target.provider.url,
                        urlIndex: target.provider && target.provider._idx,
                    });
                }
                return target[prop];
            },
        });
    }
}

class FakeChain {
    constructor(sandbox) {
        this.sb = sandbox;
        this.rules = [];
        this.seq = 0;
        this.calls = [];
        this.providers = [];
        this.contracts = [];
        this.destroyedProviders = [];
        this.deferreds = new Map();
        this.wssRules = [];
        this.wssDeferreds = new Map();
    }

    registerProvider(url, network, options) {
        const idx = this.providers.length;
        this.providers.push({ idx, url, network, options });
        return idx;
    }

    addRule(rule) {
        const r = {
            id: ++this.seq,
            match: rule.match || {},
            response: rule.response,
            error: rule.error,
            sequence: Array.isArray(rule.sequence) ? rule.sequence.slice() : null,
            times: rule.times,
            used: 0,
            defer: rule.defer,
            maxUses: rule.maxUses,
        };
        this.rules.push(r);
        return r.id;
    }

    _ruleMatches(rule, call) {
        const m = rule.match || {};
        if (m.method !== undefined && m.method !== call.method) return false;
        if (m.to !== undefined && String(m.to).toLowerCase() !== String(call.to || '').toLowerCase()) return false;
        if (m.urlIndex !== undefined && m.urlIndex !== call.urlIndex) return false;
        if (m.urlContains !== undefined && !String(call.url || '').includes(m.urlContains)) return false;
        if (m.args !== undefined && !deepEqualJS(call.args || [], m.args)) return false;
        if (m.params !== undefined && !deepEqualJS(call.params || [], m.params)) return false;
        if (m.arg0 !== undefined) {
            const a0 = call.kind === 'contract' ? (call.args || [])[0] : (call.params || [])[0];
            if (!deepEqualJS(a0, m.arg0)) return false;
        }
        if (m.blockNumber !== undefined) {
            if (call.method === 'getBlock') {
                if (Number(call.params[0]) !== Number(m.blockNumber)) return false;
            } else if (call.method === 'eth_getBlockByNumber') {
                const p0 = call.params[0];
                const n = typeof p0 === 'string' && p0.startsWith('0x') ? parseInt(p0, 16) : Number(p0);
                if (n !== Number(m.blockNumber)) return false;
            } else return false;
        }
        if (m.fromBlock !== undefined || m.toBlock !== undefined) {
            const f = call.params && call.params[0];
            if (!f || typeof f !== 'object') return false;
            if (m.fromBlock !== undefined && Number(f.fromBlock) !== Number(m.fromBlock)) return false;
            if (m.toBlock !== undefined && Number(f.toBlock) !== Number(m.toBlock)) return false;
        }
        if (m.txHash !== undefined) {
            const p0 = call.params && call.params[0];
            if (String(p0).toLowerCase() !== String(m.txHash).toLowerCase()) return false;
        }
        return true;
    }

    _pickEntry(rule) {
        if (rule.sequence) {
            const idx = Math.min(Math.max(0, rule.used - 1), rule.sequence.length - 1);
            return rule.sequence[idx];
        }
        return { response: rule.response, error: rule.error, defer: rule.defer };
    }

    _handleEntry(entry) {
        if (entry && entry.defer !== undefined) {
            const key = entry.defer;
            if (!this.deferreds.has(key)) {
                let resolve, reject;
                const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
                this.deferreds.set(key, { promise, resolve, reject });
            }
            return this.deferreds.get(key).promise;
        }
        if (entry && entry.error !== undefined) {
            const e = entry.error;
            const err = new Error(typeof e === 'string' ? e : (e && e.message ? e.message : JSON.stringify(e)));
            if (e && typeof e === 'object' && e.name) err.name = e.name;
            if (e && typeof e === 'object' && e.code !== undefined) err.code = e.code;
            return Promise.reject(err);
        }
        return Promise.resolve(entry ? entry.response : undefined);
    }

    dispatch(call) {
        this.calls.push({
            kind: call.kind,
            channel: call.channel,
            method: call.method,
            to: call.to,
            args: cloneJS(call.args),
            params: cloneJS(call.params),
            urlIndex: call.urlIndex,
            urlHost: hostOf(call.url),
        });
        let rule = null;
        for (const r of this.rules) {
            if (r.times !== undefined && r.used >= r.times) continue;
            if (r.maxUses !== undefined && r.used >= r.maxUses) continue;
            if (this._ruleMatches(r, call)) { rule = r; break; }
        }
        if (!rule) {
            return Promise.reject(new Error(`[fake-chain] 未匹配 RPC 规则: ${call.kind}.${call.method}${call.to ? ` to=${call.to}` : ''}`));
        }
        rule.used++;
        const entry = this._pickEntry(rule);
        return this._handleEntry(entry);
    }

    resolveDeferred(key, value) {
        const d = this.deferreds.get(key);
        if (!d) throw new Error(`rpc_resolve: 未找到 deferred ${key}`);
        this.deferreds.delete(key);
        d.resolve(value);
    }

    rejectDeferred(key, error) {
        const d = this.deferreds.get(key);
        if (!d) throw new Error(`rpc_reject: 未找到 deferred ${key}`);
        this.deferreds.delete(key);
        d.reject(error instanceof Error ? error : new Error(error && error.message ? error.message : String(error)));
    }

    addWssRule(rule) {
        const r = {
            id: ++this.seq,
            match: rule.match || {},
            response: rule.response,
            error: rule.error,
            delayMs: rule.delayMs,
            sequence: Array.isArray(rule.sequence) ? rule.sequence.slice() : null,
            defer: rule.defer,
            used: 0,
        };
        this.wssRules.push(r);
        return r.id;
    }

    _wssRuleMatches(rule, req) {
        const m = rule.match || {};
        if (m.method !== undefined && m.method !== req.method) return false;
        if (m.params !== undefined && !deepEqualJS(req.params || [], m.params)) return false;
        if (m.arg0 !== undefined && !deepEqualJS((req.params || [])[0], m.arg0)) return false;
        return true;
    }

    findWssEntry(req) {
        for (const r of this.wssRules) {
            if (this._wssRuleMatches(r, req)) {
                r.used++;
                if (r.sequence) return r.sequence[Math.min(r.used - 1, r.sequence.length - 1)];
                return { response: r.response, error: r.error, delayMs: r.delayMs, defer: r.defer };
            }
        }
        return null;
    }

    wssResolve(key, value, error) {
        const d = this.wssDeferreds.get(key);
        if (!d) throw new Error(`wss_release: 未找到 deferred ${key}`);
        this.wssDeferreds.delete(key);
        if (error !== undefined) d.reject(error instanceof Error ? error : new Error(String(error)));
        else d.resolve(value);
    }

    pendingDeferredKeys() {
        return [...this.deferreds.keys()].sort();
    }
}

// ───────────── FakeDb（supabase 链式查询 + 写入记录） ─────────────

class FakeQueryBuilder {
    constructor(db, table) {
        this.db = db;
        this.table = table;
        this._op = 'select';
        this._columns = null;
        this._filters = [];
        this._order = null;
        this._limit = null;
        this._rows = null;
        this._opts = null;
    }
    select(cols) { this._op = 'select'; this._columns = cols || '*'; return this; }
    insert(rows) { this._op = 'insert'; this._rows = Array.isArray(rows) ? rows : [rows]; return this; }
    upsert(rows, opts) { this._op = 'upsert'; this._rows = Array.isArray(rows) ? rows : [rows]; this._opts = opts || null; return this; }
    eq(col, val) { this._filters.push({ type: 'eq', col, val }); return this; }
    in(col, vals) { this._filters.push({ type: 'in', col, vals }); return this; }
    gt(col, val) { this._filters.push({ type: 'gt', col, val }); return this; }
    order(col, opts) { this._order = { col, ascending: opts ? !!opts.ascending : true }; return this; }
    limit(n) { this._limit = n; return this; }
    then(resolve, reject) {
        Promise.resolve().then(() => this._exec()).then(resolve, reject);
    }
    catch(reject) { return this.then(undefined, reject); }
    _exec() { return this.db.exec(this); }
}

class FakeDb {
    constructor() {
        this.tables = new Map();
        this.nextId = 1;
        this.writes = [];
        this.queries = [];
        this.failTables = new Map();
        this.insertRules = [];
        this.upsertRules = [];
        this.selectCanned = [];
        this.client = { from: (table) => new FakeQueryBuilder(this, table) };
    }

    ensureTable(table) {
        if (!this.tables.has(table)) this.tables.set(table, []);
        return this.tables.get(table);
    }

    seed(table, rows) {
        const arr = this.ensureTable(table);
        for (const r of rows) {
            const row = cloneJS(r);
            if (row && typeof row === 'object' && row.id === undefined) row.id = this.nextId++;
            else if (row && typeof row === 'object' && typeof row.id === 'number' && row.id >= this.nextId) this.nextId = row.id + 1;
            arr.push(row);
        }
    }

    _matchCanned(builder) {
        for (const c of this.selectCanned) {
            if (c.table !== builder.table) continue;
            if (c.times !== undefined && c.used >= c.times) continue;
            let ok = true;
            if (c.filters) {
                for (const [col, val] of Object.entries(c.filters)) {
                    const eqF = builder._filters.find((f) => f.type === 'eq' && f.col === col);
                    if (!eqF || !deepEqualJS(eqF.val, val)) { ok = false; break; }
                    if (c.inFilters) {
                        for (const [icol, ival] of Object.entries(c.inFilters)) {
                            const inF = builder._filters.find((f) => f.type === 'in' && f.col === icol);
                            if (!inF || !deepEqualJS(inF.vals, ival)) { ok = false; break; }
                        }
                    }
                }
            }
            if (!ok) continue;
            c.used++;
            return c;
        }
        return null;
    }

    _nextError(rules, op, table, rows) {
        // rules: [{error, times?, matchRows?}|{error:null}]；matchRows={field,equals} 命中任一行才生效
        for (const r of rules) {
            if (r.table !== table && r.table !== '*') continue;
            if (r.op && r.op !== op) continue;
            if (r.times !== undefined && r.used >= r.times) continue;
            if (r.matchRows) {
                const mr = r.matchRows;
                const hit = Array.isArray(rows) && rows.some((row) => row && (
                    mr.equals !== undefined ? deepEqualJS(row[mr.field], mr.equals)
                        : mr.notEquals !== undefined ? !deepEqualJS(row[mr.field], mr.notEquals)
                            : row[mr.field] !== undefined
                ));
                if (!hit) continue;
            }
            r.used++;
            return r.error;
        }
        return undefined;
    }

    exec(builder) {
        const table = builder.table;
        const filters = builder._filters.map((f) => ({ ...f, vals: f.type === 'in' ? cloneJS(f.vals) : undefined }));
        const queryRec = {
            table,
            op: builder._op,
            columns: builder._columns,
            filters,
            order: builder._order,
            limit: builder._limit,
            opts: cloneJS(builder._opts),
        };
        this.queries.push(queryRec);
        const failTable = this.failTables.get(table) || this.failTables.get('*');
        if (failTable) return { data: null, error: cloneJS(failTable) };

        if (builder._op === 'insert' || builder._op === 'upsert') {
            const rules = builder._op === 'insert' ? this.insertRules : this.upsertRules;
            let err = this._nextError(rules, builder._op, table, builder._rows);
            if (err === undefined && builder._op === 'insert') err = this._nextError(this.insertRules, 'insert', '*', builder._rows);
            if (err === undefined && builder._op === 'upsert') err = this._nextError(this.upsertRules, 'upsert', '*', builder._rows);
            if (err !== undefined && err !== null) {
                const error = typeof err === 'string' ? { message: err } : cloneJS(err);
                this.writes.push({ table, op: builder._op, opts: cloneJS(builder._opts), rows: cloneJS(builder._rows), error: cloneJS(error), ok: false });
                return { data: null, error };
            }
            const rows = cloneJS(builder._rows);
            const arr = this.ensureTable(table);
            for (const r of rows) {
                if (r && typeof r === 'object' && r.id === undefined) r.id = this.nextId++;
                if (builder._op === 'upsert') {
                    const conflict = (builder._opts && builder._opts.onConflict) ? String(builder._opts.onConflict).split(',').map((s) => s.trim()) : [];
                    const existingIdx = conflict.length ? arr.findIndex((x) => conflict.every((k) => deepEqualJS(x[k], r[k]))) : -1;
                    if (existingIdx >= 0) {
                        if (!(builder._opts && builder._opts.ignoreDuplicates)) arr[existingIdx] = r;
                    } else arr.push(r);
                } else arr.push(r);
            }
            this.writes.push({ table, op: builder._op, opts: cloneJS(builder._opts), rows, ok: true });
            return { data: null, error: null };
        }

        // select
        const canned = this._matchCanned(builder);
        if (canned) {
            if (canned.error) return { data: null, error: cloneJS(canned.error) };
            return { data: cloneJS(canned.rows || []), error: null };
        }
        let rows = this.ensureTable(table).slice();
        for (const f of builder._filters) {
            if (f.type === 'eq') rows = rows.filter((r) => r && deepEqualJS(r[f.col], f.val));
            else if (f.type === 'in') rows = rows.filter((r) => r && f.vals.some((v) => deepEqualJS(r[f.col], v)));
            else if (f.type === 'gt') rows = rows.filter((r) => r && r[f.col] > f.val);
        }
        if (builder._order) {
            const { col, ascending } = builder._order;
            rows.sort((a, b) => {
                let va = a ? a[col] : undefined, vb = b ? b[col] : undefined;
                if (col === 'block_time') {
                    va = va == null ? null : new Date(va).getTime();
                    vb = vb == null ? null : new Date(vb).getTime();
                }
                if (va === vb) return 0;
                if (va === null || va === undefined) return 1;
                if (vb === null || vb === undefined) return -1;
                return (va > vb ? 1 : -1) * (ascending ? 1 : -1);
            });
        }
        if (builder._limit !== null && builder._limit !== undefined) rows = rows.slice(0, builder._limit);
        if (builder._columns && builder._columns !== '*') {
            const cols = String(builder._columns).split(',').map((s) => s.trim()).filter(Boolean);
            rows = rows.map((r) => {
                const o = {};
                for (const c of cols) o[c] = r[c];
                return o;
            });
        }
        return { data: cloneJS(rows), error: null };
    }
}

// ───────────── Fake TokenPool / FactorAggregator / Latency ─────────────

class FakeTokenPool {
    constructor(config = {}) {
        this.tokens = new Map();
        this.calls = { getToken: [], addToken: [], updatePrice: [] };
        for (const t of (config.existing || [])) this.tokens.set(String(t).toLowerCase(), { token: t });
    }
    getToken(token, chain) {
        this.calls.getToken.push({ args: [token, chain] });
        const k = String(token).toLowerCase();
        return this.tokens.has(k) ? this.tokens.get(k) : null;
    }
    addToken(info) {
        this.calls.addToken.push({ args: [cloneJS(info)] });
        const k = String(info.token).toLowerCase();
        if (this.tokens.has(k)) return false;
        this.tokens.set(k, cloneJS(info));
        return true;
    }
    updatePrice(token, chain, priceUsd, receivedAt, extra) {
        this.calls.updatePrice.push({ args: [token, chain, priceUsd, receivedAt, cloneJS(extra)] });
    }
}

class FakeFA {
    constructor(config = {}) {
        this.cfg = config;
        this.calls = {
            registerToken: [],
            processTick: [],
            applyWalletTick: [],
            setLaunchPriceBnb: [],
            noteGraduation: [],
        };
        this._state = new Set();
        this._processCount = 0;
        this._outlierTokens = new Set((config.outlierTokens || []).map((t) => String(t).toLowerCase()));
        this._outlierSeq = Array.isArray(config.outlierSeq) ? config.outlierSeq.slice() : null;
        this._priceAccepted = config.priceAccepted !== undefined ? config.priceAccepted : true;
        this._throwOnApply = config.throwOnApply === true;
        this._throwOnApplyMsg = config.throwOnApplyMsg || '[FA] applyWalletTick: token 无 state——价格段必须先行';
    }
    registerToken(token, info) {
        this.calls.registerToken.push({ args: [token, cloneJS(info)] });
        this._state.add(String(token).toLowerCase());
    }
    processTick(tick, opts) {
        this.calls.processTick.push({ args: [cloneJS(tick)], opts: cloneJS(opts || {}) });
        const key = String(tick.token_address).toLowerCase();
        this._state.add(key);
        let priceOutlier = false;
        if (this._outlierSeq) {
            const v = this._outlierSeq[Math.min(this._processCount, this._outlierSeq.length - 1)];
            this._processCount++;
            priceOutlier = !!v;
        } else if (this._outlierTokens.has(key)) {
            priceOutlier = true;
        }
        if (this.cfg.hooks && typeof this.cfg.hooks.onProcessTick === 'function') this.cfg.hooks.onProcessTick(tick);
        return { priceOutlier, priceAccepted: this._priceAccepted && !priceOutlier, factors: this.cfg.factors || {} };
    }
    applyWalletTick(tick, opts) {
        this.calls.applyWalletTick.push({ args: [cloneJS(tick)], opts: cloneJS(opts || {}) });
        if (this._throwOnApply) throw new Error(this._throwOnApplyMsg);
        const key = String(tick.token_address).toLowerCase();
        if (!this._state.has(key)) {
            throw new Error(`[FA] applyWalletTick: token ${tick.token_address} 无 state——价格段必须先行`);
        }
        if (this.cfg.hooks && typeof this.cfg.hooks.onApplyWalletTick === 'function') this.cfg.hooks.onApplyWalletTick(tick, opts);
        return { factors: this.cfg.factors || {} };
    }
    setLaunchPriceBnb(token, p0) {
        this.calls.setLaunchPriceBnb.push({ args: [token, p0] });
    }
    noteGraduation(info) {
        this.calls.noteGraduation.push({ args: [cloneJS(info)] });
    }
}

class FakeLatency {
    constructor() {
        this.notes = [];
        this.other = [];
    }
    noteTick(token, meta) {
        this.notes.push({ token, meta: cloneJS(meta) });
    }
    noteFactorUpdated() {}
    begin() { return null; }
    mark() {}
    markActive() {}
    attachSignalId() {}
    finish() { return null; }
}

// ───────────── Fake WebSocket ─────────────

function makeFakeWebSocketClass(sandbox) {
    return class FakeWebSocket {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        constructor(url) {
            this.url = url;
            this.readyState = FakeWebSocket.CONNECTING;
            this._listeners = new Map();
            this.sentFrames = [];
            this.pings = 0;
            this.closedBy = null;
            this._idx = sandbox.wsInstances.length;
            sandbox.wsInstances.push(this);
            sandbox.chain && sandbox.onWsCreated && sandbox.onWsCreated(this);
        }
        on(event, cb) {
            if (!this._listeners.has(event)) this._listeners.set(event, []);
            this._listeners.get(event).push(cb);
            return this;
        }
        off(event, cb) {
            const arr = this._listeners.get(event);
            if (arr) this._listeners.set(event, arr.filter((x) => x !== cb));
            return this;
        }
        removeListener(event, cb) { return this.off(event, cb); }
        removeAllListeners() { this._listeners.clear(); return this; }
        listenerCount(event) { return (this._listeners.get(event) || []).length; }
        emitLocal(event, ...args) {
            const arr = (this._listeners.get(event) || []).slice();
            for (const cb of arr) cb(...args);
        }
        send(data, cb) {
            this.sentFrames.push(String(data));
            const sb = sandbox;
            if (cb) cb();
            sb._onWsSend(this, String(data));
        }
        ping() { this.pings++; }
        terminate() {
            this.closedBy = 'terminate';
            this.readyState = FakeWebSocket.CLOSED;
            this.emitLocal('close', 1006, Buffer.from('terminated'));
        }
        close(code = 1000, reason = '') {
            this.closedBy = 'close';
            this.readyState = FakeWebSocket.CLOSED;
            this.emitLocal('close', code, Buffer.from(String(reason || '')));
        }
        peerOpen() {
            this.readyState = FakeWebSocket.OPEN;
            this.emitLocal('open');
        }
        peerMessage(raw) {
            const data = Buffer.isBuffer(raw) ? raw : Buffer.from(typeof raw === 'string' ? raw : JSON.stringify(raw), 'utf8');
            this.emitLocal('message', data);
        }
        peerError(msg) {
            this.emitLocal('error', new Error(msg || 'fake ws error'));
        }
        peerClose(code = 1006, reason = '') {
            this.readyState = FakeWebSocket.CLOSED;
            this.emitLocal('close', code, Buffer.from(String(reason || '')));
        }
    };
}

// ───────────── Sandbox ─────────────

class Sandbox {
    constructor(startMs = DEFAULT_START_MS) {
        this.startMs = startMs;
        this.scheduler = new FakeScheduler(startMs);
        this.logs = [];
        this.callbacks = [];
        this.collectors = [];
        this.collectorMeta = [];
        this.resolvers = [];
        this.resolver = null;
        this.writer = null;
        this.chain = new FakeChain(this);
        this.db = new FakeDb();
        this.latency = new FakeLatency();
        this.hooks = [];
        this.stopLog = [];
        this.wsInstances = [];
        this.extra = {};
        this.lastPullTokenTicks = null;
        this.resolverPushed = [];
        this.ringPushedRefs = new Map(); // token -> Map(txHash -> rowRef)
        this.backfillCalls = [];
        this.backfillCallbacks = [];
        this.hookOrder = [];
        this.unhandled = [];
        this._installed = false;
        this._origLoad = null;
        this._savedEnv = null;
        this._origExit = null;
        this._cliCaptured = null;
        this._faByCollector = new Map();
        this._unhandledHandler = null;
        this._wssPending = new Map();
    }

    async install() {
        if (this._installed) return;
        this._savedEnv = {
            ANKR_WS_URL: process.env.ANKR_WS_URL,
            ANKR_API_KEY: process.env.ANKR_API_KEY,
        };
        delete process.env.ANKR_WS_URL;
        delete process.env.ANKR_API_KEY;
        this.scheduler.install();

        this._origLoad = Module._load;
        const sb = this;
        const logger = makeStdLogger(this.logs);
        this.logger = logger;
        const FakeJsonRpcProvider = class FakeJsonRpcProvider extends FakeProvider {
            constructor(url, network, options) { super(sb.chain, url, network, options); }
        };
        const FakeEthersContract = class FakeEthersContract extends FakeContract {
            constructor(address, abi, provider) { super(sb.chain, address, abi, provider); }
        };
        const nsTarget = realEthers.ethers || realEthers;
        const nsWrapper = new Proxy(nsTarget, {
            get(target, prop) {
                if (prop === 'JsonRpcProvider') return FakeJsonRpcProvider;
                if (prop === 'Contract') return FakeEthersContract;
                const v = target[prop];
                return v !== undefined ? v : realEthers[prop];
            },
        });
        const ethersWrapper = new Proxy(realEthers, {
            get(target, prop) {
                if (prop === 'ethers') return nsWrapper;
                if (prop === 'JsonRpcProvider') return FakeJsonRpcProvider;
                if (prop === 'Contract') return FakeEthersContract;
                return target[prop];
            },
        });
        const FakeWS = makeFakeWebSocketClass(this);
        this.FakeWebSocket = FakeWS;
        const fakeDbManager = { getClient: () => sb.db.client, isInitialized: true, client: sb.db.client };
        this.fakeDbManager = fakeDbManager;
        const fakeBlockchain = {
            BlockchainConfig: { CHAIN_CONFIGS: { bsc: { network: { rpcUrl: 'https://bsc-dataseed1.binance.org/' } } } },
        };
        this.fakeBlockchain = fakeBlockchain;
        const fakeDotenv = { config: () => ({ parsed: {} }) };

        Module._load = function patchedLoad(request, parent, isMain) {
            if (request === 'ws') return FakeWS;
            if (request === 'ethers') return ethersWrapper;
            if (request === 'dotenv') return fakeDotenv;
            if (request.endsWith('services/dbManager') || request.endsWith('services/dbManager.js')) return { dbManager: fakeDbManager };
            if (request.endsWith('trading-engine/core/latency-trace') || request.endsWith('trading-engine/core/latency-trace.js')) return sb.latency;
            if (request.endsWith('utils/BlockchainConfig') || request.endsWith('utils/BlockchainConfig.js')) return fakeBlockchain;
            return sb._origLoad.apply(this, arguments);
        };
        this._ethersWrapper = ethersWrapper;

        // 清缓存保证每次场景加载全新模块实例（不污染其它 fixture/仓库）
        const targetRels = [
            'src/collectors/fourmeme-ankr-ws-collector.js',
            'src/collectors/flap-ankr-ws-collector.js',
            'src/collectors/sender-resolver.js',
            'src/collectors/router-events.js',
            'src/collectors/wss-event-writer.js',
            'src/collectors/token-create-backfill.js',
        ];
        for (const rel of targetRels) {
            try { delete require.cache[require.resolve(path.join(ROOT, rel))]; } catch (_) { /* ignore */ }
        }

        this._unhandledHandler = (reason) => {
            const msg = reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason);
            this.unhandled.push(msg);
        };
        process.on('unhandledRejection', this._unhandledHandler);
        this._installed = true;
    }

    async cleanup() {
        if (!this._installed) return;
        try { process.removeListener('unhandledRejection', this._unhandledHandler); } catch (_) { /* ignore */ }
        try { Module._load = this._origLoad; } catch (_) { /* ignore */ }
        this.scheduler.restore();
        if (this._savedEnv) {
            for (const [k, v] of Object.entries(this._savedEnv)) {
                if (v === undefined) delete process.env[k]; else process.env[k] = v;
            }
        }
        if (this._origExit) process.exit = this._origExit;
        this._installed = false;
    }

    req(rel) {
        return require(path.join(ROOT, rel));
    }

    mods() {
        if (!this._mods) {
            this._mods = {
                FM: this.req('src/collectors/fourmeme-ankr-ws-collector.js'),
                FL: this.req('src/collectors/flap-ankr-ws-collector.js'),
                SR: this.req('src/collectors/sender-resolver.js'),
                RE: this.req('src/collectors/router-events.js'),
                WR: this.req('src/collectors/wss-event-writer.js'),
                BF: this.req('src/collectors/token-create-backfill.js'),
            };
        }
        return this._mods;
    }

    currentCollector(target) {
        if (!this.collectors.length) throw new Error('当前场景没有 collector');
        if (target === undefined || target === null || target === 'collector') return this.collectors[this.collectors.length - 1];
        if (typeof target === 'number') {
            const c = this.collectors[target];
            if (!c) throw new Error(`collector 下标越界: ${target}`);
            return c;
        }
        if (typeof target === 'string') {
            const m = /^collector:(\d+)$/.exec(target);
            if (m) {
                const c = this.collectors[Number(m[1])];
                if (!c) throw new Error(`collector 下标越界: ${target}`);
                return c;
            }
            if (target.startsWith('collector:')) {
                const label = target.slice('collector:'.length);
                const hit = this.collectorMeta.find((x) => x.label === label);
                if (hit) return hit.inst;
            }
        }
        return this.collectors[this.collectors.length - 1];
    }

    currentCollectorMeta(target) {
        const c = this.currentCollector(target);
        const idx = this.collectors.indexOf(c);
        return this.collectorMeta[idx];
    }

    _onWsSend(ws, str) {
        let msg = null;
        try { msg = JSON.parse(str); } catch (_) { return; }
        if (!msg || typeof msg !== 'object' || msg.method === undefined || msg.id === undefined) return;
        const entry = this.chain.findWssEntry(msg);
        if (!entry) return;
        const deliver = (payload) => {
            if (ws.readyState !== ws.constructor.OPEN && ws.readyState !== 1) return;
            if (payload && payload.error !== undefined) {
                ws.peerMessage({ jsonrpc: '2.0', id: msg.id, error: payload.error });
            } else if (payload && payload.response !== undefined) {
                const r = payload.response;
                if (r && typeof r === 'object' && r.__wssFrame === true) ws.peerMessage(r.frame);
                else ws.peerMessage({ jsonrpc: '2.0', id: msg.id, result: r });
            } else if (payload && payload.deferredKey !== undefined) {
                // 由 wss_release 显式释放
            }
        };
        if (entry.defer !== undefined) {
            const key = entry.defer;
            let d = this.chain.wssDeferreds.get(key);
            if (!d) {
                let resolve, reject;
                const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
                d = { promise, resolve, reject };
                this.chain.wssDeferreds.set(key, d);
            }
            d.promise.then((val) => {
                if (val && val.__wssError !== undefined) ws.peerMessage({ jsonrpc: '2.0', id: msg.id, error: val.__wssError });
                else if (val && Object.prototype.hasOwnProperty.call(val, '__wssResult__')) ws.peerMessage({ jsonrpc: '2.0', id: msg.id, result: val.__wssResult__ });
                else ws.peerMessage({ jsonrpc: '2.0', id: msg.id, result: val });
            }, (err) => {
                // 超时/断连由 collector 自己处理；fake wss 释放错误则回 error 帧
                if (err && err.__emitErrorFrame) ws.peerMessage({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: err.message } });
            });
            return;
        }
        const delay = entry.delayMs !== undefined ? entry.delayMs : 0;
        if (delay > 0) {
            this.scheduler._schedule('timeout', () => deliver(entry), delay, 0);
        } else {
            Promise.resolve().then(() => deliver(entry));
        }
    }

    snapshot(opts = {}) {
        const primary = this.collectors.length ? this.collectors[this.collectors.length - 1] : null;
        const primaryMeta = this.collectors.length ? this.collectorMeta[this.collectorMeta.length - 1] : null;
        const snapCollector = (c, meta) => {
            const stats = cloneJS(c.stats || {});
            const ws = c._ws;
            const sentFrames = ws ? ws.sentFrames.map((s) => { try { return JSON.parse(s); } catch (_) { return s; } }) : [];
            const ringEntries = [];
            if (c._tokenRing instanceof Map) {
                for (const [tok, e] of c._tokenRing) {
                    ringEntries.push({ token: tok, total: e.total, headLen: e.head.length, tailLen: e.tail.length, partial: e.partial === true, lastPushAt: e.lastPushAt });
                }
            }
            const quoteCache = {};
            const mapToEntries = (m) => (m instanceof Map ? [...m.entries()].map(([k, v]) => [k, cloneJS(v)]) : []);
            if (c._quoteRates) quoteCache.quoteRates = mapToEntries(c._quoteRates);
            if (c._tokenQuote) quoteCache.tokenQuote = mapToEntries(c._tokenQuote);
            if (c._tokenCreateBlock) quoteCache.tokenCreateBlock = mapToEntries(c._tokenCreateBlock);
            if (c._quoteDecimalsCache) quoteCache.quoteDecimals = mapToEntries(c._quoteDecimalsCache);
            if (c._nonBnbQuoteTokens) quoteCache.nonBnbQuoteTokens = mapToEntries(c._nonBnbQuoteTokens);
            if (c._quoteSetBlocks) quoteCache.quoteSetBlocks = mapToEntries(c._quoteSetBlocks);
            if (c._unknownTopic0Counts) quoteCache.unknownTopic0 = mapToEntries(c._unknownTopic0Counts);
            const pendingLogs = Array.isArray(c._pendingLogs)
                ? {
                    length: c._pendingLogs.length,
                    items: c._pendingLogs.map((it) => ({
                        blockNumber: it.blockNumber,
                        receivedAt: it.receivedAt,
                        rpcRequested: it.rpcRequested === true,
                        topic0: it.logEntry && it.logEntry.topics ? (it.logEntry.topics[0] ?? null) : null,
                        txHash: it.logEntry ? it.logEntry.transactionHash ?? null : null,
                    })),
                }
                : { length: 0, items: [] };
            const fa = this._faByCollector.get(c) || null;
            const faRec = fa ? {
                registerToken: fa.calls.registerToken.map((x) => ({ args: x.args })),
                processTick: fa.calls.processTick.map((x) => ({ args: x.args, keys: Object.keys(x.args[0] || {}), opts: x.opts })),
                applyWalletTick: fa.calls.applyWalletTick.map((x) => ({ args: x.args, keys: Object.keys(x.args[0] || {}), opts: x.opts })),
                setLaunchPriceBnb: fa.calls.setLaunchPriceBnb.map((x) => ({ args: x.args })),
                noteGraduation: fa.calls.noteGraduation.map((x) => ({ args: x.args })),
            } : null;
            const pool = meta && meta.pool ? {
                getToken: meta.pool.calls.getToken.map((x) => ({ args: x.args })),
                addToken: meta.pool.calls.addToken.map((x) => ({ args: x.args })),
                updatePrice: meta.pool.calls.updatePrice.map((x) => ({ args: x.args })),
            } : null;
            return {
                platform: meta ? meta.platform : null,
                stats,
                tickBuffer: Array.isArray(c._tickBuffer) ? cloneJS(c._tickBuffer) : [],
                tickBufferLength: Array.isArray(c._tickBuffer) ? c._tickBuffer.length : 0,
                sentFrames,
                ring: {
                    tokens: ringEntries.length,
                    entries: ringEntries,
                    ringTokens: stats.ringTokens,
                    ringSwept: stats.ringSwept,
                    ringPartialPulls: stats.ringPartialPulls,
                },
                quoteCache,
                pendingLogs,
                fa: faRec,
                tokenPool: pool,
                ws: ws ? { url: ws.url, readyState: ws.readyState, sentCount: ws.sentFrames.length, pings: ws.pings, closedBy: ws.closedBy } : null,
                getLastMessageAt: c.getLastMessageAt ? c.getLastMessageAt() : null,
                bnbUsd: c.getBnbUsd ? c.getBnbUsd() : undefined,
            };
        };
        const collectors = this.collectors.map((c, i) => snapCollector(c, this.collectorMeta[i]));
        const primarySnap = collectors.length ? collectors[collectors.length - 1] : null;
        const dbWrites = cloneJS(this.db.writes);
        const dbQueries = cloneJS(this.db.queries);
        const eventRows = [];
        for (const w of this.db.writes) {
            if (w.table === 'wss_events' && Array.isArray(w.rows)) for (const r of w.rows) eventRows.push(r);
        }
        if (this.writer && Array.isArray(this.writer._queue)) for (const r of this.writer._queue) eventRows.push(r);
        const resolverStats = this.resolver && this.resolver.getStats ? cloneJS(this.resolver.getStats()) : null;
        const writerStats = this.writer && this.writer.getStats ? cloneJS(this.writer.getStats()) : null;
        const errors = this.logs.filter((l) => l.level === 'error').map((l) => l.msg);
        const out = {
            clock: this.scheduler.now,
            clockIso: new Date(this.scheduler.now).toISOString(),
            stats: primarySnap ? primarySnap.stats : null,
            tickRows: primarySnap ? primarySnap.tickBuffer : null,
            eventRows: cloneJS(eventRows),
            callbacks: cloneJS(this.callbacks),
            sentFrames: primarySnap ? primarySnap.sentFrames : null,
            pullTokenTicks: cloneJS(this.lastPullTokenTicks),
            ring: primarySnap ? primarySnap.ring : null,
            quoteCache: primarySnap ? primarySnap.quoteCache : null,
            pendingLogs: primarySnap ? primarySnap.pendingLogs : null,
            errors,
            error: null,
            collectors: cloneJS(collectors),
            rowsPushed: cloneJS(this.extra.rowsPushed || []),
            dbWrites,
            dbQueries,
            rpcCalls: cloneJS(this.chain.calls),
            providers: cloneJS(this.chain.providers),
            resolver: resolverStats,
            resolverPushed: cloneJS(this.resolverPushed),
            writer: this.writer ? {
                stats: writerStats,
                queue: cloneJS(this.writer._queue),
                writing: this.writer._writing === true,
                stopped: this.writer._stopped === true,
                retryTimer: this.writer._retryTimer != null,
                queueAlerted: this.writer._queueAlerted === true,
                lastQueueAlertAt: this.writer._lastQueueAlertAt,
            } : null,
            hooks: cloneJS(this.hooks),
            hookOrder: cloneJS(this.hookOrder),
            stopLog: cloneJS(this.stopLog),
            backfillCalls: cloneJS(this.backfillCalls),
            backfillCallbacks: cloneJS(this.backfillCallbacks),
            timerErrors: cloneJS(this.scheduler.errors),
            logs: this.logs.map((l) => ({ level: l.level, tag: l.tag, msg: l.msg })),
            unhandled: this.unhandled.slice(),
            wsInstances: cloneJS(this.wsInstances.map((w) => ({ url: w.url, readyState: w.readyState, closedBy: w.closedBy, pings: w.pings, sentCount: w.sentFrames.length }))),
        };
        if (this.orderLog) out.orderLog = cloneJS(this.orderLog);
        if (this.hostEngine) out.hostEngine = cloneJS(this.hostEngine);
        if (opts && opts.includeTimers) out.timers = cloneJS(this.scheduler.snapshot());
        if (opts && opts.slim_collectors) {
            for (const c of out.collectors) {
                delete c.tickBuffer;
                if (c.fa) { c.fa = { count: Object.fromEntries(Object.entries(c.fa).map(([k, v]) => [k, v.length])) }; }
                if (c.tokenPool) { c.tokenPool = { count: Object.fromEntries(Object.entries(c.tokenPool).map(([k, v]) => [k, v.length])) }; }
            }
        }
        if (opts && Array.isArray(opts.omit)) {
            for (const k of opts.omit) delete out[k];
        }
        if (opts && opts.omit_logs) delete out.logs;
        return out;
    }

    _wrapPushTickRow(c, meta) {
        const orig = c._pushTickRow.bind(c);
        c._pushTickRow = (row) => {
            const r = orig(row);
            (this.extra.rowsPushed || (this.extra.rowsPushed = [])).push(row);
            return r;
        };
    }
}

// ───────────── 目标解析 & 核心 ops ─────────────

function resolveModuleTarget(sb, target) {
    const M = sb.mods();
    const parts = target.split('.');
    const root = parts[0];
    if (root === 'RE') {
        const obj = M.RE;
        if (parts.length === 1) return { value: obj };
        return { value: obj[parts[1]] };
    }
    if (root === 'BF') {
        const obj = M.BF;
        if (parts.length === 1) return { value: obj };
        return { value: obj[parts[1]] };
    }
    if (root === 'FM') {
        if (parts[1] === 'TOPIC0_MAP') return { value: M.FM.TOPIC0_MAP };
        if (parts[1] === 'isDustV2WbnbReserve') return { value: M.FM.FourMemeAnkrWsCollector.isDustV2WbnbReserve };
        if (parts[1] === 'FourMemeAnkrWsCollector') return { value: M.FM.FourMemeAnkrWsCollector };
        return { value: M.FM[parts[1]] };
    }
    if (root === 'FL') {
        if (parts[1] === 'TOPIC0_MAP') return { value: M.FL.TOPIC0_MAP };
        if (parts[1] === 'FLAP_TOTAL_SUPPLY') return { value: M.FL.FLAP_TOTAL_SUPPLY };
        if (parts[1] === 'isDustV2WbnbReserve') return { value: M.FL.FlapAnkrWsCollector.isDustV2WbnbReserve };
        if (parts[1] === 'FlapAnkrWsCollector') return { value: M.FL.FlapAnkrWsCollector };
        return { value: M.FL[parts[1]] };
    }
    if (root === 'SR') {
        const obj = M.SR;
        if (parts.length === 1) return { value: obj };
        return { value: obj[parts[1]] };
    }
    if (root === 'WR') {
        const obj = M.WR;
        if (parts.length === 1) return { value: obj };
        return { value: obj[parts[1]] };
    }
    return null;
}

function resolvePathMethod(rootObj, pathStr, label) {
    const parts = String(pathStr).split('.');
    let cur = rootObj;
    let parent = null;
    for (const p of parts) {
        parent = cur;
        cur = cur == null ? undefined : cur[p];
    }
    if (cur === undefined) throw new Error(`call: ${label}.${pathStr} 不存在`);
    if (typeof cur === 'function') return cur.bind(parent);
    return cur;
}

function resolveCallTarget(sb, target) {
    if (typeof target === 'string') {
        if (target.startsWith('collector.')) {
            const c = sb.currentCollector();
            return { value: resolvePathMethod(c, target.slice('collector.'.length), 'collector') };
        }
        const m = /^collector:(\d+)\.(.+)$/.exec(target);
        if (m) {
            const c = sb.currentCollector(`collector:${m[1]}`);
            return { value: resolvePathMethod(c, m[2], 'collector') };
        }
        const ml = /^collector:([^.]+)\.(.+)$/.exec(target);
        if (ml) {
            const c = sb.currentCollector(`collector:${ml[1]}`);
            return { value: resolvePathMethod(c, ml[2], 'collector') };
        }
        if (target.startsWith('resolver.')) {
            if (!sb.resolver) throw new Error('call: 无 resolver');
            return { value: resolvePathMethod(sb.resolver, target.slice('resolver.'.length), 'resolver') };
        }
        if (target.startsWith('writer.')) {
            if (!sb.writer) throw new Error('call: 无 writer');
            return { value: resolvePathMethod(sb.writer, target.slice('writer.'.length), 'writer') };
        }
        const mt = resolveModuleTarget(sb, target);
        if (mt) return mt;
    }
    throw new Error(`call: 未知 target ${target}`);
}

function callTarget(sb, target, args) {
    const r = resolveCallTarget(sb, target);
    if (typeof r.value === 'function') return { fn: r.value, args: args || [] };
    if (!args || args.length === 0) return { value: r.value };
    throw new Error(`call: target ${target} 不是函数`);
}

function resolveFieldTarget(sb, target, pathStr) {
    if (target === 'collector' || target === undefined || target === null) return sb.currentCollector();
    if (typeof target === 'number') return sb.currentCollector(target);
    if (typeof target === 'string') {
        if (target === 'resolver') return sb.resolver;
        if (target === 'writer') return sb.writer;
        if (target === 'ctx') return sb;
        if (target.startsWith('collector:')) return sb.currentCollector(target);
    }
    throw new Error(`未知 field target: ${target}`);
}

async function setPathField(obj, pathStr, value) {
    if (!obj) throw new Error(`set_field: target 不存在 (${pathStr})`);
    const parts = String(pathStr).split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
        const p = parts[i];
        if (cur[p] === undefined || cur[p] === null) cur[p] = {};
        cur = cur[p];
    }
    cur[parts[parts.length - 1]] = value;
}

function buildCollectorConfig(platform, wsConfig) {
    const key = platform === 'flap' ? 'flapWs' : 'fourmemeWs';
    return { [key]: wsConfig || {} };
}

function makeCollectorCallbacks(sb, names, label, platform, orderLog) {
    const present = names === undefined ? ['onTokenCreate', 'onTick', 'onGraduation', 'onQuoteSet', 'onBackfillTokenCreate'] : names;
    const cb = {};
    for (const name of present) {
        if (name === 'onBackfillTokenCreate') {
            cb[name] = (info) => {
                sb.callbacks.push({ name, label, args: [cloneJS(info)] });
                sb.backfillCallbacks.push(cloneJS(info));
                if (orderLog) orderLog.push({ name: 'callback.onBackfillTokenCreate', platform });
                if (sb.writer && sb.hostCallbacks) sb.writer.enqueue('token_create', platform, info);
                if (orderLog) orderLog.push({ name: 'host.onBackfillTokenCreate_only_enqueue', platform });
            };
        } else if (sb.hostCallbacks && name === 'onTokenCreate') {
            cb[name] = (info) => {
                sb.callbacks.push({ name, label, args: [cloneJS(info)] });
                if (orderLog) orderLog.push({ name: 'callback.onTokenCreate', platform });
                if (sb.writer) sb.writer.enqueue('token_create', platform, info);
                sb.hostEngine = sb.hostEngine || [];
                sb.hostEngine.push({ kind: 'token_create', platform, info: cloneJS(info) });
                if (orderLog) orderLog.push({ name: 'engine.onTokenCreate', platform });
            };
        } else if (sb.hostCallbacks && name === 'onGraduation') {
            cb[name] = (info) => {
                sb.callbacks.push({ name, label, args: [cloneJS(info)] });
                if (orderLog) orderLog.push({ name: 'callback.onGraduation', platform });
                if (sb.writer) sb.writer.enqueue('graduation', platform, info);
                sb.hostEngine = sb.hostEngine || [];
                sb.hostEngine.push({ kind: 'graduation', platform, info: cloneJS(info) });
                if (orderLog) orderLog.push({ name: 'engine.onGraduation', platform });
            };
        } else if (sb.hostCallbacks && name === 'onQuoteSet') {
            cb[name] = (info) => {
                sb.callbacks.push({ name, label, args: [cloneJS(info)] });
                if (orderLog) orderLog.push({ name: 'callback.onQuoteSet', platform });
                if (platform === 'flap' && sb.writer) sb.writer.enqueue('token_quote_set', platform, info);
                if (orderLog) orderLog.push({ name: 'engine.onQuoteSet_enqueue_only', platform });
            };
        } else {
            cb[name] = (...args) => {
                sb.callbacks.push({ name, label, args: cloneJS(args) });
                if (orderLog) orderLog.push({ name: `callback.${name}`, platform, args: name === 'onTick' ? cloneJS(args) : undefined });
            };
        }
    }
    if (sb.hostCallbacks && platform === 'fourmeme') delete cb.onQuoteSet;
    return cb;
}

function makeScriptedBackfillProvider(sb, spec) {
    const rpc = spec || {};
    const calls = { getBlockNumber: 0, getLogs: [], getBlock: [] };
    let chunkFailState = {};
    const failKey = (s, e) => `${s}-${e}`;
    const failSpec = rpc.chunkFailures || {};
    const blockFailSpec = rpc.blockFailures || {};
    const blockTs = rpc.blockTimestamps || {};
    const logs = (rpc.logs || []).slice();
    const provider = {
        calls,
        async getBlockNumber() {
            calls.getBlockNumber++;
            if (rpc.getBlockNumberError) throw new Error(rpc.getBlockNumberError);
            return rpc.head;
        },
        async getLogs(filter) {
            const s = Number(filter.fromBlock), e = Number(filter.toBlock);
            calls.getLogs.push({
                address: cloneJS(filter.address), topics: cloneJS(filter.topics),
                fromBlock: s, toBlock: e,
            });
            const fk = failKey(s, e);
            if (failSpec[fk] !== undefined) {
                const specF = failSpec[fk];
                const used = chunkFailState[fk] || 0;
                const maxFail = typeof specF === 'number' ? specF : (specF.failTimes !== undefined ? specF.failTimes : 0);
                if (used < maxFail) {
                    chunkFailState[fk] = used + 1;
                    const msg = (specF && specF.message) || rpc.chunkFailMessage || `mock getLogs fail ${fk}`;
                    throw new Error(msg);
                }
            }
            return logs.filter((l) => Number(l.blockNumber) >= s && Number(l.blockNumber) <= e).map((l) => cloneJS(l));
        },
        async getBlock(bn) {
            calls.getBlock.push(Number(bn));
            const k = String(bn);
            if (blockFailSpec[k] !== undefined) {
                const specB = blockFailSpec[k];
                const used = chunkFailState['b' + k] || 0;
                const maxFail = typeof specB === 'number' ? specB : (specB.failTimes !== undefined ? specB.failTimes : 0);
                if (used < maxFail) {
                    chunkFailState['b' + k] = used + 1;
                    const msg = (specB && specB.message) || `mock getBlock fail ${bn}`;
                    throw new Error(msg);
                }
            }
            if (!(k in blockTs) && rpc.defaultBlockTimestamp === undefined) throw new Error(`mock no block ts ${bn}`);
            return { number: Number(bn), timestamp: rpc.defaultBlockTimestamp !== undefined ? rpc.defaultBlockTimestamp : blockTs[k] };
        },
    };
    sb.backfillCalls.push({ kind: 'providerCreated', spec: cloneJS({ head: rpc.head, logsCount: logs.length }) });
    return provider;
}

function makeDecodeLog(sb, decodeSpec) {
    const spec = decodeSpec || {};
    const mode = spec.mode || 'tag';
    if (mode === 'throw') {
        return (logLike) => { throw new Error(spec.message || 'decode boom'); };
    }
    if (mode === 'null') return () => null;
    if (mode === 'no_token') return (logLike, ts) => ({ blockNumber: parseInt(logLike.blockNumber, 16), blockTimeMs: ts, txHash: logLike.transactionHash, name: 'no-token' });
    if (mode === 'tag') {
        const map = spec.map || {};
        return (logLike, blockTimeMs) => {
            const tag = Number(BigInt(logLike.data));
            const token = map[tag];
            return {
                token: token === undefined ? undefined : token,
                tag,
                blockNumber: parseInt(logLike.blockNumber, 16),
                blockTimeMs,
                txHash: logLike.transactionHash,
                logIndexHex: logLike.logIndex,
            };
        };
    }
    if (mode === 'fm') {
        const M = sb.mods();
        const c = new M.FM.FourMemeAnkrWsCollector({ fourmemeWs: { contracts: {} } }, sb.logger);
        return (logLike, blockTimeMs) => c._parseTokenCreateInfo(logLike.data || '0x', parseInt(logLike.blockNumber, 16), blockTimeMs, logLike.transactionHash);
    }
    if (mode === 'flap') {
        const M = sb.mods();
        const c = new M.FL.FlapAnkrWsCollector({ flapWs: { contracts: {} } }, sb.logger);
        return (logLike, blockTimeMs) => c._parseTokenCreatedInfo(logLike.data || '0x', parseInt(logLike.blockNumber, 16), blockTimeMs, logLike.transactionHash);
    }
    throw new Error(`makeDecodeLog: 未知 mode ${mode}`);
}

function buildLogsFromGenerator(sb, gen) {
    if (!gen) return { logs: [], blockTimestamps: {} };
    if (gen.logs) return { logs: gen.logs, blockTimestamps: gen.blocks || {} };
    const ethers = realEthers;
    const coder = ethers.AbiCoder.defaultAbiCoder();
    const count = gen.count || 0;
    const platform = gen.platform || 'fourmeme';
    const blockBase = gen.blockBase !== undefined ? gen.blockBase : 5000;
    const logs = [];
    const blockTimestamps = {};
    const addrWord = (n) => '0x' + n.toString(16).padStart(40, '0');
    for (let i = 0; i < count; i++) {
        const bn = blockBase + i;
        blockTimestamps[bn] = (gen.blockTsBase !== undefined ? gen.blockTsBase : 1700000000) + i;
        if (platform === 'fourmeme') {
            const token = addrWord(Number(gen.tokenBase || 0x100000) + i);
            const data = coder.encode(
                ['address', 'address', 'uint256', 'string', 'string', 'uint256', 'uint256', 'uint256'],
                [addrWord(0xaa000 + i), token, BigInt(i + 1), `Tok${i}`, `T${i}`, ethers.parseEther('1000000000'), 0n, 0n],
            );
            logs.push({
                address: gen.contract || '0x5c952063c7fc8610ffdb798152d69f0b9550762b',
                topics: [ethers.id('TokenCreate(address,address,uint256,string,string,uint256,uint256,uint256)')],
                data,
                blockNumber: bn,
                logIndex: i + 1,
                transactionHash: '0x' + (0x1000 + i).toString(16).padStart(64, '0'),
            });
        } else {
            const token = addrWord(Number(gen.tokenBase || 0x200000) + i);
            const data = coder.encode(
                ['uint256', 'address', 'uint256', 'address', 'string', 'string', 'string'],
                [BigInt(1700000000 + i), addrWord(0xbb000 + i), BigInt(i + 1), token, `Flap${i}`, `F${i}`, `ipfs://meta${i}`],
            );
            logs.push({
                address: gen.contract || '0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0',
                topics: [ethers.id('TokenCreated(uint256,address,uint256,address,string,string,string)')],
                data,
                blockNumber: bn,
                logIndex: i + 1,
                transactionHash: '0x' + (0x2000 + i).toString(16).padStart(64, '0'),
            });
        }
    }
    return { logs, blockTimestamps };
}

// ───────────── ops 实现 ─────────────

const OPS = {};

OPS.new_collector = async (sb, op) => {
    const platform = op.platform || 'fourmeme';
    const M = sb.mods();
    const config = op.config !== undefined ? op.config : buildCollectorConfig(platform, op.ws_config || {});
    let resolver = null;
    if (op.use_resolver === 'existing' || op.use_resolver === true) {
        if (!sb.resolver) throw new Error('new_collector: use_resolver=existing 但无 resolver');
        resolver = sb.resolver;
    } else if (op.use_resolver === 'new') {
        resolver = new M.SR.SenderResolver(op.resolver_config || {}, sb.logger);
        sb.resolver = resolver;
        sb.resolvers.push(resolver);
    }
    const orderLogEnabled = op.order_log === true || op.callbacks_spec === 'host';
    if (orderLogEnabled && !sb.orderLog) sb.orderLog = [];
    const orderLog = orderLogEnabled ? sb.orderLog : null;
    if (op.callbacks_spec === 'host') sb.hostCallbacks = true;
    const callbacks = makeCollectorCallbacks(sb, op.callbacks, op.label || platform, platform, orderLog);
    const withFa = op.with_fa !== false;
    const withPool = op.with_pool !== false;
    const faCfg = op.fa || {};
    if (orderLog) {
        faCfg.hooks = {
            ...(faCfg.hooks || {}),
            onProcessTick: (tick) => orderLog.push({ name: 'fa.processTick', token: tick.token_address }),
            onApplyWalletTick: (tick) => orderLog.push({ name: 'fa.applyWalletTick', token: tick.token_address }),
        };
    }
    const fa = withFa ? new FakeFA(faCfg) : null;
    const pool = withPool ? new FakeTokenPool(op.pool || {}) : null;
    const Ctor = platform === 'flap' ? M.FL.FlapAnkrWsCollector : M.FM.FourMemeAnkrWsCollector;
    const inst = new Ctor(config, sb.logger, pool, fa, callbacks, resolver);
    sb.collectors.push(inst);
    const meta = { platform, pool, fa, config, label: op.label || platform };
    sb.collectorMeta.push(meta);
    if (fa) sb._faByCollector.set(inst, fa);
    sb._wrapPushTickRow(inst, meta);
    if (op.hooks === true) {
        inst._onTickEmitted = (txHash) => {
            const entry = { hook: '_onTickEmitted', args: [txHash] };
            sb.hooks.push(entry);
            sb.hookOrder.push({ name: '_onTickEmitted', args: [txHash] });
            if (orderLog) orderLog.push({ name: '_onTickEmitted', txHash });
        };
        inst._onTickBuffered = (row) => {
            const entry = { hook: '_onTickBuffered', args: [cloneJS(row)] };
            sb.hooks.push(entry);
            sb.hookOrder.push({ name: '_onTickBuffered', row: cloneJS(row) });
            if (orderLog) orderLog.push({ name: '_onTickBuffered', sender: row.sender_address });
        };
        inst._onTickBufferHighWatermark = (len) => {
            const entry = { hook: '_onTickBufferHighWatermark', args: [len] };
            sb.hooks.push(entry);
            sb.hookOrder.push({ name: '_onTickBufferHighWatermark', args: [len] });
            if (orderLog) orderLog.push({ name: '_onTickBufferHighWatermark', len });
            if (op.hookWatermarkThrows === true) throw new Error('watermark hook boom');
        };
        inst._platformLabel = meta.label;
    }
    if (op.spy_set_experiment_id === true) {
        const orig = inst.setExperimentId.bind(inst);
        inst.__setExperimentIdCalls = 0;
        inst.setExperimentId = (id) => { inst.__setExperimentIdCalls++; return orig(id); };
    }
    return { index: sb.collectors.length - 1, platform };
};

OPS.start = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    const r = c.start();
    await sb.flushMicrotasks(4);
    return r === undefined ? null : r;
};

OPS.stop = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    const r = await sb.drivePromise(Promise.resolve(c.stop()), { label: 'collector.stop' });
    return r === undefined ? null : r;
};

OPS.ws_open = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    if (!c._ws) throw new Error('ws_open: collector 无 _ws（是否已 start/connect？）');
    c._ws.peerOpen();
    await sb.flushMicrotasks(6);
    return null;
};

OPS.ws_frame = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    if (!c._ws) throw new Error('ws_frame: collector 无 _ws');
    const raw = op.raw !== undefined ? op.raw : op.data;
    const p = c._ws.peerMessage(typeof raw === 'string' ? raw : raw);
    await sb.flushMicrotasks(8);
    return p === undefined ? null : p;
};

OPS.ws_emit_message = async (sb, op) => {
    return OPS.ws_frame(sb, op);
};

OPS.ws_close = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    if (!c._ws) throw new Error('ws_close: collector 无 _ws');
    c._ws.peerClose(op.code !== undefined ? op.code : 1006, op.reason || '');
    await sb.flushMicrotasks(4);
    return null;
};

OPS.ws_error = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    if (!c._ws) throw new Error('ws_error: collector 无 _ws');
    c._ws.peerError(op.message || 'boom');
    await sb.flushMicrotasks(2);
    return null;
};

OPS.ws_connect_fail = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    if (!c._ws) throw new Error('ws_connect_fail: collector 无 _ws');
    c._ws.peerError(op.message || 'connect fail');
    c._ws.peerClose(1006, 'connect fail');
    await sb.flushMicrotasks(4);
    return null;
};

OPS.ws_snapshot_sent = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    const ws = c._ws;
    if (!ws) return null;
    return ws.sentFrames.map((s) => { try { return JSON.parse(s); } catch (_) { return s; } });
};

OPS.rpc_canned = async (sb, op) => {
    sb.chain.addRule({ match: op.match || {}, response: op.response, error: op.error, sequence: op.sequence, times: op.times, defer: op.defer });
    return null;
};

OPS.rpc_sequence = async (sb, op) => {
    sb.chain.addRule({ match: op.match || {}, sequence: op.sequence, times: op.times });
    return null;
};

OPS.rpc_fail = async (sb, op) => {
    sb.chain.addRule({ match: op.match || {}, error: op.error !== undefined ? op.error : (op.message || 'rpc fail'), times: op.times });
    return null;
};

OPS.provider_failover = async (sb, op) => {
    sb.chain.addRule({ match: { ...(op.match || {}), urlIndex: op.urlIndex, urlContains: op.urlContains }, response: op.response, error: op.error, sequence: op.sequence });
    return null;
};

OPS.rpc_resolve = async (sb, op) => {
    sb.chain.resolveDeferred(op.key, op.value !== undefined ? op.value : (op.response !== undefined ? op.response : null));
    await sb.flushMicrotasks(6);
    return null;
};

OPS.rpc_reject = async (sb, op) => {
    sb.chain.rejectDeferred(op.key, op.error !== undefined ? op.error : 'rpc reject');
    await sb.flushMicrotasks(6);
    return null;
};

OPS.wss_canned = async (sb, op) => {
    sb.chain.addWssRule({ match: op.match || {}, response: op.response, error: op.error, delayMs: op.delayMs, sequence: op.sequence, defer: op.defer });
    return null;
};

OPS.wss_release = async (sb, op) => {
    const val = op.error !== undefined ? { __wssError: op.error } : (op.response !== undefined ? { __wssResult__: op.response } : { __wssResult__: null });
    sb.chain.wssResolve(op.key, val);
    await sb.flushMicrotasks(6);
    return null;
};

OPS.db_seed = async (sb, op) => {
    sb.db.seed(op.table, op.rows || []);
    return null;
};

OPS.db_select_canned = async (sb, op) => {
    sb.db.selectCanned.push({ table: op.table, filters: op.filters || null, rows: op.rows, error: op.error, times: op.times, used: 0 });
    return null;
};

OPS.db_insert_result = async (sb, op) => {
    const err = op.error === undefined ? null : op.error;
    if (op.clear) sb.db.insertRules.length = 0;
    else sb.db.insertRules.push({ table: op.table || '*', error: err, times: op.times, matchRows: op.matchRows, used: 0 });
    return null;
};

OPS.db_upsert_result = async (sb, op) => {
    const err = op.error === undefined ? null : op.error;
    if (op.clear) sb.db.upsertRules.length = 0;
    else sb.db.upsertRules.push({ table: op.table || '*', error: err, times: op.times, matchRows: op.matchRows, used: 0 });
    return null;
};

OPS.db_fail_table = async (sb, op) => {
    if (op.fail === false || op.error === null) sb.db.failTables.delete(op.table);
    else sb.db.failTables.set(op.table, typeof op.error === 'object' ? op.error : { message: op.error || `mock fail ${op.table}` });
    return null;
};

OPS.db_clear_errors = async (sb, op) => {
    sb.db.failTables.clear();
    if (op.insert !== false) sb.db.insertRules.length = 0;
    if (op.upsert !== false) sb.db.upsertRules.length = 0;
    if (op.select) sb.db.selectCanned.length = 0;
    return null;
};

OPS.db_seed_quote_rows = async (sb, op) => {
    const count = op.count || 0;
    const rows = [];
    for (let i = 0; i < count; i++) {
        const id = (op.idBase !== undefined ? op.idBase : 1) + i;
        let payload;
        if (op.invalidEvery && op.invalidEvery > 0 && i % op.invalidEvery === 0) {
            payload = { token: `0x${(0x9000 + i).toString(16)}`, quoteToken: null, blockNumber: 'bad', logIndex: i };
        } else {
            const tok = '0x' + (0x1000 + (i % (op.tokens || 7))).toString(16).padStart(40, '0');
            const quote = (op.zeroEvery && op.zeroEvery > 0 && i % op.zeroEvery === 0)
                ? '0x' + '0'.repeat(40)
                : '0x' + (0x5000 + (i % 3)).toString(16).padStart(40, '0');
            payload = {
                token: tok,
                quoteToken: quote,
                blockNumber: (op.blockBase !== undefined ? op.blockBase : 100) + Math.floor(i / (op.perBlock || 2)),
                logIndex: i % (op.perBlock || 2),
            };
        }
        rows.push({ id, kind: 'token_quote_set', platform: 'flap', payload });
    }
    // 打乱顺序（若 mixOrder）
    if (op.mixOrder) {
        const first = rows.slice(0, Math.ceil(rows.length / 2)).reverse();
        const second = rows.slice(Math.ceil(rows.length / 2)).reverse();
        sb.db.seed('wss_events', first.concat(second));
    } else sb.db.seed('wss_events', rows);
    return null;
};

OPS.clock_advance_ms = async (sb, op) => {
    await sb.advanceTo(sb.scheduler.now + Number(op.ms || 0));
    return { clock: sb.scheduler.now, timerErrors: sb.scheduler.errors.length };
};

OPS.timer_advance_ms = OPS.clock_advance_ms;

OPS.flush_microtasks = async (sb, op) => {
    await sb.flushMicrotasks(op.rounds || 6);
    return null;
};

OPS.set_immediate_flush = async (sb, op) => {
    sb.scheduler.flushImmediates();
    await sb.flushMicrotasks(4);
    return null;
};

OPS.set_field = async (sb, op) => {
    const obj = resolveFieldTarget(sb, op.target, op.path);
    await setPathField(obj, op.path, op.value);
    return null;
};

OPS.get_field = async (sb, op) => {
    const obj = resolveFieldTarget(sb, op.target, op.path);
    const parts = String(op.path).split('.');
    let cur = obj;
    for (const p of parts) cur = cur == null ? undefined : cur[p];
    return cur === undefined ? undefined : cloneJS(cur);
};

OPS.set_env = async (sb, op) => {
    for (const [k, v] of Object.entries(op.env || {})) {
        if (v === undefined || v === null) delete process.env[k];
        else process.env[k] = String(v);
    }
    return null;
};

OPS.config_probe = async (sb, op) => {
    const kind = op.kind || 'collector';
    if (kind === 'collector') {
        const c = sb.currentCollector(op.target);
        const isFlap = c instanceof sb.mods().FL.FlapAnkrWsCollector;
        const fields = [
            '_wsUrl', '_dryRun', '_pingIntervalMs', '_reconnectMinDelay', '_reconnectMaxDelay',
            '_tickFlushIntervalMs', '_tickFlushThreshold', '_tickBatchSize',
            '_tickAlertThresholdRows', '_tickAlertReAlertMs', '_bnbUsdRefreshMs', '_minTickBnb',
            '_quoteRateTtlMs', '_quoteRateStaleMaxMs', '_quoteRateNegTtlMs', '_v2MinWbnbReserve',
            '_quoteRetryDelayMs', '_quoteRetryMaxAttempts', '_quoteFullBackfillMinutes',
            '_quoteBackfillRpcUrl', '_pendingBackfillMax', '_tokenCreateBackfillCfg',
            '_tokenManagerV2', '_tokenManagerV1', '_subscribeV1', '_portal', '_experimentId',
            '_encodeQuoteRateTtlMs',
        ];
        const out = {};
        for (const f of fields) if (f in c) out[f] = cloneJS(c[f]);
        if (op.include_internal) {
            out._tickBuffer = cloneJS(c._tickBuffer);
            out._pendingLogs = cloneJS(c._pendingLogs);
            out._pendingDuringBackfill = cloneJS(c._pendingDuringBackfill);
            out._quoteBackfillSettled = c._quoteBackfillSettled;
            out._quoteBackfilled = c._quoteBackfilled;
            out._tokenCreateBackfilled = c._tokenCreateBackfilled;
            out._nonBnbQuoteTokens = c._nonBnbQuoteTokens ? [...c._nonBnbQuoteTokens.entries()] : undefined;
            out._quoteSetBlocks = c._quoteSetBlocks ? [...c._quoteSetBlocks.entries()] : undefined;
            out._sessionCreatedTokens = c._sessionCreatedTokens ? [...c._sessionCreatedTokens] : undefined;
            out._unknownTopic0Counts = c._unknownTopic0Counts ? [...c._unknownTopic0Counts.entries()] : undefined;
            out._tokenRing = c._tokenRing ? [...c._tokenRing.entries()].map(([k, e]) => [k, { total: e.total, partial: e.partial, headLen: e.head.length, tailLen: e.tail.length }]) : undefined;
            out._processedTickKeysSize = c._processedTickKeys ? c._processedTickKeys.size : undefined;
            out._tokenCreateBackfilled = c._tokenCreateBackfilled;
            out._quoteBackfilled = c._quoteBackfilled;
            out._quoteBackfillSettled = c._quoteBackfillSettled;
            out._reconnectDelay = c._reconnectDelay;
            out.__setExperimentIdCalls = c.__setExperimentIdCalls;
        }
        // 原型方法引用一致性由 Rust 侧语义检查；这里仅返回配置字段
        return out;
    }
    if (kind === 'resolver') {
        const r = sb.resolver;
        if (!r) return null;
        const fields = ['_rpcMode', '_rpcUrlsCfg', '_concurrency', '_backlogLimit', '_retryLimit', '_retryDelayMs',
            '_kindCacheLimit', '_txFromCacheLimit', '_logEvery', '_blockCacheLimit', '_routerEventMapLimit',
            '_callTimeoutMs', '_seqCacheLimit', '_shapeBreakerThreshold', '_shapeBreakerPauseMs',
            '_wssInflightLimit', '_wssRequestTimeoutMs', '_wssErrorBreakerThreshold', '_wssCooldownMs'];
        const out = {};
        for (const f of fields) out[f] = cloneJS(r[f]);
        out.routerEventMapEnabled = r.routerEventMapEnabled;
        out.defaultRpcUrls = cloneJS(sb.mods().SR.DEFAULT_RPC_URLS);
        out.kindEoa = sb.mods().SR.KIND_EOA;
        return out;
    }
    if (kind === 'writer') {
        const w = sb.writer;
        if (!w) return null;
        return {
            _retryMs: w._retryMs,
            _alertThresholdRows: w._alertThresholdRows,
            _alertReAlertMs: w._alertReAlertMs,
            _stopped: w._stopped,
            _writing: w._writing,
        };
    }
    if (kind === 'default_json') {
        const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/default.json'), 'utf8'));
        const pick = op.sections || ['fourmemeWs', 'flapWs', 'senderResolve'];
        const out = {};
        for (const s of pick) out[s] = cfg[s];
        return out;
    }
    throw new Error(`config_probe: 未知 kind ${kind}`);
};

OPS.constants = async (sb, op) => {
    const M = sb.mods();
    const name = op.name;
    if (name === 'RE') {
        const R = M.RE;
        return {
            GMGN_ROUTER_ADDRESS: R.GMGN_ROUTER_ADDRESS,
            ROUTER_SWAP_TOPIC0: R.ROUTER_SWAP_TOPIC0,
            ROUTER_FEE_TOPIC0: R.ROUTER_FEE_TOPIC0,
            ROUTER_EVENT_SOURCE_ADDRS: R.ROUTER_EVENT_SOURCE_ADDRS,
            ROUTER_EVENT_TOPIC0_WHITELIST: R.ROUTER_EVENT_TOPIC0_WHITELIST,
            ROUTER_EVENT_SPECS: R.ROUTER_EVENT_SPECS,
            ROUTER_EVENT_SUBSCRIPTION: R.ROUTER_EVENT_SUBSCRIPTION,
        };
    }
    if (name === 'FM_TOPIC0_MAP') return M.FM.TOPIC0_MAP;
    if (name === 'FL_TOPIC0_MAP') return M.FL.TOPIC0_MAP;
    if (name === 'FLAP_TOTAL_SUPPLY') return M.FL.FLAP_TOTAL_SUPPLY;
    if (name === 'SR') return { KIND_EOA: M.SR.KIND_EOA, DEFAULT_RPC_URLS: M.SR.DEFAULT_RPC_URLS };
    if (name === 'BF_DEFAULTS') return M.BF.TOKEN_CREATE_BACKFILL_DEFAULTS;
    throw new Error(`constants: 未知 name ${name}`);
};

OPS.call = async (sb, op) => {
    const resolved = callTarget(sb, op.target, op.args || []);
    if (Object.prototype.hasOwnProperty.call(resolved, 'value')) return cloneJS(resolved.value);
    const ret = resolved.fn(...(resolved.args || []));
    if (ret && typeof ret.then === 'function') {
        if (op.no_drive === true) return await ret;
        return cloneJS(await sb.drivePromise(Promise.resolve(ret), { label: `call ${op.target}`, maxMs: op.maxDriveMs || 600000 }));
    }
    return cloneJS(ret);
};

OPS.call_async_start = async (sb, op) => {
    const resolved = callTarget(sb, op.target, op.args || []);
    const id = op.id;
    if (id === undefined) throw new Error('call_async_start: 缺 id');
    const rec = { id, settled: false, value: undefined, error: null, promise: null };
    try {
        const ret = resolved.fn ? resolved.fn(...(resolved.args || [])) : resolved.value;
        rec.promise = Promise.resolve(ret);
        rec.promise.then((v) => { rec.settled = true; rec.value = v; }, (e) => { rec.settled = true; rec.error = e; });
    } catch (e) {
        rec.settled = true; rec.error = e; rec.promise = Promise.resolve();
    }
    sb.extra.asyncCalls = sb.extra.asyncCalls || new Map();
    sb.extra.asyncCalls.set(id, rec);
    await sb.flushMicrotasks(2);
    return { id, settled: rec.settled };
};

OPS.call_async_wait = async (sb, op) => {
    const rec = sb.extra.asyncCalls && sb.extra.asyncCalls.get(op.id);
    if (!rec) throw new Error(`call_async_wait: 未找到 ${op.id}`);
    if (op.drive === true) {
        await sb.drivePromise(rec.promise, { label: `async ${op.id}` });
    } else {
        await sb.flushMicrotasks(op.rounds || 6);
    }
    if (!rec.settled) {
        // 无 drive 但仍在等定时器时，给一次自动推进？按显式 drive 约定 fail-loud
        throw new Error(`call_async_wait: ${op.id} 尚未 settle (settled=false)`);
    }
    if (rec.error) throw rec.error;
    return cloneJS(rec.value);
};

OPS.new_sender_resolver = async (sb, op) => {
    const M = sb.mods();
    let logger = sb.logger;
    if (op.logger_this === true) {
        const fixed = {
            prefix: 'THISOK',
            _push(level, args) {
                if (!this || this.prefix !== 'THISOK') throw new Error('logger this lost');
                const tag = typeof args[1] === 'string' ? args[1] : '';
                const msg = typeof args[2] === 'string' ? args[2] : String(args[2]);
                sb.logs.push({ level, tag, msg: `[${this.prefix}]${msg}` });
            },
        };
        logger = {
            info: function (...a) { fixed._push.call(this, 'info', a); },
            warn: function (...a) { fixed._push.call(this, 'warn', a); },
            error: function (...a) { fixed._push.call(this, 'error', a); },
            log: function (...a) { fixed._push.call(this, 'info', a); },
        };
    }
    const r = new M.SR.SenderResolver(op.config || {}, logger);
    sb.resolver = r;
    sb.resolvers.push(r);
    return null;
};

OPS.new_writer = async (sb, op) => {
    const M = sb.mods();
    const w = new M.WR.WssEventWriter(sb.logger, op.config || {});
    sb.writer = w;
    return null;
};

OPS.writer_start = async (sb, op) => {
    if (!sb.writer) throw new Error('writer_start: 无 writer');
    sb.writer.start();
    await sb.flushMicrotasks(2);
    return null;
};

OPS.writer_enqueue = async (sb, op) => {
    if (!sb.writer) throw new Error('writer_enqueue: 无 writer');
    sb.writer.enqueue(op.kind, op.platform, op.info);
    await sb.flushMicrotasks(op.rounds || 4);
    return null;
};

OPS.writer_flush = async (sb, op) => {
    if (!sb.writer) throw new Error('writer_flush: 无 writer');
    await sb.drivePromise(Promise.resolve(sb.writer._flush()), { label: 'writer._flush' });
    await sb.flushMicrotasks(4);
    return null;
};

OPS.writer_stop = async (sb, op) => {
    if (!sb.writer) throw new Error('writer_stop: 无 writer');
    await sb.drivePromise(Promise.resolve(sb.writer.stop()), { label: 'writer.stop' });
    await sb.flushMicrotasks(4);
    return null;
};

OPS.writer_flush_with_late_enqueue = async (sb, op) => {
    if (!sb.writer) throw new Error('writer_flush_with_late_enqueue: 无 writer');
    const p = sb.writer._flush();
    // 在 flush 进行中（_writing=true）入队失败行：复用真实 enqueue -> _write -> catch push 进同一 _queue
    sb.writer.enqueue(op.kind || 'token_create', op.platform || 'fourmeme', op.info || { token: '0xlate' });
    await sb.drivePromise(Promise.resolve(p), { label: 'writer._flush(inject)' });
    await sb.flushMicrotasks(6);
    return null;
};

OPS.writer_watermark = async (sb, op) => {
    if (!sb.writer) throw new Error('writer_watermark: 无 writer');
    sb.writer._checkQueueWatermark();
    return null;
};

OPS.writer_start_enqueue = async (sb, op) => {
    // Q7 便捷：不走 start，直接 enqueue（_supabase=null）
    return OPS.writer_enqueue(sb, op);
};

OPS.resolver_submit = async (sb, op) => {
    if (!sb.resolver) throw new Error('resolver_submit: 无 resolver');
    const r = sb.resolver;
    const tickRow = op.tickRow;
    r.submit({
        tickRow,
        trader: op.trader,
        txHash: op.txHash,
        pushRow: (row) => {
            sb.resolverPushed.push({ tx_hash: row.tx_hash, sender_address: row.sender_address, row: cloneJS(row) });
        },
    });
    await sb.flushMicrotasks(2);
    return null;
};

OPS.resolver_submit_collector = async (sb, op) => {
    if (!sb.resolver) throw new Error('resolver_submit_collector: 无 resolver');
    const c = sb.currentCollector(op.target);
    const tickRow = cloneJS(op.tickRow);
    sb.resolver.submit({
        tickRow,
        trader: op.trader,
        txHash: op.txHash,
        pushRow: (row) => {
            sb.resolverPushed.push({ tx_hash: row.tx_hash, sender_address: row.sender_address });
            c._pushTickRow(row);
        },
    });
    await sb.flushMicrotasks(2);
    return null;
};

OPS.resolver_set_router = async (sb, op) => {
    if (!sb.resolver) throw new Error('resolver_set_router: 无 resolver');
    sb.resolver.setRouterEventUser(op.txHash, op.user);
    return null;
};

OPS.attach_wss_stub = async (sb, op) => {
    if (!sb.resolver) throw new Error('attach_wss_stub: 无 resolver');
    const calls = [];
    const fn = async (method, params, timeoutMs) => {
        calls.push({ method, params: cloneJS(params), timeoutMs });
        if (op.mode === 'throw') throw new Error(op.message || 'wss stub error');
        return op.response;
    };
    sb.extra.wssStubCalls = calls;
    sb.resolver.attachWss(fn);
    return null;
};

OPS.quote_rate_stub = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    if (!op.clear) {
        const seq = op.sequence ? op.sequence.slice() : null;
        let idx = 0;
        const calls = [];
        c.__quoteRateStubCalls = calls;
        c._fetchQuoteRateFromRpc = async (quote) => {
            calls.push({ quote });
            if (op.throwError) throw new Error(op.throwError);
            if (seq) return seq[Math.min(idx++, seq.length - 1)];
            return op.value;
        };
    } else {
        delete c._fetchQuoteRateFromRpc;
    }
    return null;
};

OPS.stub_sleep_noop = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    c.__origSleep = c._sleep;
    c._sleep = async (ms) => { sb.extra.sleepCalls = sb.extra.sleepCalls || []; sb.extra.sleepCalls.push(ms); };
    return null;
};

OPS.fa_stub = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    const fa = sb._faByCollector.get(c);
    if (!fa) throw new Error('fa_stub: 当前 collector 无 FA');
    if (op.outlierTokens !== undefined) fa._outlierTokens = new Set(op.outlierTokens.map((t) => String(t).toLowerCase()));
    if (op.outlierSeq !== undefined) { fa._outlierSeq = op.outlierSeq.slice(); fa._processCount = 0; }
    if (op.priceAccepted !== undefined) fa._priceAccepted = op.priceAccepted;
    if (op.throwOnApply !== undefined) fa._throwOnApply = op.throwOnApply;
    return null;
};

OPS.ring_bulk = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    const token = op.token;
    const tokenKey = String(token || '').toLowerCase();
    const count = op.count || 0;
    if (op.seed_create === true) {
        c._handleTokenCreate({
            creator: op.creator || '0x' + 'c'.repeat(40),
            token,
            requestId: '1',
            name: op.name || 'RingTok',
            symbol: op.symbol || 'RG',
            totalSupply: 1e9,
            blockNumber: op.create_block !== undefined ? op.create_block : 1,
            blockTimeMs: op.create_block_time_ms !== undefined ? op.create_block_time_ms : sb.scheduler.now,
            txHash: op.create_tx || '0x' + '1'.repeat(64),
        });
    }
    let refs = sb.ringPushedRefs.get(tokenKey);
    if (!refs) { refs = new Map(); sb.ringPushedRefs.set(tokenKey, refs); }
    for (let i = 0; i < count; i++) {
        const idx = (op.start_index !== undefined ? op.start_index : 0) + i;
        const row = {
            token_address: token,
            tx_hash: op.tx_mode === 'index' ? '0x' + idx.toString(16) : '0x' + idx.toString(16).padStart(64, '0'),
            log_index: idx,
            block_number: (op.block_base !== undefined ? op.block_base : 0) + idx,
            trade_type: 'buy',
            price_bnb: 1e-9,
            bnb_amount: 0.1,
            token_amount: 100,
            sender_address: null,
            experiment_id: null,
            price_outlier: false,
            block_time: new Date(sb.scheduler.now).toISOString(),
            received_at: new Date(sb.scheduler.now).toISOString(),
            platform: op.platform || sb.currentCollectorMeta(op.target).platform,
            quote_token: null,
            trader_address: '0x' + 'd'.repeat(40),
        };
        refs.set(row.tx_hash, row);
        c._ringPush(row);
        if (op.advance_ms_per_row) await sb.advanceTo(sb.scheduler.now + op.advance_ms_per_row);
    }
    await sb.flushMicrotasks(4);
    return { pushed: count, ringTokens: c.stats.ringTokens };
};

OPS.ring_push_one = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    const token = op.token;
    const tokenKey = String(token || '').toLowerCase();
    if (!sb.ringPushedRefs.has(tokenKey)) sb.ringPushedRefs.set(tokenKey, new Map());
    const row = {
        token_address: token,
        tx_hash: op.tx_hash,
        log_index: op.log_index,
        block_number: op.block_number,
        trade_type: op.trade_type || 'buy',
        price_bnb: op.price_bnb !== undefined ? op.price_bnb : 1e-9,
        bnb_amount: op.bnb_amount !== undefined ? op.bnb_amount : 0.1,
        token_amount: op.token_amount !== undefined ? op.token_amount : 100,
        sender_address: op.sender_address !== undefined ? op.sender_address : null,
        experiment_id: null,
        price_outlier: false,
        block_time: new Date(sb.scheduler.now).toISOString(),
        received_at: new Date(sb.scheduler.now).toISOString(),
        platform: sb.currentCollectorMeta(op.target).platform,
        quote_token: null,
        trader_address: '0x' + 'd'.repeat(40),
    };
    sb.ringPushedRefs.get(tokenKey).set(row.tx_hash, row);
    c._ringPush(row);
    await sb.flushMicrotasks(2);
    return { total: (c._tokenRing.get(tokenKey) || {}).total };
};

OPS.ring_pull = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    const token = op.token;
    const r = c.pullTokenTicks(token, op.pullLimit, op.headLimit);
    sb.lastPullTokenTicks = r ? { rowsLen: r.rows.length, anchorTickCount: r.anchorTickCount, capped: r.capped, partial: r.partial, firstTx: r.rows.length ? r.rows[0].tx_hash : null, lastTx: r.rows.length ? r.rows[r.rows.length - 1].tx_hash : null } : null;
    if (!r) return null;
    const out = {
        rowsLen: r.rows.length,
        anchorTickCount: r.anchorTickCount,
        capped: r.capped,
        partial: r.partial,
        ringPartialPulls: c.stats.ringPartialPulls,
    };
    const refs = sb.ringPushedRefs.get(String(token || '').toLowerCase());
    if (op.include_rows === true) {
        out.rows = r.rows.map((row) => {
            const o = cloneJS(row);
            if (refs) o.refEqual = refs.get(row.tx_hash) === row;
            return o;
        });
    } else {
        const indices = op.indices || [0, r.rows.length - 1];
        out.selected = indices.map((i) => {
            const row = r.rows[i];
            if (!row) return { index: i, row: null };
            const o = { index: i, tx_hash: row.tx_hash, block_number: row.block_number, log_index: row.log_index };
            if (refs) o.refEqual = refs.get(row.tx_hash) === row;
            return o;
        });
    }
    if (op.first_last_tx) {
        out.firstTx = r.rows.length ? r.rows[0].tx_hash : null;
        out.lastTx = r.rows.length ? r.rows[r.rows.length - 1].tx_hash : null;
    }
    return out;
};

OPS.push_ticks = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    const token = op.token;
    const base = op.block_base !== undefined ? op.block_base : 100;
    const n = op.count || 0;
    const rows = [];
    for (let i = 0; i < n; i++) {
        const idx = (op.start_index !== undefined ? op.start_index : 0) + i;
        const row = {
            experiment_id: null,
            token_address: token,
            tx_hash: op.tx_prefix ? `${op.tx_prefix}${idx}` : '0x' + idx.toString(16).padStart(64, '0'),
            log_index: i,
            trade_type: 'buy',
            trader_address: '0x' + 'd'.repeat(40),
            sender_address: null,
            price_bnb: 1e-9,
            price_usd: null,
            bnb_amount: op.bnb_amount !== undefined ? op.bnb_amount : 0.1,
            token_amount: 100,
            price_outlier: false,
            block_number: base + i,
            block_time: new Date(sb.scheduler.now).toISOString(),
            received_at: new Date(sb.scheduler.now).toISOString(),
            platform: sb.currentCollectorMeta(op.target).platform,
            quote_token: null,
        };
        c._pushTickRow(row);
        rows.push(row);
    }
    return { pushed: n, bufferLength: c._tickBuffer.length };
};

OPS.push_tick = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    const row = op.row;
    c._pushTickRow(row);
    return { bufferLength: c._tickBuffer.length };
};

OPS.backfill_load_watermark = async (sb, op) => {
    const M = sb.mods();
    return cloneJS(await M.BF.loadTokenCreateWatermark(sb.db.client, op.platform));
};

OPS.backfill_run = async (sb, op) => {
    const M = sb.mods();
    const provider = makeScriptedBackfillProvider(sb, op.rpc || {});
    const decodeLog = makeDecodeLog(sb, op.decode || { mode: 'tag', map: op.decode_map || {} });
    const callbacks = op.no_callback
        ? {}
        : { onBackfillTokenCreate: (info) => { sb.backfillCallbacks.push(cloneJS(info)); if (op.hookThrows) throw new Error('callback boom'); } };
    const res = await sb.drivePromise(Promise.resolve(M.BF.backfillMissedTokenCreates({
        platform: op.platform || 'fourmeme',
        moduleName: op.moduleName || 'TestModule',
        addresses: op.addresses,
        topic0: op.topic0,
        decodeLog,
        callbacks,
        logger: sb.logger,
        config: op.config,
        provider: op.missing_provider ? null : provider,
        supabase: op.missing_supabase ? null : sb.db.client,
        dryRun: op.dryRun === true,
        rangeOverride: op.rangeOverride,
    })), { label: 'backfill_run' });
    sb.backfillCalls.push({ kind: 'backfill_run', providerCalls: cloneJS(provider.calls) });
    return { result: cloneJS(res), callbackInfos: cloneJS(sb.backfillCallbacks), providerCalls: cloneJS(provider.calls) };
};

OPS.bf_needs = async (sb, op) => {
    // 便捷：只跑 skip 分支但不要求 provider/supabase
    const M = sb.mods();
    const provider = op.missing_provider ? null : makeScriptedBackfillProvider(sb, op.rpc || {});
    const decodeLog = makeDecodeLog(sb, op.decode || { mode: 'tag', map: {} });
    const callbacks = op.no_callback ? {} : { onBackfillTokenCreate: () => {} };
    return cloneJS(await sb.drivePromise(Promise.resolve(M.BF.backfillMissedTokenCreates({
        platform: op.platform || 'fourmeme',
        moduleName: 'TestModule',
        addresses: op.addresses,
        topic0: op.topic0,
        decodeLog, callbacks, logger: sb.logger,
        config: op.config, provider, supabase: op.missing_supabase ? null : sb.db.client,
        dryRun: op.dryRun === true, rangeOverride: op.rangeOverride,
    })), { label: 'bf_needs' }));
};

OPS.ws_auto = async (sb, op) => {
    // 用于 e2e：对尚未响应的 collector WSS RPC 做统一响应（按 method）
    sb.chain.addWssRule({ match: op.match || {}, response: op.response, error: op.error, delayMs: op.delayMs, sequence: op.sequence, defer: op.defer });
    return null;
};

OPS.engine_host_drive_note = async (sb, op) => {
    // 录制 stop 顺序编排（M5 契约的 fake host 层：按传入顺序调用 stop 并记录）
    const order = op.order || ['writer', 'resolver', 'collector'];
    const results = [];
    for (const item of order) {
        sb.stopLog.push({ step: item, atMs: sb.scheduler.now });
        if (item === 'writer') {
            if (sb.writer) await sb.drivePromise(Promise.resolve(sb.writer.stop()), { label: 'host writer.stop' });
        } else if (item === 'resolver') {
            if (sb.resolver) await sb.drivePromise(Promise.resolve(sb.resolver.stop()), { label: 'host resolver.stop' });
        } else if (item === 'collector' && sb.collectors.length) {
            for (const c of sb.collectors) await sb.drivePromise(Promise.resolve(c.stop()), { label: 'host collector.stop' });
        }
        sb.stopLog.push({ step: `${item}:done`, atMs: sb.scheduler.now });
        results.push(item);
    }
    await sb.flushMicrotasks(6);
    return results;
};

OPS.pending_fill = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    const seq = op.topic0 ? [op.topic0] : Array.from(c._tokenMap ? [] : []);
    let topic0 = op.topic0;
    if (!topic0) {
        // 取当前平台第一个已知 topic0（FM TokenCreate / FL TokenCreated）
        const M = sb.mods();
        topic0 = sb.currentCollectorMeta(op.target).platform === 'flap'
            ? Array.from(M.FL.TOPIC0_MAP.keys())[0]
            : Array.from(M.FM.TOPIC0_MAP.keys())[0];
    }
    for (let i = 0; i < (op.count || 0); i++) {
        const bn = (op.block_base !== undefined ? op.block_base : 900000) + i;
        const li = (op.log_index_base !== undefined ? op.log_index_base : 0) + i;
        const logEntry = {
            topics: [topic0],
            data: op.data !== undefined ? op.data : '0x',
            blockNumber: '0x' + bn.toString(16),
            logIndex: '0x' + li.toString(16),
            transactionHash: '0x' + (op.tx_base !== undefined ? op.tx_base + i : 0x777000 + i).toString(16).padStart(64, '0'),
        };
        c._handleLog(logEntry);
    }
    await sb.flushMicrotasks(2);
    return { pendingLogs: c._pendingLogs.length };
};

OPS.head_bulk = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    for (let i = 0; i < (op.count || 0); i++) {
        const bn = (op.start_block !== undefined ? op.start_block : 1) + i;
        const ts = (op.start_ts !== undefined ? op.start_ts : 1700000000) + i;
        c._handleHead({ number: '0x' + bn.toString(16), timestamp: '0x' + ts.toString(16) });
    }
    await sb.flushMicrotasks(2);
    return { blockTimeCacheSize: c._blockTimes.size, headsReceived: c.stats.headsReceived };
};

OPS.dedupe_fill = async (sb, op) => {
    const c = sb.currentCollector(op.target);
    c._processedTickKeys = new Set();
    const prefix = op.prefix || '0xseed-';
    for (let i = 0; i < (op.count || 0); i++) c._processedTickKeys.add(prefix + i);
    return { size: c._processedTickKeys.size };
};

OPS.snapshot = async (sb, op) => {
    return cloneJS(sb.snapshot(op));
};

OPS.timers_snapshot = async (sb, op) => {
    const snap = sb.scheduler.snapshot();
    if (op.active_only === true) return cloneJS({ now: snap.now, active: snap.active });
    return cloneJS(snap);
};

OPS.cli_run = async (sb, op) => {
    const payload = {
        args: op.args || [],
        env: op.env || {},
        rpc: op.rpc || {},
        db: { tables: op.db_tables || {}, selects: op.db_selects || [], errors: op.db_errors || [] },
        generate: op.generate || null,
    };
    const res = spawnSync(process.execPath, [__filename, '--cli-child'], {
        cwd: ROOT,
        env: { ...process.env, M4_CLI_CHILD: JSON.stringify(payload), TZ: 'UTC' },
        encoding: 'utf8',
        timeout: op.timeoutMs || 30000,
        maxBuffer: 64 * 1024 * 1024,
    });
    if (res.error) throw res.error;
    const stdout = res.stdout || '';
    let result = null;
    const marker = '__M4_CLI_RESULT__';
    const idx = stdout.lastIndexOf(marker);
    if (idx >= 0) {
        const lineEnd = stdout.indexOf('\n', idx);
        const jsonStr = stdout.slice(idx + marker.length, lineEnd >= 0 ? lineEnd : undefined).trim();
        try { result = JSON.parse(jsonStr); } catch (_) { result = { parseError: jsonStr.slice(0, 500) }; }
    }
    if (result) {
        return {
            exitCode: result.exitCode !== undefined ? result.exitCode : res.status,
            stdoutLines: result.stdoutLines || [],
            stderrLines: result.stderrLines || [],
            dbWrites: result.dbWrites || [],
            dbQueries: result.dbQueries || [],
            chainCalls: result.chainCalls || [],
        };
    }
    return {
        exitCode: res.status,
        stdoutLines: stdout.split('\n').filter((l) => l.length > 0).map((l) => l.split(ROOT).join('<ROOT>')),
        stderrLines: (res.stderr || '').split('\n').filter((l) => l.length > 0).map((l) => l.split(ROOT).join('<ROOT>')),
        dbWrites: null,
        dbQueries: null,
        chainCalls: null,
        rawSpawnError: res.stderr ? String(res.stderr).split(ROOT).join('<ROOT>').slice(0, 500) : null,
    };
};

OPS.fa_two_phase = async (sb, op) => {
    return runFaTwoPhase(sb, op);
};

// ───────────── CLI 子进程模式 ─────────────

function makeCliSandbox(payload) {
    const sb = new Sandbox(DEFAULT_START_MS);
    return sb;
}

async function runCliChild() {
    const raw = process.env.M4_CLI_CHILD;
    if (!raw) { process.stderr.write('missing M4_CLI_CHILD\n'); process.exit(2); }
    const payload = JSON.parse(raw);
    const sb = new Sandbox(DEFAULT_START_MS);
    await sb.install();
    // 环境变量（dotenv 被拦截，不会读真实 .env）
    for (const [k, v] of Object.entries(payload.env || {})) process.env[k] = String(v);
    // 预设 chain 规则/DB
    for (const r of (payload.rpc && payload.rpc.rules) || []) sb.chain.addRule(r);
    for (const t of Object.keys(payload.db.tables || {})) sb.db.seed(t, payload.db.tables[t]);
    for (const s of payload.db.selects || []) sb.db.selectCanned.push({ ...s, used: 0 });
    for (const er of payload.db.errors || []) {
        if (er.kind === 'insert') sb.db.insertRules.push({ table: er.table || '*', error: er.error, times: er.times, used: 0 });
        else if (er.kind === 'upsert') sb.db.upsertRules.push({ table: er.table || '*', error: er.error, times: er.times, used: 0 });
        else if (er.kind === 'fail_table') sb.db.failTables.set(er.table, er.error);
    }
    // 生成 logs（真实 ethers ABI 编码）并安装 fake chain 规则
    if (payload.generate) {
        const genRes = buildLogsWithRealEthers(payload.generate);
        for (const r of genRes.rpcRules || []) sb.chain.addRule(r);
    }
    // 捕获 console 输出（避免 process.exit 截断 pipe 缓冲）
    const cliOut = [];
    const cliErr = [];
    const sanitize = (line) => {
        let out = String(line);
        out = out.split(ROOT).join('<ROOT>');
        out = out.split(ROOT.replace(/\\/g, '/')).join('<ROOT>');
        return out;
    };
    const fmtArgs = (args) => sanitize(args.map((a) => {
        if (typeof a === 'string') return a;
        try { return JSON.stringify(a, (k, v) => (typeof v === 'bigint' ? v.toString() + 'n' : v)); } catch (_) { return String(a); }
    }).join(' '));
    console.log = (...a) => cliOut.push(fmtArgs(a));
    console.info = (...a) => cliOut.push(fmtArgs(a));
    console.warn = (...a) => cliErr.push(fmtArgs(a));
    console.error = (...a) => cliErr.push(fmtArgs(a));
    const realExit = process.exit.bind(process);
    sb._origExit = process.exit;
    process.exit = (code) => {
        const exitCode = code === undefined ? 0 : code;
        const marker = '__M4_CLI_RESULT__' + JSON.stringify({
            exitCode,
            stdoutLines: cliOut,
            stderrLines: cliErr,
            dbWrites: cloneJS(sb.db.writes),
            dbQueries: cloneJS(sb.db.queries),
            chainCalls: cloneJS(sb.chain.calls),
        }) + '\n';
        try { fs.writeSync(1, marker); } catch (_) { /* ignore */ }
        realExit(exitCode);
    };
    process.argv = [process.argv[0], path.join(ROOT, 'scripts/backfill-token-creates.cjs'), ...(payload.args || [])];
    process.on('uncaughtException', (e) => {
        cliErr.push(sanitize('FATAL ' + (e && e.stack ? e.stack : e)));
        process.exit(1);
    });
    process.on('unhandledRejection', (e) => {
        cliErr.push(sanitize('UNHANDLED ' + (e && e.stack ? e.stack : e)));
        process.exit(1);
    });
    try {
        require(path.join(ROOT, 'scripts/backfill-token-creates.cjs'));
    } catch (e) {
        cliErr.push('FATAL ' + (e && e.stack ? e.stack : e));
        process.exit(1);
    }
}

function buildLogsWithRealEthers(gen) {
    // 在子进程里用真实 ethers 构造 CLI 输入日志
    const ethers = realEthers;
    const coder = ethers.AbiCoder.defaultAbiCoder();
    const count = gen.count || 0;
    const platform = gen.platform || 'fourmeme';
    const blockBase = gen.blockBase !== undefined ? gen.blockBase : 5000;
    const logs = [];
    const blockMap = {};
    const addrWord = (n) => '0x' + n.toString(16).padStart(40, '0');
    for (let i = 0; i < count; i++) {
        const bn = blockBase + i;
        blockMap[bn] = (gen.blockTsBase !== undefined ? gen.blockTsBase : 1700000000) + i;
        if (platform === 'fourmeme') {
            const token = addrWord(Number(gen.tokenBase || 0x100000) + i);
            const data = coder.encode(
                ['address', 'address', 'uint256', 'string', 'string', 'uint256', 'uint256', 'uint256'],
                [addrWord(0xaa000 + i), token, BigInt(i + 1), `Tok${i}`, `T${i}`, ethers.parseEther('1000000000'), 0n, 0n],
            );
            logs.push({
                address: gen.contract || '0x5c952063c7fc8610ffdb798152d69f0b9550762b',
                topics: [ethers.id('TokenCreate(address,address,uint256,string,string,uint256,uint256,uint256)')],
                data, blockNumber: bn, logIndex: i + 1,
                transactionHash: '0x' + (0x1000 + i).toString(16).padStart(64, '0'),
            });
        } else {
            const token = addrWord(Number(gen.tokenBase || 0x200000) + i);
            const data = coder.encode(
                ['uint256', 'address', 'uint256', 'address', 'string', 'string', 'string'],
                [BigInt(1700000000 + i), addrWord(0xbb000 + i), BigInt(i + 1), token, `Flap${i}`, `F${i}`, `ipfs://meta${i}`],
            );
            logs.push({
                address: gen.contract || '0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0',
                topics: [ethers.id('TokenCreated(uint256,address,uint256,address,string,string,string)')],
                data, blockNumber: bn, logIndex: i + 1,
                transactionHash: '0x' + (0x2000 + i).toString(16).padStart(64, '0'),
            });
        }
    }
    // 安装到 fake chain：getBlockNumber / getLogs / getBlock
    const rules = [];
    rules.push({ match: { method: 'getBlockNumber' }, response: gen.head !== undefined ? gen.head : blockBase + count + 10 });
    // 分块匹配由 getLogs 的 fromBlock/toBlock 逐块规则
    const rangeFrom = gen.rangeFrom !== undefined ? gen.rangeFrom : blockBase;
    const rangeTo = gen.rangeTo !== undefined ? gen.rangeTo : blockBase + count - 1;
    const chunk = gen.chunkBlocks || 5000;
    for (let s = rangeFrom; s <= rangeTo; s += chunk) {
        const e = Math.min(rangeTo, s + chunk - 1);
        rules.push({
            match: { method: 'getLogs', fromBlock: s, toBlock: e },
            response: logs.filter((l) => l.blockNumber >= s && l.blockNumber <= e),
        });
    }
    const blockTs = gen.blockTimestamps || blockMap;
    for (const [k, ts] of Object.entries(blockTs)) {
        rules.push({ match: { method: 'getBlock', blockNumber: Number(k) }, response: { number: Number(k), timestamp: ts } });
    }
    return { rpcRules: rules };
}

// ───────────── FA two-phase reorder（跨 crate，与 M1-T4b 共享类表） ─────────────

const FA_CLASSES = {
    a: [
        'actTrades', 'actTraders', 'actBuyers', 'actSellers', 'actNewTraders', 'actTradesPerSec', 'actTradesPerSec30s',
        'splitBuyWallets90', 'anchor15sMaxBuyBnb', 'buyCount60s', 'crowdWallets30s', 'tradesRouterPct', 'gmgnRouterBuySharePct',
        'max5sRisePct', 'max10sDropPct', 'chg3Pct', 'chg5Pct', 'chg10Pct', 'chg30Pct', 'chg60Pct', 'chg300Pct',
        'priceMa60SlopePct', 'reboundFromLow5sPct', 'crashSpeedPctPerSec', 'risePct5m', 'riseVel5m',
        'maxBlockDropPct', 'maxBlockRisePct', 'recentMaxBlockRisePct', 'recentBlockDropPct', 'quietSpanMs',
        'quietSurgeBuyBnb', 'quietSurgeSellBnb', 'quietSurgeSec', 'burstStallMs', 'burstWaveBuyBnb', 'burstWaveBuyN',
        'burstWaveSec', 'burstWaveSellBnb', 'quietExitVsLaunchPct', 'idleSecSinceLastSubstantialTick', 'idleSecSinceLastTick',
        'maxTickGapAfter20TradesSec', 'maxTickGapSec', 'prevTickGapBlocks', 'prevTickGapSec', 'secSinceLastLongTickGap',
    ],
    b: [
        'actBuyBnb', 'actSellBnb', 'actNetBnb', 'actTotalBnb', 'actTotalBnb15s', 'actTotalBnb300s', 'actTotalBnb30s',
        'actTotalBnb60Ex15', 'actTotalBnb60Ex15Buy', 'actTotalBnb60s', 'actTotalBnb90Ex60', 'actTotalBnb90Ex60Buy',
        'actTotalBnb90s', 'actAvgTradeBnb', 'actTradersPerBnb', 'actNewTradersRatio', 'tailBuyBnb4s', 'tailBuyBnb6s',
        'splitBuyBnb90', 'splitBuySharePct90', 'tinyBuySharePct60s', 'blkNetBuyRatioPct',
    ],
    c: [
        'tradesNetBuyRatioLongWin', 'tradesNetBuyRatioShortWin', 'tradesNetBuyShortWinBnb',
        'quietExitBigBuyers', 'quietExitEndWithSell', 'quietExitLatchHoldPct', 'quietExitOthersBuyBnb', 'quietExitTailBuyBnbEx',
        'anchorTickIsBuy', 'buyTickBnb', 'tradedBlkWin30s', 'tradedBlkWin60s', 'priceBackToAlmostLaunch',
    ],
};

function loadRealFAForTwoPhase() {
    const repoFA = path.join(ROOT, 'src/services/FourMemeFactorAggregator.js');
    const tmpRoot = process.env.M4_FA_SRC_ROOT || '/private/tmp/rec-work';
    const tmpFA = path.join(tmpRoot, 'src/services/FourMemeFactorAggregator.js');
    let target = repoFA;
    // 本机 Desktop iCloud dataless 兜底：若 FA 依赖文件 dataless 且同哈希 /tmp 副本存在，用物化副本（不改仓库）
    try {
        const dep = path.join(ROOT, 'src/market-analysis/entry-small-sell-bundle-exit.js');
        const res = spawnSync('ls', ['-lO', dep], { encoding: 'utf8' });
        if (res.stdout && res.stdout.includes('dataless') && fs.existsSync(tmpFA)) {
            const rh = sha256Hex(fs.readFileSync(repoFA));
            const th = sha256Hex(fs.readFileSync(tmpFA));
            if (rh === th) target = tmpFA;
        }
    } catch (_) { /* default repo */ }
    const saveLoad = Module._load;
    Module._load = Sandbox._origLoadGlobal || saveLoad;
    try {
        try { delete require.cache[require.resolve(target)]; } catch (_) { /* ignore */ }
        return require(target);
    } finally {
        Module._load = saveLoad;
    }
}

async function runFaTwoPhase(sb, op) {
    // 真实 FA 执行：按 T4b §2.5 三类分别录 direct / defer-same / defer-reverse / alternate
    const FA = loadRealFAForTwoPhase();
    const token = op.token || '0xdefd';
    const baseTs = op.baseTs !== undefined ? op.baseTs : 1700000000000;
    const ticks = op.ticks || [];
    const registerInfo = op.registerInfo || { createdAtMs: baseTs, totalSupply: 1000000000, platform: op.platform || 'fourmeme', symbol: 'M4' };
    const config = op.config || {
        fourmemeWs: { maxTrackedTokens: 300, factorParams: {} },
        maintainClassifierTracks: true,
        ignoreLaunchPriceBnb: false,
        flapP0CachePath: null,
    };
    const silent = { info() {}, warn() {}, error() {}, debug() {} };
    const runArm = (mode) => {
        const fa = new FA(cloneJS(config), silent);
        fa.registerToken(token, cloneJS(registerInfo));
        const events = [];
        const eventKeys = op.projectionKeys || [...FA_CLASSES.a, ...FA_CLASSES.b, ...FA_CLASSES.c];
        fa.on('factorsUpdated', (payload) => {
            const pf = {};
            if (payload.factors) for (const k of eventKeys) if (Object.prototype.hasOwnProperty.call(payload.factors, k)) pf[k] = cloneJS(payload.factors[k]);
            events.push({
                tokenAddress: payload.tokenAddress,
                tick: {
                    token_address: payload.tick.token_address,
                    trade_type: payload.tick.trade_type,
                    price_bnb: payload.tick.price_bnb,
                    block_number: payload.tick.block_number,
                    timestamp: payload.tick.timestamp,
                    tx_hash: payload.tick.tx_hash,
                    log_index: payload.tick.log_index,
                },
                factors: pf,
                factorKeyCount: payload.factors ? Object.keys(payload.factors).length : 0,
            });
        });
        const clonedTicks = ticks.map((t) => cloneJS(t));
        if (mode === 'direct') {
            for (const t of clonedTicks) fa.processTick(cloneJS(t));
        } else if (mode === 'deferSame') {
            for (const t of clonedTicks) fa.processTick(cloneJS(t), { deferWallet: true, emitFactors: false });
            for (const t of clonedTicks) fa.applyWalletTick(cloneJS(t));
        } else if (mode === 'deferReverse') {
            for (const t of clonedTicks) fa.processTick(cloneJS(t), { deferWallet: true, emitFactors: false });
            for (const t of clonedTicks.slice().reverse()) fa.applyWalletTick(cloneJS(t));
        } else if (mode === 'alternate') {
            for (const t of clonedTicks) {
                fa.processTick(cloneJS(t), { deferWallet: true, emitFactors: false });
                fa.applyWalletTick(cloneJS(t));
            }
        }
        const lastTs = clonedTicks.length ? clonedTicks[clonedTicks.length - 1].timestamp : baseTs;
        const finalNow = op.finalNow !== undefined ? op.finalNow : lastTs + (op.finalAfterMs !== undefined ? op.finalAfterMs : 20000);
        const factors = cloneJS(fa.buildFactorMap(token, finalNow));
        const pick = {};
        if (factors) {
            for (const k of (op.projectionKeys || [...FA_CLASSES.a, ...FA_CLASSES.b, ...FA_CLASSES.c])) pick[k] = factors[k];
        }
        return { factors: pick, events };
    };
    const direct = runArm('direct');
    const deferSame = runArm('deferSame');
    const deferReverse = runArm('deferReverse');
    const alternate = runArm('alternate');
    const aKeys = FA_CLASSES.a, bKeys = FA_CLASSES.b, cKeys = FA_CLASSES.c;
    const diff = (x, y) => {
        const out = [];
        for (const k of Object.keys(x)) if (!deepEqualJS(x[k], y[k])) out.push(k);
        return out;
    };
    return {
        arms: { direct, deferSame, deferReverse, alternate },
        classification: { a: aKeys, b: bKeys, c: cKeys },
        pathDependent: cKeys,
        diffs: {
            direct_vs_deferSame: diff(direct.factors, deferSame.factors),
            direct_vs_deferReverse: diff(direct.factors, deferReverse.factors),
            deferSame_vs_deferReverse: diff(deferSame.factors, deferReverse.factors),
            direct_vs_alternate: diff(direct.factors, alternate.factors),
        },
        eventsCounts: {
            direct: direct.events.length,
            deferSame: deferSame.events.length,
            deferReverse: deferReverse.events.length,
            alternate: alternate.events.length,
        },
    };
}

// ───────────── 主执行器 ─────────────

Sandbox.prototype.advanceTo = async function advanceTo(target) {
    const sb = this;
    let guard = 0;
    for (;;) {
        await sb.flushMicrotasks(1);
        const t = sb.scheduler.earliestDue();
        if (!t || t.dueMs > target) break;
        if (t.dueMs > sb.scheduler.now) sb.scheduler.now = t.dueMs;
        sb.scheduler.now = Math.max(sb.scheduler.now, t.dueMs);
        sb.scheduler.fire(t);
        await sb.flushMicrotasks(1);
        if (++guard > 20000) throw new Error('advanceTo guard exceeded');
    }
    if (target > sb.scheduler.now) sb.scheduler.now = target;
    await sb.flushMicrotasks(2);
    return sb.scheduler.now;
};

Sandbox.prototype.flushMicrotasks = async function flushMicrotasks(rounds = 4) {
    for (let i = 0; i < rounds; i++) {
        this.scheduler.flushImmediates();
        await new Promise((res) => this.scheduler._realSetImmediate(res));
        this.scheduler.flushImmediates();
        await new Promise((res) => this.scheduler._realSetImmediate(res));
    }
};

Sandbox.prototype.drivePromise = async function drivePromise(promise, opts = {}) {
    const maxMs = opts.maxMs !== undefined ? opts.maxMs : 600000;
    const maxSteps = opts.maxSteps !== undefined ? opts.maxSteps : 20000;
    const startNow = this.scheduler.now;
    let settled = false;
    let val, err;
    Promise.resolve(promise).then((v) => { settled = true; val = v; }, (e) => { settled = true; err = e; });
    let steps = 0;
    for (;;) {
        await this.flushMicrotasks(1);
        if (settled) break;
        const t = this.scheduler.earliestDue();
        if (t && t.dueMs <= startNow + maxMs) {
            await this.advanceTo(t.dueMs);
        } else {
            await new Promise((res) => this.scheduler._realSetImmediate(res));
            await this.flushMicrotasks(1);
            if (settled) break;
            throw new Error(`drivePromise stuck (${opts.label || 'op'}): no due timers`);
        }
        if (++steps > maxSteps) throw new Error(`drivePromise step cap (${opts.label || 'op'})`);
    }
    if (err) throw err;
    return val;
};

async function executeOp(sb, op) {
    const name = op.op;
    if (!OPS[name]) throw new Error(`未知 op: ${name}`);
    const fn = OPS[name];
    return await fn(sb, op);
}

/** 执行一个 raw 场景（ops 已是 JS 值），返回 {expect, opsIndex?} */
async function runScenarioRaw(def) {
    const sb = new Sandbox(def.clock && def.clock.startMs !== undefined ? def.clock.startMs : DEFAULT_START_MS);
    let sandbox = sb;
    const expect = {};
    try {
        await sb.install();
        for (let i = 0; i < (def.ops || []).length; i++) {
            const rawOp = def.ops[i];
            const op = cloneJS(rawOp);
            if (op.t_ms !== undefined && op.t_ms !== null) {
                const target = sb.startMs + Number(op.t_ms);
                if (target > sb.scheduler.now) await sb.advanceTo(target);
            }
            let got;
            try {
                got = await executeOp(sb, op);
            } catch (e) {
                got = e instanceof Error ? e : new Error(String(e));
            }
            if (op.expectId !== undefined) {
                expect[op.expectId] = cloneJS(got);
            }
        }
        return { expect };
    } finally {
        await sb.cleanup();
    }
}

/** 回放磁盘上的 fixture（ops 为 codec 编码对象；expect 为编码值），逐位比较（含缺失≠null） */
async function replayFixture(fixture) {
    const expectEnc = fixture.expect || {};
    const ops = fixture.ops || [];
    const sb = new Sandbox(fixture.clock && fixture.clock.startMs !== undefined ? fixture.clock.startMs : DEFAULT_START_MS);
    let bad = 0;
    const diffs = [];
    try {
        await sb.install();
        for (let i = 0; i < ops.length; i++) {
            const op = decode(ops[i]);
            if (op.t_ms !== undefined && op.t_ms !== null) {
                const target = sb.startMs + Number(op.t_ms);
                if (target > sb.scheduler.now) await sb.advanceTo(target);
            }
            let got;
            try {
                got = await executeOp(sb, op);
            } catch (e) {
                got = e instanceof Error ? e : new Error(String(e));
            }
            if (op.expectId === undefined) continue;
            const id = op.expectId;
            if (!Object.prototype.hasOwnProperty.call(expectEnc, id)) {
                bad++; diffs.push({ expectId: id, reason: 'missing-expected' }); continue;
            }
            let gotEnc;
            try { gotEnc = encode(cloneJS(got)); validateEncoded(gotEnc); }
            catch (e) { gotEnc = { $jsThrow: { name: 'EncodeError', message: String(e && e.message ? e.message : e) } }; }
            const a = canonicalString(gotEnc);
            const b = canonicalString(expectEnc[id]);
            if (a !== b) {
                bad++;
                if (diffs.length < 10) diffs.push({ expectId: id, got: a.slice(0, 500), expected: b.slice(0, 500) });
            }
        }
    } catch (e) {
        bad++;
        diffs.push({ expectId: '__exception__', reason: String(e && e.stack ? e.stack : e).slice(0, 1000) });
    } finally {
        await sb.cleanup();
    }
    return { same: bad === 0, total: ops.length, bad, diffs };
}

function leakCheck(text) {
    const bad = [];
    const needles = [ROOT, ROOT.replace(/\\/g, '/'), '/Users/', 'file://'];
    for (const n of needles) if (n && text.includes(n)) bad.push(n);
    if (/\/private\/var\/|\/tmp\//.test(text)) bad.push('tmp-path');
    return bad;
}

const TYPES = {
    Config: '{fourmemeWs|flapWs: {...}, senderResolve?: {...}} —— default.json 段或场景合成对象',
    TickRow: '{experiment_id,null, token_address,tx_hash,log_index,trade_type,trader_address,sender_address,price_bnb,price_usd,bnb_amount,token_amount,price_outlier,block_number,block_time,received_at,platform,quote_token}',
    Decoded: 'FM/FL 内部 decoded 对象（token,tradeType,trader,priceBnb,tokenAmount,bnbAmount,offers?,fundsBnb?,quoteToken?,blockNumber,blockTimeMs,txHash,logIndex,wsLogAt?）',
    FaTick: 'processTick/applyWalletTick 入参 tick 对象（FM wallet 14 键 / FL 13 键）',
    Info: 'token_create/graduation/token_quote_set payload（见 spec §2.2）',
    Row: 'wss_events 行 {kind,platform,token_address,payload,block_time}',
    WsFrame: 'JSON-RPC 帧（订阅确认/eth_subscription/RPC 响应）',
    Logger: '捕获 {level,tag,msg} 数组（Q11：日志文案用 logContains 断言，不逐字 compare）',
};

const OP_CATALOG = {
    'new_collector': '输入 {platform, config|ws_config, callbacks?, use_resolver?: none|existing|new, with_fa?, with_pool?, fa?, pool?, hooks?, label?, spy_set_experiment_id?}；构造真实 FM/FL collector（假 TokenPool/FA/callbacks/logger）。',
    'start': '调 collector.start()（建假 WS/定时器，不真网络）。',
    'stop': 'await collector.stop()（flush tickBuffer、清定时器、清环）。',
    'ws_open': '对当前 collector 的假 WS 触发 open（发订阅帧、attachWss、起 ping timer）。',
    'ws_frame': '向假 WS 注入 message（raw 对象或字符串）；等价 ws_emit_message。',
    'ws_close': '触发假 WS close 事件（走 _scheduleReconnect）。',
    'ws_error': '触发假 WS error 事件（仅记日志）。',
    'ws_connect_fail': '错误+关闭模拟连接失败。',
    'ws_snapshot_sent': '返回当前 WS 已发送帧（解析后 JSON 数组）。',
    'rpc_canned': '加假 RPC/合约规则 {match:{method,to?,args?,params?,urlIndex?,urlContains?,blockNumber?,fromBlock?,toBlock?,txHash?},response|error|sequence|defer?,times?}。',
    'rpc_sequence': '加按序响应规则。',
    'rpc_fail': '加失败规则。',
    'provider_failover': '按端点索引/URL 加规则（指定端点响应）。',
    'rpc_resolve': '释放 rpc_canned defer:{key} 的挂起 Promise（value/response）。',
    'rpc_reject': '拒绝 rpc_canned defer:{key} 的挂起 Promise。',
    'wss_canned': '加假 WS 自动应答规则（collector _rpcRequest/RPC 请求匹配 method/params）{response|error|delayMs|defer|sequence}。',
    'wss_release': '释放 wss_canned defer:{key}。',
    'db_seed': '向假 DB 表追加行（wss_events/wss_price_ticks/...）。',
    'db_select_canned': '覆盖特定表 select 结果 {table, filters?:{eq col:val}, rows?, error?, times?}。',
    'db_insert_result': '设置 insert 结果/错误规则 {table, error, times?, clear?}。',
    'db_upsert_result': '设置 upsert 结果/错误规则。',
    'db_fail_table': '全局失败开关 {table, fail|error}。',
    'db_clear_errors': '清空上述错误规则。',
    'db_seed_quote_rows': '确定性生成 wss_events token_quote_set 行（可混序/零址/非法行/分页计数），用于 _loadQuoteMapFromDb。',
    'clock_advance_ms': '推进虚拟时钟 ms 并按到期时间逐步触发定时器（timer_advance_ms 同义）。',
    'flush_microtasks': '冲刷假 immediate 与 Promise 微任务（可指定 rounds）。',
    'set_immediate_flush': '刷新假 setImmediate 队列。',
    'set_field': '设置 collector/resolver/writer/ctx 的字段（支持点路径）。',
    'get_field': '读取字段（支持点路径）。',
    'set_env': '设置/清除 process.env 键（仅场景内）。',
    'config_probe': '返回 collector/resolver/writer/default.json 归一化字段快照（kind=collector|resolver|writer|default_json；可选 include_internal）。',
    'constants': '返回模块导出/常量（name=RE|FM_TOPIC0_MAP|FL_TOPIC0_MAP|FLAP_TOTAL_SUPPLY|SR|BF_DEFAULTS）。',
    'writer_flush_with_late_enqueue': 'flush 进行中（_writing=true）调用真实 enqueue 注入失败行，验证同一 _queue 被同轮 while 消费。',
    'resolver_submit_collector': 'resolver.submit 的 pushRow 改为真实 collector._pushTickRow（用于 stop 顺序残余 NULL 回推落库）。',
    'pending_fill': '批量构造已知 topic0 未带块时间的 logEntry 直接调用 collector._handleLog（pending 队列 2000 截断/LAT-4）。',
    'head_bulk': '批量调用 collector._handleHead（块时间缓存 600 淘汰）。',
    'dedupe_fill': '把 collector._processedTickKeys 预填 count 个合成键（去重 Set 200000 裁剪边界）。',
    'call': '调用目标（RE.extractRouterEventUsers / BF.normalize... / FM.isDustV2WbnbReserve / collector.<method> / resolver.<method> / writer.<method>），自动驱动虚拟定时器（no_drive 可关）。',
    'call_async_start': '启动异步调用并存 id（不等待完成，可用 rpc_resolve/wss_release/clock_advance 推进）。',
    'call_async_wait': '等待 call_async_start 的 id 结果（drive:true 时自动推进定时器）。',
    'new_sender_resolver': '构造真实 SenderResolver，设为当前 resolver。',
    'new_writer': '构造真实 WssEventWriter，设为当前 writer。',
    'writer_start': 'writer.start()（取假 dbManager client + 挂重试定时器）。',
    'writer_enqueue': 'writer.enqueue(kind,platform,info) 并冲刷微任务。',
    'writer_flush': 'await writer._flush()。',
    'writer_stop': 'await writer.stop()。',
    'writer_watermark': '调 writer._checkQueueWatermark()。',
    'resolver_submit': 'resolver.submit({tickRow,trader,txHash,pushRow 记录})。',
    'resolver_set_router': 'resolver.setRouterEventUser(txHash,user)。',
    'attach_wss_stub': '直接给 resolver.attachWss 注入脚本化 fn。',
    'quote_rate_stub': '直接设当前 collector._fetchQuoteRateFromRpc 返回 value/sequence 或抛错。',
    'stub_sleep_noop': '把 collector._sleep 换成记录调用、零等待。',
    'fa_stub': '调整当前 collector 的假 FA 行为（outlierTokens/outlierSeq/priceAccepted/throwOnApply）。',
    'ring_bulk': '批量生成行并真实调用 collector._ringPush（可选先 _handleTokenCreate 播种；记录对象引用）。',
    'ring_push_one': '真实调用 _ringPush 单行（可乱序 block/log）。',
    'ring_pull': '真实调用 collector.pullTokenTicks，返回摘要/选中行/引用相等。',
    'push_ticks': '批量构造行并真实调用 collector._pushTickRow（水位/环/缓冲）。',
    'push_tick': '真实调用 _pushTickRow 单行。',
    'backfill_load_watermark': '真实调用 loadTokenCreateWatermark(fake client, platform)。',
    'backfill_run': '真实调用 backfillMissedTokenCreates（脚本化 provider + 假 supabase + 真实 decodeLog 模式）。',
    'bf_needs': '同 backfill_run，用于 skip/throw 顺序分支。',
    'cli_run': '以干净子进程运行真实 scripts/backfill-token-creates.cjs（假 ethers/dbManager/BlockchainConfig/console 捕获）。',
    'engine_host_drive_note': 'fake host 按 order 依次 await writer→resolver→collector.stop 并记录 stopLog。',
    'fa_two_phase': '真实 FourMemeFactorAggregator 四种时序（direct/deferSame/deferReverse/alternate）投影 82 键 + (a)(b)(c) 分类 + pathDependent。',
    'snapshot': '返回完整投影（tickRows/eventRows/callbacks/stats/sentFrames/ring/quoteCache/pendingLogs/logs/dbWrites/dbQueries/faCalls/tokenPoolCalls/rpcCalls/resolver/writer/hooks/rowsPushed/wsInstances/orderLog/hostEngine 等）；支持 slim_collectors/omit 收缩。',
    'timers_snapshot': '返回假调度器状态（active timers/events/errors）。',
};

// 供 runFaTwoPhase 恢复原始 loader（在 Sandbox 构造前抓一份）
Sandbox._origLoadGlobal = Module._load;

module.exports = {
    ROOT,
    BASELINE_COMMIT,
    SPEC_REL,
    DEFAULT_START_MS,
    realEthers,
    encode,
    decode,
    validateEncoded,
    sha256Hex,
    cloneJS,
    canonical,
    canonicalString,
    deepEqualJS,
    compareJson,
    Sandbox,
    FakeScheduler,
    FakeChain,
    FakeDb,
    FakeProvider,
    FakeContract,
    FakeTokenPool,
    FakeFA,
    FakeLatency,
    makeStdLogger,
    buildLogsFromRealEthers: buildLogsWithRealEthers,
    FA_CLASSES,
    runScenarioRaw,
    replayFixture,
    executeOp,
    OPS,
    TYPES,
    OP_CATALOG,
    leakCheck,
    runCliChild,
    makeDecodeLog,
    buildCollectorConfig,
};

// CLI 子进程入口
if (require.main === module && process.argv.includes('--cli-child')) {
    runCliChild().catch((e) => {
        process.stderr.write(`FATAL ${e && e.stack ? e.stack : e}\n`);
        process.exit(1);
    });
}
