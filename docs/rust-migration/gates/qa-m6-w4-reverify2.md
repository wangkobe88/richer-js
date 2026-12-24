# QA 独立复验报告（第 2 轮）：M6 `richer-web` W4 切片（B1/B4/B5 修复后）

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：main commit `84bd7fb86`（含 `bbbcb234d` W4 checked ToPrimitive、`73d30e5bf` W3 B5/B6、`7e07418c7` W5 修复、`4e65d1732` W2 checked 残余、W6 合并；已核对各修复提交均为 `84bd7fb86` 祖先）
- 前次报告：`docs/rust-migration/gates/qa-m6-w4-reverify.md`（未闭合项：W4-B4 ToPrimitive、继承 W3-B5；W4-B1/W4-B2 已闭合）
- 方法：`git archive 84bd7fb86` 导出隔离快照 `/private/tmp/qa-m6-w4-r2b`；`CARGO_TARGET_DIR=/private/tmp/qa-m6-w4-r2b-target CARGO_BUILD_JOBS=2`；隔离 clone `/private/tmp/qa-m6-w4-rec-r2b`（checkout `84bd7fb86`，`node_modules` 软链只读引用 `/private/tmp/qa-w5-deps/node_modules`，`@supabase/supabase-js@2.93.3`）；自写独立探针 `/private/tmp/qa-m6-w4-r2b-probes/`（真实二进制 + 状态回显假 PostgREST、真实 JS `CaseCollectionService` 调用顺序探针、强转矩阵、supabase-js wire、FakeDb 探针）。未连真实 Supabase/外网；未改 main 业务代码/spec/fixtures；未 commit。

## 结论摘要

**W4 切片：PASS。** 前次未闭合项全部闭合；W4-B1 / DIV-M6-010（W4-B2）回归保持通过；W3 B5/B6 与 W5 合并未引入 W4 新阻断（仅剩非阻塞项）。

| 项目 | 结果 | 摘要 |
|---|---|---|
| **W4-B4 ToPrimitive（前次未闭合）** | **PASS（闭合）** | 4 组反例在真实二进制上全部返回 500 `Cannot convert object to primitive value`，零/前置 DB 与真实 JS 调用顺序一致，不写成员/集合；独立 JS 服务探针逐条对齐。 |
| **W3-B5 在 W4（继承项）** | **PASS（闭合）** | `description`/`note`/`tags` 标记对象 → `"[object Object]"`（不再 `"Infinity"`）；`1e400` → `"Infinity"`/`"-Infinity"` 保持 JS 语义；普通 marker 形状对象在 DB/响应中逐字保留（不再丢键/null）。 |
| W4-B1 wire / 二进制 | PASS | 真实 supabase-js 抓包 vs `build_request` 11/12 场景逐字节一致（唯一差异为已知非 W4 合成无 options upsert）；真实二进制 loopback 18/18 断言过。 |
| W4-B2 / DIV-M6-010 | PASS | 登记 accepted-lead、spec §6.2 注记、UTF-16 单测（`w4_unit`）仍通过；W4 排序无冲突 fixture。 |
| `cargo test -p richer-web --offline` | PASS | W1–W6 共 **134** 测试函数全过；0 failed。fixtures：W1 324 / W2 282 / W3 505 / **W4 264**（114+144+6）/ W5 223 / W6 78。 |
| `RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline` | PASS | 0 warning，EXIT=0（移除临时探针后重跑）。 |
| Recorder `--check --slice all` | PASS | 隔离 clone 复跑：W1 324 / W2 282 / W3 505 / W4 264 / W5 223 / W6 78 全部 `ok:true`。 |
| 静态纪律 / 零真实 DB 网络 | PASS | `richer-web/src` 禁用项 0 命中；无宿主路径泄漏；无 `Cargo.toml`/`Cargo.lock` 改动（相对 `6640a0a2d`）；测试仅 FakeDb + 127.0.0.1 loopback。 |
| 前次共享层 B2/B3 | PASS（保持） | `1e400` description → `"Infinity"`；4 条畸形 percent → 500 `Failed to decode param` 零 DB；`%63%31` 正常解码。 |
| W3 B5/B6/W5 合并影响 | PASS | 未发现 W4 新阻断（W4 264 fixtures + 独立探针 + 协调顺序核对）。 |

---

## 1. W4-B4 ToPrimitive 复验（前次 4 组反例 + 调用顺序）

探针：`r2b_api_echo_probe.cjs`（真实 `richer-web` 二进制 + 127.0.0.1 假 PostgREST，逐请求记录 DB 调用与状态）、`b2b3b4b5_w4_probe.cjs`、`js_b4_order_probe.cjs`（真实 JS `CaseCollectionService` + 记录式 fake client，测 JS 基线调用序列）。

### 1.1 响应与 DB 行为（真实二进制）

| 反例（JSON body） | JS 基线 | Rust `84bd7fb86` | DB 调用（Rust / JS 序列一致） |
|---|---|---|---|
| create `description:{"toString":1}` | 500 `Cannot convert object to primitive value` | **500 同文** | 0 / 0 |
| update `description:{"toString":1}` | 500 同文 | **500 同文** | 0 / 0 |
| addToken `note:{"toString":1}` | 500 同文（先读集合、事件、重复检查，不 insert） | **500 同文** | 3 读（case_collections select → wss_events select → case_collection_tokens select），**无写入**；同 JS |
| addToken `note:{"toString":1}, tags:["a"]` | 500 同文（标签 upsert 在 note 强转前，不 insert 成员） | **500 同文** | 集合 select → wss_events select → **case_token_tags upsert**（`onConflict=token_address,tag, ignoreDuplicates=true`）→ 成员 select；**无成员 insert**；同 JS |
| addToken `tokenAddress:{"toString":1}` | 500 同文 | **500 同文** | 0 / 0（sweep 后） |
| addToken `tags:{"toString":1}` | 500 同文 | **500 同文** | 0 / 0（sweep 后） |
| addToken `tags:["ok",{"toString":1}]` | 400 `tag 必填（字符串）` | **400 同文** | 0 / 0 |
| updateTokenNote `note:{"toString":1}` | 500 同文 | **500 同文** | 0 / 0 |
| 控制：`description:{"valueOf":1}` | `"[object Object]"` | **201 `"[object Object]"`** | 1 insert，body `description:"[object Object]"` |
| 控制：`description:{"toString":null}` / `{"toString":"x"}` | 500 TypeError | **500 同文** | 0 |

- JS 调用顺序独立实测（`js_b4_order_probe.cjs`，真实 JS 服务 + fake client）：addToken note 抛错前为 sweep（一次性）+ `case_collections` select + `wss_events` select +（有 tags 时 `case_token_tags` upsert）+ `case_collection_tokens` select；无 member insert。Rust 二进制抓包逐项一致。
- 强转矩阵探针 `r2b_coercion_probe.cjs`（真实二进制 vs 真实 JS 纯函数）：description 17 例（`123.5`/`1e21`/`-0`/true/false/null/`[]`/`[1,2]`/`[null,2]`/`valueOf`/`toString:null`/`toString:"x"`/`toString:1`/marker 两种/`1e400`/`-1e400`）、tokenAddress 10 例、tag 14 例、tags 13 例，**0 fail**。

## 2. W3-B5 标记隔离在 W4 路由复验

探针：`r2b_api_echo_probe.cjs`（状态回显假 PostgREST；wss_events `payload` 内含 `{"$jsNonFiniteNumber":"Infinity","$jsUndefined":true,"nested":{...}}`）。

| 场景 | JS 语义 | Rust `84bd7fb86`（响应 + DB 体） |
|---|---|---|
| create/update `description:{"$jsNonFiniteNumber":"Infinity"}` | `"[object Object]"` | **201/200，响应 `"[object Object]"`，DB insert/PATCH body `description:"[object Object]"`** |
| create `description:{"$jsUndefined":true}` | `"[object Object]"` | **201，响应与 DB body 均 `"[object Object]"`** |
| addToken `note:{"$jsNonFiniteNumber":"Infinity"}` / `{"$jsUndefined":true}` | `"[object Object]"` | **201，响应 `note:"[object Object]"`，DB insert body 同** |
| updateTokenNote `note:{"$jsNonFiniteNumber":"Infinity"}` | `"[object Object]"` | **200，响应与 PATCH body 均 `"[object Object]"`** |
| addToken `tags:{"$jsNonFiniteNumber":"Infinity"}` | `["[object Object]"]` | **201，tags upsert body `[{"token_address":"…","tag":"[object Object]"}]`** |
| addToken `tags:{"$jsUndefined":true}` | `["[object Object]"]` | 同上（强转同 JS） |
| addToken `tokenAddress:{"$jsNonFiniteNumber":"Infinity"}` | 400 `tokenAddress 形状非法…: [object Object]` | **400 同文** |
| POST tag `tag:{"$jsNonFiniteNumber":"Infinity"}` / `{"$jsUndefined":true}` | 400 `tag 必填（字符串）` | **400 同文** |
| create `description:1e400` / `-1e400`（真 Infinity） | `"Infinity"` / `"-Infinity"` | **201 响应与 DB body `"Infinity"` / `"-Infinity"`** |
| addToken `note:1e400` | `"Infinity"` | **201 响应与 DB body `note:"Infinity"`** |
| create `name:{"$jsNonFiniteNumber":"Infinity"}` | 400 `name 必填（非空字符串）` | **400 同文** |
| **普通 marker 形状对象保留**：GET list 返回 DB 行 `description:{"$jsNonFiniteNumber":"Infinity"}` | 原样对象 | **200 响应原样 `{"$jsNonFiniteNumber":"Infinity"}`**（未改写 `"Infinity"`、未丢键、未 null） |
| **普通 marker 形状对象保留**：DB 行 `token_meta.payload` 含 `$jsNonFiniteNumber`/`$jsUndefined`/嵌套 | 原样对象 | **DB insert body `token_meta.payload` 逐字保留对象；201 响应 `token_meta.payload` 同** |
| 单元/契约测试 | — | `w4_unit::b5_w4_value_entry_keeps_marker_shaped_objects` 通过；`w4_parity` 显式断言 `w4-http-list-marker-row/-undef-row`、`w4-http-create-desc-marker-*`、`w4-http-add-token-note-marker` 等通过 |

## 3. W4-B1 / DIV-M6-010 回归

- **supabase-js wire**：重新抓真实 `@supabase/supabase-js@2.93.3` 12 场景，Rust `db_http::build_request` 比对：11/12 逐字节一致（tags 单/数组、ticks 18 列、events、experiments select single、数值文本等）；唯一差异仍为非 W4 合成 `upsert` 无 options（JS 不发 `on_conflict`，Rust 缺省 `on_conflict=id`；当前 W2/W4 实际调用均显式匹配）。
- **真实二进制 loopback**：`binary_loopback.cjs` + `verify_loopback.cjs`：tags 单/数组（`on_conflict=token_address%2Ctag`、`resolution=ignore-duplicates`、数组 `columns=`）、ticks（`on_conflict=collection_id%2Ctx_hash%2Clog_index` + 18 列 `columns=`）、events（`columns=`、无 Prefer）、member insert、同步收尾——**18/18 断言通过**（19 条 DB 请求，10 条 mutation）。
- **FakeDb/调用点**：`qa_w4_fakedb_r2`（临时 example，已移出快照）`PART_A_OK`/`PART_B_OK`；upsert ignore/merge、多列/NULL 语义、W4 调用点选项与 body 键序保持。
- **DIV-M6-010**：`divergence.json` 登记 accepted-lead；spec §6.2 排序注记在位；`w4_unit::w4_tag_sort_mixed_utf16_code_units_div_m6_010` 通过（`listTags`/`getCollectionTags` UTF-16 码元序）；W4 fixtures 无混合平手排序期望冲突（含 `中文` 的 fixture 为单标签 tag-find，无排序）。
- W4-B1 相关源码/`db_http.rs` 相对 `6640a0a2d` 无回归改动（`db_http.rs` diff 为空；`repo.rs` 仅移除 B5 标记处理）。

## 4. 全量回归与合并影响

- `cargo test -p richer-web --offline`：**134 passed / 0 failed**（`/private/tmp/qa-m6-w4-r2b-test.log`）：
  - parity 4（W1 324）、w1_json_oracle 3、w1_server 3、w1_unit 22；
  - w2_parity 2（282）、w2_server 3、w2_unit 21；
  - w3_parity 3（505）、w3_server 3、w3_unit 16；
  - **w4_parity 3（264 = HTTP 114 + service 144 + sync 6）、w4_server 2、w4_unit 21**；
  - w5_parity 2（223）、w5_server 2、w5_unit 8；
  - w6_parity 2（78）、w6_server 2、w6_unit 12。
- `RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline`：EXIT=0，0 warning（`/private/tmp/qa-m6-w4-r2b-warnings.log`）。
- Recorder `--check --slice all`（隔离 clone）：W1 324 / W2 282 / W3 505 / W4 264 / W5 223 / W6 78 全部 `ok:true`（`/private/tmp/qa-m6-w4-r2b-rec-check.log`）。
- 静态纪律：`richer-web/src` 对 `.unwrap()/.expect(/panic!/unreachable!/todo!/unimplemented!/SystemTime/UNIX_EPOCH/Date::now/.round()/unsafe/dbg!/assert!` **0 命中**；无宿主路径；无 Cargo 清单改动；测试仅 loopback + FakeDb。
- **W3 B5/B6 + W5 合并是否引入 W4 新阻断**：否。
  - W3 B5（JsVal body model）已按 §2 验证；重复 JSON 键按 JS 语义 last-wins 保留首槽（`body.rs` 核对）；W4 null/array body fixtures 通过。
  - W3 B6 仅 W2 `POST /api/experiments` `validatePack` 路径；W4 无 validatePack；W2 fixtures 282 全过。
  - W5 修复仅改 `app.rs`（W4 dispatch 仍最先于 W5/W6/pages）、`pages.rs` 与 `w5/*`；W4 路由优先级/404/页面未受影响（W1–W6 测试与 W4 264 fixtures、echo 探针通过）。
  - W5/W6 共用 `FakeDb` 新增 `synthetic` 响应（W6 guard-order），W4 语义未改（FakeDb 探针通过）。
  - 前次已闭合的共享 B2/B3 在 W4 上仍通过（`1e400` → `"Infinity"`；4 条畸形 percent → 500 同文零 DB）。

## 5. 非阻塞项现状（仅记录）

1. **B4 测试载体**：W4 新增 B4 用例为 `w4_unit::w4_b4_to_primitive_errors_500_zero_writes`（含纯函数与路由顺序/零写断言），未新增 W4 recorder JSON fixture（`case_routes_http.json`/`case_service_fake_db.json` 无 `Cannot convert` 用例；B5 有 12 HTTP + 7 service 新 case）。现有单测/探针覆盖充分，建议后续补 fixture 锁定。
2. **N1**：`DIV-M6-011` accepted-lead 仍在；spec 中仍无对应注记（DIV 摘要称「spec §6.1/§6.2 注记」未落地）。
3. **N2/N3/N4**：legacy 非 ISO 日期、`__proto__` 成员地址、syncStatus 数字键序仍按原口径（未变）。
4. **N7**：recorder `assertBaselineClean` 路径表仍无 `src/web/routes/case-collections.routes.js`。
5. **N8**：W4 fixtures 由 245 → 264（B5/1e400 覆盖增加）；`platform='gang'` 历史、500 行翻页边界等仍未单列。
6. **N9**：PM `README.md`/`ledger.json`/`fixture-index.json` 仍写「W3 QA 进行中、W4–W8 pending」（未同步 W4/W5/W6 与通过状态）。
7. **N10**：`richer-cli case-sync` 仍未接线（OQ-7 归属待裁）。
8. **N11**：`ensure_sweep` 仍 `load`→`store` 非 CAS（无功能损坏）。
9. **N12/N13/N14**：`boot_at` epoch 兜底、spawn 内联兜底、Drop join、`case_ticks.token_address` 用归一化 `addr`、FakeDb 边界（无 schema/唯一约束/默认值仿真，`js_eq` 类型语义近似）仍存在。
10. **W4-B1 注记**：`Query::upsert` 无 options 缺省 `on_conflict=id` 与 supabase-js 不发 `on_conflict` 仍不同（W2/W4 实际调用匹配，非阻断）。

## 6. 未决项

- W4 无阻塞未决项。仅上述非阻塞项（B4 fixture 补充、N1 spec 注记、N7/N8/N9/N10/N11/N12/N13/N14 与 W4-B1 缺省注记）建议随 PM/Gate 6 收口。
- 本轮判定：**W4 PASS**（提交 `84bd7fb86`）。

---

### 附：独立验证产物（仅 `/private/tmp`）

- 快照 `/private/tmp/qa-m6-w4-r2b`；target `/private/tmp/qa-m6-w4-r2b-target`；recorder clone `/private/tmp/qa-m6-w4-rec-r2b`
- 日志：`/private/tmp/qa-m6-w4-r2b-test.log`、`-warnings.log`、`-rec-check.log`
- 探针 `/private/tmp/qa-m6-w4-r2b-probes/`：
  - `r2b_api_echo_probe.cjs` / `r2b_api_echo_out.json`（B4/B5 回显 + DB 调用）
  - `b2b3b4b5_w4_probe.cjs` / `b2b3b4b5_run.log`（B2/B3/B4/B5 边界）
  - `r2b_coercion_probe.cjs` / `coercion_run.log`（强转矩阵，0 fail）
  - `js_b4_order_probe.cjs`（真实 JS 服务调用顺序）
  - `js_wire_capture.cjs` / `compare_wire2.cjs` / `rust_wire_out.json`（supabase-js wire）
  - `binary_loopback.cjs` / `verify_loopback.cjs` / `binary_loopback_out.json`（W4-B1 真实二进制，18/18）
  - `rust_examples/` 临时 Rust 探针（已移出快照）
