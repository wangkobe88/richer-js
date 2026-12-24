# QA 复验：M5 生产 adapter / engine CLI（`855933b96`；修复 `24bc63ecd`）

- 日期：2026-12-25
- 基线：上一轮报告 `qa-m5-prod-adapters-verification.md`（对象 `87a1319d0`，结论 FAIL：B1/B2 阻断 + N1-N5 非阻塞）
- 复验对象：main `855933b96`（merge `24bc63ecd`：B1/B2 + N1/N2/N3/N5 修复；N4 未实现说明在提交）
- 隔离快照：`/private/tmp/qa-m5-prod-r2`（`git worktree add --detach 855933b96`；未改 main 代码/fixtures/spec）
- 构建：`CARGO_TARGET_DIR=/private/tmp/qa-m5-prod-r2-target CARGO_BUILD_JOBS=2`，全部 `--offline`

## 结论

**PASS**（B1/B2 阻断项与 N1/N2/N3/N5 已独立复验通过；回归全绿；无新阻断，无新外部 crate/宿主路径/静态违规）。N4（SIGINT/SIGTERM 优雅退出）未实现且在提交说明+代码注释（`engine.rs:773`）+上轮报告留档，**可接受为非阻断残留**。真实 WSS / secp256k1 签名 / 真实集成测试仍为显式 fail-loud 缺口（未伪造）。

## 1. 阻断项复验（独立 E2E：真实 `richer` 二进制 + `127.0.0.1` 假 PostgREST，隔离 cwd/显式 `--env-file`）

| 项 | 验证 | 结果 |
|---|---|---|
| **B1** `--dry-run` 失败零状态写 | 逐路径实测：① 非法 pack/未知因子 → exit1，`writes=[]`，锁空；② 缺实验 → exit1，`writes=[]`，锁空；③ 非 initializing 无 force（stopped）→ exit1，`writes=[]`，锁空；④ ports build 失败（base 配置 `cheatCheck.gate.activityExemptLevels=["bogus_level"]`）→ exit1，`writes=[]`，锁空；⑤ live `--approve-live --dry-run` 初始化失败 → exit1，`writes=[]`，锁空；⑥ **锁竞争**（活进程 cmdline 含 id）→ exit1、**0 请求**、锁保留、零写 | **通过** |
| **B1** `--force --dry-run` | stopped 实验 `--force --dry-run` → exit0 + dryRun JSON，`writes=[]`（不预写 `initializing`），锁释放 | **通过** |
| **B1** 代码路径 | `startup_fail_mode(..., dry_run)` 覆盖 lock Err / load NotFound / load Db / backtest / 非法 mode / 非 initializing / ports build / initialize；`--force` 的 initializing 重置被 `!args.dry_run` 守卫；`engine.start()` 失败在 dry-run 之后不可达 | **通过** |
| **B2** dotenv 不覆盖进程 env | 真实 CLI：进程 `RICHER_ENGINE_TEST_MODE=1` + `--env-file` 写 `RICHER_ENGINE_TEST_MODE=0` + live `--approve-live` → **exit3 `LIVE_TEST_MODE_REFUSED`**、零状态写、仅 1 次 GET experiment；进程 `SUPABASE_URL/KEY`(loopback) 优先于 env-file 错误值（dry-run 成功且 0 write） | **通过** |
| **B2** dotenv 补缺仍生效 | 进程不含 `SUPABASE_URL/SUPABASE_SERVICE_KEY`，由 `--env-file` 提供 loopback 地址/键 → dry-run 成功（5 请求，0 write）；Rust 探针确认 `ONLY_FILE` 值被补入 | **通过** |
| **B2** ANKR/其它键 | 探针 `from_pairs` 进程值 `RICHER_ENGINE_TEST_MODE/SUPABASE_URL/SUPABASE_SERVICE_KEY/ANKR_HTTP_RPC_URL` 全部保留，文件缺失键补齐（含空值进程键保留空） | **通过** |

## 2. 非阻塞项复验

| 项 | 验证（独立探针 + 代码/单测交叉） | 结果 |
|---|---|---|
| **N1** dry-run 零 I/O | 自写 CLI 探针直接调 `ProductionPortsFactory::build`（row 带 `strategyId`、transport 为「任何请求即 panic」、`PATH` 指向会留 marker 的假 `curl`）：build 成功、零请求、marker 不存在（不 spawn curl / 不 GET strategy_library）。E2E dry-run 中 `strategy_library` 仅 1 次（来自 engine initialize，修复前为 2 次），`gmgn_wallet_profiles` 仅 fresh-wallet 查询（无 arb-bot 查询） | **通过** |
| **N2** GateServices DB seam | 新增 `AnalysisDbAdapter`（`DbClient` + `CheatDb`）；独立 wire 探针：arb bot page=`gmgn_wallet_profiles?select=address%2Ctags&order=address.asc&limit=1000` + `address=gt.…`；participant profiles 列=`address,tags,created_at_sec,token_num,realized_profit,winrate`、51 址分 2 批（50+1）；ticks tail=`order=block_number.desc%2Clog_index.desc&limit=3000` + `block_time=lte.<ISO>`、head asc；`wss_events?select=payload&token_address=eq.X&kind=eq.token_create&limit=1`；`POST buy_point_analyses` / `cheat_detection`（`Prefer: return=minimal`）。`build_production_gate_services_with_db`：flags 全 false 构造 **零 DB 请求**；flags 全开时 `load_arb_bot_wallets()` 从假响应返回 `["0xabcc"]`（`arb_bot_wallets` 不再强制空集），`load_create_meta()` 读得 creator/txHash；无 db 构造仍可成功 | **通过** |
| **N3** auth_token 过滤 | `ExecutorStore::list_executors` 响应含 `auth_token` 时已丢弃，仅保留安全列；`select=` wire 仍为安全列；get/insert/update 过滤保持 | **通过** |
| **N5** ① 预写 running 无 `updated_at` | 自写 CLI 探针跑 `EngineApp`（virtual 主路径）：updates=[`{status:running, started_at, stopped_at:null}`（**无 updated_at**），start 的 running（含 updated_at），stop 的 stopped（含 updated_at/stopped_at）] | **通过** |
| **N5** ② run-engine initialBalance | 自写探针：同行 `config.virtual.initialBalance=200`，主路径 `EngineApp` 捕获 initial=**200**；`virtual_only`（run-engine）捕获 initial=**100**（且仅 2 次状态写、无 pre-write）；`EngineHandle` 直接 None/0→100、Some(200)→200 | **通过** |
| **N5** ③ `--max-runtime-ms=` | 真实 CLI：`--max-runtime-ms=` 与 `--max-runtime-ms ""` 均 exit **2**；未知参数/缺 `-e` exit 2 | **通过** |
| **N5** ④ `engine_kind_for_row` | 真实 CLI：row `platform=flap` + config 无 platform → `engineKind=fourmeme`（row.platform 被忽略）；config `platform=flap` → `flap` | **通过** |
| **N5** ⑤ `TradeRepo` 注释 | `traits.rs` 已改 desc 说明（实现与 JS 一致） | **通过** |
| **N4** SIGINT | 未实现；提交说明 + `RealRunLoop` 注释 + 上轮报告留档；按非阻断残留接受 | **接受** |

## 3. 独立探针回归（自写，已全部通过）

- `richer-engine/tests/qa_r2_probe.rs`（5/5）：curl 安全（0600/create_new/不沿用预置/symlink/写失败/spawn 失败清理）、真实 curl loopback PostgREST（GET 编码与 headers/HEAD+Content-Range/PATCH body+Prefer）与 JSON-RPC 错误形状、`SelectSpec` 多 order wire、仓库回归（Trade 分页/restore 200 批/FreshWallet/TPA preload/Manual CAS+锁列白名单/Executor 列表过滤）、`AnalysisDbAdapter` 全查询+写入 wire、Gate DB 装配（disabled 零 DB / enabled 加载 arbBot+create meta）、dotenv 优先级、RPC error shape、unavailable signer/external fail-loud。
- `richer-cli/tests/qa_r2_cli_probe.rs`（2/2）：`ProductionPortsFactory` dry-run 含 `strategyId` 零请求且不 spawn curl（假 curl marker）；`EngineApp` 主路径/run-engine 的 pre-write/initialBalance 语义。
- Python E2E（14 场景，真实二进制，loopback 假 PostgREST）：见 §1/§2；所有运行 cwd=独立临时目录、显式 `--env-file`、`SUPABASE_URL=http://127.0.0.1:<port>`；本轮无任何真实外部网络/DB 访问。

## 4. 回归测试

| 项 | 结果 |
|---|---|
| `cargo test -p richer-engine --offline` | **442 passed / 0 failed**（含 `m5_prod_adapters` 26/26） |
| `cargo test -p richer-cli --offline` | **167 passed / 0 failed**（含 `m5_engine_cli` 19/19、`m2_t8_cli` 16/16；`tools_cli7` 所需 pack 快照从 main 只读临时复制到快照后全绿，已清理） |
| `RUSTFLAGS="-D warnings" cargo test -p richer-engine -p richer-cli --offline --no-run` | **exit 0，0 warning**（全部 test 目标含自写探针） |
| 静态纪律 | `prod/**` + `engine.rs` 无 `unwrap()/expect(/panic!/unsafe/unreachable!`；无新外部 crate（`24bc63ecd` 未改 `Cargo.lock`）；新测试/源码无宿主路径；fixtures 未改 |

## 5. 残留（非阻断，如实留档）

1. **N1 修复的取舍**：`ProductionPortsFactory` 不再读策略包，`GateModuleFlags::default()`（全 false）构建 gate services。当前非 dry-run 在 build 即被 `WSS_TRANSPORT_UNAVAILABLE` fail-loud 拦截，故不可达；WSS 接入时必须改用 initialize 解析后的包 modules 生成 flags，否则生产门层会静默禁用（与「仅 unified v2、不得静默跳过」相冲突）。建议 WSS 切片一并补。
2. `check_curl_available()` 已不在 CLI 启动路径调用（dry-run 若缺 curl 会在 DB 请求处 `curl spawn failed`，非 dry-run 先报 WSS 不可用）；如需启动前预检可在非 dry-run WSS 接入后补回。
3. `with_dotenv_file` 对**同一文件内重复键**取首个（Node dotenv 后赋值取最后一个）；进程 env 优先语义正确，属极小 parity 细节。
4. `AnalysisDbAdapter` 已覆盖 Bp/Cheat 的 DB seam；TPA 仍为 `TpaDeps` 默认（engine 侧 `evaluate_memory` + 零 DB provider），与 N2 范围一致，未改动。
5. 原未完成缺口不变：真实 ANKR WSS/外盘 watcher（`WSS_TRANSPORT_UNAVAILABLE`）、secp256k1 签名（`SECP256K1_SIGNER_UNAVAILABLE`）、真实端到端集成、SIGINT/SIGTERM（N4）。

## 6. 清理
隔离快照 `/private/tmp/qa-m5-prod-r2`、临时 target `/private/tmp/qa-m5-prod-r2-target` 与 `/private/tmp/qa-m5-prod-r2-warn`、自写探针文件/E2E 脚本/日志已清理；仅新增本报告文件，未改 main 其他文件、未 commit/push。
