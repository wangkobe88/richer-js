#!/usr/bin/env node
// Deterministic generator for rust/crates/richer-engine/tests/fixtures/m5_signer_vectors.json.
//
// Oracles (all offline, zero network):
//   - ethers@6.16.0: Wallet.address, SigningKey.computePublicKey/sign,
//     Wallet.signTransaction (legacy type=0), Transaction.from(raw),
//     recoverAddress, keccak256, encodeRlp, getAddress.
//   - Node crypto: sha256 / hmac-sha256.
//   - Independent BigInt reference implemented below (affine EC point ops,
//     extended-GCD modinv, RFC6979 HMAC-DRBG, ECDSA sign/recover, RLP encode)
//     used to cross-check every ethers result before emitting the fixture.
//
// Usage (ethers is not a repo dependency; point NODE_PATH at an install):
//   NODE_PATH=/path/with/ethers/node_modules node scripts/rust-parity/gen-m5-signer-vectors.cjs
//   ... --out <path>     write to an alternate path
//   ... --check          compare generated JSON with the committed fixture
//
// All private keys below are TEST-ONLY and must never be funded.

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

let ethers;
try {
  ethers = require('ethers');
} catch (e) {
  console.error('ethers@6.16.0 is required (set NODE_PATH to a node_modules containing ethers):', e.message);
  process.exit(2);
}
if (!String(ethers.version).startsWith('6.16.')) {
  console.error(`oracle version mismatch: expected ethers 6.16.x, got ${ethers.version}`);
  process.exit(2);
}

// ───────────────────────────── secp256k1 constants ─────────────────────────────
const P = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2Fn;
const N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;
const GX = 0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798n;
const GY = 0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8n;
const G = { x: GX, y: GY };
const HALF_N = N >> 1n;

const hex32 = (v) => '0x' + v.toString(16).padStart(64, '0');
const buf32 = (v) => Buffer.from(v.toString(16).padStart(64, '0'), 'hex');
const toBigInt = (hex) => BigInt(hex);
const mod = (a, m) => ((a % m) + m) % m;

// ───────────────────────────── independent reference ─────────────────────────────
function refModInv(a, m) {
  a = mod(a, m);
  if (a === 0n) throw new Error('modinv(0)');
  let [oldR, r] = [a, m];
  let [oldS, s] = [1n, 0n];
  while (r !== 0n) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
  }
  if (oldR !== 1n) throw new Error('not invertible');
  return mod(oldS, m);
}

function refEcAdd(p, q) {
  if (!p) return q;
  if (!q) return p;
  if (p.x === q.x) {
    if (mod(p.y + q.y, P) === 0n) return null;
    const lam = mod(3n * p.x * p.x * refModInv(2n * p.y, P), P);
    const x = mod(lam * lam - 2n * p.x, P);
    const y = mod(lam * (p.x - x) - p.y, P);
    return { x, y };
  }
  const lam = mod((q.y - p.y) * refModInv(q.x - p.x, P), P);
  const x = mod(lam * lam - p.x - q.x, P);
  const y = mod(lam * (p.x - x) - p.y, P);
  return { x, y };
}

function refEcMul(k, p = G) {
  let acc = null;
  let add = p;
  while (k > 0n) {
    if (k & 1n) acc = refEcAdd(acc, add);
    add = refEcAdd(add, add);
    k >>= 1n;
  }
  return acc;
}

const hmacSha256 = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

function refRfc6979K(d, digest) {
  const z = BigInt('0x' + digest.toString('hex')) % N;
  const seed = Buffer.concat([buf32(d), buf32(z)]);
  let V = Buffer.alloc(32, 0x01);
  let K = Buffer.alloc(32, 0x00);
  K = hmacSha256(K, Buffer.concat([V, Buffer.from([0x00]), seed]));
  V = hmacSha256(K, V);
  K = hmacSha256(K, Buffer.concat([V, Buffer.from([0x01]), seed]));
  V = hmacSha256(K, V);
  for (;;) {
    V = hmacSha256(K, V);
    const k = BigInt('0x' + V.toString('hex'));
    if (k > 0n && k < N) return k;
    K = hmacSha256(K, Buffer.concat([V, Buffer.from([0x00])]));
    V = hmacSha256(K, V);
  }
}

// Returns { k, r, s, recid, yParity, v } with low-S normalization. yParity
// follows ethers (`recovery ? 1 : 0`, not `recid & 1`).
function refSign(d, digest) {
  const z = BigInt('0x' + digest.toString('hex')) % N;
  const k = refRfc6979K(d, digest);
  const R = refEcMul(k);
  if (!R) throw new Error('sign: point at infinity');
  const r = R.x % N;
  if (r === 0n) throw new Error('sign: r == 0');
  let s = mod(refModInv(k, N) * (z + r * d), N);
  if (s === 0n) throw new Error('sign: s == 0');
  let recid = (R.x >= N ? 2 : 0) | Number(R.y & 1n);
  if (s > HALF_N) {
    s = N - s;
    recid ^= 1;
  }
  const yParity = recid !== 0 ? 1 : 0;
  return { k, r, s, recid, yParity, v: 27 + yParity };
}

function refRecoverPubKey(digest, r, s, yParity) {
  const x = r + (yParity >= 2 ? N : 0n);
  if (x >= P) throw new Error('recover: x >= p');
  const rhs = mod(x * x * x + 7n, P);
  let y = modPow(rhs, (P + 1n) / 4n, P);
  if (mod(y * y, P) !== rhs) throw new Error('recover: not a quadratic residue');
  if (Number(y & 1n) !== Number(yParity & 1)) y = P - y;
  const R = { x, y };
  const z = BigInt('0x' + digest.toString('hex')) % N;
  const rInv = refModInv(r, N);
  const Q = refEcAdd(refEcMul(mod(s * rInv, N), R), refEcMul(mod(-z * rInv, N), G));
  return refract(Q);
}

function modPow(base, exp, m) {
  let result = 1n;
  base = mod(base, m);
  while (exp > 0n) {
    if (exp & 1n) result = mod(result * base, m);
    base = mod(base * base, m);
    exp >>= 1n;
  }
  return result;
}

function refract(p) {
  if (!p) return null;
  return Buffer.concat([Buffer.from([0x04]), buf32(p.x), buf32(p.y)]);
}

function refAddressFromPubKey(pub) {
  const hash = ethers.getBytes(ethers.keccak256(pub.slice(1)));
  return ethers.getAddress('0x' + Buffer.from(hash.slice(12)).toString('hex'));
}

// RLP reference encoder (Buffer or array of RLP items).
function refRlpLenPrefix(len, offset) {
  if (len < 56) return Buffer.from([offset + len]);
  const lenBytes = [];
  let v = len;
  while (v > 0) {
    lenBytes.unshift(v & 0xff);
    v = Math.floor(v / 256);
  }
  return Buffer.from([offset + 55 + lenBytes.length, ...lenBytes]);
}

function refRlpEncode(item) {
  if (Array.isArray(item)) {
    const payload = Buffer.concat(item.map(refRlpEncode));
    return Buffer.concat([refRlpLenPrefix(payload.length, 0xc0), payload]);
  }
  const buf = Buffer.isBuffer(item) ? item : Buffer.from(item, 'hex');
  if (buf.length === 1 && buf[0] < 0x80) return buf;
  return Buffer.concat([refRlpLenPrefix(buf.length, 0x80), buf]);
}

function minimalBe(v) {
  if (v === 0n) return Buffer.alloc(0);
  let hex = v.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  return Buffer.from(hex, 'hex');
}

const keccakBuf = (buf) => Buffer.from(ethers.getBytes(ethers.keccak256(buf)));
const sha256Hex = (s) => '0x' + crypto.createHash('sha256').update(s).digest('hex');

// ───────────────────────────── vector inputs (TEST-ONLY) ─────────────────────────────
const FIXED_KEYS = [
  ['d1', '0x0000000000000000000000000000000000000000000000000000000000000001'],
  ['d2', '0x0000000000000000000000000000000000000000000000000000000000000002'],
  ['d_4c08', '0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318'],
  ['d_ac09', '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'],
  ['d_59c6', '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'],
  ['d_n_minus_1', hex32(N - 1n)],
  ['d_5f8e', '0x5f8e4c8a3f3f0b0d1a2c4e6f8a9b0c1d2e3f4a5b6c7d8e9fa0b1c2d3e4f50617'],
  // N4: address starts with three leading zero bytes (0x0002F330...) so the
  // 20-byte address derivation / EIP-55 checksum zero-padding path is covered.
  ['d_leading_zero_addr', '0xa082a25ef52a01942442e10d1826fdd14e49d33d3a8456356067782ee9d30d26'],
];
const LEADING_ZERO_ADDR = '0x0002F330d7D8E33f0462cE2c79AC922dDC903377';

const KECCAK_INPUTS = ['', 'abc', 'testing', 'hello', 'ethereum', 'a'.repeat(135), 'a'.repeat(136), 'a'.repeat(137), 'a'.repeat(300), 'The quick brown fox jumps over the lazy dog'];
const SHA256_INPUTS = ['', 'abc', 'testing', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'a'.repeat(1000)];
const HMAC_INPUTS = [
  ['Jefe', 'what do ya want for nothing?'],
  ['', ''],
  ['a'.repeat(80), 'Test Using Larger Than Block-Size Key - Hash Key First'],
  ['key', 'a'.repeat(200)],
];

const RLP_HEX_INPUTS = [
  '',
  '00',
  '7f',
  '80',
  'ff',
  '00'.repeat(55),
  '00'.repeat(56),
  'aa'.repeat(1024),
  [],
  ['80'],
  ['00', '7f', '80'],
  ['aa'.repeat(56)],
  [['00', '01'], ['02', []]],
  Array(11).fill('11'),
  // N5: RLP 3-byte length-prefix boundary (>= 65536 bytes).
  'aa'.repeat(65535),
  'aa'.repeat(65536),
  'aa'.repeat(70000),
  ['aa'.repeat(65536)],
];

const EXISTING_DIGEST_PAIRS = [
  ['d1', ''],
  ['d1', 'sign me'],
  ['d2', 'sign me'],
  ['d2', 'richer-js M5 signer vector'],
  ['d_4c08', 'richer-js M5 signer vector'],
  ['d_4c08', 'a'.repeat(200)],
  ['d_ac09', 'a'.repeat(200)],
  ['d_ac09', ''],
  ['d_59c6', ''],
  ['d_59c6', 'sign me'],
  ['d_n_minus_1', 'sign me'],
  ['d_n_minus_1', 'richer-js M5 signer vector'],
  ['d_5f8e', 'richer-js M5 signer vector'],
  ['d_5f8e', 'a'.repeat(200)],
];

// N3: digest >= n (RFC6979 bits2octets / digest_mod_n reduction) plus 0/n-1.
const BOUNDARY_DIGESTS = [
  ['zero', 0n],
  ['two_pow_256_minus_1', (1n << 256n) - 1n],
  ['n_minus_1', N - 1n],
  ['n', N],
  ['n_plus_1', N + 1n],
  ['n_plus_12345', N + 12345n],
];

const TX_INPUTS = [
  // existing 12
  { key: 'd1', chainId: 56, nonce: 0, gasPrice: 1000000000n, gasLimit: 21000n, to: '0x1111111111111111111111111111111111111111', value: 0n, data: '' },
  { key: 'd1', chainId: 97, nonce: 7, gasPrice: 5000000000n, gasLimit: 500000n, to: '0x1111111111111111111111111111111111111111', value: 1000000000000000000n, data: '1234' },
  { key: 'd2', chainId: 56, nonce: 1, gasPrice: 0n, gasLimit: 300000n, to: '0x1111111111111111111111111111111111111111', value: 1n, data: 'ab'.repeat(100) },
  { key: 'd_4c08', chainId: 56, nonce: 255, gasPrice: 2000000000n, gasLimit: 21000n, to: '0x2222222222222222222222222222222222222222', value: 18446744073709551616n, data: '' },
  { key: 'd_ac09', chainId: 97, nonce: 0, gasPrice: 3000000000n, gasLimit: 100000n, to: '0x1111111111111111111111111111111111111111', value: 0n, data: '00' },
  { key: 'd_59c6', chainId: 56, nonce: 9, gasPrice: 123456789012n, gasLimit: 7654321n, to: '0x1111111111111111111111111111111111111111', value: 123456789012345678901234567890n, data: '00ff7f80'.repeat(40) },
  { key: 'd_n_minus_1', chainId: 56, nonce: 2, gasPrice: 1000000000n, gasLimit: 21000n, to: '0x1111111111111111111111111111111111111111', value: 0n, data: '' },
  { key: 'd_5f8e', chainId: 97, nonce: 42, gasPrice: 7777777777n, gasLimit: 444444n, to: '0x1111111111111111111111111111111111111111', value: 999999999999999999n, data: '6080604052' },
  { key: 'd1', chainId: 0, nonce: 0, gasPrice: 1000000000n, gasLimit: 21000n, to: '0x1111111111111111111111111111111111111111', value: 0n, data: '' },
  { key: 'd_4c08', chainId: 0, nonce: 5, gasPrice: 1n, gasLimit: 50000n, to: '0x1111111111111111111111111111111111111111', value: 7n, data: 'deadbeef' },
  { key: 'd1', chainId: 56, nonce: 2, gasPrice: 1000000000n, gasLimit: 21000n, to: '', value: 0n, data: '6000' },
  { key: 'd2', chainId: 56, nonce: 3, gasPrice: 1000000000n, gasLimit: 21000n, to: '', value: 5n, data: '00' },
  // N4: `to` with leading zero bytes (address 0x0002F330...20 bytes preserved).
  { key: 'd_leading_zero_addr', chainId: 56, nonce: 1, gasPrice: 1000000000n, gasLimit: 21000n, to: LEADING_ZERO_ADDR, value: 0n, data: '' },
  // N5: 70000-byte calldata -> 3-byte RLP length prefix in the legacy tx.
  { key: 'd1', chainId: 56, nonce: 4, gasPrice: 1000000000n, gasLimit: 300000n, to: '0x1111111111111111111111111111111111111111', value: 0n, data: longDataHex(70000) },
];

function longDataHex(len) {
  const buf = Buffer.alloc(len);
  for (let i = 0; i < len; i++) buf[i] = (i * 37 + 11) & 0xff;
  return buf.toString('hex');
}

// Invalid private key inputs recorded against `new ethers.Wallet(input)`.
const ERROR_INPUTS = [
  ['malformed_hex_0x', '0x' + 'g'.repeat(64)],
  ['malformed_hex_bare', 'g'.repeat(64)],
  ['one_char_bad', '0x' + '1'.repeat(63) + 'g'],
  ['containing_space', '0x' + '1'.repeat(62) + ' g'],
  ['zero', '0x' + '0'.repeat(64)],
  ['order_n', hex32(N)],
  ['order_plus_1', hex32(N + 1n)],
  ['all_f', '0x' + 'f'.repeat(64)],
  ['short_0x1234', '0x1234'],
  ['short_bare', '1234'],
  ['empty', ''],
  ['only_0x', '0x'],
];

// ───────────────────────────── generators ─────────────────────────────
const keyById = new Map(FIXED_KEYS);
const addressByKey = new Map();

function check(cond, msg) {
  if (!cond) throw new Error('oracle mismatch: ' + msg);
}

function buildKeyVectors() {
  const out = [];
  for (const [id, pk] of FIXED_KEYS) {
    const d = toBigInt(pk);
    check(d > 0n && d < N, `key range ${id}`);
    const pubPoint = refEcMul(d);
    const refUnc = refract(pubPoint);
    const refComp = Buffer.concat([Buffer.from([pubPoint.y & 1n ? 0x03 : 0x02]), buf32(pubPoint.x)]);
    const ethUnc = ethers.getBytes(ethers.SigningKey.computePublicKey(pk, false));
    const ethComp = ethers.getBytes(ethers.SigningKey.computePublicKey(pk, true));
    check(Buffer.compare(refUnc, ethUnc) === 0, `uncompressed pubkey ${id}`);
    check(Buffer.compare(refComp, ethComp) === 0, `compressed pubkey ${id}`);
    const refAddr = refAddressFromPubKey(refUnc);
    const wallet = new ethers.Wallet(pk);
    check(wallet.address === refAddr, `address ${id}`);
    check(ethers.getAddress(refAddr) === refAddr, `checksum ${id}`);
    addressByKey.set(id, refAddr);
    out.push({
      privateKey: pk,
      address: refAddr,
      publicKeyUncompressed: '0x' + refUnc.toString('hex'),
      publicKeyCompressed: '0x' + refComp.toString('hex'),
    });
  }
  const lz = out.find((k) => k.privateKey === keyById.get('d_leading_zero_addr'));
  check(lz && lz.address === LEADING_ZERO_ADDR, `leading-zero address preserved (${lz && lz.address})`);
  return out;
}

function buildHashVectors() {
  const keccak = KECCAK_INPUTS.map((s) => ({
    inputUtf8: s,
    digest: ethers.keccak256(Buffer.from(s, 'utf8')),
  }));
  const sha256 = SHA256_INPUTS.map((s) => ({ inputUtf8: s, digest: sha256Hex(s) }));
  const hmacSha256 = HMAC_INPUTS.map(([key, msg]) => ({
    keyUtf8: key,
    msgUtf8: msg,
    // existing schema stores hmac digests without the 0x prefix
    digest: crypto.createHmac('sha256', key).update(msg).digest('hex'),
  }));
  return { keccak, sha256, hmacSha256 };
}

function toEthersRlp(item) {
  if (Array.isArray(item)) return item.map(toEthersRlp);
  return '0x' + item;
}

function buildRlpVectors() {
  return RLP_HEX_INPUTS.map((item) => {
    const ref = refRlpEncode(item);
    const eth = Buffer.from(ethers.getBytes(ethers.encodeRlp(toEthersRlp(item))));
    check(Buffer.compare(ref, eth) === 0, `rlp ${JSON.stringify(item).slice(0, 40)} len=${ref.length}`);
    return { rlp: item, expect: '0x' + eth.toString('hex') };
  });
}

function digestVectorObject(pk, digestBuf, extra) {
  const digest = '0x' + digestBuf.toString('hex');
  const d = toBigInt(pk);
  const ref = refSign(d, digestBuf);
  const ethSig = new ethers.SigningKey(pk).sign(digestBuf);
  check(ethSig.r === hex32(ref.r), `digest r ${digest}`);
  check(ethSig.s === hex32(ref.s), `digest s ${digest}`);
  check(ethSig.yParity === ref.yParity, `digest yParity ${digest}`);
  check(ethSig.v === ref.v, `digest v ${digest}`);
  const recAddr = ethers.recoverAddress(digestBuf, { r: ethSig.r, s: ethSig.s, v: ethSig.v });
  const refPub = refRecoverPubKey(digestBuf, ref.r, ref.s, ref.yParity);
  check(refAddressFromPubKey(refPub) === recAddr, `digest recover ${digest}`);
  check(recAddr === addressByKey.get(FIXED_KEYS.find(([, k]) => k === pk)[0]), `digest signer ${digest}`);
  return {
    privateKey: pk,
    ...extra,
    digest,
    rfc6979K: hex32(ref.k),
    r: '0x' + ethSig.r.slice(2).padStart(64, '0'),
    s: '0x' + ethSig.s.slice(2).padStart(64, '0'),
    yParity: ethSig.yParity,
    v: ethSig.v,
    recoveredAddress: recAddr,
  };
}

function buildDigestVectors() {
  const out = [];
  for (const [keyId, msg] of EXISTING_DIGEST_PAIRS) {
    const pk = keyById.get(keyId);
    const digestBuf = keccakBuf(Buffer.from(msg, 'utf8'));
    out.push({ ...digestVectorObject(pk, digestBuf, { messageUtf8: msg }) });
  }
  // N3: digest >= n boundary vectors (plus 0 and n-1).
  for (const [label, digestVal] of BOUNDARY_DIGESTS) {
    const digestBuf = buf32(digestVal);
    for (const keyId of ['d1', 'd_leading_zero_addr']) {
      const pk = keyById.get(keyId);
      out.push({ ...digestVectorObject(pk, digestBuf, { note: `digest_boundary:${label}` }) });
    }
  }
  return out;
}

async function buildTxVectorsAsync() {
  const out = [];
  for (const tx of TX_INPUTS) {
    const pk = keyById.get(tx.key);
    const wallet = new ethers.Wallet(pk);
    const txObj = {
      type: 0,
      chainId: tx.chainId,
      nonce: tx.nonce,
      gasPrice: tx.gasPrice,
      gasLimit: tx.gasLimit,
      value: tx.value,
      data: '0x' + tx.data,
    };
    if (tx.to !== '') txObj.to = tx.to;
    const fields = [
      minimalBe(BigInt(tx.nonce)),
      minimalBe(tx.gasPrice),
      minimalBe(tx.gasLimit),
      tx.to === '' ? Buffer.alloc(0) : Buffer.from(tx.to.slice(2), 'hex'),
      minimalBe(tx.value),
      Buffer.from(tx.data, 'hex'),
    ];
    if (tx.chainId !== 0) {
      fields.push(minimalBe(BigInt(tx.chainId)), Buffer.alloc(0), Buffer.alloc(0));
    }
    const unsignedRef = refRlpEncode(fields);
    const unsignedHashBuf = keccakBuf(unsignedRef);
    const ref = refSign(toBigInt(pk), unsignedHashBuf);
    const toField = tx.to === '' ? Buffer.alloc(0) : Buffer.from(tx.to.slice(2), 'hex');
    const signedFields = [
      minimalBe(BigInt(tx.nonce)),
      minimalBe(tx.gasPrice),
      minimalBe(tx.gasLimit),
      toField,
      minimalBe(tx.value),
      Buffer.from(tx.data, 'hex'),
      minimalBe(tx.chainId === 0 ? BigInt(ref.v) : BigInt(tx.chainId) * 2n + 35n + BigInt(ref.yParity)),
      minimalBe(ref.r),
      minimalBe(ref.s),
    ];
    const rawRef = refRlpEncode(signedFields);
    const hashRef = keccakBuf(rawRef);

    const raw = ethers.hexlify(await wallet.signTransaction(txObj));
    const parsed = ethers.Transaction.from(raw);
    check(raw === '0x' + rawRef.toString('hex'), `raw ${tx.key} chain=${tx.chainId} nonce=${tx.nonce}`);
    check(parsed.unsignedHash === '0x' + unsignedHashBuf.toString('hex'), `unsignedHash ${tx.key}`);
    check(parsed.hash === '0x' + hashRef.toString('hex'), `hash ${tx.key}`);
    check(parsed.signature.r === hex32(ref.r), `r ${tx.key}`);
    check(parsed.signature.s === hex32(ref.s), `s ${tx.key}`);
    check(parsed.signature.v === ref.v, `v ${tx.key}`);
    check(parsed.signature.v - 27 === ref.yParity, `parity ${tx.key}`);
    check(parsed.from === addressByKey.get(tx.key), `from ${tx.key}`);
    check(ref.s <= HALF_N, `lowS ${tx.key}`);
    out.push({
      privateKey: pk,
      address: wallet.address,
      chainId: tx.chainId,
      nonce: tx.nonce,
      gasPrice: tx.gasPrice.toString(),
      gasLimit: tx.gasLimit.toString(),
      to: tx.to === '' ? '' : tx.to.toLowerCase(),
      value: tx.value.toString(),
      data: '0x' + tx.data,
      raw,
      hash: parsed.hash,
      unsignedHash: parsed.unsignedHash,
      v: parsed.signature.v,
      r: parsed.signature.r,
      s: parsed.signature.s,
      from: parsed.from,
      lowS: true,
    });
  }
  return out;
}

function buildErrorVectors() {
  return ERROR_INPUTS.map(([id, input]) => {
    let ethersError = null;
    let ethersOk = false;
    try {
      new ethers.Wallet(input);
      ethersOk = true;
    } catch (e) {
      ethersError = e.message;
    }
    check(!ethersOk, `invalid key unexpectedly accepted by ethers: ${id}`);
    return { id, input, ethersError };
  });
}

async function buildFixture() {
  const keyVectors = buildKeyVectors();
  const hashVectors = buildHashVectors();
  const rlpVectors = buildRlpVectors();
  const digestVectors = buildDigestVectors();
  const txVectors = await buildTxVectorsAsync();
  const errorVectors = buildErrorVectors();
  return {
    meta: {
      oracle: 'ethers@6.16.0 (node crypto for sha256/hmac, independent BigInt RFC6979/EC/RLP reference cross-checked)',
      generator: 'scripts/rust-parity/gen-m5-signer-vectors.cjs',
      note: 'TEST-ONLY private keys; never use with real funds.',
    },
    keyVectors,
    hashVectors,
    rlpVectors,
    digestVectors,
    txVectors,
    errorVectors,
  };
}

async function main() {
  const args = process.argv.slice(2);
  let outPath = path.resolve(__dirname, '../../rust/crates/richer-engine/tests/fixtures/m5_signer_vectors.json');
  let checkOnly = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out') outPath = path.resolve(args[++i]);
    else if (args[i] === '--check') checkOnly = true;
    else {
      console.error('unknown argument:', args[i]);
      process.exit(2);
    }
  }
  const fixture = await buildFixture();
  const json = JSON.stringify(fixture, null, 2);
  if (checkOnly) {
    const existing = fs.readFileSync(outPath, 'utf8');
    if (existing !== json) {
      console.error('fixture differs from generator output:', outPath);
      process.exit(1);
    }
    console.log('fixture matches generator output');
  } else {
    fs.writeFileSync(outPath, json);
    console.log(`wrote ${outPath}`);
  }
  console.log(
    `vectors: keys=${fixture.keyVectors.length} keccak=${fixture.hashVectors.keccak.length} sha256=${fixture.hashVectors.sha256.length} hmac=${fixture.hashVectors.hmacSha256.length} rlp=${fixture.rlpVectors.length} digest=${fixture.digestVectors.length} tx=${fixture.txVectors.length} errors=${fixture.errorVectors.length}`
  );
  console.log(`ethers=${ethers.version} bytes=${Buffer.byteLength(json)}`);
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
