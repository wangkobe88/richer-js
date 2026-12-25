# M7 最终收口报告（M0–M7 交付总览、QA/性能/实盘切换与残余清单）

- 日期：2026-12-25（UTC）
- 角色：rm-pm / rm-lead（文档收口）
- 事实基线：`main` = `f9f05d102483682cb3567c20b5bc3369779eeee7`（`docs(rust-migration): M5 production live direct cutover JS->Rust ...`），r9 基线之后合入见 §12。
- 隔离 worktree：`/private/tmp/rm-m7-final-docs`，分支 `docs/m7-final-r10`（基于 `f9f05d102`；**未 push、未合 main**）。
- 边界：本报告与本轮全部改动仅涉及 `docs/rust-migration/**` 文档/台账（README/ledger/test-matrix/fixture-index/gates 报告）；**未改代码/JS/策略/DDL/fixtures/spec 正文/QA 报告原文/m2-coverage-report.json**；未触碰 182 主树/生产 live/实验行；无 DB 写、无删实验、无网络安装。本地 Web 运行态仅做只读核对（`/health`、`/experiments`、`/api/experiments` 与进程查看）。
- 证据约定：**独立 QA PASS 均为范围限定（scope-limited）**；「运行/验证报告」无独立 QA；本轮新跑结果标「本轮实测」；任务/运维口述事实标「运维记录」；未做项明确列为「未验证」。

## 0. 结论摘要

1. **M0–M6 均已交付并获 Gate 签批**（按用户 2026-12-25 代理审批授权，Lead 按证据逐门签批）：Gate 0（2026-12-24）、Gate 1/2/3/4/6（`c356d661a`，各 `gate{1,2,3,4,6}-approval.md`）、**Gate 5（本轮，`gate5-approval.md`）**。**Gate 7 尚待 Lead 最终复核签批**（本报告提供收口材料，**未创建 `gate7-approval.md`**）。
2. **生产 live 已直接切换 Rust 并实测真实买入+卖出闭环**（`f9f05d102`，`m5-prod-live-cutover-run-report.md`）：同实验 `a000d92c` 原地切换，首笔买 CZbunny `0.004 BNB = 4×0.001 BNB`（tx `0x9878…`），随后全清卖 `0.0062403 BNB`（tx `0xbcd8…`），额度/卡账本/版本/名单/风控全对齐，`[ERROR]/落库失败/因子门异常` 全 0；回滚 JS 路径与全部实验行保留。
3. **性能终报**：M2 回放 JS→Rust 从初报 ~17× 慢收口到 **perf5 56.066s = 0.844× JS 66.432s（快 15.6%）**、**端到端 74.44s vs JS 120.9s（快 1.62×）**、30m 子窗 3.596s vs JS 4.716s（0.762×）；诊断对拍 diff=0、exact 53,235 全 volatile、stats/metrics 逐位相同、完整性 0/0/0；User CPU −14.2%、RSS 1.709GB（−5.8% vs perf5 base；JS 基线未采 RSS，见 §5）。
4. **Web**：M6 W1–W8/安全/共享核心/真实二进制 E2E/真实 Chrome DOM 均 QA PASS；**本地 Web 已切 Rust `richer-web`**（PID 21601，`127.0.0.1:3010`，本轮只读核对 `/health`、`/experiments`、`/api/experiments` 均 200；旧 Node PID 44955 已停）；182 禁止 web、真实 DB/AVE/真实数据集 DOM 三支仍未做。
5. **工程收拢**：Agent Team 跑批器与近期 29 个 wrapper/跑批器默认 Rust（上轮 14 + cleanup2 15）（显式 `--engine=js`/`RICHER_TOOL_ENGINE=js` 回退）；Rust-first 默认入口（`bin/richer-cli`、`bin/richer-web`，`migrationStage=M7-rust-default`）；JS 旧测试 473+2 归档 `legacy/js/test/`（`test/` 保留 23）、584 零引用 tmp 归档 `legacy/js/scripts-tmp/`；tag `legacy-js-final-20261225` 已创建（指向 `64ad10c60`，annotated tag 对象 `1d3f65347`）；JS 运行时物理迁移留待第二阶段。
6. **本轮最终验证**：Rust 全 workspace 测试与 `-D warnings` 检查、3 个保留 JS 单测结果见 §1（含任何失败/环境说明，均如实记录）。
7. **残余**：预热期 2–3min 窄阈值滞后、G2/G3/G5/`latencyTrace`、生产 SIGTERM 演练、M2 剩余 10/13 多窗、exact=0、M3 真实 `--commit`/Jev、M6 真实 DB/数据、0 字节旧 QA 文件（16 `qa-*.md` + `M0-report.md` = 17）、JS 运行时第二阶段物理迁移、5 个 strategy_loop 版本漂移旧测、perf 残余热点等——逐项见 §10。

## 1. 本轮最终验证（2026-12-25，本地隔离 worktree @ `f9f05d102`）

> 环境：macOS Darwin 24.1.0 arm64；Node `v23.4.0`；`rustc/cargo 1.100.1`；全程 `--offline`；零 DB / 零真实网络 / 零 182 访问。命令均在 `/private/tmp/rm-m7-final-docs` 执行，`source "$HOME/.cargo/env"`。未改代码/测试/fixtures。

### 1.1 Rust workspace 全量测试（`-D warnings`）

```bash
RUSTFLAGS="-D warnings" cargo test --manifest-path rust/Cargo.toml --workspace --offline --no-fail-fast
```

- **exit 0（全绿）**；**242 个 `test result` 段 = 231 `Running` targets + 11 `Doc-tests`**；**2099 passed / 0 failed / 3 ignored**（每次构建从空 target 起，约 4m45s）。
- 3 个 ignored 为设计性 bench/采样：`bench_engine_load_rows`、`bench_gzip_stream_memory_shape`、`dump_fuzz_samples`。
- **无失败、无需重跑、未观测到 loopback flake**（单次全量；macOS arm64）。
- `RUSTFLAGS="-D warnings"`：编译 0 warning、0 failure；日志另有 1 条既有 cargo manifest warning（`richer-config`：`unused dependency richer-core`，2 行输出；perf4 QA N9 已记录，不阻断测试）。测试日志临时文件 `/private/tmp/rm-m7-cargo-test.log`（已清理）。

### 1.2 `-D warnings` check

```bash
RUSTFLAGS="-D warnings" cargo check --manifest-path rust/Cargo.toml --workspace --tests --offline
```

- **exit 0**；`Finished dev profile ... in 13.93s`；**0 warning / 0 error**（11 crates 含 tests；日志 `/private/tmp/rm-m7-cargo-check.log` 已清理）。

### 1.3 保留 JS 单测

| 命令 | 结果 |
|---|---|
| `node test/_test_agent_team_rust_switch.cjs` | **PASS** — `全部通过：123 断言`（exit 0） |
| `node test/_test_recent_scripts_rust_switch.cjs` | **PASS** — `全部通过：117 断言`（exit 0）；含 D 段 `config/strategy-packs/trading-standard-v1.json` 与 JS `PACK_DEFINITION` 字节/深等一致 |
| `node test/_test_rust_parity_compare.cjs` | **PASS** — `PASS _test_rust_parity_compare`（exit 0） |

### 1.4 其他本轮只读核对

- `node scripts/rust-parity/sync-m3-tools-specsha.cjs --check`：本轮发现 1 项漂移（`rust/fixtures/analysis/wallet-profile-scoring.json` 磁盘 sha `c6c03612…` vs `docs/rust-migration/fixture-index.json` 旧 sha `e9fbb621…`，源于 `5285e9e61` 的 fixture `sourceSha256` 重录未同步索引）；PM 在 `fixture-index.json` 台账同步该条 sha256（仅文档/台账，fixture 与语义未动）后复跑输出 `OK --check：24 tools fixtures + index + fixture-index 全量 766 条目 sha256/bytes 与磁盘一致（spec sha256=9cbed7d5…）`（exit 0）。
- 本地 Rust Web（运行态，只读）：PID `21601` `richer-web --repo-root /Users/nobody1/Codes/richer-js`；`http://127.0.0.1:3010/health`、`/experiments`、`/api/experiments` 均返回 `200`；日志 `logs/web-server-rust-20261225.log`（gitignored，未入库；启动行 2026-12-25T08:38:53Z）。旧 Node web PID 44955 已不在进程表。

## 2. M0–M7 里程碑交付总览

| 里程碑 | 状态 / Gate | 主要交付 | 关键提交 / 报告 |
|---|---|---|---|
| **M0** 基座/现役面/团队/对拍框架 | **已完成 · Gate 0 approved 2026-12-24** | baseline `093732b3`（tag `rust-migration-base-20261224`）；11 crates 骨架；对拍契约/compare 工具；pointType 29 / SPT 7 / 门臂 119 / FA 键 490 / 路由 204 / JS 测试 491 初分类；agent 团队与 playbooks | `M0-report.md`、`active-surface.md`、`pointtype-arm-matrix.json`、`route-matrix.json`、`test-matrix.json`、`M0-approval.md` |
| **M1** 纯计算内核（strategy/core/fa） | **已完成 · Gate 1 approved 2026-12-25** | ConditionEvaluator（1578 cases）/StrategyEngine（564）；core 8 模块（331）+ leaves（jsnum 6008 / launch-price 228 / shared 19 / monitors 37）；FA 490 键 T4a–T4i（182 fixtures / 34,082 ops / 5,974 expects；T4d 重录 829=823+6 manual `2dc88c559`） | `d05bf52a`、`04c6d535`、`33221b3f`；报告 `gates/qa-m1-*.md` 24 份；`gate1-approval.md` |
| **M2** 回测引擎闭环 + 跑批切换 | **已完成 · Gate 2 approved 2026-12-25**（完整 M2-T9 报告仍诚实标 INCOMPLETE，残余留档接受） | BacktestEngine/TickCache/WriteBuffer/Stats/Hourly/runner/CLI/compare；M2-T9 独立覆盖 165 + T5T7-rows 9 + idscript 4 + gate-replay 2（parent 187）；182 单代表窗 5 轮对拍 + 多窗 3/13（w1/w2/smoke-30m-a）；性能 round2→round5；coverage 187 + M-B1 修 `4fe59eb09` | `16507b52d`、`42fdd4768`、`74695aead`、`4f863ab8c`、`ee150dfc1`（perf5）；`2c07483c1`（多窗 QA）；`qa-m2-*.md` 30 份；`gate2-approval.md` |
| **M3** 市场分析 + 策略迭代工具链 | **已完成 · Gate 3 approved 2026-12-25** | 7 份规格；point-type/TPA/sell-gate/buy-point/cheat/factor-checks/wallet 纯模块；tools 24 文件 / 535 ops / 180 CLI cases；真实 PostgREST 只读+写库+GMGN HTTP+specSha；182 readonly/dryrun/GMGN 只读烟测 | `4f65b1e96`、`bd3c852eb`、`66952938e`、`f38944729`、`d5ee16c9d`、`6353a0ec0`；`qa-m3-*.md` 29 份；`gate3-approval.md` |
| **M4** 采集与实时数据链路 | **已完成 · Gate 4 approved 2026-12-25** | collector-core（167 fixtures/1998 ops）、external-market（8 文件/453 cases）、生产 adapter（安全 curl / WS / RPC / watcher）；ANKR WSS 只读 30s 烟测；外盘 watcher 182 真实只读烟测 + N1 去重修复；182 生产虚拟影子（15min） | `3cdf98c5e`、`50012fd65`、`845ee3ac8`、`2bc75d544`/`7b509ba04`；`qa-m4-*.md` 12 份；`gate4-approval.md` |
| **M5** 交易引擎 / 实盘执行 | **已完成 · Gate 5 approved 2026-12-25（本轮 `gate5-approval.md`）** | 引擎 core/traders/orchestration/live、M5-T9 207、生产 adapter/CLI、bridge、SIGINT/SIGTERM、纯 Rust signer/dotenv；B1 流式 quote-map；B-LIVE-2 stats provider；B-LIVE-1/R1 非阻塞 RPC+11 名单；**生产 live 直切 Rust + 真实买卖闭环** | `ed46705a2`、`a2aa0152a`、`722a4cfd1`、`1442218bf`/`f414fd0f0`、`fee700b96`+`3b436ffff`/`085ee1212`、`f9f05d102`；`qa-m5-*.md` 23 份；`gate5-approval.md` |
| **M6** Web 后端 | **已完成 · Gate 6 approved 2026-12-25** | W1–W8 全切片（51 文件/2294 cases；route-matrix 204）；curl 安全脱敏；W4 共享 case_collection；真实二进制 loopback E2E；真实 Chrome DOM 冒烟；**本地 Web 已切 Rust** | `12e070583`、`eab098c04`、`485eea1d8`、`c5f6d5d70`；`qa-m6-*.md` 19 份；`gate6-approval.md` |
| **M7** 收尾与 JS 冻结 | **收口材料齐备 · Gate 7 待 Lead 最终复核签批**（未创建 `gate7-approval.md`） | runbook/checklist；冻结前验证 2048/0/3 + macOS flake 根因/修复；Agent Team 工具切 Rust；Rust-first 默认入口 + legacy tag；cleanup phase2（测试/tmp/日志归档）；本报告 + PM sync r10 | `dbab78d10`、`cac3c3667`、`7431100e3`、`ddd1bec54`/`64ad10c60`、`5c431359e`/`6c8f62564`、tag `legacy-js-final-20261225`（`1d3f65347`） |

Gate 状态汇总：**M0–M6 已签批（范围限定、残余留档接受）**；**M7（Gate 7）待 Lead 最终复核签批**。用户 2026-12-25 Gate 1–7 代理审批授权已记录；Gate 5 签批见 `gate5-approval.md`；Gate 7 需在此报告基础上由 Lead 最终决定（不越权代签）。

## 3. QA 报告统计与索引

- **磁盘 `docs/rust-migration/gates/qa-*.md` 共 137 份**（r9 基线 134 → +3）：**M1 24 / M2 30 / M3 29 / M4 12 / M5 23 / M6 19**。
  - r9 之后新增 3 份：`qa-m2-perf-round5-verification.md`、`qa-m5-live-r1-timing-verification.md`、`qa-m5-live-stats-provider-verification.md`。
- **0 字节历史恢复快照文件共 17 个.md**：16 份 `qa-*.md`（`qa-m1-T1-T2-verification.md`、`qa-m1-T4c-verification.md`、`qa-m1-T4e-verification.md`、`qa-m1-T4g-verification.md`、`qa-m1-T4i-verification.md`、`qa-m1-spec-review-T4c.md`、`qa-m1-spec-review-T4f.md`、`qa-m1-spec-review-core-leaves.md`、`qa-m2-first-batch-verification.md`、`qa-m3-analysis-tools-verification.md`、`qa-m3-factor-checks-verification.md`、`qa-m3-spec-review-buy-point-analysis.md`、`qa-m5-engine-core-slice-verification.md`、`qa-m5-spec-review-traders-live.md`、`qa-m5-traders-live-verification.md`、`qa-m6-web-server-core-spec-review.md`）+ `M0-report.md`。均计入 137 口径；**未删改**，待用户裁定（cleanup2 报告已留档）。
- **`gates/` 文件计数（本轮提交后）**：md **187** 份（当前磁盘 184 + 本轮新增 `m7-final-report.md`、`gate5-approval.md`、`pm-sync-20261225-r10.md`）；json **14** 份（无变化：`m2-coverage-report.json`、`m5-coverage-report.json`、M2 182 evidence、M3/M4 182 smoke evidence、M2 多窗 evidence、M5 prod shadow evidence）。
- **`ledger.qaReports` 137/137 = `test-matrix.qaReportsIndex` 137/137 = 磁盘 137**（一一对应、路径全部存在）；QA 报告原文均未改。
- 其余新增报告（非 `qa-*.md`，无独立 QA 或为审批/交付报告）：`gate{1,2,3,4,6}-approval.md`、`gate5-approval.md`、`m2-perf-round5-report.md`、`m5-live-trigger-timing-report.md`、`m5-live-zero-trigger-fix-report.md`、`m5-prod-live-cutover-prep.md`、`m5-prod-live-cutover-run-report.md`、`agent-team-rust-tools-switch-report.md`、`rust-cleanup-phase2-report.md`、`rust-first-consolidation-report.md`、`pm-sync-20261225-r9.md`、`pm-sync-20261225-r10.md`、`m7-final-report.md`。

## 4. Fixtures 与对拍矩阵

- **小 fixtures 766 文件 / 磁盘 783 = 17 meta + 766**（14 `index.json` + `backtest/fixture-index.json` + `external-market/large-manifest.json` + `engine/coverage.json`）；**12,801 fixtureCount / 42,261 ops / 116,897,907 bytes**；逐条 sha256/bytes 重算 0 错配（missing 0 / extra 0）；parent `rust/fixtures/backtest/fixture-index.json` **187** 条（T2 4 / T3 2 / T4 1 / T9 165 / T5T7-rows 9 / idscript 4 / gate-replay 2）；`tpa-sell` 5 文件/83 fixtures/860 ops（含 `tpa-active-oracle.json` 49 cases）；tools 24 文件/535 ops/180 CLI cases（specSha `9cbed7d5…`）；engine 207（188 JS-oracle + 19 rust-spec）；web w1–w8 51 文件/2294 cases；FA 182 文件/34,082 ops。
- **r10 fixture 台账修正（仅台账）**：`5285e9e61` 为 `scripts/build-wallet-profiles.cjs` Rust-dispatch wrapper 重录了 `rust/fixtures/analysis/wallet-profile-scoring.json` 的 `sourceSha256`（`a978c80f…` → `3006ad06…`；文件字节 3,286,951 不变、cases/ops 未变；导致文件 sha256 `e9fbb621…` → `c6c03612…`），但 `docs/rust-migration/fixture-index.json` 未同步，`sync-m3-tools-specsha.cjs --check` 报 1 项漂移。本轮在 `fixture-index.json` 将该条 sha256 更新为 `c6c03612…`（bytes 不变）并追加 r10 note；复跑 `--check` **OK**（全量 766 条一致）。未改 fixture 文件、`stats` 不变。
- `docs/rust-migration/divergence.json`：**56 条 = 54 accepted-lead + 2 closed-lead**（`DIV-M2-T9-KD-IDSCRIPT`、`DIV-M5-B1-ORDER`）；**无 pending**；r10 无新增/修改条目（B-LIVE-1 归因于运行时阻塞 RPC 缺陷并已修复，非 JS↔Rust 语义豁免；B-LIVE-2 为注入缺失 bug；R1 名单缺失为 parity 缺陷）。既有 accepted 全保留未降级。
- 矩阵：`pointtype-arm-matrix.json` 29 PT / 7 SPT / 119 arms / 490 keys；`route-matrix.json` 204（W 163 / U 7 / D 1 / X 33）；`m5-coverage-report.json` 207/diff=0；`m2-coverage-report.json` 187（`m2T9Count=165`；`complete=false/fullGateComplete=false/fullGateStatus=INCOMPLETE`，诚实保留）。

## 5. 性能终报（M2 回放/装载，JS vs Rust）

### 5.1 五轮演进（单代表窗口 `2026-12-23T00:00Z~2026-12-24T04:40Z`，28.67h；330,590 ticks / 17,298 tokens / 51 strategies；JS 基线 `23460660` 回放 66.432s）

| 轮次 | 提交/报告 | Rust 回放 | 相对 JS | 说明 |
|---|---|---:|---:|---|
| 初报 | `4bf7023ec` | 1132.9s | ~17× | 832 signals / 108 trades matched；exact 54723（volatile 53235 + B1 1488） |
| B1-closed + 优化 | `16507b52d` | 276.9s（full frozen） | 4.14× | B1 1488 消失；exact 53235 全 volatile；diag diff=0 |
| perf round2 | `42fdd4768` | 205.2s | ~3.1× | warm 装载 68.9s；frozen 14.0s/206.6s |
| perf round3 | `74695aead` | 126.884s | 1.91× | 装载 10.7s；flush 45.231s/62；FA/隐藏 O(N²) 修复 |
| perf round4 | `4f863ab8c` | 63.737s | 0.96× | 装载 14.769s + 预计算 4.773s；后台 flush 41 次/55.636s；LTO thin |
| **perf round5** | `ee150dfc1`（QA `4797bb05e`） | **56.066s**（base 60.185s→−6.8%） | **0.844×（快 15.6%）** | 相对 round4 0.880×（−12.0%）；诊断 diff=0；exact 53235；完整性 0/0/0 |

### 5.2 perf round5 终报（`m2-perf-round5-report.md`；独立 QA `qa-m2-perf-round5-verification.md`，`a050096b9`/合并 `4797bb05e`）

- **整窗干净 A/B**（base=`c356d661a` 现场构建 vs round5；各 2 次，`BACKTEST_TICK_CACHE_FROZEN=1`）：
  - 回放：base 60.185s（61.496/58.874）→ **r5 56.066s**（56.092/56.039，−6.8%）；JS 66.432s → **0.844×**；round4 63.737s → **0.880×**。
  - 端到端墙钟：base 79.16s → **74.44s**（−6.0%）；JS 120.9s → **快 1.62×**（Rust 0.616× JS）。
  - 进程 CPU：User 137.98s → **118.39s（−14.2%）**；Sys 9.97s → **7.58s（−23.9%）**；CPU% 181–192% → 168–169%。
  - 内存：RSS base 1.815GB → **1.709GB（−5.8%）**；round4 1.85GB。**JS 基线 RSS 未采集**（`m2-182-parity-run-report.md` §7：「RSS 未单独埋点（Node 进程峰值未采集）」），故无法给 JS RSS 对照；JS 内存数据来源仅此一条说明，无历史测量值。
  - 装载：load 9.8–12.9s；ready→start 4.8–5.0s（受 182 page cache 影响，不作为收益声明；round4 为 14.769s+4.773s）。
  - flush：非空 54 次/44,685ms、55 次/43,804ms（边界合并导致次数波动；round4 41 次/55.636s）；整窗 curl 进程从约 1,000 降到约 200（单 curl `--next` 连接复用）。
  - 30m 子窗（`12:40–13:10Z`，8,581 ticks/582 tokens）：base 4.092s → **r5 3.596s（−12.1%）**；JS 4.716s → **0.762×**（round4 4.259s → 0.844×）；User 7.79s→5.10s（−34.6%）。
- **语义/对拍证据**：base vs r5 诊断 `equal=true, diffCount=0`（perToken 52/52、signals 832/832、snapshots 3364/3364、tokenRows 15079/15079、tokenStatuses 15079/15079、trades 108/108；tradeSignalRef 216/0；30m 70/2/60/449/449/1，tradeSignalRef 4/0）；exact `diffCount=53235`（与 round4 相同 volatile 集合：随机 id/墙钟/observation；行全 matched）；stats 8 键与 metrics 15 键逐位相同；完整性三条 `0/0/0`；DB 行数 832/108/3364/15079；版本 `PT333 / CF1 / FP183 / AF3 / BPF3 / SPT8`、主包 v185、11 激活点位类型。
- **改动**：`run_curl_batch` 单 curl `--next` 连接复用（`richer-supabase/curl_transport.rs`）；写缓冲 Phase 3 signal UPDATE 分块批量首试 + 逐项原语义重试（`write_buffer.rs`/`postgrest.rs`/`prod.rs`）；有界单 `FlushWorker`（`sync_channel(1)`，合并边界不丢行）+ `FlushGateGuard` RAII；QA N3（flap P0 预计算 sentinel 命中测试）/N4（roundtrip `ord < old_min1` 回归）闭合；QA N1 前提核实（`WriteBufferStats.errors` 从未填充，同步/异步一致吞写错仅 ERROR 日志，对齐 JS）并加日志一致测试。
- **QA 结论**：**PASS（范围限定）**，B=0，N1–N8；受影响 5 crate **1236 passed / 0 failed / 2 ignored**，`-D warnings` 0，**14/14 tamper 被 committed 测试捕获**（含 N3/N4 旧盲区 mutant）；合并 HEAD `ee150dfc1` 全 workspace 曾 **2086 passed / 1 failed / 3 ignored**，唯一失败为 main 侧 `wallet_profile_scoring_parity` fixture `sourceSha256` 漂移（`7431100e3` 改 wrapper 未重录 fixture），已由 `5285e9e61` 修复（见 §4）；本轮全 workspace 验证见 §1。QA 对 182 证据做只读审计：保留 8 份 small logs/evidence/DB 行核对一致；残余 N1 原始 `/usr/bin/time` 文本/37MB 大导出/部分日志已清理、N2 报告计数口径、N3 无 hit/miss 观测、N4 并列 `w1`、N5 curl `%{exitcode}`≥7.75 与整进程错误文案、N6 `db_write_max_attempts=0`、N7 worker panic 在飞批/N8 `Shared` 批锁粒度。
- **残余瓶颈（后续路线）**：剩余 curl/TLS 进程（约 200，tokenStatus/blocked 直写/插入批仍逐条）、纯计算热点（gate prepare/snapshot ~6.6s/636、factor subset 10.8s + full 10.6s、FA process_tick 16.1s 含 wallet agg 8.5s、held/sell ~12s）、后台 flush 与主循环在 4 核争用、LTO thin+codegen-units=1 已开、PGO 未试。
- **182 清理（运维记录）**：本轮 perf 基准用的 `d5d2…` 共 15 条回测实验行保留；更早的 273 条旧回测行已按用户裁定归档删除（archive `/home/ubuntu/exp-bt-cleanup-20261225`；含 round4 `24426c80` 等行，perf5 报告据此归档 config 重建临时行）。该清理为 182 DB 运维动作，不体现在仓库提交内。

## 6. 采集/实时链路与实盘切换

### 6.1 M4 只读烟测（QA PASS 范围限定）
- **182 真实 ANKR WSS 只读**（`m4-182-ankr-readonly-smoke-report.md`）：30s 两平台 ack 正常；fourmeme 1 条 TokenPurchase / flap 201 条（TokenBought 140 / TokenSold 61）；`decode_failed=0`、`unknown_topic0=0`、字段合法率 1.0；无 RPC/传输错误、无密钥泄漏；零 DB/RPC/写。
- **外盘 watcher**（`m4-182-external-watcher-smoke-report.md`）：A 毕业票 `factory_get_pair` 8 logs / 2 price events / 4 raw swaps；B USDT/WBNB `provided_pair` 34 logs / 9 price events / 17 swaps；decode_errors 0；清理完成；N1 重复订阅修复（`open_processed` 门控）经 QA PASS（667 passed）。

### 6.2 M5 182 虚拟影子与 B1
- 15min shadow（`f7a1b16d`）：106 tokens / 0 signals / 0 trades；发现 **B1**：启动同步扫描 quote_set 3,829,691 行 ~5.5–6min、峰值 RSS 7.14GB 阻塞 pump，触发 wss-down 强重连，启动窗 6 个 fourmeme token 漏收。
- B1 修复（`7a4b7e010`/`722a4cfd1`；QA `494ef21df` PASS 范围限定；DEF-1 退避 30s→300s 修复 `a30fe590e`）：16 worker 流式 keyset 加载 + pump 有界非阻塞 drain；182 复测 3,829,980 行 / 非 BNB 705,163 / 水位 141,358,609 / **~2.3–2.9min 非阻塞** / RSS 采样 ~0.88GB / 强重连 0 / pending 801 重放 / 订阅后 fourmeme 7/7、窗口 token_create 103=54+49。残余：首轮全历史 ~2.5–3min；GAP-1/GAP-2 测试缺口。

### 6.3 首次真实 canary（FAIL）→ B-LIVE-2 / B-LIVE-1(R1) 修复
- 首次 canary（`d061a6e65`，`2cc7a481`，30min，183 币）：`factorsUpdated 7040 / debounceFired 1014` → **0 触发/0 信号/0 成交**（B-LIVE-1）；到点 stop 报 `[ERROR] 统计服务未注入`（B-LIVE-2）。同窗 183 币 JS 离线重放 0 命中；生产 06:36→07:17 约 41min 自然静默段；诊断：不能单独归因 Rust 缺陷，但活跃影子证实 Rust 实测漏触发与 1.5–4.7s 滞后。
- **B-LIVE-2**（`1442218bf`/`f414fd0f0`；QA `777355419`/`5518c2975` PASS 范围限定）：生产 `ProdStatsProvider` 注入；974 passed、6/6 tamper；182 虚拟影子 `5dec39ed` `统计已保存`×22、ERROR=0、stats 9 键非 null。
- **B-LIVE-1 / R1**（`fee700b96` + `3b436ffff`；合并 `085ee1212`；QA `0e57bcdf2`/`4234e11b6` PASS 范围限定）：根因 = collector pump 单线程同步执行多段 RPC（单次 `eth_call` ~285ms、V3 USDT 中转链 11–18 次 3–5s），刷新期间 pump 停顿数秒，窄阈值漏触发；修复 = `BackgroundRpcPool` 4 worker 异步执行 + pump poll 回收（quote SWR/Refresh、helper quote、FourMeme launch-price、resolver HTTP fallback），不改任何策略/阈值/因子语义；**R1** = live 复用回测 `init_fa_rosters` 加载 11 个 FA 名单（9 文件 + DB smartBot/sniper）+ market feed + G4 启动摘要；附带修复 `market_regime_snapshots` 整数按 JS JSON 编码（`3b436ffff`）。
  - 验证：988 passed/0 failed/0 ignored（108 测试二进制）、`-D warnings` 0、6/6 tamper；182 12min 影子 `3813b551` 与生产 JS live 同窗：7 条 BUY 全匹配（同 token/同腿，`UNMATCHED_RUST_N=0`），稳态 4 条延迟 **+12 / +15 / +222 / +562ms**、因子逐键一致（factorDiffs=[]）、门拒码一致；R1 名单全部非零（famous 7/7、smart 6/7、machine 7/7、sybil 6/7、notorious 7/7、P27 恢复触发）。
  - 残余（QA 接受/条件 GO）：启动后 ~2–3min 预热期 3 条 P26 滞后 2.85–5.35s（QuoteSet 3.83M 流式加载/回放 + 同步 `tm2_token_infos` 等冷启动开销）；G2/G3/G5 与 `latencyTrace`；helper 重试 `sleep_ms`；pump 同步 DB 写；resolver async 每请求一线程；Rust 信号无 `latencyTrace`（JS 有）。

### 6.4 生产 live 直接切换（`f9f05d102`，`m5-prod-live-cutover-run-report.md`）
- 用户授权直接替换实盘实验（同 id `a000d92c`，不新建；额度对齐）；09:01:12Z JS PID 3741395 SIGTERM 优雅停（flat，余额 0.623349686743977445 BNB）；09:01:27Z Rust 启动 PID **4001849**（二进制来自 182 隔离 worktree `/home/ubuntu/rm-live-cutover` detached `085ee1212`，release `richer-cli` sha256 `cbf51d4f6df5e3a158f6ac42c23ef96c43ef6b85d3e755e5b9235c7a5e9a1959`）；DB `started_at=09:01:33.933Z`、`status=running`。
- 启动：11 名单（351/51/41/5/213/1734/829/6/5271/0/0）、G4（v185/479f3109、11 买/40 卖腿、卡牌 true perCardBNB=0.001、12/29 类型、SPT8 7、PT333/CF1/FP183/AF3/BPF3）、FA preFilter 11 区间、持仓恢复 0；流式 quote-map **3,831,479 行 → 非BNB 705,357 / 水位 141381023**；回放 events=12；暂存重放 305 条（换算 71）全量重放。
- **首笔真实买入 09:07:40Z**：CZbunny（Flap Portal swapExactInput PCS quote 换算），**0.004 BNB = 4 卡×0.001**，out 151,188.29470986244，cardTrade 0→4，tx `0x9878b0f1…`；**首笔真实卖出 09:08:11Z**：全清 **0.006240325553433034 BNB**，cardTrade 4→0，tx `0xbcd8b773…`；回合毛收益 +0.0022403 BNB（未扣 gas）。
- 09:09:12Z 完整性 `[ERROR]=0 / 落库失败=0 / 因子门异常=0`；RSS ~763MB；无 JS 引擎并发；实验行保留（`a000d92c`、canary `2cc7a481`、影子 `5dec39ed`/`e707a813`/`3813b551`/`32760c4b`）。
- 注意：**182 主树 HEAD 仍 `3edb9f6e3`**，生产运行来自隔离 worktree `085ee1212` 的构建产物 + 上述二进制 sha；回滚路径保留（SIGTERM 4001849 → 182 主树 `node main.js start-experiment -e a000d92c… --force`；legacy tag 在）；首个 30min stats interval（约 09:31Z）在 cutover 报告时仍为待观察项，本报告未独立验证。

### 6.5 延迟测量口径与边界（诚实）
- **没有硬延迟埋点**：Rust 信号 metadata 缺 `latencyTrace`（G5）；可用的延迟证据是 182 同窗影子与 JS live 信号时间对照（稳态 +12~+562ms，预热期 +2.85~5.35s）以及生产首笔信号→成交时间线（09:07:18Z 首条信号，09:07:40Z 买入成交，09:08:11Z 卖出成交；含门拒/去抖/PCS 报价/链上回执的实际总时延，非分段延迟）。独立延迟埋点（WSS 到达→触发→决策→广播→确认）留待后续。

## 7. Web 后端（M6）与本地 Rust Web

- M6 独立 QA 链（范围限定）：W1–W8 全 PASS（51 文件/2294 cases；route-matrix 204）；web curl safety（`12e070583`；181 passed；N-1..N-8）；W4 共享 `case_collection` + W8/W6/W7 残余（`eab098c04`；642 passed；9/9 tamper）；真实二进制 loopback E2E（`485eea1d8`；`w_e2e_binary` 9；196 passed；0 生产改动）；真实 Chrome DOM 冒烟（`c5f6d5d70`；famous Rust 14/14、默认静态 13/13、signals fake PostgREST 8/8、leg-lookup fixture 6/6；Node stub 62/62；sell-gate 54/4 既有 SPT7 过期断言；`cargo test -p richer-web` 196/0/0；5/5 tamper；N-1..N-9）。
- **本地 Web 已切 Rust**（运行态，非仓库提交）：`richer-web` PID 21601 监听 `127.0.0.1:3010`（`--repo-root /Users/nobody1/Codes/richer-js`，启动 2026-12-25T08:38:53Z）；日志 `logs/web-server-rust-20261225.log`（gitignored）；旧 Node `src/web-server.js` PID 44955 已停；本轮只读实测 `/health`、`/experiments`、`/api/experiments` 均 200。`bin/richer-web` 为默认入口（`package.json web`）。
- 未做/边界：真实 Supabase/PostgREST、真实 AVE/apidance/GMGN/ANKR 端到端；真实数据集 signals DOM 三支脚本（window-ticks/trade-focus/真实 leg-lookup）；182/web 实例验收（182 禁止起 web）；W1–W8/DOM 非阻断 N 项；spec/README 的 web fixtures specSha 残余（web fixtures `825636e7…` vs 当前 `ee2b32e8…`/`96d867bf…`/`b56b34de…`）。

## 8. Agent Team / 工具切换 Rust、cleanup phase 2、Rust-first 收拢与 legacy JS

- **Agent Team 工具切换**（`7431100e3`/合并 `3b996f18f`；报告 `agent-team-rust-tools-switch-report.md`）：`run-backtests-parallel.cjs` 与 `tmp-run-backtests-serial.sh` 默认 `ENGINE=rust`（spawn `richer-cli backtest -e <id> --force`；`--engine=js`/`ENGINE=js` 回退；`RICHER_CLI_BIN`→WT release→缺失/过期自动 `cargo build --release --offline --locked`，失败 fail-loud；打印 HEAD+sha256；serial 闸门对齐 parallel `regular.active ∧ rhythm 存在`）；12 个只读/确定性工具默认 `richer-cli`（`scripts/lib/richer-tool-dispatch.cjs`）；实时 Jev/GMGN commit/写 fixtures 留 JS；新增 `_test_agent_team_rust_switch.cjs` 123 断言 + `_test_backtest_parallel_runner.cjs` 47 断言。
- **cleanup phase 2**（`5c431359e`/合并 `6c8f62564`；报告 `rust-cleanup-phase2-report.md`）：新增 15 个近期脚本 wrapper 默认 Rust（clone-experiment、backtest-token-case、case-sync、strategy deploy/derive-pack/migrate-debounce、exp-cleanup + 旧四步、exp-window、sybil/machine/copy-trade 名单工具；共 29 个 wrapper/跑批器切 Rust（上轮 14 + 本轮 15））；`config/strategy-packs/trading-standard-v1.json` 入库（Rust `strategy deploy` 输入，与 JS `PACK_DEFINITION` 字节一致；后续改包须重跑 `m3-tools-pack-snapshot.cjs`）；495 个旧 JS 测试中 **473+2 夹具 → `legacy/js/test/`（475 文件；`test/` 保留 23 + `_test_known_failures.json` + README）**；**584 零引用 tmp → `legacy/js/scripts-tmp/`**（4 个仍被引用留 `scripts/`，`scripts/tmp-*` 剩 88）；本地 `logs/experiment-web-server-2026-12-25.log` 已删、tracked `*.log`=0；`package.json` `test`→cargo workspace、新增 `test:js-legacy`、移除 `test:changed`/`sync:test-locks`；新增 `_test_recent_scripts_rust_switch.cjs` 117 断言；`cargo test -p richer-cli --lib` 13 passed、`tools_cli7` 2 passed（含快照）。
- **Rust-first 收拢 phase 1**（`ddd1bec54`/合并 `64ad10c60`；报告 `rust-first-consolidation-report.md`）：`package.json` 默认 `start`/`dev`/`experiment`/`cli`→`bin/richer-cli`、`web`→`bin/richer-web`、新增 `engine`/`backtest`/`build:rust`/`test:rust`；`bin/richer-cli`/`bin/richer-web` 薄 shell（`RICHER_*_BIN`→`CARGO_TARGET_DIR`→`rust/target`，缺失 exit 127 不回落 JS）；`richer-cli status` → `migrationStage=M7-rust-default`/`defaultLanguage=rust`/`defaultEntries`；`web` 分派 spawn `richer-web`、`collector` 说明 + exit 2；`engine.rs` 头注释/`run-engine` 拒绝文案更新；`legacy/README.md`、`legacy/js/manifest.json`、`legacy/js/d-tmp-zero-ref.txt`；顶层 `README.md`/`CLAUDE.md` 改 Rust-first；**tag `legacy-js-final-20261225` 已创建**（annotated，指向 `64ad10c60`；tag 对象 `1d3f65347`）。
- **保留 JS / 第二阶段**：182 上仍有 legacy `node src/narrative/engine/start.mjs`（Gate 0 未迁，未触碰）；JS 运行时入口物理迁移（`main.js`/`src/run-engine.js`/`src/web-server.js`/`src/narrative/**`/`src/news-monitor/**`）**未做**，清单/风险见 `rust-first-consolidation-report.md` §7 与 `legacy/README.md` §5；`tmp-round-pnl.cjs`、strategy-loop 直连 DB 脚本、`cheat-detection/replay.mjs`、`backfill-token-creates.cjs`、DOM 冒烟脚本等仍为 JS；`build-token/wallet-profiles` 默认 Rust 写库未在 182 真跑（可用 `RICHER_TOOL_ENGINE=js` 回退）。
- **已知基线失败**：5 个保留的 strategy_loop 旧测断言版本 `0.2.23` 而仓库已 `0.2.24`（`_test_strategy_loop_{ab_plan,case,gate_injury,gate_simplicity,team_bus}.cjs`；cleanup2/agent-team 报告均记录为既有，非本轮引入，待修）。

## 9. Gate 状态

| Gate | 状态 | 记录 |
|---|---|---|
| Gate 0（M0） | **approved 2026-12-24** | `M0-approval.md` |
| Gate 1（M1） | **approved 2026-12-25**（范围限定，残余留档接受） | `gate1-approval.md`（`c356d661a`） |
| Gate 2（M2） | **approved 2026-12-25**（范围限定；完整 M2-T9 残余接受） | `gate2-approval.md`（`c356d661a`） |
| Gate 3（M3） | **approved 2026-12-25**（范围限定） | `gate3-approval.md`（`c356d661a`） |
| Gate 4（M4） | **approved 2026-12-25**（范围限定） | `gate4-approval.md`（`c356d661a`） |
| Gate 5（M5） | **approved 2026-12-25（本轮）**（范围限定；真实生产 live 切换+买卖闭环后） | `gate5-approval.md` |
| Gate 6（M6） | **approved 2026-12-25**（范围限定） | `gate6-approval.md`（`c356d661a`） |
| Gate 7（M7） | **待 Lead 最终复核签批**（本报告为收口材料；**未创建 `gate7-approval.md`**） | 本报告 `m7-final-report.md` |

授权依据：用户 2026-12-25 明确代理审批（「如果你这边认为已经做到位了，就可以通过，之后发现问题再改就好」）+ 对生产 live 直接切换的明确授权（「测试通过以后，我建议直接替换实盘实验……只是注意额度要对齐」「继续推进，完成后直接切换实盘」）。

## 10. 残余清单

### 10.1 已接受/留档（按用户授权与 Gate 签批）
1. **M5 预热期 2–3min 窄阈值滞后**（启动窗口 quote-map 3.83M 流式加载/回放 + 同步 `tm2_token_infos` 等冷启动）；首笔生产成交在 quote-map 完成后，稳态正常。后续迭代可异步化 `tm2_token_infos`/`fetch_bnb_usd`/DB 写。
2. **G2/G3/G5 与 `latencyTrace`**：`txReceiptViaWss` 未接线（快轮询回执可用）；live 不写 `config.strategyResolved` 审计；`metadata.trendFactors` 键集差；Rust 信号缺 `latencyTrace`。
3. **生产 SIGTERM 演练**：Rust 单信号优雅停尚未在 182 生产进程实测（单测/隔离已覆盖）；下次维护停/回滚时演练。
4. **M2 残余**：多窗 13 目标中剩余 10 个（w3/latest-w0~w4/golden-dog-68/golden-dog-big/smoke-30m-b）未跑；`exact` 53,235 全 volatile（不追 exact=0）；perf4 QA N1 异步终态错误传播语义（round5 核实 `WriteBufferStats.errors` 从未填充、与 JS 同吞错，留档）；N3 无 hit/miss 观测、N4 并列 w1、N7 worker panic 在飞批、N8 Shared 批锁；性能残余（curl/TLS 进程、gate snapshot ~6.6s、factor build ~21s、FA process_tick ~16s、held/sell ~12s）；perf5 QA N1–N8 + `m2-coverage-report.json` 仍 `INCOMPLETE`。
5. **M3 残余**：真实 182 PostgREST `--commit` 写库/`.single()`/`case-sync` 同步路径、GMGN `--commit`/`--fetch-miss`/真实错误路径未跑；Jev 真调入口 exit 3（设计）；写库 Rust 默认未在 182 真跑；`case-sync --list` sweep PATCH 已知非零写；smokes N1–N12。
6. **M4 残余**：真实引擎+DB+外网/外盘非虚拟 shadow 由生产 live 承担（未做独立对拍）；外盘毕业持仓 25% 回撤接管未在真实毕业持仓上实测；watcher N1–N13/dedupe N1–N8、adapter R2/R3、`$jsDecimal` N2/N14、bridge 残余（preflight CLI、TickHooks Noop/live TPA、`wait_token_idle` 即时、外盘 SubAck、N11 50ms）。
7. **M5 残余**：M5 B1 GAP-1/GAP-2；M5 live TPA tick 缓冲按用户裁定不扩展；bridge 残余同上；`OQ-M5-16` OPEN；eng-* 未录族；生产 live 首轮 30min stats 写入/长期运行由后续观察（本报告未独立验证）；首次真实成交后的卖腿/毕业外盘路由/失败路径未逐一实测。
8. **M6 残余**：真实 Supabase/PostgREST、真实 AVE/apidance/GMGN/ANKR E2E；真实数据集 signals DOM 三支；182/web 验收（182 禁止 web）；W1–W8/DOM N-1..N-9 等非阻断项；spec/README web fixtures specSha 残余。
9. **0 字节旧 QA 文件 17 个**（16 `qa-*.md` + `M0-report.md`）待用户裁定是否删除（本轮未动）。
10. **JS legacy 收拢残余**：5 个 strategy_loop 旧测版本漂移（0.2.24 vs 0.2.23）；归档测试因 `__dirname/..` 假设不能原地直接跑（需 tag worktree）；40 个归档 tmp 脚本内部交叉引用保持冻结；`_test_known_failures.json` 中 58/63 指向已归档测试；`deploy-trading-strategy` 快照需随改包重生成；182 叙事 worker 仍 JS；`legacy/js/d-tmp-zero-ref.txt` 588 项中 4 个仍被引用（保留 `scripts/`）其余 584 已归档。
11. **JS 运行时物理迁移第二阶段**：`main.js`/`src/run-engine.js`/`src/web-server.js`/`src/narrative/**`/`src/news-monitor/**` 未移动（oracle/回滚/182 运行/Agent Team 依赖）；需 Gate 7 后按 `legacy/README.md` §5 步骤执行（含保留 `src/**` 至 oracle 退役、原位留弃用 shim、同步引用与 182 维护窗）。
12. **本地 Rust Web 运行态**：未做真实 DB/AVE/数据的 E2E 验收；`/api/experiments` 等 200 已实测；旧 Node 进程已停但 JS `src/web-server.js` 保留为回退/oracle；182 禁止 web。

### 10.2 后续可做（非阻塞）
- M2 剩余多窗目标、性能纯计算热点（gate/FA typed 化/快照复用/连接池）、`exact=0`（如需）。M3 真实写库/Jev 收口。M5 预热期异步化 + G2/G3/G5/`latencyTrace` + SIGTERM 生产演练。M6 真实 DB/数据 DOM 三支。legacy phase 2 物理迁移 + 5 个旧测版本断言修复。fixture specSha 残余（backtest index/engine/web）清理。

## 11. 证据来源、局限与未做事项

- 本轮只运行：Rust workspace 测试/check（§1）、3 个保留 JS 单测、只读 fixture/JSON/specSha 校验、本地 web 只读 HTTP/进程查看；**未访问 182、未做 DB 写、未跑回测/实验/Jev、未删任何文件/实验行**。
- 所有 182/生产 live 事实（切换时间线、买卖 tx、名单计数、quote-map 行数、影子/ canary 数据）来自仓库内已合入的报告与 QA 报告原文；本轮未登录 182 复核。`d5d2` 15 回测行保留 / 273 旧行归档删除为运维记录，无仓库提交佐证。
- 本轮发现的唯一台账偏差：`fixture-index.json` 中 `wallet-profile-scoring.json` sha 未随 `5285e9e61` 重录同步（已在 `fixture-index.json` 台账修正并复跑 `--check` OK）。
- JS 基线 RSS 未采集（仅 Rust RSS 有意义对照）；JS 66.432s / 120.9s / 4.716s 为历史报告引用值（未重跑）；perf5 QA 对 182 证据为摘要级审计（原始 time/大导出已清理）。
- 0 字节文件、历史 QA 原文、旧 r7/r8/r9 附录均保留未改；历史报告中的“待签/未开始”表述保持为当时快照，最新状态以本报告与 README 顶部为准。

## 12. 本轮变更文件与提交

- 事实基线 `main` = `f9f05d102`（r9 基线 `4f80f561a` 之后合入：`c356d661a` Gate 1/2/3/4/6 审批、`f414fd0f0` B-LIVE-2 修复+报告、`5518c2975` B-LIVE-2 QA、`26638637b` cutover prep、`3b996f18f` Agent Team Rust 切换、`64ad10c60` Rust-first 收拢、`ee150dfc1` perf5、`4797bb05e` perf5 QA、`5285e9e61` wallet fixture 重录、`085ee1212` R1/时序修复、`4234e11b6` R1 QA、`6c8f62564` cleanup phase2、`f9f05d102` 生产 live 切换报告；r9 报告 `777f0cd34`/合并 `1ac9f1ea0`；报告 `6999aa94b` 等）。
- 本轮分支 `docs/m7-final-r10`（worktree `/private/tmp/rm-m7-final-docs`）改动：
  - 新增：`docs/rust-migration/gates/m7-final-report.md`、`docs/rust-migration/gates/gate5-approval.md`、`docs/rust-migration/gates/pm-sync-20261225-r10.md`。
  - 修改：`docs/rust-migration/README.md`、`docs/rust-migration/ledger.json`、`docs/rust-migration/test-matrix.json`、`docs/rust-migration/fixture-index.json`（仅钱包画像 fixture sha 台账同步 + r10 note）。
  - 未改：代码/JS/策略/DDL/fixtures/spec/QA 原文/`m2-coverage-report.json`/`divergence.json`。
- 提交：`docs(rust-migration): M7 final report + Gate 5 approval + PM sync r10`（带 `Co-Authored-By: Claude Code <noreply@anthropic.com>`；**未 push、未合 main**）。
