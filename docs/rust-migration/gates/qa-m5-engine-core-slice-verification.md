# QA 独立验证报告：M5 `richer-engine` 抽象引擎核心切片（首轮 `63d6098d` → 复验 2 `86701f3b`）

- 验证对象（首轮）：`63d6098d06395ce39233eb52571f8ea872d5e5d1` `feat(rust-engine): M5 abstract-engine core slice (traits/factor_adapter/gate0/status/hard-exit/premise/observation/ledger/pool/lock)`
- 复验 2 对象：`86701f3b` `fix(rust-engine): M5 core slice QA B1-B7 (Gate0, orchestrator real kernel, material_id, js toFixed, ledger, entities, premise)`；`git archive 86701f3b` 隔离快照 `/tmp/richer-m5-qa2`（未触碰工作树/未改 analysis 未提交 wallet-scoring）；规格文件 `63d6098d→86701f3b` 未变化（sha256 仍 `fd138dc2…`）。首轮 §1–§7 记录保留；复验明细、残余项与更新后 PASS/FAIL 见 §8。
- 验证方式：`git archive 63d6098d` 隔离快照到 `/tmp/richer-m5-qa`（未触碰工作树）；在快照内编译/跑测/静态扫描；以独立 Node 探针直调 JS 源码（`src/narrative/utils/{url-classifier,material-id-extractor}.mjs` 等）和在快照内临时 Rust 探针逐项对拍（临时探针已删除）
- 规格基线：`docs/rust-migration/specs/richer-engine/abstract-engine-mechanisms.md`（r5 + `075213c5` 同步后的提交内版本，sha256 `fd138dc2d9093c143e0627b852b091903ef925a6d5884c94bec81d5599181dff`）。⚠ 任务描述中的 r5 sha `e69768ef…` 是 `cca75ddb` 时的 r5；`075213c5` 对该文件改了 5 行（主要是启动失败 `ExperimentFactory.updateStatus('failed')` 两次 Date / `{status,stopped_at}` 口径、RoundSummary/status 注释），本报告以提交内文件 `fd138dc2…` 为准。实现与更新后的启动失败口径一致。
- 审阅范围：`rust/crates/richer-engine/**`（src 10033 行 + tests 14 个文件）、现有公开 API（`richer-core` / `richer-fa` / `richer-strategy` / `richer-analysis`）、与 `gates/qa-m2-m5-spec-reverify.md` / `qa-m5-traders-live-spec-review.md` 既定接口对齐；参考 `richer-backtest` 当前共享模块现状。
- 结论口径：**「本切片」**=commit 自述的 core slice（traits/factor_adapter/gate0/status/hard-exit/premise/observation/ledger/pool/lock）；**「完整 M5」**=spec §15.2 T1–T9 + §16 验收。

---

## 0. 结论

| 范围 | 结论 | 说明 |
|---|---|---|
| 可编译/单测/静态纪律（复验 2） | **PASS** | `cargo test -p richer-engine --offline` **131 passed / 0 failed / 0 ignored**（`86701f3b`；首轮 96 passed）；`cargo check --workspace --offline` rc=0（仅既有 `richer-config` 未用 `richer-core` manifest 警告；`richer-engine` 0 warning）；`cargo test --workspace --offline` rc=0 **970 passed / 0 failed / 3 ignored**；测试目标 0 warning；独立静态扫描生产 `src` 无禁用项（仅注释提及 Date.now）；O-15 依赖合规；纯逻辑零 DB/网络/墙钟（trait 注入） |
| **本切片验收** | **PASS（复验 2；首轮 63d6098d 为 FAIL）** | B1–B7 原阻断项在 `86701f3b` 全部闭合（逐项证据/独立 JS oracle 见 §8）：Gate0 顺序/聚合/E8/结构化错误/去兜底；orchestrator prebuilt/错误传播/GateLayerEffects/真实 M3 kernel+services 集成；material_id 109/109 对拍 JS；JS `toFixed` 1324/1324 对拍 Node；ledger 双快照/事件/lastUpdated/tracker/Calculator/Manager 全量；entities undefined/Null/日期/RangeError/RoundSummary 形状；premise 冻结编排/Evaluator/LegIds 复用。仍存在 **非阻断残余**（Calculator 未排序输入、Tracker 键序/0 配置、TradeSignal/Trade toJSON 小形状、RoundSummary 日志子集、premise 清除并发边角、material_id 根路径、owner 协调登记）见 §8.4，均不阻断本 core slice 验收 |
| 完整 M5 | **未完成（预期边界外，不构成本轮阻断）** | 与首轮一致：engine lifecycle / buy_path / sell_path / signals / fp_retry / scans / recover / manual / external / live / virtual / intervals / engine::{fourmeme,flap} / traders/ / support 其它文件 / M5-T9 fixtures 仍未落盘（`86701f3b` 工作树另有其它切片未提交，不计入本快照）；冻结接口（abstract 六路径/ledger/token_pool/entities 等）已基本按 parity 补齐，owner 协调项（M2 重复实现回收、`richer-strategy` evaluator、FA 常量导出）仍须后续登记/收口（§8.4–§8.5） |

---

## 1. 独立验证记录

> 注：§1–§7 为首轮 `63d6098d` 的原始记录（含当时阻断项 B1–B7 与首轮 96 tests 数字）；`86701f3b` 复验结果见 §8。

### 1.1 命令与结果（均在 `/tmp/richer-m5-qa` 快照）

| 命令 | 结果 |
|---|---|
| `CARGO_BUILD_JOBS=2 cargo test -p richer-engine --offline` | rc=0；**96 passed / 0 failed**（与任务基线一致） |
| `cargo check --workspace --offline` | rc=0；仅既有警告：`richer-config`/`richer-web` 未用 `richer-core`；`richer-engine` 无生产警告 |
| `cargo check -p richer-engine --offline` | rc=0；无警告 |
| `CARGO_BUILD_JOBS=2 cargo test --workspace --offline` | rc=0；**116 个 test result 段：887 passed / 0 failed / 3 ignored** |
| `cargo test -p richer-engine` 警告 | 2 条（测试目标）：`m5_factor_adapter.rs` unused import `FactorValue`；`m5_hard_exit.rs` unused mut |
| `m5_static_guard` | `production_src_has_no_forbidden_patterns` 通过 |
| 独立静态扫描（排除注释） | 生产 `src` 未命中 `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`SystemTime`/`Date.now`/`.round()`/`unsafe `/`unimplemented!`/`todo!`/`dbg!`/`println!`/`eprintln!`/`std::fs`/`std::process`/`std::env`/`reqwest`/`tokio`/`rand::`/`chrono`/`Instant::`/`thread::sleep` |
| 生产 `#[allow]` | 仅 `clippy::too_many_arguments` 4 处 + `experiment.rs` 两个 `#[allow(dead_code)]` 死代码 helper（`_use_helpers`/`_unused`） |
| 同步原语 | `config.rs` `OnceLock`、`tx_seen.rs` `Arc/Mutex/Weak`、`traits.rs` `RecordingLogger` Mutex、`gate_orchestrator.rs` `Arc` —— 均为纯内存，无 IO/墙钟 |
| O-15 依赖合规 | `richer-engine/Cargo.toml` 新依赖仅 workspace path crate（`richer-strategy`/`richer-fa`/`richer-analysis`）+ `indexmap` + `serde_json`（`preserve_order`）；`Cargo.lock` 未新增外部包；无 tokio/reqwest/alloy/加密/异步/网络；仅路径依赖，方向 `richer-engine → {core,strategy,fa,analysis}`，未依赖 `richer-backtest` |

### 1.2 独立探针对拍（不依赖研发测试）

- JS 侧直调 `src/narrative/utils/material-id-extractor.mjs` / `url-classifier.mjs`（Node 23）对 25+ URL 边界取样；
- Rust 侧在 `/tmp` 快照临时加入 `tests/qa_probe_tmp.rs` 跑 `cargo test -- --nocapture`（已删除，未进报告/仓库），覆盖 Gate0 E3/E4/E5/E8 顺序、GateOrchestrator FP opts/Outcome、hard_exit 文案、config 边界、TokenPool/entities/status/ledger、material_id、latency；
- 下列阻断项均附「最小反例 / JS 或规范期望 / Rust 实际」三要素。

### 1.3 研发自测已覆盖且独立确认正确的面（PASS）

- `factor_adapter` 值域映射：Number(NaN/±Inf/-0 保真)、Str/StrOwned、Bool、Null、Undefined、缺失键不插入、插入序保持、`EvalFrame` 单帧一次转换计数（完整帧断言）；
- `Gate0` E2 复用 M3 `assert_gate0_jev_modules_allowed`（不另造 helper/文案）、E2b U1/U2/U3 文案与缺失顺序（cheatCheck→actFrontGate→buyPointCheck→factorCheck→signalGate 原因）、E10 `corpusEnrich` base true 不拦、E11 `backtest.*` 忽略、E7 根+ws 段、E8 服务集合排除 observationSignals、`token_create` base preBuyCheck 不触发；
- `sell_gate_wrapper` 透传 M3 `engine_contract`：`None` 早退零日志、`{enabled:false}` 归一 null→TypeError quirk、观测腿直通三键形状、阻塞去重 `token|leg` + rule、pass 清 dedup、blocked 信号 metadata 键序/created_at fallback、`sellDebounceTypeKey`；
- `status.rs`：`_updateSignalStatus` 合并（reason 后写覆盖 message、executed_at/status、tradeResult 全分支含数组/非对象/默认值）、metadata 浅合并键序、direct_fields 白名单、SignalRowCache FIFO 1024 与提交时机、通知过滤（backtest/disabled/onlyExecuted/buy 1,3/50 帽/空 token/sell none）、experimentInfo、`_updateExperimentStatus` Clock 调用次数与键序、`_createPortfolioSnapshot` 两次 Clock、启动失败 patch 两次 Clock 取第二且无 updated_at；
- `hard_exit` 5 个 T412 硬出口判定（类型门、严格/闭区间、premise 未确认跳过、非有限 fail-open、`sellHardExitsEnabled=false` 不碰锁存）、止损双腿 price 优先/时间严格 `>`/profit≤0 含 0/NaN 不触发、`classifyExitKind` 8 分支与 10 项 SLAM 列表/13 项做市类型（引用 `richer_core::MARKET_MAKER_BUY_TYPES`）；
- `premise` 纯函数：`premise_overdue` 严格 `>` + non-finite false + confirmed 恒 false、observe verdict 各分支、leg 让位只认 confirm 腿计数 >0、confirmCondition 非空覆盖否则注册表条件、confirm gate 文案常量；
- `token_pool` 核心行为：key 原样大小写、parseFloat/parseInt 前缀、firstPrice/highest 更新、history ≤100、markAsBought 尊重注入 buyTime / wall-clock 峰值时间戳、购买后 holder 峰值、策略 count/cooldown 分离、completedPairs 唯一回合 5min 窗、cleanup/stagnation（N5 键 `stagnationCheck` 非 `stagnation`）、inactive/bought/selling/sold/exited 状态规则；
- `lock` 3 轮自愈（held/unknown-alive/corrupt/pid 复用/写入非 EEXIST）、payload 键序、lockDeniedMessage 与 JS 逐字一致、release 幂等；`tx_seen` 大小写归一、notify 唤醒/清 timer、超时自清理、计数与 pending_count、TimeoutDriver 注入；
- `observation` 配置范围/默认/精确错误文案（含字符串数字显示）、默认关零构造、init 1000 分页+lastAt=Math.max/NaN 传播、evaluateCore 真值表与严格 `>`、state 先写后落库语义、OBSERVE 行/元数据键序、无 `execution_status`；
- `config.rs` `_applyWsConfig` 代码默认与 base/default.json 实际值、`??`/`!== false`/`=== true` 边界、浅合并、平台 B11 回落、退役卖去抖键、`_buyAmountFor` 正常路径（manual/cards/quota）、`_calculateBuyAmount` 现金门、stopLoss 配置 Number() 语义、external `enabled===false` 才关与 drawdown 非法文案、`token_create_time_sec`。

> 上述 PASS 不意味着模块逐位无缺陷；下列阻断/非阻断项精确定位了仍不 parity 的边界。

---

## 2. 阻断项（Blocking，按严重度）

### B1（P0）Gate 0 共享语义与 spec §3.6 / M2 现状不一致；共享 `eng-gate0-*` fixture 不可能同时满足

位置：`rust/crates/richer-engine/src/abstract/strategy_pack.rs`；对照现状 `rust/crates/richer-backtest/src/gate0.rs`（738 行，M2 已有第二份实现）

1. **E3/E4 扫描序错（跨腿字段优先，非「逐腿、腿内字段固定序」）**
   - 规范：`abstract-engine-mechanisms.md` §3.5/§2.3 线 401 明确「E3/E4（buyLegs 逐腿、sellLegs 逐腿，字段固定序）」；M2 spec §2.7 更明确「buyLegs 逐腿 → sellLegs 逐腿；腿内字段固定序」；M2 `gate0.rs::scan_legs` 即按腿遍历 7 字段。
   - Rust 实际：`strategy_pack.rs:557-585` 依次 `scan(buy,E3)` → `scan(buy,E4)` → `scan(sell,E3)` → `scan(sell,E4)`（字段主序跨腿）。
   - 最小反例（已探针）：`buyLegs=[{id:'b0',narrativeCallCondition:'n'},{id:'b1',preBuyCheckCondition:'p',narrativeTriggerCondition:'t'}]`
     - 规范/M2 期望顺序：`b0/narrativeCallCondition` → `b1/preBuyCheckCondition` → `b1/narrativeTriggerCondition`
     - Rust 实际：`b1/preBuyCheckCondition` → `b0/narrativeCallCondition` → `b1/narrativeTriggerCondition`
   - 影响：多腿同时携带 E3/E4 字段的包，聚合错误串顺序与共享 `eng-gate0-*` fixture 不符；研发测试只覆盖单腿（`b1` 同时带 E3/E4）未暴露。

2. **E5 命中非空 `preBuyCheck` 时提前 return，短路第二条违规**
   - 规范：§3.6.2/§3.6.4「全部违规聚合一次抛出（不短路）」；M2 `gate0.rs` 对 `preBuyCheck` 非 nullish 与 `knownFactorShortCircuit` 非 nullish 分别 push（两条都报）。
   - Rust 实际：`strategy_pack.rs:210-221` 在 `preBuyCheck` 非 nullish 后 `return out`（已探针：`{preBuyCheck:{knownFactorShortCircuit:1}}` 只产 1 条「config.preBuyCheck 在场（=…）」）。
   - 期望：2 条（`config.preBuyCheck 在场` 与 `config.preBuyCheck.knownFactorShortCircuit 在场`），或至少与 M2 统一；当前 M2/M5 共享 fixture 必然一侧失败。

3. **E8 聚合顺序与 M2 不一致（服务主序 + 根优先 vs 段主序 + 段先根后）**
   - Rust 实际：`strategy_pack.rs:295-322` 外层 `for svc` → 先根 `config.<svc>` → 再 `for section in sections`。
   - M2 实际：`gate0.rs::scan_config` 先 `for section in config_sections_for_platform` 内遍历 4 服务，再根 `config`。
   - 最小反例（已探针，`both` + 2 服务 + 1 根）：Rust 顺序 =
     `config.fourmemeWs.gmgnPreBuy` → `config.flapWs.gmgnPreBuy` → `config.fourmemeWs.gmgnWalletStats` → `config.flapWs.gmgnWalletStats` → `config.gmgnEntryCheck`；
     M2/段主序 = 同段四服务连排后换段，根在最后。研发测试 `input_both` 只断 len=5 + contains，未锁序。
   - 说明：规范 §3.6.3 E8 行文也是“对 section 检查…；并检查根级”；建议按 M2/段主序统一并冻结。

4. **结构化 `violations` 字段大面积缺失，且错误码/结构化信息在 API 出口丢失**
   - 规范 §3.6.4：`violations` 结构化 `{kind, module?, key?, value, field?, path?, legKind?, legIndex?, legId?, message}`；M2 `Gate0Violation` 对 config/service/gang 均填 `path`/`value`/`key`，并导出 `to_json`。
   - Rust 实际：`strategy_pack.rs:80-93, 179-343` 的 E1（key 来源）、E5/E6/E7/E8（path/value）全部用 `Gate0Violation::simple`，字段全 `None`；E2b 的 `factorCheck` 缺席与 signalGate 原因也 `module=None`（M2 对 factorCheck 填 `module:"factorCheck"`）；`Gate0Violation.value` 是 `Option<JsVal>` 而 M2 是 `Option<String>`（JSON 文本）；`Gate0Error` 无 `to_json`。
   - `Gate0Error::into_strategy_error`（L111-113）把 `StrategyError::error(self.message)` 返回，**code 与 violations 被丢弃**：调用 `resolve_strategy_pack_with_gate0` 的上层无法读取 `code='BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY'` 与结构化 `violations`（只能字符串匹配）。M2 `EngineError::Gate0` 保留 code/violations。
   - 另：`assert_startup_gate0`（L617-625）对 `classify_unified_v2` 结果用 `unwrap_or(UnifiedV2Mode::PureCondition)`——隐藏兜底，若分类异常将把非法包当 U3 纯条件放行；应 fail-fast 而非回落。
   - `GATE0_AGGREGATE_HEADER` 在 M5 硬编码字面量（M3 `gate0.rs` 未导出头常量，仅导出 `gate0_jev_module_error_message` 构造逻辑），属第二份文案拷贝；建议 M3 导出 header/格式化片段，三处引用同一函数。

5. **共享归属已现「双实现」**：`richer-backtest/src/gate0.rs`、`config.rs`、`pure.rs`（`stop_loss_hit`/`calculate_buy_amount`）已存在完整第二份实现，且与 M5 `strategy_pack`/`config`/`hard_exit` 在 E3/E4 序、E5 短路、E8 序、violations 形状上**已经分叉**。spec §15.1「单一实现归 richer-engine；`richer-backtest` 只依赖复用不得复制」当前尚未兑现（M2 Cargo.toml 仍无 `richer-engine` 依赖）。本轮不要求 M2 重构，但必须作为阻塞集成项登记，共享 `eng-gate0-*` 交付前先统一（否则 M2-T3 fixture 与 M5-T1 验收互斥）。

---

### B2（P0）`abstract::gate_orchestrator` 未覆盖 spec §5.3 核心副作用：FP 缺 `prebuilt`，`statusUpdate`/`faProjection` 不可达

位置：`rust/crates/richer-engine/src/abstract/gate_orchestrator.rs`

1. **FP 调用 opts 缺 `prebuilt: prep`（且键序首位缺失）**
   - 规范/JS：`AbstractTradingEngine.js:2152-2166` 与 spec §5.3 step 7 明确 `evaluateFactorPreBuy(tokenAddress, meta, context, { prebuilt: prep, ...armClass/armExempt/armAllow/armAdd, pruneInactiveArms:true, trendFactors })`。
   - Rust 实际：`gate_orchestrator.rs:265-290` opts 只有 `armClass/armExempt/armAllow/armAdd/pruneInactiveArms/trendFactors`；已探针确认 keys=`["pruneInactiveArms","trendFactors"]`（无 `prebuilt`）。
   - 后果：`GateServices::evaluate_factor_pre_buy` 签名无 prep 形参。对照 HEAD 已落地的 M3 `buy_point/service.rs:1772-1778`，`evaluate_factor_pre_buy` 若 `opts.prebuilt` 缺失且非 truthy+ok 会走 **non-prebuilt 路径**（再次 settle + pullTicks，且可回落 DB），直接破坏 spec §5.3「取数一次」与「门层零 DB」不变量；若靠 adapter 在对象内部隐式缓存上次 prep，则是隐藏耦合、与 trait 契约不符。研发测试 `FakeServices` 不检查 `prebuilt` 故未暴露。

2. **`dec.statusUpdate` / `dec.faProjection` 被丢弃，编排器既未执行也未暴露**
   - 规范/JS：spec §5.3 step 13 `if (dec.statusUpdate) await _updateSignalStatus(signalId,'failed',dec.statusUpdate)`；`if (dec.faProjection) FA.setFactorPreBuyFactors(tokenAddress, dec.faProjection)`（FP assessed pass 也投影 `{blocked:0,reason:null}`；AF/cheat/BP 拒不得撤销）。
   - Rust 实际：`GateLayerOutcome`（L128-140）只有 `pass/reason/primary/t189_sbw_burst/activation/gate_layer/sections/meta_update`；`evaluate_gate_layer`（L370-433）只取 `pass/primary/sections/reason/t189SbwBurst`。`decide` 返回的 `statusUpdate`/`faProjection` 丢失，调用方无法在不二次调用 `decide`（违反一次决策）的情况下完成终态写与 FA 投影。已探针：kernel 返回 `statusUpdate`+`faProjection`，outcome 无对应字段。
   - 同段还缺：`signalId` 为空时不写 metadata 的 `if (signalId)` 门控（`meta_update` 恒构造，虽调用方可自行判断，但接口未表达）；latency `markActive` 埋点全缺；日志细项全缺（观测项可后置）。

3. **meta.createdAtMs 真值边界**
   - JS `token.createdAt ? token.createdAt * 1000 : null`（0/false/""/null → null，字符串数字会乘）。
   - Rust `gate_orchestrator.rs:207-210` 仅 `JsVal::Number(n) if n.is_finite() => n*1000`，其余 Null。最小反例：`token.createdAt=0` → JS `createdAtMs:null`，Rust `0`；`createdAt:"1700000000"` → JS `1700000000000`，Rust `null`。可观测于传给 `prepareGateLayer` 的 meta 与 fixture。

4. **`GateDecisionKernel` 端口与已落地 factor-checks owner 接口**
   - 63d6098d 快照无 `richer-analysis::factor_checks`（按任务基线无未提交内容；HEAD 随后 `27ceeeec` 已落 owner）。按 HEAD 实际 API：`resolve_activation_val(&JsVal)->JsVal`、`gate_usage_val`、`fp_effective_pass_input(input:{activation,prep,fp})`、`gate_layer_bp_plan(input:{...})`、`decide_gate_layer(input)->Result<JsVal,BpError>`、`build_gate_layer_section(input:{activation,prep,rows,primary,pass,pointTypeInfo})`、`tpa_gate::build_tpa_factors_snapshot_val(tpa)`。
   - 判定：**可经 adapter 对接**（JsVal 对象打包/解包），但当前无任何真实内核集成测试（`m5_gate_orchestrator.rs` 全 FakeKernel/FakeServices），且必须补齐上述 B2-1/2 缺口后才能保持 JS 语义；`tpa_factors_snapshot` owner 返回 JsVal（未 assessed 时可能为 nullish），adapter 需映射到 `Option`。
   - `GateServices::prepare_gate_layer` 未传 `pullTicks`：对照 landed `buy_point/service.rs:996-1017` 通过构造期 `set_pull_ticks` 持有，故端口可对接（adapter 在构造期绑定），但 spec §5.3 opts 字面差异应在冻结说明中注明。

---

### B3（P0）`material_id` URL 规则/正则边界多处与 JS 逐位不一致（已独立 Node/Rust 探针复现）

位置：`rust/crates/richer-engine/src/material_id.rs`（手写 scanner 复刻正则）

| # | 输入 URL | JS `extractNarrativeMaterialId` | Rust 实际 | 根因 |
|---|---|---|---|---|
| 1 | `https://www.youtube.com/watch?v=abc&t=1` | `video:yt:abc` | `video:yt:abc&t=1` | `extract_videos`（L815-830）对所有 YouTube 模式用 `find('?')` 截断；JS watch 正则 `[^&]+` |
| 2 | `https://www.youtube.com/watch?v=abc?x=1` | `video:yt:abc?x=1` | `video:yt:abc` | 同上（反向差异） |
| 3 | `https://vveib.com/x` | `web:vveib.com/x` | `None` | `is_weibo`（L318-344）漏掉 JS 必需的 `o/0`（`vveib[o0]` / `vveibo\d*`），误分类为 weibo 后无法 extract，又不在 websites 桶 |
| 4 | `https://vveib0123.com/x` | `web:vveib0123.com/x` | `None` | `is_weibo` 把 `[o0]` 后任意数字也接受（JS 第二臂只认 `o` 后数字） |
| 5 | `https://www.douyin.com/foo/123/bar` | `video:dy:123` | `None` | `extract_videos` douyin 泛匹配（L855-864）只取最后一个 `/` 后数字；JS `/douyin\.com\/.*\/(\d+)/` 可跨段 |
| 6 | `https://www.douyin.com/foo/123/?x` / `.../123/bar/` | `video:dy:123` | `None` | 同上 |
| 7 | `https://www.tiktok.com/video/123` | `null` | `video:tt:123` | L884-891 仅找 `/video/`，缺 JS 的 `tiktok.com/@…` 或 `tiktok.com/.*/` 前缀约束 |
| 8 | `https://www.bilibili.com/video/BVabc-def` | `video:bili:BVabc` | `video:bili:BVabc-def` | `word_dash` 把 `-` 纳入 BV 捕获；JS `[\w]+` 不含 `-` |
| 9 | `https://weibo.com/123/abc-def` | `wb:abc` | `wb:abc-def` | 同上（L990-1000 用 `word_dash_prefix_len`；JS `(\w+)`） |
| 10 | `https://www.xiaohongshu.com/explore/abc-def` | `xhs:abc` | `xhs:abc-def` | 同上（L1010-1030） |
| 11 | `https://example.com/a/../b` | `web:example.com/b` | `web:example.com/a/../b` | `parse_url` 不做 WHATWG URL path 归一（`..`/`.`/百分号/IDN 等）；JS 用 `new URL()` |
| 12 | `https://a.com/x\u00A0y` / `.../x\fy` | URL 在 NBSP / `\f` 截断：`["https://a.com/x"]` | 整串含 NBSP/FF：`["https://a.com/x\u00A0y"]` | `is_url_ws`（L66-68）只含 ` \t\r\n<>"`，不含 JS `\s` 的 `\f`/`\v`/NBSP 等 |
| 13 | `https://instagr.am/p/aaa?u=https://instagram.com/p/bbb` | `ig:aaa` | `ig:bbb` | `extract_other` instagram 固定先扫 `instagram.com/` 再 `instagr.am/`，未按 JS 正则在整串中最左匹配 |
| 14 | 大小写混合 URL 的 weibo 文章 / 小红书 / 微信提取 | JS 提取正则无 `i` flag（除分类器外多数无 i）→ 大小写不符时失败 | Rust 多处 `ci_find` 大小写不敏感 → 误提取 | `is_weibo_user_profile`、`extract_other` weibo/xhs/weixin、`is_weibo`、`dy` user_profile、`b23.tv` 等 i flag 不一致 |

补充：`extract_all_urls` 的递归深度/Set 去重/尾标点裁剪（`.,;:!?)>`）与 JS 一致；Twitter tweet/community/account（含 `i/web/status` 故意不提取的 quirk）、image/DEX/非独立域黑名单、priority 1→2→2.5→3→4→5、Locale 前缀归一与尾斜杠裁剪主路径一致。但上表足以否证「逐位对拍」；研发测试 `m5_material_id.rs` 只覆盖了通例，未覆盖任何上述边界。

---

### B4（P1）`hard_exit` 策略文案数值格式化与 JS `toFixed` 不一致；NaN 兜底缺失

位置：`rust/crates/richer-engine/src/abstract/hard_exit.rs`（`no_buy_exit_strategy` L453-470、`slam_no_cover_exit_strategy` L472-483、`post_fill_*` 等）

- Rust 使用 `format!("{:.1}/{:.3}/{:.2}/{:.0}")`（IEEE 偶舍入），JS 使用 `Number.prototype.toFixed`（对精确二进制值 half-up 等规则）。
- 已探针复现：
  - `no_buy_exit_strategy(Some({elapsedMs:2250, cumBuyBnb:0.01}))`：JS `成交后 2.3s 累计外部买 0.010B`；Rust `成交后 2.2s …`
  - `slam_no_cover_exit_strategy(Some({sellBnb:0.125, dropPct:-15.25, cover:0.125}))`：JS `砸0.13B/跌15.3%/承接13%`；Rust `砸0.12B/跌15.2%/承接12%`
  - `no_buy_exit_strategy` hit `cumBuyBnb=NaN`：JS `Number(NaN || 0).toFixed(3)` → `0.000`；Rust `NaNB`
- 同根问题：`token_pool.rs::fixed1`（L1182-1190）用 `{:.1}`，`getTokensToRemove` 的「观察/监控超时」文案在 `.05` 尾边界（如 2.25 分钟）与 JS `toFixed(1)` 不符；该模块文件头注释也承认 ties 未处理。建议在 `richer-core::js` 提供 JS `toFixed` 等价实现并全引擎复用，而非各处 `format!`。

---

### B5（P1）`ledger`（PortfolioManager/Tracker/Calculator/IPortfolio）与 JS 语义/形状偏差，组件缩水

位置：`rust/crates/richer-engine/src/ledger/{mod,calculator,tracker,interface}.rs`

1. **`executeTrade` 一次成功调用只建 1 个快照 / 丢 `snapshot_created` 事件，JS 建 2 个并转发事件**
   - JS `PortfolioManager.executeTrade` 成功分支 `emit('tradeExecuted', {..., portfolio: await getSnapshot()})` 后 `return {..., portfolio: await getSnapshot()}` —— `getSnapshot` 每次 `updatePositionsValue + createSnapshot`，一次成交产生 **2** 个快照（每次 `tracker.emit('snapshot_created')` 且 PM 构造时转发到 `this.emit`）。
   - Rust：只 `create_snapshot` 一次（`ledger/mod.rs:614-630`）；探针：create 后 1、buy 后 **2**（JS 应为 **3**）；PM events 只有 `["portfolio_created","tradeExecuted"]`（JS 还会先有 `snapshot_created`；成交后还有多次 `snapshot_created`）。`PortfolioTracker` 内部保存了 `snapshot_created` 事件但 PM 不转发，也未实现 `value_changed`（>0.1% 阈值）。
2. **`portfolio.lastUpdated` 交易后不更新**：JS `recordTrade` 对成功/失败都 `portfolio.lastUpdated = Date.now()`；Rust 成功与失败路径均未写 `last_updated_ms`（探针：创建 1000，成交后仍 1000；JS 会推进）。`Portfolio::to_json` 也缺 JS portfolio 对象中的 `trades`、`status`。
3. **`tracker.createSnapshot` 时间戳忽略 `metadata.backtestTime/historicalTime`**：JS `const timestamp = metadata.backtestTime || metadata.historicalTime || Date.now()`；Rust `tracker.rs:80` 恒 `clock.now_ms()`（探针：config.backtestTime=555 仍得 3000）。且 JS 快照形状含 `id/totalValueChange/totalValueChangePercent/positions(数组)/blockchain/performance/metadata(子集)`；Rust `PortfolioSnapshot` 为简化 `{portfolioId,timestamp,totalValue,cashBalance,positions(map),metadata(原 config)}`。若 M2/M6 依赖快照字段会直接失配。
4. **`updatePositionsValue(priceData)` 对 0/falsy 价格处理相反**：JS `if (priceData && priceData[address])` 要求 truthy，0/NaN 不覆盖；Rust `update_positions_value` 只要 key 存在就覆盖（探针：price=0 覆盖 `currentPrice` 为 0 且 `totalValue` 下降）。DB/回测若传 0 占位会与 JS 不同。
5. **`PortfolioCalculator` / `IPortfolioManager` 缩水到占位级别**：JS Calculator 20+ 方法（估值、配置、performance/risk/VaR/Sharpe/价格缓存等）Rust 仅 3 个函数；JS `IPortfolio.js` 425 行 30+ 方法＋事件契约，Rust trait 仅 3 个方法；`PortfolioTracker` 缺 `maxSnapshots=1000` 上限、`getLatestSnapshot`/`calculatePerformance`/`generateSnapshotId`/存储适配层等。spec §15.1/§15.2 冻结表将 `ledger`（M2-T7 / M5-T6）标为共享完整模块；当前应明确为「PM 核心子集已落，Calculator/Tracker/IPortfolio 待补/不得宣称接口冻结」。
6. 小项：`set_initial_positions` 的 `pnl` Rust `unwrap_or(Null)` 保留 `0/""/false`，JS `pnl || null` 归 null；`executeTrade` 失败 trade 的 JS `recordTrade` 更新 lastUpdated（同 2）；`clamp_sell_to_held` 统一用除法 `(sell-held)/held<=1e-9`，`_liveRecordTrade` 一致，但 `_loadHoldings` 原文是 `(sell-held) <= held*1e-9`（spec §7.2/§8.1），Decimal 20 位极端量级下可能边值不同，建议按调用点区分或证明等价。

---

### B6（P1）`entities` / `RoundSummary` 的「缺失≠null、truthy、日期类型、形状」偏差

位置：`rust/crates/richer-engine/src/entities/{trade,trade_signal,experiment,round_summary,mod}.rs`

1. **`Experiment::to_json` 时间字段输出毫秒数字，JS 输出 `Date`（JSON 化后为 ISO 字符串）**
   - 探针：`Experiment::from_js({experimentName:"E"}, clock=1000).to_json()["startedAt"]` = `Number(1000.0)`；JS `startedAt` 是 `Date` 对象（`toJSON` 经 JSON.stringify 得 `"1970-01-01T00:00:01.000Z"`）。`stoppedAt/createdAt` 同。M6 展示/接口若直接消费会类型失配（spec §9.5 明确 `toJSON` 为展示用、脱敏规则一致）。
2. **`Experiment.stats` 真值**：JS `experimentData.stats || null`（0/false/""→null）；Rust `unwrap_or(Null)` 保留 0/false/""（探针：`stats:0` → `Number(0)`，JS `null`）。`tradingMode`/`experimentName` JS 保持 `undefined`，Rust 统一为 `Null`。
3. **`Trade` 构造 truthiness/null 语义偏差（任务重点「缺失≠null≠undefined」）**
   - `isVirtualTrade`：JS `data.isVirtualTrade !== undefined ? data.isVirtualTrade : true`（`null` → 保留 null；`0/""` 原样）；Rust `from_js` `Some(Null) => false`、其他非 bool→`js_truthy`（`null`→false、0→false、1/"yes"→true），类型被压成 bool。
   - `success`：JS `?? false`（`0/1/"yes"` 原样保留）；Rust 压成 bool。
   - 缺失键：`experimentId/tokenAddress/tokenSymbol/inputCurrency/outputCurrency/...` JS 为 `undefined`（JSON 序列化键消失、insert 省略列）；Rust 恒为 `Null`（显式 NULL）。`Trade::to_database_format` 恒输出全 19 键；fixture 若按 `$jsUndefined` 对拍会不一致。
   - `metadata`：JS `data.metadata || {}`（非空数组/字符串 truthy 原样保留）；Rust 仅 object 保留，其余归 `{}`。
   - 日期：`parse_date_ms` 失败回落 `clock.now_ms()`（隐藏兜底）；JS `new Date(badString)` 为 Invalid Date，`toISOString()` 抛 RangeError（`fromDatabaseFormat` 的 `createdAt: new Date(null)` JS 是 epoch 0，Rust 回落 now；探针：`Trade::from_database_format({created_at:null})` → 777 vs JS 0）。
   - `executed_at` invalid date Rust→null，JS 抛错。
4. **`TradeSignal`**
   - `executed` JS `|| false` 保留 truthy 原值（1/"x"）；Rust 压成 bool。
   - `mark_as_executed(tradeResult)`：JS 仅 `if (tradeResult)`；`tradeResult.trade || null`（falsy 0/""→null）；Rust `Some(Value::Null)` 仍写入 `tradeResult`（探针：`Some(null)` 产出 `{success:null,trade:null}`，JS 不变）；`trade:0` 保留 0（探针）而 JS 归 null。
   - `action`：JS `data.action || data.signalType?.toLowerCase()`（非字符串 signalType 会 TypeError）；Rust 非字符串 signalType 回落 Null，不一致（边缘）。`metadata` 同 Trade 非 object 归 `{}`。
5. **`RoundSummary` 并非「parity stub」，方法与 `roundData` 形状均偏离 JS**
   - JS 构造后 `roundData = {timestamp:null, loopCount:0, tokens:new Map(), portfolio:null, signals:[], collectorStats:null}`（键序固定），`startRound(loopCount)` 重置同结构 + `timestamp=new Date()`；`recordSignal(tokenAddress, signal)` 存 `{tokenAddress, signal}`；`recordSignalExecution(tokenAddress, executed, reason)`；`recordTokenIndicators(...)` 写 `tokens` Map。
   - Rust `RoundSummary::new` 的 `round_data` 为空 Map（`get_round_data()` 返回 `{}` 而非 JS 六键结构）；`start_round(now_ms)` 写 `startedAt`（JS 为 `timestamp` Date + `loopCount`）；`record_signal` 只收一个 Value 且 push 原值；`record_signal_execution` 只收 Value；`record_token_indicators` 写 `tokenIndicators` 键（JS 写 `tokens` Map）。虽然四引擎现路径只构造/不写字段，但 spec §9.5 明确「RoundSummary ... Rust 按 parity 逐位复刻」，当前只做到「没有 totalSignals 等属性」，方法级与初始形状不 parity。
6. `validate()`（Trade/TradeSignal/Experiment）与 `Trade::toJSON/fromVirtualTrade/fromLiveTrade`、`Experiment::getSummary` 等未实现；若切片范围仅引擎写行可接受，但需在报告中明确为后续边界（特别是 web/M6 会需要）。

---

### B7（P1）`premise` 冻结接口未落全 + owner 边界/重复类型；`hard_exit` 常量双份

位置：`rust/crates/richer-engine/src/abstract/{premise,hard_exit}.rs`；对照 spec §15.1 冻结表 & §3.7 S6

1. **`abstract::premise` 冻结接口表要求 `arm/observe/confirm_gate/overdue/undo/yields`**，当前仅纯判定 helper（`premise_overdue`/`premise_observe_verdict`/`premise_arm_spec`/`premise_leg_yields`/`premise_type_of_confirm`/`premise_confirm_condition`/`premise_confirm_gate_outcome` 及日志常量）。缺：
   - `_premiseArmAtFill` 实际调用 `FA.setEntryPremise / clear`（无 premise 时清）；
   - `_premiseObserve` 的 `markEntryPremiseChecking` 返回 false→`none` 分支（`premise_observe_verdict` 直接返回 `Holds`，调用方必须二次处理，且表结构未表达该回退）与 `confirmEntryPremise` 写；
   - `_premiseConfirmGate` 编排（分类确认类型 policy → `stripConfirmGateSkipArms` → proxy no-op 遮罩/不写信号不记触发 → `_gateLayerEvaluate` → pass/fail 写 `markEntryPremiseFailed`/`confirmEntryPremise` → finally `releaseEntryPremiseChecking`）；
   - `_revertPremiseRound`（`TokenPool::removeLastCompletedPair` + `FA.revertEntryAnchors`）；
   - `_premiseThrottleUnanchor`、`_premiseTypeOfConfirm`/`_premiseConfirmLegStrategy`、`_scanPremiseExit`。
2. **owner/依赖缺口**：spec §15.1 说 `premise.rs` 依赖 `richer-strategy::entry_premise`（`createPremiseEvaluator` 条件求值归 M3 owner）；`richer-strategy` 当前只有类型/注册表/leg 解析，**无 evaluator**。M5 以调用方注入 `holds: bool` 代替，尚未登记 divergence/后续 owner 任务；若不尽快在 `richer-strategy` 落 `createPremiseEvaluator`，后续 buy_path 很可能在引擎内自写一份，形成双实现/语义漂移。
3. **重复类型**：M5 `PremiseLegRuntime` 与 M3 `richer_strategy::strategy::PremiseLegIds` 字段完全同构（`premise_leg_ids/leg_type_by_leg_id/confirm_leg_ids_by_type`），无转换构造函数，调用方需手工搬运；建议直接复用 `PremiseLegIds` 或给单一 From，避免双份真相。
4. **`hard_exit` 硬编码 FA 单一真相源常量**：`FIRST_BLOCK_BUYER_EXIT_DOWNTREND`、`MM_NO_BUY_EXIT_MIN_WAIT_MS/WINDOW_MS/MAX_BUY_BNB`、`SLAM_NO_COVER_TYPES`（10 项）、`POST_FILL_WASH_MIN_PAIRS/MAX_PROFIT_PCT`、`POST_FILL_RT_WAVE_MIN_COUNT/MAX_PROFIT_PCT/WINDOW_MS` 在 `hard_exit.rs:27-59` 字面量复制；spec §6.5 明确「参数单一真相源=FA 静态属性，不得在引擎硬编码」。当前 `richer-fa` 未导出这些常量（grep 无），需登记 M1/FA owner 导出后 `hard_exit` 改为引用；否则后续调参必分叉。（`MARKET_MAKER_BUY_TYPES` 已正确引用 `richer_core::fa_shared_constants`。）

---

## 3. 非阻断发现与建议（Non-blocking）

### 3.1 配置解析边界（`config.rs`）

- **`buy_amount_for` manualAmountBnb**（L453-459）：JS `Number.isFinite(signal.manualAmountBnb) && >0` 只认 number；Rust `to_js_number` 接受数字字符串/布尔。探针：`manualAmountBnb:"0.3"`（有 cards=4）JS 回落卡牌金额 `0.05*4=0.2`，Rust 返回 `0.3`；`manualAmountBnb:true` JS 忽略，Rust 返回 `1`。应限制 `Value::Number`（或复用 M1 core 的 `Number.isFinite` 语义）。
- **`parse_external_market_config` retryIntervalMs**（L549-559）：JS `Number.isFinite(cfg.retryIntervalMs) && >=1000` 只认 number；Rust 用 `to_js_number`。探针：`"5000"` → Rust `5000`，JS `15000`。`drawdownSellPct` 的 `Number()` 语义正确（数组 `[25]` 会像 JS 一样？Rust `to_js_number(Array)` 返回 NaN 而 JS `Number([25])=25`，也建议用与 JS 一致的值转换或拒绝数组）。
- `parse_trade_amount` / `parse_initial_balance` 对非 number 输入做了数字化（JS 保留字符串原值）；`buy_amount_for` 的 `cards` 也数字化了 JS 保留的原始类型（正常路径 strategy cards 已归一化为 number/'all'，低风险）。`WSEngineConfig.buy_signal_*` 缺省用 `NaN` 表示“未配置”，与 M1 `BuySignalThrottle::new(None)` 的默认 3000/5/0 可兼容，但后续接线务必传 `Some(cfg.… )` 且确认 `NaN→default` 生效。
- `parse_external_market_config` 对 `enabled: 0/'false'/缺段` 均 true 已符合 OQ-M5-12；drawdown 非法文案与 JS 模板一致。

### 3.2 `token_pool.rs`

- `PoolToken::to_json`（L341-451）缺 JS `poolData` 的 `buyDecision` 与 `klineData` 键（`PoolToken` 无 `kline_data` 字段、`buy_decision` 未输出）——若 `eng-pool-pm-*` 锁 poolData 键集会失败；建议补齐或明确只锁引擎消费字段。
- `add_token` key 对非字符串 truthy `chain`（如数字 `56`）处理为 `-bsc`，JS `${token}-${chain || 'bsc'}` 为 `-56`（探针确认）；`to_json().chain` 缺省为 `null` 而 JS 构造为 `undefined`。`created_at` 字符串 JS 原样存字符串、Rust 转 number。
- `cleanup_inactive_tokens` 入参只能是 `HashMap<token, f64>`：JS `factorResultsMap.get(token)` 存在但 `earlyReturn===undefined` 时 `undefined >= 5` 为 false → 标 inactive；Rust 无法表达（本引擎未调用，低风险）。
- `stagnationCheck.priceChangeThreshold:null`：JS `null !== undefined` 保留 null（比较时转 0）；Rust 当缺省 1.0。
- `is_price_stagnant` 最近 10 点 `p0.max(1e-15)` 对 NaN 与 JS `Math.max(NaN,..)` 不同（低风险）；`sold_at=NaN` 时 Rust 不判超时，JS `NaN ?` falsy→Infinity 会移除。
- `fixed1` 舍入同 B4；`parse_float_prefix` 对 `"Infinity"` 得 NaN→0，JS `parseFloat("Infinity")||0=Infinity`；`parse_int_prefix` 大数溢出 i64→NaN→0，JS 返回大 double。

### 3.3 `status.rs`

- `stats_check_due`（L646-654）：JS `if (!this._lastStatsTime || now - last >= interval)` 中 `last=0` 或 NaN 视为未初始化→到期；Rust `Some(0.0)` 走 `now-last>=interval`（探针 `last=0,now=0` → Rust false、JS true）。`interval=Infinity,last=None` JS true / Rust false。
- `build_portfolio_snapshot_row` 的 `js_string_or_zero` 对 JSON 数字用 `n.to_string()`：探针 `{totalValue:5.0,cashBalance:2.0}` 得 `"5.0"/"2.0"`，JS `String(5)="5"`；实际 PM 适配器传字符串时不受影响，但纯函数契约应规范化 `js_number_to_string`。
- `parse_signal_indices` 超长数字溢出 i64 丢弃（JS 得大 double 并纳入 Set）；`build_metadata_update` 对数组型 `additionalMetadata` 报错（JS typeof object 接受）；`merge_metadata` 对非 object current 丢内容（DB metadata 为对象，低风险）；`SignalRowCache::register` 对数组 row 不入缓存（JS typeof object 会入）；`commit_metadata` 未在缓存层白名单过滤 `direct_fields`（调用方传 `build_metadata_update` 的字段即安全）。

### 3.4 `support/observation.rs`

- **`validate_observation_row` 对空/缺失 `action` 重复报两条相同错误**（L444-449）：`if !truthy(action)` 与 `if !matches!(action, "buy"|"sell"|"hold")` 分别 push；JS TradeSignal.validate 是 `if (!this.action || !['buy','sell','hold'].includes(this.action))` 单条。探针实际错误串：`观察信号行校验失败: action must be buy, sell, or hold; action must be buy, sell, or hold`。
- `evaluate` 返回 OBSERVE 行后未自动 `validate`（由调用方负责；engine 切片须先 `validate_observation_row` 再保存并复刻 `_save` 失败 warn「观察信号落库失败（丢该行不回滚）| …」；否则 validate 错误文案会与 JS 不同）。
- `init` 开头 `states.clear()`：JS 不显式清（仅构造一次；失败后引擎置 null 不重试同一实例）；`token_address` 为 null/missing 时 Rust Map key 用 `"null"/"undefined"` 字符串，JS Map key 为 null/undefined 值本身（边缘）。
- `from_ws_merged` 路径与 traders-live §4.10.6.1 的 `{...wsMerged.observationSignals}` 等价；`observation_enabled` 严格 `Bool(true)` 正确；配置错误文案与 JS 一致（已验证字符串数字/小数/null 等）。

### 3.5 `latency.rs`（spec §15.2 T8 标为可选，但仍建议修）

- `mark` 应 keep-first（JS `if (marks[name] == null)`）；Rust `mark`（L56-60）用 `insert` 覆盖，探针：先后 10/20 得 `20`（JS 得 `10`）。`mark_active` 已是 keep-first。
- key 未 lowercase（JS `keyOf` lower）；`begin("0xAbC")` 后 `entry("0xabc")` 为 None。
- 缺 `noteTick`/`noteFire`/pendingFire snapshot、`finish` 返回 `{v:1,kind,outcome,platform,signalId,startedAt,finishedAt,elLag99Ms,marks}` 并从 active 移除、`getActive`、`summarize` 实际增量摘要（Rust `summarize` 只返回 entry 数）、`reset` 语义；无 active/ticks 上限裁剪。仅观察不进决策，非阻断。

### 3.6 `factor_adapter.rs`

- `ConversionCounter::assert_one_per_frame` 只检查已完成帧；若调用方仅 `record_conversion`×2 不 `end_frame`/`begin_frame` 仍返回 Ok（当前帧未校验）。`EvalFrame::from_fa_fire_map` 不自动 `begin_frame`，每帧一次依赖调用方纪律。建议 `assert_one_per_frame` 同时检查当前 open frame（或文档明确只校验 completed）。

### 3.7 `lock.rs` / `tx_seen.rs`

- `lock.rs`：`acquire` 对非 `AlreadyExists` 的 `FsWriteError::NotFound` 自造 `"ENOENT: lock write failed"`（JS 直接抛底层错误）；`release` 对 `AlreadyExists` 当 Ok（实际不应出现）；异常非字符串/超大 pid 等由 Rust 类型约束。核心 3 轮/自愈/文案经测试与 JS 逐字核对一致。
- `tx_seen.rs`：`TxSeenWait::expire()`（非 JS API）resolve 后未调用 Driver 清 timer，`pending_timers` 会留条目至到期；`notify` 对 `""` 判空等价 JS `!txHash`；`wait_for` 未处理 setTimeout 同步回调竞态（当前 Manual/Scheduler 异步，低风险）。核心接口名/大小写/唤醒/超时/计数正确。

### 3.8 `abstract::hard_exit` 其他小项

- `no_buy_exit_strategy` 的 desc 在 `hit=None` 时依赖调用方另传 `stats_elapsed/stats_cum`；JS 内部会查 FA `getPostFillBuyStats`；集成时须确保传入真实 stats，否则文案变「成交后无新买盘」。
- `premise_observe_verdict` 的 `Holds` 未表达 `markEntryPremiseChecking` 返回 false→`none`（见 B7）。
- `first_block`/`noBuy`/`postFill*` 的 `HardExitView` 方法接受 `Option<f64>` 等与 FA 方法签名匹配；`first_block_buyer_exit` 生产 impl 传 `None` as-of（读锁存），与 JS 一致。
- `classify_exit_kind` 与 JS 8 分支逐字核对一致（含 `fallLegSec`+MM 前缀优先 `mm_exit`、`isProfitLockExitCondition`、noBuyExit 特例）；`leg_condition_text` 委托 M3，无重复。

### 3.9 测试卫生

- 2 条测试目标 warning（unused import `FactorValue`、unused mut）；`experiment.rs` 末尾两个 `#[allow(dead_code)]` 占位 helper 建议删除。

---

## 4. 切片边界、归属与接口判定

| 问题 | 判定 |
|---|---|
| 未落盘模块（T2 lifecycle、T3 signals/buy_path/fp_retry、T4 sell_path、T5 scans/external/hard_exit 运行时、T6 virtual/recover、T7 live/traders/support 其余、T8 Gate0 接线/collector hooks、T9 fixtures/coverage） | **属既定的后续切片边界，本轮不要求**；但提交/`lib.rs` 不能表述为「全部 abstract 模块已落」——当前 `abstract/*` 六个模块中 `premise`/`gate_orchestrator` 均有接口/语义缺口（见 B2/B7），`ledger` 内部组件缩水（B5），不能签收为「已冻结可被 M2 直接复用」 |
| 已分切片是否与 §15/§16 相符 | §15.1 授权路径：`traits.rs`/`factor_adapter.rs`/`config.rs`/`abstract/*`（六个冻结路径）/`ledger/*`/`token_pool.rs`/`entities/*`/`lock.rs`/`tx_seen.rs`/`latency.rs`/`support/observation.rs` 均对齐 ✓；**例外 `src/material_id.rs` 位于 crate 根，不在 §15.1 授权扩展路径（abstract::* / engine::* / traders::* / support::*）**，建议移入 `support::material_id` 或补冻结树（语义本身属 §8.5 B7 / M5-T8 范围）。§16 的 framework/fixtures（`rust/fixtures/engine`、`eng-*` 等）尚未交付（T9）。 |
| `material_id` 是否属本切片 | 语义属 M5（§8.5/B7/M5-T8）；当前仅提取 helper（规则不完整 B3），**`saveToken` 自动提取写列、23505 容忍返回 true、`_handleNewToken` 不因 false 早退** 未在本切片出现（`TokenRepo::save_token` 仅 trait 定义），属后续数据层/engine 接线，需在 T8 交付并锁 fixture |
| `observation` 是否属本切片 | 是：`richer-engine::support::observation` 为 §15.1 K4 冻结路径（traders-live §4.10.6.1/Lead B3）；核心配置/判定/行形状/init 已落且主路径 PASS；**引擎构造 + `enabled===true` + try/catch（`_observationService=null` + error 日志「观察信号机制启用失败，本次不启用: …」）、`evaluate` 挂点（买腿分支 `_scheduleDebouncedBuy` 之前）、`_save` fire-and-forget 与失败 warn、validate 调用** 尚未落（后续 engine 切片），需按 spec 补齐并做 zero-call spy |
| `r#abstract` 命名 | Rust 关键字 `abstract` 必须 raw ident（`pub mod r#abstract;`），语义路径仍为 spec 的 `richer-engine::abstract::*`；消费者源码须写 `richer_engine::r#abstract::…`（M2/M5 测试已如此）。不构成偏离，但需在 M2/接口文档注明，避免误以为可写裸 `abstract` |
| `premise`/`hard_exit` 临时落点 owner 冲突 | 文件归属 `richer-engine::abstract::*` 正确，无跨 crate 文件冲突；需登记的收口项：① `richer-strategy::entry_premise` 缺 `createPremiseEvaluator`（M3 owner）→ M5 暂用 `holds: bool` 注入，须由 M3 落地后接线或登记 divergence；② `PremiseLegRuntime` 与 `PremiseLegIds` 重复类型；③ `hard_exit` 硬编码 FA 常量须 M1/FA 导出后改引用（B7） |
| 对 `richer-analysis` WIP 依赖风险 | 目标快照 `63d6098d` 内无 `factor_checks`（可编译）；`gate_orchestrator` 仅依赖自建 `GateDecisionKernel` 端口，测试全 fake，**无真实 M3 内核集成/对拍**。注：当前 HEAD（`27ceeeec`，晚于目标提交）已落 factor-checks owner，实际公开 API 为对象式 `*_val/input` 函数（`resolve_activation_val/gate_usage_val/fp_effective_pass_input/gate_layer_bp_plan/decide_gate_layer/build_gate_layer_section`），与 M5 Kernel 方法形态不同，需 adapter；且 HEAD 的 `buy_point/service.rs::evaluate_factor_pre_buy` 会读取 `opts.prebuilt`，若保持当前 B2 缺口将退到「非 prebuilt / DB fallback」路径。 |
| 与 M2 共享现状 | M2 (`richer-backtest`) 已存在自己的 `gate0.rs`(738)/`config.rs`(484)/`pure.rs`(`stop_loss_hit`/`calculate_buy_amount`) 实现且未依赖 `richer-engine`，与 spec §15 单一实现冲突；并已与 M5 实现产生语义分叉（B1）。需 PM/Lead 安排 M2 切换薄消费或明确过渡期与 fixture 归属。 |

---

## 5. 测试覆盖评价（针对 96 tests）

- **优点**：静态扫描、Gate0 文案/U1-U3、orchestrator 调用序/usage 裁剪/TPA 惰性/deferWriteRow、hard_exit 阈值边界、status 键序/Clock 次数、lock/tx_seen、material_id 通例、observation 真值表/分页、ledger 费用/精度、entities 行键序均有零 DB 测试；测试命名/注释清楚。
- **缺口（对应上述阻断项）**：
  1. 无共享 `eng-gate0-*` fixture / 与 M2 `gate0.rs` 对拍；未测多腿 E3/E4 交错、E5 双命中、E8 both 多服务顺序、violations 结构化字段；
  2. orchestrator 测试未断言 FP `prebuilt`、未断言 `statusUpdate/faProjection`、未接真实 factor-checks；
  3. material_id 未含任何查询参数 `&`、`?`、连字符、多段路径、`vveib*`、URL 归一、Unicode 空白、多域名样例；
  4. hard_exit 未测 `.toFixed` 舍入尾与 NaN 累积；
  5. ledger 未测 JS 的双快照/事件转发/lastUpdated/backtestTime/priceData=0；未测 Calculator/Tracker 形状；
  6. entities 未测 invalid date、`isVirtualTrade:null`、`stats:0`、`Experiment.to_json` 日期类型、`Trade::from_database_format(created_at:null)`、`RoundSummary` 初始形状；
  7. observation 未测空 action 校验；config 未测 `manualAmountBnb` 字符串/布尔与 retryIntervalMs 字符串；latency 无测试（可选）。

---

## 6. 后续切片/关闭条件清单

**关闭本轮阻断所需（在进入 M5-T3/T4 或 M2 复用前）**：
1. 统一 Gate0（B1）：按 §3.6 重排 E3/E4 逐腿、E5 聚合不短路、E8 段主序/统一根位置；补全 violations 结构化字段与 `Gate0Error` 保留 code/violations 的返回通道；去掉 `assert_startup_gate0` 的 `unwrap_or(PureCondition)`；与 M2 统一/回收 `richer-backtest::gate0`（及 config/pure 重复）或登记明确过渡 + 共享 `eng-gate0-*` 对拍。
2. GateOrchestrator（B2）：`evaluate_factor_pre_buy` opts 恢复 `prebuilt: prep`（首位）并与 M3 landed `evaluate_factor_pre_buy` 对拍确认只取数一次；`GateLayerOutcome`/编排器补 `statusUpdate`/`faProjection` 交付或通过注入端口执行（+ `signalId` 门控）；修 `createdAtMs` 真值；补真实 `factor_checks::gate_layer` adapter 集成测试（≥ 代表 policy/取数失败/门拒/重评不覆写 pointType；后续 T3 全量）。
3. material_id（B3）：按 JS 正则逐条修：watch `[^&]+`、YouTube 其它 `[^?]+`、douyin 跨段、tiktok 前缀、bilibili/weibo/xhs 字符类不含 `-`、weibo 变体域名、大小写 i flag 清单、多域名最左匹配、URL path 归一（至少 `..`/`.`/端口、或仅接受可确定等价输入并测试）、JS `\s` 集合；加入上表全部反例测试；并考虑移入 `support::material_id`。
4. hard_exit（B4）：实现 JS `toFixed` 语义（建议 `richer_core::js` 单一 helper，供 hard_exit/token_pool 等复用），修 `Number(h.cumBuyBnb||0)` NaN 兜底；FA 常量导出后改为引用。
5. ledger（B5）：PM 成功路径对齐 JS 两次 `getSnapshot` 与事件转发/`lastUpdated`；tracker 时间戳 `metadata.backtestTime || historicalTime || clock` 与快照形状/上限/事件；`updatePositionsValue` priceData truthy；补齐或明确降级的 Calculator/Tracker/IPortfolio 接口并同步冻结表/后续 T6/T7。
6. entities（B6）：Experiment `to_json` 输出 Date/ISO 兼容表示、`stats || null`；Trade/TradeSignal `??/||` 与缺失/null 区分（确定 Rust 数据库映射策略并在 fixture 声明）；invalid date 行为（抛错或显式拒绝）；`mark_as_executed` 真值/None 语义；RoundSummary 初始 `roundData`/方法签名按 JS 对齐（或登记 divergence，因引擎不写字段可降级为「仅构造」但需删掉误导性非 parity 方法或改正）。
7. premise/hard_exit owner 收口（B7）：与 M3 owner 落 `createPremiseEvaluator` 并接 `_premiseArm/Observe/ConfirmGate/Scan/Revert` 编排；合并 `PremiseLegRuntime` 与 `PremiseLegIds`；登记 FA 常量导出任务。

**非阻断一并修**：config 数值真值（manual/retryInterval）、TokenPool to_json 键/chain/阈值、status stats=0/数值字符串、observation 空 action 校验、latency keep-first/lowercase、factor_adapter 当前帧断言、测试警告、dead_code helper。

**后续切片（完整 M5 剩余）**：T2 lifecycle/config/Gate0 engine 集成；T3 signals/buy_path/fp_retry/T110/门层真实接线；T4 sell_path/确认窗/卡/轮账本；T5 hard_exit 运行时/scans/external/graduation；T6 virtual/recover；T7 live/traders/manual/support 其余（crypto/executors/telegram/event）；T8 corpusEnrich boundary/saveToken/collector hooks/零调用矩阵；T9 fixture harness/coverage 29/7/119/490 差集=0 + 全量点对拍。

---

## 7. 验证环境与命令留痕

- 快照：`rm -rf /tmp/richer-m5-qa && mkdir -p /tmp/richer-m5-qa && git archive 63d6098d | tar -x -C /tmp/richer-m5-qa`
- 引擎测试：`source ~/.cargo/env && cd /tmp/richer-m5-qa/rust && CARGO_BUILD_JOBS=2 cargo test -p richer-engine --offline` → 96 passed / 0 failed；日志 `/tmp/m5-engine-test.log`
- 工作区：`cargo check --workspace --offline`、`cargo test --workspace --offline` → rc=0，887 passed / 0 failed / 3 ignored；日志 `/tmp/m5-ws-test.log`
- 临时探针：`/tmp/richer-m5-qa/rust/crates/richer-engine/tests/qa_probe_tmp.rs`（运行后已删除，快照恢复原状；工作树未被修改，仅新增本报告文件）
- JS 探针：`node --input-type=module` 直调 `src/narrative/utils/material-id-extractor.mjs` / `url-classifier.mjs`；`node -e` 对 `toFixed` 与 `String(number)` 行为取样
- 未 commit；未改代码/spec/fixtures；未删除任何实验/数据。

---

## 8. 复验 2（`86701f3b`）：B1–B7 闭合复验与独立对拍

- 复验对象：`86701f3b`（`fix(rust-engine): M5 core slice QA B1-B7 (Gate0, orchestrator real kernel, material_id, js toFixed, ledger, entities, premise)`）；当前 HEAD `1f89ae8a` 之后另含 M6 W1 修复 `d1be4c06` 与 M3 QA 文档提交，但不影响本快照；快照：`rm -rf /tmp/richer-m5-qa2 && mkdir -p /tmp/richer-m5-qa2 && git archive 86701f3b | tar -x -C /tmp/richer-m5-qa2`；未触碰工作树（analysis 的未提交 wallet-scoring 与 `richer-engine` 的未跟踪 `abstract/live*`/`traders/` 均未碰）。
- 规格：`git diff 63d6098d 86701f3b -- docs/rust-migration/specs` 为空（规格仍 sha256 `fd138dc2d9093c143e0627b852b091903ef925a6d5884c94bec81d5599181dff`）。
- 验证命令（均在 `/tmp/richer-m5-qa2/rust`，`source "$HOME/.cargo/env"`，`CARGO_BUILD_JOBS=2`）：

| 命令 | 结果 |
|---|---|
| `cargo test -p richer-engine --offline` | rc=0；**131 passed / 0 failed / 0 ignored**（首轮 96；新增/扩展至 131）；日志 `/tmp/m5-qa2-engine-clean.log`；**0 warning** |
| `cargo check --workspace --offline` | rc=0；`richer-engine` 0 warning；仅既有 `richer-config` manifest 警告：`unused dependency richer-core` |
| `cargo test --workspace --offline` | rc=0；**970 passed / 0 failed / 3 ignored**（首轮 887/0/3）；日志 `/tmp/m5-qa2-ws-test.log`；`richer-engine` 0 warning |
| `m5_static_guard::production_src_has_no_forbidden_patterns` | 通过（含在 131 内） |
| 独立静态扫描（`grep -rnE` 生产 `src/`） | 未命中代码级 `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`SystemTime`/`Date.now`/`.round()`/`unsafe`；`Date.now` 仅出现在注释/文档说明；无 reqwest/tokio/hyper/supabase/std::net/chrono 引用 |
| 依赖 | `richer-engine/Cargo.toml` 仍仅 `richer-core`/`richer-strategy`/`richer-fa`/`richer-analysis` path deps + `serde`/`serde_json`(preserve_order)/`indexmap`；未新增外部包/异步/网络/加密；方向未依赖 `richer-backtest` |

### 8.1 独立 JS oracle / Rust 探针（不依赖研发测试断言）

在 `/tmp/richer-m5-qa2` 临时加入 `tests/qa_probe2.rs`（7 个探针测试）与 `tests/qa_probe3.rs`（残余反例），运行后均已删除，快照未回写任何源码；JS 侧以 Node 23 直调仓库源码/`PortfolioCalculator`/`PortfolioTracker` 同源逻辑。

| 探针 | 独立结果 |
|---|---|
| `material_id`（Node 直调 `src/narrative/utils/material-id-extractor.mjs`，109 条 URL：原 14 反例 + 95 补充边界（共 109）） | **109/109 与 JS 逐位一致（0 mismatch）**：watch `&`/`?`、`vveib*`、douyin 跨段、tiktok 前缀、BV/weibo/xhs 无 `-`、`.`.`..` 归一、NBSP/FF/VT/2028/3000/FEFF 截断、instagram 两域名最左、大小写敏感、B23、`weibo.com/u/123→wb:user:123`、`douyin.com/user/abc→dy:user:abc`、尾标点、IPFS/黑名单、twitter/bs 等均一致 |
| `js_to_fixed`（Node `Number.prototype.toFixed` 1,324 组：2.25/0.125/1.005/3.15/2.5/-2.5/-0.4/1e-7/-0/9.995/… + 300 伪随机 double × digits 0..3 + NaN/±Inf） | **1,324/1,324 一致（0 mismatch）**：`2.25→"2.3"`、`0.125→"0.13"`、`1.005→"1.00"`、`-0.4→"-0"`、`NaN/Infinity/-Infinity` 正确；`hard_exit` 实测 `成交后 2.3s 累计外部买 0.010B`、`砸0.13B/跌15.3%/承接13%`、NaN 累计→`0.000B`；`token_pool::fixed1` 委托同一 helper |
| entities | Experiment：`from_js` 缺失 tradingMode/description/stoppedAt → JSON 省略、stats 0/false/""→null、ISO 日期、invalid date `to_database_format`→`RangeError`、fromDatabaseFormat `created_at:null`→epoch0/`updated_at` fallback→created_at、`started_at` null→clock；Trade：`success:1`/`isVirtualTrade:null` 原样、metadata 数组保留、inputAmount 0→null、缺失键省略、DB created_at null→epoch0、executed_at invalid→RangeError、`to_json` aliases/dates；TradeSignal：`executed:1` 原样、非字符串 signalType 无 action→TypeError、`mark_as_executed(Some(null))` 不写 tradeResult、`trade:0→null`、created_at null→epoch0、invalid→RangeError；RoundSummary：初始 roundData 六键序/`getRoundData` 键序/token 13 键序/默认值均与 JS 对齐——**全部通过**（另有 §8.4 的 toJSON 残余） |
| ledger / PortfolioManager | create → `[snapshot_created, portfolio_created]`；buy(10@2, fee 0.01, cash 100) → 新增 **2** 快照（总数 3）、`totalValue="99.8"`、`cashBalance="79.8"`、`lastUpdated=2000`、事件序 `[snapshot_created, portfolio_created, snapshot_created, value_changed, tradeExecuted, snapshot_created]`；portfolio keys 与 JS 一致（含 trades/status）；tracker 快照 11 键、`positions` 数组、priceData=0 不覆盖、backtestTime=555/historicalTime=777/0 falsy→clock、metadata version/createdAt；Calculator/Tracker/IPortfolio 方法面存在且主值正确——**主路径通过**（另有 §8.4 残余） |
| premise | `premise_confirm_gate` pass→confirmed+release、fail→failed+due+release、error→error+不置 failed+release；策略 policy `stripConfirmGateSkipArms` 去 `mm_tail_quiet` 留 `other`；确认腿策略按引擎策略序取 `buy_1_2`；anchorMs/strategyName/signalCreatedAt 入参；fallback `point_type_info` 形状；`premise_arm_at_fill` 设/清；`premise_observe` Holds/checking 防重入/checking false→None/直接确认/超时严格 `>`；`premise_leg_yields` 确认腿 fired 才让位——**通过** |
| orchestrator 真实 kernel | 用真实 `FactorChecksGateKernel` 经 `evaluate_gate_layer`（脚本服务）：调用序 `["prepare","fp","bp"]`、FP opts keys 首位 `prebuilt`、meta keys `[factorCheck,tpaGate,actFrontGate,cheatCheck,buyPoint,gateLayer]`；现有 `b2_real_analysis_gate_services_prepare_and_bp_integration` 用真实 `BuyPointCheckService`/`CheatCheckService`+fixture 跑通 prepare/FP/BP；20 个 orchestrator 测试全通过（含 status/projection/effects 顺序、TPA absent、FP error 传播、createdAtMs truthy） |
| Gate0 | 18 个 `m5_gate0` 测试全通过；代码复核：E3/E4 逐腿 7 字段固定序、E5 双命中不短路、E8 段主序（fourmemeWs/flapWs）→ 根 last、structured violations `to_json` 与 M2 键序一致、`assert_startup_gate0` 无 `unwrap_or(PureCondition)`、`into_strategy_error` 保留 code/violations（`PackResolveError`）、E2 复用 M3 helper |
| 其余回归 | `m5_premise` 8、`m5_entities_ledger` 18、`m5_gate_orchestrator` 20、`m5_gate0` 18、`m5_material_id` 含 `b3_qa_counterexamples` 31 断言、`m5_static_guard` 等全部通过；`cargo test` 无测试警告 |

### 8.2 B1–B7 闭合矩阵

| 编号 | 首轮阻断摘要 | 复验 2 结论 | 关键证据 |
|---|---|---|---|
| B1 Gate0 | E3/E4 字段主序、E5 短路、E8 根/段序、结构化字段丢失、`unwrap_or(PureCondition)` 兜底、M2/M3 不一致 | **闭合** | `strategy_pack.rs` 重写 + `m5_gate0` 18 tests（含 `b1_*`）；`PackResolveError`/`Gate0Error` 结构化；与 M2 `gate0.rs` 语义逐项对齐；独立 code review 未见反例 |
| B2 orchestrator | 缺 `prebuilt`；`statusUpdate/faProjection` 不可达；无真实内核；`createdAtMs` 0/truthy；TPA absent | **闭合** | `gate_orchestrator.rs` 新增 `GateLayerEffects`/outcome 字段、FP prebuilt first、`FactorChecksGateKernel`/`FactorChecksPreBuyJudge`/`AnalysisGateServices`；`m5_gate_orchestrator` 20 tests；独立真实 kernel 探针调用序/opts/meta keys 通过；真实 services fixture 集成测试通过 |
| B3 material_id | 14 类 URL 边界与 JS 不一致 | **闭合** | 独立 Node oracle **109/109** 一致（含原 14 项全部 + 额外 95 项）；`m5_material_id` 增加 31 断言 |
| B4 toFixed / hard_exit / token_pool | `{:.1}` 偶舍入与 JS toFixed 不符、NaN 兜底缺失、常量镜像 | **闭合** | 新 `js_format::js_to_fixed` 与 Node **1,324/1,324** 一致；`hard_exit`/`token_pool` 复用；`no_buy` NaN/2.25s 与 `slam` 0.125 探针通过；SLAM age / RT wave window 已引用 `richer-fa` 常量 |
| B5 ledger | 1 快照/丢事件/lastUpdated 不更新/时间戳忽略 backtestTime/priceData 0 覆盖/Calculator·Tracker·IPortfolio 缩水/clamp | **闭合（主路径）；3 个非阻断残余** | 探针复现 3 快照、事件序、lastUpdated、portfolio keys、snapshot 11 键/priceData 0 不覆盖/backtestTime/historicalTime；Manager 30+ 方法、Calculator/Tracker 全量面、`clamp_sell_to_held_load_holdings` 已落；残余见 §8.4 R1–R3 |
| B6 entities / RoundSummary | 缺失≠null、truthy、Date/Invalid Date、toJSON/validate、RoundSummary 形状 | **闭合（原反例全消）；2 个 toJSON 小残余** | 探针覆盖 undefined/Null/stats/RangeError/null created_at/markAsExecuted/RoundSummary 初始六键与 token 键序；残余见 §8.4 R4–R5 |
| B7 premise / owner | 冻结接口缺口、重复类型、FA 常量双份、owner 协调 | **闭合（接口/编排/去重）；owner 协调待收口** | `premise.rs` 落 `premise_arm_at_fill`/`premise_observe`/`premise_confirm_gate`/`premise_scan_exit`/`revert_premise_round`/`premise_throttle_unanchor`/`PremiseEvaluator`/`PremiseState`；`PremiseLegRuntime = PremiseLegIds` 去重；`m5_premise` 8 tests；残余 owner 项见 §8.4 R9 |

### 8.3 未做/owner 协调事项是否仅非阻断边界

| 事项 | 现状 | 判定 |
|---|---|---|
| T2–T9 其余模块（lifecycle/buy_path/sell_path/signals/fp_retry/scans/recover/manual/external/live/virtual/traders/support 其它/T9 fixtures） | 仍未落盘（`lib.rs` 注明 later slices；未跟踪 `abstract/live*`/`traders/` 是其它并行切片工作，不在本快照） | **属既定后续切片边界，不阻断本 core slice**；本轮仅验已分切片 |
| `richer-backtest` 内 M2 `gate0.rs`/`config.rs`/`pure.rs` 第二份实现 | 仍在，语义现与 M5 对齐（本提交未动 M2）；`strategy_pack.rs` 注释写明过渡待 M2→engine 单一 owner | **非阻断边界**；但需 PM/Lead 登记迁移窗口/共享 `eng-gate0-*` 对拍，避免后续再漂移 |
| `richer-strategy` 缺 `createPremiseEvaluator`（owner） | engine `PremiseEvaluator` 已实现并注释登记 owner 协调；`richer-strategy` 仅 `PremiseLegIds` | **非阻断边界**（接口/行为已可用）；需补 M3 owner 出口或 divergence 登记，防 buy_path 另写一份 |
| `hard_exit` FA 常量镜像 | SLAM age/RT window 已引用 FA；`FIRST_BLOCK_BUYER_EXIT_DOWNTREND`/`MM_NO_BUY_EXIT_*`/`SLAM_NO_COVER_TYPES`/`POST_FILL_WASH_*`/`POST_FILL_RT_WAVE_MIN_COUNT·MAX_PROFIT_PCT` 仍字面镜像，代码 NOTE 已登记 | **非阻断边界**；待 M1/FA 导出后改引用（当前值经测试锁定） |
| `material_id.rs` 位于 crate 根（§15.1 扩展路径为 abstract/engine/traders/support） | 仍在 `src/material_id.rs`（`lib.rs` `pub mod material_id`） | **非阻断路径偏差**；行为已验证，建议移入 `support::material_id` 或补冻结树（T8） |
| `AnalysisGateServices` TPA 真实接线 | adapter 已包 `Option<TpaGateService>` + `has_tpa_service` + `evaluate_memory` + `FaStateView::from_jsval`；但 preload/ingest 接口未从 `GateServices` 暴露，真实 TPA service 未在 orchestration 集成测试中跑（仅 fake TPA/absent + landed TPA 单测） | **非阻断边界（T3 接线）**；engine 需在信号前注入 `set_wallet_ticks_index`/`ingest_tick` 等，T3 必须补真实 TPA 集成测试 |
| `GateServices::prepare_gate_layer` opts 不带 `pullTicks` | 依赖服务实例构造期绑定（代码注释说明；与 landed `BuyPointCheckService` 一致） | **非阻断接口适配说明**；需在冻结接口/绑定文档注明 |
| `lib.rs` 顶部描述仍称 `support/` 未落盘 | 部分过期（`support::observation` 已落） | **非阻断文档小项** |

**结论：上述未做/owner 协调项均为非阻断边界（不改变「本切片已验收」结论）**；但 M2 重复实现回收、`createPremiseEvaluator` owner 出口、FA 常量导出、material_id 路径与 T3 TPA 接线必须进入后续任务/登记，否则会造成双实现与漂移。

### 8.4 复验 2 新发现的非阻断残余（建议后续修，不影响本轮 PASS）

| 编号 | 位置 | 最小反例（期望 JS / 实际 Rust） | 影响评估 |
|---|---|---|---|
| R1 | `ledger/calculator.rs::calculate_performance_metrics` | JS 把 `snapshots.sort` 后用于 timeframe/daily/maxDrawdown；Rust 只用 `sorted` 取首尾，仍把**原输入**传给 `calculate_timeframe_change/daily_returns/max_drawdown`。输入 `[ {ts:now-1000,totalValue:200}, {ts:now-10d,totalValue:100} ]`，`now=10d`：JS `dailyReturn="100", weeklyReturn="100", maxDrawdown="0"`；Rust `daily="0", weekly="0", maxDrawdown="50"`（`qa_probe3` 实测） | 真实 PM/Tracker 快照按时间递增时无影响；直接调用 Calculator 且输入未排序时偏差；一行改为传 `sorted` 可闭合 |
| R2 | `ledger/tracker.rs::calculate_performance` | JS 返回键序 `…, sharpeRatio, volatility, winRate, profitFactor`（<2 与 ≥2 两分支同）；Rust 两分支均 `…, volatility, profitFactor, winRate`（`qa_probe2` 实测 SNAP performance keys） | JSON 键序与 JS 不一致（值相同）；若 `eng-pool-pm-*` 锁 tracker 快照键序会失败；建议按 JS 调序 |
| R3 | `ledger/tracker.rs::with_config` | JS 构造 `...config` 最后展开：显式 `maxSnapshots:0` 生效（push 后 `1>0` → 立即 shift，保留 0）；Rust `filter(|v| js_truthy(v))` 忽略 0 → 保持 1000（`qa_probe3`：`maxSnapshots:0` 创建后 `snapshot_count=1`） | 极端配置；建议对 `maxSnapshots`/`snapshotInterval` 用 `!== undefined/own` 语义而非 truthy |
| R4 | `entities/trade_signal.rs::to_json` | JS `toJSON` 末尾同时有 `created_at` 与 `timestamp`（同 Date）；Rust 有 `created_at` 无 `timestamp`（`qa_probe3` keys 实测） | API 展示/兼容键缺失；引擎写库走 `to_database_format` 不受影响；建议补 `timestamp` |
| R5 | `entities/trade.rs::to_json` | JS 键序 `trade_direction, trade_status, status, direction, …`；Rust `trade_direction, direction, trade_status, status, …`（`qa_probe3` keys 实测） | 仅键序差异；建议对齐 |
| R6 | `entities/round_summary.rs::format_for_log` | JS `_formatForLog` 输出空行/= 线/统计/每个 token 指标/组合摘要等完整行；Rust 只返回 2–4 行摘要（`["轮次 #1 摘要","   时间: …","   监控代币: 0个"]`） | 当前引擎仅构造不写字段，观察/日志用；非语义；建议标注“摘要子集”或补全 |
| R7 | `abstract/premise.rs::premise_confirm_gate` | JS 在 evaluate 抛异常时先走 catch 返回 `'error'`（即使评估期间 premise 被清）；Rust 先判 `still_present`，若评估期间被清且 `Err` 返回 `None`（静态代码路径） | 极窄竞态（同一帧仓位被平 + 门评估异常）；两者都未确认；建议将 `Err` 优先于 `still_present` 以逐字对齐 |
| R8 | `abstract/gate_orchestrator.rs` | `context.signalId` Rust `None → Null`（JS 对象键值为 undefined）；`statusUpdate` 在 `signalId=None` 时仍触发 `effects.update_signal_status_failed(None, …)`（JS `if (dec.statusUpdate) await _updateSignalStatus(null,...)` 在真实实现会被代理屏蔽/走 DB 空 id 路径） | premise confirm gate 用 proxy/noop 遮罩时等价；非 premise 路径 signalId 正常非空；建议在接口约定明确 None 行为 |
| R9 | owner 协调登记 | 代码内 NOTE 已写，但 `docs/rust-migration/{ledger,divergence}.json` 未见 `createPremiseEvaluator`/hard_exit 常量/M2 gate0 迁移条目（本次 grep 未命中） | 非阻断；建议 PM 登记防忘 |
| R10 | 首轮非阻断未全修 | `status.rs` parse_signal_indices 溢出/数组 additionalMetadata、`token_pool.rs` parseFloat("Infinity")、latency 仍简化（无 noteTick/finish 全字段/上限）、`experiment.rs` 末尾 `#[allow(dead_code)]` helper、`lib.rs` 注释（observation 已落） | 均低风险；测试 0 warning；建议随后续切片清理 |

> 说明：R1–R10 不改变 B1–B7 原阻断项的闭合判定；B1–B7 的具体原始反例（Gate0 顺序/兜底、FP prebuilt、status/fa 交付、material_id 14 项、toFixed 尾差、ledger 双快照/时间戳/priceData、entities undefined/date/stats/RoundSummary、premise 冻结接口）均已在 `86701f3b` 以独立探针复验消除。

### 8.5 更新后的 PASS/FAIL

- **本切片验收：PASS（复验 2，`86701f3b`）**。B1–B7 原阻断项全部闭合，131/131 引擎测试、970/970 workspace 测试通过，生产 src 0 warning/静态纪律合规，独立 JS oracle（material_id 109、toFixed 1324）0 差异，真实 kernel/services 集成与 premise/ledger/entities 探针通过。
- **完整 M5：未完成**（预期边界：M5-T2..T9/traders/support 其它/fixtures/DB adapter 未落；本轮不要求）。已落共享模块接口可进入后续切片消费，但 §8.3 owner 协调项与 §8.4 非阻断残余应登记并在 T3/T6/T8 收口。
- **本轮操作**：仅修改本报告；未改代码/spec/fixtures；未 commit；临时探针 `/tmp/richer-m5-qa2/.../qa_probe2.rs`、`qa_probe3.rs` 已删除；未删除任何实验/数据。
