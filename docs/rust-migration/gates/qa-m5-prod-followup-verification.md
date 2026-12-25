# QA 独立验证报告：M5 production adapter 小收口（动态 GateServicesFactory + dotenv 重复键）

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：commit `db2d5acc0`（`fix(m5-prod): dynamic GateServices from resolved pack modules + dotenv duplicate-key parity`；已合入 main `4f6f93e5f` / 当前 main HEAD `5f1b7b868`；`git merge-base --is-ancestor db2d5acc0 5f1b7b868` 成立；后续提交未再改本批文件）
- 仓库/快照：`/Users/nobody1/Codes/richer-js` main HEAD `5f1b7b868` → 隔离 worktree `/private/tmp/qa-m5-followup`（detached at `5f1b7b868`）；未改 main、未 push、未联网、未连 DB
- JS 语义基线：同快照 `src/`（`FourMemeWssTradingEngine.js` / `BacktestEngine.js` / `AbstractTradingEngine.js` / `module-registry.js` / `CryptoUtils.js`）；dotenv 语义用真实 Node `dotenv` **16.6.1** 独立验证（本机 `node_modules` 未安装，使用 npm 缓存中同版本 `16.6.1`，与 `package-lock.json` 的 `node_modules/dotenv` 版本一致；版本号已输出核对）
- 方法：目标套件实跑 + 自写独立 Rust/Node 探针（临时测试文件在验证后删除，未进仓库；Node fixture/预期在 `/private/tmp/qa-m5-probe/`，不入仓库）+ 6 项 tamper 反证（临时破坏实现后恢复）

## 结论摘要

**总体判定：FAIL** —— 动态 `GateServicesFactory` 与 dotenv 重复键/进程 env 优先级实现正确、测试与探针证据充分；但 dotenv 解析器整体语义仍与 Node `dotenv` 16.6.1 不一致，且**真实 `config/.env` 的 `ENCRYPTION_KEY` 已触发该差异**（Node 解析 26 字符、Rust 解析 27 字符含尾部 `#`），会导致 Rust 与 JS 使用不同加密密钥（钱包解密/加密相关路径），构成本批 dotenv 收口的阻断级（B1）生产 parity 缺陷；另有通用解析边界差异 11 项（B2）。

| 检查项 | 结果 | 摘要 |
|---|---|---|
| 2a 动态 `GateServicesFactory`（flags 推导/装配/启停组合/错误路径/零 I/O） | PASS | 164 个 modules 组合逐键与 JS `_packMod`/`_packFactor` oracle 一致（flags + service 实际字段）；纯包/全 v2 包/部分门模块包在 lifecycle 层的分派正确；配置透传与错误传播与 JS 一致；dry-run 零 I/O、non-dry-run 构造期 1 次 roster GET 后缓存与 JS 一致 |
| 2b dotenv 重复键与进程 env 优先级 | PASS | 文件内同键后写覆盖前写（`DUP=second`）与进程 env 优先（`PROC_DUP=proc_wins`）均与 Node dotenv 16.6.1 `parse()`/`config()` 一致；`from_process` 实测一致 |
| 2b dotenv 整体解析器与 Node dotenv 16.6.1 parity | **FAIL（B1/B2）** | 29 个 fixture 键中 20 键一致、9 键差异 + 1 个额外键 + BOM 差异，共 11 项边界差异（B2）；真实 `config/.env` 30 键中 `ENCRYPTION_KEY` 长度不一致（Rust 27 / Node 26，B1） |
| 2c 指定测试套件 | PASS | `m5_prod_adapters` 27 passed / 0 failed；`m5_engine_cli` 19 passed / 0 failed；另跑 `m5_orchestration_lifecycle` 16 passed / 0 failed（含本 commit 新增动态 factory 测试） |
| 2d 独立探针（flags 矩阵 / dotenv / lifecycle / I/O） | PASS（flags/lifecycle/I/O）；dotenv 差异已列 B1/B2 | 9 个探针中 7 个通过；2 个 dotenv 全量 parity 探针按预期失败并打印差异清单（见 §2） |
| 2e tamper 反证 | PASS | 6 项 tamper（flags 全假、lifecycle 传 None modules、dotenv 改回首写、engine 不注入 factory、dry-run 忽略 DB seam、`create()` 丢 modules）均被测试/探针捕获失败，恢复后全绿 |
| 发现 | B1、B2 + N1–N4 | 见 §3 |

---

## 1. 环境、提交与测试证据

```text
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m5-followup 5f1b7b868
HEAD = 5f1b7b868c17552db2addce454364bb20bc21e99
git merge-base --is-ancestor db2d5acc0 5f1b7b868  => true
git log --oneline db2d5acc0..5f1b7b868 -- <本批 8 个文件> => 空（后续未改）
```

`db2d5acc0` 改动 10 文件（+290/−27）：
- 生产代码：`rust/crates/richer-cli/src/engine.rs`、`rust/crates/richer-engine/src/abstract/gate_orchestrator.rs`、`.../abstract/lifecycle.rs`、`.../abstract/live/adapters/prod/{gate.rs,mod.rs,system.rs,curl_http.rs}`
- 测试：`rust/crates/richer-cli/tests/m5_engine_cli.rs`、`rust/crates/richer-engine/tests/m5_{prod_adapters,orchestration_lifecycle}.rs`

指定套件实跑（快照内、零真实 DB/网络）：

```text
source "$HOME/.cargo/env"
cargo test --manifest-path /private/tmp/qa-m5-followup/rust/Cargo.toml -p richer-engine --test m5_prod_adapters
  test result: ok. 27 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 4.16s
cargo test --manifest-path /private/tmp/qa-m5-followup/rust/Cargo.toml -p richer-cli --test m5_engine_cli
  test result: ok. 19 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.02s
cargo test --manifest-path /private/tmp/qa-m5-followup/rust/Cargo.toml -p richer-engine --test m5_orchestration_lifecycle
  test result: ok. 16 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s
```

（`m5_orchestration_lifecycle` 为本 commit 改动的第三个测试文件，额外回归；其中 `dynamic_gate_services_factory_receives_resolved_pack_modules` 通过。）

## 2. 检查明细与独立证据

### 2a. 动态 `GateServicesFactory` 与 pack modules → gate flags

**JS 生产装配语义（源码核对）**：
- `src/trading-engine/implementations/FourMemeWssTradingEngine.js:431-436`：
  - `_packMod = (m) => this._strategyDefinition?.modules?.[m] != null`（键在场且非 null/undefined = 启用）；
  - `_packFactor = (m) => this._strategyDefinition?.modules?.[m] === FACTOR_GENERATION_KEY`；`src/market-analysis/module-registry.js` 中 `FACTOR_GENERATION_KEY = 'v2'`。
- 同文件 `:446-460`：`CheatCheckService({..._cheatCfg, enabled: _packMod('cheatCheck')})` + `factorMode: _packFactor('cheatCheck')`；`_actFrontGateEnabled = _packMod('actFrontGate')`。
- 同文件 `:483-506`：`BuyPointCheckService({..._bpCfg, enabled: _packMod('buyPointCheck'), factorCheck: {...(_bpCfg.factorCheck||{}), enabled: _packMod('factorCheck')}})` + `factorMode: _packFactor('buyPointCheck')`；TPA 读 `this._experiment?.config?.tpaGate || {}`（`:805`）；统一门层 `_gateLayerUnified` 条件为三模块全因子代 ∧ 两门 enabled ∧ `factorEnabled`。
- `BacktestEngine.js:798-829` 同构表达式（回测侧仅作对照）。

**Rust 实现核对**：
- `rust/crates/richer-engine/src/abstract/live/adapters/prod/gate.rs:41-54`：`present(k) = get(k).map(|v| !v.is_null()).unwrap_or(false)`、`is_v2(k) = == Some("v2")`，逐键对应 JS `!= null` / `=== 'v2'`。`cheat_check`/`act_front_gate`/`buy_point_check`/`factor_check` = present；`cheat_factor_mode`/`buy_point_factor_mode` = is_v2。
- `gate.rs:79-139`：`cheat_cfg` 来自 `ws_merged.cheatCheck` 并覆盖 `enabled=flag`、`factor_mode` 传 `flags.cheat_factor_mode`；`bp_cfg` 来自 `ws_merged.buyPointCheck`、`factorCheck` 嵌套覆盖 `enabled=flags.factor_check`、`factor_mode` 传 `flags.buy_point_factor_mode`；TPA 来自 `experiment_config.tpaGate`（`experiment_config` 为 `Experiment::from_database_format` 的 `config` 对象）。`section_object` 对缺段/非对象回落 `{}` 与 JS `|| {}` 一致；TPA 对 null/falsy 由 `merge_config_val` 回落默认（JS `|| {}` 一致）。
- `lifecycle.rs:1118-1126`：`resolve_strategy_pack_with_gate0` 保留 pack 原始 `definition`（`strategy_pack.rs:889,927`），`strategy_definition` = 原始 definition；`unified_gate_layer` = Unified 模式；`act_front_gate_enabled`/`factor_gate_enabled` 由同一 `modules` 判 `!= Undefined && != Null`（与 `_packMod` 同语义）。
- `lifecycle.rs:1164-1204`：`initialize_data_sources`（其中 `:1246` 计算 `ws_merged`）之后、`install_gate_pull_ticks` 之前调用 `build_dynamic_gate_services()`：仅当 `ports.gate_services` 为 None 且注入了 factory 时 `take()` 一次；`strategy_definition.modules` 为 Undefined/Null/缺段时传 `None`，否则原样传 `JsVal`；传入 `ws_merged` 与 `experiment_config`。
- `gate.rs:147-184`：`ProdGateServicesFactory::build_analysis` 用 `from_pack_modules(modules)` + dry-run 选择 `None`（NoopDb）或 `AnalysisDbAdapter`；`create` 用 `jsval_to_json` 转 `modules`（跳过 `Undefined` 属性，与 JS `!= null` 行为一致）。
- `engine.rs:852-857,954-957`：`ProductionPortsFactory::build` 不再在 build 期构造 gate services / 取 pack；仅注入 `ProdGateServicesFactory { store, dry_run }`，dry-run build 零 I/O。

**独立探针结果（Node oracle 164 例 + Rust 实现对比）**：
- Node oracle（`/private/tmp/qa-m5-probe/flags_oracle.cjs`）按 JS 源码同款表达式对 164 组 modules 生成期望（覆盖：缺失/null/空对象/数组/字符串、单键 v1/v2、null/false/true/0/数字、全键、全部 16 种在场组合、5^3 值矩阵）。
- Rust 探针 `probe_flags_matrix_matches_js_oracle`：**164/164** 组合的 6 个 flag 逐键一致，且对每组用 `ProdGateServicesFactory::build_analysis` 构造后校验 `cheat.enabled/factor_mode`、`buy_point.enabled/factor_mode/factor_enabled` 与 oracle 期望完全一致；dry-run 构造请求数 0。
- `probe_factory_config_passthrough_and_error_paths`：ws 段 ops 透传（`timeoutMs=3333`、`gate.awaitMs=2222`、`participantProfile.enabled`、`memSource.auditShadow=false`、`persist`）保持；modules 覆盖 ws `enabled` 双向正确；ws `enabled=true` 但 modules 缺席 → 服务 disabled；`activityExemptLevels` 非数组 / `tpaGate.gmgnFilter.exemptPct=150` 错误路径与 JS 构造期 throw 同向 fail-fast；`create()` 透传 modules 已用可观察行为（`evaluate_act_front`、`evaluate_factor_pre_buy` 的 `disabled` vs 非 `disabled`）验证。
- `probe_lifecycle_pure_pack_passes_no_modules_to_factory`：纯条件包（无 modules）factory 收到 `None`，服务仍被创建且 factory 被消费。
- `probe_lifecycle_partial_gate_modules_rejected_before_factory`：仅含 `cheatCheck: "v2"` 的包被 pre-existing Gate0 拒绝（缺 `actFrontGate`/`buyPointCheck`/`factorCheck`），factory 不被调用。说明：M5 Gate0 只放行「三门全 v2 + factorCheck 在场」或「全无」；JS 侧混代包（如 v1/v2 逐门消融）在 Rust 当前 Gate0 即拒启属既有迁移范围（`richer-strategy/src/strategy/gate0.rs:5-12,42-71` + `strategy_pack.rs:670-710`），非本 commit 引入；在 Gate0 允许集合内 flags 与 JS 等价。
- `probe_lifecycle_prod_factory_dry_run_builds_dynamic_services_zero_io`：World + 真实 `ProdGateServicesFactory{dry_run:true}` 初始化成功，`gate_services` 被建、`gate_services_factory` 被消费、传输请求数 0。
- `probe_dry_run_vs_non_dry_run_io`：dry-run 构造 + `load_arb_bot_wallets` 零请求且返回空集（NoopDb fail-open）；non-dry-run 构造即 1 次 `gmgn_wallet_profiles?select=address%2Ctags` GET（对齐 JS `_loadArbBotWallets` 构造期预加载）、后续缓存零请求；non-dry-run DB 500 时 fail-open 空集不 panic。

### 2b. dotenv 重复键与解析器语义

**JS 语义（独立真实 `dotenv` 16.6.1）**：
- `parse()`：同文件重复键后写覆盖前写（普通对象赋值）；`config()`/`populate()` 默认 `override=false`，已有 `process.env` 优先。
- 解析正则（16.6.1 `lib/main.js`）支持：`export ` 前缀、`=` 或 `: ` 分隔、引号值、行内/尾部 `#` 注释（未引号值在首个 `#` 截断；引号值后 `#` 忽略）、多行引号值、CRLF、UTF-8 BOM（`parse` 前剥除）。

**Rust 当前实现（`system.rs:158-183`）**：逐行 `trim` → 跳过空/`#` 行 → `split_once('=')` → `val.trim().trim_matches('"').trim_matches('\'')` → 写入局部 map（后写覆盖）→ 逐个 `self.vars.entry(k).or_insert(v)`。

**验证结果**：
1. 重复键 + 进程 env 优先级：**PASS**。`expected.main.populate`（真实 dotenv `config()` 子进程实测）：`PROC_DUP=proc_wins`、`DUP=proc_dup_env`、`ONLY_IN_FILE=second_wins`、`ONLY_PROC=proc_only`；Rust `from_pairs` 与 `from_process` 实测全部一致（含文件内重复键后写生效、进程 env 不覆盖）。因此本次 commit 针对「重复键后写」的修正是正确且必要的。
2. 解析器全量 parity：**FAIL**。独立 fixture（`/private/tmp/qa-m5-probe/fixture.env`）29 键中仅 20 键一致，11 项差异（B2），另 BOM fixture 首键带 U+FEFF 差异；真实 `config/.env` 30 键中 `ENCRYPTION_KEY` 长度不一致（B1）。详见 §3。

### 2c/2d 探针命令记录（临时文件，未入仓库）

```text
node /private/tmp/qa-m5-probe/oracle.cjs                       # 真实 dotenv 16.6.1 parse/populate 期望（版本 16.6.1）
node /private/tmp/qa-m5-probe/flags_oracle.cjs                 # 164 例 JS flags oracle
node /private/tmp/qa-m5-probe/dotenv_oracle.cjs                # fixture + 真实 dotenv 期望 JSON
node /private/tmp/qa-m5-probe/env-shape.cjs                    # 真实 config/.env 结构统计（不打印值）
node /private/tmp/qa-m5-probe/real_env_lengths.cjs             # 真实 config/.env 各键长度（仅长度，无值）
cargo test --manifest-path rust/Cargo.toml -p richer-engine --test qa_m5_followup_probe -- --nocapture
  => 7 passed / 2 failed（2 个失败即 B1/B2 差异断言）
```

真实 config/.env 结构统计（只读、无值输出）：67 行（17 空行 / 20 注释）、无 export 前缀、无 `: ` 分隔、无未引号行内注释（带空格前导）、无引号后注释、无多行引号、无 CRLF、无 BOM、无重复键、无 `=` 两侧空格；有 1 个值内含 `=`（`A_MULTI` 类，双方均取首 `=` 一致），以及 1 个未引号值含 `#`（**`ENCRYPTION_KEY`，末尾 `#`**）。

### 2e. tamper 反证（临时破坏 → 跑测 → `git checkout` 恢复）

| # | tamper | 捕获测试 / 结果 |
|---|---|---|
| 1 | `gate.rs` `from_pack_modules` 的 `get` 恒返回 `None`（flags 全假） | 既有 `m5_prod_adapters::production_gate_services_construct_from_config_and_pack_flags` FAILED（`assertion failed: flags.cheat_check && flags.cheat_factor_mode`）；探针 `probe_flags_matrix_matches_js_oracle` FAILED（350 处 mismatch） |
| 2 | `lifecycle.rs` `build_dynamic_gate_services` 恒传 `None` modules | 既有 `m5_orchestration_lifecycle::dynamic_gate_services_factory_receives_resolved_pack_modules` FAILED（`left: Null right: "v2"`） |
| 3 | `system.rs` 文件内重复键改回先写者胜（`parsed.entry(...).or_insert(...)`） | 既有 `m5_prod_adapters::dotenv_file_never_overrides_process_env_b2` FAILED（`left: Some("from_file") right: Some("second_wins")`）；探针 `probe_dotenv_core_parity_and_priority` FAILED |
| 4 | `engine.rs` 删除 `ports.gate_services_factory = Some(...)` 注入 | 既有 `m5_engine_cli::production_ports_factory_dry_run_builds_and_real_run_fails_loud` FAILED（`assertion failed: ports.gate_services_factory.is_some()`） |
| 5 | `gate.rs` `build_analysis` dry-run 分支忽略 `dry_run`，恒接 `AnalysisDbAdapter` | 既有 `m5_prod_adapters::prod_gate_services_factory_maps_pack_modules_flags_and_zero_build_io` FAILED（`dry-run gate construction must not touch DB`） |
| 6 | `gate.rs` `create()` 丢弃 `modules`（传 `None`） | 既有套件不受影响；探针 `probe_factory_config_passthrough_and_error_paths` FAILED（`left: String("disabled") right: String("disabled")`，断言信息 `create() must forward pack modules`） |

每次 tamper 后均已 `git checkout -- <file>` 恢复；恢复后三套件与探针 flags/lifecycle/I/O 项复跑通过。

---

## 3. 发现

### B1（阻断）：dotenv 未引号值中的 `#` 未按 Node dotenv 截断，真实 `config/.env` 的 `ENCRYPTION_KEY` 已不一致

- 证据（真实 `config/.env`，只输出长度/布尔，不输出密钥内容）：
  - Node `dotenv` 16.6.1 `parse()`：`ENCRYPTION_KEY` 长度 **26**，`endsWith('#') = false`。
  - Rust `StdEnvConfig::with_dotenv_file("config/.env")`：同一键长度 **27**，`endsWith('#') = true`。
  - 真实文件结构扫描：该行未加引号，原始值末尾字符为 `#`；30 个键中唯一差异即此键。
- 根因：`rust/crates/richer-engine/src/abstract/live/adapters/prod/system.rs:166-173` 只做 `split_once('=')` + `trim`/`trim_matches`，不按 dotenv 语义剥离未引号值的 `#...` 注释（Node 正则未引号分支为 `[^#\r\n]+` + `(?:#.*)?`）。
- 影响：Rust `CryptoUtils::from_env`（`rust/crates/richer-cli/src/engine.rs:963`）经 `rust/crates/richer-engine/src/support/crypto.rs:43` 读 `ENCRYPTION_KEY`；JS `CryptoUtils`（`src/utils/CryptoUtils.js:13`）读的是 `dotenv.config()` 注入后的 `process.env.ENCRYPTION_KEY`（26 字符）。同一 `config/.env` 下 Rust 与 JS 使用不同密钥，钱包私钥解密（及 `executors.rs:102` 同键消费）会与 JS 不一致/解密失败；本 commit 只修了重复键覆盖序，未覆盖该实际触发路径。
- 复现（不打印值）：
  ```bash
  # 用真实 dotenv 16.6.1（package-lock 锁定版本；git 仓库内任意 16.6.1 安装均可）
  node -e '
    const fs=require("fs"), dotenv=require("dotenv");
    const txt=fs.readFileSync("config/.env","utf8");
    const v=dotenv.parse(txt).ENCRYPTION_KEY;
    console.log("node dotenv len=",v.length,"endsHash=",v.endsWith("#"));
  '
  # Rust 侧同文件经 StdEnvConfig::from_pairs(&[]).with_dotenv_file("config/.env")
  # get_env("ENCRYPTION_KEY") 的长度为 27 且 ends_with('#')
  ```
- 修复方向（仅建议，未改代码）：按 Node dotenv 16.6.1 `parse` 语义实现解析器（至少未引号值在首个 `#` 截断、支持 `export ` 前缀、引号后注释、`trim_matches` 改为成对引号处理）；若短期不改代码，`config/.env` 中该值加引号可让两端一致，但根本防线仍是解析器 parity。修复后须同时复核真实 `config/.env` 全键长度与值（脱敏）一致。

### B2（阻断 parity）：dotenv 解析器边界语义与 Node dotenv 16.6.1 存在多处不一致（11 项）

独立 fixture 对比（`dotenv.parse` vs Rust `StdEnvConfig::with_dotenv_file`；fixture 值为合成假值）：

| 用例 | Node dotenv 16.6.1 | Rust 当前 | 说明 |
|---|---|---|---|
| `INLINE_COMMENT=abc # trailing comment` | `"abc"` | `"abc # trailing comment"` | 未处理行内注释 |
| `HASH_NO_SPACE=abc#def` | `"abc"` | `"abc#def"` | 未引号值任何 `#` 截断（含无空格） |
| `COMMENT_ONLY_EMPTY= #comment` | `""` | `"#comment"` | 同上 |
| `HASH_LEADING=#comment` | `""` | `"#comment"` | 同上 |
| `QUOTED_TRAILING="hello" # tail` | `"hello"` | `"hello\" # tail"`（未识别闭合引号+注释，`trim_matches` 未剥开） | 引号后行内注释 |
| `EXPORT_KEY`（`export EXPORT_KEY=from_export`） | 键 `EXPORT_KEY`=`"from_export"` | 键 `export EXPORT_KEY`（带 `export ` 前缀，原键缺失） | 未支持 `export ` 前缀 |
| `COLON_SEP: colon_value` | `"colon_value"` | 缺失（行被跳过） | 未支持 `: ` 分隔（dotenv 16 支持） |
| `UNCLOSED="unclosed` | `"\"unclosed"` | `"unclosed"`（吞掉未闭合引号） | 未闭合引号处理 |
| `MULTI="line1\nline2"`（跨行引号） | `"line1\nline2"` | `"line1"`（第二行丢失） | 不支持多行引号值 |
| BOM fixture `\uFEFFBOM_FIRST=bom_value` | 键 `BOM_FIRST`=`"bom_value"` | 键带 U+FEFF 前缀（原键缺失） | 未剥 UTF-8 BOM |
| 其他已一致核心项 | 20/29 键一致：重复键 last-wins、引号值、空值、`= `多等号 `a=b=c`、CRLF、前后空白、`QUOTE_MIXED`、`ESC_QUOTE` 等 | 一致 | — |

- 影响：当前真实 `config/.env` 仅命中 B1 的 `#` 一项；但未来配置使用 `export `、行内注释、`:` 分隔、多行引号或 BOM 时会静默解析成不同值/不同键名，属于同一 dotenv 载入链的 parity 风险。
- 复现：上述 fixture 可由任意 Node + dotenv 16.6.1 `dotenv.parse()` 与 Rust `StdEnvConfig::with_dotenv_file` 对拍（本报告探针 `probe_dotenv_full_parity_vs_js_oracle_reports_divergences` 打印全部 11 项差异）。
- 与 Node `dotenv` 版本说明：本机使用 npm 缓存中 `16.6.1`（与 `package-lock.json` 锁定版本一致）；`package.json` 声明 `^16.6.1`，若未来升级 dotenv 主版本需重新对拍。

### 非阻断观察（N）

- **N1**：`rust/crates/richer-cli/src/gmgn_wallet_profiles.rs:733-758` 另有一份 `read_dotenv_key`（仅用于 `GMGN_API_KEY`）：仍为先写者胜、且引号/`export` 处理规则与 `StdEnvConfig` 不同。本 commit 未触及；建议后续统一走 `StdEnvConfig`/同一解析器，避免两套 dotenv 语义。
- **N2**：提交套件覆盖了 `build_analysis` 的 flags 映射与 lifecycle 传参，但未对 `GateServicesFactory::create` 的 `JsVal → JSON modules` 桥接做可观察行为断言（tamper 6 中既有套件未失败，仅独立探针捕获）。建议补一条（如本报告探针的 `evaluate_act_front`/`evaluate_factor_pre_buy` `disabled` 断言）。
- **N3**：`GateModuleFlags.act_front_gate` 被计算/测试但 `build_production_gate_services_with_db` 未消费；引擎实际使用 `AbstractEngine.act_front_gate_enabled`（`lifecycle.rs:1121-1125` 独立推导）。当前两处语义一致（均等价 JS `_packMod`），但存在双份推导漂移风险，建议收口到单一来源。`factor_gate_enabled` 字段同样未见消费点（既有）。
- **N4**：`ProductionPortsFactory::build` 在非 dry-run 时先返回 `WSS_TRANSPORT_UNAVAILABLE`（`engine.rs:852-856`），因此 `ProdGateServicesFactory { dry_run: false }` 的生产 DB 路径当前只能由单元测试直接覆盖；这是 commit 说明中已声明的离线工作区边界（待真实 collector transport 落地后接线），非本 commit 回归。

## 4. 结论

**FAIL**（commit `db2d5acc0`，main `5f1b7b868`）。

- 动态 `GateServicesFactory`：实现正确，与 JS `_packMod`/`_packFactor` 语义逐键一致（164/164 组合 + 服务字段 + 配置透传 + 失败路径 + 零 I/O），测试与 tamper 证据充分；B 级无问题。
- dotenv：重复键后写覆盖 + 进程 env 优先修复正确；但解析器语义未与 Node dotenv 16.6.1 对齐，且真实 `config/.env` 的 `ENCRYPTION_KEY`（末尾 `#`）已产生 26 vs 27 字符差异（B1），另有 11 项边界差异（B2）。B1 会使 Rust 生产启动读取到与 JS 不同的加密密钥，须修复并回归后再判 PASS。
- 未修改任何生产代码；临时探针文件已删除，仅本报告进入隔离分支 `qa/m5-prod-followup`（基于 `5f1b7b868`），未 push。
