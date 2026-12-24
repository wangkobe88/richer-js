# QA 预审报告 · M6 Web 后端核心规格（rv1）

- **审阅对象**：`docs/rust-migration/specs/richer-web/web-server-core.md`（rv1，1370 行）
- **同时核对**：`docs/rust-migration/active-surface.md` 未提交 Web 切片更新、`route-matrix.json`（204 条）、`README.md` M0/Gate 0 范围、`test-matrix.json`、`scripts/rust-parity/extract-matrix.cjs` 产物、`src/web-server.js`、`src/web/routes/*`、`src/web/services/*`、`src/trading-engine/{factories,entities}/*`、相关 `test/_test_*.cjs`、`scripts/tmp-signals-*.cjs`、`docs/live-acceptance-runbook.md`
- **基线**：commit `093732b3`（`HEAD` 为 `51c1c5e4`；JS 源码均以 `git show 093732b3:<path>` 核对，未读取工作区未跟踪/未物化文件）
- **核对方式**：只读静态核对；**未编译、未运行测试、未连接 Supabase、未做重查询**
- **结论（首轮 rv1）**：**NEEDS-FIX**（存在事实性契约错误、红线相关默认值问题和两处切片不可执行缺口，需先修订规格并完成 Lead/用户裁定）
- **复验 2 结论（commit `2ff15d4f`，web-server-core rv2 + ave-api-client rv1）**：**FAIL / NEEDS-FIX**——B1–B8 已闭合，但新发现 **B9（N6 残留旧段与修正段自相矛盾）**、**B10（W1 fixture 样例时间戳错误）**、**B11（DOM 冒烟脚本分类/验收要求与源码事实不符，N11 未闭合）**，详见文末「复验 2」。
- **复验 3 结论（commit `a66ffb89`，web-server-core sha `50aab9aa…`）**：**PASS**——B9–B11 全部闭合（N6/N11 闭合），DIV-M6-002..006 已登记且 `divergence.json` JSON 合法；无新阻断项，遗留非阻塞收尾 N28–N32 见文末「复验 3」。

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

**PASS：否。结论：NEEDS-FIX（首轮 rv1 结论；复验 2 亦为 NEEDS-FIX；最新复验 3（a66ffb89）为 PASS，见文末「复验 3」）。**

- 先修 **B1–B4**（W2 契约事实错误）与 **B5–B6**（红线/停用边界默认值），再由 Lead/用户关闭 **B7–B8**（W7 provider 清单、W8 AVE 子 spec/范围裁定）。
- 修完后建议 rv2 重新提交 QA 预审；W1 可在不影响上述裁定的前提下先行实现，但 W1 的静态/路由计数（N1–N3）与 fixture 样例（N11）需同步补齐。

---

## 复验 2（commit `2ff15d4f`：web-server-core rv2 + ave-api-client rv1）

### R2.0 核对范围与结论

- **对象**：`2ff15d4f` 的 `web-server-core.md` rv2（1596 行，sha256 `3cd8e917…`）、新增 `ave-api-client.md` rv1（386 行，sha256 `de8942c1…`）、`active-surface.md` 更新、`divergence.json`（DIV-M6-001）。
- **方式**：只读静态核对；JS 证据仍以 `git show 093732b3:<path>` 读取；`git show 2ff15d4f:...` 核对规格/台账；**未编译、未运行测试、未连 DB/网络**。
- **总结论**：**FAIL（NEEDS-FIX）**。
  - **B1–B8：全部闭合**（逐项见 R2.1；B5 的 14 表探针、错误码、零删与用户红线符合 Lead 裁定，DIV-M6-001 已登记且 `divergence.json` JSON 合法）。
  - **N1–N18：16 项闭合；N6、N11 未完全闭合**——N6 被 rv2 新增了旧段残留并自相矛盾（新 B9）；N11 的样例时间戳错误（新 B10）且 DOM 冒烟分类/验收要求与脚本源码不符（新 B11）。
  - **OQ-1..20**：rv2 §14 表已全部给出单一默认或 Lead 裁定，文本上闭合；仅剩 DIV-M6-002~006 候选登记与两处措辞待收尾（N19–N21）。
  - **无新 owner/O-15 硬冲突**：M3 TPA/wallet-scorer、M2 ExperimentStats、M5 executors/manual/Telegram/Observation、M4 external 口径总体对齐；W7 §9.5 有一句 `richer-backtest（HR1）` 残留歧义（N19），O-15 的 `http`/M6 外网 adapter 措辞需 Lead 确认（N24）。

### R2.1 B1–B8 闭合核对

| 项 | 状态 | rv2 证据（含 JS 对照） | 复核结论 |
|---|---|---|---|
| **B1** | **已闭合** | rv2 §4.1 L672-673、§4.2.3 L736-743、§4.3 L900；JS `ExperimentFactory.js:27-53,84-123`、`Experiment.js:98-109,205-236` | 先 `fromConfig`→`validate`→忽略返回值 `save`；save 吞错仍 200；trading_mode/experiment_name 的 `.charAt` TypeError、缺 trading_mode 双错误文案、save 成功后 `started_at:null`→epoch 均与 JS 逐条一致。闭合。 |
| **B2** | **已闭合** | rv2 §4.2.20 L832、§4.3 L901；JS `web-server.js:2386-2398`、`ExperimentDataService.js:949-988` | DB 错被 service 吞→`[]`，路由 200 `{success:true,data:[]}`；空/非数组同响应且零 DB；路由 catch 500 仅路由层异常。闭合。 |
| **B3** | **已闭合** | rv2 §1.1 L77、§4.1 L682、§4.2.12 L802、§4.2.16/§4.2.21、§4.3 L902；JS `Trade.js:108-132,349-378` | `fromDatabaseFormat` 19 键映射、丢弃 `error_message/tx_hash/gas_used/gas_price`；DB 读取路径 `toJSON` 四键省略（非 null），`status/direction` 别名在场；fixture `json_absent_keys` 反证已列。闭合。 |
| **B4** | **已闭合** | rv2 §4.2.25 L855-861、§4.3 L903；JS `web-server.js:2047-2066` | `uniqueParticipants` 仅首次命中信号值、后续不更新；blacklisted/whitelisted 取最大；无 `preBuyCheckFactors` 跳过；`hasBlacklist` 过滤与列表形状精确。闭合。 |
| **B5** | **已闭合（附 N21 运行前置）** | rv2 §0-11、§4.2.7 L756-781、§4.2.11 L792-799、§14 OQ-9、§14.3 L1527；`divergence.json` DIV-M6-001 | 14 表固定顺序 count-head 探针、任一 DB 错 500 零 DELETE、命中/running→409 零 DELETE、仅空且非 running 才 delete 200；clear-all 任一有数据/running 整体 409、空才逐个删、删除失败中止 500 不虚增 cleared；`DIV-M6-001` 内容与 §4.2.7/§4.2.11 一致、`status=accepted-lead (safety…)`、JSON 解析通过、无重复 ID。与用户红线①及 Lead 裁定一致。注意 N21 的探针表存在性/列名需在现库确认。 |
| **B6** | **已闭合** | rv2 §0-12、§1.2.1 L105-113、§4.2.3 L694-743、§11.3 L1406、OQ-10；JS `web-server.js:692-696,814-849` | `resolvedPlatform==='gang'`→400 fail-fast（先于 DB/策略/CryptoUtils/validate/save）；删 BAW 第四源、`gangWs` 输入忽略/不校验不写；liveSectionName 仅 flap/fourmeme；W4 `CASE_PLATFORMS`/W7 `PLATFORMS`/live-wallets `'baw'` 仅历史只读；单一默认已明确。附 N22 措辞。 |
| **B7** | **已闭合（附 N26 方法计数/ N24 依赖措辞）** | rv2 §10.2 L1333、§10.3 L1364；新增 `ave-api-client.md` rv1 全文（§2 BaseAveAPI 错误分类、§3 Token、§4 Tx、§5 Kline、§6 Wallet、§7 路由/getEarlyTraders、§8 Rust/fixture、§9 确定性/偏离） | 逐一抽查 `src/core/ave-api/*` 与 `WalletAnalysisDataService.js:230-374`：headers/超时/错误三段映射、`result.error`→400、platform tokens 44 键+额外键复制、detail token/pairs 映射、prices POST、top holders 双响应形状、contract risk 62 键、search 42 键、tx swap 23/liq 16/address 13 键、kline/latest、wallet pnl/info/tokens/smart、wallet/query 并行、getEarlyTraders 平台判定与 10 页链均与 JS 相符；畸形响应 TypeError 不逐字已登记候选 DIV-M6-005；fixture schema/清单完整。闭合。 |
| **B8** | **已闭合（附 N23 测试后续更新）** | rv2 §9.4 L1271-1295、§9.5、OQ-17 L1518；JS `api-status-service.js:26-296` | 唯一 4 provider 顺序 `[apidance, ave, gmgn, ankr]`（动态 2 + 静态 2）；排除 siliconflow/typesafe/glm-news/news-watch/justoneapi；不读叙事配置；静态 `checkedAt:null`；ANKR URL 非法 fail-loud 500；locale en-US、缓存 fresh/cachedAt、apidance 阈值与 92651→`92,651 次` 等与 JS 一致；fixture 清单明确。闭合；`_test_api_status_service` 用例裁剪在 spec 中声明为后续小任务（不阻塞规格）。 |

**B5/B6 相关新增事实核查**：
- `DIV-M6-001` 探针表 1–4/6–11/13–14 可在基线 SQL 中找到对应表/列（`docs/database.sql:70-75,87-106,173-188,201-215,319-339`；`migrations/create_narrative_analysis_rounds.sql:16-18`；`migrations/create_cheat_detection.sql:19-33`；`scripts/sql/create-token-position-analyses.sql:18-20`；`migrate-experiment-cascade-delete.sql:49-108`）；`token_monitoring_pool`/`manual_trade_requests` 无仓库 DDL（见 N21）。
- `divergence.json` 的 `DIV-M6-001` 与 §4.2.7/§4.2.11 一致；JSON 合法（23 entries，无重复 id），但整文件由 1 空格缩进改为 2 空格并新增根键 `"updatedAt": null`（N20）。

### R2.2 N1–N18 闭合核对

| 项 | 状态 | 核对依据 |
|---|---|---|
| N1 | ✅ 已闭合 | rv2 §1.1 L79 与 §3.3 L483-487：静态 43 文件 = 11 PNG + 3 CSS + 26 JS + 2 news JS + 1 news CSS；叙事 JS 明确 3 个。 |
| N2 | ✅ 已闭合（计数口径见 N25） | rv2 §1.1 L50 改为 104 非 USE API（146=9 USE+33 页面+104 API）；`route-matrix` 实测一致；注意 `/api-status` 页面被计入 104 `/api` 前缀。 |
| N3 | ✅ 已闭合 | rv2 §0-7 L35、§2.1 L397、§3.8、§7.2 L1090、§1.1 L75 等已改 `:160`/`:65`/`:70`/129 行/`:10`；抽查与基线一致。 |
| N4 | ✅ 已闭合（fixture 措辞见 N25） | rv2 §3.7 L563、§8.2 L1150 明确「push→offset→break→>MAX_ROWS 400」；与 JS `web-server.js:3064-3065,3118-3119` 一致；§3.9 边界样例 ② 文字需修（N25）。 |
| N5 | ✅ 已闭合 | rv2 §3.7 L564（`Promise.all` 全批并发、无上限）与 §8.6 L1211（同）；与 JS `web-server.js:3241-3251` 一致。 |
| N6 | ❌ **未完全闭合（B9）** | rv2 §7.4 L1115-1117 已写「scoreProfile 先于 DB 合并」，但 **L1118-1121 仍保留旧的重复步骤**（「补 DB … → scoreProfile…」且 `now=Date.now()`），与新步骤直接矛盾；JS `PositionAnalysisService.js:625-640` 确认新顺序。 |
| N7 | ✅ 已闭合 | rv2 §4.2.3 L706/728-735、§4.3 L906；truthy/`!== undefined`/`Number.isFinite` 分支与 JS `web-server.js:750-753,1065-1101` 一致。 |
| N8 | ✅ 已闭合 | rv2 §4.2.25 L852/857/860 明确三处分页与 wallets count error 未检查、`hasMore` 判定；与 JS `web-server.js:1865-1966,2028-2097` 一致。 |
| N9 | ✅ 已闭合 | rv2 §9.4 L1283/1286-1289 写死 en-US locale、静态 `checkedAt:null`、ANKR URL fail-loud；与 JS `api-status-service.js:228-253,292` 一致。 |
| N10 | ✅ 已闭合 | rv2 §10.1 L1315-1325 补 progress 2、`blockchain=tokens[0].chain`、sync 不检错/0 行也计数、`_generateStats` 空 byDominantCategory；与 `WalletAnalysisDataService.js:376-505,514-558,680-770,949-965` 一致。 |
| N11 | ❌ **未完全闭合（B10/B11）** | fixture schema/样例/录制器入口已补（L592-637），但样例 clock 与 expect timestamp 差 1h20m（B10），且 DOM 冒烟脚本分类与零 DB/HTTP 描述与脚本源码不符（B11）；边界用例 ② 文字有误（N25）。 |
| N12 | ✅ 已闭合（小措辞 N23） | rv2 §4.2.26 L866-879 补齐 summary/categories/coreMetrics/verdictCondition/asOfMs != null/三分支字段集/新源失败回落；与 `PositionAnalysisService.js:47-93,119-242,470-595` 一致。 |
| N13 | ✅ 已闭合 | rv2 §1.1 L59、§11.3 L1407-1410 明确顶层 3 叙事 import 不得出现在 `richer-web`，列排除方法（updateTokenCorpus/backfillNarrativeMaterialId/getExperimentNarratives/getExperimentNarrativeRounds）与保留方法。 |
| N14 | ✅ 已闭合（措辞 N22） | rv2 §1.2.1 L105-113、§6.2 L1018、§7.3 L1106、§9.3 L1264 统一 gang 历史只读口径。 |
| N15 | ✅ 已闭合 | rv2 §4.2.22 L839：PUT tokens/:address 0 行仍 200 `{success:true}`、fixture 必录；与 `ExperimentDataService.js:705-720` 一致。 |
| N16 | ✅ 已闭合 | rv2 §3.1 L451（CORS 不命中 OPTIONS 仍 204/仅命中 ACAO/ACAC、Vary）、§3.2 L471-473（`queryToken &&`、401 text/html）、§3.9 L585-586 fixture；与 JS `web-server.js:70-73,111-145` 一致。 |
| N17 | ✅ 已闭合 | rv2 §4.2.18 L822 写清 null→epoch 0 排最后、undefined→Invalid Date 视作相等、稳定排序；与 JS `ExperimentDataService.js:1278` 行为一致。 |
| N18 | ✅ 已闭合 | rv2 §6.2 L1018（`token_create 行 platform 异常: ${platform}（${addr}）`）、§4.2.3 L720（actFrontGate 含空串/0/false 拒）、§4.2.22 L839（PUT 0 行）；与 JS 逐字一致。 |

### R2.3 新 Blocking 问题

#### B9. `§7.4 analyzeWallet` 新旧两套步骤同时保留，直接自相矛盾（N6 未闭合）

- **规范位置**：`web-server-core.md` rv2 L1115-1121（§7.4）
- **矛盾**：
  - 新段 L1116：「先 `scoreProfile(merged)` → 之后才查 DB `wallets` 合并 tags/category → 最后 `classifyHolderDetail(mergedProfile)`」；
  - 紧随其后的旧段 L1118-1121：「lazy require… `now=Date.now()`… 补 DB `wallets`… 写回… `scoreProfile(merged)`；`classifyHolderDetail(merged)`」，把 DB 合并放回 `scoreProfile` 之前且用 `Date.now()`。
- **JS 证据**：`PositionAnalysisService.js:625-640` 先 `scoreProfile(merged)`（:626），再查 `wallets` 并仅在 null 时合并（:629-635），最后 `classifyHolderDetail(mergedProfile)`（:639）。
- **影响**：实现者按 L1118-1121 会调错顺序、且违反 Clock 注入；N6 闭合映射所称「§7.4 已修」不实。
- **修复**：删除 L1118-1121（旧重复段），确保 §7.4 只保留 L1114-1117 的单一顺序，并在 §15.1 将 N6 标为「需清理旧段后闭合」。

#### B10. W1 fixture 样例 `clock.now_ms` 与期望 `/health` timestamp 不一致

- **规范位置**：`web-server-core.md` rv2 L594-630（§3.9 完整样例）
- **事实**：`1798161600000` 对应 `2026-12-25T01:20:00.000Z`，而同一 case 期望 `"timestamp": "2026-12-25T00:00:00.000Z"`（正确 epoch 为 `1798156800000`）。JSON 本身可解析（2 cases），但样例若直接作 W1 fixture 必报 `/health` timestamp diff。
- **修复**：两处 `clock.now_ms` 改为 `1798156800000`（或保留 `1798161600000` 并把 expect 改为 `2026-12-25T01:20:00.000Z`）；边界 fixture `series_guard_order.json` 案例②「`total=500001`、第二页 1 行→先 break」也需改为「第 101 页/尾页 1 行（累计 500001 行）」或改成自洽数值（N25）。

#### B11. N11 DOM 冒烟脚本分类/验收要求与脚本源码事实不符

- **规范位置**：`web-server-core.md` rv2 §3.9 L635-637、§12.1 L1438、§12.3 L1455
- **规范原文**：
  - L636 把 `tmp-signals-trade-focus-smoke.cjs`、`tmp-signals-window-ticks-smoke.cjs` 与 five-layer/sell-gate 一起列为「纯 eval 类（读静态 JS 直接运行、零 HTTP）」；
  - L637 写「上述 6 个 DOM 冒烟（其中 5 个 eval 类必过；famous realdom…）」；
  - L1438 把 6 个脚本全部写成「零 DB、Node 内 stub DOM」。
- **脚本源码事实**（`git show 093732b3:scripts/...`）：
  - `tmp-signals-five-layer-smoke.cjs:1-3,9`、`tmp-signals-sell-gate-smoke.cjs:2-3,14`：stub DOM 直接 eval，零 DB 零网络（确为 eval 类）；
  - `tmp-signals-trade-focus-smoke.cjs:2,6-8,29,43`：Chrome headless + CDP，**前置=本地 web 实例已在跑**，通过 `BASE=http://localhost:3010` 真实 `fetch` API（默认实验 a890427c）；
  - `tmp-signals-window-ticks-smoke.cjs:2,7-8,22,36`：同上，Chrome headless + 本地 web 实例 + 真 API GET；
  - `tmp-signals-leg-lookup-realdom.cjs:2,5-6,14`：同上，前置本地 web 实例与 `<expId> <tokenAddress>`；
  - `tmp-famous-group-tooltip-realdom.cjs:4,28,94,142`：Chrome headless 但自带仅模板//static 的本地 http server、`/api/*` 页面内 fetch 桩，零 DB。
- **影响**：把依赖本地 web/DB 的 3 个浏览器脚本列为 W1 零 HTTP/零 DB 验收项，与脚本实际前置条件冲突；「5 个 eval 类」无依据（实际 2 个 eval、1 个自包含 stubbed Chrome、3 个需本地 web/DB 的 Chrome 脚本）；W1 验收无法按文执行，且可能误导在 Rust W1 未起本地服务/无 DB fixture 时要求这些脚本通过。
- **修复**：按脚本真实前置重分类并写明命令：
  - eval/stub（零 DB 零网络，W1 必过）：`five-layer-smoke`、`sell-gate-smoke`；
  - 自包含 Chrome+stub API（零 DB，需 Chrome）：`famous-group-tooltip-realdom`（指向 Rust 静态/模板的转发步骤仅适用于此类）；
  - 依赖本地 web+真实数据（不是零 DB；只在具备本地 web/数据的独立验收环境跑，不作为 W1 零 DB 必过项）：`trade-focus-smoke`、`window-ticks-smoke`、`leg-lookup-realdom`；W1 必过子集改为 2 个 eval + 1 个 famous realdom（有 Chrome 时）+ 4 个静态资产单测，并注明其余 3 个的本地 web 前置。

### R2.4 其他新非阻塞问题

| 编号 | 位置 | 问题 | 建议 |
|---|---|---|---|
| **N19** | rv2 §9.5 L1300 vs §13 L1474 / §14.2 L1547 / `active-surface` W7 | §9.5 仍写「依赖 `richer-backtest`（HR1）或直接放 `richer-web`」，与 §13/§14.2「HR1/HR2 实现归 `richer-web`、无 backtest 反向依赖」及 active-surface 不一致 | 删除「依赖 richer-backtest（HR1）或」的残句，统一 `richer-web::services::hourly_stats`（backtest spec 只作契约） |
| **N20** | §14.3 L1525-1532；`divergence.json` | Lead 已裁的 OQ-10（gang 400）与 OQ-17（api-status 9→4）仍标为 DIV-M6-003/006「候选待 Lead 登记」，`divergence.json` 仅登记 DIV-M6-001；另 whole-file 重排（168+/160-）并加 `updatedAt:null` | 至少把 Lead 已裁的 DIV-M6-003/006 补登记（其余 002/004/005 由 Lead 定）；避免全文件重排噪音（JSON 本身合法） |
| **N21** | §4.2.7 L760-780；§0.2 | 14 表探针中 `token_monitoring_pool`、`manual_trade_requests` 在基线仓库无 DDL（需现库确认存在且有 `experiment_id`；若缺失将按规则 42P01→500 使删除恒失败）；`token_narrative.experiment_id`/`narrative_analysis_tasks.triggered_by_experiment_id` 不在探针表（须确认属 global asset 非实验归属）；§0.2 错误信封未列 `blockingTables/blockingExperimentIds/cleared` | W2 开工前用现库 `information_schema` 核实探针表/列；在 §0.2 补新错误字段或注明例外；明确 14 表边界依据 |
| **N22** | §0-12 L40 vs §1.2.1 L110 | §0-12 写「Rust 不创建、不执行、不写入 gang 平台」，但 §1.2.1 允许 W4 `addToken`/同步为历史 gang `token_create` 写入 `case_collection_tokens`/`case_ticks` 副本 | 改为「不创建 gang 实验/交易/引擎配置；历史 gang 数据在 W4/W7 只读与 Case 副本复制除外」 |
| **N23** | §4.2.26 L867 | `_fetchSignalAnalyses` 的 catch 实际 `return []`（丢弃已收集行），规范写「返回已收集行/[]」 | 改为「catch 返回 `[]`（丢弃部分页），getAnalyses 回落旧源」 |
| **N24** | §13 L1482；ave-api-client §8.1 | M6 允许 `http` crate 及 M6 外网 `reqwest`/`hyper`/`tokio`；M5 r3 O-15 原文仅显式把 `axum`/`tower-http` 给 M6，`reqwest/hyper/tokio` 列在生产 adapter/support 层，`http` 未在批准清单中 | 与 M5/abstract r5/external r4 对齐：`http` 用 axum/tower-http re-export 或补 Lead O-15 批准说明 |
| **N25** | §3.9 L590；§12.3 L1455 | 边界 fixture ②「`total=500001`、第二页 1 行→先 break」不自洽（第二页 1 行只能到 5001 行；应为尾页第 101 页 1 行）；§1.1 L50 把 `/api-status` 页面计入 104 `/api` API 且称 33 页面 GET（总模板页 32 + `/` `/health` =34 页面 GET） | 修正样例为第 101 页 1 行或 total=5001；页面/API 计数口径加注 `/api-status` |
| **N26** | ave-api-client L7 / §7.1 | 头部称「17 个方法」，§7.1 的 17 行实际是 17 个路由调用、对 15 个不同客户端方法（platform/tokens 与 token/platform 共用 getPlatformTokens；wallet/query 共用 getWalletInfo/getWalletTokens） | 改为「17 条路由调用 / 15 个不同客户端方法」 |
| **N27** | `active-surface.md` W3/W7 | W3 仍写「legacy PreBuy/GMGN 键集 OQ-15」未标 CLOSED；W7 依赖列写 `richer-web`（HR1/HR2）作为自身依赖项 | 更新 OQ-15 状态；W7 依赖列改为 `richer-web（内部 HR1/HR2 模块）` 或移除自依赖写法 |

### R2.5 OQ 全闭合与 O-15/owner 边界复核

- **OQ 表**：`web-server-core.md` rv2 §14 L1502-1521 共 20 条，全部有单一最终口径或 Lead 已裁；重点项核对：
  - OQ-9（Lead 已裁）：409 fail-closed/14 表/零删/DIV-M6-001 与 spec §0-11、§4.2.7、§4.2.11 一致；
  - OQ-10（Lead 已裁）：gang 创建 400 fail-fast、无 BAW/gangWs、W4/W7 历史只读；一致（措辞 N22）；
  - OQ-17（Lead 已裁）：4 provider `[apidance,ave,gmgn,ankr]`、不读叙事配置；一致；
  - OQ-18（Lead 已裁）：新增 ave-api-client rv1；已覆盖 W8 客户端调用面（方法计数 N26）；
  - OQ-19 默认无微信登录/可选 API_TOKEN：与全局指令一致；OQ-20 默认 3000 + 根 `config/.env`（当前 3010）+ 日志打印端口：与部署边界一致；
  - 其余 OQ-1..8/11..16 均有单一默认（X/U/D 404、token-detail 页面降级、gmgn 只读、metrics 404、内联 trader-trades、holder name quirk、单实例/CLI case-sync、header 范围、PUT config=null 复刻、无 control-plane、恒 0、legacy early-trader 只读、PreBuy 82/GMGN 28 冻结键集、ENCRYPTION_KEY fail-fast）。
- **O-15 / owner**：M6 §13 L1484-1492 对 `TpaGateService`/`wallet-scorer`（M3）、`ExperimentStatsService`（M2）、`ExperimentHourlyStatsService`（ST-OQ-6，richer-web）、CaseSync、executors/manual/Telegram/Observation（M5）、external（M4）归属与依赖方向逐项对齐；唯一文字残留是 N19（W7 §9.5 的 backtest 依赖句）与 N24（`http`/M6 HTTP adapter 表述）；M5 r3/abstract r5/external r4 O-15 本体的 Decimal/U256/禁库口径未被 M6 改动或冲突。
- **JSON/台账**：`divergence.json` 可解析且无重复 ID，DIV-M6-001 内容/状态符合 Lead 批准；全文件重排与 `updatedAt:null` 为 N20 噪音；`web-server-core.md` 内嵌 W1 fixture JSON 可解析（2 cases）但语义时间戳错误（B10）。

### R2.6 复验 2 最终判定

**FAIL（NEEDS-FIX）**：B1–B8 全部闭合、OQ 文本闭合、DIV-M6-001 登记有效；但 **B9（N6 自相矛盾旧段）**、**B10（fixture 样例时间戳错误）**、**B11（DOM 冒烟脚本分类/验收要求与源码不符）** 必须修复后可过；N6/N11 在闭合映射中应改为「未完全闭合」。修正后建议以 rv3/补丁提交复验（B1–B8 无需重开，除 B5 的 14 表现库核实 N21 外）。

---

## 复验 3（commit `a66ffb89`：B9–B11 修复 + DIV-M6-002..006 登记）

### R3.0 核对范围与结论

- **对象**：`a66ffb89` 的 `web-server-core.md`（sha256 `50aab9aa3897dcffdb72b293280238420a34fd72e0e0a57aa527a169dfa34a1f`，1594 行）与 `divergence.json`（28 entries）；JS 证据仍按基线 `093732b3` 只读核对；未编译/未测试/未连 DB。
- **结论**：**PASS**（B9–B11 闭合，N6、N11 闭合；DIV-M6-002..006 已登记且 JSON 合法，无新阻断矛盾；N28–N32 为非阻塞收尾）。

### R3.1 B9–B11 闭合核对

| 项 | 状态 | 证据与核对 |
|---|---|---|
| **B9（N6）** | **已闭合** | rv3 `web-server-core.md:1115-1119` 仅保留单一 `analyzeWallet` 步骤：L1117 `now = Clock().now_ms()` + `_fetchAndBuildProfile`；L1118 先 `scoreProfile(merged)` → DB `wallets.select('category,tags')` 仅 null 补写 → 最后 `classifyHolderDetail(mergedProfile)`。原 L1118-1121 旧重复段（含 `now=Date.now()`、DB 合并先于 score）已从 diff 删除；与 `PositionAnalysisService.js:625-640` 一致。 |
| **B10** | **已闭合** | rv3 §3.9 样例两处 `clock.now_ms` 均为 `1798156800000`，`new Date(1798156800000).toISOString()` = `2026-12-25T00:00:00.000Z`，与 `/health` 期望 `timestamp` 一致；内嵌 JSON 解析有效（2 cases）。 |
| **B11（N11）** | **已闭合（附 N30 验收分层建议）** | rv3 §3.4 L530、§3.9 L635-639、§12.1 L1436 已按脚本源码重分类：five-layer/sell-gate = 零 DB 纯 eval/stub fetch；trade-focus/window-ticks/leg-lookup = 需本地 web 实例+真实 API+Chrome/测试数据；famous realdom = 自包含 Chrome+stub API（零 DB、自有静态 server）。与 `scripts/tmp-signals-*.cjs` 头部/`fetch` 实现一致；W1 必跑子集改为 2 个纯 eval 必过 + famous（有 Chrome 时）+ 3 个本地 web 脚本（有测试实验+Chrome 时，无条件显式跳过记录原因）。 |

- **B1–B8**：本轮未改动且上轮已全部闭合（B5 14 表探针/DIV-M6-001、B6 gang 单一默认、B7 ave-api-client、B8 4 provider 保持）。
- **N6/N11**：N6 旧段已删、仅留正确序，闭合；N11 样例时间戳与冒烟分类已修，闭合（残余验收分层措辞见 N30）。

### R3.2 `divergence.json` 登记核对

- 文件可解析（`node JSON.parse` 通过），共 **28 entries**，无重复 id，**无 `updatedAt` 键**（上一轮 N20 的 `updatedAt:null` 已移除）。
- `DIV-M6-001`~`DIV-M6-006` 全部存在且 `status` 均为 `accepted-lead`：
  - 001：14 表探针/409 零删除/仅空非 running 可删；与 §4.2.7/§4.2.11 一致。
  - 002：X 33 + 不迁 U 5 条→404、`/api/events` 去叙事 enrich、`/token-detail` 页面降级；与 OQ-1/OQ-2/§11.1 一致。
  - 003：`platform='gang'` 400 fail-fast、删除 BAW/`gangWs`、W4/W7/live-wallets 历史只读；与 OQ-10/§4.2.3/§1.2.1 一致。
  - 004：`/api/experiment/:id/metrics` 500→404；与 OQ-4/§11.2 一致。
  - 005：AVE 畸形响应 TypeError/JSON.parse 文案不逐字（仅保证 500 `{success:false,error}` 与正常形状）；与 `ave-api-client.md` §9/§14.3 一致。
  - 006：api-status providers 9→4（`[apidance, ave, gmgn, ankr]`）、不读叙事配置、checkedAt/locale；与 OQ-17/§9.4 一致；摘要明确「OQ-5 保持默认旧口径不复用此号」。
- 残留非阻塞：spec 正文多处仍写「候选/待 Lead 登记」（N28）、§14.3 DIV-M6-006 内容列仍保留 OQ-5 复用旧句（N29）；`divergence.json` 仍保留 2ff15d4f 引入的整文件 2 空格缩进（相对基线为装饰性 diff，N20 残余）。

### R3.3 新非阻塞项（复验 3）

| 编号 | 位置 | 问题 | 建议 |
|---|---|---|---|
| **N28** | rv3 `web-server-core.md` L8、L99-100、L108、L370、L701、L1216、L1245、L1382、L1386、L1404、L1472、L1475、L1500/L1503/L1504/L1509/L1516 及 §14.3 标题 L1521 | `DIV-M6-002..006` 已在 `divergence.json` 标 accepted-lead、§14.3 表行也改为 accepted-lead，但上述位置仍写「DIV-M6-00x 候选（待 Lead 登记）/其余候选待 Lead 登记」，状态口径矛盾 | 全局替换为「已登记 / accepted-lead」并更新 §14.3 标题为「DIV-M6-001..006 已批准登记」；同步 §8.6/§15.1 引用 |
| **N29** | rv3 §14.3 L1530；§8.6 L1216；OQ-5 L1504 | DIV-M6-006 状态列写「OQ-5 保持默认旧口径**不复用此号**」，但同行内容列仍写「OQ-5 若改裁新口径亦用此号（二选一使用）」，§8.6/OQ-5 仍说「若改裁登记 DIV-M6-006」；`divergence.json` 摘要采用「不复用」口径 | 统一为「DIV-M6-006 专用于 api-status；OQ-5 若改裁另立 DIV 号」并删旧句（或反向统一），保持三处+JSON 一致 |
| **N30** | rv3 §3.9 L639；§12.3 L1453 | 「W1 必跑子集」仍列 trade-focus/window-ticks/leg-lookup（需 W2/W6 的 `/api/experiment/*`、signals/ticks 等数据）；W1 单独实现时没有这些端点/测试实验，只能走「无数据显式跳过」分支，措辞上「必跑」与「可跳过」易混淆 | 明确这三脚本归「W2/W6 完成后（或对 JS 基线本地 web）必跑」；W1 验收必过项明确为 2 eval + famous（有 Chrome）+ 静态资产单测；若保留条件必过，写清「需已具备 W2/W6 端点的本地 Rust 实例」 |
| **N31** | rv3 文件头 L1-3；§15 L1560/L1564-1592 | 文件仍标 `rv2`，`§15` 只有 rv1→rv2 修订记录与 B1–B8/N1–N18 闭合映射；本轮 B9–B11 修复、N6/N11 闭合、DIV-M6-002..006 登记未入修订记录/闭合映射（N6、N11 行仍只写 rv2 位置） | 增加 rv3/a66ffb89 修订记录，并把 B9–B11、N6/N11、DIV-002..006 登记写入闭合映射 |
| **N32** | 全报告遗留项 | 之前非阻塞项仍存：N19（§9.5 L1300 残留「依赖 richer-backtest（HR1）或直接放 richer-web」）、N21（`token_monitoring_pool`/`manual_trade_requests` 探针表需现库 schema 确认）、N22（§0-12「不写入 gang」与 W4 历史副本写入措辞）、N23（`_fetchSignalAnalyses` catch 返回 `[]` 而非「已收集行」）、N24（M6 `http`/reqwest/tokio O-15 措辞）、N25（§3.9 边界用例②「第二页 1 行」仍不自洽；§1.1 L50 页面/API 计数含 `/api-status` 口径）、N26（ave-api-client「17 个方法」实为 17 路由调用/15 方法）、N27（active-surface W3 OQ-15 未标 CLOSED、W7 依赖列自引用 `richer-web`） | 在 Gate 前统一清理；均不阻断 M6 规格语义实现 |

### R3.4 复验 3 最终判定

**PASS（B9–B11 闭合，N6/N11 闭合，DIV-M6-001..006 已登记且 JSON 合法）**；无新阻断矛盾。N28–N32 为文档/验收口径收尾项，建议在 Gate 审批前顺手清理，不要求重开 B1–B11。
