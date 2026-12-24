# QA 独立验证报告：M6 `richer-web` W8（AVE 依赖工具族，30 路由）

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：main `36c35f7ba`（实现 `23c097628` + 合并 `5e3eb9e8e`）
- 规格：`docs/rust-migration/specs/richer-web/web-server-core.md` §0/§3/§10/§11/§12/§13/§14（含 DIV-M6-005/008）；`docs/rust-migration/specs/richer-web/ave-api-client.md`（rv1）
- 隔离快照：`/private/tmp/qa-m6-w8`（`git worktree add --detach … 36c35f7ba`；未改 main 工作树代码/fixtures/spec；编译/测试/探针在快照与 `/private/tmp/qa-m6-w8-target`，`CARGO_TARGET_DIR=/private/tmp/qa-m6-w8-target CARGO_BUILD_JOBS=2`；node_modules 只读软链 `/private/tmp/qa-w5-deps/node_modules`，用完已删）
- 独立探针留档：`/private/tmp/qa-m6-w8-probes/`（自有 368 条 HTTP 差分、自有 468 条 AVE 客户端差分、自有 42 条服务差分、假 curl `CurlAveHttp` 7 场景、真实 `richer-web` 二进制 loopback + 假 PostgREST + 假 curl；探针 Rust 示例源码存于 `rust-examples/`，已从快照移除）
- 方法：官方 9 文件 433 fixtures 复核 + 自写 JS 基线↔Rust HTTP 差分（真实 `src/web-server.js` + fake PostgREST / stub axios）+ 自写 AVE 客户端类直调差分（真实 `src/core/ave-api/*` + 自定义 axios adapter）+ 自写服务差分（真实 `WalletAnalysisDataService` + 独立 Clock/Sleeper/ManualSpawner 运行器）+ 生产 `CurlAveHttp` 假 curl 注入 + 真实二进制 loopback + 全量回归与静态纪律扫描。未连真实 Supabase/外网/真实 AVE；未改 main 其它文件；未 commit/push。

## 结论摘要

**W8：PASS（无阻断项；7 组非阻断/建议项，其中 W8-N1/N2 建议 Lead 裁定是否要求在合并后立刻补救）。**

| 项目 | 结果 | 摘要 |
|---|---|---|
| 30 路由覆盖与契约 | PASS | 钱包分析 9 API + AVE 代理 17 API + 4 页面全部覆盖；方法/尾斜杠/大小写/多段 404、HEAD、畸形 percent、`%2F`/`%00`/Unicode param、page 模板字节与头全部与 JS 一致；独立 HTTP 用例 30/30 路由命中 |
| 官方 W8 fixtures（9 文件 433 cases） | PASS | schema 齐全（`web-case/v1` 3 + `w8-service/v1` 1 + `ave-client-cases/v1` 5）、433 id 唯一、无宿主路径、无 `divergence` 字段；`recorder --check --slice all` `ok:true`（W1–W8 = 324/282/505/264/223/78/171/**433** 全逐字节一致） |
| 独立 JS↔Rust HTTP 差分（368 cases） | 351 吻合 / 17 差 | 17 差 = 10 条 W8-N1（标签阈值 falsy 覆盖，真实功能偏离）+ 2 条 set-cookie 比较表示差（值逐字相同，非问题）+ 5 条合成/畸形边缘（W8-N3/N6） |
| 独立 AVE 客户端差分（468 cases） | 455 吻合 / 13 差 | 正常/边界/错误映射/序列化/解析 455 条逐字节一致；13 差全部在 raw `_makeRequest` 内部边缘（W8-N5）与畸形/合成响应（W8-N3/N6） |
| 独立 WalletAnalysisDataService 差分（42 cases） | 38 吻合 / 4 差 | 4 差全为 W8-N1；120 钱包两批保存、时钟推进进度/延时序列、去重与 categories 序、保存失败吞错、getEarlyTraders 300 分页 + NaN time + 平台回退、sync 三模式、profiles/stats/getProfile 全部逐字段一致 |
| `CurlAveHttp` 安全（假 curl，7 场景） | 基本属性 PASS / 1 条硬化偏离 | argv 无 URL/key、新建文件 0600、调用后清理、exit28→`ECONNABORTED`+`timeout of <N>ms exceeded`、exit6/7 映射、HTTP 400 透传均对；**W8-N2**：临时配置文件用 `create(true)+truncate(true)` 非 `create_new`，预置同路径文件会沿用旧权限（实测 644）→ key 可读；`write_all` 失败路径不删文件；缺 `-L`（axios 3xx 跟随）与 `--noproxy` |
| 真实 `richer-web` 二进制 loopback | PASS | 4 页面模板字节、钱包分析 stats/profiles/token-count、AVE 代理（contract-risk/ platform tokens / prices / wallet query）、generate-profiles 后台完成（ThreadSpawner+SystemSleeper+PostgrestCurlDb+CurlAveHttp）全通；15/15 DB 请求 `apikey`/`Authorization` 恒 `svc-key`；7/7 AVE curl 请求：配置 0600、argv 无 key/URL、临时文件零残留 |
| `cargo test -p richer-web --offline` | PASS | 干净快照 **164 tests / 0 failed**（28 个 test 结果行含 doc-test；W8 = parity 3 + server 2 + unit 9 = 14；W1–W7 回归全绿） |
| `RUSTFLAGS="-D warnings" cargo check --all-targets --offline` | PASS | EXIT=0，0 warning |
| 静态纪律 / 依赖 / W7 共存 | PASS | W8 源码无 `unwrap/expect/panic/todo/unreachable`、无 `SystemTime/Instant`、无真实网络库/env 直读；无 Cargo.toml/lock 改动；W8 未改 W1–W7 任何 fixture；support 新增独立 `ave_http` 字段，W7 `fake_http`/`steps`/`desc.nullslast` 与全部 W7 测试 0 回退 |

---

## 1. 官方 W8 fixtures 复核

- 9 文件 / **433 cases** / 433 唯一 id：
  - `wallet_analysis.json` 50、`ave_routes.json` 138、`w8_auth.json` 6、`wallet_analysis_service.json` 58（`w8-service/v1`，唯一 id 58/58）
  - `ave_client/base_errors.json` 33、`token.json` 51、`tx.json` 35、`kline.json` 25、`wallet.json` 37（均 `ave-client-cases/v1`）
- 结构检查（独立脚本）：HTTP 用例均含 `request/env/clock/fake_db/expect`，`clock.now_ms>0`，`expect` 带 `body_sha256`/`body_length`；service 58 例均带 `kind/input/fake_db`；客户端 181 例均有 `class/method/config/args` 与结果断言（90 个 throw 中 **17 个 `js_only`**，属 DIV-M6-005 口径，无 `$errorPresent`/`$jsNumber` 标记）。无宿主路径（`/Users/ /private/ /home/ C:\ Desktop` 0 命中），无 `divergence` 字段。
- 可复现性：隔离快照内 `node scripts/rust-parity/record-web-fixtures.cjs --check --slice all` → 8 切片全部 `ok:true`：W1 324 / W2 282 / W3 505 / W4 264 / W5 223 / W6 78 / W7 171 / **W8 433** 逐字节一致（附带证明 W1–W7 无回退）。
- 官方 parity 测试全过：`w8_parity` 3 函数（HTTP 3 文件 194 cases 严格 `db_calls/body_sha`、AVE 客户端 181 cases、service 58 cases）；`w8_server` 2（4 页面字节 + loopback 端点 + 缺 key + API_TOKEN 矩阵）；`w8_unit` 9。

## 2. 独立 JS↔Rust HTTP 差分（368 cases，`/private/tmp/qa-m6-w8-probes/`）

自写 368 条（主 job 360 + API_TOKEN 单独 boot job 8；覆盖 **30/30 路由**），JS oracle = 真实 `src/web-server.js` + 真实 `WalletAnalysisDataService`/`ave-api` + 假 PostgREST 客户端 + 自定义 stub axios adapter；Rust 侧 = 自写 `qa_w8_http` 示例（`WebApp` + `FakeDb` + 假 `AveHttp`，独立于官方 `support` runner）。逐字段比较 status / body 字节 / 头子集 / `db_calls` / `http_calls`：**351 吻合 / 17 差**。

- 通过的关键边界（节选）：
  - 钱包分析：空 DB、DB 各类错误（select/count_head/delete/update/insert/upsert 及序列错误）、57014 部分数据、缺失/空/非字符串/数字 id/多实验、human_judges 缺失/空/非对象、dedupe 键 chain 空/null/0、`{"toString":1}` / `{"__proto__":…}` / `null`/数组/字符串/数字 body、无 body（无 Content-Type→500 文案、Content-Type json + CL:0→`{}`）、urlencoded 嵌套、坏 JSON、畸形 percent 路径/`%2F`/`%00`/Unicode、尾斜杠/大小写/HEAD/POST 404；profiles 全部过滤/排序/分页/负 limit/page=0/1e2/0x10/数组 query；sync 3 模式 + 未知/空/数字/bool/数组 mode + insert/update 错误只按 `!error` 计数、upsert 无条件计数、select 错误 500；labels 5 分支 + 非数值/字符串计数 + null/missing categories；stats 空/标签计数/lastUpdated 空串/查询错误忽略/最后更新查询错误 null。
  - AVE 代理 17 路由：全部必填校验 400 精确文案与校验顺序（swap limit→sort、liquidity pair→limit→sort→type、address wallet→chain→token→pageSize、pnl wallet→chain→token）、key 优先级（body→env；body 空串回退 env；`/api/platform/tokens` 与 `/api/wallet/query` 缺 env key 短路 500）、baseURL 优先级、search/wallet-query 固定 30000 超时、platform/tokens `requestParams` 原始 limit（`"50"`/数字 100/数组/hex）、AVE 假响应各形状/映射/额外键/原型键；错误映射全矩阵（200 含 error 真/假值、非 2xx 带/无 message/字符串/数组/null body、299 vs 300、transport 带/无/空 code、timeout、config error、无 stub、无效 JSON/HTML/`null`/`1e400`）；重复 query 数组；1e400/大整数 body；`/api/wallet/query` 首/次调用失败与 raw 结构。
  - 页面/认证：4 页面字节、尾斜杠、大小写、HEAD、POST→404、API_TOKEN 401（页面 text/html 文案、API JSON、无 `success`）、`?token=T` 200 + Set-Cookie、错 token、Cookie、静态路径不受影响（W1）。
- 17 条差异分类（`http_diffs.json`）：
  1. **W8-N1（10 条，真实功能偏离）**：`generate-labels` 的 `algorithmConfig` 传 falsy 覆盖值 `pureFakePumpThreshold`/`minFakePumpCount`/`mixedFakePumpThreshold` 为 `0 / null / false / ""` 时，JS spread 生效（如 ratio≥0 判纯流水盘），Rust `jv_get_default` 按 truthy 判断回退默认值 → 标签/DB update/响应 stats 不同。例：`{"pureFakePumpThreshold":0}` + `{fake_pump:1,no_user:1}`：JS `pump_group/纯流水盘占比50.0%`，Rust `good_holder/单次试探性参与`。默认值、正值/字符串覆盖（0.5/`"0.5"`/2 等）均一致。前端 `wallet-analysis.js` 用 `parseFloat(...) || 默认`，不会发送 falsy 值；影响仅直调 API 者。
  2. `qa-wa-count-exp-missing-id` / `qa-wa-count-num-exp-id`（2 条，合成 id）：`experiment_tokens` 过滤值 JS 为 `null`/数字 `42`，Rust 为字符串 `"null"`/`"42"`；响应一致。真实 `experiments.id` 为 UUID 字符串，不触发。
  3. `qa-wa-stats-proto-labels`（1 条，合成数据）：label/dominant_category 值为 `__proto__`/`constructor`/`toString` 时 JS 普通对象原型链污染（`constructor:"function Object()…1"`、`__proto__` 丢弃），Rust 正常计数；真实域仅 `pump_group/good_holder` 与既定分类名。
  4. `qa-pt-item-primitive`（1 条，body 字节键序）：primitive token 元素（`'str'`）导致额外键 `0/1/2`；JS `JSON.stringify` 把整数索引键排前，Rust 追加在后；canonical JSON 相等。
  5. `qa-pt-body-1e400`（1 条，畸形上游）：响应 JSON 含 `1e400`；JS `JSON.parse` 得 `Infinity` 后映射阶段 `data.map is not a function`→500，Rust `serde_json` 拒解析当原始字符串→`data` 回落空数组→200。见 W8-N3。
  6. 2 条 `set-cookie` 比较表示差：JS 原始 socket 解析为单元素数组 / Rust 字符串，值逐字相同（非行为差异）。

## 3. 独立 AVE 客户端差分（468 cases，`ave-api-client.md` 17 方法全调用面 + `_makeRequest`）

自写 468 条覆盖 15 个方法 + raw `_makeRequest`（含 `getEarlyTraders` 调用链用的 token detail/swap）。JS oracle = 真实 `src/core/ave-api/*` 类 + 自定义 axios adapter（等价 recorder 子进程录制语义，但独立脚本）；Rust 侧 = 自写 `qa_w8_client` 示例（`AveClient` + `FakeAveHttp`）。**455 吻合 / 13 差**。

- 通过的关键面（节选）：
  - 请求契约：axios 1.13.4 query 编码逐字节一致（空格→`+`、`:`/`$`/`,` 不转义、`%5B/%5D` **保持百分号编码**、`&`/`=`/`%`/Unicode/emoji/换行/反斜杠、`[]`、嵌套对象 `k[sub]`、空串保留、null/undefined 省略、bool false/0/-0/1e21/1e-7 数字串）；**重要：实测 axios 1.13.4 `encode()` 不替换 `%5B/%5D`，Rust 实现正确**（见 W8-N7 文档更正）；`combineURLs` 尾斜杠 0/1/2/3/4 个与 `//` 相对路径全一致（axios 实际 strip 末尾至多 2 个 `/`，非 spec §2.1 所述「不归一化」）；绝对 URL / protocol-relative URL；headers 子集（key 真值才带 `x-api-key`+`accept: */*`；POST body 带 `content-type: application/json`）；timeout 0/1/12500/30000 透传；POST JSON 键序与类型（含 undefined 键省略）。
  - 错误映射：2xx 含 `error` 真值（字符串/数组/对象/true/数字）→ `AVE API 错误:`, code=400；falsy（0/''/false/[]）不抛；非 2xx 200/201/204/299/300/301/304/400/401/403/404/429/500/502/599/600 全矩阵（message 字符串/数组/对象/数字/0/false/true/空白/缺失、body 非对象/null/数组/数字/空/空白；`Request failed with status code N` 回落）→ `API请求失败: <status> - <msg>`, code=status；transport code 有/无/空、config error、timeout（`ECONNABORTED` + `timeout of <N>ms exceeded`）；原生校验 Error（无 code）与映射阶段错误名/文案。
  - 各方法校验与映射：`getPlatformTokens`/`getTokenDetail`/`getTokenPrices`/`getTokenTop100Holders`/`getContractRisk`/`searchTokens`/`getSwapTransactions`/`getLiquidityTransactions`/`getAddressTransactions`/`getKlineDataByToken`/`getLatestPriceByToken`/`getWalletPnL`/`getWalletInfo`/`getWalletTokens`/`getSmartWallets` 的参数默认/truthy/严格 `!== 100` 规则、校验文案与顺序、响应提取与全部字段映射（含 40/62/34/32/42/23/16/13/17/25/24 键、`safeFloat/safeInt` 对 `--/''/null/abc/0x10/ 8 /1e3/Infinity`、NaN→JSON null、`parseInt || 0`、`String(x||0)`、回退链、null 元素跳过/抛错、额外键 copy 与原型键跳过、数字样键枚举序）全部逐字节一致。
  - 无 key 头、`apiKey: ''`、apiKey/body baseURL 优先级、`raw_request` 默认 baseURL/URL 组合均一致。
- 13 条差异分类（`client_diffs.json`）：
  1. **W8-N5（raw `_makeRequest` 内部边缘，7 条）**：endpoint 自带 `?`/`#` 时 Rust 恒拼 `?`（JS 用 `&` 并剥 `#`）；空 method（JS axios 默认 GET，Rust 发 `""`）；嵌套 array-of-array/array-of-object params（JS 用 `a[0][0]` 索引，Rust 每层拼 `[]`）；`data:null`/`data:'raw-str'`（axios content-type `application/x-www-form-urlencoded` 且字符串原样发送，Rust 设 `application/json` 并把字符串 JSON 引号化）。15 个路由方法与 `getEarlyTraders` 的 endpoint/参数/body 形态均不触发（静态 endpoint、标量/字符串数组参数、对象 body）。
  2. **W8-N3（畸形上游 1e400，3 条）**：`{"data":1e400}`、`{"data":[... holders:1e400]}` 等；JS `JSON.parse` 成功、Rust 解析失败退回字符串，导致 result 不同/空。is_fake 非 bool 真值等其它 malformed 均一致（JS `Boolean()` 语义已正确实现）。
  3. **W8-N6（合成/畸形输入，3 条）**：`tokenIds` 为对象且 `length:"0"`（JS 严格 `!==` 允许，Rust 解析数字 0 抛「tokenIds不能为空」）；`getTokenPrices` 响应 `data` 为非 ASCII 字符串时 JS `Object.entries` 按 UTF-16 code unit 迭代（emoji 拆 2 项）、Rust `chars()`；`getLatestPriceByToken` 的 `points` 为 `{length:true,'0':[...]}`（JS `true>0` 通过，Rust 非数字 length 抛「无法获取代币…」）。路由层均不会传入/收到此类形态（上游 AVE 返回数组/对象）。

## 4. 独立 WalletAnalysisDataService 差分（42 cases）

自写 42 条（`qa-svc-*`；独立 job 经 recorder `--child-w8-service` 跑真实 JS 类 + 自写 `qa_w8_service` 示例跑 Rust 服务，含自身 `StepClock`/`RecordingSleeper`/手动 `TaskSpawner`）+ 官方 58 例复核。**38 吻合 / 4 差（4 差全为 W8-N1 标签 falsy 覆盖）**。

- 完全一致的关键路径（`result/error/db_calls/http_calls/delays/progress/final_task/final_state` 全字段）：
  - `generateProfiles` 120 钱包（6 注解代币 × 20 交易者）：进度 `2→5→10→47(3/6)→85(6/6)→88→100`、延时序列 `[200,500×4,2000,100]`、保存两批 100+20 行顺序与 `updated_at` 跨 `sleep(100)` 递增、`byDominantCategory:{}`/`byLabel:{}`、`final_task completed`；时钟推进进度（6 币 1 交易者、同钱包大小写去重、跨 token categories 计数顺序、dominant 严格最大首见）。
  - 批保存第 2 批 upsert 失败仅日志不抛、整体成功；单 token AVE detail 500 吞错继续/全失败 0 钱包；无 key 零 HTTP 0 钱包；delete 失败吞错继续；experiments 错误→task failed `list boom` + 进度 `[2,5]`。
  - `getEarlyTraders`：300 满页分页 + 末笔 `tx_time:'bad'`→NaN/Null 后第二页省略 `to_time`；300→300→<300 三页以末笔 time 续页；`main_pair` `_fo/_iportal`/DB platform 优先与 `other` 字段回退/`pairs[0].pair` 回退/`launch_at:0`/token 缺失/DB 查询错误回退。
  - `syncToWallets`：insert 存在跳过/select 错误当不存在仍插入/insert 错误只 `!error` 计数；update 空 label 行/错误序列；mode 大小写、数字、null、对象均落 upsert 分支；`final_state` 同步一致。
  - 直接服务 `getProfiles`（page 0/负数/小数/limit 负数→fake client 500 文案/空过滤/搜索/计数错忽略/select 错）、`getProfile`（默认 bsc/命中/不存在 null/DB 错 null）、`getStats`（计数错忽略/select 错/末次更新错 null）。
- 任务生命周期/并发：官方 `w8_server` 已验 `ManualSpawner` pending=1、run_all 后 failed；本轮真实二进制进一步验证生产 `ThreadSpawner` + `SystemSleeper` 后台完成（见 §5）。任务表 `wallet_tasks` 为进程内共享 `Mutex<HashMap>`，同刻同 `taskId` 覆盖语义与 JS `activeTasks` 一致。

## 5. `CurlAveHttp` 安全探针与真实二进制 loopback

- 假 curl 注入 PATH（`/private/tmp/qa-m6-w8-probes/fakebin/curl`）7 场景（`curl-*/result.json`）：
  - **通过**：normal（200 响应体/状态正确、stdin 收到 JSON body、临时配置 0600、调用后 TMPDIR 无残留、argv 仅 `--silent --show-error --max-time <sec> --request <M> --config <path> --write-out … [--data-binary @-]`，无 URL/key/key 仅在 0600 配置）；timeout（exit 28 → `transport ECONNABORTED / timeout of 12345ms exceeded` + 清理）；exit 6 → `ENOTFOUND`；exit 7 → `ECONNREFUSED`；exit 22 → `ERR_CURL` + stderr；HTTP 400 → Response 400 + body 透传（由纯映射层拼 `API请求失败: 400 - …`）。
  - **W8-N2 实测**：precreate 场景（同进程预置 `TMPDIR/richer-web-ave-<pid>-0.conf` 权限 0644）→ 配置被写入该文件后权限仍为 **644**，含 `x-api-key`；说明 `create(true)+truncate(true)` 未用 `create_new`，存在权限继承/符号链接覆盖风险（W7 `db_http.rs::write_curl_config` 用 `create_new`+0600+`TempConfigFile` Drop 守卫+序号重试）。另代码审查：`write_all` 失败路径直接 `?` 返回不删临时文件；未带 `-L`（axios 默认跟随最多 5 跳重定向，3xx 在 Rust 会变 500 错误）与 `--noproxy`。
- 真实 `richer-web` 二进制（`/private/tmp/qa-m6-w8/probes/realbin`，假 PostgREST `127.0.0.1:39217` + 假 curl 拦截 prod.ave-api.com、PostgREST 请求委托本机真实 curl；未连真实外网/DB）：
  - `/wallet-analysis` 200 字节=模板（19825B）；`/api/wallet-analysis/{stats,profiles?limit=1,token-count}` 200 且行/统计正确；`contract-risk`/`platform/tokens?tag=x&limit=50`/`prices`/`wallet/query` 200 映射正确（`requestParams.limit:"50"`、`raw` 回显）。
  - `POST generate-profiles` 立即 200 返回冻结时钟 taskId，后台自动完成：进度 `10→88→100`、写 `wallet_profiles` upsert（`on_conflict=wallet_address,blockchain`、7 列），status 返回 `completed/stats.totalWallets:2`；随后 `stats` 反映新行。
  - wire/密钥：15/15 PostgREST 请求 `apikey=svc-key` / `Authorization: Bearer svc-key`（service key 红线）；7/7 AVE curl 日志配置 mode 全为 `600`、argv 不含 URL/`secret-ave-key`、临时目录零残留。

## 6. 回归、警告与静态纪律

- 干净快照（移除探针文件、git diff vs `36c35f7ba` 为空）`cargo test -p richer-web --offline`：**164 passed / 0 failed / 0 ignored**（28 个 test 结果行）；W8 14（`w8_parity` 3 / `w8_server` 2 / `w8_unit` 9）。W1–W7 全过。
- `RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline`：EXIT=0，0 warning。
- 静态纪律：`src/w8/**`、`services/wallet_analysis.rs`、`services/ave_client/**` 内 `unwrap(`/`expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!` 0 命中；无 `SystemTime`/`Instant`；无 reqwest/hyper/tokio/ureq；唯一进程边界为生产 `CurlAveHttp`（`Command::new("curl")` + `std::env::temp_dir()`）与 `SystemSleeper`/`ThreadSpawner`（仅 bin 注入，测试 `NoopSleeper`/`ManualSpawner`/`RecordingSleeper`）；无 `std::env::var` 直读 AVE key（key 经 `WebEnv` 注入）；无宿主路径（src/tests/fixtures 0 命中）。
- 依赖：`git diff f6a38b66d..36c35f7ba -- rust/Cargo.toml rust/Cargo.lock rust/crates/*/Cargo.toml` 为空；无新依赖。
- W7 共存/无回退：`support/mod.rs` 在保留 `fake_http` 原字段不变前提下新增独立 `ave_http`（`stubs`）与 `http_calls_prefix`，`fake_http` 与 `ave_http` 调用日志按序合并；W7 fixtures 未改（git diff 0 文件），`w7_parity`/`w7_server`/`w7_unit` 全绿，W7 `recorder --check` 171 逐字节一致；W2/W3/W7 server 测试仅把「W8 未挂载→404」的负向路径换成 `/api/not-mounted`（合理）。

---

## 7. 问题清单（阻断 / 非阻塞 / 继承）

### 阻断项
- **无。** 30 路由正常/边界/错误/认证契约、433 官方 fixtures、全量回归与 `-D warnings` 均通过。

### 非阻断项（建议后续小任务处理；W8-N1/N2 请 Lead 裁定优先级）
- **W8-N1（功能偏离，建议修）**：`generate-labels` 的 `algorithmConfig` falsy 覆盖（`0/null/false/""`）不生效。Rust `services/wallet_analysis.rs::calculate_label` 用 `jv_get_default`（truthy 回退默认），JS 为 `{...ALGORITHM_CONFIG, ...algorithmConfig}` 的覆盖语义 + JS 关系比较（如 `ratio >= null` 即 `>= 0`）。实测 10 条 HTTP + 4 条 service 用例标签/DB update/响应不同；默认配置、正值/字符串覆盖与 `singleAttemptThreshold` 均一致；前端 `parseFloat(...) || 默认` 不发送 falsy 值。修法：存在覆盖键即取用（仅缺键回落默认），并按 JS 抽象关系比较。
- **W8-N2（安全硬化，建议修）**：生产 `CurlAveHttp`（`services/ave_client/base.rs::curl_send`）临时 `-K` 配置用 `OpenOptions::create(true)+truncate(true)+mode(0o600)`，非 W7 `db_http.rs` 先例的 `create_new(true)`+`TempConfigFile` Drop 守卫；已预置同路径文件（或符号链接）时 `mode(0o600)` 不生效——实测 0644 文件被写入含 `x-api-key` 配置且权限保持 644；`write_all` 失败路径不删文件；缺 `-L`（axios 3xx 跟随最多 5 跳到最终响应）与 `--noproxy`。基础安全属性（argv 无 key/URL、新建 0600、正常/失败路径调用后删除、exit28 超时映射、exit6/7）已验证通过。建议与 `db_http.rs` 同款实现并补 `CurlAveHttp` 单测。
- **W8-N3（畸形响应边缘，建议并入/注记 DIV-M6-005）**：响应 JSON 含 `1e400`（或更大非有限数字字面量）时 JS `JSON.parse` 得到 `Infinity`，Rust `serde_json` 拒绝解析并把整串当原始字符串 → 1 条 HTTP 状态 500 vs 200、3 条客户端 result 不同（其余 malformed JSON/TypeError 路径 455 条均一致）。属上游违约数据；建议 DIV-M6-005 描述补一句或登记小注。
- **W8-N4（并发语义，继承 W7-N2 模式）**：`POST /api/wallet/query` Rust 顺序执行 `getWalletInfo` 后 `getWalletTokens`（JS `Promise.all` 并行）；请求发起顺序与成功响应完全一致，失败时 JS 按先到拒绝，Rust 固定先 info 错误且总耗时上限 60s（JS ~30s）。建议后续改并行或注入并发执行器。
- **W8-N5（raw `_makeRequest` 内部边缘）**：见 §3 头 1 组 7 条（endpoint 自带 `?`/`#`、空 method、嵌套 params、非对象 `data`）；15 个路由方法与 `getEarlyTraders` 均不触发。若要求 `BaseAveAPI` 与 raw fixture 全等价需改 `execute` 的 URL 拼接/方法默认/`visit_param`/body 序列化；当前 W8 路由无影响。
- **W8-N6（合成/畸形数据边缘）**：`tokenIds` 对象 `length:"0"` 校验差异；`getTokenPrices` 响应 `data` 为非 ASCII 字符串时 JS UTF-16 code unit vs Rust chars（emoji 项数差）；`getLatestPrice` `points.length=true` 对象；`stats` 标签值为 `__proto__/constructor/toString` 的原型链 quirk；`experiments.id` 为数字/缺失时 `db_calls` 过滤值类型（`"42"`/`"null"` vs `42`/`null`）；`getPlatformTokens` primitive 元素的整数索引额外键 JSON 字节序（canonical 相等）。均不在真实 DB/上游响应域。
- **W8-N7（规格文本更正，非实现缺陷）**：`ave-api-client.md` §2.1 称 axios 会把 `%5B/%5D` 解码为 `[`/`]` 且 baseURL 尾斜杠不归一化（`//v2`）。实测 axios 1.13.4：`encode()` 只替换 `%3A/%24/%2C/%20`，`%5B/%5D` 保持编码；`combineURLs` 会去掉末尾至多 2 个 `/`（`/\/?\/$/`）。Rust 实现与真实 axios 逐字节一致，建议顺带订正 spec 文案。

### 继承项（非本切片引入，登记口径延续）
- **DIV-M6-005**（AVE 客户端畸形响应 JS 运行时文案不逐字）：官方 181 客户端 fixtures 中 90 个 throw 里 17 个标 `js_only`，并已在 `w8_parity` 按 `js_only` 跳过；独立 468 例中正常域 455 条连文案都一致，仅 W8-N3 的 `1e400` 产生状态/结果差（建议注记）。
- **DIV-M6-008**（生产 curl adapter 安全先例）：`CurlAveHttp` 沿用该方向（`-K` + 0600 + 删除 + exit28 映射），但未沿用 `create_new`/Drop 守卫 → 见 W8-N2；建议 DIV-M6-008 描述覆盖 AVE adapter（或顺带在本切片修复）。
- **W7 口径**：`CurlAveHttp` 串行/无并发与 W7-N2 `api-status` 串行同源；`set-cookie` 比较数组/字符串为 testing harness 表示差（W7 同款，值逐字相同）。
