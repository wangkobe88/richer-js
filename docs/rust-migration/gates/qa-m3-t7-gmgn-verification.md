# QA 独立验证报告：M3-T7 GMGN 画像工具（`build-gmgn-wallet-profiles` + `gmgn-token-forensics` + `richer-cli::gmgn_client`）

- 验收人：rm-qa（独立验证）
- 日期：2026-12-25
- 验收对象：main commit `82987ec7e`（实现 commit `2f731f6af`，合并 commit `15a708527`）
- 规格：`docs/rust-migration/specs/tools/analysis-tools.md`（sha256 `93805e45eb3699a3c5ff66d1cd4978a232162601601a3bcc0971b5d752358217`），§2.7（含 §2.7.3 交付说明）/§1.1/§5/§6.1，OQ-2 CLOSED
- 隔离快照：`git archive 82987ec7e | tar -x -C /private/tmp/qa-m3-t7`。编译/测试/探针全部在快照与 `/private/tmp/qa-m3-t7-target`、`/private/tmp/qa-m3-t7-qa` 完成（`CARGO_TARGET_DIR=/private/tmp/qa-m3-t7-target CARGO_BUILD_JOBS=2`）。只读复制 main 的未跟踪文件 `config/strategy-packs/trading-standard-v1.json`（`tools_cli7` 需要）；`node_modules` 软链 `/private/tmp/qa-w5-deps/node_modules` 用完已删；临时 pack 快照已清理。未改 main 代码/fixtures/spec，未连真实 DB/网络，未 commit/push。
- 环境：rustc 1.100.1 / cargo 1.100.1；Node v23.4.0。
- 验证期间 main HEAD 未变（`82987ec7e`）；main 工作树仅新增本报告文件。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| `richer-cli::gmgn_client` | PASS | 自写探针 `qa_m3t7_client_probe.rs` 4 组全过（URL/header/timeout/timestamp floor/uuid/错误映射/重试边界 5000/5001/其他错误/传输/非 JSON/UUID 形状）；与真实 JS `BaseGMGNAPI`（固定 `Date.now`）逐字段对拍一致 |
| `build-gmgn-wallet-profiles` CLI | PASS | 自建独立 JS sandbox + Rust 假网关 43 场景全字段对拍 43/43 一致（exitCode/stdout/stderr 首行/sleeps/queries/upserts/upsertCalls/apiCalls） |
| `gmgn-token-forensics` CLI | PASS（有非阻塞差异） | 自建独立 JS sandbox 44 场景：40 全字段一致；1 为 sandbox 捕获孤代理差异（真实字节一致，非分歧）；3 场景命中 2 个非阻塞差异（`realized_profit` 非数值 TypeError 文案、`--anchor` V8 legacy 非 ISO 日期格式） |
| Fixtures / recorder / index | PASS | 2 文件 31+25 cases 结构/唯一/无宿主路径/无 divergence 字段；13 个 tools recorder `--check` 全 rc=0；index 20 files/495 ops/148 CLI cases + sha/bytes/specSha/sourceSha 独立核验通过 |
| 回归/构建 | PASS | `cargo test -p richer-cli -p richer-analysis --offline`：51 个结果块 326 passed / 0 failed；`tools_cli13_gmgn` 7/7；`tools_cli7` 2/2（临时 pack 快照）；`RUSTFLAGS="-D warnings" cargo check` 0 warning |
| 静态纪律 | PASS | 生产新增无 `panic!`/`unwrap()`/`expect(`/`unsafe`/真实 DB/网络/宿主路径/新依赖；仅读 `GMGN_API_KEY`/`RJ_ROOT`；录制器清除 `GMGN_API_KEY`/`GMGN_SOCKS_PROXY` 后子进程零真实网络 |
| **总体** | **PASS** | **无阻断项**；非阻塞项与剩余缺口见 §5 |

## 1. 独立验证（自写探针/差分，不复用研发单测结论）

### 1.1 `gmgn_client`（`/private/tmp/qa-m3-t7/rust/crates/richer-cli/tests/qa_m3t7_client_probe.rs`）

- 注入自写 FakeTransport / AdvClock / RecSleeper / SeqUuid，断言：
  - **URL/头/超时**：`GET https://openapi.gmgn.ai/v1/user/wallet_stats?chain=bsc&wallet_address=0xAbC&period=30d&timestamp=1767225600&client_id=qa-uuid-1`（`floor(now_ms/1000)`：`1767225600999.9 → 1767225600`；`1000.9 → 1`）；header 仅 `X-APIKEY: <key>`；`timeout_ms` 透传 8000/15000；baseURL 单尾斜杠剥离（`https://x//` 仅剥一个，与 JS `replace(/\/$/,'')` 同）；组件编码与 `URLSearchParams` 一致（空格 `+`、`*` 原样、`~!` 等百分号编码大写）。
  - **UUID**：每次调用恰生成一次（重试复用同一 URL/同 `client_id`）；`SystemUuid` 形状 8-4-4-4-12、版本位 `4`、variant `[89ab]`、两次调用不同。
  - **成功判定**：`code:0` 与 `code:"0"` 成功返回 `data`；`code:false`、`code:"00"` 为错。
  - **错误映射**（与真实 JS `BaseGMGNAPI` 固定时钟直跑对照一致）：`GMGNAPIError{method,path,status,apiCode,apiError,apiMessage,resetAtUnix}`；消息格式 `GET /v1/user/wallet_stats failed: HTTP 429 code=E42 error=OTHER_ERR message=nope. Rate limit resets in ~3s. ...`（`Math.ceil` 余秒；仅 `status===429 && resetAtUnix!=null` 追加）；`error:0`/`message:""` 省略；`message:{}` → `message=[object Object]`；非 JSON 503 → `(non-JSON response)`、字段 null、不重试；body `null` → `TypeError: Cannot read properties of null (reading 'code')`；body `[]`/`{}` → 通用失败文案；body `false` 等。
  - **限流单次重试**：仅 `RATE_LIMIT_EXCEEDED|RATE_LIMIT_BANNED` 且 `wait = max(reset*1000-now,0)+1000`：**5000→重试**（sleep `[5000]`，两次请求 URL 完全相同，uuid 仅 1 次）；**5001→不重试**（`now=...599999`、reset=+4s）；reset 过去 → 1000ms 重试；header 大小写不敏感、`" 1767225604abc "` parseInt→重试；缺/空/`"0"`/`"-5"`/`"abc"` → 不重试；`OTHER` 不重试（即使 429 带 reset，消息仍附余秒句）；第二次仍 429 → 只发 2 次、sleep 1 次、返回限流错；status 200 但 `error=RATE_LIMIT_EXCEEDED`+reset ≤5s 仍重试（与 JS 同）；传输错不重试；限流后传输错返回 Transport 错。
  - `rate_limit_retry_delay_ms` 直接边界（5000/5001、attempt≥max、OTHER/None）；`UnavailableGmgnTransport` fail-loud 文案；`WalletStatsProvider` trait 委托。
- JS 侧佐证：用快照真实 `src/core/gmgn-api/base-api.js`（覆写 `_buildAuthQuery`/`client.request`/`_sleep` 并固定 `Date.now`）直跑同一组错误/重试向量，URL、header、消息文案、sleep 5000/1000、无重试 5001 全部与 Rust 断言一致。

### 1.2 `build-gmgn-wallet-profiles`（自建独立 JS sandbox + 独立 Rust 假网关差分）

- 探针：`/private/tmp/qa-m3-t7-qa/{qa-sandbox.cjs,gen-scenarios.cjs,run-js.cjs,compare.cjs}`（JS 侧为 QA 自写 sandbox，**不复用**研发 `m3-tools-gmgn-profiles-sandbox.cjs`）；Rust 侧 `/private/tmp/qa-m3-t7/rust/crates/richer-cli/tests/qa_m3t7_probe.rs` 实现独立假 PostgREST/脚本化 API provider，读同一场景 JSON；输出落 `js-wp.json` / `rust-wp.json`，比对 `exitCode/stdout/stderr(去栈首行)/sleeps/queries/upserts/upsertCalls/apiCalls`。
- **结果：43/43 场景全部字段一致**（`qawp.json` 40 + `extra2-wp.json` 3；`compare-wp.log` 40 passed 0 failed）。
- 覆盖点（独立于交付 fixture 的场景）：
  - 阶段1 分页/键集：整页尾行缺钱包/缺 token 时 `afterId` 停在上一有效行并重取（1000/1500 行两场景，复现 JS quirk，rows 计数/查询过滤/多页 sleep 全等）；页中跳过行正常推进；`--since-id -5/5.9/0x10` 解析路径；`--limit 2.9/1e2` parseInt；`--days 0.5/Infinity/1e15`（RangeError `[fatal] RangeError: Invalid time value`）；重复参数首值生效；`--rank-by TOKENS` 大小写；`--min-bnb ""`；`--period 7d`；`--days`/`--refresh-days` 超界；空表/纯跳过行。
  - 排序/汇总：tokens/trades/bnb 降序稳定 tie；`0.1+0.2` 浮点；`sender/trader` 空串/0/false/空格/缺字段回退；token 大小写/空/0；覆盖百分比；dry-run 不探测表。
  - `--commit` 预检与阶段2：`--commit TRUE`（不提交）vs `true`/裸 flag；probe 报错；表不存在文案正则 4 变体（含跨行不匹配反例）；`fetched_at` 严格 `>` 边界（恰好 `freshSince` 不 fresh、+1ms fresh）；`--refresh-days 0.5/1e15`；坏/空/null/true `fetched_at`；51 目标分批 50+1；`fetch_count ||0` 全 quirk（`-3`→`-2`、`"7"`→`"71"`、`0`/`null`/`false`→`1`、`true`→`2`）；坏数据形状（`data:null/"abc"/[]`、`tags` 非数组/含 null/数字/对象、`fund_from_address` 数字/大写、`created_at:""`、`buy:"5"`、`pnl_stat:null`、empty 计数语义）。
  - 阶段3/退出码：50+1 upsert 分批 `onConflict:'address'`；51 次 50ms sleep；限流 `max-ban 0/-2/xyz(NaN)`、429→成功重置 banStreak、连续 MAX_BAN stop 前置 flush 成功/失败吞（exit2 文案仍称已落行）、循环 `flush(false)` 失败 exit3（两行 `[fatal]` 50 行丢弃）、末尾 `flush(true)` 失败外层 catch exit1、fail ratio `1/5=0.2` 不告警 vs `2/9` 告警 exit1、6 fail 仅打前 5 行 `[fail]`、429 暂停 30s 重试同钱包与 interval sleep 序列、env `GMGN_API_KEY` 缺失/空串顶层错误。

### 1.3 `gmgn-token-forensics`（自建独立 JS sandbox + 独立 Rust 差分）

- 探针：同上 `qatf.json`（38 场景）+ `extra-tf.json`（5）+ `extra2-tf.json`（1）+ `anchors.json`（9 个 anchor 格式矩阵）；输出 `js-tf.json`/`rust-tf.json`，日志 `compare-tf.log`。
- **结果：44 场景中 40 全字段一致；1 为 sandbox 捕获孤代理差异（非真实分歧）；3 场景命中 2 个非阻塞差异**（见 §5 N1/N2）。
- 覆盖点：
  - 事件/ticks：`wss_events` limit 10 无 order、首个 `token_create`、payload null/数字/对象/数组、platform/block_time null/对象；ticks 1001 行翻页 `[0,999]/[1000,1999]`；page1 错误吞→无 ticks exit1；page2 错误吞→保留前 1000 行 exit0；events/profiles 查询错误吞；profiles 51 钱包 50+1 分批、第 2 批错误吞、大写地址命中、address null 行。
  - 文件/环境边界：缺失/短/裸/非 hex token 错误；`0X` 混合大小写 lower；未知参数忽略；`--fetch-miss` 裸 flag / `"true"`（不生效）/ `"false"`（不生效）；无 ticks/无事件 exit1；无钱包除零 0%；非文本 `trade_type`（transfer 计入卖出）、false/0/空钱包回退。
  - 锚窗：`--anchor` 无 `--window` 不过滤；负 window；window `NaN/Infinity`；日期端点边界闭区间 ±1ms；`+08:00`/`+00:00` 偏移 block_time；空锚窗 TypeError；无效 anchor + window>0 RangeError；bare `--anchor`（true→1ms）；`--anchor 2026`/`0000` 匹配；legacy 格式见 N2。
  - 盘面：`px.length>1` 条件；`0/"0"/null/""/-1/"abc"` 排除、`true`→1、`"1e-9"`、`"Infinity"`；`toExponential(2)`/`toFixed` 输出；首末时间片、买/卖计数字段；`block_time` null 切片报错。
  - 参与者/画像分布：sender||trader 小写；profile 命中/miss；bot 三标签（数组含数字/对象）；`token_num` 下中位/p90/max；`realized_profit` `<0`、`(-2000,0]` 卡边界（-2000/-2000.0001/0/0.01/500）；`young ≤30d` 边界与 created_at 0/-5；同秒停机组 ≥3 排序（4+2）；字符串数值字段（raw 排除 vs top15 强转）；空命中/全 miss。
  - top15：按 buy+sell 降序稳定 tie（16 钱包取前 15）、首现时间切片、tags join/`—`/`MISS`、winrate/token_num/last_active 格式、`p.realized_profit` null→`?`、非数值 TypeError 见 N1、`last_active_sec` 无效串 RangeError。
  - `--fetch-miss`：21 miss 仅补 top20、tie 稳定、`400ms` 每次（含末个）、API 成功/传输错空消息/API 错/空 data/数组 data/upsert 失败继续且不 `prof.set`、行口径（tags 不 String map、fund 不 lower、`num(null)=0`/undefined=null、`fetch_count:1`）、全命中不发请求、锚窗过滤后仅补窗内钱包。
  - 锚窗 topN 聚合（复用 `richer_analysis::participant_profile` 与真实 JS 模块对拍）：金额 `toFixed(4)` 舍入、0.01 尘埃门、tie、top10 截断、跨钱包聚合、profile 数值字符串/布尔/null/伪值、`youngPct` 分母含 created_at_sec=0 的边界、wallets 短化 `:miss`/`:`、紧凑 JSON 键序。

### 1.4 Fixtures / recorder / index

- 结构独立核验（Node 脚本）：`gmgn_wallet_profiles.json` 31 cases、`gmgn_token_forensics.json` 25 cases；id 各自唯一；case 键齐全（id/description/args/env/clock/tables/apiResponses/expect；部分含 failures）；expect 键（exitCode/stdout/stderr/sleeps/queries/upserts/upsertCalls/apiCalls + `stderrTruncated`）；无 `divergence` 字段；无 `/Users|/private|/home|/tmp|/var|/root` 宿主路径；`stderrTruncated` 16( WP)/4(TF)，对应 expect stderr 均不含栈帧；`baselineCommit=093732b3`；`specSha256` 与当前 spec 一致。
- recorder `--check`（全部 13 个 tools recorder，逐字节比对，全部 rc=0）：
  - `m3-tools-batch2-fixtures.cjs`、`m3-tools-btc-fixtures.cjs`、`m3-tools-exp-cleanup-fixtures.cjs`、`m3-tools-gmgn-fixtures.cjs`（31+25 cases 字节一致）、`m3-tools-noconv-fixtures.cjs`、`m3-tools-pack-snapshot.cjs`（`config/strategy-packs/trading-standard-v1.json` 字节一致）、`m3-tools-pp-fixtures.cjs`、`m3-tools-roster-fixtures.cjs`、`m3-tools-strategy-cli-fixtures.cjs`、`m3-tools-strategy-fixtures.cjs`、`record-m3-tools-case-sync-fixtures.cjs`、`record-m3-tools-cli-fixtures.cjs`（含 cross-path isolated copy 校验）、`record-m3-tools-fixtures.cjs`（master：`6 op fixtures + 6 CLI cases + index 字节一致（495 ops / 495 expectIds / 20 files）`）。
- index 独立重算：20 fixtures 文件；ops 合计 495 = `totalOps`；CLI cases 合计 148 = `totalCases`；495 ops expectId 唯一 = `totalExpectIds`；每文件 sha256/bytes 与 index 一致；`specSha256` = 当前 spec sha (`93805e45…`)；合并 `sourceSha256` 30 个源文件全部与工作树实际文件 sha 一致（GMGN 5 源：`scripts/build-gmgn-wallet-profiles.cjs`、`src/core/gmgn-api/base-api.js`、`src/core/gmgn-api/portfolio-api.js`、`scripts/gmgn-token-forensics.cjs`、`src/market-analysis/participant-profile.js`）；内部一致性无反例。
- GMGN recorder 子进程零真实密钥/网络：子进程 env 删除 `GMGN_API_KEY`/`GMGN_SOCKS_PROXY` 再注入 case env；sandbox stub dotenv/dbManager/GMGN API。

### 1.5 二进制 CLI 边界探针

- `richer-cli build-gmgn-wallet-profiles --days 14`（无 env 无 `.env`）→ `Error: GMGN_API_KEY 缺失（config/.env）` exit1；`GMGN_API_KEY=`（空串）→ 同错（与 JS `!process.env.X` 同）；`RJ_ROOT` 指向含 `config/.env`（`export GMGN_API_KEY="from-dotenv"`）→ 通过 key 校验并进入扫描占位错误 exit1；`.env` 缺 key → 缺失错误；env 空串覆盖 `.env` → 缺失错误（dotenv 不覆盖已存在 env 属性，与 JS 同）。
- 别名 `gmgn-wallet-profiles` 与主名一致；带 key dry-run → 头部协议行 + `[fatal] Error: ticks 拉取失败: … 真实 DB 网关未接线` exit1；`--commit` → `[fatal] Error: 表结构预检失败…: … 未接线（需宿主注入 GmgnProfilesGateway）` exit1（探针先于扫描）。
- `gmgn-token-forensics --token <valid>` 无 DB 占位：events/ticks 错误被吞 → `无 ticks` exit1；非法 token → `Error: --token <0x…40hex> 必填` exit1。
- 超时构造核对：profiles 8000ms（`gmgn_wallet_profiles.rs:779`）、forensics 15000ms（`gmgn_token_forensics.rs:925`）。

### 1.6 回归/构建/静态纪律

- `cargo test -p richer-cli -p richer-analysis --offline`：**exit 0**，51 个 `test result` 块，326 passed / 0 failed；`tools_cli13_gmgn.rs` 7/7（fixture 全字段对拍 31+25 + client 单测 3 + row 单测 2）；`tools_cli7.rs` 2/2（临时只读复制 pack 快照后通过，已清理）。
- `RUSTFLAGS="-D warnings" cargo check -p richer-cli -p richer-analysis --offline`：exit 0，0 warning。
- 静态扫描（3 个生产文件）：无 `panic!`/`unwrap()`/`expect(`/`unreachable!`/`unsafe`/`std::net`/`reqwest`/`hyper`/`Command::new`/DB 客户端/宿主路径；仅 `unwrap_or*` 系列；依赖 `Cargo.toml`/`Cargo.lock` 零变更；环境读取仅 `GMGN_API_KEY`/`RJ_ROOT`；`lib.rs` 已注册两个子命令 + 别名 + usage/status_json（`gmgn-wallet-profiles`）；`richer`/`richer-cli` 共用 `run_cli` 分派。
- 测试全程零真实 DB/网络/API key；OQ-2 CLOSED 边界遵守：`gmgn_client` 仅最小 `GET /v1/user/wallet_stats`（Normal Auth），不依赖引擎 GMGN 门服务，无 critical auth/SOCKS/DNS 预解析。

## 2. 差异与发现

### 2.1 阻断项

无。

### 2.2 非阻塞项（建议修/留档，不阻断 PASS）

| ID | 现象 | 复现/位置 | 影响 | 建议 |
|---|---|---|---|---|
| N1 | `gmgn_wallet_profiles.realized_profit` 为非 null 非数值（字符串/布尔/对象）时，top15 的 `.toFixed(0)` TypeError 文案不一致：JS `TypeError: p.realized_profit.toFixed is not a function`；Rust `TypeError: p.realized_profit.12.5 is not a function`（或 `p.realized_profit.true …`） | `qa_tf_realized_profit_string_error`（`realized_profit:"12.5"`）、`qa_tf_realized_bool_error`（`true`）；`rust/crates/richer-cli/src/gmgn_token_forensics.rs:796-798` 用 `to_fixed_value` 返回 `"<value> is not a function"` 再拼 `"p.realized_profit."` | 仅 stderr 首行文案；exitCode=1、之前 stdout 均一致；真实列 numeric 正常返回 number/null 时不触发；现有 fixture 未覆盖 | 非数值接收者固定报 `p.realized_profit.toFixed is not a function`（对齐 `js_to_fixed_str_expr` 口径），或登记 quirk |
| N2 | `--anchor` 传入 V8 接受的 legacy 非 ISO 日期字符串时，JS `Date.parse` 有值、Rust `jstime::date_parse_ms` 返回 NaN → `RangeError: Invalid time value`（JS 会按该日期过滤并打印 `锚窗`） | `anchors.json` 9 项：**分歧** `"0"`（2000-01-01）、`"1"`、`"12"`、`"2026-1-1"`、`"Dec 25 2026"`、`"0Z"`、`"1/1"`；**一致** `"2026"`、`"0000"` 与全部 ISO 形式（含偏移/小数秒/±1ms） | 仅非 ISO 输入（用法约定 `--anchor <ISO>`）；window=0 时不影响；ISO 正常路径全一致；若 DB 出现非 ISO `block_time` 同理（实测列为 ISO） | usage 明示 ISO-only 并登记 divergence，或扩 `jstime::date_parse_ms` 的 V8 legacy 解析（共享模块，需同步其它工具） |
| N3 | `.env` 轻量解析与 dotenv 在行内注释/引号+注释边界不同：`GMGN_API_KEY= # comment` → JS dotenv 得 `""`（触发缺 key 错误），Rust 得 `"# comment"`（非空，放行）；`GMGN_API_KEY=abc # comment` → `"abc"` vs `"abc # comment"`；不支持变量展开（spec 已列为 divergence 候补） | 二进制探针（`/private/tmp/qa-m3-t7-qa/` 过程记录）；`gmgn_wallet_profiles.rs:733-769` `read_dotenv_key` | 仅影响 `.env` 值精确内容/含注释空值判断；普通带/不带引号、`export `、等号两侧空白、空串、env 覆盖 `.env` 语义均与 dotenv 一致 | 属已知轻量解析边界；如需严格对齐可去行内注释+引号后注释处理 |
| N4 | `GMGNAPIError.apiCode`/`apiMessage` 在响应 JSON 缺该字段时：JS 保留 `undefined`，Rust 归一为 `Null`（`normalize_error_field`） | `gmgn_client.rs` `parse_response`；body `[]`/`{}` 探针 | 仅库字段表示差异；CLI 只读 `apiError`/`message`，输出与退出码一致 | 可留档为库级 Minor；若要逐字段等价可保留 Undefined |
| O1 | JS sandbox 捕获的 stdout 含孤代理（lone surrogate，如 60 截断切开 emoji），Rust 输出 U+FFFD | `qa_tf_fetch_miss_21_weird` | **非真实分歧**：已验证 Node 真实 `process.stdout.write` 将孤代理编码为 `EF BF BD`（U+FFFD），与 Rust 字节一致；仅 QA/研发 sandbox 拦截 write 的字符串表示差异 | 无需修（建议 fixture 避免刻意截断出孤代理） |

源码级观察（真实 PostgREST 数据形状下不可达，未计差异）：`richer_analysis::participant_profile::aggregate_participant_profile` 对 profile 行 `Null/Undefined` 未像 JS `if (!row) miss` 判假值；`gmgn_wallet_profiles::wallet_of`/forensics `forensics_wallet_of` 对 truthy 非字符串 `sender_address` 做 `to_string()` 而 JS `.toLowerCase()` 会抛 TypeError（列类型为 text，正常为 string/null）。

### 2.3 剩余缺口 / 既有边界

1. **真实 DB 网关与 HTTP 传输占位（fail-loud）**：二进制注入 `UnavailableGmgnProfilesGateway`/`UnavailableGmgnForensicsGateway`/`UnavailableGmgnTransport`；接线前 `--commit`/扫描/`--fetch-miss` 实际 DB 或 API 路径不发请求、打印占位错误（已用二进制探针验证退出码与文案）。`--fetch-miss` 在无 `GMGN_API_KEY` 时 Rust 客户端 `api_key=""` 而 JS 为 `undefined`，仅接线后发送头时可能可观察（两者均会鉴权失败）。
2. **fatal 堆栈**：Node 未捕获/外层 catch 的多行栈不逐行复刻，仅保留首行（与既有 CLI oracle 约定一致；fixture `stderrTruncated:true`，16 WP + 4 TF；独立探针按首行比对全部一致）。
3. **`.env` 轻量解析**：见 N3（无变量展开/行内注释边界）；env 变量优先于文件、空串覆盖语义与 dotenv 一致。
4. **`SystemUuid` 非密码学 UUID**：仅满足 `client_id` 形状（version 4 / variant / 唯一），非 CSPRNG；spec 已列 divergence 候补。
5. **OQ-5 quirk 保留**：查询 error 被吞（events/ticks/profiles，含 page2 部分保留）、`num(null)=0`、末尾 `flush(true)` 失败 exit1、`--fetch-miss true` string 不生效、`--since-id`/`--max-ban` 未校验、`--anchor` 无 `--window` 不过滤——均按 spec 逐位复刻并已验证，不视为缺陷。

## 3. 证据索引（均在隔离目录，未改 main）

- 快照：`/private/tmp/qa-m3-t7`（含 QA 测试 `rust/crates/richer-cli/tests/qa_m3t7_probe.rs`、`qa_m3t7_client_probe.rs`；临时 pack 与 node_modules 软链已清理）
- QA 探针目录：`/private/tmp/qa-m3-t7-qa/`（`qa-sandbox.cjs`、`gen-scenarios.cjs`、`qawp.json`/`js-wp.json`/`rust-wp.json`/`compare-wp.log`（40 全过）、`qatf.json`/`js-tf.json`/`rust-tf.json`/`compare-tf.log`（35 过/3 差异）、`extra*-*.json`、`anchors*`、`client-probe.log`（4/4）、`rec-check-*.log`（13 个 rc=0））
- 日志：`/private/tmp/qa-m3-t7-test.log`（回归 51 块 326/0）、`/private/tmp/qa-m3-t7-warnings.log`（0 warning）

## 4. 最终裁决

**M3-T7 PASS**（无阻断项）。`gmgn_client`、两个 CLI 工具的主契约/退出码/JS oracle fixtures/index/recorder/回归/静态纪律全部通过；非阻塞项 N1（`realized_profit` 非数值错误文案）、N2（`--anchor` V8 legacy 日期格式）、N3（`.env` 行内注释）、N4（库字段 undefined/null）及剩余占位边界已列明，建议后续按 Lead 裁定补齐或在 divergence 台账登记，不影响本切片合入验收。
