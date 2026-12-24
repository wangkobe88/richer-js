# QA 预审报告：M3 analysis-tools spec（离线/策略迭代 CLI 工具链）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对 `git diff 093732b3..HEAD -- scripts/{cheat-detection,buy-point,golden-dog-miss,wallet-profiles,daily-model-update,...}` 对目标脚本及 `src/market-analysis/*`、`src/services/wallet-profile-builder.js`、`src/web/services/{StrategyLibraryService,CaseCollectionService}.js` 为 0 字节
- 当前工作区 HEAD：`5744dfdc`（审阅期间并行会话推进文档/其他 crate；目标脚本未变）
- 审阅对象：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/tools/analysis-tools.md`（859 行）
- 上游参照：`docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md`（M2 权威边界）、`docs/rust-migration/active-surface.md`、`docs/rust-migration/ledger.json`、`docs/rust-migration/test-matrix.json`、`docs/rust-migration/specs/richer-strategy/strategy-engine-legs.md`、`docs/rust-migration/specs/richer-analysis/point-type-routing.md`、`rust/crates/**`
- 方法：逐节对照 JS 源码/DB 表结构与既有零 DB 单测；独立运行零 DB/零网络的 `--help`/`--list`/无参 usage 探针与 Node 探针；只写本报告，不改 spec/代码，不 commit，不执行任何重 DB 查询或写库。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `specs/tools/analysis-tools.md` | **NEEDS-FIX** | 工具面覆盖、PACK 内容探针、16 个既有零 DB 单测与多数协议行/参数与源码一致；但存在**两处查询列名错误**、**`build-set` ladder 查询已删列 `legs`**、**cheat runner `--dry`/`--add --dry` 语义反写**、**golden-dog 部分失败退出码与源码不符**、**build-set-signals 错误处理写反**、**分类器阈值/字段/边界不准确**、**Rust 归属与已落盘 M1-T2 代码直接冲突且环判断失实**、**OQ-1/3/4 未按 Lead 裁定闭合**、**排除清单漏现役 smoke/backfill 且计数含非脚本文件**，以及若干退出码/幂等/批量约束偏差。 |

> **实测要点**：16 个既有零 DB 单测全部 rc=0（含 `_test_cheat_detection_lib` 660 断言、`_test_buy_point_lib`、`_test_golden_dog_miss` 32 断言、`_test_build_token_profiles` 61 断言、`_test_wallet_profile_builder` 103 断言、`_test_participant_profile` 19/0、`_test_cheat_shadow_judge` 22/0、`_test_clone_experiment` 117/0、`_test_exp_cleanup_tool` PASS、`_test_sell_debounce_leg_config` 282/0、`_test_strategy_pack` 88/0、`_test_case_collections_service` 39/0 等）；`cheat-detection/run.mjs --list` 实测 366 案、末案 CD425；PACK_DEFINITION 探针买 22 / 卖 40 腿、键集 `buyLegs/sellLegs/modules`、modules `factorCheck:v1,cheatCheck:v2,actFrontGate:v2,buyPointCheck:v2,pointType:v1` 与 spec 一致；FA/PB/GM 键集探针 490/82/28；PT333/SPT8/FP183/CF1/AF3/BPF3/D3.81/BP69/G24/bsc-v3 均一致；但下述 blocking 项会影响实现、fixture 录制与验收口径。

---

## 0. 本次实测与探针记录（可复现）

### 0.1 文件清单/行数/资产

| 探针 | 结果 |
|---|---|
| 逐文件 `wc -l` | 与 spec §0.2 表格一致：cheat `584/151/148`；buy-point `602/232/110/222/126`；golden-dog `492/278`；scan-unknown `124`；build-token `315` + classifier `710` + constants `77`；build-wallet `362` + lib `453` + builder/三特性 `395/147/129/48`；gmgn `270/169`；round-pnl/noconv `186/79`；sync-case `108`；deploy/migrate/clone 系列 `982/165/206/665/41/29`；backtest-token-case `289`；exp-cleanup `516+65+33+98+52`；scan/sybil/machine/run-daily `335/267/84/124` |
| `scripts/tmp-*` | `find scripts -type f -name 'tmp-*'` = **1078**（顶层 670 / cheat-detection 243 / buy-point 158 / 其它 7）；但 1078 中含非脚本文件：`scripts/cheat-detection/data/tmp-*.json` ×3、`tmp-t265c-trace-cuts.py`、`tmp-100-review-set.txt`、`tmp-t315-gates`（无扩展名） |
| tmp 其它目录 7 项 | `scripts/gmgn-kol/tmp-{smartmoney-accumulate,xiaosi-detail,smartmoney-probe}.cjs`、`scripts/mm-gate-audit/tmp-x26-trades-dump.cjs`、`scripts/cheat-detection/data/tmp-{g9-tickets,coop-buy-stats,g8-baseline-grades}.json` |
| 现役被 CLAUDE.md 点名的 `tmp-*` smoke | `scripts/tmp-signals-five-layer-smoke.cjs`、`tmp-signals-sell-gate-smoke.cjs`、`tmp-signals-trade-focus-smoke.cjs`、`tmp-signals-window-ticks-smoke.cjs`、`tmp-signals-leg-lookup-realdom.cjs`、`tmp-famous-group-tooltip-realdom.cjs` 均存在且为现役变更必跑项（另见 `tmp-signals-gmgn-prebuy-smoke.cjs` / `tmp-trader-detail-realdom.cjs` 存在） |
| 资产存在性 | `fixtures.json` 366 案末 CD425；`fixtures/zeroday-66.json` 在场；`scripts/buy-point/sets/*.json` 17 个；`migrations/create_gmgn_wallet_profiles.sql` 在场 |

### 0.2 可执行 CLI 探针（全部零 DB）

| 命令 | rc | 实测输出 | 对照 spec |
|---|---:|---|---|
| `node scripts/cheat-detection/run.mjs --list` | 0 | `作弊盘回归集共 366 票：`（367 行，末 CD425） | §2.1.4 一致 |
| `node scripts/deploy-trading-strategy.cjs`（缺省 dry） | 0 | 买 22 腿 / 卖 40 腿；stall 在包；burstCooldown=关；modules 五键同上 | §2.10.1 一致 |
| `node scripts/migrate-sell-debounce-legs.cjs --help` | 0 | 打印用法 | §2.10.3 一致 |
| `node scripts/deploy-factor-generation-pack.cjs --help` | 0 | 打印用法 | §2.10.2 一致 |
| `node scripts/exp-cleanup.cjs --help` | 0 | 打印用法 | §2.12.1 一致 |
| `node scripts/tmp-mm-set-window.cjs`（无参） | 9 | stderr `ABORT 用法：...` | §2.10.5 一致 |
| `node scripts/tmp-noconv-exptypes.cjs`（无参） | 2 | stderr 用法 | §2.10.6 一致 |
| `node scripts/backtest-token-case.cjs`（无参） | 1 | usage | §2.11 一致 |
| `node scripts/clone-experiment.cjs`（无参） | 1 | usage | §2.10.4 一致 |
| `node scripts/golden-dog-miss/run.mjs`（无参） | 1 | usage | §2.3.2 一致 |
| `node scripts/buy-point/run.mjs`（无参） | 2 | 用法 | §2.2.4 一致 |
| `node scripts/buy-point/build-set.mjs`（无参） | 2 | 用法 | §2.2.3 一致 |
| `node scripts/buy-point/build-set-signals.cjs`（无参） | 1 | 用法 | §2.2.5 一致 |
| `node scripts/build-token-profiles.cjs`（无参） | 1 | `须给 --experiment <experimentId> 或 --days <N>（可同时给）` | §2.5.2 一致 |

### 0.3 既有零 DB 单测（全部运行，未联网）

`_test_cheat_detection_lib`（660 断言 rc0）、`_test_buy_point_lib`（rc0）、`_test_golden_dog_miss`（32 条 rc0）、`_test_build_token_profiles`（61 通过 rc0）、`_test_daily_parse_summary`（ALL PASS）、`_test_wallet_profile_builder`（103 passed）、`_test_participant_profile`（19/0）、`_test_cheat_shadow_judge`（22/0）、`_test_clone_experiment`（117/0）、`_test_exp_cleanup_tool`（PASS）、`_test_round_pnl`（19/0）、`_test_sell_debounce_leg_config`（282/0）、`_test_unknown_factor_reject`（24/0）、`_test_strategy_library_validate_legs`（81/0）、`_test_strategy_pack`（88/0）、`_test_case_collections_service`（39/0）。**基线无红灯。**

### 0.4 独立 JS/Node 探针（反例证据）

| 探针 | 实测结果 |
|---|---|
| `token-classifier.js` 窗边界（`t=0 p=1`, `t=8000 p=0.4`, peakTimeMs=0） | `findFlashCrashPeriod` 命中 `{peakTime:0,peakPrice:1,floorTime:8000,floorPrice:0.4}`（说明窗左界闭合；`while(left<j && pts[left].t < tj-W)` 保留恰 `tj-W` 点） |
| `classifyToken` 12 tick 夹具 | 返回 `classInfo` **13 键**（`maxMarketCap,uniqueTraders,totalBuyBnb,totalSellBnb,priceChangePct,drawdownFromHighestPct,highestPriceBnb,highestPriceUsd,buyCount,sellCount,tickCount,peakTimeSeconds,hasFlashCrash`） |
| `classifyFromMetrics` 硬编码阈值 | `token-classifier.js:531` 判 `maxMarketCap < 9000`（非 config）；`:544` 判 `< 6000`（非 config）；`peakSeconds` 走 `config.pumpDumpPeakSeconds` |
| async 返回值是否成为退出码 | `node -e "async function f(){return 2} f().catch(()=>{});"` → `rc=0`；`golden-dog-miss/run.mjs:427/437/492` 同形（`main().catch(...)` 忽略返回值） |
| FA/PB/GM 键集 | `getAvailableFactorIds()` 490；`PreBuyCheckService.getConditionFactorKeys()` 82；`GmgnRiskCheckService.getConditionFactorKeys()` 28 |
| 注册表/版本 | PT333（29 类型，inactive 18）/ SPT8（7 类型）/ FP183 / CF1 / AF3 / BPF3 / D3.81 / BP69 / G24 / `bsc-v3` |
| PACK_DEFINITION | 买腿 22、卖腿 40、priority/pointType 顺序、modules 五键、顶层键仅 `buyLegs/sellLegs/modules` 均与 spec 一致 |

### 0.5 Rust 工作区现状核对（与 spec 归属直接相关）

- `rust/crates/richer-strategy/src/strategy/{validate.rs,pack.rs,module_registry.rs,point_type.rs,sell_point_type.rs,constants.rs}` 已落盘（M1-T2）：`validate_pack`/`validate_legs`、`assert_module_key`/`resolve_modules`、`resolve_point_type_override`/`resolve_point_type_card_quota`/`effective_point_type_active`、`resolve_sell_point_type_override`/`resolve_sell_point_type_policy_override`、`get_available_factor_ids`/`PRE_BUY_CONDITION_FACTOR_KEYS`/`GMGN_CONDITION_FACTOR_KEYS` 等均已存在并从 `richer-strategy/src/strategy/mod.rs` 重导出。
- `rust/crates/richer-analysis/src/lib.rs` 仅 5 行（M0 skeleton，`CRATE_NAME`/`MIGRATION_STATUS`）。
- 依赖现状：`richer-strategy`、`richer-analysis` 均仅依赖 `richer-core`；`richer-cli` 仅依赖 `richer-strategy`；`richer-strategy` 并未依赖/消费 `richer-analysis`。
- `docs/rust-migration/specs/richer-analysis/point-type-routing.md` 头部（L6）明写：“注册表/校验/覆盖层已由 M1-T2 落在 `richer-strategy`（`strategy/{point_type,sell_point_type,module_registry}.rs`）”；其 §0.1 逐项标注 `POINT_TYPES`/`resolvePointTypeOverride`/`effectivePointTypeActive` 等 ✅ 已在 `richer-strategy`。

---

## 1. 已核对一致（无需修改的部分）

1. **工具清单/文件清单/行数/角色**与源码/文件系统一致；§0.1 对 M2 权威边界、§0.3 对叙事/gang/旧部署脚本的排除方向正确。
2. **PACK_DEFINITION（§2.10.1）**：探针确认买 22 / 卖 40 腿、无 `burstCooldown`/`stallClose`、modules 五键、买腿 22 条顺序（P20…P41）、卖腿 40 条顺序及位置 id 规则、动态 push 11 条（profitLock×5 + premiseFail + dipBounce + mmStrongShapeLost + mmInnerTrades + entrySmallSellBundle + highProfitNoBacking）与源码一致；`validatePack`/`create`/`SKIP`/`update(expectedVersion)`/dry 流程一致。
3. **`deploy-factor-generation-pack.cjs`（§2.10.2）**：`deriveFactorPack` 深拷贝/仅改 modules 版本键/不新增门/非法输入消息/target v1|v2/等价不入库/SKIP 判定与源码一致。
4. **`migrate-sell-debounce-legs.cjs`（§2.10.3）**：`DEFAULT_FILL`、`normalizeSellLegDebounce` 分支顺序、bypass0/conflict/invalid/fill、changed 仅看引用变化（含 OQ-5 记录的 conflict/invalid 误报 quirk）、备份文件结构、CLI 参数与退出码与源码一致。
5. **`clone-experiment.cjs` 纯函数（§2.10.4）**：`LIVE_STD_WS/TOP` 逐键、`stripPackOwnedKeys`、`applyPackReference`、`ensureLiveStandardSections`（含 preserve-false 与二层 merge）、`convertMode`、pointTypes/quota/sellPointTypes/sellPolicy/perCardBnb/gmgnPreBuy 规则、`--no-gates` exit1、`NEW_ID=`/`CONFIG_JSON`/`SET_WINDOW_OK` 协议与源码一致。
6. **`tmp-mm-set-window.cjs` / `tmp-noconv-exptypes.cjs`（§2.10.5-6）**：参数/断言/回读/exit 9、输出行格式、exit 0/8/2/4/1 与源码/探针一致。
7. **`backtest-token-case.cjs`（§2.11）**：create 防呆三条件/窗口锚/整包换/tokenAddresses/帽抬升；run 终态拒绝重跑/spawn/轮询/超时；report 的 limit 500/2000、success 列口径、去重键、输出格式与源码一致。
8. **`exp-cleanup.cjs` 主工具（§2.12.1）**：候选纯函数、before 严格 `<`、keep/不在库、match trim+i、10 张/11 张子表回读、10 chunk、归档 md5、派生导出断点、并发/重试、退出码 0/3/4/1 与源码一致（仅 before 查询列名错误见 B1，旧四步见 B10）。
9. **`scan-unknown-factor-conditions.cjs`（§2.4）**：1000 行内分集/互斥 finding/包缺失/旧形状/输出文案/退出码与附录 A PB82、GM28 键集逐键相同（探针 490/82/28）。
10. **`build-token-profiles.cjs` + `token-classifier.js` 主体（§2.5）**：`--experiment`/`--days` 全集、按天切片 + `(block_time,token_address)` 复合 keyset、指纹续跑、块流式/UPSERT 100、协议行与 `parseTokenProfileRun` 四条正则、`buildProfileRow`/`buildNoTickRow` 字段、`mapDbTickRow`/findBlockDump/computeFirstIdleVisibleAt/classifyToken 主体与 `_test_build_token_profiles` 一致（阈值/字段/窗边界勘误见 B6）。
11. **`build-wallet-profiles.cjs` 主体（§2.6）**：两遍遍历、64 桶哈希 `(h*31+code)|0 → abs%64`、spill 背压/错误、`token_profiles` 归一、阶段协议行与 `parseWalletProfilesRun` 正则、`--dry-run`/`--resume` 流程、GlobalTickCache 状态机主分支与 `_test_daily_parse_summary` 一致（异常消息/退避 quirk 见 B10）。
12. **`build-gmgn-wallet-profiles.cjs` / `gmgn-token-forensics.cjs` 主体（§2.7）**：API 参数、预检、429/banStreak/exit2、apiRow 字段、empty 判定、增量 fresh 严格 `>`、forensics 锚窗条件、`selectTopBuyers`/`aggregateParticipantProfile` 调用、分布/top15 输出与源码一致。
13. **`tmp-round-pnl.cjs` / `tmp-noconv-tokens.cjs`（§2.8）**：attributeRounds 对账 EPS、--tokens no-op、noconv `d ∈ [-100, MATCH_MS]` 最小差配对、firstType/rounds/TOKENS_RESULT 形状与源码一致（gap 描述见 §3）。
14. **`sync-case-collection.cjs` CLI（§2.9）**：参数、`--list`、集合解析、目标票选择、串行 `_syncToken`、`FAILED`/exit2/汇总行与源码一致（Service 幂等/cap 细则见 B11）。
15. **协议行/正则**：`build-token-profiles`/`build-wallet-profiles`/`build-sybil-clusters`/`scan-copy-trade-clusters` 的 `parse.js` 正则内容与源码输出一致（仅行号引用陈旧），`_test_daily_parse_summary` 全过。
16. **`deploy-trading-strategy` 主包内容锁**：`_test_sell_debounce_leg_config` F1 腿数 40/22 等基线全绿；`_test_strategy_pack` / `_test_strategy_library_validate_legs` / `_test_clone_experiment` / `_test_exp_cleanup_tool` 全绿。
17. **Gitignore 落点、DB key 优先级（`SUPABASE_SERVICE_KEY || SUPABASE_ANON_KEY`）、72s 超时、RLS/182 红线描述**核对源码一致。
18. **`--help`/无参退出码探针**：§6.2 表中除 B4/B10 列出的工具外，其余抽查 14 项全部逐项命中。

---

## 2. Blocking 缺口（须修正后再派 rust-dev / 录制 fixture）

### B1. 两处查询列名错误（`name` 应为 `experiment_name`）

**位置**：spec §2.2.3 L204、§2.12.1 L622。

**实测**：
- `scripts/buy-point/build-set.mjs:82,89`：`.select('id,experiment_name,created_at')`；spec L204 写 `select id,name,created_at`。
- `scripts/exp-cleanup.cjs:223`：`.select('id,experiment_name,created_at,trading_mode,status')`；spec L622 写 `select id,name,created_at,trading_mode,status`。
- `experiments` 表列名是 `experiment_name`（同文件其他查询及 `src/web` 多处均用 `experiment_name`）；不存在 `name` 列。Rust 按 spec 复制查询会直接 PostgREST 400。

**要求修改**：两处改为 `experiment_name`；并在 fixture/查询形状测试中锁定。

---

### B2. `build-set.mjs` ladder 查询选择已删除的 `legs` 列（与 v2 schema 冲突）

**位置**：spec §2.2.3 L212（`loadLadderLegs`：`strategy_library` select `id,name,version,legs` `.eq('name',name).maybeSingle()`，腿来自 `data.legs`）。

**实测**：
- `scripts/buy-point/build-set.mjs:224-225` 确实 `.select('id,name,version,legs')`；
- 但 `scripts/sql/create-strategy-library.sql:29-39,54-57` 的 v2 迁移明确 `ALTER TABLE strategy_library DROP COLUMN IF EXISTS legs;` 并 `ALTER COLUMN definition SET NOT NULL`（v1 的 `side/legs` 退役）；现行其它工具/服务（`golden-dog-miss/run.mjs:149`、`StrategyLibraryService`、`clone-experiment`、`deploy-factor-generation-pack`）全部读 `definition`。
- 因此默认 `--legs-lib signal-source-ladder-v1` 在现行 v2 表上要么列不存在报 400（被 `throw` 后顶层 catch exit1），要么依赖已被 migration 删掉的遗留列。spec 将其抄成正常实现契约，未提示 schema 断裂。

**要求修改**：明确核定 182 现行 `strategy_library` 是否确有 `legs` 列；若为 v2（按 DDL 应如此），须在 spec 记录源码现状与断裂，并给出 Rust 正确行为：读 `definition.buyLegs`（或显式 fail-fast + 迁移说明），或由 Lead 裁定保留 JS 入口/修脚本并登记 divergence。禁止 Rust 照抄一个不存在的列。

---

### B3. cheat runner `--dry` / `--add --dry` / `--update-expect` 契约与源码不符

**位置**：spec §2.1.4 L119、L135、L141、L144、§2.1.5 L155。

**实测（`scripts/cheat-detection/run.mjs`）**：
1. **run 模式 `--dry` 不写 cd-run 存档**：L510 `if (args.dry) { console.log(...); continue; }` 在 `results.push` 之前 `continue`；L534-536 仅在 `results.length` 非空时写 `cd-run-*.json`。故成功 dry 用例 `results=[]`、**不写存档**（仅当某案 `runCase` 抛错进入 L528-532 catch 才会留下 error 行并写 `dry:true` 存档）。spec L119「run 模式仍写 cd-run 存档」与 L135「（结果非空才写；dry 也写）」错误。
2. **`--add --dry` 仍真调 Jev**：`cmdAdd` 无 dry 守卫，L250-253 无条件 `JevClient.ask`（label `cheat-regression-add`），`--dry` 只跳过 L261-262 的 fixtures 写回。spec L119 全局写「`--dry` 只组装 state（不烧 Jev）」对 `--add` 不成立（L141 自身又写 snapshot→state→Jev，前后冲突）。
3. **`--update-expect` 的 addr 回退分支不可达**：`latestArchivedInterp(caseId, addr)` 仅在 L484 以单参调用 `latestArchivedInterp(id)`，内部 `want = String(addr || '').toLowerCase()` 为 `''`，L459-460 只可能 `r.caseId === caseId` 命中；而 `cd-baseline-*` 存档行没有 `caseId` 只有 `addr`（L392 推 error 或 L366 base 不带 caseId）。spec L144「找 `r.caseId===id || r.addr===addr`」暗示 baseline 可按 addr 命中，实际不能。
4. 相关：`replay.mjs` L60 跳过 `r.dry`，也印证 CD 行 dry 不应进入重放，与 spec「dry 也写 cd-run」矛盾。

**要求修改**：按上述实际行为改写 §2.1.4/§2.1.5（并明确 `--add --dry` 在 OQ-1 下的 Rust 行为：若不迁 Jev 应显式报错，不得默默调用网络）；如 Lead 决定修复 `--add --dry` 先组装不调 Jev / 写 dry 存档，须单列 divergence/修复项，不能在 spec 里写成现状。

---

### B4. `golden-dog-miss` 部分深挖失败退出码：spec 写 2，源码实际 0

**位置**：spec §2.3.2 L290、L292、§6.2 L798。

**实测**：
- `scripts/golden-dog-miss/run.mjs:427,437` 在 `main()`（async）内 `return partialFail ? 2 : 0;`；L492 为 `main().catch((e) => { ... process.exit(1); });`，**没有** `.then(code => process.exit(code))` / `process.exitCode = ...`。
- Node 语义：Promise 的 resolved 值不会成为退出码（独立探针 `async function f(){return 2} f().catch(()=>{});` → rc=0）。因此需重放部分失败的 JS 进程仍 exit 0；`usage`(L79)/`FATAL`(L492) 才 exit 1。
- 表 §6.2 的「2=部分深挖失败；总 exit 规则 partialFail?2:0」与源码实际不符。

**要求修改**：按「JS 怪癖默认逐位复刻」记录真实退出码=0（并登记 divergence / 保留预期意图 2 供 Lead 裁定是否修复），或由 Lead 明确要求在 Rust/JS 统一修复并同步该表与源码锁；不能把未生效的 `return 2` 写成现行契约。

---

### B5. `buy-point/build-set-signals.cjs` 错误处理写反

**位置**：spec §2.2.5 L240（「查询 error 只 `console.error` 而非 throw（数据可能缺）」）。

**实测**：`scripts/buy-point/build-set-signals.cjs:61` `if (head.error) throw new Error('strategy_signals 计数失败: ' + ...)`；L72 `if (error) throw new Error('strategy_signals 查询失败: ' + ...)`；外层 IIFE catch L126 `console.error(e.message); process.exit(1);`。查询错误是 **fail-loud throw → exit 1**，不是容忍继续。

**要求修改**：改为「查询 error throw → catch 打印 message 并 exit 1」；fixture/exit 码表保持 1（与 §6.2 一致）。

---

### B6. `token-classifier` 算法阈值/字段/窗边界表述不准确

**位置**：spec §2.5.1 L330、L342-345、L349。

**实测/源码**：
1. **L345「阈值全部可用 `config` 覆盖」错误**：`scripts/shared/token-classifier.js:531` 硬编码 `metrics.maxMarketCap < 9000`；`:544` 硬编码 `< 6000`；仅 `qualityMarketCapThreshold`/`highMcapMarketCapThreshold`/`pumpDump*`/`washMinMarketCap` 等走 config。L342 的 `peakTimeSeconds <= 15` 实际是 `<= config.pumpDumpPeakSeconds ?? 15`（`:530`）。L343 的 `< 6000` 不可由 config 改写。
2. **L349 `classInfo:{...12字段}` 错误**：实测 `classInfo` 为 **13** 键（`maxMarketCap,uniqueTraders,totalBuyBnb,totalSellBnb,priceChangePct,drawdownFromHighestPct,highestPriceBnb,highestPriceUsd,buyCount,sellCount,tickCount,peakTimeSeconds,hasFlashCrash`）。
3. **L330 闪崩窗 `(t_j-8000, t_j]` 错误**：源码 `findFlashCrashPeriod` L125 `while (left < j && pts[left].t < tj - W) left++;` 使左界为**闭合** `[t_j-8000, t_j]`（恰 `t_j-W` 的点仍入窗；独立探针 `t=0/8000` 命中且 `peakTime=0`）。在同毫秒多点于边界时，闭窗 deque 最高价与半开窗继承价取值可能不同（peakTime/peakPrice 分歧），不能按半开实现。
4. 附带：L345 还漏掉 `diagnostic` reason 文案中的 `config.pumpDumpPeakSeconds` 展示与硬编码 9000/6000。

**要求修改**：逐项改正阈值来源（哪些 config、哪些硬编码）、字段数（13 及键清单）、窗边界闭区间；将硬编码边界纳入 fixture（9000/6000 恰线、`tj-W` 边界与同毫秒多点）。

---

### B7. Rust 归属与已落盘 M1-T2 代码冲突；环判断与共享模块路径失实

**位置**：spec §2.10.1 L521、§2.10.4 L574、§2.10.6 L592、§3.1 L681-682、L683、L688、§3.2 L694-704、§7 L826-827、OQ-10 L748。

**事实（见 §0.5）**：
1. `validatePack`/`validateLegs`/`module-registry`/`point-type-router`/`sell-point-type-router`/FA-PB-GM 键集/get_available_factor_ids **已在 M1-T2 落盘 `richer-strategy`**（`strategy/{validate,module_registry,point_type,sell_point_type,constants,pack}.rs`，`mod.rs` L61-63 导出 `validate_pack`/`validate_legs`）；`richer-analysis` 仍是 5 行 skeleton。`point-type-routing.md` L6 也明确登记这一现状。
2. 因此 spec §3.1/§3.2/§7 要求把同一组校验/注册表再迁 `richer-analysis::strategy_pack` 并改 test-matrix 的 `strategy_pack`/`strategy_library_validate_legs`→`richer-analysis`，与已落盘实现/tests 重复且冲突（若照做需要移走或废弃 M1-T2 实现/测试，或造成两份校验漂移）。
3. **环判断失实**：spec §2.10.4 L574/L827 称 `clone_experiment` 依赖 analysis 的 point-type-router 会形成 `strategy→analysis` 环；实际上 point_type/sell_point_type 均在 `richer-strategy`，`richer-strategy` 目前只依赖 `richer-core`，不存在该环。`clone_experiment` 的纯函数可落 `richer-strategy`（或 CLI 层），无需改归 analysis；真正需要新共享承载的是 web service 的 **DB CRUD/Case 同步 core**（见 B8），不是已存在的纯校验。
4. **§3.2 复用路径错误**：`richer-core::routers/market_maker_types/sell_cap_lines/act_stage/cheat_level_scores/entry_small_sell_bundle` 实际位于 `richer_core::fa_shared_constants`（`AGGREGATOR_ROUTER_ADDRS`/`MARKET_MAKER_BUY_TYPES`/`SELL_CAP_LINES`/`ACT_STAGE_HOT_MIN_ATH_VS_PCT`/`CHEAT_LEVEL_SCORES`/`ENTRY_SMALL_SELL_BUNDLE` 等）；`burst_cooldown_exit`、`mm_shape_monitor` 在 `richer_core::fa_pure_monitors`；`swings` 在 `richer_fa::swings`（BP 另有 `fa_pure_monitors::detect_swings_*`）；`getAvailableFactorIds` 在 `richer_strategy::strategy::constants`（`richer_fa::lifecycle::get_factor_keys` 取 FA 键）。spec 把 `getAvailableFactorIds` 写成「richer-fa 待确认」。

**要求修改**：
- 依据 Lead「共享 crate」裁定明确：是**复用 `richer-strategy` 既有 API**（建议，零迁移成本、与 `_test_strategy_pack`/`_test_strategy_library_validate_legs` 对齐），还是搬迁到新共享 crate；若搬迁须同步 M1-T2 spec/tests/ledger/test-matrix，并明确 `richer-analysis` 与 `richer-strategy` 的依赖方向（避免 analysis↔strategy 环）。
- 修正 `clone_experiment` 的环论述与 test-matrix 变更清单（`strategy_pack`/`strategy_library_validate_legs` 不应无条件改 analysis；`clone_experiment` 如按现码归 `richer-strategy` 不需因假想环改道）。
- 把 §3.2 的复用清单改为实际模块/符号路径；`spec §2.10.6`「共用 `richer-analysis::point_type_router`」改为既有 `richer_strategy::strategy::point_type`（或按 Lead 裁定结果）。

---

### B8. OQ-1 / OQ-3 / OQ-4 未按 Lead 裁定闭合，且缺少可实施错误语义

**位置**：spec §1.2 L78-85、§5 OQ 表 L739-742、§2.10.1 L521-522、§2.9 L494、§3.1 L683/688。

**Lead 裁定 vs spec 现状**：
1. **OQ-1（Jev/LLM）**：Lead 裁定「不迁任何 LLM/Jev 实时调用；Rust 工具实现 v2 确定性路径 + `--dry` + `answersRaw` 重放；遇需实时调 Jev/LLM 的路径**明确报错**（不伪造答案/不外呼）」。
   - spec L82-85/L739 仍保留「保留 JS 入口直到 M7，**或由 Rust CLI 调用 JS sidecar**」两种并行默认，且未规定 Rust 遇到非 dry 需真调 Jev（`cheat-regression` run 模式 / `--add` / `--experiment` 非 dry、`buy-point run` 非 dry）时的**明确错误消息与退出码**；也未处理 `--add --dry` 在 JS 实际仍调 Jev 的冲突（B3）。
   - 须改为：确定性 v2 路径 + `--dry`/`answersRaw` 重放；任何需实时 Jev 的入口在 Rust 默认直接报明确错误（exit code/消息、不联网、不伪造答案），并逐工具列出（`cheat-regression` 非 dry/`--add`/`--experiment` 非 dry、`buy-point run` 非 dry，及 `--add --dry` 的 rust 语义）。删除 sidecar 作为默认选项（如保留过渡需 Lead 另行签字且不作为 Rust 契约）。
2. **OQ-4（PACK_DEFINITION 等策略内容）**：Lead 裁定「不硬编码需重编；外置版本化 JSON/数据文件（从 DB 或配置加载），仓库留快照供确定性测试；deploy 以库中包最新版为准」。
   - spec L521「条件原文/描述作为内容资产保留并单测对锁」仍把内容放落 Rust 代码（硬编码风险），L522/L742 先给「同源放 Rust + 过渡期 JS 双轨」并要求 Lead 确认，未按裁定闭合。
   - 须明确：PACK_DEFINITION 外置版本化 JSON/数据文件（运行/部署从库最新 definition 或配置读取；仓库留版本化快照供确定性 fixture/对拍）；deploy 以库中最新为准（版本号/expectedVersion 行为不变）；条件构建器同源可复算校验；更新 §2.10.1、§3.2、§4、OQ-4。
3. **共享 service（OQ-3 / Lead 裁定）**：Lead「validatePack/validateLegs/Case 同步核心放共享 crate（避免 CLI→web 依赖/环）；修正 test-matrix 初分类环问题」。
   - spec L494/L688 仍写「建议抽共享模块（richer-analysis 或独立 data crate；OQ-3）」；L683 StrategyLibrary CRUD 仍「建议…richer-cli 共享服务模块或 richer-web 下移」；未钉死 crate/接口/依赖方向。
   - 须按裁定明确共享 crate（并结合 B7：validatePack/validateLegs 现已在 `richer-strategy`，应明示复用或迁移计划；Case 同步 core/StrategyLibrary DB repository 定型并写 Repository trait/接口与归属），并同步 `test-matrix.json`/`ledger.json` 的修正清单（含 `case_collections_service` 等初分类）。

**要求修改**：§1.2/§2.1/§2.2/§2.10/§3/§5 OQ 表与 §7 全部对齐 Lead 裁定；每个工具补「无 Jev 时行为」矩阵；OQ-5/6/7/8/9 明确接受默认并登记，OQ-10 与 B7 的 test-matrix 修正一致。

---

### B9. 排除清单与现役 `tmp-*` 例外不准确

**位置**：spec §0.3 L45-46（及 §0.2 T13 边界）。

**实测**：
1. **计数混入非脚本文件**：L45 称「`tmp-*` 共 1078 个…历史一次性研究脚本」。1078 个文件里包含 `scripts/cheat-detection/data/tmp-*.json` ×3、`scripts/tmp-t265c-trace-cuts.py`、`scripts/cheat-detection/tmp-v100-review-set.txt`、`scripts/tmp-t315-gates`（无扩展名）等非脚本/数据文件；「其它目录 7」也含这 3 个 data JSON。脚本数应为 1071 目录脚本（670+243+158）+4 其它目录脚本 = **1075** 个（且 `.py` 另算），不是 1078 个「脚本」。
2. **漏列现役 `tmp-*` 例外**：`CLAUDE.md:82,384-391` 明确列出并强制要求改 signals 页时运行的 6 个 `tmp-*` 浏览器冒烟脚本：`scripts/tmp-signals-five-layer-smoke.cjs`、`tmp-signals-sell-gate-smoke.cjs`、`tmp-signals-trade-focus-smoke.cjs`、`tmp-signals-window-ticks-smoke.cjs`、`tmp-signals-leg-lookup-realdom.cjs`、`tmp-famous-group-tooltip-realdom.cjs`（另有 `tmp-signals-gmgn-prebuy-smoke.cjs`、`tmp-trader-detail-realdom.cjs` 在场）。它们不是「历史一次性诊断/调参/回测探索留档」，而是现行 runbook 的页面回归资产，至少应列入迁移例外（归 M6 静态页或 M3 工具面），不能随 1078 一刀切不迁。
3. **漏列现行 `backfill-token-creates.cjs`**：CLAUDE.md L94（T426 条）明确「历史已知块区间缺口用 `node scripts/backfill-token-creates.cjs --from-block <n> --to-block <n> [--dry]`」；spec L50 把 `backfill-*.cjs` 整族列为一次性回填不迁，未为这个现行运维命令立例外/归属。
4. 同样检查 `tmp-check-running-backtest.cjs`/`tmp-run-backtests-serial.sh` 已由 M2 spec 覆盖，属于正确例外；`tmp-t313-patch-registry.cjs` 有停用守卫，排除合理。

**要求修改**：拆开「脚本数 vs 全部 tmp 文件数」并纠正目录计数；补入现役 smoke 脚本与 `backfill-token-creates.cjs`（给归属/不迁理由/迁移例外）；在 §0.2/§0.3 明确它们归 M6 还是 M3 的具体切片。

---

### B10. 退出码 / 输出消息 / 退避 / 批量约束误差（逐项修正）

**位置**：spec §2.12.2 L638、§6.2 L815、§2.2.3 L206、§2.6.1 L388、§2.6.2 L411、§2.7.1 L435、§6.2 L802。

1. **旧四步退出码不全**：`scripts/exp-cleanup-delete.cjs:97` 正常/失败判 `remain===0 && totalAfter===totalBefore-done && failed===0 ? 0 : 4`（**exit 4**）；`scripts/exp-cleanup-readback.cjs:51` `process.exit(bad ? 3 : 0)`（**exit 3**）。spec §2.12.2 与 §6.2 只列 0/1/2/delete `die`=9，漏 3/4；须补全（并在旧四步描述写明 delete 的 batch 300 与 exit 4、readback 的 keep 相交 exit 2）。
2. **`build-set.mjs` limitExp 守卫只覆盖满页**：`scripts/buy-point/build-set.mjs:111-112` 先 `if (page.length < PAGE_ROWS) break;` 后 `if (rows.length > limitExp) exit(1)`；若末尾页 <1000 行但累计已超 `limitExp`，**不会**报错退出。spec L206 写「rows.length > limitExp 打印并 exit 1」未说明该 quirk；须写准确并纳入批量约束测试（或经 Lead 同意修源码）。
3. **`build-wallet-profiles` 参数异常消息与退避**：
   - L411「任何 throw（含参数校验…）→ 打印 `build-wallet-profiles 失败: message` + stack，exit 1」：实际 `scripts/build-wallet-profiles.cjs:69-70` 在模块顶层 `throw`（main 之外），未进入 L358 的 `main().catch`，Node 打印原始栈而非 `build-wallet-profiles 失败:`；退出码仍 1。须分别写「参数校验=顶层未捕获 throw」与「运行期=失败消息+stack」。
   - L388 `queryWithRetry(fn,maxRetries=6)`「退避 1/2/4/8/16/32s」：`scripts/wallet-profiles/lib/data-fetcher.js:41-49` 为 `attempt=1..6`，`if (attempt<maxRetries)` 才 sleep → 最多 5 次 sleep `1/2/4/8/16s`（总 6 次请求），没有 32s。须改正并作为重试次数 fixture（调用 6 次 / sleep 5 次）。
   - `GlobalTickCache`（§2.6.1 L391）：`dbMax==null`（表空）与 `dbMax<meta.maxId`（回缩）的 `_fullFetch` 调用（`tick-data-cache.js:153,159`）未传 `columnsTag`（仅 L126 初 MISS 传了），导致元数据 `columnsTag` 写 `null`；须记录该 quirk（或 Lead 同意修复并登记）。
4. **`build-gmgn-wallet-profiles` 最终 flush 退出码**：spec §6.2 L802/§2.7.1 L435 把 upsert 失败统一记 exit 3；实际 `flush(false)` 中 upsert 异常 catch → `process.exit(3)`（`:251-257`），但循环结束 `await flush(true)`（`:263`）失败落到外层 `.catch`（`:270`）→ `[fatal]` exit 1。须区分并写明；同时 `num(v)` 说明中 `undefined` 经 `Number(undefined)=NaN` → null，不是 0（只有 `null` → 0；L743 的 OQ-5 文字也需精确）。
5. **`build-token-profiles` 若干错误路径为直接 `process.exit(1)` 而非 throw**（§2.5.2 L373「参数/实验缺失 throw 走 catch exit 1」）：L172/174/184 直接 `process.exit(1)`；可并入「退出路径」说明（非错误码差异）。

---

### B11. `sync-case-collection` / CaseCollectionService 幂等、对账与上限细则缺失

**位置**：spec §2.9 L489-493（服务契约要点）。

**实测（`src/web/services/CaseCollectionService.js`）**：
1. **事件步不是幂等 upsert**：事件步 `case_events` 用普通 `.insert(evInsert)`（L710），不是 upsert/ignoreDuplicates；`case_events` 表无 `UNIQUE(collection_id, source_event_id)`（`scripts/sql/create-case-collections.sql:116-131`），`event_watermark_id` 在 insert 后才更新（L715-720）。进程在 insert 成功后、水位回写前崩溃 → 重试会**重复插入事件行**。spec 只写「水位幂等可续传」「幂等语义不可改」，未说明事件步与 ticks 步幂等差异（ticks 有 `onConflict(collection_id,tx_hash,log_index) ignoreDuplicates`，事件步没有）。Rust 必须复刻该行为或由 Lead 明示修复（例如按 source_event_id 去重/upsert，需 DDL）；不能默默假设全幂等。
2. **事件步对账失配遗漏**：`CaseCollectionService.js:697-699` 有 `if ((evRows||[]).length !== (evCount||0)) throw 事件步对账失配`，spec L491 只写 `count > 1000` fail-loud，漏写该对账/错误文案；fixture 必测。
3. **`list()`/`syncStatus()` 的 10000 上限未写**：`LIST_TOKENS_LIMIT=10000`（L37）；`list()` 用 id keyset 翻页但超 10000 直接 throw（L209-213），`syncStatus()` 用单次 `.limit(LIST_TOKENS_LIMIT)`（L798-802，超限静默截断 summary/tokens）。spec L492 只说 `list()` 分页拉全，未写 10000 护栏与 `syncStatus` 截断语义；Rust 实现/测试需知道。
4. **租约冲突静默让位**：L674-679 遇到新鲜 `syncing` 租约仅 `console.warn` 并 `return`（不置 failed、不抛），CLI `sync-case-collection.cjs:88-89` 随后打印 `OK`，`syncStatus` 汇总仍 syncing；spec 写「让位 warn」但未说明该 exit/汇总语义。fixture/test 应锁定。

**要求修改**：补全上述四点（或 Lead 裁定修复事件幂等/上限时同步 divergence 与 DDL 前置），在 §2.9 明确「ticks 幂等、事件步仅靠水位、不保证崩溃窗口纯幂等」的精确语义与错误消息/退出码。

---

### B12. 查询/批量红线与 gap 描述不一致（须定夺或改正）

**位置**：spec §1.1 L66-67、§2.3.2 L275-276、§2.4 L301、§2.2.3 L206、§5 L754。

1. **Golden-dog `.in()` 批 200 与 §1.1「地址批 ≤100（URL 8KB）」红线冲突**：`scripts/golden-dog-miss/run.mjs:134-139,176-182,195-200` 三处 `.in('token_address', batch)` 用 `BATCH=200`；spec §2.3.2 记录了 200，但 §1.1 红线写 ≤100 且未说明例外/风险。Rust 需明确是否照 200 复刻（并验证 URL 长度/PostgREST 行为，200 地址约 8.6KB 接近上限）或改 100（会改查询次数/行为，须登记）；不能两处自相矛盾。
2. **`scan-unknown-factor-conditions.cjs` 全表无分页**：L72-78 对 `experiments`/`strategy_library` 只 `.select(...)` 无 `.range`/`.limit`；按 §1.1 的 PostgREST max-rows=1000，行数超过 1000 会被静默截断（无 error、无 ORDER BY），扫描结果遗漏实验/包。spec §2.4 L301 如实写「全表无分页」但未标此截断风险/修复裁定；Rust 实现须记录或按红线改分页（会改变输出/性能）。
3. **`tmp-noconv-tokens.cjs` gap 归因错误**：§5 L754 称「signals 查询未 select id 但按 order('created_at').order('id') 排序/range 翻页；与 tmp-round-pnl 类似存在 >1000 行风险」。`tmp-noconv-tokens.cjs:37-38` 用的是 `.limit(1000).range(off,off+999)` **offset 分页**，`order('id')` 可按未 select 列排序，>1000 行不会像 keyset 缺 id 那样死循环/错误；真正缺 id 的 keyset 风险只在 `tmp-round-pnl.cjs:101` `fetchAll`（`cur = data[last].id` 为 undefined 的下一步行为需 fixture 验证：报错还是重复）。须改正描述并分别写两脚本行为（`tmp-round-pnl` 的 `id` 补选按 M2 ST-OQ-9 决定）。
4. **`build-set.mjs` `limitExp` final partial page** 已列 B10-2；`tmp-round-pnl` 的 `--by-type` 忽略仍应在 CLI 说明（spec 已写 no-op，确认即可）。
5. **`golden-dog` `fetchProfiles` 200** 同 1；另 `fetchTokenCreates`/`fetchGraduations` 无 limit/pagination（每批 200 tokens，单批 token_create/graduation 行数超 1000 时会被 max-rows 截断），spec 未提示，建议列为已知风险。

**要求修改**：把上述红线/截断/分页差异逐项写成明确契约（保留源行为+风险+fixture，或 Lead 裁定修复并登记 divergence）；消除 §1.1 与 §2.3/§2.4 的自相矛盾；修正 L754 归因。

---

## 3. 非阻断勘误与细节建议

1. **行号/行数类**：
   - `scripts/daily-model-update/lib/parse.js` 实际 136 行，正则位于 L91-134（spec §2.13.1 L660 写 `parse.js:99-157` 错位）。
   - `test/_test_wallet_profile_builder.cjs` 实际 390 行（spec §2.6.2 L418 写 395 行）；`_test_cheat_detection_lib` 3242、`_test_golden_dog_miss` 165、`_test_build_token_profiles` 488、`_test_exp_cleanup_tool` 110 行均准确。
   - `spec §0.2` T13 `parse.js` 行数（136）可补；`§1.1 L65` 名为 `fetchAllExperiments`（非 `fetchAll`）。
   - `spec §1.1 L71` 写 `见 §2.5 / §2.6 / §2.14`，但本 spec 无 §2.14（应为 §2.13.4）。
2. **`classifyFromMetrics` / `token-classifier`**：
   - `classInfo` 13 字段清单建议直接列出（B6）。
   - `classifyFromMetrics` 优先级 6 的 9000 线与优先级 7 的 6000 线均硬编码，`peakSeconds` 走 config（B6）。
   - `findFlashCrashPeriod` 窗左闭；探针 `t=0,8000` 命中（B6）。
   - `token-classifier` 注释称 `pumpDumpPeakSeconds` 等 config 可覆盖，但 `low_quality` 6000 与 normal/quality 9000 不在 DEFAULT_SCORING_PARAMS 内。
3. **`cheat-detection`**：
   - `replay.mjs:34-38` 参数按偶数步进，末尾奇数参数会在 `k.startsWith` 抛 TypeError（未捕获→exit 1，不是 spec L155 的 exit 2「必须偶数参数」）；`--archive` 相对路径经 `resolve(HERE,'data',file)` 解析（相对 `data/` 或绝对路径，非 cwd）；建议注明。
   - `--list` 输出 note 先 `slice(0,40)` 再 `replace(/\n/g,' ')`（L221），spec L138 只写 slice，建议补。
   - `--update-expect` 实参只传 caseId（B3）。
   - `--add` 缺 `--add` 值（`add=''`）时 `main` 不进入 `cmdAdd` 而会跑全量 case；建议 CLI 校验空串。
   - `run.mjs:155-175` OBS_ANCHOR_KEYS 顺序/内容与 spec L130 一致；`burstMaxGapSec←maxGapSec` 特例正确。
4. **`build-wallet-profiles`**：
   - `arg('days')` 若只写 `--days`（无值）→ `true`，`DAYS` 变 `null`（不是报错）；spec 未写该 quirk。
   - `--resume` 读 ckpt 的 readline 未显式监听 gunzip error（与 `_streamRead` 不同），损坏流可能不报错截断；建议记录或修复（divergence）。
   - `makeVisitor` 对 `btMs=NaN` 的 `btMs < sinceMs` 为 false，NaN 行会进入 `onTick`；spec 未明示。
   - 阶段4 `data_through` 用画像实际 ticks 的 max bt（而非阶段1）；spec 已描述，正确。
5. **`gmgn-token-forensics`**：
   - L445「若 `px>1` 打印 min/max」实际条件为 `px.length > 1`（可靠价 tick 数 >1），不是价格 >1；请写清避免实现误读。
   - 查询错误未检查（`{data}` 解构丢 error）：错误时可能走到「无 ticks」exit 1 掩盖 DB 错；建议登记为 quirk。
   - `--anchor` 给了但无 `--window` 不过滤已正确记录（OQ-5）。
6. **`build-set-signals`**：
   - `fwdOf` 的窗口条件 `if (tsFn(rows[i].block_time) > sc + w * 1000) continue;` 对 NaN `block_time` 为 false（会误入窗）；且没有 `idx+1` 下界时间检查；建议注明/加 fixture。
   - `base`/`priceBnb` 用真值而非数值>0，`price_bnb` 字符串 "0" truthy 的边界可注明。
7. **`spec §2.10.4` L553**：称 `module.exports` 为「13 个纯函数」，实际导出 10 个函数 + 2 个常量（`LIVE_STD_WS/LIVE_STD_TOP`）；`test-matrix` §7 L828 的 `sell_debounce_leg_config` 归 `richer-strategy`+cli+web 可保留。
8. **`exp-cleanup`**：
   - 派生 tar 打包列表仅 5 个文件（`round-pnl-by-type.txt,tokens.jsonl,noconv-fail.txt,noconv-stderr.txt,round-pnl-fail.txt`），不含 `round-pnl-by-type.err`；spec L630 写 `<files>` 建议列全。
   - `before` 目标查询列名见 B1；旧四步 exit 3/4 见 B10。
   - `readback` 的 `out.children` 11 表、10 chunk 已正确；主工具 child 表 400 批 vs 旧 delete `experiment_tokens` 300 批未在 spec 区分（旧四步描述可补）。
9. **`tmp-round-pnl`**：
   - L461「仅导出 attributeRounds」正确；`--by-type` 忽略与 `--tokens` no-op 已记 OQ-5。
   - 退出说明「finally 可能覆盖？catch 内 exit 立即终止」推测语气建议改为确定结论（`process.exit(1)` 立即终止，finally 不执行，实际 exit1）。
10. **`tmp-noconv-tokens`**：`firstAt` 用 `all` 按 ts 排序，`sym` 取 `all[0]`（查询按 created_at 升序）；`nBuy` 只看 okT 子集已写清；§5 L754 修正见 B12。
11. **`scan-copy-trade-clusters`**：L648 把「`!anchorOk` → exit 1 拒写」写在 dry-run 之后；实际 dry-run 在 L320 先 `process.exit(0)`，只有 `--commit` 才检查 anchor（L321）。建议改为「--commit 时 !anchorOk → exit1 拒写」。
12. **`build-sybil-clusters`**：spec L658 写 `clusters:[{id,size,maxCo,pairs,wallets}]` 与源码 `outClusters` 一致；提醒 `maxCo` 仅统计 co>=tier2Co 的 pairIndex，`pairs` 是同簇 pairIndex 命中数（源码审计字段）——可在 spec 补一句口径。
13. **`backtest-token-case`**：`--run` 防呆查询不校验实验不存在（status undefined 会继续 spawn）；`report` 的 `pnl` 只看 `success===false` 跳过，与 `tmp-round-pnl` 看 status/trade_status 不同，spec 已写「注意只看 success」，建议加一句与 round-pnl 口径差异；`fmtSignals` 去重键用 `created_at|legId|triggerNo`（字符串模板）正确。
14. **`sync-case-collection` CLI**：`--list` 无集合打印 `（无集合）`；`--token` 成员不存在 exit1；`syncStatus` 在租约让位后仍显示 OK（见 B11）。
15. **`spec §2.13.4`**：`run-daily.js` 124 行正确；`lib/parse.js` 136 行（被 §0.2 省略）可补；`parseTokenProfileRun` regex 已核对精确。

---

## 4. 测试锚 / fixture 覆盖评估

- §6.1 的 fixture 清单覆盖面很广（分类器/cheat/buy-point/golden-dog/scan/build-token/global cache/build-wallet/daily parse/gmgn/participant/derive pack/migrate/clone/exp-cleanup/noconv/round-pnl/case collection/backtest-token-case），方向合理；但按本报告须增补/修正以下必测项：
  1. 查询形状 fake PostgREST：`experiments` 选择列必须是 `experiment_name`（B1）；`strategy_library` v2 无 `legs` 列时 `build-set` ladder 路径的报错/definition 映射（B2）。
  2. cheat 三模式：run dry（无存档）、run dry 抛错（写 error 存档）、`--add --dry`（Jev 守卫/Quiet 报错）、`--update-expect` baseline-only（按现有代码不可命中）；`--dry` 退出码（B3）。
  3. golden-dog partialFail 的**真实进程退出码**（0）与如果不修复时的 divergence 断言（B4）。
  4. build-set-signals 查询 error → throw/exit1（B5）。
  5. token-classifier：9000/6000 硬编码 vs 可配置线、13 字段 classInfo、`tj-W` 同毫秒多点闪崩窗（B6）。
  6. Rust crate/归属测试：复用 `richer-strategy::validate_pack/validate_legs/point_type` 的 probe 或共享 crate 迁移后双跑（B7/B8）。
  7. OQ-1 错误路径矩阵（无 Jev 的 Rust CLI 非 dry 报错/不联网；v2 确定性 + answersRaw replay），OQ-4 外置 PACK 快照加载/DB 最新部署/校验（B8）。
  8. 现役 tmp smoke/backfill 例外归属清单（B9）。
  9. 旧四步 exit 4/readback 3、build-set limitExp 部分页、build-wallet 顶层参数异常消息/5 次退避、GlobalTickCache columnsTag quirk、gmgn 末次 flush exit1（B10）。
  10. CaseCollectionService 事件步重复插入风险 fixture、事件对账失配、`LIST_TOKENS_LIMIT=10000` 护栏/截断、租约让位 CLI 汇总（B11）。
  11. Golden-dog 200 地址 `.in` 查询 URL/桩行为、scan-unknown >1000 截断防护、tmp-noconv offsets、tmp-round-pnl keyset 缺 id 行为（B12）。
- 现有 16 个零 DB 测试全绿，但**它们不能覆盖上述 spec 与源码的契约偏差**（例如 `build-set` ladder 的 `legs` 列、golden-dog exit 2、cheat dry 存档）；新 fixture 必须由真实 JS 运行录制期望，禁止按错误 spec 手写。

---

## 5. 未决风险

1. **`strategy_library` 现行库表究竟有没有 `legs` 列**：DDL 明确 DROP，但 spec 与 `build-set.mjs` 仍 select；需在 182 只读确认（`information_schema.columns` 小结果）后定稿 B2（本地不查 DB）。
2. **Lead 裁定尚未回写 spec**：OQ-1/3/4 与 B7/B8 的 crate/test-matrix 变更必须在 rust-dev 开工和 fixture 录制前签字；否则会出现 `richer-strategy` 与 `richer-analysis` 双份 validatePack 或依赖环，或实现一个「sidecar Jev」/硬编码 PACK 的非法设计。
3. **`golden-dog` 2 vs 0、`migrate` conflict 误报、`tmp-round-pnl` 缺 id 等 JS 怪癖**：按「逐位复刻」都必须登记 `divergence.json`；若 Lead 选择修复，需源码变更+fresh fixture，不能实现与 spec 各说一套。
4. **`build-wallet-profiles` / `sync-case-collection` 在真实 182 大表上的行为**：本次仅静态源码+零 DB 桩测试；重查询/写库只能在 182 由用户裁定后演练，且 DDL 先行（红线 4）。
5. **协议行/退出码的长期回归**：`parse.js` 正则与 `_test_daily_parse_summary` 是协议唯一防线；spec 的 `parse.js` 行号已陈旧，实现阶段应以 fixture 与真实输出逐字对拍，不以行号为准。

---

## 6. 结论与放行条件

**`docs/rust-migration/specs/tools/analysis-tools.md`：NEEDS-FIX。**

工具清单、PACK_DEFINITION 快照、16 个既有零 DB 测试、大多数 CLI 参数/输出协议/退出码与查询形状已核对一致，可作为实现底稿；但以下 blocking 项必须在 rust-dev 开工与 fixture 录制**前**修正并由 Lead 签字：

| 编号 | 内容 | 关键位置 |
|---|---|---|
| B1 | 查询列名错误：`build-set` 与 `exp-cleanup --before` 的 `select id,name` 应为 `experiment_name` | spec L204、L622；`build-set.mjs:82,89`、`exp-cleanup.cjs:223` |
| B2 | `build-set loadLadderLegs` select 已删 `legs` 列，v2 schema 无该列；须核定 DB schema 并明确 Rust 行为 | spec L212；`build-set.mjs:225`；`create-strategy-library.sql:54-57` |
| B3 | cheat runner `--dry` 不写 cd-run（仅 error 行才写）、`--add --dry` 仍调 Jev、`--update-expect` addr 分支不可达 | spec L119/L135/L141/L144；`run.mjs:250-253,510-514,534-536,441-460,484` |
| B4 | golden-dog `partialFail` 返回 2 被 async main 丢弃，实际退出码 0；表写 2 | spec L290/292/L798；`golden-dog-miss/run.mjs:427,437,492` |
| B5 | `build-set-signals` 查询 error 实际 throw→exit1，spec 写 console.error 不抛 | spec L240；`build-set-signals.cjs:61,72,126` |
| B6 | token-classifier：「阈值全可 config」不实（9000/6000 硬编码、peakSeconds config）、classInfo 13 非 12、闪崩窗左闭 `[tj-W,tj]`、`px` 边界 | spec L330/L342-345/L349；`token-classifier.js:125,530-544` |
| B7 | Rust 归属与 M1-T2 落盘代码冲突（validatePack/validateLegs/module-registry/point_type 已在 richer-strategy）；clone 环判断失实；§3.2 复用模块路径错误 | spec §2.10.1 L521、§2.10.4 L574、§2.10.6 L592、§3.1 L681-682、§3.2 L694-704、§7 L826-827、OQ-10 L748 |
| B8 | OQ-1（不迁 Jev+需实时明确报错）、OQ-4（PACK 外置版本化 JSON/快照、deploy 以库最新）、OQ-3（共享 crate）未闭合且缺少错误码/行为矩阵 | spec L78-85、L521-522、L494、L683/688、L739-742 |
| B9 | 排除清单：1078 含非脚本/数据文件且目录口径混；漏现役 `tmp-signals-*` 6 个 smoke 与 `backfill-token-creates.cjs` 例外/归属 | spec L45-46、L50；CLAUDE.md:82,94,384-391 |
| B10 | 退出码/消息/退避/批量：旧四步 exit 4/3 漏；build-set limitExp 只查满页；build-wallet 顶层参数异常消息/退避 1/2/4/8/16 非 32s/columnsTag quirk；gmgn 末次 flush exit1 | spec L206、L388、L411、L435、L638、L802、L815；对应源码 |
| B11 | CaseCollectionService：事件步普通 insert 无 UNIQUE(source_event_id)（崩溃窗口非幂等）、事件步对账失配漏写、`LIST_TOKENS_LIMIT=10000` 截断/护栏漏写、租约静默 OK | spec L489-493；`CaseCollectionService.js:674-679,697-710,209-213,794-802`；SQL `create-case-collections.sql:116-131` |
| B12 | 批量/分区红线：golden-dog `.in()` 200 vs §1.1≤100 矛盾；scan-unknown 全表无分页 max-rows=1000 风险；tmp-noconv gap 归因错（offset 分页）；golden-dog 200 批无上限查询 | spec L66-67、L275-276、L301、L754；对应源码 |

> 修复 B1-B12 后建议做一次针对性复审（核对上述条款与新增 fixture/错误矩阵即可，无需重审全部已一致章节），并同步 `ledger.json`/`test-matrix.json`/`divergence.json` 与 Lead 对 OQ-1/3/4/10 的签字后放行。

---

## 7. r2 复验（2026-12-24，commit `62d6d70c`）

- 复验对象：`docs/rust-migration/specs/tools/analysis-tools.md`（954 行），实测 `shasum -a 256` = `b7b1ff8e7cfcde96339a9dd772813754f24d864660cb1fa36915e1d40f5fc3f3`（与协调消息一致）。
- 同步核对：`git show --stat 62d6d70c` 仅改该 spec（+304/-208）；`git diff 093732b3..HEAD` 对本报告涉及的目标 JS/脚本/服务/SQL 文件仍为 0 字节——§0 的本地零 DB 探针、16 个既有单测（全 rc0）与 PACK/版本/键集实测继续有效。
- 方法：对照 r1 的 B1–B12 与非阻断逐条读 r2 修订文本 + 源码/DDL/Rust 工作区复核；不执行 DB/网络/写库，不改 spec/代码，不 commit。

### 7.1 B1–B12 闭合复验

| QA 项 | r2 状态 | 复验证据 / 备注 |
|---|---|---|
| B1 列名 `name`→`experiment_name` | **闭合** | L229（`build-set:82,89`）与 L662（`exp-cleanup:223`）均改为 `id,experiment_name,...`；fixture `tools.build_set_db_queries`/`tools.exp_cleanup_pure` 锁列名（L837/L852） |
| B2 `build-set` ladder 读已删 `legs` 列 | **闭合（设计）** | L237-240 如实记录 JS 源码 select `legs` 与 `create-strategy-library.sql:53-57` DROP 冲突；Rust 默认读 `definition.buyLegs` + fail-fast，退路显式报错并登记 divergence；fixture 用无 `legs` 列的 fake PostgREST（L240/L837）。仍需 182 只读确认现行 ladder 条目 `definition` 形状（见 §7.3） |
| B3 cheat `--dry`/`--add --dry`/`--update-expect` | **部分闭合（残留 R1）** | §1.2 L97/L100/L103、§2.1.4 L154/L158/L160/L162/L166/L167/L169、§2.1.5 L180 已逐项改正（dry 成功不写存档、error 行 dry 存档、`--add --dry` JS 仍调 Jev/Rust exit3、`--update-expect` 仅 caseId 命中、`--add` 空值 exit2）；**但 L144 CLI 代码块仍保留旧文案**「`--dry` 只组装 state（不烧 Jev）；run 模式仍写 cd-run 存档；--add 不写 fixtures」，与 L160/L166 直接矛盾（见 R1） |
| B4 golden-dog partialFail exit | **闭合** | L321 明确 async main 返回值被丢弃、JS 实际 exit0（默认严格复刻+divergence，修复需双侧+新 fixture）；§6.2 L868、OQ-5 L805 一致 |
| B5 build-set-signals 错误处理 | **闭合** | L269 改为查询 error throw→catch `console.error` exit1（`build-set-signals.cjs:61,72,126`），并补 fwdOf NaN/无下界/truthy 边界（L270）；§6.2 L867 一致 |
| B6 token-classifier 阈值/13 键/窗边界 | **闭合** | L358-360 补 `_priceUsable` 严格边界与闪崩窗左闭 `[tj-W,tj]`（含探针与同毫秒多点 fixture）；L366-375 逐项区分 config 可覆盖阈值与 9000/6000 硬编码、`pumpDumpPeakSeconds`；L379 列全 13 键（顺序与实测一致）；L386/L828 fixture 必含恰线/硬编码/闭窗/13 键 |
| B7 Rust 归属/环/模块路径 | **闭合** | §2.4 L335/L343、§2.10.1 L561、§2.10.2 L572、§2.10.3 L590、§2.10.4 L614（撤销 clone 环判断，纯配置变换归 richer-strategy）、§2.10.6 L632、§3.1 L721-734、§3.2 L738-767、§7 L898-903 均改为复用已落盘 `richer-strategy::{condition_evaluator,strategy::{validate,module_registry,point_type,sell_point_type,constants,normalize,engine,pack}}`；§3.2 已改为 `richer_core::fa_shared_constants`/`fa_pure_monitors`、`richer_fa::swings`/`lifecycle::get_factor_keys`、`richer_strategy` 等真实符号；依赖方向 `strategy→core`、`analysis→{core,strategy}` 无环 |
| B8 OQ-1/3/4 闭合 | **基本闭合（残留 R3/R4）** | §1.2 L85-110 完整 Jev 守卫（`UNSUPPORTED_LIVE_LLM` exit3、逐工具矩阵、无 sidecar、零网络/零写）；§2.10.1 L556-560 OQ-4 外置版本化 JSON 快照 + DB 最新 version/expectedVersion；§2.9 L521-529、§3.1 L727/L732、§3.2 L758/L767 OQ-3 共享 crate 归属；OQ 表 L801-810 OQ-1/3/4/10 CLOSED。**残留**：L805/L904/L924 宣称 Lead 已批准 B2/B12 例外修订，但本轮协调回执只确认 OQ-2；OQ-2 本身仍标 OPEN（见 R3/R4） |
| B9 排除清单/现役 tmp 例外 | **闭合** | L43-44 T14/T15、L48-53 计数拆清：1078 = 1073 JS 家族（顶层 669 + cheat 242 + buy 158 + 其它 4）+ 1 `.py` + 4 非脚本（3 data json + 1 txt），实测一致；6 个现役 `tmp-signals-*`/`tmp-famous-group-tooltip-realdom.cjs` → M6（T14）、`backfill-token-creates.cjs` → M4（T15，`--from-block/--to-block/--platforms/--dry` 已核对脚本 L27-30）；§7 L896/L904 同步台账/漂移登记 |
| B10 退出码/文案/退避/批量 | **闭合（个别措辞可再校）** | L231 build-set limitExp 仅满页 quirk；L403 build-token 直接 `process.exit(1)` vs `main().catch FATAL` 分流；L418 退避 1/2/4/8/16s（6 请求 5 sleep）；L421 GlobalTickCache 两 MISS 分支 columnsTag=null quirk；L429/L434/L441/L448 build-wallet 顶层参数 throw/`--days` 无值/NaN/readline/390 行；L464-465 gmgn 末次 flush exit1 与 `num(null)=0/undefined=null`；L670 tar 恰 5 文件；L679-683 旧四步 exit 4/3/9 与 batch 300；§6.2 L870-888 同步。小残留：L666 `withRetry`「最多 5 次」实为 `attempt=0..5`（初始+5 重试=6 次请求），建议改精确（非阻断） |
| B11 CaseCollection 幂等/对账/上限/租约 | **部分闭合（残留 R2）** | §2.9 L512/L519/L521-529 补全：事件步 `evRows.length !== evCount` 对账失配文案；普通 insert + 无 `UNIQUE(collection_id,source_event_id)`；`LIST_TOKENS_LIMIT=10000` list throw / syncStatus 静默截断；租约让位 warn+return → CLI 打印 OK/exit0；§5 L814、§6.1 L856 同步。**但 L524 末尾新增「（读方按源 id 去重）」与源码不符**（见 R2） |
| B12 批量/分页红线与 gap 归因 | **契约闭合（批准依据待 R3）** | §1.1 L72-73 记录 JS scan-unknown 无分页、golden-dog 200 批无分页与 `.in`≤100 例外；§2.3.2 L304-305/L322 定型 Rust 默认 ≤100+分页并登记 divergence；§2.4 L331 scan-unknown Rust 默认 id 排序分页；§2.8 L495/L500 更正 keyset/offset 归因（tmp-noconv offset 无缺 id 死循环，tmp-round-pnl keyset 缺 id 单列）；§6.1 L840/L841/L854 补 >100 候选与单批 >1000 行 fixture。需 Lead 对「默认改 ≤100+分页」的例外修订显式签字（R3） |

### 7.2 非阻断项闭合复验

已闭合：classInfo 13 键与新探针一致（L379）；`findFlashCrashPeriod` 左闭窗（L360）；`parse.js` 行号改为 136 行/L91-134（L713/L705）；`_test_wallet_profile_builder.cjs` 390 行（L448）；`replay.mjs` 奇数参数/`--archive` 路径解析（L180）；`build-wallet` `--days` 无值/NaN/resume readline/columnsTag（L429/L433/L434/L421）；gmgn `px.length>1`/查询 error quirk/末次 flush（L475/L464）；build-set-signals fwdOf/truthy（L270）；clone 10 函数 + 2 常量（L593）；exp-cleanup tar 5 文件与旧四步（L670/L679-683）；tmp-round-pnl 退出确定结论（L494）；tmp-noconv offset 说明（L500）；scan-copy dry-run 先 exit0/仅 commit 查 anchor（L692）；sybil maxCo/pairs 口径（L703）；backtest-token-case `pnl()` 只看 success 列差异（L649）；§1.1 `fetchAllExperiments` 名称/§2.14 引用（L72/L78）已修正。

残留非阻断项（建议随 R1–R4 一并修）：
1. L394 `readResumeFile` 仍称「其余行须 `/^\d+$/`（否则 throw 格式非法）」；源码 `build-token-profiles.cjs:106` 对后续 `#` 注释行直接 `continue` 忽略，只有非 `#` 非数字行才用 `/^\d+$/` 判非法；建议写清。
2. L666 `withRetry(label,fn,retries=5)`「最多 5 次」与源码 `for (attempt=0; attempt<=retries; attempt++)` 的 6 次尝试/5 次重试不一致；建议改「初始 + 5 重试 = 最多 6 次请求」。
3. L403 行号引用只写 `argv 循环 :172`，实际参数校验还有 `:174`（缺 exp|days）、`:175`（days 非法）、`:184`（实验不存在）；建议补全（不影响行为）。
4. L681「无实验 id 的引擎进程」措辞易读成别义，应为「无候选实验 id 的引擎进程」。
5. L322/L331 B2/B12 的 Rust 默认修改涉及 query 批次/分页，若 Lead 签字确认，建议在 `divergence.json` 同步登记具体条目 id（当前 §7 L904 只写文字）。

### 7.3 剩余阻断（R1–R4）

#### R1（B3 残留）L144 CLI 选项说明与修订后的正文矛盾

- **位置**：spec §2.1.4 L144：
  `--dry 只组装 state（不烧 Jev）；run 模式仍写 cd-run 存档；--add 不写 fixtures；--experiment 仍写 baseline 存档`
- **冲突事实**：同节 L160 已写「run 模式成功 `--dry` 的 `continue` 不 push → results=[] → **不写存档**；只有 dry 下某案异常 catch 写入 error 行才写 `dry:true` 存档」；L166 已写「`--add --dry` **仍烧 Jev**（仅跳过写回），Rust `--add` 任何 `--dry` 均 `UNSUPPORTED_LIVE_LLM` exit3」。源码 `run.mjs:510-514,534-536,250-253,261-262` 证实正文正确、L144 错误。
- **要求**：把 L144 改为与 L160/L166/L97/L100 一致（例如「run 成功 dry 不写 cd-run 存档；`--add --dry` JS 仍调 Jev，Rust 一律 exit3；`--experiment --dry` 仍写 baseline 存档」）。否则实现者按 CLI 块实现会复现 r1 B3 的错误。

#### R2（B11 残留）L524「（读方按源 id 去重）」无源码依据

- **位置**：spec §2.9 L524 末尾。
- **事实**：`case_events` 无 `UNIQUE(collection_id,source_event_id)`（`scripts/sql/create-case-collections.sql:116-131`），写入为普通 `.insert(evInsert)`（`CaseCollectionService.js:710`）；读侧 `BacktestEngine._loadGraduationEvents`（`BacktestEngine.js:2601-2646`）对 `case_events` 只 `select('token_address, payload, block_time')`，未选 `source_event_id`、**无任何按源 id 去重逻辑**，重复行会逐条 push 进 `_graduationEvents`（同 `tsMs` 稳定排序保留全部重复）。因此 L524 的括号断言错误，且削弱 B11「崩溃窗口可能重复事件」的风险描述（实际重复行进入回放事件流/计数）。
- **要求**：删除「（读方按源 id 去重）」；改为「读方不去重（`BacktestEngine` 按 token/kind 拉全行逐条 push）；重复事件行的回放影响须 fixture 记录/如 Lead 批准修复先加 DDL 唯一约束与 upsert，JS+Rust 双端同步」。

#### R3（B8/B12 治理）B2/B12 例外修订的「Lead 已批准」缺本轮可核对依据

- **位置**：spec L805（OQ-5「**Lead 已批准的例外修订**：B2…B12…」）、L904（divergence 登记「批准修订」）、L924（B12 闭合索引）。
- **事实**：本轮协调消息只确认「OQ-2 默认 `richer-cli::gmgn_client` 可接受」；未提供 Lead 对 B2（ladder 改读 v2 `definition` 而非 JS `legs` 查询）与 B12（golden-dog 批 200→≤100+分页、scan-unknown 全表改分页）的签字。而 Lead 的既定原则为「JS 怪癖默认逐位复刻（与 M2 divergence 一致）」，B12 的批次/分页修改会改变查询形状与部分结果集（>100 候选、单批 >1000 行、>1000 行表），属于行为 divergence，不能由 spec 自报批准。
- **要求**：由 Lead 明确书面确认 B2/B12 例外（并在 `divergence.json` 登记 id/理由/审批人），或将 Rust 默认改回严格复刻 JS 查询形状并仅记录截断/URL 风险（B12 原 QA 的备选）；未签字前不得派 rust-dev 按「已批准」实现。

#### R4（OQ-2 同步项）OQ-2 仍标 OPEN/保留「若 Lead 不愿」备选

- **位置**：spec L467（§2.7.1 迁移归属末尾「若 Lead 不愿在 Rust 复刻 HTTP 客户端，可保留 JS 回填直到 M7」）、L802（OQ-2 状态 OPEN（非阻断））、L783（切片「OQ-2 待 Lead 确认」）。
- **事实**：协调消息已确认「Lead 已确认 OQ-2 默认 `richer-cli::gmgn_client` 可接受」，默认即最小 Normal Auth `GET /v1/user/wallet_stats` 归 `richer-cli::gmgn_client`；备选「不愿则保留 JS」不应再作为并行默认。
- **要求**：把 OQ-2 标 CLOSED（与 OQ-1/3/4 同格），删除/降级 L467/L783 的未确认措辞；仅保留「如后续变更需 Lead 另裁」。此项为文档同步，不阻塞默认实现（`richer-cli::gmgn_client` 已获接受）。

### 7.4 最终结论

**FAIL（残余 NEEDS-FIX：B1–B12 主体已闭合，但 R1–R3 为剩余阻断、R4 为同步项）。**

- B1、B2（设计）、B4–B10、B12（契约文本）及大部分非阻断项已按 r1 预审修订，源码/DDL/Rust 工作区核对通过；r2 对 12 项 substantive 问题（列名、legs schema、dry/Jev 语义、exit0、signals throw、分类器阈值/13 键/闭窗、Rust 归属与无环、OQ-1/3/4 裁定、排除清单、旧四步/退避/退出码 quirk、Case 同步幂等/上限/租约、批量分页归因）均给出可执行且证据充分的修正。
- 仍有两处具体文档错误 **R1**（L144 与正文相反）、**R2**（L524 虚构读方按源 id 去重）和一处治理阻断 **R3**（B2/B12 例外缺 Lead 签字），以及 **R4**（OQ-2 状态未按已确认默认同步）需轻量修正。
- 修正 R1–R4（均文档/裁定级，无需重审公式或重跑零 DB 测试）并核对 `git diff` 后，即可改判 **PASS** 并放行 M3-T0 之后的工具实现与 fixture 录制。若 Lead 已在其他渠道签字确认 B2/B12，仅需把签字记录/日期补入 L805/L904/L924 与 `divergence.json`。

---

## 8. r3 最终复验（2026-12-24，commit `326e8096`）

- 复验对象：`docs/rust-migration/specs/tools/analysis-tools.md`（957 行），实测 `shasum -a 256` = `128a8a040c166e21883f5b7675b444b47d7ad88f010b229ddc3c02abcde5a741`（与协调消息一致）。
- 同步核对：`git show --stat 326e8096` 仅改该 spec（+25/-22）；`docs/rust-migration/divergence.json` 已含 `DIV-M3-TOOLS-001`/`DIV-M3-TOOLS-002`（`status: accepted-lead (2026-12-24, commit ce54a2c8)`）；目标 JS/脚本/Rust 文件相对基线 `093732b3` 无变化，§0/§7 的零 DB 单测与探针结论继续有效。本轮只读核对 + 更新本报告，不改 spec/其它文件、不 commit。

### 8.1 R1–R4 定向复验

| 项 | 复验结果 | 证据 |
|---|---|---|
| **R1** cheat CLI L144 旧文案与正文矛盾 | **闭合** | r3 L144 已改为：`--dry  run 模式仅组装 state/快照（不调 Jev），成功时不写 cd-run 存档（仅某案异常写 error 行 dry:true 存档）；--add --dry JS 仍调 Jev（Rust --add 任何模式均 UNSUPPORTED_LIVE_LLM exit3）；--experiment --dry 仍写 baseline 存档（不调 Jev）`——与 §1.2 L97/L100/L103、§2.1.4 L160/L166/L169 及源码 `run.mjs:510-514,534-536,250-253,261-262` 一致；全文 grep 已无「run 模式仍写 cd-run 存档」「--dry 只组装 state」旧串 |
| **R2** L524「读方按源 id 去重」失实 | **闭合** | r3 L524 已删除该断言，改为：「**读侧不去重**：`BacktestEngine._loadGraduationEvents`（`BacktestEngine.js:2601-2646`）对 `case_events` 只 `select('token_address, payload, block_time')`（未选 `source_event_id`），逐条 push 进回放事件流（同 `tsMs` 稳定排序保留全部重复）——重复事件会进入回放事件流/计数」；与源码行号/行为逐项核对一致，并补 fixture 要求（重复插入 + 回放事件流含重复行） |
| **R3** B2/B12 例外缺 Lead 签字/divergence 未登记 | **闭合** | 协调确认 Lead 2026-12-24 已签（commit `ce54a2c8`）；实测 `docs/rust-migration/divergence.json` 已有两条：`DIV-M3-TOOLS-001`（`tools/buy-point-build-set`，loadLadderLegs 改查 `definition.buyLegs`，JS v2 DDL 无 `legs` 列）+ `DIV-M3-TOOLS-002`（`tools/query-pagination`，golden-dog `.in` 200→≤100+分页、scan-unknown id 分页），均 `status: accepted-lead (2026-12-24, commit ce54a2c8)`；spec L9/L72-73/L240/L322/L331/L805/L904-906/L917/L923/L927 同步标注 B2/B12 签字与条目，且已删除「严格 200/无分页 parity」并行默认（L322/L331） |
| **R4** OQ-2 未按 Lead 确认同步 | **闭合** | grep 确认再无 `OQ-2 OPEN`/`若 Lead 不愿`/`待 Lead 确认`；L467 改「OQ-2 CLOSED，Lead 2026-12-24 确认默认」+ 删除 JS 回填并行备选；L483/L734/L783/L802 同步 CLOSED；§2.7.1 默认归属 `richer-cli::gmgn_client`（最小 Normal Auth GET `getWalletStats`） |

### 8.2 r3 非阻断项复验

- L394 `readResumeFile` 已按源码改写（首个 `#` 指纹；后续 `#` 行 `continue` 忽略；非 `#` 数字行判非法 join done）——与 `build-token-profiles.cjs:103-114` 一致。
- L403 `build-token-profiles` 错误分流行号已补全（`:172` 未知参数 / `:174` 缺 exp|days / `:175` days 非法 / `:184` 实验不存在）。
- L666 `withRetry` 已改为「`retries=5` → `attempt=0..5` 最多 6 次请求（初始 1 + 5 重试）、最多 5 次 sleep（400/800/1600/3200/6400ms+rand）」——与 `exp-cleanup.cjs:166-186` 一致。
- L681 旧 delete 措辞改为「无候选实验 id 的引擎进程（`ps` 命令行含候选实验 id 才拦截）」——与 `exp-cleanup-delete.cjs` 一致。
- 其余 r1/r2 已闭合条款（B1–B12、非阻断）在 r3 未回退；r3 增量 diff 复核未引入新的行为/查询/退出码错误。

### 8.3 记录性小项（非阻断，不阻碍放行）

1. `divergence.json` 两条例目实际由提交 `f6da6a72`（`docs(rust-migration): 登记 DIV-M3-TOOLS-001/002`，父提交为 `ce54a2c8`）写入，条目 `status` 与 spec 引用 Lead 签字 commit `ce54a2c8`；协调消息亦以 `ce54a2c8` 为签字提交。属于提交归属记录差异，不影响签字事实与条目内容；建议后续在台账/条目附注实际入库提交 `f6da6a72` 或在 `ce54a2c8` 提交说明补记，无需为此改 spec。
2. spec L240/L322/L331 仍夹带「（Lead 将写入；批准人 Lead / 日期 2026-12-24）」的将来时注记，而 `divergence.json` 条目已落盘；建议下次维护改为「已写入 divergence.json（`DIV-M3-TOOLS-001/002`）」的完成时措辞（纯文案，不影响契约）。
3. r3 未在 §8 B1–B12 闭合索引表中单列 R1–R4 行（仅在版本头声明 v3 闭合 R1–R4）；本报告 §8.1 已独立留痕，建议下版如需可补「附：QA r2 R1–R4」小表。
4. `ce54a2c8` commit 本身为 M3 TPA/卖门 spec r2 QA PASS 报告提交；本报告只以协调消息与 `divergence.json` `accepted-lead` 条目交叉确认 R3 签字，未发现其它文件引用冲突。

### 8.4 最终结论

**PASS。**

- r2 复验提出的 **R1、R2、R3、R4 全部闭合**：R1 修正 L144 CLI 说明（与源码及正文一致）；R2 修正 L524 读侧去重失实描述并补 fixture；R3 由 Lead 2026-12-24 签字确认 B2/B12 例外，`divergence.json` 已登记 `DIV-M3-TOOLS-001`/`DIV-M3-TOOLS-002` 且 spec 全处同步；R4 OQ-2 已标 CLOSED 并定型 `richer-cli::gmgn_client`。
- B1–B12 与 r1 非阻断项保持闭合，r3 增量未引入新错误；既有 16 个零 DB 单测全绿、PACK 内容/版本/键集探针复核一致。
- 上述 §8.3 三项仅为记录性/文案级建议，不构成阻断。**M3 analysis-tools spec 可放行**，可依 §4 切片进入 rust-dev 实现与 fixture 录制；实现期须遵守 §1.2 Jev 守卫（exit3/零网络）、§2.10.1 OQ-4 外置版本化内容、`DIV-M3-TOOLS-001/002` 已批准分页/definition 差异，并在 182 跑批前按红线 15 固定 HEAD 与版本断言。
