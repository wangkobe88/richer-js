# M3 工具链规格：现行高频离线 / 策略迭代 CLI

- 任务：`rm-js-archaeologist`（M3 tools spec）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3；分类器 `bsc-v3`；Jev 题集 D3.81 / AF1 / BP69；grade `G24`
- 对应台账：`docs/rust-migration/ledger.json` → `tools.cli`（M2/M3，`richer-cli`，当前 `js` 仅列 `run-backtests-parallel.cjs` / `cheat-detection/run.mjs` / `buy-point/*` / `exp-cleanup.cjs`，本 spec 扩为完整现行工具面清单）
- 对应 `test-matrix.json`：`cheat_detection_lib`、`buy_point_lib`、`golden_dog_miss`、`build_token_profiles`、`daily_parse_summary`、`wallet_profile_builder`、`participant_profile`、`cheat_shadow_judge`、`clone_experiment`、`exp_cleanup_tool`、`round_pnl`、`sell_debounce_leg_config`、`unknown_factor_reject`、`strategy_library_validate_legs`、`strategy_pack`、`case_collections_service`、`backtest_token_filter`（均 `pending-triage`；`round_pnl` 归 M2-spec）
- 约束：本 spec 只读取源码/既有单测，运行了零 DB 零网络探针；不改任何 JS/Rust/其它 docs；不 commit。
- 修订：**v6（2026-12-25）** QA B1 闭合：`daily_parse` 写入行 `source=offline,\s*([^）]+)` 按 raw 非空→JS trim 语义（仅空白/换行/BOM/U+2028/2029/CR 可匹配得 `""`；零字符不匹配），补 fixture/单测与 spec 措辞；**v5（2026-12-25）** M3-T13 交付：`richer-analysis::copy_scan` + `richer-cli::scan_copy`（`scan-copy-trade-clusters`）、`build-sybil-clusters`/`build-machine-wallets-roster` 缺口对齐（写盘不建目录/prev version `+` 语义/prev lower）、`daily_parse` JS 正则边界语义、`copy_scan_pure`/`scan_copy_trade_clusters_cli`/`build_sybil_clusters_cli`/`build_machine_wallets_roster_cli` fixtures 与 `roster_pure` N7/N8 补测；**v4（2026-12-25）** 按 QA M3 tools batch3 复验（`docs/rust-migration/gates/qa-m3-tools-batch3-verification.md`）闭合 B1（`--match`/legacy 正则安全子集 + 不支持构造 fail-fast）、B2（sybil note 逐字）、B3（进程探针 fail-closed）；按 batch3 reverify 复验修正 B1 字符类 `/i` 为 JS 非 `u` Canonicalize 成员判定（`σ/ς/Σ`、`ß≠ẞ`、`ǅ/ǆ/Ǆ` 等）与 N2 `index.json` 登记；按 batch3 reverify2 将非 ASCII Canonicalize 钉死到 Node v23.4.0 / V8 12.9（Unicode 16.0）显式表（全 BMP 穷举 0 diff，不随 rustc Unicode 表漂移）；**v3（2026-12-24）** 按 QA r2 复验（`docs/rust-migration/gates/qa-m3-spec-review-analysis-tools.md` §7，commit `d294c211`）闭合 R1–R4 + 非阻塞；**v2** 闭合 B1–B12 与 Lead 裁定（OQ-1/OQ-3/OQ-4）；B2/B12 例外修订 Lead 正式签字（2026-12-24，commit `ce54a2c8`，DIV-M3-TOOLS-001/002）；闭合项见 §8；新 sha256 由交付回执登记。
- 本机探针环境：Node v23.4.0 / macOS Darwin / `TZ=UTC` 对拍口径（与 M2 配套 spec 一致）。

### 0.1 权威边界（先读，防重复/冲突）

| 资产 | 实现权威 | 本 spec 的职责 |
|---|---|---|
| `scripts/run-backtests-parallel.cjs`、`scripts/tmp-run-backtests-serial.sh`、`scripts/tmp-check-running-backtest.cjs`、`scripts/lib/backtest-parallel-plan.cjs` | **M2 配套 spec** `specs/richer-backtest/tick-cache-writebuffer-stats.md`（§R1–R5） | 只登记为 M2 工具、不重定义 |
| `scripts/tmp-round-pnl.cjs` 纯函数 `attributeRounds` + CLI、`ExperimentStatsService` 统计 | **M2 配套 spec** §4.2 / §ST1–ST2 | §9 只补 CLI 入口/与 exp-cleanup 的派生产物契约，冲突时以 M2 spec 为准 |
| `src/market-analysis/{cheat-*,buy-point-*,factor-pre-buy-check,factor-responders,participant-profile}` 算法本体 | **M3 analysis specs**（`cheat-grade.md` / `market-snapshots.md` 等，待产出）+ 已落盘 core leaves | 只规定工具如何调用/组合它们与 CLI 输出 schema |
| `src/services/{wallet-profile-builder,low-level-bad-action,good-action,tiny-level-bad-action}` | **M3 analysis spec**（TPA 离线画像）；本 spec 记录其被 CLI 消费的接口与参数 |
| `scripts/shared/token-classifier.js`、`classifier-constants.js`、`scripts/buy-point/*/lib.mjs`、`scripts/cheat-detection/lib.mjs`、`scripts/golden-dog-miss/lib.mjs` | **本 spec**（脚本侧纯模块，无其它权威 spec） | 完整逐函数契约 |
| `src/web/services/{StrategyLibraryService,CaseCollectionService,ExperimentStatsService}`、`ExperimentFactory`、`web` 静态 JS | M6 `richer-web`（`ExperimentStatsService` 已由 M2 先落纯统计） | 明确 M3 CLI 对它们的依赖面与建议拆点（见 §3、§5） |
| Jev v1 题集 / `JevClient` / 叙事引擎 | **不迁**（active-surface Gate 0 裁定） | 规定 Jev 依赖边界与 stub/重放策略（见 §0.3） |

### 0.2 工具清单（本 spec 覆盖）

“切片”为建议编号（§4 给依赖序）：

| ID | 工具（路径） | 行数 | 角色 | 目标 crate / 子命令 | 切片 |
|---|---|---:|---|---|---|
| T1 | `scripts/cheat-detection/run.mjs` + `lib.mjs` + `replay.mjs` | 584 + 151 + 148 | 作弊盘回归集（as-of 锚截窗、fixtures 维护、归档/重放观测） | `richer-cli cheat-regression`（+ `richer-analysis`） | M3-T1 |
| T2 | `scripts/buy-point/{build-set.mjs,lib.mjs,mine-ladder.mjs,run.mjs,build-set-signals.cjs}` | 602 + 232 + 110 + 222 + 126 | 买入点位测试集构建 / FA 重放挖掘 / 点位重析 / 信号叠画标记 | `richer-cli buy-point`（+ `richer-fa`/`richer-strategy`/`richer-analysis`） | M3-T2 |
| T3 | `scripts/golden-dog-miss/run.mjs` + `lib.mjs` | 492 + 278 | 金狗漏买定位（圈金狗 + A/B/C/D 分桶 + 可选 FA 深挖） | `richer-cli golden-dog-miss`（+ `richer-analysis`） | M3-T3 |
| T4 | `scripts/scan-unknown-factor-conditions.cjs` | 124 | 存量条件未知因子扫描（条件校验三防线之一） | `richer-cli scan-unknown-factors`（+ `richer-analysis`） | M3-T4 |
| T5 | `scripts/build-token-profiles.cjs`（+ 共享 `scripts/shared/token-classifier.js` / `classifier-constants.js`） | 315 + 710 + 77 | 离线批量代币分类 → `token_profiles`（daily step3） | `richer-cli build-token-profiles`（纯分类归 `richer-analysis`） | M3-T5 |
| T6 | `scripts/build-wallet-profiles.cjs`（+ `wallet-profiles/lib/*`、`wallet-profile-builder` / 三特性） | 362 + 453 + 395+147+129+48 | 离线高频钱包画像 → `wallet_offline_profiles`（daily step4） | `richer-cli build-wallet-profiles`（纯画像归 `richer-analysis`） | M3-T6 |
| T7 | `scripts/build-gmgn-wallet-profiles.cjs` + `scripts/gmgn-token-forensics.cjs` | 270 + 169 | GMGN 钱包画像回填 / 单票参与者画像复盘 | `richer-cli gmgn-wallet-profiles` / `gmgn-token-forensics`（GMGN HTTP 客户端 + `participant-profile`） | M3-T7 |
| T8 | `scripts/tmp-round-pnl.cjs`、`scripts/tmp-noconv-tokens.cjs` | 186 + 79 | 回合口径盈亏归因 / 宽匹配逐票明细（exp-cleanup 派生数据源） | M2 spec（前者）；`richer-cli`（后者，纯归因复用 `richer-backtest`） | M3-T11（前者 M2-T7） |
| T9 | `scripts/sync-case-collection.cjs` | 108 | Case 集合同步 CLI（复用 `CaseCollectionService`） | `richer-cli case-sync`（+ 共享 CaseCollection core） | M3-T9 |
| T10 | `scripts/deploy-trading-strategy.cjs`、`deploy-factor-generation-pack.cjs`、`migrate-sell-debounce-legs.cjs`、`clone-experiment.cjs`、`tmp-mm-set-window.cjs`、`tmp-noconv-exptypes.cjs` | 982+165+206+665+41+29 | 策略包部署 / 因子代派生 / 卖腿去抖迁移 / 实验克隆 / 窗口改写 / 激活表核对 | `richer-cli strategy|clone|exp-window|exp-types`（+ `richer-analysis` 校验） | M3-T8 |
| T11 | `scripts/backtest-token-case.cjs` | 289 | 单 token 门链回测（create / run / report） | `richer-cli backtest-token-case`（+ `richer-backtest`/`ExperimentFactory`） | M3-T10 |
| T12 | `scripts/exp-cleanup.cjs` + 旧四步 `exp-cleanup-{list,archive,delete,readback}.cjs` | 516 + 65+33+98+52 | 回测实验归档/派生产出/级联删除/回读 | `richer-cli exp-cleanup`（破坏性写库；依赖 T8 派生工具） | M3-T11 |
| T13 | 关联 daily/名单维护：`scan-copy-trade-clusters.cjs`、`build-sybil-clusters.cjs`、`build-machine-wallets-roster.cjs`、`scripts/daily-model-update/{run-daily.js,lib/parse.js,steps/*}` | 335+267+84+124+136+… | daily step5 sybil 名单 / 机器名单 / cron 编排 / stdout 协议解析 | `richer-cli {scan-copy-trade-clusters,build-sybil-clusters,build-machine-wallets-roster,daily-parse}`（+ `richer-analysis::{copy_scan,roster}`；run-daily 编排不迁见 OQ-7） | M3-T13 |
| T14 | 现役浏览器冒烟 6 件：`scripts/tmp-signals-{five-layer,sell-gate,trade-focus,window-ticks}-smoke.cjs`、`tmp-signals-leg-lookup-realdom.cjs`、`tmp-famous-group-tooltip-realdom.cjs`（同族 `tmp-signals-gmgn-prebuy-smoke.cjs`、`tmp-trader-detail-realdom.cjs` 在场） | 6 件（见 §0.3） | 页面渲染/真实 DOM 回归（当前 CLAUDE.md 强制改 signals/famous 页时必跑） | 归 **M6 Web 静态页回归**（`richer-web` 静态资产测试，不属 M3 离线 CLI） | M6（例外，非一次性） |
| T15 | `scripts/backfill-token-creates.cjs` | — | T426 显式块区间 `TokenCreate` 回填（`wss_events kind='token_create'`，`--from-block/--to-block/--platforms/--dry`） | 归 **M4 采集**（`richer-collector::token_create_backfill` + `richer-cli` 子命令） | M4（例外，非一次性） |

### 0.3 排除清单与理由（Gate 0 已裁定）

- **历史一次性研究脚本**：`scripts/` 下文件名以 `tmp-` 开头的**全部文件共 1078 个**，其中真正的 JS 家族脚本（`.cjs/.mjs/.js/.sh`）**1073 个** + `.py` 1 个；另有 **4 个非脚本文件**（`scripts/cheat-detection/data/tmp-{g9-tickets,coop-buy-stats,g8-baseline-grades}.json` ×3、`scripts/cheat-detection/tmp-v100-review-set.txt`）。目录分布：顶层 `scripts/` **670**（669 JS 家族 + 1 `.py` `tmp-t265c-trace-cuts.py`）、`scripts/cheat-detection/` 顶层 **243**（242 JS 家族 + 1 `.txt`）、`scripts/buy-point/` 顶层 **158**（全 JS 家族）、其它目录 **7**（`scripts/gmgn-kol/tmp-{smartmoney-accumulate,xiaosi-detail,smartmoney-probe}.cjs`、`scripts/mm-gate-audit/tmp-x26-trades-dump.cjs` + 上述 `cheat-detection/data/*.json` ×3）。除下列现役例外外，属一次性诊断/调参/回测探索留档，**不迁**（active-surface §2 已确认）；保留 JS 参考。
- **命中 `tmp-` 命名但属现役 runbook/被现役工具依赖，列入迁移例外**：
  - M3 工具面：`scripts/tmp-round-pnl.cjs`（M2 spec 纯+CLI，exp-cleanup 派生导出依赖）、`scripts/tmp-noconv-tokens.cjs`（exp-cleanup 派生导出依赖）、`scripts/tmp-mm-set-window.cjs`（strategy-loop A3 窗口建行流程、CLAUDE.md 常用命令）、`scripts/tmp-noconv-exptypes.cjs`（点位类型激活表核对，CLAUDE.md 红线 15/对拍口径）。在 T8/T10/T12 覆盖。
  - **M6 页面前端回归（现役）**：`scripts/tmp-signals-five-layer-smoke.cjs`、`tmp-signals-sell-gate-smoke.cjs`、`tmp-signals-trade-focus-smoke.cjs`、`tmp-signals-window-ticks-smoke.cjs`、`tmp-signals-leg-lookup-realdom.cjs`、`tmp-famous-group-tooltip-realdom.cjs`（CLAUDE.md 单测段与 signals/famous 页改动必跑清单；多为零 DB DOM/canvas 冒烟；归 M6 静态页回归，**不得随一次性 tmp 一刀切不迁**）；同族在场 `tmp-signals-gmgn-prebuy-smoke.cjs`、`tmp-trader-detail-realdom.cjs` 按是否被现役 runbook 点名纳入 M6 复核。见 T14。
  - **M4 采集回填（现行运维命令）**：`scripts/backfill-token-creates.cjs`（CLAUDE.md T426 命令：`--from-block <n> --to-block <n> [--platforms fourmeme,flap] [--dry]`；只写 `wss_events kind='token_create'`，依赖 `src/collectors/token-create-backfill.js` 与 fourmeme/flap collector 解码；归 M4 `richer-collector` + `richer-cli` 子命令，**不属一次性回填排除**）。见 T15。
  - M2 覆盖例外（见 §0.1）：`tmp-check-running-backtest.cjs` / `tmp-run-backtests-serial.sh`。
- **叙事 / Jev v1 回归工具**：`scripts/narrative/**`（`case-regression/run.mjs`、`build-sample.mjs`、`run-sample.mjs`、`reanalyze-tokens.mjs`、`invalidate-*-window.cjs` 等）——叙事引擎与 Jev v1 不迁（active-surface §2）。
- **gang 平台脚本**：`create-gang-live-v1.cjs`、`deploy-gang-live-strategies.cjs`、`dryrun-gang-wss.cjs` 等——gang 全子空间否证，不迁。
- **历史策略批量改写 / 旧部署脚本**：`bump-*.cjs`、`create-v*.cjs`、`deploy-*-arm.cjs`、`deploy-entry-small-sell-bundle-pack.cjs`、退役的 `deploy-signal-source-strategies.cjs` 等——一次性策略版本操作或已被 `deploy-trading-strategy.cjs` 取代。
- **一次性回填/数据修复/实验脚本**：`backfill-*.cjs`、`migrate-jg6-token-meta.cjs`、`clone-backtest*.cjs`、`compare-case-backtests.cjs`、`create-case-compare-backtests.cjs`、`replay-observation-factors.cjs`、`mcap-floor-sell-replay.cjs`、`fit-launch-price.cjs`、`eval-*.cjs`、`fetch-followers-*.cjs`、`check-gmgn-trenches-coverage.cjs` 等——非现行高频 runbook 入口；方法已沉淀到单测/新工具或仅历史留档。
- **dryrun 调试脚本**：`dryrun-*.js`、`scripts/_tmp_*`——历史调试工具。
- **M2 已覆盖的跑批入口**：`run-backtests-parallel.cjs` / `tmp-run-backtests-serial.sh` / `tmp-check-running-backtest.cjs` / `lib/backtest-parallel-plan.cjs`——归 M2 配套 spec，不重复迁入 M3 工具面（但 M3 `backtest-token-case --run` 需与之对齐启动契约，见 §2.11）。
- **M6 Web / cron 编排边界**：`src/web/services/*` 的 HTTP 路由/页面胶水归 M6；其中共享 core（`CaseCollectionService` 同步核心、StrategyLibrary 版本化仓库）按 Lead 判决定性归 `richer-analysis` 供 CLI 与 web 共用（见 §3.1/§3.2）；`scripts/daily-model-update/run-daily.js` 的 cron 断点编排 + `model_iteration_metrics` 写库 + 自动 git commit/push 建议随 M6/运维决策（本 spec 只锁它的子进程 stdout 协议 `lib/parse.js`，因 `build-token-profiles` / `build-wallet-profiles` 输出必须对齐）。

---

## 1. 全局契约（所有工具共用）

### 1.1 DB / 环境 / 红线

1. **service key**：除特别说明外，所有工具经 `src/services/dbManager.js` 的 `dbManager.getClient()` 取 Supabase 客户端；键优先级 `process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_ANON_KEY`（`dbManager.js:62-94`），默认超时 72s（`AbortController`）。`SUPABASE_ANON_KEY` 对 `wss_price_ticks`/`wss_events`/`strategy_library` 被 RLS 静默过滤为空——任何远程脚本/路由一律 service key（CLAUDE 红线 3）。
2. **env 加载**：`dbManager.js` 顶层 `dotenv.config({path:'./config/.env'})`（依赖 cwd=仓库根）；`exp-cleanup*`/`tmp-mm-set-window` 支持 `RJ_ROOT` 绝对路径加载 `config/.env`；`golden-dog-miss`、`exp-cleanup` 等另显式绝对路径加载；历史脚本有的依赖 cwd。Rust CLI 统一读 `RJ_ROOT`（缺省 cwd）下 `config/.env`，并支持进程环境覆盖。
3. **182 约束**（红线 9/15/16）：重查询（全表/大窗/多票/回测/写库）只在 182 跑；本地只做 `--list`/`--dry`/help/单行小读（本地 VPN 直连 Supabase 必超时）。在 182 上做部署/回测/抽取前必须硬断言 HEAD=目标提交并在工作树内打印/断言相关版本；主树 cron 06:30/22:30 自动 pull（起实验前核对 HEAD）。
4. **PostgREST 批量/分页陷阱**：
   - 服务端 max-rows = 1000：`.limit(4000)` 会静默截成 1000；翻全必须 `.range(off, off+999)` 分页循环（`build-set.mjs` `fetchAllPaged`、`golden-dog-miss` `paginate`、`exp-cleanup` `fetchAllExperiments`）。**已知 JS 缺口**：`scan-unknown-factor-conditions.cjs` 对 `experiments`/`strategy_library` 全表 `.select` 无分页（>1000 行静默截断）；`golden-dog-miss` 的 `fetchTokenCreates`/`fetchGraduations` 按 200 token 批 `.in` + `order(block_time)` 无 `.range` 分页（单批 >1000 行截断）；`tmp-round-pnl` signals keyset 缺 id（见 §2.8/§5）。Rust 按 §2.3/§2.4/§5 的定型默认处理（分页/≤100）；Lead 2026-12-24 已批准（commit `ce54a2c8`），登记 `DIV-M3-TOOLS-002`（DIV-M3-TOOLS-001 为 B2 ladder schema）。
   - `.in()` 地址批通用红线 ≤100（URL 8KB）；**JS 例外**：`golden-dog-miss` 三处 `.in('token_address', batch)` 用 `BATCH=200`（约 8.6KB 接近上限，见 §2.3.2/§5 B12）——Rust 默认改 ≤100 并分页，Lead 已批准（commit `ce54a2c8`），登记 `DIV-M3-TOOLS-002`；对 uuid 删除批 ≤400（1000≈40KB HTTP 400）；`experiment_tokens` 膨胀后 `.in(50)` count 会超 8s statement_timeout，读回用 10（`exp-cleanup-readback.cjs` 头注 / `exp-cleanup.cjs` readback）。
   - 大表查询必须带 `experiment_id`/`token_address` 等值前缀；`wss_price_ticks` 不得用 `ORDER BY id` 大扫描（除 keyset 分页形状）；`platform` 不得多值 `.in`（单值 `.eq` 循环）。
   - **链上真序**：凡需要块内顺序，必须按 `(block_number, log_index)`（必要时再 `ts`/`id` 稳定）排序；`sort(id)` 是前视（bigserial 分配序≠提交序）。
   - 时间语义：JSON ISO 字符串直接 `Date.parse`/`new Date`；分类器/事件时间用链上 `block_time`，不用墙钟（`build-wallet-profiles --days` 例外用 `Date.now()`）；`build-token-profiles --days` 锚定 `wss_price_ticks` 最大 id 行 `block_time`。
5. **文件写入**：JSON 配置/产物用 `writeFileSync(tmp)` + `renameSync` 原子写（cheat fixtures、buy-point sets/ticks）；`excluded-fast-graduation.json`/`golden-dogs.*` 普通写（data/ 忽略）；归档目录写 `cleanup.log` 追加、清单/归档 `writeFileSync`；`exp-cleanup` `derived-data.tar.gz` 用系统 `tar`；备份 `logs/sell-debounce-migration-*.json`。
6. **stdout 是协议**：`build-token-profiles.cjs` / `build-wallet-profiles.cjs` 若干 `console.log` 行被 `scripts/daily-model-update/lib/parse.js` 正则逐行锚定（见 §2.5 / §2.6 / §2.13.4）。改格式必须同步 `parse.js` + `test/_test_daily_parse_summary.cjs` fixture；协议漂移时 metrics 静默 null（step4/5 核心字段 null 会显式 throw）。Rust 输出必须**逐字同形**。
7. **退出码约定（逐个工具见各节）**：通用 `0=成功`；`2=用法/校验错误`（cheat runner/BP runner 同款）或 `1=用法/致命`（各脚本不一致，须逐工具复刻）；`--dry`/`--list` 成功返回 0；写库工具校验失败/拒写返回非 0（具体码见表 §6.2）。
8. **时间/数值对拍**：JS `Number`/`toFixed`/`Math.round`/`JSON.stringify` 语义由 `richer-core::jsnum` 提供；排序 tie-break 一律按源码（`localeCompare` 仅出现在 UUID 比较点，按码点序固定，见 M2 spec §4.1）；对象键序无关比较仅在“SKIP 判定”时按有序键归一化（`deploy-*` 的 `sortKeys`）。
9. **.gitignore 落点**（迁移对拍不要污染 git）：
   - 跟踪：`scripts/cheat-detection/fixtures.json`、`scripts/cheat-detection/data/**`（`.gitignore` 有 `!scripts/cheat-detection/data/**` 反忽略）、`scripts/buy-point/sets/*.json`（非 `-ticks`）、`scripts/buy-point/data/*.json`、`config/rosters/*.json`。
   - 忽略：`scripts/buy-point/sets/*-ticks/`、仓库根 `data/**`（含 `golden-dog-miss/data`、`data/tick-cache`、`data/offline-cache`）。

### 1.2 Jev/LLM 边界（**Lead 裁定已闭合 OQ-1**，2026-12-24）

- 现役策略包 `modules = {factorCheck:'v1', cheatCheck:'v2', actFrontGate:'v2', buyPointCheck:'v2', pointType:'v1'}`；三门 v2 由 `src/market-analysis/factor-responders.js` 纯函数出结论（CF1/AF3/BPF3），**不调 Jev**。
- **Lead 裁定（已锁死）**：Rust 工具**不迁任何 LLM/Jev 实时调用**；只实现 **v2 确定性路径 + `--dry` + `answersRaw` 重放**（等价 `replay.mjs`）。遇必须实时调 Jev/LLM 的入口，Rust CLI **当场显式报错退出（exit 3）、不访问网络、不写库/文件、不伪造答案**；**Rust CLI 契约与实现不含 JS sidecar 调用**（过渡期人工使用 JS 原入口属运维动作，不构成 Rust 的默认路径或接口契约）。
- **统一错误语义**：`UNSUPPORTED_LIVE_LLM`，stderr 一行
  `UNSUPPORTED_LIVE_LLM: <subcommand/mode> 需要实时 Jev/LLM；Rust CLI 仅支持 v2 确定性路径 + --dry + answersRaw 重放（Gate 0 不迁 Jev）`
  并 `exit 3`（在该入口任何 DB 查询/写文件/网络前拒绝）。
- **逐工具/模式行为矩阵（无实时 Jev）**：

| 工具 / 入口 | JS 现状 | Rust 行为 |
|---|---|---|
| `cheat-regression --list` | 只读 fixtures，无 Jev | ✅ 支持（同 JS，0/2） |
| `cheat-regression`（run 模式）`--dry` | 组装 snapshot/state/grade/shadow；不调 Jev；**成功不写 cd-run 存档**（仅某案异常进 catch 才写 error 行 + `dry:true` 存档） | ✅ 支持（逐位复刻 dry 存档语义） |
| `cheat-regression`（run 模式）非 dry | 逐案真调 `JevClient.ask`（label `cheat-regression`） | ❌ `UNSUPPORTED_LIVE_LLM` exit 3（Rust CLI 无实时/`--add` 入口；固定 answers 由 `replay` 子命令重放已录存档） |
| `cheat-regression --replay <archive>`（原 `replay.mjs`） | 读 archive `answersRaw` 重跑 `buildObservation` 分布 | ✅ 支持（确定性，无 Jev） |
| `cheat-regression --add <addr>`（含 `--add --dry`） | 源码无条件真调 Jev（`--add --dry` 只跳过写 fixtures，**仍烧 Jev**） | ❌ `UNSUPPORTED_LIVE_LLM` exit 3（`--add` 空值也须先校验为用法 exit 2，不得静默跑全量 run） |
| `cheat-regression --experiment <id> --dry` | 拉 ticks/meta + snapshot/state，不调 Jev，写 baseline 存档 | ✅ 支持（DB 只读 + 本地存档） |
| `cheat-regression --experiment <id>` 非 dry | 逐票真调 Jev（label `cheat-experiment-baseline`），可收录 fixtures | ❌ `UNSUPPORTED_LIVE_LLM` exit 3（不改 fixtures/不写存档） |
| `cheat-regression --update-expect <id>` | 读最近 cd-run 存档 `interp`，无 Jev（baseline 无 caseId 不可命中，见 §2.1.4） | ✅ 支持（行为同 JS；无可用存档 exit 1） |
| `buy-point run --dry` | 快照/state/FP47 代码因子/结局统计，不调 Jev，写 `data/bp-run-<ts>.json`（`dry:true`） | ✅ 支持 |
| `buy-point run` 非 dry | 逐点真调 Jev（label `buy-point-<pointId>`） | ❌ `UNSUPPORTED_LIVE_LLM` exit 3（不写 prompts/archive） |
| `buy-point build-set/build-set-signals/mine-ladder`、`golden-dog-miss`、`scan-unknown`、`build-token-profiles`、`build-wallet-profiles`、`gmgn-*`、`sync-case-collection`、`deploy-*`、`migrate-*`、`clone-experiment`、`backtest-token-case`、`exp-cleanup`、`tmp-*` 例外 | 全部确定性（无 Jev） | ✅ 支持（各自 §2 契约） |

- D3.5 观测题（`cheat-result-mapper.js`）与 BP 维度题（`buy-point-result-mapper.js`）本体照常迁移（用于 `answersRaw` 重放与 `--dry` 结果组装）；只是不实现产生新答案的 LLM 调用。
- 测试/对拍一律用固定 `answersRaw` fixture（`scripts/cheat-detection/data/*.json`、`replay.mjs` 存档），不联网。
- **JS 侧记留**：JS `--add --dry` 仍调 Jev 是现状 quirk（§5 OQ-5）；Rust 按 Lead 裁定直接拒绝，不复制网络调用。

---

## 2. 逐工具契约

### 2.1 T1 作弊盘回归集：`scripts/cheat-detection/{run.mjs,lib.mjs,replay.mjs}`

#### 2.1.1 文件与职责
- `lib.mjs`（151 行）：零 DB 零网络纯函数——fixtures schema 校验、观测透传、`buildCase`、`updateExpect`、`anchorCountAt`。
- `run.mjs`（584 行，182 跑）：主 runner（`--list` 本地可跑）；同源复用 `src/market-analysis/cheat-snapshot.js`(`buildSnapshotFromRows`)、`cheat-state-builder.js`(`buildCheatState`)、`cheat-result-mapper.js`(`buildObservation`)、`cheat-grade.js`(`gradeObservation`, `CHEAT_GRADE_RULES_VERSION`)、`cheat-shadow-judge.js`(`judgeCodeLevels`)。
- `replay.mjs`（148 行，零 DB 零网络）：对已跑存档 `answersRaw` 重跑当前 mapper/grade 观测组装（零 Jev 配额），输出分布/明细。
- 当前 fixture：`scripts/cheat-detection/fixtures.json` 366 案（`--list` 实测 366；最后 CD425）；`fixtures/zeroday-66.json` 真实 66 tick 固定夹具；`data/` 存档历史（tracked）。

#### 2.1.2 fixtures schema（`loadAndValidateFixtures`）
`doc.cases` 非空数组；每条必填/校验：
- `caseId` 匹配 `/^CD\d+$/` 且唯一；`addr` 匹配 `/^0x[0-9a-fA-F]{40}$/`；**代币×点位唯一**：`${addr.toLowerCase()}#${anchor.tickCount}` 不得重复（同 addr 不同 anchor = 不同案）。
- `anchor.tickCount` 正整数必填（as-of 防全史马后炮）；`anchor.capped` 可选 true。
- `expect.verdict` 若在，须 ∈ `VERDICTS = {cheat, unhealthy, healthy, strongbacked, unclear}`；`expect.patternsIncludes` 若非空数组须为非空 `PATTERNS = {dev_self_trade, same_block_burst, equal_amount_split, rapid_churn, wash_pump, quota_ladder, slow_coordinated_accumulation, none_apparent}` 子集；`expect.cheatProbGte` 若在须 finite ∈ [0,10]；三者至少一个在场。
- `expectSince` 与 `expectBecause` 均必填字符串。
- 校验失败 `run.mjs` exit 2；`replay.mjs` exit 2。`--add`/`--experiment` 写回前重校验，失败 exit 1 不写。

#### 2.1.3 核心函数（`lib.mjs`）
- `interpret(obs)`：透传 `phenomena / extLevels / activityLevel / bundledDominance / abnormalBehavior / anchors`（各 `?? null`）。
- `assertExpectation()`：D3.5 停产，恒返回 `{failures:[]}`（仅 mapper 异常在 runner 侧计 FAIL）。
- `buildCase({caseId,symbol,addr,platform,anchorTickCount,capped,interp,note,observe,today})`：输出 `{caseId, symbol:symbol??'', addr:lower, platform:platform??null, anchor:{tickCount, ...(capped?{capped:true}:{})}, expect:{verdict:(interp&&interp.verdict)||'unclear'}, note, addedAt:today, expectSince:today, expectBecause: note?`--add 基线快照（${note}）`:'--add 基线快照（人工复核改写）', ...(observe?{observe:true}:{})}`。
- `updateExpect(oldCase, interp, because, today)`：保留 `oldCase.expect`，仅当 `interp && interp.verdict` 时覆盖 verdict（兼容旧存档）；更新 `expectSince=today`、`expectBecause=because`。
- `anchorCountAt(rowsAsc, isoTime)`：`isoTime` 不可解析→0；统计 `Date.parse(block_time) <= Date.parse(isoTime)` 的行数（不依赖单调，全量扫，等号含边界；非 finite `block_time` 不计）。

#### 2.1.4 run.mjs CLI / 模式
`parseArgs` 严格：未知参数 exit 2。
```
--list
--only CD1,CD2          逗号列表
--dry                   run 模式仅组装 state/快照（不调 Jev），成功时不写 cd-run 存档（仅某案异常写 error 行 dry:true 存档）；--add --dry JS 仍调 Jev（Rust --add 任何模式均 UNSUPPORTED_LIVE_LLM exit3）；--experiment --dry 仍写 baseline 存档（不调 Jev）
--add <addr> --case <CDn> --note "..." [--observe] [--anchor N] [--dry]
--update-expect CD2 --because "CDn 裁定" [--dry]
--experiment <expId> [--settle-ms 4000] [--only-new] [--dry]
```
- 常量：`PULL_LIMIT=3000`；`TICK_COLS` 固定 12 列 `block_time,block_number,log_index,tx_hash,trade_type,bnb_amount,token_amount,price_bnb,price_outlier,trader_address,sender_address,quote_token`。
- **`pullTicksToAnchor(token, n)`**：`wss_price_ticks` where token，ordered `block_number asc, log_index asc`，`.limit(n)`；行数 `< n` **throw fail-loud**（fixture 过期/缺数据宁停不冒充）。
- **`pullFull(token)`**：同序 `.limit(3001)`；`capped = rows.length > 3000`，截前 3000，返回 `{rows,capped,count}`。
- **`loadTokenMeta(token)`**：`wss_events` where `kind='token_create'` and token，`order id asc limit 5`；取首个 `payload && (symbol||name||creator)` 行；返回 `{address,symbol,name,platform,createdAt: payload.blockTimeMs? ISO : hit.block_time, creatorAddress:payload.creator||null, createTxHash: payload.txHash||p.tx_hash||null, totalSupply: payload.totalSupply ?? (platform in {flap,gang} ? 1e9 : null)}`。
- `quoteTokenOf(rowsAsc)`：从尾向前首个非空 `quote_token`（等价取最后一个非空）。
- **`runCase`**：锚截窗（行数=anchor.tickCount）→ meta 合并 quoteToken → `buildSnapshotFromRows(rows, meta, {capped, anchorTickCount:rows.length})` → `buildCheatState(snapshot)` → `judgeCodeLevels(snapshot.derived)` 打印摘要行；`--dry` 返回 `{interp:null,promptChars,state,snapshot,codeLevels}` 不写 prompt、**不调 Jev**；非 dry 调 Jev（30s timeout，label `cheat-regression`）→ `buildObservation(res.answers, obsAnchors(d))` → `interpret`（Rust 见 §1.2）。
- **`OBS_ANCHOR_KEYS`**（`run.mjs:155-175`，单一真相源；加锚只改这里）：`sameBlockHoldPct, equalBandHoldPct, bundleBuyPct, top1HoldSupplyPct, top1HoldCircPct, washPairCount, washPairSellPct, washPairBuyPct, top2HoldSupplyPct, top1Top2HoldSupplyPct, top1Top2FirstBuyGapSec, clusterHoldSupplyPct, t1PlusClusterSupplyPct, posHolderCount, top1Top2HoldCircPct, top3HoldCircPct, [burstMaxGapSec←maxGapSec], burstWaveBuyBnb, burstWaveWallets, noBuySellPct, maxBlockBuyCount, maxBlockBuyPct, maxBlockPreGapSec, sameAmountWalletPct, creatorPeakHoldSupplyPct, sameBlockHoldCircPct, equalBandHoldCircPct, buyerWalletCount, clusterRoundTripPct, clusterRoundTripSellPct, clusterRoundTripBlocks, spikeBuyPctInBurst, spikeHoldPctAll, anchorBuySellRatio, noBuySellVolumePct, insiderSellPct, insiderSellBuyPct, insiderSellWallets, noBuySellWalletsExCreator, noBuySellVolumePctExCreator, exactEqualBlockBuyPct, exactEqualBlockClusterCount, exactEqualBlockMaxWallets, pulseBlockCount, pulseBlockBuyPct, pulseMaxGapBlocks, pumpStablePoints, pumpStableSpanSec, pumpStableR2, pumpStableSlopePctPerMin, pumpRisePerBuyBnb, pumpSellTickCountPct, postStallSpanSec, postStallBuyBnb, postStallBuyerCount, postStallFreshBuyerPct, postStallEqualClusterPct, postStallMaxBlockBuyPct, routerEntryBuyPct`。每个键取 `d[k] ?? null`，缺失/undefined→null。
- **主运行循环**（无 `--list/--add/--experiment/--update-expect`）：
  - targets = `--only` 过滤（缺 caseId exit 2）否则全部 cases。
  - 每案：`runCase` → **`if (args.dry) { console.log(...); continue; }` 在 `results.push` 之前**（`run.mjs:510-514`；打印 `  --dry：state 已组装（N chars），未烧 Jev`） → 非 dry 写 `data/prompts/<caseId>-<version>.txt`（state 全文；`version = CHEAT_QUESTIONS_VERSION`）→ `assertExpectation`（恒空）→ `gradeObservation(interp, {famousLevel:d.famousDominanceLevel??null, famousFollowerTop3Pct:d.famousFollowerTop3Pct??null, famousGroupBuyPct:d.famousGroupBuyPct??null, anchorSellCount:d.sellN})` → 打印 PASS/失败、anchors、G1 grade 与人工 verdict 对照（展示不比对）→ results 记录字段：`{caseId,addr,anchor,questionVersion,gradeRulesVersion,grade,gradeReasons,interp,pass,failures,promptChars,answersRaw,anchors:obsAnchors(d),codeLevels,activity:{ticksPerMin,avgTradeBnb,maxGapSec,idlePct,level,cv,uneven},famous:{holdPct,top1Pct,followerPct,followerTop3Pct,groupBuyPct,dominancePct,level},model}`。
  - 异常 catch：`failed++`，results 推 `{caseId,addr,anchor,questionVersion,error,pass:false}`（**dry 时若某案抛错会留下 error 行**）。
  - 写 `data/cd-run-<ISO ts with : .→->.json`：`{ranAt,questionVersion,dry,results}`（**仅当 `results.length > 0`** 才写：run 模式成功 `--dry` 的 `continue` 不 push → `results=[]` → **不写存档**；只有 dry 下某案异常 catch 写入 error 行才写 `dry:true` 存档；`replay.mjs` 跳过 `r.dry` 行）。
  - 尾部统计：G1 分级对照（`expect.verdict` 为真值；`strongbacked` 单列不进三值一致率；打印 agree/total、分歧列表、grade 分布）；FP47 影子交叉表（`wash_pair`、`insider_supply_sell`：Jev `interp.extLevels[key]` vs `codeLevels[wb|ins].bucket`，一致率+档分布）。
  - 退出（JS，run 模式）：`!dry && (failed || !results.length)` → exit 1；否则 0（**成功 dry：results 空但 dry=true → 0**）；`parseArgs` 未知/缺 case exit 2；顶层 catch exit 1。Rust run 非 dry 见 §1.2（exit 3）。
- **`--list`**：只读 fixtures，打印 `作弊盘回归集共 N 票：` 与每案 `caseId symbol @anchor[+] expect 摘要 [observe]` + `note` 先 `slice(0,40)` 再 `replace(/\n/g,' ')`（`run.mjs:221`）；exit 0。
- **`--add`**：
  - 必须 `--case` 且 `--note`；addr lower；caseId 已存在 exit 2；`pullFull` 0 行 exit 2；anchorN = 显式 `--anchor` 正整数否则 rows.length；`addr#anchorN` 已收录 exit 2。
  - **JS 现状**：窗口=`rows.slice(0,anchorN)`；`capped`；snapshot→state→**无条件真调 Jev（label `cheat-regression-add`，`run.mjs:250-253`）**→interpret→`buildCase`；`--dry` **只跳过 fixtures 写回**（`run.mjs:261-262`），**仍烧 Jev**。打印 case JSON；校验 nextDoc 失败 exit 1；`--dry` 不写，否则 `writeFixturesSafely`（tmp+rename，打印路径）；exit 0。
  - **Rust**：`--add`（无论是否 `--dry`）需实时 Jev → `UNSUPPORTED_LIVE_LLM` exit 3（§1.2）；`--add` 缺值/空串须先按用法 exit 2（JS 的 `args.add=''` 会退化成跑全量 run，属 quirk，Rust 不复刻）。
- **`--update-expect`**：
  - 必须 `--because`；每个 id 必须存在（exit 2）；每 id 以**单参** `latestArchivedInterp(id)` 调用（`run.mjs:484`）：`addr` 形参恒 `''`，匹配条件实际只可能 `r.caseId === id` 且 `r.interp && !r.error`；从 `data/` 最新 `cd-run-*`/`cd-baseline-*`（按文件名内嵌 ISO 时戳排序倒序）读取。**`addr` 回退分支不可达**——`cd-baseline-*` 行无 `caseId`（只有 `addr`）因此 baseline-only 票永远命中不到（返回 null → exit 1 提示先跑 `--only`）；只有 `cd-run-*` 行带 `caseId`。`updateExpect`；`--dry` 不写，否则 tmp+rename 写 fixtures。
- **`--experiment <expId>` 基线**（全部有成功买入的 token；`--dry` 确定性可支持，非 dry Rust 见 §1.2 exit 3）：
  - `fetchFirstBuys`：`trades` select `token_address,token_symbol,created_at` where exp, `trade_direction='buy'`, `success=true`, order `created_at asc`, **limit 1000（无分页，源码上限）**；Map 首见→`{addr,symbol,firstBuyAt}`，无 addr/created_at 跳过；无目标 exit 1。
  - settleMs = `--settle-ms` finite ≥0 否则 4000；`--only-new` 按 addr 跳过已收录（不拉 ticks 不烧 Jev）；差集空 → 打印并返回 0。
  - 逐票：`pullFull(addr)`；无行跳过；`anchorAt=firstBuyAt+settleMs`；`rawAnchor=anchorCountAt(rows,anchorAt)`；<1 跳过；`capped=fullCapped && rawAnchor>PULL_LIMIT`；`anchorN=min(rawAnchor,PULL_LIMIT)`；window=rows.slice(0,anchorN)；meta/snapshot/state；`window.length<8` → results 推 `{...base,minTicksSkipped:true}` 不调 Jev；dry → `{...base,dry:true}`；非 dry 调 Jev（label `cheat-experiment-baseline`）→ results 含 `interp,promptChars,answersRaw,anchors,activity,model`；已收录 addr 跳过收录但完成重析打印；新案：`caseId=CD<nextId>`（`max 现有数字+1`），note 固定模板，`buildCase`，加入 newCases。
  - 逐票 catch：`hadError=true`，results 推 `{addr,symbol,error}`。
  - 始终写 `data/cd-baseline-<exp前8>-<ts>.json`：`{ranAt,experimentId,settleMs,questionVersion,dry,results}`。
  - 打印活跃度档分布（`r.error→error`; `r.interp.activityLevel.bucket`; `r.minTicksSkipped→skipped_minTicks`; 否则 `dry`）、捆绑主导度档分布、存档路径；非 dry 且有 newCases 时校验并写回 fixtures（校验失败 exit 1；打印 CD 范围）。`hadError` → exit 1。
- `digestOf(d)`（`--experiment` 存档 base.digest，字段固定）：`totalBuyBnb,totalSellBnb,buyN,sellN,walletCount,top1BuyPct,top2BuyPct,routerPct,unresolvedSenderTickCount,churn60sWalletCount,sameBlockClusterCount,equalClusterCount,sameBlockHoldPct,equalBandHoldPct,top1HoldSupplyPct,top1HoldCircPct,ticksPerMin,avgTradeBnb,maxGapSec,idlePct,activityLevel,activityCv,activityUneven,famousHoldPct,famousTop1Pct,famousFollowerPct,famousDominancePct,famousDominanceLevel, spike:{preGapSec,clusterN,clusterBuyBnb,buyBnb,buyN,wallets,fromDt,toDt,posPct,buyPctInBurst,posNetBnb,holdPctAll}|null, priceArc`。

#### 2.1.5 replay.mjs
- 参数解析为 `i+=2` 成对：`--k` 开头记 `args[k.slice(2)]=argv[i+1]`，**非 `--` 开头项打 `未知参数形状` exit 2**；若末尾多出奇数项且以 `--` 开头其值为 `undefined`，若为无 `--` 项则在 `k.startsWith` 抛 TypeError（未捕获 → exit 1，不是 exit 2）。支持 `--archive <file>`（相对路径按 `resolve(HERE,'data',file)` 即 `data/<file>` 解析；绝对路径按绝对路径；否则取 `data/` 下按字典序最后的 `cd-run-*.json`，无存档 exit 2）、`--show <CDn>`。
- 读 fixtures 校验失败 exit 2；`byId=cases`。
- 对 archive.results：跳过无 case/error/minTicksSkipped/dry；无 `answersRaw` 计数 `noAnswers` 跳过；`buildObservation(r.answersRaw, r.anchors ?? null)`（异常记 `obsError` 行，不中断）。
- 输出（纯 stdout，不写文件）：现象档位×人工裁定类分布（`cheat/unhealthy/healthy`；`PHENOMENON_IDS` + `EXT_PHENOMENON_IDS`；sbw 用 `STALL_BURST_LEVELS`，其余 `LEVEL_ORDER` keys；域外值单列）；活跃度档分布（`ACTIVITY_LEVELS` + null）；捆绑主导度档分布（`BUNDLED_LEVELS`+null）；持仓占比锚分布（`sameBlockHoldPct` / `equalBandHoldPct` 的 med/q25/q75/null）；`obsError` 清单；`--show` 明细（找不到 exit 2）。
- 退出 0；fixtures 校验失败/无存档/`--show` 找不到行 exit 2；未知参数形状 exit 2；存档 JSON 解析失败/缺文件等顶层异常未 catch → exit 1。

#### 2.1.6 边界/反例/测试锚
- `test/_test_cheat_detection_lib.cjs`（3242 行，零 DB）：ZERODAY CD1 真实 66 tick fixture 与 derived 全键精确值；`buildSnapshotFromRows/computeDerived/aggregateWallets/walletOf/isRouterWallet`；router 伪钱包剔除（GMGN router 地址 `0x1de460...` / `0x9689...`）、unresolved 证据洞、outlier 双口径、尘额等额簇不入桶、churn 60s 边界、dt 基准退化、截断/硬帽；`buildCheatState` 分区/20k 预算/截断；`buildObservation` D3.5 观测记录与桶域/容缺/未知桶 throw；事故反证（如断流 780s 重启段三波）。
- `test/_test_cheat_shadow_judge.cjs`：FP47 `judgeCodeLevels` 的 `wash_pair`/`insider_supply_sell` 档位线、null 容缺、单钱包豁免、网络资格（门侧零消费，纯对拍口径）。
- `test/_test_cheat_detection_service.cjs` Z 段 / `_test_cheat_grade.cjs` / `_test_cheat_mem_pull_ticks.cjs` 等为 service/grade 本体测试（归 M3 analysis）。
- 对拍 fixture 建议 id：`tools.cheat_fixtures_validate`（正反 schema 全分支）、`tools.cheat_anchor_count`、`tools.cheat_run_dry`（66 tick + 合成 capped/不足锚；**成功 dry 不写 cd-run；抛错才写 error 行 dry 存档**）、`tools.cheat_obs_anchors`（全键映射）、`tools.cheat_replay`（旧档缺 answers、sbw 断代）、`tools.cheat_update_expect`（cd-run 命中 / baseline-only 不可命中 exit1）、`tools.cheat_live_llm_guard`（Rust 非 dry/`--add`/`--add --dry`/`--experiment` 非 dry → exit3 且零网络零写）。
- 迁移归属：`lib.mjs` 纯函数 → `richer-analysis::cheat_regression_lib`（或 `richer-cli` 纯模块）；`run/replay` 编排 → `richer-cli` 子命令；Jev 调用按 §1.2 边界处理（`--dry` + `replay` 子命令重放已录 `answersRaw`；无实时 Jev；`--add`/非 dry → exit 3）。

---

### 2.2 T2 买入点位工具链：`scripts/buy-point/*`

#### 2.2.1 `lib.mjs`（232 行，纯函数，零 DB 零网络）
- 常量 `FWD_HORIZONS_SEC = [60,300,900]`；`anchorCountAt` **re-export** 自 `../cheat-detection/lib.mjs`（单一来源）。
- `dedupeBuySignals(signals, windowSec=60)`：按 token lower 分组；组内按 `created_at asc, id localeCompare` 排序；`t - lastKeptMs > windowSec*1000` 严格大于才保留（恰窗不保留）；无 `created_at` 丢弃；结果全局按 `created_at asc, id` 排序。跨实验同 token 全局去重。
- `sliceAsOf(rowsAsc, n)`：n 须非负整数（否则 throw `n 非法`）；`rows.length < n` throw `行数不足`；返回前 n 行（返回新数组）。
- `computeForwardReturns(rowsAsc, anchorCount, {horizonsSec=FWD_HORIZONS_SEC})`：
  - anchorCount 非正或非整数→null；entry=前 anchorCount 行中最后一个可靠价（`!price_outlier && price_bnb>0`）；tA=前 anchorCount 行 `block_time` 最大（倒退行照数）；任一缺失→null。
  - 每个 H：窗 `(tA, tA+H*1000]` 内可靠价数组；`<2` → `byHorizon[H]=null`；否则 `maxRisePct=round2((max/entry-1)*100)`、`lastPct=round2((last/entry-1)*100)`、`pullbackFromMaxPct=round2((last/max-1)*100)`、`ticks=win.length`（`+x.toFixed(2)` 数值化，JS `toFixed` 舍入须复刻）。
  - 返回 `{entryPriceBnb, anchorTimeIso:new Date(tA).toISOString(), horizonsSec:[...], byHorizon}`；键是字符串化的秒（JSON 序列化）。
- `buildEpisodes(trades)`：输入成功 trades 按时间升序（调用方保证）；`qty += buy ? output_amount : -input_amount`；`qty <= 1e-9` 闭合（`open:false`）并开新回合；尾回合 `open:true`；`startTs/endTs` 取 `executed_at||created_at` 解析 ms。
- `episodePnlBnb(episode,{markPriceBnb=null})`：空/null→null；首笔非 buy→null（卖先于买防御）；遍历 qty/cost/proceeds；`qty < -1e-9`→null；`open=qty>1e-9`；返回 `{open, openQtyToken:open?qty:0, costBnb:+cost.toFixed(6), proceedsBnb:+proceeds.toFixed(6), pnlBnb: open ? (finite mark>0 ? +(proceeds-cost+qty*mark).toFixed(6) : null) : +(proceeds-cost).toFixed(6)}`。
- `quoteTokenOf(rowsAsc)`：取最后一个非空 `quote_token`。
- `buildTradePoints(rows, expId)`：输入成功 buy trades；`created_at = executed_at || created_at`；`priceBnb = cur.includes('BNB') && input_amount>0 && output_amount>0 ? +(input/output).toFixed(12) : null`（`cur=String(input_currency||'').toUpperCase()`）；输出 `{id,token_address,token_symbol:r.token_symbol||null,created_at,experiment_id,signalId:r.signal_id||null,tradeId:r.id,priceBnb,signalInfo:{price:priceBnb,strategyName:null}}`。
- `filterByCheatGrades(points, gradeMap=Map)`：`gradeMap.get(token.lower())` 为 `cheat|unhealthy` → `excluded.push({token,grade})`；否则 `kept`；保序。
- 测试锚：`_test_buy_point_lib.cjs` G/H/I/J/K 段（60s 严格大于、乱序收敛、前向收益 entry/半开窗/outlier、episode、quoteTokenOf、trades 映射、cheat 剔除）；L 段 `mineLadderPoints`。

#### 2.2.2 `mine-ladder.mjs`（110 行，ESM，纯内存零 DB 零网络）
- 依赖：`FourMemeFactorAggregator`（CJS require 桥）、`ConditionEvaluator`。
- `rowToTick(row)`（BacktestEngine 同款映射）：`{token_address, trade_type, trader_address, sender_address:row.sender_address||null, price_bnb:Number(...), bnb_amount:Number(row.bnb_amount||0), token_amount:Number(row.token_amount||0), block_number, timestamp:Date.parse(row.block_time), tx_hash, log_index, price_outlier:row.price_outlier||false, platform:row.platform||null}`。
- `FACTOR_DIGEST_KEYS`（9 键）：`tradeCount, buyVolumeBnb, holdersExDust, recentBlockDropPct, marketCap, mcapFromPeakPct, quietSpanMs, quietSurgeBuyBnb, quietSurgeSec`。
- `mineLadderPoints({rowsAsc, meta, legs, factorParams=null})`：
  - 空 rows/空 legs → `[]`；`addr = (meta.address || rows[0].token_address || '').lower()`；`rows[0].token_address` 缺失 **throw**（防列漏导致 processTick 全静默）。
  - `new FourMemeFactorAggregator(factorParams?{fourmemeWs:{factorParams}}:{}, null)`；`new ConditionEvaluator()`；createdAt=meta.createdAt 解析否则首行 block_time；`fa.registerToken(addr,{createdAtMs,totalSupply:meta.totalSupply||0,symbol:meta.symbol||'',creatorAddress:meta.creatorAddress||null,platform:meta.platform||null,graduationThresholdBnb:null})`。
  - 解析每条腿条件成 AST（失败 throw `ladder 腿条件解析失败 ${leg.id}: ...`）。
  - 逐行：`ts=Date.parse(block_time)` 非 finite 跳过；`fa.processTick(rowToTick(row), {emitFactors:false})`；`factors=fa.buildFactorMap(addr, ts)`；null 则跳过；对未触发腿从后往前 `ev.evaluate(ast,factors)===true`（异常按 false）；命中即从 pending 移除并记录 `{legId:leg.id, priority:leg.priority, condition:leg.condition, tsIso:new Date(ts).toISOString(), rowBlockTime:row.block_time, anchorTickCount:i+1, priceBnb:factors.currentPriceBnb ?? null, factors:digest}`（digest 取 `factors.get ? factors.get(k) : factors[k]`）。
  - 全部腿触发即提前结束循环（`pending.length` 条件）；hit 排序 `tsIso asc, priority asc`。
- **关键陷阱**：`build-set.mjs` 的 `TICK_COLS` **不含 `platform` 列**，故 build-set 路径 `rowToTick.platform` 恒 null；`golden-dog-miss` 的 `TICK_COLS` 含 `platform`，深挖路径带平台。迁移保持两处列集差异（影响 FA registerToken meta？`platform` 仅 tick 字段）。
- 测试锚：`_test_buy_point_lib.cjs` L 段（5 买 1 卖夹具：tA 第 3 行、tB 第 5 行、tC 零命中、factors 摘要、条件解析失败 throw、空输入）。

#### 2.2.3 `build-set.mjs`（602 行，182 跑）
**CLI**（`parseArgs` 未知参数 exit 2；`--name` 必填，否则打印用法 exit 2）：
- `--name <set>`；`--source trades|signals`（缺省 trades；其他值 exit 2）；`--exps <id,...>` 显式实验列表；`--live-exp-count 3`（正整数）；`--dedupe-sec N`（≥0 整数；缺省 trades=0 / signals=60）；`--horizon-min 15`（≥15，否则 exit 2）；`--limit-exp 5000`；`--legs-lib <name|none>`（缺省 `signal-source-ladder-v1`）；`--exclude-legs 腿1,腿2`（按 `signalInfo.strategyName` 精确剔除）；`--keep-cheat`；`--tick-time-from-meta`。
- 常量：`TICK_COLS` 14 列（`id,block_time,block_number,log_index,tx_hash,trade_type,bnb_amount,token_amount,price_bnb,price_outlier,trader_address,sender_address,quote_token,token_address`）；`TICK_PAGE=4000`；`TICK_PAGES_MAX=15`（6 万行帽）；`CHEAT_IN_BATCH=25`；`PAGE_ROWS=1000`。
- 实验集：显式 exps：`experiments` select **`id,experiment_name,created_at`** `.in('id',ids)`（无分页；`build-set.mjs:82`），缺 id exit 2；否则 `trading_mode='live'` order created_at desc limit N（同 select `id,experiment_name,created_at`，`:89`）；结果按 `created_at` 升序排序。Rust/fixture 必须锁列名 `experiment_name`（`experiments` 无 `name` 列）。
- 点位源：
  - `fetchAllPaged(table,select,filters,limitExp,label)`：`.order(created_at asc).order(id asc).range(from,from+999)` + 逐 `.eq`；每页满 1000 继续；**守卫只在页满后执行**：`if (page.length < PAGE_ROWS) break;` 在 `if (rows.length > limitExp) exit(1)` 之前（`build-set.mjs:111-112`）——因此**末尾不满 1000 行的部分页把累计推过 `limitExp` 时不会报错**；仅“某页拉满 1000 且累计已超”时打印并 exit 1。Rust 默认严格复刻该 quirk（登记 OQ-5；如 Lead 批准修源码，JS+Rust 同改为检查全累计）。
  - trades 源：`trades` select `id,token_address,input_currency,input_amount,output_amount,executed_at,created_at,signal_id` where exp + `trade_direction='buy'` + `success=true` → `buildTradePoints`（注意未选 `token_symbol` → 结果 token_symbol 恒 null）。
  - signals 源：`strategy_signals` select `id,token_address,token_symbol,created_at,metadata` where exp + `signal_type='BUY'` → `{...,signalInfo:{price: typeof md.price==='number'?md.price:null, strategyName:md.strategyName||null}}`。
  - `--exclude-legs` 过滤后打印 before→after。
  - `--tick-time-from-meta`（仅 trades）：批查 `strategy_signals` 100/批 select id,metadata；`tokenCreateTime` 支持 number（Unix 秒×1000）或 ISO string；`anchors = md.buyPoint?.anchors`；若 createMs finite 且 `anchors.tokenAgeSec` finite → `anchorTimeIso = new Date(createMs + age*1000).toISOString()`（patched++）；无 signalId → 用 created_at（noSig++）；否则 fallback created_at（fallback++）；`anchorTickHint = anchors.actTickCount` 若为非负整数（hint++）；打印统计行。
- **cheat 剔除**（除非 `--keep-cheat`）：`loadCheatGrades(tokens)` 按 25 token/批查 `cheat_detection` select token_address,analyzed_at,snapshot_digest where is_valid=true and token in batch order analyzed_at desc limit 1000；`snapshot_digest.grade` 非空；同一 token 首见为最新；批满 1000 打 warn（可能截断旧行）；`filterByCheatGrades` 剔 `cheat|unhealthy`（healthy/无判定放行）；`--keep-cheat` 保留全部但仍打 grade 图；`--dedupe-sec >0` 时 `dedupeBuySignals`（默认 trades 0 不去重；signals 60）。
- ladder 源（**B2 schema 断裂修正**）：`--legs-lib !== 'none'` 时 `loadLadderLegs(name)`：
  - **JS 现状（源码）**：`strategy_library` select `id,name,version,legs` `.eq('name',name).maybeSingle()`（`build-set.mjs:224-225`，只按 name）；腿来自 `data.legs`，映射 `{id: l.id || 't'+priority, priority: finite?Number(l.priority):idx, condition: l.condition(缺 throw), description: l.description||null}`。
  - **schema 事实**：`scripts/sql/create-strategy-library.sql:53-57` 的 v2 迁移已 `DROP COLUMN IF EXISTS legs` 并要求 `definition jsonb NOT NULL`；现行其它工具/服务（`golden-dog-miss/run.mjs:149`、`StrategyLibraryService`、`clone-experiment`、`deploy-factor-generation-pack`）均读 `definition`。故在 v2 库上该查询必被 PostgREST 报列不存在 → JS `throw strategy_library 查询失败: ...` → 顶层 `❌` catch exit 1（默认 `--legs-lib signal-source-ladder-v1` 即断裂）。
  - **Rust 正确契约（默认，不照抄不存在列；Lead 已正式签字）**：**Lead 2026-12-24 正式批准（本次协调消息 / commit `ce54a2c8`）**：Rust `loadLadderLegs` 不再查询 `legs` 列，查询 **`select('id,name,version,definition')`**；`legs = definition.buyLegs`（按 `definition.buyLegs` 统一）；映射 `{id: l.id || 't'+priority, priority: Number.isFinite(Number(l.priority))?Number(l.priority):idx, condition: l.condition, description: l.description||null}`；条目不存在 → 同 JS `strategy_library 无条目 ${name}（--legs-lib 指定或先部署）` exit 1；`definition` 非对象 / 无 `buyLegs` 数组 / 腿缺 condition → fail-fast throw（exit 1）。JS 现行 `legs` 查询在 v2 schema 必然报错 exit 1（见上）；该差异登记 **`divergence.json` 条目 `DIV-M3-TOOLS-001`**（Lead 将写入；批准人 Lead / 日期 2026-12-24 / 理由：v2 DDL 删除 `legs` 列，改读 `definition` 是恢复工具功能的最小等价映射）。fixture 必须用无 `legs` 列的 fake PostgREST 验证。
- 逐 token：地址合法性 `/^0x[0-9a-f]{40}$/` 否则 exit 1；`loadTokenMeta`（同 cheat runner 口径：wss_events token_create 前 5、payload 优先、totalSupply 缺省 flap/gang 1e9）；窗 start=`meta.createdAt` 否则 `firstSigMs - 10min`（`windowStartBasisFallback++`，startBasis=`token_create`|`first_signal-10min`）；end=`lastSigMs + horizonMin*60000`（`anchorTimeIso||created_at` 的 min/max）；`pullTicksWindow(token,startIso,endIso)`：`.eq(token).gte(block_time,start).lte(block_time,end).gt(id,anchorId).order(id asc).limit(4000)` 最多 15 页，返回 `chainOrder` 排序（`block_number, log_index`）与 `capped`；写 `sets/<name>-ticks/<token>.json`（原子）`{token,startIso,endIso,startBasis,capped,rowCount,rows}`；若 ladder 则 `mineLadderPoints({rowsAsc:rows, meta, legs:ladder.legs})` 收集 `ladderHits`。
- 逐点（source 点）：
  - `idPrefix = trades ? 'BP-T' : 'BP-S'`，`pointId = prefix + 3位序号`。
  - 锚：`anchorTickHint`（非负整数）且 ≤ rows.length → 直接采用；> rows.length → warn 并回退 `anchorCountAt(rows, anchorTimeIso||created_at)`；否则时间计数。
  - `thin = anchorN>0 && anchorN<8`；`anchorZero = anchorN===0`；`capped=tokenCap`；`ticksFile=<token>.json`；`quoteToken=quoteTokenOf(rows)`；`forwardReturns = anchorN>0 ? computeForwardReturns(rows,anchorN) : null`。
  - trade 归属：per `${expId}\0${token}` 缓存 `loadTradeJoin`：`trades` select `id,trade_direction,success,input_amount,output_amount,created_at,executed_at,signal_id` where exp+token order created_at asc **limit 2001**，>2000 exit 1；只成功 rows 按 `executed_at||created_at` 升序、id localeCompare 稳定 → `buildEpisodes`；建 `epOfTrade`。
    - trades 源：`p.trade={buyExecuted:true, buyTradeId:s.id, buyAt:s.created_at, episode: ep?episodePnlBnb(ep):null}`。
    - signals 源：`all` 中 `signal_id===s.id`，buys；无 buys → `{buyExecuted:null,note:'signal_id 无匹配 trade（引擎未发单/被前序门拒）'}`；有成功 buy → `{buyExecuted:true,buyTradeId:okBuy.id,buyAt:okBuy.executed_at||created_at,episode}`；全失败 → `{buyExecuted:false,buyAttempts,note:'买腿全失败（熔断/链上拒绝）'}`。join 异常 → `{buyExecuted:null,error}`。
  - points 对象字段：`pointId,source,experimentId,experimentName,tokenAddress,tokenSymbol: s.token_symbol || meta.symbol || null,signalId,signalCreatedAt,anchorTimeIso:s.anchorTimeIso||null,signalInfo,anchorTickCount,thin,anchorZero,capped,ticksFile,quoteToken,forwardReturns,trade`。
- ladder 点（source='ladder'）：`anchorN=anchorCountAt(rows,h.tsIso)`；`pointId='BP-L'+3位`；`experimentId:null`；`signalInfo:{price:h.priceBnb,strategyName:h.legId}`；`ladder:{legId,priority,condition,rowBlockTime,rowIndexOfToken:h.anchorTickCount,factors:h.factors}`；`trade:{buyExecuted:null,note:'ladder 挖掘点（历史重放非引擎信号，无成交归属）'}`。
- 排序：`signalCreatedAt asc`，tie `pointId` localeCompare。
- 校验：pointId 唯一；tokenAddress regex；anchorTickCount 非负整数；ticks 文件 exists；任一失败 exit 1。
- 产物 `sets/<name>.json`（原子写）：`{setName,builtAt,tokens:{addr:meta},sampleRule:{...sourceRule全文},counts:{experiments,sourceRaw,sourceKept,excludedCheatUnhealthy,excludedCheatUnhealthyTokens,excludedDetail,tokens,points,pointsBySource:{[source]:n,ladder:n},ladderByLeg:{legId:n},thin,anchorZero,cappedTokens,windowStartFallback,buyExecuted,buyFailed,noMatch},points}`。`sampleRule` 的键/文案与源码一致（迁移逐字保留以避免旧脚本比对漂移）。
- 退出：成功 0；`parseArgs`/缺实验/参数非法 2；顶点超帽/地址非法/limitExp 超/trades>2000/校验失败 1；顶层 catch 1（打印 `❌ stack`）。`--name` 不提供 exit 2。
- 测试锚：`_test_buy_point_lib.cjs`（lib + mine）；无 build-set 脚本专属单测（纯逻辑在 lib，DB 组装无 mock 测试）；对拍 fixture 建议 `tools.buy_point_lib_*`、`tools.mine_ladder_*`、`tools.buy_point_set_counts`。

#### 2.2.4 `run.mjs`（222 行，182 跑；读 set+ticks 零 DB）
- CLI：`--set <name>` 必填（缺失 exit 2）；`--only BP-S001,...`（不存在 exit 2）；`--limit N`（仅 `Number.isInteger(N)&&N>0` 生效，否则静默忽略）；`--dry`；未知参数 exit 2；set 文件不存在 exit 2。
- 公式/流程：读 `sets/<set>.json`；`points` 过滤；`anchorZero` → `results.push({pointId,skipped:'anchor_zero'})` 跳过；ticks 文件 `sets/<set>-ticks/<ticksFile>.json` 按 `set/ticksFile` 缓存；`sliceAsOf(rowsAll, anchorTickCount)`（不足 throw）；meta=`{...(doc.tokens[token]||{address:token}), quoteToken:p.quoteToken||null}`；`buildBuyPointSnapshot(rows, meta, {capped, anchorTickCount, signalInfo:{signalId, createdAt, firePriceBnb:signalInfo.price, strategyName:signalInfo.strategyName}})`；`buildBuyPointState(snapshot)`；`b=snapshot.buyDerived`；FP47 代码因子 `judgeMaliciousDump(b)`、`judgeCrashNumeric(b)`（`require factor-pre-buy-check`，dry 也计算）；`codeFactors={maliciousDump: hit?{branch,...trace}:(exempt?{exempt}:null), crashNumeric: hit?{branch,...trace}:null}`。
- 非 dry：`JevClient.ask(state, buildBuyPointQuestions(), timeout 30000, label buy-point-<pointId>)` → `buildBuyPointObservation(res.answers,b)`；写 `data/prompts/<pointId>-<version>.txt`；打印 dims/assessment/outcome；results 行字段 `{pointId,tokenAddress,experimentId,signalId,signalCreatedAt,anchorTickCount,thin,questionVersion,model,dimensions,assessment,anchors,answersRaw,promptChars,codeFactors,forwardReturns,trade}`。异常 catch：failed++，结果 `{pointId,tokenAddress,error}`。
- **Rust Jev 边界（§1.2）**：`--dry` 确定性路径支持（不调 Jev，写 `bp-run` 存档 `dry:true`）；**非 dry 直接 `UNSUPPORTED_LIVE_LLM` exit 3**（不写 prompts/archive，不联网）。
- 写存档 `data/bp-run-<ts>.json`（results 非空才写）：`{ranAt,setName,questionVersion,dry,results}`。
- 尾部：FP47 交叉表（`codeFactors` 命中行：md 非豁免命中数、crash 命中数、误伤面=Jev entry_shape 非拒桶或 dry）；`综合判定分布`（good/neutral/poor/insufficient）与各桶 × 前向收益（60/300/900 的 maxRisePct/lastPct 均值/中位、episode pnl 均值与胜负）——输出文案须逐字复刻用于测试夹具。
- 退出：`!dry && (failed || !results.length)` → 1；否则 0；顶层 catch 1。
- 测试锚：`_test_buy_point_lib.cjs` 覆盖 snapshot/state/mapper（E 段容错双轨/纯透传/未知桶 throw）；`judgeMaliciousDump/judgeCrashNumeric` 归 `factor-pre-buy-check` 测试（`_test_factor_responders`/相关）；无 run.mjs 专属单测；Jev 边界见 §1.2。

#### 2.2.5 `build-set-signals.cjs`（126 行，182 跑）
- CLI：`--set <name>` 必填否则 exit 1。读 `sets/<name>.json` 与 `sets/<name>-ticks/<token>.json`。
- 查询：`expIds` 为 set 中非空 `experimentId`；`tokens` 为 set 中 `tokenAddress.lower` 去重。每个 exp：先 `strategy_signals` `select id,{count:'exact'}` where `experiment_id` + `signal_type='BUY'` limit 1；total > `LIMIT=4000` → 打印并 exit 1；再 `.select('id,created_at,signal_type,token_address,metadata').eq(exp).eq(signal_type, BUY).order('id',{ascending:true}).range(off,off+999)` 分页拉全；内存按 token lower 分组。注意错误处理：**查询 error 一律 throw → 外层 IIFE catch `console.error(e.message); process.exit(1)`（fail-loud，不是容忍）**：`head.error` throw `strategy_signals 计数失败: ...`；分页查询 error throw `strategy_signals 查询失败: ...`（`build-set-signals.cjs:61,72,126`）；成功打印 `exp ... BUY 信号行 got / total`。
- 每 token：无信号或 ticks 文件缺 → warn/跳过；`base`=首行 `price_bnb && !price_outlier`；信号按 `created_at` 升序；`idx`=ticks 行中最后一个 `block_time <= signal.created_at` 的索引（`idx<0` 跳过）；`priceBnb`=从 idx 往前首个非 outlier 且 price_bnb 非零价；`legShort(legId)`：`/^buy_\d+_(\d+)$/` → `t<priority>` 否则原值/null；`fwdOf` 对 `[60,300,900]`：从 `idx+1` 起行满足 `block_time <= sc + w*1000` 的非 outlier 价：`mx/last`；`pct=(p===null||!px)?null:Math.round((p/px-1)*1000)/10`；输出 `fwd[String(w)]={mx,last}`。**已知边界 quirk**：`fwdOf` 用 `tsFn(rows[i].block_time) > sc + w*1000` 过滤，`block_time` 不可解析产生 NaN 时比较为 false → 该行会进入窗；且循环自 `idx+1` 起没有额外的 `ts > sc` 下界检查（若 ticks 非按时间单调，早于锚的行也可能入窗）。`base`/`priceBnb` 用真值判断 `r.price_bnb && !r.price_outlier`（字符串 `"0"` 为 truthy；DB JSON 数为 0 为 falsy），Rust 数值类型下按 `>0` 实现并记录该边界。
- 每条信号标记：`{at,legId,leg,triggerNo,tickNo:idx+1,totalTicks:rows.length,priceBnb,vsFirstPct:(px&&base)?Math.round((px/base-1)*1000)/10:null,exec:m.execution_status||null,reason:m.execution_reason||(m.signalGate&&m.signalGate.reason)||null,fwd}`（无 signalGate → legId/leg/triggerNo null）。
- 输出 `sets/<name>-signals.json`（非原子）：`{setName,builtAt,generatedBy:'build-set-signals.cjs',marks:{token:[...]}}`；打印输出路径/带标记 token 数/总标记数；exit 0；缺 `--set`/信号行 > LIMIT/查询 throw/异常 → 打印 message（缺参为用法）并 exit 1。

---

### 2.3 T3 金狗漏买定位：`scripts/golden-dog-miss/{run.mjs,lib.mjs}`

#### 2.3.1 `lib.mjs`（278 行纯函数，零 DB；依赖 ConditionEvaluator、`POINT_TYPES`）
- 常量：`DEFAULT_MIN_GAIN=500`；`DEFAULT_EXCLUDE_CATEGORIES=['wash','high_mcap_wash','pump_dump']`；`FAST_GRADUATION_BELOW_BLOCKS=4`；`POINT_TYPE_LABELS = POINT_TYPES→{id,label||id}`；`CATEGORY_LABELS` 8 类中文映射（wash/high_mcap_wash/pump_dump/high_mcap/quality/normal/low_quality/low_activity）。
- `isFastGraduation({createBlock,graduationBlock,belowBlocks=4})`：`toNum` 解析两者（null/''/非 finite→null）；任一 null→false；`span=g-c`；`return span>=0 && span<belowBlocks`。
- `selectGoldenDogs(profiles,{minGain=500,excludeCategories=defaults})`：`gain=toNum(max_change_percent)` null 或 `< minGain` 排除；`category` null/undefined/'' 排除（分类缺失不能判非流水）；在 exclude 集排除；输出 `{...p, categoryLabel}`；按 `max_change_percent` 降序（null 不该到场）。
- `computeLegsAgeUnion(buyLegs)`：空/非数组→null；任意腿 `condition==null`→null；`ConditionEvaluator.extractBuyRangeFromCondition(cond)` 返回 null→null；每腿 `minAgeMinutes`（缺→-Infinity）、`maxAgeMinutes`（缺→Infinity）取 min/max 并集。
- `classifyMissBySignals({bought,signals})`：
  - `bought===true` → `{bucket:'A', label:'已买入（非漏）', executedSignals: sigs.filter(executed).length, signalCount}`；
  - `signals.length===0` → `{bucket:'D', label:'零 BUY 信号', signalCount:0}`；
  - `executed.length>0` → `bucket:'A', label:'已买入（信号已执行）'`；
  - `blocked = sigs.filter(s => s.pass===false || s.blockedCount>0)` 非空 → `{bucket:'B', label:'有信号被门链拒', blockedCount:blocked.length, primaryCode:topPrimaryCode(blocked), primaryGate:topPrimaryGate(blocked)}`（众数；tie 取先出现；缺值记 `'(未知)'`）；
  - 否则 `{bucket:'C', label:'有信号过门未成交'}`。
- `classifyZeroSignalSubBucket({bornTooLate,minEvaluableAgeMs,observedAgeMs})`：`bornTooLate`→`D1`；`minAge>0 && obs<minAge`→`D2`；否则 `D3_OR_D4`（labels 固定文案）。
- `normalizeSignal(sig)`：`m=sig.metadata||{}`；`gl=m.gateLayer||null`；`fc=m.factorCheck||null`；`gates=Array.isArray(fc?.gates)?fc.gates:[]`；`pt=m.pointType?.type || gl?.pointType?.type || null`；返回 `{executed:!!sig.executed, pass: gl ? gl.pass===true : null, primaryCode:gl?.primary?.code||null, primaryGate:gl?.primary?.gate||null, blockedCount:gates.filter(g=>g.blocked===true).length, gates, triggerNo:sg.triggerNo??null, legId:sg.legId??null, pointType:pt, executionStatus:m.execution_status??null, executionReason:m.execution_reason??null}`。注意 blocked 只数 `factorCheck.gates`，无统一门层旧链 `pass/primaryCode=null`。
- `legsForReplay(buyLegs)`：`id = leg.id || 'P'+priority`；`{id,priority,condition,pointType:leg.pointType||null,description:leg.description||leg.label||''}`；返回 `{legs,byId}`。
- `pickEarliestShouldBuy(mineHits,byId)`：零命中→null；取 `hits[0]`（mine 已时间升序）；`leg=byId.get(hit.legId)||{}`；返回 `{legId,priority:hit.priority??leg.priority??null,pointType:leg.pointType||null,pointTypeLabel:pt?POINT_TYPE_LABELS[pt]||pt:null,tsIso:hit.tsIso,priceBnb:hit.priceBnb??null,anchorTickCount:hit.anchorTickCount??null}`。
- `toCsv(rows,columns)`：首字符 UTF-8 BOM `\uFEFF`；表头用 `label`，行用 `key`；`null/undefined`→`''`；含 `[",\n\r]` 用 `"` 包裹且 `"`→`""`；行以 `\n` 连接 + 末尾 `\n`。
- `fmtGateRow(g)`：`${label??id??'?'}${flags} ${blocked?'🚫 ':''}${value??''}`；flags 按 hit/activated/blocked 顺序加 `命中/激活/拦截`，形如 ` [命中+拦截]`。
- 测试锚：`test/_test_golden_dog_miss.cjs`（165 行，全断言：圈金狗阈值/降序/分类缺失、快出内盘 `<4` 与边界/缺数据 fail-open、age 并集/OR null/空、normalizeSignal 新/旧链、A/B/C/D 分桶、D1/D2/D3_OR_D4、legsForReplay/pickEarliestShouldBuy、toCsv BOM/转义）。

#### 2.3.2 `run.mjs`（492 行，182 跑，只读分析不写库；输出文件落仓库 `data/`）
- 参数手工解析（`argVal`/`has`）：`--exp <id>` 与 `--window <startIso> <endIso>` 互斥（同时给 exit 1）；均缺/窗口缺 end → usage exit 1；`--pack` 缺省 `trading-standard-v1`（仅 exp 且实验无 strategyId 时使用，见下）；`--min-gain` 缺省 500；`--exclude-cat` 缺省 `wash,high_mcap_wash,pump_dump`（逗号）；`--only <addr>` lower 精确过滤；`--list`；`--deep`；`--dry`。
- **分页** `paginate(buildQuery, pageSize=1000, cap, label)`：`.range(offset, offset+pageSize-1)` 循环；`rows.length<pageSize` 停止；`offset>=cap` 打印 `⚠ ... 已达分页上限` 停止；error throw。
- **宇宙**：
  - exp 模式 `universeExp`：`experiments` select config,status,stopped_at,experiment_name where id limit1（不存在 throw）；`tokensExpId = cfg.backtest?.sourceExperimentId || EXP`（回测实验走源实验）；`experiment_tokens` select token_address,token_symbol,platform,status,discovered_at where experiment_id=tokensExpId，paginate 1000/100000；返回 `{exp,tokensExpId,tokens}`。
  - window 模式 `universeWindow`：`wss_events` select token_address,block_time,platform where kind='token_create'，`block_time >= WIN_START && <= WIN_END`，paginate 1000/500000；按 token_address 去重（保留首行）；返回 `{tokens:[{token_address,platform,status:null}]}`。
  - `--only` 在宇宙后过滤 `token_address.lower === ONLY`。
- **profiles** `fetchProfiles(addresses)`：`token_profiles` select `token_address,category,peak_mcap_usd,max_change_percent,final_change_percent,classifier_version`，**`BATCH=200` / 批 `.in`（JS 超 §1.1 ≤100 红线；见本节末尾 B12 契约）**；map by address；`error` throw。组装 `profiles`：`{address,symbol: t.token_symbol || (p.symbol||''), status:t.status??null, platform:t.platform??p.platform??null, category:p.category??null, max_change_percent:..., final_change_percent:..., peak_mcap_usd:...}`（注意 token_profiles select 无 symbol，所以窗口模式 symbol 空字符串，后面用 create payload 补）。
- **圈金狗** `candidateGolden = selectGoldenDogs(profiles,{minGain,excludeCategories:EXCLUDE})`；`fetchTokenCreates`（wss_events kind=token_create token **in batch 200**，`order block_time asc`，**无 `.range` 分页/limit**，首个 per token）与 `fetchGraduations`（kind=graduation 同法，**同样 200/批无分页**）；对每候选：`createBlock=create.payload?.blockNumber`，`graduationBlock=grad.payload?.blockNumber`；span finite? 差:null；`isFastGraduation(...)` → `fastGraduationExcluded`（附加 graduationBlock/createBlock/blocksToGraduation/excludeReason:'fast_graduation'），否则进 `goldenDogs`。打印列表/剔除列表。
- `--list`：`--dry` 不写；非 dry 写 `data/<ts>/excluded-fast-graduation.json`（仅此文件），打印路径；之后打印 `[--list] 仅圈金狗，不做归因` 并 return 0。
- window 模式且非 `--deep`：打印 `[window 模式无实验信号可归因]...` return 0。
- **买腿**：exp 模式 packed key = `resolvePackKeyForExp(db,EXP) || PACK`（experiments config.strategyId）；window 模式用 `PACK`。`resolveBuyLegs`：`strategy_library` 按 uuid（正则）或 name 取一条 → definition.buyLegs 非空；返回 `{pack:{id,name,version,definition},buyLegs}`。exp 模式过滤：`cfgPointTypes=uni.exp.config?.pointTypes||null`；`activeTable=PTR.effectivePointTypeActive(PTR.resolvePointTypeOverride(cfgPointTypes))`；`expActiveTypeIds=POINT_TYPES.id.filter(active===true)`；`buyLegs = packBuyLegs.filter(l => !l.pointType || activeTable[l.pointType]===true)`。
- `ageUnion=computeLegsAgeUnion(buyLegs)`；`minEvaluableAgeMs = ageUnion && finite(minAgeMinutes) ? minAgeMinutes*60000 : 0`；打印策略包/腿数/并集/激活类型。
- **信号**（exp 模式）：`fetchSignalsByToken(expId)`：`strategy_signals` select `token_address,metadata,reason,executed,created_at` where experiment_id + signal_type='BUY'，order created_at asc，paginate 1000/200000；按 token lower 分组；`lastSignalAt=rows 最后一行 created_at`；`horizonMs = (lastSignalAt?Date.parse(lastSignalAt):null) || stopMs || Date.now()`（stopMs=exp.stopped_at 解析，可为 null）。
- **逐只归因**：
  - 初始化 entry：`{...g, bucket:null, label:null, primary_code:null, signal_count:0, should_buy_leg:null, should_buy_type:null, should_buy_ts:null, signals:[]}`；补 symbol（若空取 create.payload.symbol）。
  - exp 模式：`sigs=rawSignals.map(normalizeSignal)`；`bought = ['bought','exited','sold'].includes(g.status)`；`cls=classifyMissBySignals({bought,signals:sigs})`；设置 bucket/label/primary_code；若 bucket==='D'：`observedAgeMs=(createdAtMs&&horizonMs)?Math.max(0,horizonMs-createdAtMs):0`；`bornTooLate = createdAtMs!=null && horizonMs!=null && createdAtMs>horizonMs`；`sub=classifyZeroSignalSubBucket({bornTooLate,minEvaluableAgeMs,observedAgeMs})`；entry.sub、label=cls.label+' → '+sub.label。
  - window 模式：`entry.bucket='D'`。
  - **深挖条件**：`needsReplay = mode==='window' || (bucket==='D' && sub==='D3_OR_D4')`；仅 `DEEP && needsReplay` 时执行 `deepReplayToken`：
    `wss_price_ticks` select `TICK_COLS='token_address, trade_type, trader_address, sender_address, price_bnb, bnb_amount, token_amount, block_number, block_time, tx_hash, log_index, price_outlier, platform'` where token，paginate 1000/50000；内存按 `(block_number,log_index)` 数值排序；`metaRaw=create?tokenMetaFromCreatePayload(create.platform,create.payload||{},create.block_time):{}`；`meta={address:addr,createdAt:create?create.block_time:null,totalSupply:metaRaw.totalSupply||0,symbol:metaRaw.symbol||'',creatorAddress:metaRaw.creator||null,platform:metaRaw.platform||create?.platform||null}`；`mineLadderPoints({rowsAsc:ticks,meta,legs:replayLegs.legs})`。
    entry 写入 `tickCount`、`replayHits:[{legId,priority,tsIso,priceBnb}]`；`sb=pickEarliestShouldBuy(hits,replayLegs.byId)`；有 sb → `should_buy_leg='P'+priority`（注意是 `P`+priority 而非 legId）、`should_buy_type=pointType`、`should_buy_ts=tsIso`、`sub='D4'`、label=`零信号但理论命中：...`；无 → `sub='D3'`、label=固定；异常 → `partialFail++`、`entry.replayError`、stderr `⚠ 深挖失败 ...`。
- **输出**：
  - `DRY`：不写文件，打印 `[dry-run] 未写文件；输出目录 = <data/ts>`、summary；`main()` 内 `return partialFail?2:0`。
  - 非 dry：`mkdir data/<ts>`；写 `excluded-fast-graduation.json`、`golden-dogs.json`（report）、`golden-dogs.csv`（`CSV_COLUMNS` 12 列：地址/代号/最高涨幅%/最终涨幅%/分类/峰值市值USD/漏买分桶/主拒门/信号数/该买腿/该买类型/该买时刻）、`report.md`（`buildReportMarkdown`：模式/包/圈金狗规则/快出内盘剔除/生成时间/逐只分桶/主拒门/该买腿/首个被拦信号门行三元组 `hit||blocked` 用 fmtGateRow/深挖失败）；打印输出目录与 summary（分桶计数按 `bucket·sub` 聚合排序；D4 重点 review 列表）；`main()` 内 `return partialFail?2:0`。
- **退出码（B4 实测）**：`main` 为 async，末尾 `main().catch(e => { console.error('FATAL', e.message); process.exit(1); });`（`run.mjs:492`）**没有 `.then(code => process.exit(code))` / 设置 `exitCode`**——Promise 的 resolved 值被丢弃：**正常完成与“部分深挖失败 partialFail>0”JS 进程实际均 exit 0**（partialFail 仅计数/打印 replayError/写 report）。只有 usage/互斥（`usage()` 内 `process.exit(1)`）与顶层 catch `FATAL` 为 exit 1。`return partialFail?2:0` 是源码**意图值但未生效**；Rust 默认**严格复刻 JS 实际 exit 0**（登记 `divergence.json`/OQ-5；若 Lead/用户裁定修复则 JS 改 `.then(process.exit)` + Rust 同步改 exit 2，并重录 fixture；不在当前基线契约内）。
- **B12 批量/分页契约**：JS 三处 `BATCH=200`（`fetchProfiles`/`fetchTokenCreates`/`fetchGraduations`）与 §1.1 ≤100 冲突，且后两者无分页会受 PostgREST max-rows=1000 静默截断；`fetchSignalsByToken` order 仅 `created_at` 无 id 次级键存在同时间戳跨页滑窗风险。**Rust 默认（Lead 已正式签字）**：**Lead 2026-12-24 正式批准（本次协调消息 / commit `ce54a2c8`）**：批次改 ≤100（满足 URL 红线）并对 `token_profiles`/`wss_events` 查询按 `.order(...)+.range(off,off+999)` 分页拉全（结果集语义等价、避免截断；JS 200/无分页列为已知缺口）；该行为差异登记 **`divergence.json` 条目 `DIV-M3-TOOLS-002`**（Lead 将写入；批准人 Lead / 日期 2026-12-24 / 理由：URL 8KB 红线与 PostgREST max-rows=1000 静默截断）；fixture 需含 >100 候选与单批事件 >1000 行的 fake PostgREST 对拍。不再保留「严格 200/无分页 parity」并行默认。
- 测试锚：纯函数 `_test_golden_dog_miss.cjs`；`mineLadderPoints` 由 `_test_buy_point_lib.cjs` L 锁定；run.mjs 无专属单测。对拍 fixture 建议 `tools.golden_dog_selection`、`tools.golden_dog_buckets`、`tools.golden_dog_deep_replay`（FA 重放）、`tools.golden_dog_csv_report`。

---

### 2.4 T4 未知因子扫描：`scripts/scan-unknown-factor-conditions.cjs`

- 用途：在未知因子 fail-fast 上线前/例行扫描存量 `experiments` 与 `strategy_library`，输出重启/更新会被拒启/拒存的清单。
- 环境：`dotenv` 绝对路径；`dbManager.getClient()`；只读（不写库/文件）。
- 查询：`experiments` select `id,experiment_name,status,config`（JS **全表无 `.range`/`.limit`/无 ORDER BY**）；`strategy_library` select `id,name,version,definition`（同无分页）。**B12 截断风险**：PostgREST 服务端 max-rows=1000 会使两表超过 1000 行时静默截断（无 error），扫描遗漏后续实验/包。**Rust 契约（Lead 已正式签字，同 B12）**：**Lead 2026-12-24 批准（commit `ce54a2c8`）**：默认按 `id` 排序 keyset/`.range(off,off+999)` 分页拉全（结果完整扫描，避免 JS >1000 行静默漏扫）；登记 **`DIV-M3-TOOLS-002`**（与 golden-dog 批 ≤100+分页同一 B12 批准条目，Lead 将写入 divergence.json）；fixture 用 fake PostgREST 注入 >1000 行验证尾行被扫到。不再保留“严格复刻截断”并行默认。
- 校验集（与 `StrategyEngine.loadStrategies` / `StrategyLibraryService.validateLegs` 同口径）：
  - `FA = getAvailableFactorIds()`（`src/trading-engine/core/FactorBuilder.js`：硬编码基础键 ∪ `new FourMemeFactorAggregator({}).getFactorKeys()`；本机探针 490 个）；`PB = new Set(PreBuyCheckService.getConditionFactorKeys())`（本机探针 82 个；通过空壳捕获 `_buildKnownFactorContext` 的 82 键）；`GM = new Set(GmgnRiskCheckService.getConditionFactorKeys())`（本机探针 28 个 = `GMGN_CONDITION_FACTOR_KEYS`）。
  - 字段→集合：`condition,narrativeCallCondition,narrativePrefetchCondition,narrativeTriggerCondition,cheatCheckCondition` → FA；`preBuyCheckCondition,repeatBuyCheckCondition` → PB；`gmgnCheckCondition` → GM。空/非字符串跳过。
  - 固定键清单见附录 A。**已有 Rust 实现复用（M1-T2）**：`richer_strategy::strategy::constants::{get_available_factor_ids, get_available_factor_ids_from, FA_BASELINE_FACTOR_IDS, PRE_BUY_CONDITION_FACTOR_KEYS, GMGN_CONDITION_FACTOR_KEYS}` 已提供这三套键集（无需另建静态常量）；`FA` 键以 `richer_fa::lifecycle::get_factor_keys(now_ms)` 或 `FA_BASELINE_FACTOR_IDS` 对齐 490 键。
- 校验逻辑 `checkLeg(scope,leg)`：`ev.parseCondition(raw)` + `ev.validateCondition(ast, ids)`（Rust 复用 `richer_strategy::ConditionEvaluator` 既有 API，不另写一套）；invalid → finding `${scope} ${field}: ${errors.join('; ')}`；语法 throw → `${scope} ${field} 语法错误: ...`。另：同腿 `narrativeTriggerCondition` 与 `narrativeCallCondition` 同时非空（`String(x||'').trim()!==''`）→ finding（互斥，更新将被 400/重启拒）。
- 扫描范围：
  - 实验：若 `exp.config?.strategyId` 在场 → 在 `packById` 找包；缺包 → finding `实验[name] strategyId=... 在 strategy_library 无对应策略包（重启将被拒）`；有包 → `scanPackLegs(实验[name]→包[pack.name], pack)`（扫描 definition 的 `buyLegs`/`sellLegs` 双侧）；**注意**：后面又对 `packs` 全量调用 `scanPackLegs(库[lib.name], lib)`，因此被实验引用的坏包会出现重复 finding（源码现状，逐字保留）。
  - 旧形状实验（无 strategyId）：`exp.config?.strategiesConfig || {}` 的 `buyStrategies`/`sellStrategies` 双腿扫描 + 互斥 finding（文案带 `T202 后属旧形状，重启将被拒`）。
- 输出：`experiments: N 行`、`strategy_library: M 策略包`、`════════ 扫描结果 ════════`；无 finding → `✓ 全部条件字段干净——未知因子 fail-fast 上线零拒启风险` exit 0；有 → 每行 `✗ ...`，末尾 `共 N 处未知因子/语法问题（上述实验重启将被拒，库条目更新将被 400）` exit 1。
- 异常：顶层 catch `FATAL ...` exit 1。
- 测试锚：无专属 CLI 单测；关联 `test/_test_unknown_factor_reject.cjs`（A validateCondition 矩阵 / B loadStrategies fail-fast / C preBuy 键集真相源 / D validateLegs 入库防线）与 `_test_strategy_pack.cjs`、`_test_strategy_library_validate_legs.cjs`。Rust 三处（scanner/StrategyEngine/validateLegs）直接共用 `richer-strategy::{ConditionEvaluator,strategy::validate,strategy::constants}` 既有校验 API（如需薄封装只做字段遍历，不复制键集/校验逻辑）并配 fixture `tools.scan_unknown_factors`。
- 迁移归属（B7 修正）：`richer-cli` 子命令 **`scan-unknown-factors`**；校验内核直接复用 `richer-strategy::strategy::{validate,constants}` 与 `richer-strategy::ConditionEvaluator`（已在 M1-T2 落盘），不再建 `richer-analysis::validation` 副本。`_test_unknown_factor_reject.cjs` 亦归 `richer-strategy`（ConditionEvaluator/loadStrategies/键集/validateLegs 全在该 crate）。

---

### 2.5 T5 离线代币分类：`scripts/build-token-profiles.cjs` + 共享分类器

#### 2.5.1 共享分类器 `scripts/shared/token-classifier.js`（710 行）+ `classifier-constants.js`（77 行）
**版本** `CLASSIFIER_VERSION='bsc-v3'`（v2 仅新增涨幅键；v3 新增块砸盘判据 `findBlockDump`/`block_dump`）。
**常量**（`classifier-constants.js`）：
- `MIN_TICKS=10`；`MIN_PRICE_UPDATE_BNB=0.002`（FA `minPriceUpdateBnb` 同值）；`FLOOR_MC=2000`。
- 闪崩：`FLASH_CRASH_WINDOW_MS=8000`、`FLASH_CRASH_DROP_THRESHOLD=-50`、`FLASH_CRASH_REBOUND_K=1.3`。
- 暴力 block：`VIOLENT_BLOCK_PRE_MS=3000`、`VIOLENT_BLOCK_POST_MS=10000`、`VIOLENT_BLOCK_TOP_K=2`、`VIOLENT_BLOCK_DROP_THRESHOLD=-30`。
- 块砸盘：`BLOCK_DUMP_MAX_BLOCKS=2`、`BLOCK_DUMP_DROP_THRESHOLD=-30`。
- `DEFAULT_SCORING_PARAMS`：`qualityMarketCapThreshold 8000, highMcapMarketCapThreshold 15000, pumpDumpPeakSeconds 15, pumpDumpDrawdownPct 60, pumpDumpMinMarketCap 9000, pumpDumpGraduationMinMarketCap 25000, pumpDumpGraduationMaxTicks 50, pumpDumpGraduationMinDrawdownPct -6, washMinMarketCap 4000, highMcapWashMarketCapThreshold 15000, highMcapWashMaxMinRatio 2.2, highMcapWashBlockDropThreshold -40`。
- `OPB_DEFAULTS`：`minTicks 10, idleSeconds 60, bigIdleSeconds 600, bigTickBnb 0.05, minAgeSeconds 10`。
**slim tick 形状**：`{ts(ms), isBuy, bnbAmount, priceBnb>0, priceUsd|null, traderAddress?, blockNumber|null, priceReliable, logIndex?}`；`_priceUsable(tk) = tk.priceReliable && (Number(tk.bnbAmount)||0) >= 0.002 && Number(tk.priceBnb) > 0`（**严格边界**：`bnbAmount >= 0.002` 含等号、`priceBnb > 0` 严格大于；`priceReliable` 要求 `!price_outlier && px>0 && bnb >= MAP_DUST_BNB(0.001)` 含等号）。
**`mapDbTickRow(t)`**：缺 `token_address` 或 `trader_address` 或 `block_time` 不可解析 → null；`{ts:Date.parse(block_time), isBuy:String(trade_type).toLowerCase()==='buy', bnbAmount:+bnb_amount||0, priceBnb:px>0?px:0, priceUsd:t.price_usd!=null?+t.price_usd:null, traderAddress, blockNumber:t.block_number!=null?Number:0, priceReliable: !price_outlier && px>0 && bnb>=0.001, logIndex:t.log_index!=null?Number:null}`。（`MAP_DUST_BNB=0.001` 与分类器 `MIN_PRICE_UPDATE_BNB=0.002` 两级尘门）。
**`findFlashCrashPeriod(ticks,{peakTimeMs=null})`**：仅可用价点；`suffixMax[k]=max(p[k..])`；对每个 j（`pts[j].t >= peakTimeMs` 才可作谷底），滑动窗 **左闭右闭 `[t_j-8000, t_j]`**（源码 `while (left < j && pts[left].t < tj - W) left++`：仅严格早于 `tj-W` 才出窗，**恰 `tj-W` 的点留在窗内**）的最高价 `windowMax`（单调递减双端队列，O(n)）与窗口外紧邻继承价 `inherit = left>0 ? pts[left-1].p : 0`；`high=max(inherit,windowMax)`；若 `(pj-high)/high*100 <= -50` 且 `suffixMax[j+1] <= 1.3*pj` → 返回 `{peakTime: 最高价来源点时间, peakPrice, floorTime:tj, floorPrice:pj}`（最高价来源：`inherit > windowMax && left>0` 取 `left-1`，否则 deque[0]）；否则 null。`hasFlashCrash` 为其非 null。**边界 fixture**：同毫秒多点落在 `tj-W` 边界时闭窗 deque 与半开窗继承价取值可能不同（peakTime/peakPrice 分歧），必须按闭窗实现并测试（探针 `t=0 p=1, t=8000 p=0.4, peakTimeMs=0` → 命中 `{peakTime:0,peakPrice:1,floorTime:8000,floorPrice:0.4}`）。
**`_computeBlockDrops(ticks,flashCrashPeriod)`**：窗口 `[peakTime-3000, floorTime+10000]` 内可用价 tick 按 `blockNumber` 分组（Map 数字键防字符串坑）首价/末价；drop%=(last-first)/first*100；按 drop 升序；无段/无窗 tick → []。`computeMaxBlockDropPct` 取 `drops[0]?.drop ?? 0`。
**`computeViolentCrashBlocks`**：`_topViolentBlocks(drops)` = 前 `TOP_K=2` 且 `drop <= -30` 的 blockNumber[]（number）。
**`findBlockDump(ticks,{maxBlocks=2,dropThreshold=-30})`**：过滤可用价且 `blockNumber!=null` 的索引；按 `(blockNumber, logIndex(仅两侧都有时), ts)` 稳定排序；逐块记末 tick `lastTs/lastPx`；对每个 i≥1（prev=blocks[i-1]）：窗口从 block i 起，连续块号（`blocks[end+1].bn === blocks[end].bn+1`）最多 maxBlocks 个；`dropPct=(blocks[end].lastPx/prev.lastPx - 1)*100`；`<= dropThreshold` 返回 `{peakTime:prev.lastTs, peakPrice:prev.lastPx, floorTime:blocks[end].lastTs, floorPrice:blocks[end].lastPx, blocks:end-i+1, dropPct}`；无 → null。**不看回弹、不限制在最高价后**。
**`computeTickMetrics(ticks,totalSupply=0)`**：遍历 slim ticks（调用方保证 ts 升序）：uniqueTraders（traderAddress 非空）；对可用价 tick：首可用价 `firstUsablePriceBnb`；`highestPriceBnb/Usd` 同 tick 更新；`lastPriceBnb`；`FIRST_WINDOW_MS=9000` 后：`afterFirst9sReliableCount++`、runningMin、`afterFirst9sPeakPrice` 更新时锁 `beforeFirst9sPeakMin=runningMin`；另计 `buyCount/totalBuyBnb/sellCount/totalSellBnb`（**所有带 bnbAmount 的 tick 都计入，不滤尘/不滤 outlier**，isBuy 由字段决定）；输出：`highestPriceBnb, highestPriceUsd, peakIdx, peakTimeSeconds=(ticks[peakIdx].ts-firstTime)/1000, firstTickTime, lastTickTime, lastPriceBnb, uniqueTraders, totalBuyBnb, totalSellBnb, buyCount, sellCount, tickCount, ageSeconds, drawdownFromHighestPct=(last-highest)/highest*100 或 0, maxMarketCap=highestPriceUsd*(totalSupply>0?totalSupply:0), priceChangePct（首行 priceBnb→末价）, firstUsablePriceBnb, maxChangePercent=(highest-firstUsable)/firstUsable*100（firstUsable=0→null）, finalChangePercent 同式, beforePeakMaxMinRatio = afterFirst9sReliableCount>=2 && beforeFirst9sPeakMin>0 && finite ? afterFirst9sPeakPrice/beforeFirst9sPeakMin : null`。空 ticks 不调用（`ticks[peakIdx]`）。
**`isGraduationDump(metrics,config)`**：`maxMarketCap > gradMinMc(25000) && tickCount < gradMaxTicks(50) && !hasFlashCrash && drawdownFromHighestPct >= gradMinDd(-6)`（三阈值均 `config.pumpDumpGraduation* ?? DEFAULT`）。**`isPumpAndDump`**：先 graduation 分支；否则 `peakTimeSeconds <= peakSeconds`（`config.pumpDumpPeakSeconds ?? 15`）、`abs(drawdownFromHighestPct) >= drawdownPct`（`config.pumpDumpDrawdownPct ?? 60`）、`maxMarketCap >= minMarketCap`（`config.pumpDumpMinMarketCap ?? 9000`）。
**`classifyFromMetrics(metrics,config={},options={})` 判定优先级（先到先返）**（**B6 阈值来源逐项**）：
1. `metrics.blockDump && maxMarketCap >= washMinMcap`（`config.washMinMarketCap ?? 4000`）→ **wash**（reason `blockDump(...)`；必须先于 high_mcap_wash）；
2. `hasFlashCrash && maxMarketCap >= highMcapWashThreshold`（`config.highMcapWashMarketCapThreshold ?? 15000`）`&& beforePeakMaxMinRatio != null && >= highMcapWashRatioThreshold`（`config.highMcapWashMaxMinRatio ?? 2.2`）`&& (maxBlockDropPct ?? 0) > highMcapWashBlockDropThreshold`（`config.highMcapWashBlockDropThreshold ?? -40`）→ **high_mcap_wash**（中性）；
3. `hasFlashCrash && maxMarketCap >= washMinMarketCap`（4000）→ **wash**；
4. `isPumpAndDump(metrics,config)` → **pump_dump**；
5. `maxMarketCap >= highMcapThreshold`（`config.highMcapMarketCapThreshold ?? 15000`）→ **high_mcap**；
6. `maxMarketCap >= qualityThreshold`（`config.qualityMarketCapThreshold ?? 8000`）：若 **`maxMarketCap < 9000`（硬编码，不走 config）** 且 `peakTimeSeconds <= peakSeconds`（`config.pumpDumpPeakSeconds ?? 15`）→ **normal**，否则 **quality**；
7. **`maxMarketCap < 6000`（硬编码，不走 config）** → **low_quality**；
8. 否则 **normal**。
（仅以上注明的阈值可被 config 覆盖；`9000`/`6000` 两条硬编码线属源码事实，不得写成可配置。`diagnostic:true` 时返回 reason 文案须逐字复刻，包含实际使用的 `pumpDumpPeakSeconds`、硬编码 `9000`/`6000` 数值与 `maxMarketCap.toFixed(0)` 展开。）
**`classifyToken(ticks,config={},options={})`**：
- `totalSupply=Number(config.totalSupply)||0`；`diagnostic=options.diagnostic===true`。
- `ticks.length < MIN_TICKS(10)` → `low_activity`：`maxMarketCap:0, classInfo:null, flashCrashPeriod:null, blockDump:null, violentCrashBlocks:[], firstTickTime:ticks[0]?.ts ?? null, lastTickTime:ticks[last]?.ts ?? null, maxChangePercent/finalChangePercent` 来自 `ticks.length ? computeTickMetrics : null`（空则 null），reason `low_activity: ticks=${n} < MIN_TICKS=10`（diagnostic）；仍需返回 `reason` 键（非 diagnostic 时 undefined）。
- ≥MIN_TICKS：`metrics=computeTickMetrics`；`peakTimeMs=ticks[peakIdx].ts`；`flashCrashPeriod=findFlashCrashPeriod(ticks,{peakTimeMs})`；`metrics.hasFlashCrash=!!flashCrashPeriod`；`blockDump=findBlockDump(ticks)`；`crashPeriod=flashCrashPeriod||blockDump`；`blockDrops=_computeBlockDrops(ticks,crashPeriod)`；`metrics.violentCrashBlocks=_topViolentBlocks(blockDrops)`；`metrics.maxBlockDropPct=blockDrops[0]?.drop ?? 0`；`classifyFromMetrics`；返回 `{category,maxMarketCap:metrics.maxMarketCap,classInfo:{maxMarketCap,uniqueTraders,totalBuyBnb,totalSellBnb,priceChangePct,drawdownFromHighestPct,highestPriceBnb,highestPriceUsd,buyCount,sellCount,tickCount,peakTimeSeconds,hasFlashCrash}（**恰 13 键，顺序/键名逐字一致**）,reason,flashCrashPeriod:crashPeriod||null,blockDump:metrics.blockDump||null,violentCrashBlocks:metrics.violentCrashBlocks||[],firstTickTime,lastTickTime,maxChangePercent,finalChangePercent}`。
**`computeFirstIdleVisibleAt(ticks,cfg={})`**：
- `minTicks=cfg.minTicks||10`；`idleMs=(cfg.idleSeconds||60)*1000`；`bigIdleMs=(cfg.bigIdleSeconds||600)*1000`；`BIG_BNB=cfg.bigTickBnb ?? 0.05`；构造 `[ts, bnb>=BIG_BNB]`（ts==null 跳过）；`pts.length < minTicks → null`；按 ts 升序稳定排序。
- 触发1 idle：从 i=1 扫描，`i>=minTicks && pts[i].ts - pts[i-1].ts >= idleMs` → `vis1=pts[i-1].ts+idleMs`（首个）；break。
- 触发2 bigIdle：遍历大额 tick i：`fireAt=pts[i].ts+bigIdleMs`；若下一个大额 tick（k>i 且 k<len 且 pts[k][0] < fireAt）→ continue（被下一个大额打破）；否则推进见证指针 j 到 `pts[j].ts >= fireAt`；若 j>=len → break；若 `j+1 >= minTicks` → `vis2=fireAt` break。
- 两者较早在前者；均 null → null（调用方回退 classified_at，保守）。
**停用模块耦合**：该文件为零 require 纯模块，无 narrative/gmgn/DB/网络；与在线 OPB（不迁）共用的唯一关系是 `mapDbTickRow`/`classifyFromMetrics` 同源口径——迁移后离线路径单独使用，须保持 bit 相同。
**测试锚**：`test/_test_build_token_profiles.cjs` C 段（分类器经输出行锁）、`_test_wallet_profile_builder.cjs` 间接；分类器无独立单测文件（历史靠 OPB/脚本回归）。Rust 必须补纯函数 fixture：`tools.token_classifier`（逐函数/全阈值边界/诊断 reason/块砸盘/闪崩/IDOL 可见时刻；**必含**：`maxMarketCap=8999/9000` 与 `5999/6000` 硬编码恰线、`config.qualityMarketCapThreshold` 覆盖 8000 时 9000 线仍硬编码、`pumpDumpPeakSeconds` config 覆盖后 9000 早期峰门、**闪崩窗 `tj-W` 恰边界 + 同毫秒多点闭窗**、`priceBnb=0` vs `bnbAmount=0.002` 恰线、`classInfo` 13 键）。

#### 2.5.2 `build-token-profiles.cjs`（315 行）
- **CLI**：`--experiment <id>`、`--days <N>`（可同时给，取并集；至少给一个否则 exit 1 打印提示）、`--resume <file>`；未知参数 exit 1；`days != null && !(finite && >0)` exit 1。导出 `main({argv,chunkTokens})`、`tokenCreateKeysetFilter`、`forEachTokenCreatePage`、`universeFingerprint`、`readResumeFile`、`CHUNK_TOKENS_DEFAULT=2000`（单测 require 时 `require.main !== module` 不执行；错误时 `main().catch` 打印 `FATAL message stack` exit 1）。
- **全集**：
  - `--experiment`：查 `experiments` select id,config where id `.single()`（不存在 exit 1）；config 若是字符串先 `JSON.parse`；`srcId=(cfg.backtest?.sourceExperimentId)||expId`；打印 `实验 <前8> → 代币源实验 <前8>`。分页 `experiment_tokens` select `token_address, raw_api_data, created_at` where exp，`order created_at asc, token_address asc`，`range(off, off+999)`；遍历按顺序 `meta.set(token_address, Number(raw_api_data?.totalSupply) 若 finite>0 否则 0)`（同 token 多行后见覆盖）；打印 `--experiment token ${meta.size}`。
  - `--days`：查 `wss_price_ticks` select id,block_time `order id desc limit 1`；`latestMs=Date.parse(latest[0].block_time)`；`sinceMs=latestMs-days*86400000`；加载 `FLAP_TOTAL_SUPPLY`（1e9）与 `GANG_TOTAL_SUPPLY`（1e9）常量；`forEachTokenCreatePage({sinceMs,untilMs:latestMs}, onPage)`：按天切片（`slices=max(1,ceil((until-since)/86400000))`；末片上界 `untilMs+1` 开区间）；每片 `wss_events` select `token_address,platform,payload,block_time` where `kind='token_create'`，`.gte(block_time, fromIso).lt(block_time, toIso)`，`order block_time asc, token_address asc`，`.limit(1000)`；非首页加 `.or(tokenCreateKeysetFilter(cursor))`（`block_time.gt.<bt>,and(block_time.eq.<bt>,token_address.gt.<addr>)`）；`data.length<1000` 结束；下一页 cursor=最后行 `{bt:block_time,addr:token_address}`。onPage：`supply = platform==='flap' ? FLAP : platform==='gang' ? GANG : Number(payload?.totalSupply)`；`if (!meta.has(addr)) meta.set(addr, finite(supply)>0?supply:0); n++`（先见优先，不覆盖 experiment）。打印 `--days N：自最新 ticks <bt> 回溯至 <sinceIso>，新建 token n`。
  - `tokenList=[...meta.keys()].sort((a,b)=>a<b?-1:a>b?1:0)`（按地址码点升序，供块界可复现）；**协议行** `console.log(`token 全集 ${tokenList.length}`)`（无后缀）。
- **续跑文件**（`--resume <file>`）：`fingerprint = '# universe=<len> first=<tokenList[0]||''> last=<tokenList[last]||''> chunk=<chunkTokens> classifier=<CLASSIFIER_VERSION>'`；`readResumeFile(file,fp)`：不存在返回空 set；逐行 `trim` 后跳过空行；首个 `#` 行（`head`）必须与 fp **完全相等**（否则 throw 指纹不符拒绝）；**后续以 `#` 开头的行直接 `continue` 忽略（不作指纹比较、不判非法）**；其余非 `#` 行须匹配 `/^\d+$/`（否则 throw `续跑文件格式非法（非块号行）`）并加入 done；无首行 `#` throw `续跑文件缺首行指纹`；返回 done Set；主流程若文件不存在先写 `fp+'\n'`；`done.size` 时打印 `[续跑] ... 已完成 N 块，跳过`。
- **流式分块**：`chunkCount=ceil(tokenList.length/chunkTokens)`；按块 c：跳过 done；`part=tokenList.slice(c*chunk,(c+1)*chunk)`；`slimByTok=Map`；每批 100 token（TICK_BATCH=100）查 `wss_price_ticks` select `token_address,trader_address,trade_type,block_time,block_number,log_index,bnb_amount,price_bnb,price_usd,price_outlier` `.in('token_address',batch).order('block_time',{ascending:true}).range(off, off+999)`（TICK_PAGE=1000，逐页直到 <1000）；逐行 `mapDbTickRow(t)` 有效则 push 到 `slimByTok.get(token_address)`；查询 error throw `ticks 查询失败: ...`。
  - 每 token 数组排序：`ts asc, blockNumber asc, (logIndex ?? 0) asc`（**链上真序**）。
  - 分类：`nowIso=new Date().toISOString()`；有 tick 的：`r=classifyToken(ticks,{totalSupply:meta.get(addr)||0},{diagnostic:true})`；`visMs=computeFirstIdleVisibleAt(ticks)`；`dist[r.category]++`；`buildProfileRow(addr,r,visMs,nowIso)`；无 tick 的（part 中不在 slimByTok）：`dist.low_activity++`；`buildNoTickRow(addr,nowIso)`。
  - `buildProfileRow` 字段：`{token_address:addr, category:r.category, source:'offline', classifier_version:CLASSIFIER_VERSION, classified_at:nowIso, category_visible_at: visMs!=null?ISO(visMs):nowIso, peak_mcap_usd:r.maxMarketCap||0, max_change_percent:r.maxChangePercent??null, final_change_percent:r.finalChangePercent??null, profile:{version:1, category, source:'offline', classified_at, classifier_version, max_market_cap_usd:r.maxMarketCap||0, max_change_percent, final_change_percent, class_info:r.classInfo, config_snapshot:{qualityMarketCapThreshold:8000}, reason:r.reason||null, category_visible_at, flash_crash_period:r.flashCrashPeriod||null, block_dump:r.blockDump||null, violent_crash_blocks:r.violentCrashBlocks||[], first_tick_time:r.firstTickTime?ISO:null, last_tick_time:r.lastTickTime?ISO:null, conflict:null}}`。
  - `buildNoTickRow`：以上同形，category/source 等 `low_activity`，`peak_mcap_usd:0`，`class_info:null`，`reason:'low_activity: 无 ticks'`，`flash_crash_period:null, block_dump:null, violent_crash_blocks:[]`，first/last null，`config_snapshot` 省略（注意源码无该键）——迁移逐键对齐。
  - upsert：`token_profiles` upsert rows 每 100 行一批 `{onConflict:'token_address'}`；error throw `token_profiles 写入失败: ...`；**全部批成功后才** `appendFileSync(resumeFile, `${c}\n`)`（半途失败整块重做，幂等）。
  - 进度行：`[进度] 块 <doneChunks>/<chunkCount-done.size>（累计 token <min((c+1)*chunk, len)>/<len>）ticks <totalTicks> 已写 <written>（<el>s[，均 <x.x>s/块]）`（doneChunks=c+1-已完成≤c 的块数）。
- **收尾输出（协议行）**：`ticks ${totalTicks} / ${tokensWithTicks} token（${fetchMs}ms）`；`写入 token_profiles ${written} 行（source=offline, ${CLASSIFIER_VERSION}）`；`── 分类分布 ──`；分类分布行 `  ${cat.padEnd(16)} ${String(n).padStart(4)}`（按 n 降序）。
- 退出：成功（含空全集）0。**错误路径分流（B10-5）**：参数校验（未知参数 `:172` / 缺 exp|days `:174` / `--days` 非法 `:175`）、实验不存在（`:184`）直接 `process.exit(1)`（不进入 main catch，无 `FATAL` 前缀）；运行期查询/写库/续跑校验 throw 由 `main().catch` 打印 `FATAL message stack` exit 1——退出码同为 1，但 stdout/stderr 文案不同，fixture 须分别锁。
- 性能/批量：`--days` 大窗须 `NODE_OPTIONS=--max-old-space-size=8192`；单块 2000 token 内存 = 该块全部 slim ticks + 分类结果（块完成即释放）；`TICK_BATCH=100` 地址 `.in`；`TICK_PAGE=1000`；`CREATE_PAGE=1000`；`UPSERT_BATCH=100`；查询失败即抛（不吞）。
- 测试锚：`test/_test_build_token_profiles.cjs`（488 行，内存迷你 PostgREST 桩；A `tokenCreateKeysetFilter`；B `--days` 按天切片 45 片+同秒行组 1205 行跨页不漏、窗闭区间、发行量三口径；C 分块流式 2000/7/1 三跑 upsert 逐键相同、重票 2500 tick 多页、输出协议行经 `parseTokenProfileRun` 解析；D `--experiment` 源解析/多页/同 token 多行/涨幅基数 totalSupply；E 断点续跑中途失败块不记、resume 零重查、upsert 第二批失败整块重做；F 续跑指纹不符/缺头/非法行拒跑零写）。
- 输出协议解析锚：`scripts/daily-model-update/lib/parse.js` `parseTokenProfileRun` 正则（与 `test/_test_daily_parse_summary.cjs` 锁）：
  - `/^token 全集\s+(\d+)$/m` → tokens
  - `/^ticks\s+(\d+)\s*\/\s*(\d+)\s*token（(\d+)ms）/m` → ticks/tokens_with_ticks/fetch_ms
  - `/^写入 token_profiles\s+(\d+)\s*行（source=offline,\s*([^）]+)）/m` → written/classifier_version
  - `/^ {2}([a-z_]+) +(\d+) *$/gm` → category_counts（两空格行首锚定）。
- 迁移归属（B7/B8 修正）：`build-token-profiles` CLI → `richer-cli` 子命令；`token-classifier` / constants → `richer-analysis::token_classifier`（纯模块，放 analysis 即可；不依赖 richer-fa）；`parse.js` 协议解析 → `richer-cli::daily_parse`（或测试 fixture 锁定），不进 richer-strategy。

---

### 2.6 T6 离线钱包画像：`scripts/build-wallet-profiles.cjs` + 共享模块

#### 2.6.1 依赖纯模块
- `scripts/wallet-profiles/lib/data-fetcher.js`（100 行）：`SELECT_COLS='id, token_address, trade_type, trader_address, sender_address, price_bnb, price_usd, bnb_amount, token_amount, block_number, block_time, received_at, tx_hash, price_outlier'`；`PAGE_SIZE=1000`；`queryWithRetry(fn,maxRetries=6)`（fn 内必须 throw；循环 `attempt=1..6`，仅 `attempt<maxRetries` 时 sleep → **最多 5 次 sleep：1/2/4/8/16s，总请求 6 次，无 32s**；重试耗尽 rethrow）；`fetchTicksPageAfter(sb,afterId)`：`wss_price_ticks` select SELECT_COLS order id asc limit 1000（afterId!=null 则 `gt('id',afterId)`），error throw，页后 `sleep(200)`；`fetchMaxTickId(sb)`：`select('id').order('id',{ascending:false}).limit(1)` → `Number(row.id)` 或 null。
- `scripts/wallet-profiles/lib/tick-data-cache.js`（353 行，`GlobalTickCache`）：
  - 文件：`<cwd>/data/tick-cache/global-wallet-profiles.jsonl.gz` + `.meta.json`（`{maxId,rows,gzipBytes,savedAt,columnsTag}`）；meta 原子写 tmp+rename；cache 数据 gzip JSONL。
  - `forEachTick({fetchPage, dbMaxId, visit, onPageGap, columnsTag})`：校验 fetchPage/visit 为函数；读 meta；`dataExists && meta && meta.gzipBytes===size`；失配→删 cache 全量 MISS；`columnsTag != null && meta.columnsTag !== columnsTag` → 删 cache 全量 MISS（防加列后旧行缺列）；`dbMaxId` 异常 → 保守用 cache（`_streamOnly`）；`dbMax=null`（表空）→ 删 cache MISS；`dbMax < meta.maxId`（回缩）→ MISS；**`columnsTag` quirk（B10-3）**：初次 MISS 分支 `_fullFetch({...,columnsTag})` 会传 tag，但 `dbMax=null`（表空）与 `dbMax<meta.maxId`（回缩）两个 MISS 分支调用 `_fullFetch({...,gap})` **未传 `columnsTag`**（`tick-data-cache.js:152-159`）→ meta `columnsTag:null` → 下次带 `columnsTag` 的调用必判漂移再全量重拉一次。Rust 默认严格复刻（meta 写 null，登记 OQ-5/divergence；Lead 如批准修则两处补传 columnsTag，JS+Rust 同改）；`===` → FRESH（`source:'fresh'` 仅流式 visit）；`>` → STALE（先流式旧行 visit+原样字节透传给 tmp，再增量 `fetchPage(oldMaxId)` 拉取 visit+写 tmp → rename+meta；返回 `{source:'stale'}`）。MISS 全量分页 `fetchPage(afterId)` 直到空数组或 null；每页写 tmp、更新 maxId、`_drainIfNeeded(gz)`（writableLength>4MB await drain）、`await gap()`。返回 `{source:'miss'|'fresh'|'stale', rows, maxId}`。
  - 流式读：readline + gunzip；显式监听 source/gunzip error（防 readline 静默截断）；每 2000 行 `await gap()`；`JSON.parse` 行→onRow(row,line)；损坏→删除 cache 后 throw（FRESH 失败）或旧行读阶段失败删 cache 并 throw（STALE）；增量阶段失败只清 tmp 保留原 cache。写路径异常销毁/清 tmp 重抛。
  - 测试锚：无独立 `_test_global_tick_cache.cjs`（历史靠 `build-wallet-profiles` 真实跑）；Rust 需自建 state machine fixture（MISS/FRESH/STALE/columnsTag/size 失配/表回缩/损坏/背压/visiting throw）。
- `src/services/wallet-profile-builder.js`（395 行）：`buildProfileFromTicks(ticks, tokenProfilesMap, opts)`（`opts.largeTradeBnb` 默认 1.0、`effectiveTradeBnb` 默认 0.4、`asOfMs` 默认 null、`recentMs` 默认 `BAD_ACTION_RECENT_MS`）；输出 profile 字段（tokenCount/totalBnb/平均桶/bad_action 等）；`mergeOfflineProfile`/`amountBucket`/常量 `BAD_BUY_BNB=0.1, BAD_SELL_BNB=0.02, TIER2_SELL_LO_BNB=0.6, TIER2_SELL_HI_BNB=2.0, BAD_BUY_EARLY_MS=60000, AVG_AGG_GAP_MS=5000` 等。完整算法归 M3 analysis TPA spec，本 spec 只锁 CLI 输入：ticks 为 DB 行（含 `token_address, bnb_amount, price_usd, trade_type, block_time, block_number`），tokenProfiles map 的值为 `normalizeTokenProfileRow` 产物。
- 三特性纯模块（`low-level-bad-action.js`/`good-action.js`/`tiny-level-bad-action.js`）：`computeX(ticks,tpMap,config=DEFAULT_CONFIG)`；在 `profile` 上挂 `profile.lowLevelBadAction/goodAction/tinyLevelBadAction`。默认 enabled，纯观察不进 scorer；tiny 与 low 共用 `computeLowLevelBadAction`（阈值 0.2/0.2）。
- `token_profiles` 归一（`fetchTokenProfiles`/`normalizeTokenProfileRow`）：查 `token_profiles` select `token_address,category,profile`，100 token/批 `.in`，`queryWithRetry`；错误 throw；归一 `{category: r.category||p.category||null, flashCrashPeriod: p.flash_crash_period||null, violentCrashBlocks: p.violent_crash_blocks||[], firstTickTime: ftRaw!=null ? (string?Date.parse:ftRaw) : null}`；缺失 token 映射为 null；批查仅 `client.from(...)` 不对 rows 排序。

#### 2.6.2 `build-wallet-profiles.cjs`（362 行）
- **CLI**（`arg(name,def)`：`--x v` 或 `--x`→true；未知参数不校验）：`--threshold 3`（须 finite ≥1）；`--days N`（可选；须 finite >0；**`--days` 无值→`arg` 返回 `true` → `DAYS` 置 `null` 走全历史，不报错**）；`--dry-run`；`--resume`（boolean）。**参数校验在模块顶层 `if (!Number.isFinite(THRESHOLD)||THRESHOLD<1) throw ...` / `DAYS` 非法 throw**（`build-wallet-profiles.cjs:69-70`，在 `main()` 之外，**未进入 `main().catch`** → Node 打印原始 stack，无 `build-wallet-profiles 失败:` 前缀，退出码 1）。
- 路径（均相对 `process.cwd()`）：`data/offline-cache/_spill/`（64 桶 jsonl）、`data/offline-cache/_build_rows_checkpoint.jsonl.gz`、`data/offline-cache/wallet_offline_profiles.jsonl.gz`（TPA 文件缓存失效标记，完成后删除）。
- 常量：`BUCKETS=64`；`TOKEN_BATCH=100`；`UPSERT_BATCH=200`；`MAX_TOTAL_TICKS=20_000_000`；`PROGRESS_EVERY=1_000_000`。
- `sinceMs = DAYS != null ? Date.now() - DAYS*86400000 : null`（**墙钟**，与 token 分类器 `--days` 不同）。
- `walletKey(t)=t.sender_address || t.trader_address`；`makeVisitor(sinceMs,onTick,label)`：每次 visit `seen++`，>20M throw（护栏）；每 1M 行打进度；跳过 `!w || !t.token_address || t.price_outlier`；`btMs=new Date(t.block_time).getTime()`；`btMs` 为 NaN 时 `btMs < sinceMs` 为 false → **NaN 时间行会进入 onTick（不会像 `block_time` 缺失预期跳过）**；`sinceMs != null && btMs < sinceMs` 才跳过；调 `onTick(t,btMs,w)`。
- **`--resume`**：ckpt 不存在 throw；gunzip 流式 readline 全量读回 rows（内存数组；**注意该 readline 未显式监听 gunzip error，与 `_streamRead` 不同——损坏流可能被静默截断/不报错**，登记 quirk）；`upsertProfiles(sb(), rows)`；删除 `OFFLINE_CACHE` 与 `CKPT`；打印 `[resume] 完成：...`；return（跳过阶段1–4，也不删 spill）。
- **阶段1 count**：`new GlobalTickCache()`；`forEachTick({fetchPage:afterId=>fetchTicksPageAfter(sb(),afterId), dbMaxId:()=>fetchMaxTickId(sb()), columnsTag:SELECT_COLS, visit:makeVisitor(sinceMs, (t,bt,w)=>{walletStat.count++},'count')})`；`walletStat: Map<w,{count}>`；`hfSet={w|count>=THRESHOLD}`；打印协议行 `[阶段1] ${c1.source} ${c1.rows} 行 / ${(walletStat.size/10000).toFixed(1)} 万 wallet / HF(count≥${THRESHOLD})=${hfSet.size} / ${seconds}s`。
- **阶段2 spill**：删除重建 `SPILL_DIR`；创建 64 个 `bucket-XX.jsonl` 写流；监听 `error` 收集 `spillErr`（无监听会 unhandled crash）；`drainBuckets`：若 spillErr throw；收集 `writableLength > 4MB` 的流 `await once(ws,'drain')`；`allTokens=Set`；第二遍 `forEachTick`（`onPageGap: drainBuckets`）：`makeVisitor(sinceMs,(t,bt,w)=>{ if(!hfSet.has(w))return; allTokens.add(t.token_address); bucketStreams[bucketOf(w)].write(JSON.stringify([t.token_address,t.bnb_amount,t.price_usd,t.trade_type,t.block_time,t.block_number,w])+'\n'); },'spill')`；`bucketOf(addr)`：`h=(h*31+charCode)|0` 转 32 位，`Math.abs(h)%64`。结束后 `end` 等 finish；若 spillErr throw；打印协议行 `[阶段2] ${c2.source} ${c2.rows} 行 / HF ticks spill ${MB}MB / tokens=${allTokens.size} / ${s}s`。
- **阶段3**：`fetchTokenProfiles(sb, allTokens)`；打印 `[阶段3] ${allTokens.size} token → 有分类行 ${tpHit}（${pct}%）/ ${s}s`（pct 1 位小数）。
- **阶段4**：按 b=0..63：readline 读桶行 JSON 数组解构 `[token_address,bnb_amount,price_usd,trade_type,block_time,block_number,wallet]`；`byWallet` 分组（tick 对象不含 wallet）；对每个 wallet：`maxBt = max Date.parse(tick.block_time)`；`profile=buildProfileFromTicks(ticks,tpMap,{asOfMs:null})`（largeTradeBnb 默认 1.0）；挂三特性；`nowIso`；row `{address:addr, data_through:new Date(maxBt).toISOString(), computed_at:nowIso, profile, updated_at:nowIso}`；删桶文件（progressive free）；每 8 桶/末桶打印 `桶 X/64 完成（rows=N）`。打印协议行 `[阶段4] ${rows.length} 个 HF 钱包 profile / ${s}s`；打印样例行（有 rows 时）。
- **dry-run**：删除 SPILL_DIR；打印 `[dry-run] 完成：HF=${rows.length}，未写表、未写 checkpoint`；返回（不删 offline cache/ckpt）。
- **阶段5**：`writeCheckpoint(rows)`（生成器逐行 JSON.stringify + gzip + pipeline 到 CKPT；不物化全字符串）；`upsertProfiles`（200/批，`upsert(...,{onConflict:'address'})` + `queryWithRetry(...,3)`，每批打印 `  upsert n/total`）；删除 `OFFLINE_CACHE`、`CKPT`、`SPILL_DIR`；协议完成行 `=== 完成 === upsert ${rows.length} 行（threshold=${THRESHOLD} days=${DAYS!=null?DAYS:'全历史'}）/ offline cache 已失效 / checkpoint + spill 已清理`。
- 退出（B10-2 分流）：成功 0/`--resume` 成功 0。**参数非法** = 顶层未捕获 throw → 原始 stack（无 `build-wallet-profiles 失败:` 前缀），exit 1；**运行期异常**（ckpt 缺失、护栏 >20M、查询/写库失败等 throw）→ `main().catch` 打印 `build-wallet-profiles 失败: message` + stack，exit 1。
- 性能：需 `NODE_OPTIONS=--max-old-space-size=12288`；两遍全表扫描 + 64 桶 spill；页间歇 200ms；`MAX_TOTAL_TICKS` 护栏。
- 输出协议正则（`parse.js` `parseWalletProfilesRun`）：
  - `/\[阶段1\]\s*(\w+)\s+(\d+)\s+行.*?HF\(count≥(\d+)\)=(\d+)/` → cache_source/rows_scanned/threshold/high_freq_found
  - `/\[阶段3\]\s+(\d+)\s+token → 有分类行\s+(\d+)/` → tp_tokens/tp_hit
  - `/\[阶段4\]\s+(\d+)\s+个 HF 钱包 profile/` → hf_profiles
  - `/===\s*完成\s*===\s*upsert\s+(\d+)\s+行/` → upserted（避开 `  upsert 200/N` 进度行）
- 测试锚：`test/_test_wallet_profile_builder.cjs`（390 行 builder 11 组：amountBucket 边界、per-token max 分桶、bad_buy/bad_sell/Tier2/FIFO hold/AVG_AGG_GAP/mergeOfflineProfile 哨兵等）；`_test_daily_parse_summary.cjs` 锁协议；GlobalTickCache 无单测。`_test_wallet_scorer.cjs` 等 TPA 相关归 M3 analysis。Rust 建议 fixture `tools.global_tick_cache`、`tools.build_wallet_profiles_stages`、`tools.daily_parse_wallet`。
- 迁移归属：CLI/分块/spill/checkpoint/resume → `richer-cli`（可用 Rust 流式 gzip/本地文件；阶段聚合可用临时文件或分桶）；画像纯函数 → `richer-analysis`（wallet profile builder + 三特性）；`GlobalTickCache` 可归 `richer-cli::tick_cache` 或 `richer-core`（纯 state machine + 注入 IO）。

---

### 2.7 T7 GMGN 画像工具：`scripts/build-gmgn-wallet-profiles.cjs` + `scripts/gmgn-token-forensics.cjs`

#### 2.7.1 `build-gmgn-wallet-profiles.cjs`（270 行，182 跑，外部 API 写表）
- **CLI**（`arg` 同款；`--commit` bool）：`--days 14`、`--since-id 0`（>0 用 id 下界替代 block_time 过滤）、`--limit 1000`、`--min-bnb 0.01`、`--rank-by tokens|trades|bnb`、`--period 30d|7d`、`--interval-ms 400`、`--refresh-days 7`、`--max-ban 5`、`--commit`。校验：days/limit/min-bnb/interval-ms/refresh-days finite>0、rank-by 域、period 域、`process.env.GMGN_API_KEY` 必填（否则模块顶层 throw exit 1）；`max-ban`/`since-id` 未校验。
- **依赖**：`GMGNPortfolioAPI`（`src/core/gmgn-api/portfolio-api.js`）：`getWalletStats('bsc', addr, PERIOD)` → `GET https://openapi.gmgn.ai/v1/user/wallet_stats?chain=bsc&wallet_address=<addr>&period=<period>&timestamp=<sec>&client_id=<uuid>`，header `X-APIKEY`；response `{code:0,data:{common:{tags,created_at,fund_from_address}, pnl_stat:{token_num,winrate}, buy,sell,realized_profit,last_timestamp,native_balance_bnb,...}}`；`BaseGMGNAPI` 自动重试仅当 `apiError ∈ {RATE_LIMIT_EXCEEDED, RATE_LIMIT_BANNED}` 且 `x-ratelimit-reset` 等待 ≤5000ms（最多 1 次）；`GMGN_SOCKS_PROXY` 可选；DNS 预解析；错误 `GMGNAPIError{method,path,status,apiCode,apiError,apiMessage,resetAtUnix}`。
- **流程**：
  - `--commit` 前预检：`gmgn_wallet_profiles.select('buy_count').limit(1)` 有 error → throw 提示表结构须新列（旧表 DROP 重建）。
  - **阶段1 `collectWallets`**：`since = now - DAYS*86400*1000`（墙钟 ISO）；循环分页：`wss_price_ticks` select `id,token_address,sender_address,trader_address,bnb_amount`，`.in('trade_type',['buy','sell'])`、`.gte('bnb_amount',MIN_BNB)`、order id asc limit 1000；`SINCE_ID>0 → gte('id',SINCE_ID)` 否则 `gt('block_time',since)`；`afterId!=null → gt('id',afterId)`；遍历行 `w=walletOf(r)`（sender||trader lower）、`tok=lower(token_address)`；跳过缺 w/tok；`stat[w]={trades++,bnb+=Number(bnb_amount),tokens:Set.add(tok)}`；`afterId=r.id`；页后 sleep 200ms；`page.length<1000` 结束；`\r[scan] rows= wallets=` 进度；返回 `{stat,rowsScanned}`；`stat.size===0` 打印退出（0）。
  - `rankKey`：tokens→`tokens.size`，trades→`trades`，bnb→`bnb`；降序 sort（tie 保持 Map 插入序=id 升序首见）；打印 top20 与 `抓取面=targets.length/stat.size 钱包，覆盖窗内成交额 X%`；`targets=ranked.slice(0,LIMIT)`；非 `--commit` 打印 `[dry-run]` 返回 0（不读表/不 API）。
  - **阶段2 `existingRows(targets)`**：50/批 select `address,fetched_at,fetch_count` `.in('address',batch)`；表不存在 error（`/relation .* does not exist|Could not find the table/i`）→ throw 指定 migrations 文件；其他 error throw；`prevCount[addr]=fetch_count||0`；`freshSince=now - REFRESH_DAYS*86400*1000`；`fetched_at > freshSince` → fresh（严格 >）；返回 `{fresh,prevCount}`；`todo=targets.filter(!fresh)`；打印 `[inc] 表内新鲜跳过 X，待拉 Y`。
  - **阶段3 逐钱包**：对每个 todo：`api.getWalletStats('bsc', addr, PERIOD)`；捕获 RATE_LIMIT：`banStreak++`，打印 `[429] ...（第 k/MAX_BAN 轮）→ 暂停 30s`；`banStreak >= MAX_BAN` → `flush(true).catch(()=>{})`，打印 `[stop]`，`process.exit(2)`；否则 sleep 30000，`i--` 重试本钱包（continue）；其他错误 → `fail++`（前 5 次或每 50 次打印），sleep INTERVAL_MS，continue。成功 `apiRow(addr,data,prevCount.get(addr)||0)`：`num(v)=Number.isFinite(Number(v))?Number(v):null`（**精确语义**：`undefined`→`Number(undefined)=NaN`→`null`；`null`→`Number(null)=0` 有限→**变为 0**；`''`→0；注意源码语义）；字段 `{address, tags: Array.isArray(common.tags)?common.tags.map(String):[], created_at_sec:num(common.created_at), fund_from_address: common.fund_from_address?lower:null, stats_period:PERIOD, buy_count:num(data?.buy), sell_count:num(data?.sell), token_num:num(pnl.token_num), realized_profit:num(data?.realized_profit), winrate:num(pnl.winrate), last_active_sec:num(data?.last_timestamp), native_balance_bnb:num(data?.native_balance_bnb), fetched_at:ISO now, fetch_count:(prevCount||0)+1}`；`empty` 计数（created_at_sec==null && tags empty && buy_count==null）；`pending.push(row)`；`ok++`；`banStreak=0`；`flush(false)`（pending<50 不刷；达到 50 `upsert(batch,{onConflict:'address'})`）；upsert 异常 → 打印 `[fatal]` 不落表行丢弃、`process.exit(3)`；每 10 个或最后打印 `\r[fetch] ...`；每钱包 `sleep(INTERVAL_MS)`。
  - 结束 `await flush(true)`（**不在 try/catch 内**）；打印 `[done] ... ok=X（空数据行 Y）fail=Z`；`fail > 0 && fail/todo.length > 0.2` → 打印 `[warn]` 并 `process.exit(1)`；否则 0。**注意 B10-4**：循环内 `flush(false)` 失败被 try/catch 包住 → 打印 `[fatal]` 并 `process.exit(3)`；而末尾 `flush(true)` 失败会落到外层 `.catch(e => { console.error('[fatal]', e); process.exit(1); })`（`:263,270`）→ **exit 1（不是 3）**，且 `pending` 行未落。
- 退出码：参数/预检/`--commit` 表探测/外层异常 throw → exit 1；连续限流停机 exit 2；**循环内 `flush(false)` upsert 失败 exit 3**；末尾 `flush(true)` upsert 失败 → 外层 catch exit 1；失败率 >20% exit 1；成功/dry/空钱包 0。
- 测试锚：无专属单测（GMGN API 客户端相关 `_test_gmgn_wallet_stats_layer.cjs` / `_test_gmgn_wallet_stats_service.cjs` 是引擎门层，不是本脚本）；`gmgn_wallet_profiles` 表结构迁移 SQL `migrations/create_gmgn_wallet_profiles.sql`。Rust 需补 fixture/mock HTTP：`tools.gmgn_profiles_row`、`tools.gmgn_profiles_rank`、`tools.gmgn_rate_limit_exits`。
- 迁移归属：`richer-cli` 子命令 + **`richer-cli::gmgn_client`**（**OQ-2 CLOSED，Lead 2026-12-24 确认默认**：最小 `GET /v1/user/wallet_stats`，Normal Auth；重试/限流/错误映射；不依赖引擎 GMGN 门服务）。Gate 0 剔除的是引擎内 `gmgnWalletStats` 门服务，本离线回填工具属 M3 工具；不再保留 JS 回填并行的备选（如后续变更需 Lead 另裁）。

#### 2.7.2 `gmgn-token-forensics.cjs`（169 行，只读为主；`--fetch-miss` 写表）
- **CLI**：`--token <0x40hex>` 必填（不合法顶层 throw exit 1）；`--anchor <ISO>`；`--window <sec>`（默认 0，`parseFloat||0`）；`--fetch-miss`（boolean）；未知参数忽略（`arg` 无校验）。
- **查询**：
  - `wss_events` select `kind,block_time,payload,platform` where token `.limit(10)`（无 order/kind 过滤；找 `kind==='token_create'` 首个；打印 `票：name(symbol) platform 创建 block_time`）。
  - `wss_price_ticks` select `block_time,trade_type,sender_address,trader_address,bnb_amount,price_bnb` where token `order block_time asc` `.range(off,off+999)` 翻页（无上限）；无 ticks 打印 `无 ticks` exit 1。
  - 锚窗过滤仅当 `ANCHOR && WINDOW_SEC > 0`：`[anchorMs - window*1000, anchorMs]` 闭区间（仅 `--anchor` 无 `--window` 时**不过滤**——源码现状）。
- **盘面形状**：buys/sells count & Σ bnb；首末 `block_time.slice(5,19)`；px 为 `price_bnb>0` 的 tick 数组；**若 `px.length > 1`（可靠价 tick 数 >1，不是价格 >1）** 打印 min/max/涨幅 `(mx/mn-1)*100` 与 last（科学计数 2 位）。**查询错误 quirk**：`wss_events`/`wss_price_ticks`/`gmgn_wallet_profiles` 查询均只解构 `{data}`/`{data:page}` 未检查 `error`——DB 错误时 `data` 为 null → 可能落到“无 ticks”exit 1 或空画像/全 miss 掩盖 DB 错；Rust 默认严格复刻并登记 OQ-5（如 Lead 批准修则检查 error fail-loud，JS+Rust 同改）。
- **参与者汇总**：wallet=`(sender_address||trader_address||'').lower`；聚合 `{buy,sell,buyN,sellN,first:min(block_time)}`（字符串比较）；钱包列表；`gmgn_wallet_profiles` 50/批 select `address,tags,created_at_sec,token_num,realized_profit,winrate,last_active_sec` `.in('address',batch)`；prof 以 lower address 索引；miss 列表；打印 hit/miss。
- **`--fetch-miss`**：`GMGNPortfolioAPI({apiKey:process.env.GMGN_API_KEY,timeout:15000})`（缺 key 调用时错）；miss 按案内 `buy+sell` 降序 top20；逐个 `getWalletStats('bsc', w, '30d')`；构造 row（与 build-gmgn 同形但 `fund_from_address:c.fund_from_address||null` 未 lower、`fetch_count:1`、`tags` 非 String map）；`gmgn_wallet_profiles.upsert(row,{onConflict:'address'})`；失败打印 `[fail]` 继续；每钱包 sleep 400ms；成功后 `prof.set(w,row)`。
- **分布统计**（hitRows）：BOT tags `['gmgn','gmgn_go','arbitrager']` 命中数/占比；token_num finite 排序，`median=arr[Math.floor((len-1)/2)]`（下中位；p90 索引 `Math.floor(len*0.9)`）；realized_profit finite 数组 loser (<0) 与小亏 `(-2000,0]`；young：`created_at_sec>0 && nowSec - created_at_sec <= 30*86400`（nowSec=Date.now()/1000）；withAge；盈亏 Σ；last_active_sec 相同秒计数 ≥3 的“同秒停机组”按 count 降序；打印格式见源码（`bot 标签 x/y（z%） | 30d 票数 p50= p90= max=`, `亏损 l/r | 小亏打工带...`, `≤30d 新号 ...`, `同秒停机组(≥3): ...`）。
- **top15**：按案内 `buy+sell` 降序前 15；打印 `wallet 案内买xB/n 卖xB/n net=... 首现HH:MM:SS | 30d票= 盈亏=$ wr=% [tags] last:...`（缺画像 MISS）。
- **锚窗 top-N 聚合**：`selectTopBuyers(ticks)`（默认 topN=10、minBuyBnb=0.01，按买额聚合后筛、买额 Round 4 位）→ `aggregateParticipantProfile(top, prof, {nowSec:Math.floor(nowSec)})` → 打印 `== 锚窗 topN 买家聚合键（PP1 观察段口径）==` 与 JSON（`wallets` 短化为前 10 位地址 + `:miss`/`:`）；`participant-profile` 全口径契约见 `src/market-analysis/participant-profile.js`（版本 PP1；miss 不进分母；下中位；小亏带 `(-2000,0]`；young 30d；bot 三标签；winrate 0~1 透传；亿级伪值中位免疫）。
- 退出：正常 0；无 ticks 1；顶层 throw 1。
- 测试锚：`test/_test_participant_profile.cjs`（A–D 组：selectTopBuyers COALESCE/buy-only/聚合/尘埃门/topN；aggregateParticipantProfile miss/下中位/带边界/young/bot/伪值/winrate/空；Service 挂点与观察键不进门；源码锁）；`_test_gmgn_profiled_pct.cjs` 等为相关因子。Rust 建议 fixture `tools.participant_profile`、`tools.gmgn_forensics_aggregate`。
- 迁移归属：`participant-profile` → `richer-analysis`；CLI 聚合/打印 → `richer-cli`；`--fetch-miss` 复用 `richer-cli::gmgn_client`（同 OQ-2 CLOSED）。

#### 2.7.3 M3-T7 交付说明（Rust 实现）
- **模块**：`richer-cli::gmgn_client`（`GmgnClient` + `GmgnHttpTransport`/`Sleeper`/`UuidSource`/`Clock` 注入 + `GMGNAPIError`/`GmgnError` + `WalletStatsProvider`）、`richer-cli::gmgn_wallet_profiles`（子命令 `build-gmgn-wallet-profiles`，别名 `gmgn-wallet-profiles`）、`richer-cli::gmgn_token_forensics`（子命令 `gmgn-token-forensics`）；`participant-profile` 直接复用 `richer_analysis::participant_profile`（`select_top_buyers`/`aggregate_participant_profile`，零副本）。二进制 DB 边界已接 `ProdGmgnProfilesGateway`/`ProdGmgnForensicsGateway`（§9/§9A）；GMGN HTTP 已接 `CurlGmgnTransport`（§9B：safe `curl -K` 0600 + Normal Auth GET `/v1/user/wallet_stats` + 失败脱敏；按 JS 超时 8000ms / forensics 15000ms）。`Unavailable*` 占位保留仅作测试/显式无网络宿主注入。
- **对拍 fixture**：`rust/fixtures/analysis/tools/gmgn_wallet_profiles.json`（`tools.gmgn_wallet_profiles`，31 个 CLI-oracle case：dry-run/rank tokens|trades|bnb/since-id 路径/1001 行 keyset 分页/commit fresh 严格>/apiRow num(null)=0 vs undefined=null/tags/fund_from_address lower/50 行 flush/429 重试与 MAX_BAN exit2（含 stop flush 失败吞）/循环 flush(false) exit3/末尾 flush(true) exit1/失败率 20% 边界/探针/表不存在/批量 50 分批/参数校验/quirk）、`rust/fixtures/analysis/tools/gmgn_token_forensics.json`（`tools.gmgn_token_forensics`，25 个 CLI-oracle case：盘面价轨 `px.length>1`/参与者 coalesce/画像分布与下中位/p90/小亏带/young/同秒停机组/top15 vs 锚窗 topN 分离/`--anchor`+`--window` 闭区间与无 window 不过滤/无效 anchor RangeError/空锚窗 TypeError/查询 error 吞/`--fetch-miss` top20 与行口径及失败继续/`--fetch-miss true` string quirk/无 ticks exit1/未知参数忽略）。录制器 `scripts/rust-parity/m3-tools-gmgn-fixtures.cjs`（+ `m3-tools-gmgn-{profiles,forensics}-sandbox.cjs`）零真实 DB/网络/API key。
- **测试**：`rust/crates/richer-cli/tests/tools_cli13_gmgn.rs`（fixture 全字段对拍 exitCode/stdout/stderr/sleeps/queries/upserts/upsertCalls/apiCalls + `gmgn_client` URL/Normal Auth/错误映射/rate-limit 重试单测 + `api_row`/`fetch_miss_row`/`matches_missing_table`/`wallet_of` 单测）。
- **OQ-5 quirk 复刻**：`gmgn-token-forensics --anchor` 无 `--window` 不过滤、查询 error 被吞（含 page2 失败保留前页）；`build-gmgn-wallet-profiles num(null)=0`、末尾 `flush(true)` 失败 exit 1 非 3、`--fetch-miss true` string 不生效、`--since-id`/`--max-ban` 未校验；均逐位复刻并有 fixture 锁定。
- **Divergence 候补（本次不写 `divergence.json`）**：
  1. 生产 DB 网关已接（§9/§9A）；GMGN HTTP 传输已接 `CurlGmgnTransport`（§9B：重定向不跟随、传输错误固定诊断、API key 从服务端错误文案脱敏，均为安全收紧）；`SystemUuid` 为非密码学 UUID（仅满足 `client_id` 唯一形状）；`.env` 读取统一走共享 `richer_core::dotenv` 解析器，实现 Node `dotenv@16.6.1` 语义（引号/转义/行内注释/`export` 前缀/冒号分隔/重复键后写覆盖/UTF-8 BOM，含 M5 follow-up QA B1/B2 修复；仍不做变量展开，与 dotenv 默认一致）。
  2. 未捕获/外层 fatal 的 Node 堆栈行不逐行复刻（只保留首行错误文案；fixture 以 `stderrTruncated:true` 标记），与既有 CLI oracle 约定一致。
  3. 查询 error 吞、`num(null)=0` 等 JS quirk 按 §5 OQ-5 默认严格复刻，不视为修复。

---

### 2.8 T8 回合盈亏与逐票明细：`scripts/tmp-round-pnl.cjs`、`scripts/tmp-noconv-tokens.cjs`

#### 2.8.1 `tmp-round-pnl.cjs`（186 行）
- **实现权威=M2 配套 spec**（§4.2 `attributeRounds` 三级排序、eps、dust 阈值分歧、`calculateTokenPnL` 对账、ST-OQ-7/9）。本 spec 只登记工具面接口：
  - 被 require 时零 DB 零网络：仅导出 `attributeRounds(trades,classifyBuy)`；dotenv/dbManager/ExperimentStatsService 仅在 `require.main===module` 加载。
  - CLI：位置参数过滤 `/^[0-9a-f-]{36}$/`（非 UUID 忽略）；无 id → 用法 exit 2；`--tokens <typeId>` 被解析为 `wantType` 但**当前源码未使用（no-op）**；`--by-type` 未解析（被忽略）；每个 exp：`fetchAll` 分页（按 id keyset，select `*` from trades、signals 仅 `select('token_address,token_symbol,action,executed,created_at,metadata')`——**源码缺 `id` 列导致 keyset `cur=data[last].id` 为 undefined，≥1000 条买信号死循环风险；M2 spec ST-OQ-9 要求 Rust 补选 id**）；成交判定 `engineOk = status==='success'||trade_status==='success'`，与 `success` 列不一致立即 throw；买信号按时刻 ±3s 最近未用配对（`bestD=3000`，容差 `<` 严格）；逐票 `svc.calculateTokenPnL` 对账 `EPS=1e-9` 超差 throw；byType 聚合 `{n,w,pnl,cost,rois}`；`printTypeTable` 输出列见源码；多实验合并表；`unmatched` 计数。
  - 输出：stdout 表（表头 `类型 ... | 回合 胜率 | 净额(B) | 成本(B) | ROI ...`；实验头 `━━ <uuid> ━━ 引擎官方：...`——**exp-cleanup derived 解析锚定 `━━ uuid ━━`**）；无文件/无 DB 写。
  - 退出：正常 `.finally(()=>process.exit(0))` → **exit 0**；异常 catch `ERR stack` → **`process.exit(1)` 立即终止，`.finally` 不再执行 → exit 1**（确定结论）；无 expId 用法 exit 2。
  - **gap/keyset 说明（B12）**：`fetchAll` 用 `id` keyset（`q.gt('id',cur)` + `cur=data[last].id`）；signals 查询未 select `id` → `cur` 为 undefined，>1000 条时的下一步行为（重复/报错/全量重拉）须以 JS 实测 fixture 锁定；M2 spec ST-OQ-9 要求 Rust 补选 `id`（并登记 divergence）。
- 测试锚：`test/_test_round_pnl.cjs`（A 两回合、B 连续两卖事故反证、C 分批卖+回补 FIFO、D 未平仓成本、E 同秒 executed_at 排序、F unknown/失败过滤；19 断言）；M2 spec `bt.round_pnl` fixture。

#### 2.8.2 `tmp-noconv-tokens.cjs`（79 行，182 跑，只读）
- 用途：exp-cleanup 派生数据；逐票回合明细（买信号配对加宽版）。`MATCH_MS = Number(process.env.MATCH_MS || 120000)`。
- 每个 exp：分页 `page(build)`（**offset 分页**：`.order('created_at').order('id').limit(1000).range(off, off+999)`；`off > 400000` throw `分页上限`；**不是 keyset、不依赖 select id**——>1000 行可正常翻页，风险仅并发写导致 offset 偏移；B12 修正此处不归因缺 id 死循环）：trades `select('*')` order `created_at,id`；signals **`select('token_address,token_symbol,created_at,metadata')`** where exp + `action='buy'` + `executed=true` order created_at,id。
- 成交成功只看 `status==='success' || trade_status==='success'`（不查 success 列）；tokens = 成功成交去重。
- 每 token：`attributeRounds`（require 自 `tmp-round-pnl.cjs`）；`classifyBuy`：在未配对 executed BUY 信号中，取 `d = ts - signal.ts` 满足 `d >= -100 && d <= MATCH_MS` 的最小 d（信号先于成交，允许成交早 ≤100ms）；无匹配 → **throw `买信号未匹配：addr created_at（该票已执行 BUY 信号 ...）`**；`bestD >= 3000` 计 `wideMatched++`；成功匹配即 `pool.splice(best,1)`。逐票对账官方 `calculateTokenPnL`，`EPS=1e-9` 不符 throw `对账失败 ...`（注意本脚本用**全量 trades** `svc.calculateTokenPnL(a, trades)` 与 tmp-round-pnl 同款；rows 为 `okT` 子集）。
- 输出每 exp 一行：`TOKENS_RESULT=<JSON>`：
  `{exp: id, wideMatched, tokens:[{a, sym:(all[0]?.sym)||'', pnl:offPnl, spent:mine.spent, firstAt: all.length ? earliest signal.created_at : null, firstType: mine.rounds.length ? mine.rounds[0].type : 'unknown', rounds: mine.rounds.map(r=>({type:r.type, pnl:+r.pnl.toFixed(6), roi:+r.roiPct.toFixed(2), cost:r.cost})), nBuy: rows.filter(lower(trade_direction)==='buy').length}]}`（注意 `firstType` 取 `rounds[0].type` 而非首信号类型；`sym` 取 `all[0].sym`，`all` 由 signals 查询按 `created_at` 升序得到；`nBuy` 只数 `okT` 子集）。
- 退出：成功 0；异常 stderr `TOKENS_FATAL <stack>` exit 1（exp-cleanup 解析失败行记为失败）。
- 测试锚：无专属单测；经 `_test_round_pnl` 的 `attributeRounds` 间接覆盖；`exp-cleanup` 派生导出协议锁在脚本源码（`TOKENS_RESULT=`）。Rust 建议 fixture `tools.noconv_tokens_match`（3s 内/外、5.65s 回放间隔、无匹配 throw）。

---

### 2.9 T9 Case 集合同步：`scripts/sync-case-collection.cjs`

- 用途：182 跑真实同步（web 页按钮只适合本地小票）；复用 `CaseCollectionService`（`src/web/services/CaseCollectionService.js`）；串行执行，水位续传（**注意：ticks 幂等，事件步非崩溃窗口纯幂等，见下 B11**）。
- CLI：`--list` 或 `--collection <名|uuid> [--token 0x…]`；未知参数忽略；无 `--collection` → stderr 用法 exit 1。
  - `--list`：`svc.list()`；无集合打印 `（无集合）`；否则每行 `${name}  [${id}]  ${tokenCount} 票 / synced=${synced} pending=${pending} failed=${failed} syncing=${syncing} / ${tickTotal} ticks`。`svc.list()` 超 `LIST_TOKENS_LIMIT=10000` 会 throw（见下）。
  - 集合解析：uuid 正则 → `case_collections` `.eq('id')` 否则 `.eq('name')` `.maybeSingle()`；不存在 stderr exit 1。
  - 目标：`--token` → `case_collection_tokens` select token_address,sync_state where collection+addr `.maybeSingle()`；无行 exit 1；否则 select same `.in('sync_state',['pending','failed'])`；目标空打印提示 return 0。
  - 逐票串行：打印 `[i/n] addr（state）… `；`await svc._syncToken(col.id, addr)` 成功打印 OK；失败记录 `{token,error}` 打印 `FAILED: msg`（不中断后续）。
  - 末尾 `svc.syncStatus(col.id)` 打印 `汇总: total= synced= failed= pending=`（不打印 syncing 列）；有失败打印清单（stderr）并 exit 2；否则 0。
  - **租约让位（B11）**：`_syncToken` 若见 `sync_state='syncing'` 且租约新（<10min）仅 `console.warn` 后 `return`（不抛不置 failed）；CLI 把它当成功打印 `OK`，`syncStatus` 仍计 `syncing`，退出码 0。若 token 已被移除（查无行）同样静默 return → CLI 打印 OK。
  - 异常 catch 打印 `同步失败: msg` exit 1。
- Service 契约要点（**共享 core 已按 Lead 裁定归 `richer-analysis::case_collection`**，M6 web 与 M3 CLI 共用）：
  - `CaseCollectionService` 构造函数 `deps={}`；`_client()` = `dbManager.getClient()`（DB lazy require）。
  - 全局串行 `_chain`（同集合复制绝不并发——IDENTITY 分配序≠提交序=回测 headAnchor 永久漏行）；`_syncToken` 租约 10min（`syncing` 且 started_at 新 → warn+return 让位）；状态写 `sync_state='syncing', sync_started_at=now, sync_error=null`。
  - **事件步（`wss_events` kind ∈ token_create/graduation/token_quote_set）**：`.eq(token_address,addr).in('kind',3).gt('id',eventWatermark0).limit(SYNC_EVENT_LIMIT=1000)` + `count:'exact'`；错误 `事件步查询失败: ...`；`evCount > 1000` throw `事件行 ${evCount} 超上限 1000（数据形状异常，宁拒不漏）`；**另有对账** `evRows.length !== (evCount||0)` → throw `事件步对账失配（无序页 ${len} ≠ count ${cnt}）`（B11 补写）；然后 **普通 `.insert(evInsert)` 到 `case_events`**（**不是 upsert/ignoreDuplicates**），成功后 `update event_watermark_id=Math.max(source_event_id)`；`case_events` DDL `PRIMARY KEY(collection_id,id)`、**无 `UNIQUE(collection_id,source_event_id)`**（`scripts/sql/create-case-collections.sql:116-131`）——**崩溃窗口（insert 成功后、水位回写前）重试会重复插入事件行；事件步不保证纯幂等**。**读侧不去重**：`BacktestEngine._loadGraduationEvents`（`BacktestEngine.js:2601-2646`）对 `case_events` 只 `select('token_address, payload, block_time')`（未选 `source_event_id`），逐条 push 进回放事件流（同 `tsMs` 稳定排序保留全部重复）——重复事件会进入回放事件流/计数。Rust 默认严格复刻该语义并 fixture（重复插入 + 回放事件流含重复行的场景）；如 Lead 批准修复须先加 DDL 唯一约束并按 `source_event_id` upsert，JS+Rust 双端同步。
  - **ticks 步（`wss_price_ticks`）**：单 token 等值 keyset `.eq(token_address,addr).eq(platform,token.platform).gt('id',watermark).order('id',{ascending:true}).limit(SYNC_TICK_PAGE=500)`（禁多值 `.in` platform）；每批 upsert `case_ticks` `{onConflict:'collection_id,tx_hash,log_index', ignoreDuplicates:true}` 幂等；upsert 成功后推进 `tick_watermark_id`；单次护栏 `SYNC_MAX_ROWS_PER_RUN=200000` 行（超置 failed 带进度可续传）；收尾 count 对账；成功置 `synced` + tick_count/event_count；异常置 `failed` + `sync_error=String(err).slice(0,500)` 并 rethrow（水位保留可重试）。
  - **`list()`（B11）**：`case_collection_tokens` 用 `id` keyset + `LIST_PAGE_ROWS=1000` 翻页（测试 J 事故：PostgREST max-rows 1000 静默截断）；`total`（首屏 count exact）`> LIST_TOKENS_LIMIT=10000` → throw status 500 `集合成员行数 ... 超拉取上限 10000（数据形状异常，fail-loud）`；`toks.length < total` → throw 500 `集合成员聚合被截断：取回 X 行 < count Y（翻页期间成员有变动，fail-loud 不出残缺汇总）`。
  - **`syncStatus(collectionId)`（B11）**：单次 `.eq(collection_id).order('added_at',{ascending:true}).limit(LIST_TOKENS_LIMIT=10000)`——**超过 10000 成员时静默截断**（不抛错），summary/tokens 只覆盖前 10000；按 `sync_state` 累加 `{total,synced,failed,pending,syncing}`（未知 state 也 keyed 累加）。
- 测试锚：`test/_test_case_collections_service.cjs`（A 校验纯函数 / B fake builder / C addToken / D 事件步 / E ticks keyset+双水位/幂等 / F 异常 failed+水位保留 / G 串行链 / H 重启 sweep / I 派生实验反查 / J list 分页事故反证）。Rust 需补 fixture `tools.case_collection_sync`（fake PostgREST）：事件步对账失配、insert 后水位前崩溃重复插入、`LIST_TOKENS_LIMIT=10000` list throw / syncStatus 截断、租约让位 CLI 输出 OK。
- 迁移归属（**Lead 裁定已闭合 OQ-3**）：CLI → `richer-cli case-sync`；**Case 同步核心抽 `richer-analysis::case_collection`**（含 `CaseCollectionRepo` trait + 同步/水位/租约/sweep/list/syncStatus 语义，PostgREST 传输由 `richer-supabase`/调用层注入），供 CLI 与 M6 web 共用；`richer-analysis` 依赖 `richer-core` + `richer-strategy`；**禁止 CLI→web 反向依赖**；无环。
- **Rust 交付（M3-T9，2026-12-25）**：
  - 核心 `richer-analysis::case_collection`（`repo.rs` 的 `CaseCollectionRepo` trait + `SelectSpec/InsertSpec/UpsertSpec/UpdateSpec/QueryFilters` 查询契约、`service.rs` 的 `CaseCollectionService`（校验/CRUD/tags/list/syncStatus/串行队列/租约/sweep/事件步/ticks 步/护栏/对账）、`mod.rs` 常量与纯函数、`fake.rs` 内存 FakeCaseRepo）；时钟经 `richer_core::Clock` 注入、日志经 `CaseCollectionLogger` 注入；零 DB/网络/系统时钟。
  - CLI `richer-cli case-sync`（`src/case_sync.rs`，`CaseSyncEnv` 注入 repo/clock）输出与 `scripts/sync-case-collection.cjs` 逐字节一致（含用法文案保留 JS 脚本名、`--list` 行格式、`[i/n] addr（state）… ` + 中部 `[CaseCollectionService] 同步完成` 行 + `OK`、`汇总:` 行、失败清单 stderr、exit 0/1/2）。生产二进制按 M3 工具惯例注入占位 `UnavailableCaseCollectionRepo`（fail-loud）；真实 PostgREST/`richer-supabase` 传输待后续批次接线。
  - 严格复刻 B11 quirk：`case_events` 普通 insert（崩溃窗口重复插入）、`syncStatus` 10000 静默截断、`list()` 10000/截断对账 fail-loud、租约让位/成员缺失静默 OK、`_ensureSweep` 调用时点（`_syncToken` 不 sweep；CLI 单票租约让位后 `syncStatus` 首次 sweep 会把 `sync_started_at < bootAt` 的 syncing 行置 failed——fixture `cs_lease_yield_ok` 锁定）。
  - 测试锚：`rust/crates/richer-analysis/tests/case_collection_units.rs`（A–J + B11 反证，11 测试）；`case_collection_w4_parity.rs`（复用 `rust/fixtures/web/w4/{case_service_fake_db,case_sync_serial}.json` 57 pure + 93 service 全量对拍 results/final_state/db_calls）；`rust/crates/richer-cli/tests/tools_cli13_case_sync.rs` + fixture `rust/fixtures/analysis/tools/case_collection_sync_cli.json`（recorder `scripts/rust-parity/record-m3-tools-case-sync-fixtures.cjs` + sandbox `m3-tools-case-sync-sandbox.cjs`，18 cases：exit/stdout/stderr/final state 逐字）。
  - 共享复用边界：M6 W4 web 当前仍用 `richer-web/src/w4/{service,sync}.rs` 自有实现（未切共享核心；后续可由 W4/FakeDb 适配 `CaseCollectionRepo` 收口，无环：`richer-analysis` 不依赖 `richer-web`）。
  - divergence 候选（待 Lead 登记，未写 `divergence.json`）：`DIV-M3-CASE-001`（`listTags`/`getCollectionTags` 计数并列时 `tag.localeCompare` → 确定性 UTF-16 code-unit 序，沿用 W4 已批 `DIV-M6-010`）；其余无数值/文案/退出码/状态行为差异（W4 150-case + CLI 18-case oracle 逐字节一致）。

---

### 2.10 T10 策略包 / 克隆 / 窗口 / 激活表工具

#### 2.10.1 `deploy-trading-strategy.cjs`（982 行，主包唯一正式部署通道）
- **内容构成（JS 现状基线快照；Rust 按 Lead OQ-4 裁定外置，不硬编码）**：顶层 imports：
  - `buildStallLegConditionSparseHold`（`src/trading-engine/core/stall-sell-leg`）
  - `PROFIT_LOCK_SELL_LEGS`（`profit-lock-exit`）
  - `PREMISE_FAIL_EXIT_SELL_LEG`（`premise-fail-exit`）
  - `DIP_BOUNCE_EXIT_SELL_LEG`（`dip-bounce-exit`）
  - `ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG`（`entry-small-sell-bundle-exit`）
  - `HIGH_PROFIT_NO_BACKING_EXIT_SELL_LEG`（`high-profit-no-backing-exit`）
  - `SELL_CAP_LINES`（`sell-point-type-router`）；`point-type-router` 各条件常量（`EARLY_PULLBACK_HOLD_REFINED_CONDITION`, `EPR_ABSORPTION_CONDITION`, `MM_EARLY_*` 等）；`marketMakerBuyTypeCondition`, `notMarketMakerBuyTypeCondition`；`normalizeSellLegDebounce`（main 打印用）。
  - 脚本内联：`MM_STRONG_SHAPE_LOST_EXIT_SELL_LEG`、`MM_INNER_TRADES_EXIT_SELL_LEG`、`buildDownTrendSplitLegs` 生成的 `DOWNTREND_STOP_A/B/F_LEGS`（各 5 条 = 做市币止损豁免 + Ultra/High/Mid/Low 四档；条件/描述/继承 debounce 从 `SELL_CAP_LINES` 拼装；`DOWNTREND_AB_SELL_DEBOUNCE={2500,3,60000,byType:{low_cap:{1000,1,60000},mid_cap:{8000,5,60000}}}`；`DOWNTREND_F_SELL_DEBOUNCE={1000,1,60000}`）；`ENTRY_NAME='trading-standard-v1'`；`ENTRY_DESC` 为长版本说明；`PACK_DEFINITION` 内联字面量（buyLegs 22 条；sellLegs 字面量 14 条 + `...DOWNTREND_STOP_A/B/F_LEGS` 各 5 条展开 = 29 条）+ main 末尾 `push` 11 条动态腿：profitLock×5、premiseFail、dipBounce、mmStrongShapeLost、mmInnerTrades、entrySmallSellBundle、highProfitNoBacking → 最终 40 条卖腿（顺序见下）。
- **当前结构（本机零 DB 探针，verify 2026-12-24）**：
  - 顶层键：`['buyLegs','sellLegs','modules']`（**无 `burstCooldown`、无 `stallClose`**；main 打印 burstCooldown 为“关”）；`modules={factorCheck:'v1', cheatCheck:'v2', actFrontGate:'v2', buyPointCheck:'v2', pointType:'v1'}`。
  - buyLegs 22 条（数组序，priority/pointType/cards）：`p20→market_maker_rhythm_pit`、`p22→downtrend_recovery_reentry`、`p23→stall_recovery_reentry`、`p26→market_maker_regular_pit`、`p27→high_hold_retail`、`p29→mm_early_confirm`、`p31→market_maker_late_pit`、`p32→late_pit_shakeout_reclaim`、`p21→market_maker_low_pit`、`p24→mm_early_organic_momentum`、`p25→high_momentum_cool_turnover`、`p33→early_pullback_hold_refined`、`p34→early_pullback_hold_refined`、`p28→mm_early_sellpoint_block`、`p35→mm_early_sellpoint_famous`、`p36→mm_early_sellpoint_peakcap`、`p37→early_sell_absorption_rebound`、`p38→mm_early_sellpoint_effective_buy`、`p39→mm_early_absorption_rebound`、`p40→mm_early_sellpoint`、`p30→epr_absorption`、`p41→mm_early_organic_absorption`；全部 `cards:4`。
  - sellLegs 40 条（数组序 → 位置 id `sell_<index>_<priority>`）：`stallStop`(p0)、`mmShapeBreak`(p1)、`downtrendStopAMm/Ultra/High/Mid/Low`(p1×5)、`downtrendStopBMm/Ultra/High/Mid/Low`(p1×5)、`hardStopLoss`(p2)、`graduationTakeProfit1`(p3)、`spikeUpTrim`(p5)、`profitTakeProfit100`(p7)、`downtrendStopFMm/Ultra/High/Mid/Low`(p1×5)、`weakZhuangTime60/180/300`+`weakZhuangProfit50`(p2)、`downtrendStopAFloor`(p1)、`downtrendStopBFloor`(p1)、`bundlePumpExit`(p2)、`mmBreakdownExit`(p1)、`profitLockExitMega/Ultra/High/Mid/Low`(p0×5)、`premiseFailExit`(p0)、`dipBounceExit`(p0)、`mmStrongShapeLostExit`(p1)、`mmInnerTradesExit`(p1)、`entrySmallSellBundleExit`(p0)、`highProfitNoBackingExit`(p2)。每腿显式 `sellDebounce` 或 `bypassDebounce`（T263 起无缺省）。
  - `ENTRY_DESC`/腿 `description` 记录了最近变更（本基线 v185 等）；属内容/台账，迁移以版本化 JSON 快照保存（见下“OQ-4 外置内容契约”）。
- **运行流程**：
  - `main`：先 `validatePack(PACK_DEFINITION)`（`StrategyLibraryService` 纯函数；不通过打印 `FATAL 包校验失败（不入库）` + errors，exit 1）；打印条目/买腿/卖腿（含去抖摘要 `normalizeSellLegDebounce`）；`--commit` 缺省 dry-run 打印 `[dry] 校验通过，未写库（--commit 在 182 执行写入）` return 0。
  - `--commit`：lazy require `StrategyLibraryService`（service key）；`svc.list()` 找 `name===ENTRY_NAME`；无 → `svc.create({name,description:ENTRY_DESC,definition})` 打印 `✅ 已创建: ... vN（id=...）`；有 → `svc.getById(cur.id)`（含完整 definition）；`norm` 键序无关规范化 `JSON.stringify(sortKeys(...))`；相等 → 打印 `SKIP: ... definition 无变化`（**不 version+1**）；不等 → `svc.update(cur.id,{name,description,definition,expectedVersion:full.version})` 打印 `✅ 已更新: vX → vY（引用实验重启生效）`。
  - 退出：校验失败 1；DB/upsert/version 冲突 throw → `FATAL stack` exit 1；成功/dry/SKIP 0。`stop` 无；只建库。
  - `module.exports = {ENTRY_NAME, PACK_DEFINITION, DOWNTREND_STOP_A_LEGS, DOWNTREND_STOP_B_LEGS, DOWNTREND_STOP_F_LEGS}`。
- **测试锚**：`_test_sell_debounce_leg_config.cjs` F 段主包内容锁（F1 腿数 40/22、F2 骨架/三类腿/退役零残留、F3 买腿不带卖去抖字段、G2 页面侧合规）；`_test_sellside_s2_legs.cjs`/`_test_t440_sell_split_legs.cjs`（拆分腿等价性/条件串锁）；`_test_strategy_pack.cjs`（validatePack/module-registry/主包内容锁 F 段）。
- **OQ-4 外置内容契约（Lead 裁定已闭合，2026-12-24）**：
  1. **不硬编码**：Rust `deploy-trading-strategy` **不得内嵌** `PACK_DEFINITION`/`ENTRY_DESC` 或 leg 条件字面量；策略内容外置为**版本化 JSON/数据文件**（建议路径 `config/strategy-packs/<name>.json`，或 `--pack-file <path>` 显式指定；schema `{schemaVersion, name, description, version, definition}`；`definition` 即策略包对象）。仓库保留该文件快照作为**确定性测试/fixture 源**（文件名/内容版本随策略 loop 提交；`version` 字段仅审计，DB 版本号权威）。
  2. **部署以库中最新版为准**：运行/部署时读库 `strategy_library` 现行行拿 `id/version/expectedVersion`；候选内容来自上述版本化 JSON（或配置先落盘的快照）；校验 `validate_pack`（复用 `richer-strategy::strategy::validate_pack`）→ 无行 `create`（v1）→ 有行键序无关 canonical 比较（相等 SKIP）→ 不同 `update(expected_version=库中最新 version)`（成功 version+1；并发冲突 409 fail-loud）；**版本号与 expectedVersion 语义与 JS 完全一致**。
  3. **条件同源可复算校验**：由迁后的条件构建器（`stall-sell-leg`/`profit-lock-exit`/`premise-fail-exit`/`dip-bounce-exit`/`entry-small-sell-bundle-exit`/`high-profit-no-backing-exit`/`point-type-router` 条件常量/market-maker-types/sell-point-type-router 常量）可从同一 JSON 重新推导动态腿/conditions 并与快照逐字比对（fixture 内容锁；阻止手改漂移）；`_test_sell_debounce_leg_config` F1（22/40 腿与顺序）等对拍读该快照。
  4. 策略 loop 更新策略内容 = 更新版本化 JSON 快照（+ 可选 `--pack-file`），**无需重编 Rust**；文档/台账同步规则不变。
- **迁移归属（B7 修正）**：内容快照在仓库数据文件；部署编排 + 校验 + 版本 upsert 入 `richer-cli` 子命令；**校验直接复用 `richer-strategy::strategy::{validate_pack,validate_legs,validate_burst_cooldown_section,validate_experiment_point_types,assert_module_key}`**（M1-T2 已落盘；不再建 `richer-analysis::strategy_pack` 副本）；`StrategyLibraryRepo`（list/get_by_id/get_by_name/create/update(expected_version)）由共享 `richer-analysis::strategy_library` 提供（见 §3.1），PostgREST 传输注入。
- **风险/注意**：快照 JSON 与 DB 现行 definition 可能漂移——部署前用 canonical 比较展示 diff/SKIP；条件构建器改动须同步快照与内容锁测试。

#### 2.10.2 `deploy-factor-generation-pack.cjs`（165 行）
- 纯函数 `deriveFactorPack(srcDef, onlyKeys, targetKey=FACTOR_GENERATION_KEY)`（导出于 module.exports，单测直测）：
  - `srcDef` 非 object/Array → throw `源包 definition 非对象`；`targetKey ∉ {v1, v2}` → throw `--to 仅支持 v1（Jev 代）/ v2（因子代）`；`keys = onlyKeys?.length ? onlyKeys : ['cheatCheck','actFrontGate','buyPointCheck']`；任一 key 不在 `FACTOR_MODULES` → throw `--only 含无因子代的模块 "k"（可换：cheatCheck/actFrontGate/buyPointCheck）`；`srcDef.modules` 非 undefined/null/object 或 Array → throw `源包 modules 段形状非法（须为对象）`.
  - `definition = JSON.parse(JSON.stringify(srcDef))`；对 `FACTOR_MODULES` 顺序：仅当 `k in mods` 才处理（源包没开不新增）；`assertModuleKey(k, mods[k])`（非法键先 throw `未知版本键`）；不在 keys → kept；已是 target → already；否则改 `mods[k]=targetKey` 记 swapped；若 mods 非空写回 definition.modules。返回 `{definition, swapped, kept, already}`（definition 深拷贝，原对象不动）。
- CLI：`--src` 缺省 `trading-standard-v1`；`--to` 缺省 `FACTOR_GENERATION_KEY`（'v2'）；`--name` 缺省 `v1→trading-standard-jev` / `v2→trading-standard-factor`；`--only` 逗号；`--commit`；`--help/-h` 打印用法返回 0。`--to` 非法在 main throw。
- 流程：查 `strategy_library` 按 uuid/name `.limit(1)`；不存在 throw；`src.name===name` throw（防同名覆盖 A=B）；`deriveFactorPack`；`validatePack(definition)` 不过 → stderr `FATAL 派生包校验失败（不入库）` exit 1；打印源/产物 modules、换/保留/已目标、腿数（与源逐字一致）；`swapped.length===0` → 打印等价不入库，return 0；非 `--commit` 打印 `[dry]` return 0；`--commit`：lazy `StrategyLibraryService`；`svc.list()` 查 name；无 → `svc.create({name,description,definition})`（description 模板含源版本/换键）；有 → `svc.getById(cur.id)`，键序无关规范化比较；相等 → `SKIP`；不等 → `svc.update(cur.id,{...expectedVersion})` 打印新旧版本与克隆命令。
- 退出：throw / 校验失败 exit 1；dry/SKIP/成功 0。注：dry-run 也读一次 DB。
- 测试锚：`test/_test_factor_responders.cjs` E2（全量/部分 only/无 modules/非法输入/target v1/v2/主包内容派生）；`_test_strategy_pack.cjs` A2。
- 迁移归属（B7）：`richer-cli` 子命令 + **复用 `richer-strategy::strategy::{validate_pack,assert_module_key,resolve_modules,MODULE_NAMES,FACTOR_GENERATION_KEY}`**（M1-T2 已落盘）；`--to v1` 仅写版本键文本，不迁 Jev 代码。

#### 2.10.3 `migrate-sell-debounce-legs.cjs`（206 行）
- 纯函数（导出 `{DEFAULT_FILL, migrateSellLeg, migratePackSellLegs}`）：
  - `DEFAULT_FILL=Object.freeze({debounceMs:3500,minTicks:5,maxWaitMs:120000})`。
  - `migrateSellLeg(leg, fill)`（leg 非 object/Array → `{}`）：
    1. `normalizeSellLegDebounce(l).error` 为空 → `action:'ok'`，`leg` 原对象引用。
    2. `bypass = l.bypassDebounce===true`；`sd=l.sellDebounce`；`sdIsObj = sd!=null && typeof sd==='object' && !Array.isArray(sd)`；`from=`${bypass?'旁路':'非旁路'} sellDebounce=${sd非空对象?JSON.stringify(sd):'∅'}`。
    3. `bypass && sdIsObj && Object.keys(sd).length>0` → `{action:'conflict', leg:l, to:'（旁路与确认窗并存，不自动改）'}`。
    4. `sd != null`：非对象 → invalid(`sellDebounce 非对象...`)；含未知键（非三键）→ invalid；`seg=normalizeSellLegDebounce({sellDebounce:sd}).error`；若 `seg` 且不含 `三键须齐全` 且不含 `卖腿未配置去抖` → invalid（`（${seg}，不自动改）`）；若 `Number(sd.debounceMs)===0` → `action:'bypass0'`，新对象 `{...l}` 删 `sellDebounce` 设 `bypassDebounce:true`，to 固定文案。
    5. 其余：新对象 `{...l}` 删 `bypassDebounce`，`sellDebounce={debounceMs: sdIsObj&&sd.debounceMs!=null?Number(sd.debounceMs):fill.debounceMs, minTicks: sdIsObj&&sd.minTicks!=null?Number:fill.minTicks, maxWaitMs: sdIsObj&&sd.maxWaitMs!=null?Number:fill.maxWaitMs}`；`action:'fill'`。
  - `migratePackSellLegs(sellLegs, fill)`：非数组当 `[]`；逐腿产出 `{leg, action, from, to}`，rows 含 `{index,id,priority,...r,leg:undefined}`；`counts={ok,fill,bypass0,conflict,invalid}`；`changed = out.some((l,i)=>l!==sellLegs[i])`；`remainingBad = out.filter(l=>normalizeSellLegDebounce(l).error).length`。
  - **源码边界（须保留或登记）**：仅冲突/非法的腿返回原对象引用（`changed=false`）；若一个包所有不合规腿都是 conflict/invalid，`migratePackSellLegs` 的 `changed=false` 会让 CLI 打印“已全部合规，无需迁移”并跳过（不打印 conflict）。测试 K9/K11/K12 锁定了单项行为；Rust 按“严格复刻/或 Lead 裁定修复”二选一，默认严格复刻并记 OQ-5。
- CLI：`--name` 可重复（`argList` 累加；不是逗号列表）；`--exclude` 逗号；`--debounce-ms`、`--min-ticks`、`--max-wait-ms`（取首次出现）；`--include-main`；`--commit`；`--help/-h` 返回 0；未知参数忽略。fill 校验：`debounceMs>0 && minTicks>=0 && maxWaitMs>=0` 否则 throw `补齐值非法`。`StrategyLibraryService` 以静默 logger 构造；`svc.list()`；targets 过滤：only 中 name 或 uuid 命中；exclude 命中 name/id 排除；未 `--include-main` 且 `name===ENTRY_NAME`（从 deploy 脚本导入 `trading-standard-v1`）跳过；打印数量/跳过主包/补齐值。
- 每包：`def=it.definition||{}`；`m=migratePackSellLegs(def.sellLegs, fill)`；`!m.changed` → `✓ ... 已全部合规` continue；打印计数/变动行 `[index] (id) Ppriority action from → to`；`remainingBad>0` → 打印警告不写库 continue；`nextDef={...def,sellLegs:m.sellLegs}`；`validatePack(nextDef)` 不过 → 打印 `validatePack 仍不过（与去抖无关的既有问题）` 不写 continue；入 plan。
- 写库（`--commit`）：先备份到 `logs/sell-debounce-migration-<ISO colon/dot→->.json`（`fs.mkdirSync(logs,{recursive})`; 结构 `{createdAt, fill, rows:[{id,name,version,description:item.description||'',definition:item.definition}]}`，`JSON.stringify(...,null,1)`）；逐 plan：`svc.update(item.id,{name,description,expectedVersion:item.version,definition:nextDef})` 打印 `✅ 已迁移 ...`。dry：打印 `[dry] N 个包待写...` return 0。
- 退出：成功/dry 0；throw FATAL exit 1。
- 测试锚：`_test_sell_debounce_leg_config.cjs` K1–K15（DEFAULT_FILL、ok 引用不变、部分补齐不改原对象、未配/空段/null、debounceMs:0→旁路、conflict、invalid、旁路+空段 ok、整包计数、主包 40 腿全合规、v76 迁移后 validatePack、空/非数组安全）。
- 迁移归属（B7）：纯函数 → **`richer-strategy::strategy`**（`normalize_sell_leg_debounce` 已在 M1-T2；新增 `sell_debounce_migration` 模块复用同一规则/错误文案）；CLI + 备份/更新 → `richer-cli`（依赖 `richer-analysis::strategy_library` 仓库）。

#### 2.10.4 `clone-experiment.cjs`（665 行；M3/M6 边界见下）
- **导出**（`module.exports`）：**10 个纯函数 + 2 个常量**（`LIVE_STD_WS` / `LIVE_STD_TOP`；不是“13 个纯函数”）；单测零 DB：
  - 常量 `LIVE_STD_WS`：`{buySignalMaxPerToken:15, cheatCheck:{gate:{awaitMs:60000,alwaysRecheck:true,activityExemptLevels:['high']}, memSource:{enabled:false}}, buyPointCheck:{gate:{awaitMs:60000}, memSource:{enabled:false}}, factorSellFilter:{enabled:true}, factorParams:{netBuyWinTrades:12}, accountHealthCheck:{enabled:true,firstWindowMin:10,fastIntervalSec:30,slowIntervalSec:120}, observationSignals:{enabled:true,intervalMs:60000,maxPerToken:3,marketCapThreshold:27}, signalGatePerTickEval:false}`；`LIVE_STD_TOP={positionManagement:{perCardBNB:0.05}}`。
  - `stripPackOwnedKeys(cfg,changes)`：对 `['fourmemeWs','flapWs','gangWs']` ws 段：`cheatCheck.enabled` 删除、`cheatCheck.actFrontGate` 删除、`buyPointCheck.enabled` 删除、`buyPointCheck.factorCheck.enabled` 删除；顶层 `stallClose`/`burstCooldown` 删除；逐键 push `changes` 留痕文案（见源码）。
  - `applyPackReference(cfg, packId, changes)`：`legacy = cfg.strategiesConfig 存在且 buyStrategies/sellStrategies 是数组`；`cfg.strategyId` 在场先删 `strategyResolved`；有 `packId` → 设 `cfg.strategyId=packId` 留痕（旧形状标 `（旧腿形状转换）`，否则 `（换包）`）；无 packId 且无 strategyId → throw（旧形状必须 --pack）；legacy 时删除 `strategiesConfig.buyStrategies/sellStrategies` 与 `libraryRefs`（若数组），留痕数量；返回 `{strategyId,isLegacy}`。
  - `ensureLiveStandardSections(cfg, sec, changes)`：对 `LIVE_STD_WS` 每键：`accountHealthCheck`/`observationSignals` 若基底显式 `enabled===false` 尊重不放；对象值做一层深 merge（对二级对象再 merge 一层），值变化才写并 push `sec.k→json`；标量不等写并留痕；对 `LIVE_STD_TOP` 段级 merge（不存在则赋值；存在 `{...base,...v}`）留痕。
  - `convertMode(cfg, baseMode, targetMode, opts)`：`mode=targetMode||baseMode`；仅跨模式时剥 `backtest`（从 backtest 转出）与 `virtual`（转出 virtual）；`mode==='live'`：`sec=platform==='flap'?'flapWs':platform==='gang'?'gangWs':'fourmemeWs'`；剥 `cfg[sec].{cheatCheck,buyPointCheck}.settleDelayMs`（存在即 delete 留痕）；仅跨模式时要求 `opts.wallet?.address`（缺 throw），写 `cfg.wallet=opts.wallet`、`cfg[sec].live=opts.liveParams`；调 `ensureLiveStandardSections`；`mode==='virtual' && mode!==baseMode`：`cfg.virtual={initialBalance:100,tradeAmount:0.1}` 留痕。返回 `{cfg,mode,changes}`。
  - `applyPointTypes(cfg,spec,changes)`：`POINT_TYPES` ids；`spec==='default'` → 删 `cfg.pointTypes`（留痕）返回 null；否则逗号去重；空/含未知/漏 `normal` → throw；写 `cfg.pointTypes={active:{id:bool全表}, ...(base.cardQuota!=null?{cardQuota}: {})}`，留痕。
  - `applyPointTypeQuota(cfg,spec,changes)`：要求 `cfg.pointTypes.active` 存在且对象（否则 throw）；default → 删 cardQuota；否则 JSON.parse（失败 throw），经 `pointTypeRouter.resolvePointTypeCardQuota({active,cardQuota:parsed})` 校验（null/空→throw）；写 `pt.cardQuota`、留痕。
  - `applySellPointTypes(cfg,spec,changes)`：`SELL_POINT_TYPES` ids；保留同段 `policy`；default → 删 active，若段空删段；否则校验未知/漏 normal/空 throw；写 `{...keepPolicy, active:{id:bool}}`。
  - `applySellPointTypePolicy(cfg,spec,changes)`：JSON.parse 失败 throw；`resolveSellPointTypePolicyOverride(parsed)` 校验（脏值 throw）；merge 写 `cfg.sellPointTypes.policy`；留痕。
  - `applyPerCardBnb(cfg,raw,changes)`：非有限/≤0/空 throw；merge 顶层 `positionManagement.perCardBNB`。
  - `applyGmgnPreBuy(cfg,mode,spec,changes)`：仅 `on|off`；`on` 且 `mode==='backtest'` throw；按平台 sec 取 `GMGN_PREBUY_DEFAULTS`；`{...defaults,...prev,enabled:true}` 或 `{...prev,enabled:false}`；留痕。
- **main CLI**：
  - 参数：`--src`, `--name`, `--desc`, `--dry`, `--pack <name|uuid>`, `--mode live|virtual`, `--point-types`, `--point-type-quota`, `--sell-point-types`, `--sell-policy`, `--executor`, `--reuse-wallet`, `--per-card-bnb`, `--gmgn-prebuy`; `--no-gates` → FATAL exit 1（T202 废弃）。缺 src/name 打印用法 exit 1；`--mode` 非法 exit 1。
  - 读基底：`experiments` select `*` where id limit1；不存在 throw；`cfg=深拷贝(e.config)`；`baseMode=e.trading_mode`；`targetMode=modeArg||baseMode`；若 `targetMode==='live' && targetMode!==baseMode` 必须 `--executor` 或 `--reuse-wallet` 否则 FATAL exit 1；未传 `--mode` 且基底 backtest 打印警告。
  - `--pack`：按 uuid 正则/name 查 `strategy_library` select id,name,version,definition limit1；不存在 throw；打印包摘要；`packId=row.id`。
  - 依次：`stripPackOwnedKeys` → `applyPackReference` → `applyPointTypes`（若参数给）→ `applyPointTypeQuota`（若给）→ `applySellPointTypes`（若给）→ `applySellPointTypePolicy`（若给）→ 若 `cfg.sellPointTypes` 存在走 `resolveSellPointTypeOverride`/policy 校验（脏段 fail-fast）→ 钱包解析（live 跨模式：executor 查 `executors` select name,address,blockchain `.single()`，须 blockchain==='bsc'，wallet `{executorId,address}`；reuse-wallet 查源实验 config.wallet：优先 `executorId`+address 引用，否则 `{address,...privateKey?}`；两者均无 throw）→ liveParams（从 `config/default.json` 的 `[sec].live` 取默认；覆盖 `--reserve-native`(default 0.01)、`--slippage`(20)、`--max-gas`(10)、`--max-position-tokens`(0) JSON numbers）→ `convertMode` → `applyPerCardBnb`（若给）→ `applyGmgnPreBuy`（若给）→ 回测三通道断言（仅 `!modeArg && mode==='backtest'`：须 `cfg.backtest` 存在；`hasSource=!!sourceExperimentId`、`hasCase=!!caseCollectionId`、`hasWindow=!!startTime&&!!endTime` 任一；`hasCase` 时查 `case_collections` select name where id `.maybeSingle()` 不存在 throw，留痕 `Case 集合来源: name`）→ 包存在核对：查 `strategy_library` where id `cfg.strategyId` `.single()` 不存在 throw；打印包名/版本/腿数/stallClose/burstCooldown/modules；若 `cfg.pointTypes` 在场但包 `modules.pointType` 未启用 → throw；若 `cfg.pointTypes` 在场走 `resolvePointTypeOverride` 校验；若 `cfg.pointTypes.active` 打印专属腿绑定/停用不组装提示。
  - 打印基底/模式/窗口/策略包引用/激活表/cardQuota/sellPointTypes/policy 覆盖/`修正 N 处` 列表；mode=live 打印启动前 checklist（查持仓/0.001 BNB 验收/`main.js start-experiment -e <id>`/启动日志核对）；`--dry`：live/virtual 打印 `===CONFIG_JSON===` 后 JSON（`{trading_mode,strategyId,wallet:{address,executorId},[sec]:cfg[sec],positionManagement}`）再 `[dry] 未写库` exit 0。
  - 非 dry：插入 `experiments` row `{id: crypto.randomUUID(), experiment_name:name, experiment_description: desc || 缺省模板, trading_mode:mode, strategy_type:e.strategy_type, blockchain:e.blockchain, kline_type:e.kline_type, status:'stopped', config:{...cfg,name}}`；error throw；打印 `NEW_ID=<id>`；`process.exit(0)`。**只建行不启动**。
- 退出：参数/fail-fast/throw → exit 1（部分 FATAL 打印）；成功/dry → exit 0。
- 测试锚：`test/_test_clone_experiment.cjs` A–N（转换链/深 merge/B 浅合并反证/等值零噪音/live→live/缺钱包 fail-fast/virtual/不转换/stripPackOwnedKeys/applyPackReference/三通道源码锁/pointTypes/point-types quota/sellPointTypes/sellPolicy/perCard/gmgnPreBuy）；`_test_sell_debounce_leg_config.cjs` L2（clone 不再注入 `sellDebounceMinTicks`）。
- **M3/M6 边界（B7 修正，环判断撤销）**：`applyPointTypes`/`applyPointTypeQuota` 依赖的 `point-type-router` 与 `applySellPointTypes`/`applySellPointTypePolicy` 依赖的 `sell-point-type-router` **均已落在 `richer-strategy::strategy::{point_type,sell_point_type}`（M1-T2）**，`richer-strategy` 仅依赖 `richer-core` → **不存在 `strategy→analysis` 环**。纯配置变换归 **`richer-strategy`**（与 test-matrix 建议一致；新模块如 `clone_config`），CLI 壳/DB 读写归 `richer-cli`；`StrategyLibraryRepo`/`experiments/executors/case_collections` 仓库由共享 `richer-analysis`/调用层提供（CLI 不反向依赖 web）。`applyGmgnPreBuy` 的 `GMGN_PREBUY_DEFAULTS` 常量可直接放 `richer-config`/`richer-strategy`（避免依赖 engine）。`--mode live` 钱包字段含密文/executor 引用，须与 M5/M6 钱包约定一致（不打印私钥）。`clone` 被 strategy-loop 脚本 `ab-cycle.cjs` 直接调用，CLI 参数/输出（`NEW_ID=`、`SET_WINDOW_OK`）必须兼容。

#### 2.10.5 `tmp-mm-set-window.cjs`（41 行，写库）
- 用途：把刚克隆、从未跑过的时间窗回测实验行改窗口/改名/描述（`RJ_ROOT` 加载 env）。
- 用法：`node scripts/tmp-mm-set-window.cjs <实验id> <startISO> <endISO> <名> [描述]`；缺参/时间非法/`e<=s` → stderr `ABORT ...` exit 9。
- 写前断言：读 `experiments` select id,experiment_name,status,trading_mode,config where id limit1（失败/不存在 → exit 9）；`trading_mode==='backtest'`、`status==='stopped'`、`config.backtest` 无 `sourceExperimentId` 且无 `caseCollectionId`（必须时间窗通道）；否则 exit 9；`strategy_signals`/`trades` count exact where exp 任一非 0 → exit 9（只能改从未跑过的克隆行）。
- 写：`newCfg={...cfg,name:NAME,description:DESC||cfg.description||'',backtest:{...bt,startTime:START,endTime:END}}`；`experiments.update({experiment_name:NAME,experiment_description:DESC||row.experiment_description||'',config:newCfg}).eq('id',EXP).select('id,experiment_name,experiment_description,config')`；未返回 1 行 → exit 9。
- 回读断言：`g.startTime===START && g.endTime===END && g.signalGateReal===true && Number(g.initialBalance)===100 && !g.sourceExperimentId && !g.caseCollectionId && got.experiment_name===NAME`；不符 exit 9。
- 输出：`SET_WINDOW_OK <EXP>｜<name>｜<start> ~ <end>｜<hours> 小时｜signalGateReal=true｜initialBalance=100｜点位类型覆盖段=<JSON|无（吃注册表缺省）>｜包=<strategyId>`；成功 0；catch `FATAL stack` exit 1。注意断言 `signalGateReal===true` 与 `initialBalance===100` 意味着基底必须满足（窗口基底默认）；若其他合法基底不同会 abort（现状）。
- 测试锚：无单测；`plugins/strategy-loop/scripts/ab-cycle.cjs` 与 `daily/references/runbook.md` 依赖（须看到 `SET_WINDOW_OK`）。Rust 建议并入 `richer-cli exp-window` 或 `clone --set-window`，输出保留 `SET_WINDOW_OK`；exit 9 语义保留。

#### 2.10.6 `tmp-noconv-exptypes.cjs`（29 行，只读）
- 用法：`node scripts/tmp-noconv-exptypes.cjs <实验id> <期望激活的类型,逗号分隔>`；缺参/期望清单重复 → stderr 用法 exit 2。
- 流程：查 `experiments` select id,experiment_name,config where id limit1；error/空 → `EXP_MISSING ...` exit 4；`override=PTR.resolvePointTypeOverride(cfg.pointTypes)`；`eff=PTR.effectivePointTypeActive(override)`；`got=Object.keys(eff).filter(v===true).sort()`；`want=CSV.split(',').trim.filter.sort()`；`same=JSON.stringify(got)===JSON.stringify(want)`。
- 输出两行：
  - `EXP_POINTTYPES id=<id> name=<name> source=<override?'override':'registry'> PT=<POINT_TYPE_VERSION>`
  - `EXP_POINTTYPES active=<got.join(',')>${same?' ✓':' ｜期望='+want.join(',')}`
- 退出：same 0；不符 8；缺参/重复 2；实验缺失 4；其他异常 `EXC <msg>` exit 1。
- 测试锚：无单测；`docs/当前最优买卖策略.md` / 台账依赖；`applyPointTypes` 的引擎同口径由 `_test_clone_experiment` L 与 `_test_strategy_pack` E 锁。Rust CLI 直接复用 **`richer_strategy::strategy::point_type::{resolve_point_type_override, effective_point_type_active, POINT_TYPE_VERSION}`**（M1-T2 已落盘；不引入 `richer-analysis` 副本）。

---

### 2.11 T11 单 token 门链回测：`scripts/backtest-token-case.cjs`

- 三模式：`create`（缺省，可 `--commit`）、`--run <expId>`、`--report <expId> [--token <addr>] [--baseline <基底expId>]`；`--help` 无专门处理（走 usage，见下）。
- **create**：
  - 参数：`--src <基底expId>`、`--token <addr>` 必填（缺失 usage + `process.exit(1)`）；`--pack` 缺省 `trading-standard-v1`（name 或 uuid）；`--pre-min 15`、`--post-min 30`（数字）；`--start ISO`/`--end ISO` 覆盖；`--name`；`--commit`。
  - 读基底 `experiments` select id,experiment_name,config where id limit1；不存在 throw；防呆：`cfg.backtest?.signalGateReal === true` 否则 throw `不是门链回测形状，拒绝克隆`；`cfg.strategyId` 必填否则 throw（T202 前旧形状）；深拷贝 cfg。
  - 窗口锚：`wss_events` select block_time where `kind='token_create'` and token order block_time asc limit1；无行 throw；`createdAt`；`startIso=START || createdAt - preMin*60000`；`endIso=END || createdAt + postMin*60000`；不检查 start<end（源码现状）。
  - 策略包：`strategy_library` select id,name,version,definition,updated_at `.eq('id'|'name')` 按 uuid/name；不存在 throw；`definition.buyLegs` 与 `sellLegs` 均非空否则 throw；`modules.cheatCheck` 与 `modules.buyPointCheck` 均必在否则 throw `单票门链回测要求门链在包内启用`。
  - 组装：`cfg.backtest = {...cfg.backtest, startTime:startIso, endTime:endIso, tokenAddresses:[TOKEN]}`；`cfg.strategyId=lib.id`；删 `cfg.strategyResolved`；若 `cfg.strategiesConfig` 存在删其 `buyStrategies/sellStrategies/libraryRefs`；`fm={...cfg.fourmemeWs}`；`cur=Number(fm.buySignalMaxPerToken||0)`；若 `cur < buyLegs.length` → `fm.buySignalMaxPerToken=buyLegs.length`；写回 `cfg.fourmemeWs=fm`；`cfg.name = NAME || bt-case-<token前8>-<packName>-v<version>门链`；`cfg.description` 模板（基底前8/名称/token/策略包名/版本/买卖腿数/modules/窗口）。
  - 打印基底/token/锚/窗口/token 集限定/策略包/买腿条件前 90 字/机制 `stallClose`/`burstCooldown`/帽/signalGateReal/门链/新名；非 commit → 打印 `[dry-run] 未建实验；加 --commit 真建` return（exit 0）。
  - commit：`ExperimentFactory.getInstance().createFromConfig(cfg,'backtest')`；打印 `NEW_EXP_ID=<container.id>` 与 `--run` 命令。
- **run**：参数 `--run <id>`、`--timeout-min 40`；**防呆**：查 `experiments.status` where id；若 ∈ `['completed','failed','stopped','error']` → throw exit 1（重跑=信号翻倍）；**quirk**：实验不存在时 status 为 `undefined` 不命中终态 → 源码仍会继续 `spawn`（不校验 id 存在性），Rust 默认严格复刻或由 Lead 批准加“实验不存在 fail-fast”（登记 OQ-5）；`spawn('node',['src/run-engine.js',RUN_ID],{cwd:repoRoot,detached:true,stdio:['ignore','ignore','ignore']})`（源码未显式 setsid；子进程日志走引擎自身日志；写 `data/btc-<前8>.log` PID 存根）；轮询每 15s 查 status，终态打印 `终态 = <st>` 与 `--report` 命令 return；超时打印超时提示 return（不杀进程；exit 0）。`TERMINAL_STATUS=['completed','failed','stopped','error']`。
- **report**：`pull(expId,t)`：`strategy_signals` select created_at,metadata,reason,token_address where experiment_id + signal_type='BUY`，order created_at asc **limit 500**（无分页）；可选 token eq。`pnl(expId,t)`：`trades` select token_address,trade_direction,input_currency,input_amount,output_currency,output_amount,success,sold_cards where exp limit 2000；跳过 `success===false`（注意只看 success 列，非 status/trade_status）；buy BNB 侧投入（input 为 BNB 取 input，否则 output 为 BNB 取 output，否则 0）；sell BNB 收入（output 为 BNB 取 output，否则 input）；返回 `{buy,sell,net,nB,nS,tokens:Set size}`。
  - 可选 `--baseline` 先打基底；再打本次；`fmtSignals` 对 rows 按 `(created_at, metadata.signalGate.legId, triggerNo)` 去重并提示重复行数；每信号打印 `created_at legId tN | cheat=grade/status + exempt/denied/reset/三臂(levels.slowGrindPump/washPair/holdingsBalance >=3)`、bp `assessment.bucket/rule/prob`（无则 status）、`exec=... | reason.slice(0,80)`；成交行 `成交: 买 n 笔 x BNB / 卖 n 笔 y BNB → 净 ...`。**口径差异提示**：`pnl()` 仅跳过 `success===false`（旧口径：不校验 status/trade_status），与 `tmp-round-pnl`/`ExperimentStatsService` 的 `status==='success'||trade_status==='success'` 口径不同——报告净额仅作回测观察，不用于回合对账。
- 退出：主 catch `FATAL message` exit 1；usage exit 1；成功 0。`--run` 超时/终态 return 0（源码现状）。
- 测试锚：无本脚本单测；相关 `_test_backtest_token_filter.cjs`（`tokenAddresses` 单票裁剪）、`_test_backtest_case_channel.cjs`（三通道）；依赖 `ExperimentFactory`（M2/M6，`createFromConfig` 写 experiments 行）；`--run` 现调用 `node src/run-engine.js`，M2 切 `ENGINE=rust` 后应改为调用 `richer-cli backtest` 或复用 M2 runner 单任务入口（OQ-6）。对拍 fixture 建议 `tools.backtest_token_case_create`（纯 cfg 组装抽取为纯函数）与 `tools.backtest_token_case_report`。

---

### 2.12 T12 实验删除/归档：`scripts/exp-cleanup.cjs` + 旧四步

#### 2.12.1 `exp-cleanup.cjs`（516 行，破坏性；用户裁定后才删）
- **红线**：绝不删有数据的实验行；候选必须 backtest 且非 running/initializing 且 `wss_price_ticks` 归属 0 行；无候选的引擎进程（`ps -eo pid,args | grep -E 'node .*(run-engine|main\.js)' | grep -v grep` 且行含候选 id）；默认 dry-run 只读清单+安全核对；`--commit` 才归档+导出+删。
- **CLI**（`parseArgs` 未知参数/缺值 throw → FATAL exit 1；`--help/-h` 打印用法 exit 0；须给 `--before` 或 `--match` 或 `--list` 否则 throw `须给...`）：
  `--before <id>`（边界：候选 `created_at < 目标实验.created_at` 严格小；目标不存在 throw）；`--match <正则>`（忽略大小写，作用于 `experiment_name.trim()`；非法正则 throw）；`--keep <id,...>`；`--archive-dir`；`--concurrency 8`、`--http-concurrency 24`、`--batch 400`、`--derived-concurrency 6`（均须 >0；batch 须 1..400）；`--skip-derived`；`--list <step1.json>`（断点续跑，须含 `candidates` 数组；无 `keep` 补 []）；`--commit`。`RJ_ROOT` 缺省 cwd；dotenv 从 `R/config/.env`。
- **Rust `--match` 正则安全子集（B1 QA 裁定；登记 divergence 建议 `DIV-M3-TOOLS-003`，Lead 消息中的 `002` 编号与既有 query-pagination 条目冲突，最终编号由 Lead 分配）**：unified `selectCandidates` 与旧四步 `list`/`readback` 共用同一自研引擎（零外部依赖），对有效 JS 正则绝不静默错解释：
  - **支持（与 JS `new RegExp(pattern,'i')` 非 `u` 语义逐位等价）**：字面量；`.` 匹配除 `\n`/`\r`/U+2028/U+2029 外任一 UTF-16 码元；`^`/`$`（非 multiline，仅输入首/尾）；`|`；捕获组 `(...)` 与非捕获组 `(?:...)`；量词 `* + ? {m} {m,} {m,n}`（可带惰性后缀 `?`，仅存在性判定不受影响）；字符类（范围与 `\d\D\s\S\w\W`；`[a-\d]`=`a`/`-`/`\d`，类转义不能作范围端点；`\b` 类内为退格；`[]` 永不匹配、`[^]` 匹配任意含换行）；转义 `\n \r \t \f \v \0 \xHH \uHHHH \cA` 与 JS 非 `u` 恒等转义（标点及其它字母）；词边界 `\b`（ASCII word=`[A-Za-z0-9_]`）/`\B`。**忽略大小写统一按 JS 非 `u` Canonicalize**：`Canonicalize(ch)` = 若 `toUpperCase` 恰得单字符且非「原文≥128→大写<128」则取该大写，否则取原字符（**不做非 ASCII `to_lowercase` 折叠**）；字面量比较 `Canonicalize(a)==Canonicalize(b)`，**字符类 `/i` 判定 `∃ a ∈ 类集合: Canonicalize(a)==Canonicalize(input)`**（Literal/Range 在编译期展开为 canonical 集合，Range 按此语义判成员，`\d\D\s\S\w\W` 保持 ASCII 谓词）。**非 ASCII 映射钉死在显式表 `NODE_UNICODE16_CANON`**（Node v23.4.0 / V8 12.9 / Unicode 16.0，1140 项；ASCII 另按 `a-z→A-Z`；全 BMP 65536 码元按 V8 实际 `/i` 等价类穷举 0 diff），**不依赖 rustc std Unicode 表**（rustc 1.100.1 表更新会在 U+0277↔U+A7DD、U+027C↔U+A7E2、U+A7CE↔U+A7CF、U+A7D2↔U+A7D3、U+A7D4↔U+A7D5、U+AB4B↔U+AB6C、U+AB4C↔U+AB6D 这 7 对产生 JS 无折叠的 false positive；Node 16.0 下 14 码点均恒等）。典型：`σ`/`ς`/`Σ` 互等（`^[σ]$` 选三者、`^[σ-ω]$` 含 `ς`）；`ǅ`/`ǆ`/`Ǆ` 互等；`ß`→`ß`、`ẞ`→`ẞ`（`^[ß]$` 只选 `ß`）；`é`↔`É`、`Å`≈`å` 但 ≠ `Å`；`K`/`ſ` 不折进 ASCII（`^[a-z]$` 不选 `K`/`ſ`）。
  - **明确拒绝（编译期 fail-fast，消息 `Invalid regular expression: /<pat>/i: Unsupported regex construct (JS-safe subset): <kind>`）**：lookahead `(?=`/`(?!`、lookbehind `(?<=`/`(?<!`、命名捕获组 `(?<name>`、数字反向引用 `\1`–`\9`、命名反向引用 `\k<...>`、Unicode 属性 `\p`/`\P`、legacy octal `\0<digit>`、非法 `\c`。**无法证明与 JS RegExp 精确等价的语法一律拒绝，绝不按字面量静默解释**；失败发生在候选选择/查询前（unified `selectCandidates` 先编译再遍历，legacy `list` 先编译再查库、`readback` 先编译再读库），绝不进入归档/删除。
  - **非法 JS 语法返回 JS 风格错误**：`Unterminated group`、`Unmatched ')'`、`Unterminated character class`、`Nothing to repeat`、`numbers out of order in {} quantifier`（`a{2,1}`）、`Range out of order in character class`（`[z-a]`）、`Invalid group`、`\ at end of pattern`；unified 与 legacy 错误前缀统一带 `/i`。
- **清单（只读）**：
  - 无 `--list`：`experiments` select `id,experiment_name,experiment_description,status,trading_mode,created_at,config->pointTypes->active,config->>strategyId` order id，range 1000 翻全；before 查询目标实验（select **`id,experiment_name,created_at,trading_mode,status`**；`exp-cleanup.cjs:223`，Rust/fixture 锁 `experiment_name`）；`selectCandidates(allRows,{beforeCreatedAt,match,keep})`（纯函数：仅 `trading_mode==='backtest'`；before 有效时间才参与比较，非法 created_at 不入选；match 过滤；显式 keep 从候选移入 keep 并记 matchedButKept；显式 keep 不在库也进 keep `{id,experiment_name:'（不在库）'}`）。
  - 对候选并发（`min(httpConcurrency,8)`）补统计：`trades` select id,trade_status,trade_direction,input_currency,input_amount,output_currency,output_amount where exp limit 5000；只 `trade_status==='success'`；近似净额口径买 `input_currency==='BNB'?input:output`、卖 `output_currency==='BNB'?output:input` 反号累加；`strategy_signals` select id count exact head; 写 `x.trades/x.signals/x.pnlApprox`（toFixed(4)）。`listed={at,match:match||(before?`before:${before}`:'.'),before,beforeCreatedAt,total:all.length,candidates,keep:keep ids,keptButMatched,tickRows:0,notBacktest,running}`。
  - `--list` 直接读文件，`wantIds=candidates.map(id).sort()`；0 候选打印 `候选 0 行——无事可做` return。
- **安全核对（只读，`--commit` 前）**：keep 与删除集相交 throw；candidates 必须全 backtest、非 running/initializing（否则 throw）；`countByExperiment('wss_price_ticks',wantIds)`（50 块 count exact）必须 0（否则 throw）；打印清单与 `DRY_RUN_OK ...`；非 commit return 0。
- **Rust 进程探针 fail-closed（B3 QA 裁定；登记 divergence 建议 `DIV-M3-TOOLS-004`，编号由 Lead 分配）**：`ProcProbe::list_engine_processes()` 返回 `Result<String,String>`；`RealProcProbe` 直接执行 `ps -eo pid,args`（去掉 JS 的 `bash -c ... || true`，在 Rust 内做 `node .*(run-engine|main\.js)` 且非 `grep` 的等价过滤），spawn 失败 / 退出码非 0 / 信号终止 / stderr 非空 / stdout 非 UTF-8 均返回 `Err`；unified 与 legacy delete 均立即中止（`FATAL 进程探针失败：...`，exit 1），不读取 leftRows、不做任何删除/回读（unified 按 JS 步骤序归档/派生在探针前，探针失败时归档可能已在位但绝不进入删除或写 readback/delete-log）。JS 基线 `catch { procs = '' }` fail-open 冻结不改，故 Rust 为安全偏离。
- **API 重试/并发**：`createLimiter(httpConcurrency)` 全局在途 DB；`withRetry(label,fn,retries=5)` 对 `res.error` 或 throw 的瞬时错误（`isTransientError`：空 message/`{"message":""}`/`fetch failed|超时|timeout|aborted|ECONN|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket|network|502|503|504|PGRST002|schema cache|statement timeout|deadlock detected|40P01|could not serialize|40001|lock timeout|other side closed|terminated`）重试；**`retries=5` → `attempt=0..5` 共最多 6 次请求（初始 1 次 + 5 次重试）**，失败后最多 5 次 sleep（attempt 0..4：`min(8000, 400*2^attempt)+rand(0..199)` = 400/800/1600/3200/6400ms+rand）；第 6 次（attempt===retries）失败直接 throw，非瞬时立即 throw。`runPool` 保序并发池；`chunkArray`；`md5Hex`。
- **commit 步骤**：
  1. 建 `archiveDir`（缺省 `path.join(path.dirname(R), 'exp-bt-cleanup-<stamp>')`，stamp=`ISO.replace(/[-:T]/g,'').slice(0,14)`）；`cleanup.log` 追加；写 `cleanup-list-step1.json`（不存在时）。
  2. 归档：`experiments-archive.json` 若已存在则比对 id 集合与 `wantIds` 完全一致复用并 md5；否则 `fetchByIds('experiments','*',wantIds)`（50/批 `.in`）校验行数/id 集恰等 → 写 `{at,match,count,experiments}`（`JSON.stringify(...,null,1)`），md5；打印 `ARCHIVE_OK rows → file｜md5｜bytes`。
  3. 派生导出（除非 `--skip-derived`，`exportDerived`）：对每个候选 id 以子进程 `execFile(process.execPath, [R/scripts/tmp-round-pnl.cjs, id, '--by-type'], {cwd:R, env, timeout:300000, maxBuffer:64MB})` 与 `tmp-noconv-tokens.cjs id`；并发 `derived-concurrency`；文件（不存在则建空）：`round-pnl-by-type.txt`（成功追加 stdout）、`round-pnl-by-type.err`、`round-pnl-fail.txt`（`${id} rc=${code}`）、`tokens.jsonl`（追加含 `TOKENS_RESULT=` 的行）、`noconv-fail.txt`、`noconv-stderr.txt`；断点续跑：`roundDone` 从 `round-pnl-by-type.txt` 匹配 `━━ <uuid> ━━` 取 uuid；`tokDone` 从 `tokens.jsonl` `"exp":"uuid"` + `noconv-fail.txt` uuid；todo=任一未完成；完成后 `tar -czf derived-data.tar.gz` 打包**恰以下 5 文件**（按源码 `files` 过滤：`round-pnl-by-type.txt, tokens.jsonl, noconv-fail.txt, noconv-stderr.txt, round-pnl-fail.txt`；**不含 `round-pnl-by-type.err`**；cwd=archiveDir）并 md5 打印 `DERIVED_ARCHIVE_OK`（tar 失败只 warn）。
  4. 删除前断言：`ps` 进程检查；重查 `experiments` left rows 必须仍全 backtest 且非运行；`wss_price_ticks` count 仍 0；`experiments` count exact `totalBefore`；打印 `ASSERT_OK ...`。
  5. 并发删除：先对 leftRows 并发（`httpConcurrency` 限流）算 `pre-count`（strategy_signals+experiment_tokens count exact）；队列按 `_n` 降序；`concurrency` 个 worker：`deleteOne`：对 `CHILDREN=[strategy_signals 400, trades 400, experiment_tokens 400]` 三表并行：循环 `select('id').eq('experiment_id').limit(1000)`（无 ORDER BY，避免主键扫描超时）；取 ids，`chunkArray(ids,min(opts.batch,400))` 并行 `delete().eq('experiment_id').in('id',chunk).select('id')`；返回行数不符打 warn；guard<100000；然后 `delete().eq('id').select('id')`；返回 0 时再查确认仍存在则 throw；返回 >1 throw；记录 stats；失败进 failed 不中断。
  6. 统计：`remainAfter=countByExperimentByIds('experiments',wantIds)`（注意：内部函数名 `countByExperimentByIds(table,ids)` 用 `.in('id')` count exact 50/批）；`totalAfter`；打印 `READBACK ...`；写 `delete-log-<ts>.json`。
  7. 独立回读 `readback(...)`：遍历 `experiments` order id range 1000（首屏 count exact）→ `out.experiments {total,returned,deletedSetRemaining,keep:[`id｜mode｜status｜name` 或 `★不在库`],keepMissing}`；`out.children` 对 11 张表（`strategy_signals,trades,experiment_tokens,token_holders,early_participant_trades,experiment_events,portfolio_snapshots,experiment_time_series_data,token_position_analyses,narrative_analysis_rounds,wss_price_ticks`）按 **10 chunk** `.in('experiment_id',c)` count exact head（`experiment_tokens` 膨胀后 in50 超时）；`out.byMode`；`out.danglingRefs`：剩余实验 config JSON 字符串包含任一被删 id 的记录；`out.all` 按 experiment_name zh localeCompare 排序；写 `readback.json`；`bad = deletedSetRemaining!==0 || 任一子表 error 或 rows!==0 || danglingRefs.length>0`；打印 `READBACK_OK ...` 或 `READBACK_FAIL ...`。
  8. 退出码：`remainAfter!==0 || failed.length!==0 || rb.bad` → `process.exitCode = rb.bad ? 3 : 4`；正常 0；参数/断言 throw → FATAL exit 1。
- **导出纯函数**（单测）：`selectCandidates, md5Hex, chunkArray, isTransientError, createLimiter, runPool, parseArgs`。
- 测试锚：`test/_test_exp_cleanup_tool.cjs`（110 行：selectCandidates 边界/保留/缺失 id/非法时间；parseArgs 缺省/校验/未知/缺值；isTransientError 正反；chunkArray；limiter/pool；md5）。对拍 fixture 建议 `tools.exp_cleanup_pure`（Rust 纯函数对拍）+ 真实 182 演练仅在用户裁定后。
- **旧四步**（保留兼容/手工分步；B10 补全退出码与批大小）：
  - `exp-cleanup-list.cjs --match <正则> [--keep ...] [--out <json>]`：只读；缺 `--match` stderr exit 2；写清单（`--out` 缺省 `/tmp/exp-cleanup-list.json`）；不按 before 边界（仅 match+keep）；`trades` limit 5000 / signals count / ticks count 50 批；异常 catch `FATAL` exit 1。
  - `exp-cleanup-archive.cjs <清单> <归档目录>`：备份 `experiments` 整行（`select('*')`，50/批 `.in`）写 `experiments-archive.json`（校验行数=清单）+ copy 清单；缺参 exit 2；异常 FATAL exit 1；`md5sum` 依赖 Linux。
  - `exp-cleanup-delete.cjs <清单> <归档目录>`：断言（候选⊆清单、归档 id 集一致、全 backtest 非运行、`wss_price_ticks` 归属 0（50/批）、无候选引擎进程；`md5sum` 校验归档）；子表 `CHILDREN=[strategy_signals 400, trades 400, experiment_tokens **300**]`（与一体主工具 400 略异）；逐表循环 `select('id').eq(experiment_id).limit(N)`（无 ORDER BY，guard<400）→ `.delete().eq(experiment_id).in('id',ids).select('id')`（无子批分块，一次 in N 个 id）→ 校验删除行数等于选中；无候选实验 id 的引擎进程（`ps` 命令行含候选实验 id 才拦截）；删除实验行后回读 `remain/totalAfter/sig/trd/tok`，写 `delete-log-<ts>.json`；**退出码：`remain===0 && totalAfter===totalBefore-done.length && failed.length===0 ? 0 : 4`（exit 4）**；`die()` 断言失败 exit 9；其余异常 FATAL exit 1。
  - `exp-cleanup-readback.cjs <清单> [--out json]`：只读；缺清单 exit 2；keep 与删除集相交 exit 2；读 `experiments` 全表（count exact）+ 11 张子表按 **10 chunk** `.in('experiment_id',chunk)` count exact（error 记入 out.children error）；计算 deletedSetRemaining/keep/danglingRefs/`all`；可选 `--out` 写 JSON；**退出码 `bad ? 3 : 0`（exit 3）**；异常 FATAL exit 1。
  - 迁移建议只迁 `exp-cleanup.cjs` 一体工具（旧四步留 JS 兼容或提供 `exp-cleanup legacy-*` 子模式；若迁须保留上述 exit 3/4/9 与 batch 差异）。

---

### 2.13 T13 关联 daily / 名单维护（M3 边界候选）

#### 2.13.1 `scripts/scan-copy-trade-clusters.cjs`（335 行，182 跑，daily step5 前置）
- 目的：近 N 天 `wss_price_ticks` 扫描钱包对 → `config/rosters/copy-wallet-roster.json`（`--commit` 才写；默认只打印报告）。
- 参数：`--days 14`、`--min-tokens 5`、`--block-win 5`、`--sell-win 8`、`--co-token-thr 3`、`--min-followers 2`、`--extreme-co 200`、`--extreme-ratio 0.8`、`--rescue-hops 1`、`--no-orphan-rescue`、`--from-cache`（复用 `data/offline-cache/copy-trade-pairs.json.gz`）、`--commit`；常量 `MIN_TICK_BNB=0.001`（尘门）、`PAGE=1000`；锚钱包 `ANCHORS` 三址 + FLY 镜像 `FLY_TOKEN=0x4ec2...7777`；`sinceMs=Date.now()-DAYS*86400e3`。
- 流程：`fetchAll`：`wss_price_ticks` select `id,token_address,trade_type,trader_address,sender_address,bnb_amount,block_number,block_time`；先用 `gt('id',0)+gte('block_time',sinceIso)+order id asc limit 1000` 30s 探测（失败退全表 id keyset + 内存时间过滤）；逐页 keyset `gt(id,lastId)`；过滤尘 `bnb>=0.001`、时间、`wallet=(sender||trader).lower`；行压为 `{w,t,buy,bnb,blk}`；打印 `[拉取] 完成：DB X 行 → 内存 Y 行（...万，... min）`（协议行被 parse.js 锚定）。`pass1`：per wallet distinct token Set，`tokens>=MIN_TOKENS` 为 active；打印 `[Pass1] ...`。`pass2`：对 active 钱包 per token 记首买 `{blk,bnb}`（按 blk 最小）与末卖 blk（按 blk 最大）；每 token 首买按 blk 升序，i<j 且 `blk_j-blk_i<=BLOCK_WIN` 两两配对（`pairEval++`），pairKey 字典序 `a|b`；`co++`；方向计数 a 先买→laterB++ / b 先买→laterA++（同块不加）；等额镜像 `lo>0 && hi/lo<=1.25`（≈金额比≥0.8）→`even++`；双方有末卖且 `abs(sa-sb)<=SELL_WIN` → `sellSync++`；打印 `[Pass2] token 首买索引 F，配对评估 E 次，pair 总数 P`（协议行）。`dumpPairs`：`data/offline-cache/copy-trade-pairs.json.gz`（`{meta:{...fetchMeta,flyBuyers,walletCount,pairCount,wallets},pairs:[{k,...st}]}`；`wallets` 仅 active（`tokens>=MIN_TOKENS`）的 `{tokens,buys,sells}`）；打印 `[缓存] pair 统计 dump → ...（P 对，MB）`（协议行）。`--from-cache` 读回缓存（取数参数以缓存 meta 为准）。判据 → 名单：共享 `scripts/shared/copy-roster-build.js` `buildRoster(pairs, params)`（单测 `_test_copy_roster_orphan_rescue.cjs`/`_test_copy_wallet_roster_factors.cjs`）；脚本先打 4×4×4 定标矩阵 v3（`memberNeedsLeader:true`，on/off 救援差值），再用终版参数（`coThr=--co-token-thr`, `sellSyncThr=--sell-sync-thr(0)`, `evenThr=--even-thr(0)`, `minFollowers`, `memberNeedsLeader=--member-needs-leader`, 救援参数）跑正式名单；`fullReport`：锚检查（`ANCHORS` 三址全命中否则 `anchorOk=false`）、FLY 买家命中、top20 强度样本。非 `--commit` 打印 dry-run 先 `exit 0`（**不检查锚**）；`--commit` 时若 `!anchorOk` → `exit 1` 拒写；commit 写 `config/rosters/copy-wallet-roster.json`（`{version:1,generatedAt,params:{days,minTokens,blockWin,sellWin,coTokenThr,sellSyncThr,evenThr,minFollowers,memberNeedsLeader,orphanRescue,extremeCo,extremeRatio},wallets}`）并 exit 0；catch `FATAL` exit 1。输出协议行 `[拉取]/[Pass1]/[Pass2]/[缓存]` 被 `parse.js` `parseSybilScanRun` 锚定（见下）。
- 迁移建议：**M3-T12 或延后**；纯算法（`copy-roster-build.js`）可先纯迁；由于涉及 roster 静态快照/引擎重启与 daily cron，slice 低优先级（非高频策略迭代查询，但属 daily cron）。

#### 2.13.2 `scripts/build-sybil-clusters.cjs`（267 行，daily step5；纯函数 `buildClustersFromPairs` 导出）
- 读 `data/offline-cache/copy-trade-pairs.json.gz`（不存在/空 exit 1）；参数：`--edge-mode and|or`（默认 and；非法 exit 1）、`--co-thr 50`、`--ratio 0.5`、`--and-ratio 0.7`、`--min-size 3`、`--tier2-co 20`、`--tier2-ratio 0.85`、`--tier2-and-ratio 0.85`、`--dist-tokens 50`、`--commit`。
- 纯函数 `buildClustersFromPairs(pairsArr, walletsStat, opts)`：
  - 边：`co>=tier2Co`；`ssR=sellSync/co`、`evR=even/co`；`tier1 = co>=coThr && (useAnd ? ssR>=andRatio && evR>=andRatio : ssR>=ratio || evR>=ratio)`；`tier2 = useAnd ? ssR>=tier2AndRatio && evR>=tier2AndRatio : ssR>=tier2Ratio || evR>=tier2Ratio`；tier1 优先 else tier2 addEdge；key `k='a|b'` 拆分；无 a/b 跳过；统计 tier1Edges/tier2Edges。
  - 连通分量 DFS；`comp.length>=minSize`；comp 排序；clusters 按长度降序、首元素升序。
  - 分发号通道：`walletsStat` 对象：`buys===0 && sells>0 && tokens>=distTokens` → lower; sorted。
  - `union=[...new Set(clusters.flat(), distributors)].sort()`。
  - 返回 `{clusters,distributors,tier1Edges,tier2Edges,union}`。
- main：读缓存 `pairs` 与 `meta.wallets`（缺 wallets 打印警告跳过分发号通道）；构建；打印协议行（`pair 缓存: ...`、`判据模式: ...`、`一档强边...`、`二档强边...`、`分发号...`、`大簇...`、簇大小分布、Top10、探针 `0x371903...` / `0x7154c0...`）；非 commit 不写；commit：读旧 `config/rosters/sybil-clusters.json`，`withStableGeneratedAt(prevRoster,out,now)`（共享 `scripts/shared/sybil-roster-utils.cjs`：语义未变保留旧 generatedAt 防无意义 diff）；写 `{version:1,generatedAt,note,params:{edgeMode,coThr,ratio,andRatio,minSize,tier2Co,tier2Ratio,tier2AndRatio,distTokens,source,sourceDays},clusters:[{id,size,maxCo,pairs,wallets}],distributors,wallets}`（**审计字段口径**：`maxCo`/`pairs` 仅用 `pairIndex`（只收 `co>=tier2Co` 的 pair）统计——`maxCo` 为簇内命中 pair 的最大 co、`pairs` 为簇内 pairIndex 命中对数；FA 不消费）（JSON 1 空格+换行）；打印 `已写入 ...（N 簇 + M 分发号 / U 钱包）`；语义未变打印保留旧 generatedAt。
- **`note` 必须与 JS 逐字节一致（B2 QA 裁定）**：固定模板含「pair 域结构性隐身」（`scripts/build-sybil-clusters.cjs:246`）；`tools_cli11` 断言完整 note 与落盘文件整字节（已知 pair 缓存固定时钟 oracle）。
- 退出：缓存缺失/空/非法 mode exit 1；正常 0；异常?（main 无 catch，throw 退出非 0）。
- 协议行被 `parse.js` `parseSybilScanRun`/`parseSybilBuildRun` 锚定（fixture `_test_daily_parse_summary.cjs`）：正则见 `parse.js`（共 136 行，正则位于 L91-134）（`[拉取] 完成：DB X 行 → 内存 Y 行`、`[Pass1] 钱包 W → 活跃（>= K token）A`、`[Pass2] token 首买索引 T，配对评估 N 次，pair 总数 P`、`[缓存] pair 统计 dump → X（P 对，M MB）`；`pair 缓存: P 条（days=D，wallets 统计 W 个|无（老缓存））`、`判据模式: edgeMode=(and|or)`、`一档强边(...): N 条`、`二档强边(...): N 条`、`分发号(零买入纯卖 tokens>=K): N 个`、`大簇(size>=K): C 个，钱包并集（含分发号）U 个`、`已写入 X（C 簇 + D 分发号 / U 钱包）`）。
- 测试锚：`test/_test_sybil_build_clusters.cjs`（真值表）、`_test_sybil_cluster_factor.cjs`、`_test_copy_roster_orphan_rescue.cjs`、`_test_daily_parse_summary.cjs`。迁移归属：纯 `buildClustersFromPairs` + `withStableGeneratedAt` 可归 `richer-analysis`/`richer-cli`；写 roster 文件属本地文件（非 DB）。

#### 2.13.3 `scripts/build-machine-wallets-roster.cjs`（84 行）
- 参数：`--write`、`--version <n>`（缺省 `(prev.version||0)+1`）、`--date <YYYY-MM-DD>`（默认 UTC today）；读 `gmgn_wallet_profiles` select address,tags order address keyset（1000/页）→ 过滤 `tags` 任一 ∈ `['arbitrager','sandwich_bot']` → address lower 去重排序 → 校验 `/^0x[0-9a-f]{40}$/`（非法 throw）；读旧 `config/rosters/machine-wallets.json`；统计 added/removed；写 `{version,note,wallets}`（非写只打印 dry）；`--write` 写文件后回读校验 version/wallets 长度；打印 `WROTE ...`；异常 `FATAL` exit 1。测试锚：无专属脚本单测（机器名单因子 `_test_mm_machine_net_buy_heavy_arm.cjs` 等）；迁移低优先级（roster 维护）。

#### 2.13.4 `scripts/daily-model-update/*`
- `run-daily.js`（124 行）：cron 编排（gitSync `pull --rebase origin main` best-effort；`resumeOrStart` 查 `model_iteration_metrics`；顺序 step3→step4→step5；`done===true` 才是完成判据；running>24h 置 fail 新建；`lib/db.js` Supabase service key；step 级/per-experiment 断点；step5 自动 commit/push sybil roster 且有 sanity gate）。**边界**：依赖 `model_iteration_metrics` 表与 `/model-metrics` 页面（M6）；M3 工具迁移后，daily 编排可保留 JS 调用 Rust CLI（stdout 协议不变）或随 M6 重写；建议在 M3 只锁 `lib/parse.js` 协议与子进程 CLI 输出，不把 cron/git push 纳入 Rust CLI core（OQ-7）。
- `lib/parse.js`（136 行；正则位于 L91-134）：纯函数零依赖，`parseTokenProfileRun` / `parseWalletProfilesRun` / `parseSybilScanRun` / `parseSybilBuildRun`（正则见 §2.5/§2.6/§2.13；全字段 null 容错）；测试 `_test_daily_parse_summary.cjs` 是协议漂移唯一防线。

#### 2.13.5 M3-T13 交付说明（2026-12-25）
- **Rust 实现落点**：
  - `richer-analysis::copy_scan`：`normalize_tick_row`（尘 0.001/内存时间窗/`wallet=(sender||trader).lower`/`trade_type==='buy'`）、`pass1`、`pass2`（首买取最小块并保留同块先遇 bnb、末卖取最大块、窗口 `diff<=blockWin`、等额 `hi/lo<=1.25`、同步卖 `<=sellWin`、`laterB` 方向语义原样）、`pairs_to_array`/`dump_pairs_payload`（meta 扩散键序 + `flyBuyers/walletCount/pairCount/wallets`）、`parse_pairs_cache`（Map 去重保位置取末值）、`format_load_cache_line`（`flyBuyers?.length + ' 个 FLY 买家'` 字符串拼接/undefined 语义）、`fly_buyers_from_meta`、`report`（三锚全集 + FLY 命中顺序）。
  - `richer-analysis::roster`：`build_roster_pairs`（按 `RosterPair` 记录 + HashMap 索引，保留 JS Map 插入序；Value 域按 JS 语义：字符串字段 `+` 拼接、缺 `co`→`coTokens:NaN`、`Math.max` NaN 传播、排序 tie 稳定）；`check_sanity_gate` 修复 QA N7（limits 扩散原值+自定义键、build/scan 字段 JS 关系/严格不等语义、prev 真值门）；`semantic_roster_key` 接受数组、`with_stable_generated_at` 按对象扩散语义。
  - `richer-cli::scan_copy`：子命令 `richer-cli scan-copy-trade-clusters`（`--days/--min-tokens/--block-win/--sell-win/--co-token-thr/--min-followers/--extreme-co/--extreme-ratio/--rescue-hops/--no-orphan-rescue/--commit/--from-cache/--member-needs-leader/--sell-sync-thr/--even-thr`，新增 `--help`；未知参数忽略）。DB 经注入 `CopyScanGateway::fetch_ticks_page(after_id, since_iso, limit=1000)`（select 列/`gt('id')`/可选 `gte('block_time')`/order id asc 形状见 trait 文档）；二进制占位 `UnavailableCopyScanGateway` fail-loud（先按 JS 打 `[形状] ... 退全表` 行再 `FATAL` exit 1）；`--from-cache` 纯文件可端到端运行。探针/分页/500 页进度/空页 `data[-1].id` TypeError quirk/`空数据，中止`/`--commit` 锚门（dry-run 不检查锚）/`--commit` 写 `copy-wallet-roster.json`（2 空格，无末尾换行）/定标矩阵 v3/终版/救援/`fullReport` 与 JS 逐字节（fixtures 锁）。
  - `richer-cli::daily_tools`：`build-sybil-clusters` / `build-machine-wallets-roster` 已交付基础上对齐 JS 缺口——移除 `create_dir_all`（父目录缺失与 JS 一致 exit 1 不写）；machine `prev.version` 用 JS `+`（字符串 `"2"+1=21`）、prev 钱包 `String(s||'').toLowerCase()`；写盘/回读校验/`note` 保持逐字节（fixtures 锁）。`build-machine-wallets-roster` 仍由宿主注入 `MachineRosterGateway`。
  - `richer-cli::daily_parse`：按 JS 正则语义重写手写匹配（`\s` 完整 JS 空白集含换行/BOM、`^/$` 多行行终止符含 CR/U+2028/2029、`.` 不跨行终止符、`.*?` 同行惰性扫描、`\S+` 贪婪回溯（`（` 路径）、`parseInt`/`parseFloat` 语义与 `NaN`→null、mP2/mDump 回退判定修正）；**QA B1**：写入行 `source=offline,\s*([^）]+)` 取 comma 与首个 `）` 间 raw 原文，raw 为空才不匹配、raw 非空即 `trim_js`（全空白/换行/BOM/U+2028/2029/CR 回溯吃一空白→`classifier_version:""`；逗号紧邻 `）` 零字符不匹配）；`daily-parse` CLI 四 kind 保持。OQ-7：`run-daily.js` 编排/cron/git push 不迁；仅锁 `lib/parse.js` 协议与子工具 stdout（scan/sybil/machine 输出均被 fixtures 锁定）。
- **Fixtures / recorder**：`scripts/rust-parity/record-m3-tools-daily-fixtures.cjs` + `m3-tools-daily-sandbox.cjs` 录制 `copy_scan_pure.json`（16 ops：pass1/pass2/report，vm 抽取真实脚本函数）、`scan_copy_trade_clusters_cli.json`（15 cases：fresh/from-cache/commit/锚门/dry/形状回退/空数据/DB 错误/坏 days/ENOENT）、`build_sybil_clusters_cli.json`（10 cases：dry/commit/generatedAt 稳定/or/老缓存/缺 days/参数缺值/错误）、`build_machine_wallets_roster_cli.json`（7 cases：dry/write/version+date/字符串 prev.version/flags quirk/1001 分页）；均登记 `record-m3-tools-fixtures.cjs` `EXTRA_FIXTURES` 与 `index.json`，`roster_pure.json` 增补 N7/N8 ops（35→40），`daily_parse.json` 增补 T13 边界 ops（20→35，含 QA B1 空白 classifier_version 回溯与零字符对照）。`specSha256` 全站同步。
- **测试锚**：`rust/crates/richer-cli/tests/tools_cli14_daily.rs`（4 fixtures 逐字节/结构化对拍 + scan 分页/1000 行空页 quirk + help/unavailable + sybil/machine 缺目录/非法地址）；`tools_cli11_roster.rs`（`roster_pure` 40 ops + sybil/machine CLI）；`rust/crates/richer-analysis/tests/copy_scan_units.rs`（row 归一/首买末卖/等额/同步卖/缓存键序/加载日志/锚）；`tools_cli4.rs`（daily_parse fixture 自动覆盖新边界）。
- **已知偏差候选（仅登记，不写 `divergence.json`）**：
  1. pair 缓存 `.json.gz` 压缩字节与 Node zlib 不同（`TC-OQ-1` 既定：解压后 payload 逐字节一致）；`[缓存] ... MB` 日志按各自压缩文件大小 `toFixed(1)`，大 payload 末位可能不同（fixtures 小 payload 同为 `0.0`）。
  2. 二进制 fresh 路径无 PostgREST transport（与全部 M3 DB 工具一致走注入网关占位 fail-loud）；JS 探针 30s `Promise.race` 超时由宿主网关负责，Rust CLI 同步调用不内置计时器；`--days abc` 归一化输出 `RangeError: Invalid time value`（JS 模块顶层未捕获栈省略）。
  3. sybil/machine 致命错误的 Node stack 行不逐字复刻（QA N1 同类）：首行语义/退出码/零写盘对齐，JS `FATAL Error: ...\n at ...` vs Rust `FATAL ...`/原始错误；父目录缺失 JS `ENOENT: ...` 栈 vs Rust os error 文本（均 exit 1 且不落文件）。
  4. `buildRoster` 恶意无 `|` key（JS w2=undefined）等 Value 域边角（QA N8）仍保留（真实 pair 缓存键恒为 `a|b`）；`buildClustersFromPairs` 对 `walletsStat` 数组形态的边角同属非真实输入域。

---

## 3. 共享纯模块、复用已迁 crate 与新 crate 支持

### 3.1 工具依赖的共享纯模块落点（**Lead 裁定钉死**）

| 模块 | 源 | 归属（已钉死） | 复用/说明 |
|---|---|---|---|
| token 分类器 + 常量 | `scripts/shared/token-classifier.js` / `classifier-constants.js` | `richer-analysis::token_classifier`（新） | 本 spec §2.5.1 逐函数；被 `build-token-profiles`（+不迁的 OPB 参考）消费；不依赖 richer-fa |
| 卖腿去抖规则 | `src/strategies/StrategyEngine.js` `normalizeSellDebounce`/`normalizeSellLegDebounce`/`normalizeSellKind`/`normalizeSignalGate` | **已在 `richer-strategy::strategy::normalize`（M1-T2）**；迁移脚本纯函数新增 `richer-strategy::strategy::sell_debounce_migration` | `migrate-sell-debounce-legs.cjs` 依赖错误文案特征串，须复用同规则/逐字文案对拍 |
| 浏览器镜像 | `src/web/static/js/sell_debounce.js`（UMD） | 静态资产（M6/原样服务）；规则单一真相=richer-strategy `normalize*` | `_test_sell_debounce_leg_config` G 段锁镜像；Rust 迁移后 M6 静态页仍调用 JS 镜像，须与 richer-strategy 规则等价（跨语言 fixture） |
| 条件求值 / 校验 / 注册表 | `ConditionEvaluator.validateCondition/parseCondition/extractBuyRangeFromCondition`；`StrategyEngine.loadStrategies`；`StrategyLibraryService.validatePack/validateLegs/validateBurstCooldownSection/validateExperimentPointTypes`；`module-registry.js`；`point-type-router.js`；`sell-point-type-router.js`；`FactorBuilder.getAvailableFactorIds` | **全部已在 `richer-strategy` M1-T2 落盘**：`strategy::{validate,module_registry,point_type,sell_point_type,constants,engine,normalize}`（`mod.rs` 重导出 `validate_pack`/`validate_legs`/`assert_module_key`/`resolve_modules`/`resolve_point_type_override`/`effective_point_type_active`/`resolve_point_type_card_quota`/`resolve_sell_point_type_override`/`resolve_sell_point_type_policy_override`/`get_available_factor_ids`/`PRE_BUY_CONDITION_FACTOR_KEYS`/`GMGN_CONDITION_FACTOR_KEYS` 等） | **单一实现，不得在 `richer-analysis` 另建 `strategy_pack` 副本**；CLI、M3 analysis、M6 web 统一依赖/复用；`richer-analysis` Cargo 加 `richer-strategy` 依赖（按 `point-type-routing.md`），方向只许 `analysis→strategy` |
| 策略库 DB 仓库 | `StrategyLibraryService`（class 的 list/getById/list by name/create/update(expectedVersion)） | **`richer-analysis::strategy_library`**（共享；`StrategyLibraryRepo` trait + version/SKIP/upsert 流程；PostgREST 传输由 `richer-supabase`/调用层注入；校验委托 `richer-strategy::strategy::validate_pack`） | `deploy-*` / `migrate-*` / clone 用；乐观并发 `expectedVersion` 必须保留；M6 web 同用，**不建 CLI→web 边** |
| 量化快照/观测 | cheat-snapshot/state/mapper/grade/shadow-judge/factor-responders；buy-point-snapshot/state/mapper；factor-pre-buy-check | `richer-analysis`（M3 analysis specs：`cheat-analysis.md` / `buy-point-analysis.md` / `factor-checks.md` / `tpa-sell-gate.md`；core leaves 已 M1） | CLI 直接复用，不在 CLI 重写 |
| 参与者画像 | `src/market-analysis/participant-profile.js`（PP1） | `richer-analysis` | `gmgn-token-forensics` 与 BuyPointCheckService 观察段同源（`_test_participant_profile`） |
| 钱包画像 | `src/services/wallet-profile-builder.js` + low/good/tiny 三特性 | `richer-analysis` | `build-wallet-profiles` 消费；`_test_wallet_profile_builder` 锁 |
| 回合归因/官方统计 | `tmp-round-pnl.cjs::attributeRounds`；`ExperimentStatsService.calculateTokenPnL/calculateStatsFromReturns` | M2 → `richer-backtest`（`stats`） | M3 `tmp-noconv-tokens` / `exp-cleanup` 复用；`tmp-round-pnl` CLI 亦 M2 |
| Case 集合同步 | `src/web/services/CaseCollectionService.js` | **`richer-analysis::case_collection`**（Lead 裁定共享核心：`CaseCollectionRepo` trait + `_syncToken`/租约/sweep/list/syncStatus/水位/幂等语义；PostgREST 注入） | CLI 与 M6 web 共用；串行链/双水位语义不可改；B11 的幂等/上限细节按 §2.9 |
| 实验克隆纯配置 | `scripts/clone-experiment.cjs` 10 纯函数 + 2 常量 | 纯函数 **`richer-strategy::strategy::clone_config`**（依赖已在 strategy 的 point_type/sell_point_type）；CLI 壳 `richer-cli` | 无环；`applyGmgnPreBuy` 默认常量放 `richer-config`/`richer-strategy` |
| GMGN 客户端 | `src/core/gmgn-api/{base-api,portfolio-api}.js` 的最小 `getWalletStats` 面 | `richer-cli::gmgn_client`（仅 CLI 工具面；不属引擎 gmgn 门服务；OQ-2 CLOSED） | 只迁 Normal Auth GET；Critical Auth/其它 API 不在 M3 |
| 每日协议解析 | `scripts/daily-model-update/lib/parse.js`（136 行） | `richer-cli::daily_parse`（或保留 JS 测试锁） | 正则是协议；必须与 CLI 输出同批维护 |
| 采集回填（T15） | `scripts/backfill-token-creates.cjs` + `src/collectors/token-create-backfill.js` | **M4 `richer-collector` + `richer-cli` 子命令** | 只写 `wss_events kind='token_create'`；M3 不重写 |

### 3.2 复用已迁 crate / 需要新 crate 支持（B7 按真实路径修正）

**可直接复用（已落盘；不要复制）**：
- `richer-core::jsnum`：数值/`toFixed`/`Math.round`/`parseFloat`/字符串化（所有输出数值、`episodePnlBnb`、`anchorCountAt` 时间解析边界）。
- `richer-core::fa_shared_constants`：`AGGREGATOR_ROUTER_ADDRS`/`GMGN_ROUTER_ADDR`、`MARKET_MAKER_BUY_TYPES`/`market_maker_buy_type_condition`、`ACT_STAGE_HOT_MIN_ATH_VS_PCT`/`is_cold_stage`、`CHEAT_LEVEL_SCORES`/`cheat_grade_score`、`SELL_CAP_LINES`/`SELL_CAP_USD_PER_BNB`/`sell_cap_usd_note`/`SELL_POLICY_VALUE_DOMAIN`/`STALL_QUIET_HOLD_*`/`ACTIVITY_HOLD_DEFAULTS`、`SELL_PASS_GATE_IDS`、`ENTRY_SMALL_SELL_BUNDLE*`、`BURST_COOLDOWN_DEFAULTS`/`BURST_CREW_*`。
- `richer-core::fa_pure_monitors`：`locate_burst_crew`、`build_burst_cooldown_view`、`evaluate_burst_cooldown`、`detect_swings_core`/`detect_swings_bp_value`/`detect_swings_fa_value`、`is_mm_shape_alive_loose/strict` 等（`swings` 算法核心与 BP/FA 适配器；FA 侧专用 `richer_fa::swings::{detect_swings_on_pairs,detect_swings_on_arr,trend_swings_of}` 亦已落盘）。
- `richer-core::launch_price`：`resolve_launch_price_bnb`/`floor_launch_price_bnb`/`p0BnbFromMaxRaising`/`fitFlapP0Bnb` 等。
- `richer-strategy::condition_evaluator`：`ConditionEvaluator`（`mine-ladder` / `golden-dog` age union / `scan-unknown` / `validate_pack` / StrategyEngine）。
- `richer-strategy::strategy::{validate,module_registry,point_type,sell_point_type,constants,normalize,engine,pack}`：
  - `validate_pack`/`validate_legs`/`validate_legs_value`/`validate_burst_cooldown_section`/`validate_experiment_point_types`；
  - `assert_module_key`/`resolve_modules`/`list_module_versions`/`module_variants`/`MODULE_NAMES`/`FACTOR_GENERATION_KEY`；
  - `resolve_point_type_override`/`effective_point_type_active`/`resolve_point_type_card_quota`/`assert_point_types_valid`/`assert_leg_point_type_bindings`/`point_types`/`point_type_ids`/`POINT_TYPE_VERSION`；
  - `resolve_sell_point_type_override`/`resolve_sell_point_type_policy_override`/`effective_sell_point_type_active`/`effective_sell_point_type_policy`/`sell_point_types`/`sell_point_type_ids`/`SELL_POINT_TYPE_VERSION`；
  - `normalize_sell_debounce`/`normalize_sell_leg_debounce`/`normalize_sell_debounce_by_type`/`normalize_sell_kind`/`normalize_signal_gate`/`normalize_cards`；
  - `get_available_factor_ids`/`get_available_factor_ids_from`/`fa_baseline_key_set`/`FA_BASELINE_FACTOR_IDS`/`HARDCODED_AVAILABLE_FACTOR_IDS`/`PRE_BUY_CONDITION_FACTOR_KEYS`/`GMGN_CONDITION_FACTOR_KEYS`（**`getAvailableFactorIds()` 的 Rust 实现，不再是“richer-fa 待确认”**）；
  - `resolve_strategy_pack`/`build_strategy_config_without_pack`/`StrategyEngine`。
- `richer-fa`：`FourMemeFactorAggregator` 等价实现（`mine-ladder` 真 FA 重放；`lifecycle::get_factor_keys(now_ms)` 返回 490 键）；**只依赖 `richer-core`**。
- `richer-backtest`（M2，进行中）：`ExperimentStatsService` 纯统计、`attributeRounds`、`BacktestTickCache`、并行 runner 入口（`backtest-token-case --run` 切换）。

**需要新 crate/模块支持**：
1. **`richer-analysis`（M3；当前 5 行 skeleton，需加 `richer-strategy` 依赖）**：`token_classifier`（含 constants）、`cheat_regression_lib`、`buy_point_lib`/`mine_ladder`、`golden_dog_lib`、`strategy_library` 共享仓库、`case_collection` 共享核心、`participant_profile`、`wallet_profile_builder` 及三特性；以及既有 M3 analysis 模块（cheat snapshot/grade/mapper/responders、buy-point snapshot/state/mapper、factor-pre-buy-check）。**不得包含 `validate_pack`/`module_registry`/`point_type`/`sell_point_type`/`get_available_factor_ids` 的第二份实现**。
2. **`richer-strategy` 增量**：`strategy::sell_debounce_migration`（复用既有 normalize）、`strategy::clone_config`（10 纯函数 + 2 常量）；已有 validate/module_registry/point_type/sell_point_type/constants 不搬迁。
3. **`richer-supabase`（或 `richer-cli::db`）**：目前仅纯 URL/headers/分页逻辑；M3 全部 DB 工具需要有 HTTP 执行器（超时、重试/退避、keyset/range 查询、`.or()` 逻辑树串构造、count exact、upsert onConflict、service key 优先级、RLS 提醒）。建议扩为薄 PostgREST 客户端（纯层保留可测），CLI 工具共用。
4. **`richer-cli` 子命令族**：`cheat-regression`（含 `replay`）、`buy-point`、`golden-dog-miss`、`scan-unknown-factors`、`build-token-profiles`、`build-wallet-profiles`、`gmgn-wallet-profiles`、`gmgn-token-forensics`、`case-sync`、`strategy deploy|derive-pack|migrate-debounce`、`clone-experiment`、`exp-window`、`exp-types`、`backtest-token-case`、`exp-cleanup`、`noconv-tokens`、`daily-parse`（可选）；加依赖 `richer-analysis`/`richer-strategy`/`richer-supabase`/`richer-backtest`（按需）。Frozen CLI 参数与输出协议兼容（strategy-loop/runbook 调用）。
5. **文件/流式能力**：`std::fs` 原子 tmp+rename、gzip/JSONL 流式读写（wallet profiles/GlobalTickCache/checkpoint）、CSV/BOM、目录清理；HTTP 客户端选型由 Lead 决定（允许同步 CLI + 轻量 HTTP）。
6. **时间/随机**：`Clock` 注入（`Date.now()` 出现在 `build-wallet-profiles --days`、金狗 `horizonMs` fallback、gmgn 年龄、日志时间戳；测试用 fake clock，`ranAt`/`ts` 文件名可由 fixture adapter 控制）。
7. **不引入**：JevClient/LLM 实时调用（§1.2）、narrative、gang 服务、OPB 在线分类、legacy preBuy/GMGN 门评估服务本体（保留 `richer-strategy::strategy::constants` 中的静态键集用于扫描/校验）。
8. **边界归属**：T14 浏览器 smoke → M6 `richer-web` 静态回归；T15 `backfill-token-creates.cjs` → M4 `richer-collector` + `richer-cli` 子命令。

**依赖方向（无环，Lead 裁定；“→”=依赖）**：`richer-strategy → richer-core`；`richer-analysis → {richer-core, richer-strategy}`；`richer-cli / richer-web / richer-backtest / richer-engine → 下层按需组合`（`richer-cli` 可依赖 `richer-analysis`/`richer-strategy`/`richer-supabase`/`richer-backtest`）；`richer-strategy` 不依赖 `richer-analysis`（禁止反向边），`richer-fa → richer-core` 唯一内部依赖。


## 4. 切片建议（依赖拓扑序，供 Lead/PM 拆卡）

1. **M3-T0 基础**：PostgREST 执行器/分页重试（`richer-supabase`/`richer-cli`）、`richer-core::jsnum` 集成、协议/退出码/原子写公共库、`richer-analysis::token_classifier` 纯迁移 + fixture；**直接复用 `richer-strategy` 既有校验/注册表/键集/卖腿归一化（不搬不抄）**；`richer-analysis` Cargo 补 `richer-strategy` 依赖；`richer-analysis::{strategy_library,case_collection}` 共享仓库/同步核心接口面。
2. **M3-T4** `scan-unknown-factors`（只读；复用 `richer-strategy::{ConditionEvaluator,strategy::validate,strategy::constants}`；按 B12 分页）。
3. **M3-T3** `golden-dog-miss`（lib 纯 + run 只读；复用 `richer-strategy::strategy::point_type` 激活表、ConditionEvaluator age union、`richer-fa` mine-ladder；按 B12 批 ≤100+分页；B4 exit 0 严格复刻）。
4. **M3-T1** `cheat-regression`（lib 先；run `--dry` + `replay` 子命令 + `--list` + `--update-expect` + `--experiment --dry`；非 dry/`--add` 等实时 Jev 入口 **`UNSUPPORTED_LIVE_LLM` exit 3**；依赖 cheat snapshot/grade/mapper/shadow judge；`--dry` 存档语义按 B3）。
5. **M3-T2** `buy-point`（lib + mine-ladder 先；build-set/build-set-signals + run `--dry`；非 dry run 实时 Jev → exit 3；build-set ladder 按 B2 读 v2 `definition.buyLegs` + 外部/旧行 fail-fast；依赖 FA 全量 + buy-point snapshot/state/mapper + factor-pre-buy-check）。
6. **M3-T8** 策略包/克隆工具（复用 `richer-strategy::{validate,module_registry,point_type,sell_point_type}`；新增 `richer-strategy::{sell_debounce_migration,clone_config}` 纯函数 + `richer-analysis::strategy_library` 仓库；deploy 内容按 OQ-4 读外置版本化 JSON/快照，不硬编码；再 deploy/migrate/clone/tmp-mm-set-window/tmp-noconv-exptypes）。
7. **M3-T5** `build-token-profiles`（在 T0 分类器与 PostgREST 后；协议锁；B6 硬编码边界 fixture）。
8. **M3-T6** `build-wallet-profiles`（GlobalTickCache/Streaming/spill/checkpoint 较复杂；依赖 wallet-profile-builder 纯模块先迁；B10 文案/退避/columnsTag 对拍）。
9. **M3-T10** `backtest-token-case`（需 M2 回测引擎/runner 入口就绪；`--run` 接 `ENGINE=rust` 或按 OQ-6 处理）。
10. **M3-T9** `case-sync`（`richer-analysis::case_collection` 共享核心 + CLI；M6 web 复用；B11 fixture）。
11. **M3-T11** `exp-cleanup` + `tmp-noconv-tokens`（破坏性；依赖 M2 统计、tmp-round-pnl；必须保留所有安全断言与 B10 旧四步退出码；真实库操作需用户裁定/Lead 演练）。
12. **M3-T7** GMGN 两工具（外部 API 配额/写表；`richer-cli::gmgn_client`，OQ-2 CLOSED；可放最后）。
13. **M3-T12** daily 关联（sybil/机器名单/run-daily；建议随 M6/运维决策或单独低优切片）。
14. **M4-T15** `backfill-token-creates.cjs` → `richer-collector` + `richer-cli`；**M6-T14** 6 件页面 smoke → `richer-web` 静态回归（不在 M3 批次）。

**每片验收门槛（通用）**：
- Rust 纯函数单测 + JS↔Rust fixture 对拍（`scripts/rust-parity/compare.cjs`，非浮点逐位、浮点 ≤1e-9、缺失≠null）。
- CLI 协议测试：`--help`/缺参/未知参/各退出码；stdout 关键行逐字比对；文件产物字节/归一化比对；DB 交互以 fake PostgREST（参照 `_test_build_token_profiles.cjs` 的迷你 PostgREST 桩）验证查询形状/列名/批大小/重试/续跑；不得联网。
- **无 Jev 守卫测试**：Rust 对 §1.2 表中实时 Jev 入口断言 exit 3、stderr 含 `UNSUPPORTED_LIVE_LLM`、零网络/零写；确定性入口无任何 Jev 依赖。
- **外置策略内容测试（OQ-4）**：加载版本化 JSON→validate_pack→与 DB 最新版 canonical 比较（SKIP/version+1/expectedVersion 409）；条件构建器复算与快照逐字对拍。
- 现役 182 runbook 兼容：strategy-loop 脚本调用参数与 stdout 标记（`NEW_ID=`、`SET_WINDOW_OK`、`TOKENS_RESULT=`、`━━ uuid ━━`、daily 协议行）保持不变。
- 改动涉及 `active:false` pointType/臂时按红线做逐项临时开启对拍（本工具链主要消费启用表，不定义新臂；涉及 `point-type-router` 读取以 `richer-strategy` 注册表为准）。

---

## 5. 风险 / 缺口 / OPEN-QUESTION（B8 裁定闭合后）

| ID | 状态 | 内容 | 定型/默认 |
|---|---|---|---|
| OQ-1 | **CLOSED（Lead 2026-12-24）** | Jev/LLM 实时调用 | Rust 仅 v2 确定性路径 + `--dry` + `answersRaw` 重放；需实时 Jev 的入口（cheat run 非 dry、`--add` 含 `--add --dry`、`--experiment` 非 dry、buy-point run 非 dry）**`UNSUPPORTED_LIVE_LLM` exit 3**；不调用 JS sidecar、不伪造答案（§1.2） |
| OQ-2 | **CLOSED（Lead 2026-12-24）** | GMGN 离线 API 客户端归属（引擎 `gmgnWalletStats` 服务不迁） | 定型 `richer-cli::gmgn_client`，只迁最小 `GET /v1/user/wallet_stats`（Normal Auth）；不保留 JS 回填并行默认（另裁才改） |
| OQ-3 | **CLOSED（Lead 2026-12-24）** | 共享校验/服务归属 | `validatePack`/`validateLegs`/`module-registry`/`point_type`/`sell_point_type`/`get_available_factor_ids` **留 `richer-strategy`（M1-T2 已落盘）**；**Case 同步核心抽 `richer-analysis::case_collection`**；`StrategyLibraryRepo` 共享仓库放 `richer-analysis::strategy_library`；CLI/web 共用，禁止 CLI→web；无环 |
| OQ-4 | **CLOSED（Lead 2026-12-24）** | 策略内容（PACK_DEFINITION 等）外置 | 版本化 JSON/数据文件（仓库留快照供测试）；deploy 以库中包最新版（version/expectedVersion）为准；不硬编码重编（§2.10.1） |
| OQ-5 | OPEN（登记；B2/B12 例外已签） | JS 历史 quirk 清单（默认严格复刻，逐项入 `divergence.json`，修订须 Lead/用户裁定+双端同步）：`migrate-sell-debounce-legs` 仅 conflict/invalid 时 `changed=false` 误报合规；`tmp-round-pnl --tokens`/`--by-type` no-op 与 signals keyset 缺 id；`tmp-noconv-tokens` `firstType=rounds[0].type`；`gmgn-token-forensics --anchor` 无 `--window` 不过滤、查询 error 被吞；`build-gmgn-wallet-profiles num(null)=0`、末次 flush(true) 失败 exit1 非 3；golden-dog `main()` async `return 2` 被丢弃实际 exit 0；build-set `limitExp` 仅满页检查；build-wallet 顶层参数 throw 文案、`--days` 无值→全历史、`GlobalTickCache` 两 MISS 分支 columnsTag=null、resume readline 无 gunzip error、NaN block_time 进 visitor；build-set-signals `fwdOf` NaN/无下界、truthy `"0"`；backtest-token-case `--run` 不校验实验存在；JS `--add --dry` 仍调 Jev；golden-dog `fetchSignalsByToken` 仅按 created_at 排序 | 默认逐位复刻（各节已标）；**Lead 正式签字例外（2026-12-24，commit `ce54a2c8`）**：B2 → `DIV-M3-TOOLS-001`（build-set ladder 读 v2 `definition.buyLegs`）；B12 → `DIV-M3-TOOLS-002`（golden-dog 批 ≤100+分页、scan-unknown id 分页）；另 OQ-4 外置 pack、§1.2 Jev 守卫已按 §5 裁定闭合；其余修复须登记后再动 |
| OQ-6 | OPEN（接受默认） | `backtest-token-case --run` 写死 `node src/run-engine.js` 且 detached；M2 切 `ENGINE=rust` 后入口变化 | 默认改调 M2 单任务入口/`richer-cli backtest`；保留 `--timeout-min`/状态轮询/终态拒绝重跑语义；JS `--run` 不校验实验存在 quirk 登记 OQ-5 |
| OQ-7 | OPEN（接受默认） | daily `run-daily.js` 的 cron/git commit/push/model_iteration_metrics 属运维+web 页面 | 默认不迁编排；只锁 `lib/parse.js` 协议与子工具输出；后续可让 JS 编排调用 Rust CLI |
| OQ-8 | OPEN（接受默认） | 性能/DDL：`build-wallet-profiles` 全表两遍+20M 护栏；`gmgn_wallet_profiles` / `case_ticks/case_events` / `case_collections` DDL 先于写库 | 迁前核对 DDL（红线 4）；大窗只在 182 跑并留日志；`experiment_tokens` 读回 10 chunk |
| OQ-9 | OPEN（接受默认） | `scripts/cheat-detection/fixtures.json`（366 案/CD425）与 `scripts/buy-point/sets/*.json` 为内容资产 | 读旧写新保持 schema 逐键一致；fixture 对拍（浮点 1e-9） |
| OQ-10 | **CLOSED（B7/B8 修正）** | test-matrix/ledger 初分类纠偏 | 按 §7 清单修正：`strategy_pack`/`validate_legs`/`unknown_factor_reject`/`clone_experiment`/`sell_debounce` 核心 → `richer-strategy`；`case_collections_service`/analysis 工具纯模块 → `richer-analysis`；`daily_parse_summary`/`exp_cleanup_tool` → `richer-cli`；`round_pnl`/`backtest_token_filter` → `richer-backtest` |

**其它缺口/风险（B10–B12 后更新）**：
- 无专属 CLI 测试的工具：`build-wallet-profiles`（仅 builder/parse）、`build-gmgn-wallet-profiles`、`gmgn-token-forensics`、`scan-unknown-factor-conditions`、`backtest-token-case`、`tmp-mm-set-window`、`tmp-noconv-exptypes`、`tmp-noconv-tokens`、`sync-case-collection`（service 有测、CLI 无）、`deploy-*`/`migrate`（仅纯函数）+ `GlobalTickCache`。迁移时须补纯函数/fake DB fixture（清单 §6.1）。
- **B11 语义缺口**：`case_events` 事件步非纯幂等（普通 insert + 无 `UNIQUE(collection_id,source_event_id)`），崩溃窗口会重复行；`syncStatus` 超 10000 成员静默截断（`list()` 则 fail-loud）；租约让位 CLI 静默 OK/exit0；Rust 默认复刻并 fixture，如修复需 DDL 先行+双端同步。
- **B12 缺口**：JS golden-dog 200 地址 `.in` 近乎 URL 上限且 token_create/graduation 查询无分页（>1000 截断）；scan-unknown 全表无分页（>1000 截断）；Rust 按各节默认改 ≤100+分页并登记 divergence。`golden-dog fetchSignalsByToken` 仅 order created_at 无 id 次级键；`gmgn-token-forensics` 查询 error 被吞；`cheat run --experiment` `fetchFirstBuys` limit 1000 无分页；`build-set` `--exps` `.in('id')` 无分块（大列表 URL 风险）。
- `tmp-round-pnl` signals keyset 缺 id 的 >1000 行行为需 JS 实测 fixture（M2 ST-OQ-9 要求 Rust 补选 id）；`tmp-noconv-tokens` offset 分页无此问题（并发写可能有偏移）。
- **B10 已修正契约**：旧四步 delete exit4 / readback exit3；build-wallet 参数顶层 throw 与运行期 toast 分流、退避 5 次 1/2/4/8/16s、GlobalTickCache columnsTag quirk；gmgn 末次 flush exit1；build-set limitExp 仅满页检查——均须 fixture 锁定。
- 协议行/退出码长期回归：`parse.js` 行号可能陈旧，实现/测试以 `_test_daily_parse_summary.cjs` fixtures 与真实输出逐字对拍为准。

---

## 6. 验收清单与测试锚

### 6.1 纯函数/对拍 fixture 建议（测试零 DB 零网络）

| fixture id | 覆盖对象 | 必含边界/反例 |
|---|---|---|
| `tools.token_classifier` | `classifyToken` / `findFlashCrashPeriod` / `findBlockDump` / `computeTickMetrics` / `computeFirstIdleVisibleAt` / `mapDbTickRow` | 阈值恰线；**9000/6000 硬编码 vs config 覆盖线、`pumpDumpPeakSeconds` config、`classInfo` 13 键**；闪崩窗 `tj-W` 闭区间/同毫秒多点/继承价；`priceBnb=0` 与 `bnbAmount=0.002` 恰线；blockDump 连续块/不看回弹/同秒块排序；high_mcap_wash ratio/暴力 block 降级；low_activity<10；无可用价→null 涨幅；`flip 1e-9`；vis null/双触发取早；bsc-v3 诊断 reason 文案 |
| `tools.cheat_fixtures_validate` | `loadAndValidateFixtures` | 重复 CD/重复 addr#anchor/非法 verdict/pattern/cheatProb/缺 expectSince/缺 expect |
| `tools.cheat_anchor_count` | `anchorCountAt` | 恰边界含；倒退行；非法日期→0 |
| `tools.cheat_obs_anchors` | `OBS_ANCHOR_KEYS` 映射 `obsAnchors` | `burstMaxGapSec←maxGapSec`；缺失→null；全键数 |
| `tools.cheat_run_dry` | `runCase --dry` 快照/state/grade/shadow | ZERODAY 66 tick；capped；锚不足 fail-loud；**成功 dry 不写 cd-run 存档；仅某案抛错写 error 行 dry 存档** |
| `tools.cheat_replay_update` | `replay/update-expect` 观测组装与存档匹配 | 缺 answersRaw 跳过；旧档 ext 缺→null；未知桶 throw；sbw 旧档断代 null；`--update-expect` cd-run 命中 / **baseline-only（无 caseId）不可命中 exit1**；replay 奇偶参数 TypeError→exit1 / `--archive` 路径解析 |
| `tools.cheat_live_llm_guard` | Rust 无 Jev 行为矩阵 | run 非 dry、`--add`（含 `--add --dry`）、`--experiment` 非 dry → **exit3 `UNSUPPORTED_LIVE_LLM`、零网络/零 DB 写/零文件写**；`--add` 空值 → exit2 |
| `tools.buy_point_lib` | `dedupeBuySignals`/`sliceAsOf`/`computeForwardReturns`/`buildEpisodes`/`episodePnlBnb`/`buildTradePoints`/`filterByCheatGrades`/`quoteTokenOf` | 恰 window 秒不保留；窗半开；可靠价<2→null；卖先于买→null；qty 1e-9 闭合；priceBnb 仅 BNB；outlier 跳过；乱序收敛 |
| `tools.mine_ladder` | `mineLadderPoints` | L 段 5 买 1 卖；首触发；tC 零；解析失败 throw；空输入；digest 9 键；`token_address` 缺失 throw |
| `tools.build_set_db_queries` | fake PostgREST 查询形状 | **experiments select `experiment_name`（B1）**；**strategy_library 无 `legs` 列（B2）→ 读 `definition.buyLegs` 映射/缺条目 fail-fast**；`limitExp` 部分页 quirk；cheat_detection 25/批；ticks 6 万行帽；trades limit 2001 |
| `tools.build_set_signals` | CLI 查询/exit | 查询 error throw→exit1；信号>LIMIT exit1；`fwdOf` NaN/无下界、truthy `"0"` 边界 |
| `tools.golden_dog_lib` | `selectGoldenDogs`/`isFastGraduation`/`computeLegsAgeUnion`/`classifyMissBySignals`/`classifyZeroSignalSubBucket`/`normalizeSignal`/`legsForReplay`/`pickEarliestShouldBuy`/`toCsv`/`fmtGateRow` | 阈值恰线；分类缺→排除；span<4 含 0/3、4 算金狗、负/缺 fail-open；A/B/C/D；D1/D2/D3_OR_D4；旧链 pass=null；BOM/转义 |
| `tools.golden_dog_run` | `run.mjs` 协议/退出码/批量 | **partialFail>0 进程实际 exit 0**（divergence 断言）；usage/FATAL exit1；**≤100 批+分页语义对拍（JS 200 仅记录）**；create/graduation 单批 >1000 fake PostgREST；`fetchSignalsByToken` 同时间戳跨页 |
| `tools.scan_unknown_factors` | CLI 扫描（fake DB） | FA/PB/GM 分集；语法错；互斥 finding；strategyId 缺包；旧形状；干净/命中退出码 0/1；**>1000 行分页扫全（JS 截断文档化）** |
| `tools.build_token_profiles` | classifier+CLI 流式/续跑 | 复用 `_test_build_token_profiles` A–F 场景；协议行；指纹不符拒跑；半途块不记块号；**直接 process.exit(1) 参数/缺实验 vs main.catch FATAL 文案分流** |
| `tools.global_tick_cache` | `GlobalTickCache.forEachTick` | MISS/FRESH/STALE；columnsTag 漂移；size 失配；表回缩；损坏删 cache；visit throw 清 tmp；背压；**dbMax=null/回缩 MISS 分支 meta columnsTag=null quirk** |
| `tools.build_wallet_profiles` | 阶段输出/行 schema/错误 | 阶段协议行；dry-run 无写；--resume；MAX_TOTAL_TICKS；bucketOf 哈希；maxBt data_through；**顶层参数 throw 文案/`--days` 无值→全历史/NaN block_time 进 visitor/resume 损坏流**；`queryWithRetry` 6 请求 5 sleep `1/2/4/8/16s` |
| `tools.daily_parse` | `parseTokenProfileRun`/`parseWalletProfilesRun`/`parseSybil*` | 复用 `_test_daily_parse_summary` fixtures；错缩进/进度行不误匹配；**T13 边界**：`\s` 跨换行/CR/U+2028/2029/BOM/全角空格、`.*?` 同行、`\S+` 路径含 `（` 回溯、**QA B1**：逗号与 `）` 之间零字符不匹配；仅空白（含换行/BOM/U+2028/2029/CR/NBSP）可回溯让 `[^）]+` 吃一空白，JS trim 后得 `classifier_version:""`；前后空白混合文本 trim；逗号 NaN 不回落 dump、`parseFloat` 多小数点/前置点、大数 `parseInt` 精度、`=== foo === 完成 ===` 行中匹配、CRLF 全协议行 |
| `tools.roster_pure`（`roster_pure.json`，40 ops；M3-T13 扩 N7/N8） | `buildClustersFromPairs`/`semanticRosterKey`/`withStableGeneratedAt`/`diffRosters`/`checkSanityGate`/`buildRoster` | 真值表 + `checkSanityGate` limits 扩散原值/自定义键/字符串/null/bool 比较、build/scan 严格不等与字符串字段、`semanticRosterKey([])`、`buildRoster` 字符串统计字段 `+` 拼接（`coTokens` 仍数值） |
| `tools.copy_scan_pure`（`copy_scan_pure.json`，16 ops，M3-T13 交付） | `scan-copy-trade-clusters.cjs` pass1/pass2/report（vm 抽取真实函数） | `minTokens` 边界/分数/空；同块无方向、块窗恰线 5/6、等额 1.25 恰线、同步卖 8/9 恰线、首买最小块+同块保先遇 bnb、末卖最大块、inactive 过滤；锚全命中/缺失/空 + FLY 命中顺序 |
| `tools.scan_copy_trade_clusters_cli`（`scan_copy_trade_clusters_cli.json`，15 cases，M3-T13 交付） | `scan-copy-trade-clusters` CLI JS oracle | fresh dry/commit、救援参数、矩阵 co=50、探测失败回退、锚门 dry/commit、尘过滤空数据、DB 错误、坏 days、from-cache 读回/老 meta/锚门/三锚 commit/ENOENT；stdout/stderr/exit/文件字节（gz 存解压 payload） |
| `tools.build_sybil_clusters_cli`（`build_sybil_clusters_cli.json`，10 cases，M3-T13 交付） | `build-sybil-clusters` CLI JS oracle | dry/commit/语义不变保留 generatedAt/or/非法 mode/缺缓存/空 pairs/老缓存/缺 days/参数缺值；文件整字节 |
| `tools.build_machine_wallets_roster_cli`（`build_machine_wallets_roster_cli.json`，7 cases，M3-T13 交付） | `build-machine-wallets-roster` CLI JS oracle | dry/write/显式 version+date/prev.version 字符串 `"2"+1=21`/`--date` 无值 `true`/`--write false`/1001 行两页 keyset；stdout/落盘字节 |
| `tools.gmgn_wallet_profiles`（`gmgn_wallet_profiles.json`，M3-T7 已交付） | build-gmgn-wallet-profiles CLI oracle + apiRow/rank/429/退出码 | 空数据行；**num(null)=0 vs num(undefined)=null**；tags String 映射/非数组→[]；fund_from_address lower；fresh 严格 `>`；prev fetch_count `||0 +1`（含字符串 quirk）；50 行批量 upsert 与查询形状（probe/ticks/existing）；`--since-id`/`--max-ban`/未知参数 quirk；429 重试（同 URL）与 MAX_BAN exit2（含 stop flush 失败吞）；循环 flush 失败 exit3；**末尾 flush(true) 失败→外层 catch exit1**；fail ratio 0.2 边界；探针/表不存在/参数校验文案 |
| `tools.gmgn_token_forensics`（`gmgn_token_forensics.json`，M3-T7 已交付） | gmgn-token-forensics CLI oracle（复用 `richer_analysis::participant_profile`） | 复用 `_test_participant_profile` A/B（`participant_profile.json`）；`px.length>1` 条件与 truthy `"0"`；anchor 无 window 不过滤；负 window；无效 anchor RangeError；空锚窗 TypeError；查询 error 吞（events/profiles/ticks 含 page2 部分保留）；`--fetch-miss` top20 排序/行口径（tags 不 map、fund 不 lower、fetch_count=1）/失败继续/400ms；`--fetch-miss true` string quirk；token 大写 lower；`wss_events` limit10 无 order；无 ticks/无钱包/无事件 exit1/0；top15 vs 锚窗 topN 分离 |
| `tools.deploy_pack_external` | OQ-4 外置策略包 | 版本化 JSON 快照加载→validate_pack→DB 最新版 SKIP/version+1/expectedVersion 409；条件构建器复算对锁（22/40 腿内容锁）；快照缺失/损坏 fail-fast |
| `tools.deploy_factor_pack` | `deriveFactorPack` | 复用 `_test_factor_responders` E2 |
| `tools.migrate_sell_debounce` | `migrateSellLeg`/`migratePackSellLegs` | 复用 K1–K15；主包 40 腿；仅 conflict/invalid changed=false quirk 记录 |
| `tools.clone_experiment` | **10 个纯函数 + 2 常量** | 复用 `_test_clone_experiment` A–N；深合并保键；等值零噪音；pointTypes/point-type-quota/sellPolicy 脏值 throw；不新造 `strategy→analysis` 环 |
| `tools.exp_cleanup_pure` | `selectCandidates`/`parseArgs`/`isTransientError`/`chunkArray`/pool/limiter/md5/正则安全子集 | 复用 `_test_exp_cleanup_tool`；before 严格小于；keep/不在库；batch 1..400；**before 查询列 `experiment_name`（B1）**；**正则（B1）：`^t31\b`/`\bt1`/`\B`/`\x74`/`\u0074`/`.` 排除 U+2028/U+2029/`a{2,1}`/`[z-a]`/`a)`/字符类 `/i` Canonicalize（`^[σ]$`、`^[ς]$`、`^[σ-ω]$`、`^[ß]$`、`^[ǅ]$`、`^σ$` 候选集）/Node 16.0 钉死 7 对码点（U+0277↔A7DD、027C↔A7E2、A7CE↔A7CF、A7D2↔A7D3、A7D4↔A7D5、AB4B↔AB6C、AB4C↔AB6D）literal/class/range/否定类对拍，`(?=)`/`(?<=)`/`(?<n>)`/`\1`/`\k`/`\p`/legacy octal 明确拒绝且不选候选** |
| `tools.exp_cleanup_proc_probe`（单测） | `ProcProbe`/`RealProcProbe`/`validate_ps_output`/`filter_engine_process_lines` | **B3：fake probe Err 与注入真实命令失败在 unified/legacy 均 exit 1、明确错误文案、不读 leftRows/不删除/不回读；退出码非 0 / signal / stderr 非空 / 非 UTF-8 均 Err** |
| `tools.exp_cleanup_cli` | 主工具+旧四步协议/退出码 | 归档 md5/派生 tar 5 文件（不含 .err）/安全断言；**旧 delete exit4、readback exit3、die exit9、list/readback 缺参 exit2**；readback 10 chunk |
| `tools.noconv_tokens_match` | `tmp-noconv-tokens` 匹配规则 + `attributeRounds` | 3s 内/外、100ms 早于成交、MATCH_MS、无匹配 throw、对账 EPS；offset 分页 >1000 行行为 |
| `tools.round_pnl` | `attributeRounds`（M2） | 复用 `_test_round_pnl` A–F；dust 分歧记录；signals keyset 缺 id 实测行为 |
| `tools.case_collection_sync` | Case 同步/水位/串行/failed/上限/租约 | 复用 `_test_case_collections_service` C–J；fake PostgREST；**事件步对账失配 throw、insert 后水位前崩溃重复插入、ticks upsert 幂等、LIST_TOKENS_LIMIT=10000 list throw/syncStatus 截断、租约让位 CLI OK exit0** |
| `tools.backtest_token_case_create` | cfg 组装（纯函数抽取）与 report | 防呆三条件；tokenAddresses；buySignalMaxPerToken≥腿数；schema 对拍；`--run` 实验不存在 spawn quirk；report pnl 只看 success 列差异 |

- **M3-T9 `tools.case_collection_sync` 交付锚（2026-12-25）**：核心 `richer-analysis::case_collection` + CLI `richer-cli case-sync`。fixture `case_collection_sync_cli.json`（18 个 JS oracle cases，含 `--list` 空/多集合/1200 行跨 max-rows keyset、名称/uuid 解析、`--token` 归一/缺失、部分失败 exit2、租约让位 OK（含 syncStatus sweep 语义）、成员查询异常静默 OK、B11 事件重复插入、list 异常 exit1、未知参数忽略、多票串行）；另有 `case_collection_units.rs` 11 项 + W4 fixtures 150 cases 跨实现对拍。AI 复跑的完整命令：`cargo test -p richer-analysis -p richer-cli --offline`；recorder `--check`：`node scripts/rust-parity/record-m3-tools-case-sync-fixtures.cjs --check` + `node scripts/rust-parity/record-m3-tools-fixtures.cjs --check`。
- **M3-T13 daily/名单交付锚（2026-12-25）**：核心 `richer-analysis::{copy_scan,roster}` + `richer-cli::{scan_copy,daily_tools,daily_parse}`。fixtures `copy_scan_pure.json`（16 ops）、`scan_copy_trade_clusters_cli.json`（15 cases）、`build_sybil_clusters_cli.json`（10 cases）、`build_machine_wallets_roster_cli.json`（7 cases），`roster_pure.json`（40 ops）、`daily_parse.json`（35 ops）扩边界（含 QA B1 空白 classifier_version 回溯）；recorder `record-m3-tools-daily-fixtures.cjs` + `m3-tools-daily-sandbox.cjs`（全部登记 index/EXTRA_FIXTURES；`specSha256` 全站同步）。测试锚：`tools_cli14_daily.rs`、`tools_cli11_roster.rs`、`copy_scan_units.rs`、`tools_cli4.rs`。AI 复跑：`cargo test -p richer-analysis -p richer-cli --offline`；recorders `--check` 全 0；OQ-7 默认不变（run-daily 不迁）。

### 6.2 退出码速查（须逐工具测试；JS 现状与 Rust 约定分列）

| 工具 | 0 | 1 | 2 | 其它 / Rust 特殊 |
|---|---|---|---|---|
| `cheat-detection/run.mjs` | 全过/dry/list/update 成功；**dry 成功不写存档**；`--add` 成功（JS 真调 Jev） | 失败/异常/归档无判读/实验基线 hadError | 参数/fixtures 校验/case 缺失/--add 校验 | **Rust：非 dry run / `--add`（含 dry）/ `--experiment` 非 dry → exit 3 `UNSUPPORTED_LIVE_LLM`；`--add` 空值 exit2** |
| `cheat-detection/replay.mjs` | 成功 | 顶层异常（未捕获：存档 JSON 坏/奇数非 `--` 参数 TypeError） | 参数形状/fixtures/存档缺失/`--show` 无行 | — |
| `buy-point/build-set.mjs` | 成功 | 超 limitExp（**仅满页时**）/地址非法/trades>2000/ladder 断裂/校验失败/顶层 catch | 用法/参数非法/缺实验/实验不存在 | B2 若走 fail-fast 报错 exit1 |
| `buy-point/run.mjs` | 成功/dry（dry 也写 bp-run 存档） | JS 非 dry 有 failed 或 results 空/顶层 catch | 用法/缺 set/set 不存在/only 不存在 | **Rust：非 dry → exit 3 `UNSUPPORTED_LIVE_LLM`** |
| `buy-point/build-set-signals.cjs` | 成功 | 缺 --set/信号>LIMIT/**查询 error throw→catch print exit1** | — | — |
| `golden-dog-miss/run.mjs` | 成功/dry/**partialFail>0 实际 exit 0** | usage/互斥/FATAL(catch) | — | **2 仅为 main 返回意图值、JS 未生效（divergence/OQ-5）**；Rust 默认复刻 exit0，若修复则双侧改 2 |
| `scan-unknown-factor-conditions.cjs` | 干净 | 有 finding/查询 FATAL | — | Rust 分页；JS >1000 截断风险记录 |
| `build-token-profiles.cjs` | 成功（含空全集） | 参数/缺实验（直接 `process.exit(1)` 无 FATAL）/运行期 throw（`FATAL`）/查询/写库/指纹拒跑 | — | — |
| `build-wallet-profiles.cjs` | 成功/dry/resume | **顶层参数 throw（原始 stack 无“失败:”前缀）或运行期 catch（`build-wallet-profiles 失败:`+stack）** | — | — |
| `build-gmgn-wallet-profiles.cjs` | 成功/dry/**空钱包** | 参数/预检/外层异常/**末尾 flush(true) 失败→catch**/失败率>20% | **连续 MAX_BAN 限流停机** | **3=循环内 flush(false) upsert 失败停机** |
| `gmgn-token-forensics.cjs` | 成功 | 无 ticks/顶层 throw | — | — |
| `tmp-round-pnl.cjs` | 成功 | 异常（catch exit1，finally 不执行） | 无 expId 用法 | — |
| `tmp-noconv-tokens.cjs` | 成功 | `TOKENS_FATAL` | — | — |
| `sync-case-collection.cjs` | 成功/无待同步/列表/**租约让位打印 OK** | 参数/集合/成员不存在/异常 | **部分票失败** | — |
| `deploy-trading-strategy.cjs` | 成功/dry/SKIP | validatePack 不过/FATAL | — | Rust 外置快照加载失败 fail-fast exit1 |
| `deploy-factor-generation-pack.cjs` | 成功/dry/SKIP/等价不入库 | 校验失败/FATAL | — | — |
| `migrate-sell-debounce-legs.cjs` | 成功/dry/无计划 | FATAL | — | — |
| `clone-experiment.cjs` | 成功/dry | --no-gates/参数/fail-fast/FATAL | — | — |
| `tmp-mm-set-window.cjs` | 成功 | FATAL | — | **9=断言/写前/回读失败** |
| `tmp-noconv-exptypes.cjs` | 生效表相符 | EXC | 用法/重复 | **8=不符；4=实验缺失** |
| `backtest-token-case.cjs` | 成功/dry/run 终态/超时 | usage/防呆/FATAL | — | `--run` 实验不存在不触发终态防呆（quirk） |
| `exp-cleanup.cjs` | dry/成功/help | 参数/断言/FATAL/安全核对 | — | **3=readback bad；4=remain/failed 非 0** |
| 旧 `exp-cleanup-list.cjs` | 成功 | FATAL | 缺 `--match` | — |
| 旧 `exp-cleanup-archive.cjs` | 成功 | FATAL | 缺参 | — |
| 旧 `exp-cleanup-delete.cjs` | 成功 | FATAL | — | **4=remain/total/failed 校验不过；9=`die` 断言失败** |
| 旧 `exp-cleanup-readback.cjs` | 成功（bad=false） | FATAL | 缺清单/keep 与删除集相交 | **3=bad（残留/子表/悬空）** |
| `build-sybil-clusters.cjs` | 成功/dry/未写 | 缓存缺/空/非法 mode/写盘父目录缺失 | — | — |
| `build-machine-wallets-roster.cjs` | 成功/dry | FATAL/非法地址/写盘父目录缺失 | — | — |
| `scan-copy-trade-clusters.cjs` | 成功/dry/help（Rust 新增） | 缓存缺/坏/空/非法 days `RangeError`/DB 错误/空数据中止/`--commit` 锚未命中拒写/空页 TypeError | — | Rust fresh DB 网关占位 fail-loud（stdout 先打 `[形状]` 回退行）；`--from-cache` 端到端 |

---

## 7. 台账 / test-matrix 同步清单（B7/B8 修正后）

- `ledger.json` → `tools.cli` 的 `js` 列表扩为：`scripts/cheat-detection/{run,lib,replay}.mjs`、`scripts/buy-point/*`（排除 tmp-*）、`scripts/golden-dog-miss/*`、`scripts/scan-unknown-factor-conditions.cjs`、`scripts/build-token-profiles.cjs`、`scripts/build-wallet-profiles.cjs`、`scripts/build-gmgn-wallet-profiles.cjs`、`scripts/gmgn-token-forensics.cjs`、`scripts/sync-case-collection.cjs`、`scripts/deploy-trading-strategy.cjs`、`scripts/deploy-factor-generation-pack.cjs`、`scripts/migrate-sell-debounce-legs.cjs`、`scripts/clone-experiment.cjs`、`scripts/backtest-token-case.cjs`、`scripts/exp-cleanup*.cjs`、`scripts/tmp-{round-pnl,noconv-tokens,mm-set-window,noconv-exptypes}.cjs`、`scripts/shared/{token-classifier,classifier-constants}.js`、daily 关联（`scan-copy-trade-clusters.cjs`/`build-sybil-clusters.cjs`/`build-machine-wallets-roster.cjs`/`daily-model-update/lib/parse.js`）；**另立条目**：`scripts/tmp-signals-*-smoke.cjs`/`tmp-famous-group-tooltip-realdom.cjs` 等 6 smoke → M6 `richer-web`（T14）；`scripts/backfill-token-creates.cjs` → M4 `richer-collector` + `richer-cli`（T15）。
- `test-matrix.json`（对齐 B7/B8；初分类 `suggestedCrate` 非权威）：
  - `strategy_pack`、`strategy_library_validate_legs`、`unknown_factor_reject` → **`richer-strategy`**（M1-T2 已落盘；**不迁 `richer-analysis`**）
  - `clone_experiment` → **`richer-strategy`**（纯配置变换；test-matrix 原建议即此，**无环需改道**；CLI 壳在 `richer-cli`）
  - `sell_debounce_leg_config` → `richer-strategy`（normalize/主包/迁移纯函数）+ `richer-web`（页面镜像）+ `richer-cli`（迁移脚本 CLI）
  - `case_collections_service` → **`richer-analysis`**（共享 `case_collection` 核心）+ `richer-web`（HTTP 胶水）
  - `cheat_detection_lib` / `cheat_shadow_judge` / `buy_point_lib` / `golden_dog_miss` / `build_token_profiles` / `wallet_profile_builder` / `participant_profile` → `richer-analysis`（+ 对应 CLI fixture）；`daily_parse_summary` / `exp_cleanup_tool` → `richer-cli`；`round_pnl` / `backtest_token_filter` → `richer-backtest`（M2）
  - 建议新增：`tools.analysis-tools` 系列 fixture 归属 `richer-cli`/`richer-analysis`；`strategy_library` repo/Case core 的 fake PostgREST 测试归 `richer-analysis`。
- `divergence.json` 登记（**Lead 已正式签字 2026-12-24，commit `ce54a2c8`，由 Lead 写入文件**）：
  - **`DIV-M3-TOOLS-001`**：`build-set.mjs loadLadderLegs` JS 查已删除的 `legs` 列（v2 必然报错 exit1）→ Rust 改查 `id,name,version,definition` 并映射 `definition.buyLegs`（缺/非法 fail-fast）；批准人 Lead / 2026-12-24 / 理由：v2 DDL `create-strategy-library.sql:53-57` DROP `legs`。
  - **`DIV-M3-TOOLS-002`**：golden-dog 地址 `.in` 批 200→≤100 + `token_profiles`/`wss_events` 分页、scan-unknown `experiments`/`strategy_library` 全表→id 分页；批准人 Lead / 2026-12-24 / 理由：URL 8KB 红线与 PostgREST max-rows=1000 静默截断（JS 200/无分页为已知缺口）。
  - **`DIV-M3-TOOLS-003`（B1，待 Lead 写入；Lead 消息建议 `002` 与既有 query-pagination `002` 冲突，建议编号 003）**：exp-cleanup `--match`/legacy list/readback 采用「JS 正则安全子集 + 不支持构造 fail-fast」：JS 有效但 Rust 子集外的构造（lookahead/lookbehind、命名组、反向引用、Unicode 属性、legacy octal、非法 `\c`）在编译期明确报错 exit 1，绝不静默误选候选；支持的常用构造与 JS `new RegExp(pat,'i')` 对拍逐位一致（fixture 130 ops + 单测）。批准人 Lead / 2026-12-25 / 理由：自研零依赖引擎无法证明与 V8 全语法等价，破坏性清理工具必须拒绝而非错选实验。
  - **`DIV-M3-TOOLS-004`（B3，待 Lead 写入；Lead 消息建议 `003`，随 B1 顺延或由 Lead 分配）**：进程探针 fail-closed：`RealProcProbe` 去掉 `|| true` 并检查退出码/stderr/UTF-8，失败即 `FATAL 进程探针失败...` exit 1 中止（unified/legacy 同）；JS 基线 fail-open 冻结不改。批准人 Lead / 2026-12-25 / 理由：安全红线——探针失败必须中止删除流程。
  - OQ-5 列出的各 JS quirk 默认严格复刻（若 Rust 按批准修复则逐项登记）；OQ-1 为功能剔除非行为翻转；OQ-4 外置内容为部署形态变更（版本/expectedVersion 相同）。
- `pointtype-arm-matrix.json`：本工具链不新增 pointType/sellPointType/门臂/FA 因子键；`deploy-trading-strategy` 内容快照锁、`clone-experiment` 激活表转换、`tmp-noconv-exptypes` 必须覆盖全部 29 pointType/7 sellPointType；若工具侧读到 `active:false` 类型/臂，按矩阵逐项参数化测试。

---

## 8. QA 预审 B1–B12 闭合索引

| QA 项 | 修订位置 | 闭合内容 |
|---|---|---|
| B1 | §2.2.3、§2.12.1、§6.1 `tools.build_set_db_queries`/`exp_cleanup_pure` | `build-set` 显式/缺省查询与 `exp-cleanup --before` 均改 `select('id,experiment_name,...')`；fixture 锁列名 |
| B2 | §2.2.3 ladder 源、§6.1 | 记录 JS `.select(...legs)` 在 v2 DDL（SQL:53-57 DROP legs）必报错 exit1；**Lead 2026-12-24 签字（commit `ce54a2c8`）**：Rust 读 `id,name,version,definition`→`definition.buyLegs` + 缺/非法 fail-fast；登记 `DIV-M3-TOOLS-001`（Lead 写入 divergence.json） |
| B3 | §2.1.4、§2.1.5、§1.2、§6.1 | run `--dry` 成功不写 cd-run（仅 error 行写 dry 存档）；`--add --dry` JS 仍调 Jev、Rust exit3；`--update-expect` 仅 caseId 命中、addr 回退不可达（baseline-only 不可命中）；replay 跳过 dry |
| B4 | §2.3.2、§5 OQ-5、§6.1/§6.2 | golden-dog async main 返回值被丢弃，JS 实际 exit0（partialFail 仅计数/打印）；默认严格复刻并登记，修复需双侧+新 fixture |
| B5 | §2.2.5、§6.2 | build-set-signals 查询 error throw → catch print exit1；fwdOf/truthy 边界注明 |
| B6 | §2.5.1、§6.1 | 阈值来源逐项（9000/6000 硬编码、`pumpDumpPeakSeconds` 等 config）；`classInfo` 13 键；闪崩窗闭区间 `[tj-W,tj]` 与同毫秒多点；`_priceUsable` 严格边界 |
| B7 | §2.4、§2.10.1/2/3/4/6、§3.1、§3.2、§7 | 校验/注册表/点类型/键集/归一化 **复用 `richer-strategy` M1-T2 已落盘**；撤销 clone 环判断（纯函数归 richer-strategy）；§3.2 改为真实模块路径（`richer_core::fa_shared_constants`/`fa_pure_monitors`、`richer_fa::swings`/`lifecycle::get_factor_keys`、`richer_strategy::strategy::*`） |
| B8 | §1.2、§2.9、§2.10.1、§3、§4、§5、§7 | OQ-1 Jev 守卫 exit3 行为矩阵；OQ-4 外置版本化 JSON 快照 + DB 最新版部署；OQ-3 共享归属钉死（validate 留 strategy、Case 同步核心/StrategyLibrary repo → richer-analysis）；**OQ-2 CLOSED：`richer-cli::gmgn_client`**；OQ-6..10 默认/修正清单；Lead 签字 B2/B12 登记 `DIV-M3-TOOLS-001/002` |
| B9 | §0.2 T14/T15、§0.3 | 拆清 1078 文件 vs 1073 JS 家族脚本 + 1 py + 4 非脚本；补 6 个现役 smoke（M6）与 `backfill-token-creates.cjs`（M4）例外及归属 |
| B10 | §2.2.3、§2.5.2、§2.6.1/2、§2.7.1、§2.12.2、§6.1/§6.2 | 旧四步 delete exit4/readback exit3/batch300；build-set limitExp 仅满页；build-wallet 顶层 throw 文案/退避 5 次 1/2/4/8/16s/columnsTag quirk；gmgn 末次 flush exit1；build-token 错误路径文案分流；num(null)=0 vs undefined=null |
| B11 | §2.9、§5、§6.1 | 事件步普通 insert 无 UNIQUE→崩溃窗口重复、事件步对账失配文案、LIST_TOKENS_LIMIT=10000 list throw/syncStatus 截断、租约让位静默 OK/exit0 |
| B12 | §1.1、§2.3.2、§2.4、§2.8、§5、§6 | golden-dog 三处 `.in` 200 vs ≤100 矛盾解决（**Lead 2026-12-24 签字 commit `ce54a2c8`**：Rust ≤100+分页，登记 `DIV-M3-TOOLS-002`）；scan-unknown 全表无分页→Rust 分页（同 DIV-M3-TOOLS-002）；tmp-noconv offset 分页归因更正；tmp-round-pnl keyset 缺 id 单列 |


---

## 附录 A：条件字段校验键集（基线 `093732b3` 本机零 DB 探针）

- **实现归属（B7 修正）**：三套键集已由 **`richer_strategy::strategy::constants`**（M1-T2）提供并导出：`FA_BASELINE_FACTOR_IDS` / `HARDCODED_AVAILABLE_FACTOR_IDS` / `get_available_factor_ids()` / `get_available_factor_ids_from(&FactorKeySet)` / `PRE_BUY_CONDITION_FACTOR_KEYS`（82 键）/ `GMGN_CONDITION_FACTOR_KEYS`（28 键）。`richer_fa::lifecycle::get_factor_keys(now_ms)` 返回 FA 490 键（与 `FA_BASELINE_FACTOR_IDS` 对拍）；`validate_pack`/`validate_legs`/scanner 直接用上述既有 API，**不得新建第二份静态键集**。本附录列表为基线快照 oracle。
- **FA (`FactorBuilder.getAvailableFactorIds()`, 490 键)**：硬编码 legacy 键（基础/tick 趋势/holder 趋势等，59 键）∪ `FourMemeFactorAggregator.getFactorKeys()`（490）；Rust 侧 `get_available_factor_ids()` 现返回 490；若 FA 键数/集合与 490 不一致必须 fail-loud（对照探针快照），不得静默少键。
- **PB (`PreBuyCheckService.getConditionFactorKeys()`, 82 键)**（legacy preBuy 服务不迁；键集已静态落 `richer_strategy::strategy::constants::PRE_BUY_CONDITION_FACTOR_KEYS`）：
  `earlyTraderBlacklistCount, earlyTraderWhitelistCount, earlyTraderUniqueParticipants, earlyTraderBlacklistRatio, earlyTraderCanBuy, earlyTradesChecked, earlyTradesHighValueCount, earlyTradesHighValuePerMin, earlyTradesCountPerMin, earlyTradesVolumePerMin, earlyTradesWalletsPerMin, earlyTradesTotalCount, earlyTradesVolume, earlyTradesUniqueWallets, earlyTradesDataCoverage, earlyTradesFilteredCount, earlyTradesFinalLiquidity, earlyTradesDrawdownFromHighest, earlyTradesNetBuyRatio, earlyTradesNetBuyCovered, earlyTradesUniformBuyWallets, earlyTradesUniformBuyClusterN, earlyTradesUniformBuyClusterRatio, earlyTradesUniformBuyCovered, earlyTradesPerWallet, earlyTradesMaxWalletTrades, earlyTradesSniperHoldingPct, earlyTradesSniperWallets, earlyTradesSniperHolders, earlyTradesSniperCovered, earlyTradesTop1BuySharePct, earlyTradesTop1BuyBnb, earlyTradesBuyBnb, earlyTradesTop1BuyCovered, earlyTradesRouterPct, earlyTradesRouterCovered, earlyTradesRouterLowSideSeen, earlyTradesRouterRejectCount, earlyTradesActualSpan, earlyTradesRateCalcWindow, earlyTradesNoInnerData, walletTop3VolumeRatio, walletTop1VolumeRatio, walletTop3TradeRatio, walletTop1TradeRatio, walletDiversityIndex, oneShotBuyerRatio, maxBlockBuyRatio, maxBlockNumber, maxBlockBuyAmount, walletLabelHasFresh, walletLabelProfitableRatio, walletLabelBuySellRatio, walletLabelMatchCount, walletLabelOnlyBuyRatio, creatorIsNotBadDevWallet, strongTraderNetPositionRatio, strongTraderTotalBuyRatio, strongTraderTotalSellRatio, strongTraderWalletCount, strongTraderTradeCount, strongTraderSellIntensity, drawdownFromHighest, buyRound, lastPairReturnRate, platform, narrativeRating, narrativeCorpusLagSec, earlyReturn, gmgnUserPct, narrativeLeaderHot, narrativeLeaderCount, narrativeLeaderMaxMultiple, gmgnIssuerTokenCount, gmgnBundlerWalletRatio, gmgnRiskCovered, gmgnVisitingCount, tweetAuthorType, dataCollectionRound, strictSameNameTokenCount, strictSameNameSearchCount, strictSameNameMaxFDV`
- **GM (`GmgnRiskCheckService.getConditionFactorKeys()`, 28 键=`GMGN_CONDITION_FACTOR_KEYS`)**：
  `gmgnIssuerTokenCount, gmgnBundlerWalletRatio, gmgnRiskCovered, gmgnVisitingCount, narrativeCategory, gmgnBuyWallets, gmgnBuyVolumeBnb, gmgnVisitorsPerBuyer, gmgnVisitorsPerBuyBnb, marketCap, gwpCovered, gwpSelected, gwpProfiled, gwpFailed, gwpCreatedClusterWallets, gwpCreatedClusterBnbPct, gwpMirrorClusterWallets, gwpNearMirrorClusterWallets, gwpFundSrcClusterWallets, gwpYoungCount, gwpYoungBnbPct, gwpFreshCount, gwpFreshBnbPct, gwpMinWalletAgeDays, gwpGmgnUserPct, gwpLeadMs, gwpJoinMs, gwpRefetchCount`
- 备注：`narrativeCategory`/`gmgn*` 等键在 FA 域内亦有投影/默认值（见 M1 spec）；scanner 分集必须保持，不可用 FA 集替代 PB/GM 集，反之亦然。

## 附录 B：关键测试文件索引（本 spec 涉及）

- `test/_test_cheat_detection_lib.cjs`、`_test_cheat_shadow_judge.cjs`、`_test_cheat_detection_service.cjs`、`_test_cheat_grade.cjs`、`_test_cheat_mem_pull_ticks.cjs`
- `test/_test_buy_point_lib.cjs`、`_test_buy_point_check_service.cjs`
- `test/_test_golden_dog_miss.cjs`
- `test/_test_build_token_profiles.cjs`、`_test_daily_parse_summary.cjs`
- `test/_test_wallet_profile_builder.cjs`（390 行）、`_test_wallet_scorer.cjs`、`_test_tpa_gate.cjs`、`_test_tpa_conviction.cjs`
- `test/_test_participant_profile.cjs`、`_test_gmgn_profiled_pct.cjs`、`_test_gmgn_wallet_stats_layer.cjs`、`_test_gmgn_wallet_stats_service.cjs`
- `test/_test_round_pnl.cjs`、`_test_experiment_stats_fifo.cjs`（M2）
- `test/_test_case_collections_service.cjs`
- `test/_test_clone_experiment.cjs`、`_test_strategy_pack.cjs`、`_test_strategy_library_validate_legs.cjs`、`_test_unknown_factor_reject.cjs`、`_test_sell_debounce_leg_config.cjs`、`_test_sellside_s2_legs.cjs`、`_test_t440_sell_split_legs.cjs`、`_test_factor_responders.cjs`
- `test/_test_exp_cleanup_tool.cjs`
- `test/_test_backtest_token_filter.cjs`、`_test_backtest_case_channel.cjs`
- 关联：`_test_sybil_build_clusters.cjs`、`_test_copy_roster_orphan_rescue.cjs`、`_test_copy_wallet_roster_factors.cjs`、`_test_mm_machine_net_buy_heavy_arm.cjs`
- T14 冒烟（M6）：`scripts/tmp-signals-{five-layer,sell-gate,trade-focus,window-ticks}-smoke.cjs`、`scripts/tmp-signals-leg-lookup-realdom.cjs`、`scripts/tmp-famous-group-tooltip-realdom.cjs`
- T15（M4）：`scripts/backfill-token-creates.cjs`（依赖 `src/collectors/token-create-backfill.js`）

---

## 9. 真实 PostgREST/DB 传输交付索引（v7，2026-12-25，分支 `feat/m3-real-transport-readonly`，未合并/未 QA）

- **范围**：替换 M3 CLI 只读/DB 工具的 `Unavailable*` 占位为真实 PostgREST 查询（复用 M2 `richer-engine` `PostgrestStore` + `richer-supabase` safe-curl 传输）；不改任何工具纯逻辑/输出协议/fixtures；不改 `divergence.json`；**不标 Gate 3 完成**。
- **模块索引**：
  - 共享生产网关：`rust/crates/richer-cli/src/prod_gateways/mod.rs`（`ProdStore`：env 读取、service-key 强校验、`select_rows`/`select_maybe_single`/`count_head`/`count_exact_get`/`upsert_rows`/`update_rows_returning`、JS JSON 行解析 `parse_rows_text`、`JsVal`→JSON 写入）。
  - 分工具薄映射：`prod_gateways/{profile,scan,noconv,cheat,buy_point,exp_tools,backtest_token_case,golden_dog,scan_copy,wallet_profiles,daily,gmgn}.rs`。
  - `richer-engine` 最小扩展（`abstract/live/adapters/prod/postgrest.rs`）：`PgFilter::Raw/Raw(Or)`（`.or()`/自定义表达式，供 `build-token-profiles` keyset）、`PostgrestStore::request_raw`（复用已审查的 mutation builder + 统一非 2xx 错误映射）、`PostgrestStore::count_head_columns`（HEAD `select=<cols>` + `Prefer: count=exact`，对齐 supabase-js `{count:'exact',head:true}`）。
  - 测试：`rust/crates/richer-cli/tests/m3_prod_gateways.rs`（25 cases）+ `tests/support/mod.rs`（loopback fake PostgREST，真实 `curl -K` 传输打通）。
- **env / 传输要求**：
  - `SUPABASE_URL` + `SUPABASE_SERVICE_KEY`；读取顺序 = 进程环境优先、`config/.env` 补缺（与 `dotenv.config({path:'./config/.env'})` 一致）。
  - **只接受 service key**：缺失/空/仅 `SUPABASE_ANON_KEY` 一律 fail-loud（文案明确提示 anon 会被 RLS 静默过滤）；不回落 anon（CLAUDE.md 红线 3）。错误/日志不含 key 值。
  - 超时 72s（`PostgrestStore` 缺省）；非 2xx 映射为 PostgREST `error.message`（保留 `code` 语义由 engine 解析），无自动重试（与 JS dbManager 一致，重试仍在工具自身层如 build-wallet/gmgn）。
  - 安全传输：沿用 `richer_supabase::curl_transport`（`curl -K` 临时配置 0600、`create_new`、RAII Drop 清理、URL/头不进 argv、无 shell 插值）。
- **已接真实 PostgREST 的工具（`Unavailable*` 仅留作测试/宿主注入占位，二进制 CLI 已构造真实网关）**：

| 工具 | 网关/实现 | DB 操作（镜像 JS；逐项断言于 `m3_prod_gateways.rs`） | 写操作 |
|---|---|---|---|
| `scan-unknown-factors` | `ProdScanGateway` | `experiments`/`strategy_library` `order=id.asc` offset/limit 分页（DIV-M3-TOOLS-002） | 无 |
| `build-token-profiles` | `ProdTokenProfileGateway` | `experiments`、`experiment_tokens`（created_at,address 复合序）、`wss_price_ticks` latest/id、`wss_events` token_create（按天+`.or()` 复合 keyset：`block_time.gt.X,and(block_time.eq.X,token_address.gt.Y)`）、ticks `.in` batch `order block_time asc` range | `token_profiles` upsert `on_conflict=token_address` |
| `noconv-tokens` | `ProdNoconvGateway` | `trades` select `*` `(created_at,id)` 分页；`strategy_signals`（action=buy ∧ executed=true）分页 | 无 |
| `cheat-regression` | `ProdCheatGateway` | `wss_price_ticks` TICK_COLS `order block_number asc,log_index asc`（limit n / PULL_LIMIT+1）；`wss_events` token_create limit 5；`trades` 首笔成功买 limit 1000 | 无（live Jev 仍 exit 3） |
| `buy-point build-set-signals` | `ProdBuyPointGateway` | `strategy_signals` 计数 GET `select=id&limit=1` + `Prefer: count=exact`（缺 `Content-Range`→0 对齐 `head.count||0`）；BUY 信号 `order id asc` range 分页 | 无 |
| `buy-point build-set` | `ProdBuildSetGateway` | `experiments` by ids / latest live；`strategy_signals`/`trades` `(created_at,id)` 分页；`signal_meta_by_ids` `.in`；`cheat_detection` is_valid + 25 批 `order analyzed_at desc` limit 1000；`strategy_library` `definition` maybeSingle（DIV-M3-TOOLS-001，`limit=2` 模拟 `>1` 报错）；`wss_events` token_create；ticks 窗 `gte/lte block_time` + `gt id` 水位 limit 4000；`trades` join limit 2001 | 无（输出 sets 文件由工具写盘） |
| `exp-types` | `ProdExpTypesGateway` | `experiments` select `id,experiment_name,config` limit 1 | 无 |
| `exp-window` | `ProdExpWindowGateway` | `experiments` row；`strategy_signals`/`trades` HEAD count exact select=id | PATCH `experiments` id eq + `Prefer: return=representation` + `select=id,experiment_name,experiment_description,config` |
| `backtest-token-case` | `ProdBtcGateway` | `experiments` row/name/status；`wss_events` 最早 token_create；`strategy_library` id/name；report `strategy_signals` limit 500 / `trades` limit 2000 | **未接**：`create_experiment`（见剩余缺口） |
| `golden-dog-miss` | `ProdGoldenDogGateway` | 9 个只读查询：experiment row / experiment_tokens / token_create 窗分页 / token_profiles 批 / token_create·graduation 批分页 / strategy_library UUID|name / signals 分页 / ticks 分页（DIV-M3-TOOLS-002 批 ≤100+分页） | 无 |
| `scan-copy-trade-clusters` | `ProdCopyScanGateway` | `wss_price_ticks` COLS `gt id` keyset `order id asc` limit PAGE，可选 `gte block_time`（探针失败回退由工具处理） | 无（roster 文件由工具写盘） |
| `build-wallet-profiles` | `ProdWalletProfileGateway` | `wss_price_ticks` SELECT_COLS `gt id` keyset（无实验/平台过滤）；max(id)；`token_profiles` 批 100 | `wallet_offline_profiles` upsert `on_conflict=address` |
| `build-machine-wallets-roster` | `ProdMachineRosterGateway` | `gmgn_wallet_profiles` select `address,tags` `order address asc` limit 1000 + `gt address` keyset | 无（roster 文件由工具写盘） |
| `build-gmgn-wallet-profiles` | `ProdGmgnProfilesGateway`（**DB 半边**；GMGN HTTP 见 §9B） | 表结构探测 `buy_count`；`wss_price_ticks` stage-1 `trade_type in.(buy,sell)` + `bnb_amount gte` + `order id asc` + `gte id`/`gt block_time` + `gt id`；existing profiles 批 50 | `gmgn_wallet_profiles` upsert `on_conflict=address` |
| `gmgn-token-forensics` | `ProdGmgnForensicsGateway`（**DB 半边**；GMGN HTTP 见 §9B） | `wss_events` limit 10；ticks `order block_time asc` range；profiles 批 50 | `gmgn_wallet_profiles` 单行 upsert `on_conflict=address`（`--fetch-miss`） |

- **仍为占位/未接（诚实剩余缺口）**：
  1. `clone-experiment`、`exp-cleanup`、`exp-cleanup-legacy`、`strategy`（`StrategyLibraryRepo` list/get/create/update）、`case-sync`（`CaseCollectionRepo`）仍 `Unavailable*` / 未接真实传输（写库工具，不在本切片）。
  2. `backtest-token-case create --commit`：`create_experiment` 需 `ExperimentFactory.createFromConfig` 语义（UUID、`Experiment.validate`、`toDatabaseFormat`、`onConflict id` 单行返回、JS `save()` 吞错），未迁移；`--dry`/`--run` 状态轮询/`--report` 已走真实 DB。
  3. ~~GMGN 外部 HTTP 传输仍 `UnavailableGmgnTransport`~~（v7 历史状态；v9 §9B 已接 `CurlGmgnTransport`；本切片仅 DB 半边）。
  4. 非 DB 外部依赖不变：`cheat-regression` 真调 Jev 的入口 exit 3；`buy-point run` 非 `--dry` exit 3；`engine`/collector 既有 M4/M5 fail-loud 缺口不变。
- **契约/边界注记（非语义分歧）**：
  - `build-token-profiles` 的 `experiments ... .single()` 在 trait 边界返回 `Option`（0 行→`None`，工具报 `实验不存在: null`）；不改变查询形状（`limit=1`）。
  - `.maybeSingle()` 以 `limit=2` 模拟：>1 行返回 PGRST116 文案；0 行 `None`。
  - 参数在 URL 中的排列顺序与 postgrest-js 调用顺序可能不同（PostgREST 语义等价）；值编码复用 `richer-engine` `encode_q`（WHATWG form-urlencoded）。
  - `upsert` 携带 `Prefer: resolution=merge-duplicates,return=minimal`（与 engine 既有 `upsert_rows` 一致；JS supabase-js 默认 merge-duplicates）。
- **测试与安全**：`cargo test -p richer-cli --test m3_prod_gateways --offline` 25 passed（每网关一组 loopback E2E；工具/二进制 E2E：`build-token-profiles`、`scan-unknown-factors`、`exp-types`、`exp-window`、`backtest-token-case --report`、`gmgn` 两工具、machine roster；安全：0600/create_new/Drop/argv 无密钥、仅 service key 拒绝 anon、错误 key 401 拒绝、过滤/分页篡改反证、curl 超时映射、JS 源码查询形状 lock）。既有单测/fixtures 未改。

---

## 9A. v8 写库/剩余传输交付（2026-12-25，分支 `feat/m3-real-transport-write`，待 QA；**不标 Gate 3 完成**）

- **范围**：补齐 M3 写库类/剩余工具的**真实 PostgREST 传输**（复用只读切片 `ProdStore`/`PostgrestStore`/safe `curl -K` 0600，service key 仅 env `SUPABASE_URL`+`SUPABASE_SERVICE_KEY`，`SUPABASE_ANON_KEY` 拒绝）；不改 JS 生产代码、不改工具纯逻辑/输出协议/fixtures、不改 `divergence.json`、不删任何有数据的实验行；全程零真实外网/DB/真实 key（仅 loopback fake PostgREST）。
- **新增共享 wire 工具（`rust/crates/richer-cli/src/prod_gateways/mod.rs`）**：
  - `JsFetchMode {Many,Single,MaybeSingle}` + `build_js_select_request`（`count_exact` → `Prefer: count=exact`；`head` → HEAD；`Single` → `Accept: application/vnd.pgrst.object+json`；`MaybeSingle` GET → `Accept: application/json`）。
  - `fetch_js_rows`（`Content-Range` count 解析；缺失→`None`，JS `count` null）与 `validate_fetch_rows`（`.single()` 恰 1 行、`.maybeSingle()` ≤1 行，否则 PGRST116 文案）。
  - `js_array_body_columns`（supabase-js array-body `columns="a","b"` 首个出现去重）与 `build_js_mutation_request`（`on_conflict=`、`columns=`、`select=`、`Prefer` 以 `", "` 连接、`Accept` 单行头、DELETE 无 body）。
  - **N8 修复**：`ProdStore::from_env` 的 dotenv 路径跟随 `RJ_ROOT`（`<RJ_ROOT>/config/.env`），未设置回落 cwd `./config/.env`；进程 env 恒优先。新增纯函数 `dotenv_path_for_rj_root` / `dotenv_path_from_env`。
- **新增生产网关与 CLI 接线**：
  - `prod_gateways/clone.rs` — `ProdCloneGateway`（`clone-experiment`）：`experiments` `select=*` eq id limit1；`strategy_library` by key `select=id,name,version,definition` limit1（uuid 大小写不敏感 /i）；by id `select=name,version,definition` `.single()`；`executors` `select=name,address,blockchain` `.single()`；`--reuse-wallet` `experiments select=config limit1`；`case_collections select=name maybeSingle`；写=`experiments` insert 单对象 body（无 select/Prefer；**只建行不启动**，`--dry` 零写，默认 `status='stopped'`；旧形状 `strategiesConfig` 腿/libraryRefs 剥离、`stripPackOwnedKeys`、`--pack` 解析由既有 `richer-strategy::clone_config` 保持）。
  - `prod_gateways/exp_cleanup.rs` — `ProdExpCleanupGateway`（`exp-cleanup` + legacy 四步）：清单分页 select 7 列（含 `config->pointTypes->active,config->>strategyId`）`order=id.asc offset/limit`；by id limit1；by ids `in.(≤50)`；count HEAD `select=id & Prefer count=exact`（缺 Content-Range 失败）；trades 7 列 limit5000；child select `select=id eq experiment_id limit N`（无 ORDER BY）；child/experiment DELETE `select=id` + `Prefer return=representation`；readback `order=id.asc` + offset/limit，offset0 `Prefer count=exact`（缺头→0 对齐 JS）。**安全红线**：dry-run 路径只发 GET/HEAD（loopback 测试断言零 DELETE/POST/PATCH）；DELETE 仅在 `--commit` 且前置断言通过后可达；`--commit` 前复核 ticks=0/全 backtest 非 running/归档 id 集一致、子表先删再删实验行；legacy `experiment_tokens` batch 300 / delete 无子批等既有语义保持。
  - `prod_gateways/strategy_library.rs` — `ProdStrategyLibraryRepo`（`strategy` deploy/derive-pack/migrate-debounce）：`list()` 查 `strategy_library` 7 列 order created_at asc + `experiments select=id,config` 计算 `usageCount` 并附 `buyLegCount/sellLegCount`；`get_by_id` 7 列 `.single()`（0 行→`None`，缺失 PGRST116 归一）；`get_by_key` 4 列 limit1 id/name；`create` 先 `validatePack`（errors join `"; "`）→ POST `select=id,name,version` + `return=representation` + single Accept，body `{name.trim, description, definition}`，23505→`条目名已存在: <name>`；`update` 先 `getById` + validate → PATCH `id=eq & version=eq.expected & select=id,name,version`，body `{name.trim, description, definition, version: expected+1, updated_at: ISO(clock)}`（乐观并发；0 行/PGRST116→`策略库条目更新失败: ...`）。
  - `prod_gateways/case_sync.rs` — `ProdCaseCollectionRepo`（`case-sync`；共享 `richer-analysis::case_collection` 服务不变）：select GET 全过滤 `eq/gt/gte/lt/lte/in`（`.in` Set 去重对齐 JS）、`order=<col>.asc|desc`、limit；`count_exact` GET `Prefer count=exact`；`head` HEAD；`.single()`/`.maybeSingle()` 语义如上；insert POST（`object_body` 单对象 / 数组 body + `columns=`；`.select()` 添加 `select=`+`return=representation`+single Accept）；upsert POST `on_conflict=` + `Prefer resolution=ignore-duplicates|merge-duplicates`（不附加 return=minimal，数组 body + `columns=`）；update PATCH（可选 select/representation）；delete DELETE 无 body。保留 B11 quirk（`case_events` 普通 insert 水位前崩溃重复可重放；`syncStatus` 10000 截断；租约让位静默 OK）。
  - `prod_gateways/backtest_token_case.rs::create_experiment`（`backtest-token-case create --commit`）：先校验 DB env（`ProdStore::client()`，对应 JS `ExperimentFactory.getInstance()` 构造 `dbManager.getClient()`，缺 URL/service key/仅 anon **fail-loud** 不吞；校验先于 validate）；再用 `richer-engine::entities::Experiment::from_js` 复刻 `Experiment.fromConfig(cfg,'backtest')`（UUID v4 由 `SystemIdGenerator` 生成；name/description/blockchain/klineType 真值回落）；`Experiment.validate()` 失败→`实验数据验证失败: <errors join ', '>` 且零 HTTP；`toDatabaseFormat()` 14 列键序；写=`POST experiments?on_conflict=id&select=*` 单对象 body + `Prefer: resolution=merge-duplicates, return=representation` + single Accept；**忠实复刻 JS `save()` 吞错**（DB 错误 `eprintln!("❌ 保存实验失败: ...")` 仍返回 `{id}`，不含 secret）；`--dry` 零写；只建 `status='initializing'` backtest 行，绝不启动引擎/live。
- **逐工具已接/未接清单（v8）**：
  - 已接真实 PostgREST（读+写）：`clone-experiment`、`exp-cleanup`、`exp-cleanup-{list,archive,delete,readback}`、`strategy deploy|derive-pack|migrate-debounce`、`case-sync`、`backtest-token-case create --commit`（补全 v7 的读路径）。
  - 仍为占位/未接（诚实剩余）：~~GMGN 外部 HTTP~~（v8 历史状态；v9 §9B 已接 `CurlGmgnTransport`）；`cheat-regression` 真调 Jev 入口 exit 3；`buy-point run` 非 dry exit 3；`Unavailable*` trait 占位保留作测试/宿主注入（二进制 CLI 已全部构造 Prod 网关 + GMGN 安全 curl 传输）。
  - **未做真实 182 冒烟**：全程零真实外网/DB/真实 key；不声称真实 PostgREST 兼容性已由 182 实测。
- **QA N1–N11 处置（只读切片报告）**：
  - **N1**：新增写网关统一 `.single()` → `Accept: application/vnd.pgrst.object+json`（无 limit；0/多行按 PGRST116/校验失败）；**既有只读网关保持原 limit=1 形状不改**（避免翻动已 PASS 切片），此处留档。
  - **N2**：`exp-window` 缺 `Content-Range` **保持 fail-closed**（ABORT 计数失败 exit 9、零 PATCH，安全方向）；新增 committed test `m3_prod_write_gateways::n2_exp_window_missing_content_range_stays_fail_closed`；与 JS `Number(null)=0` 的分歧在本条留档。
  - **N3**：既有 `ProdStore::upsert_rows`（只读切片）保持 `resolution=merge-duplicates,return=minimal` 不改；**新写网关按 supabase-js wire**：upsert 仅 `resolution=...`、带 `.select()` 才加 `return=representation`、`Prefer` 以 `", "` 连接、数组 body 自动 `columns="a","b"`、单对象 upsert/insert 发对象 body；loopback 测试逐项断言。
  - **N4**：既有 `.maybeSingle()`（`limit=2`）不改；新写网关的 `maybeSingle` GET 按 JS 发数组（`Accept: application/json`、无 limit），>1 行报 PGRST116（clone `case_collections` 测试断言无 limit）。
  - **N5**：错误体映射沿用 `PostgrestStore::request_raw`（保留 PostgREST `code`/`message`）；非 JSON/空 body 行为不变。
  - **N6**：新增 committed 测试覆盖盲区——`n6_btp_tick_and_upsert_batches_stay_at_or_below_100`（150 tokens → ticks/upsert batch `[100,50]`，tamper `TICK_BATCH 100→101` 即挂）；另新增写网关 loopback E2E 三个测试文件（见下）。
  - **N7**：GMGN HTTP 未接维持原状（`--fetch-miss` 逐钱包 fail 后 exit0 / `--commit` 循环后按失败比例 exit1）；未在本切片强改退出语义，留档。**v9 §9B 已接真实传输**：真实传输下 `--fetch-miss` 失败的逐钱包 `[fail]` + exit 0 与 `--commit` 429 max-ban exit 2 / 失败率 >20% exit 1 语义保持不变；缺 `GMGN_API_KEY` 时 `--fetch-miss` 逐钱包 `[fail] GMGN_API_KEY 缺失` 零 HTTP exit 0（build-gmgn 顶层缺 key 仍 exit 1 零 HTTP）。
  - **N8**：已修（见上 `RJ_ROOT` dotenv 路径）；新增测试：纯函数 `dotenv_path_for_rj_root` + 二进制 `RJ_ROOT` dotenv（cwd 另置）成功 + 进程 env 覆盖文件 key 优先，输出无 key 泄漏。
  - **N9**：README M3 行/待办与本节已同步；`lib.rs status_json.migrationStage` 改为 `M3-real-transport-write`（同步更新 `m2_t8_cli` 元数据断言）；`fixture-index.json`/`ledger.json` tools specSha 当时仍锁 v6 基线，**本切片未重录 fixtures**（无测试强校验 tools specSha），待 Gate 3 前统一重录并注明（2026-12-25 元数据同步任务已将 tools fixtures/index + fixture-index + ledger 的 `specSha256` 更新至当前 spec；PM r6 统一全量同步）。
  - **N10**：`scan-copy-trade-clusters` 探针同步 72s 超时留档不改（JS 30s `Promise.race`）。
  - **N11**：既有 `PgFilter::In` 未改；新写网关 `case_collection` `.in` 按 JS Set 去重留痕。
- **测试（零真实 DB/网络，loopback fake PostgREST）**：
  - 新增 `rust/crates/richer-cli/tests/m3_prod_write_gateways.rs`（15 tests）：clone dry/commit insert 形状 + 剥离/旧形状/窗口/LIVE 转换/executor/reuse-wallet 无 secret/case maybeSingle/missing base+pack；strategy repo list/usage/getById/getByKey/create/trim/23505/validate 先于 HTTP/PATCH CAS expectedVersion+1/updated_at/错误映射 + deploy CLI library；btc create missing-env/anon fail-loud 零 HTTP + validation 零 HTTP/单对象/键序/吞错 + CLI 二进制 commit；N2；N6；N8；CLI 二进制写工具 smoke（clone/case-sync/exp-cleanup/exp-cleanup-list/strategy deploy）。
  - 新增 `m3_prod_case_sync_e2e.rs`（4 tests）：`--list` sweep+聚合请求形状/输出；单票同步事件 insert + ticks upsert `columns=`/on_conflict/ignore-duplicates + 双水位 + HEAD count + 二跑幂等零 POST；事件步对账失配 fail + failed 回写 + exit2；租约让位静默 OK 零成员 PATCH。
  - 新增 `m3_prod_exp_cleanup_e2e.rs`（5 tests）：dry-run 零 DELETE/POST/PATCH + 查询形状；commit 归档/子表先删/实验行后删/md5/readback 文件/exit0；拒绝场景（ticks>0 / 非回测 list / 归档行集不符）零 DELETE；legacy list→archive→delete→readback 全链路 + dangling refs exit3 + 归档不符 exit9 零 DB 访问。
  - 更新 `m3_prod_gateways.rs`（仍 25 tests）：`backtest_token_case_loopback_e2e` 从断言「create 未接线」改为断言真实 upsert onConflict id/select=*/Prefer/Accept/14 列 body 键序与校验。
  - 安全/反证：所有请求断言 service-key 头（`apikey`/`Authorization: Bearer`）、无 key 入 URL/body/输出；写路径 dry-run 零写；handler 对篡改 query/body/Prefer/on_conflict/columns 直接 400，使篡改生产代码立即挂测试；共享 `curl -K` 0600/Drop/argv 安全测试沿用（`safe_curl_config_0600_create_new_drop_and_no_argv_secret`）。
- **风险 / 残余（诚实）**：
  - `backtest-token-case create --commit` 的 JS `save()` 吞错已复刻（DB 失败仍打印 `NEW_EXP_ID` 且 stderr 报错）；如需改为 fail-loud 属 JS 行为变更须另行裁定。
  - `exp-cleanup` 执行仍为顺序确定性（JS 并发池）——已登记 `DIV-M3-TOOLS-005`（Lead 2026-12-25：删除集/顺序/退出码对拍等价，仅性能差异）；删除安全断言/批大小/退出码保持。
  - `strategy_library` / `clone` / `case_sync` 的 `.single()` 改发 Accept object（真实 PostgREST 所需）；未在真实 182 PostgREST 实测；loopback fake 同时覆盖对象/数组响应。
  - 真实 182 冒烟、Jev 入口、W4 web 切共享 `case_collection` 仍未完成；~~GMGN HTTP~~（§9B 已 QA PASS scope-limited，2026-12-25）、~~specSha 重录~~（2026-12-25 已同步当前 spec）已闭合；**Gate 3 未完成、未宣称完成**。
- **验证结果（2026-12-25，隔离工作树 `/private/tmp/rm-m3-write`，零真实外网/DB）**：
  - `cargo test --manifest-path rust/Cargo.toml -p richer-cli -p richer-analysis -p richer-engine --offline` → **106 test binaries，899 passed / 0 failed / 0 ignored，exit 0**（首次全量并行跑出现既有 `m5_traders_base::preapprove_is_nonblocking_and_sell_join_waits_same_job` 时序抖动，单测重跑与后续全量均 0 failed）。
  - `RUSTFLAGS="-D warnings" cargo test ... --no-run` → **exit 0、0 warning**；`git diff --check` 干净；新增/修改生产代码无 `.unwrap(`/`.expect(`/`panic!`/`unsafe`/`SystemTime`/`.round(`；无 Cargo.toml/Cargo.lock 变更、无新增 crate。
  - 临时未跟踪 `config/strategy-packs/trading-standard-v1.json`（既有 `tools_cli7` 环境前提）验证后已清理、不纳入提交。
  - **tamper 反证 10/10 被 committed 测试捕获（逐项已还原）**：clone insert `Prefer`、clone `--dry` 守卫、strategy `expectedVersion+1`、strategy validate 先于 HTTP、case `case_ticks` upsert `resolution=ignore-duplicates`、exp-cleanup dry-run 守卫、exp-cleanup ticks 归属守卫、btc create `validate()`、btp `TICK_BATCH 100→101`、N8 dotenv 路径。

---

## 9B. v9 GMGN 外部 HTTP 传输交付（2026-12-25，分支 `feat/m3-gmgn-http`，待 QA；**不标 Gate 3 完成**）

- **范围**：补齐 T7 两工具唯一剩余的 GMGN 外部 HTTP 传输（`build-gmgn-wallet-profiles --commit` stage 3 API、`gmgn-token-forensics --fetch-miss`）；不改 JS 生产代码、不改工具纯逻辑/输出协议/fixtures、不改 `divergence.json`、不新增外部 crate/Cargo 变更、不碰任何有数据实验行；全程零真实外网/DB/真实 key（仅 loopback fake HTTP）。
- **endpoint / JS 对照（逐项核对）**：
  - 两工具实际只调用 `GMGNPortfolioAPI.getWalletStats('bsc', addr, period)`（`src/core/gmgn-api/portfolio-api.js` + `base-api.js` Normal Auth）：`GET <base>/v1/user/wallet_stats?chain=bsc&wallet_address=<addr>&period=<30d|7d|30d>&timestamp=<floor(now_ms/1000)>&client_id=<uuid>`；header 仅 `X-APIKEY: <key>`（**key 不在 URL/query**）；响应 `{code:0|'0', data}` 成功，其余 `code` → `GMGNAPIError`（`method/path/status/apiCode/apiError/apiMessage/resetAtUnix`）；非 JSON/空 body → `HTTP <status> (non-JSON response)`；JSON `null` → `TypeError`。
  - **其它 GMGN endpoint 不在 T7 范围**：`token-api.js`（`/v1/token/info`（含 `wallet_tags_stat` 字段）、`token_security`、`pool_info`、`token_top_holders`、`token_top_traders`）、`track-api.js`（`/v1/user/kol`、`/v1/user/smartmoney`、Critical Auth follow_wallet）、`market-api.js`（kline/rank/trenches/token_signal）只被其它脚本/引擎门服务使用；按 OQ-2 CLOSED（§2.7.3/§3.1）引擎 `gmgnWalletStats` 服务不迁、M3 只迁最小 `wallet_stats`，Rust `gmgn_client` 不实现这些端点/Critical Auth。
  - **key 来源**：复用既有 `resolve_gmgn_api_key`（进程 env `GMGN_API_KEY` 优先（含空串覆盖）→ `config/.env`，经 `richer_core::dotenv` 共享解析，路径 `RJ_ROOT/config/.env` 或 cwd `./config/.env`）。
  - **base URL**：默认 `https://openapi.gmgn.ai`；新增 Rust-only 进程 env seam `GMGN_API_BASE_URL`（缺省/空白回落默认，尾部斜杠由 `GmgnClient::new` 剥一个；loopback E2E 与部署覆盖用，JS 无对应）。
- **安全传输设计（`richer-cli::gmgn_client::CurlGmgnTransport`）**：
  - 复用 `richer_supabase::curl_transport` 的 `write_curl_config_file`（`0600` `create_new` 临时 `-K` 文件 + RAII `CurlConfigFile` Drop）、`parse_curl_stdout`、`curl_failure_message`（经 `richer-engine` `prod::curl_http` 重导出 `curl_failure_message`，无 Cargo 依赖变更）。URL 与 `X-APIKEY` 只写入配置文件，**argv 无 URL/header/key**；无 shell 插值（`Command::new("curl").args(&[...])`）；`--noproxy *`；`-m ceil(timeout_ms/1000)`（缺省 timeout 0 → 72s）；`-X GET`。
  - **不跟随重定向（刻意省略 `-L`）**：`curl -L` 会把自定义 header（含 `X-APIKEY`）转发到 `Location` 目标（跨 host/port 实测均转发），故 GMGN 传输遇 3xx fail-closed（固定诊断，不向目标发起请求、不泄漏 key）；与 JS axios 默认跟随重定向的差异属安全收紧（见残余）。
  - **fail-loud / 脱敏**：`X-APIKEY` 缺失/空 → 任何 curl/config 前 `GMGN_API_KEY 缺失（config/.env）`（build-gmgn 顶层仍 `Error: ...` exit 1；forensics `--fetch-miss` 逐钱包 `[fail]` 零 HTTP exit 0）；非 GET 拒绝；header/URL 控制字符由共享 config quote 拒绝（固定文案）；curl 非零退出仅按 exit code 映射固定诊断（**原始 stderr 含 URL/key 绝不回显**）；服务端响应 JSON 回显的 API key 在错误文案中按 `[REDACTED]` 脱敏（长 key 全量替换；极短 key 仅独立 token 匹配以保持 JS 文案 parity，如 key=`k` 时 `bad key` 不变）。
  - **限流/退避/重试（严格 JS `BaseGMGNAPI` 语义）**：仅当 `apiError ∈ {RATE_LIMIT_EXCEEDED, RATE_LIMIT_BANNED}` 且 `x-ratelimit-reset` 为有限正数、`wait = max(reset*1000 - now, 0) + 1000 ≤ 5000ms` → sleep 一次（`maxAttempts=2`）并以**同一 URL/auth query** 重试（与 HTTP status 无关，500 body 带 RATE_LIMIT 同款重试）；其余错误不重试；**`Retry-After` 被忽略**（JS 只看 `x-ratelimit-reset`）；超时经 curl `-m` → `请求超时（超过 X 秒）`。工具层保持 JS：`build-gmgn-wallet-profiles` 429 → 暂停 30s、连续 `--max-ban` 轮停机 exit 2（先 best-effort flush），失败率 >20% exit 1；`gmgn-token-forensics --fetch-miss` 逐钱包 `[fail]` 继续、每钱包 sleep 400ms、exit 0。
- **接线**：
  - `gmgn_wallet_profiles::run_cli_subcommand`（timeout 8000）与 `gmgn_token_forensics::run_cli_subcommand`（timeout 15000）改为 `CurlGmgnTransport::new()` + `resolve_gmgn_base_url()`；`UnavailableGmgnTransport`/`UnavailableWalletStats` 保留供测试/显式无网络注入；`prod_gateways/gmgn.rs` 注释与 `lib.rs` usage 同步。
  - **零外部 HTTP 守卫**：build-gmgn 无 `--commit`（dry-run）零 GMGN 请求；forensics 无 `--fetch-miss` 零 GMGN 请求；仅 `--commit` / `--fetch-miss` 显式触发。
- **已接 / 未接清单（v9）**：
  - 已接：`build-gmgn-wallet-profiles` stage-3 API（`wallet_stats` + 重试/429 max-ban/脱敏）+ 既有 PostgREST DB 半边；`gmgn-token-forensics --fetch-miss` top20 补拉 API + 单行 upsert + 失败继续 + 缺 key fail-loud；两工具 CLI 二进制真实路径。
  - 未接/未做（诚实）：真实 182 冒烟未跑（无真实 GMGN/DB/key，不声称真实外网兼容性）；`GMGN_SOCKS_PROXY` 代理与 JS `preResolveGMGNHost` DNS 预解析未实现（系统 curl DNS，`--noproxy *`，且 JS 两脚本本身未调用 `init()` 预解析；代理为残余差异）；其它 GMGN endpoint/Critical Auth 按 OQ-2 不在 M3；`cheat-regression`/`buy-point run` Jev 入口 exit 3；`divergence.json` 未改（后由 `DIV-M3-TOOLS-005` 补登记 exp-cleanup 顺序执行）；`fixture-index.json`/`ledger.json` tools specSha 已同步当前 spec（2026-12-25 元数据同步；PM r6 统一全量同步）；W4 web 切共享 `case_collection` 未做；**Gate 3 未完成、未宣称完成**。
  - 残余差异（文档留档，不写 divergence.json）：JS axios 跟随重定向 vs Rust 不跟随（安全收紧）；JS axios 启动子进程环境/UA 差异（Rust 仅发 `X-APIKEY`，无 axios 默认 `Content-Type`）；传输错误文案为固定中文诊断而非 axios 原生错误文本；`GMGN_API_BASE_URL` 为 Rust-only seam。
- **测试（零真实外网/DB/真实 key；loopback fake HTTP）**：
  - 新增 `rust/crates/richer-cli/tests/m3_gmgn_http.rs`（**14 tests**）：请求形状/响应映射；错误映射（401/403/429/503/non-JSON/empty/bad JSON/null/array）+ secret 脱敏 + 缺 key/非 GET/控制字符/畸形 URL 固定诊断；429 重试语义（`x-ratelimit-reset` 4000/5000ms 边界、>5s 不重试、`Retry-After` 忽略、二次失败上限 1 次、500+RATE_LIMIT 重试、500 普通不重试、同 URL/auth）；curl 超时固定诊断；重定向不跟随且不泄漏 key；fake-curl 安全测试（0600/create_new/Drop、argv 无 URL/key/`-L`、原始 stderr 不回显、缺 key 不 spawn/不写 config）；`build-gmgn wallet-profiles` 干跑零 GMGN 请求；stage-3 精确 fixture（`gp_commit_basic_inc`）loopback 对拍（stdout/stderr/sleeps/apiCalls/upserts 全等，55 次 loopback HTTP）；429 暂停/`--max-ban 2` exit 2（注入 sleeper 不真等 30s）；forensics `--fetch-miss` fixture tables 全成功 loopback + 行口径/请求序/失败 401 脱敏 + 缺 key 零 HTTP；两工具 CLI 二进制 loopback E2E（DB+GMGN loopback，输出/退出码/upsert body/无 secret）+ 缺 key 行为；生产接线 source lock。
  - 既有 `tools_cli13_gmgn` 7 tests（31+25 fixtures）、`m3_prod_gateways` 25 tests 保持绿。
- **验证结果（2026-12-25，隔离工作树 `/private/tmp/rm-m3-gmgn`，零真实外网/DB/key）**：
  - `cargo test --manifest-path rust/Cargo.toml -p richer-cli -p richer-supabase -p richer-engine --offline` → **81 result 行（78 test binaries + 3 doc-test harnesses），743 passed / 0 failed / 0 ignored，exit 0**（首次缺 untracked `config/strategy-packs/trading-standard-v1.json` 使既有 `tools_cli7` 挂；临时复制验证后已清理、未纳入提交）。
  - `RUSTFLAGS="-D warnings" cargo test ... --no-run` → **exit 0、0 warning**；`git diff --check` 干净；新增/修改生产代码无 `.unwrap(`/`.expect(`/`panic!`/`unsafe`/`SystemTime`/`.round(`；无 Cargo.toml/Cargo.lock 变更、无新增 crate。
  - **tamper 反证 5/5 被 committed 测试捕获（逐项已还原）**：① 恢复 `UnavailableGmgnTransport`（source lock + 二进制 build-gmgn E2E FAILED）；② 禁用错误脱敏（401 secret 脱敏测试 FAILED）；③ 将 `X-APIKEY` 泄漏进 curl argv（fake-curl argv 测试 FAILED，并连带多处 FAILED）；④ `MAX_ATTEMPTS_NORMAL_AUTH 2→1` 429 不重试（rate-limit 测试 FAILED）；⑤ 移除 `--commit` 守卫（dry-run 零请求测试 FAILED）。


### 9B.1 真实 182 只读 GMGN `wallet_stats` 冒烟（2026-12-25，分支 `feat/m3-gmgn-readonly-smoke` @ `006ca1769`；仅交付报告，无独立 QA；**不标 Gate 3 完成**）

- **新增只读诊断入口**（不改变生产 CLI 行为）：`richer-cli::gmgn_readonly_smoke` + `examples/gmgn_readonly_smoke.rs` + `tests/gmgn_readonly_smoke.rs`（9 tests）。复用生产 `GmgnClient` + `CurlGmgnTransport`（safe `curl -K` 0600、`X-APIKEY`、GET `/v1/user/wallet_stats`、429 重试/脱敏语义原样；timeout 缺省 15000，可 `--timeout-ms 8000`）；`RecordingGmgnTransport` 只记录脱敏请求形状与状态/耗时；响应仅输出 JSON 形状 + 选定公开字段，body 不回显、未知字段只出键名，输出全程对 key scrub、钱包脱敏。CLI `--wallet` / `--chain bsc` / `--period 7d|30d`（缺省 30d） / `--timeout-ms` / `--json` / `--help`，缺 key 在 HTTP 前 fail-loud（`GMGN_API_KEY 缺失（config/.env）`）；零 DB/订单/文件。
- **182 实测（范围限定）**：隔离 worktree 于 `006ca1769`（`PT333/FP183/SPT8`、主包 `trading-standard-v1` v185）；release example 离线构建 1m 38s（无 fetch）；真实 `GET /v1/user/wallet_stats` 1 次 → HTTP 200、`code=0`、单次尝试 293ms、无重试；请求 query 键序 `chain,wallet_address,period,timestamp,client_id`、`X-APIKEY` 仅 header、key 不在 URL；真实响应 top-level `code,data,message,reason`、`data` 14 键（含 `native_balance` 字符串、`realized_profit` 字符串、`pnl_stat` 8 键、`common` 25 键）；同参数 JS `GMGNPortfolioAPI.getWalletStats('bsc', wallet, '30d')` 对照：`data_keys` 同序相等、nested keys 相等、比对字段值全部相等；四份输出均无 key 泄漏；零 DB 写入/零发单/零文件写入；182 主树 HEAD 前后不变（`3edb9f6e`），隔离 worktree/target/bundle/临时输出已清理。
- **未做/诚实残余（承接 9B v9 交付）**：未测 `build-gmgn-wallet-profiles --commit` 真实写入、未测 `gmgn-token-forensics --fetch-miss` 真实 HTTP/upsert；真实 401/403/429/网络错误未触发（由 9 个本地 loopback tests 覆盖）；`GMGN_SOCKS_PROXY`/DNS 预解析仍无；不构成 Gate 3 完成。证据：`docs/rust-migration/gates/m3-182-gmgn-readonly-smoke-report.md` + `m3-182-gmgn-readonly-smoke-evidence.json`。
