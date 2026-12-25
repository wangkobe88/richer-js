# QA 独立复验报告：M4 生产网络 adapter B1–B5 修复（`3cdf98c5e` / `db78850f6`）

- 复验人：rm-qa（独立复验；独立 probe + tamper 反证，不依赖提交内测试自证）
- 日期：2026-12-25
- 被测提交：
  - 修复分支 `fix/m4-prod-adapters-b1b5`：`db78850f65…`（代码修复，父 `b7fe913179…`）→ `35b0f56313…`（修复记录文档）→ 合并入 main `3cdf98c5ea12a12e54c485d6f0841187ce011470`（第一父 `b5f107c69e…`，第二父 `35b0f56313…`）
  - 复验快照 main HEAD：`3bbb630e1b742716d16ef75f24b3f24a8bdac06f`（包含 `3cdf98c5e` 及后续仅文档提交 `9c84d1e72`；`git diff 3cdf98c5e 3bbb630e1 -- rust` 为空，被验 Rust 代码与合并点逐字节一致）
- 复验工作树（隔离 snapshot）：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m4-reverify 3bbb630e1`
- 报告分支：`qa/m4-prod-adapters-reverify`（基于 `3bbb630e1`；只提交本报告，不 push）
- 对照：`docs/rust-migration/gates/qa-m4-prod-adapters-verification.md`（前次 FAIL B1–B5 + N1–N14 + 测试盲区 T1/T2/T3a/T8/T9）、`docs/rust-migration/specs/richer-collector/{collector-core.md §15.3–15.4, external-market.md r5/r6}`、JS 基线 `src/collectors/flap-ankr-ws-collector.js`（`_resolveBackfillRpcUrl` / `_resolveTokenCreateBackfillRpcUrl`）、`config/default.json`、`src/collectors/external-market/chain-configs.js`
- 环境：macOS Darwin 24.1.0（arm64，macOS 15.1.1）；`rustc`/`cargo` 1.100.1；`openssl` 3.0.16；`python3` 3.12.7；`curl` 8.9.1（OpenSSL/3.0.16）；`node` v23.4.0；`ethers` 6.16.0（只读引用 `/private/tmp/qa-w5-deps/node_modules` 生成独立 ABI 向量）；离线 `cargo --offline`；零真实外网/真实 key/真实 DB（仅 loopback HTTP/TCP/TLS 自签测试）；未改 main；未 push；未碰 Desktop 仓库。
- 清理：独立 probe 测试文件（`rust/crates/richer-collector/tests/m4_qa_reverify_probes.rs`）、向量生成脚本/向量 JSON、临时 `config/strategy-packs` 副本、日志均在验证后清理；tracked 文件恢复干净（`git status --short` 仅本报告）。
- **当前结论：PASS（scope-limited）** —— B1–B5 五项阻断均被有效闭合（含独立向量/畸形输入/loopback 双端点/脱敏实测与 12 项 tamper 反证），N1/N2/N3/N6/N7/N9(tunables)/N13/N14 与测试盲区 T1/T2/T3a/T8/T9 经核对/实测已闭合；4 crate 全量测试 93 suites / 837 passed / 0 failed / 0 ignored、`-D warnings` 0 警告、生产源码禁用模式 0 命中、无新增 crate。另记录 1 项非阻断残余 N15（`parse_curl_stdout` 仅跳过 100，其余 1xx 与无 Location 302 的边界；影响为 fail-loud 请求错误，无密钥泄露/无静默错数据）与若干既有残余（N4/N5/N8/N9 SubAck/N11 等）。本结论**仅限 B1–B5 修复与 N/测试盲区复验，不构成 M4 Gate 4 完成**（引擎桥接/外盘事件泵仍未接线，无真实 ANKR/182 影子对拍）。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| 被测提交/合并 | PASS | `3cdf98c5e` 双父合并 `b5f107c69` + `35b0f5631`；合并后 Rust 代码与 `db78850f6` 仅 `adapters.rs` 4 行文档注释与 `dotenv_units.rs`（来自 main 的 dotenv 测试合并）差异；`3cdf98c5e..3bbb630e1` 无 Rust 代码变更 |
| B1 slot0.tick | **CLOSED** | `rpc.rs::decode_slot0` 取 word1 `bytes[32..64]`、低 24 位 int24 符号扩展、严格 7×32 校验；ethers 6.16.0 独立 10 组 slot0 向量全 7 字段精确一致（含 tick `-887272/-1/0/1/887272/-8388608/8388607`、uint160 max sqrt、bool true/false）；tamper 旧偏移被 committed 测试捕获 |
| B2 ABI 健壮性 | **CLOSED** | 独立 23 组畸形 `uint[]` + 固定宽度/字符串/非字符串畸形共 460 次解码调用 + 3000 组随机字节 fuzz×8 解码器（24,000 次）全部返回 Err 或安全有界值、**0 panic/0 OOM**；`Vec::with_capacity(len)` 仅在 `data_end == bytes.len()` 界内校验之后；tamper 提前 `with_capacity` 触发 `capacity overflow` 被 committed 测试捕获 |
| B3 URL 泄露 | **CLOSED** | 外盘 `resolve_prod_watcher_urls` 错误固定文案不含 URL/host/key/query/userinfo（6 种显式 `wsUrl` + `endpoint` + env 畸形路径实测）；`host_of_url` 三处仅留 `host[:port]`；collector 连接日志/quote 回放日志脱敏（含非 `/ws/` secret path、userinfo、query、fragment）；tamper 回显 URL / 回退 host / 回退 mask 均被 committed 测试捕获 |
| B4 curl 失败路径 | **CLOSED** | `run_curl_raw` 不再返回 stderr；`curl_failure_message` 仅按退出码固定文案（28 超时/3 URL/7 连接/35·60 TLS/52·56 传输/None 信号等），显式忽略 stderr；独立实测 4 种畸形 URL、loopback 超时、连接拒绝、TLS 失败均无 URL/密钥/Authorization/body 泄露且可诊断；tamper stderr 原样返回被 committed 测试捕获；`parse_curl_stdout` 的 N14 主体已修，残余 N15 见 §5 |
| B5 Flap 双 RPC | **CLOSED** | `ChainRpc` 角色方法默认委托；`CurlRpc` 持独立 quote/token-create client（72s）；`collector.rs`/`token_create_backfill.rs` 全走角色方法；`collector_rpc_from_env/for_platform` 按 JS 双 provider 解析（缺省/`ankrFromEnv`/显式 URL/null/空/FM/helper 共 12 组矩阵）与 JS 源码语义一致；两 loopback 端点实测 4+3 请求各归其端；tamper 合并 dual provider 被 committed 测试捕获 |
| N 项处置 | PASS（残余留档） | N1/N2/N3/N6/N7/N9(tunables)/N13/N14 行为实测确认；N4/N5/N8/N9(SubAck)/N11 与 `-L` 跨域自定义头转发仍为已留档非阻断残余；新增 N15 非阻断残余见 §5 |
| 测试盲区 T1/T2/T3a/T8/T9 | **CLOSED** | 已读 committed 断言并全部 tamper 反证：stop 顺序（writer 先 / resolver 先）、hostname mismatch 拒连、`-verify_return_error` 参数+argv wrapper+子进程 reap、非法 UTF-8/掩码帧/close code/非最小长度、host 脱敏均被 committed 测试捕获 |
| 全量测试/告警 | PASS | `cargo test -p richer-supabase -p richer-collector -p richer-engine -p richer-cli --offline`：**93 suites / 837 passed / 0 failed / 0 ignored**（`prod_adapters` 35、`collector_units` 29、`m5_prod_adapters` 30、`m5_engine_cli` 20）；`RUSTFLAGS="-D warnings" cargo check … --tests --offline` exit 0（0 warning）；生产源码扫 `unwrap/expect/panic/unsafe/SystemTime/.round()` 0 命中；无新 crate |
| tamper 反证（13 项） | **13/13 被捕获** | 旧 slot0 偏移、提前 unchecked capacity、URL 原样回显、curl stderr 透传、合并 dual provider、去掉 `-verify_hostname`、去掉 `-verify_return_error`、反转 stop 顺序（writer 后置 / collectors 先于 resolver）、UTF-8 lossy、去掉掩码帧拒绝、host query 脱敏回退、collector 连接日志旧 mask —— 全部被 committed 测试判 FAIL；恢复后全绿 |
| 诚实核对 | 一致（附注计数差异） | `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE`、`WSS_TRANSPORT_UNAVAILABLE` 仍在位；无真实 ANKR/182 影子；未宣称 Gate 4 完成。提交说明测试数 806/92 为本分支基线 `b7fe91317` 口径；合并 main 后实测 837/93（差 31 个既有测试来自 main 上 dotenv/signer reverify 等合并，非本次 M4 修复） |
| **M4 Gate 4** | **未完成** | 本次仅复验 adapter 子集 B1–B5 修复；引擎 collector host 桥接与外盘事件泵未接线，无真实外网/影子对拍 |

## 1. 环境、提交与工作树

```text
$ git -C /Users/nobody1/Codes/richer-js show -s --format='%H %P %s' 3cdf98c5e db78850f6 35b0f5631 3bbb630e1
3cdf98c5e… b5f107c69… 35b0f5631… fix(rust-collector,rust-supabase): M4 QA B1-B5 (slot0 tick, ABI bounds, URL/curl leaks, dual RPC, test reinforcement)
db78850f6… b7fe91317… fix(rust-collector,rust-supabase): M4 QA B1-B5 (slot0 tick, ABI bounds, URL/curl leaks, dual RPC, tests)
35b0f5631… db78850f6… docs(rust-migration): record M4 QA B1-B5 fixes, N residuals and test results
3bbb630e1… 3cdf98c5e… 9c84d1e72… docs(rust-migration): QA M3 read-only real transport PASS (scope-limited; N1-N11)

$ git -C /private/tmp/qa-m4-reverify diff 3cdf98c5e 3bbb630e1 --stat -- rust | wc -l
0
```

- 修复提交文件清单（`3cdf98c5e^1..3cdf98c5e`，19 文件，+2424/-171）：`richer-collector/src/{abi,adapters,collector,collector_host,rpc,sender_resolver,sinks,ws_protocol,ws_transport,token_create_backfill}.rs`、`external_market/{prod,external_market_watcher}.rs`、`richer-supabase/src/curl_transport.rs`、两份 spec/README、测试 `prod_adapters.rs`（+20 用例）、`collector_units.rs`（+2 用例）、`tests/support/mod.rs`。
- `Cargo.toml`/`Cargo.lock` 相对修复父提交 0 变更（无新 crate）。
- 工作树首次跑 `tools_cli7::strategy_cli_js_oracle_parity` 因未跟踪的 `config/strategy-packs/trading-standard-v1.json` 缺失失败（工作树不含 untracked 资产，与代码无关）；从主仓临时复制 `config/strategy-packs/`（180K）后全部通过，测后删除副本。

## 2. 独立 probe（5 项全过；临时文件未入仓库）

方法：在快照内临时新增 `rust/crates/richer-collector/tests/m4_qa_reverify_probes.rs`，用**自己生成**的 ethers 6.16.0 向量 + 注入 transport + loopback server + 随机 fuzz 独立断言（不调用提交内测试辅助函数），完成后删除。向量文件由独立 Node 脚本用 `ethers.AbiCoder/Interface` 生成（`slot0()` 完整 7 字段、`observations(uint256)`、`getAmountsOut`、`getReserves`、`getTokenInfo`、`_tokenInfos`、`getPair/getPool/decimals/symbol/balanceOf/liquidity` 的 calldata 与 result）。

| # | probe | 结果 | 关键输出/断言 |
|---|---|---|---|
| 1 | `qa_b1_slot0_and_abi_vectors_from_ethers_616` | PASS | 10 组 ethers slot0 向量（含 `-887272/-1/0/1/887272/-8388608/8388607/202919/200012/-887271`、sqrt=`2^160-1`、`unlocked` true/false、uint16/uint8 边界）7 字段逐一相等；slot0/observations calldata 与 ethers 字节一致；5 组 observations 向量 + 高位掩码（uint32 0x1234_0000_0000 | 0x6553f100 → 1700000000；uint56 高位）与非零 bool 字观察；`getAmountsOut` 3/1/0 元素（含 uint256 max）精确一致且 calldata 一致（to=PCS Router）；`getReserves`（uint112 max、uint32 max、blockTag `0x64`）、getPair/getPool/token0/decimals/symbol(`PEPE🚀`/空)/balanceOf(uint256 max)/liquidity(uint128 max) 全字段一致且 calldata 与 ethers 逐字节一致；helper `getTokenInfo` 12 字段（blockTag `0x10`/latest，bool true/false）与 `_tokenInfos` 13 字（>u64 maxRaising）一致且 calldata 一致。输出：`PROBE_B1_ALL_VECTORS_MATCH` |
| 2 | `qa_b2_malformed_abi_returns_err_without_panic` | PASS | 23 组畸形 `uint[]`（空/奇数 hex/非法 hex/截断/`len=u128::MAX`/`len=u64::MAX`/高位非零/`len=usize::MAX/32+1` 乘法溢出/长度超界/尾随垃圾/非对齐 offset 1·16·33/offset+32 溢出等）× 20 个解码入口 + 8 组畸形 string（offset/len 巨值、非法 UTF-8、偏移越界）× `symbol` + 4 类非字符串结果，共 **460 次**显式畸形调用全部 Err 或安全有界、无 panic；**3000 组随机字节（0..260B）× 8 解码器 = 24,000 次 fuzz** 无 panic/无 OOM（随机数据仅固定宽度解码器在长度恰为 32/96/128/224B 时合法解码：`[0,14,9,0,7,13,0,0]`；amounts/string/tm2/helper 恒 Err）。输出：`PROBE_B2 checked=460 fuzz_iters=3000 fuzz_valid_decodes=[0, 14, 9, 0, 7, 13, 0, 0]` |
| 3 | `qa_b3_b4_url_redaction_and_curl_failures` | PASS | 6 种显式含密钥 `wsUrl`（secret path/query/userinfo/fragment/`/ws/` 伪装）× `resolve_prod_watcher_urls` + `endpoint` + 畸形 env：错误文案含诊断且无任何 secret/host/`wss://`；`HttpRpcProvider::host` 7 组 URL（userinfo/query/fragment/IPv6/含 `@` 密码）只留 `host[:port]`；`SenderResolver` 就绪日志 `RPC 池就绪: rpc.example:8545` 无 query/userinfo；4 种畸形 URL（含 `http://[::1/SECRET...`、未闭合 IPv6）经 `run_curl_raw` 全部无 secret/无换行/无 `http://` 且保留诊断、临时 `richer-curl-*` 零残留；loopback 超时（300ms→exit 28）、连接拒绝（exit 7）、TLS 失败（https 对明文端口）错误均脱敏；`curl_failure_message` 12 组退出码含注入 URL/Authorization/body 的 stderr 全部不回显、28→`请求超时（超过 1 秒/1.5 秒）`、None→信号文案；`parse_curl_stdout`：100+200、302/307/308 链→200、200 后 `HTTP/` 开头 body 保全、LF-only、304 保留 header、仅 100 后原始 body 等边界；`curl_config_quote` 拒 `\n/\r/\0` 并转义；`write_curl_config_file` 0600 且 drop 删除；`build_curl_args` 无 secret、含 `--noproxy *`/`-K`/`@-`/`-m 2`。输出：`PROBE_B3_B4_OK` |
| 4 | `qa_b5_dual_backfill_matrix_and_loopback` | PASS | 端点矩阵 12 组：无 env→两者 dataseed；`ANKR_WS_URL`/`ANKR_API_KEY`→两者 ANKR HTTP + helper ANKR；`backfillRpcUrl:"ankrFromEnv"`（有/无 env）→ANKR/dataseed；双显式覆盖互不覆盖（`logs_url` 跟 tcb）；仅 quote 覆盖（有/无 env）→ tcb 仍 ANKR/dataseed；仅 tcb 覆盖→ quote 仍 ANKR/dataseed；`quoteRate.backfillRpcUrl` null/空→dataseed，tcb null/空→保持 ANKR；FM 忽略 quoteRate 覆盖、helper 仍 ANKR。两 loopback 端点（真实 curl）：tcb 收 4 请求（blockNumber/getLogs(数组 address)/getBlockByNumber/getLogs(legacy 角色)），quote 收 3 请求（blockNumber/getLogs(字符串 address)/getLogs(legacy 角色)），返回 17/34 与 topic 断言正确。输出：`PROBE_B5_DUAL_RPC_OK` |
| 5 | `qa_n_items_ws_bounds_and_tunables` | PASS | N2：`#fragment` 剥离（含 `#frag#more`）、11 种非法 URL 拒且不回显 key/user；N3：服务端掩码帧拒（服务端测试模式 `new_for_client_frames` 仍收掩码帧）、close code 16 个合法全收 / 12 个非法（0,999,1004,1005,1006,1015,1016,1999,2000,2999,5000,65535）全拒、close reason 非法 UTF-8/1 字节/>125 拒、126/127 非最小编码与 64 位高位拒、UTF-8 跨分片与 Ping 插入分片、随机帧 fuzz 2500 轮无 panic；N9：5 个 tunables 解析并透传到 `AnkrWsClientConfig`（含 ping），非法/负值回落默认不 panic；openssl argv 严格标志与 IPv6 connect。输出：`PROBE_N_ITEMS_OK` |

补充独立 curl 实测（真实 `curl 8.9.1 -sS -i -L` + python loopback）：服务端发送 `103 Early Hints` / `102 Processing` 后 200、或 `302` 无 `Location` 时，curl stdout 均包含两个/一个完整头块；`parse_curl_stdout` 对 103 返回 `status=103` 且 body 以 `HTTP/1.1 200 OK…` 开头、对 302 无 Location 返回 `status=500`——见 §5 N15（fail-loud 影响，无泄露）。

## 3. B1–B5 逐项核对与源码/测试

### B1（CLOSED）`slot0.tick` 7-word ABI
- 源码：`rust/crates/richer-collector/src/rpc.rs::decode_slot0` 校验 `bytes.len() == 7*32`；word0 `sqrtPriceX96`；word1 `bytes[32..64]` → `sign_extend_int24(low)`（低 24 位符号扩展，与 ethers `int24` 一致）；word2/3/4 uint16；word5 uint8；word6 bool（非零为 true）。`v3_slot0_token0` 仍只透传 sqrtPrice/token0（不消费 tick）。
- 测试：`evm_rpc_slot0_decodes_ethers_vectors_all_fields`（6 组向量全 7 字段）；独立 probe 10 向量覆盖 int24 边界与 uint160 max。
- 其它 ABI：`require_abi_words` 强制 helper 12 词 / `_tokenInfos` 13 词；`decode_address_result`/`decode_uint_result` 1 词；EvmRpc `getReserves` 96B、`balanceOf`/`liquidity` 32B、`slot0` 224B、`observations` 128B 严格长度；`decode_uint_array` offset 32 对齐、`len` 高位零校验、`checked_mul/checked_add`、尾随垃圾拒；`abi.rs::word_slice` `checked_add`。独立向量 all match（§2 表）。

### B2（CLOSED）畸形 ABI 不 panic/OOM
- `decode_uint_array`：`word_to_usize_checked`（top 24 字节必须 0，再 u64→usize 检查）；offset 对齐与 `checked_add(32)`；`len` 安全整数；`len*32` 溢出检查；`data_end > bytes.len()` → Err；`data_end != bytes.len()` → Err；**之后**才 `Vec::with_capacity(len)`（此时 `len ≤ bytes.len()/32`）。
- `abi_decode` String：`off+32` 与 `data_start+len` 均 `checked_add` 且 ≤ bytes.len()；`String::from_utf8` 严格；分配 ≤ 输入字节。`decode_hex`/`hex_decode` 容量 = 输入长度/2。
- probe 2 结果（460 显式畸形 + 24,000 fuzz 解码）0 panic/OOM。观察（非阻断）：`abi_decode` String 接受尾随多余字（`symbol` `"hi"+trailing` → `Ok("hi")`）与 offset=0/len=0 视为空串——仅非规范编码宽松，分配有界；固定宽度解码器对畸形高位字与 ethers 的掩码/严格 bool 略有差异（见 §5 O1/O2）。

### B3（CLOSED）URL/密钥脱敏
- `external_market/prod.rs::resolve_prod_watcher_urls` 无法推导 HTTP 端点时错误改为固定中文说明（无 URL/host/key/query/userinfo）；标准 `wss://rpc.ankr.com/bsc/ws/<key>` 推导路径未变。
- `host_of_url` 三处（`rpc.rs`、`sender_resolver.rs`、`collector.rs`）均按 `/?#` 截 authority 并用 `rsplit_once('@')` 去 userinfo；`collector.rs::mask_ws_url` 重写为 scheme+host[:port] + `/ws/***`（或 `/***`）并剥离 query/fragment/userinfo；连接日志与 quote 回放日志（`rpc={host}`）实测不含 secret。
- 测试：`prod_watcher_url_error_does_not_leak_secret_urls`、`host_of_url_redacts_query_and_userinfo`、`sender_resolver_rpc_pool_log_redacts_url_query_secrets`、`collector_logs_and_quote_host_redact_secrets`；独立 probe 全过；tamper T3/T10/T12 被捕获。
- 残余：`external_market_watcher::mask_url`/`AnkrWsClient::masked_url` 仍保留 JS 兼容 `/ws/` 正则掩码（非生产日志路径，见 §5）。

### B4（CLOSED）curl 失败路径脱敏
- `richer-supabase/src/curl_transport.rs::run_curl_raw` 非零退出改调 `curl_failure_message(exit_code, effective_timeout, &stderr)`；`curl_failure_message` 明确 `let _ = stderr;` 仅按退出码映射固定文案（28 超时含秒数、3 URL 非法、2 参数、5 代理、6 DNS、7 连接、35/51/53/54/58/59/60/64/66/77/80/82/83/90/91 TLS、52/55/56/92 传输中断、其它固定 exit、None 信号）；超时 28 仍精确；临时配置 0600/清理、argv 无 secret 未回退。
- 测试：`curl_failure_messages_never_echo_stderr_url_or_secrets`、`curl_malformed_url_error_does_not_leak_secret`、`curl_timeout_and_connection_refused_errors_are_sanitized`、`curl_failure_message_and_stdout_parser_edge_cases`；独立 probe 全过；tamper T4 被捕获。
- `parse_curl_stdout` N14 主体：最终状态块后停止，body 以 `HTTP/` 开头不再被当 header（实测通过）；残余边界 N15 见 §5。
- 范围外风险：`richer-web/src/db_http.rs:505-514` 仍保留旧 `Err(stderr)` 透传（同类 B4 形态，fix 分支未触及 web crate）——建议后续独立修复（§5）。

### B5（CLOSED）Flap 双 provider 覆盖语义
- JS 对照确认：`flap-ankr-ws-collector.js` `_resolveBackfillRpcUrl`（`quoteRate.backfillRpcUrl`：`'ankrFromEnv'`→ANKR、显式 URL、null/空→主 rpc）与 `_resolveTokenCreateBackfillRpcUrl`（`tokenCreateBackfill.rpcUrl`→ANKR→主 rpc）为独立 provider；`config/default.json:287` 默认 `backfillRpcUrl:"ankrFromEnv"`（缺省→ANKR 与 Rust 一致）。
- Rust：`CurlRpc` 新增 `quote_backfill_client`/`token_create_backfill_client`（`with_*_url/transport` 72s；`with_logs_url` 保留 legacy 回退；`with_token_create_backfill_url` 同步 legacy `logs_url`、quote 不覆盖）；`sinks::ChainRpc` 新增 5 个角色方法（默认委托旧方法，fixture/mock 零改动）；`collector.rs` quote 回放改调 `quote_backfill_block_number`/`quote_backfill_get_logs_single`；`token_create_backfill.rs` 改调 `token_create_backfill_{block_number,get_logs,block_timestamp_sec}`；`adapters::collector_rpc_from_env` 有 ANKR 时同时设置 helper + 两回填 provider，`collector_rpc_for_platform` 分别解析两套覆盖（Flap quote 分支显式处理 `ankrFromEnv`/URL/空串/null）。
- 测试：`collector_rpc_for_platform_dual_backfill_provider_resolution`、`collector_rpc_for_platform_dual_prefill_routes_loopback_endpoints`、`role_specific_rpc_clients_route_separately`、`backfill_dual_role_routing_uses_quote_and_token_create_methods`（collector core 角色调用计数）；独立 probe 矩阵 + loopback 全过；tamper T5 被捕获。
- 注：`FM` 的 `quoteRate` 覆盖被忽略、helper 独立保持 ANKR，符合 JS（FM 无 quote 回放角色）。

## 4. N 项与测试盲区复验

### 4.1 N 项状态（对照提交修复记录 §15.4 / external-market r6）

| ID | 状态 | 复验证据 |
|---|---|---|
| N1 host query/userinfo | **已修** | 三处 `host_of_url` 只留 host[:port]；probe 7 URL 组 + resolver/collector 日志测试；tamper T10/T12 捕获 |
| N2 URL fragment | **已修** | `parse_ws_url` 剥离 `#fragment`；probe（含 `#frag#more`、`host#frag`→`/`、`?a=1#frag`→`/a/b?x=1`） |
| N3 掩码服务端帧/close/长度 | **已修** | `FrameReader::new` 拒掩码帧（`new_for_client_frames` 保留测试服务端）；close code 范围、严格 UTF-8 reason、非最小 126/127、64 位高位；probe 全矩阵 + 2500 轮 fuzz；tamper T9/T11 捕获 |
| N4 TLS 可诊断性/IP | 留档（残余） | `ws_transport.rs:572` openssl stderr `Stdio::null()`；TLS 失败仅「WSS 握手期间连接被关闭」；IP 仍 `-verify_hostname`（源码未改）。非阻断，与修复记录一致 |
| N5 `ws://` 任意 host | 留档（残余） | `parse_ws_url` 仍接受任意 host 的 `ws://`（源码未改，保持 JS/loopback 行为）；生产配置用 `wss://`。非阻断 |
| N6 observations 宽度 | **已修** | uint32/uint56/uint56 低位掩码；probe 高位字向量（`PROBE_OBS_*`）+ committed 测试 |
| N7 resolver 自动接线 | **已修** | `CollectorRuntime::build` 在 `!has_provider_factory()` 时 `set_provider_factory(http_provider_factory())`；已注入不覆盖；committed `collector_runtime_build_auto_wires_production_resolver_provider_factory` 通过 |
| N8 prereq/db factory | 留档（残余） | `check_production_network_prereqs`/`production_db_factory_from_env` 仍非生产入口自动调用；非 dry-run 先 fail-loud `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE`。与记录一致，非阻断 |
| N9(tunables) | **已修** | `WatcherConfig` 解析 5 tunables；`WatcherClientHandle::production_with_watcher_config`/`build_production_watcher` 透传；probe + committed 测试。N9(SubAck) 仍留档：SubAck 超时只 settle promise 不发 `ClientEvent`（源码未改，fixture parity） |
| N11 close 帧后立即 abort | 留档（残余） | `ws_transport.rs` 写 close 后 `abort()` 仍存在（TLS 下 close 帧转发竞态）；非阻断 |
| N13 uint[] 对齐 | **已修** | 随 B2 校验 offset `% 32 == 0` |
| N14 响应体以 HTTP/ 开头 | **已修（主体）+ 残余 N15** | 最终状态块后停止解析（body 含 `HTTP/1.1 500 Fake` 不再误当 header）；但 1xx≠100 与无 Location 302 见 N15 |
| N12 文档/计数 | 基本一致（附注） | README/§15.4/r6 已更新；测试数口径 806/92 为修复分支基线，合并 main 后为 837/93（见 §6） |

### 4.2 测试盲区 T1/T2/T3a/T8/T9（已读 committed 测试 + 实跑 tamper）

- **T1/T9 stop 顺序**：`prod_adapters.rs::collector_runtime_stop_order_writer_then_resolver_then_collectors` 用 `OrderDb` 记录写序列，断言 `["insert:wss_events:1","upsert:wss_price_ticks:1"]`（writer 先、resolver pending 行回填到 collector 再随 collector stop flush）。tamper T8（writer 后置）→ 序列颠倒 FAIL；tamper T13（collectors 先停再停 resolver）→ 只剩 `["insert:wss_events:1"]` FAIL。
- **T2 hostname mismatch**：`threaded_ws_transport_tls_hostname_mismatch_rejected` 自签 CA/SAN `other.local` + 连 `wss://localhost` + CAfile，断言无 `Open` 且 Error/Close、事件无 secret。tamper T6（删 `-verify_hostname`）→ `[Open, Text("ok-tls"), …]` FAIL（实测真拒连）。
- **T3a `-verify_return_error`/argv wrapper/reap**：`ws_url_fragment_stripped_and_openssl_argv_strict` 断言参数含 `-verify_return_error`/`-verify_hostname` 各一次、`-verify 5`、host；`threaded_ws_transport_tls_argv_flags_and_child_reap` 用 wrapper 记录真实 argv（无 key/path、含严格标志）并 `kill -0` 验证子进程回收。tamper T6/T7 分别被两测试捕获（T7 在 argv 测试明确报 `missing -verify_return_error in argv`）。
- **T8 非法 UTF-8/掩码帧/close/长度**：`ws_protocol_rejects_masked_server_frames_invalid_utf8_and_bad_close` + 独立 probe 全覆盖；tamper T9（lossy）与 T11（删掩码帧拒绝）FAIL。
- **其它已补**：`watcher_prod_forwards_tunables_and_builds_without_network`、`prod_watcher_url_error_does_not_leak_secret_urls`、`collector_runtime_build_auto_wires_production_resolver_provider_factory`、`ws_url_fragment_stripped_and_openssl_argv_strict`（含 fake openssl help 缺 `-verify_return_error` 预检拒绝）。

## 5. 发现清单（无 B 级阻断；非阻断残余/观察）

| ID | 级别 | 位置/现象 | 独立证据 / 影响 / 建议 |
|---|---|---|---|
| **N15** | 非阻断（新发现，N14 残余） | `richer-supabase/src/curl_transport.rs::parse_curl_stdout` 仅对 `code == 100` 与 `301/302/303/307/308` 继续解析；①其它 1xx（102/103/101 等）被当最终状态；②无 `Location` 的 3xx（curl `-L` 不跟随）被跳过 → 默认 `status=500`（旧实现返回 302）。 | 独立 probe：`PROBE_PARSE_103 => status=103 body="HTTP/1.1 200 OK\r\nX: y\r\n\r\nbody"`；`PROBE_PARSE_302_NO_LOCATION => status=500 body=""`；真实 `curl 8.9.1 -sS -i -L` 对 loopback 102/103/302 无 Location 实测确实输出头块。影响：仅此类少见响应下 `HttpJsonRpcTransport`/PostgREST 得到非 2xx → **fail-loud 报错**（不会静默错数据、不泄露 secret）；无外网实测下未触发。建议后续把 1xx 全段视为 interim，并对 curl 未跟随的重定向按最终块处理（如 `--write-out '%{http_code}'` 或记录最后一个状态块而非假定被跟随）。 |
| O1 | 观察（非阻断） | `abi.rs::abi_decode` String 不校验 32 字节对齐/尾随多余字；offset=0 len=0 解码为空串；`symbol` 尾随垃圾返回 `Ok("hi")`（probe 输出 `PROBE_SYMBOL_TRAILING_GARBAGE=Ok("hi")`、`PROBE_SYMBOL_OFFSET0_LEN0=Ok(Ok(""))`）。 | 分配受 `bytes.len()` 限定，无 panic/OOM；畸形 RPC 才会触发；可按 B2 风格收紧为严格尾随拒绝（可选）。 |
| O2 | 观察（非阻断） | 畸形 ABI 字严格度：`decode_slot0` 的 `unlocked` 非零即 true（ethers `bool` 会拒绝 2）；`slot0.sqrtPriceX96`（uint160）、`getReserves`（uint112/uint32 部分）、`liquidity`（uint128）对高位脏位未按宽度掩码（`observations` 已按 N6 掩码）。 | 合法 ethers 向量全字段精确一致；仅 malformed 输入有差异，不影响生产正常响应；probe 输出 `PROBE_OBS_BOOL2_NONZERO_TRUE`。 |
| R1 | 范围外风险 | `richer-web/src/db_http.rs:505-514` 仍保留 `Err(stderr)` 透传（B4 同类畸形 URL 回显）；本次 fix 分支未触及 web crate。 | 源码核对；建议在后续 web 修复中复用 `curl_failure_message`/固定退出码文案。 |
| R2 | 留档残余 | `external_market/ankr_ws_client.rs::mask_ws_url` 仍为 JS `/ws/` 正则语义，`external_market_watcher::mask_url`/`WatcherInitInfo.client_url_masked`/`AnkrWsClient::masked_url` 复用之；非 `/ws/` 显式 wsUrl 的 secret path 不被该掩码覆盖。 | 当前仅 fixture/测试与接口字段使用（grep 无生产日志调用）；`collector.rs` 生产日志用日志安全版 mask。未来引擎接线若记录 `client_url_masked`/`masked_url` 须换安全版或只记 host。 |
| R3 | 留档残余 | 原 QA 所列 N4/N5/N8/N9(SubAck)/N11 与 `curl -L` 重定向转发自定义 header（`apikey` 等不保证跨域剥离）未在本次修复范围内。 | 与修复记录一致，均为非阻断；生产端点默认 dataseed/ANKR 直连，不跨域。 |

## 6. 测试、告警与静态扫描

```text
$ cargo test --manifest-path /private/tmp/qa-m4-reverify/rust/Cargo.toml \
    -p richer-supabase -p richer-collector -p richer-engine -p richer-cli --offline
EXIT=0
总：93 suites / 837 passed / 0 failed / 0 ignored（93 个 test result: ok）
  prod_adapters:      35 passed / 0 failed / 0 ignored  (1.54s；含 TLS 真实执行)
  collector_units:    29 passed / 0 failed / 0 ignored
  m5_prod_adapters:   30 passed / 0 failed / 0 ignored
  m5_engine_cli:      20 passed / 0 failed / 0 ignored
$ RUSTFLAGS="-D warnings" cargo check --manifest-path … -p richer-supabase -p richer-collector \
    -p richer-engine -p richer-cli --tests --offline
Finished `dev` profile …（exit 0，0 warning）
```

- 计数口径说明：提交说明/§15.4 记录 806 passed / 0 failed / 0 ignored、92 suites、`m5_prod_adapters` 29、`m5_engine_cli` 19，为修复分支 `db78850f6`（基线 `b7fe91317`）口径；合并 main（`3cdf98c5e` 第一父 `b5f107c69` 已含 dotenv/signer reverify 等合并）后同一 Rust 代码在 main 上多出 31 个既有测试（`prod_adapters` 仍 35、`collector_units` 29，完全一致；`m5_prod_adapters` 29→30、`m5_engine_cli` 19→20 等来自 main 既有测试）。非虚假计数、非本次修复回退。
- 说明：工作树无 untracked `config/strategy-packs` 时 `richer-cli --test tools_cli7::strategy_cli_js_oracle_parity` 会因缺 `trading-standard-v1.json` 失败（既有环境依赖）；临时复制后通过，测后删除。
- 静态扫描：对 `3cdf98c5e^1..3cdf98c5e` 生产源码新增行（`rust/crates/*/src/**`）及全部修改生产文件扫 `unsafe`/`.unwrap()`/`.expect(`/`panic!`/`todo!`/`unimplemented!`/`SystemTime`/`.round()` → 0 命中（注释除外）；`Cargo.toml/Cargo.lock` 0 变更（无新 crate）；新增系统命令仍仅 `openssl`/`curl`（既有）。

## 7. tamper 反证（13 项，全部被 committed 测试捕获；逐项 `git checkout --` 恢复）

| # | 对应 | 篡改（生产文件） | 运行 committed 测试 | 实际结果 |
|---|---|---|---|---|
| T1 | B1 | `rpc.rs` slot0 tick 取 word0 `bytes[28..32]`（旧偏移） | `evm_rpc_slot0_decodes_ethers_vectors_all_fields` | **FAIL**：`tick vec 0 left: 1670941989 right: -887272` |
| T2 | B2 | `rpc.rs` `decode_uint_array` 长度校验后、边界检查前插入 `Vec::<String>::with_capacity(len)` | `rpc_decoders_reject_malformed_results_without_panic` | **FAIL**：`capacity overflow` at `raw_vec/mod.rs:29` |
| T3 | B3 | `external_market/prod.rs` 错误回显 `mask_ws_url(&ws_url)` | `prod_watcher_url_error_does_not_leak_secret_urls` | **FAIL**：`leaked SECRET_PATH in … wss://custom.example/SECRET_PATH_…` |
| T4 | B4 | `curl_transport.rs` 非零退出原样返回 stderr | `curl_malformed_url_error_does_not_leak_secret` | **FAIL**：`leaked SECRET_CURL_KEY: curl: (3) …` |
| T5 | B5 | `adapters.rs` Flap quote 覆盖改调 `with_token_create_backfill_url`（合并双 provider） | `collector_rpc_for_platform_dual_backfill_provider_resolution` | **FAIL**：`left: "https://quote.example" right: "https://tcb.example"` |
| T6 | T2 | `ws_transport.rs` 删除 `-verify_hostname host` 参数 | `ws_url_fragment_stripped_and_openssl_argv_strict`；`threaded_ws_transport_tls_hostname_mismatch_rejected` | **FAIL**×2：参数断言；`hostname mismatch must not open: [Open, Text("ok-tls"), …]` |
| T7 | T3a | `ws_transport.rs` 删除 `-verify_return_error` | `ws_url_fragment_stripped_and_openssl_argv_strict`；`threaded_ws_transport_tls_argv_flags_and_child_reap` | **FAIL**×2：参数 `left: 0 right: 1`；`missing -verify_return_error in argv` |
| T8 | T1 | `collector_host.rs::stop` writer stop 移到 collectors stop 之后 | `collector_runtime_stop_order_writer_then_resolver_then_collectors` | **FAIL**：`got ["upsert:wss_price_ticks:1", "insert:wss_events:1"]` |
| T9 | T8 | `ws_protocol.rs` 文本解码改 `from_utf8_lossy` | `ws_protocol_rejects_masked_server_frames_invalid_utf8_and_bad_close` | **FAIL**：非法 UTF-8 用例 `r.next_event().is_err()` |
| T10 | N1 | `rpc.rs::host_of_url` 回退 `split('/')`（不剥 query/userinfo） | `host_of_url_redacts_query_and_userinfo` | **FAIL**：`left: "user:pass@rpc.example:8545" right: "rpc.example:8545"` |
| T11 | N3 | `ws_protocol.rs` 删除 `if masked && reject_masked` 拒绝 | `ws_protocol_rejects_masked_server_frames_invalid_utf8_and_bad_close` | **FAIL**：掩码帧断言 |
| T12 | B3/N1 | `collector.rs::mask_ws_url` 回退旧 `/ws/` 正则 | `collector_units::collector_logs_and_quote_host_redact_secrets` | **FAIL**：日志 `连接 ankr WSS: wss://user:pass@custom.example/SECRET_PATH?apikey=SECRET_QUERY` |
| T13 | T9 | `collector_host.rs::stop` 先停 collectors 再 `resolver.stop()` | `collector_runtime_stop_order_writer_then_resolver_then_collectors` | **FAIL**：`got ["insert:wss_events:1"]`（pending resolved 行未落 tick） |

恢复后再次全量 `cargo test …`：93 suites / 837 passed / 0 failed / 0 ignored（EXIT=0）。

## 8. 诚实缺口核对（M4 Gate 4）

| 缺口 | 核对结论 |
|---|---|
| `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE` | 在位：`richer-cli/src/engine.rs:862` 非 dry-run 仍返回该常量；`richer-engine/.../prod/system.rs:521` 常量文案明确「引擎侧尚未接线…拒绝伪装为已连接采集」 |
| `WSS_TRANSPORT_UNAVAILABLE` | 在位：`prod/system.rs:513/529`，外盘事件泵（`ExternalMarketWatcher` trait 无价格事件泵/`Collector` trait 无宿主 pump 出口）未接线 |
| 外盘生产 watcher | `build_production_watcher`/`feed_watcher_notifications`/tunables 就绪但未接引擎；无真实外网订阅 |
| 真实 ANKR/182 影子对拍 | 本次及被测提交均未提供；零真实外网/真实 key/真实 DB |
| 原提交声明的 Gate 状态 | 未宣称 M4 Gate 完成；本报告同口径，结论仅 scope-limited PASS，不构成 Gate 4 |

## 9. 结论

**PASS（scope-limited）**：对 main `3bbb630e1`（含修复合并 `3cdf98c5e` / 分支 `db78850f6`）的独立复验确认：

1. **B1–B5 五项阻断全部闭合**：`slot0.tick` 按 7-word ABI 正确解码并经 ethers 6.16.0 独立向量全字段验证；全部 ABI 解码路径畸形输入返回 Err、0 panic/OOM（460 显式畸形 + 24,000 fuzz 解码）；外盘/collector/resolver URL 脱敏与 curl 失败固定文案真实阻断全部密钥回显；Flap 实验级 `tokenCreateBackfill.rpcUrl` 与 `quoteRate.backfillRpcUrl` 双 provider 独立解析与 JS 语义一致（矩阵 + 双 loopback 实测）。
2. **N 项与测试盲区**：N1/N2/N3/N6/N7/N9(tunables)/N13/N14 实测已修；T1/T2/T3a/T8/T9 已由 committed 测试覆盖并经 13 项 tamper 反证（全部捕获、恢复后全绿）。残余 N4/N5/N8/N9(SubAck)/N11 与新增非阻断 N15（`parse_curl_stdout` 1xx≠100 / 无 Location 302 边界；fail-loud 影响、无泄露）如实留档；web `db_http.rs` 旧 stderr 透传为范围外风险。
3. **测试与纪律**：93 suites / 837 passed / 0 failed / 0 ignored，`-D warnings` 0 警告，生产源码禁用模式 0 命中，无新增 crate，未改 main/未 push/零真实外网与真实 key。
4. **M4 Gate 4 仍未完成**：引擎 collector host 桥接与外盘事件泵未接线、无真实 ANKR/182 影子对拍；本报告不构成 Gate 4 通过。建议后续优先修 N15 与 web `db_http.rs` 同类 stderr 透传问题，并在引擎接线时注意 R2（legacy `mask_url`）不再用于生产日志。
