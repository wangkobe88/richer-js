# QA 独立验证报告：M6 W4 共享 `case_collection` 核心切换 + W8/W6/W7 残余修复（`eab098c04`）

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：main `eab098c04d535d8f1e22b69520ad3e93b42e97b9`（merge：`46950368b` + `03f55ebc2`，`feat/m6-w4-shared-case-collection`；merge 无冲突改写：`git diff 03f55ebc2 eab098c04 -- rust/crates` 为空）
- 隔离快照：`/private/tmp/qa-m6-w4-shared`（`git worktree add --detach /private/tmp/qa-m6-w4-shared eab098c04`；`HEAD` 恒定 `eab098c04`）
- 测试环境：macOS Darwin arm64；`rustc 1.100.1` / `cargo 1.100.1`；`CARGO_TARGET_DIR=/private/tmp/qa-m6-w4-target`（external，用后已清理 2.9G）；全程 `--offline`；零真实外网/DB/真实 key。
- 前置说明：QA 期间 main 被其它会话推进到 `648e7c56b`（docs/QA 提交，与本验证无关）；本验证始终固定在隔离快照 `eab098c04`，未改 main。快照缺 untracked `config/strategy-packs/`（CLI `tools_cli7` 依赖），已从 main 仓库临时复制 `trading-standard-v1.json` 跑完后清理；未改任何 tracked 文件（除 tamper 临时改后 `git checkout` 还原）。
- 独立探针（自写，临时文件已从 worktree 移除并留档 `/private/tmp/qa-m6-w4-probes/`）：
  - `qa_probe_core.rs`（richer-analysis，6 tests）：list 第二页 order-before-filters、findTokensByTag `.in` 插入序、checked ToString 与调用序、enqueue 去重/键归一/UTF-16 snapshot、owned 服务并发 dequeue/snapshot/complete、核心 sync 租约/双水位/状态机。
  - `qa_probe_web_w4.rs`（richer-web，5 tests）：web 同步水位/租约/失败 500 UTF-16/日志、list 第二页 order-before-filters 实际 DbCall 顺序、findTokensByTag `.in` 顺序、checked ToString（含 add_token）、worker 阻塞期间 sync_status/list 可读 + 单线程 single-flight + 服务操作串行无死锁。
  - `qa_probe_residuals.rs`（richer-web，6 tests）：W8-R1 25 条独立向量对 Node axios 语义 oracle、W8-N6 原始类型/省略/过滤、W6-N4/parseInt、W6-N8 文案、W7-N3 locale（15 个数值含 f64::MAX）+ apidance 端到端。

## 结论

**PASS（范围限定：W4 web 切共享 `richer-analysis::case_collection` 核心 + W8/W6/W7 残余修复）。**

- 无阻断项（B=0）；非阻断发现见 §6。
- 未发现第二套 CRUD/sync/水位/租约/幂等/护栏实现；无锁重入/持锁回调/worker 持锁/`running_snapshot` 死锁/`dequeue→complete` 竞态。
- W4 服务层 DB 调用由单 mutex 串行（旧实现无锁并发）为已文档化的内部并发差异，独立探针确认：worker 执行任务不持锁（可与服务读操作并发 DB）、服务操作间串行且释放后无死锁；无契约/响应语义暴露，记录为可接受残余风险（N1）。
- 测试：`richer-web` 187 passed + `richer-analysis` 196 passed + `richer-cli` 259 passed = **642 passed / 0 failed / 0 ignored**（89 个结果行，含 3 个 0-test doc-tests）；`RUSTFLAGS="-D warnings" cargo check --tests` 0 warning。
- **本报告不构成 Gate 6 通过，也未宣称 Gate 6 完成。** 未连真实 Supabase/外网、未做真实浏览器 smoke；`1e400`、`/api/wallet/query` 串行、`__proto__` 等已留档项未修（如实，无假修）；W7-N1/N2 等其余 N 项保持原留档。

| 验证项 | 结果 | 摘要 |
|---|---|---|
| W4 薄适配层 / 依赖图 | **PASS** | `w4/service.rs` 1492→435 行、`w4/sync.rs` 726→574 行，仅适配/worker；共享核心扩展均为向后兼容增量；`richer-analysis` 仅依赖 core/strategy，无循环、无新 crate、Cargo 无改动 |
| W4 语义对照（JS + fixtures） | **PASS** | 264 fixtures（HTTP 114 + service 144 + sync 6）全绿；`case_collection_w4_parity` 150、`case_collection_units` 14 全绿；独立 probe 6/6 + 5/5 |
| 并发/死锁审查 | **PASS（含已文档化 N1）** | 无死锁/重入；worker 单线程且任务执行不持锁；服务 API 间 DB 调用串行（旧实现并发） |
| W8-R1 嵌套参数父键 trim | **PASS** | 25 条独立向量与 Node axios 语义 oracle 全等（含 QA 报告 2 例）；官方单测通过 |
| W8-N6 experiment id 原始类型 | **PASS** | 数字/字符串保持、缺失省略（custom DB）/过滤 null、单票分支省略 experimentId；probe 通过 |
| W6-N4 `0o` Number / parseInt | **PASS** | `Number("0o17")=15`、`0O10=8`、`0o8/0o`=NaN、parseInt 无 radix/radix10 不识别 `0o`；校验 overflow 边缘见 N2 |
| W6-N8 buy-point-set 文案 | **PASS** | 非数组 truthy 值统一 `(doc.points || []).filter is not a function`；falsy→[]；null 元素错误一致 |
| W7-N3 apidance parseInt/分组 | **PASS** | `"0x10"`→0；14 个大数 locale 输出与 Node `toLocaleString('en-US')` 全等（含 `1e30`、f64::MAX、负数）；端到端 4 例通过 |
| 残余留档诚实性 / spec / 文档 | **PASS（含 N5/N6）** | 1e400 / serial / proto 等未假修；README 附录 + 2 spec 更新；明确不构成 Gate 6 |
| 回归 / `-D warnings` / 静态纪律 | **PASS** | 642/0/0；0 warning；生产改动无 unwrap/expect/panic/unsafe/SystemTime/.round()/Date::now/dbg! |
| tamper 反证（9 项） | **PASS** | 9/9 被官方测试与/或独立 probe 捕获，还原后全绿 |

---

## 1. W4 薄适配层与共享核心结构

### 1.1 文件/依赖核对

- `rust/crates/richer-web/src/w4/service.rs` 435 行（原 1492 行）：只做 `Value`/`JsVal` ↔ 共享 `JsVal` 映射、`ServiceError` alias 共享 `CaseCollectionError`、纯校验器转调 `core::*`、CRUD/标签/列表/聚合/syncStatus/派生实验全部 `with_service(|svc, repo, logger| svc.*(repo,...))`；`CaseSyncRunner` 委托 `CaseCollectionService::sync_token`。无第二套查询/水位/租约/幂等/护栏逻辑。
- `rust/crates/richer-web/src/w4/sync.rs` 574 行（原 726 行）：仅 `WebDbRepo`（`WebDb` → `CaseCollectionRepo`，`repo::exec` 调用序）、`WebLogger`/`CoreClock`、`CaseCollectionRuntime`（单后台 worker、`_running` snapshot、inline fallback、`wait_idle`）、`last` worker 驱动 `dequeue_job`/`complete_job`。
- `rust/crates/richer-web/Cargo.toml`：`richer-analysis = { path = "../richer-analysis" }` 为既有依赖；`git diff 46950368b eab098c04 -- Cargo.toml/Cargo.lock/crates/*/Cargo.toml` 空（无新增 crate/依赖）。
- `rust/crates/richer-analysis/Cargo.toml`：仅 `richer-core`、`richer-strategy`、serde/serde_json/indexmap；无 web/engine 反向依赖（无循环）。
- 共享核心扩展（`richer-analysis/src/case_collection/{mod,repo,service}.rs`）：
  - `repo.rs:114,154` `SelectSpec.order_before_filters`（默认 false；仅共享 `list()` 第二页设 true，见 `service.rs:208`）。
  - `service.rs:900,919,932,961` `find_tokens_by_tag` 固定 `membership_order` 插入序构造 colIds / 回填 collectionName（修 HashMap 迭代随机序，对齐 JS Map/Set 序与既有 W4）。
  - `service.rs:359,423,431,478` `update/get_detail/add_token` 的 `集合不存在: ${id}` 改 `js_to_string_checked`（ToPrimitive TypeError plain error）。
  - `service.rs:1108-1112` `running_snapshot` 按 UTF-16 码元序（`string_cmp_js`）。
  - `service.rs:1120-1139` `dequeue_job`/`complete_job`；`service.rs:142,1604-1678` `CaseCollectionCore<C>` + `CaseCollectionService<'c>`（借用 clock，CLI/单测 API 不变）+ `OwnedCaseCollectionService`（`Arc<dyn Clock + Send + Sync>`，Send+Sync 供 web 长生命周期）。
- M3 CLI 兼容：实跑 `richer-cli` 全套：`tools_cli13_case_sync` 4/4、`m3_prod_case_sync_e2e` 4/4、`m3_prod_gateways` 25/25、`tools_cli7` 2/2（复制 untracked config 后）等全绿；无回归。

### 1.2 语义对照（旧 W4/JS 逐项）

- 逐方法对照旧 `46950368b:w4/service.rs`、`w4/sync.rs` 与 JS `src/web/services/CaseCollectionService.js`：表/列/过滤/order/limit/count/single/maybeSingle/body 形状、事件/ticks 批、双水位回写、租约 10min（`leaseAge>=0 && <600000`，负值接管）、200k 护栏、count 对账失配、失败置 `failed` + 500 UTF-16 截断、checked ToPrimitive 次序、`syncStatus` 数字键/缺字段省略、`_ensureSweep` 调用点（8 处逐一核对一致）、日志组件/文案（`WebLogger` 剥 `[CaseCollectionService] ` 前缀，成功/租约/失败三条已 probe 核对）均一致。
- W4 fixtures：`case_routes_http.json` 114 + `case_service_fake_db.json` 144 + `case_sync_serial.json` 6 = 264；`case_collection_w4_parity.rs` 复用 150 service 用例跑共享核心；`case_collection_units` 14（含新增 checked ToString/order/insertion-order/owned dequeue-complete 3 条）全绿。

### 1.3 独立 probe（11 tests 全绿）

```
qa_probe_core (richer-analysis, 6 passed):
  probe_list_second_page_order_before_filters
  probe_find_tokens_by_tag_in_order
  probe_checked_tostring_and_order
  probe_enqueue_dedupe_keying_and_utf16_snapshot
  probe_owned_concurrent_dequeue_snapshot_and_reenqueue
  probe_core_sync_lease_watermark_and_guard
qa_probe_web_w4 (richer-web, 5 passed):
  probe_web_sync_watermark_lease_and_failure
  probe_web_list_order_and_find_tag_in_order
  probe_web_checked_tostring
  probe_web_worker_blocked_status_and_list_readable
  probe_web_service_serialization_no_deadlock
```

关键断言：
- 水位/状态机：初始 `tick_watermark_id=2`/`event_watermark_id=5`，ticks 1..4（含 platform=flap 的 id=99 应被过滤）、events 5..7 → 仅复制 tick 3,4 / event 6,7；最终 `synced`、`tick_watermark_id=4`、`event_watermark_id=7`、`tick_count=2`、`event_count=2`、`last_synced_at=NOW_ISO`；upsert `on_conflict="collection_id,tx_hash,log_index"`、`ignore_duplicates=true`；水位 update body/filters 精确；tick 查询 filters 序 = eq token_address → eq platform → gt id → order id asc，limit 500；event 查询 count exact + limit 1000 + in kind 三值。
- 租约：599999ms 陈旧 → 让位（状态不变、零 tick 查询、WARN `同步租约冲突让位（...，租约 600s）`）；恰好 600000ms 与未来时间（负 leaseAge）→ 接管；`sync_started_at=None/不可解析` 接管（official 覆盖）。
- 失败：ticks 查询错误 → `failed` + `sync_error` UTF-16 恰 500 单元 + tick 水位保持；worker 失败日志组件 `CaseCollectionService`、无 `[CaseCollectionService]` 前缀。
- list 第二页：真实 `WebDb` DbCall filters 序列 `[("order","id",asc)]` → 第二页 `[("order","id",asc), ("gt","id",1000)]`（order 在 gt 前，与 JS `.order('id').gt('id',cursor)` 一致）。
- tag `.in` 顺序：tag 行 A2→A1 ⇒ member `.in token_address` `[A2,A1]`、collection `.in id` `[c2,c1]`，响应 token 顺序 A2→A1。
- checked ToString：`get_detail_js`/`get_detail`/`get_detail_compat_js`/`add_token_js` 对 `{"toString":1}` 返回 `status=None`、`message="Cannot convert object to primitive value"`，且 `case_collections` select 先于报错发生、无 token insert/tag upsert。
- worker 阻塞：阻塞 A1 的 member single select 时，`sync_status` 3s 内返回且 A1/A2 `running=true`；`list` 可读且 `max_active>=2`（worker DB + 服务 DB 重叠 → 任务执行不持服务锁）；A2 在 A1 阻塞期间零 tick 查询（单 worker single-flight）；释放后两者均 synced。
- 服务串行化：A 长时间阻塞 `case_collections` select 时，B 的 `sync_status` 150ms 内未返回（持服务锁跨 DB 串行）；释放后 A/B 均完成，`max_active==1`（无死锁）。
- dequeue/complete 并发/重复：`dequeue_job` 保留 `_running`，`complete_job` 移除并记录失败 warn；并发线程持 job 期间 snapshot 仍含该键、重复 enqueue 拒绝；重复 complete 再次记录 warn（无状态破坏，见 N4）；完成后可重入队；`running_snapshot` 对 `U+1F600` vs `U+E000` 按 UTF-16 序（emoji 在前）。

### 1.4 并发/死锁审查

- `RuntimeShared.state: Mutex<RuntimeState>` 保护 `OwnedCaseCollectionService`（含 queue/running/swept）；`with_service` 持锁执行服务方法（含 DB 调用），锁释放后 `after_service_call` 再唤醒/派生 worker。
- 无重入：`CaseCollectionCore` 的 DB/logger/clock 回调（`WebDbRepo`/`WebLogger`/`CoreClock`）均不回读 runtime；`with_service` 内 `add_token` 只调用 core `enqueue_sync`（不取锁）。`enqueue_batch` 持锁批量入队后释放再 `after_service_call`。
- worker：`dequeue_job` 持锁取 job 后立即释放；`run_job_and_notify` 用独立 `CaseCollectionService::new(clock)` + 独立 `WebDbRepo` 执行 `sync_token`（不持共享锁），结束后再持锁 `complete_job` + `executing=false` + notify。故大同步期间 `syncStatus`/`list`/CRUD 可读（probe 验证）。
- `Drop`：置 `shutdown` + notify 后 join；worker 在 `shutdown && pending_queue_len()==0` 退出；有 pending 时会先跑完队列再退出（与旧实现一致，非回归）。`spawn` 失败退化 `inline_fallback` 串行泵（逻辑同旧）。
- `running_snapshot`/`is_running` 仅取服务锁读 BTreeSet/snapshot，无与其他锁交叉；probe 无死锁。
- 已知差异：W4 API 服务调用间 DB 查询被单 mutex 串行（旧无锁并发）；README/spec 已声明，低频 admin 页面路径，无契约/响应语义暴露（N1）。

---

## 2. W8/W6/W7 残余修复验证

### 2.1 W8-R1 嵌套参数父键空白 trim（`ave_client/base.rs:783-839`）

- 实现：`visit_param_entry(value, key, raw_key, path, out)`；visitor 当前键 `trim` 用于叶/根 `render_key`，递归 `path` 追加 `raw_key`（对齐 axios `toFormData` `build(el, path.concat(key))` 使用原始键、`visitor` 收 `key.trim()`）。
- 独立 Node oracle（按 axios 1.13.4 源码 `toFormData` + `buildURL` 复刻，`/private/tmp/qa-m6-w4-probes/axios_oracle.mjs`）25 条向量 vs `serialize_params` **25/25 全等**：含 `{" a ":{" b ":1}}`→`+a+%5Bb%5D=1`、`{"a":{" b ":{ " c ":1}}}`→`a%5B+b+%5D%5Bc%5D=1`（与既有 QA 报告 2 例一致）、4 层嵌套、嵌套数组、spaced 数组键、`[]` 后缀键、null/undefined 跳过、空键/纯空白键、非 ASCII/空格值、数字/布尔值、空对象/空数组。
- 官方新增 lib 单测 `params_serialization_keeps_raw_parent_keys_in_nested_path` 通过。

### 2.2 W8-N6 experiment id 过滤/响应原始类型（`wallet_analysis.rs:422-565`）

- 实现：`get_experiment_tokens_typed(&Value)` 按原始值 `.eq("experiment_id", raw)`；`annotated_token_row` 保留原始 `Value`（数字保持数字、字符串保持字符串、缺失省略属性、显式 null 输出 null）；`get_annotated_tokens` 全实验分支用 `exp.get("id").cloned().unwrap_or(Null)` 过滤、`exp.get("id")` 标注；单实验分支保持 JS（不选 experiment_id → 省略 experimentId）。
- 独立 probe：experiments `{id:42}` / 缺 id（custom DB 剥离列）/ `{id:"uuid-str"}` → 响应 `experimentId` = `42` / 省略 / `"uuid-str"`；`db_calls` filter 依次 `42`、`null`、`"uuid-str"`；单实验 `"42"` 过滤字符串 `"42"`、响应省略 experimentId。官方 w8_unit 新断言通过；w8_parity 3/3。

### 2.3 W6-N4 `Number("0o17")` 与 parseInt（`js.rs:136-141`）

- 实现：`js::js_number` 识别 `0o`/`0O`（`u64::from_str_radix(..,8)`），trim 后执行；`js::js_parse_int` 未改（无 radix 仍只识别 `0x`）。
- 独立 probe：`Number("0o17")=15`、`"0O10"=8`、`" 0o17 "=15`、`"0o7"=7`、`"0o8"/"0o"/"0o17xyz"/"+0o17"/"-0o17"=NaN`、`0x10=16`、`0b101=5`、`0o1777777777777777777777`(2^64-1)=1.8446744073709552e19；`parseInt("0o17", None/8/16)=0`、`parseInt("0x10", None/16)=16`、`parseInt("0x10",10)=0`。
- 边缘观察：>u64::MAX 的八进制（如 `0o2000000000000000000000`=2^64）Rust u64 解析溢出→NaN，JS 为 `1.8446744073709552e19`；与既有 `0x`/`0b` 分支同一 u64 上限（N2，非阻断合成域）。

### 2.4 W6-N8 buy-point-set 非数组文案（`buy_point_sets.rs:121`）

- `points` 为 object/string/number/true 时错误为 `(doc.points || []).filter is not a function`（JS `(doc.points || []).filter(...)` 逐字一致）；falsy（null/false/0/""）→ `[]`；数组含 null → `Cannot read properties of null (reading 'tokenAddress')`；数组含 primitive 元素不抛错并过滤。probe 4 类 truthy + 4 类 falsy + null/primitive 全过；官方 w6_unit 通过。

### 2.5 W7-N3 apidance parseInt radix 10 + 大整数分组（`w7/api_status.rs:339-388,618`）

- `check_apidance` 改 `js_parse_int(trimmed, Some(10.0))`；`format_locale_number_en_us` 整数走 `expand_decimal_integer`（`number_to_string` 最短十进制展开后分组）。
- 独立 probe：15 个数值（0/-0/1/999/1000/1234567/1e21/12345678901234567890/1e30/9007199254740992/-1234567890123456789012/1.7976931348623157e308/1e100/123000000000000000000/123456789012345678901234567890）输出与 Node `toLocaleString('en-US')` **全等**（f64::MAX 长度 411、309 位 + 102 逗号）。
- 端到端 `get_status`：`"0x10"`→0/critical/`0 次`；`"  42abc "`→42；`"1000000000000000000000000000000"`→`1e30`/ok/31 位分组；负数大数→critical 分组一致。官方 w7_unit 两条新测试通过；w7_parity 3/3、w7_server 3/3。

### 2.6 残余留档诚实性核对

- `1e400` / W8-N3、W6-N2：diff 未触及上游 JSON 解析路径，`serde_json` 行为未变；spec `ave-api-client.md` rv1-note + README 如实留档（需整链 JsVal/Infinity 改造）。
- W8-N4（`/api/wallet/query` 串行）：`wallet_analysis.rs` 未改该路径；README/spec 如实留档。
- W8-N6 其余（`stats` 原型键 `__proto__/constructor/toString`、primitive token 元素 key 字节序）：未改；如实留档（合成域）。
- W7-N1（毕业查询 sleep）、W7-N2（api-status 两 provider 串行）、W7-N4..N12 / W6 其余 N 项：未改；README 统一留档待 Gate 6 前裁定。
- `divergence.json`、`ledger.json`、`fixture-index.json` 未在本次提交改动（不冒充已关闭/已 gate）；README 附录明确「待独立 QA，不构成 Gate 6」。

---

## 3. 测试、警告与静态纪律

### 3.1 全量测试（快照清理探针后）

命令：

```bash
source "$HOME/.cargo/env" && cd /private/tmp/qa-m6-w4-shared
CARGO_TARGET_DIR=/private/tmp/qa-m6-w4-target \
  cargo test --manifest-path /private/tmp/qa-m6-w4-shared/rust/Cargo.toml \
  -p richer-web -p richer-analysis -p richer-cli --offline
```

结果（`/tmp/qa-m6-w4-final-test.log`，EXIT=0）：

| 包 | 结果行/二进制 | passed | failed | ignored |
|---|---:|---:|---:|---:|
| richer-web | 27 binaries + 1 doc-test | **187** | 0 | 0 |
| richer-analysis | 30 binaries + 1 doc-test | **196** | 0 | 0 |
| richer-cli | 29 binaries + 1 doc-test | **259** | 0 | 0 |
| 合计（doc-tests 0 tests） | 89 结果行 | **642** | **0** | **0** |

关键二进制：W4 `w4_parity` 3 / `w4_server` 2 / `w4_unit` 21；共享核心 `case_collection_units` 14 / `case_collection_w4_parity` 2；W6 `w6_parity` 2 / `w6_server` 2 / `w6_unit` 13；W7 `w7_parity` 3 / `w7_server` 3 / `w7_unit` 12；W8 `w8_parity` 3 / `w8_server` 2 / `w8_unit` 10。研发声称 web+analysis **383 passed/0 failed/0 ignored** 经验证（187+196=383）。

> 环境注记：快照首次跑 `richer-cli` 时 `tools_cli7::strategy_cli_js_oracle_parity` 因快照缺 untracked `config/strategy-packs/trading-standard-v1.json` 失败（`FATAL 策略包快照读取失败 ... No such file or directory`），非代码回归；临时复制该 untracked 文件后 CLI 259/0/0 全绿，跑完已删除副本。

### 3.2 `-D warnings`

```bash
RUSTFLAGS="-D warnings" CARGO_TARGET_DIR=/private/tmp/qa-m6-w4-target \
  cargo check --manifest-path /private/tmp/qa-m6-w4-shared/rust/Cargo.toml \
  -p richer-web -p richer-analysis -p richer-cli --tests --offline
```

→ EXIT=0，`warning` 0 行（`/tmp/qa-m6-w4-final-warnings.log`）。

### 3.3 静态纪律 / 依赖

- 扫描本次改动 10 个生产文件（`#[cfg(test)]` 之前）：无 `unwrap(`/`expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`unsafe`/`SystemTime`/`.round()`/`Date::now`/`dbg!`/`eprintln!`（0 hit）。
- 无 Cargo.toml/Cargo.lock 改动；无新 crate；`richer-analysis` 不依赖 web/engine/backtest（无循环）。
- 18 个 W4 fixture 结构/反例测试、`w4_server` loopback 测试均通过（零外网）。

---

## 4. tamper 反证（9 项，全部捕获；还原后全绿）

每项均在隔离快照临时篡改 tracked 文件 → 运行目标测试 → 记录失败 → `git checkout --` 还原（探针文件未受影响）。

| # | 篡改 | 捕获测试（FAILED） | 证据（节选） |
|---|---|---|---|
| T1 | `w4/sync.rs` `WebDbRepo::upsert` 强制 `ignore_duplicates=false` | `w4_parity::w4_service_fixtures_parity` | `W4 service parity failures (1): [w4-sync-upsert-ignore-duplicates] final_state`（重复 tick 行被覆盖） |
| T2 | 共享 `service.rs` `enqueue_sync` 去重检查改 `false &&` | `case_collection_units::h_sweep_and_serial_chain`；`qa_probe_core::probe_enqueue_dedupe...` | `assertion failed: r1.queued && r2.queued && !r_dup.queued`；probe `!enqueue_sync(s("1"),"0xabc").queued` 失败 |
| T3 | 共享 `service.rs` ticks 水位回写值改 `0.0` | `case_collection_units::e_ticks_keyset_multi_page_dual_watermark_idempotent`；`qa_probe_web_w4::probe_web_sync_watermark...` | left `0.0` right `1200.0`；probe left `Number(0)` right `Number(4)` |
| T4 | `w4/sync.rs` `if spec.order_before_filters` 改 `false &&` | `w4_unit::list_query_shapes_and_keyset_paging`；`qa_probe_web_w4::probe_web_list_order...` | 第二页 filters `[(gt,id,1000),(order,id,asc)]` vs 期望 `[(order,...),(gt,...)]` |
| T5 | 共享 `service.rs` checked ToString 改回 `js_to_string()` | `case_collection_units::k_checked_tostring_errors_get_detail_and_add_token`；`qa_probe_web_w4::probe_web_checked_tostring` | left `Some(404)` right `None` |
| T6 | `ave_client/base.rs` 递归 path 追加 `key`（trim）而非 `raw_key` | lib `params_serialization_keeps_raw_parent_keys_in_nested_path`；`qa_probe_residuals::probe_w8_r1...` | left `a%5Bb%5D=1` right `+a+%5Bb%5D=1`；probe v3 mismatch |
| T7 | `w7/api_status.rs` apidance `js_parse_int` radix 改回 `None` | `w7_unit::w7_apidance_balance_parse_int_radix_10`；`qa_probe_residuals::probe_w7_n3_apidance_end_to_end` | `"0x10"` left `Number(16)` right `Number(0)` |
| T8 | `w7/api_status.rs` `format_locale_number_en_us` 去掉大整数展开（回 `{:.0}`） | `w7_unit::api_status_helpers`；`qa_probe_residuals::probe_w7_n3_locale_and_parseint` | `1e30` 输出 `...019,884,624,838,656` vs 期望全 0；`12345678901234567000` 末位 `...567,168` vs `...567,000` |
| T9 | `js.rs` 禁用 `0o/0O` 前缀分支 | `w6_unit::w6_js_number_octal_and_bps_points_wording`；`qa_probe_residuals::probe_w6_n4_octal_and_parseint` | `Number("0o17")` left `NaN` right `15.0` |

还原后复跑：`cargo test -p richer-web -p richer-analysis -p richer-cli --offline` → 642 passed / 0 failed / 0 ignored；`-D warnings` 0 warning（见 §3）。

---

## 5. 独立 probe 与 oracle 留档

- 探针源码副本：`/private/tmp/qa-m6-w4-probes/{qa_probe_core.rs,qa_probe_web_w4.rs,qa_probe_residuals.rs}`（临时；未进提交）。
- JS oracle：`/private/tmp/qa-m6-w4-probes/axios_oracle.mjs`（按 axios `toFormData`/`buildURL` 复刻；25 向量 + locale 15 数值；与 QA 报告既有 axios 实测两例一致）。
- tamper 日志：`/private/tmp/qa-m6-w4-probes/tamper-*.log`；全量日志：`/tmp/qa-m6-w4-final-test.log`、`/tmp/qa-m6-w4-final-warnings.log`。
- 临时复制 `config/strategy-packs/` 已从快照清理；`CARGO_TARGET_DIR=/private/tmp/qa-m6-w4-target`（2.9G）已清理。

---

## 6. 发现清单

### 阻断项（B）

- **无。**

### 非阻断项（N）

- **N1（W4 服务锁串行化，已文档化残余风险）**：`with_service` 持 `RuntimeShared.state` mutex 跨 DB 调用，W4 API 服务操作间串行化；旧 W4 实现各请求无锁并发。独立探针实测：A 阻塞 DB 时 B 服务调用等待（>150ms 不返回）、服务侧 `max_active=1`；worker 执行 `sync_token` 不持锁（worker+服务 DB 可并发，`max_active>=2`）；无死锁/锁重入/持锁回调。低频 admin 路径、无响应/契约差异；README §A 与 `web-server-core.md` §6 已记录。
- **N2（W6-N4 溢出边缘，合成域）**：`Number("0o2000000000000000000000")`（2^64）Rust `u64::from_str_radix` 溢出→NaN vs JS `1.8446744073709552e19`；与既有 `0x`/`0b` 分支同一 u64 上限，非本次新增模式；正常范围 `0o` 已修。
- **N3（W8-N6 缺 id 超时日志文案，合成域）**：仅当实验对象**缺 `id` 键**（真实 PostgREST/FakeDb 投影为 `id:null`，不会缺键；探针用剥离键 custom DB 模拟）且查询触发 `57014` 超时时，warning 标签 `js::to_string_js(Null)` = `null`，JS 模板 `${undefined}` = `undefined`。过滤值 `null`、响应 `experimentId` 省略均与 JS 对齐（probe 验证）。
- **N4（`complete_job` 重复调用非幂等日志）**：同一 job 重复 `complete_job` 第二次仍会打一次 warn（`running.remove` 幂等，无状态破坏）；宿主 worker 严格遵守每 dequeue 一次 complete；探针已记录该契约边界，不暴露给服务调用方。
- **N5（W7 locale 非整数分支既有行为）**：`format_locale_number_en_us` 非整数分支仍 `{abs:.0}`（四舍五入），JS `toLocaleString` 对小数保留至多 3 位；该函数唯一调用点输入为 `parseInt` 结果（恒整数），不在 W7-N3 触发面；代码观察、未改。
- **N6（文档/提交卫生，不影响功能）**：README 交付附录仍写分支 `feat/m6-w4-shared-case-collection` / 基线 `add39bc13`（合并前视角）；merge commit message 保留 `# Conflicts: docs/rust-migration/README.md` 行；`web-server-core.md` §6/§10 为原地更新未 bump 修订行，`ave-api-client.md` 追加 `rv1-note`；`ledger.json`/`divergence.json`/`fixture-index.json` 待 PM/QA 后续同步（符合「待独立 QA、不构成 Gate 6」状态）。

### 范围与限制

- 本验证只覆盖 W4 共享核心切换 + W8/W6/W7 残余修复提交；**不构成 Gate 6**，也未验证 W1–W5/W6/W7/W8 全量契约或真实 DB/浏览器/182 对拍。
- 零真实 Supabase、零真实外网、零真实 key；DB 用 `FakeDb`/`FakeScriptRepo`/`FakeCaseRepo`，HTTP/AVE 用注入 fake；未做真实浏览器 smoke（W4 改动为服务/同步内部实现，无前端路由/模板变更；W4 server loopback 测试覆盖真实 socket）。
- 200k 护栏、B11 事件重复 quirk 等由既有官方 fixture/unit（`w4-sync-guard-200k-rows`、`case_collection_units e/f`）验证通过；本次独立 probe 未重复构造 200k 行以免无谓开销。
- 未对 `1e400`、`/api/wallet/query` 串行、`__proto__`、W7-N1/N2 等留档项做修复或要求；按 README/spec 留档核对为如实。

---

## 7. 结论

**PASS（范围限定：W4 共享 `case_collection` 核心切换 + W8/W6/W7 残余修复；不构成 Gate 6）。**

无阻断项；9/9 tamper 有捕获；全量 642 passed / 0 failed / 0 ignored；`-D warnings` 0 warning；独立 probe 17 tests（含 W8-R1 25 向量与 W7 locale/f64::MAX oracle）全绿。报告以独立分支 `qa/m6-w4-shared-case-collection`（基于 `eab098c04`）仅提交本文件，未 push、未改 main。
