# QA 独立验证报告：M5-T9 engine fixture harness / JS oracle 录制器 / 覆盖率门 + 3 个 JS 测试债修复

- 验证对象（main）：`4135c0c922934fa8e2cc83939d4aa30153f70348`（实现 `6a92c8b8814c1bdcf7a9545a78b0aa6fd0c22393` + 合并 `e063f262077d42950a55529e5ed91543843837df`；`4135c0c92` 本身仅追加 M3-T13 QA 报告）
- 验证日期：2026-12-25
- 隔离方式：`git archive 4135c0c92 | tar -x -C /private/tmp/qa-m5-t9`（独立副本，未触碰 main 工作树代码 / fixtures / spec；未 commit / push；仅本报告为新增文件）。`node_modules` 临时软链 `/private/tmp/qa-w5-deps/node_modules`（验证后删除）。Rust 构建 `CARGO_TARGET_DIR=/private/tmp/qa-m5-t9-target CARGO_BUILD_JOBS=2`（验证后清理）。全程中文。
- 规格基线：`abstract-engine-mechanisms.md` §13（13.3 fixture schema/harness/比较器/工具/coverage/eng-gate0、§13.4、§13.3.5 落地说明）、§14 测试债、§18；`traders-live.md` §8.4；`docs/rust-migration/pointtype-arm-matrix.json`。

---

## 0. 结论

| 范围 | 结论 | 说明 |
|---|---|---|
| **M5-T9（fixture harness / 录制器 / 覆盖率门 / 3 个 JS 测试债）** | **PASS（无阻断；7 项非阻塞发现 N1–N7，见 §6）** | 184 fixtures（177 JS-oracle 生成 + 7 gate0）可重放且确定性；覆盖门 29/7/119/490 差集=0；`richer-engine` 416/416 全过；shared `eng-gate0-*` 在 `richer-backtest` 通过；3 个 JS 测试债全绿且只改测试；`-D warnings` 0 warning。当前提交状态满足 M5-T9 验收；N1–N7 为工具/门禁加固项，不改变当前交付正确性。 |
| **完整 M5** | **未完成** | 完整生产 adapter / CLI（DB、collector、ChainRpc、PriceOracle、Trader bridge、executor repo 等）、大量 §13.3.4 / traders-live §8.4 `eng-*` 类别未录（仅既有 Rust 单测覆盖）、OQ-M5-16（`trendFactors` / `preBuy` 显式映射未冻结）、182 大 fixture 包未落。不得宣称完整 M5 通过。 |

---

## 1. 录制器 / 确定性 / fixtures 独立核对

| 检查 | 结果 | 证据 |
|---|---|---|
| `node scripts/rust-parity/record-m5-engine-fixtures.cjs --check`（快照内） | **rc=0**，两次均通过，`--check` 前后 `rust/fixtures/engine/**` sha256 清单逐字节不变（不写盘） | 快照内实跑；`/private/tmp/qa-m5-t9-rec1.log`、前后 sha 清单 diff 为空 |
| 独立临时目录重录两次逐字节比对 | **完全一致**（`diff -rq rec1 rec2` 无差异）；与提交的 177 个生成 fixture **逐字节一致**（仅 `rec1` 少 7 个 gate0、`index.json` 为 177 条，因 gate0 为 Rust-spec 文件不由 JS 录制器生成） | `--out /private/tmp/qa-m5-t9-rec1` / `rec2` |
| index / sha256 独立重算（Python 独立脚本） | 184 条，id 唯一，`index` 文件清单 == 磁盘 `fixtures/` 184 文件；184 个 sha256 **0 mismatch**；schema 全为 `m5-engine-case/v1`；`areas`/`coverage`/`oracle` 与 fixture 内一致 | §1 独立脚本；`oracle`: 177 `js` + 7 `rust-spec` |
| 规模 / 大小 | 184 = `eng-pt-*` 29 + `eng-spt-*` 7 + `eng-arm-*` 119 + `eng-key-trend-factors-001` 1 + 其余 `module_contract` 8 + `engine_scenario` 13 + `eng-gate0-*` 7（2 原有 + merge 新增 5：U1/U2/E4/E7/positive-U3）；总 661,382 B，最大 `eng-key-trend-factors-001.json` 69,592 B（< 256 KiB 上限） | 独立 Python 统计 |
| coverage.json 独立重算 | 由 184 fixture 的 `coverage` 按 index 顺序重算，四个 section 与 `coverage.json` **完全一致**（含 refs 顺序）；items：29/7/119/490，每项至少 1 引用 | 独立 Python 脚本 |
| 宿主路径 / 秘密 / 墙钟 | fixtures 无 `/Users/`、`/private/tmp`、`/home/`、`C:\`、file://、`supabase.co`、真实 ANKR/API key；无当前录制日期/墙钟时间戳；仅 `eng-live-crypto-vectors-001` 含固定**测试用** key `test-encryption-key-1234567890abcdef`（非真实 key） | grep 审计 |
| 无 DB / 网络 | 录制器仅依赖本地 JS 源码 + 内存 stub；`dbManager.getClient()` 被替换为 `throw unexpected DB access`；源码无 `fetch(` / `http.request` / `https.request` / `supabase.createClient`；无 child_process/exec；运行 ~0.5s | 源码审计 + 实跑 |
| gate0 7 个 | 2 原有（`gang-platform`、`legacy-leg-field`）+ merge 新增 5；6 个 `startup_fail_fast`（`error_code=BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`、有序 `error_contains`、零调用 `call_counts`），1 个正例（`positive-u3-observation-signals`，`exit=ok`）；无 `tags` 顶层字段（index `tags: []`，见 N5） | 独立读取 + `m2_t2_t4_fixtures` 通过 |

### 1.1 expect 来源抽查（独立重算，不依赖研发测试结论）

| 类别 | 独立核对方式 | 结果 |
|---|---|---|
| `eng-pt-*` 29 | 自写探针调用真实 JS `point-type-router.js::classifyPointType(factors, active_by_id)` 与 fixture `expect.outputs.pt` 全量对比 | **29/29 一致**（其中 28 个 active 表=目标类型+normal，`normal` 自身仅 normal，符合需含 normal 兜底） |
| `eng-spt-*` 7 | 真实 JS `sell-point-type-router.js::classifySellPointType` 全量对比 | **7/7 一致** |
| `eng-arm-*` 119 | 真实 JS `factor-pre-buy-check.js::evaluateFactorPreBuy(snapshot, opts)` 重算 `{pass,reason,arms,rawHits,gateIds}` 对比 | **119/119 一致** |
| `eng-key-trend-factors-001` | 真实 JS `FA.getFactorKeys()`（490，sha256 `07d95b24…` 与 M1 oracle 一致）+ `FactorBuilder.buildFactorValuesForTimeSeries` 重算输出 | 输出 **492 键** = 490 FA 键全量透传 + 2 显式 shadow null 键（`cheatFamousDominancePct`/`cheatFamousDominance`），**逐键值一致** |
| 8 个 `module_contract` + key | 独立探针调用真实 JS：`assertMinOut`(10)、`ObservationSignalService.evaluateCore`(10)、`FlapPortalTrader._evaluateBuyTax/_keepBps`(18)、`PancakeSwapV2Trader` 纯方法(10)、decimal.js(14)、ethers Interface selectors + 2 个 encoder、`CryptoUtils` decrypt/sniff + 固定 salt/iv encrypt、`BaseTrader` gas 三方法(22) | **0 差异**（c7 缺 key：真实 JS 无 key 临时随机 key→bad decrypt→`数据解密失败`，与 fixture 一致，但录制器该条为字面量，见 N6） |
| `engine_scenario` 13 | 独立探针重跑真实 JS：`eng-virtual-execution-001`（PM+引擎 `_executeBuy/_executeSell`，cash/position/cards 一致）；`eng-live-record-trade-clamp-001..005`（`_liveRecordTrade`+真实 PM 全 5 例一致）；`eng-live-dust-close-001` 公式（onChain×price÷bnbUsd = `6.6774318346219e-19` 一致）；其余（manual-queue、recover-virtual、dust-002）核对真实 JS 引擎源码文案/常量（`排队超时未执行（>10min）`、`执行中断（引擎进程崩溃残留）`、`钳到账面持有量`、`dustClose<线`）并用录制器 `--check` 重放确认 deterministic | 一致 |
| 额外确定性 | 提交 fixture（早先录制）与本次独立重录（不同时间）177 个逐字节相同 → 无墙钟/随机泄漏 | 一致 |

---

## 2. 覆盖门独立核对

| 检查 | 结果 |
|---|---|
| `node scripts/rust-parity/check-m5-coverage.cjs --report <tmp>` | **rc=0**，退出信息 `PASS: coverage diff=0 (pointTypes 29/29, sellPointTypes 7/7, gateArms 119/119, factorKeys 490/490); registry/consistency OK` |
| 独立核对 universe / registry / coverage（自写 Node 探针，不用脚本） | matrix 与真实 JS 导出（`PTR.POINT_TYPES` 29、`SPTR.SELL_POINT_TYPES` 7、`FP.GATE_ARM_CODES` 119、`new FA({}).getFactorKeys()` 490）集合**完全相等**；与 `coverage.json` 键集合**完全相等**；版本 `POINT_TYPE_VERSION=PT333`、`SELL_POINT_TYPE_VERSION=SPT8`、`FACTOR_PREBUY_VERSION=FP183`、`CHEAT_FACTOR_VERSION=CF1`、`ACT_FRONT_FACTOR_VERSION=AF3`、`BUY_POINT_FACTOR_VERSION=BPF3` 全部与 matrix 一致 |
| 引擎 fixtures 自身覆盖 | `engineFixtures.coverage`: 29/29、7/7、119/119、490/490，missing 全空；M1/M3 交叉引用也达 29/7/119/490（factorKeys 依赖 `fa-t4e-keys-001.json` `fullKeyCount=490` + `fullKeysSha256` 与 live 注册表一致，已独立复核 sha `07d95b24…`） |
| `docs/rust-migration/gates/m5-coverage-report.json` | 脚本重跑生成到临时路径与提交文件**逐字节一致**；`pass=true`；`expectedCounts`、`registryCrossCheck`、`engineFixtures.indexCount=184`、`byFixture` 与独立重算的 `coverage.json` 一致；`m1m3CrossReference.coverage.factorKeys.covered=490`、`gateArms.covered=119` |
| 负例（在 `/private/tmp/qa-m5-t9-tamper` 副本；不动仓库） | ① `coverage.json.pointTypes` 删一项 → **rc=1**（consistency 失败）；② 改 fixture 内容不改 index sha → **rc=1**（sha mismatch）；③ matrix 增补未知 pointType → **rc=1**（registry cross-check 失败）；④ 录制器 `--check` 遇未索引额外 fixture 文件 → **rc=1**（`unindexed fixture file`）。 |
| 负例暴露的门禁弱点（N3） | 删除一个引擎 fixture（`eng-pt-normal-001` / `eng-arm-dev_unwound-001`）并从 `index.json`+`coverage.json` 同步删项后，JS 脚本 **仍 rc=0 PASS**（因 M1/M3 交叉引用仍覆盖该项：`engine pointTypes covered 28/29`、`union diff 0`，summary 仍打印 `diff=0 29/29`）。**现状提交引擎覆盖实际完整**，且 Rust 测试 `m5_t9_coverage::m5_t9_engine_coverage_diff_zero_and_registry_consistent` 硬断言引擎 covered 数 == universe 会失败，故属于 JS 门禁脚本加固项，不属当前交付失败。 |

---

## 3. Rust harness / 比较器严格性

| 检查 | 结果 |
|---|---|
| `cargo test -p richer-engine --offline`（快照，jobs=2） | **416 passed / 0 failed / 0 ignored**（43 个 test result 全 ok）。含 `fixture_runner` 5 测试（`fixture_runner_replays_indexed_cases` 遍历 replay 全部 184 + `m5_t9_engine_families` 至少 26 + 负向 fail-loud 测试）、`m5_t9_coverage` 3、`m5_t9_engine_families` 3。 |
| `cargo test -p richer-backtest --test m2_t2_t4_fixtures --offline` | **2 passed / 0 failed**，含 `shared_eng_gate0_fixtures_all_pass`（逐个消费 `eng-gate0-*`：exit/error_code/有序 error_contains） |
| `RUSTFLAGS="-D warnings" cargo check -p richer-engine --all-targets --offline` | **rc=0，0 warning** |
| 比较器严格性（代码审查 + 独立负例，改 fixture 且同步更新 index sha 以越过 sha 门） | ① 改期望值 `pt.type` → **失败**（`value-diff`）；② 期望对象多加一个 `null` 键 → **失败**（`missing-in-rust`，证明缺失≠null）；③ 交换 `manual` 输出数组两项 → **失败**（逐下标 type/value diff，数组顺序敏感）；④ 字符串 `"99.8995"`→`"99.89950"` → **失败**（字符串/Decimal 字符串精确）。非浮点（bool/string/null/结构/数组顺序）逐位；整数精确；浮点用 `richer_core::compare::compare_json` 默认 abs/rel 1e-9（与 M0/M2 契约一致，见 N4）。 |
| fail-loud | `expect.calls` / 非空 `expect.state` / 非空 `db_effects` → 明确返回 `... not implemented ... (fail-loud)`；未建模 input section（含 `clock.script`/`env`/未知 db seed）与未知 op/module target → error；`call_counts` 未插桩键不伪造 0（仅 `startup_fail_fast` 且 world=None 的 9 个结构性零键放行）。单元测试 `fixture_runner_fails_loud_for_silent_unmodeled_sections`/`refuses_unmodeled_inputs...` 含在 416 内通过。 |
| `--case` 标志（N1） | 按文档 `cargo test ... --test fixture_runner -- --case eng-pt-normal-001` 实跑 **rc=101 `error: Unrecognized option: 'case'`**（libtest harness 拒绝未知参数，测试内 `std::env::args` 解析永远到不了；Cargo.toml 未设 `harness=false`）。全量 `fixture_runner_replays_indexed_cases` 约 2.7s 可覆盖 184，故非阻断，但文档「`-- --case <id>` 支持」不成立。 |
| `--strict-key-order` | 未实现（源码无该参数/分支；`compare_json` 键序无关）。`m5_t9_engine_families` 单独断言 factor_adapter 490 键序保留；通用 outputs 对拍不校验键序。按任务要求列为非阻塞缺口（N2）。 |
| 其他比较器细节（N4/N5） | `compare_json` 数值仅整数精确、浮点 1e-9 容差；`NaN` 与自身比较失败、`-0==0`（非 `Object.is`），当前 184 fixtures 无 NaN/±Inf/-0 输出故无影响；`verify_expect` 只遍历 `expect.outputs` 中存在的 id（Rust 多出的 output id 不报错）；未知顶层/expect 字段静默忽略；`error_contains` 为有序子串而非精确前缀。 |

---

## 4. JS 测试债 3 个与回归

| 测试 | 结果 | 签名/断言核对 |
|---|---|---|
| `node test/_test_manual_trade_queue.cjs` | **rc=0，127 通过 / 0 失败** | 测试桩补 `markBoughtByPointType`（引擎 L5407 确实调用 `this._factorAggregator.markBoughtByPointType(...)`）；无生产 JS 改动 |
| `node test/_test_graduated_pcs_routing.cjs` | **rc=0，28 通过 / 0 失败** | 测试桩补 `_tokenPool.getToken`（引擎 L5513 附近读取 `token.platform`）；无生产 JS 改动 |
| `node test/_test_live_buy_amount_denomination.cjs` | **rc=0，16 通过 / 0 失败** | T4b 仅把 warn 断言改为 `间隔重读` + `150ms`，与 `BaseTrader._settleBalanceRead` 实际日志 `⚠️ … 读零疑似 RPC 滞后，${intervalMs}ms 间隔重读…` 及默认 interval 150ms 一致；行为断言（T4a/T4c/T5/T6/T7）未弱化 |

- `git show 6a92c8b88 -- test/` 仅 3 个测试文件（+7/−2 行），**未改任何 JS 生产代码**；快照无 `config/.env`、无外部 env 即全绿（零 DB / 零网络）。
- 相关 JS 回归子集实跑（快照内）全 rc=0：`_test_signal_gate_engine`(143/0)、`_test_sell_gate_layer`(164/0)、`_test_point_type_router`、`_test_sell_point_type_router`(107/0)、`_test_gate_layer`(120/0)、`_test_live_record_trade_clamp`(17/0)、`_test_live_dust_close`(27/0)、`_test_holdings_replay_precision`(26/0)、`_test_observation_signals`(44/0)、`_test_gas_dynamic`(29/0)、`_test_flap_tax_guard`(20)、`_test_live_hardening`(31)、`_test_pancake_v2_sell_quote_units`(8/0)。

---

## 5. 静态纪律

- **生产代码**：实现提交 `6a92c8b88` 对生产 `rust/crates/richer-engine/src/` 仅改 `lib.rs` 模块文档注释（无逻辑）；diff 中 0 新增 `unwrap/expect/panic!/todo!/unimplemented!`、无网络/IO/`std::fs`/`Command`；`rust/Cargo.toml` / `Cargo.lock` / crate Cargo.toml **无改动**（无新依赖）。merge 带来的其它生产改动属 main 上 M2 等既有提交，不在 M5-T9 本次实现范围。
- **脚本**：`record-m5-engine-fixtures.cjs` / `check-m5-coverage.cjs` 零 DB / 零网络（无 supabase/http/fetch/axios/WebSocket/provider 连接）；仅写 `--out` 指定目录与 `--report` 路径；`--check` 不写盘（实跑前后哈希一致）。无宿主路径。
- **新测试文件**（`fixture_runner.rs`、`m5_t9_coverage.rs`、`m5_t9_engine_families.rs`）仅测试代码；`m5_orchestration_support` 仅新增 `all_requests()` 访问器。
- `RUSTFLAGS="-D warnings" cargo check -p richer-engine --all-targets --offline`：0 warning。

---

## 6. 非阻塞发现（N1–N7）

| 编号 | 级别 | 位置 | 现象与建议 |
|---|---|---|---|
| N1 | 低（工具可用性/文档与实现不符） | `fixture_runner.rs:1675`；spec §13.3.5 落地说明 | 文档称 `-- --case <id>` 可用，但 libtest 在测试体运行前就报 `Unrecognized option: 'case'`（未设 `harness=false`）。建议改 env 变量（如 `M5_FIXTURE_CASE`）或 `harness=false` 自驱，或修正文档为仅支持全量。 |
| N2 | 低（已知缺口） | 比较器 / fixture_runner | `--strict-key-order` 未实现，`compare_json` 忽略对象键序；spec §13.3.2 要求可按录制序比较（可配置 `strict_key_order=true`）。建议后续用 `serde_json::Map` 保序比较或 `OrderedValue` 落地并补 `--strict-key-order`。 |
| N3 | 中（门禁加固） | `scripts/rust-parity/check-m5-coverage.cjs` | `pass` 只依赖 union 覆盖 + consistency；引擎 fixtures 自身缺项（若 M1/M3 交叉引用仍覆盖）时仍 PASS 且 summary 仍写 `29/29`。建议把 `engineCoverageOut[sec].missing.length === 0` 纳入 `pass`（与 Rust 测试同口径）。当前树 engine 覆盖完整 + Rust 测试已兜底，故不阻断。 |
| N4 | 低（规格口径差异） | `richer-core/src/compare.rs` vs spec §13.3.2 | 浮点按 abs/rel 1e-9 容差（与 M0/M2 README 一致），非 spec §13.3.2 字面 `Object.is`；`NaN` 自比失败、`-0==0`。当前 184 fixtures 不含特殊浮点，无实际影响；建议在 spec 统一表述或扩展比较器 `NaN/±Inf/-0` 特判。 |
| N5 | 低（harness 严格度） | `fixture_runner.rs` | 未拒绝 `expect`/fixture 顶层未知字段；`expect.outputs` 不检查 Rust 多出的 output id；`error_contains` 为有序子串（非精确前缀/全文）；7 个 gate0 fixture 无顶层 `tags`（index `tags: []`）。与「禁止忽略未声明字段」的理想合同略有差距，建议后续收紧。 |
| N6 | 低（录制器完备性） | `record-m5-engine-fixtures.cjs` | ① `--out <空目录>` 只生成 177 generated（不复制 gate0，index 177）；gate0 依赖磁盘既有文件，`--check` 在仓库目录才覆盖 184。② `eng-live-crypto-vectors-001` c7（缺 key）期望为字面量 `数据解密失败` 而非执行产出；已独立验证真实 JS 行为一致。建议文档明示或 `--out` 时提示 gate0 从仓库取。 |
| N7 | 低（脚本健壮性） | `check-m5-coverage.cjs` | M1/M3 交叉引用读取用 `catch {}` 静默忽略（文件缺失/解析错只少交叉引用，不影响引擎覆盖判断）；当前引擎自身完整故无影响，建议至少告警。 |

---

## 7. 明确未完成缺口（非本轮 M5-T9 交付范围）

1. **完整生产 adapter / CLI**：DB repository、collector、ChainRpc / PriceOracle、Trader bridge、ExecutorRepo、真实 `EnginePorts` 装配与 CLI 入口未落地（`lib.rs` 已诚实标注）。
2. **部分 `eng-*` 未录**（仅既有 Rust 单测覆盖，spec §13.3.5 落地说明已列出）：如 `eng-live-telegram-events`、`eng-live-default-projection-zero-call`、`eng-live-wallet-matrix`、`eng-live-buy-execution`、`eng-live-sell-execution`、`eng-manual-executors-routes`、`eng-manual-trades-routes`、`eng-live-legacy-signing`、`eng-live-flap-conversion`、`eng-live-nonce-recovery`、`eng-live-balance-settle`、`eng-quirk-base-trader`、`eng-live-tx-seen-receipt-race`、`eng-live-div-safety`、`eng-recover-live-restore` 等；`eng-live-observation-001` 仅录 `evaluateCore` 纯核，引擎 catch/默认关零调用矩阵仍靠 `m5_orchestration_*`/`m5_live_*` 单测。
3. **gate0 仅 7/11**：E2/E2b/E5/E6/E8–E11 由 `m5_gate0.rs` 单测覆盖，未全部落 `eng-gate0-*` fixture。
4. **OQ-M5-16**：`trendFactors` / `preBuy` 逐键显式映射仍未冻结；当前 fixture 锁 490 键全量透传 + 2 个 shadow null 键。
5. **182 大 fixture 包**：真实 RPC 响应回放、真实 live trades 导出、端到端 live 模拟回放未落（spec §8.4 大型清单）。
6. **外盘 fixture**：按 spec 例外不新建 `eng-external-*`，复用 `rust/fixtures/collector/external-market/**`（8 文件 / 450 cases）。

---

## 8. 关键证据文件

- 快照：`/private/tmp/qa-m5-t9`（验证后清理）；临时 target：`/private/tmp/qa-m5-t9-target`（已清理）。
- 独立探针/副本：`/private/tmp/qa-m5-t9-probes/`（`oracle_check.cjs`、`module_probe.cjs`、`scenario_probe.cjs`）、`/private/tmp/qa-m5-t9-rec1`/`rec2`（两次重录）、`/private/tmp/qa-m5-t9-tamper`（负例副本）。
- 日志：`/private/tmp/qa-m5-t9-cargo-engine.log`、`/private/tmp/qa-m5-t9-cargo-backtest.log`、`/private/tmp/qa-m5-t9-warnings.log`、`/private/tmp/qa-m5-t9-{rec-check1,coverage1,negA,negB,negC,negD2,restored}.log`、`/private/tmp/qa-m5-t9-reg-*.log`。
