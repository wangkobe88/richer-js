'use strict';
// ConditionEvaluator fixture 编码协议（schemaVersion 1，见
// docs/rust-migration/specs/richer-strategy/condition-evaluator.md §3.2）。
// 零 DB 零网络，仅纯函数。
//
// 编码：
//   NaN / Infinity / -Infinity / -0  -> {"$jsNumber":"NaN"|"Infinity"|"-Infinity"|"-0"}
//   undefined                        -> {"$jsUndefined":true}
//   Map                              -> {"$jsMap":[[k,v],...]}（键/值递归解码，保留 JS 键类型）
//   Set                              -> {"$jsSet":[v,...]}
//   Error                            -> {"$jsThrow":{"name":"Error"|"TypeError","message":"..."}}（仅输出侧）
//   普通对象按 key 字典序输出（键序无关；仅为 sha256 可复现）。

const fs = require('fs');
const crypto = require('crypto');

function setOwn(obj, key, value) {
    Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
}

function encodeThrow(err) {
    let name;
    let message;
    if (err instanceof Error) {
        name = err.name;
        message = err.message;
    } else if (err && typeof err === 'object' && typeof err.name === 'string' && typeof err.message === 'string') {
        name = err.name;
        message = err.message;
    } else {
        name = 'Error';
        message = String(err);
    }
    return { $jsThrow: { name, message } };
}

function encodeValue(v) {
    if (v === undefined) return { $jsUndefined: true };
    if (typeof v === 'number') {
        if (Number.isNaN(v)) return { $jsNumber: 'NaN' };
        if (v === Infinity) return { $jsNumber: 'Infinity' };
        if (v === -Infinity) return { $jsNumber: '-Infinity' };
        if (Object.is(v, -0)) return { $jsNumber: '-0' };
        return v;
    }
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
    if (Array.isArray(v)) return v.map(encodeValue);
    if (v instanceof Map) {
        return { $jsMap: Array.from(v.entries(), ([k, val]) => [encodeValue(k), encodeValue(val)]) };
    }
    if (v instanceof Set) {
        return { $jsSet: Array.from(v.values(), encodeValue) };
    }
    if (v instanceof Error) return encodeThrow(v);
    if (typeof v === 'object') {
        const out = {};
        for (const k of Object.keys(v).sort()) setOwn(out, k, encodeValue(v[k]));
        return out;
    }
    throw new Error(`无法编码的值类型: ${typeof v}`);
}

function decodeValue(v) {
    if (v === null) return null;
    const t = typeof v;
    if (t !== 'object') return v;
    if (Array.isArray(v)) return v.map(decodeValue);
    const keys = Object.keys(v);
    if (keys.length === 1) {
        const k = keys[0];
        if (k === '$jsNumber') {
            const tag = v[k];
            if (tag === 'NaN') return NaN;
            if (tag === 'Infinity') return Infinity;
            if (tag === '-Infinity') return -Infinity;
            if (tag === '-0') return -0;
            throw new Error(`schema 错误: 非法 $jsNumber 值 ${JSON.stringify(tag)}`);
        }
        if (k === '$jsUndefined') {
            if (v[k] !== true) throw new Error('schema 错误: $jsUndefined 必须为 true');
            return undefined;
        }
        if (k === '$jsMap') {
            if (!Array.isArray(v[k])) throw new Error('schema 错误: $jsMap 必须是二元组数组');
            return new Map(v[k].map((pair, i) => {
                if (!Array.isArray(pair) || pair.length !== 2) {
                    throw new Error(`schema 错误: $jsMap[${i}] 必须是 [key, value]`);
                }
                return [decodeValue(pair[0]), decodeValue(pair[1])];
            }));
        }
        if (k === '$jsSet') {
            if (!Array.isArray(v[k])) throw new Error('schema 错误: $jsSet 必须是数组');
            return new Set(v[k].map(decodeValue));
        }
        if (k === '$jsThrow') {
            throw new Error('schema 错误: $jsThrow 只用于期望输出，不能作为输入解码');
        }
    }
    const out = {};
    for (const k of keys) setOwn(out, k, decodeValue(v[k]));
    return out;
}

function canonicalStringify(value, pretty) {
    return JSON.stringify(value, null, pretty ? 2 : undefined);
}

function encodedEqual(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}

function sha256(text) {
    return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function fileSha256(filePath) {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

module.exports = {
    setOwn,
    hasOwn,
    encodeThrow,
    encodeValue,
    decodeValue,
    canonicalStringify,
    encodedEqual,
    sha256,
    fileSha256,
};
