#!/usr/bin/env node
'use strict';
// T317 点位仿真（只读；182 跑，cwd=任一工作树——只读 config/rosters 与 tick cache）：
//   对三个市场窗（w2 / w3 / w4）时间窗通道的全部 token，按链上真序逐 tick 走一遍，as-of 检测两类「点位」信号，
//   并量每个信号之后的真实价格路径。全部判定只用该 tick 及之前的 tick（不偷看未来）。
//   点位①「有支撑的前期大幅回调」：票龄早期、近期出现过明显高于发行价的高点、自高点大幅回调、在低点附近出现第一笔抬价买单
//   点位②「持续下跌后稳住的低点」：自高点持续下跌一段时间且跌幅深、低点已过去一段时间且没再创新低、近 30 秒横住、成交重新出现
// 产出：OUT=<json 路径> 每个信号的 as-of 读数与事后路径；stdout 打印各变体的汇总。
const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');
const path = require('path');
const CACHE = process.env.CACHE_DIR || '/home/ubuntu/richer-js/data/tick-cache/backtest';
const ROOT = process.cwd();
const OUT = process.env.OUT;
const WINS = JSON.parse(process.env.WINS_JSON);
const DUST = 0.001;
const fam = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/rosters/famous-copy-wallets.json'), 'utf8'));
const FAMOUS = new Set((fam.wallets || []).filter((w) => typeof w === 'string').map((w) => w.toLowerCase()));
const smj = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/rosters/smartmoney-accum.json'), 'utf8'));
const sm = smj.sources && smj.sources.smartmoney;
const SMART = new Set(Array.isArray(sm) ? sm.map((x) => String(typeof x === 'string' ? x : (x.address || x.wallet || x)).toLowerCase()) : Object.keys(sm || {}).map((k) => k.toLowerCase()));

// 判据（宽松超集；更严的子集在本地按读数再切）：
//   T1 点位①「有支撑的前期大幅回调」：票龄 20~300s ∧ 历史最高 ≥1.6×首价 ∧ 自最高回撤 ≥25% ∧ 高点在 150s 内 ∧ 本笔是买单 ∧ 高于回撤低点 1%~15%
//   T2 点位②「持续下跌后稳住的低点」：票龄 ≥60s ∧ 最高 ≥1.6×首价 ∧ 自最高回撤 ≥35% ∧ 高点在 ≥90s 前 ∧ 低点已过去 ≥20s ∧ 不比低点低 3% 以上
//                                     ∧ 近 30 秒振幅 ≤12% ∧ 近 60 秒有买入
//   BASE 本臂（V4）实际买点：按买信号时刻取 ≤该时刻的最后一笔 tick 作为入场
const V = {
  T1: { type: 1, hot: 1.6, dd: 0.25, sincePeakMax: 150, turnLo: 1.01, turnHi: 1.15, ageMin: 20, ageMax: 300 },
  T2: { type: 2, hot: 1.6, dd: 0.35, sincePeakMin: 90, lowAgeMin: 20, noNewLow: 0.97, flatWin: 30, flat: 0.12, buys60: 1, ageMin: 60 },
};
const KEYS = Object.keys(V);
const TPS = [0.05, 0.10, 0.15, 0.20, 0.30, 0.50];
const SLS = [-0.08, -0.10, -0.15, -0.20, -0.30];
const BASE = process.env.BASE_FILE && fs.existsSync(process.env.BASE_FILE) ? JSON.parse(fs.readFileSync(process.env.BASE_FILE, 'utf8')) : {};

async function loadWindow(dir) {
  const byTok = new Map();
  let rows = 0;
  for (const plat of ['flap', 'fourmeme']) {
    const f = path.join(CACHE, dir, plat + '.jsonl.gz');
    if (!fs.existsSync(f)) continue;
    const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(zlib.createGunzip()), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line) continue;
      let r; try { r = JSON.parse(line); } catch (e) { continue; }
      rows++;
      const price = Number(r.price_bnb), bnb = Number(r.bnb_amount);
      if (!(price > 0) || !(bnb >= DUST) || r.price_outlier === true || r.price_outlier === 't' || r.price_outlier === 'true') continue;
      const bn = Number(r.block_number), li = Number(r.log_index), ms = Date.parse(r.block_time);
      if (!(bn >= 0) || !isFinite(ms)) continue;
      const a = String(r.token_address).toLowerCase();
      let arr = byTok.get(a); if (!arr) { arr = []; byTok.set(a, arr); }
      arr.push({ bn, li, ms, p: price, buy: r.trade_type === 'buy', bnb, w: String(r.sender_address || r.trader_address || '').toLowerCase() });
    }
  }
  for (const arr of byTok.values()) arr.sort((x, y) => x.bn - y.bn || x.li - y.li || x.ms - y.ms);
  return { byTok, rows };
}

// 事后路径：止盈/止损阶梯（先到谁）+ 60 分钟末价 + 各窗内最大涨幅/最大跌幅
function outcome(T, i) {
  const pe = T.p[i], t0 = T.ms[i], n = T.p.length;
  const lad = {};
  let open = 0;
  for (const tp of TPS) for (const sl of SLS) { lad[(tp * 100) + '|' + (sl * 100)] = 0; open++; }
  let mn = 0, mx = 0, mfe1 = 0, mfe5 = 0, mfe10 = 0, mfe30 = 0, mae5 = 0, endp = pe, endMs = t0, hold20 = null;
  for (let j = i + 1; j < n; j++) {
    const dt = T.ms[j] - t0;
    if (dt > 3600000) break;
    const p = T.p[j], r = p / pe - 1;
    mn = Math.min(mn, r); mx = Math.max(mx, r); endp = p; endMs = T.ms[j];
    if (dt <= 60000) mfe1 = Math.max(mfe1, r);
    if (dt <= 300000) { mfe5 = Math.max(mfe5, r); mae5 = Math.min(mae5, r); }
    if (dt <= 600000) mfe10 = Math.max(mfe10, r);
    if (dt <= 1800000) mfe30 = Math.max(mfe30, r);
    if (open > 0) {
      for (const tp of TPS) { if (r < tp) continue; for (const sl of SLS) { const k = (tp * 100) + '|' + (sl * 100); if (lad[k] === 0) { lad[k] = 1; open--; if (tp === 0.20 && sl === -0.15 && hold20 === null) hold20 = dt / 1000; } } }
      for (const sl of SLS) { if (r > sl) continue; for (const tp of TPS) { const k = (tp * 100) + '|' + (sl * 100); if (lad[k] === 0) { lad[k] = -1; open--; if (tp === 0.20 && sl === -0.15 && hold20 === null) hold20 = dt / 1000; } } }
    }
  }
  return { lad: Object.values(lad).join(''), last: +(endp / pe - 1).toFixed(4), mn: +mn.toFixed(4), mx: +mx.toFixed(4), mfe1: +mfe1.toFixed(4), mfe5: +mfe5.toFixed(4), mae5: +mae5.toFixed(4), mfe10: +mfe10.toFixed(4), mfe30: +mfe30.toFixed(4), hold20: hold20 == null ? null : Math.round(hold20), span: Math.round((endMs - t0) / 1000) };
}
const LADKEYS = []; for (const tp of TPS) for (const sl of SLS) LADKEYS.push([(tp * 100) + '|' + (sl * 100), tp, sl]);

// 某个 tick 时刻 i 的 as-of 读数（只用 ≤i 的 tick）
function features(T, st, i) {
  const t = T.ms[i], p = T.p[i];
  const { t0, p0, peak, peakMs, mn, mnMs, f, s, j10, j30, j60, fseen, sseen, famLastMs, smaLastMs } = st;
  let bb10 = 0, sb10 = 0, nb10 = 0, ns10 = 0, buyers10 = new Set(), bb60 = 0, sb60 = 0, buys60 = 0, buyers60 = new Set(), hi30 = 0, lo30 = Infinity;
  for (let k = Math.max(j10, 0); k <= i; k++) { if (T.buy[k]) { bb10 += T.bnb[k]; nb10++; buyers10.add(T.w[k]); } else { sb10 += T.bnb[k]; ns10++; } }
  for (let k = Math.max(j30, 0); k <= i; k++) { hi30 = Math.max(hi30, T.p[k]); lo30 = Math.min(lo30, T.p[k]); }
  for (let k = Math.max(j60, 0); k <= i; k++) { if (T.buy[k]) { bb60 += T.bnb[k]; buys60++; buyers60.add(T.w[k]); } else sb60 += T.bnb[k]; }
  // 自高点这一段下跌里、买过名单钱包的数量与最后一笔名单买入距今秒数
  return { age: +((t - t0) / 1000).toFixed(1), hot: +(peak / p0).toFixed(3), dd: +(1 - mn / peak).toFixed(4), sincePeak: Math.round((t - peakMs) / 1000), lowAge: Math.round((t - mnMs) / 1000),
    flat: hi30 === Infinity || lo30 === Infinity ? null : +(hi30 / lo30 - 1).toFixed(4), bounce: +(p / mn - 1).toFixed(4),
    bb10: +bb10.toFixed(3), sb10: +sb10.toFixed(3), nb10, ns10, buyers10: buyers10.size, bb60: +bb60.toFixed(3), sb60: +sb60.toFixed(3), buys60, buyers60: buyers60.size,
    fam: f, sma: s, famAgo: fseen.size ? Math.round((t - famLastMs) / 1000) : null, smaAgo: sseen.size ? Math.round((t - smaLastMs) / 1000) : null,
    lastBuy: T.buy[i] ? 1 : 0, peak: +peak.toFixed(12), p: +p.toFixed(12) };
}

function simulate(addr, T, bases) {
  const n = T.p.length; if (n < 8) return [];
  const out = [];
  const st = { t0: T.ms[0], p0: T.p[0], peak: T.p[0], peakMs: T.ms[0], mn: T.p[0], mnMs: T.ms[0], f: 0, s: 0, j10: 0, j30: 0, j60: 0, fseen: new Set(), sseen: new Set(), famLastMs: 0, smaLastMs: 0 };
  const fired = {};
  const baseList = (bases || []).slice().sort((a, b) => a[1] - b[1]);
  let bi = 0;
  for (let i = 0; i < n; i++) {
    const t = T.ms[i], p = T.p[i];
    if (T.buy[i]) { const w = T.w[i]; if (FAMOUS.has(w)) { if (!st.fseen.has(w)) { st.fseen.add(w); st.f++; } st.famLastMs = t; } if (SMART.has(w)) { if (!st.sseen.has(w)) { st.sseen.add(w); st.s++; } st.smaLastMs = t; } }
    if (p > st.peak) { st.peak = p; st.peakMs = t; st.mn = p; st.mnMs = t; } else if (p <= st.mn) { st.mn = p; st.mnMs = t; }
    while (T.ms[st.j10] <= t - 10000) st.j10++;
    while (T.ms[st.j30] <= t - 30000) st.j30++;
    while (T.ms[st.j60] <= t - 60000) st.j60++;
    // 基线：本臂实际买点（≤该时刻的最后一笔 tick = 本 tick）
    while (bi < baseList.length && baseList[bi][1] >= t && (i + 1 >= n || T.ms[i + 1] > baseList[bi][1])) {
      const b = baseList[bi];
      if (b[1] >= T.ms[0]) out.push({ key: 'BASE', win: b[2], addr, i, pnl: b[3], ...features(T, st, i), ...outcome(T, i) });
      bi++;
    }
    const age = (t - st.t0) / 1000;
    if (age < 20) continue;
    for (const key of KEYS) {
      if (fired[key]) continue;
      const v = V[key];
      const hot = st.peak / st.p0, dd = 1 - st.mn / st.peak, sincePeak = (t - st.peakMs) / 1000, lowAge = (t - st.mnMs) / 1000, bounce = p / st.mn - 1;
      if (hot < v.hot || dd < v.dd || age < v.ageMin) continue;
      if (v.type === 1) {
        if (age > v.ageMax || sincePeak > v.sincePeakMax) continue;
        if (!T.buy[i] || bounce < v.turnLo - 1 || bounce > v.turnHi - 1) continue;
      } else {
        if (sincePeak < v.sincePeakMin || lowAge < v.lowAgeMin || p < st.mn * v.noNewLow) continue;
        let hi30 = 0, lo30 = Infinity; for (let k = Math.max(st.j30, 0); k <= i; k++) { hi30 = Math.max(hi30, T.p[k]); lo30 = Math.min(lo30, T.p[k]); }
        let buys60 = 0; for (let k = Math.max(st.j60, 0); k <= i; k++) if (T.buy[k]) buys60++;
        if (hi30 / lo30 - 1 > v.flat || buys60 < v.buys60) continue;
      }
      fired[key] = true;
      out.push({ key, addr, i, ...features(T, st, i), ...outcome(T, i) });
    }
  }
  // 买点时刻落在末笔 tick 之后的基线（取末笔）
  for (; bi < baseList.length; bi++) { const b = baseList[bi]; out.push({ key: 'BASE', win: b[2], addr, i: n - 1, pnl: b[3], ...features(T, st, n - 1), ...outcome(T, n - 1), afterLast: 1 }); }
  return out;
}

(async () => {
  const all = [];
  for (const [win, dir] of Object.entries(WINS)) {
    const t1 = Date.now();
    const { byTok, rows } = await loadWindow(dir);
    const baseBy = {};
    for (const [a, ms, pnl] of (BASE[win] || [])) (baseBy[a] = baseBy[a] || []).push([a, ms, win, pnl]);
    const res = []; let nTok = 0;
    for (const [addr, rws] of byTok) {
      nTok++;
      const T = { p: rws.map((x) => x.p), ms: rws.map((x) => x.ms), buy: rws.map((x) => x.buy), bnb: rws.map((x) => x.bnb), w: rws.map((x) => x.w) };
      for (const s of simulate(addr, T, baseBy[addr])) res.push({ win, ...s });
    }
    console.log(`${win} ${dir}｜缓存行 ${rows}｜token ${nTok}｜信号 ${res.length}（T1 ${res.filter((x) => x.key === 'T1').length} / T2 ${res.filter((x) => x.key === 'T2').length} / BASE ${res.filter((x) => x.key === 'BASE').length}）｜耗时 ${((Date.now() - t1) / 1000).toFixed(0)}s`);
    all.push(...res);
  }
  if (OUT) { fs.writeFileSync(OUT, JSON.stringify({ tps: TPS, sls: SLS, ladKeys: LADKEYS.map((x) => x[0]), rows: all })); console.log('SIGNALS_WRITTEN ' + all.length + ' → ' + OUT); }
})().then(() => process.exit(0)).catch((e) => { console.error('FATAL ' + (e.stack || e)); process.exit(1); });
