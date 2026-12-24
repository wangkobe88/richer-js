# QA：M5 生产 adapter / engine CLI 验证（`87a1319d0`）

- 日期：2026-12-25
- 对象：main commit `87a1319d0`（merge `17d576c06`；`richer-engine/src/abstract/live/adapters/prod/**`、`richer-cli/src/engine.rs`、`backtest.rs` 生产仓库接入、tests `m5_prod_adapters.rs` / `m5_engine_cli.rs`）
- 隔离快照：`/private/tmp/qa-m5-prod`（`git worktree add --detach 87a1319d0`；未改 main 代码/fixtures/spec）
- 构建：`CARGO_TARGET_DIR=/private/tmp/qa-m5-prod-target CARGO_BUILD_JOBS=2`，全部 `--offline`
- 规格基线：`abstract-engine-mechanisms.md` §2/§7/§8/§15/§16/OQ-M5-14、`traders-live.md` §2.2/§3–§4/§8、`richer-collector`/M4 边界；JS 基线 `main.js`/`run-engine.js`/`AbstractTradingEngine.js`/traders

## 结论

**FAIL（需修复后复验）**。

M5 生产 adapter 的主体（安全 curl HTTP/PostgREST/RPC、系统适配器、TraderFactory、仓库映射）与研发自带回归（engine 438 / cli 164 / `m2_t8_cli` 16 / `-D warnings` 0）质量较高，独立探针绝大多数通过。但发现 **2 项阻断性缺陷**（均位于 CLI/生产配置层）与若干非阻塞缺口：

| 级别 | 编号 | 摘要 |
|---|---|---|
| **阻断** | **B1** | `--dry-run` 的失败路径会写 DB：`startup_fail` 无条件 `update_status(failed)`，违反「`--dry-run` 不写状态」；已实测非法策略包 dry-run 与 live dry-run 均发出 PATCH `{"status":"failed",stopped_at…}` |
| **阻断** | **B2** | `StdEnvConfig::with_dotenv_file` 用 `.env` **覆盖**进程环境变量（Node `dotenv.config()` 默认不覆盖）：可把 `RICHER_ENGINE_TEST_MODE=1` 覆盖为 `0` 绕过测试模式安全锁，也会覆盖 `SUPABASE_URL`/`SUPABASE_SERVICE_KEY`/`ANKR_*` 等显式环境配置 |
| 非阻塞 | N1 | `ProductionPortsFactory::build` 在 `--dry-run` 下**并非零 I/O**：恒 `check_curl_available()`（spawn 进程），且真实实验带 `strategyId` 时 build 内 `StrategyPackRepo::find_by_id` 发 PostgREST GET（实测 dry-run 6 次 GET 中含 1 次 build 发起；研发单测行无 `strategyId` 才断言零请求） |
| 非阻塞 | N2 | 生产 `GateServices` 的 DB seam 未接通：`BpDeps` 用默认 `NoopDb` 且 `arb_bot_wallets: Some(vec![])`（抑制 JS 从 `gmgn_wallet_profiles` 加载，并将 arbBot 因子恒成 0/空集）；`CheatDeps.db=None`；真实运行时 BP 分析行/参与画像/create-meta 不会落库或取数（当前被 WSS fail-loud 挡住不触发） |
| 非阻塞 | N3 | `ExecutorStore::list_executors` 未对响应做 `filter_safe_executor_row`（get/insert/update 都过滤）；wire `select=` 已排除 `auth_token`，但若服务端回多余列则 list 原样透出（纵深防御不一致） |
| 非阻塞 | N4 | SIGINT/SIGTERM 优雅退出未实现（`RealRunLoop` 无信号处理；`--max-runtime-ms` 缺省常驻，Ctrl-C 直接终止：不跑 `engine.stop()`、不写 `stopped`/最终快照、不主动释放锁；残留锁靠下次启动 pid 死亡判 stale 清理）。SIGKILL 可遗留 0600 curl 配置（含 service key）在临时目录 |
| 非阻塞 | N5 | 细节 parity：① main.js 预写 running 用 `ExperimentFactory.updateStatus`（无 `updated_at`），`engine.rs:622` 用 `build_experiment_status_patch("running")` 多写 `updated_at`（随后 start 再写一次，最终态不变）；② `run-engine` 对 virtual 也读 `config.virtual.initialBalance`（JS run-engine.js 不传 initialBalance→默认 100）；③ `--max-runtime-ms=` 空串被 `string_to_number("")=0` 接受为 0；④ `engine_kind_for_row` 回退 row.platform（JS 只看 `config.platform || 'fourmeme'`）；⑤ `get_trades` trait 注释写 asc、实现为 desc（与 JS getTrades 一致，注释错） |

未完成缺口（均已显式 fail-loud，未伪造）：真实 ANKR WSS collector/外盘 watcher 传输（`WSS_TRANSPORT_UNAVAILABLE`）、secp256k1 签名（`SECP256K1_SIGNER_UNAVAILABLE`）、真实集成测试（端到端 DB/collector）、SIGINT/SIGTERM。`ProductionPortsFactory` 非 dry-run 在 build 即返回 WSS 不可用（exit 1 + failed 状态），因此当前生产无法真正起引擎，这也限制了阻断项 B2 在当下的实际危害（但属安全锁实现错误，必须在 WSS 接入前修）。

---

## 1. 回归测试结果（全绿，除任务已说明的 `tools_cli7` 快照前提）

| 项 | 结果 |
|---|---|
| `cargo test -p richer-engine --offline` | **438 passed / 0 failed**（含 `m5_prod_adapters` 22/22） |
| `cargo test -p richer-cli --offline`（只读复制 main `config/strategy-packs/trading-standard-v1.json` 到快照后） | **164 passed / 0 failed**（含 `m5_engine_cli` 16/16、`m2_t8_cli` 16/16；未复制前仅 `tools_cli7::strategy_cli_js_oracle_parity` 因缺 pack 快照失败，符合任务说明） |
| `RUSTFLAGS="-D warnings" cargo check -p richer-engine -p richer-cli --offline --tests` / `cargo test --no-run` | **exit 0，0 warning**（全部 test 目标编译通过） |
| `m5_static_guard` / `m5_t9_coverage` | 1/1、3/3 通过；另自扫 `prod/**`+`engine.rs` 无 `unwrap()/expect(/panic!/unsafe/unreachable!/SystemTime` |
| 新增外部 crate | **无**：`Cargo.lock` 仅新增 workspace path 依赖 `richer-cli→richer-engine`、`richer-engine→richer-supabase`，无新 `[[package]]` |
| 宿主路径 | 新代码/新测试/fixture 无 `/Users`、`/home` 路径；fixtures 未改动 |
| 生产模块外部依赖 | `use` 仅 std/serde/serde_json/indexmap/workspace crates；系统调用仅 `curl`（HTTP）、`kill`/`ps`（进程探测）、`std::env`（环境/临时目录） |

## 2. 独立验证（自写探针/差分/假服务，均不依赖研发测试断言）

自写未入库探针：`richer-engine/tests/qa_m5_probe.rs`（8 测试，8/8 通过，已随快照清理）+ Python 本地 loopback 假 PostgREST CLI E2E 脚本（只打 `127.0.0.1`）。

### 2.1 安全 / HTTP adapter（`curl_http.rs`）
通过：
- **0600 + create_new + 不沿用预置 + 不跟随 symlink**：实测预置同名普通文件内容保留（回落到下一临时名）；预置同名 symlink 指向 victim，victim 未被写、返回新路径；权限 `0600`；Drop 删除。
- **写失败 / spawn 失败 / 超时清理**：只读 TMPDIR→`curl config create failed` 无残留；`PATH` 置空→`curl spawn failed` 且临时目录空；loopback 挂起 + `timeout_ms=1000`→`请求超时`（curl exit 28）且配置清理。
- **argv 无秘密**：`build_curl_args` 仅 `-K <path>`/method/`--data-binary @-`/`-i`/`--head`；URL/key/headers 只进 0600 配置文件；控制字符拒绝；HEAD 用 `--head` 不传 `-X`/body。
- **真实 curl loopback 假 PostgREST**：GET wire=`select=id%2Cstatus&id=eq.e+1&order=created_at.desc&offset=5&limit=7`，头 `apikey`/`Authorization: Bearer`/`Accept-Profile: public`（无 Content-Profile）；HEAD wire 带 `Prefer: count=exact`、无 body、`Content-Range: */37` 正确解析；PATCH 走 stdin body、头 `Content-Profile`/`Content-Type`/`Prefer: return=representation`、filter 编码正确；错误 JSON `code/message/details/hint` 逐字保留到 `StoreError`（23505 等）。
- **真实 curl loopback 假 JSON-RPC**：POST body `{jsonrpc:"2.0",id,method,params}`、`eth_chainId` 解析；HTTP 200 error 与 HTTP 502 error 均保留 `code`/`message`/`data`/`info.error.data`/`info.payload.params[0]`/`revert.data`/`transaction.serialized`。

### 2.2 Repository / TraderFactory / GateServices / System
通过（独立探针）：
- `TokenRepo::save_token`：23505→true（`Prefer return=minimal`），500→false，成功→true（JS 口径）。
- `TradeRepo::get_trades`：limit 1001 发 `offset=0&limit=1000`、`offset=1000&limit=1`，`order=created_at.desc`；`get_tokens_meta_for_restore` 201 址分 2 批（200+1，URL 分别 9180/225）——200 与 JS `BATCH_SIZE=200` 一致（注意 200 址 URL 9180 字节，已超 8KB，属 JS 既有口径）。
- `ManualTradeStore`：CAS PATCH `id=eq.r1&status=eq.pending` + `return=representation` + `{"status":"executing"}`；空返回 false/非空 true；锁列白名单拒绝 `auth_token;drop`/`id` 且**不发 HTTP**。
- `ExecutorStore`：get/insert/update 过滤 `auth_token`；get 缺失返回 PGRST116；`ExecutorRepo::load` select `auth_token`（钱包解密需要）；wire 请求 select 列表不含 auth_token。**发现 N3：`list_executors` 未过滤响应**（探针假响应含 auth_token 时原样返回）。
- `ObservationRepo` 列/offset/limit/order；`EventStore::count_buy_signals` HEAD + `action=eq.buy` + `created_at=lte`；`MarketRegimeRepo` upsert `resolution=merge-duplicates`。
- `FreshWalletProfiles`：`address,winrate` keyset `order=address.asc`，小写键，空/字符串数值归一 0；`TpaPreload`：head id、`lt(id)`、`block_time>=since` 过滤与升序排序。
- `HttpChainRpc`（脚本化 transport）：eth_call/estimate_gas 形状（`value:"0x0"`/data hex/latest）、receipt（blockNumber/gasUsed/status/gasPrice/logs）与 null、blockNumber；`wait_for_transaction` timeout→`code="TIMEOUT"`+`is_timeout`+4×500ms sleep；非 timeout RPC 错误原样传播；confirmations=2 等块号推进；`RpcPriceOracle` 成功后缓存、失败保留旧值（2.0 用例）。
- `RpcPriceOracle` 常量 `PCS_V2_ROUTER/WBNB/USDT` 与 JS 一致。
- `ProdTraderFactory`：fourmeme/flap/pcs 构造、`network_rpc_url` 注入（含 config 已有 rpcUrl 优先）、`is_pcs_trader` 仅 PCS 为 true、`gang` 未注册错误文案含支持列表且不含 gang、foreign Trader `share_signer_from` 显式报错、`UnavailableSignerWalletFactory` 返回含 `SECP256K1_SIGNER_UNAVAILABLE`/拒绝伪造签名。
- `GateModuleFlags`：null/缺席→false、严格 `"v2"` 判定、v1 非 factorMode；非法 `gate.activityExemptLevels` 在 `build_production_gate_services` 构造期报 `CheatCheckService 构造失败`（fail-fast）。
- `System*`：UUID 500 个无重复、8-4-4-4-12/version 4/variant 8-b、`portfolio_id/trade_id` 形状；`StdProcessProbe` 当前 pid alive/0/不存在 false/read cmdline；`StdFileSystem` create_new AlreadyExists/缺文件 NotFound/remove；`StdRosterLoader` 相对根读取；`CurlTelegramHttp` 真实 curl loopback POST JSON（URL/头/body/status_text/响应体）通过。
- `UnavailableExternalMarketFactory` 返回 `WSS_TRANSPORT_UNAVAILABLE`；`ProductionPortsFactory` 非 dry-run 返回同错误。

### 2.3 CLI 生命周期（真实二进制 + loopback 假 PostgREST）
通过（E2E，cwd=隔离临时目录、显式 `--env-file`、`SUPABASE_URL=http://127.0.0.1:<port>`）：
- 参数解析/usage/exit codes：`--help` 0；缺 `-e`/未知参数/非法 `--max-runtime-ms` → 2；`--max-runtime-ms=` 空串被接受（N5③）；缺 base 配置→1；缺 `SUPABASE_URL`→1（`DB 配置错误: SUPABASE_URL 未设置`，零请求）；backtest 模式走 engine→1 且写 `{status:"failed",stopped_at}`（无 `updated_at`）。
- `engine -e --dry-run`（virtual 合法 pack）：exit 0，输出 `{ok,dryRun,initialized,experimentId,tradingMode,engineKind,platforms,status}`，无 POST/PATCH，锁已释放；请求均为 GET（experiments×2、strategy_library×2、gmgn_wallet_profiles、trades）；头为 service key `apikey`/`Bearer`+`Accept-Profile: public`。
- `--status`：exit 0 JSON，单 GET，不取锁。
- 锁：活进程锁（cmdline 含实验 id）→ exit 1，**0 请求**，状态未写，锁保留；死 pid/无关 pid/损坏锁文件→清理重试并成功；`--force --dry-run` 先写 `{"status":"initializing"}` 后成功（无 running 预写）；`run-engine` virtual 只写一次 running（start 内）+ stopped；`m5_engine_cli` 覆盖 running 预写顺序与 stop 顺序（collector start→eventWriter stop→senderResolver stop→collector stop）。
- live：`run-engine` 拒绝 live（exit 1、零状态写、锁释放）；`engine` 未 `--approve-live`→exit 3、零状态写、零请求（锁后 load 前拒绝）；`--approve-live` + `RICHER_ENGINE_TEST_MODE=1`→exit 3 `LIVE_TEST_MODE_REFUSED`、零状态写；live dry-run approve 进入 initialize 后因私钥解密失败/外盘 watcher ERROR 失败并写 failed（符合 JS 解密口径；signer fail-loud 由探针单测证明）。
- 非 initializing 无 force→exit 1 并写 `{status:"failed",stopped_at}`；WSS 不可用真实 virtual 启动→exit 1 写 failed。
- **B1 实测**：`--dry-run` 非法 pack 与 live dry-run 失败均发出 PATCH failed；且 dry-run 遇到非 initializing 无 force 同样走 `startup_fail` 写 failed（代码路径 `engine.rs:459-470`）。
- **B2 实测**：进程 `RICHER_ENGINE_TEST_MODE=1` + `--env-file` 写 `RICHER_ENGINE_TEST_MODE=0` → 测试模式锁被绕过，live `--approve-live` 进入 `ProductionPortsFactory`（当前因 WSS fail-loud 停止，未到签名/交易）；`StdEnvConfig::from_pairs([QA_KEY=from_process]) + with_dotenv_file(QA_KEY=from_file)` 实测返回 `from_file`。

### 2.4 零真实网络 / QA 过程披露
- 全部研发/自写测试与 loopback 探针仅使用 fake transport 或 `127.0.0.1`。
- **过程披露**：首轮 CLI 探针中有 2 次子进程未显式传 `--env-file` 且 cwd 为主仓库 `/Users/nobody1/Codes/richer-js`，被 `with_dotenv_file("config/.env")` 读到主仓库真实 `SUPABASE_URL/SERVICE_KEY`（正是 B2 的直接后果），产生 2 次只读 `GET /rest/v1/experiments?id=eq.exp-dry`（PostgREST 返回 `invalid input syntax for type uuid`）。无写库、无交易、无值外泄；随后所有运行改为隔离 cwd + `--env-file missing.env` + loopback `SUPABASE_URL` 重跑，结果如上。该事件不改变代码结论，并进一步佐证 B2 的危险性。

## 3. 修复建议（复验清单）
1. **B1**：`--dry-run` 任何失败路径（load/状态校验/ports build/initialize/Gate0）不得调用 `update_status`；`startup_fail` 增加 `dry_run` 分支只打印+释放锁+exit 1（保留 `--dry-run` 成功路径不写状态）。补单测：dry-run + 非 initializing、dry-run + 非法 pack、dry-run + initialize 失败均零 PATCH。
2. **B2**：`with_dotenv_file` 对已存在键不覆盖（`entry(k).or_insert(v)`，与 Node dotenv 默认一致）；补单测进程 env 优先（`RICHER_ENGINE_TEST_MODE`/`SUPABASE_*`/`ANKR_*`），并复测 live approve + 进程 TEST_MODE=1 + env-file 含 0 仍 exit 3。
3. **N1**：澄清或落实「dry-run 零 I/O 构造」——若要求严格零 I/O，去掉 build 内 pack 查询（由 initialize 结果回填 flags）并避免 dry-run 中 spawn `curl --version`（或明确文档化；同步修正研发测试的“零请求”断言覆盖 `strategyId`）。
4. **N2**：为 `BpDeps/CheatDeps` 提供基于 `PostgrestStore` 的 `DbClient/CheatDb`（arb bot roster keyset 分页、participant profiles、buy_point_analyses/cheat_detection 落库、create meta），去掉 `arb_bot_wallets: Some(Vec::new())` 的强制空集；补一条带 `strategyId` 的 production gate 构造+一次假 DB 数据读取测试。
5. **N3/N4/N5**：`list_executors` 对每行 `filter_safe_executor_row`；实现 SIGINT/SIGTERM 调 `engine.stop()`+释放锁+写 stopped；修正 pre-write running 不写 `updated_at`、`run-engine` initialBalance 语义、`--max-runtime-ms=` 空值报错、`engine_kind_for_row` 只读 config.platform。

## 4. 适用范围声明
本报告仅覆盖 M5 生产 adapter/CLI 切片；WSS collector、secp256k1 签名、外盘真实 WS 与端到端真实集成仍为未完成缺口（已 fail-loud，未伪造），不应据此宣称可上线实盘。
