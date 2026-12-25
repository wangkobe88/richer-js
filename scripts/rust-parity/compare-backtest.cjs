'use strict';
// Backtest JS ↔ Rust parity comparator (M2-T9 compare.cjs extension).
//
// Zero DB / zero network / zero Rust production changes. The generic strict
// contract lives in `compare.cjs` (mirrored by richer-core::compare.rs); this
// module layers backtest-specific semantics on top:
//   - non-float values exact; numbers: safe integers exact, floats abs/rel tol
//   - missing field ≠ null; object key order ignored; generic arrays order-sensitive
//   - signals / trades / snapshots / tokenStatuses / tokenRows / perToken rows are
//     matched by stable keys (token_address + created_at + action + strategyId, etc.)
//     while row order is still checked by default (`--ignore-row-order` opts out)
//   - metadata five-segment gate blocks (factorCheck/actFrontGate/cheatCheck/
//     buyPoint/gateLayer), pointType, sellDebounce, rejection codes & triplets are
//     compared bit-exact by the recursive walker
//   - trade.signal_id / trade.metadata.signalId referential parity is verified
//     through the matched signal pairs (so random UUIDs may be ignored safely)
//   - optional ignore globs / volatile preset for known non-deterministic fields
//   - first N diffs with path + row indices + values
//
// CLI integration: `node scripts/rust-parity/compare.cjs --module backtest ...`

const { numbersEqual, short, canonicalize, DEFAULTS } = require('./compare.cjs');

// Opt-in preset (`--ignore-volatile`) for observation comparisons where Clock /
// IdGenerator were NOT scripted. Exact fixtures MUST NOT use this preset.
const VOLATILE_IGNORE_PATTERNS = Object.freeze([
    '$.signals[*].id',
    '$.strategy_signals[*].id',
    '$.strategySignals[*].id',
    '$.trades[*].id',
    '$.trades[*].signal_id',
    '$.trades[*].metadata.signalId',
    '$.snapshots[*].id',
    '$.portfolio_snapshots[*].id',
    '$.portfolioSnapshots[*].id',
    '$.trades[*].executed_at',
    '$.experimentStats.calculatedAt',
    '$.experiment_stats.calculatedAt',
    '$.stats.calculatedAt',
    '$.calculatedAt',
    '$.experimentsWrites[*].updated_at',
    '$.experimentsWrites[*].stopped_at',
    '$.experimentsWrites[*].stats.calculatedAt',
    '$.experiments_writes[*].updated_at',
    '$.experiments_writes[*].stopped_at',
    '$.experiments_writes[*].stats.calculatedAt',
    '$.observation',
    '$.notes',
    '$.logsMustContain',
    '$.logsMustNotContain',
]);

// Canonical section names ↔ documented aliases (only renamed when exactly one
// alias is present and the canonical key is absent; ambiguity is left intact so
// it surfaces as an ordinary diff).
const SECTION_ALIASES = Object.freeze({
    signals: ['signals', 'strategy_signals', 'strategySignals'],
    trades: ['trades'],
    snapshots: ['snapshots', 'portfolio_snapshots', 'portfolioSnapshots'],
    tokenStatuses: ['tokenStatuses', 'token_statuses'],
    experimentsWrites: ['experimentsWrites', 'experiments_writes'],
    tokenMeta: ['tokenMeta', 'token_meta'],
    experimentStats: ['experimentStats', 'experiment_stats', 'stats'],
    perToken: ['perToken', 'per_token', 'tokenReturns', 'tokenStats', 'tokenPnls', 'byToken', 'pnlByToken'],
    tokenRows: ['tokenRows', 'token_rows'],
});

const ALIAS_TO_CANONICAL = (() => {
    const out = {};
    for (const [canon, aliases] of Object.entries(SECTION_ALIASES)) {
        for (const a of aliases) out[a] = canon;
    }
    return out;
})();

// Default row match keys (each section accepts string[] or string[][] alternatives).
const DEFAULT_MATCH_KEYS = Object.freeze({
    signals: [['token_address', 'created_at', 'signal_type', 'action', 'metadata.strategyId']],
    trades: [['token_address', 'trade_direction', 'created_at']],
    snapshots: [['snapshot_time']],
    tokenStatuses: [['token_address', 'status']],
    tokenRows: [['token_address']],
    perToken: [['token_address'], ['tokenAddress'], ['token'], ['addr'], ['address']],
    experimentsWrites: [[]],
});

function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
}

function childPath(base, key) {
    return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`;
}

// Resolve a dotted / bracketed path against a JSON value. Missing and null are
// kept distinct: `{found:false}` vs `{found:true, value:null}`.
function getAtPath(obj, dottedPath) {
    if (dottedPath === '' || dottedPath == null) {
        return { found: obj !== undefined, value: obj };
    }
    const raw = String(dottedPath);
    // Expand [n] and ["key"] into dot segments without mangling literal keys.
    const parts = [];
    let cur = '';
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (ch === '.') {
            if (cur) parts.push(cur);
            cur = '';
        } else if (ch === '[') {
            if (cur) parts.push(cur);
            cur = '';
            const end = raw.indexOf(']', i + 1);
            if (end < 0) return { found: false, value: undefined };
            let inner = raw.slice(i + 1, end).trim();
            if (/^\d+$/.test(inner)) parts.push(inner);
            else if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'"))) {
                try {
                    inner = inner.startsWith('"') ? JSON.parse(inner) : inner.slice(1, -1).replace(/\\'/g, "'");
                } catch (_) {
                    parts.push(inner);
                    i = end;
                    continue;
                }
                parts.push(inner);
            } else parts.push(inner);
            i = end;
        } else {
            cur += ch;
        }
    }
    if (cur) parts.push(cur);
    let node = obj;
    for (const part of parts) {
        if (node === null || node === undefined || typeof node !== 'object') return { found: false, value: undefined };
        if (!hasOwn(node, part)) return { found: false, value: undefined };
        node = node[part];
    }
    if (node === undefined) return { found: false, value: undefined };
    return { found: true, value: node };
}

function keySegment(entry) {
    // Tag missing vs explicit null so they never collapse into the same row key.
    if (!entry.found) return 'M';
    return `V${JSON.stringify(canonicalize(entry.value))}`;
}

function keyLabelOf(keyPaths, row) {
    if (keyPaths.length === 0) return '<positional>';
    return keyPaths.map((p) => {
        const e = getAtPath(row, p);
        return `${p}=${e.found ? short(e.value) : '<missing>'}`;
    }).join('|');
}

function buildRowIndex(rows, keyPaths) {
    const map = new Map();
    const orderSeq = [];
    rows.forEach((row, index) => {
        const key = JSON.stringify(keyPaths.map((p) => keySegment(getAtPath(row, p))));
        const keyLabel = keyLabelOf(keyPaths, row);
        if (!map.has(key)) map.set(key, []);
        const list = map.get(key);
        const ord = list.length;
        list.push({ row, index, ord, key, keyLabel });
        orderSeq.push({ key, keyLabel, ord, index, row });
    });
    return { map, orderSeq };
}

function chooseKeyPaths(candidates, jsRows, rustRows) {
    if (!candidates || candidates.length === 0) return [];
    if (candidates.length === 1) return candidates[0];
    let best = candidates[0];
    let bestScore = -1;
    for (const cand of candidates) {
        let score = 0;
        if (cand.length > 0) {
            for (const row of jsRows) if (cand.every((p) => getAtPath(row, p).found)) score++;
            for (const row of rustRows) if (cand.every((p) => getAtPath(row, p).found)) score++;
        }
        if (score > bestScore) {
            bestScore = score;
            best = cand;
        }
    }
    return best;
}

function normalizePattern(raw) {
    let p = String(raw).trim();
    if (!p) return null;
    if (!p.startsWith('$')) p = p.startsWith('.') ? `$${p}` : `$.${p}`;
    return p;
}

function patternToRegex(pattern) {
    let out = '^';
    for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i];
        if (ch === '*') {
            if (pattern[i + 1] === '*') {
                out += '.*';
                i++;
            } else {
                out += '[^.[\\]]*';
            }
        } else if (ch === '[' && pattern[i + 1] === '*' && pattern[i + 2] === ']') {
            // `[*]` matches numeric array indices AND JSON-quoted object-map keys
            // (`$.perToken["0xaaa"]`, produced by childPath for non-identifier keys).
            out += '\\[(?:\\d+|"(?:[^"\\\\]|\\\\.)*")\\]';
            i += 2;
        } else {
            out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        }
    }
    out += '$';
    return new RegExp(out);
}

function compileIgnorePatterns(patterns) {
    const out = [];
    for (const raw of patterns) {
        const normalized = normalizePattern(raw);
        if (!normalized) continue;
        out.push({ raw: String(raw), normalized, regex: patternToRegex(normalized) });
    }
    return out;
}

function normalizeKeySpec(spec, label) {
    if (!Array.isArray(spec)) throw new Error(`${label} 须为 string[] 或 string[][]`);
    if (spec.length === 0) return [[]];
    if (spec.every((x) => typeof x === 'string')) return [spec.slice()];
    if (spec.every((x) => Array.isArray(x) && x.every((y) => typeof y === 'string'))) {
        return spec.map((x) => x.slice());
    }
    throw new Error(`${label} 须为 string[] 或 string[][]`);
}

function normalizeMatchConfig(customMatch) {
    const out = {};
    for (const [sec, spec] of Object.entries(DEFAULT_MATCH_KEYS)) {
        out[sec] = spec.map((x) => x.slice());
    }
    if (customMatch == null) return out;
    if (!isPlainObject(customMatch)) throw new Error('match 配置须为对象');
    for (const [rawKey, spec] of Object.entries(customMatch)) {
        const sec = DEFAULT_MATCH_KEYS[rawKey] ? rawKey : (ALIAS_TO_CANONICAL[rawKey] || rawKey);
        out[sec] = normalizeKeySpec(spec, `match.${rawKey}`);
    }
    return out;
}

function normalizeOptions(options = {}) {
    if (!isPlainObject(options)) throw new Error('options 须为对象');
    const absTol = options.absTol == null ? DEFAULTS.absTol : options.absTol;
    const relTol = options.relTol == null ? DEFAULTS.relTol : options.relTol;
    const maxDiffs = options.maxDiffs == null ? DEFAULTS.maxDiffs : options.maxDiffs;
    if (typeof absTol !== 'number' || !Number.isFinite(absTol) || absTol < 0) throw new Error('absTol 须为有限非负数');
    if (typeof relTol !== 'number' || !Number.isFinite(relTol) || relTol < 0) throw new Error('relTol 须为有限非负数');
    if (typeof maxDiffs !== 'number' || !Number.isInteger(maxDiffs) || maxDiffs < 1) throw new Error('maxDiffs 须为正整数');
    if (options.ignore != null && !Array.isArray(options.ignore)) throw new Error('ignore 须为字符串数组');
    const ignore = [];
    const seenIgnore = new Set();
    for (const p of options.ignore || []) {
        if (typeof p !== 'string') throw new Error('ignore 项须为字符串');
        if (!seenIgnore.has(p)) {
            seenIgnore.add(p);
            ignore.push(p);
        }
    }
    if (options.requireRowOrder != null && typeof options.requireRowOrder !== 'boolean') {
        throw new Error('requireRowOrder 须为布尔值');
    }
    if (options.checkRelations != null && typeof options.checkRelations !== 'boolean') {
        throw new Error('checkRelations 须为布尔值');
    }
    if (options.relations != null && !isPlainObject(options.relations)) throw new Error('relations 须为对象');
    return {
        absTol,
        relTol,
        maxDiffs,
        ignore,
        match: options.match == null ? null : options.match,
        requireRowOrder: options.requireRowOrder !== false,
        checkRelations: options.checkRelations !== false,
        relations: options.relations || {},
    };
}

function canonicalizeSections(doc) {
    if (!isPlainObject(doc)) return { doc, renames: [] };
    const out = { ...doc };
    const renames = [];
    for (const [canonical, aliases] of Object.entries(SECTION_ALIASES)) {
        if (hasOwn(doc, canonical)) continue;
        const present = aliases.filter((a) => a !== canonical && hasOwn(doc, a));
        if (present.length === 1) {
            const from = present[0];
            out[canonical] = out[from];
            delete out[from];
            renames.push({ from, to: canonical });
        }
    }
    return { doc: out, renames };
}

function createContext(opts, diffs, ignoreMatchers) {
    const matchedIgnorePatterns = new Set();
    const stats = { ignoredHits: 0 };
    const rows = {};
    // Store at most maxDiffs entries, but always count every actual difference so
    // diffCount is the true total (`shown` = entries materialized in `diffs`).
    let totalDiffs = 0;
    const push = (d) => {
        totalDiffs++;
        if (diffs.length < opts.maxDiffs) diffs.push(d);
    };
    const isIgnored = (displayPath, matchPath) => {
        for (const im of ignoreMatchers) {
            if (im.regex.test(displayPath) || im.regex.test(matchPath)) {
                stats.ignoredHits++;
                matchedIgnorePatterns.add(im.raw);
                return true;
            }
        }
        return false;
    };
    const walk = (displayPath, matchPath, a, b, meta) => {
        if (isIgnored(displayPath, matchPath)) return;
        const hasA = a !== undefined;
        const hasB = b !== undefined;
        if (!hasA && !hasB) return;
        const emit = (reason, jsVal, rustVal, extra) => push({
            path: displayPath,
            reason,
            js: short(jsVal),
            rust: short(rustVal),
            ...(meta || {}),
            ...(extra || {}),
        });
        if (hasA && !hasB) return emit('missing-in-rust', a, undefined);
        if (!hasA && hasB) return emit('extra-in-rust', undefined, b);
        if (a === null || b === null) {
            if (a !== b) emit('type-mismatch', a, b);
            return;
        }
        const ta = Array.isArray(a) ? 'array' : typeof a;
        const tb = Array.isArray(b) ? 'array' : typeof b;
        if (ta !== tb) return emit('type-mismatch', a, b);
        if (ta === 'number') {
            if (!numbersEqual(a, b, opts)) emit('number-diff', a, b);
            return;
        }
        if (ta === 'boolean' || ta === 'string') {
            if (a !== b) emit('value-diff', a, b);
            return;
        }
        if (ta === 'array') {
            if (a.length !== b.length) {
                return emit('array-length', `array len ${a.length}`, `array len ${b.length}`);
            }
            for (let i = 0; i < a.length; i++) {
                walk(`${displayPath}[${i}]`, `${matchPath}[${i}]`, a[i], b[i], meta);
            }
            return;
        }
        // plain object: key order ignored, presence vs null preserved
        const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
        for (const k of keys) {
            const va = hasOwn(a, k) ? a[k] : undefined;
            const vb = hasOwn(b, k) ? b[k] : undefined;
            walk(childPath(displayPath, k), childPath(matchPath, k), va, vb, meta);
        }
    };
    return {
        push,
        walk,
        diffs,
        rows,
        stats,
        matchedIgnorePatterns,
        get totalDiffs() { return totalDiffs; },
    };
}

function compareRows(section, sectionPath, jsRows, rustRows, keyPaths, ctx, opts) {
    const jsIndex = buildRowIndex(jsRows, keyPaths);
    const rustIndex = buildRowIndex(rustRows, keyPaths);
    const rowStats = {
        js: jsRows.length,
        rust: rustRows.length,
        matched: 0,
        missing: 0,
        extra: 0,
        keyPaths: keyPaths.slice(),
    };
    ctx.rows[section] = rowStats;

    // Strict order default: row sequence (key + duplicate ordinal) must match.
    if (opts.requireRowOrder && jsRows.length === rustRows.length) {
        let diffAt = -1;
        for (let i = 0; i < jsRows.length; i++) {
            const a = jsIndex.orderSeq[i];
            const b = rustIndex.orderSeq[i];
            if (a.key !== b.key || a.ord !== b.ord) { diffAt = i; break; }
        }
        if (diffAt >= 0) {
            const a = jsIndex.orderSeq[diffAt];
            const b = rustIndex.orderSeq[diffAt];
            ctx.push({
                path: sectionPath,
                reason: 'row-order-diff',
                js: `row ${diffAt} key=${a.keyLabel}#${a.ord}`,
                rust: `row ${diffAt} key=${b.keyLabel}#${b.ord}`,
                section,
                rowIndex: diffAt,
                matchKey: a.keyLabel,
            });
        }
    }

    const pairs = [];
    const usedRust = new Set();
    for (const item of jsIndex.orderSeq) {
        const rList = rustIndex.map.get(item.key) || [];
        const rItem = rList[item.ord];
        if (!rItem) {
            rowStats.missing++;
            ctx.push({
                path: `${sectionPath}[js#${item.index}]`,
                reason: 'missing-row-in-rust',
                js: short(item.row),
                rust: short(undefined),
                section,
                jsIndex: item.index,
                matchKey: item.keyLabel,
            });
            continue;
        }
        usedRust.add(rItem.index);
        rowStats.matched++;
        pairs.push({
            jsRow: item.row,
            rustRow: rItem.row,
            jsIdx: item.index,
            rustIdx: rItem.index,
            key: item.key,
            keyLabel: item.keyLabel,
        });
    }
    for (const item of rustIndex.orderSeq) {
        if (usedRust.has(item.index)) continue;
        rowStats.extra++;
        ctx.push({
            path: `${sectionPath}[rust#${item.index}]`,
            reason: 'extra-row-in-rust',
            js: undefined,
            rust: short(item.row),
            section,
            rustIndex: item.index,
            matchKey: item.key,
        });
    }

    for (const p of pairs) {
        const displayPath = `${sectionPath}[js#${p.jsIdx}/rust#${p.rustIdx}]`;
        const matchPath = `${sectionPath}[${p.jsIdx}]`;
        ctx.walk(displayPath, matchPath, p.jsRow, p.rustRow, {
            section,
            jsIndex: p.jsIdx,
            rustIndex: p.rustIdx,
            matchKey: p.keyLabel,
        });
    }
    return { pairs, jsRows, rustRows, keyPaths };
}

function checkTradeSignalRelations(rowsBySection, ctx, opts) {
    const sig = rowsBySection.signals;
    const trd = rowsBySection.trades;
    if (!sig || !trd) return { checked: 0, diffs: 0 };
    if (opts.relations.tradeSignalRef === false) return { checked: 0, diffs: 0 };

    const jsIdToPair = new Map();
    const rustIdToPair = new Map();
    sig.pairs.forEach((p, pairIdx) => {
        const jid = getAtPath(p.jsRow, 'id');
        const rid = getAtPath(p.rustRow, 'id');
        if (jid.found && jid.value !== null) jsIdToPair.set(String(jid.value), pairIdx);
        if (rid.found && rid.value !== null) rustIdToPair.set(String(rid.value), pairIdx);
    });
    const allJsIds = new Set();
    const allRustIds = new Set();
    for (const row of sig.jsRows) {
        const e = getAtPath(row, 'id');
        if (e.found && e.value !== null) allJsIds.add(String(e.value));
    }
    for (const row of sig.rustRows) {
        const e = getAtPath(row, 'id');
        if (e.found && e.value !== null) allRustIds.add(String(e.value));
    }

    const targetOf = (hasRef, entry, pairMap, allIds) => {
        if (!hasRef) return { kind: 'none' };
        const id = String(entry.value);
        if (!allIds.has(id)) return { kind: 'unresolved', id };
        const pairIdx = pairMap.get(id);
        if (pairIdx === undefined) return { kind: 'unmatched-signal', id };
        return { kind: 'signal', pairIdx, id };
    };

    let checked = 0;
    let relDiffs = 0;
    for (const p of trd.pairs) {
        for (const field of ['signal_id', 'metadata.signalId']) {
            const je = getAtPath(p.jsRow, field);
            const re = getAtPath(p.rustRow, field);
            const jHas = je.found && je.value !== null && je.value !== undefined;
            const rHas = re.found && re.value !== null && re.value !== undefined;
            if (!jHas && !rHas) continue;
            checked++;
            const jt = targetOf(jHas, je, jsIdToPair, allJsIds);
            const rt = targetOf(rHas, re, rustIdToPair, allRustIds);
            // Matched signals compare by pair index. Dangling references
            // (unresolved / unmatched-signal) have no pair to map through, so
            // their concrete ids must match verbatim — otherwise `--ignore-volatile`
            // (which hides the raw id fields) would silently accept two different
            // ghost targets.
            const same = jt.kind === rt.kind && (
                jt.kind === 'signal' ? jt.pairIdx === rt.pairIdx
                    : jt.kind === 'none' ? true
                        : jt.id === rt.id
            );
            if (same) continue;
            relDiffs++;
            const base = `$.trades[js#${p.jsIdx}/rust#${p.rustIdx}]`;
            const path = field === 'signal_id' ? `${base}.signal_id` : `${base}.metadata.signalId`;
            ctx.push({
                path,
                reason: 'relation-diff',
                js: short(jHas ? je.value : undefined),
                rust: short(rHas ? re.value : undefined),
                section: 'trades',
                jsIndex: p.jsIdx,
                rustIndex: p.rustIdx,
                relation: 'tradeSignalRef',
                jsTarget: jt.kind === 'signal' ? `signalPair#${jt.pairIdx}` : jt.kind,
                rustTarget: rt.kind === 'signal' ? `signalPair#${rt.pairIdx}` : rt.kind,
            });
        }
    }
    return { checked, diffs: relDiffs };
}

function compareBacktest(jsInput, rustInput, options = {}) {
    const opts = normalizeOptions(options);
    const diffs = [];
    const ignoreMatchers = compileIgnorePatterns(opts.ignore);
    const matchCfg = normalizeMatchConfig(opts.match);
    const ctx = createContext(opts, diffs, ignoreMatchers);

    const renames = [];
    const rowsBySection = {};

    if (!isPlainObject(jsInput) || !isPlainObject(rustInput)) {
        ctx.walk('$', '$', jsInput, rustInput, {});
    } else {
        const cjs = canonicalizeSections(jsInput);
        const crus = canonicalizeSections(rustInput);
        for (const r of cjs.renames) renames.push({ side: 'js', ...r });
        for (const r of crus.renames) renames.push({ side: 'rust', ...r });
        const keys = [...new Set([...Object.keys(cjs.doc), ...Object.keys(crus.doc)])].sort();
        for (const key of keys) {
            const hasA = hasOwn(cjs.doc, key);
            const hasB = hasOwn(crus.doc, key);
            const va = hasA ? cjs.doc[key] : undefined;
            const vb = hasB ? crus.doc[key] : undefined;
            const p = childPath('$', key);
            if (hasA && hasB && Array.isArray(va) && Array.isArray(vb) && matchCfg[key]) {
                const keyPaths = chooseKeyPaths(matchCfg[key], va, vb);
                rowsBySection[key] = compareRows(key, p, va, vb, keyPaths, ctx, opts);
            } else {
                ctx.walk(p, p, va, vb, {});
            }
        }
    }

    let relations = { tradeSignalRef: { checked: 0, diffs: 0 } };
    if (opts.checkRelations) {
        const rel = checkTradeSignalRelations(rowsBySection, ctx, opts);
        relations = { tradeSignalRef: rel };
    }

    const result = {
        module: 'backtest',
        equal: ctx.totalDiffs === 0,
        diffCount: ctx.totalDiffs,
        shown: diffs.length,
        absTol: opts.absTol,
        relTol: opts.relTol,
        maxDiffs: opts.maxDiffs,
        diffs,
        sections: {
            renamed: renames,
            rows: ctx.rows,
            relations,
            requireRowOrder: opts.requireRowOrder,
            checkRelations: opts.checkRelations,
        },
        ignored: {
            patterns: ignoreMatchers.map((p) => p.raw),
            normalizedPatterns: ignoreMatchers.map((p) => p.normalized),
            hits: ctx.stats.ignoredHits,
            matchedPatterns: [...ctx.matchedIgnorePatterns],
        },
    };
    return result;
}

function formatSummary(result) {
    const rowParts = [];
    for (const [sec, info] of Object.entries(result.sections.rows || {})) {
        rowParts.push(`${sec}:${info.js}/${info.rust}(match=${info.matched})`);
    }
    const ignored = result.ignored && result.ignored.hits ? ` ignoredHits=${result.ignored.hits}` : '';
    const rows = rowParts.length ? ` rows=[${rowParts.join(' ')}]` : '';
    if (result.equal) {
        return `PARITY_PASS module=backtest absTol=${result.absTol} relTol=${result.relTol}${rows}${ignored}`;
    }
    const lines = [`PARITY_FAIL module=backtest diffs=${result.diffCount}（显示 ${result.shown}/${result.diffCount} 条，上限 ${result.maxDiffs}）${rows}${ignored}`];
    for (const d of result.diffs) {
        const extra = [];
        if (d.section) extra.push(`section=${d.section}`);
        if (d.jsIndex !== undefined) extra.push(`jsRow=${d.jsIndex}`);
        if (d.rustIndex !== undefined) extra.push(`rustRow=${d.rustIndex}`);
        if (d.relation) extra.push(`relation=${d.relation}`);
        if (d.jsTarget || d.rustTarget) extra.push(`target=${d.jsTarget ?? '-'}→${d.rustTarget ?? '-'}`);
        const tail = extra.length ? `｜${extra.join('｜')}` : '';
        lines.push(`  ${d.path}｜${d.reason}｜js=${d.js ?? '<missing>'}｜rust=${d.rust ?? '<missing>'}${tail}`);
    }
    return lines.join('\n');
}

module.exports = {
    compareBacktest,
    formatSummary,
    VOLATILE_IGNORE_PATTERNS,
    DEFAULT_MATCH_KEYS,
    SECTION_ALIASES,
    getAtPath,
    normalizeOptions,
    normalizeMatchConfig,
    patternToRegex,
    _internal: { buildRowIndex, compileIgnorePatterns, canonicalizeSections },
};
