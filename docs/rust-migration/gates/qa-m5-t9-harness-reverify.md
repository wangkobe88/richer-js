# QA 独立复验报告：M5-T9 扩展 fixture 家族（184→207）+ 覆盖率门加固 + 回归

- 复验对象（main）：`855933b96`（M5-T9 扩展实现 `71b8ed571` / merge `cea21e63a`；其后 main 并入 M2-T9 / M5 prod adapters QA 修复等其它切片，本轮只对 M5-T9 扩展及其回归负责）
- 验证日期：2026-12-25
- 隔离方式：`git archive 855933b96 | tar -x -C /private/tmp/qa-m5-t9-r2`（独立快照，未触碰 main 工作树代码/fixtures/spec；未 commit/push；仅本报告为新增文件）。`node_modules` 临时软链 `/private/tmp/qa-w5-deps/node_modules`（验证后删除）；`CARGO_TARGET_DIR=/private/tmp/qa-m5-t9-r2-target CARGO_BUILD_JOBS=2`（验证后清理）。
- 规格基线：`abstract-engine-mechanisms.md` §13（含 §13.3.5 落地说明）、§14、§18；`traders-live.md` §8.4；`pointtype-arm-matrix.json`。

---

## 0. 结论

| 范围 | 结论 | 说明 |
|---|---|---|
| **M5-T9 扩展（207 fixtures / 录制器 / 覆盖门加固 / 回归）** | **PASS（无阻断；6 项非阻塞发现 N1–N6，见 §6）** | 207 = 188 JS-oracle + 19 rust-spec；`--check` 通过且两次字节一致、`--only`/既有 gate0 合并正确；207 结构/index sha/coverage 独立重算 0 错配；新类别由真实 JS 执行（独立探针全量重算 telegram/event/nonce/flap-conversion/default-projection + pt/spt/arm/key 0 差异；其余由真实引擎/路由执行且与 Rust 实现双向对拍）；覆盖门 PASS 29/7/119/490，篡改与「只删引擎 fixture」负例均 FAIL；`richer-engine` 442/442、shared gate0 2/2、`-D warnings` 0；3 个 JS 测试债仍绿；无新增生产逻辑/依赖/网络/宿主路径。 |
| **诚实性** | **基本诚实，2 处文档陈述过期（非阻塞）** | 未覆盖缺口清单与实际文件一致（legacy-signing / balance-settle / quirk-base-trader / tx-seen-receipt / div-safety / recover-live-restore 均无 fixture，且确切说明仅 Rust 单测覆盖；OQ-M5-16 未冻结）；但 §13.3.5 仍写「完整 M5 生产 adapter/CLI 不在本切片」——main 已合入 `prod` adapters 与 CLI 接线（`lib.rs` 已如实声明）；另「`-- --case <id>` 支持」仍不成立。 |

---

## 1. 录制器 / 确定性

| 检查 | 结果 |
|---|---|
| `record-m5-engine-fixtures.cjs --check`（快照内两次） | **rc=0**，两次输出 `200 generated + 7 gate0 fixtures, index/coverage byte-identical (index 207)`；前后 `rust/fixtures/engine/**` sha 清单完全不变（不写盘） |
| 独立临时目录重录两次 | `--out rec1` / `rec2` 均 rc=0，`diff -rq` **逐字节一致**；与快照 188 个 JS-oracle fixture 逐字节一致（仅 rec 目录无既有 7 个 gate0、index 200 条） |
| 207 结构 / sha / coverage 独立重算 | index 207 条，磁盘 207 文件与 index 文件集完全一致；**sha256 207 个 0 错配**；所有 fixture `schema=m5-engine-case/v1`、必填字段齐全、`areas`/`oracle`/`coverage`/`tags` 与 index 逐项一致；`coverage.json` 由 fixture 独立聚合四 section 完全一致（29/7/119/490，refs 顺序一致）；总 919,176 B，最大 `eng-live-wallet-matrix-001.json` 89,216 B（< 256 KiB） |
| oracle 构成（与任务声明一致） | **188 `js`**：29 pt + 7 spt + 119 arm + 1 key + 20 `module_contract`（8 原有 + 11 新增 + key） + 13 `engine_scenario`；**19 `rust-spec`**：17 `eng-gate0-*` + `eng-e9-retired-stall-close` + `eng-live-default-projection-zero-call-002`（10 个新 gate0 + e9 + default-002 由录制器内 `genGate0RustSpecFixtures`/`genDefaultProjectionFixtures` 标 `oracle:'rust-spec'` 生成，原有 7 gate0 由 `loadExistingGate0` 合并，共 207） |
| gate0 / e9 | 17 gate0：旧 7 + 新 10（E2/E2b×2/E5×2/E6/E8×2/E10/E11）；16 个 fail-fast 含聚合头/有序 error_contains/零调用 counts，正例 3 个（e5-base-prebuy-ok / e8-observation-exception-ok / e10 / e11 / positive-u3 均 `ok`）；e9 `areas=failfast`、`oracle=rust-spec`、`expect` 含 `[T233]` + `已退役段 stallClose`（Rust `strategy/pack.rs:318-321` 实有同文案） |
| `--only` + 既有 gate0 合并 | 在 207 目录副本上 `--only eng-live-buy-execution-001`：rc=0，index 仍 207、gate0 17 保齐、e9 保留、选中 fixture 重写且字节不变、index/coverage 与原盘一致；`--check --only eng-live-buy-execution-001` rc=0 |
| 宿主路径 / 真实网络 / 真实 key | 无 `/Users/`、`/private/tmp`、`/home/`、`Desktop/`；无真实 ANKR/Supabase/Typesafe 密钥或 token；仅测试用占位值：Telegram env `TOK/CHAT`、wallet-matrix 重复 hex 假私钥 `0x22…`/`0x33…` 与固定测试加密 key `fixture-wallet-matrix-key`（密文由固定 salt/iv 确定性生成）、路由 `auth_token` 占位串（且输出不泄 auth_token）；无墙钟/随机泄漏（两次重录+异时与提交逐字节一致） |
| 录制器零 DB / 网络 | 源码无 `fetch(` 实际调用（telegram 用 `global.fetch` 纯内存 stub 并恢复）、无 http/https/WebSocket/supabase/axios/child_process；DB 通过 stubbed `dbManager`（默认 `unexpected DB access` 抛错）；routes 用真实 express router + 内存 MockQuery，无监听/网络；运行时 ~1s |

### 1.1 新类别真实性（独立抽查 / 独立 JS 重算）

| 新类别 | 独立核对 | 结果 |
|---|---|---|
| `eng-live-telegram-events-001` | 自写独立探针直接跑真实 `TelegramNotifier`（固定提交的 fetch stub、冻结 Date T0、恢复 env），重放 5 个 scenario（disabled/enabled、重试 2s/4s、错误、testConnection）对比完整 `{enabled,apiUrl,warnedNoCreds,warns,ops,requests}` | **5/5 一致** |
| `eng-live-telegram-events-002` | 真实 `TelegramNotifier` 5 个工具方法逐项重算（含 TZ=UTC formatDate） | **一致** |
| `eng-live-telegram-events-003` | 真实 `ExperimentEventService.createEvent` + 内存 mock DB 独立重放 5 events（buy/sell/executed/minimal/null experimentInfo），rows+logs 对比 | **一致** |
| `eng-live-flap-conversion-001` | 真实 `FlapPortalTrader.prototype._isNativeToQuoteSwapNotSupported` 重算 15 种嵌套 error 形状 | **15/15 一致** |
| `eng-live-nonce-recovery-001` | 真实 `BaseTrader._isNonceError/_isAlreadyKnownError/_errorRawTx` 重算 16 用例 | **16/16 一致** |
| `eng-live-default-projection-zero-call-001` | 真实 `FourMemeFactorAggregator.buildFactorMap` 重算 6 键默认投影 + 3 元数据键缺席 | **一致** |
| `eng-live-wallet-matrix-001` | 核对录制器直接 `await engine._initializeLiveTrader()`（真实引擎 + 假 trader factory，无网络），26 用例输出逐条抽查：双源校验、executor 加载/解密/区块链/地址一致、reserve 遮蔽、RPC 三级/公共回落、双平台 shareSigner、错误透传均与 JS 源码/规格文案一致；Rust 实现双向对拍通过（fixture_runner） | 真实 JS |
| `eng-live-buy-execution-001` / `eng-live-sell-execution-001` | 录制器直接调真实 `_executeBuyLive`（13 分支）/`_executeSell`（10 分支）+ 真实 PM/实体；输出逐条核对源码语义（金额 0、卡额度 0.5、manual 覆盖、持仓上限、reserve 余额、preflightReject 不计熔断、3 连败熔断、成功清零、估算回退、无效数量、throw、bnbUsd=0；卖出无持仓/部分/全清/冷却/5 连败熔断/抛异常/externalDisposal/链上截断/恢复/实收估算）；Rust 引擎同输入重放一致 | 真实 JS |
| `eng-manual-trades-routes-001` / `eng-manual-executors-routes-001` | 录制器 require **真实** `manual-trades.routes.js` / `executors.routes.js` + `ExecutorService.js` 挂真实 express，内存 DB 模拟，24/17 操作；独立核对输出状态码/错误文案与源码逐字（400/404/201/200、锁文案、硬上限、backtest 拒、token 池检查）、输出无 auth_token 泄露 | 真实 JS |
| `eng-live-default-projection-zero-call-002` / `eng-e9-retired-stall-close` / 10 新 gate0 | rust-spec：由 Rust `fixture_runner` 真实执行场景/初始化验证（207 全量重放通过），`richer-backtest` 的 shared gate0 测试同样消费 17 个 `eng-gate0-*` 通过；e9 `[T233]` 文案核对 Rust 源码 | Rust-spec |
| 老 184（回归） | 自写独立探针重算 pt 29 / spt 7 / arm 119 / key 490+2 shadow | **全量 0 差异** |

---

## 2. 覆盖门（含加固与负例）

| 检查 | 结果 |
|---|---|
| `node scripts/rust-parity/check-m5-coverage.cjs --report <tmp>` | **rc=0**；`PASS: coverage diff=0 (pointTypes 29/29, sellPointTypes 7/7, gateArms 119/119, factorKeys 490/490); registry/consistency OK` |
| 报告一致性 | 重新生成报告与提交的 `gates/m5-coverage-report.json` **逐字节一致**；`pass=true`、`indexCount=207`、`engineFixtures.consistency=true`；engine 覆盖 29/7/119/490 missing=0、union 29/7/119/490 diff=0；`byFixture` 与 `coverage.json` 独立重算一致；版本 PT333/SPT8/FP183/CF1/AF3/BPF3 一致 |
| 独立注册表/矩阵/coverage | 自写探针直接取真实 JS 导出（PTR/SPTR/FP/FA）与 matrix、coverage 键集合四 section **完全相等**（29/7/119/490） |
| 负例（副本操作） | A 删 `coverage.json` 一项 → **rc=1**；B 改 fixture 不改 sha → **rc=1**；C **只删引擎 fixture**（`eng-pt-normal-001` 及 index/coverage 中该条目，M1/M3 交叉引用仍覆盖）→ **rc=1**（加固生效：`engineFixtures.coverage.pointTypes.covered=28, missing=['normal']`、`union diff=0`、`pass=false`）；D 只删引擎 arm fixture → **rc=1**（engineArms 118/119）；E matrix 加未知 type → **rc=1**；恢复后 rc=0 |
| 负例文案小瑕（N3） | C/D 场景 exit=1 与 report `pass=false`/`engineFixtures...missing` 正确，但 `summary` 仍写 `FAIL: registry cross-check=OK engineConsistency=OK`（`diff` 仅含 union 缺失），log 也不打印 engine-only missing；不影响门禁判定 |

---

## 3. Rust 构建 / 测试 / 比较器

| 检查 | 结果 |
|---|---|
| `cargo test -p richer-engine --offline` | **442 passed / 0 failed / 0 ignored**（44 个 test result 全 ok；满足 438+）。含 `fixture_runner` **6** 测试（`fixture_runner_replays_indexed_cases` 遍历 replay 全部 207；新增 `m5_t9_engine_families` 等）、`m5_prod_adapters` **26**、`m5_t9_coverage` **3**（断言 gate0=17、indexCount=207、engine covered 数==universe）、`m5_t9_engine_families` **3** |
| `cargo test -p richer-backtest --test m2_t2_t4_fixtures --offline` | **2 passed / 0 failed**（`shared_eng_gate0_fixtures_all_pass` 消费全部 17 个 `eng-gate0-*` 通过） |
| `RUSTFLAGS="-D warnings" cargo check -p richer-engine --all-targets --offline` | **rc=0，0 warning** |
| Rust 侧新场景真实性 | `fixture_runner` 新 handler 调用真实 Rust 实现：`TelegramNotifier`（真实 support 实现 + `FixtureTelegramHttp`/`ManualLiveClock`）、`ExperimentEventService`、`BaseTrader::is_nonce_error/error_raw_tx`、`FactorAggregator::build_factor_map`、真实 `World` 引擎 buy/sell/wallet 流程、Rust 路由场景实现；均为 JS 实际执行值与 Rust 实际实现双向对比（非 stub 返回期望） |
| 比较器严格性（沿用） | 207 全量 replay 通过；前轮已验证非浮点逐位/缺失≠null/数组顺序/字符串精确；未声明 input section / 未知 op/module target / 非空 `calls`/`state`/`db_effects` 仍 fail-loud（6 个 fixture_runner 测试含专项负向断言） |

---

## 4. JS 测试债与回归

| 测试 | 结果 |
|---|---|
| `_test_manual_trade_queue` | **rc=0，127 通过 / 0 失败** |
| `_test_graduated_pcs_routing` | **rc=0，28 通过 / 0 失败** |
| `_test_live_buy_amount_denomination` | **rc=0，16 通过 / 0 失败** |
| 相关回归子集（13 个） | 全 rc=0：`_test_signal_gate_engine`(143/0)、`_test_sell_gate_layer`(164/0)、`_test_point_type_router`、`_test_sell_point_type_router`(107/0)、`_test_gate_layer`(120/0)、`_test_live_record_trade_clamp`(17/0)、`_test_live_dust_close`(27/0)、`_test_holdings_replay_precision`(26/0)、`_test_observation_signals`(44/0)、`_test_gas_dynamic`(29/0)、`_test_flap_tax_guard`(20)、`_test_live_hardening`(31)、`_test_pancake_v2_sell_quote_units`(8/0)；快照无 `config/.env`，零 DB/零网络 |

---

## 5. 静态纪律

- **M5-T9 扩展实现 `71b8ed571`**：生产源码仅 `rust/crates/richer-engine/src/lib.rs` 注释 184→207；其余为 fixtures/scripts/spec/测试；无 `unwrap/expect/panic!/todo!/unimplemented!`/网络/IO/`std::process`；无 Cargo 依赖改动。
- **相对上一轮 main 的依赖变化**（来自其它切片 merge）：仅 3 条内部 path crate 依赖（`richer-backtest→richer-analysis`、`richer-cli→richer-engine`、`richer-engine→richer-supabase`），**无外部新 crate**。
- **脚本**：录制器/覆盖脚本仅 local fs 写（`--out` 目录、`--report`）；无 DB 连接、无真实网络请求、无宿主路径；telegram fetch stub 用后恢复、env/Crypto randomBytes 用后恢复；`monkeypatch` 的 Date 用后恢复。
- **fixtures**：无宿主路径、无真实 key/secret；仅测试占位值（假私钥/假 token/测试加密 key）。

---

## 6. 非阻塞发现（N1–N6）

| 编号 | 级别 | 位置 | 现象与建议 |
|---|---|---|---|
| N1 | 低（文档/工具不符，前轮遗留） | `fixture_runner.rs` / spec §13.3.5 | 仍声称「`-- --case <id>` 支持」，实跑 `cargo test ... --test fixture_runner -- --case ...` 仍报 `Unrecognized option: 'case'`（libtest 拒绝，测试内 args 解析触及不到）。全量 `fixture_runner_replays_indexed_cases` 约数秒可跑 207，不影响门禁。建议 env var 驱动或修正文档。 |
| N2 | 低（已知缺口，前轮遗留） | 比较器 / fixture_runner | `--strict-key-order` 仍未实现；`compare_json` 键序无关（factor_adapter 490 键序由 `m5_t9_engine_families` 单独锁）。建议后续落地并同步 spec 表述。 |
| N3 | 低（诊断） | `check-m5-coverage.cjs` | engine-only 缺失时 exit=1/`pass=false`/report `missing` 正确，但 summary 文案 `FAIL: registry cross-check=OK engineConsistency=OK` 误导，且 log 不打印 engine missing 列表；建议 summary/log 加入 engine missing 原因。 |
| N4 | 低（文档过期） | spec §13.3.5 落地说明「明确未覆盖缺口」首句 | 仍写「完整 M5 生产 adapter/CLI（DB/collector/ChainRpc/PriceOracle/Trader bridge/executor repo 真实实现）不在本切片」，但 main 已合入 `abstract::live::adapters::prod/*` 与 `richer-cli/src/engine.rs`（`lib.rs` 已如实声明「production adapters landed」及两个显式 fail-loud 缺口 `WSS_TRANSPORT_UNAVAILABLE`/`SECP256K1_SIGNER_UNAVAILABLE`）。其余缺口列举与实际文件一致、诚实；建议把首句改为「本切片当时未含；现由 main 后续片落」并保留剩余真实缺口。 |
| N5 | 低（文档计数细节） | spec §13.3.5 | 「module_contract 20（…）」括号内仅列 19 项，未计入同属 `kind=module_contract` 的 `eng-key-trend-factors-001`（已单列 1）；实际 kind 计数 20 正确。 |
| N6 | 低（录制器行为提示） | 录制器 `--out` | 新目录全量生成写 200 个（188 js + 12 rust-spec 新生成），既有 7 个 gate0 需磁盘存在（`--check`/`--only` 在仓库 fixtures 目录才合并到 207）；建议文档注明或 `--out` 复制既有 gate0。 |

---

## 7. 明确未完成缺口（复验确认与说明一致性）

1. **harness 未录、仅 Rust 单测覆盖的族**（确认磁盘无对应 fixture，spec 说明属实）：`eng-live-legacy-signing-*`（无 secp256k1/RLP 生产签名；显式 `SECP256K1_SIGNER_UNAVAILABLE` fail-loud）、`eng-live-balance-settle`、`eng-quirk-base-trader`、`eng-live-tx-seen-receipt-race`、`eng-live-div-safety`、`eng-recover-live-restore`。
2. **已录 fixture 的覆盖边界（说明属实）**：`eng-live-flap-conversion-001` 仅 0x6a855977 嵌套错误矩阵（T425 两段式调用序/minOut/留守钱包仍 `m5_traders_flap` 单测）；`eng-live-nonce-recovery-001` 仅分类/raw tx 提取（12 次轮询/reset/并发 nonce 仍 base/fast_nonce 单测）；`eng-live-wallet-matrix-001` 未含 `_liveTraderFor`/PCS 懒加载/BAW 分支（`m5_live_wallet` 单测）；buy/sell execution 未含余额预取/DIV-003 对账抛错/毕业 PCS 路由/精度边界（`m5_live_buy/sell`、clamp、dust-close 覆盖）。
3. **OQ-M5-16**：`trendFactors`/`preBuy` 逐键显式映射仍未冻结（当前 490 键全量透传 + 2 shadow null）。
4. **真实传输**：真实 ANKR WSS / 外盘 WS 传输与生产 secp256k1 签名仍显式 fail-loud（`WSS_TRANSPORT_UNAVAILABLE` / `SECP256K1_SIGNER_UNAVAILABLE`），非静默假实现。
5. **外盘**：按 spec 例外复用 `rust/fixtures/collector/external-market/**`，不新建 `eng-external-*`。

---

## 8. 关键证据

- 快照 `/private/tmp/qa-m5-t9-r2`（已清理）；target `/private/tmp/qa-m5-t9-r2-target`（已清理）；重录 `/private/tmp/qa-m5-t9-r2-rec1`/`rec2`、`r2-only`；篡改副本 `/private/tmp/qa-m5-t9-r2-tamper`。
- 日志：`/private/tmp/qa-m5-t9-r2-cargo-engine.log`、`-cargo-backtest.log`、`-warnings.log`、`-rec-check.log`、`-coverage.log`、`-reg-*.log`；独立探针 `/private/tmp/qa-m5-t9-r2-probes/{oracle_check,new_easy_probe}.cjs`。
