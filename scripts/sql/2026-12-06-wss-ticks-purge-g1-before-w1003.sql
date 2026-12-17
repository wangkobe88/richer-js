-- =====================================================================
--  wss_price_ticks 清理 · 第 1 段 G1 —— 删除「最老窗口 w1003 之前」的数据
--  2026-12-06 用户裁定：分阶段清理，先把最老窗（10-03 08:00 北京时间
--  = 2026-10-03T00:00:00Z）之前的数据清掉。
--
--  目标段 G1：
--      id [165249, 2824232)   block_time [2026-09-24, 2026-10-03)   约 2,654,980 行
--   （id / block_time 边界沿用 2026-12-05 的二分定界；本表 11-16 之后零新增，边界仍有效。）
--
--  按顺序执行第 1 → 2 → 3 → 4 步；只有第 3 步真删数据，其余只读。
--  每步自包含（不依赖临时表跨语句；SQL Editor 里各语句可能跑在不同连接上）。
--
--  删除设计（与 12-05 全量方案同款）：
--   · 双重锁：一行被删须同时满足「id 落在 G1 区间」和「block_time 在 09-24 ~ 10-03」。
--     即使 id 边界写错，第二道锁也挡住对 w1003 保留窗口的误删。
--     （id 与 block_time 并非严格单调：collector 偶有乱序到达，个别行的 block_time
--       会落在相邻保留窗口里；这类行由保护锁留下，属预期行为。）
--   · 闸门：删除前核对「待删行按 id 排序的首行」日期 = 2026-09-24。
--   · 游标严格单调：每批 DELETE…RETURNING 取回本批最大 id，游标 = 它 + 1。
--   · 断点续跑：中断后重跑第 3 步，自动从上次停下的位置继续。
--   · 限速：每批之间暂停 0.2 秒。
-- ═════════════════════════════════════════════════════════════════════


-- ═════════════════════════════════════════════════════════════════════
--  第 1 步 · 设置（单独执行这一条）
-- ═════════════════════════════════════════════════════════════════════
SET statement_timeout = 0;


-- ═════════════════════════════════════════════════════════════════════
--  第 2 步 · DRY-RUN（不删除任何行）—— 整段选中执行
--  三项检查，任一失败即中止：
--    闸门 A  待删行里按 id 排序的第一行日期 = 2026-09-24（区间起点没切错）
--    闸门 B  不存在 block_time ≥ 10-03 的行（否则 id 上界切错，会误删 w1003）
--    闸门 C  早于 09-24 的行 ≤ 1000（零星乱序正常；多了说明大面积乱序，须人工看）
--  预期输出：将删 2,654,980 行、闸门 A 首行日期 2026-09-24、B=0、C=0。
-- ═════════════════════════════════════════════════════════════════════
DO $$
DECLARE
    v_total    bigint;
    v_del      bigint;   -- 将被删除
    v_early    bigint;   -- 早于保护窗 → 被保护锁留下
    v_late     bigint;   -- 晚于保护窗 → 不应存在
    v_first_id bigint;
    v_first_bt timestamptz;
    v_ids      text;
BEGIN
    RAISE NOTICE '===================== G1 DRY-RUN（不删除）=====================';

    SELECT count(*),
           count(*) FILTER (WHERE block_time >= '2026-09-24T00:00:00Z'::timestamptz AND block_time < '2026-10-03T00:00:00Z'::timestamptz),
           count(*) FILTER (WHERE block_time <  '2026-09-24T00:00:00Z'::timestamptz),
           count(*) FILTER (WHERE block_time >= '2026-10-03T00:00:00Z'::timestamptz)
      INTO v_total, v_del, v_early, v_late
      FROM wss_price_ticks
     WHERE id >= 165249 AND id < 2824232;

    SELECT id, block_time INTO v_first_id, v_first_bt
      FROM wss_price_ticks
     WHERE id >= 165249 AND id < 2824232
       AND block_time >= '2026-09-24T00:00:00Z'::timestamptz AND block_time < '2026-10-03T00:00:00Z'::timestamptz
     ORDER BY id LIMIT 1;

    SELECT string_agg(id::text, ',' ORDER BY id) INTO v_ids
      FROM (SELECT id FROM wss_price_ticks
             WHERE id >= 165249 AND id < 2824232 AND block_time < '2026-09-24T00:00:00Z'::timestamptz
             ORDER BY id LIMIT 10) s;

    RAISE NOTICE '[G1] 区间内共 % 行；待删首行 id=% %；将删 % 行（约 % 批）；保护锁留下 % 行',
        v_total, v_first_id, v_first_bt, v_del, ceil(v_del::numeric / 20000), v_early;
    IF v_early > 0 THEN
        RAISE NOTICE '     保护锁留下的行（block_time 早于 09-24，样例最多 10 个）: %', v_ids;
    END IF;

    IF v_del > 0 AND (v_first_bt IS NULL OR to_char(v_first_bt, 'YYYY-MM-DD') <> '2026-09-24') THEN
        RAISE EXCEPTION '闸门 A 失败 [G1]：待删首行日期 % ≠ 预期 2026-09-24 —— 区间边界与数据不符，中止',
            COALESCE(to_char(v_first_bt, 'YYYY-MM-DD'), '(空)');
    END IF;
    IF v_late > 0 THEN
        RAISE EXCEPTION '闸门 B 失败 [G1]：有 % 行 block_time ≥ 10-03 —— id 上界切错，中止', v_late;
    END IF;
    IF v_early > 1000 THEN
        RAISE EXCEPTION '闸门 C 失败 [G1]：早于 09-24 的行多达 % —— 超出零星乱序的量级，中止，先人工核对', v_early;
    END IF;

    RAISE NOTICE '===================== G1 DRY-RUN 通过 =====================';
END $$;


-- ═════════════════════════════════════════════════════════════════════
--  第 3 步 · 分批删除 G1  —— 整段选中执行
--  ▲ 这一步真正删除数据。
--  · 中断/超时后，把同一个 DO 块原样再执行一遍即可从断点继续。
--  · 单次执行最多 600 批 × 2 万 = 1200 万行，足够覆盖 G1 的 265 万行。
--  · 预计约 133 批、几分钟完成。
-- ═════════════════════════════════════════════════════════════════════
DO $$
DECLARE
    v_batch     int    := 20000;    -- 每批行数
    v_max_batch int    := 600;      -- 单次执行最多批数
    v_cursor    bigint;
    v_max_id    bigint;
    v_deleted   bigint;
    v_first_bt  timestamptz;
    v_total     bigint := 0;
    v_nb        int    := 0;
    v_t0        timestamptz := clock_timestamp();
BEGIN
    -- 起点 = G1 区间内当前剩余「待删行」里 id 最小的那行（跳过被保护锁留下的行；续跑自然接着上次）
    SELECT min(id) INTO v_cursor
      FROM wss_price_ticks
     WHERE id >= 165249 AND id < 2824232
       AND block_time >= '2026-09-24T00:00:00Z'::timestamptz AND block_time < '2026-10-03T00:00:00Z'::timestamptz;

    IF v_cursor IS NULL THEN
        RAISE NOTICE '===================== [G1] 无待删行 =====================';
        RAISE NOTICE '  （此前已删除，或本区间本无数据。）本次未删除任何行。';
        RETURN;
    END IF;

    -- 闸门：待删首行日期须等于 2026-09-24（每次执行都查——续跑时首行一定在保护窗内，日期稳定）
    SELECT block_time INTO v_first_bt FROM wss_price_ticks WHERE id = v_cursor;
    IF to_char(v_first_bt, 'YYYY-MM-DD') <> '2026-09-24' THEN
        RAISE EXCEPTION '闸门失败 [G1]：待删首行(id=%)日期 % ≠ 预期 2026-09-24 —— 参数有误，中止',
            v_cursor, to_char(v_first_bt, 'YYYY-MM-DD');
    END IF;
    RAISE NOTICE '[G1] 闸门通过（待删首行 id=% %），开始删除', v_cursor, v_first_bt;

    LOOP
        EXIT WHEN v_cursor >= 2824232 OR v_nb >= v_max_batch;

        -- victim 选出本批待删行；done 执行删除并带回被删行的 id。
        WITH victim AS (
            SELECT id FROM wss_price_ticks
             WHERE id >= v_cursor AND id < 2824232
               AND block_time >= '2026-09-24T00:00:00Z'::timestamptz AND block_time < '2026-10-03T00:00:00Z'::timestamptz
             ORDER BY id
             LIMIT v_batch
        ), done AS (
            DELETE FROM wss_price_ticks WHERE id IN (SELECT id FROM victim)
            RETURNING id
        )
        SELECT count(*), max(id) INTO v_deleted, v_max_id FROM done;

        EXIT WHEN v_max_id IS NULL;   -- 本段已无待删行

        v_total  := v_total + v_deleted;
        v_nb     := v_nb + 1;
        v_cursor := v_max_id + 1;     -- 严格单调推进，不可能卡住

        IF v_nb % 20 = 0 THEN
            RAISE NOTICE '[G1] 已删 % 行 / % 批  用时 %  游标 id=%', v_total, v_nb,
                to_char(clock_timestamp() - v_t0, 'MI:SS'), v_cursor;
        END IF;
        PERFORM pg_sleep(0.2);
    END LOOP;

    SELECT count(*) FILTER (WHERE block_time >= '2026-09-24T00:00:00Z'::timestamptz AND block_time < '2026-10-03T00:00:00Z'::timestamptz)
      INTO v_deleted
      FROM wss_price_ticks
     WHERE id >= 165249 AND id < 2824232;

    IF v_deleted = 0 THEN
        RAISE NOTICE '===================== [G1] 完成 =====================';
        RAISE NOTICE '  本次删除 % 行 / % 批，用时 %', v_total, v_nb, to_char(clock_timestamp() - v_t0, 'MI:SS');
    ELSE
        RAISE NOTICE '===================== [G1] 未完 =====================';
        RAISE NOTICE '  本次删除 % 行 / % 批，剩余待删 % 行 —— 把本段原样重跑一遍即可续上', v_total, v_nb, v_deleted;
    END IF;
END $$;


-- ═════════════════════════════════════════════════════════════════════
--  第 4 步 · 收尾校验（只读）—— 每条单独执行
-- ═════════════════════════════════════════════════════════════════════
-- 4a. G1 待删余量必须为 0（to_delete_left = 0）；kept_cross_window 是被保护锁留下的跨窗口行（预期 0）。
SELECT count(*) FILTER (WHERE block_time >= '2026-09-24T00:00:00Z'::timestamptz AND block_time < '2026-10-03T00:00:00Z'::timestamptz) AS to_delete_left,
       count(*) FILTER (WHERE block_time < '2026-09-24T00:00:00Z'::timestamptz)                                           AS kept_cross_window,
       count(*)                                                                                                         AS total_left_in_range
  FROM wss_price_ticks WHERE id >= 165249 AND id < 2824232;

-- 4b. 保留窗口 w1003 必须完好：rows 必须仍为 886,941。
SELECT count(*) AS rows, min(id) AS min_id, max(id) AS max_id,
       min(block_time) AS first_bt, max(block_time) AS last_bt
  FROM wss_price_ticks WHERE id >= 2824232 AND id < 3711173;


-- ═════════════════════════════════════════════════════════════════════
--  第 5 步 · 回收空间（可选；单独执行，不能放在事务块里）
--  若后面还要继续删 G2/G3/G4，可等全删完再做一次 VACUUM，不必每段都做。
-- ═════════════════════════════════════════════════════════════════════
VACUUM (VERBOSE, ANALYZE) wss_price_ticks;
