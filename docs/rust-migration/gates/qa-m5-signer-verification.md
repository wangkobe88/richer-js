# QA 独立验证报告：M5 纯 Rust secp256k1 legacy 交易签名器（`Secp256k1WalletFactory`）

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：commit `be471c92541779c454dbc5ab880a95d8f16f9584`（`feat(rust-engine): pure-Rust secp256k1 legacy tx signer replacing SECP256K1_SIGNER_UNAVAILABLE`，branch `feat/m5-secp256k1-signer`；已合并入 main `29355b54ff7f3274937a22414ff08c467c057ba2`，`git merge-base --is-ancestor be471c925 29355b54f` = 0；本批 15 个文件在 `be471c925..29355b54f` 间无后续改动）
- 仓库/快照：`/Users/nobody1/Codes/richer-js` → 隔离 worktree `/private/tmp/qa-m5-signer`（detached at `29355b54f`）；未改 main、未 push、零 DB、零外部网络、未使用真实私钥
- 独立 oracle：`ethers@6.16.0`（主仓库 `node_modules` 无 ethers，使用已有 `/private/tmp/qa-w5-deps/node_modules/ethers`，版本 `6.16.0`）+ `@noble/curves` + `@noble/hashes`（同目录）+ 自写独立 Node BigInt 参考实现（仿射 EC 点运算 / RFC6979 / RLP / 签名 / ecrecover，零依赖被测 Rust 代码）
- 被测文件（15 个，+2667/−48）：`rust/crates/richer-engine/src/traders/signer.rs`（1093 行，新）、`.../abstract/live/adapters/prod/signer.rs`（135 行，新）、`richer-cli/src/engine.rs`、`.../prod/{chain.rs,mod.rs,trader_factory.rs}`、`richer-core/src/crypto.rs`、`.../support/crypto.rs`、`.../traders/mod.rs`、`.../lib.rs`、`docs/rust-migration/specs/richer-engine/traders-live.md`、`tests/fixtures/m5_signer_vectors.json`（618 行）、`tests/m5_signer.rs`（9 测试）、`tests/m5_prod_signer.rs`（3 测试）、`tests/m5_prod_adapters.rs`（29 行改动）

## 结论摘要

**总体判定：PASS（范围限定）** —— 在「legacy type=0 交易（EIP-155 / pre-EIP-155）签名、secp256k1 域/点运算、RFC6979 + low-S、ecrecover、公钥/地址推导（EIP-55）、RLP、生产 `Wallet`/`WalletFactory` 接线」范围内：

- 实现与 `ethers@6.16.0` 逐字节一致；独立生成的 **85 笔 legacy 交易（84 笔 ethers 对拍 + 1 笔独立参考对拍）raw bytes / unsignedHash / txHash / r / s / yParity / v / from 全部一致**；**115 组 digest 签名（rfc6979 k / r / s / low-S / ecrecover）**、**93 项 RLP 检查**、**15 个测试私钥**、**32 组域/标量/点运算**全部一致。
- 生产接线：占位 `UnavailableSignerWalletFactory` / `SECP256K1_SIGNER_UNAVAILABLE` 已从生产代码清除，`richer-cli` 生产装配使用 `Secp256k1WalletFactory`；`ProdTraderFactory`（fourmeme/flap/PCS）与共享 signer 路径、`FastLegacyNonceManager` 真实签名器链路经独立 probe 验证，签名阶段零 RPC。
- 既有测试宣称核对：`richer-core` + `richer-engine` **605 passed / 0 failed / 1 ignored**，`m5_engine_cli` **19 passed / 0 failed**；`RUSTFLAGS="-D warnings"` 编译 0 警告。
- 8 项 tamper 反证全部被捕获（其中 2 项仅被独立 probe 捕获，暴露 committed fixture 盲区，列 N）。
- 无 B 级发现；有 9 项 N 级发现/观察（见 §5），核心为：**malformed-hex 私钥错误文案会回显原串（与 ethers 行为一致，但与「错误文案不回显私钥」文档宣称不符）**、**`mod_inverse` 对奇合数非互素输入死循环（内部仅用素数 P/N，不可达）**、以及 committed fixture 两处覆盖盲区。

| 检查项 | 结果 | 摘要 |
|---|---|---|
| 2a 独立向量生成（ethers + noble + 自写 BigInt 参考） | PASS | 85 tx / 115 digest / 93 RLP / 15 key / 32 field-scalar-point / 34 hash-addr 检查；三 oracle 两两一致；fixture 自洽复核通过 |
| 2b 实现审查（域运算/点/模逆/RFC6979/low-S/EIP-155/RLP/地址/私钥校验/zeroize/nonce/typed tx 范围） | PASS（含 N1/N2/N6/N7/N8 观察） | 无密码学或签名差异；`mod_inverse` 奇合数非互素死循环（不可达）；未做恒定时间（文档未宣称）；非法 hex 错误回显（ethers parity） |
| 2c 接线检查 | PASS | 生产占位已清（仅测试 fake 字符串 + 历史注释残留）；`engine.rs` 用 `Secp256k1WalletFactory`；`m5_prod_adapters` 断言替换合理；`Wallet`/`WalletFactory`/`Trader` 兼容 |
| 2d Rust 测试 & `-D warnings` | PASS | core+engine 605/0/1（ignored=`jsnum_fixtures_parity::dump_fuzz_samples`，既有无关）；`m5_engine_cli` 19/0；`-D warnings` 0 警告 |
| 2e 静态扫描 | PASS | 新生产文件无 unwrap/expect/panic/unsafe/SystemTime/.round；无新增 crate；fixture 全部测试键、commit 无 secret |
| 2f tamper 反证（8 项） | PASS（发现 N3/N4/N5 测试盲区） | 关闭 low-S / v+1 / RFC6979 V=0 / RLP 55 边界 / chainId0 9 字段 / 点倍公式 → 既有+probe 均失败；地址去前导零 / digest 不取模 → 仅 probe 失败（既有测试盲区） |
| 范围声明 | PASS | typed tx（2930/1559/4844/7702）不在范围（JS 现役仅 legacy，见 §3.8）；未测真实链上发送；legacy pre-155/EIP-155 均覆盖 |

---

## 1. 环境、提交与测试证据

```text
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m5-signer 29355b54f
HEAD = 29355b54ff7f3274937a22414ff08c467c057ba2（main HEAD）
git merge-base --is-ancestor be471c925 29355b54f  => true
git diff be471c925 29355b54f -- <本批 signer 文件> => 空（合并后未再改）
rustc 1.100.1 (20ddd0171 2026-11-25) / cargo 1.100.1 (3acc79c0e 2026-11-05)
oracle: ethers 6.16.0；@noble/curves、@noble/hashes（/private/tmp/qa-w5-deps/node_modules）
```

指定套件实跑（快照内，`--offline`，零 DB/网络）：

```text
source "$HOME/.cargo/env"
cargo test --manifest-path /private/tmp/qa-m5-signer/rust/Cargo.toml -p richer-core -p richer-engine --offline
  => 53 个测试二进制：605 passed; 0 failed; 1 ignored
     （ignored = richer-core tests/jsnum_fixtures_parity.rs::dump_fuzz_samples，既有无关测试）
  其中：m5_signer 9 passed；m5_prod_signer 3 passed；m5_prod_adapters 27 passed；m5_static_guard 1 passed
cargo test --manifest-path /private/tmp/qa-m5-signer/rust/Cargo.toml -p richer-cli --test m5_engine_cli --offline
  => 19 passed; 0 failed; 0 ignored
RUSTFLAGS="-D warnings" cargo test ... -p richer-core -p richer-engine --offline --no-run
  => 编译成功，0 warning / 0 error
```

- 与 agent 宣称核对：**605 passed / 0 failed 成立**（另有 1 个既有 ignored，与签名器无关）；**`-D warnings` 0 警告成立**。
- 临时探针测试文件（`qa_m5_independent_probe.rs`、`qa_m5_modinv_hang_probe.rs`）运行后已从 worktree 删除，未进仓库；副本留存 `/private/tmp/qa-m5-probe/`。

## 2. 独立向量与 probe（2a）

### 2.1 方法

- `/private/tmp/qa-m5-probe/gen_vectors.cjs`：使用 `ethers@6.16.0` `Wallet.signTransaction` / `Transaction.from(raw)` / `SigningKey.sign` / `recoverAddress` / `getAddress` / `keccak256` / `encodeRlp`，并用 `@noble/curves`、`@noble/hashes` 及**自写独立 BigInt 参考实现**（仿射 EC 点加/倍点/标量乘、扩展欧几里得模逆、RFC6979 HMAC-DRBG〔Node `crypto` HMAC-SHA256〕、ECDSA 签名/恢复、RLP 编解码）三方交叉校验后落盘 `/private/tmp/qa-m5-probe/independent_vectors.json`。
- 生成器内三方断言：ethers / noble / 独立参考的 r、s、k、pubkey、point、RLP 任一不一致即抛错（运行全程零不一致）。
- 对仓库自带 fixture 做**独立复核**（不复用 Rust 测试）：`fixtureSelfCheck = {keys: 7, digests: 14, txs: 12, errors: []}`；另 `fixture.rlpVectors` 14/14 与 `ethers.encodeRlp` 一致。fixture oracle 宣称属实。
- Rust 侧独立 probe（9 个 `#[test]`，经公共 API 调用，非照抄 committed 测试）：全部 PASS，输出：
  - `probe_hashes_and_addresses: 34 checks OK`（keccak 11 / sha256 7 / hmac 6〔含 >64 字节 key 走 hash-key 分支〕/ EIP-55 地址 8 / 非法校验和 2）
  - `probe_key_vectors: 15 keys OK`（压缩 / 未压缩 / 64-byte raw / 裸 64-hex / EIP-55 地址）
  - `probe_digest_sign_and_recover: 115 digest vectors OK`（90 边界+随机组合 + 25 RFC 随机集；k/r/s/yParity/low-S/ecrecover/篡改 digest 反证）
  - `probe_rlp: 93 checks OK`（bytes 23 + list 15 + 整数最小大端 17 + 重复编码路径）
  - `probe_tx_vectors_and_prod_wallet: 85 sign vectors / 85 prod-wallet vectors OK; zero RPC for signing`
  - `probe_field_scalar_point: 32 vectors + boundary checks OK`（17 域运算对 + 10 随机点乘/加/倍/逆 + 5 特殊标量〔0、n、1、n-1、2〕+ 边界）
  - `probe_invalid_keys_and_leak_check: 34 invalid-key checks; leak findings: 3`（见 N1）
  - `probe_fast_legacy_nonce_manager_with_real_signer: OK`（真实 `SignerWallet` + `FastLegacyNonceManager`：nonce 9→10 本地 delta、广播 raw 与 `sign_legacy_tx` 一致、两次发送 RPC 计数 = 2 然后 +1）
  - `probe_get_address_parity_and_checksum: 2 checks OK`

### 2.2 独立向量覆盖矩阵（与要求逐项对应）

| 维度 | 覆盖 |
|---|---|
| 测试私钥（仅测试） | `d=1,2,3,7`、`2^255+1`（高位/前导零填充）、`n-1,n-2,n-3`、**前导零地址密钥**（地址 `0x0002F330d7D8E33f0462cE2c79AC922dDC903377`，由生成器搜出，测试 20 字节补零 + EIP-55）、6 个确定性随机键；共 15 个合法键 |
| 非法私钥 | `0`、`n`、`n+1`、全 `f`（2^256-1）、63/65 位、空串、`0x`、`0X` 前缀、全非 hex、单字符非 hex（近似真键最后一字符改 `g`）、含空格；裸 64 位/带 `0x` 双形态 |
| digest | `0`、全 `f`（2^256-1 ≥ n）、`n-1`、`n`、`n+1`、`n+12345`、`0x80||0…`、keccak("")、keccak("abc")、6 随机；6 键 × 15 digest = 90 + 25 随机 RFC = 115 |
| chainId | `0`（pre-155）、`1`、`5`、`56`、`97`、`1337`、`11155111`、`2^53-1`、`10^18`、`u64::MAX` |
| nonce | `0,1,127,128,255,256,65535,65536,2^32-1,2^53-1`（ethers 对拍）、`u64::MAX`（ethers 拒绝 >2^53-1，改用独立 BigInt 参考对拍，见 §2.3） |
| gasPrice | `0,127,128,255,256,1e9,1e18,2^64-1,2^128-1,2^256-1` |
| gasLimit / value | `0`、极值 `2^256-1`、`1e18` 等 |
| `to` | 空（合约创建，含 chainId 0/56）、正常/小写/checksum、全零地址、全 `ff`、前导零地址、前导零地址密钥自身地址 |
| data | 空、1(`0x00`/`0x7f`/`0x80`)、2、54、55、56、57、127、128、255、256、1024、12345、**70000 字节（RLP 3 字节长度前缀）**、32×`ff`、40×`00` 前导零 |
| RLP | bytes 长度 `0,1,2,5,32,54,55,56,57,127,128,255,256,1024,65535,65536,70000` + 6 个单字节边界；list 空/嵌套/长度 55、56、127、128、255、256、69980；整数 `0..2^256-1` 最小大端（0/0x7f/0x80/0xff/0x100/2^64/2^128/2^255…） |
| 地址 / 哈希 | keccak 含 rate 边界 135/136/137/272；sha256 含 55/56/64/120 字节；HMAC 含 64/65/100 字节 key；EIP-55 含前导零地址、坏混合大小写拒绝；`get_address` 裸 40-hex / 全大写接受与 ethers 一致 |

### 2.3 说明

- 84/85 笔交易向量直接来自 `ethers.Wallet.signTransaction`，raw/unsignedHash/txHash/r/s/v/from 逐字节一致；剩余 1 笔 `nonce=u64::MAX` 因 ethers v6 对 nonce 有 `> Number.MAX_SAFE_INTEGER` overflow 防护改用独立 BigInt 参考实现生成/校验（仍验证了 RLP 最小大端 8 字节、EIP-155 签名、v 与 txHash）。
- `recovery_id ∈ {2,3}`（R.x ≥ n，概率 ≈ 2^-128）无法用常规签名生成，未实测；代码路径 `legacy_v(recovery_id != 0)` 与 ethers `SigningKey.sign`（`v = recovery ? 0x1c : 0x1b` → `yParity = (v===27)?0:1`）完全同语义（见 N6）。

## 3. 实现审查（2b）

1. **域/标量算术**：`reduce_field_wide` 两次折叠（含 carry4 分支）与 `reduce_wide_mod` 512-bit 长除（257-bit 余数处理）公式正确；17 组域向量（含 `p-1`、`p-2`、随机、平方/逆）与 32 组标量/点向量全部匹配独立 BigInt/noble。`add_mod`/`sub_mod` 边界（溢出分支、借位分支）经 `(p-1)+(p-1)`、`0-(p-1)` 验证。
2. **点运算**：`jac_double`（dbl-2009-l: D=4XY², E=3X², Y3=E(D-X3)-8Y⁴, Z3=2YZ）与 `jac_add`（add-2007-bl）公式正确；`jac_scalar_mul` 自高位 double-and-add；Infinity/零标量/n·G、`(n-1)G=-G`、`G+(-G)=∞` 均验证；曲线上点校验 `y²=x³+7`；`y=0` 在 secp256k1 无解（素数阶，无 2-torsion），`jac_double` 仍防护。
3. **模逆**：二进制扩展 GCD（HAC 14.61）对素数模 P/N 正确（随机与边界向量；`n-1` 自逆）；**奇合数且非互素输入会死循环**（与函数文档「not coprime → None」不符；内部仅传 P/N 素数，不可达）——N2。
4. **RFC6979**：HMAC-DRBG 初始化 `K=HMAC(K,V||0x00||x||bits2octets(h1))`、`K=HMAC(K,V||0x01||x||bits2octets(h1))`、`bits2octets = int(h1) mod n`（`digest_mod_n` 一次减 n 正确：2^256 < 2n）、拒绝 `k=0`/`k≥n` 时 `K=HMAC(K,V||0x00); V=HMAC(K,V)` 重播种、签名 r/s=0 重试路径逐行符合 RFC6979 §3.2，与 ethers/noble/独立参考在 115 组（含 digest = n、n+1、2^256-1）逐位一致。
5. **low-S 与恢复位**：`s > floor(n/2)` 时 `s=n-s` 且 `recovery_id ^= 1`；`s == floor(n/2)` 保持（低 S 允许等号）；`recovery_id = (x≥n ? 2:0) | (y&1)`。全部向量 s ≤ n/2 且 ecrecover 回原地址。
6. **EIP-155 legacy**：`chainId==0` → 6 字段 unsigned、`v=27/28`；`chainId!=0` → 9 字段 `[...,chainId,0,0]`、`v=chainId*2+35+parity`（u128 编码，u64::MAX chainId 下 v 超 64 位正确）；`to=None` → 空 bytes；字段序 `nonce,gasPrice,gasLimit,to,value,data` 正确；`r,s,v` 最小大端正向编码。字段全边界对拍一致。
7. **RLP**：单字节 `<0x80` 直出；短/长前缀阈值 55/56（bytes 0x80/0xb7、list 0xc0/0xf7）；长长度 1/2/3 字节（1024、70000）；整数最小大端（0→空）；list 嵌套正确；`minimal_be_*` 去除前导零、保留原始 bytes 前导零（data 前导零用例）。
8. **地址推导**：Keccak-256（Ethereum 变体，非 SHA3）+ 取末 20 字节（`hash[12..]`，固定 20 字节保证前导零不丢——见 T3 反证）+ EIP-55 checksum；`address_from_public_key` 接受 65(`0x04||X||Y`) / 64(raw) 并拒绝压缩 33 字节与非法前缀；`get_address` 校验和/大小写/裸 40-hex 行为与 ethers 一致（含坏校验和报错）。
9. **私钥校验与错误**：`0x`+64 / 裸 64 / 32 字节三种入口，校验 `0<d<n`；长度/范围/长度错误文案不回显私钥；**非 hex 字符路径回显整串**（见 N1）。
10. **`Drop`/zeroize**：`SignerWallet` Drop 对 `[u8;32]` key 清零；`parse_private_key_str` 临时 `Vec` 清零；`private_key()` 返回明文串（`BaseTrader` 契约/共享 signer 需要，JS 同款 `wallet.privateKey`）；`BaseTrader.wallet_private_key` String 未 zeroize（既有设计）——N8。无恒定时声明：**未做恒定时间**（分支化模逆/点乘/大整数比较），文档/附录未宣称恒定时间——N7。
11. **`get_nonce`/`begin_pending_nonce`**：`get_nonce(tag)` → `provider.get_transaction_count(address, tag)` 错误透传；`begin_pending_nonce()` 在同步 trait 内直接完成 `get_nonce("pending")` 并返回 `ReadyPendingNonce`（重复 `wait()` 幂等）。JS 是异步 Promise 预取，Rust 为同步阻塞 seam（既有 trait 形状）；`FastLegacyNonceManager` 在互斥区内捕获 delta+increment 保证 nonce 唯一，独立 probe 验证发送 nonce 9→10 与 RPC 次数符合预期——N8 观察。`HttpChainRpc::broadcast_raw_transaction` 为 `eth_sendRawTransaction` + `0x` hex。
12. **`to` 解析**：空串 → 合约创建 `None`；非空 `get_address` 校验（小写/checksum/全大写接受，坏校验和拒绝），错误仅含地址不含私钥；`FastLegacyNonceManager::send_transaction` 保持「缺 `to`/缺显式 gas 在 nonce 分配前拒绝」。
13. **typed tx 范围**：`LegacyTx`/`LegacyTxData` 无 type 字段，恒 legacy `type=0`；typed tx（2930/1559/4844/7702）不由 API 接受（编译期无字段），文档明示不在范围。JS 依据：`src/trading-engine/traders/core/FastLegacyNonceManager.js:96-107` 固定 `type: 0, chainId` 且只收 `gasLimit/gasPrice`；`FourMemeDirectTrader.js`、`FlapPortalTrader.js`、`PancakeSwapV2Trader`、`BaseTrader.js` 所有发送均传 `{gasLimit, gasPrice}`（仅有诊断代码读取 feeData.maxFeePerGas），全链仅 legacy。
14. **未新增 crate**：commit 未改 `Cargo.toml`/`Cargo.lock`；`richer-engine` 依赖仍为 workspace 内部 crate + serde/indexmap。SHA-256/HMAC-SHA256 由 `richer-core::crypto` 既有自研实现提升 `pub` 复用，独立向量验证（含块边界与长 key）。

## 4. 接线检查（2c）

- `grep -rn "UnavailableSignerWalletFactory\|SECP256K1_SIGNER_UNAVAILABLE" rust/`：生产代码 **0 命中**；仅剩
  - `rust/crates/richer-cli/tests/m5_engine_cli.rs:925/930/1310/1316`：测试 harness 的 fake factory 注入错误串（用于验证 live 启动失败路径，属测试桩非生产）；
  - `rust/crates/richer-engine/src/abstract/live/adapters/prod/signer.rs:3`：历史占位说明注释。
- `UnavailableSignerWalletFactory` 类型与 `WalletFactory` 实现已从 `prod/chain.rs` 删除，`prod/mod.rs` 改导出 `Secp256k1WalletFactory`/`SignerWallet`。
- `richer-cli/src/engine.rs:883-889`：`ProdTraderFactory::new(..., Arc::new(Secp256k1WalletFactory::new()))` 为唯一生产装配点；`ProdTraderFactory` 将 `WalletFactory` 注入 `TraderDeps` → `BaseTrader::set_wallet` → `FastLegacyNonceManager`。
- 独立 probe 用真实 `Secp256k1WalletFactory`/`SignerWallet` 对 85 笔独立向量逐笔签名（含合约创建、前导零地址、u64 chainId 等）全部 raw 逐字节一致，签名阶段 `RecordingRpc.calls()==0`；`FastLegacyNonceManager` 全链路（pending nonce → 本地签 → `broadcast_raw_transaction`）实测通过。既有 `m5_prod_signer` 另验证 fourmeme/flap/PCS 经 `ProdTraderFactory` 构造 + `share_signer_from` 共享同一地址/私钥、未知 kind `gang` 仍 fail-loud、零 RPC 签名。
- `m5_prod_adapters.rs` 修改合理：原「`UnavailableSignerWalletFactory` 必须返回 `SECP256K1_SIGNER_UNAVAILABLE`」断言改为「`d=1` 推导地址 `0x7E5F...95Bdf` + `0x11`/全 0/全 f key fail-loud」；与 spec 要求一致，未删弱其它断言（27 passed）。
- **未测范围**：真实链上广播/回执（`eth_sendRawTransaction` 经真实节点）未测；production 非 dry-run 路径目前在 `WSS_TRANSPORT_UNAVAILABLE` 处即 fail-loud（`production_ports_factory_dry_run_builds_and_real_run_fails_loud`），故真实 live 进程内签名-广播尚未端到端演练；`HttpChainRpc` 的 `eth_sendRawTransaction` 请求形状由既有测试覆盖但无真实网络。

## 5. 发现

### B 级：无

### N 级（非阻断观察 / 文档精确性 / 测试盲区）

- **N1（错误文案回显，与文档宣称不符；ethers parity）**：`traders/util.rs::validate_private_key_hex` 在 `body` 含非 hex 字符时返回 `invalid BytesLike value (argument="value", value="{pk}", ...)`，**完整回显私钥串**；被 `traders::signer::parse_private_key_str` 与 `PureAddressCodec::parse_private_key`（`BaseTrader::set_wallet` 预检）透传。独立 probe 复现 3 条：`nonhex_all_g`、`nonhex_one_char`（合法测试键末字符改 `g`）、`nonhex_space`。这与 `traders-live.md` 附录「错误文案不回显私钥」及 `prod/signer.rs` 注释「the secret is never logged or embedded in error text」不一致。**实测 ethers 6.16.0 对相同输入也回显原串**（`new Wallet('0x…g')` → `invalid BytesLike value (argument="value", value="0x…g")`），即该行为是既有 ethers-parity 设计/既有 `util.rs` 行为，非本 commit 引入；合法 key / 0 / n / 超范围 / 长度错误均不回显（probe 断言通过）。建议：或把文档宣称收窄为「合法/范围错误不回显；malformed hex 沿用 ethers 文案」，或自行脱敏（但会偏离 ethers 错误文案对拍）。
- **N2（`mod_inverse` 对奇合数非互素输入死循环）**：`pub fn mod_inverse(a, m)` 文档称「m not odd / not coprime with a → None」，但 `mod_inverse(3, 9)` 在 `u == v == 3` 后 `u = u - v = 0`，进入 `while is_even(&u)` 无限循环（probe 独立进程 20s 超时确认）。内部所有调用方只传素数 `P`/`N`，生产不可达；仅影响未来误用或直接调用。建议加 `u==v`/`gcd>1` 防护或在文档注明仅限素数模。
- **N3（committed fixture 盲区：digest ≥ n 未覆盖）**：`m5_signer_vectors.json` 全部 digest 均 < n，因此 `digest_mod_n` 的「z ≥ n 减一次」分支不被既有测试覆盖；tamper T6（禁用归约）下 `m5_signer`/`m5_prod_signer` 仍全绿，仅独立 probe（digest = n、n+1、全 f）捕获。建议 fixture 补 `digest = n/n+1/全 f` 向量。
- **N4（committed fixture 盲区：前导零地址未覆盖）**：fixture `keyVectors` 地址均不以 `0x00` 开头，20 字节地址补零路径不被既有测试覆盖；tamper T3（`address_from_public_key` 去前导零字节）下 `m5_signer` 9/9、`m5_prod_signer` 3/3 仍绿，仅独立 probe（新搜出的 `0x0002F330…` 地址键）捕获 3 项失败。建议 fixture 补前导零地址键。
- **N5（committed RLP fixture 最大 1024 bytes）**：既有 fixture 最长 RLP bytes 为 1024（2 字节长度前缀），3 字节长度前缀（≥65536）仅由独立 probe（70000 字节 data/RLP list）覆盖。建议补 65536+ 边界（可选）。
- **N6（`recovery_id 2/3` parity 与标准 EIP-155 差异，ethers 同款）**：`legacy_v` 用 `recovery_id != 0 ? 1 : 0` 而非 `recovery_id & 1`；对 `recovery_id=2`（x≥n 且 y 偶）会输出奇 v。ethers `SigningKey.sign` 正是 `recovery ? 0x1c : 0x1b` 后取 `yParity`，故 Rust 与 ethers 逐字节同款；该情况概率 ≈ (p-n)/p ≈ 2^-128，实际不可达且无法常规测试。记录为有意 parity 对齐。
- **N7（非恒定时间）**：未实现恒定时间（分支化二进制扩展 GCD、双倍-加法点乘、无恒定时间比较/选择）；文档未宣称恒定时间，不构成虚假声明。若实盘签名器未来暴露共享主机/侧信道威胁，应作为独立强化项评估。
- **N8（非阻塞 seam 观察）**：`Wallet::begin_pending_nonce()` 在同步 trait 内同步执行 `get_nonce("pending")` 并返回 `ReadyPendingNonce`（JS 为异步 Promise 预取，调用方 `prefetchPendingNonce` 立即返回）；`FastLegacyNonceManager` 的 nonce 唯一性/失败清理语义已由测试与独立 probe 验证，但「预取不阻塞」的延迟特性与 JS 有差异。另 `SignerWallet::private_key()` 返回明文私钥串、`BaseTrader.wallet_private_key` 字符串未 zeroize，均沿用既有 trait/引擎契约（与 JS 一致）；`parse_private_key_bytes` 对非法 32 字节输入未清零其栈拷贝（非法 key，低敏）。

## 6. tamper 反证（2f）

方法：在隔离 worktree 临时改 `traders/signer.rs`（每项改完跑 `m5_prod_signer` + `m5_signer` + 独立 probe 三套件，然后还原原文；结束时 `git diff` 为空）。结果（`passed/failed`）：

| # | 篡改点 | `m5_prod_signer` | `m5_signer` | 独立 probe | 判定 |
|---|---|---|---|---|---|
| T1 | 关闭 low-S 规范化（`if false && …`） | 2/1 FAILED | 7/2 FAILED | 7/2 FAILED | 既有+probe 均捕获 |
| T2 | EIP-155 v 改 `chainId*2+36+parity` | 2/1 FAILED | 8/1 FAILED | 8/1 FAILED | 既有+probe 均捕获 |
| T3 | 地址推导丢弃前导零字节 | 3/0 ok | 9/0 ok | 6/3 FAILED | **仅 probe 捕获（N4）** |
| T4 | RFC6979 初始 V 改 `0x00×32` | 2/1 FAILED | 7/2 FAILED | 7/2 FAILED | 既有+probe 均捕获 |
| T5 | RLP 长度阈值 `<=55` 改 `<55` | 3/0 ok | 8/1 FAILED | 7/2 FAILED | 既有+probe 均捕获 |
| T6 | `digest_mod_n` 禁用减 n | 3/0 ok | 9/0 ok | 8/1 FAILED | **仅 probe 捕获（N3）** |
| T7 | chainId=0 仍按 9 字段 EIP-155 预像 | 3/0 ok | 8/1 FAILED | 8/1 FAILED | 既有+probe 均捕获 |
| T8 | 点倍点 E 改 `2X²`（错系数） | 2/1 FAILED | 5/4 FAILED | 4/5 FAILED | 既有+probe 均捕获 |

还原后复跑：`m5_signer` 9/0、`m5_prod_signer` 3/0、probe 9/0；整树 `richer-core`+`richer-engine` 605/0/1、`m5_engine_cli` 19/0 全绿；`git diff --stat` 空。

## 7. 结论

**PASS（范围限定）**——被测实现为正确的纯 Rust secp256k1/ECDSA/RFC6979/low-S/RLP/EIP-155 legacy 交易签名器与生产 `Secp256k1WalletFactory` 接线；与 `ethers@6.16.0` 在全部独立构造向量及仓库 fixture 上逐字节一致，无 B 级缺陷。范围限定：

1. 仅覆盖 legacy（type=0，chainId=0 pre-EIP-155 与 chainId≠0 EIP-155）；**typed transaction（EIP-2930/1559/4844/7702）不在范围**（现役 JS 四交易器仅 legacy，依据见 §3.13）。
2. 未测真实链上广播/回执与真实 live 进程（production 非 dry-run 尚在 `WSS_TRANSPORT_UNAVAILABLE` 处 fail-loud；签名/广播行为经 fake `ChainRpc` + 独立向量验证）。
3. 未做恒定时间（无相关宣称）；N1（malformed-hex 错误回显，ethers parity）与 N2（`mod_inverse` 奇合数非互素死循环，不可达）建议在后续维护窗口决定是否处理/收窄文档；N3/N4/N5 为 committed fixture 覆盖盲区，建议补向量（非阻断）。

## 附：探针与命令（临时文件，未入仓库）

- 向量生成：`NODE_PATH=/private/tmp/qa-w5-deps/node_modules node /private/tmp/qa-m5-probe/gen_vectors.cjs` → `/private/tmp/qa-m5-probe/independent_vectors.json`
- Rust 独立 probe（运行期放在 `rust/crates/richer-engine/tests/qa_m5_independent_probe.rs`，运行后删除；副本见 `/private/tmp/qa-m5-probe/`）：
  `cargo test --manifest-path /private/tmp/qa-m5-signer/rust/Cargo.toml -p richer-engine --test qa_m5_independent_probe --offline -- --nocapture`
- `mod_inverse` 死循环确认副本：`/private/tmp/qa-m5-probe/qa_m5_modinv_hang_probe.rs`（`/private/tmp` 外独立进程 20s 超时）
