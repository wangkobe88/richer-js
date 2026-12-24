# QA 复验报告：M6 `richer-web` W8 修复（main `24c0753e6`）

- 审阅人：rm-qa（独立复验）
- 日期：2026-12-25
- 复验对象：main `24c0753e6`（merge：W8 N1/N2/N5-N7 fixes；修复 commit `c69126b28`，11 文件，+2100/−104：`ave_client/{base,kline,mod,token}.rs`、`services/wallet_analysis.rs`、`tests/w8_{parity,unit}.rs`、`fixtures/web/w8/{wallet_analysis,wallet_analysis_service}.json`、`specs/richer-web/ave-api-client.md`、`scripts/rust-parity/record-web-fixtures.cjs`）
- 上一轮 QA 基线：`36c35f7ba`，报告 `qa-m6-w8-verification.md`（W8 PASS，N1/N2 等非阻断项）
- 隔离快照：`/private/tmp/qa-m6-w8-r2`（`git worktree add --detach … 24c0753e6`；未改 main 工作树代码/fixtures/spec；`CARGO_TARGET_DIR=/private/tmp/qa-m6-w8-r2-target CARGO_BUILD_JOBS=2`，node_modules 只读软链 `/private/tmp/qa-w5-deps/node_modules`，用完已删）
- 复验探针：`/private/tmp/qa-m6-w8-probes/`（复用上轮独立用例与 JS oracle：368 HTTP / 468 AVE 客户端 / 42 服务；Rust 侧用新提交重编自写示例重跑并对比；新增假 curl `qa_w8_curl_r2` 安全场景 10 项）
- 方法：只对修复提交做独立验证（不依赖研发单测结论）；复跑上一轮反例 + 新增回归 + 结构/纪律扫描。未连真实 Supabase/外网/真实 AVE。

## 结论

**W8 复验：PASS（无阻断项）。** W8-N1（10 HTTP + 4 service 反例）全部转绿；W8-N2（`create_new`/0600/预置文件不沿用/符号链接不跟随/Drop 清理/写失败与 spawn 失败清理/argv 无 URL·key/`--location --max-redirs 21 --noproxy *`/exit28·6·7·22 映射）全部通过；W8-N5（7/7）、W8-N6 客户端（3/3）、W8-N7 spec 订正均已对齐；残余仅剩已登记口径与合成/畸形边缘（非阻断，见下）。回归 173 tests / 0 failed，`-D warnings` 0 warning，recorder 全切片（W8 447）逐字节一致。

| 复验项 | 结果 | 摘要 |
|---|---|---|
| W8-N1 falsy 覆盖反例 | **PASS** | 10/10 HTTP 反例 + 4/4 service 反例（`pureFakePumpThreshold`/`minFakePumpCount`/`mixedFakePumpThreshold` 的 `0/null/false/""`）标签/DB update/响应与 JS 逐字节一致 |
| W8-N2 `CurlAveHttp` 安全 | **PASS** | 假 curl 10 场景全通过（normal/precreate/symlink/timeout/exit6/exit7/exit22/http400/spawnfail/writefail）；argv 全程无 URL/key、配置 0600 且仅配置内含 key、调用后临时文件零残留 |
| N5/N6/N7 对齐 | **PASS（含 1 条微边缘备注）** | N5 7/7、N6 客户端 3/3 已消；spec 订正落文；仅余嵌套对象参数键空白 trim 微边缘（见 W8-R1，不影响任何路由） |
| 独立 JS↔Rust HTTP 差分（368） | 361 吻合 / 7 差 | 上轮 17 差中 10 条 W8-N1 已固定，余 7 条均为已列明非阻断/合成/表示差 |
| 独立 AVE 客户端差分（468） | 465 吻合 / 3 差 | 仅余 3 条 `1e400`（W8-N3）；上轮 13 差中 10 条已固定 |
| 独立服务差分（42） | 42/42 吻合 | 上轮 4 差（W8-N1）全部固定 |
| 官方 W8 fixtures | **PASS** | 9 文件 447 cases（wallet_analysis 60、service 62 及其余 7 文件不变）；447 id 唯一、无宿主路径、无 divergence；旧 50/58 用例未改（新增 10+4） |
| 回归 / 警告 | **PASS** | 干净快照 `cargo test -p richer-web --offline` 173 passed / 0 failed（28 个结果行；lib 单测 11 = 原 2 + 新增 9；W8 parity 3/server 2/unit 9；W1–W7 全绿）；`RUSTFLAGS="-D warnings" cargo check --all-targets --offline` EXIT=0、0 warning |
| recorder 全切片 | **PASS** | `--check --slice all` `ok:true`：W1 324 / W2 282 / W3 505 / W4 264 / W5 223 / W6 78 / W7 171 / **W8 447** 逐字节一致 |
| 静态纪律 / 依赖 / W7 共存 | **PASS** | W8 源码无 `unwrap/expect/panic/...`、无 `SystemTime/Instant`、无 async/网络库、无宿主路径；无 Cargo 改动；W1–W7 fixtures 0 改动；support 未改，W7 tests 全过 |

---

## 1. W8-N1 反例复验（algorithmConfig falsy 覆盖）

- 修复点：`wallet_analysis.rs::jv_get_default` 改为「存在键即用（含 falsy），仅缺键回落默认」。
- 独立反例逐条结果（JS oracle 不变，重跑修复后 Rust）：
  - HTTP 10/10 通过：`qa-wa-labels-cfg-pure-{zero,null,false,empty}`、`qa-wa-labels-cfg-min-{zero,null}`、`qa-wa-labels-cfg2-mixed-threshold-{false,zero,null,empty}` — 响应体、DB update body、`db_calls` 全等（例：`pureFakePumpThreshold:0/null/false/""` + `{fake_pump:1,no_user:1}` → `pump_group/纯流水盘占比50.0%`；`mixedFakePumpThreshold:false/0/null/""` + `minFakePumpCount:1` + `{fake_pump:2,no_user:4}` → `pump_group/混合型重度流水盘 (2次, 33.3%)`）。
  - Service 4/4 通过：`qa-svc-label-pure-zero/null`、`qa-svc-label-mixed-zero/false`。
  - 默认值、正值/字符串覆盖与 `singleAttemptThreshold` 回归不变。
- 顺带观察：`jv_get_default` 对「键存在且值为 `undefined`」（JS spread 后 `ratio >= undefined` 为 false）也保持不回落默认，符合 JS spread 语义；官方新增 10 个 HTTP + 4 个 service fixture 与研发单测断言复核一致（见 §5）。

## 2. W8-N2 `CurlAveHttp` 安全场景复验（假 curl 注入 PATH）

探针：`rust-examples/qa_w8_curl_r2.rs`（复用上轮 shell fake curl 记录 argv/config/mode/stdin）；结果留档 `/private/tmp/qa-m6-w8-probes/r2-curl-*`。

| 场景 | 结果 | 关键证据 |
|---|---|---|
| normal（POST body） | PASS | 响应 200/body 正确、stdin 收到 `{"a":1}`；配置 mode **600**；argv 含 `--location --max-redirs 21 --noproxy * --max-time 30.000 --request POST --config <path> --write-out \n%{http_code} --data-binary @-`；argv 无 URL/key；调用后 tmp 空 |
| precreate（预置同路径 `-0-0.conf` 644） | PASS | 预置文件内容 `PREEXISTING-644`/权限 644 保持不动；新建 `-0-1.conf` mode **600**，仅配置内含 `x-api-key`；调用后 `-0-1` 已删，仅余预置文件 |
| symlink（`-0-0.conf` 为符号链接→victim.txt） | PASS | victim 内容 `VICTIM-ORIGINAL` 未被改写；新建 `-0-1.conf` mode 600；调用后新文件已删 |
| timeout（curl exit 28，timeout 12345ms） | PASS | `transport ECONNABORTED / timeout of 12345ms exceeded`；argv `--max-time 12.345`；tmp 空、mode 600 |
| exit 6 / 7 / 22 | PASS | 分别 `ENOTFOUND` / `ECONNREFUSED` / `ERR_CURL` + stderr；tmp 空、mode 600 |
| HTTP 400 | PASS | `response status 400 body_text` 透传（由映射层拼 `API请求失败: 400 - bad`）；tmp 空、mode 600 |
| spawn 失败（PATH 无 curl） | PASS | `config: curl spawn failed: No such file or directory (os error 2)`；临时配置文件已由 Drop 清理（tmp 空） |
| 写失败（RLIMIT_FSIZE=512B + 忽略 SIGXFSZ + 长 key 配置 >512B） | PASS | `config: curl config write failed: File too large (os error 27)`；Drop 已清理半写文件（tmp 空） |

- 程序化汇总：9 个实际调用场景 `config.mode` 全 `600`；所有 argv 无 `prod.ave-api.com`/key；所有正常/失败场景 TMPDIR 无本轮创建残留（仅 precreate/symlink 场景保留探针自己预置的文件）。
- 代码复核：`write_curl_config_in` 使用 `OpenOptions::create_new(true)+mode(0o600)` + 100 次序号重试，`TempConfigFile` Drop 守卫覆盖 write/spawn/wait 失败与正常返回；`build_curl_args` 含 `--location`（即 `-L`）、`--max-redirs 21`、`--noproxy *`；body 走 stdin（`--data-binary @-`）。
- 备注：真实 3xx 跟随只验证了 argv 与透传；未连真实上游（上游 AVE 不重定向）。

## 3. N5 / N6 / N7 对齐与残余非阻断项

- **N5（7/7 已消）**：`qa-base-url-hasquery`（已有 `?` 用 `&` 追加）、`qa-base-url-hash`（query 非空剥 `#fragment`）、`qa-base-url-abs-query`、`qa-base-method-empty`（空 method→GET）、`qa-base-params-nested`（`a[0][0]`/`b[1][y][0]` 嵌套索引）、`qa-base-body-null`、`qa-base-body-string`（`application/x-www-form-urlencoded` + 原样字符串）全部与 JS 一致。
  - **W8-R1（新发现微边缘，非阻断）**：嵌套对象参数**父键**含首尾空白时，axios `toFormData` 只 trim 交给 visitor 的当前键、但把未 trim 的原始键写入 path（根键与叶子键 trim）；Rust 每层都 trim。独立探针：`{" a ":{" b ":1}}` axios `+a+%5Bb%5D=1` vs Rust `a%5Bb%5D=1`；`{"a":{" b ":{ " c ":1}}}` axios `a%5B+b+%5D%5Bc%5D=1` vs Rust `a%5Bb%5D%5Bc%5D=1`（根标量 `{" a ":1}` 与根数组 `{" a ":[1,2]}` 均一致）。W8 路由参数全为标量/字符串数组，不传嵌套对象，无实际影响。
- **N6（客户端 3/3 已消）**：`tokenIds` 对象 `length:"0"` 严格 `===0` 校验；`getTokenPrices` 非 ASCII 字符串响应按 UTF-16 码元迭代；`getLatestPriceByToken` `points.length=true` 的 JS 关系比较——全部修齐。
- **N7（spec 订正已落文）**：`ave-api-client.md` 已更正 `combineURLs`（去末尾至多 2 个 `/`）、`%5B/%5D` 不反转义、嵌套参数索引、`#`/`?` 合并、3xx `maxRedirects` 默认 21（非 5）、`Object.entries` UTF-16 语义（实测行 43/45/82/129）。
- **残余非阻断项（均已列明/确认仍在）**：
  1. **W8-N3 / 残 `1e400`（畸形上游数字）**：响应 JSON 含 `1e400` 时 JS `JSON.parse`→Infinity，Rust `serde_json` 拒解析退回字符串；实测 HTTP `qa-pt-body-1e400`（500 vs 200）与客户端 `qa-base-resp-200-1e400`/`qa-tok-plat-values-NaN-body`/`qa-tok-prices-data-1e400` 共 4 例仍差。属上游违约数据，建议并入 DIV-M6-005 注记。
  2. **`__proto__`/`constructor`/`toString` 标签值（合成数据）**：HTTP `qa-wa-stats-proto-labels` 仍差（JS 对象原型链 quirk：`constructor:"function Object()…1"`、`__proto__` 丢弃；Rust 正常计数）；真实域仅 `pump_group/good_holder` 与既定分类名。
  3. **合成 experiment id 过滤值类型**：HTTP `qa-wa-count-exp-missing-id`/`qa-wa-count-num-exp-id` 的 `db_calls` 过滤值 JS `null`/`42` vs Rust `"null"`/`"42"`；响应一致；真实 id 为 UUID 字符串。
  4. **primitive token 元素整数索引键 JSON 字节序**：HTTP `qa-pt-item-primitive` 仅 `body-order`（canonical JSON 相等；JS 整数索引键提前，Rust 追加）。
  5. **W8-N4 `/api/wallet/query` 串行**（上轮非阻断项，本修复未涉及）：仍顺序调 `getWalletInfo`→`getWalletTokens`（JS `Promise.all`）；发起顺序/成功响应一致，延迟与首错时延不同。
  6. 2 条 `set-cookie` 比较表示差（JS 原始 socket 单元素数组 / Rust 字符串）值逐字相同，非行为差异。
- 未在本修复目录但已确认回归正常：`getEarlyTraders` 分页/回退、`generateProfiles` 120 钱包批保存/时钟进度/延时、`syncToWallets` 三模式、profiles/stats/getProfile 均 42/42 通过。

## 4. 独立差分汇总对比（修复前 → 修复后）

| 探针 | 修复前（`36c35f7ba`） | 修复后（`24c0753e6`） | 残余 |
|---|---:|---:|---|
| HTTP（368） | 351 吻合 / 17 差 | **361 吻合 / 7 差** | 10 N1 已消；余：N3×1、proto×1、exp-id×2、body-order×1、set-cookie 表示×2 |
| AVE 客户端（468） | 455 吻合 / 13 差 | **465 吻合 / 3 差** | 仅 N3 `1e400`×3 |
| Service（42） | 38 吻合 / 4 差 | **42 吻合 / 0 差** | 无 |

## 5. 官方 fixtures / 回归 / 纪律

- **W8 fixtures（447 = 原 433 + 14）**：
  - 计数：wallet_analysis 60（+10：`w8-wa-labels-falsy-*` 10 条）、wallet_analysis_service 62（+4：`w8s-label-falsy-*` 4 条）、ave_routes 138、w8_auth 6、ave_client 181（base_errors 33/token 51/tx 35/kline 25/wallet 37）。
  - 结构：447 id 唯一、无宿主路径、无 `divergence` 字段；HTTP/service 用例必填字段（request/env/clock>0/expect/body_sha256/body_length 或 kind/input/fake_db/expect）0 缺失；旧 50/58 用例逐条 JSON 相等（无修改，纯追加）。
  - 复现：`record-web-fixtures.cjs --check --slice all` → 8 切片 `ok:true`，计数 W1 324 / W2 282 / W3 505 / W4 264 / W5 223 / W6 78 / W7 171 / **W8 447**，全部逐字节一致。
- **回归**：干净快照（移除探针示例，`git diff vs 24c0753e6` 空）`cargo test -p richer-web --offline`：**173 passed / 0 failed / 0 ignored**（28 结果行；`src/lib` 单测 11 = 原 2 + `base.rs` 新增 9 个 CurlAveHttp/序列化/边界单测；W8 parity 3 / server 2 / unit 9；W7 parity 3 / server 3 / unit 8；W1–W6 全绿）。`w8_parity` 断言更新为 60/62/138/6/33/51/35/25/37 并全过。
- **`-D warnings`**：`RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline` → EXIT=0，日志 `warning` 0 行。
- **静态纪律 / 依赖 / 共存**：W8 生产源码（`w8/**`、`services/wallet_analysis.rs`、`ave_client/**` 不含 `#[cfg(test)]`）无 `unwrap(`/`expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`、无 `SystemTime/Instant`、无 reqwest/hyper/tokio、无 `std::env::var`；唯一进程边界仍为生产 `CurlAveHttp`（`Command::new("curl")` + `std::env::temp_dir()`）；无宿主路径（src/tests/fixtures 0）；`git diff 36c35f7ba..24c0753e6 -- Cargo.toml/Cargo.lock/crates/*/Cargo.toml` 空（无新依赖）；W1–W7 fixtures 0 改动；support 未改，W7 `fake_http`/`steps`/`desc.nullslast` 测试全过，共存无回退。

## 6. 复验结论与残余清单

- **阻断项**：无。
- **已修复（本轮确认）**：W8-N1（falsy 覆盖）、W8-N2（临时配置安全硬化 + 重定向/代理参数 + 全失败路径清理）、W8-N5（raw `_makeRequest` 7 条）、W8-N6 客户端 3 条、W8-N7（spec 订正）。
- **残余非阻断项**：W8-N3（`1e400` 4 例，建议并入 DIV-M6-005 注记）；W8-N6 合成域残余（`stats` `__proto__/constructor/toString` 标签值、experiment id 数字/缺失 `db_calls` 值类型、primitive token 元素 key 字节序）；W8-N4（`/api/wallet/query` 串行）；W8-R1（嵌套对象参数父键空白 trim 微边缘，无路由触发）；2 条 set-cookie 比较表示差（非问题）。
- **判定：W8 PASS（复验通过）。**
