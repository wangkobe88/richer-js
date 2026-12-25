# QA：M5 live stats provider（B-LIVE-2）独立核查报告

- 日期：2026-12-25
- QA 对象：main 合并提交 `f414fd0f0`（`merge: M5 live B-LIVE-2 stats provider fix + B-LIVE-1 investigation report (fix/m5-live-buy-trigger)`）
  - 代码提交 `1442218bf`（`rust/crates/richer-cli/src/{engine_stats.rs,engine.rs,lib.rs}` + 测试 `m5_live_stats_provider.rs` / `m5_engine_cli.rs`）
  - 报告提交 `8bc79d26a`（`docs/rust-migration/gates/m5-live-zero-trigger-fix-report.md`）
- QA 分支 / 工作树：`qa/m5-live-b2` / `/private/tmp/rm-m5-stats-qa`（基于 `f414fd0f0`；未改 main、未 push、未合 main、未触碰 182 主树/生产 live `a000d92c` PID `3741395`/任何实验行、未运行真实 live 或删实验）
- 结论（范围限定）：
  - **B-LIVE-2（生产 stats provider 注入与语义）PASS**：生产 wiring 已注入 `ProdStatsProvider`，逐键语义与 JS `ExperimentStatsService` 等价；离线测试 974 passed / 0 failed / 0 ignored（106 二进制，`-D warnings` 0 警告，含新增 5 条）；6 组独立 tamper 全部被测试捕获；182 只读证据自洽（虚拟影子 `5dec39ed` stats 9 键非 null ×22 次保存 ERROR=0；canary `2cc7a481` stats=null + 原 ERROR）。
  - **B-LIVE-1 仍 OPEN**：报告结论成立（canary 零触发不能单独证明 Rust 缺陷，但 B-LIVE-1 不能关闭）。182 只读核对证实 Rust 在活跃窗口存在漏触发（`5dec39ed` 仅 1 信号 vs JS live 4 信号 / JS 离线重放 6 命中，含 BrainToken 4 帧与绵绵小羊 2 帧）与约 1.5–4.7s 触发滞后（`e707a813` vs JS live 3 对信号实测 1.485 / 2.325 / 4.711s）；根因未定位。
  - **Gate 5 不自动标 / 不建议当前直接再跑真实 live canary 验收 M5-02**：建议先在无停盘成本的虚拟影子窗口定位 B-LIVE-1（活跃窗口对照 + 分段埋点），确认触发与时序等价后再排真实 canary（届时同时复验 B-LIVE-2 的非零成交 FIFO stats）。

## 1. 改动范围与静态检查

- 合并组成：`f414fd0f0` 第一父 `c356d661a`（main），第二父 `8bc79d26a`；`git diff f414fd0f0^1 f414fd0f0` 恰为 6 文件 493 行新增，无冲突解决夹带改动；代码文件与 `1442218bf` 一致（仅 docs 与 `m2_t9_fixtures.rs` 在 main 侧另有既有差异）。
- 文件清单：`rust/crates/richer-cli/src/engine_stats.rs`（新增 141）、`src/engine.rs`（+8）、`src/lib.rs`（+1）、`tests/m5_live_stats_provider.rs`（新增 243）、`tests/m5_engine_cli.rs`（+3 断言）、`docs/rust-migration/gates/m5-live-zero-trigger-fix-report.md`（+97）。
- 无新 crate、无 `Cargo.toml` 改动、`Cargo.lock` 未变、无 JS/策略/DDL/配置/脚本改动。
- 生产新增代码（`engine_stats.rs` 全文 + `engine.rs` 新增 8 行）：无 `unwrap/expect/panic!/todo!/unimplemented!/unsafe`；无敏感数据打印或 secret 泄露（测试仅用假 `svc-test`/`stats.test`；生产请求头沿用既有 `PostgrestStore`，不落日志）；`RUSTFLAGS="-D warnings"` 0 警告。
- 是否 touch 无关文件：否（只 6 文件）。
- 注：`ProdStatsProvider::PAGE_SIZE` 为公开常量但测试未引用（仅文案性冗余，无影响）。

## 2. 语义正确性核查（对 JS `ExperimentStatsService` 与引擎路径）

参照 JS：`src/web/services/ExperimentStatsService.js`（`calculateExperimentStats` / `getTrades` / `calculateTokenPnL` / `calculateStatsFromReturns`）、`src/trading-engine/core/AbstractTradingEngine.js`（`_calculateAndSaveStats` / `_checkAndCalculateStats`）、Rust `richer-engine` `abstract/lifecycle.rs`（`StatsProvider` / `calculate_and_save_stats` / `check_and_calculate_stats` / `init_stats_config`）、`richer-backtest/src/stats/pnl_fifo.rs`、`prod/postgrest_repos.rs`（`update_stats`）。

| 项 | 判定 | 证据/说明 |
|---|---|---|
| trades 查询形状（表/过滤/分页） | **PASS** | `StoreTradesRepository` → `select_rows_raw("trades", SelectSpec{columns:"*", eq experiment_id, order created_at asc + id asc, offset, limit})`；与 JS `.from('trades').select('*').eq('experiment_id', id).range(offset, offset+999).order('created_at', asc)` 同形；空结果测试断言 URL `experiment_id=eq.exp-empty`、`order=created_at.asc%2Cid.asc`、`offset=0&limit=1000`。注：多 `id.asc` 次级键=既有文档化确定性改进（见残余 N3）。 |
| 分页循环（1000/页） | **PASS** | `get_trades`：页长 == 1000 续页、`offset += 1000`、短页终止（与 JS `hasMore = data.length === pageSize` 同）；测试 1000+1 行断言 2 次请求（`offset=0&limit=1000` → `offset=1000&limit=1000`）。 |
| 空/错误语义 | **PASS** | 空数组/空 body/null → 空 stats 9 键全 0 + `calculatedAt`；`42P01`/`PGRST116` → 返回空（对齐 JS `getTrades` 两码）；其它错误 → `Err("查询交易数据失败: <message>")` 透传不吞（对应 JS throw）；`engine_stats.rs` 的 `Err(e)` 分支保留 `code/message`，测试 `57014` 断言错误文案。 |
| JSON 解析语义 | **PASS** | 复用 `richer_backtest::js_json::parse_json`（JS `JSON.parse` 数字语义）；注：非数组 200 对象响应 Rust 包成 1 行、supabase-js 对对象 `data.length` 为 undefined 会忽略——仅异常响应边缘，见残余 N4。 |
| FIFO PnL / 统计公式 | **PASS** | 复用 parity 锁定的 `calculate_token_pnl*`（status/trade_status、方向回退、`parseFloat(x||0)`、FIFO 队列、尘埃 1e-8、`totalCost||1`、remainingCost 计入 totalReceived 的 JS quirk、profit/loss/winRate/totalReturn/bnbChange）与三级排序 `created_at||executed_at → executed_at||0 → String(id)`；测试 1000 买单(各 0.001B/100 代币)+1 卖单(100000 代币→0.002B) 断言 tokenCount=1 / lossCount=1 / totalSpent=1 / totalReceived=0.002 / bnbChange=-0.998 / totalReturn=-99.8。 |
| 9 键 JSON 形状/数值序列化 | **PASS** | `ExperimentStats::to_json()` 键集与 JS 相同且顺序一致（tokenCount/profitCount/lossCount/winRate/totalReturn/bnbChange/totalSpent/totalReceived/calculatedAt）；`stringify()` 走 `jsnum::json_stringify_number`（±0→"0"、NaN/Inf→null、JS 指数格式），再 `serde_json::from_str` 存入 `Value` 写 PATCH；数值语义与 JS 一致（DB 列为 jsonb，文本格式无关）。 |
| `calculatedAt` / 时钟注入 | **PASS** | `ProdStatsProvider` 注入 `engine_clock_rc`（与引擎 `EngineClockPort`/collector 同一个 `SystemEngineClock`），经 `CoreClockAdapter` → `time_iso::format_now_iso`（UTC 毫秒 ISO，同 `new Date().toISOString()`）；空结果测试固定时钟断言精确 `"2026-01-01T00:00:00.000Z"`；生产工厂测试断言 24 字符。 |
| `ProductionPortsFactory` 注入 | **PASS** | `engine.rs` 在 `build()` 为所有模式统一设置 `ports.stats_provider = Some(ProdStatsProvider::new(self.store.clone(), engine_clock_rc))`；dry-run 构建零 I/O（测试断言构建期 `requests` 为空）；`m5_engine_cli` 既有 dry-run 测试新增 `assert!(ports.stats_provider.is_some())` 回归锁。virtual/live 共用同工厂与同 stats 定时路径（`intervals.rs` `"stats"` → `check_and_calculate_stats`）。 |
| 写回 `experiments.stats` | **PASS** | `calculate_and_save_stats` → `ExperimentRepo::update_stats` → `PostgrestStore::update_rows("experiments", eq id, {"stats": stats}, false)`（PATCH），与 JS `.from('experiments').update({stats}).eq('id', id)` 同义；已有 `m5_orchestration_lifecycle::stats_interval_writes_experiment_stats_and_handles_failure` 覆盖 interval 调用与失败日志 `计算统计数据失败: ...`。 |
| stats interval / enabled 配置 | **PASS** | `init_stats_config` 读 `strategiesConfig.stats.interval/enabled`，缺省 1800000ms / enabled=true，与 JS `AbstractTradingEngine` 同；`stats_enabled=false` 或 interval≤0 时 `calculate_and_save_stats`/`check_and_calculate_stats` 早退零副作用；统计间隔注册为循环 timer。 |
| 无 stats interval / 错误时行为 | **PASS** | 定时器到点错误仅 `log_error("计算统计数据失败: {e}")`，不中断引擎/不碰 stop 路径（`stop()` 不调用 stats，与 JS 一致）；注：报告/注释称「stop-exit timer/first stop timer」不准确——两端均无 stop 时 stats 调用，canary 的 ERROR 是 30min interval 与 `--max-runtime-ms=1800000` 同刻（见残余 N5）。 |
| 同步阻塞残余 | 观察项 | `calculate_stats` 在引擎主循环 timer 回调里同步阻塞调 PostgREST（>1000 trades 会多次顺序 HTTP；JS 为 async 非阻塞）。当前生产 live 78 trades=1~2 页、每 30min 一次，风险低；如未来大实验引发主循环延迟需评估异步化（残余 N1，非本次阻断）。 |

## 3. 离线测试

命令与结果（工作树 `qa/m5-live-b2`，独立 target）：

1. 按指定命令 `source "$HOME/.cargo/env" && RUSTFLAGS="-D warnings" cargo test --manifest-path rust/Cargo.toml -p richer-cli -p richer-engine -p richer-collector --offline`
   - **RC=101**，唯一失败：`tools_cli7::strategy_cli_js_oracle_parity`，报错 `FATAL 策略包快照读取失败: .../config/strategy-packs/trading-standard-v1.json (No such file or directory)`——该 fixture 为 main 未跟踪文件（`git status` 显示 `?? config/strategy-packs/`），与本次改动无关（既有环境问题）。
2. 临时复制该 fixture 到工作树 `config/strategy-packs/`（用后删除，未提交）重跑同一命令：
   - **RC=0，106 个测试二进制：974 passed / 0 failed / 0 ignored**；`warning:` 0 行；`[ERROR]` 0 行；新增 `m5_live_stats_provider` 5/5 通过、`m5_engine_cli` 26/26 通过。
3. 移除 fixture 后 `--no-fail-fast` 复查：**973 passed / 1 failed**，唯一失败仍为上述 `strategy_cli_js_oracle_parity`。

新测试覆盖评审（`tests/m5_live_stats_provider.rs`，假 `RawHttpTransport` + 固定时钟，零 DB 零网络）：
- 空 trades：9 键全 0、`calculatedAt` 精确、请求方法与 URL 形状（含排序/offset/limit）断言 —— 真实覆盖。
- 1000+1 分页 + FIFO：断言 2 次请求（offset 0/1000）与 spent/received/bnbChange/totalReturn/winRate 数值 —— 真实覆盖分页与 FIFO；排序 tie-breaker 未在本文件覆盖（既有 `richer-backtest` stats parity 测试覆盖）。
- `42P01`/`PGRST116` → 空 stats；`57014` → 错误文案透传且不静默零值 —— 真实覆盖。
- `ProductionPortsFactory` 注入：构建期零 I/O、`stats_provider` 存在、可算空 stats —— 真实覆盖注入（与 `m5_engine_cli` 回归锁双保险）。
- 覆盖缺口（低风险）：未直接断言 `update_stats` PATCH payload（由既有 `m5_orchestration_lifecycle` 覆盖）；未测精确 1000 整数倍多一空页、非法/空 body/null 响应、非数组对象响应；非空路径的 `calculatedAt` 时钟断言仅经工厂测试长度间接覆盖（固定时钟空路径已锁）。

## 4. 独立 tamper（实际改生产码 → 跑测试 → 还原）

工作树内逐项替换→跑对应测试→`git checkout --` 还原，最终 `git status` 干净。记录（输出摘要）：

| # | tamper | 改动 | 运行测试 | 结果 |
|---|---|---|---|---|
| T1 | 分页排序反转 | `engine_stats.rs` `order("created_at", true)` → `false` | `m5_live_stats_provider::empty_trades_yields_zero_stats_with_js_shape_and_query` | **FAIL**（RC=101，`assertion failed: reqs[0].url.contains("order=created_at.asc%2Cid.asc")` @ test:120） |
| T2 | 查询错误吞掉 | `engine_stats.rs` `Err(e)` 分支改为空页无错误 | `other_query_errors_surface_js_message_and_are_not_silently_zeroed` | **FAIL**（RC=101，panic @ test:192，expect_err 失败） |
| T3b | 缺失码空处理失效 | `pnl_fifo.rs` `if code == "42P01" \|\| code == "PGRST116"` → `if code == "__TAMPER_NEVER__"`（首次尝试 T3 因 `-D warnings` unused variable 编译失败，改为编译干净版本重测） | `missing_table_and_pgrst116_codes_return_empty_stats_like_js_get_trades` | **FAIL**（RC=101，panic @ test:180） |
| T4b | FIFO 统计错误 | `pnl_fifo.rs` `total_bnb_received += output_amount` → `+= 0.0 * output_amount`（首次 T4 因 `-D warnings` unused variable/mut 编译失败，重测） | `trade_pages_are_fetched_and_fifo_stats_match_js_semantics` | **FAIL**（RC=101，`expected 0.002, got 0 (raw=0)` @ test:73） |
| T5 | 删除生产注入 | `engine.rs` 注释掉 `ports.stats_provider = Some(...)` | `production_ports_factory_injects_...` + `m5_engine_cli::production_ports_factory_dry_run_zero_io_and_real_collector_host_wiring` | **FAIL**（RC=101，`expect("stats_provider must be injected")` @ test:238；`assertion failed: ports.stats_provider.is_some()` @ m5_engine_cli.rs:1409） |
| T6 | stats JSON 缺键 | `pnl_fifo.rs` `to_json()` 删除 `winRate` 键 | `empty_trades_yields_zero_stats_with_js_shape_and_query` | **FAIL**（RC=101，key 集 left 缺 `winRate` @ test:88） |

## 5. 182 证据只读核对（ssh，未写 182）

目录 `/home/ubuntu/rm-live-trigger-evidence/` 存在 6 文件（248KB）：`dryrun.log`、`rust-shadow-verify-engine.log`、`rust-shadow-debug-engine.log`、`js-replay-{canary,shadow,debug}.json`。只读 DB 查询（node + `dbManager` service key，select only）与日志复查：

| 报告声称 | 独立核实 | 判定 |
|---|---|---|
| 虚拟影子 `5dec39ed-b9f8-400f-bae8-d9916029ba44`（07:30:05–07:42:07Z，stats interval 30s）`统计已保存`×22、ERROR 0、`experiments.stats` 9 键非 null | 日志 `统计已保存`=22；`[ERROR]`=0；`计算统计数据失败`=0；DB：status=stopped、config `strategiesConfig.stats={enabled:true,interval:30000}`、`stats` 9 键全有（全 0，`calculatedAt:"2026-12-25T07:41:39.652Z"`）；trades=0；`dryrun.log` 正常 | **核实** |
| 对照 canary `2cc7a481`（`2cc7a481-7b79-49b9-b9e2-44a1386f36b3`）stats=null + 原 ERROR | DB：status=stopped、stats=null、trades=0、signals=0、183 tokens、`statsCfg.interval=1800000`；日志恰 1 条 `[ERROR] 计算统计数据失败: 统计服务未注入`（line 350）；尾部 metrics `factorsUpdated:7040 debounceFired:1014`；canary replay JSON：tokens=183 / ticks 2799 / nonDust 1359 / evals 1107 / anyLegHits=0 / trueHits=0 / near 各项与报告一致 | **核实** |
| JS 离线重放 canary 0 命中 | `js-replay-canary.json` 数值与报告 3.2 一致（183/163/37、2799/1359、1107、anyLegHits 0、near age3=1061/act21=4/tps15=51/gap80=21/curVs80_300=11） | **核实**（证据自洽） |
| 活跃影子 `5dec39ed`：Rust 仅 1 信号 BrainToken 07:36:36.501 P29 门拒 `factor_gate_mm_post_peak_dry`；JS live 4 信号；JS 离线重放 6 命中 | DB 核实 Rust 信号 1 条：07:36:36.501 BrainToken P29 `buy_3_29`，`execution_reason=factor_gate_mm_post_peak_dry`，因子 age=25.501/cvs=93.84/act=2.2133/gap=81.25/b2=69.38/tps=1.647/tradedBlk=25（与报告一致）；JS live 4 条：07:36:35.282 P29（同门拒码，age=24.28/act=2.2629）、07:36:52.045 P29、07:36:52.809 P26、07:36:56.974 P26；`js-replay-shadow.json` trueHits=6（BrainToken 4 帧 07:36:52.250/57.250/58.250，P29/P29/P26+P29；绵绵小羊 2 帧 07:40:20.250）；报告「actTotalBnb≈2.12–2.49」与证据实际 2.2531–2.5107 略有出入（结论「余量窄」不变，见残余 N5） | **核实（小数值出入）** |
| 调试影子 `e707a813`：3 次 P26 鸡坚强，与 JS live 同 3 次；前两次门拒码一致，第三次不同；Rust 滞后 1.5–4.7s；DBG_FIRE=199 / DBG_NO_STRAT=188 / DBG_NO_FACTORS=0 / DBG_FIRE_RESULT=199；ERROR=0 | DB 核实 Rust 3 条信号 07:51:21.077 / 07:51:25.976 / 07:51:43.704（均 P26 `buy_1_26`）；JS live 3 条 07:51:19.592 / 07:51:23.651 / 07:51:38.993 → 滞后实测 **1.485 / 2.325 / 4.711s**；前两次门拒码 `factor_gate_mm_fast_block_pull` / `factor_gate_mm_holder_recent4_weak` 一致；第三次 Rust `mm_holder_recent4_weak` vs JS `mm_reg_blk_net_buy_weak`；日志计数 199/188/0/199、ERROR=0 与报告一致；e707 stats 也非 null（9 键，额外佐证） | **核实** |
| 证据/清理边界 | 182 主树 HEAD 仍 `3edb9f6e3`；生产 live `a000d92c` status=running、PID 3741395 存活；实验行 `2cc7a481`/`5dec39ed`/`e707a813` 均保留 stopped；`/home/ubuntu/rm-m5-trigger*` 已删除；无残留 shadow/richer-cli 引擎进程 | **核实** |

未独立复现项（报告有断言但 182 未保留产物）：重放器对 DTX/BUTTER/SPACE MONKEY 真实信号的命中校验、以及「JS 重放评估锚后移 1.2s 仍余 13 帧命中」——临时脚本已清理、这些子结论无留存文件可核；重放器本身也未进 git（见残余 N5）。不影响主结论（canary replay 0 命中与 shadow 6 命中均有 JSON 证据）。

## 6. B-LIVE-1 结论审查与 canary 建议

- **「canary 零触发不能单独证明 Rust 缺陷」：支持**。canary 窗口 183 个新币的同源 JS 离线重放（与线上同一 v185 22 条腿、同 dust 门、无 preFilter 最宽松）0 命中，且引擎 `factorsUpdated:7040` / `debounceFired:1014` 与重放评估点 1107 量级一致——该 30min 切片本身没有满足条件的帧；但该结论同时**不证明 Rust 实时路径等价**（活跃影子已证差异）。
- **「B-LIVE-1 OPEN（BrainToken 漏触发/时间滞后待定位）」：成立且报告未低估**。独立核实到：
  1. `5dec39ed` Rust 仅 1 信号，而 JS 离线重放有 6 个命中帧（BrainToken 07:36:52/57/58 + 绵绵小羊 07:40:20），且同窗口 JS 生产 live 在 BrainToken 有 4 条信号。漏的不只 BrainToken（绵绵小羊两帧 Rust 全无信号）；07:36:52+ 的 BrainToken 命中因子 act 2.25–2.51 / gap 81.25–87.5，绵绵小羊 act 3.47 / gap 81.25 / tps 2.42、tradedBlk=11/span=11，均非单帧擦线，不能仅用「窄窗阈值」带过。
  2. `e707a813` 与 JS live 3 对信号实测滞后 1.485–4.711s，且第三次门拒码因因子快照时点差异而不同；滞后是实测事实但成因（WSS 到达→FA 两阶段→debounce→BuyEval、resolver/wallet 段回推、quote 缓存 stale）未闭合。
  3. 根因未定位、报告列为 OPEN 是诚实且正确的；报告把 quote `staleMaxMs` 到期巧合列为「次要假设、未复现」也未过度声称。
- **对再次真实 live canary（M5-02）的建议**：
  1. **不建议现在直接再跑真实 live canary 作为 M5 验收**。B-LIVE-2 已修好，但 B-LIVE-1 未闭合时真实 canary 仍有较大概率零触发（或漏掉真实应触发帧），停生产 live ~30min 的维护窗成本高且结果不可判读；零触发仍无法区分「策略静默」与「Rust 漏触发」。
  2. **优先用零停盘成本的虚拟影子定位 B-LIVE-1**：在生产 JS live 活跃时段（如再次出现连续 P26/P29 信号）并行启动虚拟 Rust 影子 + 插桩（分段埋点：WSS 到达 → FA price 段 → resolver wallet 段 → debounce fire → BuyEval；打印每次 fire 的完整关键因子表、`exclude`/premise/quote 汇率命中与 stale、blockGap/act/cvs 等），并与同 token JS live signal metadata 逐帧对拍，解释 1.5–4.7s 滞后与 5dec 多帧漏触发的差异来源（尤其 BrainToken 07:36:52+ 与绵绵小羊）。
  3. 修复/收敛 B-LIVE-1 后，建议先用「同活跃窗口虚拟影子与 JS live 同 token 信号数量/腿/时序对齐」作前置闸门，再排真实 live canary；真实 canary 验收项应包含：≥1 笔真实买+卖闭环、回执/余额差、**stats 非空且 FIFO 数值与 JS 口径一致**（补 B-LIVE-2 的非零成交证据）、SIGTERM 优雅停、停止后无 ERROR。
  4. 若业务坚持先做一次执行路径 canary，应明确标注为「机会性执行链验证」，不替代 B-LIVE-1 根因定位，也不作为 Gate 5 依据。

## 7. 结论与残余

- **B-LIVE-2 修复：PASS（范围限定）**——生产 `StatsProvider` 注入与 `ProdStatsProvider` 语义（分页/排序/空与错误处理/FIFO/9 键 JSON/时钟/写回路径）逐键等价 JS；离线 974 tests 全绿且 6 组 tamper 均可被捕获；182 虚拟影子与 canary 对照证据核实。合并 `f414fd0f0` 就 B-LIVE-2 范围可接受。
- **B-LIVE-1：OPEN（不因本次 QA 改变）**；**Gate 5 不标**；真实 live M5-02 待 B-LIVE-1 定位/收敛后再排。
- 残余项：
  - **N1（观察）**：stats 计算在主循环 timer 内同步阻塞 PostgREST（多页时多次 HTTP；JS 异步）。当前 live 78 trades 影响小；大实验可能引入周期性主循环停顿，后续若 trades 超千行建议评估异步化或单页上限策略。
  - **N2（证据缺口）**：182 影子为 0 成交 stats；非零成交 FIFO provider 输出未在 182 真实实验行上与 JS 逐键比对（报告已列）。建议合并后在 182 对任一有成交旧实验（如生产 live `a000d92c` 78 trades，只读）做一次 Rust provider vs JS 输出对拍再让 stats 进运维口径。
  - **N3（文档化差异）**：trades 分页排序 `created_at ASC, id ASC` vs 现网 JS 仅 `created_at ASC`——仅在分页边界同 `created_at` 行序可能不同；FIFO 内又按三级比较器重排，风险低。
  - **N4（异常响应边缘）**：200 但 body 为非数组对象时 Rust 包成 1 行、supabase-js 忽略该对象；PostgREST select 正常恒返回数组，风险极低，可按需收紧为「非 Array 视同错误/空」。
  - **N5（报告精度/可复现性）**：①「stop-exit timer / 第一个 stop timer」措辞不准（JS/Rust 均无 stop 时 stats 调用，是 30min interval 与 `--max-runtime-ms` 同刻）；② shadow 重放命中帧 `actTotalBnb` 报告写 ≈2.12–2.49，证据 JSON 为 2.2531–2.5107（结论不变）；③ JS 重放脚本与 DTX/BUTTER/SPACE MONKEY 方法校验、「锚后移 1.2s 仍 13 帧」无留存产物、未进 git，建议下轮保留脚本与校验 JSON 便于复现。
  - **N6（测试覆盖小缺口）**：未直接断言 `update_stats` PATCH payload（由既有 lifecycle 测试覆盖）、未测恰好 1000 行后的空页终止与空/非法 body/对象响应急沿；不影响 B-LIVE-2 结论。
  - **N0（环境）**：`tools_cli7::strategy_cli_js_oracle_parity` 依赖 main 未跟踪 fixture `config/strategy-packs/trading-standard-v1.json`（qa 用临时副本跑全绿后已删除，未提交）；属既有环境问题，非本次改动。

## 8. QA 操作记录（只读/隔离）

- 隔离工作树：`git worktree add -b qa/m5-live-b2 /private/tmp/rm-m5-stats-qa f414fd0f0`。
- 测试 target 置于 `/private/tmp/rm-m5-stats-qa-target`（用完删除）；临时 fixture/脚本/日志用完删除；工作树与分支保留。
- 182 仅 ssh 只读（`ls`/`grep`/`cat`/`node` select 查询/`ps`/`git rev-parse`），未写文件、未起进程、未改实验行、未动生产 live；未删除任何实验行；未 push。
