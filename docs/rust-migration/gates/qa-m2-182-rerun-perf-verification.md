# QA 独立验证报告：M2 182 真实窗口 B1 复跑证据 + 回放性能优化（main 合并 `16507b52d` / 分支 `feat/m2-182-rerun-b1-closed` @ `852d55303`）

- 验证人：rm-qa（独立审阅、独立 probe、独立 tamper；不只看提交说明）
- 日期：2026-12-25
- 被测提交：main `16507b52dcafb1d4228de485b6438cc98f4f12ad`（双父合并：第一父 `eab098c04d535d8f1e22b69520ad3e93b42e97b9`，第二父 `852d5530343f75a77bb0fdc51529d924eadad84d`；分支底座 `4bf7023ec32d1579f5dc93d465a260fc88f4987a`）
- 隔离快照：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m2-182-rerun 16507b52d`；报告分支 `qa/m2-182-rerun-perf`（基于 `16507b52d`，只提交本报告，不 push）
- 环境：macOS 15.1.1（Darwin 24.1.0 arm64）；Node `v23.4.0`；`rustc`/`cargo` 1.100.1；`cargo --offline`；零 DB/零真实外网/零真实 key/零实验；`CARGO_TARGET_DIR=/private/tmp/qa-m2-182-rerun-target[-warn]`（测后已删除）；未改 main、未 push、未碰 Desktop 仓库、未访问 182/DB。
- **结论：PASS（范围限定：B1 复跑报告/证据一致性 + 回放性能优化语义保持；不构成完整 Gate 2 / M2-T9 完成）**。阻断项 B=0；非阻断发现 N1–N8 见 §7。

## 0. 结论摘要

| 项目 | 结论 | 证据 |
|---|---|---|
| 报告/证据/脚本一致 | PASS（附 N2–N5） | 13 个 compare 摘要、8 个运行日志摘要、窗口/实验 id/耗时/diff 分类/行匹配/里程碑与 evidence JSON 交叉核对一致；exact 53,235 各分组求和 53,235；行全 matched、tradeSignalRef 216/0、完整性三条全 0 |
| B1 1,488 条 `cheatFamousDominance*` 关闭 | PASS | 上一轮 evidence（`m2-182-parity-run-evidence.json`）exact 54,723 = volatile 53,235 + B1 1,488，诊断 1,488（4 路径：signals 692×2 + trades 52×2）；本轮 4 个 exact compare 均为 53,235 且 diffGroups 无任何 `cheatFamous*`，4 个诊断 compare 均 `equal=true, diffCount=0`（ignoredHits 53,233 的口径见 §2.3） |
| exact=53,235 归因 | PASS | 逐组核对：tokenRows id/created_at/updated_at 15079×3=45,237；snapshots id/created_at 3364×2=6,728；signals.id 832；trades id/signal_id/metadata.signalId/executed_at 108×4=432；experimentStats.calculatedAt 1；experimentsWrites stats.calculatedAt/stopped_at 2；observation 3 字段 3；合计 53,235，全部为 UUID/墙钟类字段 |
| warm vs frozen | PASS | JS-vs-warm 与 warm-vs-frozen 均 exact 53,235（同一 volatile 集）、诊断 0、行全 matched、216/0；warm 装载 239.822s / 回放 1,167.307s，frozen 装载 20.457s / 回放 1,146.497s |
| 优化语义保持（核心） | PASS | 代码静态审阅逐项等价；临时 in-crate probe 对 12 组策略（含 `pack-v185-load.json` 真包 62 腿）做 32,796 次旧实现（`richer_engine::...::signal_gate_excluded_ids` + `to_fixture_json`）vs 新实现逐位对拍全等；cheap_key_set 缓存与重建等价；3 项 tamper 反证均按预期失败；干净恢复后再跑 2 passed |
| 测试/静态 | PASS | `cargo test -p richer-backtest -p richer-engine --offline`：72 个 result 行（70 test binary + 2 Doc-tests harness），**700 passed / 0 failed / 2 ignored**（`m2_perf` 的两个 `bench_*` 设计为 ignored）；定向 `m2_t5_buy_path` 14、`m2_t5_t7_row_fixtures` 3、`m2_t9_fixtures` 16、`m2_qa_probes` 44 全过；`RUSTFLAGS="-D warnings" cargo check --tests ... --offline` exit 0、0 warning；改动行无 unwrap/expect/panic/unsafe/SystemTime/.round()；无 Cargo 变更 |
| 性能结论核查 | PASS（附 N3/N4/N7） | 4.14× = 1,146,497/276,940 与 evidence 一致；相对 JS 回放 4.17× 与报告自述一致；仍留有 4.2× 回放 / 本轮 4.41× warm 装载缺口（报告写 ~3.8× 系沿用上一轮 208.7s，见 N3）；报告未宣称达到 2× 目标或 Gate 2，剩余热点与实测 profile 一致 |
| 诚实边界 | PASS | 报告明确仅单窗口、w1~w4/金狗、TPA active、M1-T4+M3+M5 e2e、exact=0（Clock/UUID 注入）均未覆盖，性能未收口，新实验行保留、无真实发单；182 侧 DB/进程/未删行等声明本次按约束未远程独立核验（见 §6） |

## 1. 提交拓扑与范围

```text
被测合并 16507b52dcafb1d4228de485b6438cc98f4f12ad
  parent1 eab098c04d535d8f1e22b69520ad3e93b42e97b9 (main)
  parent2 852d5530343f75a77bb0fdc51529d924eadad84d (feat/m2-182-rerun-b1-closed；其父 4bf7023ec32d1579f5dc93d465a260fc88f4987a)
  merge-base 4bf7023ec32d1579f5dc93d465a260fc88f4987a
```

- `git diff 16507b52d^1 16507b52d --stat`：4 文件，1,671 insertions(+), 20 deletions(-)
  - `docs/rust-migration/gates/m2-182-parity-rerun-b1-closed.md` +248
  - `docs/rust-migration/gates/m2-182-parity-rerun-b1-closed-evidence.json` +1,170
  - `rust/crates/richer-backtest/src/backtest_runtime.rs` +34/-20
  - `scripts/rust-parity/build-m2-182-rerun-evidence.cjs` +219
- `git diff --stat 852d55303 16507b52d -- <上述 4 文件>` 为空：合并提交中的 4 个目标文件与特性分支提交逐字节相同。
- 合并同时带入 main 侧 `4bf7023ec..eab098c04` 的提交（`c035ccb4f`/`556c31c99` 等）：
  - `richer-core/src`、`richer-fa/src`、`richer-strategy/src` 在 `4bf7023ec..16507b52d` **零改动**。
  - `richer-backtest/src` 仅 `backtest_io.rs` +13、`determinism.rs` +47、`backtest_runtime.rs`（本特性优化 54 行）；`replay.rs`/因子/门层未变。
  - `backtest_io.rs` 变化为 `EngineIdsAdapter::engine_id` 按 class 映射 IdKind（trade/rebalance ID 字符串格式）；`determinism.rs` 变化为 ScriptedClock/IdGenerator 记录 exhausted 调用（测试支撑）。静态审阅未发现 FA/策略/门层/回放核心语义变化，但 **182 复跑目标为分支底座 `4bf7023ec`，不是合并后的完整树**（见 N1）。
- 报告/证据大小：证据 1,170 行 36,610 bytes；报告 248 行 31,008 bytes；脚本 219 行 8,325 bytes。无大文件。
- 提交未改 `Cargo.toml`/`Cargo.lock`；`rg R2_PROFILE|R2PROF rust/crates/richer-backtest/src rust/crates/richer-engine/src` 0 命中（临时 profiling 插桩未入提交）。

## 2. 报告与证据一致性核对

### 2.1 窗口、实验与耗时

- evidence `window {start: 2026-12-23T00:00:00Z, end: 2026-12-24T04:40:00Z, hours: 28.67}` 与报告 §3 一致（28h40m=28.6667h）；`subWindow30m 12:40~13:10` 与报告一致。
- evidence `experiments` 的 10 个实验 ID（8 个主字段〔含 `jsWarmBaseline`〕+ `extraRows` 2 个）全部在报告 §3 中出现（报告 §3 表 9 行 + JS 基线 `23460660`）。报告另有 `479f3109-...`（策略包 uuid）与 `e4b81b8c-...`（克隆基底）不在 evidence experiments 中，属非本轮行的引用，非矛盾。
- 时间线（由 evidence `logs.*.load` 时间戳独立复算）：
  - JS baseline `23460660`：firstTs 00:50:35.233Z → startReplay 00:51:29.667Z = **54.434s**（报告 54.4s）；回放 66,432ms（报告 66.4s）。
  - Rust frozen `57e1b9d1`：01:51:30.475Z → 01:51:50.932Z = **20.457s**（报告 20.46/20.5s）；回放 1,146,497ms（报告 1,146.5s）；回放完成 02:10:57.429Z + 收益统计 02:10:57.852Z，总 1,167.4s 与报告一致。
  - Rust warm `45a54c75`：03:03:16.491Z → 03:07:16.313Z = **239.822s**（报告 239.8s）；回放 1,167,307ms（报告 1,167.3s）；完成→收益统计总 1,407.6s 一致。
  - Rust opt full `ce55df11`：02:57:38.844Z → 02:57:51.541Z = **12.697s**（报告 12.7s*）；回放 276,940ms（报告 276.9s）。
  - 比值：1,146,497/276,940 = **4.1399×**（报告 4.14×）；276,940/66,432 = **4.169×**（报告 4.17× 对 JS）；warm vs frozen 回放 +1.8% 与报告一致。
- 报告 §2 版本闸门/策略包 v185/PT333/FP183/SPT8/配置 `sameCfg=true`/182 HEAD 等为 182 侧运行记录，evidence JSON 不含对应字段；本次未远程访问 182，无法独立复核这些运行环境声明（报告口径本身无内部矛盾）。

### 2.2 exact 53,235 归因与 B1 关闭

- 4 个 exact compare（`cmp-rerun-exact-js-frozen`、`cmp-rerun-exact-js-warm`、`cmp-rerun-exact-warm-frozen`、`cmp-exact-optfull-js`）全部：`equal=false, diffCount=53235, shown=53235, ignoredHits=0`；
  - 每个 `diffGroups` 求和均 = 53,235；
  - 分组与报告 §4.2 表逐项一致：15,079×3 + 3,364×2 + 832 + 108×4 + 1 + 2 + 3 = 53,235；
  - 无任何 `cheatFamous*` key。
- 上一轮对照（同仓库 `docs/rust-migration/gates/m2-182-parity-run-evidence.json`，独立读取）：
  - 上一轮 exact `54,723`，诊断 `1,488` 恰为 4 条路径：`signals[].metadata.trendFactors.cheatFamousDominance` 692、`...Pct` 692、`trades[].metadata.factors.trendFactors.cheatFamousDominance` 52、`...Pct` 52；`54,723 − 1,488 = 53,235` 与上一轮 volatile 分组同数。
  - 本轮诊断 0、exact 53,235 无该 4 路径 → **B1 的 1,488 条差异确认消失**。
- 行匹配：所有 compare 的 `signals 832 / trades 108 / snapshots 3364 / tokenRows 15079 / tokenStatuses 15079 / perToken 52 / experimentsWrites 1` 均 `js=rust=matched, missing=0, extra=0`；`tradeSignalRef checked=216, diffs=0`（30m 小窗 checked=4, diffs=0）与报告一致。
- 诊断 compare（`--ignore-volatile` + 额外 `snapshots[*].created_at`、`tokenRows[*].id/created_at/updated_at`）：4 个 full 诊断（js-frozen、js-warm、warm-frozen、optfull-js）均 `equal=true, diffCount=0, ignoredHits=53233`；5 个 30m 诊断均 `equal=true, diffCount=0, ignoredHits=1549`。
  - `ignoredHits=53,233` 与 exact 53,235 不矛盾：`--ignore-volatile` 含 `$.observation` 整对象规则，exact 中 observation 3 个字段差异在诊断中被一个 ignore 节点命中，故 53,235 − 3 + 1 = 53,233。
- 里程碑：evidence `js_vs_rustFrozen`、`js_vs_rustWarm`、`rustFrozen_vs_rustWarm` 均 `common=61, diffs=0`，与报告 §4.2/§5 一致。
- 完整性：evidence 8 条日志摘要 `ERROR=0 / WRITE_FAIL=0 / GATE_EXC=0` 全为 0，与报告一致。
- 日志 `R2PROF` 行与报告 §6.2/§6.4 成本分解逐值核对一致（详见 §5）。

### 2.3 报告引用但 evidence JSON 未包含的项（见 N4）

- warm 装载锚点行（报告 §5：`flap ticks 装载锚定 headId=...`、`stale → ...`、`delta 侧车 586/41 行`、`回放数据就绪` 等）：evidence `logs.rustRerunWarm.loadLines` 仅有 1 条 `回放数据就绪`。原因：builder `loadLines: linesOf(t,'frozen').concat(linesOf(t,'回放数据就绪'))`，未匹配 warm 的 `stale`/`装载锚定` 行（旧版 builder 有独立 `warmLoadLines` 匹配 `装载锚定`）。
- 报告 §6.3 声称 `JS vs optfull`、`frozen vs optfull` 里程碑 `common=61, diffs=0`：evidence `milestoneParity` 只有 3 对（不含 optfull）。
- 报告 §6.4 的 `BuyEval 命中 2,303 次`：evidence `profile.rustOptFullFrozen` 字符串仅含 `R2PROF replay(` 行，无该计数（可能来自其他 R2PROF 行/原始日志，未入 evidence）。
- 报告 §6.1 的 JS 端 flush 32.2s、Rust 上一轮 warm/frozen 数字、本轮 frozen flush 108.8s、opt flush 112.4s、亚秒块时钟回钳 0、终态 completed、0 warning 等未在 evidence JSON 内（部分为报告文本或原始日志摘要）。
- evidence builder（219 行）：仅 `fs`/`path`（零网络/子进程）；但 13 个 compare 缺失时静默 `continue`（可产出不完整 evidence 而不失败）；`optimization` 段/实验 id/窗口/目标提交为脚本内硬编码常量（与 evidence 当前值一致，但非从 compare/日志全量派生）。可复现前提是 182 上已存在导出的 compare JSON 与日志；本地无原始导出，未重跑 182。

## 3. 性能优化代码审阅（核心）

提交仅改 `rust/crates/richer-backtest/src/backtest_runtime.rs`（34+/20-）：

### 3.1 两处优化与等价性分析

1. **`signal_gate_excluded_ids` 直读归一化策略（新增态 `cheap_key_set` 之外）**
   - 旧实现：先 `all_strategies_jsval()` 把 `self.init.strategy_engine.strategies()` 每条 `Strategy::to_fixture_json()` 转 `JsVal`，再查 `trigger_counts.get(token)`, 再按 `s.prop("signalGate")`/`s.prop("id")`/`sg.prop("maxTriggers")`/`sg.prop("triggerCooldownSec")` 计算。
   - 新实现：先 `let counts = self.trigger_counts.get(token_address)?; if counts.is_empty() { return None; }`（与原逻辑同判定，旧实现只是先做了无副作用的转换），再直接遍历 `self.init.strategy_engine.strategies()`，读取 `s.signal_gate: Option<SignalGate>`、`s.id`、`sg.max_triggers`、`sg.trigger_cooldown_sec`。
   - 等价性逐项：
     - 策略集合与顺序：两者都遍历 `strategy_engine.strategies()`（同一 `Vec<Strategy>` 顺序，含 disabled/重复 id/sell 腿）；`load_strategies` 后引擎不可变（生产代码无 `set_strategy_enabled` 调用；测试在构造 `RuntimeInit` 前替换 engine）。
     - `signalGate` 有无：`normalize_signal_gate` 对缺失/null 返回 `None`（旧 `to_fixture_json` 写 `signalGate: null` → `is_plain_object()` false）；对对象返回 `Some`（旧为 plain object）；空对象 `{}` 归一化为默认值（旧也读归一化后的 fixture 对象，不是原始配置）。
     - 默认值：`max_triggers` 默认 1.0、`trigger_cooldown_sec` 默认 3.0；旧代码读取的是 `to_fixture_json()` 输出，该输出恒含这两个字段（归一化默认值），因此旧实现同样按 3s 默认冷却/1 次默认上限计算，不存在“旧=undefined 跳过冷却、新=3s 生效”的漂移。
     - 归一化约束：`maxTriggers` 整数 [1,100]、`triggerCooldownSec` 有限且 (0,3600]，`to_fixture_json` 中为普通 Number；新读 f64 与旧 `JsVal::Number` 数值逐位相同（无 NaN/Inf 编码差异）。`is_finite() && >0 && now_ms.is_finite()` 判断与 `< cd_sec*1000.0` 浮点运算字面相同。
     - 非字符串 id：两边均只接受 `JsVal::String`，非 string 跳过；`counts` 查找键用法一致。
     - 边界：`count >= max_triggers` 严格同；冷却 `now - last < cdSec*1000` 严格同；`out.is_empty()? None : Some(out)` 同；输出顺序同。
   - 线程/状态：`&self` 只读 `trigger_counts`/`trigger_last_at`/归一化策略；回放单线程串行，无共享可变状态、无 unsafe。
2. **`cheap_key_set` 预计算**
   - 旧：每次 cheap 预筛 `FactorKeySet::from_strings(self.init.trigger_cheap_keys.iter().cloned())`。
   - 新：`BacktestRuntime::new` 用 `init.trigger_cheap_keys` 构造一次 `cheap_key_set: Option<FactorKeySet>`；`run_buy_evaluation` 直接借用，仅当缓存 `None` 时按当前 `cheap` 回退重建。
   - `FactorKeySet::from_strings` 为纯函数（双 HashSet 去重，内容只由 key 集合决定）；`init.trigger_cheap_keys` 在仓库内没有任何构造后写入（`rg trigger_cheap_keys` 仅 init/构造读取与测试构造前设置）。`BacktestRuntime` 字段 `cheap_key_set` 为私有且不可变借用，无并发写。
   - 回退分支 `Some(cheap)` 与缓存同源（二者都来自 `init.trigger_cheap_keys`）；`None` → `cheap_key_set=None` 不进入 `if let Some(cheap)` 分支，与旧逻辑一致。
   - 小幅 API/维护性观察：`BacktestRuntime.init` 是 `pub` 字段，若未来外部代码在 `new` 之后改 `init.trigger_cheap_keys`，缓存会过期（当前仓库无此写法），见 N8。

### 3.2 独立 probe（临时加入 `#[cfg(test)] mod qa_m2_opt_probe`，跑完已回滚）

- 临时在 `backtest_runtime.rs` 末尾追加 crate 内测试（未提交；测后 `git checkout -- rust/crates/richer-backtest/src/backtest_runtime.rs`，文件 sha256 与 HEAD blob 均为 `fc3576a3...`）。
- 测试 1 `qa_signal_gate_excluded_ids_old_vs_new_equivalence`：
  - 旧实现参考直接调用引擎侧原参考函数 `richer_engine::r#abstract::gate_orchestrator::signal_gate_excluded_ids`，输入为同一 StrategyEngine 每条 `Strategy::to_fixture_json()` → `JsVal`（与旧代码路径一致）；
  - 新实现调用实际生产方法 `BacktestRuntime::signal_gate_excluded_ids`（crate 内测试可写 private `trigger_counts/trigger_last_at`，真实 `BacktestRuntime::new` 构造）；
  - 12 组策略：空引擎；signalGate `{}`；null；`maxTriggers=1` 默认冷却；max2/cd10/fpRetry0；max3/cd0.1/fpRetry2；max1/cd3600/fpRetry1；多腿乱序（buy/sell/无 SG/disabled/重复 id）；非字符串 id（7、true）；以及真实 `rust/fixtures/strategy/engine/pack-v185-load.json` 的 `mainPack.definition` **62 条买+卖腿**（断言 case 存在且腿数=62）；
  - trigger 场景：空 counts / 缺失 token / 0,1,2,3,100 计数 × 不同 last_at 长度 / 单 id 部分计数 × 冷却边界（-1000/0/999/1000/1001/3000/3001/10000/10001/3600000ms）/ 60 组确定性伪随机 counts+last_at；token ∈ {tok, missing, ""}；now ∈ {50000, 0, -1, NaN, +Inf, -Inf}；
  - 结果：`QA_PROBE total_checked=32796`，**32,796 次旧 vs 新输出完全相等**（2 tests passed in 24.25s）。
- 测试 2 `qa_cheap_key_set_cached_equals_rebuild`：对含重复键的 `Some(["tokenAgeSec","currentPrice","actTotalBnb","bogus_key","tokenAgeSec"])`，缓存 set 与 `FactorKeySet::from_strings` 重建的 len/contains_str/contains 一致；`None → None`；`Some([]) → Some(len=0)`；通过。
- 局限：probe 覆盖加载后的归一化策略（生产唯一来源），未覆盖手工构造非法 `SignalGate` 结构体的非生产路径。

### 3.3 tamper 反证（3 项，全部恢复后重跑干净通过）

| # | 篡改 | 结果 | 说明 |
|---|---|---|---|
| T1 | `if count >= sg.max_triggers` → `>` | **FAIL**：`case=sg-empty-obj label=one-lastlen0 token="tok" now=50000` 断言失败 | 触发上限边界（count==max）未排除，旧/新不一致 |
| T2 | `cheap_key_set` 构造剔除唯一键 `actTotalBnb`（首次尝试 `skip(1)` 因列表重复 `tokenAgeSec` 未改变集合，属无效 tamper，改用 filter 唯一键） | **FAIL**：`cached key set len mismatch` | 缺键检测有效 |
| T3 | `let cd_sec = sg.trigger_cooldown_sec` → `sg.fp_retry` | **FAIL**：`case=sg-empty-obj label=zero-lastlen1 token="tok" now=50000` | 归一化字段误读导致冷却判定漂移，检测有效 |

恢复基线后再跑 `cargo test --offline -p richer-backtest --lib qa_m2_opt_probe -- --nocapture`：`QA_PROBE total_checked=32796`，2 passed；随后删除临时测试并 `git checkout --`，`git status` 干净。

## 4. 测试与静态检查

```text
# 定向（先跑）
CARGO_TARGET_DIR=/private/tmp/qa-m2-182-rerun-target cargo test --offline -p richer-backtest \
  --test m2_t5_buy_path --test m2_t5_t7_row_fixtures --test m2_t9_fixtures --test m2_qa_probes
  m2_t5_buy_path           14 passed; 0 failed; 0 ignored
  m2_t5_t7_row_fixtures     3 passed; 0 failed; 0 ignored
  m2_t9_fixtures           16 passed; 0 failed; 0 ignored
  m2_qa_probes             44 passed; 0 failed; 0 ignored

# 全量
CARGO_TARGET_DIR=/private/tmp/qa-m2-182-rerun-target \
  cargo test --manifest-path /private/tmp/qa-m2-182-rerun/rust/Cargo.toml \
  -p richer-backtest -p richer-engine --offline
  → 70 个 test binary Running + 2 个 Doc-tests = 72 个 test result 行
  → 700 passed; 0 failed; 2 ignored; exit 0
  → ignored 仅 m2_perf.rs 的 bench_engine_load_rows / bench_gzip_stream_memory_shape（设计为 ignored）

# 警告
CARGO_TARGET_DIR=/private/tmp/qa-m2-182-rerun-target-warn RUSTFLAGS="-D warnings" \
  cargo check --tests --manifest-path .../rust/Cargo.toml -p richer-backtest -p richer-engine --offline
  → Finished dev profile, exit 0, 0 warning
```

- 静态：新增行 grep `unwrap(|expect(|panic!|unsafe|SystemTime|.round()` = 0 命中；`git diff` 无 Cargo 清单/lock 改动；无新 crate/依赖；提交范围仅 4 文件。
- 报告 §6.3 引用的单测计数（14/3/16）独立复跑一致；报告未列 `m2_qa_probes` 44 passed（非错误，补充记录）。

## 5. 性能结论与 profiling 方法核查

### 5.1 数字核对（全部来自 evidence JSON 与时间戳复算）

| 运行 | 装载 | 回放 | 相对 JS 回放 | 核对 |
|---|---|---|---|---|
| JS `23460660` | 54.434s | 66.432s | 1× | evidence |
| Rust frozen `57e1b9d1` | 20.457s | 1,146.497s | 17.26× | evidence |
| Rust warm `45a54c75` | 239.822s | 1,167.307s | 17.57× | evidence |
| Rust opt full `ce55df11` | 12.697s | 276.940s | 4.17× | evidence；含 R2PROF 临时计时 |
| 30m baseline prof `de6dabbb` | 2.62s | 26.499s | 5.62× JS 30m | evidence |
| 30m opt prof `4b130a0b` | 2.53s | 11.273s | 2.39× JS 30m | evidence |
| 30m clean opt `e33754d5` | 2.85s | 13.488s | 2.86× JS 30m | evidence（去插桩复核） |
| 30m JS `3a151ab6` | 3.67s | 4.716s | 1× | evidence |

- 优化加速：1,146,497/276,940 = **4.14×**；30m baseline/opt = 2.35×；30m clean opt 13.488s（相对 baseline prof 1.96×，相对 opt prof +2.215s / +19.6%，报告归因 flush/网络波动，见 N3/N7）。
- 成本分解与 evidence profile 逐项一致：30m baseline dispatch_buy 15,537ms（4141 calls）、excl_ids 9,351ms、keyset 1,115ms、FA 1,176ms、held 438ms、slot11 6,205ms；opt dispatch 1,663ms、excl 6ms、keyset 0、FA 915ms、held 311ms、slot11 5,646ms；full opt slot11 112,614ms（报告 §6.1 表写 112.4s，§6.4/6.5 写 112.6s，见 N3）、eval_buy_path 56,758ms(12,816)、FA 26,980ms、held 23,306ms、lookup 12,532ms、excl_ids 228ms(229,267)、keyset 12ms、cheapbuild 8,615ms、triggerbuild 3,269ms、may_trigger 1,942ms、adapter 1,151ms。
- 报告正确写明：单窗口、full opt 构建含 R2PROF 临时计时（~0.1% 级自称）、剩余 4.2× JS 回放与装载缺口、未达到 2× 目标或 Gate 2 完成；未自证完成。

### 5.2 可信度与自证检查（N7）

- 证据链真实可复算：compare JSON 摘要、日志重放耗时、R2PROF 分段和 30m/clean/full 多组实验行相互印证；优化点（excl_ids 9,351→6ms；keyset 1,115→0ms；30m 26.5→11.3s；full 1,146.5→276.9s）方向与量级合理。
- 方法学局限（非阻断）：
  1. full 优化 276.9s 是 **prof+opt** 二进制单次运行，未在去插桩 build 上重跑 full（clean opt 只跑 30m）；baseline full 1,146.5s 是无插桩运行；比值 4.14× 混合了插桩差异（报告称 ~0.1%，未实测）。
  2. 每个 arm 单次运行、无重复/方差；30m clean opt 13.488s 比 opt prof 11.273s 慢 19.6%（报告归因 flush/网络），说明宿主/flush 波动不小；full 侧单次测量的 4.14× 并非严格 benchmark 级置信度。
  3. 30m 线性外推 excl+keyset 节省约 0.62ks（11.211s/4964 calls×242,083 + 1.115s/4141×229,267 ≈ 547+62s），相对实测 full 节省 869.6s 还差约 0.25ks 未逐项归因（可能为 per-call 成本随窗口/策略规模变化或宿主波动）；不影响方向，但报告未做该对账。
  4. 报告 §6.1 的 JS flush 32.2s（62 次并发 HTTP）、上一轮 warm/frozen 数字等未在 evidence JSON 中留存，仅报告文本可查。
- 结论：4.14× 作为“该轮实测记录”可信且未夸大剩余差距（承认仍 4.2× JS、未达 2×），但不是可复现 benchmark 结论；本 QA 不将其提升为性能 Gate 通过。

## 6. 诚实边界核对

- 报告明确声明：仅单代表窗口（2026-12-23~24）；w1~w4/金狗集合/每 pointType/arm 完整矩阵、TPA active、M1-T4+M3+M5 e2e 未覆盖；exact=0 仍受生产 Clock/UUID 未注入限制（53,235 volatile）；性能未完全收口；新实验行保留未删；未跑 live/真实发单/未启动 web；未改 182 主树。核对无误。
- 本次 QA 按任务约束未访问 182、未连 DB、未跑真实回测；因此以下为报告/evidence 单侧声明，未远程独立核验：182 上 DB 行数/终态 `completed`/stats 9 键/实验行保留（9 个 id）/182 主树 HEAD `3edb9f6e` 未改/无真实发单/无 web server/完整性三条实际日志计数（evidence 摘要均为 0）。这些声明与 evidence 内部字段无矛盾。
- 关键边界提醒：evidence `targetCommit` 与报告写的被复跑代码是 `4bf7023ec`（合并前特性底座），不是合并提交 `16507b52d` 的完整树；合并带入的 main 侧提交未在 182 重跑（见 N1）。

## 7. 发现列表

**阻断项：B=0。**

| 编号 | 级别 | 发现 | 影响/建议 |
|---|---|---|---|
| N1 | 中（范围/证据新鲜度） | evidence/报告目标提交为 `4bf7023ec`；合并 `16507b52d` 树还包含 main 侧 `c035ccb4f`/`556c31c99` 等改动（`richer-backtest/src/backtest_io.rs` 的 `engine_id` IdKind 映射、`determinism.rs` 的 exhausted 记录，以及 live engine bridge/graduation guard 等）。静态核对：`richer-core/richer-fa/richer-strategy` 生产 src 零改动，`replay.rs`/门层/因子模板未变；本 QA 在合并树 `16507b52d` 上跑全量测试与 probe 全绿。但严格说 182 B1 复跑未在合并树重跑，报告也未提示 main 在分支开工后前进 | 建议在报告注明该范围或基于 `16507b52d`（或 rebase 后的分支）重跑一次 182；不阻断本次“证据一致 + 优化语义”结论 |
| N2 | 低（文档准确） | 报告 §6.3(2) 与 evidence `optimization.summary` 称“`RuntimeInit` 新增 `cheap_key_set`，`from_backtest` 构造”；实际 `RuntimeInit` 未新增该字段，`cheap_key_set` 是私有字段在 `BacktestRuntime::new` 由 `init.trigger_cheap_keys` 构造（`RuntimeInit` 原有 `trigger_cheap_keys` 来自 `from_backtest`） | 建议更正报告与 evidence 文案；功能/语义无影响 |
| N3 | 低（数字一致性） | full opt flush 在 §6.1 表写 112.4s，§6.4/§6.5 与 evidence profile 写 112.6s（112,614ms）；§1/§7 写 warm 装载缺口 ~3.8×（沿用上一轮 208.7s/54.4s），但本轮 warm 实测 239.822s/54.434s = 4.41×（§5 已如实列 239.8s）；§1 同时写“warm 装载 208s” | 建议统一为 112.6s，并将 warm 装载缺口写为“本轮 4.41×（上一轮 ~3.8×）” |
| N4 | 低（证据完整性/脚本健壮性） | evidence JSON 未收录报告引用的 warm 装载锚点行（builder 只匹配 `frozen`/`回放数据就绪`；旧 builder 有 `warmLoadLines` 匹配 `装载锚定`）、optfull 里程碑对（`milestoneParity` 仅 3 对）、`BuyEval 2,303` 计数、JS flush 32.2s 等；builder 对缺失 compare 文件静默 `continue`，部分字段（窗口/实验 id/优化摘要）硬编码 | 建议 builder 捕获 warm stale/装载锚定行、optfull 里程碑与关键 R2PROF 行，并对预期文件缺失 fail-loud；否则 evidence 无法独立支撑报告全部引用 |
| N5 | 低（宿主路径） | evidence JSON 有 1 处宿主绝对路径 `/home/ubuntu/richer-js-m2parity-b0da/logs/m2parity-js-run.out`；脚本有 2 处 `/home/ubuntu/...` 默认/常量（上一轮 `m2-182-parity-run-evidence.json` 为 0 处宿主路径）。无真实 secret/令牌/key（正则扫描 0 命中）；文件均小（36.6KB/31.0KB/8.3KB） | 如仓库要求 gate 证据无宿主路径，建议改为相对路径/占位符或注明 182 本地路径；不阻断 |
| N6 | 低（回归防线） | 提交未新增针对两处优化的持久单测；现有 `m2_t5_buy_path`/`m2_qa_probes` 等集成测试覆盖门链，但不直接锁 `signal_gate_excluded_ids` 归一化读取与 `cheap_key_set` 缓存一致性 | 建议把本次 QA 的旧 vs 新等价测试（含 fixture pack、边界 counts/cooldown、非字符串 id）与 cheap_key_set 等价断言转为正式单测入库；本次临时 probe 已证明语义并做 3 项 tamper |
| N7 | 低（性能方法学） | full 优化 run 使用临时 prof+opt build 单次测量、baseline full 无插桩单次测量；clean opt 只测 30m；无重复/方差；30m 外推与实测节省约 0.25ks 未逐项对账；报告已披露插桩与 clean-opt 30m，但 4.14× 不是 benchmark 级结论 | 建议正式性能收口前用同一干净 build 重复跑 full 基线/优化臂并记录方差；不阻断本次“优化方向/量级可信 + 语义保持”结论 |
| N8 | 低（API 维护性） | `BacktestRuntime.init` 为 `pub`，而 `cheap_key_set` 在 `new` 时一次性缓存；若未来代码在构造后改 `init.trigger_cheap_keys`，缓存会与 `init` 不一致（当前仓库无此写法；probe 也未发现动态变化）。另 `all_strategies_jsval` 保留为 `#[allow(dead_code)]` | 建议将 `init` 中不可变输入/缓存封装或加文档不变式，避免后代踩缓存过期；可清理死代码 |

## 8. 复现命令与清理

```bash
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m2-182-rerun 16507b52d
cd /private/tmp/qa-m2-182-rerun
git diff HEAD^1 HEAD --stat
git diff HEAD^1 HEAD -- rust/crates/richer-backtest/src/backtest_runtime.rs
source "$HOME/.cargo/env"
CARGO_TARGET_DIR=/private/tmp/qa-m2-182-rerun-target \
  cargo test --offline --manifest-path /private/tmp/qa-m2-182-rerun/rust/Cargo.toml \
  -p richer-backtest -p richer-engine
CARGO_TARGET_DIR=/private/tmp/qa-m2-182-rerun-target-warn RUSTFLAGS="-D warnings" \
  cargo check --tests --offline --manifest-path /private/tmp/qa-m2-182-rerun/rust/Cargo.toml \
  -p richer-backtest -p richer-engine
```

- 临时 probe 与 tamper 均在隔离 worktree 内进行并已撤销；最终 `rust/crates/richer-backtest/src/backtest_runtime.rs` sha256 = HEAD blob `fc3576a35dcb80916505b39201e6f77d634198b846474dc4cdf78185b5872430`。
- 已删除 `/private/tmp/qa-m2-182-rerun-target` 与 `/private/tmp/qa-m2-182-rerun-target-warn`；worktree 仅保留本报告提交；未改 main、未 push、未触碰 Desktop 仓库。
