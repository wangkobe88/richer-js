-- token_symbol 列加宽（2026-12-04）
-- 背景：strategy_signals / trades 的 token_symbol 原 varchar(100)，装不下
--       zalgo/unicode 乱码 symbol（全局实测最大 311 字符、>100 字符共 74 行）。
--       这些票的 BUY 信号行 / 成交行写入被 Postgres 拒绝、被 BacktestWriteBuffer
--       丢弃（w1003 窗口实证 29 条 BUY 信号行丢失，盈亏不受影响但信号行缺失）。
--       其余含 token_symbol 的表（experiment_tokens / experiment_events /
--       token_narrative / narrative_analysis_tasks / experiment_time_series_data）
--       列宽已够（实测可存 300+ 字符），无需改。
-- 备注：用 text 无长度上限（zalgo 理论上可无限叠加组合符，一劳永逸）；
--       若想保留宽松上限可改 varchar(512)（覆盖当前最大 311）。
-- 执行位置：Supabase SQL Editor（本库无 psql 直连密码，须在 dashboard 跑）。

ALTER TABLE strategy_signals ALTER COLUMN token_symbol TYPE text;
ALTER TABLE trades ALTER COLUMN token_symbol TYPE text;

-- 补充（2026-12-04，上面两条执行后复测）：trades 的计价币种两列也是 varchar(50)，
-- 买入时 output_currency / 卖出时 input_currency 存的就是 token symbol——长名票的
-- 成交行照样被拒（mm-v100-3w-w1003 日志残留 3 条 ERROR 即此）。首版探针每张表只报
-- 第一个溢出列，漏了这两列。
ALTER TABLE trades ALTER COLUMN input_currency TYPE text;
ALTER TABLE trades ALTER COLUMN output_currency TYPE text;
