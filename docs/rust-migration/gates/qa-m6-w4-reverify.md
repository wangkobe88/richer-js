# QA 独立复验报告：M6 `richer-web` W4-B1 修复后复验

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：main commit `6640a0a2d98813a4293d374ee366785c0aec97ec`（合并 `1b9450227` W4-B1 修复 + `ab59c4a87` DIV-M6-011 登记；已核对 `git rev-list --parents` 合并关系）
- 前次报告：`docs/rust-migration/gates/qa-m6-w4-verification.md`（W4-B1/W4-B2/非阻塞项）、`docs/rust-migration/gates/qa-m6-w3-verification.md` §8.4（W3 B5/B6 共享层在修项）
- 规格：`docs/rust-migration/specs/richer-web/web-server-core.md`（含 `1b9450227` 的 §6.2 wire 注记/DIV-M6-010 注记/N5 erratum/N6 schema 补记）
- 方法：`git archive 6640a0a2d` 导出隔离快照 `/private/tmp/qa-m6-w4-r2`；`CARGO_TARGET_DIR=/private/tmp/qa-m6-w4-r2-target CARGO_BUILD_JOBS=2`；隔离 clone `/private/tmp/qa-m6-w4-rec-r2`（checkout `6640a0a2d`，`node_modules` 软链只读引用 `/private/tmp/rm-w5/node_modules`，`@supabase/supabase-js@2.93.3` / `@supabase/postgrest-js@2.93.3`）；自写独立探针（`/private/tmp/qa-m6-w4-r2-probes/`）：真实 supabase-js 抓包、Rust `build_request` 探针、真实 `richer-web` 二进制 + 127.0.0.1 假 PostgREST 抓包、FakeDb 语义/调用点探针、共享层 B2/B3/B4/B5 边界探针。未连真实 Supabase/外网；未改动 main 业务代码/spec/fixtures；未 commit。

## 结论摘要

**W4-B1：闭合（PASS）。** supabase-js 抓包、`db_http::build_request` 探针、真实二进制 loopback 抓包、FakeDb 语义与调用点探针四方一致：`on_conflict`（tags `token_address,tag`、ticks `collection_id,tx_hash,log_index`、默认 `id`）、`Prefer: resolution=ignore-duplicates/merge-duplicates`、数组 body `columns=`（首现序并集、`"`/`,` 编码）、`case_events` 无 `on_conflict`/无 `Prefer`、mutation 数值文本（`0.000001` 等）全部与真实 supabase-js 逐字节一致。

**W4-B2：闭合。** `DIV-M6-010` 已登记（accepted-lead）、spec §6.2 已加注记、`w4_unit` 新增 UTF-16 码元序混合标签单测（同时锁 `listTags` 与 `getCollectionTags`）；现有 W4 parity fixtures 无与之冲突的混合排序期望。

**W4 切片 PASS：暂不 PASS（FAIL，仅剩继承层/未落地项）。** W4 自有阻断项 W4-B1/B2 已闭合；但前次 W4 报告列为「继承阻断项（随 W3 修复回归 W4）」的 **W3-B4 ToPrimitive TypeError 在 W4 路由仍未落地**：`w4/service.rs` 仍用未检查的 `or_default_trimmed`/`js::to_string_js`，真实二进制探针显示 `create/update description`、`addToken/updateTokenNote note`、`addToken tokenAddress`、`addToken tags` 传 `{"toString":1}` 时 JS 应为 500 `Cannot convert object to primitive value`（零/前置 DB），Rust 返回 201/200/400 并写库/放行。另按任务口径，**W3-B5**（`$jsNonFiniteNumber` 标记碰撞）在 W4 路由可复现（`description`/`note`/`tags` 对象被强转为 `"Infinity"` 而非 `"[object Object]"`），记为继承项、不计 W4 新阻断，但需 W3 修复后回归 W4；**W3-B6** 仅 W2 `validatePack` 路径，W4 路由不受影响。若 Lead 将 W4-B4 同样归入共享层 W3 修复范围并与 B5 一并回归 W4，则 W4 自身已可判 PASS（仅剩非阻塞项）；按当前合并态与 round1 验收清单（B4 应随 W3 修复回归 W4），切片整体暂不标 PASS。

| 项目 | 结果 | 摘要 |
|---|---|---|
| `cargo test -p richer-web --offline` | PASS | 99 测试函数全过（W1 324 / W2 263 / W3 333 / W4 245 fixtures；W4 unit 19 = 原 16 + 3 新增）；0 failed（`/private/tmp/qa-m6-w4-r2-test2.log`）。 |
| `RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline` | PASS | 0 warning，EXIT=0（移除临时探针后重跑；`/private/tmp/qa-m6-w4-r2-warnings.log`）。 |
| 静态纪律 / 零真实 DB 网络 | PASS | `src/`（含 W4 与改动文件）禁用项 0 命中；无宿主路径泄漏；无 `Cargo.toml`/`Cargo.lock` 改动；测试仅 FakeDb + 127.0.0.1 loopback。 |
| Recorder `--check --slice all` | PASS | 隔离 clone 复跑：W1 324 / W2 263 / W3 333 / W4 245 全部 `ok:true`（`/private/tmp/qa-m6-w4-r2-rec-check.log`）。 |
| **W4-B1 独立 wire 验证** | **PASS** | supabase-js 12 场景抓包 vs Rust `build_request`：11 场景 0 diff（全部 W4 + W2 experiments）；1 合成场景 `upsert_no_options` 已知差异（见非阻塞注记）。 |
| **W4-B1 真实二进制 loopback** | **PASS** | 真实 curl 抓包 19 请求、10 mutation；tags 单/数组、ticks 18 列、events、member insert、sync 完成断言 18/18 通过。 |
| **W4-B1 FakeDb 语义/调用点** | **PASS** | ignore/merge、多列冲突序无关、批内重复、NULL DISTINCT、默认 id merge、representation；W4 四个 upsert/insert 调用点参数与 body 键序正确（调用数 17）。 |
| **DIV-M6-010 / W4-B2** | **PASS** | divergence 登记 accepted-lead；spec §6.2 注记；UTF-16 单测锁定；无冲突 fixture。 |
| 共享层 B2/B3 在 W4 路由 | PASS | 二进制探针：`1e400` description → `"Infinity"` 同 JS；4 条畸形 percent 500 `Failed to decode param` 零 DB 同 JS。 |
| **共享层 B4 在 W4 路由** | **FAIL（未闭合）** | 4 组 ToPrimitive TypeError 未复刻（详 §4.1）；round1 要求随 W3 修复回归 W4。 |
| 共享层 B5/B6 在 W4 路由 | 继承项 | B5 标记碰撞在 W4 `description`/`note`/`tags` 对象可复现（`"Infinity"` vs `"[object Object]"`）；B6 不涉及 W4。 |
| Fixture 完整性 | PASS | W4 三文件 245 cases（102+137+6）、unique 245；sha256 与前次一致：`case_routes_http.json ee0352ca…`、`case_service_fake_db.json e57e92ae…`、`case_sync_serial.json b86c12a7…`。 |
| 其余非阻塞项 | 部分 | N5/N6 已修；N1 已登记 DIV-M6-011（但 spec 注记缺失）；N2/N3/N4/N7/N8/N9/N10/N11/N12/N13/N14 仍存在（非阻塞）。 |

---

## 1. W4-B1 独立验证证据

### 1.1 真实 supabase-js 抓包 vs Rust `build_request`

探针：`/private/tmp/qa-m6-w4-r2-probes/js_wire_capture.cjs`（本地 HTTP server 捕获真实 `@supabase/supabase-js@2.93.3` 发出的 method/url/headers/body）→ `js_wire_capture.json`；Rust 探针 `rust_examples/qa_w4_wire_r2.rs`（临时 example，已移出快照）→ `rust_wire_out.json`；比对脚本 `compare_wire2.cjs`。

- 11/12 场景逐项一致（method、path+query、`Prefer`、`content-type`、`content-profile`、`Accept`、body 原字节）：

| 场景 | supabase-js / Rust 一致 wire |
|---|---|
| tags 单对象 upsert | `POST /rest/v1/case_token_tags?on_conflict=token_address%2Ctag`；`Prefer: resolution=ignore-duplicates`；body `{"token_address":"0x111…","tag":"x"}` |
| tags 数组 upsert | `…?on_conflict=token_address%2Ctag&columns=%22token_address%22%2C%22tag%22`；ignore；body 数组键序 `token_address,tag` |
| ticks 数组 upsert | `…?on_conflict=collection_id%2Ctx_hash%2Clog_index&columns=%22source_tick_id%22%2C%22collection_id%22%2C…%2C%22quote_token%22`（18 列，首现序）；ignore；body 18 键同 JS mapper 序 |
| case_events 数组 insert | `…?columns=%22source_event_id%22%2C%22collection_id%22%2C%22token_address%22%2C%22kind%22%2C%22platform%22%2C%22payload%22%2C%22block_time%22`；无 `Prefer`；无 `on_conflict` |
| experiments upsert select single | `…?on_conflict=id&select=*`；`Prefer: resolution=merge-duplicates, return=representation`；`Accept: application/vnd.pgrst.object+json`；body `{"id":"x","a":0.000001}` |
| update numbers | `PATCH /rest/v1/some_table?id=eq.x`；body `{"a":0.000001,"b":1e-7,"c":2,"d":0,"e":1e+21,"f":0.30000000000000004}`（与 `JSON.stringify` 逐字节一致） |
| columns 并集（混合键序） | `[{b,a},{a,c}]` → `columns=%22b%22%2C%22a%22%2C%22c%22`，首现序去重；helper 另证 `{"zz","aa","mm"}` 保持插入序（`preserve_order` 生效） |
| 单对象 insert / 空数组 / 空对象数组 / ignore=false | 全部 0 diff（空数组与空对象数组均不产 `columns=`，同 supabase-js `columns.length>0` 判定） |

- 唯一差异（**非 W4**）：合成场景 `some_table.upsert({id,a})` 无 options —— supabase-js 不发 `on_conflict` 参数，Rust `Query::upsert` 缺省发 `on_conflict=id`。W4 全部 upsert 显式传 `on_conflict`；W2 `w2/experiments.rs:68` 对应的 JS 调用 `ExperimentFactory.js:90` 显式传 `{onConflict:'id', ignoreDuplicates:false}`，所以真实 W2/W4 wire 均一致。仅建议后续把 W2 调用点改为显式 `upsert_conflict(..., "id", false)`，避免未来 `.upsert(row)` 无 options 调用点误用缺省（非阻塞）。

### 1.2 真实 `richer-web` 二进制 + 127.0.0.1 假 PostgREST

探针：`/private/tmp/qa-m6-w4-r2-probes/binary_loopback.cjs`（假 PostgREST 捕获真实 curl 报文；`verify_loopback.cjs` 断言）。流程：`POST /api/case-collections/tokens/{A1}/tags {"tag":"x"}` → 200；`POST /api/case-collections/c1/tokens {"tokenAddress":A1,"note":" n ","tags":[" a ","b","a"]}` → 201；等后台同步 PATCH `sync_state=synced`。

- 捕获 19 条 DB 请求，其中 10 条 mutation；逐项断言 18/18 通过：
  - `POST /rest/v1/case_token_tags?on_conflict=token_address%2Ctag`，`prefer: resolution=ignore-duplicates`，body `{"token_address":"0x111…","tag":"x"}`，`content-profile: public`，`content-type: application/json`，`apikey`/`authorization` 正确。
  - 标签数组：`POST /rest/v1/case_token_tags?on_conflict=token_address%2Ctag&columns=%22token_address%22%2C%22tag%22`，ignore，body `[{"token_address":"…","tag":"a"},{"token_address":"…","tag":"b"}]`。
  - ticks：`POST /rest/v1/case_ticks?on_conflict=collection_id%2Ctx_hash%2Clog_index&columns=%22source_tick_id%22…%22quote_token%22`（18 列完整编码），ignore，body 首键序 `source_tick_id,collection_id,token_address,tx_hash,log_index,…`。
  - events：`POST /rest/v1/case_events?columns=%22source_event_id%22%2C%22collection_id%22%2C%22token_address%22%2C%22kind%22%2C%22platform%22%2C%22payload%22%2C%22block_time%22`，**无 Prefer**，body 与 JS 同序。
  - member insert `.select().single()`：`prefer: return=representation` + `Accept: application/vnd.pgrst.object+json`；同步收尾 PATCH 含 `"tick_count":1,"event_count":1`。
- 结果：W4-B1 的 tags 单/数组、ticks、events 四条生产 wire 在真实二进制上确认修复（修复前为 `on_conflict=id` / `merge-duplicates` / 无 `columns=`）。

### 1.3 W4 调用点与 FakeDb 语义

- 调用点源码核对（`rust/crates/richer-web/src/w4/{service,sync}.rs`）：W4 仅 3 处 upsert，全部走 `Query::upsert_conflict` 且参数正确：
  - `service.rs:645` addToken tags 数组：`"token_address,tag", true`；
  - `service.rs:842` addTokenTag 单对象：`"token_address,tag", true`；
  - `sync.rs:653` ticks 数组：`"collection_id,tx_hash,log_index", true`；
  - `sync.rs:582` case_events：`Query::insert`（`on_conflict=None`，无 options）；其余 insert/update/delete 无 upsert 选项。
- 独立 FakeDb 探针 `rust_examples/qa_w4_fakedb_r2.rs`（临时 example，已移出快照）PASS：
  - ignore-duplicates 按冲突列匹配（`token_address,tag` 无 `id` 列正常工作；列序 `tag,token_address` 等价）；批内重复只插首行；不覆写原行；
  - merge-upsert 多列冲突列就地合并（保留未提供列）且不重复；默认 `id` target 合并（`experiments` baseline）；新行插入；
  - `log_index=null` 冲突键不匹配（Postgres `UNIQUE NULLS DISTINCT` 同语义）；
  - 3 列冲突 target ignore + 新增；
  - 调用点实测 DbCall：addTokenTag `on_conflict=Some("token_address,tag")/ignore=Some(true)`；addToken tag upsert 同（数组）；member insert/events insert `on_conflict=None/ignore=None`；ticks upsert `Some("collection_id,tx_hash,log_index")/Some(true)` 且 body 首行键序 18 键与 JS 一致；Sync 收尾 `synced`、tick/event count=1。
- FakeDb 边界（非阻塞，延续 N14）：不强制 schema 唯一约束/默认值；冲突比较用 `js_eq` 而非 Postgres 类型/排序规则；无 `on_conflict` 时默认按 `id`（与 W2/W4 实际 JS 调用一致，但与 supabase-js 无 options 不发 `on_conflict` 不同，见 §1.1 注记）；`.select()` 缺省不返回行（同 supabase-js `data:null`）。
- 修复范围核对：`git diff c9cda368b..6640a0a2d` W4 相关仅 `1b9450227` 7 文件 + `ab59c4a87` divergence；无 Cargo.toml/Cargo.lock；W4 fixtures 未改、哈希与前次一致；另有 `422e87a2d` 的 FA T4d 日常名单重录（非 W4）。

## 2. DIV-M6-010（W4-B2）核对

- `docs/rust-migration/divergence.json:281`：`DIV-M6-010` 已登记，`status: accepted-lead (Lead 2026-12-25, DIV-M1-T3-001 precedent)`，写明 `listTags`/`getCollectionTags` 采用确定性 UTF-16 码元序、跨 locale 差异非契约。
- spec §6.2（`web-server-core.md:1030`）已加排序注记（含 `DIV-M6-010`、先例、混大小写/中文/emoji 平手锁定说明）。
- `w4_unit.rs:1485` `w4_tag_sort_mixed_utf16_code_units_div_m6_010`：直接断言 UTF-16 序 `["10","A","B","Z","a","b","中","😀"]`，并分别驱动 `service::list_tags` 与 `service::get_collection_tags` 断言 tags 顺序；`tokenTags` 保持 DB 返回序。独立 Node 复算：JS UTF-16 码元排序结果与该期望一致（localeCompare 另一序，符合登记）。
- parity fixtures：现有 W4 tags fixtures 为 `alpha/beta`、`x/y/z`、`tags` 等 ASCII 小写（无混合大小写/CJK/emoji 平手），无与 DIV 裁定冲突期望；245 cases 全过。注：DIV 摘要写「W4 混合排序 fixture 锁定」，实际锁定为 Rust 单测（未新增 JSON fixture）——措辞小事，不影响闭合。

## 3. 共享层在 W4 路由的回归（独立二进制探针）

探针：`/private/tmp/qa-m6-w4-r2-probes/b2b3b4b5_w4_probe.cjs`（真实二进制 + 假 PostgREST 捕获落库体）。JS 期望由真实 `src/web/services/CaseCollectionService.js` 纯函数直接调用确认（`validateCollectionInput`/`normalizeTokenAddress`/`normalizeTags`）。

| 项 | 用例 | JS（真实模块） | Rust `6640a0a2d` | 判定 |
|---|---|---|---|---|
| W3-B2 | create `description:1e400`（raw） | `"Infinity"` 落库 | `"Infinity"` 落库 | 闭合 |
| W3-B3 | `GET /api/case-collections/%ZZ`、`/tags/%E0%A4%A`、`POST /tokens/%ZZ/sync`、`DELETE …/tags/%E0%A4%A` | 500 `Failed to decode param '<raw>'`，0 DB | 4/4 同文 500，0 DB；`%63%31` 正常解码 200 | 闭合 |
| **W3-B4** | create/update `description:{"toString":1}` | 500 `Cannot convert object to primitive value` | **201/200**，写 `"[object Object]"` | **未闭合** |
| **W3-B4** | addToken `note:{"toString":1}` / updateTokenNote `note:{"toString":1}` | 抛 TypeError（500） | **201/200**，写 `"[object Object]"` | **未闭合** |
| **W3-B4** | addToken `tokenAddress:{"toString":1}` | 抛 TypeError（500） | **400** `tokenAddress 形状非法…: [object Object]` | **未闭合** |
| **W3-B4** | addToken `tags:{"toString":1}` / `tags:["ok",{"toString":1}]` | 前者抛 TypeError（500）；后者 400 `tag 必填（字符串）`（同） | 前者 **201** 写 tag `"[object Object]"`；后者 400（同） | **未闭合（前者）** |
| W3-B4 边界 | create `description:{"valueOf":1}` / tag `{"toString":1}` | `"[object Object]"` / 400 | `"[object Object]"` / 400 | 一致 |
| W3-B5（继承） | create/update `description`/`note`、addToken `note` 为 `{"$jsNonFiniteNumber":"Infinity"}` | `"[object Object]"` | **`"Infinity"`** | 继承项（W3 修） |
| W3-B5（继承） | addToken `tags:{"$jsNonFiniteNumber":"Infinity"}` | `["[object Object]"]` | **`["Infinity"]`** | 继承项（W3 修） |
| W3-B5 | `{"$jsUndefined":true}` 作 description | `"[object Object]"` | `"[object Object]"` | 一致 |
| W3-B6 | W2 `POST /api/experiments` validatePack thrown | — | W4 路由无 validatePack 路径 | W4 不受影响 |

根因位置：`rust/crates/richer-web/src/w4/service.rs` 的 `or_default_trimmed`（`:64`，用于 description `:170` 与 note `:681`/`:708`）调用未检查的 `js::to_string_js`；`normalize_token_address`/`normalize_tags` 同样走未检查强转/兜底。共享层已提供 `js::to_string_js_checked` / `or_empty_string_checked`（`js.rs:77-86`，W3 路由已用），W4 未接入。B4 是 round1 W4 报告 §4「继承阻塞项」与 §7 复验清单第 3 条（「B2/B3/B4 在 W4 tag/sync/route 上补 fixtures」）明确要求回归的项目，当前未闭合。

B5 根因仍在共享层 `richer-strategy::strategy::value::runtime_nonfinite_number` 标记与用户 JSON 对象键碰撞（`js.rs:45`、`body.rs`、`jsjson.rs`）；按任务口径不计入 W4-B1 闭合判定，W3 修复后需回归 W4 `description`/`note`/`tags` 对象强转路径（W4 需配合 checked/隔离标记语义）。

## 4. 其余非阻塞项现状

1. **N1（UTF-16 孤立代理项）**：仍为 U+FFFD；`DIV-M6-011` 已登记 accepted-lead。但 DIV 摘要称「spec §6.1/§6.2 注记」而 spec 中无对应注记（grep `DIV-M6-011`/`孤立代理`/`U+FFFD` 0 命中）——文档未落地，非阻塞。
2. **N2 V8 legacy 非 ISO 日期**：未在 W4 spec/divergence 明示引用，仍为支持集边界（非阻塞）。
3. **N3 `__proto__` 成员地址**：仍按 DIV-M3-001 原则未额外登记 W4（非阻塞）。
4. **N4 syncStatus 数字键序**：未变（非阻塞）。
5. **N5 `_ensureSweep` 文字**：已按真实 JS 修正（spec erratum 已落，`sync.rs` 注释同步）。
6. **N6 W4 fixture schema 文档**：spec §12.2 已补 `w4-service/v1` 与 `boot_at_ms`/`body_sha256` 说明。
7. **N7 recorder 守卫**：`assertBaselineClean` 路径表仍无 `src/web/routes/case-collections.routes.js`（只有 `strategy-library.routes.js`）；HTTP child 显式 drain 未加；`recorder --check` 本轮稳定通过。
8. **N8 fixture 缺口**：本轮未新增 W4 JSON fixture（新增的是 Rust 单测/loopback 测试）；`platform='gang'`、500 行翻页边界、平手排序 fixture 等仍缺（非阻塞）。
9. **N9 PM 台账**：`README.md`/`ledger.json`/`fixture-index.json` 仍写「W3 QA 进行中、W4–W8 pending」，未同步 W4 与本次修复（非阻塞，Gate 前需 sync）。
10. **N10 `richer-cli case-sync`**：仍无该子命令（非阻塞，OQ-7 归属待裁）。
11. **N11 `_ensureSweep` 非原子**：仍 `load`→`store`（非 CAS），无功能损坏（非阻塞）。
12. **N12 兜底/资源**：`boot_at` 非法时钟回退 epoch、worker spawn 失败内联串行、Drop join 等仍存在（非阻塞）。
13. **N13 细节**：`sync_token_body` 的 `case_ticks.token_address` 仍用归一化 `addr`（与 JS 源值等值，理论差异）；`js::js_number` 未支持八进制串（非阻塞）。
14. **N14 FakeDb 边界**：已改进 merge 冲突目标匹配；仍无 schema/唯一约束/默认值仿真，`js_eq` 与 Postgres 类型语义有距（非阻塞）。
15. **N15 测试强度**：已补 `build_request` 精确 URL/Prefer/body 单测、curl loopback 单测、UTF-16 排序单测；仍缺 500 行边界/平手排序 JSON fixture（非阻塞）。
16. **W4-B1 相关小观察（非阻塞）**：`Query::upsert` 缺省 `on_conflict=id` 与 supabase-js 无 options upsert 不发 `on_conflict` 不同；当前 W2/W4 调用点实际 JS 都显式传 `onConflict`，wire 一致，建议 W2 调用点显式化并文档化。

## 5. 验收结论与未决项

- **W4-B1 闭合**：是（四方证据：supabase-js 源/抓包、`build_request`、真实二进制 curl loopback、FakeDb/调用点）。无需继续作为 W4 阻断。
- **W4-B2**：已按 `DIV-M6-010` 接受口径闭合（spec 注记 + UTF-16 单测；无冲突 fixture）。
- **W4 切片**：**暂不 PASS**。自身 B1/B2 闭合、回归/静态/recorder 全绿；剩余：
  1. **W4 路由 B4 ToPrimitive TypeError 未落地**（`or_default_trimmed`/`normalize_token_address`/`normalize_tags` 未用 checked 语义；4 组反例见 §3）——需 W4 接入 checked helper（或确认共享修复统一覆盖）并补 W4 反证 fixture（`{"toString":1}` description/note/tokenAddress/tags object）。
  2. **继承 B5**（共享标记碰撞）：W4 `description`/`note`/`tags` 对象反例见 §3；按任务口径不计 W4 新阻断，待 W3 分支修复合并后回归 W4。
  3. 继承 B6：W4 不受影响（W2 路径）。
  若 Lead 将 (1) 同样划入共享层 W3 修复范围并安排合并后回归，则本切片可在该修复落地后直接复验转 PASS；当前 main `6640a0a2d` 上不建议标 W4 PASS。
- 非阻塞项：N1 spec 注记缺失（DIV-M6-011 摘要口径）、N2/N3/N4/N7/N8/N9/N10/N11/N12/N13/N14/N15 继续跟踪；N5/N6 已修。

---

### 附：独立验证产物（仅 /private/tmp，不随仓库提交）

- 快照：`/private/tmp/qa-m6-w4-r2`；target：`/private/tmp/qa-m6-w4-r2-target`；记录器 clone：`/private/tmp/qa-m6-w4-rec-r2`
- 日志：`/private/tmp/qa-m6-w4-r2-test.log`、`-test2.log`、`-warnings.log`、`-rec-check.log`
- 探针：`/private/tmp/qa-m6-w4-r2-probes/`
  - `js_wire_capture.cjs` / `js_wire_capture.json`（真实 supabase-js 12 场景抓包）
  - `compare_wire2.cjs` / `rust_wire_out.json`（Rust `build_request` 比对）；临时 Rust 探针源码在 `rust_examples/qa_w4_wire_r2.rs`、`qa_w4_fakedb_r2.rs`（已移出快照）
  - `binary_loopback.cjs` / `binary_loopback_out.json` / `verify_loopback.cjs`（真实二进制 curl 抓包，18 断言全过）
  - `b5_w4_probe.cjs`、`b2b3b4b5_w4_probe.cjs` 及对应 `*_out.json`（共享层边界探针）
