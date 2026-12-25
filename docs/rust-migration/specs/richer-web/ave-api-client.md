# richer-web · AVE API 客户端（`src/core/ave-api/*`）内部契约（M6 W8 前置，rv1）

> 状态：**rv1 初稿**（rm-js-archaeologist，2026-12-25）——按 QA 预审 `docs/rust-migration/gates/qa-m6-web-server-core-spec-review.md` **B7 / OQ-18**（Lead 裁定：补完整内部契约）编写；配套 `docs/rust-migration/specs/richer-web/web-server-core.md`（rv2 §10）
> 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；证据均来自 `git show 093732b3:src/core/ave-api/*` 与 `src/web/services/WalletAnalysisDataService.js`、`src/web-server.js`（行号=基线行号，未读取未物化工作区文件）
> 目标 crate：`richer-web`（ledger `web.backend`，M6）——`services::ave_client`（纯请求构造/错误映射/响应解析）+ 生产 HTTP adapter（`reqwest` 或 `hyper`，O-15 CLOSED：仅 adapter 层可引；测试注入 stub，**零网络**）
> 对拍口径：`docs/rust-migration/README.md`（非浮点逐位一致；浮点 abs/rel ≤ 1e-9；缺失 ≠ null；对象键序无关、数组顺序敏感）；对外错误文案/HTTP 状态码逐字对拍，畸形响应的 JS 运行时 TypeError/JSON.parse 文案另见 §9
> 覆盖范围：`src/core/ave-api/{index.js,token-api.js,tx-api.js,kline-api.js,wallet-api.js}` 全部导出类/方法；**W8 30 路由实际使用的 17 个方法 + `getEarlyTraders` 的两方法调用链**为必迁面；客户端其余未被 Web 路由调用的方法（§8）列为可选同源实现（契约一并给出，无 W8 fixture 硬要求）
> 权威交叉引用：web 路由校验/响应包装/调用参数见 `web-server-core.md` §10.2；`WalletAnalysisDataService` 任务/DB/进度见 `web-server-core.md` §10.1

---

## 1. 文件清单与导出（基线 `093732b3`）

| 文件（行数） | 导出 | 行号证据 |
|---|---|---|
| `src/core/ave-api/index.js`（19） | `AveAPIError, BaseAveAPI, AveTokenAPI, AveKlineAPI, AveTxAPI, AveWalletAPI` | `index.js:1-19` |
| `src/core/ave-api/token-api.js`（741） | `AveAPIError`（10-16）、`BaseAveAPI`（22-78）、`AveTokenAPI`（84-741） | `token-api.js:10,22,57,84,95,172,283,337,452,535,559,577,610,676,741` |
| `src/core/ave-api/tx-api.js`（330） | `AveTxAPI extends BaseAveAPI`（10-330） | `tx-api.js:10,29,137,243,328-330` |
| `src/core/ave-api/kline-api.js`（122） | `AveKlineAPI extends BaseAveAPI`（10-122） | `kline-api.js:10,23,59,89` |
| `src/core/ave-api/wallet-api.js`（437） | `AveWalletAPI extends BaseAveAPI`（10-437） | `wallet-api.js:10,31,117,191,287,348,395,419,437` |

- 依赖：仅 `axios`（`token-api.js:7`；`tx/kline/wallet` 通过 `require('./token-api')` 复用 `BaseAveAPI`）。**无缓存、无重试、无限流、无并发池**；`WalletAnalysisDataService` 的节流延时是调用方行为（§7）。
- 全部方法都走 `BaseAveAPI._makeRequest`（同步抛错经 Promise reject）。

---

## 2. `BaseAveAPI` 与错误分类（`token-api.js:22-78`；`AveAPIError` 10-16）

### 2.1 构造与请求配置（`23-40`）

```text
new BaseAveAPI(baseURL = 'https://prod.ave-api.com', timeout = 30000, apiKey = null)
  this.baseURL = baseURL            // 仅存入 this；axios baseURL 使用同值
  this.timeout = timeout
  headers = {}
  if (apiKey) {                     // 真值才带（空串/undefined/null 不带任何自定义头）
    headers['X-API-KEY'] = apiKey
    headers['Accept'] = '*/*'
  }
  axios.create({ baseURL, timeout, headers })
```

- 请求 URL = axios `buildFullPath`：endpoint 为绝对 URL（含协议相对 `//`）时直接使用；否则 `combineURLs(baseURL, endpoint)`——先去掉 `baseURL` 末尾至多 2 个 `/`、再 trim 掉 `endpoint` 开头全部 `/` 后以单个 `/` 拼接（故 `baseURL` 带尾斜杠仍成 `https://prod.ave-api.com/v2/...`，`///v2/x` 也归一为单斜杠）。
- 超时：axios `timeout`（ms，单请求）；超时由 axios 取消并产生 `code:'ECONNABORTED'`、`message:'timeout of <timeout>ms exceeded'`、带 `request`、无 `response` → 按 §2.3 映射为 `网络请求失败: ECONNABORTED - timeout of 30000ms exceeded`（箭头内 ms 随 timeout 值）。
- `options.params`（GET query）序列化：axios 默认 `buildURL`（`AxiosURLSearchParams`/`toFormData`）；对象键按**插入顺序**输出；值为 `null`/`undefined` 的键**省略**；布尔输出 `true`/`false`，数字十进制字符串；根层扁平数组输出 `key[]=v`、嵌套数组/对象输出下标/键括号（如 `a[0][0]`、`b[1][y][0]`）；字符串经 `encodeURIComponent` 后再解码 `%3A`→`:`,`%24`→`$`,`%2C`→`,`,`%20`→`+`（axios 1.13.4 的 `encode()` **不反转义** `%5B`/`%5D`，`[`/`]` 保持百分号编码）。query 非空时先剥掉 URL 的 `#fragment`，endpoint 已有 `?` 则用 `&` 追加；query 为空时不改 URL。Rust 必须产出**逐字节相同 query 串**（fixture 断言）。
- `options.data`（POST body）：对象经 axios 默认 transformRequest 序列化为 JSON（键序=对象插入序）；请求头带 `Content-Type: application/json`（精确 charset 以 fixture 录制为准）。本客户端**仅 `getTokenPrices` 用 POST**（§3.4）。
- 默认头（未显式设置的 axios 默认，如 `User-Agent`/`Accept-Encoding`）不纳入严格契约；严格契约的请求头子集 = `X-API-KEY`、`Accept`（apiKey 真值时 `*/*`）、POST 时 `Content-Type`（含 json）。
- 响应解析（axios 默认 `transformResponse`）：字符串 body 尝试 `JSON.parse`，**解析失败静默保留原字符串，不抛错**；之后各方法对 string/undefined 取属性得 `undefined` → 走各自 `||` 默认值（畸形 JSON 200 常表现为空数据而非 error）。**例外**：`result` 为 truthy 且 `typeof result === 'object'` 且有 truthy `result.error` → 抛 `AveAPIError('AVE API 错误: <result.error>', 400)`（见 §2.2）。

### 2.2 `_makeRequest(method, endpoint, options = {})`（`57-77`）

```text
config = { method: method.toLowerCase(), url: endpoint, ...options }
response = await client.request(config)     // axios 拦截器错误见 2.3
result = response.data
if (result && typeof result === 'object' && result.error) {
  throw new AveAPIError(`AVE API 错误: ${result.error}`, 400)
}
return result
catch (error) {
  if (error instanceof AveAPIError) throw error
  throw new AveAPIError(`请求失败: ${error.message}`)
}
```

- `result.error` 为数组/对象也 truthy → 模板插值走 JS `String(value)`（数组逗号连接、对象 `[object Object]`）。
- 拦截器外（如自定义 options、axios 内部非 AveAPIError）包装为 `请求失败: ${error.message}`（code=null）。
- 方法级参数校验（§3–§6）发生在 `_makeRequest` **之前**，抛原生 `Error`（非 `AveAPIError`，无 `code`），路由 catch 直接 `error.message` → 500。
- 响应映射（各方法内 `data.map` 等）发生在 `_makeRequest` **之后**；映射中的 JS TypeError（畸形结构）同样冒泡到路由 500（文案见 §9）。

### 2.3 axios 响应拦截器错误映射（`39-54`）

按 `error.response` / `error.request` / 其它 三分支（顺序固定）：

| 分支 | 条件 | 抛出（`AveAPIError.message`, `code`） |
|---|---|---|
| HTTP 非 2xx（axios 视 status >= 200 && < 300 为成功；3xx 默认 follow redirect 后看最终） | `error.response` 真值 | `API请求失败: ${response.status} - ${response.data?.message \|\| error.message}`，`code = response.status`（number） |
| 网络/超时/无响应 | 无 `error.response` 且 `error.request` 真值 | `error.code` 真值 → `网络请求失败: ${error.code} - ${error.message}`；否则 `网络请求失败，请检查网络连接: ${error.message}`；`code = null` |
| 其它（配置错误等） | 无 response 且无 request | `请求配置错误: ${error.message}`，`code = null` |

- `response.data` 为非对象（字符串/数字）时 `response.data?.message` → `undefined` → 用 `error.message`（axios 的 `Request failed with status code <status>`）。若 `response.data` 是对象且 `message` 非空串/truthy → 取之（`||`）。
- 3xx：axios 1.13.4 未显式设 `maxRedirects`（follow-redirects 默认 21 跳，非 5）；跟随重定向后最终非 2xx 按上表。
- 超时：见 §2.1 → 第二分支（`code:'ECONNABORTED'`）。连接拒绝/DNS 失败 → 第二分支（如 `ECONNREFUSED`/`ENOTFOUND`）。
- `AveAPIError`（`10-16`）：`name='AveAPIError'`，`message`，`code`（默认 null）。Rust 实现同名错误结构（`name`/`message`/`code`），序列化到 HTTP 用 `message`，`code` 不落响应（仅可选日志/测试）。

---

## 3. `AveTokenAPI`（`token-api.js:84-741`）

通用约定：所有默认值使用 JS `||`（falsy：`undefined/null/0/''/false/NaN` → 默认；注意数字 `0` 在字符串字段会被 `|| 0`/`|| ''` 改写）；`String(x||0)` 把 `0/null/''/NaN` 变 `'0'`，负号/小数字符串化按 JS `String()`；`parseInt(v)` 无 radix（十进制，忽略前导空白，遇非数字截断；`parseInt(null)` NaN → `|| 0`）；`Boolean(x||false)`。

### 3.1 `getPlatformTokens(tag, chain='bsc', limit=100, orderby='created_at')`（`95-164`）——W8 必迁

- **输入校验**：无（`tag` 缺省不报错；`tag` 为数字/对象会原样进 query）。
- **请求**：`GET /v2/tokens/platform`；query 按序仅含真值/非默认项：
  1. `tag`（truthy 才带）
  2. `chain`（truthy 才带；`''`/null 不带）
  3. `limit`（**严格 `!== 100`** 才带：`50`→带；字符串 `'100'` !== 100 → 带；`100` 不带；`undefined` 走默认 100 不带）
  4. `orderby`（truthy 才带）
- **响应提取**：`data = result.data || []`；`data.map(tokenData => ...)`（`data` 非数组 truthy → 原始 `TypeError: data.map is not a function`；元素为 null → 读取属性 TypeError）。
- **映射（44 个固定键，按下列顺序；随后复制响应中所有不在固定键集合的额外键，按响应对象枚举序 `Object.entries`）**：
  `total:''`, `launch_price:''`, `current_price_eth:''`, `current_price_usd:''`, `price_change_1d:''`, `price_change_24h:''`, `lock_amount:''`, `burn_amount:''`, `other_amount:''`, `tx_amount_24h:''`, `tx_volume_u_24h:''`, `locked_percent:''`, `market_cap:''`, `fdv:''`, `tvl:''`, `main_pair_tvl:''`, `token:''`, **`token_address: tokenData.token || ''`（复制 token 字段）**, `chain:''`, `decimal: 0`, `name:''`, `symbol:''`, `holders: 0`, `appendix:''`, `logo_url:''`, `risk_score:''`, `created_at: 0`, `tx_count_24h: 0`, `lock_platform:''`, `is_mintable:''`, `updated_at: 0`, `main_pair:''`, `has_mint_method: 0`, `is_lp_not_locked: 0`, `has_not_renounced: 0`, `has_not_audited: 0`, `has_not_open_source: 0`, `is_in_blacklist: 0`, `is_honeypot: 0`, `ave_risk_level: 0`, `issue_platform:''`, `intro_cn:''`, `intro_en:''`, `launch_at: 0`。
  每个值来自 `tokenData.<同名字段> || <default>`（`token_address` 取 `tokenData.token`）。额外键复制条件 `if (!(key in result))`（含 `twitter`/`website`/`telegram` 等响应急增字段原样保留）。

### 3.2 `getTokenDetail(tokenId)`（`172-260`）——W8 必迁（`/api/ave-token/detail`、`getEarlyTraders`）

- **校验**：`if (!tokenId) throw new Error('tokenId不能为空')`（无类型/空白校验）。
- **请求**：`GET /v2/tokens/${tokenId}`（原样模板插值，不做 encode；`GET` 无 params）。
- **响应提取**：`data = result.data || {}`；`tokenData = data.token || {}`；`pairsData = data.pairs || []`。
- **`token` 映射（34 键，顺序如下）**：
  - `String(x || 0)` 字段（`x = tokenData.<key>`）：`total, launch_price, current_price_eth, current_price_usd, price_change_1d, price_change_24h, lock_amount, burn_amount, other_amount, tx_amount_24h, tx_volume_u_24h, locked_percent, market_cap, fdv, tvl, main_pair_tvl`。
  - `String(x || '')` 字段：`token, chain, name, symbol, appendix, logo_url, risk_info, is_mintable, main_pair`。
  - `parseInt(x) || 0` 字段：`decimal, holders, risk_level, launch_at, created_at, tx_count_24h, updated_at`。
  - `String(x || 0)` 字段：`risk_score`；`String(x || '')` 字段：`lock_platform`。
  - 字段插入顺序按源码 `token` 对象字面量：`total, launch_price, current_price_eth, current_price_usd, price_change_1d, price_change_24h, lock_amount, burn_amount, other_amount, tx_amount_24h, tx_volume_u_24h, locked_percent, market_cap, fdv, tvl, main_pair_tvl, token, chain, decimal, name, symbol, holders, appendix, risk_level, logo_url, risk_info, risk_score, launch_at, created_at, tx_count_24h, lock_platform, is_mintable, updated_at, main_pair`。
- **`pairs` 映射（32 键；`pairsData.map`，非数组 truthy → TypeError）**：
  - `String(x || 0)`：`reserve0, reserve1, token0_price_eth, token0_price_usd, token1_price_eth, token1_price_usd, price_change, price_change_24h, price_change_1h, volume_u, low_u, high_u, fee, total_supply, tx_amount, price_change_1d, market_cap, fdv`。
  - `String(x || '')`：`pair, chain, amm, token0_address, token0_symbol, token1_address, token1_symbol, target_token`。
  - `parseInt(x) || 0`：`token0_decimal, token1_decimal, created_at, tx_count, updated_at`。
  - `Boolean(x || false)`：`is_fake`。
  - 插入顺序：`reserve0, reserve1, token0_price_eth, token0_price_usd, token1_price_eth, token1_price_usd, price_change, price_change_24h, price_change_1h, volume_u, low_u, high_u, fee, total_supply, tx_amount, pair, chain, amm, token0_address, token0_symbol, token0_decimal, token1_address, token1_symbol, token1_decimal, target_token, price_change_1d, created_at, tx_count, updated_at, market_cap, fdv, is_fake`。
- **返回**：`{ token, pairs, is_audited: parseInt(data.is_audited) || 0 }`。
- **注意**：`token` 对象**没有 `platform` 字段**（`getEarlyTraders` 的 `token.platform` 分支恒 undefined，§7.2）。

### 3.3 `getTokenPrices(tokenIds, tvlMin=1000, tx24hVolumeMin=0)`（`283-328`）——W8 必迁

- **校验**：`if (!tokenIds || tokenIds.length === 0) throw new Error('tokenIds不能为空')`；`if (tokenIds.length > 200) throw new Error('tokenIds不能超过200个')`。路由已先挡非数组/空（400 `tokenIds必须是非空数组`），client 的 `>200` 为 500。
- **请求**：`POST /v2/tokens/price`，JSON body（对象字面量键序）：`{ token_ids: tokenIds, tvl_min: tvlMin, tx_24h_volume_min: tx24hVolumeMin }`。
- **响应提取**：`prices = {}`；`dataSection = result.data || {}`；`for (const [tokenId, priceData] of Object.entries(dataSection))`（`result.data` 为字符串/数组时 Object.entries 语义：字符串按 **UTF-16 码元**索引 0..n-1〔emoji 占 2 项〕；数组按下标；`priceData` 非对象读取属性 → 字符串/数字不抛，null/undefined 抛 TypeError）。
- **映射（每个 key 值）**：`current_price_usd: priceData.current_price_usd || ''`, `price_change_1d || ''`, `price_change_24h || ''`, `tvl || ''`, `fdv || ''`, `market_cap || ''`, `tx_volume_u_24h || ''`, `holders || 0`, `token_id: priceData.token_id || tokenId`, `updated_at || 0`。
- **返回**：`prices`（对象，键序=响应 `data` 枚举序；JS 整数样键如 `"1"` 枚举时提前，Rust 若严格对象键序无关则仅需集合一致，数组顺序敏感）。

### 3.4 `getTokenTop100Holders(tokenId, limit=100)`（`337-444`）——W8 必迁

- **校验**：`if (!tokenId) throw new Error('tokenId不能为空')`；`if (limit > 100) throw new Error('limit不能超过100')`。
- **请求**：`GET /v2/tokens/top100/${tokenId}`；query：`limit` 仅当严格 `!== 100` 时带（顺序仅此一键）。
- **响应提取**：`let data = result.data || []`；若 `Array.isArray(data)` → 用 data；否则若 `data.holders && Array.isArray(data.holders)` → 用 `data.holders`；否则返回 `[]`。
- **holder 映射（40 键，按顺序）**：
  字符串 `|| ''`：`holder, remark, balance_ratio, balance_usd, main_coin_balance, transfer_in, last_txn_time, age, token_first_transfer_in_from, token_first_transfer_in_time, sol_first_transfer_in_from, address, addr_alias`；
  数值 `|| 0`：`avg_purchase_price, avg_sale_price, realized_profit, unrealized_profit, total_profit, realized_profit_ratio, unrealized_profit_ratio, total_profit_ratio, transfer_out, max_single_purchase_usd, max_single_sold_usd, max_txn_usd, total_transfer_in, total_transfer_out, total_transfer_in_usd, amount_cur, cost_cur, sell_amount_cur, sell_volume_cur, buy_amount_cur, buy_volume_cur, buy_tx_count_cur, sell_tx_count_cur, trade_first_at, trade_last_at`；
  `null` 默认：`first_purchase_time: x || null`, `sol_first_transfer_in_time: x || null`。
  （插入顺序见源码 `376-415` 与 `419-460` 两份完全同构：依次 `holder, remark, balance_ratio, balance_usd, main_coin_balance, avg_purchase_price, avg_sale_price, realized_profit, unrealized_profit, total_profit, realized_profit_ratio, unrealized_profit_ratio, total_profit_ratio, transfer_in, transfer_out, max_single_purchase_usd, max_single_sold_usd, max_txn_usd, total_transfer_in, total_transfer_out, total_transfer_in_usd, last_txn_time, age, first_purchase_time, token_first_transfer_in_from, token_first_transfer_in_time, sol_first_transfer_in_from, sol_first_transfer_in_time, address, addr_alias, amount_cur, cost_cur, sell_amount_cur, sell_volume_cur, buy_amount_cur, buy_volume_cur, buy_tx_count_cur, sell_tx_count_cur, trade_first_at, trade_last_at`。）

### 3.5 `getContractRisk(tokenId)`（`452-524`）——W8 必迁

- **校验**：`if (!tokenId) throw new Error('tokenId不能为空')`。
- **请求**：`GET /v2/contracts/${tokenId}`（无 params）。
- **响应提取**：`data = result.data || {}`；返回 **62 键对象（顺序如下）**，每键 `data.<key> || <default>`：
  - 默认 `{}`：`ai_report`, `holder_analysis`
  - 默认 `[]`：`dex`, `pair_holders_rank`, `token_holders_rank`
  - 默认 `''`：`approve_gas, buy_gas, chain, creator_address, creator_percent, err_msg, owner, owner_percent, pair_total, previous_owner, sell_gas, token, token_name, token_symbol, total, version`
  - 默认 `0`：`analysis_big_wallet, analysis_creator_gt_5percent, analysis_risk_score, analysis_scam_wallet, anti_whale_modifiable, burn_amount, buy_tax, can_take_back_ownership, cannot_buy, cannot_sell_all, creator_balance, decimal, err_code, external_call, has_black_method, has_code, has_mint_method, has_white_method, hidden_owner, holders, honeypot_with_same_creator, is_anti_whale, is_honeypot, is_in_dex, is_proxy, lock_amount, owner_balance, owner_change_balance, pair_holders, pair_lock_percent, personal_slippage_modifiable, query_count, risk_score, selfdestruct, sell_tax, slippage_modifiable, token_lock_percent, trading_cooldown, transfer_pausable, transfer_tax, vote_support`
  - 源码字面量顺序（`480-543`）：`ai_report, analysis_big_wallet, analysis_creator_gt_5percent, analysis_risk_score, analysis_scam_wallet, anti_whale_modifiable, approve_gas, burn_amount, buy_gas, buy_tax, can_take_back_ownership, cannot_buy, cannot_sell_all, chain, creator_address, creator_balance, creator_percent, decimal, dex, err_code, err_msg, external_call, has_black_method, has_code, has_mint_method, has_white_method, hidden_owner, holder_analysis, holders, honeypot_with_same_creator, is_anti_whale, is_honeypot, is_in_dex, is_proxy, lock_amount, owner, owner_balance, owner_change_balance, owner_percent, pair_holders, pair_holders_rank, pair_lock_percent, pair_total, personal_slippage_modifiable, previous_owner, query_count, risk_score, selfdestruct, sell_gas, sell_tax, slippage_modifiable, token, token_holders_rank, token_lock_percent, token_name, token_symbol, total, trading_cooldown, transfer_pausable, transfer_tax, version, vote_support`。

### 3.6 `searchTokens(keyword, chain=null, limit=100, orderby=null)`（`676-738`）——W8 必迁

- **校验**：`if (!keyword || typeof keyword !== 'string' || !keyword.trim()) throw new Error('keyword必须是非空字符串')`；`if (limit > 300) throw new Error('limit不能超过300')`。
- **请求**：`GET /v2/tokens`；query 按序：`keyword = keyword.trim()`（必带）；`chain`（truthy）；`limit`（严格 `!== 100`）；`orderby`（truthy）。（注意 `keyword` 先 trim，路由回显的是 body 原值。）
- **响应提取**：`tokens = result.data || []`；`tokens.map(token_data => ...)`。
- **映射（42 键，按顺序；默认除注明 `0` 外均为 `''`）**：`total, launch_price, current_price_eth, current_price_usd, price_change_1d, price_change_24h, lock_amount, burn_amount, other_amount, tx_amount_24h, tx_volume_u_24h, locked_percent, market_cap, fdv, tvl, main_pair_tvl, token, chain, decimal(0), name, symbol, holders(0), appendix, risk_level(0), logo_url, risk_score, created_at(0), tx_count_24h(0), buy_tx, sell_tx, is_mintable, updated_at(0), main_pair, has_mint_method(0), is_lp_not_locked(0), has_not_renounced(0), has_not_audited(0), has_not_open_source(0), is_in_blacklist(0), is_honeypot(0), ave_risk_level(0), issue_platform`。（注意：**无 `token_address`、`launch_at`、`intro_cn/intro_en`**；与 `getPlatformTokens` 不同。）

### 3.7 未被 Web 路由调用的方法（`token-api.js:535-665`；可选同源实现，无 W8 fixture 硬要求）

- `getChainNewTokens(chain, limit=100, orderby='created_at')`（`535-550`）：`!chain` → `Error('chain不能为空')`；params `{tag:'new', chain, orderby}` + `limit`（`!==100`）；`GET /v2/tokens/platform`；`data = result.data || []`；`.filter(t => t.chain === chain).map(t => this._mapTokenData(t))`。
- `getAllChainNewTokens(limit=500, orderby='created_at')`（`559-568`）：无校验；params `{tag:'new', orderby}` + `limit`（`!==100`；默认 500 会被带上）；GET 同上；`.map(this._mapTokenData)`。
- `getTrendingTokens(chain='bsc', page=1, pageSize=50)`（`577-604`）：无校验；params `{chain, page, page_size: pageSize}`（注意 `page_size` snake）；`GET /v2/tokens/trending`；`data = result.data || {}`；`tokensData = data.tokens || []`；映射每项 7 键 `{token: ||'', chain: ||'', symbol: ||'', name: ||'', logo_url: ||'', current_price_usd: String(x||0), market_cap: String(x||0)}`；返回 `{current_page_size: data.current_page_size || 0, next_page: data.next_page || 0, tokens, total: data.total || 0}`。
- `_mapTokenData(tokenData)`（`610-665`）：与 `getPlatformTokens` 映射完全同构（44 固定键 + 额外键复制）。

---

## 4. `AveTxAPI`（`tx-api.js:10-330`）

`safeFloat` / `safeInt` 各方法内局部定义（同构）：

```text
safeFloat(v, d=0): v===null || v==='' || v==='--' ? d : (try parseFloat(v) catch → d)
safeInt(v, d=0):   v===null || v==='' || v==='--' ? d : (try parseInt(v) catch → d)
```

- **注意**：`parseFloat('abc')` = `NaN`（try 不触发 catch，返回 NaN）；`parseInt('12.9')` = `12`；`parseFloat(undefined)` = `NaN`；`parseFloat(true)` = `NaN`；仅 `null`/`''`/`'--'` 返回 default。NaN 进对象字段；经 `JSON.stringify` 落 HTTP 响应变 `null`（Rust 需在序列化层复刻：f64 NaN → null）。
- 每个 `for (txData of data)` 内 `try{...}catch(e){ console.warn(...); continue; }`——仅属性访问/转换**抛异常**时跳过该条（`safeFloat`/`safeInt` 自身基本不抛；`null` 元素访问 `txData.x` 抛 TypeError → 跳过）。

### 4.1 `getSwapTransactions(pairId, limit=100, fromTime=null, toTime=null, sort='asc')`（`29-120`）——W8 必迁 + `getEarlyTraders`

- **校验**：`!pairId || typeof pairId !== 'string' || !pairId.trim()` → `Error('pairId必须是非空字符串')`；`limit > 300` → `Error('limit不能超过300')`；`sort && !['asc','desc'].includes(sort)` → `Error('sort必须是asc或desc')`。
- **请求**：`GET /v2/txs/swap/${pairId}`（pairId 原样不 trim 进 path）；query 按序：`limit`（严格 `!==100` 才带；路由默认 10 → 带）、`from_time`（truthy 才带：`0`/`''`/null 不带，`'0'`/负数 带）、`to_time`（truthy）、`sort`（truthy 才带；`''`/null 不带；校验时 `''` falsy 跳过校验且不上送）。
- **响应提取**：`data = []`；若 `result && result.data`：`result.data.txs && Array.isArray(result.data.txs)` → `data = result.data.txs`；否则 `Array.isArray(result.data)` → `data = result.data`；否则 `[]`。
- **映射（每条 23 键，按序）**：
  `tx_id: tx_hash || ''`, `time: safeInt(tx_time)`, `chain: || ''`, `pair: pair_address || ''`, `from_address: sender_address || ''`, `to_address: to_address || ''`, `from_token: from_token_address || ''`, `to_token: to_token_address || ''`, `from_token_symbol: from_token_symbol || ''`, `to_token_symbol: to_token_symbol || ''`, `from_amount: safeFloat(from_token_amount)`, `to_amount: safeFloat(to_token_amount)`, `from_usd: safeFloat(amount_usd)`, `to_usd: safeFloat(amount_usd)`, `block_number: safeInt(block_number)`, `type: 'swap'`, `amm: || ''`, `wallet_address: || ''`, `pair_liquidity_usd: safeFloat(pair_liquidity_usd)`, `from_token_price_usd: safeFloat(from_token_price_usd)`, `to_token_price_usd: safeFloat(to_token_price_usd)`, `from_token_reserve: safeFloat(from_token_reserve)`, `to_token_reserve: safeFloat(to_token_reserve)`。
- **返回**：`transactions` 数组（顺序=上游 `txs` 数组顺序）。

### 4.2 `getLiquidityTransactions(pairId, limit=100, fromTime=null, toTime=null, sort='asc', type='all')`（`137-225`）——W8 必迁

- **校验**：pairId 同 4.1；`limit > 300` → `limit不能超过300`；`sort && !['asc','desc'].includes(sort)` → `sort必须是asc或desc`；`type && !['all','addLiquidity','removeLiquidity','createPair'].includes(type)` → `Error('type必须是all, addLiquidity, removeLiquidity或createPair之一')`。
- **请求**：`GET /v2/txs/liq/${pairId}`；query 按序：`limit`（`!==100`）、`from_time`（truthy）、`to_time`（truthy）、`sort`（truthy）、`type`（`type !== 'all'` 才带；`''` 也会带 `type=`）。
- **响应提取**：同 4.1（`txs` 数组 / `data` 数组 / `[]`）。
- **映射（每条 16 键，按序）**：`tx_id: transaction || tx_id || ''`, `time: safeInt(tx_time || time)`, `chain: || ''`, `pair: pair_id || pair || ''`, `type: type || 'unknown'`, `from_address: wallet_address || from_address || ''`, `token0_address: || ''`, `token1_address: || ''`, `token0_symbol: || ''`, `token1_symbol: || ''`, `token0_amount: safeFloat(amount0 || token0_amount)`, `token1_amount: safeFloat(amount1 || token1_amount)`, `usd_value: safeFloat(amount_usd || usd_value)`, `block_number: safeInt(block_number)`, `amm: || ''`, `sender: || ''`。
  （`||` 先选非 falsy 候选：`amount0=0` 会回退 `token0_amount`；`tx_time=0` 回退 `time`。）

### 4.3 `getAddressTransactions(walletAddress, chain, tokenAddress, fromTime=null, toTime=null, pageSize=100, lastId=null)`（`243-325`）——W8 必迁

- **校验**：`!walletAddress || typeof walletAddress !== 'string' || !walletAddress.trim()` → `Error('walletAddress必须是非空字符串')`；chain 同款 `Error('chain必须是非空字符串')`；tokenAddress 同款 `Error('tokenAddress必须是非空字符串')`；`pageSize > 100` → `Error('pageSize不能超过100')`。
- **请求**：`GET /v2/address/tx`；query 按序：`wallet_address=trim`, `chain=trim`, `token_address=trim`, `page_size=pageSize`（**恒带**），`from_time`（truthy）、`to_time`（truthy）、`last_id`（truthy）。
- **响应提取**：`data = result.data || []`；`for (const txData of data)`（非可迭代对象如 `{}` → TypeError `data is not iterable`；`data` 为字符串则逐字符迭代，属性 undefined → 走默认）。
- **映射（每条 13 键，按序）**：`tx_id: || ''`, `time: safeInt(time)`, `chain: || ''`, `from_address: || ''`, `to_address: || ''`, `token_address: || ''`, `token_symbol: || ''`, `amount: safeFloat(amount)`, `usd_value: safeFloat(usd_value)`, `block_number: safeInt(block_number)`, `type: || 'transfer'`, `gas_used: safeFloat(gas_used)`, `gas_price: safeFloat(gas_price)`。
- **返回**：`{ transactions, has_more: result.has_more || false, next_cursor: result.next_cursor || null }`（注意 **snake_case**；路由再包装成 `{count, hasMore, nextCursor, transactions}`）。

---

## 5. `AveKlineAPI`（`kline-api.js:10-122`）

### 5.1 `getKlineDataByToken(tokenId, interval=1, limit=100)`（`23-51`）——W8 必迁

- **校验**：`!tokenId || typeof tokenId !== 'string' || !tokenId.trim()` → `Error('tokenId必须是非空字符串')`（**不 trim 后使用**，原值进 path）；`validIntervals=[1,5,15,30,60]`；`!validIntervals.includes(interval)`（**严格类型**：字符串 `'5'` 不在数列 → 抛）→ `Error('interval必须是以下值之一: 1, 5, 15, 30, 60')`；`limit > 1000` → `Error('limit不能超过1000')`。
- **请求**：`GET /v2/klines/token/${tokenId}`；query **恒带** `{ interval, limit }`（顺序 interval、limit；即使默认 1/100 也带）。
- **响应提取**：`data = result.data || {}`；返回 `{ points: data.points || [], total_count: data.total_count || 0, interval: data.interval || interval, target_token_id: data.target_token_id || tokenId }`（`points` 原样透传，不规范化；`interval=0` 回退入参）。

### 5.2 `getLatestPriceByToken(tokenId)`（`59-83`）——W8 必迁

- **校验**：`!tokenId || typeof tokenId !== 'string' || !tokenId.trim()` → `Error('tokenId必须是非空字符串')`。
- **内部调用**：`await this.getKlineDataByToken(tokenId, 1, 1)`（即 `GET /v2/klines/token/${tokenId}?interval=1&limit=1`）。
- **结果**：若 `klineData.points && klineData.points.length > 0`：`latestPoint = points[0]`；返回 `{ token_id: tokenId, price: p[4], timestamp: p[0], open: p[1], high: p[2], low: p[3], close: p[4], volume: p[5] }`（**原始值透传**，可能 undefined——JSON 省略该键；`p` 非数组/为 null 时索引访问可能得 undefined 或 TypeError）。否则 `throw Error(\`无法获取代币 ${tokenId} 的价格数据\`)`。

### 5.3 `static formatKlinePoints(points)`（`89-120`；Web 路由未调用，可选）

非数组 → `[]`；数组元素为数组 → `{timestamp:p[0], open:parseFloat(p[1])||0, high:parseFloat(p[2])||0, low:parseFloat(p[3])||0, close:parseFloat(p[4])||0, volume:parseFloat(p[5])||0}`；元素为对象 → `{timestamp: p.time || p.timestamp || 0, open:parseFloat(p.open)||0, high..., low..., close..., volume...}`；其它元素过滤 null。

---

## 6. `AveWalletAPI`（`wallet-api.js:10-437`）

`safeFloat`/`safeInt` 同 §4 语义（各方法局部定义）。

### 6.1 `getWalletPnL(walletAddress, chain, tokenAddress, fromTime=-1, toTime=-1, pageSize=100, lastId=null)`（`31-115`）——W8 必迁

- **校验**：walletAddress/chain/tokenAddress 各按 `!x || typeof x !== 'string' || !x.trim()` → `Error('walletAddress必须是非空字符串')` / `chain必须是非空字符串` / `tokenAddress必须是非空字符串`。**无 `pageSize > 100` 校验**。
- **请求**：`GET /v2/address/pnl`；query 按序：`wallet_address=trim`, `chain=trim`, `token_address=trim`, `page_size=pageSize`（恒带）；`from_time` 仅当 `fromTime !== -1`（严格；`null !== -1` 为真但 axios 省略 null；`0`/`'0'` 上送）；`to_time` 仅当 `toTime !== -1`；`last_id` 仅当 truthy。
- **响应提取**：`data = result.data || {}`。
- **映射（17 键，按序）**：`account_address: data.account_address || data.wallet_address || walletAddress`；`token_address: data.token_address || tokenAddress`；`safeFloat`：`total_purchased_usd, total_purchase_amount, average_purchase_price_usd, max_single_purchase_usd, total_sold_usd, total_sold_amount, average_sold_price_usd, max_single_sold_usd, profit_realized`；`safeInt`：`total_purchase, total_sold`；时间缺省字符串 `'0001-01-01T00:00:00Z'`：`first_purchase_time, first_sold_time, last_purchase_time, last_sold_time`。
  顺序：`account_address, token_address, total_purchased_usd, total_purchase_amount, total_purchase, average_purchase_price_usd, max_single_purchase_usd, total_sold_usd, total_sold_amount, total_sold, average_sold_price_usd, max_single_sold_usd, first_purchase_time, first_sold_time, last_purchase_time, last_sold_time, profit_realized`。

### 6.2 `getWalletInfo(walletAddress, chain)`（`117-189`）——W8 必迁 + `wallet/query` + `getEarlyTraders`（无）

- **校验**：walletAddress/chain 同 6.1（type/trim）。
- **请求**：`GET /v2/address/walletinfo`；query `{ wallet_address: trim, chain: trim }`（顺序）。
- **映射（13 键，顺序）**：`total_balance` safeFloat, `total_win_ratio` safeFloat, `total_profit` safeFloat, `total_profit_ratio` safeFloat, `main_token_price` safeFloat, `main_token_symbol: data.main_token_symbol || ''`, `total_purchase` safeInt, `total_sold` safeInt, `wallet_age` safeInt, `wallet_chain_info: data.wallet_chain_info || []`, `wallet_address: walletAddress`（**原始入参，不 trim**）, `chain: chain`（原始入参）。

### 6.3 `getWalletTokens(walletAddress, chain, sort='profit_usd', sortDir='desc', hideSold=false, hideSmall=false, pageSize=100, pageNo=1)`（`191-285`）——W8 必迁 + `wallet/query`

- **校验**：walletAddress/chain 同 6.1。
- **请求**：`GET /v2/address/walletinfo/tokens`；query **恒带 8 键**，按序：`wallet_address=trim`, `chain=trim`, `sort`, `sort_dir=sortDir`, `hide_sold=hideSold`, `hide_small=hideSmall`, `pageSize=pageSize`, `pageNO=pageNo`（**注意 camelCase `pageSize`/`pageNO`**；布尔经 axios 变 `true`/`false` 字符串）。
- **响应提取**：`data = result.data || []`；`for (const tokenData of data)`（非可迭代对象 TypeError）。
- **映射（24 键，每条 try/catch 跳过抛错项，按序）**：`token: || ''`, `chain: || ''`, `logo_url: || ''`, `symbol: || ''`, `risk_level: safeInt`, `risk_score: safeInt`, `last_txn_time: safeInt`, `total_profit: safeFloat`, `total_profit_ratio: safeFloat`, `unrealized_profit: safeFloat`, `realized_profit: safeFloat`, `balance_amount: safeFloat`, `balance_usd: safeFloat`, `total_purchase_usd: safeFloat`, `average_purchase_price_usd: safeFloat`, `total_sold_usd: safeFloat`, `average_sold_price_usd: safeFloat`, `total_transfer_in_amount: safeFloat`, `total_transfer_out_amount: safeFloat`, `total_purchase: safeInt`, `total_sold: safeInt`, `main_token_price: safeFloat`, `main_token_symbol: || ''`, `current_price_usd: safeFloat`。

### 6.4 `getSmartWallets(chain, sort='total_profit', sortDir='desc')`（`287-346`）——W8 必迁

- **校验**：`!chain || typeof chain !== 'string' || !chain.trim()` → `Error('chain必须是非空字符串')`。
- **请求**：`GET /v2/address/smart_wallet/list`；query `{ chain: trim, sort, sort_dir: sortDir }`。
- **响应提取**：`data = result.data || []`；`for (const walletData of data)`（try/catch 跳过抛错项）。
- **映射（25 键，按序；无 safe 转换，均 `||`）**：`wallet_address:''`, `tag:''`, `extra_info:''`, `tag_items:[]`, `chain:''`, `total_trades:0`, `buy_trades:0`, `sell_trades:0`, `token_profit_rate:''`, `total_profit:''`, `total_profit_rate:''`, `total_volume:''`, `total_purchase:''`, `total_sold:''`, `profit_above_900_percent_num:0`, `profit_300_500_percent_num:0`, `profit_500_900_percent_num:0`, `profit_300_900_percent_num:0`, `profit_100_300_percent_num:0`, `profit_10_100_percent_num:0`, `profit_neg10_10_percent_num:0`, `profit_neg50_neg10_percent_num:0`, `profit_neg100_neg50_percent_num:0`, `last_trade_time:''`, `remark:''`（字符串字段 `|| ''` 保留上游原类型如数字? 若数字 truthy 则保留数字，不强制 String——与 Token 系列不同，Rust 须原值透传）。

### 6.5 未被 Web 路由调用的方法（`wallet-api.js:348-435`；可选同源实现）

- `getWalletPnLSummary(walletAddress, chain)`（`348-393`）：顺序 `await getWalletInfo` 然后 `await getWalletTokens(walletAddress, chain, 'balance_usd', 'desc')`；聚合 `totalValue/totalUnrealizedProfit/totalRealizedProfit/profitableTokens/losingTokens`；返回 `{wallet_address, chain, total_balance: totalValue, total_unrealized_profit, total_realized_profit, total_all_profit, total_tokens, profitable_tokens, losing_tokens, win_rate: (len>0 ? (profitable/len*100).toFixed(2)+'%' : '0%'), profit_loss_ratio: (totalValue>0 ? ((unreal+real)/totalValue*100).toFixed(2)+'%' : '0%'), wallet_age: walletInfo.wallet_age, total_trades: walletInfo.total_purchase + walletInfo.total_sold}`。
- `getWalletTopHoldings(walletAddress, chain, limit=10)`（`395-417`）：`getWalletTokens(...,'balance_usd','desc',false,false,limit,1)` → `slice(0,limit)` 映射 9 键 `{token, symbol, logo_url, balance_amount, balance_usd, current_price_usd, total_profit, total_profit_ratio, risk_level}`。
- `getWalletBestPerformers(walletAddress, chain, limit=10)`（`419-435`）：`getWalletTokens(...,'total_profit_ratio','desc',false,false,limit,1)` → 映射 8 键 `{token, symbol, logo_url, total_profit, total_profit_ratio, balance_usd, total_purchase_usd, total_sold_usd, risk_level}`。

---

## 7. Web 路由调用面与 `getEarlyTraders` 调用链

### 7.1 W8 30 路由 → 客户端方法（参数/实例化默认，与 `web-server-core.md` §10.2 一一对应）

| 路由 | 客户端实例化 | 调用 |
|---|---|---|
| `GET /api/platform/tokens` | `AveTokenAPI(config.ave.apiUrl \|\| 默认, config.ave.timeout \|\| 30000, env.AVE_API_KEY)`（缺 key → 500 `AVE_API_KEY 未配置`，不实例化） | `getPlatformTokens(tag, chain, parseInt(limit), orderby)` |
| `POST /api/ave-token/platform` | `AveTokenAPI(baseURL \|\| cfg, cfg.timeout \|\| 30000, apiKey \|\| env)` | `getPlatformTokens(tag, chain, limit, orderby)`（limit 不 parseInt） |
| `POST /api/ave-token/search` | `AveTokenAPI(baseURL \|\| cfg, 30000, apiKey \|\| env)`（**timeout 固定 30000**） | `searchTokens(keyword, chain, limit, orderby)` |
| `POST /api/ave-token/detail` | 同平台模板 | `getTokenDetail(tokenId)` |
| `POST /api/ave-token/prices` | 同上 | `getTokenPrices(tokenIds, tvlMin, tx24hVolumeMin)` |
| `POST /api/ave-token/top-holders` | 同上 | `getTokenTop100Holders(tokenId, limit)` |
| `POST /api/ave-token/contract-risk` | 同上 | `getContractRisk(tokenId)` |
| `POST /api/ave-kline/data` | `AveKlineAPI(baseURL \|\| cfg, cfg.timeout \|\| 30000, apiKey \|\| env)` | `getKlineDataByToken(tokenId, interval, limit)` |
| `POST /api/ave-kline/latest-price` | 同上 | `getLatestPriceByToken(tokenId)` |
| `POST /api/ave-tx/swap` | `AveTxAPI(baseURL \|\| cfg, cfg.timeout \|\| 30000, apiKey \|\| env)` | `getSwapTransactions(pairId, limit, fromTime, toTime, sort)` |
| `POST /api/ave-tx/liquidity` | 同上 | `getLiquidityTransactions(pairId, limit, null, null, 'asc', type)` |
| `POST /api/ave-tx/address` | 同上 | `getAddressTransactions(walletAddress, chain, tokenAddress, null, null, pageSize)` |
| `POST /api/ave-wallet/pnl` | `AveWalletAPI(baseURL \|\| cfg, cfg.timeout \|\| 30000, apiKey \|\| env)` | `getWalletPnL(walletAddress, chain, tokenAddress, fromTime, toTime, pageSize, lastId)` |
| `POST /api/ave-wallet/info` | 同上 | `getWalletInfo(walletAddress, chain)` |
| `POST /api/ave-wallet/tokens` | 同上 | `getWalletTokens(walletAddress, chain, sort, sortDir, hideSold, hideSmall, pageSize, pageNo)` |
| `POST /api/ave-wallet/smart-wallets` | 同上 | `getSmartWallets(chain, sort, sortDir)` |
| `POST /api/wallet/query` | `AveWalletAPI(cfg.ave.apiUrl \|\| 默认, 30000, env.AVE_API_KEY)`（**timeout 固定 30000、key 仅 env、无 body baseURL/apiKey**） | `Promise.all([getWalletInfo(walletAddress, chain), getWalletTokens(walletAddress, chain, 'balance_usd', 'desc')])`（两请求按数组序发起；`getWalletTokens` 其余参数走默认 `hideSold=false,hideSmall=false,pageSize=100,pageNo=1`） |

- `baseURL` 默认：`config.ave.apiUrl`（仓库 `config/default.json` 当前 `https://prod.ave-api.com`）→ 缺省 `'https://prod.ave-api.com'`；`timeout` 默认 `config.ave.timeout || 30000`。`apiKey` 缺省（未传且 env 未设）时客户端仍发请求但**不带 `X-API-KEY` 头**（上游通常 401/403 → `API请求失败: <status> - ...` → 路由 500；`/api/platform/tokens` 与 `/api/wallet/query` 是仅有的显式 env 缺 key 短路点，见主 spec）。
- 路由层仅另做必填校验与输出包装（主 spec §10.2）；**不修改 client 返回对象**（除 wrapper `{count, transactions}` / `{hasMore, nextCursor}` 等字段重命名）。

### 7.2 `WalletAnalysisDataService.getEarlyTraders(tokenAddress, chain='bsc')` 的 AVE 调用链（`WalletAnalysisDataService.js:230-374`）

1. 读 `config/default.json`（`path.join(__dirname,'../../../config/default.json')`）`ave.apiUrl` / `ave.timeout`（缺省 30000）与 `process.env.AVE_API_KEY`；**缺 key → `console.warn('AVE_API_KEY 未设置，无法获取早期交易者')` + 返回空 `Set`**（不抛）。
2. `new AveTokenAPI(baseURL, timeout, apiKey)` → `await getTokenDetail(\`${tokenAddress}-${chain}\`)`。
   - `tokenDetail.token` 真值才有后续；取 `launchAt = token.launch_at || null`；falsy（`0`/缺失）→ warn `代币 ${addr.slice(0,10)}... 没有 launch_at，跳过` + 空 Set。
3. 平台判定：先查 DB `this.supabase.from('experiment_tokens').select('platform').eq('token_address', tokenAddress).eq('chain', chain).limit(1).maybeSingle()`（`this.supabase = dbManager.getClient()`，service key）；查询异常吞（`catch (dbError) {}`）；`!platform && token.platform`（**token 映射无 `platform` 键，此分支恒不命中**）；`!platform` 再看 `token.main_pair`（缺失取 `pairs[0].pair`）：以 `_fo` 结尾 → `fourmeme`，`_iportal` 结尾 → `flap`；仍无 → 默认 `'fourmeme'`。
4. 内盘 pair：`fourmeme` → `${tokenAddress}_fo`；`flap` → `${tokenAddress}_iportal`；其它平台 → 取 `token.main_pair`（缺则 `pairs[0].pair`），仍缺 → 空 Set。
5. 时间窗：`pairId = \`${innerPair}-${chain}\``；`fromTime = launchAt`；`toTime = launchAt + 180`；`new AveTxAPI(baseURL, timeout, apiKey)`；最多 `MAX_PAGES=10`：`await getSwapTransactions(pairId, 300, fromTime, currentToTime, 'asc')`；`trades.length === 0` break；`allTrades.push(...trades)`；`trades.length < 300` break；否则 `currentToTime = trades[trades.length - 1].time` 继续（注意：`time` 为 safeInt，可能 NaN → 下一轮 query `to_time=NaN` 由 axios 跳过？NaN 非 truthy → 不带；断言见 fixture）。
6. 提取交易者：`fromAddress = tx.from_address || tx.wallet_address`；字符串则 `traders.add(fromAddress.toLowerCase())`。
7. 任意异常 catch：`console.warn(\`获取代币 ${addr.slice(0,10)}... 早期交易者失败:\`, error.message)` + 返回空 `Set`。
8. `generateProfiles` 的延时/批处理/DB 保存见 `web-server-core.md` §10.1（每批 5 币、批间 2000ms、币间 500ms、保存批 100/100ms、进度 2/5/10/≤85/88/100）。

### 7.3 被排除服务对客户端的引用（不迁调用方）

- `src/narrative/utils/ave-social-fetcher.mjs:48-49`（叙事排除）、`src/trading-engine/pre-check/SameNameTokenService.js`、`StrongTraderPositionService.js`（legacy preBuy 排除）也 import 本客户端；**不迁移这些调用方**，本 spec 仅保证客户端同源契约完整。

---

## 8. Rust 实现建议与 fixture 录制清单

### 8.1 Rust 结构（`richer-web::services::ave_client`，零网络纯逻辑 + 生产 adapter）

```text
services/ave_client/
  mod.rs                  // AveClient trait（17 路由方法 + get_early_traders_deps）、AveApiError{message, code:Option<i64>}
  base.rs                 // BaseAveAPI：base_url/timeout_ms/api_key；纯请求构造（method,path,query pairs,headers,body_json）+ 错误分类纯函数
  token.rs / tx.rs / kline.rs / wallet.rs // 各方法的参数校验/响应解析纯函数（Value in → Value out，保持键/数组顺序语义）
  http.rs                 // HttpFetch trait（stub 注入）+ 请求/响应 DTO；生产 adapter（reqwest 或 hyper，仅此文件允许外部网络/tokio）
```

- **错误模型**：`AveApiError { message: String, code: Option<i64> }`（name 固定 `AveAPIError`）；`Display` = message；HTTP 响应 `{success:false,error: message}`。参数校验原生错误也统一为 message-only `Error`（code=None，`name='Error'`）。Rust 的 `HttpFetch` 适配层需把传输结果归类为与 axios 对齐的四种输入：`Ok { status, body_text }`（2xx）/ `HttpStatus { status, body_text }`（非 2xx，用于拼 `error.message` 由调用方按 axios 语义给 `Request failed with status code N` 或上游 message）/ `Transport { code: Option<String>, message: String }`（超时 `ECONNABORTED`/`timeout of <n>ms exceeded`）/ `Config { message }`；再由纯错误映射产出 AveAPIError 文案（§2.3）。
- **JS 语义工具**：`richer-core::jsnum`（`parseFloat`/`parseInt`/`Number`/`String(number)`/`toFixed`/NaN/±Infinity/-0 语义）；`||` 默认值按「JS falsy」判断（`null/undefined/false/0/-0/0.0/''/NaN`）；`Value` 到 `String` 的 JS 字符串化；对象键序（`serde_json` 启用 `preserve_order`/`IndexMap`）仅用于响应透传（README 说对象键序无关，但 `getPlatformTokens` 额外键复制与 `prices` 键序在 fixture 中仍按 JS 录制；数组顺序敏感）。
- **时间/超时**：`timeout_ms` 由调用方传入（路由默认 `config.ave.timeout || 30000`；search 与 `/api/wallet/query` 固定 30000）；超时由 adapter 强制（`reqwest::ClientBuilder::timeout` 或 `tokio::time::timeout`）。
- **禁止**：客户端内加缓存/重试/限流（保持 JS 零缓存零重试）；禁止在纯逻辑模块直接 `reqwest`（trait 注入，测试零网络）。
- 依赖：`richer-core`（jsnum）、`richer-config`（config/default.json `ave`、env）；生产 adapter 可用 `reqwest`/`hyper`+`tokio`（O-15 CLOSED，切片报告列精确版本/许可证/传递依赖交 QA）。

### 8.2 Fixture 录制清单（`rust/fixtures/web/w8/ave_client/`，stub HTTP，零网络）

统一 schema（建议 `ave-http-case/v1`）：`{schema,id,method,target(args),stub:{kind:'response'|'http_error'|'transport_error'|'config_error', status?, body?, code?, message?}, expect_request:{method,path,query_pairs:[[k,v],...]|query_string?,headers_subset,body_json?}, expect_result?, expect_throw?:{name,message,code?}}`。由 JS 录制器用 stub axios adapter（替换 `this.client.defaults.adapter` 或 stub axios response/error）产出；Rust 对拍器用同一 schema 驱动纯逻辑 + fake `HttpFetch`。**断言**：每个 case 同时断言请求（HTTP method、URL path、query key 顺序与逐字节串、关键头子集、body JSON）、结果/抛错（message/code）；对每条请求验证 timeout 值传参（录制 `request_config.timeout`）。

必录清单（至少）：

1. **BaseAveAPI**：  
   `headers_with_key`（`X-API-KEY` + `Accept:'*/*'`）；`headers_no_key`（空自定义头）；`http_error_with_data_message`（400/500 + `{message:'bad'}` → `API请求失败: 400 - bad`, code=400）；`http_error_string_body`（body 非对象 → `... - Request failed with status code 500`）；`transport_error_code`（`ECONNREFUSED` → `网络请求失败: ECONNREFUSED - connect ECONNREFUSED ...`）；`transport_error_no_code`；`timeout_30000`（`网络请求失败: ECONNABORTED - timeout of 30000ms exceeded`）；`config_error`；`body_error_object`（HTTP 200 `{error:'quota'}` → `AVE API 错误: quota`, code=400）；`body_error_array/object`；`invalid_json_string_response`（200 body `'<html>'` → 无错、走默认空数据，各方法按 3–6 验证一次）；`result_data_undefined`（`{}` → 默认空）。
2. **Token**：  
   `platform_tokens`: tag 真/空；chain 空；limit 100/50/'100' 传输差异；orderby 空；全字段默认（空对象元素）；额外字段（twitter/website）复制保序；null 元素 TypeError（记录 `$jsThrow:{type:'TypeError', jsOnly:true}` 或标 `error_status_only`）。  
   `token_detail`: 完整 token+pairs；`data.token` 缺失→全 `'0'/''` 默认；`is_audited` 字符串/缺省/非数；`token.launch_at` 数字；`pairs` 非数组元素；`String(x||0)` 对 0/null/负/小数；`parseInt` 对 `'12abc'`/null。  
   `prices`: `tokenIds` 校验（空/201 个/非数组前置路由不达）；body JSON 键序与值；响应多键 + 缺字段默认；`token_id` 回退 key；`result.data` 缺失。  
   `top_holders`: `data` 数组 / `{holders:[...]}` / 其它；`limit=100` 不带 query、50 带 query；`limit=101` 校验错；40 键映射默认值（含 `first_purchase_time:null`）。  
   `contract_risk`: 62 键默认（空对象）与混合类型（含 `dex`/`ai_report` 对象原样）；非对象 truthy 值保留。  
   `search`: keyword trim 入 query；空/空白/非字符串校验；limit=300/301（300 合法带 query、301 抛）；chain null 不带；orderby null 不带；42 键映射（确认无 token_address/launch_at）。
3. **Tx**：  
   `swap`: pairId 校验（空/空白/非字符串）；limit=10/100/301；fromTime 0/'0'/null；toTime；sort asc/desc/''/bad；`data.txs` 数组 / `data` 数组 / `data` 其它 / 空；safeFloat/safeInt 对 `''`/`'--'`/null/`'abc'`/`undefined`/`true` →（NaN 字段以 `$jsNumber:'NaN'` 表达，HTTP JSON 变 null）；元素 null 跳过（warn）；23 键完整。  
   `liquidity`: type 四合法+非法+`''`；fallback 链（`transaction` vs `tx_id`、`tx_time` 0 vs `time`、`amount0` 0 vs `token0_amount`、`pair_id` vs `pair`、`wallet_address` vs `from_address`）；16 键。  
   `address_tx`: 三必填校验（各缺失/空白）；`pageSize` 100/101；`from_time/to_time/last_id` truthy 省略规则；响应 `has_more`/`next_cursor` 缺省/0/false；13 键；`data` 非数组对象 TypeError。
4. **Kline**：  
   `kline_data`: tokenId 校验（空/空白/非字符串）；interval 1/5/15/30/60 合法、0/61/'5'/2 非法（文案列全）；limit=1000/1001；query `interval`/`limit` 恒带顺序；响应 `points` 缺省/数组、`total_count` 0 缺省、`interval` 响应 0 回退、`target_token_id` 回退 tokenId。  
   `latest_price`: 正常 `points[0]` 六元素/短数组（undefined 键省略）；`points` 空/缺失 → `无法获取代币 <id> 的价格数据`；tokenId 校验。
5. **Wallet**：  
   `pnl`: 校验四分支；fromTime/toTime -1/0/null/'0'；pageSize 恒带；lastId 真值；17 键默认（含时间 `'0001-01-01T00:00:00Z'`、`account_address` 回退链、safeFloat/Int 语义）。  
   `info`: 校验；query trim；13 键映射（含 `wallet_chain_info` 默认 []、wallet_address/chain 返回原参非 trim）。  
   `tokens`: 校验；query 8 键顺序与 camelCase `pageSize`/`pageNO`、布尔 `hide_sold=false` 等字符串；24 键映射；空头项跳过。  
   `smart_wallets`: 校验；query 3 键；25 键映射（字符串字段原值透传，不做 String 强转）。  
   `wallet_query`（路由层）：两请求并发顺序 [walletinfo, walletinfo/tokens]（`Promise.all` 数组序）；`getWalletTokens` 参数 `balance_usd`/`desc` 默认 pagination；`raw` 回显同对象。
6. **getEarlyTraders 调用链**（fake DB + stub AVE）：无 key 空 Set 零请求；token 缺 launch_at 空 Set；平台判定（DB 优先 / main_pair 后缀 `_fo` / `_iportal` / 默认 fourmeme / main_pair 缺失空 Set）；pairId 拼接；3 分钟窗与 10 页分页（300 满页继续，`currentToTime=末笔 time`；<300 停；0 条停；10 页上限）；from_address/wallet_address 提取与 lower 去重；任一步异常空 Set（不阻断）。

### 8.3 测试名建议

`web::w8::ave_base_error_matrix`、`web::w8::ave_token_platform_mapping`、`web::w8::ave_token_detail_mapping`、`web::w8::ave_token_prices_body_and_mapping`、`web::w8::ave_token_top_holders_shapes`、`web::w8::ave_token_contract_risk_defaults`、`web::w8::ave_token_search_query_rules`、`web::w8::ave_tx_swap_query_and_parse`、`web::w8::ave_tx_liquidity_fallbacks`、`web::w8::ave_tx_address_pagination_shape`、`web::w8::ave_kline_validation_and_latest`、`web::w8::ave_wallet_pnl_info_tokens_smart`、`web::w8::ave_wallet_query_parallel_order`、`web::w8::ave_early_traders_chain`。

---

## 9. 范围、已知非确定性与偏离候选

1. **范围**：本 spec 只锁客户端**代码契约**（请求构造/错误文案/响应映射）；不承诺上游 AVE 服务当前字段/可用性与额度（外部服务变更不在迁移对拍内）。W8 测试/fixture 全部 stub HTTP 零网络；**不在本地/182 真调 AVE**（避免烧配额、符合「本地不跑重查询」）。`/api/wallet-analysis/generate-profiles` 后台任务真跑依赖 AVE 配额，验收仅用 stub。
2. **停用/可达性**：`getChainNewTokens`/`getAllChainNewTokens`/`getTrendingTokens`/`formatKlinePoints`/`getWalletPnLSummary`/`getWalletTopHoldings`/`getWalletBestPerformers` 未被 W8 30 路由调用；可选实现，不要求 W8 fixture。`ave-tx-test` 页面调用的 15 个 `/api/ave-*` 均在有路由调用清单（§7.1）内。
3. **已知非确定/难以逐字**（fixture 标记，登记 **DIV-M6-005 候选**「AVE 客户端畸形响应 JS 运行时异常文案不逐字」）：
   - 映射阶段 JS TypeError（如 `Cannot read properties of null (reading 'total')`、`data.map is not a function`、`pairsData.map is not a function`、`data is not iterable`）及 `JSON.parse` 在 axios 拦截器外不触发（axios 默认静默）；Rust 对同类畸形输入返回 500 `{success:false,error:<Rust 错误文案>}`，**只保证 HTTP 状态/成功键/无崩溃**，不逐字对拍 V8 运行时异常文本——这些输入属上游违约/配置错误路径，正常形状逐位对拍。
   - axios 默认头（`User-Agent`/`Accept-Encoding`/`Content-Length`）不入严格契约；请求头只对 `X-API-KEY`/`Accept`/`Content-Type` 子集断言。
   - axios 未明确 `validateStatus` 对 304 等边界按 axios 默认；fixture 覆盖 200/400/401/403/404/429/500/502。
   - `String(number)` 科学计数法边界（极大/极小）按 `richer-core/jsnum` 既有 JS 语义；fixture 至少含常规整数/小数/负数。
   - `NaN` 在对象映射后经 HTTP JSON 序列化变 `null`（`JSON.stringify(NaN) === 'null'`）；Rust HTTP 序列化层必须对 f64 NaN/±Infinity 输出 `null`（`serde_json` 默认会报错/按策略，需用自定义 serializer 或先转 `Null`）。

---

## 10. 修订记录

| 版本 | 日期 | 变更 |
|---|---|---|
| rv1 | 2026-12-25 | 初稿：按 QA M6 B7/OQ-18 补 `src/core/ave-api/*` 完整内部契约（BaseAveAPI/错误分类/4 类客户端全部方法/字段映射/边界/getEarlyTraders 调用链）+ Rust 结构与 stub HTTP fixture 录制清单。同步 `web-server-core.md` rv2 §10.2/§10.3。 |
| rv1-note | 2026-12-25 | 实现注记（分支 `feat/m6-w4-shared-case-collection`，待 QA）：**W8-R1 已修**——嵌套对象参数父键空白 trim 对齐 axios `toFormData`（visitor 当前键 trim、递归 path 追加原始键：`{" a ":{" b ":1}}`→`+a+%5Bb%5D=1`）；**W8-N3 留档**——上游响应 JSON 含 `1e400` 等非有限数字字面量时 JS `JSON.parse`→Infinity 与 Rust serde_json 拒绝解析的差异（4 例：base 1 + token 3），属上游违约数据，需整链 JsVal/Infinity 改造，建议并入 DIV-M6-005 注记口径；**W8-N4 留档**——`/api/wallet/query` 顺序调用（JS `Promise.all` 并发），发起顺序/成功响应/错误优先级保持，改并发会与 FakeAveHttp 固定 stub 顺序冲突；**W8-N6 客户端三项已闭合**（`tokenIds` 严格 `===0`、`points.length` JS 关系比较、字符串响应 UTF-16 迭代），余 `stats` 原型键/primitive 元素索引键字节序属合成域留档。 |
