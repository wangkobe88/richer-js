# QA 验收报告：M1-T4f `richer-fa` 持仓 / 入场 / 离场状态与硬出口（36 键）+ T4e B1 修复

- 验证人：rm-qa（独立 QA；不信任研发自测/harness，独立重算 JS oracle、独立 Node/Rust 探针、逐段源码核对）
- 日期：2026-12-24
- 验证对象：commit `19cc3625`（`feat(richer-fa): M1-T4f 持仓/入场/离场状态与硬出口 36 键实现（18 fixtures 2966 ops 0 diff）+ T4e B1 processTick Result 修复`）
- Fixture / Recorder：commit `47b81c7f`（`rust/fixtures/fa/t4f/` 18 fixtures / 2966 ops / 1651 expectIds；`scripts/rust-parity/fa-t4f-fixture-harness.cjs` / `record-fa-t4f-fixtures.cjs`）
- 规格：`docs/rust-migration/specs/richer-fa/M1-T4f-spec.md`；任务指定 r3 sha `d533d9c1…`，工作区现行文件在 r3 之后经 `5f350580`（`_walletEvents`/`_firstBigBuyer` 写点归属同步：`_walletEvents` 归 T4b、T4f 不重复写）修订，现行 sha256 = `4252bbac3ddba9488ded7987e42e5e1b2333e1ae06b6391354174710a61f1d5e`；已逐行核对 `5f350580` 差异仅为该归属勘误，与实现一致。
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；`git diff 093732b3..19cc3625 -- src/ config/` = **0 行**（`test/` 仅基线 M0 提交新增 `_test_rust_parity_compare.cjs`）。
- 隔离说明：全部最终证据在 `git archive 19cc3625 rust src config scripts/rust-parity test` 干净快照 `/tmp/qa-t4f/snap` 获得；期间未修改仓库代码/spec/fixtures，仅创建本报告，未 commit。并行工作树中未提交的 T4g/M2 改动未纳入验证。

## 结论摘要

| 验收项 | 结论 | 证据 |
|---|---|---|
| `cargo test -p richer-fa --offline -- --nocapture` | **全绿** | **124 passed / 0 failed / 0 ignored**，`richer-fa` 编译零 warning；T4a 32/32+23、T4b 20/20+12、T4c 20/20+29、T4d 22/22+11、T4e 24/24+20、**T4f 18/18+17** |
| `cargo test --workspace --offline` | **全绿** | **465 passed / 0 failed / 1 ignored**（既有 `richer-core::jsnum_fixtures_parity` ignored）；仅 4 个骨架 crate（collector/config/engine/web）既有 manifest `unused dependency richer-core` warning，与 T4f 无关 |
| JS oracle 重算（T4a–T4f 六套 recorder） | **逐字节一致** | T4a 32 / T4b 20 / T4c 20 / T4d 22 / T4e 24 / T4f 18；`diff -rq` 全部与仓内 fixtures 一致；T4f 合计 18 fixtures / 2966 ops / 1651 expectIds / 22 jsOnlyExpectIds / 6 events |
| T4f fixture 元数据独立校验（自写 Node，不经研发 harness） | **18/18 通过** | `fixtureSha256` 复算一致；`expectIds` 与 ops/expect 同集无重复；`eventsExpectCount` 一致；`jsOnlyExpectIds` ⊆ expectIds；`sliceKeys`=36 键、sha `212e9eda…eb87e7`；`projectionKeys`=74；`sourceSha256` 4 文件匹配 `19cc3625` 实际字节；`jsOracle` 490 键/sha `07d95b24…539`；36/36 键在 expect/events 中均有非 null 值 |
| 独立 Node 探针（14 组，不依赖研发 harness） | **14/14 通过** | 空态 7 零+29 null、持仓公式、buyTime/buySignalAt=0、fire 回填、mcap40 A/B、premise 状态机/严格超时/confirmGate/checking/undo、partial-seed 四态与显式 Null 更新（4→6 键）、ESB reader、slam（A3/无仓 hit/nowMs 无关/null-bn TypeError 逐字/5000 截断/createdAtMs=0/null）、firstBlockExit、postFill buy/wash/rtWave、burst三态、TimeMs 小数、`_nbCumBnb`、errors/jsOnly、随机流确定性 |
| 独立 Rust 探针（`/tmp` 外置 crate 直调快照 `richer-fa`） | **通过** | T4e B1 反例 Rust `Err(BundleBlockMissing)` 与 JS throw 文案/状态逐字段一致；`_bundleClusterTs` 非数组差异已复现并列为非阻塞观察 |
| 源码 / 静态红线 / 依赖 | **通过** | 生产 `richer-fa/src` `.unwrap()/.expect(/panic!/unreachable!/todo!/unimplemented!/SystemTime/std::time/Date.now/.round()/unsafe` **0 命中**；依赖仅 `richer-core`+serde+serde_json+indexmap；无 DB/网络/系统钟 |
| T4f 规范符合性（36 键 / API / 写点序 / 状态编码 / TimeMs） | **通过** | 逐键/逐写点核对：Step9→Step10/11/12 序、Step32 accepted 块、Step33 slam、Step34.7 pendingRel、wallet 槽 4/10/11/13 且 fbExit 在 T4e roundtrip 后、peakProfitPct 推进在 positionFactors 前；`_roundTripNoteTick` 调 T4f helper 单源；T4g 未实现且无越界 |
| T4e B1 修复（`process_tick` Result） | **通过** | 签名/所有 harness 与 tests 适配；错误文案逐字；256 块+旧块 500 反例 JS throw vs Rust Err；错误后部分写入状态完全一致；T4a–T4e fixtures/单测回归全绿且断言无弱化 |
| T4a–T4e fixtures 回归 / 测试审计 | **通过** | 五套 fixtures 字节不变且全过；键数/needed 计数变化均可解释（+36）；测试改动仅 Result/PositionState/键数适配，无断言删除或期望放松；计数 hacks 经算术核对不掩盖 T4f 缺键 |
| 基线 JS 无改动 | **通过** | `src/` + `config/` 在 `093732b3..19cc3625` 零 diff；`test/` 仅 M0 既有单测 |
| **Blocking** | **0 项** | 无阻塞缺陷；以下 §7 为非阻塞遗留/观察 |

**最终结论：PASS（commit `19cc3625`）**。无 blocking；6 项非阻塞观察与建议见 §7。

---

## 1. 隔离快照与测试证据

```text
快照：git archive 19cc3625 rust src config scripts/rust-parity test | tar -x -C /tmp/qa-t4f/snap
命令：cd /tmp/qa-t4f/snap/rust && cargo test -p richer-fa --offline -- --nocapture
      cd /tmp/qa-t4f/snap/rust && cargo test --workspace --offline
```

| 套件 | Fixtures | Units | 结果 |
|---|---:|---:|---|
| T4a | 32/32 PASS | 23 | 全绿 |
| T4b | 20/20 PASS | 12 | 全绿 |
| T4c | 20/20 PASS | 29 | 全绿 |
| T4d | 22/22 PASS | 11 | 全绿 |
| T4e | 24/24 PASS | 20 | 全绿 |
| T4f | **18/18 PASS** | **17** | 全绿 |
| **richer-fa 合计** | **136 fixtures** | **124 tests** | **124 passed / 0 failed / 0 ignored；零 warning** |
| **workspace** | — | — | **465 passed / 0 failed / 1 ignored**；4 条既有 manifest warning（richer-collector/config/engine/web `unused dependency richer-core`） |

补充：运行 `cargo test -p richer-fa --offline --test t4f_units t4f_process_tick_propagates_bundle_block_missing -- --exact --nocapture` 单独转绿（1 passed，1.38s）。

## 2. JS oracle 重算与 fixture 元数据独立校验

### 2.1 六套 recorder 重算（`--out /tmp/qa-t4f/recorded/t4{a..f}`）

| 套件 | 文件数 | 与仓内 fixtures |
|---|---:|---|
| T4a | 32 | `diff -rq` 逐字节一致 |
| T4b | 20 | 逐字节一致 |
| T4c | 20 | 逐字节一致 |
| T4d | 22 | 逐字节一致 |
| T4e | 24 | 逐字节一致 |
| T4f | **18** | 逐字节一致；合计 **2966 ops / 1651 expectIds / 22 jsOnly / 6 events** |

快照源文件 SHA-256 实测与 fixture `sourceSha256` 完全一致：
`FourMemeFactorAggregator.js`=`46a010ca…bfb82f`、`burst-cooldown-exit.js`=`44b1488b…3c240c`、`entry-small-sell-bundle-exit.js`=`8293d71b…e64b9c`、`sell-point-type-router.js`=`08d7bc98…497bce7`。

### 2.2 T4f fixture 元数据独立校验（自写 Node 脚本，不 require 任何研发 harness/codec）

- 18/18：去掉 `fixtureSha256` 后 `JSON.stringify(obj,null,2)` 复算 sha256 一致。
- 18/18：`fixtureId`/`slice="M1-T4f"`/`schemaVersion=1`/`baselineCommit="093732b3"` 正确；`file` = `<id>.json`。
- 18/18：`projection.sliceKeys` 为 36 键（顺序=spec §1.1）、`sliceKeyCount=36`、排序 sha256=`212e9eda0ffb03fb51d73d9d29ae2d46f2303c06265c6fee52fb01edf4eb87e7`、`projectionKeyCount=74`（T4A∪T4F）、`fullFactorsProjected=false`。
- 18/18：`ops` 中带 `expectId` 的序列与顶层 `expectIds` 同集无重复；`expect` 键集恰等于 `expectIds`；`events.length === eventsExpectCount`（6 条 event 顶层键 `instance,name,tokenAddress,tick,factors`，tick 恰 8 字段，factors 74 键）。
- 22 个 `jsOnlyExpectIds` 全部属于 `expectIds` 且对应 op 存在；无 op 带 `"jsOnly": true`（见 §7-N2）。
- `fa-t4f-default-001` `jsOracle.getFactorKeys[0] = {fullKeyCount:490, fullKeysSha256:"07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039"}`（与 JS `getFactorKeys()` 独立探针一致）。
- 36/36 T4f 键在全部 `expect` + `events.factors` 中出现且均有非 null/undefined 值。
- 场景覆盖与 spec §9.4 对齐：default/position/firebackfill/premise/entry-latches/partial-seed/hardexit-fb/hardexit-postfill/early-slam/esb/burst/defer-order/errors/fractional-time/prefilter-pos + random-001..003（160/200/240 步）；`fa-large-t4f-001` 为可选 182 项，未入库属预期。

## 3. 独立 Node 探针与独立 Rust 探针

### 3.1 独立 Node 探针（`/tmp/qa-t4f/independent-probe.cjs`，直接 require 快照 `src/services/FourMemeFactorAggregator.js`，零 DB/零网络、不用研发 harness）

**14/14 组全部 PASS**：

| 组 | 覆盖点与关键实测 |
|---|---|
| keys-hash-empty-defaults | JS `getFactorKeys()` Set 490 键 + sha `07d95b24…`；T4f 36 键 sha `212e9eda…`；空态 36 own keys = 7 个 0（buyPrice/buyPriceBnb/holdDuration/realHoldDuration/profitPercent/entrySmallSellBundleWallets/entryPremiseFailed）+ 29 null；无 state 全部 getter `null`/`[]` |
| position-basic-and-rise | setBuyState 全 36 键精确值（buyPrice 7.45e-6、hold 61/real 60、peakMcap 10、entryMcap 10、highestHolders 1、mcapRiseHalfSec 0、secSincePeak/McapPeak 60…）；后续 1.5e-8 价：profit/peakProfit 49.999999999999986、mcapRiseHalfSec 14、mcapPeak 14.999999999999998、highestPriceSinceLastBuy 0.000011174999999999999；getHolderFactors 30 键、getOpenPositions 31 键、缺 key `null` |
| buyState-edge-defaults | `buyTime:0`→now 且 `buySignalAt` 保留 0；buyPriceUsd 0→null→buyPrice 回落 BNB；buyExecutedPriceBnb 0 保留；`{}` 合法；有 state `setBuyState(null/undefined)` 抛逐字 TypeError，无 state 不抛 |
| fire-backfill | 0xc7fe 比例全值（peakProfitPct 23.599999999999998、drawdown −32.119741100323616、profitPercent −16.099999999999994、secSincePeak 10、mcapRiseHalfSec 0、tokenAgeAtMcap40Sec 5、消费后 `_pendingBuyFire=null`）；`markBuyFire(NaN)`→`peakAnyBnb=max(0,current)`、Infinity→Infinity；clear/覆盖/无 mark 退化 |
| premise-state-machine | 9 字段对象、get 副本隔离、7 类非法输入不覆盖、严格 `>` 超时边界、failed/checking/release/confirm 写一次交互、`confirmGate:false`+条件原样保留、`setEntryPremise(null)` 清、多仓清一个保留 premise/清最后清除、`revertEntryAnchors` 恰清 7 字段且保留 premise/slam/lastExit/rebought |
| partial-seed-four-states | T4c 3 键/T4b 1 键/T4e 5 键只输出已种键；Missing/Undefined 不写不增键；显式 Undefined 保留 own property；显式 Null `highestPriceSinceBuyBnb` + 5e-8 tick → 4→6 键（新增 `highestPriceSinceBuyAt=T0+2200`, `mcap40TokenAgeSec=2.2`）；2e-8 tick → 5 键且不锁 mcap40；显式 Null `peakProfitPct` 被 build 推进写 100；`clearFirstBlockBuyerExit` 于 `{buyTime}` 新增两个 present null 键 |
| entry-small-sell-reader | 10 钱包/9 钱包、0.015 与 0.15 含等/0.0149 与 0.1501 出界、prior 2/10 过 3/10 拒、同块 fb===bn 算前买/后块 fb>bn 不算、e.ts ∈ [anchor,now] 两端闭、多事件 latestTs 与 maxWallets 分离、anchor 缺失、toFixed(2) 舍入（dt=5/10/15ms→0.01、30010ms→30.01、30005/30015→30/30.02） |
| slam | A3 重放字段全等（hitMs=T0+7000/hitBn=113/hitLi=seq/price 8.6e-9/sellBnb 0.9/topSeller 0.9/dropPct −19.999999999999996/volBefore 2.1/cumBuy 0.4/cover 0.4444444444444445/delayMs 2000/slamBlock 111）；nowMs=T0+999999 结果相同；后续非 slam tick → null；无持仓同序列仍命中；正常 processTick(block_number:null) 两笔 → TypeError 逐字 `Cannot read properties of null (reading 'sellBnb')`；5003 tick 后 `_slamRing` 恒 5000 且保留最新（首 ts=T0+1003）；createdAtMs=0 有限→base=0 清环；createdAtMs=null→fallback firstTickAt 清环 |
| first-block-exit | 首块累计无 0.1 门槛；watch 仅 `b>=0.1 ∧ net>0`（0.05 不入）；部分卖不触发；dt=3000 触发、dt=3000.5/3001 不触发；raw 钱包大小写；写一次；clear 后两字段 present null；entryAt 优先有限 buySignalAt（3500−500=3000 触发） |
| post-fill-stats-and-burst | `_nbCumBnb` 成交秒同秒不计/次秒计/卖不计；wash delta 及负钳 0；rtWave 真写点（同块买+同额卖回 rtWaveMax≥1）与 nowMs 三态（省略保留、null/NaN/Inf/字符串 null、窗内保留 [buyTime,buyTime+10000] 外归 0、早于 buyTime 归 0）；burst `_bcRing/_bcArm` 初态 undefined→arm 对象（`0xabc` 去重小写）→clear/清仓 null；ring 仅在 strict true 记录、raw 钱包、清仓保留 |
| fractional-time | buyTime/buySignalAt=1000.5 保留；hold/real 61；_nbAnchorMs 1000.5→次秒 2000 起计；`secSinceLastExit` toFixed 精确（2.23 等）；premise sinceMs/confirmedAtMs 小数；fbExit dt=3000 触发/3000.5 不触发；rtWave vt 小数 elapsed=10000 入/10000.49 出；state 快照保留小数 |
| errors-jso-only | 非 bool weak 无操作/exitWeak truthy→1、undefined→0；kind null no-op；atMs 字符串忽略；markEntryActivity 字符串/null/NaN no-op；markBoughtByPointType 数字 no-op、空白串接受；confirm 字符串 atMs→confirmedAtMs null；rtWave 字符串 nowMs null；setEntryPremise 原始值 false；setBuyState 原始值 5 按空 buyState 合法建仓；有效 markEntryActivity 锁 0 |
| random-flow-determinism | mulberry32 seed 160 步随机 tick（直接/defer、chainLate/outlier/dust、多仓、premise、latch、arm、revert）每次检查 36 键 own-property；同 seed 两次输出字节一致、不同 seed 不同 |

说明：快照缺 `node_modules` 与 `scripts/deploy-trading-strategy.cjs`，依赖引擎/策略包的 JS 单测（如 `_test_entry_premise`/`_test_first_block_exit`/`_test_post_fill_*`/`_test_early_slam_exit`/`_test_mm_no_buy_exit`/`_test_entry_small_sell_bundle_exit` E2/E3 等）在归档快照中因环境缺依赖无法完整跑；纯 FA 可达锚实测通过：`_test_entry_activity_latch` 21、`_test_entry_market_cap` 28、`_test_bought_by_point_type` 7、`_test_prebuy_peak_backfill` 37、`_test_mega_cap_first_reach` 9、`_test_fa_prefilter` 40、`_test_sec_since_peak` 25、`_test_mcap_arc_exit` 44、`_test_since_entry_bundle_wave` 11、`_test_live_prefilter_parity` 24、`_test_entry_small_sell_bundle_exit` 18/20（A–D/E1 全过，E2/E3 仅缺脚本）。JS 源码基线 diff 为 0，其余锚结论沿用 r3 预审记录（非本片回归）。

### 3.2 独立 Rust 探针（`/tmp/qa-t4f/rs-probe`，path 依赖快照 `richer-fa`/`richer-core`，不入库）

1. **T4e B1 反例**（256 个买单块 `1000..1255` 各 0.01 + 乱序旧买单块 500 0.1，direct `process_tick`）：
   - Rust 返回 `Err(BundleBlockMissing)`，`name()=="Error"`，`message()=="[FA] 捆绑拉盘簇：钱包段先于价格段登记（token 0xabc 块 500 不在块表）——两阶段喂食契约被破坏"`。
   - 错误后状态：`total_trades=256`、`circ_tokens=2560000000`、`_bundleBlocks.len()=256`、无 500、`_block_buy_agg` 无 500、`trade_count=257`、`buy_count=257`。
   - 同序列 JS（自写 Node 反例）抛出同文案 `Error`，状态逐字段相同（`totalTrades=256, circTokens=2560000000, bundleBlocks=256, has500=false, blockBuyAggHas500=false, tradeCount=257, buyCount=257`）。**完全一致**。
2. **`_bundleClusterTs` 非数组 patch 行为**（见 §7-N1）：同输入 JS `throw TypeError: arr.splice is not a function`（`clusters=1, counted=true, ts=number` 部分写入），Rust 返回 `Ok`（`clusters=1, counted=true, ts=number`）——已记录为非阻塞观察。

## 4. 源码审查（T4f 实现 / 设计权衡 / 跨片边界）

### 4.1 静态红线与依赖

- `rust/crates/richer-fa/src/` 全量扫描禁用模式（`.unwrap()/.expect(/panic!/unreachable!/todo!/unimplemented!/SystemTime/std::time/chrono/Instant/Date.now/.round()/unsafe/reqwest/tokio/rand`）**0 命中**；新文件无 I/O/环境变量读取。
- `richer-fa/Cargo.toml` 依赖未增：`richer-core` + `serde` + `serde_json` + `indexmap`；无 DB/网络/系统钟；时间/舍入全部走 `richer_core::jsnum`（`to_fixed`/`parse_float`/`number_to_string`/`floor`）与 `util::{round_fixed, js_max_zero, js_max2, js_math_max_values}`。
- 36 键定义 `types.rs:511` 与 sha `types.rs:551`；`t4f_factors.rs:54` 发射 36 键；`factor_map.rs:92` 在 `positionFactors` 构造前推进 `peakProfitPct`，`factor_map.rs:342` 尾接 T4f 36 键；`get_factor_keys` 探针构建（`lifecycle.rs:446`）+ gradual = 392（T4a38+T4b82+T4c57字面+T4d75+T4e81+T4f36+GRADUAL23），与 T4f 单元断言一致；`SUBSET_FAST_T4F_KEYS`（types.rs:556）7 键与 JS `_SUBSET_FAST_KEY_LIST` ∩ T4f 一致（`boughtByPointType, entryActTotalBnb30s, entryWeakZhuangShape, lastExitKind, lastExitWeakZhuang, rebought, secSinceLastExit`）；`lifecycle.rs:416` 接入快路径判定。
- 关键 API 均在 `position.rs` 实现：`entry_small_sell_bundle_factors:62`、`position_factors:139`、`position_factors_default:303`、`advance_peak_profit_pct:339`、`note_slam_event:354`、`get_slam_no_cover_exit_impl:422`、`note_post_fill_rt_wave:618`、`nb_cum_bnb_tick:674`、`accepted_position_peaks:699`、`pending_fire_peak_rel:730`、`wallet_first_block_buyer_bnb:739`、`wallet_bc_ring_push:771`、`wallet_fb_exit_check:805`、`set_buy_state:896`、`clear_buy_state:1052`、`get_slam_no_cover_exit:1317`、`get_holder_factors:1432`、`get_open_positions:1443`、`arm_burst_cooldown:1458`、`get_burst_cooldown_view:1486`、`clear_burst_cooldown:1542`；`FaError::JsTypeError`（types.rs:868，`name()="TypeError"`、`message()` 原样）。

### 4.2 逐项设计核对（与 spec r3 / 现行 spec 等价性）

1. **`JsField<T>` 四态与 `PositionState`**：`Missing/Undefined/Null/Value`（types.rs:1432）与 JS 缺键/own undefined/null/值对应；`encode_position`（encode.rs:528）只输出非 Missing 键；`decode_position`（encode.rs:615）仅接受 25 个已知键（未知键返回 None 触发 patch 错误，符合 spec §3.3.1「未知键 fixture 报错」）；`_positionFactors` 30 键逐项语义经源码核对 + 14 组探针 + partial-seed fixture 一致，包括 `NaN`/`$jsUndefined`/`?? null`/`|| 0`/`Math.max`/`peakProfitPct` Missing 不写/Null 可写。无隐藏放宽于有效输入。
2. **`_bcRing` / `_bcArm` 三态**：`_bc_ring: Option<Option<Vec<BcRingEntry>>>`（None=undefined / Some(None)=null / Some(Some)=array）与 `_bc_arm: Option<Option<BurstArmState>>`；编码 `encode.rs:1796/1801` 三态正确；`wallet_bc_ring_push` 对 null/undefined 均先建数组再 push（对应 JS `if (!ring) ring=[]`）；`clearBuyState`/`clearBurstCooldown` 置 `Some(None)`（null）符合 JS；`own_wallets_as_set` 保留 armBurstCooldown 的 `$jsSet` 与 raw-patch 数组的差别；`armBurstCooldown` 小写/去重/空串过滤/覆盖写/NaN false 与 JS 一致。无隐藏差异（patch 缺 t0Ms/ownWallets 的畸形对象见 §7-N6）。
3. **`created_at_ms_null`**：patch `createdAtMs:null` 时 `created_at_ms=0` 且 `created_at_ms_null=true`，编码输出 null（encode.rs:1707）；算术读 0 与 JS `ts - null` 一致；`note_slam_event` 用 `!null_flag && finite` 精确对应 JS `Number.isFinite(state.createdAtMs)`（0 有限走 base=0、null 走 firstTickAt）；`set_buy_state`/`accepted_position_peaks` 的 mcap40 与 slam 探针均验证 0/null 分支一致。
4. **`_bundle_cluster_ts` raw Value**：T4e 字段由 `Option<Vec<TimeMs>>` 改为 `Option<Value>`（state.rs:99；encode.rs:2020/3907 原样 clone；block_tables.rs:143-171 数值化读/编码写），使 T4f premise fixture 的 `_bundleClusterTs: number` patch 能原样保留并 revert 清 null；规范数组路径与 T4e 24 fixtures + 独立探针 0 差异。**唯一隐藏差异**：非数组非 null 值触发 `bundle_eval_block` 时 JS 抛 `TypeError: arr.splice is not a function`，Rust 静默跳过数组处理（仍计入 clusters/counted）——见 §7-N1（非生产可达，非阻塞）。
5. **jsOnlyExpectIds 处理**：22 个 id 的 op 未标 `"jsOnly": true`（见 §7-N2），Rust harness 实际**执行**这些 op 并仅从 expect 比较中剔除对应 id；逐项核对状态效果与 JS 一致：`setBuyState(5)` 按空 buyState 建仓、`markEntryActivity` 字符串/null no-op、`markEntryWeakZhuang` 非 bool no-op、`markLastExitWeakZhuang` `'yes'`→1/undefined→0（`value_truthy`/undefined 判断）、`markLastExitKind` null no-op/字符串 atMs 忽略、`markBoughtByPointType` 数字 no-op、`setEntryPremise('mm')` false 不写、`confirmEntryPremise('123')` confirmedAtMs null、`getPostFillRtWaveStats('1000')` null、`setBurstCrewRingEnabled(1/"true")` strict false；所有受影响 token 要么无后续非 jsOnly 期望（或期望仅返回 undefined）、要么该 op 本身无状态变化。**等价且安全**。
6. **写点顺序（逐槽与 JS 对照）**：
   - `process_tick.rs:144` Step9 `nb_cum_bnb_tick` 在局部量之后、Step10（`note_same_block_eq_bnb_pair`）与 Step11（`gaps::block_gap_ring_update`）之前、Step12 之前；
   - `process_tick.rs:434` Step32 accepted 块内 `accepted_position_peaks` 在 `highest_price_bnb` 更新后、T4c `push_price_series_point` 前；
   - `process_tick.rs:441-455` Step33 `note_slam_event` 仅直推（`!defer_wallet`）、在 priceReliable 块前；
   - `process_tick.rs:650` Step34.7 `pending_fire_peak_rel` 在 `update_rel_highest_peak` 后、`update_block_chain` 前；
   - `wallet.rs:98` Slot4 `_firstBlockBuyerBnb` 在 Step3 entrySmallSell 后、Step5 前；`wallet.rs:192` Slot11 `_bcRing` 在 `_walletEvents` 后、`track_equal_bundle_buy` 前；`wallet.rs:233` Slot13 `_fbExitAt` 严格在 `round_trip_note_tick`（T4e）后；`_walletEvents` 仍由 T4b 实现不重复；
   - `wallet.rs:806` applyWalletTick defer slam 在 wallet aggregation 后、build 前；`factor_map.rs:92` peakProfitPct 推进在 positionFactors 前；
   - T4e `_roundTripNoteTick` 经 `roundtrip.rs:249` 调用 T4f `position::note_post_fill_rt_wave`（旧内联 helper 已删，单字段源/无双份语义）；`rtApproxEq` 唯一实现仍在 roundtrip，T4f 仅复用调用。
7. **状态编码/快照**：`encode_position` 25 字段全键/部分种子仅已种键；`_positions`/`_slamRing`/`_pendingBuyFire`/`_entryPremise`/`_bcRing`/`_bcArm`/`_firstBlockBuyerBnb`/latches 均在 encode/patch 白名单与两侧实现；`_slamRing` None→null、空数组保留 `[]`；`_entryPremise`/`_pendingBuyFire`/`_bcArm`/`_bcRing` 初态与清后语义与 JS 一致（fixtures default/burst/premise/partial-seed 与探针确认）。
8. **T4f 与 T4g 边界**：快照 `19cc3625` 无 `_updateDipState`/`_noteMmShape*`/`_noteOrganicShapeState`/EPR/峰后/市场截面实现（仅 T4c 的 no-op hook），T4f 未越界；`getFactorKeys` 392 不含 T4g 31 键（T4i 目标 490）。

## 5. T4e B1 修复专项核对

- 签名与传播：`process_tick` 返回 `Result<Option<ProcessResult>, FaError>`（process_tick.rs:75）；非法 token/timestamp 仍 `Ok(None)`；direct 钱包段 `res?`（:415）上抛 `FaError::BundleBlockMissing`，不再吞成 None。
- 所有 harness/callers/tests 已适配：T4a/T4b/T4c/T4d/T4e/T4f parity harness 均 `process_tick(...).map_err(HarnessError::from_fa)?`；各 units 补 `.expect("tick")`；全 workspace 编译通过、无外部 crate 调用点。
- 错误文案逐字：`types.rs:885` 与 JS 完全一致（`[FA] 捆绑拉盘簇：钱包段先于价格段登记（token … 块 500 不在块表）——两阶段喂食契约被破坏`），`FaError::name()` 仍 `"Error"`（不是 TypeError）。
- 反例：§3.2 独立 Rust 探针 + 自写 JS 反例，256 块 + 旧块 500 下 Rust `Err` 与 JS throw 文案/状态完全一致；T4f 单元 `t4f_units.rs:1093` 亦覆盖（断言 token/block/文案）。
- T4e direct throw 的 fixture 状态：T4e 24 fixtures 未增录 direct throw fixture（T4e fixtures 字节不变）；由 T4f 单元 `t4f_process_tick_propagates_bundle_block_missing` + 本 QA 独立 Rust/JS 探针 + T4e QA §7 探针覆盖；T4e QA 增量复验已判 PASS。视为可接受的覆盖形式（见 §7-N8）。
- 回归影响：T4a–T4e 全部 fixtures 字节不变并通过；单测改动审计见 §6，无断言弱化；非错误路径语义无变化。
- T4e 既有边界：`_bundleClusterTs` 类型回退已在 §4.2-4 / §7-N1 记录；`applyWalletTick`/`apply_wallet_tick` 语义未改。

## 6. T4a–T4e 回归与测试审计

- 五套 fixtures 与仓内逐字节一致（§2.1）且 Rust 全过（§1）。
- 断言改动审计：
  - T4a/T4b/T4c/T4d/T4e `units`：键总数统一 +36（356→392；full build +36；neededAge 312→348；matured 356→392）；`process_tick` 补 `.expect(...)`；T4c 测试种子由 `PositionSeed{fields}` 改为 `PositionState{JssField}` 等值构造；T4b `buyTime` JSON 期望由 f64 变量改为 i64 字面量（`encode_number` 对整值输出整数，JS 数值等价）。无期望删除/变松/跳过。
  - T4d/t4e `fixtures_parity`：`countFactorKeys` 在比较前减去已实现的 T4E/T4F 键再套旧 JS oracle overhead（T4d: `467-252`/`445-243`，同时减 t4e_present + t4f_present；T4e: `467-333`/`445-312`，减 t4f_present）。算术核对：Rust full 空 map 369 − T4f 36 = 333 +134=467；needed 348 −36 =312 +133=445；且若 T4f 键缺失/多出会改变减法结果导致失败，不构成掩盖。
  - T4f 自身 `t4f_fixtures_parity` 18 fixtures + 投影元数据断言；`t4f_units` 17 测试覆盖键集 392/T4F 36 sha 字面量、四态种子、premise、latch、fire、fb、slam、postfill、esb、burst、TimeMs 小数、B1 错误；`getFactorKeys` 投影 97（T4A∪T4F∪GRADUAL）与 build 投影 74 键恒定。
  - 发现一处单元测试强度小瑕疵（非阻塞，见 §7-N5）：`t4f_first_block_exit_flow` 在 clear + `set_buy_state` 后重测 dt=3001，但此时 `wDev` 净持仓已为 0，watch 重算为空，latched 失败并非由 dt>3000 证明；fixture `hardexit-fb-001` 与独立探针已真正覆盖 dt=3000/3001 边界。
  - T4d/T4e/T4a–T4c fixtures 未被 T4f 提交修改（`git diff 47b81c7f..19cc3625 -- rust/fixtures` 为空；仅在 19cc3625 中改 tests/src）。
- 其它框架性观察（非阻塞）：T4f parity 测试未断言 `fixtureSha256`/`sourceSha256`/`jsOracle`（§7-N3）；`compare_json` 相对容差在 epoch ms 量级会放宽原始时间戳数值（§7-N4），但关键派生量与单元测试锁定小数语义；`fixture_dir` 缺失时 skip 属既有模式（当前目录存在、18/18 实跑）。

## 7. 非阻塞遗留与观察（不阻止 PASS）

| # | 观察 | 证据/最小反例 | 影响与建议 |
|---|---|---|---|
| N1 | `_bundleClusterTs` 改 raw `Option<Value>` 后的畸形 patch 放宽 | JS：`_bundleClusterTs = 1700000002000`（非数组）且 `_bundleBlocks[100]` 合格、`_bundleMaxBuyBlock=100`，施加新块 200 → `TypeError: arr.splice is not a function`（`clusters=1, counted=true, ts=number`）；Rust 同输入 `Ok`（同部分状态，静默跳过插入）。 | 非生产可达（正常路径只写 null/数组），且 raw 保留使 T4f premise fixture number patch 的 revert→null 快照与 JS 一致；T4e QA 亦已记录类型回退观察。建议 Lead 同步 T4e/T4f 文档该类型决定；若追求畸形输入逐位一致，可在 `bundle_eval_block` 对非数组返回 `FaError::JsTypeError("arr.splice is not a function")`（需改签名/调用链评估收益）。 |
| N2 | T4f `jsOnlyExpectIds` 的 op 未标 `"jsOnly": true` | 22 个 id 对应 op 均无 `jsOnly` 字段；Rust harness 仍执行 op，仅从 expect 比较中剔除（`t4f_fixtures_parity.rs:738/772/3000`）。逐项核对状态效果与 JS 一致（§4.2-5），受影响 token 无下游非 jsOnly 状态依赖或下游期望相同。 | 当前等价安全（且比 T4e「跳过 op」更保状态）；建议二选一并统一记录：(a) recorder 给这些 op 标 `jsOnly:true`（需确认不影响下游；当前所有受影响场景安全）；或 (b) 在 T4f spec/harness 注释明确「T4f jsOnly op 执行但期望不比较」。 |
| N3 | T4f parity 测试未校验 fixture 头元数据完整性 | Rust `t4f_fixtures_parity.rs` 只断言 `projection.sliceKeys/sha/schemaVersion`（:3105），未断言 `fixtureSha256`/`sourceSha256`/`jsOracle`/`expectIds` 重复检查；这些由 recorder `selfCheck` 与本次独立脚本校验通过。 | 非阻塞；建议在 Rust 测试或 CI 脚本补充 metadata 校验，防未来 fixture 手改/漏录未被发现。 |
| N4 | `compare_json` 相对容差对 epoch-ms 原始时间字段的强度边界 | `CompareOptions` rel 1e-9 对 ~1.7e12 量级约 1700ms；若仅原始 `buyTime`/`_lastExitAt`/`sinceMs` 被截断且无派生量翻转，比较可能放过（本次实现未截断；`check_rounded_keys_exact` 仅锁 T4f 两舍入键；单元测试锁 buyTime/_nbAnchor/slam ts 等小数）。 | 非阻塞测试加固建议：把 T4f 时间键（`buyTime/buySignalAt/buyExecutedAt/highestPriceSinceBuyAt/_lastExitAt/sinceMs/confirmedAtMs/hitMs/delayMs` 等）纳入 exact 校验，或对时间字段用绝对精确比较。 |
| N5 | `t4f_first_block_exit_flow` 重设后 dt=3001 断言 vacuous | clear 后 `set_buy_state` 重算 watch 时 `wDev` 净持仓已 0，watch 不含 wDev；sell2 不锁存并非 dt>3000 所致。fixture `hardexit-fb-001` 与独立探针断言 dt=3000 触发/3001 或 3000.5 不触发。 | 非阻塞；建议单测改用新 token 或保留净持仓的第二个 watch 钱包，使单元测试真正覆盖 dt 边界。 |
| N6 | 非规范/畸形 typed patch 输入的动态类型边界 | 例：`_activityEvents` 的 `bnb` 为字符串时 JS 字符串拼接→`Number.isFinite=false` 不锁存，Rust `value_to_number`→锁存；`_entryPremise.failed=1`（非 bool）JS `=== true` false / Rust `value_truthy` true；`_entrySmallSellBlocks` 缺 `qualCount` JS 不跳过/Rust 默认 0 跳过；`_bcRing`/`_bcArm` 缺字段或 `positionKey:null` 等。 | 均越出 spec 规定的 typed 形状与 fixture 输入，生产不可达；当前 fixtures 全过。建议在 T4f/T4e typed patch 边界文档显式声明「patch 仅支持规范类型」；无需为合成输入破坏 typed API。 |
| N7 | 部分 typed-unrepresentable jsOnly 未录为 op | errors-001 notes 明示 tick 字符串 `bn/li/timestamp` 强转不录 op（typed tick 不可表达）；非字符串 token 属 typed `&str` 不可表达；均已在 spec §12 Q4/Q7/notes 说明。 | 非阻塞；与 T4e 一致，属类型边界文档化；若要更严格，可在 T4e/T4a 边界 fixture 统一登记。 |
| N8 | T4e direct throw 无对应 fixture | T4e 24 fixtures 未增录 direct `BundleBlockMissing`；由 T4f 单元 `t4f_units.rs:1093` + 本次独立 Rust/JS 探针 + T4e QA §7 最小反例覆盖。 | 非阻塞；T4e QA 已按「单元测试或 fixture」口径判 PASS。可选：未来在 182 大 fixture 或 `fa-t4e-errors-001` 增补 direct 场景（需重录并重算 T4e fixture 字节）。 |
| N9 | `T4F_KEY_HASH` 常量未在测试中直接断言 | types.rs:551 值正确；`t4f_units.rs:97` 以 36 键排序字面量断言键集，fixture metadata 断言 sha；常量本身无直接断言。 | 非阻塞；可顺手在 units 断言 `T4F_KEY_HASH == "212e9eda…"`。 |
| N10 | 工作区既有 manifest warnings | workspace 仅 4 条 `unused dependency richer-core`（richer-collector/config/engine/web），T4f 未改这些 crate；`richer-fa` 零 warning。 | 非阻塞，既有技术债，与 T4f 无关。 |
| N11 | 文档/台账同步（并行会话） | `ledger.json` T4f 仍 `pending`；工作树存在其他会话未提交 T4f/G/M2 文档与代码（未纳入快照）；spec 现行 sha 与任务给的 r3 原 sha 差异已在页首说明为 `5f350580` 归属勘误。 | 非阻塞；由 PM/Lead 按流程同步 ledger/test-matrix/fixture-index 与状态提交。 |

## 8. 复现命令与临时产物

```bash
# 隔离快照与测试
rm -rf /tmp/qa-t4f/snap && mkdir -p /tmp/qa-t4f/snap
git archive 19cc3625 rust src config scripts/rust-parity test | tar -x -C /tmp/qa-t4f/snap
source "$HOME/.cargo/env"
(cd /tmp/qa-t4f/snap/rust && cargo test -p richer-fa --offline -- --nocapture)
(cd /tmp/qa-t4f/snap/rust && cargo test --workspace --offline)

# JS oracle 六套重算并字节比对
cd /tmp/qa-t4f/snap
for s in a b c d e f; do
  node scripts/rust-parity/record-fa-t4${s}-fixtures.cjs --out /tmp/qa-t4f/recorded/t4${s}
  diff -rq rust/fixtures/fa/t4${s} /tmp/qa-t4f/recorded/t4${s}
done

# 独立 Node 探针（14 组，不依赖研发 harness）
node /tmp/qa-t4f/independent-probe.cjs

# 独立 Rust 探针（B1 反例 + _bundleClusterTs 观察）
(cd /tmp/qa-t4f/rs-probe && CARGO_TARGET_DIR=/tmp/qa-t4f/rs-target cargo run --offline)
```

临时产物均为 `/tmp` 下 QA 自建（`/tmp/qa-t4f/{snap,recorded,independent-probe.cjs,rs-probe,rs-target,cargo-fa.log,cargo-ws.log}`）；仓库内仅新增本报告，未改代码/spec/fixtures，未 commit。

## 9. 最终结论

**PASS（commit `19cc3625`）**。

- 测试/对拍：richer-fa **124 passed / 0 failed / 0 ignored**（T4f 18/18 fixtures + 17 units），workspace **465 passed / 0 failed / 1 ignored**，`richer-fa` 零 warning；T4a–T4f 六套 JS oracle 重算逐字节一致；T4f 18 fixtures 元数据独立校验 18/18；独立 Node 探针 14/14；独立 Rust 探针 B1 反例与 JS 完全一致。
- 实现：36 键/36 键 sha/空态 7 零 29 null/74 投影/97 并集/392 probe/348 needed、四态 `_positions`、`_bcRing/_bcArm` 三态、`created_at_ms_null`、premise/latch/hard-exit/burst API 与写点顺序、T4e `_roundTripNoteTick` 单源 helper、TimeMs=f64 小数、T4g 边界均与 spec/JS 一致；T4e B1 修复正确且回归无弱化；基线 JS 零改动。
- Blocking：**0**；§7 的 11 项非阻塞观察（首项 `_bundleClusterTs` 畸形 patch 放宽、jsOnly op 标记约定、测试加固与文档同步）建议由 Lead/PM 在后续切片或收尾时处理，不影响 M1-T4f 验收通过。
