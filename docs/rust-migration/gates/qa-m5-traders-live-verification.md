# QA 独立验证报告：M5 `traders-live` 切片（commit `b4187795`）

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：commit `b41877955a81a5b4e0563fbd305387b25d628d81` `feat(rust-engine): M5 traders-live slice (4 traders/adapters/crypto/executors/telegram/event, 50 new tests)`
- 方法：`git archive b4187795` 导出到隔离快照 `/tmp/m5tl-verify`（不触碰工作树；快照内加 `config/` 供 `include_str!`，运行 workspace 测试时补 `src/`、`scripts/` 供 JS fixture 读取；临时 Rust 探针只加在 `/tmp` 快照内并已删除）；JS oracle 直读 `/private/tmp/rec-work` 与仓库 `node_modules/ethers`（6.16.0，`package.json` `^6.16.0`），只读未改。
- 规格基线说明：任务给出的 traders-live r3 sha `d6f882fd…` 是 QA PASS `a3342139` 时的版本；commit `b4187795` 内实测 `shasum -a 256` 为 **`c3caf31b46be2fe19f08dd806876c0fc34804f1cbe88850dad8ad4b5928705d1`**，原因是其前 `075213c5` 对 traders-live 改了 2 行（`updateStatus('failed')` payload 口径澄清）及 abstract 5 行，本报告以提交内文件为准（该 2 行不涉及本切片行为）；abstract 实测 `fd138dc2d9093c143e0627b852b091903ef925a6d5884c94bec81d5599181dff`。
- 验证口径：**「本切片」**=commit 自述的 traders + support + adapters + `live_record_trade` 纯 helper（50 新测试）；**「完整 M5」**=traders-live spec §14–§9 全部 live 编排/buy/sell/recovery/manual/external/fixtures。

---

## 0. 结论摘要

| 范围 | 结论 | 一句话说明 |
|---|---|---|
| 可编译/单测/静态纪律 | **部分 PASS / 部分 FAIL** | `cargo test -p richer-engine --offline` **181 passed / 0 failed / 0 ignored**；workspace `cargo test` **1061 passed / 0 failed / 3 ignored**；生产 `src` 0 warning、无禁用项；但**新测试目标 7 个文件共 49 条 warning**（任务要求 0 warning） |
| **本切片验收** | **FAIL** | 存在阻断项：`formatUnits` 语义与 ethers 系统性不符；`FastLegacyNonceManager` 并发 `sendTransaction` 可分配重复 nonce；自研 `U256` 乘法溢出 panic 与 `mul_div_floor` 高除数算错；回执等待非 race 且超时预算可超 2–3 倍；Flap `getInfo` 默认 description 错字且测试锁错；Telegram `formatDate` 用 UTC 而非 JS 本地时区。另有测试弱覆盖/结构性偏差（见 §3/§4） |
| 完整 M5 live 编排 | **未完成（预期边界外，不构成本轮阻断）** | `lib.rs` 明确未落 lifecycle/buy_path/sell_path/signals/scans/recover/manual/live/external 接线；`abstract/live.rs` 仅 `live_record_trade`；`abstract/{recover,manual,external,...}.rs`、`engine/{fourmeme,flap}.rs`、DB/HTTP/RPC/signing 生产 adapter、`rust/fixtures/engine/**` 均未落盘 |

### 0.1 复验 2 结论（commit `e263a6a8`，详见 §8；以上 §1–§7 为初验 `b4187795` 历史记录）

| 范围（复验 2 · `e263a6a8`） | 结论 | 一句话说明 |
|---|---|---|
| 可编译/单测/静态纪律 | **PASS** | `cargo test -p richer-engine --offline` **193 passed / 0 failed / 0 ignored、0 warning**；`cargo check --workspace --all-targets --offline` 仅既有 `richer-config` manifest warning；`cargo test --workspace --offline` **1125 passed / 0 failed / 3 ignored**；生产 `src` 禁用项 0 命中；无新外部依赖 |
| **本切片验收（复验 2 当时）** | **FAIL（窄口，仅 B4 残留）** | **B1/B2/B3/B5/B6/B7 已 CLOSED**；B4 的 race 主路径与 PreApprove 非阻塞已闭合，但仍残留两处 B4 缺陷：**R1** legacy fallback 回执超时仍可越界（`timeout=100ms` 实测 `160ms`）；**R2** `TxSeenSignalSource` 的 WSS arm 在 fastPoll 10s 窗后被失效（11s 已 seen + receipt 就绪，直到 20s deadline 才靠超时回查拿到，JS 在 11s 即拿到）。二者见 §8.3 |
| 完整 M5 live 编排 | **未完成（同初验）** | 本提交仍只含 traders/support/adapters；live 编排/生产 adapter/fixtures 均未落盘（工作树另有并行 WIP，未纳入本快照/结论） |

### 0.2 复验 3 结论（commit `73e8b984`，详见 §9；§8 为复验 2 `e263a6a8`、§1–§7 为初验 `b4187795` 历史记录）

| 范围（复验 3 · `73e8b984`） | 结论 | 一句话说明 |
|---|---|---|
| 可编译/单测/静态纪律 | **PASS** | `cargo test -p richer-engine --offline` **309 passed / 0 failed / 0 ignored、0 warning**（131 既有 + **66 traders** + **112 orchestration**〔`03703df2` 在快照中，非本 QA 范围〕）；`cargo check --workspace --all-targets --offline` 仅既有 `richer-config` manifest warning；`cargo test --workspace --offline` **1241 passed / 0 failed / 3 ignored**；生产 `src` 禁用项 0 命中；无新外部依赖 |
| **本切片验收（最新）** | **PASS** | **B1–B7 全部 CLOSED**；复验 2 的阻断 R1/R2 与 R3–R6 均已修复并经独立假时钟 / ethers+BigInt oracle 复验；无新 blocking。非阻塞遗留：spec 两处文档文本未改（R8）、生产 adapter 接线契约（R10）、Telegram ±Infinity/负数 parse 文案边缘（R11）、race seen 兜底 100ms 轮询在 `timeout<100ms` 的短超时边缘（R12，仍经超时回查成功，仅时延/日志差异） |
| 完整 M5 live 编排 | **不在本次 traders 验收范围** | 快照已含 `03703df2` orchestration 切片（112 tests 随 309 通过），本 QA 不代为验收编排正确性；生产 adapter 与 `rust/fixtures/engine/**`（0 文件）仍缺，M5-T9/编排验收另轮 |

**两处 spec 与 JS 冲突的裁定建议**（详见 §4）：
1. **§6.2 大数截断样例**：spec 写的 `987654321098765432109876000000000n` 是 33 位，大于 30 位输入，不可能是向下截断结果；JS 实测 `987654321098765432109876543210n → 987654321098765432000000000000n`（30 位）。**以 JS 为准合理**，Rust 实现与测试 `uint_format_parse_and_wide_math` 已符合 JS，只需更正 spec 文本。
2. **Flap description 默认**：JS 默认构造实际输出 `'Flap.sh Portal swapExactInput - BSC 内盘直连交易'`（constructor super 注入），spec 抄的 `'Flap.sh Portal 内盘直连交易器（swapExactInput）'` 只有显式 `config.description: ''` 时才走 getInfo fallback。**以 JS 默认真相为准合理**；而 Rust 直接构造硬编码成 `'...交易器'`（第 252 行），既非 JS 默认也非 spec fallback，测试 `m5_traders_flap.rs:208` 还锁了这个错值——需改 Rust + test，不能只改 spec。

---

## 1. 命令与结果（均在 `/tmp/m5tl-verify` 快照内）

| 命令/检查 | 结果 |
|---|---|
| `CARGO_BUILD_JOBS=2 cargo test -p richer-engine --offline` | rc=0；**181 passed / 0 failed / 0 ignored**（23 个 test result 段含 doc-test；131 既有 + 50 新 traders 测试）；日志 `/tmp/m5tl-verify-engine-test.log` |
| 新测试文件计数 | `m5_traders_base` 10、`m5_traders_div_safety` 4、`m5_traders_flap` 8、`m5_traders_foundation` 9、`m5_traders_fourmeme` 6、`m5_traders_pancake` 5、`m5_traders_support` 8 = **50** |
| `cargo check -p richer-engine --offline` | rc=0；**0 warning**（lib） |
| `cargo test -p richer-engine` 测试目标 warnings | **49 条 generated warnings**（日志 50 行 `warning:`）：support 6 / div_safety 4 / base 8 / flap 17 / foundation 2 / fourmeme 5 / pancake 7；内容为 unused imports/variables/mut、`ZERO`/`clock`/`word_addr_lower` dead code；`m5_traders_common` 的 `Clock` unused import 随各二进制重复出现 |
| `cargo check --workspace --offline` | rc=0；仅既有 `richer-config` manifest warning（unused dependency `richer-core`） |
| `cargo test --workspace --offline` | 首次（快照未含 JS `src/`/`scripts/`）在 `richer-analysis::buy_point_fixtures_parity` 失败 2 个 op（`read mapper`/`read anchors` 文件不存在，属快照缺文件非代码问题）；补出 `src/`、`scripts/` 后 **133 段 1061 passed / 0 failed / 3 ignored，rc=0**；日志 `/tmp/m5tl-test-workspace2.log`；含 `richer-engine` 49 条测试 warning + 1 条既有 manifest warning |
| 生产 `src` 禁用项扫描 | 无 `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`unsafe`/`SystemTime`/`Date::now`/`.round()`/`todo!`/`unimplemented!`/`std::fs`/`std::process`/`std::env`/`std::time`/`reqwest`/`tokio`/`rand::`/`chrono`/`thread::sleep`/`println!`（仅注释/doc 提及）；生产 `#[allow]` 仅既有与 `#[allow(clippy::too_many_arguments)]` 1 处 |
| 依赖/O-15 | commit **未改** `rust/Cargo.lock` 与 `rust/crates/richer-engine/Cargo.toml`（`git diff b4187795^ b4187795 -- rust/Cargo.lock` 为空）；无新外部依赖、无 async/网络/EVM 依赖；Decimal 走 `richer-core::decimal`（`DECIMAL20`），U256/ABI/Keccak/crypto 为纯 Rust 自研 |
| 独立 JS oracle | Node 23 + `ethers@6.16.0` + `/private/tmp/rec-work` 源码直调；Rust 探针（`/tmp` 快照临时 tests，已删）覆盖 `format_units`、`parse_units`、`getAddress`、`keccak256`、crypto 向量、U256 wide math、FastNonce 并发、receipt timeout、getInfo、Flap tax/keepBps、Telegram formatDate/stats |

---

## 2. 独立确认通过/正确的面（PASS）

- **ABI 编码**：`buyTokenAMAP`/`buyToken`/`sellToken(4/7)`/`approve`/`allowance`/`quoteExactInput`/`swapExactInput`（空及非空 permitData）/`getTokenV8Safe`/`swapExactETHForTokens(Supporting)`/`swapExactTokensForETH(Supporting)`/`getAmountsOut`/`getPair` 的硬编码 calldata 与 ethers `Interface.encodeFunctionData` 独立 oracle 一致；selector 全对（`0x87f27655/0xe671499b/0x0da74935/0xe63aaf36/fc847c2b/ef7ec2e7/62fafcca/...`）。
- **Keccak-256/EIP-55**：独立对比 ethers `keccak256` 长度 0/1/135/136/137/271/272/1000 全一致；EIP-55 向量、ethers 6.16.0 地址/私钥错误文案（非法地址/坏 checksum/坏 hex）一致（零/超阶私钥文案除外，见 N4）。
- **CryptoUtils 真 Node 向量**：独立 Node 生成的 3 组新/旧格式向量（含中文 emoji、64 字节多块、旧格式 `'salt'`）Rust 解密全一致；`encrypt_with_salt_iv` 与 Node 密文逐字节一致；错误包装恒 `数据解密失败`/`数据加密失败`、内部日志 `解密失败: 无效的加密数据格式` 与契约一致；缺 key 不生成临时 key。但仅靠 2 组仓库内向量不足以防回归（见 §3、N4）。
- **preTradeCheck**：正常/恰 0.5 边界/0.499 拒/BURNIE `ratio=0.001410`/参数缺失/非法/decimals 非整数/quote=0 文案与 JS 逐字一致（Decimal20）。
- **gas**：`_resolveGasPrice` 阈值 `<10^7 wei`、max 钳制、getFeeData 失败回退、pinned、`_applyGasBid` 4×/0.2 gwei 与 `0/0` 关闭、`_resolveGasLimit` fixed min(fallback,cap)/estimate ×1.3 钳 cap/失败回退不钳，与 JS 一致。
- **BaseTrader 纯防线**：`_isNonceError` 不含 `gas price too low`/`already known`、`_errorRawTx` 三源顺序、`_settleBalanceRead` 买/卖谓词与 do-while/预算 0 语义、`_assertDecimals18` 缓存/失败文案、`_awaitApproveReceipt` 轮询/超窗回落/revert/RPC 异常传播、`shareSignerFrom` 缺钱包错误、`setWallet` 长度/私钥错误包裹、PCS `ensureAllowance` sleep 序列/approve Max/3 次估算重试/`getOptimalGasPrice` 5 gwei 回退。
- **四/Flap/PCS 主流程**：FourMeme buy/sell 参数/minOut/6 位截断/卖 0 防护/approve 条件/bnbBefore 在 approve 后/余额差重读/卖 gasCost quirk；Flap tax guard null→0 quirk 三种形状、`keepBps` 与 minOut anchor（蓝蛙 473860e18）、直连买卖/两段式 T425 买卖（含二段失败「留存钱包」文案）、`_isNativeToQuoteSwapNotSupported` 4 种嵌套形状；PCS `_resolveRoute` 权威/枚举/缓存失效/无中转/全失败、AMM 计算 `906610893880149131`/`1114454474534715257`、二跳卖出 `2060696219749325`、0.96 税余量、approve/ensureAllowance 边界、preValidation v6 `callStatic` 跳过、verifyTokenTransfer、buy/sell 异常转失败语义。
- **DIV-M5-LIVE-001/002 交易器层**：FourMeme buy/sell 首次失败只 1 次 broadcast、无 second tx/无回退 selector（测试真断言 signed 数=1）；WSS 回执异常两 trader 都 catch→warn→waitForTransaction（不 reset/重发，返回 receipt）；`live_record_trade` 的 1e-9 钳制/对账抛错隔离/alert 不逃逸语义与 spec §4.8.2 纯函数部分一致。
- **support 契约主路径**：ExecutorService CRUD/SAFE_COLUMNS/23505/PGRST116/linked 删除；executors/manual-trades 路由校验文案/PUT 收窄/cards 二选一/硬上限/backtest 400/lock 文案/live-wallets 去重与不泄密；Telegram 构造严格 `enabled===true`、缺凭证 warn 一次、disabled `sendMessage` 返回 null、payload、非 2xx/`ok!==true` 文案、retry 2s/4s、`sendSignalNotification(signal, experimentInfo)` 按 action 分流、`buildGMGNUrl(token,chain)`、4 参 stats、`testConnection` true-or-throw、`notify_live_alert`；ExperimentEventService 列名 `experiment_name/experiment_mode`、`createEvent` 返回 `()`、summary/details 条件键、`sellPrice=tf.currentPrice`、`executionReason` 仅 `!executed`、异常吞；Observation 默认关/配置范围/分页 init/evaluateCore 真值表/OBSERVE 行形状（observation 为前序切片，未改）。

---

## 3. Blocking 清单（本切片 FAIL 依据）

### B1（blocking，系统性 parity）`format_units` 与 ethers v6 `formatUnits` 语义不符：整数/零值少 `.0`

**位置**：`rust/crates/richer-engine/src/traders/uint.rs:365-399`（`format_units`），测试 `m5_traders_foundation.rs:176,179`、`m5_traders_fourmeme.rs:161,162,195,202,338,622`、`m5_traders_flap.rs:266,267,283`、`m5_traders_pancake.rs:768`、`m5_traders_base.rs:167` 等多处把错值锁进断言。

**最小反例（独立 ethers 6.16 oracle）**：
- `formatUnits(120n, 1)`：JS **`"12.0"`**，Rust `"12"`（测试却断言 `"12"`）。
- `formatUnits(0n, 18)`：JS **`"0.0"`**，Rust `"0"`；`formatEther(0n)` 同。
- `formatEther(parseEther("1"))`：JS **`"1.0"`**，Rust `"1"`。
- 业务面：`FourMeme buy` 报价 1000e18、税后实得 970e18 → JS `expectedAmount="1000.0"`/`actualAmountOut="970.0"`、日志 `   预期获得: 1000.0 tokens`/`   实得: 970.0 tokens`；Rust `"1000"`/`"970"`。仓库 JS 测试本身以 `ethers.formatUnits(Q('970'), 18)` 为期望（`test/_test_fourmeme_actual_received.cjs:112-114`）。
- 其它受影响输出：`BaseTrader.getBNBBalance`（余额 1 BNB：JS `"1.0"` vs Rust `"1"`）、`Pancake getTokenBalance`（JS `"1000.0"` vs Rust `"1000"`；测试 `m5_traders_pancake.rs:768` 断言 `"1000"`）、`Pancake getTokenPrice`、`Flap getTokenPrice`（1e18/quoteOut 整除为 0 时 JS `"0.0"` vs Rust `"0"`）、所有 trader 成功日志/结果字符串。

**JS/spec 依据**：spec §2.1「金额字符串：`ethers.formatEther/formatUnits(...,18)` 输出 JS 十进制短表示」；独立 Node 实测 ethers v6 对 `decimals>0` 且小数部分全零（含 0）恒输出 `"{int}.0"`；`decimals=0` 才无 `.0`。

**修复方向**：`format_units` 在 `decimals>0` 且裁剪后小数部分为空时返回 `format!("{}.0", int_part)`；`to_fixed`/`parse_units` 不受影响；同步更新上述测试期望（注意 `FourMeme`/`Flap`/`PCS` 内使用 `format_units` 的日志断言）。

---

### B2（blocking，live 安全红线）`FastLegacyNonceManager` 并发 `send_transaction` 非原子，可分配重复 nonce

**位置**：`rust/crates/richer-engine/src/traders/fast_nonce.rs:185-189`（`get_nonce_pending_start()` 与 `increment()` 为两次独立加锁，中间无锁）；`get_nonce_pending_start` 102-117；测试 `m5_traders_base.rs:104-145` 仅顺序模拟 delta 捕获，未测真实并发。

**最小反例（独立 Rust 探针，`/tmp` 快照）**：
- 8 线程 × 500 次并发 `send_transaction`（共享同一 manager/wallet，barrier 对齐）：`nonce sends=4000 unique=3974 duplicate_adjacent=26`（例：重复 nonce 连续出现）；等价于 `get_nonce_pending_start` 两次在 `increment` 前都读到同一 delta（探针打印 `two starts before increment: d0=d1`）。生产上 `Wallet::begin_pending_nonce` 为同步慢 RPC/阻塞 seam 时竞争窗口更大。
- JS 依据：`FastLegacyNonceManager.js:90-94` 在单线程中 `const noncePromise = this.getNonce('pending'); this.increment();` 中间无 await，注释明示「避免并发调用拿到同一个 nonce」；spec §4.3「并发两单得到连续 nonce」、§8.1「nonce 分配 Mutex/串行 actor 等价 getNonce 同步捕 delta + increment」；CLAUDE 红线「跨 token 并发买 nonce 竞争，同地址单一 nonce 源」。

**附带同源问题**：`prefetch_pending_nonce`（162-171）只把 `begin_pending_nonce()` 存进 `base` 而不 wait/清理失败态；JS `prefetchPendingNonce()` 调 `getNonce('pending').catch(()=>{})`，失败即清缓存。Rust 下一次 `send_transaction` 会先命中已失败的 task → 先 increment 再失败（且 delta 停在 +1），与 JS 预取失败后重取成功的语义不同；无并发单测覆盖。

**修复方向**：提供单锁原子 `allocate_pending_start()`（在同一个 `state` 锁内读取/建立 base、捕获 delta 并 `delta += 1`，返回 `(delta, task)`），`send_transaction` 只用它；prefetch 失败清理需求明确化（保存时可带失败回调或调用方 resolve）；补多线程/async 并发测试。

---

### B3（blocking，O-15 基础数值）自研 `U256` 乘法溢出 panic / `mul_div_floor` 高除数结果错误

**位置**：`rust/crates/richer-engine/src/traders/uint.rs:99-116`（`mul_wide` 用 `u128` 逐项累加 `out[i+j] += a*b`，无进位拆分，debug 溢出 panic、release 静默缠绕）、`:320-344`（`div_wide` 256-bit 余数左移丢位导致高除数错误）。测试仅小值 PCS AMM 与截断（未覆盖溢出/高除数）。

**最小反例（独立 Rust 探针 + Node BigInt oracle）**：
1. `U256::max_value().checked_mul(&U256::max_value())` → debug **`panicked at uint.rs:105: attempt to add with overflow`**（应 `Ok(None)`）；`(2^255-1).checked_mul(&(2^255-1))`（half*half）同样 panic。`MAX * 2` 返回 `None`（正确），但大高位乘法会崩/错。
2. `a = 2^200 = 0x1` + 50 位零，`d = 2^255+1`：`a.mul_div_floor(&a, &d)`：
   - Node BigInt：`(a*a)/d = 0x1ffffffffffffffffffffffffffffffffffff`（≈2^145）
   - Rust：**`Ok(Some("0x0"))`**。
3. `MAX.mul_div_floor(&1, &d)` 返回 `"1"`（正确）；`div_rem(MAX, 2^255+1)` 返回 `(1, 2^255-2)`（正确）——说明 256/256 除法本身对，缺陷集中在 `mul_wide` 与 `div_wide`（512-bit 中间量）。

**JS/spec 依据**：JS BigInt 任意精度（`calculateAmountOut/In`、`mul_div_floor` 语义）；spec §8.1 O-15 CLOSED「U256/I256 自研纯 Rust，禁 ruint/alloy-primitives」；QA 任务要求纯 Rust U256 有独立向量。纯 Rust 不能以「大数很少见」豁免：`checked_mul` 应返回 None 而非 panic，AMM 读链上储备/报价可触发大中间量。

**修复方向**：`mul_wide` 用显式进位/分 limb 安全累乘（如 schoolbook 多次 `checked_add` 到 64-bit limbs 或 u128 分步）；`div_wide` 用 Knuth D 或先把 512-bit 高位做 257-bit 余数/预减；补 MAX*MAX、half*half、2^200*2^200/(2^255+1) 等独立向量测试。

---

### B4（blocking，回执并发/超时契约）`_awaitReceipt` 是串行近似，不是 `Promise.race`；总等待可超 `timeoutMs` 2–3 倍且可超时后成功

**位置**：`rust/crates/richer-engine/src/traders/receipt.rs:149-241`；`receipt_via_wss_seen` 先同步 `tx_seen.wait_for(hash, timeout_ms)`（100-145），之后才 `receipt_fast_poll`（177-191），最后 `wait_for_transaction(..., timeout_ms)`（193-230）；`FallbackAfterError` 时直接跳过 fastPoll（177）。

**最小反例（独立 Rust 探针 `probe_receipt_timeout_overrun`）**：
- `tx_wait_timeout_ms=100`，`TxSeenSource::wait_for` 模拟等待 100ms 后返回 false，receipt 持续 None、`wait_for_transaction` 返 Timeout：**实际 `clock_elapsed=220ms`**（WSS wait 100 + fastPoll sleep 120）才抛 `买入确认超时(0.1s)...`；若 wait_for 消耗 250ms 则 `elapsed=370ms`。
- 若 receipt 在 110ms 才出现（超过 100ms 预算）：Rust fastPoll 在 t=120 取到 receipt 可直接成功；JS `Promise.race([fastPoll,wssPath,waitForTransaction(...,100)])` 在 100ms 已由 wait 超时拒绝 → recheck 时未必取到 → 抛超时。
- 反向（无 WSS 或 WSS 未 seen 时）：`wait_for(hash, timeout_ms)` 阻塞满 120s 才启动 fastPoll/waitForTransaction，而 JS 三条路径从 t=0 并发，fastPoll 10s 内即可拿到已 mined tx 的 receipt；总等待从 ≤timeout 变成 `timeout + 10s + timeout` 上界。
- DIV-002 路径：WSS receipt 首次异常后 Rust 跳过 fastPoll 直接 `wait_for_transaction`；spec §4.7.4 文字可解释为「回落 waitForTransaction」，但与 JS baseline 三路 race（fastPath 仍在）不符，且若注入的 wait_for_transaction 挂起则 fastPoll 可得的 receipt 丢失。

**JS/spec 依据**：spec §4.7.2 明确 `Promise.race([fastPath, wssPath, provider.waitForTransaction(hash,1,timeoutMs)])`；§2.2「并发契约：`Promise.all` 等价独立读必须同时发起（`join!`/并发任务，测试用 barrier 断言全部发起于任一完成前）」；§8.3 回放 mock 要求；§4.7.5 `timeoutMs=120000`。当前测试只测串行模型（`m5_traders_base.rs:577-821`），没有 race/short-timeout/并发屏障断言。

**附带同类同步偏差**（同一根因，建议统一整改）：
- `BaseTrader::start_pre_approve`（`base.rs:647-726`）在调用线程**同步**跑完 allowance→gas→approve→`await_approve_receipt`（最多 30s+120s）后才返回；JS `_startPreApprove` fire-and-forget（`BaseTrader.js:462-493`），buyToken 在发起后台预授权后立即返回。Rust fourmeme/flap buy 直接 `?` 调用（`fourmeme.rs:470-477`、`flap.rs:716-723,1030-1037`），approve 回执慢会阻塞买入返回/落 Trade 行（虽然内部错误吞掉不改 success）；且 `join_pre_approve_if_in_flight` 只返回 bool 不等待，JS 卖出会 `await` 在途 promise。
- FourMeme buy prelude（decimals/quote/gasPrice/balance）、Flap buy prelude（5 路）、Flap conversion 的 4 路读、Base `_pollTxResponse` 多 provider 轮询均被顺序化（`fourmeme.rs:299-306`、`flap.rs:529-544,797-808,1366-1391`、`base.rs:310-319`）：错误优先级由固定顺序决定（JS Promise.all 由先 reject 者决定）且延迟相加；没有 barrier 测试。

**可接受部分说明**：纯同步 trait 在不引入 async runtime 下难以完全复刻 Promise.race；但 spec 要求 race/并发契约且存在可观察超时偏差，至少需与 Lead/架构裁定「改为异步 trait/并发调度」或修订 spec；在此之前本项不能判 PASS。另：现有 `crate::tx_seen::TxSeenSignal::wait_for` 是 async Future + TimeoutDriver，未实现 `adapters::TxSeenSource` 的同步 `wait_for -> bool`，生产接线缺少桥（需 blocking 包装或改造 trader 异步），亦为后续 live 集成阻塞点。

---

### B5（blocking，parity + 测试锁错）Flap `getInfo` 默认 description 与 JS 不一致

**位置**：`rust/crates/richer-engine/src/traders/flap.rs:252`（extra description `"Flap.sh Portal swapExactInput - BSC 内盘直连交易器"`）、`flap.rs:1679-1702`（fallback `"Flap.sh Portal 内盘直连交易器（swapExactInput）"`）；测试 `m5_traders_flap.rs:208`。

**最小反例（JS oracle）**：
- `/private/tmp/rec-work` 实跑 `new FlapPortalTrader({}).getInfo()` → `description` = **`"Flap.sh Portal swapExactInput - BSC 内盘直连交易"`**（源 `FlapPortalTrader.js:50`，无「器」字）。
- Rust `FlapPortalTrader::new(&json!({}), deps).get_info()` → **`"Flap.sh Portal swapExactInput - BSC 内盘直连交易器"`**（探针输出）。
- `new FlapPortalTrader({description:""}).getInfo()` JS 才会走 fallback `"Flap.sh Portal 内盘直连交易器（swapExactInput）"`；Rust 显式空 description 走同 fallback（一致），但默认构造错。

**JS/spec 依据**：见 §4.2；spec §4.5.8 写 fallback 为默认不准确，但无论如何 Rust 「交易器」与 JS 默认及 spec fallback 都不等；当前测试还用错值锁住了实现。

**修复**：extra description 改为 `...交易`（与 JS constructor 一致），或按 Lead 裁定改 spec 并同步 JS（但本轮以 JS 为准）；更新测试期望。

---

### B6（blocking，support 契约 parity）Telegram `formatDate` 用 UTC 而非 JS 本地时区；`formatStatsMessage` 假值计数输出 `null`/`false`

**位置**：`rust/crates/richer-engine/src/support/telegram.rs:228-234`（`format_date` 从 `iso_from_ms` 取 UTC 年月日时分秒）、`:607-618`（`tokenCount`/`profitCount`/`lossCount` 直接 `js_to_string`，缺 `|| 0`）；测试 `m5_traders_support.rs:675`（断言 `format_date(0.0)=="1970-01-01 00:00:00"`）、731-739（仅正数 stats）。

**最小反例（本机 TZ=Asia/Shanghai，CST）**：
- JS `TelegramNotifier.formatDate(0)` → **`"1970-01-01 08:00:00"`**；Rust test/实现 → **`"1970-01-01 00:00:00"`**。`formatStatsMessage(..., calculatedAt:"2026-12-24T00:00:00.000Z")` JS → `2026-12-24 08:00:00`，Rust → `2026-12-24 00:00:00`。spec §4.10.4 明写「`formatDate(date)`：`YYYY-MM-DD HH:mm:ss` 本地时区字段」。
- `stats={tokenCount:null, profitCount:0, lossCount:false}`：JS `stats.tokenCount || 0` 输出 `0`/`0`/`0`；Rust `js_to_string` 输出 **`null`/`0`/`false`**（`js_to_string(Null)="null"`、`Bool(false)="false"`）；`""` 也输出空串而非 `0`。

**修复**：`format_date` 需按注入时区（或显式 TZ 配置/`Locale` 注入；至少与 JS 运行环境本地时区一致，测试用 `TZ` 固定或注入 offset）计算；`format_stats` 用 `||` 逻辑对 null/undefined/false/""/0 归一 0；补空/假值测试。若确定部署 182/本地固定 UTC，亦须写入 spec 并说明与 JS 的 DIV，但当前 spec 与 JS 都是本地时区。

---

### B7（blocking，验收硬指标）新测试目标 49 条 warning，不满足「0 warning」

**证据**：见 §1；`cargo check -p richer-engine` lib 0 warning，但 `cargo test -p richer-engine` 7 个新测试文件 generated warnings 合计 49：unused import（`Clock`/`ChainRpc`/`LiveClock`/`EventLogger`/`TelegramDb`/`FeeData`/`NoopLatencySink`/`PendingNonce`/`WalletFactory`/`await_approve_receipt`/`ProbeNonceResult`/`AssertArg`/`QuoteOutRaw`/`assert_min_out`/`parse_ether`/`parse_units`/`keccak256`/`TxReceipt`/`LogLevel`）、unused variable/mut、dead code（`ZERO`/`clock`/`word_addr_lower`/`FixedRandom.0`）。任务明确要求「181 tests … 0 warning」，前序 core slice QA 亦以测试目标 0 warning 作为 PASS 项。属机械清理但需清零后再签收。

---

## 4. spec 与 JS 冲突核定（两处）

### 4.1 §6.2 大数截断样例（`traders-live.md` §6.2 L1334）
- spec：`987654321098765432109876543210n → 截断 987654321098765432109876000000000n（float 往返错尾数）`。
- 实际：输入 30 位；`10^12` 向下截断的数学结果 = `987654321098765432000000000000`（30 位）。spec 输出串是 33 位，大于输入，不可能。
- JS：`const n=987654321098765432109876543210n; n - n%10n**12n` → `987654321098765432000000000000n`。
- Rust：`uint.rs` 中 `amount - amount % 10^12` 与测试 `uint_format_parse_and_wide_math`（`987654321098765432000000000000`）一致。
- **裁定**：以 JS 为准**合理**；spec §6.2 样例应为笔误，建议改为 `987654321098765432000000000000n`，Rust 代码/测试无需改。

### 4.2 Flap description 默认（`traders-live.md` §4.5.8 L603）
- spec：`description: config.description || 'Flap.sh Portal 内盘直连交易器（swapExactInput）'`。
- JS：`FlapPortalTrader.js:50` constructor `super({..., description: 'Flap.sh Portal swapExactInput - BSC 内盘直连交易', ...config})`；`:977` getInfo `description: this.config.description || 'Flap.sh Portal 内盘直连交易器（swapExactInput）'`。因此：
  - 默认 `new FlapPortalTrader({}).getInfo().description` = **`'Flap.sh Portal swapExactInput - BSC 内盘直连交易'`**；
  - 仅 `description` 显式空/假值时 fallback = spec 字符串。
- Rust：直接构造 extra description = `'...交易器'`（`:252`）；显式空时才 fallback spec 串；默认输出 `'...交易器'`，与 JS 默认差一字、与 spec fallback 也不同。
- **裁定**：以 JS 为准**合理**（默认构造应输出 `'...交易'`）；spec 可保留 fallback 但应注明默认构造实际值；Rust 必须改 extra description 并修 `m5_traders_flap.rs:208`。

---

## 5. 非阻塞遗留 / 结构偏差 / 覆盖弱项（建议后续切片收口）

### 5.1 结构 / owner / 规范偏差
1. **文件树与 spec §8.1 / abstract §15.1 冻结树不一致**：冻结 `traders/` 11 文件（`mod, config, gas, pre_trade_check, nonce, receipt, approve, base, four_meme, flap, pancake_v2`）；实际新增 `abi.rs`、`fast_nonce.rs`、`fourmeme.rs`、`uint.rs`、`util.rs` 5 个文件，且 `nonce.rs`/`four_meme.rs` 只是 3 行 re-export 别名，实际实现在 `fast_nonce.rs`/`fourmeme.rs`。`support/` 5 文件一致。`abstract/live/adapters.rs` 仅纯 traits + fakes（含 ManualLiveClock/Recording*），并非 abstract §15.1 注释所称「仅 live 生产 adapter（tokio/reqwest/alloy/crypto）」；生产 adapter 全部未落（`WalletFactory`/`Signer`/`ChainRpc`/`TelegramHttp`/stores 均只有 trait）。需 Lead 确认是接受 helper 扩展/改名对齐，还是按冻结树重排。
2. **重复实现（O-15「不重复引入两套 crypto/ABI/十进制实现」+ 单一 owner）**：`richer-collector` 已有自研 U256/ABI/Keccak：`crates/richer-collector/src/external_market/u256.rs`（355 行）、`src/abi.rs`（354 行，内部含 Keccak）、`src/topic0.rs`（161 行）；本切片在 `richer-engine/src/traders/{uint,abi,util}.rs` **另写一套** U256/Keccak/ABI，且未依赖 `richer-collector`（虽 spec §8.1 允许 `richer-engine` 依赖 collector）。同时 `richer-engine::traits` 已有 `Trader`/`TraderFactory`/`ChainRpc`/`BuyTokenOptions`/`SellTokenOptions`（前序 core slice），本切片又定义 `traders::ITrader`/`traders::TraderFactory`/`adapters::ChainRpc`；旧 `traits::Trader` 全仓无用户、无适配桥，`LiveClock` 与 `traits::Clock` 亦重复。建议：U256/ABI/Keccak 至少与 collector 合并或由 Lead 明确 owner；`ITrader` 与 `traits::Trader` 二选一并留适配/删除旧接口。
3. `abstract/live.rs` 仅 `live_record_trade` 84 行（含 `_price_usd` 未使用参数）；`_liveRecordTrade` 的 priceUsd 无法传给 `execute_trade` 闭包，Trade 行/streak/PM 记账完整 DIV-003 语义未实现（见 §5.2）。

### 5.2 功能/测试弱项（不单独阻断，但与 B1–B6 合并修更稳）
1. **DIV-003 覆盖不足**：`live_record_trade` 仅纯函数；测试只验证钳制/日志/alert/不抛，未验证 spec §4.8.2 不变式其余部分（Trade 行必落、买卖连败零增、不重买重卖、`_reconcileLiveCash` 抛错后 alert 一次且重试等）；`_price_usd` 参数未使用，真实 PM `executeTrade(...priceUsd, 0)` 无法透传。
2. **DIV-002 测试偏弱**：`div_002_both_traders_wss_receipt_error_falls_back_and_no_reset` 直接调 `base.await_receipt`，FakeTxSeen 恒 true；没有经 `buyToken/sellToken` 全链路断言广播数不变、`signer.reset` 0 调用（只检查无「nonce 冲突拒收」日志）、signal/trade 落库（引擎未在切片）；也未测试持续异常的超窗行为。
3. **测试目标自洽陷阱**：除 B1/B5/B6 外，`m5_traders_fourmeme.rs` 多处用同一 `abi::encode_*` 生成期望 calldata（虽 foundation 有硬编码 ethers 向量兜底）；`m5_traders_pancake.rs:766` `assert_eq!(price, format_ether(&expect))` 用待测 formatter 做期望；`m5_traders_base.rs:104-145` nonce 并发只做顺序模拟；`m5_traders_foundation` U256 仅小值；`m5_traders_fourmeme.rs:51` 留下 `// Let's fix assertion below.` 开发备注。
4. **其它 parity 小差**（均未发现触发当前主路径失败，但 fixture 对拍会命中）：
   - `parse_units`（`uint.rs:454-510`）：`" 1 "`/`"+1"` 被接受（JS 报 `invalid FixedNumber string value`）；`"-1"` 被拒（JS 返回负数）；`"1.005",2` 错误文案 `fractional component exceeds decimals` vs JS `too many decimals for format (...NUMERIC_FAULT...)`；`"abc"` 文案不同。
   - `util::get_address` 拒绝无 `0x` 的 40 hex（ethers `getAddress("ab"*20)` 接受）；`validate_private_key_hex` 对私钥 0/≥curve.n 返回 `invalid private key ...` 而 JS `Expected valid bigint: 0 < bigint < curve.n`。
   - `CryptoUtils`：`base64_decode` 不接受 base64url `-_`（Node `Buffer.from("-_","base64")` → `fb`，Rust `[]`）；新格式 salt 段字面量 `"salt"` 时 JS 按字符串 `'salt'` 派生、Rust 按 hex 解空；`is_evm_plain_private_key` 用 chars 计数而 JS 用 UTF-16 length（含非 BMP 字符时 0x+非hex 嗅探差异）；`BaseTrader.wallet_private_key` 明文 String 保留无 zeroize（与 O-15「私钥内存 zeroize」有差距）；纯 Rust scrypt debug 约 0.8s/次（测试 8 个 4.76s），生产性能需评估。
   - `FourMeme getTokenPrice` 未走 `getPoolInfo` 的 v1/v2 `lastPrice` fallback（helper 失败时 Rust 直接 `"0"`，JS 可能返回 v1/v2 价）；`get_pool_info` v1 fallback 失败日志复用 helper 错误文案；sell 失败日志「错误堆栈」固定占位不匹配 JS `error.stack`；`estimateGas` feeData.gasPrice 缺失时 Rust 成功返回 0 而 JS 走 catch 失败形状；`waitForTransactionConfirmation` status 形状不同；`calculateRecommendedAmount` 当 `minAmount=0`（数字）时 JS `||0.001` 回退而 Rust 取 0。
   - `Flap getTokenPrice` 报价失败：JS 抛错，Rust 返回 `"0"`；`getGMGNChainName(None)` JS 抛 TypeError，Rust 返回 `"bsc"`（spec 侧要求未知默认 bsc；建议 fixture 钉住）。
   - `Pancake buildSellPath("", quote)`：JS 空串 falsy 单跳，Rust 生成 `[token,"",WBNB]` 三跳；`PancakeSwapV2Trader::new` 直接构造把 name/type/description/riskLevel 塞入 `config`（JS 直接构造 config 无这些键；factory 构造 JS 也无 `type` 键）。
   - `Telegram format_buy/sell`：空 `token_symbol`（JS `||UNKNOWN` → Rust `""`）、空 `chain`（JS `||bsc` → Rust `""` 大写为空）、空 `experiment_id`（JS 回落 metadata/undefined，Rust 保留空串）；`getTokenDiscoveryInfo` `launch_price:0` JS 回 null、Rust 返回 0；`getNarrativeInfo` 无 dbManager 时 JS null、Rust 仍可调 provider；`formatNumber`/score 字符串输入差异；标题/理由截断按 UTF-16 vs Unicode scalar。
   - `ExperimentEventService`：`experimentInfo` 为非对象原始值（如 5）时 JS 继续插行、Rust 拒绝并记异常；`experiment_id`/`token_address` 缺失时 JS 键为 undefined（序列化省略）而 Rust 写 `null`；`getBuySignalIndex` `created_at` 缺失传 `"undefined"` 字符串 vs JS undefined；`experimentInfo.id` 为 null 时 signalsUrl JS `null` vs Rust `undefined`。
   - `ExecutorRoutes::put`：`store.update_manual_lock` 返回 `Ok(None)` 时 Rust 500 `"update returned no row"`，JS 为 `.single()` 的 PGRST116 错误文案；`ExecutorService.update` 23505 当 `updates.address` 缺失时 Rust `"undefined"` 同 JS 模板；`live_wallets` 地址非字符串行为差异。
   - `Observation`（前序切片，未改）：`evaluate` token.symbol 为 null 时 Rust `"null"` 字符串可通过校验，JS `tokenSymbol` null 校验失败；narrative-only 且 marketCap 缺失时 `metadata.observation.marketCap` Rust 写 null、JS 属性 undefined 序列化省略；`marketCap` 数值 20.0 序列化形状（f64 vs int）。
   - `decode_u256_array` 对恶意超长 len `Vec::with_capacity(len)` 可能 OOM；ABI decoder 对脏高字节/非 0/1 bool 比 ethers 宽松。
5. **OpenAPI/容器契约**：`ITrader::check_liquidity` 第三参 FourMeme 语义 `isBuy` vs ITrader `forEstimate`（JS 同款 quirk）；保留；`TraderResult` 同时填 `transaction_hash` 与 `tx_hash`（JS 各 trader 只填其一；若序列化对拍会多键）。
6. **`traits::Trader` 旧接口**未与 `ITrader` 对接，未来 `abstract::live` 选择其一前不要并行扩散。

### 5.3 本切片边界外（完整 M5 未做，不计本轮阻断，但需明确）
- **live 引擎编排**：`abstract/live.rs` 仅 `live_record_trade`；`_initializeLiveTrader`/钱包双源/executor 解密/地址一致性/RPC 解析/双平台 map/shareSigner/`_executeBuyLive`/`_executeSellLive`/`_closeDustPosition`/`_liveSaveTradeRow`/熔断冷却/`_loadHoldingsLive`/`_syncHoldings`/`_reconcileLiveCash`/手工队列/`_ensurePcsTrader`/`_liveGraduatedInfo`/外盘接线、`abstract/{lifecycle,buy_path,sell_path,signals,fp_retry,scans,recover,manual,external,intervals,virtual,latency}.rs`、`engine/{fourmeme,flap}.rs` 均未落盘（`lib.rs` 注释自述；`m5_traders_live` 仅有小 helper）。
- **生产 adapter**：`ChainRpc`/`Signer`/`WalletFactory`/`TelegramHttp`/`ExecutorStore`/`ManualTradeStore`/`EventStore`/`TokenDiscoveryStore` 仅 trait；无 alloy/tokio/reqwest/DB/fs 生产实现；`TxSeenSignal`→`TxSeenSource` 无桥。
- **fixtures**：`git ls-tree -r b4187795 rust/fixtures/engine` 为 0 文件；spec §8.4 的 `eng-live-*`/`eng-quick-*`/`eng-manual-*`/`eng-gate0-*` 等（含 DIV safety、decimal parity、crypto vectors、telegram events）全部未录制；按 README 归 M5-T9。**在 fixtures 补齐并与 JS 对拍前，不能宣称 traders-live spec §6/§8.4 验收通过**。
- **未测/测试债**：spec §9.3 所述 5 个 JS 基线红未复修（本切片按契约不修）；`_test_live_buy_amount_denomination` 等只作 fixture 参考；本切片 50 个 Rust 测试覆盖主路径，但 B1–B7 所列边界/并发/时区未覆盖。

---

## 6. 放行条件（本切片）

1. 修 **B1** `format_units` ethers 语义 + 全量更新相关测试；独立以 ethers 向量重验所有 `formatEther/formatUnits` 输出（含 0、整数、非整数、decimals 0）。
2. 修 **B2** nonce 原子分配（Mutex 内 capture+increment）与 prefetch 失败清理；补并发 `send_transaction` 测试（多线程/DeferredNonce）。
3. 修 **B3** U256 `mul_wide` 溢出与 `div_wide` 高除数；补独立向量（MAX*MAX、half*half、2^200*2^200/(2^255+1)、随机比对 BigInt）。
4. 修/裁定 **B4** 回执 race 与超时上限（异步 trait 或并发调度/显式 race 模型）及 pre-approve 非阻塞语义；补 short-timeout/并发 barrier 测试；若选择修订 spec，须 Lead 登记 DIV。
5. 修 **B5** Flap default description、**B6** Telegram 本地时区与 stats 假值、**B7** 测试 0 warning；按 §4 更正 spec 两处文本（或 Lead 裁定）。
6. 清理 §5.1/§5.2 中建议项；M5-T9 补 fixtures 并与 JS 对拍后再签完整 M5。

---

## 7. 证据与复现入口（均在 `/tmp` 快照/日志）

- 快照：`/tmp/m5tl-verify`（`git archive b4187795` + `config/`；workspace 测试另补 `src/`、`scripts/`）；探针备份 `/tmp/qa-probes-backup/zz_qa_*.rs`（未写入仓库）。
- 测试日志：`/tmp/m5tl-verify-engine-test.log`（181 passed）、`/tmp/m5tl-check-engine.log`（0 warning）、`/tmp/m5tl-check-workspace.log`（rc 0）、`/tmp/m5tl-test-workspace2.log`（1061 passed/3 ignored；首次缺 JS 文件失败日志 `/tmp/m5tl-test-workspace.log`）。
- 规格/commit：`git show b4187795:docs/rust-migration/specs/richer-engine/traders-live.md | shasum -a 256` = `c3caf31b…`；`abstract` = `fd138dc2…`；`git diff b4187795^ b4187795 -- rust/Cargo.lock` 为空。
- 独立 oracle 复现命令要点：
  - ethers 6.16：`node -e 'const {formatUnits,formatEther}=require("ethers"); console.log(formatUnits(120n,1), formatEther(1n*10n**18n), formatEther(0n))'` → `12.0 1.0 0.0`。
  - Flap getInfo / Telegram：`NODE_PATH=…/node_modules node -e 'const F=require("/private/tmp/rec-work/src/trading-engine/traders/implementations/FlapPortalTrader.js"); console.log(new F({}).getInfo().description)'` → `…交易`；`TZ=Asia/Shanghai` 下 `TelegramNotifier.formatDate(0)` → `1970-01-01 08:00:00`。
  - 截断：`node -e 'const n=987654321098765432109876543210n; console.log(n-n%10n**12n)'` → `987654321098765432000000000000`。
  - Rust 探针结果（已删文件，输出见报告 §3）：U256 `MAX*MAX` panic / `2^200*2^200/(2^255+1)=0`；nonce 并发 4000 sends / 3974 unique / 26 duplicates；receipt `tx_wait_timeout_ms=100` 实耗 220/370ms；Flap info `…交易器`；`format_units(0,18)="0"`, `parse_units("+1")`/`" 1 "` Ok、`parse_units("-1")` Err。

---

## 8. 复验 2（commit `e263a6a8`，2026-12-25）

- 验证对象：`e263a6a852455f2f9ef232c44f0fcd1b077a8c96` `fix(rust-engine): traders QA B1-B7 (formatUnits, nonce atomic, U256, receipt race, Flap desc, Telegram tz, warnings)`（19 files, +2283/-417；`git log b4187795..e263a6a8` 含 7 个提交，仅 `e263a6a8` 改 rich-engine `src/traders`/`support`/tests；无 docs 变更）。
- 隔离快照：`git archive e263a6a8 rust docs/rust-migration config src scripts` → `/tmp/m5tl-reverify2`（未碰工作树；工作树中并行 M5 编排 WIP 不在快照内）。临时 Rust 探针只写在该 `/tmp` 快照 `crates/richer-engine/tests/zz_qa_r2_probe*.rs` 并已删除（输出 `/tmp/m5tl-r2-probe.log`；Node 向量生成器 `/tmp/m5tl-r2-gen.cjs` → `/tmp/m5tl-r2-vectors.json`）。
- 规格基线：e263a6a8 未改 spec；`traders-live.md` sha256 仍 `c3caf31b46be2fe19f08dd806876c0fc34804f1cbe88850dad8ad4b5928705d1`，`abstract-engine-mechanisms.md` 仍 `fd138dc2d9093c143e0627b852b091903ef925a6d5884c94bec81d5599181dff`。
- 独立 oracle：`ethers@6.16.0`（`/private/tmp/qa-rec-deps/node_modules/ethers`，与 JS 依赖同版本）+ Node `crypto`（scrypt/AES/base64url）+ JS `BigInt` 随机/边界向量 + `/tmp/m5tl-reverify2/src` JS 源码。

### 8.1 命令与结果（均在 `/tmp/m5tl-reverify2/rust`）

| 命令/检查 | 结果 |
|---|---|
| `CARGO_BUILD_JOBS=2 cargo test -p richer-engine --offline` | rc=0；**193 passed / 0 failed / 0 ignored**（初验 181 + 12 新测试）；日志 **0 行 `warning:`**（`/tmp/m5tl-r2-engine-test.log`） |
| `CARGO_BUILD_JOBS=2 cargo check --workspace --all-targets --offline` | rc=0；仅 2 行 warning，均为既有 `richer-config` manifest `unused dependency richer-core`；**无任何代码/测试目标 warning**（`/tmp/m5tl-r2-check-ws.log`） |
| `CARGO_BUILD_JOBS=2 cargo test --workspace --offline` | rc=0；**1125 passed / 0 failed / 3 ignored**；日志仅既有 manifest warning（`/tmp/m5tl-r2-test-ws.log`） |
| 生产 `src` 禁用项扫描 | `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`unsafe`/`SystemTime`/`Date::now`/`.round()`/`todo!`/`unimplemented!`/`std::fs`/`std::process`/`std::env`/`std::time`/`reqwest`/`tokio`/`rand::`/`chrono`/`thread::sleep`/`println!` 全 0 命中；新增 `#[allow]` 0 处；**新增 `std::thread::spawn` 1 处**（`traders/base.rs:668` 后台预授权，替代 JS async IIFE；不经墙钟，测试以 Condvar 同步） |
| 依赖 / O-15 | `richer-engine/Cargo.toml` 相对 `b4187795` **未改**；`rust/Cargo.lock` 相对 `b4187795` 仅 3 行（`richer-analysis` 加 `richer-fa`、`richer-web` 加 `richer-analysis/richer-strategy`，属区间内其它既有提交，非 traders 依赖）；无新外部 crate、无 alloy/tokio/reqwest/crypto 新依赖；O-15 维持（Decimal=`richer-core::decimal`，U256/ABI/Keccak/scrypt/AES 自研纯 Rust） |

### 8.2 B1–B7 闭合核对

| 项 | 状态 | 复验证据 |
|---|---|---|
| **B1** `format_units` / `parse_units` | **CLOSED** | 独立 ethers 6.16 oracle：`format_units` 55 向量（含 `0,0→"0"`、`0,18→"0.0"`、`120,1→"12.0"`、整数/小数/decimals 0/30/MAX/随机）逐字一致；`parse_units` 25 向量（`"0.0000",2→0`、`"1.000",2→100`、`"1."`、`".5"`、`"0001.20"`、`"+1"`/空白/科学计数/`"0.0001",2` 错误文案）非负输入全一致。测试期望已同步更新（`formatUnits` 相关多处改为 `.0`）。残留：负数（含 `"-0"`）由 U256 显式拒绝，见 R5 |
| **B2** `FastLegacyNonceManager` | **CLOSED**（并发主线） | `allocate_pending_start` 单临界区 capture+increment；独立探针：`DeferredNonce` 未决 base=100 先阻塞全部 worker，8 线程×500 `send_transaction` → **4000 sends / 4000 unique / 连续 100..4099，`pending_calls=1`**；仓库新测试 `fast_nonce_concurrent_send_allocates_unique_monotonic_sequence` 8×500 亦通过。残留：失败重试语义偏差 R3 与模块头注释过时 |
| **B3** 自研 U256 | **CLOSED** | 独立 Node BigInt oracle：**127 组 `mul_wide`**（含 `MAX*MAX`、`MAX*1`、`half*half`、随机）512-bit 结果全一致；**109 组 `mul_div_floor`**（含 `MAX*MAX/3` 溢出 None、`MAX*1/(2^255+1)`、`2^255*2^255/(2^255+1)`、`MAX*half/MAX`、近 2^255 除数、随机、溢出 None）全一致；并对每组做 `div_rem(a,b)` 回乘 `q*b+r==a` 性质校验；无 panic/wrap |
| **B4** 回执 race / 超时 / PreApprove | **PARTIAL（主路径闭合，残留 R1/R2）** | 已闭合部分：`await_receipt` pollable 路径用 `PendingTxWait`/`PendingSeenWait`+虚拟时钟事件驱动，有 short-timeout 精确预算/交错/t0 全 arms 启动测试；`PreApproveJob` 后台线程非阻塞 + `join_pre_approve_if_in_flight` 真等待（测试 `preapprove_is_nonblocking_and_sell_join_waits_same_job` 通过）；DIV-M5-LIVE-002 两 trader 测试通过。**未闭合**：R1 legacy fallback 部分预算仍越界；R2 `TxSeenSignalSource` 使 WSS arm 在 fastPoll 窗后失效（详见 §8.3） |
| **B5** Flap description | **CLOSED** | `traders/flap.rs:252` 改为 `"Flap.sh Portal swapExactInput - BSC 内盘直连交易"`；`get_info` fallback 仍 `"…内盘直连交易器（swapExactInput）"`；新增 `flap_get_info_default_and_explicit_empty_description` 覆盖默认/显式空；与 JS oracle 一致。spec §4.5.8 仍只写 fallback 说明，见 R8 |
| **B6** Telegram 时区 / stats 假值 | **CLOSED**（需 host 注入） | `timezone_offset_minutes` 可由 config `timezoneOffsetMinutes` 或 setter 注入；Node `Date` CST/+480 oracle 4 向量（0、1700000000123、-1→`1970-01-01 07:59:59`、1710000000000）全一致；`tokenCount/profitCount/lossCount` 用 `js_truthy`（null/false/""/0/NaN→`"0"`）；空 token_symbol/chain/experiment_id、launch_price 0 亦修。集成注记见 R6 |
| **B7** 测试 0 warning | **CLOSED** | engine 测试目标 0 warning（193 passed）；workspace all-targets 0 代码 warning（仅既有 manifest warning）；workspace 测试 1125 passed / 0 failed / 3 ignored |

### 8.3 复验 2 blocking 残留（本切片仍 FAIL 窄口依据）

#### R1（blocking，B4 残留）legacy fallback 回执超时仍会越过 `timeoutMs`（部分预算场景）

**位置**：`rust/crates/richer-engine/src/traders/receipt.rs` `await_receipt_legacy`（约 220-310 行）→ `receipt_fast_poll`（约 85-135 行，`clock.sleep_ms(interval)` 未按 deadline 截断）；同类 `poll_wss_receipt_after_seen` 也会睡满 interval。

**最小反例（独立探针 `zz_q5_receipt_legacy_partial_overrun`，输出 `/tmp/m5tl-r2-probe.log`）**：
- 配置：`tx_wait_timeout_ms=100`、`fast_receipt_poll_ms=120`；`FakeRpc` 无 wait handle（走 legacy）；`TxSeenSource::wait_for` 阻塞消耗 40ms 返回 `false`；`getTransactionReceipt` 持续 `None`；`wait_for_transaction` 记录收到的 timeout 预算。
- 实测：**`elapsed=160ms`**（>100ms），`LEGACY_WAIT_MS=0`，错误 `buy确认超时(0.1s)...`。路径：40ms WSS 后 `rem=60` → `fast_max=60` → `receipt_fast_poll` 首查 t=40 后 sleep 120 到 t=160 → 循环退出返回 None → `wait_for_transaction(0)` → 超时回查。
- 期望/JS/spec：JS `Promise.race([fastPoll, wssPath, waitForTransaction(hash,1,100)])` 在 100ms 由 wait timeout 触发 catch→recheck→超时；Rust 注释自称「Deadlines never sum across arms … no overrun past timeoutMs」，实测仍超 60ms（最坏一个 poll interval，120ms/150ms）。原 B4 的 100→220ms 修成了 100→160ms，但「不越过 timeoutMs」不成立。
- 次生：legacy 中 WSS 阻塞 wait 若未 seen，会先占满预算再测 fast/wait（无并发）；仅靠 timeout 回查兜底；race 主路径无此问题。修复建议：`receipt_fast_poll`/`poll_wss_receipt_after_seen` 接收 deadline，`sleep_ms(min(interval, remaining))`；补 `remaining=60` 边界测试。

#### R2（blocking，B4 残留）`TxSeenSignalSource` 的 WSS arm 在 fastPoll 窗（默认 10s）后失效；late seen 不被轮询

**位置**：`traders/receipt.rs` `TxSeenSignalSource::begin_wait_for`（约 650-670 行：`due` 恒 `None`，`SignalSeenWait::next_wake_ms()` 恒 `None`）+ `await_receipt_race` 的 next-wake 计算（`WaitingSeen` 仅在 `next_wake_ms` 有值时提前唤醒；fastPoll 到 `fast_receipt_poll_max_ms=10000` 后 `fast_active=false`，下一次醒来即 overall deadline）。

**最小反例（独立探针 `zz_late_wss_seen_not_observed_until_deadline`）**：
- 配置：`tx_wait_timeout_ms=20000`、默认 fastPoll(120ms/10000ms)、`PollTxWait`（永不 resolve、next_wake None）、`tx_seen=TxSeenSignalSource(TxSeenSignal, ManualTimeoutDriver)`；自定义 `LiveClock::sleep_ms` 在虚拟时间跨过 **11000ms** 时调用 `signal.notify("0xabc")`（确保 seen 真的在 11s 到达）；`getTransactionReceipt` 在 `now>=11000` 返回 `Ok(Some(receipt))`。
- 实测输出：`LATE_WSS res_ok=true clock=20000 notify_fired=1 pending=0 receipt_calls=85 logs=["buy waitForTransaction 超时但回查已上链: 0xabc status=1"]`。
- 期望/JS/spec：JS `wssPath = _receiptViaWssSeen(hash, timeoutMs=20000)` 的 `seen=await waitFor` 在 11s 得 true → 150ms 轮询 receipt（已就绪）→ 约 11s 返回并 log `⚡ WSS 快速回执 | seen→receipt …`；Rust 直到 20s deadline 才 `timeout_recheck` 回查成功（若回查瞬间 RPC 错/None，则误判超时并 reset）。当 `fast_receipt_poll_max_ms=0`（禁用 fastPoll）时更极端：WSS arm 从启动起只在 t0 轮询一次，1s 到达的 seen 也要等 deadline。
- 附带：`await_receipt` 在 `tx_seen` 提供 handle 但 provider `begin_wait_for_transaction` 返回 None 时，已创建的 `SignalSeenWait` 被丢弃后走 legacy；`TxSeenSignal` 仍保留 waiter 到自己的 timer（探针首版 `pending=1`；JS `waitFor` 亦保留到 timer，但 Rust 随后 legacy 又调用一次 `wait_for` → 重复注册）。修复建议：`await_receipt` 在 provider 无 pollable wait handle 时不要先创建 seen waiter（先探测 wait handle 再建 seen），或对 drop 的 waiter 取消；race `WaitingSeen` 对 `next_wake=None` 的 handle 设兜底轮询间隔（如 seen_receipt_poll_ms 或 120ms）直到 deadline，并补 late-seen(>fastMax) 单测。

### 8.4 复验 2 非阻塞遗留 / 新发现

- **R3（B2 语义偏差）**：`FastLegacyNonceManager::send_transaction` 在 pending base **进行中拒绝**时会 `refresh_failed_base` 重试一次并成功（探针输出 `NONCE_INFLIGHT_REJECT_RUST=Ok("0xdef") pending_calls=2 signed=1`）。JS `getNonce('pending')` 拒绝后清缓存并 rethrow，`sendTransaction` 的 `await noncePromise` 直接 reject（无同调用内重试；失败由上层 `_nonceGuard`/引擎连败处理）。Rust 不会多发 tx（失败发生在签名/广播前，delta 复用），但会吞掉一次 RPC 失败并改变失败计数/日志语义；建议与 JS 对齐（或登记 DIV）；模块头注释仍写「callers increment before resolving」、`increment()` 与新的原子 `get_nonce_pending_start()` 并存，未来误用会双 increment/跳 nonce，建议更新注释/收窄 API。
- **R4（address 边界）**：独立 ethers oracle 显示 `getAddress("0X5AAEB…")` 应报 `invalid address`，Rust `get_address` 剥 `0X` 后接受；裸地址坏 checksum 时 ethers 错误 `value` 带 `0x` 前缀，Rust 用原输入（无前缀）。`validate_private_key_hex` 零/超阶文案已与 ethers 对齐。
- **R5（parse_units 负数）**：ethers 对 `"-0"`/`"-0.0"` 返回 `0`，Rust 一律 Err「negative value not supported by U256」；文档已注明 U256 限制，但如调用方可能收到 `-0` 需上游归一。另 `U256::to_hex_minimal` 对 0x1 返回 `"0x01"`（逐字节 padded，不是真正 minimal；非 B1–B7，建议核对调用方/fixture 期望）。
- **R6（Telegram 集成）**：`timezone_offset_minutes` 默认 0（UTC）；本切片无 host 接线，未来 live 引擎必须注入本地时区偏移（config `timezoneOffsetMinutes` 或 setter），否则在非 UTC 主机复现初验 UTC 偏差；`format_date(NaN)` Rust 返回 `"Invalid Date"`，JS 返回 `"NaN-NaN-NaN NaN:NaN:NaN"`；`calculatedAt` 为不可解析字符串时 Rust 回落 `clock.now_ms` 而 JS 走 NaN 日期字段；stats 数值字段字符串输入行为未变（`.as_f64()` None→0 vs JS TypeError）。
- **R7（测试覆盖缺口）**：新测试覆盖了 race short-timeout/interleave/t0/TxSeenSignalSource 基础桥，但**没有** late-seen(>fastPollMax) / `fastReceiptPollMaxMs=0`+WSS / legacy 部分预算（40ms+60ms） / nonce 在途拒绝语义测试；建议随 R1/R2/R3 修复补齐。另 `m5_traders_foundation::uint_wide_mul_overflow_and_512_div_vectors` 的 `mul_wide` 验证含独立 BigInt 常量、`uint_mul_div_floor_bigint_fuzz_vectors` 12 组独立向量，质量合格；`m5_traders_support::crypto_scrypt_node_vectors` 新增独立 scrypt 向量，合格。
- **R8（文档，非代码）**：`e263a6a8` 无 docs 变更，初验 §4.1/§4.2 指出的 `traders-live.md` §6.2 大数截断样例（33 位错误输出）与 §4.5.8 Flap 默认 description 说明仍未更正；代码与测试已按 JS 正确值实现（`…交易`），建议 Lead 裁定后更新 spec 文本（可并入本报告作为裁定依据）。
- **R9（M5 边界不变）**：完整 M5 live 编排、生产 `ChainRpc`/`Wallet`/`TxSeenSignalSource` 接线、DB/HTTP adapter、`rust/fixtures/engine/**` 仍未落盘（工作树并行 WIP 不属 `e263a6a8`）；fixtures 补齐并与 JS 对拍前不能签完整 M5。

### 8.5 复验 2 放行建议

1. **修 R1**：legacy 两条同步 poll 函数接受绝对 deadline / 剩余预算，sleep 钳到剩余；`remaining=60` 反例单测（elapsed ≤ 100）。
2. **修 R2**：`await_receipt_race` 在 `WaitingSeen` 且 `next_wake_ms()==None` 时按固定短间隔（如 120ms/`seen_receipt_poll_ms`）轮询 `poll_seen` 直至 deadline；`await_receipt` 先探测 provider wait handle 再创建 seen waiter（避免 legacy 泄漏/重复）；补 late-seen(11s/20s) 与 `fastMax=0` 单测；生产 adapter 必须实现 `begin_wait_for_transaction` 与 `TxSeenSource::begin_wait_for`（最好含真实 wake 通知）。
3. **R3**：对齐 JS 在途拒绝语义（或 Lead 登记 DIV 并更新模块注释/API）；R4/R5/R6 小修或文档化；R8 更新 spec；R7 补测试。
4. 完成上述 R1/R2（阻断）后本切片可转 **PASS**；完整 M5 仍需 M5-T9 fixtures + live 编排验收（另轮）。

---

## 9. 复验 3（commit `73e8b984`，2026-12-25）

- 验证对象：`73e8b984b2bdf61ea78823f0c901c2801b17bfd4` `fix(rust-engine): traders B4 residual R1/R2 + R3-R6 (budget clamp, late WSS wake, nonce reject, address/units/telegram)`（10 files, +426/-116）；`git log e263a6a8..73e8b984` 含 `03703df2` M5 orchestration slice（112 tests，与本 QA 的 traders 文件零重叠，仅让 `richer-engine/Cargo.toml` 增加内部 `richer-collector` 路径依赖）、`73e8b984`；无 docs/spec 变更。
- 隔离快照：`git archive 73e8b984 rust docs/rust-migration config src scripts` → `/tmp/m5tl-reverify3`（未碰工作树；工作树并行 W2 修复未进快照）。临时 Rust 探针 `zz_qa_r3_probe*.rs` 只写在快照内并已删除（主探针输出 `/tmp/m5tl-r3-probe.log`；短超时 seen 探针输出见 §9.3）。
- 规格基线：未变；`traders-live.md` sha256 `c3caf31b46be2fe19f08dd806876c0fc34804f1cbe88850dad8ad4b5928705d1`，`abstract-engine-mechanisms.md` `fd138dc2d9093c143e0627b852b091903ef925a6d5884c94bec81d5599181dff`。
- 独立 oracle/工具：`ethers@6.16.0`（`/private/tmp/qa-rec-deps/node_modules/ethers`）、Node `crypto`、JS `BigInt` 向量（`/tmp/m5tl-r2-vectors.json`，同复验 2 的 127 mul / 109 mul_div / 55 format / 25 parse / 9 address / crypto / telegram 向量）、独立假时钟 `ManualLiveClock`/`NotifyAtClock`。

### 9.1 命令与结果（均在 `/tmp/m5tl-reverify3/rust`）

| 命令/检查 | 结果 |
|---|---|
| `CARGO_BUILD_JOBS=2 cargo test -p richer-engine --offline` | rc=0；**309 passed / 0 failed / 0 ignored**（131 既有 + 66 traders〔base 21 / div_safety 4 / flap 9 / foundation 12 / fourmeme 6 / pancake 5 / support 9〕+ 112 orchestration〔`03703df2`〕）；日志 **0 行 `warning:`**（`/tmp/m5tl-r3-engine-test.log`） |
| `CARGO_BUILD_JOBS=2 cargo check --workspace --all-targets --offline` | rc=0；仅 2 行既有 `richer-config` manifest warning（unused dependency `richer-core`）；**0 代码/测试目标 warning**（`/tmp/m5tl-r3-check-ws.log`） |
| `CARGO_BUILD_JOBS=2 cargo test --workspace --offline` | rc=0；**1241 passed / 0 failed / 3 ignored**；仅既有 manifest warning（`/tmp/m5tl-r3-test-ws.log`） |
| 生产 `src` 禁用项扫描 | `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`unsafe`/`SystemTime`/`Date::now`/`.round()`/`todo!`/`unimplemented!`/`std::fs`/`std::process`/`std::env`/`std::time`/`reqwest`/`tokio`/`rand::`/`chrono`/`thread::sleep`/`println!` 全 0 命中；新增 `#[allow]` 0 处；`thread::spawn` 仍仅 1 处（后台预授权） |
| 依赖 / O-15 | `e263a6a8→73e8b984` 的 `Cargo.lock`/`richer-engine/Cargo.toml` 仅 +1 内部 path crate `richer-collector`（属 `03703df2` orchestration，非第三方依赖）；**无新外部 crate**、无 alloy/tokio/reqwest；O-15 维持（Decimal=`richer-core::decimal`，U256/ABI/Keccak/scrypt/AES 自研） |

### 9.2 复验 2 残留闭合核对

| 项 | 状态 | 复验证据（独立探针/源码） |
|---|---|---|
| **R1** legacy fallback 预算越界 | **CLOSED** | `receipt_fast_poll`/`poll_wss_receipt_after_seen` sleep 按 remaining 钳制；独立反例 `timeout=100ms`、WSS 阻塞 40ms 返回 false/true、poll 120ms：**两分支均 `elapsed=100ms`、sleeps=`[60.0]`、`wait_for_transaction` 仅 1 次（参数 0）、reset=1、超时文案正确**；standalone fastPoll `max=60` 实测 elapsed=60；仓库新测试 `receipt_legacy_partial_budget_never_exceeds_deadline` 亦通过 |
| **R2** `TxSeenSignalSource` late seen | **CLOSED（默认超时；短超时边缘见 R12）** | `seen_wait_fallback = min(seen_interval, 100ms)`；独立假时钟（seen 恰在 11s notify、receipt>=11s 可得、`PollTxWait` 永不 resolve、timeout=20s、fastMax=10s）：**`elapsed=11000ms`、log=`⚡ WSS 快速回执 | seen→receipt 0ms`、无超时回查、pending=0**；`fastMax=0`+seen 1s → **elapsed=1000ms**；seen 11.05s → **elapsed=11100ms**（≤100ms 轮询节拍）；`await_receipt` 改为 provider wait 先探测：legacy provider + legacy seen 时 `begin_wait_for=0 / wait_for=1 / wait_for_transaction=1`，不预建/泄漏 seen waiter |
| **R3** nonce 在途拒绝/预取清理 | **CLOSED** | 在途 pending base 拒绝：`send_err=rpc pending nonce failed`、**pending_calls=1、signed=0、broadcast=0**（无内部重试）；下次 `get_nonce_pending` = **10**（base 9 + 已消费 delta 1，与 JS `increment` 先于 await 语义一致）；预取已拒绝后 send：fresh base **nonce=11、pending_calls=2** 成功；并发 8×500 DeferredNonce base=100：**4000 unique 连续 100..4099、pending_calls=1**；模块头/`increment` 注释已更新；adapter 接线注记见 R10 |
| **R4** `get_address` 边界 | **CLOSED** | 9 条 ethers 6.16 oracle 全等：`0X…` 现报 `invalid address`（不再剥 `0X`）、裸地址坏 checksum 错误 `value="0x…"` 带前缀、裸低/全大写仍接受并输出 EIP-55 |
| **R5** `parse_units` 负数零 / `to_hex_minimal` | **CLOSED** | `parse_units("-0"/"-0.0", …)`、`"-0.000",2` 均返回 `0`（与 ethers 6.16 一致）；`format_units` 55 向量仍全等；`to_hex_minimal` `0→0x0 / 1→0x1 / 0x100→0x100`；非零负数仍按 U256 限制拒绝（见 R11） |
| **R6** Telegram NaN/统计日期 | **CLOSED** | 时区 CST+480 向量全等；`format_date(NaN)="NaN-NaN-NaN NaN:NaN:NaN"`；`calculatedAt="not-a-date"` 消息含同款 NaN 串（与 JS `new Date("bad")` 一致）；`calculatedAt:0` 假值回落 now（1970-01-01 08:00:00）；`tokenCount/profitCount/lossCount` null/false/"" → `0`；±Infinity 见 R11 |
| **B1–B7** | **全部 CLOSED** | B1/B3 重跑 oracle 全等（见 9.3）；B2/B5/B6/B7 见复验 2 + 本轮回归；B4 的 R1/R2 主项已闭合（R12 短超时边缘非阻断） |
| **DIV-M5-LIVE-002 / 取消 / 超时** | **PASS** | race WSS 首次 receipt 抛错：warn 恰 1 次、不 reset、wait arm 300ms 返回成功（elapsed=300）；WSS 抛错后 fastPoll 240ms 胜出（warn=1、fast_wins=true）；整体 timeout=100ms 精确（fastMax=0、late seen=500、wait 500）→ elapsed=100、reset=1、`确认超时(0.1s)`；wait 非 timeout 错误 t0 直接返回 `boom` 且 reset=0；wait timeout 错误 t0 立即回查、reset=1；无重复广播（全探针 broadcast=0/signed 断言） |

### 9.3 复验 3 探针输出摘要（独立假时钟/oracle）

```
R1 seen=false elapsed=100 sleeps=[60.0] waits=[0.0] wait_rpc_calls=1 resets=1 err=buy确认超时(0.1s)…
R1 seen=true  elapsed=100 sleeps=[60.0] waits=[0.0] wait_rpc_calls=1 resets=1 err=buy确认超时(0.1s)…
R1_FASTPOLL_CLAMP res_none=true elapsed=60 sleeps=[60.0]
R2_LATE11 ok=true elapsed=11000 fired=1 pending=0 logs=["⚡ WSS 快速回执 | seen→receipt 0ms: 0xlate"]
R2_FAST0 ok=true elapsed=1000 fired=1 pending=0 logs=["⚡ WSS 快速回执 | seen→receipt 0ms: 0xlate"]
R2_LATE11050 ok=true elapsed=11100 fired=1 pending=0 logs=["⚡ WSS 快速回执 | seen→receipt 0ms: 0xlate"]
DIV002_RACE ok_hash=0xd2 elapsed=300 warns=1 receipt_calls=1 resets=0
DIV002_FAST_WINS ok_hash=0xdf elapsed=240 warns=1 fast_wins=true receipt_calls=4
RACE_TIMEOUT elapsed=100 resets=1 err=buy确认超时(0.1s)…
RACE_NONTIMEOUT elapsed=0 resets=0 err=boom
RACE_EARLY_TIMEOUT elapsed=0 resets=1 err=buy确认超时(0.1s)…
R3_INFLIGHT send_err=Some("rpc pending nonce failed") pending_calls=1 signed=0 broadcasts=0
R3_NEXT_NONCE=10 pending_calls=2
R3_PREFETCH_REJECTED ok=true nonce=Some(11) pending_calls=2
R3_NOPOLL_PREFETCH_ERR first_send_ok=false pending_calls=1
R3_CONC unique=4000 first=Some(100) last=Some(4099) pending_calls=1
R4_R5_ORACLE_OK （9 address + 25 parse + 55 format 全等）
R6_NAN="NaN-NaN-NaN NaN:NaN:NaN" INF="Invalid Date" NEGINF="Invalid Date"
R6_STATS_BAD_DATE line="🕐 计算时间: `NaN-NaN-NaN NaN:NaN:NaN`"
R6_STATS_ZERO_DATE line="🕐 计算时间: `1970-01-01 08:00:00`"
R2_MIXED res_err=true begin_calls=2 wait_calls=2 elapsed=0
```

短超时 race seen 边缘（额外探针，timeout<100ms 时 `seen_wait_fallback=100ms` 越过 deadline）：
```
SHORT_RACE timeout=100 seen_at=40 fast_max=0   ok=true elapsed=100 fired=1 pending=0 logs=["buy waitForTransaction 超时但回查已上链: 0xs status=1"]
SHORT_RACE timeout=100 seen_at=40 fast_max=100 ok=true elapsed=100 fired=1 pending=0 logs=["buy waitForTransaction 超时但回查已上链: 0xs status=1"]
SHORT_RACE timeout=50  seen_at=20 fast_max=0   ok=true elapsed=50  fired=1 pending=0 logs=["buy waitForTransaction 超时但回查已上链: 0xs status=1"]
```

### 9.4 复验 3 非阻塞遗留（无 blocking；记录备查）

- **R8（文档，仍开）**：`73e8b984` 仍无 docs 变更；`traders-live.md` §6.2 大数截断样例（33 位错误输出）与 §4.5.8 Flap 默认 description 说明未更新（代码/测试已按 JS 正确值实现）。建议 Lead 裁定并入文档。
- **R10（adapter 接线契约，非阻塞）**：
  - `PendingNonce::poll_wait` 默认 `None`：未 override 的 adapter 上「预取已失败」不能在下次分配前清理（探针 `R3_NOPOLL_PREFETCH_ERR first_send_ok=false pending_calls=1`；JS prefetch `.catch` 清理后 send 会取 fresh）；生产 wallet adapter **必须**实现非阻塞 `poll_wait`（`ReadyPendingNonce`/测试 `DeferredNonce` 已实现）。
  - `ChainRpc::begin_wait_for_transaction` 返回 Some 但 `TxSeenSource::begin_wait_for` 返回 None（mixed：pollable provider + 阻塞 legacy seen）时，`await_receipt` 先创建 provider wait handle 后仍走 legacy（探针 `R2_MIXED begin_calls=2 wait_calls=2`：begin 被调用 1 次并丢弃 handle，legacy 阻塞 `wait_for`+`wait_for_transaction` 各 1 次）。生产接线应两端都实现 pollable（或保证 begin 无副作用/可 Drop）；否则该形状仍退化为 legacy（WSS 阻塞先行、无 race）。
  - `TxSeenSignalSource` 生产须注入 `TimeoutDriver`（trait 已有）；无生产 `ChainRpc`/`Wallet`/DB/HTTP adapter（本切片仍纯 trait）。
- **R11（边缘文案/形状，非阻塞）**：Telegram `format_date(±Infinity)` Rust `"Invalid Date"` vs JS `"NaN-NaN-NaN NaN:NaN:NaN"`（NaN 已对齐）；`parse_units("-0.001", 2)` Rust 返回负数不支持、ethers 返回 `too many decimals`（均 Err）；`format_stats_message` 的 `calculatedAt` 为 bool/object 时 Rust 回落 now 而 JS `new Date(bool)=1ms` / `new Date(obj)=Invalid Date`（未覆盖，非 B 项）。
- **R12（race seen 轮询节拍边缘，非阻塞）**：`seen_wait_fallback=100ms` 在 `tx_wait_timeout_ms < 100ms` 的短超时下可晚于 deadline：见 §9.3 `timeout=100, seen=40ms` → elapsed=100 走 `waitForTransaction 超时但回查已上链`（JS wssPath 在 seen≈40ms 即返回）；默认 timeout=120s 无此问题，且 receipt 仍经超时回查成功，仅时延/日志差异（若回查瞬间 receipt RPC 失败则可能误判超时）。修复一行：`seen_wait_fallback` 与初始 `seen_wait_next` 按 `min(100ms, timeout_ms)`/deadline 钳制；补 `timeout<100ms` 用例。
- **R13（边界不变）**：完整 M5 的生产 adapter/`rust/fixtures/engine/**`（0 文件）仍缺；`03703df2` orchestration 切片（112 tests 通过）不在本 traders QA 验收范围；`M5-T9` fixtures 与编排验收另轮。

### 9.5 复验 3 结论

**本切片验收：PASS**（B1–B7 全部闭合；复验 2 的阻断 R1/R2 及 R3–R6 已闭合；无新 blocking；engine 309/0/0、0 warning；workspace 1241/0/3；红线/无新外部依赖合规）。建议后续顺手修 R12 一行并更新 spec 文本（R8），并在写生产 adapter 时落实 R10 的 `poll_wait`/pollable 接线；完整 M5 仍需 fixtures + 编排独立验收。
