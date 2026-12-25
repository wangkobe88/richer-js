# QA 独立验证报告：M3 写库 / 剩余工具真实 PostgREST 传输切片

- 验收人：rm-qa（独立验证）
- 日期：2026-12-25
- 验收对象：main 合并提交 `bd3c852ebc6823baba33e321c647dc4dd001a2db`（`feat(rust-cli,rust-engine): M3 write/remaining tool gateways (clone, exp-cleanup, strategy library, case-sync, btc create) + loopback E2E`；第一父 `9958be24e` + 分支提交 `701086041`〔`feat/m3-real-transport-write`〕）
- 规格：`docs/rust-migration/specs/tools/analysis-tools.md` §9A（当前 sha256 `ababc2cdc8605b848018201929670e5e0112d0f253f68bee7367add73f4a8082`；§9 只读切片索引 sha 基线此前为 `b26edd42…`）
- 隔离快照：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m3-write bd3c852eb`。全部阅读、编译、测试、探针、篡改反证均在快照完成；未改 main、未 push、未碰 Desktop 仓库。验证期间观察到 main 被其他会话推进（`c99bc5003`），本报告固定以任务指定快照 `bd3c852eb` 为准。
- 环境：macOS 15.1.1；rustc 1.100.1 / cargo 1.100.1；Python 3.12.7；Node v23.4.0。全程**零真实外网 / 真实 DB / 真实 key**（仅 loopback fake PostgREST + 哨兵 key，不打印 secret）；cargo 全部 `--offline`；未执行任何真实删除。
- 环境前提：快照缺未跟踪 `config/strategy-packs/trading-standard-v1.json`（`tools_cli7` 既有测试前提）；临时复制后完成全量测试，验证完毕已清理，不纳入提交。
- 规格对照源（除交付测试外独立阅读）：JS `scripts/clone-experiment.cjs`、`scripts/exp-cleanup.cjs`、`scripts/exp-cleanup-{list,archive,delete,readback}.cjs`、`scripts/deploy-trading-strategy.cjs`、`scripts/deploy-factor-generation-pack.cjs`、`scripts/migrate-sell-debounce-legs.cjs`、`src/web/services/StrategyLibraryService.js`、`scripts/sync-case-collection.cjs`、`src/web/services/CaseCollectionService.js`、`scripts/backtest-token-case.cjs`、`src/trading-engine/factories/ExperimentFactory.js`、`src/trading-engine/entities/Experiment.js`；`@supabase/postgrest-js` **v2.93.3** 源码（从本机 npm cache 解包于隔离目录，仅阅读未执行）。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| 交付范围 / 真实生产接线 | **PASS** | 5 个写库/剩余工具域（clone-experiment、exp-cleanup + legacy 四步、strategy deploy/derive-pack/migrate-debounce、case-sync、backtest-token-case create）CLI 入口均已从 `Unavailable*` 切到 `ProdStore::from_env()` + `Prod*Gateway/Repo`；`--dry` 零写、只建行不启动引擎 |
| JS 查询/写入语义逐项对照 | **PASS（含非阻塞注记）** | 读取表/列/过滤/排序/分页/keyset、写入 body 形状（对象 vs 数组）、`columns=`、`on_conflict`、`Prefer`、`Accept`、`Content-Profile`/`Content-Type`、DELETE 无 body、错误/退出码、CAS/乐观并发、校验时机、`save()` 吞错逐项核对 JS 与 postgrest-js v2.93.3；核心语义一致，偏离/注记见 §7 |
| QA N1–N11 处置核对 | **基本属实（N1/N3/N4 仅新写网关，既有只读切片保留原形状并披露）** | 逐项源码+探针核对见 §6；N2/N6/N8 有 committed 测试且篡改可捕获 |
| 自写独立 loopback probe（不复用交付测试支持） | **PASS** | Python 标准库 fake PostgREST + 真实 `richer-cli` 二进制，**759/759 断言通过**（S1–S7：clone dry/commit/live/reuse/case、exp-cleanup dry/refusal/commit/skip-derived/batch、legacy 四步、strategy 三工具、case-sync list/单票全链/租约/失配、btc create/report/run、安全/curl/dotenv）；另临时 Rust probe 覆盖 ProdCaseCollectionRepo CRUD 写路径 **1/1 passed**（已删、未提交） |
| 提交测试 | **PASS** | `cargo test --manifest-path rust/Cargo.toml -p richer-cli -p richer-analysis -p richer-engine --offline`：**105 个测试二进制 + 3 个 doc-test harness（0 tests），907 passed / 0 failed / 0 ignored，exit 0**；关键 `m3_prod_write_gateways` 15、`m3_prod_case_sync_e2e` 4、`m3_prod_exp_cleanup_e2e` 5、`m3_prod_gateways` 25（与交付声称的 15/4/5/25 一致；总计数与声称 106/899 有差异，见 §7-N8） |
| `RUSTFLAGS="-D warnings" --no-run` | **PASS** | exit 0，0 warning（`grep -c warning` = 0） |
| 静态纪律 | **PASS** | 全部新增/修改生产文件无 `.unwrap(`/`.expect(`/`panic!`/`unsafe`/`SystemTime`/`.round(`；`git diff --check` 干净；无 Cargo.toml/Cargo.lock 变更、无新增 crate |
| tamper 反证 | **PASS（13/13 被 committed 测试捕获）** | exp-cleanup dry 守卫、ticks 归属守卫、clone Prefer、clone status=stopped、clone dry 守卫、strategy expectedVersion+1、strategy validate 先于写 HTTP、case upsert ignore-duplicates、case `.single()` Accept object、btc validate、btc 14 列键序、btp TICK_BATCH 101、N8 RJ_ROOT dotenv；全部还原并确认干净 |
| 安全/破坏性守卫 | **PASS** | exp-cleanup DELETE 仅在 `--commit` 且前置断言通过后可达；dry/refusal/归档不符/keep 相交/非回测/在运行/ticks>0 路径均零 DELETE；先子表后实验行；恰好 select=id + `Prefer: return=representation`；service key 仅 env，anon-only/缺 env 零 HTTP；curl -K 0600/Drop/argv 无 secret；输出/错误无 key |
| 诚实核对（残留/未完成项） | **PASS（含 1 项文档登记不实，见 §7-N1）** | GMGN 外部 HTTP 仍 Unavailable、cheat/buy-point Jev exit 3、真实 182 冒烟未跑、specSha 未重录、W4 web 未切共享 case_collection、btc save 吞错=JS parity、`.single()` Accept 未在真实 182 PostgREST 实测 均属实；**exp-cleanup 顺序执行 vs JS 并发池在 spec 称「已登记」但 divergence.json 无对应条目** |
| **总体** | **PASS（范围限定）** | **M3 写库/剩余工具真实 PostgREST 传输切片 PASS**；不含真实 182 冒烟、GMGN HTTP、Jev 入口、W4 web 切换与 specSha 重录；**不构成 Gate 3 完成或审批结论** |

## 1. 交付范围与接线核对

相对第一父 `9958be24e` 的合并差异（`git diff 9958be24e..bd3c852eb --stat`）：19 文件 / +4724 −48；无 Cargo 清单/lock 变更、无新增 crate、`divergence.json` 未改（与 spec §9A 一致，但也导致 §7-N1）。

- 新生产网关：`prod_gateways/{clone,exp_cleanup,strategy_library,case_sync}.rs` 全新；`prod_gateways/mod.rs` 新增 JS-faithful wire helpers + N8 dotenv 路径；`prod_gateways/backtest_token_case.rs` 写路径 `create_experiment` 实现。
- CLI 接线替换（`Unavailable*` → 生产网关）：
  | 命令 | 入口 | 网关 |
  |---|---|---|
  | `clone-experiment` | `clone_experiment::run_cli_subcommand` | `ProdCloneGateway` |
  | `exp-cleanup` | `exp_cleanup::run_cli_subcommand` | `ProdExpCleanupGateway` |
  | `exp-cleanup-{list,archive,delete,readback}` | `exp_cleanup_legacy::*` | `ProdExpCleanupGateway` |
  | `strategy {deploy,derive-pack,migrate-debounce}` | `strategy_tools::run_cli_subcommand` | `ProdStrategyLibraryRepo` |
  | `case-sync` | `case_sync::run_cli_subcommand` | `ProdCaseCollectionRepo` |
  | `backtest-token-case` | `backtest_token_case::run_cli_subcommand` | `ProdBtcGateway`（读 + create） |
- `lib.rs` usage / `status_json.migrationStage` 更新为 `M3-real-transport-write`，`tests/m2_t8_cli.rs` 同步断言。
- 既有只读切片 13 模块/15 命令未改行为（§9 交付的表面保持；仅 `ProdStore::client`/`jsval_to_json_value` 可见性放宽为 `pub(crate)`，`from_env` dotenv 路径扩展）。旧 helper `upsert_rows`（return=minimal/无 columns）与 `select_maybe_single`（limit=2）仍在且只被既有只读网关使用（`profile.rs`/`wallet_profiles.rs`/`gmgn.rs`/`buy_point.rs`）。

## 2. JS 语义逐项对照（核心）

### 2.1 clone-experiment（`scripts/clone-experiment.cjs`）

| 项 | JS | Rust | 结果 |
|---|---|---|---|
| 基底读取 | `experiments.select('*').eq('id',src).limit(1)` | `select=*&id=eq.src&limit=1`（Many，Accept 默认 `*/*`） | 一致 |
| `--pack` 解析 | `strategy_library.select('id,name,version,definition').limit(1)`，`UUID_RE /i` → `eq id` 否则 `eq name`；错误被解构吞掉 → `策略包不存在` | 同列、limit=1、大小写不敏感 UUID 正则、同吞错路径、同错误文案 | 一致（探针验证 `a,b(c)中文` 编码 `%2C%28%29`+UTF-8） |
| `--executor` | `executors.select('name,address,blockchain').eq('id',id).single()`，缺行/错→`执行器不存在`，非 bsc→`执行器区块链不符` | `Accept: application/vnd.pgrst.object+json`、无 limit；PGRST116/0 行→None→同文案；链检查一致 | 一致（探针验证 Accept object/无 limit） |
| `--reuse-wallet` | `experiments.select('config').eq('id',reuse).limit(1)`，无行/无 wallet→同文案；executorId 引用 / privateKey 密文两形态 | 同列/limit/两形态；dry 输出只含 address/executorId，不含 privateKey（探针验证 stdout/stderr 无 secret） | 一致 |
| case 集合 | `case_collections.select('name').eq('id',cid).maybeSingle()`；0/多行→`无对应集合` | `Accept: application/json`、**无 limit**、>1 行 PGRST116→同错误（探针验证 0/1/2 行） | 一致（N4 新网关） |
| 引用包核对 | `strategy_library.select('name,version,definition').eq('id',cfg.strategyId).single()`，0/错→`无对应策略包`；`modules.pointType` 依赖检查 | 同列、Accept object、无 limit、PGRST116→None→同文案 | 一致 |
| 配置变换 | `stripPackOwnedKeys` / `applyPackReference`（旧腿+libraryRefs 剥离、`--pack` 必填转换）/ 模式转换 / pointTypes/sell-point-types/sell-policy/per-card-bnb/gmgn-prebuy | 纯函数位于既有 `richer-strategy::strategy::clone_config` 等，本切片不改 | 既有纯逻辑保持（探针验证关键剥离/转换） |
| `--dry` | 打印后 `[dry] 未写库` exit0，不写库 | 同；探针断言 dry 仅 GET、零 POST/PATCH/DELETE、不建产物 | 一致 |
| 写入 | `experiments.insert(row)` 单对象、**无 select/Prefer/on_conflict**；`status:'stopped'`；9 键顺序 `id,experiment_name,experiment_description,trading_mode,strategy_type,blockchain,kline_type,status,config`；`config={...cfg,name}`；只建行不启动 | `build_js_mutation_request` POST 单对象 body、无查询参数/无 Prefer/Accept 默认；9 键顺序一致；status stopped；无 spawn/无 update | 一致（探针逐键断言） |
| 错误/退出 | 顶部参数/`--no-gates`/live 缺钱包源 → stderr 文案 exit1；成功 `NEW_ID=<uuid>` exit0 | 同文案/退出码；NEW_ID 与 body.id 一致（probe） | 一致 |

### 2.2 exp-cleanup + legacy 四步（`scripts/exp-cleanup*.cjs`）

| 项 | JS | Rust | 结果 |
|---|---|---|---|
| 清单分页 | `experiments.select(8列).order('id').range(off,off+999)`；`--before` 目标 5 列 `id,experiment_name,created_at,trading_mode,status` limit1；trades 7 列 limit5000；signals HEAD count；ticks HEAD count `.in(experiment_id, ≤50)` | 列/顺序/offset+limit=1000/过滤/HEAD `select=id`+`Prefer: count=exact`/批 50 全部一致；raw `config-%3EpointTypes-%3Eactive`、`experiment_id=in.%28e1%2Ce2%29` 编码经探针核对 | 一致（探针 dry 请求数/形状逐条断言） |
| 归档 | `experiments.select('*').in('id',≤50)`、行集必须=清单、写 archive+md5、复用既有归档校验行集 | 同；chunk 50；既有归档行集不等→`既有归档行集 ≠ 本次清单` | 一致（探针 mismatch 场景零 DELETE） |
| 派生导出 | `execFile` 并发 `--derived-concurrency`（默认 6） | **顺序逐个**执行（`for id in todo`），脚本/文件/断点/tar 逻辑保持 | 已登记偏离？**见 §7-N1（spec 称已登记但 divergence.json 无条目）** |
| 删除前断言 | 非 backtest/在运行/ticks=0/无引擎进程/归档 id 集一致/ASSERT_OK；任一不过 abort | 顺序一致：候选守卫→ticks 守卫→commit 分支（归档目录/归档校验/派生）→进程探针→leftRows 复核 backtest/运行态→删除前 ticks 复核→count→ASSERT_OK | 一致（探针：ticks>0、非回测、在运行、keep 相交、归档不符均零 DELETE/零写） |
| 删除执行 | 三子表并行、chunk `min(batch,400)` 并行 DELETE `eq experiment_id .in id .select('id')`（Prefer representation）；再 DELETE experiments `eq id .select('id')`；返回 0 行再 verify；返回 >1 抛错 | 单表/单批顺序；查询/过滤/Prefer/select/body 形状逐字一致；chunk `min(batch,400)`；先子表全部删完再删实验行；verify/返回值判断一致 | 一致（顺序 vs 并发见 N1）；探针 `--batch 2` 验证 signals 3 批 [2,2,1]、trades [2]、tokens [2,1] |
| 读回 | 实验表 `order('id').range`（仅 offset0 Prefer count=exact，缺头→0）；11 子表 HEAD count `.in(experiment_id, ≤10)`；悬空引用/keep/exit3 或 4 | 列/顺序/offset/limit/count 头行为一致；子表 chunk 10；坏→3（优先）、非 ok→4；探针 12 ids 验证分块 [10,2] 与 dangling/child 残留守卫 | 一致 |
| dry-run 安全 | 缺省无 `--commit` 只读清单+核对 | `if !ctx.opts.commit` 在归档/派生/删除之前 return；探针断言全请求 GET/HEAD、零 POST/PATCH/DELETE、不创建归档目录 | 一致（tamper T1 被测试捕获） |
| legacy list/archive/delete/readback | 四步脚本参数/输出/退出码（usage 2、ABORT 9、FATAL 1、readback 3/0、delete 0/4）；`experiment_tokens` select limit **300**、其余 400，无子批；delete 无子批删除；readback 11 表 chunk 10 | 同；探针逐项验证（incl. experiment_tokens limit=300、archive 不符/缺归档/keep 相交 exit9 且**零 HTTP**、readback 12 ids chunks [10,2] exit3） | 一致；legacy readback 额外 `order/offset/limit` 参数见 §7-N2 |
| 重试/瞬态 | `withRetry` 6 次、退避 `min(8000,400*2^n)+jitter(0..199)`、瞬态正则；非瞬态直抛 | 同（`db_call` 标签前缀/退避/次数）；缺 `Content-Range` 时 Rust 直接 fail-closed（见 §7-N3） | 基本一致（N3 安全方向） |

### 2.3 strategy library（`StrategyLibraryService.js` + 三脚本）

| 项 | JS | Rust | 结果 |
|---|---|---|---|
| `list()` | `strategy_library` 7 列 `order created_at asc`；再 `experiments select id,config` 计 `usageCount`；附 `buyLegCount/sellLegCount` | 同两查询（含无分页/无排序 usage）；行键顺序原行+3 个附加键；`usageCount` 只认非空字符串 `strategyId` | 一致（探针+committed） |
| `getById` | 7 列 `.eq(id).single()`（0 行 PGRST116 抛错） | 同列 Accept object 无 limit；PGRST116→None 由调用层映射（deploy/derive 缺行→`策略包不存在`，update→`策略库条目查询失败: JSON object requested…`） | 一致（探针/committed） |
| `get_by_key` | 4 列 limit1 id/name（大小写不敏感 UUID） | 同 | 一致（探针大写 UUID） |
| `create` | 先 `validatePack`（errors join `"; "`）→ `insert({name:String(name).trim(), description:String(description||''), definition}).select('id,name,version').single()`；`23505→条目名已存在: <原始 name>` | validate 先于 HTTP；POST `?select=id,name,version` 单对象 body 键序 `name,description,definition`、`Prefer: return=representation`、Accept object；23505 映射原始未 trim name | 一致（tamper T7；探针 23505/trim） |
| `update` | `getById` → `validatePack` → PATCH `id=eq&version=eq.expected&select=id,name,version`，body `{name.trim, description, definition, version: expected+1, updated_at: ISO}`（`new Date()`）；0 行/PGRST116→`策略库条目更新失败: …`；23505→409 文案 | 同顺序（先 getById HTTP 再 validate 再 PATCH）；body 5 键顺序与值一致（clock ISO）；过滤 `version=eq.<expected>`；0 行/406 映射同 | 一致（tamper T6；探针验证 5 GET + PATCH 顺序） |
| `deploy` | `validatePack` 先行、dry 零 DB、commit 按 name 找条目→create 或 getById+规范化比较→SKIP 或 update | 同；读外部 `--pack-file` 快照（OQ-4 既有口径），dry 零 HTTP，SKIP 零 PATCH；探针验证 create/update/SKIP/23505/CAS/非法包零 HTTP | 一致 |
| `derive-pack` | 源包查询（错误→`策略包读取失败: msg`）、同名源产物拒绝、`deriveFactorPack`（仅换三门口 v2/v1、--only、已目标代次等价拒入库）、validatePack、dry、commit 同名 list→create/update（update 打印克隆 hint） | 同；探针验证 dry 1 GET、commit create/update、大写 UUID、`--only` 保留键、`--to v1` 同代次不出写；错误前缀一致 | 一致 |
| `migrate-debounce` | list→按 name/exclude/主包跳过过滤→逐包迁移计划（ok/fill/bypass0/conflict/invalid）→validatePack→dry 或 commit（先写 logs 备份再逐包 `svc.update` 乐观并发 +1） | 同；备份写 `<RJ_ROOT>/logs/sell-debounce-migration-<ISO>.json`（JS 写 `__dirname/../logs`，正常 cwd=仓库根等价）；探针验证 dry 零 PATCH/无备份、commit list+listExp+getById+PATCH 及 fill 默认值 | 一致 |
| 退出码/输出 | FATAL exit1、validate 失败 exit1、成功 0、CLI 未知子命令 2 | 同；前缀/文案经探针/committed 核对 | 一致 |

### 2.4 case-sync（`scripts/sync-case-collection.cjs` + `CaseCollectionService.js`）

- 该工具复用 `richer-analysis::case_collection` 共享服务（本切片未改服务纯逻辑；本切片只新增生产 `ProdCaseCollectionRepo`）。
- 仓库层 wire 对照（postgrest-js v2.93.3）：
  | 操作 | JS/postgrest-js | Rust `ProdCaseCollectionRepo` | 结果 |
  |---|---|---|---|
  | GET select | `select=cols`（去空格保留引号内）、过滤按调用序 append、`order=col.asc|desc`、`limit`、`count exact`→`Prefer: count=exact`、`head`→HEAD | 同；`encode_q` 与 URLSearchParams 一致（`in.(a,b)`→`in.%28a%2Cb%29`；`columns=%22a%22%2C%22b%22`） | 一致（探针 raw 断言） |
  | `.single()` | `Accept: application/vnd.pgrst.object+json`，无 limit | 同；对象/数组 2xx 响应均解析为单行校验 | 一致（tamper T9） |
  | `.maybeSingle()` GET | `Accept: application/json`，无 limit；>1 行客户端 PGRST116 | 同（探针验证 clone/case 两处无 limit） | 一致（N4） |
  | insert | 单对象 body 无 `columns`；数组 body 自动附加 `columns="a","b"`（首现去重）且 body 为数组；无 `.select()` 不加 Prefer、有 `.select()` 加 `select=`+`Prefer: return=representation`（single Accept object） | `object_body` 决定 body 对象/数组与 `columns`；返回列/模式同 | 一致（探针 CLI + 临时 Rust CRUD probe） |
  | upsert | `on_conflict=` + `Prefer: resolution=ignore-duplicates|merge-duplicates`（**不附加 return=minimal**）；数组同样带 `columns=`；对象 upsert 无 `columns=` | 同；`Prefer` 单元素；数组既有 `columns=` | 一致（tamper T8；CRUD probe 验证对象 upsert tags 与数组 upsert tags/ticks） |
  | update | PATCH 过滤；无 `.select()` 无 Prefer；有则 `return=representation` + `select=`（single Accept object） | 同 | 一致（探针 PATCH 形状 + CRUD probe） |
  | delete | DELETE 过滤，无 body、无 Prefer/select | 同 | 一致（探针 + CRUD probe） |
  | HEAD count | `select('id',{count:'exact',head:true})` → HEAD + `Prefer: count=exact`，缺 Content-Range→`count=null` | 同；缺失头→None，调用方按 JS `||0` 转 0 | 一致（探针 case_ticks/events HEAD） |
  | `.in` 去重 | `Array.from(new Set(values))` | `convert_filters` 去重保序 | 一致（N11 新网关） |
  | 错误 code | `{message, code}` 保留（service 用 23505→409） | `RepoError{message,code}` 保留 PostgREST code | 一致 |
- 既有核心语义不变（共享服务）：`_chain` 全局串行 / keyset tick 500 / 事件 count 对账上限 1000 / 水位回写 / 单次护栏 200000 / 租约 10min 让位静默 OK / B11 普通 insert 重复可重放 / syncStatus 10000 截断 / `--list` 空集合仍执行成员聚合查询（探针观察到 sweep+collections+tokens 共 3 请求，与 JS 一致）/ 结果计数与输出文案。
- CLI 输出/退出码（0/1/2）；探针验证进度前缀与 `[CaseCollectionService] 同步完成` 日志在 stdout 交错（`… [CaseCollectionService] 同步完成…\nOK`）与 JS `process.stdout.write` + `console.log` 完全同形态；租约 yield exit0；事件对账失配写 failed 后 exit2。

### 2.5 backtest-token-case create（`scripts/backtest-token-case.cjs` + `ExperimentFactory.js` + `Experiment.js`）

| 项 | JS | Rust | 结果 |
|---|---|---|---|
| 读取顺序/列 | `experiments select id,experiment_name,config eq id limit1` → `wss_events select block_time eq kind token_create eq token order block_time asc limit1` → `strategy_library select id,name,version,definition,updated_at eq name/id limit1`；report signals limit500/trades 2000；run status limit1 | 逐项一致（探针 dry/commit 请求序列/查询断言；read-only 切片既有） | 一致 |
| 配置组装/校验 | `signalGateReal===true`、`strategyId` 必填、包腿/门模块必查、窗口 pre/post、`tokenAddresses:[TOKEN]`、`buySignalMaxPerToken` 提到 ≥ 买腿数、默认名/描述、dry 打印 | 既有纯逻辑（探针验证窗口/帽/默认名/dry 零 POST） | 一致 |
| DB env | `dbManager.getClient()`：缺 URL/缺 key（含 anon 回落）抛错；本工具先于创建失败 | `ProdStore::client()` 只接受 `SUPABASE_SERVICE_KEY`；缺 URL/service/仅 anon fail-loud 零 HTTP（错误文案不含 key）；先于 validate | 安全收紧（见 §7-N7） |
| 实体/校验 | `Experiment.fromConfig(cfg,'backtest')`：name/desc/chain/kline 真值回落；`status='initializing'`；`strategyType='fourmeme_earlyreturn'`；`validate()` errors join `', '` → `实验数据验证失败: …` | `Experiment::from_js` + `validate()` 同；错误文案逐字一致 | 一致（tamper T10；探针验证 3 GET 后零 POST 校验失败） |
| 写入 | `ExperimentFactory.save()`：`upsert(dbData,{onConflict:'id',ignoreDuplicates:false}).select().single()` → `POST experiments?on_conflict=id&select=*` 单对象 body、`Prefer: resolution=merge-duplicates, return=representation`、Accept object；`toDatabaseFormat` 14 列键序 `id,experiment_name,experiment_description,status,config,stats,trading_mode,strategy_type,blockchain,kline_type,started_at,stopped_at,created_at,updated_at`；`status='initializing'`、`trading_mode='backtest'`、`started_at/created_at/updated_at` ISO、`stopped_at:null` | `build_js_mutation_request` 精确同 URL/头（`Prefer` 以 `", "` 连接）+ 单对象 14 列键序（serde_json preserve_order）；探针逐键断言；committed `m3_prod_gateways` 键序断言（tamper T11 捕获）；只 POST 不启动/不写 live | 一致 |
| `save()` 吞错 | `catch { console.error('❌ 保存实验失败:', error.message); return false; }`；`createFromConfig` 仍返回 experiment；CLI 打印 `NEW_EXP_ID` exit0 | `to_database_format`/POST 错误均 `eprintln!("❌ 保存实验失败: …")` 后返回 `{id}`；exit0、stdout 仍 `NEW_EXP_ID`（探针 500 场景验证）；不含 secret | 一致（JS parity；spec 已披露） |
| `--dry` / `--run` / `--report` | dry 零写；run 终态拒绝重跑（查 status 后 spawn）；report 去重/cheat/BP/exec/pnl 口径 | dry 零 POST（探针）；run 终态 exit1 单 GET 未 spawn/未写 data（探针）；report 查询/输出/pnl 一致（探针） | 一致 |

### 2.6 Wire helpers 对照（`prod_gateways/mod.rs`）

| helper | 对照 postgrest-js v2.93.3 结论 |
|---|---|
| `JsFetchMode` / `build_js_select_request` | GET/HEAD `Accept-Profile: public`；`count_exact`→`Prefer: count=exact`；`head`→HEAD；`Single`→`Accept: application/vnd.pgrst.object+json`（不附加 limit）；`MaybeSingle` GET→`Accept: application/json` 且无 limit；`MaybeSingle`/`Single` mutation→Accept object（`mutation_accept_for`）。与 `PostgrestTransformBuilder.single/maybeSingle` 源码一致。 |
| `fetch_js_rows` / `validate_fetch_rows` | 解析 `Content-Range` 尾段为 i64；缺失→None（JS `count=null`）；`.single()` 恰 1 行、`.maybeSingle()` ≤1 行否则 `PGRST116` 文案，与 JS 客户端/PostgREST 406 同码同文案；2xx 空 body/数组/对象均按 JS 语义处理。 |
| `js_array_body_columns` | 与 postgrest-js `insert`/`upsert` 数组分支一致：跨行按首现顺序去重、每列加 `"`、逗号连接、空则不发。探针验证 `case_events`/`case_ticks`/tags 三条数组写入 raw `columns=` 逐键。 |
| `build_js_mutation_request` | `on_conflict=` → `columns=` → `select=` 参数顺序与 JS 设置顺序一致语义；`Prefer` 以 `", "` 连接（JS `Headers.append` 序列化）；DELETE 无 body；POST/PATCH `Content-Profile: public` + `Content-Type: application/json`；单对象 vs 数组 body 由调用方决定；新网关 upsert 不附加 `return=minimal`。 |
| `encode_q` / `clean_select_columns` | 与 `URLSearchParams`（WHATWG）逐样本一致（空格 `+`、`,` `%2C`、`(` `%28`、`)` `%29`、`>` `%3E`、`"` `%22`、`~` `%7E`、`*` 保留）；`select` 去引号外空白。 |
| 错误映射 | 2xx 外保留 PostgREST `{code,message}`；23505→业务文案；PGRST116→单行语义；缺 body/非 JSON 文案（既有 N5 行为不变）；不重试（工具层按需）。 |

## 3. 独立 loopback probe（自写，不复用交付测试支持）

- 脚本：`/private/tmp/qa-m3-write-probe/probe.py`（Python 3.12 标准库 `ThreadingHTTPServer` 自写 fake PostgREST，记录 raw method/path/query/headers/body，handler 断言失败即 500 并落 `S.errors`；驱动真实 `rust/target/debug/richer-cli`）。哨兵 key 不进 argv/输出。
- 结果：**passed=759 / failed=0**（`probe_final2.log`、`results.json`）；S7 另含真实 `ps` / `TMPDIR` 现场检查。
- 覆盖场景：
  | 场景 | 覆盖点（结果全通过） |
  |---|---|
  | S1 clone basic | dry 3 GET 零写、pack name/ref 形状、单对象 insert 9 键/无 select/无 Prefer/status stopped/config 剥离/旧腿剥离/name 注入/`NEW_ID`；缺基底/缺包/pack 错误吞错/`--no-gates` 零 HTTP/live 缺钱包；大写 UUID；comma/paren/中文 URL 编码 |
  | S1b clone live/reuse/case | executor `.single()` Accept object 无 limit + liveParams 默认；错误链；reuse-wallet `privateKey` 绝不打印；case_collections maybeSingle Accept json 无 limit、1/2/0 行分支 |
  | S2 exp-cleanup dry/refusal | 8 列 select/编码/order/offset/limit、trades 7 列 limit5000、signals/tick HEAD in 批 50；`--before` 目标查询；ticks>0/缺 Content-Range/非回测/运行中/keep 相交 均中止且零 DELETE；`--help` 零 HTTP |
  | S2b exp-cleanup commit | `--batch 2`：归档 GET 先于首次 DELETE；子表 chunk [2,2,1]/[2]/[2,1]；DELETE 形状/无 body/Prefer；先子表后实验行；归档/readback/delete-log 文件；readback 11 表 HEAD；归档行集不符零 DELETE 零 archive fetch |
  | S3 legacy | list 输出/JSON/零写；archive select=* in 批/md5/拷贝；delete 预检/ticks/`experiment_tokens` limit=300/其余 400/先子后实验/READBACK；归档不符、缺归档、keep 相交 exit9 零 HTTP；readback 12 ids 分块 [10,2]、child 残留+dangling exit3、全零 exit0；记录 legacy readback 额外 order/limit（N2） |
  | S4 strategy | deploy dry 零 HTTP、非法包零 HTTP、create/update/SKIP/23505/CAS（含 update 内部 getById 双查顺序）；derive dry/大写 UUID/create/update hint/`--only`/`--to v1` 同代次；migrate dry 跳过主包/commit 备份+fill+PATCH/非法 fill 零 HTTP |
  | S5 case-sync | `--list` sweep PATCH+collections+keyset 聚合 count/输出/空集/错误；单票全链 15 请求精确序列（单对象/数组、columns、on_conflict、ignore-duplicates 仅无 return=minimal、HEAD、水位、synced、sweep、status）；无待同步零写；缺成员/缺集合；租约 yield 无成员 PATCH exit0；事件对账失配写 failed exit2；全部请求 service auth |
  | S6 btc | create dry 3 GET/窗口/帽/名；commit POST 精确头/14 列键序/值/仅建 initializing 行；save 500 吞错 exit0+stderr+`NEW_EXP_ID`；validate 失败 3 GET 零 POST exit1；缺 env/anon-only 零 HTTP；report 查询与去重/pnl；`--run` 终态拒跑单 GET 无 spawn/无日志文件 |
  | S7 security | 请求延迟窗口检查 `$TMPDIR/richer-curl-<pid>-*.conf`：恰 1 个、mode 0600、含 apikey/Bearer/url；`ps -axo command=` curl argv 仅 `-K <path>`（无 key、无 `/rest/v1`、含 `--noproxy`/`-i`）；退出后 conf 与临时文件清空；401 文案；连接拒绝 `curl 连接失败` 无 key 且清理；仅 service key 可过 env 校验；RJ_ROOT dotenv（cwd 另置）、cwd dotenv、进程 env 优先 |
- 附加独立 probe（临时 Rust 集成测试，已删除、不提交）：`ProdCaseCollectionRepo` 非 CLI CRUD 写路径（create 对象+returning+single、23505 映射、update returning、add_token 全链[events count+tags 数组 upsert+dup maybeSingle+member 对象 insert]、update_token_note、remove_token maybeSingle+delete、add_token_tag 对象 upsert、remove_token_tag、remove 规模 GET+delete、ensure_sweep 一次）**1 passed / 0 failed**。

## 4. 篡改反证（快照内临时改生产代码 → 运行 committed 定向测试 → `git checkout` 还原；13/13 捕获，最终工作树 `git diff` 干净）

| # | 篡改内容 | 被捕获测试（退出 101） |
|---|---|---|
| T1 | `exp_cleanup.rs` dry-run 守卫 `if !ctx.opts.commit` → `if false` | `m3_prod_exp_cleanup_e2e::exp_cleanup_dry_run_loopback_zero_mutations` |
| T2 | `exp_cleanup.rs` ticks 归属守卫 `if tick_rows != 0` → `if false` | `m3_prod_exp_cleanup_e2e::exp_cleanup_refusals_and_archive_mismatch_do_zero_deletes` |
| T3 | `prod_gateways/clone.rs` insert `prefer: Vec::new()` → `["return=representation"]` | `m3_prod_write_gateways::clone_loopback_dry_then_commit_insert_shape` |
| T4 | `clone_experiment.rs` insert `status:"stopped"` → `"running"` | 同上 |
| T5 | `clone_experiment.rs` `--dry` 守卫 `if dry` → `if false` | 同上 |
| T6 | `prod_gateways/strategy_library.rs` update `expected_num + 1.0` → `expected_num` | `m3_prod_write_gateways::strategy_repo_loopback_read_write_and_version_upsert` |
| T7 | `strategy_library.rs` create 移除 `validate_or_err` | 同上（validate 先于 HTTP 断言） |
| T8 | `prod_gateways/case_sync.rs` upsert `ignore_duplicates` → false（resolution merge） | `m3_prod_case_sync_e2e::case_sync_token_sync_loopback_idempotent_second_run` |
| T9 | `prod_gateways/mod.rs` `build_js_select_request` Single 分支移除 Accept object | 同上 |
| T10 | `prod_gateways/backtest_token_case.rs` create `if !valid` → `if false` | `m3_prod_write_gateways::btc_create_validation_error_and_single_object_response` |
| T11 | `richer-engine/src/entities/experiment.rs` `to_database_format` 交换 started_at/stopped_at 键序 | `m3_prod_gateways::backtest_token_case_loopback_e2e` |
| T12 | `build_token_profiles.rs` `TICK_BATCH 100→101` | `m3_prod_write_gateways::n6_btp_tick_and_upsert_batches_stay_at_or_below_100` |
| T13 | `prod_gateways/mod.rs` `dotenv_path_for_rj_root` 忽略 RJ_ROOT | `m3_prod_write_gateways::n8_dotenv_path_follows_rj_root` |

还原后重建二进制并重跑：4 个 M3 关键测试二进制 49 passed / 0 failed；独立 probe 重跑仍 **759/0**。

## 5. 测试计数与构建检查

命令（快照 `/private/tmp/qa-m3-write`，补齐未跟踪 `config/strategy-packs` 后）：

```bash
source "$HOME/.cargo/env"
cargo test --manifest-path rust/Cargo.toml -p richer-cli -p richer-analysis -p richer-engine --offline
# exit 0；105 个测试二进制 + 3 个 doc-test harness（均 0 tests）
# 907 passed / 0 failed / 0 ignored
```

- 关键测试二进制：`m3_prod_write_gateways` **15**、`m3_prod_case_sync_e2e` **4**、`m3_prod_exp_cleanup_e2e` **5**、`m3_prod_gateways` **25**（均 0 failed）；相关既有工具批：`tools_cli9_exp_cleanup` 22、`tools_cli10_btc` 3、`tools_cli13_case_sync` 4、`m5_traders_base` 21，全部通过。全程未出现 `m5_traders_base::preapprove_is_nonblocking_and_sell_join_waits_same_job` 抖动。
- 与交付声称（106 binaries / 899 passed）差异：实测 **105 binaries / 907 passed / 0 failed / 0 ignored**（含 3 个 0-test doc harness；无 skipped 测试）。关键二进制计数与声称一致；疑为计数口径/上一轮状态，非缺陷（见 §7-N8）。
- warnings：`RUSTFLAGS="-D warnings" cargo test ... --no-run --offline` → **exit 0、0 warning**。
- 静态扫描（`git diff 9958be24e..bd3c852eb --name-only` 的全部生产 `.rs`）：无 `.unwrap(` / `.expect(` / `panic!` / `unsafe` / `SystemTime` / `.round(`；无 `Cargo.toml`/`Cargo.lock` 变更、无新增 crate；`git diff --check` 干净。
- 临时未跟踪 `config/strategy-packs/` 验证完毕已删除；临时 probe 测试已删除；最终工作树唯一新增为本报告。

## 6. QA N1–N11 处置核对

| 项 | 交付声称 | 核对结果 |
|---|---|---|
| N1 | 新写网关统一 `.single()`→Accept object（无 limit）；既有只读网关不改 | **属实**（clone 两处、strategy getById/create/update、case-sync single/写回、btc create POST 均验证 Accept object；旧 `select_maybe_single` limit=2 仅 `buy_point.rs` 保留，既有只读网关 limit=1 不变；tamper T9） |
| N2 | exp-window 缺 Content-Range 保持 fail-closed + 新测试 | **属实**（`n2_exp_window_missing_content_range_stays_fail_closed`；probe 另观察到 exp-cleanup count HEAD 缺头亦 fail-closed，见 §7-N3） |
| N3 | 新写网关按 supabase-js wire（resolution 仅、select 才 representation、Prefer `", "`、数组 columns、对象 body）；旧 `upsert_rows` 不改 | **属实**（probe 对 clone/strategy/case/btc 逐条断言；旧 `ProdStore::upsert_rows`/`select_maybe_single` 仍供只读切片 upsert/maybeSingle，已披露） |
| N4 | 既有 maybeSingle limit=2 不改；新写网关 maybeSingle GET 数组无 limit、>1 PGRST116 | **属实**（clone case_collections 与 case-sync target 均 Accept json + 无 limit；probe 0/1/2 行） |
| N5 | 错误映射沿用 request_raw（保留 code/message），非 JSON/空 body 不变 | **属实**（23505/PGRST116/401/500 文案核对；题面 N5 边角未改） |
| N6 | 新增 btp 批 ≤100 测试 | **属实**（测试存在；tamper T12 100→101 捕获） |
| N7 | GMGN HTTP 未接维持原状 | **属实**（`UnavailableGmgnTransport` 仍在两工具二进制入口） |
| N8 | 修复 RJ_ROOT dotenv 路径 + 测试 | **属实**（纯函数 + 二进制测试 + probe；tamper T13）；副作用：RJ_ROOT 现对所有工具生效（见 §7-N6） |
| N9 | README/migrationStage 同步；fixture-index/ledger specSha 仍锁 v6，本切片未重录 | **基本属实**：`migrationStage=M3-real-transport-write` 且 `m2_t8_cli` 已改；spec §9A 已加；fixture-index 与 ledger 均仍 `6e7931f6…`（当前 spec sha `ababc2cd…`，无 tools 测试强校验）；README M3 行仍写「写库切片已交付分支待独立 QA」——提交当时属实，本 QA 后需随合并/Gate 3 流程更新 |
| N10 | scan-copy 探针 72s 超时留档不改 | **属实**（本切片未改 `scan_copy` 探针/超时；仍无 30s `Promise.race`） |
| N11 | 既有 `PgFilter::In` 不改；新 case `.in` 去重 | **属实**（`prod_gateways/mod.rs` 既有 `PgFilter::In` 未改；`case_sync.rs::convert_filters` 去重保序） |

## 7. 发现列表

**阻断 B：无（0 项）。**

非阻塞 / 观察项（不阻断本切片 PASS；建议 Gate 3 前收口或文档化）：

- **N1（文档登记不实，建议 Gate 3 前补登记）**：spec §9A 风险项称 `exp-cleanup` 顺序确定性执行 vs JS 并发池为「**既有已登记偏离**」，但 `divergence.json` **无对应条目**（本切片未改 divergence.json，DIV-M3-TOOLS 仅 001–004：ladder legs / 分页 / 正则子集 / 进程探针；全仓非 QA 文档搜索亦无该登记）。实际代码：统一工具候选预统计、`fetchAllExperiments`、子表删循环、trades/stats 均顺序；legacy 同。请求集合/断言/批大小/删除顺序（先子表后实验）与 JS 等价，无数据安全差异，但破坏性清理在大候选集上会明显慢于 JS 并发池。建议新增 DIV-M3-TOOLS-005（或修正 §9A 措辞）。
- **N2（legacy readback wire/错误边角偏离，轻）**：`exp-cleanup-readback` JS 为 `experiments.select(5列,{count:'exact'})` **无 order/offset/limit**；Rust 复用 `readback_experiments_page(0,1000)` 发 `select=5列&order=id.asc&offset=0&limit=1000&Prefer: count=exact`（probe 已记录）。≤1000 行时结果等价（JS 亦受 Supabase max-rows 约束），但 `danglingRefs`/`namedRemaining` 行序依赖服务端返回序，可能不同；legacy readback 子表错误文本 Rust 仅为 `message`，JS 为 `${code} ${message}`（仅错误展示）。建议文档化或对齐。
- **N3（count HEAD 缺 Content-Range 的语义偏离，安全方向）**：`ProdExpCleanupGateway::count_head` 缺头直接报错（probe：exp-cleanup ticks 计数 HEAD 缺头 → `FATAL … Content-Range` exit1）；JS 统一工具 `Number(r.count || 0)` 会当 0 继续（legacy JS `Number(undefined)=NaN` 反而 abort）。Rust 更安全（fail-closed），但与 JS 可观察行为分歧且无 committed 测试（仅 exp-window N2 有测试）。建议补测试/文档化。
- **N4（case-sync CRUD 非 CLI 写路径 committed 测试盲区）**：交付测试覆盖了 CLI 用到的 select/insert(case_events)/upsert(case_ticks)/update(无 returning)/HEAD；`ProdCaseCollectionRepo::insert` 对象+returning+single、`update` returning、`delete`、对象 upsert、集合/标签 CRUD 服务路径仅由我的临时 Rust probe 验证（1 passed，已删）。建议补 committed 覆盖（或由 W4 接线切片锁定）。
- **N5（btc create 输出/极端类型边角，轻）**：JS `ExperimentFactory` 成功时打印 5 行工厂日志、校验失败打印 `❌ 创建实验失败: …`；Rust 仅打印 `❌ 保存实验失败: …`（stderr）与 CLI `NEW_EXP_ID`/FATAL（核心失败语义与吞错行为一致，probe 证实）。另 `Experiment::from_js` 把 truthy 非字符串 `blockchain` 经 `js_to_string` 存成字符串，JS 原样存该值（配置契约恒为字符串，极端输入差异）。建议按需对齐文档/输出。
- **N6（N8 修复的统一 RJ_ROOT 语义，轻）**：`ProdStore::from_env` 现对所有工具优先 `RJ_ROOT/config/.env`；JS 仅 exp-cleanup*/tmp-mm-set-window 读 RJ_ROOT，clone/strategy/case-sync/btc 走 `./config/.env` 或 `__dirname`。常规部署 RJ_ROOT=仓库根时等价；若 RJ_ROOT 指向别处且 cwd 有另一份 .env，Rust 与部分 JS 脚本取源不同。spec §9A 已写明统一路径，建议补一句「所有工具统一」。
- **N7（btc/clone 等 env 校验更严，已披露）**：Rust 只接受 service key，仅 anon/缺 env 在任何 HTTP 前 fail-loud（错误文案如「SUPABASE_URL 未设置（进程环境与 config/.env 均缺失）」/「SUPABASE_SERVICE_KEY 未设置」）；JS dbManager 回落 anon 或文案「SUPABASE_URL 环境变量未设置」。安全改进，行为分歧已由只读 QA 与 §9A 留档。
- **N8（测试计数声称与实际不一致，记录级）**：交付 §9A 称「106 test binaries，899 passed」；本机独立运行得「105 binaries + 3 doc-test harness，907 passed / 0 failed / 0 ignored」。关键二进制数一致；无失败/忽略。建议台账以实际命令输出重录（并确认是否某分支测试文件/口径差异）。
- **N9（元数据滞后，已披露）**：fixture-index/ledger tools specSha 仍锁 v6 `6e7931f6…`；当前 spec sha（含 §9/§9A）`ababc2cd…`，未重录；无 tools 测试强校验 specSha。README M3 行/待办仍标注写库切片「待独立 QA」；本 QA 后建议按合并/Gate 3 流程一并更新。`divergence.json` 的 N1 项亦待补。
- **N10（N10/N11 残留，已披露）**：scan-copy 仍 72s（JS 30s `Promise.race`）；既有只读 `PgFilter::In` 不去重；仅新 case 网关去重。非本切片回归。

## 8. 诚实核对与范围声明

- **已接真实 PostgREST（读+写）**：`clone-experiment`、`exp-cleanup`、`exp-cleanup-{list,archive,delete,readback}`、`strategy deploy|derive-pack|migrate-debounce`、`case-sync`、`backtest-token-case create --commit` —— 源码入口 + 探针证实；`--dry` 零写、commit 只写声明行/更新。
- **GMGN 外部 HTTP 仍 Unavailable**：`gmgn_client.rs`/`gmgn_token_forensics.rs`/`gmgn_wallet_profiles.rs` 两工具二进制仍构造 `UnavailableGmgnTransport` —— 属实。
- **cheat / buy-point Jev 入口 exit 3**：`cheat_regression.rs` / `buy_point.rs` 守卫未改（本切片未触碰）—— 属实（只读 QA 已 probe）。
- **真实 182 冒烟未跑**：全程零真实外网/DB/真实 key；所有验证为 loopback fake + 单测；`.single()` Accept object 未在真实 182 PostgREST 实测 —— 属实，不声称真实 PostgREST 兼容性已由 182 实测。
- **specSha 未重录**：已核对 `fixture-index.json`/`ledger.json` 仍 v6 `6e7931f6…`，当前 spec `ababc2cd…`；无 tools 测试假通过/假失败 —— 属实。
- **W4 web 未切共享 `case_collection`**：`richer-web/src/w4/` 无 `richer_analysis` 引用（仍自有 `w4/service.rs`/`w4/sync.rs` port）—— 属实。
- **exp-cleanup 顺序 vs JS 并发已登记**：**不属实**（见 §7-N1）；代码本身已登记于 spec 风险描述但 divergence.json 未登记。
- **btc save 吞错为 JS parity**：JS `ExperimentFactory.save()` catch 后 `createFromConfig` 继续返回；Rust 同（probe 500 → stderr `❌ 保存实验失败`、stdout `NEW_EXP_ID`、exit0）—— 属实。
- **禁用/破坏性安全**：未执行任何真实删除；所有 DELETE 仅发生在 loopback fake 内存态；dry-run/refusal 路径零 DELETE/POST/PATCH 经 committed 测试 + 独立 probe 双重断言 —— 属实。
- **Gate 3**：**未完成、未宣称完成**；本报告仅对「M3 写库/剩余工具真实 PostgREST 传输切片」给出范围限定 PASS。

## 9. 范围限定结论

**PASS（范围限定）**：在隔离快照 `bd3c852eb` 上，M3 写库/剩余工具真实 PostgREST 传输切片（`clone-experiment`、`exp-cleanup` + legacy 四步、`strategy` deploy/derive-pack/migrate-debounce、`case-sync`、`backtest-token-case create --commit`；共享 service-key safe-curl 传输 + JS-faithful wire helpers；N1–N11 处置）满足交付目标：

- 生产接线完整、未接工具诚实 fail-loud、`--dry` 零写、commit 仅执行声明写入/删除且破坏性工具守卫完整；
- JS 读取/写入语义与 postgrest-js v2.93.3 wire 核心一致（对象/数组 body、`columns=`、`on_conflict`、`Prefer`、Accept object、DELETE 无 body、CAS、校验时机、`save()` 吞错）；
- 独立自写 probe **759/759** + 临时 CRUD probe **1/1** + 全量 **907 passed / 0 failed / 0 ignored** + **0 warnings** + 静态纪律干净 + tamper **13/13** 被 committed 测试捕获 + 安全红线（service key/0600 curl/无泄漏/dry 零写）验证通过。

**不含**：真实 182 PostgREST 冒烟、GMGN 外部 HTTP、cheat/buy-point Jev 入口、W4 web 切共享 `case_collection`、specSha/fixtures 重录与 divergence 补登记；**不构成 Gate 3 完成或审批结论**。建议 Gate 3 前处理 §7 中 N1（补 DIV 登记）、N2/N3（文档+测试）、N4（CRUD committed 测试）、N8/N9（计数与 specSha 重录）及 README M3 状态更新。
