#!/usr/bin/env node
'use strict';
// T321 点位仿真（只读；182 跑，cwd=任一含 config/rosters 的工作树——只读名单与 tick cache，不碰数据库）。
// 入库版 = 本地迭代 v2 ~ v5 的终版；历史版本（T1/T2/A/B/C 固定变体）保留在文件里以便复算台账 T321 的每个数字。
// 运行示例：
//   WINS_JSON='{"w2":"win-…","w3":"win-…","w4":"win-…"}' BASE_FILE=<本臂买点 json，可省> TRADES_FILE=<某实验的成交与买信号 json，可省> \
//   VARIANTS_JSON='[{"key":"D03","capMin":13,"ageMin":40,"ddMax":0.40,"riseMin":60}]' OUT=/tmp/point-sim.json \
//   node --max-old-space-size=8192 scripts/tmp-t321-point-sim.cjs
// 逐行分析（止盈止损阶梯解码 / 分桶 / 自举区间）在本地脚本里做，见交易台账 T321。
// 原说明：// T317 点位仿真（只读；182 跑，cwd=任一工作树——只读 config/rosters 与 tick cache）：
//   对三个市场窗（w2 / w3 / w4）时间窗通道的全部 token，按链上真序逐 tick 走一遍，as-of 检测两类「点位」信号，
//   并量每个信号之后的真实价格路径。全部判定只用该 tick 及之前的 tick（不偷看未来）。
//   点位①「有支撑的前期大幅回调」：票龄早期、近期出现过明显高于发行价的高点、自高点大幅回调、在低点附近出现第一笔抬价买单
//   点位②「持续下跌后稳住的低点」：自高点持续下跌一段时间且跌幅深、低点已过去一段时间且没再创新低、近 30 秒横住、成交重新出现
// 产出：OUT=<json 路径> 每个信号的 as-of 读数与事后路径；stdout 打印各变体的汇总。
// v3：① 每行带信号时刻 ms；② 另起三个独立触发的收紧变体 A / B / C（各自独立「首次成立」）；
//     ③ TRADES_FILE=<json>（{win:{trades:[[addr,ms,买1卖0,token量,输入,输出]…], sigs:[[addr,ms,类型]…]}}）→ 每行标
//     nBuyBefore=该实验里本信号之前这张票的成功买入笔数（0=首买腿可见且无持仓=增量候选）、held=此刻仍持仓、firstType=首买信号类型。
// v4：④ VARIANTS_JSON=<数组> 数据驱动的收紧变体（每个变体独立「首次成立」=引擎腿 maxTriggers:1 的语义）：
//     {key, capMin(入场市值线 B，价×10 亿), capMax, peakCapMin(历史高点市值线), ageMin=20, ageMax=300, ddMin=0.25, ddMax=1, sincePeakMax=150,
//      riseMin(首笔→历史高点用时下界 s), ratioMin(近 10 秒 买÷卖 下界), bounceLo=0.01, bounceHi=0.15, hotMin=1.6}
//     ★收紧定义必须用独立触发的变体量，不能在宽松信号的首次触发上事后过滤（后者=「首次宽松触发恰好人情」的子集，偏乐观）。
// v5：⑤ 变体加 riseMax（拉升用时上界）；⑥ 每行加名单「积极参与」读数（全部 as-of）：fB/sB=famous/聪明钱累计买入额、fShare=famous 买入÷全部买入×100、
//     fNet/sNet=famous/聪明钱净买入额（买−卖）、bigAgo=最近一笔 famous ≥0.09B 买入距今秒、fSell60=近 60 秒 famous 卖出额、
//     {f,s}{30,60}B/{f,s}{30,60}N=近 30/60 秒 famous/聪明钱买入额与独立钱包数、gN.<组>=famous 各行为组累计买入钱包数、gAgo.<组>=各组最近买入距今秒。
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
const FGRP = (fam.behavior && typeof fam.behavior === 'object') ? fam.behavior : {};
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
// 收紧变体（v3，各自独立首次触发；type=1 沿用点位①的基础形状，EXTRA=在该 tick 上追加的条件）：
//   A 点位① ∧ 入场市值 ≥12B（价×10 亿）∧ 票龄 ≥40s
//   B A ∧ 近 10 秒 买≥卖×0.5（买入支撑）
//   C 点位① ∧ 入场市值 ≥13B ∧ 票龄 ≥40s ∧ 近 10 秒 买≥卖×0.5 ∧ 高点在 60s 内
V.A = { type: 1, hot: 1.6, dd: 0.25, sincePeakMax: 150, turnLo: 1.01, turnHi: 1.15, ageMin: 40, ageMax: 300 };
V.B = { ...V.A };
V.C = { ...V.A, sincePeakMax: 60 };
const flow10 = (T, st, i) => { let bb = 0, sb = 0; for (let k = Math.max(st.j10, 0); k <= i; k++) { if (T.buy[k]) bb += T.bnb[k]; else sb += T.bnb[k]; } return sb > 0 ? bb / sb : (bb > 0 ? Infinity : null); };
const EXTRA = {
  A: (T, st, i) => T.p[i] * 1e9 >= 12,
  B: (T, st, i) => T.p[i] * 1e9 >= 12 && flow10(T, st, i) >= 0.5,
  C: (T, st, i) => T.p[i] * 1e9 >= 13 && flow10(T, st, i) >= 0.5,
};
// v4 数据驱动变体
const VARIANTS = process.env.VARIANTS_JSON ? JSON.parse(process.env.VARIANTS_JSON) : [];
for (const v of VARIANTS) {
  V[v.key] = { type: 1, hot: v.hotMin == null ? 1.6 : v.hotMin, dd: v.ddMin == null ? 0.25 : v.ddMin, sincePeakMax: v.sincePeakMax == null ? 150 : v.sincePeakMax, turnLo: (v.bounceLo == null ? 0.01 : v.bounceLo) + 1, turnHi: (v.bounceHi == null ? 0.15 : v.bounceHi) + 1, ageMin: v.ageMin == null ? 20 : v.ageMin, ageMax: v.ageMax == null ? 300 : v.ageMax };
  EXTRA[v.key] = (T, st, i) => {
    const p = T.p[i];
    const dd = 1 - st.mn / st.peak, rise = (st.peakMs - st.t0) / 1000;
    if (p * 1e9 < v.capMin) return false;
    if (v.capMax != null && p * 1e9 >= v.capMax) return false;
    if (v.peakCapMin != null && st.peak * 1e9 < v.peakCapMin) return false;
    if (dd > v.ddMax) return false;
    if (rise < (v.riseMin || 0)) return false;
    if (v.riseMax != null && rise >= v.riseMax) return false;
    if (v.ratioMin != null && !(flow10(T, st, i) >= v.ratioMin)) return false;
    return true;
  };
}
const KEYS = Object.keys(V);
const TRADES = process.env.TRADES_FILE && fs.existsSync(process.env.TRADES_FILE) ? JSON.parse(fs.readFileSync(process.env.TRADES_FILE, 'utf8')) : null;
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
    lastBuy: T.buy[i] ? 1 : 0, peak: +peak.toFixed(12), p: +p.toFixed(12), ...rosterActivity(t) };
}

// 名单「积极参与」读数（只用 ≤t 的名单买入/卖出事件）
function rosterActivity(t) {
  let fB = 0, sB = 0, fNet = 0, sNet = 0, bigAgo = null, fSell60 = 0, f30B = 0, f60B = 0, s30B = 0, s60B = 0;
  const f30N = new Set(), f60N = new Set(), s30N = new Set(), s60N = new Set(), gN = {}, gAgo = {};
  for (const e of rosterActivity.st.ev) {
    if (e.ms > t) continue;
    if (e.k === 'f') { fB += e.bnb; gN[e.g] = (gN[e.g] || 0) + 1; if (gAgo[e.g] === undefined) gAgo[e.g] = Math.round((t - e.ms) / 1000); if (e.bnb >= 0.09 && bigAgo === null) bigAgo = Math.round((t - e.ms) / 1000); } else sB += e.bnb;
    if (e.ms > t - 30000) { if (e.k === 'f') { f30B += e.bnb; f30N.add(e.w); } else { s30B += e.bnb; s30N.add(e.w); } }
    if (e.ms > t - 60000) { if (e.k === 'f') { f60B += e.bnb; f60N.add(e.w); } else { s60B += e.bnb; s60N.add(e.w); } }
  }
  for (const x of rosterActivity.st.fSell) { if (x.ms > t) continue; fNet -= x.bnb; if (x.ms > t - 60000) fSell60 += x.bnb; }
  for (const x of rosterActivity.st.sSell) { if (x.ms > t) continue; sNet -= x.bnb; }
  fNet += fB; sNet += sB;
  const out = { fB: +fB.toFixed(3), sB: +sB.toFixed(3), fShare: rosterActivity.st.totBuy > 0 ? +(100 * fB / rosterActivity.st.totBuy).toFixed(2) : 0, fNet: +fNet.toFixed(3), sNet: +sNet.toFixed(3), bigAgo, fSell60: +fSell60.toFixed(3), f30B: +f30B.toFixed(3), f60B: +f60B.toFixed(3), s30B: +s30B.toFixed(3), s60B: +s60B.toFixed(3), f30N: f30N.size, f60N: f60N.size, s30N: s30N.size, s60N: s60N.size, gN: JSON.stringify(gN), gAgo: JSON.stringify(gAgo) };
  return out;
}
function simulate(addr, T, bases) {
  const n = T.p.length; if (n < 8) return [];
  const out = [];
  const st = { t0: T.ms[0], p0: T.p[0], peak: T.p[0], peakMs: T.ms[0], mn: T.p[0], mnMs: T.ms[0], f: 0, s: 0, j10: 0, j30: 0, j60: 0, fseen: new Set(), sseen: new Set(), famLastMs: 0, smaLastMs: 0, ev: [], fSell: [], sSell: [], totBuy: 0 };
  const fired = {};
  const baseList = (bases || []).slice().sort((a, b) => a[1] - b[1]);
  let bi = 0;
  for (let i = 0; i < n; i++) {
    const t = T.ms[i], p = T.p[i];
    const w = T.w[i];
    if (T.buy[i]) {
      st.totBuy += T.bnb[i];
      if (FAMOUS.has(w)) { if (!st.fseen.has(w)) { st.fseen.add(w); st.f++; } st.famLastMs = t; st.ev.push({ ms: t, bnb: T.bnb[i], g: FGRP[w] || 'unknown', k: 'f', w }); }
      if (SMART.has(w)) { if (!st.sseen.has(w)) { st.sseen.add(w); st.s++; } st.smaLastMs = t; st.ev.push({ ms: t, bnb: T.bnb[i], g: null, k: 's', w }); }
    } else {
      if (FAMOUS.has(w)) st.fSell.push({ ms: t, bnb: T.bnb[i] });
      if (SMART.has(w)) st.sSell.push({ ms: t, bnb: T.bnb[i] });
    }
    if (p > st.peak) { st.peak = p; st.peakMs = t; st.mn = p; st.mnMs = t; } else if (p <= st.mn) { st.mn = p; st.mnMs = t; }
    while (T.ms[st.j10] <= t - 10000) st.j10++;
    while (T.ms[st.j30] <= t - 30000) st.j30++;
    while (T.ms[st.j60] <= t - 60000) st.j60++;
    // 基线：本臂实际买点（≤该时刻的最后一笔 tick = 本 tick）
    while (bi < baseList.length && baseList[bi][1] >= t && (i + 1 >= n || T.ms[i + 1] > baseList[bi][1])) {
      const b = baseList[bi];
      rosterActivity.st = st;
      if (b[1] >= T.ms[0]) out.push({ key: 'BASE', win: b[2], addr, i, ms: t, pnl: b[3], ...features(T, st, i), ...outcome(T, i) });
      bi++;
    }
    const age = (t - st.t0) / 1000;
    if (age < 20) continue;
    for (const key of KEYS) {
      if (fired[key]) continue;
      const v = V[key];
      const hot = st.peak / st.p0, dd = 1 - st.mn / st.peak, sincePeak = (t - st.peakMs) / 1000, lowAge = (t - st.mnMs) / 1000, bounce = p / st.mn - 1;
      if (hot < v.hot || dd < v.dd || age < v.ageMin) continue;
      if (EXTRA[key] && !EXTRA[key](T, st, i)) continue;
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
      rosterActivity.st = st;
      out.push({ key, addr, i, ms: t, ...features(T, st, i), ...outcome(T, i) });
    }
  }
  // 买点时刻落在末笔 tick 之后的基线（取末笔）
  rosterActivity.st = st;
  for (; bi < baseList.length; bi++) { const b = baseList[bi]; out.push({ key: 'BASE', win: b[2], addr, i: n - 1, ms: T.ms[n - 1], pnl: b[3], ...features(T, st, n - 1), ...outcome(T, n - 1), afterLast: 1 }); }
  return out;
}

// 持仓标注：该实验里本信号之前这张票的成功买入/卖出（按 created_at 虚拟时钟）
function annotate(rows, win, addr) {
  const e = TRADES && TRADES[win]; if (!e) return rows;
  const tr = (e.tradesBy && e.tradesBy[addr]) || [];
  const sg = (e.sigsBy && e.sigsBy[addr]) || [];
  for (const r of rows) {
    let nBuy = 0, held = 0;
    for (const k of tr) { if (k[1] > r.ms) break; if (k[2]) { nBuy++; held += k[3]; } else held -= k[3]; }
    r.nBuyBefore = nBuy; r.held = held > 1e-9 ? 1 : 0;
    const f = sg.find((x) => x[1] <= r.ms);
    r.firstType = f ? f[2] : null;
  }
  return rows;
}
(async () => {
  if (TRADES) for (const e of Object.values(TRADES)) { e.tradesBy = {}; e.sigsBy = {}; for (const t of e.trades.slice().sort((x, y) => x[1] - x[1])) (e.tradesBy[t[0]] = e.tradesBy[t[0]] || []).push(t); for (const s of e.sigs.slice().sort((x, y) => x[1] - x[1])) (e.sigsBy[s[0]] = e.sigsBy[s[0]] || []).push(s); }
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
      for (const s of annotate(simulate(addr, T, baseBy[addr]), win, addr)) res.push({ win, ...s });
    }
    console.log(`${win} ${dir}｜缓存行 ${rows}｜token ${nTok}｜信号 ${res.length}（` + KEYS.map((k) => k + ' ' + res.filter((x) => x.key === k).length).join(' / ') + `）｜耗时 ${((Date.now() - t1) / 1000).toFixed(0)}s`);
    all.push(...res);
  }
  if (OUT) { fs.writeFileSync(OUT, JSON.stringify({ tps: TPS, sls: SLS, ladKeys: LADKEYS.map((x) => x[0]), rows: all })); console.log('SIGNALS_WRITTEN ' + all.length + ' → ' + OUT); }
})().then(() => process.exit(0)).catch((e) => { console.error('FATAL ' + (e.stack || e)); process.exit(1); });
