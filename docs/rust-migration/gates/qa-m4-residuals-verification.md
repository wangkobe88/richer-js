# QA 独立复验报告：M4 残余修复（DIV-M4-006 TokenManager2 可配 / N15 curl 1xx 解析 / Web N-2 NoNetworkHttp 脱敏 / O1–O2 ABI 对照）

- **角色**：rm-qa（独立复验，不依赖提交方自测结论）
- **验证对象**：main 提交 `c99bc5003f2760983441c6d29899e87ed42ebe11`（双父合并 `4bf7023ec` + `0991c6056`；`0991c6056` = 分支 `fix/m4-residuals-tm2-stdout`，其父提交 `b6ce31771`；提交标题 `fix(rust-collector,rust-supabase,rust-web): DIV-M4-006 configurable TokenManager2 + curl 1xx parsing (N15) + web NoNetworkHttp redaction (N-2) + ABI width masks`）
- **复验基线文档**：`docs/rust-migration/gates/qa-m4-prod-adapters-reverify.md`（§5 N15 / O1 / O2 与 §2 观察）、`docs/rust-migration/gates/qa-m6-web-curl-safety-verification.md`（§2.4 N-2）、`docs/rust-migration/divergence.json`（DIV-M4-006，仍 `pending-lead`，本提交未改）
- **范围限定**：**仅复验上述 4 项残余修复**（DIV-M4-006 adapter 配置、N15 `parse_curl_stdout`、Web N-2 `NoNetworkHttp`、O1/O2 ABI 对照与修复）。**不构成 M4 Gate 4 完成，也不构成 M6/M5 验收**；未做真实 ANKR/182 影子对拍。
- **隔离方式**：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m4-residuals c99bc5003`；全部检查/测试在快照内执行；未改 main、未 push、未触碰 Desktop 仓库。复验期间本地 main 引用由并发会话推进（观察到 `556c31c99` 及 `66952938e`），与本报告无关、未被本 QA 改动。
- **零真实外网 / 零真实 DB / 零真实 key**：cargo 全程 `--offline`；所有 HTTP/JSON-RPC/curl 探测仅 `127.0.0.1` loopback；ethers 探针为本机已安装 6.16.0（`/private/tmp/qa-w5-deps/node_modules/ethers`）；未打印 secret。
- **环境**：macOS Darwin 24.1.0（ProductVersion 15.1.1，arm64）；Node `v23.4.0`；系统 `curl 8.9.1`（OpenSSL/3.0.16, nghttp2/1.57.0）；`rustc 1.100.1 (20ddd0171 2026-11-25)`；`cargo 1.100.1 (3acc79c0c 2026-11-05)`；快照 HEAD `c99bc5003f2760983441c6d29899e87ed42ebe11`。
- **临时文件**：独立 probe 以未跟踪测试文件加入快照运行，测后全部删除；`git status --short` 为空、`git diff --stat` 无输出（生产/已跟踪文件零改动）。

---

## 0. 结论摘要

**结论：PASS（scope-limited：4 项残余修复；不构成 M4 Gate 4）。**

| # | 验证项 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | DIV-M4-006 TokenManager2 配置化 | **PASS（附 N）** | `CurlRpc::token_manager_v2` 默认 `FM_DEFAULT_TOKEN_MANAGER_V2`；`collector_rpc_for_platform` 读平台 section `contracts.tokenManagerV2`（小写化/trim，缺失/空白/非字符串回默认）；生产 CLI `ProductionPortsFactory` 逐平台 `merged_ws_config`（default+实验浅合并）→ `production_rpc_factory` → `collector_rpc_for_platform`；loopback 真 curl 实测 default/custom/blank 的 `to` target 与 `_tokenInfos(address)` calldata（`0xe684626b…`，与 ethers 6.16.0 一致）；JS `lowerAddr`/浅合并语义核对；外盘 `prod_evm_rpc` 与 `backfill-token-creates` 不调用 `tm2_token_infos` |
| 2 | N15 `parse_curl_stdout` 1xx/重定向 | **PASS（附 N-R1）** | 签名改 `Result` 且 `run_curl_raw` 传播；全部 1xx 跳过（101 明确报错），301/302/303/307/308 带非空 Location 跳过、无/空 Location 作为最终响应，仅 1xx/重定向无最终块、截断、非法状态行均 fail-loud，body 以 `HTTP/` 开头不误判；独立原始 TCP + 真 curl 8.9.1 矩阵与 raw stdout 对照通过；发现非阻断边界：curl 8.9.1 `-L` 对 300/304 等任意 3xx+Location 也会跟随，parser 仅跳 5 个标准码（见 N-R1） |
| 3 | Web N-2 `NoNetworkHttp` 脱敏 | **PASS** | `NoNetworkHttp::get` 固定文案 `HTTP fetch adapter 未接入（richer-web）`（不插值 URL/header）；独立 probe 注入含 secret URL/headers 确认 Message/Debug 无泄漏；生产 `richer_web` 二进制仍接 `CurlHttpFetch`（源码锁测试 + 独立源码核对）；默认 `WebAppState` 仍为 `NoNetworkHttp`（测试/内嵌） |
| 4 | O1/O2 ABI 与 ethers 6.16.0 对照 | **PASS（附 N-R2）** | ethers 6.16.0 源码 + 本机 Node 探针确认 `BooleanCoder.decode = !!readValue()`、`NumberCoder.decode = mask(readValue, size*8)`、`AddressCoder.decode = getAddress(toBeHex(value,20))`（高 12 字节非零报错）、String 尾随忽略/offset0 len0 为空串/未对齐拒绝；Rust `slot0`/`observations` 全 32 字节非零 bool、uint160/112/128/8 掩码、Address 高 12 字节拒绝均与 ethers 一致且合法向量不变；保留严格项（`abi_decode` Bool 仅 0/1、固定字 RPC 解码器精确 word 数拒绝尾随）如实留档 |
| 5 | 自动化测试 / 警告 / 静态扫描 | **PASS** | 三 crate（richer-supabase/collector/web）**50 result lines（47 测试二进制 + 3 doc-test 空套件）/ 350 passed / 0 failed / 0 ignored**；四 crate（+richer-engine）**98 result lines（94+4 doc）/ 820 passed / 0 failed / 0 ignored**；`prod_adapters` 38、`curl_transport` 9、`w7_unit` 11、`m5_prod_adapters` 30；`RUSTFLAGS="-D warnings" cargo check --tests` exit 0（0 警告）；改动生产文件禁用模式 0 命中；无 Cargo 变更/无新增 crate |
| 6 | tamper 反证 | **7/7 被捕获** | T1 固定 tm2 默认、T2 仅跳 100、T3 NoNetworkHttp 回显 URL、T4a 去 uint160 掩码、T4b observations bool 低 64 位语义、T5 重定向一律跳过（不看 Location）、T6 去掉 Address 高 12 字节拒绝 —— 均被判 FAIL；逐项恢复后全绿（最终 98/820/0/0） |
| 7 | 诚实核对 / 残余 | **PASS（附 N）** | `divergence.json` 未改（DIV-M4-006 仍 pending-lead）；文档/提交说明未宣称 M4 Gate 完成；seam 限制、严格 malformed 项、未做真实 ANKR/182 均如实记录；发现 N-R1..N-R8 非阻断项 |

---

## 1. 环境与快照

```bash
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m4-residuals c99bc5003
git -C /private/tmp/qa-m4-residuals rev-parse HEAD
# c99bc5003f2760983441c6d29899e87ed42ebe11
git -C /private/tmp/qa-m4-residuals show -s --format='%H%n%P%n%s' c99bc5003
# c99bc5003f2760983441c6d29899e87ed42ebe11
# 4bf7023ec32d1579f5dc93d465a260fc88f4987a 0991c60560ebc0df1421a9ad880f3311f59ada72
# fix(rust-collector,rust-supabase,rust-web): DIV-M4-006 configurable TokenManager2 + curl 1xx parsing (N15) + web NoNetworkHttp redaction (N-2) + ABI width masks
```

- `0991c6056` 父提交 = `b6ce31771`（README/§15.6 所写分支基线）；`git merge-base --is-ancestor b6ce31771 4bf7023ec` 成立，合并后内容一致（`git diff 4bf7023ec c99bc5003` 12 files，+708/-48）。
- 复验期间本地 main 被并发会话推进（先见 `556c31c99`，后见 `66952938e`）；本 QA 未对 main 做任何写操作。
- 快照内无未跟踪 `config/strategy-packs`；本次指定测试集不依赖它（richer-cli 仅额外跑单个不依赖该目录的测试，见 §5）。

---

## 2. 逐项验证

### 2.1 DIV-M4-006：TokenManager2 配置化

**JS 基线核对（源码）**

- `src/trading-engine/implementations/FourMemeWssTradingEngine.js:1249-1255`：`_mergedWsConfig()` = `{...baseConfig[section], ...experiment.config[section]}`（section 级浅合并）；`_createCollectors()` 对每平台 `sectionCfg = {...baseConfig[p.section], ...experiment.config[p.section]}` 传入 collector。
- `src/collectors/fourmeme-ankr-ws-collector.js:104-105,128-130`：`lowerAddr(a) = (a || '').toLowerCase()`；`this._tokenManagerV2 = lowerAddr(contracts.tokenManagerV2)`。
- `src/collectors/fourmeme-ankr-ws-collector.js:78-80,937-955,1338`：`TM2_TOKEN_INFOS_ABI` = `function _tokenInfos(address) view returns (... uint256 maxRaising ...)`；`_tm2Contract = new ethers.Contract(this._tokenManagerV2, TM2_TOKEN_INFOS_ABI, _pcsProvider)`；`_fetchLaunchPriceBnb` 调 `this._tm2Contract._tokenInfos(token)`。
- `config/default.json:81`：`fourmemeWs.contracts.tokenManagerV2 = "0x5c952063c7fc8610FFDB798152D69F0B9550762b"`，与 Rust `FM_DEFAULT_TOKEN_MANAGER_V2` 同值（常量保留混合大小写，`collector_rpc_for_platform` 路径下经 `with_token_manager_v2` 转小写）。

**Rust 实现与装配核对（源码）**

- `rust/crates/richer-collector/src/rpc.rs:597-660,890-895`：`CurlRpc` 新增 `pub token_manager_v2: String`；`CurlRpc::new` / `with_transport` 初始化为 `FM_DEFAULT_TOKEN_MANAGER_V2`；`with_token_manager_v2` trim 后为空回默认常量，否则 `to_ascii_lowercase()`；`tm2_token_infos` 的 `eth_call` target 改用 `self.token_manager_v2`；所有其它 builder（`with_helper_url` / `with_logs_url` / `with_quote_backfill_*` / `with_token_create_backfill_*` / `with_helper_transport` / `with_logs_transport` 等）为 `mut self` 原地修改，不重建字段、不丢弃该配置（审计 `Self {` 仅 new/with_transport 两处）。
- `rust/crates/richer-collector/src/adapters.rs:213-260`：`collector_rpc_from_env` 无 config 参数（默认常量，作为 seam 基线）；`collector_rpc_for_platform(env, platform, full_config)` 取 `full_config[platform.section_key()]`，读 `contracts.tokenManagerV2` 字符串并 `with_token_manager_v2`；非对象/非字符串/缺失不覆盖（保留默认）。
- `rust/crates/richer-collector/src/collector_host.rs:435-445`：`production_rpc_factory(env, full_config)` 返回 `|p| collector_rpc_for_platform(&env, p, &full_config)`；`CollectorRuntime::build` 使用注入 `rpc_factory` 并同时把 `full_config` 交给 `Collector::new`（WSS 订阅地址与 tm2 同源）。
- `rust/crates/richer-cli/src/engine.rs:919-958`：生产 `ProductionPortsFactory::build`（非 dry-run）对每平台 `merged_ws_config(&self.base_root, p.section_key(), Some(&config))` 生成 `full_map` → `full_config`，传给 `production_rpc_factory(collector_env.clone(), full_config.clone())`；`base_root` 来自 `load_prod_base_config("config/default.json")`（`engine.rs:1133-1147`）。`merged_ws_config`（`richer-engine/src/config.rs:231-247`）为 section 级浅合并（实验 `contracts` 整体替换 base `contracts`，与 JS spread 一致）。
- 外盘/回填：`rust/crates/richer-collector/src/external_market/prod.rs:664-665` `prod_evm_rpc` 用 `CurlRpc::new(http_url)`，外盘 `EvmRpc` trait（`pool_discovery.rs:103-123`）无 `tm2_token_infos`；生产 `tm2_token_infos` 调用点仅 `collector.rs:2153,2165`（Fourmeme TokenCreate 路径）。`backfill_token_creates.rs:28+` 用 `CurlRpc::new(default_rpc_url)` 走 getBlockNumber/getLogs/getBlockByNumber，不调用 tm2；其 `cli.rs:263` 硬编码默认 TM2 作为 getLogs 地址过滤（与 JS `scripts/backfill-token-creates.cjs:74` 读 `config/default.json` 的默认值一致，不支持自定义 TM2，见 N-R4）。
- 提交未改 `docs/rust-migration/divergence.json`（`git diff 4bf7023ec c99bc5003 -- docs/rust-migration/divergence.json | wc -l` = 0；DIV-M4-006 仍 `pending-lead`）。

**独立 probe（临时测试 `_qa_m4_tm2_abi_probe.rs`，已删除；loopback 真 curl + scripted）**

- 配置解析矩阵：`collector_rpc_from_env` 默认 = `FM_DEFAULT_TOKEN_MANAGER_V2`；`collector_rpc_for_platform` 对 `{}` / `fourmemeWs:{}` / `contracts:{}` / `""` / `"   "` / `null` / `123` 全部回默认；自定义混合大小写 `0x…00A1` → `0x…00a1`；带首尾空格的合法地址 → trim+小写；`config/default.json` 实际值 → 小写；实验覆盖 section（浅合并后 `contracts` 替换）→ 自定义小写。
- seam：`CurlRpc::new`、`with_transport` 默认常量；`with_token_manager_v2("   ")` 回默认；`production_rpc_factory(EnvConfig::new(), cfg_custom)` 构造成功（无 I/O）。
- loopback 真 curl 三次调用（default/custom/blank）抓包结果：

```text
PROBE_TM2_CALL default target=0x5c952063c7fc8610FFDB798152D69F0B9550762b decoded=ok
PROBE_TM2_CALL custom target=0x00000000000000000000000000000000000000a1 decoded=ok
PROBE_TM2_CALL blank target=0x5c952063c7fc8610FFDB798152D69F0B9550762b decoded=ok
PROBE_TM2_WIRE req0 to="0x5c952063c7fc8610FFDB798152D69F0B9550762b" data="0xe684626b00000000000000000000000000000000000000000000000000000000000000c1"
PROBE_TM2_WIRE req1 to="0x00000000000000000000000000000000000000a1" data="0xe684626b00000000000000000000000000000000000000000000000000000000000000c1"
PROBE_TM2_WIRE req2 to="0x5c952063c7fc8610FFDB798152D69F0B9550762b" data="0xe684626b00000000000000000000000000000000000000000000000000000000000000c1"
PROBE_TM2_ALL_OK
```

- calldata/selector 与 ethers 6.16.0 `Interface.encodeFunctionData('_tokenInfos', [token])` 输出逐字节一致：selector `0xe684626b`、参数 word 为地址左补零；method=`eth_call`、params[1]=`latest`；返回值按 13 词解码（base/quote/maxRaising=999 正确）。

**结论**：PASS（配置读取、优先级/小写、默认/空白、生产装配、calldata/target 均正确；残余见 N-R3/N-R4）。

---

### 2.2 N15：`parse_curl_stdout` 1xx/重定向/错误语义

**实现与调用方审查**

- `rust/crates/richer-supabase/src/curl_transport.rs:183-247`：签名改 `Result<(u16, headers, body), String>`；规则：循环解析头块 → 状态行 `split_whitespace().nth(1)` 解析 `u16` 且限定 `100..=999` 否则 Err → 头键小写/value trim；`101` 立即 Err（文案含 `101`）；`100..=199` 跳过（头不泄漏到最终）；`301/302/303/307/308` 仅当存在 `location` 且值 `trim()` 非空才跳过；否则作为最终块返回 `(code, block_headers, remaining_data)`；头块无空行终止 → Err；循环结束但未返回最终块：`saw_header_block` 真 → 「缺少最终 HTTP 响应块」，假 → 「缺少 HTTP 响应头」。
- 调用方：`run_curl_raw`（`curl_transport.rs:315`）`parse_curl_stdout(out.stdout)?` 向上传播；`SafeCurlTransport` / `HttpTransport`、`richer-engine` `prod::curl_http` 重导出、`richer-collector` `adapters.rs` 重导出均随之返回 `String` 错误；生产无其他直接调用。`m5_prod_adapters.rs` 测试适配仅把两处解构改为 `.unwrap()`（输入为合法 100+200 / 206，合理）。
- 既有行为变化核对：仅「无 HTTP 头/截断头/非法状态/仅 interim」由旧的伪造 `status=500` 改为 `Err`（fail-loud）；正常 200/4xx/5xx、LF-only、多段重定向、body 以 `HTTP/` 开头、最终头后 verbatim body 均保持。所有下游消费方（`HttpJsonRpcTransport`、collector/engine PostgREST、engine prod adapters）都要求 2xx，旧 500 同样进入错误路径，无静默数据变化。

**独立 probe（临时测试 `_qa_m4_n15_probe.rs`，已删除；原始 TCP loopback + 真 curl 8.9.1）**

纯解析矩阵（全部通过）：

- 100/102/103/199 链 + 200：status=200、body=`ok`、仅最终头（`x-final`、`content-length`），interim 头不泄漏。
- 101 → Err `HTTP 101 Switching Protocols 不支持（curl 普通 HTTP 传输）`。
- 301/302/303/307/308 带非空 Location（含混合大小写 `LoCaTiOn`）→ 跳过至下一块 200，body=`ok`。
- 同 5 码无 Location / `Location: `（空）/ `Location:    `（全空白）→ 作为最终响应返回原状态码与 body；300/304/305/306 按 parser 规则作为最终响应（另见 N-R1 与 curl 差异）。
- malformed：空、`garbage\r\n\r\nbody`、状态行无空行终止、截断重定向头、`abc`/`99`/`1000`/`0` 非法状态码、仅 103、仅 302+Location、100 后 307+Location 无最终块、LF 仅 100 → 全部返回明确 Err。
- 正常：200、404、500（body=`HTTP/1.1 200 Fake\r\n\r\nbody` 不被误解析）、206 LF-only（保留 `content-range`）、200 空 body、100 后 200 且 body 以 `HTTP/1.1 302 Fake` 开头、HTTP/1.0、HTTP/2、小写 `http/1.1`、二进制 body（含 NUL/CRLF/嵌 `HTTP/1.1 999`）均正确。

loopback 真 curl 实测（`run_curl_raw`，每例校验连接数与路径；全部通过）：

```text
PROBE_N15_CURL 100+200 status=200 conns=1
PROBE_N15_CURL 102+200 status=200 conns=1
PROBE_N15_CURL 103+200 status=200 conns=1
PROBE_N15_CURL 199+200 status=200 conns=1
PROBE_N15_CURL 302-no-location status=302 conns=1
PROBE_N15_CURL 302-empty-location status=302 conns=1
PROBE_N15_CURL 300-no-location status=300 conns=1
PROBE_N15_CURL 304-no-location status=304 conns=1
PROBE_N15_CURL 301+location status=200 conns=2 path2="GET /next HTTP/1.1"
PROBE_N15_CURL 302+location status=200 conns=2 path2="GET /next HTTP/1.1"
PROBE_N15_CURL 303+location status=200 conns=2 path2="GET /next HTTP/1.1"
PROBE_N15_CURL 307+location status=200 conns=2 path2="GET /next HTTP/1.1"
PROBE_N15_CURL 308+location status=200 conns=2 path2="GET /next HTTP/1.1"
PROBE_N15_CURL_ERR 101 => curl 传输中断（exit 52） (conns=1)
PROBE_N15_CURL_ERR 1xx-only => curl 传输中断（exit 52） (conns=1)
PROBE_N15_CURL_ERR 3xx-only-loc => curl 传输中断（exit 52） (conns=2)
PROBE_N15_CURL_ERR truncated-header => curl 输出响应头不完整（缺少空行终止） (conns=1)
```

真 curl 8.9.1 raw stdout 对照（`curl -sS -i -L --noproxy * -m 3 <loopback>` 输出直接喂 `parse_curl_stdout`）：

```text
PROBE_N15_RAW_CURL 102+200 blocks=2 stdout="HTTP/1.1 102 Processing\r\nX-Interim: 102\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"
PROBE_N15_RAW_CURL 103+200 blocks=2 stdout="HTTP/1.1 103 Early Hints\r\nLink: </x>\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"
PROBE_N15_RAW_CURL 302-no-location blocks=1 stdout="HTTP/1.1 302 Found\r\nContent-Length: 3\r\n\r\nabc"
PROBE_N15_RAW_CURL 302+location blocks=2 stdout="HTTP/1.1 302 Found\r\nLocation: /next\r\nContent-Length: 0\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"
PROBE_N15_RAW_CURL_ALL_OK
```

**新发现 N-R1（非阻断，见 §6）**：curl 8.9.1 `-L` 对任意 3xx（实测 300..308 与 399）只要带非空 Location 就跟随；parser 只跳过 301/302/303/307/308，300/304/305/306/399 被当最终块。实测 300+Location：

```text
PROBE_N15_CURL_300_LOC_FINDING curl_followed_conns=2 raw_blocks=2 parser_status=300 parser_body_prefix="HTTP/1.1 200 OK\r\nContent"
```

当前所有消费方均非 2xx 即报错，故为 fail-loud，无静默错数据/无密钥泄露；不影响 N15 明确列出的 5 个重定向码及无/空 Location 行为。另：`curl_loopback_101_fails_loud` 在 curl 8.9.1 下由 curl exit 52 触发（文案含 `curl`），parser 101 分支由纯解析测试与独立 probe 覆盖（N-R6）。

**结论**：N15 要求项 PASS（不构成 Gate；N-R1 为非阻断新发现）。

---

### 2.3 Web N-2：`NoNetworkHttp` 脱敏

- 实现（`rust/crates/richer-web/src/w7/api_status.rs:59-72`）：`NoNetworkHttp::get` 参数 `_url`/`_headers`/`_timeout_ms` 全部忽略，固定返回 `FetchError::Message("HTTP fetch adapter 未接入（richer-web）")`，无 URL/header/apidance key 插值。
- 接线：`src/app.rs:102` 默认/测试 `WebAppState::new` 仍 `Arc::new(NoNetworkHttp)`；`src/bin/richer_web.rs:81` 生产二进制 `.with_http_client(Arc::new(CurlHttpFetch))`（另 `CurlAveHttp` / `PostgrestCurlDb` 不变）。
- 既有测试：`rust/crates/richer-web/tests/w7_unit.rs:839-875` 新增 `w7_no_network_http_error_never_echoes_url_or_headers`（secret URL/header/bearer + `https://`/`apidance`/`apikey`/`Authorization` 全不出现）与 `w7_production_binary_still_wires_curl_http_fetch`（源码锁 `include_str!("../src/bin/richer_web.rs")`）；两测全绿。
- 独立 probe（临时 `_qa_m4_n2_probe.rs`，已删除）：4 组输入（apidance secret URL + 双 header、evil URL query/fragment + X-API-KEY、空 URL、裸 secret 文本）均返回精确固定文案；Message 与 `Debug` 输出均不含 `SECRET`/`https://`/`apidance`/`evil.example`/`apikey`/`Authorization`/`X-API-KEY`/`Bearer`/`token=`；独立源码断言生产二进制含 `.with_http_client(Arc::new(CurlHttpFetch))` 且不含 `NoNetworkHttp`，`app.rs` 默认 stub 仍在。
- 其它 web curl 实现（`CurlHttpFetch::parse_curl_response`、`db_http.rs` 等）本提交未改，不属 N-2 范围。

**结论**：PASS。

---

### 2.4 O1/O2：ABI 与 ethers 6.16.0 对照

**ethers 6.16.0 源码依据**（`/private/tmp/qa-w5-deps/node_modules/ethers/src.ts/abi/coders/` 与 `address/address.ts`、`utils/maths.ts`）：

- `boolean.ts`：`decode(reader) { return !!reader.readValue(); }` —— **任意非零 32 字节 word 为 true**（并非旧报告猜测“拒绝 2”）。
- `number.ts`：`decode(reader) { let value = mask(reader.readValue(), this.size * 8); if (this.signed) value = fromTwos(value, this.size * 8); return value; }` —— 无符号按 ABI 位宽**低 mask**；有符号先 mask 再二补符号扩展。
- `address.ts`：`decode(reader) { return getAddress(toBeHex(reader.readValue(), 20)); }`；`maths.ts toBeHex` 对 `width=20` 断言 `40 >= hex.length` 否则 `NUMERIC_FAULT "value exceeds width (20 bytes)"` —— **高 12 字节非零拒绝**。
- `string.ts` + `bytes.ts` + `abstract-coder.ts`：`DynamicBytesCoder.decode` = `reader.readBytes(reader.readIndex(), true)`；Reader 非 loose 模式（`AbiCoder.decode` 默认 `allowLoose=false`）要求 32 字节对齐；`readBytes(length)` 只读 `length` 字节，**尾随额外 word 被忽略**；`offset=0,len=0` 返回空串；未对齐/不足长度 `BUFFER_OVERRUN`。

**ethers 独立 Node 探针输出**（本机 ethers 6.16.0）：

```text
ETHERS_VERSION 6.16.0
slot0_dirty {"ok":true,"v":["12345","-3","12","400","401","2",true]}
obs_high_bit_bool {"ok":true,"v":["1700000000","123","456",true]}
reserves_dirty {"ok":true,"v":["1000","2000","99"]}
liquidity_dirty {"ok":true,"v":["500"]}
decimals_dirty {"ok":true,"v":["18"]}
bool_word2 {"ok":true,"v":[true]}
bool_high_bit {"ok":true,"v":[true]}
bool_zero {"ok":true,"v":[false]}
addr_dirty ERR deferred error during ABI decoding triggered accessing index 0 (NUMERIC_FAULT: value exceeds width (20 bytes))
addr_clean OK ["0x1111111111111111111111111111111111111111"]
string_trailing OK ["hi"]
string_offset0_len0_32 OK [""]
string_offset0_len0_64 OK [""]
string_unpadded ERR BUFFER_OVERRUN data out-of-bounds
static_uint256_trailing OK ["5"]
uint256_max OK ["115792089237316195423570985008687907853269984665640564039457584007913129639935"]
tm2_selector 0xe684626b
tm2_calldata 0xe684626b00000000000000000000000000000000000000000000000000000000000000c1
```

**Rust 修改点与独立 probe 对照**（`_qa_m4_tm2_abi_probe.rs` loopback/scripted，已删除）：

| 项目 | Rust 实现 | ethers 6.16.0 | 独立 probe |
|---|---|---|---|
| `slot0.sqrtPriceX96` uint160 | `word_to_masked_u256(&bytes[0..32], 20)` | mask 20B | 脏高 12B `ff…` + 12345 → `12345` |
| `slot0.tick` int24 | 低 24 位 + `sign_extend_int24` | mask 24 + fromTwos | 脏高字节 + `fffffd` → `-3` |
| uint16/uint8 字段 | 低 64 位截断 as u16/u8（等价 mask） | mask 2B/1B | 脏高字节 12/400/401/2 精确 |
| `slot0.unlocked` / `observations.initialized` | `bytes[a..b].iter().any(\|&b\| b != 0)`（全 32B） | `!!readValue()` | word=2 → true；仅高位 `1<<200` → true；word=0 → false |
| `observations` uint32/uint56/uint56 | 已有低宽 mask（N6） | mask 4B/7B/7B | 脏高字节 → 1700000000/123/456 |
| `getReserves`/`pair_reserves` uint112 | `word_to_masked_dec/u256(...,14)` | mask 14B | 脏高 18B → 1000/2000；timestamp 低 32 位 → 99 |
| `liquidity`/`v3_liquidity` uint128 | `word_to_masked_*(...,16)` | mask 16B | 脏高 16B → 500 |
| `decimals`/`erc20_decimals` uint8 | `decode_uint_masked_result(...,1)` | mask 1B | 脏高 31B → 18 / 18.0 |
| `abi_decode` Address 高 12B | `w[..12].iter().any(\|&b\| b != 0)` → Err | `toBeHex(...,20)` overflow 报错 | 脏址 `token0`/`abi_decode` → Err；合法址不变 |
| `abi_decode` String 尾随 | 忽略尾随剩余 word | 忽略尾随 | `"hi"+pad+extra word` → `"hi"` |
| `abi_decode` String offset0 len0 | offset=0 时读 word0 作 len=0 → `""` | `subReader(0)` len=0 → `""` | 32B/64B 全零 → `""` |
| `abi_decode` String 未对齐/不足 | 总长非 32 倍数 → Err；数据不足 → Err | `BUFFER_OVERRUN` | `0x w(32) w(2) 6869` → Err |
| 保留严格项：`abi_decode` Bool | 仅 dec=="0"/"1" | 任意非零 true | Bool=2 → Rust Err；helper getTokenInfo 第 12 词=2 → Err；既有测试锁 |
| 保留严格项：固定字 RPC 尾随 | `require_abi_words` / 精确长度 | 忽略静态尾随 | `balance_of` 64B → Err；`abi_decode(Uint256, 2 words)` 本身仍返回首词（见 N-R2 文档措辞） |

合法值不破坏：既有 ethers 向量/畸形回归测试与本次全部 98/820 通过；`symbol` 非对齐仍拒绝（与 ethers default `allowLoose=false` 一致）。

**结论**：O1/O2 对照与修复 PASS（文档措辞精度见 N-R2）。

---

## 3. 自动化测试计数

```bash
source "$HOME/.cargo/env"
cargo test --manifest-path /private/tmp/qa-m4-residuals/rust/Cargo.toml \
  -p richer-supabase -p richer-collector -p richer-web -p richer-engine --offline
# 98 个 test result 行（94 测试二进制 + 4 个 doc-test 空套件）：
# 820 passed / 0 failed / 0 ignored
```

| 集合 | suites（result 行） | passed | failed | ignored |
|---|---:|---:|---:|---:|
| 四 crate（supabase+collector+web+engine） | **98**（94 + 4 doc） | **820** | **0** | **0** |
| 三 crate（supabase+collector+web，提交声明口径） | **50**（47 + 3 doc） | **350** | **0** | **0** |
| 关键套件：`prod_adapters`（richer-collector） | — | **38** | 0 | 0 |
| 关键套件：`curl_transport`（richer-supabase，新文件） | — | **9** | 0 | 0 |
| 关键套件：`w7_unit`（richer-web） | — | **11** | 0 | 0 |
| 关键套件：`m5_prod_adapters`（richer-engine） | — | **30** | 0 | 0 |

- 提交方声明「三 crate 50 suites / 350 passed / 0 failed / 0 ignored；prod_adapters 38、w7 11、curl_transport 9；m5_prod_adapters 30」——**逐项核对一致**（50/350 含 3 个 0 测试 doc-test 套件；按 47 个测试二进制计）。
- 额外：`cargo test -p richer-cli --test m5_engine_cli production_ports_factory_dry_run_zero_io_and_real_collector_host_wiring --offline` → **1 passed, 0 failed**（验证 `ProductionPortsFactory` 非 dry-run 装配无 I/O 且构造 collector host；未跑 richer-cli 全量）。
- `RUSTFLAGS="-D warnings" cargo check --manifest-path … -p richer-supabase -p richer-collector -p richer-web -p richer-engine --tests --offline` → exit 0（0 warning）。
- 改动生产源码静态扫描（`abi.rs` / `adapters.rs` / `rpc.rs` / `curl_transport.rs` / `w7/api_status.rs`）：`grep -nE '\.unwrap\(|\.expect\(|panic!|unsafe|SystemTime|\.round\(\)'` 全部 **none**。
- 无 Cargo 变更：`git diff 4bf7023ec c99bc5003 --name-only | grep -E 'Cargo|\.toml|\.lock'` 无输出（无新增 crate/依赖）。

---

## 4. 独立 probe 清单（均临时未跟踪，测后删除）

| Probe | 位置（测时临时文件） | 内容与结果 |
|---|---|---|
| N15 纯解析 + 原始 TCP loopback 真 curl + raw stdout 对照 | `rust/crates/richer-supabase/tests/_qa_m4_n15_probe.rs` | 3 tests passed（1xx 链/101/5 重定向码+无/空 Location/malformed/正常+HTTP/ body；100/102/103/199→200、301/302/303/307/308+Location 跟随、302 无/空 Location、101/1xx-only/3xx-only/截断；raw curl 8.9.1 输出逐块核对）；捕获 N-R1 |
| DIV-M4-006 + O1/O2 Rust 探针 | `rust/crates/richer-collector/tests/_qa_m4_tm2_abi_probe.rs` | 3 tests passed（配置矩阵/默认空白/seam/`production_rpc_factory` 构造/loopback 真 curl `to`+calldata；dirty slot0/observations/reserves/liquidity/decimals；address/string 边界/严格项） |
| Web N-2 探针 | `rust/crates/richer-web/tests/_qa_m4_n2_probe.rs` | 2 tests passed（4 组 secret 输入 Message/Debug 无回显；生产二进制 `CurlHttpFetch` 源码锁与默认 stub） |
| ethers 6.16.0 对照 | Node 脚本（stdin，不落盘） | 见 §2.4 输出；源码核对见 §2.4 |

PASS 结论同时有提交内 committed 测试与上述独立 probe/源码/ethers 对照支撑；非仅复述提交测试。

---

## 5. tamper 反证（7 项，全部被捕获；恢复后全绿）

每项仅临时改生产源码 → 跑对应 committed 测试（期望 FAIL）→ `git checkout -- <file>` 恢复 → 最终全量复跑确认。

| # | 篡改点 | 目标测试 | 结果/关键输出 | 恢复 |
|---|---|---|---|---|
| T1 | `rpc.rs::tm2_token_infos` target 恢复固定 `FM_DEFAULT_TOKEN_MANAGER_V2`（忽略自定义） | `prod_adapters::tm2_token_infos_reads_contracts_token_manager_v2_and_routes_target_loopback` | **FAIL**：`left: "0x5c95…762b" right: "0x…00a1"`（prod_adapters.rs:2746） | 已恢复 |
| T2 | `curl_transport.rs` 1xx 只跳 `code == 100`（旧语义） | `curl_transport::parse_skips_all_1xx_interim_blocks_until_final_response` | **FAIL**：`left: 102 right: 200`（curl_transport.rs:23） | 已恢复 |
| T3 | `api_status.rs` `NoNetworkHttp` 回显 `{url}` | `w7_unit::w7_no_network_http_error_never_echoes_url_or_headers` | **FAIL**：`leaked SECRET_URL_KEY_W7_N2: HTTP fetch adapter 未接入（richer-web，请求 https://api.apidance.pro/key/SECRET_URL_KEY_W7_N2）` | 已恢复 |
| T4a | `rpc.rs::decode_slot0` 去掉 uint160 掩码（改回 `word_to_u256_word`） | `prod_adapters::evm_rpc_slot0_observations_reserves_liquidity_decimals_ethers_width_masking` | **FAIL**：sqrt left 为脏高位大数、right `"12345"`（prod_adapters.rs:2798） | 已恢复 |
| T4b | `rpc.rs::decode_observations` bool 恢复 low-64 语义 `word_to_low_u64 != 0` | 同上 | **FAIL**：`bool non-zero word must be true`（prod_adapters.rs:2813，高 200 位 word 误判 false） | 已恢复 |
| T5 | `curl_transport.rs` 3xx 恢复无条件 `continue`（不检查 Location） | `curl_transport::parse_returns_redirect_without_location_as_final_response` | **FAIL**：`302 without Location is final: "curl 输出缺少最终 HTTP 响应块（仅见 1xx/重定向头）"` | 已恢复 |
| T6 | `abi.rs::abi_decode` 去掉 Address 高 12 字节非零拒绝 | `prod_adapters::evm_rpc_string_and_address_ethers_parity_edges` | **FAIL**：`non-zero high 12 bytes in address word must be rejected like ethers`（prod_adapters.rs:2894） | 已恢复 |

恢复后最终验证：`git status --short` 空、`git diff --stat` 无输出；四 crate 全量 **98 result lines / 820 passed / 0 failed / 0 ignored**；`-D warnings` check exit 0。

---

## 6. 发现列表（B / N）

### B 级（阻断）

**无。**

### N 级（非阻断 / 残余 / 文档）

- **N-R1（新发现，N15 边界，非阻断）**：curl 8.9.1 `-L` 对任意 3xx（实测 300、301、302、303、304、305、306、307、308、399）只要带非空 `Location` 都跟随；`parse_curl_stdout` 只把 301/302/303/307/308 为可跳过重定向，300/304/305/306/399 等作为最终响应。loopback 实测 300+Location：curl 2 次连接/2 个头块（跟随至 200），parser 返回 `status=300`、body 以 `HTTP/1.1 200 OK…` 开头（`PROBE_N15_CURL_300_LOC_FINDING`）。§15.6 与测试注释「300/304 等不跟随 3xx」与 curl 8.9.1 实测不符。影响：当前所有消费方（`HttpJsonRpcTransport`、PostgREST、engine prod adapters、`richer-supabase` HTTP）均要求 2xx，此类少见响应得到 fail-loud 错误，无静默错数据/无 secret 泄露；N15 明确要求的 5 个标准重定向码、无/空 Location、1xx、101、截断/非法输出全部正确。建议后续：把规则扩为「任意 3xx + 非空 Location 跳过」（或至少修正文档并加 300/304+Location 用例；注意与 curl 版本行为对齐）。
- **N-R2（文档精确性，O1/O2）**：§15.6 留档更严格项写「静态 uint256 尾随额外字节拒绝（ethers 忽略）」。实测严格拒绝发生在 RPC 解码器的精确 word 数检查（`require_abi_words` / `bytes.len()==32`，如 `EvmRpc::balance_of` 对 64B 返回 Err）；裸 `abi_decode(&[Uint256], 2 words)` 本身仍忽略尾随返回首词（与 ethers 相同）。行为无误，建议文档措辞限定到「固定字 RPC 解码器」。
- **N-R3（DIV-M4-006 空白/缺失与 JS 差异）**：Rust `with_token_manager_v2` 对缺失/空白回落默认常量并 trim；JS `lowerAddr(contracts.tokenManagerV2) = (a||'').toLowerCase()` 对缺失/空白得空串、不 trim（随后 ethers.Contract 空地址行为不是默认常量）。文档已声明「缺失/空白回默认」为设计，合法配置（default.json/非空实验覆盖）优先级与大小写转换一致；属 malformed 配置差异，建议在 spec/divergence 明记。
- **N-R4（DIV-M4-006 seam/回填残余）**：`CurlRpc::new`/`with_transport`/`collector_rpc_from_env` 无 config 参数（默认常量），需宿主显式 `.with_token_manager_v2`；生产 CLI 路径已由 `ProductionPortsFactory → production_rpc_factory(env, full_config)` 注入每平台浅合并 section，无遗留生产缺口。外盘 `prod_evm_rpc`（`EvmRpc` 无 tm2）与 `backfill-token-creates` 不调用 `tm2_token_infos`；但独立回填二进制仍用硬编码默认 TM2 做 getLogs 地址过滤（与 JS `scripts/backfill-token-creates.cjs` 用 `config/default.json` 默认值一致），若未来自定义 `contracts.tokenManagerV2`，回填工具需另行支持。另外 `collector_rpc_from_env` 主 RPC 固定 dataseed，无法用 env 指向 loopback 做生产工厂的 tm2 端到端；本次用 config→字段断言 + `CurlRpc` loopback 真 curl + 源码装配核对覆盖。
- **N-R5（测试范围/环境）**：未做真实 ANKR/182 影子对拍；`richer-cli` 仅跑 `production_ports_factory_dry_run_zero_io_and_real_collector_host_wiring`（1 passed），未跑其全量（全量可能依赖未跟踪 `config/strategy-packs`，非本提交范围）；无真实外网/DB/key/发单。
- **N-R6（测试强度，N15）**：`curl_loopback_101_fails_loud` 断言 `err.contains("101") || err.contains("curl")`，实测 curl 8.9.1 对 101 先 exit 52（错误文案 `curl 传输中断（exit 52）` 含 `curl`），该 loopback 用例实际只证明 fail-loud；parser 101 分支由 `parse_rejects_101_and_malformed_or_incomplete_output` 与独立 probe 覆盖。非阻断。
- **N-R7（状态/范围诚实）**：`docs/rust-migration/divergence.json` 未改，DIV-M4-006 仍 `pending-lead`；README/collector-core §15.6 与提交说明均未宣称 M4/M5/M6 Gate 完成；与实测一致。
- **N-R8（分支基线表述）**：README/§15.6 写基线 `b6ce31771`（即 `0991c6056` 的父提交）；main 合并提交 `c99bc5003` 首父为 `4bf7023ec`。属分支基线记录，非错误。

---

## 7. 诚实核对与结论

- 提交声明的三 crate 计数（50/350/0/0）、`prod_adapters` 38、`w7_unit` 11、`curl_transport` 9、`m5_prod_adapters` 30、`-D warnings` 0、无新 crate、tamper 3 项均被捕获——**均与实测一致**；本 QA 额外做 7 项 tamper 与 3 个独立 probe + ethers 6.16.0 对照。
- 未宣称/未验证项：真实 ANKR WSS/HTTP、真实 Supabase DB、真实 182 影子、真实发单、M4 Gate 4/M5/M6 Gate 完成——均不在本次范围，报告未据此下结论。
- 残余与文档偏差已如实列于 §6（N-R1..N-R8）；其中 N-R1 是本次独立 probe 相对提交测试发现的新边界，建议后续处理，但不影响本次 4 项残余修复的验收结论。

**最终结论：PASS（scope-limited：DIV-M4-006 adapter 配置、N15 curl stdout 解析、Web N-2 NoNetworkHttp 脱敏、O1/O2 ABI 对照与修复四项残余；不构成 M4 Gate 4 或任何 Gate 完成）。**
