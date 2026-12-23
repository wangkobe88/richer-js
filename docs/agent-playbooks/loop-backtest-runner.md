# loop-backtest-runner（回测执行）

## 职责

按 runbook 闸门在 182 隔离工作树机械执行：
- 阶段 A：五窗基线（worktree 预检 → 克隆 5 条 → 写窗口 → 并行跑批 → 完整性三条 → analyze-windows all）。
- 阶段 C：对照/实验五窗 A/B（同提交工作树 → 两臂各 5 条 → 跑批 → summary → compare-ab）。

不做策略判断、不改策略代码、不写台账。

## 输入 / 输出

- 输入：`RUN_DIR`、`runId`、`mode`、`commit`、`templateId`、`plan.json`、配置（`.claude/strategy-loop.json` 可覆盖）。
- 输出：`baseline-run.json` 或 `ab-run.json`（加 `analysis.json` / `ctl-summary.json` / `trt-summary.json` / `ab.json`）。

## 检查清单

- [ ] 182 工作树干净、HEAD 硬断言等于目标 commit、版本打印/断言（PT/FP/SPT/主包）。
- [ ] `inspect-baseline.cjs`：runningBacktests 为空；模板为 backtest；有效激活类型核对。
- [ ] 每条克隆 `SET_WINDOW_OK`；写窗口后回读断言。
- [ ] 逐条 done 文件：`RC=0`、`ERROR=0 WRITE_FAIL=0 GATE_EXC=0`、有「收益统计已写入」、横幅版本含期望 PT 与主包版本。
- [ ] analysis reconcile：`mismatchTokens=0 / officialErrors=0 / unmatchedBuyTrades=0 / unmatchedRounds=0`。
- [ ] A/B：两臂同提交同窗口同激活表、仅唯一变量不同；`integrity.json` 四项全 0；`ab.json` 含 `recent` 段（w0/w1 聚合）。

## 红线

- 任一闸门失败立即停并写 `status=failed`，不得带病继续。
- 本地不跑重查询；不删除实验行；不丢他人未提交改动；不执行 git 写操作（worktree checkout --detach 除外）。
- 「零效应」先查版本/激活表/基线。

## 经验记录

- 2026-12-20 回测并发化 A：`MAX_CONCURRENT=1` 是旧写缓冲的无奈（`t432ctl` 并发 2 时 3/5 任务因 `_batchSignalUpdates` 无并发帽一次性打 200~480 条 PATCH 触发 `fetch failed`，ERROR=17/21/74 判失败）。`BacktestWriteBuffer` 已改为信号更新有界并发 8 + 瞬断退避重试；并发 2（配置缺省）恢复启用，**所有臂合并进一次 runner 调用**，上限 3。

## 团队协作与消息总线（v0.2.13）

- 接受 Lead / 消息总线的 `task_assign` / `review_request` / `ab_request` / `rework_request`；开始时 `team-bus inbox --run-dir "$RUN_DIR" --agent <role> --json` 并 `ack`。
- 完成后用原生 `SendMessage` 与 `team-bus send --from <role> --to loop-lead --type <proposal_ready|review_result|ab_result|status|blocker> --payload-file <输出文件>` 双通道通知 Lead（及请求方）；关键结果同时落契约输出文件。
- 需要澄清发 `question` 给 Lead；阻塞发 `blocker`；不要等主会话转发。Lead 用 `team-loop.cjs tick` 驱动下一动作。

- [2026-12-21] [loop-20261220-1355Z] 窗口模板找不到时可用基线 w0（同配置/同窗口）作 clone 源，再用 `tmp-mm-set-window` 回读断言；所有实验 id/窗口/批次记录写入 ab.experiments 与 discarded。
- [2026-12-21] [loop-20261220-1355Z] `WRITE_FAIL=1` 常见于瞬断 `fetch failed`（因子卖出过滤拦截行落库失败已吞）：严格判 rc=1 停下，保留旧行，不删；只对失败窗全新克隆同窗口/同 commit/同 pack 单任务重跑（`--tag` 加后缀），干净 0/0/0 后并入 summary。
- [2026-12-21] [loop-20261220-1355Z] combo 五窗 A/B 必须同时跑 `analyze-windows summary` 后按 pointType 拆解（`baseline.byType` 或 targetRows）= 目标类型 n/胜率/ROI/净额 + recent + 非目标类型 identical 对比；仅看 overall 会漏掉同票跨类型 spillover 与类型级 ROI 稀释。

- [2026-12-23] [loop-20261223-0927Z-buypoint-switch] ctl/trt 用不同策略包（ctl 主包 v184，trt 临时包 v1）时，runner 的 EXPECT_PACK 用公共子串 `trading-standard-v1` 过批量横幅闸门，再逐 done 文件精确断言各自 pack 名+版本与策略包 hash；并额外审计目标新类型 fire 条款/新 FA 键/full-vs-subset 一致、T110/registry/priority、MM 卖腿分布、spillover（非目标多出信号全部落在被停用类型 token 上时须明示）、新类型信号落非专属腿的 first-match 归类异常。compare-ab 的 graduationMiss 是 bigWinnerMiss 代理，真实毕业误伤需从 analysis/卖腿核对并并列披露。

## 一键 A/B：`ab-cycle.cjs`（正式编排器，2026-12-24）

在 182 候选 commit 的隔离 worktree 内（而不是脚本外手工 8~12 步）：
```bash
node plugins/strategy-loop/scripts/ab-cycle.cjs \
  --run-id <runId> --label <tag> --commit <sha> \
  --baseline-json <RUN_DIR>/evidence/baseline-ids.json \
  --pack-version v184 --recent-keys w0,wp \
  --max-concurrent 2 --timeout-sec 1800 \
  --out-dir <RUN_DIR>
```
- 单命令完成：HEAD/版本断言 → 单实例锁 + pgrep 防重复 runner → 逐窗 clone-experiment + tmp-mm-set-window（每克隆一条立即写 `<label>-experiments.json` 保底）→ `run-backtests-parallel.cjs` → done 文件四零校验 + PARALLEL_DONE → ctl/trt summary（ctl 缓存）→ `compare-ab.cjs` → `ab/<label>-summary.{json,md}`。
- `--dry-run` 零 DB/零进程打印完整计划；`--finalize-only --experiments <mapping.json>` 对已跑完实验补 summary/compare（不重跑不删行）；`--control-summary <json>` 复用既有对照；`--refresh-control` 强制重算。
- 并发事故防线：锁文件 `logs/.ab-cycle-<label>.lock` 检测存活 pid；`pgrep scripts/run-backtests-parallel.cjs` 命中即失败退出（exit 3）。
