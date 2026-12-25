# Agent Team（strategy-loop）工具入口切换 Rust 默认 · 交付报告

- **执行人**：rm-integration-dev
- **日期**：2026-12-25
- **基线**：`origin/main` = `5518c2975615f6d313fc6ac189149d2872e6e723`（与本地 main 一致；包含 `5518c2975`）
- **分支 / worktree**：`feat/agent-team-rust-switch` @ `/private/tmp/rm-agent-team-rust`（未 push、未合 main、未改 main 工作树）
- **范围**：跑批器（parallel / serial）默认 Rust + 保留显式 JS 回退；strategy-loop 引用的只读/确定性分析工具默认转调 `richer-cli`；不触碰策略/阈值/JS 业务语义、不删实验、不碰 182 主树与生产 live `a000d92c`。
- **未做 182 写入/重跑**：本轮全部验证本地完成（fake 二进制/假 cargo/零 DB 单测 + 本地 debug Rust 二进制无 DB 冒烟）；未在 182 跑真实回测或写库工具。

## 0. 结论摘要

- **跑批器**：`scripts/run-backtests-parallel.cjs` 与 `scripts/tmp-run-backtests-serial.sh` 默认 `ENGINE=rust`，spawn `[<richer-cli>, backtest, -e <id>, --force]`；显式 `--engine=js` / `ENGINE=js` 回退原 JS 命令。二进制 `RICHER_CLI_BIN`（次选 `RICHER_BIN`）→ `<WT>/rust/target/release/richer-cli`；缺失或源码比二进制新时自动离线构建（`cargo build --release --offline --locked --manifest-path rust/Cargo.toml -p richer-cli --bin richer-cli`，尊重 `CARGO`/`CARGO_TARGET_DIR`），构建/二进制失败 fail-loud 不静默回退；打印 `git rev-parse HEAD` + sha256（默认/自建标注 `assert=WT-COMMIT`；WT 外显式 `RICHER_CLI_BIN` 标注 `EXTERNAL` 并告警）。done 文件与 summary 追加 `ENGINE=...`。
- **只读/确定性分析工具**：12 个工具入口默认转调 `richer-cli`（另加 2 个跑批器；共享 helper `scripts/lib/richer-tool-dispatch.cjs`），保留 `--engine=js` / `RICHER_TOOL_ENGINE=js` 显式回退；Rust 未覆盖的模式默认回落 JS 并在 stderr 明示 reason，显式指定 Rust 时 fail-loud exit 2。实时 Jev、GMGN `--commit`/`--fetch-miss`、`--update-expect` 写 fixtures 等路径保留 JS。
- **验证**：新增 `test/_test_agent_team_rust_switch.cjs`（123 断言）+ 更新 `test/_test_backtest_parallel_runner.cjs`（47 断言）全过；相关既有单测通过；本地 debug Rust 二进制对拍 `cheat --list` 输出逐字节一致、多条错误路径退出码/文案与小工具协议一致。
- **残余**：写库工具（`build-token-profiles` / `build-wallet-profiles`）默认已切 Rust（M3 loopback QA 验证过传输与输出协议），但**未在 182 真跑写库**；GMGN `--commit` / `--fetch-miss` / 非 dry `buy-point run` / 实时 Jev cheat 模式留 JS；`tmp-round-pnl.cjs` 与 strategy-loop 自带直连 DB 脚本无等价 Rust CLI，留 JS。详见 §5。

## 1. 工具 → Rust subcommand 映射表

| 入口脚本 | 默认 | Rust subcommand / 参数映射 | 回退 / 未切条件 | 说明 |
|---|---|---|---|---|
| `scripts/run-backtests-parallel.cjs` | **Rust** | `<richer-cli> backtest -e <id> --force`（cwd=WT，frozen env 同旧） | `--engine=js` 或 `ENGINE=js` → `node main.js start-experiment -e <id> --force` | 默认 `rust`；`--engine=rust\|js` / `ENGINE`；非法值 fail-fast；二进制/构建 fail-loud；done/summary `ENGINE=`；日志解析抽 `scripts/lib/backtest-task-result.cjs` |
| `scripts/tmp-run-backtests-serial.sh` | **Rust** | 同上（逐个串行） | `--engine=js` 或 `ENGINE=js` | 同款 ENGINE/二进制/自动构建/审计；done/summary `ENGINE=`；版本闸门对齐 parallel T362（`regular.active===true ∧ rhythm` 存在；原脚本陈旧 `rhythm.active===false` 会让当前注册表直接过不了闸门，见 §4 残余说明） |
| `scripts/golden-dog-miss/run.mjs` | **Rust** 全模式 | `richer-cli golden-dog-miss <args>`（`--exp/--window/--pack/--min-gain/--exclude-cat/--only/--list/--deep/--dry`） | `--engine=js` / `RICHER_TOOL_ENGINE=js` | 只读 DB + 写本地 `scripts/golden-dog-miss/data/`；`RJ_ROOT=WT`、cwd=WT |
| `scripts/cheat-detection/run.mjs` | **Rust**（仅只读/确定性模式） | `richer-cli cheat-regression <args>`：`--list`、`--dry`、`--experiment <id> --dry` | 裸 run（实时 Jev）、`--add`、`--experiment` 非 dry → 默认回落 JS 并明示 reason；`--update-expect`（写 fixtures）→ 回落 JS；显式 rust 时 fail-loud exit 2 | `--replay/--archive/--show` 属 Rust CLI 能力但由 `replay.mjs` 使用，本轮未切 `replay.mjs`（其存档路径输出格式与 Rust 不同，见 §5） |
| `scripts/scan-unknown-factor-conditions.cjs` | **Rust** | `richer-cli scan-unknown-factors [args]` | `--engine=js` / `RICHER_TOOL_ENGINE=js` | 输出协议/退出码（0 干净 / 1 有命中或 fatal）同 JS；Rust 按 `id.asc` 分页排序（已登记 DIV-M3-TOOLS-002） |
| `scripts/gmgn-token-forensics.cjs` | **Rust**（DB-only） | `richer-cli gmgn-token-forensics <args>` | `--fetch-miss` → 默认回落 JS（写 `gmgn_wallet_profiles` + GMGN HTTP，未在 182 实测）；显式 rust fail-loud exit 2 | 只读 DB；Rust CLI 已接真实 PostgREST + 安全 curl 传输，但按写入路径纪律不默认切 |
| `scripts/build-token-profiles.cjs` | **Rust** | `richer-cli build-token-profiles <args>`（`--experiment/--days/--resume`） | `--engine=js` / `RICHER_TOOL_ENGINE=js` | **写 `token_profiles`**；M3 real-transport QA（readonly 报告）loopback 验证输出协议（`token 全集 N` / `ticks X / Y token（Zms）` / `写入 token_profiles N 行（source=offline, bsc-v3）` / 分类分布）与 upsert 形状；daily `scripts/daily-model-update/lib/parse.js` 正则兼容；**未做 182 真实写入冒烟**（见 §5） |
| `scripts/build-wallet-profiles.cjs` | **Rust** | `richer-cli build-wallet-profiles <args>`（`--threshold/--days/--dry-run/--resume`） | 同上 | **写 `wallet_offline_profiles`**；输出协议（`[阶段1]/[阶段3]/[阶段4]/=== 完成 === upsert N 行`）与 JS 同文（M3 QA loopback 验证）；`--dry-run` 只统计不写；**未做 182 真实写入冒烟** |
| `scripts/build-gmgn-wallet-profiles.cjs` | **Rust**（dry-run） | `richer-cli build-gmgn-wallet-profiles <args>`（`--days/--since-id/--limit/--min-bnb/--rank-by/--period/--interval-ms/--refresh-days/--max-ban` 全支持；无 `--commit` 时 dry-run） | `--commit` → 默认回落 JS（GMGN HTTP + upsert 未在 182 实测）；显式 rust fail-loud exit 2 | Rust 参数解析已逐项核对覆盖 JS（含 `--rank-by`/`--period`/`--since-id`/增量 `--refresh-days`/429 `--max-ban`/`--interval-ms`）；dry-run 只读 DB |
| `scripts/tmp-noconv-tokens.cjs` | **Rust** | `richer-cli noconv-tokens <expId>…`（保留 `MATCH_MS` env） | `--engine=js` / `RICHER_TOOL_ENGINE=js` | 只读；输出 `TOKENS_RESULT=<json>` 协议一致（M3 batch2 复验 12/12 首行一致） |
| `scripts/tmp-noconv-exptypes.cjs` | **Rust** | `richer-cli exp-types <expId> <csv>` | 同上 | 只读单行；退出码 0 相符 / 8 不符 / 4 缺实验 / 2 用法；差异仅 Rust 前置 `Error:` 文案（182 只读烟测曾与 JS 输出一致） |
| `scripts/buy-point/build-set.mjs` | **Rust** | `richer-cli buy-point build-set <args>` | 同上 | DB 只读 + 写本地 `sets/<name>.json` / `sets/<name>-ticks/`；M3 loopback/对拍验证 |
| `scripts/buy-point/build-set-signals.cjs` | **Rust** | `richer-cli buy-point build-set-signals <args>` | 同上 | DB 只读 + 写本地 `sets/<name>-signals.json`；M3 real-transport QA 网关/命令测试覆盖 |
| `scripts/buy-point/run.mjs` | **Rust**（仅 `--dry`） | `richer-cli buy-point run <args>`（`--set/--only/--limit/--dry`） | 非 dry（实时 Jev）→ 默认回落 JS 并明示 reason；显式 rust → fail-loud exit 2 | Rust 非 dry 本身 `UNSUPPORTED_LIVE_LLM` exit 3；`--dry` 确定性组装与 JS 一致 |

### 未切工具（仍 JS）与原因

| 工具/脚本 | 原因 |
|---|---|
| `scripts/tmp-round-pnl.cjs` | 无等价 Rust CLI（`richer-backtest::stats::round_attribution` 是库内部实现，未暴露 `round-pnl` 子命令）；`plugins/strategy-loop/scripts/analyze-windows.cjs` 直接 require 其 `attributeRounds` 纯函数。 |
| `plugins/strategy-loop/scripts/{analyze-windows,analyze-sell,case-inspect,golden-block-scan,golden-shape-scan,inspect-baseline,live-status,live-supervisor}.cjs` | 直接 `dbManager` JS 查询/分析逻辑，无等价 Rust CLI 子命令；不属于本次「切换入口」范围。 |
| `scripts/cheat-detection/replay.mjs` | Rust `cheat-regression --replay/--archive/--show` 存在，但存档路径输出格式与 JS 不同（Rust 输出完整路径 vs JS 文件名）且未在 182 对拍；本轮保持 JS。 |
| `scripts/backtest-token-case.cjs` | `create/run` 写库/建行/起子进程路径（Rust CLI 已实现 `--dry`/report，但 `--run`/真实写库未在 182 冒烟）；按写工具纪律留 JS。 |
| `scripts/clone-experiment.cjs`、`scripts/tmp-mm-set-window.cjs`、`scripts/sync-case-collection.cjs`、`scripts/deploy-trading-strategy.cjs`、`scripts/deploy-factor-generation-pack.cjs`、`scripts/migrate-sell-debounce-legs.cjs`、`scripts/exp-cleanup*.cjs` | 写库/建行/改行/删行/部署工具，留 JS（与 M3「真实 --commit 未 182 实测」边界一致）。 |
| `scripts/build-machine-wallets-roster.cjs`、`scripts/scan-copy-trade-clusters.cjs`、`scripts/build-sybil-clusters.cjs` | daily 名单工具，不在 strategy-loop（Agent Team）引用面内；Rust CLI 有等价入口但本轮不扩大范围。 |

## 2. 跑批器改动与用法

### 2.1 用法

```bash
# 并行（默认 Rust）
node scripts/run-backtests-parallel.cjs <ancestor提交> <标签> <超时秒> <PT> v<packVersion> <id0> <id1> …
# 显式 JS 回退
node scripts/run-backtests-parallel.cjs --engine=js <ancestor提交> <标签> <超时秒> <PT> v<packVersion> <id…>
ENGINE=js node scripts/run-backtests-parallel.cjs <ancestor提交> <标签> <超时秒> <PT> v<packVersion> <id…>
# 串行（默认 Rust；--engine=js / ENGINE=js 回退）
bash scripts/tmp-run-backtests-serial.sh [--engine=rust|js] <ancestor提交> <标签> <超时秒> <PT> v<packVersion> <id…>
```

- **引擎选择**：`--engine=rust|js`（支持 `--engine rust`）> env `ENGINE` > 默认 `rust`；非法值 fail-fast（parallel exit 1；serial exit 1，均不触 DB）。
- **`--help`**：两脚本均更新 usage（`--engine=rust|js`、默认 rust、`RICHER_CLI_BIN`、自动构建步骤、env 变量）。
- **二进制解析**（`scripts/lib/richer-tool-dispatch.cjs::resolveRicherCliBin`）：
  1. `RICHER_CLI_BIN`（次选兼容 `RICHER_BIN`），相对路径按 WT 解析；不存在/不可执行 fail-loud。
  2. 否则 `<WT>/rust/target/release/richer-cli`（支持 `CARGO_TARGET_DIR`：`<CARGO_TARGET_DIR>/release/richer-cli`）。
  3. 缺失或 `rust/` 下源码（含 `Cargo.toml`/`Cargo.lock`，排除 `target`）mtime 比二进制新 → 在 WT 内自动构建一次：
     `cargo build --release --offline --locked --manifest-path rust/Cargo.toml -p richer-cli --bin richer-cli`（`CARGO` env 可指定 cargo，缺省 `~/.cargo/bin/cargo` / PATH；构建输出打印提示）。
  4. 失败（cargo 缺失/构建非 0/构建后仍缺二进制或仍过期/构建期间 HEAD 变化）→ fail-loud，**绝不静默回落 JS**；需要回退必须显式 `--engine=js` / `ENGINE=js`。
  5. 每次解析打印路径 + sha256 + `git rev-parse HEAD`；默认/自建二进制断言 `withinWT` + 源码新鲜度 + `HEAD` 构建前后一致（`assert=WT-COMMIT`）；显式 WT 外 `RICHER_CLI_BIN` 打印 `assert=EXTERNAL` 并告警记录 HEAD+sha256。
- **任务 spawn**：
  - Rust：`[<richer-cli>, 'backtest', '-e', <id>, '--force']`（cwd=WT；env 继承 + frozen 规则不变 `BACKTEST_TICK_CACHE_FROZEN=1` / warm 删除；增加 `ENGINE=rust` 审计 env；argv 含实验 id 满足 JS/Rust 实例锁 cmdline 互操作）。
  - JS：`[process.execPath, 'main.js', 'start-experiment', '-e', <id>, '--force']`（原命令逐字保留）。
- **输出协议**：
  - done 文件字段与顺序保持，仅在末尾追加 `ENGINE=rust|js`（`ab-cycle.cjs parseDoneFile` 正则按行匹配，兼容）。
  - summary 头部 `◆ 并行跑批标签=… | ENGINE=… | MAX_CONCURRENT=…`；serial 也加 `ENGINE` 行并追加到 summary/done。
  - 并发/超时（SIGTERM→10s SIGKILL）/frozen gate/防重复 ID/DB 无 backtest 检查/版本闸门（HEAD ancestor、树内 PT/FP、普通做市币 active、主包版本）全部保留。
- **日志解析**：`scripts/lib/backtest-task-result.cjs::parseBacktestLog` 纯函数（原 runner 内嵌逻辑外提，runner 行为逐字段不变）；对 Rust 日志行格式 `[ISO] [LEVEL][module][expId] …` 兼容：
  - `策略包解析`（含 `v<version>`）/ `pointType 模块启用 | PT…` / `✅ 回放完成` / `📊 收益统计已写入` / `[ERROR]` / `落库失败` / `因子门异常` 均已在 Rust 日志实测源码与 `m2_cli_prod` 测试样本中确认存在；
  - **缺口**：Rust 目前不输出单独「买入点位类型激活」行；`TYPES` 字段会捕获 `策略包解析` 行尾的卖出点位类型激活/停用（信息字段，非通过判据）；通过判据为 PT/pack/收益统计/完整性三条。
- **serial 版本闸门**：原脚本 L33 仍断言 `market_maker_rhythm_pit.active === false`，而当前注册表 `rhythm.active === true`（parallel 已在 T362 放宽）→ serial 直接跑会被闸门拒绝。本轮将 serial 对齐 parallel（`regular.active === true ∧ rhythm 存在`），保持 HEAD/PT/FP/pack 断言与完整性三条不变。

## 3. 工具入口分发 helper

`scripts/lib/richer-tool-dispatch.cjs`（零 DB 零网络，仅 Node 内置模块）：

- `resolveEngine({argv, env, envKey, defaultEngine})`：解析 `--engine=rust|js` / `--engine js` 与 env（runner 用 `ENGINE`，工具用 `RICHER_TOOL_ENGINE`），默认 `rust`；CLI 优先于 env；非法值 fail-fast；返回剥离 `--engine` 后的 argv。
- `resolveRicherCliBin` / `buildRicherCli`：如上；`RICHER_CLI_BIN` 优先、自动离线构建、sha256/HEAD 审计、源码新鲜度检查、`CARGO_TARGET_DIR` 支持。
- `planToolDispatch` / `runToolDispatch`：
  - 默认 rust → 调 `rustArgs(cleanArgv)`；返回数组则 `spawnSync(bin.path, args, {cwd: WT, env: {...env, RJ_ROOT: WT}, stdio: 'inherit'})`，原样透传 stdout/stderr/退出码（含非零/信号→exit 1）。
  - `rustArgs` 返回 null（Rust 未覆盖模式）：默认回落 JS 并向 stderr 打印 `[richer-tool] <name>: <reason>；回落 JS（设置 RICHER_TOOL_ENGINE=js 可静默）`，同时把原 `process.argv` 中的 `--engine` 剥离后继续原 JS 实现；若显式指定 rust（`--engine=rust` 或 `RICHER_TOOL_ENGINE=rust`）则 fail-loud exit 2。
  - 显式 js → 直接返回 `handled:false` 走原 JS（不查/不建二进制）。
  - 二进制不可用/构建失败 → stderr 报错 exit 1（不回落 JS）。
  - 日志解析纯函数位于 `scripts/lib/backtest-task-result.cjs`（见 §2）。
- CJS 包装入口均加 `if (require.main === module)` 守卫，避免被单测 `require()` 时触发分发（如 `test/_test_build_token_profiles.cjs` 直接 require 脚本）。

## 4. 验证与测试

环境：本地 macOS（Node v23.4.0，cargo/rustc 1.100.1）；`NODE_PATH=/private/tmp/qa-m3-b2/node_modules` 仅用于需要 uuid/dotenv 的既有单测；全部零 DB 零真实网络。

### 4.1 单测

| 命令 | 结果 |
|---|---|
| `node test/_test_agent_team_rust_switch.cjs`（新增） | **123 断言全过**：引擎解析/默认 rust/--engine=js/env/非法；各工具映射与未覆盖回落/显式 rust fail-loud；RICHER_CLI_BIN 优先/缺失 fail-loud；假 cargo 自动构建参数逐项/构建失败/源码过期重建/CARGO_TARGET_DIR/HEAD 审计；任务命令/env/退出码传播；JS/Rust 日志 fixture 解析；12 个真实 wrapper + fake binary 子进程（argv/cwd/RJ_ROOT/退出码透传/--engine 剥离/未覆盖 fail-loud/二进制缺失 fail-loud）；parallel/serial `--help`、非法 `--engine` fail-fast、源码锁 |
| `node test/_test_backtest_parallel_runner.cjs`（更新 E5–E15） | **47 断言全过**（原 A–D 调度 + 源码锁；新增默认 rust/二进制审计/spawn 分派/done+summary ENGINE） |
| `node test/_test_build_token_profiles.cjs` | 61 通过 / 0 失败（require 守卫生效，原 JS 路径未受影响） |
| `node test/_test_daily_parse_summary.cjs` | ALL PASS（daily 协议解析未动） |
| `node test/_test_strategy_loop_ab_cycle.cjs` / `_test_strategy_loop_team.cjs` / `_test_strategy_loop.cjs` / `_test_strategy_loop_analysis_fast.cjs` / `_test_strategy_loop_audit_windows.cjs` / `_test_strategy_loop_gate_review.cjs` / `_test_strategy_loop_prepare_worktree.cjs` / `_test_strategy_loop_tooling.cjs` | 通过（含 ab-cycle done 解析、SKILL/README 契约） |
| `_test_strategy_loop_ab_plan` / `_test_strategy_loop_case` / `_test_strategy_loop_gate_injury` / `_test_strategy_loop_gate_simplicity` / `_test_strategy_loop_team_bus` | **基线既有失败**：断言 `version === '0.2.23'`，而仓库基线已为 `0.2.24`；与本轮改动无关（未改版本号/这些测试） |
| `node --check` 全部改动的 `.cjs`/`.mjs` + `bash -n scripts/tmp-run-backtests-serial.sh` | 全过 |

### 4.2 真实 Rust 二进制无 DB 冒烟（本地 debug 构建）

构建：`CARGO_TARGET_DIR=/private/tmp/rm-agent-team-rust-target cargo build --manifest-path rust/Cargo.toml -p richer-cli --bin richer-cli --offline --locked`（exit 0；未改 Rust 源码/Cargo.lock）。`richer-cli status` 确认所切换的 Rust 子命令注册存在。对拍（wrapper 默认 Rust vs `--engine=js`）：

- `scripts/cheat-detection/run.mjs --list`：exit 0，stdout **逐字节一致**（diff 空）。
- `scripts/buy-point/run.mjs --set __no_such_set__ --dry`：exit 2，stderr 逐字一致（`set 不存在: …`）。
- `scripts/build-token-profiles.cjs`（缺参数）：exit 1，stderr 一致（`须给 --experiment …`）。
- `scripts/tmp-noconv-exptypes.cjs`（缺参数）：exit 2，stderr 一致（`用法：…`）。
- `scripts/golden-dog-miss/run.mjs`（缺参数）：exit 1，stderr 一致（用法示例）。
- `scripts/gmgn-token-forensics.cjs --token bad`：exit 1（Rust `Error: --token <0x…40hex> 必填`，JS throw 带栈但均 exit 1）。
- `scripts/build-wallet-profiles.cjs --threshold 0`：exit 1（`--threshold 非法: 0`）。
- `scripts/build-gmgn-wallet-profiles.cjs --rank-by bad`：exit 1（`--rank-by 非法: bad`）。
- `scripts/buy-point/build-set.mjs`（缺参数）：exit 2，usage 一致。

### 4.3 未执行项

- 未在 182 跑真实回测、真实 DB 写、GMGN HTTP；未触碰 182 主树、生产 live `a000d92c`、任何实验行。
- `build-token-profiles` / `build-wallet-profiles` 协议兼容性依据：Rust 源码逐行对照 + M3 real-transport-readonly QA 报告（loopback probe 断言同组协议行与 upsert 形状）+ 本地 `_test_daily_parse_summary` 未改；未做 182 真实写入。

## 5. 182 使用说明 / 预构建二进制

- **隔离 worktree 预构建（推荐一次，避免 runner/工具首次触发自动构建等待）**：
  ```bash
  cd <WT> && source ~/.cargo/env && \
    cargo build --manifest-path rust/Cargo.toml --release --offline --locked -p richer-cli --bin richer-cli
  git rev-parse HEAD; sha256sum rust/target/release/richer-cli
  ```
  产物 `rust/target/release/richer-cli`；runner/工具会自动使用。也可 `export RICHER_CLI_BIN=/abs/path/richer-cli`（记录 sha256/HEAD；路径在 WT 外会标注 `assert=EXTERNAL`）。
- 未预构建时：runner 闸门④或首个工具调用会自动离线构建（`--offline --locked`，尊重 `CARGO_TARGET_DIR`）；构建前确保工作树已 checkout 到目标提交且干净（红线 15：构建前打印/断言 HEAD 与 PT/FP/包版本）。构建失败 fail-loud，不会偷偷走 JS。
- 回退 JS：runner `--engine=js` 或 `ENGINE=js`；工具 `--engine=js` 或 `RICHER_TOOL_ENGINE=js`（注意 `build-token/wallet` 写库若发现异常，可在同一次调用前显式 `RICHER_TOOL_ENGINE=js` 重跑）。
- 跑批 done 文件新增 `ENGINE=rust`；审计日志含 `Rust 二进制审计: PATH=… SHA256=… HEAD=… SOURCE=… BUILT=… ASSERT=WT-COMMIT`。
- 因未在 182 实测，建议首次 182 验证先由 Lead 在隔离 worktree 对既有/新建 backtest 行跑一轮小批量，确认 Rust 日志解析与 `done` 字段，再批量五窗 A/B；不要删除任何实验行。

## 6. 残余风险与说明

1. **写库默认切换残余**：`build-token-profiles.cjs` / `build-wallet-profiles.cjs` 默认 Rust 会写 `token_profiles` / `wallet_offline_profiles`；M3 loopback QA 与 M3 只读 182 冒烟已验证查询/upsert 形状与输出协议，但**未在 182 真跑写库**。若首跑出现协议/数据异常，用 `RICHER_TOOL_ENGINE=js` 回退并记录；`build-gmgn-wallet-profiles --commit` 与 `gmgn-token-forensics --fetch-miss` 已刻意留 JS。
2. **GMGN HTTP 路径**：Rust 已接 `CurlGmgnTransport`，但按「写库/--commit 未在 182 实测」纪律不默认切；Rust dry-run（build-gmgn 无 `--commit`）与只读 forensics 已切。
3. **Jev 入口**：`cheat-detection/run.mjs` 实时 run/`--add`、`buy-point/run.mjs` 非 dry 留 JS（Rust 对 Jev 入口 exit 3 `UNSUPPORTED_LIVE_LLM`）；默认自动回落 JS 时 stderr 有明示 reason，显式指定 Rust 时 fail-loud exit 2。
4. **`cheat-detection/run.mjs --update-expect`**：写 `fixtures.json`，留 JS（Rust 已实现但本轮按无写纪律不切）。
5. **`cheat-detection/replay.mjs`**：未切；Rust `cheat-regression --replay/--archive/--show` 存档路径输出为完整路径，与 JS 文件名输出不同（协议差异），需要时另行对拍。
6. **`tmp-round-pnl.cjs` / strategy-loop 自带分析脚本**：无等价 Rust CLI；`analyze-windows.cjs` 依赖其 JS 纯函数 `attributeRounds`，保持 JS。
7. **Rust 日志缺「买入点位类型激活」单独行**：`TYPES` 字段捕获 `策略包解析` 行尾的卖出点位类型激活/停用；关键判据（PT/pack/收益统计/完整性三条）均兼容。未修改 Rust 生产代码补日志。
8. **显式 WT 外 `RICHER_CLI_BIN`**：无法由路径/源码新鲜度断言 commit，helper 打印 `assert=EXTERNAL` 并记录 HEAD+sha256 告警；默认/自动构建路径断言 `WT` 且检查源码新鲜度 + 构建前后 HEAD 不变。
9. **serial 版本闸门变化**：对齐 parallel T362 放宽 `rhythm.active===false`；若需恢复旧严格断言，需回退该行并确认当前注册表（当前会直接拒跑）。
10. **serials 运行中回测检查原样保留**：`node scripts/tmp-check-running-backtest.cjs 2>/dev/null || true` 仍吞查询错误（既有行为未动）；`ENGINE_FALLBACK=js` 自动回退未实现（按用户口径只做显式回退 + fail-loud）。
11. **首次自动构建耗时**：182 上 release 构建约数分钟；runner 超时含任务总时长不含构建（构建在启动任务前），但操作时预留时间；prebuild 推荐。
12. **本地验证环境**：本地 worktree 无 `node_modules`，部分既有测试通过 `NODE_PATH` 复用 `/private/tmp/qa-m3-b2/node_modules`；新单测自身零外部依赖（仅 fake 子进程与内置模块），不依赖该 NODE_PATH（除 wrapper 子进程继承环境外）。

## 7. 变更文件清单

- 新增：`scripts/lib/richer-tool-dispatch.cjs`、`scripts/lib/backtest-task-result.cjs`、`test/_test_agent_team_rust_switch.cjs`、本报告。
- 修改：`scripts/run-backtests-parallel.cjs`、`scripts/tmp-run-backtests-serial.sh`、`scripts/golden-dog-miss/run.mjs`、`scripts/cheat-detection/run.mjs`、`scripts/scan-unknown-factor-conditions.cjs`、`scripts/gmgn-token-forensics.cjs`、`scripts/build-token-profiles.cjs`、`scripts/build-wallet-profiles.cjs`、`scripts/build-gmgn-wallet-profiles.cjs`、`scripts/tmp-noconv-tokens.cjs`、`scripts/tmp-noconv-exptypes.cjs`、`scripts/buy-point/run.mjs`、`scripts/buy-point/build-set.mjs`、`scripts/buy-point/build-set-signals.cjs`、`test/_test_backtest_parallel_runner.cjs`、`plugins/strategy-loop/{README.md,skills/daily/SKILL.md,skills/daily/references/runbook.md,agents/loop-backtest-runner.md,agents/loop-golden-dog-analyst.md,agents/loop-case-analyst.md}`。
- 未改动：策略/阈值/注册表/策略包/Rust 生产代码/`Cargo.toml`/`Cargo.lock`/实验行/生产 live。
