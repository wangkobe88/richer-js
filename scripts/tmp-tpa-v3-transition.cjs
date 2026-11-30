// T266 只读取证：离线分类管线新旧两版在真实库行上的类别迁移（w1003 窗口全部可分类票）
//   A = 旧分类器 + 库返回序（只按 block_time 排序 = 今天 token_profiles 的产出方式）
//   B = 旧分类器 + 链上真序（只修排序）
//   C = 新分类器 + 链上真序（排序 + 块砸盘判据 = 重跑 token_profiles 后的产出）
// 用法（182，主树须是 T266 前的分类器；新分类器从提交导出到 /tmp/t266-cls/shared）：
//   git show fd9f582f:scripts/shared/token-classifier.js > /tmp/t266-cls/shared/token-classifier.js
//   git show fd9f582f:scripts/shared/classifier-constants.js > /tmp/t266-cls/shared/classifier-constants.js
require("dotenv").config({ path: require("path").join(__dirname, "../config/.env") });
const fs = require("fs");
const path = require("path");
const { dbManager } = require("../src/services/dbManager");
const OLD = require("./shared/token-classifier");                       // 182 主树（9544bbba，T266 前）
const NEW = require("/tmp/t266-cls/shared/token-classifier");
(async () => {
  const shapeDir = path.join(__dirname, "..", "data", "tmp-wash-shape");
  const toks = [];
  for (const f of fs.readdirSync(shapeDir).filter((x) => x.startsWith("win-20261003") && x.endsWith(".tokens.jsonl"))) {
    const plat = f.includes(".flap.") ? "flap" : "fourmeme";
    for (const l of fs.readFileSync(path.join(shapeDir, f), "utf8").split("\n").filter(Boolean)) {
      const t = JSON.parse(l);
      if (t.n >= 10 && t.maxMC > 0) toks.push({ tok: t.tok, plat, supply: t.supply, old: t.cat });
    }
  }
  console.log(`w1003 窗口可分类票 ${toks.length}（flap ${toks.filter((t) => t.plat === "flap").length} / fourmeme ${toks.filter((t) => t.plat === "fourmeme").length}）`);
  const db = dbManager.getClient();
  const transAC = {};   // 今天（A）→ 重跑后（C）
  const transBC = {};   // 只修排序（B）→ 重跑后（C）= 块砸盘判据的净效应
  const cnt = { A: {}, B: {}, C: {} };
  const inc = (o, k) => { o[k] = (o[k] || 0) + 1; };
  let done = 0, t0 = Date.now(), rowsTotal = 0;
  for (let i = 0; i < toks.length; i += 50) {
    const batch = toks.slice(i, i + 50);
    const raw = new Map(batch.map((t) => [t.tok, []]));
    for (let off = 0; ; off += 1000) {
      const { data, error } = await db.from("wss_price_ticks")
        .select("token_address,trader_address,trade_type,block_time,block_number,log_index,bnb_amount,price_bnb,price_usd,price_outlier")
        .in("token_address", batch.map((t) => t.tok)).order("block_time", { ascending: true }).range(off, off + 999);
      if (error) throw new Error("ticks: " + error.message);
      for (const r of data || []) raw.get(r.token_address).push(r);
      if (!data || data.length < 1000) break;
    }
    for (const t of batch) {
      const rows = raw.get(t.tok); rowsTotal += rows.length;
      const slimOld = rows.map((r) => OLD.mapDbTickRow(r)).filter(Boolean);           // 库返回序（旧 map 不带 logIndex）
      const slimNew = rows.map((r) => NEW.mapDbTickRow(r)).filter(Boolean);
      const chain = [...slimNew].sort((x, y) => x.ts - y.ts || x.blockNumber - y.blockNumber || (x.logIndex ?? 0) - (y.logIndex ?? 0));
      const a = OLD.classifyToken(slimOld, { totalSupply: t.supply }).category;
      const b = OLD.classifyToken(chain, { totalSupply: t.supply }).category;
      const c = NEW.classifyToken(chain, { totalSupply: t.supply }).category;
      for (const [k, v] of [["A", a], ["B", b], ["C", c]]) inc(cnt[k], v);
      inc(transAC, `${a}→${c}`);
      inc(transBC, `${b}→${c}`);
    }
    done += batch.length;
    if (done % 1000 === 0) console.log(`  已处理 ${done}/${toks.length}（${((Date.now() - t0) / 1000).toFixed(0)}s，行 ${rowsTotal}）`);
  }
  const show = (o) => JSON.stringify(Object.entries(o).sort((x, y) => y[1] - x[1]));
  const changed = (o) => Object.entries(o).filter(([k]) => { const [x, y] = k.split("→"); return x !== y; }).reduce((n, [, v]) => n + v, 0);
  console.log(`\n行数 ${rowsTotal}；类别变化：A→C（重跑前后）${changed(transAC)} 票 = 只修排序 A→B ${changed(transAC) - changed(transBC)} + 块砸盘判据 B→C ${changed(transBC)} 票`);
  console.log("A 旧码·库返回序（今天）:", show(cnt.A));
  console.log("B 旧码·链上真序（只修排序）:", show(cnt.B));
  console.log("C 新码·链上真序（重跑后）:", show(cnt.C));
  console.log("类别迁移 A→C:", show(transAC));
  console.log("类别迁移 B→C（块砸盘判据）:", show(transBC));
  fs.writeFileSync(path.join(__dirname, "..", "data", "tmp-tpa-v3-transition.json"), JSON.stringify({ n: toks.length, cnt, transAC, transBC }, null, 1));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
