# M3 真实 182 只读工具冒烟报告

- 执行者：rm-integration-dev/qa
- 日期：2026-12-25
- 目标提交：`82bee22606e4671242b539c7d153119acac27609`（`docs(rust-migration): M7 prep runbook/freeze checklist/deployment-rollback draft + workspace 1956 tests green`，182 `git fetch origin main` 后的 `origin/main`）
- 本地分支：`feat/m3-182-readonly-smoke`（隔离 worktree `/private/tmp/rm-m3-182-smoke` 于上述目标提交；**未改 main、未 push**）
- 182 隔离工作树：`/home/ubuntu/richer-js-m3smoke-m3a`（detached HEAD = 目标提交；测后已删除）
- 182 主树：`/home/ubuntu/richer-js`（HEAD 测试前后均为 `3edb9f6e`；未修改其工作树/HEAD）
- 结论：**达到 M3 真实 182 只读工具冒烟目标（范围限定：只读子集，4 个工具全部成功；0 个阻塞差异 B，1 个已登记排序差异 N）**。**不构成 Gate 3 完成，不标 Gate 3 通过**。

## 1. 就绪与闸门

| 项目 | 值 |
|---|---|
| 182 `origin/main` | `82bee22606e4671242b539c7d153119acac27609`（fetch 前主树 HEAD 为 `3edb9f6e`，未改主树） |
| 182 隔离 worktree | `/home/ubuntu/richer-js-m3smoke-m3a`，`HEAD=82bee22606e4671242b539c7d153119acac27609`，`git status --porcelain` 0 行 |
| 复制配置 | 仅复制 `config/.env` 到隔离 worktree（`0600`；不打印、不提交；随 worktree 删除）；未复制 `config/strategy-packs`（本次所选工具不需要） |
| 生效版本（worktree 内打印） | `PT=PT333`、`SPT=SPT8`、`FP=FP183`；主包 `trading-standard-v1` **v185**（id `479f3109-41ac-4424-bb2b-5309c47ee88a`）；DB 行数 `experiments=283`、`strategy_library=59` |
| Rust 工具链 | `cargo 1.100.1 (3acc79c0b 2026-11-05)` / `rustc 1.100.1 (20ddd0171 2026-11-25)`（`source ~/.cargo/env`） |
| 构建 | `cargo build --manifest-path rust/Cargo.toml -p richer-cli --release --offline`；**离线成功，无需 `cargo fetch`**；`Finished release profile [optimized] target(s) in 3m 10s` |
| 二进制 | `rust/target/release/richer-cli`，18,134,136 bytes，sha256 `e43f389709e666cc54f082921ba507e548aef2acb83c25596d740aa24330115e` |
| 运行时配置 | 在隔离 worktree 根以 `RJ_ROOT=$PWD` 运行（`ProdStore` 解析 `<RJ_ROOT>/config/.env`，仅读取 `SUPABASE_URL` + `SUPABASE_SERVICE_KEY`；未打印任何 key） |
| JS 对照运行 | 与 Rust 二进制同提交的隔离 worktree 内 JS 脚本（worktree 无 `node_modules`，以 `NODE_PATH=/home/ubuntu/richer-js/node_modules` 只读解析，不安装）；另对 `exp-types` / `noconv-tokens` 在 182 主树（`3edb9f6e`）直接重跑交叉核对，输出一致 |

版本/环境注记：`build` 时观察到其他会话在另一路径有并行 `cargo build`，未触碰；182 磁盘在测试前 178G 已用 156G（14G 可用，93%），本次 release `target` 仅 180M，测后已删，恢复 14G 可用。

## 2. 只读工具选择与安全审计

只选**纯 SELECT、无写入、无外部 HTTP（GMGN/Jev）、无引擎/Web 启动、查询范围可控**的工具，先读 Rust 源码与 `prod_gateways` 确认调用面：

| # | 工具 | Rust 生产网关/查询面（已审计） | 对照 JS | 为何只读 |
|---|---|---|---|---|
| 1 | `exp-types <id> <csv>` | `ProdExpTypesGateway::experiment_row`：`experiments` select `id,experiment_name,config` eq id limit 1 | `scripts/tmp-noconv-exptypes.cjs` | 仅单行 SELECT；无 update 路径 |
| 2 | `scan-unknown-factors` | `ProdScanGateway`：`experiments` / `strategy_library` 仅 `select + order(id) + offset/limit` 分页 | `scripts/scan-unknown-factor-conditions.cjs` | 仅两表 SELECT；无写、无外部调用 |
| 3 | `noconv-tokens <expId>...` | `ProdNoconvGateway`：`trades` / `strategy_signals` 仅按 `experiment_id` SELECT 分页（1000/页） | `scripts/tmp-noconv-tokens.cjs` | 仅两表 SELECT；限定实验，无全表扫描 |
| 4 | `strategy migrate-debounce`（不带 `--commit`） | `ProdStrategyLibraryRepo::list`：`strategy_library` + `experiments(id,config)` 仅 SELECT，用于 `usageCount` 与纯迁移计划 | `scripts/migrate-sell-debounce-legs.cjs`（缺省 dry-run） | 缺省 dry-run：只读 + 打印计划；`--commit` 才写，本测未传 |

四个工具均无 POST/PATCH/DELETE 代码路径被执行，未输出/未读取 GMGN、Jev、AVE 等外部服务；未启动任何引擎、回测或 web server；未删除/写入任何实验或数据行。

## 3. 执行与对照

所有命令在 182 隔离 worktree 根运行；`$BIN=./rust/target/release/richer-cli`，`RJ_ROOT=$PWD`。JS 归一化时仅剔除 supabase 客户端的首行横幅 `✅ 数据库客户端已初始化（超时: 72 秒）`（非工具业务输出），其余逐行比对。

### 3.1 `exp-types`（真实实验 + 退出码边角）

输入：实验 `e33754d5-8013-4d07-8445-43b1008a7eb8`（`m2parity-cleanopt-w1240-20261225`，backtest/completed，2 trades / 70 signals）；期望激活 12 类型 CSV（`early_pullback_hold_refined,epr_absorption,high_hold_retail,high_momentum_cool_turnover,market_maker_late_pit,market_maker_regular_pit,market_maker_rhythm_pit,mm_early_confirm,mm_early_organic_momentum,mm_early_sellpoint,normal,quiet_hold_low_turnover`）。

| 场景 | Rust | JS | 比对 |
|---|---|---|---|
| 正确期望 CSV | rc=0，103ms；`source=override PT=PT333`；active 列表 + `✓` | rc=0，274ms；同文 | **一致**（除 JS 初始化横幅） |
| 错期望（`x`） | rc=8，输出 `｜期望=x` | rc=8，同文 | **一致** |
| 缺失实验（`00000000-...`） | rc=4，stderr `EXP_MISSING null` | rc=4，同文 | **一致** |
| 缺参数 | rc=2，stderr `用法：tmp-noconv-exptypes.cjs <实验id> <期望激活的类型,逗号分隔>` | rc=2，同文 | **一致** |
| 重复期望（`normal,normal`） | rc=2，stderr `期望清单有重复` | rc=2，同文 | **一致** |
| 第二实验 `8b1d19ee-f832-4532-8986-b45b1d5587e6`（错期望 `x`） | rc=8，同 active 列表（override） | rc=8，同文 | **一致** |

主树 JS 交叉核对（`cd /home/ubuntu/richer-js`，HEAD `3edb9f6e`）：同实验 rc=0、同文。未覆盖：`source=registry`（无 `config.pointTypes` 覆盖）的实验——所选两个真实实验均带 override 段（属实测缺口，非差异）。

### 3.2 `scan-unknown-factors`

输入：无（全表只读：`experiments` 283 行、`strategy_library` 59 包，均 < 1000，不触发 JS 截断）。

| 项 | Rust | JS |
|---|---|---|
| 退出码 / 耗时 | rc=1，4603ms（存在 4 处 finding，符合协议） | rc=1，3989ms |
| 统计行 | `experiments: 283 行` / `strategy_library: 59 策略包` | 同 |
| finding 集合 | 4 处（见下） | 4 处（逐条相同） |
| stderr | 空 | 空（stdout 多 1 行客户端初始化横幅） |

4 处 finding（集合完全一致，`sort` 后 diff rc=0）：

- `库[trading-standard-v1-neargrad-ab] buy腿[20] condition: 未知因子: quoteToken`
- `库[trading-standard-v1-t375arm] buy腿[0] condition: 未知因子: emptyBlkRateSinceMcap11Pct; 未知因子: emptyBlkRateSinceMcap11Pct`
- `库[trading-standard-v1-neargrad-v2-ab] buy腿[21] condition: 未知因子: quoteToken`
- `库[trading-standard-v1-t375ctl] buy腿[0] condition: 未知因子: emptyBlkRateSinceMcap11Pct; 未知因子: emptyBlkRateSinceMcap11Pct`

**差异（N，非 bug）**：4 条 finding 的**输出顺序**不同——Rust 按 `id` 升序分页（`order=id.asc`，登记项 `DIV-M3-TOOLS-002`），JS 为无 `order` 的非分页查询（DB 默认返回序，未定义）。归一化全量 diff 仅 4 条 finding 行重排，其余完全一致。判为 **N**（已登记、确定性改进；不阻塞）。

### 3.3 `noconv-tokens`

| 输入实验 | 规模 | Rust rc/耗时 | JS rc/耗时 | 输出归一化 sha256（Rust == JS） |
|---|---|---|---|---|
| `e33754d5-8013-4d07-8445-43b1008a7eb8` | 1 token（zSHEEP），2 trades / 70 signals | rc=0，212ms | rc=0，331ms | `59028606c2ccd4197277bbbc7e3d0209c52ba12a97f688614a04f7aa973be4d9` |
| `8b1d19ee-f832-4532-8986-b45b1d5587e6` | 0 trades / 1 signal（空结果边角） | rc=0 | rc=0 | `e6a2e5563b909c19d72d95a082f061af1197af2cf433b360609b2f76bc06f905` |
| `53013220-42e8-4dab-b4b7-3be62721e5c2` | 91 tokens，188 trades / 1240 signals（**跨 1000 行信号分页**） | rc=0 | rc=0，756ms | `c13397779da1601c36c6eb4aaf44820f000496a37862e205adc4a8020802ddc0` |

- 三组输出均与 JS **逐字节一致**（`diff -u` rc=0），含 JSON 字段/浮点格式/顺序/`rounds` 数值。
- 多币实验输出摘要（双方相同）：`tokens=91, wideMatched=0, sumPnl=2.800773`。
- 主树 JS 交叉核对（`cd /home/ubuntu/richer-js`，实验 `e33754d5...`）：归一化 sha256 同为 `59028606...`，与 Rust `diff` rc=0。
- stderr 均空；无 `[ERROR]`。

### 3.4 `strategy migrate-debounce`（dry-run，无 `--commit`）

命令：Rust `$BIN strategy migrate-debounce`；JS `node scripts/migrate-sell-debounce-legs.cjs`（缺省 dry-run）。

| 项 | Rust | JS |
|---|---|---|
| 退出码 / 耗时 | rc=0，3317ms | rc=0，3672ms |
| 输出行数（归一化） | 119 | 119 |
| 输出归一化 sha256 | `8323eb5b9611d1d6a3a2afb70b18dd739646349247edd27884e1bee0221dd7dc` | 同（**逐字节一致**） |
| 头行 | `策略库 59 个包 \| 本次处理 58 个（主包 trading-standard-v1 缺省跳过——走 deploy-trading-strategy.cjs） \| 补齐值 {"debounceMs":3500,"minTicks":5,"maxWaitMs":120000}` | 同 |
| 尾行 | `没有可写的迁移（全部合规，或剩余冲突/非法腿须人工处理）` | 同 |

验证了真实 PostgREST 下 `strategy_library` 全量读 + `experiments(id,config)` `usageCount` 统计（各包引用数逐包一致）及纯迁移计划输出；未传 `--commit`，零写入。

## 4. 实际与预期差异

| 编号 | 类别 | 描述 | 根因 / 处置 |
|---|---|---|---|
| B | — | **无阻塞差异**（4 个工具全部成功，退出码/语义/输出对照通过） | — |
| N1 | 历史/观察顺序 | `scan-unknown-factors` 4 条 finding 顺序与 JS 不同 | Rust 按 `id.asc` 分页（`DIV-M3-TOOLS-002`），JS 无排序。排序后集合相同；已登记有意差异，不修 |
| N2 | 测试口径 | JS 对照脚本 stdout 多一行 supabase 客户端初始化横幅 | 非工具业务输出；归一化比对时剔除 |
| N3 | 环境 | 隔离 worktree 无 `node_modules`；JS 对照通过 `NODE_PATH` 只读复用 182 主树 `node_modules`，另在 182 主树直接重跑 `exp-types`/`noconv-tokens` 交叉核对一致 | 不安装依赖、不改主树；不影响 Rust 结论 |
| N4 | 覆盖缺口 | `exp-types` 仅覆盖 `source=override`；未覆盖无 `config.pointTypes` 的 `source=registry` 实验 | 所选真实实验均带 override；如需闭合可另选一个无覆盖实验复跑 |
| N5 | 范围 | 真实 182 上 `.single()` Accept object、upsert/PATCH 写入、HEAD count 的 `Content-Range`、GMGN HTTP、Jev 入口、写库工具均未跑 | 本轮任务限定只读、零写入、零外部 API；属 Gate 3 前剩余实测面 |
| N6 | 观测 | 182 主树 HEAD `3edb9f6e` 落后于 `origin/main` `82bee2260` | 未改主树；隔离 worktree 与 JS 对照均锚定目标提交；主树 JS 交叉核对结果仍一致 |

## 5. 未做工具与原因

| 工具/入口 | 未做原因 |
|---|---|
| `build-token-profiles`、`build-wallet-profiles`、`build-gmgn-wallet-profiles` | 写库 upsert（`token_profiles`/`wallet_offline_profiles`/`gmgn_wallet_profiles`）；`build-gmgn-*` 另含 GMGN 外部 HTTP |
| `gmgn-token-forensics --fetch-miss` | 会发真实 GMGN HTTP（配额/写库）；DB-only 模式未选（本轮已由 4 工具覆盖只读传输面） |
| `cheat-regression`（非 dry）、`buy-point run`（非 dry） | 需真实 Jev（`UNSUPPORTED_LIVE_LLM` exit 3 已有单测/静态验证） |
| `clone-experiment`、`exp-window`、`exp-cleanup --commit`、`case-sync`、`strategy deploy/derive-pack --commit`、`backtest-token-case create --commit/--run` | 写库 / 建行 / 起回测（禁止） |
| `golden-dog-miss`、`scan-copy-trade-clusters`、`build-machine-wallets-roster`、`build-sybil-clusters` | 只读但查询面较重（含大表/探针）或本轮优先级较低；未选以控制 182 负载与磁盘 |
| `backtest-token-case --report`、`strategy derive-pack`（dry-run） | 只读/可 dry-run，但本轮 4 工具已覆盖读路径与 dry-run 对照；未再扩大 |

## 6. 真实 182 环境注意事项

1. **磁盘紧张**：178G 盘已用 93%（测前可用 14G）；release `target` 180M，测后删除，恢复 14G。不要在 182 并发堆大 target。
2. **并行会话/工作树多**：测试期间 182 有大量既有 worktree 与其他会话的 cargo/回测进程；本次仅操作自有 `/home/ubuntu/richer-js-m3smoke-m3a` 与 `/tmp/m3smoke-*`，未触碰他人文件/进程/实验。
3. **主树 auto-sync 风险**：主树 HEAD 可能被 daily cron 或其他会话 `git pull` 改变；真实冒烟必须在隔离 worktree 锚定目标提交并打印断言版本（本次 `PT333/SPT8/FP183/v185`）。
4. **`.env` 与 service key**：主树 `config/.env` 同时有 anon 与 service key；Rust `ProdStore` 只认 `SUPABASE_SERVICE_KEY`（缺则 fail-loud，不回落 anon）。复制 `.env` 到 worktree 时 `chmod 600`，测后随 worktree 删除；全程未打印 key。
5. **JS 对照依赖**：隔离 worktree 无 `node_modules`，JS 脚本需 `NODE_PATH=/home/ubuntu/richer-js/node_modules` 或直接在主树运行；主树 `3edb9f6e` 与目标提交可能不同，主树交叉核对仅作补充。
6. **只读查询规模**：所选查询均 <5s（`scan` 读 283+59 行约 4.6s；单实验 trades/signals 分页 <1s），无超时、无 401/403/5xx、无 `[ERROR]`。

## 7. 清理状态

- 已删除 182 隔离 worktree `/home/ubuntu/richer-js-m3smoke-m3a`（`git worktree remove --force` rc=0；路径不存在、`git worktree list` 不再列出；内含 `.env` 副本与 `rust/target` 一并清除）。
- 已删除 `/tmp/m3smoke-*` 临时输出与 `/tmp/m3smoke-cargo-build.log`。
- 未启动任何常驻进程；未写库、未删实验、未启动 web/live/回测。
- 182 主树 `HEAD` 前后 `3edb9f6e`；`config/.env` 未改；磁盘恢复 14G 可用。
- 本地：报告提交在本分支 `feat/m3-182-readonly-smoke`（不 push）；本地 main 未改；本地 worktree 保留为提交载体（可随时移除）。

## 8. 结论

- **达到 M3 真实 182 只读工具冒烟（部分范围）**：4 个明确只读的工具（`exp-types`、`scan-unknown-factors`、`noconv-tokens`、`strategy migrate-debounce` dry-run）在真实 182 PostgREST + service key + 隔离 worktree 上全部成功运行；3 个工具输出与 JS 逐字节一致，1 个工具结果集合一致（仅已登记的分页排序差异 N1）；0 个 B。
- **未完成/未覆盖**：M3 写库工具实测（PATCH/upsert/`.single()` Accept/Content-Range 等）、GMGN 外部 HTTP、Jev 入口、M4+；本轮不宣称这些已由 182 实测。
- **不标 Gate 3 完成**；Gate 3 审批仍待用户裁决。
