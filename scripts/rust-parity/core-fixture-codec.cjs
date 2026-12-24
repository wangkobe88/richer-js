'use strict';
/**
 * M1-T3 core 纯模块 fixture 编码/解码协议（与 T1 condition-evaluator §3.2 统一，schemaVersion 1）。
 *
 * 标准 JSON 不能表达 NaN/±Infinity/-0/undefined/Set/Map/Error，统一用单键对象编码：
 *   {"$jsNumber":"NaN"|"Infinity"|"-Infinity"|"-0"}
 *   {"$jsUndefined":true}
 *   {"$jsSet":[...]}
 *   {"$jsMap":[[k,v],...]}
 *   {"$jsThrow":{"name":"Error","message":"<逐字>"}}
 *   {"$jsBigInt":"<十进制整数>"}   （^-?\d+$；encode(BigInt)→十进制串，decode→BigInt；仅作输入/输出值协议）
 *
 * 缺失键 ≠ null：encode 保留对象自有键（值为 undefined 的键编码为 $jsUndefined）；
 * 键缺失在对象里不出现。
 *
 * fixture header 的 jsModule 允许 string 或 string[]（validateJsModuleHeader/normalizeJsModuleHeader）。
 */
const crypto = require('crypto');

const JS_NUMBER_VALUES = new Set(['NaN', 'Infinity', '-Infinity', '-0']);
const JS_BIGINT_RE = /^-?\d+$/;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Set) && !(v instanceof Map) && !(v instanceof Error);
}

function encode(value, path = '$') {
  if (value === undefined) return { $jsUndefined: true };
  if (value === null) return null;
  const t = typeof value;
  if (t === 'number') {
    if (Number.isNaN(value)) return { $jsNumber: 'NaN' };
    if (value === Infinity) return { $jsNumber: 'Infinity' };
    if (value === -Infinity) return { $jsNumber: '-Infinity' };
    if (Object.is(value, -0)) return { $jsNumber: '-0' };
    return value;
  }
  if (t === 'string' || t === 'boolean') return value;
  if (t === 'bigint') return { $jsBigInt: value.toString() };
  if (t === 'function') throw new Error(`encode: 函数不可编码 (${path})`);
  if (t === 'symbol') throw new Error(`encode: ${t} 不可编码 (${path})`);
  if (Array.isArray(value)) return value.map((v, i) => encode(v, `${path}[${i}]`));
  if (value instanceof Set) return { $jsSet: [...value].map((v, i) => encode(v, `${path}.$jsSet[${i}]`)) };
  if (value instanceof Map) {
    return { $jsMap: [...value.entries()].map(([k, v], i) => [encode(k, `${path}.$jsMap[${i}][0]`), encode(v, `${path}.$jsMap[${i}][1]`)]) };
  }
  if (value instanceof Error) return { $jsThrow: { name: value.name || 'Error', message: String(value.message) } };
  if (t === 'object') {
    const out = {};
    for (const k of Object.keys(value)) out[k] = encode(value[k], `${path}.${k}`);
    return out;
  }
  throw new Error(`encode: 不支持的类型 ${t} (${path})`);
}

function decode(value, path = '$') {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v, i) => decode(v, `${path}[${i}]`));
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0].startsWith('$js')) {
    const k = keys[0];
    const v = value[k];
    if (k === '$jsNumber') {
      if (!JS_NUMBER_VALUES.has(v)) throw new Error(`decode: 非法 $jsNumber 值 ${JSON.stringify(v)} (${path})`);
      if (v === 'NaN') return NaN;
      if (v === 'Infinity') return Infinity;
      if (v === '-Infinity') return -Infinity;
      return -0;
    }
    if (k === '$jsUndefined') {
      if (v !== true) throw new Error(`decode: $jsUndefined 须为 true (${path})`);
      return undefined;
    }
    if (k === '$jsSet') {
      if (!Array.isArray(v)) throw new Error(`decode: $jsSet 须为数组 (${path})`);
      return new Set(v.map((x, i) => decode(x, `${path}.$jsSet[${i}]`)));
    }
    if (k === '$jsMap') {
      if (!Array.isArray(v)) throw new Error(`decode: $jsMap 须为数组 (${path})`);
      return new Map(v.map((pair, i) => {
        if (!Array.isArray(pair) || pair.length !== 2) throw new Error(`decode: $jsMap 条目须为 [k,v] (${path}[${i}])`);
        return [decode(pair[0], `${path}.$jsMap[${i}][0]`), decode(pair[1], `${path}.$jsMap[${i}][1]`)];
      }));
    }
    if (k === '$jsBigInt') {
      if (typeof v !== 'string' || !JS_BIGINT_RE.test(v)) throw new Error(`decode: 非法 $jsBigInt ${JSON.stringify(v)} (${path})`);
      return BigInt(v);
    }
    if (k === '$jsThrow') {
      if (!v || typeof v !== 'object' || typeof v.message !== 'string') throw new Error(`decode: 非法 $jsThrow (${path})`);
      const e = new Error(v.message);
      e.name = v.name || 'Error';
      return e;
    }
    throw new Error(`decode: 未知编码键 ${k} (${path})`);
  }
  const out = {};
  for (const k of keys) out[k] = decode(value[k], `${path}.${k}`);
  return out;
}

/** 校验一段已编码 JSON 只含协议允许的形态（$js* 单键结构合法、无裸非有限数） */
function validateEncoded(value, path = '$') {
  if (value === null) return;
  const t = typeof value;
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new Error(`validateEncoded: 裸非有限数 (${path})`);
    return;
  }
  if (t === 'string' || t === 'boolean') return;
  if (t !== 'object') throw new Error(`validateEncoded: 非法类型 ${t} (${path})`);
  if (Array.isArray(value)) { value.forEach((v, i) => validateEncoded(v, `${path}[${i}]`)); return; }
  const keys = Object.keys(value);
  if (keys.some((k) => k.startsWith('$js'))) {
    if (keys.length !== 1) throw new Error(`validateEncoded: $js 编码必须单键 (${path})`);
    const k = keys[0];
    const v = value[k];
    if (k === '$jsNumber') {
      if (!JS_NUMBER_VALUES.has(v)) throw new Error(`validateEncoded: 非法 $jsNumber ${JSON.stringify(v)} (${path})`);
      return;
    }
    if (k === '$jsUndefined') {
      if (v !== true) throw new Error(`validateEncoded: $jsUndefined 须为 true (${path})`);
      return;
    }
    if (k === '$jsSet') {
      if (!Array.isArray(v)) throw new Error(`validateEncoded: $jsSet 须为数组 (${path})`);
      v.forEach((x, i) => validateEncoded(x, `${path}.$jsSet[${i}]`));
      return;
    }
    if (k === '$jsMap') {
      if (!Array.isArray(v)) throw new Error(`validateEncoded: $jsMap 须为数组 (${path})`);
      v.forEach((pair, i) => {
        if (!Array.isArray(pair) || pair.length !== 2) throw new Error(`validateEncoded: $jsMap 条目须为 [k,v] (${path}[${i}])`);
        validateEncoded(pair[0], `${path}.$jsMap[${i}][0]`);
        validateEncoded(pair[1], `${path}.$jsMap[${i}][1]`);
      });
      return;
    }
    if (k === '$jsBigInt') {
      if (typeof v !== 'string' || !JS_BIGINT_RE.test(v)) throw new Error(`validateEncoded: 非法 $jsBigInt ${JSON.stringify(v)} (${path})`);
      return;
    }
    if (k === '$jsThrow') {
      if (!v || typeof v !== 'object') throw new Error(`validateEncoded: 非法 $jsThrow (${path})`);
      const kk = Object.keys(v).sort().join(',');
      if (kk !== 'message,name') throw new Error(`validateEncoded: $jsThrow 键须为 name,message (${path})`);
      if (typeof v.name !== 'string' || typeof v.message !== 'string') throw new Error(`validateEncoded: $jsThrow name/message 须为字符串 (${path})`);
      return;
    }
    throw new Error(`validateEncoded: 未知 $js 编码键 ${k} (${path})`);
  }
  for (const k of keys) validateEncoded(value[k], `${path}.${k}`);
}

/** fixture header jsModule：允许非空 string 或非空 string[]（元素均非空字符串） */
function validateJsModuleHeader(value, path = '$.jsModule') {
  if (typeof value === 'string') {
    if (value.length === 0) throw new Error(`validateJsModuleHeader: 空字符串 (${path})`);
    return;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) throw new Error(`validateJsModuleHeader: 空数组 (${path})`);
    value.forEach((v, i) => {
      if (typeof v !== 'string' || v.length === 0) {
        throw new Error(`validateJsModuleHeader: 元素须为非空字符串 (${path}[${i}])`);
      }
    });
    return;
  }
  throw new Error(`validateJsModuleHeader: 须为 string 或 string[] (${path})`);
}

function normalizeJsModuleHeader(value, path = '$.jsModule') {
  validateJsModuleHeader(value, path);
  return Array.isArray(value) ? value.slice() : [value];
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

module.exports = {
  encode, decode, validateEncoded, validateJsModuleHeader, normalizeJsModuleHeader,
  sha256, isPlainObject, JS_NUMBER_VALUES, JS_BIGINT_RE,
};
