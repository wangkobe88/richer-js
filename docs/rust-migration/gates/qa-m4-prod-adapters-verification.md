# QA 独立验收报告：M4 生产网络 adapter（safe curl RPC/getLogs、纯 Rust WS 协议 + openssl 传输、CollectorRuntime、外盘 watcher client）

- 验收人：rm-qa（独立验证）
- 日期：2026-12-25
- 被测提交：`ac60d4128`（`feat(rust-collector,rust-supabase): M4 production network adapters (safe curl RPC/getLogs, pure-Rust WSS protocol + openssl transport, CollectorRuntime host, external watcher client)`）；合并提交 main HEAD `cac308afb4103f2415950efc9225f86dbfa4ea81`（第一父 `3201bfc46`，第二父 `ac60d4128`；声明冲突文件 `richer-cli/src/engine.rs`、`richer-engine/src/lib.rs`）
- 验证快照：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m4-prod-adapters cac308afb`
- 报告分支：`qa/m4-prod-adapters`（基于 `cac308afb`；只提交本报告，不 push）
- 规格/对照：`docs/rust-migration/specs/richer-collector/collector-core.md` §15、`external-market.md` §15、README 交付附录；JS 基线 `src/collectors/{fourmeme-ankr-ws-collector,flap-ankr-ws-collector,external-market-watcher,sender-resolver,wss-event-writer,token-create-backfill}.js`、`src/collectors/external-market/*.js`、`config/default.json`
- 环境：macOS Darwin 24.1.0（arm64）；`cargo`/`rustc` 1.100.1；`openssl` 3.0.16（`/opt/anaconda3/bin/openssl`）；`python3` 3.12.7；`curl` 8.9.1；离线 `--offline`；零真实外网 / 真实 key / 真实 DB；未改 main；未 push；未写 Desktop 仓库（仅只读引用其 `node_modules/ethers@6.16.0` 生成独立 ABI 向量）；独立 probe 临时测试文件与临时证书/目录测后已删除。
- **当前结论：FAIL（scope-limited）** —— 交付的子集内编译/既有回归全绿（584 passed / 0 failed / 0 ignored；15 项 M4 新测试全过；`-D warnings` 0 警告），安全传输主干（0600 `curl -K`、openssl argv 无 key、严格校验标志、watchdog kill+reap、纯 Rust WS 协议）整体扎实，独立探针也证实多数 ABI/路由/运行时/停止顺序语义正确。但存在 **5 项 B 级阻断**：① `slot0` 的 `tick` 从错误的 ABI word 解码（返回 sqrtPriceX96 低 4 字节）；② `decode_uint_array` 对非法 `uint[]` 长度 `Vec::with_capacity` 直接 panic（可被异常 RPC 响应触发崩溃）；③ `resolve_prod_watcher_urls` 错误信息对非 `/ws/<key>` 形状的显式 `wsUrl` 原样回显（泄露路径密钥）；④ curl 失败路径把 `curl` stderr 原样返回，畸形 URL 时 curl stderr 回显含 key 的 URL；⑤ Flap 实验级 `tokenCreateBackfill.rpcUrl` 与 `quoteRate.backfillRpcUrl` 被合并成单一 `logs_url`，与 JS 双 provider 语义不一致（仅非缺省覆盖时触发）。另有 N 项非阻断缺口与测试盲区（§4/§5）。M4 Gate 未完成（引擎侧桥接与真实外网对拍仍缺，§7）。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| 被测提交与合并 | PASS（附注 N12） | `cac308afb` 为 `3201bfc46` + `ac60d4128` 合并；`engine.rs` 同时保留 `Secp256k1WalletFactory::new()` 与 `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE`；`richer-engine/src/lib.rs` 文档合并 signer + M4 缺口；`dotenv` 合并沿用共享解析器；`adapters.rs` 合并后仅 `load_dotenv_file` 改为共享解析。无功能丢失 |
| 编译 / 目标 crate 测试 | PASS | `cargo test -p richer-collector -p richer-engine --offline`：**65 suites，584 passed / 0 failed / 0 ignored**；`prod_adapters` **15 passed**；`richer-cli --test m5_engine_cli` **19 passed**；`richer-engine --test m5_prod_adapters` **29 passed**；`RUSTFLAGS="-D warnings" cargo check -p richer-collector -p richer-engine --tests --offline` exit 0（0 warning）。注：交付说明称 568 passed，本快照实测 584（差异未逐项追溯，合并 main 带入既有测试；M4 新测试 15 项一致） |
| 静态纪律 / 依赖 | PASS | 新增/修改生产代码无 `unsafe`/`.unwrap()`/`.expect(`/`panic!`/`todo!`/`unimplemented!`/`SystemTime`/`.round()`（仅 doc 注释命中）；`Cargo.toml`/`Cargo.lock` 相对 `d0d7b8bd7`/`ac60d4128` 零变更（无新 crate）；新增系统命令仅 `openssl`（`curl` 为既有） |
| 安全审计：curl | **FAIL（B4）** | 0600 `-K` 文件（`create_new`）、Drop/失败路径清理、body 走 stdin、无 shell、`--noproxy *`、超时映射 28、正常失败不泄露；**畸形 URL（未闭合 IPv6）时 `curl` stderr 回显完整 URL（含 path key），`run_curl_raw` 原样返回**（§2 B4） |
| 安全审计：openssl/WS | **FAIL（B3）** | argv 仅 host/port/SNI/`-verify 5 -verify_return_error -verify_hostname host [-CAfile]`，`/ws/<key>` 仅经 stdin/TCP；独立 wrapper 记录 argv 无 key/path；无 CA 与 hostname mismatch 实测拒连；静默服务器 watchdog 500ms 中止且子进程 kill+reap（`kill -0` 失败）；错误事件不含 key；**外盘 watcher URL 解析错误路径泄露非 `/ws/` 形状 URL 的密钥**（§2 B3）。另见 N2–N5/N11 |
| 安全审计：纯 Rust WS | PASS（附注 N2/N3） | SHA-1/`Sec-WebSocket-Accept` 与 Node crypto 向量全匹配；客户端掩码/126/127 长度/分片/控制帧/UTF-8/16MiB 上限/非法帧 Err 无 panic；`/dev/urandom` fail-closed；生产源码 0 unsafe。观察：接受掩码服务端帧（RFC 应拒）、fragment 未剥离（N2/N3） |
| 协议/ABI 正确性 | **FAIL（B1/B2/B5）** | 11 项 `ChainRpc` calldata/result 与 ethers v6 独立向量全一致（`getTokenInfo`/`_tokenInfos`/PCS V2/V3/router/getReserves/getAmountsOut/decimals/slot0 sqrt 等）；`EvmRpc` 多数一致；**`slot0.tick` 错位解码（B1）**；**`getAmountsOut` 大 length 导致 `Vec::with_capacity` panic（B2）**；**Flap 两实验级 RPC 覆盖合并成单一 `logs_url`，与 JS 双 provider 不一致（B5）** |
| CollectorRuntime | PASS（盲区见 N10） | pump 顺序实现与 §15 一致；`stop` 顺序 `eventWriter → senderResolver → collectors` 实现正确；独立 probe 验证 writer 先落 `wss_events` 再落 `wss_price_ticks`、resolver pending 行在 stop 时仍落库；双层 FA 喂食、FM/Flap loopback E2E、SenderResolver 同连接桥均过。交付测试未覆盖 `CollectorRuntime::stop` 顺序（仅核心对象手工模拟） |
| 外盘 watcher prod | PASS（附注 B3/N9） | `AnkrWatcherClient`/`WatcherClientHandle`/`resolve_prod_watcher_urls`/`build_production_watcher` 构造与 loopback 订阅通知过；订阅仅 `pool:<pair>` 红线下沉于既有 watcher core（未改）；URL 解析矩阵与 `mask_ws_url` 规范 `/ws/` 掩码正确；B3 泄露见 §2 |
| 独立 probe（10 项） | **6 PASS / 4 FAIL（对应 B1–B4）** | 见 §3 |
| tamper 反证（10 项） | 9 项被交付测试或独立 probe 捕获；T1/T2/T8 为交付测试盲区（probe 捕获）；T3a 单独移除 `-verify_return_error` 未被检测（单标志隔离盲区，记为 N10） | 见 §6 |
| 诚实缺口核对 | 与提交说明一致（附注 N8/N12） | `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE`、`WSS_TRANSPORT_UNAVAILABLE`、外盘事件泵缺口、`tm2_token_infos` 默认地址、TLS 环境依赖、无真实外网/影子/真实 key 均如实；**未宣称 M4 Gate 完成**。小偏差：README/spec 附录仍写分支"未合并"；预检函数未接入生产入口；测试数说明 568 vs 实测 584 |
| **M4 Gate** | **未完成 / FAIL** | 本次为 adapter 子集独立 QA；引擎 collector host 桥接与外盘事件泵未接线，无 182/真实 ANKR/真实 WSS 影子对拍 |

## 1. 验证证据明细

### 1.1 提交/合并/worktree

```text
$ git -C /Users/nobody1/Codes/richer-js log --format='%h %p %s' -1 cac308afb
cac308afb 3201bfc46 ac60d4128 feat(rust-collector,rust-supabase): M4 production network adapters ...
$ git diff ac60d4128 cac308afb --stat -- rust/crates/richer-cli/src/engine.rs rust/crates/richer-engine/src/lib.rs \
    rust/crates/richer-collector/src/adapters.rs
 engine.rs | 10 +-   (保留 Secp256k1WalletFactory + ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE；非 dry-run 仍返回 ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE)
 lib.rs    |  7 +-   (signer 文档 + M4 缺口文档合并)
 adapters.rs | 18 +-  (仅 load_dotenv_file 改为共享 richer_core::dotenv)
```

- 合并解决采用 `git show --cc cac308afb -- engine.rs lib.rs` 逐段核对：`Secp256k1WalletFactory` 与 `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE` 同时在位；`UnavailableExternalMarketFactory` 仍用于 dry-run 构建的 `ports.external_market_factory`（`engine.rs:962`），非 dry-run 在 `build()` 最前 fail-loud。`m5_engine_cli` 19 passed 包含 `production_ports_factory_dry_run_builds_and_real_run_fails_loud`。
- 未改 main、未 push；所有构建/测试/tamper 均在 `/private/tmp/qa-m4-prod-adapters`；tracked 文件验证后 `git status --short` 为空（临时 probe 已删）。

### 1.2 测试与告警（真实计数）

```text
$ source "$HOME/.cargo/env"
$ cargo test --manifest-path /private/tmp/qa-m4-prod-adapters/rust/Cargo.toml \
    -p richer-collector -p richer-engine --offline
# 65 个 test result 块：test result: ok. ... ; exit 0
# 合计 584 passed / 0 failed / 0 ignored
#   richer-collector: 127 passed（含 tests/prod_adapters.rs 15 passed）
#   richer-engine:    457 passed（含 tests/m5_prod_adapters.rs 29 passed；既有基线）
$ cargo test ... -p richer-collector --test prod_adapters --offline
running 15 tests ... 15 passed; 0 failed; 0 ignored (0.97s)
  (含 threaded_ws_transport_tls_loopback_with_openssl_s_client ... ok)
$ cargo test ... -p richer-cli --test m5_engine_cli --offline
test result: ok. 19 passed; 0 failed; 0 ignored
$ cargo test ... -p richer-engine --test m5_prod_adapters --offline
test result: ok. 29 passed; 0 failed; 0 ignored
$ RUSTFLAGS="-D warnings" cargo check ... -p richer-collector -p richer-engine --tests --offline
Finished dev profile ... (exit 0，0 warning)
```

- TLS 用例实际执行判定：本机 `openssl` 3.0.16 / `python3` 3.12.7 可用，`check_openssl_available()` 返回 Ok（独立 probe 调用）；`prod_adapters` TLS 用例 ~0.9s 并生成自签证书完成 `openssl s_client` 子进程往返；独立 TLS probe（§3.2）进一步独立确认真实 TLS 路径、hostname mismatch 与 watchdog。注意该测试在工具缺失时 `return` 静默通过（无 `#[ignore]` 标记，N10）。
- worktree 无未跟踪 `config/strategy-packs`；本报告未跑 `cargo test -p richer-cli` 全量（仅任务要求的 `m5_engine_cli`），`tools_cli7` 的既有缺 pack 问题未触及。
- 静态扫描：对 `d0d7b8bd7..cac308afb` 新增生产行（collector/supabase/engine/cli）grep `unsafe|\.unwrap\(|\.expect\(|panic!|todo!|unimplemented!|SystemTime|\.round\(\)` 仅命中两处文档注释；新文件 `ws_protocol.rs`/`ws_transport.rs`/`rpc.rs`/`collector_host.rs`/`external_market/prod.rs`/`curl_transport.rs` 0 命中生产禁用项。`git diff ... -- rust/Cargo.toml rust/Cargo.lock rust/crates/*/Cargo.toml` 为空（无新 crate）。

### 1.3 安全审计要点（按检查项）

1. **curl（`richer-supabase/src/curl_transport.rs`，`richer-engine/.../curl_http.rs` 仅 re-export）**
   - URL 与全部 header（含 `apikey`/`Authorization`）写入 `std::env::temp_dir()/richer-curl-<pid>-<seq>-<attempt>.conf`，`OpenOptions::create_new(true)` + `mode(0o600)`；`CurlConfigFile::Drop` 删除；写失败路径先删文件再 Err；spawn/stdin/wait 失败均随 guard drop 清理。独立 probe 在连接拒绝失败路径前后扫描临时目录，无新增 `richer-curl-*` 残留；权限实测 `0o600`（tamper T4 改 0644 被交付测试捕获）。
   - argv 仅 `-sS -L --noproxy * -m <ceil(s)> -K <conf> -i [-X method|--head] [--data-binary @-]`；URL/header/body 均不在 argv（独立 probe 检查 `args.join` 无 secret；tamper T5 将 URL 放 `-H` 被交付测试 `prod_adapters.rs:1382` 捕获）。
   - body 经 stdin（`@-`）；`Command::new` 无 shell 插值；`--noproxy *` 实测存在；`-m` 秒级向上取整；exit 28 → `请求超时（超过 X 秒）`；HTTP 非 2xx / JSON-RPC error / 非法 JSON fail-loud；正常连接拒绝/502/超时/非法 JSON 错误均不含 URL/key（probe 第 4 项）。
   - `curl_config_quote` 拒绝 `\n`/`\r`/`\0` 并转义 `\`/`"`（probe 验证）。
   - **失败路径泄露（B4）**：`run_curl_raw` 非零退出把 `out.stderr` 原样作为 Err 返回（`curl_transport.rs:246-251`）；实测 URL `http://[::1/SECRET_CURL_KEY_...`（未闭合 IPv6）时 curl stderr 为 `curl: (3) bad range specification in URL position 9:\nhttp://[::1/SECRET_CURL_KEY_...`，完整回显含路径 key 的 URL（§2 B4）。
   - 残余观察：`-L` 跟随重定向；curl 会在重定向时转发自定义 header（`Authorization` 默认跨域剥离但 `apikey` 等自定义头不保证），依赖端点可信；未做独立测试（N）。
2. **openssl s_client（`ws_transport.rs`）**
   - argv 固定 `s_client -quiet -connect host:port -servername host -verify 5 -verify_return_error -verify_hostname host [-CAfile ...]`；host/port/SNI 仅来自解析后的 URL authority；`/ws/<key>` 路径经 stdin/连接字节流发送。独立 probe 用 wrapper 脚本记录每次 argv 并 exec 真 openssl：记录中无 `/ws/` 与 key 子串，含 `-verify_return_error`/`-verify_hostname`/host。
   - 严格证书验证：自签 CA（CN/SAN `other.local`）+ `wss://localhost` + `-CAfile cert` 实测**不发送 101 不 Open**并 Error+Close 结束；无 CA 连接受信测试（交付 15 项用例与独立 probe 的 watchdog 分支均实测拒连）；tamper T2 移除 `-verify_hostname` 后独立 probe 捕获 Open（交付测试仍绿=盲区）；tamper T3b 将 `-verify 5` 改为 `-verify 0` 并去除严格选项被交付 TLS 测试捕获（`verification unexpectedly passed`）。
   - watchdog：TLS 管道无 read timeout（stdout 阻塞读）；`connect_timeout_ms`（缺省 15s）watchdog 在未 `opened` 时 `abort()`（kill+wait 子进程、shutdown TCP、状态 CLOSED）；独立 probe 对“accept 后不握手”的静默 TCP 服务以 500ms 超时实测 ~0.5s 内 Error+Close，无 Open，错误文案 `WSS 连接超时`；wrapper 记录的子进程 pid 在 drop 后 `kill -0` 失败（无僵尸/残留）；正常 hostname mismatch 后子进程同样回收。
   - 错误事件不含 key/path（probe 断言 dump 不含 secret）；`openssl` stderr 被丢弃 → 证书/主机名校验失败与对端普通关闭文案同为 `WSS 握手期间连接被关闭`（N4 可诊断性弱）；IPv6/IP 字面量 host 用 `-verify_hostname` 而非 `-verify_ip`（N4）；`ws://` 明文对任意 host 放行，仅在注释声明 loopback/测试用途（N5）。
   - 降级/启动预检：`check_openssl_available()` 检查 `version` + `s_client -help` 含两严格选项；本机通过。预检函数未被任何生产入口调用（`ProductionPortsFactory` 非 dry-run 先返回 `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE`；dry-run 零 spawn；`CollectorRuntime::build` 不调用）→ N8。
   - `close()`/close 回显先写 close 帧再立刻 `abort()` kill openssl 子进程，TLS 下 close 帧可能未及转发（竞态，N11）；watchdog 线程为 detached，但通过 cancel channel 在 open/abort 时退出（probe 未见泄漏）。
3. **纯 Rust WebSocket 协议（`ws_protocol.rs`）**
   - `sha1` 与 Node `crypto.createHash('sha1')` 在长度 `{0,1,3,55,56,63,64,65,119,120,128,1000}` 全一致；`accept_key` 与 Node SHA1(key+GUID)+base64 的 5 组向量全一致（含标准 `dGhlIHNhbXBsZSBub25jZQ==` → `s3pPLMBiTxaQ9kYGzzhZRbK+xOo=`）。
   - 客户端帧：长度 0/125/126/65535/65536 的头部 marker/扩展长度/掩码位与独立反转掩码还原一致；每帧新 mask。
   - 服务端帧解析（独立 probe）：7/16/64 位长度、分片重组（分片间插入 Ping）、Ping/Pong/Close（含空负载与 1000 code）、Binary；非法输入全部 `Err` 不 panic：RSV 非零、未知 data/control opcode、无起始 continuation、分片中再起 data、控制帧分片、控制帧 >125、非法 UTF-8（单帧与跨分片）、单帧/分片累计超 `max_message_bytes`、声明 64 位超大长度（`u64::MAX`）在分配前拒绝、头部截断返回 None、close 负载 1 字节。握手校验变体：非 101/缺 Upgrade/缺 Connection upgrade/错误 Accept/非 HTTP 状态行均 Err；小写 header、`Connection: keep-alive, Upgrade` 通过。
   - 观察：`FrameReader` 接受被掩码的服务端帧（RFC 6455 §5.1 要求客户端遇掩码帧失败）→ N3；close reason 用 `from_utf8_lossy`、close code 范围/非最小长度编码未校验 → N3；`parse_ws_url` 对路径后的 `#fragment` 不剥离（`wss://rpc.ankr.com/ws/KEY#frag` → path `/ws/KEY#frag`）→ N2；随机源 `/dev/urandom` 16 字节每次成功且互异，失败仅返回 Err（fail-closed；无法在不改环境污染设备下注入失败）。
4. **静态/依赖**：见 §1.2；生产新增源码 0 unsafe（未加 `#![forbid(unsafe_code)]`，仅扫描结论）。

### 1.4 ABI / 路由 / 协议语义独立对拍（详见 §3）

- 以 `ethers@6.16.0` 的 `Interface.encodeFunctionData` / `AbiCoder.encode` 生成独立向量（只读引用本机 `node_modules`，未写 Desktop），喂给 `CurlRpc` 的 loopback/注入 transport，逐项断言 calldata 与解码结果：
  - 全部匹配：`helper_get_token_info`（12 字段、uint256 max、bool）、`tm2_token_infos`（13 字段、index 5 maxRaising、BigUint > u64）、`factory_get_pair`、`pair_reserves`（uint112 max）、`pair_token0`、`v3_factory_get_pool`（uint24 fee）、`v3_liquidity`（uint128 max）、`v3_slot0_token0`（sqrtPriceX96 大整数、token0）、`erc20_decimals`、`router_get_amounts_out`（offset/len/3 元素大整数）、`eth_getLogs`（数组 address、hex from/to、topics[0]）、`get_logs_single`（字符串 address）、`eth_getBlockByNumber`（hex blockTag、timestamp）。
  - `EvmRpc`：`block_number`、`get_pair`/`get_pool` blockTag `0x64`/`latest`、`get_reserves`（含 uint32 4294967295）、`token0`/`token1`、`decimals`、`symbol`（UTF-8 `PEPE🚀`）、`balance_of`、`liquidity`、`observations`（blockTimestamp/tickCumulative/u160 低 64 位/initialized）均匹配；**`slot0.tick` 不匹配（B1）**。
  - 路由：`collector_rpc_from_env`（环境无 ANKR → main dataseed，helper/logs None；有 `ANKR_WS_URL` key → main dataseed、helper=logs=`https://rpc.ankr.com/bsc/<key>`）；`collector_rpc_for_platform` FM `tokenCreateBackfill.rpcUrl` 覆盖 logs；Flap `ankrFromEnv` 保持 ANKR；**Flap 两覆盖语义分叉（B5）**；分离 backend 探针确认 helper→helper_url、PCS→main、getLogs/getBlockByNumber→logs_url。
  - 错误映射：HTTP 200 JSON-RPC error→message；HTTP 502 文本→`RPC HTTP 502: ...`；HTTP 200 非 JSON→`RPC JSON invalid`；超时（`RpcClient::with_timeout_ms(400)`→curl exit 28）→`请求超时（...）`；均不含 secret。
  - 协议边界：`eth_getLogs` 结果 `null` 视为空数组；`parse_curl_stdout` 100 Continue + 200 / LF-only 解析通过。

### 1.5 CollectorRuntime / 外盘 / 合并语义

- `RuntimeDeps`/`CollectorRuntime::build` 按平台构造 collector，共享注入的 `SenderResolver`/`EventWriterHandle`/`SharedDbClient`；`pump` 顺序：transport events → collector timers → resolver timers+rows → eventWriter retry；`stop` 顺序：eventWriter → resolver → collectors。独立 probe（§3.5/3.6）以记录型 `DbClient` 断言 `insert:wss_events:1` 先于 `upsert:wss_price_ticks:1`；resolver 挂起行在 stop 时仍进入 tick buffer 并落库（`wallet_ticks` 同步喂食）；tamper T1/T9 反转顺序被 probe 捕获。
- 交付的 FM/Flap loopback E2E、SenderResolver 同连接 WSS bridge（id≥100）+ 两阶段 FA（price 段 deferWallet + wallet 段）均通过；`http_provider_factory` 单测通过。注意 `CollectorRuntime::build` 不自动为传入 resolver 注入 `http_provider_factory`（N7）。
- 外盘：`resolve_prod_watcher_urls` 矩阵（仅 env、显式 ws/http、`ANKR_HTTP_RPC_URL`、缺 env 报错）与 `mask_ws_url` 对标准 `wss://rpc.ankr.com/bsc/ws/<key>` → `***` 正确；`build_production_watcher` 无 env 显式 loopback 构造成功；订阅只由 `ExternalMarketWatcher::watch` 以 `pool:<pair>` 发起（既有 core 未改；prod 仅提供传输/句柄），未发现订阅 factory/router 全局路径。`WatcherClientHandle::add_subscription` 同步返回 Ok（记为 spec 附录 divergence 候选 #3）；ack 超时只 settle promise、无 `ClientEvent` 事件（N9）。
- 合并：见 §1.1；非 dry-run 仍 fail-loud `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE`；`UnavailableExternalMarketFactory` 仍返回 `WSS_TRANSPORT_UNAVAILABLE`（文案更新为引擎事件泵缺口），`m5_prod_adapters` 断言通过；`EnginePortsFactory`/`Collector`/`ExternalMarketFactory` trait 仍无 pump/回调出口（已核对 `richer-engine/src/traits.rs:343-360,534-568`）。

## 2. 阻断项（B 级）与发现清单

### B1（协议/ABI 解码，阻断）`slot0.tick` 从错误 word 读取
- 位置：`rust/crates/richer-collector/src/rpc.rs:467-470`（`decode_slot0`）。
- 事实：`tick_raw` 取 `bytes[28..32]`（即第 0 个 word `sqrtPriceX96` 的低 4 字节），正确应为第 1 个 word 低 4 字节 `bytes[60..64]`。
- 独立证据：ethers 编码 `slot0(sqrtPriceX96=1461446703485210103287273052203988822378723970341, tick=-887272, ...)` 输入，Rust 解码 `sqrt_price_x96` 正确但 `tick=1670941989 (0x63988d25 = sqrtPriceX96 低 4 字节)`，期望 `-887272`；正 tick/其他 sqrt 值同样错位。交付测试 `curl_rpc_loopback_end_to_end` 只断言 `sqrt_price_x96`/`token0`，未断言 `tick`，故未捕获。
- 影响：`EvmRpc::slot0` 公开返回的 `Slot0.tick` 恒错（`ChainRpc::v3_slot0_token0` 丢弃 tick，故当前 collector 报价换算未受影响；外盘 `read_v3_state` 目前只用 sqrtPriceX96/observationIndex/liquidity/token0/token1）。属协议/ABI 语义错误，后续任何 tick 消费方会拿到脏值。
- 建议：改为 `bytes[60..64]`（或按 word 切片 `word_to_low_u64(&bytes[32..64]) as i32 as i64`），并补 ethers 负/正 tick 用例。

### B2（健壮性/安全，阻断）`decode_uint_array` 对非法长度 panic（可崩溃进程）
- 位置：`rust/crates/richer-collector/src/rpc.rs:438-458`（`len = word_to_low_u64(...)` 后直接 `Vec::with_capacity(len)`）。
- 独立证据：注入 `getAmountsOut` 响应 `0x<offset=0x20><length=0xff..ff>`（无元素），`router_get_amounts_out` 在 `Vec::with_capacity(usize::MAX)` 触发 `capacity overflow` panic（`alloc/src/raw_vec/mod.rs:29`）；更大但有限长度会先尝试巨量分配（OOM abort）。`getAmountsOut` 用于 `Collector::fetch_bnb_usd`（每个 BNB/USD 刷新周期主 RPC 调用），malformed/buggy RPC 响应可导致宿主进程崩溃而非返回 Err。
- 建议：分配前校验 `len <= (bytes.len() - len_end) / 32` 且偏移按 32 对齐；用 `try_reserve` 或逐项检查；补畸形长度/短数据反证单测。

### B3（安全，阻断）`resolve_prod_watcher_urls` 错误文案泄露显式 `wsUrl` 密钥
- 位置：`rust/crates/richer-collector/src/external_market/prod.rs:563-568`；`ankr_ws_client::mask_ws_url`（`:207-228`）仅替换 `/ws/[^/?]+`。
- 独立证据：`WatcherConfig.ws_url = Some("wss://custom.example/SECRET_PATH_0123456789abcdef")`、无 `httpUrl`/env → 返回 Err 文案 `...: wss://custom.example/SECRET_PATH_0123456789abcdef`（原样含 secret）。标准 `wss://rpc.ankr.com/bsc/ws/<key>` 会正确掩码为 `/ws/***`；但任何非 `/ws/` 形状、密钥在路径/查询中的显式 URL 都会在错误中泄露（该 Err 通常被上层日志/告警记录）。
- 建议：错误文案不回显 URL（仅打 `mask_ws_url` 后仍不安全的应直接省略或只给 host）；`mask_ws_url` 无法覆盖任意秘密位置时不要使用原 URL；补非 `/ws/` 形状反证测试。

### B4（安全/错误路径，阻断）curl stderr 原样返回导致畸形 URL 回显密钥
- 位置：`rust/crates/richer-supabase/src/curl_transport.rs:246-251`（`run_curl_raw` 非零退出返回 `stderr`）。
- 独立证据（Rust 调 `run_curl_raw`）：URL `http://[::1/SECRET_CURL_KEY_0123456789`（未闭合 IPv6）+ 该 key header，返回 `Err("curl: (3) bad range specification in URL position 9:\nhttp://[::1/SECRET_CURL_KEY_0123456789\n        ^")`，完整泄露 URL 路径密钥。正常连接拒绝/DNS/不支持协议/502 错误不泄露，但 URL 语法错误路径会。由于配置错误（手抖/拼接）即可触发，且 `rpc.rs` 文档声明“错误不泄露 URL”，列为阻断项。
- 建议：不再直接透传 curl stderr；仅映射为 curl exit code/分类（超时/连接/证书/协议），需要 stderr 时先做 URL/key 脱敏或仅保留 `(N)` 与固定文案；补畸形 URL 反证测试。

### B5（语义/配置路由，阻断）Flap 实验级 `tokenCreateBackfill.rpcUrl` 与 `quoteRate.backfillRpcUrl` 合并丢失语义
- 位置：`rust/crates/richer-collector/src/rpc.rs:507-568`（单一 `logs_url`）、`rust/crates/richer-collector/src/adapters.rs:221-248`（`collector_rpc_for_platform` 先 tcb 后 quoteRate 覆盖同一 logs_url）。
- JS 对照：`flap-ankr-ws-collector.js:1129-1143`（quote 回放 provider=`quoteRate.backfillRpcUrl`/ankrFromEnv/主 RPC）、`:1315-1321`（tokenCreate 回填 provider=`tokenCreateBackfill.rpcUrl`→ANKR→主 RPC）是两个独立 provider；Rust collector core 本身也保留两个解析函数（`resolve_backfill_rpc_url` / `resolve_token_create_backfill_rpc_url`，`collector.rs:3424-3438,3712-3730`），但实际 `self.rpc` 只能持有一个 `logs_url`，adapter 无法分别承载。
- 独立证据：Flap 同时设置 `tokenCreateBackfill.rpcUrl=https://custom.example/tcb` 与 `quoteRate.backfillRpcUrl=https://custom.example/quote` → Rust 两流程都用 tcb（JS quote 回放应用 quote）；仅设置 `quoteRate.backfillRpcUrl=https://custom.example/quote` → Rust tokenCreate 回填也用 quote（JS 应保持 ANKR）。默认 `backfillRpcUrl:"ankrFromEnv"` 且无自定义时两流程均为 ANKR，与 JS 一致。
- 影响：仅实验级非缺省覆盖时触发；会向错误端点发 `eth_getLogs`/`eth_getBlockByNumber`（可能 -32005 限流/缺归档/数据源不符），属于 QA 要点明确要求对照的语义。建议 `CurlRpc` 增加独立 `quote_logs_url`/`token_create_logs_url`（或 collector 经 trait 取两 URL）并在 adapter 分别注入，补两覆盖同时/单独的反证测试。

### N 级发现（非阻断，需留档/修）

| ID | 位置/主题 | 说明 |
|---|---|---|
| N1 | `rpc.rs:220-231`、`sender_resolver.rs:1816-1827` `host_of_url` | 仅按 `/` 截断；URL 无路径但带查询（如 `https://rpc.example?apikey=SECRET_QUERY`）时 `host()` 返回含 query 串（probe 输出 `rpc.example?apikey=SECRET_QUERY`），resolver “RPC 池就绪”日志可能泄露 query key；也不剥离 userinfo。建议仅取 host[:port] 并掩码 query |
| N2 | `ws_transport.rs:84-102` `parse_ws_url` | 路径后的 `#fragment` 不被拒绝/剥离：`wss://rpc.ankr.com/ws/KEY#frag` → path `/ws/KEY#frag` 被发进 HTTP request-target（RFC 7230 不允许 fragment；无 key 泄露） |
| N3 | `ws_protocol.rs:290-380` `FrameReader` | 接受被掩码的服务端帧（RFC 6455 §5.1 要求客户端失败）；close reason `from_utf8_lossy` 宽松、close code 范围与非最小长度编码未校验（客户端本地解析鲁棒性，非 DoS） |
| N4 | `ws_transport.rs:180-200, 700-760` | TLS 验证失败 stderr 丢弃，事件仅 `WSS 握手期间连接被关闭`（与普通 EOF 无法区分，可诊断性弱）；host 为 IP 字面量时用 `-verify_hostname` 而非 `-verify_ip`（自签 IP SAN 会失败；生产 DNS 主机不受影响） |
| N5 | `ws_transport.rs:84`、`parse_ws_url` | `ws://` 明文对任意 host 放行，无 loopback/明文限制或告警；注释声明 loopback/测试用途但无强制；误配时 `/ws/<key>` 明文出行 |
| N6 | `rpc.rs:487-498` `decode_observations` | `tick_cumulative`(int56) 按 `word_to_low_u64` 无符号截断、`seconds_per_liquidity_cumulative_x128`(uint160) 截断为低 64 位；当前下游只用 `block_timestamp`，字段公开 API 精度与 ethers 不一致 |
| N7 | `collector_host.rs`、`rpc.rs:244` | `http_provider_factory()` 存在但 `CollectorRuntime::build`/任何生产构造不自动对注入 resolver 调 `set_provider_factory`；若宿主像 JS `new SenderResolver` 一样注入未设置 factory，providers=[]，所有 RPC 回查失败→sender=NULL。需在接线切片文档/工厂中强制 |
| N8 | `prod/mod.rs:58`、`collector_host.rs:351-360` | `check_production_network_prereqs()`/`check_curl_available` 未被任何生产入口调用（非 dry-run 先因桥接缺口返回；dry-run 零 spawn；CollectorRuntime 不调用）；`production_db_factory_from_env` 对 env 配置错误静默降级为 `UnavailableDb` 而非 build 时 fail-loud |
| N9 | `external_market/prod.rs:254-262`、`ankr_ws_client.rs:600-620` | `AnkrWatcherClient` 仅转发 `pingIntervalMs`，JS 的 heartbeat/rpcTimeout/subAck/reconnect 可调项不在 Rust `WatcherConfig`；SubAck 超时只 settle promise 不发 `ClientEvent`，`drain_errors()` 看不到 ack 超时（prod handle 同步返回 Ok，与 spec 附录 divergence #3 一致） |
| N10 | 交付测试盲区 | (a) `prod_adapters` TLS 用例工具缺失时 `return` 静默通过（无 ignore 标记）；(b) 无 hostname mismatch 用例（T2 改交付仍绿）；(c) 无 `CollectorRuntime::stop` 顺序断言（T1/T9 改交付仍绿）；(d) 无非法 UTF-8 帧用例（T8 改交付仍绿）；(e) 无畸形 RPC 结果/大长度用例（B1/B2）；(f) 无 URL mask 错误路径用例（B3）；(g) 无 TLS argv wrapper 实测/子进程 reap 断言（probe 已补） |
| N11 | `ws_transport.rs:438-451,560-600` | `close()`/close 回显写 close 帧后立即 `abort()` kill openssl，TLS 下 close 帧可能未转发；watchdog 线程 detached 但 cancel channel 收束（probe 无残留） |
| N12 | 文档 | README 交付附录与两份 spec §15 仍写分支 `feat/m4-prod-adapters`“未合并”（实际已合入 `cac308afb`）；README 顶部“最后同步 HEAD”仍 `4f6f93e5f`；说明“568 passed”与合并后实测 584 不一致 |
| N13 | `rpc.rs:438-458` | `decode_uint_array` 假设 offset/len_end 对齐 32；非对齐畸形 offset 会解码错位（malformed 才触发；B2 修复时一并校验对齐） |
| N14 | `curl_transport.rs:176-201` `parse_curl_stdout` | 以 `data.starts_with("HTTP/")` 循环剥离 header；若响应体以 `HTTP/` 开头且含 `\n\n` 会被误当 header（JSON 响应不受影响） |

## 3. 独立 probe（10 项；临时文件未入仓库）

方法：在快照内临时新增 `rust/crates/richer-collector/tests/m4_qa_probes.rs`（完成验证后已删除，未提交），使用真实公开 API + loopback TCP/HTTP/TLS + 注入 transport + 独立 Node/ethers 生成向量；`--test-threads=1 --nocapture`。

| # | probe | 结果 | 关键输出/断言 |
|---|---|---|---|
| 1 | `probe_ws_protocol_vectors_and_boundaries` | PASS（2 观察） | Node sha1 12 长度 + accept 5 向量全匹配；帧 0/125/126/65535/65536 头/掩码/反掩码一致；分片+Ping 交错、ping/pong/close/binary、RSV/opcode/continuation/控制帧约束/UTF-8 单帧与跨分片/超限/64 位巨长/截断/close 1 字节全 Err 无 panic；握手变体全判对；`parse_ws_url` 8 类非法输入 Err 且不含 key；观察：`FRAGMENT_NOT_STRIPPED path=/ws/KEY#frag`、服务端掩码帧被接受 |
| 2 | `probe_tls_hostname_mismatch_argv_and_watchdog` | PASS | wrapper 记录 argv 无 secret/`/ws/`，含 `s_client -verify_return_error -verify_hostname localhost`；SAN `other.local` 证书 + `wss://localhost` + CAfile：无 Open、Error+Close、事件无 secret；静默 TCP 服务：~0.5s 内超时 Close、无 Open、事件无 secret、子进程 `kill -0` 失败（已回收） |
| 3 | `probe_curl_security_and_abi_vectors` | PASS | 11 项 `ChainRpc` calldata/结果与 ethers v6 向量全一致；helper blockTag `0x10`/tm2 `latest`/PCS 地址断言；getLogs 数组/单址/hex 块号；200 error/502/非 JSON/超时错误映射且无 secret；0600+Drop 删除；连接拒绝失败路径临时文件 0 残留；`curl_config_quote` 拒换行/回车/NUL、转义引号/反斜杠；`build_curl_args` 无 secret 且含 `--noproxy *`/`@-`/`-K` |
| 4 | `probe_rpc_routing_and_overrides` | PASS（记录分叉） | env 无/有 ANKR → main/helper/logs 路由正确；FM tcb 覆盖正确；`ankrFromEnv` 保持 ANKR；三个独立 backend 验证 helper→helper_url、PCS→main、getLogs/getBlockByNumber→logs_url；输出 `ROUTING_DIVERGENCE` 两条（B5 证据） |
| 5 | `probe_runtime_stop_and_pump_order` | PASS | 共享 resolver 挂起 contract-trader 行 + 两阶段 FA：stop 时经 bridge 拒绝/停止态补 NULL 落 `upsert:wss_price_ticks`，wallet 段补喂，`selects=0`；tamper T9 反转顺序后 `stop tables=[]` 被捕获 |
| 6 | `probe_runtime_stop_order_writer_first` | PASS | 预排队 event row + buffered tick：stop 写序列 `["insert:wss_events:1","upsert:wss_price_ticks:1"]`（writer 先于 collector）；tamper T1 反转后序列颠倒被捕获 |
| 7 | `probe_external_watcher_prod_urls_and_watcher` | **FAIL（B3）** | 仅 env/显式 ws+http/`ANKR_HTTP_RPC_URL`/缺 env 报错均正确；`build_production_watcher` 显式 loopback 构造成功（`BUILD_WATCHER_OK`）；`MASK_ERROR` 原样含 `SECRET_PATH_0123456789abcdef` → 断言失败（B3 证据） |
| 8 | `probe_malformed_rpc_uint_array_no_panic` | **FAIL（B2）** | `catch_unwind` 捕获 `capacity overflow` panic（`alloc/src/raw_vec/mod.rs:29`），`PANIC_REPRODUCED` |
| 9 | `probe_evm_rpc_vectors_and_boundaries` | **FAIL（B1）** | `get_pair`/`get_pool`/`get_reserves`/`token0`/`token1`/`decimals`/`symbol`/`balance_of`/`liquidity`/`slot0` sqrt+6 字段/`observations`/blockTag 均通过；`SLOT0_TICK_GOT=1670941989 EXPECTED=-887272` 失败；观察 `HTTP_PROVIDER_HOST_OBSERVATION=rpc.example?apikey=SECRET_QUERY`（N1） |
| 10 | `probe_curl_malformed_url_error_leak` | **FAIL（B4）** | `CURL_MALFORMED_URL_ERR` 含完整 `http://[::1/SECRET_CURL_KEY_0123456789` → 断言失败（B4 证据） |

汇总：`test result: FAILED. 6 passed; 4 failed; 0 ignored`（4 个失败均对应真实发现，不是 probe 缺陷）。

## 4. 测试盲区记录（N）

见 §2 N10。另有 spec §15.3 已承认的缺口：引擎 collector 宿主接线缺失、外盘事件泵缺失、TLS 用 `openssl s_client` 子进程（候选 divergence）、`tm2_token_infos` 固定默认 TokenManager2 地址、TLS 测试依赖 runner 的 `openssl`+`python3`；均与交付说明一致。未发现“假完成”：非 dry-run 生产路径显式 `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE`，外盘工厂显式 `WSS_TRANSPORT_UNAVAILABLE`，未伪装已接线。

## 5. 源码与安全结论汇总

- 安全传输**设计**达标：curl secrets 只进 0600 `-K` 临时文件（create_new + RAII + 失败清理，不进入 argv/shell），openssl argv 仅 host/port/SNI/严格校验标志、`/ws/<key>` 仅 stdin、watchdog kill+wait、`ws://` 仅明文测试；纯 Rust WS 协议与 SHA1/base64 与标准/Node 向量一致，非法帧 fail-loud 无 panic，随机源 fail-closed，生产 0 unsafe。
- 但**实现存在 4 个安全/协议缺陷**（B1–B4）与 **1 个配置语义缺陷**（B5），其中 B1/B2/B4 位于 M4 新生产代码，B3 位于 M4 新外盘 adapter；按“B 级必须阻断”标准判定 **FAIL**。
- M4 Gate（Gate 4）仍**未完成**：本次范围仅是 adapter 库 + 单元/loopback 测试；无 182 运行、无真实 ANKR HTTP/WSS 外网对拍、无真实 WSS 影子、无真实 key/真实 DB、无引擎端到端接线。

## 6. tamper 反证（≥5 项；均为临时修改后 `git checkout --` 还原）

| # | 篡改（生产文件） | 预期检测 | 实际结果 |
|---|---|---|---|
| T1 | `collector_host.rs` `stop()`：writer stop 移到 collectors 之后 | 反转红线顺序 | 交付 `prod_adapters` **15 passed（盲区）**；独立 probe `probe_runtime_stop_order_writer_first` FAIL：`got ["upsert:wss_price_ticks:1", "insert:wss_events:1"]` |
| T2 | `ws_transport.rs`：删除 `-verify_hostname` 参数 | 主机名校验关闭 | 交付 TLS 用例 **ok（盲区）**；独立 probe FAIL：`hostname mismatch must not open: [Open, ...]`（服务端 101 成功） |
| T3a | 删除 `-verify_return_error`（保留 `-verify 5 -verify_hostname`） | 证书校验关闭 | 交付 TLS 用例仍 ok（单独移除未触发；本组合下 hostname/verify 仍阻断，记录为 N10 单标志隔离盲区） |
| T3b | `-verify 5/-verify_return_error/-verify_hostname` 改为 `-verify 0` | 全面关闭校验 | 交付 TLS 用例 FAIL（`verification unexpectedly passed`）→ 被捕获 |
| T4 | `curl_transport.rs`：`mode(0o600)` → `mode(0o644)` | 权限放宽 | 交付 `curl_rpc_loopback_end_to_end` FAIL：`left: 420 right: 384`（0644 vs 0600） |
| T5 | `curl_transport.rs`：`build_curl_args` 追加 `-H "X-Qa: <url>"`（key 入 argv，请求仍成功） | key 入 argv | 交付 FAIL：`assertion failed: !args.join(" ").contains(secret)`（`prod_adapters.rs:1382`） |
| T6 | `ws_protocol.rs`：注释掉 `Sec-WebSocket-Accept` 校验 | 握手校验关闭 | 交付 FAIL：`validate_handshake_response(bad...).is_err()`（`prod_adapters.rs:293`） |
| T7 | `rpc.rs` `get_logs`：`topics: [topic0]` → `topics: []` | 白名单过滤编码破坏 | 交付 FAIL：`getlogs_req["params"][0]["topics"][0]` 断言（`prod_adapters.rs:1402`） |
| T8 | `ws_protocol.rs`：文本解码 `from_utf8` → `from_utf8_lossy`（关闭非法 UTF-8 拒绝） | 非法帧放行 | 交付 `ws_protocol_...` **ok（盲区）**；独立 probe FAIL：非法 UTF-8 用例（line 265） |
| T9 | `collector_host.rs`：collectors stop 移到 `resolver.stop()` 之前 | 丢 resolved 行 | 独立 probe FAIL：`stop tables=[]`（pending 行未落库）；交付无 runtime stop 顺序断言 |

说明：T1/T2/T8 证明交付测试存在盲区（独立 probe 补齐）；T3b/T4/T5/T6/T7 证明交付测试能捕获关键回归；T9 证明独立 probe 能捕获 runtime 顺序回归。

## 7. 诚实缺口核对

| 交付说明缺口 | 核对 |
|---|---|
| `ENGINE_COLLECTOR_BRIDGE_UNAVAILABLE`（引擎侧 FA/TokenPool/Callbacks 共享 + 主循环 pump 未接线） | 一致：`richer-cli/src/engine.rs` 非 dry-run 返回该常量；`richer-engine/src/traits.rs` `Collector` 无 pump/回调出口；`m5_engine_cli` 断言通过；`Secp256k1WalletFactory` 已保留在 dry-run 构建 |
| `UnavailableExternalMarketFactory` → `WSS_TRANSPORT_UNAVAILABLE`（`ExternalMarketWatcher` trait 无事件泵出口） | 一致：`traits.rs:534-568` 无 pump/价格回调出口；`engine.rs:962` dry-run 仍用 Unavailable；`m5_prod_adapters` 断言错误文本 |
| 外盘生产 watcher 存在，需宿主周期 `pump` 并喂 `on_client_notification` | 一致：`build_production_watcher`/`feed_watcher_notifications` 就绪但未接引擎；同步 `add_subscription` 与 JS Promise 差异记入 spec 候选 |
| `tm2_token_infos` 固定 `FM_DEFAULT_TOKEN_MANAGER_V2` | 一致：`rpc.rs` `tm2_token_infos` 使用默认常量；实验自定义 `contracts.tokenManagerV2` 未透传（spec gap #4） |
| TLS 使用系统 `openssl s_client` 子进程（无新 crate） | 一致：无 Cargo 变更；`check_openssl_available` 要求 OpenSSL 1.1.1+/3.x；本机 3.0.16 通过 |
| TLS 测试依赖 runner `openssl`+`python3`（缺失跳过） | 一致：代码静默 return（N10 建议改 `#[ignore]` 或打印 skip 标记）；本机实际执行 |
| 无 182 / 真实 ANKR 外网 / 真实 WSS 影子 / 真实 key / 真实 DB | 一致：本次零外网/真实资源；未宣称已测真实外网 |
| M4 Gate 未完成 | 一致：仅 adapter 子集 + loopback/单元；且本次发现 B 级阻断 |

## 8. 结论

**FAIL（scope-limited）**：被测提交 `ac60d4128` / 合并 `cac308afb` 的 M4 production adapter 子集在编译、既有回归（584 passed/0 failed/0 ignored）、`prod_adapters` 15 项、`m5_engine_cli` 19 项、`m5_prod_adapters` 29 项、`-D warnings` 0 警告、安全传输主干与多数 ABI/运行时/停止顺序语义上表现扎实；但存在 **B1（`slot0.tick` ABI 解码错位）**、**B2（`decode_uint_array` 畸形长度 panic/崩溃）**、**B3（`resolve_prod_watcher_urls` 错误泄露显式 wsUrl 密钥）**、**B4（curl 畸形 URL stderr 回显密钥）**、**B5（Flap 两实验级 RPC 覆盖语义与 JS 不一致）** 5 项阻断级发现，以及 N1–N14 非阻断缺口/测试盲区。按 B 级必须阻断的规则，本切片不具备通过 M4 Gate 的条件；M4 Gate 本身亦未完成（引擎桥接/外盘事件泵未接线，未做真实外网/影子对拍）。建议修复 B1–B5 并补对应反证测试（含 hostname mismatch/TLS argv/stop 顺序/UTF-8 畸形/畸形 ABI/URL mask/畸形 curl URL）后再复验。
