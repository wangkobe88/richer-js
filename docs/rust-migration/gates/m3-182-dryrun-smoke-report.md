# M3 182 写库工具 dry-run / 只读清单真实 PostgREST 冒烟报告

- 执行者：rm-integration-dev/qa
- 日期：2026-12-25
- 目标提交：`51d1db6ef8a6b84ba4b8658154b7f4f356d9aeac`（182 `git fetch origin main` 后的 `origin/main`；本地 main HEAD 同值）
- 本地分支：`feat/m3-182-dryrun-smoke`（隔离 worktree `/private/tmp/rm-m3-182-dryrun`；**未改 main、未 push**）
- 182 隔离工作树：`/home/ubuntu/richer-js-m3dry`（detached HEAD = 目标提交；测后已删除）
- 182 主树：`/home/ubuntu/richer-js`（HEAD 测试前后均为 `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`；工作树未改，status 行数前后均 746）
- 结论：**达到本轮目标（范围限定：写库类工具的零写 dry-run / 只读清单路径，4 个工具域 6 条路径全部成功并经真实 PostgREST 对照；0 个阻塞差异 B）**。`case-sync --list` 经审计**并非零写**（见 §2/§4 S1），按安全规则未运行。**真正写库（POST/PATCH/upsert/DELETE）、真实 `--commit`、`.single()` Accept object、case-sync 同步路径仍未实测；不构成 Gate 3。**

## 1. 就绪与闸门

| 项目 | 值 |
|---|---|
| 182 `origin/main` | `51d1db6ef8a6b84ba4b8658154b7f4f356d9aeac`（`git fetch origin main` 后；fetch 前主树 HEAD `3edb9f6e`，origin/main 旧值 `82bee2260`） |
| 182 隔离 worktree | `/home/ubuntu/richer-js-m3dry`，`HEAD=51d1db6ef8a6b84ba4b8658154b7f4f356d9aeac`，`git status --porcelain` 0 行 |
| 复制配置 | 仅复制主树 `config/.env` 到隔离 worktree（`chmod 600`；不打印、不提交；随 worktree 删除）；另在 worktree 内用 `scripts/rust-parity/m3-tools-pack-snapshot.cjs` 生成 `config/strategy-packs/trading-standard-v1.json`（buy 22 / sell 40 腿，181,848 bytes；仅本地文件，随 worktree 删除） |
| 生效版本（worktree 内打印） | `PT=PT333`、`SPT=SPT8`、`FP=FP183`；主包 `trading-standard-v1` **v185**（id `479f3109-41ac-4424-bb2b-5309c47ee88a`，`updated_at=2026-12-24T05:11:16.163+00:00`） |
| 真实 DB 规模（只读小查询） | `experiments=285`、`strategy_library=59`、`case_collections=4`（测试前快照） |
| Rust 工具链 | `cargo 1.100.1 (3acc79c0c 2026-11-05)` / `rustc 1.100.1 (20ddd0171 2026-11-25)`（`source ~/.cargo/env`） |
| 构建 | `cargo build --manifest-path rust/Cargo.toml -p richer-cli --release --offline`；**离线成功，未 fetch**；`Finished release profile [optimized] target(s) in 1m 49s` |
| 二进制 | `rust/target/release/richer-cli`，18,291,032 bytes，sha256 `15913146025e174898b5373827fccbc9a31618b540df7b55142d9fbb434f6c85`；`target` 191M，测后随 worktree 删除 |
| 运行时配置 | 在隔离 worktree 根以 `RJ_ROOT=$PWD` 运行（Rust `ProdStore` 读取 `<RJ_ROOT>/config/.env` 的 URL + service key；未打印 key） |
| JS 对照运行 | 与 Rust 二进制同提交的隔离 worktree 内 JS 脚本；`NODE_PATH=/home/ubuntu/richer-js/node_modules` 只读解析依赖（不安装、不改主树） |

## 2. 零写安全审计（先读源码后执行）

| # | 工具 / 路径 | 实际执行方法（真实 PostgREST / 外部） | 零写依据 | 是否运行 |
|---|---|---|---|---|
| 1 | `clone-experiment --dry` | `experiments` GET（limit 1）、`strategy_library` GET（by name/id）；`--mode virtual` 仅读取本地 `config/default.json` | `dry` 分支在所有 `insert_experiment` 之前 return（代码 `clone_experiment.rs:658-694`，`if dry` 658 / return 694）；无 POST/PATCH/DELETE | **运行**（2 用例） |
| 2 | `exp-cleanup --match …`（缺省 dry-run，**未传 `--commit`**） | `experiments` 全量分页 GET（285 行，单页）、`trades` GET limit 5000、`strategy_signals` HEAD count、`wss_price_ticks` HEAD count `.in` | `!commit` 在归档/删除之前 return（`exp_cleanup.rs:947-953`，`if !commit` 947 / return 953 / 归档 `create_dir_all` 957）；dry 路径只 GET/HEAD，不建归档目录 | **运行**（3 用例） |
| 3 | `strategy migrate-debounce`（缺省 dry-run，**未传 `--commit`**） | `strategy_library` GET + `experiments(id,config)` GET（usageCount） | `!commit` 在日志目录/备份文件/写库之前 return（`strategy_tools.rs:136,145,317-326`，`repo.list()` 136 / 解析 `--commit` 145 / `if !commit` 317 / return 326） | **运行** |
| 4 | `strategy deploy`（缺省 dry-run，**未传 `--commit`**） | 仅读本地 `config/strategy-packs/trading-standard-v1.json` + `validatePack`；**不触碰 DB** | `!commit` 在 `repo.list()/create/update` 之前 return（`strategy_tools.rs:795-799`） | **运行** |
| 5 | `backtest-token-case --src --token`（缺省 dry-run，**未传 `--commit`**）与 `--report` | create dry：`experiments` GET、`wss_events` token_create GET limit 1、`strategy_library` GET；report：`experiments`/`strategy_signals`/`trades` GET | create `!commit` 在 `create_experiment` 之前 return（`backtest_token_case.rs:639-643`，`if !a.commit` 639 / return 643）；report 仅 SELECT | **运行**（3 用例） |
| 6 | `case-sync --list` | **未运行（安全排除）**：JS `CaseCollectionService.list()` 先 `_ensureSweep()`；Rust `CaseCollectionService::list()` 先 `ensure_sweep()`；两者都会发 `UPDATE case_collection_tokens SET sync_state='failed', sync_error=… WHERE sync_state='syncing' AND sync_started_at < bootAt`（PostgREST PATCH） | **不是零写路径**：即使通常 0 行命中，仍是写请求（PATCH）；按任务规则禁止运行 | **未运行**（见 S1） |

四个“写库工具域”的 dry-run / 清单 / report 路径均无 POST/PATCH/DELETE/upsert 执行；未启动引擎/回测/web server；未调用外网 GMGN/Jev；未传任何 `--commit`。

## 3. 执行与 Rust vs JS 对照

所有命令在 182 隔离 worktree 根运行：`$BIN=./rust/target/release/richer-cli`，`RJ_ROOT=$PWD`，JS 对照前设置 `NODE_PATH=/home/ubuntu/richer-js/node_modules`。JS 归一化仅剔除 supabase 客户端初始化横幅 `✅ 数据库客户端已初始化（超时: 72 秒）`；exp-cleanup 另把 `DRY_RUN_OK` 行的默认归档目录时间戳 `exp-bt-cleanup-<14位时间>` 归一为 `exp-bt-cleanup-TS`（两次顺序运行的墙钟不同，非语义差异）。其余逐字节比对。

### 3.1 `clone-experiment --dry`（真实 PostgREST 读；源实验 `e33754d5-8013-4d07-8445-43b1008a7eb8`）

| 用例 | 参数 | Rust rc / 耗时 | JS rc / 耗时 | 归一化 sha256（Rust == JS） | 比对 |
|---|---|---|---|---|---|
| C1 | `--src e33754d5-8013-4d07-8445-43b1008a7eb8 --name m3dry-clone-basic --dry` | rc=0，325ms（1400 bytes） | rc=0，420ms（1455 bytes，含 55 bytes 横幅） | `9f12e7d8a78ac6aa89721a10c6e247bde7433f8e26a9cf1e5fc81710330a3fa5` | **逐字节一致**（stderr 均空） |
| C2 | 同上 + `--pack trading-standard-v1 --point-types default --mode virtual` | rc=0，365ms（2079 bytes） | rc=0，304ms（2134 bytes，含横幅） | `622b28e675ad22851eea07a7c31ace474b173893bbf3b8e49dee7ccf8f6a1576` | **逐字节一致**（stderr 均空） |

输出摘要（双方相同）：引用策略包 `trading-standard-v1 v185 | 买22/卖40 腿 | modules=pointType:v1 cheatCheck:v2 factorCheck:v1 actFrontGate:v2 buyPointCheck:v2`；基底 `m2parity-cleanopt-w1240-20261225 | mode: backtest`；窗口 `2026-12-23T12:40:00Z ~ 2026-12-23T13:10:00Z`；C1 末尾 `修正 0 处（零改动）` + `[dry] 未写库`；C2 含 `===CONFIG_JSON===` 虚拟转换计划（`fourmemeWs/flapWs/positionManagement` 等）与 `[dry] 未写库`。覆盖真实 PostgREST 的 `experiments` 单行读取、`strategy_library` 按 name 读取（含 `definition` 解析与专属腿绑定计算）；未写库。

### 3.2 `exp-cleanup` 缺省 dry-run（真实 PostgREST GET/HEAD；**无 `--commit`**）

| 用例 | `--match` | 候选 | Rust rc / 耗时 | JS rc / 耗时 | 归一化 sha256（Rust == JS） | 比对 |
|---|---|---|---|---|---|---|
| E1 | `^m2parity-cleanopt-w1240-20261225$` | 1 行（`e33754d5…`，2 成交 / 70 信号 / ≈0.0868 B） | rc=0，594ms（3 行） | rc=0，697ms（4 行含横幅） | `ccc017408a5b1c7e08d2c483fab68d6bdeed62f013de93218f257df6b97dce3c` | **逐字节一致**（stderr 均空） |
| E2 | `^m2perf2-` | 2 行（`2cc810e9…`、`8d4167e9…`，各 108 成交 / 832 信号 / ≈2.5705 B） | rc=0，840ms（4 行） | rc=0，635ms（5 行含横幅） | `b04595273578fa9d19d84c7864f6a4ef8f195e92a775d0ec9e348a4c987990ba` | **逐字节一致**（stderr 均空） |
| E3 | `^zzz-no-such-exp-zzz$` | 0 行 | rc=0，258ms（1 行） | rc=0，503ms（2 行含横幅） | `d68cc11911b3310df85cb5eb1fdbba18af20d42b7db5adc329b49717f686384d` | **逐字节一致**（`候选 0 行——无事可做`） |

E1 输出摘要：`候选 1 行｜实验行共 285｜保留 284 行｜非回测 0｜在运行 0｜wss_price_ticks 归属 0 行` + 候选行 + `DRY_RUN_OK 候选 1 行全部 backtest 且不在运行、ticks 归属 0；加 --commit 执行归档+删除（归档目录缺省 …）`。E2 同理（候选 2 行、保留 283、ticks 归属 0）。覆盖真实 PostgREST 的实验全量分页 GET、trades limit 5000、HEAD count exact（`strategy_signals` 每候选 / `wss_price_ticks` `.in` 批）与 result count 解析；未创建归档目录、未写库。

### 3.3 `strategy migrate-debounce`（缺省 dry-run，真实 PostgREST；**无 `--commit`**）

| 项 | Rust | JS |
|---|---|---|
| 退出码 / 耗时 | rc=0，3958ms | rc=0，2665ms |
| 输出行数（归一化） | 119 | 119（含 1 行横幅） |
| 归一化 sha256 | `8323eb5b9611d1d6a3a2afb70b18dd739646349247edd27884e1bee0221dd7dc` | 同（**逐字节一致**） |
| 头行 | `策略库 59 个包 | 本次处理 58 个（主包 trading-standard-v1 缺省跳过——走 deploy-trading-strategy.cjs） | 补齐值 {"debounceMs":3500,"minTicks":5,"maxWaitMs":120000}` | 同 |
| 尾行 | `没有可写的迁移（全部合规，或剩余冲突/非法腿须人工处理）` | 同 |

覆盖真实 PostgREST 对 `strategy_library` 全量 59 包与 `experiments(id,config)` usageCount 读取 + 全量纯迁移计划；无待写包、未写库。

### 3.4 `strategy deploy`（缺省 dry-run；本地快照 + validatePack，**无 `--commit`**）

| 项 | Rust | JS |
|---|---|---|
| 退出码 / 耗时 | rc=0，15ms | rc=0，203ms |
| 输出行数 / bytes | 66 行 / 9054 bytes | 66 行 / 9054 bytes（两者均无 DB 横幅） |
| 输出 sha256 | `2a2da9d9191811b81cb62064371e01f3e51ee86bb27eeff97a7b8e0ced7a6987` | 同（**逐字节一致**） |
| 头行 | `条目: trading-standard-v1` / `内容: 买 22 腿 / 卖 40 腿 | 断流卖出=stall 卖腿（在包） | burstCooldown=(关——2026-11-22 金狗伤害临时关闭) | modules=factorCheck:v1 cheatCheck:v2 actFrontGate:v2 buyPointCheck:v2 pointType:v1` | 同 |
| 尾行 | `[dry] 校验通过，未写库（--commit 在 182 执行写入）` | 同 |

说明：Rust 与 JS 的 dry-run **都不访问 DB**（只读本地快照并校验/打印），因此该用例验证的是“策略包快照 → 校验 → 计划输出”一致性，不增加真实 PostgREST 覆盖；快照由同提交 JS `m3-tools-pack-snapshot.cjs` 生成（buy 22 / sell 40 腿）。

### 3.5 `backtest-token-case`（`--dry` 缺省 create 与 `--report`，**无 `--commit`/`--run`**）

| 用例 | 输入 | Rust rc / 耗时 | JS rc / 耗时 | 归一化 sha256（Rust == JS） | 比对 |
|---|---|---|---|---|---|
| B1 `--dry` (create) | `--src e33754d5… --token 0x014a71897ab02eb0ab01d3a6edc899da60e4ffff` | rc=0，405ms（32 行 / 3166 B） | rc=0，521ms（33 行 / 3221 B 含横幅） | `5886c4d1d4cda6ebcdc2e7b69b85715ee0b46f0944d2d7ae579c26dca7422f2d` | **逐字节一致**（stderr 均空） |
| B2 `--report` 单票 | `--report e33754d5… --token 0x014a7189…` | rc=0，410ms（4 行 / 189 B） | rc=0，428ms（5 行 / 244 B 含横幅） | `c1f04e9968d403089a41661c38a3d1e8e868473a42c705fedb0321a8adc5663a` | **逐字节一致**（无 BUY 信号） |
| B3 `--report` 全票 | `--report e33754d5…` | rc=0，565ms（201 行 / 9745 B） | rc=0，758ms（202 行 / 9800 B 含横幅） | `3109cfa893b31f5acd2216d22e58da62e74bddae322127cfd5193700ac78c29f` | **逐字节一致**（70 条 BUY 信号渲染 + `成交: 买 1 笔 0.2000 BNB / 卖 1 笔 0.2868 BNB → 净 +0.0868`） |

> 覆盖说明：B1（create `--dry`）与 B2（`--report --token 0x014a7189…`）使用的 token `0x014a…` 在源实验 `e33754d5` 中无 BUY 信号/成交（B2 输出为「无 BUY 信号」，属空结果边角）；源实验唯一成交 token 为 zSHEEP（由 B3 全票与 E1 覆盖：70 条 BUY 信号、买 1 笔 0.2000 BNB / 卖 1 笔 0.2868 BNB、净 +0.0868 BNB）。因此 B1/B2 未覆盖源实验实际成交 token，但不影响 dry-run/report 路径逐字节对照结论。

B1 输出摘要（双方相同）：`== 基底 == m2parity-cleanopt-w1240-20261225 (e33754d5)`；`== token == 0x014a7189… | 创建锚 2026-12-23T12:45:27.000Z`；窗口 `2026-12-23T12:30:27.000Z → 2026-12-23T13:15:27.000Z`（前 15min/后 30min）；`== 策略包 == trading-standard-v1 v185（买22/卖40 腿，modules=…）`；`== 帽 == buySignalMaxPerToken = 22 | signalGateReal = true | 门链=策略包 modules（cheat/BP=true/true）`；`[dry-run] 未建实验；加 --commit 真建`。覆盖真实 PostgREST 的 experiments 单行、`wss_events` token_create 最早行、`strategy_library` by name 读取，以及 report 的 `strategy_signals`/`trades` 读取。

## 4. 实际与预期差异

| 编号 | 类别 | 描述 | 根因 / 处置 |
|---|---|---|---|
| B | — | **无阻塞差异**（6 条零写路径全部成功，退出码/语义/输出对照通过） | — |
| S1 | 安全发现（非 Rust 偏离） | **`case-sync --list` 不是零写**：JS `CaseCollectionService.list()` 与 Rust `CaseCollectionService::list()` 都在列表前执行重启 sweep，发出 `UPDATE case_collection_tokens SET sync_state='failed', sync_error='web-server 重启中断（可重试）' WHERE sync_state='syncing' AND sync_started_at < bootAt`（PostgREST PATCH） | 两者同构（行为一致）；按“可能写库即不运行”的安全规则未在真实 182 执行。若需真正只读列表，应提供绕过 sweep 的显式开关（属后续改进/待裁，不在本轮擅自改代码） |
| N1 | 测试口径 | JS 对照脚本 stdout 多一行 supabase 客户端初始化横幅（55 bytes） | 非工具业务输出；归一化时剔除；4 个 JS 用例均有 |
| N2 | 测试口径 | `exp-cleanup` dry-run 的 `DRY_RUN_OK` 行默认归档目录含墙钟时间戳（`exp-bt-cleanup-YYYYMMDDHHMMSS`），顺序运行天然不同 | 归一化剔除时间戳后逐字节一致；非语义差异 |
| N3 | 环境/并发 | 测试窗口内 182 共享 DB 被**并行会话**插入 1 条外部实验：`1b14f5db-68ea-4905-a5af-886c370be958` / `m2perf3-rust-30m-base`（backtest，created_at `2026-12-25T04:28:53Z`；同期存在外部 `richer-js-r3` cargo build 与多个 run-backtests 进程） | 非本轮工具所写（无 `m3dry` 命名实验；本轮所有 dry-run 输出 `[dry]` 且代码路径在写之前 return）。零写证明：当前 286 行剔除该外部行后按 id 排序 JSON md5 = `1f70de9cf3ed52cf6afdd1cb1fc0a3f8`，与测试前 `experiments` 摘要**逐位相同**；`strategy_library` 摘要 `21c330740c06f3db7e2225223e2e874f` 与 `case_collections` 摘要 `b29b8ac6f378ad50678ef3909cced09e` 前后完全不变 |
| N4 | 覆盖缺口 | 未覆盖：`exp-cleanup --before <id>` 分支（本次只测 `--match` 小范围，未触发 `experiment_by_id` GET）、`clone-experiment` live 钱包/executor 读取分支、`.single()` Accept object、POST/PATCH/upsert、删除 `--commit`、`case-sync` 同步、真实 `--commit` 路径 | 本轮范围限定为零写 dry-run/清单；写路径仍属 Gate 3 前剩余实测面 |
| N5 | 环境 | 182 主树 HEAD `3edb9f6e` 落后于 origin/main `51d1db6ef`，且主树有 746 行未跟踪/修改（含其他会话产物）；本轮未改主树，所有执行在隔离 worktree 锚定目标提交 | 与上一轮 readonly 冒烟相同的环境事实；不阻断 |
| N6 | 环境 | 182 磁盘紧张（测试前后均约 157~158G 已用 / 13~14G 可用）；本次 release `target` 191M，测后清理恢复 14G | 未触碰其他会话的 target/worktree 进程 |

## 5. 零写入核对（测试前/后只读快照）

| 表 / 指标 | 测试前 | 测试后 | 结论 |
|---|---|---|---|
| `experiments` 行数 | 285 | 286 | 仅并行会话新增 1 行外部实验（N3）；剔除该行后摘要完全相同 |
| `experiments` 摘要（id,name,status,trading_mode,created_at 排序 md5） | `1f70de9cf3ed52cf6afdd1cb1fc0a3f8` | 剔除外部行后 `1f70de9cf3ed52cf6afdd1cb1fc0a3f8` | **一致（零改动）** |
| `strategy_library` 行数 / 摘要（含 version/updated_at） | 59 / `21c330740c06f3db7e2225223e2e874f` | 59 / `21c330740c06f3db7e2225223e2e874f` | **一致（零改动）** |
| 主包 `trading-standard-v1` | v185 / `updated_at 2026-12-24T05:11:16.163+00:00` | 同 | **一致** |
| `case_collections` 行数 / 摘要（id,name,updated_at） | 4 / `b29b8ac6f378ad50678ef3909cced09e` | 4 / `b29b8ac6f378ad50678ef3909cced09e` | **一致（零改动）** |
| `exp-bt-cleanup-20261225*` 新归档目录 | 无 | 无（仅历史 12-17~12-23 目录） | 未建归档 |
| 隔离 worktree 状态 | clean | 仅 `?? config/strategy-packs/`（本地快照）+ 指向 `.env` 的忽略文件；无日志/备份文件 | 未写库、未写日志文件 |

## 6. 清理状态

- 已删除 182 隔离 worktree `/home/ubuntu/richer-js-m3dry`（`git worktree remove --force` rc=0；路径不存在、`git worktree list` 无 m3dry；内含 `.env` 副本、`config/strategy-packs` 快照、`rust/target` 一并清除）。
- 已删除 182 `/tmp/m3dry-out` 与 `/tmp/m3dry-{q,recent,proof}.cjs`、`/tmp/m3dry-{build,fetch,wt}.log`（`/tmp/m3dry*` 残留 0）。
- 未启动任何常驻进程/引擎/web/回测；未写库、未删实验；未调用外部 HTTP。
- 182 主树 HEAD 前后 `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`；status 行数前后 746；`config/.env` 未改；磁盘恢复 14G 可用。
- 本地：报告提交在分支 `feat/m3-182-dryrun-smoke`（不 push）；本地 main 未改；隔离 worktree 保留作提交载体（可随时移除）。

## 7. 结论

- **达到本轮目标（范围限定）**：`clone-experiment --dry`、`exp-cleanup` 缺省 dry-run、`strategy migrate-debounce` dry-run、`strategy deploy` dry-run、`backtest-token-case --dry/--report` 在真实 182 PostgREST + service key + 隔离 worktree（`51d1db6ef`）全部运行成功；**6/6 归一化输出与 JS 逐字节一致**；0 个 B；零写请求核对通过（唯一 DB 变化为并行会话的外部实验行，摘要剔除后逐位相同）。
- **重要安全发现**：`case-sync --list` 在 JS/Rust 都会先发 sweep `UPDATE`（PATCH），不属于零写清单路径，按规则未运行。
- **未完成/未覆盖**：真实写操作（POST/PATCH/upsert/DELETE）、所有 `--commit`/`--run`、`exp-cleanup --before` 分支、`clone-experiment` live 钱包路径、`.single()` Accept object、case-sync 同步路径。**不构成 Gate 3 完成，不标 Gate 3 通过**。
