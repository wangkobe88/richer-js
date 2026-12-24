# QA 独立复验报告：M6 `richer-web` W5 修复复验（W5-B1 / W5-B2 / 共享页路由 param 解码）

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：main `84bd7fb86`（`7e07418c7` W5 QA 修复 + `8f0838c6a`/`a3c84388f` 合并 W6 + B5/B6；`git diff 84bd7fb86..32109b4e7 -- rust/crates/richer-web rust/fixtures/web` 为空，当前 main `32109b4e7` 仅 tools B1 变更，不涉 W5/richer-web）
- 前次报告：`docs/rust-migration/gates/qa-m6-w5-verification.md`（基线 `832b38f38`；W5-B1 ToPrimitive、W5-B2 ±Infinity holders、共享页路由 param 解码）
- 方法：`git archive 84bd7fb86` → 隔离快照 `/private/tmp/qa-m6-w5-r2`；`CARGO_TARGET_DIR=/private/tmp/qa-m6-w5-r2-target CARGO_BUILD_JOBS=2`；隔离 worktree `/private/tmp/qa-m6-w5-rec`（checkout `84bd7fb86`；`node_modules` 从 npm 缓存 `npm ci --offline` 重建到只读引用 `/private/tmp/qa-w5-deps/node_modules`，与原 `/private/tmp/rm-w5/node_modules` 消失后的版本 `express@5.2.1` / `@supabase/supabase-js@2.93.3` / `dotenv@16.6.1` 一致）。自写独立探针：112 条 JS 基线 HTTP 差分（前次 110 条 + 2 条残差，真实 `src/web-server.js` + 内存假 PostgREST）、31 条 supabase-js ↔ Rust `build_request` wire 对拍、真实 `richer-web` 二进制 84 项 loopback（含 B1/B2 反例、页解码、W1–W6 页/静态/404/认证/假 PostgREST/DIV-M6-009）。未连真实 DB/外网；未改 main 其他文件；未 commit/push。

## 结论摘要

**W5：PASS（前次阻断项 W5-B1、W5-B2 与共享页路由 param 解码全部闭合；无新增回归/阻断；残留 2 条合成 DB 行对象文案差异与若干非阻塞文档/实现注记列于 §5）。**

| 项目 | 结果 | 摘要 |
|---|---|---|
| **W5-B1 ToPrimitive（前次 14 反例）** | **闭合** | 14/14 复跑与 JS 一致（状态码/文案/DB 写/响应）：executors POST/PUT name/address/reserve、manual tokenAddress/amountBnb/sellPct、manual sell/buy lock、add-pump snapshotDate、manual warning DB status 模板、wallets batch-delete 元素（逐地址 catch → notFound 不 500）；零 DB 写/无 delete。 |
| **W5-B2 ±Infinity holders（前次 5 反例）** | **闭合** | 5/5 复跑与 JS 一致：`balance_ratio:-1e400` 拒绝不加钱包、`+1e400` 无地址响应形状同 JS、`address:1e400` 500 `h.address?.toLowerCase is not a function`、`holders:[±1e400]` 跳过 200；`1e400` 正例/字符串仍同 JS。 |
| **共享页路由 param 解码** | **闭合** | 真实二进制：`/experiment/%ZZ/manual`、`%E0%A4%A`、`%C0%AF`、`/trader/%ZZ`、`/experiment/%ZZ/signals` 均 500 JSON `Failed to decode param '<raw>'` 零 DB；合法编码 `/experiment/abc%2Fdef/manual`、`abc%20def`、`%E4%B8%AD`、`/trader/abc%2Fdef` 200 模板字节同文件；`/experiment/a/b/manual`、`/wallets/%ZZ` 404；W1–W6 页 fixture/测试全过。 |
| 独立 extra 差分（112 cases） | PASS | 106/112；原 25 条失败中 21 条已修复（含额外 `exp.id` 数字 id 边缘与 batch-delete nomatch），余 4 条为前次已归类 harness 伪差（3 条 API_TOKEN 未注入 + 1 条假客户端 Infinity→null 录制）；新增 2 条合成 DB 行对象强转差异属非阻塞（§5）。 |
| 官方 W5 fixtures | PASS | **223 cases**（7 文件，198→223 新增 25 例正对应前次全部反例）；结构/唯一 223/无宿主路径/无 `divergence`/`js_baseline` 字段；`recorder --check --slice all` 全绿（W1 324、W2 282、W3 505、W4 264、**W5 223**、**W6 78**），7 W5 文件与快照字节一致。 |
| `cargo test -p richer-web --offline`（W1–W6） | PASS | 全绿：W1 324 / W2 282 / W3 505 / W4 264 / W5 223 / W6 78；W5 parity 2（断言 223）、unit 8、server 2；W6 parity 2/unit 12/server 2；全部通过。 |
| `RUSTFLAGS="-D warnings" cargo check` | PASS | 0 warning，EXIT=0。 |
| DB wire（31 条） | PASS | 与 supabase-js 逐字节 0 diff（含 analyze `or=`、maybeSingle、count_head、range、ilike、in、order、delete）。 |
| 真实二进制 loopback | PASS | **84/84**：W5 4 页模板字节+头、W5 静态、页/API 畸形 percent、404、校验、B1/B2 反例零写、API 往返、service key、API_TOKEN 矩阵、DIV-M6-009 缺 key 500 零 DB + 密文 201。 |
| 静态纪律 / 依赖 | PASS | `src/w5` + `pages.rs` 无 unwrap/expect/panic/真实网络/宿主路径；无 Cargo.toml/Cargo.lock 改动；仅 FakeDb + 127.0.0.1 loopback。 |
| DIV-M6-009 文档引用 | 非阻塞 | `divergence.json:274` 已登记；spec §2.1/§7.3/OQ-16 有 fail-fast 注记，§7.3 仍未显式引用 `DIV-M6-009` 编号/精确文案；行为已二进制+单测证实。 |

---

## 1. W5-B1 反例复跑（14/14 与 JS 一致）

来源：`/private/tmp/qa-m6-w5-rec/rust/fixtures/web/w5/qa_w5_extra.json`（真实 JS web-server 录制）经临时 `tests/qa_w5_extra.rs` 驱动快照 `832→84bd` 的 `WebApp`；另有官方新增 W5 fixtures 25 例同断言。结果：

| 前次反例 | JS 基线 / Rust `84bd7fb86` | 证据 |
|---|---|---|
| `qa-exec-create-name-tostring` | 500 `Cannot convert object to primitive value`，零 DB 写 / 同 | extra pass；官方 `w5-exec-create-name-tostring` |
| `qa-exec-create-address-tostring` | 500 同文 / 同 | pass |
| `qa-exec-create-reserve-tostring` | 500 同文 / 同 | pass |
| `qa-exec-put-name-tostring` | 500 同文 / 同 | pass |
| `qa-exec-put-address-tostring` | 500 同文 / 同 | pass |
| `qa-exec-put-reserve-tostring` | 500 同文 / 同 | pass |
| `qa-manual-post-token-tostring` | 500 同文 / 同 | pass |
| `qa-manual-amount-tostring` | 500 同文 / 同 | pass |
| `qa-manual-sell-pct-tostring` | 500 同文 / 同 | pass |
| `qa-manual-sell-lock-token-tostring` | 500 同文 / 同 | pass |
| `qa-manual-buy-lock-token-tostring` | 500 同文 / 同 | pass |
| `qa-pump-date-tostring-object` | 500 `Cannot convert object to primitive value` / 同（新 checked ToPrimitive，不再 `Invalid time value`） | pass |
| `qa-manual-post-exp-status-tostring` | 500 同文（插入后模板抛错，DB 已插一行）/ 同 | pass |
| `qa-wallets-batch-delete-object-matching` | 200 `deleted:0,notFound:1` / 同（逐地址 `js_to_string_checked` Err → 记 notFound，不 500、无 delete） | pass |
| 额外 `qa-wallets-batch-delete-object-nomatch` | JS 假客户端记 1 条 select + 响应 0/1 / Rust db_calls 与响应全同 | pass |

真实二进制复核（`binary_loopback.cjs`）：executors name/address/reserve、manual token/amount/sellPct/locks、add-pump snapshotDate `{"toString":1}` 均 500 `Cannot convert object to primitive value` 且假 PostgREST 零新增请求；batch-delete 元素对象 200 `deleted:0,notFound:1` 且无 DELETE 请求。源码核对：`w5/executors.rs:259/273/318/339`、`w5/manual_trades.rs`、`w5/mod.rs`（`or_empty_string_checked`/`to_string_opt_checked`/`number_opt_checked`）、`w5/token_holders.rs:525` 均走 `JsVal::js_to_string_checked` / `js_to_number_checked` / `js_to_string_checked`；`w5/wallets.rs:213` batch-delete 走 `js_to_string_checked`。

## 2. W5-B2 反例复跑（5/5 与 JS 一致）

| 前次反例 | JS 基线 / Rust `84bd7fb86` | 证据 |
|---|---|---|
| `qa-pump-balance-neg-1e400` | 200 `没有符合条件的新钱包需要添加`（0 DB）/ 同 | extra pass；二进制零 DB 复核 |
| `qa-pump-balance-inf-no-address` | 200 `成功添加 0 个钱包…` + `skippedWallets/walletName/wallets` 形状 / 同 | extra pass + 二进制 |
| `qa-pump-holder-address-1e400` | 500 `h.address?.toLowerCase is not a function` / 同 | extra pass + 二进制零 DB |
| `qa-pump-holder-element-1e400` | 200 `没有符合条件…`（跳过）/ 同 | extra pass + 二进制 |
| `qa-pump-holder-element-neg-1e400` | 200 `没有符合条件…` / 同 | extra pass + 二进制 |
| 正例 `qa-pump-balance-1e400` / `-string` / `qa-pump-date-1e400` | 均同 JS（正 Infinity 有地址添加；字符串 `1e400` 同；date 1e400 `Invalid time value`） | pass |

源码核对：`w5/token_holders.rs` 现以 `JsVal` 过滤 holders（非对象元素跳过、null 元素保留原 `Cannot read properties of null (reading 'address')`、非字符串 truthy address 抛 `h.address?.toLowerCase is not a function`、`balance_ratio` number 含 ±Infinity、Unicode `to_lowercase`）；`w5/live_wallets.rs:49` 同步改 Unicode lowercase；`w5/token_holders.rs:176/310` 实验名 reduce 用 `js_to_string_checked`（`qa-holders-get-exp-id-number-name-hit` 已通过）。官方新增 8 条 `w5-pump-*` 全部通过。

## 3. 共享页路由畸形 percent / 合法编码 / W1–W6 页回归

真实二进制（`/private/tmp/qa-m6-w5-r2-probes/binary_loopback.cjs`，84/84）：

- **500 同文零 DB**：`/experiment/%ZZ/manual`、`/experiment/%E0%A4%A/manual`、`/experiment/%C0%AF/manual`、`/trader/%ZZ`、`/experiment/%ZZ/signals` → `500 {"success":false,"error":"Failed to decode param '<raw>'"}`，假 PostgREST 新增 0 请求。
- **200 模板字节**：`/experiment/abc%2Fdef/manual`、`/experiment/abc%20def/manual`、`/experiment/%E4%B8%AD/manual`、`/experiment/abc/manual`、`/experiment/abc/manual/`、`/experiments`、`/strategy-library`、`/case-collections`、`/trader/abc%2Fdef` → 200，body 与对应 `src/web/templates/*.html` 逐字节一致，零 DB。
- **404**：`/experiment/a/b/manual`、`/wallets/%ZZ` → `404 {"success":false,"error":"Not found"}`。
- 源码核对：`pages.rs::match_page` 返回 `PageMatch::{Matched,DecodeError,NoMatch}`，仅当 prefix/suffix 匹配后用 `decode_path_param` 解码捕获段；`app.rs` 将 `DecodeError` 交 `error_response`（500 JSON 同文），不改静态/无路由路径 404 语义。
- **W1–W5 页回归**：`cargo test -p richer-web --offline` 中 `w1_parity`（pages.json 61 cases，含 W5 四页）、`w2_parity`/`w2_server`、`w3_server`、`w4_server`、`w5_server`（含页解码新增断言）、`w6_server` 全过；官方 W1 fixture 未改、W5 223 pass；W6 78 pass。无页回归。

## 4. 回归、fixtures、wire 与静态纪律

- **fixtures 结构**：W5 223 cases（`wallets_routes 47`、`token_holders_fake_db 20`、`add_pump_good 27`、`executors_routes 55`、`manual_routes 63`、`live_wallets 5`、`analyze_wallet 6`）；全部 `schema:"web-case/v1"`/`slice:"w5"`；键恒 `id/request/env/clock/fake_db/expect`；223 个 id 全局唯一；无 `/Users/`、`/private/`、`/home/`、`C:\`；无 `divergence`/`js_baseline` 字段。W6 78 cases（9 文件）。新增 25 条 W5 case 精确覆盖前次 B1/B2/exp-id 反例。
- **recorder**：干净 worktree（不带 QA 附加补丁）执行 `node scripts/rust-parity/record-web-fixtures.cjs --check --slice all` → 全切片 `ok:true`（W1 324 / W2 282 / W3 505 / W4 264 / W5 223 / W6 78；W5 7 文件与快照 `cmp` 全等）。
- **测试**：`cargo test -p richer-web --offline` EXIT=0，W1–W6 全部目标通过（W5 parity 2/unit 8/server 2；W6 parity 2/unit 12/server 2；W1 parity 4/unit 22/server 3 + json_oracle 3；W2 parity 2/unit 21/server 3；W3 parity 3/unit 16/server 3；W4 parity 3/unit 21/server 2）。`/private/tmp/qa-m6-w5-r2-test.log`。
- **warnings**：`RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline` EXIT=0，0 warning。
- **wire**：同一 31 条 W5 查询在最新 Rust 上仍与 supabase-js 14 项比对 0 diff（method/URL+query/全部相关头/body）。
- **静态纪律**：`src/w5/*.rs` + `pages.rs` + `app.rs` 无 `unwrap/expect/panic!/todo!/unimplemented!/unreachable!`，无真实网络 crate/宿主路径/`SystemTime`/env 直读；无 `Cargo.toml`/`Cargo.lock` 改动；测试仅 FakeDb + `127.0.0.1` loopback。
- **真实二进制**（84 项全过）：4 页模板字节+头（cache-control/accept-ranges/vary/credentials/content-type）、`/static/js/wallets.js`+`token-holders.js` 字节、404/方法 miss/API 畸形 percent、无 DB 校验、W5 API 往返（wallets/token-holders/executors 404/live-wallets/analyze-position 空 ticks）、全部 DB 请求 `apikey/authorization=svc-key`、API_TOKEN 401 JSON/页面 HTML/cookie/错 token/OPTIONS 204、DIV-M6-009 缺 `ENCRYPTION_KEY` 明文私钥 500 `未设置 ENCRYPTION_KEY，无法加密敏感数据（请在 config/.env 配置固定密钥）` 零 DB + 密文 201 无 `auth_token`。

## 5. 非阻塞项与备注

1. **合成 DB 行对象 ToPrimitive 残差（非阻塞）**：`w5/executors.rs:197/201` DELETE `/api/executors/:id` 的关联实验清单消息仍用 unchecked `js::to_string_opt` 拼 `experiment_name || id`。合成 DB 行 `experiment_name:{"toString":1}`（或 `id:{"toString":1}`、`experiment_name:null`）时：JS join 触发 TypeError → 500 `Cannot convert object to primitive value`；Rust → 400 linked 消息含 `[object Object]` 且 `linked` 回显对象（新增 extra `qa-exec-delete-linked-name-tostring`/`id-tostring` 两例）。`experiments.experiment_name/id` 为真实 text/uuid 列，正常 DB 不会返回对象，仅 FakeDb/坏数据可触发；建议后续顺手改 `js_to_string_checked`，不影响本次 PASS。
2. **batch-delete 对象元素的只读查询差异（非阻塞）**：`wallets.rs:53/213` 对 `{"toString":1}` 地址元素按 JS 假客户端 db_calls 口径发 1 条 select（raw object filter），响应 `deleted:0,notFound:1` 与 JS 完全一致且不 delete；真实 supabase-js 在 filter 编码阶段即抛错（零 HTTP），Rust 生产会多 1 条只读查询（filter 序列化为 `[object Object]`）。无写副作用，可接受。
3. **DIV-M6-009 文档引用（非阻塞）**：`divergence.json:274` 已登记 accepted-lead；spec §2.1/§7.3/OQ-16 有 fail-fast/安全契约描述，§7.3 未显式写 `DIV-M6-009` 编号与精确 500 文案；行为已由 `w5_unit` + 真实二进制证实。
4. **台账滞后（非阻塞）**：`rust/README.md`/`docs/rust-migration/README.md` 仍写 W4–W8 待/W3 旧计数；Gate 前 sync。
5. **harness 伪差（非缺陷）**：extra 4 条失败为 3 条 recorder 未逐 case 注入 `API_TOKEN`、1 条假客户端 `w2JsonClone(Infinity)→null`；均在真实二进制/真实 supabase-js 侧证伪或修正。

## 6. 结论

- 前次报告阻断项 **W5-B1（14 反例）全部闭合**、**W5-B2（5 反例）全部闭合**、**共享页路由 param 畸形 percent 闭合**；W5 官方 223 fixtures、W1–W6 回归、`-D warnings`、recorder `--check --slice all`、31 wire、84 二进制 loopback 全通过；无新回归/新阻断。
- **W5：PASS**（非阻塞项见 §5，不阻断 Gate）。

---

### 附：本次复验产物（仅 `/private/tmp`）
- 快照：`/private/tmp/qa-m6-w5-r2`（`84bd7fb86`）；target：`/private/tmp/qa-m6-w5-r2-target`
- 隔离 worktree：`/private/tmp/qa-m6-w5-rec`；只读依赖：`/private/tmp/qa-w5-deps/node_modules`（npm 离线缓存重建）；extra fixture：`qa_w5_extra.json`（112 cases）
- 日志：`/private/tmp/qa-m6-w5-r2-test.log`、`-warnings.log`、`-rec-check-all.log`、`-extra-test2.log`、`-build.log`
- 探针：`/private/tmp/qa-m6-w5-r2-probes/`：`binary_loopback.cjs`/`binary_loopback_out.json`（84 项）、`rust_w5_wire.json`（配 `/private/tmp/qa-m6-w5-probes/js_w5_wire.json`，31 场景）；临时 Rust 测试 `tests/qa_w5_extra.rs` 与 example `examples/qa_w5_wire.rs`（仅快照内）
