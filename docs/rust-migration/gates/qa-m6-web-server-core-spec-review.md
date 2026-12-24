# QA 预审报告 · M6 Web 后端核心规格（rv1）

- **审阅对象**：`docs/rust-migration/specs/richer-web/web-server-core.md`（rv1，1370 行）
- **同时核对**：`docs/rust-migration/active-surface.md` 未提交 Web 切片更新、`route-matrix.json`（204 条）、`README.md` M0/Gate 0 范围、`test-matrix.json`、`scripts/rust-parity/extract-matrix.cjs` 产物、`src/web-server.js`、`src/web/routes/*`、`src/web/services/*`、`src/trading-engine/{factories,entities}/*`、相关 `test/_test_*.cjs`、`scripts/tmp-signals-*.cjs`、`docs/live-acceptance-runbook.md`
- **基线**：commit `093732b3`（`HEAD` 为 `51c1c5e4`；JS 源码均以 `git show 093732b3:<path>` 核对，未读取工作区未跟踪/未物化文件）
- **核对方式**：只读静态核对；**未编译、未运行测试、未连接 Supabase、未做重查询**
- **结论**：**NEEDS-FIX**（存在事实性契约错误、红线相关默认值问题和两处切片不可执行缺口，需先修订规格并完成 Lead/用户裁定）

---

## 1. 总结

1. **路由矩阵分类总体正确**：`route-matrix.json` 共 204 条；规范 §1.3 的 W1–W8/U/D/X 逐条覆盖与矩阵一致，计数 **W1 5 + W2 43 + W3 11 + W4 20 + W5 29 + W6 13 + W7 12 + W8 30 = 163 现役 / U 7 / D 1 / X 33 = 204**。路由行号与 `web-server.js` 及 8 个 route 文件的注册行基本逐条相符。`active-surface.md` 的切片表与规范 §13 的切片数量/依赖基本一致。
2. **但 W2 核心契约存在三处事实错误**（创建实验保存失败返回码、tokens/metadata 错误方向、Trade 实体字段丢映射），另有早期交易者统计字段语义错误。
3. **红线/停用服务边界仍有阻断点**：OQ-9 对破坏性 `DELETE` 实验端点给出的默认建议与用户红线 ① 冲突；OQ-10 的 `gang` 创建路由与 Gate 0「gang 不迁」冲突且无单一默认；OQ-17/OQ-18 使 W7/W8 响应/实现不可无歧义落地。
4. **W1 本身（中间件、鉴权、静态/模板、404/500）证据链充分、可执行**；主要问题是后续切片的事实修正与裁定闭环。
5. 规格中列出的 30 个相关 JS 测试文件全部存在；`test-matrix.json` 中 `richer-web` 6 项与规范 §1.5 一致。

---

## 2. Blocking 问题

> 编号 B 为规格/实现阻断项；括号中为规范行号与 JS 源码证据。最小反例均基于基线 `093732b3` 源码。

### B1. `POST /api/experiments` 创建失败的返回契约写错，且与规格自身 §4.1 矛盾

- **规范位置**：§4.2.3 第 8 步（L657）；§4.1 `ExperimentFactory` 描述（L609）；§4.2.3 第 3 步（L643）
- **规范原文**：`experimentFactory.createFromConfig(config, trading_mode)` → 200；「任意未捕获异常（含 `save` 后 validate、DB 错）→ 500」。
- **JS 事实**：
  - `ExperimentFactory.createFromConfig`（`src/trading-engine/factories/ExperimentFactory.js:27-53`）顺序是 `Experiment.fromConfig()` → `validate()`（失败 throw）→ `await this.save(experiment)` → **不检查 save 返回值** → 返回 `experiment`。
  - `save()`（同文件 `:84-116`）对所有 DB 错误 catch 后只 `console.error` 并 `return false`，**不 throw**。
  - 路由 `src/web-server.js:1108-1112` 无条件 `res.json({success:true,data:experiment.toJSON()})`。
- **最小反例**：合法 payload 下 `experiments.upsert(...).select().single()` 返回 DB 错误（如连接/权限/约束错）→ `save` 返回 `false` → `createFromConfig` 仍正常返回 → HTTP **200 `{success:true,data:{...}}`**（实验未真正落库），而规范要求 500。
- **附带错误**：规范写「`save` 后 validate」，实际 validate 在 save 之前；且 `Experiment.fromConfig`（`src/trading-engine/entities/Experiment.js:98-109`）在 `config.name` 缺失且 `trading_mode` 为 `undefined` 时先对 `tradingMode.charAt(0)` 抛 TypeError，而非一定走到 `validate()` 的 `tradingMode must be one of...`。
- **修复建议**：重写 §4.2.3 第 8 步与 §4.1 的 create 契约：明确「validate 先于 save；save 失败仅日志且返回 false，被忽略 → 路由仍 200」；为「validate 失败」「save 失败」「trading_mode 缺省/非法/无 experiment_name」分别列 500/200 分支与逐字错误文案（或由 Lead 裁定修复为 save 失败 500 并登记 divergence）。

### B2. `POST /api/experiment/:id/tokens/metadata` 的 DB 错误方向写反

- **规范位置**：§4.2.20（L717-718）
- **规范原文**：「错 500 `{success:false,error,data:[]}`」。
- **JS 事实**：`getTokenMetadataByAddresses`（`src/web/services/ExperimentDataService.js:949-988`）整个函数 `try/catch`，任何 `experiment_tokens`/profile 查询错误都 `logger.error` 后 `return []`；路由（`src/web-server.js:2386-2398`）收到数组后 `res.json({success:true,data:result})`。因此正常 DB 失败是 **HTTP 200 `{success:true,data:[]}`**（`success:false/500` 只在路由层出现未预期的 body/异常，不是 DB 查询失败路径）。
- **最小反例**：`POST /api/experiment/x/tokens/metadata` body `{addresses:["0xabc"]}`，fake DB 让 `experiment_tokens.select(...).in(...)` 返回 error → 规范预期 500，JS 实际 200 `{success:true,data:[]}`。
- **修复建议**：与 §3.8 第 6 条（服务层吞错列表）同步，把 `getTokenMetadataByAddresses` 加入「失败返回空但仍 200」名单；补充 fixture 覆盖该错误分支与空 `addresses` 分支（两者返回均相同 `{success:true,data:[]}`）。

### B3. `Trade` 实体 DB→JSON 丢字段的 quirk 缺失，`trades` 响应契约会多出键

- **规范位置**：§4.1（L617-618）；§4.2.12（L687-688）；§4.2.16（L702）
- **规范原文**：`toJSON()` 输出 `{..., error_message, tx_hash, gas_used, gas_price, metadata, ...}`；§4.2.12 声称 `/api/experiment/:id/trades` 返回 `data/trades` 两份。
- **JS 事实**：`Trade.fromDatabaseFormat`（`src/trading-engine/entities/Trade.js:108-132`）只映射 `id, experimentId, signalId, tokenAddress, tokenSymbol, tokenId, chain, tradeDirection, tradeStatus, inputCurrency, outputCurrency, inputAmount, outputAmount, unitPrice, success, isVirtualTrade, createdAt, executedAt, metadata`，**没有映射 `error_message`、`tx_hash`、`gas_used`、`gas_price`**；`Trade.toJSON()`（`:349-378`）却输出这四个键（值为 `undefined`）。`getFormattedTrades`（`src/web/services/ExperimentDataService.js:236-250`）正是 `Trade.fromDatabaseFormat` → `toJSON()`。
- **最小反例**：DB `trades` 行含 `tx_hash="0x..."`、`error_message="..."`、`gas_used=21000`、`gas_price=1`，`GET /api/experiment/:id/trades` 的每条 JSON 中这四个键均**省略**（`undefined` 被 `JSON.stringify` 丢弃）；按规范实现会多出四个键，严格对拍 diff。
- **修复建议**：在 §4.1 明确「`fromDatabaseFormat` 丢弃四个列 → DB 读取路径的 `toJSON` 实际不含 `error_message/tx_hash/gas_used/gas_price`（缺失≠null）」，并加 fixture 断言；同步修正 §4.1 中把构造属性误当成 DB 读取结果的表述，以及 §4.2.16/§4.2.21 相关影响说明。

### B4. `early-trader-blacklist-stats` 的 `uniqueParticipants` 不是「按 token 取最大值」

- **规范位置**：§4.2.25（L742）
- **规范原文**：「按 token 取**最大值**统计」。
- **JS 事实**（`src/web-server.js:2047-2066`）：
  - 首次遇到某 token 时初始化 `{blacklistedTraders, whitelistedTraders, uniqueParticipants}`；
  - 后续信号只对 `blacklistCount` / `whitelistCount` 做 `>` 更新并更新 `hasBlacklist/hasWhitelist`；
  - **`uniqueParticipants` 从不更新**，保留首次命中信号的 `preBuyCheckFactors.earlyTraderUniqueParticipants` 值。
- **最小反例**：同 token 两个 buy 信号，第一条 `earlyTraderUniqueParticipants=5`、第二条为 `9` → 响应 `uniqueParticipants=5`（不是 9，也不是按信号顺序的最大值）。
- **修复建议**：改为「blacklistedTraders / whitelistedTraders 取所有信号最大值；uniqueParticipants 仅取首次命中信号的值（后续不更新）；无 `preBuyCheckFactors` 信号跳过」，并加入该反例 fixture。

### B5. OQ-9 对破坏性实验删除端点的「默认建议」与用户红线 ① 冲突

- **规范位置**：§4.2.7（L671-672）、§4.2.11（L683-684）、§14 OQ-9（L1334）
- **规范原文**：默认建议「禁止 clear-all、DELETE 仅按现有 DB 行为（但需用户确认）」；路由行为 `DELETE /api/experiment/:id` → `experimentFactory.delete`（DB 级联删子表，`src/web-server.js:1195-1210`、`ExperimentFactory.js:274-291`），`DELETE /api/experiments/clear-all` 循环删除最多 1000 条（`web-server.js:2746-2764`）。`clear-all` 还存在 `delete()` 返回 false 时仍 `cleared++` 的计数 quirk。
- **冲突**：用户全局裁定「跑了一段时间的虚拟实验绝对不能删除；误跑/污染实验只停进程 + 置 stopped 留行，是否删除必须由用户决定」（CLAUDE.md 红线 1；本任务也明确）。作为规格默认实现「沿用现有 DB 删除」不能作为可执行默认值，且 `clear-all` 直接批量级联删实验。
- **修复建议**：把 OQ-9 的默认改为**必须 fail-closed**：未经用户逐次明确裁定，Rust W2 不暴露 `DELETE /api/experiment/:id` 与 `DELETE /api/experiments/clear-all`（可返回 403/501 或明确不注册并登记 divergence）；若用户批准保留，则仅允许无数据/空实验或加二次确认令牌，并单独登记安全条款。同时修正 `clear-all` 计数/上限 quirk 的说明。

### B6. `gang` 在 W2 创建路由中的实现指令与 Gate 0「gang 不迁」直接冲突（OQ-10 无单一默认）

- **规范位置**：§4.2.3（L633 `VALID_PLATFORMS` 含 `gang`、L641 BAW 地址第四源、L641-642 `gangWs` live 分支）、§11.3 第 11 条（L1251）、§14 OQ-10（L1335）
- **Active Surface**：`active-surface.md` §2「gang 平台：GangWssTradingEngine/GangBawTrader/gang collector/token-create gang 分支/gang 路由 → 不迁」。但规范 W2 创建路由仍要求实现 `gang` 平台、`gangWs` live 参数、BAW 钱包分支；OQ-10 只说「推荐创建路由拒绝 gang（400 文案改为不含 gang 或保留原校验？）需 Lead 定」，无唯一可执行默认。W4 `CaseCollectionService.CASE_PLATFORMS` 含 `gang`（`CaseCollectionService.js:42`）、W7 `ExperimentHourlyStatsService.PLATFORMS` 含 `gang`（`:41`）也未在 OQ-10 中一并给出「历史数据只读」规则。
- **最小反例/影响**：实现者按 §4.2.3 写 W2 就会引入 gang/BAW 分支（违反 Gate 0 不迁）；按 Gate 0 拒绝 gang 又会偏离当前基线 JS 的 400/BAW 行为，且 W7 hourly 对历史 gang 行、case token_create 的 gang 行为若不说明会误删历史兼容。
- **修复建议**：Lead 先钉死单一默认并写入 §4.2.3/OQ-10：建议 `POST /api/experiments` 对 `platform:'gang'` 返回明确的 400（文案与当前 JS 分支不同则登记 divergence；不实现 BAW 分支/`gangWs` live 参数），同时明确 W4/W7「只读兼容历史 gang 数据」并保留 `PLATFORMS/CASE_PLATFORMS` 中的 gang 仅为统计/历史读取。若保留 gang 创建，需用户明确推翻 Gate 0 的 gang 排除。

### B7. W8 的 AVE 客户端内部契约未给出，30 条路由不可无歧义实现（OQ-18 阻断 W8）

- **规范位置**：§10.2（L1181-1203）、§10.3（L1211）、§14 OQ-18（L1343）
- **事实**：规范只列 AVE 代理路由的参数/校验/顶层响应，并明确「`src/core/ave-api/{token-api,tx-api,kline-api,wallet-api}.js` 内部 HTTP 细节/URL/query/响应解析/错误文案未写，需另补 spec 或逐文件核对」；`WalletAnalysisDataService.getEarlyTraders`（`src/web/services/WalletAnalysisDataService.js:230-374`）也依赖 `AveTokenAPI`/`AveTxAPI` 的多数方法。OQ-18 仅建议「PM 把 AVE 客户端纳入 W8 前置子任务 / M6 首批可先不做 W8」，未给可执行默认。
- **影响**：W8 的 15 条 `/api/ave-*` + `/api/platform/tokens` + `/api/wallet/query` + 钱包分析后台任务的 AVE 调用无法按本文实现/录制 fixture；当前 §10 只能覆盖输入校验和响应包装。
- **修复建议**：明确 W8 为条件后置切片：在 Lead 批准 W8 开工前，必须先产出 `src/core/ave-api/*` 的权威子 spec（含固定 URL、HTTP 方法、query/body、鉴权头、分页、错误文案、超时、响应解析）与 fake `AveClient` fixture；否则把 W8 从 M6 首期范围移除并登记范围变更。若 AVE client 只做透传，应在 §10 列出各方法完整 HTTP 契约而非「详见源码」。

### B8. W7 `/api/api-status` 的 provider 保留清单没有精确默认（OQ-17 阻断 W7 精确响应 fixture）

- **规范位置**：§9.4（L1136-1143）、§14 OQ-17（L1342）
- **事实**：当前 `api-status-service.js:255-262` 的 6 个动态 provider 为 `apidance, siliconflow, typesafe, ave, glm-news, news-watch`，静态 3 个为 `gmgn, justoneapi, ankr`（`:228-253`）。其中 `siliconflow/typesafe/glm-news/news-watch/justoneapi` 属已排除的叙事/news 服务，`checkSiliconflow`/`checkTypesafe` 还读取 `config/narrative-engine.json`。规范 OQ-17 只给「保留 AVE/apidance/ANKR/GMGN 等有运维价值项；可保留或删减，由 Lead 裁定」，没有精确到哪些 `id` 保留/删除及删除后数组长度/错误字段。
- **影响**：`/api/api-status` 的 `providers` 数组逐项受严格对拍（对象顺序敏感、数组顺序敏感），无法根据现有默认生成唯一 fixture；W7 验收不能通过。
- **修复建议**：Lead 在 OQ-17 给出逐 id 的最终 provider 清单（建议明确：保留 `apidance, ave` 动态 + `gmgn, ankr` 静态；明确 `siliconflow/typesafe/glm-news/news-watch/justoneapi` 是否删除；说明是否仍读取 `config/narrative-engine.json`），并把 `checkedAt`（动态有值 / 静态 `null`）写进规范。

---

## 3. 非阻塞问题（N）

| 编号 | 位置（规范） | 问题/证据 | 建议 |
|---|---|---|---|
| **N1** | §1.1 行 74；§3.3 行 470-472 | 静态文件计数错误：实际基线 `git ls-tree -r 093732b3 src/web/static` 为 **CSS 3 + news CSS 1；JS 26 + news JS 2；PNG 11**。规范 §1.1 写「CSS 3 / JS 24 / 图片 12 / news 3」；§3.3 列了 26 个 active JS（对）但写「排除叙事两个」（叙事相关为 `experiment_narrative.js`/`narrative-analyzer.js`/`narrative-tasks.js` 3 个），图片列了 11 个名字但写「(12)」 | 修正为实际清单/计数；补 news 目录文件说明 |
| **N2** | §1.1 行 45 | `web-server.js` 写「127 个内联 API 路由」，实际 `route-matrix.json` 中 `file=src/web-server.js` 共 146 条，减去 9 条 USE 挂载与 33 条页面 GET = **104 条非 USE 的 API 路由**（其中路径以 `/api` 开头 104 条，含 `/api` 文档路由；`/api/...` 为 103 条） | 修正为 104/或明确统计口径 |
| **N3** | §2.1 行 382；§0.7 行 32；§7.2 行 952；§1.1 行 70 | 行号/行数引用漂移：`web-server.js:127` 实际是 `res.cookie`，`require('../config/default.json')` 在 `:160`；`dbManager.js` 取 key 实际在 `:65`（非 66）；`TokenHolderDataService.js` 的 `select('id, name')` 实际在 `:70`（非 73-80）；`trader-trades.js` 实际 129 行（非约 160） | 统一修正行号，避免 fixture 录制脚本文档错位 |
| **N4** | §8.2 行 1010 | `/api/tokens/{holder-series,price-series}` 的 `MAX_ROWS` 护栏顺序写反：规范说「护栏检查在终止判断之前」又括号「恰好跳出则不再查」。实际代码（`web-server.js:3064-3065, 3118-3119`）先 `if (!page.length || rows.length>=total) break;`，**再** `if (rows.length > MAX_ROWS) return 400`；若最后一页刚好达到 total，不触发 400 | 改为「先终止判断 break，再检查 > MAX_ROWS」并给边界 fixture |
| **N5** | §3.7 行 549；§8.6 行 1071 | `GET /api/trader/:address/trades` 的 symbol/platform 批查询写「8 并发」；实际 `web-server.js:3241-3251` 是 `Promise.all(symbolBatches.map(...))`，**无并发上限**（所有批并发） | 改为实际全并发，或明确这是待优化行为（不应在 fixture 中假定并发 8） |
| **N6** | §7.4 行 977-980 | `analyzeWallet` 步骤顺序错误：实际先 `scoreProfile(merged)`（`PositionAnalysisService.js:625-627`），**之后**才查 `wallets` 合并 `tags/category`（`:629-635`），最后 `classifyHolderDetail(mergedProfile)`（`:637-640`）；规范把 DB 合并列在 `scoreProfile` 之前 | 调整步骤顺序并说明 `scoreProfile` 使用 DB 合并前对象 |
| **N7** | §4.2.3 行 656；行 639 | 策略字段 truthy 校验写得太宽：实际 `if (strategy.tradeAmount)`（1065）、`if (strategy.stats)`（1080）、`if (strategy.contractRiskCheck)`（1086）、`if (strategy.permanentBlockCondition)`（1098）都是 **truthy** 判断，`0`/`''` 不写入；只有 `eventRecording` 用 `!== undefined`。另 case 通道 `startTime/endTime` 非法日期字符串因 `Number.isFinite` 为 false 被静默忽略（`:750-753`），规范只写「非空转 ISO」 | 逐字段标注 truthy/`!== undefined`/`Number.isFinite` 条件；补 fixture |
| **N8** | §4.2.25 行 742 | `uniqueParticipants` 语义见 B4；另 `blacklistWalletCount/whitelistWalletCount` 来自 `wallets` count head，`holders` 黑/白名单去重逻辑已对，但注意 `wallets` 分页 `hasMore` 看 `length===1000`，查询错误未检查并可能当空结束 | 在规范中显式写「query error 未检查」的 quirk，与 fixture 对齐 |
| **N9** | §9.4 行 1136-1141 | `/api/api-status` 静态 provider 实际在 `getStatus` 中补 `checkedAt:null`（`api-status-service.js:292`），规范未写；`checkApidance` 的 `balanceText` 使用 `value.toLocaleString()`（`:97`），Node 默认 locale 可能影响分组字符，Rust 侧必须固定等价策略/登记 divergence；`checkAve`、`checkGlmNews`、`checkNewsWatch` 细节仅写「详见源码」 | 补静态 provider `checkedAt:null` 与 locale 约定；在 OQ-17 定案后把保留 provider 的字段逐项写死 |
| **N10** | §10.1 行 1164-1175 | 钱包分析细节偏差：(a) `generateProfiles` 首次进度是 `progress:2`（清空旧数据，`WalletAnalysisDataService.js:387-388`），规范写「5/10...」；(b) `_saveProfiles` 用 `tokens[0].chain` 作为全部 profile 的 `blockchain`（`:484-485,514-532`）；(c) `syncToWallets` update/upsert 的 `updated++/inserted++` 未检查实际错误/命中行数（`:708-753`）；(d) `_generateStats` 的 `byDominantCategory` 键读取 `profile.dominantCategory`，但该属性并未在生成 profile 时设置（`:949-958`） | 若 W8 要做严格对拍，逐项写入规范并加 fixture；否则明确为「已知不等价/后置」 |
| **N11** | §12.2；§3.4；§3.10 | fixture schema 只有字段概要（`id/input/expect/$jsUndefined`），没有具体 JSON 样例、录制脚本/路径、fake DB 调用日志格式；真实 DOM 冒烟六脚本只列文件名，未说明怎样把 `/static` 与页面指向 Rust 服务（base URL/环境变量/启动命令），也未有 W1 必跑清单的明确命令 | 增加 1 个完整 W1 fixture 样例、录制器/对拍器入口、DOM 冒烟指向 Rust 的明确步骤与必过脚本子集 |
| **N12** | §4.2.26 行 748-751 | PositionAnalysisService 的 `summary`/`categories`/`coreMetrics`/`verdictCondition` 输出形状在规范中只写「见源码、fixture 录制」；`_mapSignalToAnalysis` 的 `asOfMs != null` 与规范 `tg.asOfMs ?`（0 值边界）不一致；`getAnalyses` 新源 `_fetchSignalAnalyses` 失败时静默回落旧源未写明 | 补 summary 字段清单、`asOfMs != null` 及新源查询失败回落行为 |
| **N13** | §1.1 行 54；§0.8；§11.3 | `src/web/services/ExperimentDataService.js:10-12` 顶层导入叙事模块，`saveToken`/`updateTokenCorpus`/`backfillNarrativeMaterialId`/`getExperimentNarratives` 与叙事耦合；规范说 W2「全量读路径」但未逐方法列出排除项，实施者若「整体搬文件」会引入叙事依赖（违反 Gate 0） | 在 §1.1/§11.3 列出 W2 保留/排除的方法清单，明确 Rust 不得复制叙事 import/方法 |
| **N14** | §4.2.3 行 633-642；§4.3-4.2.25；§9.3；§6.1 | 除 OQ-10 的 gang 创建路由外，W4 `CASE_PLATFORMS` 含 `gang`、W7 `PLATFORMS/expandPlatforms` 含 `gang`、`/api/live-wallets` 的 `'baw'` 分支也保留 gang 语义；规范没有一处把「历史数据只读兼容 gang」与「现役仅 fourmeme/flap」写成统一规则 | 在 §1.2/§11.3 增加一条统一 gang 兼容口径，避免各切片各自解读 |
| **N15** | §4.2.22 行 723-725 | `PUT /api/experiment/:id/tokens/:address`：`updateTokenStatus`（`ExperimentDataService.js:705-720`）只判断 DB error，不检查更新行数；不存在的 `(experiment_id, token_address)` 也返回 `true` → 路由 `{success:true}`，规范只写「错误 false / true success」未点出 0 行成功 quirk | 补充「0 行更新仍 success:true」边界与 fixture |
| **N16** | §3.1 行 436/448；§3.2 行 456 | 少量措辞边界：CORS 对不合法 origin 的 OPTIONS 行为写「若 origin 合法」需 fixture 锁定；token 校验实际是 `queryToken && queryToken === apiToken`（空串不等价但受 `apiToken` truthy 影响）；`res.send(string)` 的 `Content-Type` 规范自己留 `?` 待录制 | 用录制 fixture 固化，不在规范中保留不确定措辞 |
| **N17** | §4.2.18 行 708 | `getTokensWithSignals` 排序 quirk 写「`new Date(discoveredAt)` NaN 排序不稳定」；实际 `new Date(null)` = 0 而非 NaN，只有 `undefined`→Invalid Date/NaN；`discovered_at` 缺失/null 的排序结果需按实际值定义 | 按实际 null/undefined 分情况写清并加 fixture |
| **N18** | §6.2 行 880；§7.2 等 | 少量错误文案不逐字：`addToken` platform 异常实际为 `token_create 行 platform 异常: ${chosen.platform}（${addr}）`（`CaseCollectionService.js:364-368`），规范省略 `（${addr}）`；`POST /api/experiments` 的 `cheatCheck.actFrontGate` 实际 `!== undefined && !== null`（空串也拒），规范写「携带非空」；`PUT /api/tokens/:address` 0 行更新返回 success 见 N15 | 按源码逐字补齐错误文案/空值边界，确保 fixture 精确对拍 |

---

## 4. 证据抽查（≥30 处，基线 `093732b3`）

> 抽查覆盖 W1–W8、静态/模板、服务层与 route 文件；✅=规范与 JS 相符，⚠=有偏差（详见 N/B）。

| # | 抽查内容 | JS 证据（文件:行） | 结果 |
|---:|---|---|---|
| 1 | `WEB_PORT || 3000`，默认端口 | `src/web-server.js:58` | ✅（`config/.env` 实际有 `WEB_PORT=3010`） |
| 2 | CORS `ALLOWED_ORIGINS?.split(',') || ['http://localhost:3000']` + credentials | `src/web-server.js:70-73` | ✅ |
| 3 | json / urlencoded `limit:'50mb'` 顺序 | `src/web-server.js:76-77` | ✅ |
| 4 | `cookieParser()` 无 secret | `src/web-server.js:80` | ✅ |
| 5 | `/static` `maxAge:0, etag:false, lastModified:false`，仅 `.js` 加 no-store 头 | `src/web-server.js:86-97` | ✅ |
| 6 | 请求日志中间件在静态之后、路由之前 | `src/web-server.js:100-103` | ✅ |
| 7 | API token：无 token 不注册；query token 严格匹配设 cookie；cookie 匹配；`/api/*` JSON 401 / 其它 send | `src/web-server.js:111-145` | ✅（空串细节见 N16） |
| 8 | `initializeServices` 构造期 eager 实例化 factory/data/wallet/holder/analysis/TwitterService/PriceRefresh | `src/web-server.js:150-162` | ✅；`require('../config/default.json')` 在 `:160`（规范误写 127，N3） |
| 9 | `/` 302、`/health` 字段、`/api` 文档对象三组键 | `src/web-server.js:170-210` | ✅ |
| 10 | `/api/supabase-config` 仅返回 URL + anon key | `src/web-server.js:398-403` | ✅ |
| 11 | 兜底 404 `{success:false,error:'Not found'}`；错误中间件固定 500 不读 err.status | `src/web-server.js:3977-3985` | ✅ |
| 12 | `/api/experiments` limit `[1,500]`、offset `>=0`、`virtualExpId` 正则、or 查询、`count/total` 响应 | `src/web-server.js:545-571`、`ExperimentFactory.js:227-272` | ✅ |
| 13 | 创建路由 platform、virtual/backtest/live 分支、stallClose/burstCooldown 拒收、ws 校验、strategyId UUID/pack 校验 | `src/web-server.js:692-1112` | ✅（但第 8 步错误处理见 B1） |
| 14 | `PUT /api/experiment/:id` 传 `config=null` 覆盖 config；不存在仍 500 | `src/web-server.js:1120-1141`、`ExperimentFactory.js:355-358` | ✅ |
| 15 | `PUT /name` 未 trim 长度校验、不校验存在、成功 `{success:true}` | `src/web-server.js:1144-1175` | ✅ |
| 16 | `PUT /status` 直接写 DB 不启停进程 | `src/web-server.js:1178-1192` | ✅ |
| 17 | `analyze-all` 跳过 stats.tokenCount>0 / 非 stopped/completed，逐条写 stats | `src/web-server.js:1231-1326` | ✅ |
| 18 | 钱包 CRUD 服务层吞错包装（重复创建返回 `{success:true,data:{success:false,...}}` 等） | `src/web-server.js:1359-1521`、`WalletDataService.js:20-221,228-296` | ✅ |
| 19 | `TokenHolderDataService` 快照聚合、`experiments.select('id,name')` 报错吞为 experimentMap 空 | `TokenHolderDataService.js:18-166`（select 在 68-71） | ✅（行号见 N3） |
| 20 | `add-pump-group` balance_ratio 数值直用/字符串去 `%` `/100`、>0.0005、LP 排除、日期名 | `src/web-server.js:1699-1773` | ✅ |
| 21 | `holder-blacklist-stats` 分页钱包、token_holders 去重、输出结构 | `src/web-server.js:1840-2000` | ✅ |
| 22 | `early-trader-blacklist-stats` 读 `preBuyCheckFactors`、取最大值 | `src/web-server.js:2003-2128` | ⚠ `uniqueParticipants` 只取首次（B4） |
| 23 | signals/trades 路由默认 limit/offset 及响应两份 data/trades | `src/web-server.js:2133-2150,2255-2271`、`ExperimentDataService.js:236-271` | ✅（trades 字段见 B3） |
| 24 | `signals/point-types` UUID 正则、100/批并发 8、空→200、DB 错 500 | `src/web-server.js:2155-2169`、`ExperimentDataService.js:279-318` | ✅ |
| 25 | `cheat-detections` 查询列、`analyzed_at desc`、`limit(10000)`、digest 映射 22 字段 | `src/web-server.js:2191-2238` | ✅ |
| 26 | `rejection-stats` 无分页全量、失败状态过滤、分类顺序/长度<30 | `src/web-server.js:2241-2252`、`ExperimentDataService.js:1358-1425` | ✅ |
| 27 | `/stats` 并行 getTrades/getSignals、direction/tradeType 恒 0、signals 计数 | `src/web-server.js:2322-2333`、`ExperimentDataService.js:351-406` | ✅（OQ-13 已记录） |
| 28 | `portfolio` `42P01` 空成功、失败 200 透传 | `src/web-server.js:2336-2348`、`ExperimentDataService.js:544-585` | ✅ |
| 29 | `tokens/metadata` 空数组 200、`getTokenMetadataByAddresses` 吞错返回 [] | `src/web-server.js:2386-2398`、`ExperimentDataService.js:949-988` | ⚠ 错误方向见 B2 |
| 30 | `tokens/stats` `buyRate` 基于 bought/tokens、direction 恒 0、路由包 data | `src/web-server.js:2401-2412`、`ExperimentDataService.js:1302-1351` | ✅ |
| 31 | `refresh-prices` 成功/无票/无 tick/失败映射；单条非数跳过不计 failed | `src/web-server.js:2439-2461`、`price-refresh-service.js:23-126` | ✅ |
| 32 | judge POST/DELETE/GET 三端点及 PGRST116 data:null | `src/web-server.js:2503-2592` | ✅ |
| 33 | `/api/ticks` 必填 token、price_outlier=false、price_usd non-null、withinSeconds、分页 | `src/web-server.js:2792-2850` | ✅ |
| 34 | famous/smartmoney/arb-bot roster 路径、mtime/10min 缓存、缺文件/失败 fail-open | `src/web-server.js:2858-3002` | ✅ |
| 35 | `POST /api/tokens/profiles` 去重/trim/slice(2000)、200/批并发 8、失败吞错 | `src/web-server.js:3009-3030`、`ExperimentDataService.js:1153-1179` | ✅ |
| 36 | holder/price series 过滤、排序、降采样、MAX_ROWS 护栏 | `src/web-server.js:3036-3138`、`holder-series.js:37-96`、`price-series.js:28-59` | ✅（护栏顺序措辞见 N4） |
| 37 | `token-ticks/info`、`/api/wallets/:address`、`analyze-position`、`trader/:address/trades` | `src/web-server.js:3142-3294` | ✅（并发描述见 N5） |
| 38 | kline 时间范围优先级、`TickKlineService.getKline` OHLC/volume、空 token 返回形状 | `src/web-server.js:3299-3417`、`tick-kline-service.js:36-100` | ✅ |
| 39 | AVE 代理输入校验/顶层响应包装（抽查 platform/tokens、swap、token/detail、wallet/query） | `src/web-server.js:3422-3974` | ✅ 校验/包装；客户端内部见 B7 |
| 40 | events list/purge、model-metrics 分页、api-status 缓存/provider | `src/web-server.js:406-540`、`api-status-service.js:26-296` | ✅（provider 清单/静态字段见 B8/N9） |
| 41 | `live-wallets` live 列表去重、跳过 executorId、source eoa/baw、不返回私钥 | `src/web-server.js:609-634` | ✅ |
| 42 | Strategy library routes 9 端点及注册顺序；validatePack/validateLegs/validateExperimentPointTypes 规则 | `strategy-library.routes.js:34-207`、`StrategyLibraryService.js:38-320,358-479` | ✅ |
| 43 | Case collection 服务常量/校验/列表 keyset/同步链/租约/水位/标签/派生查询 | `CaseCollectionService.js:32-142,183-319,330-436,444-616,623-841` | ✅（平台异常文案漏 `（addr）` 见 N/B 备注） |
| 44 | PositionAnalysisService 新旧源/getAnalyses/getAnalysis/getTokenProfileByAddresses | `PositionAnalysisService.js:47-93,119-317,470-595` | ✅（summary 字段见 N12） |
| 45 | ExperimentFactory create/save/load/updateStatus/list/listPage/delete/getStats/updateConfig | `ExperimentFactory.js:27-53,60-77,84-123,125-174,181-292,343-411` | ✅（create save 见 B1） |
| 46 | ExperimentHourlyStatsService 纯函数/查询红线/缓存/404/窗口 clamp | `ExperimentHourlyStatsService.js:66-240,258-381,384-473` | ✅ |
| 47 | WalletAnalysisDataService 路线与标签/同步/画像列表 | `src/web-server.js:1526-1667`、`WalletAnalysisDataService.js:29-59,99-224,376-558,563-770,775-919` | ✅（细节偏差见 N10） |
| 48 | 32 模板逐文件存在；静态目录实际文件计数 | `git ls-tree 093732b3 src/web/templates src/web/static` | ⚠ 静态计数见 N1 |
| 49 | 204 路由矩阵计数与逐条匹配（W1–W8/U/D/X） | `route-matrix.json`（204 条）对比规范 §1.3 表 | ✅ 204/204 覆盖；两条 `USE /api` 以 (manual)/(hourly) 区分 |
| 50 | 相关测试文件存在性与 test-matrix `richer-web` 6 项 | `test/_test_*.cjs`（30 个引用文件全存在）；`test-matrix.json` 6 项 | ✅ |

---

## 5. 路由分类 / active-surface 核对结果

### 5.1 计数与成员

| 类别 | 规范/active-surface | QA 核对 | 说明 |
|---|---:|---|---|
| W1 核心 | 5 | ✅ 5 | `USE /static`、`/`、`/health`、`/api`、`/api/supabase-config` |
| W2 实验管理与数据 | 43 | ✅ 43 | 10 页面 + 33 API |
| W3 策略库 | 11 | ✅ 11 | 1 页面 + 1 挂载 + 9 路由 |
| W4 Case 集合 | 20 | ✅ 20 | 1 页面 + 1 挂载 + 18 路由 |
| W5 钱包/执行器/手工/持有者/交易者 | 29 | ✅ 29 | 4 页面 + 2 挂载 + 23 路由 |
| W6 图表与代币全局读 | 13 | ✅ 13 | 2 页面 + 11 路由（`gmgn-wallet-profiles` 在 U，不计入） |
| W7 监控与运维 | 12 | ✅ 12 | 4 页面 + 2 挂载 + 6 路由 |
| W8 AVE 工具族 | 30 | ✅ 30 | 4 页面 + 26 路由 |
| **现役合计** | **163** | ✅ 163 | 163 + 7 + 1 + 33 = 204 |
| U | 7 | ✅ 7 | 叙事/GMGN 邻接（见 §11.1） |
| D | 1 | ✅ 1 | `/api/experiment/:id/metrics`（`getRuntimeMetrics` 未定义，`web-server.js:2309`） |
| X | 33 | ✅ 33 | 叙事 13 + 新闻 7 + 页面 5 + Twitter 6 + 挂载 2 |

- 所有 204 条在规范 §1.3 均有归属与证据行号；逐条比对 `route-matrix.json` 无漏、无重复分类、无误把 X 路由放进 W1–W8（`gmgn-wallet-profiles` 仅在 U，未计入 W6 的 13 条；`/token-detail` 仅在 U）。
- 停用边界：X 路由统一不注册→404 兜底（§1.4），但 X 的 404 语义变更仍需 OQ-1 裁定并登记 DIV；U 路由的 `token-detail`「保留页面但降级」建议与其它叙事 U 路由的 404 建议不一致，需 Lead 裁定（OQ-2）。
- Gate 0 排除服务边界总体隔离（§11.3 列出 11 个投影点），但有三处边界不一致/未闭环：`gang`（B6）、W7 provider 清单（B8）、W8 AVE 客户端缺口（B7）；另 `gmgn-wallet-profiles` 属 U 而 `/api/rosters/arb-bot-wallets` 读取同一表被列为 W6 现役，分类逻辑需在 OQ-3 中显式解释。
- `active-surface.md` 未提交 Web 行与规范 §13 切片表**数量和依赖一致**（163 现役、U7/D1/X33）；仅存在 W6 行把 `gmgn-wallet-profiles`(U) 写入 W6 覆盖描述（但 W6 路由数 13 不含它）的展示歧义，以及 `validateBurstCooldown` 为 `validateBurstCooldownSection` 的简写。X 404 在 active-surface 中写成既定事实，而规范 OQ-1 仍为待裁定，建议统一状态口径。

---

## 6. OQ-1..20 审核

| OQ | 是否有默认 | QA 意见 |
|---|---|---|
| OQ-1 | 有 | X 统一 404 + DIV 可接受；与 active-surface 状态统一；需 Lead 确认并登记 DIV-M6-001 |
| OQ-2 | 部分 | 页面保留/其余 404 有推荐；`narrativeRetry` 校验保留 vs 删除无单一默认，需 Lead 在 W2 开工前钉死（建议保留校验、只做纯校验不执行叙事） |
| OQ-3 | 有 | 推荐保留只读；需明确 `gmgn_wallet_profiles` 只读与 `arb-bot-wallets` 同类处理，禁止调用 GMGN API |
| OQ-4 | 有 | D 路由 404（或 501）默认；登记 divergence，不猜实现 |
| OQ-5 | 有（需选一） | `trader-trades.js` 新口径 vs 内联旧口径必须 Lead 选一；未定前 W6 不可实现唯一 fixture；若选新口径必须登记 divergence 并同步 `_test_trader_trades` 映射 |
| OQ-6 | 有 | 按现状复刻 `select('id,name')` 吞错 + 回落 substring 8 位；若修列需 Lead 裁定并登记响应变化 |
| OQ-7 | 有 | 保持单实例 + per-process 串行；CLI `case-sync` 作为 182 正式通道，明确 182 不起 web |
| OQ-8 | 有 | 严格契约含 status + Content-Type + CORS/Cookie/静态头 + body；不含 ETag 具体值/X-Powered-By；可由 QA/Lead 接受 |
| OQ-9 | **默认不可接受** | 见 B5：必须以红线 ① 为先，先 fail-closed 禁止破坏性端点，待用户逐项裁定 |
| OQ-10 | **无单一默认** | 见 B6：先由 Lead 钉死 gang 创建路由拒绝或保留（并登记与 Gate 0 关系）；W4/W7 gang 历史只读规则同步 |
| OQ-11 | 有 | 推荐修复为只改 name/description、不写 `config=null`；如要严格逐位对拍则需显式 DIV，需 Lead 决定 |
| OQ-12 | 有 | Web 不做引擎启停/任务控制；`PUT /status` 仅 DB 行；与 M5 手工队列/锁边界一致 |
| OQ-13 | 有 | 复刻 `Trade` 无 `direction/tradeType` 导致恒 0，并记录 quirk；修复需另案 |
| OQ-14 | 有 | 保留 early-trader 只读历史端点；不执行 legacy preBuy，字段缺失按空统计 |
| OQ-15 | 有 | 建议在 `richer-strategy` 冻结 PreBuy/GMGN 因子键只读快照（从 JS 录制 fixture），仅用于校验；需 Lead 确认，W3 验收依赖此 fixture |
| OQ-16 | 有 | 缺 `ENCRYPTION_KEY` 时加密/解密 fail-fast（M5 安全契约，与 JS 临时 key 差异登记 DIV）；部署 env 必须提供固定 key |
| OQ-17 | **不精确** | 见 B8：必须列最终保留 provider id 清单及 `checkedAt`/配置读取；否则 W7 验收不可唯一 |
| OQ-18 | **缺契约** | 见 B7：W8 需 AVE 客户端子 spec/fixture 或明确移出首期范围 |
| OQ-19 | 有 | 仓库无微信/登录代码；按「无微信登录 + 可选 API_TOKEN」实现；测试阶段默认 `API_TOKEN` 未设，符合用户「绕过登录」指令；需用户确认无仓库外网关 |
| OQ-20 | 有 | 默认 3000 + 确定性读 `<repo_root>/config/.env`（当前值 3010）+ 启动日志打印实际端口 + 测试注入 env；符合本地部署边界 |

**与全局指令核对**：  
- 「测试阶段绕过微信登录」：✅ OQ-19 默认不实现微信 OAuth/登录；API_TOKEN 仅可选，测试 fixture 以未设状态为主，无冲突。  
- 「本地不跑重 DB/重查询」：✅ §2.3/§12.3 明确本地单实例、禁止 182 web、fixture 零 DB；⚠ W8 `wallet-analysis` 后台任务本身是重任务（§10.1 已注明），验收不得在本地直连重 DB 真跑，建议写入验收限制。  
- 「前端 JS/HTML 不改」：✅ §3.3/§3.4 要求模板/静态字节级保持，?v= 与加载顺序原样；与全局指令一致。  
- 「不加随意兜底」：§0.9 原则正确，但 B2/B1 涉及 JS 自身的吞错/返回码 quirk，必须按实际方向写入而非 Rust 自造兜底。

---

## 7. 可执行性、测试与 fixture 结论

1. **W1 可执行性：基本通过**。中间件顺序、鉴权、静态/模板、404/500、端口/env/service-key 红线、`/` `/health` `/api` `/api/supabase-config` 均有源码证据；需补一个正式的 W1 fixture 样例与录制脚本入口（N11），并把静态文件计数/路由计数修正（N1–N3）。
2. **W2 可执行性：暂不通过**（B1–B4 为事实错误；B5/B6 为红线/范围裁定；N6/N7/N12/N15 为补充口径）。W2 有最多写路径（创建、更新、标注、刷新、删除），必须先按上述修正后再进入开发。
3. **W3/W4/W5 可执行性：主体清晰**。W3 依赖 OQ-15 键集 fixture；W4 同步链/租约/水位/对账语义完整；W5 的执行器/手工/`live-wallets` 与 M5 权威契约一致，`analyze-position` 与 M3 TPA 边界明确；需补 W4 平台异常文案完整后缀（`（addr）`）与少量 N 项。
4. **W6 可执行性：受 OQ-5 阻断一项**（`trader/:address/trades` 契约二选一）；其余 `/api/ticks`、holder/price series、rosters、buy-point-sets、token-profiles、token-ticks info 的纯函数与响应形状清晰，fixture 需求已列。
5. **W7 可执行性：受 OQ-17 阻断 provider 清单**；events 去叙事 enrich、model-metrics、hourly-stats HR1/HR2、缓存/错误 404 已有清晰契约。
6. **W8 可执行性：不通过（条件阻断）**（B7/OQ-18）：AVE 客户端内部 HTTP 契约与 fixtures 缺失；建议 W8 后置或先补子 spec。
7. **测试隔离/注入面**：`WebAppState`（Clock/Env/WebDb/StrategyRegistry/TpaAnalyzer/AveClient/HttpFetch/WebFs/Logger/TaskScheduler）和零 DB 原则正确；但 `WebDb`/`TaskScheduler` 仅有概念占位，建议 W1 补最小 trait 签名与 fake 构造约定。现有 JS 测试映射及 30 个关联测试文件核对齐全；真实 DOM 冒烟的运行入口与必过子集需在 W1 落地命令中明确。
8. **Fixture 方案**：`rust/fixtures/web/<slice>/`、`id/input/expect/$jsUndefined`、fake DB 状态+调用日志的方向可用；需补具体样例、缺失/null/undefined 编码示例、错误响应头录制（401 send 的 Content-Type、Set-Cookie 属性顺序、静态头）以及时钟冻结约定。

---

## 8. 最终结论

**PASS：否。结论：NEEDS-FIX。**

- 先修 **B1–B4**（W2 契约事实错误）与 **B5–B6**（红线/停用边界默认值），再由 Lead/用户关闭 **B7–B8**（W7 provider 清单、W8 AVE 子 spec/范围裁定）。
- 修完后建议 rv2 重新提交 QA 预审；W1 可在不影响上述裁定的前提下先行实现，但 W1 的静态/路由计数（N1–N3）与 fixture 样例（N11）需同步补齐。
