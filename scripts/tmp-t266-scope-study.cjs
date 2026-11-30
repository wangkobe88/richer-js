// T266 调研（182 只读）：token_profiles 重跑该回溯多久——ticks 日均量 / 近期新建票数 / 现有分类覆盖率
require("dotenv").config({ path: require("path").join(__dirname, "../config/.env") });
const { dbManager } = require("../src/services/dbManager");
(async () => {
  const db = dbManager.getClient();
  const { data: mx } = await db.from("wss_price_ticks").select("id,block_time").order("id", { ascending: false }).limit(1);
  const { data: mn } = await db.from("wss_price_ticks").select("id,block_time").order("id", { ascending: true }).limit(1);
  const maxId = mx[0].id, minId = mn[0].id;
  console.log(`ticks id 范围 ${minId} .. ${maxId}（${mn[0].block_time} ~ ${mx[0].block_time}）`);
  // 主键均匀采样：id→时间
  const K = 80; const ids = [];
  for (let k = 0; k <= K; k++) ids.push(Math.round(minId + (maxId - minId) * k / K));
  const got = new Map();
  for (let i = 0; i < ids.length; i += 50) { const { data } = await db.from("wss_price_ticks").select("id,block_time,platform").in("id", ids.slice(i, i + 50)); for (const r of data || []) got.set(r.id, new Date(r.block_time).getTime()); }
  const pts = [...got.entries()].sort((a, b) => a[0] - b[0]);
  const now = Date.now();
  console.log("时间 → 累计行数（自主键采样插值；日均量=相邻采样差）：");
  const rowsAt = (t) => { for (let i = 1; i < pts.length; i++) { const [id0, t0] = pts[i - 1], [id1, t1] = pts[i]; if (t >= t0 && t <= t1) return id0 + (id1 - id0) * (t - t0) / (t1 - t0); } return null; };
  for (let i = 1; i < pts.length; i++) {
    const [id0, t0] = pts[i - 1], [id1, t1] = pts[i];
    const days = (t1 - t0) / 86400000;
    console.log(`  ${new Date(t1).toISOString().slice(0, 16)}  ${(id1 - id0)} 行 / ${days.toFixed(2)} 天 = ${Math.round((id1 - id0) / days)}/天`);
  }
  for (const d of [1, 3, 7, 14, 21, 30, 45, 60]) {
    const t = now - d * 86400000; const a = rowsAt(t), b = rowsAt(now - 60000);
    if (a && b) console.log(`  最近 ${String(d).padStart(2)} 天（自 ${new Date(t).toISOString().slice(0, 10)}）≈ ${Math.round(b - a).toLocaleString()} 行 ticks`);
  }
  // 近期新建票数（wss_events token_create）与 token_profiles 覆盖（抽样）
  for (const d of [7, 14, 30, 45, 60]) {
    const since = new Date(now - d * 86400000).toISOString();
    const { count, error } = await db.from("wss_events").select("token_address", { count: "exact", head: true }).eq("kind", "token_create").gte("block_time", since);
    if (error) { console.log(`最近 ${d} 天新建票 count 失败: ${error.message.slice(0, 80)}`); continue; }
    console.log(`  最近 ${String(d).padStart(2)} 天新建票（token_create）: ${count}`);
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
