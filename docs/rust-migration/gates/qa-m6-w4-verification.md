# QA 独立验证报告：M6 `richer-web` W4 Case 集合（18 路由 / 服务 / 同步链）

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：commit `35a5c22963c60f3c8c8b70d810faee169959ec94`（`feat(rust-web): M6 W4 case collections 18 routes + serial sync chain/lease/sweep + fixtures 245`；父提交 `2bf797e9`）
- 规格：`docs/rust-migration/specs/richer-web/web-server-core.md`（sha256 `50aab9aa3897dcffdb72b293280238420a34fd72e0e0a57aa527a169dfa34a1f`，1594 行，独立复算一致；rv2；§6/§10-§12/§14）
- JS 语义基线：commit `093732b3`（`src/` 与 `35a5c229` diff 为空，独立复核 0 文件）
- 方法：`git archive 35a5c229` 导出隔离快照 `/tmp/qa-m6-w4`（实际 `/private/tmp/qa-m6-w4`，`CARGO_TARGET_DIR=/tmp/qa-m6-w4-target`，`CARGO_BUILD_JOBS=2`）；隔离 clone `/private/tmp/qa-m6w4-rec`（checkout `35a5c229`，`node_modules` 软链到主仓只读依赖）复跑录制器；自写独立 JS/Rust 探针（`/private/tmp/qa-m6w4-probes/` + 快照内临时 `tests/qa_w4_*.rs` / `examples/qa_w4_wire.rs`，未进仓库）做差分；另起真实 `richer-web` 二进制 + 127.0.0.1 假 PostgREST 抓真实 curl 报文。未连真实 Supabase/外部网络；未改动工作树代码/spec/fixtures，未 commit；本报告是工作树唯一新增文件。
- 说明：`/private/tmp/rec-work` 只有稀疏文件（无 `node_modules`/无录制器），录制验证使用隔离 clone + 主仓 `node_modules` 只读软链。验证期间未触碰工作树并行 WIP。

## 结论摘要

**总体判定：FAIL** —— 自动化套件（92 测试函数、W4 245/245 fixtures）、录制器字节一致、W1/W2/W3 fixture 回归全部通过；但独立 wire/二进制探针发现 **1 个 W4 必改的生产 adapter 阻断缺陷**（upsert 的 `onConflict`/`ignoreDuplicates` 未接到 PostgREST wire，且数组 body 缺 `columns=` 参数，导致真实 web 的标签写入与 ticks 同步必失败），以及 **1 个需修复或 Lead 登记 DIV 的 W4 排序差异**（`localeCompare` vs UTF-16 码元序）；同时 W3 QA 已知的共享基础层 B2/B3/B4 在 W4 路由上均有可复现投影（W4 验收复验需随 W3 修复回归）。

| 项目 | 结果 | 摘要 |
|---|---|---|
| `cargo test -p richer-web --offline` | PASS | 92 测试函数全过（W4：parity 3 / server 2 / unit 16）；W4 245 cases（HTTP 102 + service 137 + serial 6）、W1 324、W2 263、W3 333 全过；W3 既有 QA 缺陷 B1–B4 不被套件覆盖故仍绿。 |
| `RUSTFLAGS="-D warnings"` / 生产禁用项 | PASS | `cargo check -p richer-web --all-targets` 0 warning；`src/` 对 `.unwrap()/.expect(/panic!/unreachable!/todo!/SystemTime/Date::now/.round()/unsafe/dbg!/assert!` 0 命中；W4 时间全走注入 Clock；`cargo check --workspace` 仅既有 `richer-config` unused dependency 警告；**`cargo test --workspace --offline` 全过（170 suites，0 failed，EXIT=0）**。 |
| 依赖 / 零真实 DB 网络 | PASS | 无新 crate、无 `Cargo.toml`/`Cargo.lock` 改动；W4 测试全 FakeDb + 127.0.0.1 loopback；二进制冒烟仅本机假 PostgREST。 |
| Fixtures 结构/元数据/哈希 | PASS | 3 文件 245 cases，245 unique id；102 HTTP 均带 `clock`/`db_calls`/`body_sha256`/`body_length` 且自洽；无路径泄漏；无 `divergence`/`js_baseline`；W1/W2/W3 fixtures 未被本提交改写。 |
| Recorder `--check` / oracles | PASS | 隔离 clone `--check --slice all` 与提交版逐字节一致（W1 324 / W2 263 / W3 333 / W4 245；W4 连跑 3 次稳定）；`--w4-oracle` 52/52、`--w2-oracle` 17/17、`--w3-oracle` 43/43。 |
| 独立 JS/Rust HTTP 差分（46 例） | **FAIL** | 30 例逐字节一致；16 例差异：B3 畸形 percent 4（共享）、B2 `1e400` 5（共享）、B4 `toString` 4（共享）、localeCompare 排序 2（W4 特有）、syncStatus 数字键序 1（非语义 JSON 键序）。 |
| 独立 JS/Rust 服务差分（50 例） | **FAIL（非阻塞类）** | 语义一致 43 例（另 2 例为探针异步泄漏误报，已归因）；7 例差异：UTF-16 切分孤立代理项 3（tag 预览 2 + sync_error 1）、localeCompare 2、V8 legacy 日期 1、`__proto__` 键 1。 |
| 真实 supabase-js wire 对比 | **FAIL（W4-B1）** | GET/HEAD/PATCH/单行 upsert 与 supabase-js 0 diff；**W4 的 `upsert_conflict`（tags 数组/单对象、case_ticks）与数组 insert（case_events）wire 不一致**：`on_conflict=id`（应为实际冲突列）、`resolution=merge-duplicates`（应为 `ignore-duplicates`）、数组 body 缺 `columns=`。 |
| 二进制 loopback 冒烟 | 可用但暴露 B1 | `/health` 200；tag POST 200、sync 入队 200；真实 curl 抓包确认 `POST case_token_tags?on_conflict=id` / `POST case_ticks?on_conflict=id` + `Prefer: resolution=merge-duplicates`；其余同步/查询报文与 supabase-js 一致。 |
| 删除红线 / DIV-M6-001 边界 | PASS | 集合删除按 spec §6.2 级联 `case_collection_tokens`/`case_ticks`/`case_events`（自持副本表，JS 同语义）；不触碰 `experiments`/`wss_price_ticks`/`wss_events`；无 14 表探针/实验 DELETE；单测反证。 |
| 验收边界 / 台账 | 部分 | W4 18 API 路由全覆盖（第 19 挂载 + 页面 `/case-collections` 由 W1 覆盖）；W5–W8 仍 404；PM `README/ledger/fixture-index` 仍停 W3/W4 pending（待 PM sync）；`richer-cli case-sync` 未接线（§13 标可选/OQ-7 口径待裁）。 |

---

## 1. 构建、测试与静态证据

```text
快照：git archive 35a5c229 -> /tmp/qa-m6-w4
cargo test -p richer-web --offline（/tmp/qa-m6-w4-test.log）:
  parity.rs           4 passed / 0 failed   (W1 324 cases)
  w1_json_oracle.rs   3 passed / 0 failed
  w1_server.rs        3 passed / 0 failed
  w1_unit.rs         22 passed / 0 failed
  w2_parity.rs        2 passed / 0 failed   (W2 263 cases)
  w2_server.rs        3 passed / 0 failed
  w2_unit.rs         17 passed / 0 failed
  w3_parity.rs        3 passed / 0 failed   (W3 333 cases)
  w3_server.rs        3 passed / 0 failed
  w3_unit.rs         11 passed / 0 failed
  w4_parity.rs        3 passed / 0 failed   (W4 102 HTTP + 137 + 6 = 245 cases)
  w4_server.rs        2 passed / 0 failed
  w4_unit.rs         16 passed / 0 failed
  => 92 tests, 0 failed

RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline : Finished (0 warning)
cargo check --workspace --offline : Finished（仅既有 richer-config unused dependency richer-core warning）
cargo test --workspace --offline : EXIT=0（170 suites，0 failed；/tmp/qa-m6w4-workspace-test2.log；注：探针临时测试文件已移出快照后再跑）
cargo build -p richer-web --bin richer-web --offline : OK
```

- 生产源码禁用项：`grep -rnE '\.unwrap\(\)|\.expect\(|panic!|unreachable!|todo!|unimplemented!|SystemTime|UNIX_EPOCH|Date::now|\.round\(\)|unsafe|dbg!|assert!|assert_eq!' rust/crates/richer-web/src` → **0 命中**；W4 三文件（`w4/{mod,service,sync}.rs`）同款扫描 0 命中。
- 依赖/文件边界：`git diff --stat 35a5c229^ 35a5c229` 无 `Cargo.toml`/`Cargo.lock`；仅 `richer-web` 源码/测试 + W4 fixtures + recorder；`src/`（JS 基线）自 `093732b3` 0 diff。
- 行为面改动：`app.rs` 仅接 `w4::dispatch` + 共享 `CaseCollectionRuntime`；`w2/case_collection_subset.rs` 删除、`w2/experiments.rs` 改调 `w4::service::get_detail_compat`（W2 创建 case 通道单一实现，无第二份 sweep）；`w2_server.rs`/`w3_server.rs` 的 404 断言由 `/api/case-collections` 改为 W5 路径（未削弱断言）。
- W4 文件：`w4/mod.rs` 319 行、`w4/service.rs` 1298 行、`w4/sync.rs` 724 行；公共 runtime 为 `CaseCollectionRuntime`（惰性单 worker 线程 + FIFO `VecDeque` + `_running` 去重集 + 单次 sweep）/ `CaseSyncRunner`（可复用同步执行器）。

## 2. Fixtures 与 Recorder 验证

### 2.1 结构与完整性（独立脚本核对）

- 文件/数量：`case_routes_http.json` 102（200×37 / 201×3 / 400×20 / 404×14 / 409×3 / 500×25；db op select 105 / update 66 / count_head 12 / insert 9 / upsert 8 / delete 7；表仅 case 四表 + `wss_events`/`wss_price_ticks`/`experiments`）；`case_service_fake_db.json` 137（pure 52 + service 85）；`case_sync_serial.json` 6；合计 **245**，unique id 245，0 重复、0 路径泄漏。
- 102 HTTP 例全部带 `clock.now_ms`、`db_calls`、`body_sha256`、`body_length`；独立按 `expect.json`/`raw_body` 重算 SHA-256 与 UTF-8 字节长度 **102/102 自洽**。
- W4 3 文件 sha256：`case_routes_http.json` `ee0352ca…`；`case_service_fake_db.json` `e57e92ae…`；`case_sync_serial.json` `b86c12a7…`。
- `git diff --stat 35a5c229^ 35a5c229 -- rust/fixtures/web/{w1,w2,w3}` 为空：W4 未改坏 W1/W2/W3 fixtures。
- 18 API 端点覆盖齐全（逐 method+pattern 归类）：GET /、/tags、/tags/:tag、/tokens/:addr/tags、/:id/tags、/:id/sync-status、/:id/derived-experiments、/:id；POST /、/tokens/:addr/tags、/:id/sync、/:id/tokens、/:id/tokens/:addr/sync；PUT /:id、/:id/tokens/:addr；DELETE /:id、/:id/tokens/:addr、/tokens/:addr/tags/:tag；另 HEAD/大小写/尾斜杠/优先级（`tags/tags`→`/tags/:tag`；`tokens/tags`→`/:id/tags`；`tokens/:addr/tags`）/method 404 正反例。

### 2.2 Recorder 隔离复跑（`/private/tmp/qa-m6w4-rec`，Node v23.4.0）

```text
node scripts/rust-parity/record-web-fixtures.cjs --check --slice all
  w1 11+1+12+110+95+61+23+11 = 324  ok:true
  w2 50+103+55+16+14+25      = 263  ok:true
  w3 90+28+215               = 333  ok:true
  w4 102+137+6               = 245  ok:true（连跑 3 次逐字节一致）
--w4-oracle → total 52 / passed 52 / failed []
--w2-oracle → total 17 / passed 17 / failed []
--w3-oracle → total 43 / passed 43 / failed []
```

- W4 oracle 为手写期望（非 Rust 回灌），覆盖纯函数、sweep 单次/错误忽略、list keyset 翻页 1001、truncation 5598、23505/PGRST116、addToken 最早行/tie/dup 标签保留/无 token_create/platform、标签幂等/聚合/孤儿、enqueueSyncAll 等；质量可用。
- Recorder HTTP child 未显式 await 后台同步链，但 3 次 `--check` 均稳定得到含完整后台同步的 `db_calls`；已记录为非阻塞健壮性观察（见 N7）。

### 2.3 独立探针（不只看研发测试）

全部工具在 `/private/tmp/qa-m6w4-probes/`（仅 /tmp）：

1. **HTTP 差分**：`gen_http_probe.cjs` → 46 例；JS 侧走快照真实 `src/web-server.js`（`--child-w2`）；Rust 侧走 `WebApp::handle` + FakeDb（快照临时 `tests/qa_w4_extra_probe.rs`）；比较 status / body_text 原字节 / db_calls。
2. **服务差分**：`gen_svc_probe.cjs` → 50 例（pure + service，含 state/errors/responses/steps）；JS 侧走 `--child-w4-service` 真实 `CaseCollectionService`；Rust 侧临时 `tests/qa_w4_svc_probe.rs`。
3. **真实 wire 差分**：`js_wire_w4.cjs` 用真实 `@supabase/postgrest-js@2.93.3` 捕获 9 条 W4 请求；Rust 侧快照临时 `examples/qa_w4_wire.rs` 调 `db_http::build_request`；逐条对比 URL/Prefer/body。
4. **二进制 loopback**：`loopback_binary.cjs` 起快照编译的 `richer-web` 二进制 + 127.0.0.1 假 PostgREST，抓真实 curl 报文（`loopback_binary_out.json`）。
5. 其余静态/源码核对与 W2 shared detail、线程锁/worker 测试审查。

## 3. 独立探针结果

### 3.1 HTTP 差分（46 例：30 PASS / 16 DIFF）

通过（30）：`%74ags` 编码字面回落 `:id`、`%73ync-status` 不匹配、`a%2Fb`/`a%2Cb` 编码参数、`tokens/a%2Fb/sync`、`%30x...` 编码大写地址、HEAD（tags/detail/post-only 404）、大小写不敏感路径、尾斜杠（collection tags / sync-status / derived）、tags 聚合与 tokenTags（常规排序）、addToken 标签/地址/note 类型强制（`[]`/`{}`/数字/false）、tags 字符串空段、`tokenAddress:[]/{}`、tag null、删除编码中文标签、GET token tags 原始参数回显、重复 query、无 body sync、Unicode trim 名称、emoji 名称 60 等。

差异（16，归因见 §5）：

| case | 归类 | JS 实际 | Rust 实际 |
|---|---|---|---|
| ext-malformed-percent-id | W3-B3 共享 | 500 `Failed to decode param '%ZZ'`，0 DB | 200 detail `%ZZ`，3 DB 调用 |
| ext-malformed-percent-tag | W3-B3 共享 | 500 `Failed to decode param '%E0%A4%A'`，0 DB | 200 `{"tag":"�%A","tokens":[]}` |
| ext-malformed-percent-sync | W3-B3 共享 | 500 `Failed to decode param '%ZZ'`，0 DB | 200 `{"queued":true,"key":"c1::%zz"}` 并入队 |
| ext-malformed-percent-tag-del | W3-B3 共享 | 500 `Failed to decode param '%E0%A4%A'`，0 DB | 404 `标签不存在: ... / �%A` |
| ext-b2-create-desc-inf / -neg-inf | W3-B2 共享 | 201 `description:"Infinity"` / `"-Infinity"` 落库 | 201 `description:""` 落库 |
| ext-b2-tag-post-inf | W3-B2 共享 | 400 `tag 必填（字符串）` | 400 `tag 必填` |
| ext-b2-addtoken-tags-inf | W3-B2 共享 | 201 tags=`["Infinity"]` 并 upsert | 201 tags=[] 无 upsert |
| ext-b2-addtoken-note-inf | W3-B2 共享 | 201 note `"Infinity"` | 201 note `""` |
| ext-b4-create-desc-tostring | W3-B4 共享 | 500 `Cannot convert object to primitive value`，0 DB | 201 desc `"[object Object]"` |
| ext-b4-note-tostring | W3-B4 共享 | 500 同文，0 DB | 200 note `"[object Object]"` |
| ext-b4-tokenaddr-tostring | W3-B4 共享 | 500 同文，0 DB | 400 形状非法 `: [object Object]` |
| ext-b4-tags-tostring | W3-B4 共享 | 500 同文，0 DB | 201 tag `"[object Object]"` + 同步 |
| ext-tags-sort-mixed | **W4-B2** | `["😀","10","中","a","A","b","B","Z"]` | `["10","A","B","Z","a","b","中","😀"]` |
| ext-collection-tags-sort-mixed | **W4-B2** | 同上（`tags` 排序） | 同上 |
| ext-sync-status-weird-states | N（键序） | summary `{"0":1,"total":6,...}` | `{"total":6,...,"0":1,...}`；解析后 JSON 值逐字段相同 |

### 3.2 服务差分（50 例：语义一致 43 / 差异 7；另 2 例探针异步噪声已归因）

通过（43）：pure trim Unicode（FEFF/NBSP/U+0085/VT/U+2028 等）、normalizeTags 各种强制/空段/对象/数字/false、buildTokenMetaSnapshot `id` 边界（`0x10`/`1e3`/空格/`Infinity`/`-0`/bool/空/null/缺失）、name/desc 边界、syncStatus 异常状态值（`total`/`0`/`queued`/`null`/缺失 —— 值一致，键序差异见 HTTP）、事件 count null/0 失配文案（`count null`/`count 0` 一致）、lease ISO 偏移/599999ms 边界、sparse tick/event 行、list count null/空行 count 5、51 地址批查询（50+1）、enqueue key 希腊大写 sigma（Rust `str::to_lowercase` 与 JS 同为 `ας`，一致）等。

差异（7）：

| case | 归类 | JS 实际 | Rust 实际 |
|---|---|---|---|
| ext-svc-tag-split-1 / -2 | UTF-16 切分（N，需 DIV） | 20 码元预览尾部为孤立高代理 `\ud83d` | U+FFFD `\ufffd` |
| ext-svc-list-tags-mixed / collection-tags-mixed | **W4-B2** | localeCompare 序（😀,10,中,a,A,b,B,Z） | UTF-16 码元序（10,A,B,Z,a,b,中,😀） |
| ext-svc-sync-error-split | UTF-16 切分（N，需 DIV） | 500 码元截断产生孤立高代理存入 `sync_error` | U+FFFD |
| ext-svc-lease-legacy-date | V8 legacy 日期（N，DIV 类） | `Thu Dec 25 2026 00:00:00 GMT+0000 (...)` 可解析 → 租约冲突让位 | 解析 NaN → 接管并同步完成 |
| ext-svc-tags-proto | 原型键（N，DIV 类） | `tokenTags["__proto__"].push is not a function`（status null） | 正常返回 `{tags:[{x,1}], tokenTags:{}}` |

探针异步噪声 2 例：`ext-svc-enqueue-sigma-key`（无 `awaitChain` 的 JS 后台任务在下一 case 才落 DB）与 `ext-svc-list-tags-null-tie`（被前一 case 后台调用污染 db_calls/final_state）；两者 `results` 本身均一致，非实现缺陷。

### 3.3 真实 wire / 二进制 loopback

- 与 supabase-js 一致（0 diff）：衍生实验 JSON path（`config-%3Ebacktest-%3E%3EcaseCollectionId=eq.c1`）、count HEAD（`select=id` + `Prefer: count=exact`）、list keyset（`order=id.asc&limit=1000` + count）、sweep PATCH、`.single()` Accept object、`.maybeSingle()` Accept json、`in.(...)` 编码、update/insert `.select().single()`（`select=` 在 filters 后、Prefer `return=representation`）、DELETE 无 body。
- **不一致（W4-B1）**：见 §4 B1；由真实 supabase-js 抓包、`build_request` 输出、真实二进制 curl 抓包三方互相印证。

## 4. Blocking 问题（最小反例 / 期望 / 实际 / 依据）

### W4-B1（必改）生产 PostgREST adapter 丢弃 upsert 冲突选项与数组 `columns=`：真实 web 的标签写入与 cases 同步必失败

- **最小反例 1（标签单对象 upsert）**：`POST /api/case-collections/tokens/0x000...0001/tags` body `{"tag":"x"}`。
  - JS/supabase-js 期望（`CaseCollectionService.js:483` + 实测抓包）：`POST /rest/v1/case_token_tags?on_conflict=token_address%2Ctag`，`Prefer: resolution=ignore-duplicates`，body `{"token_address":"...","tag":"x"}`。
  - Rust 实际（二进制 loopback `loopback_binary_out.json`）：`POST /rest/v1/case_token_tags?on_conflict=id`，`Prefer: resolution=merge-duplicates`。
- **最小反例 2（ticks 数组 upsert / 标签数组 upsert / case_events 数组 insert）**：
  - JS：`POST /rest/v1/case_ticks?on_conflict=collection_id%2Ctx_hash%2Clog_index&columns=%22source_tick_id%22%2C...`，`Prefer: resolution=ignore-duplicates`；`case_token_tags` 多标签 upsert 与 `case_events` 数组 insert（`CaseCollectionService.js:373,710,751`）同样带 `columns=%22col%22%2C...`。
  - Rust：`POST /rest/v1/case_ticks?on_conflict=id`，`Prefer: resolution=merge-duplicates`，无 `columns=`；`case_events` insert 数组无 `columns=`。
- **影响**：`case_token_tags` PK 为 `(token_address, tag)` 且无 `id` 列（`scripts/sql/create-case-token-tags.sql`）→ PostgREST/Postgres `ON CONFLICT (id)` 必报错；`case_ticks` 无 `id` 单列唯一约束（PK `(collection_id,id)` + UNIQUE `(collection_id,tx_hash,log_index)`）→ 必报 42P10。真实 web 上 `addTokenTag`/`addToken(tags)` 返回 500 `添加标签失败/写入标签失败`，任何同步在 ticks upsert 处失败并置 `failed`；`ignoreDuplicates` 语义亦丢失（即使改成 merge 也会做 UPDATE 而非忽略）。FakeDb 内部按 `DbCall.on_conflict/ignore_duplicates` 执行，因此 245 fixtures 与 `w4_unit` 全绿（`w4_unit.rs:505-519` 只断言内部字段，无 `build_request` 断言）。
- **依据**：
  - `rust/crates/richer-web/src/db_http.rs:145-146` 硬编码 `on_conflict=id`；`:283-285` 恒写 `resolution=merge-duplicates`；未读取 `call.on_conflict`/`call.ignore_duplicates`，也未为数组 body 生成 `columns=`。
  - `rust/crates/richer-web/src/repo.rs:56-66` 新增 `upsert_conflict` 字段只被 FakeDb 消费（`db.rs:1045-1046`），`DbCall::to_json` 也刻意不输出这两个字段 → fixture `db_calls` 无法锁定 wire。
  - `node_modules/@supabase/postgrest-js/src/PostgrestQueryBuilder.ts:237,396,398,410`：`resolution=${ignoreDuplicates ? 'ignore' : 'merge'}-duplicates`、`on_conflict=options.onConflict`、数组 body 追加 `columns="a","b"`。
  - 规格 §0-3/§6.2/§12.3「wire shape mirrors supabase-js」；W3 QA B1 已确立 mutation body wire 口径（本项另含 URL/Prefer）。
- **修复建议**：`build_request` upsert 分支用 `call.on_conflict.unwrap_or("id")`（保 W2 现状）与 `resolution=ignore-duplicates`/`merge-duplicates`；`insert`/`upsert` 当 body 为数组时按首现序并集生成 `columns="c1","c2"`（URLSearchParams 编码）；`w4_unit` 增 `build_request` 精确 URL/Prefer 断言（tags 单/数组、ticks、events）并可用 curl loopback 复验。

### W4-B2（需修复或 Lead 登记 DIV 后可降级）tag 排序 `localeCompare` vs UTF-16 码元序在合法输入上不同

- **最小反例**：`GET /api/case-collections/tags` 或 `GET /api/case-collections/c1/tags`，状态中 8 个标签等计数：`["a","B","A","b","中","Z","😀","10"]`（均为 normalizeTag 合法标签）。
  - JS 实际（Node v23.4.0，recorder 子进程 `LANG=en_US.UTF-8`）：`["😀","10","中","a","A","b","B","Z"]`。
  - Rust 实际：`["10","A","B","Z","a","b","中","😀"]`（`js::string_cmp_js` UTF-16 码元序）。
- **影响**：标签是中文 UI 的用户可见排序；混大小写/中文/emoji 并计数相同时顺序不同。现有 fixtures 仅用同小写 ASCII（alpha/beta/gamma/delta、x/y/z）避开平手，故套件全绿。另：JS `localeCompare` 结果依赖运行环境 ICU 默认 locale（本机 shell 默认 zh-CN 与子进程 en_US 在本例同序，但跨环境可能不同）。
- **依据**：`CaseCollectionService.js:521,610` `a.tag.localeCompare(b.tag)`；规格 §6.2 两处显式写 `tag.localeCompare`；Rust `w4/service.rs:889-891` + `js.rs:146-162`；先例 `DIV-M1-T3-001`（sell_debounce 的 `localeCompare` 已接受「Rust 确定性字节序、跨 locale 差异非契约」），但 W4 未登记。
- **裁定建议**：若 Lead 按 `DIV-M1-T3-001` 先例接受「确定性 UTF-16 码元序、跨 locale 差异非契约」，登记 W4 DIV（并更新 spec §6.2 注记），本项降为非阻塞；否则需实现与 JS 默认 locale 兼容的排序（无新依赖下难以逐 locale 精确）。无论哪种，建议 fixture 补一条混合排序用例锁定最终裁定。

### 继承阻塞项：W3 QA 已知共享基础层 B2/B3/B4 在 W4 路由的可复现投影（随 W3 修复回归 W4）

> W3 QA（`qa-m6-w3-verification.md`）已判 FAIL；以下不重复计为 W4 新缺陷，但 W4 验收复验必须回归（同一修复大多共用 helper）。

- **W3-B3 畸形 percent**：见 §3.1 四例（`/api/case-collections/%ZZ`、`/tags/%E0%A4%A`、`/tokens/%ZZ/sync`、DELETE tag）；JS Express 解码失败 → 500 `Failed to decode param '<raw>'` 零 DB；Rust `w2::match_pattern`/`http::percent_decode` 容错 → 200/404 并落 DB/入队。依据 W3 报告 B3。
- **W3-B2 JSON 溢出（`1e400`）**：见 §3.1 五例（create description 落库 `"Infinity"` vs `""`；tag route 错误文案；addToken tags/note）。`body.rs` 将非有限数提前折 `null`，丢失 JS `Infinity` 语义。
- **W3-B4 ToPrimitive TypeError**：见 §3.1 四例（create description、PUT note、addToken tokenAddress/tags 含 `{"toString":1}`）；JS 500 `Cannot convert object to primitive value` 零 DB；Rust 201/200/400 落库或放行。
- 另：W3-B1（`db_http` mutation body 用 `serde_json::to_string` 而非 JS `JSON.stringify`）在 W4 同样存在（探针 `extra:0.000001` → `1e-6`；`payload`/数字列浮点文本）。W4-B1 修复 `db_http` 时建议一并接入 `jsjson::stringify`。

## 5. 非阻塞遗留 / 建议

1. **N1 UTF-16 截断产生孤立代理项**：`tag` 20 码元预览与 `sync_error` 500 码元截断按 JS `slice` 计 UTF-16；当切点落在非 BMP 字符中（合法 emoji 输入，如 `"a"+"😀"*20`）JS 保留孤立高代理 `\ud83d`（JSON 输出转义），Rust `js_slice_utf16` 用 `from_utf16_lossy` 变 U+FFFD。现有 `DIV-M2-001`/`DIV-M3-002` 已接受「Rust UTF-8 不可表示孤立代理项 → U+FFFD」；建议 Lead 明示覆盖 W4（或新登记 DIV），spec §6.1/§6.2 注记；补一条 jsOnly/接受差异 fixture。
2. **N2 V8 legacy 非 ISO 日期串**：租约 `sync_started_at` 为 `Thu Dec 25 2026 00:00:00 GMT+0000 (Coordinated Universal Time)` 时 JS 可解析、Rust `parse_http_date_ms` 只支持 ISO/IMF/RFC850/asctime 子集 → NaN 走接管。DB `timestamptz` 恒返回 ISO；属 `DIV-M3-WALLET-003` 已接受的支持集边界，建议在 W4 文档引用/登记。
3. **N3 `getCollectionTags` 的 `__proto__` 成员地址**：JS `{}` 原型链使 `tokenTags["__proto__"].push` 抛 TypeError；Rust 正常返回。需非法成员地址（schema 由服务保证 0x 地址）；属 `DIV-M3-001` 原型键同原则，建议补 jsOnly 说明。
4. **N4 syncStatus 数字样式状态键的 JSON 键序**：`sync_state="0"` 等整数键在 JS `JSON.stringify` 前置枚举，Rust 保持插入序；解析后的 JSON 值完全一致（规格 §0-3 对象键序无关），仅 raw body 字节不同；可接受，若要求 raw 逐字节需在序列化层模拟 JS 整数键枚举（不建议）。
5. **N5 规格 §6.2 `_ensureSweep` 失败语义文字与真实 JS 相反**：规格写「失败 warn + 重置 `_swept=false` 下次重试」；真实 JS 的 supabase-js 查询错误是 `{error}` 返回而非 throw，`_ensureSweep` 不检查 error → 查询错被忽略、`_swept` 仍 true（fixture `w4-sync-sweep-error-ignored` 已锁）。仅 `_client()` 同步抛错才进 catch；Rust 二进制启动即校验 DB env（fail-fast），运行时无对应分支。Rust 按真实 JS 基线实现是正确选择；建议改 spec 文字（spec erratum），不需要 DIV；补充说明 `wasm::ensure_sweep` 里 `let _ = logger` 无告警与 JS 一致。
6. **N6 fixture schema 文档缺口**：W4 新增 `w4-service/v1`（`clock_ms`/`boot_at_ms`/`states/errors/responses`/`steps`/`capture_state`/`db_calls_mode`/`expect.results|final_state|db_calls_count|db_calls_head|db_calls_tail`）与 `web-case/v1` 的 `boot_at_ms` 字段未写入 spec §3.9/§12.2；HTTP `body_sha256/body_length` 延续 W1–W3。建议补文档/README 与 fixture-index。
7. **N7 recorder 基线守卫与异步健壮性**：`assertBaselineClean` 路径清单只列 `src/web/routes/strategy-library.routes.js`，未列 W4 的 `src/web/routes/case-collections.routes.js`（虽 `src/web/services` 目录覆盖 Service；本次独立核对 `093732b3..35a5c229 src/` 0 diff）。建议补路径。HTTP child 录 `addToken` 时未显式等待后台 `_chain` 再抓 `db_calls`，依赖 fake 微任务顺序（3 次复跑稳定，属潜在抖动点）；建议 recorder 在 W4 HTTP 请求后显式 drain 服务链。
8. **N8 fixture 命名/覆盖小缺口**：① `w4-http-add-token-bad-tags` 实为 tags 数组项 `"a,,b"`（合法单标签）走到「无 token_create」400，并未测标签校验错误（独立探针已补 `["a,,b"]`/string 空段/`[1]` 等，均一致）；② `addToken` 的 `platform='gang'` 历史只读兼容未在 W4 fixture 覆盖（仅常量）；建议补一条；③ ticks 单页恰好 500 行的翻页边界未单列（200k 用 500 行响应覆盖多页 + guard），逻辑审查一致但建议补边界 fixture；④ `syncStatus` 未知状态/`total` 键行为与 `listTags` 平手排序无 fixture。
9. **N9 PM 台账未同步**：`35a5c229` 快照的 `docs/rust-migration/README.md`/`ledger.json`/`fixture-index.json` 仍写「W3 QA 进行中、W4–W8 pending」；按流程由 PM sync 更新，验收前需补记 W4（及本次 FAIL/修复状态）。
10. **N10 `richer-cli case-sync` 未接线（边界）**：`CaseSyncRunner` 已作为 public 可复用执行器（含单测），但 `richer-cli` 无 `case-sync` 子命令。规格 §13 明写「可选…不在 W4 硬性要求」，而 OQ-7/§14 汇总写「`richer-cli case-sync` 复用为 182 正式同步通道」；两处口径需 Lead/PM 明确归属（当前 182 仍走 `scripts/sync-case-collection.cjs`）。不阻塞 W4 路由/服务验收，但 OQ-7 闭环前需登记。
11. **N11 `_ensureSweep` 并发首调非原子**：`AtomicBool` load→store 非 CAS，两并发首请求可能各执行一次 sweep update（DB 幂等，无功能损坏；JS 单线程不会）。建议 `compare_exchange` 保证「只跑一次」。
12. **N12 隐藏兜底/资源**：① `CaseCollectionRuntime::new` 在注入非法时钟时把 `boot_at` 兜底为 `1970-01-01T00:00:00.000Z`（JS 构造时 `new Date().toISOString()` 会抛 RangeError）；生产 SystemClock 恒有效，仅注入边界。② 线程 spawn 失败退化内联串行并 warn（安全兜底，属有意设计）。③ `Drop` 会 `join` 正在执行的同步 worker，最长等一次 DB 超时（72s）；进程退出可能延迟。④ `.await` 无 panic 点，锁 poison 均恢复。
13. **N13 细节**：`sync_token_body` 写 `case_ticks.token_address` 用归一化 `addr` 而非源行 `r.token_address`（JS 复制源值；查询已 `eq(token_address, addr)` 实际等值，仅理论差异）；`token_tags`/`collection tags` 排序平手且存在 null tag 时 JS 可能抛 `localeCompare` TypeError（Rust 不抛；DB tag NOT NULL 不可达）；`js::js_number` 未支持 `0o` 八进制串（DB 数据不出现）。
14. **N14 FakeDb 语义**：整体足以锁定 W4 查询形状（filter/order/limit/single/count/json-path/upsert-ignore/cascade 均实现且与 JS fake 对拍 245 例一致）；已知近似：`eq`/`in` 对 null/缺失行的相等语义、不强制唯一约束/默认值、文本比较用 UTF-16 而非 Postgres collation。建议在单测 README 注明其边界；W4-B1 恰说明纯 FakeDb 无法取代 wire 断言。
15. **N15 测试强度**：`w4_unit` 并发测试为真实线程 + 阻塞 `SlowDb` gate（`max_active==1`、running 标志、FIFO/A2 顺序），不是假并发，通过；但缺少 `build_request` W4 wire 断言（B1 漏网根因）与 500 行边界/fixture 排序平手用例。`support/w4.rs strict_equal` 数值宽容（`2.0==2`）同 W3 N4；服务 fixture 未锁 raw body 字节（对象键序），可接受。

## 6. 逐块契约核对（摘要）

| 块 | 结果 | 证据 |
|---|---|---|
| 18 路由 / 顺序 / 优先级 / 尾斜杠 / 大小写 / HEAD / method | PASS（常规）/ B3 共享 | §2.1 覆盖矩阵 + §3.1 30 例 + fixtures；固定子路径均先于 `/:id`；`tags/tags`、`tokens/tags`、编码字面、HEAD 空体保 Content-Length、大小写/尾斜杠/query 忽略、404 `Not found` 零 DB。 |
| 201/400/404/409/500 与错误文案/fallback | PASS | HTTP fixtures 102 + 独立探针逐字比对；`GET /:id` fallback 404、tag delete fallback 404、其余 500；PGRST116→500 quirk、DB 错吞 404 quirk、23505→409 trimmed name、`platform` 文案含 `（addr）` 均一致。 |
| list（created_at desc / keyset 1000 / count exact / 截断与 10000 护栏 / 聚合） | PASS | `w4-svc-list-keyset-paging-1001`、`guard-truncated-5598`（取回 2<5598 / 1<5598）、`guard-over-10000`、errors；聚合 `sync_state` 其它值计 pending、`Number(x) 或 0` 数值规则、行展开顺序一致。 |
| create/update/remove/getDetail | PASS | 校验零 DB、23505/DB 错、clock 注入 `updated_at`、PGRST116 500、remove 规模汇总与 sweep 顺序、单删级联 FakeDb、detail 列/排序/limit、col 错吞 404、成员错 500。 |
| addToken（count 无序 / 最早行 tie / platform / 先标签后成员 / 409 / 自动入队 / 无 create 400） | PASS | fixtures（early row 31、tie keeps first flap、platform 异常含 addr、tags write error、dup 409 tags persist、insert error、collection error swallowed、create count>1000）+ 独立探针 tags/note/addr 强制；自动入队 FIFO/去重一致。 |
| updateTokenNote / removeToken | PASS | 更新列集/trim/404（含 DB 错→404 quirk）/坏地址 400；remove 规模（字符串/缺失计数）/级联/删除错 500。 |
| tags（normalize / 幂等 / 聚合 / 20 截断 / 控制字符 / 50 批 / findTokensByTag / 20 截断边界） | 大部分 PASS；**B2 排序** | 归一/去重/控制字符/长度（UTF-16 emoji 边界）与 fixtures 一致；`listTags`/`getCollectionTags` 平手排序 B2；`findTokensByTag` 孤儿可见、集合名补齐、collections 顺序、标签行序、错误文案；50+1 批探针一致；20 码元截断边界 N1。 |
| syncStatus / derivedExperiments / enqueueSync / enqueueSyncAll / running | PASS | 状态汇总动态键值、`Number(x) 或 0`（null/字符串/非数/-1）、`running` 键集合、派生实验 JSON path/order/limit 200/列名 `experiment_name`、仅 pending/failed 入队、重复 queued:false、key 小写与 Unicode sigma 一致；仅 N4 数字键序。 |
| 同步链：单队列单 worker FIFO / 去重 / 失败不断链 / 漏票静默 / 租约 0≤age<600000 / 未来 / 600000 / NaN / 对账 / 水位 / 500 keyset / upsert ignore / 200k / count_head / 500 UTF-16 / Clock / 并发 | 逻辑 PASS（FakeDb）；**wire B1** | fixtures 13 同步场景 + serial 6 + 独立探针（count null/0、599999ms、ISO 偏移、sparse、legacy 日期 N2、split N1）；真实线程测试证明单飞与 FIFO；`wait_idle`；租约边界严格 `<`；200k guard 1204 calls；错误截断；无 Date.now。生产 upsert wire 缺陷 B1。 |
| `_ensureSweep` | PASS（按 JS 基线）；spec 文字需改 | sweep 前于业务、`< bootAt` 严格、只跑一次、查询错忽略不重置（fixture + oracle + 探针）；N5/N11。 |
| W2 子集收口单一实现 | PASS | `w2/case_collection_subset.rs` 删除；W2 创建 case 通道调 `w4::service::get_detail_compat`；W2 fixtures 263 + W4 recorder all check 全过；`grep case_collection w2/` 0 命中。 |
| DIV-M6-001 删除边界 | PASS | 删除对象仅 `case_collections`/成员（自持副本）；cascade 仅 `case_ticks`/`case_events`；不删 `experiments`、不动 `wss_price_ticks`/`wss_events`；单测断言无 count_head/experiment DELETE；spec §6.2 明确允许。 |
| FakeDb / 查询形状 | PASS（FakeDb 边界 N14） | 所有 W4 查询表/列/过滤顺序/limit/single/count/upsert 选项与 fixtures 逐项一致；FakeDb 真实内存执行 filter/order/slice/projection/cascade；wire 层另见 B1。 |
| 源码质量 / 并发 / 兜底 | 见 N | 无禁用项/无新 panic/无 `Date.now`；锁 poison 恢复；worker 生命周期 Drop join；`ensure_sweep` 非原子 N11；spawn 失败内联 N12；无假成功/stub：所有路由走真实 service+repo；错误均真实透传（除 JS 既有 quirk 如实复刻）。 |
| 零真实 DB/网络 / 红线 | PASS | 测试 FakeDb + loopback；无 182；无删实验；无 setExperimentId；无新依赖；spec `_ensureSweep` 文字与 JS 差已登记 N5。 |

## 7. 需修复 / 复验清单

1. **W4-B1（必改）**：`db_http.rs::build_request` 接线 `on_conflict`（`call.on_conflict`，缺省 `id` 保 W2）、`Prefer: resolution=ignore-duplicates`（`ignore_duplicates==true`）、数组 body 的 `columns="..."`（insert 与 upsert）；mutation body 切 `jsjson::stringify`（并修 W3-B1）。补 `w4_unit` `build_request` 精确 URL/Prefer/body 断言 + 二进制/假 PostgREST curl 抓包回归。
2. **W4-B2（裁定/修复）**：`localeCompare` 排序差异——Lead 登记 W4 DIV（接受确定性 UTF-16 序并改 spec 注记，或要求实现匹配排序）；补混合标签排序 fixture（收录裁定后的顺序）。
3. **跟随 W3 修复回归**：B2（`body.rs` 保留 Infinity）、B3（捕获段严格 `decodeURIComponent` + `Failed to decode param` 500 零 DB）、B4（ToPrimitive TypeError 500 零 DB）在 W4 tag/sync/route 上补 fixtures（`%ZZ`、`1e400` description/tag/note、`{"toString":1}` description/note/tokenAddress/tags）。
4. **非阻塞收口建议**：N1/N2/N3 DIV 说明 + jsOnly/反证 fixture；N5 spec erratum；N6 schema 文档；N7 recorder 守卫加 case-collections 路由 + HTTP 请求后显式 drain；N8 补 gang/500 边界/排序 fixture 并修正 bad-tags 命名；N9 PM sync；N10 CLI case-sync 归属裁定；N11 CAS；N15 wire/边界测试。

复验需在隔离快照重跑：`cargo test -p richer-web --offline`（W1 324 / W2 263 / W3 333 / W4 245 + 新增）、`RUSTFLAGS=-D warnings`、workspace check、recorder `--check --slice all` / `--w2/--w3/--w4-oracle`、本文独立 HTTP/服务/wire/loopback 探针。

## 8. 验收边界与留痕

- **W5–W8 待实现**：W4 dispatch 已挂载；W2/W3 server 回归 404 断言改用 `/api/executors`、`/api/wallets`；`/api/experiment/:id/metrics`（DIV-M6-004）与 W5–W8 路径保持 404 `{success:false,error:'Not found'}`；页面 `/case-collections` 由 W1 pages fixture + 二进制 loopback 200 覆盖。
- **CLI/OQ-7**：`CaseSyncRunner` 已抽离可复用；`richer-cli case-sync` 未接线（§13 标可选，OQ-7 汇总口径待 Lead/PM 对齐）；按 W4 边界记 N10，不阻断。
- **DIV**：本提交未新增 W4 专属 DIV；W4-B1/共享 B2/B3/B4 为 parity 缺陷（不应豁免）；W4-B2（localeCompare）、N1（孤立代理项）、N2（legacy 日期）、N3（`__proto__`）需 Lead 按既有 `DIV-M1-T3-001`/`DIV-M2-001`/`DIV-M3-002`/`DIV-M3-001`/`DIV-M3-WALLET-003` 先例登记或裁定；N5 为 spec 文字勘误。
- **红线**：未触碰实验删除/`setExperimentId`/RLS service key/DDL 先于重启；无新 DDL、无新外部依赖、无真实 DB/外网调用；W4 删除仅集合自持副本表（spec 允许）。
- **PM 台账**：快照 `README.md`/`ledger.json`/`fixture-index.json` 未同步 W4（PM sync 待办，N9）；本报告判 **FAIL**，待 W4-B1 修复（及 B2 裁定）后复验再标 PASS。

---

### 附：独立验证产物路径（仅 /tmp，不随仓库提交）

- 隔离快照：`/tmp/qa-m6-w4`（`/private/tmp/qa-m6-w4`）；Rust target：`/tmp/qa-m6-w4-target`
- 隔离录制 clone：`/private/tmp/qa-m6w4-rec`
- 日志：`/tmp/qa-m6-w4-test.log`、`/tmp/qa-m6w4-warnings.log`、`/tmp/qa-m6w4-workspace-check.log`、`/tmp/qa-m6w4-workspace-test2.log`（干净 workspace 回归，EXIT=0）、`/tmp/qa-m6w4-workspace-test.log`（首轮含探针 env 未设失败，仅探针噪声）、`/tmp/qa-m6w4-rec-check.log`、`/tmp/qa-m6w4-build.log`
- 独立探针：`/private/tmp/qa-m6w4-probes/`
  - HTTP：`gen_http_probe.cjs`、`http_js_job.json`、`http_rust_spec.json`、`http_js_out.json`、`http_rust_out.json`（46 cases）
  - 服务：`gen_svc_probe.cjs`、`svc_defs.json`、`svc_js_job.json`、`svc_js_out.json`、`svc_rust_out.json`（50 cases）
  - wire：`js_wire_w4.cjs`、`js_wire_w4.json`；Rust 输出见快照 `examples/qa_w4_wire.rs`
  - 二进制 loopback：`loopback_binary.cjs`、`loopback_binary_out.json`
- 临时 Rust 探针（未进仓库；跑完已从快照移到 `/private/tmp/qa-m6w4-probes/rust_probe_files/`，`examples/qa_w4_wire.rs` 留在快照）：`qa_w4_extra_probe.rs`、`qa_w4_svc_probe.rs`
