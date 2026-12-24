# richer-web · Web 后端核心（server core / 静态与模板 / 路由族切片）语义规格（M6 rv1）

> 状态：rv1 初稿（rm-js-archaeologist，2026-12-24）——待 QA 预审 / Lead 裁定 OPEN-QUESTION
> 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`；`git diff 093732b3..HEAD -- src/web-server.js src/web/` 为空，工作区该范围干净，2026-12-24 本地核对）
> 注册表快照：PT333 / SPT8 / FP183 / CF1 / AF3 / BPF3
> 目标 crate：`richer-web`（ledger `web.backend`，M6 `pending`；M0 骨架 `rust/crates/richer-web`）；依赖/工具薄壳见 §12
> 对拍口径：`docs/rust-migration/README.md`（非浮点逐位一致；浮点 abs/rel ≤ 1e-9；缺失 ≠ null；对象键序无关、数组顺序敏感；停用服务字段按默认投影）
> 权威交叉引用（不重复定义）：
> - 执行器 / 手工交易队列 / `/api/live-wallets` / `ExperimentEventService` / `CryptoUtils`：`specs/richer-engine/traders-live.md` §4.8.9、§4.10.2–§4.10.4（M5 权威；本文 §7 只列 HTTP 路由层与 M6 实现要求）
> - 小时统计 `ExperimentHourlyStatsService` 纯函数/编排：`specs/richer-backtest/tick-cache-writebuffer-stats.md` §5（HR1/HR2，M6 消费）
> - 策略包腿/条件/点位类型校验与注册表：`specs/richer-strategy/condition-evaluator.md`、`strategy-engine-legs.md`、`specs/richer-analysis/point-type-routing.md`（PT/SPT 注册表、`resolvePointTypeOverride`、`sellPointTypeConditionText`）
> - TPA 钱包画像/门（`/api/trader/:address/analyze-position` 依赖）：`specs/richer-analysis/tpa-sell-gate.md` §3.2
> - 回测实体统计 `ExperimentStatsService`：`specs/richer-backtest/tick-cache-writebuffer-stats.md`
> - Gate 0 剔除清单：`docs/rust-migration/active-surface.md` §2（叙事/Jev v1/gang/GMGN 默认关服务/OPB/legacy preBuy/GMGN/叙事直调链/news-monitor/历史 tmp）
>
> 本文件是**可执行语义规格**：全部行为按 JS 源码逐行核对（行号=基线行号）。**不自行改策略语义**；歧义/基线缺陷集中列 §14。

---

## 0. 通用契约（本文件所有路由/服务共用）

1. **Node/Express 运行时基线**：`express@^5.2.1`、`cors@^2.8.6`、`cookie-parser@^1.4.7`、`dotenv@^16.6.1`、`@supabase/supabase-js@^2.93.3`（`package.json`）。Express 5 语义：async handler reject 自动交错误中间件；`req.query` 为 qs 解析后的对象（同名参数重复 → 数组，`parseInt(array)` 取首元素字符串化语义）；路由按注册序匹配。
2. **响应信封不统一（必须逐端点复刻）**：
   - 标准错误：`{ success:false, error:<string> }`（个别路由附 `data:[]` / `snapshots:[]` / `tokens:[]` / `linked`）。
   - 成功：多数 `{ success:true, data:... }`；部分把数据键铺顶层：`/api/experiment/:id/signals` → `{success:true, signals, count, metadata}`（**无 data**）；`/api/experiment/:id/trades` → `{success:true, data, trades, count, metadata}`（**data 与 trades 同一数组两份**）；`/api/experiment/:id/tokens` → `{success:true, tokens, count, stats, metadata}`（**无 data**）；`/api/experiments` → `{success, data, count, total, limit, offset}`；`/api/api-status` → `{success:true, ...data}`；`/api/experiment/:id/hourly-stats` → `{success:true, ...data}`；`/api/experiment/:id/portfolio` → `{success, snapshots, count}`（透传 service，失败也 200）；`/api/experiment/position-analysis*` 透传 service `{success, data}`（失败也 200）。
   - 未授权（仅 `API_TOKEN` 启用时）：`/api/*` → `401 {error:'未授权访问，请在 URL 中添加 ?token=xxx'}`（**无 success 键**）；其它路径 → `401 text/plain` 同文案。
   - 兜底 404：`{ success:false, error:'Not found' }`；兜底错误中间件：`500 { success:false, error:err.message }`（**不看 `err.status`**，见 §3.6）。
3. **JSON 序列化**：`res.json` 走 `JSON.stringify`：`Date` → ISO-8601 UTC 毫秒串（`toISOString`）；`undefined` 对象键被省略；`null` 保留；对象键序无关；数组顺序敏感。Supabase `numeric` 列按 PostgREST 返回原样（常见为字符串）；**不得**在 Rust 侧擅自把 numeric 字符串转数字（否则对拍差异）——除非该端点 JS 显式 `parseFloat`/`Number`（逐处标注）。
4. **时间**：服务端生成的时间戳均为 `new Date().toISOString()`；Date 算术用毫秒。除小时统计窗口 `Date.now()`、cache TTL、任务 `Date.now().toString()` 等显式点外，读路径无时钟语义（fixture 需注入 Clock / 冻结 now）。JS `new Date(x).toISOString()` 对非法日期抛 `RangeError: Invalid time value`（如 `add-pump-group` 的 `snapshotDate` 非法 → 500）。
5. **数值/分页 JS quirk**：`parseInt(x) || def`（`0`/NaN/空 → def；负数保留）；`Math.min(parseInt(limit)||X, CAP)`（负数不被钳，直接进 `.range`）；`Number(v)`/`parseFloat(v)` 的 NaN 语义；`(x).toFixed(1)` 返回字符串（`getTokenStats.buyRate`）。分页循环统一「请求页大小 = min(PAGE, remaining)；返回短页即停」；多处 `count exact` 是防 max-rows=1000 静默截断的硬防线（§3.8）。
6. **空值 vs 缺失**：DB 行透传保留 `null`；对象缺键与 `null` 不得互化。`||`/`??` 差异逐端点写死（例：`exp.config?.wallet`、`wallet?.address`、`||` 回退）。
7. **DB 访问边界（红线③）**：除 `/api/supabase-config` 返回 `SUPABASE_URL`/`SUPABASE_ANON_KEY` 给前端 Realtime 外，**所有** DB 访问必须 service key：`dbManager.getClient()` 取 `SUPABASE_SERVICE_KEY || SUPABASE_ANON_KEY`（`src/services/dbManager.js:66`），anon 对 `wss_price_ticks/wss_events/strategy_library` 被 RLS 静默过滤。`dbManager` 全局 fetch 超时 `DEFAULT_TIMEOUT_MS = 72000`（`dbManager.js:9,28-40`）。Rust 数据访问层须以「service key 语义」注入，禁止逐路由自行选 key。
8. **停用模块字段投影**：叙事/新闻/Twitter/GMGN 默认关服务等不迁（Gate 0）。涉及读数端点时按 §11 的排除/降级/默认空值处理，不得调用 `src/narrative/**`、`src/news-monitor/**`、`TwitterService` 或 Jev。
9. **不擅自加兜底**：HTML/静态文件缺失、roster 文件缺失、DB 查询失败等各自有既有行为（500/200 空/etc），逐端点标注；Rust 必须复刻方向，不新增「吞错/默认值」。
10. **本地部署红线（记忆 `no-web-server-on-remote`）**：Web 服务**只在本地运行**；182 禁止启动 web（`docs/live-acceptance-runbook.md` 前言与 §2.2「182 上绝不启动 web 服务」）。Rust `richer-web` 的部署契约同：本地实例（`WEB_PORT=3010`），远程只跑实验/工具进程。Case 集合重同步在 182 走 `scripts/sync-case-collection.cjs`（见 §6/§14）。

---

## 1. 范围与路由矩阵

### 1.1 JS 源文件清单（基线 `093732b3`）

| # | 文件（行数） | 职责 | 覆盖 |
|---|---|---:|
| 1 | `src/web-server.js`（4190） | Express 类 `RicherJsWebServer`：中间件、鉴权、静态、全部页面路由 + 127 个内联 API 路由 + 404/错误处理 + `_enrichEventsWithNarrative`（叙事，排除） | 全量（叙事 enrich 按停用处理） |
| 2 | `src/web/routes/strategy-library.routes.js`（209） | 策略库 9 端点 | 全量（W3） |
| 3 | `src/web/routes/case-collections.routes.js`（273） | Case 集合 18 端点 | 全量（W4） |
| 4 | `src/web/routes/executors.routes.js`（123） | 执行器 5 端点 | 全量（W5；契约权威 M5 §4.10.3） |
| 5 | `src/web/routes/manual-trades.routes.js`（254） | 手工交易队列 4 端点 | 全量（W5；契约权威 M5 §4.8.9） |
| 6 | `src/web/routes/experiment-hourly-stats.routes.js`（27） | 小时统计 1 端点 | 全量（W7） |
| 7 | `src/web/routes/api-status.routes.js`（27） | API 现状 1 端点 | 全量（W7） |
| 8 | `src/web/routes/narrative.routes.js`（675） | 叙事 13 端点 | **不迁（X）** |
| 9 | `src/web/routes/news.routes.js`（107） | 新闻 7 端点 | **不迁（X）** |
| 10 | `src/web/services/ExperimentDataService.js`（1667） | 实验 signals/trades/tokens/portfolio/stats 读服务 + 写辅助 | 全量读路径（W2） |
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
| 26 | `src/web/services/trader-trades.js`（约 160） | trader 全历史交易检索 helper（**当前未被 web-server require**，见 §14 OQ-5） | W6（待裁定） |
| 27 | `src/web/services/ExperimentEventService.js`（183） | `experiment_events` 写库（引擎侧调用；M5 §4.10.4 权威） | 读侧 W7 |
| 28 | `src/trading-engine/factories/ExperimentFactory.js`（425）+ `entities/{Experiment,Trade,TradeSignal}.js` | 实验/交易/信号实体与 DB 映射 | W2（`Trade.toJSON` 349-378、`TradeSignal.toJSON` 246-266、`Experiment.toJSON` 243-274） |
| 29 | `src/web/templates/*.html`（32 个模板） | 静态 HTML（无模板引擎/无变量注入，前端 JS 调 API） | W1 静态/模板基础设施 + 各页归属见 §1.3 |
| 30 | `src/web/static/**`（CSS 3 / JS 24 / 图片 12 / news 3） | 浏览器原样资源（含 UMD 口径模块 `sell_debounce.js`/`famous_behavior.js`/`point_types_picker.js`） | W1 静态服务 |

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
| **U 不确定（待 Lead 裁定）** | 7 | 叙事/GMGN 邻接；建议见 §11/§14 |
| **D 坏路由（基线恒 500）** | 1 | `/api/experiment/:id/metrics`（`getRuntimeMetrics` 未定义） |
| **X 停用（Gate 0 不迁）** | 33 | 叙事 13 + 新闻 7 + 页面 5 + Twitter 6 + 挂载 2 |
| **合计** | **204** | 与 `route-matrix.json` 一致 |

> 所有行号=基线 `src/web-server.js` / 对应 route 文件行号；`web-server.js` 为完整文件名，route 文件用短名。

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
| `DELETE /api/experiment/:id` | 1195 | web-server.js | DB 级联删（红线警示 §14） |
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
| `DELETE /api/experiments/clear-all` | 2746 | web-server.js | 清空全部实验（红线警示 §14） |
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
| `GET /api/trader/:address/trades` | 3201 | web-server.js | 内联实现 vs `trader-trades.js`（OQ-5） |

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
| U | `GET /token-detail` | 296 | web-server.js | 页面本身静态；JS 调 `/api/narrative/result` 与 `/api/twitter/*`（`token_detail.js:119,356,404`）→ 叙事排除后部分功能降级（§14 OQ-2） |
| U | `POST /api/experiment/:id/backfill-material-id` | 1212 | web-server.js | 调 `ExperimentDataService.backfillNarrativeMaterialId`（805）依赖 `extractNarrativeMaterialId`（narrative utils）→ 建议随叙事不迁（§14 OQ-2） |
| U | `GET /api/experiment/:id/narrative-rounds` | 2173 | web-server.js | 读 `narrative_analysis_rounds`；信号页有叙事轮次区块（`experiment_signals.js:2067,3675`）；建议 Lead 决定「只读透传 or 不迁」（§14） |
| U | `GET /api/gmgn-wallet-profiles` | 2277 | web-server.js | 读 `gmgn_wallet_profiles`（信号页 tooltip，`experiment_signals.js` 调用）；GMGN 默认关服务排除但此表只读 → 建议保留只读（§14 OQ-3） |
| U | `GET /api/experiment/:id/narrative` | 2415 | web-server.js | 叙事数据（`getExperimentNarratives` 依赖 response-parser/narrative）→ 建议不迁 |
| U | `POST /api/experiment/:id/narrative` | 2427 | web-server.js | 同上 |
| U | `GET /api/experiment/:id/tokens/:address/twitter` | 2695 | web-server.js | 依赖 `TwitterService`（叙事支撑）→ 建议不迁 |
| D | `GET /api/experiment/:id/metrics` | 2301 | web-server.js | 调 `dataService.getRuntimeMetrics`，但 `ExperimentDataService` 无此方法（grep 仅 web-server:2309 一处）→ 恒 TypeError → 500（§14 OQ-4） |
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

- **X 路由**：Rust 不注册（不挂载 narrative/news router、不实现 twitter 路由、不服务停用模板页）。请求落入兜底 404 → `404 {success:false,error:'Not found'}`（与 JS 对「未匹配路径」的契约一致；JS 中这些路径原本返回页面 HTML 或业务 JSON，差异登记为 Gate 0 接受项，见 §14 OQ-1）。
- **U 路由**：待 Lead 裁定（§14）。若裁定不迁，同样 404 兜底；若裁定只读保留，按对应 JS 契约实现（不得引入叙事分析器）。
- **D 路由**（`/api/experiment/:id/metrics`）：基线恒 500。建议 Rust 不实现（404）或按「明确不可用」返回 `501 {success:false,error:'...'}`——两方案均与 JS 500 不等价，需 Lead 裁定（§14 OQ-4）。默认建议：**不实现 + 404**，并在 §14 登记 divergence 候选。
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
| `SUPABASE_URL` / `SUPABASE_SERVICE_KEY` / `SUPABASE_ANON_KEY` | env（`dbManager.js:66-76`） | key = `SUPABASE_SERVICE_KEY \|\| SUPABASE_ANON_KEY`；URL 缺失抛 `SUPABASE_URL 环境变量未设置`；key 缺失抛 `SUPABASE_ANON_KEY 或 SUPABASE_SERVICE_KEY 环境变量未设置`。**`ExperimentFactory`/`ExperimentDataService` 等构造期 eager 调 `getClient()` → 启动即要求配置存在** | 启动配置加载 fail-fast，文案逐字；service key 语义贯穿所有 DB 访问；`/api/supabase-config` 只暴露 `SUPABASE_URL` + `SUPABASE_ANON_KEY`（`web-server.js:399-402`） |
| `ENCRYPTION_KEY` | env（`ExecutorService` → `CryptoUtils`） | AES-256-CBC/scrypt 密文（权威 M5 §4.10.2）；缺失时 `CryptoUtils` 生成临时 key 并 warn（重启后旧密文不可解） | 按 M5 §4.10.2：解密接口从注入 EnvConfig 读 key；缺 key 时**解密失败**，不得静默临时 key；加密端（executor 录入）需用户/运维提供固定 key |
| `AVE_API_KEY` | env（`web-server.js:3436,3582,3947` 等） | `/api/platform/tokens` 要求 `AVE_API_KEY` 存在，否则 `500 {success:false,error:'AVE_API_KEY 未配置'}`；其它 `ave-*` 允许 body 传 `apiKey` 覆盖，否则回落 env | 同；AVE client 独立 adapter（§10） |
| `WEB_BASE_URL` | env（`ExperimentEventService.js:12`） | 缺省 `http://localhost:3010`，仅用于事件 `signalsUrl`（M5 §4.10.4） | M5 写事件时读；Web 读事件不涉及 |
| `LOG_LEVEL` | env（`Logger`） | 服务端日志分级；Web 构造 `Logger({dir:'./logs', experimentId:'web-server'})`（`web-server.js:59`），日志文件落 `./logs/experiment-web-server-<日期>.log`（按 Logger 约定） | Rust logger 可复用现有 `richer-cli`/core logger 封装（零语义影响，非 JSON 契约） |
| `config/default.json` | 仓库文件（`web-server.js:127` `require('../config/default.json')`、各个 `ave` 路由等） | 用于 `PriceRefreshService` 构造参（构造内未实际读 `config`，仅保存）、AVE `config.ave.{apiUrl,timeout}`（`{apiUrl:'https://prod.ave-api.com',timeout:30000}`）、live 创建默认参数（`web-server.js:836`）、`narrativeConfig`（api-status 读 `config/narrative-engine.json`） | 同缺省值；支持 `--config`/env 覆盖策略由 richer-config 统一定义 |
| `config/rosters/*.json` | 仓库文件（famous/smartmoney 等） | `/api/rosters/famous-wallets` 读 `config/rosters/famous-copy-wallets.json` + `config/rosters/famous-wallet-profiles.json`；smart-money 读 `config/rosters/smartmoney-accum.json` | 文件路径相对仓库根/可配置 web root；mtime 缓存语义保留（§8.3） |
| `scripts/buy-point/sets/` | 仓库数据目录（`BuyPointSetService.js:9`） | `path.resolve(__dirname,'..','..','..','scripts','buy-point','sets')` | 用配置目录注入（默认仓库根 `scripts/buy-point/sets`） |

**cwd/dotenv quirk（必须记录）**：`web-server.js:8` `require('dotenv').config({ path: '../config/.env' })` 与 `CryptoUtils.js:9` `'../../config/.env'` 都是相对 **cwd** 解析（非模块目录）；从仓库根启动时两条均不命中（路径落到仓库外），真正生效的是随后被 require 的 `dbManager.js:6` `'./config/.env'`（仓库根 cwd 命中）。因此：
- 启动必须 cwd=仓库根（`npm run web` 约定）；Rust 实现不依赖 cwd 偶然性，但为保证与 JS **部署运行环境**一致，默认从 `<repo_root>/config/.env` 读取（env 已存在则不覆盖，dotenv 默认不 override）。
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
1. **CORS** `cors({ origin: ALLOWED_ORIGINS?.split(',') || ['http://localhost:3000'], credentials: true })`（70-73）。`cors` 处理 `OPTIONS` 预检（命中时直接 204 返回，**先于鉴权**）；实际响应加 `Access-Control-Allow-Origin`（匹配 origin 时回显）与 `Access-Control-Allow-Credentials: true`。不匹配的 origin 不报错、不加 ACAO（浏览器拦截）。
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
- `OPTIONS` 由 cors 在鉴权前短路（若 origin 合法）。
- 404 兜底先于错误中间件；Express 5 中 async handler 抛出的异常会进入错误中间件（若 handler 没自己 try/catch；本文件每个内联路由均 try/catch，唯一例外是静态/中间件层）。

### 3.2 Token 鉴权（`_setupTokenAuth`，111-146）

- 未设 `API_TOKEN`（当前 `config/.env` 无该键）→ **不注册鉴权中间件**（`if (!apiToken) return`，113），全部请求匿名可访问。验收/测试阶段无微信登录，本层就是唯一的应用层鉴权（见 §14 OQ-1）。
- 启用后判定顺序（115-145）：
  1. `req.path.startsWith('/static')` → `next()`（静态放行）。
  2. `req.query.token === apiToken`（严格等值）→ `res.cookie('api_token', queryToken, { httpOnly:true, maxAge: 7*24*3600*1000, sameSite:'strict' })`（**无 `secure` 标志**，无 signed）→ `next()`。注意 query 参数名为 `token`；若 query 同名多值 → 数组，`===` 不匹配。
  3. `req.cookies.api_token === apiToken` → `next()`。
  4. 否则：`req.path.startsWith('/api/')` → `401 JSON {error:'未授权访问，请在 URL 中添加 ?token=xxx'}`（注意 `/api` 恰等不含尾部斜杠时走下面的文本分支）；其它路径（页面）→ `401 text/plain` 同一文案（Express `res.send(string)` 默认 `Content-Type: text/html; charset=utf-8`? Express `res.send(string)` 设 `text/html; charset=utf-8` —— 需在 fixture 锁定实际 Content-Type）。
- Cookie 属性顺序/格式按 `res.cookie`（Express 内置）：`api_token=<value>; Max-Age=604800; Path=/; Expires=<now+7d>; HttpOnly; SameSite=Strict`（实际顺序以 Node 运行探针录制 fixture 为准）。
- 无登录页、无用户表、无 session、无微信 OAuth 代码（全局 grep `src/web-server.js/src/web/routes/src/web/services` 无 `wechat/weixin/login/session` 命中）。前端页面也不处理 `?token=`（`simple-init.js` 仅 console.log；token 靠用户手动在 URL 带参一次后 cookie 持久）。

### 3.3 静态资源服务（86-97）

- 根目录：`path.join(__dirname, 'web/static')`（绝对路径 `<repo>/src/web/static`）。
- 选项：`maxAge: 0`、`etag: false`、`lastModified: false`；`setHeaders(res, filePath)`：仅当 `filePath.endsWith('.js')` 时设 `Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate`、`Pragma: no-cache`、`Expires: 0`。CSS/PNG 等无额外头（`maxAge:0` 下 Express `send` 行为以录制响应头 fixture 为准）。
- 响应 `Content-Type` 由 `serve-static`/`mime-types` 按扩展名决定（`.js` → `application/javascript; charset=utf-8`（Express 5/mime-types 版本实测为准）、`.css` → `text/css; charset=utf-8`、`.png` → `image/png`、`.html` → `text/html; charset=utf-8`）。`Accept-Ranges`/`Content-Length` 等按 `send` 默认；**不使用 ETag/Last-Modified**。
- 路径安全：`express.static` 处理 `..`/编码穿越拒绝；Rust 必须同样规范化并禁止逃出静态根（`/static/../web-server.js` 不得服务）。
- 资源清单（基线，`src/web/static`）：
  - `css/`: `light-theme.css`、`main.css`、`style.css`（3）
  - `js/`: `experiment_cheat_analysis.js`、`experiment_detail.js`、`experiment_hourly_stats.js`、`experiment_narrative.js`、`experiment_position_analysis.js`、`experiment_signal_stats.js`、`experiment_signals.js`、`experiment_token_returns.js`、`experiment_tokens.js`、`experiment_trades.js`、`experiments.js`、`famous_behavior.js`、`model_metrics.js`、`monitor.js`、`narrative-analyzer.js`、`narrative-tasks.js`、`platform_tokens.js`、`point_types_picker.js`、`sell_debounce.js`、`simple-init.js`、`token-holders.js`、`token-ticks.js`、`token_detail.js`、`trader_detail.js`、`wallet-analysis.js`、`wallets.js`（26 个 JS；排除叙事两个后其余原样服务）
  - `news/`: `accounts.js`、`app.js`、`style.css`（随 news 排除，可保留文件但不挂该页）
  - 图片：`bankr-logo.png`、`base-logo.png`、`bsc-logo.png`、`ethereum-logo.png`、`flap-logo.png`、`fourmeme-logo.png`、`gang-logo.png`、`gmgn.png`、`pumpfun-logo.png`、`solana-logo.png`、`uniswap-logo.png`（12）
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
  | `token_detail.html` | `/token-detail` | U | 待裁定（叙事/Twitter 依赖） |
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
- **HTML 契约 vs JSON 契约分开**：页面验收=模板字节（sha256）与 `Content-Type`/状态码；API 验收=JSON 结构/字段/顺序/错误文案/状态码。前端 JS 的 DOM 契约由既有 Node 冒烟脚本锁（`scripts/tmp-signals-*.cjs`、`scripts/tmp-famous-group-tooltip-realdom.cjs` 等，零 DB），Rust 不需重写前端，只需保持其依赖的 API 响应形状。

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
- JSON 序列化中的 Express 默认头：`Content-Type: application/json; charset=utf-8`、`ETag: W/"<len-hash>"`（Express 5 默认 etag 开启）、`X-Powered-By: Express`。Rust 是否复刻 X-Powered-By/etag 需 Lead 裁定是否纳入 HTTP 契约（建议不纳入 ETag 弱校验具体值，但可能需 `Content-Type` 与一致性；见 §14 OQ-8）。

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
| `/api/tokens/holder-series` / `price-series` | 必填 `tokenAddress`（400 `缺少必需参数: tokenAddress`）；PAGE=5000；`count exact`；循环 `range(offset, offset+PAGE-1)`，`offset += page.length`，终止 `!page.length \|\| (total!==null && rows.length>=total)`；`rows.length > MAX_ROWS(500000)` → `400 {success:false,error:\`token ticks 行数超护栏 500000（已拉 N），拒绝重建\`}`（3036-3138） | holder 无价格过滤、选 8 列、order block_time asc；price 选 `block_time,price_usd` + price_outlier=false + price_usd not null |
| `/api/trader/:address/trades`（内联） | PAGE=1000；MAX_ROWS=10000；循环 `.eq('trader_address', address).eq('price_outlier',false).order('block_time',desc).range(...)`；`all.length>=MAX_ROWS` → `truncated=true`；`data.length<PAGE` 停；`all.slice(0,MAX_ROWS)`；symbol/platform 200 批 `.in`（8 并发）；experiments 200 批（`web-server.js:3201-3294`） | 错误 `500 {success:false,error:error.message}`；service 版见 §8.6/OQ-5 |
| `/api/wallets/address/:address` 顺序 | 必须在 `DELETE /api/wallets/:id` 之前定义（1431 注释） | 否则 `address` 被 `:id` 吞 |

### 3.8 DB / 服务层边界与查询纪律（所有切片共用）

- **service key**：`ExperimentDataService.supabase = dbManager.getClient()`（`ExperimentDataService.js:29`）；`ExperimentFactory.supabase` 同；`ExecutorService/CaseCollectionService/StrategyLibraryService/ManualTrades` 全部 `dbManager.getClient()`；`TokenHolderDataService/WalletDataService/WalletAnalysisDataService` 同。`/api/experiment/:id/cheat-detections` 注释明示 service key 红线（2193）。`/api/supabase-config` 是唯一 anon 暴露点。
- **PostgREST 限制与既有坑（Rust repo 层须内建，而不是各 route 重写）**：
  1. 单次响应上限 `max-rows=1000`：`.limit(>1000)` 静默截断 → 大结果必须 keyset/offset 循环，且用 `count exact` 对账（`CaseCollectionService.list` 190-218、`holder-series` 3050-3051、`BacktestEngine` 同款）。
  2. `.in()` 列表进 GET URL：地址批上限按场景 50（`TAG_ADDR_BATCH=50`，CaseCollectionService 39）/100（signalIds：`getSignalPointTypesBySignalIds` 100 批）/200（`ExperimentDataService` symbol/metadata/experiments 批 956/1157/3236）。超 8KB URL 或 `UND_ERR_HEADERS_OVERFLOW` 是事故来源（955/1157 注释）。
  3. `wss_events` 禁 `ORDER BY`（同表过滤+排序 8.2s statement timeout）→ 必须 `count exact + 无序 limit 对账`，超限用时间窗二分（`ExperimentHourlyStatsService.js:19-29, 428-474`；`CaseCollectionService.js:342-353, 686-716`）。`wss_price_ticks` 按 token 等值 keyset `order('id')` 是唯一允许的 `ORDER BY id` 形状（`CaseCollectionService.js:717-763`）。
  4. `platform` 过滤用单值 `.eq` 循环，不用 `.in` 多值（见 `ExperimentHourlyStatsService.js:23-28`；红线⑤）。
  5. `experiments` 表**没有 `name` 列**（列名 `experiment_name`，`docs/database.sql:108-122`）；手动路由注释记录 2026-10-22 事故（manual-trades.routes.js:96-100）；`TokenHolderDataService.js:73` 仍用 `select('id, name')` 的潜在 bug（§14 OQ-6）。
  6. 失败方向：路由层多数 catch 转 500；**服务层很多方法自己 catch 并返回空/降级**（`getWallets→[]`、`getTrades→[]`、`getSignals→[]`、`getTokens→[]`、`getTokenProfilesByAddresses→Map()`、`getPortfolioSnapshots→{success:false}` 等）——Rust 必须按每个方法逐字复刻，不得统一改为 throw。
  7. `ExperimentDataService._mapLimit` 并发 8 保序（41-57）。
  8. `ExperimentFactory.load` 仅 `PGRST116` 返回 null，其它查询错上抛（`ExperimentFactory.js:60-82`）；`list/listPage/getStats` 的行为差异见 §4.1。
- **`dbManager` 超时** 72s（`dbManager.js:9,30-45`）会触发 `AbortError` → 被包装 `请求超时（超过 72 秒）`（若到达上层）。Rust HTTP client 须提供同等超时语义（可配置，默认 72s）。

### 3.9 W1 对拍 fixture 需求（零 DB）

- `fixtures/web/w1/static_headers.json`：对 `/static/css/style.css`、`/static/js/sell_debounce.js`、`/static/bsc-logo.png`、`/static/missing.js`、`/static/../web-server.js` 录制 JS 基线的 status/关键响应头（Content-Type、Cache-Control、Pragma、Expires、Content-Length）与 body sha256。
- `fixtures/web/w1/pages.json`：32 个模板路由 → `{status, content_type, body_sha256}`（或 active 26 个 + X 5 个 404 预期 + U 1 个待定）；模板字节 sha256。
- `fixtures/web/w1/auth.json`：`API_TOKEN` 未设（无鉴权）与设 `T` 的矩阵：无 token 的 `/api/x`（401 JSON）、`/api`（401 text/html 待录制）、页面（401 HTML）、`/static/x.js`（200）、`?token=T`（200 + Set-Cookie 属性）、cookie 命中、错 token、`?token=T&token=T`（数组不等）。
- `fixtures/web/w1/cors.json`：`Origin` ∈ {`http://localhost:3000`, 允许串, 不在列表, 缺失}、`OPTIONS` 预检（ACAO/ACAC/status）。
- `fixtures/web/w1/body_errors.json`：`application/json` 非法 JSON、超 50MB（可用较小 `limit` 单测配置）、urlencoded 嵌套、无 Content-Type；记录 JS 错误中间件实际 status/body（预期 500 与 body-parser message 文案）。
- `fixtures/web/w1/health_api.json`：`/`（302+Location）、`/health`（timestamp 可注入占位）、`/api`（全量对象）、`/api/supabase-config`（env 有/无）。
- `fixtures/web/w1/not_found.json`：未知路径/方法 → 404；`/api/narrative/list`（X 不实现）→ 404 契约。

### 3.10 W1 测试映射与 Rust 建议

- 既有 JS 测试：无专门 W1 单测（HTML/静态/鉴权/404 无 Node 测试）；已有真实 DOM 冒烟脚本依赖静态/js 路径（`scripts/tmp-signals-*.cjs`、`tmp-famous-group-tooltip-realdom.cjs`）——Rust 服务下跑这些脚本需把页面/静态源指向 Rust 服务（或保持 byte-identical 资源由 Rust 提供）。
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
  - 字段：`id, experimentName, experimentDescription, status(默认 'initializing'), config, stats, tradingMode, strategyType(默认 'fourmeme_earlyreturn'), blockchain(默认 'bsc'), klineType(默认 '1m'), startedAt, stoppedAt, createdAt, updatedAt`（24-45）。
  - `toDatabaseFormat()`（54-74）：snake_case；`started_at/stopped_at/created_at/updated_at` 为 ISO 或 null。
  - `fromDatabaseFormat(dbRow)`（81-101）：`startedAt/stoppedAt` 可为 null，否则 `new Date(...)`；`createdAt` 必为 Date；`updatedAt` 回落 `created_at`。
  - `validate()`（205-236）：`experimentName/tradingMode/strategyType/blockchain/klineType` 必填；`tradingMode ∈ {virtual, live, backtest}`；`status ∈ {initializing, running, completed, failed, stopped}`；`klineType ∈ {1m,5m,15m,30m,1h,4h,1d}`；错误合并 `实验数据验证失败: ${errors.join(', ')}`（`ExperimentFactory.js:39`）。
  - `toJSON()`（243-274）：先深拷贝 `config`（`JSON.parse(JSON.stringify())`）；若 `safeConfig.wallet.privateKey` 存在 → **删除 `privateKey` 并设 `wallet.hasPrivateKey = true`**（脱敏红线）；输出 `{id, experimentName, experimentDescription, status, config, stats, tradingMode, strategyType, blockchain, klineType, startedAt, stoppedAt, createdAt, duration, isRunning, isCompleted}`。Date 值由 `res.json` 转 ISO。`duration = (stoppedAt||now) - startedAt` 毫秒（`getDuration` 176-181）。
- `ExperimentFactory`（`ExperimentFactory.js`）：
  - 构造 `this.supabase = dbManager.getClient()`（17-19）；`getInstance()` 单例（407-413）。
  - `createFromConfig(config, tradingMode)`（27-55）：`Experiment.fromConfig` → `validate()` → 失败 throw `实验数据验证失败: ...` → `save()`（`toDatabaseFormat` upsert onConflict id，失败日志+返回 false，不 throw）→ 返回 Experiment。注意 `save()` 的 upsert `.select().single()` 会回写 `created_at/started_at/stopped_at`（84-123）。
  - `load(id)`（60-82）：`.single()`；`PGRST116` → null；其它 DB 错 throw。
  - `updateStatus(id, status, additionalData={})`（125-179）：`status==='running'` → 设 `started_at=nowISO`、`stopped_at=null`；`status ∈ {completed,failed,stopped}` → 设 `stopped_at=nowISO`（合并 additionalData 后再次强制覆盖 status 与 stopped_at）；DB 错 catch 返回 false（**不 throw**）；返回 true。
  - `list(filters)`（181-225）：order `created_at desc, id asc`（稳定 tie-breaker，注释 186-189）；支持 status/tradingMode/blockchain/limit/offset；错误 catch 返回 `[]`。
  - `listPage(filters)`（227-272）：同排序 + `count exact` + range；`virtualExpId` 过滤：id 必须 `/^[A-Za-z0-9_-]+$/` 否则 throw `非法的 virtualExpId 参数`；`or(\`id.eq.${targetId},and(trading_mode.eq.backtest,config->backtest->>sourceExperimentId.eq.${targetId})\`)`；返回 `{experiments,total}`，DB 错 throw。
  - `delete(id)`（274-295）：`from('experiments').delete().eq('id',id)`；DB 错 catch 返回 false；不检查是否不存在。（DB 级联删子表——红线①/§14 OQ-9。）
  - `getStats()`（297-341）：选全表 `status, trading_mode, blockchain, created_at`（**无 order**），返回 `{total, by_status, by_mode, by_blockchain, recent: experiments.slice(-10)}`；错误 catch 返回空结构。
  - `updateConfig(id, config, options)`（343-392）：`exists(id)` 先检（any error → false）；`updateData = {config, updated_at:nowISO, [experiment_name], [experiment_description]}`（**注意 `PUT /api/experiment/:id` 传 `config=null` 会把 `config` 置 null！** 见 §4.2 quirk）；不存在返回 `{success:false,error:'实验不存在'}`；DB 错 catch 返回 `{success:false,error}`。
- `TradeSignal`（`entities/TradeSignal.js`）`fromDatabaseFormat`（80-99）与 `toJSON`（246-266）：输出 `{id, experiment_id, token_address, token_symbol, chain, signal_type, action, confidence, reason, metadata, executed, execution_reason: metadata?.execution_reason||null, execution_status: metadata?.execution_status||null, executed_at: metadata?.executed_at||null, created_at:<Date>, timestamp:<Date>}`；`metadata` 缺省 `{}`（`fromDatabaseFormat` 91）。`created_at` 来自 DB 原始行（已转 Date）。
- `Trade`（`entities/Trade.js`）构造属性（26-77）含 `tradeDirection, tradeStatus, success, isVirtualTrade, input/output..., errorMessage, txHash, gasUsed, gasPrice, metadata, createdAt, executedAt`——**没有 `direction`，也没有 `tradeType` 属性**；`fromDatabaseFormat`（108-132）与 `toJSON`（349-378）：`toJSON` 输出 `{id, experiment_id, signal_id, token_address, token_symbol, token_id, chain, trade_direction, trade_status, status, direction, input_currency, output_currency, input_amount, output_amount, unit_price, success, is_virtual_trade, error_message, tx_hash, gas_used, gas_price, metadata, created_at, executed_at, timestamp}`；`metadata` 缺省 `{}`；`executed_at` 可 null。**`status`/`direction` 仅为 `toJSON` 兼容旧前端的别名**——服务内部直接读实体的 `trade.direction`/`trade.tradeType` 恒 `undefined`（见 §4.2.16/§4.2.21/OQ-13）。

### 4.2 路由逐项契约

#### 4.2.1 `GET /api/experiments`（545-571）
- 输入 query：`limit`（默认 50，钳 [1,500]）、`offset`（默认 0，≥0）、`status`、`mode` 或 `tradingMode`、`blockchain`、`virtualExpId`（非安全字符 → throw → 500 `非法的 virtualExpId 参数`）。
- 输出：`{success:true, data: exp.toJSON() 数组, count, total, limit, offset}`。`total` 来自 `count exact`。
- 错误：任意 throw → `500 {success:false,error:error.message}`。

#### 4.2.2 `GET /api/experiment/:id`（637-651）
- `experimentFactory.load(id)`；null → `404 {success:false,error:'实验不存在'}`；成功 `{success:true,data:exp.toJSON()}`；其它 throw → 500。

#### 4.2.3 `POST /api/experiments`（654-1117）——**校验链严格顺序**
输入 body 解构（656-688）：`experiment_name, experiment_description, trading_mode, kline_type, platform, initial_balance, strategy, virtual, backtest, wallet, reserveNative, maxPositionTokens, stopLoss, tpaGate, fourmemeWs, flapWs, gangWs, pointTypes, stallClose, burstCooldown`。

1. **platform**：`VALID_PLATFORMS=['fourmeme','flap','gang','both']`；`resolvedPlatform = platform || 'fourmeme'`；非法 → 400 ``不支持的 platform: ${resolvedPlatform}（可选 fourmeme / flap / gang / both）``（692-696）。**gang 分支见 §14 OQ-10（Gate 0 gang 不迁）**。
2. `config = {name: experiment_name, description: experiment_description, blockchain:'bsc', platform: resolvedPlatform, kline_type: kline_type || '1m'}`（699-705）。
3. **trading_mode 分支**：
   - `virtual`（708-712）：`config.virtual = { initialBalance: virtual?.initialBalance || parseFloat(initial_balance) || 100, tradeAmount: strategy?.tradeAmount !== undefined ? parseFloat(strategy.tradeAmount) : 0.1 }`。
   - `backtest`（713-770）：
     - `backtestConfig = { initialBalance: backtest?.initialBalance || parseFloat(initial_balance) || 100 }`。
     - 三通道优先级：`backtest.sourceExperimentId` → 仅透传；否则 `backtest.caseCollectionId` → 调 `caseCollectionService.getDetail`：异常 400 ``Case 集合不可用: ${err.message}``；`tokens` 空 400 `Case 集合为空（先在集合页添加代币）`；`allowPartialCaseSync !== true && notSynced.length` → 400 ``Case 集合含 ${n} 个未同步成员（${sample}${n>5?' …':''}）——回测将缺该部分数据；确认接受请显式配 backtest.allowPartialCaseSync=true``（sample=前 5 个地址逗号连接）；透传 `caseCollectionId`、`ignoreLaunchPriceBnb===true` 才写；`startTime/endTime` 可空，非空转 ISO；两者皆有且 start>=end → 400 `backtest.startTime 必须早于 endTime`；**强制 `config.platform='both'`**（757）；否则时间范围通道：start/end 必须均可解析（`Number.isFinite`），否则 400 `回测实验缺少数据时间范围（backtest.startTime / backtest.endTime 二者必填）`；start>=end → 400 `backtest.startTime 必须早于 endTime`；写 ISO；`config.backtest=backtestConfig`。
   - `live`（771-849）：
     - 钱包四源（779-827）：① `wallet.executorId`：用 `dbManager.getClient()` 查 `executors.select('name, address, blockchain, reserve_native').eq('id',executorId).single()`；不存在/错 → 400 ``执行器不存在: ${id}``；`blockchain!=='bsc'` → 400 ``执行器区块链不符: ${blockchain}（BSC-only）``；`wallet.address` 给且 lower 不等 → 400 ``执行器地址不匹配: 表 ${executor.address} ≠ 提交 ${wallet.address}``；写 `config.wallet = {executorId, address: executor.address}`（不落密文）。② `wallet.reuseExperimentId`：加载源实验 `config.wallet` 无 `privateKey`/`address` → 400 ``源实验 ${id} 无钱包配置，无法复用``；地址不等 → 400 ``复用钱包地址不匹配：源实验 ${sourceWallet.address} ≠ 提交 ${wallet.address}``；密文直接拷贝 `{address, privateKey}`。③ `wallet.privateKey`：`new CryptoUtils().encrypt(privateKey)` → `{address, privateKey:<cipher>}`（**地址不校验**）。④ `wallet.address` 且 `resolvedPlatform==='gang'`（BAW）：地址须 `/^0x[0-9a-fA-F]{40}$/` 否则 400 ``BAW 钱包地址格式无效: ${wallet.address}`` → `config.wallet={address}`；否则 400（gang: `gang 实盘需要 BAW 钱包地址（或钱包私钥/复用历史钱包）`；其它: `实盘交易需要选择执行器（或提供钱包私钥/复用历史钱包）`）。
     - live 参数（829-849）：`liveSectionName = ({flap:'flapWs',gang:'gangWs'})[platform] || 'fourmemeWs'`；`liveDefaults = require('../config/default.json')[section]?.live || {}`；`liveParams = { reserveNative: reserveNative!==undefined ? parseFloat(reserveNative) : (liveDefaults.reserveNative ?? 0.01), slippageTolerance: strategy?.live?.slippageTolerance ?? liveDefaults.slippageTolerance ?? 20, maxGasPrice: strategy?.live?.maxGasPrice ?? liveDefaults.maxGasPrice ?? 10, maxPositionTokens: maxPositionTokens!==undefined ? (parseInt(maxPositionTokens,10)||0) : 0 }`；写入 `config[section].live = liveParams`。
   - 其它/缺失（850-856）：落 `config.virtual = {initialBalance: parseFloat(initial_balance)||100, tradeAmount: strategy?.tradeAmount!==undefined ? parseFloat(strategy.tradeAmount) : 0.1}`。**不校验 trading_mode**；`trading_mode` 非法将在 `Experiment.fromConfig` 的 `validate()` 处抛 `实验数据验证失败: tradingMode must be one of: virtual, live, backtest` → 500。
4. **拒收**：`stallClose !== undefined || burstCooldown !== undefined` → 400 `stallClose/burstCooldown 已归策略包（T202 策略库二期：断流卖出=包内 stall 卖腿〔T233〕，冷盘卖出=definition burstCooldown），实验层不再接受这两段`（861-866）。
5. **高级段** `stopLoss, tpaGate, fourmemeWs, flapWs, gangWs`（876-887）：值为 `undefined/null` 跳过；非 plain object（`typeof!=='object'||Array.isArray`）→ 400 ``${key} 段形状非法（须为对象）``；ws 段合并 `config[key] = { ...val, ...(config[key] || {}) }`（**已存在的 live 段优先**）；其它直接赋值。
6. **`fourmemeWs/flapWs/gangWs` 嵌套校验**（899-1018）：
   - `narrativeRetry`（901-927）：段形状非法 400 ``${secKey}.narrativeRetry 段形状非法（须为对象）``；`enabled` 非 bool 400 `...enabled 须为布尔`；`intervalMs` 非整数 [1000,600000] 400 `...intervalMs 须为整数 [1000,600000]（穿透 TTL 毫秒）`；`maxAnalyses` [1,50] 400 `...（含首析的真跑上限）`；`windowSec` [60,7200] 400 `...（秒；不得低于 worker retryWindowSec——拉黑先于重析翻正=误拉黑且无撤销路径）`；`noCorpusIntervalMs` [1000,600000] 400 `...（零语料臂补轮间隔毫秒）`；`noCorpusMaxAnalyses` [1,50] 400 `...（零语料臂含首析的真跑上限）`。**（叙事已停用，是否继续校验见 OQ-2）**
   - `observationSignals`（934-955）：段形状非法/`enabled` 非 bool/`maxPerToken` [1,10]/`intervalMs` [5000,3600000]/`marketCapThreshold` [0,1000000] 对应中文 400 文案（948/952 见源码）。
   - `cheatCheck`（966-1017）：段须对象否则 400 ``${secKey}.cheatCheck 段形状非法（须为对象）``；携带 `enabled` → 400 `...enabled 已归策略包 modules.cheatCheck（T202）——实验层不再接受该键`；携带非空 `actFrontGate` → 400 `...actFrontGate 已归策略包 modules.actFrontGate（T202）——实验层不再接受该段`；`gate` 存在须对象、`gate.awaitMs` [1000,120000]、`gate.alwaysRecheck` bool 对应 400 文案；`buySignalCooldownMs` [0,3600000]、`buySignalCooldownTicks` [0,10000]、`buySignalMaxPerToken` [0,100] 对应 400；`buyPointCheck.enabled` 携带 → 400 `...enabled 已归策略包 modules.buyPointCheck（T202）——实验层不再接受该键`；`buyPointCheck.factorCheck.enabled` 携带 → 400 `...factorCheck.enabled 已归策略包 modules.factorCheck（T202）——实验层不再接受该键`。
7. **策略载荷**（1026-1106）：
   - 携带旧形状 `strategy.buyStrategies || strategy.sellStrategies || Array.isArray(strategy.libraryRefs)` → 400 `旧内嵌策略腿形状（buyStrategies/sellStrategies/libraryRefs）已退役（T202 策略库二期）：交易策略请在策略库建/选策略包，创建页提交 strategyId`。
   - 缺 `strategy` 整体 → 400 `缺少 strategy 载荷（strategy.strategyId 必填——策略库交易策略包）`。
   - `strategy.strategyId` 须字符串匹配 UUID 正则 `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`，否则 400 `strategy.strategyId 必填（策略库交易策略包 id，uuid）`。
   - `strategyLibraryService.getById(strategyId)` 失败 → 400 ``strategyId 对应策略包不存在或不可读: ${e.message}``；`validatePack(packRow.definition)` 失败 → 400 ``策略包 ${packRow.name} definition 非法: ${errors.join('; ')}``；写 `config.strategyId`。
   - `pointTypes` 给：`validateExperimentPointTypes(pointTypes, definition)` 失败 → 400 ``pointTypes 非法：${errors.join('；')}``；成功 `config.pointTypes = JSON.parse(JSON.stringify(pointTypes))`（深拷贝）。
   - `strategy.tradeAmount` 有 → `config.tradeAmount`；`strategy.positionManagement.perCardBNB` 有限且 >0 → `config.positionManagement = {perCardBNB: <parseFloat>}`；`stats`/`contractRiskCheck`/`eventRecording`（`!== undefined`）/`permanentBlockCondition` → 写入 `config.strategiesConfig.*`。
8. `experimentFactory.createFromConfig(config, trading_mode)` → 200 `{success:true,data: experiment.toJSON()}`；任意未捕获异常（含 `save` 后 validate、DB 错）→ 500 `{success:false,error:error.message}`。

#### 4.2.4 `PUT /api/experiment/:id`（1120-1141）——**含既有事故型 quirk**
- body `{experiment_name, experiment_description}` → `experimentFactory.updateConfig(id, null, {experimentName, experimentDescription})`。`updateConfig` 把 `config` 写为 `null`（`ExperimentFactory.js:355-358`）——**会把实验 config 覆盖为 SQL NULL**！这是 JS 现状（虽 `config` 列 NOT NULL？`docs/database.sql:113` `config jsonb NOT NULL DEFAULT '{}'`，PostgREST 会报错 → 返回 `{success:false,error}` → 路由 500 `{success:false,error:result.error}`）。Rust 须按 JS 行为复刻（还是修正需 Lead 裁定；OQ-11）。
- 不存在返回 `{success:false,error:'实验不存在'}` → 路由此分支 `500 {success:false,error:result.error}`（1135）——**不是 404**。

#### 4.2.5 `PUT /api/experiment/:id/name`（1144-1175）
- 校验：`!experimentName || typeof !== 'string'` → 400 `无效的实验名字`；`trim().length===0` → 400 `实验名字不能为空`；`experimentName.length > 100`（**未 trim 的长度**）→ 400 `实验名字不能超过100个字符`。
- 直接 `experiments.update({experiment_name: trim()}).eq('id',id)`（**不校验实验存在**，不存在也返回 200 `{success:true}`）；DB 错 → 500。

#### 4.2.6 `PUT /api/experiment/:id/status`（1178-1192）
- body `{status}` → `experimentFactory.updateStatus(id, status)`；true → `{success:true}`；false → 500 `{success:false,error:'更新状态失败'}`；catch → 500 `{success:false,error:error.message}`。
- **不校验 status 值域**（DB CHECK 无约束，直接写字符串）——quirk。**不启动/停止任何引擎进程**（§14 OQ-12）。

#### 4.2.7 `DELETE /api/experiment/:id`（1195-1210）
- `experimentFactory.delete(id)` → true `{success:true}`；false → 500 `{success:false,error:'删除实验失败'}`。DB 级联删子表。**红线①：绝不删有数据实验行**；Rust 是否保留此破坏性端点见 OQ-9。

#### 4.2.8 `POST /api/experiments/analyze-all`（1231-1326）
- 取 `experimentFactory.list({limit:1000,offset:0})`；逐实验：已有 `stats.tokenCount > 0` → `skipped`（reason `已有统计数据`）；status 非 `stopped/completed` → `skipped`（reason `实验未完成`）；否则 `new ExperimentStatsService().calculateExperimentStats(id)` → 写回 `experiments.stats`；异常计入 `failed`（含 `error.message`）；最终 `{success:true,data:{total,processed,failed,skipped,details:[{id,name,status,reason?|stats|error?}]}}`。`ExperimentStatsService` 计算口径见 backtest spec（`ExperimentStatsService.js` 18-225）。

#### 4.2.9 `PUT /api/experiment/:id/stats`（1329-1354）
- 计算统计数据并写回 `experiments.stats`；成功 `{success:true,data:stats}`；失败 500。`stats` 计算失败本身 catch 返回空结构（`ExperimentStatsService` 读 trades 失败返回 `[]` 等），路由不区分。

#### 4.2.10 `GET /api/stats`（2732-2743）
- `experimentFactory.getStats()` → `{success:true,data:{total,by_status,by_mode,by_blockchain,recent}}`；`recent` 是无 order 查询的 `slice(-10)`（非时间序，quirk）；异常（getStats 内部 catch 返回空）→ 200 空统计。

#### 4.2.11 `DELETE /api/experiments/clear-all`（2746-2764）
- 取 `list({limit:1000})` 逐条 `delete(id)`；返回 `{success:true,message:'已清空 N 个实验'}`。**高风险（红线①）；UI `experiments.html` 有按钮；见 OQ-9**。

#### 4.2.12 `GET /api/experiment/:id/signals`（2133-2150）与 `.../trades`（2255-2271）
- signals：options `{action, signalType, excludeSignalType, tokenAddress, limit: parseInt||100, offset: parseInt||0}` → `getFormattedSignals` → 响应 = service 返回对象（`{success:true, signals, count, metadata:{experimentId,timestamp,filters}}`）。DB 失败在 service 内吞 → 200 空列表（§3.7）。
- trades：options `{success, direction, tokenAddress, limit, offset}` → `getFormattedTrades` → `{success:true, data, trades, count, metadata}`（**data 与 trades 两份**）。

#### 4.2.13 `POST /api/experiment/:id/signals/point-types`（2155-2169）
- body `signalIds` 必须数组且每项满足 `ExperimentDataService.isSignalId`（UUID 8-4-4-4-12，`SIGNAL_ID_RE` 21,279-281）；否则 400 `{success:false,error:'signalIds 须为信号 ID（uuid）数组',data:[]}`。
- 成功 `{success:true,data:[{signal_id,token_address,point_type}],count:data.length}`；`getSignalPointTypesBySignalIds`（297-329）：去重+类型过滤、100/批并发 8 查 `strategy_signals.select('id, token_address, metadata->pointType').eq('experiment_id').in('id',batch)`；PostgREST 把子键摊平到行顶层（`r.pointType`）；缺段→ `null`；查无 id 不产出行；DB 错原样 throw → 500（`data:[]`）。空数组 `signalIds:[]` → service 返回 `[]` → 200 count 0。

#### 4.2.14 `GET /api/experiment/:id/cheat-detections`（2191-2238）
- 查询（2194-2202）：`cheat_detection.select('token_address,platform,verdict,fail_reason,analyzed_at,snapshot_digest').eq('source_experiment_id', id).order('analyzed_at',desc).limit(10000)`（可选 `tokenAddress` eq）。
- 行映射（2205-2232）：输出 `{token_address, platform: r.platform||null, verdict: r.verdict||null, fail_reason: r.fail_reason||null, analyzed_at, grade: d.grade??null, grade_reasons: d.gradeReasons??null, grade_version: d.gradeVersion??null, tick_count: d.tickCount??null, capped: d.capped===true, buy_bnb: d.buyBnb??null, sell_bnb: d.sellBnb??null, phenomena: d.phenomena??null, ext_levels: d.extLevels??null, activity_level: d.activityLevel??null, bundled_dominance: d.bundledDominance??null, abnormal_behavior: d.abnormalBehavior??null, participation: d.participation??null, anchors: d.anchors??null, activity: d.activity??null, famous: d.famous??null, anchor_sell_count: d.anchorSellCount??null}`。`count=rows.length`；错误 500 `{success:false,error,data:[]}`。

#### 4.2.15 `GET /api/experiment/:id/rejection-stats`（2241-2252）
- `dataService.getRejectionStats(id)`（1358-1407）：读全量 `strategy_signals.select('id, metadata, reason').eq('experiment_id')`（**无过滤无分页**，全表该实验）；过滤 `metadata.execution_status==='failed'`；reason=`metadata.execution_reason || signal.reason || '未知原因'`；`_categorizeRejectionReason`（1408-1433）规则：空→`未知原因`；小写包含 `negative_dev`/`负面dev`→`Dev钱包负面`；`黑名单`/`blacklist`→`黑/白名单检查`；`早期参与者`/`pretrader`/`volumepermin`/`countpermin`/`highvaluepermin`→`早期参与者指标`；`dev持仓`/`devholding`→`Dev持仓超标`；`大额持仓`/`maxholding`/`largeholding`→`大额持仓超标`；`预检查失败`→`预检查失败`；否则长度<30 原样返回，否则 `其他原因`。返回 `{totalRejected, byReason}` 包 `{success:true,data}`。DB 错 service catch 返回 `{totalRejected:0,byReason:{}}` → 200。

#### 4.2.16 `GET /api/experiment/:id/stats`（2322-2333）
- `dataService.getExperimentStats(id)`（351-411）：并行 `getTrades(limit 10000)` + `getSignals(limit 10000)`；统计：`trades: {total, successful: trades.filter(t=>t.success).length, failed: total-successful, successRate: parseFloat((successful/total*100).toFixed(2)) 或 0, buy: trades.filter(t=>t.direction==='buy').length, sell: trades.filter(t=>t.direction==='sell').length, virtual: trades.filter(t=>t.tradeType==='virtual').length, live: trades.filter(t=>t.tradeType==='live').length}`、`signals: {total, buy: signals.filter(signal.signalType==='BUY').length, sell: signals.filter(signal.signalType==='SELL').length}`、`summary:{totalTrades,totalSignals,successRate}`；错误 catch 返回全 0 结构 → 200。**JS quirk：`Trade` 实体无 `direction`/`tradeType` 属性（§4.1），故 `buy/sell/virtual/live` 恒 0（`signals` 的 `signalType` 在 TradeSignal 实体上存在，正常计数）——Rust 严格对拍须复刻恒 0，或按 OQ-13 由 Lead 裁定修正。**

#### 4.2.17 `GET /api/experiment/:id/portfolio`（2336-2348）
- 见 §3.7（service 544-580）。成功 `{success:true,snapshots,count}`；失败 service 返回 `{success:false,error,snapshots:[],count:0}` 但**路由 200**。

#### 4.2.18 `GET /api/experiment/:id/tokens-with-signals`（2356-2364）
- `getTokensWithSignals`（1220-1295）：回测实验用 `sourceExperimentId` 的 tokens+signals；tokens `limit:10000`；signals `limit:10000`；按 `signal.signalType==='BUY'/'SELL'` 计数；映射 `{token_address, token_symbol: token.token_symbol||token.raw_api_data?.symbol||'Unknown', address, symbol, status, discovered_at, discoveredAt, hasSignals, signalCount, buySignalCount, sellSignalCount, raw_api_data}`；按 `new Date(discoveredAt)` 倒序排序（NaN 排序不稳定，quirk）；返回 `{success:true,data,count}`；错误 catch 返回 `{success:false,error,data:[],count:0}`（**路由 200 透传**，因为路由 `res.json(result)`？实际路由 `res.json(result)` 2360 → service 返回 success:false 也是 200）。

#### 4.2.19 `GET /api/experiment/:id/tokens`（2367-2383）
- `getFormattedTokens(id, {status, limit:parseInt||100, offset:parseInt||0, light: query.view==='light'})`：
  - `getTokens`（884-940）按回测源重定向、limit>10000 钳、≤1000 单查询、>1000 并发分页；
  - 合并 `token_profiles`（200/批并发 8）→ 加 `token_category, peak_mcap_usd, max_change_percent, final_change_percent`（若命中 profile）；
  - 返回 `{success:true, tokens, count, stats:{total, monitoring, bought, exited}, metadata:{experimentId,timestamp,filters}}`（**无 data**）。
- 路由 catch → 500 `{success:false,error,tokens:[]}`。

#### 4.2.20 `POST /api/experiment/:id/tokens/metadata`（2386-2398）
- body `addresses` 非数组或空 → `200 {success:true,data:[]}`（**不报错**）；否则 `getTokenMetadataByAddresses`（949-988）：200/批 `.in` 取 `token_address, platform, data_source, raw_api_data, human_judges`，merge profile 加 `token_category, peak_mcap_usd, max_change_percent, final_change_percent`；成功 `{success:true,data}`；错 500 `{success:false,error,data:[]}`。

#### 4.2.21 `GET /api/experiment/:id/tokens/stats`（2401-2412）
- `getTokenStats(id)`（1302-1345）：tokens（limit 10000）+ trades（limit 10000）；按 `trade.direction==='buy'/'sell'` 计数——**`getTrades` 返回 `Trade` 实体（无 `direction` 属性，§4.1），故 `buyCount/sellCount/tradeCount` 恒 0（JS quirk；OQ-13 一并裁定）**；`tokensWithStats` 每项展开 token + `{tradeCount, buyCount, sellCount}`；返回 `{total, monitoring, bought, exited, buyRate: tokens.length>0 ? (bought/tokens.length*100).toFixed(1) : '0', tokens}`；错误 catch 返回 `{total:0,monitoring:0,bought:0,exited:0,buyRate:'0',tokens:[]}`；路由包 `{success:true,data:stats}`。

#### 4.2.22 `GET /api/experiment/:id/tokens/:address`（2464-2478）与 `PUT ...`（2481-2498）
- GET：`getToken(id,address)`（1187-1212，回测源重定向；PGRST116→null；其它错 catch→null）→ null → `404 {success:false,error:'代币不存在'}`（**注意：DB 查询错也被 service 吞成 null → 误报 404**，quirk）→ 成功 `{success:true,data:token}`。
- PUT：body `status` 必须 ∈ `['monitoring','bought','exited']`，否则 400 `{success:false,error:'无效的状态'}`；`updateTokenStatus`（705-727）：`update({status}).eq('experiment_id').eq('token_address')` 错误 catch 返回 false；true → `{success:true}`；false → 500 `{success:false,error:'更新失败'}`。

#### 4.2.23 人工标注三条（2503-2592）
- `POST /api/experiment/:experimentId/tokens/:address/judge`：body `{category, note}`；category 必须 ∈ `['fake_pump','no_user','low_quality','mid_quality','high_quality']` 否则 400 `{success:false,error:'无效的类别'}`；`judgeData={category, note: note||null, judge_at: new Date().toISOString()}`；`experiment_tokens.update({human_judges: judgeData}).eq(experiment_id).eq(token_address)`；错误 throw → 500；成功 `{success:true,data:{token_address: address, human_judges: judgeData}}`（**不校验行存在**）。
- `DELETE .../judge`：`update({human_judges: null})` 同 eq；成功 `{success:true,message:'标注已删除'}`；错误 500。
- `GET .../judge`：`select('human_judges').eq(...).single()`；`PGRST116` → `{success:true,data:null}`；其它 error throw → 500；成功 `{success:true,data: data.human_judges}`。

#### 4.2.24 `POST /api/experiment/:id/tokens/refresh-prices`（2439-2461）
- `priceRefreshService.refreshTokenPrices(id)`（`price-refresh-service.js:23-91`）：`experiment_tokens.select('token_address').eq('experiment_id')` → 空 `{success:true,updated:0,failed:0,duration,message:'没有需要更新的代币'}`；`tickKlineService.getLatestPrices(db, addresses)`（concurrency=20；每地址最近有效 tick 降序 limit 1；单地址失败 warn 跳过）→ 空 `{success:true,updated:0,failed:0,duration,message:'无 tick 数据（代币尚无成交记录）'}`；逐地址 update `experiment_tokens.current_price_usd = parseFloat(price)`、`price_updated_at = nowISO`（条件 experiment_id+token_address；非数跳过不计 failed；单条错 failed++）；返回 `{success:true,updated,failed,duration,message:\`成功更新 N 个代币价格\`}`；顶层异常返回 `{success:false,updated:0,failed:0,duration,error}`（**路由收到 success:false → 500 `{success:false,error: result.error||'价格刷新失败'}`**，2451-2456）。成功路由映射 `{success:true,updated,failed,duration,message}`。

#### 4.2.25 黑/白名单统计两条（1840-2128）
- `GET /api/experiment/:id/holder-blacklist-stats`（1840-2000）：
  - 读实验 `select('config, blockchain').eq('id').single()`；`experimentChain = expConfig?.blockchain || 'bsc'`；若 `expConfig?.config?.backtest?.sourceExperimentId` → `experimentId = sourceExperimentId`（日志，后续查快照用源实验）。
  - 分页（1000/页，`range(offset, offset+999)` 循环，`hasMore = rows.length===1000`）拉 `wallets`（category in `['dev','pump_group','negative_holder']`，若 chain!=='all' 加 `.eq('chain', experimentChain)`）→ `blacklistSet`（lower）；白名单 `category='good_holder'` 同链过滤 → `whitelistSet`。
  - 分页拉 `token_holders.select('token_address, holder_data').eq('experiment_id', experimentId)`；按 token 聚合去重统计 `blacklistedHolders/whitelistedHolders`（`holder_data.holders[].address` lower；**同一 token 多快照对同一地址去重**）。
  - 输出 `{success:true,data:{totalTokens, blacklistedTokens, blacklistedTokenList:[{token,hasBlacklist,blacklistedHolders,hasWhitelist,whitelistedHolders}], blacklistWalletCount, whitelistedTokens, whitelistedTokenList, whitelistWalletCount}}`；错误 500。
- `GET /api/experiment/:id/early-trader-blacklist-stats`（2003-2128）：
  - 同回测源重定向；分页拉 `strategy_signals.select('token_address, metadata, action').eq('experiment_id').eq('action','buy')`；读 `metadata.preBuyCheckFactors`（legacy preBuy 字段）`earlyTraderBlacklistCount/earlyTraderWhitelistCount/earlyTraderUniqueParticipants`；按 token 取**最大值**统计；另 `wallets` count head 得 `blacklistWalletCount/whitelistWalletCount`（按 chain，`experimentChain!=='all'` 时 eq chain）；输出结构同 holder 版（字段名 `blacklistedTraders/whitelistedTraders/uniqueParticipants`）；无 `preBuyCheckFactors` 的信号跳过。**（legacy preBuy 不迁；此端点为历史数据只读展示，见 OQ-14）**

#### 4.2.26 `GET /api/experiment/position-analysis` & `/detail`（573-606）
- 列表（573-589）：query 必填 `experimentId` 否则 400 `{success:false,error:'缺少必需参数: experimentId'}`；可选 `verdict, limit, offset, profileCategory, search, expression` → `new PositionAnalysisService().getAnalyses(experimentId, {...})` → 路由 `res.json(result)`（服务 catch 返回 `{success:false,error}` 仍 **200**）；服务失败 `{success:false}`。
- 详情（592-606）：必填 `experimentId` + `tokenAddress` 否则 400 `{success:false,error:'缺少必需参数: experimentId, tokenAddress'}`；`getAnalysis` → 200 `{success:true,data}`（不存在 `data:null`；服务 catch `{success:false,error}` 200）。
- PositionAnalysisService 口径（`PositionAnalysisService.js`）：
  - 新源 `_fetchSignalAnalyses`（68-118）：`strategy_signals.select('id,token_address,metadata,created_at').eq('experiment_id').eq('metadata->tpaGate->>status','assessed').gt('id',lastId).order('id').range(...)` keyset 分页 1000；非空走新源，映射（`_mapSignalToAnalysis` 47-67）：`{token_address, trigger_no:1, as_of: tpaGate.asOfMs?new Date(...).toISOString():s.created_at, trigger_snapshot:null, verdict: hit?'block':'approve', block_reasons: hit?[tg.code||'tpa_gate_hit']:[], holding_factors: metadata.tpaFactors||null, enforce:false, created_at}`（hit=`tg.hit===true`）。
  - `getAnalyses`（119-246）：limit 钳 [1,1000] 默认 200；offset ≥0；`expression` 用 `ConditionEvaluator.parseCondition` 预解析（语法错记 `exprError` 不 500）；新源：`created_at` 字符串倒序（localeCompare）→ `_mergeTokenProfiles`（token_profiles 全局，200/批）→ `_normalizeHoldingFactors`（补旧键默认，键清单 24-33）→ `_slimWalletScoreSummaries`（裁剪 wallet_score_summary）→ `_attachZhuangRetail`；过滤 verdict/search(地址小写包含)/profileCategory(`__unclassified__`=无分类)/表达式；summary=`_buildSummary`（470-526）；`verdictCondition=_getVerdictCondition`（324-341）；返回 `{success:true,data:{analyses, summary, verdictCondition, limit, offset, filteredTotal, exprError}}`。旧源回退 `token_position_analyses`（同 SELECT_COLS；有 profileCategory/expression 时 keyset 全量拉+内存过滤；否则 DB 过滤+order created_at desc+range；返回 `{success:true,data:{analyses,summary,verdictCondition,limit,offset}}`）；异常 catch `{success:false,error}`。
  - `getAnalysis`（247-286）：新源 `strategy_signals` 该 token 最近 assessed 行 `order('id',desc).limit(1)` → 映射返回；否则 `token_position_analyses` order trigger_no desc limit 1 → `{success:true,data: row||null}`；错 `{success:false,error}`。
  - `_buildSummary`/`_getSummary`（470-526）与 `_attachZhuangRetail`（396-428）等具体字段以源码为准（fixture 需录制固定 DB 行快照）。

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

### 4.4 W2 fixture 需求

- `fixtures/web/w2/experiment_crud/`：Fake `ExperimentRepo`（内存 experiments 表）+ 录制快照：GET 列表/详情（含 toJSON 脱敏）、POST 各校验分支（约 40 条 error fixtures，含文案逐字）、PUT name/status、DELETE、analyze-all（用内存 ExperimentStatsService 或固定 stats 注入）。
- `fixtures/web/w2/data_read/`：按表 fixture（experiments/experiment_tokens/strategy_signals/trades/token_profiles/portfolio_snapshots/cheat_detection/runtime）→ 每个 W2 GET 端点的响应 JSON 快照（含空表/错误/回测源重定向/`view=light`/分页边界 1000 条）。
- `fixtures/web/w2/create_experiment_validation.json`：覆盖 §4.2.3 每个 400 分支（输入 body、期望 status/body/error），以及成功 config 产物（virtual/backtest-source/backtest-window/backtest-case/live-executor/live-reuse/live-privateKey；白盒断言写库 config 形态）。
- `fixtures/web/w2/position_analysis.json`：新源 assessed 行映射、旧源回退、expression 解析失败 `exprError`、`profileCategory=__unclassified__`、summary/verdictCondition 录制。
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
  - 依赖（lazy require）：`ConditionEvaluator`、`StrategyEngine.{normalizeSellDebounce,normalizeSellLegDebounce,normalizeSellKind,normalizeSignalGate}`、`FactorBuilder.getAvailableFactorIds()`、`PreBuyCheckService.getConditionFactorKeys()`、`GmgnRiskCheckService.getConditionFactorKeys()`（92-100）。**后两项属 Gate 0 不迁服务（OQ-15）**。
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
- Fixtures：`fixtures/web/w3/validate_pack_cases.json`（每条规则正/反例，含错误文案精确字符串；覆盖 burstCooldown 5 键边界、sellDebounce 二选一、cards、pointType 注册表、signalGate 冲突、八条件字段语法/未知因子、modules 注册表校验）；`fixtures/web/w3/strategy_library_endpoints.json`（fake repo 响应快照：list+usageCount、getById 404/500、create 201/400/409、update 200/409/500、delete、usage）；`fixtures/web/w3/registries.json`（基于 PT333/SPT8 的 point-types 与 sell-point-types 响应全量）。
- Rust 模块：`richer-web::routes::strategy_library`；纯校验函数建议**复用** `richer-strategy`（`validate_pack`/`validate_legs`/`validate_experiment_point_types`，避免双份语义；若 richer-strategy 尚未实现则把纯函数先落 `richer-strategy` 并附此 fixture）；注册表接口依赖 `richer-strategy`（point-type/sell-point-type/module-registry，按依赖裁定：sell-point-type-router 主体归 `richer-strategy`，常量在 `richer-core`）；`richer-web` 只做 HTTP 映射/DB repo。`validateLegs` 中 PreBuy/GMGN 因子键集合必须由 OQ-15 裁定（建议：在 `richer-strategy` 冻结两份只读键集合快照，注明来源排除服务，不迁移服务本身）。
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

### 6.2 `CaseCollectionService` 类（委托注入 `deps.client` 供零 DB 单测）

- 构造（149-155）：`_deps`、`_bootAt = new Date().toISOString()`、`_chain = Promise.resolve()`（**全局串行链**）、`_running = new Set()`、`_swept=false`。
- `_client()`（157-161）：`deps.client` 优先，否则 lazy `dbManager.getClient()`。
- `_ensureSweep()`（164-178）：只跑一次；把 `case_collection_tokens` 中 `sync_state='syncing'` 且 `sync_started_at < _bootAt` 的行 update 为 `{sync_state:'failed', sync_error:'web-server 重启中断（可重试）'}`；失败仅 `console.warn('[CaseCollectionService] 重启 sweep 失败（不阻断）:', msg)` 并重置 `_swept=false` 下次重试（**不影响业务**）。
- `list()`（183-236）：order `created_at desc`；成员聚合 keyset id 升序 PAGE=1000 循环（**禁止 `.limit(10000)` 一次拉**，注释 190-193 事故：max-rows 先截 1000 导致聚合错），`count exact` 对账：`total > 10000` → 500 `集合成员行数 N 超拉取上限 10000（数据形状异常，fail-loud）`；`toks.length < total` → 500 `集合成员聚合被截断：取回 X 行 < count Y（翻页期间成员有变动，fail-loud 不出残缺汇总）`；每集合聚合 `{tokenCount, synced, failed, pending, syncing, tickTotal, eventTotal}`（`sync_state` 其它值计入 pending）；输出集合行展开聚合。
- `create({name,description})`（238-254）：validate；insert `.select(...).single()`；23505 → 409 `集合名已存在: ${name}`；其它 `_dbError('创建集合失败', err)`（500 前缀）；返回行。
- `update(id,{name,description})`（256-278）：validate；update `{name, description, updated_at: nowISO}` `.eq('id').select(...).single()`；23505 → 409 同名；`!data`（PGRST116 时 error 先命中？代码先判 error 23505 再抛 `_dbError('更新集合失败', error)` → **若 `.single()` 0 行是 error PGRST116，会先抛 `更新集合失败: ...` 而非下文 404 分支**，无 error 时 `!data` 才 404 `集合不存在: ${id}`——quirk 以源码 264-277 为准）；返回行。
- `remove(id)`（283-298）：先查成员 `tick_count,event_count` 汇总 `scale={tokens,ticks,events}`；`delete().eq('id',id)`（不检查存在）；返回 `{id, removed: scale}`（级联删成员/ticks/events 由 DB FK）。
- `getDetail(id)`（301-319）：`case_collections.eq('id').single()` 错/无行 → 404 `集合不存在: ${id}`；成员 `select(id, token_address, platform, note, token_meta, sync_state, sync_error, sync_started_at, tick_count, event_count, tick_watermark_id, event_watermark_id, last_synced_at, added_at).eq('collection_id').order('added_at', asc).limit(10000)`；返回 `{...col, tokens}`；`_dbError('读取集合成员失败')`。
- `addToken(collectionId,{tokenAddress,note='',tags=[]})`（330-398）：
  - `_ensureSweep`；地址 normalize + tags normalize；集合存在性（`select('id, name').eq('id').single()` 无 → 404 `集合不存在: ${collectionId}`）。
  - 查 `wss_events.select('id, token_address, platform, payload, block_time',{count:'exact'}).eq('kind','token_create').eq('token_address', addr).limit(1000)`（**无序**）；错过 `_dbError('查询 token_create 失败')`；`count>1000` → 500 `token_create 事件行 N 超上限（数据形状异常，宁拒不漏）: ${addr}`；空 → **400** `wss_events 无该代币 token_create 事件（地址错误或采集未覆盖）——宁拒不漏，不走 experiment_tokens 兜底: ${addr}`；多行取 `block_time` 最早者；`platform ∉ CASE_PLATFORMS` → 500 `token_create 行 platform 异常: ...`。
  - 先落标签（`case_token_tags.upsert(..., {onConflict:'token_address,tag', ignoreDuplicates:true})`；错 `_dbError('写入标签失败')`）；再查重复成员（`maybeSingle`；存在 → 409 `该代币已在本集合中: ${addr}`）；insert 成员 ⇒ 500 `_dbError('添加代币失败')`；成功 `enqueueSync(collectionId, addr)`（自动后台复制，不 await）返回 token 行（`201`）。
- `updateTokenNote(id, addr, {note})`（400-414）：normalize 地址；update note trim；错或无 data → `_dbError`? 代码 `if (error || !data)` → 404 `成员不存在: ${addr}`（注意 DB 错也误报 404，quirk）；返回 `{id, token_address, platform, note, sync_state, tick_count}`。
- `removeToken(id, addr)`（417-435）：normalize；查行 `tick_count,event_count`；无 → 404 `成员不存在: ${addr}`；delete（靠 FK 级联删 case_ticks/case_events）；返回 `{collectionId, tokenAddress: addr, removed:{ticks, events}}`。
- 标签族（444-616）：
  - `_fetchTagRowsByAddresses`：地址 50/批 `.in('token_address', batch).select('token_address, tag',{count:'exact'}).limit(10000)`；错 `_dbError('读取标签失败')`；count>10000 → 500 `标签行数 N 超拉取上限 10000（数据形状异常，fail-loud）`。
  - `getTagsForToken(addr)`（465-475）：normalize；select token_address,tag,created_at eq addr order created_at asc limit 10000；错 `_dbError('读取代币标签失败')`；返回 tag 字符串数组。
  - `addTokenTag(addr,{tag})`（478-486）：normalize 两者；upsert ignoreDuplicates；错 `_dbError('添加标签失败')`；返回 `{tokenAddress: addr, tags: await getTagsForToken}`。
  - `removeTokenTag(addr, tag)`（489-504）：查 `select('tag').eq(...).maybeSingle()` 无 → 404 `标签不存在: ${addr} / ${v}`；delete；错 `_dbError('移除标签失败')`；返回 `{tokenAddress,tags}`。
  - `listTags()`（510-529）：select tag,token_address count exact limit 10000；count>10000 → 500 `标签行数 ...`；聚合每 tag 去重 token 数 → `[{tag,tokenCount}]` 按 `tokenCount desc, tag.localeCompare` 升序。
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
- Rust 模块：`richer-web::routes::case_collections` + `richer-web::services::case_collections`（sync 执行器抽为 `CaseSyncService` trait/struct，可被 `richer-cli` 的 `sync-case-collection` 复用；`richer-web` 进程内单 worker 串行队列；DB 经 `richer-supabase` repo；**不依赖** `richer-analysis/backtest`）。`test-fixtures` 使用内存 repo fake，零网络。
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
  3. 实验名：`experiments.select('id, name').in('id', experimentIds)`——**表无 `name` 列（§3.8），PostgREST 报错被忽略（未检查 error）→ `experimentMap` 恒空 → 快照 `experiment_name` 回落 `experiment_id.substring(0,8)`**（73-80，quirk；OQ-6）。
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
  - `GET /api/live-wallets`（609-634）：`experimentFactory.list({tradingMode:'live', limit:200})` → 遍历 `wallet=exp.config?.wallet`；`!wallet?.address || wallet?.executorId` skip；lower 去重（保留最新，list 倒序）；输出 `{experimentId, experimentName: exp.experimentName || exp.config?.name || exp.id, address, source: wallet.privateKey ? 'eoa' : 'baw'}`；**不返回私钥/密文**；错 500。
  - `ExperimentEventService` 写库契约（M5 §4.10.4）由 M5 引擎调用；Web 只读 `/api/events`（W7）。
  - `CryptoUtils` 加密/解密（M5 §4.10.2）：executor 写入时嗅探 `0x`+64 字符（`isEvmPlainPrivateKey`，`ExecutorService.js:17-19`）→ `new CryptoUtils().encrypt(...)`；缺 `ENCRYPTION_KEY` 的既有行为（临时 key）按 M5 安全契约：Rust 解密缺 key 必失败；加密需固定 key（见 §2.1/OQ-16）。

### 7.4 交易者持仓分析 `POST /api/trader/:address/analyze-position`（3188-3198）

- 路由：`new PositionAnalysisService().analyzeWallet(req.params.address)`；`!result.success` → 500 透传 `result`；成功 200 `{success:true,data}`；异常 500 `{success:false,error:e.message}`。
- `analyzeWallet(address)`（`PositionAnalysisService.js:605-651`）：
  - `address` 必填否则 throw `address 必填`；
  - lazy require `TpaGateService`（`src/market-analysis/tpa-gate`）与 `wallet-scorer`；`new TpaGateService({walletScore:{enabled:true}}, {})`；`now=Date.now()`；`await analyzer._fetchAndBuildProfile(address, now, {collectBreakdown:true})`（**实时全历史 ticks 画像**；离线体系已退役 `offlineProfile=null`）；`incrementalProfile = breakdown?.inc ? analyzer._packProfile(breakdown.inc,{source:'realtime'}) : null`；
  - 补 DB `wallets.select('category,tags').eq('address',address).limit(1)` 写回 `mergedProfile.tags/category`（仅 null 时）；
  - `scoreProfile(merged)`（失败 warn 吞 → null）；`classifyHolderDetail(merged)`（失败 warn → null）；
  - 返回 `{success:true, data:{address, analyzedAt: nowISO, offline:null, incremental, profile: merged, score, nature}}`；catch 返回 `{success:false,error}`。
- 依赖：**M3 `TpaGateService`/`wallet-scorer`**（`richer-analysis`）；Web 只做 HTTP 包装。性能：`_fetchAndBuildProfile` 查 `wss_price_ticks` 全历史该钱包（按 `sender_address || trader_address`）；本地大钱包可能慢/受索引依赖（trader 详情页记忆）。Rust 需注入 Clock 并复用 richer-analysis 实现；fixture 注入 fake ticks/profile（零 DB）。
- 测试锚：`_test_trader_trades.cjs` 测的是 W6 服务（见 §8.6）；`analyzeWallet` 无直接单测（跨 `_test_tpa_gate` 等）。

### 7.5 W5 测试/fixture/模块

- 测试：`_test_executors_routes.cjs`（服务+路由：嗅探/加密/不回传密文/PUT 语义/删除关联）、`_test_manual_trade_queue.cjs`（M5 权威，含路由列名 `experiment_name` 事故 T11.10）、`_test_live_executor_loading.cjs`、`_test_live_dual_platform.cjs`（创建路由 live 校验相关）、`_test_wallet_profile_builder`/`_test_wallet_scorer`（M3 TPA 侧）。
- Fixtures：`fixtures/web/w5/wallets_routes.json`（含 200/400 分支与 DATA 包装 quirk）；`fixtures/web/w5/token_holders_fake_db.json`（含 `experiments.select('id,name')` 错误路径的 experimentMap 为空与 `experiment_name` 回落）；`fixtures/web/w5/add_pump_good.json`（balance_ratio 字符串/数字/LP 排除/空集/非法日期）；`fixtures/web/w5/executors_routes.json` + `manual_routes.json`（可复用 M5 规格列出的 fixture 用例）；`fixtures/web/w5/live_wallets.json`；`fixtures/web/w5/analyze_wallet.json`（fake TpaGateService/profile/score/nature）。
- Rust 模块：`richer-web::routes::{wallets, token_holders, executors, manual_trades, live_wallets, trader}`；`services::{wallet_repo, token_holder_service, executor_service}`（executor 契约可复用 `richer-engine` 的 `executors.rs` 纯逻辑/加密 trait，见 M5；Web 只做路由+repo）；`CryptoUtils` 经 trait 注入（`richer-engine` 幂等实现，避免双份加密）。
- 依赖：`richer-engine`（CryptoUtils/ExecutorService 契约、manual 队列语义）、`richer-analysis`（analyze-position）、`richer-supabase`、`richer-core`、`richer-config`。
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
  - `PAGE=5000`、`MAX_ROWS=500000`；循环分页（§3.7）；`count = Number.isFinite(count) ? count : null`（JS `count` 可能 null）；`offset += page.length`；`rows.length > MAX_ROWS` → **400** `{success:false,error:\`token ticks 行数超护栏 500000（已拉 ${rows.length}），拒绝重建\`}`（3056/3096 注释明确「静默截断会画失真曲线」）。
  - 行数护栏检查在每轮 push 之后、终止判断 `rows.length>=total` 之前无条件执行（若恰好跳出则不再查）。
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
  - tokenSymbols/tokenPlatforms：对 trades 的 token 去重，200/批并发 `.in('token_address', batch)` 查 `experiment_tokens.select('token_address, token_symbol, platform, discovered_at').order('discovered_at',{ascending:false})`；**按顺序遍历所有结果，各自只记首次非空值**（`if (row.token_symbol && !tokenSymbols[addr])`）；批查询失败 warn 不影响。
  - `tokenClassifications = await new PositionAnalysisService().getTokenProfileByAddresses(tokenSet)`（200/批，返回 `{address:{category,source,maxMcap,classifiedAt}}` 形状——以 service 实现为准，失败降级空 map）。
  - `experimentInfo`：experiment ids 200/批 `.in('id', ...).select('id, experiment_name, trading_mode')` → `{ [id]: {name: experiment_name, mode: trading_mode} }`。
  - 响应：`{success:true, traderAddress: address, total: trades.length, truncated, tokenSymbols, tokenPlatforms, tokenClassifications, experimentInfo, data: trades}`；错误 500。
- **`trader-trades.js`（被 `_test_trader_trades.cjs` 锁定但未被 web-server require）**：
  - 口径：`wallet = sender_address || trader_address`（`walletTicksFilter(address) = \`and(sender_address.is.null,trader_address.eq.${address}),sender_address.eq.${address}\``）；`SELECT_COLS` 含 `id`（`'id, block_time, token_address, trade_type, bnb_amount, price_usd, experiment_id, tx_hash, platform'`）；`assertEvmAddress` 400 `非法钱包地址（须 0x + 40 位 hex）`；`id` 倒序 keyset（`.order('id',desc).limit(lim)` + `.lt('id', lastId)`），`price_outlier=false`；statement timeout → error message `查询超时：按钱包地址检索交易记录未能按时完成`（code `statement_timeout`）；取回后按 `block_time` 稳定倒序（同刻保 id 倒序）；上限 `DEFAULT_MAX_ROWS=10000`；返回 `{trades,truncated,pages}`；另导出 `ADDR_INDEX_HINT`、`WALLET_CALIBER='sender_address || trader_address'`。
  - 注释说明 2026-11-30 事故：`trader_address` 无索引 + `ORDER BY block_time DESC` 全表扫 → timeout；且 trader 口径漏聚合路由交易。
- **OQ-5**：CLAUDE.md 与 `_test_trader_trades.cjs` 声称 HTTP 路由使用 `trader-trades.js`，但基线 `web-server.js:3201-3294` 仍是内联旧实现且全仓库无 `require('.../trader-trades')`（grep）。究竟 Rust 以「内联旧行为」还是「trader-trades 新口径」为准，必须 Lead 裁定并同步登记 divergence（建议：取 `trader-trades.js` 作为目标契约，因为它是单测/CLAUDE 指定口径且修复事故；但严格对拍基线旧行为会不同）。

### 8.7 U 路由 `GET /api/gmgn-wallet-profiles`（2277-2298）契约（若裁定保留）

- query `wallets` 逗号串：`String(q.wallets||'').split(',').map(trim lower).filter(/^0x[0-9a-f]{40}$/)`；空 → 400 `{success:false,error:'wallets 参数缺失或非法'}`；>100 → 400 `单次最多 100 个钱包`。
- service key 查询 `gmgn_wallet_profiles.select('address, tags, created_at_sec, stats_period, buy_count, sell_count, token_num, realized_profit, winrate').in('address', list)`；DB 错 throw `Error('画像查询失败: '+error.message)` → 500；构造 `profiles[String(p.address).toLowerCase()] = p`；响应 `{success:true,data:profiles}`（缺键=前端「无画像」）。

### 8.8 W6 测试/fixture/模块

- 测试：`_test_holder_series_rebuild.cjs`、`_test_price_series_rebuild.cjs`、`_test_trader_trades.cjs`（service 口径；若 OQ-5 选新契约则全量迁移，若选旧行为则标记 jsOnly 并加 divergence）、`_test_signals_window_ticks.cjs`（前端窗口逻辑/API 契约源码锁）、`_test_signals_leg_lookup.cjs`/`_test_factor_gate_categories.cjs`/`_test_famous_behavior_tooltip.cjs`（静态 JS 资产契约；Rust 仅保证资产字节与 API 形状）。
- Fixtures：
  - `fixtures/web/w6/ticks_holder_price.json`：固定 ticks 行集（含尘/边界/乱序/NaN/tie）→ `/api/ticks` 与 series 输出/护栏/错误；
  - `fixtures/web/w6/rosters/`：famous/smartmoney 小型 JSON 样本 + mtime 变化用例 + 缺失文件；arb-bot fake DB（分页/标签过滤/失败 fail-open）；
  - `fixtures/web/w6/buy_point_sets/`：临时 sets 目录（`-ticks`/`-signals` 伴生/非法名/损坏 JSON/坏 set 名穿越）；
  - `fixtures/web/w6/token_profiles.json`：200/批 + 空输入 + 失败空 map；
  - `fixtures/web/w6/trader_trades.json`：内联旧行为与 service 新口径两套录制（标注 OQ-5）；
  - `fixtures/web/w6/gmgn_profiles.json`（U）。
- Rust 模块：`richer-web::routes::{charts, rosters, buy_point_sets, trader_trades}`；`services::{series, roster_loader, buy_point_sets}`；纯函数 `holder_series`/`price_series`（含 JS stable sort 与 `Math.ceil`/索引步进）；`tick-kline` 已在 W2。依赖 `richer-core`（jsnum）、`richer-config`（rosters 目录）、`richer-analysis`（getTokenProfileByAddresses 的数据形状，如复用 TPA 读路径）；无网络。
- 测试名建议：`web::w6::ticks_query_contract`、`web::w6::holder_series_parity`、`web::w6::price_series_parity`、`web::w6::roster_famous_cache`、`web::w6::roster_smartmoney_missing_file`、`web::w6::roster_arb_bot_fail_open`、`web::w6::buy_point_sets_path_guard`、`web::w6::token_profiles_batch`、`web::w6::trader_trades_split`。

---

## 9. W7 · 监控与运维（12 路由）

### 9.1 `GET /api/events`（406-461）与 `DELETE /api/events/purge`（464-507）

- GET：
  - query：`experiment_id?`、`action?`、`limit=50`、`offset=0`；`experiment_events.select('*',{count:'exact'}).order('created_at',{ascending:false})`；可选 eq experiment_id/action；`range(parseInt(offset), parseInt(offset)+parseInt(limit)-1)`（**未钳上限/负数**，PostgREST 可能报错 → 500）。
  - 链修正：收集 events 中非空 `experiment_id` 唯一值 → `experiments.select('id, blockchain').in('id', expIds)`（无错误检查）；`expChain && expChain!=='all'` → `ev.chain = expChain`（覆盖事件自身 chain）；'all' 不覆盖；查不到实验保留原 chain。
  - **叙事 enrich（停用）**：JS `await this._enrichEventsWithNarrative(events)`（446；实现在 3993-4153）会动态 import `./narrative/analyzer/parsers/response-parser.mjs` 并查 `token_narrative` / `external_resource_cache`，往 buy 事件的 `summary/details` 注入 `narrativeRating/narrativeNumericRating/narrativeScore/narrativeIncomplete/narrativeReason/stageSummaries/sourceUrls/tweetContents` 等。**Gate 0 叙事不迁** → Rust 不执行该 enrich；已落库的 `summary/details` 原样返回（不删不改），等同于「无叙事数据/填充失败」路径（4150-4152 吞异常，不阻断返回）。登记 divergence（OQ-1）。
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
  - 常量/纯函数（41-244）：`PLATFORMS=['fourmeme','flap','gang']`、`HOUR_MS=3600000`、`GRAD_CHUNK_MS=6h`、`GRAD_PAGE_LIMIT=1000`、`GRAD_ATTEMPTS=3`、`TOKEN_PAGE_SIZE=1000`、`TOKEN_PAGE_CAP=30`、`CACHE_TTL_MS=60000`、`CACHE_MAX_ENTRIES=32`、`MAX_WINDOW_MS=45d`、`GRAD_WEIGHT=5`、`HEAT_THRESHOLDS={fourmeme:{hot:150,active:60,calm:15},flap:{hot:30,active:12,calm:4},gang:{hot:15,active:6,calm:2},total:{hot:180,active:70,calm:18}}`；`expandPlatforms(raw)`（`both`→fourmeme+flap；`gang`→gang；`flap`/`fourmeme`；其它→`['fourmeme']`，刻意不引 engines platforms 模块）；`computeHeatLabel(scope,newTokens,gradTotal)`（`gradTotal==null` → null；`score = newTokens + GRAD_WEIGHT*gradTotal`（null 传播 sum? newTokens||0）；>=hot→hot, >=active→active, >=calm→calm, else cold）；`bucketTokensByHour`（实测：`floorHourMs(new Date(discovered_at).getTime())`；NaN/缺失跳过并计 skippedNull；`platform||'fourmeme'`）；`bucketGraduationsByHour`（total 与 discovered 双口径，based on discoveredSet 精确地址；NaN→unplaced）；`buildHourSeries`（从 start 到 end 按小时，全平台显式格子；失败平台桶置 null + heat null）；`mergeHourBuckets(hours, granularityHours)`（前端镜像合并 1h/4h/1d）；`buildSummary`（含 peakHour 等；见 216-244）。
  - 归属/完整契约：`specs/richer-backtest/tick-cache-writebuffer-stats.md` HR1/HR2；M6 直接实现其纯函数 + 编排（查询红线见 §3.8：wss_events 禁 ORDER BY、6h 分片、count 对账、ms 中点二分、单平台失败降级 null + warnings.platformErrors）。
  - `getHourlyStats`（258-276）：缓存 Map（key=experimentId，`{at:number,data:object}`，超 32 条按最小 `at` 淘汰）；命中且 `!refresh && Date.now()-hit.at < 60000` → 返回 `{...hit.data, cachedAt: new Date(hit.at).toISOString(), fresh:false}`；否则 `data = await _build(experimentId)` → 写缓存 `{at: Date.now(), data}` → 淘汰 → 返回 `{...data, cachedAt: new Date(entry.at).toISOString(), fresh:true}`。**fixture 需注入 Clock（缓存 at/cachedAt）；注意缓存存的是不含 cachedAt/fresh 的 data**。
  - `_build`（278-383）：时间窗优先级 backtest.startTime/endTime > started_at/stopped_at > created_at/now；`windowEndSource` 记录；超 45 天 clamp `windowEnd=windowStart+45d` 并 `warnings.windowClamped=true`；窗口非法（非有限或 end<=start）→ 返回合法空态（`hours:[]`, `summary`, `warnings`），不 throw；`tokenUniverseId = backtest.sourceExperimentId || experimentId`；`experimentInfo` 字段见 303-314；查 experiment_tokens（`_loadDiscoveredTokens`: order discovered_at asc + range 1000/页，30 页上限 → `warnings.tokenRowsTruncated`）；平台集 = 配置展开 ∪ tokens 实际平台 ∩ PLATFORMS 顺序；逐平台 `_loadGraduationsForPlatform`（失败 → `failedGradPlatforms` + warnings.platformErrors + error 日志，不炸整体）；`_loadExperimentMeta`（`experiments.select('id, experiment_name, trading_mode, status, started_at, stopped_at, created_at, config').eq('id').single()`；错/无 → Error status **404** `实验不存在或查询失败: ${id}${res.error?`（${res.error.message}）`:''}`）。
  - 输出对象：`{experiment: experimentInfo, heatThresholds: HEAT_THRESHOLDS, gradWeight: 5, hours, summary, warnings}`（`summary = buildSummary(hours, platforms)`）。
- 测试锚：`_test_experiment_hourly_stats.cjs`（纯函数/编排/查询红线/缓存/降级/错误 404）；`_test_experiment_restart_clears_stopped_at.cjs` 关联窗口。

### 9.4 `GET /api/api-status`（router `api-status.routes.js:17-25` + `api-status-service.js`）

- 路由：`refresh = query.refresh==='1'||'true'`；`service.getStatus({refresh})` → 200 `{success:true, ...data}`；catch 500 `{success:false,error}`。
- Service（`api-status-service.js`）：
  - 常量：`PROBE_TIMEOUT_MS=8000`、`CACHE_TTL_MS=60000`、`THRESHOLDS={apidance:{low:5000,critical:1000}, siliconflow:{low:20,critical:5}}`（26-33）。
  - `getStatus`（274-296）：内存单缓存 `this._cache={at,data}`；命中且未过期且 `!refresh` → `{cachedAt: ISO(at), fresh:false, providers: data}`；否则并发跑 `DYNAMIC_PROVIDERS` 6 家（apidance、siliconflow、typesafe、ave、glm-news、news-watch，255-262），每项 catch 转 `{id,name,description,status:'error',error: (AbortError └> \`查询超时（>8000ms）\` : err.message), checkedAt}`；再拼 `staticProviders()`（gmgn、justoneapi、ankr；228-253；`status:'unsupported'`，`configured` boolean，详情文案固定）；`providers=[...dynamicResults,...statics]`；写缓存；返回 `{cachedAt:null, fresh:true, providers}`。
  - 动态 provider 判定细节：
    - `checkApidance`（83-102）：从 `src/utils/twitter-validation/new-apis.js` 正则提取 `apiKey: '...'`；缺 → `{status:'error', error:'未能从 new-apis.js 提取 apiKey（源码结构变更？）', checkedAt}`；GET `https://api.apidance.pro/key/<key>` header `apikey`；非 2xx throw `HTTP ${status}: ${text.slice(0,200)}`；解析整数失败 throw `响应非数字: ${text.slice(0,100)}`；成功 `{status: balanceStatus('apidance',value), balanceValue:value, balanceText:\`${value.toLocaleString()} 次\`, latencyMs, checkedAt}`。
    - `checkSiliconflow`（104-128）：读 `config/narrative-engine.json` `vision` 段；apiKey 来自 `process.env[vision.apiKeyEnv||'SILICONFLOW_FALLBACK_KEY']`；缺 → `{status:'unconfigured', detail:\`${vision.apiKeyEnv||'SILICONFLOW_FALLBACK_KEY'} 未配置（本机无 key 属预期，182 部署环境有）\`, checkedAt}`；GET `${base}/user/info` Bearer；非 2xx throw `HTTP ${res.status}: ${text.slice(0,200)}`；`json.data` 缺失 throw `响应缺 data: ${text.slice(0,200)}`；`value=Number(data.balance ?? data.totalBalance)`；返回 `{status: Number.isNaN(value)?'ok':balanceStatus('siliconflow',value), balanceValue: Number.isNaN(value)?null:value, balanceText: Number.isNaN(value)?null:\`¥ ${value.toFixed(2)}\`, detail: Number.isNaN(data.chargeBalance)?null:\`充值余额 ¥ ${Number(data.chargeBalance).toFixed(2)}（其余为赠送额度）\`, latencyMs, checkedAt}`。
    - `checkTypesafe`（130-153）：读 `config/narrative-engine.json` `jev` 段；apiKey=env[jev.apiKeyEnv||'TYPESAFE_API_KEY']；缺 → `{status:'unconfigured', checkedAt}`；base=`new URL(jev.endpoint||'https://api.typesafe.ai/v1/systemone').origin`；GET `${base}/v1/models` Bearer；非 2xx throw；`models=Array.isArray(json.models)?json.models.map(m=>m.name).join(' / '):''`；返回 `{status:'ok', balanceText:null, detail:\`服务可用（${models}）——官方不提供余额查询 API，用量请在控制台查看\`, latencyMs, checkedAt}`。
    - `checkAve`（153-176）：env `AVE_API_KEY` 缺 → unconfigured；探活/配置状态（详见源码）；`checkGlmNews`（176-203）：env `NEWS_LLM_*` 配置/探活；`checkNewsWatch`（203-226）：env `NEWS_API_BASE` 等配置/探活；具体返回字段以 `api-status-service.js:153-226` 与 `_test_api_status_service.cjs` 为准。**这些 provider 属叙事/news 排除服务的密钥探活**（OQ-17）。
  - 测试锚：`_test_api_status_service.cjs`（stub fetch：apidance ok/low/critical/非数字 error；siliconflow 20000 形状/未配置；cache/fresh；静态 provider 形状；未设 key/超时等）。
- Rust：`richer-web::routes::api_status` + `services::api_status`（`HttpFetch` trait 注入，禁止测试真网络）；`config/narrative-engine.json` 读取若保留 provider 需经配置注入；provider 清单裁剪策略见 OQ-17。

### 9.5 W7 测试/fixture/模块

- 测试：`_test_experiment_hourly_stats.cjs`、`_test_api_status_service.cjs`；`_test_experiment_stats_fifo.cjs`（经 W2 调用）；事件监控无单测（`monitor.js` 前端）。
- Fixtures：`fixtures/web/w7/events.json`（事件行含多链/缺实验/叙事 enrich 关闭对照；purge 两分支含 400）；`fixtures/web/w7/model_metrics.json`；`fixtures/web/w7/hourly_stats/`（纯函数输入输出 + 查询序列 fake repo + 缓存/404/平台失败降级/窗口 clamp/空窗口）；`fixtures/web/w7/api_status_providers.json`（每个 provider 的 fetch stub 响应与归一结果）。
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
    - `generateProfiles`（376-505）：`activeTasks.set(taskId,{status:'running',progress:0,message:'初始化...'})`；`wallet_profiles.delete().not('wallet_address','is',null)`（清空旧表；错仅 warn）；`getAnnotatedTokens(null)` 空 → throw `没有找到已标注的代币`（→ task failed + 外层 catch log）；进度 5/10...；限速批处理（每批 5 币、批间 2s、币间 500ms）；每币 `getEarlyTraders(token.address, token.chain)`（230-374：AVE `AveTokenAPI.getTokenDetail(`${addr}-${chain}`)` 取 `token.launch_at`（无→空 Set 并 warn）、平台判定（DB `experiment_tokens.platform` 优先 → `token.platform` → main_pair 后缀 `_fo`→fourmeme/`_iportal`→flap → 默认 fourmeme）、内盘 pair `${addr}_fo`/`${addr}_iportal`、3 分钟窗口 `[launchAt, launchAt+180]` 用 `AveTxAPI.getSwapTransactions(pairId,300,from,to,'asc')` 最多 10 页（末笔 `time` 作为下一轮 `toTime`；满 300 继续；空/<300 停）、提取 `from_address||wallet_address` lower 入 Set；`AVE_API_KEY` 缺失 warn + 空 Set；任何异常 warn + 空 Set）；聚合 `walletProfiles`（Map wallet → `{walletAddress, blockchain, totalParticipations, earlyTradeCount, categories:{cat:count}, tokens:[≤100 {address,symbol,category}]}`）；超 1s 更新进度（10+floor(processed/total*75)，上限 85）；每批间 delay；保存（88%, `_saveProfiles` 100/批 upsert `wallet_profiles` onConflict `(wallet_address,blockchain)`，不存 tokens 数组，字段 `total_participations, early_trade_count, categories, dominant_category, updated_at`；批保存失败 log 不抛；批间 100ms）；`_generateStats`；完成 `{status:'completed',progress:100,message:'完成！',stats}` 并返回 `{taskId,stats,totalWallets}`；catch 置 `{status:'failed',error}` 后 rethrow。
  - `GET /api/wallet-analysis/generate-profiles/:taskId/status`（1569-1599）：`getTaskStatus(taskId)`（925-927：`activeTasks.get(taskId) || {status:'not_found'}`）；`status==='not_found'` → 调 `getStats()`（862-918）取 `totalProfiles` → 返回 `{success:true,data:{status:'completed',progress:100,message:'完成',stats:{totalWallets: stats.totalProfiles}}}`（**重启/未知任务伪装完成**，quirk）；否则 `{success:true,data: taskStatus}`；错 500。
  - `POST /api/wallet-analysis/generate-labels`（1602-1611）：body `{algorithmConfig}` → `generateLabels(config)`（563-614）：读全量 `wallet_profiles.select('*')`；逐行 `_calculateLabel(profile.categories, config= {...ALGORITHM_CONFIG, ...algorithmConfig})`（616-706）：
    - `fakePumpCount = categories.fake_pump||0`；`otherCount = no_user+low_quality+mid_quality+high_quality`；`totalCount=0` → `{label:'good_holder',confidence:0,reason:'无参与记录'}`；
    - `fakePumpRatio = fakePumpCount/totalCount`；`fakePumpCount===0` → `{good_holder, 1.0, '无流水盘参与'}`；
    - `fakePumpRatio >= pureFakePumpThreshold` → `{pump_group, fakePumpRatio, \`纯流水盘占比${(ratio*100).toFixed(1)}%\`}`；
    - `fakePumpCount >= minFakePumpCount && fakePumpRatio >= mixedFakePumpThreshold` → `{pump_group, fakePumpRatio*0.8, \`混合型重度流水盘 (${fakePumpCount}次, ${...}%)\`}`；
    - `fakePumpCount === singleAttemptThreshold` → `{good_holder, 1-fakePumpRatio, '单次试探性参与'}`；
    - 其它 → `{good_holder, 0.5, \`混合型轻度流水盘 (${fakePumpCount}次, ${...}%)\`}`。
    逐行 update `wallet_profiles` `{label,label_confidence,label_reason,synced:false,updated_at:nowISO}` eq wallet_address+blockchain；统计 pump_group/good_holder；返回 `{stats:{pump_group,good_holder,total}}`；路由 `{success:true,data:result}`；错 500。
  - `POST /api/wallet-analysis/sync-to-wallets`（1614-1623）：body `{mode='upsert'}` → `syncToWallets(mode)`（680-773）：读 `wallet_profiles.select('wallet_address, label, label_reason').not('label','is',null)`；逐行：`insert` 模式先 `wallets.select('id').ilike('address', addr).maybeSingle()` 存在 skipped++ 否则 insert `{address, category: label, name:\`${label}钱包\`}` 成功 inserted++；`update` 模式 `wallets.update({category: label}).ilike('address', addr)` 成功 updated++；否则 upsert：先查存在，存在→ update by id updated++，否则 insert inserted++；最后 `wallet_profiles.update({synced:true}).not('label','is',null)`；返回 `{updated,inserted,skipped}`；路由 `{success:true,data:result}`；错 500（service throw）。
  - `GET /api/wallet-analysis/profiles`（1626-1641）：query `label, dominant_category, search, page=parseInt||1, limit=parseInt||50` → `getProfiles`（775-839）：先 count exact head（同过滤；错仅 console.error，totalCount 可能 undefined→0）；再 select `*` + 过滤 + `order('total_participations',{ascending:false})` + `range((page-1)*limit, (page-1)*limit+limit-1)`；返回 `{profiles, total: totalCount||0, page, limit}`；路由 `{success:true,data:result}`；错 500。
  - `GET /api/wallet-analysis/profiles/:address`（1644-1656）：query `blockchain` 默认 `'bsc'`；`getProfile`（841-860）：`wallet_profiles.select('*').eq('wallet_address').eq('blockchain').single()`；错误 catch 返回 null（**DB 错与不存在都 null → 404**，quirk）；null → 404 `{success:false,error:'钱包画像不存在'}`；成功 `{success:true,data}`。
  - `GET /api/wallet-analysis/stats`（1659-1666）：`getStats`（862-918）：count total profiles；分页 1000/页 拉 `label, dominant_category` 统计 `labelStats/categoryStats`；最后更新 `updated_at` 降序 limit 1 取 `lastUpdated`；返回 `{totalProfiles, labelStats, categoryStats, lastUpdated}`；路由 `{success:true,data}`；错 500。

### 10.2 AVE 代理端点（3422-3974）

- 公共结构：每个 handler `try { lazy require('./core/ave-api') 各 API 类; require('../config/default.json'); 解构 body/query; 输入校验; new XxxAPI(baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com', timeout || 30000, apiKey || process.env.AVE_API_KEY); await 调用; res.json(...) } catch (e) { logger.error(...); res.status(500).json({success:false,error:e.message}) }`。
- AVE 客户端模块：`src/core/ave-api/{token-api,tx-api,kline-api,wallet-api}.js`（`AveTokenAPI/AveTxAPI/AveKlineAPI/AveWalletAPI`），内部 HTTP 细节与错误文案在客户端模块；Rust 需迁移为 `AveClient` trait + HTTP adapter（外部网络允许，仅 W8/生产 adapter；测试注入 fake）。**本文不重写 AVE 客户端内部算法**（需另补 spec 或按客户端源码逐方法核对；列入 OQ-18）。
- 逐端点输入校验/输出（除特别注明外错误均 500 `{success:false,error:message}`）：

| 路由 | 行 | 输入（query/body） | 必填校验 & 精确文案 | 输出 `data`/顶层 |
|---|---:|---|---|---|
| `GET /api/platform/tokens` | 3422 | query `{tag, chain='bsc', limit=100, orderby='created_at'}` | 缺 `tag` → 400 `tag 参数是必需的`；`AVE_API_KEY` 缺 → **500** `AVE_API_KEY 未配置` | `{success:true, tokens, count: tokens?.length\|\|0, requestParams:{tag,chain,limit,orderby}}`（timeout 读 config.ave.timeout） |
| `POST /api/ave-tx/swap` | 3470 | body `{apiKey, baseURL, pairId, limit=10, sort='asc', fromTime=null, toTime=null}` | 无必填校验（AVE 侧报错→500） | `{success:true,data:{count,transactions}}` |
| `POST /api/ave-tx/liquidity` | 3502 | `{apiKey, baseURL, pairId, limit=10, type='all'}` | 无 | `{success:true,data:{count,transactions}}` |
| `POST /api/ave-tx/address` | 3534 | `{apiKey, baseURL, walletAddress, chain, tokenAddress, pageSize=50}` | 无 | `{success:true,data:{count,hasMore,nextCursor,transactions}}` |
| `POST /api/ave-token/search` | 3568 | `{apiKey, baseURL, keyword, chain=null, limit=50, orderby=null}` | 缺 keyword → 400 `搜索关键词不能为空` | `{success:true,data:{keyword,chain,count,tokens}}`（timeout 固定 30000） |
| `POST /api/ave-token/platform` | 3610 | `{apiKey, baseURL, tag, chain='bsc', limit=100, orderby='created_at'}` | 无 | `{success:true,data:{tag,chain,count,tokens}}` |
| `POST /api/ave-token/detail` | 3633 | `{apiKey, baseURL, tokenId}` | 缺 tokenId → 400 `tokenId不能为空` | `{success:true,data:detail}` |
| `POST /api/ave-token/prices` | 3660 | `{apiKey, baseURL, tokenIds, tvlMin=1000, tx24hVolumeMin=0}` | `!Array.isArray(tokenIds) \|\| length===0` → 400 `tokenIds必须是非空数组` | `{success:true,data:{count:Object.keys(prices).length, prices}}` |
| `POST /api/ave-token/top-holders` | 3687 | `{apiKey, baseURL, tokenId, limit=100}` | 缺 tokenId → 400 `tokenId不能为空` | `{success:true,data:{count:holders.length, holders}}` |
| `POST /api/ave-token/contract-risk` | 3714 | `{apiKey, baseURL, tokenId}` | 缺 → 400 `tokenId不能为空` | `{success:true,data:risk}` |
| `POST /api/ave-kline/data` | 3743 | `{apiKey, baseURL, tokenId, interval=1, limit=100}` | 缺 → 400 `tokenId不能为空` | `{success:true,data:klineData}` |
| `POST /api/ave-kline/latest-price` | 3770 | `{apiKey, baseURL, tokenId}` | 缺 → 400 `tokenId不能为空` | `{success:true,data:priceInfo}` |
| `POST /api/ave-wallet/pnl` | 3799 | `{apiKey, baseURL, walletAddress, chain, tokenAddress, fromTime=-1, toTime=-1, pageSize=100, lastId=null}` | 依次缺 → 400 `walletAddress不能为空` / `chain不能为空` / `tokenAddress不能为空` | `{success:true,data:pnl}` |
| `POST /api/ave-wallet/info` | 3832 | `{apiKey, baseURL, walletAddress, chain}` | 缺 → 400 `walletAddress不能为空` / `chain不能为空` | `{success:true,data:walletInfo}` |
| `POST /api/ave-wallet/tokens` | 3862 | `{apiKey, baseURL, walletAddress, chain, sort='profit_usd', sortDir='desc', hideSold=false, hideSmall=false, pageSize=100, pageNo=1}` | 缺 → 400 同上 | `{success:true,data:{count:tokens.length, tokens}}` |
| `POST /api/ave-wallet/smart-wallets` | 3892 | `{apiKey, baseURL, chain, sort='total_profit', sortDir='desc'}` | 缺 chain → 400 `chain不能为空` | `{success:true,data:{count:wallets.length, wallets}}` |
| `POST /api/wallet/query` | 3926 | `{walletAddress, chain}`（**无 body apiKey/baseURL**） | 缺 → 400 `钱包地址不能为空` / `区块链不能为空` | key 仅 env `AVE_API_KEY`；baseURL config；timeout 固定 30000；并行 `getWalletInfo`+`getWalletTokens(walletAddress,chain,'balance_usd','desc')`；`{success:true,data:{walletInfo,tokens,raw:{walletInfo,tokens}}}`；错误 500 `error: error.message\|\|'查询失败'` |
| 页面 `/wallet-ave-query` | 235 | — | — | `wallet_ave_query.html` |
| 页面 `/platform-tokens` | 245 | — | — | `platform_tokens.html` |
| 页面 `/ave-tx-test` | 3919 | — | — | `ave-tx-test.html`（内联脚本调用 15 个 `/api/ave-*`；见 `grep` 统计） |

### 10.3 W8 测试/fixture/模块

- 测试：无直接 web 单测覆盖 AVE 代理（AVE 客户端另测）；`_test_api_status_service.cjs` 覆盖 `checkAve` 探活（如命中）；钱包分析无单测。
- Fixtures：`fixtures/web/w8/wallet_analysis.json`（fake DB + fake AVE：标注 token 列表/画像聚合/标签规则 5 分支/同步三模式/任务状态 not_found 伪装 completed/清表/限速参数断言（sleep 注入）/错误）；`fixtures/web/w8/ave_routes.json`（每端点：输入校验 400 文案、AVE fake 返回→响应映射、错误 500、缺 key 场景；`/api/wallet/query` 并行调用与 raw 字段）；`fixtures/web/w8/ave_client/`（若迁移 AVE 客户端需录制 URL/headers/query/响应解析；否则标 OQ-18 待补）。
- Rust 模块：`richer-web::routes::{wallet_analysis, ave}`；`services::wallet_analysis`（AVE trait + DB repo + 后台任务执行器：单进程内存 Map taskId→status；限速/延时由 Clock/Sleeper 注入，测试零等待；`sync_to_wallets`/标签纯函数）；`services::ave_client`（trait + reqwest adapter，仅生产层）。依赖 `richer-config`（config/default.json `ave`、env）、`richer-supabase`、`richer-core`；无 analysis/backtest 依赖。
- 测试名建议：`web::w8::wallet_analysis_labels_rules`、`web::w8::wallet_analysis_task_lifecycle`、`web::w8::wallet_analysis_sync_modes`、`web::w8::ave_routes_validation_matrix`、`web::w8::wallet_query_raw_shape`。

---

## 11. U / D / X 路由行为与停用模块投影

### 11.1 U（7 条，待 Lead 裁定；本文给默认建议）

| 路由 | 默认建议 | 理由/影响 | 若保留的最小实现 |
|---|---|---|---|
| `GET /token-detail` | **保留页面**（HTML 静态）但接受部分区块降级 | 页面本身是 `token_detail.html` 静态文件；其 JS 调 `/api/narrative/result`（X）与 `/api/twitter/*`（X）会 404，叙事/推文面板显示失败，其余 token 数据正常 | 若保留页面，需模板原样 + 既有 API（tokens/:address）即可；前端失败提示由 JS 处理（fixture 录 JS 行为） |
| `POST /api/experiment/:id/backfill-material-id` | **不迁（404）** | 依赖 `extractNarrativeMaterialId`（`src/narrative/utils/material-id-extractor.mjs`）与 `response-parser`，Gate 0 叙事不迁；仅回填叙事语料 id | 若保留，需冻结 material-id 提取纯逻辑（OQ-2） |
| `GET /api/experiment/:id/narrative-rounds` | 推荐**不迁（404）**，或只读 DB 透传 | 表 `narrative_analysis_rounds` 由叙事引擎写；现役全因子代实验不会产生新行（空数组）；信号页叙事轮次区块显示空 | 只读 `ExperimentDataService.getExperimentNarrativeRounds`（331-349：固定 select 列、order started_at asc、limit 2000、可选 tokenAddress eq、错 throw `叙事轮次查询失败: ...`）；路由 `GET` 输出 `{success:true,rounds,count}`（2173-2183；`_test_narrative_rounds_route` 锁） |
| `GET /api/experiment/:id/narrative` | 推荐**不迁（404）** | 依赖 `ExperimentDataService.getExperimentNarratives`（1434-1620，读 token_narrative + response-parser 构建） | 只读 DB 透传（需重实现 getExperimentNarratives 解析，依赖 response-parser → 不建议） |
| `POST /api/experiment/:id/narrative` | 同上 | 同上（按 addresses 子集） | 同上 |
| `GET /api/experiment/:id/tokens/:address/twitter` | 推荐**不迁（404）** | 依赖 `TwitterService`（叙事支撑） | — |
| `GET /api/gmgn-wallet-profiles` | 推荐**保留只读**（W6 契约已列 §8.7） | 仅 DB 读 `gmgn_wallet_profiles`，不调用 GMGN API/服务；信号页 tooltip 依赖（`experiment_signals.js`）；Gate 0 只排除默认关服务与引擎接线 | 按 §8.7 实现 |

### 11.2 D 路由（1 条）

- `GET /api/experiment/:id/metrics`（2301-2319）调用不存在的方法 `this.dataService.getRuntimeMetrics`（`ExperimentDataService.js` 全文无此方法）→ 必抛 `TypeError: this.dataService.getRuntimeMetrics is not a function` → 500 `{success:false,error:'this.dataService.getRuntimeMetrics is not a function'}`（且曾用 `runtime_metrics` 表/查询不存在）。**建议：不实现（404）**，并登记 divergence（OQ-4）；不要凭空实现一个语义不明的 metrics 接口。

### 11.3 X（33 条，Gate 0 不迁）与停用耦合处理

- 不注册的 router：`narrative.routes.js`（13）、`news.routes.js`（7）。
- 不注册的页面：`/experiment/:id/narrative`、`/narrative-analyzer`、`/narrative-tasks`、`/news-monitor`、`/news-accounts`。静态文件是否随包提供不影响（不暴露路由）。
- 不注册的 twitter 路由（6）。`src/services/TwitterService` 不迁移（叙事支撑）。
- 停用模块对**保留路由**的投影点（必须显式，不静默调已删模块）：
  1. `GET /api/events`：跳过 `_enrichEventsWithNarrative`（§9.1）；返回事件原 `summary/details`（与 JS 填充失败路径等价）。
  2. `POST /api/experiments`：`fourmemeWs/flapWs/gangWs.narrativeRetry` 形状校验仍存在（§4.2.3-6）；**是否保留校验或删除段**取决于 OQ-2/OQ-10 裁定；若保留校验则不改行为（仅校验、不跑叙事）。
  3. `POST /api/experiments`：legacy 策略字段（`preBuyCheckCondition` 等）由 `validatePack` 校验（W3）——`validateLegs` 需要 PreBuy/GMGN 因子键集合（OQ-15）。
  4. `validatePack` 中 `narrativeTriggerCondition`/`narrativeCallCondition`/`narrativePrefetchCondition` 仍作为腿字段合法性校验（互斥/未知因子）——保留纯校验，不执行叙事。
  5. `/api/api-status` 的叙事/news provider（OQ-17）。
  6. `GET /api/experiment/:id/cheat-detections`：读 `cheat_detection`（现役 v2 因子代写；非 v1 Jev）——保留；字段 `verdict/fail_reason` 历史行可能来自旧版，透传。
  7. `GET /api/experiment/:id/early-trader-blacklist-stats`：读 `metadata.preBuyCheckFactors`（legacy 字段，新实验恒无）→ 空统计（保留端点读历史数据；或按 OQ-14 不迁）。
  8. `GET /api/experiment/:id/portfolio`：读 `portfolio_snapshots`（M5/M2 写；Gate 0 保留 `src/portfolio` 迁移）——保留。
  9. `/api/experiment/:id/tokens`、`getFormattedTokens`、`/api/tokens/profiles` 读 `token_profiles`（OPB 不迁但**读取保留**，Gate 0 mustKeep 第 2 项）——保留；离线/OPB 表内容由既有数据 + M3 CLI 维护。
  10. `GA`/`gmgn_wallet_profiles` 只读（arb-bot roster / gmgn-wallet-profiles / trader trades tokenClassifications？后者读 token_profiles）——保留，不调 GMGN API。
  11. `/api/experiments` 创建默认 `platform` 仍含 `gang`（OQ-10）；Rust 若按 Gate 0 拒绝 gang 需登记 divergence。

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
  - 配置校验：`_test_observation_config.cjs`、`_test_narrative_retry_config.cjs`（创建路由形状校验）。
- **真实 DOM 冒烟（前端资产，不改模板/JS 前提下原样跑）**：`scripts/tmp-signals-five-layer-smoke.cjs`、`tmp-signals-sell-gate-smoke.cjs`、`tmp-signals-trade-focus-smoke.cjs`、`tmp-signals-window-ticks-smoke.cjs`、`tmp-signals-leg-lookup-realdom.cjs`、`tmp-famous-group-tooltip-realdom.cjs`（零 DB、Node 内 stub DOM）。
- **基线已有红灯/污染登记（不得归因迁移）**：`_test_manual_trade_queue` 部分断言依赖 stub `markBoughtByPointType`（M5 spec §9.3 已登记）；`_test_graduated_pcs_routing` 基线红（external spec §1.2）。M6 不修复这些 JS 测试；验收以新增 Rust 单测 + 对拍 fixture 为主。

### 12.2 对拍 fixture 体系（零 DB / 零网络，录制快照 + fake 注入）

统一约定（沿用 `specs/richer-analysis/tpa-sell-gate.md`）：
- 目录：`rust/fixtures/web/<slice>/`；所有 case 含 `id`、`input`、`expect`（status/headers_subset/body）或 `$jsThrow`；缺失/undefined/null 用 `$jsUndefined` 等编码；对象键序无关、数组顺序敏感。
- **API JSON 契约**：每个路由的 `{method, path, query, body(若有), params, env_flags, fake_db_state}` → `{status, content_type, json}`（或错误对象）。`fake_db_state` 为表行数组 + 断言调用日志（表/过滤/排序/range/limit/列集）。用同一组 fixture 驱动 JS 基线录制脚本（stub `dbManager.getClient()` 返回内存 supabase 链式 builder，录制 JSON）与 Rust 对拍。
- **页面 HTML 契约**：`{path, expect_status, content_type, body_sha256}`（模板文件字节 hash；排除 X/U 待定）；静态资源另表 `{path, headers_subset, body_sha256}`。
- **纯函数 fixture**：holder-series/price-series/validatePack/validateLegs/validateExperimentPointTypes/burstCooldown/标签规则/roster 解析/POST create config 校验 → 直接输入输出 JSON（不依赖 HTTP server）。
- **认证/CORS/中间件 fixture**：按 §3.9/§3.10 矩阵。
- **跨 crate 复用**：W3 校验纯函数 fixture 建议放 `richer-strategy` 测试域（`rust/fixtures/strategy/`），Web fixture 引用相同 case id 避免双份；W7 hourly 纯函数在 `richer-web`/backtest fixture 目录二选一并登记引用；W6 series 纯函数在 W6 fixture。
- **大集合**：不把真实大 JSON 进 git；现有大 fixture 索引机制见 `fixture-index.json`（182 路径 + sha256）；M6 fixtures 均为小型合成/脱敏样本。

### 12.3 验收清单（W1 先行；后续切片按 Section 13）

- [ ] W1：`cargo test -p richer-web`（零网络/零 DB）全绿；`web::server::*` fixture 对拍 0 diff（除 U/D/X 约定项）；真实本地启动 `WEB_PORT=… cargo run -p richer-cli -- web`（或等价命令）`/health` 200；静态 3 类资源头/字节对拍；模板字节 sha256 对拍；`API_TOKEN` 开/关矩阵；非法 JSON → 500 文案一致（若 Lead 裁定复刻）。
- [ ] W2–W8：每切片在「无 DB 内存 fake」单测 + 录制快照对拍 0 diff；真实本地实例运行下：加载现有页面（模板+静态）无 console error 的路径由既有前端冒烟脚本覆盖（不要求重跑重型页面数据）。
- [ ] 反向断言：每条错误文案精确到 JS 源代码；每个「JS 吞错 200」的行为有专门断言（防 Rust 擅自改 500）；每个 404 顺序（固定子路径先于 `:id`）有路由表测试；`service key` 红线：所有 repo 构造断言使用 service key（fake 记录 key 来源），`/api/supabase-config` 仅 anon。
- [ ] 完整性/红线：不在 182 起 web；不运行真实 Supabase 重查询；不删除实验；不接叙事/新闻/Jev/gang 引擎/GMGN API（仅按 Gate 0 投影/只读表）；无 `Date.now` 泄漏进纯函数（时钟注入）。

---

## 13. Rust 切片与模块建议（M6 分解，供 PM 建任务卡）

> 目标 crate 统一 `richer-web`；`richer-cli` 增 `web`（起服务）与复用 `case-sync` 子命令（182 工具）；`richer-core` 只承接可复用纯叶子（jsnum/Clock/排序约定/错误结构），**不把 Web HTTP/展示逻辑放进 core**。生产 adapter 依赖 `axum`/`tower-http`/`http` 等（M5 O-15 已批，精确版本在切片报告列出并交 QA）。纯逻辑/服务层一律 trait 注入（DB、Http、Fs、Clock、Logger、Sleeper、Crypto），零网络零 DB 单测。

| 切片 | 路由数 | 范围 | 依赖 crate | 主要交付物 | 建议任务 id |
|---|---:|---|---|---|---|
| **W1** 核心服务器 | 5(+中间件) | §2–§3：config/env、中间件顺序、cors、auth、static、templates、404/error、`/` `/health` `/api` `/api/supabase-config`、静态/HTML fixture | `richer-core`、`richer-config`、`richer-supabase`(后续) | `richer-web` 骨架 + `WebAppState` traits + `static_files`/`pages`/`middleware` + pages/fixtures | M6-T1 |
| **W2** 实验管理与数据 | 43 | §4：ExperimentFactory/Trade/TradeSignal 实体与 repo、创建校验链、实验 CRUD、signals/trades/tokens/portfolio/stats/rejection/cheat-detections/blacklists/kline/refresh-prices/position-analysis 读、judge、`clear-all`(OQ-9) | `richer-core`、`richer-config`、`richer-supabase`、`richer-strategy`（创建校验/表达式）、`richer-analysis`（TPA）、`richer-backtest`（ExperimentStatsService） | `routes::{experiments, experiment_data, position_analysis, kline}` + `services::{experiment_repo, experiment_data, position_analysis, kline, price_refresh}` + fixtures | M6-T2（可拆 T2a CRUD/创建、T2b 数据读、T2c 展示分析） |
| **W3** 策略库 | 11 | §5：validatePack/validateLegs/validateBurstCooldown/validateExperimentPointTypes、registry endpoints、CRUD/乐观并发、usage；**建议纯校验落 `richer-strategy`**（与 `condition-evaluator`/`strategy-engine-legs` 同源） | `richer-strategy`（主）、`richer-core`（常量/注册表常量）、`richer-fa`（`getAvailableFactorIds` 键集，M1）、`richer-analysis`（module-registry/point-type-router/sell-point-type-router 按 M1/M3 归属）、`richer-supabase` | `routes::strategy_library` + 复用 `richer-strategy::pack_validate` + fixtures | M6-T3 |
| **W4** Case 集合 | 20 | §6：service 校验/列表聚合/标签/同步状态机/全局串行链/租约/水位；18 路由；同步执行器可被 CLI 复用 | `richer-core`、`richer-supabase`、`richer-config`（可选）；**不依赖** analysis/backtest | `routes::case_collections` + `services::case_collections` + `CaseSyncRunner`（web/CLI 共用）+ fixtures | M6-T4（可拆 T4a CRUD/标签、T4b 同步） |
| **W5** 钱包/执行器/手工/持有者/交易者 | 29 | §7：wallets CRUD（吞错 quirk）、executors（M5 §4.10.3）、manual（M5 §4.8.9）、live-wallets、token-holders、add-pump/good、analyze-position | `richer-engine`（Executor/CryptoUtils/manual 契约）、`richer-analysis`（analyzeWallet/TPA）、`richer-supabase`、`richer-core`、`richer-config` | `routes::{wallets, executors, manual_trades, live_wallets, token_holders, trader}` + services + fixtures | M6-T5 |
| **W6** 图表与代币全局读 | 13 | §8：ticks、holder/price series（纯函数）、token-ticks info、tokens/profiles、rosters（文件/DB 缓存）、buy-point-sets、trader trades（OQ-5）、gmgn-wallet-profiles（U） | `richer-core`（jsnum/排序）、`richer-config`（rosters/sets 目录）、`richer-analysis`（token_profiles 读取/TpaGate 依赖按 OQ）、`richer-supabase` | `routes::{charts, rosters, buy_point_sets, trader_trades}` + `services::{series, rosters, buy_point_sets}` + fixtures | M6-T6 |
| **W7** 监控与运维 | 12 | §9：events（去叙事 enrich）、events purge、model-metrics、hourly-stats（复用 backtest HR1/HR2）、api-status（provider 裁剪 OQ-17） | `richer-core`、`richer-config`、`richer-backtest`（HR1/HR2，或按 ST-OQ-6 归 web）、`richer-supabase` | `routes::{events, model_metrics, hourly_stats, api_status}` + services + fixtures | M6-T7 |
| **W8** AVE 工具族 | 30 | §10：wallet-analysis 任务/画像/标签/同步；AVE 代理 17 条（含 platform/tokens 与 wallet/query）；4 页面 | `richer-core`、`richer-config`、`richer-supabase`；`services::ave_client`（HTTP adapter） | `routes::{wallet_analysis, ave}` + `services::{wallet_analysis, ave_client}` + fixtures | M6-T8（可后置/独立） |
| **U 裁定** | 7 | §11.1 | 按裁定 | 裁定后并入 W2/W6 或 404 | M6-OQ |
| **排除 X/D** | 34 | §11.2/11.3：不注册/404 | — | 路由表负向测试 | M6-T1 附带 |

**`richer-cli` 入口**：`richer-cli web`（读 `WEB_PORT`/`.env`、起 `richer-web`；本地 only）；可选 `richer-cli case-sync`（复用 W4 `CaseSyncRunner`，替代 182 上 `scripts/sync-case-collection.cjs`——M6/M7 切换项，不在 W4 硬性要求）。
**`richer-core` 建议补件**：`jsnum`（已存在）用于 `parseInt/parseFloat/Number/toFixed/toLocaleString` 等价；`Clock` trait；统一 `ApiError{status, message}` 结构可放 `richer-web`（与 core 通用 Error 区分）；`localeCompare` 排序约定需按 `DIV-M1-T3-001` 原则登记（famous smartmoney 保序用 IndexMap；buy-point-sets 的 `localeCompare` 若与 UTF-8 字节序不同需 fixture 锁定/divergence）。
**依赖方向（遵守 `design/crate-dependency-adjudication.md`）**：`richer-web` 为上层，可按需依赖 `richer-core/config/supabase/strategy/fa/analysis/backtest/engine`；纯逻辑 crate 不反向依赖 web；`richer-web` 不得引入 `richer-collector`（除 M5 spec 明确共享的 traits 经 Lead 冻结；`analyze-position` 走 `richer-analysis` 的 TPA 服务而非 collector）。

---

## 14. OPEN-QUESTIONS（交 Lead / 用户裁定；不得擅自改语义）

| 编号 | 问题 | 证据 | 默认建议 / 影响 |
|---|---|---|---|
| **OQ-1** | 停用路由（X 33 条）在 Rust 的返回：统一 404 `{success:false,error:'Not found'}` 是否接受？（JS 原本页面返回 200 HTML / API 返回业务 JSON） | active-surface Gate 0「停用模块页面/API 可接受随服务不迁」；`route-matrix.json` note | 接受 404 兜底；登记 DIV-M6-001（停用路由语义变更）。另：`/api/events` 去叙事 enrich 亦需登记 DIV。 |
| **OQ-2** | U 路由裁定：`token-detail` 页面、`backfill-material-id`、`narrative-rounds`、`GET/POST narrative`、`tokens/:address/twitter`；以及创建路由仍校验 `fourmemeWs/flapWs.narrativeRetry` 是否保留 | §11.1；`web-server.js:899-927, 1212, 2173, 2415-2437, 2695, 296`；信号页 `experiment_signals.js:2067/3675` | 推荐：页面保留（降级）、其余叙事写入/读取 404；narrativeRetry 校验保留（不改创建契约）或按 Gate 0 删除段校验——需明确。 |
| **OQ-3** | `GET /api/gmgn-wallet-profiles`（读 `gmgn_wallet_profiles` 表）与 `/api/rosters/arb-bot-wallets`（读同表）是否保留？Gate 0 排除 GMGN 默认关服务，但表读取是信号页展示数据源 | §8.3/§8.7；`experiment_signals.js` 调用 | 推荐保留只读（无 GMGN API 调用）；若裁定排除则信号页 tooltip/机器标记降级，需登记。 |
| **OQ-4** | D 路由 `/api/experiment/:id/metrics` 基线恒 500（`getRuntimeMetrics` 未定义）；Rust 如何处理？ | `web-server.js:2301-2319`；`grep getRuntimeMetrics` 仅 web-server 一处；`ExperimentDataService.js` 无此方法 | 推荐 404（不实现），登记 DIV-M6-002；不要猜测实现 `runtime_metrics`。 |
| **OQ-5** | `trader-trades.js` 与 web-server 内联 `/api/trader/:address/trades` 契约不一致；基线 HTTP 是内联旧实现（`trader_address` 等值 + `block_time` 排序 + 无地址校验），而 CLAUDE/test 指向 wallet 口径 `trader-trades.js` | §8.6；`web-server.js:3201-3294` vs `git show HEAD:src/web/services/trader-trades.js`；`_test_trader_trades.cjs` | 推荐 Rust 采用 `trader-trades.js` 口径（修事故），登记 accepted divergence；否则严格复刻旧内联（但旧实现依赖索引可能超时/漏聚合路由）。必须 Lead 选一。 |
| **OQ-6** | `TokenHolderDataService` 第 73-79 行 `experiments.select('id, name')` 因表无 `name` 列报错被吞 → `experiment_name` 恒回落 id 前 8 位；Rust 是否复刻该 bug 或按正确列 `experiment_name` 修？ | `TokenHolderDataService.js:73-80`；`docs/database.sql:108-122` | 严格对拍应复刻「忽略错误 + 回落 substring(0,8)」；修列则响应 `experiment_name` 字段变化需登记。建议按现状复刻（或用户裁定修）。 |
| **OQ-7** | Case 集合 `_ensureSweep` 全局 update + 单实例假设：多实例部署会误标另一进程 syncing 为 failed；Rust 是否保持单实例假设？是否把同步搬出 web（CLI `case-sync`）作为正式路径？ | `CaseCollectionService.js:164-178`；记忆 `local-web-debug-traps` §5；CLAUDE「真实同步走 `scripts/sync-case-collection.cjs`」；红线「182 禁 web」 | 推荐：W4 保持 per-process 串行 + 单实例；同时在 `richer-cli` 提供 `case-sync`（182 上真实同步）并让 web 仅支持小同步/手动触发；避免「182 web 进程」表述（记忆红线）。 |
| **OQ-8** | HTTP 头对拍范围：Express 默认 `ETag: W/"..."`、`X-Powered-By: Express`、`Content-Type: application/json; charset=utf-8`、`res.send(string)` 的 `text/html` 等是否纳入严格契约？ | §3.2/§3.6；Express 5.2.1/cors 2.8.6 行为 | 建议：严格契约含 status + Content-Type + CORS/Cache-Cookie 相关头 + body；**不含** ETag 具体值/X-Powered-By（登记排除）。请 QA/Lead 确认。 |
| **OQ-9** | 破坏性实验端点 `DELETE /api/experiment/:id` 与 `DELETE /api/experiments/clear-all` 与红线①（绝不删有数据实验行）冲突；Web UI 有按钮 | `web-server.js:1195-1210, 2746-2764`；CLAUDE 红线 1 | 推荐：保留契约但加文档警示？还是 Rust 禁删（403/501）？**必须用户裁定**（安全红线）；默认建议禁止 clear-all、DELETE 仅按现有 DB 行为（但需用户确认）。 |
| **OQ-10** | `gang` 平台在 Web 创建路由（`VALID_PLATFORMS` 含 gang、BAW 钱包分支、live 参数 `gangWs`）与 Gate 0「gang 平台不迁」冲突；`hourly-stats` 的 `PLATFORMS`/`expandPlatforms` 也含 gang（历史数据统计口径） | `web-server.js:692-696, 814-849`；`ExperimentHourlyStatsService.js:41,66-72`；active-surface gate 0 | 推荐：创建路由拒绝 `gang`（400 文案改为不含 gang 或保留原校验？）需 Lead 定；历史数据统计保留 gang（只读列不变）；`platform` 校验若去掉 gang 需登记。 |
| **OQ-11** | `PUT /api/experiment/:id` 传 `config=null` 导致 `updateConfig` 覆盖 config（DB NOT NULL → 500 或无 config），是既有 bug；Rust 复刻还是修复为「不改 config」？ | `web-server.js:1120-1136`；`ExperimentFactory.js:343-362` | 推荐修复为只改 name/description（不动 config），登记 DIV；或严格复刻（影响行为）。需 Lead。 |
| **OQ-12** | **M5 引擎接线/任务控制**：JS Web 没有任何 start/stop/status 引擎进程的能力（`PUT /status` 仅写 DB 行；实验由 `node main.js start-experiment -e <id>` 启动，live 只能该入口；`run-engine.js` 拒 live）。Rust Web 是否新增任务控制（spawn/管理引擎）？ | `web-server.js:1178-1192`；`ExperimentFactory.updateStatus:125-179`；`main.js:350-359`；runbook §2.2 | **默认保持现状**：Web 不做进程控制，仅 DB status；如未来需要控制面，定义独立 trait/CLI，不在 M6 私自新增。需 Lead 确认 M6 不承担 control-plane。相关：手工交易队列（web 写行、引擎 2s CAS 消费）、锁（`experiment_tokens.manual_*_locked` 引擎轮询）、portfolio/cheat/signals/trades 由 M5/M2 写、`ExperimentEventService` 由 M5 写、`analyze-position` 同步调 M3 TPA。 |
| **OQ-13** | `getExperimentStats` 的 `trades.filter(t => t.direction===...)`/`t.tradeType===...`（`ExperimentDataService.js:361-365`）与 `getTokenStats` 的 `trade.direction==='buy'/'sell'`（1317-1318）：`getTrades` 返回的 `Trade` 实体只有 `tradeDirection`/`isVirtualTrade`、**没有 `direction`/`tradeType`** → `buy/sell/virtual/live` 与 `buyCount/sellCount/tradeCount` 恒 0（`toJSON` 的 `direction` 别名不在实体上）。Rust 复刻（恒 0）还是修？ | `ExperimentDataService.js:361-365, 1317-1318`；`entities/Trade.js:26-77, 108-132, 349-378` | 默认按 JS 行为复刻（恒 0）并记录 quirk；若修需 Lead 裁定（并更新前端呈现）。 |
| **OQ-14** | `GET /api/experiment/:id/early-trader-blacklist-stats` 读 legacy preBuy 字段（Gate 0 不迁 preBuy 链）——保留只读端点还是随 legacy 去掉？ | `web-server.js:2003-2128`；Gate 0 legacy preBuy 不迁 | 建议保留（纯读历史 metadata，不执行 preBuy）；若去掉需登记 UI 影响。 |
| **OQ-15** | W3 `validateLegs` 依赖已排除服务 `PreBuyCheckService.getConditionFactorKeys()` 与 `GmgnRiskCheckService.getConditionFactorKeys()`（校验两个 legacy 条件字段的因子键域）。排除服务不迁时键集合如何处理？ | `StrategyLibraryService.js:92-111`；active-surface Gate 0 | 建议在 `richer-strategy` 冻结两份只读键集合快照（fixture 从 JS 录制，注明来源停用服务，只用于校验，不迁移服务）；若删除两字段校验则行为变化需登记。 |
| **OQ-16** | `ENCRYPTION_KEY` 缺失时 JS `CryptoUtils` 生成临时 key（重启不可解）；M5 安全契约要求 Rust 解密缺 key 失败；加密端（executors POST/PUT、create experiment live privateKey 加密）在缺 key 时 Rust 应返回什么错误/状态？ | M5 `traders-live.md` §4.10.2；`ExecutorService.js:64`；`web-server.js:812` | 默认：缺 ENCRYPTION_KEY 时加密操作 fail-fast（500 明确文案）而非临时 key；需 Lead/运维确认（部署侧 env 必有）。 |
| **OQ-17** | `/api/api-status` 的 providers：apidance/siliconflow/typesafe/ave/glm-news/news-watch + gmgn/justoneapi/ankr。其中 siliconflow/typesafe/glm-news/news-watch/justoneapi 属已排除（叙事/news）；是否保留这些探活/配置状态项，还是裁剪 providers 列表？`checkSiliconflow`/`checkTypesafe` 还需读 `config/narrative-engine.json`、正则提取 `src/narrative/utils/amazon-fetcher.mjs` | `api-status-service.js:83-263`；Gate 0 | 建议：保留 AVE/apidance/ANKR/GMGN 等有运维价值项；排除服务的 provider 可由 Lead 裁定保留（只探活，不迁叙事）或删减（响应 `providers` 数组长度变化需对拍说明）。 |
| **OQ-18** | W8 AVE 客户端 `src/core/ave-api/*`（TokenAPI/TxAPI/KlineAPI/WalletAPI）本 spec 未展开其内部 HTTP/解析/错误语义；需单独 spec 或由 Rust 实现时逐文件核对。 | `src/core/ave-api/` 目录；web 路由只做参数透传 | 建议 PM 把 AVE 客户端纳入 W8 前置子任务（js-archaeologist 补 spec 或 slice 内逐文件核对 + fixture 录制）；M6 首批可先不做 W8。 |
| **OQ-19** | 微信登录绕过：用户全局指令「测试阶段无法开启微信登陆，所以请绕过登陆阶段」。`richer-js` 仓库内**未发现任何微信/登录代码**（web-server 只有可选 `API_TOKEN` cookie 鉴权；`config/.env` 无 `API_TOKEN`）。若线上/测试存在仓库外反向代理或网关鉴权，需用户确认其不在 M6 范围；若未来要加登录，需另立需求。 | `web-server.js:82-146`；全仓 grep `wechat/weixin/login/session`（`src/web-server.js`/`src/web/**`）无命中；`config/.env` 键名清单无 `API_TOKEN` | 默认：M6 按「无微信登录 / 可选 API_TOKEN」实现与测试；不实现微信 OAuth。请用户确认测试环境确无外部登录层。 |
| **OQ-20** | `WEB_PORT` 缺省 3000 vs 文档 3010；`config/.env` 含 `WEB_PORT`（值 3010）；`web-server.js:8` dotenv 路径 `../config/.env` 依赖 cwd 且常 miss（靠 `dbManager.js:6` 兜底）。Rust 默认端口/Dotenv 加载约定？ | §2.1；`web-server.js:8,58`；`dbManager.js:6`；`config/.env`（只读键名） | 建议：Rust 显式从 `<repo_root>/config/.env`（或 `--env-file`）加载、缺省 3000（与 JS 代码缺省一致）、启动日志打印实际端口；测试用注入 env。请 Lead 确认。 |

### M5 / M2 / M3 接线边界汇总（供 QA 预审）

| 边界面 | JS 事实（证据） | Rust 接线建议 |
|---|---|---|
| 任务控制 start/stop | Web **无**启停能力；`PUT /status` 只写 DB（`web-server.js:1178-1192`）；start 只 `main.js start-experiment`（`main.js:350-359`），live 只能该入口（runbook §2.2） | M6 不实现 control-plane；若 Lead 要控制面，另立任务/trait（不隐藏启动）；`status` 路由仅 DB 更新（保留 status 值域不校验的现状或按 OQ）。 |
| 手工交易队列 | Web 写 `manual_trade_requests`（pending），引擎 2s 轮询 CAS 消费（M5 §4.8.9）；`manual-*` 路由不触及引擎内存 | M6 W5 只做路由/校验/DB 写入；消费逻辑 M5 `manual.rs`；共享列名/状态常量为单一真相。 |
| 持仓锁 / 禁止买锁 | Web 读写 `experiment_tokens.manual_sell_locked/manual_buy_locked`；引擎轮询刷新内存镜像（M5 §4.8.9） | W5 两 PUT 路由写列并 select 回读；引擎消费归 M5。 |
| Portfolio | 引擎/回测写 `portfolio_snapshots`；Web 只读（`ExperimentDataService.getPortfolioSnapshots`） | W2 读路径；M5 `PortfolioRepo` 契约共享表结构（`DIV-M5-LIVE-003` 相关安全条款）。 |
| Signals/Trades/Cheat | M5/M2 引擎写 `strategy_signals/trades/cheat_detection`（含异步队列/写缓冲）；Web 只读 | W2/W7 读服务；分页/列集/filters 保持；不写这些表（除 `/api/experiments/analyze-all` `/stats` 写 `experiments.stats`、refresh-prices 写 `experiment_tokens.current_price_usd`、judge 写 `human_judges`、wallets 等明确写端点）。 |
| 事件 `experiment_events` | 引擎调 `ExperimentEventService.createEvent`（M5 §4.10.4）；Web 读 `/api/events` + purge | W7 读/purge；写入归 M5；去叙事 enrich。 |
| TPA `analyze-position` | Web 进程内同步 `new TpaGateService(...)` + `wallet-scorer`（`PositionAnalysisService.js:605-651`） | W5 调 `richer-analysis` 服务 API（M3）；DB/HTTP 经 trait 注入；性能/索引契约同 M3 spec。 |
| `ExperimentStatsService` | Web `/api/experiments/analyze-all`、`/api/experiment/:id/stats`（PUT）调用；口径在 backtest spec | M2 提供实现，M6 调用（避免双份统计语义）。 |
| `ExperimentHourlyStatsService` | 纯函数+编排归 backtest spec HR1/HR2（默认落 richer-web） | M6 W7；wss_events 查询红线与 M2 一致。 |
| `ExecutorService`/`CryptoUtils` | M5 §4.10.2/§4.10.3 权威；Web 路由层 M6 | W5 复用 M5 纯逻辑/加密 trait，不重复实现 scrypt/AES。 |
| Case 同步重任务 | 本地 web 跑小同步；182 用 `scripts/sync-case-collection.cjs`；禁止 182 web | W4 服务抽为可复用 `CaseSyncRunner`；`richer-cli` 可提供 `case-sync`；部署文档遵循「本地 web / 远程 CLI」。 |

---

## 15. 修订记录

| 版本 | 日期 | 变更 |
|---|---|---|
| rv1 | 2026-12-24 | 初稿：覆盖 204 条路由（163 现役 W1–W8 / 7 U / 1 D / 33 X），W1 核心语义、W2–W8 逐族契约与切片建议、fixture 体系、20 项 OPEN-QUESTION 与 M5 接线边界。待 QA 预审。 |

