-- =====================================================================
-- wss_price_ticks 清理 · 第 1 步（只读）：体量核查
-- 2026-12-05 用户裁定「按价值分段」保留方案。本文件不改任何数据。
--
-- 在 Supabase SQL Editor 里整段执行即可（每条都是系统目录查询，秒级返回）。
-- 把「第 3 步」的输出记下来发给 Claude —— 删除脚本的批大小要按它校准。
-- =====================================================================

-- ── 1. 表与索引的磁盘占用 ──────────────────────────────────────────────
-- total_bytes 是「表 + 索引 + TOAST」的总量；如果 idx_bytes 占比很高，说明索引膨胀。
SELECT
  c.relname                                   AS name,
  c.reltuples::bigint                         AS est_rows,          -- 估算行数（规划器统计，非精确）
  pg_size_pretty(pg_table_size(c.oid))        AS table_bytes,       -- 堆 + TOAST + FSM + VM
  pg_size_pretty(pg_indexes_size(c.oid))      AS idx_bytes,
  pg_size_pretty(pg_total_relation_size(c.oid)) AS total_bytes
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relname = 'wss_price_ticks'
ORDER BY c.relname;

-- ── 2. 每个索引的大小与可用状态 ────────────────────────────────────────
-- 删除越多的表，索引越膨胀。若有 indisvalid = false 的索引，先处理它（见文末说明）。
SELECT
  i.relname                                   AS index_name,
  pg_size_pretty(pg_relation_size(i.oid))     AS idx_size,
  pg_relation_size(i.oid)                     AS idx_bytes,
  x.indisvalid                                AS valid,
  x.indisready                                AS ready,
  pg_get_indexdef(i.oid)                      AS definition
FROM pg_index x
JOIN pg_class c ON c.oid = x.indrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_class i ON i.oid = x.indexrelid      -- 索引名在 pg_class 行上（pg_index 只有 indexrelid oid）
WHERE n.nspname = 'public' AND c.relname = 'wss_price_ticks'
ORDER BY pg_relation_size(i.oid) DESC;

-- ── 3. 逐区间精确行数（走主键，不扫全表；这是「精确值」，取代之前按 id 跨度的估算）────
-- 区间来自 2026-12-05 的二分定界（id 与 block_time 严格单调）。
-- ⚠ 这一条会对 1100 万行做主键范围扫描计数，预计几十秒到几分钟。
--   若被 statement_timeout 打断，在前面加一行 `SET statement_timeout = 0;` 重跑。
SELECT 'G1 删 9/24~10/02'  AS seg, '[165249, 2824232)'   AS id_range, count(*) AS rows, min(block_time) AS first_bt, max(block_time) AS last_bt FROM wss_price_ticks WHERE id >= 165249   AND id < 2824232
UNION ALL
SELECT 'K1 留 w1003',      '[2824232, 3711173)',  count(*), min(block_time), max(block_time) FROM wss_price_ticks WHERE id >= 2824232 AND id < 3711173
UNION ALL
SELECT 'G2 删 10/05~10/18', '[3711173, 7859082)',  count(*), min(block_time), max(block_time) FROM wss_price_ticks WHERE id >= 3711173 AND id < 7859082
UNION ALL
SELECT 'K2 留 w1019',      '[7859082, 8459711)',  count(*), min(block_time), max(block_time) FROM wss_price_ticks WHERE id >= 7859082 AND id < 8459711
UNION ALL
SELECT 'G3 删 10/21~11/01', '[8459711, 10667391)', count(*), min(block_time), max(block_time) FROM wss_price_ticks WHERE id >= 8459711 AND id < 10667391
UNION ALL
SELECT 'K3 留 11/02~11/16', '[10667391, 11239486)', count(*), min(block_time), max(block_time) FROM wss_price_ticks WHERE id >= 10667391 AND id < 11239486
UNION ALL
SELECT 'G4 删 11/16 尾料',  '[11239486, 11267269)', count(*), min(block_time), max(block_time) FROM wss_price_ticks WHERE id >= 11239486 AND id < 11267269;

-- ── 4. 死元组与最后一次清理 ────────────────────────────────────────────
-- n_dead_tup 高 = 之前删过很多行但还没回收 → 本次清理后必须 VACUUM 才真正释放磁盘。
-- last_vacuum / last_autovacuum 为空 = 从没做过。
SELECT
  relname,
  n_live_tup,
  n_dead_tup,
  seq_scan,
  idx_scan,
  last_vacuum,
  last_autovacuum,
  last_analyze,
  last_autoanalyze
FROM pg_stat_user_tables
WHERE relname = 'wss_price_ticks';

-- ── 5. 库的磁盘余量 ────────────────────────────────────────────────────
-- Supabase 项目若接近配额上限，大批量 DELETE（会先产生 WAL 与死元组）有风险。
SELECT pg_size_pretty(pg_database_size(current_database())) AS database_size;

-- ═══════════════════════════════════════════════════════════════════════
-- 读结果时注意：
--   · 第 3 步的 rows 是精确值。预期：删除合计 ≈ 904 万、保留合计 ≈ 206 万。
--     若某段的 first_bt / last_bt 与区间名上的日期对不上 → 立刻停止，不要跑删除脚本。
--   · 第 2 步若出现 valid = false 的索引（CONCURRENTLY 中途失败的残留）：
--       DROP INDEX <该索引名>;  然后按 definition 重建。带着无效索引删除会更慢。
--   · 第 3 段中 K3 的 last_bt 应为 2026-11-16T05:49:11 左右（该保留区间一直延续到表尾附近）。
-- ═══════════════════════════════════════════════════════════════════════
