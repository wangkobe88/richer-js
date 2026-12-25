# QA 独立复验报告：M5 prod follow-up 修复（dotenv parity B1/B2/N1 + Gate flags N2/N3）

- 审阅人：rm-qa（独立复验）
- 日期：2026-12-25
- 复验对象：main 提交 `dea8fc6f2`（merge commit，作者提交 `7920b92c8` `fix(dotenv): unify Rust dotenv parsing on Node dotenv@16.6.1 semantics (B1/B2/N1-N3)`；分支 `fix/dotenv-parity`）
- 仓库/快照：`/Users/nobody1/Codes/richer-js` main HEAD `dea8fc6f2dd74fe5b4878c602d48fdaf3745ef9e` → 隔离 worktree `/private/tmp/qa-dotenv-reverify`（detached at `dea8fc6f2`）；未改 main、未 push、未连 DB、未联网；cargo 全部 `--offline`
- 基线报告：`docs/rust-migration/gates/qa-m5-prod-followup-verification.md`（原结论 FAIL：B1/B2 + N1–N4）
- JS 语义基线：真实 Node `dotenv` **16.6.1**（`/Users/nobody1/.npm/_npx/b11ce842e30bd76e/node_modules/dotenv`，`package.json version=16.6.1` 已断言；与 `package-lock.json` 锁定版本一致）
- 方法：目标套件实跑 + 全受影响 crate 全量测试 + 自写独立 Node oracle / 独立 Rust 探针（临时文件验证后已删除、未进仓库；fuzz 向量不复用 `gen-dotenv-vectors.cjs` 的 646 条）+ 14 组 tamper 反证（逐个 `git checkout` 恢复后全绿）
- 真实 `config/.env` 只读主仓 `/Users/nobody1/Codes/richer-js/config/.env`；**报告与临时产物不包含任何真实 secret 值**（只输出长度 / sha256 / 键名与结构计数）

## 结论摘要

**总体判定：PASS**（范围限定：仅 dotenv parity 修复 B1/B2/N1、Gate flags 同源 N3 与 `GateServicesFactory::create` 桥接测试 N2；真实 WSS / 签名 / 182 / 实盘等不在本轮范围）。

原 QA 报告四项阻断/非阻断问题全部闭合：

| 项 | 原判定 | 复验结果 | 摘要 |
|---|---|---|---|
| B1 真实 `ENCRYPTION_KEY` | FAIL | **已闭合** | Node 16.6.1 与 Rust `richer_core::dotenv` 对真实 `config/.env` 全部 30 键逐键长度+sha256 **0 差异**；`ENCRYPTION_KEY` 均为 26 字符、不以 `#` 结尾、值 sha256 `d358f28b…b789` 逐字节一致；未引号无空格 `#` 截断已实现并验证 |
| B2 解析器边界 parity | FAIL（11 项） | **已闭合** | 独立生成 **17,683** 组 parse 输入 + 11 组 populate 输入与 Node 16.6.1 逐字节对拍，**0 差异**（BOM/CRLF/CR/export/`=`/`: `/三类引号/转义/多行/未闭合/行内与引号后 `#`/引号内 `#`/`\n` `\r` 仅双引号展开/JS trim 含 U+FEFF 排除 U+0085/U+2028 U+2029 行边界/重复键后写覆盖/`__proto__`/无值键/特殊键/空白/空文件） |
| N1 CLI 独立 dotenv 解析 | 非阻断 | **已闭合** | `read_dotenv_key` 改走共享 `richer_core::dotenv::parse_to_map`（重复键后写覆盖+`#` 截断+export/colon/多行/BOM/CRLF）；进程 env 优先含已有空字符串、惰性读文件；`dotenv_cli` 3/3 |
| N2 桥接测试 | 非阻断 | **已闭合** | `prod_gate_services_factory_create_forwards_jsval_modules_n2` 用 enabled/disabled/`Undefined` 属性可观察结果断言；tamper（`Undefined`→`"v2"` 泄漏、`create()` 丢 modules）均被捕获失败 |
| N3 flags 双份推导 | 非阻断 | **已闭合** | lifecycle 两 flag 改由 `GateModuleFlags::from_pack_modules` 同源推导；独立 JS `_packMod`/`_packFactor` 193 组矩阵 **0/1158 字段差异**；tamper 漂移/推导损坏被测试捕获 |
| 指定测试套件 | — | **PASS** | 9 个指定套件计数见 §1（合计 133 passed / 0 failed） |
| 受影响 crate 全量测试 | — | **PASS** | `richer-core/engine/collector/web/cli` 全量：**125 suites, 1085 passed, 0 failed, 1 ignored**（ignored 为既有 `jsnum_fixtures_parity` 项，非本批） |
| 静态扫描 / 依赖 | — | **PASS** | 新增/改动生产 Rust 代码行 + 新文件 `dotenv.rs` 无 `unwrap()`/`expect(`/`panic!`/`unsafe`/`SystemTime`/`todo!`；`Cargo.toml`/`Cargo.lock` 零改动，`--offline` 编译通过 |
| tamper 反证 | — | **PASS** | 14 组 tamper 中 13 组被既有套件/独立探针捕获（CR 归一化仅独立 fuzz 捕获见 N-a）；1 组（`Undefined`→`Null`）语义等价未触发失败见 N-c；恢复后全量全绿 |

**未发现 B 级问题**；新增 4 项非阻断观察见 §4（N-a~N-d）。

---

## 1. 环境、提交与测试证据

```text
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-dotenv-reverify dea8fc6f2
HEAD = dea8fc6f2dd74fe5b4878c602d48fdaf3745ef9e
parents = f17bf21b3e92459715faae0c7729d4594988e771 + 7920b92c85522b0163775aa7e8d17a3bc80fd0eb
git merge-base --is-ancestor 7920b92c8 HEAD => true
git merge-base --is-ancestor f17bf21b3 HEAD => true
git diff --stat HEAD^1 HEAD -- rust scripts/rust-parity => 15 files changed, 5152 insertions(+), 163 deletions(-)
```

注：验证期间并行会话将主仓 `main` 推进到 `34f6e8e73`（`dea8fc6f2` 仍为当前 `main` 祖先）；本报告全部结论锚定隔离快照 `dea8fc6f2`（任务指定提交）。抽查最新 `main`（`34f6e8e73`）：`richer-collector/src/adapters.rs` 与 `richer-engine .../prod/system.rs` 的 dotenv 接线仍为共享 `richer_core::dotenv`（其余 M4 网络适配器改动不在本轮范围）。

`dea8fc6f2` 相对第一父 `f17bf21b3` 的 15 个文件（全部属于本批修复；无 Cargo 文件改动）：
- 生产：`rust/crates/richer-core/src/{dotenv.rs,lib.rs}`、`rust/crates/richer-collector/src/adapters.rs`、`rust/crates/richer-cli/src/gmgn_wallet_profiles.rs`、`rust/crates/richer-engine/src/abstract/lifecycle.rs`、`rust/crates/richer-engine/src/abstract/live/adapters/prod/system.rs`、`rust/crates/richer-web/src/config.rs`
- 测试/fixture/generator：`richer-core/tests/{dotenv_parity.rs,fixtures/dotenv_vectors.json}`、`richer-collector/tests/dotenv_units.rs`、`richer-cli/tests/dotenv_cli.rs`、`richer-engine/tests/{m5_prod_adapters.rs,m5_orchestration_lifecycle.rs}`、`richer-web/tests/w1_unit.rs`、`scripts/rust-parity/gen-dotenv-vectors.cjs`
- 合并保真：`git diff 7920b92c8 HEAD -- <本批 dotenv 文件>` 仅 `m5_prod_adapters.rs` 含 main 已有 `Secp256k1WalletFactory` 测试替换（f17bf21b3 带入），本批新增测试均保留。

指定套件实跑（快照内，先按套件跑；全量另见下）：

```text
RICHER_REAL_CONFIG_ENV=/Users/nobody1/Codes/richer-js/config/.env \
cargo test --offline -p richer-core --test dotenv_parity
  test result: ok. 9 passed; 0 failed; 0 ignored (含真实 config/.env 检查)
cargo test --offline -p richer-engine --test m5_prod_adapters
  test result: ok. 29 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out
cargo test --offline -p richer-engine --test m5_orchestration_lifecycle
  test result: ok. 16 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out
cargo test --offline -p richer-cli --test m5_engine_cli
  test result: ok. 19 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out
cargo test --offline -p richer-cli --test dotenv_cli
  test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out
cargo test --offline -p richer-cli --test tools_cli11_roster
  test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out
cargo test --offline -p richer-web --test w1_unit
  test result: ok. 23 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out
cargo test --offline -p richer-collector --test collector_units
  test result: ok. 27 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out
cargo test --offline -p richer-collector --test dotenv_units
  test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out
```

受影响 crate 全量（快照内；`tools_cli7` 需要未跟踪 `config/strategy-packs/trading-standard-v1.json`，临时从主仓只读复制后已删除）：

```text
cargo test --offline --manifest-path rust/Cargo.toml \
  -p richer-core -p richer-engine -p richer-collector -p richer-web -p richer-cli
  EXIT=0
  125 test targets, 1085 passed, 0 failed, 1 ignored (既有 jsnum_fixtures_parity 忽略项)
  (9 lib unit targets + 111 integration test binaries + 5 Doc-tests)；无 FAILED / error
```

（口径：`dotenv_parity` 真实文件检查在工作树缺 `config/.env` 时自动跳过；本轮显式用 `RICHER_REAL_CONFIG_ENV` 指主仓只读文件实跑通过。）

## 2. 检查明细与独立证据

### 2.1 B1：真实 `config/.env` 逐键对比（不输出 secret）

真实文件（主仓，只读）：4616 bytes / 67 行 / 30 键。结构扫描（只输出计数/键名）：
- 无 BOM、无 CRLF/孤立 CR、无 `export ` 前缀、无 `: ` 分隔、无引号值、无多行引号续行、无重复键、尾部有换行；
- 空行 17、注释行 20；
- **唯一含未引号 `#` 的值键 = `ENCRYPTION_KEY`**（原始值末尾 `#`）。

独立 Node oracle（真实 `dotenv@16.6.1`）读取该文件并只输出长度/sha256：
- 键数 30；
- `ENCRYPTION_KEY`：长度 **26**，`endsWith('#')=false`，`contains('#')=false`，值 sha256 `d358f28b14d685b36ec399d5f29057a0f9280a72a95e6f1b4652b4fc1dc6b789`。

独立 Rust 探针（临时 `qa_dotenv_probe.rs`，验证后删除）用 `richer_core::dotenv::parse_to_map` 解析同一文件，按同一 Node digest 逐键比对长度 + sha256：
```text
[probe] real .env keys: node=30 rust=30 mismatched=[]
[probe] real ENCRYPTION_KEY: rust len=26 endsHash=false sha256=d358f28b...b789
                              (node len=26 endsHash=false sha256=d358f28b...b789)
```
- 全部 30 键长度与 sha256 **逐字节一致**；键集合一致；`ENCRYPTION_KEY` 与修复前 Node 侧完全一致（不再含尾部 `#`）。
- 未引号 `#` 截断形态独立断言通过：`A=abc#def`→`abc`、`B=abc # tail`→`abc`、`ENC=AAAAAAAAAAAAAAAAAAAAAAAAAA#`→26 字符、`C=v#`→`v`、`D=#c`→`""`、`E=v##c`→`v`（含 `#` 前无空格形态）。

### 2.2 B2：独立 fuzz / 边界全语义对拍（不复用自带 646 向量）

独立 Node oracle 脚本（`/private/tmp/qa-dotenv-probe/node_oracle.cjs`，不入仓库）生成 **17,683** 组 parse 用例 + **11** 组 populate 用例，全部使用真实 `dotenv@16.6.1` 计算期望（版本断言 16.6.1）：

| 批次 | 数量 | 说明 |
|---|---|---|
| 定向边界 | 72 | 独立手写：BOM/CRLF/CR/CRLF 混合、`export` 前缀/无空格/多空格/tab/`export=`/`export:`、`=`/`: `/`:` 无空格/`:\t`/换行分隔、`'` `"` `` ` `` 三类引号/混配/转义/未闭合/空引号、多行引号/引号后注释/引号后垃圾、行内 `#`（有无空格/`#` 开头/`#` 后跟等号）、引号内 `#`、`\n` `\r` `\\n` 展开（仅双引号）、JS trim 全集（U+FEFF 含、U+0085 不含、U+00A0/U+1680/U+2000–200A/U+202F/U+205F/U+3000）、U+2028/U+2029 行边界、重复键后写覆盖/整数型键/前导零键、`__proto__`/`constructor`/`toString`、无值键、特殊键 `[\w.-]`/Unicode 键、空键/无等号行、多等号/尾部等号、`$` 不展开、`;`/`,` 非分隔、空文件/纯空白/纯注释 |
| 语法 token fuzz | 4,000 | 独立 PRNG seed `0xC0FFEE16`（非 generator 的 `0x5eed1606`）+ 58 个 token（含 U+2028/U+2029/U+FEFF/U+0085/U+3000/`export`/引号/转义/`__proto__` 等），长度 0–13 token |
| 原始字符 fuzz | 2,500 | 28 字符集（含 `\r \n \t`、`'"``\`、`\`、`#`、`=:`、U+FEFF/U+2028/U+2029/U+0085/U+00A0），长度 1–28 |
| 穷举短串 | 11,111 | 10 字符集 `['\n','=','#','"',"'",'A',':',' ','\\',U+FEFF]` 长度 0–4 全量 |

Rust 独立探针对拍结果：
```text
[probe] independent fuzz parse cases = 17683, mismatches = 0
[probe] independent populate cases = 11, mismatches = 0
```
- populate 11 例覆盖：既有键（含已有空字符串 `""`）不被覆盖、文件内重复键后写、真实 `#` 形态、`__proto__`、空文件、`export`/`: ` 语法等；Node 子进程实测 `dotenv.config({path})` 在 `EMPTY=''` 时 `process.env.EMPTY` 保持空串且 `hasOwn=true`，与 Rust fill-missing 一致。

`gen-dotenv-vectors.cjs` 检查：
- 版本守卫：把 `DOTENV_PKG` 指向伪造 `version=16.5.0` 且隔离 `HOME`/无其他候选时，脚本 throw `dotenv@16.6.1 not found locally ... 16.5.0`，exit 1（拒绝非 16.6.1）；
- 确定性：用真实 16.6.1 连续运行两次，产物 sha256 均 `765f4a06e8cce48438dfab1c6c21eb9c0980f3c0d698e7af41dbebdbf356feec`，与已提交 `dotenv_vectors.json` 完全一致（646 parse + 5 populate）。

### 2.3 四条路径统一接线与 fill-missing / override 语义

共享实现：`rust/crates/richer-core/src/dotenv.rs`（`pub mod dotenv` 于 `lib.rs`；CLI parse/populate；`parse` 463、`populate_fill_missing` 508、`load_file_fill_missing` 520）。

| 路径 | 调用点 | 语义核对 |
|---|---|---|
| engine | `system.rs:158-170` `StdEnvConfig::with_dotenv_file` → `richer_core::dotenv::load_file_fill_missing` | `from_process` / `from_pairs` 已有键优先（fill-missing）；缺失文件忽略（同旧行为）；`RICHER_ENGINE_TEST_MODE`/`SUPABASE_*`/`ANKR_*` 锁保持 |
| collector | `collector/src/adapters.rs:368-383` `load_dotenv_file` → `load_file_fill_missing`；`env_with_dotenv` 先 `std::env::vars()` 再填文件 | 由旧 `env.vars.insert`（文件覆盖进程 env）改为 fill-missing；JS 侧 `main.js:8` / `src/run-engine.js:8` / `scripts/backfill-token-creates.cjs:18` 均 `dotenv.config()` 默认 `override=false`（进程 env 优先）→ 现与 JS 一致；Rust 生产调用方仅 `bin/backfill_token_creates.rs` 的 `env_with_dotenv()`，无依赖旧 override 的调用 |
| web | `config.rs:90-102` `parse_dotenv` → `richer_core::dotenv::parse`；`load_env_file_into` 保持 `set_if_absent`；`from_process_env_and_file` 先进程 env 后文件 | `parse_dotenv` 返回类型 `Vec<(String,String)>` 不变、重复键首插位后值、`__proto__` 忽略；env loader 本来即 fill-missing；`w1_unit` 23/23 |
| cli | `gmgn_wallet_profiles.rs:737-771` `read_dotenv_key` → `parse_to_map`；`resolve_dotenv_key_with` 先检查进程 env，缺席才调 root 闭包 | 重复键后写覆盖、`#` 截断、export/colon/多行/BOM/CRLF；已有空字符串进程 env 仍优先；文件惰性读取（闭包仅在进程 env 缺席时求值）；`dotenv_cli` 3/3 |

残留 naive 解析器检查：`rust/crates/*/src` 中已无 `split_once('=')` / `trim_matches('"')` / `trim_matches('\'')` / `strip_prefix("export"` 等手写 dotenv 解析；所有 `.env` 读取路径均引用 `richer_core::dotenv`。

### 2.4 N2 / N3：`GateServicesFactory::create` 桥接与 flags 同源

**N2**：`m5_prod_adapters.rs:1363-1431` 新增 `prod_gate_services_factory_create_forwards_jsval_modules_n2`，断言：
- `modules = {cheatCheck:"v2",actFrontGate:"v2",buyPointCheck:"v2",factorCheck:"v2",ignoredUndefined:Undefined}` → `evaluate_act_front("")` 返回 `invalid_token`（非 `disabled`）、`evaluate_factor_pre_buy("")` 返回 `error/invalid_token`、dry-run 零请求；
- `modules=None` → `disabled` / `factor_check_disabled`；
- `modules` 含 `factorCheck: Undefined` → actFront 仍 `invalid_token`（开启），FP 为 `disabled/factor_check_disabled`（Undefined 属性被 `jsval_to_json` 省略）。
- 独立 tamper 见 §3 #7a/#7b，均使该测试 FAILED。

**N3**：`lifecycle.rs:1126-1134`：
```rust
let modules_json = self.strategy_definition.as_ref().map(|d| jsval_to_json(&d.prop("modules")));
let gate_module_flags = GateModuleFlags::from_pack_modules(modules_json.as_ref());
self.act_front_gate_enabled = gate_module_flags.act_front_gate;
self.factor_gate_enabled = gate_module_flags.factor_check;
```
- 与 `ProdGateServicesFactory::build_analysis`（`gate.rs:163`）及 `GateModuleFlags::from_pack_modules`（`gate.rs:41-54`）同一推导；
- 对照 JS `FourMemeWssTradingEngine.js:431,436`：`_packMod = modules?.[m] != null`（键在场且非 null/undefined）、`_packFactor = modules?.[m] === 'v2'`；Rust `present = !is_null()`（Undefined 属性由 JSON 桥省略、顶层 None/Null 均缺席）、`is_v2 = as_str()==Some("v2")`；
- 独立 Node flags oracle（按 JS 同款表达式）193 组（undefined/null/{}/array/string/number/bool、单键组合、16 种在场掩码×7 值、逐键混合、额外键）→ Rust `GateModuleFlags` 6 字段逐项 **0 差异**；
- 防漂移测试：`m5_orchestration_lifecycle.rs:495-519` 断言 engine flags 等于 `GateModuleFlags::from_pack_modules(modules)`；纯条件包无 modules 时两 flag 均 false。tamper #6a/#6b/#8 均被捕获。

### 2.5 静态扫描 / 依赖

- `git diff HEAD^1 HEAD` 新增生产 Rust 行 + 新文件 `dotenv.rs` 扫描 `unwrap(` / `expect(` / `panic!` / `unsafe` / `SystemTime` / `todo!` / `unimplemented!` / `unreachable!` → **0 命中**（`SystemTime` 仅出现在测试临时文件名）。
- `Cargo.toml` / `Cargo.lock` / 各 crate `Cargo.toml` 无改动；所有构建与测试 `--offline` 通过。

## 3. tamper 反证（逐项破坏 → 跑测 → `git checkout -- <file>` 恢复）

| # | tamper | 捕获结果 |
|---|---|---|
| 1 | `dotenv.rs` 未引号值允许 `#`（关闭行内 `#` 截断） | `dotenv_parity` 3 failed（`b1_*`/`b2_*`/fixture）；独立探针：真实 `ENCRYPTION_KEY` 变 27 字符 `sha_equal=false`、fuzz/populate 失败 |
| 2 | `dotenv.rs` 关闭 `export ` 前缀分支 | `dotenv_parity` 2 failed；独立探针 fuzz 20 mismatch、populate 1 mismatch |
| 3 | `dotenv.rs` 关闭 `: ` 分隔分支 | `dotenv_parity` 2 failed；独立探针 fuzz 186 mismatch、populate 1 mismatch |
| 4 | `dotenv.rs` `populate_fill_missing` 改 `entry.or_insert` 为 `insert`（fill-missing→override） | `dotenv_parity` 2 failed；`m5_prod_adapters` 2 failed；`collector dotenv_units` 1 failed；独立探针 populate 4 mismatch（web/cli 走各自 fill-missing/进程优先实现，见 #9） |
| 5a | `dotenv.rs` 引号体禁止 `\n`（破坏多行引号值） | `dotenv_parity` 2 failed；独立探针 fuzz 23 mismatch |
| 5b | `dotenv.rs` 关闭 `\r` 归一化 | `dotenv_parity` 9/9 通过（自带 fixture 无引号内 CR 用例，见 N-a）；**独立探针 fuzz 2 mismatch 捕获** |
| 6a | `gate.rs` `from_pack_modules.factor_check` 强制 `false` | `m5_prod_adapters` 2 failed（含 flags 测试 + N2 测试）；`m5_orchestration_lifecycle` 1 failed（防漂移）；独立 flags 探针 80 mismatch |
| 6b | `gate.rs` `from_pack_modules.act_front_gate` 取反 | `m5_prod_adapters` 1 failed；`m5_orchestration_lifecycle` 1 failed |
| 7a | `lifecycle.rs` Undefined 映射为 `"v2"` 且不跳过 Object 中 Undefined（桥接泄漏） | `m5_prod_adapters` 的 N2 测试 FAILED |
| 7b | `gate.rs` `create()` 丢弃 `modules`（恒 `None`） | `m5_prod_adapters` 的 N2 测试 FAILED |
| 7c | `lifecycle.rs` 仅移除对象 Undefined 跳过（Undefined→`Null`） | N2 测试仍通过（flags 语义 null≡缺席，见 N-c） |
| 8 | `lifecycle.rs` `self.factor_gate_enabled = false`（脱离 `GateModuleFlags` 漂移） | `m5_orchestration_lifecycle` 防漂移断言 FAILED（left false / right true） |
| 9a | `web/config.rs` `set_if_absent` 恒插入（web 文件覆盖进程 env） | `w1_unit` 1 failed |
| 9b | `cli/gmgn_wallet_profiles.rs` 跳过进程 env 优先判断 | `dotenv_cli` 1 failed |

全部恢复后重新执行受影响 crate 全量测试（§1）：**125 suites / 1085 passed / 0 failed**。临时探针文件已删除，`config/strategy-packs` 临时副本已删除，worktree 仅保留本报告改动。

---

## 4. 发现

### 阻断级（B）
无。

### 原报告项闭合状态
- **B1（闭合）**：真实 `config/.env` 30 键 Node/Rust 长度+sha256 全一致；`ENCRYPTION_KEY` 26 字符、末尾 `#` 已截断；无空格 `#` 形态亦截断。
- **B2（闭合）**：独立 17,683 parse + 11 populate 用例 0 差异；原 11 项边界全部覆盖；自带 646 向量可确定复现且与已提交一致。
- **N1（闭合）**：CLI `read_dotenv_key` / `resolve_gmgn_api_key` 统一共享解析器，重复键后写覆盖 + 进程 env 优先（含空字符串）+ 惰性读文件。
- **N2（闭合）**：`create()` JsVal→JSON 桥接可观察测试有断言；`Undefined` 非空泄漏与 modules 丢失 tamper 均失败。
- **N3（闭合）**：lifecycle flags 与 `ProdGateServicesFactory` 同源 `GateModuleFlags::from_pack_modules`；独立 193 组 flags oracle 0 差异；漂移/损坏 tamper 均失败。
- 原 N4（`ProductionPortsFactory::build` 非 dry-run 离线边界 `WSS_TRANSPORT_UNAVAILABLE`）：未在本 commit 变更，仍属离线工作区边界，不在本轮 dotenv/Gate flags 复验范围。

### 非阻断观察（新 N，均不影响本轮 PASS）
- **N-a（自带 fixture 覆盖缺口）**：`dotenv_vectors.json` / `dotenv_parity.rs` 无用例包含**引号内 CR/CRLF**（如 `MULTI="a\r\nb"`）。tamper #5b 关闭 `\r` 归一化后既有 `dotenv_parity` 9/9 仍绿，仅独立 fuzz 捕获 2 mismatch。生产实现正确（独立定向用例 `B="a\r\nb"` 与 fuzz 均通过），建议后续在 `gen-dotenv-vectors.cjs` 增补引号内 CR/CRLF 向量以锁死回归。
- **N-b（JS 整数键枚举序声明不准确）**：`dotenv.rs` 文档写「key keeps its first insertion position」本身对 Vec 为真，但 `dotenv_parity.rs:138` 注释写「JS object order」不准确——JS 对象枚举把整数索引键按升序排在前面：`dotenv.parse("9=nine\n2=two\na=1\n1=one\n")` 的 `Object.keys` 为 `["1","2","9","a"]`，而 Rust `parse()` Vec 为 `[("9","nine"),("2","two"),("a","1"),("1","one")]`；`parse_to_map` 为 map 语义不受影响，现有四路径消费者均按 map 读取，无功能影响。建议订正注释或明确该差异。
- **N-c（N2 测试对 `Undefined`→`Null` 不区分）**：`jsval_to_json` 正常会跳过对象内 `Undefined` 属性；tamper #7c 仅去掉跳过（`Undefined` 落为 `Null`）时 N2 测试仍通过，因为 gate flags 对 `null` 与缺席等价。非空泄漏（#7a）与丢 modules（#7b）均已捕获，对 flags 无影响；若需锁 `JSON.stringify` 式「省略而非 null」契约，可另加 `jsval_to_json` 直接断言。
- **N-d（非 UTF-8 `.env` 文件字节，低风险）**：Node `dotenv.parse(Buffer)` 经 UTF-8 解码会把非法字节替换为 U+FFFD（实测 `A="\xff"` → `"�"`）；Rust `read_to_string` 对非法 UTF-8 返回错误（engine/collector 忽略该错误=不载入，web 返回错误，cli 返回 None）。真实 `config/.env` 为合法 UTF-8 且本批未引入该差异（旧 `read_to_string` 相同）；低风险，记录为边界差异。

---

## 5. 结论

**PASS**（commit `dea8fc6f2`，合并作者提交 `7920b92c8`）。

- B1/B2 阻断项已闭合：真实 `config/.env` 30 键逐字节一致（`ENCRYPTION_KEY` 26 字符、hash 一致），独立 17,683 组 fuzz + 11 组 populate 0 差异，生成器锁定 16.6.1 且确定性复现。
- N1 已闭合：CLI 删除独立解析器，复用共享实现。
- N2/N3 已闭合：`GateServicesFactory::create` 桥接测试可观察且能捕获 tamper；lifecycle flags 与生产 factory 同源 `GateModuleFlags::from_pack_modules`，独立 193 组 JS oracle 0 差异，防漂移断言有效。
- 指定 9 个套件 133 passed / 0 failed；受影响 5 crate 全量 125 targets / 1085 passed / 0 failed / 1 ignored（既有）；14 组 tamper 中 13 组被捕获（其中 CR 归一化仅独立 fuzz 捕获，记 N-a；1 组 Undefined→Null 语义等价见 N-c）；静态扫描与离线构建通过。
- 新增 4 项非阻断观察（N-a~N-d），不构成本轮阻断。

**范围限定**：本结论仅覆盖 dotenv@16.6.1 parity 修复与 Gate flags 同源/桥接测试；真实 WSS、链上签名、182 服务器、实盘等不在本轮复验范围。
