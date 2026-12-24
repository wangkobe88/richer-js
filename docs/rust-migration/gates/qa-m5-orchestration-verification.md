# QA 独立验证报告：M5 `richer-engine` 编排切片（复验 2：commit `7fd76a85`）

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象（当前结论依据）：`7fd76a858b561c24cc3eb7555ed134ba8b361959` `fix(rust-engine): M5 orchestration QA B1-B5 (wss startTime, degraded graduation, factory, alerts, hooks payload)` —— 首轮验证对象为 `03703df203af46ef2b8f1e55a0028383eb084e78` `feat(rust-engine): M5 orchestration slice (... 112 tests)`（首轮结论 FAIL，B1–B5；修复后复验 2 见 §7，**本片验收 PASS**）
- 方法：`git archive 03703df2` 导出到隔离快照 `/tmp/qa-m5-orch`（未触碰工作树；快照另补同提交的 `config/ src/ scripts/ docs/ test/` 供 `include_str!`/JS fixture 读取）；`/tmp` 快照内离线编译/测试/静态扫描；独立 Node 探针直调 JS 源（/tmp/qa-m5-orch/src）；临时 Rust 探针 `tests/zz_qa_probe.rs`（5 个用例）只加在 /tmp 快照并已删除。除本报告外未改动/创建仓库任何文件，未 commit。
- 规格基线（以仓库当前为准）：`abstract-engine-mechanisms.md` sha256 `fd138dc2d9093c143e0627b852b091903ef925a6d5884c94bec81d5599181dff`；`traders-live.md` sha256 `c3caf31b46be2fe19f08dd806876c0fc34804f1cbe88850dad8ad4b5928705d1`；另核对了 `richer-collector/external-market.md` r4 与 `collector-core.md`。
- 结论口径：**「本片」**=commit 自述的 M5 编排切片（abstract 9 模块 + engine 两子类 + 112 新测试）；**「完整 M5」**=spec §15.2 M5-T1..T9 + §16 验收。

---

## 0. 结论摘要

> **复验 2（`7fd76a85`，见 §7）：B1–B5 全部闭合；本片验收 PASS；完整 M5 仍未完成；非阻塞残留见 §7.4/§7.5。**

| 范围 | 结论（复验 2） | 说明 |
|---|---|---|
| 可编译/单测/静态纪律 | **PASS** | `cargo test -p richer-engine --offline` **324 passed / 0 failed / 0 ignored**（编排 127 + traders 66 + 既有 131），**0 warning**；`cargo check --workspace --offline` rc=0（仅既有 2 条 `richer-config` manifest 警告）；`cargo test --workspace --offline --no-fail-fast` 见 §7.1；生产 `src` 独立静态扫描 0 禁用项；7fd 无 Cargo.toml/Cargo.lock 变更（无新依赖）；零 DB/网络/墙钟（trait 注入） |
| **本片验收** | **PASS**（复验 2） | 首轮 5 个阻断项全部闭合（§7.2 逐项独立探针 + 测试 + JS/spec 对读）：B1 WSS 守护 `last\|\|startTime` truthy 回落；B2 降级态毕业钩子去 watcher 门控 + platform 回落；B3 `ExternalMarketFactory` 注入与 degraded 重建；B4 告警 `IndexMap<token,kind>`/err.code/精确文案/platform 回落/显式 disabled 不接管；B5 钩子 `&Value` 原样 enqueue + backfill 钩子 + M4 `Callbacks` 桥。新发现 3 项均非阻断（§7.3：N1 EnginePullTicks 多 collector 平台未知回落 first；N2 Callbacks 在 both 平台需 per-collector adapter；N3 早退 stale 无消费面）。首轮主路径结论（§2）仍成立 |
| **完整 M5** | **未完成（预期边界外，不构成本轮阻断）** | live 完整执行（`execute_buy_live`/`execute_sell_live` 为显式失败 stub）、live 初始化/恢复/对账/PCS、手工队列（`abstract/manual.rs` 不存在）、真实 adapter（DB/Collector/SenderResolver/EventWriter stats/GateServices 真实取数/TraderFactory/Telegram 等）、M5-T9 fixtures（`rust/fixtures/engine/**` 0 文件）未落盘；OQ-M5-16（`trendFactors`/`preBuy` 所有权）仍 OPEN |

<details><summary>首轮摘要（`03703df2`，已被 §7 复验更新；保留备查）</summary>

| 范围 | 首轮结论 | 说明 |
|---|---|---|
| 可编译/单测/静态纪律 | PASS | 305 passed / 0 failed / 0 ignored，0 warning；workspace 1237/0/3；静态扫描 0 |
| 本片验收 | **FAIL** | B1–B5（见 §3） |
| 完整 M5 | 未完成 | 同上行 |

</details>

---

## 1. 命令与结果（均在 `/tmp/qa-m5-orch` 快照）

| 命令/检查 | 结果 |
|---|---|
| `CARGO_BUILD_JOBS=2 cargo test -p richer-engine --offline` | rc=0；**305 passed / 0 failed / 0 ignored**；日志 `/tmp/qa-m5-orch-test.log`；0 条 `warning:`；新编排测试 112（buy 16 / engines 6 / external 9 / intervals 7 / lifecycle 12 / premise 11 / recover 7 / scans 7 / sell 21 / virtual 16） |
| `cargo check --workspace --offline` | rc=0；2 条既有 manifest 警告（`richer-config` unused dependency `richer-core`）；`richer-engine` 0 warning；日志 `/tmp/qa-m5-orch-check.log` |
| `CARGO_BUILD_JOBS=2 cargo test --workspace --offline --no-fail-fast` | 快照缺 `docs/test/` 时 3 个测试因读不到 `docs/rust-migration/pointtype-arm-matrix.json`/spec 失败（纯快照缺文件，非代码问题）；补齐同提交 `docs/ test/` 后 **1237 passed / 0 failed / 3 ignored**（见日志 `/tmp/qa-m5-orch-workspace-test3.log`；另一次含临时 5 探针为 1242/0/3） |
| 生产 `src` 禁用项扫描（自写 Python，逐文件排除注释） | 0 命中：`.unwrap()` / `.expect(` / `panic!` / `unreachable!` / `SystemTime` / `Date::now` / `.round()` / `unsafe ` / `unimplemented!` / `todo!` / `dbg!` / `println!` / `eprintln!` / `std::fs` / `std::process` / `std::env` / `std::time` / reqwest / tokio / rand / chrono / thread::sleep |
| `#[allow]` 清单 | 仅 `clippy::too_many_arguments` 若干 + `dead_code` 守卫（`scans.rs:613`、`external.rs:749`、`flap.rs:152`、`trade_signal.rs:454`、`experiment.rs:410`） |
| 依赖/O-15 | `git show 03703df2 -- rust/Cargo.lock rust/crates/richer-engine/Cargo.toml`：仅新增 `richer-collector = { path = "../richer-collector" }`（Cargo.lock +1 行）；`richer-collector` 仅依赖 core/supabase（dev fa），无环；方向符合 abstract §15.1；无新外部依赖/异步/网络/EVM/加密 |
| 独立 Node 探针（/tmp/qa-m5-orch/src） | `buildFactorValuesForTimeSeries({age:2,currentPrice:1.5,firstPrice:0.1,earlyReturn:5})` → 410 keys / JSON 369 keys（356 个 null，含 `collectionPrice/launchPrice` 别名；`cheatFamousDominancePct/cheatFamousDominance` 2 键不在 FA 490 键集）；`buildPreBuyCheckFactorValues({canBuy:true,checkReason:'跳过购买前检查'})` → 91 keys，与 Rust 硬编码跳过投影 **91/91 键序与值全等** |
| 临时 Rust 探针（已删） | 5 项：trendFactors 4 keys（vs JS 369）；fullyClosed 无 buyTime（实际与 JS 一致，更正初读）；graduation 降级态 managed=false；外盘两 token 失败 alerts=1 且文案以 managed 计数开头；watch 成功 state 无 platform 回落；hook payload 字段子集 |

---

## 2. 独立确认通过/正确的面（PASS）

- **lifecycle（§2/§5.6/§8.5）**：`initialize` 顺序（实验加载/实体→config→resolve pack+Gate0→组件/组合创建→data sources→Stopped/initialized）与错误文案「实验加载失败: 未找到实验」一致；Gate0 失败不写 status；`initialize` 后 cash 取 `initial_capital`；`start()` 立即返回、置 Running 并写 `{status:'running', started_at, stopped_at:null, updated_at}`、重复 start 仅 warn；`stop()` 清 intervals→debouncer→eventWriter→senderResolver→collectors→external watcher→throttle，置 Stopped、快照、写 `{status:'stopped', stopped_at}`；`event_recording_config` 按 OQ-M5-7 quirk 仅构造读取（默认配置），未误读实验 config；`_createPortfolioSnapshot`/`_checkAndCalculateStats`（含失败路径与 `_lastStatsTime` 更新）/`_getBnbUsd`/`_getHolding`/`_getAllHoldings` 插入序/`get_status`/`stop` 重复调用幂等。
- **signals（§5.5–§5.7）**：live 信号插入首次失败 → error 日志 + 150ms `SignalInsertRetry` + 重试成功注册行并 flush 延迟 metadata/status、二次失败 `SignalRowLost` + 跳过延迟写；metadata 串行/缓存命中免 SELECT/UPDATE 失败删缓存/成功才提交缓存（含 direct fields cache 提交）；status 合并 reason 覆盖 message、tradeResult 全分支、executed_at/status、缓存删除；通知过滤（backtest/事件配置/buy indices {1,3}/50 帽/sell none/onlyExecuted）；`processSignal` 成功/失败/未知动作/已停止/未初始化异常/执行异常回写（error 字段为字符串而非 stack，见 §4）；`normal` 丢弃写 blocked metadata 且不写终态。
- **buy_path（§4.1/§4.2/§5.1/§5.2）**：`_onFactorsUpdated` 指标/重启锚点消费/卖分支硬出口顺序（premise→firstBlock→noBuy→slam→postFillWash→postFillRtWave→stopLoss→策略卖腿）/买分支（observation→FP retry 接管→per-tick 可开关→debounce）；`_runBuyEvaluation` 早退门（因子/池/买入中/已持仓/tokenLocks/cumLossLock/manualBuyLock）；`_evaluateBuyPath` 全序：策略评估（resume 直传）/前提腿让位/T110 节流与 unanchor/价格/fire 锚/信号落库失败不耗触发/signalGate metadata（`legId/triggerNo/maxTriggers/cheatRecheck/recheckCondition/bpPassLevels` 键序）/pointType 分类写 DB/normal 丢弃耗触发/统一门层（gatePass 副作用 metadata→status→FA 投影；fp 拒登记 fpRetry）/manualBuyLock 执行前写 failed/通过路径 preBuy 跳过投影/执行成功副作用（markAsBought、recordStrategyExecution、setBuyState、markBoughtByPointType、markEntryActivity（resume 取 registeredAt）、markEntryWeakZhuang、premise arm、repeat rebought、毕业竞态补卖、burst arm + metadata、token status bought）；finally 清 buying/clearBuyFire；买金额/cards/quota 数学；preBuy 跳过投影 91/91 与 JS 逐键一致。
- **fp_retry（§4.3）**：登记仅 budget 正整数且 signalId 非空、metadata `{budget, firePriceBnb, signalCreatedAt, attempts:[]}` 键序；tickCheck expired 优先（严格 >30s）/spacing 200ms/expired/skip/仍拒/耗尽/通过元数据形状与 `skipped/exhausted` 条件键；T203d AST 条件复评翻假 noteSkip 不烧预算、异常 warn 保守跳过；unified 重评通过 resume 复用 gateLayer（零二次取数）+ 续跑不覆写 pointType（重评仍拒不留 pointType）；attempts 键形状；inflight 防重入。
- **sell_path（§6.1–§6.6）**：入口守卫顺序与文案；卖出过滤门（无配置/检测腿早退 3 键、blocked 去重按 token|leg+rule、blocked 行形状/createdAt 回退/不写缓存、冷却起算）；确认窗（bypass 留痕 `{mode:'bypass'}`、touch 带腿级三键与 byType typeKey、fire 重读因子、reconfirm 条件恢复不卖、maxWait forced 仍重评、filter blocked 冷却）；`emit_sell_signal` 守卫（selling/manualSellLock/externalTrailingExit 唯一例外/cooldown）、卡 sizing（all/min/负数/0 卡）、信号对象、metadata 键序（stallClose/sellPointType/sellGateLayer/sellDebounce/emitMetadata）、成功副作用（recordStrategyExecution、清确认、premise fail revert、exitKind + `weak_zhuang` hit、cumLoss、lockTokenAfterSell）；硬出口策略构造/名称/日志（firstBlock/noBuy/slam/postFillWash/postFillRtWave/stopLoss price/time/burstCooldown/graduation/cheatExit/external）；`emit_graduation_sell` 幂等标记后置成功。
- **scans（§4.4/§6.6/§6.7/§8.5）**：holdings 兜底扫描（毕业优先→止损→断流 60s 卖腿评估）；stalled 预扫（足额水位优先、严格 `>`、全部卖腿）；burst（view→evaluate→release clear / sell 策略 name+burstCooldownInfo 仅 strategy 不入 metadata）；premise 扫描（due/holds→confirm fail 后重建因子评估）；WSS 守护的两级 reconnect/wss_down/recovery（除 B1 的 startTime 失败面）；market regime 行形状/失败计数；监控淘汰保护集（holdings/buying/selling/buy+卖去抖/restoreAnchors）与仅 monitoring/minAge；graduation 幂等与 live 告警/非 live 卖出；`handle_new_token` 去重（`token-bsc`）、fourmeme/flap record 字段与 material-id 提取、gang 拒绝、save 错误不重试。
- **intervals（§2.4）**：stalled/burst/premise 1s 驱动仅在启用时 init 注册；`run_main_loop` 注册 collectors 启动 + external retry（degraded 或 watcher 在）+ snapshot/stats/wssDownGuard/prune/marketRegime/stopLossScan，注册后立即返回；timer 触发按 handle 重排、stale handle 忽略、unknown callback no-op 重排；stop 清空。
- **virtual（§7.1/§7.2）**：`_calculateBuyAmount` 现金门与文案；`_buyAmountFor`（manualAmountBnb/cards/quota 缩放表达式）；`execute_buy` 卡账本/round ledger/额度元数据/异常包装；`execute_trade` PM fee 0.005、Trade 行（isVirtualTrade/success/createdAt=metadata.timestamp/pending→success）、失败不落 trade 行、`!result`/异常分支；`execute_sell` 部分/全清、PM 精确 Decimal、卡账本写回/全清删卡/轮账本累计/已完成交易对/清 round ledger+markSold+updateTokenStatus sold+clearBuyState+external disarm、1e-9 钳制与单票失败隔离（recover 测试）、卖出状态与错误语义。
- **recover（§8.1/§8.3）**：trades 升序排序（含 NaN 容错）、跳过 !success、fee 0.001、卡账本重放独立于 qty/price 门（0 删）、Insufficient 相对 1e-9 钳到 avail 重试/真超卖不钳、单票失败隔离、`restoreHeldTokenPoolState` 元数据补齐（名称/总量/creator/txHash/platform）、单平台回落/双平台不冒充（addToken 缺省 fourmeme 与 JS 一致）、buyTime/buyPrice 回退、restoreAnchors、首 tick 锚点落位消费。
- **external（§6.8，除 B2–B4）**：配置 `drawdownSellPct` 非法精确文案、`enabled===false` 不初始化/不注册重试 interval；init 失败/缺失 watcher 降级 fail-closed + ERROR + 告警一次；`arm` 失败保留 managed/告警；`disarm` 清理并 unwatch + 日志；`on_external_market_price` 未接管忽略/持仓失效 disarm/首峰不卖/Decimal 25% 恰线（7.5001 不卖、7.5 卖）/新峰不卖；`retry_external_market_watcher` rearm + 重评触发 + 无持仓 disarm + degraded start 恢复；`live_graduated_info` FA quote 短路 / DB 补全（quoteToken/quote/dexPool）/FA graduated=true 不降级/DB 错回退；`register_graduated_holdings_for_external_market` 不受 watcher 门控且传 dexPool；7 个内盘卖腿抑制点（burst/stalled/holdings 扫描跳过、evaluate/reconfirm/emit 守卫与 externalTrailingExit 例外、execute_sell 全清 disarm）。
- **engine 子类（§2.3/§8.5）**：FourMeme/Flap 的 ws_section（fourmemeWs/flapWs）、名称、Flap `platform_override=['flap']`、平台集合、`build_token_info`（Flap 无 name、`_fl`、created_at/pairAddress）、collector start 延后至 start()、timer 委托、process_signal 委托、`on_collector_*` 三钩子接线与 quote_set 透传（载荷字段问题见 B5）。
- **不变量/口径**：PM `averagePurchasePrice` 缺失回落 `token.buyPrice`；`_getAllHoldings` 插入序；`normal` 丢弃落行不调终态；`burstCooldownInfo` 仅 strategy；external 配置硬 throw；Gate0 fail-fast 不写 status；collector 不调 setExperimentId（无此调用）；EngineFa/Collector/GateServices 全 trait 注入零 DB/网络/墙钟。

---

## 3. Blocking 清单（本片 FAIL 依据）

### B1（blocking，守护失效）`check_wss_down_guard` 忽略 `collector.stats.startTime` 回退；「从未收到消息」的 collector 永不自愈/永不置 `wss_down`

- **位置**：`rust/crates/richer-engine/src/abstract/scans.rs:277-330`（关键 `290-297`）；`rust/crates/richer-engine/src/traits.rs:325-333`（`Collector` trait 无 stats/start_time）；测试 `tests/m5_orchestration_scans.rs:31-36` 反锁该错误行为。
- **最小反例**：一个 collector 在 `start()` 后 `get_last_message_at()==None`（消息从未到达），其 stats `startTime=t0`；时钟推进到 `t0+300000`/`t0+900000`，调 `check_wss_down_guard()`。
  - 期望（JS `FourMemeWssTradingEngine.js:6327`：`const since = last || c.stats?.startTime || null;`，spec §8.5 第 1312 行同文）：以 `startTime` 为锚，300s 时 `forceReconnect` 被调用，900s 时 `wss_down_flagged=true` 并 `update_status('wss_down')`。
  - 实际（Rust）：`let since = match last { Some(t)=>t, None=>continue }` → `anyAnchor=false` → 直接 return；`force_reconnect` 0 次、不置 flag、不写状态（探针与测试 line 33 注释「no last message → no anchor → no flag, no reconnect」反锁）。
  - 附带：`last=Some(0.0)` 时 JS `0` 为 falsy 会回落 `startTime`，Rust 视为有效锚点 → `silent=now-0` 巨大值误报 `wss_down`。
- **spec/JS 依据**：abstract §8.5 `_checkWssDownGuard`（行 1312）；JS `FourMemeWssTradingEngine.js:6318-6358`；M4 collector 实际在 `start()` 写 `stats.start_time`（`richer-collector/src/collector.rs:754`, `CollectorStats.start_time` line 151）。
- **影响**：这正是守护要覆盖的「僵尸/从未连接 WSS」场景：Rust 下既不会周期强制重连，也不会进入 `wss_down` 状态与告警；与 JS/规格直接相反。
- **修复方向**：`Collector` trait 增加 `get_stats`/`start_time`（或 `get_last_activity_at` 明确等价面）；`since = last.filter(truthy).or(stats.start_time)`；按 JS truthiness 处理 0/NaN；更新 `FakeCollector` 与测试（补 startTime 反例，不再断言无锚）。

### B2（blocking，DIV-M4-001 安全契约）降级态的 `handle_graduation` 仍被 `if (external_watcher.is_some())` 门控；平台回落缺失

- **位置**：`rust/crates/richer-engine/src/abstract/scans.rs:446-487`（门控 line 470）；`rust/crates/richer-engine/src/abstract/lifecycle.rs:1227-1245`（init 失败置 degraded、watcher 可为 None）。
- **最小反例（已探针）**：live 引擎、`externalMarket.enabled=true`、未注入 watcher（`WorldOpts{with_external:false}`）→ init 后 `external_market_degraded=true`、`ports.external_watcher=None`；seed bought 持仓 `0xaaa`；`handle_graduation({token:'0xaaa', fundsBnb:Some(15), quote_token:None, quote:Some('0xq')...})`。
  - 期望（external r4 §2.7.1.1 表 A、§2.7.3 第 1 条 DIV-M4-001 E5：「降级态下恢复持仓钩子与毕业钩子仍必须执行（不得被 `if (this._externalMarketWatcher)` 跳过），在恢复完成/`_handleGraduation` 事件处把已毕业持仓加入 managed/抑制集与待订阅集，并后续新毕业同样先加入 managed 再尝试订阅」；且 platform 按 JS `token.platform || (info.quote !== undefined ? 'fourmeme' : null)`）：`external_managed_tokens` 含 `0xaaa`、`external_watch_info` 含其条目、随后周期 retry arm。
  - 实际（探针输出）：`degraded=true managed=false watch_info=false`（因 `ports.external_watcher.is_some()` 为 false 整段跳过；`alerts` 2 条=init 告警+毕业告警）。
  - 另：Rust 把 `Some(token.platform.as_str())` 传给 arm（`PoolToken.platform` 为空时为 `Some("")`），未实现 JS 的 `|| (info.quote !== undefined ? 'fourmeme' : null)` 回落；即便 watcher 存在，fourmeme 毕业且 token.platform 空时平台记录偏差。
- **spec/JS 依据**：external r4 §2.7.1.1、§2.7.3（行 657/662）；JS `FourMemeWssTradingEngine.js:6265-6278`；abstract §6.8 第 1065/1068 行。
- **影响**：watcher 初始化失败/缺失期间发生的 live 毕业事件不会进入 managed 抑制集 → 7 个抑制点不生效 → 旧内盘卖腿仍可能按陈旧内盘价经 PCS 自动卖，违反 fail-closed 安全契约。
- **修复方向**：去掉 `external_watcher.is_some()` 门控（改为 `qty>0` 且非显式 `enabled:false`；显式关闭不接管）；补 `armPlatform` 回落；补「降级态 graduation」测试（参照外部 spec §7.4 E5）。

### B3（blocking，DIV-M4-001 重建不可达）无 `ExternalMarketFactory`：watcher 构造失败（port=None）时重试永远无法重建 watcher

- **位置**：`rust/crates/richer-engine/src/abstract/external.rs:43-129`（init 仅检查 ports 是否已有 watcher；缺失直接 degraded）、`605-638`（degraded retry 只对现有 instance 调 `w.start()`）；`src/abstract/lifecycle.rs:305-332`（`EnginePorts` 无 factory）；`src/traits.rs` 只有 `ExternalMarketWatcher`（无 `ExternalMarketFactory`）。测试 `tests/m5_orchestration_external.rs:123-180` 仅覆盖「已有实例 start() 失败→再 start() 成功」，absent 用例只断言 attempts/failures 递增（169-180）。
- **最小反例**：live 引擎 external 启用，watcher **构造期**失败/未注入 → `external_watcher=None`、degraded=true；每 `retryIntervalMs` 调 `retry_external_market_watcher()`：`Some(w)` 为 None → 每次都 Err("ExternalMarketWatcher 未注入")，`retry_failures++`，`degraded` 永远 true，managed 永远无法 arm（watcher 永不重建）。
- **spec/JS 依据**：abstract §11.1 行 1488 明确「`ExternalMarketWatcher` trait（M4 实现）+ `ExternalMarketFactory` 注入」；external r4 §2.7.1.1/§2.7.4：每轮「尝试重建 watcher + 对全部 managed 毕业持仓 arm …… 重建成功则置 `_externalMarketWatcher=watcher`、`_externalMarketEnabled=true`、解除 degraded」。
- **影响**：构造失败路径的 DIV-M4-001 周期恢复不可达（只能进程重启）；仍保留抑制（fail-closed 部分正确），但契约要求的自愈与恢复缺失。
- **修复方向**：在 `EnginePorts` 增加 `external_market_factory: Option<Box<dyn ExternalMarketFactory>>`（或等价构造回调）；degraded retry 先 `factory.create(cfg)` 重建并 start，成功清 degraded/enabled 并 arm 全部 managed；补构造失败→重建成功测试。

### B4（blocking，外盘 arm 告警/状态契约）失败告警去重键为全局 `"WATCH_FAILED"`、文案首字段错填 managed 数量、忽略 err.code；成功态缺 `st.platform = w.platform || platform`

- **位置**：`rust/crates/richer-engine/src/abstract/external.rs:132-213`（成功回写 175-187；失败 199-210；managed 提前 add 140-149）；`disarm` 216-230；测试 `tests/m5_orchestration_external.rs:183-217` 只对同一 token `0xbbb` 连调两次失败，掩盖跨 token 去重问题。
- **最小反例（已探针）**：
  1) watcher `watch()` 失败状态下依次 arm `0xaaa` 与 `0xbbb`：JS `_externalAlerted` 为 `Map<token, kind>`（`FourMemeWssTradingEngine.js:164,5728-5729`），两 token 各告警一次、`kind = err.code || 'WATCH_FAILED'`；Rust 探针 `alerts=1`（`IndexSet` 只存全局 `"WATCH_FAILED"`，第二 token 被吞）；`err.code` 被忽略恒 `"WATCH_FAILED"`；`disarm` 按 token `shift_remove` 永远清不掉该全局键（后续同 token/新 token 失败永久静默）。
  2) 失败告警正文：Rust 探针 `first_msg="1 外盘订阅失败（watch boom）；已停止该票原内盘卖腿（不再按陈旧内盘价盲卖），请人工核查/处置: 0xaaa"`（首字段是 `external_managed_tokens.len()`）；JS 期望 ``${symbol||t} 已毕业出外盘，但外盘行情订阅失败: ${err.message}。已停止该票原内盘卖腿（不再按陈旧内盘价盲卖），请人工核查/处置: ${t}``。
  3) `watch()` 成功但 `WatchInfo.platform=None` 时传入 platform `"fourmeme"`：JS `st.platform = w.platform || platform`；Rust 探针 state 为 `{peakPriceBnb,lastPriceBnb,drawdownPct,pair,quoteToken}` 无 `platform`（只 `if let Some(p)=info.platform` 才写，未回落入参）。
  4) 附带：`arm_external_market_watch` 在显式 `enabled:false`（watcher None 但非降级）也先 add managed/watchInfo 再返回 false；JS `_armExternalMarketWatch` 首行 `if (!this._externalMarketWatcher) return false;` 在 add 之前（DIV-M4-001 只要求降级态提前接管）。
- **spec/JS 依据**：external r4 §2.7.4（行 686-696）；JS `FourMemeWssTradingEngine.js:5697-5741`。
- **影响**：操作员告警漏发/文案错误（把数量当币名）、错误码无法分级去重；成功接管后 `st.platform` 缺失影响 `externalMarket` 元数据平台留痕；显式关闭场景仍抑制内盘卖腿。
- **修复方向**：`external_alerted` 改为 `Map<token, kind>`（成功/ disarm 按 token 清）；`kind = err.code || "WATCH_FAILED"`；按 JS 文案传 `token.symbol || t` 与 `err`；成功写 `platform = w.platform.or(platform)`；仅 degraded/fail-closed 路径提前 add managed（显式 disabled 直接返回 false）；补跨 token 告警与文案测试。

### B5（blocking，`wss_events` 持久化与 collector 钩子契约）钩子载荷字段残缺；无 `onBackfillTokenCreate` 钩子与 M4 `Callbacks` 桥；测试反锁「requestId 不在 payload」

- **位置**：`rust/crates/richer-engine/src/engine/fourmeme.rs:130-192`（`hook_token_create`/`hook_graduation` 只重建子集 payload；无 backfill 钩子）；`rust/crates/richer-engine/src/abstract/scans.rs:28-43`（`NewTokenInfo`/`GraduationInfo` 无 `offers/tokenAmount/fundsQuote/blockNumber/blockTimeMs/txHash` 等字段）；测试 `tests/m5_orchestration_engines.rs:203-278`，其中 `223` 注释「requestId is not in the wss_events payload (persisted token row only)」并断言 `get("requestId").is_none()`；`tests/m5_orchestration_engines.rs:143-161` 刻意构造含全部 flap 字段的 `token_info` 但测试只断言少数字段。
- **最小反例（已探针）**：
  - fourmeme `token_create`（info 含 `requestId:"req-1"`）：JS `onTokenCreate(info) => _eventWriter.enqueue('token_create', platform, info)`（`FourMemeWssTradingEngine.js:1328-1330`）→ payload 含 requestId；Rust probe payload `{"token","symbol","name","blockTimeMs","txHash","creator","blockNumber","totalSupply"}` 无 `requestId`。
  - flap `token_create`（info 应含 `eventTsSec, creator, nonce, token, name, symbol, meta, taxToken, blockNumber, blockTimeMs, txHash`，collector-core §2.2 行 212）：Rust payload 丢弃 `eventTsSec/nonce/meta/taxToken`（`NewTokenInfo` 有字段却未拼入），且若传 `total_supply` 会多出 JS flap info 没有的 `totalSupply`。
  - graduation：fourmeme info 应含 `{token, offers, quote, fundsBnb, blockNumber, blockTimeMs, txHash}`、flap 应含 `{token, dexPool, tokenAmount, fundsBnb, fundsQuote, quoteToken, blockNumber, blockTimeMs, txHash}`（collector-core §2.2 行 213-214）；Rust 探针 payload 仅 `{"token":"0xaaa","fundsBnb":15.5,"quoteToken":"0xquote","dexPool":"0xpool","quote":"0xquote2"}`，缺 `offers/tokenAmount/fundsQuote/blockNumber/blockTimeMs/txHash`（`GraduationInfo` 结构体根本无这些字段）；且把 fourmeme/flap 两平台字段混为一结构（测试 `graduation_info()` 同时塞 quoteToken+dexPool+quote，真实平台永不并发）。
  - 协议缺口：M4 `richer_collector::sinks::Callbacks`（`sinks.rs:706-746`）向引擎交付完整 `&Value` info；M5 wrapper 未实现该 trait/无适配桥，真实 collector 接入必须经自定义结构体丢字段；`onBackfillTokenCreate`（T426「只 enqueue wss_events kind='token_create'」）在 M5 无钩子（`FourMemeWssTradingEngine`/`FlapWssTradingEngine` 均无方法）。
- **spec/JS 依据**：abstract §2.3 step 20（行 274/653：「collector 回调 onTokenCreate… → `_eventWriter.enqueue('token_create', platform, info)`」）；§5/§8 与 collector-core §2.2（行 211-215 精确 info/payload 形状）；JS `FourMemeWssTradingEngine.js:1328-1346`。
- **影响**：`wss_events` 是持久化数据源（T426 backfill 水位、M6 读取、回测/离线重建、flap quote map 水位、叙事年龄锚）；缺失 `blockNumber/txHash/blockTimeMs` 等字段与 JS 行形状不一致，无法通过 M5-T9 fixture/与 JS 对拍；backfill 路径缺失导致停机空窗 token_create 无法按 T426 补行。
- **修复方向**：钩子/record 输入采用完整 info（直接接收 `&Value` 或补齐字段且按平台精确形状）；`enqueue` 原样传 info（不重建子集）；增加 `on_backfill_token_create`（只 enqueue）与 `Callbacks` 适配；补四/fourmeme/flap 两平台 payload 逐键对拍测试并删除错误的「requestId 不在 payload」断言。

---

## 4. 非阻塞遗留 / 结构偏差 / 覆盖弱项

### 4.1 OQ-M5-16 开放项（`trendFactors` / `preBuyCheckFactors` 所有权）——不是本轮 blocking，但 M5-T9 冻结前必办

- spec §17.2 **OQ-M5-16 明文 OPEN**：`FactorBuilder.buildFactorValuesForTimeSeries` 与 `buildPreBuyCheckFactorValues` 归 `richer-fa`（M1）但 M1-T4 spec 未展开，「须 M1 FA owner 补权威/夹具后再冻结 M5 信号 metadata 逐键 fixture；M5 只消费输出」。
- 现状：`richer-fa` 未提供这两个函数；M5 在 `lifecycle.rs:1689-1696` 自写 `build_factor_values_for_time_series` = 原始 `jsval_to_json` 全量透传（buy `buy_path.rs:937-939/1211`、sell `sell_path.rs:571`、observation 经 buy_path 传入）；`buy_path.rs:1359-1456` 硬编码 `build_pre_buy_check_factor_values_skipped`。
- 独立对拍：
  - **preBuy 跳过投影精确**：Node `buildPreBuyCheckFactorValues({canBuy:true,checkReason:'跳过购买前检查'})` 与 Rust 硬编码表 **91 键、键序、值全等**（无差异）；但它与 M2 `richer-backtest/src/prebuy.rs::build_pre_buy_check_factor_values` 是第二份实现（owner 去重待办，M5 禁止依赖 backtest）。
  - **trendFactors 不等价 JS**：对稀疏/脚本化 FA map `{age,currentPrice,firstPrice,earlyReturn}`，JS 输出 410 keys（JSON 369 keys，其中 356 个显式 null + `collectionPrice/launchPrice` 别名 + 固定白名单序）；Rust 输出 4 keys。即使真实全量 FA map（含 T4G 投影 67 键）也仍会有差异：JS 显式保留已退役的 `cheatFamousDominancePct/cheatFamousDominance` 两个 null 键（M1-T4h 说明其不应由 FA 发射），以及渐进键如 `holderTrendRecent4RiseCount`（JS `?? null` → null 键在场，Rust FA/透传缺键）；键序在 README 对拍口径下对象键序无关，但「缺失 ≠ null」成立。
- 结论：按当前 spec 状态**不判 blocking**（OQ-M5-16 OPEN，M5 只消费输出；spec §5.2/§5.4 亦写「全量透传」），但 `metadata.trendFactors` 逐键 fixture 在权威冻结前不应验收；建议由 M1 `richer-fa` 落唯一实现（白名单+显式 null+别名+extras），M5 替换本地 helper，M2 prebuy 复用同函数。

### 4.2 观测/统计/监控形状（stub/不完整，非交易决策，建议后续收口）

1. **`get_stats`（`lifecycle.rs:1441-1558`）严重子集化/硬编码**：对比 JS `FourMemeWssTradingEngine.js:6669-6700`：collectors 缺 `stats` 字段；`senderResolver/eventWriter/factorAggregator/tokenPool` 恒 `null`（即使端口已注入）；`metrics` 只输出 4 键，缺 JS `metrics` 的 `totalTrades/successfulTrades/failedTrades/totalSignals/executedSignals`（quirk 恒 0 也应按 OQ-M5-6 输出 0）、`lastFactorsUpdatedAt`、`lastBuyEvalAt`；`engine.id` 每次查询重新调用 `ids.engine_id("engine", now)` 而非构造期固定 `_id`（JS `fourmemeWs_<ts>`）；测试 `m5_orchestration_lifecycle.rs:223-229` 只断子集。
2. **`getMetrics`（`lifecycle.rs:785-814`）**：`summary` 恒 `null`，JS 在 `_roundSummary` 存在（initialize 恒建）时返回四字段 undefined 的对象（JSON `{}`）；`portfolio` 只出 `totalValue/positionCount`（其余 JS 为 undefined 省略，JSON 等价，可接受）；engine.id 同上不稳定。
3. **`build_portfolio_summary`（`lifecycle.rs:816-862`）**：position 输出 `symbol/averagePurchasePrice/pnl/pnlPercentage` 键，而 JS PM position 无这些字段（JSON undefined 被省略；spec §5.6 行 860 明示 quirk「undefined」）；未在引擎内调用（M6 API 面），但属可观察形状偏差。
4. **observation 集成（`buy_path.rs:575-604`）**：Rust 直接 `repo.insert_signal` 且 `let _ =` 吞错（无 JS `_save().catch(warn '观察信号落库失败')` 等价日志）；无任何编排测试触达 `on_factors_updated`→observation 路径（仅 lifecycle init 测试），属覆盖缺口。
5. **`prune_interval_step`（`scans.rs:430-443`）** 缺 JS `_tpaGateService.trimWalletTicksBuffer()`（§2.4 step 7②）；`stop()` 缺 `FA.setMarketFeedEnabled(false)`/`_cheatCheckService.drain`/`_cheatProjectedTokens` 清理（端口未暴露，注释未逐项登记）。

### 4.3 构造/配置/日志/Parity 细节

1. **`initialBalance` 默认 100 未在子类构造体现**：spec §1.2 行 130/§2.2 行 229（JS `FourMeme` 构造 `engineConfig.initialBalance || 100`）；Rust `engine/fourmeme.rs:24-33`/`flap.rs:24-33` 未设默认，`initial_balance=None` 时 `parse_initial_balance`（`config.rs:361-376`）取实验行 `initial_capital` 否则 10；`with_initial_balance(Some(0))` 也回落行/10（JS 0 假值→100）。测试 World 行 `initial_capital=100` 与 `with_initial_balance(Some(..))` 掩盖此差异；run-engine 路径（spec §2.4：未传 initialBalance→FourMeme 默认 100）将来会命中。建议包装构造默认 `Some(100)`。
2. **`SellConfirmDebouncer` 中性占位参数错**：spec §1.4/JS `sell-debounce.js:48-50` = `{debounceMs:0,minTicks:0,maxWaitMs:120000}`；Rust `lifecycle.rs:632-637` 用 3500/5/120000、`lifecycle.rs:1161-1166` 用 `ws.signal_debounce_ms`(默认1500)/0/`ws.signal_debounce_max_wait_ms`(默认5000)。每次 touch 必带腿级 opts，当前不产生行为差，但形状/默认与 spec 不符，建议对齐并补构造参数断言。
3. **告警/日志文案偏差（observation 面，不阻断决策）**：
   - `_emitSellSignal` 日志缺 tick=null 的「（去抖确认后）」后缀（`sell_path.rs:484` `let tick_suffix=""`；JS 4356；spec §13.1 第24条明确该 quirk）；其余日志（BuyEval earlyReturn undefined→Rust 输出 NaN、SellEval 数值格式、Graduation `graduationProgress` 未 toFixed(3)、funds null→0、外盘日志）亦与 JS 文本不完全一致。
   - **`evict_stale_monitoring_tokens` 日志占位符**：`scans.rs:421` 输出 `监控超时票淘汰 | {symbol} age=>h`（缺 addr 与真实小时数，`">"` 字面量）；JS 3899-3900 ``监控超时票淘汰 | ${symbol} ${addr} age=${(ageMs/3600000).toFixed(1)}h``；另 `symbol` 用 `get_token(&addr_lower)` 查原大小写键，混合大小写票会查不到。
   - `handle_new_token` `discovered_at` 用原始 `block_time_ms` 未 `Math.floor(ms/1000)`（`scans.rs:581-584`；JS 6127/6151）；真实 collector `blockTimeMs = blockTimeSec*1000` 通常为整秒，风险低但应复刻；`build_token_record` 平台写传入原值而非归一 fourmeme/flap，`creator_address` 空串被省略（JS 保留 `""`）。
4. **虚拟执行小差**：`execute_sell` trade metadata 仅在 `Some` 时写 `buyPrice/profitPercent/holdDuration`（`virtual.rs:391-399`），JS 始终写三键且缺失为 `null`（JS 4576-4581；缺失≠null）；Rust 在 virtual 返回 outcome 中补 `qty_sold`/`price_usd`（JS virtual executeTrade 无这两键；影响 manual 结果 payload `qtySold` null vs 数值）；`execute_buy` 忽略 `signal.buyPrice` 回落（JS `signal.price || signal.buyPrice || 0`，`virtual.rs:141-145`）；`execute_trade` PM 失败统一走 Err 分支日志文案「PortfolioManager.executeTrade 异常」而 JS 对业务失败走「交易执行失败」+ `'未知失败原因'` 缺省（行为结果字段一致，日志/空值文案略差）；`execute_buy` 成功日志卡片后缀格式与 JS 文本可能不同。
5. **外盘状态细节**（除 B2–B4）：`on_external_market_price` 缺省 `lastEvent.kind` 写 `"price"`（`external.rs:456`）而 JS 为 `evt.kind || null`；`eventTsMs=Some(0)` 被当 0 而 JS `|| Date.now()`（`external.rs:407`）；`trigger` 元数据 `pair` 只取 `evt.pair` 未 `state.pair || evt.pair`（`sell_path.rs:934-937` vs JS 5920）；`emit_external_trailing_exit_sell` `peakPriceBnb` 缺省 `"null"` vs `String(undefined)`、`price_bnb_str`/`eventKind` 空串真值边界；`disarm_external_market_watch` 删 `external_watch_pending`（spec §2.7.4 明示「不删」；当前同步模型该集合未用）；`init_external_market_watcher` 显式 disabled 会把已注入 watcher 置 None 不 stop（未启动，无泄漏）。
6. **`scan_stalled_sell_legs`（`scans.rs:120`）** 缺 JS 方法首行 `if (!this._stalledSellLegScanEnabled) return;` 守卫（当前仅靠 interval 未注册；直接调用会越权扫描）。
7. **隐藏兜底/接线假设**：
   - `fresh_wallet_loader` 为 `None` 时 `lifecycle.rs:1227-1241` 静默 `set_fresh_wallet_profiles(None)`（不报错/不告警）；spec §2.3 step17/§11.1 要求必须注入且加载失败 throw；生产漏注入会静默改变 `freshWalletHoldPct` 方向。测试 World 未注入 loader，正是靠该兜底跑通。
   - `EnginePorts.base_root` 默认空对象 → 不注入 base/default.json 时 ws 默认用代码默认（1500/5000）而非 base（200/1000）等；生产 adapter 必须注入。
   - **`_gateLayerPullTicks` / `_cheatRingPull` 引擎侧未接线**：`Collector::pull_token_ticks`（traits.rs:328）与 `AbstractEngine::platform_for_token`（lifecycle.rs:766）零调用；`buy_path.rs:56-83` 传 `effects=None`，core `gate_orchestrator.rs:292-293` 注释假设 `pullTicks` 在构造 GateServices 时捕获，但 EnginePorts 持有 `Box<dyn Collector>`，外部 GateServices 无法取得 collector 环；真实门层取数一次/零 DB 需 adapter 协商共享源（spec §5.3 step 6）。列为接线留待项。
   - `update_signal_metadata` 支持 `direct_fields` 但 `SignalRepo::update_metadata` 只收 metadata，direct 两列既未落库也未在 repo 契约暴露（当前无调用方传 direct_fields，属前瞻接口缺口）。
8. **文档/结构**：`src/lib.rs` 文档仍写「Not yet landed ... orchestration, scans/recovery/manual/live/external wiring」；`src/abstract/mod.rs` 写 M5-only slots「are staged in later M5 slices」——与已落盘模块不符（如 `manual.rs` 确实未落盘）；`abstract/live.rs` 仍仅 84 行 `live_record_trade`（traders 切片产物），无 live 编排。建议更新注释并显式列未落模块。

### 4.4 测试质量/覆盖（非阻断但需补强）

- **反锁 bug 的测试**：`m5_orchestration_scans.rs:31-36`（无 last message 不锚定，与 JS `stats.startTime` 相反）；`m5_orchestration_engines.rs:223`（断言 requestId 不在 wss_events payload，与 JS enqueue info 相反）；`m5_orchestration_virtual.rs:472`（手工改写 event_recording_config，绕过构造 quirk 校验路径，可接受但应注明）；`m5_orchestration_external.rs:201-209`（同 token 失败两次测去重，未测跨 token）。
- **覆盖缺口**：无 degraded 态 `handle_graduation` 测试（仅 register 路径）；`wss_down_guard` 无 startTime 用例；无 `on_factors_updated`→observation 落库/失败 warn 集成测试；无 trendFactors 形状断言（仅 `is_object()`/等值假输入）；无 `get_stats` 全键/collectors stats/守卫；无 `_handleNewToken` 非整秒 blockTimeMs、空 platform；无 external state `lastEvent.kind=null`/`pair` 状态回落；无 `_emitSellSignal` tick=null 日志 quirk；无 `scan_stalled_sell_legs` 未启用直调；无 `execute_sell` 元数据 null 三键；无全量 preBuy 投影（只测 {canBuy:true}）；无真实 M4 `Callbacks`/GateServices 取数适配集成。
- **测试替身/自证面**：`FakeFa` 脚本化 factor map 只给 17 个 factor_keys（真实 FA 490），使依赖 FA 键集的点类型分类/门层只在脚本面验证；`FakeGateServices` 用固定响应脚本，未接 M3 真实 `richer-analysis` 服务做一次端到端统一门层；`FakeSignalRepo.insert_signal` 回读行即入参（无 DB 形状差异）；`FakeTokenRepo.get_tokens_meta_for_restore` 忽略 token 地址过滤；`m5_orchestration_support::World` 未注入 `fresh_wallet_loader`（靠兜底）。这些不否定单元测试价值，但 M5-T9 必须补真 FA/真 services/fixture 对拍。

---

## 5. 切片边界判定与后续建议

### 5.1 本片 vs 完整 M5

- **本片（已落盘，量级 8.2k 生产行 + 112 新测试）**：`abstract::{lifecycle,signals,buy_path,fp_retry,sell_path,scans,intervals,virtual,recover,external}` + `engine::{fourmeme,flap}` 薄封装 + 虚拟执行/恢复 + 外盘接线（含部分 DIV-M4-001/002）+ 统一门层/FP retry/premise/硬出口/卖过滤/确认窗/卡账本/轮账本/信号写队列/通知过滤/扫描驱动/统计快照。上述主路径**独立确认与 JS/spec 一致**（§2），但有 **B1–B5 blocking**，**本片验收判定 FAIL**。
- **明示且合理的未完成边界**（不单独构成本片阻断，但不能宣称完整 M5 完成）：
  1. **live 完整执行**：`virtual.rs:586-609` `execute_buy_live`/`execute_sell_live` 为显式失败 stub（文案「live 执行层未启用（M5-T7 live trader 端口未接线）」）；无 `_initializeLiveTrader`（钱包/executor/解密/RPC/双平台 trader map/shareSigner/地址一致性/初始余额与 BNB-USD 锚）、_executeBuyLive/_executeSellLive 会计（DIV-M5-LIVE-003）、PCS 路由/_ensurePcsTrader、`_liveRecordTrade` 集成、_syncHoldings/_reconcileLiveCash、_liveGraduatedInfo 已实现但在 live 执行未用、live 失败熔断/冷却仅在 JS 未移植（`execute_sell` 在 live 直接返回 stub，未走 success/failure 收口）。
  2. **live 恢复**：`lifecycle.rs:1358-1361` 仅 `!is_live` 调 `load_holdings_virtual()`；无 `_loadHoldingsLive`，也无尾部 `register_graduated_holdings_for_external_market()` 调用（方法存在、仅测试直调）。
  3. **手工交易队列**：`abstract/manual.rs` 不存在；`intervals.rs:72` 注释「manual trade queue (M5-T7; not wired)」；`_consumeManualTrades`/CAS/锁刷新/手工买卖/结果回写缺失。
  4. **真实 adapter/DB/网络/CLI**：EnginePorts 全 trait；无 Supabase DB repos、无 Collector 构造/`_createCollectors`（caller 注入）、无 `WssEventWriter`/`SenderResolver` 生产实现、无 GateServices 生产适配与 `_gateLayerPullTicks`/`_cheatRingPull`、`ExternalMarketFactory` 缺、`TraderFactory`/`WalletDecryptor`/Telegram/Event 实现缺、无 CLI/锁集成/latencyTrace 埋点、无 collector 回调 `onTickBuffered`（TPA ingest）/`onTickEmitted`（TxSeenSignal）/`onTickBufferHighWatermark` 钩子与 backfill 钩子。
  5. **M5-T9 fixtures**：`rust/fixtures/engine/**` 0 文件；无 harness/coverage 29/7/119/490 差集门/§14.2 三个基线红修复/与 M2 共享逻辑对拍；外部已录制 `external-market-wiring.json` 未被本片测试消费。
- **合理边界但需 Lead 知情的接口取舍**：同步 trait 模型（无 async runtime）使 live 异步信号插入/通知链在 Rust 中以同步+延迟队列模拟；`Collector`/`GateServices`/`ExternalMarketFactory` 等 trait 需在 T7/T8 扩展；`trendFactors/preBuy` 待 OQ-M5-16 冻结。

### 5.2 放行条件与建议顺序

1. 修 **B1**（Collector trait 加 stats/start_time + WSS 守护回落；改测试）。
2. 修 **B2/B3/B4**（DIV-M4-001：graduation 降级不门控 + armPlatform 回落；ExternalMarketFactory 重建；告警 Map<token,kind>/err.code/文案；watch 成功 platform 回落；显式 disabled 不提前 managed；补跨 token/降级/重建测试）。
3. 修 **B5**（钩子接收完整 info 并原样 enqueue；补 backfill 钩子；接 M4 `Callbacks`；按平台逐键 payload 测试；删除 requestId 缺失断言）。
4. 收口 §4.2/§4.3：`get_stats/getMetrics/build_portfolio_summary` 形状、construction 默认（initialBalance 100、sellConfirm 占位 0/0/120000）、trade metadata null、evict 日志、scan_stalled 守卫、observation 错误 warn、fresh_wallet_loader None fail-fast（或登记 DIV 并说明测试注入）、`_gateLayerPullTicks` 接口方案、文档注释。
5. 与 M1/Lead 冻结 **OQ-M5-16**（richer-fa 唯一 FactorBuilder 实现 + M2 prebuy 复用）后再冻结信号 metadata fixture。
6. 完整 M5-T7/T8/T9：live 执行/恢复/手工队列/真实 adapter/fixtures+coverage+对拍；在 fixtures 补齐并对拍前不得宣称完整 M5 通过。

---

## 6. 证据与复现入口

- 隔离快照：`/tmp/qa-m5-orch`（`git archive 03703df2 rust` + 同提交 `config src scripts docs test`；临时探针 `tests/zz_qa_probe.rs` 已删除）。
- 日志：`/tmp/qa-m5-orch-test.log`（engine 305 passed / 0 warning）、`/tmp/qa-m5-orch-check.log`（workspace check rc0，仅 manifest 警告）、`/tmp/qa-m5-orch-workspace-test.log`（缺 docs 时 3 个环境失败）、`/tmp/qa-m5-orch-workspace-test2.log`（含探针 1242）、`/tmp/qa-m5-orch-workspace-test3.log`（最终无探针）。
- 关键独立探针输出：
  - Node `FactorBuilder`：`buildFactorValuesForTimeSeries({age:2,currentPrice:1.5,firstPrice:0.1,earlyReturn:5})` → 410 keys / JSON 369 keys / null 356 / aliases `collectionPrice=launchPrice=firstPrice=0.1`；`buildPreBuyCheckFactorValues({canBuy:true,...})` → 91 keys 与 Rust 表全等。
  - Rust 临时探针：`trend keys len=4`；`fullclose success=true status=sold ledger_has=false cleared_buy=1 status_writes=[0xaaa sold]`；`grad_degraded degraded=true managed=false watch_info=false alerts=2`；`arm_fail alerts=1 first_msg="1 外盘订阅失败（watch boom）；..."`；`watch_success_state` 无 `platform`；`hook_tc_payload` 无 `requestId`；`hook_grad_payload` 仅 5 键。
- 规格/代码锚点：abstract §1.2/§1.4/§2.2-2.4/§4-§8/§11/§15/§16/§17；external r4 §2.7.1.1/§2.7.3/§2.7.4/§2.7.7；collector-core §2.2；JS `FourMemeWssTradingEngine.js:1328-1346,4208-4488,4570-4600,5697-5741,6120-6151,6242-6279,6318-6358,6669-6700`；JS `FactorBuilder.js:18-517,720-880`。

---

## 7. 复验 2（基于 `7fd76a85`）

- 复验对象：`7fd76a858b561c24cc3eb7555ed134ba8b361959` `fix(rust-engine): M5 orchestration QA B1-B5 (wss startTime, degraded graduation, factory, alerts, hooks payload)`；`git show --stat` 18 文件（12 生产 src + 6 tests），+2016/−348；**无 `Cargo.toml`/`Cargo.lock` 变更**（无新依赖）。
- 方法：`git archive 7fd76a85 rust config src scripts docs test` → 隔离快照 `/tmp/qa-m5-orch2`（未触碰工作树）；离线 `cargo test -p richer-engine`、`cargo check --workspace`、`cargo test --workspace --no-fail-fast`；临时 Rust 探针 `tests/zz_qa_reverify_probe.rs`（7 个用例，只加在 /tmp 快照，已删除）；自写 Python 静态扫描；逐项对读 7fd 生产代码与 JS 源行。
- **复验结论：B1–B5 全部闭合，本片验收 PASS（无新 blocking）；完整 M5 仍未完成（§7.5）；非阻塞残留与新发现 N1–N3 见 §7.3/§7.4。**

### 7.1 命令与回归结果（`/tmp/qa-m5-orch2`）

| 检查 | 结果 |
|---|---|
| `CARGO_BUILD_JOBS=2 cargo test -p richer-engine --offline` | rc=0；**324 passed / 0 failed / 0 ignored**；`warning:` 0 条；日志 `/tmp/qa-m5-orch2-test.log`。编排测试 **127**（buy 18 / engines 8 / external 15 / intervals 7 / lifecycle 15 / premise 11 / recover 7 / scans 9 / sell 21 / virtual 16；首轮 112 → **+15**）；traders 66；既有其它 131 |
| `cargo check --workspace --offline` | rc=0；2 条既有 manifest 警告（`richer-config` unused `richer-core`）；`richer-engine` 0 warning；日志 `/tmp/qa-m5-orch2-check.log` |
| `CARGO_BUILD_JOBS=2 cargo test --workspace --offline --no-fail-fast` | rc=0；**1268 passed / 0 failed / 3 ignored**；日志 `/tmp/qa-m5-orch2-workspace-test.log`（仅 2 条既有 manifest warning） |
| 生产 `richer-engine/src` 禁用项扫描 | 0 命中（同首轮口径：unwrap/expect/panic/unreachable/SystemTime/Date::now/.round()/unsafe/unimplemented/todo/dbg/println/eprintln/std::fs/std::process/std::env/std::time/reqwest/tokio/rand/chrono/thread::sleep） |
| 依赖/O-15 | `git show --stat 7fd76a85` 无 Cargo 文件；无新外部依赖/异步/网络/墙钟 |
| 首轮反锁测试修复 | 均已改/删：`m5_orchestration_scans.rs` 改为 startTime 回落用例（删「no last message → no anchor」）；`m5_orchestration_engines.rs` 删除「requestId is not in payload」断言，改为全 payload 逐键 + key 顺序断言；`m5_orchestration_external.rs` 改为跨 token 告警用例 |

### 7.2 B1–B5 闭合逐项核对（独立探针 + 测试 + 代码/JS/spec）

| 项 | 7fd 修复位置（代码） | 独立探针输出（`/tmp` 快照，探针已删） | 新增/加强测试 | JS/spec 依据 | 结论 |
|---|---|---|---|---|---|
| **B1** WSS 断流守护 startTime 回落 | `traits.rs:325+` `Collector::get_start_time()->Option<f64>`、`get_stats()->Option<Value>`；`scans.rs::check_wss_down_guard` 改 `last_truthy` → `start_time`（过滤 0/NaN，`any_last` 按 truthy） | `PROBE_B1 300s reconnect=1 flagged=false`；`900s reconnect=2 flagged=true status=Some("wss_down")`；`zero-then-start reconnect=0 flagged=false`（last=0 回落 startTime、未到期不误报） | `m5_orchestration_scans.rs` `wss_down_guard_truthy_zero_and_nan_fall_back_to_start_time` | JS `FourMemeWssTradingEngine.js:6327` `last \|\| c.stats?.startTime \|\| null`；abstract §8.5 行 1312 | **闭合** |
| **B2** degraded graduation 去 watcher 门控 + platform 回落 | `scans.rs::handle_graduation` 去 `external_watcher.is_some()`；门控改 `qty>0 && !external_market_disabled && supports_external`；`arm_platform = token.platform \|\| (info.quote_is_defined() ? "fourmeme" : null)`；quote/dexPool 空串过滤；`GraduationInfo::from_collector_value` | `PROBE_B2 degraded=true managed=true pending=true platform=Some("fourmeme") quote=Some("0x000…000")`；`disabled=true degraded=false managed=false` | `m5_orchestration_external.rs` `graduation_degraded_marks_managed_suppresses_inner_sell_legs_and_platform_fallback`；`m5_orchestration_support` 增 `FakeExternalWatcher`/factory 钩子 | external r4 §2.7.1.1 表 A / §2.7.3 E5；JS `:6265-6278`（`token.platform \|\| (info.quote !== undefined ? 'fourmeme' : null)`） | **闭合** |
| **B3** ExternalMarketFactory 降级重建 | `traits.rs` 新增 `ExternalMarketFactory::create(&mut self, experiment_id, cfg)->Result<Box<dyn ExternalMarketWatcher>, String>`；`EnginePorts.external_market_factory`；`external.rs` init watcher None 时走 factory；`retry_external_market_watcher` degraded 分支 `factory.create → start` → 清 degraded/enabled、重置 attempts/failures/last_error、arm 全部 managed | `PROBE_B3 after_init factory_calls=1 degraded=true enabled=false watcher=false alerts=1`；`degraded_grad managed=true pending=true`；`retry1 calls=2 degraded=true failures=2`；`retry2 calls=3 degraded=false enabled=true start_calls=1 watching=true pending=false attempts=0 failures=0 last_err=None alerts=2` | `factory_rebuilds_watcher_after_construction_failure_and_arms_managed`；`factory_constructs_watcher_directly_at_init` | abstract §11.1 行 1488；external r4 §2.7.1.1/§2.7.4（每轮重建 + 成功解除 degraded + arm managed） | **闭合** |
| **B4** 告警去重/文案/err.code/platform/disabled | `external.rs`：`external_alerted: IndexMap<String,String>`（token→kind）；`kind = err.code 非空 \|\| "WATCH_FAILED"`；`watch_with_error`；文案 `${symbol\|\|t} 已毕业出外盘，但外盘行情订阅失败: ${message}。已停止该票原内盘卖腿（不再按陈旧内盘价盲卖），请人工核查/处置: ${t}`；成功 `st.platform = info.platform \|\| arg`（无则 Null）；显式 disabled 不 add managed/pending；disarm 按 token 清 alerted、不删 pending | `alerts=2`，两 token 文案逐字：`"AAA 已毕业出外盘，但外盘行情订阅失败: watch boom。已停止该票原内盘卖腿（不再按陈旧内盘价盲卖），请人工核查/处置: 0xaaa"` / `"BBB ...: 0xbbb"`；`alerted={"0xaaa":"V3_UNSUPPORTED","0xbbb":"V3_UNSUPPORTED"}`；`after_disarm alerted_has_aaa=false`；`watch_state ... "pair":"0xp","quoteToken":"0xq","platform":"fourmeme"`；`disabled arm_ret=false managed=false pending=false` | `arm_failure_alert_is_per_token_with_error_code_and_exact_template`；`arm_success_sets_platform_fallback_and_clears_pending_and_alerted`；`explicit_disabled_does_not_add_managed_even_on_arm_or_graduation` | external r4 §2.7.4（行 686-696）；JS `:5697-5741`（`Map<token, kind>`、`err.code \|\| 'WATCH_FAILED'`、`st.platform = w.platform \|\| platform`） | **闭合** |
| **B5** 钩子完整 payload / backfill / M4 Callbacks | `engine/fourmeme.rs`、`flap.rs`：钩子签名改 `&Value` 原样 `enqueue`（token_create/graduation/quote_set 均 verbatim）；新增 `on_backfill_token_create`（只 enqueue `wss_events`，不授 token）；`impl richer_collector::sinks::Callbacks`（fourmeme：`has_on_quote_set=false`、`has_on_backfill=true`；flap：`has_on_quote_set=true`、`has_on_backfill=true`）；`NewTokenInfo`/`GraduationInfo::from_collector_value` 从完整 Value 解析 runtime 字段 | `PROBE_B5 events=3 kinds=["token_create","token_create","graduation"] plats=["fourmeme","fourmeme","fourmeme"] tc_eq=true grad_eq=true backfill_saved=false saved_tokens=[String("0xaaa")] has_quote=false`；`flap events=2 plats=["flap","flap"] eq=true saved=[String("0xflp")] backfill_saved=false has_quote=true`（`tc_eq/grad_eq/eq`=enqueue payload 与输入 info 全等） | `m5_orchestration_engines.rs`（full payload 逐键 + key 顺序、record raw_api_data 全字段、backfill 不落 token、flap quote_set、Callbacks） | abstract §2.3 step 20 行 274/653；collector-core §2.2（行 211-215 精确 info 形状）；JS `:1328-1346`（`enqueue(platform, info)` 原样；`onQuoteSet: platform === 'flap' ? ... : undefined`） | **闭合** |

### 7.3 首轮非阻塞清单核对（§4）

**7fd 已修复/闭合：**

1. `initialBalance` 默认：`engine/fourmeme.rs`/`flap.rs` `DEFAULT_INITIAL_BALANCE=100`，0/NaN→100，构造默认 `Some(100)`（探针 `initial_balance=Some(100.0)`）。
2. `SellConfirmDebouncer` 占位对齐：`(0.0, 0.0, 120000.0)`（构造与 init）；测试 `sell_confirm_debouncer_uses_neutral_placeholder_params`。
3. `get_stats` 形状：collectors 带 `stats`；senderResolver/eventWriter/factorAggregator/tokenPool 调各自 `stats()`；metrics 11 键（`totalTrades/successfulTrades/failedTrades/totalSignals/executedSignals/factorsUpdatedCount/lastFactorsUpdatedAt/lastBuyEvalAt/debounceFired/debounceSuppressed/buySignalThrottled`）；`engine.id` 构造期固定 `_id`（探针 `metrics_keys len=11`、`id_stable=true`）；`getMetrics.summary` 在 round_summary 存在时 `{}`（探针 `summary=Object {}`）；`build_portfolio_summary` 无 portfolio→`{}`、position 去 `symbol/averagePurchasePrice/pnlPercentage` 保留 `pnl`（与 JS PM Position `pnl:null` 对齐）；测试 `metrics_and_stats_payload_shapes`、`portfolio_summary_shape_matches_js_undefined_omission`。
4. `evict_stale_monitoring_tokens` 日志修为 `监控超时票淘汰 | {symbol} {addr} age={:.1}h` + 测试断言。
5. `scan_stalled_sell_legs` 首行 enabled 守卫补齐 + 测试 `scan_stalled_sell_legs_returns_early_when_disabled`（原有 watermark 测试显式置 `stalled_sell_leg_scan_enabled=true`）。
6. `fresh_wallet_loader` 缺失改 fail-fast Err（「新钱包画像集注入失败（freshWalletHoldPct 依赖）: FreshWalletProfilesLoader 未注入」）；World 默认注入 `FakeFreshWalletLoader`；测试 `fresh_wallet_loader_required_and_failure_throws`（探针 `fresh_loader_injected=true`）。
7. observation 落库失败 warn「观察信号落库失败: {e}」+ 集成测试 `on_factors_updated_observation_signal_insert_and_failure_warn`。
8. `_gateLayerPullTicks` 接缝落盘：`EnginePullTicks`（实现 `richer_analysis::buy_point::service::PullTicks` + `cheat_service::types::PullTicksSource`）经 `initialize` 末尾 `install_gate_pull_ticks()` 注入 GateServices；`evaluate_gate_layer` 每信号设置 `gate_pull_platform=platform_for_token(token)` 并在调用后清空；测试 `gate_layer_pull_ticks_wiring_selects_platform_collector_and_converts_shape`。
9. `discovered_at` 改 `(block_time_ms/1000).floor()*1000`；`creator_address` 空串保留；`disarm` 不再删 pending；`lib.rs`/`abstract/mod.rs` 注释更新为已落盘/未落盘清单（live execution wiring、manual、live recovery、real adapters、OQ-M5-16、M5-T9 fixtures）。

**仍残留（非阻断，承接首轮编号）：**

- **OQ-M5-16 仍 OPEN**（abstract §17.2）：`richer-fa` 未提供 `buildFactorValuesForTimeSeries`/`buildPreBuyCheckFactorValues`；M5 仍本地 `lifecycle.rs::build_factor_values_for_time_series`（全量透传）+ `buy_path.rs::build_pre_buy_check_factor_values_skipped`（91/91 仍精确；M2 第二份实现仍在）。**M5-T9 冻结 `metadata.trendFactors` fixture 前必须由 M1 FA owner 收口。**
- `get_stats.factorAggregator` 生产路径仍会是 null：`EngineFa` trait 无 stats 口径（`get_stats_json` 未接）；真实 FA 需 adapter 提供。
- 真实 M4 `Collector`/`SenderResolver`/`EventWriter` 的 `get_start_time/stats` 默认 `None`：adapter 需实现才能与 JS `collector.stats` 逐键对拍（测试替身已实现）。
- `sell_path.rs` 未改：`_emitSellSignal` 日志缺 tick=null 后缀（`let tick_suffix=""`；JS 4356）；`virtual.rs` 未改：execution metadata 三键缺省 null 在场、`qtySold`、`buyPrice` 回落、PM 失败日志文案。
- `external.rs` 细节仍留：`lastEvent.kind="price"`、`eventTsMs=0` 视为 0、trigger meta `pair` 仅 `evt.pair`、`peakPriceBnb` 缺省 `"null"`。
- `stop()`/`prune_interval_step` 未清 FA market feed / cheat drain / `_cheatProjectedTokens` / TPA trim；`update_signal_metadata` `direct_fields` 未落库（前瞻接口）；`handle_new_token` platform 未归一 fourmeme/flap（discovered_at 已修）；`evict` 的 `symbol` 混合大小写查找边界未改。
- `EnginePorts.base_root` 默认空对象（生产 adapter 必须注入）；`FakeFa`/`FakeGateServices` 自证面（M5-T9 需真 FA/真 services fixture）。

### 7.4 复验新发现（均非 blocking）

- **N1（接口契约偏差，低中）** `EnginePullTicks::pull_inner`（`rust/crates/richer-engine/src/abstract/buy_path.rs:93-105`）在平台未知/不匹配时 `.or_else(|| collectors.first())` 回落第一个 collector；JS `_cheatRingPull`（`FourMemeWssTradingEngine.js:1838-1849`）在 `byPlat.size>1` 且 `_platformForToken` 为 null（或平台不在 map）时返回 **null**；spec abstract 行 770 明文「无 collector/平台未知 → null（门层绝不回落 DB）」。
  - 最小反例（探针 `PROBE_PULL`）：双 FakeCollector（label fourmeme/flap），平台未知 token → Rust `pull=Ok("Array([Object([(\"tx_hash\", String(\"0xfourmeme\"))])])")`；JS 期望 `null`。
  - 影响：单 collector 与 JS 一致；both 平台且平台解析失败时可能从错误 collector 取环（真 collector 按 token 查通常仍 None→null，与 JS 等价；若同地址两边有行会误取）。建议 `if collectors.len()==1 { first } else { pref.and_then(find) }` 并补多 collector 未知平台 null 测试。
  - 附带极小点：`evaluate_gate_layer` 在 `gate_services=None` 时 `?` 早退前已写 `gate_pull_platform=Some`，未清回 None；因 `install_gate_pull_ticks` 在 services None 时也未装 pull，当前无消费面，不构成实际偏差。
- **N2（接线约束，T7/T8 adapter 注意）** `impl Callbacks for FourMemeWssTradingEngine`（`engine/fourmeme.rs:194-212`）固定 `platform="fourmeme"`、`has_on_quote_set=false`；`FlapWssTradingEngine` 固定 `"flap"`。单平台实验正确；但 JS `'both'` 实验由同一 `FourMemeWssTradingEngine` 挂 fourmeme+flap 双 collector，回调按 collector 平台绑定（JS `:1329-1345` `onQuoteSet: platform === 'flap' ? ...`）。**both 平台真实接线必须用 per-collector adapter 转发**（按 collector 平台传参、flap 侧启用 quote_set），否则 flap 事件误标 fourmeme 且丢 `token_quote_set`。当前 M5 无 collector 构造/接线（边界内），记 adapter 约束。
- **N3（测试面）** `m5_orchestration_scans.rs` 现有 WSS 守护测试已覆盖 0/NaN 回落与两级阈值；仍无「多 collector 一在线一僵死」组合用例（JS 取 `any`），建议后续补。

### 7.5 完整 M5 剩余边界（复验 2 后不变）

1. **live 完整执行**：`virtual.rs:586-609` `execute_buy_live`/`execute_sell_live` 仍为显式失败 stub；无 `_initializeLiveTrader`/live 买卖会计（DIV-M5-LIVE-003）/PCS 路由/_ensurePcsTrader/_liveRecordTrade 集成/_syncHoldings/_reconcileLiveCash/live 熔断冷却。
2. **live 恢复**：`lifecycle.rs` 仅 `!is_live` 调 `load_holdings_virtual()`；无 `_loadHoldingsLive`；初始化尾部未调 `register_graduated_holdings_for_external_market()`。
3. **手工队列**：`abstract/manual.rs` 不存在；`intervals.rs` 注释「manual trade queue (M5-T7; not wired)」。
4. **真实 adapters/CLI**：Supabase DB repos、Collector 构造与 `_createCollectors`、真实 `WssEventWriter`/`SenderResolver`、真实 GateServices 适配（已装 pull 接口，需真服务注入）、TraderFactory/WalletDecryptor/Telegram/Event 实现、CLI/锁/latencyTrace、`onTickBuffered`/`onTickEmitted`/`onTickBufferHighWatermark` 钩子；`Callbacks` per-platform 桥（N2）。
5. **M5-T9 fixtures**：`rust/fixtures/engine/**` 0 文件；无 harness/coverage 门/§14.2 基线红/与 M2 对拍；`external-market-wiring.json` 未被消费。
6. **OQ-M5-16**：`trendFactors`/`preBuyCheckFactors` 所有权未冻结（richer-fa 唯一实现）。

### 7.6 复验证据入口

- 快照：`/tmp/qa-m5-orch2`（`git archive 7fd76a85 rust config src scripts docs test`；临时探针 `tests/zz_qa_reverify_probe.rs` 已删除）。
- 日志：`/tmp/qa-m5-orch2-test.log`（engine 324/0/0，0 warning）、`/tmp/qa-m5-orch2-check.log`（workspace check rc0）、`/tmp/qa-m5-orch2-workspace-test.log`（workspace 1268/0/3，rc0）。
- 关键 7fd 代码锚点：`scans.rs`（check_wss_down_guard / handle_graduation / evict 日志 / scan_stalled 守卫）、`traits.rs`（Collector get_start_time/get_stats、WatchError、watch_with_error、ExternalMarketFactory）、`external.rs`（init factory / degraded retry / arm / alert）、`buy_path.rs`（EnginePullTicks / install_gate_pull_ticks / evaluate_gate_layer）、`lifecycle.rs`（ports factory、collectors_rc、engine_id、get_stats/getMetrics/portfolio、fresh loader、debouncer 占位）、`engine/fourmeme.rs`/`flap.rs`（&Value 钩子、backfill、Callbacks）、`gate_orchestrator.rs`（set_pull_ticks/set_cheat_pull_ticks）、`intervals.rs`（collectors_rc start）。
- 规格/JS 锚点：abstract §8.5 行 1312、§5.3 行 769-770、§11.1 行 1488、§17.2 OQ-M5-16；external r4 §2.7.1.1/§2.7.3/§2.7.4/§2.7.7；collector-core §2.2 行 211-215；JS `FourMemeWssTradingEngine.js:1328-1346,1838-1849,5697-5741,6265-6278,6327`。
