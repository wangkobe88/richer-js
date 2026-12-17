-- =====================================================================
--  wss_price_ticks 清理 · 按价值分段 · 分批删除
--  2026-12-05 用户裁定方案。按顺序执行第 1 → 2 → 3 → 4 → 5 步。
--  【第 3 步】会真正删除数据，其余步骤只读。
--
--  ★ 每一步都是自包含的：不依赖临时表、不依赖「上一条语句的会话还在」。
--    （SQL Editor 里各语句可能跑在不同连接上，TEMP 表在下一个语句里可能不存在。）
--
--  ── 目标 ────────────────────────────────────────────────────────────
--      区间    id 范围（半开）            时间                   行数
--      ─────── ──────────────────────── ───────────────────── ──────────
--      G1 删   [165249,    2824232)      09-24 ~ 10-02        2,654,980
--      K1 留   [2824232,   3711173)      10-03 ~ 10-04  w1003   886,941
--      G2 删   [3711173,   7859082)      10-05 ~ 10-18        4,001,414
--      K2 留   [7859082,   8459711)      10-19 ~ 10-20  w1019   527,823
--      G3 删   [8459711,  10667391)      10-21 ~ 10-31        2,203,508
--      K3 留   [10667391, 11239486)      11-02 ~ 11-05  w1102   571,990
--      G4 删   [11239486, 11267269)      11-16                 27,783
--                                                    删 8,887,685 / 留 1,986,754
--
--  ── 安全设计 ────────────────────────────────────────────────────────
--  · 双重锁：一行被删，须同时满足「id 落在删除区间内」和「block_time 落在该区间
--    的时间保护窗内」。即使 id 边界写错，第二道锁也会挡住对保留窗口的误删。
--    ▲ 这是必要的：id 与 block_time 并非严格单调——collector 偶有乱序到达，
--      个别行的 block_time 会落在相邻保留窗口里（已知一例：id 8459714 的
--      block_time 是 10-20 23:59:59，却夹在两行 10-21 之间）。这类行由保护锁
--      留下，属预期行为。
--  · 闸门：删除前核对该区间「待删行里按 id 排序的第一行」日期是否等于预期。
--    （用待删行而非全部行：续跑时区间头可能只剩被保护锁留下的跨窗口行，日期本就不同。）
--  · 游标严格单调：每批由 DELETE … RETURNING 取回本批最大 id，游标 = 它 + 1。
--  · 断点续跑：中断后重跑同一段，自动从上次停下的位置继续。
--  · 限速：每批之间暂停 0.2 秒。
-- ═════════════════════════════════════════════════════════════════════


-- ═════════════════════════════════════════════════════════════════════
--  第 1 步 · 设置（单独执行这一条）
-- ═════════════════════════════════════════════════════════════════════
SET statement_timeout = 0;


-- ═════════════════════════════════════════════════════════════════════
--  第 2 步 · DRY-RUN（不删除任何行）—— 整段选中执行
--  对四个删除区间各做三项检查，任一失败即中止：
--    闸门 A  待删行里按 id 排序的第一行日期 = 预期（区间起点没切错）
--    闸门 B  不存在 block_time ≥ 保护窗上界的行（否则 id 上界切错，会误删下一个保留窗口）
--    闸门 C  早于保护窗下界的行 ≤ 1000（零星乱序正常；多了说明大面积乱序，须人工看）
--  预期输出：G3 报「留下 1 行」（id 8459714），其余三段留下 0 行。
-- ═════════════════════════════════════════════════════════════════════
DO $$
DECLARE
    r          record;
    v_first_id bigint;
    v_first_bt timestamptz;
    v_total    bigint;
    v_del      bigint;   -- 将被删除
    v_early    bigint;   -- 早于保护窗 → 被保护锁留下（跨窗口乱序行）
    v_late     bigint;   -- 晚于保护窗 → 不应存在
    v_ids      text;
BEGIN
    RAISE NOTICE '===================== DRY-RUN（不删除）=====================';

    FOR r IN
        SELECT * FROM (VALUES
            ('G1', 165249::bigint,   2824232::bigint,  '2026-09-24T00:00:00Z'::timestamptz, '2026-10-03T00:00:00Z'::timestamptz, '2026-09-24'),
            ('G2', 3711173::bigint,  7859082::bigint,  '2026-10-05T00:00:00Z'::timestamptz, '2026-10-19T00:00:00Z'::timestamptz, '2026-10-05'),
            ('G3', 8459711::bigint, 10667391::bigint,  '2026-10-21T00:00:00Z'::timestamptz, '2026-11-02T00:00:00Z'::timestamptz, '2026-10-21'),
            ('G4', 11239486::bigint, 11267269::bigint, '2026-11-16T00:00:00Z'::timestamptz, '2026-11-17T00:00:00Z'::timestamptz, '2026-11-16')
        ) AS t(v_seg, id_lo, id_hi, bt_lo, bt_hi, expect_lo)
        ORDER BY id_lo
    LOOP
        SELECT count(*),
               count(*) FILTER (WHERE block_time >= r.bt_lo AND block_time < r.bt_hi),
               count(*) FILTER (WHERE block_time <  r.bt_lo),
               count(*) FILTER (WHERE block_time >= r.bt_hi)
          INTO v_total, v_del, v_early, v_late
          FROM wss_price_ticks
         WHERE id >= r.id_lo AND id < r.id_hi;

        SELECT id, block_time INTO v_first_id, v_first_bt
          FROM wss_price_ticks
         WHERE id >= r.id_lo AND id < r.id_hi
           AND block_time >= r.bt_lo AND block_time < r.bt_hi   -- 待删行
         ORDER BY id LIMIT 1;

        SELECT string_agg(id::text, ',' ORDER BY id) INTO v_ids
          FROM (SELECT id FROM wss_price_ticks
                 WHERE id >= r.id_lo AND id < r.id_hi AND block_time < r.bt_lo
                 ORDER BY id LIMIT 10) s;

        IF v_total > 0 THEN
            RAISE NOTICE '[%]  id [% , %)  共 % 行  待删首行 id=% %  →  将删 % 行（% 批）  留下 % 行',
                r.v_seg, r.id_lo, r.id_hi, v_total, v_first_id, v_first_bt, v_del,
                ceil(v_del::numeric / 20000), v_early;
        ELSE
            RAISE NOTICE '[%]  id [% , %)  已空（此前已删除）', r.v_seg, r.id_lo, r.id_hi;
        END IF;
        IF v_early > 0 THEN
            RAISE NOTICE '     留下的行（属相邻保留窗口，样例最多 10 个）: %', v_ids;
        END IF;

        IF v_del > 0 AND (v_first_bt IS NULL OR to_char(v_first_bt, 'YYYY-MM-DD') <> r.expect_lo) THEN
            RAISE EXCEPTION '闸门 A 失败 [%]：待删首行日期 % ≠ 预期 % —— 区间边界与数据不符，中止',
                r.v_seg, COALESCE(to_char(v_first_bt, 'YYYY-MM-DD'), '(空)'), r.expect_lo;
        END IF;
        IF v_late > 0 THEN
            RAISE EXCEPTION '闸门 B 失败 [%]：有 % 行 block_time ≥ 保护窗上界 % —— id 上界切错，中止',
                r.v_seg, v_late, r.bt_hi;
        END IF;
        IF v_early > 1000 THEN
            RAISE EXCEPTION '闸门 C 失败 [%]：早于保护窗的行多达 % —— 远超零星乱序的量级，中止，先人工核对',
                r.v_seg, v_early;
        END IF;
    END LOOP;

    RAISE NOTICE '===================== DRY-RUN 通过 =====================';
END $$;


-- ═════════════════════════════════════════════════════════════════════
--  第 3 步 · 分批删除一段  —— 整段选中执行
--  ▲ 这一步真正删除数据。改下面 v_seg_name 的值：建议顺序 G4（最小，先验证流程）→ G1 → G2 → G3。
--  · 中断/超时后，把同一个 DO 块原样再执行一遍即可从断点继续。
--  · 单次执行最多 600 批 × 2 万 = 1200 万行（足够每一段）。
-- ═════════════════════════════════════════════════════════════════════
DO $$
DECLARE
    v_seg_name  text   := 'G4';     -- ← 改这里：G1 / G2 / G3 / G4
    v_batch     int    := 20000;    -- 每批行数
    v_max_batch int    := 600;      -- 单次执行最多批数
    r           record;
    v_cursor    bigint;
    v_max_id    bigint;
    v_deleted   bigint;
    v_first_bt  timestamptz;
    v_kept      bigint;
    v_total     bigint := 0;
    v_nb        int    := 0;
    v_t0        timestamptz := clock_timestamp();
BEGIN
    SELECT * INTO r
      FROM (VALUES
            ('G1', 165249::bigint,   2824232::bigint,  '2026-09-24T00:00:00Z'::timestamptz, '2026-10-03T00:00:00Z'::timestamptz, '2026-09-24'),
            ('G2', 3711173::bigint,  7859082::bigint,  '2026-10-05T00:00:00Z'::timestamptz, '2026-10-19T00:00:00Z'::timestamptz, '2026-10-05'),
            ('G3', 8459711::bigint, 10667391::bigint,  '2026-10-21T00:00:00Z'::timestamptz, '2026-11-02T00:00:00Z'::timestamptz, '2026-10-21'),
            ('G4', 11239486::bigint, 11267269::bigint, '2026-11-16T00:00:00Z'::timestamptz, '2026-11-17T00:00:00Z'::timestamptz, '2026-11-16')
           ) AS t(v_seg, id_lo, id_hi, bt_lo, bt_hi, expect_lo)
     WHERE v_seg = v_seg_name;
    IF NOT FOUND THEN
        RAISE EXCEPTION '未知段「%」—— 只能是 G1 / G2 / G3 / G4', v_seg_name;
    END IF;

    -- 起点 = 该区间当前剩余「待删行」里 id 最小的那行（跳过被保护锁留下的行；续跑自然接着上次）
    SELECT min(id) INTO v_cursor
      FROM wss_price_ticks
     WHERE id >= r.id_lo AND id < r.id_hi
       AND block_time >= r.bt_lo AND block_time < r.bt_hi;

    IF v_cursor IS NULL THEN
        -- 已无待删行：要么此前已删完，要么本就没数据。如实报告后直接结束，不删任何行。
        SELECT count(*) FILTER (WHERE block_time < r.bt_lo) INTO v_kept
          FROM wss_price_ticks WHERE id >= r.id_lo AND id < r.id_hi;
        RAISE NOTICE '===================== [%] 无待删行 =====================', r.v_seg;
        RAISE NOTICE '  区间内剩余 % 行（均为被保护锁留下的跨窗口行）。本次未删除任何行。', v_kept;
        RETURN;
    END IF;

    -- 闸门：待删首行的日期须等于预期（每次执行都查——续跑时首行一定在保护窗内，日期稳定）
    SELECT block_time INTO v_first_bt FROM wss_price_ticks WHERE id = v_cursor;
    IF to_char(v_first_bt, 'YYYY-MM-DD') <> r.expect_lo THEN
        RAISE EXCEPTION '闸门失败 [%]：待删首行(id=%)日期 % ≠ 预期 % —— 段名或参数有误，中止',
            r.v_seg, v_cursor, to_char(v_first_bt, 'YYYY-MM-DD'), r.expect_lo;
    END IF;
    RAISE NOTICE '[%] 闸门通过（待删首行 id=% %），开始删除', r.v_seg, v_cursor, v_first_bt;

    LOOP
        EXIT WHEN v_cursor >= r.id_hi OR v_nb >= v_max_batch;

        -- victim 选出本批待删行；done 执行删除并带回被删行的 id。
        -- 行数与最大 id 都从 done 聚合（⚠ 不能用 GET DIAGNOSTICS ROW_COUNT：
        -- 它拿到的是这条外层 SELECT 的行数 1，不是 DELETE 删掉的行数）。
        WITH victim AS (
            SELECT id FROM wss_price_ticks
             WHERE id >= v_cursor AND id < r.id_hi
               AND block_time >= r.bt_lo AND block_time < r.bt_hi   -- 第二道锁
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
            RAISE NOTICE '[%] 已删 % 行 / % 批  用时 %  游标 id=%', r.v_seg, v_total, v_nb,
                to_char(clock_timestamp() - v_t0, 'MI:SS'), v_cursor;
        END IF;
        PERFORM pg_sleep(0.2);
    END LOOP;

    SELECT count(*) FILTER (WHERE block_time >= r.bt_lo AND block_time < r.bt_hi),
           count(*) FILTER (WHERE block_time <  r.bt_lo)
      INTO v_deleted, v_kept
      FROM wss_price_ticks
     WHERE id >= r.id_lo AND id < r.id_hi;

    IF v_deleted = 0 THEN
        RAISE NOTICE '===================== [%] 完成 =====================', r.v_seg;
        RAISE NOTICE '  本次删除 % 行 / % 批，用时 %', v_total, v_nb, to_char(clock_timestamp() - v_t0, 'MI:SS');
        RAISE NOTICE '  被保护锁留下的跨窗口行：% 行（属相邻保留窗口，预期）', v_kept;
    ELSE
        RAISE NOTICE '===================== [%] 未完 =====================', r.v_seg;
        RAISE NOTICE '  本次删除 % 行 / % 批，剩余待删 % 行 —— 把本段原样重跑一遍即可续上', v_total, v_nb, v_deleted;
    END IF;
END $$;


-- ═════════════════════════════════════════════════════════════════════
--  第 4 步 · 收尾校验（只读；四段都报「完成」后执行）—— 每条单独执行
-- ═════════════════════════════════════════════════════════════════════
-- 4a. 四个删除区间：to_delete_left 必须全为 0。
--     kept_cross_window 是被保护锁留下的行（预期只有 G3 的 1 行，id 8459714）。
SELECT t.v_seg,
       (SELECT count(*) FROM wss_price_ticks p
         WHERE p.id >= t.id_lo AND p.id < t.id_hi
           AND p.block_time >= t.bt_lo AND p.block_time < t.bt_hi)              AS to_delete_left,
       (SELECT count(*) FROM wss_price_ticks p
         WHERE p.id >= t.id_lo AND p.id < t.id_hi AND p.block_time < t.bt_lo)   AS kept_cross_window,
       (SELECT string_agg(x.id::text || '@' || to_char(x.block_time, 'MM-DD HH24:MI:SS'), ' , ' ORDER BY x.id)
          FROM (SELECT id, block_time FROM wss_price_ticks z
                 WHERE z.id >= t.id_lo AND z.id < t.id_hi AND z.block_time < t.bt_lo
                 ORDER BY id LIMIT 20) x)                                        AS kept_sample
  FROM (VALUES
        ('G1', 165249::bigint,   2824232::bigint,  '2026-09-24T00:00:00Z'::timestamptz, '2026-10-03T00:00:00Z'::timestamptz),
        ('G2', 3711173::bigint,  7859082::bigint,  '2026-10-05T00:00:00Z'::timestamptz, '2026-10-19T00:00:00Z'::timestamptz),
        ('G3', 8459711::bigint, 10667391::bigint,  '2026-10-21T00:00:00Z'::timestamptz, '2026-11-02T00:00:00Z'::timestamptz),
        ('G4', 11239486::bigint, 11267269::bigint, '2026-11-16T00:00:00Z'::timestamptz, '2026-11-17T00:00:00Z'::timestamptz)
       ) AS t(v_seg, id_lo, id_hi, bt_lo, bt_hi)
 ORDER BY t.id_lo;

-- 4b. 三个保留区间必须完好。rows 必须等于：
--       K1 886,941   K2 527,823   K3 571,990
SELECT 'K1 留 w1003' AS keep, count(*) AS rows, min(id) AS min_id, max(id) AS max_id,
       min(block_time) AS first_bt, max(block_time) AS last_bt
  FROM wss_price_ticks WHERE id >= 2824232  AND id < 3711173
UNION ALL
SELECT 'K2 留 w1019', count(*), min(id), max(id), min(block_time), max(block_time)
  FROM wss_price_ticks WHERE id >= 7859082  AND id < 8459711
UNION ALL
SELECT 'K3 留 w1102', count(*), min(id), max(id), min(block_time), max(block_time)
  FROM wss_price_ticks WHERE id >= 10667391 AND id < 11239486;

-- 4c. 清理后的体量
SELECT pg_size_pretty(pg_table_size('wss_price_ticks'::regclass))           AS table_bytes,
       pg_size_pretty(pg_indexes_size('wss_price_ticks'::regclass))         AS idx_bytes,
       pg_size_pretty(pg_total_relation_size('wss_price_ticks'::regclass))  AS total_bytes,
       (SELECT n_dead_tup FROM pg_stat_user_tables WHERE relname = 'wss_price_ticks') AS dead_tuples;


-- ═════════════════════════════════════════════════════════════════════
--  第 5 步 · 回收空间（单独执行这一条；不能放在事务块里）
-- ═════════════════════════════════════════════════════════════════════
-- DELETE 只是把行标记为死元组。VACUUM（非 FULL）不锁表，清掉索引里的死元组、
-- 把堆里腾出的空间标记为可复用；表文件本身通常不会缩小。
VACUUM (VERBOSE, ANALYZE) wss_price_ticks;
