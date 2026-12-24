# QA 独立验证报告：M3-T9 `case_collection` 共享核心 + `richer-cli case-sync`

- 验收人：rm-qa（独立验证）
- 日期：2026-12-25
- 验收对象：main commit `7d91508d0`（实现 commit `bef0f9180`，合并 commit `0eeb609dd`）
- 规格：`docs/rust-migration/specs/tools/analysis-tools.md`（sha256 `06b61de8c47028dcc3dc047ae058ce694859e77a09a868fdb2008acaa1f44ea5`）
- 隔离快照：`git archive 7d91508d0 | tar -x -C /private/tmp/qa-m3-t9`。编译/测试/探针全部在快照与 `/private/tmp/qa-m3-t9-target`、`/private/tmp/qa-m3-t9-check-target`、`/private/tmp/qa-m3-t9-probe` 完成（`CARGO_TARGET_DIR=/private/tmp/qa-m3-t9-target CARGO_BUILD_JOBS=2`）。只读复制了 main 的未跟踪文件 `config/strategy-packs/trading-standard-v1.json`（`tools_cli7` 需要）；`node_modules` 软链 `/private/tmp/qa-w5-deps/node_modules` 用完已删。未改 main 代码/fixtures/spec，未连真实 DB/网络，未 commit/push。
- 环境：rustc 1.100.1 / cargo 1.100.1；Node v23.4.0。
- 注：验证期间 main HEAD 前进至 `36c35f7ba`（W8 merge + W7 QA doc）；`git diff 7d91508d0..HEAD` 对 T9 相关路径零变更（`case_collection`/`case_sync`/`analysis-tools.md`/`divergence.json`/tools fixtures/recorders/`richer-analysis`/`richer-cli`）。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| Core/service 语义（事件步/ticks/双水位/护栏/租约/串行链/list/syncStatus/CRUD/tags/derived） | PASS | 自建 41-op JS↔Rust 独立差分（results+final state 规范 JSON 全等）；6 项独立语义探针；W4 150-case parity 回归全过；JS 基线单测 `test/_test_case_collections_service.cjs` 39/0 |
| B11 quirk 默认复刻 | PASS | 事件步普通 insert 崩溃窗口重复行（重复计入 `event_count`；水位推进后重跑不新增）；`syncStatus` 10050 成员静默截断；`list()` 10050 fail-loud 与截断对账 fail-loud；租约让位/成员缺失静默 OK；`_syncToken` 不 sweep、`syncStatus` 首次 sweep 语义 |
| CLI `case-sync` 契约 | PASS | 18-case JS oracle fixture 逐字对拍（stdout/stderr/exit/state）；16 个自建案例独立 JS oracle 逐字节+state 全等；参数边界/未知参数/汇总/失败清单/部分异常；生产占位 fail-closed（非阻塞注记见 §4） |
| Fixtures / recorder / index | PASS | 18 cases unique/无宿主路径/无 divergence 字段；specSha 与 sourceSha 全一致；11 个 tools recorder `--check` 全 rc=0；master `--check` rc=0；index 18 files / 495 ops / 495 expectIds / 92 cases（含 T9 18）逐项 sha/bytes 校验通过 |
| 回归/构建 | PASS | `cargo test -p richer-analysis -p richer-cli --offline` exit 0：48 测试二进制 + 2 doctests = 50 结果块，319 passed / 0 failed / 0 ignored；T9 定向 11+2+4 全过；`RUSTFLAGS="-D warnings" cargo check --all-targets` 0 warning；W4 parity 57 pure + 93 service = 150 全过 |
| 静态纪律 | PASS | 生产新增无 `unwrap()`/`expect(`/`panic!`/`unsafe`/DB/网络/宿主路径/系统时钟（core 全程注入 `Clock`；`SystemClock` 仅 CLI 生产入口）；无 Cargo 依赖变更；无 CLI→web 依赖，无环 |
| **总体** | **PASS** | 无阻断项；非阻塞项与剩余缺口见 §4 |

## 1. 独立验证（自写探针/差分，非复用研发单测结论）

### 1.1 Service 级 41-op JS↔Rust 差分

- 探针文件（均在快照/探针目录，未写入 main）：
  - `/private/tmp/qa-m3-t9-probe/build_service_spec.cjs`、`service_spec.json`、`service_oracle.cjs`、`run_service_oracle.cjs`、`svc_js_results.json`、`svc_js_canon.json`
  - `/private/tmp/qa-m3-t9/rust/crates/richer-analysis/tests/qa_m3_t9_service_diff.rs`（快照内 QA 测试）
- 方法：在 PostgREST-like sandbox 下运行真实 JS `src/web/services/CaseCollectionService.js`（固定时钟 `2026-01-01T00:00:00.000Z`、max-rows=1000），与 Rust `CaseCollectionService` + `FakeCaseRepo` 跑同一组 41 个操作；对全部结果与最终 8 张表状态做规范 JSON（key 排序、去 undefined、数字同 Jackson/JS 序列化）逐字节比较。
- 覆盖操作：`list`、`syncStatus`、`getDetail`、`listTags`、`getCollectionTags`、`addToken`（含大写填充地址归一、note/tags trim+去重、最早 `token_create` 选取、409 重复但标签已落、400 无 token_create、500 platform 异常、400 地址/控制字符标签）、`updateTokenNote`（成功/404）、`addTokenTag`/`removeTokenTag`（成功/404/idempotent）、`findTokensByTag`（有归属/孤儿标签 `collections: []`）、`syncToken`（事件 3 类+ticks 多批+增量双水位）、`removeToken`（规模与级联）、`update`/`create`/`remove` 集合、最终 `list`。
- 结果：41 个操作结果 + 最终状态全部一致。重点核对：
  - `addToken` 选最早 `block_time`（`sourceEventId=7` 而非 9）、`token_meta` 四键原样；
  - 增量同步：已有 `event_watermark_id=3`/`tick_watermark_id=45`/既有 `case_ticks` 行 → 只补事件 id 4/6 与 tick id 50，`tick_count=2`/`event_count=2`/水位 50/5；
  - B11：新集合 `event_watermark_id=0` 但 `case_events` 已有 `source_event_id=5` → 普通 insert 重新插入 5 → `event_count=3`；水位推进到 11 后重跑零新增；
  - 409 重复添加时 `dupTag` 标签先落库（先标签后代币）；`removeToken` 返回 `ticks=3,events=3`；
  - 删除集合规模 `c2: tokens=2,ticks=2,events=1`、空集合 `c3: 0/0/0`。
- 同一探针内独立断言查询形状：ticks 单 token 单值 `eq(platform)`（无 `In(platform)`）+ `gt(id)` + `order id asc` + `limit 500` + 无 count；`case_ticks` upsert `on_conflict=collection_id,tx_hash,log_index` + `ignoreDuplicates=true`；事件查询 `count_exact` + 无 `order` + `limit 1000` + 三种 kind 的 `In`；`case_events` 只出现 plain `Insert`（无 Upsert）；sweep 更新恰一次；syncStatus 查询 `order added_at asc` + `limit 10000`。
- 说明：sandbox 不解析 jsonb 路径过滤，故 `listDerivedExperiments` 从该差分中剔除，改由独立语义探针（§1.3）与 W4 fixture（`w4-svc-derived-ok/error`）覆盖；Rust `FakeCaseRepo` 的路径解析正确。

### 1.2 CLI 级 16-case JS↔Rust 差分

- 探针文件：
  - `/private/tmp/qa-m3-t9-probe/build_cli_cases.cjs`、`cli_cases.json`、`run_cli_oracle.cjs`、`cli_js_expected.json`
  - `/private/tmp/qa-m3-t9/rust/crates/richer-cli/tests/qa_m3_t9_cli_diff.rs`（快照内 QA 测试）
- 方法：自建 16 个未收录于交付 fixture 的场景，用真实 `scripts/sync-case-collection.cjs` + sandbox 记录 stdout/stderr/exit/最终状态，再与 `run_with_env` + `FakeCaseRepo` 对比。全部 16 例 stdout/stderr 逐字节一致、exit code 一致、最终状态规范 JSON 一致。
- 自建案例与覆盖点：
  1. `--collection --foo`（flag 值以 `--` 开头）→ 用法 stderr exit 1；
  2. `--list` 排序/零成员/未知 state 计入 pending/字符串型计数（`"10"`）与 tickTotal 汇总；
  3. 无 `--token` 的目标查询报错被吞 → 输出「无待同步成员（全部 synced）。」exit 0；
  4. `--token` 查询报错被吞 → 「成员不存在: addr」exit 1；
  5. 多票：`syncing` 行不在 pending/failed 目标内（帧头 2 票），一票 ticks 失败 `FAILED:` + 一票成功；随后 `syncStatus` sweep 把旧 `syncing` 置 failed，汇总 `synced=1 failed=2`，退出码 2；
  6. 事件行 1001 → `事件行 1001 超上限 1000（数据形状异常，宁拒不漏）`，failed，exit 2；
  7. 成员查询序列 `[ok, error, ok]` → 同步中静默 OK（汇总仍 pending=1）；
  8. 显式 `--token` 大写、已 synced 行增量同步（`ticks=2 events=2（本次复制 1）`）；
  9. `--list` 与 `--collection` 并存时 `--list` 优先；
  10. 同步完成后 `syncStatus` 异常 → 保留部分 stdout，stderr「同步失败: 读取同步状态失败: status-boom」，exit 1，成员已 synced；
  11. 未知参数 + `--token` 在 `--collection` 之前解析；
  12. 租约 599999ms → 让位 warn（四舍五入 `租约 600s`），打印 OK，随后 sweep 置 failed，exit 0；
  13. 租约恰好 600000ms → 接管并同步成功（无 warn）；
  14. `--token` 大写缺失地址 → 消息输出小写归一地址 exit 1；
  15. 10050 成员 `--list` → `同步失败: 集合成员行数 10050 超拉取上限 10000（数据形状异常，fail-loud）` exit 1；
  16. 10050 成员集合用 `--token` 同步单个 pending 成员（排在第 10041 位，落在前 10000 之外）→ 同步成功，`syncStatus` 静默截断为 10000 行 → 汇总 `total=10000 synced=10000 failed=0 pending=0`，exit 0（锁定截断语义）。

### 1.3 独立语义探针（6 tests）

文件：`/private/tmp/qa-m3-t9/rust/crates/richer-analysis/tests/qa_m3_t9_semantics.rs`（快照内），6/6 通过：

1. `qa_div_tag_tie_order_utf16_vs_js`：同计数标签平手。JS `listTags` 输出 `a:2,b:2,Z:2,B:1`，Rust 输出 `Z:2,a:2,b:2,B:1`；JS `getCollectionTags` 输出 `a:2,Z:2,b:1,B:1`，Rust 输出 `Z:2,a:2,B:1,b:1`。精确对应已登记 `DIV-M3-CASE-001`（确定性 UTF-16 码元序），无其他排序差异。
2. `qa_event_step_mismatch_limit_error_and_watermark`：rows 2 / count 3 → `事件步对账失配（无序页 2 ≠ count 3）`；count null + 1 行 → `... ≠ count null`；两者均不写 `case_events`、置 failed + sync_error；count 1001 → 超上限且先于任何 insert；count null + 0 行 → 通过并合法 synced；`case_events` insert 失败保留水位 0，重试后行序 `10,3,8` 原样、水位取 max=10、event_count=3；plain Insert、非 Upsert；事件查询字段/过滤/limit/count 形状。
3. `qa_ticks_guardrail_200k_and_resume_and_query_shape`：400 页 × 500 行 → 恰 200000 抛护栏文案，置 failed，水位保留 500，400 次 tick 查询 + 400 次 upsert；清除注入后从水位 500 续传（`gt(id,500)`），补 501..503 → synced、水位 503、tick_count=3；upsert `onConflict`/`ignoreDuplicates`/数组体断言；查询含 `eq(platform)` 无 `In(platform)`、`order id asc`、`limit 500`。
4. `qa_error_slice_lease_sweep_timing_syncstatus_unknown_and_derived`：600 个 CJK 错误 → 返回完整 message，落库 `sync_error` 为 500 个 UTF-16 码元；租约未来时间/null 起始接管、599999 让位、600000 接管；`_syncToken` 期间 sweep 更新数=0，随后 `syncStatus` 首扫把旧 syncing 置 failed + `web-server 重启中断（可重试）`，二次调用不重扫；成员缺失 `_syncToken` 仅 1 次 single select 静默 Ok；`syncStatus` 未知 state `weird:1` 键值累加、大写入队→小写键 running=true、limit 10000/order added_at asc；`list()` 取回 1 行 < count 5598 → 500 截断对账文案；`listDerivedExperiments` 路径过滤、列 `experiment_name`、order desc、limit 200 与排序结果。
5. `qa_chain_serial_dedupe_failure_and_list_keyset_1200`：FIFO 执行顺序（缺失 A9 → A1 先命中注入 ticks 错误 → A2/A3 正常），同 token 重复入队 `queued=false`，失败 warn 文案且链继续；`list()` 1200 成员跨 max-rows=1000 翻两页（第二页 `gt(id, id-01000)`），聚合 `tokenCount=1200/synced=1100/pending=100/tickTotal=2400/eventTotal=1200`。
6. `qa_tag_batch_50_and_collection_tags`：51 个成员地址按 50+1 批 `.in` 查询；`getCollectionTags` 计数与 `tokenTags` 51 键；`findTokensByTag` 成员归属 50+1 批、集合名回填、无重复。

### 1.4 JS 基线单测

- `node test/_test_case_collections_service.cjs` → `Case 集合服务单测：39 通过，0 失败`（A–J，含 J7 翻页期间成员被删 fail-loud 事故反证）。

### 1.5 生产占位二进制探针

- `richer-cli case-sync --list` → exit 1，stdout 空，stderr `同步失败: 读取集合列表失败: case_collection: 真实 DB 网关未接线（需宿主注入 CaseCollectionRepo）`。
- `richer-cli case-sync` → exit 1，stderr 用法（保留 JS 脚本名）。
- `richer-cli case-sync --collection foo` / 大写 UUID → exit 1，stderr `集合不存在: ...（--list 查看全部）`（collection 解析沿用 JS 吞查询错误语义；见 §4 非阻塞 1）。
- `richer-cli --help` 列出 `case-sync`。任何命令路径均无 exit 0 / 伪造成功（fail-closed）。

## 2. Fixtures / recorder / index 核对

- `rust/fixtures/analysis/tools/case_collection_sync_cli.json`：
  - 结构：`schemaVersion/fixtureId/generatedBy/baselineCommit/spec/specSha256/nodeVersion/clock/encoding/sandbox/sourceSha256/cases`；18 cases，id 唯一；exit 分布 13 个 0 / 4 个 1 / 1 个 2；17 例含最终 state（`cs_list_keyset_1200` 为 `captureState:false`）。
  - 无宿主绝对路径（`/Users/`、`/private/`、`/home/`、`/tmp/`、盘符均无）；无 `divergence`/`DIV-` 字段。
  - `specSha256` = 当前 spec sha `06b61de8...`；`sourceSha256` 两项（`scripts/sync-case-collection.cjs` `6924d35c...`、`CaseCollectionService.js` `214f1269...`）均与仓库文件一致。
  - 字节数 392647、sha256 `21e81ba5...` 与 index 一致。
- 11 个 tools recorder `--check` 全 rc=0：
  - `record-m3-tools-case-sync-fixtures.cjs`（18 cases 字节一致）
  - `record-m3-tools-fixtures.cjs`（`6 op fixtures + 6 CLI cases + index 字节一致（495 ops / 495 expectIds / 18 files）`）
  - `record-m3-tools-cli-fixtures.cjs`（golden_dog_cli 6 cases 字节一致）
  - `m3-tools-{batch2,btc,exp-cleanup,noconv,pp,roster,strategy-cli,strategy}-fixtures.cjs` 全部 rc=0。
- `index.json` 独立重算：18 files（磁盘 18 个 json 一一对应）；`totalOps=495`、`totalExpectIds=495`、`totalCases=92`、`totalFixtureFiles=18`；92 cases = 既有 74（6+6+10+33+4+15）+ T9 新增 18；逐 fixture 校验 sha256/bytes/opCount/caseIds 全部一致；18 个 fixture 的 `specSha256` 全部等于当前 spec sha。
- 命名小项：spec §6.1 fixture 表 id 写 `tools.case_collection_sync`，实际 fixtureId/index id 为 `tools.case_collection_sync_cli`（文件 `case_collection_sync_cli.json`）；另 spec §2.9 交付注仍写 DIV「待 Lead 登记，未写 divergence.json」，而 `7d91508d0` 已在 `divergence.json` 登记 accepted-lead。均为文档同步小项（非阻塞）。

## 3. 回归、构建与静态纪律

- 完整回归：`cargo test --manifest-path rust/Cargo.toml -p richer-analysis -p richer-cli --offline` → exit 0；48 个测试二进制 + 2 个 doctests = 50 个 `test result` 块，**319 passed / 0 failed / 0 ignored**（log：`/private/tmp/qa-m3-t9-test.log`）。
- T9 定向：
  - `case_collection_units`：11/11 passed；
  - `case_collection_w4_parity`：2/2 passed（独立核对 fixture：57 pure + 93 service = 150 cases，与规格/交付注一致）；
  - `tools_cli13_case_sync`：4/4 passed（含 18-case JS oracle 对拍、参数边界、Unavailable、列表 >10000、目标后 syncStatus 异常部分输出）。
- 独立 QA 探针：`qa_m3_t9_service_diff` 1/1（41 ops）；`qa_m3_t9_cli_diff` 1/1（16 cases）；`qa_m3_t9_semantics` 6/6。全部在快照内，未进 main。
- 编译告警：`RUSTFLAGS="-D warnings" CARGO_TARGET_DIR=/private/tmp/qa-m3-t9-check-target CARGO_BUILD_JOBS=2 cargo check --manifest-path rust/Cargo.toml -p richer-analysis -p richer-cli --all-targets --offline` → exit 0、0 warning（log：`/private/tmp/qa-m3-t9-check.log`；在加入 QA 快照探针文件之前运行，锁的是交付源码）。
- 静态纪律：
  - `bef0f9180` 改动 33 文件，无 Cargo.toml/Cargo.lock 变更（无新依赖）；
  - 生产源码 `richer-analysis/src/case_collection/{mod,repo,service,fake}.rs` + `richer-cli/src/case_sync.rs`：无 `unwrap()`/`expect(`/`panic!`/`todo!`/`unimplemented!`/`unreachable!`/`unsafe`/`dbg!`（仅 `unwrap_or*`）；无 DB/HTTP/URL/宿主路径；`SystemTime` 零出现；`SystemClock` 仅 CLI 生产入口 `run_cli_subcommand`，core 全部经注入 `Clock`；日志经 `CaseCollectionLogger` 注入；
  - 无 CLI→web 反向依赖：`richer-analysis` normal 依赖仅 `richer-core` + `richer-strategy`（+ serde/indexmap），`richer-cli` 不依赖 `richer-web`；`richer-web` 已依赖 `richer-analysis` 但未调用 `case_collection`。
- main 工作树：仅新增本报告文件；快照内新增的 QA 探针文件（`qa_m3_t9_service_diff.rs`、`qa_m3_t9_semantics.rs`、`qa_m3_t9_cli_diff.rs`）与 `/private/tmp/qa-m3-t9-probe/` 均未进 main。

## 4. 结论、非阻塞项与剩余缺口

### 4.1 结论

**T9 PASS（无阻断项）。** 共享核心语义、B11 quirk 默认复刻、CLI 输出/退出码、fixtures/recorder/index、回归与静态纪律均通过独立验证；唯一登记的行为差异 `DIV-M3-CASE-001`（标签并列 `localeCompare` → 确定性 UTF-16 码元序）已由 `divergence.json` 登记并在独立探针中精确确认。

### 4.2 非阻塞项（建议留档/后续处理）

1. **生产占位 `--collection` 路径文案**：`UnavailableCaseCollectionRepo` 在 `--list` 路径给出明确网关未接线错误，但在 collection 解析路径因 `resolve_collection_ref` 遵循 JS 基线吞查询错误语义（`maybeSingle` 只取 data），输出 `集合不存在: <ref>（--list 查看全部）`。退出码恒 1、不会伪造成功（fail-closed），与 JS 在 DB 故障时的行为一致；若要求该路径也明示网关未接线，需在保持 JS 对拍与占位诊断之间权衡。
2. **文档同步小项**：spec §2.9 仍写 `DIV-M3-CASE-001`「待 Lead 登记，未写 `divergence.json`」，实际 `7d91508d0` 已登记；§7 清单未列该条；§6.1 fixture 表 id `tools.case_collection_sync` 与实际 `case_collection_sync_cli` 命名不一致。
3. **UTF-16 切片理论边界**：`js_slice_utf16` 用 `from_utf16_lossy`；当错误消息/标签预览在 500/20 码元边界恰切断代理对（如 19 个 ASCII + emoji）时，JS `slice` 返回孤立高代理，Rust 返回 U+FFFD。仅影响此类病态文案，未在 spec/fixtures 覆盖；如要求逐码元 UTF-16 等价可登记并处理。
4. **状态元数据**：`richer-cli/src/lib.rs` 的 `status.migrationStage` 仍为 `M2-batch2`（既有跨批残留，非 T9 引入）。

### 4.3 剩余缺口 / 范围说明

- **真实 PostgREST 传输未接线**：生产二进制按本批约定注入 `UnavailableCaseCollectionRepo`（fail-closed）；实现 `CaseCollectionRepo` 的真实 PostgREST / `richer-supabase` 传输（含 service key、分页 max-rows、url 编码与错误映射）属后续批次；当前由 `FakeCaseRepo` 与 JS oracle 锁定查询契约与语义。相关表 DDL 已在仓库。
- **W4 web 共享受托范围**：`richer-web/src/w4/{service,sync}.rs` 目前仍是 W4 自有实现，尚未切到 `richer-analysis::case_collection`。本批通过 W4 的 150 个 JS oracle cases 对共享核心做跨实现回归（57 pure + 93 service 全过），并保持无环（`richer-analysis` 不依赖 `richer-web`，`richer-cli` 不依赖 `richer-web`，`richer-web` 已依赖 `richer-analysis`）；后续将 W4 FakeDb/Web 适配为 `CaseCollectionRepo` 即可收口 Web 共享核心。

### 4.4 主要证据路径

- 快照与构建：`/private/tmp/qa-m3-t9`、`/private/tmp/qa-m3-t9-target`、`/private/tmp/qa-m3-t9-check-target`
- 全量测试/检查日志：`/private/tmp/qa-m3-t9-test.log`、`/private/tmp/qa-m3-t9-check.log`
- 独立差分探针与输出：`/private/tmp/qa-m3-t9-probe/`（`service_spec.json`、`svc_js_canon.json`、`svc_rust_summary.txt`、`cli_cases.json`、`cli_js_expected.json`、`tie_js.json`、`qa_tie_order.txt`）
- 快照内 QA 探针源码：`/private/tmp/qa-m3-t9/rust/crates/richer-analysis/tests/qa_m3_t9_{service_diff,semantics}.rs`、`/private/tmp/qa-m3-t9/rust/crates/richer-cli/tests/qa_m3_t9_cli_diff.rs`
- 交付源码与夹具：`/private/tmp/qa-m3-t9/rust/crates/richer-analysis/src/case_collection/`、`/private/tmp/qa-m3-t9/rust/crates/richer-cli/src/case_sync.rs`、`/private/tmp/qa-m3-t9/rust/fixtures/analysis/tools/case_collection_sync_cli.json`
