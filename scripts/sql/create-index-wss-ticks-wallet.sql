-- wss_price_ticks 钱包地址索引（2026-11-30 trader 详情页 statement timeout 事故修复）
--
-- 消费方（按钱包地址检索 ticks；钱包口径 = sender_address || trader_address）：
--   - GET  /api/trader/:address/trades        交易记录 + 实验分布（src/web/services/trader-trades.js）
--   - POST /api/trader/:address/analyze-position  钱包画像（TpaGateService._fetchWalletTicks）
--   归户口径 .or() 过滤 = BitmapOr(sender 索引 + trader 索引)；单列等值 / id keyset 直接走索引。
--
-- 事故现场：无索引时 `trader_address = X` / `sender_address = X` 只能全表扫描——
--   wss_price_ticks 1100 万行（2026-11-30）下超过 8s statement timeout → 接口 500、
--   页面交易记录/实验分布恒空。block_time 上虽有索引，但 planner 只对小时间窗启用，
--   替代不了地址索引（全历史按地址检索仍超时）。
--
-- 用 CONCURRENTLY：表是 collector 每 500ms flush 的热表，普通 CREATE INDEX 拿 SHARE 锁
-- 阻塞写入，CONCURRENTLY 不阻塞 DML。代价：耗时更长 + 不能在事务块内执行（单条执行即可）
-- + 中途失败会留 INVALID 索引（重跑本语句前先 DROP 掉 INVALID 的：
--   SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;）。
--
-- ⚠ 执行注意（表 1100 万行，单条预计数分钟；两索引合计约 1.5~2GB，先确认项目磁盘余量）：
--   Supabase SQL Editor 逐条执行；若被 statement_timeout 打断，在同一查询最前面加
--   `SET statement_timeout = 0;` 后重试。
-- 幂等（IF NOT EXISTS），可重复执行。
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_wss_ticks_sender_id
  ON wss_price_ticks (sender_address, id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_wss_ticks_trader_id
  ON wss_price_ticks (trader_address, id);
