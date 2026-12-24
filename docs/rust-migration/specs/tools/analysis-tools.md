# M3 工具链规格：现行高频离线 / 策略迭代 CLI

- 任务：`rm-js-archaeologist`（M3 tools spec）
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
- 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3；分类器 `bsc-v3`；Jev 题集 D3.81 / AF1 / BP69；grade `G24`
- 对应台账：`docs/rust-migration/ledger.json` → `tools.cli`（M2/M3，`richer-cli`，当前 `js` 仅列 `run-backtests-parallel.cjs` / `cheat-detection/run.mjs` / `buy-point/*` / `exp-cleanup.cjs`，本 spec 扩为完整现行工具面清单）
- 对应 `test-matrix.json`：`cheat_detection_lib`、`buy_point_lib`、`golden_dog_miss`、`build_token_profiles`、`daily_parse_summary`、`wallet_profile_builder`、`participant_profile`、`cheat_shadow_judge`、`clone_experiment`、`exp_cleanup_tool`、`round_pnl`、`sell_debounce_leg_config`、`unknown_factor_reject`、`strategy_library_validate_legs`、`strategy_pack`、`case_collections_service`、`backtest_token_filter`（均 `pending-triage`；`round_pnl` 归 M2-spec）
- 约束：本 spec 只读取源码/既有单测，运行了零 DB 零网络探针；不改任何 JS/Rust/其它 docs；不 commit。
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
| T13 | 关联 daily/名单维护：`scan-copy-trade-clusters.cjs`、`build-sybil-clusters.cjs`、`build-machine-wallets-roster.cjs`、`scripts/daily-model-update/{run-daily.js,lib/parse.js,steps/*}` | 335+267+84+124+… | daily step5 sybil 名单 / 机器名单 / cron 编排 / stdout 协议解析 | 建议另立 M3-T12 或随 M6 决策（见 §2.14） | M3-T12（边界） |

### 0.3 排除清单与理由（Gate 0 已裁定）

- **历史一次性研究脚本**：`scripts/` 下 `tmp-*` 共 **1078** 个（顶层 `scripts/` 670、`scripts/cheat-detection/` 243、`scripts/buy-point/` 158、其它目录 7；全库脚本文件 1490 个）。属一次性诊断/调参/回测探索留档，**不迁**（active-surface §2 已确认）；保留 JS 参考。
- **命中 `tmp-` 命名但属现役 runbook/被现役工具依赖，列入迁移例外**：`scripts/tmp-round-pnl.cjs`（M2 spec 纯+CLI，exp-cleanup 派生导出依赖）、`scripts/tmp-noconv-tokens.cjs`（exp-cleanup 派生导出依赖）、`scripts/tmp-mm-set-window.cjs`（strategy-loop A3 窗口建行流程、CLAUDE.md 常用命令）、`scripts/tmp-noconv-exptypes.cjs`（点位类型激活表核对，CLAUDE.md 红线 15/对拍口径）。此类在 T8/T11 覆盖。
- **叙事 / Jev v1 回归工具**：`scripts/narrative/**`（`case-regression/run.mjs`、`build-sample.mjs`、`run-sample.mjs`、`reanalyze-tokens.mjs`、`invalidate-*-window.cjs` 等）——叙事引擎与 Jev v1 不迁（active-surface §2）。
- **gang 平台脚本**：`create-gang-live-v1.cjs`、`deploy-gang-live-strategies.cjs`、`dryrun-gang-wss.cjs` 等——gang 全子空间否证，不迁。
- **历史策略批量改写 / 旧部署脚本**：`bump-*.cjs`、`create-v*.cjs`、`deploy-*-arm.cjs`、`deploy-entry-small-sell-bundle-pack.cjs`、退役的 `deploy-signal-source-strategies.cjs` 等——一次性策略版本操作或已被 `deploy-trading-strategy.cjs` 取代。
- **一次性回填/数据修复/实验脚本**：`backfill-*.cjs`、`migrate-jg6-token-meta.cjs`、`clone-backtest*.cjs`、`compare-case-backtests.cjs`、`create-case-compare-backtests.cjs`、`replay-observation-factors.cjs`、`mcap-floor-sell-replay.cjs`、`fit-launch-price.cjs`、`eval-*.cjs`、`fetch-followers-*.cjs`、`check-gmgn-trenches-coverage.cjs` 等——非现行高频 runbook 入口；方法已沉淀到单测/新工具或仅历史留档。
- **dryrun 调试脚本**：`dryrun-*.js`、`scripts/_tmp_*`——历史调试工具。
- **M2 已覆盖的跑批入口**：`run-backtests-parallel.cjs` / `tmp-run-backtests-serial.sh` / `tmp-check-running-backtest.cjs` / `lib/backtest-parallel-plan.cjs`——归 M2 配套 spec，不重复迁入 M3 工具面（但 M3 `backtest-token-case --run` 需与之对齐启动契约，见 §2.11）。
- **M6 Web / cron 编排边界**：`src/web/services/*`（`StrategyLibraryService` / `CaseCollectionService` / 其余 Web 路由）归 M6；`scripts/daily-model-update/run-daily.js` 的 cron 断点编排 + `model_iteration_metrics` 写库 + 自动 git commit/push 建议随 M6/运维决策（本 spec 只锁它的子进程 stdout 协议 `lib/parse.js`，因 `build-token-profiles` / `build-wallet-profiles` 输出必须对齐）。

---

## 1. 全局契约（所有工具共用）

### 1.1 DB / 环境 / 红线

1. **service key**：除特别说明外，所有工具经 `src/services/dbManager.js` 的 `dbManager.getClient()` 取 Supabase 客户端；键优先级 `process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_ANON_KEY`（`dbManager.js:62-94`），默认超时 72s（`AbortController`）。`SUPABASE_ANON_KEY` 对 `wss_price_ticks`/`wss_events`/`strategy_library` 被 RLS 静默过滤为空——任何远程脚本/路由一律 service key（CLAUDE 红线 3）。
2. **env 加载**：`dbManager.js` 顶层 `dotenv.config({path:'./config/.env'})`（依赖 cwd=仓库根）；`exp-cleanup*`/`tmp-mm-set-window` 支持 `RJ_ROOT` 绝对路径加载 `config/.env`；`golden-dog-miss`、`exp-cleanup` 等另显式绝对路径加载；历史脚本有的依赖 cwd。Rust CLI 统一读 `RJ_ROOT`（缺省 cwd）下 `config/.env`，并支持进程环境覆盖。
3. **182 约束**（红线 9/15/16）：重查询（全表/大窗/多票/回测/写库）只在 182 跑；本地只做 `--list`/`--dry`/help/单行小读（本地 VPN 直连 Supabase 必超时）。在 182 上做部署/回测/抽取前必须硬断言 HEAD=目标提交并在工作树内打印/断言相关版本；主树 cron 06:30/22:30 自动 pull（起实验前核对 HEAD）。
4. **PostgREST 批量/分页陷阱**：
   - 服务端 max-rows = 1000：`.limit(4000)` 会静默截成 1000；翻全必须 `.range(off, off+999)` 分页循环（`build-set.mjs` `fetchAllPaged`、`golden-dog-miss` `paginate`、`exp-cleanup` `fetchAll`）。
   - `.in()` 地址批 ≤100（URL 8KB）；对 uuid 删除批 ≤400（1000≈40KB HTTP 400）；`experiment_tokens` 膨胀后 `.in(50)` count 会超 8s statement_timeout，读回用 10（`exp-cleanup-readback.cjs` 头注 / `exp-cleanup.cjs` readback）。
   - 大表查询必须带 `experiment_id`/`token_address` 等值前缀；`wss_price_ticks` 不得用 `ORDER BY id` 大扫描（除 keyset 分页形状）；`platform` 不得多值 `.in`（单值 `.eq` 循环）。
   - **链上真序**：凡需要块内顺序，必须按 `(block_number, log_index)`（必要时再 `ts`/`id` 稳定）排序；`sort(id)` 是前视（bigserial 分配序≠提交序）。
   - 时间语义：JSON ISO 字符串直接 `Date.parse`/`new Date`；分类器/事件时间用链上 `block_time`，不用墙钟（`build-wallet-profiles --days` 例外用 `Date.now()`）；`build-token-profiles --days` 锚定 `wss_price_ticks` 最大 id 行 `block_time`。
5. **文件写入**：JSON 配置/产物用 `writeFileSync(tmp)` + `renameSync` 原子写（cheat fixtures、buy-point sets/ticks）；`excluded-fast-graduation.json`/`golden-dogs.*` 普通写（data/ 忽略）；归档目录写 `cleanup.log` 追加、清单/归档 `writeFileSync`；`exp-cleanup` `derived-data.tar.gz` 用系统 `tar`；备份 `logs/sell-debounce-migration-*.json`。
6. **stdout 是协议**：`build-token-profiles.cjs` / `build-wallet-profiles.cjs` 若干 `console.log` 行被 `scripts/daily-model-update/lib/parse.js` 正则逐行锚定（见 §2.5 / §2.6 / §2.14）。改格式必须同步 `parse.js` + `test/_test_daily_parse_summary.cjs` fixture；协议漂移时 metrics 静默 null（step4/5 核心字段 null 会显式 throw）。Rust 输出必须**逐字同形**。
7. **退出码约定（逐个工具见各节）**：通用 `0=成功`；`2=用法/校验错误`（cheat runner/BP runner 同款）或 `1=用法/致命`（各脚本不一致，须逐工具复刻）；`--dry`/`--list` 成功返回 0；写库工具校验失败/拒写返回非 0（具体码见表 §6.2）。
8. **时间/数值对拍**：JS `Number`/`toFixed`/`Math.round`/`JSON.stringify` 语义由 `richer-core::jsnum` 提供；排序 tie-break 一律按源码（`localeCompare` 仅出现在 UUID 比较点，按码点序固定，见 M2 spec §4.1）；对象键序无关比较仅在“SKIP 判定”时按有序键归一化（`deploy-*` 的 `sortKeys`）。
9. **.gitignore 落点**（迁移对拍不要污染 git）：
   - 跟踪：`scripts/cheat-detection/fixtures.json`、`scripts/cheat-detection/data/**`（`.gitignore` 有 `!scripts/cheat-detection/data/**` 反忽略）、`scripts/buy-point/sets/*.json`（非 `-ticks`）、`scripts/buy-point/data/*.json`、`config/rosters/*.json`。
   - 忽略：`scripts/buy-point/sets/*-ticks/`、仓库根 `data/**`（含 `golden-dog-miss/data`、`data/tick-cache`、`data/offline-cache`）。

### 1.2 Jev v1 / 停用模块耦合统一口径（待 Lead 确认，见 §5 OQ-1）

- 现役策略包 `modules = {factorCheck:'v1', cheatCheck:'v2', actFrontGate:'v2', buyPointCheck:'v2', pointType:'v1'}`；三门的因子代 v2 由 `src/market-analysis/factor-responders.js` 纯函数出结论（CF1/AF3/BPF3），**不调 Jev**。
- `cheat-detection/run.mjs` 与 `buy-point/run.mjs` 的**全量重析路径**仍 `import('src/narrative/analyzer/llm/JevClient.mjs')` + `cheat-questions.mjs` / `buy-point-questions.mjs` 生成观测题答案（D3.5 判定层停产：PASS 恒真、verdict 仅人工裁定展示，Jev 答案用于 `extLevels/activityLevel/dimensions/assessment` 归档与交叉表）。
- Gate 0 已裁定叙事/Jev v1 不迁。**推荐策略**：
  1. Rust CLI 完整迁移所有确定性路径：DB 拉数、锚截窗、`buildSnapshotFromRows/buildCheatState`、`gradeObservation`、`judgeCodeLevels`、`buildObservation` 的 replay（吃已录 `answersRaw`）、fixtures 校验/收录/update-expect、归档、摘要统计；以及 buy-point 的 set 构建/挖掘/快照/FP47 代码因子/结局统计。
  2. 不把 Jev 网络客户端迁进 Rust；不伪造“观测答案”当真实判据（不冒充）。若业务仍需实时 Jev 重析，保留 JS 入口直到 M7，或由 Rust CLI 调用 JS sidecar 并把 `answersRaw` 落到相同 archive schema。
  3. 测试/对拍一律用固定 fixture answers，不联网。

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
--dry                   只组装 state（不烧 Jev）；run 模式仍写 cd-run 存档；--add 不写 fixtures；--experiment 仍写 baseline 存档
--add <addr> --case <CDn> --note "..." [--observe] [--anchor N] [--dry]
--update-expect CD2 --because "CDn 裁定" [--dry]
--experiment <expId> [--settle-ms 4000] [--only-new] [--dry]
```
- 常量：`PULL_LIMIT=3000`；`TICK_COLS` 固定 12 列 `block_time,block_number,log_index,tx_hash,trade_type,bnb_amount,token_amount,price_bnb,price_outlier,trader_address,sender_address,quote_token`。
- **`pullTicksToAnchor(token, n)`**：`wss_price_ticks` where token，ordered `block_number asc, log_index asc`，`.limit(n)`；行数 `< n` **throw fail-loud**（fixture 过期/缺数据宁停不冒充）。
- **`pullFull(token)`**：同序 `.limit(3001)`；`capped = rows.length > 3000`，截前 3000，返回 `{rows,capped,count}`。
- **`loadTokenMeta(token)`**：`wss_events` where `kind='token_create'` and token，`order id asc limit 5`；取首个 `payload && (symbol||name||creator)` 行；返回 `{address,symbol,name,platform,createdAt: payload.blockTimeMs? ISO : hit.block_time, creatorAddress:payload.creator||null, createTxHash: payload.txHash||p.tx_hash||null, totalSupply: payload.totalSupply ?? (platform in {flap,gang} ? 1e9 : null)}`。
- `quoteTokenOf(rowsAsc)`：从尾向前首个非空 `quote_token`（等价取最后一个非空）。
- **`runCase`**：锚截窗（行数=anchor.tickCount）→ meta 合并 quoteToken → `buildSnapshotFromRows(rows, meta, {capped, anchorTickCount:rows.length})` → `buildCheatState(snapshot)` → `judgeCodeLevels(snapshot.derived)` 打印摘要行；`--dry` 返回 `{interp:null,promptChars,state,snapshot,codeLevels}` 不写 prompt；非 dry 调 Jev（30s timeout，label `cheat-regression`）→ `buildObservation(res.answers, obsAnchors(d))` → `interpret`。
- **`OBS_ANCHOR_KEYS`**（`run.mjs:155-175`，单一真相源；加锚只改这里）：`sameBlockHoldPct, equalBandHoldPct, bundleBuyPct, top1HoldSupplyPct, top1HoldCircPct, washPairCount, washPairSellPct, washPairBuyPct, top2HoldSupplyPct, top1Top2HoldSupplyPct, top1Top2FirstBuyGapSec, clusterHoldSupplyPct, t1PlusClusterSupplyPct, posHolderCount, top1Top2HoldCircPct, top3HoldCircPct, [burstMaxGapSec←maxGapSec], burstWaveBuyBnb, burstWaveWallets, noBuySellPct, maxBlockBuyCount, maxBlockBuyPct, maxBlockPreGapSec, sameAmountWalletPct, creatorPeakHoldSupplyPct, sameBlockHoldCircPct, equalBandHoldCircPct, buyerWalletCount, clusterRoundTripPct, clusterRoundTripSellPct, clusterRoundTripBlocks, spikeBuyPctInBurst, spikeHoldPctAll, anchorBuySellRatio, noBuySellVolumePct, insiderSellPct, insiderSellBuyPct, insiderSellWallets, noBuySellWalletsExCreator, noBuySellVolumePctExCreator, exactEqualBlockBuyPct, exactEqualBlockClusterCount, exactEqualBlockMaxWallets, pulseBlockCount, pulseBlockBuyPct, pulseMaxGapBlocks, pumpStablePoints, pumpStableSpanSec, pumpStableR2, pumpStableSlopePctPerMin, pumpRisePerBuyBnb, pumpSellTickCountPct, postStallSpanSec, postStallBuyBnb, postStallBuyerCount, postStallFreshBuyerPct, postStallEqualClusterPct, postStallMaxBlockBuyPct, routerEntryBuyPct`。每个键取 `d[k] ?? null`，缺失/undefined→null。
- **主运行循环**（无 `--list/--add/--experiment/--update-expect`）：
  - targets = `--only` 过滤（缺 caseId exit 2）否则全部 cases。
  - 每案：`runCase` → 非 dry 写 `data/prompts/<caseId>-<version>.txt`（state 全文；`version = CHEAT_QUESTIONS_VERSION`）→ `assertExpectation`（恒空）→ `gradeObservation(interp, {famousLevel:d.famousDominanceLevel??null, famousFollowerTop3Pct:d.famousFollowerTop3Pct??null, famousGroupBuyPct:d.famousGroupBuyPct??null, anchorSellCount:d.sellN})` → 打印 PASS/失败、anchors、G1 grade 与人工 verdict 对照（展示不比对）→ results 记录字段：`{caseId,addr,anchor,questionVersion,gradeRulesVersion,grade,gradeReasons,interp,pass,failures,promptChars,answersRaw,anchors:obsAnchors(d),codeLevels,activity:{ticksPerMin,avgTradeBnb,maxGapSec,idlePct,level,cv,uneven},famous:{holdPct,top1Pct,followerPct,followerTop3Pct,groupBuyPct,dominancePct,level},model}`。
  - 异常 catch：`failed++`，results 推 `{caseId,addr,anchor,questionVersion,error,pass:false}`。
  - 写 `data/cd-run-<ISO ts with : .→->.json`：`{ranAt,questionVersion,dry,results}`（结果非空才写；dry 也写）。
  - 尾部统计：G1 分级对照（`expect.verdict` 为真值；`strongbacked` 单列不进三值一致率；打印 agree/total、分歧列表、grade 分布）；FP47 影子交叉表（`wash_pair`、`insider_supply_sell`：Jev `interp.extLevels[key]` vs `codeLevels[wb|ins].bucket`，一致率+档分布）。
  - 退出：`!dry && (failed || !results.length)` → exit 1；否则 0。`parseArgs` 未知/缺 case exit 2；顶层 catch exit 1。
- **`--list`**：只读 fixtures，打印 `作弊盘回归集共 N 票：` 与每案 `caseId symbol @anchor[+] expect 摘要 [observe] note.slice(0,40)`；exit 0。
- **`--add`**：
  - 必须 `--case` 且 `--note`；addr lower；caseId 已存在 exit 2；`pullFull` 0 行 exit 2；anchorN = 显式 `--anchor` 正整数否则 rows.length；`addr#anchorN` 已收录 exit 2。
  - 窗口 = `rows.slice(0,anchorN)`；`capped = fullCapped && anchorN===rows.length`；snapshot→state→Jev（label `cheat-regression-add`）→interpret→`buildCase`。
  - 打印生成 case JSON 供人工复核；校验 nextDoc；`--dry` 不写；否则 `writeFixturesSafely`（tmp+rename，打印路径）。exit 0。
- **`--update-expect`**：
  - 必须 `--because`；每个 id 必须存在（exit 2）；通过 `latestArchivedInterp(caseId)` 从 `data/` 最新 `cd-run-*`/`cd-baseline-*` 存档（文件名内嵌 ISO 时戳排序，倒序）找 `r.caseId===id || r.addr===addr` 且 `r.interp && !r.error`；找不到 exit 1（提示先跑 `--only`）；`updateExpect`；`--dry` 不写，否则 tmp+rename 写 fixtures。
- **`--experiment <expId>` 基线**（全部有成功买入的 token）：
  - `fetchFirstBuys`：`trades` select `token_address,token_symbol,created_at` where exp, `trade_direction='buy'`, `success=true`, order `created_at asc`, **limit 1000（无分页，源码上限）**；Map 首见→`{addr,symbol,firstBuyAt}`，无 addr/created_at 跳过；无目标 exit 1。
  - settleMs = `--settle-ms` finite ≥0 否则 4000；`--only-new` 按 addr 跳过已收录（不拉 ticks 不烧 Jev）；差集空 → 打印并返回 0。
  - 逐票：`pullFull(addr)`；无行跳过；`anchorAt=firstBuyAt+settleMs`；`rawAnchor=anchorCountAt(rows,anchorAt)`；<1 跳过；`capped=fullCapped && rawAnchor>PULL_LIMIT`；`anchorN=min(rawAnchor,PULL_LIMIT)`；window=rows.slice(0,anchorN)；meta/snapshot/state；`window.length<8` → results 推 `{...base,minTicksSkipped:true}` 不调 Jev；dry → `{...base,dry:true}`；非 dry 调 Jev（label `cheat-experiment-baseline`）→ results 含 `interp,promptChars,answersRaw,anchors,activity,model`；已收录 addr 跳过收录但完成重析打印；新案：`caseId=CD<nextId>`（`max 现有数字+1`），note 固定模板，`buildCase`，加入 newCases。
  - 逐票 catch：`hadError=true`，results 推 `{addr,symbol,error}`。
  - 始终写 `data/cd-baseline-<exp前8>-<ts>.json`：`{ranAt,experimentId,settleMs,questionVersion,dry,results}`。
  - 打印活跃度档分布（`r.error→error`; `r.interp.activityLevel.bucket`; `r.minTicksSkipped→skipped_minTicks`; 否则 `dry`）、捆绑主导度档分布、存档路径；非 dry 且有 newCases 时校验并写回 fixtures（校验失败 exit 1；打印 CD 范围）。`hadError` → exit 1。
- `digestOf(d)`（`--experiment` 存档 base.digest，字段固定）：`totalBuyBnb,totalSellBnb,buyN,sellN,walletCount,top1BuyPct,top2BuyPct,routerPct,unresolvedSenderTickCount,churn60sWalletCount,sameBlockClusterCount,equalClusterCount,sameBlockHoldPct,equalBandHoldPct,top1HoldSupplyPct,top1HoldCircPct,ticksPerMin,avgTradeBnb,maxGapSec,idlePct,activityLevel,activityCv,activityUneven,famousHoldPct,famousTop1Pct,famousFollowerPct,famousDominancePct,famousDominanceLevel, spike:{preGapSec,clusterN,clusterBuyBnb,buyBnb,buyN,wallets,fromDt,toDt,posPct,buyPctInBurst,posNetBnb,holdPctAll}|null, priceArc`。

#### 2.1.5 replay.mjs
- 参数解析为 `--k v` 成对，非 `--` 开头 exit 2（必须偶数参数）；支持 `--archive <file>`（否则 `data/` 最新 `cd-run-*.json` 按字典序尾；无存档 exit 2）、`--show <CDn>`。
- 读 fixtures 校验失败 exit 2；`byId=cases`。
- 对 archive.results：跳过无 case/error/minTicksSkipped/dry；无 `answersRaw` 计数 `noAnswers` 跳过；`buildObservation(r.answersRaw, r.anchors ?? null)`（异常记 `obsError` 行，不中断）。
- 输出（纯 stdout，不写文件）：现象档位×人工裁定类分布（`cheat/unhealthy/healthy`；`PHENOMENON_IDS` + `EXT_PHENOMENON_IDS`；sbw 用 `STALL_BURST_LEVELS`，其余 `LEVEL_ORDER` keys；域外值单列）；活跃度档分布（`ACTIVITY_LEVELS` + null）；捆绑主导度档分布（`BUNDLED_LEVELS`+null）；持仓占比锚分布（`sameBlockHoldPct` / `equalBandHoldPct` 的 med/q25/q75/null）；`obsError` 清单；`--show` 明细（找不到 exit 2）。
- 退出 0；参数/存档缺失 2；顶层异常?（未 catch，Node 非 0）。

#### 2.1.6 边界/反例/测试锚
- `test/_test_cheat_detection_lib.cjs`（3242 行，零 DB）：ZERODAY CD1 真实 66 tick fixture 与 derived 全键精确值；`buildSnapshotFromRows/computeDerived/aggregateWallets/walletOf/isRouterWallet`；router 伪钱包剔除（GMGN router 地址 `0x1de460...` / `0x9689...`）、unresolved 证据洞、outlier 双口径、尘额等额簇不入桶、churn 60s 边界、dt 基准退化、截断/硬帽；`buildCheatState` 分区/20k 预算/截断；`buildObservation` D3.5 观测记录与桶域/容缺/未知桶 throw；事故反证（如断流 780s 重启段三波）。
- `test/_test_cheat_shadow_judge.cjs`：FP47 `judgeCodeLevels` 的 `wash_pair`/`insider_supply_sell` 档位线、null 容缺、单钱包豁免、网络资格（门侧零消费，纯对拍口径）。
- `test/_test_cheat_detection_service.cjs` Z 段 / `_test_cheat_grade.cjs` / `_test_cheat_mem_pull_ticks.cjs` 等为 service/grade 本体测试（归 M3 analysis）。
- 对拍 fixture 建议 id：`tools.cheat_fixtures_validate`（正反 schema 全分支）、`tools.cheat_anchor_count`、`tools.cheat_run_dry`（66 tick + 合成 capped/不足锚）、`tools.cheat_obs_anchors`（全键映射）、`tools.cheat_replay`（旧档缺 answers、sbw 断代）、`tools.cheat_update_expect`。
- 迁移归属：`lib.mjs` 纯函数 → `richer-analysis::cheat_regression_lib`（或 `richer-cli` 纯模块）；`run/replay` 编排 → `richer-cli` 子命令；Jev 调用按 §1.2 边界处理（`--dry` + `--answers` 重放优先）。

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
- 实验集：显式 exps：`experiments` select id,name,created_at `.in('id',ids)`（无分页），缺 id exit 2；否则 `trading_mode='live'` order created_at desc limit N；结果按 created_at 升序排序。
- 点位源：
  - `fetchAllPaged(table,select,filters,limitExp,label)`：`.order(created_at asc).order(id asc).range(from,from+999)` + 逐 `.eq`；每页满 1000 继续；`rows.length > limitExp` 打印并 exit 1。
  - trades 源：`trades` select `id,token_address,input_currency,input_amount,output_amount,executed_at,created_at,signal_id` where exp + `trade_direction='buy'` + `success=true` → `buildTradePoints`（注意未选 `token_symbol` → 结果 token_symbol 恒 null）。
  - signals 源：`strategy_signals` select `id,token_address,token_symbol,created_at,metadata` where exp + `signal_type='BUY'` → `{...,signalInfo:{price: typeof md.price==='number'?md.price:null, strategyName:md.strategyName||null}}`。
  - `--exclude-legs` 过滤后打印 before→after。
  - `--tick-time-from-meta`（仅 trades）：批查 `strategy_signals` 100/批 select id,metadata；`tokenCreateTime` 支持 number（Unix 秒×1000）或 ISO string；`anchors = md.buyPoint?.anchors`；若 createMs finite 且 `anchors.tokenAgeSec` finite → `anchorTimeIso = new Date(createMs + age*1000).toISOString()`（patched++）；无 signalId → 用 created_at（noSig++）；否则 fallback created_at（fallback++）；`anchorTickHint = anchors.actTickCount` 若为非负整数（hint++）；打印统计行。
- **cheat 剔除**（除非 `--keep-cheat`）：`loadCheatGrades(tokens)` 按 25 token/批查 `cheat_detection` select token_address,analyzed_at,snapshot_digest where is_valid=true and token in batch order analyzed_at desc limit 1000；`snapshot_digest.grade` 非空；同一 token 首见为最新；批满 1000 打 warn（可能截断旧行）；`filterByCheatGrades` 剔 `cheat|unhealthy`（healthy/无判定放行）；`--keep-cheat` 保留全部但仍打 grade 图；`--dedupe-sec >0` 时 `dedupeBuySignals`（默认 trades 0 不去重；signals 60）。
- ladder 源：`--legs-lib !== 'none'` 时 `loadLadderLegs(name)`：`strategy_library` select id,name,version,legs `.eq('name',name).maybeSingle()`（**只按 name**；无条目 throw）；腿映射 `{id: l.id || 't'+priority, priority: finite?Number(l.priority):idx, condition: l.condition (缺 throw), description: l.description||null}`。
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
- 写存档 `data/bp-run-<ts>.json`（results 非空才写）：`{ranAt,setName,questionVersion,dry,results}`。
- 尾部：FP47 交叉表（`codeFactors` 命中行：md 非豁免命中数、crash 命中数、误伤面=Jev entry_shape 非拒桶或 dry）；`综合判定分布`（good/neutral/poor/insufficient）与各桶 × 前向收益（60/300/900 的 maxRisePct/lastPct 均值/中位、episode pnl 均值与胜负）——输出文案须逐字复刻用于测试夹具。
- 退出：`!dry && (failed || !results.length)` → 1；否则 0；顶层 catch 1。
- 测试锚：`_test_buy_point_lib.cjs` 覆盖 snapshot/state/mapper（E 段容错双轨/纯透传/未知桶 throw）；`judgeMaliciousDump/judgeCrashNumeric` 归 `factor-pre-buy-check` 测试（`_test_factor_responders`/相关）；无 run.mjs 专属单测；Jev 边界见 §1.2。

#### 2.2.5 `build-set-signals.cjs`（126 行，182 跑）
- CLI：`--set <name>` 必填否则 exit 1。读 `sets/<name>.json` 与 `sets/<name>-ticks/<token>.json`。
- 查询：`expIds` 为 set 中非空 `experimentId`；`tokens` 为 set 中 `tokenAddress.lower` 去重。每个 exp：先 `strategy_signals` `select id,{count:'exact'}` where `experiment_id` + `signal_type='BUY'` limit 1；total > `LIMIT=4000` → 打印并 exit 1；再 `.select('id,created_at,signal_type,token_address,metadata').eq(exp).eq(signal_type, BUY).order('id',{ascending:true}).range(off,off+999)` 分页拉全；内存按 token lower 分组。注意错误处理：查询 error 只 `console.error` 而非 throw（数据可能缺）；print `exp ... BUY 信号行 got / total`。
- 每 token：无信号或 ticks 文件缺 → warn/跳过；`base`=首行 `price_bnb && !price_outlier`；信号按 `created_at` 升序；`idx`=ticks 行中最后一个 `block_time <= signal.created_at` 的索引（`idx<0` 跳过）；`priceBnb`=从 idx 往前首个非 outlier 且 price_bnb 非零价；`legShort(legId)`：`/^buy_\d+_(\d+)$/` → `t<priority>` 否则原值/null；`fwdOf` 对 `[60,300,900]`：从 `idx+1` 起行满足 `block_time <= sc + w*1000` 的非 outlier 价：`mx/last`；`pct=(p===null||!px)?null:Math.round((p/px-1)*1000)/10`；输出 `fwd[String(w)]={mx,last}`。
- 每条信号标记：`{at,legId,leg,triggerNo,tickNo:idx+1,totalTicks:rows.length,priceBnb,vsFirstPct:(px&&base)?Math.round((px/base-1)*1000)/10:null,exec:m.execution_status||null,reason:m.execution_reason||(m.signalGate&&m.signalGate.reason)||null,fwd}`（无 signalGate → legId/leg/triggerNo null）。
- 输出 `sets/<name>-signals.json`（非原子）：`{setName,builtAt,generatedBy:'build-set-signals.cjs',marks:{token:[...]}}`；打印输出路径/带标记 token 数/总标记数；exit 0；catch exit 1。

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
- **profiles** `fetchProfiles(addresses)`：`token_profiles` select `token_address,category,peak_mcap_usd,max_change_percent,final_change_percent,classifier_version`，200/批 `.in`；map by address。组装 `profiles`：`{address,symbol: t.token_symbol || (p.symbol||''), status:t.status??null, platform:t.platform??p.platform??null, category:p.category??null, max_change_percent:..., final_change_percent:..., peak_mcap_usd:...}`（注意 token_profiles select 无 symbol，所以窗口模式 symbol 空字符串，后面用 create payload 补）。
- **圈金狗** `candidateGolden = selectGoldenDogs(profiles,{minGain,excludeCategories:EXCLUDE})`；`fetchTokenCreates`（wss_events kind=token_create token in batch 200，order block_time asc，首个 per token）与 `fetchGraduations`（kind=graduation 同法）；对每候选：`createBlock=create.payload?.blockNumber`，`graduationBlock=grad.payload?.blockNumber`；span finite? 差:null；`isFastGraduation(...)` → `fastGraduationExcluded`（附加 graduationBlock/createBlock/blocksToGraduation/excludeReason:'fast_graduation'），否则进 `goldenDogs`。打印列表/剔除列表。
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
  - `DRY`：不写文件，打印 `[dry-run] 未写文件；输出目录 = <data/ts>`、summary；返回 `partialFail?2:0`。
  - 非 dry：`mkdir data/<ts>`；写 `excluded-fast-graduation.json`、`golden-dogs.json`（report）、`golden-dogs.csv`（`CSV_COLUMNS` 12 列：地址/代号/最高涨幅%/最终涨幅%/分类/峰值市值USD/漏买分桶/主拒门/信号数/该买腿/该买类型/该买时刻）、`report.md`（`buildReportMarkdown`：模式/包/圈金狗规则/快出内盘剔除/生成时间/逐只分桶/主拒门/该买腿/首个被拦信号门行三元组 `hit||blocked` 用 fmtGateRow/深挖失败）；打印输出目录与 summary（分桶计数按 `bucket·sub` 聚合排序；D4 重点 review 列表）；返回 `partialFail?2:0`。
- 退出：usage/互斥 exit 1；顶层 FATAL exit 1；部分深挖失败 exit 2；正常 0。
- 测试锚：纯函数 `_test_golden_dog_miss.cjs`；`mineLadderPoints` 由 `_test_buy_point_lib.cjs` L 锁定；run.mjs 无专属单测。对拍 fixture 建议 `tools.golden_dog_selection`、`tools.golden_dog_buckets`、`tools.golden_dog_deep_replay`（FA 重放）、`tools.golden_dog_csv_report`。

---

### 2.4 T4 未知因子扫描：`scripts/scan-unknown-factor-conditions.cjs`

- 用途：在未知因子 fail-fast 上线前/例行扫描存量 `experiments` 与 `strategy_library`，输出重启/更新会被拒启/拒存的清单。
- 环境：`dotenv` 绝对路径；`dbManager.getClient()`；只读（不写库/文件）。
- 查询：`experiments` select `id,experiment_name,status,config`（全表无分页）；`strategy_library` select `id,name,version,definition`（全表无分页）。
- 校验集（与 `StrategyEngine.loadStrategies` / `StrategyLibraryService.validateLegs` 同口径）：
  - `FA = getAvailableFactorIds()`（`src/trading-engine/core/FactorBuilder.js`：硬编码基础键 ∪ `new FourMemeFactorAggregator({}).getFactorKeys()`；本机探针 490 个）；`PB = new Set(PreBuyCheckService.getConditionFactorKeys())`（本机探针 82 个；通过空壳捕获 `_buildKnownFactorContext` 的 82 键）；`GM = new Set(GmgnRiskCheckService.getConditionFactorKeys())`（本机探针 28 个 = `GMGN_CONDITION_FACTOR_KEYS`）。
  - 字段→集合：`condition,narrativeCallCondition,narrativePrefetchCondition,narrativeTriggerCondition,cheatCheckCondition` → FA；`preBuyCheckCondition,repeatBuyCheckCondition` → PB；`gmgnCheckCondition` → GM。空/非字符串跳过。
  - 固定键清单见附录 A（因 legacy PreBuy/GMGN 服务不迁，Rust 扫描器必须把这两组键保持为静态常量以维持对旧存量实验的等价判定）。
- 校验逻辑 `checkLeg(scope,leg)`：`ev.parseCondition(raw)` + `ev.validateCondition(ast, ids)`；invalid → finding `${scope} ${field}: ${errors.join('; ')}`；语法 throw → `${scope} ${field} 语法错误: ...`。另：同腿 `narrativeTriggerCondition` 与 `narrativeCallCondition` 同时非空（`String(x||'').trim()!==''`）→ finding（互斥，更新将被 400/重启拒）。
- 扫描范围：
  - 实验：若 `exp.config?.strategyId` 在场 → 在 `packById` 找包；缺包 → finding `实验[name] strategyId=... 在 strategy_library 无对应策略包（重启将被拒）`；有包 → `scanPackLegs(实验[name]→包[pack.name], pack)`（扫描 definition 的 `buyLegs`/`sellLegs` 双侧）；**注意**：后面又对 `packs` 全量调用 `scanPackLegs(库[lib.name], lib)`，因此被实验引用的坏包会出现重复 finding（源码现状，逐字保留）。
  - 旧形状实验（无 strategyId）：`exp.config?.strategiesConfig || {}` 的 `buyStrategies`/`sellStrategies` 双腿扫描 + 互斥 finding（文案带 `T202 后属旧形状，重启将被拒`）。
- 输出：`experiments: N 行`、`strategy_library: M 策略包`、`════════ 扫描结果 ════════`；无 finding → `✓ 全部条件字段干净——未知因子 fail-fast 上线零拒启风险` exit 0；有 → 每行 `✗ ...`，末尾 `共 N 处未知因子/语法问题（上述实验重启将被拒，库条目更新将被 400）` exit 1。
- 异常：顶层 catch `FATAL ...` exit 1。
- 测试锚：无专属 CLI 单测；关联 `test/_test_unknown_factor_reject.cjs`（A validateCondition 矩阵 / B loadStrategies fail-fast / C preBuy 键集真相源 / D validateLegs 入库防线）与 `_test_strategy_pack.cjs`、`_test_strategy_library_validate_legs.cjs`。Rust 建议抽公共 `validate_condition_fields` 供 scanner/StrategyEngine/validateLegs 三处共用并 fixture `tools.scan_unknown_factors`。
- 迁移归属：`richer-cli` 子命令 + `richer-analysis::validation`（依赖 `richer-strategy::ConditionEvaluator` + `richer-fa` 键集）。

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
**slim tick 形状**：`{ts(ms), isBuy, bnbAmount, priceBnb>0, priceUsd|null, traderAddress?, blockNumber|null, priceReliable, logIndex?}`；`_priceUsable(tk) = tk.priceReliable && (Number(tk.bnbAmount)||0) >= 0.002 && Number(tk.priceBnb) > 0`。
**`mapDbTickRow(t)`**：缺 `token_address` 或 `trader_address` 或 `block_time` 不可解析 → null；`{ts:Date.parse(block_time), isBuy:String(trade_type).toLowerCase()==='buy', bnbAmount:+bnb_amount||0, priceBnb:px>0?px:0, priceUsd:t.price_usd!=null?+t.price_usd:null, traderAddress, blockNumber:t.block_number!=null?Number:0, priceReliable: !price_outlier && px>0 && bnb>=0.001, logIndex:t.log_index!=null?Number:null}`。（`MAP_DUST_BNB=0.001` 与分类器 `MIN_PRICE_UPDATE_BNB=0.002` 两级尘门）。
**`findFlashCrashPeriod(ticks,{peakTimeMs=null})`**：仅可用价点；`suffixMax[k]=max(p[k..])`；对每个 j（`pts[j].t >= peakTimeMs` 才可作谷底），滑动窗 `(t_j-8000, t_j]` 内最高价 `windowMax`（单调递减双端队列，O(n)）与窗口外紧邻继承价 `inherit = left>0 ? pts[left-1].p : 0`；`high=max(inherit,windowMax)`；若 `(pj-high)/high*100 <= -50` 且 `suffixMax[j+1] <= 1.3*pj` → 返回 `{peakTime: 最高价来源点时间, peakPrice, floorTime:tj, floorPrice:pj}`（优先 inherit 来源）；否则 null。`hasFlashCrash` 为其非 null。
**`_computeBlockDrops(ticks,flashCrashPeriod)`**：窗口 `[peakTime-3000, floorTime+10000]` 内可用价 tick 按 `blockNumber` 分组（Map 数字键防字符串坑）首价/末价；drop%=(last-first)/first*100；按 drop 升序；无段/无窗 tick → []。`computeMaxBlockDropPct` 取 `drops[0]?.drop ?? 0`。
**`computeViolentCrashBlocks`**：`_topViolentBlocks(drops)` = 前 `TOP_K=2` 且 `drop <= -30` 的 blockNumber[]（number）。
**`findBlockDump(ticks,{maxBlocks=2,dropThreshold=-30})`**：过滤可用价且 `blockNumber!=null` 的索引；按 `(blockNumber, logIndex(仅两侧都有时), ts)` 稳定排序；逐块记末 tick `lastTs/lastPx`；对每个 i≥1（prev=blocks[i-1]）：窗口从 block i 起，连续块号（`blocks[end+1].bn === blocks[end].bn+1`）最多 maxBlocks 个；`dropPct=(blocks[end].lastPx/prev.lastPx - 1)*100`；`<= dropThreshold` 返回 `{peakTime:prev.lastTs, peakPrice:prev.lastPx, floorTime:blocks[end].lastTs, floorPrice:blocks[end].lastPx, blocks:end-i+1, dropPct}`；无 → null。**不看回弹、不限制在最高价后**。
**`computeTickMetrics(ticks,totalSupply=0)`**：遍历 slim ticks（调用方保证 ts 升序）：uniqueTraders（traderAddress 非空）；对可用价 tick：首可用价 `firstUsablePriceBnb`；`highestPriceBnb/Usd` 同 tick 更新；`lastPriceBnb`；`FIRST_WINDOW_MS=9000` 后：`afterFirst9sReliableCount++`、runningMin、`afterFirst9sPeakPrice` 更新时锁 `beforeFirst9sPeakMin=runningMin`；另计 `buyCount/totalBuyBnb/sellCount/totalSellBnb`（**所有带 bnbAmount 的 tick 都计入，不滤尘/不滤 outlier**，isBuy 由字段决定）；输出：`highestPriceBnb, highestPriceUsd, peakIdx, peakTimeSeconds=(ticks[peakIdx].ts-firstTime)/1000, firstTickTime, lastTickTime, lastPriceBnb, uniqueTraders, totalBuyBnb, totalSellBnb, buyCount, sellCount, tickCount, ageSeconds, drawdownFromHighestPct=(last-highest)/highest*100 或 0, maxMarketCap=highestPriceUsd*(totalSupply>0?totalSupply:0), priceChangePct（首行 priceBnb→末价）, firstUsablePriceBnb, maxChangePercent=(highest-firstUsable)/firstUsable*100（firstUsable=0→null）, finalChangePercent 同式, beforePeakMaxMinRatio = afterFirst9sReliableCount>=2 && beforeFirst9sPeakMin>0 && finite ? afterFirst9sPeakPrice/beforeFirst9sPeakMin : null`。空 ticks 不调用（`ticks[peakIdx]`）。
**`isGraduationDump(metrics,config)`**：`maxMarketCap > gradMinMc(25000) && tickCount < gradMaxTicks(50) && !hasFlashCrash && drawdownFromHighestPct >= gradMinDd(-6)`。**`isPumpAndDump`**：先 graduation 分支；否则 `peakTimeSeconds <= 15` 且 `abs(drawdownFromHighestPct) >= 60` 且 `maxMarketCap >= 9000`。
**`classifyFromMetrics(metrics,config={},options={})` 判定优先级（先到先返）**：
1. `metrics.blockDump && maxMarketCap >= washMinMcap(4000)` → **wash**（reason `blockDump(...)`；必须先于 high_mcap_wash）；
2. `hasFlashCrash && maxMarketCap >= 15000 && beforePeakMaxMinRatio != null && >= 2.2 && (maxBlockDropPct ?? 0) > -40` → **high_mcap_wash**（中性）；
3. `hasFlashCrash && maxMarketCap >= 4000` → **wash**；
4. `isPumpAndDump` → **pump_dump**；
5. `maxMarketCap >= 15000` → **high_mcap**；
6. `maxMarketCap >= 8000`：若 `< 9000 && peakTimeSeconds <= 15` → **normal**，否则 **quality**；
7. `maxMarketCap < 6000` → **low_quality**；
8. 否则 **normal**。
（阈值全部可用 `config` 覆盖；`diagnostic:true` 时返回 reason 文案须逐字复刻。）
**`classifyToken(ticks,config={},options={})`**：
- `totalSupply=Number(config.totalSupply)||0`；`diagnostic=options.diagnostic===true`。
- `ticks.length < MIN_TICKS(10)` → `low_activity`：`maxMarketCap:0, classInfo:null, flashCrashPeriod:null, blockDump:null, violentCrashBlocks:[], firstTickTime:ticks[0]?.ts ?? null, lastTickTime:ticks[last]?.ts ?? null, maxChangePercent/finalChangePercent` 来自 `ticks.length ? computeTickMetrics : null`（空则 null），reason `low_activity: ticks=${n} < MIN_TICKS=10`（diagnostic）；仍需返回 `reason` 键（非 diagnostic 时 undefined）。
- ≥MIN_TICKS：`metrics=computeTickMetrics`；`peakTimeMs=ticks[peakIdx].ts`；`flashCrashPeriod=findFlashCrashPeriod(ticks,{peakTimeMs})`；`metrics.hasFlashCrash=!!flashCrashPeriod`；`blockDump=findBlockDump(ticks)`；`crashPeriod=flashCrashPeriod||blockDump`；`blockDrops=_computeBlockDrops(ticks,crashPeriod)`；`metrics.violentCrashBlocks=_topViolentBlocks(blockDrops)`；`metrics.maxBlockDropPct=blockDrops[0]?.drop ?? 0`；`classifyFromMetrics`；返回 `{category,maxMarketCap:metrics.maxMarketCap,classInfo:{...12字段},reason,flashCrashPeriod:crashPeriod||null,blockDump:metrics.blockDump||null,violentCrashBlocks:metrics.violentCrashBlocks||[],firstTickTime,lastTickTime,maxChangePercent,finalChangePercent}`。
**`computeFirstIdleVisibleAt(ticks,cfg={})`**：
- `minTicks=cfg.minTicks||10`；`idleMs=(cfg.idleSeconds||60)*1000`；`bigIdleMs=(cfg.bigIdleSeconds||600)*1000`；`BIG_BNB=cfg.bigTickBnb ?? 0.05`；构造 `[ts, bnb>=BIG_BNB]`（ts==null 跳过）；`pts.length < minTicks → null`；按 ts 升序稳定排序。
- 触发1 idle：从 i=1 扫描，`i>=minTicks && pts[i].ts - pts[i-1].ts >= idleMs` → `vis1=pts[i-1].ts+idleMs`（首个）；break。
- 触发2 bigIdle：遍历大额 tick i：`fireAt=pts[i].ts+bigIdleMs`；若下一个大额 tick（k>i 且 k<len 且 pts[k][0] < fireAt）→ continue（被下一个大额打破）；否则推进见证指针 j 到 `pts[j].ts >= fireAt`；若 j>=len → break；若 `j+1 >= minTicks` → `vis2=fireAt` break。
- 两者较早在前者；均 null → null（调用方回退 classified_at，保守）。
**停用模块耦合**：该文件为零 require 纯模块，无 narrative/gmgn/DB/网络；与在线 OPB（不迁）共用的唯一关系是 `mapDbTickRow`/`classifyFromMetrics` 同源口径——迁移后离线路径单独使用，须保持 bit 相同。
**测试锚**：`test/_test_build_token_profiles.cjs` C 段（分类器经输出行锁）、`_test_wallet_profile_builder.cjs` 间接；分类器无独立单测文件（历史靠 OPB/脚本回归）。Rust 必须补纯函数 fixture：`tools.token_classifier`（逐函数/全阈值边界/诊断 reason/块砸盘/闪崩/IDOL 可见时刻）。

#### 2.5.2 `build-token-profiles.cjs`（315 行）
- **CLI**：`--experiment <id>`、`--days <N>`（可同时给，取并集；至少给一个否则 exit 1 打印提示）、`--resume <file>`；未知参数 exit 1；`days != null && !(finite && >0)` exit 1。导出 `main({argv,chunkTokens})`、`tokenCreateKeysetFilter`、`forEachTokenCreatePage`、`universeFingerprint`、`readResumeFile`、`CHUNK_TOKENS_DEFAULT=2000`（单测 require 时 `require.main !== module` 不执行；错误时 `main().catch` 打印 `FATAL message stack` exit 1）。
- **全集**：
  - `--experiment`：查 `experiments` select id,config where id `.single()`（不存在 exit 1）；config 若是字符串先 `JSON.parse`；`srcId=(cfg.backtest?.sourceExperimentId)||expId`；打印 `实验 <前8> → 代币源实验 <前8>`。分页 `experiment_tokens` select `token_address, raw_api_data, created_at` where exp，`order created_at asc, token_address asc`，`range(off, off+999)`；遍历按顺序 `meta.set(token_address, Number(raw_api_data?.totalSupply) 若 finite>0 否则 0)`（同 token 多行后见覆盖）；打印 `--experiment token ${meta.size}`。
  - `--days`：查 `wss_price_ticks` select id,block_time `order id desc limit 1`；`latestMs=Date.parse(latest[0].block_time)`；`sinceMs=latestMs-days*86400000`；加载 `FLAP_TOTAL_SUPPLY`（1e9）与 `GANG_TOTAL_SUPPLY`（1e9）常量；`forEachTokenCreatePage({sinceMs,untilMs:latestMs}, onPage)`：按天切片（`slices=max(1,ceil((until-since)/86400000))`；末片上界 `untilMs+1` 开区间）；每片 `wss_events` select `token_address,platform,payload,block_time` where `kind='token_create'`，`.gte(block_time, fromIso).lt(block_time, toIso)`，`order block_time asc, token_address asc`，`.limit(1000)`；非首页加 `.or(tokenCreateKeysetFilter(cursor))`（`block_time.gt.<bt>,and(block_time.eq.<bt>,token_address.gt.<addr>)`）；`data.length<1000` 结束；下一页 cursor=最后行 `{bt:block_time,addr:token_address}`。onPage：`supply = platform==='flap' ? FLAP : platform==='gang' ? GANG : Number(payload?.totalSupply)`；`if (!meta.has(addr)) meta.set(addr, finite(supply)>0?supply:0); n++`（先见优先，不覆盖 experiment）。打印 `--days N：自最新 ticks <bt> 回溯至 <sinceIso>，新建 token n`。
  - `tokenList=[...meta.keys()].sort((a,b)=>a<b?-1:a>b?1:0)`（按地址码点升序，供块界可复现）；**协议行** `console.log(`token 全集 ${tokenList.length}`)`（无后缀）。
- **续跑文件**（`--resume <file>`）：`fingerprint = '# universe=<len> first=<tokenList[0]||''> last=<tokenList[last]||''> chunk=<chunkTokens> classifier=<CLASSIFIER_VERSION>'`；`readResumeFile(file,fp)`：不存在返回空 set；存在则读行：首个 `#` 行必须与 fp **完全相等**（否则 throw 指纹不符拒绝），其余行须 `/^\d+$/`（否则 throw 格式非法）；无首行 throw；返回 done Set；主流程若文件不存在先写 `fp+'\n'`；`done.size` 时打印 `[续跑] ... 已完成 N 块，跳过`。
- **流式分块**：`chunkCount=ceil(tokenList.length/chunkTokens)`；按块 c：跳过 done；`part=tokenList.slice(c*chunk,(c+1)*chunk)`；`slimByTok=Map`；每批 100 token（TICK_BATCH=100）查 `wss_price_ticks` select `token_address,trader_address,trade_type,block_time,block_number,log_index,bnb_amount,price_bnb,price_usd,price_outlier` `.in('token_address',batch).order('block_time',{ascending:true}).range(off, off+999)`（TICK_PAGE=1000，逐页直到 <1000）；逐行 `mapDbTickRow(t)` 有效则 push 到 `slimByTok.get(token_address)`；查询 error throw `ticks 查询失败: ...`。
  - 每 token 数组排序：`ts asc, blockNumber asc, (logIndex ?? 0) asc`（**链上真序**）。
  - 分类：`nowIso=new Date().toISOString()`；有 tick 的：`r=classifyToken(ticks,{totalSupply:meta.get(addr)||0},{diagnostic:true})`；`visMs=computeFirstIdleVisibleAt(ticks)`；`dist[r.category]++`；`buildProfileRow(addr,r,visMs,nowIso)`；无 tick 的（part 中不在 slimByTok）：`dist.low_activity++`；`buildNoTickRow(addr,nowIso)`。
  - `buildProfileRow` 字段：`{token_address:addr, category:r.category, source:'offline', classifier_version:CLASSIFIER_VERSION, classified_at:nowIso, category_visible_at: visMs!=null?ISO(visMs):nowIso, peak_mcap_usd:r.maxMarketCap||0, max_change_percent:r.maxChangePercent??null, final_change_percent:r.finalChangePercent??null, profile:{version:1, category, source:'offline', classified_at, classifier_version, max_market_cap_usd:r.maxMarketCap||0, max_change_percent, final_change_percent, class_info:r.classInfo, config_snapshot:{qualityMarketCapThreshold:8000}, reason:r.reason||null, category_visible_at, flash_crash_period:r.flashCrashPeriod||null, block_dump:r.blockDump||null, violent_crash_blocks:r.violentCrashBlocks||[], first_tick_time:r.firstTickTime?ISO:null, last_tick_time:r.lastTickTime?ISO:null, conflict:null}}`。
  - `buildNoTickRow`：以上同形，category/source 等 `low_activity`，`peak_mcap_usd:0`，`class_info:null`，`reason:'low_activity: 无 ticks'`，`flash_crash_period:null, block_dump:null, violent_crash_blocks:[]`，first/last null，`config_snapshot` 省略（注意源码无该键）——迁移逐键对齐。
  - upsert：`token_profiles` upsert rows 每 100 行一批 `{onConflict:'token_address'}`；error throw `token_profiles 写入失败: ...`；**全部批成功后才** `appendFileSync(resumeFile, `${c}\n`)`（半途失败整块重做，幂等）。
  - 进度行：`[进度] 块 <doneChunks>/<chunkCount-done.size>（累计 token <min((c+1)*chunk, len)>/<len>）ticks <totalTicks> 已写 <written>（<el>s[，均 <x.x>s/块]）`（doneChunks=c+1-已完成≤c 的块数）。
- **收尾输出（协议行）**：`ticks ${totalTicks} / ${tokensWithTicks} token（${fetchMs}ms）`；`写入 token_profiles ${written} 行（source=offline, ${CLASSIFIER_VERSION}）`；`── 分类分布 ──`；分类分布行 `  ${cat.padEnd(16)} ${String(n).padStart(4)}`（按 n 降序）。
- 退出：成功（含空全集）0；参数/实验缺失 throw 走 catch exit 1；查询/写库 throw exit 1。
- 性能/批量：`--days` 大窗须 `NODE_OPTIONS=--max-old-space-size=8192`；单块 2000 token 内存 = 该块全部 slim ticks + 分类结果（块完成即释放）；`TICK_BATCH=100` 地址 `.in`；`TICK_PAGE=1000`；`CREATE_PAGE=1000`；`UPSERT_BATCH=100`；查询失败即抛（不吞）。
- 测试锚：`test/_test_build_token_profiles.cjs`（488 行，内存迷你 PostgREST 桩；A `tokenCreateKeysetFilter`；B `--days` 按天切片 45 片+同秒行组 1205 行跨页不漏、窗闭区间、发行量三口径；C 分块流式 2000/7/1 三跑 upsert 逐键相同、重票 2500 tick 多页、输出协议行经 `parseTokenProfileRun` 解析；D `--experiment` 源解析/多页/同 token 多行/涨幅基数 totalSupply；E 断点续跑中途失败块不记、resume 零重查、upsert 第二批失败整块重做；F 续跑指纹不符/缺头/非法行拒跑零写）。
- 输出协议解析锚：`scripts/daily-model-update/lib/parse.js` `parseTokenProfileRun` 正则（与 `test/_test_daily_parse_summary.cjs` 锁）：
  - `/^token 全集\s+(\d+)$/m` → tokens
  - `/^ticks\s+(\d+)\s*\/\s*(\d+)\s*token（(\d+)ms）/m` → ticks/tokens_with_ticks/fetch_ms
  - `/^写入 token_profiles\s+(\d+)\s*行（source=offline,\s*([^）]+)）/m` → written/classifier_version
  - `/^ {2}([a-z_]+) +(\d+) *$/gm` → category_counts（两空格行首锚定）。
- 迁移归属：`build-token-profiles` CLI → `richer-cli`；`token-classifier` / constants → `richer-analysis::token_classifier`（或 `richer-core` 若被多 crate 需要；当前仅离线工具消费，放 analysis 即可）；`parse.js` 协议解析可作为 `richer-cli::daily_parse`（若 daily 编排迁）或至少测试 fixture 锁定。

---

### 2.6 T6 离线钱包画像：`scripts/build-wallet-profiles.cjs` + 共享模块

#### 2.6.1 依赖纯模块
- `scripts/wallet-profiles/lib/data-fetcher.js`（100 行）：`SELECT_COLS='id, token_address, trade_type, trader_address, sender_address, price_bnb, price_usd, bnb_amount, token_amount, block_number, block_time, received_at, tx_hash, price_outlier'`；`PAGE_SIZE=1000`；`queryWithRetry(fn,maxRetries=6)`（fn 内必须 throw，退避 1/2/4/8/16/32s）；`fetchTicksPageAfter(sb,afterId)`：`wss_price_ticks` select SELECT_COLS order id asc limit 1000（afterId!=null 则 `gt('id',afterId)`），error throw，页后 `sleep(200)`；`fetchMaxTickId(sb)`：`select('id').order('id',{ascending:false}).limit(1)` → `Number(row.id)` 或 null。
- `scripts/wallet-profiles/lib/tick-data-cache.js`（353 行，`GlobalTickCache`）：
  - 文件：`<cwd>/data/tick-cache/global-wallet-profiles.jsonl.gz` + `.meta.json`（`{maxId,rows,gzipBytes,savedAt,columnsTag}`）；meta 原子写 tmp+rename；cache 数据 gzip JSONL。
  - `forEachTick({fetchPage, dbMaxId, visit, onPageGap, columnsTag})`：校验 fetchPage/visit 为函数；读 meta；`dataExists && meta && meta.gzipBytes===size`；失配→删 cache 全量 MISS；`columnsTag != null && meta.columnsTag !== columnsTag` → 删 cache 全量 MISS（防加列后旧行缺列）；`dbMaxId` 异常 → 保守用 cache（`_streamOnly`）；`dbMax=null`（表空）→ 删 cache MISS；`dbMax < meta.maxId`（回缩）→ MISS；`===` → FRESH（`source:'fresh'` 仅流式 visit）；`>` → STALE（先流式旧行 visit+原样字节透传给 tmp，再增量 `fetchPage(oldMaxId)` 拉取 visit+写 tmp → rename+meta；返回 `{source:'stale'}`）。MISS 全量分页 `fetchPage(afterId)` 直到空数组或 null；每页写 tmp、更新 maxId、`_drainIfNeeded(gz)`（writableLength>4MB await drain）、`await gap()`。返回 `{source:'miss'|'fresh'|'stale', rows, maxId}`。
  - 流式读：readline + gunzip；显式监听 source/gunzip error（防 readline 静默截断）；每 2000 行 `await gap()`；`JSON.parse` 行→onRow(row,line)；损坏→删除 cache 后 throw（FRESH 失败）或旧行读阶段失败删 cache 并 throw（STALE）；增量阶段失败只清 tmp 保留原 cache。写路径异常销毁/清 tmp 重抛。
  - 测试锚：无独立 `_test_global_tick_cache.cjs`（历史靠 `build-wallet-profiles` 真实跑）；Rust 需自建 state machine fixture（MISS/FRESH/STALE/columnsTag/size 失配/表回缩/损坏/背压/visiting throw）。
- `src/services/wallet-profile-builder.js`（395 行）：`buildProfileFromTicks(ticks, tokenProfilesMap, opts)`（`opts.largeTradeBnb` 默认 1.0、`effectiveTradeBnb` 默认 0.4、`asOfMs` 默认 null、`recentMs` 默认 `BAD_ACTION_RECENT_MS`）；输出 profile 字段（tokenCount/totalBnb/平均桶/bad_action 等）；`mergeOfflineProfile`/`amountBucket`/常量 `BAD_BUY_BNB=0.1, BAD_SELL_BNB=0.02, TIER2_SELL_LO_BNB=0.6, TIER2_SELL_HI_BNB=2.0, BAD_BUY_EARLY_MS=60000, AVG_AGG_GAP_MS=5000` 等。完整算法归 M3 analysis TPA spec，本 spec 只锁 CLI 输入：ticks 为 DB 行（含 `token_address, bnb_amount, price_usd, trade_type, block_time, block_number`），tokenProfiles map 的值为 `normalizeTokenProfileRow` 产物。
- 三特性纯模块（`low-level-bad-action.js`/`good-action.js`/`tiny-level-bad-action.js`）：`computeX(ticks,tpMap,config=DEFAULT_CONFIG)`；在 `profile` 上挂 `profile.lowLevelBadAction/goodAction/tinyLevelBadAction`。默认 enabled，纯观察不进 scorer；tiny 与 low 共用 `computeLowLevelBadAction`（阈值 0.2/0.2）。
- `token_profiles` 归一（`fetchTokenProfiles`/`normalizeTokenProfileRow`）：查 `token_profiles` select `token_address,category,profile`，100 token/批 `.in`，`queryWithRetry`；错误 throw；归一 `{category: r.category||p.category||null, flashCrashPeriod: p.flash_crash_period||null, violentCrashBlocks: p.violent_crash_blocks||[], firstTickTime: ftRaw!=null ? (string?Date.parse:ftRaw) : null}`；缺失 token 映射为 null；批查仅 `client.from(...)` 不对 rows 排序。

#### 2.6.2 `build-wallet-profiles.cjs`（362 行）
- **CLI**（`arg(name,def)`：`--x v` 或 `--x`→true；未知参数不校验）：`--threshold 3`（须 finite ≥1）；`--days N`（可选；须 finite >0）；`--dry-run`；`--resume`（boolean）。无效参数在模块顶层 `throw`（未捕获 exit 1）。
- 路径（均相对 `process.cwd()`）：`data/offline-cache/_spill/`（64 桶 jsonl）、`data/offline-cache/_build_rows_checkpoint.jsonl.gz`、`data/offline-cache/wallet_offline_profiles.jsonl.gz`（TPA 文件缓存失效标记，完成后删除）。
- 常量：`BUCKETS=64`；`TOKEN_BATCH=100`；`UPSERT_BATCH=200`；`MAX_TOTAL_TICKS=20_000_000`；`PROGRESS_EVERY=1_000_000`。
- `sinceMs = DAYS != null ? Date.now() - DAYS*86400000 : null`（**墙钟**，与 token 分类器 `--days` 不同）。
- `walletKey(t)=t.sender_address || t.trader_address`；`makeVisitor(sinceMs,onTick,label)`：每次 visit `seen++`，>20M throw（护栏）；每 1M 行打进度；跳过 `!w || !t.token_address || t.price_outlier`；`btMs=new Date(t.block_time).getTime()` 无效/NaN 时与 since 比较为 false？`btMs < sinceMs` false for NaN；若 `sinceMs != null && btMs < sinceMs` 跳过；调 `onTick(t,btMs,w)`。
- **`--resume`**：ckpt 不存在 throw；gunzip 流式 readline 全量读回 rows（内存数组）；`upsertProfiles(sb(), rows)`；删除 `OFFLINE_CACHE` 与 `CKPT`；打印 `[resume] 完成：...`；return（跳过阶段1–4，也不删 spill）。
- **阶段1 count**：`new GlobalTickCache()`；`forEachTick({fetchPage:afterId=>fetchTicksPageAfter(sb(),afterId), dbMaxId:()=>fetchMaxTickId(sb()), columnsTag:SELECT_COLS, visit:makeVisitor(sinceMs, (t,bt,w)=>{walletStat.count++},'count')})`；`walletStat: Map<w,{count}>`；`hfSet={w|count>=THRESHOLD}`；打印协议行 `[阶段1] ${c1.source} ${c1.rows} 行 / ${(walletStat.size/10000).toFixed(1)} 万 wallet / HF(count≥${THRESHOLD})=${hfSet.size} / ${seconds}s`。
- **阶段2 spill**：删除重建 `SPILL_DIR`；创建 64 个 `bucket-XX.jsonl` 写流；监听 `error` 收集 `spillErr`（无监听会 unhandled crash）；`drainBuckets`：若 spillErr throw；收集 `writableLength > 4MB` 的流 `await once(ws,'drain')`；`allTokens=Set`；第二遍 `forEachTick`（`onPageGap: drainBuckets`）：`makeVisitor(sinceMs,(t,bt,w)=>{ if(!hfSet.has(w))return; allTokens.add(t.token_address); bucketStreams[bucketOf(w)].write(JSON.stringify([t.token_address,t.bnb_amount,t.price_usd,t.trade_type,t.block_time,t.block_number,w])+'\n'); },'spill')`；`bucketOf(addr)`：`h=(h*31+charCode)|0` 转 32 位，`Math.abs(h)%64`。结束后 `end` 等 finish；若 spillErr throw；打印协议行 `[阶段2] ${c2.source} ${c2.rows} 行 / HF ticks spill ${MB}MB / tokens=${allTokens.size} / ${s}s`。
- **阶段3**：`fetchTokenProfiles(sb, allTokens)`；打印 `[阶段3] ${allTokens.size} token → 有分类行 ${tpHit}（${pct}%）/ ${s}s`（pct 1 位小数）。
- **阶段4**：按 b=0..63：readline 读桶行 JSON 数组解构 `[token_address,bnb_amount,price_usd,trade_type,block_time,block_number,wallet]`；`byWallet` 分组（tick 对象不含 wallet）；对每个 wallet：`maxBt = max Date.parse(tick.block_time)`；`profile=buildProfileFromTicks(ticks,tpMap,{asOfMs:null})`（largeTradeBnb 默认 1.0）；挂三特性；`nowIso`；row `{address:addr, data_through:new Date(maxBt).toISOString(), computed_at:nowIso, profile, updated_at:nowIso}`；删桶文件（progressive free）；每 8 桶/末桶打印 `桶 X/64 完成（rows=N）`。打印协议行 `[阶段4] ${rows.length} 个 HF 钱包 profile / ${s}s`；打印样例行（有 rows 时）。
- **dry-run**：删除 SPILL_DIR；打印 `[dry-run] 完成：HF=${rows.length}，未写表、未写 checkpoint`；返回（不删 offline cache/ckpt）。
- **阶段5**：`writeCheckpoint(rows)`（生成器逐行 JSON.stringify + gzip + pipeline 到 CKPT；不物化全字符串）；`upsertProfiles`（200/批，`upsert(...,{onConflict:'address'})` + `queryWithRetry(...,3)`，每批打印 `  upsert n/total`）；删除 `OFFLINE_CACHE`、`CKPT`、`SPILL_DIR`；协议完成行 `=== 完成 === upsert ${rows.length} 行（threshold=${THRESHOLD} days=${DAYS!=null?DAYS:'全历史'}）/ offline cache 已失效 / checkpoint + spill 已清理`。
- 退出：成功 0；任何 throw（含参数校验、ckpt 缺失、护栏超 20M、upsert 失败）→ 打印 `build-wallet-profiles 失败: message` + stack，exit 1。`--resume` 成功 0。
- 性能：需 `NODE_OPTIONS=--max-old-space-size=12288`；两遍全表扫描 + 64 桶 spill；页间歇 200ms；`MAX_TOTAL_TICKS` 护栏。
- 输出协议正则（`parse.js` `parseWalletProfilesRun`）：
  - `/\[阶段1\]\s*(\w+)\s+(\d+)\s+行.*?HF\(count≥(\d+)\)=(\d+)/` → cache_source/rows_scanned/threshold/high_freq_found
  - `/\[阶段3\]\s+(\d+)\s+token → 有分类行\s+(\d+)/` → tp_tokens/tp_hit
  - `/\[阶段4\]\s+(\d+)\s+个 HF 钱包 profile/` → hf_profiles
  - `/===\s*完成\s*===\s*upsert\s+(\d+)\s+行/` → upserted（避开 `  upsert 200/N` 进度行）
- 测试锚：`test/_test_wallet_profile_builder.cjs`（395 行 builder 11 组：amountBucket 边界、per-token max 分桶、bad_buy/bad_sell/Tier2/FIFO hold/AVG_AGG_GAP/mergeOfflineProfile 哨兵等）；`_test_daily_parse_summary.cjs` 锁协议；GlobalTickCache 无单测。`_test_wallet_scorer.cjs` 等 TPA 相关归 M3 analysis。Rust 建议 fixture `tools.global_tick_cache`、`tools.build_wallet_profiles_stages`、`tools.daily_parse_wallet`。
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
  - **阶段3 逐钱包**：对每个 todo：`api.getWalletStats('bsc', addr, PERIOD)`；捕获 RATE_LIMIT：`banStreak++`，打印 `[429] ...（第 k/MAX_BAN 轮）→ 暂停 30s`；`banStreak >= MAX_BAN` → `flush(true).catch(()=>{})`，打印 `[stop]`，`process.exit(2)`；否则 sleep 30000，`i--` 重试本钱包（continue）；其他错误 → `fail++`（前 5 次或每 50 次打印），sleep INTERVAL_MS，continue。成功 `apiRow(addr,data,prevCount.get(addr)||0)`：`num(v)=Number.isFinite(Number(v))?Number(v):null`（**null/undefined 字段 `Number(null)=0` 会变 0，注意源码语义**）；字段 `{address, tags: Array.isArray(common.tags)?common.tags.map(String):[], created_at_sec:num(common.created_at), fund_from_address: common.fund_from_address?lower:null, stats_period:PERIOD, buy_count:num(data?.buy), sell_count:num(data?.sell), token_num:num(pnl.token_num), realized_profit:num(data?.realized_profit), winrate:num(pnl.winrate), last_active_sec:num(data?.last_timestamp), native_balance_bnb:num(data?.native_balance_bnb), fetched_at:ISO now, fetch_count:(prevCount||0)+1}`；`empty` 计数（created_at_sec==null && tags empty && buy_count==null）；`pending.push(row)`；`ok++`；`banStreak=0`；`flush(false)`（pending<50 不刷；达到 50 `upsert(batch,{onConflict:'address'})`）；upsert 异常 → 打印 `[fatal]` 不落表行丢弃、`process.exit(3)`；每 10 个或最后打印 `\r[fetch] ...`；每钱包 `sleep(INTERVAL_MS)`。
  - 结束 `flush(true)`；打印 `[done] ... ok=X（空数据行 Y）fail=Z`；`fail > 0 && fail/todo.length > 0.2` → 打印 warn 并 `process.exit(1)`；否则 0。
- 退出码：参数/预检/MISS API 错误 throw → exit 1；连续限流停机 exit 2；upsert 失败 exit 3；高失败率 exit 1；成功 0。
- 测试锚：无专属单测（GMGN API 客户端相关 `_test_gmgn_wallet_stats_layer.cjs` / `_test_gmgn_wallet_stats_service.cjs` 是引擎门层，不是本脚本）；`gmgn_wallet_profiles` 表结构迁移 SQL `migrations/create_gmgn_wallet_profiles.sql`。Rust 需补 fixture/mock HTTP：`tools.gmgn_profiles_row`、`tools.gmgn_profiles_rank`、`tools.gmgn_rate_limit_exits`。
- 迁移归属：`richer-cli` 子命令 + `richer-analysis`/`richer-config` 的 GMGN HTTP 客户端（最小 `GET /v1/user/wallet_stats`，Normal Auth；重试/限流/错误映射）。**边界（OQ-2）**：Gate 0 剔除的是引擎内 `gmgnWalletStats` 门服务，本离线回填工具属 prompt 明确 M3 工具，需最小 GMGN 客户端；若 Lead 不愿在 Rust 复刻 HTTP 客户端，可保留 JS 回填直到 M7（须在 spec 中显式记录）。

#### 2.7.2 `gmgn-token-forensics.cjs`（169 行，只读为主；`--fetch-miss` 写表）
- **CLI**：`--token <0x40hex>` 必填（不合法顶层 throw exit 1）；`--anchor <ISO>`；`--window <sec>`（默认 0，`parseFloat||0`）；`--fetch-miss`（boolean）；未知参数忽略（`arg` 无校验）。
- **查询**：
  - `wss_events` select `kind,block_time,payload,platform` where token `.limit(10)`（无 order/kind 过滤；找 `kind==='token_create'` 首个；打印 `票：name(symbol) platform 创建 block_time`）。
  - `wss_price_ticks` select `block_time,trade_type,sender_address,trader_address,bnb_amount,price_bnb` where token `order block_time asc` `.range(off,off+999)` 翻页（无上限）；无 ticks 打印 `无 ticks` exit 1。
  - 锚窗过滤仅当 `ANCHOR && WINDOW_SEC > 0`：`[anchorMs - window*1000, anchorMs]` 闭区间（仅 `--anchor` 无 `--window` 时**不过滤**——源码现状）。
- **盘面形状**：buys/sells count & Σ bnb；首末 `block_time.slice(5,19)`；px 有 `price_bnb>0` 数组；若 px>1 打印 min/max/涨幅 `(mx/mn-1)*100` 与 last（科学计数 2 位）。
- **参与者汇总**：wallet=`(sender_address||trader_address||'').lower`；聚合 `{buy,sell,buyN,sellN,first:min(block_time)}`（字符串比较）；钱包列表；`gmgn_wallet_profiles` 50/批 select `address,tags,created_at_sec,token_num,realized_profit,winrate,last_active_sec` `.in('address',batch)`；prof 以 lower address 索引；miss 列表；打印 hit/miss。
- **`--fetch-miss`**：`GMGNPortfolioAPI({apiKey:process.env.GMGN_API_KEY,timeout:15000})`（缺 key 调用时错）；miss 按案内 `buy+sell` 降序 top20；逐个 `getWalletStats('bsc', w, '30d')`；构造 row（与 build-gmgn 同形但 `fund_from_address:c.fund_from_address||null` 未 lower、`fetch_count:1`、`tags` 非 String map）；`gmgn_wallet_profiles.upsert(row,{onConflict:'address'})`；失败打印 `[fail]` 继续；每钱包 sleep 400ms；成功后 `prof.set(w,row)`。
- **分布统计**（hitRows）：BOT tags `['gmgn','gmgn_go','arbitrager']` 命中数/占比；token_num finite 排序，`median=arr[Math.floor((len-1)/2)]`（下中位；p90 索引 `Math.floor(len*0.9)`）；realized_profit finite 数组 loser (<0) 与小亏 `(-2000,0]`；young：`created_at_sec>0 && nowSec - created_at_sec <= 30*86400`（nowSec=Date.now()/1000）；withAge；盈亏 Σ；last_active_sec 相同秒计数 ≥3 的“同秒停机组”按 count 降序；打印格式见源码（`bot 标签 x/y（z%） | 30d 票数 p50= p90= max=`, `亏损 l/r | 小亏打工带...`, `≤30d 新号 ...`, `同秒停机组(≥3): ...`）。
- **top15**：按案内 `buy+sell` 降序前 15；打印 `wallet 案内买xB/n 卖xB/n net=... 首现HH:MM:SS | 30d票= 盈亏=$ wr=% [tags] last:...`（缺画像 MISS）。
- **锚窗 top-N 聚合**：`selectTopBuyers(ticks)`（默认 topN=10、minBuyBnb=0.01，按买额聚合后筛、买额 Round 4 位）→ `aggregateParticipantProfile(top, prof, {nowSec:Math.floor(nowSec)})` → 打印 `== 锚窗 topN 买家聚合键（PP1 观察段口径）==` 与 JSON（`wallets` 短化为前 10 位地址 + `:miss`/`:`）；`participant-profile` 全口径契约见 `src/market-analysis/participant-profile.js`（版本 PP1；miss 不进分母；下中位；小亏带 `(-2000,0]`；young 30d；bot 三标签；winrate 0~1 透传；亿级伪值中位免疫）。
- 退出：正常 0；无 ticks 1；顶层 throw 1。
- 测试锚：`test/_test_participant_profile.cjs`（A–D 组：selectTopBuyers COALESCE/buy-only/聚合/尘埃门/topN；aggregateParticipantProfile miss/下中位/带边界/young/bot/伪值/winrate/空；Service 挂点与观察键不进门；源码锁）；`_test_gmgn_profiled_pct.cjs` 等为相关因子。Rust 建议 fixture `tools.participant_profile`、`tools.gmgn_forensics_aggregate`。
- 迁移归属：`participant-profile` → `richer-analysis`；CLI 聚合/打印 → `richer-cli`；`--fetch-miss` 复用小 GMGN 客户端（同 OQ-2）。

---

### 2.8 T8 回合盈亏与逐票明细：`scripts/tmp-round-pnl.cjs`、`scripts/tmp-noconv-tokens.cjs`

#### 2.8.1 `tmp-round-pnl.cjs`（186 行）
- **实现权威=M2 配套 spec**（§4.2 `attributeRounds` 三级排序、eps、dust 阈值分歧、`calculateTokenPnL` 对账、ST-OQ-7/9）。本 spec 只登记工具面接口：
  - 被 require 时零 DB 零网络：仅导出 `attributeRounds(trades,classifyBuy)`；dotenv/dbManager/ExperimentStatsService 仅在 `require.main===module` 加载。
  - CLI：位置参数过滤 `/^[0-9a-f-]{36}$/`（非 UUID 忽略）；无 id → 用法 exit 2；`--tokens <typeId>` 被解析为 `wantType` 但**当前源码未使用（no-op）**；`--by-type` 未解析（被忽略）；每个 exp：`fetchAll` 分页（按 id keyset，select `*` from trades、signals 仅 `select('token_address,token_symbol,action,executed,created_at,metadata')`——**源码缺 `id` 列导致 keyset `cur=data[last].id` 为 undefined，≥1000 条买信号死循环风险；M2 spec ST-OQ-9 要求 Rust 补选 id**）；成交判定 `engineOk = status==='success'||trade_status==='success'`，与 `success` 列不一致立即 throw；买信号按时刻 ±3s 最近未用配对（`bestD=3000`，容差 `<` 严格）；逐票 `svc.calculateTokenPnL` 对账 `EPS=1e-9` 超差 throw；byType 聚合 `{n,w,pnl,cost,rois}`；`printTypeTable` 输出列见源码；多实验合并表；`unmatched` 计数。
  - 输出：stdout 表（表头 `类型 ... | 回合 胜率 | 净额(B) | 成本(B) | ROI ...`；实验头 `━━ <uuid> ━━ 引擎官方：...`——**exp-cleanup derived 解析锚定 `━━ uuid ━━`**）；无文件/无 DB 写。
  - 退出：正常 `.finally(()=>process.exit(0))` → 0；异常 catch `ERR stack` → `process.exit(1)`（finally 可能覆盖？catch 内 exit 立即终止，0 不执行）；用法 2。
- 测试锚：`test/_test_round_pnl.cjs`（A 两回合、B 连续两卖事故反证、C 分批卖+回补 FIFO、D 未平仓成本、E 同秒 executed_at 排序、F unknown/失败过滤；19 断言）；M2 spec `bt.round_pnl` fixture。

#### 2.8.2 `tmp-noconv-tokens.cjs`（79 行，182 跑，只读）
- 用途：exp-cleanup 派生数据；逐票回合明细（买信号配对加宽版）。`MATCH_MS = Number(process.env.MATCH_MS || 120000)`。
- 每个 exp：分页 `page(build)`（`.range(off,off+999)`，limit 1000；`off > 400000` throw `分页上限`）：trades `select('*')` order `created_at,id`；signals **`select('token_address,token_symbol,created_at,metadata')`** where exp + `action='buy'` + `executed=true` order created_at,id。
- 成交成功只看 `status==='success' || trade_status==='success'`（不查 success 列）；tokens = 成功成交去重。
- 每 token：`attributeRounds`（require 自 `tmp-round-pnl.cjs`）；`classifyBuy`：在未配对 executed BUY 信号中，取 `d = ts - signal.ts` 满足 `d >= -100 && d <= MATCH_MS` 的最小 d（信号先于成交，允许成交早 ≤100ms）；无匹配 → **throw `买信号未匹配：addr created_at（该票已执行 BUY 信号 ...）`**；`bestD >= 3000` 计 `wideMatched++`；成功匹配即 `pool.splice(best,1)`。逐票对账官方 `calculateTokenPnL`，`EPS=1e-9` 不符 throw `对账失败 ...`（注意本脚本用**全量 trades** `svc.calculateTokenPnL(a, trades)` 与 tmp-round-pnl 同款；rows 为 `okT` 子集）。
- 输出每 exp 一行：`TOKENS_RESULT=<JSON>`：
  `{exp: id, wideMatched, tokens:[{a, sym:(all[0]?.sym)||'', pnl:offPnl, spent:mine.spent, firstAt: all.length ? earliest signal.created_at : null, firstType: mine.rounds.length ? mine.rounds[0].type : 'unknown', rounds: mine.rounds.map(r=>({type:r.type, pnl:+r.pnl.toFixed(6), roi:+r.roiPct.toFixed(2), cost:r.cost})), nBuy: rows.filter(lower(trade_direction)==='buy').length}]}`（注意 `firstType` 取 `rounds[0].type` 而非首信号类型；`sym` 取最早信号 token_symbol）。
- 退出：成功 0；异常 stderr `TOKENS_FATAL <stack>` exit 1（exp-cleanup 解析失败行记为失败）。
- 测试锚：无专属单测；经 `_test_round_pnl` 的 `attributeRounds` 间接覆盖；`exp-cleanup` 派生导出协议锁在脚本源码（`TOKENS_RESULT=`）。Rust 建议 fixture `tools.noconv_tokens_match`（3s 内/外、5.65s 回放间隔、无匹配 throw）。

---

### 2.9 T9 Case 集合同步：`scripts/sync-case-collection.cjs`

- 用途：182 跑真实同步（web 页按钮只适合本地小票）；复用 `CaseCollectionService`（`src/web/services/CaseCollectionService.js`，M6）；串行执行，水位幂等可续传。
- CLI：`--list` 或 `--collection <名|uuid> [--token 0x…]`；未知参数忽略；无 `--collection` → stderr 用法 exit 1。
  - `--list`：`svc.list()`；无集合打印 `（无集合）`；否则每行 `${name}  [${id}]  ${tokenCount} 票 / synced=${synced} pending=${pending} failed=${failed} syncing=${syncing} / ${tickTotal} ticks`。
  - 集合解析：uuid 正则 → `case_collections` `.eq('id')` 否则 `.eq('name')` `.maybeSingle()`；不存在 stderr exit 1。
  - 目标：`--token` → `case_collection_tokens` select token_address,sync_state where collection+addr `.maybeSingle()`；无行 exit 1；否则 select same `.in('sync_state',['pending','failed'])`；目标空打印提示 return 0。
  - 逐票串行：打印 `[i/n] addr（state）… `；`await svc._syncToken(col.id, addr)` 成功打印 OK；失败记录 `{token,error}` 打印 `FAILED: msg`（不中断后续）。
  - 末尾 `svc.syncStatus(col.id)` 打印 `汇总: total= synced= failed= pending=`；有失败打印清单（stderr）并 exit 2；否则 0。
  - 异常 catch 打印 `同步失败: msg` exit 1。
- Service 契约要点（M6 owner，但 M3 CLI 需要同口径）：
  - `CaseCollectionService` 构造函数 `deps={}`；`_client()` = `dbManager.getClient()`（DB lazy require）。
  - 全局串行 `_chain`（同集合复制绝不并发——IDENTITY 分配序≠提交序=回测 headAnchor 永久漏行）；`_syncToken` 租约 10min（`syncing` 且 started_at 新 → 让位 warn）；状态 `sync_state='syncing'`→事件步（`wss_events` kind in token_create/graduation/token_quote_set，`gt('id',eventWatermark0)`，limit 1000 + exact count，`count > 1000` fail-loud 宁拒不漏）→ ticks 步（`wss_price_ticks` 单 token 等值 keyset `.eq(token_address).eq(platform).gt('id',watermark).order('id asc').limit(500)`，禁多值 `.in` platform）→ upsert `case_ticks` onConflict `collection_id,tx_hash,log_index` ignoreDuplicates；每批 upsert 成功后推进水位；单次护栏 200000 行（超置 failed 带进度可续传）；成功置 `synced` + 计数；异常置 `failed` + `sync_error.slice(0,500)` 并 rethrow（水位保留可重试）。
  - `syncStatus` 汇总 `{total,synced,failed,pending,syncing}`（按 `sync_state`，未知 state 也 keyed 累加）；`list()` 分页拉成员（测试 J 事故：PostgREST max-rows 1000 静默截断，必须 `id` keyset 翻页拉全）。
- 测试锚：`test/_test_case_collections_service.cjs`（A 校验纯函数 / B fake builder / C addToken / D 事件步 / E ticks keyset+双水位/幂等 / F 异常 failed+水位保留 / G 串行链 / H 重启 sweep / I 派生实验反查 / J list 分页事故反证）。Rust 建议 fixture `tools.case_collection_sync`（fake PostgREST）。
- 迁移归属：CLI → `richer-cli case-sync`；同步核心建议从 `src/web/services/CaseCollectionService.js` 抽出共享模块（放 `richer-analysis` 或独立 data crate，供 M3 CLI 与 M6 web 共用；**不要 CLI→web 反向依赖**；见 OQ-3）。

---

### 2.10 T10 策略包 / 克隆 / 窗口 / 激活表工具

#### 2.10.1 `deploy-trading-strategy.cjs`（982 行，主包唯一正式部署通道）
- **内容构成**：顶层 imports：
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
  - `ENTRY_DESC`/腿 `description` 记录了最近变更（本基线 v185 等）；属于内容/台账，迁移必须逐字保留或由迁移后的条件构建器同源生成（不得手改条件）。
- **运行流程**：
  - `main`：先 `validatePack(PACK_DEFINITION)`（`StrategyLibraryService` 纯函数；不通过打印 `FATAL 包校验失败（不入库）` + errors，exit 1）；打印条目/买腿/卖腿（含去抖摘要 `normalizeSellLegDebounce`）；`--commit` 缺省 dry-run 打印 `[dry] 校验通过，未写库（--commit 在 182 执行写入）` return 0。
  - `--commit`：lazy require `StrategyLibraryService`（service key）；`svc.list()` 找 `name===ENTRY_NAME`；无 → `svc.create({name,description:ENTRY_DESC,definition})` 打印 `✅ 已创建: ... vN（id=...）`；有 → `svc.getById(cur.id)`（含完整 definition）；`norm` 键序无关规范化 `JSON.stringify(sortKeys(...))`；相等 → 打印 `SKIP: ... definition 无变化`（**不 version+1**）；不等 → `svc.update(cur.id,{name,description,definition,expectedVersion:full.version})` 打印 `✅ 已更新: vX → vY（引用实验重启生效）`。
  - 退出：校验失败 1；DB/upsert/version 冲突 throw → `FATAL stack` exit 1；成功/dry/SKIP 0。`stop` 无；只建库。
  - `module.exports = {ENTRY_NAME, PACK_DEFINITION, DOWNTREND_STOP_A_LEGS, DOWNTREND_STOP_B_LEGS, DOWNTREND_STOP_F_LEGS}`。
- **测试锚**：`_test_sell_debounce_leg_config.cjs` F 段主包内容锁（F1 腿数 40/22、F2 骨架/三类腿/退役零残留、F3 买腿不带卖去抖字段、G2 页面侧合规）；`_test_sellside_s2_legs.cjs`/`_test_t440_sell_split_legs.cjs`（拆分腿等价性/条件串锁）；`_test_strategy_pack.cjs`（validatePack/module-registry/主包内容锁 F 段）。
- **迁移归属**：PACK_DEFINITION 组成应引用迁后的条件构建器（`stall-sell-leg`/`profit-lock-exit`/`premise-fail-exit`/`dip-bounce-exit`/`entry-small-sell-bundle-exit`/`high-profit-no-backing-exit`/`point-type-router`/`market-maker-types`/`sell-point-type-router`），条件原文/描述作为内容资产保留并单测对锁；部署编排 + 校验 + 版本 upsert 入 `richer-cli` 子命令。`validatePack` 纯函数建议先迁 `richer-analysis::strategy_pack`（依赖 ConditionEvaluator、`normalizeSellDebounce`/`normalizeSellLegDebounce`/`normalizeSellKind`/`normalizeSignalGate`、`getAvailableFactorIds`、PreBuy/GMGN 静态键集、`module-registry`、`point-type-router`；不依赖 web）。
- **风险**：主包几乎每次策略 loop 都会改（leg 内容/描述），Rust 硬编码会在每次变更时需重新编译；需 Lead 确认是保留内容在 Rust 代码/数据 + 同一部署入口，还是过渡期仍由 JS 部署脚本写库（OQ-4）。

#### 2.10.2 `deploy-factor-generation-pack.cjs`（165 行）
- 纯函数 `deriveFactorPack(srcDef, onlyKeys, targetKey=FACTOR_GENERATION_KEY)`（导出于 module.exports，单测直测）：
  - `srcDef` 非 object/Array → throw `源包 definition 非对象`；`targetKey ∉ {v1, v2}` → throw `--to 仅支持 v1（Jev 代）/ v2（因子代）`；`keys = onlyKeys?.length ? onlyKeys : ['cheatCheck','actFrontGate','buyPointCheck']`；任一 key 不在 `FACTOR_MODULES` → throw `--only 含无因子代的模块 "k"（可换：cheatCheck/actFrontGate/buyPointCheck）`；`srcDef.modules` 非 undefined/null/object 或 Array → throw `源包 modules 段形状非法（须为对象）`.
  - `definition = JSON.parse(JSON.stringify(srcDef))`；对 `FACTOR_MODULES` 顺序：仅当 `k in mods` 才处理（源包没开不新增）；`assertModuleKey(k, mods[k])`（非法键先 throw `未知版本键`）；不在 keys → kept；已是 target → already；否则改 `mods[k]=targetKey` 记 swapped；若 mods 非空写回 definition.modules。返回 `{definition, swapped, kept, already}`（definition 深拷贝，原对象不动）。
- CLI：`--src` 缺省 `trading-standard-v1`；`--to` 缺省 `FACTOR_GENERATION_KEY`（'v2'）；`--name` 缺省 `v1→trading-standard-jev` / `v2→trading-standard-factor`；`--only` 逗号；`--commit`；`--help/-h` 打印用法返回 0。`--to` 非法在 main throw。
- 流程：查 `strategy_library` 按 uuid/name `.limit(1)`；不存在 throw；`src.name===name` throw（防同名覆盖 A=B）；`deriveFactorPack`；`validatePack(definition)` 不过 → stderr `FATAL 派生包校验失败（不入库）` exit 1；打印源/产物 modules、换/保留/已目标、腿数（与源逐字一致）；`swapped.length===0` → 打印等价不入库，return 0；非 `--commit` 打印 `[dry]` return 0；`--commit`：lazy `StrategyLibraryService`；`svc.list()` 查 name；无 → `svc.create({name,description,definition})`（description 模板含源版本/换键）；有 → `svc.getById(cur.id)`，键序无关规范化比较；相等 → `SKIP`；不等 → `svc.update(cur.id,{...expectedVersion})` 打印新旧版本与克隆命令。
- 退出：throw / 校验失败 exit 1；dry/SKIP/成功 0。注：dry-run 也读一次 DB。
- 测试锚：`test/_test_factor_responders.cjs` E2（全量/部分 only/无 modules/非法输入/target v1/v2/主包内容派生）；`_test_strategy_pack.cjs` A2。
- 迁移归属：`richer-cli` 子命令 + `richer-analysis` validation + `richer-config` module registry；`--to v1` 仅写版本键文本，不迁 Jev 代码。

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
- 迁移归属：纯函数 → `richer-strategy::sell_debounce_migration`（依赖 `normalizeSellLegDebounce`）；CLI + 备份/更新 → `richer-cli`（依赖 StrategyLibrary repo）。

#### 2.10.4 `clone-experiment.cjs`（665 行；M3/M6 边界见下）
- **纯函数导出**（`module.exports`，单测零 DB）：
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
- **M3/M6 边界**：纯配置变换与 CLI 归 M3（建议 `richer-cli` + `richer-analysis`，注意点 `applyPointTypes`/`applyPointTypeQuota` 依赖 `point-type-router`（analysis），`applySellPointTypes`/`applySellPointTypePolicy` 依赖 `sell-point-type-router`（strategy，M1-T2 已迁）；**test-matrix 当前建议 `richer-strategy`，但 `strategy→analysis` 会成环，须 Lead 改归 analysis/cli**）。写库 repository（experiments/strategy_library/executors/case_collections）共享 M6；`--mode live` 钱包字段含密文/executor 引用，须与 M5/M6 钱包约定一致（不打印私钥）。`clone` 被 strategy-loop 脚本 `ab-cycle.cjs` 直接调用，CLI 参数/输出（`NEW_ID=`、`SET_WINDOW_OK`）必须兼容。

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
- 测试锚：无单测；`docs/当前最优买卖策略.md` / 台账依赖；`applyPointTypes` 的引擎同口径由 `_test_clone_experiment` L 与 `_test_strategy_pack` E 锁。Rust CLI 与 `effectivePointTypeActive` 共用 `richer-analysis::point_type_router`。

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
- **run**：参数 `--run <id>`、`--timeout-min 40`；**防呆**：查 `experiments.status` where id；若 ∈ `['completed','failed','stopped','error']` → throw exit 1（重跑=信号翻倍）；`spawn('node',['src/run-engine.js',RUN_ID],{cwd:repoRoot,detached:true,stdio:['ignore','ignore','ignore']})`（源码未显式 setsid；子进程日志走引擎自身日志；写 `data/btc-<前8>.log` PID 存根）；轮询每 15s 查 status，终态打印 `终态 = <st>` 与 `--report` 命令 return；超时打印超时提示 return（不杀进程；exit 0）。`TERMINAL_STATUS=['completed','failed','stopped','error']`。
- **report**：`pull(expId,t)`：`strategy_signals` select created_at,metadata,reason,token_address where experiment_id + signal_type='BUY`，order created_at asc **limit 500**（无分页）；可选 token eq。`pnl(expId,t)`：`trades` select token_address,trade_direction,input_currency,input_amount,output_currency,output_amount,success,sold_cards where exp limit 2000；跳过 `success===false`（注意只看 success 列，非 status/trade_status）；buy BNB 侧投入（input 为 BNB 取 input，否则 output 为 BNB 取 output，否则 0）；sell BNB 收入（output 为 BNB 取 output，否则 input）；返回 `{buy,sell,net,nB,nS,tokens:Set size}`。
  - 可选 `--baseline` 先打基底；再打本次；`fmtSignals` 对 rows 按 `(created_at, metadata.signalGate.legId, triggerNo)` 去重并提示重复行数；每信号打印 `created_at legId tN | cheat=grade/status + exempt/denied/reset/三臂(levels.slowGrindPump/washPair/holdingsBalance >=3)`、bp `assessment.bucket/rule/prob`（无则 status）、`exec=... | reason.slice(0,80)`；成交行 `成交: 买 n 笔 x BNB / 卖 n 笔 y BNB → 净 ...`。
- 退出：主 catch `FATAL message` exit 1；usage exit 1；成功 0。`--run` 超时/终态 return 0（源码现状）。
- 测试锚：无本脚本单测；相关 `_test_backtest_token_filter.cjs`（`tokenAddresses` 单票裁剪）、`_test_backtest_case_channel.cjs`（三通道）；依赖 `ExperimentFactory`（M2/M6，`createFromConfig` 写 experiments 行）；`--run` 现调用 `node src/run-engine.js`，M2 切 `ENGINE=rust` 后应改为调用 `richer-cli backtest` 或复用 M2 runner 单任务入口（OQ-6）。对拍 fixture 建议 `tools.backtest_token_case_create`（纯 cfg 组装抽取为纯函数）与 `tools.backtest_token_case_report`。

---

### 2.12 T12 实验删除/归档：`scripts/exp-cleanup.cjs` + 旧四步

#### 2.12.1 `exp-cleanup.cjs`（516 行，破坏性；用户裁定后才删）
- **红线**：绝不删有数据的实验行；候选必须 backtest 且非 running/initializing 且 `wss_price_ticks` 归属 0 行；无候选的引擎进程（`ps -eo pid,args | grep -E 'node .*(run-engine|main\.js)' | grep -v grep` 且行含候选 id）；默认 dry-run 只读清单+安全核对；`--commit` 才归档+导出+删。
- **CLI**（`parseArgs` 未知参数/缺值 throw → FATAL exit 1；`--help/-h` 打印用法 exit 0；须给 `--before` 或 `--match` 或 `--list` 否则 throw `须给...`）：
  `--before <id>`（边界：候选 `created_at < 目标实验.created_at` 严格小；目标不存在 throw）；`--match <正则>`（忽略大小写，作用于 `experiment_name.trim()`；非法正则 throw）；`--keep <id,...>`；`--archive-dir`；`--concurrency 8`、`--http-concurrency 24`、`--batch 400`、`--derived-concurrency 6`（均须 >0；batch 须 1..400）；`--skip-derived`；`--list <step1.json>`（断点续跑，须含 `candidates` 数组；无 `keep` 补 []）；`--commit`。`RJ_ROOT` 缺省 cwd；dotenv 从 `R/config/.env`。
- **清单（只读）**：
  - 无 `--list`：`experiments` select `id,experiment_name,experiment_description,status,trading_mode,created_at,config->pointTypes->active,config->>strategyId` order id，range 1000 翻全；before 查询目标实验（select id,name,created_at,trading_mode,status）；`selectCandidates(allRows,{beforeCreatedAt,match,keep})`（纯函数：仅 `trading_mode==='backtest'`；before 有效时间才参与比较，非法 created_at 不入选；match 过滤；显式 keep 从候选移入 keep 并记 matchedButKept；显式 keep 不在库也进 keep `{id,experiment_name:'（不在库）'}`）。
  - 对候选并发（`min(httpConcurrency,8)`）补统计：`trades` select id,trade_status,trade_direction,input_currency,input_amount,output_currency,output_amount where exp limit 5000；只 `trade_status==='success'`；近似净额口径买 `input_currency==='BNB'?input:output`、卖 `output_currency==='BNB'?output:input` 反号累加；`strategy_signals` select id count exact head; 写 `x.trades/x.signals/x.pnlApprox`（toFixed(4)）。`listed={at,match:match||(before?`before:${before}`:'.'),before,beforeCreatedAt,total:all.length,candidates,keep:keep ids,keptButMatched,tickRows:0,notBacktest,running}`。
  - `--list` 直接读文件，`wantIds=candidates.map(id).sort()`；0 候选打印 `候选 0 行——无事可做` return。
- **安全核对（只读，`--commit` 前）**：keep 与删除集相交 throw；candidates 必须全 backtest、非 running/initializing（否则 throw）；`countByExperiment('wss_price_ticks',wantIds)`（50 块 count exact）必须 0（否则 throw）；打印清单与 `DRY_RUN_OK ...`；非 commit return 0。
- **API 重试/并发**：`createLimiter(httpConcurrency)` 全局在途 DB；`withRetry(label,fn,retries=5)` 对 `res.error` 或 throw 的瞬时错误（`isTransientError`：空 message/`{"message":""}`/`fetch failed|超时|timeout|aborted|ECONN|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket|network|502|503|504|PGRST002|schema cache|statement timeout|deadlock detected|40P01|could not serialize|40001|lock timeout|other side closed|terminated`）指数退避 `min(8000, 400*2^attempt)+rand200`，最多 5 次；非瞬时立即 throw。`runPool` 保序并发池；`chunkArray`；`md5Hex`。
- **commit 步骤**：
  1. 建 `archiveDir`（缺省 `path.join(path.dirname(R), 'exp-bt-cleanup-<stamp>')`，stamp=`ISO.replace(/[-:T]/g,'').slice(0,14)`）；`cleanup.log` 追加；写 `cleanup-list-step1.json`（不存在时）。
  2. 归档：`experiments-archive.json` 若已存在则比对 id 集合与 `wantIds` 完全一致复用并 md5；否则 `fetchByIds('experiments','*',wantIds)`（50/批 `.in`）校验行数/id 集恰等 → 写 `{at,match,count,experiments}`（`JSON.stringify(...,null,1)`），md5；打印 `ARCHIVE_OK rows → file｜md5｜bytes`。
  3. 派生导出（除非 `--skip-derived`，`exportDerived`）：对每个候选 id 以子进程 `execFile(process.execPath, [R/scripts/tmp-round-pnl.cjs, id, '--by-type'], {cwd:R, env, timeout:300000, maxBuffer:64MB})` 与 `tmp-noconv-tokens.cjs id`；并发 `derived-concurrency`；文件（不存在则建空）：`round-pnl-by-type.txt`（成功追加 stdout）、`round-pnl-by-type.err`、`round-pnl-fail.txt`（`${id} rc=${code}`）、`tokens.jsonl`（追加含 `TOKENS_RESULT=` 的行）、`noconv-fail.txt`、`noconv-stderr.txt`；断点续跑：`roundDone` 从 `round-pnl-by-type.txt` 匹配 `━━ <uuid> ━━` 取 uuid；`tokDone` 从 `tokens.jsonl` `"exp":"uuid"` + `noconv-fail.txt` uuid；todo=任一未完成；完成后 `tar -czf derived-data.tar.gz <files>`（cwd=archiveDir）并 md5 打印 `DERIVED_ARCHIVE_OK`（tar 失败只 warn）。
  4. 删除前断言：`ps` 进程检查；重查 `experiments` left rows 必须仍全 backtest 且非运行；`wss_price_ticks` count 仍 0；`experiments` count exact `totalBefore`；打印 `ASSERT_OK ...`。
  5. 并发删除：先对 leftRows 并发（`httpConcurrency` 限流）算 `pre-count`（strategy_signals+experiment_tokens count exact）；队列按 `_n` 降序；`concurrency` 个 worker：`deleteOne`：对 `CHILDREN=[strategy_signals 400, trades 400, experiment_tokens 400]` 三表并行：循环 `select('id').eq('experiment_id').limit(1000)`（无 ORDER BY，避免主键扫描超时）；取 ids，`chunkArray(ids,min(opts.batch,400))` 并行 `delete().eq('experiment_id').in('id',chunk).select('id')`；返回行数不符打 warn；guard<100000；然后 `delete().eq('id').select('id')`；返回 0 时再查确认仍存在则 throw；返回 >1 throw；记录 stats；失败进 failed 不中断。
  6. 统计：`remainAfter=countByExperimentByIds('experiments',wantIds)`（注意：内部函数名 `countByExperimentByIds(table,ids)` 用 `.in('id')` count exact 50/批）；`totalAfter`；打印 `READBACK ...`；写 `delete-log-<ts>.json`。
  7. 独立回读 `readback(...)`：遍历 `experiments` order id range 1000（首屏 count exact）→ `out.experiments {total,returned,deletedSetRemaining,keep:[`id｜mode｜status｜name` 或 `★不在库`],keepMissing}`；`out.children` 对 11 张表（`strategy_signals,trades,experiment_tokens,token_holders,early_participant_trades,experiment_events,portfolio_snapshots,experiment_time_series_data,token_position_analyses,narrative_analysis_rounds,wss_price_ticks`）按 **10 chunk** `.in('experiment_id',c)` count exact head（`experiment_tokens` 膨胀后 in50 超时）；`out.byMode`；`out.danglingRefs`：剩余实验 config JSON 字符串包含任一被删 id 的记录；`out.all` 按 experiment_name zh localeCompare 排序；写 `readback.json`；`bad = deletedSetRemaining!==0 || 任一子表 error 或 rows!==0 || danglingRefs.length>0`；打印 `READBACK_OK ...` 或 `READBACK_FAIL ...`。
  8. 退出码：`remainAfter!==0 || failed.length!==0 || rb.bad` → `process.exitCode = rb.bad ? 3 : 4`；正常 0；参数/断言 throw → FATAL exit 1。
- **导出纯函数**（单测）：`selectCandidates, md5Hex, chunkArray, isTransientError, createLimiter, runPool, parseArgs`。
- 测试锚：`test/_test_exp_cleanup_tool.cjs`（110 行：selectCandidates 边界/保留/缺失 id/非法时间；parseArgs 缺省/校验/未知/缺值；isTransientError 正反；chunkArray；limiter/pool；md5）。对拍 fixture 建议 `tools.exp_cleanup_pure`（Rust 纯函数对拍）+ 真实 182 演练仅在用户裁定后。
- **旧四步**（保留兼容/手工分步）：`exp-cleanup-list.cjs --match <正则> [--keep ...] --out <json>`（只读，缺 match exit 2，写清单；不按 before 边界，仅 match+keep）；`exp-cleanup-archive.cjs <清单> <归档目录>`（备份 `experiments` 行并 md5；退出 2/throw 1）；`exp-cleanup-delete.cjs <清单> <归档目录>`（断言候选⊆清单/归档 md5/全 backtest 非运行/ticks=0/无引擎进程；分表删除；`die` exit 9；md5sum 依赖 Linux md5sum）；`exp-cleanup-readback.cjs <清单> [--out json]`（只读回读，child 10 块；缺清单 exit 2）。迁移建议只迁 `exp-cleanup.cjs` 一体工具（旧四步留 JS 或同 CLI 子模式，不建议重写脚本壳）。

---

### 2.13 T13 关联 daily / 名单维护（M3 边界候选）

#### 2.13.1 `scripts/scan-copy-trade-clusters.cjs`（335 行，182 跑，daily step5 前置）
- 目的：近 N 天 `wss_price_ticks` 扫描钱包对 → `config/rosters/copy-wallet-roster.json`（`--commit` 才写；默认只打印报告）。
- 参数：`--days 14`、`--min-tokens 5`、`--block-win 5`、`--sell-win 8`、`--co-token-thr 3`、`--min-followers 2`、`--extreme-co 200`、`--extreme-ratio 0.8`、`--rescue-hops 1`、`--no-orphan-rescue`、`--from-cache`（复用 `data/offline-cache/copy-trade-pairs.json.gz`）、`--commit`；常量 `MIN_TICK_BNB=0.001`（尘门）、`PAGE=1000`；锚钱包 `ANCHORS` 三址 + FLY 镜像 `FLY_TOKEN=0x4ec2...7777`；`sinceMs=Date.now()-DAYS*86400e3`。
- 流程：`fetchAll`：`wss_price_ticks` select `id,token_address,trade_type,trader_address,sender_address,bnb_amount,block_number,block_time`；先用 `gt('id',0)+gte('block_time',sinceIso)+order id asc limit 1000` 30s 探测（失败退全表 id keyset + 内存时间过滤）；逐页 keyset `gt(id,lastId)`；过滤尘 `bnb>=0.001`、时间、`wallet=(sender||trader).lower`；行压为 `{w,t,buy,bnb,blk}`；打印 `[拉取] 完成：DB X 行 → 内存 Y 行（...万，... min）`（协议行被 parse.js 锚定）。`pass1`：per wallet distinct token Set，`tokens>=MIN_TOKENS` 为 active；打印 `[Pass1] ...`。`pass2`：对 active 钱包 per token 记首买 `{blk,bnb}`（按 blk 最小）与末卖 blk（按 blk 最大）；每 token 首买按 blk 升序，i<j 且 `blk_j-blk_i<=BLOCK_WIN` 两两配对（`pairEval++`），pairKey 字典序 `a|b`；`co++`；方向计数 a 先买→laterB++ / b 先买→laterA++（同块不加）；等额镜像 `lo>0 && hi/lo<=1.25`（≈金额比≥0.8）→`even++`；双方有末卖且 `abs(sa-sb)<=SELL_WIN` → `sellSync++`；打印 `[Pass2] token 首买索引 F，配对评估 E 次，pair 总数 P`（协议行）。`dumpPairs`：`data/offline-cache/copy-trade-pairs.json.gz`（`{meta:{...fetchMeta,flyBuyers,walletCount,pairCount,wallets},pairs:[{k,...st}]}`；`wallets` 仅 active（`tokens>=MIN_TOKENS`）的 `{tokens,buys,sells}`）；打印 `[缓存] pair 统计 dump → ...（P 对，MB）`（协议行）。`--from-cache` 读回缓存（取数参数以缓存 meta 为准）。判据 → 名单：共享 `scripts/shared/copy-roster-build.js` `buildRoster(pairs, params)`（单测 `_test_copy_roster_orphan_rescue.cjs`/`_test_copy_wallet_roster_factors.cjs`）；脚本先打 4×4×4 定标矩阵 v3（`memberNeedsLeader:true`，on/off 救援差值），再用终版参数（`coThr=--co-token-thr`, `sellSyncThr=--sell-sync-thr(0)`, `evenThr=--even-thr(0)`, `minFollowers`, `memberNeedsLeader=--member-needs-leader`, 救援参数）跑正式名单；`fullReport`：锚检查（`ANCHORS` 三址全命中否则 `anchorOk=false`）、FLY 买家命中、top20 强度样本。非 `--commit` 打印 dry-run exit 0；`!anchorOk` → `exit 1` 拒写；commit 写 `config/rosters/copy-wallet-roster.json`（`{version:1,generatedAt,params:{days,minTokens,blockWin,sellWin,coTokenThr,sellSyncThr,evenThr,minFollowers,memberNeedsLeader,orphanRescue,extremeCo,extremeRatio},wallets}`）并 exit 0；catch `FATAL` exit 1。输出协议行 `[拉取]/[Pass1]/[Pass2]/[缓存]` 被 `parse.js` `parseSybilScanRun` 锚定（见下）。
- 迁移建议：**M3-T12 或延后**；纯算法（`copy-roster-build.js`）可先纯迁；由于涉及 roster 静态快照/引擎重启与 daily cron，slice 低优先级（非高频策略迭代查询，但属 daily cron）。

#### 2.13.2 `scripts/build-sybil-clusters.cjs`（267 行，daily step5；纯函数 `buildClustersFromPairs` 导出）
- 读 `data/offline-cache/copy-trade-pairs.json.gz`（不存在/空 exit 1）；参数：`--edge-mode and|or`（默认 and；非法 exit 1）、`--co-thr 50`、`--ratio 0.5`、`--and-ratio 0.7`、`--min-size 3`、`--tier2-co 20`、`--tier2-ratio 0.85`、`--tier2-and-ratio 0.85`、`--dist-tokens 50`、`--commit`。
- 纯函数 `buildClustersFromPairs(pairsArr, walletsStat, opts)`：
  - 边：`co>=tier2Co`；`ssR=sellSync/co`、`evR=even/co`；`tier1 = co>=coThr && (useAnd ? ssR>=andRatio && evR>=andRatio : ssR>=ratio || evR>=ratio)`；`tier2 = useAnd ? ssR>=tier2AndRatio && evR>=tier2AndRatio : ssR>=tier2Ratio || evR>=tier2Ratio`；tier1 优先 else tier2 addEdge；key `k='a|b'` 拆分；无 a/b 跳过；统计 tier1Edges/tier2Edges。
  - 连通分量 DFS；`comp.length>=minSize`；comp 排序；clusters 按长度降序、首元素升序。
  - 分发号通道：`walletsStat` 对象：`buys===0 && sells>0 && tokens>=distTokens` → lower; sorted。
  - `union=[...new Set(clusters.flat(), distributors)].sort()`。
  - 返回 `{clusters,distributors,tier1Edges,tier2Edges,union}`。
- main：读缓存 `pairs` 与 `meta.wallets`（缺 wallets 打印警告跳过分发号通道）；构建；打印协议行（`pair 缓存: ...`、`判据模式: ...`、`一档强边...`、`二档强边...`、`分发号...`、`大簇...`、簇大小分布、Top10、探针 `0x371903...` / `0x7154c0...`）；非 commit 不写；commit：读旧 `config/rosters/sybil-clusters.json`，`withStableGeneratedAt(prevRoster,out,now)`（共享 `scripts/shared/sybil-roster-utils.cjs`：语义未变保留旧 generatedAt 防无意义 diff）；写 `{version:1,generatedAt,note,params:{edgeMode,coThr,ratio,andRatio,minSize,tier2Co,tier2Ratio,tier2AndRatio,distTokens,source,sourceDays},clusters:[{id,size,maxCo,pairs,wallets}],distributors,wallets}`（JSON 1 空格+换行）；打印 `已写入 ...（N 簇 + M 分发号 / U 钱包）`；语义未变打印保留旧 generatedAt。
- 退出：缓存缺失/空/非法 mode exit 1；正常 0；异常?（main 无 catch，throw 退出非 0）。
- 协议行被 `parse.js` `parseSybilScanRun`/`parseSybilBuildRun` 锚定（fixture `_test_daily_parse_summary.cjs`）：正则见 `parse.js:99-157`（`[拉取] 完成：DB X 行 → 内存 Y 行`、`[Pass1] 钱包 W → 活跃（>= K token）A`、`[Pass2] token 首买索引 T，配对评估 N 次，pair 总数 P`、`[缓存] pair 统计 dump → X（P 对，M MB）`；`pair 缓存: P 条（days=D，wallets 统计 W 个|无（老缓存））`、`判据模式: edgeMode=(and|or)`、`一档强边(...): N 条`、`二档强边(...): N 条`、`分发号(零买入纯卖 tokens>=K): N 个`、`大簇(size>=K): C 个，钱包并集（含分发号）U 个`、`已写入 X（C 簇 + D 分发号 / U 钱包）`）。
- 测试锚：`test/_test_sybil_build_clusters.cjs`（真值表）、`_test_sybil_cluster_factor.cjs`、`_test_copy_roster_orphan_rescue.cjs`、`_test_daily_parse_summary.cjs`。迁移归属：纯 `buildClustersFromPairs` + `withStableGeneratedAt` 可归 `richer-analysis`/`richer-cli`；写 roster 文件属本地文件（非 DB）。

#### 2.13.3 `scripts/build-machine-wallets-roster.cjs`（84 行）
- 参数：`--write`、`--version <n>`（缺省 `(prev.version||0)+1`）、`--date <YYYY-MM-DD>`（默认 UTC today）；读 `gmgn_wallet_profiles` select address,tags order address keyset（1000/页）→ 过滤 `tags` 任一 ∈ `['arbitrager','sandwich_bot']` → address lower 去重排序 → 校验 `/^0x[0-9a-f]{40}$/`（非法 throw）；读旧 `config/rosters/machine-wallets.json`；统计 added/removed；写 `{version,note,wallets}`（非写只打印 dry）；`--write` 写文件后回读校验 version/wallets 长度；打印 `WROTE ...`；异常 `FATAL` exit 1。测试锚：无专属脚本单测（机器名单因子 `_test_mm_machine_net_buy_heavy_arm.cjs` 等）；迁移低优先级（roster 维护）。

#### 2.13.4 `scripts/daily-model-update/*`
- `run-daily.js`：cron 编排（gitSync `pull --rebase origin main` best-effort；`resumeOrStart` 查 `model_iteration_metrics`；顺序 step3→step4→step5；`done===true` 才是完成判据；running>24h 置 fail 新建；`lib/db.js` Supabase service key；step 级/per-experiment 断点；step5 自动 commit/push sybil roster 且有 sanity gate）。**边界**：依赖 `model_iteration_metrics` 表与 `/model-metrics` 页面（M6）；M3 工具迁移后，daily 编排可保留 JS 调用 Rust CLI（stdout 协议不变）或随 M6 重写；建议在 M3 只锁 `lib/parse.js` 协议与子进程 CLI 输出，不把 cron/git push 纳入 Rust CLI core（OQ-7）。
- `lib/parse.js`：纯函数零依赖，`parseTokenProfileRun` / `parseWalletProfilesRun` / `parseSybilScanRun` / `parseSybilBuildRun`（正则见 §2.5/§2.6/§2.13；全字段 null 容错）；测试 `_test_daily_parse_summary.cjs` 是协议漂移唯一防线。

---

## 3. 共享纯模块、复用已迁 crate 与新 crate 支持

### 3.1 工具依赖的共享纯模块落点

| 模块 | 源 | 归属建议 | 复用/说明 |
|---|---|---|---|
| token 分类器 + 常量 | `scripts/shared/token-classifier.js` / `classifier-constants.js` | `richer-analysis::token_classifier`（或 `richer-core` 若被多 crate 消费） | 本 spec §2.5.1 逐函数；被 `build-token-profiles`（+不迁的 OPB 参考）消费 |
| 卖腿去抖规则 | `src/strategies/StrategyEngine.js` `normalizeSellDebounce`/`normalizeSellLegDebounce`/`normalizeSellKind` | 已归 M1-T2 `richer-strategy`；迁移脚本纯函数归 `richer-strategy::sell_debounce_migration` | `migrate-sell-debounce-legs.cjs` 依赖错误文案特征串，须保持/对拍 |
| 浏览器镜像 | `src/web/static/js/sell_debounce.js`（UMD） | 静态资产（M6/原样服务）；规则单一真相=服务端 `normalize*` | `_test_sell_debounce_leg_config` G 段锁镜像一致性；Rust 迁移后 M6 静态页仍可能调用 JS 镜像，须保持与 richer-strategy 规则等价（加跨语言 fixture） |
| 条件求值 / 影响域校验 | `ConditionEvaluator.validateCondition/parseCondition/extractBuyRangeFromCondition`；`StrategyEngine.loadStrategies`；`StrategyLibraryService.validatePack/validateLegs` | `richer-strategy`（ConditionEvaluator/StrategyEngine，已 M1）；`richer-analysis::strategy_pack`（validatePack/validateLegs/module-registry/field key sets） | 三处共用 `FIELDS→ids` 口径；`getAvailableFactorIds` 由 `richer-fa` 提供（见 §3.2） |
| 策略包校验与版本注册 | `module-registry.js`、`StrategyLibraryService.validatePack` | `richer-analysis`（`module-registry` + `strategy_pack`） | 不依赖 web；M3 CLI 与 M6 web 共用 |
| 策略库 CRUD | `StrategyLibraryService`（class） | 建议抽 DB repository（`richer-cli` 共享服务模块或 `richer-web` 下移；见 OQ-3） | `deploy-*` / `migrate-*` / clone 用 `list/getById/create/update(expectedVersion)`；乐观并发 `expectedVersion` 必须保留 |
| 量化快照/观测 | cheat-snapshot/state/mapper/grade/shadow-judge/factor-responders；buy-point-snapshot/state/mapper；factor-pre-buy-check | `richer-analysis`（M3 analysis specs；core leaves 已 M1） | CLI 直接复用，不在 CLI 重写 |
| 参与者画像 | `src/market-analysis/participant-profile.js`（PP1） | `richer-analysis` | `gmgn-token-forensics` 与 BuyPointCheckService 观察段同源（`_test_participant_profile`） |
| 钱包画像 | `src/services/wallet-profile-builder.js` + low/good/tiny 三特性 | `richer-analysis` | `build-wallet-profiles` 消费；`_test_wallet_profile_builder` 锁 |
| 回合归因/官方统计 | `tmp-round-pnl.cjs::attributeRounds`；`ExperimentStatsService.calculateTokenPnL/calculateStatsFromReturns` | M2 → `richer-backtest`（`stats`） | M3 `tmp-noconv-tokens` / `exp-cleanup` 复用；`tmp-round-pnl` CLI 亦 M2 |
| Case 集合同步 | `src/web/services/CaseCollectionService.js` | 建议抽共享 core（`richer-analysis` 或独立 data crate；OQ-3） | `sync-case-collection` CLI 与 M6 web 共用；串行链/双水位/幂等语义不可改 |
| GMGN 客户端 | `src/core/gmgn-api/{base-api,portfolio-api}.js` 的最小 `getWalletStats` 面 | `richer-config` 或 `richer-analysis::gmgn_client`（OQ-2） | 只迁 Normal Auth GET；Critical Auth/其它 API 不在 M3 工具面 |
| 每日协议解析 | `scripts/daily-model-update/lib/parse.js` | `richer-cli::daily_parse`（或保留 JS 测试锁） | 正则是协议；必须与 CLI 输出同批维护 |

### 3.2 复用已迁 crate / 需要新 crate 支持

**可直接复用（M1 已 PASS）**：
- `richer-core::jsnum`：数值/`toFixed`/`Math.round`/`parseFloat`/字符串化（所有输出数值、`episodePnlBnb`、`anchorCountAt` 时间解析边界）。
- `richer-core::launch_price` / `routers` / `market_maker_types` / `sell_cap_lines` / `act_stage` / `cheat_level_scores` / `entry_small_sell_bundle` / `burst_cooldown_exit` / `swings` / `mm_shape_monitor`（M1 共享叶子/纯监测）。
- `richer-strategy`：`ConditionEvaluator`（`mine-ladder` / `golden-dog` age union / `scan-unknown` / `validatePack`）、`StrategyEngine` 归一化（`normalizeSellLegDebounce` 等）、`sell-point-type-router`（M1-T2 主体归 strategy）。
- `richer-fa`：`FourMemeFactorAggregator`（`mine-ladder` 真 FA 重放、`getFactorKeys` 490 键）与 `FactorBuilder::getAvailableFactorIds`（M1 尾/M2 归属，待确认；`scan-unknown`/`validatePack` 依赖）。
- `richer-backtest`（M2，进行中）：`ExperimentStatsService` 纯统计、`attributeRounds`、`BacktestTickCache`（M3 工具若要复用 tick 缓存需 M2 契约）、并行 runner 入口（`backtest-token-case --run` 切换）。

**需要新 crate/模块支持**：
1. **`richer-analysis`（M3）**：`token_classifier`（含 constants）、`cheat_regression_lib`、`buy_point_lib`/`mine_ladder`、`golden_dog_lib`、`strategy_pack` 校验与 `module-registry`、`participant_profile`、`wallet_profile_builder` 及三特性、`case_collection` core、`gmgn_client`（如选）；以及既有 M3 analysis 模块（cheat snapshot/grade/mapper/responders、buy-point snapshot/state/mapper、factor-pre-buy-check）。
2. **`richer-supabase`（或 `richer-cli::db`）**：目前仅纯 URL/headers/分页逻辑；M3 全部 DB 工具需要有 HTTP 执行器（带超时、重试/退避、keyset/range 查询、`.or()` 逻辑树串构造、count exact、upsert onConflict、service key 优先级、RLS 提醒）。建议扩为薄 PostgREST 客户端（保留纯层可测），CLI 工具共用。
3. **`richer-cli` 子命令族**：`cheat-regression`、`buy-point`、`golden-dog-miss`、`scan-unknown-factors`、`build-token-profiles`、`build-wallet-profiles`、`gmgn-wallet-profiles`、`gmgn-token-forensics`、`case-sync`、`strategy deploy|derive-pack|migrate-debounce`、`clone-experiment`、`exp-window`、`exp-types`、`backtest-token-case`、`exp-cleanup`、`noconv-tokens`、`daily-parse`（可选）。Frozen CLI 参数与输出协议兼容（strategy-loop/runbook 调用）。
4. **文件/流式能力**：`std::fs` 原子 tmp+rename、gzip/JSONL 流式读写（wallet profiles/GlobalTickCache/checkpoint）、CSV/BOM、目录清理；不引入异步重运行时亦可（同步 CLI + reqwest blocking/ureq 或轻量 HTTP；由 Lead 决定）。
5. **时间/随机**：`Clock` 注入（`Date.now()` 出现在 `build-wallet-profiles --days`、金狗 `horizonMs` fallback、gmgn 年龄、日志时间戳；测试需 fake clock 与 deterministic `ranAt`/`ts` 文件名可由 fixture adapter 控制）。
6. **不引入**：JevClient/LLM、narrative、gang 服务、OPB 在线分类、legacy preBuy/GMGN 门评估服务本体（但保留静态键集与字段扫描）。

---

## 4. 切片建议（依赖拓扑序，供 Lead/PM 拆卡）

1. **M3-T0 基础**：PostgREST 执行器/分页重试（`richer-supabase`/`richer-cli`）、`richer-core::jsnum` 集成、协议/退出码/原子写公共库、`token_classifier` 纯迁移 + fixture（可先于其它工具，独立）。
2. **M3-T4** `scan-unknown-factors`（最小只读、依赖 ConditionEvaluator+FA key set+静态 PB/GM 键；先抽公共 `validate_condition_fields`）。
3. **M3-T3** `golden-dog-miss`（lib 纯 + run 只读；依赖 point-type-router 激活表 + ConditionEvaluator age union + FA mine-ladder）。
4. **M3-T1** `cheat-regression`（lib 先；run 的确定性半 + `--dry`/`--answers` 重放；依赖 cheat snapshot/grade/mapper/shadow judge）。
5. **M3-T2** `buy-point`（lib + mine-ladder 先；build-set/build-set-signals + run 确定性半；依赖 FA 全量 + buy-point snapshot/state/mapper + factor-pre-buy-check）。
6. **M3-T8** 策略包/克隆工具（先迁 `validatePack` 纯函数与 `deriveFactorPack`/`migrateSellLeg` 纯函数；再 deploy/migrate/clone/tmp-mm-set-window/tmp-noconv-exptypes；需 StrategyLibrary repo + PACK 内容构建器）。
7. **M3-T5** `build-token-profiles`（在 T0 分类器与 PostgREST 后；协议锁）。
8. **M3-T6** `build-wallet-profiles`（GlobalTickCache/Streaming/spill/checkpoint 较复杂；依赖 wallet-profile-builder 纯模块先迁）。
9. **M3-T10** `backtest-token-case`（需 M2 回测引擎/runner 入口就绪；`--run` 接 `ENGINE=rust` 或 JS shim）。
10. **M3-T9** `case-sync`（需 CaseCollectionService 抽共享 core 与 M6 协调）。
11. **M3-T11** `exp-cleanup` + `tmp-noconv-tokens`（破坏性；依赖 M2 统计、tmp-round-pnl；必须保留所有安全断言，真实库操作需用户裁定/Lead 演练）。
12. **M3-T7** GMGN 两工具（外部 API 配额/写表；依赖最小 GMGN 客户端 OQ-2；可放最后或过渡保留 JS）。
13. **M3-T12** daily 关联（sybil/机器名单/run-daily；建议随 M6/运维决策或单独低优切片）。

**每片验收门槛（通用）**：
- Rust 纯函数单测 + JS↔Rust fixture 对拍（`scripts/rust-parity/compare.cjs`，非浮点逐位、浮点 ≤1e-9、缺失≠null）。
- CLI 协议测试：`--help`/缺参/未知参/各退出码；stdout 关键行逐字比对；文件产物字节/归一化比对；DB 交互以 fake PostgREST（参照 `_test_build_token_profiles.cjs` 的迷你 PostgREST 桩）验证查询形状/批大小/重试/续跑；不得联网。
- 现役 182 runbook 兼容：strategy-loop 脚本调用参数与 stdout 标记（`NEW_ID=`、`SET_WINDOW_OK`、`TOKENS_RESULT=`、`━━ uuid ━━`、daily 协议行）保持不变。
- 改动涉及 `active:false` pointType/臂时按红线做逐项临时开启对拍（本工具链主要消费启用表，不定义新臂；涉及 `point-type-router` 读取以注册表为准）。

---

## 5. 风险 / 缺口 / OPEN-QUESTION

| ID | 类型 | 内容 | 建议默认 |
|---|---|---|---|
| OQ-1 | 边界 | Jev v1 不迁，但 `cheat-detection/run.mjs` / `buy-point/run.mjs` 非 dry 全量路径真调 `JevClient` 取观测答案 | 默认迁“确定性半 + `--dry`/`--answers` 重放”；实时 Jev 路径保留 JS sidecar 到 M7；不伪造答案入库。请 Lead 确认 |
| OQ-2 | 边界 | Gate 0 未迁引擎 `gmgnWalletStats` 服务；但 `build-gmgn-wallet-profiles` / `gmgn-token-forensics --fetch-miss` 需要 GMGN 离线 HTTP 客户端 | 默认在 `richer-cli`/`richer-analysis` 迁最小 `getWalletStats`；若拒绝，过渡保留 JS 回填 |
| OQ-3 | 归属 | `StrategyLibraryService`、`CaseCollectionService`、`ExperimentFactory` 现属 `src/web/services`（M6），M3 CLI 依赖其 DB 语义 | 默认把纯校验/同步核心抽到 `richer-analysis`（Repository trait 注入），CLI 与 M6 共用；避免 CLI→web 依赖环 |
| OQ-4 | 运维 | `deploy-trading-strategy.cjs` 的 `PACK_DEFINITION` 几乎每次策略 loop 变更；Rust 硬编码需要随每次发布重编 | 默认内容与条件构建器同源放 Rust，保留校验/对拍；过渡期允许 JS 部署通道双轨，由 Lead 决定切换点 |
| OQ-5 | 语义 | `migrate-sell-debounce-legs.cjs` 仅含 conflict/invalid 腿时 `changed=false` 导致 CLI 误报“已全部合规”；`tmp-round-pnl --tokens` 未实现（no-op）；`tmp-noconv-tokens` 的 `firstType` 实际取 rounds[0].type；`gmgn-token-forensics --anchor` 不配 `--window` 不过滤；`build-gmgn-wallet-profiles num(null)` 会变 0 | 按 Lead 默认「严格复刻 JS 历史遗留」，逐项登记 `divergence.json`；是否修复交用户裁定（不可静默改） |
| OQ-6 | 集成 | `backtest-token-case --run` 写死 `node src/run-engine.js` 且 detached；M2 切 `ENGINE=rust` 后入口变化 | 默认改调 M2 单任务入口/`richer-cli backtest`；保留 `--timeout-min`/状态轮询/终态拒绝重跑语义 |
| OQ-7 | 边界 | daily `run-daily.js` 的 cron/git commit/push/model_iteration_metrics 属运维+web 页面，是否纳入 M3 CLI | 默认不迁编排；只锁 `lib/parse.js` 协议与子工具输出；后续可让 JS 编排调用 Rust CLI |
| OQ-8 | 性能/DDL | `build-wallet-profiles` 全表 id 游标两遍在 20M 行护栏下可能数小时；`gmgn_wallet_profiles` 需 DDL `migrations/create_gmgn_wallet_profiles.sql` 先建；`case_ticks/case_events` 需 DDL 先于 M3 CLI 写库 | 迁前核对 DDL 已存在（红线 4）；大窗跑 182 并留日志/可观测 |
| OQ-9 | 回归集 | `scripts/cheat-detection/fixtures.json`（366 案）与 `scripts/buy-point/sets/*.json` 是内容资产；Rust CLI 必须能读写同 schema，不能改历史字段 | 读旧写新保持 schema 逐键一致；fixture 级对拍（libm 数值差异按 1e-9） |
| OQ-10 | 测试矩阵 | `test-matrix.json` 初分类 `suggestedCrate` 非权威（如 `clone_experiment` 建议 `richer-strategy` 但依赖 analysis 的 point-type-router；`exp_cleanup_tool` 建议 `richer-backtest` 实为 CLI 纯函数） | 在 M3 任务卡中由 Lead 同步改 test-matrix/ledger，勿按初分类机械放 crate |

**其它缺口**：
- 无专属 CLI 测试的工具：`build-wallet-profiles`（仅 builder/parse）、`build-gmgn-wallet-profiles`、`gmgn-token-forensics`、`scan-unknown-factor-conditions`、`backtest-token-case`、`tmp-mm-set-window`、`tmp-noconv-exptypes`、`tmp-noconv-tokens`、`sync-case-collection`（service 有测、CLI 无）、`deploy-*`/`migrate`（纯函数有测）+ `GlobalTickCache`。迁移时需补纯函数/ fake DB fixture。
- `golden-dog-miss` / `build-set-signals` / `gmgn-token-forensics` 的某些查询无次级排序（`order('created_at')`/`order('block_time')` + range）存在同时间戳跨页滑窗理论风险；按现状复刻并记录（若要修需 Lead 同意 + divergence）。
- `golden-dog-miss` 的 `fetchFirstBuys`（在 cheat runner）limit 1000 无分页；大实验可能截断（源码现状）。
- `scripts/tmp-noconv-tokens.cjs` 的 signals 查询未 select `id` 但按 `order('created_at').order('id')` 排序/range 翻页；与 `tmp-round-pnl` 类似存在 >1000 行风险；Rust 复刻或按 M2 ST-OQ-9 一并修（需登记）。

---

## 6. 验收清单与测试锚

### 6.1 纯函数/对拍 fixture 建议（测试零 DB 零网络）

| fixture id | 覆盖对象 | 必含边界/反例 |
|---|---|---|
| `tools.token_classifier` | `classifyToken` / `findFlashCrashPeriod` / `findBlockDump` / `computeTickMetrics` / `computeFirstIdleVisibleAt` / `mapDbTickRow` | 阈值恰线；闪崩窗 8s/继承价；blockDump 连续块/不看回弹/同秒块排序；high_mcap_wash ratio/暴力 block 降级；low_activity<10；无可用价→null 涨幅；flip 1e-9；vis null/双触发取早；bsc-v3 诊断 reason 文案 |
| `tools.cheat_fixtures_validate` | `loadAndValidateFixtures` | 重复 CD/重复 addr#anchor/非法 verdict/pattern/cheatProb/缺 expectSince/缺 expect |
| `tools.cheat_anchor_count` | `anchorCountAt` | 恰边界含；倒退行；非法日期→0 |
| `tools.cheat_obs_anchors` | `OBS_ANCHOR_KEYS` 映射 `obsAnchors` | `burstMaxGapSec←maxGapSec`；缺失→null；全键数 |
| `tools.cheat_run_dry` | `runCase --dry` 快照/state/grade/shadow | ZERODAY 66 tick；capped；锚不足 fail-loud |
| `tools.cheat_replay` | `replay.mjs` 观测组装 | 缺 answersRaw 跳过；旧档 ext 缺→null；未知桶 throw；sbw 旧档断代 null |
| `tools.buy_point_lib` | `dedupeBuySignals`/`sliceAsOf`/`computeForwardReturns`/`buildEpisodes`/`episodePnlBnb`/`buildTradePoints`/`filterByCheatGrades`/`quoteTokenOf` | 恰 window 秒不保留；窗半开；可靠价<2→null；卖先于买→null；qty 1e-9 闭合；priceBnb 仅 BNB；outlier 跳过；乱序收敛 |
| `tools.mine_ladder` | `mineLadderPoints` | L 段 5 买 1 卖；首触发；tC 零；解析失败 throw；空输入；digest 9 键；`token_address` 缺失 throw |
| `tools.golden_dog_lib` | `selectGoldenDogs`/`isFastGraduation`/`computeLegsAgeUnion`/`classifyMissBySignals`/`classifyZeroSignalSubBucket`/`normalizeSignal`/`legsForReplay`/`pickEarliestShouldBuy`/`toCsv`/`fmtGateRow` | 阈值恰线；分类缺→排除；span<4 含 0/3、4 算金狗、负/缺 fail-open；A/B/C/D；D1/D2/D3_OR_D4；旧链 pass=null；BOM/转义 |
| `tools.scan_unknown_factors` | CLI 扫描（fake DB） | FA/PB/GM 分集；语法错；互斥 finding；strategyId 缺包；旧形状；干净/命中退出码 0/1 |
| `tools.build_token_profiles` | classifier+CLI 流式/续跑 | 复用 `_test_build_token_profiles` A–F 场景；协议行；指纹不符拒跑；半途块不记块号 |
| `tools.global_tick_cache` | `GlobalTickCache.forEachTick` | MISS/FRESH/STALE；columnsTag 漂移；size 失配；表回缩；损坏删 cache；visit throw 清 tmp；背压 |
| `tools.build_wallet_profiles` | 阶段输出/行 schema | 阶段协议行；dry-run 无写；--resume；MAX_TOTAL_TICKS；bucketOf 哈希；maxBt data_through |
| `tools.daily_parse` | `parseTokenProfileRun`/`parseWalletProfilesRun`/`parseSybil*` | 复用 `_test_daily_parse_summary` fixtures；错缩进/进度行不误匹配 |
| `tools.gmgn_profiles_row` / `tools.gmgn_rate_limit` | apiRow / 429 退避/退出码 | 空数据行；null→0 语义；MAX_BAN；fail ratio |
| `tools.participant_profile` | `selectTopBuyers`/`aggregateParticipantProfile` | 复用 `_test_participant_profile` A/B |
| `tools.deploy_factor_pack` | `deriveFactorPack` | 复用 `_test_factor_responders` E2 |
| `tools.migrate_sell_debounce` | `migrateSellLeg`/`migratePackSellLegs` | 复用 K1–K15；主包 40 腿 |
| `tools.clone_experiment` | 13 个纯函数 | 复用 `_test_clone_experiment` A–N；深合并保键；等值零噪音；pointTypes/point-type-quota/sellPolicy 脏值 throw |
| `tools.exp_cleanup_pure` | `selectCandidates`/`parseArgs`/`isTransientError`/`chunkArray`/pool/limiter/md5 | 复用 `_test_exp_cleanup_tool`；before 严格小于；keep/不在库；batch 1..400 |
| `tools.noconv_tokens_match` | `tmp-noconv-tokens` 匹配规则 + `attributeRounds` | 3s 内/外、100ms 早于成交、MATCH_MS、无匹配 throw、对账 EPS |
| `tools.round_pnl` | `attributeRounds`（M2） | 复用 `_test_round_pnl` A–F；dust 分歧记录 |
| `tools.case_collection_sync` | `CaseCollectionService` 同步/水位/串行/failed | 复用 `_test_case_collections_service` C–J；fake PostgREST |
| `tools.backtest_token_case_create` | cfg 组装（纯函数抽取） | 防呆三条件；tokenAddresses；buySignalMaxPerToken≥腿数；schema 对拍 |

### 6.2 退出码速查（须逐工具测试）

| 工具 | 0 | 1 | 2 | 其它 |
|---|---|---|---|---|
| `cheat-detection/run.mjs` | 全过/dry/列表/add/update 成功 | 失败/异常/归档无判读/实验基线 hadError | 参数/fixtures 校验/case 缺失/--add 校验 | — |
| `cheat-detection/replay.mjs` | 成功 | 顶层异常（未捕获） | 参数形状/fixtures/存档缺失/--show 无行 | — |
| `buy-point/build-set.mjs` | 成功 | 句跑失败：超 limitExp/地址非法/trades>2000/校验失败/顶层 catch | 用法/参数非法/缺实验/实验不存在 | — |
| `buy-point/run.mjs` | 成功/dry | 非 dry 有 failed 或 results 空/顶层 catch | 用法/缺 set/set 不存在/only 不存在 | — |
| `buy-point/build-set-signals.cjs` | 成功 | 缺 --set/信号>LIMIT/异常 | — | — |
| `golden-dog-miss/run.mjs` | 成功/dry | usage/互斥/FATAL | — | **2=部分深挖失败**；总 exit 规则：`partialFail?2:0` |
| `scan-unknown-factor-conditions.cjs` | 干净 | 有 finding/查询 FATAL | — | — |
| `build-token-profiles.cjs` | 成功 | 参数/实验不存在/查询/写库/指纹拒跑 | — | — |
| `build-wallet-profiles.cjs` | 成功/dry/resume | 参数校验/ckpt 缺/护栏/写库等 throw | — | — |
| `build-gmgn-wallet-profiles.cjs` | 成功/dry/**空钱包** | 参数/预检/API fatal/失败率>20% | **连续 MAX_BAN 限流停机** | **3=upsert 失败停机** |
| `gmgn-token-forensics.cjs` | 成功 | 无 ticks/顶层 throw | — | — |
| `tmp-round-pnl.cjs` | 成功 | 异常 | 无 expId 用法 | — |
| `tmp-noconv-tokens.cjs` | 成功 | `TOKENS_FATAL` | — | — |
| `sync-case-collection.cjs` | 成功/无待同步/列表 | 参数/集合/成员不存在/异常 | **部分票失败** | — |
| `deploy-trading-strategy.cjs` | 成功/dry/SKIP | validatePack 不过/FATAL | — | — |
| `deploy-factor-generation-pack.cjs` | 成功/dry/SKIP/等价不入库 | 校验失败/FATAL | — | — |
| `migrate-sell-debounce-legs.cjs` | 成功/dry/无计划 | FATAL | — | — |
| `clone-experiment.cjs` | 成功/dry | --no-gates/参数/fail-fast/FATAL | — | — |
| `tmp-mm-set-window.cjs` | 成功 | FATAL | — | **9=断言/写前/回读失败** |
| `tmp-noconv-exptypes.cjs` | 生效表相符 | EXC | 用法/重复 | **8=不符；4=实验缺失** |
| `backtest-token-case.cjs` | 成功/dry/run 终态/超时 | usage/防呆/FATAL | — | — |
| `exp-cleanup.cjs` | dry/成功/help | 参数/断言/FATAL/安全核对 | — | **3=readback bad；4=remain/failed 非 0** |
| 旧 exp-cleanup-* | 成功 | archive/readback throw | list/readback 缺参 | **delete `die`=9** |
| `build-sybil-clusters.cjs` | 成功/dry/未写 | 缓存缺/空/非法 mode | — | — |
| `build-machine-wallets-roster.cjs` | 成功/dry | FATAL/非法地址 | — | — |

---

## 7. 台账 / test-matrix 同步清单（建议 PM/Lead 落）

- `ledger.json` → `tools.cli` 建议 `js` 列表扩为：`scripts/cheat-detection/{run,lib,replay}.mjs`、`scripts/buy-point/*`（排除 tmp-*）、`scripts/golden-dog-miss/*`、`scripts/scan-unknown-factor-conditions.cjs`、`scripts/build-token-profiles.cjs`、`scripts/build-wallet-profiles.cjs`、`scripts/build-gmgn-wallet-profiles.cjs`、`scripts/gmgn-token-forensics.cjs`、`scripts/sync-case-collection.cjs`、`scripts/deploy-trading-strategy.cjs`、`scripts/deploy-factor-generation-pack.cjs`、`scripts/migrate-sell-debounce-legs.cjs`、`scripts/clone-experiment.cjs`、`scripts/backtest-token-case.cjs`、`scripts/exp-cleanup*.cjs`、`scripts/tmp-{round-pnl,noconv-tokens,mm-set-window,noconv-exptypes}.cjs`、`scripts/shared/{token-classifier,classifier-constants}.js`（以及可选的 daily sybil/parse 依赖），并标注各自归属 crate/子切片。
- `test-matrix.json`：
  - `cheat_detection_lib` → `richer-analysis`（或 cli 纯模块）
  - `buy_point_lib` / `golden_dog_miss` / `build_token_profiles` / `daily_parse_summary` / `wallet_profile_builder` / `participant_profile` / `cheat_shadow_judge` / `unknown_factor_reject` / `strategy_library_validate_legs` / `strategy_pack` / `case_collections_service` → `richer-analysis`（+ 对应 CLI fixture）
  - `clone_experiment` → 建议改 `richer-analysis`/`richer-cli`（当前 `richer-strategy` 会造成 `strategy→analysis` 环，需 Lead 签字）
  - `sell_debounce_leg_config` → `richer-strategy`（N1/N2 核心）+ `richer-cli`（迁移脚本纯函数）+ `richer-web`（页面镜像测试段）
  - `exp_cleanup_tool` → `richer-cli`（当前 `richer-backtest` 初分类仅启发式，需 Lead 调整）
  - `round_pnl` → `richer-backtest`（M2，已覆盖）
  - `backtest_token_filter` → `richer-backtest`（引擎侧，非本 CLI）
- `pointtype-arm-matrix.json`：本工具链不新增 pointType/sellPointType/门臂/FA 因子键；但 `deploy-trading-strategy` 内容锁、`clone-experiment` 激活表转换、`tmp-noconv-exptypes` 必须对所有 29 pointType/7 sellPointType 测试覆盖；若工具侧读到 `active:false` 类型/臂，按矩阵逐项参数化测试。

---

## 附录 A：条件字段校验键集（基线 `093732b3` 本机零 DB 探针）

- **FA (`FactorBuilder.getAvailableFactorIds()`, 490 键)**：硬编码 legacy 键（基础/tick 趋势/holder 趋势等）∪ `FourMemeFactorAggregator.getFactorKeys()`（490）。Rust 以 `richer-fa` 的 `get_factor_keys()` 为单一真相；若 FA 键数/集合与 490 不一致必须 fail-loud（对照探针快照），不得静默少键。
- **PB (`PreBuyCheckService.getConditionFactorKeys()`, 82 键)**（legacy preBuy 服务不迁，键集作为静态常量保留）：
  `earlyTraderBlacklistCount, earlyTraderWhitelistCount, earlyTraderUniqueParticipants, earlyTraderBlacklistRatio, earlyTraderCanBuy, earlyTradesChecked, earlyTradesHighValueCount, earlyTradesHighValuePerMin, earlyTradesCountPerMin, earlyTradesVolumePerMin, earlyTradesWalletsPerMin, earlyTradesTotalCount, earlyTradesVolume, earlyTradesUniqueWallets, earlyTradesDataCoverage, earlyTradesFilteredCount, earlyTradesFinalLiquidity, earlyTradesDrawdownFromHighest, earlyTradesNetBuyRatio, earlyTradesNetBuyCovered, earlyTradesUniformBuyWallets, earlyTradesUniformBuyClusterN, earlyTradesUniformBuyClusterRatio, earlyTradesUniformBuyCovered, earlyTradesPerWallet, earlyTradesMaxWalletTrades, earlyTradesSniperHoldingPct, earlyTradesSniperWallets, earlyTradesSniperHolders, earlyTradesSniperCovered, earlyTradesTop1BuySharePct, earlyTradesTop1BuyBnb, earlyTradesBuyBnb, earlyTradesTop1BuyCovered, earlyTradesRouterPct, earlyTradesRouterCovered, earlyTradesRouterLowSideSeen, earlyTradesRouterRejectCount, earlyTradesActualSpan, earlyTradesRateCalcWindow, earlyTradesNoInnerData, walletTop3VolumeRatio, walletTop1VolumeRatio, walletTop3TradeRatio, walletTop1TradeRatio, walletDiversityIndex, oneShotBuyerRatio, maxBlockBuyRatio, maxBlockNumber, maxBlockBuyAmount, walletLabelHasFresh, walletLabelProfitableRatio, walletLabelBuySellRatio, walletLabelMatchCount, walletLabelOnlyBuyRatio, creatorIsNotBadDevWallet, strongTraderNetPositionRatio, strongTraderTotalBuyRatio, strongTraderTotalSellRatio, strongTraderWalletCount, strongTraderTradeCount, strongTraderSellIntensity, drawdownFromHighest, buyRound, lastPairReturnRate, platform, narrativeRating, narrativeCorpusLagSec, earlyReturn, gmgnUserPct, narrativeLeaderHot, narrativeLeaderCount, narrativeLeaderMaxMultiple, gmgnIssuerTokenCount, gmgnBundlerWalletRatio, gmgnRiskCovered, gmgnVisitingCount, tweetAuthorType, dataCollectionRound, strictSameNameTokenCount, strictSameNameSearchCount, strictSameNameMaxFDV`
- **GM (`GmgnRiskCheckService.getConditionFactorKeys()`, 28 键=`GMGN_CONDITION_FACTOR_KEYS`)**：
  `gmgnIssuerTokenCount, gmgnBundlerWalletRatio, gmgnRiskCovered, gmgnVisitingCount, narrativeCategory, gmgnBuyWallets, gmgnBuyVolumeBnb, gmgnVisitorsPerBuyer, gmgnVisitorsPerBuyBnb, marketCap, gwpCovered, gwpSelected, gwpProfiled, gwpFailed, gwpCreatedClusterWallets, gwpCreatedClusterBnbPct, gwpMirrorClusterWallets, gwpNearMirrorClusterWallets, gwpFundSrcClusterWallets, gwpYoungCount, gwpYoungBnbPct, gwpFreshCount, gwpFreshBnbPct, gwpMinWalletAgeDays, gwpGmgnUserPct, gwpLeadMs, gwpJoinMs, gwpRefetchCount`
- 备注：`narrativeCategory`/`gmgn*` 等键在 FA 域内亦有投影/默认值（见 M1 spec）；scanner 分集必须保持，不可用 FA 集替代 PB/GM 集，反之亦然。

## 附录 B：关键测试文件索引（本 spec 涉及）

- `test/_test_cheat_detection_lib.cjs`、`_test_cheat_shadow_judge.cjs`、`_test_cheat_detection_service.cjs`、`_test_cheat_grade.cjs`、`_test_cheat_mem_pull_ticks.cjs`
- `test/_test_buy_point_lib.cjs`、`_test_buy_point_check_service.cjs`
- `test/_test_golden_dog_miss.cjs`
- `test/_test_build_token_profiles.cjs`、`_test_daily_parse_summary.cjs`
- `test/_test_wallet_profile_builder.cjs`、`_test_wallet_scorer.cjs`、`_test_tpa_gate.cjs`、`_test_tpa_conviction.cjs`
- `test/_test_participant_profile.cjs`、`_test_gmgn_profiled_pct.cjs`、`_test_gmgn_wallet_stats_layer.cjs`、`_test_gmgn_wallet_stats_service.cjs`
- `test/_test_round_pnl.cjs`、`_test_experiment_stats_fifo.cjs`（M2）
- `test/_test_case_collections_service.cjs`
- `test/_test_clone_experiment.cjs`、`_test_strategy_pack.cjs`、`_test_strategy_library_validate_legs.cjs`、`_test_unknown_factor_reject.cjs`、`_test_sell_debounce_leg_config.cjs`、`_test_sellside_s2_legs.cjs`、`_test_t440_sell_split_legs.cjs`、`_test_factor_responders.cjs`
- `test/_test_exp_cleanup_tool.cjs`
- `test/_test_backtest_token_filter.cjs`、`_test_backtest_case_channel.cjs`
- 关联：`_test_sybil_build_clusters.cjs`、`_test_copy_roster_orphan_rescue.cjs`、`_test_copy_wallet_roster_factors.cjs`、`_test_mm_machine_net_buy_heavy_arm.cjs`
