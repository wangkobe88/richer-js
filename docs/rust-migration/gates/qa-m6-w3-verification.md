# QA 独立验证报告：M6 `richer-web` W3 策略库

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：commit `a090de8f3200f379c6e163b9694731c976335099`（`feat(rust-web): M6 W3 strategy library routes/registries/validate + fixtures 333`）
- 规格：`docs/rust-migration/specs/richer-web/web-server-core.md`（sha256 `50aab9aa3897dcffdb72b293280238420a34fd72e0e0a57aa527a169dfa34a1f`，1594 行，独立复算一致；rv2，QA 预审复验 3 PASS）
- JS 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
- 方法：`git archive a090de8f` 导出隔离快照 `/tmp/qa-m6-w3`（实际 `/private/tmp/qa-m6-w3`）；在 `/private/tmp/qa-m6w3-rec`（`git clone --shared`，symlink `node_modules`）复跑录制器；自写独立 Node JS 探针与 Rust example 探针（`/private/tmp/qa-m6w3-probes/`、快照内临时 `rust/crates/richer-web/examples/qa_*.rs`，未进仓库）做差分；编译/测试仅在 `/tmp` 快照（`CARGO_TARGET_DIR=/tmp/qa-m6-w3-target`，`CARGO_BUILD_JOBS=2`）。未连真实 Supabase/外部网络（仅 127.0.0.1 loopback 与内存 Fake）。未修改工作树代码/spec/fixtures，未 commit；本报告为工作树唯一新增文件。
- 说明：验证期间工作树 HEAD 被并行会话推进到 `924ee4cb` / `921d413f`（PM sync，晚于 W3）；本报告一切构建/测试/探针均基于 `a090de8f` 隔离快照，不引用工作树较新代码。
- **复验 2 对象**：commit `790ce5b229ddf8876b1f0d50eed056f6fb996da6`（`fix(rust-web,rust-strategy): M6 W3 QA B1-B4 ... + fixtures 491`）；隔离快照 `/tmp/qa-m6-w3-r2`（提交含 W4 `35a5c229`）；录制 clone `/private/tmp/qa-m6w3-rec-r2`；spec sha256 复算仍 `50aab9aa…`（未改）；复验详细记录见 §8。

## 结论摘要

**复验 2 最终判定（commit `790ce5b2`，2026-12-25）：FAIL —— B1–B4 已闭合（独立 JS/supabase-js/真实 curl 抓包/纯函数差分证实），但发现 2 组新阻断项：B5（新的 runtime `$jsNonFiniteNumber` 非有限数标记与用户 JSON 对象键碰撞，导致校验 201↔400、description 变形、DB/响应对象被改写成 null）与 B6（W2 `POST /api/experiments` 中 `validatePack` 抛 TypeError 由 JS 500 变成 Rust 400 前缀文案）；无其他新 blocking。详见 §8。**

**首轮总体判定（commit `a090de8f`，保留历史）：FAIL** —— 自动化套件、recorder 字节一致性与 118 HTTP / 215 纯函数 fixtures 全绿，但独立 JS/Rust 差分发现 **4 组阻断级 parity 缺陷**（其中 1 组生产 DB adapter 请求体 wire 与 supabase-js 不一致；1 组 JSON 溢出数字导致校验 400→201 放行；1 组畸形 percent 路径参数导致 500→200/404 且落 DB；1 组 V8 ToPrimitive TypeError 未复刻导致 500→201 落库）。该四项在 `790ce5b2` 中已闭合，详见 §8。下表为首轮历史证据。

| 项目 | 结果 | 摘要 |
|---|---|---|
| `cargo test -p richer-web --offline` | PASS | parity 4 / w1_json_oracle 3 / w1_server 3 / w1_unit 22 / w2_parity 2 / w2_server 3 / w2_unit 17 / w3_parity 3 / w3_server 3 / w3_unit 11，0 failed；W1 324 + W2 263 + W3 333 cases 回归全过。 |
| `RUSTFLAGS=-D warnings` / 生产禁用项 | PASS | `cargo check -p richer-web --all-targets --offline` 0 warning；`src/` 无 `.unwrap()/.expect(/panic!/unreachable!/todo!/SystemTime/Date::now/.round()/unsafe/dbg!/assert!`；W3 时间只用注入 Clock（`iso_now(state.clock)`）。 |
| 依赖 / 依赖方向 / 零真实 DB 网络 | PASS | 无新外部 crate（`richer-web` 仅既有 path deps + `serde`/`serde_json`）；W3 仅向上复用 `richer-strategy`/`richer-analysis`/`richer-core`；测试全 FakeDb + 127.0.0.1 ephemeral loopback。 |
| Fixtures 结构 / 内容 | PASS（附 schema 扩展未入 spec） | 3 文件 / 333 cases：`registries.json` 28 + `strategy_library_endpoints.json` 90（HTTP 118）+ `validate_pack_cases.json` 215（`w3-validate/v1`）；333 unique id；HTTP 全带 `clock`/`db_calls`/`body_sha256`/`body_length`，`raw_body` hash/length 自洽；无 `divergence`/`js_baseline`；db_calls 仅 `strategy_library`/`experiments`。 |
| Recorder `--check` / oracles | PASS | `/private/tmp/qa-m6w3-rec`：`--check --slice all` 与 a090de8f **逐字节一致**（W1 324 / W2 263 / W3 333）；`--slice w3` 同；`--w2-oracle` 17/17；`--w3-oracle` 43/43。 |
| 独立 JS/Rust HTTP 差分（72 例） | **FAIL（B1–B4）** | 47 例逐字段一致（路由/优先级/编码常规/HEAD/include/列表/usage/delete/认证边界）；25 例差异，归并为 B1–B4。 |
| 独立 JS/Rust 纯函数差分（2245 例） | **FAIL（B2/非阻塞项）** | 2225 例 `valid/errors` 完全一致；15 例 JS 抛 TypeError（B4 + LIMITS 原型键）；5 例 `js_lte` 错误清单差异（非阻塞 N1）。 |
| Key sets 独立核对 | PASS | JS `getAvailableFactorIds` 490 / PreBuy 82 / GMGN 28 与 Rust `FactorKeySets::baseline()` 集合逐键 0 差。 |
| 真实 supabase-js wire 对比 | **FAIL（B1）** | GET 25 条 URL（含 list/usage/getById 多字符 id/update filter/delete）与真实 `@supabase/postgrest-js@2.93.3` **0 diff**；多列 order/select 清理/编码一致。**但 mutation body 使用 `serde_json::to_string`**：PATCH `"version":2.0`（JS `2`）；定义内浮点 `1e-6`/`1e20` 文本亦不同。 |
| 二进制 loopback 冒烟（真实 adapter） | 可用但暴露 B1 | `GET /health` 200；W3 注册表/列表/详情/创建/更新/删除 200/201；W4 `/api/case-collections` 404；真实 PATCH 经 curl 到假 PostgREST 的原始报文抓到 `"version":2.0`。 |
| 删除红线 / W1-W2 回归 | PASS | 未改 W1/W2 行为与红线；`w2_server` 仅把「W3–W8 404」断言从 `/api/strategy-library` 改为 `/api/case-collections`（W4），未削弱；W1 324 + W2 263 全过。 |
| 验收边界 / 台账 | 部分 | W3 11 路由全覆盖；W4–W8 404；无虚构 validate/import 路由；W3 fixtures 无额外 divergence 需求；schema `body_sha256`/`w3-validate/v1` 未写入 spec；a090de8f 时 PM 台账仍写 W1（后经 `921d413f` PM sync 更新为 W3 QA 进行中）。 |

---

## 1. 构建、测试与静态证据

快照：`git archive a090de8f | tar -x -C /tmp/qa-m6-w3`。

```text
cargo test -p richer-web --offline:
  parity.rs           4 passed / 0 failed   (W1 324 cases)
  w1_json_oracle.rs   3 passed / 0 failed
  w1_server.rs        3 passed / 0 failed
  w1_unit.rs         22 passed / 0 failed
  w2_parity.rs        2 passed / 0 failed   (W2 263 cases)
  w2_server.rs        3 passed / 0 failed
  w2_unit.rs         17 passed / 0 failed
  w3_parity.rs        3 passed / 0 failed   (W3 118 HTTP + 215 validate = 333 cases)
  w3_server.rs        3 passed / 0 failed
  w3_unit.rs         11 passed / 0 failed
RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline : Finished, 0 warning
cargo tree -p richer-web --depth 1 --offline :
  richer-analysis / richer-backtest / richer-core / richer-strategy (path)
  serde 1.0.230 / serde_json 1.0.157
cargo build -p richer-web --bin richer-web --offline : OK
```

- 生产源码禁用项扫描：`grep -rnE '\.unwrap\(\)|\.expect\(|panic!|unreachable!|todo!|unimplemented!|SystemTime|UNIX_EPOCH|Date::now|\.round\(\)|unsafe|dbg!|assert!' rust/crates/richer-web/src` → **0 命中**（`unwrap_or` 属 JS 缺省映射）。
- W3 文件：`src/w3/{mod.rs,registries.rs,strategy_library.rs}`；`app.rs` 在 W2 之后、pages 之前接入 `w3::dispatch`；literal GET 路由按 `/module-versions` → `/point-types` → `/sell-point-types` → `/:id` → `/:id/usage` 顺序显式匹配（并已断言）。
- 无新外部依赖/无 Cargo.lock 改动；`richer-web/Cargo.toml` 未改。W3 校验真正复用 `richer_strategy::strategy::validate::validate_pack`（`w3/strategy_library.rs:12,54`），无第二份 validatePack 实现；注册表数据来自 `richer-strategy` / `richer-analysis` / `richer-core` 既有模块。
- JS 基线一致性独立复算：`git diff --name-only 093732b3 a090de8f -- src` 为空（整个 `src/` 相对语义基线零漂移）。
- W1/W2 回归改动审查：`a090de8f` 对既有文件仅 3 处（`app.rs` 接入 W3 dispatch；`lib.rs`/bin `MIGRATION_STATUS`/help 文案 `M6-W1+W2+W3`；`w2/mod.rs` 将 `match_pattern`/`is_get` 放宽为 `pub(crate)`）；`w2_server.rs` 的 404 断言由 `/api/strategy-library` 改为 `/api/case-collections`（W4），属于切片边界正常更新，未削弱删除守卫或其他断言。

## 2. Fixtures 独立校验

### 2.1 结构、元数据与哈希

- 文件与数量：
  - `rust/fixtures/web/w3/registries.json`：`web-case/v1`，28 cases，全部 200，`db_calls: []`；
  - `rust/fixtures/web/w3/strategy_library_endpoints.json`：`web-case/v1`，90 cases（200×28 / 400×26 / 404×10 / 500×14 / 201×10 / 409×2），59 例含 DB 调用（select 53 / insert 13 / update 8 / delete 5；表仅 `strategy_library` 58 / `experiments` 21）；
  - `rust/fixtures/web/w3/validate_pack_cases.json`：`w3-validate/v1`，215 cases（validateLegs 115 / validateBurstCooldownSection 46 / validatePack 31 / validateExperimentPointTypes 23；valid=true 58 / false 157）。
- 333 条 id 全部唯一；HTTP 118 条全部带 `clock.now_ms>0`、`db_calls`、`body_sha256`、`body_length`；含 `raw_body` 的 HEAD 例（`body_length=0`）自算 sha256 与长度一致；`js_baseline`/`divergence` 全为 null（W3 无登记偏离，符合预期）。
- 独立 sha256（快照与 clone 一致）：`registries.json` `4efe84cf…`；`strategy_library_endpoints.json` `79ea3a35…`；`validate_pack_cases.json` `47a053c4…`。

### 2.2 Recorder 复跑（隔离 clone `/private/tmp/qa-m6w3-rec`，Node v23.4.0）

```text
--check --slice all:
  w1 {"health_api.json":11,"injection.json":1,"not_found.json":12,"body_errors.json":110,
      "static_headers.json":95,"pages.json":61,"auth.json":23,"cors.json":11}  (324)
  w2 {"experiment_crud.json":50,"create_experiment_validation.json":103,"data_read.json":55,
      "kline_refresh.json":16,"delete_guard.json":14,"position_analysis.json":25}  (263)
  w3 {"strategy_library_endpoints.json":90,"registries.json":28,"validate_pack_cases.json":215}  (333)
  → ok:true，W1/W2/W3 均为提交版逐字节一致
--check --slice w3 → ok:true（90/28/215）
--w2-oracle → total 17 / passed 17 / failed []
--w3-oracle → total 43 / passed 43 / failed []
```

### 2.3 独立探针（不只看研发测试）

独立工具全部在 `/private/tmp/qa-m6w3-probes/`（仅 /tmp，不随仓库提交）：

1. **JS 基线探针** `js_http_probe.cjs`：启动快照真实 `src/web-server.js`（express 真实中间件/路由/HEAD/编码），注入独立内存 PostgREST fake（每次 case 重置 state/errors/responses，记录调用），发真实 127.0.0.1 HTTP 请求。
2. **Rust 探针** `rust/crates/richer-web/examples/qa_w3_http.rs`（快照内临时文件）：同一批 cases 走 `WebApp::handle` + `FakeDb`，输出同构 JSON。
3. **纯函数探针** `gen_val_cases.cjs` + `qa_w3_val.rs`：2245 条正向/反向/畸形 JS 值（`$jsNumber` NaN/±Infinity/-0、`$jsUndefined`、数组/对象/原型键等）直接调 JS `StrategyLibraryService.validate*` 与 Rust `validate_*` 差分。
4. **真实 supabase-js wire 探针** `js_wire.cjs`：真实 `@supabase/postgrest-js@2.93.3` `PostgrestClient` 自定义 fetch 捕获 25 条 W3 请求（list/usage/getById 19 个特殊 id/insert/update/delete），与 Rust `db_http::build_request`（`qa_w3_wire.rs`）逐条对比。
5. **真实二进制 loopback 探针** `loopback_wire.cjs`：快照编译的 `richer-web` 二进制 + 假 PostgREST（127.0.0.1）实际跑 curl adapter，抓取真实请求报文。
6. **Key set 探针**：Node 直接 require JS `FactorBuilder`/`PreBuyCheckService`/`GmgnRiskCheckService`，与 Rust `constants_generated.rs` / `FactorKeySets::baseline()` 对比。

## 3. 逐块契约核对

| 块 | 结果 | 证据 |
|---|---|---|
| 路由表 / 11 路由覆盖 | PASS | 9 API 端点 + 页面 `/strategy-library`（W1 pages 既有 + `w3_server` loopback）；W4–W8（`/api/case-collections`、`/api/executors`、`/api/experiment/:id/metrics`）404；JS 路由文件仅九端点，**Rust 未虚构 validate/import HTTP 路由**（JS 无此路由，validate 仅内部纯函数）。 |
| 字面路由先于 `/:id` / 大小写 / 尾斜杠 / HEAD | PASS | `/module-versions`、`/point-types`、`/sell-point-types` 优先且零 DB（即使 DB 错/有同 id 行）；大小写不敏感（Express 默认）、尾斜杠可选、HEAD 空 body 保留 Content-Length；`/usage` 单段落 `:id`、`/:id/usage` 4 段正确。独立 probe 同时验证 `%6dodule-versions` 等**编码字面段**：JS（Express 先匹配原始路径）与 Rust 均未命中字面而落 `:id`，逐字段一致。 |
| 编码 id（正常 UTF-8/`%2F`/`%20`/`+`/`%2B`/NUL/CJK） | PASS（常规）；**FAIL（B3 畸形 percent）** | `a%2Fb`→`a/b`、`a+b`→`a+b`、`%2B`→`+`、`%20`→空格、`%00` NUL、CJK 均与 JS 一致；畸形 `%ZZ`/`%E0%A4%A`/`a%2`/`%C0%AF`/`%ED%A0%80` 见 B3。 |
| method guard / 未知路径 | PASS | PATCH collection、POST `/:id`、PUT collection、POST `/:id/usage`、深层段、额外段均 404 `{success:false,error:'Not found'}` 零 DB；HEAD 走 GET 路由（含 404 的 Content-Length 与 JS 一致）。 |
| `include=condition` query | PASS | 覆盖单值、`x,condition`、重复 query（JS `String(array)` 语义：`condition&foo`、`foo&condition`、空+condition、`condition,`）、`include[]=condition`、无值、`Condition` 大小写、编码 key `%69nclude`、`condition+`；与 JS 响应（含 4502/21330 字节两种形状）逐字节一致。 |
| module-versions / point-types / sell-point-types | PASS | PT333 29 类型、SPT8 7 类型、7 gates、lines、labels；键序、`condition` 缺省/按需、`<normal>` null、gates `weak_zhuang` `policyKey:null`/`kind:'pass'`、note/policy 展开、active `===true` 均与 JS 逐字节一致（28 fixtures + 独立 probe）。 |
| 列表 list | PASS | `created_at asc`、`buyLegCount/sellLegCount/usageCount`、`config.strategyId` 非空字符串计数（数组/字符串/数字/布尔/null/缺失 config 不误计）、definition 非数组/空/字符串/数组等形状、行缺字段/全 null 列（`raw_body` 与 CL 一致）、DB 错 500 文案与调用序（先 strategy_library select 后 experiments select）与 JS 一致。 |
| 详情 getById | PASS | 单行 200；缺行/DB 错均 fallback 404 `策略库条目查询失败: ...`（quirk）；多行同 id `.single()` PGRST116；编码 id/filters/single 与 JS 一致。 |
| 创建 POST | 大部分 PASS；**FAIL（B2/B4）** | name trim（含 U+3000/NBSP/BOM/U+0085/ZWSP 语义）、name 类型/空白/无 body/数组 body、description 强转正常类型（null/false/0/数字/嵌套数组/对象→`[object Object]`）、definition 缺失 vs null/字符串/数组、validatePack 多错误顺序、modules null/缺省/pointType 模块、201 body 仅 `id/name/version`、23505→409（原始未 trim name 文案）、PGRST116/其他 DB 错→500、写前 0 DB 等均一致；`1e400` 与 `{"toString":1}` 例外见 B2/B4。 |
| 更新 PUT | 大部分 PASS；**FAIL（B1/B2/B4）** | getById 先于 validatePack（缺行 500、存在+坏包 400、只 1 次 select）、expectedVersion 校验顺序（name→expectedVersion→definition）与 `Number.isInteger`（字符串/浮点/null/bool 400、负数/0/-0 接受）、版本 +1、`updated_at` 注入 Clock（含 NaN 时钟失败且只 1 次 select）、23505→409、版本不匹配 PGRST116→500 quirk、description 强转、filters `id+version` 顺序均与 JS 一致；**PATCH body 浮点文本 B1**、`1e400`/`toString` B2/B4。 |
| 删除 DELETE | PASS | 先扫 experiments 用量再 delete（顺序与 db_calls 精确）；不存在仍 200 usageCount 0 且发 delete；用量查询错 500 且无 delete；delete 错 500；编码 id；collection 路径 404；不返回 404（与 JS 同）。 |
| usage GET | PASS | 严格 `config.strategyId === id`、顺序保留、缺失 id→null、空/错 500 文案、`__proto__`/`constructor` 等字符串 id 正常计数、尾斜杠、POST/HEAD 方法行为与 JS 一致。 |
| 校验纯函数（validatePack / validateLegs / validateBurstCooldownSection / validateExperimentPointTypes） | 2225/2245 PASS；**FAIL（B2/B4 + N1/N2）** | 215 fixtures 全过；独立 2245 例差分中 2225 逐字一致（含 cards/sellPercentage/buyPhase/C84/sellDebounce 二选一/sellKind/pointType/signalGate 冲突与 recheck/八条件字段未知因子与语法/modules 注册表与键序/EPT 全分支与 cardQuota 未覆盖项）；差异见 B2/B4/N1/N2。**复用真实同一实现**：`validate_pack`/`validate_legs_value`/`validate_burst_cooldown_section`/`validate_experiment_point_types` 均在 `richer-strategy`，key sets 与 JS 490/82/28 逐键相同。 |
| DB 查询 shape / PostgREST wire | 抽象 shape PASS；**wire body FAIL（B1）** | list select 列/order asc、usage `select=id,config`、getById eq/single/Accept object、insert select/Prefer/Content-Profile、update PATCH filters `id/version` 顺序/select、delete 无 body/Content-Type；真实 supabase-js 25 条 URL/get 全部 **0 diff**（含 `.eq` 的所有保留字符编码与 select 空白清理）；**mutation body 数值文本不一致（B1）**。 |
| Loopback 冒烟 / auth / CORS | PASS | `w3_server` 3 测试：真实 TCP loopback、`/strategy-library` HTML、API_TOKEN 401/`?token=`/OPTIONS 204 与 ACAO/CORS；二进制 `GET /health` 200；W3 CRUD 经真实 curl adapter 成功；W4 404。 |
| 隐藏兜底 / stub / 假成功 / 弱断言 | 见 N4/N6 | W3 服务层真实走 `repo::exec`/`WebDb`；literal routes 零 DB 属 JS 行为；`rows_after_exec` 单行缺失回落 Null（正常 adapter `.single()` 必先报错，不可达）；测试弱断言 `contains("\"version\":2")` 与数值宽容相等掩盖 B1（N4）。 |

## 4. Blocking 问题（最小反例 / 期望 / 实际 / 依据）

### B1. 生产 PostgREST mutation body 用 `serde_json::to_string` 而非 JS `JSON.stringify`：PATCH update 恒发 `"version":2.0`（JS 为 `2`），浮点数文本不一致

- **最小反例 1（update version）**：
  - 请求：`PUT /api/strategy-library/pack-1`，body `{"name":"New","definition":{...},"expectedVersion":1}`，row version=1。
  - **JS/supabase-js 期望**（`PostgrestBuilder.ts` `body: JSON.stringify(this.body)`，`StrategyLibraryService.js:424-433` `version: expectedVersion + 1`）：PATCH body 含 `"version":2`。
  - **Rust 实际**（真实二进制 loopback 抓包 `/private/tmp/qa-m6w3-probes/loopback_wire.json`）：
    `PATCH /rest/v1/strategy_library?id=eq.pack-1&version=eq.1&select=id%2Cname%2Cversion`
    body `{"name":"New","description":"d2","definition":{...},"version":2.0,"updated_at":"..."}`。
  - 构造探针 `qa_w3_wire.rs` 与独立 supabase-js 抓包 `js_wire.json` 对照一致：Rust PATCH body `"version":2.0` vs JS `"version":2`；`expectedVersion=41` → `42.0` vs `42`；`expectedVersion=1e2` → `101.0` vs `101`；`expectedVersion=-0` → `1.0` vs `1`。
- **最小反例 2（定义内浮点文本）**：create/update definition 含 `{"a":1e-6,"b":1e20,"c":0.000001}`：
  - JS `JSON.stringify`：`"a":1e-7` 类；`"b":100000000000000000000`；`"c":0.000001`。
  - Rust `serde_json::to_string`：`"b":1e+20`；`"c":1e-6`（`qa_num_fmt.rs` 对照 `JSJSON`/`NODE` 输出）。数值语义相等但 wire 字节不同；`version` 是整数列（`scripts/sql/create-strategy-library.sql:34` `version int NOT NULL`），`2.0` 进入 PostgREST `json_populate_record` 存在被 PostgreSQL `int4` 输入函数拒绝（导致所有更新 400/500）的风险（本任务禁止真实 DB 联调，未实测）。即便可容忍，也违反 W2 已确立的「adapter wire shape mirrors supabase-js」验收口径（QA W2 B5-R 先例）。
- **依据**：
  - Rust `rust/crates/richer-web/src/db_http.rs:296-300` `Some(v) => match serde_json::to_string(v)`；`rust/crates/richer-web/src/w3/strategy_library.rs:201` `js::js_num_value(expected_version + 1.0)` 产生 `Number::Float`；`serde_json` 对整数值 f64 输出 `2.0`、对 `1e-6` 输出 `1e-6`。
  - 响应侧已有 ECMAScript 数值序列化器 `rust/crates/richer-web/src/jsjson.rs`（`number_to_string`，2.0→`2`、1e-6→`0.000001`），mutation body 未接入。
  - 规格 §0-3 JSON 序列化 / §5.2 update payload；JS `StrategyLibraryService.js:424-433` + `PostgrestClient` `JSON.stringify(this.body)`。
- **验证盲区（为何现有套件全绿）**：`w3_unit.rs:963` 仅断言 `body.contains("\"version\":2")`（`2.0` 也通过）；`tests/support/mod.rs:357-364` 数值比较把 `2.0` 与 `2` 判等；`body_sha256` 只校验响应体，不校验 DB 请求体。fixture `w3-update-ok` 的 `db_calls[1].body.version` 期望数值 `2`，解析后与 Rust `2.0` 相等。
- **修复**：`db_http.rs` mutation body 改用 `jsjson::stringify`（并确保非有限数按 `JSON.stringify` 输出 `null`）；`w3_unit.rs` 改为精确 body 字符串断言（至少 update 的 `"version":2` 以及带 `1e-6`/`1e20` 定义的 create/update）；补一条真实 supabase-js / curl loopback 线形断言（PATCH body 字节）。

### B2. JSON 数值溢出（`1e400`/`1e309`/超长整数）在 body parser 被替成 `null`，丢失 JS `Infinity` 语义，W3 校验 400 变 201 放行、description 变为空串

- **根因**：`rust/crates/richer-web/src/body.rs:517-582`（`parse_number`）对 serde_json 无法表示的有限 f64 范围外数字执行 `_ => Ok(Value::Null)`（注释只考虑最终 `JSON.stringify(Infinity)` 为 `null`，但 JS 在验证/强转阶段持有的是 `Infinity`）。W1 QA B4 只验证了中间件 status/body（无 body 消费路由），W3 首次深度消费解析后 body 暴露该差异。
- **最小反例（HTTP，全部合法 JSON）**：
  1. `POST /api/strategy-library` body `{"name":"x","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0","pointType":"...","buyPhase":1e400,"sellPercentage":1e400,"factorSellFilter":1e400}],"sellLegs":[...,"sellPercentage":1e400],"stallClose":1e400,"burstCooldown":1e400,"modules":1e400,"narrativeTriggerCondition":1e400+call...}}`：
     - **JS 期望**：400（逐例：`buyPhase` → `腿[0] buyPhase 非法值 null（T100…）`；`pointType` → `腿[0] pointType 绑定非法 null（T242…）`；`sellPercentage`/`factorSellFilter` → 已退役字段；`stallClose` → 未知顶层键+已退役；`burstCooldown`/`modules` → 段形状非法；`narrativeTriggerCondition + narrativeCallCondition` → C84 互斥），**0 insert**。
     - **Rust 实际**：上述 `buyPhase`/`pointType`/`sellPercentage`/`factorSellFilter`/`modules`/`burstCooldown`/`narrativeTrigger` 各自独立测试均 **201 创建成功并 INSERT**（`inf-buyPhase`/`inf-pointType`/`inf-sellPercentage`/`inf-factorSellFilter`/`inf-modules`/`inf-burst`/`inf-narrative`；探针输出 `/private/tmp/qa-m6w3-probes/{js_http,rust_http_raw}.json`）；`stallClose` 两方皆 400 但 JS 多出 retired 错误项。
  2. `description: 1e400` / `-1e400`：JS `String(Infinity || '')` → INSERT body `description:"Infinity"` / `"-Infinity"`；Rust body parser 变 `Null` → `description_string` → `""`（两方均 201，**落库数据不同**；`inf-desc`/`inf-desc-neg`）。
  3. `burstCooldown.check1Sec:1e400`：JS（`c1=Infinity`）报 `check1Sec 须为整数` **且** `check2Sec(30) 必须大于 check1Sec(Infinity)`；Rust（`c1=null`）**缺** order 错误。`check2Sec:1e400`：JS 仅报 `check2Sec 须为整数`；Rust（`c2=null`）反而多报 `check2Sec(null) 必须大于 check1Sec(15)`（`inf-burst-c1`/`inf-burst-c2`）。
- **依据**：JS `JSON.parse('{"v":1e400}').v === Infinity`；`StrategyLibraryService.js:123,141,181,132,169,255-287,315,398,428`；`validateLegs` 对 `pointType !== null` / `buyPhase != null` / `sellPercentage != null` / `factorSellFilter !== null/undefined` 均把 `Infinity` 视为非 null；规格 §5.1/§5.2 逐位复刻 JS 校验与强转；`body.rs:573-582`。
- **修复**：body parser 需在解析/校验期间保留非有限数字（例如内部哨兵 `$jsNumber Infinity` / 专用数值表示），仅在 `JSON.stringify` 输出（响应/请求体）时映射为 `null`；`JsVal`/`js::truthy`/`to_string_js`/`js_lte`/`JSON.stringify` 错误模板与 `description` 强转同步 JS Infinity 语义；补 W3 fixtures（至少 `pointType:1e400`、`description:1e400`、`burstCooldown.check1Sec:1e400`）与 W1 中间件回归断言。

### B3. 畸形 percent-encoded 路径参数：JS Express 路由解码抛错 → 500 `Failed to decode param '<raw>'` 零 DB；Rust 宽容解码 → 落 DB 并 200/404

- **最小反例**（全部 127.0.0.1 实测；探针 `js_http_probe.cjs` / `qa_w3_http.rs`）：
  - `GET /api/strategy-library/%ZZ`（state 含 `id:"%ZZ"` 行）：
    - **JS 期望**：`500`，body `{"success":false,"error":"Failed to decode param '%ZZ'"}`，`db_calls: []`。
    - **Rust 实际**：`200 {"success":true,"data":{"id":"%ZZ",...}}`，`db_calls: 1`（`eq id="%ZZ"`）。
  - `GET /api/strategy-library/%E0%A4%A`（不完整 UTF-8）：JS `500` `Failed to decode param '%E0%A4%A'` 0 DB；Rust `404` `策略库条目查询失败: ...` 1 DB。
  - `GET /api/strategy-library/a%2`：JS `500` `Failed to decode param 'a%2'` 0 DB；Rust `200` 返回 `id:"a%2"` 行（1 DB）。
  - `%C0%AF`（overlong UTF-8）、`%ED%A0%80`（代理项）：JS 均 `500 Failed to decode param '...'` 0 DB；Rust `404`（lossy 替换为 `\uFFFD`）并 1 DB。
- **依据**：Express/path-to-regexp `decode_param` 使用 `decodeURIComponent`，失败抛 `URIError` 交 Express 默认错误中间件（500 JSON）；Rust `w2/mod.rs:133-150`→`http.rs:145-168` 的 `percent_decode` 明确是「tolerant querystring.unescape」语义，对路径参数也原样保留/替换，不区分 malformed；规格 §5.2 路由契约（路径参数 = Express 语义）与 §0-2 错误信封。
- **修复**：路径捕获段应走严格 URI component 解码（`decodeURIComponent` 语义：非法 `%XX` 或不合法 UTF-8 抛错），并在 `match_pattern` 返回解码失败信号，由 dispatch 返回 Express 同文 `500 {"success":false,"error":"Failed to decode param '<raw>'"}` 且不调用 DB；补 W3 fixtures（`%ZZ`、不完整 `%E0%A4%A`、`a%2`、代理项）。该 helper 为 W2/W3 共用，修复后需回归 W2。

### B4. JS ToPrimitive TypeError 未复刻：`String()` 强转遇到自有不可调用 `toString` 的对象时 JS 500 零 DB，Rust 201 写入或返回校验结果

- **最小反例 1（create description）**：`POST /api/strategy-library` body `{"name":"n","description":{"toString":1},"definition":{合法包}}`：
  - **JS 期望**：`500 {"success":false,"error":"Cannot convert object to primitive value"}`，**0 DB/0 insert**（`String(description || '')` 在 `StrategyLibraryService.js:398` 抛 TypeError → 路由 fail 500）。
  - **Rust 实际**：`201 {"success":true,"data":{"id":"n7","name":"n","version":1}}`，1 次 insert，`description` 写入 `"[object Object]"`。
- **最小反例 2（leg 字段）**：`POST /api/strategy-library` 买腿 `{"condition":"tokenAgeSec >= 0","cheatCheckCondition":{"toString":1}}`，或卖腿 `narrativeTriggerCondition:{"toString":1}`：
  - JS：`String(leg.cheatCheckCondition || '')` / `String(leg.narrativeTriggerCondition || '')`（`StrategyLibraryService.js:132,169`）抛同文 TypeError → `500`，0 DB。
  - Rust：`JsVal::Object` 固定转 `"[object Object]"`（`richer-strategy/value.rs:454-470`），`js_or_empty_string` 视为非空；前者 `validatePack` 通过、`201` 写入（`create-toString-field`：JS 500 0 DB vs Rust 201 1 insert）；后者返回互斥错误（400）或按 buy/sell 分支返回结果，不抛错。
  - 同根源影响 `validateLegs` 直接调用（`{"condition":"tokenAgeSec >= 0","narrativeTriggerCondition":{"toString":1}}`：JS 抛 `Cannot convert object to primitive value`；Rust `valid:true`）。
- **依据**：JS `String(obj)` 触发 `ToPrimitive(hint string)`；当自有 `toString` 存在但不可调用且继承 `valueOf` 返回对象时，规范抛 TypeError（V8 文案 `Cannot convert object to primitive value`，Node v23.4.0 实测）；规格 §5.1 把 `String(x || '')` 写为判定语义；W2 QA B4 已按严格 V8 TypeError 口径要求过同类行为；此属 JSON 可直接构造输入（非不可达 schema），影响 create/update 写库与校验结果。
- **修复**：在 JS 值强转层实现 ToPrimitive 语义（对象带自有非函数 `toString`/`valueOf` 时返回 JS 同文 TypeError 信号），W3 路由/service 捕获后映射 500 同文错误且不落 DB（`description_string`、`validateLegs` 的 C84/cheat/conflicts 判定、错误消息中的 `JSON.stringify` 等）；至少先覆盖 `description` 与 `validateLegs` 的 `String(leg.field || '')` 三处；补 fixtures（description `{"toString":1}`、leg 字段 `{"toString":1}`、`validateLegs` 抛错）。

## 5. 非阻塞遗留 / 建议

1. **N1 `js_lte`/`js_relational` 的 ToPrimitive 语义不完整（`richer-strategy/strategy/value.rs:560-582`）**：仅当双方已是 `String` 才做字符串比较；对象/数组与字符串比较时 Rust 走 `ToNumber`（对象→NaN）得 false，而 JS 先 `ToPrimitive`（`[]→""`、`{}→"[object Object]"`）再按字符串比较。2245 差分中 5 例 `validateBurstCooldownSection`（`check1Sec:{}` + `check2Sec:""/"5"/"30"/[]/{}`）JS 多出 order 错误、Rust 无；例如 `check1Sec:{}`, `check2Sec:"30"`：JS 期望 3 条含 `...check2Sec(30) 必须大于 check1Sec([object Object])...`，Rust 仅 2 条。双方均 400，仅错误清单差异；建议修 `js_relational` 先做 ToPrimitive（数组/对象→String）再比较，并补 fixture。
2. **N2 `sellDebounce` 的 `LIMITS[k]` 原型链键（`StrategyEngine.js:63-73` / Rust `normalize.rs:486`）**：`sellDebounce:{"toString":1}`、`"constructor"`、`"__proto__"` 等键时 JS `LIMITS[k]` 取到对象原型（函数/对象）→ 解构抛 `TypeError: lim is not iterable`（HTTP 500）；Rust `normalize` 查显式表返回 400 `未知键 "toString"`。属 DIV-M3-001 已接受的「原型键查表差异」类，但该具体分支没有 jsOnly fixture 留痕；建议按 DIV-M3-001 补 jsOnly case 或修 normalize 的 own-property 判定（推荐修：原型键应同普通未知键）。
3. **N3 Fixture schema / 录制器 / 文档同步**：
   - `expect.body_sha256`、`expect.body_length` 与 `schema: "w3-validate/v1"` 未写入 spec §3.9/§12.2 的 schema 定义（W2 已启用 `body_sha256`；本次新增 `w3-validate/v1`）；建议补 spec/README 说明。
   - spec §12.2 建议 W3 纯校验 fixtures 放 `richer-strategy` 或共享 case id；实际仅落 `rust/fixtures/web/w3/validate_pack_cases.json`（无重复，可接受），建议 PM fixture-index 登记并由 spec 注记。
   - `record-web-fixtures.cjs:3462 w3ExpectFromManual` 为死代码（未被调用），可删；`assertBaselineClean` 路径清单未涵盖部分 W3 传递依赖（`market-maker-types.js`、`factor-sell-filter.js`、`stall-sell-leg.js` 等），虽本次独立核对 `093732b3..a090de8f src/` 零 diff，建议扩充清单。
   - a090de8f 快照的 PM 台账（`README.md`/`ledger.json`/`fixture-index.json`）仍停在 W1；后续 commit `921d413f`（PM sync）已补 README/ledger/fixture-index 至「W3 QA 进行中」。spec 文本未随 schema 扩展更新。
4. **N4 测试强度（B1 漏网根因）**：`w3_unit.rs:963` 的 `contains("\"version\":2")` 对 `2.0` 恒真；`tests/support/mod.rs:357-364` 数值宽容相等；`body_sha256` 只锁响应体不锁 DB 请求体。建议：update 断言完整 body 文本或 `body.as_deref()==Some(...)`；db_calls body 比较采用严格文本/规范化 ECMAScript 数值；并加一条真实 curl loopback mutation body 断言。
5. **N5 覆盖缺口 / 维护性**：
   - `validate_pack_cases.json` 无 `sellDebounce.byType`、`pointTypes.cardQuota` 用例（M1/M3 有独立覆盖，W3 引用同实现；建议纳入 W3 回归以防路由层回归）。
   - `w3/strategy_library.rs` 用 `FactorKeySets::baseline()`（richer-strategy 快照，FA 490 键与 JS 当前一致）；建议后续直接接 `richer-fa`（spec §13 列 `richer-fa`）或注明为基线冻结快照，防未来 FA 键新增校验漂移。
   - 模块路径实际为 `richer-web::w3::strategy_library`（对照 spec §5.3 建议 `richer-web::routes::strategy_library`）；与 W1/W2 `w1`/`w2` 目录风格一致，仅文档建议差异，不阻塞。
6. **N6 极小可达性 / 兜底**：
   - `list`/`get_usage`/`_usageCounts` 遇到 `experiments` 行本身为 JSON `null` 时：JS `row.config` 抛 TypeError（500）；Rust `js::prop(Some(row),...)` 返回 None 静默跳过/0。生产 PostgREST 行恒为对象，schema 不可达；建议与 `rows_after_exec` 的空行→`Null` 兜底一并评估（不新增静默兜底）。
   - 孤立代理项（`\ud800`）在 request name/description/definition 或 response 中的保留：沿用 DIV-M2-001 / DIV-M3-002 有损替换口径，未在本报告展开。
7. **W1/W2 既有非阻塞项**（br DIV-M6-007、corrupt Huffman 文案、并发语义/`localeCompare`/`RandomIds` 等）不在 W3 范围，保持跟踪。

## 6. 需修复 / 复验清单

1. **B1**：`db_http.rs` mutation body 改用 `jsjson::stringify`（非有限数按 JS `null`）；`w3_unit` 精确 body 断言 + curl loopback PATCH body 字节断言。
2. **B2**：body parser 保留 JS `Infinity` 语义（不提前折成 `null`）；覆盖 `validatePack`/`validateLegs`（pointType/buyPhase/sellPercentage/factorSellFilter/stallClose/burstCooldown/modules/narrative 互斥）、`description` 强转、`validateBurstCooldownSection` 关系比较；补 W3 fixtures 与 W1 中间件回归。
3. **B3**：`match_pattern` 捕获段严格 `decodeURIComponent`，malformed 返回 Express 同文 500 且零 DB；补 fixtures；回归 W2 `:id` 路由。
4. **B4**：实现对象 `String()` 的 ToPrimitive TypeError 语义（`description`、`validateLegs` 的 `String(leg.field || '')`）并映射 500 同文零 DB；补 fixtures。
5. 非阻塞 N1/N2/N4 建议同步收口（尤其 `js_lte` 与原型键 fixture、精确 body 断言）。

修复后需在隔离快照重跑：`cargo test -p richer-web --offline`（W1 324 / W2 263 / W3 333 + 新增）、`RUSTFLAGS=-D warnings`、recorder `--check --slice all` / `--w2-oracle` / `--w3-oracle`、上述 HTTP/纯函数/wire 独立探针回归。

## 7. 验收边界与留痕

- **W3 路由**：11 条全部在 `w3::dispatch`（9 API + 页面由 W1 `pages.rs` 既有），无遗漏；W4–W8 404 验证通过；W3 页面 fixture `w1-page-strategy-library` 通过。
- **fixture schema 扩展体**：`body_sha256`/`body_length` 为 W1/W2 既有扩展的延续（`support/mod.rs` 已支持并严格比对），`w3-validate/v1` 为新增纯函数文档 schema；不影响既有 W1/W2 fixture，当前允许使用但应补 spec 文档（N3）。
- **Divergence**：W3 fixtures 无 `divergence`/`js_baseline`，本次未发现需要登记为「有意偏离」的项目——B1–B4 均为应修复的 parity 缺陷；若 Lead 决定 B2/B3/B4 不修，必须先登记 DIV + 补 jsOnly/反证 fixture（B1 不建议豁免）。
- **红线**：未触碰删除实验/`setExperimentId`/RLS service key/DDL 先于重启等红线；W3 无新 DDL、无新外部依赖、无真实 DB/外网调用。
- **PM 台账**：a090de8f 快照中 `README.md`/`ledger.json`/`fixture-index.json` 未同步 W2/W3；`921d413f`（PM sync，晚于 W3）已更新 README/ledger/fixture-index 到「W3 QA 进行中/不标 PASS」；本报告判 FAIL 后应登记 B1–B4，待修复+复验后再标 PASS。

---

## 8. 复验 2（commit `790ce5b2`，2026-12-25）

**复验 2 最终判定：FAIL（B1–B4 闭合；新增阻断 B5/B6）。**

### 8.1 对象、变更范围与环境

- 对象：`git archive 790ce5b2` → `/tmp/qa-m6-w3-r2`；commit 含 W3 修复（B1–B4 + fixtures 491）及前置 W4 `35a5c229`（18 路由/245 cases）；spec sha256 复算仍 `50aab9aa3897dcffdb72b293280238420a34fd72e0e0a57aa527a169dfa34a1f`（未改）；JS 基线仍 `093732b3`（校验 `git diff 093732b3 a090de8f -- src` 为空）。
- 修复范围（`git show --stat 790ce5b2`，22 文件）：
  - B1：`richer-web/src/db_http.rs`（mutation body 改 `jsjson::stringify`）、`js.rs`（`js_num_value` 整值整数化/-0→0）、`repo.rs`（`json_body` 经 JS JSON.stringify→parse 规范化）、`jsjson.rs`；
  - B2：`body.rs`（±Infinity runtime 标记）、`js.rs`/`jsjson.rs`/`repo.rs`/`richer-strategy/strategy/value.rs`（`$jsNonFiniteNumber` 标记贯穿校验/强转，输出边界→null）；
  - B3：`http.rs` `decode_path_param` 严格 `decodeURIComponent` + `w2/mod.rs` `RouteMatch`/`route_params!` 接入 W2/W3/W4 全部 `:param`；
  - B4：`richer-strategy/{normalize,validate,value}.rs`（ToPrimitive/checked coercion、`thrown` 传播、原型键 LIMITS quirk、`js_lte` ToPrimitive）、`w3/{mod,strategy_library}.rs`（thrown→500 零 DB）。
- 隔离录制 clone：`/private/tmp/qa-m6w3-rec-r2`（`git clone --shared`，checkout `790ce5b2`，node_modules symlink）；独立探针目录 `/private/tmp/qa-m6w3-probes-r2/`；编译 target `/tmp/qa-m6-w3-r2-target`。

### 8.2 自动化、录制与回归证据

| 项目 | 结果 | 证据 |
|---|---|---|
| `cargo test -p richer-web --offline` | PASS | parity 4 / w1_json_oracle 3 / w1_server 3 / w1_unit 22 / w2_parity 2 / w2_server 3 / w2_unit 17 / **w3_parity 3（491 cases）** / w3_server 3 / **w3_unit 15** / w4_parity 3（245 cases）/ w4_server 2 / w4_unit 16；0 failed。 |
| `cargo test -p richer-strategy --offline`（受影响套件） | PASS | `condition_fixtures_parity` 3 / `strategy_engine_spec` 35 / `strategy_fixtures_parity` 3，0 failed。 |
| `RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline` | PASS | 0 warning。生产 `richer-web/src` 禁用项扫描 0 命中；`790ce5b2` 新增行无 unwrap/expect/panic/unsafe/SystemTime/Date::now（richer-strategy 既有测试/旧代码的 `unsafe`/`unwrap` 非本次新增）。 |
| 依赖 / 红线 | PASS | 无新外部 crate（`cargo tree` 仅既有 path deps + serde/serde_json）；无真实 DB/外网（仅 127.0.0.1 loopback）；删除红线/W1/W2 行为未触碰；无 DDL。 |
| Fixtures 结构（W3） | PASS | 3 文件 / **491 cases**：`registries.json` 28 + `strategy_library_endpoints.json` 160（HTTP **188**）+ `validate_pack_cases.json` 303（`w3-validate/v1`，含 30 条 `expect.thrown`）；491 unique id；HTTP 全带 `clock/db_calls/body_sha256/body_length`，`raw_body` hash/length 自洽；无 `divergence/js_baseline`；`registries.json` hash 未变（`4efe84cf…`），endpoints `fe124fdc…`，validate `eb59a37d…`。W1/W2 fixtures 与 a090de8f **零差异**；W4 3 文件 245 cases 在原位。 |
| Recorder `--check --slice all` | PASS | `/private/tmp/qa-m6w3-rec-r2`：W1 324 / W2 263 / W3 491（160/28/303）/ W4 245（102/137/6）**全部与 790ce5b2 提交版逐字节一致**。 |
| Recorder oracles | PASS | `--w2-oracle` 17/17；`--w3-oracle` **55/55**。 |
| 独立 HTTP 差分（92 例） | **FAIL（B5/B6）** | 80 例与 JS 逐字段一致（含 B1–B4 全部原反例 + 新 fixture 场景）；12 例差异 = B5（10：新 `$jsNonFiniteNumber` 碰撞 9 + 旧 `$jsUndefined` 碰撞 1）、B6（1）、探针序列化数值文本差异（1，生产 wire 另证一致）。 |
| 独立纯函数差分（2245 + 205 例） | PASS | 2245 例（含 15 条 JS 抛错）`valid/errors/thrown` **0 diff**；追加 205 条原型键（`toString/constructor/__proto__/hasOwnProperty/valueOf/__defineGetter__/toLocaleString/isPrototypeOf/propertyIsEnumerable` × null/对象/数组/`{toString:1}`/字符串/布尔 + `byType` + 关系比较对象/数组/字符串/Infinity + modules 原型键）**0 diff**。 |
| 真实 supabase-js wire 对比 | PASS | 25 条 W3 请求 vs `@supabase/postgrest-js@2.93.3`：URL/method/body **0 diff**；更新 PATCH body `"version":2`、definition 整数/浮点文本与 JS 一致。 |
| 真实 curl loopback（二进制） | PASS（B1）；B5 另见 | 快照编译 `richer-web` + 假 PostgREST：PATCH 原始报文 `"version":2`；create 浮点 `1.0/30.0` 报文字段 `threshold:1,cards:1,check2Sec:30`；W3 CRUD 200/201；W4 `/api/case-collections` 200；W4/W2 畸形 `%ZZ` 500 同文；W5 `/api/executors` 404；`/health` 200。 |
| 独立 JS 探针环境说明 | — | 复验末段工作树 `node_modules` 出现 iCloud dataless（个文件读 0 字节），未再补跑 3 条 HEAD/POST 畸形路径 JS 对照；该 3 条不计入结论，B3 已由 9 条 W2/W3/W4 实际 HTTP 对照 + 单测覆盖。 |

### 8.3 B1–B4 闭合核验

| 编号 | 状态 | 独立证据 |
|---|---|---|
| **B1 update/PATCH body + 浮点文本** | **闭合** | `db_http.rs:296-300` 改 `jsjson::stringify(v)`（`js_num_value` 整值整数化、`repo::json_body` 经 JS JSON.stringify→parse 规范化）；独立 `js_wire.json` vs `rust_wire.json` 25 条 0 diff：Rust update body `{"...","version":2,"updated_at":...}`；`w3_unit.rs:953-986` 精确 body 字符串断言（`2`/`0.000001`/`100000000000000000000`/`1e-7`）；`curl_loopback_put_mutation_body_uses_js_json_stringify` 真实 TCP loopback 抓包断言；二进制 loopback 假 PostgREST 抓到 PATCH `"version":2`、create 浮点字段归一。`qa_num_fmt` 输出 `JSJSON` 与 Node `JSON.stringify` 逐字相等。注：独立探针对 `create-extreme-floats` 的 `db_calls` 差异仅来自探针用 `serde_json` 打印 `Value`（`1e+20` vs JS `100000000000000000000`），生产 wire 与 fixture 严格比较均经 `jsjson`/JS 文本一致，非代码缺陷。 |
| **B2 `1e400`/Infinity 语义** | **闭合（数值语义）** | 独立 92 例中 `inf-desc/-neg/-bigint/-array/-object`、`inf-definition/pointType/buyPhase/sellPercentage/factorSellFilter/stallClose/burst/burst-c1/burst-c2/modules/narrative/cards/signalGate/sellDebounce/cheatCheckCondition/extra-field-insert/update/buyLegs-element/name/expectedVersion` 全部与 JS 逐字段一致（含 `description:"Infinity"/"-Infinity"`、`burstCooldown.check2Sec(30) 必须大于 check1Sec(Infinity)`、extra 字段在 DB 边界置 null）；`w3_unit.rs:187-252` 与 30 条 `thrown` 新 fixture 通过。**但 B2 引入的新标记键与用户 JSON 碰撞见 B5。** |
| **B3 畸形 percent 路径参数** | **闭合** | `http.rs:174` 严格 `decode_path_param`；W3/W2/W4 全部 11 条独立 HTTP 对照（`%ZZ`、`%E0%A4%A`、`a%2`、`%C0%AF`、`%ED%A0%80`，含 GET/PUT/DELETE、`/kline`、`/tags` 多段）均 JS/Rust **500 同文 `Failed to decode param '<raw>'`、0 DB**；常规编码（`%2F`/`%20`/`+`/`%2B`/CJK/emoji/NUL/`%25`）仍与原行为一致；非路由形状 `point-types/%ZZ` 404（`w3_unit`）；W2/W4 现有 263/245 fixtures 全过。 |
| **B4 ToPrimitive/原型键 TypeError** | **闭合（W3）** | 2245 + 205 纯函数差分 0 diff：`{toString:1}` 在 description、C84：trigger/call、cheatCheckCondition、signalGate conflicts、sellKind/passGate、sellDebounce 值/`byType`、burst c1/c2、数组含 `{toString:1}` 等均返回 JS 同文 `Cannot convert object to primitive value` / `lim is not iterable`；`{valueOf:1}` 正常回落 `[object Object]`；`toString:null` 语义、原型键 null 跳过、`byType`/原型键全部一致；`js_relational` 对象/数组/字符串比较 0 diff；W3 create/update 500 零 DB、update 先 select 后 500 与 JS 一致；`w3_validate` 303 含 30 thrown fixtures。**W2 create 路径 regressed 见 B6。** |

### 8.4 新增 Blocking 问题

#### B5. runtime `$jsNonFiniteNumber` 非有限数标记与用户 JSON 对象键碰撞：合法对象 `{"$jsNonFiniteNumber":"Infinity"}` 被误读为 JS `Infinity`，导致校验 201↔400、description 变形、DB/响应数据被改写为 `null`

- **根因**：`richer-strategy/src/strategy/value.rs:24,27-43,121` 用普通 JSON 对象 `{"$jsNonFiniteNumber":"Infinity"|"-Infinity"}` 作为 ±Infinity 内部标记（`runtime_nonfinite_number`），并在 `JsVal::from_json_value` 无差别解码；`richer-web/src/jsjson.rs:18`、`js.rs:45,101`、`repo.rs:210` 同样把任何同形对象当非有限数/在输出与 DB 边界改写为 `null`。客户端请求/DB 行中本来就能合法出现同名键，解析器未对用户输入逃逸或隔离；该标记也未写入 spec。
- **最小反例（独立 JS/Rust HTTP 实测，`/private/tmp/qa-m6w3-probes-r2/`）**：
  1. **校验结果翻转（201 vs 400）**：`POST /api/strategy-library` body `{"name":"n","definition":{<合法 buy/sell>,"burstCooldown":{"$jsNonFiniteNumber":"Infinity"}}}`：
     - **JS 期望**：`201`（JS 中 `burstCooldown` 是对象，仅 `$jsNonFiniteNumber` 未知键被 validateBurstCooldownSection 忽略，合法包，原样落库）。
     - **Rust 实际**：`400 {"success":false,"error":"burstCooldown 段形状非法（须为对象；{}=全默认启用）"}`、0 insert（`JsVal::from_json_value` 把它变成 `Number(Infinity)`）。
  2. **description 强转变形**：同一 body `description:{"$jsNonFiniteNumber":"Infinity"}`（或 `"-Infinity"`）：
     - JS：INSERT body `description:"[object Object]"`；Rust：`"Infinity"` / `"-Infinity"`（两方均 201，落库内容不同）。
  3. **DB 落库对象被静默改写为 null**：definition 买腿额外键 `extra:{"$jsNonFiniteNumber":"Infinity"}`（或 `extra:{"$jsUndefined":true}`，后者为 **a090de8f 既有** `repo::json_body` `strip_undefined` 同类问题）：
     - JS：INSERT body 保留对象原值；Rust：`json_body` 递归将其改为 `null`（`$jsUndefined` 时整个 `extra` 键被删除）→ 写入数据丢失/变形。
  4. **响应读取被改写**：`GET /api/strategy-library/m1` / 列表行 description/definition 含 `{"$jsNonFiniteNumber":"Infinity"}`：
     - JS：原样返回对象；Rust：`description:null` / `definition:null`（`jsjson.rs:18`）。
  5. **错误文案差异（均 400）**：`modules`/`pointType`/`sellDebounce` 用该对象时 JS 报对象相关错误（`modules.$jsNonFiniteNumber: 策略包 modules 携带未知模块名 ...`、`pointType 绑定非法 {"$jsNonFiniteNumber":"Infinity"}`、`sellDebounce 未知键 "$jsNonFiniteNumber"`），Rust 报 `null`/段形状非法/`必须是对象...实际 null`。
- **依据**：规格 §5.1/§5.2（JS 原始值语义、`validatePack`/`validateLegs`/`description` 强转）、§0-3/§0-6（JSON 序列化与缺失/null 语义）、§0-9（不得新增兜底）；JS 基线对普通对象 `String(obj)="[object Object]"`、`JSON.stringify` 保留对象原键。`JsVal::from_json_value` 与 `jsjson`/`repo::json_body` 的全局解码使该碰撞不仅影响 HTTP 校验/写入，也影响纯函数 `validate_*`（DB/JSON 对象直接传入）与 W2/W4 共用 Query/响应路径。
- **修复**：内部非有限数表示不得与合法 JSON 对象形状重合（例如自定义 `Value` 侧表/枚举；或在 body parser 解析对象时对用户键 `$jsNonFiniteNumber`/`$jsUndefined` 做可逆转义，解码仅在内部通道；`JsVal::from_json_value` 对来自 DB/fixture 的普通 JSON 不应猜测标记）。同时清理 `repo::json_body` 的 `$jsUndefined` 碰撞（无调用方使用 `undefined_marker`，建议移除或改为调用方显式通道）。补 fixtures：至少 `burstCooldown` 标记对象 201、description 标记 `[object Object]`、definition 额外键标记保留、GET 响应标记保留、modules/pointType 错误文案；并加 W2/W4 共用路径回归。

#### B6. W2 `POST /api/experiments` 引用包 `validatePack` 抛 ToPrimitive TypeError 时由 JS 500 变为 Rust 400 前缀文案（`790ce5b2` 引入的回归）

- **最小反例**：`POST /api/experiments` body `{"platform":"","trading_mode":"virtual","experiment_name":"n","strategy":{"strategyId":"11111111-1111-4111-8111-111111111111"}}`；`strategy_library` 行 `name:"pack-throw"`，definition 买腿 `{"condition":"tokenAgeSec >= 0","cheatCheckCondition":{"toString":1}}`（合法卖腿）。
  - **JS 期望**（`src/web-server.js:1046` 直接 `validatePack`，未 try/catch；外层 try 的 catch `:1113-1115` → `res.status(500).json({success:false,error:error.message})`）：`500 {"success":false,"error":"Cannot convert object to primitive value"}`；DB 仅 `strategy_library.select` 1 次。
  - **Rust 实际**（`w2/experiments.rs:1157-1176` 把 `pack_check.thrown` 拼进 `策略包 <name> definition 非法: ...` 并返回 400）：`400 {"success":false,"error":"策略包 pack-throw definition 非法: Cannot convert object to primitive value"}`；1 次 select。
- **依据**：JS 基线 `web-server.js:1040-1049, 1113-1115`；W2 规格 §4.2.3（校验链严格顺序/错误信封逐位复刻）与 §0-2；`790ce5b2` 在 `richer-strategy` 让 `validate_pack` 返回 `thrown` 后，W2 调用方未区分 thrown 与普通 invalid，导致既有 W2 路径行为改变（W2 263 fixtures 未覆盖此畸形包故未捕获）。
- **修复**：`w2/experiments.rs` 在 `!pack_check.valid` 分支之前判断 `if let Some(t) = &pack_check.thrown { return super::error_json(500, t); }`（零后续 DB、同文案）；补 W2 fixture（`pack definition` 含 own `toString` 对象）与回归断言；核对 `pointTypes` 分支（JS `validateExperimentPointTypes` 内 try/catch 捕获 resolve 异常，当前 Rust 无 thrown；保持）及其他 `validate_*` 生产调用方（`richer-cli` tools 非本次 W3 范围，但建议同样处理 thrown 与 JS 抛出语义）。

### 8.5 W1/W2/W4 回归与边界

- **W1**：324 fixtures + 22 unit + 3 server + 3 oracle 全过；fixtures 未改；`w1_unit` 仅随 B2 将 `1e400` 断言从 `null` 改为 runtime 标记 + JSON 输出 `null`，与 W1 HTTP fixtures 一致；无回归。
- **W2**：263 fixtures + 17 unit + 3 server 全过；fixtures 未改；`extra`/decode 改动未破坏正常路径（跨切片畸形参数 500 同文零 DB）；**但 B6 为真实 W2 行为回归**，需修。
- **W4**：245 fixtures（102 HTTP + 137 service + 6 serial）+ 16 unit + 2 server 全过；W4 fixture 未改；`route_params!` 接入 W4 全部 `:param`，畸形 `%ZZ`/`%C0%AF` 与 JS 500 同文零 DB；二进制 loopback `/api/case-collections` 200、启动 sweep PATCH 正常。
- **W3 路由/注册表/CRUD 原有契约**：独立 92 例中除 B5/B6/探针表示法外全部一致（路由优先级、HEAD、include 语义、编码常规、list/get/usage/delete、错误文案、`module-versions`/`point-types`/`sell-point-types` 字节形状）；`/api/executors` 等 W5+ 仍 404。
- **新 fixture 覆盖**：160 endpoints 新增 float 定义/update、`inf-*`（1e400 全字段 + description 各种形态）、`b4-*`（description/leg/signalGate/sellKind/passGate/sellDebounce 原型键）、`bad-percent-*`、`valid-percent-*`、编码字面降级；validate 303 新增 `inf-*`、`rel-*`、`throw-*`、`sd-bytype-*`、`pt-cardquota-*`；仍**无标记碰撞用例**（B5）与 **W2 create thrown 用例**（B6）。

### 8.6 非阻塞遗留（复验 2）

1. **`$jsUndefined` 标记碰撞（a090de8f 既有，非 790ce5b2 新增）**：`repo::json_body` 的 `strip_undefined` 会把用户 JSON 对象 `{"$jsUndefined":true}` 当内部 undefined：`extra` 键被删（独立 probe `undef-extra-key`：JS 保留对象、Rust 丢键）；无生产调用方使用 `undefined_marker()`。建议随 B5 一并清理（移除或显式通道），补 fixture。
2. **`richer-cli` 校验调用方**：M3 tools `strategy_tools.rs` 3 处 `validate_pack` 调用未显式处理 `thrown`（当前会把 TypeError 当普通 invalid；非 W3 范围，建议核对 JS 工具抛错/退出语义）。
3. **文档/测试**：`w3-validate/v1` 新增 `expect.thrown` 字段与 303 条结构、`body_sha256` 仍未写入 spec §12.2；`qa_num_fmt` 探针仍用 `serde_json` 打印 `Value` 造成数值文本假差（非产品代码；若保留探针建议改 `jsjson::stringify`）；`w3_parity` 已按 160/303 精确断言，B5/B6 补 fixtures 后同步计数。
4. **探针环境**：复验末段工作树 `node_modules` 部分文件出现 iCloud dataless（`dotenv/package.json`、`@supabase/postgrest-js/package.json` 读 0 字节），致使最后新增的 3 条 HEAD/POST 畸形路径未完成 JS 对照；此前 92 例 JS 结果与 25 条 supabase-js 抓包均完整可用，不影响 B1–B6 判定。

### 8.7 复验 2 结论与下一步

- **B1–B4 全部闭合**：独立 supabase-js 抓包 + 真实 curl loopback 证实 `version:2`/浮点文本；92 例 HTTP 差分证实 1e400 各字段与畸形 percent 各形态（W2/W3/W4）与 JS 一致；2245+205 纯函数差分证明 ToPrimitive/原型键/关系比较与 JS 逐位一致。
- **新增阻断 B5（`$jsNonFiniteNumber` 碰撞）与 B6（W2 create thrown 400/500）**，均为 `790ce5b2` 引入，需修复并复验：
  1. B5：隔离非有限数内部标记与用户 JSON（逃逸/专用类型，禁止 `JsVal::from_json_value` 对普通对象猜测）；清理 `$jsUndefined` 同类；补 W3 fixtures（burstCooldown 标记对象、description 标记、definition extra 标记、GET 响应、modules/pointType 错误）与 W2/W4 共用路径。
  2. B6：`w2/experiments.rs` thrown 优先返回 500 同文；补 W2 fixture 与回归断言。
- 修复后复验：`cargo test -p richer-web --offline`（W1 324 / W2 263+新增 / W3 491+新增 / W4 245）、`RUSTFLAGS=-D warnings`、recorder `--check --slice all` / `--w2-oracle` / `--w3-oracle`、独立 HTTP（含 B5/B6 反例）、真实 supabase-js wire、真实 curl loopback。

---

### 附：独立验证产物路径（仅 /tmp，不随仓库提交）

- 隔离快照（commit a090de8f）：`/tmp/qa-m6-w3`（`/private/tmp/qa-m6-w3`），Rust target：`/tmp/qa-m6-w3-target`
- 隔离录制 clone（checkout a090de8f）：`/private/tmp/qa-m6w3-rec`
- 测试/静态日志：`/tmp/qa-m6-w3-test.log`、`/tmp/qa-m6w3-clone2.log`、`/tmp/qa-m6w3-rec-check.log`、`/tmp/qa-m6w3-oracle.log`、`/tmp/qa-m6w3-w2-oracle.log`
- 独立探针脚本与输出：`/private/tmp/qa-m6w3-probes/`
  - HTTP：`http_cases.cjs` / `http_cases.json`、`js_http_probe.cjs`、`js_http.json`、`rust_http_raw.json`（72 cases）
  - 纯函数：`gen_val_cases.cjs`、`val_cases.json`、`js_val_out.json`、`rust_val_out.json`（2245 cases）
  - wire：`js_wire.cjs`、`js_wire.json`、`rust_wire.json`、`rust_wire.err`
  - key sets：`js_keys.json`
  - 二进制 loopback：`loopback_wire.cjs`、`loopback_wire.json`
  - 极端数字：`qa_num_fmt` 输出见 `/tmp/qa-m6-w3/rust/crates/richer-web/examples/qa_num_fmt.rs`
- 快照内临时 Rust 探针（未进仓库）：`rust/crates/richer-web/examples/{qa_w3_wire.rs,qa_w3_val.rs,qa_w3_http.rs,qa_num_fmt.rs}`
- **复验 2（commit 790ce5b2）**：
  - 隔离快照：`/tmp/qa-m6-w3-r2`（Rust target `/tmp/qa-m6-w3-r2-target`）；录制 clone：`/private/tmp/qa-m6w3-rec-r2`
  - 日志：`/tmp/qa-m6-w3-r2-test.log`、`/tmp/qa-m6-w3-r2-strategy-test.log`、`/tmp/qa-m6w3-r2-rec-check.log`、`/tmp/qa-m6w3-r2-w3-oracle.log`、`/tmp/qa-m6w3-r2-w2-oracle.log`
  - 独立探针与输出：`/private/tmp/qa-m6w3-probes-r2/`
    - HTTP 92 例（含 B1–B4 反例 + 9 个 `$jsNonFiniteNumber` 碰撞 + `$jsUndefined` 碰撞 + W2 create thrown + W2/W3/W4 畸形 percent）：`http_cases.cjs`、`js_http_probe.cjs`、`js_http.json`、`rust_http_raw.json`
    - 纯函数 2245 例：`gen_val_cases.cjs`、`val_cases.json`、`js_val_out.json`、`rust_val_out.json`；追加 205 原型键/关系比较例：`extra_val.cjs`、`extra_val_cases.json`、`extra_js_out.json`、`extra_rust_out.json`
    - wire：`js_wire.cjs`、`js_wire.json`、`rust_wire.json`
    - 二进制 loopback：`loopback_wire.cjs`、`loopback_wire.json`
  - 快照内临时 Rust 探针：`/tmp/qa-m6-w3-r2/rust/crates/richer-web/examples/{qa_w3_wire.rs,qa_w3_val.rs,qa_w3_http.rs,qa_num_fmt.rs}`（未进仓库）
