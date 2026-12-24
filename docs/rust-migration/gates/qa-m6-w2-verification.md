# QA 独立验证报告：M6 `richer-web` W2 实验管理与数据读

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：commit `4f136c3b99a77362f9dfe4849dc95bb3fe92c225`（`feat(rust-web): M6 W2 33 API routes (experiments/data/delete fail-closed/position) + fixtures 255`）
- 规格：`docs/rust-migration/specs/richer-web/web-server-core.md`（sha256 `50aab9aa3897dcffdb72b293280238420a34fd72e0e0a57aa527a169dfa34a1f`，1594 行，独立复算一致；rv2，QA 预审复验 3 PASS）
- JS 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）
- 方法：`git archive 4f136c3b` 导出隔离快照 `/tmp/m6w2-qa`；在 `/private/tmp/qa-m6w2-rec`（隔离 git clone，symlink `node_modules`）重跑录制器；自写独立 Node JS 探针与 Rust example 探针（`/private/tmp/qa-m6w2-probes/`、快照内临时 `examples/qa_*_probe.rs`，未进仓库）做差分；未修改工作树代码/spec/fixtures，未连 182/真实 Supabase/外部网络（仅 loopback 与内存 Fake）。本报告为工作树唯一新增文件，未 commit。
- **复验 2 对象**：commit `514a96dc`（含修复提交 `0694c331` 与 Lead 登记 `514a96dc`）；隔离快照 `/tmp/m6w2-qa-r2`；录制验证仓库 `/private/tmp/qa-m6w2-rec2`；spec sha256 复算仍为 `50aab9aa3897dcffdb72b293280238420a34fd72e0e0a57aa527a169dfa34a1f`（未改）；复验详细记录见 §8。
- **复验 3 对象**：commit `fea21ad5`（B5-R 修复）；隔离快照 `/tmp/m6w2-qa-r3`；录制验证仓库 `/private/tmp/qa-m6w2-rec3`；spec sha256 仍为 `50aab9aa3897dcffdb72b293280238420a34fd72e0e0a57aa527a169dfa34a1f`；复验详细记录见 §9。

## 结论摘要

**复验 3 最终判定（commit `fea21ad5`，2026-12-25）：PASS —— B5-R 已闭合（独立 supabase-js wire 差分、curl loopback 实际报文、W1/W2 回归与红线均通过），无新增阻断项；M6 W2 技术验收通过（§9）。**

**复验 2 判定（commit `514a96dc`，2026-12-25，历史）：FAIL —— 首轮 B1–B8 已逐项修复/由 Lead 书面裁定（B5 主项闭合），但存在 B5 残留阻断项 B5-R（`select` 显式列空白未按 supabase-js 清理，PostgREST wire 线形不一致）；详见 §8。首轮判定保留如下。**

**首轮总体判定（commit `4f136c3b`）：FAIL（存在阻断性 fixture 失效、真实 parity 偏差、PostgREST 生产 adapter 线形/安全/红线问题、DIV-M6-007 开放边界与 owner 合同偏离；需修复并复验）。**

自动化套件本身是绿的（50 个测试函数全过、W1 324 + W2 255 cases 0 diff、recorder `--check` 字节一致），但独立探针与源码审查发现：**若干标注为覆盖关键分支的 fixture 实际走在错误分支（期望值也录错了）**；**4 类 JS↔Rust 行为偏差**（getTokens 分页单页失败、TradeSignal `created_at` falsy、Trade `status` 回退、holder 黑名单地址异常）；**生产 `PostgrestCurlDb` 的多列 `order=` 线形与 supabase-js 不一致**，以及 `count_head` 缺 Content-Range fail-open、DELETE 带 `"null"` body、service key 进 curl argv、curl 未在 O-15 清单；**W2 已消费请求体但 DIV-M6-007（br）未按 W1 约定重新评估**；**ExperimentStatsService/crypto/CaseCollectionService.getDetail 重复 owner**。

| 项目 | 结果 | 摘要 |
|---|---|---|
| `cargo test -p richer-web --offline` | PASS（套件绿，但覆盖/期望有缺陷） | parity 4 / w1_json_oracle 3 / w1_server 3 / w1_unit 22 / w2_parity 2（255 cases）/ w2_server 3 / w2_unit 13 全过；0 failed；W1 324 cases 回归全过。 |
| `cargo check --workspace --offline` | PASS（1 条既有 warning） | 全 crate 通过；仅 `richer-config` `unused dependency richer-core`（既有，本提交未触碰）。 |
| `-D warnings` / 生产禁用项 | PASS | `RUSTFLAGS=-D warnings cargo check -p richer-web --all-targets --offline` 0 warning；`src/` 无 `.unwrap()/.expect(/panic!/unreachable!/todo!/SystemTime/Date::now/.round()/unsafe/dbg!/assert!`；`Date.now` 零（Clock 注入）；`SystemTime` 零。 |
| 依赖 | PASS（无新外部 crate；curl 运行时依赖待裁） | 仅新增 workspace path `richer-strategy`、`richer-analysis`；无新外部 crate。但生产 DB adapter 依赖系统 `curl` 子进程，不在 O-15 明确清单（见 B6）。 |
| 路由覆盖 | PASS | W2 33 API 路由全部在 `w2::dispatch` 且全部有 fixture 命中；W2 10 页面由 W1 `pages.json` 覆盖；W3–W8/U/D/X 默认 404（`w2_server` 抽查 strategy-library/metrics/narrative-rounds）。 |
| Fixtures 结构 | PASS | 6 文件 / 255 cases / 255 unique id / 17 divergence（DIV-M6-001 13 + DIV-M6-003 3 + OQ-16 1），全部带 `js_baseline`、`db_calls`。 |
| Fixtures 内容有效性 | **FAIL（B1）** | case 通道 6 条 + refresh-prices 2 条 fixture state 缺关键列，全部误走「Case 集合为空」/「无 tick 数据」；`w2-create-backtest-case-partial-ok` 本应 200 却录成 400。spec §4.4/§4.2.3/§4.2.24 要求分支未测。 |
| Recorder `--check` / `--w2-oracle` | PASS | 隔离 git 仓库重录 `--slice all`：W1 324 + W2 255 与提交版**逐字节一致**；`--w2-oracle` 14/14 通过。 |
| 独立 JS/Rust 差分探针 | **FAIL（B2–B5）** | 修正 state 后 case 通道、refresh 分支 JS/Rust 一致；但发现 4 类真实响应偏差（B2–B4，含 entity/holder）与 recorder 无法发现的 wire 层问题（B5）。 |
| 删除红线 DIV-M6-001 | PASS（逻辑）/ **FAIL（adapter 红线边缘 B6）** | 14 表顺序 count-head、探针错 500 零删、有数据 409 零删、running 409、空实验才 delete、clear-all 任一有数据/running 整体 409 零删、失败中止 cleared 均与 spec 一致且 fixture 断言；但 `count_head` 缺 Content-Range 被当成 0（fail-open）。 |
| 零真实 DB/网络测试 | PASS | `FakeDb`/内存 PostgREST 语义 + loopback ephemeral 端口；`PostgrestCurlDb` 仅纯 `build_request` 单测，未真实连库（符合 QA 任务约束，但 adapter wire 层问题因此未被锁定）。 |
| 验收边界 / 台账 | 部分 | W3–W8 未做属正常切片边界；真实 Supabase 联调未做（本任务禁止）；fixture schema `responses` 扩展未入 spec；PM `ledger`/`fixture-index`/README 未同步 W2；`lib.rs`/bin 帮助仍标 M6-W1。 |

---

## 1. 构建、测试与静态证据

```text
快照：git archive 4f136c3b -> /tmp/m6w2-qa
cargo test -p richer-web --offline:
  parity.rs           4 passed / 0 failed   (W1 324 cases)
  w1_json_oracle.rs   3 passed / 0 failed
  w1_server.rs        3 passed / 0 failed
  w1_unit.rs         22 passed / 0 failed
  w2_parity.rs        2 passed / 0 failed   (W2 255 cases)
  w2_server.rs        3 passed / 0 failed
  w2_unit.rs         13 passed / 0 failed
RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline : Finished (0 warning)
cargo check --workspace --offline : Finished (仅既有 richer-config unused dependency richer-core warning)
cargo build -p richer-web --bin richer-web --offline : OK
二进制 loopback 冒烟：WEB_PORT=39123 + fake SUPABASE_* -> GET /health 200 JSON（W1 回归正常）
```

- 生产 src 扫描：`grep -rnE '\.unwrap\(\)|\.expect\(|panic!|unreachable!|todo!|unimplemented!|SystemTime|UNIX_EPOCH|Date::now|\.round\(\)|unsafe|dbg!|assert!|assert_eq!' rust/crates/richer-web/src` → **0 命中**（`unwrap_or`/`unwrap_or_else` 为 JS 缺省语义映射，非 panic 兜底；`ids.rs:54` 的 `vec![0u8;16]` 兜底见非阻塞项）。
- 网络/DB 符号：生产仅 `server.rs`（std TcpListener loopback）与 `db_http.rs`（`Command::new("curl")`）；测试零外部网络；FakeDb/内存 PostgREST 零真实 DB。
- W1 回归：commit 未改 `src/{w1,server,pages,static_files,auth,body,cors}.rs`；W1 324 fixtures/单测全过；recorder W1 `--check` 逐字节一致。
- 路由边界：W2 33 API 路线均在 `src/w2/mod.rs::dispatch`；W3–W8/U/D/X 未注册 → W1 兜底 404（`w2_server` 抽查 `/api/strategy-library`、`/api/experiment/:id/metrics`、`/api/experiment/:id/narrative-rounds` 均 404）。
- Fixture 覆盖：255 cases 对应标准化的 38 个 method+path（覆盖全部 33 个 W2 API 路由，含错误/分页/边界）；W2 10 页面在 W1 `pages.json` 的 27 活跃页中。

## 2. Fixtures 与 Recorder 验证（结构/字节/独立探针）

### 2.1 结构与录制确定性

- 6 文件计数：`experiment_crud` 47 / `create_experiment_validation` 102 / `data_read` 51 / `kline_refresh` 16 / `delete_guard` 14 / `position_analysis` 25 = **255**；255 unique id；无缺 `clock`/`db_calls`。
- Divergence 共 **17** 条：`DIV-M6-001` 13（delete_guard）、`DIV-M6-003` 3（platform-gang/platform-invalid/gangWs-ignored）、`OQ-16` 1（live privateKey missing env）；全部 `js_baseline` 在场。注意 `OQ-16` 不是 `divergence.json` 的 DIV 号（见非阻塞）。
- Recorder 隔离验证（`/private/tmp/qa-m6w2-rec`，Node v23.4.0，node_modules symlink）：
  - `node scripts/rust-parity/record-web-fixtures.cjs --check --slice all` → `{"ok":true,"check":true,...}`，W1 324（11+1+12+110+95+61+23+11）+ W2 255 全字节一致。
  - `node scripts/rust-parity/record-web-fixtures.cjs --w2-oracle` → `{"ok":true,"mode":"w2-oracle","total":14,"passed":14,"failed":[]}`。
  - 环境：冻结 `Date`/`uuid.v4`/`crypto.randomBytes`；per-case 重置 DB state/errors/responses + CaseCollectionService `_swept`；子进程 180s 超时内完成；`--check` 对 6+8 文件字节确定。
- **但 recorder 的 W2 用例定义有 state 缺列缺陷，见 B1。**

### 2.2 独立 JS/Rust 差分探针摘要（不依赖研发 harness）

自写 JS 脚本（独立内存 PostgREST fake，启动快照真实 `src/web-server.js`）与 Rust 独立 example（直接 `WebApp::handle` + FakeDb/自写 `WebDb`）对同一组输入对拍：

| 探针 | JS 基线实际 | Rust 实际 | 结论 |
|---|---|---|---|
| case 通道（补 `collection_id`）：unsynced 含 pending/failed | 400 `Case 集合含 2 个未同步成员（0xa, 0xc）…`；0 upsert | 一致 | 分支实现一致，但 fixture 未测（B1） |
| case-partial-ok（补 `collection_id`） | 200；config.platform=both；backtest `{initialBalance:55, caseCollectionId, ignoreLaunchPriceBnb:true, startTime,endTime}` | 一致 | 分支一致，fixture 录成 400 空集合（B1） |
| case-bad-time-ignored / start-invalid-end-valid | 200；非法 start 不写；end 仅写合法一侧；ignoreLaunchPriceBnb:1 不写 | 一致 | fixture 未测（B1） |
| case-time-order | 400 `backtest.startTime 必须早于 endTime` | 一致 | fixture 录成 400 空集合（B1） |
| case-unsynced-many（6 票） | 400 `…6 个未同步成员（0x1, 0x2, 0x3, 0x4, 0x5 …）…` | 一致 | fixture 未测（B1） |
| refresh-prices update 失败（补 `price_outlier:false`） | 200 `{updated:0,failed:2,message:'成功更新 0 个代币价格'}`，2 次 update 调用 | 一致 | 分支一致，fixture 误走无 tick（B1） |
| refresh-prices NaN 价格（补 `price_outlier:false`） | 200 `{updated:0,failed:0,message:'成功更新 0 个代币价格'}`，0 update | 一致 | fixture 未测（B1） |
| trades 行 `trade_status:null,status:'failed'` | `trade_status/status:'pending'` | `'failed'` | **不一致（B3）** |
| signals `created_at:null` / 缺失 | `null`→`1970-01-01T00:00:00.000Z`；缺失→`null`（键存在值为 null） | 两者均→`2026-12-25T00:00:00.000Z`（Clock now） | **不一致（B3）** |
| holder whitelist 钱包 `address:null` | 500 `Cannot read properties of null (reading 'toLowerCase')` | 200 success，忽略 | **不一致（B4）** |
| holder blacklist 钱包 `address:null` | 500 `Cannot read properties of null (reading 'toLowerCase')` | 500 `Cannot read properties of undefined (reading 'toLowerCase')` | **不一致（B4）** |
| tokens `limit=1500`，第 2 页 select 报错 | 200, tokens 1000（保留第 1 页） | 200, tokens 0 | **不一致（B2）** |
| tokens `limit=1500`，第 1 页 select 报错 | 200, tokens 500（保留并发的第 2 页） | 200, tokens 0 | **不一致（B2）** |

（Rust adapter 线形探针：`build_request` 对 `order(created_at desc).order(id asc)` 输出 `...&order=created_at.desc&order=id.asc&...`；DELETE 输出 `body=Some("null")` + `Content-Type: application/json`；headers 内 `apikey`/`Authorization: Bearer ...` 进 argv，见 B5/B6。）

---

## 3. 逐块契约核对结果（fixture + 源码）

| 块 | 结果 | 说明 / 证据 |
|---|---|---|
| 实验列表/详情/改名称/状态/系统统计 | PASS（源码+fixtures） | `listPage` order/count/filter/virtualExpId 正则、invalid 500、404/500、toJSON 脱敏/undefined 省略/epoch quirk；N15 judge；状态更新不校验值域；`updateStatus` 错误吞为 false→500 已覆盖。 |
| `PUT /api/experiment/:id` config=null quirk | PASS | 存在性 exists 先查、update payload `config:null`、NOT NULL 错误 500、不存在 500 `实验不存在`；fixture 断言 db_calls 与 body。 |
| `POST /api/experiments` 校验链 | 大部分 PASS；**case 通道 fixture 失效（B1）** | platform gang/invalid 400（零 DB）；gangWs 忽略（DIV-003）；validate→save 顺序；save 吞错仍 200；started_at null→epoch；fromConfig TypeError 文案；N7 truthy/undefined；pack/pointTypes 校验与深拷贝；live 三源（executor/reuse/privateKey）；flapWs/fourmemeWs live 参数默认；OQ-16 缺 key 500；`gangWs` 不写 config。case 通道实现经独立探针确认与 JS 一致，但 6 条 fixture 实际未走对应分支。 |
| 删除守卫 DIV-M6-001 | PASS（逻辑） | 14 表顺序 count_head（cheat_detection 用 source_experiment_id）、探针错 500 零删、命中 409 `blockingTables` 固定表序、running 409、空 200 一次 delete、clear-all 任一有数据/running 整体 409、失败中止 `cleared`；fixture db_calls 精确断言。adapter 缺 Content-Range fail-open 见 B6。 |
| signals / trades / point-types | 大部分 PASS；**TradeSignal/Trade falsy 偏差（阻断 B3）** | spec-B3 四键省略、status/direction 别名、filters/顺序/分页/限 10000、DB 错 200 空；point-types UUID 正则/100 批/点号无 pointType→null；**但 createdAt falsy 与 status fallback 偏差**；point-types 批次并发 8 退化为串行（非阻塞）。 |
| tokens / tokens metadata / token stats | 大部分 PASS；**getTokens 分页错误偏差（阻断 B2）** | spec-B2 metadata DB 错 200 `[]`、空/非数组 200 零 DB、missing body 500；view=light 列集；profiles 合并/缺失；N15 PUT 0 行 200；token stats OQ-13 恒 0；**getTokens >1000 单页错误丢全部页（阻断 B2）**；profiles/tokens 分页并发 8 退化为串行（非阻塞）。 |
| tokens-with-signals N17 | PASS | 稳定排序：null→epoch 0 排后，missing→NaN 视作相等保序；回测源重定向两次 experiments 查询与工具链一致；信号计数映射。 |
| early-trader-blacklist-stats B4 | PASS | `uniqueParticipants` 首见定值、blacklist/whitelist 取最大、无 preBuyCheckFactors 跳过、钱包 count 吞错→0；fixture 反例（5→9 响应 5；2→5 响应 5）。 |
| holder-blacklist-stats | 主路径 PASS；**地址异常 B4** | 链/回测源重定向、分页、token 快照去重、输出形状；错误吞（experiments/wallets/token_holders 查询错不抛）一致；**钱包 address null/missing 时 white/black 行为不一致（B4）**。 |
| cheat-detections / rejection-stats / portfolio / experiment stats | PASS | digest 映射/capped===true/缺键、拒因分类、42P01 与非 42P01 200 吞、OQ-13 buy/sell/virtual/live 恒 0、trades/signals 独立吞错、信号计数；fixture 全过。 |
| judge 三路由 | PASS | 400 类别/缺失 body 500、note falsy→null、judge_at Clock、PGRST116→data:null、错误 500。 |
| position-analysis 列表/详情 | PASS（fixtures 25 + 源码） | 新源 assessed 分页/映射、`asOfMs` !=null（0→epoch）/非法 asOf 抛→新源静默回落旧源（详情报 `Invalid time value`）、旧源三分支字段集差异、expression 预解析/exprError、profileCategory `__unclassified__`、summary/categories/coreMetrics/verdictCondition；localeCompare 细节见非阻塞。 |
| kline | PASS | 时间范围三优先级、token 选择/空 token 提前返回、tick 过滤/分页/1m 桶 OHLC/volume、signals source、time_range、错误文案、signals 查询错吞 200。 |
| refresh-prices | PASS（主路径；fixture 分支失效 B1） | tokens 查询错 500 `获取代币列表失败:`、无 token/无 tick/成功/NaN 跳过/update 失败计数；独立探针补测 update 失败与 NaN 分支 JS/Rust 一致。 |
| ExperimentStats FIFO | 行为 PASS（fixtures 4 条）；**owner 偏离（B8）** | FIFO/排序三级/dust/无 tick/DB 错 42P01|PGRST116→空/其它错 500；但违反 spec owner（见 B8）；web 版按 JS `created_at` 单序，M2 默认含 id tie（DIV-M2-002），复用时需对齐。 |
| Crypto / OQ-16 | 加解密 PASS；**owner 重复（B8）/文案登记（非阻塞）** | 固定 ENCRYPTION_KEY + DeterministicRandom 密文与 JS 逐字节一致（fixture `MDAwMTAy…`）；非法密文恒 `数据解密失败`；缺 key 加密 500 文案（JS 基线 200 临时 key，DIV/OQ-16 行为）。 |
| DB 查询形状 / FakeDb | 抽象形状 PASS；**wire adapter FAIL（B5/B6）** | `db_calls` 断言表/op/columns/filters 顺序/range/limit/single/body；FakeDb 实现 head/count/eq/neq/in/gt..、order nulls、JSON path 原样投影、single PGRST116 等；但 FakeDb 不模拟 HTTP wire（重复 `order=` 未被发现），也不能按调用序号注入错误（B2 未被覆盖）。 |
| W1 回归 | PASS | 见 §1。 |

---

## 4. Blocking 问题（最小反例 / 期望 / 实际 / 依据）

### B1. Fixture 覆盖失效：case 通道 6 条与 refresh-prices 2 条实际未测目标分支（且期望录错）

- **根因**：
  - `scripts/rust-parity/record-web-fixtures.cjs:1925-1944,2477-2484` 的 `case_collection_tokens` 夹具行**缺 `collection_id`**；W2 getDetail 查询 `.eq('collection_id','col-1')` 返回空（fake 与真实 PostgREST 同语义），全部落 `Case 集合为空（先在集合页添加代币）`，**零行进入 unsynced/partial/时间校验**。
  - `record-web-fixtures.cjs:2225-2234` 的两条 refresh 夹具 `wss_price_ticks` 行**缺 `price_outlier:false`**；service `.eq('price_outlier', false)` 过滤后零行 → `无 tick 数据（代币尚无成交记录）`，从未进入 `_batchUpdatePrices` 或 NaN 跳过分支。
- **错误期望实例（fixture 现存值）**：
  - `create_experiment_validation.json`：`w2-create-backtest-case-partial-ok` 期望 **400** `Case 集合为空…`（名称/intent 应为 200 成功）；`w2-create-backtest-case-unsynced` 期望 `Case 集合为空…`（应为 `Case 集合含 2 个未同步成员（0xa, 0xc）…`）；`w2-create-backtest-case-time-order` 期望 `Case 集合为空…`（应为 `backtest.startTime 必须早于 endTime`）；`w2-create-backtest-case-bad-time-ignored`、`w2-create-case-unsynced-many`、`w2-create-case-start-invalid-end-valid` 同理全落空集合错误。
  - `kline_refresh.json`：`w2-refresh-prices-update-failed-count` 期望 `无 tick 数据…`（应为 `updated:0, failed:2, message:"成功更新 0 个代币价格"`）；`w2-refresh-prices-nan-price-skips` 期望 `无 tick 数据…`（应为 `updated:0, failed:0, message:"成功更新 0 个代币价格"`）。
- **独立验证**：补 `collection_id` / `price_outlier:false` 后 JS 基线输出与 Rust 输出一致（见 §2.2 表）；因此这是**测试有效性缺陷**，不是已证 Rust 行为错，但当前 255 cases 并未锁定 spec §4.4 与 §4.2.3/§4.2.24 要求的分支，且 `w2-create-backtest-case-partial-ok` 期望本身错误。
- **spec 依据**：§4.4「`create_experiment_validation.json` … 成功 config 产物（…backtest-case…）」；§4.2.3 N7/case 通道；§4.2.24 refresh-prices 成功/无 tick/失败映射；§4.3 B1 反证锚。
- **修复**：recorder 夹具行补 `collection_id`（所有 case_collection_tokens）与 `price_outlier:false`；重新录制 6 文件并核对 `deleted`/`updated` 期望；将修正后的 case 通道/refresh 失败/NaN 加入 `--w2-oracle` 或单元测试；在 `w2_parity` 增加「fixture 不得误走空集合/无 tick」的语义断言。

### B2. `GET /api/experiment/:id/tokens`（>1000 分页）单页 DB 错误：Rust 丢弃所有页，JS 保留其它并发页

- **最小反例**：`GET /api/experiment/:id/tokens?limit=1500`，共 1500 行；第 2 页 `experiment_tokens.select(range 1000–1499)` 返回 DB 错误。
  - **JS 期望**：`200 {success:true, tokens:[1000 条], count:1000}`（`_getTokensSingleQuery` 内部 catch 该页返回 `[]`，`_mapLimit`/外层 concat 保留第 1 页；第 1 页出错时保留第 2 页 500 条）。
  - **Rust 实际**：`200 {success:true, tokens:[], count:0}`（`any_err` 直接 `return Vec::new()`）。
- **证据**：
  - JS `src/web/services/ExperimentDataService.js:884-939,1060-1099`（`_getTokensSingleQuery` 全函数 try/catch `return []`；`getTokens` 外层在 `while` 中按页 concat）。
  - Rust `rust/crates/richer-web/src/w2/experiment_data.rs:786-827`（`any_err` → 807-809 `return Vec::new()`；注释误称 JS Promise.all 会 reject）。
  - 独立探针实测见 §2.2；同源影响 `getTokensWithSignals`（limit 10000）与 `getTokenStats`。
- **spec 依据**：§4.2.19（getTokens 分页/错误复刻）、§4.3 事故反证（错误吞方向逐位复刻）、§0-9 不新增兜底；§3.8-6 服务层失败方向。
- **修复**：失败页当 `[]` 保留其它页并结束/继续（与 JS `_mapLimit` 轮次语义一致）；补 2 个 fixture/单测（第 1/第 2 页失败）；同时评估并发 8（当前 Rust 串行请求；正常响应同但错误时 db_calls 与真实延迟不同）。

### B3. Entity falsy 映射偏差：TradeSignal `created_at` 与 Trade `trade_status` 回退

- **TradeSignal `created_at`**：
  - **最小反例**：`GET /api/experiment/:id/signals` 返回行 `created_at:null`（或缺失）。JS：`new Date(null)` → `"1970-01-01T00:00:00.000Z"`；缺失/空串 → Invalid Date → JSON `null`（键在场）。
  - **Rust 实际**：`created_at` / `timestamp` 均为 **Clock now**（如 `"2026-12-25T00:00:00.000Z"`），依赖请求时钟，且 null 与缺失无区分。
  - **依据**：JS `src/trading-engine/entities/TradeSignal.js:95`（`createdAt: new Date(dbRow.created_at)`）+ `:48-49`；Rust `src/w2/entities.rs:466-469`（`truthy` 判断 else `now_ms`）；§4.1「`created_at` 来自 DB 原始行（已转 Date）」、§0-3/§0-6。受影响端点：`/signals`、`/kline` 的 `signals`。
- **Trade `trade_status` 回退**：
  - **最小反例**：`/api/experiment/:id/trades` 行 `trade_status:null, status:'failed'`。
  - **JS 期望**：`trade_status/status = "pending"`（`fromDatabaseFormat` 只传 `tradeStatus`，构造器 `tradeData.status` 恒 undefined）。
  - **Rust 实际**：`"failed"`（回退读取原始 `row.status`）；`tests/w2_unit.rs:218` 还写死了错误期望 `status == "failed"`。
  - **依据**：JS `Trade.js:45,108-132`；Rust `src/w2/entities.rs:387-393`；§4.1 只映射 19 键、§0-6。注：`docs/database.sql:319-345` `trades` 表无 `status` 列，真实表行不可达，但契约/单测错误且未来 view 可能引入。
- **修复**：`trade_to_json` 只用 `trade_status`（falsy→"pending"）；`signal_to_json` 无条件 `date_get_time(get("created_at"))` + `iso_or_null`（不读 Clock）；改 `w2_unit.rs` 期望并补 fixture（null/缺失/0）。

### B4. `holder-blacklist-stats` 钱包 `address` 异常行为不一致

- **最小反例**：
  - 白名单 `wallets` 行 `category:'good_holder', address:null`（或缺失）：JS `web-server.js:1906` `w.address.toLowerCase()` 抛 TypeError → **500 `{success:false,error:"Cannot read properties of null (reading 'toLowerCase')"}`**；Rust `src/w2/experiments.rs:1767-1774` 静默跳过 → **200 success, whitelistWalletCount:0**。
  - 黑名单行 `address:null`：JS **500 `Cannot read properties of null …`**；Rust `:1733-1737` 返回 **500 `Cannot read properties of undefined …`**（Null 被写成 undefined）。
- **依据**：JS `web-server.js:1879,1906`；Rust `experiments.rs:1729-1744,1767-1774`；严格对拍/错误文案精确性要求。注：`wallets.address` schema 为 NOT NULL（生产可达性低），但 fake/未来 schema 与黑白名单内部行为不一致必须修。
- **修复**：blacklist/whitelist 均按 JS 对非字符串 `address` 抛对应 V8 TypeError（null 用 `null`、缺失/undefined 用 `undefined`、数字/其它用 `w.address.toLowerCase is not a function`），或按 spec 明确登记偏离；补 fixture。

### B5. 生产 `PostgrestCurlDb` 多列 `order` wire 形状与 supabase-js 不一致

- **最小反例**：`GET /api/experiments`（`ExperimentFactory.listPage` 使用 `.order('created_at', desc).order('id', asc)`）。
  - **supabase-js/JS 线形**：`order=created_at.desc,id.asc`（单个合并参数；`node_modules/@supabase/postgrest-js/src/PostgrestTransformBuilder.ts:128-135` 读取 existingOrder 后逗号拼接）。
  - **Rust 实际**（`build_request` 实测）：`...&order=created_at.desc&order=id.asc&offset=0&limit=50`（`src/db_http.rs:126-137` 每个 order 独立 push 后 `params.extend(orders)`）。
- **影响**：所有多排序查询：`/api/experiments`、`DELETE /api/experiments/clear-all` 的 list、`/api/experiments/analyze-all`、`/api/experiment/:id/signals`（无 tokenAddress：`action desc, created_at desc`）等。PostgREST 官方语法为单参数逗号分隔；重复 `order=` 是否被接受/合并未实证，但已偏离客户端规范线形，且 FakeDb 只锁抽象 filters，`w2_unit.rs:716-717` 反而断言了错误的重复参数形状。
- **修复**：在 adapter 内按 supabase-js 规则将 `order` 合并为 `order=col1.dir1,col2.dir2`；更新 `w2_unit` 单测与 fixture/`db_calls` 抽象断言；真实 PostgREST 前加一次 wire 断言。

### B6. `PostgrestCurlDb` 安全/红线/依赖问题

1. **`count_head` 缺 Content-Range 被当成 0（DIV-M6-001 fail-open）**：`db_http.rs:336-361` `parse_count` 返回 None（无头/非整数/`*`）时 `count: Some(count.unwrap_or(0))`。若 2xx HEAD 缺 `Content-Range`（代理剥离/服务端异常/非 PostgREST 端点），14 个探针全 0 → 可能删除有数据实验，违背「任一探针异常 → 500 零删」红线。**修复**：`count_head` 缺有效 count 直接返回 `DbError`（500 零删）。
2. **DELETE 发送 `"null"` body**：`db_http.rs:82-85,179-189,223-236` 对 delete 设 `has_body=true` → `Content-Type: application/json` + `--data-binary @-` 写 `null`；JS supabase-js `.delete().eq()` 无 body。未在真实 PostgREST 验证；可能被拒（导致空实验删除恒 500）或被忽略。**修复**：delete（及无 body 操作）不发 body/Content-Type。
3. **service key 进 curl argv**：`db_http.rs:229-232` 通过 `-H "apikey: <svc>"` / `-H "Authorization: Bearer <svc>"` 传参；进程 argv 对同机用户/`ps`/`/proc/<pid>/cmdline` 可见，构成 key 泄漏面（`DbConfig`/`WebEnv` Debug 与启动日志虽已脱敏，但不覆盖 argv）。**修复**：改用不暴露于 argv 的通道（`curl -K` 经 stdin/0600 临时文件，或 O-15 批准 HTTP 客户端）；若沿用 curator/collector 现有模式需 Lead 书面接受。
4. **依赖口径与失败行为**：`Command::new("curl")` 不是 O-15 明确批准清单（`axum/tower-http/http` + adapter `reqwest/hyper/tokio`；spec §13/§14.3），也未复用 `richer-supabase`；curl 未安装时二进制仍启动，所有 DB 路由运行期 500 `curl spawn failed: ...`（fail-closed 但非启动 fail-fast）；超时错误为 curl stderr（`curl: (28)…`）而非 JS `请求超时（超过 72 秒）`；无 `-L` 重定向跟随，curl 默认读 proxy 环境而 undici 不读。**需 Lead 裁定**：批准 curl 适配器（并修以上安全/线形项）或改用 O-15 批准 HTTP crate/共享 `richer-supabase` 传输。

### B7. DIV-M6-007（br）开放边界：W2 已消费请求体但未重新评估/登记

- **事实**：`divergence.json` DIV-M6-007 明确「W1 无消费请求体路由，W2 消费请求体前再评估是否实现或引入批准依赖」；W1 QA 复验 3 结论亦以「W1 无消费 body」为条件。W2 新增 `POST /api/experiments`、`PUT`、`POST tokens/metadata`、`judge` 等消费 `req.body`，但 `src/body.rs:213-225` 仍对 `content-encoding: br` 返回 500 `unsupported content encoding "br"`，未实现、未改 `divergence.json`/spec 边界。
- **最小反例**：向 `POST /api/experiments` 发送合法 brotli 压缩的 JSON body + `Content-Encoding: br`：JS express.json 正常解压进入校验链（按 body 返回 400/200）；Rust 在 body 中间件直接 500 `unsupported content encoding "br"`。
- **要求**：Gate 前二选一并留痕：①实现 br（需 O-15 新依赖批准，或纯 Rust 解码）；②Lead/QA 书面将 DIV-M6-007 扩展至 W2 全部 body 路由并更新 `divergence.json` + spec 边界；不能继续以 W1 条件默认沿用。

### B8. Owner / 规格归属重复与偏离（需在 Gate 前收口或 Lead 裁定）

1. **`ExperimentStatsService` 重写**：spec §14.3「`ExperimentStatsService` owner=`richer-backtest` … Web W2 经 M2 API 调用（**W2 不重写 FIFO/收益口径**）」、§4.5/§13 依赖 `richer-backtest`。实现未依赖 `richer-backtest`，而在 `src/w2/stats_service.rs` 重写 267 行 FIFO/收益；同时 web 版按 JS 仅 `order created_at`，M2 官方 `pnl_fifo` 默认 `created_at,id` 双排序（DIV-M2-002）——直接复用需对齐查询形状。**需 Lead/PM 裁定**：抽出 M2 可注入 trades 源/查询形状给 web 调用，或显式登记重写与双份 owner。
2. **`crypto.rs` 复制 `richer-engine` CryptoUtils**：`rust/crates/richer-web/src/crypto.rs`（1054 行）与 `rust/crates/richer-engine/src/support/crypto.rs`（936 行）逐段同文（仅去掉 `from_env`、3 处 js 助手名差异 + 末尾 WebCrypto seam；scrypt/N=16384/AES-256-CBC/base64/zeroize/日志完全重复）。spec §14.3「executors/CryptoUtils 权威=M5；W5 复用 M5 纯逻辑/加密 trait，**不重复实现 scrypt/AES**」。**需收口**（共享 crate/模块或 trait 注入；至少建立同一测试向量来源）；否则两份实现会漂移，W5 必返工。
3. **`CaseCollectionService.getDetail`/`_ensureSweep` 子集重写**：`src/w2/experiments.rs:1274-1328` 重新实现 W4 owner 的 `_ensureSweep` + `getDetail`（列集/错误文案/limit 10000/order added_at）；当前行为经正确 state 验证一致，但 W4 落地后必须统一，避免两套 sweep 状态（bootAt/全局 chain）漂移。

---

## 5. 非阻塞遗留 / 建议

1. **Fixture schema 扩展未入 spec**：`fake_db.responses`（数组或 `{rows}`，用于 upsert 注入 `started_at:null` / `stopped_at` 行）仅用于 2 个 create case，W1 无影响；但 spec §3.9/§12.2 的 `web-case/v1` schema 未列该键；建议补文档/版本注记。`--w2-oracle` 模式亦未写入 spec；recorder 文件头注释仍写「M6 W1」；`assertBaselineClean` 只检查 `src/web-server.js`/`templates`/`static`，未包含 W2 依赖的 `src/web/services`、`src/trading-engine/entities`、`ExperimentFactory.js`（建议纳入基线干净检查）。
2. **OQ-16 登记/文案**：fixture 用 `divergence: "OQ-16"`（非 DIV 号）；`divergence.json` 无 OQ-16/DIV 条目；错误文案 `未设置 ENCRYPTION_KEY，无法加密敏感数据（请在 config/.env 配置固定密钥）` 未见于 spec/divergence 原文（spec 仅称「500 明确文案」）。建议 Lead/QA 确认文案并登记；同理 DIV-M6-003 摘要只列 gang 400/BAW/gangWs，未提到 invalid platform 文案去掉 `/ gang /`（fixture `w2-create-platform-invalid` 也标 DIV-M6-003）。
3. **PM 台账/状态同步**：`docs/rust-migration/ledger.json` 的 M6/`web.backend` 仍写 W1 QA/“W2–W8 pending”；`fixture-index.json` 仅含 `web/w1`（9 条路径）；`README.md`/`active-surface.md` 未同步 W2；`lib.rs` `MIGRATION_STATUS` 仍 `M6-W1`、`bin/richer_web.rs` help 写 M6 W1；`richer-cli web` 仍 usage 宣称未接线（W1 已接受等价二进制，属继承项）。
4. **并发语义退化**：JS `_mapLimit(8)`（`getTokens` 多页、`getTokenProfilesByAddresses`、`getSignalPointTypesBySignalIds`）与 `getLatestPrices(concurrency=20)`（`tick-kline-service`）为并发；Rust 上述均 `for` 串行（仅 FakeDb 同步调用序表面相同）。正常响应一致，但真实延迟显著上升、错误时已发 DB 调用集合/顺序不同（错误响应可能同）。建议按并发 8/20 实现并修正测试覆盖。
5. **`localeCompare` vs UTF-16 排序**：`position.rs::sort_created_desc`（spec 明写 `localeCompare`）与 `stats_service.rs` id tie-break 使用 `string_cmp_js`（UTF-16 码元），非 JS `localeCompare`。实测常见 ISO 时间戳与字母数字串一致；任意字符串/异常 locale 可能不同。建议归入 DIV-M1-T3-001 原则或补 fixture 锁定。
6. **`RandomIds` 随机失败兜底**：`ids.rs:51-65` `/dev/urandom` 失败/长度异常时回退全零字节 → 固定重复 UUID（静默撞主键）；应返回错误（或由调用方 500），不要兜底。
7. **FakeDb 语义边界**（非 W2 响应错但影响测试强度）：不能按调用序号/页注入错误（导致 B1/B2 无法被 fixture 捕获）；`neq` 对 NULL 行（Postgres `<>` NULL→false，FakeDb 会 true）、`ilike` 的 `_` 通配（当字面量）、`order` 重复参数 wire 均未建模；`w2_unit.rs:716-717` 锁了错误 order 线形。
8. **次要 parity/精度点**：
   - `Experiment` DB 行缺 `id`：JS `id || uuidv4()` 生成 UUID，Rust `from_db_row` 置 `Null`（PK NOT NULL 生产不可达）。
   - `get_judge` 行缺 `human_judges` 键：JS `data:undefined` 省略键，Rust `data:null`（列存在时不可达）。
   - `updateStatus` complete/stopped 的 `stopped_at`：JS 两次 `new Date().toISOString()`（毫秒边界可差 1ms），Rust 复用同一次 `now_iso`。
   - `Experiment.fromConfig` 非 BMP `charAt`/Unicode 长度极端；`refresh` 并发时 `Object.entries(prices)` 完成序与 Rust 地址序（成功/失败计数相同，update 调用序可不同）；`get_analysis` new source `token_address` 非字符串（DB varchar）；`category_breakdown` `__proto__` 键（数据约束下不可达）。
   - `PostgrestCurlDb` 无重试、超时文案与 JS 72s 包装不同、`-L` 缺失、curl 读 proxy 环境、header 名/HTTP2 响应解析细节未真实联调。
   - `Cargo.lock` 夹带无关 `richer-fa` hunk；`w2_parity` 断言消息仍写 `expected >= 240`（实际断言 >=255）；`w2_parity` divergence 仅断言 `>=15`（实际 17）。

## 6. 需 Lead/QA 裁定或 PM 跟进

1. **B7 DIV-M6-007**：实现 brotli（含 O-15 新依赖批准）或书面扩展 DIV-007 覆盖 W2 请求体路由。
2. **B6 curl 适配器**：是否批准 system curl（及 service key argv 风险处置）；否则切 O-15 批准 HTTP 客户端并复用 `richer-supabase` 传输；`count_head` 缺 count fail-closed 与 DELETE 无 body 属必改项。
3. **B8 owner**：`ExperimentStatsService` 归 `richer-backtest`（含 web 查询形状协调）、`crypto.rs` 与 M5 统一、`CaseCollectionService.getDetail` 与 W4 统一（或显式登记偏离）。
4. **OQ-16 文案/登记**与 **DIV-M6-003 摘要**、**fixture schema `responses`** 文档更新。
5. **B1 fixture 修复后重录**（并复核 255 数量变化按需更新 spec/PM 台账）。
6. **PM 台账同步**：`ledger`/`fixture-index`/README/active-surface；`lib.rs`/bin 版本标识。

---

## 7. 首轮最终判定（4f136c3b，保留历史）

**FAIL**。自动化套件与录制字节一致性通过、W1 回归与删除守卫逻辑通过，但：
- fixture 存在 8 条假覆盖/错期望（B1），未锁定 spec 要求的关键分支；
- 存在可复现的 JS↔Rust 行为不一致（B2–B4）与 wire 层问题（B5）；
- 生产 DB adapter 有高影响 wire 线形问题（B5）与红线/安全/依赖问题（B6）；
- W2 消费请求体后 DIV-M6-007 未按约定重评/登记（B7）；
- ExperimentStats/crypto/CaseCollectionService owner 合同偏离（B8）。

修复 B1–B8（或由 Lead 对 B6/B7/B8 做出书面裁定并登记 DIV/spec 更新）后，需在隔离快照重跑 `cargo test -p richer-web --offline`、recorder `--check`/`--w2-oracle`、以及新增的独立差分探针/fixture 复验。

---

## 8. 复验 2（commit `514a96dc`，2026-12-25）

**复验 2 最终判定：FAIL（首轮 B1–B8 已修复/由 Lead 书面裁定，B5 主 order 项闭合；残留阻断项为 B5-R：`select` 显式列空白清理未对齐 supabase-js）。**

### 8.1 复验环境与自动化证据

- 隔离快照：`git archive 514a96dc` → `/tmp/m6w2-qa-r2`（提交含 `0694c331` 的 W2 B1–B8 修复与 `514a96dc` 的 Lead divergence 登记；工作树未改动，仅本报告修改）。
- Spec：`docs/rust-migration/specs/richer-web/web-server-core.md` 独立复算 sha256 = `50aab9aa3897dcffdb72b293280238420a34fd72e0e0a57aa527a169dfa34a1f`（与首轮一致，未改）。
- 隔离录制仓库：`/private/tmp/qa-m6w2-rec2`（git clone + node_modules symlink；fetch 完整 SHA 后 checkout `514a96dc`）。
- 独立探针：`/private/tmp/qa-m6w2-probes/js_probe_r2.cjs`（启动快照真实 `src/web-server.js` + 独立内存 fake）、快照内临时 `rust/crates/richer-web/examples/{qa_probe.rs,qa_adapter_probe.rs,qa_curl_probe.rs}`；输出 `/private/tmp/qa-m6w2-probes/rust_probe_r2.out.jsonl`、`adapter_probe_r2.out`。未连真实 DB/网络（loopback 仅 127.0.0.1）。

| 项目 | 结果 | 证据 |
|---|---|---|
| `cargo test -p richer-web --offline` | PASS | parity 4 / w1_json_oracle 3 / w1_server 3 / w1_unit 22 / w2_parity 2（W2 263 cases）/ w2_server 3 / w2_unit 16 全过；0 failed；W1 324 cases 回归全过。 |
| `cargo test -p richer-backtest --offline --test m2_stats` | PASS | 9 passed / 0 failed（含 `get_trades_pagination_errors_and_orchestration`、FIFO/round attribution/oracle 等）。 |
| `cargo test -p richer-engine --offline --test m5_traders_support crypto` / `cargo test -p richer-core --offline` | PASS | M5 crypto 3 passed；core 5 passed / 1 ignored。 |
| `cargo check --workspace --offline [--all-targets]` / `-D warnings` | PASS | workspace 仅既有 `richer-config` `unused dependency richer-core` 1 warning；`RUSTFLAGS=-D warnings cargo check -p richer-web --all-targets --offline` 0 warning。 |
| 生产源码禁用项扫描 | PASS | `richer-web/src` + `richer-core/src/crypto.rs` 扫描 `.unwrap()/.expect(/panic!/unreachable!/todo!/SystemTime/Date::now/.round()/unsafe/dbg!` 零命中。 |
| 依赖 | PASS | `cargo tree -p richer-web --depth 1`：新增 `richer-backtest` 为 workspace path 依赖，无新外部 crate；`richer-core::crypto` 为纯 Rust 实现，`richer-core` 未新增 crypto crate 依赖。 |
| Fixtures 结构与录制 | PASS | 6 文件：`create_experiment_validation` 103 / `data_read` 55 / `experiment_crud` 50 / `kline_refresh` 16 / `delete_guard` 14 / `position_analysis` 25 = **263 cases**，263 unique id；divergence 18 条（DIV-M6-001 13、DIV-M6-003 3、OQ-16 1、DIV-M6-007 1）。 |
| Recorder `--check` / `--w2-oracle` | PASS | 隔离仓库 `--check --slice all`：W1 324 + W2 263 与 `514a96dc` **逐字节一致**；`--w2-oracle` **17/17** 通过。 |
| 二进制 loopback 冒烟 | PASS | `WEB_PORT=39124` + fake env + `--env-file /dev/null`：`GET /health` → `200 {"status":"ok",...,"service":"richer-js"}`；启动日志显示 `M6 W1+W2` 相关服务、ServiceKey、url 脱敏语义；`check_curl_available` 通过。 |
| 独立 JS/Rust 差分探针 | PASS（B1–B4 修复项） | 见 §8.2；case 通道、refresh、分页错误、trades/signals entity、holder 异常等 JS/Rust 逐项一致。 |
| 生产 adapter wire 探针 | **FAIL（B5-R）** | `order` 单参数、headers/Prefer、DELETE 无 body、count_head fail-closed、curl 安全项均通过；但显式列 `select` 空白未清理，见 §8.3。 |

### 8.2 B1–B8 闭合核验

| 编号 | 状态 | 核验证据 |
|---|---|---|
| **B1 fixture 假覆盖/错期望** | **闭合** | `record-web-fixtures.cjs` 已补 `collection_id` 与 `price_outlier:false`；6 文件重录 263 cases；`--w2-oracle` 扩至 17 条；`w2_parity.rs` 增加 case 通道/refresh 语义断言。独立 JS/Rust 探针：case-unsynced 400 `Case 集合含 2 个未同步成员（0xa, 0xc）…` / 0 upsert、case-partial-ok 200（platform both + backtest 字段）、bad-time 200 忽略非法 start/ignoreLaunchPriceBnb:1、time-order 400、start-invalid-end-valid 200 仅 endTime、unsynced-many 400 省略号、refresh update 失败 200 `updated0 failed2`、NaN 200 `updated0 failed0`，JS/Rust 全部一致。 |
| **B2 getTokens 分页单页失败丢全部** | **闭合** | `experiment_data.rs` 不再 `any_err` 丢弃；`db.rs` FakeErrorSpec 支持 `Always`/`Sequence(Vec<Option<DbError>>)` 按调用序注入错误；`w2_unit` 新增 `b2_tokens_partial_page_errors_for_signals_and_stats`。独立探针：1500 行 limit=1500，page2 失败 JS/Rust 均 1000、page1 失败 JS/Rust 均 500；与 JS `_getTokensSingleQuery`+`_mapLimit` 语义一致。 |
| **B3 Entity falsy 映射** | **闭合** | `entities.rs`：`trade_status` 只读 `trade_status`（falsy/缺失→`pending`，不再回退 row.status）；`signal_to_json` 无条件用 `date_get_time(get("created_at"))`（null→epoch 0，缺失→Invalid Date→JSON null，不读 Clock）。独立探针复验 `trade_status:null,status:'failed'`→`pending`、signals `created_at:null`→`1970-01-01T00:00:00.000Z`、缺失→`null`；`w2_unit`/`w2_parity` 期望已修正。 |
| **B4 holder 地址异常行为** | **闭合** | `experiments.rs` 抽出 `lowercase_wallet_address`，blacklist/whitelist 共用；null/缺失/非字符串分别返回与 V8 一致的 500 文案。独立探针 whitelist/blacklist 的 `address:null`/缺失均 JS/Rust 500 `Cannot read properties of null (reading 'toLowerCase')`；`w2_parity` 有语义断言。 |
| **B5 多列 order wire** | **主项闭合；残留 B5-R（阻断）** | `db_http.rs` 已按 supabase-js 合并 `order` 为单参数：`qa_adapter_probe` 输出 `order=created_at.desc%2Cid.asc`（单参数，匹配 `PostgrestTransformBuilder.ts:128-135`）；URLSearchParams 编码、`Accept-Profile`/`Content-Profile`、`Prefer` 组合、`on_conflict=id&select=*` 顺序一致。**但显式 `select` 列的未加引号空白未清理，见 §8.3。** |
| **B6 adapter 安全/红线/依赖** | **闭合（Lead 已裁定 DIV-M6-008）** | `count_head` 缺有效 Content-Range → `DbError("PostgREST count_head 响应缺少有效的 Content-Range 计数")`（探针 `HEAD_MISSING_COUNT Err`）；DELETE `body=None` 且 header 与 supabase-js 一致（`Content-Type: application/json` 保留）；`qa_curl_probe`：`RESULT_OK true`，飞行中 `richer-web-curl-<pid>-0-0.conf` mode `384` 十进制（=0600），内容含 key/url，执行后 `LEFTOVERS 0`；`build_curl_args` `KEY_IN_ARGS false URL_IN_ARGS false`，含 `-sS -L --noproxy * -m <秒> -K <path> -i`，无 shell 插值；启动缺 curl（空 PATH）退出码 1 并报 `[richer-web] 启动失败: DB adapter 启动检查失败: 无法执行 curl（DB adapter 依赖系统 curl）: No such file or directory (os error 2)`；超时 1s 文案 `请求超时（超过 1 秒）`（72s 为 `请求超时（超过 72 秒）`）。DIV-M6-008 已登记并 accepted-lead，摘要与实现的安全要求逐项一致（`-L/--noproxy` 未写入摘要，见非阻塞）。 |
| **B7 DIV-M6-007 br** | **闭合（Lead 裁定扩展 W1+W2）** | `divergence.json` DIV-M6-007 扩展为 W1+W2 全部 body 路由（status accepted-lead W1+W2 boundary）；fixture `w2-create-body-br-valid` 以 `body_base64` 携带合法 brotli 压缩 create body，expect 500 `unsupported content encoding "br"`、divergence `DIV-M6-007`、`js_baseline` status 200（保留 JS 行为对照）；实现维持 500，与登记一致。 |
| **B8 owner/规格归属** | **闭合（含 Lead 接受 W4 边界）** | 1) `stats_service.rs` 改为调用 `richer_backtest::stats::pnl_fifo::calculate_experiment_stats_with_source`，`WebTradesSource` 保持 JS `created_at asc` 单排序/分页/42P01/PGRST116→空/其它错 `查询交易数据失败:`；`richer-web/Cargo.toml` 增 path 依赖 `richer-backtest`；`m2_stats` 9 测试全过，stats fixtures/探针一致。2) crypto 单一实现移至 `richer-core::crypto`（纯 Rust）；`richer-engine::support::crypto` 与 `richer-web::crypto` 为薄 wrapper/re-export；M5 crypto 3 测试、core 测试、web 固定密文 fixture 全过。3) `CaseCollectionService.getDetail`/`_ensureSweep` 子集抽至 `w2/case_collection_subset.rs` 并注释 W4 替换；Lead 已认可为 W4 收口边界。 |
| **DIV-M6-003 / 008 / 009 登记核对** | **闭合（附非阻塞标签项）** | `divergence.json` 共 39 entries；DIV-007/008/009 均 `accepted-lead`；DIV-M6-003 补非 gang 非法 platform 按 spec 可选列表（fourmeme/flap/both）文案；DIV-M6-009 OQ-16 文案与行为一致（fixture `w2-create-live-privateKey-missing-env` 期望 500 文案、`db_calls: []`、`js_baseline` 200）。小项：该 fixture 的 `divergence` 标签仍为 `"OQ-16"` 而非 `"DIV-M6-009"`（非阻塞，见 §8.4）。 |

### 8.3 残留阻断项 B5-R：显式 `select` 列的空白未按 supabase-js 清理

- **最小反例**：
  - Rust `Query::select("strategy_library", "id, name, description, definition, version, created_at, updated_at")`（`experiments.rs:1123`；`POST /api/experiments` 带 `strategy.strategyId` 必走）以及 `Query::select("token_holders", "token_address, holder_data")`（`experiments.rs:1738`；`GET /api/experiment/:id/holder-blacklist-stats` 走）等 W2 大量显式列查询。
  - **supabase-js/JS 线形**：`PostgrestQueryBuilder.ts:118-134` 与 `PostgrestTransformBuilder.ts:44-58` 会先移除**双引号外**的所有空白（`// Remove whitespaces except when quoted`），再 `url.searchParams.set('select', cleanedColumns)`。用 Node `URLSearchParams` 复算期望：`select=id%2Cname%2Cdescription%2Cdefinition%2Cversion%2Ccreated_at%2Cupdated_at`。
  - **Rust 实际**（`build_request`，`db_http.rs:93-96` GET/HEAD 与 `:155-162` mutation `.select()`）：`qa_adapter_probe` 实测：
    `SELECT_SPACES https://example.supabase.co/rest/v1/strategy_library?select=id%2C+name%2C+description%2C+definition%2C+version%2C+created_at%2C+updated_at&id=eq.x`
    即 `encode_q` 将空白编码为 `+`，服务端解码后 `select` 列名含前导空格；未做任何空白清理。
- **影响**：所有带显式列列表（逗号后有空格）的 W2 查询均产生与 supabase-js 不同的 wire，例如 `experiments.rs:191,589,1123,1624,1738,1901`（experiments/executors/strategy_library/token_holders/strategy_signals）、`experiment_data.rs:573,637,728,833,949`（metadata->pointType、portfolio、token_profiles、experiment_tokens light 等）、`kline.rs:139,364`（wss_price_ticks）、`case_collection_subset.rs:52,65`（case_collections/case_collection_tokens）；无空格的显式列（如 `data.rs:109`、`position.rs:180`）不受影响。若 PostgREST `select` 解析不忽略列名空白，会直接报列不存在/400（生产中高概率影响创建实验策略包查询、holder 统计、tokens light/元数据、kline ticks、portfolio 等）；即使服务端容错，也违反 adapter 自述「wire shape mirrors `@supabase/postgrest-js`」及首轮 B5 线形验收口径，且当前 `w2_unit` 的 wire 测试只用 `select=*`，未锁定显式列。
- **需修复（最小）**：在 `build_request` 写入 `select` 前按 supabase-js 规则逐字符清理未加引号 `\s`（保留 `"..."` 引号内内容；GET/HEAD 与 mutation `.select` 共用），并新增 wire 单测（显式带空格列，断言无 `+`/空格且逗号 `%2C` 保留）及至少一个独立 wire 断言（如 strategy_library 或 token_holders）。
- **复验状态**：已在复验 3（commit `fea21ad5`）修复闭合，见 §9；其余 B1–B4、B5 主项、B6–B8 已闭合。

### 8.4 非阻塞遗留 / 新观察

1. **`.in` 过滤线形细节**：supabase-js `PostgrestFilterBuilder.ts:357-384` 会 `Set` 去重并对含 `[,()]` 的字符串值加双引号；Rust `build_request` 的 `in` 分支仅 `join(",")`。当前 W2 观测路径的 `.in` 值域为 UUID/地址/状态枚举，无该保留字符且基本无重复，未发现实际响应/调用差异；**已在复验 3（`fea21ad5`）一并对齐，见 §9.3**。
2. **OQ-16 fixture 标签**：`w2-create-live-privateKey-missing-env` 的 `divergence` 仍为 `"OQ-16"`，与 `divergence.json` 的 `DIV-M6-009` 编号不一致；建议改标签或补映射说明（行为、db_calls、js_baseline 均正确）。
3. **DIV-M6-008 摘要与 `-L/--noproxy`**：实现新增 `-L` 与 `--noproxy *`，摘要只写安全条款；`-L` 下 curl 对自定义 header 的跨主机转发行为未做真实联调/未在 DIV 说明，建议补充登记或限制重定向。另：临时 curl 配置文件在进程被 SIGKILL 等无 Drop 路径下可能残留（mode 0600，含 key）；属既有临时方案边界，建议在 DIV-008 标注。
4. **首轮非阻塞项进度**：recorder 头部注释、`assertBaselineClean` 纳入 services/entities/ExperimentFactory、`lib.rs::MIGRATION_STATUS`（`M6-W1+W2`）与 `richer_web --help`（M6 W1+W2）已修；PM `ledger.json`/`fixture-index.json` 仍写 W1/W2 pending，`README.md`/`active-surface.md` 仍未同步 W2（需 PM 跟进）；并发语义退化（JS concurrency 8/20 vs Rust 串行）、`localeCompare`、`RandomIds` 零字节兜底、FakeDb 语义边界、fixture schema `responses`/`--w2-oracle` 文档等仍按 §5 保留跟踪。
5. **参数顺序次要差异**：个别 JS 链先 `.range()` 后 `.order()` 而 Rust 参数 order/offset/limit 顺序不同（如 getTrades/getSignals 路径）；URL 参数语义等价、PostgREST 不依赖顺序，不作为阻断；如需严格字节 parity 可统一按调用序记录参数。

---

## 9. 复验 3（commit `fea21ad5`，2026-12-25）

**复验 3 最终判定：PASS（B5-R 闭合；B1–B8 及复验 2 阻断项全部闭合/裁定闭合，无新增阻断项）。**

### 9.1 对象、变更范围与环境

- 修复提交 `fea21ad5` 自身仅改 2 个文件：`rust/crates/richer-web/src/db_http.rs`（新增 `js_is_whitespace` / `clean_select_columns`，GET/HEAD select 与 mutation `.select()` 共用清理；`.in` 增加 Set 去重与保留字符引号）与 `rust/crates/richer-web/tests/w2_unit.rs`（新增 `db_http_select_columns_clean_matches_supabase_js` 并加强 curl loopback 显式列 wire 断言）；未改 fixtures/spec/Cargo 依赖。
- 隔离快照：`git archive fea21ad5` → `/tmp/m6w2-qa-r3`；录制验证仓库 `/private/tmp/qa-m6w2-rec3`（checkout `fea21ad5`）；spec sha256 = `50aab9aa3897dcffdb72b293280238420a34fd72e0e0a57aa527a169dfa34a1f`（未变）；fixtures 仍 6 文件 / 263 cases / 263 unique / 18 divergence（DIV-M6-001 13、DIV-M6-003 3、OQ-16 1、DIV-M6-007 1）。
- 独立验证工具：真实 supabase-js `PostgrestClient`（`@supabase/postgrest-js` 2.93.3，与 `@supabase/supabase-js` 2.93.3 一致）捕获实际请求 URL；Rust 独立 probe 直接调用 `build_request`/`PostgrestCurlDb` 并经真实 curl loopback 测试。全程零真实 DB/外网（仅 127.0.0.1 loopback）。

### 9.2 自动化、回归与红线

| 项目 | 结果 | 证据 |
|---|---|---|
| `cargo test -p richer-web --offline` | PASS | parity 4（W1 324 cases）/ w1_json_oracle 3 / w1_server 3 / w1_unit 22 / w2_parity 2（W2 263 cases）/ w2_server 3 / **w2_unit 17**；0 failed。新增 `db_http_select_columns_clean_matches_supabase_js` 与 `db_http_curl_adapter_loopback_wire_and_count_fail_closed` 均通过。 |
| Recorder `--check` / `--w2-oracle` | PASS | `/private/tmp/qa-m6w2-rec3`：`--check --slice all` W1 324 + W2 263 与 `fea21ad5` 提交版逐字节一致（W2 文件计数 50/103/55/16/14/25；W1 计数 11/1/12/110/95/61/23/11）；`--w2-oracle` 17/17 通过。 |
| `cargo check --workspace --offline` / `-D warnings` | PASS | workspace 仅既有 `richer-config` `unused dependency richer-core` 1 warning；`RUSTFLAGS=-D warnings cargo check -p richer-web --all-targets --offline` 0 warning；`cargo tree -p richer-web --depth 1` 无新外部 crate（仅 path deps + serde/serde_json）。 |
| 生产源码禁用项扫描 | PASS | `richer-web/src` + `richer-core/src/crypto.rs` 扫描 `.unwrap()/.expect(/panic!/unreachable!/todo!/SystemTime/Date::now/.round()/unsafe/dbg!` 零命中。 |
| 二进制 loopback 冒烟 | PASS | `WEB_PORT=39125` + fake env：`GET /health` → `200 {"status":"ok",...}`；启动日志正常；`check_curl_available` 通过。 |
| curl 安全探针（复验 2 项回归） | PASS | `qa_curl_probe`：`RESULT_OK true`；飞行中配置 `richer-web-curl-<pid>-0-0.conf` mode `384`（=0600）、含 key/url；`LEFTOVERS 0`；1s 超时错误 `请求超时（超过 1 秒）`。 |
| W2 红线/删除守卫 | PASS | `w2_unit` 的 `delete_guard_14_table_order_and_rejections`、`w2_server` 3 项、`w2_parity` 263 cases 全过；fixtures 与 `db_http` 之外代码未变，14 表 count-head fail-closed/有数据 409 等断言保持。 |
| W1 回归 | PASS | W1 324 fixtures + w1_* 测试全过；recorder `--check` W1 逐字节一致。 |

### 9.3 B5-R 独立闭合证据（对比真实 supabase-js wire）

**1) `clean_select_columns` 空白集合精确性（全 Unicode 标量扫描）**
- 用 Node 对全部 Unicode 标量值（0..=0x10FFFF，跳过代理区）扫描真实 JS `/\s/`：共 **25** 个码点：`9,a,b,c,d,20,a0,1680,2000-200a,2028,2029,202f,205f,3000,feff`。
- 用 Rust 独立 probe 对同一全集调用 `clean_select_columns("x{cp}y")` 取被移除码点：列表与 Node **完全一致**（25 个，0 差异）。确认：NBSP/FEFF/U+2003 等在引号外移除；**U+0085、U+180E、U+200B 不移除**（U+0085 在真实 JS 中非 `\s`，Rust 未误删；U+FEFF 被移除）。

**2) `select` 清理与 URLSearchParams 编码（真实 `PostgrestClient` 捕获 URL 逐条对比）**
- 共享用例 12 个 `select` 输入 × 4 操作（GET `.select`、HEAD `.select({head:true,count:'exact'})`、PATCH `.update().eq().select`、POST `.upsert({onConflict:'id'}).select`）= **48 条 URL 全部与 Rust 输出完全相同（0 diff）**。
- 覆盖输入：显式多列带空格；别名/嵌套函数（`alias:name`、`nested ( a , b )`）；双引号标识符内空格；`""` 双引号转义；反斜杠+引号边缘（含未闭合引号 toggle 行为）；NBSP/FEFF/emspace 在引号外移除、U+0085 保留；引号内 NBSP/FEFF/U+0085 保留并按 URLSearchParams 编码为 `+`/`%C2%A0`/`%EF%BB%BF`/`%C2%85`；emoji；空字符串/全空白/仅引号空白；制表/换行/行分隔符；单引号/反斜杠普通字符。
- 关键示例（JS 实际 = Rust 实际）：`get` → `...?select=id%2Cnameasn%2C%22full+name%22%2Cnested%28a%2Cb%29%2C%22quoted+%22%22inner+space%22%22+col%22...`；`upsert` → `on_conflict=id&select=...`；`head` 同 GET URL（方法 HEAD）；mutation `.select()` 同样清理且 `select` 参数位于 filters 后（与 supabase-js 调用序一致）。

**3) `.in` 去重与保留字符引号（真实 `PostgrestClient` 捕获 URL 对比）**
- 共享用例 6 个（去重/类型混合/保留字符/空数组/null-bool 重复/空白字符串）= **6 条 URL 与 Rust 完全相同（0 diff）**：
  - `["a","a","a,(b)","a,(b)",5,"5",null,"null",true,"true"]` → `id=in.%28a%2C%22a%2C%28b%29%22%2C5%2C5%2Cnull%2Cnull%2Ctrue%2Ctrue%29`（Set 首现去重；数字 5 与字符串 "5" 不混同；null 与 "null" 不混同；含 `,()` 的字符串按 supabase-js 原样双引号包裹）。
  - 保留字符混合/空数组/含空格值/引号与反斜杠字符串均一致。
- 说明：`.in` 对 JSON 对象/数组值按 JS Set 引用语义（两个独立对象不去重），W2 调用均为字符串/UUID/地址/枚举，本轮覆盖其相关值域。

**4) 真实 curl loopback 报文**
- 独立 Rust probe（`qa_r3_curl_wire_probe.rs`）启动 127.0.0.1 假 PostgREST，使用生产 `PostgrestCurlDb` 发出 GET（显式列+嵌套/引号+`.in` 重复+多列 order+range）与 PATCH `.select()` 两条请求：
  - `GET_OK true` / `PATCH_OK true`；`LEFTOVERS 0`。
  - 抓到的原始请求目标与真实 supabase-js `PostgrestClient` 对同链路捕获的 path+query **逐字节相等**（GET 与 PATCH 均 `true`），包含 `select=...` 清理、`in` 去重+引号、单参数 `order=created_at.desc%2Cid.asc`、`offset/limit`。
- 注：复验 2 的 `qa_adapter_probe` / `qa_curl_probe` 检查的 `count_head` fail-closed、DELETE 无 body、0600 配置、无 argv key、超时映射等 B6 项回归通过。

### 9.4 结论与剩余非阻塞项

- **B5-R 闭合**：`clean_select_columns` 的实现与 supabase-js 算法在全部 Unicode `\s` 集合、引号/转义/嵌套/空白/大小写无关编码上逐条一致；GET/HEAD 与 mutation `.select()` 均已接入；`.in` 去重/引号线形也已对齐。`w2_unit` 新增单测与 curl loopback 实际报文锁定该防线。
- **无新阻断项**：W1 324 + W2 263 全过、recorder `--check` 字节一致、`--w2-oracle` 17/17、workspace check 仅既有 warning、`-D warnings` 0 warning、禁用项 0 命中、loopback health 200、curl 安全/清理回归通过。
- **仍为此前非阻塞跟踪项**（不影响本轮 PASS）：§8.4 所列 `.in` 对象引用边界（W2 不涉及）、OQ-16 fixture `divergence` 标签仍为 `"OQ-16"`（建议映射 `DIV-M6-009`）、DIV-M6-008 文档未记 `-L/--noproxy`、SIGKILL 残留边界、PM `ledger`/`fixture-index`/README 尚未同步 W2、并发语义/`localeCompare`/`RandomIds` 兜底/FakeDb 边界等；PM 台账在 Gate 前同步即可。

---

### 附：独立验证产物路径（仅 /tmp，不随仓库提交）

- 首轮隔离快照：`/tmp/m6w2-qa`
- 首轮隔离 git/录制验证：`/private/tmp/qa-m6w2-rec`
- 首轮自写 JS 探针：`/private/tmp/qa-m6w2-probes/js_probe.cjs`（输出 `js_probe.out*.jsonl`）
- 首轮自写 Rust 探针：`/tmp/m6w2-qa/rust/crates/richer-web/examples/qa_probe.rs`、`qa_adapter_probe.rs`（仅快照内，不属提交）
- 复验 2 隔离快照：`/tmp/m6w2-qa-r2`（commit `514a96dc`）
- 复验 2 隔离 git/录制验证：`/private/tmp/qa-m6w2-rec2`
- 复验 2 JS 探针/输出：`/private/tmp/qa-m6w2-probes/js_probe_r2.cjs`、`js_probe_r2.out.jsonl`
- 复验 2 Rust 探针/输出：`/tmp/m6w2-qa-r2/rust/crates/richer-web/examples/qa_probe.rs`、`qa_adapter_probe.rs`、`qa_curl_probe.rs`（仅快照内，不属提交）；`/private/tmp/qa-m6w2-probes/rust_probe_r2.out.jsonl`、`adapter_probe_r2.out`
- 复验 3 隔离快照：`/tmp/m6w2-qa-r3`（commit `fea21ad5`）
- 复验 3 隔离 git/录制验证：`/private/tmp/qa-m6w2-rec3`
- 复验 3 wire 用例与 JS/Rust 输出：`/private/tmp/qa-m6w2-probes/cases_r3.json`、`js_wire_r3.cjs`、`js_wire_r3.out.json`、`rust_wire_r3.out.json`
- 复验 3 curl loopback / 安全探针输出：`/private/tmp/qa-m6w2-probes/curl_wire_r3.out`、`curl_security_r3.out`、`recorder_check_r3.out`、`w2_oracle_r3.out`
- 复验 3 Rust 探针：`/tmp/m6w2-qa-r3/rust/crates/richer-web/examples/qa_r3_wire_probe.rs`、`qa_r3_curl_wire_probe.rs`、`qa_curl_probe.rs`（仅快照内，不属提交）
