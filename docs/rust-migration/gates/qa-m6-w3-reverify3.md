# QA 独立复验 3：M6 W3 B5/B6 修复（合并 W4/W5 后）

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 对象：main commit `d07f2ed77`（实现 `73d30e5bf`，合并 `75a992254`；核验 `git merge-base --is-ancestor d07f2ed77 HEAD`=0）
- 隔离快照：`/private/tmp/qa-m6-w3-r3`（`git archive d07f2ed77`）；target `/private/tmp/qa-m6-w3-r3-target`；录制 clone `/private/tmp/qa-m6-w3-r3-rec`；探针 `/private/tmp/qa-m6-w3-r3-probes/`。未连真实 DB/外网；未改 main 代码/spec/fixtures（仅新增本报告）。
- 前次报告：`qa-m6-w3-verification.md` §8.4（B5/B6）、`qa-m6-w4-reverify.md`（W4-B4/B5 回归）；spec `docs/rust-migration/specs/richer-web/web-server-core.md`（相对 r2 仅 W4-B4/B1/DIV-M6-010 补记，本次未改）。

## 结论摘要

- **W3 B5：闭合（PASS）**。§8.4 五类反例 + `$jsUndefined` 对象保留 + 真实 `1e400` Infinity 语义在独立 JS/Rust HTTP 差分（96→102 例）与真实二进制 loopback 中全部一致；内部标记已隔离（`JsVal::from_json_value` 不猜测、`strip_undefined`/`undefined_marker`/`runtime_nonfinite` 已删、fixture 期望比较无 strip）。
- **W3 B6：闭合（PASS）**。`POST /api/experiments` 引用包 `cheatCheckCondition:{"toString":1}` → JS/Rust 均 `500 {"success":false,"error":"Cannot convert object to primitive value"}`、DB 仅 `strategy_library` select 1 次；真实二进制 loopback 仅 1 条 `GET /rest/v1/strategy_library`。W3 create/update validatePack thrown、W2 sellLegs thrown/pointTypes 路径同口径一致。
- **W3 切片：PASS**。`cargo test`、`-D warnings`、recorder `--check --slice all`、W2/W3/W4 oracle、fixtures 完整性/静态纪律全绿；W4-B4 checked ToPrimitive（4 组）与 W4-B5 标记对象保留、W5 标记对象 body/响应语义均确认。
- **新发现（不阻塞 W3 B5/B6 与 W3 切片，但与 W4-B4 同类、需 W2/W5 切片认领）**：W2 create 与 W5 路由仍用未检查的 `JsVal` 强转（`to_string_js_val`/`js_parse_float_js`/`js_number_js`/`to_string_opt_js`），传自有不可调用 `toString` 对象时 JS 500 零 DB，Rust 201/200 落库或 400 文案不同（详见 §6）。这属既有 W2/W5 共享层 ToPrimitive 缺口（非 B5/B6 回归），若按 B4 同口径验收则对 W2/W5 切片为阻断级，建议接 checked 语义。
- 非阻塞：spec §12.2 仍写 `$jsUndefined` 期望值由对拍器丢弃（与现行「保留原样」实现不符）；spec 未记 B5 标记隔离/W5 标记语义；`JsVal` 的 `Deserialize` 仍解码 fixture 标记（仅静态 `point_types_v1.json` 与 fixture 使用，无用户/DB 路径）。

## 1. B5 独立验证（QA §8.4 五类 + 扩展）

方法：自写 JS 探针（真实 JS baseline `d07f2ed77` `src/web-server.js` + 内存 fake supabase 代理）与自写 Rust example 探针（快照内临时 `examples/qa_r3_probe.rs`，`WebApp::handle` + `FakeDb`）跑同一 102 例请求，逐例比 status / 响应 JSON / db_calls / 终态 state（忽略生成 UUID 与 W4 sweep/background 调用序噪）；另起真实 `richer-web` 二进制 + 127.0.0.1 假 PostgREST 验 wire。核心 89 例零差异（唯一 1 例差异=`w2-inf-platform` 的 DIV-M6-003 既定 `gang` 文案省略，非缺陷）。

| QA §8.4 类别 | 独立证据（JS=Rust） |
|---|---|
| ① `burstCooldown` 标记对象 → 201 | `w3-b5-burst-marker-create` / `-undef-create`：201；INSERT definition 原样保留 `{"$jsNonFiniteNumber":"Infinity"}` / `{"$jsUndefined":true}` |
| ② `description` 标记 → `[object Object]` | Inf / -Inf / `$jsUndefined` 三形态均 201，INSERT body `description:"[object Object]"`（非 `"Infinity"`） |
| ③ definition 额外键标记保留（create/update） | create/update 的 `extra`、`extraUndef`、`extraObjFalse`、数组内标记均原样落库；GET/list 响应原样返回 |
| ④ GET/list 响应标记保留 | `w3-b5-get/list-marker-response`：description/definition/burstCooldown 内标记对象逐字保留（非 null） |
| ⑤ 错误文案 | modules / pointType / sellDebounce 标记对象与 `$jsUndefined` 变体均 400 逐字一致：`modules.$jsNonFiniteNumber: 策略包 modules 携带未知模块名 "$jsNonFiniteNumber"...`、`腿[0] pointType 绑定非法 {"$jsNonFiniteNumber":"Infinity"}...`、`腿[0] sellDebounce 未知键 "$jsNonFiniteNumber"...` |
| `$jsUndefined` 对象保留（`extra` 不丢） | W3 create/update/get/list、W2 create/list/get/PUT、W4 create/update/list/get 的 `{"$jsUndefined":true}` 键均保留；`extraObjFalse:{"$jsUndefined":false}` 亦保留 |

**真实 `1e400` Infinity 语义（校验/输出/落库）**（全与 JS 逐字段一致）：
- W3：`description:1e400/-1e400` → `"Infinity"/"-Infinity"`；definition `extra:1e400/-1e400` → 落库 `null`，同数组 `[1e400,1,marker]` → `[null,1,marker]`；`burstCooldown` `{check1Sec:1e400,check2Sec:30}` → 400 `burstCooldown.check1Sec 须为整数 [1,600]...; burstCooldown.check2Sec(30) 必须大于 check1Sec(Infinity)...`；`check2Sec:1e400` → 400 文案一致；`expectedVersion:1e400` → 400 `expectedVersion 必填`。
- W2：`experiment_name:1e400` → 200，响应/落库 `name:null`（truthy 校验通过）；`experiment_description:1e400` → `null`；`trading_mode:1e400`（有/无 name）→ 500 文案逐字同 JS（`tradingMode must be one of...` / `tradingMode.charAt is not a function`）；`kline_type:1e400` → 500 校验文案同；`initial_balance:1e400/-1e400` → 200 且 config `initialBalance:null`；`backtest.startTime/endTime:1e400` → 400 缺时间范围文案同；`platform:1e400` → 400（仅 DIV-M6-003 的 `gang` 列表差）。
- W4：`description:1e400` → `"Infinity"` 落库；`note:1e400` → `"Infinity"`；`tags:1e400` → `["Infinity"]`；`tokenAddress:1e400` → 400 文案 `...: Infinity`。
- W5：`wallets` name/category 1e400 → 落库/响应 `null`；executor name 1e400 → `String(Infinity)="Infinity"`；manual `amountBnb/sellPct/cards` 1e400 → 400 硬上限/区间文案同。

**共用路径**：
- W1：324 fixtures + `w1_unit`（含 `parse_json_strict` 标记形状断言）全过；共享 body parser/序列化经上述 W2–W5 HTTP 探针穿透验证。
- W2：create 标记对象（含 `tradeAmount`/`fourmemeWs` 嵌套）、marker name、list/get 响应、PUT `experiment_description` 标记与 1e400 全部一致。
- W4：B5 标记对象 `description`/`note`/`tags`/`tokenAddress` 均 `"[object Object]"`（非 `"Infinity"`），tokenAddress 400 文案含 `[object Object]`；list/get 行内标记原样保留；纯函数入口 `validateCollectionInput`/`normalizeTokenAddress`/`normalizeTags` 无猜测。
- W5：`POST /api/wallets` 标记 name/address → INSERT body 与嵌套响应原样保留；`GET /api/wallets`、`GET /api/executors`、`GET /api/experiment/:id/manual-trades` 标记行响应原样；`PUT /api/wallets` 标记保留；executor name 标记 → `"[object Object]"`。

**内部实现纪律**：
- `richer-strategy/src/strategy/value.rs`：`from_json_value` 逐值保留对象/数组，不识别任何标记键（仅 `from_fixture_json`/fixture `Deserialize` 保留 `$jsNumber`/`$jsUndefined`，且生产唯一使用点为 `point_type.rs:106` 加载静态 `point_types_v1.json`，该文件无标记键，无用户/DB 路径）。
- `richer-web/src/{body,js,jsjson,repo}.rs`：body parser 直产 `JsVal`（原生 f64 ±Infinity、有序对象、重复键首槽）；`jsjson::stringify` 按 JS 数值文本且非有限→`null`；`repo::json_body` 无 strip；`strip_undefined`/`undefined_marker`/`runtime_nonfinite*` 全仓库 0 命中（src 与 support）。
- fixtures 对拍 `tests/support/mod.rs` 已移除 `strip_js_undefined`，期望 JSON 原样比较（含标记形状对象）。

## 2. B6 独立验证

- 最小反例（`w2-b6-pack-thrown-cheat`）：`POST /api/experiments` body `{platform:"",trading_mode:"virtual",experiment_name:"n",strategy:{strategyId:"4444..."}}`，`strategy_library` 行 definition 买腿 `{condition:"tokenAgeSec >= 0",cheatCheckCondition:{"toString":1}}`：
  - JS：`500 {"success":false,"error":"Cannot convert object to primitive value"}`，db_calls=`[strategy_library.select]`（1 次）。
  - Rust：逐字段一致；真实二进制 loopback 仅 1 条 `GET /rest/v1/strategy_library`，无其他 DB 请求。
- 其他 validate 调用点（web 路径）：
  - W2 卖腿 `condition:{"toString":1}` → 双侧 500 同文；买腿 `condition` 为对象 → 双侧 400 `腿[0]缺少 condition`；W2 `pointTypes:{active:{toString:1}}` → 双侧 400 同文（JS `validateExperimentPointTypes` 对 `resolvePointTypeOverride` 内部 try/catch，JSON 输入无未捕获 thrown；Rust 的 `pt_check.thrown` 分支对齐其 500 语义）。
  - W3 create/update definition 含 `cheatCheckCondition:{"toString":1}` → 双侧 500 同文；create 0 DB、update 先 `strategy_library.select` 1 次后 500；update 目标缺失时双侧均 500 `策略库条目查询失败: ...`（先存在性后校验）。
  - 无其他 web 路由调用 `validatePack`/`validateLegs`/`validateExperimentPointTypes`（`richer-cli` tools 非 W3 范围，未变）。

## 3. 回归与静态证据

| 项目 | 结果 | 证据 |
|---|---|---|
| `cargo test -p richer-web -p richer-strategy --offline` | PASS | 30 suites / 221 tests，0 failed（`/private/tmp/qa-m6-w3-r3-test.log`）：richer-web parity 4、w1_* 3+3+22、w2_* 2+3+18、w3_* 3+3+16、w4_* 3+2+21、w5_* 2+2+8；richer-strategy 10+lib 全套。 |
| `RUSTFLAGS="-D warnings" cargo check -p richer-web -p richer-strategy --all-targets --offline` | PASS | 0 warning，EXIT=0（`/private/tmp/qa-m6-w3-r3-warnings.log`）。 |
| 静态纪律 | PASS | 无新增依赖（fix/merge Cargo.toml/lock 零改动）；新增/改动行无 panic/unwrap/expect/unsafe/SystemTime/宿主路径/外网库；`src/` 的 TcpListener/TcpStream 仅既有 server.rs，unsafe/unwrap 仅既有 richer-strategy 代码。 |
| Recorder `--check --slice all` | PASS | W1 324 / W2 274 / W3 171+28+306=505 / W4 114+144+6=264 / W5 198 全 `ok:true`（`/private/tmp/qa-m6-w3-r3-rec-check.log`）。 |
| Oracles | PASS | W2 17/17；W3 55/55；W4 52/52（`/private/tmp/qa-m6-w3-r3-{w2,w3,w4}-oracle.log`）。 |
| Fixtures 完整性 | PASS | W1–W5 各切片 id unique（324/274/505/264/198，0 dup）；W2 新增 9+2、W3 新增 11+25、W4 新增 12+7 均含 clock/request/fake_db/expect（HTTP 带 `db_calls`+`body_sha256`+`body_length`），新增用例无 `divergence`/`js_baseline`；raw_body 的 sha/len 自洽（W3 6/W4 1 处 0 错）；W3 validate 306 含 30 `expect.thrown`；W1/W5 fixtures 相对 `75a992254` 未改。 |
| 独立 HTTP 差分 | PASS（核心 89/89；1 例既定 DIV） | 96 核心例 + 6 继承 ToPrimitive 探针；89 核心例状态/响应/DB/终态逐项一致；唯一核心差异为 `w2-inf-platform` 的 DIV-M6-003 已接受 `gang` 文案省略。 |
| 真实二进制 loopback | PASS（B5/B6） | 快照二进制 + 127.0.0.1 假 PostgREST：W3 marker 201/description `[object Object]`/1e400 `Infinity`+`extra:null`；W4 B4 500 零 DB、B5 `[object Object]`；W5 marker 原样；W2 B6 500 仅 1 GET；W2 1e400 name 200/`name:null`（`binary_out.json`）。 |

## 4. W4 合并后回归（B4/B5）

同一 102 例探针中 W4 全与 JS 一致：
- **B4 checked ToPrimitive 4 组**：create/update `description:{"toString":1}` → 500 `Cannot convert object to primitive value`（零 DB）；addToken/updateTokenNote `note:{"toString":1}` → 500（addToken 仅前置 sweep update，无业务写）；addToken `tokenAddress:{"toString":1}` → 500（sweep 后无业务写）；addToken `tags:{"toString":1}` → 500；`tags:["ok",{"toString":1}]` → 400 `tag 必填（字符串）`；`{valueOf:1}` 回退 `[object Object]` 正常（create 201、addr 400 含 `[object Object]`）。
- **B5 标记对象**：`description`/`note`/`tags` 标记对象 → `"[object Object]"`（非 `"Infinity"`）；`tokenAddress` 标记 → 400 文案 `...: [object Object]`；`tags` 标记对象 → 单标签 `[object Object]`；数组含标记 → 400；list/get 行内 description/note/token_meta 标记对象原样返回。

## 5. W5 标记对象语义

- 已验证（全与 JS 一致）：`POST /api/wallets` body 含标记 name/category/address → INSERT 原样与 `{success:true,data:{success:true,data:...}}` 响应原样保留；1e400 name/category → `null`；`GET /api/wallets` 标记行响应原样；`PUT /api/wallets/:id` 标记原样；executors create/update name 标记 → `"[object Object]"`，address 标记 → 400；executors list 标记行原样；manual-trades list 标记 result/error 行原样；manual-trade tokenAddress 标记 → 400、1e400 amount/sellPct/cards → 400 同文。
- Spec 状态：`web-server-core.md` §7 未写 `$js...` 标记/Infinity 语义（按任务口径记**非阻塞**文档缺口）。

## 6. 新发现：W2/W5 继承的 unchecked ToPrimitive 缺口（B4 同类，非 B5/B6 回归）

根因：W4 已接 `js_to_string_checked`/`js_or_empty_string_checked`，但 W2 `w2/experiments.rs` 与 W5 `w5/{mod,executors,manual_trades,token_holders}.rs` 仍调用未检查的 `to_string_js_val` / `js_parse_float_js` / `js_number_js` / `date_get_time_js`（内部 `JsVal::js_to_string`/`js_to_number` 不做 ToPrimitive 抛错）。独立 JS/Rust HTTP 探针（`{toString:1}` 自有不可调用 `toString` 对象）：

| 路由/字段 | JS | Rust（d07f2ed77） | 影响 |
|---|---|---|---|
| W2 `POST /api/experiments` `platform:{toString:1}` | 500 `Cannot convert object to primitive value`（0 DB） | 400 `不支持的 platform: [object Object]...` | 错误信封/状态 |
| W2 `strategy.tradeAmount:{toString:1}` | 500（0 DB） | **200** 并 upsert experiments | 放行+落库 |
| W2 `initial_balance:{toString:1}` | 500（0 DB） | **200** 并 upsert experiments | 放行+落库 |
| W2 `trading_mode:{toString:1}`（有 name） | 500 `Cannot convert...` | 500 `实验数据验证失败: tradingMode must be...` | 错误文案 |
| W5 `POST /api/executors` `name:{toString:1}` | 500（0 DB） | **201** 并 insert executors `"[object Object]"` | 放行+落库 |
| W5 `POST /api/executors` `address:{toString:1}` / `reserve_native:{toString:1}` | 500（0 DB） | 400 文案 | 状态/文案 |
| W5 `PUT /api/executors/:id` `name:{toString:1}` | 500（0 DB） | **200** 并 update executors | 放行+写库 |
| W5 `POST /api/experiment/:id/manual-trade` `tokenAddress:{toString:1}` / `amountBnb:{toString:1}` | 500（0 DB） | 400 文案 | 状态/文案 |
| W5 `PUT /api/experiment/:id/manual-sell-lock` `tokenAddress:{toString:1}` | 500（0 DB） | 400 文案 | 状态/文案 |
| W5 `POST /api/token-holders/add-pump-group` `snapshotDate:{toString:1}` | 500 `Cannot convert...` | 500 `Invalid time value` | 文案（均 500） |

判定：本项不阻塞 W3 B5/B6 闭合与 W3 切片（W3 路由本身无此问题；W4 已修），但与 W4-B4 同类，属 W2/W5 合并态阻断候选（尤其 W2 tradeAmount/initial_balance、W5 executors create/update 在 JS 应 500 零 DB 时 Rust 200/201 写库）。建议 W2/W5 接入 shared checked 语义并补反例 fixture；是否单列 case 编号由 Lead 裁定。

## 7. 其余非阻塞/继承项

1. **Spec §12.2（line 632）残留**：仍写 `expect.json` 的 `"$jsUndefined": true` 由对拍器按 `JSON.stringify` 丢弃比较；实现已按 B5 要求移除 `strip_js_undefined` 并原样比较（含标记对象），文档与实现不一致（建议 spec erratum）。
2. **Spec 未记录 B5 标记隔离**（§0-3/§5.1/§12.2）及 W5 §7 未记录标记语义——文档缺口，非阻塞。
3. **`JsVal` `Deserialize` 仍解码 fixture 标记**：唯一生产使用 `point_type.rs:106` 解析静态 `point_types_v1.json`（无标记键、不接用户/DB JSON）；fixture 依赖其编码。观察项，无行为风险。
4. **既定 DIV-M6-003**：`platform:1e400` 错误文案 JS 含 `gang`、Rust 不含（已登记接受），非缺陷。
5. 前次 W4 报告的既有非阻塞项（N1–N15 等）本轮未逐项重审；本轮未发现 W4 新回归。

## 8. 验收结论

- **W3 B5：闭合**；**W3 B6：闭合**；**W3 切片：PASS**。
- **W4 合并后 B4/B5 回归：PASS**（4 组 checked ToPrimitive + 标记对象保留）。
- **W5 标记对象语义：PASS**（body/响应/DB 保留；spec 未写=非阻塞文档缺口）。
- **新阻断候选（W2/W5 切片，不影响 W3 切片判定）**：§6 unchecked ToPrimitive 缺口（10 组反例，其中 4 组 Rust 放行/写库而 JS 500 零 DB）。
- 非阻塞：§7 文档与观察项。

---

### 附：独立验证产物（/private/tmp，不随仓库提交）

- 快照 `/private/tmp/qa-m6-w3-r3`（临时 example `rust/crates/richer-web/examples/qa_r3_probe.rs`）
- 录制 clone `/private/tmp/qa-m6-w3-r3-rec`（node_modules 软链 `/private/tmp/rm-w5/node_modules`）
- 日志：`/private/tmp/qa-m6-w3-r3-{test,warnings,rec-check,w2-oracle,w3-oracle,w4-oracle}.log`
- 探针：`/private/tmp/qa-m6-w3-r3-probes/{gen_cases.cjs,js_probe.cjs,compare_r3.cjs,binary_loopback.cjs,cases.json,js_out.json,rust_out.json,compare_out.json,binary_out.json}`
