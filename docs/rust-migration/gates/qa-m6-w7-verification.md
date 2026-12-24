# QA 独立验证报告：M6 `richer-web` W7（监控与运维，12 路由 + 页面）

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：main `1390610fd`（W7 实现 `2ace187c2`）
- 规格：`docs/rust-migration/specs/richer-web/web-server-core.md` §0/§3/§4/§9/§11/§12/§13/§14（含 DIV-M6-002/004/005/006/008）；`specs/richer-backtest/tick-cache-writebuffer-stats.md` §4.3 HR1/HR2
- 隔离快照：`/private/tmp/qa-m6-w7`（`git worktree add --detach … 1390610fd`；未改 main 工作树代码/fixtures/spec；编译/测试/探针全在快照与 `/private/tmp/qa-m6-w7-target`，`CARGO_TARGET_DIR=/private/tmp/qa-m6-w7-target CARGO_BUILD_JOBS=2`；node_modules 只读引用 `/private/tmp/qa-w5-deps/node_modules`）
- 独立探针留档：`/private/tmp/qa-m6-w7-probes/`（自有 320 条 HTTP 差分 case、978 条纯函数随机/边界 oracle、缓存有状态探针、页面/认证 63 探针、真实二进制 loopback + 假 curl）
- 方法：官方 6 文件 171 fixtures 复核 + 自写 JS 基线↔Rust HTTP 差分（真实 `src/web-server.js` + 内存假 PostgREST / fake HttpFetch / fake fs）+ 独立纯函数 oracle + 有状态缓存/TTL/淘汰对拍 + 页面/认证/静态真实 HTTP 对拍 + 真实 `richer-web` 二进制（假 PostgREST，零真实 DB/外网）+ 全量回归与静态纪律扫描。未连真实 Supabase/外网；未改 main 其它文件；未 commit/push。

## 结论摘要

**W7：PASS（无阻断项）。** 12 路由（4 页面 + 2 挂载等价 + 6 API）契约、官方 171 fixtures、独立 320 条 HTTP 差分（289 吻合，31 条全为非真实域边缘/已登记偏离）、纯函数真实输入域 608/608 吻合、缓存 TTL/32 条淘汰与 JS 逐事件一致、页面/认证/静态/畸形 param 与 JS 一致、真实二进制 service key / wire / 生产 curl adapter（key 不进 argv、0600 临时配置、用完删除、exit28 超时映射）安全且正确；W1–W7 全量回归 148 测试 0 fail，`-D warnings` 0 warning，无新依赖/无 panic/unwrap/真实网络。

| 项目 | 结果 | 摘要 |
|---|---|---|
| 路由覆盖与顺序（12 路由） | PASS | `GET /api/events`、`DELETE /api/events/purge`、`GET /api/model-metrics`、`GET /api/model-metrics/:id`、`GET /api/experiment/:id/hourly-stats`、`GET /api/api-status` + 4 页面（`/experiment/:id/hourly-stats`、`/monitor`、`/model-metrics`、`/api-status`）；方法与路径/尾斜杠/大小写/多段 404 与 Express 一致 |
| 官方 W7 fixtures（6 文件 171 cases） | PASS | 结构 `web-case/v1`（纯函数 `w7-hourly-pure/v1`）、171 id 唯一、无宿主路径、无 `divergence` 字段；4 条 api-status 带 `js_baseline`（9 provider 基线，DIV-M6-006 预期）；`recorder --check --slice all` `ok:true`（W1–W7 全字节一致） |
| 独立 JS↔Rust HTTP 差分（320 cases） | 289 吻合 / 31 差（全部非阻断） | 正常/边界/错误/auth/空 DB/`{"toString":1}` 对象/`1e400`/标记对象/畸形 percent/页 45d clamp 全过；31 条为 AVE 文案、ANKR 非规范 URL、events 非有限 range/空行、hourly null 行、mm 超大 offset db_calls、apidance 0x/超大数（见 §3） |
| 纯函数独立 oracle（978 cases） | 真实输入域 608/608 PASS | 平台展开/热度阈值/小时分桶/合并/summary/窗口优先级/45d clamp/空态全过；224 条为原型键名、非规范日期串、非字符串 platform、非法 heat label 等非常规合成输入（见 §4） |
| 缓存 60s / 32 条淘汰 / 404 | PASS | 独立有状态探针 3 场景（TTL 边界、同刻 tie、按 `at` 最小淘汰、自淘汰级联、refresh 变体）与 JS 逐请求（fresh/cachedAt/重建集合）完全一致 |
| 页面 / 认证 / 静态 / 畸形 param | PASS（DIV 除外） | 63 条真实 HTTP 对拍：4 页面字节/头/尾斜杠/大小写/HEAD/404/畸形 percent、静态资源、API_TOKEN 矩阵全部与 JS 一致；仅 2 条登记 DIV（X 页 404 DIV-M6-002、D metrics 404 DIV-M6-004）与 5 条 set-cookie 单值比较形状差（语义同） |
| 真实二进制 loopback（W7 端点） | PASS | W7 全部端点经假 PostgREST 走通；`apikey`/`Authorization` 恒 `service key`；model-metrics `order=iteration_no.desc.nullslast`、events `count exact`/range/`in`、hourly 无 ORDER BY/单平台 eq/6h 窗口、purge DELETE `select=id` 等 wire 与 JS 一致；404/500 文案一致 |
| api-status 4 provider 矩阵 / 生产 curl | PASS | 顺序 `[apidance,ave,gmgn,ankr]`、静态 `checkedAt:null`、缓存/refresh/超时/HTTP/非数字/JSON/status!==1/en-US 千分位全过；假 curl 验证：key/URL 只在 0600 临时 `-K` 配置、argv 无 secret、请求后临时文件已删、`curl` exit 28 → `查询超时（>8000ms）`、无真实网络 |
| `cargo test -p richer-web --offline` | PASS | 干净快照：25 个测试二进制（24 running + doc-test）共 **148 测试 0 failed**（W1–W7；W7 parity 3 / server 3 / unit 8） |
| `RUSTFLAGS="-D warnings" cargo check --all-targets --offline` | PASS | EXIT=0，0 warning |
| 静态纪律 / 依赖 / DIV | PASS | W7 源码无 `unwrap/expect/panic/todo`、无系统时钟/真实网络泄漏；W7 commit 未改 Cargo.toml/lock；DIV-M6-002/004/006/008 行为与登记一致；DIV-M6-005 文案类差异同口径 |

---

## 1. 官方 W7 fixtures 复核

- 6 文件 / 171 cases / 171 唯一 id：
  - `events.json` 29、`model_metrics.json` 19、`auth.json` 10、`api_status_providers.json` 28、`hourly_stats/http.json` 18、`hourly_stats/pure.json` 67（`schema:"w7-hourly-pure/v1"`）。
- 结构检查（独立脚本）：HTTP 用例均含 `request/env/clock/fake_db/expect`，`clock.now_ms>0`，`expect` 带 `body_sha256`/`body_length`（`$errorPresent` 约定除外），无宿主路径（`/Users/ /private/ /home/ C:\ Desktop`），无 `divergence` 字段；仅 `api_status_providers.json` 4 条（default-env/all-ok/cache-steps/cache-expiry-boundary）带 `js_baseline`（记录 JS 基线 9 provider 的 `providerIds/fresh/cachedAt`，供 DIV-M6-006 对照；`w7_parity` 断言长度 9，属预期元数据、非 divergence 字段）。
- 可复现性：隔离快照内 `node scripts/rust-parity/record-web-fixtures.cjs --check --slice all` → `ok:true`；W1 324 / W2 282 / W3 505 / W4 264 / W5 223 / W6 78 / **W7 171** 全部逐字节一致。
- 官方 parity 测试全过：`w7_parity` 3 函数（104 HTTP cases 严格 `db_calls/body_sha`、67 纯函数 cases、结构反例断言）。

## 2. 独立 JS↔Rust HTTP 差分（320 cases，`/private/tmp/qa-m6-w7-probes/extra_fixtures`）

自写 4 组 320 条（events/purge 70、model-metrics 44、hourly 75、api-status 131），用真实 JS 基线（内存假 PostgREST + fake fetch + fake fs + 冻结时钟）录制，经 Rust `WebApp`+`FakeDb` 同 case 逐字段比较（status/json/body 哈希长度/db_calls/http_calls/headers）。**289 吻合 / 31 差分**，差分全部归入非阻断边缘或已登记口径：

- **通过的关键边界（节选）**：
  - events：排序/`count exact`/链修正（`'all'`/大小写 `'ALL'`/空串/null/缺字段/重复实验 last-wins/数字或布尔 id/数组 id 不匹配）、筛选组合与重复 query 数组、`limit=0/-0/+2/ 3 /0x10/0b10/1e2/2abc/9223372036854775807`、`offset` 负数/重复/空格、空表/DB 错/experiments 查询错忽略、summary/details 原样透传（叙事 enrich 停用 DIV-M6-002）、HEAD/路径大小写/尾斜杠/多段 404；purge：`purgeAll` 真值（true/字符串/数组/对象/`1e400`）、`keepHours` 字符串/布尔/数组/对象/标记对象/小数/0/负/null/缺失/`12abc`/`0x10`/`1e2`/`1e15`/`1e400`、body 数组/raw null/raw 字符串、400 文案、cutoff ISO（严格 `<` 边界）、假 DB 实际删除后 GET 读回（keep 24h 保留恰在 cutoff 行、purgeAll 清空）、DELETE 路径尾斜杠/错方法 404。
  - model-metrics：`iteration_no desc.nullslast`（含 null/0/负/小数/字符串混合排序）、`status` 过滤/空/数组、limit 上限 500/0/负/hex/`abc`/数组/501/巨大、offset 负/非法/hex/数组、`count:null`/覆盖 count、空表、GET 单条（`%2F/%20/%00/Unicode` 解码、尾斜杠、0 行/多行 500 文案、行 null/scalar 响应覆盖）、DB 错文案、HEAD/路径边缘。
  - hourly：平台 `both/gang/flap/缺省/非法/数组/数字`、token 实际平台并集（含历史 gang、忽略非法平台、缺平台回落 fourmeme）、无效 `discovered_at` 不并入平台集、源实验 id 字符串/数字/布尔/空、token 分页 999/1000/1001/第 2 页错、毕业查询 6h 分片边界（左闭右开/跨片/区间末点排除）、3 次重试成功/失败（失败降级 `platformErrors` + `grad=null/heat=null/total=null`，双平台失败）、count null/对账失配/`count>1000` 二分、≤1s fail-loud（500ms/999ms）与 2s 正常拆分、count=1000 满页不拆、响应行缺字段/缺 token、小时行 null、元数据 404 文案（含 `（message）` 尾）、`start/end` 各来源优先级/空串/日期/带时区/非法/`start>=end`/缺失字段/null 字段、config `null/string/array`、backtest `null/string/数字 ms`、refresh 9 种真值变体、路径边缘（空 id/多段/畸形 percent/大小写/尾斜杠/HEAD/POST/`%2F` id 解码）、**45d clamp 三边界（恰 45d / +1ms / +1ms 非整点）body 哈希与长度逐字节一致**。
  - api-status：key 提取（空匹配后有效、换行/制表/NBSP 空白、无空格、双引号拒、缺文件/目录、未闭合、`apiKey:apiKey:` 重叠）、apidance 数值/边界/trim/全角/科学计数/负数/大数/null HTTP 状态/body 切片/错误/timeout/未配置响应、AVE unconfigured/空 key/空格 key/JSON 形状/status 数值 vs 字符串/HTTP 状态/坏 JSON/timeout/缺失 response、静态 gmgn/ankr 配置真值、**43 个 ANKR URL 样例**、invalid URL 带/不带动态 provider 的调用、缓存 TTL 边界（59999/60000ms）/refresh 变体（`1/true/TRUE/空/数组`）/cachedAt、方法/路径边缘。
- **31 条差分分类**（全部非真实 DB/正常外部响应域）：
  1. **events 14 条**：
     - 非有限 range（`limit=''/'abc'/'Infinity'`、裸 `?limit`/`?limit&offset=1`/`?limit=&offset=`）与 `limit/offset` 超 `i64`（`1e21`、`9223372036854775808+`）：Rust 直接 500 `Requested range not satisfiable` 零 DB；JS 内存 fake 因 `slice(NaN/1e21)` 返回 200 空页（`pagination.limit/offset` 为 null/1e21）。真实 PostgREST 对 `Range: 0-NaN` 等非法范围会 416→路由 500，Rust 行为与生产口径一致；但官方 fixtures 未覆盖、与假 DB 录制器口径不同（建议补 fixture/DIV 说明）。
     - `limit/offset` 恰超 `i64` 边界（`9223372036854775807/…808`）响应 200 一致，仅假 DB `db_calls.range` 数值表示不同（Rust 饱和 `i64::MAX` vs JS f64 舍入 `9223372036854776000`）。
     - `experiment_events` 行含 `null`：Rust 跳过 null 行 200；JS `e.experiment_id` TypeError→500（真实 DB 行恒对象）。
  2. **model-metrics 2 条**：`offset` 超 `i64`（`1e21`/`…808`）响应一致，仅假 DB `db_calls.range` 数值表示不同（Rust 饱和 `i64::MAX`）。
  3. **hourly 1 条**：假 DB `wss_events` 行含 `null`：JS fake 项目投影抛 TypeError→该平台降级 `platformErrors`+grad null；Rust 跳过 null 行正常计数（真实 DB 行恒对象）。
  4. **api-status 14 条**：
     - `apidance`：`text='0x10'` Rust `parseInt`（radix None）得 16 vs JS `parseInt(text,10)` 得 0（**W7-N3**）；30 位大数 `toLocaleString` 分组：JS 用最短十进制 `1,000,…(30 个 0)`，Rust `{:.0}` 打印 f64 精确二进制十进制 `1,000,000,000,000,000,019,884,624,838,656`（balanceValue 均为 1e30）。
     - AVE 坏 JSON：`null`（JS `Cannot read properties of null (reading 'status')` vs Rust `health status=undefined`）、BOM、尾随字符、两个 JSON 文档（JS `JSON.parse`/TypeError 文案 vs Rust serde 文案；状态/形状/其余 provider 均同；属 §9.4 `$errorPresent`/DIV-M6-005 文案类口径）。
     - ANKR `new URL(...).host` 样例：`ipv4-short`（`127.1`→JS `127.0.0.1`）、`ipv4-hex`（`0x7f.1`→`127.0.0.1`）、`host-percent`（`ex%61mple.com`→`example.com`）、`idn`/`wss-unicode`（→punycode `xn--…`）、`backslash-path`（JS 把 `\` 当路径分隔→host 正常；Rust `Invalid URL` 500）、`newline-inside`（JS URL 解析剥离换行→200；Rust 500）、`file:///tmp/x`（JS host `''` 合法；Rust `Invalid URL` 500）。（W7-N5）

## 3. 纯函数独立 oracle（978 cases）

自写 JS oracle（`pure_oracle.cjs`，加载快照 JS 服务）+ Rust 探针（`examples/qa_w7_pure.rs`），覆盖 `expandPlatforms`/`computeHeatLabel`/`bucketTokensByHour`/`bucketGraduationsByHour`/`buildHourSeries`/`mergeHourBuckets`/`buildSummary`，含随机与边界：

- **真实输入域核心 608/608 完全一致**：标准 ISO（Z/`±HH:MM`/毫秒/微秒截断）、数字 ms、字符串/null/缺失/非法时间、正常/缺失/null/空缺平台、失败平台 null 传播、窗口整点/非整点/1ms/负时间戳/跨年闰日、platformList 缺省/空/重复/子集/未知平台、merge 粒度 1/2/3/4/6/8/12/24/48/168/0/负/小数/字符串/null/布尔/数组/对象、45d 内部窗口、summary 平手与全 null/缺失 total/grad null 等全套逐字段一致。
- **非常规合成输入 224 条差异**（均非真实 DB/平台域，详见 `/private/tmp/qa-m6-w7-probes/pure_fails.json`）：
  - 原型键名（`constructor`/`toString`/`__proto__`/`hasOwnProperty`/`valueOf` 作为 scope/platform 名）：JS 对象原型链泄漏（`HEAT_THRESHOLDS['constructor']` 命中函数 → cold；`h.platforms['constructor']` 继承对象 → gradTotal null；`heatCounts` 写入 `"function Object()…": null`），Rust 按显式映射/自有键处理（175 + 9 + `__proto__` 平台格 1 条）。
  - 非规范日期串：前后空格、无时区（JS 本机 Asia/Shanghai 本地时间 vs Rust UTC，属 W6 已记录 time_fmt 继承口径）、`T24:00:00Z`（JS 接受为次日 0 点，Rust 拒绝）、数字串 `'0'/'123'`/数组日期等（约 38 条）。
  - 非字符串 platform（数字/布尔/数组/对象）在 JS Map 中保留原始键类型、Rust 统一字符串化（JSON 输出键形态差异）；`buildSummary` 未知 heat label（JS 写入 `"weird": null`，Rust 忽略）；字符串数字 newTokens/`gradTotal` 的 JS 字符串拼接 quirk。
- 研判：核心业务域无差异；上述均属纯函数边界合成输入，不支持真实 DB 列/平台常量，非阻断。

## 4. 缓存 TTL / 32 条淘汰有状态对拍

独立 JS 探针（`cache_oracle.cjs`，替换 `_build` 计数）与 Rust 探针（`examples/qa_w7_cache.rs`，FakeDb 调用计数 + 可调 Clock），3 场景 114 次请求：
- 32 条满容量、第 33 条按最小 `at` 淘汰；同刻 tie 淘汰先插入者；插入时间早于现存条目时立即自淘汰；淘汰后重建引发级联淘汰；TTL 严格 `<60000`（59999 命中、60000 重建）；`refresh` 强制重建。
- 结果：重建序列（37/36/36）与每一步 `fresh`/`cachedAt` **全部与 JS 逐请求一致**。

## 5. 页面 / 认证 / 静态 / 畸形 param 真实 HTTP 对拍

63 条请求（42 无 token + 21 API_TOKEN=T；真实 JS web-server 与 Rust `Server` loopback 同请求）：
- W7 4 页面（`/experiment/:id/hourly-stats` 11839B、`/monitor` 14321B、`/model-metrics` 6073B、`/api-status` 10696B）状态/字节 sha256/Content-Type/Cache-Control/Accept-Ranges/Vary/ACAC/Content-Length 全一致；尾斜杠、大小写、HEAD（body 空+Content-Length）、POST/PUT/DELETE→404 JSON 一致。
- 畸形 percent：`/experiment/%ZZ/hourly-stats`→500、`%E0%A4%A`→500、`abc%ZZdef`→500（文案/字节一致，W5 页解码修复生效）；`%00`/`a%2Fb`/`%2e%2e`→200；`/monitor/%ZZ`、`/model-metrics/%ZZ`、`/api-status/%ZZ` 额外段→404 JSON；`/static/js/%ZZ`→404；`/experiment//hourly-stats`、多段、`/experiment/exp-1/hourly-stats/extra`→404。
- 静态：`monitor.js`/`model_metrics.js`/`experiment_hourly_stats.js` 字节、`text/javascript; charset=utf-8`、`?v=` 查询、缓存头一致。
- 认证：5 个 W7 入口页面/API 无 token→401（页面 `text/html; charset=utf-8` 文案一致，API JSON `{error:…}` 无 `success`）；`?token=T`→200 + `Set-Cookie: api_token=T; Max-Age=604800; Path=/; Expires=Fri, 01 Jan 2027 00:00:00 GMT; HttpOnly; SameSite=Strict`；错/空/重复 token→401；Cookie 命中/错；静态资源绕过认证；`DELETE /api/events/purge`、`/api/events`、`/api/model-metrics` 401。
- 仅 2 条登记偏离（`/news-monitor` JS 200→Rust 404 DIV-M6-002；`/api/experiment/x/metrics` JS 500→Rust 404 DIV-M6-004）与 5 条 `set-cookie` 在 JS 原始 socket 解析为单元素数组 / Rust 字符串的比较表示差（值逐字相同）。

## 6. 真实 `richer-web` 二进制 loopback

- 构建 `debug/richer-web`，临时 `--repo-root` + 假 PostgREST（`/private/tmp/qa-m6-w7-probes/fake_postgrest_w7.cjs`，记录全部请求）；未连真实 DB/外网。
- 端点：`/api/events?limit=2`、筛选/链修正、`/api/model-metrics?limit=2&status=ok`、`/api/model-metrics/m1`、不存在 500 文案、`/api/experiment/exp-w7-1/hourly-stats` 200、不存在 404 文案（含 `（JSON object requested, multiple (or no) rows returned）`）、`/api/api-status?refresh=1` 4 provider、purge `keepHours` 200/cutoff、`purgeAll` 200/deleted 0、`keepHours=0` 400。
- wire 核查（假 PostgREST 日志）：所有 DB 请求 `apikey`/`Authorization: Bearer` 恒 `SUPABASE_SERVICE_KEY`（红线③）；events `select=*&order=created_at.desc&count exact`/offset/limit/`in.(…)`；model `order=iteration_no.desc.nullslast`；hourly `experiments` 单行、`experiment_tokens` order+range 1000、`wss_events` 无 `order`、`kind=eq.graduation&platform=eq.fourmeme` 单平台 eq、`gte/lt` ISO、`limit=1000`、`Prefer: count=exact`；purge DELETE `select=id` + `created_at=lt.…`/`id=neq.000…`。
- 生产 `CurlHttpFetch`（PATH 注入假 curl 捕获 argv/配置/退出码）：`apidance` 与 `ave` 请求 URL/header 写入 0600（`mode=600`）临时 `-K` 配置，**argv 无 URL/key**，请求结束 `TMPDIR` 无遗留临时文件；正常返回 200（`92,651 次`、AVE `api v1`）；假 curl exit 28 → 两 provider `status:"error", error:"查询超时（>8000ms）"`，临时文件同样清理。测试侧 W7 单测/loopback/recorder 全部注入 `FixtureHttp`/fake fetch，默认 `NoNetworkHttp`，零真实网络。

## 7. api-status 矩阵与 DIV 登记核对

- 官方 28 cases + 额外 131 cases 覆盖：4 provider 固定顺序 `[apidance,ave,gmgn,ankr]`（9→4 DIV-M6-006，js_baseline 留 9 项对照）、静态 gmgn/ankr `checkedAt:null` + configured 布尔、apidance 阈值（≤1000 critical/≤5000 low/边界 1000/1001/4999/5000/5001/0/-1）、非数字/非 2xx/超时/缺 key、AVE ok/status!=1/非 2xx/未配置/坏 JSON/$errorPresent、ANKR 非法 URL→500（无 provider 包装、无（无 key 时）网络请求）、60s 缓存命中零 fetch/`refresh=1|true` 绕过/`cachedAt`、en-US `92,651 次`。
- 与 DIV 核对：DIV-M6-002（events 去 enrich、X 页 404）✓；DIV-M6-004（metrics 404）✓；DIV-M6-005（AVE/JSON 文案不逐字——注意登记 module 写的是 `ave-api-client`，api-status 的坏 JSON/TypeError 文案由 spec §9.4 `$errorPresent` 约定覆盖，建议 Lead 在 DIV-005 描述顺带注明或另注）；DIV-M6-006（4 provider）✓；DIV-M6-008（DB adapter curl 安全模式）✓；api-status 的 `CurlHttpFetch` 采用同一安全模式与同一 `-K`/0600/exit28 规则（建议 DIV-008 文案补充覆盖 api-status adapter，纯文档项）。

## 8. 回归、警告与静态纪律

- 干净快照（`/private/tmp/qa-m6-w7-clean`）`cargo test -p richer-web --offline`：**148 passed / 0 failed**（25 个测试二进制：W1 28、W2 26、W3 22、W4 26、W5 12、W6 16、W7 14〔parity 3 / server 3 / unit 8〕、公共 parity 4）。
- `RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline`：EXIT=0，0 warning。
- 静态纪律：`src/w7/*.rs` 与改动的 `app.rs/db.rs/db_http.rs/repo.rs` 无 `unwrap(`/`expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!(`；无 `SystemTime/Instant`；W7 源码唯一外呼为生产 `CurlHttpFetch`（只由二进制注入）/DB curl adapter（DIV-M6-008），测试无真实网络；无 `Date.now` 泄漏（时钟经 `WebClock` 注入/缓存 TTL/窗口 now）；无叙事/Twitter/Jev/OPB 等停用模块引用；W7 commit `2ace187c2` 未改 `Cargo.toml`/`Cargo.lock`，无新依赖。

---

## 9. 问题清单（阻断 / 非阻塞 / 继承）

### 阻断项
- **无。**

### 非阻塞项（建议后续小任务处理；其中 N1–N3 为显式契约偏差，请 Lead 裁定是否升格）
- **W7-N1（HR2 显式偏差）**：毕业查询 3 次重试之间缺少 JS 的 `sleep(1000)`（`ExperimentHourlyStatsService.js:443` `if (attempt < GRAD_ATTEMPTS) await sleep(1000)`；backtest spec §4.3 HR2 与 B8 明确「1 初试+2 重试、前两次失败 sleep 1000ms」，§13 要求 Sleeper trait 注入）；Rust `fetch_grad_window_once` 立即连发 3 次、无 Sleeper 注入。对静态错误序列的输出/调用次数一致，但真实瞬断（持续 <2s）下 JS 有恢复窗口而 Rust 会直接降级该平台 grad=null。未登记 DIV。
- **W7-N2（§9.4 显式偏差）**：`/api/api-status` 两个动态 provider 在 Rust 中**串行**执行（先 apidance 后 ave），JS 为 `Promise.all` 并发；单 provider 超时 8s 仍各自生效，但两者同时慢/超时时总耗时最多 16s（JS ~8s）。输出与缓存一致。
- **W7-N3（§9.4 显式偏差）**：apidance 余额解析用 `js_parse_int(..., None)`（ECMAScript parseInt 自动识别 `0x`）而 JS 为 `parseInt(text.trim(), 10)`；响应文本 `'0x10'` 时 Rust 得 16、JS 得 0（**实测差分**）。正常十进制响应不影响。另 `format_locale_number_en_us` 对 >2^53 大数按 f64 精确十进制 `{:.0}` 分行，与 JS `toLocaleString` 最短十进制不同（响应文本差异，实测 `1e30`）。
- **W7-N4（已接受口径）**：api-status AVE 畸形 JSON 文案（含 `null` 的 TypeError 文案、BOM/尾随/双文档 JSON.parse 文案）与 JS 不逐字；状态/形状/其余 provider 一致，属 §9.4 `$errorPresent` / DIV-M6-005 类。DIV-M6-005 module 为 `ave-api-client`，api-status 未单列，建议文档注记。
- **W7-N5**：`parse_url_host` 为 Node `new URL().host` 的子集：IPv4 简写/十六进制规范化为点分十进制、host 百分号解码、IDN punycode、反斜杠/内嵌换行处理、非特殊 scheme 空 host（`file:///…`）与 Node 不一致（实测 8 例）。BSC WSS 常规 URL（含默认端口/大小写/用户信息/IPv6/尾斜杠）一致。
- **W7-N6**：`/api/events` 对非有限 range（空/`abc`/`Infinity`/裸 `?limit`）与超 `i64` 上限直接 500 `Requested range not satisfiable` 且零 DB 调用；JS 内存假 DB 录制口径为 200 空页（limit/offset=null）。与真实 PostgREST 416→500 的生产行为更接近，但官方 fixtures 未覆盖；建议补 fixture 或 DIV/说明。
- **W7-N7**：`/api/events` 假 DB 行含 `null` 时 Rust 跳过并 200，JS 抛 TypeError 500（真实 DB 行恒对象）。
- **W7-N8**：hourly 假 DB `wss_events` 行含 `null` 时 Rust 跳过该行，JS fake 投影抛 TypeError 致整平台降级 `platformErrors`（真实 DB 行恒对象）。
- **W7-N9**：`/api/model-metrics` `offset` 超 `i64` 时响应一致，但假 DB `db_calls.range` 数值为 Rust 饱和 `9223372036854775807` vs JS f64 舍入 `9223372036854776000`（仅记录差异）。
- **W7-N10**：hourly 纯函数非常规合成输入差异（原型键名 scope/platform、无时区/前后空格/`T24:00`/数字串日期、非字符串 platform 的 JS Map 键类型、未知 heat label、字符串数字 `+=` 拼接 quirk）；真实 DB/平台域无差异。其中日期解析类属 W1 `time_fmt` 继承，时区差为 W6 已登记口径。
- **W7-N11**：文档/台账同步项：W7 commit 未更新 `docs/rust-migration/{ledger.json,fixture-index.json,test-matrix.json}` 的 W7 登记（与 W6 同类 PM 待办）；`w7/hourly_stats/pure.json` 使用自定 schema `w7-hourly-pure/v1`（spec §9.5/§12.2 未定义该 schema 名，建议补记）；`api_status_providers.json` 4 条 `js_baseline` 属 DIV-M6-006 基线元数据（非 divergence 字段），建议 spec §12.2 明确允许。
- **W7-N12（安全观察，非缺陷）**：`CurlHttpFetch` 的 `parse_curl_response` 以「最后出现 `HTTP/` 的行首」定位响应头，若响应正文包含 `\nHTTP/…` 行可能误判（仅三个固定候选外部 API 的探活文本，风险低）；`-m` 向上取整为整秒（8000ms→8s），exit 28 已正确映射超时。

### 继承项（非 W7 新引入）
- W1 共享页路由参数解码已由 W5 修复，本次 `/experiment/%ZZ/hourly-stats` 500 等与 JS 一致（W6-B1 不复发）。
- 日期解析无时区/本地时区差异（W6 已知 `time_fmt`/JS `Date` 语义边界）。
- V8 TypeError/JSON.parse 文案及 null 行行为（W6-N1/N6 同类）。
- DIV-M6-002/004/006/008 已登记接受；X/D 路由按 DIV 返回 404（页面探针 2 条预期差）。

---

## 10. 验证产物位置
- 官方 fixtures 复核脚本/差分探针/纯函数 oracle/缓存探针/页面探针/二进制探针与日志：`/private/tmp/qa-m6-w7-probes/`（`pure_cases.json` 978 例、`pure_rust.json`、`pure_fails.json`、`extra_fixtures/` 320 例、`extra_dump.log` 31 diff、`cache_js.json`/`cache_rust.json`、`pages_js.json`/`pages_rust.json`、`realbin*/` 二进制与假 curl 日志）。
- 隔离快照：`/private/tmp/qa-m6-w7`（探针构建物为未跟踪文件）；干净回归快照：`/private/tmp/qa-m6-w7-clean`。
