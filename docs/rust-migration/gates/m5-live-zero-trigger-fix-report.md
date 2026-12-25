# M5 live 零触发 / 停止统计 ERROR 调查与修复报告（B-LIVE-1 OPEN；B-LIVE-2 FIXED）

- 日期：2026-12-25
- 分支：`fix/m5-live-buy-trigger`（隔离 worktree `/private/tmp/rm-m5-live-trigger`；基于 main `d061a6e65` = `4f863ab8c` + docs-only canary report commit；未改 main、未 push、未碰 182 主树）
- 修复提交：`1442218bf`（`fix(richer-engine): inject production StatsProvider for experiment stats (B-LIVE-2)`）；本报告单独提交
- 结论：
  - **B-LIVE-2（停止/定期统计 ERROR「统计服务未注入」）：已修复并验证**。生产 CLI wiring 注入 `ProdStatsProvider`（复刻 JS `ExperimentStatsService` 语义，复用 `richer-backtest` 已 parity 锁定的 stats 计算）；零 DB/零网络单测 5 条全过；182 虚拟影子 30s stats 周期运行期间写入 20+ 次「统计已保存」、`[ERROR]=0`、`experiments.stats` 由 null 变为 9 键 stats 对象，优雅停止无统计错误。
  - **B-LIVE-1（canary 30min 零买入触发）：未修复，保持 OPEN**。已取得正反两类证据：
    1. 对 canary 窗口 183 个新币的真实 tick 做 **JS 离线重放**（JS `FourMemeFactorAggregator` + v185 22 条买腿 + `ConditionEvaluator`，与线上 live 同一套代码；同一重放器先对 DTX/BUTTER/SPACE MONKEY 真实信号做了命中校验）= **0 条买腿条件为真**（1107 个非尘评估点，dust 门 0.001、无 preFilter、最宽松口径）——canary 的 30min 新币切片本身没有满足触发条件的帧，故「canary 零触发」不能单独证明 Rust 触发缺陷。
    2. 但在活跃时段虚拟影子（07:48–07:56Z，`e707a813`）中，Rust live 触发链路**能正常工作**：3 次 P26 触发（鸡坚强 `0x590a3a47…`）与 JS 生产 live 同 token 的 3 次 P26 信号一致（同腿；前两次门拒码同为 `factor_gate_mm_fast_block_pull` / `factor_gate_mm_holder_recent4_weak`；因子值一致到 ~1s 时间偏移；`DBG_NO_FACTORS=0`，preFilter 未吞评估；199 次 debounce fire）。
    3. 但同时观测到 **未闭合的实盘差异**：07:30–07:42Z 影子（`5dec39ed`）中 BrainToken `0x2ff6264d…` Rust 仅 1 次 P29 信号（07:36:36.5Z，门拒 `factor_gate_mm_post_peak_dry`），而 JS 生产 live 在同 token 有 4 条 BUY 信号（07:36:35 P29、07:36:52 P29、07:36:52 P26、07:36:56 P26）；同一目标窗 JS 离线重放在 07:36:51–58 仍判 P29/P26 为真（actTotalBnb≈2.12–2.49 对阈值 2.1、blockGapLe1Pct16=81.25 对阈值 80 —— 余量很窄）。且 07:48–07:56 影子的 Rust 触发时刻相对 JS live 有约 1.5–4.7s 滞后（鸡坚强 07:51:19.6 → 07:51:21.1 等）。**该差异需继续定位；B-LIVE-1 不能以「市场静默」关闭，也不建议将其当作通过项再跑 live canary。**

## 1. 调查范围与约束

- 182：全程未改主树 HEAD `3edb9f6e3`；生产 live `a000d92c` PID `3741395` 全程运行未触碰（影子运行前后存活）；未执行真实链上交易、未删任何实验行（新建虚拟实验行 `5dec39ed…`、`e707a813…` 保留）。
- 182 隔离构建目录 `/home/ubuntu/rm-m5-trigger`、`/home/ubuntu/rm-m5-trigger-target` 已删除；小证据保留 `/home/ubuntu/rm-live-trigger-evidence/`（约 200KB）。
- 版本：代码/策略常量与 canary 一致（策略包 `trading-standard-v1` v185 / `479f3109-41ac-4424-bb2b-5309c47ee88a`；PT333 / FP183 / SPT8；modules pointType:v1 cheatCheck:v2 factorCheck:v1 actFrontGate:v2 buyPointCheck:v2）；dry-run 日志确认 12 激活点位类型、`FA preFilter 已启用（11 个 age 区间）`。

## 2. B-LIVE-2 修复（已落地）

### 2.1 根因
Rust 引擎 `AbstractEngine::calculate_and_save_stats()` 依赖注入端口 `EnginePorts.stats_provider`；生产 CLI `ProductionPortsFactory::build()` 从未设置它（`None`）。stats 周期定时器到点（`stats.interval` 缺省 30min，恰与 canary 30min 同刻）即报
`[ERROR] 计算统计数据失败: 统计服务未注入`，`experiments.stats` 保持 `null`。
JS 侧 `AbstractTradingEngine._calculateAndSaveStats()` 每次动态构造 `ExperimentStatsService`，因此无此错。

### 2.2 修复（最小、不改策略/语义）
- 新增 `rust/crates/richer-cli/src/engine_stats.rs`：
  - `ProdStatsProvider` 实现 `StatsProvider::calculate_stats(experiment_id) -> Result<Value, String>`；
  - 通过既有审计 PostgREST store 分页查 `trades`（`experiment_id=eq`，`order=created_at.asc,id.asc`，`offset/limit 1000`，与 M2 生产 stats 同形；JSON 用 `richer-backtest` JS 兼容 `parse_json` 解析，语义同 supabase-js）；
  - 复用 `richer_backtest::stats::pnl_fifo::calculate_experiment_stats`（`getTrades` 42P01/PGRST116→空、FIFO `calculateTokenPnL`、`calculateStatsFromReturns`、9 键 `ExperimentStats::to_json()`）；输出经 `JSON.stringify` 语义转 `serde_json::Value`；
  - 其它查询错误抛 `查询交易数据失败: <msg>`（不静默零值，对应 JS throw）；
  - 时钟用注入的引擎 clock（`now_ms`）。
- `rust/crates/richer-cli/src/engine.rs`：`ProductionPortsFactory::build` 设置
  `ports.stats_provider = Some(Box::new(ProdStatsProvider::new(self.store.clone(), engine_clock_rc)))`（dry-run/构建期零 I/O，只在 stats interval 触发时读库）。
- `rust/crates/richer-cli/src/lib.rs` 导出 `engine_stats`。

### 2.3 测试（零 DB 零网络，新增）
`rust/crates/richer-cli/tests/m5_live_stats_provider.rs`（fake `RawHttpTransport` + fixed clock）5 条：
- 空 trades → 9 键全 0 + `calculatedAt` 正确；请求形状断言（`/rest/v1/trades`、`experiment_id`、`order=created_at.asc,id.asc`、`offset=0&limit=1000`）；
- 1000+1 行分页 + FIFO 统计数值（spent/received/bnbChange/totalReturn/winRate）与 JS 语义逐步断言；
- `42P01` / `PGRST116` → 空 stats（对齐 JS `getTrades`）；
- 其他查询错误（如 `57014`）→ 返回 `查询交易数据失败: …` 不吞；
- `ProductionPortsFactory` dry-run 构建阶段零 I/O、`stats_provider` 已注入且可算出合法 stats。
另在既有 `production_ports_factory_dry_run_zero_io_and_real_collector_host_wiring` 增加 `assert!(ports.stats_provider.is_some())` 回归锁（tamper：删注入即挂）。

### 2.4 验证
- 本地：`RUSTFLAGS="-D warnings" cargo test --manifest-path rust/Cargo.toml -p richer-engine -p richer-collector -p richer-cli --offline` →
  **974 passed / 0 failed / 0 ignored**（106 个测试二进制；含新增 5 条与 `m5_engine_cli` 26 条）。
  - 注：无 `config/strategy-packs/trading-standard-v1.json`（main 未跟踪文件）时既有 `tools_cli7::strategy_cli_js_oracle_parity` 失败，与本次改动无关；临时软链该 fixture 后全绿，未提交 fixture。
  - `RUSTFLAGS="-D warnings"` 零警告；无新增 crate/依赖；无 unwrap/expect/panic/unsafe 新增。
- 182（release，`RUSTFLAGS="-D warnings"` `--offline --locked`）：
  - 虚拟影子 `5dec39ed-b9f8-400f-bae8-d9916029ba44`（07:30:05–07:42:05Z，stats interval 30s）：日志 `统计已保存` ×22、`[ERROR]=0`、`计算统计数据失败=0`；`experiments.stats` 由 `null` 变为
    `{tokenCount:0,profitCount:0,lossCount:0,winRate:0,totalReturn:0,bnbChange:0,totalSpent:0,totalReceived:0,calculatedAt:"…"}`（该影子 0 成交，符合预期）；优雅停止终态 `stopped`，无残留进程/锁。
  - 对照 canary `2cc7a481`：`experiments.stats=null` 且日志有 `[ERROR] 计算统计数据失败: 统计服务未注入`（B-LIVE-2 原现场）。

## 3. B-LIVE-1 调查证据（未修复，OPEN）

### 3.1 方法：用同源 JS 实现离线重放真实 tick
脚本 `js-replay-exp.cjs`（182 临时脚本，已清理）：读取 `experiment_tokens` + `wss_events token_create`（`blockTimeMs`/`totalSupply`/creator/txHash/platform）+ 窗口内 `wss_price_ticks`，按 `(block_number, log_index)` 喂 JS `FourMemeFactorAggregator`（live dust 门 0.001 BNB；不注入 preFilter，最宽松），每个不同秒 tick 后 `+250ms` 调 `buildFactorMap(now)`，用 JS `ConditionEvaluator` 逐条评估 v185 22 条买腿（触发层；不含 signalGate 消耗/premise 让位等后续状态机）。
**方法校验**（对真实 JS live 信号）：
- DTX `0xad4e82f8…`：07:17:18.25 命中 P29（JS live 信号 07:17:19.353 P29 `mm_early_confirm`）；过滤 dust 后仍命中。
- BUTTER `0x1df26a54…`：07:35:05–07:35:07 命中 P29/P26（JS live 07:35:05.7 P29、07:35:06.9 P26）。
- SPACE MONKEY `0x10be083b…`：06:34:17–06:36:12 命中 P33（JS live 06:34:53/06:36:11 P33）。

### 3.2 canary 窗口结果（`2cc7a481`，06:39:00–07:09:30Z）
- `experiment_tokens=183`；有 tick 的 163；有非尘 tick 的 37；
- `wss_price_ticks` 窗口内该 183 币共 2799 行（非尘 1359；去重到不同秒评估点 1107）；
- **22 条买腿逐条命中计数全 0**（`anyLegHits=0`）；近失统计：`age≥3s` 1061、`actTotalBnb≥2.1` 4、`tradesPerSec≥1.5` 51、`blockGapLe1Pct16≥80` 21、`currentVsLaunchPct∈[80,300]` 11 —— 多条件极少同时成立。
- 同窗口全链 `wss_price_ticks` 8421 行（非尘 3934）；canary 引擎 `factorsUpdated=7040`（≈两阶段 price+wallet 事件；扣 preFilter/尘）与 `debounceFired=1014`（对比重放 1107 评估点）量级吻合，说明事件/去抖链路在跑。
- 解释与边界：canary 为新进程冷启动，买池只含窗口内新建的 183 币；生产 JS live 同期被停（06:38:54–07:12:30），不存在可比的 JS live 池；canary 窗口内这 183 币的 JS 重放本身就是 0 命中。因此**canary 零触发不能单独归因 Rust 缺陷**；但也不能证明 Rust 实时路径完全等价（见 3.3）。

### 3.3 活跃时段虚拟影子（与生产 JS live 同窗口对照）
1) `5dec39ed`（07:30:05–07:42:05Z，110 币）：
- Rust：1 条信号（BrainToken `0x2ff6264d…`，07:36:36.501，P29 `buy_3_29`/`mm_early_confirm`，门拒 `factor_gate_mm_post_peak_dry`；factor：age=25.5s, cvs=93.84, act=2.213, gap=81.25, b2=69.38, tps=1.647, tradedBlk=25）。
- JS 生产 live 同 token：4 条 BUY（07:36:35.282 P29 同门拒码 + factor 几乎相同：age=24.28, cvs=93.84, act=2.263；随后 07:36:52.045 P29、07:36:52.809 P26、07:36:56.974 P26）。
- JS 离线重放该影子 110 币：6 次腿命中（BrainToken 07:36:52/57/58 的 P29/P26；绵绵小羊 07:40:20 P26/P29），与 Rust 仅 1 次不符；
- 排查：`preFilter` 不吞（无 preFilter 重放仍命中；且 `build_factor_map` 返回 None 在调试影子里为 0 次）；`EntryPremise` 让位仅在确认腿已触发后才发生（此时 P26 count=0）；P26/P29 `maxTriggers=3` 未耗尽；触发计数/冷却路径正常（见 3.3.2）。怀疑**实时评估时序滞后 + 阈值边界**：BrainToken 命中帧 `actTotalBnb≈2.12–2.49`（线 2.1）、`blockGapLe1Pct16=81.25`（线 80）余量极小；把 JS 重放评估锚后移 1.2s 仍余 13 帧命中，但 Rust 相对 JS live 的触发时刻在另一活跃票上实测滞后 1.5–4.7s（见下），足以把此类窄窗因子推过线。另 quote `0x9b8e987e…` 的 `staleMaxMs=300s` 到期时刻（~07:36:47，首个 quote_set ~07:31:47）与失触发时刻（07:36:51）巧合同步，但未观察到 quote 汇率失败/负缓存日志，也未在调试影子复现停摆，暂列次要假设。
2) `e707a813`（07:48:17–07:56:17Z，调试插桩临时构建；88 币）：
- 实际触发 3 次 P26（鸡坚强 `0x590a3a47…`：07:51:21.077 / 07:51:25.976 / 07:51:43.704）；JS 生产 live 同 token 同腿同 3 次（07:51:19.592 / 07:51:23.651 / 07:51:38.993）——**触发次数、腿、前两次门拒码一致**（第三次门拒码不同：Rust `mm_holder_recent4_weak` vs JS `mm_reg_blk_net_buy_weak`，因子值/快照时点偏移）；因子键对比（age/act/tps/gap/b2/tradedBlk 等）基本一致（Rust 均晚 ~1.5–4.7s）。
- 调试统计：`DBG_FIRE=199`、`DBG_NO_STRAT=188`、`DBG_NO_FACTORS=0`、`DBG_FIRE_RESULT=199`；`EntryPremise 前提腿让位` 正常（P26 触发后 P29 让位）；P26 达 3 次后 `excl=Some(["buy_1_26"])` 正常；无 `[ERROR]`；resolver 停止统计 `wssOverflows=0 rpcErrors=0 senderNull=13`（另停止时出现 `SenderResolver WSS 通道连续 5 次错误熔断 10min 走 dataseed：wss_stopped` 写在途收尾，不影响数据）。
- 结论：Rust live **触发/去抖/门层/点位分类/信号落库链路可正常触发**；但 **BrainToken 漏触发差异仍未定位**，且 Rust 相对 JS live 的触发时刻已出现 1.5–4.7s 滞后，可能改变窄窗触发结果。

### 3.4 建议的下一步（定位根因）
1. 对同一 token（如再遇 BrainToken 形态）在影子构建中打印每次 debounce fire 的完整关键因子表（含 `exclude`、`premise`、`build_factor_map` 是否 None、`age/created_at/now`、`blockGapLe1Pct16/actTotalBnb/currentVsLaunchPct/...`）并与生产 JS live 同 token 信号 metadata 逐键比对（本报告调试构建路径已跑通，临时插桩已移除且未提交）。
2. 定位 1.5–4.7s 评估滞后来源（分段埋点：WSS 到达 → FA price 段 factorsUpdated → resolver wallet 段 factorsUpdated → debounce fire → BuyEval；重点查 resolver 合约行回推、`tick.getTransactionByHash` 延迟、poll 50ms、以及 live `now_ms`/block_time 偏移）；若属实时路径延迟，需按策略语义不得改动阈值前，先确认 gate/触发窗口敏感性。
3. 在真正活跃窗口（例如生产 JS live 刚连续出信号后）做更长虚拟影子对照（同 token 双跑 Rust 虚拟 + 生产 JS live），用同源 replay 辅助归因；若确认瓶颈在 quote-rate 缓存/刷新，补对应日志（`Ok(None)` 目前静默）与测试。
4. **不建议在当前状态下直接再跑真实 live canary 作为验收**：B-LIVE-2 已可合并；B-LIVE-1 差异未闭合前，真实 canary 仍可能零触发，且无法区分策略静默与漏触发。

## 4. 残余风险
- `ProdStatsProvider` 的 `trades` 分页排序为 `created_at ASC, id ASC`（M2 既有文档化同款；JS 现网只有 `created_at ASC`），仅在分页边界同 `created_at` 行时可能顺序不同；per-token FIFO 仍按 JS 三级排序，风险极低。
- 182 影子验证为零成交场景（stats 全 0 写入）；非零 FIFO 统计由单测（1000+1 分页）与 `richer-backtest` 既有 parity 测试覆盖，未在 182 用真实多笔成交实验行验证 provider 输出与 JS 逐键一致（合并前可在 182 对任一有成交的旧实验单次计算比对）。
- B-LIVE-1 差异未定位；preFilter、resolver 延迟、quote-rate 刷新与实时因子细微差异均未排除。
- 真实 live 买入/卖出/回执/余额差/链上路径本次未验证（未发真实单）。

## 5. 证据文件（182 `/home/ubuntu/rm-live-trigger-evidence/`）
`dryrun.log`、`rust-shadow-verify-engine.log`（5dec 未插桩影子）、`rust-shadow-debug-engine.log`（e707 临时插桩影子）、`js-replay-canary.json`、`js-replay-shadow.json`、`js-replay-debug.json`（均脱敏，无 key/完整含密 URL）。
实验行保留：canary `2cc7a481`（stopped，未动）、虚拟验证 `5dec39ed-b9f8-400f-bae8-d9916029ba44`（stopped）、`e707a813-c6c1-4376-b8da-82f0c0eb7740`（stopped）；f7a1b16d 未触碰。
