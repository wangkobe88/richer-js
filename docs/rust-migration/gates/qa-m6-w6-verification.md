# QA 独立验证报告：M6 `richer-web` W6（图表与代币全局读，13 路由 + U `/api/gmgn-wallet-profiles`）

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：main `d50a587ad`（W6 实现 `d1e2e1276` + main JsVal 适配 `3dac398a2`；合并 HEAD 即 `d50a587ad`）
- 规格：`docs/rust-migration/specs/richer-web/web-server-core.md` §8（含 §8.7 U）、§3.7/§3.9/§11、§12/§13
- 隔离快照：`git worktree add --detach /private/tmp/qa-m6-w6 d50a587ad`（未改 main 工作树代码/fixtures/spec；编译/测试/探针全在快照与 `/private/tmp/qa-m6-w6-target`，`CARGO_TARGET_DIR=/private/tmp/qa-m6-w6-target CARGO_BUILD_JOBS=2`）
- 环境说明：验证中途 `/private/tmp/rm-w5/node_modules` 被外部清理消失（原只读引用不可用）；改用同一只读副本 `/private/tmp/qa-w5-deps/node_modules`（express 5.2.1 / @supabase/supabase-js 2.93.3 / dotenv 16.6.1，105 包，未使用 Desktop 软链）
- 方法：官方 9 文件 78 fixtures 复核 + 自写额外 191 条 JS 基线↔Rust HTTP/服务差分（真实 `src/web-server.js` + 内存假 PostgREST，fake fs overlay；完整留档于 `/private/tmp/qa-m6-w6-probes/`）+ 纯函数随机/边界 JS oracle 631 例 + 独立有状态缓存/TTL 探针 + 真实 `richer-web` 二进制 loopback（假 PostgREST，零真实 DB/外网）+ 全量回归与静态纪律扫描。未连真实 Supabase/外网；未 commit/push。

## 结论摘要（最终，已含 §9 复验补记）

**W6：PASS（复验 main `b917bdcb7`）。** 初验唯一阻断项 W6-B1（继承自 W1 共享页路由的 param 解码缺口，命中 `/trader/:address` 畸形 percent）已由 main `84bd7fb86`/`7e07418c7` 修复并在本次 `b917bdcb7` 隔离快照真实二进制复验闭合；W6 自有 API 路由/纯函数/缓存/TTL/U 只读/官方 fixtures/W1–W6 回归全部通过；其余为非阻塞边缘项或已接受 DIV（见 §7）。初验基线为 `d50a587ad`，复验细节见 §9。

| 项目 | 结果 | 摘要 |
|---|---|---|
| 路由覆盖与顺序（13 W6 + U=14 端点） | PASS（复验） | 11 W6 API + 2 页面 + U `/api/gmgn-wallet-profiles` 全部注册；方法/大小写/尾斜杠/HEAD/多段 404/API 与页面畸形 percent 500 均与 Express 一致（页面项初验 W6-B1 已在 `b917bdcb7` 闭合，见 §9） |
| 官方 9 文件 78 cases | PASS | 结构 `web-case/v1`/`slice:w6`、78 id 唯一、无宿主路径、无 `divergence`/`js_baseline`、均有 `body_sha256`/`body_length`；`recorder --check --slice all` `ok:true` 逐字节可复现；`cargo test` w6_parity 全过 |
| 独立 JS↔Rust HTTP 差分（extra 191 cases） | 166 pass / 25 diff | 1 条 DIV-M6-012 接受排序；3 条 W6-B1；21 条非阻塞边缘（JSON 报错文案/1e400/0o17/JSONB 假值 profile/null 行/目录假文件/多批错误 db_calls 等） |
| 纯函数独立 oracle（631 例） | 核心域 PASS（606/606） | 标准 ISO 时间、数值/null block/log、字符串钱包域 0 diff；边界/降采样/尘阈值/COALESCE/跨 0/保末点全过；仅非常规输入有边缘差异（时区省略时间、NaN 排序非传递、对象身份、`0o` 前缀） |
| 独立缓存/TTL 探针 + 真实二进制 | PASS | famous/smart mtime 组合缓存与重载、缺文件、损坏不缓存；arb-bot 10min 严格边界/TTL 缓存/fail-open 不缓存；真实二进制全端点 loopback、service key、日志、认证矩阵、页面字节/头/静态/404 通过 |
| `cargo test -p richer-web --offline` | PASS | 初验 `d50a587ad`：22 个测试二进制 131 测试函数 0 fail；复验 `b917bdcb7`：22 个二进制 **134 测试函数 0 fail**（W6：parity 2 / server 2 / unit 12） |
| `RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline` | PASS | 0 warning，EXIT=0 |
| 静态纪律 / 依赖 / 红线 | PASS | `src/w6` 与 `src/services` 无 unwrap/expect/panic/todo、无网络/系统时钟/宿主路径；W6 commit 未改 Cargo.toml/lock；U 路由仅只读表；`trader-trades.js` 新口径未作默认 |
| DIV-M6-009 / 011 / 012 | 登记确认 | 012 实际行为与接受注记一致（非 ISO builtAt 确定性序差异见 §5）；009/011 已在 `divergence.json` 登记 |

---

## 1. 路由覆盖与逐项契约

### 1.1 注册与顺序（`rust/crates/richer-web/src/w6/mod.rs` + `pages.rs:47-48`）

- **11 W6 API**：`GET /api/ticks`、`GET /api/tokens/holder-series`、`GET /api/tokens/price-series`、`GET /api/rosters/famous-wallets`、`GET /api/rosters/smart-money-wallets`、`GET /api/rosters/arb-bot-wallets`、`GET /api/buy-point-sets`、`GET /api/buy-point-set`、`GET /api/token-ticks/info`、`POST /api/tokens/profiles`、`GET /api/trader/:address/trades`。
- **U 只读**：`GET /api/gmgn-wallet-profiles`（仅 `gmgn_wallet_profiles` select，无写入、不调 GMGN API，符合 §8.7/§11.1/OQ-3）。
- **2 页面（W6）**：`GET /token-ticks`（`token_ticks.html`）、`GET /trader/:address`（`trader_detail.html`）。
- 独立核对：官方 fixtures + extra 191 条（pages 35 / ticks 24 / series 12 / profiles+info 16 / rosters 34 / buy-point-sets 37 / trader 21 / gmgn 12）。`/api/trader/:address/trades` 仅 GET，与 W5 `POST /api/trader/:address/analyze-position` 方法隔离；`/api/buy-point-sets` 与 `/api/buy-point-set`、`/api/token-ticks/info` 与 `/token-ticks` 无冲突；`/API/TICKS` 大小写不敏感命中；尾斜杠所有 W6 API/页面与 Express 一致（`strip_optional_trailing_slash`）；`POST /token-ticks`、`/trader/`、`/trader/a/b`、`/trader`、`/api//ticks`、`/api/trader///trades` 均 404 `{"success":false,"error":"Not found"}`；`HEAD` 正常走 GET 路由且抑制 body（`/api/ticks`、`/api/rosters/arb-bot-wallets` 实测同 JS）。
- API 畸形 percent：`GET /api/trader/%ZZ/trades`、`/api/trader/%E0%A4%A/trades` → 500 `Failed to decode param '<raw>'` 零 DB（同 JS）；`%2F` 参数解码后 `%2F→/` 同 Express。
- **页面畸形 percent（W6-B1）**：`/trader/%ZZ`、`/trader/%E0%A4%A`、`/trader/abc%ZZdef` → Rust **200 HTML**（真实二进制亦确认 200 + 8624B 模板）；JS 基线 500 `{"success":false,"error":"Failed to decode param '<raw>'"}` 零库。根因：`pages.rs::pattern_matches` 的 `ParamOnly`/`ParamSuffix` 从未调用 `decode_path_param`（W1 起即如此，W5 已记录；W6 新增 `/trader/:address` 命中）。`/trader/%00`、`/trader/0xAB%2FCD`、`/trader/0xabc/`、`/TRADER/0xAbC` 均同 JS。

### 1.2 端点契约逐项（官方 fixtures + extra 探针）

| 端点 | 验证要点 | 结果 |
|---|---|---|
| `GET /api/ticks` | 必填校验（缺/空 `tokenAddress` 400 精确文案）；固定过滤顺序 `eq token / eq price_outlier=false / not_is price_usd null / order block_time asc`；`from/to/tradeType` 真值追加；`withinSeconds` 非有限/≤0 跳过，正有限先查首 tick（仅 token+outlier+not-null、limit 1，error 静默忽略）再 `lte windowEnd`；首 tick 非法日期/超大窗口 → 500 `Invalid time value`；`limit`/`offset` parseInt||默认与 5000 上限；`count exact`；响应 `{success,data,pagination:{total,limit,offset}}` 无顶层 count；DB 错 500 精确 message；行字段原样透传 | PASS（official 9 + extra 24） |
| `holder-series` / `price-series` | 缺参 400；PAGE 5000；`count exact`；N4 顺序「push→offset+=len→空页或达 total break→>500000 才 400」边界四例（505000 文案精确、500001 末页 1 行 200、count=null 越线 400、空页停）与附加边界（count=0/-1/500000/500001、第二页 DB 错）全符合；holder 查询 8 列、无 price 过滤；price 查询 2 列 + outlier 过滤；meta/错误文案/成功日志（真实二进制逐字 `holder-series 重建: … holders=…`、`price-series 重建: …`） | PASS（official 5+19 相关 + extra 12） |
| `GET /api/token-ticks/info` | 必填 `token` 400；7 列查询 `eq token / order discovered_at desc / limit 1`；无行 `data:null`；DB 错 500；tie 取首行、额外列不输出 | PASS（official 4 + extra 5） |
| `POST /api/tokens/profiles` | 仅 `addresses` 数组内字符串且非空 → 去重（**trim 前**）→ trim → 滤空 → slice 2000（2001 地址实测 10 批 200）；空输入 200 `{success:true,data:{},count:0}`；200/批 `.in`；DB 错（单批/多批/第 2 批）返回空 map/count 0（200）；输出 `{max_change_percent: p??null, category: p??null}` 保留 0/false/字符串；重复 JSON 键 last-wins；Unicode trim（NBSP/BOM/ZWSP）同 JS；`failed` 丢弃已成功批结果 | PASS（official 7 + extra 10；多批错误 db_calls 差异见 W6-N5） |
| `GET /api/rosters/famous-wallets` | 路径 `config/rosters/famous-copy-wallets.json` + 可选 profiles；`stat` 失败 500 `ENOENT…stat`；cacheKey=`mtimeMs|mtimeMs|none`；wallets `String().toLowerCase()`（数字/null/bool/数组/对象）；`version||null`；behavior/behaviorTaxonomy 非 plain object→`{}`；profiles 缺文件 `{}`、truthy object/array 原样、null/false/字符串→`{}`；响应剔除 cacheKey；损坏 JSON 500；缓存同 mtime 不重读、新 mtime 重载（独立探针 + 真实二进制） | PASS（official 7 + extra 16；报错文案见 W6-N1） |
| `GET /api/rosters/smart-money-wallets` | 缺文件 200 `{wallets:[],profiles:{},meta:{reason:'file_missing'}}`（缓存后删文件仍返回 file_missing）；JSON 对象键**插入序**保序（非字母序实测 `0xZZ,0xAA,0xMM,0x11`，`preserve_order`）；smartmoney/kol 对象/数组/null/字符串边界；info 各字段 `||` / `Number()||0` / tags 数组校验；meta snapshots/startedAt/smartmoney/kol 计数；mtime 缓存/重载/损坏不缓存；顶层数组/字符串/null 容错 | PASS（official 5 + extra 12；报错文案/1e400 见 W6-N1/N2） |
| `GET /api/rosters/arb-bot-wallets` | 标签集 `{arbitrager,sandwich_bot,wash_trader}`；1000 游标 `order address asc`（省略 `limit` 时默认 1000？实为 `.limit(1000)`，官方 fixture 断言 filters 顺序）；999/1000/1000·0/1000·1 分页；失败 fail-open 200 `load_failed` 不缓存；成功缓存 TTL 10min（严格 `<`：+599999 命中、+600000 重载，独立探针）；`wallets/profiles/meta` 形状、tags 顺序与重复、地址/数值转换、winrate/realized 有限性 | PASS（official 4 + extra 10；null 行/0o17 见 W6-N4/N6） |
| `GET /api/buy-point-sets` | 目录不存在 `[]`；非 `.json`/`.JSON` 跳过；`*-ticks` 跳过；`*-signals` 仅同名基 set 存在时跳过；目录项/读取失败/坏 JSON 生成 error entry 不抛；`builtAt||null`、`points` 数组长度、`counts.tokens||0`、「`sampleRule.source||null`」；排序 ISO 降序 + 空置后（DIV-M6-012 非 ISO 确定性 UTF-16 已接受）；目录为文件 500 ENOTDIR | PASS（official 2 + extra 14；坏 JSON 文案/目录假文件/非 ISO 排序见 §5） |
| `GET /api/buy-point-set` | 缺 `set` 400；`assertSetName` 防穿越（`../evil`/`a..b`/`a/b`/`a\n`/空格/非 ASCII/空）；404 `set 不存在`；JSON 解析/损坏 500；仅 `token` truthy 时过滤 points（lower）并读伴生 `<name>-signals.json`（缺文件无 signals 键；`marks[k]||[]`）；无 token 不读 signals；null doc/数组/字符串/数字/布尔 doc 与 JS 一致；points 非数组/null/doc null 错误行为；token 数字/数组/空串边界 | PASS（official 9 + extra 12；error 文案与 marks 数组 key 边缘见 W6-N8/N9） |
| `GET /api/trader/:address/trades`（OQ-5 内联旧口径） | 无 EVM 校验；`trader_address` 等值；`price_outlier=false`；`order block_time desc`（同刻 stable 保持 fake 拉取序）；PAGE 1000 / MAX 10000（1000 恰好 2 次查询、1001、10000 恰好截断 `truncated:false`、11 页触发 `truncated:true` 只 10 次查询）；主查询错 500 立即停（无 log）；symbol/platform 200 批（201 令牌 2 批全发、批错 warn 不阻断、首非空优先、falsy 跳过）；`tokenClassifications` 走 `getTokenProfilesByAddresses`（200 批串行、`category` truthy、source/classifiedAt `||null`、maxMcap 顶层/回退 profile）；experiments 200 批串行、错误忽略、缺字段键省略；响应 9 键完整；`%2F` 解码进 `traderAddress` | PASS（official 8 + extra 21；profile 假值/并发见 W6-N3/N5） |
| `GET /api/gmgn-wallet-profiles`（U） | 逗号串 trim+lower、EVM `/^0x[0-9a-f]{40}$/`（`0X` 大写前缀先 lower 后命中）；空/非法 400 精确文案；>100（含重复）400 `单次最多 100 个钱包`；恰好 100 200；重复参数数组按 `String(array)` 逗号连接同 JS；查询 9 列 `.in`；行 null 500 同 JS TypeError 文案；DB 错 500 `画像查询失败: <msg>`；结果小写地址键、缺键不补；仅只读 | PASS（official 4 + extra 12） |
| 页面 `/token-ticks`、`/trader/:address` | 模板字节/响应头（Content-Type/text/html、Cache-Control public max-age=0、Accept-Ranges、Content-Length、ETag/Last-Modified 由 W1 机制）与 JS 录制哈希一致；尾斜杠/大小写/编码参数/404 同 JS；真实二进制实测 200；**畸形 percent 不符（W6-B1）** | 模板/头/404 PASS；畸形 percent FAIL |

## 2. 官方 W6 fixtures（9 文件 / 78 cases）

- 结构：9 文件均 `schema:"web-case/v1"`、`slice:"w6"`；78 个 case id 全局唯一；case 键仅 `id/request/env/clock/fake_db/expect(±fake_fs)`；无 `/Users/`、`/private/`、`/home/`、`C:\` 宿主路径（仅确定性假根 `/fixture-w6`）；无 `divergence` / `js_baseline` / `expect.divergence` 字段；78/78 带 `body_sha256` 与 `body_length`。
- 文件/case 数/sha256 前 12：`ticks_holder_price.json` 19 `d4300ed728d1`；`series_guard_order.json` 5 `864fa556ce81`；`token_profiles.json` 10 `5f26f21fa11a`；`rosters_famous.json` 7 `a7b43a6a686f`；`rosters_smart_money.json` 5 `2497a463d840`；`rosters_arb_bot.json` 4 `d8945c3d1476`；`buy_point_sets.json` 16 `5b3fdb2839a1`；`trader_trades.json` 8 `61734ed57e07`；`gmgn_profiles.json` 4 `02cad0ba69b1`。
- 可复现性：隔离快照内 `node scripts/rust-parity/record-web-fixtures.cjs --check --slice all` → `ok:true`（W1–W6 全切片一致，W6 计数同上）。
- 官方 parity：`cargo test -p richer-web --offline` 中 `w6_parity` 2 函数通过（78 cases 含 `body_sha256`/`body_length`/`db_calls` 严格比对 + 反例断言）。

## 3. 独立 JS↔Rust HTTP 差分（自写 extra 191 cases）

- 方式：复制 recorder 到快照临时脚本并追加 191 条自定 case（8 组），真实 `src/web-server.js` + 内存假 PostgREST / fake fs overlay 录制 JS 基线；用临时 `tests/qa_w6_extra_dump.rs` 经 `support::run_case` 驱动同一 `WebApp`+`FakeDb` 逐字段比较 status/json/headers(除 content-length 字节差由 json 或 raw 已判)/db_calls（并复跑 `assert_case` 含 body sha/len）。
- 结果：**166 pass / 25 diff**。分类如下（完整清单/输入留档 `/private/tmp/qa-m6-w6-probes/`）：

| 类别 | 数量 | 代表 case（JS 基线 vs Rust） | 判定 |
|---|---:|---|---|
| DIV-M6-012 排序接受 | 1 | `qa-bps-list-mixed`：非 ISO builtAt（`a/A/b/obj/数组`）locale 与 UTF-16 码元序不同；ISO/空序一致 | 已接受（DIV-M6-012） |
| 页面畸形 percent | 3 | `qa-w6-page-trader-{zz,incomplete,midzz}`：JS 500 JSON vs Rust 200 HTML | **阻断 W6-B1（继承 W1 共享页路由）** |
| JSON.parse 报错文案 | 4 | `qa-bps-badjson-get`（`{bad`）、`qa-famous-profiles-corrupt`、`qa-famous-roster-trailing-comma`、`qa-famous-roster-multiline-bad`：JS V8 `Expected property name…`/`Unexpected token ']'…` vs Rust serde `key must be a string`/`trailing comma`/`expected value`（状态/形状同） | 非阻塞 W6-N1 |
| 合法 JSON `1e400` | 2 | `qa-famous-roster-1e400`、`qa-smart-1e400`：JS `JSON.parse`→Infinity→响应 null（200）；Rust serde `number out of range`→500 | 非阻塞 W6-N2 |
| 目录当文件（EISDIR） | 4 | `qa-bps-list-dir-entry-json`、`qa-famous-roster-dir`、`qa-famous-profiles-dir`、`qa-smart-roster-dir`：JS `EISDIR: illegal operation on a directory, read` vs Rust 假 fs `ENOENT…open`（RealFs 为 `Is a directory (os error 21)`）；状态 500 / error entry 同 | 非阻塞 W6-N7 |
| token_profiles 多批错误并发 | 1 | `qa-profiles-error-multibatch`（1601 地址 9 批，错误 object）：响应同为空 map 200；JS `_mapLimit(8)` 启动 8 次查询，Rust 同步第 1 批失败即停（db_calls 8 vs 1） | 非阻塞 W6-N5 |
| trader maxMcap JSONB 假值 | 3 | `qa-trader-profile-{falsy,empty-str,false}`（profile=0/""/false、peak_mcap_usd=null）：JS `??` 链得 `0/""/false`，Rust `filter(truthy)` 得 `null`（W2 helper 继承） | 非阻塞 W6-N3（继承 W2 helper） |
| arb null 行 | 2 | `qa-arb-null-row`、`qa-arb-row-shapes`（含 null 行）：JS `r.tags` TypeError → fail-open 200 `load_failed`；Rust 跳过 null 行返回成功 | 非阻塞 W6-N6 |
| `Number("0o17")` | 1 | `qa-arb-row-shapes2`：JS `tokenNum=15`，Rust `0`（共享 `js::js_number` 无 `0o` 前缀）；其余 shape/地址/标签/数值转换全同 | 非阻塞 W6-N4（继承共享 js.rs） |
| bps 错误文案/数组 marks | 4 | `qa-bps-points-{object,string}`：JS `(doc.points || []).filter is not a function` vs Rust `(intermediate value).filter is not a function`；`qa-bps-signals-marks-array-{01,plus1}`：JS 数组非规范索引 undefined→`[]`，Rust `parse::<usize>` 命中 index 1 | 非阻塞 W6-N8/N9 |

- 通过的关键边界（节选）：`/api/ticks` 重复参数数组/空格数字/`5000/5001`/负 offset（500 Requested range not satisfiable）/首 tick null/0/数字/字符串数字/数组/首查错误序列/超大 withinSeconds 500/行透传；series 多页+第二页错+count 边界；profiles 2001 截断/重复键 last-wins/Unicode trim/多类型/第 2 批错/null 行（fake 过滤）；rosters 钱包类型/版本类型/behavior 非 plain/JSON 数组字符串/对象键序/info 各类型/数组 smartmoney/重复小写键/BOM/分页 999/1000·0/1000·1/第二页错；bps 路径穿越全变体/`-ticks`/`-signals`/`.json`/`.json` 目录/点号/Unicode/空串/nullset/arrset/strset/numset/trueset/falseset/points null/无 token 不读伴生 signals/伴生损坏；trader 分页 1000/1001/10000/11 页/主查询第 2 页错/同刻 tie/令牌/实验字段形状/201 令牌 2 批/201 实验 2 批/400 地址无校验/`%2F`；gmgn 100/101/重复/数组参数/大写 `0X`/空白/长度非法/行形状（fake in 过滤）/错误消息。

## 4. 纯函数独立对拍与有状态探针

### 4.1 `holder_series` / `price_series` / `_downsample`（JS oracle 631 例）

- 自写 JS 生成器 + Rust example 探针（`services::series`），覆盖：空/单行/尘阈值恰等/`minTickBnb=0/-1/NaN/Inf`、负/零/非数 token、sender→trader COALESCE（空串/0/false/null/数组/对象）、净持仓跨 0 ±1 与「卖穿负再买回」、trade_type 全类型、block/log null/undefined/数字/数字字符串/NaN/布尔/小数、ISO 时间（`Z`/`±HH:MM`/微秒小数/无时区/空格+偏移/小写/纯日期/数字 ms/秒/0/超界）、`price_usd` 全类型（null/undefined/''/' '/NaN/Inf/0/负/布尔/数组/对象/`0x`/`0b`/`0o`/科学计数/无符号小数）、`maxPoints`（undefined/null/0/-1/0.5/1/2/2.5/3/5/7/10/50/100/101/2000/Infinity/NaN/-Infinity 与点长 1/2/5/10/101/1999/2000/2001）、随机 160 组 holder + 120 组 price。
- **核心/真实域：606/606 完全 bit 一致**（标准 ISO 带时区、数值/null block 与 log、字符串钱包、降采样/保末点/边界全过）。
- 非常规输入差异（均非阻断，真实 DB 列不会出现或属极端合成）：
  1. **无时区时间**（如 `2026-12-25T04:00:00.000`）：JS 按本机时区（UTC+8 实测 `t-28800000`），Rust 按 UTC。PostgREST timestamptz 返回带 `Z/+00:00`，已实测一致。
  2. **Postgres 文本风格无冒号偏移**（`2026-12-25 04:00:00.123456+00`）与**小写 `t/z`**、**纯年份 `"2020"`**：JS `Date.parse` 有效，Rust `time_fmt` 判无效→该行被丢。
  3. **NaN 块号混合排序**：比较器 `(bnA-bnB)||(liA-liB)` 在含 NaN 时非传递；JS V8 TimSort 与 Rust 稳定排序在较大混合集上顺序不同（随机 5/160 例；小样本/官方 fixture 的 NaN 回退用例一致）。生产 block_number/log_index 为 DB 整数或无值。
  4. **钱包为数组/对象**：JS `Map` 按对象身份（两个 `[]` 是两个钱包→holders 2）；Rust 按序列化内容作键（合并→holders 1）。生产列为字符串地址。
  5. `Number("0o17")`：见 W6-N4。

### 4.2 独立有状态缓存/TTL 探针（`/private/tmp/qa-m6-w6-probes/...`）

- 自写 `WebAppState`（可变异内存 fs/时钟/DB 计数器）直调 `WebApp.handle`：
  - famous：首次读→同 mtime 改内容仍缓存 v1→mtime 变重载 v2→profiles 缺失 `{}`→profiles 文件出现且 mtime 变重载→profiles 仅 mtime 变重载→损坏 JSON 500 不缓存→同 mtime 修复后恢复读取；**PASS**。
  - smart-money：缺文件 `file_missing`→写入→同 mtime 改内容缓存→损坏 500 不缓存→同 mtime 修复→删除后仍 `file_missing`；**PASS**。
  - arb-bot：首调 1 次 DB→+599999ms 命中缓存（DB 仍 1 次）→+600000ms 严格边界重载（2 次）→DB 错 200 `load_failed` 不缓存→下次重试成功；**PASS**。
- 日志：真实二进制实测 holder/price/arbBot info 日志与 JS 文案逐字一致；错误日志 Rust 将 details 合并为字符串（JS 为对象 details），非 fixture 契约，仅记录。

## 5. 真实 `richer-web` 二进制 loopback

- 构建 `/private/tmp/qa-m6-w6-target/debug/richer-web`，临时 repo-root（`config/default.json` + `src` 软链 + 可写 rosters/sets）+ 本机假 PostgREST（记录全部请求）；未连真实 Supabase/外网。
- 60+ 项检查通过：
  - 页面 `/token-ticks`（200 text/html、Content-Length 14931、Cache-Control/Accept-Ranges/ETag/Last-Modified/CORS 头）、`/trader/0xabc`（200、8624B）、`/token-ticks/`、404 兜底 JSON；
  - 静态 `/static/js/famous_behavior.js` 200 + `no-store, no-cache, must-revalidate` 等头；
  - **畸形 `/trader/%ZZ`、`/trader/%E0%A4%A` 200 HTML（复现 W6-B1）**；
  - 全部 12 API 端点经假 PostgREST 往返：响应形状与官方/extra 一致；请求日志确认 `apikey`/`Authorization: Bearer` 均为 `SUPABASE_SERVICE_KEY`（红线③），W6 查询 URL/编码/Prefer count=exact/order/offset/limit/select 列正确，无写请求；`POST /api/tokens/profiles` 正常；
  - 认证矩阵（`API_TOKEN=T`）：`/api/ticks` 无 token 401 JSON、页面 401 `text/html; charset=utf-8`、静态 200、`?token=T` 通过并下发 `Set-Cookie: api_token=T; Max-Age=604800; Path=/; Expires=…; HttpOnly; SameSite=Strict`、`Cookie: api_token=T` 放行、错 token 401；
  - 缓存实测：famous/smart 同 mtime 缓存、新 mtime 重载、profiles 出现重载、缺文件 file_missing；arb-bot 两次请求仅 1 次 `gmgn_wallet_profiles` 查询（TTL 缓存命中）。

## 6. 回归与静态纪律

- `cargo test -p richer-web --offline`（隔离快照，干净树）：**22 个测试二进制全绿，131 个测试函数 0 failed**（W1：unit22/server3/oracle3；W2：2/3/18；W3：3/3/16；W4：3/2/21；W5：2/2/8；parity 4；W6：parity 2 / server 2 / unit 12）。W1–W6 全过。
- `RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline`：**EXIT=0，0 warning**。
- 静态纪律：`rust/crates/richer-web/src/w6/*.rs`、`src/services/*.rs` 无 `unwrap(`/`expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`；无 `std::net`/`TcpStream`/reqwest/curl/`SystemTime`/`Instant`/`Date.now`；无宿主路径；W6 commit `d1e2e1276` 未改 `Cargo.toml`/`Cargo.lock`；U 端点只读；未引入叙事/新闻/Twitter/Jev/OPB/GMGN 服务。
- 测试 harness 改动审查：`tests/support/mod.rs` 仅新增 `fake_fs` 与 `w6` slice 白名单；`tests/w3_server.rs` 仅将原 404 探测的 `/api/token-ticks/info` 换成仍未挂载的 `/api/events`（未削弱断言）。recorder 改动为新增 synthetic responses/fake fs/w6 切片，W1–W5 `--check` 仍逐字节可复现。

## 7. 发现清单

### 阻断项

- **W6-B1（已闭合，初验基线 `d50a587ad`；复验 `b917bdcb7` 通过，见 §9）**：`/trader/:address` 畸形 percent 未按 Express 解码报错。
  - **复验结果（`b917bdcb7`，含 `84bd7fb86`/`7e07418c7` 修复）**：`/trader/%ZZ`、`/trader/%E0%A4%A`、`/trader/abc%ZZdef` 真实二进制均 500 `application/json` `{"success":false,"error":"Failed to decode param '<raw>'"}`，DB 请求 0；`/trader/%61bc`、`/trader/abc%2Fdef`、`/trader/%00`、`/trader/0xabc` 均 200 HTML 8624B，与 JS Express 5.2.1 基线逐项一致（详见 §9）。
  - 复现：`GET /trader/%ZZ`、`/trader/%E0%A4%A`、`/trader/abc%ZZdef` → Rust 200 模板 HTML（真实二进制亦然）；JS `d50a587ad` 基线（及 Express 5.2.1）500 `{"success":false,"error":"Failed to decode param '<raw>'"}` 零 DB。
  - 根因：`rust/crates/richer-web/src/pages.rs:94-121` `pattern_matches` 的 `ParamOnly`/`ParamSuffix` 仅做原始字符串比较/切片，未调用 `http::decode_path_param`（`match_pattern` API 路由已正确使用）；W1/W2/W5/W6/W8 所有参数页同源。
  - 修复方向：`match_page` 匹配参数段后走 `decode_path_param`，解码失败走既有 `error_response_with_headers` 500 JSON（与 API 路由同实现）；补单测覆盖 `%ZZ`/`%E0%A4%A`/中段畸形与正常 `%2F`/`%00`。
  - 判定说明：本项在 W5 QA 已作为共享页路由项记录；若 Lead 按 W5 先例将其归为 W1 共享继承项并豁免 W6 页面验收，则 W6 无自有阻断项，其余全部通过（可条件 PASS）。

### 非阻塞项（W6 自有 / 共享边缘）

| 编号 | 项 | 证据 / 根因 | 影响与建议 |
|---|---|---|---|
| W6-N1 | `parse_json_js` 仅对 fixture 锁定的 `not-json`/空串等少数形状输出 V8 文案，常见坏 JSON 文案不同 | `{bad`、`{"a":1,}`、`{"a":1}}`、`[1,2,]`、`"abc`、多行 `?` 见 extra；`services/mod.rs:16-55` 对 `Expected property name…`/`trailing comma`/`expected value`/`Unterminated string` 回退 serde 文案；而 W1 `body.rs:258 parse_json_strict` 已实现 V8 逐字 oracle | 状态/形状一致，仅 message 文本；影响 listSets error 字段、getSet 500、rosters 500。建议复用 `parse_json_strict` 或补全 helper；若 Lead 要求任意坏 JSON 文案逐字，则升级为阻断 |
| W6-N2 | 合法 JSON `1e400`：JS→Infinity（响应序列化 null）200；Rust serde `number out of range` 500 | `qa-famous-roster-1e400`、`qa-smart-1e400`、`qa-bps-list-mixed` 的 `big.json` | 极端数值，非真实 roster/set 数据；复用 W1 parser 可解决 |
| W6-N3 | trader `tokenClassifications.maxMcap` 在 `profile` 为假值标量（0/`""`/false）且 `peak_mcap_usd` null 时 JS 返回 0/`""`/false，Rust 返回 null | `w2/position.rs:203` `filter(js::truthy)` 在 `??` 前丢值；W6 仅暴露该 W2 helper | JSONB profile 正常为对象/null；inherited W2 helper，可改为仅挡 null/undefined |
| W6-N4 | `js::js_number` 不支持 `"0o17"` 八进制前缀（JS=15，Rust=NaN→0/跳过） | `js.rs:96-145` 仅 `0x`/`0b`；影响 arb-bot 数值字段与 price-series 数字字符串 | 合成字符串；共享 helper 缺陷（W1/W2/W5/W6 同用） |
| W6-N5 | 并发语义偏离：`POST /api/tokens/profiles` JS `_mapLimit(8)` vs Rust 顺序（多批首错 db_calls 8 vs 1，实测）；trader symbol/platform JS `Promise.all` 全批并发（N5 明确要求）vs Rust 顺序 | `w6/charts.rs:344`、`w6/trader_trades.rs:100` | 响应一致、无写副作用；差异为 DB 读次数/延迟/部分失败时序。建议按 spec 实现 8 并发与全批并发 |
| W6-N6 | `arb-bot-wallets` DB 行含 `null` 时 JS 抛 TypeError→fail-open `load_failed`；Rust 跳过 null 返回成功 | `services/rosters.rs:243` `row_get(null,"tags")→None`；`qa-arb-null-row`/`qa-arb-row-shapes` | PostgREST 不会产出 null 行；合成边缘 |
| W6-N7 | 目录占文件位（`dir.json`/roster 路径为目录）：JS `EISDIR: illegal operation on a directory, read`；Rust MemoryFs `ENOENT…open`，RealFs `Is a directory (os error 21)` | `w6/buy_point_sets.rs:32`、`w6/rosters.rs:88` read_text 未区分目录 | 仅文件系统损坏/异常布局；状态 500/列表 error entry 方向一致，文案不同 |
| W6-N8 | bps `points` 为 truthy 非数组：JS `(doc.points || []).filter is not a function` vs Rust `(intermediate value).filter is not a function`（500 同） | `services/buy_point_sets.rs:121` | 文案差异；同步 V8 源码表达式即可 |
| W6-N9 | bps 伴生 signals `marks` 为数组且 token 为 `"01"`/`"+1"` 时 JS undefined→`[]`，Rust `parse::<usize>` 命中 index 1 | `services/buy_point_sets.rs:142` | 正常 marks 为 token 键对象；数组形状+C 非规范索引为合成边缘 |
| W6-N10 | 纯函数边缘：无时区时间按本地时区 vs UTC；无冒号偏移/小写 t,z/纯年份 Rust 判无效；NaN 块号非传递排序；钱包数组/对象按身份 vs 内容；见 §4.1 | `time_fmt.rs`、`services/series.rs` | 真实 PostgREST timestamptz/整数块号/字符串钱包域 606/606 全过；建议在 spec/单测注明支持的时间格式与钱包类型范围 |

### 继承 / 已接受项

- **DIV-M6-012**（accepted-lead）：`listSets` 按 `builtAt` 排序使用确定性 UTF-16 码元序；ISO/空串排序同 JS，非 ISO/混合大小写与 Node `localeCompare` 有差异（实测 `qa-bps-list-mixed` 仅顺序不同，条目集合/字段全同）。行为与登记一致。
- **DIV-M6-009 / DIV-M6-011**：`divergence.json` 均已登记 `accepted-lead`；W6 路由不涉加密（009）且不新增 UTF-16 截断（011）；W6 新增的 `parse_json_js` 对孤立代理项/极端数值另有 W6-N1/N2 备注。
- **W6-B1 页面 param 解码**：共享 `pages.rs` 继承项（W1 引入、W5 已记录），W6 `/trader/:address` 命中；见阻断项。
- **W6-N3 / N4**：分别继承 W2 `position.rs` 与共享 `js.rs` 的既有实现，W6 未引入新缺陷但暴露于 W6 端点。
- **OQ-5**：`GET /api/trader/:address/trades` 默认逐字复刻内联旧口径（无 EVM 校验、trader_address 等值、block_time desc、Promise.all batching）；`trader-trades.js` 新口径未接线（jsOnly），符合已闭合口径。
- **U `/api/gmgn-wallet-profiles`**：按 §8.7/§11.1 保留只读，无写表、无 GMGN API 调用；U 其余 5 条未在本切片注册（W1/W2 已按 DIV-M6-002 404，无冲突）。

## 8. 附件与复现入口（均不在 main）

- 隔离快照：`/private/tmp/qa-m6-w6`（`d50a587ad`）；target `/private/tmp/qa-m6-w6-target`。
- 独立探针与留档：`/private/tmp/qa-m6-w6-probes/`（`series_oracle*.cjs`、`series_fails*.json`、`extra_inject.js`、`realbin/{fake_postgrest.cjs,run.sh,auth_cache.sh,auth2.sh}`、`snapshot-artifacts/`（extra 录制器、191 条 fixtures、Rust dump/assert 测试、series 探针））。
- 关键日志：`/private/tmp/qa-m6-w6-clean-test.log`、`/private/tmp/qa-m6-w6-warnings.log`、`/private/tmp/qa-m6-w6-rec-check.log`、`/private/tmp/qa-m6-w6-extra-dump3.log`。

---

## 9. 复验补记：W6-B1 闭合（main `b917bdcb7`，2026-12-25）

- 复验对象：main `b917bdcb7`（核对 `git diff --stat d50a587ad..b917bdcb7 -- rust/crates/richer-web/src/pages.rs rust/crates/richer-web/src/w6 rust/crates/richer-web/src/services rust/fixtures/web/w6`：仅 `src/pages.rs` +49/-14 改动，W6 路由/纯函数/fixtures/W6 测试无其他变更；`84bd7fb86`/`7e07418c7` 为 W5 共享页路由 param 解码修复）。
- 隔离快照：`git worktree add --detach /private/tmp/qa-m6-w6-r2 b917bdcb7`；`CARGO_TARGET_DIR=/private/tmp/qa-m6-w6-r2-target`；只读 `node_modules` 复用 `/private/tmp/qa-w5-deps/node_modules`。
- 修复核对（`rust/crates/richer-web/src/pages.rs`）：`match_page` 返回 `PageMatch::{Matched,DecodeError}`；`pattern_match` 的 `ParamSuffix`/`ParamOnly` 对参数段调用 `decode_path_param`，畸形 percent 走 `app.rs` `error_response` → 500 `{success:false,error}` 零 DB；正常段（含 `%2F` 解码为 `/`、`%00`、`%61bc`）匹配后照常渲染模板。
- **真实二进制复验**（`/private/tmp/qa-m6-w6-r2-target/debug/richer-web` + 假 PostgREST 请求计数；脚本 `/private/tmp/qa-m6-w6-probes/realbin/r2_page.sh`，日志 `requests_r2.log`），与 Express 5.2.1 基线逐项对照：

| 请求 | JS Express 基线 | Rust 复验 `b917bdcb7` | 一致？ |
|---|---|---|---|
| `GET /trader/%ZZ` | 500 `{"success":false,"error":"Failed to decode param '%ZZ'"}` | 500 application/json 56B 同文案 | 是 |
| `GET /trader/%E0%A4%A` | 500 同文案 `'%E0%A4%A'` | 500 application/json 61B 同文案 | 是 |
| `GET /trader/abc%ZZdef` | 500 同文案 `'abc%ZZdef'` | 500 application/json 62B 同文案 | 是 |
| `GET /trader/%61bc` | 200 HTML（解码为 `abc`） | 200 `text/html; charset=utf-8` 8624B 模板字节一致 | 是 |
| `GET /trader/abc%2Fdef` | 200 HTML（单段匹配后解码 `/`） | 200 `text/html` 8624B | 是 |
| `GET /trader/%00` | 200 HTML | 200 8624B | 是 |
| `GET /trader/0xabc` | 200 HTML | 200 8624B | 是 |
| `GET /experiment/%ZZ/manual` | 500 同文案 `'%ZZ'` | 500 application/json 56B 同文案 | 是 |
| `GET /experiment/%61bc/manual` | 200 HTML | 200 `text/html` 21107B | 是 |
| `GET /api/trader/%ZZ/trades` | 500 同文案 | 500 application/json 56B 同文案 | 是 |

  - 畸形页面 3 条均零 DB 请求（`DB_REQUESTS=0`）。
- **回归**：`cargo test -p richer-web --offline`（最新快照）= **22 个测试二进制全绿，134 个测试函数 0 failed**（含 W6：parity 2 / server 2 / unit 12；W1–W6 全过）；`RUSTFLAGS="-D warnings" cargo check -p richer-web --all-targets --offline` = EXIT 0 / 0 warning。
- 结论：**W6-B1 闭合**；初验/复验均无其他阻断项，W6 其余非阻塞项（§7 W6-N1..N10）与已接受 DIV 维持原判定不变；**W6 最终结论：PASS**（基线 `b917bdcb7`）。
- 复验日志：`/private/tmp/qa-m6-w6-r2-test.log`、`/private/tmp/qa-m6-w6-r2-warnings.log`、`/private/tmp/qa-m6-w6-probes/realbin/r2_page.sh`。
