# richer-web · Web 后端核心（server core / 静态与模板 / 路由族切片）语义规格（M6 rv2）

> 状态：**rv2 修订**（rm-js-archaeologist，2026-12-25）——按 QA 预审 `docs/rust-migration/gates/qa-m6-web-server-core-spec-review.md`（NEEDS-FIX **B1–B8** + 非阻塞 **N1–N18**）与 Lead 裁定修订；rv2 修订记录与 QA 项闭合映射见 §15
> 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`；`git diff 093732b3..HEAD -- src/web-server.js src/web/` 为空，工作区该范围干净，2026-12-24 本地核对）
> 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
> 目标 crate：`richer-web`（ledger `web.backend`，M6 `pending`；M0 骨架 `rust/crates/richer-web`）；依赖/工具薄壳见 §12；O-15 CLOSED 依赖口径见 §13
> 对拍口径：`docs/rust-migration/README.md`（非浮点逐位一致；浮点 abs/rel ≤ 1e-9；缺失 ≠ null；对象键序无关、数组顺序敏感；停用服务字段按默认投影）
> 安全偏离：**DIV-M6-001**（实验删除红线 fail-closed；Lead 批准，由 Lead 登记 `divergence.json`；编号/内容/JS 基线对照见 §4.2.7/§14）；其余偏离候选见 §14.3（待 Lead 登记）
> 权威交叉引用（不重复定义）：
> - 执行器 / 手工交易队列 / `/api/live-wallets` / `ExperimentEventService` / `CryptoUtils` / `ObservationSignalService`：`specs/richer-engine/traders-live.md`（r3）§4.8.9、§4.10.2–§4.10.4、§4.10.6.1 与 `abstract-engine-mechanisms.md`（r5）§3.6/§11/§15.1（M5 权威；本文 §7 只列 HTTP 路由层与 M6 实现要求）
> - 小时统计 `ExperimentHourlyStatsService` 纯函数/编排：`specs/richer-backtest/tick-cache-writebuffer-stats.md` §4.3/HR1-HR2（M6 消费；ST-OQ-6 默认归 `richer-web`）
> - 回测实体统计 `ExperimentStatsService`：`specs/richer-backtest/tick-cache-writebuffer-stats.md`（M2 权威；Web 调 API）
> - 策略包腿/条件/点位类型校验与注册表：`specs/richer-strategy/condition-evaluator.md`、`strategy-engine-legs.md`（PreBuy 82 键 / GMGN 28 键冻结键集已在该 spec §2.2/§4.4）、`specs/richer-analysis/point-type-routing.md`（PT/SPT 注册表、`resolvePointTypeOverride`、`sellPointTypeConditionText`）
> - TPA 门 / 钱包画像与评分（`/api/trader/:address/analyze-position`、`PositionAnalysisService` 依赖；owner=`richer-analysis`）：`specs/richer-analysis/tpa-sell-gate.md` §3.2 与 `wallet-profile-scoring.md`（r2；`TpaGateService`/`wallet-scorer` 算法权威）
> - W8 AVE 客户端内部 HTTP 契约（B7/OQ-18）：`docs/rust-migration/specs/richer-web/ave-api-client.md`（rv1，与本文同基线）
> - 外盘行情：`specs/richer-collector/external-market.md`（r4，O-15 CLOSED 同口径；Web 不接入外盘）
> - Gate 0 剔除清单：`docs/rust-migration/active-surface.md` §2（叙事/Jev v1/gang/GMGN 默认关服务/OPB/legacy preBuy/GMGN/叙事直调链/news-monitor/历史 tmp）；**gang 统一口径见 §1.2.1**
>
> 本文件是**可执行语义规格**：全部行为按 JS 源码逐行核对（行号=基线行号）。业务语义不擅改；安全偏离仅 **DIV-M6-001**（Lead 批准）；其余歧义/基线缺陷集中列 §14（OQ-1..20 已全部给单一口径）。

---

## 0. 通用契约（本文件所有路由/服务共用）

1. **Node/Express 运行时基线**：`express@^5.2.1`、`cors@^2.8.6`、`cookie-parser@^1.4.7`、`dotenv@^16.6.1`、`@supabase/supabase-js@^2.93.3`（`package.json`）。Express 5 语义：async handler reject 自动交错误中间件；`req.query` 为 qs 解析后的对象（同名参数重复 → 数组，`parseInt(array)` 取首元素字符串化语义）；路由按注册序匹配。
2. **响应信封不统一（必须逐端点复刻）**：
   - 标准错误：`{ success:false, error:<string> }`（个别路由附 `data:[]` / `snapshots:[]` / `tokens:[]` / `linked`）。
   - 成功：多数 `{ success:true, data:... }`；部分把数据键铺顶层：`/api/experiment/:id/signals` → `{success:true, signals, count, metadata}`（**无 data**）；`/api/experiment/:id/trades` → `{success:true, data, trades, count, metadata}`（**data 与 trades 同一数组两份**）；`/api/experiment/:id/tokens` → `{success:true, tokens, count, stats, metadata}`（**无 data**）；`/api/experiments` → `{success, data, count, total, limit, offset}`；`/api/api-status` → `{success:true, ...data}`；`/api/experiment/:id/hourly-stats` → `{success:true, ...data}`；`/api/experiment/:id/portfolio` → `{success, snapshots, count}`（透传 service，失败也 200）；`/api/experiment/position-analysis*` 透传 service `{success, data}`（失败也 200）。
   - 未授权（仅 `API_TOKEN` 启用时）：`/api/*` → `401 {error:'未授权访问，请在 URL 中添加 ?token=xxx'}`（**无 success 键**）；其它路径 → `401 text/plain` 同文案。
   - 兜底 404：`{ success:false, error:'Not found' }`；兜底错误中间件：`500 { success:false, error:err.message }`（**不看 `err.status`**，见 §3.6）。
3. **JSON 序列化**：`res.json` 走 `JSON.stringify`：`Date` → ISO-8601 UTC 毫秒串（`toISOString`）；`undefined` 对象键被省略；`null` 保留；对象键序无关；数组顺序敏感。Supabase `numeric` 列按 PostgREST 返回原样（常见为字符串）；**不得**在 Rust 侧擅自把 numeric 字符串转数字（否则对拍差异）——除非该端点 JS 显式 `parseFloat`/`Number`（逐处标注）。**B5 标记隔离（2026-12-25）**：请求体解析直接产出 JS 值模型（`1e400` 等溢出数字字面量原生承载为 `±Infinity`，不使用任何哨兵对象）；`{"$jsNonFiniteNumber":"Infinity"}` / `{"$jsUndefined":true}` 形状的用户对象在校验、DB 落库与 GET 响应中逐位保留为普通对象，绝不猜测解码。DB/响应边界按 `JSON.stringify` 语义（非有限数 → `null`、`undefined` 对象键省略）。fixture 协议的 `$jsNumber`/`$jsUndefined` 仅限测试 fixture 解码器专用，不作用于用户/DB JSON。
4. **时间**：服务端生成的时间戳均为 `new Date().toISOString()`；Date 算术用毫秒。除小时统计窗口 `Date.now()`、cache TTL、任务 `Date.now().toString()` 等显式点外，读路径无时钟语义（fixture 需注入 Clock / 冻结 now）。JS `new Date(x).toISOString()` 对非法日期抛 `RangeError: Invalid time value`（如 `add-pump-group` 的 `snapshotDate` 非法 → 500）。
5. **数值/分页 JS quirk**：`parseInt(x) || def`（`0`/NaN/空 → def；负数保留）；`Math.min(parseInt(limit)||X, CAP)`（负数不被钳，直接进 `.range`）；`Number(v)`/`parseFloat(v)` 的 NaN 语义；`(x).toFixed(1)` 返回字符串（`getTokenStats.buyRate`）。分页循环统一「请求页大小 = min(PAGE, remaining)；返回短页即停」；多处 `count exact` 是防 max-rows=1000 静默截断的硬防线（§3.8）。
6. **空值 vs 缺失**：DB 行透传保留 `null`；对象缺键与 `null` 不得互化。`||`/`??` 差异逐端点写死（例：`exp.config?.wallet`、`wallet?.address`、`||` 回退）。
7. **DB 访问边界（红线③）**：除 `/api/supabase-config` 返回 `SUPABASE_URL`/`SUPABASE_ANON_KEY` 给前端 Realtime 外，**所有** DB 访问必须 service key：`dbManager.getClient()` 取 `SUPABASE_SERVICE_KEY || SUPABASE_ANON_KEY`（`src/services/dbManager.js:65`；`getClient` `:62`、缺 URL 错误 `:68-70`、缺 key 错误 `:72`），anon 对 `wss_price_ticks/wss_events/strategy_library` 被 RLS 静默过滤。`dbManager` 全局 fetch 超时 `DEFAULT_TIMEOUT_MS = 72000`（`dbManager.js:10`；`createFetchWithTimeout` 17-38）。Rust 数据访问层须以「service key 语义」注入，禁止逐路由自行选 key。
8. **停用模块字段投影**：叙事/新闻/Twitter/GMGN 默认关服务等不迁（Gate 0）。涉及读数端点时按 §11 的排除/降级/默认空值处理，不得调用 `src/narrative/**`、`src/news-monitor/**`、`TwitterService` 或 Jev。
9. **不擅自加兜底**：HTML/静态文件缺失、roster 文件缺失、DB 查询失败等各自有既有行为（500/200 空/etc），逐端点标注；Rust 必须复刻方向，不新增「吞错/默认值」。
10. **本地部署红线（记忆 `no-web-server-on-remote`）**：Web 服务**只在本地运行**；182 禁止启动 web（`docs/live-acceptance-runbook.md` 前言与 §2.2「182 上绝不启动 web 服务」）。Rust `richer-web` 的部署契约同：本地实例（`WEB_PORT=3010`），远程只跑实验/工具进程。Case 集合重同步在 182 走 `scripts/sync-case-collection.cjs`（见 §6/§14）。
11. **实验删除红线（★DIV-M6-001 fail-closed，Lead 批准）**：用户红线「**绝不删有数据的实验行**；误跑/污染实验只停进程 + 置 stopped 留行，是否删除必须由用户决定」。Rust `DELETE /api/experiment/:id` 与 `DELETE /api/experiments/clear-all` 必须先查实验归属数据（固定表集/顺序见 §4.2.7），**任何归属数据存在（或实验 running）→ 409 拒绝、零 DELETE 语句**；仅零数据且非 running 的空实验才按 JS 语义删除并 200。JS 基线（`web-server.js:1195-1210, 2746-2764`）直接 DB 级联删除；差异登记 **DIV-M6-001**（safety divergence，由 Lead 登记 `divergence.json`）。
12. **Gate 0 gang 单一口径（Lead 裁定，OQ-10 CLOSED）**：Rust **不创建、不执行、不写入 gang 平台**——`POST /api/experiments` 对 `platform='gang'` 400 fail-fast（不建行、不调 save/validate、不构造 CryptoUtils/不查执行器）、删除 BAW 钱包第四源与 `gangWs` 透传/校验；W4 `CASE_PLATFORMS`/W7 `PLATFORMS` 保留 `gang` **仅作历史数据只读兼容**（详见 §1.2.1）。

---

## 1. 范围与路由矩阵

### 1.1 JS 源文件清单（基线 `093732b3`）

| # | 文件（行数） | 职责 | 覆盖 |
|---|---|---:|
| 1 | `src/web-server.js`（4190） | Express 类 `RicherJsWebServer`：中间件、鉴权、静态、33 个页面 GET + **104 个内联非 USE 的 API 路由**（route-matrix `file=src/web-server.js` 共 146 条 = 9 `USE` + 33 页面 GET + 104 API；其中路径以 `/api` 开头 104 条） + 404/错误处理 + `_enrichEventsWithNarrative`（叙事，排除） | 全量（叙事 enrich 按停用处理；删除端点 fail-closed 见 §4.2.7） |
| 2 | `src/web/routes/strategy-library.routes.js`（209） | 策略库 9 端点 | 全量（W3） |
| 3 | `src/web/routes/case-collections.routes.js`（273） | Case 集合 18 端点 | 全量（W4） |
| 4 | `src/web/routes/executors.routes.js`（123） | 执行器 5 端点 | 全量（W5；契约权威 M5 §4.10.3） |
| 5 | `src/web/routes/manual-trades.routes.js`（254） | 手工交易队列 4 端点 | 全量（W5；契约权威 M5 §4.8.9） |
| 6 | `src/web/routes/experiment-hourly-stats.routes.js`（27） | 小时统计 1 端点 | 全量（W7） |
| 7 | `src/web/routes/api-status.routes.js`（27） | API 现状 1 端点 | 全量（W7） |
| 8 | `src/web/routes/narrative.routes.js`（675） | 叙事 13 端点 | **不迁（X）** |
| 9 | `src/web/routes/news.routes.js`（107） | 新闻 7 端点 | **不迁（X）** |
| 10 | `src/web/services/ExperimentDataService.js`（1667） | 实验 signals/trades/tokens/portfolio/stats 读服务 + 写辅助；**顶层 3 个叙事 import（10-12：`extractNarrativeMaterialId`/`buildLLMAnalysis`/`deriveSuperIpLabels`）及其耦合方法不迁**（保留/排除清单见 §11.3 第 12 条） | 读路径 + 非叙事写辅助（W2）；排除叙事方法 |
| 11 | `src/web/services/ExperimentStatsService.js`（226） | FIFO 回合重放统计 | 权威在 backtest spec；W2 调用方 |
| 12 | `src/web/services/PositionAnalysisService.js`（653） | 持仓分析（新源 TPA 门行优先 + 旧表回退）与 `analyzeWallet` | W2 读端点 + W5 analyze（依赖 M3 TPA） |
| 13 | `src/web/services/StrategyLibraryService.js`（488） | 策略包 CRUD + 纯函数 `validateLegs/validatePack/validateBurstCooldownSection/validateExperimentPointTypes` | 全量（W3） |
| 14 | `src/web/services/CaseCollectionService.js`（857） | Case 集合/标签/同步链 | 全量（W4） |
| 15 | `src/web/services/ExecutorService.js`（164） | 执行器 CRUD（密文永不回传） | 全量（W5；M5 权威） |
| 16 | `src/web/services/WalletDataService.js`（299） | wallets 表 CRUD/批量 | 全量（W5） |
| 17 | `src/web/services/TokenHolderDataService.js`（213） | token_holders 快照读 + 钱包分类合并 | 全量（W5） |
| 18 | `src/web/services/WalletAnalysisDataService.js`（968） | AVE 早期交易者钱包画像/标签/同步（后台任务） | 全量（W8，依赖 AVE） |
| 19 | `src/web/services/ExperimentHourlyStatsService.js`（490） | 小时×平台统计 + 纯函数 | 契约在 backtest spec HR1/HR2；W7 路由 |
| 20 | `src/web/services/api-status-service.js`（299） | 外部 API 提供方余额/探活（60s 缓存） | 全量（W7，部分 provider 属排除服务） |
| 21 | `src/web/services/BuyPointSetService.js`（70） | 本地 BP set JSON 文件读 | 全量（W6） |
| 22 | `src/web/services/tick-kline-service.js`（150） | ticks→1m K线/最新价 | 全量（W2 kline / W2 refresh-prices） |
| 23 | `src/web/services/holder-series.js`（98） | ticks→holderCount 时序（纯函数） | 全量（W6） |
| 24 | `src/web/services/price-series.js`（61） | ticks→价格线（纯函数） | 全量（W6） |
| 25 | `src/web/services/price-refresh-service.js`（129） | 批量刷新 `experiment_tokens.current_price_usd`（tick 源） | 全量（W2） |
| 26 | `src/web/services/trader-trades.js`（129） | trader 全历史交易检索 helper（**当前未被 web-server require**；仅 `_test_trader_trades.cjs` 引用） | W6（OQ-5 默认闭合：不作为 HTTP 契约；见 §8.6） |
| 27 | `src/web/services/ExperimentEventService.js`（183） | `experiment_events` 写库（引擎侧调用；M5 §4.10.4 权威） | 读侧 W7 |
| 28 | `src/trading-engine/factories/ExperimentFactory.js`（425）+ `entities/{Experiment,Trade,TradeSignal}.js` | 实验/交易/信号实体与 DB 映射（⚠`Trade.fromDatabaseFormat` 108-132 丢 `error_message/tx_hash/gas_used/gas_price` 四列→DB 路径 `toJSON` 省略四键，见 §4.1/B3） | W2（`Trade.toJSON` 349-378、`TradeSignal.toJSON` 246-266、`Experiment.toJSON` 243-274） |
| 29 | `src/web/templates/*.html`（32 个模板） | 静态 HTML（无模板引擎/无变量注入，前端 JS 调 API） | W1 静态/模板基础设施 + 各页归属见 §1.3 |
| 30 | `src/web/static/**`（实际 `git ls-tree -r 093732b3 src/web/static`：根 PNG **11**；`css/` CSS **3**；`js/` JS **26**；`news/` JS **2** + CSS **1**；共 43 文件） | 浏览器原样资源（含 UMD 口径模块 `sell_debounce.js`/`famous_behavior.js`/`point_types_picker.js`） | W1 静态服务 |

### 1.2 现役判定总账（依据 Gate 0 裁定 + route-matrix 204 条）

判定依据：
- `docs/rust-migration/active-surface.md` §2「Gate 0 用户裁定（2026-12-24）」：叙事分析、Jev v1、gang、默认关服务（gmgnPreBuy/gmgnWalletStats/accountHealthCheck/gmgnEntryCheck）、OPB、legacy preBuy/GMGN/叙事直调链、news-monitor **不迁**；`portfolio` 保留；停用模块页面/API 随服务不迁，M6 只实现现役路由子集。
- `docs/rust-migration/route-matrix.json`：`note` 明确「Gate 0 active-surface 审定哪些路由随停用服务不迁（如叙事/新闻）」；共 204 条（含 9 条 `USE` 挂载/静态；见 §1.3）。

| 分类 | 路由数 | 说明 |
|---|---:|---|
| **W1 核心** | 5 | 静态/模板基础设施 + `/` `/health` `/api` `/api/supabase-config`（+ 未列入 matrix 的 404/错误中间件） |
| **W2 实验管理与数据读** | 43 | 10 页面 + 33 API |
| **W3 策略库** | 11 | 1 页面 + 1 挂载 + 9 路由 |
| **W4 Case 集合** | 20 | 1 页面 + 1 挂载 + 18 路由 |
| **W5 钱包/执行器/手工/持有者/交易者分析** | 29 | 4 页面 + 2 挂载 + 23 路由 |
| **W6 图表与代币全局读** | 13 | 2 页面 + 11 路由 |
| **W7 监控与运维** | 12 | 4 页面 + 2 挂载 + 6 路由 |
| **W8 AVE 依赖工具族** | 30 | 4 页面 + 26 路由（含 wallet-analysis 10 条） |
| **现役小计（W1–W8）** | **163** | 其中 `USE` 挂载 7、具体端点/页面 156 |
| **U 不确定（OQ-2/OQ-3 已闭合单一口径）** | 7 | 叙事/GMGN 邻接：2 保留（`token-detail` 页面降级 + `gmgn-wallet-profiles` 只读）+ 5 不迁→404；见 §11.1 |
| **D 坏路由（基线恒 500）** | 1 | `/api/experiment/:id/metrics`（`getRuntimeMetrics` 未定义）→ Rust 404（OQ-4/DIV-M6-004 候选） |
| **X 停用（Gate 0 不迁）** | 33 | 叙事 13 + 新闻 7 + 页面 5 + Twitter 6 + 挂载 2 → 404 兜底（OQ-1/DIV-M6-002 候选） |
| **合计** | **204** | 与 `route-matrix.json` 一致（分类计数不变；U/D/X 的有效处置见 §11/§14） |

> 所有行号=基线 `src/web-server.js` / 对应 route 文件行号；`web-server.js` 为完整文件名，route 文件用短名。

#### 1.2.1 gang 统一口径（N14 / B6 / OQ-10 CLOSED，Lead 裁定）

- **现役仅 `fourmeme` / `flap` / `both`**（`both` 语义恒 fourmeme+flap，不含 gang）。Rust 不创建、不执行、不写入 gang 平台。
- `POST /api/experiments`：`platform='gang'` → **400 fail-fast**（文案与顺序见 §4.2.3）；`fourmemeWs/flapWs` 两段校验循环不含 `gangWs`；live 参数段只查 `flapWs`/`fourmemeWs`；无 BAW（address-only）钱包分支。JS 基线接受 gang 的差异登记 **DIV-M6-003（候选，待 Lead 登记）**。
- **历史 gang 数据只读兼容**（不删历史、不写新行）：
  - W4 `CASE_PLATFORMS=['fourmeme','flap','gang']`（`CaseCollectionService.js:42`）保留：`addToken` 校验/快照读取历史 `wss_events.kind='token_create'` 的 `platform='gang'` 行合法；复制同步读 `wss_price_ticks.platform='gang'` 历史行合法（不产生新 gang 数据；无新 gang collector）。
  - W7 `ExperimentHourlyStatsService.PLATFORMS=['fourmeme','flap','gang']` 与 `expandPlatforms`（`gang→['gang']`、`both→['fourmeme','flap']`）保留：历史 gang 实验的小时统计照算；`HEAT_THRESHOLDS.gang` 保留。
  - `/api/live-wallets` 的 `source: wallet.privateKey ? 'eoa' : 'baw'` 读历史行时保留 `'baw'` 值（仅历史展示；Rust 不会创建 BAW 钱包配置）。
  - `GET /api/experiments` 等列表/详情读历史 gang 实验无特殊拦截（只读展示 config 原样）。

### 1.3 全量路由归属表（204 条，每路由带证据行号）

#### W1 核心（5）

| 路由 | 行 | 文件 | 备注 |
|---|---:|---|---|
| `USE /static` | 86 | web-server.js | 《express.static》静态中间件 |
| `GET /` | 170 | web-server.js | 302 → `/experiments` |
| `GET /health` | 175 | web-server.js | `{status:'ok', timestamp, service:'richer-js'}` |
| `GET /api` | 184 | web-server.js | API 文档对象（静态） |
| `GET /api/supabase-config` | 398 | web-server.js | 返回 anon 配置（前端 Realtime 用） |

#### W2 实验管理与数据读（43）

| 路由 | 行 | 文件 | 备注 |
|---|---:|---|---|
| `GET /experiments` | 215 | web-server.js | 页面 `experiments.html` |
| `GET /create-experiment` | 220 | web-server.js | `create_experiment.html` |
| `GET /experiment/:id/signal-stats` | 251 | web-server.js | `experiment_signal_stats.html` |
| `GET /experiment/:id/signals` | 256 | web-server.js | `experiment_signals.html` |
| `GET /experiment/:id/trades` | 261 | web-server.js | `experiment_trades.html` |
| `GET /experiment/:id/tokens` | 266 | web-server.js | `experiment_tokens.html` |
| `GET /experiment/:id/token-returns` | 271 | web-server.js | `experiment_token_returns.html` |
| `GET /experiment/:id/position-analysis` | 281 | web-server.js | `experiment_position_analysis.html` |
| `GET /experiment/:id/cheat-analysis` | 286 | web-server.js | `experiment_cheat_analysis.html` |
| `GET /experiment/:id` | 367 | web-server.js | `experiment_detail.html`（注册在最后） |
| `GET /api/experiments` | 545 | web-server.js | 分页实验列表 |
| `GET /api/experiment/position-analysis` | 573 | web-server.js | 必须在 `/api/experiment/:id` 之前 |
| `GET /api/experiment/position-analysis/detail` | 592 | web-server.js | 同上顺序约束 |
| `GET /api/experiment/:id` | 637 | web-server.js | 单实验 |
| `POST /api/experiments` | 654 | web-server.js | 创建实验（校验链见 §4.2） |
| `PUT /api/experiment/:id` | 1120 | web-server.js | 改名称/描述 |
| `PUT /api/experiment/:id/name` | 1144 | web-server.js | 单独改名（≤100 字符） |
| `PUT /api/experiment/:id/status` | 1178 | web-server.js | **仅改 DB status**（不启停进程，§14） |
| `DELETE /api/experiment/:id` | 1195 | web-server.js | **Rust fail-closed：有归属数据/running→409 拒绝；仅空实验可删（DIV-M6-001，§4.2.7）** |
| `POST /api/experiments/analyze-all` | 1231 | web-server.js | 批量统计（`ExperimentStatsService`） |
| `PUT /api/experiment/:id/stats` | 1329 | web-server.js | 计算并写回 `experiments.stats` |
| `GET /api/experiment/:id/holder-blacklist-stats` | 1840 | web-server.js | 按链黑/白名单命中统计 |
| `GET /api/experiment/:id/early-trader-blacklist-stats` | 2003 | web-server.js | 读 `metadata.preBuyCheckFactors`（legacy 数据只读） |
| `GET /api/experiment/:id/signals` | 2133 | web-server.js | 列表 |
| `POST /api/experiment/:id/signals/point-types` | 2155 | web-server.js | 按 signalIds 批量取 `metadata.pointType` |
| `GET /api/experiment/:id/cheat-detections` | 2191 | web-server.js | `cheat_detection` 按 `source_experiment_id` |
| `GET /api/experiment/:id/rejection-stats` | 2241 | web-server.js | 拒因分类统计 |
| `GET /api/experiment/:id/trades` | 2255 | web-server.js | 列表 |
| `GET /api/experiment/:id/stats` | 2322 | web-server.js | 实时汇总 |
| `GET /api/experiment/:id/portfolio` | 2336 | web-server.js | `portfolio_snapshots` |
| `GET /api/experiment/:id/tokens-with-signals` | 2356 | web-server.js | 代币+信号计数 |
| `GET /api/experiment/:id/tokens` | 2367 | web-server.js | 列表（含 `view=light`） |
| `POST /api/experiment/:id/tokens/metadata` | 2386 | web-server.js | 地址批量元数据 |
| `GET /api/experiment/:id/tokens/stats` | 2401 | web-server.js | 代币交易统计 |
| `POST /api/experiment/:id/tokens/refresh-prices` | 2439 | web-server.js | tick 源最新价回写 |
| `GET /api/experiment/:id/tokens/:address` | 2464 | web-server.js | 单 token（须在 `/tokens/stats` 之后注册） |
| `PUT /api/experiment/:id/tokens/:address` | 2481 | web-server.js | 改状态 |
| `POST /api/experiment/:experimentId/tokens/:address/judge` | 2503 | web-server.js | 人工标注保存 |
| `DELETE /api/experiment/:experimentId/tokens/:address/judge` | 2542 | web-server.js | 删除标注 |
| `GET /api/experiment/:experimentId/tokens/:address/judge` | 2565 | web-server.js | 读标注 |
| `GET /api/stats` | 2732 | web-server.js | 系统统计 |
| `DELETE /api/experiments/clear-all` | 2746 | web-server.js | **Rust fail-closed：任一实验有数据/running→整体 409 拒绝；全空才逐条删（DIV-M6-001，§4.2.11）** |
| `GET /api/experiment/:id/kline` | 3299 | web-server.js | tick 源 1m K线 + 信号标记 |

#### W3 策略库（11）

| 路由 | 行 | 文件 | 备注 |
|---|---:|---|---|
| `GET /strategy-library` | 333 | web-server.js | 页面 `strategy-library.html` |
| `USE /api/strategy-library` | 375 | web-server.js | 挂载 router |
| `GET /api/strategy-library` | 34 | strategy-library.routes.js | 列表+引用数 |
| `GET /api/strategy-library/module-versions` | 48 | strategy-library.routes.js | **必须在 `/:id` 之前** |
| `GET /api/strategy-library/point-types` | 65 | strategy-library.routes.js | 可 `?include=condition`；同上顺序 |
| `GET /api/strategy-library/sell-point-types` | 95 | strategy-library.routes.js | 可 `?include=condition`；同上顺序 |
| `GET /api/strategy-library/:id` | 130 | strategy-library.routes.js | 单包 |
| `POST /api/strategy-library` | 143 | strategy-library.routes.js | 201 |
| `PUT /api/strategy-library/:id` | 164 | strategy-library.routes.js | `expectedVersion` 乐观并发 |
| `DELETE /api/strategy-library/:id` | 187 | strategy-library.routes.js | 回 `{usageCount}` |
| `GET /api/strategy-library/:id/usage` | 200 | strategy-library.routes.js | 引用实验 id 列表 |

#### W4 Case 集合（20）

| 路由 | 行 | 文件 | 备注 |
|---|---:|---|---|
| `GET /case-collections` | 338 | web-server.js | 页面 |
| `USE /api/case-collections` | 378 | web-server.js | 挂载 |
| `GET /api/case-collections` | 29 | case-collections.routes.js | 列表+聚合 |
| `GET /api/case-collections/tags` | 44 | case-collections.routes.js | 固定子路径须在 `/:id` 前 |
| `GET /api/case-collections/tags/:tag` | 57 | case-collections.routes.js | 同上 |
| `GET /api/case-collections/tokens/:tokenAddress/tags` | 70 | case-collections.routes.js | 同上 |
| `POST /api/case-collections/tokens/:tokenAddress/tags` | 83 | case-collections.routes.js | 同上 |
| `DELETE /api/case-collections/tokens/:tokenAddress/tags/:tag` | 100 | case-collections.routes.js | 同上 |
| `GET /api/case-collections/:id/tags` | 113 | case-collections.routes.js | |
| `GET /api/case-collections/:id/sync-status` | 126 | case-collections.routes.js | |
| `GET /api/case-collections/:id/derived-experiments` | 139 | case-collections.routes.js | |
| `GET /api/case-collections/:id` | 152 | case-collections.routes.js | |
| `POST /api/case-collections` | 165 | case-collections.routes.js | 201 |
| `PUT /api/case-collections/:id` | 179 | case-collections.routes.js | |
| `DELETE /api/case-collections/:id` | 193 | case-collections.routes.js | 级联删成员/ticks/events |
| `POST /api/case-collections/:id/sync` | 206 | case-collections.routes.js | 全量入队 |
| `POST /api/case-collections/:id/tokens` | 220 | case-collections.routes.js | 201 |
| `PUT /api/case-collections/:id/tokens/:tokenAddress` | 237 | case-collections.routes.js | 备注 |
| `DELETE /api/case-collections/:id/tokens/:tokenAddress` | 251 | case-collections.routes.js | |
| `POST /api/case-collections/:id/tokens/:tokenAddress/sync` | 264 | case-collections.routes.js | 单票入队 |

#### W5 钱包 / 执行器 / 手工 / 持有者 / 交易者分析（29）

| 路由 | 行 | 文件 | 备注 |
|---|---:|---|---|
| `GET /wallets` | 225 | web-server.js | 页面 |
| `GET /token-holders` | 240 | web-server.js | 页面 |
| `GET /executors` | 348 | web-server.js | 页面 |
| `GET /experiment/:id/manual` | 362 | web-server.js | 手工交易面板页 |
| `USE /api/executors` | 384 | web-server.js | 挂载 |
| `USE /api`（manual） | 390 | web-server.js | 挂载手工路由（路径自带 `/experiment/:id/...`） |
| `GET /api/live-wallets` | 609 | web-server.js | M5 契约 §4.10.3 |
| `GET /api/wallets` | 1359 | web-server.js | |
| `POST /api/wallets` | 1373 | web-server.js | |
| `PUT /api/wallets/:id` | 1394 | web-server.js | |
| `POST /api/wallets/batch-delete` | 1409 | web-server.js | |
| `DELETE /api/wallets/address/:address` | 1432 | web-server.js | **须在 `/api/wallets/:id` 前** |
| `DELETE /api/wallets/:id` | 1462 | web-server.js | |
| `POST /api/wallets/add-single` | 1473 | web-server.js | |
| `GET /api/token-holders/:tokenAddress` | 1672 | web-server.js | |
| `GET /api/token-holders` | 1687 | web-server.js | |
| `POST /api/token-holders/add-pump-group` | 1699 | web-server.js | |
| `POST /api/token-holders/add-good-holders` | 1777 | web-server.js | |
| `GET /api/wallets/:address` | 3170 | web-server.js | 单钱包元信息 |
| `POST /api/trader/:address/analyze-position` | 3188 | web-server.js | 依赖 M3 `TpaGateService` |
| `GET /api/executors` | 29 | executors.routes.js | |
| `GET /api/executors/:id` | 42 | executors.routes.js | |
| `POST /api/executors` | 57 | executors.routes.js | 201 |
| `PUT /api/executors/:id` | 89 | executors.routes.js | |
| `DELETE /api/executors/:id` | 114 | executors.routes.js | |
| `POST /api/experiment/:id/manual-trade` | 38 | manual-trades.routes.js | 201 |
| `GET /api/experiment/:id/manual-trades` | 147 | manual-trades.routes.js | |
| `PUT /api/experiment/:id/manual-sell-lock` | 170 | manual-trades.routes.js | |
| `PUT /api/experiment/:id/manual-buy-lock` | 216 | manual-trades.routes.js | |

#### W6 图表与代币全局读（13）

| 路由 | 行 | 文件 | 备注 |
|---|---:|---|---|
| `GET /token-ticks` | 302 | web-server.js | 页面 |
| `GET /trader/:address` | 308 | web-server.js | 页面 |
| `GET /api/buy-point-sets` | 2772 | web-server.js | 本地 set 列表 |
| `GET /api/buy-point-set` | 2781 | web-server.js | 单 set |
| `GET /api/ticks` | 2792 | web-server.js | ticks 分页 |
| `GET /api/rosters/famous-wallets` | 2858 | web-server.js | 文件 mtime 缓存 |
| `GET /api/rosters/smart-money-wallets` | 2901 | web-server.js | 文件 mtime 缓存 |
| `GET /api/rosters/arb-bot-wallets` | 2952 | web-server.js | DB 10min 缓存 |
| `POST /api/tokens/profiles` | 3009 | web-server.js | 批量 token_profiles |
| `GET /api/tokens/holder-series` | 3036 | web-server.js | ticks 重放 |
| `GET /api/tokens/price-series` | 3089 | web-server.js | 价格线 |
| `GET /api/token-ticks/info` | 3142 | web-server.js | 代币基本信息 |
| `GET /api/trader/:address/trades` | 3201 | web-server.js | 默认口径=内联基线实现（OQ-5 CLOSED，§8.6） |

#### W7 监控与运维（12）

| 路由 | 行 | 文件 | 备注 |
|---|---:|---|---|
| `GET /experiment/:id/hourly-stats` | 291 | web-server.js | 页面 |
| `GET /monitor` | 323 | web-server.js | 事件监控页 |
| `GET /model-metrics` | 328 | web-server.js | Daily 指标页 |
| `GET /api-status` | 353 | web-server.js | API 现状页 |
| `USE /api/api-status` | 387 | web-server.js | 挂载 |
| `USE /api`（hourly） | 393 | web-server.js | 挂载小时统计路由 |
| `GET /api/events` | 406 | web-server.js | 事件列表（叙事 enrich 停用，§11） |
| `DELETE /api/events/purge` | 464 | web-server.js | 清空/按小时保留 |
| `GET /api/model-metrics` | 510 | web-server.js | 列表 |
| `GET /api/model-metrics/:id` | 529 | web-server.js | 详情 |
| `GET /api/api-status` | 17 | api-status.routes.js | 60s 缓存 + `refresh` |
| `GET /api/experiment/:id/hourly-stats` | 17 | experiment-hourly-stats.routes.js | 60s/实验缓存 |

#### W8 AVE 依赖工具族（30）

| 路由 | 行 | 文件 | 备注 |
|---|---:|---|---|
| `GET /wallet-analysis` | 230 | web-server.js | 页面（AVE 画像） |
| `GET /wallet-ave-query` | 235 | web-server.js | 页面 |
| `GET /platform-tokens` | 245 | web-server.js | 页面 |
| `GET /api/wallet-analysis/token-count` | 1526 | web-server.js | |
| `GET /api/wallet-analysis/experiments` | 1537 | web-server.js | |
| `POST /api/wallet-analysis/generate-profiles` | 1548 | web-server.js | 后台任务（AVE+DB 写） |
| `GET /api/wallet-analysis/generate-profiles/:taskId/status` | 1569 | web-server.js | 内存任务状态 |
| `POST /api/wallet-analysis/generate-labels` | 1602 | web-server.js | |
| `POST /api/wallet-analysis/sync-to-wallets` | 1614 | web-server.js | |
| `GET /api/wallet-analysis/profiles` | 1626 | web-server.js | |
| `GET /api/wallet-analysis/profiles/:address` | 1644 | web-server.js | |
| `GET /api/wallet-analysis/stats` | 1659 | web-server.js | |
| `GET /api/platform/tokens` | 3422 | web-server.js | AVE 平台标签代币 |
| `POST /api/ave-tx/swap` | 3470 | web-server.js | AVE 代理 |
| `POST /api/ave-tx/liquidity` | 3502 | web-server.js | |
| `POST /api/ave-tx/address` | 3534 | web-server.js | |
| `POST /api/ave-token/search` | 3568 | web-server.js | |
| `POST /api/ave-token/platform` | 3610 | web-server.js | |
| `POST /api/ave-token/detail` | 3633 | web-server.js | |
| `POST /api/ave-token/prices` | 3660 | web-server.js | |
| `POST /api/ave-token/top-holders` | 3687 | web-server.js | |
| `POST /api/ave-token/contract-risk` | 3714 | web-server.js | |
| `POST /api/ave-kline/data` | 3743 | web-server.js | |
| `POST /api/ave-kline/latest-price` | 3770 | web-server.js | |
| `POST /api/ave-wallet/pnl` | 3799 | web-server.js | |
| `POST /api/ave-wallet/info` | 3832 | web-server.js | |
| `POST /api/ave-wallet/tokens` | 3862 | web-server.js | |
| `POST /api/ave-wallet/smart-wallets` | 3892 | web-server.js | |
| `GET /ave-tx-test` | 3919 | web-server.js | 页面 `ave-tx-test.html` |
| `POST /api/wallet/query` | 3926 | web-server.js | AVE 钱包信息+持仓 |

#### U 不确定 / D 坏路由 / X 停用（41）

| 分类 | 路由 | 行 | 文件 | 依据/处置建议 |
|---|---|---:|---|---|
| U | `GET /token-detail` | 296 | web-server.js | **保留页面**（OQ-2 CLOSED）；JS 调 `/api/narrative/result` 与 `/api/twitter/*`（`token_detail.js:119,356,404`）→ X→404 降级（§11.1） |
| U | `POST /api/experiment/:id/backfill-material-id` | 1212 | web-server.js | 不迁→404（OQ-2 CLOSED）；依赖 `extractNarrativeMaterialId`（narrative utils） |
| U | `GET /api/experiment/:id/narrative-rounds` | 2173 | web-server.js | 不迁→404（OQ-2 CLOSED）；读 `narrative_analysis_rounds`（叙事引擎写） |
| U | `GET /api/gmgn-wallet-profiles` | 2277 | web-server.js | **保留只读**（OQ-3 CLOSED，§8.7）；禁写表/禁调 GMGN API |
| U | `GET /api/experiment/:id/narrative` | 2415 | web-server.js | 不迁→404（OQ-2 CLOSED）；叙事数据（`getExperimentNarratives`） |
| U | `POST /api/experiment/:id/narrative` | 2427 | web-server.js | 不迁→404（同上） |
| U | `GET /api/experiment/:id/tokens/:address/twitter` | 2695 | web-server.js | 不迁→404（OQ-2 CLOSED）；依赖 `TwitterService`（叙事支撑） |
| D | `GET /api/experiment/:id/metrics` | 2301 | web-server.js | 调 `dataService.getRuntimeMetrics` 未定义 → JS 恒 500；**Rust 不实现→404（OQ-4 CLOSED）** |
| X | `GET /experiment/:id/narrative` | 276 | web-server.js | 叙事页面，Gate 0 不迁 |
| X | `GET /narrative-analyzer` | 313 | web-server.js | 同上 |
| X | `GET /narrative-tasks` | 318 | web-server.js | 同上 |
| X | `GET /news-monitor` | 343 | web-server.js | news-monitor Gate 0 不迁 |
| X | `GET /news-accounts` | 357 | web-server.js | 同上 |
| X | `USE /api/narrative` | 372 | web-server.js | 叙事 13 路由全不迁 |
| X | `USE /api/news` | 381 | web-server.js | 新闻 7 路由全不迁 |
| X | `POST /api/twitter/description/extract` | 2597 | web-server.js | 依赖 `TwitterService`（叙事支撑） |
| X | `POST /api/twitter/description/extract-detail` | 2616 | web-server.js | 同上 |
| X | `GET /api/twitter/token/:address/search` | 2635 | web-server.js | 同上 |
| X | `GET /api/twitter/token/:address/extract` | 2653 | web-server.js | 同上 |
| X | `GET /api/twitter/tweet/:id` | 2671 | web-server.js | 同上 |
| X | `GET /api/twitter/user/:handle` | 2683 | web-server.js | 同上 |
| X | `POST /api/narrative/analyze` | 24 | narrative.routes.js | 叙事路由 |
| X | `GET /api/narrative/result/:address` | 55 | narrative.routes.js | 同 |
| X | `GET /api/narrative/list` | 114 | narrative.routes.js | 同 |
| X | `GET /api/narrative/token/:address` | 142 | narrative.routes.js | 同 |
| X | `POST /api/narrative/reanalyze/:address` | 183 | narrative.routes.js | 同 |
| X | `GET /api/narrative/tasks` | 251 | narrative.routes.js | 同 |
| X | `GET /api/narrative/tasks/stats` | 318 | narrative.routes.js | 同 |
| X | `GET /api/narrative/tasks/:id` | 361 | narrative.routes.js | 同 |
| X | `PUT /api/narrative/tasks/:id` | 417 | narrative.routes.js | 同 |
| X | `POST /api/narrative/tasks/:id/reset` | 478 | narrative.routes.js | 同 |
| X | `POST /api/narrative/tasks` | 524 | narrative.routes.js | 同 |
| X | `DELETE /api/narrative/tasks/:id` | 603 | narrative.routes.js | 同 |
| X | `DELETE /api/narrative/tasks/batch` | 641 | narrative.routes.js | 同 |
| X | `GET /api/news/status` | 40 | news.routes.js | 新闻监控 |
| X | `GET /api/news/latest-report` | 56 | news.routes.js | 同 |
| X | `GET /api/news/reports` | 62 | news.routes.js | 同 |
| X | `GET /api/news/report/:id` | 70 | news.routes.js | 同 |
| X | `GET /api/news/report/:id/events` | 79 | news.routes.js | 同 |
| X | `GET /api/news/events` | 92 | news.routes.js | 同 |
| X | `GET /api/news/accounts` | 100 | news.routes.js | 同 |

### 1.4 停用/未实现路由返回契约

- **X 路由**：Rust 不注册（不挂载 narrative/news router、不实现 twitter 路由、不服务停用模板页）。请求落入兜底 404 → `404 {success:false,error:'Not found'}`（与 JS 对「未匹配路径」的契约一致；JS 中这些路径原本返回页面 HTML 或业务 JSON，差异默认登记 DIV-M6-002，OQ-1 已闭合）。
- **U 路由（OQ-2/OQ-3 已闭合，单一处置）**：`GET /token-detail`（页面保留，前端 JS 调用的 X API 404 降级）与 `GET /api/gmgn-wallet-profiles`（只读）按 §11.1 实现；其余 5 条叙事耦合 U 路由不迁 → 404 兜底。
- **D 路由**（`/api/experiment/:id/metrics`）：基线恒 500。已闭合默认：**不实现 → 404 兜底**（DIV-M6-004 候选，OQ-4 CLOSED）；不猜实现 `runtime_metrics`。
- **静态文件缺失**：JS 走静态中间件 → 未命中继续走鉴权/路由 → 404 JSON（见 §3.1 顺序）。

### 1.5 矩阵 / 测试 / 台账映射

- `route-matrix.json`：204 条，本文件 §1.3 逐条覆盖并标注归属；`scripts/rust-parity/extract-matrix.cjs` 可重提取（Rust 侧新增路由需保持 route-matrix 对照或登记变更）。
- `test-matrix.json` 中 `suggestedCrate='richer-web'` 共 **6** 项（截至 2026-12-24）：`_test_api_status_service.cjs`、`_test_case_collections_service.cjs`、`_test_case_routes.cjs`、`_test_executors_routes.cjs`、`_test_experiment_hourly_stats.cjs`、`_test_signals_window_ticks.cjs`（后者的主体是信号页前端窗口逻辑，见 §12.1 归属修正建议）。
- 直接相关的矩阵外/他 crate 单测（必须纳入 W1–W8 验收）：`_test_point_types_picker.cjs`、`_test_token_returns_point_type.cjs`、`_test_trader_trades.cjs`、`_test_holder_series_rebuild.cjs`、`_test_price_series_rebuild.cjs`、`_test_narrative_rounds_route.cjs`（U）、`_test_case_token_tags.cjs`、`_test_manual_trade_queue.cjs`（M5 权威）、`_test_experiment_restart_clears_stopped_at.cjs`、`_test_experiment_stats_fifo.cjs`（M2 spec）、`_test_sell_debounce_leg_config.cjs`、`_test_famous_behavior_tooltip.cjs`、`_test_signals_leg_lookup.cjs`、`_test_factor_gate_categories.cjs`、`_test_strategy_library_validate_legs.cjs`、`_test_strategy_pack.cjs`、`_test_observation_config.cjs`、`_test_narrative_retry_config.cjs`、`_test_sell_gate_layer.cjs`。
- `ledger.json`：`web.backend`（`richer-web`，M6，pending）；本文建议 PM 按 §13 把 W1–W8 拆成 M6-T 任务卡（不修改 ledger 本身，仅建议）。
- Gate 0 剔除清单与 `route-matrix.json` 的对应关系见 §1.2；不迁模块的 page/API 不在 Rust 路由表中。

---

## 2. 配置、启动与部署边界

### 2.1 环境变量与配置来源

| 变量/配置 | 来源 | JS 语义（行号） | Rust 要求 |
|---|---|---|---|
| `WEB_PORT` | `process.env`（`web-server.js:58`） | `process.env.WEB_PORT \|\| 3000`；当前仓库 `config/.env` 含 `WEB_PORT`（值=3010），`npm run web` 从仓库根 cwd 启动时由 `dbManager.js:6` 的 `dotenv.config({path:'./config/.env'})` 载入 → 本地 3010。裸起不带 env 且 cwd 不对时落 3000 | 显式 `web_port: u16`，缺省 3000；env 加载必须确定性读仓库根 `config/.env`（见 §2.2 cwd quirk），并由启动日志打印实际端口 |
| `ALLOWED_ORIGINS` | env（`web-server.js:71`） | `process.env.ALLOWED_ORIGINS?.split(',') \|\| ['http://localhost:3000']`（**缺省是 3000 不是 3010**）；传给 `cors({origin, credentials:true})` | 同：按逗号切分（**不 trim**，JS `split(',')` 原样）；缺省数组 `['http://localhost:3000']`；credentials=true |
| `API_TOKEN` | env（`web-server.js:112`） | 未设置/falsy → **完全不挂鉴权中间件**（向后兼容）；设置 → cookie 鉴权（§3.4） | 可选；未设置零鉴权中间件；比较为 JS `===` 严格字符串等值 |
| `SUPABASE_URL` / `SUPABASE_SERVICE_KEY` / `SUPABASE_ANON_KEY` | env（`dbManager.js:62-76`；key 取 `SUPABASE_SERVICE_KEY \|\| SUPABASE_ANON_KEY` 在 `:65`） | key = `SUPABASE_SERVICE_KEY \|\| SUPABASE_ANON_KEY`；URL 缺失抛 `SUPABASE_URL 环境变量未设置`；key 缺失抛 `SUPABASE_ANON_KEY 或 SUPABASE_SERVICE_KEY 环境变量未设置`。**`ExperimentFactory`/`ExperimentDataService` 等构造期 eager 调 `getClient()` → 启动即要求配置存在** | 启动配置加载 fail-fast，文案逐字；service key 语义贯穿所有 DB 访问；`/api/supabase-config` 只暴露 `SUPABASE_URL` + `SUPABASE_ANON_KEY`（`web-server.js:399-402`） |
| `ENCRYPTION_KEY` | env（`ExecutorService` → `CryptoUtils`） | AES-256-CBC/scrypt 密文（权威 M5 §4.10.2）；缺失时 `CryptoUtils` 生成临时 key 并 warn（重启后旧密文不可解） | 按 M5 §4.10.2：解密接口从注入 EnvConfig 读 key；缺 key 时**解密失败**，不得静默临时 key；加密端（executor 录入）需用户/运维提供固定 key |
| `AVE_API_KEY` | env（`web-server.js:3436,3582,3947` 等） | `/api/platform/tokens` 要求 `AVE_API_KEY` 存在，否则 `500 {success:false,error:'AVE_API_KEY 未配置'}`；其它 `ave-*` 允许 body 传 `apiKey` 覆盖，否则回落 env | 同；AVE client 独立 adapter（§10） |
| `WEB_BASE_URL` | env（`ExperimentEventService.js:12`） | 缺省 `http://localhost:3010`，仅用于事件 `signalsUrl`（M5 §4.10.4） | M5 写事件时读；Web 读事件不涉及 |
| `LOG_LEVEL` | env（`Logger`） | 服务端日志分级；Web 构造 `Logger({dir:'./logs', experimentId:'web-server'})`（`web-server.js:59`），日志文件落 `./logs/experiment-web-server-<日期>.log`（按 Logger 约定） | Rust logger 可复用现有 `richer-cli`/core logger 封装（零语义影响，非 JSON 契约） |
| `config/default.json` | 仓库文件（`web-server.js:160` `require('../config/default.json')`、各个 `ave` 路由 3425…3929、live 创建默认参数 836） | 用于 `PriceRefreshService` 构造参（构造内未实际读 `config`，仅保存）、AVE `config.ave.{apiUrl,timeout}`（`{apiUrl:'https://prod.ave-api.com',timeout:30000}`）、live 创建默认参数（`web-server.js:836`） | 同缺省值；支持 `--config`/env 覆盖策略由 richer-config 统一定义；**不再读取 `config/narrative-engine.json`**（OQ-17/B8：`siliconflow`/`typesafe` 探针已排除） |
| `config/rosters/*.json` | 仓库文件（famous/smartmoney 等） | `/api/rosters/famous-wallets` 读 `config/rosters/famous-copy-wallets.json` + `config/rosters/famous-wallet-profiles.json`；smart-money 读 `config/rosters/smartmoney-accum.json` | 文件路径相对仓库根/可配置 web root；mtime 缓存语义保留（§8.3） |
| `scripts/buy-point/sets/` | 仓库数据目录（`BuyPointSetService.js:9`） | `path.resolve(__dirname,'..','..','..','scripts','buy-point','sets')` | 用配置目录注入（默认仓库根 `scripts/buy-point/sets`） |

**cwd/dotenv quirk（必须记录）**：`web-server.js:8` `require('dotenv').config({ path: '../config/.env' })` 与 `CryptoUtils.js:9` `'../../config/.env'` 都是相对 **cwd** 解析（非模块目录）；从仓库根启动时两条均不命中（路径落到仓库外），真正生效的是随后被 require 的 `dbManager.js:6` `'./config/.env'`（仓库根 cwd 命中）。因此：
- 启动必须 cwd=仓库根（`npm run web` 约定）；Rust 实现不依赖 cwd 偶然性，但为保证与 JS **部署运行环境**一致，默认从 `<repo_root>/config/.env` 读取（env 已存在则不覆盖，dotenv 默认不 override）。`.env` 文件字节按 Node `fs.readFileSync(path, 'utf8')` 语义 lossy UTF-8 解码（非法字节→U+FFFD，QA N-d）；解析/加载统一走 `richer_core::dotenv`（详见 core-pure-modules 附录 §16）。
- 任何单测/工具不得读写真实 `config/.env`（fixture 注入 env map）。

### 2.2 启动顺序与依赖注入（构造零 DB 原则在 JS 中并不成立！）

JS `new RicherJsWebServer()` 顺序（`web-server.js:55-64` + `147-176`）：
1. `this.app = express()`；`port = env WEB_PORT || 3000`；`new Logger({dir:'./logs', experimentId:'web-server'})`（**构造期建 logs 目录**）。
2. `setupMiddleware()`：CORS → json → urlencoded → cookieParser → 可选 token 鉴权 → `/static` → 请求日志中间件（§3.1）。
3. `initializeServices()`（**构造期即实例化并访问 DB**）：
   - `ExperimentFactory.getInstance()` → 构造 `dbManager.getClient()`（DB 配置缺失即抛，web 起不来）；
   - `new ExperimentDataService()` → 构造 `dbManager.getClient()` + `Logger`；
   - `new WalletDataService()`、`new TokenHolderDataService()`、`new WalletAnalysisDataService()` → 构造均 `dbManager.getClient()`；
   - `new TwitterService(console)`（排除模块，Rust 不构造）；
   - `new PriceRefreshService(console, this.dataService.supabase, require('../config/default.json'))`；
   - `new StrategyLibraryService()` / `new CaseCollectionService()`（顶层模块级实例，构造仅字段/内存链，DB lazy）。
4. `setupRoutes()`：**全部路由注册**（页面 → router 挂载 → 内联 API → 404 → 错误中间件）。
5. `start()`（`4158-4170`）：`app.listen(port, cb)`，callback 打 4 行启动日志（`📊 监控面板: http://localhost:${port}/experiments` 等）；**不保存 server 引用、不 graceful close**；主模块入口挂 `SIGINT/SIGTERM` → log + `process.exit(0)`（`4174-4188`）。`module.exports = RicherJsWebServer`。

Rust 建议（依赖注入契约，便于零 DB 单测）：
```text
WebAppState {
  clock: Arc<dyn Clock>,           // 仅时间戳/缓存 TTL/日期格式化
  env: WebEnv,                     // 已解析配置（port/origins/api_token/service key...）
  db: Arc<dyn WebDb>,              // service-key PostgREST repo（按表/方法 facade，依赖 richer-supabase）
  strategy_registry: Arc<dyn StrategyRegistry>, // PT/SPT/module-registry/validatePack（W3）
  tpa_analyzer: Arc<dyn WalletAnalyze>?         // W5 trader analyze（M3 TpaGateService）
  ave_client: Arc<dyn AveClient>?               // W8
  http_client: Arc<dyn HttpFetch>?              // api-status probes（W7）
  fs: Arc<dyn WebFs>,              // templates/static/rosters/sets 读写（测试内存 fs）
  logger: Arc<dyn Log>,
  task_scheduler: Arc<dyn ...>,    // W8 后台任务 / W4 同步链（进程内单例，§6）
}
```
启动时**延迟连接 DB**（首个请求或显式 `health` 检查）还是 fail-fast？JS 在构造期 `getClient()` 只校验 env 并创建 client（不连网）；Rust 同样只校验配置，不发起网络请求；`/health` 不访问 DB（`web-server.js:175-181`）。

### 2.3 部署与并发边界

- 本地单实例（`lsof` 唯一 PID）；`npm run web` 不带端口；`WEB_PORT=3010` 由 `config/.env` 提供。多实例会导致「同 URL 新旧代码混杂」与 `CaseCollectionService._ensureSweep` 误标另一进程的 `syncing` 为 failed（记忆 `local-web-debug-traps` §5/§6）——Rust 版仍假设**单实例**；如需多实例须改造同步租约（OQ-7）。
- **禁止远程启动 web**（记忆 `no-web-server-on-remote`、`docs/live-acceptance-runbook.md` 前言/§2.2）。浏览器端 `?v=` 缓存键由模板内联控制（改静态 JS 必须 bump 模板 `?v=`；Rust 不改变该约定，静态中间件强制 no-store 但仍保留 URL 版本串）。
- 重查询边界：本地 web 只做页面查询；Case 集合同步大票在本地会慢/超时（红线 #9），生产真实同步走 182 的 `scripts/sync-case-collection.cjs`（CLI）。Rust 把同步执行器抽成可被 web 与 CLI 共用的服务（§6/§13），不改变「不在 182 起 web」。
- 进程内 `require` 缓存与静态资源「半新半旧」（记忆 §3）：Rust 编译期绑定，无此现象；但运维侧仍需注意 `WEB_PORT` 与静态 `?v=` 约定。

---

## 3. W1 · 核心服务器语义（middleware / 鉴权 / 静态 / 模板 / 通用错误）

### 3.1 中间件精确顺序（`web-server.js:66-103, 111-146`）

按注册序严格不可换：
1. **CORS** `cors({ origin: ALLOWED_ORIGINS?.split(',') || ['http://localhost:3000'], credentials: true })`（70-73）。`cors` 处理 `OPTIONS` 预检（恒 204 短路，**先于鉴权**）；实际响应（`cors@2.8.6`，`origin` 为数组，N16 已锁定）：**恒发 `Vary: Origin`**；origin 命中数组 → 回显 `Access-Control-Allow-Origin: <请求 Origin>` 且 `Access-Control-Allow-Credentials: true`；不命中/请求无 `Origin` → **无 ACAO、无 ACAC**（不报错，浏览器拦截）。`OPTIONS` 预检无论 origin 是否命中均 204 + `Content-Length: 0`（不命中时仅无 ACAO/ACAC；fixture `w1/cors.json` 锁定）。
2. **JSON 解析** `express.json({ limit: '50mb' })`（76）。
3. **urlencoded** `express.urlencoded({ extended: true, limit: '50mb' })`（77）。
4. **cookie 解析** `cookieParser()`（无 secret；`req.cookies` 来自未签名 cookie）（80）。
5. **可选 token 鉴权**（`_setupTokenAuth()`，83 → 111-146）：仅在 `process.env.API_TOKEN` 为真值时注册一个 `app.use`。
6. **静态资源** `app.use('/static', express.static(path.join(__dirname,'web/static'), {...}))`（86-97）。命中后直接响应，**不经过请求日志**。
7. **请求日志** `app.use((req,res,next)=>{ logger.info('WebServer', `${new Date().toISOString()} ${req.method} ${req.path}`); next(); })`（100-103）。注意：`/static` 命中不会记录；未命中的 `/static/xxx` 会落到日志再走鉴权/路由。
8. **路由**（§1.3）→ **404 兜底** `app.use((req,res)=> res.status(404).json({success:false,error:'Not found'}))`（3977-3979）→ **错误中间件** `(err,req,res,next)=> { logger.error(...); res.status(500).json({success:false,error:err.message}); }`（3982-3985）。

**顺序依赖后果**：
- 鉴权在静态之后？不——鉴权 `app.use` 在静态之前注册，但鉴权函数自身对 `req.path.startsWith('/static')` 直接 `next()` 放行（118-120）。
- 请求体解析在鉴权前：未授权请求也会被解析（最大 50MB）；超大/畸形 JSON 会先触发 body-parser 错误进入错误中间件（→ 500，见 §3.6）。
- `OPTIONS` 由 cors 在鉴权前短路（恒 204；ACAO/ACAC 仅 origin 命中时出现，见 §3.1 第 1 条）。
- 404 兜底先于错误中间件；Express 5 中 async handler 抛出的异常会进入错误中间件（若 handler 没自己 try/catch；本文件每个内联路由均 try/catch，唯一例外是静态/中间件层）。

### 3.2 Token 鉴权（`_setupTokenAuth`，111-146）

- 未设 `API_TOKEN`（当前 `config/.env` 无该键）→ **不注册鉴权中间件**（`if (!apiToken) return`，113），全部请求匿名可访问。验收/测试阶段无微信登录（OQ-19），本层就是唯一的应用层鉴权。
- 启用后判定顺序（115-145）：
  1. `req.path.startsWith('/static')` → `next()`（静态放行）。
  2. **`queryToken && queryToken === apiToken`**（JS 源码 127：先真值后严格等值；空串/未给 → 不匹配；`apiToken` 真值已由注册前提保证）→ `res.cookie('api_token', queryToken, { httpOnly:true, maxAge: 7*24*3600*1000, sameSite:'strict' })`（**无 `secure` 标志**，无 signed）→ `next()`。注意 query 参数名为 `token`；若 query 同名多值 → 数组，`===` 不匹配。
  3. `req.cookies.api_token === apiToken` → `next()`。
  4. 否则：`req.path.startsWith('/api/')` → `401 JSON {error:'未授权访问，请在 URL 中添加 ?token=xxx'}`（注意 `/api` 恰等不含尾部斜杠时走下面的文本分支）；其它路径（页面）→ `res.status(401).send('未授权访问，请在 URL 中添加 ?token=xxx')`：Express 5 `res.send(string)` **固定设 `Content-Type: text/html; charset=utf-8`**（`w1/auth.json` 录制 fixture 锁定；不再保留待定措辞）。
- Cookie 属性顺序/格式按 `res.cookie`（Express 内置）：`api_token=<value>; Max-Age=604800; Path=/; Expires=<now+7d>; HttpOnly; SameSite=Strict`（实际顺序以 Node 运行探针录制 fixture 为准）。
- 无登录页、无用户表、无 session、无微信 OAuth 代码（全局 grep `src/web-server.js/src/web/routes/src/web/services` 无 `wechat/weixin/login/session` 命中）。前端页面也不处理 `?token=`（`simple-init.js` 仅 console.log；token 靠用户手动在 URL 带参一次后 cookie 持久）。

### 3.3 静态资源服务（86-97）

- 根目录：`path.join(__dirname, 'web/static')`（绝对路径 `<repo>/src/web/static`）。
- 选项：`maxAge: 0`、`etag: false`、`lastModified: false`；`setHeaders(res, filePath)`：仅当 `filePath.endsWith('.js')` 时设 `Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate`、`Pragma: no-cache`、`Expires: 0`。CSS/PNG 等无额外头（`maxAge:0` 下 Express `send` 行为以录制响应头 fixture 为准）。
- 响应 `Content-Type` 由 `serve-static`/`mime-types` 按扩展名决定（`.js` → `application/javascript; charset=utf-8`（Express 5/mime-types 版本实测为准）、`.css` → `text/css; charset=utf-8`、`.png` → `image/png`、`.html` → `text/html; charset=utf-8`）。`Accept-Ranges`/`Content-Length` 等按 `send` 默认；**不使用 ETag/Last-Modified**。
- 路径安全：`express.static` 处理 `..`/编码穿越拒绝；Rust 必须同样规范化并禁止逃出静态根（`/static/../web-server.js` 不得服务）。
- 资源清单（基线，`src/web/static`）：
  - `css/`: `light-theme.css`、`main.css`、`style.css`（3）
  - `js/`（26）：`experiment_cheat_analysis.js`、`experiment_detail.js`、`experiment_hourly_stats.js`、`experiment_narrative.js`、`experiment_position_analysis.js`、`experiment_signal_stats.js`、`experiment_signals.js`、`experiment_token_returns.js`、`experiment_tokens.js`、`experiment_trades.js`、`experiments.js`、`famous_behavior.js`、`model_metrics.js`、`monitor.js`、`narrative-analyzer.js`、`narrative-tasks.js`、`platform_tokens.js`、`point_types_picker.js`、`sell_debounce.js`、`simple-init.js`、`token-holders.js`、`token-ticks.js`、`token_detail.js`、`trader_detail.js`、`wallet-analysis.js`、`wallets.js`（叙事相关为 `experiment_narrative.js` / `narrative-analyzer.js` / `narrative-tasks.js` **3 个**，对应 X 页面不注册路由；静态文件按原样字节保留不影响 404，`/static` 可原样提供全目录）
  - `news/`（3）：`accounts.js`、`app.js`、`style.css`（随 news 排除，不挂 `/news-monitor` 等页；静态字节原样可提供）
  - 根 PNG（**11**）：`bankr-logo.png`、`base-logo.png`、`bsc-logo.png`、`ethereum-logo.png`、`flap-logo.png`、`fourmeme-logo.png`、`gang-logo.png`、`gmgn.png`、`pumpfun-logo.png`、`solana-logo.png`、`uniswap-logo.png`
- **前端原样服务**：Rust 不编译/不转换前端 JS；模板内 `?v=` 版本号与加载顺序是既有契约（如 `experiment_signals.html` 先 `simple-init.js?v=4.22` → `famous_behavior.js?v=1` → `sell_debounce.js?v=3` → `experiment_signals.js?v=531`）。UMD 模块 `sell_debounce.js`/`famous_behavior.js`/`point_types_picker.js` 同时被 Node 单测直接 require（`_test_sell_debounce_leg_config`、`_test_famous_behavior_tooltip`、`_test_point_types_picker`、`_test_signals_leg_lookup`），**字节级保持不变**。
- 外部 CDN：模板自引 `cdn.tailwindcss.com`、jsdelivr Chart.js 等（如 `experiments.html:8-12`、`experiment_signals.html:9-14`），不由服务端代理；Rust 不改变模板内容。

### 3.4 页面路由（HTML 契约）

- 全部页面路由 handler 形态：`res.sendFile(path.join(__dirname,'web/templates/<file>.html'))`（无参数、无模板渲染、无变量注入、无 `options`）。模板文件为**静态 HTML**，数据经 `/api/*` 获取；页面 URL 参数（`?token=`、`#token=`、`:id`）由前端 JS 解析。
- 32 个模板（`src/web/templates`）与路由/切片映射：
  | 模板 | 路由 | 切片 | 状态 |
  |---|---|---|---|
  | `experiments.html` | `/experiments` | W2 | 现役 |
  | `create_experiment.html` | `/create-experiment` | W2 | 现役 |
  | `experiment_detail.html` | `/experiment/:id` | W2 | 现役 |
  | `experiment_signal_stats.html` | `/experiment/:id/signal-stats` | W2 | 现役 |
  | `experiment_signals.html` | `/experiment/:id/signals` | W2 | 现役 |
  | `experiment_trades.html` | `/experiment/:id/trades` | W2 | 现役 |
  | `experiment_tokens.html` | `/experiment/:id/tokens` | W2 | 现役 |
  | `experiment_token_returns.html` | `/experiment/:id/token-returns` | W2 | 现役 |
  | `experiment_position_analysis.html` | `/experiment/:id/position-analysis` | W2 | 现役 |
  | `experiment_cheat_analysis.html` | `/experiment/:id/cheat-analysis` | W2 | 现役 |
  | `experiment_narrative.html` | `/experiment/:id/narrative` | X | 停用 |
  | `experiment_hourly_stats.html` | `/experiment/:id/hourly-stats` | W7 | 现役 |
  | `experiment_manual.html` | `/experiment/:id/manual` | W5 | 现役 |
  | `strategy-library.html` | `/strategy-library` | W3 | 现役 |
  | `case-collections.html` | `/case-collections` | W4 | 现役 |
  | `wallets.html` | `/wallets` | W5 | 现役 |
  | `wallet_analysis.html` | `/wallet-analysis` | W8 | 现役（AVE 依赖） |
  | `wallet_ave_query.html` | `/wallet-ave-query` | W8 | 现役（AVE 依赖） |
  | `token-holders.html` | `/token-holders` | W5 | 现役 |
  | `platform_tokens.html` | `/platform-tokens` | W8 | 现役（AVE 依赖） |
  | `token_detail.html` | `/token-detail` | U | 现役（OQ-2 闭合：保留页面；其调用的叙事/Twitter API 属 X→404 降级） |
  | `token_ticks.html` | `/token-ticks` | W6 | 现役 |
  | `trader_detail.html` | `/trader/:address` | W6 | 现役 |
  | `monitor.html` | `/monitor` | W7 | 现役 |
  | `model_metrics.html` | `/model-metrics` | W7 | 现役 |
  | `api-status.html` | `/api-status` | W7 | 现役 |
  | `executors.html` | `/executors` | W5 | 现役 |
  | `ave-tx-test.html` | `/ave-tx-test` | W8 | 现役（工具页） |
  | `narrative-analyzer.html` | `/narrative-analyzer` | X | 停用 |
  | `narrative_tasks.html` | `/narrative-tasks` | X | 停用 |
  | `news-monitor.html` | `/news-monitor` | X | 停用 |
  | `news-accounts.html` | `/news-accounts` | X | 停用 |
- `res.sendFile` 语义（Express 5）：文件存在 → 200，`Content-Type: text/html; charset=utf-8`，`Content-Length`，`ETag`/`Last-Modified`（`send` 默认，与静态中间件不同）；文件缺失 → 调用 `next(err)`（ENOENT）→ 错误中间件 → `500 {success:false,error:'ENOENT: ...'}`（**不是 404**）；`res.sendFile` 不写 `Cache-Control`（页面可能被浏览器缓存）。Rust 复刻：模板缺失 fail-loud 500（或按 OQ 约定）；页面响应头按录制 fixture。
- **HTML 契约 vs JSON 契约分开**：页面验收=模板字节（sha256）与 `Content-Type`/状态码；API 验收=JSON 结构/字段/顺序/错误文案/状态码。前端 JS 的 DOM 契约由既有冒烟脚本锁（分类见 §3.9：five-layer/sell-gate 为零 DB 纯 eval；famous realdom 为自包含 Chrome+stub API；trade-focus/window-ticks/leg-lookup 需本地 web 实例+真实 API+Chrome/测试数据），Rust 不需重写前端，只需保持其依赖的 API 响应形状。

### 3.5 核心路由输入/输出（W1）

| 路由 | 输入 | 输出/状态 | 边界与 quirk |
|---|---|---|---|
| `GET /` | 无 | `302` + `Location: /experiments`；Express `res.redirect` 默认 302（body `Found. Redirecting to /experiments`） | 无鉴权时直达；鉴权启用时先过鉴权（非 `/api/` → 401 text） |
| `GET /health` | 无 | `200 {status:'ok', timestamp:<ISO now>, service:'richer-js'}` | 无 DB 访问；`Content-Type: application/json; charset=utf-8` |
| `GET /api` | 无 | `200` 静态文档对象：`{name:'Richer-js Web API', description:'Fourmeme 交易实验系统', endpoints:{experiments:{...6项}, data:{...5项}, stats:{...2项}}}`（184-210，逐字） | 无 DB |
| `GET /api/supabase-config` | 无 | `200 {supabaseUrl: process.env.SUPABASE_URL, supabaseAnonKey: process.env.SUPABASE_ANON_KEY}` | **即使 env 缺失也返回 `{supabaseUrl:null?}`**（`undefined` 键在 JSON.stringify 中会省略！Node `process.env.X` 不存在为 `undefined` → 键缺失）。Rust 复刻「env 缺失=键缺失/undefined 投影」需明确（建议 fixture 锁定）。暴露 anon key 为设计意图（前端 Realtime）；**绝不暴露 service key** |
| 未匹配路由 | 任意方法/路径 | `404 {success:false,error:'Not found'}` | 含未知 `/api/*`、未知静态路径（未命中 static 后），以及 **X/U 未实现路由**（§1.4） |
| 错误中间件 | 任何 `next(err)`/抛错 | `500 {success:false,error: err.message}` + 日志 `logger.error('WebServer','服务器错误:',{details:err})` | **固定 500**，不读 `err.status`/`err.statusCode`（body-parser 400/413、sendFile ENOENT 均被覆盖为 500）；`err.message` 为 `undefined` 时 JSON 省略 `error` 键 |

### 3.6 错误处理与状态码通用口径

- 业务路由普遍用 `try/catch` + `res.status(500).json({success:false,error:error.message})` 并 `logger.error('<中文动作>失败:', {details:error})`；日志文案与 `details` 仅观测面，不作严格对拍（但错误响应 `error` 文案是契约）。
- 校验失败多用 `400 {success:false,error:'<中文文案>'}`（逐路由列出，§4–§10）；资源不存在用 `404`；冲突用 `409`（策略库/集合重名仅部分路径、集合重复成员）；创建成功用 `201`（策略库/集合/执行器/手工命令/集合加代币），**实验创建返回 200**（`web-server.js:1109-1112` 用 `res.json`）。
- 部分 service 失败返回 `{success:false,error}` **且路由仍 200 透传**（portfolio、position-analysis、wallet CRUD 包装等，见各节）——这是 JS 现状，迁移不得「顺手改 500」。
- JSON 序列化中的 Express 默认头：`Content-Type: application/json; charset=utf-8`、`ETag: W/"<len-hash>"`（Express 5 默认 etag 开启）、`X-Powered-By: Express`。**OQ-8 已闭合默认**：严格契约包含 status、`Content-Type`、CORS/Cookie/静态缓存头与 body；**不纳入** ETag 具体值、`X-Powered-By`（排除项入 fixture 说明，不做逐字节比对）。

### 3.7 通用分页/排序/范围 helper（各端点共享口径）

| 位置 | 规则（JS 源码行号） | 备注 |
|---|---|---|
| `/api/experiments` | `limit = min(max(parseInt(limit)\|\|50,1),500)`；`offset = max(parseInt(offset)\|\|0,0)`；order `created_at desc, id asc`；`filters={status,tradingMode:query.mode\|\|query.tradingMode,blockchain,virtualExpId}`；`virtualExpId` 必须 `/^[A-Za-z0-9_-]+$/` 否则 throw（→500 文案 `非法的 virtualExpId 参数`）（`web-server.js:545-571`；`ExperimentFactory.listPage:227-272`） | `list()` 同排序；`list()` 失败 catch 返回 `[]`（`ExperimentFactory:218-220`） |
| `/api/events` | `limit=query.limit??50`（**不钳上限**，parseInt via range 时 `parseInt(offset)+parseInt(limit)-1`）；`offset=query.offset??0`；order `created_at desc`；`count exact`；`experiment_id/action` 可选 eq；range 用 `parseInt(offset)` 与 `parseInt(offset)+parseInt(limit)-1`（408-422） | `parseInt(undefined)` 由默认值 50/0 提供 |
| `/api/model-metrics` | `pageLimit = min(parseInt(limit)\|\|50, 500)`；`pageOffset = parseInt(offset)\|\|0`；order `iteration_no desc, nullsFirst:false`；`status` eq；`count exact`（510-528） | `parseInt(limit)` 负数同样进 range |
| `/api/experiment/:id/signals` | 路由 `limit=parseInt(q.limit)\|\|100`, `offset=parseInt(q.offset)\|\|0`；服务 `getSignals`：`maxLimit=10000`（超限 warn+钳）、`limit` 缺省 1000（路由传 100 时因 `options.limit` truthy 保持 100；注意 `if(!options.limit && limit===100) limit=1000` 仅服务内部调用生效）；PAGE=1000 循环；order 有 tokenAddress 时 `created_at desc`，否则 `action desc, created_at desc`；过滤 tokenAddress/action/signalType/excludeSignalType（`web-server.js:2133-2150`；`ExperimentDataService.js:141-233`） | 失败 catch 返回 `[]`（`getSignals` 274-277 日志+`return []`）→ 路由 200 `{success:true,signals:[],count:0,...}`（**DB 错不报 500**，与 trades 相同） |
| `/api/experiment/:id/trades` | 路由 limit 默认 100 offset 0；服务 `getTrades` maxLimit 10000、PAGE 1000；`success=query.success` 时 `.eq('success', options.success==='true')`（字符串严格 `'true'` → true，其余 false）；`direction` → `.eq('trade_direction', ...)`；tokenAddress；order `created_at desc`（`ExperimentDataService.js:60-139`） | 失败 catch `return []` → 200 空列表（137-139） |
| `/api/experiment/:id/tokens` | 路由 limit 默认 100 offset 0，`light = query.view==='light'`，`status` 可选；服务 `getTokens` maxLimit 10000；≤1000 单查询（`order(sortBy\|\|'discovered_at', {ascending: sortOrder==='asc'})` + range）；>1000 时按 1000/页并发 8 拉取；sortBy/sortOrder 来自 options（路由**不透传** sortBy/sortOrder，恒 discovered_at desc）（`web-server.js:2367-2383`；`ExperimentDataService.js:884-940,1060-1108`） | 回测实验 `_getTargetExperimentIdForTokens` 重定向源实验（1028-1058）；light 列 8 个（1067） |
| `/api/experiment/:id/cheat-detections` | `select` 固定列（2196）；`eq('source_experiment_id', id)`；order `analyzed_at desc`；`limit(10000)`；可选 `tokenAddress` eq（2199-2202） | 不翻页；映射 digest 键（2205-2232） |
| `/api/experiment/:id/portfolio` | `limit=parseInt(query.limit)\|\|1000`；order `snapshot_time asc`；`.limit(limit)`；表不存在（`42P01`）返回 `{success:true,snapshots:[],count:0}`（`ExperimentDataService.js:544-580`） | 失败 catch 返回 `{success:false,error,snapshots:[],count:0}` 但路由 `res.json(result)` → **HTTP 200**（`web-server.js:2336-2348`） |
| `/api/ticks` | 必填 `tokenAddress`（缺失 400 `缺少必需参数: tokenAddress`）；固定过滤 `price_outlier=false` + `price_usd IS NOT NULL`；`from` gte、`to` lte、`tradeType` eq；order `block_time asc`；`withinSeconds>0` 先查首 tick（同口径、升序 limit 1）取 `block_time + winSec*1000` 作上界（2817-2831）；`pageLimit=min(parseInt(limit)\|\|1000,5000)`；`pageOffset=parseInt(offset)\|\|0`；`count exact`（`web-server.js:2792-2850`） | 响应 `{success:true,data,pagination:{total,limit,offset}}`；firstTick 查询失败未检查 error（若出错 data undefined 静默跳过 withinSeconds 上界）；`range` 使用 pageLimit |
| `/api/tokens/holder-series` / `price-series` | 必填 `tokenAddress`（400 `缺少必需参数: tokenAddress`）；PAGE=5000；`count exact`；循环 `range(offset, offset+PAGE-1)`，`offset += page.length`，固定顺序（N4 修正）：push → `offset += page.length` → `total = Number.isFinite(count)?count:null` → `if (!page.length \|\| (total!==null && rows.length>=total)) break` → `if (rows.length > MAX_ROWS) return 400`（3036-3138；**护栏只在已拉 >500000 且尚未达 total/未完页时触发**；边界 fixture 见 §3.9） | holder 无价格过滤、选 8 列、order block_time asc；price 选 `block_time,price_usd` + price_outlier=false + price_usd not null |
| `/api/trader/:address/trades`（内联） | PAGE=1000；MAX_ROWS=10000；循环 `.eq('trader_address', address).eq('price_outlier',false).order('block_time',desc).range(...)`；`all.length>=MAX_ROWS` → `truncated=true`；`data.length<PAGE` 停；`all.slice(0,MAX_ROWS)`；symbol/platform 200 批 `.in` **`Promise.all` 全批并发（无并发上限；N5 修正，勿按 8 并发实现/录制）**；`tokenClassifications` 走 `PositionAnalysisService.getTokenProfileByAddresses`；experiments 200 批**串行 for 循环**（`web-server.js:3201-3294`） | 错误 `500 {success:false,error:error.message}`；service 版见 §8.6（OQ-5 默认闭合：内联基线口径） |
| `/api/wallets/address/:address` 顺序 | 必须在 `DELETE /api/wallets/:id` 之前定义（1431 注释） | 否则 `address` 被 `:id` 吞 |

### 3.8 DB / 服务层边界与查询纪律（所有切片共用）

- **service key**：`ExperimentDataService.supabase = dbManager.getClient()`（`ExperimentDataService.js:29`）；`ExperimentFactory.supabase` 同；`ExecutorService/CaseCollectionService/StrategyLibraryService/ManualTrades` 全部 `dbManager.getClient()`；`TokenHolderDataService/WalletDataService/WalletAnalysisDataService` 同。`/api/experiment/:id/cheat-detections` 注释明示 service key 红线（2193）。`/api/supabase-config` 是唯一 anon 暴露点。
- **PostgREST 限制与既有坑（Rust repo 层须内建，而不是各 route 重写）**：
  1. 单次响应上限 `max-rows=1000`：`.limit(>1000)` 静默截断 → 大结果必须 keyset/offset 循环，且用 `count exact` 对账（`CaseCollectionService.list` 190-218、`holder-series` 3050-3051、`BacktestEngine` 同款）。
  2. `.in()` 列表进 GET URL：地址批上限按场景 50（`TAG_ADDR_BATCH=50`，CaseCollectionService 39）/100（signalIds：`getSignalPointTypesBySignalIds` 100 批）/200（`ExperimentDataService` symbol/metadata/experiments 批 956/1157/3236）。超 8KB URL 或 `UND_ERR_HEADERS_OVERFLOW` 是事故来源（955/1157 注释）。
  3. `wss_events` 禁 `ORDER BY`（同表过滤+排序 8.2s statement timeout）→ 必须 `count exact + 无序 limit 对账`，超限用时间窗二分（`ExperimentHourlyStatsService.js:19-29, 428-474`；`CaseCollectionService.js:342-353, 686-716`）。`wss_price_ticks` 按 token 等值 keyset `order('id')` 是唯一允许的 `ORDER BY id` 形状（`CaseCollectionService.js:717-763`）。
  4. `platform` 过滤用单值 `.eq` 循环，不用 `.in` 多值（见 `ExperimentHourlyStatsService.js:23-28`；红线⑤）。W4/W7 的 `gang` 仅历史只读兼容（§1.2.1）。
  5. `experiments` 表**没有 `name` 列**（列名 `experiment_name`，`docs/database.sql:108-122`）；手动路由注释记录 2026-10-22 事故（manual-trades.routes.js:96-100）；`TokenHolderDataService.js:70` 仍用 `select('id, name')` 的潜在 bug（OQ-6 闭合：复刻吞错回落 substring 8 位）。
  6. 失败方向：路由层多数 catch 转 500；**服务层很多方法自己 catch 并返回空/降级**（`getWallets→[]`、`getTrades→[]`、`getSignals→[]`、`getTokens→[]`、`getTokenProfilesByAddresses→Map()`/`getTokenProfileByAddresses→{}`、`getTokenMetadataByAddresses→[]`（B2：含 profile 合并失败亦 →[]，路由仍 200 `{success:true,data:[]}`）、`getTokensWithSignals→{success:false,...}`、`getPortfolioSnapshots→{success:false}`、`updateTokenStatus` 不判受影响行数 → 0 行仍 true（N15）等）——Rust 必须按每个方法逐字复刻，不得统一改为 throw。
  7. `ExperimentDataService._mapLimit` 并发 8 保序（41-57）。
  8. `ExperimentFactory.load` 仅 `PGRST116` 返回 null，其它查询错上抛（`ExperimentFactory.js:60-82`）；`list/listPage/getStats` 的行为差异见 §4.1。
- **`dbManager` 超时** 72s（`dbManager.js:9,30-45`）会触发 `AbortError` → 被包装 `请求超时（超过 72 秒）`（若到达上层）。Rust HTTP client 须提供同等超时语义（可配置，默认 72s）。

### 3.9 W1 对拍 fixture 需求（零 DB）

- `fixtures/web/w1/static_headers.json`：对 `/static/css/style.css`、`/static/js/sell_debounce.js`、`/static/bsc-logo.png`、`/static/missing.js`、`/static/../web-server.js` 录制 JS 基线的 status/关键响应头（Content-Type、Cache-Control、Pragma、Expires、Content-Length）与 body sha256。
- `fixtures/web/w1/pages.json`：32 个模板路由 → `{status, content_type, body_sha256}`：**27 个现役/U 保留页（W 页 26 + `/token-detail`）+ 5 个 X 页（`experiment_narrative`/`narrative-analyzer`/`narrative-tasks`/`news-monitor`/`news-accounts`）预期 404**；模板字节 sha256（`git show 093732b3:src/web/templates/<f>`）。
- `fixtures/web/w1/auth.json`：`API_TOKEN` 未设（无鉴权）与设 `T` 的矩阵：无 token 的 `/api/x`（401 JSON）、`/api`（401 `text/html; charset=utf-8`）、页面（401 `text/html; charset=utf-8`）、`/static/x.js`（200）、`?token=`（空串不匹配→401）、`?token=T`（200 + `Set-Cookie` 属性）、cookie 命中、错 token、`?token=T&token=T`（数组不等→401）。
- `fixtures/web/w1/cors.json`：`Origin` ∈ {`http://localhost:3000`, 允许串, 不在列表, 缺失}，`OPTIONS` 预检（含不命中 origin 仍 204、仅命中时 ACAO/ACAC、恒 `Vary: Origin`）。
- `fixtures/web/w1/body_errors.json`：`application/json` 非法 JSON、超 50MB（可用较小 `limit` 单测配置）、urlencoded 嵌套、无 Content-Type；记录 JS 错误中间件实际 status/body（预期 500 与 body-parser message 文案）。
- `fixtures/web/w1/health_api.json`：`/`（302+Location）、`/health`（timestamp 可注入占位）、`/api`（全量对象）、`/api/supabase-config`（env 有/无：无 env 时 **`supabaseUrl`/`supabaseAnonKey` 键缺失**，不是 null）。
- `fixtures/web/w1/not_found.json`：未知路径/方法 → 404；`/api/narrative/list`（X 不实现）→ 404 契约。
- **边界 fixture（N4）**：`fixtures/web/w6/series_guard_order.json`：①`total=900000`、每页 5000 满页 → 500000 时不越线继续，下一轮 505000 > 500000 且 < total → 400 `token ticks 行数超护栏 500000（已拉 505000），拒绝重建`；②`total=500001`、第二页 1 行 → 先 break → 200（不报错）；③`count=null` 且满页循环 → 越线报错；④空页 → break。

**W1 fixture 完整样例（N11；schema 固定 `web-case/v1`）**：

```json
{
  "schema": "web-case/v1",
  "id": "w1-health-api-001",
  "slice": "w1",
  "description": "/health 200 + 冻结时钟 ISO；/api/supabase-config 缺 env 时键省略",
  "cases": [
    {
      "id": "w1-health-200",
      "request": { "method": "GET", "path": "/health", "headers": {}, "query": {}, "body": null },
      "env": { "API_TOKEN": null, "ALLOWED_ORIGINS": null },
      "clock": { "now_ms": 1798156800000 },
      "fake_db": { "state": {}, "errors": {}, "calls": [] },
      "expect": {
        "status": 200,
        "headers_subset": { "content-type": "application/json; charset=utf-8" },
        "json": { "status": "ok", "timestamp": "2026-12-25T00:00:00.000Z", "service": "richer-js" },
        "db_calls": []
      }
    },
    {
      "id": "w1-supabase-config-missing-env",
      "request": { "method": "GET", "path": "/api/supabase-config", "headers": {}, "query": {}, "body": null },
      "env": { "API_TOKEN": null, "SUPABASE_URL": null, "SUPABASE_ANON_KEY": null },
      "clock": { "now_ms": 1798156800000 },
      "fake_db": { "state": {}, "errors": {}, "calls": [] },
      "expect": {
        "status": 200,
        "headers_subset": { "content-type": "application/json; charset=utf-8" },
        "json": {},
        "json_absent_keys": ["supabaseUrl", "supabaseAnonKey"],
        "db_calls": []
      }
    }
  ]
}
```

- **missing/null/标记形状对象**：`expect.json` 中键缺失 = `json_absent_keys`；显式 `null` 写 `"key": null`；**对拍器按普通 JSON 逐值比较期望（不按 `$jsUndefined` 丢弃任何键、不做标记解码）**——`{"$jsUndefined":true}` / `{"$jsNonFiniteNumber":"Infinity"}` 形状的用户对象在期望与响应中均按普通对象逐位保留（B5 标记隔离）；对象键序无关、数组顺序敏感；时间/随机值用 `clock.now_ms` 冻结，`Set-Cookie` 的 `Expires` 用同一时钟；错误响应头（401 send 的 `text/html; charset=utf-8`、`Set-Cookie` 属性顺序、静态头）逐字录在 `headers_subset`（属性值大小写/顺序敏感，`JSON.stringify` 后的 `set-cookie` 数组按 Node 实际顺序）。
- **fake DB 约定与调用日志**（N11）：`fake_db.state = { "<table>": [rows...] }`；`fake_db.errors = { "<table>.<op>": {message,code,details} }`（按序匹配）；`fake_db.calls` 每项 `{ "table": "...", "op": "select|insert|update|upsert|delete|count_head", "columns": "...", "filters": [["eq","experiment_id","x"],["in","id",[...]],["gt","id",0],["order","created_at","desc"]], "range": [0,999], "limit": 1000, "single": "single|maybeSingle|null", "body": {...}|null }`（列/过滤/排序/range 顺序敏感；`head:true count exact` 记 `op:"count_head"`）。JS 录制器与 Rust 对拍器共用此 schema；对拍比较 `expect.json` + `expect.db_calls` 前缀完全相等（含调用顺序与次数；错误分支亦断言未发出多余调用）。
- **录制器 / 对拍器入口（N11）**：JS 录制器建议 `scripts/rust-parity/record-web-fixtures.cjs`（不在本次任务创建/修改代码，由 W1 实现切片落地）：`NODE_OPTIONS` 零 DB 零网络，启动前注入 `dbManager.getClient()` 内存 fake、`global.fetch` stub、`process.env` 注入、冻结 `Date`（用 `libfaketime` 等价或进程内 `Clock` 注入；W1 需给 `server.js` 加测试可注入 Clock 工厂）；通过 ephemeral `127.0.0.1:0` 起 Express 发 HTTP 请求写 JSON 到 `rust/fixtures/web/<slice>/`。Rust 侧 `cargo test -p richer-web --test parity` 读取同一 fixture 目录逐 case 断言（`web_case_v1` 结构体）。测试命令：`cargo test -p richer-web`（全量）、`cargo test -p richer-web --test parity -- w1`（切片过滤）。
- **真实 DOM 冒烟指向 Rust 的明确步骤（N11；改前端/静态必跑清单）**：
  1. 零 DB 纯 eval 类（Node 内 stub `global.fetch`，直接读/eval `<repo>/src/web/static/js/*.js`，零 HTTP 服务）：`node scripts/tmp-signals-five-layer-smoke.cjs`、`node scripts/tmp-signals-sell-gate-smoke.cjs` → 验收条件 = W1 静态/模板 byte sha256 fixture 全过 + 上述脚本全绿。
  2. 需本地 web 实例+真实 API 的 Chrome/CDP 类：`node scripts/tmp-signals-trade-focus-smoke.cjs [baseUrl=http://localhost:3010] [expId] [tokenAddress]`、`node scripts/tmp-signals-window-ticks-smoke.cjs [baseUrl] [expId]`、`node scripts/tmp-signals-leg-lookup-realdom.cjs [baseUrl] [expId] [tokenAddress]`（均启动本机 Chrome headless+CDP，真实 `fetch` 目标 baseUrl 的页面与 `/api/*`；需可用的本地 web 实例、实验/代币数据与索引；非纯 eval/零 HTTP）。指向 Rust：先凭证 W1 `pages.json`/`static_headers.json` 字节 sha256 与 Rust `GET /static/*`、页面路由逐字节一致；再对 Rust 实例 `WEB_PORT=<port>` 运行原脚本（数据用独立测试实验/fixture，禁重查询 182 生产库；脚本过程文件不提交）。
  3. 自包含 Chrome+stub API 类：`node scripts/tmp-famous-group-tooltip-realdom.cjs`（本机 Chrome headless+CDP，页面内 fetch 桩拦截 `/api/*`，自带仅服务模板与 `/static` 的本地 http server；不连库/不占 3010/不起 web-server 进程；需 Chrome 且能访问模板 CDN）。指向 Rust：仅将脚本内临时 server 的模板/静态响应转发至 Rust `WEB_PORT=<port>`（`/api/*` 仍页面内 stub），断言同原脚本。
  **W1 必跑子集**：`cargo test -p richer-web --test parity -- w1` + 零 DB 纯 eval 2 脚本必过；famous realdom 在有机 Chrome 环境必过；trade-focus/window-ticks/leg-lookup 在有可用测试实验+Chrome 环境必过（无 Chrome/数据则显式跳过并记录原因，不得冒充通过）；`node test/_test_famous_behavior_tooltip.cjs`、`node test/_test_signals_leg_lookup.cjs`、`node test/_test_sell_debounce_leg_config.cjs`、`node test/_test_factor_gate_categories.cjs`（静态资产契约）。

### 3.10 W1 测试映射与 Rust 建议

- 既有 JS 测试：无专门 W1 单测（HTML/静态/鉴权/404 无 Node 测试）；已有真实 DOM 冒烟脚本（`scripts/tmp-signals-five-layer-smoke.cjs`、`tmp-signals-sell-gate-smoke.cjs`、`tmp-signals-trade-focus-smoke.cjs`、`tmp-signals-window-ticks-smoke.cjs`、`tmp-signals-leg-lookup-realdom.cjs`、`tmp-famous-group-tooltip-realdom.cjs`）依赖静态/js 路径；Rust 验收执行步骤与必过子集见 §3.9 末条。
- 新增 Rust 单测建议（`richer-web::tests` / `tests/*`）：
  - `web::server::static_headers_fixture`、`web::server::pages_sha256_fixture`、`web::server::auth_cookie_matrix`、`web::server::cors_matrix`、`web::server::body_error_500`、`web::server::health_root_api`、`web::server::not_found_contract`。
- 模块建议（`richer-web`）：
  ```text
  web/
    lib.rs / app.rs          // 组装 axum Router / tower layers（CORS、body limit、cookie、auth、static、logger）
    config.rs                // WebEnv 解析（env/config/.env，端口/origins/token/supabase/ave）
    middleware/{cors.rs,auth.rs,logging.rs,error.rs}
    static_files.rs          // 静态目录服务 + no-store .js 头 + 穿越防护
    pages.rs                 // sendFile 映射表（模板→slice）
    error.rs                 // ApiError {status, message}、404/500 兜底
    routes/{w1..w8}.rs       // 后续切片（见 §13）
    services/...             // 各 service port（trait + PostgREST adapter）
  ```
  依赖：`richer-core`（Clock/jsnum/JSON 值语义按需）、`richer-config`（.env/default.json 读取）、`richer-supabase`（PostgREST 传输/分页纯逻辑；M0 仅纯逻辑，M6 需扩展 HTTP adapter）、生产 adapter 允许 `axum`/`tower-http`（M5 O-15 已批，精确版本在切片报告列出）；纯逻辑模块不直连网络（db 通过 trait/fake 注入）。

---

## 4. W2 · 实验管理与实验数据读（43 路由）

### 4.1 实体与仓储（`ExperimentFactory.js` + `entities/*`）

- `Experiment`（`entities/Experiment.js`）：
  - 字段：`id, experimentName, experimentDescription, status(默认 'initializing'), config, stats(默认 null), tradingMode, strategyType(默认 'fourmeme_earlyreturn'), blockchain(默认 'bsc'), klineType(默认 '1m'), startedAt(默认 new Date()), stoppedAt(默认 undefined), createdAt(默认 new Date()), updatedAt(默认 createdAt)`（21-45）。
  - `toDatabaseFormat()`（54-74）：snake_case；`started_at/stopped_at/created_at/updated_at` 为 ISO 或 null。
  - `fromDatabaseFormat(dbRow)`（81-101）：`startedAt/stoppedAt` 可为 null，否则 `new Date(...)`；`createdAt` 必为 Date；`updatedAt` 回落 `created_at`。
  - `validate()`（205-236）：`experimentName/tradingMode/strategyType/blockchain/klineType` 必填；`tradingMode ∈ {virtual, live, backtest}`；`status ∈ {initializing, running, completed, failed, stopped}`；`klineType ∈ {1m,5m,15m,30m,1h,4h,1d}`；错误合并 `实验数据验证失败: ${errors.join(', ')}`（`ExperimentFactory.js:39`）。
  - `toJSON()`（243-274）：先深拷贝 `config`（`JSON.parse(JSON.stringify())`）；若 `safeConfig.wallet.privateKey` 存在 → **删除 `privateKey` 并设 `wallet.hasPrivateKey = true`**（脱敏红线）；输出 `{id, experimentName, experimentDescription, status, config, stats, tradingMode, strategyType, blockchain, klineType, startedAt, stoppedAt, createdAt, duration, isRunning, isCompleted}`。Date 值由 `res.json` 转 ISO。`duration = (stoppedAt||now) - startedAt` 毫秒（`getDuration` 176-181）。
- `ExperimentFactory`（`ExperimentFactory.js`）：
  - 构造 `this.supabase = dbManager.getClient()`（17-19）；`getInstance()` 单例（407-413）。
  - `fromConfig(config, tradingMode)`（`Experiment.js:98-109`）：`experimentName = config.name || \`${tradingMode.charAt(0).toUpperCase() + tradingMode.slice(1)} Trading Experiment\``（**tradingMode 为 undefined/null 且未给 experiment_name 时先在此抛 TypeError** `Cannot read properties of undefined (reading 'charAt')`，非 validate 文案；tradingMode 为非字符串数字 → `charAt is not a function`）；`experimentDescription = config.description || \`Fourmeme ${tradingMode} trading experiment\``；`strategyType:'fourmeme_earlyreturn'`、`blockchain: config.blockchain||'bsc'`、`klineType: config.kline_type||'1m'`。
  - `createFromConfig(config, tradingMode)`（27-55）**顺序（B1 修正）**：`Experiment.fromConfig()` → `validate()`（失败 throw `实验数据验证失败: ${errors.join(', ')}`）→ **`await this.save(experiment)` 且不检查返回值** → 返回 experiment。**构造期字段（`Experiment.js:21-45`）**：`id=uuidv4()`、`status='initializing'`、`stats=null`（`|| null`）、`startedAt = experimentData.startedAt || new Date()`（**fromConfig 未传 → 构造时就取 now，不是 null**）、`stoppedAt=undefined`、`createdAt=now`、`updatedAt=createdAt`。`save()`（84-123）对任意 DB 错误 catch 只 `console.error('❌ 保存实验失败:', error.message)` 并 `return false`（**不 throw**）；upsert `{onConflict:'id', ignoreDuplicates:false}` `.select().single()`；成功且返回行 `data` 时回写：`experiment.createdAt = new Date(data.created_at)`；`experiment.startedAt = new Date(data.started_at)`（若 DB 行 `started_at` 为 null 则 `new Date(null)`=1970-01-01T00:00:00.000Z quirk；正常插入行 started_at=发出的 ISO）；仅 `data.stopped_at` 真值时回写 `stoppedAt`（否则保持构造值 undefined）。save 失败被忽略 → 路由仍 200 `{success:true,data:experiment.toJSON()}`（时间戳保持构造期值：`startedAt`/`createdAt`=now(Clock)、`stoppedAt` 为 undefined→JSON 省略该键）。
  - `load(id)`（60-82）：`.single()`；`PGRST116` → null；其它 DB 错 throw。
  - `updateStatus(id, status, additionalData={})`（125-179）：`status==='running'` → 设 `started_at=nowISO`、`stopped_at=null`；`status ∈ {completed,failed,stopped}` → 设 `stopped_at=nowISO`（合并 additionalData 后再次强制覆盖 status 与 stopped_at）；DB 错 catch 返回 false（**不 throw**）；返回 true。
  - `list(filters)`（181-225）：order `created_at desc, id asc`（稳定 tie-breaker，注释 186-189）；支持 status/tradingMode/blockchain/limit/offset；错误 catch 返回 `[]`。
  - `listPage(filters)`（227-272）：同排序 + `count exact` + range；`virtualExpId` 过滤：id 必须 `/^[A-Za-z0-9_-]+$/` 否则 throw `非法的 virtualExpId 参数`；`or(\`id.eq.${targetId},and(trading_mode.eq.backtest,config->backtest->>sourceExperimentId.eq.${targetId})\`)`；返回 `{experiments,total}`，DB 错 throw。
  - `delete(id)`（274-295）：`from('experiments').delete().eq('id',id)`；DB 错 catch 返回 false；不检查是否不存在（0 行无错 → true）。**Rust 仅在 §4.2.7 fail-closed 归属检查全零（且非 running）后才调用此语义；绝不级联删有数据实验（DIV-M6-001/OQ-9 CLOSED）**。
  - `getStats()`（297-341）：选全表 `status, trading_mode, blockchain, created_at`（**无 order**），返回 `{total, by_status, by_mode, by_blockchain, recent: experiments.slice(-10)}`；错误 catch 返回空结构。
  - `updateConfig(id, config, options)`（343-392）：`exists(id)` 先检（any error → false）；`updateData = {config, updated_at:nowISO, [experiment_name], [experiment_description]}`（**注意 `PUT /api/experiment/:id` 传 `config=null` 会把 `config` 置 null！** 见 §4.2 quirk）；不存在返回 `{success:false,error:'实验不存在'}`；DB 错 catch 返回 `{success:false,error}`。
- `TradeSignal`（`entities/TradeSignal.js`）`fromDatabaseFormat`（80-99）与 `toJSON`（246-266）：输出 `{id, experiment_id, token_address, token_symbol, chain, signal_type, action, confidence, reason, metadata, executed, execution_reason: metadata?.execution_reason||null, execution_status: metadata?.execution_status||null, executed_at: metadata?.executed_at||null, created_at:<Date>, timestamp:<Date>}`；`metadata` 缺省 `{}`（`fromDatabaseFormat` 91）。`created_at` 来自 DB 原始行（已转 Date）。
- `Trade`（`entities/Trade.js`）构造属性（26-77）含 `tradeDirection, tradeStatus, success, isVirtualTrade, input/output..., errorMessage, txHash, gasUsed, gasPrice, metadata, createdAt, executedAt`——**没有 `direction`，也没有 `tradeType` 属性**；`fromDatabaseFormat`（108-132）**只映射 19 个键**：`id, experimentId, signalId, tokenAddress, tokenSymbol, tokenId, chain, tradeDirection, tradeStatus, inputCurrency, outputCurrency, inputAmount, outputAmount, unitPrice, success, isVirtualTrade, createdAt, executedAt, metadata` —— **丢弃 DB 列 `error_message`、`tx_hash`、`gas_used`、`gas_price`（B3 修正；缺失 ≠ null）**；`toJSON`（349-378）虽列出 `error_message/tx_hash/gas_used/gas_price` 四键，但 DB 读取路径值恒 `undefined` → `JSON.stringify` **直接省略这四键**（`/api/experiment/:id/trades` 每条 JSON 不含这四键，**不是 null**）。`toJSON` 输出键序 `{id, experiment_id, signal_id, token_address, token_symbol, token_id, chain, trade_direction, trade_status, status, direction, input_currency, output_currency, input_amount, output_amount, unit_price, success, is_virtual_trade, error_message?, tx_hash?, gas_used?, gas_price?, metadata, created_at, executed_at, timestamp}`；`metadata` 缺省 `{}`；`executed_at` 可 null；`status`/`direction` 为 `toJSON` 兼容旧前端别名（取 `tradeStatus`/`tradeDirection`）。**Rust DTO 对四键用「Option 且 None 时跳过序列化」语义（省略≠null）**；Web 读路径恒经 `fromDatabaseFormat`（`getTrades` 106-107）→ 恒不含四键。**`direction`/`tradeType` 属性在实体上不存在** → 服务内部读 `trade.direction`/`trade.tradeType` 恒 undefined（见 §4.2.16/§4.2.21/OQ-13）。

### 4.2 路由逐项契约

#### 4.2.1 `GET /api/experiments`（545-571）
- 输入 query：`limit`（默认 50，钳 [1,500]）、`offset`（默认 0，≥0）、`status`、`mode` 或 `tradingMode`、`blockchain`、`virtualExpId`（非安全字符 → throw → 500 `非法的 virtualExpId 参数`）。
- 输出：`{success:true, data: exp.toJSON() 数组, count, total, limit, offset}`。`total` 来自 `count exact`。
- 错误：任意 throw → `500 {success:false,error:error.message}`。

#### 4.2.2 `GET /api/experiment/:id`（637-651）
- `experimentFactory.load(id)`；null → `404 {success:false,error:'实验不存在'}`；成功 `{success:true,data:exp.toJSON()}`；其它 throw → 500。

#### 4.2.3 `POST /api/experiments`（654-1117）——**校验链严格顺序（B1/B6/N7/N18 修正）**

输入 body 解构（656-688）：`experiment_name, experiment_description, trading_mode, kline_type, platform, initial_balance, strategy, virtual, backtest, wallet, reserveNative, maxPositionTokens, stopLoss, tpaGate, fourmemeWs, flapWs, gangWs, pointTypes, stallClose, burstCooldown`。**Rust 契约不含 `gangWs`**（B6/OQ-10 CLOSED）：请求体若携带 `gangWs` 直接忽略（不校验、不写 config）；校验循环仅 `['fourmemeWs','flapWs']`。

1. **platform（B6 安全优先，先于一切 DB/策略/CryptoUtils 调用）**：`resolvedPlatform = platform || 'fourmeme'`。
   - `resolvedPlatform === 'gang'` → **400** `{success:false,error:'platform=gang 已停用且不在 Gate 0 迁移范围（可选 fourmeme / flap / both）'}`（不建行、不调 `strategyLibraryService`/`dbManager`/`CryptoUtils`/`validate`/`save`；JS 基线接受 gang 见 §1.2.1 DIV-M6-003 候选）。
   - 其它非 `['fourmeme','flap','both']` → 400 ``不支持的 platform: ${resolvedPlatform}（可选 fourmeme / flap / both）``。
2. `config = {name: experiment_name, description: experiment_description, blockchain:'bsc', platform: resolvedPlatform, kline_type: kline_type || '1m'}`（699-705）。
3. **trading_mode 分支**（JS 以 `===` 判断；`trading_mode` 缺失/非法落 else）：
   - `virtual`（708-712）：`config.virtual = { initialBalance: virtual?.initialBalance || parseFloat(initial_balance) || 100, tradeAmount: strategy?.tradeAmount !== undefined ? parseFloat(strategy.tradeAmount) : 0.1 }`。
   - `backtest`（713-770）：
     - `backtestConfig = { initialBalance: backtest?.initialBalance || parseFloat(initial_balance) || 100 }`。
     - 三通道优先级（truthy 判断）：`if (backtest?.sourceExperimentId)` → 仅透传 `backtestConfig.sourceExperimentId = backtest.sourceExperimentId`（**不强制 platform=both**、不写 start/end）；`else if (backtest?.caseCollectionId)` → 调 `caseCollectionService.getDetail(backtest.caseCollectionId)`：抛错 400 ``Case 集合不可用: ${err.message}``；`tokens` 缺失/空（`!caseDetail.tokens || !caseDetail.tokens.length`）→ 400 `Case 集合为空（先在集合页添加代币）`；`allowPartialCaseSync !== true && notSynced.length` → 400 ``Case 集合含 ${n} 个未同步成员（${sample}${n>5?' …':''}）——回测将缺该部分数据；确认接受请显式配 backtest.allowPartialCaseSync=true``（`notSynced = tokens.filter(t=>t.sync_state!=='synced')`；sample=前 5 个 `token_address` 以 `', '` 连接；严格 `=== true` 豁免）；透传 `caseCollectionId`；`ignoreLaunchPriceBnb === true` 才写；**startTime/endTime（N7）**：`caseStartMs = backtest?.startTime ? new Date(backtest.startTime).getTime() : null`、`caseEndMs` 同；仅 `Number.isFinite(ms)` 才写 ISO（非法日期字符串/缺失被静默忽略，不报错不写入）；`backtestConfig.startTime && backtestConfig.endTime && caseStartMs >= caseEndMs` → 400 `backtest.startTime 必须早于 endTime`；**强制 `config.platform='both'`**（757）；`else` 时间范围通道：`startMs = backtest?.startTime ? new Date(...).getTime() : NaN`、`endMs` 同；`!Number.isFinite(startMs) || !Number.isFinite(endMs)` → 400 `回测实验缺少数据时间范围（backtest.startTime / backtest.endTime 二者必填）`（`0`/空串/非法日期均落此）；`startMs >= endMs` → 400 `backtest.startTime 必须早于 endTime`；写 `backtestConfig.startTime/endTime = ISO`；三通道最后 `config.backtest = backtestConfig`（含 sourceExperimentId 分支）。
   - `live`（771-849）：
     - 钱包三源（**删除 gang BAW 第四源**，779-827）：
       ① `wallet?.executorId`：`dbManager.getClient().from('executors').select('name, address, blockchain, reserve_native').eq('id', executorId).single()`；`execError || !executor` → 400 ``执行器不存在: ${executorId}``；`executor.blockchain !== 'bsc'` → 400 ``执行器区块链不符: ${executor.blockchain}（BSC-only）``；`wallet.address && wallet.address.toLowerCase() !== executor.address.toLowerCase()` → 400 ``执行器地址不匹配: 表 ${executor.address} ≠ 提交 ${wallet.address}``；写 `config.wallet = {executorId, address: executor.address}`（不落密文）。
       ② `wallet?.reuseExperimentId`：`experimentFactory.load(reuseExperimentId)`（load DB 非 PGRST116 错 → 路由 catch 500）；`!sourceWallet?.privateKey || !sourceWallet?.address` → 400 ``源实验 ${id} 无钱包配置，无法复用``；`wallet.address && lower 不等` → 400 ``复用钱包地址不匹配：源实验 ${sourceWallet.address} ≠ 提交 ${wallet.address}``；密文直接拷贝 `{address, privateKey}`。
       ③ `wallet && wallet.privateKey`：`new CryptoUtils().encrypt(privateKey)`（OQ-16：缺 `ENCRYPTION_KEY` 按 M5 安全契约 fail-fast → 500 明确文案，不生成临时 key）→ `config.wallet = {address: wallet.address, privateKey:<cipher>}`（**地址不校验**）。
       ④ 否则 → 400 `实盘交易需要选择执行器（或提供钱包私钥/复用历史钱包）`（**无 BAW/`gang 实盘需要 BAW 钱包地址…` 文案**；address-only 的 fourmeme/flap 也落此）。
     - live 参数（829-849）：`liveSectionName = ({flap:'flapWs'})[resolvedPlatform] || 'fourmemeWs'`；`liveDefaults = require('../config/default.json')[liveSectionName]?.live || {}`；`liveParams = { reserveNative: reserveNative !== undefined ? parseFloat(reserveNative) : (liveDefaults.reserveNative ?? 0.01), slippageTolerance: strategy?.live?.slippageTolerance ?? liveDefaults.slippageTolerance ?? 20, maxGasPrice: strategy?.live?.maxGasPrice ?? liveDefaults.maxGasPrice ?? 10, maxPositionTokens: maxPositionTokens !== undefined ? (parseInt(maxPositionTokens, 10) || 0) : 0 }`；`config[liveSectionName].live = liveParams`（`flap`→flapWs、其余→fourmemeWs；**无 gangWs 分支**）。
   - 其它/缺失（850-856）：`config.virtual = { initialBalance: parseFloat(initial_balance) || 100, tradeAmount: strategy?.tradeAmount !== undefined ? parseFloat(strategy.tradeAmount) : 0.1 }`（该分支不读 `virtual` 对象）。**不校验 trading_mode**；在 `Experiment.fromConfig` 处触发 TypeError 或 validate 失败 → 500（见第 8 步）。
4. **拒收**：`stallClose !== undefined || burstCooldown !== undefined` → 400 `stallClose/burstCooldown 已归策略包（T202 策略库二期：断流卖出=包内 stall 卖腿〔T233〕，冷盘卖出=definition burstCooldown），实验层不再接受这两段`（861-866）。
5. **高级段**（876-887）：`advancedSections = { stopLoss, tpaGate, fourmemeWs, flapWs }`（**无 gangWs**）；值为 `undefined/null` 跳过；非 plain object（`typeof!=='object'||Array.isArray`）→ 400 ``${key} 段形状非法（须为对象）``；ws 段合并 `config[key] = { ...val, ...(config[key] || {}) }`（**已存在的 live 段优先**）；其它直接赋值。
6. **`fourmemeWs/flapWs` 嵌套校验**（899-1018；**循环仅 `['fourmemeWs','flapWs']`**，B6）：
   - `narrativeRetry`（901-927，**OQ-2 闭合：保留纯形状校验，不执行叙事**）：段形状非法 400 ``${secKey}.narrativeRetry 段形状非法（须为对象）``；`enabled` 非 bool 400 `...enabled 须为布尔`；`intervalMs` 非整数 [1000,600000] 400 `...intervalMs 须为整数 [1000,600000]（穿透 TTL 毫秒）`；`maxAnalyses` [1,50] 400 `...maxAnalyses 须为整数 [1,50]（含首析的真跑上限）`；`windowSec` [60,7200] 400 `...windowSec 须为整数 [60,7200]（秒；不得低于 worker retryWindowSec——拉黑先于重析翻正=误拉黑且无撤销路径）`；`noCorpusIntervalMs` [1000,600000] 400 `...noCorpusIntervalMs 须为整数 [1000,600000]（零语料臂补轮间隔毫秒）`；`noCorpusMaxAnalyses` [1,50] 400 `...noCorpusMaxAnalyses 须为整数 [1,50]（零语料臂含首析的真跑上限）`。各键仅在 `!== undefined` 时校验（`null` 触发非 bool/int 校验；`enabled:null` → `须为布尔` 400）。
   - `observationSignals`（934-955，**保留校验且不拒建**——ObservationSignalService 属 M5 范围默认关，abstract r5 E8 排除）：段形状非法/`enabled` 非 bool/`maxPerToken` [1,10]/`intervalMs` [5000,3600000]/`marketCapThreshold` [0,1000000] 对应中文 400 文案（948/952 见源码，格式同上；键仅 `!== undefined` 校验）。
   - `cheatCheck`（966-1017）：段须对象否则 400 ``${secKey}.cheatCheck 段形状非法（须为对象）``；`cd.enabled !== undefined`（**含 null**）→ 400 `...enabled 已归策略包 modules.cheatCheck（T202）——实验层不再接受该键`；`cd.actFrontGate !== undefined && cd.actFrontGate !== null`（**空串/0/false 也拒——N18**）→ 400 `...actFrontGate 已归策略包 modules.actFrontGate（T202）——实验层不再接受该段`；`cd.gate !== undefined && cd.gate !== null`：须对象（否则 `...gate 段形状非法（须为对象）`）、`gate.awaitMs` int [1000,120000] 400 `...awaitMs 须为整数 [1000,120000]（买点竞速毫秒）`、`gate.alwaysRecheck` bool 400 `...alwaysRecheck 须为布尔（CD389 每信号重判）`；`sec.buySignalCooldownMs` int [0,3600000] 400 `...（买信号冷却毫秒，0=关）`；`sec.buySignalCooldownTicks` int [0,10000] 400 `...（买信号冷却 tick 增量门，0=关）`；`sec.buySignalMaxPerToken` int [0,100] 400 `...（每 token 买信号发射上限，0=不限）`；`bp = config[secKey].buyPointCheck` 仅当 `bp !== undefined && bp !== null && typeof bp === 'object' && !Array.isArray(bp)` 时：`bp.enabled !== undefined`（含 null）→ 400 `...buyPointCheck.enabled 已归策略包 modules.buyPointCheck（T202）——实验层不再接受该键`；`bp.factorCheck !== undefined && bp.factorCheck !== null && typeof bp.factorCheck === 'object' && bp.factorCheck.enabled !== undefined`（含 null）→ 400 `...buyPointCheck.factorCheck.enabled 已归策略包 modules.factorCheck（T202）——实验层不再接受该键`；非对象 `bp` 不校验。
   - 退役键（`gate.enabled`/`unhealthyReanalyses`/`prefetchCondition`/`reanalyzeCondition`）静默容忍不校验。
7. **策略载荷**（1026-1106；**N7/N18 逐字段条件**）：
   - 携带旧形状 `strategy && (strategy.buyStrategies || strategy.sellStrategies || Array.isArray(strategy.libraryRefs))` → 400 `旧内嵌策略腿形状（buyStrategies/sellStrategies/libraryRefs）已退役（T202 策略库二期）：交易策略请在策略库建/选策略包，创建页提交 strategyId`。
   - 缺 `strategy` 整体（falsy）→ 400 `缺少 strategy 载荷（strategy.strategyId 必填——策略库交易策略包）`。
   - `strategy.strategyId` 须字符串匹配 `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`，否则 400 `strategy.strategyId 必填（策略库交易策略包 id，uuid）`。
   - `strategyLibraryService.getById(strategyId)` 抛错 → 400 ``strategyId 对应策略包不存在或不可读: ${e.message}``；`validatePack(packRow.definition)` 失败 → 400 ``策略包 ${packRow.name} definition 非法: ${errors.join('; ')}``；写 `config.strategyId`。
   - `pointTypes !== undefined && pointTypes !== null`：`validateExperimentPointTypes(pointTypes, definition)` 失败 → 400 ``pointTypes 非法：${errors.join('；')}``；成功 `config.pointTypes = JSON.parse(JSON.stringify(pointTypes))`（深拷贝）；`pointTypes:null` 跳过不写。
   - **逐字段写入条件（truthy / 显式 undefined）**：
     - `if (strategy.tradeAmount)`（truthy：`0`/`''`/`false`/`null` 不写）→ `config.tradeAmount = strategy.tradeAmount`（原值不 parseFloat）。
     - `if (strategy.positionManagement)`：`const _perCard = parseFloat(strategy.positionManagement.perCardBNB)`；`Number.isFinite(_perCard) && _perCard > 0` → `config.positionManagement = { perCardBNB: _perCard }`（number）。
     - `if (strategy.stats)`（truthy）→ `config.strategiesConfig.stats`。
     - `if (strategy.contractRiskCheck)`（truthy）→ `config.strategiesConfig.contractRiskCheck`。
     - `if (strategy.eventRecording !== undefined)`（**仅判 undefined**：`null`/`0`/`''`/`false` 均写入）→ `config.strategiesConfig.eventRecording`。
     - `if (strategy.permanentBlockCondition)`（truthy）→ `config.strategiesConfig.permanentBlockCondition`。
     - `config.strategiesConfig` 在首次写入时初始化为 `{}`。
> **checked ToPrimitive（W2 补记，2026-12-25）**：§4.2.3 所有 JS 强转点（platform 错误模板 `${resolvedPlatform}`、`parseFloat(strategy.tradeAmount / initial_balance / reserveNative / strategy.positionManagement.perCardBNB)`、`parseInt(maxPositionTokens,10)`、`new Date(backtest.startTime/endTime)`、live `executorId` / `reuseExperimentId` / `getDetail(caseCollectionId)` 错误模板、`fromConfig` 描述模板 `${tradingMode}`）按 JS ToPrimitive 语义检查：对象自带不可调用 `toString` → 外层 catch 500 `Cannot convert object to primitive value`，按 JS 调用序在抛错点之前无后续 DB 写（platform / tradeAmount / initial_balance / 时间窗 / legacy 分支先于策略包 select；perCardBNB / fromConfig 在策略包 select 之后）；无自有 `toString` 对象回退 `[object Object]`（如 `{valueOf:1}`）。`1e400` 真值/字符串语义保留（见 §0-3 B5）。

8. **`experimentFactory.createFromConfig(config, trading_mode)`（B1 重写）**：
   - 顺序：`Experiment.fromConfig` → `validate()` → `await save()`（忽略返回值）→ 200 `{success:true,data: experiment.toJSON()}`；路由 catch → 500 `{success:false,error:error.message}`。
   - **分支表（fixture 逐条）**：
     - `trading_mode` 为 `undefined`/`null` 且 `experiment_name` 为 falsy → `fromConfig` 内 `tradingMode.charAt(0)` **TypeError** → **500** `{success:false,error:'Cannot read properties of undefined (reading \'charAt\')'}`（`null` 同：`Cannot read properties of null (reading \'charAt\')`；非字符串数字 → `tradingMode.charAt is not a function`）。**不是** validate 文案。
     - `experiment_name` 已给但 `trading_mode` 缺/非法（如 `'foo'`/`''`/`'virtual '`）：config.name 真值绕过 charAt → `validate()` 失败 → **500** `{success:false,error:'实验数据验证失败: <errors.join(\", \")>'}`；错误按 validate 顺序（`Experiment.js:205-236`）：`experimentName is required`, `tradingMode is required`, `strategyType is required`, `blockchain is required`, `klineType is required`, `tradingMode must be one of: virtual, live, backtest`, `status must be one of: initializing, running, completed, failed, stopped`, `klineType must be one of: 1m, 5m, 15m, 30m, 1h, 4h, 1d`。例：缺 trading_mode → `实验数据验证失败: tradingMode is required, tradingMode must be one of: virtual, live, backtest`；`trading_mode:'foo'` → `实验数据验证失败: tradingMode must be one of: virtual, live, backtest`；`kline_type:'2m'`（有效 trading_mode）→ `实验数据验证失败: klineType must be one of: 1m, 5m, 15m, 30m, 1h, 4h, 1d`。
     - `save()` DB 错（upsert/select 任意 error）：`save` 仅日志并 `return false`，**createFromConfig 不检查 → 路由仍 200 `{success:true,data: experiment.toJSON()}`**（实验未落库！）；此时时间戳为构造期：`startedAt=now(Clock)`、`createdAt=now(Clock)`、`stoppedAt` 键缺失（undefined）、`stats:null`。
     - `save()` 成功：响应 `data` 时间戳来自 DB 回写行：`createdAt = new Date(row.created_at)`（→ISO）、`startedAt = new Date(row.started_at)`（正常行=发出的 `started_at` ISO；**若 fake/DB 行返回 `started_at=null` → `new Date(null)`=`"1970-01-01T00:00:00.000Z"`** quirk）；`stoppedAt` 仅 `row.stopped_at` 真值时回写（否则 undefined→键缺失）；`duration = (stoppedAt || now) - startedAt`（ms，JS 数值）；`isRunning=false`、`isCompleted=false`（status `'initializing'`）；`stats=null`。
   - Upsert DB 载荷 = `Experiment.toDatabaseFormat()`（`Experiment.js:54-74`）：`{id:<uuid>, experiment_name, experiment_description, status:'initializing', config（引用）, stats:null, trading_mode, strategy_type:'fourmeme_earlyreturn', blockchain:'bsc', kline_type, started_at:ISO(now), stopped_at:null, created_at:ISO(now), updated_at:ISO(now)}`（`started_at` 来自构造期 `startedAt=new Date()`）；`upsert(dbData,{onConflict:'id',ignoreDuplicates:false}).select().single()`。
#### 4.2.4 `PUT /api/experiment/:id`（1120-1141）——**含既有事故型 quirk**
- body `{experiment_name, experiment_description}` → `experimentFactory.updateConfig(id, null, {experimentName, experimentDescription})`。`updateConfig`（`ExperimentFactory.js:343-392`，JS 传参顺序注意：路由 1130 调 `updateConfig(id, null, {experimentName, experimentDescription})`）先 `exists(id)`（`any error → false`），不存在 → `{success:false,error:'实验不存在'}`；存在则 `updateData = {config: null, updated_at: nowISO, experiment_name?, experiment_description?}`（**`config` 写 SQL NULL**；`docs/database.sql:113` `config jsonb NOT NULL DEFAULT '{}'` → PostgREST 报 23502 → error 抛 → catch `{success:false,error:error.message}`）；路由成功 `{success:true}`，false → **500** `{success:false,error:result.error}`。**OQ-11 已闭合默认：逐位复刻（`config=null` → 写库失败 → 500；不存在 → 500 `实验不存在`）**；「只改 name/description 不动 config」的修复须 Lead 另裁并登记 DIV。fixture 必须断言 update 载荷 `config:null` 与两条 500 分支。
- 不存在返回 `{success:false,error:'实验不存在'}` → 路由此分支 `500 {success:false,error:result.error}`（1135）——**不是 404**。

#### 4.2.5 `PUT /api/experiment/:id/name`（1144-1175）
- body `{experimentName}`（注意字段名不是 `experiment_name`）；校验：`!experimentName || typeof !== 'string'` → 400 `无效的实验名字`；`trim().length===0` → 400 `实验名字不能为空`；`experimentName.length > 100`（**未 trim 的长度**）→ 400 `实验名字不能超过100个字符`。
- 直接 `experiments.update({experiment_name: trim()}).eq('id',id)`（**不校验实验存在**，不存在也返回 200 `{success:true}`）；DB 错 → 500。

#### 4.2.6 `PUT /api/experiment/:id/status`（1178-1192）
- body `{status}` → `experimentFactory.updateStatus(id, status)`；true → `{success:true}`；false → 500 `{success:false,error:'更新状态失败'}`；catch → 500 `{success:false,error:error.message}`。
- **不校验 status 值域**（DB CHECK 无约束，直接写字符串）——quirk。**不启动/停止任何引擎进程**（§14 OQ-12）。

#### 4.2.7 `DELETE /api/experiment/:id`（1195-1210）——**OQ-9 CLOSED · DIV-M6-001 fail-closed（Lead 批准）**

- **JS 基线对照**：`experimentFactory.delete(id)`（`ExperimentFactory.js:274-295`）直接 `from('experiments').delete().eq('id',id)`，DB FK ON DELETE CASCADE 连带删除所有子表（含 `wss_price_ticks.experiment_id` 竞速归属行）；不存在/0 行无错仍返回 true → 200 `{success:true}`；DB 错 → `delete` 返回 false → 500 `{success:false,error:'删除实验失败'}`；路由异常 500。
- **DIV-M6-001（safety divergence，Lead 批准；由 Lead 登记 `divergence.json`）**：用户红线①「**绝不删有数据的实验行**；误跑/污染实验只停进程 + 置 stopped 留行，是否删除必须由用户决定」。Rust 删除入口**绝不发出有数据实验的 DELETE**，按下列固定顺序 fail-closed：
  1. **归属数据检查（固定表集与顺序；每表一条 `count: exact, head: true` 探针，`.eq('<col>', id)`）**：
     | 序 | 表 | 过滤列 | 来源（FK/归属） |
     |---:|---|---|---|
     | 1 | `strategy_signals` | `experiment_id` | CASCADE 子表（database.sql:215 / cascade 迁移） |
     | 2 | `trades` | `experiment_id` | CASCADE 子表（database.sql:339） |
     | 3 | `experiment_tokens` | `experiment_id` | CASCADE 子表（database.sql:106） |
     | 4 | `portfolio_snapshots` | `experiment_id` | CASCADE 子表（database.sql:188） |
     | 5 | `token_monitoring_pool` | `experiment_id` | 实验归属表（Lead 明列） |
     | 6 | `narrative_analysis_rounds` | `experiment_id` | CASCADE 子表（CLAUDE 关键表） |
     | 7 | `experiment_events` | `experiment_id` | CASCADE 子表（cascade 迁移） |
     | 8 | `token_holders` | `experiment_id` | CASCADE 子表（cascade 迁移） |
     | 9 | `early_participant_trades` | `experiment_id` | CASCADE 子表（cascade 迁移） |
     | 10 | `experiment_time_series_data` | `experiment_id` | 停写历史表（CASCADE 子表） |
     | 11 | `token_position_analyses` | `experiment_id` | CASCADE 子表（create-token-position-analyses.sql:20） |
     | 12 | `manual_trade_requests` | `experiment_id` | 手工交易队列归属表 |
     | 13 | `wss_price_ticks` | `experiment_id` | 历史竞速归属（直连口径新行 experiment_id=NULL，历史行仍可能非 NULL） |
     | 14 | `cheat_detection` | `source_experiment_id` | 反作弊结果归属（无 FK，仍属实验数据） |
     **逐表全查、不短路**（收集全部命中表，顺序固定上表序）；任一探针 DB 错 → **立即 500 `{success:false,error:error.message}`，零 DELETE**。命中任一表（count>0）→ **409** `{success:false,error:'实验存在归属数据（<hit tables 按上表序 ',' 连接>），拒绝删除：绝不删有数据的实验（红线①），请只停进程并置 status=stopped 留行，是否删除须由用户裁定', blockingTables:[<同上数组>]}`；**零 DELETE 调用**。
  2. **running 守卫**：探针全零后 `experimentFactory.load(id)`（若 `PGRST116`→null 视为不存在/空；其它 DB 错 → 500，零 DELETE）；若实验存在且 `status === 'running'` → **409** `{success:false,error:'实验正在运行（status=running），拒绝删除：请先停止进程并置 status=stopped 留行', blockingTables:[]}`（防写竞态；不自动停进程）。`load` 放在探针之后以保持「有数据优先报数据」的确定性文案（若实验不存在则 load=null → 继续删除 0 行）。
  3. **删除**：仅零数据且非 running → 调 `experimentFactory.delete(id)`（语义同 JS：DB delete `.eq('id', id)`；0 行无错仍 true）。true → 200 `{success:true}`；false → 500 `{success:false,error:'删除实验失败'}`；抛错 → 500 `{success:false,error:error.message}`。
- **DB 调用断言（fixture）**：有数据场景断言 `calls` 中**无任何 `table:'experiments', op:'delete'`**，且探针按 1→14 顺序`count_head`；空实验场景断言 14 个 `count_head`（全 0）→ `experiments.select('*').eq('id').single()`（load）→ `experiments.delete().eq('id')` 恰一次；探针报错场景零 DELETE 且 500。探针调用形状：`from(t).select('*',{count:'exact',head:true}).eq(col,id)`（Rust repo 以 `count_head(table, col, id)` 表达）；表不存在错误亦按探针 DB 错 → 500 fail-closed（不吞）。
- **前端影响**：`experiments.html` 删除按钮收到 409 时展示 `error` 文案；不改模板（Rust 不改前端字节）。

#### 4.2.8 `POST /api/experiments/analyze-all`（1231-1326）
- 取 `experimentFactory.list({limit:1000,offset:0})`；逐实验：已有 `stats.tokenCount > 0` → `skipped`（reason `已有统计数据`）；status 非 `stopped/completed` → `skipped`（reason `实验未完成`）；否则 `new ExperimentStatsService().calculateExperimentStats(id)` → 写回 `experiments.stats`；异常计入 `failed`（含 `error.message`）；最终 `{success:true,data:{total,processed,failed,skipped,details:[{id,name,status,reason?|stats|error?}]}}`。`ExperimentStatsService` 计算口径见 backtest spec（`ExperimentStatsService.js` 18-225）。

#### 4.2.9 `PUT /api/experiment/:id/stats`（1329-1354）
- 计算统计数据并写回 `experiments.stats`；成功 `{success:true,data:stats}`；失败 500。`stats` 计算失败本身 catch 返回空结构（`ExperimentStatsService` 读 trades 失败返回 `[]` 等），路由不区分。

#### 4.2.10 `GET /api/stats`（2732-2743）
- `experimentFactory.getStats()` → `{success:true,data:{total,by_status,by_mode,by_blockchain,recent}}`；`recent` 是无 order 查询的 `slice(-10)`（非时间序，quirk）；异常（getStats 内部 catch 返回空）→ 200 空统计。

#### 4.2.11 `DELETE /api/experiments/clear-all`（2746-2764）——**OQ-9 CLOSED · DIV-M6-001 fail-closed**

- **JS 基线**：`experimentFactory.list({limit:1000})`（`list` 内部 catch 报错返回 `[]`；无 order 子句? `list` 按 `created_at desc, id asc` 有 order）→ 遍历每条 `await delete(exp.id)` → **不检查 delete 返回值，`cleared++` 照加**（quirk）→ 200 `{success:true,message:\`已清空 ${cleared} 个实验\`}`；循环异常 catch 500 `{success:false,error:error.message}`。只处理前 1000 条。
- **Rust fail-closed（同 DIV-M6-001）**：
  1. `experiments` 列表：`list({limit:1000, offset:0})`（同 JS 排序 `created_at desc, id asc`；list 错误吞成 `[]` → 后续无删除，返回 200 `已清空 0 个实验`，与 JS 同）。
  2. 对列表内**每个**实验按 §4.2.7 的 1→14 表序做归属探针（探针 DB 错 → 500 零 DELETE）；并 `load` 状态检查。**任一实验有任一归属数据 或 `status==='running'` → 整个请求 409 拒绝、零 DELETE**：`{success:false,error:'存在有数据的实验（<命中实验数> 个），拒绝整体清空：绝不删有数据的实验（红线①）；请只停进程并置 status=stopped 留行，是否删除须由用户裁定', blockingTables:[...命中的表名并集按表序], blockingExperimentIds:[<按列表序>]}`。
  3. 仅当列表内全部实验为空且非 running：按列表序逐个 `delete(id)`；若某次 delete 返回 false → 中止并 **500** `{success:false,error:'清空数据失败：删除实验 <id> 失败', cleared:<已完成数>}`（**不照 JS 虚增 cleared**）；全部成功 → 200 `{success:true,message:\`已清空 ${cleared} 个实验\`}`（`cleared`=实际删除条数）。
- **fixture 断言**：任一实验有数据 → 409 且零 `experiments.delete`；含 running 空实验 → 409 零删；全部空 → 每个实验 14 个 `count_head` + load + 一次 delete（调用序逐条断言）；首条 delete 失败 → 500 且中止后续。
#### 4.2.12 `GET /api/experiment/:id/signals`（2133-2150）与 `.../trades`（2255-2271）
- signals：options `{action, signalType, excludeSignalType, tokenAddress, limit: parseInt||100, offset: parseInt||0}` → `getFormattedSignals` → 响应 = service 返回对象（`{success:true, signals, count, metadata:{experimentId,timestamp,filters}}`）。DB 失败在 service 内吞 → 200 空列表（§3.7）。
- trades：options `{success, direction, tokenAddress, limit, offset}` → `getFormattedTrades` → `{success:true, data, trades, count, metadata}`（**data 与 trades 两份，同一 `toJSON()` 数组**）；**B3：每条 trade JSON 省略 `error_message/tx_hash/gas_used/gas_price` 四键（缺失≠null）；`status`/`direction` 别名在场；`created_at`/`timestamp` 为 Date→ISO，`executed_at` 可 null**。

#### 4.2.13 `POST /api/experiment/:id/signals/point-types`（2155-2169）
- body `signalIds` 必须数组且每项满足 `ExperimentDataService.isSignalId`（UUID 8-4-4-4-12，`SIGNAL_ID_RE` 21,279-281）；否则 400 `{success:false,error:'signalIds 须为信号 ID（uuid）数组',data:[]}`。
- 成功 `{success:true,data:[{signal_id,token_address,point_type}],count:data.length}`；`getSignalPointTypesBySignalIds`（297-329）：去重+类型过滤、100/批并发 8 查 `strategy_signals.select('id, token_address, metadata->pointType').eq('experiment_id').in('id',batch)`；PostgREST 把子键摊平到行顶层（`r.pointType`）；缺段→ `null`；查无 id 不产出行；DB 错原样 throw → 500（`data:[]`）。空数组 `signalIds:[]` → service 返回 `[]` → 200 count 0。

#### 4.2.14 `GET /api/experiment/:id/cheat-detections`（2191-2238）
- 查询（2194-2202）：`cheat_detection.select('token_address,platform,verdict,fail_reason,analyzed_at,snapshot_digest').eq('source_experiment_id', id).order('analyzed_at',desc).limit(10000)`（可选 `tokenAddress` eq）。
- 行映射（2205-2232）：输出 `{token_address, platform: r.platform||null, verdict: r.verdict||null, fail_reason: r.fail_reason||null, analyzed_at, grade: d.grade??null, grade_reasons: d.gradeReasons??null, grade_version: d.gradeVersion??null, tick_count: d.tickCount??null, capped: d.capped===true, buy_bnb: d.buyBnb??null, sell_bnb: d.sellBnb??null, phenomena: d.phenomena??null, ext_levels: d.extLevels??null, activity_level: d.activityLevel??null, bundled_dominance: d.bundledDominance??null, abnormal_behavior: d.abnormalBehavior??null, participation: d.participation??null, anchors: d.anchors??null, activity: d.activity??null, famous: d.famous??null, anchor_sell_count: d.anchorSellCount??null}`。`count=rows.length`；错误 500 `{success:false,error,data:[]}`。

#### 4.2.15 `GET /api/experiment/:id/rejection-stats`（2241-2252）
- `dataService.getRejectionStats(id)`（1358-1407）：读全量 `strategy_signals.select('id, metadata, reason').eq('experiment_id')`（**无过滤无分页**，全表该实验）；过滤 `metadata.execution_status==='failed'`；reason=`metadata.execution_reason || signal.reason || '未知原因'`；`_categorizeRejectionReason`（1408-1433）规则：空→`未知原因`；小写包含 `negative_dev`/`负面dev`→`Dev钱包负面`；`黑名单`/`blacklist`→`黑/白名单检查`；`早期参与者`/`pretrader`/`volumepermin`/`countpermin`/`highvaluepermin`→`早期参与者指标`；`dev持仓`/`devholding`→`Dev持仓超标`；`大额持仓`/`maxholding`/`largeholding`→`大额持仓超标`；`预检查失败`→`预检查失败`；否则长度<30 原样返回，否则 `其他原因`。返回 `{totalRejected, byReason}` 包 `{success:true,data}`。DB 错 service catch 返回 `{totalRejected:0,byReason:{}}` → 200。

#### 4.2.16 `GET /api/experiment/:id/stats`（2322-2333）
- `dataService.getExperimentStats(id)`（351-411）：并行 `getTrades(limit 10000)` + `getSignals(limit 10000)`；统计：`trades: {total, successful: trades.filter(t=>t.success).length, failed: total-successful, successRate: parseFloat((successful/total*100).toFixed(2)) 或 0, buy: trades.filter(t=>t.direction==='buy').length, sell: trades.filter(t=>t.direction==='sell').length, virtual: trades.filter(t=>t.tradeType==='virtual').length, live: trades.filter(t=>t.tradeType==='live').length}`、`signals: {total, buy: signals.filter(signal=>signal.signalType==='BUY').length, sell: signals.filter(signal=>signal.signalType==='SELL').length}`、`summary:{totalTrades,totalSignals,successRate}`；错误 catch 返回全 0 结构 → 200。**JS quirk（OQ-13 已闭合默认：复刻）：`Trade` 实体无 `direction`/`tradeType` 属性（§4.1），故 `buy/sell/virtual/live` 恒 0；`signals` 的 `signalType` 在 TradeSignal 实体上存在，正常计数。Rust 严格对拍恒 0（不修正）。**

#### 4.2.17 `GET /api/experiment/:id/portfolio`（2336-2348）
- 见 §3.7（service 544-580）。成功 `{success:true,snapshots,count}`；失败 service 返回 `{success:false,error,snapshots:[],count:0}` 但**路由 200**。

#### 4.2.18 `GET /api/experiment/:id/tokens-with-signals`（2356-2364）
- `getTokensWithSignals`（1220-1295）：回测实验用 `sourceExperimentId` 的 tokens+signals；tokens `limit:10000`；signals `limit:10000`；按 `signal.signalType==='BUY'/'SELL'` 计数；映射 `{token_address, token_symbol: token.token_symbol||token.raw_api_data?.symbol||'Unknown', address, symbol, status, discovered_at, discoveredAt, hasSignals, signalCount, buySignalCount, sellSignalCount, raw_api_data}`；**排序（N17 修正）**：`tokensWithSignals.sort((a,b)=>new Date(b.discoveredAt)-new Date(a.discoveredAt))`——`new Date(null)=0`（`discovered_at` 为 null → 按 epoch 0 排最后）；仅 `discoveredAt` 为 `undefined` 时 `new Date(undefined)`=Invalid Date（NaN 比较视为 0/保持原相对序，V8 TimSort 稳定；Rust 用稳定排序 + 把 NaN 比较当相等（`partial_cmp` None → Equal））。v8 输入行顺序= getTokens 返回序（discovered_at desc），tie 保该序。返回 `{success:true,data,count}`；错误 catch 返回 `{success:false,error,data:[],count:0}`（路由 `res.json(result)` → **HTTP 200 透传**）。

#### 4.2.19 `GET /api/experiment/:id/tokens`（2367-2383）
- `getFormattedTokens(id, {status, limit:parseInt||100, offset:parseInt||0, light: query.view==='light'})`：
  - `getTokens`（884-940）按回测源重定向、limit>10000 钳、≤1000 单查询、>1000 并发分页；
  - 合并 `token_profiles`（200/批并发 8）→ 加 `token_category, peak_mcap_usd, max_change_percent, final_change_percent`（若命中 profile）；
  - 返回 `{success:true, tokens, count, stats:{total, monitoring, bought, exited}, metadata:{experimentId,timestamp,filters}}`（**无 data**）。
- 路由 catch → 500 `{success:false,error,tokens:[]}`。

#### 4.2.20 `POST /api/experiment/:id/tokens/metadata`（2386-2398）
- body `addresses` 非数组或空 → `200 {success:true,data:[]}`（**不报错**）；否则 `getTokenMetadataByAddresses`（949-988）：整个函数 try/catch，先 `_getTargetExperimentIdForTokens`（回测源重定向，查询错回落原 id），200/批 `.in` 取 `token_address, platform, data_source, raw_api_data, human_judges`（`.in` 报错 throw 被外层 catch），merge profile（`getTokenProfilesByAddresses` 自身失败 → 空 Map 不抛）加 `token_category, peak_mcap_usd, max_change_percent, final_change_percent`（命中 profile 才写，且只写这 4 键）；**B2：任意 DB 错被 service catch 吞掉→ `return []`，路由仍 200 `{success:true,data:[]}`**（与空 addresses 响应相同）；路由 catch 500 `{success:false,error,data:[]}` 仅覆盖路由层未预期异常/bad body（如 `req.body` 缺失时解构异常等）。

#### 4.2.21 `GET /api/experiment/:id/tokens/stats`（2401-2412）
- `getTokenStats(id)`（1302-1345）：tokens（limit 10000）+ trades（limit 10000）；按 `trade.direction==='buy'/'sell'` 计数——**`getTrades` 返回 `Trade` 实体（无 `direction` 属性，§4.1），故 `buyCount/sellCount/tradeCount` 恒 0（JS quirk；OQ-13 已闭合：复刻恒 0）**；`tokensWithStats` 每项展开 token + `{tradeCount: buyCount+sellCount, buyCount, sellCount}`（恒 0；另 `getTokens` 行含 `raw_api_data` 等原列）；返回 `{total, monitoring, bought, exited, buyRate: tokens.length>0 ? (bought/tokens.length*100).toFixed(1) : '0', tokens}`（`buyRate` 字符串；基于 bought/tokens.length）；错误 catch 返回 `{total:0,monitoring:0,bought:0,exited:0,buyRate:'0',tokens:[]}`；路由包 `{success:true,data:stats}`。

#### 4.2.22 `GET /api/experiment/:id/tokens/:address`（2464-2478）与 `PUT ...`（2481-2498）
- GET：`getToken(id,address)`（1187-1212，回测源重定向；PGRST116→null；其它错 catch→null）→ null → `404 {success:false,error:'代币不存在'}`（**注意：DB 查询错也被 service 吞成 null → 误报 404**，quirk）→ 成功 `{success:true,data:token}`。
- PUT：body `status` 必须 ∈ `['monitoring','bought','exited']`，否则 400 `{success:false,error:'无效的状态'}`；`updateTokenStatus`（705-720）：`update({status, updated_at: nowISO}).eq('experiment_id').eq('token_address')`**只判 `error`、不判受影响行数（N15）**：不存在的 `(experiment_id, token_address)` 0 行更新仍返回 true → 路由 **200 `{success:true}`**（quirk，fixture 必录）；错误 catch 返回 false；true → `{success:true}`；false → 500 `{success:false,error:'更新失败'}`。

#### 4.2.23 人工标注三条（2503-2592）
- `POST /api/experiment/:experimentId/tokens/:address/judge`：body `{category, note}`；category 必须 ∈ `['fake_pump','no_user','low_quality','mid_quality','high_quality']` 否则 400 `{success:false,error:'无效的类别'}`；`judgeData={category, note: note||null, judge_at: new Date().toISOString()}`；`experiment_tokens.update({human_judges: judgeData}).eq(experiment_id).eq(token_address)`；错误 throw → 500；成功 `{success:true,data:{token_address: address, human_judges: judgeData}}`（**不校验行存在**）。
- `DELETE .../judge`：`update({human_judges: null})` 同 eq；成功 `{success:true,message:'标注已删除'}`；错误 500。
- `GET .../judge`：`select('human_judges').eq(...).single()`；`PGRST116` → `{success:true,data:null}`；其它 error throw → 500；成功 `{success:true,data: data.human_judges}`。

#### 4.2.24 `POST /api/experiment/:id/tokens/refresh-prices`（2439-2461）
- `priceRefreshService.refreshTokenPrices(id)`（`price-refresh-service.js:23-91`）：`experiment_tokens.select('token_address').eq('experiment_id')` → 空 `{success:true,updated:0,failed:0,duration,message:'没有需要更新的代币'}`；`tickKlineService.getLatestPrices(db, addresses)`（concurrency=20；每地址最近有效 tick 降序 limit 1；单地址失败 warn 跳过）→ 空 `{success:true,updated:0,failed:0,duration,message:'无 tick 数据（代币尚无成交记录）'}`；逐地址 update `experiment_tokens.current_price_usd = parseFloat(price)`、`price_updated_at = nowISO`（条件 experiment_id+token_address；非数跳过不计 failed；单条错 failed++）；返回 `{success:true,updated,failed,duration,message:\`成功更新 N 个代币价格\`}`；顶层异常返回 `{success:false,updated:0,failed:0,duration,error}`（**路由收到 success:false → 500 `{success:false,error: result.error||'价格刷新失败'}`**，2451-2456）。成功路由映射 `{success:true,updated,failed,duration,message}`。

#### 4.2.25 黑/白名单统计两条（1840-2128）
- `GET /api/experiment/:id/holder-blacklist-stats`（1840-2000）：
  - 读实验 `select('config, blockchain').eq('id').single()`；`experimentChain = expConfig?.blockchain || 'bsc'`；若 `expConfig?.config?.backtest?.sourceExperimentId` → `experimentId = sourceExperimentId`（日志，后续查快照用源实验）。**注意：此查询 error 未检查**（error 时 `expConfig=null` → `experimentChain='bsc'`、不重定向）；`config` 为 JSONB 对象原样读（非字符串）。
  - 分页（1000/页，`range(offset, offset+999)` 循环，`hasMore = rows.length===1000`）拉 `wallets`（`select('address')`；category in `['dev','pump_group','negative_holder']`，若 chain!=='all' 加 `.eq('chain', experimentChain)`）→ `blacklistSet`（lower）；白名单 `category='good_holder'` 同链过滤 → `whitelistSet`。**N8 quirk：三处分页循环的查询 error 均未检查**（`const { data } = await ...` 无 error 解构）——出错时 data undefined → `hasMore=false` 当正常结束（返回已收集部分）；分页仅用 `rows.length===1000` 判续（`wallets` 与 `token_holders` 同）。
  - 分页拉 `token_holders.select('token_address, holder_data').eq('experiment_id', experimentId)`；按 token 聚合去重统计 `blacklistedHolders/whitelistedHolders`（`holder_data.holders[].address` lower；**同一 token 多快照对同一地址去重**；`holder.address` 缺失/空跳过；输出清理 `_seenBlacklist/_seenWhitelist`）。
  - 输出 `{success:true,data:{totalTokens, blacklistedTokens, blacklistedTokenList:[{token,hasBlacklist,blacklistedHolders,hasWhitelist,whitelistedHolders}], blacklistWalletCount: blacklistSet.size, whitelistedTokens, whitelistedTokenList, whitelistWalletCount: whitelistSet.size}}`（`tokenStats` 按首次出现顺序 Array.from）；错误 500。
- `GET /api/experiment/:id/early-trader-blacklist-stats`（2003-2128）——**B4 修正：`uniqueParticipants` 不是最大值**：
  - 同回测源重定向（查 `experiments.select('config, blockchain').eq('id').single()`，error 未检查）；`experimentChain = expConfig?.blockchain || 'bsc'`；源实验重定向条件 `expConfig?.config?.backtest?.sourceExperimentId`。
  - 分页（`pageSize=1000`，`range(offset, offset+999)`，**`hasMore = signals.length === pageSize`**；`signals` 查询 error 未检查，出错 → 当空结束）拉 `strategy_signals.select('token_address, metadata, action').eq('experiment_id', experimentId).eq('action','buy')`。
  - 逐信号：`tokenAddr` 空跳过；`preBuyCheckFactors = signal.metadata?.preBuyCheckFactors`，falsy（缺/null/空串等）跳过；`blacklistCount = preBuyCheckFactors.earlyTraderBlacklistCount || 0`、`whitelistCount = ... || 0`。
  - **聚合语义（逐位）**：首次遇到某 token → 初始化 `{hasBlacklist: blacklistCount > 0, blacklistedTraders: blacklistCount, hasWhitelist: whitelistCount > 0, whitelistedTraders: whitelistCount, uniqueParticipants: preBuyCheckFactors.earlyTraderUniqueParticipants || 0}`；后续信号**仅当 `blacklistCount > existing.blacklistedTraders`** 更新 `blacklistedTraders` 与 `hasBlacklist=true`；**仅当 `whitelistCount > existing.whitelistedTraders`** 更新 `whitelistedTraders` 与 `hasWhitelist=true`；**`uniqueParticipants` 从不更新——保留首次命中信号的 `earlyTraderUniqueParticipants || 0`（既非最大也非最新）**。反例 fixture：同 token 两条信号 `uniqueParticipants` 5 → 9，响应 `uniqueParticipants=5`；`blacklistedCount` 2 → 5 响应 5；5 → 2 响应 5。
  - `wallets` count head（`select('*',{count:'exact',head:true})`，`.in('category',['dev','pump_group','negative_holder'])` 或 `.eq('category','good_holder')`，`experimentChain!=='all'` 时 `.eq('chain', experimentChain)`）：`const { count } = await ...` **error 未检查**，`count || 0`（DB 错吞成 0）；无分页。
  - 输出 `{success:true,data:{totalTokens: tokenStats.size, blacklistedTokens: list.length, blacklistedTokenList:[{token, hasBlacklist, blacklistedTraders, hasWhitelist, whitelistedTraders, uniqueParticipants}], blacklistWalletCount, whitelistedTokens, whitelistedTokenList:[同形状], whitelistWalletCount}}`（列表按 Map 插入序 filter hasBlacklist/hasWhitelist）；`blacklistedTokens` 只计 `hasBlacklist=true` 的 token 数（不是 `blacklistCount>0` 的信号数）。错误 500。**（legacy preBuy 不迁；此端点为历史数据只读展示，OQ-14 已闭合：保留）**

#### 4.2.26 `GET /api/experiment/position-analysis` & `/detail`（573-606）
- 列表（573-589）：query 必填 `experimentId` 否则 400 `{success:false,error:'缺少必需参数: experimentId'}`；可选 `verdict, limit, offset, profileCategory, search, expression` → `new PositionAnalysisService().getAnalyses(experimentId, {...})` → 路由 `res.json(result)`（服务 catch 返回 `{success:false,error}` 仍 **200**）；服务失败 `{success:false}`。
- 详情（592-606）：必填 `experimentId` + `tokenAddress` 否则 400 `{success:false,error:'缺少必需参数: experimentId, tokenAddress'}`；`getAnalysis` → 200 `{success:true,data}`（不存在 `data:null`；服务 catch `{success:false,error}` 200）。
- PositionAnalysisService 口径（`PositionAnalysisService.js`；N12 补齐 summary/asOfMs/回退）：
  - 新源 `_fetchSignalAnalyses`（68-118）：`strategy_signals.select('id,token_address,metadata,created_at').eq('experiment_id', experimentId).eq('metadata->tpaGate->>status','assessed').gt('id',lastId).order('id').limit(1000)` keyset 分页（`lastId` 初始 `0`；满 1000 继续取末行 `id`）；**函数内 try/catch：任意 DB 错 `console.error` 后返回已收集行/[]，不抛** → **新源查询失败静默回落旧源**（区别于 `_signalSourceCount` 返回 0 触发旧源、以及 `getAnalysis` 的 `sigQ.error` 显式 throw `查询持仓分析详情失败: ...`）。映射 `_mapSignalToAnalysis`（47-67）：`{token_address, trigger_no:1, as_of: (tg && tg.asOfMs != null) ? new Date(tg.asOfMs).toISOString() : (s.created_at || null), trigger_snapshot:null, verdict: hit?'block':'approve', block_reasons: hit?[tg.code||'tpa_gate_hit']:[], holding_factors: md.tpaFactors||null, enforce:false, created_at: s.created_at||null}`，`hit = !!(tg && tg.hit === true)`；**`asOfMs` 用 `!= null`（N12：`0` → `"1970-01-01T00:00:00.000Z"` 不回落 created_at；非法值 `new Date(x).toISOString()` 抛 RangeError → getAnalyses 外层 catch → `{success:false,error}`）**。
  - `getAnalyses`（119-246）：`limit = clamp(parseInt(opts.limit)||200, 1, 1000)`、`offset = Math.max(parseInt(opts.offset)||0, 0)`；`profileCategory = opts.profileCategory || null`；`expression = opts.expression ? String(opts.expression).trim() : null`；`expression` 用 `new ConditionEvaluator().parseCondition(expression)` 预解析（异常 `exprError = e.message || '表达式语法错误'`，不 500、不阻断）。**三条返回路径（字段集不同，必须逐条对拍）**：
    ① **新源**（`sigRows.length > 0`）：`created_at` 字符串倒序（`String(b.created_at||'').localeCompare(String(a.created_at||''))`）→ `_mergeTokenProfiles`（token_profiles 全局，200/批，失败空 map）→ `_normalizeHoldingFactors`（旧键→`TPAPre_` 前缀补全，19 键：`HOLDING_FACTOR_KEYS` 24-33）→ `_slimWalletScoreSummaries`（裁剪 `wallet_score_summary`；缺失时用 `holding_factors.TPAPre_tokenScore` 回填 `totalScore`，其余 null）→ `_attachZhuangRetail`（`zhuang_retail` 由 holding_factors 已落表键构造，无落表键=null）；过滤依次 verdict（精确）/search（token_address 小写包含，JS 内存）/profileCategory（`'__unclassified__'`=无 `token_profile_category`，否则精确）/表达式（`_evalExpression`：factors=`{...hf, TPAAnalyzed: keys>0?1:0, ageSeconds/tradeCount/buyBnb/currentPriceBnb/blockDiff 取 trigger_snapshot（新源恒 null）}`，evaluator 异常 → false）；返回 `{success:true,data:{analyses: filtered.slice(offset, offset+limit), summary, verdictCondition, limit, offset, filteredTotal: filtered.length, exprError}}`。
    ② **旧源内存过滤**（`profileCategory || expression` 为真）：`_fetchAllRows` token_address keyset（`order('token_address')` + `gt(last_token)` + limit 1000；`verdict`/`search` 先下推 DB：`eq('verdict')` / `ilike('token_address','%'+trim+'%')`）；取回后 `created_at` 倒序（localeCompare）+ 同四步后处理；内存再过滤 `profileCategory` 与表达式；返回同①（含 `filteredTotal`、`exprError`）。
    ③ **旧源 DB 过滤**（其余）：`token_position_analyses.select(SELECT_COLS).eq('experiment_id').order('created_at',{ascending:false}).range(offset, offset+limit-1)` + 可选 verdict eq / search ilike；DB 错 throw `查询持仓分析失败: ${error.message}`（外层 catch → `{success:false,error}`）；四步后处理；**返回 `{success:true,data:{analyses, summary, verdictCondition, limit, offset}}`（无 `filteredTotal`/`exprError` 键）**。
  - **`summary` / `verdictCondition` 精确字段（N12）**：
    - `summary = {..._getSummary(experimentId), ..._getCategoryBreakdown(experimentId)}`：
      - `_getSummary` → `{total, approve, block}`：新源 count head（`strategy_signals` + `experiment_id` + `metadata->tpaGate->>status='assessed'`）若 `sigTotal > 0` → `approve`=hit `'false'` count、`block`=hit `'true'` count；否则旧表 `token_position_analyses` count head（total；verdict='approve'/'block'）；所有 count 错误吞成 0。
      - `_getCategoryBreakdown` → `{categories, coreMetrics}`：行源=新源 `_fetchSignalAnalyses` 映射行，若无行回退旧表 `_fetchAllRows(...,'token_address,verdict')`；按 token_profiles 分类（无分类归 `'__unclassified__'`）累计 `categories[cat] = {total, approve, block}`；`coreMetrics = {highMcapPassRate: hm.total>0 ? Number((hm.approve/hm.total*100).toFixed(1)) : null, washShareOfApproved: approveAll>0 ? Number((wash.approve/approveAll*100).toFixed(1)) : null, highMcapTotal: hm.total, washApproved: wash.approve, approveAll}`（`hm=categories['high_mcap']||{total:0,approve:0}`，`wash=...`）；该段 catch → `{categories:{}, coreMetrics:{}}`（仍合并入 summary）。
    - `verdictCondition` = `_getVerdictCondition`：读 `experiments.select('config').eq('id').single()`；`config` 若字符串先 `JSON.parse`；`resolveTpaLines(config.tpaGate||{})`（`richer-analysis` `tpa-gate.js`）；成功返回字符串 `` `TPAPre_tokenScore <= ${lines.scoreThr} OR TPAPre_zhuangRetailRatio <= ${lines.ratioThr}` ``；任何异常/无行 → `null`。
  - `getAnalysis`（247-286）：新源 `strategy_signals.select('id,token_address,metadata,created_at').eq('experiment_id').eq('token_address',tokenAddress).eq('metadata->tpaGate->>status','assessed').order('id',{ascending:false}).limit(1)`；`sigQ.error` → throw `查询持仓分析详情失败: ${message}`；有行 → `_mapSignalToAnalysis` 返回 `{success:true,data}`；否则旧源 `token_position_analyses.select('*').eq(experiment_id).eq(token_address).order('trigger_no',{ascending:false}).limit(1)`（错误同上包裹）→ `{success:true,data: row||null}`；外层 catch → `{success:false,error}`。
  - `getTokenProfileByAddresses`（287-319）：返回 `{token_address: {category, source: source||null, maxMcap: r.peak_mcap_usd ?? (r.profile && r.profile.max_market_cap_usd) ?? null, classifiedAt: r.classified_at || null}}`；只映射 `r.category` 真值的行；`token_profiles.select('token_address,category,source,profile,classified_at,peak_mcap_usd').in('token_address', batch)` 200/批**串行**；查询/解析异常 catch → `{}`（不阻断）。
  - 其他辅助：`_mergeTokenProfiles` 写 `token_profile_category/source/max_mcap/classified_at`（命中 profile 才写 4 键）；`_attachZhuangRetail` 字段集合（`TPAPre_zhuangPct/newWalletPct/retailPct/neutralPct/zhuangRetailRatio/zhuangRetailRatioInfinite(布尔，仅===true)/zhuangHolderCount/zhuangScore/retailScore/newWalletScore/neutralScore/minZR/gapZR/source:'persisted'`，全部 `?? null`；`hasPersisted = zhuangPct!=null || zhuangRetailRatio!=null || zhuangRetailRatioInfinite===true || zhuangHolderCount!=null`，否则 null）。
#### 4.2.27 `GET /api/experiment/:id/kline`（3299-3417）
- 输入：`tokenId`（可选，代币地址）、`source`（默认 `'signals'`）、`startTime`/`endTime`（可选毫秒数字）。
- 加载实验（`experimentFactory.load(id)`）；null → 404 `实验不存在`。
- token 选择：`tokenId` 给定 → `getToken(id, tokenId)` 取 `token_symbol||'Unknown'`；未给 → `getTokens(id,{sortBy:'discovered_at',sortOrder:'asc',limit:1})`；无 token → 200 `{success:true, kline_data:[], signals:[], trades_on_chart:[], interval_minutes:1, token:{symbol:'N/A',address:null}, time_range:{start_date:'-',end_date:'-'}}`。
- 时间范围优先级（3353-3368）：显式 `startTime`+`endTime`（`Number()`）→ 回测 `config.backtest.startTime/endTime`（end 缺省 now）→ 实验 `startedAt||createdAt` 至 `stoppedAt||now`。
- `TickKlineService.getKline(supabase,{tokenAddress,startTimeMs,endTimeMs,intervalMinutes:1})`（`tick-kline-service.js:36-100`）：PAGE=5000、MAX_TICKS=50000；过滤 token+price_outlier=false+price_usd not null + block_time `[ISO(startMs), ISO(endMs)]`；`gte/lte` ISO 字符串；order block_time asc；分桶 `floor(timeMs/60000)*60000`；OHLC 字符串（`toString()`）、`volume` 为块内 `bnb_amount` 浮点求和字符串；输出按时间升序 `{timestamp: 秒, datetime: ISO, open_price, high_price, low_price, close_price, volume}`；达到/超过 MAX_TICKS 仅 warn 日志（可能截断——已知）。
- 信号：仅 `source==='signals'` 时 `dataService.getSignals(id,{limit:100}).map(s=>s.toJSON())`；否则 `[]`。
- `time_range`：`start_date/end_date`（ISO 日期 `split('T')[0]`）、`start_timestamp/end_timestamp`（`Math.floor(ms/1000)`）；K 线非空时追加 `data_start_date/data_end_date`。
- 输出 `{success:true,kline_data,signals,trades_on_chart:[],interval_minutes:1,token:{symbol,address,blockchain},time_range}`；错误 500 `{success:false,error}`。JS quirk：`blockchain=experiment.blockchain||'bsc'`，但 `experiment` 是 Experiment 实体的 `blockchain` 属性；`source` 其它值（如 `trades`）不附信号但 `trades_on_chart` 恒 `[]`（`experiment_trades.js:1273-1274` 传 `source=trades` 未实际使用）。

### 4.3 W2 边界与反例（测试锚）

- `_test_point_types_picker.cjs` C 段：`strategy-library.routes.js` 路由顺序与 `POST /api/experiments` 解构/校验源码锁；`validateExperimentPointTypes` 往返。
- `_test_token_returns_point_type.cjs` A 段：`getSignalPointTypesBySignalIds` 形状、100/批并发 8、isSignalId 正则（事故：六段 UUID 正则致合法全 400，A5）；DB 错误对象 `{message,code}` 原样上抛；`metadata->pointType` 平铺形状。
- `_test_narrative_rounds_route.cjs`：`getExperimentNarrativeRounds` 列/eq/order/limit 与路由响应形状（U 域）。
- `_test_experiment_restart_clears_stopped_at.cjs`：`updateStatus('running')` 清 `stopped_at` 并设 `started_at`（`ExperimentFactory.js:134-140`）；统计页窗口依赖。
- `_test_experiment_stats_fifo.cjs`：`ExperimentStatsService` FIFO 回合重放（backtest spec）。
- 事故反证：`PUT /api/experiment/:id` 的 `config=null` 事故（§4.2.4）；`experiments` 无 `name` 列（§3.8）；`getRuntimeMetrics` 未定义（D 路由）；`getToken` 把 DB 错吞成 404（§4.2.22）；`getExperimentStats` `tradeType` 字段（OQ-13）。
- 差分 fuzz 点：query 参数异常（`limit=0/-1/abc/数组`）、`success=true/false/TRUE`、`offset` 越界、`experimentId` 非法 UUID（PostgREST `22P02` 错误 → service 吞 or 500 逐端确认）、超长名字 Unicode 长度、`pointTypes` 深拷贝回显。
- **B1–B4/N7/N12/N15/N17 反证锚**（必须逐条 fixture）：
  - **B1**：`save` DB 错 → 200 `{success:true,data}`（实验未落库；`startedAt/createdAt`=now(Clock)、`stoppedAt` 键缺失、`stats:null`）+ 仅日志；validate 先于 save（validate 失败零 upsert 调用）；正常成功响应 `startedAt`=回写行 ISO；fake DB 回 `started_at:null` 时 `startedAt="1970-01-01T00:00:00.000Z"`；缺 `trading_mode` 无 `experiment_name` → TypeError 500；缺 `trading_mode` 有 `experiment_name` → validate 500 两错误文案；`status` 初始 initializing、`isRunning/isCompleted=false`。
  - **B2**：`POST tokens/metadata` fake DB `experiment_tokens.select().in()` 报错 → **200 `{success:true,data:[]}`**（非 500）；空 `addresses`/非数组 → 同响应且零 DB 调用。
  - **B3**：`trades` 行含 `error_message/tx_hash/gas_used/gas_price` 非空 → 响应每条 JSON **四键缺失**（`json_absent_keys`），`status`/`direction` 在场；`metadata` 缺省 `{}`；`executed_at` null 保留。
  - **B4**：early-trader 两条信号（uniqueParticipants 5→9）→ 响应 5；blacklisted 2→5 → 5；5→2 → 5；无 `preBuyCheckFactors` 信号跳过；全 0 信号 token 有 `hasBlacklist=false` 但不在 `blacklistedTokenList`。
  - **B5/DIV-M6-001**：见 §4.2.7/§4.2.11 断言（14 表序探针、有数据 409 零 DELETE、running 409、空实验 200 一次 DELETE、clear-all 任一有数据整体 409、探针报错 500 零 DELETE）。
  - **B6**：`platform:'gang'` → 400 且 fake DB calls 为空（未查 executors/未查 strategy library）；`gangWs` 请求体被忽略；live wallet.address-only → 通用 400 文案。
  - **N7**：strategy 字段 `tradeAmount:0`/`stats:''`/`contractRiskCheck:0`/`permanentBlockCondition:false` 不写入；`eventRecording:null/0/''` 写入；case 通道 `startTime:'not-a-date'` 静默忽略；`ignoreLaunchPriceBnb:1` 不写。
  - **N12**：`asOfMs:0` → epoch；新源 `_fetchSignalAnalyses` 查询错 → 静默回落旧源；`getAnalysis` 新源查询错 → `{success:false,error:'查询持仓分析详情失败: ...'}`；summary 三分支字段集（新源含 `filteredTotal/exprError`）；旧 DB 分支无 `filteredTotal/exprError`；`verdictCondition` 字符串与 null 分支；`categories['__unclassified__']`。
  - **N15**：`PUT tokens/:address` 不存在行 → 200 `{success:true}`（update 调用 1 次）。
  - **N17**：`discovered_at` null / 缺失（undefined）/ 同刻多行 → 稳定排序钉死。

### 4.4 W2 fixture 需求

- `fixtures/web/w2/experiment_crud/`：Fake `ExperimentRepo`（内存 experiments 表）+ 录制快照：GET 列表/详情（含 toJSON 脱敏）、POST 各校验分支（约 50 条 error fixtures，含文案逐字、B1 分支表、B6 gang 400、N7 truthy/undefined 分支）、PUT name/status、PUT `/api/experiment/:id`（config=null 写库失败 500 分支）、**DELETE 有数据 409 / running 409 / 空实验 200 / 探针错 500 + `db_calls` 无 delete 断言、clear-all 集体拒绝与全空成功**、analyze-all（用内存 ExperimentStatsService 或固定 stats 注入）。
- `fixtures/web/w2/data_read/`：按表 fixture（experiments/experiment_tokens/strategy_signals/trades/token_profiles/portfolio_snapshots/cheat_detection/等）→ 每个 W2 GET 端点的响应 JSON 快照（含空表/错误/回测源重定向/`view=light`/分页边界 1000 条）；**trades B3 四键省略反证**；**tokens/metadata DB 错 200 空数组**；**early-trader B4 首次 uniqueParticipants**；**tokens-with-signals N17 排序**；**PUT token 0 行 200**。
- `fixtures/web/w2/create_experiment_validation.json`：覆盖 §4.2.3 每个 400 分支（输入 body、期望 status/body/error），以及成功 config 产物（virtual/backtest-source/backtest-window/backtest-case/live-executor/live-reuse/live-privateKey、save-fail 200 quirk、startedAt epoch quirk；白盒断言写库 config 形态）。
- `fixtures/web/w2/position_analysis.json`：新源 assessed 行映射（含 `asOfMs:0`）、新源查询错回落旧源、旧源回退三分支（字段集差异）、expression 解析失败 `exprError`、`profileCategory=__unclassified__`、summary 全键（total/approve/block/categories/coreMetrics）/coreMetrics 空对象/`verdictCondition` 录制。
- `fixtures/web/w2/kline_refresh.json`：tick 桶 OHLC/volume 字符串精度、time_range 各优先级、空 token 提前返回、refresh-prices 成功/无 tick/失败映射。
- 页面 HTML：W2 10 个模板 byte fixture 放 `fixtures/web/w1/pages.json` 统一管理（避免重复）。

### 4.5 W2 Rust 模块建议 / 依赖

- `richer-web::routes::experiments`、`routes::experiment_data`、`routes::position_analysis`、`routes::kline`、`services::experiment_repo`（trait + `richer-supabase` 实现）、`services::experiment_data`（分页/合并/格式化纯逻辑 + repo 注入）、`services::position_analysis`（依赖 `richer-analysis` 的 `tpa_gate` 读取路径；表达式过滤依赖 `richer-strategy::condition_evaluator`）、`services::kline`（纯聚合；`richer-core::jsnum` 用于 JS 数字字符串/parseFloat 语义）。
- `ExperimentStatsService`：实现归属 `richer-backtest`（见 backtest spec）；`richer-web` 通过其 API 调 `calculate_experiment_stats`（M2 切片）。
- 依赖：`richer-core`、`richer-config`、`richer-supabase`、`richer-strategy`（expression/validatePack 供创建校验）、`richer-analysis`（TPA 读/分析）、`richer-backtest`（stats）、`richer-fa`（无直接；`getAvailableFactorIds` 归 strategy 校验链，见 W3）。
- 测试名建议：`web::w2::experiments_list_pagination`、`web::w2::create_experiment_validation_matrix`、`web::w2::create_experiment_config_artifact`、`web::w2::signals_trades_shapes`、`web::w2::tokens_light_and_profiles`、`web::w2::tokens_with_signals_redirect`、`web::w2::judge_crud`、`web::w2::position_analysis_new_old_source`、`web::w2::kline_buckets_and_time_range`、`web::w2::refresh_prices_outcomes`。

---

## 5. W3 · 策略库（11 路由）

### 5.1 纯函数校验（`StrategyLibraryService.js`，权威契约 + 本文锁定）

- 常量：`PACK_TOP_KEYS=['buyLegs','sellLegs','burstCooldown','modules']`（21）；`RETIRED_PACK_KEYS={gatePolicy, stallClose}` 文案（25-28）。
- `validateBurstCooldownSection(bc)`（38-64）：
  - 非对象/null/数组 → `['burstCooldown 段形状非法（须为对象；{}=全默认启用）']`；
  - `c1 = bc.check1Sec ?? 15`、`c2 = bc.check2Sec ?? 30`；
  - `check1Sec` 给且非整数 [1,600] → `burstCooldown.check1Sec 须为整数 [1,600]（批1 检查点秒）`；
  - `check1MinAbsorbBnb` 给且非有限数 [0,100] → `burstCooldown.check1MinAbsorbBnb 须为数值 [0,100]（批1 承接冷盘线 BNB）`；
  - `check2ConfirmSec` [1,600] → `...须为整数 [1,600]（批2 枯竭确认窗秒）`；
  - `check2Sec` [2,3600] → `...须为整数 [2,3600]（批2 兜底检查点秒）`；
  - `check2MinAbsorbBnb` [0,100] → `...须为数值 [0,100]（批2 承接冷盘线 BNB）`；
  - `c2 <= c1` → ``burstCooldown.check2Sec(${c2}) 必须大于 check1Sec(${c1})——批2 观察段为空则快线/兜底永不可达``。
  - 数值校验 `_numInRange` = `typeof number && Number.isFinite && >=lo && <=hi`；`_intInRange` = `Number.isInteger && range`（30-31）。
- `validateLegs(side, legs)`（84-222）：
  - `side` 非 buy/sell → `side 必须是 'buy' 或 'sell'，实际 ${JSON.stringify(side)}`；
  - legs 非非空数组 → `腿集合必须是非空数组（空腿条目无意义）`；
  - 依赖（lazy require）：`ConditionEvaluator`、`StrategyEngine.{normalizeSellDebounce,normalizeSellLegDebounce,normalizeSellKind,normalizeSignalGate}`、`FactorBuilder.getAvailableFactorIds()`、`PreBuyCheckService.getConditionFactorKeys()`、`GmgnRiskCheckService.getConditionFactorKeys()`（92-100）。**后两项属 Gate 0 不迁服务；OQ-15 已闭合：PreBuy 82 键 / GMGN 28 键冻结键集由 `richer-strategy/strategy-engine-legs.md` §2.2/§4.4 提供（只用于校验，不迁移服务）**。
  - 每腿 `leg` 非对象 → `腿[i]必须是对象`；`condition` 非非空字符串 → `腿[i]缺少 condition`；
  - 卖腿：`sellPercentage != null` → `腿[i] 携带已退役字段 sellPercentage（2026-10-24：卡牌 cards 是唯一卖出 sizing）`；`cards` 须 `'all'` 或整数 ≥1 否则 `腿[i] 卖腿必须配置 cards（'all'=全清 或 ≥1 的整数张数；sellPercentage 已退役）`；
  - `narrativeTriggerCondition ∧ narrativeCallCondition` 同腿非空 → `腿[i] narrativeTriggerCondition 与 narrativeCallCondition 互斥（C84：触发轮后台分析新链 vs fire 同步直调旧链）`；
  - `buyPhase` 非空：非买腿 → `腿[i] 非买腿携带 buyPhase（T100 首买/再买路由：该字段仅买腿可配）`；值非 `first/repeat` → `腿[i] buyPhase 非法值 ${JSON.stringify(v)}（T100：仅支持 'first' | 'repeat'）`；
  - 卖腿 `normalizeSellLegDebounce(leg)` error → `腿[i] ${sld.error}（T109/T263 卖腿去抖）`；买腿若携带 `sellDebounce`（normalize 非 null）→ `腿[i] 非卖腿携带 sellDebounce（T109/T263 卖腿去抖：该字段仅卖腿可配）`（错文案 `腿[i] ${sd.error}（T109 卖腿确认去抖段）`）；规则权威=`richer-strategy/strategy-engine-legs.md` / `richer-core/sell-debounce`；
  - `factorSellFilter !== undefined && !== null` → `腿[i] 携带已退役字段 factorSellFilter（T157b 全腿化：卖出过滤=实验级 fourmemeWs.factorSellFilter 配置全腿生效，不逐腿标记）`；
  - `normalizeSellKind(leg, side)` error → `腿[i] ${error}（T29X 卖出信号二分类）`；
  - 卖腿携带非空 `cheatCheckCondition` → `腿[i] 非买腿携带 cheatCheckCondition（CD158 买信号驱动作弊门：该字段仅买腿可配）`；
  - `pointType != null`：非买腿 → `腿[i] 非买腿携带 pointType（T242 腿↔点位类型绑定：该字段仅买腿可配）`；买腿须为 `POINT_TYPES` 中非 `normal` 的 id，否则 `腿[i] pointType 绑定非法 ${JSON.stringify(v)}（T242：须为注册表内非 normal 类型 id——${ids.join('/')}）`；
  - `signalGate`：`normalizeSignalGate` error → `腿[i] ${sg.error}（T117 信号源门链）`；非买腿携带 → `腿[i] 非卖腿携带 signalGate...`（实际文案 `腿[i] 非买腿携带 signalGate（T117 信号源门链：该字段仅买腿可配）`）；与七个旧门字段任一非空冲突 → `腿[i] signalGate 与 ${conflicts.join('/')} 互斥（T117：纯盘面门链 vs 旧链路门字段，并存行为未定义）`；`recheckCondition` 非空 → `evaluator.validateCondition(parseCondition(rc), faIds)`；不合法 → `腿[i] signalGate.recheckCondition ${v.errors.join('; ')}`；解析异常 → `腿[i] signalGate.recheckCondition 语法错误: ${e.message}`；
  - `CONDITION_FIELDS` 八字段按 FA/PreBuy/GMGN 分集校验（102-111, 210-219）：错误 `腿[i] ${field} ${v.errors.join('; ')}` 或 `腿[i] ${field} 语法错误: ${e.message}`；`evaluateCondition`/`parseCondition` 与未知因子三防线权威=`richer-strategy/condition-evaluator.md`。
  - 返回 `{valid: errors.length===0, errors}`（不早停，累积全部错误）。
- `validatePack(definition)`（238-295）：
  - 非对象/null/数组 → `definition 须为对象（策略包：buyLegs/sellLegs/burstCooldown/modules）`；
  - 未知顶层键 → `definition 携带未知顶层键 ${unknown.join('/')}（可用：buyLegs/sellLegs/burstCooldown/modules）`；
  - `buyLegs`/`sellLegs` 须非空数组（错误 `buyLegs 必须是非空数组` / `sellLegs 必须是非空数组`），否则各调 `validateLegs` 合并 errors；
  - `stallClose` 非 null/undefined → `stallClose: ${RETIRED_PACK_KEYS.stallClose}`；`burstCooldown` 非空 → `validateBurstCooldownSection`；`gatePolicy` 非空 → `gatePolicy: ${RETIRED_PACK_KEYS.gatePolicy}`；
  - `modules` 非空：须对象（`modules 段形状非法（须为对象：{模块名: 版本键}，键在场=模块启用）`）；每键 `assertModuleKey(name,key)` 异常 → `modules.${name}: ${e.message}`；未知模块名 → `modules 携带未知模块名 ${unknownMods.join('/')}（可用：${MODULE_NAMES.join('/')}）`（`module-registry` 归 M3/richer-strategy）；
  - `modules.pointType` 未启用但买腿带 `pointType` → `买腿携带 pointType 绑定但 modules.pointType 未启用（T242：腿↔点位类型绑定依赖类型路由，无模块=绑定无消费点）`；
  - 返回 `{valid,errors}`。
- `validateExperimentPointTypes(pointTypes, packDefinition)`（307-320）：先 `resolvePointTypeOverride(pointTypes)` 异常文案入 errors（authority=`point-type-routing.md`）；策略包 `modules.pointType == null` → 追加 `引用策略包未启用 modules.pointType——点位类型激活覆盖无消费点（请换启用 pointType 的包，或不提交 pointTypes）`。
- 导出：`StrategyLibraryService, validateLegs, validatePack, validateBurstCooldownSection, validateExperimentPointTypes`（482-488）。

### 5.2 路由契约（`strategy-library.routes.js`）

- `fail(res,error,fallbackStatus=500)`（24-27）：`status = error.status || fallbackStatus`；响应 `{success:false,error:error.message}`。
- `GET /api/strategy-library`（34-44）：`service.list()`（358-373）：`strategy_library.select('id, name, description, definition, version, created_at, updated_at').order('created_at',{ascending:true})`；`_usageCounts`（338-353）扫全量 `experiments.select('id, config')` 统计 `config.strategyId` 出现次数；列表每项附 `buyLegCount/sellLegCount/usageCount`；输出 `{success:true,data}`；错误 500（`策略库列表查询失败: ...`）。
- `GET /module-versions`（48-61）：`listModuleVersions()`（`module-registry`）→ `{success:true,data}`。
- `GET /point-types`（65-91）：lazy require `point-type-router`；`?include=condition` 判断 `String(query.include||'').split(',').includes('condition')`；输出 `{success:true,data:{version:POINT_TYPE_VERSION, types:[{id,label,active: t.active===true, (condition: t.condition??null if include)}]}}`；顺序=注册表顺序（29 类型；PT333）。
- `GET /sell-point-types`（95-126）：lazy require `sell-point-type-router` + `sell-gate-layer`；输出 `{success:true,data:{version:SELL_POINT_TYPE_VERSION, types:[{id,label,active,policy:{...t.policy}, note, (condition: sellPointTypeConditionText(t) if include)}], gates: SELL_GATE_CHAIN.map(id=>({id,label:SELL_GATES[id].label,policyKey:SELL_GATES[id].policyKey,kind:SELL_GATES[id].kind||'filter'})), lines:{...SELL_CAP_LINES, usdPerBnb: SELL_CAP_USD_PER_BNB}, labels:{exempt:{...},offBy:{...}}}}`。
- `GET /:id`（130-140）：`service.getById(id)`（376-386）：`.single()` 失败 throw `策略库条目查询失败: ${error.message}`（**无 status**）；路由 fallback **404** → 缺行/DB 错都返回 404 `{success:false,error:'策略库条目查询失败: ...'}`（quirk）。
- `POST /`（143-161）：`name` 必填非空字符串（trim 后，错误 400 `name 必填`）；`definition === undefined` → 400 `definition 必填（策略包：buyLegs/sellLegs/burstCooldown/modules——断流卖出=T233 腿化卖腿）`；`service.create`（389-410）：`validatePack` 失败 throw `{status:400, message: errors.join('; ')}`；insert `{name: String(name).trim(), description: String(description||''), definition}` `.select('id, name, version').single()`（**只回 id/name/version**）；23505 → 409 `条目名已存在: ${name}`；其它 → throw `策略库条目创建失败: ${error.message}`（无 status→500）。成功 **201** `{success:true,data}`。
- `PUT /:id`（164-185）：`name` 非空（400 `name 必填`）；`expectedVersion` 非整数 → 400 `expectedVersion 必填（乐观并发）`；`definition === undefined` → 400 同 POST；`service.update`（416-446）：先 `getById(id)`（缺行 throw 无 status → **500**）；`validatePack` 失败 400 `errors.join('; ')`；update `{name:trim, description:String(description||''), definition, version: expectedVersion+1, updated_at: nowISO}` `eq('id').eq('version', expectedVersion)` `.select('id, name, version').single()`；23505 → 409 `条目名已存在: ${name}`；**版本不匹配导致 0 行 `.single()` 报 PGRST116 → 未映射 → throw `策略库条目更新失败: ...` 无 status → 路由 500（注释宣称 409 但代码未映射！）**；成功 200 `{success:true,data}`。
- `DELETE /:id`（187-198）：`service.remove`（452-462）：先 `_usageCounts()`；`delete().eq('id',id)`（不检查存在/不拒删有引用）；错误 throw `策略库条目删除失败: ...`；返回 `{usageCount}`；路由 200 `{success:true,data:{usageCount}}`（**不返回 404**）。
- `GET /:id/usage`（200-207）：`service.getUsage`（465-479）：扫全量 `experiments.select('id, config')` 收集 `config.strategyId===id` 的 id → `{experimentIds, usageCount: experimentIds.length}`；错误 500。
- 路由顺序硬约束：`/module-versions`、`/point-types`、`/sell-point-types` 必须在 `/:id` 之前（文件头注释 10-12；`_test_point_types_picker` 源码锁）。Rust 路由（axum/matchit）静态段优先，但为契约一致仍按序注册/测试断言。

### 5.3 W3 边界/测试/fixture/模块

- 测试：`_test_point_types_picker.cjs`（C 段：路由顺序 + `/point-types` 形状 `{version,types:[{id,label,active}]}` 与 `include=condition`、`validateExperimentPointTypes` 往返、前端模板接线）、`_test_strategy_library_validate_legs.cjs`、`_test_strategy_pack.cjs`、`_test_sell_debounce_leg_config.cjs`、`_test_sell_gate_layer.cjs`（G 段源码锁）、`_test_observation_config.cjs` / `_test_narrative_retry_config.cjs`（若走 validatePack? 属创建路由校验）。
- Fixtures：`fixtures/web/w3/validate_pack_cases.json`（每条规则正/反例，含错误文案精确字符串；覆盖 burstCooldown 5 键边界、sellDebounce 二选一、cards、pointType 注册表、signalGate 冲突、八条件字段语法/未知因子、modules 注册表校验）；`fixtures/web/w3/strategy_library_endpoints.json`（fake repo 响应快照：list+usageCount、getById 404/500、create 201/400/409、update 200/409/500、delete、usage）；`fixtures/web/w3/registries.json`（基于 PT333/SPT8 的 point-types 与 sell-point-types 响应全量）。`validateLegs` 的 **PreBuy 82 / GMGN 28 键集冻结 fixture 归属 `richer-strategy`**（`strategy-engine-legs.md` §2.2/§4.4；OQ-15 CLOSED，W3 引用，不另录）。
- Rust 模块：`richer-web::routes::strategy_library`；纯校验函数建议**复用** `richer-strategy`（`validate_pack`/`validate_legs`/`validate_experiment_point_types`，避免双份语义；若 richer-strategy 尚未实现则把纯函数先落 `richer-strategy` 并附此 fixture）；注册表接口依赖 `richer-strategy`（point-type/sell-point-type/module-registry，按依赖裁定：sell-point-type-router 主体归 `richer-strategy`，常量在 `richer-core`）；`richer-web` 只做 HTTP 映射/DB repo。`validateLegs` 中 PreBuy/GMGN 因子键集合按 OQ-15 已闭合：`richer-strategy` 冻结两份只读键集合快照（`strategy-engine-legs.md` §2.2/§4.4），注明来源排除服务，不迁移服务本身。
- 测试名建议：`web::w3::point_types_endpoints`、`web::w3::sell_point_types_endpoint`、`web::w3::strategy_library_crud_status_matrix`、`strategy::validate_pack_matrix`、`strategy::validate_legs_matrix`、`strategy::validate_experiment_point_types`。

---

## 6. W4 · Case 集合（20 路由）

### 6.1 纯函数/常量（`CaseCollectionService.js`）

- 常量：`SYNC_TICK_PAGE=500`、`SYNC_EVENT_LIMIT=1000`、`SYNC_MAX_ROWS_PER_RUN=200000`、`SYNC_LEASE_MS=10*60*1000`、`LIST_PAGE_ROWS=1000`、`LIST_TOKENS_LIMIT=10000`、`TAG_MAX_LEN=40`、`TAG_ADDR_BATCH=50`、`CASE_PLATFORMS=['fourmeme','flap','gang']`（32-42）。
- `normalizeTokenAddress(addr)`（49-57）：trim + lower；须 `/^0x[0-9a-f]{40}$/`，否则 throw `{status:400, message:\`tokenAddress 形状非法（须 0x + 40 位 hex）: ${addr}\`}`。
- `validateCollectionInput({name, description=''})`（64-76）：name 非字符串/空 trim → `{status:400,'name 必填（非空字符串）'}`；`name.trim().length>120` → `name 过长（≤120 字符）`；返回 `{name: trim, description: String(description||'').trim()}`。
- `normalizeTag(tag)`（83-107）：非字符串 → `tag 必填（字符串）`；trim 空 → `tag 必填（非空字符串）`；`trim.length>40` → ``tag 过长（≤40 字符）: ${v.slice(0,20)}…``；含控制字符 `/[\u0000-\u001f\u007f]/` → `tag 含控制字符（非法）`；返回 trim。
- `normalizeTags(tags)`（115-128）：数组或逗号分隔字符串（trim 空串→[]）；逐个 normalizeTag，保序去重；任一非法整体 400。
- `buildTokenMetaSnapshot(createRow)`（135-142）：`{payload: createRow.payload||{}, blockTimeIso: createRow.block_time||null, sourceEventId: Number(createRow.id)（若 !=null）否则 null, platform: createRow.platform||'fourmeme'}`。
- 导出（844-857）：`CaseCollectionService` + 上述 helper/常量。
- **入参字符串化（W3-B4 checked ToPrimitive，2026-12-25 补记）**：`validateCollectionInput` 的 description、`normalizeTokenAddress` 的 addr、`normalizeTags` 的非数组 tags、`addToken`/`updateTokenNote` 的 note 均按 JS `String(v || '').trim()` 的 checked ToPrimitive 语义求值：对象含自有不可调用 `toString` → TypeError `Cannot convert object to primitive value` → 路由 fallback 500（`status` 缺省），失败点之前无新增写（create/update/updateTokenNote/坏 addr 或 tags 零 DB 写；addToken 坏 note 不写成员行，若同带合法 tags 则按 JS 顺序已先 upsert 标签）；`{valueOf:1}` 等无自有 `toString` 对象仍回退 `[object Object]`。抛错点按 JS 调用序：create/update 校验先于任何 DB；addToken 先 sweep 再 addr→tags，note 在 insert body 构造处（前置读/标签写之后、成员 insert 之前）；updateTokenNote note 先于 update 查询。`normalizeTags` 数组元素仍先 `typeof !== 'string'` → 400 `tag 必填（字符串）`（不触发 ToPrimitive）。B5 字面量 `$jsNonFiniteNumber` 标记冲突由共享层修复，W4 不自建解码。

### 6.2 `CaseCollectionService` 类（委托注入 `deps.client` 供零 DB 单测）

- 构造（149-155）：`_deps`、`_bootAt = new Date().toISOString()`、`_chain = Promise.resolve()`（**全局串行链**）、`_running = new Set()`、`_swept=false`。
- `_client()`（157-161）：`deps.client` 优先，否则 lazy `dbManager.getClient()`。
- `_ensureSweep()`（164-178）：只跑一次（`_swept` 先置 true）；把 `case_collection_tokens` 中 `sync_state='syncing'` 且 `sync_started_at < _bootAt` 的行 update 为 `{sync_state:'failed', sync_error:'web-server 重启中断（可重试）'}`。**勘误（QA N5，spec erratum）**：真实 JS 的 supabase-js 查询错误以 `{error}` 返回而非 throw，`_ensureSweep` 不检查 error → 查询错误被忽略、`_swept` 仍为 true（fixture `w4-sync-sweep-error-ignored` 锁定；Rust 同款无告警）。仅 `_client()` 同步抛错才进 catch：`console.warn('[CaseCollectionService] 重启 sweep 失败（不阻断）:', msg)` 并重置 `_swept=false` 下次重试（不影响业务；Rust 启动即校验 DB env fail-fast，运行时无对应分支）。
- `list()`（183-236）：order `created_at desc`；成员聚合 keyset id 升序 PAGE=1000 循环（**禁止 `.limit(10000)` 一次拉**，注释 190-193 事故：max-rows 先截 1000 导致聚合错），`count exact` 对账：`total > 10000` → 500 `集合成员行数 N 超拉取上限 10000（数据形状异常，fail-loud）`；`toks.length < total` → 500 `集合成员聚合被截断：取回 X 行 < count Y（翻页期间成员有变动，fail-loud 不出残缺汇总）`；每集合聚合 `{tokenCount, synced, failed, pending, syncing, tickTotal, eventTotal}`（`sync_state` 其它值计入 pending）；输出集合行展开聚合。
- `create({name,description})`（238-254）：validate；insert `.select(...).single()`；23505 → 409 `集合名已存在: ${name}`；其它 `_dbError('创建集合失败', err)`（500 前缀）；返回行。
- `update(id,{name,description})`（256-278）：validate；update `{name, description, updated_at: nowISO}` `.eq('id').select(...).single()`；23505 → 409 同名；`!data`（PGRST116 时 error 先命中？代码先判 error 23505 再抛 `_dbError('更新集合失败', error)` → **若 `.single()` 0 行是 error PGRST116，会先抛 `更新集合失败: ...` 而非下文 404 分支**，无 error 时 `!data` 才 404 `集合不存在: ${id}`——quirk 以源码 264-277 为准）；返回行。
- `remove(id)`（283-298）：先查成员 `tick_count,event_count` 汇总 `scale={tokens,ticks,events}`；`delete().eq('id',id)`（不检查存在）；返回 `{id, removed: scale}`（级联删成员/ticks/events 由 DB FK）。
- `getDetail(id)`（301-319）：`case_collections.eq('id').single()` 错/无行 → 404 `集合不存在: ${id}`；成员 `select(id, token_address, platform, note, token_meta, sync_state, sync_error, sync_started_at, tick_count, event_count, tick_watermark_id, event_watermark_id, last_synced_at, added_at).eq('collection_id').order('added_at', asc).limit(10000)`；返回 `{...col, tokens}`；`_dbError('读取集合成员失败')`。
- `addToken(collectionId,{tokenAddress,note='',tags=[]})`（330-398）：
  - `_ensureSweep`；地址 normalize + tags normalize；集合存在性（`select('id, name').eq('id').single()` 无 → 404 `集合不存在: ${collectionId}`）。
  - 查 `wss_events.select('id, token_address, platform, payload, block_time',{count:'exact'}).eq('kind','token_create').eq('token_address', addr).limit(1000)`（**无序**）；错过 `_dbError('查询 token_create 失败')`；`count>1000` → 500 `token_create 事件行 N 超上限（数据形状异常，宁拒不漏）: ${addr}`；空 → **400** `wss_events 无该代币 token_create 事件（地址错误或采集未覆盖）——宁拒不漏，不走 experiment_tokens 兜底: ${addr}`；多行取 `block_time` 最早者（`new Date(row.block_time).getTime() < new Date(chosen.block_time).getTime()` 严格小于，tie 保留首行）；`platform ∉ CASE_PLATFORMS` → 500 **`token_create 行 platform 异常: ${chosen.platform}（${addr}）`**（**N18 补全 `（addr）` 后缀**）；`CASE_PLATFORMS=['fourmeme','flap','gang']` 仅历史只读兼容（§1.2.1）。
  - 先落标签（`case_token_tags.upsert(..., {onConflict:'token_address,tag', ignoreDuplicates:true})`；错 `_dbError('写入标签失败')`）；再查重复成员（`maybeSingle`；存在 → 409 `该代币已在本集合中: ${addr}`）；insert 成员 ⇒ 500 `_dbError('添加代币失败')`；成功 `enqueueSync(collectionId, addr)`（自动后台复制，不 await）返回 token 行（`201`）。
- `updateTokenNote(id, addr, {note})`（400-414）：normalize 地址；update note trim；错或无 data → `_dbError`? 代码 `if (error || !data)` → 404 `成员不存在: ${addr}`（注意 DB 错也误报 404，quirk）；返回 `{id, token_address, platform, note, sync_state, tick_count}`。
- `removeToken(id, addr)`（417-435）：normalize；查行 `tick_count,event_count`；无 → 404 `成员不存在: ${addr}`；delete（靠 FK 级联删 case_ticks/case_events）；返回 `{collectionId, tokenAddress: addr, removed:{ticks, events}}`。
- 标签族（444-616）：
  - `_fetchTagRowsByAddresses`：地址 50/批 `.in('token_address', batch).select('token_address, tag',{count:'exact'}).limit(10000)`；错 `_dbError('读取标签失败')`；count>10000 → 500 `标签行数 N 超拉取上限 10000（数据形状异常，fail-loud）`。
  - `getTagsForToken(addr)`（465-475）：normalize；select token_address,tag,created_at eq addr order created_at asc limit 10000；错 `_dbError('读取代币标签失败')`；返回 tag 字符串数组。
  - `addTokenTag(addr,{tag})`（478-486）：normalize 两者；upsert ignoreDuplicates；错 `_dbError('添加标签失败')`；返回 `{tokenAddress: addr, tags: await getTagsForToken}`。
  - `removeTokenTag(addr, tag)`（489-504）：查 `select('tag').eq(...).maybeSingle()` 无 → 404 `标签不存在: ${addr} / ${v}`；delete；错 `_dbError('移除标签失败')`；返回 `{tokenAddress,tags}`。
  - `listTags()`（510-529）：select tag,token_address count exact limit 10000；count>10000 → 500 `标签行数 ...`；聚合每 tag 去重 token 数 → `[{tag,tokenCount}]` 按 `tokenCount desc, tag.localeCompare` 升序。
    - **排序注记（DIV-M6-010，Lead 2026-12-25 接受）**：`tag.localeCompare` 依赖运行环境默认 locale/ICU；Rust 实现按确定性 UTF-16 码元序（`js::string_cmp_js`），跨 locale 差异非契约（先例 `DIV-M1-T3-001`）；混大小写/中文/emoji 平手排序以 W4 fixture 锁定。`getCollectionTags` 同。
  - `findTokensByTag(tag)`（535-589）：normalizeTag；select tag rows（eq tag, order created_at asc, limit 10000, count exact；超限 500 `标签命中行数 ...`）；500；地址去重后 50/批查成员归属（`case_collection_tokens.select('token_address, collection_id, sync_state, note').in(...).limit(10000)`；错 `_dbError('查询成员归属失败')`）；集合名补齐（`case_collections.select('id, name').in('id', colIds).limit(10000)`；错 `_dbError('查询集合名失败')`）；返回 `{tag, tokens:[{tokenAddress, taggedAt: r.created_at, collections:[{collectionId, collectionName, syncState, note}]}]}`（**tagRows 顺序=created_at asc**；未入集合 collections=[]）。
  - `getCollectionTags(id)`（595-616）：`_ensureSweep`；成员地址 limit 10000；`_fetchTagRowsByAddresses`；返回 `{tags:[{tag,count}] 排序同 listTags, tokenTags:{addr:[tags]}}`（tokenTags 排列顺序=标签行返回序）。
- 同步链（623-791）：
  - `enqueueSync(collectionId, addr)`（623-634）：key=`${collectionId}::${addr.toLowerCase()}`；已在 `_running` → `{queued:false,key}`；否则加入 `_running`，把 `_syncTokenGuarded(...)` 链到 `_chain.then(...).catch(warn)`；立即返回 `{queued:true,key}`。
  - `enqueueSyncAll(id)`（637-651）：`_ensureSweep`；查成员 `sync_state in ['pending','failed']`；逐个 enqueueSync 统计 `{queued,total}`。
  - `_syncToken(collectionId, addr)`（666-791）：
    1. 取成员行 `id, platform, sync_state, sync_started_at, tick_watermark_id, event_watermark_id`；`single()` 错/无 → **静默 return**（已被移除）。
    2. 租约守卫：若当前 `sync_state==='syncing'` 且 `sync_started_at` 存在，`leaseAge = Date.now()-new Date(...).getTime()`；`0 <= leaseAge < 600000` → warn `同步租约冲突让位` + return（不改状态）；否则可接管。
    3. 置 `{sync_state:'syncing', sync_started_at: nowISO, sync_error:null}`（不检查 error）。
    4. 事件步：`wss_events.select('id, kind, platform, payload, block_time',{count:'exact'}).eq('token_address', addr).in('kind',['token_create','graduation','token_quote_set']).gt('id', eventWatermark0).limit(1000)`（**无 order**）；错 throw `事件步查询失败: ...`；count>1000 throw `事件行 N 超上限 1000（数据形状异常，宁拒不漏）`；`evRows.length !== evCount` throw `事件步对账失配（无序页 X ≠ count Y）`；有行则 insert `case_events`（列 `source_event_id, collection_id, token_address, kind, platform, payload, block_time`；错 throw `case_events 写入失败: ...`）；更新 `event_watermark_id = max(ids)`。
    5. ticks 步：循环 `wss_price_ticks.select(16 列...).eq('token_address', addr).eq('platform', token.platform).gt('id', watermark).order('id',{ascending:true}).limit(500)`；错 throw `ticks 拉取失败: ...`；空 break；映射 `case_ticks` 行（`source_tick_id: Number(r.id)` + 全部列含 tx_hash/log_index/.../quote_token）；`upsert(rows,{onConflict:'collection_id,tx_hash,log_index', ignoreDuplicates:true})`（错 throw `case_ticks 写入失败: ...`）；`watermark = 本批末 id`；每批回写 `tick_watermark_id`；`copied += batch.length`；`copied >= 200000` throw `单次同步护栏 200000 行已复制 N 行——置 failed 保留进度，再次点击同步续传`；`batch.length < 500` break。
    6. 收尾：count exact 查 `case_ticks` and `case_events`（错分别 throw `tick_count 对账失败: ...` / `event_count 对账失败: ...`）；更新成员 `{sync_state:'synced', sync_error:null, sync_started_at:null, last_synced_at: nowISO, tick_count: tk||0, event_count: ec||0}`；log `同步完成: ... ticks=... events=...（本次复制 N）`。
    7. catch：成员更新 `{sync_state:'failed', sync_error: String(err.message||err).slice(0,500)}`（吞二次错误），rethrow（外层 `.catch` warn 链不断）。
  - `syncStatus(id)`（794-820）：`_ensureSweep`；成员 `select(token_address, sync_state, sync_error, tick_count, event_count, tick_watermark_id, event_watermark_id, last_synced_at).eq('collection_id').order('added_at',{ascending:true}).limit(10000)`；错 `_dbError('读取同步状态失败')`；summary `{total,synced,failed,pending,syncing}`（未知状态动态加键）；tokens 映射 `{tokenAddress,syncState,syncError,tickCount:Number||0,eventCount:Number||0,tickWatermarkId:Number||0,eventWatermarkId:Number||0,lastSyncedAt:running: _running.has(\`${collectionId}::${t.token_address}\`)}`；返回 `{summary,tokens}`。
  - `listDerivedExperiments(id)`（823-834）：`experiments.select('id, experiment_name, status, trading_mode, created_at').eq('config->backtest->>caseCollectionId', collectionId).order('created_at',{ascending:false}).limit(200)`（**列名 experiment_name**；注释 825-826 旧 `name` 列事故）；错 `_dbError('派生实验反查失败')`；返回行数组。
  - `_dbError(prefix, dbError)`（836-841）：`new Error(\`${prefix}: ${dbError.message}\`); e.status=500; e.cause=dbError`。
- **PostgREST wire（W4-B1；mirror `@supabase/postgrest-js`）**：`.upsert(rows, {onConflict, ignoreDuplicates})` → `on_conflict=<onConflict>`（无 onConflict 时缺省 `id`，URLSearchParams 编码如 `token_address%2Ctag`、`collection_id%2Ctx_hash%2Clog_index`）+ `Prefer: resolution=${ignoreDuplicates ? 'ignore' : 'merge'}-duplicates`；`insert`/`upsert` 当 body 为数组时追加 `columns="c1","c2"`（各行 `Object.keys` 按首现序去重并集，`"`→`%22`、`,`→`%2C`）；单对象 body 不产 `columns=`；mutation body 序列化走 JS 数字文本口径（`jsjson::stringify`，W3-B1）。
- **串行链的硬理由（不可擅自并发）**：`case_ticks.id=IDENTITY` 自有分配；同集合并发插入会使 IDENTITY 分配序≠提交序 → 回测 `headAnchor` 闭区间封闭后永久漏行（文件头 8-12；注释 152-153）。Rust 实现必保留 per-process 串行执行器（单一队列/单 worker），并保留租约/水位幂等；多进程/多实例并发不在基线保证内（OQ-7）。

### 6.3 W4 路由契约（`case-collections.routes.js`）

- `fail(res,error,fallbackStatus=500)`（29-32）：`status=error.status||fallbackStatus`；`{success:false,error}`。
- 固定子路径顺序约束：`/tags`、`/tags/:tag`、`/tokens/:tokenAddress/tags`、`/tokens/:tokenAddress/tags/:tag`、`/:id/tags`、`/:id/sync-status`、`/:id/derived-experiments` 必须在 `/:id` 之前（文件头 12-14；`_test_case_routes` A 段断言 route stack 顺序）。
- 路由 → service 映射（全部 `res.json({success:true,data:...})`，创建类 201）：
  - `GET /` → list；`POST /` body `{name,description=''}` → create（缺 name 由 service 400 `name 必填（非空字符串）`）201。
  - `GET /tags` → listTags；`GET /tags/:tag` → findTokensByTag；`GET /tokens/:tokenAddress/tags` → `{tokenAddress, tags}`（service getTagsForToken 返回数组，路由包装 `{tokenAddress: req.params.tokenAddress, tags}`）；`POST /tokens/:tokenAddress/tags` body `{tag}`：缺 tag 路由 400 `tag 必填`；成功 `{tokenAddress, tags}`（service 返回对象直接作 data）；`DELETE /tokens/:tokenAddress/tags/:tag`（fail fallback **404**，但 service 自己给 400/404）。
  - `GET /:id/tags` → getCollectionTags；`GET /:id/sync-status` → syncStatus；`GET /:id/derived-experiments` → listDerivedExperiments；`GET /:id` → getDetail（fail fallback 404）；`PUT /:id` body `{name,description=''}` → update；`DELETE /:id` → remove；`POST /:id/sync` → enqueueSyncAll（`{queued,total}`）；`POST /:id/tokens` body `{tokenAddress,note='',tags=[]}`：缺 tokenAddress 路由 400 `tokenAddress 必填`；成功 201；`PUT /:id/tokens/:tokenAddress` body `{note=''}` → updateTokenNote；`DELETE /:id/tokens/:tokenAddress` → removeToken；`POST /:id/tokens/:tokenAddress/sync` → `enqueueSync(id, addr)`（返回 `{queued,key}`，**该路由不校验集合存在也不校验地址形状**；`enqueueSync` 内部把地址 `String(tokenAddress).toLowerCase()` 用于 key 与任务执行）。
- 错误状态：service `err.status`（400/404/409/500）优先；`GET /:id` fallback 404（service 已 404）；`DELETE /tokens/.../tags/:tag` fallback 404；其它 fallback 500。

### 6.4 W4 测试/fixture/Rust 建议

- 测试：`_test_case_collections_service.cjs`（service 全面：校验器/列表聚合翻页/失败文案/同步链/租约/水位/对账/护栏/标签/派生）；`_test_case_routes.cjs`（A 段路由表顺序 + handler 直调；B/C 段错误映射、缺参 400）；`_test_case_token_tags.cjs`（标签归一/幂等/聚合排序）；`_test_backtest_case_channel.cjs`（M2 消费 case 表契约）。
- Fixtures：`fixtures/web/w4/case_service_fake_db.json`（内存 fake supabase，按调用序列断言表/过滤/顺序：list keyset 翻页、sync 事件/ticks keyset 批、水位回写、租约冲突、200k 护栏、count 对账失配）；`fixtures/web/w4/case_routes_http.json`（18 端点正/反例：201/400/404/409/500 + 文案）；`fixtures/web/w4/case_sync_serial.json`（多 token 入队顺序、`_running` 去重、链失败不断链）。
- 关键反例（必须 fixture）：`list()` 5,598 行成员被 max-rows 截断事故（注释 190-193）；重复标签 upsert 幂等；`addToken` 无 `token_create` → 400；同一 token 跨集合允许、同集合 409；`enqueueSync` 重复调用返回 queued:false；`enqueueSyncAll` 仅 pending/failed；`_ensureSweep` 重启标记 failed；`sync_started_at` 未来时间（leaseAge<0）不触发让位 guard（`leaseAge>=0 && <600000`，负值走接管）。
- Rust 模块（实现现状，M6 W4 共享核心切换交付记录）：`richer-web::w4::{mod,service,sync}` 已切为共享 `richer-analysis::case_collection` 核心的薄适配层——校验器/CRUD/标签/列表聚合/syncStatus/同步执行器/双水位/租约/串行队列/错误语义全部复用 `CaseCollectionService`（共享核心扩展：`SelectSpec.order_before_filters`、`find_tokens_by_tag` 插入序、`get_detail/update/add_token` checked ToString、`OwnedCaseCollectionService` + `dequeue_job/complete_job` 宿主 worker 驱动）；web 侧只保留 `WebDbRepo`（`WebDb`→`CaseCollectionRepo`，db_calls 调用序逐位一致）、`WebLogger`/`CoreClock` 适配与单后台 worker 线程；`CaseSyncRunner` 委托共享 `sync_token`。依赖：`richer-web` 依赖 `richer-analysis`（既有 workspace path dep），**不依赖** `richer-backtest`；`richer-analysis` 不依赖 web/engine。W4 fixtures 264 与 `case_collection_w4_parity` 150 全绿。`test-fixtures` 使用内存 repo fake，零网络。内部并发注记：W4 API 服务调用在单 mutex 下串行（任务执行不持锁），旧实现无锁并发 DB 查询。
- 测试名建议：`web::w4::case_validation_pure`、`web::w4::case_list_pagination_guard`、`web::w4::case_sync_state_machine`、`web::w4::case_tags_aggregation`、`web::w4::case_routes_matrix`。

---

## 7. W5 · 钱包 / 执行器 / 手工交易 / 持有者 / 交易者分析（29 路由）

### 7.1 钱包管理（`web-server.js:1359-1521` + `WalletDataService.js`）

**JS quirk（必须复刻）**：`WalletDataService` 内部全部 `catch` 吞错返回安全值（`getWallets→[]`、`getWalletById→null`、`updateWallet→null`、`deleteWallet→false`、`deleteWalletByAddress→false`、`getWalletByAddress→null`）或结构化结果（`createWallet→{success:false,alreadyExists,...}|{success:false,error}`），而路由层**无条件包 `{success:true,data:...}` / `{success:true}`**：

| 路由 | 输入校验/行为 | 响应（逐字） |
|---|---|---|
| `GET /api/wallets`（1359-1370） | `walletService.getWallets()`：`wallets.select('*').order('id',{ascending:false})`；DB 错→`[]` | 200 `{success:true,data:[...]}`（DB 错也是空数组） |
| `POST /api/wallets`（1373-1391） | body `{address,name,category}`；`!address` → 400 `{success:false,error:'钱包地址不能为空'}`；`createWallet`（61-97）：insert `{address, chain:chain||'bsc', name:name||null, category:category||null}` `.select().single()`；重复（`unique constraint`/`duplicate key`/`23505`）→ 调 `getWalletByAddress(address, chain)` 返回 `{success:false,alreadyExists:true,data:existing}`；其它错 `{success:false,error:msg}` | 200 `{success:true,data: wallet}`（**重复/失败也 success:true 包在 data 里！**） |
| `PUT /api/wallets/:id`（1394-1405） | body `{name,category}` → `updateWallet(id,{name,category})`：`update(updates).eq('id').select().single()`；错→null | 200 `{success:true,data: row|null}`（不存在/错也是 200 data:null） |
| `POST /api/wallets/batch-delete`（1409-1428） | body `addresses` 非数组/空 → 400 `{success:false,error:'钱包地址列表不能为空'}`；`deleteWalletsByAddresses`（163-192）：逐地址 `getWalletByAddress`（不存在 notFound++；否则 `delete().ilike('address', address)` 成功 deleted++，异常仅 log）；返回 `{deleted,notFound}` | 200 `{success:true,message:\`已删除 ${deleted} 个钱包${notFound>0?\`，${notFound} 个未找到\`:''}\`,data:{deleted,notFound}}` |
| `DELETE /api/wallets/address/:address`（1432-1458） | `getWalletByAddress(address)`（195-225：ilike address + eq chain 'bsc'；PGRST116→null；错→null 吞）；!existing → 404 `{success:false,error:'钱包不存在'}`；`deleteWalletByAddress`：`delete().ilike('address', address)`（**不按 chain 过滤**）→ 吞错 false 但路由不回读 | 200 `{success:true,message:'钱包已从黑名单中删除'}`（删除失败也 success） |
| `DELETE /api/wallets/:id`（1462-1469） | `deleteWallet(id)`：`delete().eq('id',id)` 吞错 false | 200 `{success:true}`（失败也是） |
| `POST /api/wallets/add-single`（1473-1520） | body `{address,name,category}`；`!address` → 400 `钱包地址不能为空`；先 `getWalletByAddress(address)` 存在 → 200 `{success:true,message:'钱包已存在',data:existing,alreadyExists:true}`；否则 `createWallet({address,name:name||'流水盘钱包',category:category||'pump_group'})`；若 `result.alreadyExists` → 同已存在响应；若 `result.success===false` → 500 `{success:false,error: result.error||'创建钱包失败'}`；否则 200 `{success:true,message:'钱包已添加',data:result.data}` | 见左 |
| `GET /api/wallets/:address`（3170-3183） | `wallets.select('address, name, category, chain').eq('address', req.params.address).limit(1)`（**精确等值，非 ilike**）；错 500；无行 `data:null` | 200 `{success:true,data: row||null}` |

- 既有事故/边界：`add-pump-group`/`add-good-holders` 采用 `bulkCreateWallets` 逐个 insert 捕获重复（`errors` 计数不展示；`skippedWallets` 返回 `[{address, existingCategory:'duplicate'}]`）。

### 7.2 代币持有者（`web-server.js:1672-1836` + `TokenHolderDataService.js`）

- `TokenHolderDataService.getTokenHolders(tokenAddress)`（18-168）：
  1. `token_holders.select('id, token_address, experiment_id, holder_data, snapshot_id, checked_at, created_at').eq('token_address').order('checked_at',{ascending:false})`；查询错 throw `查询快照失败: ${msg}`；无快照返回 `{token_address, creator_address:null, snapshots:[], stats:{total_snapshots:0,total_holders:0,blacklisted_holders:0}}`。
  2. 查 creator：`experiment_tokens.select('raw_api_data').eq('token_address').limit(1).maybeSingle()`；`raw_api_data` 字符串先 `JSON.parse`；取 `creator_address||null`；此步异常仅 console.log 吞。
  3. 实验名：`experiments.select('id, name').in('id', experimentIds)`（**行号 70**；无 error 检查）——**表无 `name` 列（§3.8），PostgREST 报错被吞 → `experimentMap` 恒空 → 快照 `experiment_name` 回落 `experiment_id.substring(0,8)`**（69-75；OQ-6 已闭合：复刻现状，不修列）。
  4. 收集所有 holder 地址 → `wallets.select('address, category, name').in('address', Array.from(set))`（无分批；地址可能超 8KB/1000 行限制——潜在坑，fixture 覆盖小集）；建 `walletCategoryMap`（lower）。
  5. 组装每 snapshot（120-154）：holder 映射为 `{address: holder.address||holder.holder||'', holder: holder.holder||'', balance_ratio: holder.balance_ratio||'', balance_usd: holder.balance_usd||'', main_coin_balance: holder.main_coin_balance||'', category: walletInfo?.category||null, wallet_name: walletInfo?.name||''}`；`blacklistedCategories=['dev','pump_group','negative_holder']`；`blacklisted_count = holders.filter(h=>h.category && blacklistedCategories.includes(h.category)).length`；snapshot 输出 `{id, experiment_id, experiment_name: snapshot.experiment_id ? (experimentMap[snapshot.experiment_id] || snapshot.experiment_id.substring(0,8)) : '收集阶段', checked_at, created_at, snapshot_id, holders, holders_count: holders.length, blacklisted_count}`；返回 `{token_address, creator_address, snapshots: processedSnapshots, stats:{total_snapshots: snapshots.length, total_holders, blacklisted_holders}}`。
  - 异常 catch 打印并 rethrow（路由 500）。
- `getTokenList(experimentId=null)`（172-211）：`token_holders.select('token_address')`（可选 `.eq('experiment_id', experimentId)`），order `checked_at desc`，1000/页 `range` 循环（`hasMore = data.length===pageSize`）；返回去重 `Array.from(Set)`（**顺序=首次出现顺序**）；错 throw `查询代币列表失败: ${msg}`。
- 路由：
  - `GET /api/token-holders/:tokenAddress`（1672-1683）：`!tokenAddress` 400 `代币地址不能为空`（路径参数恒非空，实际不可达）；成功 `{success:true,data}`；错 500。
  - `GET /api/token-holders`（1687-1695）：query `experiment`（可选）→ `getTokenList(experiment||null)`；`{success:true,data: [...]}`；错 500。
  - `POST /api/token-holders/add-pump-group`（1699-1773）：body `{holders,snapshotDate}`；`!holders || !Array.isArray(holders)` → 400 `持有者数据格式错误`；排除 LP 地址（lower）`['0x5c952063c7fc8610ffdb798152d69f0b9550762b','0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0']`；筛选：`balance_ratio` undefined/null → 仅要求 address 非空；否则 number 直接用，字符串去 `%` trim 后 `parseFloat||0` 再 `/100`；保留 `ratio > 0.0005`（0.05%）；`targetWallets` 空 → 200 `{success:true,message:'没有符合条件的新钱包需要添加',data:{success:0,skipped:0,wallets:[]}}`；`dateStr = snapshotDate ? new Date(snapshotDate).toISOString().split('T')[0].replace(/-/g,'') : new Date().toISOString()...`（非法日期 → RangeError → catch 500 `{success:false,error:...}`）；`walletName = \`流水盘钱包群-${dateStr}\``；批量建 `{address, name: walletName, category:'pump_group'}`；成功 200 `{success:true,message:\`成功添加 ${success} 个钱包，跳过 ${skipped} 个已存在的钱包\`,data:{success,skipped,skippedWallets,walletName,wallets: details}}`；错 500。
  - `POST /api/token-holders/add-good-holders`（1777-1836）：同构但不按 balance_ratio 筛（全部非 LP 非空地址）；`walletName = \`好持有者-${dateStr}\``；category `'good_holder'`；message ``成功添加 ${success} 个好持有者，跳过 ${skipped} 个已存在的钱包``。

### 7.3 执行器 / 手工交易 / live-wallets（M5 权威引用）

- **契约权威**：`specs/richer-engine/traders-live.md` §4.10.3（`ExecutorService`/`executors.routes.js`/`/api/live-wallets`）与 §4.8.9（`manual-trades.routes.js`）。M6 实现 HTTP 路由/校验/响应/DB 调用，**逐条按该 spec 的字段、校验、错误文案与状态码**；本文不重复其完整清单，只列 M6 集成注意：
  - `Executors` 5 端点：`GET /`（`{success:true,data}` 安全列）、`GET /:id`（404 `执行器不存在`）、`POST /`（201；校验 `name 必填`、`address 必须是 EVM 地址（0x + 40 hex）`、`auth_token 必填（明文私钥或密文）`、`reserve_native 必须为非负数（BNB）`）、`PUT /:id`（校验收窄、`auth_token` 缺省/空串不修改）、`DELETE /:id`（关联 live 实验 → 400 + `linked` 清单）。`SAFE_COLUMNS` 永不含 `auth_token`（`ExecutorService.js:14`）。
  - `manual-trades` 4 端点：Post 201 + warning；GET 50 条列集固定；两 lock 端点仅更新 `experiment_tokens.manual_sell_locked / manual_buy_locked` 并回读单行。**web 绝不直接发交易**；引擎 2s 轮询 CAS 消费（M5 §4.8.9）。
  - `GET /api/live-wallets`（609-634）：`experimentFactory.list({tradingMode:'live', limit:200})` → 遍历 `wallet=exp.config?.wallet`；`!wallet?.address || wallet?.executorId` skip；lower 去重（保留最新，list 倒序）；输出 `{experimentId, experimentName: exp.experimentName || exp.config?.name || exp.id, address, source: wallet.privateKey ? 'eoa' : 'baw'}`；**不返回私钥/密文**；错 500。`source='baw'` 仅可能出现在历史行（Rust 不创建 BAW/address-only 钱包，§1.2.1/B6）。
  - `ExperimentEventService` 写库契约（M5 §4.10.4）由 M5 引擎调用；Web 只读 `/api/events`（W7）。
  - `CryptoUtils` 加密/解密（M5 §4.10.2）：executor 写入时嗅探 `0x`+64 字符（`isEvmPlainPrivateKey`，`ExecutorService.js:17-19`）→ `new CryptoUtils().encrypt(...)`；缺 `ENCRYPTION_KEY` 的既有行为（临时 key）按 M5 安全契约：Rust 解密缺 key 必失败；加密需固定 key（见 §2.1/OQ-16）。

### 7.4 交易者持仓分析 `POST /api/trader/:address/analyze-position`（3188-3198）

- 路由：`new PositionAnalysisService().analyzeWallet(req.params.address)`；`!result.success` → 500 透传 `result`；成功 200 `{success:true,data}`；异常 500 `{success:false,error:e.message}`。
- `analyzeWallet(address)`（`PositionAnalysisService.js:605-651`）：
  - `address` 必填否则 throw `address 必填`；
  - lazy require `TpaGateService`（`src/market-analysis/tpa-gate`，owner `richer-analysis/tpa-sell-gate.md`）与 `wallet-scorer`（owner `richer-analysis/wallet-profile-scoring.md`）；`new TpaGateService({walletScore:{enabled:true}}, {})`；`now = Clock().now_ms()`；`await analyzer._fetchAndBuildProfile(address, now, {collectBreakdown:true})`（**实时全历史 ticks 画像**；离线体系已退役 `offlineProfile=null`）；`incrementalProfile = breakdown?.inc ? analyzer._packProfile(breakdown.inc,{source:'realtime'}) : null`；
  - **步骤顺序（N6 修正）**：先 `scoreProfile(merged)`（失败 `console.warn` 吞 → null）→ **之后**才查 DB `wallets.select('category,tags').eq('address',address).limit(1)`（无 `.single()`；查询 error 未检查，`w` 非数组/空 → 跳过）并将 `w[0].tags`/`w[0].category` **仅在 `mergedProfile.tags == null` / `mergedProfile.category == null` 时**写入 `mergedProfile`（`w[0].tags || null` / `w[0].category || null`）→ 最后 `classifyHolderDetail(mergedProfile)`（失败 warn → null）。**⚠`scoreProfile` 使用 DB 合并前对象（tags/category 尚未注入），`classifyHolderDetail` 才看到合并后对象——必须逐位复刻，不得调序**。
  - 返回 `{success:true, data:{address, analyzedAt: new Date().toISOString(), offline:null, incremental, profile: mergedProfile, score, nature}}`（`analyzedAt` 在 `_fetchAndBuildProfile` 之后取 nowISO；`profile` 为合并后对象）；catch 返回 `{success:false,error}`。
- 依赖：**M3 `TpaGateService`/`wallet-scorer`**（owner=`richer-analysis`：`tpa-sell-gate.md` §3.2 与 `wallet-profile-scoring.md` r2；不重复实现/定义）；Web 只做 HTTP 包装。性能：`_fetchAndBuildProfile` 查 `wss_price_ticks` 全历史该钱包（按 `sender_address || trader_address`）；本地大钱包可能慢/受索引依赖（trader 详情页记忆）。Rust 需注入 Clock 并复用 richer-analysis 实现；fixture 注入 fake ticks/profile（零 DB）。
- 测试锚：`_test_trader_trades.cjs` 测的是 W6 服务（见 §8.6）；`analyzeWallet` 无直接单测（跨 `_test_tpa_gate` 等）。

### 7.5 W5 测试/fixture/模块

- 测试：`_test_executors_routes.cjs`（服务+路由：嗅探/加密/不回传密文/PUT 语义/删除关联）、`_test_manual_trade_queue.cjs`（M5 权威，含路由列名 `experiment_name` 事故 T11.10）、`_test_live_executor_loading.cjs`、`_test_live_dual_platform.cjs`（创建路由 live 校验相关）、`_test_wallet_profile_builder`/`_test_wallet_scorer`（M3 TPA 侧）。
- Fixtures：`fixtures/web/w5/wallets_routes.json`（含 200/400 分支与 DATA 包装 quirk）；`fixtures/web/w5/token_holders_fake_db.json`（含 `experiments.select('id,name')` 错误路径的 experimentMap 为空与 `experiment_name` 回落）；`fixtures/web/w5/add_pump_good.json`（balance_ratio 字符串/数字/LP 排除/空集/非法日期）；`fixtures/web/w5/executors_routes.json` + `manual_routes.json`（可复用 M5 规格列出的 fixture 用例）；`fixtures/web/w5/live_wallets.json`；`fixtures/web/w5/analyze_wallet.json`（fake TpaGateService/profile/score/nature；**N6：`scoreProfile` 入参为 DB 合并前对象（tags/category 未注入），`nature` 入参为合并后对象；DB 合并仅补 null 不覆盖既有；`wallets` 查询 error 吞**）。
- Rust 模块：`richer-web::routes::{wallets, token_holders, executors, manual_trades, live_wallets, trader}`；`services::{wallet_repo, token_holder_service, executor_service}`（executor 契约可复用 `richer-engine` 的 `executors.rs` 纯逻辑/加密 trait，见 M5；Web 只做路由+repo）；`CryptoUtils` 经 trait 注入（`richer-engine` 幂等实现，避免双份加密）。
- 依赖：`richer-engine`（CryptoUtils/ExecutorService 契约、manual 队列语义）、`richer-analysis`（analyze-position）、`richer-supabase`、`richer-core`、`richer-config`。
- **标记形状对象语义（B5，W5）**：`{"$jsNonFiniteNumber":"Infinity"}` / `{"$jsUndefined":true}` 形状的用户对象在 W5 body 解析、DB INSERT/UPDATE 载荷与响应中均按普通对象原样保留（不做标记解码）；真实 `1e400` 按 `JSON.stringify` 语义在 DB/响应边界落 `null`，需 `String(1e400)="Infinity"` 的强转场合保持一致。
- 测试名建议：`web::w5::wallets_crud_quirk_matrix`、`web::w5::token_holders_merge`、`web::w5::add_pump_group_filter`、`web::w5::executors_routes_matrix`、`web::w5::manual_trades_routes_matrix`、`web::w5::live_wallets_dedup`、`web::w5::analyze_wallet_wrap`。

---

## 8. W6 · 图表与代币全局读（13 路由）

### 8.1 `GET /api/ticks`（2792-2850）

- 契约见 §3.7。补充输出字段顺序/类型：
  - 查询列固定 `'block_time, block_number, price_usd, price_bnb, bnb_amount, token_amount, trade_type, trader_address, sender_address, tx_hash'`（2804）；DB 行透传（numeric 可能字符串）。
  - `withinSeconds`：`Number(q.withinSeconds)`，仅有限正数生效；先查首 tick（同过滤、order block_time asc、limit 1）；若查到 → `windowEnd = new Date(new Date(firstTick.block_time).getTime() + winSec*1000).toISOString()` → 追加 `.lte('block_time', windowEnd)`。首 tick 查询的 `error` 未检查（若错则静默跳过上界）。
  - 响应：`{success:true, data: rows, pagination:{total: count||0, limit: pageLimit, offset: pageOffset}}`；无 `count` 顶层键。
  - 错误：缺 tokenAddress → 400 `缺失必需参数: tokenAddress`；DB 错 → 500 `{success:false,error:error.message}`。
  - 前端消费：`experiment_signals.js`/`token-ticks.js` 的分页/窗口补拉（`/api/ticks?tokenAddress&from&to&limit&offset`）；`_test_signals_window_ticks.cjs` 锁前端窗口补拉口径。

### 8.2 Holder/价格时序（3036-3138 + 纯函数模块）

- 两条端点均：
  - 必填 `tokenAddress` → 400 `{success:false,error:'缺少必需参数: tokenAddress'}`。
  - `PAGE=5000`、`MAX_ROWS=500000`；循环分页（§3.7）；`count = Number.isFinite(count) ? count : null`（JS `count` 可能 null）；`offset += page.length`；**顺序（N4 修正，源码 3064-3073 / 3118-3127）：push → offset 推进 → `if (!page.length || (total!==null && rows.length>=total)) break` → `if (rows.length > MAX_ROWS)` 返回 400** `{success:false,error:\`token ticks 行数超护栏 500000（已拉 ${rows.length}），拒绝重建\`}`。**护栏在终止判断之后**：若该页已拉满 total 先 break 返回 200；只有尚未达到 total/未完页且累计 >500000 才报 400。边界 fixture 见 §3.9。
- **holder-series**（3036-3084）：
  - 查询列 `'block_time, block_number, log_index, trade_type, token_amount, bnb_amount, sender_address, trader_address'`（3054），**不过滤 price_outlier/price_usd**（全行）；`eq('token_address').order('block_time',asc).range(offset,offset+4999)`，count exact。
  - `buildHolderSeries(rows, {minTickBnb=0.001, maxPoints=2000})`（`holder-series.js:37-85`）：
    1. 过滤：`!((Number(row.bnb_amount)||0) >= minTickBnb)` → 跳过（**尘阈值同向同界**，恰好等于保留；NaN/负/缺失跳过）；`wallet = row.sender_address || row.trader_address || null`（空串也 falsy）；无 wallet 跳过；`tokenAmount = Number(row.token_amount)||0`，`!(tokenAmount>0)` 跳过；`t = new Date(row.block_time).getTime()` 非有限跳过。
    2. 排序：`usable.sort((a,b) => (a.blockNumber - b.blockNumber) || (a.logIndex - b.logIndex))`；`block_number`/`log_index` 为 null/undefined → `-1`；**JS stable sort**（Node 23；同 (block,log) 保持拉取序）。Rust 必须稳定排序（按原序 tie）。
    3. 重放：`net` Map；`delta = isBuy ? tokenAmount : -tokenAmount`（`isBuy = trade_type === 'buy'`；其它类型按卖处理）；`prev = net.get(w)||0`；`cur=prev+delta`；跨 0 `prev<=0 && cur>0` → holders++；`prev>0 && cur<=0` → holders--；每 usable tick push `{t, holders}`（同 t 多行各自成点）。
    4. 降采样 `_downsample(points, maxPoints)`（88-96）：`!(maxPoints>0) || len<=maxPoints` 原样；`step=Math.ceil(len/maxPoints)`；取索引 `step-1, 2*step-1, ... < len`（**段尾**）；若最后一个已取点 !== `points[len-1]` 再追加末点（对象引用比较）。无上限 `maxPoints` 由端点缺省 2000。
    5. 返回 `{points, totalRows: rows.length, holders: holders 终值}`（totalRows=原始行数含被过滤行）。
  - 端点响应：`{success:true, data: series.points, meta:{totalRows: series.totalRows, holders: series.holders}}`；log info `holder-series 重建: ...`；错误 500。
- **price-series**（3089-3138）：
  - 查询列 `'block_time, price_usd'`（3106）+ `price_outlier=false` + `price_usd IS NOT NULL` + `order block_time asc`，count exact。
  - `buildPriceSeries(rows,{maxPoints=2000})`（`price-series.js:28-47`）：**不排序**（拉取序即合同：须按 block_time 升序传入）；`raw = row.price_usd`；`null/undefined/''` 跳过（显式挡 `Number(null)=0`）；`p=Number(raw)` 非有限跳过；`t=new Date(block_time).getTime()` 非有限跳过；`pts.push({t,p})`；同样 `_downsample`（51-59）；返回 `{points, totalRows: rows.length}`。
  - 端点响应：`{success:true, data: series.points, meta:{totalRows: series.totalRows}}`；错误 500。
- 测试锁：`_test_holder_series_rebuild.cjs`（A 节对拍 FA 真身口径 bit 一致；B 节边界：尘阈值恰等、负/零 token、COALESCE、双 NULL、净卖穿 0、排序 tie/NaN block/log、降采样段尾/保末点）；`_test_price_series_rebuild.cjs`（null/空串/NaN/非有限价跳过、`p=0` 保留、降采样同款、101 点 max10 的余段形状）。
- Rust 放置建议：`richer-web::services::series::{holder_series, price_series}`（纯函数 + fixture 对拍）；如 `richer-core` 暂无对应，先留 `richer-web` 纯模块，避免把 web 展示逻辑拖入 core/analysis。数值转换沿用 `richer-core::jsnum`（`Number`/`f64` 语义）。

### 8.3 Roster 与 token profiles（2858-3030）

- `GET /api/rosters/famous-wallets`（2858-2893）：
  - 路径 `config/rosters/famous-copy-wallets.json`（必存在）+ `config/rosters/famous-wallet-profiles.json`（可选）。
  - `fs.statSync(rosterPath)` 失败 → 500 `{success:false,error:error.message}`（日志 `读取 famous 名单失败`）；缓存键 `${rosterStat.mtimeMs}|${profilesStat?profilesStat.mtimeMs:'none'}`；文件变化重载（mtime 毫秒）。
  - 解析：`wallets = Array.isArray(parsed.wallets) ? parsed.wallets.map(w=>String(w).toLowerCase()) : []`；`profiles = parsedProfiles?.profiles` 为对象时原样，否则 `{}`；`behavior`/`behaviorTaxonomy` 须 plain object（非数组）否则 `{}`；`version = parsed.version || null`；payload 不含内部 `cacheKey`（解构剔除）。
  - 响应：`{success:true,data:{version,wallets,behavior,behaviorTaxonomy,profiles}}`；**缺 profiles 文件不报错**（`profiles:{}`）。
  - 消费方：signals 页/token-ticks 页 famous 标记（`famous_behavior.js` 读取 `behavior`/`behaviorTaxonomy` 渲染分组浮框，`_test_famous_behavior_tooltip.cjs` + `tmp-famous-group-tooltip-realdom.cjs`）。
- `GET /api/rosters/smart-money-wallets`（2901-2945）：
  - 路径 `config/rosters/smartmoney-accum.json`；**文件缺失 → 200 `{success:true,data:{wallets:[],profiles:{},meta:{reason:'file_missing'}}}`**。
  - 读文件解析：`sources = (parsed.sources && typeof==='object') ? parsed.sources : {}`；`smartSrc = (sources.smartmoney && typeof==='object') ? sources.smartmoney : {}`；`kolSrc` 同理；遍历 `Object.entries(smartSrc)`：`w=String(addr).toLowerCase()`；push w；`profiles[w]={twitterUsername: info?.twitter||null, name: info?.name||null, tags: Array.isArray(info?.tags)? info.tags:[], hits: Number(info?.hits)||0, usd: Number(info?.usd)||0, lastSeen: info?.lastSeen||null}`；缓存键 `stat.mtimeMs`；`meta={snapshots:Number(parsed.snapshots)||0, startedAt: parsed.startedAt||null, smartmoney: Object.keys(smartSrc).length, kol: Object.keys(kolSrc).length}`（**wallets 顺序=JSON 对象键枚举序**，字符串地址键插入序；Rust 需按 JSON 文档顺序保序——用 `IndexMap`/有序解析，不能 HashMap 迭代）。响应 `{success:true,data:{wallets,profiles,meta}}`；错误 500。
- `GET /api/rosters/arb-bot-wallets`（2952-3002）：
  - `ARB_BOT_TAGS = new Set(['arbitrager','sandwich_bot','wash_trader'])`；TTL `10*60*1000` ms；缓存挂 `this._arbBotRosterCache`。
  - DB（service key）分页：`gmgn_wallet_profiles.select('address,tags,buy_count,sell_count,token_num,winrate,realized_profit').order('address',{ascending:true}).limit(1000)`；游标 `gt('address', after)`；`data.length<1000` 停；`after=data[last].address`；保留 `Array.isArray(r.tags) && r.tags.some(t=>ARB_BOT_TAGS.has(t))` 的行；`w=String(r.address||'').toLowerCase()` 非空才 push；`profiles[w]={tags: r.tags.filter(t=>ARB_BOT_TAGS.has(t)), buyCount:Number(r.buy_count)||0, sellCount:Number(r.sell_count)||0, tokenNum:Number(r.token_num)||0, winrate: Number.isFinite(Number(r.winrate))?Number(r.winrate):null, realizedProfitUsd: Number.isFinite(Number(r.realized_profit))?Number(r.realized_profit):null}`。
  - `payload={wallets,profiles,meta:{source:'gmgn_wallet_profiles',tags:[...ARB_BOT_TAGS]}}`；写缓存；info 日志；响应 `{success:true,data:payload}`。
  - **失败 fail-open**：catch 日志后 **200** `{success:true,data:{wallets:[],profiles:{},meta:{reason:'load_failed'}}}`（不阻塞页面）。
- `POST /api/tokens/profiles`（3009-3030）：
  - body `addresses` 非数组→`[]`；去重、仅字符串且非空、trim、过滤空、`slice(0,2000)`；空 → **200** `{success:true,data:{},count:0}`。
  - `getTokenProfilesByAddresses`（`ExperimentDataService.js:1153-1179`）：200/批并发 8 `.in('token_address', batch)` select 6 列；DB 错 catch 返回空 Map（**失败静默**）。
  - 输出映射：每命中地址 `{max_change_percent: p.max_change_percent ?? null, category: p.category ?? null}`；响应 `{success:true,data:<map>,count:Object.keys(data).length}`；错误 catch 500 `{success:false,error,data:{}}`。

### 8.4 Buy Point 测试集（2772-2790 + `BuyPointSetService.js`）

- `GET /api/buy-point-sets`（2772-2779）：`BuyPointSetService.listSets()`：
  - `SETS_DIR = <repo>/scripts/buy-point/sets`；目录不存在 → `[]`。
  - 遍历 `*.json`；跳过名以 `-ticks` 结尾；若名以 `-signals` 结尾且同名去掉 `-signals` 后的 `<base>.json` 存在 → 跳过（伴生信号文件不是 set；无 base 的 `-signals` 是真 set 照列，27-29）。
  - JSON 解析成功 → `{name, builtAt: doc.builtAt||null, points: Array.isArray(doc.points)?doc.points.length:0, tokens: doc.counts&&doc.counts.tokens||0, source: doc.sampleRule&&doc.sampleRule.source||null}`；解析失败 → `{name, builtAt:null, points:0, tokens:0, source:null, error:'解析失败: '+e.message}`（不抛）。
  - 排序：`String(b.builtAt||'').localeCompare(String(a.builtAt||''))`（降序；空置后；locale 语义如 Node 23 默认 — 迁移按 `richer-core/js-numeric` 约定或记录 divergence）。
  - **排序注记（DIV-M6-012，Lead 2026-12-25 接受）**：按 `DIV-M1-T3-001`/`DIV-M6-010` 先例，Rust 使用确定性 UTF-16 码元序降序（js::string_cmp_js），跨 locale 差异非契约；ISO `builtAt` 两种语义等价，unit 锁定非 ISO 确定性序。
  - 响应 `{success:true,data:sets}`；错误 500（目录读失败等）。
- `GET /api/buy-point-set`（2781-2790）：query 必填 `set`，缺失 400 `{success:false,error:'缺少必需参数: set'}`；`getSet(set, token||null)`：
  - `assertSetName(name)`：`!/^[\w.-]+$/.test(String(name||'')) || includes('..')` → error.status=400 `set 名非法: ${name}`（**路径穿越防线**）。
  - `file = SETS_DIR/<name>.json`；不存在 → error.status=404 `set 不存在: ${name}`；读 JSON；`tokenFilter` 给时（lower）→ `doc.points = points.filter(p => String(p.tokenAddress||'').toLowerCase() === k)`；若 `<name>-signals.json` 存在 → 读并 `doc.signals = (sigDoc.marks && sigDoc.marks[k]) || []`（缺文件=无 signals 键）。
  - 响应 `{success:true,data:doc}`；错误 `status = e.status||500`，body `{success:false,error:e.message}`。
- 注意：`BuyPointSetService` 与 `scripts/buy-point/sets` 内容属本地研究工件；Rust 用可配置 `sets_dir`，fixture 放临时目录。

### 8.5 `GET /api/token-ticks/info`（3142-3164）

- query 必填 `token`（缺失 400 `缺少必需参数: token`）；`experiment_tokens.select('token_address, token_symbol, creator_address, platform, blockchain, discovered_at, experiment_id').eq('token_address', token).order('discovered_at',{ascending:false}).limit(1)`；DB 错 500；返回 `{success:true, data: data?.[0] || null}`。

### 8.6 `GET /api/trader/:address/trades`（3201-3294）与 `trader-trades.js`（**契约冲突，OQ-5**）

- **当前 web-server 内联实现**（基线真实 HTTP 行为）：
  - `address = req.params.address`（**不做 EVM 地址校验**；直接拼入 `.eq('trader_address', address)`）；
  - PAGE=1000；MAX_ROWS=10000；循环：若 `all.length>=MAX_ROWS` → `truncated=true; break`；`wss_price_ticks.select('block_time, token_address, trade_type, bnb_amount, price_usd, experiment_id, tx_hash, platform').eq('trader_address', address).eq('price_outlier', false).order('block_time',{ascending:false}).range(offset, offset+999)`；DB 错 → **500** `{success:false,error:error.message}`；空停；`data.length<PAGE` 停；offset+=1000；`trades=all.slice(0,10000)`。
  - tokenSymbols/tokenPlatforms：对 trades 的 token 去重，200/批 `.in('token_address', batch)` 以 `Promise.all` 全批并发（无并发上限，N5）查 `experiment_tokens.select('token_address, token_symbol, platform, discovered_at').order('discovered_at',{ascending:false})`；**按顺序遍历所有结果，各自只记首次非空值**（`if (row.token_symbol && !tokenSymbols[addr])`）；批查询失败 warn 不影响。
  - `tokenClassifications = await new PositionAnalysisService().getTokenProfileByAddresses(tokenSet)`（200/批，返回 `{address:{category,source,maxMcap,classifiedAt}}` 形状——以 service 实现为准，失败降级空 map）。
  - `experimentInfo`：experiment ids 200/批 `.in('id', ...).select('id, experiment_name, trading_mode')` → `{ [id]: {name: experiment_name, mode: trading_mode} }`。
  - 响应：`{success:true, traderAddress: address, total: trades.length, truncated, tokenSymbols, tokenPlatforms, tokenClassifications, experimentInfo, data: trades}`；错误 500。
- **`trader-trades.js`（被 `_test_trader_trades.cjs` 锁定但未被 web-server require）**：
  - 口径：`wallet = sender_address || trader_address`（`walletTicksFilter(address) = \`and(sender_address.is.null,trader_address.eq.${address}),sender_address.eq.${address}\``）；`SELECT_COLS` 含 `id`（`'id, block_time, token_address, trade_type, bnb_amount, price_usd, experiment_id, tx_hash, platform'`）；`assertEvmAddress` 400 `非法钱包地址（须 0x + 40 位 hex）`；`id` 倒序 keyset（`.order('id',desc).limit(lim)` + `.lt('id', lastId)`），`price_outlier=false`；statement timeout → error message `查询超时：按钱包地址检索交易记录未能按时完成`（code `statement_timeout`）；取回后按 `block_time` 稳定倒序（同刻保 id 倒序）；上限 `DEFAULT_MAX_ROWS=10000`；返回 `{trades,truncated,pages}`；另导出 `ADDR_INDEX_HINT`、`WALLET_CALIBER='sender_address || trader_address'`。
  - 注释说明 2026-11-30 事故：`trader_address` 无索引 + `ORDER BY block_time DESC` 全表扫 → timeout；且 trader 口径漏聚合路由交易。
- **OQ-5（已闭合，单一默认）**：CLAUDE.md 与 `_test_trader_trades.cjs` 声称 HTTP 路由使用 `trader-trades.js`，但基线 `web-server.js:3201-3294` 仍是内联旧实现且全仓库无 `require('.../trader-trades')`（grep 确认）。**默认口径 = 复刻基线内联旧实现**（`trader_address` 等值 + `.order('block_time', desc)` + 无 EVM 校验，W6 fixture 唯一可录制）；`trader-trades.js` 新口径（`wallet=sender_address||trader_address`、`id` keyset 倒序、`assertEvmAddress` 400、statement_timeout 文案）**不作为 W6 默认**，`_test_trader_trades.cjs` 标 `jsOnly/后续`；若 Lead 另裁采用新口径则登记 DIV-M6-006 并替换 W6 fixture/验收（两套契约均在本节）。

### 8.7 U 路由 `GET /api/gmgn-wallet-profiles`（2277-2298）契约（若裁定保留）

- query `wallets` 逗号串：`String(q.wallets||'').split(',').map(trim lower).filter(/^0x[0-9a-f]{40}$/)`；空 → 400 `{success:false,error:'wallets 参数缺失或非法'}`；>100 → 400 `单次最多 100 个钱包`。
- service key 查询 `gmgn_wallet_profiles.select('address, tags, created_at_sec, stats_period, buy_count, sell_count, token_num, realized_profit, winrate').in('address', list)`；DB 错 throw `Error('画像查询失败: '+error.message)` → 500；构造 `profiles[String(p.address).toLowerCase()] = p`；响应 `{success:true,data:profiles}`（缺键=前端「无画像」）。

### 8.8 W6 测试/fixture/模块

- 测试：`_test_holder_series_rebuild.cjs`、`_test_price_series_rebuild.cjs`、`_test_trader_trades.cjs`（service 口径；若 OQ-5 选新契约则全量迁移，若选旧行为则标记 jsOnly 并加 divergence）、`_test_signals_window_ticks.cjs`（前端窗口逻辑/API 契约源码锁）、`_test_signals_leg_lookup.cjs`/`_test_factor_gate_categories.cjs`/`_test_famous_behavior_tooltip.cjs`（静态 JS 资产契约；Rust 仅保证资产字节与 API 形状）。
- Fixtures：
  - `fixtures/web/w6/ticks_holder_price.json`：固定 ticks 行集（含尘/边界/乱序/NaN/tie）→ `/api/ticks` 与 series 输出/护栏/错误；**`series_guard_order.json` 按 §3.9 边界四例（505000 报错文案、500001 末页 1 行 200、count=null 越线报错、空页停）**；
  - `fixtures/web/w6/rosters/`：famous/smartmoney 小型 JSON 样本 + mtime 变化用例 + 缺失文件；arb-bot fake DB（分页/标签过滤/失败 fail-open）；
  - `fixtures/web/w6/buy_point_sets/`：临时 sets 目录（`-ticks`/`-signals` 伴生/非法名/损坏 JSON/坏 set 名穿越）；
  - `fixtures/web/w6/token_profiles.json`：200/批 + 空输入 + 失败空 map；
  - `fixtures/web/w6/trader_trades.json`：默认录**内联旧行为**（含无地址校验、block_time desc、symbol 全批并发/失败 warn 不阻断、`tokenClassifications` 形状、experiments 串行 200 批、错误 500）；service 新口径另录参考（标 jsOnly/OQ-5 已闭合）；
  - `fixtures/web/w6/gmgn_profiles.json`（U）。
- Rust 模块：`richer-web::routes::{charts, rosters, buy_point_sets, trader_trades}`；`services::{series, roster_loader, buy_point_sets}`；纯函数 `holder_series`/`price_series`（含 JS stable sort 与 `Math.ceil`/索引步进）；`tick-kline` 已在 W2。依赖 `richer-core`（jsnum）、`richer-config`（rosters 目录）、`richer-analysis`（getTokenProfileByAddresses 的数据形状，如复用 TPA 读路径）；无网络。
- 测试名建议：`web::w6::ticks_query_contract`、`web::w6::holder_series_parity`、`web::w6::price_series_parity`、`web::w6::roster_famous_cache`、`web::w6::roster_smartmoney_missing_file`、`web::w6::roster_arb_bot_fail_open`、`web::w6::buy_point_sets_path_guard`、`web::w6::token_profiles_batch`、`web::w6::trader_trades_split`。

---

## 9. W7 · 监控与运维（12 路由）

### 9.1 `GET /api/events`（406-461）与 `DELETE /api/events/purge`（464-507）

- GET：
  - query：`experiment_id?`、`action?`、`limit=50`、`offset=0`；`experiment_events.select('*',{count:'exact'}).order('created_at',{ascending:false})`；可选 eq experiment_id/action；`range(parseInt(offset), parseInt(offset)+parseInt(limit)-1)`（**未钳上限/负数**，PostgREST 可能报错 → 500）。
  - 链修正：收集 events 中非空 `experiment_id` 唯一值 → `experiments.select('id, blockchain').in('id', expIds)`（无错误检查）；`expChain && expChain!=='all'` → `ev.chain = expChain`（覆盖事件自身 chain）；'all' 不覆盖；查不到实验保留原 chain。
  - **叙事 enrich（停用）**：JS `await this._enrichEventsWithNarrative(events)`（446；实现在 3993-4153）会动态 import `./narrative/analyzer/parsers/response-parser.mjs` 并查 `token_narrative` / `external_resource_cache`，往 buy 事件的 `summary/details` 注入 `narrativeRating/narrativeNumericRating/narrativeScore/narrativeIncomplete/narrativeReason/stageSummaries/sourceUrls/tweetContents` 等。**Gate 0 叙事不迁** → Rust 不执行该 enrich；已落库的 `summary/details` 原样返回（不删不改），等同于「无叙事数据/填充失败」路径（4150-4152 吞异常，不阻断返回）。差异登记默认 **DIV-M6-002 候选**（OQ-1 已闭合，§14.3）。
  - 响应 `{success:true, data: events, pagination:{total: count||0, limit: parseInt(limit), offset: parseInt(offset)}}`；catch 500 `{success:false,error:error.message}`。
- DELETE `/api/events/purge`：
  - body `{keepHours, purgeAll}`；`purgeAll` 真值 → `delete().neq('id','00000000-0000-0000-0000-000000000000').select('id')`（删全表）→ 返回 `{success:true, deleted: count||0}`（**count 是 `.select('id')` 删除行数或 null**）。
  - 否则：`!keepHours || keepHours <= 0` → **400** `{success:false,error:'请提供有效的保留小时数'}`；`cutoff = new Date(Date.now() - keepHours*3600000).toISOString()`；`delete().lt('created_at', cutoff).select('id')`；返回 `{success:true, deleted: count||0, cutoff}`。
  - DB 错 → 500。**破坏性运维端点**（非红线①的 wss 表，实验事件表）；保留契约但建议在文档标注风险。

### 9.2 `/api/model-metrics`（510-540）

- `GET /api/model-metrics`：query `status?`、`limit=50`、`offset=0`；`model_iteration_metrics.select('*',{count:'exact'}).order('iteration_no',{ascending:false, nullsFirst:false})`；可选 `.eq('status', status)`；`pageLimit=Math.min(parseInt(limit)||50,500)`；`pageOffset=parseInt(offset)||0`；range；响应 `{success:true,data:data||[],pagination:{total:count||0,limit:pageLimit,offset:pageOffset}}`；错 500。
- `GET /api/model-metrics/:id`：`.select('*').eq('id', id).single()`；错（含 0 行 PGRST116）→ 500 `{success:false,error:error.message}`；成功 `{success:true,data}`。
- 数据表由 Daily 更新流程写入（只读消费）；页面 `model_metrics.html` + `static/js/model_metrics.js`。

### 9.3 `GET /api/experiment/:id/hourly-stats`（router `experiment-hourly-stats.routes.js:17-25` + service）

- 路由：`refresh = query.refresh==='1' || query.refresh==='true'`；`service.getHourlyStats(id,{refresh})` → 200 `{success:true, ...data}`；错误 `status = error.status || 500` → `{success:false,error}`。
- Service（`ExperimentHourlyStatsService.js`）：
  - 常量/纯函数（41-244）：`PLATFORMS=['fourmeme','flap','gang']`（**gang 仅历史数据只读兼容，§1.2.1**）、`HOUR_MS=3600000`、`GRAD_CHUNK_MS=6h`、`GRAD_PAGE_LIMIT=1000`、`GRAD_ATTEMPTS=3`、`TOKEN_PAGE_SIZE=1000`、`TOKEN_PAGE_CAP=30`、`CACHE_TTL_MS=60000`、`CACHE_MAX_ENTRIES=32`、`MAX_WINDOW_MS=45d`、`GRAD_WEIGHT=5`、`HEAT_THRESHOLDS={fourmeme:{hot:150,active:60,calm:15},flap:{hot:30,active:12,calm:4},gang:{hot:15,active:6,calm:2},total:{hot:180,active:70,calm:18}}`；`expandPlatforms(raw)`（`both`→fourmeme+flap；`gang`→gang；`flap`/`fourmeme`；其它→`['fourmeme']`，刻意不引 engines platforms 模块）；`computeHeatLabel(scope,newTokens,gradTotal)`（`gradTotal==null` → null；`score = newTokens + GRAD_WEIGHT*gradTotal`（null 传播 sum? newTokens||0）；>=hot→hot, >=active→active, >=calm→calm, else cold）；`bucketTokensByHour`（实测：`floorHourMs(new Date(discovered_at).getTime())`；NaN/缺失跳过并计 skippedNull；`platform||'fourmeme'`）；`bucketGraduationsByHour`（total 与 discovered 双口径，based on discoveredSet 精确地址；NaN→unplaced）；`buildHourSeries`（从 start 到 end 按小时，全平台显式格子；失败平台桶置 null + heat null）；`mergeHourBuckets(hours, granularityHours)`（前端镜像合并 1h/4h/1d）；`buildSummary`（含 peakHour 等；见 216-244）。
  - 归属/完整契约：`specs/richer-backtest/tick-cache-writebuffer-stats.md` HR1/HR2；M6 直接实现其纯函数 + 编排（查询红线见 §3.8：wss_events 禁 ORDER BY、6h 分片、count 对账、ms 中点二分、单平台失败降级 null + warnings.platformErrors）。
  - `getHourlyStats`（258-276）：缓存 Map（key=experimentId，`{at:number,data:object}`，超 32 条按最小 `at` 淘汰）；命中且 `!refresh && Date.now()-hit.at < 60000` → 返回 `{...hit.data, cachedAt: new Date(hit.at).toISOString(), fresh:false}`；否则 `data = await _build(experimentId)` → 写缓存 `{at: Date.now(), data}` → 淘汰 → 返回 `{...data, cachedAt: new Date(entry.at).toISOString(), fresh:true}`。**fixture 需注入 Clock（缓存 at/cachedAt）；注意缓存存的是不含 cachedAt/fresh 的 data**。
  - `_build`（278-383）：时间窗优先级 backtest.startTime/endTime > started_at/stopped_at > created_at/now；`windowEndSource` 记录；超 45 天 clamp `windowEnd=windowStart+45d` 并 `warnings.windowClamped=true`；窗口非法（非有限或 end<=start）→ 返回合法空态（`hours:[]`, `summary`, `warnings`），不 throw；`tokenUniverseId = backtest.sourceExperimentId || experimentId`；`experimentInfo` 字段见 303-314；查 experiment_tokens（`_loadDiscoveredTokens`: order discovered_at asc + range 1000/页，30 页上限 → `warnings.tokenRowsTruncated`）；平台集 = 配置展开 ∪ tokens 实际平台 ∩ PLATFORMS 顺序；逐平台 `_loadGraduationsForPlatform`（失败 → `failedGradPlatforms` + warnings.platformErrors + error 日志，不炸整体）；`_loadExperimentMeta`（`experiments.select('id, experiment_name, trading_mode, status, started_at, stopped_at, created_at, config').eq('id').single()`；错/无 → Error status **404** `实验不存在或查询失败: ${id}${res.error?`（${res.error.message}）`:''}`）。
  - 输出对象：`{experiment: experimentInfo, heatThresholds: HEAT_THRESHOLDS, gradWeight: 5, hours, summary, warnings}`（`summary = buildSummary(hours, platforms)`）。
- 测试锚：`_test_experiment_hourly_stats.cjs`（纯函数/编排/查询红线/缓存/降级/错误 404）；`_test_experiment_restart_clears_stopped_at.cjs` 关联窗口。

### 9.4 `GET /api/api-status`（router `api-status.routes.js:17-25` + `api-status-service.js`）——**OQ-17 CLOSED（Lead 裁定，B8 重写）**

- 路由：`refresh = query.refresh==='1'||query.refresh==='true'`；`service.getStatus({refresh})` → 200 `{success:true, ...data}`；catch 500 `{success:false,error}`。
- **保留 provider 清单（唯一，Lead 裁定）**：**4 项，数组顺序固定 `[apidance, ave, gmgn, ankr]`**（动态 `[apidance, ave]` 先按 `Promise.all` 结果序，再静态 `[gmgn, ankr]`）。
  - **排除不迁**：`siliconflow`、`typesafe`、`glm-news`、`news-watch`（叙事/news 已排除服务）与 `justoneapi`（news 语料抓取）；**不再读取 `config/narrative-engine.json`、不再读取 `src/narrative/utils/amazon-fetcher.mjs`、不保留 `checkSiliconflow/checkTypesafe/checkGlmNews/checkNewsWatch`**；`THRESHOLDS` 仅保留 `{apidance:{low:5000,critical:1000}}`。
  - 常量：`PROBE_TIMEOUT_MS=8000`、`CACHE_TTL_MS=60000`。
  - 响应对象：`{success:true, cachedAt: string|null, fresh: boolean, providers:[...]}`。缓存：单实例 `_cache={at,data}`；命中（`!refresh && _cache && Clock.now_ms() - at < 60000`）→ `{cachedAt: ISO(at), fresh:false, providers: cache.data}`（**零 fetch**）；否则并发跑 2 个动态 provider → 拼 2 静态 → `{cachedAt:null, fresh:true, providers}` 并写缓存 `{at: now_ms, data: providers}`（缓存存 providers 数组本身，不含 `cachedAt/fresh`）。
- **动态 provider 字段与语义（逐字段）**：每项基础 `{id, name, description}` + `check()` 返回展开；`getStatus` 对每个 provider 包 try/catch：成功 → `{id,name,description,...result}`；抛错 → `{id,name,description, status:'error', error: (err.name==='AbortError' ? '查询超时（>8000ms）' : err.message), checkedAt: ISO(now)}`。每次 `checkedAt` 调用取当时 Clock（成功路径在 check 内末尾取；catch 路径在 catch 内取）。
  1. **`apidance`**：`{id:'apidance', name:'apidance', description:'Twitter 数据（叙事引擎主源：用户/推文/社区/搜索）'}`（**name/description 逐字沿用 JS，不因服务停用改写**）。
     - `checkApidance`（83-102）：从仓库文件 `src/utils/twitter-validation/new-apis.js` 文本正则提取 `/apiKey:\s*'([^']+)'/`（读文件失败/不匹配 → `apiKey=null`）；缺 → **返回**（不 throw）`{status:'error', error:'未能从 new-apis.js 提取 apiKey（源码结构变更？）', checkedAt: ISO(now)}`。
     - 有 key：`t0=now_ms`；`GET https://api.apidance.pro/key/${apiKey}`，headers `apikey: ${apiKey}`，timeout 8000ms（AbortController 等价）；`latencyMs = now_ms - t0`；`!res.ok`（非 2xx）→ throw `Error(\`HTTP ${res.status}: ${text.slice(0,200)}\`)`；`value = parseInt(text.trim(), 10)`；`Number.isNaN(value)` → throw `Error(\`响应非数字: ${text.slice(0,100)}\`)`；成功返回 `{status: balanceStatus('apidance', value), balanceValue: value, balanceText: \`${formatLocaleNumber(value)} 次\`, latencyMs, checkedAt: ISO(now)}`。
     - `balanceStatus('apidance', v)`：`v <= 1000 → 'critical'`；`v <= 5000 → 'low'`；否则 `'ok'`（`<=` 边界归低档）。
     - **locale（N9/B8）**：JS 为 `` `${value.toLocaleString()} 次` ``；Node 默认 ICU locale（本仓库/CI en-US）输出千分位 `,`（`92651`→`92,651 次`；`-1`→`-1 次`；`0`→`0 次`）。**Rust 固定 en-US 分组（3 位一逗号，负号在前），fixture 以 en-US 录制**；若部署机 Node 默认 locale 非 en-US 则与 JS 不同，登记说明（node locale 默认 en-US，无需 DIV）。
  2. **`ave`**：`{id:'ave', name:'AVE', description:'代币数据 / holder 预检（AVE_API_KEY）'}`。
     - `checkAve`（153-176）：`apiKey = env.AVE_API_KEY`；缺/falsy → 返回 `{status:'unconfigured', checkedAt: ISO(now)}`；`t0=now_ms`；`GET https://prod.ave-api.com/health`，headers `X-API-KEY: ${apiKey}`，timeout 8000ms；`latencyMs`；`!res.ok` → throw `Error(\`HTTP ${res.status}: ${text.slice(0,200)}\`)`；`json = JSON.parse(text)`（**非法 JSON 抛 SyntaxError → 外层 catch → status:'error'**；`error` 文案为 JS 运行时 `JSON.parse` 文案——不逐字对拍，fixture 标 `$errorPresent`，见 §14.3）；`json.status !== 1` → throw `Error(\`health status=${json.status}\`)`（JS 模板串值：`undefined`/`null`/`0`/字符串原样）；成功返回 `{status:'ok', balanceText:null, detail:\`服务存活（api ${(json.data && json.data.api_version) || '?'}）——无余额查询 API，用量请在控制台查看\`, latencyMs, checkedAt: ISO(now)}`（`api_version` falsy → `'?'`）。
- **静态 provider（无网络；`checkedAt: null` 恒定，N9）**：
  1. **`gmgn`**：`{id:'gmgn', name:'GMGN 开放平台', description:'风控数据 / 钱包画像（GmgnRiskCheckService 等）', status:'unsupported', configured: Boolean(env.GMGN_API_KEY), detail:'官方不提供余额/积分查询 API（openapi.gmgn.ai 实测 404），用量请在 GMGN 控制台查看', checkedAt:null}`。
  2. **`ankr`**：`{id:'ankr', name:'ANKR', description:'BSC WSS 行情订阅（collector 直连数据源）', status:'unsupported', configured: Boolean(env.ANKR_WS_URL), detail: env.ANKR_WS_URL ? \`已配置（${new URL(env.ANKR_WS_URL).host}）——WSS 订阅无余额查询 API，用量请在 ANKR 控制台查看\` : 'ANKR_WS_URL 未配置', checkedAt:null}`。
     - **fail-loud quirk**：`new URL(ANKR_WS_URL)` 非法时在 `staticProviders()` 内**抛错且不被 provider try/catch 捕获**（静态拼接在 Promise.all 之后）→ `getStatus` reject → 路由 **500** `{success:false,error:<URL 错误文案>}`（文案为 Node URL 解析错，Rust 仅保证 500 与 `success:false`；fixture 对非法 URL 只断言 status 500 + 无网络请求）。
- **失败语义汇总**：单动态 provider 失败只让其自身 `status:'error'`，不影响另一 provider 与静态项（Promise.all 各自 try/catch）；超时（8000ms abort）→ `error:'查询超时（>8000ms）'`；`checkedAt` 失败路径也为 ISO（非 null）；静态项永不 error（除上述 ANKR URL 抛错整体 500）。
- **Rust 实现**：`richer-web::routes::api_status` + `services::api_status`；`HttpFetch` trait 注入（测试 stub，零真网络）返回 `{status, ok, text}` / 超时错误（需区分 Abort 超时以映射 `查询超时（>8000ms）`）；`Clock` 注入；Env 注入 `AVE_API_KEY/GMGN_API_KEY/ANKR_WS_URL`；FS 注入 `new-apis.js` 文本（不 require）；**不读 `config/narrative-engine.json`、不读 `src/narrative/**`**。
- **测试与 fixture（OQ-17 关闭后的计数/用例变化）**：
  - JS 测试 `_test_api_status_service.cjs` 需随裁定裁剪（**JS 侧由后续小任务改，不在本规格修订内改代码**）：删除 siliconflow/typesafe/glm-news/news-watch 相关断言（原 #5–#9）与 justoneapi 相关；保留并补：apidance ok/low/critical/非数字/非2xx/超时/缺 key（extractKey 真实文件）、ave ok/status!=1/非2xx/unconfigured/坏 JSON、静态 `gmgn`/`ankr` 字段与 `checkedAt:null`、缓存 fresh/cachedAt/refresh、`providers` 长度=4 与 id 顺序 `[apidance,ave,gmgn,ankr]`、locale `92651`→`92,651 次`。`test-matrix.json` 的 `richer-web` 条目数仍 6（测试文件不变、用例集更新，W7 验收以更新后 JS 测试 + Rust 单测/fixture 双对拍）。
  - Fixture `fixtures/web/w7/api_status_providers.json`（fake `HttpFetch` + fake env + frozen Clock；**零网络**）：①全 env 缺省（apidance→error 缺 key、ave→unconfigured、gmgn/ankr configured=false）+ `fresh:true,cachedAt:null` + providers 长度 4 顺序；②全 env 配置 + 2xx 正常（apidance 92651→ok + `92,651 次`；ave status:1 + api_version → detail；gmgn/ankr configured=true + ankr host）；③apidance 边界值 5000→low、1000→critical、1001→ok、1000→critical、5001→ok、响应 `'abc'`→error `响应非数字: abc`、HTTP 500→`HTTP 500: ...`、timeout→`查询超时（>8000ms）`；④ave status:0 → error `health status=0`、HTTP 503 → error、unconfigured、非法 JSON 标 `$errorPresent`；⑤ankr URL 非法 → 500；⑥缓存命中 zero fetch + cachedAt/fresh；⑦`refresh=1`/`true` 绕过缓存（`refresh=true` 字符串语义）；⑧静态项 `checkedAt:null` 与 `configured` 布尔。

### 9.5 W7 测试/fixture/模块

- 测试：`_test_experiment_hourly_stats.cjs`、`_test_api_status_service.cjs`（**OQ-17 关闭后用例集裁剪为 4 provider，见 §9.4；文件数/矩阵条目不变**）；`_test_experiment_stats_fifo.cjs`（经 W2 调用）；事件监控无单测（`monitor.js` 前端）。
- Fixtures：`fixtures/web/w7/events.json`（事件行含多链/缺实验/叙事 enrich 关闭对照；purge 两分支含 400）；`fixtures/web/w7/model_metrics.json`；`fixtures/web/w7/hourly_stats/`（纯函数输入输出 + 查询序列 fake repo + 缓存/404/平台失败降级/窗口 clamp/空窗口）；`fixtures/web/w7/api_status_providers.json`（见 §9.4：4 provider 顺序/字段/边界/缓存/失败矩阵，零网络 fake HttpFetch）。
- Rust 模块：`richer-web::routes::{events, model_metrics, hourly_stats, api_status}`；`services::hourly_stats`（纯函数可复用 backtest spec HR1/HR2 实现；编排注入 Clock/Repo）；`services::api_status`（HttpFetch/Env 注入 + `canned` 静态 provider）。依赖 `richer-backtest`（HR1）或直接放 `richer-web`（按 backtest spec ST-OQ-6 默认归 `richer-web`）；`richer-config`；无 `richer-analysis`（若 provider 裁剪）。
- 测试名建议：`web::w7::events_query_and_purge`、`web::w7::model_metrics_pagination`、`web::w7::hourly_stats_build_contract`、`web::w7::hourly_stats_404_and_cache`、`web::w7::api_status_providers_matrix`。

---

## 10. W8 · AVE 依赖工具族（30 路由）

### 10.1 钱包分析（`web-server.js:1526-1667` + `WalletAnalysisDataService.js` + 页面 `/wallet-analysis`）

- 依赖外部 AVE API（早期交易者）+ DB 写 `wallet_profiles`/`wallets`；**重任务且带进程内延时**（批次 5 币、批间 2s、币间 500ms）；后端无鉴权（除 API_TOKEN）——保留契约但注意本地单实例。
- `ALGORITHM_CONFIG`（10-16）：`{pureFakePumpThreshold:0.8, minFakePumpCount:3, mixedFakePumpThreshold:0.4, singleAttemptThreshold:1}`。
- 路由：
  - `GET /api/wallet-analysis/token-count`（1526-1534）：`getAnnotatedTokens(null)`（99-172：遍历所有实验的 `experiment_tokens` 中 `human_judges.category` 非空的 token，按 `${token_address}_${blockchain||'bsc'}` 去重，`_getExperimentTokens` 读 `experiment_tokens`；分页/错误处理见 174-228 含 `57014` timeout 特殊处理）；返回 `{success:true,data:{count:tokens.length}}`；错 500。
  - `GET /api/wallet-analysis/experiments`（1537-1545）：`getAvailableExperiments()`（29-63）：`experiments.select('id, experiment_name, created_at, blockchain, status').order('created_at',{ascending:false}).limit(100)`；对每实验并行 `experiment_tokens count exact head` → `{...exp, tokenCount: count||0}`；错 throw → 500。
  - `POST /api/wallet-analysis/generate-profiles`（1548-1566）：`taskId = Date.now().toString()`；fire-and-forget `walletAnalysisService.generateProfiles(taskId, onProgress)`（成功 `.then` log 统计；失败 `.catch` log；**不阻塞响应**）；立即 `{success:true,taskId}`；同步构造异常 catch 500。
    - `generateProfiles`（376-505）：`activeTasks.set(taskId,{status:'running',progress:0,message:'初始化...'})`；**进度序列（N10a 修正）**：`progress:2, message:'清空旧数据...'`（随后 `wallet_profiles.delete().not('wallet_address','is',null)`，错仅 warn）→ `progress:5, message:'获取标注代币...'` → `getAnnotatedTokens(null)` 空 → throw `没有找到已标注的代币`（→ task failed + 外层 catch log）→ `progress:10, message:\`找到 ${tokens.length} 个标注代币，开始分析...\``；限速批处理（每批 5 币、批间 2000ms、批内币间 500ms（末币不 delay）；`getAnnotatedTokens` 自身也有实验间 200ms/批间 100ms 延迟）；每币 `getEarlyTraders(token.address, token.chain)`（230-374：AVE `AveTokenAPI.getTokenDetail(`${addr}-${chain}`)` 取 `token.launch_at`（falsy→空 Set 并 warn）、平台判定（DB `experiment_tokens.select('platform').eq('token_address').eq('chain', chain).limit(1).maybeSingle()`（普通 supabase client `this.supabase`）优先 → `token.platform`（注意 AveTokenAPI.getTokenDetail 返回的 `token` 对象**不含 `platform` 字段**，此分支实际不命中） → main_pair 后缀 `_fo`→fourmeme/`_iportal`→flap → 默认 fourmeme；非 fourmeme/flap 平台分支用 main_pair 或 pairs[0].pair，缺→空 Set）、内盘 pair `${addr}_fo`/`${addr}_iportal`、3 分钟窗口 `[launchAt, launchAt+180]` 用 `AveTxAPI.getSwapTransactions(pairId,300,from,to,'asc')` 最多 10 页（`trades.length===0` break；`<300` break；满 300 → `currentToTime = trades[last].time` 继续——注释写「更早」但 sort='asc' 实际取到最后一笔时刻）、提取 `tx.from_address || tx.wallet_address` lower 入 Set；`AVE_API_KEY` 缺失 warn + 空 Set；任何异常 warn + 空 Set）；聚合 `walletProfiles`（**Map 键=wallet 仅地址** → 跨链同址合并；值 `{walletAddress, blockchain: token.chain, totalParticipations, earlyTradeCount, categories:{cat:count}, tokens:[≤100 {address,symbol,category}]}`）；处理中每 ≥1s 更新进度 `progress=min(85, 10+floor(processed/total*75))`、`message:\`处理 ${processed}/${total} 个代币...\``；每批间 delay；保存 `progress:88, message:'保存到数据库...'`、`blockchain = tokens[0]?.chain || 'bsc'`（**N10b：全部 profile 的 `blockchain` 列统一取首 token 的 chain**，不按各自 token.chain；profile 内 `blockchain` 字段不参与保存），`_saveProfiles` 100/批 upsert `wallet_profiles` onConflict `(wallet_address,blockchain)`，**不存 tokens 数组**，字段 `wallet_address, blockchain, total_participations, early_trade_count, categories, dominant_category(= _getDominantCategory: Object.entries 序首个严格最大 count；无键→null), updated_at=nowISO`；批保存失败 `console.error` 吞不抛；批间 100ms；`_generateStats`（**N10d：`profile.dominantCategory` 从未在生成时设置 → `byDominantCategory` 恒 `{}`；`byLabel` 恒 `{}`；`stats={totalWallets: walletProfiles.size, byDominantCategory:{}, byLabel:{}}`**）；完成 `updateProgress({status:'completed',progress:100,message:'完成！',stats})` 并返回 `{taskId,stats,totalWallets}`；catch 置 `{status:'failed',error: error.message}` 后 rethrow。
  - `GET /api/wallet-analysis/generate-profiles/:taskId/status`（1569-1599）：`getTaskStatus(taskId)`（925-927：`activeTasks.get(taskId) || {status:'not_found'}`）；`status==='not_found'` → 调 `getStats()`（862-918）取 `totalProfiles` → 返回 `{success:true,data:{status:'completed',progress:100,message:'完成',stats:{totalWallets: stats.totalProfiles}}}`（**重启/未知任务伪装完成**，quirk）；否则 `{success:true,data: taskStatus}`；错 500。
  - `POST /api/wallet-analysis/generate-labels`（1602-1611）：body `{algorithmConfig}` → `generateLabels(config)`（563-614）：读全量 `wallet_profiles.select('*')`；逐行 `_calculateLabel(profile.categories, config= {...ALGORITHM_CONFIG, ...algorithmConfig})`（616-706）：
    - `fakePumpCount = categories.fake_pump||0`；`otherCount = no_user+low_quality+mid_quality+high_quality`；`totalCount=0` → `{label:'good_holder',confidence:0,reason:'无参与记录'}`；
    - `fakePumpRatio = fakePumpCount/totalCount`；`fakePumpCount===0` → `{good_holder, 1.0, '无流水盘参与'}`；
    - `fakePumpRatio >= pureFakePumpThreshold` → `{pump_group, fakePumpRatio, \`纯流水盘占比${(ratio*100).toFixed(1)}%\`}`；
    - `fakePumpCount >= minFakePumpCount && fakePumpRatio >= mixedFakePumpThreshold` → `{pump_group, fakePumpRatio*0.8, \`混合型重度流水盘 (${fakePumpCount}次, ${...}%)\`}`；
    - `fakePumpCount === singleAttemptThreshold` → `{good_holder, 1-fakePumpRatio, '单次试探性参与'}`；
    - 其它 → `{good_holder, 0.5, \`混合型轻度流水盘 (${fakePumpCount}次, ${...}%)\`}`。
    逐行 update `wallet_profiles` `{label,label_confidence,label_reason,synced:false,updated_at:nowISO}` eq wallet_address+blockchain；统计 pump_group/good_holder；返回 `{stats:{pump_group,good_holder,total}}`；路由 `{success:true,data:result}`；错 500。
  - `POST /api/wallet-analysis/sync-to-wallets`（1614-1623）：body `{mode='upsert'}` → `syncToWallets(mode)`（680-773，**N10c：计数不检查 DB error/受影响行数**）：读 `wallet_profiles.select('wallet_address, label, label_reason').not('label','is',null)`（错 throw）；逐行：`insert` 模式先 `wallets.select('id').ilike('address', addr).maybeSingle()`（error 未检查）存在 → skipped++ 否则 insert `{address, category: label, name:\`${label}钱包\`}`，**仅 `!insertError` 才 inserted++**；`update` 模式 `wallets.update({category: label}).ilike('address', addr)`，**仅 `!updateError` 才 updated++**（0 行无错也 updated++）；其它（含 `'upsert'` 及任意未知 mode）upsert：`maybeSingle` 查存在（error 未检查）存在→ `update({category: label}).eq('id', existing.id)` 后**无条件 updated++**（error 未检查），不存在→ `insert(...)` 后**无条件 inserted++**（error 未检查）；最后 `wallet_profiles.update({synced:true}).not('label','is',null)`（error 未检查）；返回 `{updated,inserted,skipped}`；路由 `{success:true,data:result}`；错 500（service 仅外层 throw，如首查询错）。
  - `GET /api/wallet-analysis/profiles`（1626-1641）：query `label, dominant_category, search, page=parseInt||1, limit=parseInt||50` → `getProfiles`（775-839）：先 count exact head（同过滤；错仅 console.error，totalCount 可能 undefined→0）；再 select `*` + 过滤 + `order('total_participations',{ascending:false})` + `range((page-1)*limit, (page-1)*limit+limit-1)`；返回 `{profiles, total: totalCount||0, page, limit}`；路由 `{success:true,data:result}`；错 500。
  - `GET /api/wallet-analysis/profiles/:address`（1644-1656）：query `blockchain` 默认 `'bsc'`；`getProfile`（841-860）：`wallet_profiles.select('*').eq('wallet_address').eq('blockchain').single()`；错误 catch 返回 null（**DB 错与不存在都 null → 404**，quirk）；null → 404 `{success:false,error:'钱包画像不存在'}`；成功 `{success:true,data}`。
  - `GET /api/wallet-analysis/stats`（1659-1666）：`getStats`（862-918）：count total profiles；分页 1000/页 拉 `label, dominant_category` 统计 `labelStats/categoryStats`；最后更新 `updated_at` 降序 limit 1 取 `lastUpdated`；返回 `{totalProfiles, labelStats, categoryStats, lastUpdated}`；路由 `{success:true,data}`；错 500。

### 10.2 AVE 代理端点（3422-3974）

- 公共结构：每个 handler `try { lazy require('./core/ave-api') 各 API 类; require('../config/default.json'); 解构 body/query; 输入校验; new XxxAPI(baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com', timeout || 30000, apiKey || process.env.AVE_API_KEY); await 调用; res.json(...) } catch (e) { logger.error(...); res.status(500).json({success:false,error:e.message}) }`。
- **AVE 客户端内部契约（B7/OQ-18 已闭合）**：`src/core/ave-api/{index,token-api,tx-api,kline-api,wallet-api}.js`（`AveAPIError/BaseAveAPI/AveTokenAPI/AveTxAPI/AveKlineAPI/AveWalletAPI`）的完整基址/端点/参数/Headers/超时/错误分类/字段映射/边界见 **`docs/rust-migration/specs/richer-web/ave-api-client.md`（rv1）**（逐文件行号证据 + fixture 录制清单）。Rust 实现为 `AveClient` trait + 生产 HTTP adapter（`reqwest` 或 `hyper`，O-15 仅 adapter 可引；测试注入 fake HTTP，零网络）。本节只锁 web 路由层校验/响应包装；**客户端方法行为一律以 ave-api-client.md 为准**。
- **路由输入类型要点**：query 路由（`GET /api/platform/tokens`）值来自 Express query 字符串（`limit` 经 `parseInt(limit)` 后传 client；`requestParams` 回显**原始解构值**——`limit` 为字符串如 `'50'`，缺省时数字 100）；POST body JSON 值保持 JSON 类型传给 client（`limit`/`interval`/`pageSize` 等未 `parseInt`；字符串类型会进入 client 宽松/严格校验分支，见 ave-api-client.md）。
- 逐端点输入校验/输出（除特别注明外错误均 500 `{success:false,error:message}`；`message` 可为 client 抛的 `AveAPIError.message` 或参数校验 Error.message）：

| 路由 | 行 | 输入（query/body） | 必填校验 & 精确文案 | 输出 `data`/顶层（→ave-api-client 方法） |
|---|---:|---|---|---|
| `GET /api/platform/tokens` | 3422 | query `{tag, chain='bsc', limit=100, orderby='created_at'}` | 缺 `tag`（falsy）→ 400 `tag 参数是必需的`；`AVE_API_KEY` 缺 → **500** `AVE_API_KEY 未配置`；`limit=parseInt(limit)` 传 client；timeout `config.ave.timeout \|\| 30000` | `{success:true, tokens, count: tokens?.length\|\|0, requestParams:{tag,chain,limit,orderby}}`（**requestParams 回显原始解构值**：如 `?limit=50` → `"limit":"50"`）；→`AveTokenAPI.getPlatformTokens` |
| `POST /api/ave-tx/swap` | 3470 | body `{apiKey, baseURL, pairId, limit=10, sort='asc', fromTime=null, toTime=null}` | 无路由校验（参数校验在 client：`pairId必须是非空字符串`/`limit不能超过300`/`sort必须是asc或desc` → 500） | `{success:true,data:{count:transactions.length, transactions}}`；→`AveTxAPI.getSwapTransactions` |
| `POST /api/ave-tx/liquidity` | 3502 | `{apiKey, baseURL, pairId, limit=10, type='all'}` | 无路由校验 | `{success:true,data:{count,transactions}}`（`getLiquidityTransactions(pairId, limit, null, null, 'asc', type)`）；→AveTxAPI |
| `POST /api/ave-tx/address` | 3534 | `{apiKey, baseURL, walletAddress, chain, tokenAddress, pageSize=50}` | 无路由校验（client 校验缺失/类型与 `pageSize不能超过100`） | `{success:true,data:{count: result.transactions.length, hasMore: result.has_more, nextCursor: result.next_cursor, transactions: result.transactions}}`（`getAddressTransactions(walletAddress, chain, tokenAddress, null, null, pageSize)`）；→AveTxAPI |
| `POST /api/ave-token/search` | 3568 | `{apiKey, baseURL, keyword, chain=null, limit=50, orderby=null}` | 缺 keyword（falsy）→ 400 `搜索关键词不能为空`；timeout 固定 30000 | `{success:true,data:{keyword,chain,count:tokens.length,tokens}}`（注意回显 body 原 `chain`/`keyword`）；→`AveTokenAPI.searchTokens` |
| `POST /api/ave-token/platform` | 3610 | `{apiKey, baseURL, tag, chain='bsc', limit=100, orderby='created_at'}` | 无路由校验（`tag` 缺 → client 不传 tag 仍请求） | `{success:true,data:{tag,chain,count:tokens.length,tokens}}`；→`AveTokenAPI.getPlatformTokens`（**limit 不 parseInt**，原值传 client） |
| `POST /api/ave-token/detail` | 3633 | `{apiKey, baseURL, tokenId}` | 缺 tokenId（falsy）→ 400 `tokenId不能为空` | `{success:true,data:detail}`；→`AveTokenAPI.getTokenDetail` |
| `POST /api/ave-token/prices` | 3660 | `{apiKey, baseURL, tokenIds, tvlMin=1000, tx24hVolumeMin=0}` | `!tokenIds \|\| !Array.isArray(tokenIds) \|\| tokenIds.length===0` → 400 `tokenIds必须是非空数组`（client 另有 `>200` → `tokenIds不能超过200个` 500） | `{success:true,data:{count:Object.keys(prices).length, prices}}`；→`AveTokenAPI.getTokenPrices` |
| `POST /api/ave-token/top-holders` | 3687 | `{apiKey, baseURL, tokenId, limit=100}` | 缺 tokenId → 400 `tokenId不能为空`（client `limit>100` → 500） | `{success:true,data:{count:holders.length, holders}}`；→`AveTokenAPI.getTokenTop100Holders` |
| `POST /api/ave-token/contract-risk` | 3714 | `{apiKey, baseURL, tokenId}` | 缺 → 400 `tokenId不能为空` | `{success:true,data:risk}`；→`AveTokenAPI.getContractRisk` |
| `POST /api/ave-kline/data` | 3743 | `{apiKey, baseURL, tokenId, interval=1, limit=100}` | 缺 → 400 `tokenId不能为空`（client `interval` 严格枚举/`limit>1000` → 500） | `{success:true,data:klineData}`；→`AveKlineAPI.getKlineDataByToken` |
| `POST /api/ave-kline/latest-price` | 3770 | `{apiKey, baseURL, tokenId}` | 缺 → 400 `tokenId不能为空` | `{success:true,data:priceInfo}`；→`AveKlineAPI.getLatestPriceByToken` |
| `POST /api/ave-wallet/pnl` | 3799 | `{apiKey, baseURL, walletAddress, chain, tokenAddress, fromTime=-1, toTime=-1, pageSize=100, lastId=null}` | 依次缺 → 400 `walletAddress不能为空` / `chain不能为空` / `tokenAddress不能为空`（client 亦校验类型/trim） | `{success:true,data:pnl}`；→`AveWalletAPI.getWalletPnL` |
| `POST /api/ave-wallet/info` | 3832 | `{apiKey, baseURL, walletAddress, chain}` | 缺 → 400 `walletAddress不能为空` / `chain不能为空` | `{success:true,data:walletInfo}`；→`AveWalletAPI.getWalletInfo` |
| `POST /api/ave-wallet/tokens` | 3862 | `{apiKey, baseURL, walletAddress, chain, sort='profit_usd', sortDir='desc', hideSold=false, hideSmall=false, pageSize=100, pageNo=1}` | 缺 → 400 同上 | `{success:true,data:{count:tokens.length, tokens}}`；→`AveWalletAPI.getWalletTokens` |
| `POST /api/ave-wallet/smart-wallets` | 3892 | `{apiKey, baseURL, chain, sort='total_profit', sortDir='desc'}` | 缺 chain → 400 `chain不能为空` | `{success:true,data:{count:wallets.length, wallets}}`；→`AveWalletAPI.getSmartWallets` |
| `POST /api/wallet/query` | 3926 | `{walletAddress, chain}`（**无 body apiKey/baseURL**） | 缺 → 400 `钱包地址不能为空` / `区块链不能为空` | key 仅 env `AVE_API_KEY`；baseURL `config.ave.apiUrl`；timeout 固定 30000；并行 `getWalletInfo(walletAddress,chain)` + `getWalletTokens(walletAddress,chain,'balance_usd','desc')`；`{success:true,data:{walletInfo,tokens,raw:{walletInfo,tokens}}}`；错误 500 `error: error.message\|\|'查询失败'`（Error.message 恒真值） |
| 页面 `/wallet-ave-query` | 235 | — | — | `wallet_ave_query.html` |
| 页面 `/platform-tokens` | 245 | — | — | `platform_tokens.html` |
| 页面 `/ave-tx-test` | 3919 | — | — | `ave-tx-test.html`（内联脚本调用 15 个 `/api/ave-*`；见 `grep` 统计） |
| 页面 `/wallet-analysis` | 230 | — | — | `wallet_analysis.html`（10.1） |

### 10.3 W8 测试/fixture/模块

- 测试：无直接 web 单测覆盖 AVE 代理（AVE 客户端另测）；`_test_api_status_service.cjs` 覆盖 `checkAve` 探活（OQ-17 后仍保留 ave 用例）；钱包分析无单测。
- Fixtures：`fixtures/web/w8/wallet_analysis.json`（fake DB + fake AVE：标注 token 列表/画像聚合/标签规则 5 分支/同步三模式/任务状态 not_found 伪装 completed/清表/限速参数断言（sleep 注入）/错误/**N10 细节：进度 2/5/10/88/100、`blockchain=tokens[0].chain`、sync 计数不检错、`_generateStats` 空 byDominantCategory**）；`fixtures/web/w8/ave_routes.json`（每端点：输入校验 400 文案、AVE fake 返回→响应映射、错误 500、缺 key 场景、platform/tokens `requestParams` 原始 limit 字符串；`/api/wallet/query` 并行调用与 raw 字段）；**`fixtures/web/w8/ave_client/`（按 `ave-api-client.md` §8 录制清单：stub HTTP 零网络；BaseAveAPI 构造/headers/timeout/错误映射、各方法 URL+query/body+解析映射+边界）**。
- Rust 模块：`richer-web::routes::{wallet_analysis, ave}`；`services::wallet_analysis`（AVE trait + DB repo + 后台任务执行器：单进程内存 Map taskId→status；限速/延时由 Clock/Sleeper 注入，测试零等待；`sync_to_wallets`/标签纯函数）；`services::ave_client`（trait + reqwest/hyper adapter，仅生产层；纯解析/映射函数零网络）。依赖 `richer-config`（config/default.json `ave`、env）、`richer-supabase`、`richer-core`；无 analysis/backtest 依赖。
- 测试名建议：`web::w8::wallet_analysis_labels_rules`、`web::w8::wallet_analysis_task_lifecycle`、`web::w8::wallet_analysis_sync_modes`、`web::w8::ave_routes_validation_matrix`、`web::w8::wallet_query_raw_shape`、`web::w8::ave_client_http_contract`。

---

## 11. U / D / X 路由行为与停用模块投影

### 11.1 U（7 条，OQ-2/OQ-3 已闭合，单一处置）

| 路由 | 最终处置（单一口径） | 理由/影响 | 契约原文行号 |
|---|---|---|---|
| `GET /token-detail` | **保留页面**（`token_detail.html` 原样字节） | 页面静态；其 JS 调 `/api/narrative/result` 与 `/api/twitter/*`（X→404）导致叙事/推文面板失败，其余 token 数据正常；前端失败提示由既有 JS 处理（fixture 录 JS 行为） | 296 |
| `POST /api/experiment/:id/backfill-material-id` | **不迁 → 404 兜底** | 依赖 `extractNarrativeMaterialId`（`src/narrative/utils/material-id-extractor.mjs`）与 `response-parser`；Gate 0 叙事不迁 | 1212 |
| `GET /api/experiment/:id/narrative-rounds` | **不迁 → 404 兜底** | 表 `narrative_analysis_rounds` 由叙事引擎写（现役不产生新行）；信号页叙事轮次区块容错为空/失败（不阻塞信号页） | 2173 |
| `GET /api/experiment/:id/narrative` | **不迁 → 404 兜底** | 依赖 `getExperimentNarratives`（`response-parser`/`superip-labels`） | 2415 |
| `POST /api/experiment/:id/narrative` | **不迁 → 404 兜底** | 同上（地址子集模式） | 2427 |
| `GET /api/experiment/:id/tokens/:address/twitter` | **不迁 → 404 兜底** | 依赖 `TwitterService`（叙事支撑） | 2695 |
| `GET /api/gmgn-wallet-profiles` | **保留只读**（契约见 §8.7） | 仅 DB 读 `gmgn_wallet_profiles`，不调用 GMGN API/服务；信号页 tooltip 依赖（`experiment_signals.js`）；Gate 0 只排除默认关服务与引擎接线 | 2277 |

- 路由矩阵分类计数不变（U 仍 7 条：2 保留 / 5 不迁 404）；`active-surface.md` 同步注明处置闭合。5 条 404 计入 DIV-M6-002 候选。

### 11.2 D 路由（1 条）

- `GET /api/experiment/:id/metrics`（2301-2319）调用不存在的方法 `this.dataService.getRuntimeMetrics`（`ExperimentDataService.js` 全文无此方法）→ 必抛 `TypeError: this.dataService.getRuntimeMetrics is not a function` → 500 `{success:false,error:'this.dataService.getRuntimeMetrics is not a function'}`（且曾用 `runtime_metrics` 表/查询不存在）。**OQ-4 已闭合默认：Rust 不实现 → 404 兜底**（DIV-M6-004 候选）；不要凭空实现语义不明的 metrics 接口。

### 11.3 X（33 条，Gate 0 不迁）与停用耦合处理

- 不注册的 router：`narrative.routes.js`（13）、`news.routes.js`（7）。
- 不注册的页面：`/experiment/:id/narrative`、`/narrative-analyzer`、`/narrative-tasks`、`/news-monitor`、`/news-accounts`。静态文件是否随包提供不影响（不暴露路由）。
- 不注册的 twitter 路由（6）。`src/services/TwitterService` 不迁移（叙事支撑）。
- 停用模块对**保留路由**的投影点（必须显式，不静默调已删模块）：
  1. `GET /api/events`：跳过 `_enrichEventsWithNarrative`（§9.1）；返回事件原 `summary/details`（与 JS 填充失败路径等价）。
  2. `POST /api/experiments`：`fourmemeWs/flapWs.narrativeRetry` 保留纯形状校验（§4.2.3-6；OQ-2 CLOSED；不跑叙事；`gangWs` 段已去除，B6）。
  3. `POST /api/experiments`：legacy 策略字段（`preBuyCheckCondition` 等）由 `validatePack` 校验（W3）——PreBuy 82/GMGN 28 冻结键集由 `richer-strategy` 提供（OQ-15 CLOSED）。
  4. `validatePack` 中 `narrativeTriggerCondition`/`narrativeCallCondition`/`narrativePrefetchCondition` 仍作为腿字段合法性校验（互斥/未知因子）——保留纯校验，不执行叙事。
  5. `/api/api-status`：**4 个现役 provider（apidance/ave/gmgn/ankr）**，叙事/news provider 已排除（OQ-17 CLOSED，§9.4）。
  6. `GET /api/experiment/:id/cheat-detections`：读 `cheat_detection`（现役 v2 因子代写；非 v1 Jev）——保留；字段 `verdict/fail_reason` 历史行可能来自旧版，透传。
  7. `GET /api/experiment/:id/early-trader-blacklist-stats`：读 `metadata.preBuyCheckFactors`（legacy 字段，新实验恒无）→ 空统计（OQ-14 CLOSED：保留端点读历史数据；B4 首次 uniqueParticipants 语义）。
  8. `GET /api/experiment/:id/portfolio`：读 `portfolio_snapshots`（M5/M2 写；Gate 0 保留 `src/portfolio` 迁移）——保留。
  9. `/api/experiment/:id/tokens`、`getFormattedTokens`、`/api/tokens/profiles` 读 `token_profiles`（OPB 不迁但**读取保留**，Gate 0 mustKeep 第 2 项）——保留；离线/OPB 表内容由既有数据 + M3 CLI 维护。
  10. `GMGN`/`gmgn_wallet_profiles` 只读（arb-bot roster / gmgn-wallet-profiles；trader trades `tokenClassifications` 读 `token_profiles`）——保留，不调 GMGN API；`gmgn_wallet_profiles` 禁写入（OPB/GMGN 服务不迁）。
  11. **gang（B6/OQ-10 CLOSED）**：按 §1.2.1——创建路由 400 拒绝 + 无 BAW/gangWs；W4/W7 只读历史 gang 行；`/api/live-wallets` 历史 `source:'baw'` 只读保留。登记 DIV-M6-003 候选。
  12. **`ExperimentDataService` 叙事依赖排除清单（N13，硬约束）**：顶层叙事 import（10-12：`extractNarrativeMaterialId`、`buildLLMAnalysis`、`deriveSuperIpLabels`）**不得**出现在 `richer-web`；方法级：
      - **排除（不迁；依赖叙事模块/表）**：`updateTokenCorpus`（758-803，调 `extractNarrativeMaterialId`）、`backfillNarrativeMaterialId`（805-882，同上）、`getExperimentNarratives`（1434-1667，调 `buildLLMAnalysis`/`deriveSuperIpLabels`，X/U）；`getExperimentNarrativeRounds`（331-349，表读，U 404，不迁）。
      - **保留（W2 读/写辅助）**：`getTrades`、`getSignals`、`getFormattedTrades`、`getFormattedSignals`、`getSignalPointTypesBySignalIds`、`getExperimentStats`、`saveSignal/saveSignals/updateSignal`、`saveTrade/saveTrades/updateTrade`、`getPortfolioSnapshots/savePortfolioSnapshot`、`updateTokenStatus`、`updateTokenCreatorAddress`、`getTokens`、`getTokenMetadataByAddresses`、`getTokensMetaForRestore`、`getFormattedTokens`、`getTokenProfilesByAddresses`、`getToken`、`getTokensWithSignals`、`getTokenStats`、`getRejectionStats`、`_getTargetExperimentIdForTokens`、`_mapLimit` 等。
      - `saveToken`（638-704）：若 W2 需要保留该写辅助，**必须剥离 `extractNarrativeMaterialId` 块（667-676）**且不写 `narrative_material_id`（引擎写路径归 M5/不使用该辅助；Web 现役路由不调用它）；建议 W2 不迁移 `saveToken` 写路径（只读迁移），避免引入叙事字段语义。
  13. **`observationSignals`（M5 abstract r5 / traders r3 对齐）**：`ObservationSignalService` **属范围内迁移（默认关）**，Gate 0 E8 排除它；W2 创建路由保留 `fourmemeWs/flapWs.observationSignals` 形状校验且不拒建（§4.2.3-6）；显式 `enabled:true` 允许（不 fail-fast）。W2 **不构造/不运行** ObservationSignalService（由 M5 引擎负责写 OBSERVE 行）；signals 读端点原样返回 `signal_type='OBSERVE'` 行（`excludeSignalType` 等过滤按 JS）。
  14. **`/api/api-status`（OQ-17 CLOSED）**：仅 4 个现役 provider（§9.4）；不读叙事配置。
  15. **`ExperimentStatsService` / `ExperimentHourlyStatsService` / `CaseSync` / executors·manual·telegram owner 对齐**：见 §14.2 跨 spec 接线表。

---

## 12. 测试映射、验收清单与 fixture 体系

### 12.1 既有 JS 单测（基线运行；`node test/_test_*.cjs`）

> 注：本机环境存在读 `src/web/services/trader-trades.js` 卡顿现象（工具层读文件受阻，`git show HEAD:...` 正常）；下述测试清单来自 test-matrix + 文件名/源码核对。QA 在 182 执行全量脚本时以标准命令为准。

- **test-matrix `richer-web`（6）**：
  - `_test_api_status_service.cjs` → W7（`crates::richer-web`，fixture `web.w7.api_status_providers`）
  - `_test_case_collections_service.cjs` → W4
  - `_test_case_routes.cjs` → W4（路由表顺序 + handler 直调）
  - `_test_executors_routes.cjs` → W5（含 dbManager 打桩 + router.handle）
  - `_test_experiment_hourly_stats.cjs` → W7（纯函数/编排；跨 backtest HR1）
  - `_test_signals_window_ticks.cjs` → **归属修正建议**：主体为前端 `experiment_signals.js` 窗口逻辑 + 模板源码锁，属 `richer-web` 资产契约/前端冒烟，不是纯后端逻辑；保留为「静态资产/前端 API 形状回归」引用，不要求 Rust 重写前端。
- **矩阵外但 web 紧密相关（建议 PM 补入 web 覆盖映射）**：
  - W2：`_test_token_returns_point_type.cjs`（含 `isSignalId`/`getSignalPointTypesBySignalIds`）、`_test_narrative_rounds_route.cjs`（U）、`_test_experiment_restart_clears_stopped_at.cjs`、`_test_experiment_stats_fifo.cjs`（backtest 权威）、`_test_point_types_picker.cjs`（C/D 段路由+模板源码锁）。
  - W3：`_test_strategy_library_validate_legs.cjs`、`_test_strategy_pack.cjs`、`_test_sell_debounce_leg_config.cjs`（各腿/UMD 镜像）、`_test_sell_gate_layer.cjs`（G 段源码锁）。
  - W4：`_test_case_token_tags.cjs`、`_test_backtest_case_channel.cjs`（消费契约）。
  - W5：`_test_manual_trade_queue.cjs`（M5 权威）、`_test_live_executor_loading.cjs`、`_test_live_dual_platform.cjs`、`_test_wallet_profile_builder.cjs` / `_test_wallet_scorer.cjs`（M3 TPA 依赖）。
  - W6：`_test_holder_series_rebuild.cjs`、`_test_price_series_rebuild.cjs`、`_test_trader_trades.cjs`（OQ-5）、`_test_signals_leg_lookup.cjs`、`_test_factor_gate_categories.cjs`、`_test_famous_behavior_tooltip.cjs`。
  - W7：无额外（事件/model-metrics 无单测）。
  - 配置校验：`_test_observation_config.cjs`、`_test_narrative_retry_config.cjs`（创建路由形状校验；observationSignals 保留校验不拒建；narrativeRetry 保留纯校验）。
- **真实 DOM 冒烟（前端资产，不改模板/JS 前提下原样跑）**：`scripts/tmp-signals-five-layer-smoke.cjs`、`tmp-signals-sell-gate-smoke.cjs`（零 DB 纯 eval/stub fetch）；`tmp-signals-trade-focus-smoke.cjs`、`tmp-signals-window-ticks-smoke.cjs`、`tmp-signals-leg-lookup-realdom.cjs`（需本地 web 实例+真实 API+Chrome/测试数据）；`tmp-famous-group-tooltip-realdom.cjs`（自包含 Chrome+stub API）。分类与必跑子集见 §3.9。
- **基线已有红灯/污染登记（不得归因迁移）**：`_test_manual_trade_queue` 部分断言依赖 stub `markBoughtByPointType`（M5 spec §9.3 已登记）；`_test_graduated_pcs_routing` 基线红（external spec §1.2）。M6 不修复这些 JS 测试；验收以新增 Rust 单测 + 对拍 fixture 为主。

### 12.2 对拍 fixture 体系（零 DB / 零网络，录制快照 + fake 注入）

统一约定（沿用 `specs/richer-analysis/tpa-sell-gate.md`）：
- **完整 JSON 样例、fake DB 调用日志格式、录制器/对拍器入口见 §3.9（N11）**；schema `web-case/v1`：`{schema,id,slice,description,cases:[{id,request,env,clock,fake_db,expect[,boot_at_ms]}]}`（W4 起可选 `boot_at_ms` 注入 `CaseCollectionService._bootAt`）；HTTP case 的 `expect` 另带 `body_sha256`/`body_length` 严格字节断言。
- **W4 `w4-service/v1`（N6 文档补记）**：`{schema:"w4-service/v1",id,slice,description,cases:[...]}`；两类 case：① `kind:"pure"` → `{id,kind,fn,args,expect:{ok,value}|{ok:false,status?,message}}`（纯函数直调）；② `kind:"service"` → `{id,kind,clock_ms?,boot_at_ms?,state,errors?,responses?,steps:[{op,args}],capture_state?,db_calls_mode?}`，`steps` 依序调 service 方法，期望 `{results:[{ok:true,value}|{ok:false,status,message}], final_state?, db_calls? | db_calls_mode:"summary" → db_calls_count/db_calls_head/db_calls_tail}`；`capture_state:false` 省略 final_state。
- 目录：`rust/fixtures/web/<slice>/`；case 字段：`request{method,path,headers,query,body}`、`env`（含未设显式 null）、`clock{now_ms}`、`fake_db{state,errors,calls}`、`expect{status,headers_subset,json,json_absent_keys,db_calls|db_calls_prefix}` 或 `$jsThrow`；缺失/undefined/null 编码规则见 §3.9；对象键序无关、数组顺序敏感。
- **API JSON 契约**：每个路由的 `{method, path, query, body(若有), params, env_flags, fake_db_state}` → `{status, content_type, json}`（或错误对象）。`fake_db_state` 为表行数组 + 断言调用日志（表/过滤/排序/range/limit/列集）。用同一组 fixture 驱动 JS 基线录制脚本（stub `dbManager.getClient()` 返回内存 supabase 链式 builder，录制 JSON）与 Rust 对拍。
- **页面 HTML 契约**：`{path, expect_status, content_type, body_sha256}`（模板文件字节 hash；**27 个提供页（含 `/token-detail`）+ 5 个 X 页预期 404**）；静态资源另表 `{path, headers_subset, body_sha256}`。
- **纯函数 fixture**：holder-series/price-series/validatePack/validateLegs/validateExperimentPointTypes/burstCooldown/标签规则/roster 解析/POST create config 校验 → 直接输入输出 JSON（不依赖 HTTP server）。
- **认证/CORS/中间件 fixture**：按 §3.9/§3.10 矩阵。
- **跨 crate 复用**：W3 校验纯函数 fixture 建议放 `richer-strategy` 测试域（`rust/fixtures/strategy/`），Web fixture 引用相同 case id 避免双份；W7 hourly 纯函数在 `richer-web`/backtest fixture 目录二选一并登记引用；W6 series 纯函数在 W6 fixture。
- **大集合**：不把真实大 JSON 进 git；现有大 fixture 索引机制见 `fixture-index.json`（182 路径 + sha256）；M6 fixtures 均为小型合成/脱敏样本。

### 12.3 验收清单（W1 先行；后续切片按 Section 13）

- [ ] W1：`cargo test -p richer-web`（零网络/零 DB）全绿；`web::server::*` fixture 对拍 0 diff（除 U/D/X 约定项）；真实本地启动 `WEB_PORT=… cargo run -p richer-cli -- web`（或等价命令）`/health` 200；静态 3 类资源头/字节对拍（11 PNG/3 CSS/26 JS/news 3 原样）；模板字节 sha256 对拍（32 模板：27 提供 + 5 X 404）；`API_TOKEN` 开/关矩阵（含 `?token=` 空串、`text/html` 401）；CORS 矩阵（不命中 OPTIONS 仍 204）；非法 JSON → 500 文案一致；**W1 必跑 DOM 冒烟子集与命令见 §3.9 末条**。
- [ ] W2–W8：每切片在「无 DB 内存 fake」单测 + 录制快照对拍 0 diff；**W2 必含 B1–B4/B5(DIV-M6-001)/B6/N7/N12/N15/N17 反证**；**W7 必含 api-status 4 provider 精确矩阵**；**W8 必含 ave-api-client.md fixture 契约**；真实本地实例运行下：加载现有页面（模板+静态）无 console error 的路径由既有前端冒烟脚本覆盖（不要求重跑重型页面数据）。
- [ ] 反向断言：每条错误文案精确到 JS 源代码；每个「JS 吞错 200」的行为有专门断言（防 Rust 擅自改 500，含 B1 save 失败 200、B2 metadata DB 错 200 `[]`、tokens-with-signals 失败 200）；每个 404 顺序（固定子路径先于 `:id`）有路由表测试；`service key` 红线：所有 repo 构造断言使用 service key（fake 记录 key 来源），`/api/supabase-config` 仅 anon；**删除红线断言：DELETE/clear-all 有数据 409 + `db_calls` 无 delete（§4.2.7）**；**B3 trades JSON 四键省略断言**。
- [ ] 完整性/红线：不在 182 起 web；不运行真实 Supabase 重查询；不删除有数据实验（DIV-M6-001）；不接叙事/新闻/Jev/OPB/GMGN API/gang 引擎（仅 Gate 0 投影/只读表；gang 历史只读 §1.2.1）；无 `Date.now` 泄漏进纯函数（时钟注入；api-status/apidity 探针/缓存走 Clock）。

---

## 13. Rust 切片与模块建议（M6 分解，供 PM 建任务卡）

> 目标 crate 统一 `richer-web`；`richer-cli` 增 `web`（起服务）与复用 `case-sync` 子命令（182 工具）；`richer-core` 只承接可复用纯叶子（jsnum/Clock/排序约定/错误结构），**不把 Web HTTP/展示逻辑放进 core**。生产 adapter 依赖 `axum`/`tower-http`/`http` 等（M5 O-15 已批，精确版本在切片报告列出并交 QA）。纯逻辑/服务层一律 trait 注入（DB、Http、Fs、Clock、Logger、Sleeper、Crypto），零网络零 DB 单测。

| 切片 | 路由数 | 范围 | 依赖 crate | 主要交付物 | 建议任务 id |
|---|---:|---|---|---|---|
| **W1** 核心服务器 | 5(+中间件) | §2–§3：config/env、中间件顺序、cors、auth、static、templates、404/error、`/` `/health` `/api` `/api/supabase-config`、静态/HTML fixture | `richer-core`、`richer-config`、`richer-supabase`(后续) | `richer-web` 骨架 + `WebAppState` traits + `static_files`/`pages`/`middleware` + pages/fixtures | M6-T1 |
| **W2** 实验管理与数据 | 43 | §4：ExperimentFactory/Trade/TradeSignal 实体与 repo、创建校验链（B1/B6/N7）、实验 CRUD、**删除 fail-closed DIV-M6-001（DELETE/clear-all §4.2.7/§4.2.11）**、signals/trades/tokens/portfolio/stats/rejection/cheat-detections/blacklists/kline/refresh-prices/position-analysis 读、judge；**不迁 ExperimentDataService 叙事方法（§11.3-12）** | `richer-core`、`richer-config`、`richer-supabase`、`richer-strategy`（创建校验/表达式/PreBuy/GMGN 键集）、`richer-analysis`（TPA）、`richer-backtest`（ExperimentStatsService） | `routes::{experiments, experiment_data, position_analysis, kline}` + `services::{experiment_repo, experiment_data, position_analysis, kline, price_refresh}` + fixtures | M6-T2（可拆 T2a CRUD/创建、T2b 数据读、T2c 展示分析） |
| **W3** 策略库 | 11 | §5：validatePack/validateLegs/validateBurstCooldown/validateExperimentPointTypes、registry endpoints、CRUD/乐观并发、usage；**建议纯校验落 `richer-strategy`**（与 `condition-evaluator`/`strategy-engine-legs` 同源） | `richer-strategy`（主）、`richer-core`（常量/注册表常量）、`richer-fa`（`getAvailableFactorIds` 键集，M1）、`richer-analysis`（module-registry/point-type-router/sell-point-type-router 按 M1/M3 归属）、`richer-supabase` | `routes::strategy_library` + 复用 `richer-strategy::pack_validate` + fixtures | M6-T3 |
| **W4** Case 集合 | 20 | §6：service 校验/列表聚合/标签/同步状态机/全局串行链/租约/水位；18 路由；同步执行器可被 CLI 复用 | `richer-core`、`richer-supabase`、`richer-config`（可选）、`richer-analysis`（共享 `case_collection` 核心）；**不依赖** backtest | `w4::{mod,service,sync}` 共享核心薄适配 + `CaseSyncRunner`（web/CLI 共用）+ fixtures | M6-T4（可拆 T4a CRUD/标签、T4b 同步） |
| **W5** 钱包/执行器/手工/持有者/交易者 | 29 | §7：wallets CRUD（吞错 quirk）、executors（M5 §4.10.3）、manual（M5 §4.8.9）、live-wallets、token-holders、add-pump/good、analyze-position | `richer-engine`（Executor/CryptoUtils/manual 契约）、`richer-analysis`（analyzeWallet/TPA）、`richer-supabase`、`richer-core`、`richer-config` | `routes::{wallets, executors, manual_trades, live_wallets, token_holders, trader}` + services + fixtures | M6-T5 |
| **W6** 图表与代币全局读 | 13 | §8：ticks、holder/price series（纯函数 + N4 护栏顺序）、token-ticks info、tokens/profiles、rosters（文件/DB 缓存）、buy-point-sets、trader trades（OQ-5 默认=内联基线）、gmgn-wallet-profiles（U 保留只读） | `richer-core`（jsnum/排序）、`richer-config`（rosters/sets 目录）、`richer-analysis`（token_profiles 读取）、`richer-supabase` | `routes::{charts, rosters, buy_point_sets, trader_trades}` + `services::{series, rosters, buy_point_sets}` + fixtures | M6-T6 |
| **W7** 监控与运维 | 12 | §9：events（去叙事 enrich → DIV-M6-002 候选）、events purge、model-metrics、hourly-stats（HR1/HR2 实现归 `richer-web`，契约 backtest spec §4.3；gang 历史只读）、api-status（**4 provider：apidance/ave/gmgn/ankr，OQ-17 CLOSED §9.4**） | `richer-core`、`richer-config`、`richer-supabase`（HR1/HR2 纯函数在 `richer-web`，按 ST-OQ-6/HR1-HR2 无 backtest 反向依赖；可复用 core 常量） | `routes::{events, model_metrics, hourly_stats, api_status}` + services + fixtures | M6-T7 |
| **W8** AVE 工具族 | 30 | §10：wallet-analysis 任务/画像/标签/同步（N10 细节）；AVE 代理 17 条（含 platform/tokens 与 wallet/query）；4 页面；**AVE 客户端内部契约见 `specs/richer-web/ave-api-client.md` rv1（B7/OQ-18 CLOSED）** | `richer-core`、`richer-config`、`richer-supabase`；`services::ave_client`（trait + reqwest/hyper 生产 adapter） | `routes::{wallet_analysis, ave}` + `services::{wallet_analysis, ave_client}` + fixtures（含 `w8/ave_client/`） | M6-T8（可后置/独立） |
| **U 裁定** | 7 | §11.1（**已闭合**：2 保留 → `/token-detail` 页面并入 W2 页、`gmgn-wallet-profiles` 并入 W6；5 叙事耦合 → 404） | `richer-core`、`richer-supabase`（gmgn profiles 只读） | 路由表负向/正向测试 | M6-T1/M6-T2/M6-T6 附带 |
| **排除 X/D** | 34 | §11.2/11.3：不注册/404（DIV-M6-002/004 候选） | — | 路由表负向测试 | M6-T1 附带 |

**`richer-cli` 入口**：`richer-cli web`（读 `WEB_PORT`/`.env`、起 `richer-web`；本地 only）；可选 `richer-cli case-sync`（复用 W4 `CaseSyncRunner`，替代 182 上 `scripts/sync-case-collection.cjs`——M6/M7 切换项，不在 W4 硬性要求）。
**`richer-core` 建议补件**：`jsnum`（已存在）用于 `parseInt/parseFloat/Number/toFixed/toLocaleString` 等价；`Clock` trait；统一 `ApiError{status, message}` 结构可放 `richer-web`（与 core 通用 Error 区分）；`localeCompare` 排序约定需按 `DIV-M1-T3-001` 原则登记（famous smartmoney 保序用 IndexMap；buy-point-sets 的 `localeCompare` 若与 UTF-8 字节序不同需 fixture 锁定/divergence）。
**依赖方向（遵守 `design/crate-dependency-adjudication.md`）**：`richer-web` 为上层，可按需依赖 `richer-core/config/supabase/strategy/fa/analysis/backtest/engine`；纯逻辑 crate 不反向依赖 web；`richer-web` 不得引入 `richer-collector`（除 M5 spec 明确共享的 traits 经 Lead 冻结；`analyze-position` 走 `richer-analysis` 的 TPA 服务而非 collector）。
**O-15 CLOSED 依赖口径（Lead 2026-12-24 裁定，与 M4 external r4 §8.4 / M5 abstract r5 / traders r3 一致）**：仅生产 adapter 层允许精确锁定版本引入 `axum`/`tower-http`/`http`（**仅 M6 `richer-web`**）与 `reqwest`（或 `hyper`，用于 AVE 客户端/api-status 外网 adapter；`tokio` 仅 adapter）；纯逻辑/服务/校验/序列化/映射 crate 分支不得依赖异步/网络/EVM/加密 crate；**禁止 bigdecimal/num-bigint/ruint/alloy-primitives**（本 crate 不需要 U256/Decimal；如范围数值比较用 `richer-core::jsnum`/`DecimalSpec{20|60}` 既有实现）；新依赖须在切片报告列出精确版本/许可证/传递依赖并交 QA 审阅；业务逻辑 trait 注入、零网络零 DB 单测。`richer-web` 不依赖 `richer-collector`；M5/mock 不反向。

**跨 spec 依赖与 owner 对齐（核对结果）**：
- **`TpaGateService` / `wallet-scorer` / `wallet-profile-builder`**：owner = `richer-analysis`（`tpa-sell-gate.md` §3.2 + `wallet-profile-scoring.md` r2）；Web `analyze-position`/`PositionAnalysisService` 只按接口调用，不重写算法/不落表。
- **`ExperimentStatsService`**：owner = `richer-backtest`（`tick-cache-writebuffer-stats.md` §4.1/§4.2）；Web `analyze-all` / `PUT /api/experiment/:id/stats` 经 M2 API 调用（W2 不重写 FIFO/收益口径）。
- **`ExperimentHourlyStatsService`（HR1/HR2）**：按 `tick-cache-writebuffer-stats.md` §4.3 / ST-OQ-6 默认归 `richer-web`（M6）；W7 实现纯函数 7 个 + 编排；不反向依赖 M2；查询红线（wss_events 禁 ORDER BY/6h 分片/count 对账/ms 二分/单平台失败降级）与 M2 同口径；`PLATFORMS` 含 gang 仅历史只读。
- **CaseSync**：`CaseCollectionService` 同步执行器抽为 `CaseSyncRunner`（web 进程内单 worker 串行链 + 租约/水位/对账），`richer-cli case-sync` 复用为 182 正式通道（§6/§14 OQ-7）；Web 本地单实例假设保留；不在 182 起 web。
- **executors / manual / live-wallets / CryptoUtils / ExperimentEventService / TelegramNotifier / ObservationSignalService**：权威 = `traders-live.md` r3 §4.8.9/§4.10.2/§4.10.3/§4.10.4/§4.10.6.1 与 `abstract-engine-mechanisms.md` r5 §3.6/§11/§15.1。Web 只做 HTTP 路由/校验/响应/DB 调用；`ObservationSignalService` 属**M5 范围内默认关**（非 Gate 0 排除；Web 创建校验保留 `observationSignals` 形状且不拒建；Web 不运行它）；Telegram 探针/通知不在 Web（api-status 仅 `ave/apidance` 探活 + 静态状态）；`ExperimentEventService` 写库归 M5，W7 读/purge `experiment_events`（去叙事 enrich）。
- **外盘（external r4）**：Web 不订阅/不交易外盘；`portfolio_snapshots` 读契约仅消费 M5 `PortfolioRepo` 表形状；`/api/live-wallets` 读 `config.wallet`（不触碰 external）。
- **删除红线一致**：DIV-M6-001 与 M2/M5 不删实验/不删有数据行红线一致；`wss_price_ticks` 直连口径新行 `experiment_id=NULL`（免级联），删除探针仍检查历史 `experiment_id` 关联行；exp-cleanup 工具属 182 运维 CLI（用户裁定后另跑），不属 Web。
- **Gate 0 统一**：`gang`（§1.2.1/B6）、叙事/新闻/news-monitor/OPB/legacy preBuy/GMGN 默认关服务（§11.3）、Jev v1 不迁——Web 创建路由保留这些段/字段的纯形状校验（`narrativeRetry`/legacy 因子键集由 `richer-strategy` 冻结），不执行其服务。

---

## 14. OPEN-QUESTIONS 闭合表（OQ-1..20 全部单一默认或已裁）与偏离登记

> rv1 的 20 项 OPEN-QUESTION 在 rv2 全部关闭：**已裁（Lead）** 5 项（OQ-9/OQ-10/OQ-17/OQ-18 + B5 DIV-M6-001 批准），其余为**默认闭合（本文件给出单一可执行口径，实施固定，若 Lead 另裁再改）**。不得擅自改业务语义；偏离集中在 §14.3。

| 编号 | 问题 | 证据 | 最终口径（单一）/ 状态 |
|---|---|---|---|
| **OQ-1** | X 33 条停用路由返回 | active-surface Gate 0；`route-matrix.json` | **默认闭合**：统一 404 `{success:false,error:'Not found'}`；`/api/events` 去叙事 enrich；`token-detail` 页面保留（其 X API 404 降级）。差异登记 **DIV-M6-002 候选**（§14.3，待 Lead 登记）。 |
| **OQ-2** | U 路由 + `narrativeRetry` 校验 | §11.1；`web-server.js:899-927, 1212, 2173, 2415-2437, 2695, 296` | **默认闭合**：`token-detail` 页面保留、`gmgn-wallet-profiles` 只读保留；`backfill-material-id`/`narrative-rounds`/`GET•POST narrative`/`tokens/:address/twitter` 5 条 → 404；`fourmemeWs/flapWs.narrativeRetry` 保留纯形状校验（不执行叙事）。 |
| **OQ-3** | `gmgn-wallet-profiles` 与 `arb-bot-wallets` 只读 | §8.3/§8.7 | **默认闭合**：均保留只读 `gmgn_wallet_profiles`；**禁止调 GMGN API、禁止写该表**（OPB/GMGN 服务不迁）。 |
| **OQ-4** | D 路由 `/api/experiment/:id/metrics` | `web-server.js:2301-2319` | **默认闭合**：不实现 → 404；**DIV-M6-004 候选**；不猜实现 `runtime_metrics`。 |
| **OQ-5** | `trader/:address/trades` 口径二选一 | §8.6；`web-server.js:3201-3294` vs `trader-trades.js`（129 行） | **默认闭合**：**复刻基线内联旧实现**（`trader_address` 等值 + `block_time desc` + 无 EVM 校验；N5 全批并发）为唯一 W6 fixture；`trader-trades.js` 新口径不作默认，`_test_trader_trades` 标 jsOnly/后续；若 Lead 改裁新口径登记 **DIV-M6-006 候选**并替换 fixture。 |
| **OQ-6** | `TokenHolderDataService` `select('id, name')`（行 70） | `TokenHolderDataService.js:69-75`；`docs/database.sql:108-122` | **默认闭合**：复刻现状——吞查询错 → `experimentMap` 空 → `experiment_name` 回落 `experiment_id.substring(0,8)`（不修列）。 |
| **OQ-7** | Case 同步链单实例/CLI | `CaseCollectionService.js:164-178`；记忆 `local-web-debug-traps` §5 | **默认闭合**：W4 保持 per-process 串行链 + 单实例假设（租约/水位保留）；`richer-cli case-sync` 复用 `CaseSyncRunner` 作为 182 正式同步通道；182 禁起 web。 |
| **OQ-8** | HTTP 头对拍范围 | §3.2/§3.6；Express 5.2.1/cors 2.8.6 | **默认闭合**：严格契约 = status + `Content-Type` + CORS/Cookie/静态缓存头（`Set-Cookie` 属性顺序、`Vary`/ACAO/ACAC、no-store 等）+ body；**不含** ETag 具体值、`X-Powered-By`（登记排除说明）。 |
| **OQ-9** | 破坏性删除端点 vs 红线① | `web-server.js:1195-1210, 2746-2764`；CLAUDE 红线 1 | **已裁（Lead，B5）**：must fail-closed。`DELETE /api/experiment/:id`：14 表序归属探针 + running 守卫；有数据/running → **409**、零 DELETE；仅空且非 running → JS 语义删除 200。`clear-all`：任一列表实验有数据/running → 整体 409、零 DELETE；全空才逐个删。**DIV-M6-001**（safety divergence，Lead 批准，由 Lead 登记 `divergence.json`；内容见 §4.2.7/§14.3）。 |
| **OQ-10** | gang 创建/兼容 | `web-server.js:692-696, 814-849`；`ExperimentHourlyStatsService.js:41,66-72`；active-surface | **已裁（Lead，B6）**：`POST /api/experiments` `platform='gang'` → 400 fail-fast（先于 DB/策略/CryptoUtils；不建行不 validate/save）；删除 BAW 第四源/`gangWs` 透传与校验；W4 `CASE_PLATFORMS`/W7 `PLATFORMS` 的 gang 仅历史只读兼容；`/api/live-wallets` `source:'baw'` 仅历史行。**DIV-M6-003 候选**（待 Lead 登记）。 |
| **OQ-11** | `PUT /api/experiment/:id` `config=null` 覆盖 | `web-server.js:1120-1136`；`ExperimentFactory.js:343-362`；`docs/database.sql:113` config NOT NULL | **默认闭合**：按基线逐位复刻（`updateConfig(id, null, ...)` 写 `config: null` → DB NOT NULL 错误 → `updateConfig` catch `{success:false,error}` → 路由 500 `{success:false,error}`；不存在同样 500 `实验不存在` 路径）；修复为「只改 name/description」须 Lead 另裁并登记 DIV（不在默认）。 |
| **OQ-12** | Web 是否新增引擎任务控制 | `web-server.js:1178-1192`；`main.js:350-359`；runbook §2.2 | **默认闭合**：Web 不做进程启停/控制面；`PUT /status` 仅写 DB 行（不校验值域）；启停只 `main.js start-experiment`（live 唯一入口）；手工队列/锁由 M5 引擎 2s 轮询消费。 |
| **OQ-13** | `getExperimentStats`/`getTokenStats` 的 `direction`/`tradeType` 恒 0 | `ExperimentDataService.js:361-365, 1317-1318`；`entities/Trade.js:26-77, 108-132` | **默认闭合**：按 JS 行为复刻恒 0（B3 四键省略同属 Trade 实体映射 quirk）；不修。 |
| **OQ-14** | early-trader-blacklist-stats 读 legacy preBuy 字段 | `web-server.js:2003-2128` | **默认闭合**：保留只读历史端点（不执行 legacy preBuy）；缺字段按空统计；**B4 首次 uniqueParticipants 语义复刻**。 |
| **OQ-15** | W3 `validateLegs` 依赖停用服务 PreBuy/GMGN 键集 | `StrategyLibraryService.js:92-111`；`strategy-engine-legs.md` §2.2/§4.4 | **默认闭合**：`richer-strategy` 已冻结 PreBuy **82** 键 / GMGN **28** 键只读键集（fixture 从 JS 录制，只用于校验，不迁移服务）；W3 引用该 fixture，不另录。 |
| **OQ-16** | `ENCRYPTION_KEY` 缺失 | M5 `traders-live.md` §4.10.2；`ExecutorService.js`；`web-server.js:812` | **默认闭合**：缺 key 时加密（executors 录入 / create live privateKey）与解密 fail-fast（明文错误，不生成临时 key；对应 HTTP 500 明确文案）；与 JS 临时 key 差异属 M5 安全契约（随 M5 DIV/部署 env 必配执行）。 |
| **OQ-17** | `/api/api-status` provider 清单 | `api-status-service.js:153-263`；Lead 裁定 | **已裁（Lead，B8）**：仅保留现役 **4** 项，顺序 `[apidance, ave, gmgn, ankr]`；排除 `siliconflow/typesafe/glm-news/news-watch/justoneapi`；不读 `config/narrative-engine.json`/`src/narrative/utils`；`checkedAt` 动态 ISO/静态 null；locale en-US；失败语义 §9.4。响应形状差异（9→4 provider）登记 **DIV-M6-006 候选**（或并入 OQ-17 记录，由 Lead 登记）；`_test_api_status_service.cjs` 用例集同步裁剪（§9.4）。 |
| **OQ-18** | W8 AVE 客户端契约缺失 | `src/core/ave-api/*` | **已裁（Lead，B7）**：补 `docs/rust-migration/specs/richer-web/ave-api-client.md` rv1（完整 HTTP/解析/错误/边界 + fixture 清单）；W8 不再阻断，开工前置 = 按该 spec 的 `AveClient` trait/stub HTTP fixture。 |
| **OQ-19** | 微信登录绕过 | `web-server.js:82-146`；全仓 grep 无微信/login/session | **默认闭合**：M6 无微信 OAuth/登录页/用户表/session；仅可选 `API_TOKEN` cookie 鉴权（未设=匿名，测试默认未设）；若存在仓库外网关属部署范围不在 M6。 |
| **OQ-20** | `WEB_PORT`/dotenv 路径 | §2.1；`web-server.js:8,58`；`dbManager.js:6` | **默认闭合**：缺省端口 3000；确定性读 `<repo_root>/config/.env`（不依赖 cwd；当前值 3010）；启动日志打印实际端口；测试注入 env；`ENCRYPTION_KEY` 无临时兜底（OQ-16）。 |

### 14.3 Divergence 登记与候选（DIV-M6-001 已由 Lead 批准；其余候选待 Lead 登记 `divergence.json`）

| DIV | 状态 | 内容 | JS 基线对照 |
|---|---|---|---|
| **DIV-M6-001** | **accepted-lead（safety，Lead 批准）** | 实验删除红线 fail-closed：`DELETE /api/experiment/:id` 先按 14 表固定顺序做归属 count-head 探针（任一 DB 错 500 零删）→ 命中任一 → **409** `{success:false,error:'实验存在归属数据（…），拒绝删除：绝不删有数据的实验（红线①），请只停进程并置 status=stopped 留行，是否删除须由用户裁定', blockingTables:[…]}` 且零 DELETE；再 load 检查 running → 409；仅空且非 running 才 delete → 200 `{success:true}`。`DELETE /api/experiments/clear-all` 任一列表实验有数据/running → 整体 409 零 DELETE；全空才逐个删；delete 失败中止 500 不虚增 cleared。 | JS `web-server.js:1195-1210` → `ExperimentFactory.delete`（`ExperimentFactory.js:274-295`）直接 DB `delete().eq('id')` 级联删子表；`clear-all`（`web-server.js:2746-2764`）循环 1000 条、忽略 delete 返回值 `cleared++`。差异：Rust 绝不级联删有数据实验（用户红线①）。fixture：`w2/delete_guard.json`（14 表序探针、有数据 409、running 409、空 200 一次 delete、探针错 500、clear-all 整体拒绝/全空/中途失败；断言 `db_calls` 无 delete 于拒绝场景）。 |
| **DIV-M6-002** | **accepted-lead**（默认口径，Lead 2026-12-25 批准登记） | X 33 路由 + 5 不迁 U 路由统一 404；`/api/events` 不执行叙事 enrich（`summary/details` 原样返回）；`/token-detail` 页面保留但叙事/Twitter API 404 降级。 | JS 页面 200 HTML、API 业务 JSON；events enrich 注入叙事字段。Gate 0 已接受随服务不迁。 |
| **DIV-M6-003** | **accepted-lead**（B6 Lead 裁定 2026-12-25；已登记） | `POST /api/experiments` 拒绝 `platform='gang'`（400 `platform=gang 已停用且不在 Gate 0 迁移范围（可选 fourmeme / flap / both）`）并删除 BAW 分支/`gangWs` 透传与校验；W4/W7 gang 只读历史兼容。 | JS `VALID_PLATFORMS` 含 gang、BAW 第四源、`gangWs` live 段、gang 校验循环。Gate 0 gang 不迁。 |
| **DIV-M6-004** | **accepted-lead**（默认口径，Lead 2026-12-25 批准登记） | D 路由 `/api/experiment/:id/metrics` 恒 500 → Rust 404。 | JS 调未定义 `getRuntimeMetrics` → TypeError 500。 |
| **DIV-M6-005** | **accepted-lead**（ave-api-client rv1 §9，Lead 2026-12-25 批准登记） | AVE 客户端畸形响应路径的 JS 运行时 TypeError/JSON.parse 文案不逐字（仅保证 500 `{success:false,error}` 与正常形状逐位）。 | JS 映射阶段 `data.map is not a function`/`Cannot read properties of null ...` 等 V8 文案；axios 非 JSON 静默。 |
| **DIV-M6-006** | **accepted-lead**（OQ-17 api-status 9→4，Lead 2026-12-25 批准登记；OQ-5 保持默认旧口径不复用此号） | `/api/api-status` providers 9→4（`[apidance, ave, gmgn, ankr]`）；不读叙事配置；排除服务探活取消；OQ-5 若改裁新口径亦用此号（二选一使用）。 | JS 6 动态（apidance/siliconflow/typesafe/ave/glm-news/news-watch）+3 静态（gmgn/justoneapi/ankr）。 |
| 说明 | — | **非 DIV 的内部事实修正**（B1–B4、N1–N18）均为 JS 基线逐位复刻，不产生偏离。 | — |

### M5 / M2 / M3 接线边界汇总（供 QA 预审）

| 边界面 | JS 事实（证据） | Rust 接线建议 |
|---|---|---|
| 任务控制 start/stop | Web **无**启停能力；`PUT /status` 只写 DB（`web-server.js:1178-1192`）；start 只 `main.js start-experiment`（`main.js:350-359`），live 只能该入口（runbook §2.2） | M6 不实现 control-plane（OQ-12 CLOSED）；`status` 路由仅 DB 更新（保留 status 值域不校验现状）。 |
| 手工交易队列 | Web 写 `manual_trade_requests`（pending），引擎 2s 轮询 CAS 消费（M5 §4.8.9）；`manual-*` 路由不触及引擎内存 | M6 W5 只做路由/校验/DB 写入；消费逻辑 M5 `manual.rs`；共享列名/状态常量为单一真相。 |
| 持仓锁 / 禁止买锁 | Web 读写 `experiment_tokens.manual_sell_locked/manual_buy_locked`；引擎轮询刷新内存镜像（M5 §4.8.9） | W5 两 PUT 路由写列并 select 回读；引擎消费归 M5。 |
| Portfolio | 引擎/回测写 `portfolio_snapshots`；Web 只读（`ExperimentDataService.getPortfolioSnapshots`） | W2 读路径；M5 `PortfolioRepo` 契约共享表结构（`DIV-M5-LIVE-003` 相关安全条款）。 |
| Signals/Trades/Cheat | M5/M2 引擎写 `strategy_signals/trades/cheat_detection`（含异步队列/写缓冲）；Web 只读 | W2/W7 读服务；分页/列集/filters 保持；不写这些表（除 `/api/experiments/analyze-all` `/stats` 写 `experiments.stats`、refresh-prices 写 `experiment_tokens.current_price_usd`、judge 写 `human_judges`、wallets 等明确写端点）。 |
| 事件 `experiment_events` | 引擎调 `ExperimentEventService.createEvent`（M5 §4.10.4）；Web 读 `/api/events` + purge | W7 读/purge；写入归 M5；去叙事 enrich。 |
| TPA `analyze-position` | Web 进程内同步 `new TpaGateService(...)` + `wallet-scorer`（`PositionAnalysisService.js:605-651`） | W5 调 `richer-analysis` 服务 API（M3）；DB/HTTP 经 trait 注入；性能/索引契约同 M3 spec。 |
| `ExperimentStatsService` | Web `/api/experiments/analyze-all`、`/api/experiment/:id/stats`（PUT）调用；口径在 backtest spec | M2 提供实现，M6 调用（避免双份统计语义）。 |
| `ExperimentHourlyStatsService` | 纯函数+编排归 backtest spec HR1/HR2（默认落 richer-web） | M6 W7；wss_events 查询红线与 M2 一致。 |
| `ExecutorService`/`CryptoUtils` | M5 §4.10.2/§4.10.3 权威；Web 路由层 M6 | W5 复用 M5 纯逻辑/加密 trait，不重复实现 scrypt/AES。 |
| Case 同步重任务 | 本地 web 跑小同步；182 用 `scripts/sync-case-collection.cjs`；禁止 182 web | W4 服务抽为可复用 `CaseSyncRunner`；`richer-cli` 提供 `case-sync`（OQ-7 CLOSED）；部署文档遵循「本地 web / 远程 CLI」。 |
| 观察信号 `ObservationSignalService` | 默认关；M5 abstract r5 E8 例外、范围内迁移（traders r3 §4.10.6.1）：显式 `enabled:true` 不 fail-fast | Web 只做 `observationSignals` 形状校验且不拒建（§4.2.3-6）；服务实现/写 OBSERVE 行归 M5；W2 signals 读透传 OBSERVE 行。 |
| 实验删除 | JS 直接级联删（`web-server.js:1195-1210, 2746-2764`） | **DIV-M6-001 fail-closed**（Lead 批准）：有数据/running 409 零删；仅空实验可删；clear-all 整体拒绝（§4.2.7/§4.2.11）；与红线①/M2/M5 一致。 |
| W8 AVE 客户端 | `src/core/ave-api/*` 内部 HTTP/解析/错误 | 契约权威=`specs/richer-web/ave-api-client.md` rv1；`richer-web::services::ave_client` trait + 生产 reqwest/hyper adapter（O-15）；测试 stub HTTP 零网络。 |
| O-15 依赖 / Decimal / U256 | M4 external r4 §8.4 / M5 abstract r5 / traders r3 同口径 | `axum`/`tower-http`/`http` 仅 M6 `richer-web`；`reqwest`/`hyper`/`tokio` 仅 adapter；纯逻辑零异步/网络/EVM/加密；禁 bigdecimal/num-bigint/ruint/alloy-primitives；新依赖切片报告列版本/许可证/传递依赖交 QA（§13）。 |

---

## 15. 修订记录（rv1 → rv2）与 QA 项闭合映射

| 版本 | 日期 | 变更 |
|---|---|---|
| rv1 | 2026-12-24 | 初稿：覆盖 204 条路由（163 现役 W1–W8 / 7 U / 1 D / 33 X），W1 核心语义、W2–W8 逐族契约与切片建议、fixture 体系、20 项 OPEN-QUESTION 与 M5 接线边界。 |
| **rv2** | **2026-12-25** | 按 QA 预审 `docs/rust-migration/gates/qa-m6-web-server-core-spec-review.md`（NEEDS-FIX B1–B8 + 非阻塞 N1–N18）与 Lead 裁定修订：B5 删除红线 fail-closed + DIV-M6-001；B6 gang 统一拒绝/历史只读；B7 新增 `ave-api-client.md`（W8 客户端完整契约）；B8 api-status 4 provider 精确契约；B1–B4 按 JS 源码修正；N1–N18 全修；OQ-1..20 全部闭合；跨 spec（M3/M4/M5/abstract r5/traders r3/external r4/backtest HR1-HR2/O-15）依赖与 owner 对齐；新增 fixture 样例/录制对拍器入口/DOM 冒烟步骤/边界 fixture。 |

### 15.1 QA 项闭合映射（B1–B8 / N1–N18 → rv2 修订位置）

| QA 项 | 摘要 | rv2 位置（已修） |
|---|---|---|
| **B1** | POST `/api/experiments` 创建失败契约（validate 先于 save；save 吞错返回 false 被忽略→200；fromConfig TypeError） | §4.1 `ExperimentFactory`；§4.2.3 第 8 步分支表 + fixture（§4.4） |
| **B2** | `tokens/metadata` DB 错 → 200 `{success:true,data:[]}` | §3.8-6；§4.2.20；§4.3/§4.4 反证 |
| **B3** | `Trade.fromDatabaseFormat` 丢 4 列 → trades JSON 省略 `error_message/tx_hash/gas_used/gas_price` | §1.1 行 28；§4.1 Trade；§4.2.12/§4.2.16/§4.2.21；§4.3/§4.4 |
| **B4** | early-trader `uniqueParticipants` 首次命中值（非 max） | §4.2.25；§4.3/§4.4 反例 |
| **B5** | 删除红线（OQ-9）fail-closed + DIV-M6-001 | §0-11；§1.2/§1.3 DELETE 行；§4.2.7；§4.2.11；§4.4；§14 OQ-9/§14.3；§11.3-15 |
| **B6** | gang 不迁：创建 400、删 BAW/gangWs、W4/W7 历史只读 | §0-12；§1.2.1；§4.2.3 第 1/5/6 步；§4.2.3 live 钱包；§6.2（CASE_PLATFORMS/N18）；§7.3 live-wallets；§9.3 PLATFORMS；§14 OQ-10/§14.3 DIV-M6-003 |
| **B7** | W8 AVE 客户端内部契约 + fixture | 新增 `docs/rust-migration/specs/richer-web/ave-api-client.md` rv1；§10.2 公共结构/表格方法列；§10.3；§14 OQ-18 |
| **B8** | `/api/api-status` 4 provider 精确清单/顺序/字段/checkedAt/locale/失败语义/fixture | §9.4 全节重写；§9.5；§14 OQ-17；§12.1 测试用例变化；§14.3 DIV-M6-006 |
| **N1** | 静态文件计数 26 JS/11 PNG/3+1 CSS/2 news JS/3 news 总 | §1.1 行 30；§3.3 清单 |
| **N2** | web-server 内联 API 104 条（146=9 USE+33 页+104 API） | §1.1 行 1 |
| **N3** | 行号漂移（default.json :160；dbManager key :65；TokenHolder :70；trader-trades 129 行；DEFAULT_TIMEOUT :10） | §0-7；§2.1；§3.8；§7.2；§14 OQ-6；§1.1 行 26 |
| **N4** | series 护栏顺序：先 break 后 >MAX_ROWS | §3.7；§8.2；§3.9 边界 fixture |
| **N5** | trader trades symbol/platform 全批并发（无并发上限） | §3.7；§8.6 附近 |
| **N6** | analyzeWallet 顺序：scoreProfile 先于 DB 合并 | §7.4；§7.5 fixture |
| **N7** | strategy 字段 truthy / `!== undefined` / case start/end `Number.isFinite` | §4.2.3 第 3、7 步；§4.3/§4.4 |
| **N8** | holder-blacklist-stats 分页 `hasMore`/error 未检查；early wallets count error 未检查；uniqueParticipants 同 B4 | §4.2.25 |
| **N9** | api-status 静态 `checkedAt:null`、apidance `toLocaleString` locale、AVE 等细节 | §9.4；fixture §9.4/§9.5 |
| **N10** | wallet-analysis 细节（progress 2、blockchain=tokens[0]、sync 不检错、_generateStats 空） | §10.1；§10.3 fixture |
| **N11** | fixture schema 样例/fake DB calls/录制器对拍器入口/真实 DOM 冒烟指向 Rust 与 W1 必跑命令 | §3.9；§3.10；§12.2；§12.3 |
| **N12** | PositionAnalysis summary 字段、`asOfMs != null`、新源失败静默回落、三分支返回键集 | §4.2.26；§4.3/§4.4 |
| **N13** | ExperimentDataService 叙事 import/方法排除清单 | §1.1 行 10；§11.3-12；§13 W2 |
| **N14** | gang 历史只读统一口径 | §1.2.1；§3.8-4；§7.3；§9.3；§13 |
| **N15** | `PUT tokens/:address` 0 行仍 success:true | §4.2.22；§3.8-6；§4.4 |
| **N16** | CORS OPTIONS 不命中仍 204/无 ACAO；token `queryToken &&`；`res.send` text/html | §3.1；§3.2；§3.9 fixture |
| **N17** | tokens-with-signals `new Date(null)=0`/undefined=NaN 稳定排序 | §4.2.18；§4.4 |
| **N18** | addToken platform 异常文案补 `（${addr}）`；cheatCheck.actFrontGate `!== undefined && !== null`；PUT token 0 行同 N15 | §6.2；§4.2.3 第 6 步；§4.2.22 |

**修订后计数**：路由 204 不变（W1 5 / W2 43 / W3 11 / W4 20 / W5 29 / W6 13 / W7 12 / W8 30 = 163；U 7（2 保留+5 404）；D 1（→404）；X 33（→404））；静态 43 文件（11 PNG+3 css+26 js+2 news js+1 news css）；模板 32（27 提供 + 5 X 404）；api-status providers 4（[apidance, ave, gmgn, ankr]）；`_test_api_status_service.cjs` 用例裁剪（test-matrix 条目数 6 不变）。

