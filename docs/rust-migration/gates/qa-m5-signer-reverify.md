# QA 复验报告：M5 signer 加固提交（N1–N8 收口复核）

- 复验人：rm-qa（独立复验）
- 日期：2026-12-25
- 复验对象：`34f6e8e73`（`fix(rust-engine): signer QA N1-N5 hardening (mod_inverse guard, digest>=n/leading-zero/RLP3 vectors, error docs)`，merge of `4a5dc40fc`〔branch `fix/m5-signer-hardening`〕into `eb3e27a23`）
  - 相对上一基线 `eb3e27a23` 的改动恰为本批 **9 个文件，+1212 / −47**；`git diff 4a5dc40fc 34f6e8e73 -- <9 文件>` 为空（合并未改动这 9 个文件内容）。
  - 9 文件：`traders/signer.rs`、`traders/util.rs`、`abstract/live/adapters.rs`、`abstract/live/adapters/prod/signer.rs`、`docs/rust-migration/specs/richer-engine/traders-live.md`、`tests/fixtures/m5_signer_vectors.json`、`tests/m5_signer.rs`、`tests/m5_prod_signer.rs`、`scripts/rust-parity/gen-m5-signer-vectors.cjs`。
- 复验前序报告：`docs/rust-migration/gates/qa-m5-signer-verification.md`（N1–N8 来源）
- 仓库/快照：`/Users/nobody1/Codes/richer-js` → 隔离 worktree `/private/tmp/qa-signer-reverify`（detached at `34f6e8e73f4e0675487261f1726defcb6dfa5d5f`）；未改 main、未 push、零 DB、零外部网络、`cargo --offline`、仅用测试私钥（未打印/写入任何真实 secret）。
- 环境：`rustc 1.100.1 (20ddd0171 2026-11-25)` / `cargo 1.100.1 (3acc79c0c 2026-11-05)`；oracle `ethers@6.16.0`（`/private/tmp/qa-w5-deps/node_modules`）；独立探针与临时改动均未入仓库（恢复后 `git diff` 为空；临时 Rust probe 已删除，副本留 `/private/tmp/qa-signer-reverify-probe/`）。

## 结论摘要

**复验判定：PASS（范围限定：M5 signer N1–N8 收口复核）**

- N1–N8 全部按提交宣称收口：N1 文档诚实化 + 12 条 ethers 对照错误向量测试；N2 `mod_inverse` 死循环修复（305 组独立向量 + 显式边界 0ms 返回，互素/素数模结果正确）；N3/N4/N5 committed fixture 补齐（digest 边界、前导零地址键/交易、RLP 3 字节长度 + 70000 calldata）且新增向量经**独立 oracle（ethers 6.16.0 + 自写 BigInt RFC6979/ECDSA/RLP 参考）逐字节复核 696 条断言 0 失败**，原有向量未被篡改；生成脚本可复现（`--check` 通过、`--out` 与 committed fixture 字节相同）且对缺失 ethers/错误版本清晰 fail（exit 2）；N6–N8 附录与源码注释如实、无夸大。
- 测试宣称核对：`richer-core` + `richer-engine` **618 passed / 0 failed / 1 ignored**（54 个测试二进制；ignored = 既有 `jsnum_fixtures_parity::dump_fuzz_samples`，与签名器无关）；`m5_signer` 10、`m5_prod_signer` 4、`m5_prod_adapters` 29、`m5_static_guard` 1 全绿；`RUSTFLAGS="-D warnings" ... --no-run` 0 警告；改动生产文件静态扫描无 `unwrap/expect/panic/unsafe/SystemTime/.round()`；无 Cargo 清单改动。
- tamper 反证 6 项（含恢复死循环挂起）全部被 committed 测试捕获；恢复后全绿、工作树干净。
- 无 B 级缺陷；发现 2 项 N 级观察（N1-R 调用方 stderr 回显未结构化拦截；N2-a `m=1` 文档微瑕）+ 若干非阻断说明（见 §7）。**本结论仅覆盖 signer N1–N8 收口，不构成 M5 Gate 完成**；未测真实链上发送、未测真实 live 进程、typed tx 不在范围。

| 要点 | 结果 | 证据摘要 |
|---|---|---|
| N1 错误文案文档/测试 | PASS（含 N1-R 观察） | spec/3 处源码注释如实写明 malformed-hex 回显（ethers parity）；12 条 errorVectors 与 ethers 6.16.0 原文逐字一致；4 malformed 回显 / 4 range 不回显 / 4 length 不回显；`util.rs` 行为在 `eb3e27a23` 已存在（非本提交引入） |
| N2 `mod_inverse` | PASS | 代码 `u == v` 守卫；Python 独立生成 305 组向量（256 互素 / 49 None）Rust probe 全对、46ms；`(3,9) (6,9) (9,15) (5,10) (2,2) (3,2^256-1) (0,n) (n,n)` 0ms 返回 None；调用方仍只传 `P`/`N`，API 仍 `Option`，无回归 |
| N3/N4/N5 fixture | PASS | 8 key / 10 keccak / 7 sha256 / 4 hmac / 18 RLP / 26 digest / 14 tx / 12 error；独立复核 696 断言 0 失败；新增 digest 0/2^256-1/n-1/n/n+1/n+12345、前导零键 `0xa082…0d26`→`0x0002F330…377`、RLP 65535/65536/70000 + `[bytes(65536)]`、70000 calldata tx 均逐字节一致；旧向量未被篡改 |
| 生成脚本 | PASS | `--check` 通过；`--out` 与 committed 字节相同（1395541 bytes）；缺失 ethers / 6.15.0 / 5.7.2 / 未知参数均 exit 2 清晰报错 |
| N6–N8 文档 | PASS | 附录与代码注释逐条核实（ethers `signing-key.js:55` 对拍、非恒定时间、同步 `begin_pending_nonce`、明文 `private_key()`/`BaseTrader.wallet_private_key` 未 zeroize、非法入参栈拷贝未清零） |
| 测试 / 编译 / 静态扫描 | PASS | 618/0/1；m5_signer 10、m5_prod_signer 4、m5_prod_adapters 29、m5_static_guard 1；`-D warnings` 0 警告；无新增 crate |
| tamper 反证 | PASS | T1–T5（含 T4b 死循环超时捕获）全部捕获；恢复后全绿 |
| 范围声明 | PASS | legacy type=0 only；typed tx 不支持；未测真实链上广播/回执；未宣称 M5 Gate 完成 |

---

## 1. 环境、提交与测试证据

```text
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-signer-reverify 34f6e8e73
HEAD = 34f6e8e73f4e0675487261f1726defcb6dfa5d5f
rustc 1.100.1 (20ddd0171 2026-11-25) / cargo 1.100.1 (3acc79c0c 2026-11-05)
oracle: ethers 6.16.0（/private/tmp/qa-w5-deps/node_modules）
```

指定套件实跑（快照内，`--offline`，零 DB/网络）：

```text
source "$HOME/.cargo/env"
cargo test --manifest-path /private/tmp/qa-signer-reverify/rust/Cargo.toml -p richer-core -p richer-engine --offline
  => 54 个 test result 行：618 passed; 0 failed; 1 ignored
     （ignored = richer-core tests/jsnum_fixtures_parity.rs::dump_fuzz_samples，既有无关）
  组成：
     m5_signer           10 passed; 0 failed; 0 ignored
     m5_prod_signer       4 passed; 0 failed; 0 ignored
     m5_prod_adapters    29 passed; 0 failed; 0 ignored
     m5_static_guard      1 passed; 0 failed; 0 ignored
RUSTFLAGS="-D warnings" cargo test --manifest-path ... -p richer-core -p richer-engine --offline --no-run
  => 编译成功，exit 0，0 warning（grep -c warning = 0）
```

- 与 agent 宣称核对：**618 passed / 0 failed / 1 ignored 成立**；`m5_signer 10`、`m5_prod_signer 4`、`m5_prod_adapters 29`、`m5_static_guard 1` 全绿；`-D warnings` 0 警告成立。
- 静态扫描（改动生产文件 `traders/signer.rs`、`traders/util.rs`、`adapters/prod/signer.rs`、`adapters.rs`）：无 `unwrap()`/`expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`unsafe`/`SystemTime`/`.round()`（仅注释出现 "unsafe"/"panics" 字样）；无 `Cargo.toml`/`Cargo.lock` 改动。

## 2. N1 复验（错误文案诚实化）

1. **文档/注释核对（齐全、不夸大）**：
   - spec 附录 N1 与 `prod/signer.rs`、`adapters.rs`、`traders/util.rs`、`traders/signer.rs` 注释均明确：malformed-hex（非 hex 字符）沿用 ethers v6.16.0 `invalid BytesLike value (... value="<输入>" ...)`、**会回显输入串**（ethers-parity，O-18）；长度错误（`Invalid private key length` / `invalid private key (... value="[REDACTED]")`）与范围错误（`Expected valid bigint: 0 < bigint < curve.n`）**不回显**；调用方不得记录 malformed-key 错误串。
   - `eb3e27a23:rust/crates/richer-engine/src/traders/util.rs` 中 `validate_private_key_hex` 行为与当前一致 → N1 确为既有行为、非本提交引入，本提交只加文档+测试。
2. **fixture `errorVectors`（12 条）独立核验**：用 ethers 6.16.0 `new Wallet(input)` 逐条重跑（独立脚本 `verify_fixture.cjs`），12/12 `ethersError` 逐字一致；4 malformed 均回显输入、4 range 与 4 length 均不含 key 原文且含 `[REDACTED]`/固定文案。
3. **Rust 独立 probe（`probe_n1_error_paths_independent`）**：12 条输入经 `Secp256k1WalletFactory::create`、`SignerWallet::from_private_key_str`、`PureAddressCodec::parse_private_key`、`parse_private_key_str`、`validate_private_key_hex` 五个入口复测：
   - malformed（4）：与 ethers 原文逐字一致（回显）；短长度先触长度校验不泄露；
   - range（4：`0`/`n`/`n+1`/全 `f`）：五入口全部精确 `Expected valid bigint: 0 < bigint < curve.n`，断言不含 key 正文；
   - length（4：`0x1234`/`1234`/空/`0x`）：入口层 `Invalid private key length`；`validate_private_key_hex(0x 归一化)` 精确 `[REDACTED]` 文案，不含 key 正文；
   - 合法测试键 `d=1` 三入口全部接受、地址 `0x7E5F…95Bdf`。
4. **测试锁定**：`m5_signer::private_key_error_messages_match_documented_ethers_parity`（+1）与 `m5_prod_signer::production_signer_error_messages_match_documented_ethers_parity`（+1）存在且通过；tamper T5 证明可捕获范围错误回显。
5. **N1-R（观察，非阻断）**：spec 写「调用方不得把 malformed-key 错误串写入日志/落库」，但仓内 CLI 启动失败路径实际会打印错误串：`BaseTrader::set_wallet`（`traders/base.rs:213-218`）返回 `Failed to set wallet: {e}` → `initialize_live_trader`（`abstract/live.rs:537` `map_err(EngineError::new)`）→ `lifecycle.rs:1472` `?` → CLI `engine.rs:625-627 startup_fail_mode` → `print_startup_failure` 输出到 stderr（生产 run-engine 日志会落文件）。触发条件仅「配置里 `config.wallet.privateKey` 本身是 malformed-hex」（合法密钥永不走该分支；不写 DB，`build_startup_failed_patch` 仅 status/stopped_at）。属文档要求未被结构性强制，非本次回归；建议后续在 CLI/EngineError 边界做脱敏或 spec 注记。

## 3. N2 复验（`mod_inverse` 死循环修复）

- **代码**：`u == v`（两者奇数且 >1）时返回 `None`，在减法之前拦截；`u == 1 || v == 1` 提前 break；API 仍 `Option<U256>` 未变；生产调用点仅 `field_inverse → mod_inverse(a, &P)` 与 `scalar_inverse → mod_inverse(a, &N)`（仅素数模，`?`/`match` 处理无变化）。
- **独立 Rust probe**（超时看守 `subprocess timeout=420s`，实际 0.15s 跑完）：
  - `probe_n2_mod_inverse_exhaustive_vectors`：Python `math.gcd`/`pow(r,-1,m)` 独立生成 **305 组**（显式/小奇合数/随机奇合数/偶模/随机素数 P、N 及 a>m）：**256 互素反演 + 49 None 全部一致，耗时 46ms**。
  - `probe_n2_explicit_hang_cases_and_n6_parity`：`(3,9) (6,9) (9,15) (5,10) (2,2) (3,2^256-1) (0,n) (n,n) (0,0)` 全部 `None`，**总耗时 0ms**；`(2,9)=5`、`(4,9)=7`；互素多组结果与 Python 一致。
  - 生产模拟仍为素数模：随机 `a` 对 `P`/`N` 60+60 组全部反演正确（含 a>m）。
- **测试锁定**：`m5_signer::field_and_scalar_modular_arithmetic_boundaries` 含非互素/复合/边界断言；tamper T4a（错守卫）、T4b（恢复死循环）均被捕获。
- **N2-a（微瑕，非阻断）**：注释称「returns None when a==0 or m is zero/even or gcd(a,m)!=1」；对 `m=1`（奇数、gcd 恒 1）因 `reduced==0` 亦返回 `None`（与旧实现一致，生产不可达 P/N）。建议注释补一句或忽略。

## 4. N3/N4/N5 fixture 复验（独立 oracle，非自证）

新增向量实际计数（committed fixture 解析）：**key 8 / keccak 10 / sha256 7 / hmac 4 / RLP 18 / digest 26 / tx 14 / error 12**，与 spec 附录一致。

- **N3 digest 边界**：`digestVectors` 新增 6 值 × 2 键（`d=1` 与前导零地址键）＝12 组：`0x00…00`、`0xffff…ffff`（2^256−1）、`n−1`（`…4140`）、`n`（`…4141`）、`n+1`（`…4142`）、`n+12345`（`…717a`）；覆盖 `digest_mod_n` 减 n 与 RFC6979 `bits2octets` 归约。
- **N4 前导零地址**：`keyVectors` 新增 `0xa082a25ef52a01942442e10d1826fdd14e49d33d3a8456356067782ee9d30d26` → `0x0002F330d7D8E33f0462cE2c79AC922dDC903377`（原始 20 字节 `00 02 f3 30 …`，EIP-55）；`txVectors` 新增 `to=0x0002f330…` 交易（chainId 56, nonce 1）。
- **N5 RLP 3 字节长度**：`rlpVectors` 新增 bytes 65535（`0xb9ffff…`）、65536（`0xba010000…`）、70000（`0xba011170…`）与 `[bytes(65536)]`（`0xfa010004…`）；`txVectors` 新增 70000 字节 calldata 交易（chainId 56, nonce 4）。
- **独立复核**（`/private/tmp/qa-signer-reverify-probe/verify_fixture.cjs`；ethers 6.16.0 `SigningKey.computePublicKey/sign`、`Wallet.signTransaction`、`Transaction.from`、`recoverAddress`、`encodeRlp`、`keccak256` + 自写独立 BigInt 参考：经典除法扩展 GCD、仿射 EC、HMAC-DRBG RFC6979、RLP 编码）：
  - 全量复核 **all vector entries**（8 key / 10 keccak / 7 sha256 / 4 hmac / 18 RLP / 26 digest / 14 tx / 12 error），**696 条断言，0 失败**；
  - 新增 12 组 boundary digest：ethers `SigningKey.sign` 与独立参考 r/s/k/yParity/recover 三方逐位一致；ethers 对 digest≥n 的归约与独立参考一致；
  - 新增 RLP 逐字节 = ethers `encodeRlp` = 独立 RLP 编码器；
  - 新增 2 笔 tx：ethers `Wallet.signTransaction` = 独立预像/RLP/签名重算 raw/txHash/unsignedHash/r/s/networkV（EIP-155 `v=chainId*2+35+parity`）逐字节一致；
  - 前导零地址：ethers `Wallet.address` = 独立 EC/keccak 参考 = fixture，原始 20 字节前导 `00` 保留（`0x0002f330…`）。
- **原向量未被篡改**：`4a5dc40fc^`（旧 fixture）对比新 fixture：`keyVectors`/`rlpVectors`/`txVectors` 旧条目为新文件严格前缀且逐字段相同；`hashVectors`（keccak/sha256/hmac）完全相同；`digestVectors` 旧 14 条**语义逐字段相等**（仅 JSON 键序变化：`rfc6979K` 位置移动，值不变）；`meta` 按预期更新（oracle/generator 文案）。全部旧条目亦经独立 oracle 重算一致。

## 5. 生成脚本复验（`scripts/rust-parity/gen-m5-signer-vectors.cjs`）

| 检查 | 命令 | 结果 |
|---|---|---|
| 可复现 `--check` | `NODE_PATH=/private/tmp/qa-w5-deps/node_modules node scripts/rust-parity/gen-m5-signer-vectors.cjs --check` | exit 0；`fixture matches generator output`；`keys=8 keccak=10 sha256=7 hmac=4 rlp=18 digest=26 tx=14 errors=12`；`ethers=6.16.0 bytes=1395541` |
| `--out` 字节相同 | `... --out /tmp/qa-gen-out.json` + `cmp` | exit 0；**BYTE-IDENTICAL** 与 committed fixture |
| 缺失依赖 | `env -u NODE_PATH node ... --check` | exit 2；`ethers@6.16.0 is required (set NODE_PATH to a node_modules containing ethers): Cannot find module 'ethers'` |
| 错误 ethers 版本 | 伪造 6.15.0 / 5.7.2 模块经 `NODE_PATH` | 均 exit 2；`oracle version mismatch: expected ethers 6.16.x, got 6.15.0`（5.7.2 同款） |
| 未知参数 | `... --bogus` | exit 2；`unknown argument: --bogus` |

- 脚本内含三方互校（ethers + Node `crypto` + 内嵌 BigInt 参考）且 `check()` 任一不一致即抛错；`--check` 为文本精确比对（与 committed 文件一致）。

## 6. N6–N8 文档诚实性核对

| 项 | spec 附录/源码注释宣称 | 源码/外部核实 | 判定 |
|---|---|---|---|
| N6 recovery 2/3 parity | `legacy_v` 用 `recovery_id != 0 ? 1 : 0` 而非 `&1`，与 ethers `SigningKey.sign`（`recovery ? 0x1c : 0x1b`）同款；`recovery∈{2,3}` 两者均奇 v；概率 ≈2^-128、未以向量实测、有意对齐 | `traders/signer.rs:1073-1099`（`recovery_id != 0`）；ethers `lib.commonjs/crypto/signing-key.js:55` `v: (sig.recovery ? 0x1c : 0x1b)` → `Signature.yParity = v===27?0:1`；probe 实测 `legacy_v(0,2)=28,(0,3)=28,(56,2)=148,(56,3)=148` | 如实、无夸大 |
| N7 非恒定时间 | 模逆（分支化二进制扩展 GCD）、Jacobian double-and-add、U256 比较均为可变时间；未宣称恒定时间 | 代码审查确认（`mod_inverse` 分支循环、`SecpPoint::mul` double-and-add、`U256` 比较）；文档/注释无 constant-time 宣称 | 如实 |
| N8 seam 同步性 | `begin_pending_nonce()` 在同步 trait 内同步执行 `get_nonce("pending")` 并返回就绪句柄；JS 异步预取 | `prod/signer.rs:100-102`：`ready_pending_nonce(self.get_nonce("pending"))`；`ReadyPendingNonce` 即时可 `wait()` | 如实 |
| N8 明文私钥/zeroize | `SignerWallet::private_key()` 返回明文 `0x`-hex String；该 String 与 `BaseTrader.wallet_private_key` 未 zeroize；仅 `key:[u8;32]` Drop 清零；`parse_private_key_bytes` 非法 32B 栈拷贝未清零；`parse_private_key_str` 解码 `Vec` 成功/长度错路径已清零 | `prod/signer.rs` `bytes_to_0x_hex(&self.key)`、`Drop` 仅 `zeroize(&mut self.key)`；`base.rs:79/231` `wallet_private_key: Option<String>` 无 zeroize/Drop；`parse_private_key_bytes` 拷入 `out` 后校验失败未清零；`parse_private_key_str` 成功与长度错分支均 `zeroize(&mut bytes)`（validate 失败在 decode 之前） | 如实 |
| 范围声明 | 固定 legacy type=0；typed tx（2930/1559/4844/7702）不在范围；未测真实链上发送 | `LegacyTxData`/`sign_legacy_tx` 仅 legacy RLP；无 typed 路径；文档明确；本批仅收口 N1–N8，不宣称 Gate 完成 | 如实 |

## 7. tamper 反证（6 项）

方法：隔离 worktree 内临时改 `traders/signer.rs` / `traders/util.rs`，跑 committed 测试（`m5_signer` / `m5_prod_signer`），然后还原原文；结束 `git diff --stat` 为空（另：T4b 超时后孤儿测试进程已 `kill -9`，无残留）。结果：

| # | 篡改点 | `m5_signer` | `m5_prod_signer` | 判定 |
|---|---|---|---|---|
| T1 | 关闭 `digest_mod_n` 减 n 归约（`if false && !is_less(&z,&N)`） | 9 passed / 1 failed | 4 / 0 | **捕获**（N3 盲区已补） |
| T2 | `address_from_public_key` 丢弃前导零字节 | 7 / 3 | 4 / 0 | **捕获**（N4 盲区已补） |
| T3 | 破坏 RLP 3 字节长度前缀（3 字节时丢弃首字节） | 8 / 2 | 4 / 0 | **捕获**（N5 盲区已补） |
| T4a | `mod_inverse` `u == v` 守卫改返回 `Some(x1)` | 9 / 1 | 4 / 0 | **捕获** |
| T4b | 移除 `u == v` 守卫（恢复死循环） | **超时挂起 25s**（捕获） | 未跑 | **捕获（挂起）** |
| T5 | 范围错误文案回显私钥（`format!(... key={pk})`） | 9 / 1 | 2 / 2 | **捕获** |

还原后复跑：`m5_signer` **10/0**、`m5_prod_signer` **4/0**、`m5_prod_adapters` **29/0**、`m5_static_guard` **1/0**、独立 Rust probe **4/0**；`git diff` 空。

## 8. 发现汇总

### B 级：无

### N 级（非阻断）

- **N1-R（新观察：调用方「不得记录」未结构化强制）**：spec 附录写「调用方不得把 malformed-key 错误串写入日志/落库」，但仓内 CLI 启动失败路径会打印完整错误串到 stderr（`BaseTrader::set_wallet` → `initialize_live_trader` → `EngineError` → `engine.rs startup_fail_mode/print_startup_failure`，见 §2.5）。仅当配置 `config.wallet.privateKey` 本身为 malformed-hex 时触发（合法密钥不触发；不写 DB；若为真钥打错一字符可能近似泄露 63/64 hex）。非本提交回归，属残留风险建议后续在 CLI/EngineError 边界脱敏或在 spec 明示 CLI stderr 会回显。
- **N2-a（文档微瑕）**：`mod_inverse` 注释列 None 条件未含 `m == 1`（因 `reduced == 0` 返回 None，旧实现同款、生产仅 P/N 不可达）。非阻断。
- **N4-覆盖说明**：N4/N5/N3 新覆盖主要落在 `m5_signer`（`m5_prod_signer` 对 T1/T2/T3 不失败属预期，其职责为生产 factory/wallet 接线与错误文案）。非问题，留档说明。
- **旧 fixture 元数据/键序**：`digestVectors` 旧条目仅 JSON 键序变化（值逐字段相同），`meta` 文案更新为含 generator/增强 oracle 描述——属预期生成器产物，非篡改（已独立重算全部 26+ 条 digest 复核）。

### 诚实边界（不夸大）

- typed transaction（EIP-2930/1559/4844/7702）不支持、不在范围（现行 JS 四交易器仅 legacy）。
- 未测真实链上广播/回执、未测真实 live 进程端到端发单；本轮仅离线向量/单测/独立 probe。
- N6 `recovery_id ∈ {2,3}` 无法常规生成，未以向量实测（仅代码/ethers 源码语义核对 + `legacy_v` 单测）；N7 未做恒定时间；N8 明文 `private_key()` / `BaseTrader.wallet_private_key` 未 zeroize、非法 32B 栈拷贝未清零为既有契约，已在 spec 如实登记。
- **本复验仅确认 M5 signer QA N1–N8 收口正确；不构成 M5 Gate 通过，也不代表真实发单已测。**

## 9. 附：复验命令与探针（临时文件，未入仓库）

```bash
# 隔离快照
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-signer-reverify 34f6e8e73

# 全量测试
source "$HOME/.cargo/env"
cargo test --manifest-path /private/tmp/qa-signer-reverify/rust/Cargo.toml -p richer-core -p richer-engine --offline
# => 618 passed / 0 failed / 1 ignored

# 0 警告
RUSTFLAGS="-D warnings" cargo test --manifest-path /private/tmp/qa-signer-reverify/rust/Cargo.toml \
  -p richer-core -p richer-engine --offline --no-run

# 独立 fixture oracle（ethers 6.16.0 + 自写 BigInt EC/RFC6979/RLP）
NODE_PATH=/private/tmp/qa-w5-deps/node_modules node /private/tmp/qa-signer-reverify-probe/verify_fixture.cjs \
  /private/tmp/qa-signer-reverify/rust/crates/richer-engine/tests/fixtures/m5_signer_vectors.json
# => 696 assertions, 0 failures

# 生成脚本
NODE_PATH=/private/tmp/qa-w5-deps/node_modules node \
  /private/tmp/qa-signer-reverify/scripts/rust-parity/gen-m5-signer-vectors.cjs --check

# 独立 Rust probe（临时放 tests/qa_reverify_probe.rs，跑完删除；副本 /private/tmp/qa-signer-reverify-probe/）
QA_MODINV_VECTORS=/private/tmp/qa-signer-reverify-probe/modinv_vectors.json \
  cargo test --manifest-path /private/tmp/qa-signer-reverify/rust/Cargo.toml \
  -p richer-engine --test qa_reverify_probe --offline -- --nocapture
# => 4 passed; 0 failed（mod_inverse 305 组 / N1 12 条 / N3-N5 边界 12 digest+RLP+tx）
```
