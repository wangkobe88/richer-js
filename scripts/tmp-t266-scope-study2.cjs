// T266 调研续（182 只读）：自「最新 ticks 时刻」往回 14/30/45/60 天的行数；各回溯窗内新建票的 token_profiles 覆盖（抽样）
require("dotenv").config({ path: require("path").join(__dirname, "../config/.env") });
const { dbManager } = require("../src/services/dbManager");
(async () => {
  const db = dbManager.getClient();
  const { data: mx } = await db.from("wss_price_ticks").select("id,block_time").order("id", { ascending: false }).limit(1);
  const { data: mn } = await db.from("wss_price_ticks").select("id,block_time").order("id", { ascending: true }).limit(1);
  const maxId = mx[0].id, minId = mn[0].id, tMax = new Date(mx[0].block_time).getTime();
  const K = 120; const ids = []; for (let k = 0; k <= K; k++) ids.push(Math.round(minId + (maxId - minId) * k / K));
  const got = new Map();
  for (let i = 0; i < ids.length; i += 50) { const { data } = await db.from("wss_price_ticks").select("id,block_time").in("id", ids.slice(i, i + 50)); for (const r of data || []) got.set(r.id, new Date(r.block_time).getTime()); }
  const pts = [...got.entries()].sort((a, b) => a[0] - b[0]);
  const idAt = (t) => { for (let i = 1; i < pts.length; i++) { const [id0, t0] = pts[i - 1], [id1, t1] = pts[i]; if (t >= t0 && t <= t1) return id0 + (id1 - id0) * (t - t0) / (t1 - t0); } return null; };
  console.log(`最新 ticks：${mx[0].block_time}（id ${maxId}）；表首 ${mn[0].block_time}；表总量≈${(maxId - minId).toLocaleString()} 行`);
  console.log("自最新 ticks 往回各窗的行数：");
  for (const d of [7, 14, 21, 30, 45, 60]) { const a = idAt(tMax - d * 86400000); console.log(`  回溯 ${String(d).padStart(2)} 天（自 ${new Date(tMax - d * 86400000).toISOString().slice(0, 10)}）≈ ${a ? Math.round(maxId - a).toLocaleString() : "-"} 行`); }
  console.log("按旬的日均量：");
  for (let i = 1; i < pts.length; i += 4) { const [id0, t0] = pts[i - 1]; let j = Math.min(i + 3, pts.length - 1); const [id1, t1] = pts[j]; console.log(`  ${new Date(t0).toISOString().slice(0, 10)} ~ ${new Date(t1).toISOString().slice(0, 10)}: ${Math.round((id1 - id0) / ((t1 - t0) / 86400000)).toLocaleString()} 行/天`); }
  // 各回溯窗新建票的 token_profiles 覆盖（每窗抽 150 张）
  for (const d of [14, 30, 45, 60]) {
    const lo = new Date(tMax - d * 86400000).toISOString(), hi = mx[0].block_time;
    const { data: evs, error } = await db.from("wss_events").select("token_address,platform,block_time").eq("kind", "token_create").gte("block_time", lo).lte("block_time", hi).limit(4000);
    if (error) { console.log(`窗 ${d} 天 token_create 抽样失败: ${error.message.slice(0, 80)}`); continue; }
    const all = evs || []; const step = Math.max(1, Math.floor(all.length / 150)); const sample = all.filter((_, i) => i % step === 0).slice(0, 150);
    const vers = {}; let have = 0, wash = 0;
    for (let i = 0; i < sample.length; i += 50) {
      const { data } = await db.from("token_profiles").select("token_address,category,classifier_version,source").in("token_address", sample.slice(i, i + 50).map(x => x.token_address));
      for (const r of data || []) { have++; const k = `${r.classifier_version}/${r.source}`; vers[k] = (vers[k] || 0) + 1; if (r.category === "wash" || r.category === "high_mcap_wash") wash++; }
    }
    console.log(`  回溯 ${d} 天窗（${lo.slice(0, 10)}~${hi.slice(0, 10)}）新建票抽样 ${sample.length}（取自前 ${all.length} 行事件）：有 token_profiles 行 ${have}（${(have / Math.max(sample.length, 1) * 100).toFixed(0)}%）| 版本/来源 ${JSON.stringify(vers)} | wash ${wash}`);
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
