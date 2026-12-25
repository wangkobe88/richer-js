#!/usr/bin/env node
// 临时（182 跑）：指定做市币票的「买点前逐 block 价格/涨幅明细」——验证「涨幅是不是被 1~2 个 block 占掉一大半」。
// 两种口径：①绝对涨幅贡献=相邻 block 末价差（后块-前块）÷ 总价差（fire价-首块价）；②百分比涨幅=后块价/前块价-1 ÷ 正百分比涨幅之和。
// 用法：node scripts/tmp-mm-block-detail.cjs <audit目录> <窗口> <tick缓存> <addr1> [addr2 ...]
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib'), readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const { locateFire, cutByTime, keyOf } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));
const [ADIR, W, CACHE, ...ADDRS] = process.argv.slice(2);
if (!ADIR || !W || !CACHE || !ADDRS.length) { console.error('用法：node scripts/tmp-mm-block-detail.cjs <audit目录> <w1|w2|w3> <tick缓存> <addr…>'); process.exit(2); }
const T = 'market_maker_regular_pit';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));
const want = new Set(ADDRS.map((a) => String(a).toLowerCase()));

async function loadTicks(dir) {
  const byToken = new Map();
  for (const plat of ['fourmeme', 'flap']) {
    for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
      const f = path.join(dir, name);
      if (!fs.existsSync(f)) continue;
      const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(gz ? zlib.createGunzip() : new (require('stream').PassThrough)()) });
      for await (const line of rl) {
        if (!line) continue;
        const t = JSON.parse(line);
        const a = String(t.token_address).toLowerCase();
        if (!want.has(a)) continue;
        let arr = byToken.get(a); if (!arr) { arr = []; byToken.set(a, arr); }
        arr.push({ ms: Date.parse(t.block_time), p: num(t.price_bnb), out: t.price_outlier === true, bnb: num(t.bnb_amount), buy: t.trade_type === 'BUY' || t.trade_type === 'buy', bn: num(t.block_number), li: num(t.log_index) });
      }
    }
  }
  for (const arr of byToken.values()) { arr.forEach((t, i) => { if (t.bn === null) t.bn = -1; if (t.li === null) t.li = i; }); arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li); }
  return byToken;
}

(async () => {
  const byToken = await loadTicks(CACHE);
  const f = path.join(ADIR, `audit-${W}.jsonl.gz`);
  const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(zlib.createGunzip()) });
  for await (const line of rl) {
    if (!line) continue;
    const x = JSON.parse(line);
    if (x.type !== T || !x.exec || !want.has(x.a)) continue;
    const arr = byToken.get(x.a);
    const loc = locateFire(arr, x.tf);
    const cut = loc.fire || cutByTime(arr, Date.parse(x.at));
    if (!arr || !cut) { console.log(`${x.sym} (${x.a.slice(0,10)}…) 无 tick / 无 fire`); continue; }
    const cutKey = keyOf(cut);
    const rel = arr.filter((t) => keyOf(t) <= cutKey && t.p > 0 && !t.out);
    // 每块末价
    const byBlock = new Map();
    for (const t of rel) { const k = t.bn; const cur = byBlock.get(k); if (!cur || keyOf(t) > keyOf(cur)) byBlock.set(k, t); }
    const blocks = [...byBlock.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t);
    console.log(`\n========== ${x.sym}  ${x.a}  (${W}, pnl ${x.pnl?.toFixed(4)}, max600 ${x.oc?.max600}, fire 块 ${cut.bn}) ==========`);
    const firstP = blocks[0].p, fireP = cut.p > 0 ? cut.p : blocks[blocks.length - 1].p;
    const totalAbs = fireP - firstP;
    console.log(`首块价 ${firstP.toExponential(4)} → fire 价 ${fireP.toExponential(4)}，总绝对涨幅 ${((fireP/firstP-1)*100).toFixed(1)}%（价差 ${totalAbs.toExponential(3)}）`);
    console.log('块号(相对)   末价         相对前块%       绝对价差贡献%');
    const gains = [];
    for (let i = 0; i < blocks.length; i++) {
      const pctPrev = i === 0 ? null : (blocks[i].p / blocks[i-1].p - 1) * 100;
      const absPrev = i === 0 ? null : blocks[i].p - blocks[i-1].p;
      const absShare = i === 0 || totalAbs <= 0 ? null : (absPrev / totalAbs) * 100;
      if (i > 0) gains.push({ abs: absPrev, pct: pctPrev });
      console.log(`${String(blocks[i].bn).padStart(10)}  ${blocks[i].p.toExponential(4)}  ${pctPrev===null?'    —':(pctPrev>=0?'+':'')+pctPrev.toFixed(1)+'%'}  ${absShare===null?'    —':(absShare>=0?'+':'')+absShare.toFixed(1)+'%'}`);
    }
    // 最大 1/2 块的绝对贡献与百分比占比
    gains.sort((a, b) => b.abs - a.abs);
    const abs1 = gains[0] ? gains[0].abs : 0, abs2 = gains.length >= 2 ? gains[0].abs + gains[1].abs : abs1;
    const absShare1 = totalAbs > 0 ? abs1 / totalAbs * 100 : null;
    const absShare2 = totalAbs > 0 ? abs2 / totalAbs * 100 : null;
    const posGains = gains.filter((g) => g.pct > 0);
    const sumPos = posGains.reduce((s, g) => s + g.pct, 0);
    const pctSorted = [...posGains].sort((a, b) => b.pct - a.pct);
    const p1 = pctSorted[0] ? pctSorted[0].pct : 0, p2 = pctSorted.length >= 2 ? pctSorted[0].pct + pctSorted[1].pct : p1;
    console.log(`\n★ 最大 1 块绝对涨幅贡献：${absShare1?.toFixed(1)}%  最大 2 块绝对涨幅贡献：${absShare2?.toFixed(1)}%（口径=价差占总价差）`);
    console.log(`★ 最大 1 块百分比涨幅/正涨幅和：${sumPos>0?(p1/sumPos*100).toFixed(1):'-'}%  最大 2 块：${sumPos>0?(p2/sumPos*100).toFixed(1):'-'}%`);
  }
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
