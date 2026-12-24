# QA 独立验证报告：M6 `richer-web` W5（钱包 / 持有者 / 执行器 / 手工交易 / live-wallets / 交易者分析，29 路由）

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：main `832b38f38`（`d07f2ed77` 合并 W5 实现 `3876a5062`/`e2f369e14` + `73d30e5bf` B5/B6 + `75a992254` W4 checked ToPrimitive；核对 `git diff 832b38f38..3868e5cc5 -- rust/crates/richer-web rust/fixtures/web/w5 rust/crates/richer-strategy/src/strategy/value.rs rust/crates/richer-analysis` 为空，最新 main `3868e5cc5` 仅 tools batch3 变更，不涉 W5）
- 规格：`docs/rust-migration/specs/richer-web/web-server-core.md` §0/§3/§4/§5/§6/§7/§12/§13（rv2）
- 方法：`git archive 832b38f38` 导出隔离快照 `/private/tmp/qa-m6-w5-latest`；`CARGO_TARGET_DIR=/private/tmp/qa-m6-w5-latest-target CARGO_BUILD_JOBS=2`；隔离 worktree `/private/tmp/qa-m6-w5-rec`（checkout `832b38f38`，`node_modules` 只读引用 `/private/tmp/rm-w5/node_modules`，`express@5.2.1` / `@supabase/supabase-js@2.93.3` / `dotenv@16.6.1`；`/private/tmp/qa-m6w3-rec-r2/node_modules` 为指向 Desktop 的软链且存在 iCloud dataless 文件，故改用本机只读副本 `/private/tmp/rm-w5/node_modules`）。自写独立探针：110 条 JS 基线 HTTP 差分（真实 `src/web-server.js` + 内存假 PostgREST 客户端录制）、31 条 `supabase-js` ↔ Rust `db_http::build_request` wire 对拍、真实 `richer-web` 二进制 60 项 loopback（模板/静态/404/认证/假 PostgREST/缺 ENCRYPTION_KEY）。未连真实 Supabase/外网；未改动 main 工作树代码/fixtures/spec；未 commit/push。

## 结论摘要

**W5：暂不 PASS（FAIL）——功能骨架、路由覆盖、官方 198 fixtures、回归、线上请求 wire、真实二进制、TPA 口径均通过；但 W5 路由自身仍有两组可复现的 JS 基线行为偏离（W5-B1 ToPrimitive TypeError 未复刻、W5-B2 add-pump/good-holders 丢失 ±Infinity），且共享页路由存在 param 解码缺口被 W5 `/experiment/:id/manual` 命中。**

| 项目 | 结果 | 摘要 |
|---|---|---|
| 路由覆盖与顺序（29=23 API+4 页+2 挂载） | PASS | 23 API 逐条实现、无多/漏；`/api/wallets/address/:address` 先于 `/:id`、`/api/wallets/:address` 与 `/:id` 方法隔离、manual/executors 挂载语义与 Express 一致；优先级/大小写/尾斜杠/多段 404/API 畸形 percent 500 同 JS。**页路由 `:id` 对畸形 percent 未解码（W5 页面 `/experiment/:id/manual` 200 vs JS 500）记共享页路由问题，见 §3.5。** |
| 官方 7 文件 198 cases | PASS | 结构 `web-case/v1`、198 unique id、无宿主路径、无 `divergence`/`js_baseline` 字段；隔离 worktree `record-web-fixtures.cjs --check --slice w5` `ok:true`，7 文件与 `832b38f38` 字节一致。 |
| 独立 JS↔Rust HTTP 差分（extra 110 cases） | **FAIL** | 85 pass / 25 fail：剔除 3 条 harness 未注入 API_TOKEN、2 条假客户端 JSON-clone 录制伪差后，余 **20 条真实差异**（W5-B1 14、W5-B2 5、合成 DB id 边缘 1）。 |
| 共享层 B5 / B4 回归 | B5 PASS；**B4 W5 未接入（W5-B1）** | B5 修复已在 W5 生效：8 条字面 `$jsNonFiniteNumber`/marker 输入全部同 JS；raw `1e400` 的 executors/manual/wallets/snapshotDate 路径同 JS。W4 checked ToPrimitive helper 已存在，W5 路由仍调用 unchecked 版本 → W5-B1。 |
| DB wire（supabase-js ↔ Rust） | PASS | 31/31 条 W5 查询（method、URL+query 编码、Accept/Accept-Profile/Content-Profile/Content-Type/Prefer/apikey/Authorization、body）逐字节一致，覆盖 `or_expr`/`in_list`/`maybe_single`/`count_head`/`range`/`ilike`/`order`/`delete`/insert/update。 |
| 真实二进制 loopback | PASS | 60/60：W5 4 页模板字节+头（含 cache-control/accept-ranges/vary/credentials）、W5 静态资源、404/方法 miss/畸形 percent、校验错误、W5 API 经假 PostgREST 往返、全部 DB 请求 service key、API_TOKEN 矩阵、缺 `ENCRYPTION_KEY` fail-fast 500 零 DB + 密文直通 201。 |
| TPA `analyze-position` | PASS | N6 顺序源码确认（`score_profile` 先于 `wallets` 查询，`classify_holder_detail` 后）；DB 调用序 ticks→token_profiles→wallets、游标分页/错误吞放/500 文案、时钟注入均与 JS 一致；31 条 wire 含 analyze 三条查询完全一致。 |
| `cargo test -p richer-web --offline`（最新 main） | PASS | 全绿：W1 324 / W2 274 / W3 505（28+171+306）/ W4 264 / W5 198；W5 parity 2、unit 8、server 2；W1–W4 单测/服务器测试全过。 |
| `RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline` | PASS | 0 warning，EXIT=0。 |
| 静态纪律 / 依赖 / 红线 | PASS | `src/w5` 无 unwrap/expect/panic、无真实网络/宿主路径/时钟泄漏；无 Cargo.toml/Cargo.lock 改动；测试仅 FakeDb + 127.0.0.1 loopback；service key 全量走注入 DB 配置。 |
| DIV-M6-009 / OQ-16 | PASS（行为） | `divergence.json:274` 已登记 `accepted-lead`；行为（明文私钥 500 `未设置 ENCRYPTION_KEY，无法加密敏感数据（请在 config/.env 配置固定密钥）` 零 DB；密文直通 201）单测 + 真实二进制证实；spec §2.1/§7.3/OQ-16 有 fail-fast 注记，但 §7.3 未引用 `DIV-M6-009` 编号/精确文案（非阻塞文档项）。 |
| W2/W3 server 断言改动 | PASS | 仅把原 W5 404 探测路径换成尚未挂载的 W6/W7（`/api/api-status`、`/api/token-ticks/info`），并保留 `/api/experiment/:id/metrics` 404 断言；无削弱。 |

---

## 1. 路由覆盖与顺序（29 条逐条核对）

- **4 页面**（`pages.rs:33/36/53/55`，`slice:"W5"`）：`GET /wallets`（wallets.html）、`GET /token-holders`（token-holders.html）、`GET /executors`（executors.html）、`GET /experiment/:id/manual`（experiment_manual.html）。
- **2 挂载语义**：`USE /api/executors`（5 端点）、`USE /api`（manual 4 端点 `/experiment/:id/...`）。
- **23 API**：`live-wallets` 1 + wallets 8（GET list、POST create、PUT `:id`、POST batch-delete、DELETE address `:address`、DELETE `:id`、POST add-single、GET `:address`）+ token-holders 4（GET `:tokenAddress`、GET list、POST add-pump-group、POST add-good-holders）+ executors 5（GET list、GET `:id`、POST、PUT `:id`、DELETE `:id`）+ manual 4（POST manual-trade、GET manual-trades、PUT manual-sell-lock、PUT manual-buy-lock）+ trader 1（POST `:address/analyze-position`）。
- 独立验证证据：
  - `w5_unit::w5_route_dispatch_edges_and_pages` + 真实二进制探针：`GET /api/wallets/batch-delete` 落入 `:address` 详情（同 JS）；`PUT /api/wallets/batch-delete` 落入 `:id`；`DELETE /api/wallets/address`（3 段）落入 `DELETE /:id`（id=`address`）；`DELETE /api/wallets/address/:address` 先于 `/:id`；`GET /api/token-holders/add-pump-group` 命中 `:tokenAddress` 参数路由返回 `data.token_address="add-pump-group"`；`/API/WALLETS`、`/API/LIVE-WALLETS`、`/API/EXPERIMENT/:id/MANUAL-TRADES` 大小写不敏感命中；尾斜杠 `/api/live-wallets/`、`/api/wallets/`、`/api/token-holders/`、`/api/executors/`、`/manual-trade/` 均匹配；多段/方法 miss（`PATCH /api/wallets`、`GET /api/wallets/ADDR/extra`、`POST /api/token-holders/add-pump-group/extra`、`GET /api/executors/ex1/extra`、`POST /api/wallets` 之外的 `/api/executors/ex1` POST、`PUT /api/executors/`、`/api/experiment//manual-trade`）→ 404 `Not found`。
  - 畸形 percent：`GET /api/wallets/%ZZ`、`DELETE /api/wallets/address/%E0%A4%A`、`GET /api/executors/%ZZ`、`DELETE /api/executors/%ZZ`、`GET /api/token-holders/%ZZ`、`GET /api/experiment/%ZZ/manual-trades`、`PUT /api/experiment/%ZZ/manual-sell-lock`、`POST /api/trader/%ZZ/analyze-position` 全部 500 `{"success":false,"error":"Failed to decode param '<raw>'"}` 零 DB（JS Express 同文）。
  - HEAD：`is_get` 含 GET/HEAD（对齐 Express 自动 HEAD 回退），服务端对 HEAD 抑制响应体（W1 机制，W5 复用）。
  - 无额外/缺失 W5 路由（`w5::dispatch` 23 条 pattern 与规格 §1.3 29 条逐条吻合；W2/W3/W4 分派无 W5 路径重叠）。

## 2. 官方 W5 fixtures（7 文件 / 198 cases）

| 文件 | cases | sha256（前 12） |
|---|---:|---|
| `wallets_routes.json` | 45 | `69540881c2fb` |
| `token_holders_fake_db.json` | 18 | `36ee000a5b4d` |
| `add_pump_good.json` | 18 | `c8f9901d3d13` |
| `executors_routes.json` | 49 | `76587d2618d2` |
| `manual_routes.json` | 57 | `65857400b3f9` |
| `live_wallets.json` | 5 | `e693d06046ef` |
| `analyze_wallet.json` | 6 | `5e0584ede4e1` |

- 结构：全部 `schema:"web-case/v1"`、`slice:"w5"`；case 键恒为 `id/request/env/clock/fake_db/expect`；198 个 id 全局唯一；无 `/Users/`、`/private/`、`/home/`、`C:\` 宿主路径；无 `divergence`/`js_baseline`/`expect.divergence` 字段；`expect` 均带 `status/headers_subset/json|raw_body/body_sha256/body_length/db_calls`。
- 可复现性：隔离 worktree 上 `node scripts/rust-parity/record-web-fixtures.cjs --check --slice w5` 输出 `{"ok":true,...,"wallets_routes.json":45,"token_holders_fake_db.json":18,"add_pump_good.json":18,"executors_routes.json":49,"manual_routes.json":57,"live_wallets.json":5,"analyze_wallet.json":6}`；重录 7 文件与快照内版本 `cmp` 全等。

## 3. 独立 JS↔Rust 差分（自写 110 条 extra 探针）

实现方式：在隔离 worktree 的 recorder 副本上追加 110 条自定 case（真实 JS 基线 web-server + 内存假 PostgREST 录制 expect），落入 `/private/tmp/qa-m6-w5-rec/rust/fixtures/web/w5/qa_w5_extra.json`；用临时集成测试 `qa_w5_extra.rs`（仅快照内）经 Rust `support::run_spec_file` 驱动同一 `WebApp`+`FakeDb` 执行比对（不依赖研发 fixtures）。结果 85 pass / 25 fail；分类如下：

### 3.1 W5-B1（阻断）：ToPrimitive TypeError 未复刻（JS 500 `Cannot convert object to primitive value`，Rust 放行/落库或 400）

共享层 `richer_strategy::strategy::value::JsVal` 已提供 `js_to_string_checked` / `js_to_number_checked` / `js_or_empty_string_checked`，W4 已接入（`w4/service.rs`），但 W5 仍用 `to_string_js_val` / `js_number_js` / `or_empty_string`（unchecked，对 `{"toString":1}` 直接退化为 `"[object Object]"` / NaN）。实测反例：

| case id | 路由 / 输入 | JS 基线 | Rust 实际（832b38f38） | 位置 |
|---|---|---|---|---|
| `qa-exec-create-name-tostring` | POST `/api/executors` `name:{"toString":1}` | 500 `Cannot convert object to primitive value`，0 DB | **201** 落库 `name:"[object Object]"` | `w5/executors.rs:268` |
| `qa-exec-create-address-tostring` | POST executors `address:{"toString":1}` | 500 同文，0 DB | **400** `address 必须是 EVM 地址（0x + 40 hex）` | `executors.rs:278` |
| `qa-exec-create-reserve-tostring` | POST executors `reserve_native:{"toString":1}` | 500 同文，0 DB | **400** `reserve_native 必须为非负数（BNB）` | `executors.rs:257` |
| `qa-exec-put-name-tostring` | PUT `/api/executors/ex1` `name:{"toString":1}` | 500 同文，0 DB | **200** 更新 `name:"[object Object]"` | `executors.rs:332` |
| `qa-exec-put-address-tostring` | PUT executors `address:{"toString":1}` | 500 同文，0 DB | **400** address 文案 | `executors.rs:312` |
| `qa-exec-put-reserve-tostring` | PUT executors `reserve_native:{"toString":1}` | 500 同文，0 DB | **400** reserve 文案 | `executors.rs:257` |
| `qa-manual-post-token-tostring` | POST manual-trade `tokenAddress:{"toString":1}` | 500 同文，0 DB | **400** tokenAddress 文案 | `w5/manual_trades.rs:35` |
| `qa-manual-amount-tostring` | POST manual-trade `amountBnb:{"toString":1}` | 500 同文，0 DB | **400** `买入必填 amountBnb 或 cards…` | `manual_trades.rs:78` |
| `qa-manual-sell-pct-tostring` | POST manual-trade `sellPct:{"toString":1}` | 500 同文，0 DB | **400** `sellPct 必须在 (0, 1]…` | `manual_trades.rs:99` |
| `qa-manual-sell-lock-token-tostring` | PUT manual-sell-lock `tokenAddress:{"toString":1}` | 500 同文，0 DB | **400** tokenAddress 文案 | `manual_trades.rs:224` |
| `qa-manual-buy-lock-token-tostring` | PUT manual-buy-lock 同上 | 500 同文，0 DB | **400** tokenAddress 文案 | `manual_trades.rs:224` |
| `qa-pump-date-tostring-object` | POST add-pump-group `snapshotDate:{"toString":1}` | 500 `Cannot convert object to primitive value`（`new Date(obj)` ToPrimitive） | **500** 但文案 `Invalid time value` | `w5/token_holders.rs:525` |
| `qa-manual-post-exp-status-tostring` | manual-trade DB 行 `status:{"toString":1}`（合成行） | 500 `Cannot convert object to primitive value`（插入后模板字符串抛错） | **201** warning `实验当前状态 [object Object]…` | `manual_trades.rs:197` |
| `qa-wallets-batch-delete-object-matching` | POST batch-delete `addresses:[{"toString":1}]` + 合成地址 `"[object Object]"` 行 | 200 `deleted:0,notFound:1`（JS `getWalletByAddress` 内 catch → 无真实 HTTP） | **200 `deleted:1,notFound:0`**（按 `"[object Object]"` 查/删） | `w5/wallets.rs:180` |

注：`qa-manual-post-exp-status-tostring` 需 DB 行 status 为对象（真实列 text 不会出现），归同族低概率；`qa-wallets-batch-delete-object-matching` 亦需合成行，但真实 JS 零 DB 请求 vs Rust 发查询/删除的差异存在；`qa-wallets-batch-delete-object-nomatch` 仅 `db_calls` 记录差异（JS 假客户端记对象 filter，真实 supabase-js 同步抛 TypeError 被路由 catch；Rust 记字符串 filter），响应同为 0/1。修复方向：W5 统一接入共享 checked helper（`js_to_string_checked`/`js_to_number_checked`/`js_or_empty_string_checked`），按 JS 挂点把异常映射为路由 500 文案 / batch-delete 逐地址 catch 计 notFound（不得返 500）。

### 3.2 W5-B2（阻断）：`add-pump-group`/`add-good-holders` 将 holders 从 JsVal 降为 Value，丢失 ±Infinity 语义

`w5/token_holders.rs:538-541` 把 `body.holders` 的每个元素 `jsval_to_value` 成 `Value`（±Infinity → `null`），后续 `filter_lower_address`/`pump_group_keep`/`address_truthy_nonempty` 只看 `Value`。合法 JSON 数字 `1e400`（JS `JSON.parse` → `Infinity`）及 `-1e400` 反例：

| case id | 输入 | JS 基线 | Rust 实际 | 根因 |
|---|---|---|---|---|
| `qa-pump-balance-neg-1e400` | `holders:[{address:W1,balance_ratio:-1e400}]` | 200 `没有符合条件的新钱包需要添加`（`-Infinity > 0.0005` false，0 DB） | **200 `成功添加 1 个钱包…` 并 insert**（null 走「无 balance_ratio」分支） | `token_holders.rs:490` / 538-541 |
| `qa-pump-balance-inf-no-address` | `holders:[{balance_ratio:1e400}]` | 200 `成功添加 0 个钱包，跳过 0 个已存在的钱包`（`data:{success:0,skipped:0,skippedWallets:[],walletName:…,wallets:[]}`） | **200 `没有符合条件…`**（`data` 形状不同） | 同上 |
| `qa-pump-holder-address-1e400` | `holders:[{address:1e400}]` | 500 `h.address?.toLowerCase is not a function` | **200 `没有符合条件…`** | 同上 |
| `qa-pump-holder-element-1e400` | `holders:[1e400]` | 200 `没有符合条件…`（JS 数值元素无 address 跳过） | **500 `Cannot read properties of null (reading 'address')`** | 同上（元素 Infinity→null） |
| `qa-pump-holder-element-neg-1e400` | `holders:[-1e400]` | 200 `没有符合条件…` | **500 `Cannot read properties of null (reading 'address')`** | 同上 |

对照：`qa-pump-balance-1e400`（正 Infinity + 有地址）在最新 main 的 Rust **通过**（`null` 恰好与 Infinity 一样保留）；旧 e2f 上该条因 marker 对象被判 `Some(_)→false` 的 B5 同源 bug 已被共享 B5 修复解决。当前剩余是 W5 自行降维引入的 ±Infinity 差异，属 W5 责任，不应归入共享 B5。修复方向：holders 过滤阶段保留 JsVal（或等价保留 ±Infinity 与非对象元素语义）：`typeof balance_ratio==='number'` 涵盖 ±Infinity、`h.address?.toLowerCase()` 对非字符串 truthy 抛 `h.address?.toLowerCase is not a function`、非对象/数值元素跳过、null 元素抛 `Cannot read properties of null (reading 'address')`、`length` 数值比较用 JS Number 语义。

### 3.3 共享层 B4/B5 修复后验证（已确认，不计入 W5 阻断）

- **B5（最新 main `d07f2ed77`，已生效）**：字面 `{"$jsNonFiniteNumber":"Infinity"}` / `$jsUndefined` 不再被当 JS Infinity/undefined 解释——8/8 条 W5 探针与 JS 一致：`qa-b5-exec-name-marker`（201 name `"[object Object]"`）、`qa-b5-exec-reserve-marker`（400 reserve）、`qa-b5-manual-amount-marker`/`cards-marker`（400）、`qa-b5-pump-balance-marker`（按普通对象 ratio=0 过滤）、`qa-b5-pump-date-marker`（500 `Invalid time value`）、`qa-b5-wallets-address-marker`、`qa-b5-manual-token-marker`。原始 `1e400` 经 JsVal 的路径（executors name/address/reserve、manual amount/cards、wallets create/duplicate、snapshotDate 1e400）亦与 JS 一致。
- **B4（W4 checked ToPrimitive）**：`75a992254` 已合并，W4 使用 `jv.js_to_string_checked()`；W5 未接入 → 归 **W5-B1**（W5 自身阻断项，不是共享层退回要求）。
- **B6**：W2 `validatePack` thrown 路径，W5 无该链路，不受影响。

### 3.4 非阻塞 / 共享项

| 项 | 说明 | 判定 |
|---|---|---|
| 页路由 `:id` 畸形 percent | `GET /experiment/%ZZ/manual`（W5 页面）真实二进制返回 **200 HTML 21107B**；JS Express 路由解码 `decodeURIComponent` 抛错 → 500 `{"success":false,"error":"Failed to decode param '%ZZ'"}`（最小 Express 5.2.1 复现同）；`%E0%A4%A` 同理；`/experiment/a/b/manual` 404 一致。根因 `pages.rs::pattern_matches` 的 `ParamSuffix` 未走 `decode_path_param`；W2/W4/W6/W8 所有 `:id` 页同构（共享页路由基础设施，非 W5 新写逻辑，但 W5 的 4 页之一命中） | 共享/非阻塞建议随 W1 pages 修（若 Lead 将页路由 0-diff 纳入 W5 验收则升级为阻断） |
| `qa-holders-get-exp-id-number-name-hit` | 合成 `experiments` 行 `{id:123,name:'NumName'}`：JS reduce `exp.name || exp.id.substring(0,8)` 不触碰 id → 200 `experiment_name:"NumName"`；Rust 在 reduce 先校验 id 必须字符串 → 500 `exp.id.substring is not a function`（`token_holders.rs:171-188`）。真实 experiments.id 为 uuid 字符串（且 `select('id,name')` 在 OQ-6 下 PostgREST 报错吞掉） | 非阻塞边缘 |
| 假客户端录制伪差 | `qa-wallets-create-address-1e400-dup`：JS 假客户端 `w2JsonClone` 把 Infinity filter 记成 `null`，真实 supabase-js 会发 `ilike.Infinity`（Rust 正是 `"Infinity"`）；`qa-wallets-batch-delete-object-nomatch` 同上。两例响应与真实 JS 行为一致 | 非 harness 问题，不计缺陷 |
| 认证 extra 3 条 | recorder `runChildW2` 不按 case 注入 `API_TOKEN` 环境（录得 200）；认证行为已由 `w5_server::loopback_w5_auth_middleware` 与本次真实二进制 60/60 探针逐项覆盖（401 JSON/页面 text/html、query token + Set-Cookie HttpOnly、cookie 放行、错 token 401、OPTIONS 204 早于鉴权） | 探针环境伪差，非缺陷 |
| 非 ASCII 地址小写 | `live_wallets.rs:49`、`token_holders.rs:27/45/435` 用 `to_ascii_lowercase`，JS 为 Unicode `toLowerCase()`；仅 Unicode 地址会出现差异（真实链地址为 ASCII hex） | 非阻塞 |
| spec 文档注记 | `DIV-M6-009` 已登记（`divergence.json:274` accepted-lead），§2.1/§7.3/OQ-16 描述 fail-fast；§7.3 未引用 `DIV-M6-009` 编号与精确 500 文案/零 DB 断言，§7.5 fixtures 清单无对应 case（由 `w5_unit` 覆盖 + 本次二进制探针补证） | 非阻塞文档项 |
| 台账滞后 | `rust/README.md`/`docs/rust-migration/README.md` 仍写「W3 实现 333 cases/QAA 进行中、W4–W8 待」；最新实为 W3 505 cases（28+171+306）、W4/W5 已合并 | 非阻塞（Gate 前 sync） |

## 4. DB wire 独立对拍（supabase-js ↔ Rust）

- 探针：`/private/tmp/qa-m6-w5-probes/js_w5_wire.cjs`（真实 `@supabase/supabase-js@2.93.3` + 假 `fetch` 抓 method/URL/headers/body）vs 快照临时 example `qa_w5_wire.rs`（`Query` + `db_http::build_request`）。
- 31/31 场景 0 diff：wallets list/create/update/delete-address/delete-id/get-by-address/detail/batch-delete；token_holders snapshots（order checked_at desc）、creator（limit1 + maybeSingle `Accept: application/vnd.pgrst.object+json`）、experiments `.in`、wallets `.in`、list（range 0..999 → `offset=0&limit=1000`）；bulk insert 单对象 `.select()`（无 Prefer 差异）；executors list/get/create（数组 body `columns=`）/update/linked check/delete；manual exp lookup single、count_head（`HEAD … Prefer: count=exact`）、insert select single、list limit 50、sell/buy lock update；live-wallets（order created_at desc,id asc / trading_mode eq / limit 200）；analyze ticks（`or=(and(sender_address.is.null,trader_address.eq.<addr>),sender_address.eq.<addr>)` 编码）、token_profiles `.in`、wallets detail。
- 比对字段：method、path+query（含百分号大小写/空格 `+`/括号逗号编码）、`accept`、`accept-profile`、`content-profile`、`content-type`、`prefer`、`apikey`、`authorization`、body 原字节——全部一致。鉴权头实测 `apikey: svc-key` / `Authorization: Bearer svc-key`（service key，红线③）。

## 5. 真实二进制 loopback 探针（`richer-web` + 127.0.0.1 假 PostgREST）

- 脚本：`/private/tmp/qa-m6-w5-probes/binary_loopback.cjs`（`/private/tmp/rm-w5/node_modules` 只读；假 PostgREST 记录全部请求）；结果 `60/60 passed`：
  - **W5 页面**：`/wallets`、`/token-holders`、`/executors`、`/experiment/abc/manual` 200，body 与 `src/web/templates/*.html` 逐字节相等；头与 W1 `pages.json` 期望一致（`content-type:text/html; charset=utf-8`、`cache-control: public, max-age=0`、`accept-ranges: bytes`、`vary: Origin`、`access-control-allow-credentials: true`、content-length）。
  - **静态资源**：`/static/js/wallets.js`、`/static/js/token-holders.js` 200 且字节与文件一致（`executors.html`/`experiment_manual.html` 脚本为模板内联；W1 `static_headers.json` 另覆盖全量 43 静态文件头/字节）。
  - **404/畸形路径**：`/nope`、`PATCH /api/wallets`、`/api/wallets/<addr>/extra` 404 `Not found`；API 畸形 percent 全部 500 `Failed to decode param '<raw>'`（零 DB 请求）；W5 页 param 畸形 percent 差异见 §3.4。
  - **校验错误**：wallets/add-single/executors/manual 无 DB 分支文案/状态码逐条一致。
  - **API 往返**：`GET/POST /api/wallets`、`GET /api/token-holders/:addr`（空快照）、`GET /api/executors/ex1`（PGRST116 → 404 `执行器不存在`）、`GET /api/live-wallets`、`POST /api/trader/:addr/analyze-position`（空 ticks 200、`profile.tokenCount=0`）；捕获请求全部带 `apikey/authorization=svc-key`，analyze 的 `or=` 查询与 live-wallets 的 experiments 查询形状正确。
  - **API_TOKEN 矩阵**：未带 token `GET /api/wallets` 401 JSON 无 success 键、`GET /wallets` 401 `text/html; charset=utf-8` 原文；`?token=T` 200 + `Set-Cookie: api_token=T; … HttpOnly`；cookie 放行 API 与页面；错 token 401；`OPTIONS /api/wallets` 204（早于鉴权）。
  - **DIV-M6-009 / OQ-16**：`ENCRYPTION_KEY` 置空时 `POST /api/executors` 明文私钥 → 500 `{"success":false,"error":"未设置 ENCRYPTION_KEY，无法加密敏感数据（请在 config/.env 配置固定密钥）"}` 且假 PostgREST 零新增请求；密文 `cipher-v1` 直通 201 且响应不含 `auth_token`。

## 6. `POST /api/trader/:address/analyze-position` 独立核对

- 路由：`w5/trader.rs:256-261` — `!address` → 500 `address 必填`（路径恒非空）；`run_analyze_wallet` Err → `500 {success:false,error}`；Ok → `200 {success:true,data}`（JS `analyzeWallet` catch 返回 `{success:false,error}` → 路由 500 透传）。`analyzedAt` 在 `_fetchAndBuildProfile` 之后取 `iso_now(clock)`（JS 同位置 `new Date().toISOString()`）。
- **N6 合并顺序**（源码确认）：`w5/trader.rs:198` 先 `score_profile(&merged_profile, ...)`，`:209-235` 才查 `wallets.select('category,tags').eq('address').limit(1)` 并仅补 nullish 的 `tags`/`category`（`w[0].tags || null` / `w[0].category || null`，`wallets` 查询错吞），`:238` 最后 `classify_holder_detail(&merged_profile)`。`w5_unit::analyze_wallet_wrap_n6_order_and_pagination` 断言 DB 调用序 `wss_price_ticks → token_profiles → wallets` 与有无 wallet 行 score/nature 相等（注意：`wallet-scorer` 的 `scoreProfile` 与 `classifyHolderDetail` 本身不读 `category/tags`，fixtures 值层面无法区分调序，故以源码顺序 + 调用序单测为准；当前顺序正确）。
- DB 调用形状（`DbTickStore`/`DbTokenProfileRepo` 与 JS `tpa-gate` 对照，wire 31/31 已验证）：ticks `select id,token_address,bnb_amount,price_usd,trade_type,block_time,block_number` + `.or(and(sender_address.is.null,trader_address.eq.X),sender_address.eq.X)` + `gt/lt block_time`（as-of 半开窗 `[now-14d, now]`）+ `gt id` 游标 + `order id asc` + `limit 1000`（`w5_unit` 1001 行两页验证 `id>0`/`id>1000`）；token_profiles `in token_address [..]`；wallets `limit 1`。错误：ticks 失败 500 `fetchWalletTicks 失败 <前10字符>: <msg>`（UTF-16 截取，`qa-analyze-utf8-address-error` 通过）；token_profiles 错吞；wallets 错吞；`_packProfile` 产出 incremental `source:"realtime"`、`offline:null`。时钟由 `WebClockAdapter` 注入（真实二进制 `SystemClock`，测试 `FixedClock`），无 `Date.now` 泄漏。

## 7. 回归、静态纪律与依赖

- `cargo test --manifest-path rust/Cargo.toml -p richer-web --offline`（`832b38f38`）：**全绿**。fixture 用例：W1 324（8 文件）、W2 274（6 文件，B5 增 11）、W3 505（28 registries + 171 endpoints + 306 validate）、W4 264（3 文件，B5 增 19）、**W5 198（7 文件）**；测试项：W5 parity 2（结构反例 + 198 parity）、W5 unit 8、W5 server 2；W1/W2/W3/W4 全部 parity/unit/server 通过（W1 unit 22、W2 unit 18、W3 unit 16、W4 unit 21、W5 unit 8）。日志 `/private/tmp/qa-m6-w5-latest-test.log`。
- `RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline`：EXIT=0，0 warning（`/private/tmp/qa-m6-w5-latest-warnings.log`）。
- 静态纪律：`src/w5/*.rs` 无 `unwrap/expect/panic!/todo!/unimplemented!/unreachable!`；无 `std::net`/`reqwest`/`hyper`/`tokio`；无宿主路径/`Date::now`/`SystemTime`/env 直读；无 `Cargo.toml`/`Cargo.lock` 变更（O-15 无新依赖）；测试仅 `FakeDb` + `127.0.0.1:9` 占位 + loopback `Server::bind("127.0.0.1",0)`；`richer-web` 不依赖 `richer-collector`。
- W2/W3 server 断言：`3876a5062` 将原 W5 404 断言从 `/api/executors`、`/api/wallets` 改为 `/api/api-status`（W7）、`/api/token-ticks/info`（W6），并保留 `/api/experiment/:id/metrics` 404（D 路由）；合理、无削弱。

## 8. 结论与分级

### 阻断项（W5 自身，需修后复验）
1. **W5-B1 ToPrimitive TypeError 未复刻**（14 条反例，§3.1）：executors POST/PUT 的 `name/address/reserve_native`、manual-trade 的 `tokenAddress/amountBnb/sellPct`、manual-sell/buy-lock 的 `tokenAddress`、add-pump/good 的 `snapshotDate`（文案差异）、manual warning 的 DB status 模板、wallets batch-delete 地址元素。接入共享 checked helper 并按 JS 挂点映射 500/catch（batch-delete 不得返 500）。
2. **W5-B2 add-pump/good-holders 丢失 ±Infinity**（5 条反例，§3.2）：`holders` 降为 `Value` 使 `1e400/-1e400` 变 `null`，导致过滤结果、响应形状、500/200 状态与写入行为偏离 JS；需保留 JsVal 语义（含 `balance_ratio` 数值 ±Infinity、`h.address?.toLowerCase()` 非字符串抛错、非对象元素跳过、null 元素原错、`length` 比较 JS Number）。

### 非阻塞项
- 共享页路由 `:id` 畸形 percent 未解码（`/experiment/%ZZ/manual` 200 vs JS 500；`pages.rs` ParamSuffix，W1/W2/W4/W5 共病）——建议随 pages 统一修，若 Lead 将页路由纳入 W5 验收则升级阻断。
- `token_holders` 实验名 reduce 对非字符串 id + 真值 name 的合成行行为（JS 200 vs Rust 500）——真实 uuid id 不触发。
- 非 ASCII 地址 `to_ascii_lowercase` vs `toLowerCase`。
- `DIV-M6-009` spec §7.3 未显式引用编号/文案；`rust/README.md`/`docs/rust-migration/README.md` 台账状态/W3 计数滞后。
- 建议补 W5 反证 fixtures/unit：`{"toString":1}` 各字段、`1e400/-1e400` add-holders、`ENCRYPTION_KEY` 缺失（目前仅 Rust unit + 本次二进制探针，无 JSON fixture）。

### 继承项 / 已验证修复（不计 W5 阻断）
- 共享 B5（marker 碰撞）已修并在 W5 验证 8/8（§3.3）；共享 B4（W4 checked）已修但 W5 未接入 → 已列 W5-B1；B6 不涉 W5。
- W1/W2/W4 既有 fixtures/回归全绿，W2/W3 断言迁移合理。

---

### 附：独立验证产物（仅 `/private/tmp`）
- 快照：`/private/tmp/qa-m6-w5-latest`（`832b38f38`）；target：`/private/tmp/qa-m6-w5-latest-target`
- 隔离 worktree（录制器 + 110 extra case 补丁）：`/private/tmp/qa-m6-w5-rec`；extra fixture：`rust/fixtures/web/w5/qa_w5_extra.json`
- 日志：`/private/tmp/qa-m6-w5-latest-test.log`、`-warnings.log`、`-extra-test3.log`、`-rec-check.log`、`-build.log`
- 探针：`/private/tmp/qa-m6-w5-probes/`：`js_w5_wire.cjs`/`js_w5_wire.json`、`rust_w5_wire.json`（31 场景 wire）、`binary_loopback.cjs`/`binary_loopback_out.json`（60 项二进制 loopback）、临时 Rust 测试 `tests/qa_w5_extra.rs` 与 example `examples/qa_w5_wire.rs`（仅快照内，未入 main）
