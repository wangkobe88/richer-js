# QA：M5 N4 SIGINT/SIGTERM 优雅退出独立验证（`a2aa0152a` / `b36cf27ed`）

- 日期：2026-12-25
- 角色：rm-qa（独立验证，非实现者自证）
- 对象：main `a2aa0152ae09ac257cd6b2ed44dad7acfe0681df`（merge；feature commit `b36cf27ed`「feat(richer-cli): M5 N4 SIGINT/SIGTERM graceful shutdown for engine CLI」）
- 工作树：`/private/tmp/qa-m5-sigint`（`git worktree add --detach`，未改 main、未 push、未碰 Desktop 仓库）
- 环境：macOS Darwin 24.1.0；`rustc 1.100.1` / `cargo 1.100.1`；全程 `--offline`；零真实外网/DB/key/发单；所有网络仅 loopback fake PostgREST / 关闭的 loopback WSS `ws://127.0.0.1:1/`
- 范围：**SIGINT/SIGTERM 优雅退出实现 + 本地测试**。**不构成 M5 Gate 5**，未做真实 live / ANKR / DB / 链上 canary / 182 影子。

## 0. 结论

**PASS（范围限定：本切片 SIGINT/SIGTERM 实现与本地测试；不构成 M5 Gate 5）**

- FFI/信号处理实现 async-signal-safe：handler 仅 lock-free 原子 + 第二信号 `libc::_exit(128+sig)`，无分配/锁/日志/格式化/unwind；`unsafe` 仅限 `richer-cli/src/signal.rs` 且有 SAFETY 注释；`richer-engine/src` 零 `unsafe`（`m5_static_guard` 绿）。
- 引擎/CLI 行为与文件声明一致：单信号优雅停 exit 0、日志两行、结果 JSON `stoppedBySignal`、status `running→stopped` PATCH、实例锁释放、停止顺序 `eventWriter → senderResolver → collectors`（复用 `AbstractEngine::stop`）；启动中信号 exit 0 / 不写状态 / 释放锁；第二信号强退 130/143；dry-run/status/backtest 不安装 handler（默认信号处置）；`--max-runtime-ms` 既有契约不变。
- 无阻断项（B=0）。发现 6 项非阻断 N（含 1 项 API 边界、1 项延迟表述过强、1 项 committed 测试盲区、1 项文档/台账同步滞后、1 项 clean worktree 预存测试环境失败/计数差异、1 项未跨平台/未注入验证残余）。
- 交付声称「908 passed/0 failed/0 ignored」未复现：clean worktree 实测 **916 passed / 1 failed / 0 ignored**；失败为**提交前已存在**的 `tools_cli7::strategy_cli_js_oracle_parity`（缺未跟踪的 `config/strategy-packs/trading-standard-v1.json`），与该提交无关；临时补该未跟踪文件后 **917 passed / 0 failed / 0 ignored**。

## 1. 变更面与依赖

`git diff 74abebee9 a2aa0152a --stat`：8 文件 +1077/-18

| 文件 | 内容 |
|---|---|
| `rust/crates/richer-cli/src/signal.rs`（新） | Unix `libc::sigaction` 注册/恢复、`StopSignal`、`current_stop_signal`、`SignalGuard`、非 Unix 明确 Err、5 单测 |
| `rust/crates/richer-cli/src/engine.rs` | `EngineRunLoop::stop_signal/stop_requested` 默认接口；`RealRunLoop` 注入 `stop_flag/stop_signal`、每轮顶部与 pump 后检查；`EngineApp` 启动中信号分支、日志、结果 JSON `stoppedBySignal`、exit 0；`run_cli_subcommand_with` 非 dry-run/status 安装 guard |
| `rust/crates/richer-cli/src/lib.rs` | `pub mod signal;` |
| `rust/crates/richer-cli/Cargo.toml` | `[target.'cfg(unix)'.dependencies] libc = "0.2"` |
| `rust/Cargo.lock` | 仅在 `richer-cli` 依赖列表加 `libc` 一条 |
| `rust/crates/richer-cli/tests/m5_engine_cli.rs` | 新增 4 例（总数 22→26） |
| `rust/crates/richer-cli/tests/m5_signal_graceful.rs`（新） | 4 例（1 例为子进程 helper，父进程 no-op 计 pass；有效信号场景 3 例） |
| `docs/rust-migration/specs/richer-engine/abstract-engine-mechanisms.md` | 新增 §2.4.1 信号优雅退出规格 + 修订记录 r6 |

**Cargo 依赖审计**：
- `git show 74abebee9:rust/Cargo.lock` 已含 `libc 0.2.192`（`getrandom` / `rand` 传递依赖，`grep -c '"libc"'`=4），本提交 lock diff 仅 `richer-cli` 依赖列表新增 `"libc"` 一行；无新增包/版本。
- `cargo tree --offline -p richer-cli -i libc` → `libc v0.2.192 └── richer-cli v0.1.0`。
- `libc 0.2.192` `rust-version = "1.65"`；workspace edition 2021，无更高 MSRV 声明；`--offline` 构建成功。
- 仅影响 `richer-cli`（`cfg(unix)`），未改动其他 crate 依赖/MSRV。

## 2. FFI / 信号安全审计（`rust/crates/richer-cli/src/signal.rs`）

### 2.1 代码审阅

| 审计点 | 结论 | 证据 |
|---|---|---|
| 原子类型/Ordering | 合理 | `RECEIVED_SIGNAL: AtomicI32` / `STOP_REQUESTED: AtomicBool` / `SIGNAL_COUNT: AtomicUsize`（L67/69/72），全部 `SeqCst`；handler 先存信号再置 `STOP_REQUESTED`，`current_stop_signal()` 先读 `STOP_REQUESTED` 再读 `RECEIVED_SIGNAL`，SeqCst 顺序保证可见性 |
| handler async-signal-safe | 是 | `extern "C" fn handle_signal`（L106）仅 `SIGNAL_COUNT.fetch_add` + `next_signal_action`（纯 const fn 分支）+ `store` / `libc::_exit(128+sig)`；无堆分配、无锁、无日志、无格式化、无 panic/unwind、无 Rust 用户代码 |
| 第一/第二信号竞态 | 正确 | `fetch_add(SeqCst)` 返回值唯一：仅一个线程看到 `0` → `RecordFirst`；其余 `≥1` → `ForceExit`；并发/交替信号下恰一个记录、其余立即 `_exit`（probe 验证见 2.2） |
| 第二信号语义 | `130/143` | `libc::_exit(128 + sig)` 使用**第二个**信号号；probe 验证 INT→TERM=143、TERM→INT=130、连发 5×INT=130 |
| `_exit` 安全性 | 是 | `libc::_exit` POSIX async-signal-safe，立即终止不跑 atexit/析构；probe 确认跳过 Drop/清理文件写入 |
| `install` 错误处理/回滚 | 合理 | `sigemptyset` 失败返回 Err（未装 handler）；SIGINT 失败返回 Err（无部分安装）；SIGTERM 失败回滚 SIGINT 到 `prev_int` 并清零三原子；错误文案/`format!` 全部在 `unsafe` 块外 |
| `SignalGuard::drop` | 恢复原 handler + 清状态 | L185 恢复 `prev_int/prev_term`，再清三原子；probe 验证 drop 后 SIGINT 回到默认处置（被信号 2 杀死）；LIFO 嵌套 install/drop 可恢复默认 |
| 重复 install / 非 LIFO drop | **边界缺陷（N1）** | 第二次 `install()` 保存 `prev` 为我们的 handler；**非 LIFO** 先 drop 外层再 drop 内层会把我们的 handler 重新装回，两个 guard 都 drop 后 handler 仍生效（probe 复现）。CLI 仅单次安装，无实际影响；文档已声明「callers normally install once」 |
| SA_RESTART / 阻塞语义 | 已设 `SA_RESTART` | 信号不会以 EINTR 打断阻塞系统调用；轮询循环不依赖 EINTR，但阻塞 I/O（start/pump）可延长停止时延（N2）。`sa_mask` 空、未设 `SA_NODEFER`（同信号在 handler 期间自动阻塞） |
| `unsafe` 范围 | 仅 signal.rs | `grep -rn unsafe rust/crates/richer-cli/src`：仅 `signal.rs` 10 处（`_exit` L120；`zeroed`/`sigemptyset`/`sigaction` L142/147/155/156/160/167/174/189），均带 SAFETY；`richer-engine/src` 无生产 `unsafe`（仅注释提及），`m5_static_guard` pass |
| 非 Unix | 显式拒绝 + 告警继续 | L215-229 `#[cfg(not(unix))]` `install()` 返回明确中文 Err；CLI 捕获后打印 `⚠️ 信号处理注册失败…` 并继续；`libc` 仅在 `cfg(unix)` 依赖；**本机无 cross target，未实际交叉编译（N6）** |
| 安装前信号 | 默认处置 | guard 安装位于 `run_cli_subcommand_with` 解析/base config/PostgrestStore 配置之后；此前 SIGINT/SIGTERM 走系统默认（probe 验证 SIGINT 直接以信号 2 杀死） |

### 2.2 独立 Rust probe（临时 `zz_qa_sigint_probe.rs`，测后删除）

命令：`cargo test -p richer-cli --test zz_qa_sigint_probe --offline -- --test-threads=1`（子进程 helper 模式，零外部网络/DB）

结果：**9 passed / 1 failed**（唯一失败即 N1）：

| probe | 结果 | 观察 |
|---|---|---|
| `probe_single_sigint_records_flag_stays_alive_then_sigterm_force_143` | PASS | 首 SIGINT 只记 flag（`observed:SIGINT`，进程存活）；第二 SIGTERM 2s 内退出 **143** |
| `probe_single_sigterm_records_then_sigint_force_130` | PASS | 首 SIGTERM 记录；第二 SIGINT 退出 **130** |
| `probe_concurrent_signal_burst_exits_130` | PASS | 连续 5×SIGINT，2s 内退出 **130**，无挂起 |
| `probe_second_signal_during_graceful_stop_skips_cleanup` | PASS | 模拟 stop 中挂起（30s）；第二 SIGTERM 立即退出 **143**，`cleanup_done` 未写（`_exit` 跳过清理） |
| `probe_drop_restores_default_sigint_disposition` | PASS | drop 后 `current_stop_signal()==None`；SIGINT 以信号 2 杀死（默认处置恢复） |
| `probe_lifo_nested_install_drop_restores_default` | PASS | LIFO 嵌套 install/drop 后恢复默认处置 |
| `probe_non_lifo_nested_install_drop_leaves_handler_installed` | **FAIL（N1）** | 非 LIFO drop 后 SIGINT 未杀进程，handler 仍被安装（预期默认处置） |
| `probe_signal_before_install_kills_by_default` | PASS | 安装前 SIGINT 默认杀（信号 2） |
| `probe_handler_async_signal_safe_under_allocation_and_locks` | PASS | 8/8 轮：两线程高频分配+HashMap 构建期间送 SIGINT，均正常观测并退出 0，无崩溃/死锁/丢失 |
| `qa_child_entry` | PASS | helper 空跑（父进程无环境变量直接返回） |

## 3. 引擎 / CLI 行为验证

### 3.1 代码审阅

- `RealRunLoop::run`（`engine.rs` L912 起）：每轮顶部 `if self.stop_requested() break;`、`pump_host()` 后再查一次；`poll_interval_ms=50`（生产）；`--max-runtime-ms` 原有判定逻辑保留；`stop_signal()/stop_requested()` 有默认实现（`None/false`），不破坏旧测试 loop；注入 `stop_flag` 仅在 `Some(true)` 时优先，否则回落进程真实信号；`stop_signal` 缺省 SIGINT（仅注入无标签时）。
- `EngineApp::run`：
  - 启动中信号检查（L719）位于 lock→load→mode/approval→`ports_factory.build`→`initialize` 之后、`running` 预写与 `start()` 之前；分支：打两行日志 → `engine.stop()`（`is_stopped=true` 天然 no-op；L1526 守卫）→ 释放锁 → 输出结果 JSON → exit 0；不写 running/stopped PATCH。
  - 正常运行/信号退出（L756 起）：`run()` 返回后读 `stop_signal`；有信号打「收到 {SIGINT|SIGTERM}，开始优雅停止…」→ `engine.stop()` → 打「优雅停止完成」→ 释放锁 → 结果 JSON（信号路径附加 `stoppedBySignal`，其余键不变；无信号路径无该字段）→ exit 0。
  - 停止顺序/清理全部复用 `AbstractEngine::stop`（`lifecycle.rs` L1525）：`is_stopped` 幂等守卫；清 intervals/debounce；`event_writer.stop`（L1540）→ `sender_resolver.stop`（L1546）→ `collectors.stop`（L1551）→ external watcher；置 `is_stopped/status=Stopped`；`create_portfolio_snapshot`（L1583）；`update_experiment_status("stopped")`（L1584）。与 JS 红线顺序同源。
  - `--dry-run`/`--status`：`_signal_guard = None`（L1301），不安装 handler；`--dry-run` 在信号检查前的分支返回。
  - 安装点仅 `run_cli_subcommand_with` 一处；lib 分派 `engine` / `run-engine`（virtual_only=true）/ `start-experiment` 走此函数；`backtest` 走独立 `backtest::run_backtest_cli`，无 `signal::install`（grep 证据）。
  - 退出码：单信号 0（JS `run-engine.js`/`main.js` 同）；第二信号 130/143 为 Rust 扩展（JS 仅重入 handler 不强退）→ 候选 `DIV-M5-SIGNAL-001` 合理；启动中信号行为与 run-engine/main.js 差异 → 候选 `DIV-M5-SIGNAL-002` 合理，均为明确扩展且不破坏既有契约。

### 3.2 独立真实二进制 probe（Python loopback fake PostgREST，测后删除）

命令：`python3 qa_bin_probe.py`（每次运行 bind `127.0.0.1:0`，ANKR_WS_URL=`ws://127.0.0.1:1/ws`，空 `--env-file`，隔离 `TMPDIR`）

结果：**ALL PASS（9/9 场景）**

| 场景 | 结果 | 关键观察 |
|---|---|---|
| `engine` + SIGINT | PASS | rc=0；日志含「收到 SIGINT，开始优雅停止…」/「优雅停止完成」；JSON `finalStatus=stopped`+`stoppedBySignal=SIGINT`；PATCH 序列 `running, running, stopped`；锁已删；无残留进程 |
| `engine` + SIGTERM | PASS | rc=0；日志/JSON `SIGTERM`；PATCH `running, running, stopped`；锁已删 |
| 启动中信号（GET experiments 延迟 0.8s，请求到达后 50ms 发 SIGTERM） | PASS | rc=0；两行停止日志+`stoppedBySignal=SIGTERM`；**PATCH=[]**（不写状态）；锁已删；日志无「引擎启动」（未 start） |
| `engine --dry-run` + SIGINT（GET 延迟 1.5s） | PASS（符合「不安装」） | 进程被默认信号杀死 **rc=-2**；无优雅日志；锁文件残留（默认硬杀，stale 由后续启动清理） |
| `engine --status` + SIGTERM（GET 延迟 1.5s） | PASS（符合「不安装」） | 被默认信号杀死 **rc=-15**；无优雅日志；未取锁 |
| `engine --max-runtime-ms 250` 无信号 | PASS | rc=0；无「开始优雅停止」日志、JSON 无 `stoppedBySignal`；`finalStatus=stopped`；PATCH `running, running, stopped`；锁已删 |
| `run-engine` + SIGINT | PASS | rc=0；PATCH **`running, stopped`**（无 running 预写，对齐 JS run-engine）；`stoppedBySignal=SIGINT`；锁已删 |
| `start-experiment` + SIGTERM | PASS | rc=0；PATCH `running, running, stopped`（对齐 main.js）；`stoppedBySignal=SIGTERM`；锁已删 |
| `backtest` + SIGINT（GET 延迟 1.5s，backtest 行） | PASS（符合「不安装」） | 被默认信号杀死 **rc=-2**；无优雅日志（cwd 提供临时 `config/default.json`） |

**停止时延分解（独立时序 probe，真实二进制 + loopback fake）**：
- 稳态（「引擎启动」后等 0.5s 再发 SIGINT）：signal→打「收到 SIGINT」**9.0ms**；signal→「优雅停止完成」/进程退出 **53.8ms**（与本机 50ms 轮询周期相符；最终快照 POST 已包含）。
- 启动刚完成瞬间（刚见「引擎启动」立刻发信号，4 次）：signal→开始停止日志 **496.8 / 534.7 / 541.6 / 533.0ms**，退出 545.7–585.6ms。原因：`engine.start()` 内 collector `start()` 同步调用 `fetch_bnb_usd()` 发 RPC（`collector.rs:3398` 同步 HTTP），信号需等其返回后 `RealRunLoop` 才进入首轮顶部检查。**因此文档「最坏延迟 50ms」仅对稳态轮询成立，不是全窗上界（N2）；`pump_host` 内阻塞 I/O 同理**。
- 启动中信号场景 1.6s 总耗时 = 0.8s 人为延迟等待 + 初始化/停止。

## 4. 测试执行与静态检查

### 4.1 测试计数

命令：
```
source "$HOME/.cargo/env" && cargo test --manifest-path rust/Cargo.toml \
  -p richer-cli -p richer-engine -p richer-collector --offline --no-fail-fast
```

| 运行 | 结果 |
|---|---|
| clean worktree（无未跟踪 fixture） | **916 passed / 1 failed / 0 ignored**（richer-cli 271+1F、richer-engine 481、richer-collector 164） |
| 唯一失败 | `richer-cli tests/tools_cli7.rs::strategy_cli_js_oracle_parity`：`FATAL 策略包快照读取失败: …/config/strategy-packs/trading-standard-v1.json (No such file)`。该文件在 main 仓库为**未跟踪**（`?? config/strategy-packs/`，`git ls-files` 空）；测试文件本提交未改；**与本次改动无关**。临时复制该文件到 worktree 后测试通过（2/2），随后删除 |
| 临时补 fixture 后全量 | **917 passed / 0 failed / 0 ignored**（tamper 全部恢复后重跑） |
| 关键套件 | `richer-cli` 库单测 11 passed（含 `signal::tests` 5/5）；`m5_engine_cli` **26 passed**；`m5_signal_graceful` **4 passed**；`m5_static_guard` 1 passed |
| 与交付声称差异 | 声称 908/0/0 未复现；实测 clean 916/1/0、补 fixture 917/0/0。无本提交相关失败（N5） |

可重复性：tamper 恢复后重跑 `signal::tests` 5/5、`m5_engine_cli` 26/26、`m5_signal_graceful` 4/4 全绿；子进程均 reap，无残留进程。

### 4.2 编译警告 / 静态扫描

- `RUSTFLAGS="-D warnings" cargo check -p richer-cli -p richer-engine -p richer-collector --tests --offline` → **EXIT=0，0 warning**（Finished dev profile）。
- 新增生产代码 diff 扫描（`^+` 行）：无 `.unwrap()` / `.expect(` / `panic!` / `unreachable!` / `SystemTime` / `Date.now` / `.round()`；唯一 `unsafe` 在 `signal.rs`；测试内 `expect` 属测试代码。
- `richer-cli/src` 全量扫描：除 `signal.rs` 外无 `unsafe`；`gmgn_client.rs` 的 `SystemTime` 为既有代码（不在 diff）。
- `richer-engine/src` 无生产 `unsafe`；`m5_static_guard` pass。

## 5. Tamper 反证（7 项，全部恢复后绿）

| # | 篡改 | 目标测试 | 结果 |
|---|---|---|---|
| T1 | 反转 `AbstractEngine::stop` 顺序（senderResolver 先于 eventWriter） | `m5_engine_cli::real_run_loop_injected_stop_flag_gracefully_stops_in_red_line_order` | **FAIL 捕获**：`red-line order violated: ["collector_start:fourmeme", "sender_resolver_stop", "event_writer_stop", "collector_stop:fourmeme"]` |
| T2 | handler 改为 no-op（不记 flag 不退出） | `signal::tests::first_signal_records…` + `m5_signal_graceful::real_binary_engine_graceful_stop_on_sigint` | **FAIL 捕获**：单测立刻失败；真实二进制 15s 未退出失败 |
| T3 | 第二信号不 `_exit`（空分支） | `m5_signal_graceful::second_signal_forces_immediate_exit_with_128_plus_signal` | **FAIL 捕获**：`second SIGINT did not force exit within 5s` |
| T4 | `RealRunLoop::stop_signal` 忽略注入 `stop_flag` | `m5_engine_cli::real_run_loop_*` | **FAIL 捕获**：3 failed（pre_start / injected / without_collectors） |
| T5 | 删除 `SignalGuard::drop` 的 `sigaction` 恢复（保留原子清零） | committed `signal::tests::install_then_drop_restores_and_resets_state` vs 独立 probe `probe_drop_restores_default_sigint_disposition` | **committed 测试误绿**（只查原子状态）；**独立 probe FAIL 捕获**（drop 后 SIGINT 未杀进程）→ N3 |
| T6 | 删除 `AbstractEngine::stop` 的 `update_experiment_status("stopped")` | `m5_engine_cli::real_run_loop_injected…` | **FAIL 捕获**：updates len 2≠3（无 stopped PATCH） |
| T7 | 删除信号/主路径 `release_experiment_lock` | `m5_engine_cli::real_run_loop_injected…` | **FAIL 捕获**：`assertion failed: h.lock_fs.keys().is_empty()` |

恢复：每次 `git checkout -- <file>`；最终 `git status` 仅剩本报告与临时 probe（probe 测后删）；全量复跑 917/0/0（临时 fixture）与关键套件全绿。

## 6. 残余诚实核对 & 发现

### 6.1 交付/文档声称核对

| 声称 | 核对 |
|---|---|
| Unix only；非 Unix 返回明确 Err、CLI 告警继续 | 代码审阅符合；**未实际交叉编译非 Unix**（本机无 rustup/target）→ 残余 |
| 无 self-pipe；≤50ms 轮询；未在 182 量化 | 稳态实测 9ms/54ms 支持轮询；但启动同步 RPC 可致 ~0.5s，文档“最坏延迟 50ms”过强 → N2 |
| 第二信号 `_exit(128+sig)` 跳过清理/锁释放/最终输出；残留锁 stale 自愈 | probe 复现确认跳过清理；stale 清理由既有 `instance_lock` 死 pid 判定实现（代码审阅；未单独实测重启自愈）；已文档化 |
| SIGKILL / 安装前信号 / 真实 live/ANKR/DB/链上 canary 未做；不构成 Gate 5 | 诚实；probe 验证安装前默认杀；构建/测试全 loopback；本报告同不标 Gate 5 |
| 启动中信号「不写状态、实验保持启动前状态」 | 普通 initializing 实验验证成立（PATCH=[]）；但 `--force` 分支在信号检查前已把非 initializing 状态 PATCH 为 `initializing`（`engine.rs` L661-674），此时「保持启动前状态」不严格成立 → N4 小注 |
| 候选 divergence `DIV-M5-SIGNAL-001/002` | 仅写入 spec §2.4.1；`divergence.json` 未落条目（pending Lead），`ledger.json`/`README.md` 仍多处写「SIGINT/SIGTERM（N4）未实现」→ N4 |
| 新测试 26+4+5、tamper 4/4 | 26 / 4 / 5 计数吻合（`m5_signal_graceful` 4 例中 1 例为 helper 空跑）；4/4 声称的 tamper 成立，但额外 T5 暴露 committed 盲区 |

### 6.2 发现列表

| ID | 级别 | 描述 | 建议 |
|---|---|---|---|
| B | — | 无阻断项 | — |
| N1 | 非阻断（API 边界） | 重复 `install()` 后**非 LIFO** drop 会把我们的 handler 恢复安装，两个 guard 都 drop 后 handler 仍生效（独立 probe 复现）。CLI 单次安装无实际影响 | 文档注明必须 LIFO/单次；或记录首个 `prev` 于全局并计数/退化为引用计数（可选） |
| N2 | 非阻断（表述精度） | 「最坏延迟 50ms」仅稳态轮询成立；启动时 collector `start()` 同步 `fetch_bnb_usd()` RPC 使信号到停止日志实测 ~0.50–0.54s（4/4），`pump_host` 阻塞 I/O 同理会延长；`SA_RESTART` 不打断阻塞调用 | 文档改为「稳态轮询 ≤50ms；启动/阻塞 I/O 期间顺延」；后续可在 182 量化（可选） |
| N3 | 非阻断（测试盲区） | committed `install_then_drop_restores_and_resets_state` 只验原子态，不验 OS handler 恢复；删掉 Drop 的 `sigaction` 恢复该测试仍绿（T5），仅独立 probe 捕获 | 增加 drop 后发送 SIGINT 的子进程测试（可吸收本次 probe） |
| N4 | 非阻断（文档/流程） | ① `divergence.json` 未录 `DIV-M5-SIGNAL-001/002`（spec 只写 pending Lead）；② `ledger.json`/`README.md` 仍写 N4 未实现；③ `--force` 启动中信号会先写 `initializing`，与「保持启动前状态」表述略不符；④ 非 Unix「编译通过」未实际 cross-check | Lead/PM 同步台账/README；接 divergence 候选；文档补 --force 注记 |
| N5 | 非阻断（环境/计数） | clean worktree 全量 `tools_cli7::strategy_cli_js_oracle_parity` 因未跟踪 `config/strategy-packs/trading-standard-v1.json` 失败（与提交无关，main 仓库靠本地未跟踪文件通过）；交付声称 908/0/0 实测未复现（916/1/0 clean，917/0/0 补文件） | 将该 fixture 纳入版本管理或让测试缺失时显式 skip/清晰报错；交付计数以实际命令与环境为准 |
| N6 | 非阻断（验证残余） | 非 Unix 目标未交叉编译；`install()` 失败分支（`sigemptyset`/`sigaction` 失败回滚）仅代码审阅，未做运行时注入（如 LD_PRELOAD） | 预留；如需严格可加失败注入单测（native seam） |

## 7. 命令与关键输出摘要

```text
# 对象与 worktree
git -C /Users/nobody1/Codes/richer-js rev-parse HEAD
→ a2aa0152ae09ac257cd6b2ed44dad7acfe0681df
git worktree add --detach /private/tmp/qa-m5-sigint a2aa0152a

# 全量测试（clean）
cargo test -p richer-cli -p richer-engine -p richer-collector --offline --no-fail-fast
→ passed=916 failed=1 ignored=0
→ tools_cli7::strategy_cli_js_oracle_parity FAILED:
  FATAL 策略包快照读取失败: .../config/strategy-packs/trading-standard-v1.json (No such file or directory)
（临时补该未跟踪 fixture 后：passed=917 failed=0 ignored=0）

# 警告检查
RUSTFLAGS="-D warnings" cargo check --tests --offline
→ EXIT=0, 0 warning

# 独立 Rust probe（临时）
cargo test -p richer-cli --test zz_qa_sigint_probe --offline -- --test-threads=1
→ 9 passed; 1 failed: probe_non_lifo_nested_install_drop_leaves_handler_installed
  "non-LIFO drop left our handler installed (SIGINT did not kill; expected default)"

# 独立真实二进制 probe（loopback fake）
python3 qa_bin_probe.py
→ PROBE RESULT: ALL PASS
  engine SIGINT:  rc=0  patches=['running','running','stopped'] lock=False stoppedBySignal=SIGINT
  engine SIGTERM: rc=0  patches=['running','running','stopped'] lock=False stoppedBySignal=SIGTERM
  startup signal: rc=0  patches=[] lock=False stoppedBySignal=SIGTERM (no 引擎启动)
  --dry-run SIGINT: rc=-2 (default kill), lock stale; --status SIGTERM: rc=-15
  --max-runtime-ms 250: rc=0, no graceful log, no stoppedBySignal, patches 3
  run-engine SIGINT: rc=0, patches=['running','stopped']; start-experiment SIGTERM: rc=0, patches 3
  backtest SIGINT: rc=-2 (default kill)

# 稳态时延分解（真实二进制）
signal→"收到 SIGINT" 9.0ms；→"优雅停止完成"/exit 53.8ms
刚见「引擎启动」即发信号（4 次）：signal→停止日志 496.8/534.7/541.6/533.0ms
```

## 8. 结论

**PASS（范围限定：SIGINT/SIGTERM 优雅退出实现与本地测试；不构成 M5 Gate 5）**

- FFI/信号安全、单/双信号语义、启动中信号、停止顺序/幂等、状态 PATCH、锁释放、日志/退出码、非信号 `--max-runtime-ms` 契约、dry-run/status/backtest 不安装、依赖最小化均通过独立审阅与 probe/真实二进制（loopback）验证；7 项 tamper 全部被 committed 测试或独立 probe 捕获（其中 Drop 恢复项仅独立 probe 捕获，见 N3）。
- 无阻断项；N1–N6 为非阻断，建议在 Gate 5 前按需收口（尤其 N3 补 committed 测试、N2/N4 文档同步、N5 fixture 入库）。
- 再次强调：本报告**不构成 M5 Gate 5 完成**；真实 ANKR WSS/DB/链上/live/182 影子仍未验证，第二信号强退仍会跳过清理（依赖 stale 锁自愈），SIGKILL 不可捕获，非 Unix 无优雅退出。
