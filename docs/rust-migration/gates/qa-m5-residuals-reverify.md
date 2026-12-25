# QA 独立复验报告：M5 残余项收口（dotenv N-a~N-d + signer N1-R/N2-a）

- 复验人：rm-qa（独立复验）
- 日期：2026-12-25
- 复验对象：main 提交 `1e0b40c08ebdba9cd70e47b1c6d01c3fdb485d33`（merge commit；第二父 `2db6d9261e96c8a0e1fba4cb9ec3ca095e29d2a6`，作者分支 `fix/qa-residuals-dotenv-signer`）
- 仓库/快照：`/Users/nobody1/Codes/richer-js` main HEAD `1e0b40c08` → 隔离 worktree `/private/tmp/qa-residuals-reverify`（detached at `1e0b40c08`）；未改 main、未 push、零 DB、零外部网络、cargo 全部 `--offline`；仅用合成/测试值，未打印/写入任何真实 secret（真实 `config/.env` 仅经既有 `dotenv_parity` 测试读取，断言长度/`#` 标记，不输出值）。
- 前序报告：`docs/rust-migration/gates/qa-m5-prod-followup-reverify.md`（N-a~N-d）与 `docs/rust-migration/gates/qa-m5-signer-reverify.md`（N1-R / N2-a）
- 环境：`rustc 1.100.1 (20ddd0171 2026-11-25)` / `cargo 1.100.1 (3acc79c0c 2026-11-05)`；Node `v23.4.0`；JS oracle `dotenv@16.6.1`（`/Users/nobody1/.npm/_npx/b11ce842e30bd76e/node_modules/dotenv`，`package.json version=16.6.1` 已断言）。
- 方法：完整测试实跑 + 独立 Node oracle（不复用仓库生成器）+ 临时 Rust 探针（验证后全部删除，不入仓库）+ `--check` / 重新生成哈希核对 + 6 项 tamper 反证（逐个 `git checkout --` 恢复）+ 合并保真与静态扫描核对。
- 临时文件：独立 oracle/向量位于 `/private/tmp/qa-residuals-probe/`（仓库外）；临时 probe 测试文件 `/private/tmp/qa-residuals-reverify/rust/crates/*/tests/qa_residuals*_{probe,cli_probe}.rs` 已删除；测试所需未跟踪 `config/strategy-packs/trading-standard-v1.json` 仅临时复制，已删除；最终 `git diff --stat` 为空（仅本报告提交改动）。

## 结论摘要

**总体判定：PASS**（范围限定：仅关闭前两份 QA 复验报告所列残余项 dotenv N-a~N-d + signer N1-R/N2-a；**不构成 M5 Gate 通过**，未测真实链上发送、真实 live 进程、真实 WSS/DB 等）。

| 项 | 原判定 | 本轮复验 | 摘要 |
|---|---|---|---|
| dotenv N-a 引号内 CR/CRLF fixture 缺口 | N（非阻断） | **已闭合（PASS）** | 生成器新增 9 条引号内 CR/CRLF/孤立 CR/转义/注释后/空多行用例；旧 646 条零改动；`--check` 确定且重复 sha256 `638a8b16…cb77`；独立 Node oracle（真实 16.6.1）13 例 0 差异，独立 Rust 探针 13 例 0 差异；关闭 CR 归一化（tamper T1）被 `dotenv_parity` 3 用例捕获 |
| dotenv N-b Vec 序文档 | N（非阻断） | **已闭合（PASS）** | `parse()` 文档/测试/四路径注释准确写明 Vec 首选插入序 vs JS `Object.keys` 整数键升序差异（示例 `[9,2,a,1]` vs `["1","2","9","a"]` 独立 Node 核对无误）；测试锁定；四路径消费均 map/BTreeMap，无顺序依赖 |
| dotenv N-c `Undefined`/`Null` 桥接 | N（非阻断） | **已闭合（PASS）** | 对象属性 Undefined 省略、Null 保留、数组槽 Undefined→null 与 JS `JSON.stringify` 一致（独立 Node 核对）；顶层 Undefined→null 为既有 DB-safe 约定（自 `c9cda368b` 存在，本批仅补文档/测试，spec §16 与注释明确）；N2 测试新增直接桥接断言，tamper 移除 Undefined 跳过被捕获 |
| dotenv N-d 非 UTF-8 `.env` 字节 | N（非阻断） | **已闭合（PASS）** | 新增共享 `read_utf8_lossy`（`std::fs::read` + `String::from_utf8_lossy`）四路径统一；独立 Node `Buffer.toString('utf8')`/`fs.readFileSync` oracle 5,029 组随机+边界字节序列 0 差异（含 0xFF、孤立续字节、截断多字节、overlong、surrogate、BOM）；四路径 loader 各 160 组 0 差异；缺失文件语义不变；spec §16 有一处 web 缺失文件文案错误（见 N-1） |
| signer N1-R 启动失败私钥回显 | N（非阻断） | **已闭合（PASS）** | `redact_private_key_echo` 仅脱敏 `invalid BytesLike value (...) value="<input>"`；12 组特殊非法输入（引号/反斜杠/换行/长串/嵌套后缀/截断）独立 probe + CLI stderr probe 验证不泄露；合法/长度/范围/地址错误原样；`initialize_live_trader`、`ensure_pcs_trader`、CLI `print_startup_failure` 均应用；signer 库/`BaseTrader::set_wallet` 保持 ethers 6.16.0 parity（`m5_signer`/`m5_prod_signer` 向量测试不变通过）；未发现其它启动路径回显 |
| signer N2-a `mod_inverse` `m==1` | N（非阻断） | **已闭合（PASS）** | 文档补充 `m==1`/`a mod m==0` 返回 None；测试补 `(0,1)/(1,1)/(2,1)/(0,0)`；独立 probe 同四例 None，耗时 ~0.65ms，无挂起；`(2,9)=5`/`(4,9)=7` 正确 |
| 测试 / 编译 / 静态 | — | **PASS** | 1e0b40c08 五 crate 全量 **127 targets / 1145 passed / 0 failed / 1 ignored**（既有 `jsnum_fixtures_parity::dump_fuzz_samples`）；12 个指定套件计数与 agent 逐项一致；`RUSTFLAGS="-D warnings" --no-run` exit 0 / 0 warning；生产改动行静态扫描 0 命中；无 Cargo 清单/lock 改动 |
| tamper 反证 | — | **PASS** | 6 项（含要求的 5 项 + `mod_inverse`）全部被 committed 测试或独立 probe 捕获；恢复后全绿、`git diff --stat` 空 |

**未发现 B 级问题**；新增 1 项非阻断文档错（N-1）+ 3 项非阻断观察/说明（见 §5）。

---

## 1. 环境、提交与合并保真

```text
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-residuals-reverify 1e0b40c08
HEAD = 1e0b40c08ebdba9cd70e47b1c6d01c3fdb485d33
parents = 4f65b1e967c748e3d06c9de38d9c0823691e4704 + 2db6d9261e96c8a0e1fba4cb9ec3ca095e29d2a6
2db6d9261 parent = 947d01a5edbb3f655556b6dd3a2349f9fbcd4507（作者分支 base，早于 M3 gateways）
git diff 4f65b1e96 1e0b40c08 --stat => 23 files changed, 780 insertions(+), 26 deletions(-)
```

- **合并保真**：`git diff 4f65b1e96 1e0b40c08`（合并相对 main 第一父）与 `git diff 947d01a5 2db6d9261`（作者分支自身）逐文件比对：文件列表相同、补丁内容除两处 blob index 哈希（因基线不同）外完全一致。merge 未改写/漏带本批改动。
- **提交内容**：生产 9 文件（`richer-core/src/dotenv.rs`、`richer-engine/src/abstract/live.rs`、`live/adapters/prod/system.rs`、`abstract/lifecycle.rs`、`traders/signer.rs`、`richer-cli/src/engine.rs`、`gmgn_wallet_profiles.rs`、`richer-collector/src/adapters.rs`、`richer-web/src/config.rs`）+ 测试/fixture/生成脚本 + 3 份 spec（含 core-pure-modules §16 附录、traders-live N1-R/N2-a、web-server-core N-d 注记）。无 `Cargo.toml`/`Cargo.lock` 改动。
- **真实 config/.env**：用 `RICHER_REAL_CONFIG_ENV=/Users/nobody1/Codes/richer-js/config/.env` 直接运行已编译 `dotenv_parity` 测试二进制，12/12 通过（含 `real_config_env_encryption_key_matches_node_len_26_when_present`；仅断言长度 26 与 `#` 截断标记，无 secret 输出）。

## 2. 逐项复验证据

### 2.1 dotenv N-a（引号内 CR/CRLF 向量 + 生成器确定性）

- `scripts/rust-parity/gen-dotenv-vectors.cjs` 新增 9 条 parse 用例（核对 diff 与 fixture）：
  `multiline_double_crlf`、`multiline_double_cr_lf`、`multiline_single_crlf`、`multiline_single_cr_lf`、`multiline_backtick_crlf`、`multiline_backtick_cr`、`quoted_crlf_comment_junk`、`quoted_escaped_cr_lf_no_expand_single`、`multiline_crlf_empty`。
- fixture 结构核对（独立 Node 脚本，非生成器）：
  - `cases`: 646 → 655（新增恰 9）；旧 646 条按 name 逐字段 JSON 比较 **0 改动**，旧序保持；`populate_cases` 5 条完全不变；新增 `file_byte_cases` 13 条。
- 真实 oracle 来源：生成器顶部 `findDotenv()` 仅接受 `version === '16.6.1'` 并 `require(dotenvDir)`；实跑打印 `dotenv oracle version 16.6.1 (/Users/nobody1/.npm/_npx/b11ce842e30bd76e/node_modules/dotenv)`；独立确认该路径 `package.json version=16.6.1`。
- `--check` 确定性与重复 sha：
  ```text
  shasum -a 256 fixture => 638a8b160a8872960ccb6dd0fceb26f3c3d5192e7098587810af44fe21dfcb77
  node scripts/rust-parity/gen-dotenv-vectors.cjs --check   => fixture matches generator output; EXIT=0
  node scripts/rust-parity/gen-dotenv-vectors.cjs --check   => EXIT=0（第二次）
  shasum -a 256 fixture => 638a8b16…cb77（不变）
  追加 1 字节破坏 fixture 后 --check => "fixture mismatch ... is stale"; EXIT=1（恢复后 sha 复原）
  ```
  （小观察：`--check` 成功时控制台仍打印 `wrote 655 parse cases ...`，实际未写文件，见 §5 N-3。）
- **独立 Node oracle**（`/private/tmp/qa-residuals-probe/gen_n_a.cjs`，真实 dotenv 16.6.1，直接 `dotenv.parse`）：9 条新用例 + 4 条额外独立用例（孤立 CR、转义+注释 CRLF、CR 跨引号边界、空 CR 多行）共 13 条；9 条新用例与 fixture 逐字段一致 **0 mismatch**。
- **独立 Rust probe**（临时 `richer-core/tests/qa_residuals_probe.rs`，读取独立 oracle JSON，不复用 fixture）：`parse_to_map` 对 13 条独立用例 **0 mismatch**（含引号内 CR/CRLF/孤立 CR/转义/引号后注释/空多行）；`[probe] N-a independent cases=13 mismatches=0`。
- committed 锁定：`dotenv_parity::quoted_cr_and_crlf_are_normalized_before_parsing_n_a`（显式断言三类引号 CR/CRLF、转义仅双引号展开、无 raw CR 残留）+ `parse_matches_node_dotenv_vectors_byte_for_byte`（fixture 全量 655 条）+ `file_byte_cases_match_node_utf8_lossy_vectors_n_d`。

### 2.2 dotenv N-b（Vec 插入序 vs JS `Object.keys`）

- 文档核对：
  - `dotenv.rs:459-475` `parse()` 文档明确「first-insertion order」及 caveat：Vec 序**不是** JS `Object.keys` 枚举序；整数索引键（`"0"`..`"4294967294"`，无前导零 canonical decimal）在 JS 中按数值升序先行，其余字符串键按插入序；示例 `parse("9=nine\n2=two\na=1\n1=one\n")` → Rust `[9,2,a,1]` vs JS `["1","2","9","a"]`；值/键集合相同，生产消费者经 `parse_to_map`/`populate_fill_missing`/`BTreeMap` 读取。
  - `parse_to_map()` 注释说明 BTreeMap 排序、无 JS 枚举序契约。
  - 四路径注释同步：engine `system.rs`、collector `adapters.rs`、web `config.rs`（`parse_dotenv`）、CLI `gmgn_wallet_profiles.rs` 均说明顺序不可观测。
- 独立 Node 核对示例与语义：
  ```text
  dotenv@16.6.1 parse("9=nine\n2=two\na=1\n1=one\n")
  Object.keys => ["1","2","9","a"]；values => {"1":"one","2":"two","9":"nine","a":"1"}
  ```
  与文档/测试一致。
- 测试锁定：`dotenv_parity::parse_vec_order_is_insertion_order_not_js_object_key_order_n_b` 断言 Vec 序 `[9,2,a,1]`、map 值、重复键首位（`9=first/K=v/9=second/B=2` → `[9(second),K,B]`）；通过。
- 下游顺序依赖核对：生产 `parse()` 仅两处调用（`web/config.rs::parse_dotenv` 返回 Vec，其唯一生产调用 `load_env_file_into` 立即 `set_if_absent` 进 map；`richer-core::dotenv::load_file_fill_missing` → `populate_fill_missing` 进 `BTreeMap`）；collector/engine 经 `load_file_fill_missing`；CLI 经 `parse_to_map`。**所有四路径均按 map 读取，无顺序依赖**；web 测试也把 `parse_dotenv` 收集为 `BTreeMap`。

### 2.3 dotenv N-c（JsVal→JSON 桥接 / N2 测试区分度）

- 独立 Node 核定 JS 语义：
  ```text
  JSON.stringify(undefined) === undefined（返回 undefined 而非 "null"）
  JSON.stringify({u:undefined,n:null,s:'v',nested:{u:undefined,n:null}})
    => '{"n":null,"s":"v","nested":{"n":null}}'
  JSON.stringify([undefined,null,'x',{u:undefined,k:'y'}])
    => '[null,null,"x",{"k":"y"}]'
  ```
- 独立 Rust probe 对 `jsval_to_json` 实测：
  - 对象属性 `Undefined` 省略、`Null` 保留为 JSON null（嵌套同）→ `{"null":null,"str":"v","nested":{"n":null}}`，与 JS 一致；
  - 数组槽 `Undefined` → null → `[null,null,"x",{"k":"y"}]`，与 JS 一致；
  - 非有限数 NaN/±Inf → null；
  - 顶层 `Undefined` → JSON `null`（Rust `Value::Null`）。
- 顶层差异定性：JS `JSON.stringify(undefined)` 返回 JS 值 `undefined`（无 JSON 文本）；Rust 映射为 JSON `null`。核查历史：该行为自 `c9cda368b`（早于两份前序 QA 报告）已存在，本 commit 未改实现，仅补 doc 注释与 spec §16 说明（`jsval_to_json` 注释明写「Top-level `Undefined` maps to `Null` so DB payloads stay JSON-safe」；spec §16 明列「顶层 Undefined→null（DB-safe）」）。**属既有 DB-safe 契约且现已文档化，非本批新偏离**，不判 B。
- 其他同源实现：`richer-web/src/w5/trader.rs:136` 另有私有同名桥，Undefined 跳过/顶层→Null 行为一致（旧注释只提 object keys/non-finite，未提顶层/数组，见 §5 N-2）。
- N2 桥接测试区分度：`m5_prod_adapters.rs::prod_gate_services_factory_create_forwards_jsval_modules_n2` 现包含直接桥接断言（`bridged.get("undef").is_none()`、`null` 保留、`nested.u` 省略、数组槽、顶层、`modules_undef` 无 `factorCheck` 键、`modules_null` 为 `Value::Null`）；tamper T3 仅移除对象 `Undefined` 跳过 → 该测试 FAILED（见 §4）。

### 2.4 dotenv N-d（非 UTF-8 字节 lossy 解码 + 四路径）

- 实现核对：`richer_core::dotenv::read_utf8_lossy`（`dotenv.rs:537`）= `std::fs::read(path)?` + `String::from_utf8_lossy(&bytes).into_owned()`；`load_file_fill_missing` 改用它。
- 四路径统一接线：
  | 路径 | 位置 | 读取实现 | 缺失文件语义（实测/既有测试） |
  |---|---|---|---|
  | engine | `system.rs:158-174` `StdEnvConfig::with_dotenv_file` → `load_file_fill_missing` | 共享 `read_utf8_lossy` | 忽略（`let _ =`），no-op |
  | collector | `adapters.rs:192-193` `load_dotenv_file` → `load_file_fill_missing` | 共享 `read_utf8_lossy` | 忽略（`let _ =`），no-op |
  | web | `config.rs:100-111` `load_env_file_into` → `read_utf8_lossy` | 共享 `read_utf8_lossy` | NotFound → `Ok(())` no-op（dotenv 语义）；仅非 NotFound I/O 错误返回 `Err` |
  | CLI | `gmgn_wallet_profiles.rs:740-743` `read_dotenv_key` → `read_utf8_lossy` | 共享 `read_utf8_lossy` | `.ok()?` → `None` |
  其余 CLI 入口（`engine --env-file`、`backtest`、`prod_gateways`）均走 engine `StdEnvConfig::with_dotenv_file`，同享 lossy 读取。
- **独立 Node oracle fuzz**（`/private/tmp/qa-residuals-probe/gen_n_d.cjs`，真实 dotenv 16.6.1 + `Buffer.toString('utf8')`；另抽 120 组写临时文件用 `fs.readFileSync(path,'utf8')` 交叉核对 0 差异）：
  - 共 **5,029** 组：29 组定向边界（0xFF、孤立续字节 0x80/0xBF、截断 E2/F0、overlong C0 AF/E0 80 AF/F0 80 80 AF、surrogate ED A0 80/ED BF BF、5 字节 lead F8、FE/FF、BOM-only/BOM+CRLF/BOM+非法、emoji/CJK 混合、非法在 key/comment/quoted-multiline/CRLF、NUL 字节等）+ 1,200 组全字节随机（长度 0–71）+ 2,000 组结构随机（ASCII/env 符号/续字节/lead/高位）+ 1,800 组合法 `.env` 文本变异（截断/插入/翻转/插非法三字节/拼接）。
  - Node 侧 `fs.readFileSync` 抽样 120 组 **0 差异**。
- **独立 Rust probe（richer-core）**：对全部 5,029 组写临时文件逐一比对：
  - `String::from_utf8_lossy(&bytes) == node decoded`：**0 mismatch**；
  - `read_utf8_lossy(path) == node decoded`：**0 mismatch**；
  - `load_file_fill_missing` 结果 == Node `dotenv.parse(decoded)`：**0 mismatch**；
  - `parse_to_map(text) == expected`：**0 mismatch**；
  ```text
  [probe] N-d vectors=5029 direct_mismatches=0 lossy_mismatches=0 parse_mismatches=0
  ```
- **独立四路径 loader probe**（临时 `qa_residuals_probe.rs`，各取前 160 组=全部 29 定向边界 + 随机/变异；与 Node `parsed` 对拍；另测缺失文件）：
  ```text
  [probe] N-d engine loader vectors=160 mismatches=0; missing file no-op
  [probe] N-d collector loader vectors=160 mismatches=0; missing no-op
  [probe] N-d web loader vectors=160 mismatches=0; missing no-op Ok
  [probe] N-d CLI loader vectors=160 mismatches=0; missing -> None
  ```
  engine/collector/web probe 同时验证进程/env 既有键优先（`KEEP=proc` 不被文件覆盖）。
- committed fixture `file_byte_cases` 13 条：独立 Node（`Buffer.from(hex,'hex').toString('utf8')` + real `dotenv.parse`）逐条复核 **0 mismatch**（13/13）；覆盖 BOM/0xFF/截断 E2/overlong/surrogate/非法续字节/混合/注释/多行 CRLF。
- committed 测试：`dotenv_parity::file_byte_cases_match_node_utf8_lossy_vectors_n_d`、`m5_prod_adapters::dotenv_file_non_utf8_bytes_decode_lossily_like_node_n_d`、`dotenv_units::load_dotenv_file_non_utf8_bytes_are_lossily_decoded_n_d`、`w1_unit::web_env_loader_non_utf8_bytes_are_lossily_decoded_n_d`、`dotenv_cli::read_dotenv_key_non_utf8_bytes_are_lossily_decoded_n_d` 全绿（缺文件/既有键优先测试亦绿）。

### 2.5 signer N1-R（启动失败私钥回显脱敏）

- 实现核对：`richer_engine::r#abstract::live::redact_private_key_echo`（`live.rs:40-62`）：
  - 只查找 `MARKER = invalid BytesLike value (argument="value", value="`，自 `value_start` 之后用 `rfind(END)`（`END = ", code=INVALID_ARGUMENT, version=6.16.0)"`）定位真实结尾；中间全部替换为 `[REDACTED]`；若无 END（截断）则脱敏到字符串末尾；无 MARKER 原样返回。
  - 幂等：对已脱敏串再次调用结果不变（`[REDACTED]` 后仍以同一 END 收尾）。
  - 其它错误（长度 `Invalid private key length` / `invalid private key (value="[REDACTED]")`、范围 `Expected valid bigint: 0 < bigint < curve.n`、地址错误、普通文案）不含 MARKER → 字节不变。
- 调用点覆盖：
  - engine `initialize_live_trader`（`live.rs:570-571`）：`trader.set_wallet(&private_key).map_err(|e| EngineError::new(redact_private_key_echo(&e)))?`；
  - engine `ensure_pcs_trader`（`live.rs:675-676`）：同上；
  - CLI `print_startup_failure`（`engine.rs:466-473`）：写 stderr 前再套一层（幂等；覆盖 `run-engine` stderr 重定向到日志文件场景）；`initialize`/`start` 失败均经 `startup_fail_mode`/`startup_fail` 走该函数；dry-run 失败同样走 `print_startup_failure` 且不写 status。
  - 其它启动失败输出核对：CLI `load_prod_base_config`/DB 配置错误（`engine.rs:1030,1038`）不含密钥；`backtest.rs` 的 `print_startup_failure` 属回测路径（不走 live 钱包）；web 侧创建钱包/执行器加密错误固定为 `数据加密失败`/`数据解密失败`（`richer-core/src/crypto.rs`、`richer-web/src/w2/experiments.rs:815-816`、`web/src/crypto.rs`），不包含明文；`initialize_live_trader` 解密错误（`live.rs:470,501`）只含固定文案/底层 crypto 错误（crypto 返回固定 `数据解密失败`，不包含密文/明文）；`share_signer_from` 错误无密钥；`pancake_v2.rs:999` 重设钱包错误只经交易错误路径且初始校验已先行。未发现其它启动失败/日志路径回显明文私钥。
- signer 库 parity 保持：`traders/util.rs::validate_private_key_hex`、`SignerWallet`、`PureAddressCodec`、`BaseTrader::set_wallet` 未改文案；`m5_signer` 10/10、`m5_prod_signer` 5/5（含原 errorVectors 对照测试 `private_key_error_messages_match_documented_ethers_parity` / `production_signer_error_messages_match_documented_ethers_parity` 未变，新测试仅追加）。
- **独立 probe（engine）**：12 组特殊 malformed 输入（无 `0x` 任意长：含双引号、反斜杠、换行/回车/制表、300 字符长串、内含 `", code=INVALID_ARGUMENT, version=6.16.0)TAIL`、重复 MARKER、引号+反斜杠混排；恰 66 长度非 hex：尾 `"`、尾 `\`、含 `\ni`、内含 END 后缀两种、64 个引号等）：
  - 均先断言 signer 层 raw 错误含原输入（ethers parity 回显）；
  - `redact_private_key_echo` 后断言不含原输入、不含 `SECRET`/`TAIL`、含 `value="[REDACTED]"` / `invalid BytesLike value` / `code=INVALID_ARGUMENT` / `version=6.16.0)`，且幂等；
  - 长度/范围/地址/无 marker 文案原样、合法键 `0x11…11` 通过；
  - 经 `initialize_live_trader` 与 `ensure_pcs_trader` 返回的 `EngineError.message()` 对 12 组输入逐一验证脱敏、无泄漏。
  ```text
  [probe] N1-R tricky malformed inputs checked=12 (all redacted, no leak)
  [probe] N1-R engine boundaries (initialize_live_trader + ensure_pcs_trader) all redacted
  ```
- **独立 CLI stderr probe**（临时复制 `m5_engine_cli.rs` 追加测试，复用其 harness；用真实 `validate_private_key_hex` 产生错误）：10 组特殊 malformed 输入经 `print_startup_failure` 输出 stderr：断言不含原输入/SECRET、含 `[REDACTED]`/`code=INVALID_ARGUMENT`/`invalid BytesLike value`、dry-run 不写 status；非密钥错误 `Invalid private key length` 原样不含 `[REDACTED]`。
  ```text
  [probe] N1-R CLI stderr redacted special malformed keys; non-key errors unchanged
  ```
- committed 测试：`m5_live_wallet::malformed_private_key_echo_is_redacted_at_engine_boundary_n1_r`、`m5_prod_signer::trader_set_wallet_malformed_key_raw_parity_and_boundary_redaction_n1_r`、`m5_engine_cli::startup_failure_redacts_malformed_private_key_echo_n1_r` 全绿；tamper T4/T5 证其可捕获（§4）。
- 残留意涵（非阻断，§5 N-4）：仅脱敏首个 marker；END 硬编码 6.16.0——当前启动错误恰只含一个 malformed-key 段且版本锁定，未发现可触发问题。

### 2.6 signer N2-a（`mod_inverse` `m==1` 文档与测试）

- 文档（`traders/signer.rs:209-216`）：Returns None when `a == 0`, `m` zero/even, **`a mod m == 0`（明确涵盖奇数模 `m == 1`：gcd 为 1 但无小于 1 的可逆剩余）**, or `gcd(a,m) != 1`；Always terminates；Not constant-time。
- 测试（`m5_signer.rs:479-486`）：新增 `mod_inverse(0,1)`、`(1,1)`、`(2,1)`、`(0,0)` 均 None。
- 独立 probe：四例均 `None`，`(2,9)=5`、`(4,9)=7`，总耗时 `645.875µs`（另一轮 `790.125µs`，无挂起）；`m5_signer` 10/10；tamper T6（`reduced.is_zero()` 改返回 `Some(0)`）被 `m5_signer::field_and_scalar_modular_arithmetic_boundaries` 捕获。

## 3. 测试、编译与静态扫描

### 3.1 全量测试（五 crate，`--offline`，快照 `1e0b40c08`）

```text
cargo test --manifest-path /private/tmp/qa-residuals-reverify/rust/Cargo.toml \
  -p richer-core -p richer-engine -p richer-collector -p richer-web -p richer-cli --offline
=> EXIT=0；127 test result targets；1145 passed；0 failed；1 ignored
   ignored = richer-core tests/jsnum_fixtures_parity.rs::dump_fuzz_samples（既有无关忽略项）
```

指定套件计数（全部绿，与 agent 宣称逐项一致）：

| 套件 | passed | failed | ignored |
|---|---:|---:|---:|
| `richer-core --test dotenv_parity` | 12 | 0 | 0 |
| `richer-engine --test m5_prod_adapters` | 30 | 0 | 0 |
| `richer-engine --test m5_orchestration_lifecycle` | 16 | 0 | 0 |
| `richer-engine --test m5_live_wallet` | 15 | 0 | 0 |
| `richer-cli --test m5_engine_cli` | 20 | 0 | 0 |
| `richer-cli --test dotenv_cli` | 4 | 0 | 0 |
| `richer-web --test w1_unit` | 24 | 0 | 0 |
| `richer-collector --test collector_units` | 27 | 0 | 0 |
| `richer-collector --test dotenv_units` | 3 | 0 | 0 |
| `richer-engine --test m5_signer` | 10 | 0 | 0 |
| `richer-engine --test m5_prod_signer` | 5 | 0 | 0 |
| `richer-engine --test m5_static_guard` | 1 | 0 | 0 |

- **与 agent 宣称 1120 核对**：本快照实测 **1145**；差值恰为 **25** = 合并进 main 侧的既有 `richer-cli/tests/m3_prod_gateways.rs` 25 tests（作者分支 base `947d01a5` 无此文件，合并树有；见 `git diff --name-status 2db6d9261 1e0b40c08 -- rust/crates/richer-cli/tests/`：新增 `m3_prod_gateways.rs`、`support/mod.rs`）。本批相关 12 套件计数与 agent 宣称完全一致；1145 与 1120 均为真实口径（合并树 vs 作者分支树），非虚报，但建议后续报告注明运行快照。
- 恢复/收尾复跑：6 项 tamper 恢复后携带临时 probe 的全量运行为 133 targets / 1176 passed / 0 failed / 1 ignored；删除临时 probe 后 CLI 指定套件 `dotenv_cli 4/0`、`m5_engine_cli 20/0` 再跑绿（一次自致失败仅因残留未跟踪 CLI probe 缺 `QA_N_D_VECTORS` 环境变量，删除后消失，非仓库测试失败）；最终 `git status --short` 空、`git diff --stat` 空。

### 3.2 编译告警与静态扫描

```text
RUSTFLAGS="-D warnings" cargo test --manifest-path ... \
  -p richer-core -p richer-engine -p richer-collector -p richer-web -p richer-cli --offline --no-run
=> EXIT=0；warning 行数=0
```

- 生产改动新增行静态扫描（`git diff 4f65b1e96 1e0b40c08 -- rust/crates/*/src/...` 的 `+` 行）：`.unwrap()` / `.expect(` / `panic!` / `unsafe` / `SystemTime` / `.round()` / `todo!` / `unreachable!` / `unimplemented!` → **0 命中**。（`signer.rs:13` 仅在注释出现 "unsafe" 字样；测试文件里的 `unwrap/expect/SystemTime` 为测试代码，既有模式。）
- `Cargo.toml` / `Cargo.lock` / 各 crate 清单：`git diff 4f65b1e96 1e0b40c08 --stat -- ...` 为空，无新增 crate；全部构建/测试 `--offline` 成功。

## 4. tamper 反证（6 项，逐个破坏 → 跑测 → `git checkout -- <file>` 恢复）

| # | 篡改点 | 捕获证据 | 判定 |
|---|---|---|---|
| T1 | `dotenv.rs` `normalize_lines`：`if c == '\r'` → `if false && c == '\r'`（关闭 CR/CRLF 归一化） | `dotenv_parity` 9 passed / **3 failed**：`parse_matches_node_dotenv_vectors_byte_for_byte`、`quoted_cr_and_crlf_are_normalized_before_parsing_n_a`、`file_byte_cases_match_node_utf8_lossy_vectors_n_d`（N-a 盲区已锁） | **捕获** |
| T2 | `dotenv.rs` `read_utf8_lossy` 退回 `std::fs::read_to_string(path)` | `dotenv_parity` 11 passed / **1 failed**（`file_byte_cases_match_node_utf8_lossy_vectors_n_d`）；独立 engine loader probe N-d **FAILED** | **捕获** |
| T3 | `lifecycle.rs` `jsval_to_json` 移除对象 `Undefined` 跳过（Undefined→Null） | `m5_prod_adapters::prod_gate_services_factory_create_forwards_jsval_modules_n2` **FAILED**（直接桥接断言 `bridged.get("undef").is_none()`，行 1498） | **捕获** |
| T4 | `richer-cli/src/engine.rs` `print_startup_failure` 移除 `redact_private_key_echo`（`safe = msg`） | `m5_engine_cli::startup_failure_redacts_malformed_private_key_echo_n1_r` **FAILED**（`CLI stderr leaked malformed key`，行 1344） | **捕获** |
| T5 | `live.rs` `redact_private_key_echo` `after.rfind(END)` → `after.find(END)`（允许嵌套 END 后缀泄漏尾部） | `m5_live_wallet::malformed_private_key_echo_is_redacted_at_engine_boundary_n1_r` **FAILED**（输出含 `LEAK", code=...`，行 454）；加强后的独立 probe 亦 **FAILED**（`leaked post-END text ...TAIL`） | **捕获** |
| T6 | `signer.rs` `mod_inverse` `reduced.is_zero()` 改返回 `Some(U256::ZERO)`（破坏 `m==1`/`a==0` None 契约） | `m5_signer::field_and_scalar_modular_arithmetic_boundaries` **FAILED**（行 477） | **捕获** |

全部恢复后 `git diff --stat` 空；恢复后指定套件/全量（带 probe）全绿。

## 5. 发现

### 阻断级（B）
无。

### 非阻断（N / 观察）

- **N-1（新发现，文档错，非阻断）**：`docs/rust-migration/specs/richer-core/core-pure-modules.md` §16 N-d 条写「缺失文件仍保持原语义（engine/collector 忽略、**web 返回错误**、cli 返回 None）」。实际 web `load_env_file_into` 对 `ErrorKind::NotFound` 返回 `Ok(())`（no-op，与 Node `dotenv.config` 一致；既有 `w1_unit.rs:200-204` 明确断言 `missing ok`），仅非 NotFound 的 I/O 错误才 `Err`。代码行为正确且未变，属新附录措辞把“非法 UTF-8 旧行为（曾报错）”与“缺失文件”混写；建议订正为「web 忽略（NotFound no-op）/ 其他 I/O 错误返回 Err」。不影响 PASS。
- **N-2（既有契约，已文档化，非阻断）**：`jsval_to_json` 顶层 `Undefined → Null` 与 JS `JSON.stringify(undefined)` 返回 `undefined` 不一致；该行为自 `c9cda368b` 已存在（本 commit 仅补文档/测试），现于函数 doc 与 spec §16 明确记为 DB-safe 归一化。另 `richer-web/src/w5/trader.rs:136` 私有同名桥行为一致，但注释未同步提顶层/数组语义（低风险，建议顺手同步）。
- **N-3（生成器输出文案，非阻断）**：`gen-dotenv-vectors.cjs --check` 成功时仍打印 `wrote 655 parse cases + 5 populate cases + 13 file-byte cases -> ...`（实际 `--check` 分支不写文件）。比对/退出码正确（匹配 exit 0、stale exit 1）；建议文案区分 check/wrote。
- **N-4（N1-R 边界观察，非阻断）**：`redact_private_key_echo` 只处理消息中首个 `MARKER`，且 `END` 硬编码 `version=6.16.0`（与当前 signer parity 版本锁定一致）。若未来出现「同一消息拼多个 malformed-key 错误」或升级 ethers 文案版本，前者仅首个被脱敏、后者会保守脱敏到串尾（不泄露但丢尾部提示）。当前所有启动路径均单错误且版本固定，未发现可利用路径；留档备查。
- **口径说明**：agent 宣称全量 1120 passed 对应作者分支树（缺 main 侧 `m3_prod_gateways` 25 tests）；本复验在任务指定 merge HEAD `1e0b40c08` 实测 1145 passed / 0 failed / 1 ignored，12 个指定套件计数全部吻合。

## 6. 诚实边界与范围声明

- 本复验仅覆盖 dotenv N-a~N-d 与 signer N1-R/N2-a 的残余项收口；**不构成 M5 Gate 通过**，不覆盖真实链上广播/回执、真实 live 进程端到端、真实 WSS/DB、182 服务器、typed tx 等。
- 未改 main、未 push；未触碰 Desktop 仓库；零 DB、零外部网络；只使用合成/测试值；真实 `config/.env` 仅经既有 `dotenv_parity` 断言长度/标记，不输出 secret。
- 独立 oracle/探针脚本与向量均为临时产物（`/private/tmp/qa-residuals-probe/` 或已删除的 worktree 测试文件），未进入仓库；报告提交仅含本文件。

## 7. 结论

**PASS**（commit `1e0b40c08`，作者分支提交 `2db6d9261`；范围限定：QA 残余收口 dotenv N-a~N-d + signer N1-R/N2-a）。

- dotenv N-a/N-b/N-c/N-d 全部闭合：独立 Node/Rust 对拍 13 条 N-a 用例、5,029 组 N-d 字节 fuzz、四路径 loader 各 160 组与 13 条 fixture file-byte 复核均 0 差异；生成器锁定真实 dotenv@16.6.1、`--check` 确定、旧 646 用例零改动；N2 桥接直接断言区分 Undefined/Null。
- signer N1-R/N2-a 全部闭合：三类边界应用脱敏、12 组特殊非法输入 + CLI stderr 经独立 probe 无泄漏、合法/长度/范围/地址错误原样、signer 库 parity 不变；`mod_inverse` 四边界 None 无挂起。
- 1e0b40c08 五 crate 全量 127 targets / **1145 passed / 0 failed / 1 ignored**；`-D warnings` 0 警告；生产改动静态扫描 0 命中、无新增 crate；6 项 tamper 全部捕获并恢复全绿。
- 无 B 级问题；1 项非阻断文档错（N-1）与 3 项观察（N-2~N-4）如实留档。**仅确认残余项收口，不宣称 M5 Gate 完成。**
