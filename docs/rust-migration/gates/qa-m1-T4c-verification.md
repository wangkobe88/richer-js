# QA 验证报告：M1-T4c `richer-fa` 趋势 / 价格锚 / 抬升-下跌腿 / RSI / holderTrend / holderHistory（80 键）

- 验证人：rm-qa（独立 QA，不信任研发自测）
- 日期：2026-12-24
- 验证对象：commit `235edb33`（实现：`feat(richer-fa): M1-T4c … 19 fixtures 4107 ops 0 diff`）
- 规格：`docs/rust-migration/specs/richer-fa/M1-T4c-spec.md` r3（`a7a33518`，文件 sha256 `38159c480735632a57e93809461972aadd99932fe7fb541c76d764d5f206bbbb`）
- Fixture / Recorder：`024fbe97`（`scripts/rust-parity/record-fa-t4c-fixtures.cjs` + `fa-t4c-fixture-harness.cjs`；19 fixtures / 4107 ops / 423 expectIds / 2 events）
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；已核对 `git diff 093732b3..HEAD -- src/` = **0 行**（`test/` 自基线仅 M0 提交新增 1 个对比器单测，无 T4c 侧 JS 改动）
- 隔离说明：验证开始时 HEAD=`235edb33`；期间并行会话在同一工作区推进 HEAD 到 `1f9ad3e3`（仅 docs 提交）并留下未提交的 `richer-backtest` 工作区改动（`rust/crates/richer-fa/` 相对 `235edb33` 的 diff 为 0 行）。按红线 15，本轮最终证据全部取自 **`git archive 235edb33 rust src config`** 干净快照（`/tmp/qa-t4c-clean`，独立 `CARGO_TARGET_DIR=/tmp/qa-t4c-target`）；未改仓库代码/spec/fixtures，仅创建本报告，未 commit。
- 方法：干净快照跑全套 cargo；用真实 JS 源码重跑三套 recorder 到 `/tmp` 逐字节比对；独立校验 fixture 元数据；自写独立 Node 探针 runner（**不调用研发的 `fa-t4c-fixture-harness.cjs` 或 T4a/T4b harness 执行逻辑**，直接 `require` 真实 `src/services/FourMemeFactorAggregator.js`、`TrendDetector.js`、`HolderTrendDetector.js`）生成 10 个探针 fixture（1496 ops / 396 expectIds / 2 events）与 1 个反例 fixture，在干净快照上对拍；源码审查 + 静态扫描 + 跨切片契约核对。

## 结论摘要

> **状态更新（2026-12-24 增量复验，commit `29cd1957`）**：初始 blocking B1 已修复；**增量复验结论 = PASS**（详见 §9）。以下 §0–§8 为针对 `235edb33` 的初始验证记录，保留作历史依据。

**初始结论（`235edb33`）：FAIL（1 项 blocking：B1 `flexFallSwingPct` 非 number 类型语义与 spec/JS 不符；其余全部通过）**
**增量结论（`29cd1957`）：PASS（B1 闭合；20 T4c fixtures / T4a 32 / T4b 20 / T4d 22 / workspace 356 全绿；独立探针主 10+反例 1 全部 PASS）**

| 项 | 结果 | 证据 |
|---|---|---|
| 干净快照 `cargo test -p richer-fa --offline -- --nocapture` | **全绿** | T4a fixtures **32/32** + units **23**；T4b fixtures **20/20** + units **12**；T4c fixtures **19/19**（4107 ops / 423 expectIds / 2 events）+ units **29**；共 70 个测试函数通过、0 failed / 0 ignored；richer-fa 零编译警告 |
| 干净快照 `--workspace --offline` | **全绿** | **297 passed / 0 failed / 1 ignored**（唯一 ignored 为 richer-core `jsnum_fixtures_parity` 既有 1 项） |
| 真实 JS oracle 重算 | **通过** | T4c 19 文件 + T4a 32 文件 + T4b 20 文件全部与仓内 fixture **逐字节一致**（`diff -rq` 无差异）；T4c 19/4107 ops/423 expectIds/2 events |
| Fixture 元数据（独立校验） | **19/19 通过** | `fixtureSha256` 全部复算一致；`expectIds` 与 ops `expectId` 同序同集、`expect` 键序一致；`events.length === eventsExpectCount`；`baselineCommit=093732b3`；`sourceSha256` 4 文件（FA/TrendDetector/HolderTrendDetector/buy-point-snapshot）与 `235edb33` blob 及工作区一致；`projection.sliceKeys` 80 键 / sha `62cec884…fa86`、`sliceKeyCount=80`、`projectionKeyCount=200`、`getFactorKeysSliceCount=200`；无 `jsOnly`/`skip` 标记 |
| 独立 Node 探针（10 fixtures / 1496 ops / 396 expectIds / 2 events） | **10/10 PASS** | 在干净快照用 `RICER_FA_T4C_FIXTURES=/tmp/qa-t4c-probes-main` 跑 `t4c_all_fixtures_parity`：**10/10 PASS**；T4c 80/80 键均有非 null 值覆盖；覆盖 Detector 阈值/死分支、RSI、windowFloor/dual、holderTrend、holderHistory、swings/腿/AfterEntry/flex、legGap、priceSeries/pullback/峰链、blockChg、随机流、锚族 |
| 反例 fixture（`qa-t4c-adv-flex-nonnumber`） | **FAIL（预期暴露 B1）** | `flexFallSwingPct = "12"` / `true` / `[1]` 时 JS 按「非 number → 8」回落；Rust 经 `value_to_number` 转成 12/1 → 12 处断言差异（详见 §5 B1） |
| 键集 / 空态 / getFactorKeys | **通过** | JS `getFactorKeys()` 独立实测 **490 键 / sha `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`**；Rust `get_factor_keys` 恰 200 键（T4a∪T4b∪T4c）且 fixture 期望 `$jsSet` 200 键；空态 T4c **57 在场（10 个 0 + 47 个 null）+ 23 渐进键缺席**，逐键与 spec §6.12 一致；`live-trend-001` 成熟态 80 键全在场（15 个值为 null 属合法值） |
| 源码/依赖/静态红线 | **通过** | `rust/crates/richer-fa/src/` 中 `.unwrap()` / `.expect(` / `panic!` / `unreachable!` / `todo!` / `unimplemented!` / `SystemTime` / `std::time` / `Date.now` / `.round()` **0 命中**；无 `unsafe`；依赖仅 `richer-core` + `serde` + `serde_json` + `indexmap`；无 fixture ID/地址硬编码；T4c 30 个状态字段全部在 encode/patch 白名单与编解码两侧有实现 |
| T4a/T4b 回归 | **通过** | T4a 32/32 + 23 units、T4b 20/20 + 12 units；T4a 测试仅随 200 键总数更新期望（61→143 口径已在前序更新，本次把 event factors 38+82→38+82+57、probe 143→200）；T4b getFactorKeys 改为「存在性校验 + 投影回 143 集」（严格 200 断言由 T4c 侧锁死，见 §6 N7） |
| 基准 JS 无无关改动 | **通过** | `git diff 093732b3..HEAD -- src/` = 0 行；`scripts/` 变更仅 T4a/T4b/T4c recorder/harness 与既有对拍脚本；`config/` 0 行 |

> **总评**：80 键公式/写点/编码/回归/独立探针与研发 19 fixtures 均严格一致；唯一阻断项是**非法类型 `factorParams.flexFallSwingPct`（字符串/布尔/数组等非 number）**：JS 有显式 `typeof === 'number'` 守卫回落 8，Rust 在 `FaConfig::from_json` 阶段先做了 ToNumber 强转，丢失了「非 number」信息。最小反例已复现（4 个 flex 键数值不同）。修复面很小（建议与既有 `substantialTickBnb` 同款严格数读取），修复并补 fixture 用例后可复核转 PASS。

---

## 1. 执行证据

### 1.1 干净快照 cargo 测试（`/tmp/qa-t4c-clean` = `git archive 235edb33 rust src config`）

```text
CARGO_TARGET_DIR=/tmp/qa-t4c-target cargo test --manifest-path /tmp/qa-t4c-clean/rust/Cargo.toml -p richer-fa --offline -- --nocapture
  unittests src/lib.rs:        0 passed
  t4a_fixtures_parity:         2 passed — T4a fixtures: 32/32 PASS
  t4a_units:                  23 passed
  t4b_fixtures_parity:         2 passed — T4b fixtures: 20/20 PASS
  t4b_units:                  12 passed
  t4c_fixtures_parity:         2 passed — T4c fixtures: 19/19 PASS
  t4c_units:                  29 passed
  Doc-tests:                   0
  合计 70 passed / 0 failed / 0 ignored；richer-fa 编译零 warning

CARGO_TARGET_DIR=/tmp/qa-t4c-target cargo test --manifest-path /tmp/qa-t4c-clean/rust/Cargo.toml --workspace --offline
  合计 297 passed / 0 failed / 1 ignored（richer-core jsnum_fixtures_parity 既有 ignored）
  （首次仅 archive rust/ 时 fa_shared_constants_fixture_parity 因读 ../../../src/... 缺 JS 源失败；补 archive src/ config/ 后全绿，证明与仓库全量环境一致）
```

注：验证过程中仓内 HEAD 被并行会话推进到 `1f9ad3e3`（仅 docs），但 `rust/crates/richer-fa/` 与 `235edb33` 的 `git diff` = 0 行；上述结果为 `235edb33` 干净快照证据。

### 1.2 真实 JS oracle 重算（干净快照内/同源码执行）

| 对象 | 命令（`--out /tmp/...`） | 结果 |
|---|---|---|
| T4c 19 fixtures | `node scripts/rust-parity/record-fa-t4c-fixtures.cjs --out /tmp/qa-t4c-recompute` | 19 文件 / **4107 ops / 423 expectIds / 2 events**；`diff -rq` 与 `rust/fixtures/fa/t4c` **逐字节一致** |
| T4a 32 fixtures | `node scripts/rust-parity/record-fa-t4a-fixtures.cjs --out /tmp/qa-t4a-recompute` | 32 文件 / 3065 ops / 564 expectIds / 17 events；逐字节一致 |
| T4b 20 fixtures | `node scripts/rust-parity/record-fa-t4b-fixtures.cjs --out /tmp/qa-t4b-recompute` | 20 文件 / 3121 ops / 317 expectIds / 36 events；逐字节一致 |

### 1.3 Fixture 元数据独立校验（Node，不依赖研发 harness）

- 19/19：`JSON.stringify(去 fixtureSha256)` 复算 `fixtureSha256` === 文件值。
- 19/19：`expectIds` 严格等于 ops 中 `expectId` 顺序序列；`expect` 键集合与顺序一致；`events.length === eventsExpectCount`。
- 19/19：`slice === "M1-T4c"`、`schemaVersion === 1`、`baselineCommit === "093732b3"`。
- `projection.sliceKeys` 与 spec §1.1 解析的 80 键**逐序完全相等**；sha `62cec88441a81b71ebb77f8a1c331fa24687430a6f568c4907d21b866231fa86`；`sliceKeyCount=80`；`projectionKeyCount=200`；`getFactorKeysSliceCount=200`；`factorKeysProjection="T4a∪T4b∪T4c(200)"`。
- `sourceSha256` 4 文件同时匹配 `git show 235edb33:<path>` 与当前工作区字节：
  - `src/services/FourMemeFactorAggregator.js` `46a010ca…b82f`
  - `src/trading-engine/TrendDetector.js` `4a7ec91e…839e`
  - `src/trading-engine/HolderTrendDetector.js` `73b6a6c5…b945`
  - `src/market-analysis/buy-point-snapshot.js` `744eda87…9df3`（spec 注明仅基线索哈希留档，T4c 实际用内联 `_detectSwingsOnArr`）
- `fa-t4c-default-001` 的 `jsOracle.getFactorKeys` 记录 490 键 / sha `07d95b24…5039`，与独立 JS 实测一致；`expect.keys` 为 200 键 `$jsSet`（T4a∪T4b∪T4c，含 23 渐进键）。
- `fa-t4c-live-trend-001` 成熟态 expect 中 80/80 个 T4c 键均在场（15 个值为 `null` 属合法值，如 `minMcap*`/`leg*` 在无满足条件的窗口）。

### 1.4 独立 JS 零 DB 探针（不调用研发 harness 执行器）

- 脚本：`/tmp/qa-t4c-runner.cjs`（自写 runner：直接 `require` 真实 `FourMemeFactorAggregator.js` / `TrendDetector.js` / `HolderTrendDetector.js`，仅按公开编码协议自行实现 `$jsNumber/$jsUndefined/$jsMap/$jsSet` 编解码；键投影集合独立从 `rust/crates/richer-fa/src/types.rs` 的 `T4A_KEYS/T4B_KEYS/T4C_KEYS` 解析）。
- 生成：`/tmp/qa-t4c-gen.cjs` → `/tmp/qa-t4c-probes/`：
  - 主探针 **10 files / 1496 ops / 396 expectIds / 2 events**；
  - 反例探针 1 file（`qa-t4c-adv-flex-nonnumber`）/ 35 ops / 10 expectIds。
- 干净快照结果：`RICER_FA_T4C_FIXTURES=/tmp/qa-t4c-probes-main … t4c_all_fixtures_parity` → **10/10 PASS**；`RICER_FA_T4C_FIXTURES=/tmp/qa-t4c-probes-cx` → **FAIL（12 diffs，见 §5 B1）**。
- 覆盖：10 个探针合计 **80/80 T4c 键均出现非 null 值**；编码 `$jsMap/$jsSet/$jsNumber/$jsUndefined` 往返、状态字段快照、事件形状均逐键对拍（浮点按 compare 容差，rounded 键受 `STRICT` 40 键位级精确断言约束）。

| 探针 fixture | 覆盖点（独立 JS→Rust 对拍） | 代表性实测锚（JS oracle，Rust 逐项一致） |
|---|---|---|
| `qa-t4c-empty` | 空态 57 在场+23 缺席、`getTokenState` 初值 | 57 键 = 47 null + 10 个 0（`launchMaxPullbackPct, launchPullbackN, relTrades180s, relTrades60s, trendDataPoints, holderTrendDataPoints, holderTrendDataPointsExSniper, legPostGapBuyBnb, legPreGapBuyBnb, tradedBlkCount`）；23 缺席=spec 渐进键清单 |
| `qa-t4c-anchors` | fourmeme 地板分叉（currentVsLaunch vs currentVsFloor / launchMin / athVsLaunch vs athVsFloor / minVsFirst）、flap 常量+quote 盘、gang 常量 null 回落、`setLaunchPriceBnb` 逐票 P0、`ignoreLaunchPriceBnb:true`、尘 tick/无可靠价、supply=0 | ancFmRecover：`currentVsFloorPct=-11.04 vs currentVsLaunchPct=33.33`、`launchMinVsFloorPct=-33.28`、`athVsLaunchPct=0 vs athVsFloorPct=66.67`、`minVsFirstPricePct=-40`；ancFlap：`currentVsLaunchPct=130`、`launchConstVsPct=107.34`（FL）；ancGang：`currentVsFloorPct=null`、`currentVsLaunchPct=0`、`launchConstVsPct=null`；ancP0：`currentVsLaunchPct=50` vs `launchConstVsPct=233.62`；ancIgnBuild（ignore P0）：`currentVsLaunchPct=170.45`；ancDust/ancNoRel 全锚 null |
| `qa-t4c-corner-detectors` | 两类 Detector 全方法：`_calculateCV`/`_calculateLinearRegressionSlope`/`_median`（奇偶/单点/空→NaN）/`_confirmDirection`（≥4、最近 8 点）/`_calculateTrendStrength`（系数/方向乘子/NaN）/`_fourStepMethod` 四步阈值含端（cv==阈 step1、score==阈过 step3、metric==阈 & riseRatio==阈 step4）/step2 `direction.passed=undefined` 死分支/`detect` 滑动前缀/首通过点/未通过 `lastStep`/`insufficient`/通过对象含 `direction:undefined`/NaN 输入/`maxDataPoints<minDataPoints`/构造 `||` vs `??` 归一化/`updateConfig`（null 写入、undefined 不写、不动 minSlopeThreshold）/Holder `calculateDecreaseStats`（含空/单点） | §3.4 全部锚（CV `0.48795003647426655`、`confirmDirection({trendPriceUp:1,trendMedianUp:1,relativeSlope:0.2857…})`、score 80、`detect([1..8])` firstPassPoint=6 + `$jsUndefined` direction、`detect([1,1,1,1,1,1])` not_passed step1 cv 0）；updateConfig(null) 后 `detect` 可跑且 minSlopeThreshold 不变；Holder `[1,2,3,2,1,0]→{3,0.6,3,3,0.75}` |
| `qa-t4c-corner-rsi` | `_rsi` 升降/全平/14 warmup/13 warmup/[1..15,13]/9 周期；秒桶同秒覆盖、跨秒闭合、跨空秒、回退秒忽略；5m bar 跨桶、current 拼接、`secRsiMaxBars=3`/`bar5mRsiMaxBars=2` 环形裁剪；14/15 收盘与 `_bar5mCurrent=null` 门槛 | `rsi14Sec` 14 收盘 null / 15 收盘 100；秒桶 `_secCurrent/_secCloses` 与 bar 桶 `_bar5mCurrent/_bar5mCloses` 状态逐键一致；`rsi9Bar5mRt` 10 根闭合+当前有值、8 根+当前 null |
| `qa-t4c-corner-windowfloor` | `windowFloorStats`/`_dualWindowFloorStats` 边界（now=0/winSec≤0、恰 cutoff `>`、未来点、0 价不在 cutoff 定锚、lastPruned ts≤cutoff/price>0/已锚不补、dual 60/180/300 cut 各边界、零价跳过、25 组随机含 future/zero + 180/300 单窗与 dual 对照）；FA 键 `minMcap*`/`minCur*`/`relTrades*`/`priceVsMean180Pct`（尘 tick 更新 currentPriceBnb 但不进 relPriceBnb/relPriceTrend 的分子分叉）；`pruneRelPriceTrend` 后 lastPruned 延续 | 全部 25 组随机 dual/单窗逐键一致；wfDustAccepted：`priceVsMean180Pct` 用尘价 currentPriceBnb，`currentVsLaunchPct/currentVsFloorPct` 仍用 `_relPriceBnb`；outlier/尘不进 `_relPriceTrend` |
| `qa-t4c-corner-holdertrend` | 直接路径同块覆盖/块号缺不写/零价 tick 照写/9 不同块 `_holderDistinctBlocks=9, startBlock=104, series=8`；defer 乱序回推 + `tokenAmount=0` 占位行 + 同块重复；`>64` 事件裁剪 quirk（同块 65→len 0、5 块×13=65→len 0、11 块×6=66→保留 60）；空事件 rebuild 保留旧序列；渐进门槛 1/2/3/4/5 块；8 块新钱包 ExSniper 4 点斜率 `1/6.5`；12 块旧键=ExSniper；recent4RiseCount flat2/one/zero/dec | 全部状态与 80 键投影逐键一致；`htQ1/Q2 _holderEvents=[]`；`htQ3 len=60`；defer==direct；`holderTrendRecent4RiseCount` 2–4 块显式 null、0–1 块缺席、5 块数值 |
| `qa-t4c-corner-holderhist` | 7 键门槛（空/1/2/4/5 点）；fast drawdown 边界：abs 2 vs 3、jump 4 vs 5、dropBlocks 3 vs 4、recoveryBlocks 4 vs 5、recoveryMs 2000/2001/负/0、ts null 跳过、收回后额外 jump 不计、平台等值峰、多段取 abs 最大并列 peakBlock 最小、bestHit vs bestSpeed；直接路径同块 min ts、乱序迟到插入（写入当前 holderCount quirk）、代际 `_holderDistinctBlocks`；defer 块 Map min ts、`tokenAmount=0` 不计 delta、块内 delta 聚合、升序重放；direct vs defer 等价 | `hhB1 hit=1 abs=3 drop=2 recBlocks=4 recMs=2000 jump=7`；drop4/rb5/ms2001/tsNull 无命中；plateau 从最后相等峰起算；direct 乱序块 104 插入快照写当前 holderCount；defer 快照/Map/因子与 direct 对应一致 |
| `qa-t4c-corner-legs` | swings 5% 阈值边界（含等/`100.7`）、单调上升/早退下跌/苏醒/谷；`surgeStartSec` gap 30000、涨幅 8%、强弱；`swingDirSwitchN` 窗恰含 `now-300000` vs 排除；`fallMaxDrop3sPct` 窗含端点 3000 / 3001 排除 / 单点 / 0 价；AfterEntry 11 种（无仓/新腿/旧腿/buySignalAt=0 有效/ null 回落 buyTime/缺/全 fire 价 0/字符串价/now<buyAt/now==buyAt/缺 position key）；flex 同块归并保留末笔、连续 null-blk 不合并、非法数值（0/-1/NaN/Inf/null）回落 8；legGap -1ms 容差/-2ms 排除/未来 t 排除/同 ts/tie gap 取首/post=0/无序插入/missing bnbB/badTString；legDur 边界；blockRise/tradedBlkChg 空/1/5/6/10/11/21/零价/不对称链；riseConcentration 双路径（70 点 K>1）、对称 10s 倍数、ampl 5 vs 4.99、单点 P0 | 全部逐键一致；`fallMaxDrop3s` 3000 含端、3001 排除；`legGap` 999 计入 vs 998 排除、`t>now` 排除；`blockChg` 需 N+1 块、`tradedBlkCount` 全史计数；`minMaxBlockSpan` 并列取最早；flex 同块/空块归并逐键 |
| `qa-t4c-writepoints` | priceSeries 10s 桶同桶覆盖/跨桶/8 点 cap、尘 tick 进 priceSeries、outlier/chainLate 不进、非可靠不更新可靠价链；pullback 5% 恰界（4.99166 不计 / 5.0 计）、重置峰、`Math.round(dd*100)/100` 多组舍入边界、尘 tick 不动 pullback；`_relHighestPriceBnb/_relHighestAt` 严格 `>`（持平/回落不更新/新峰更新）、`_postPeak*` 四计数新峰清零（用 sell tick 隔离 T4g 写入）；defer 两段 emit（价格段 holderTrend=0 → 钱包段补齐）+ 2 条 events 形状；trend 全零价 `_priceSeries`、2/3/4 点平盘渐进键 | 状态与 factor 投影全一致；events 2 条逐字段一致；`_postPeak*` 持平/回落保持 1.5、新峰清零 0；`trendZero` CV=0/DD=0/totalReturn=0 |
| `qa-t4c-random` | 自写确定性 PRNG 140 tick 流：随机买卖/价格游走/大 gap/同 ts/块号推进/偶发缺 block/尘或 0 bnb/路由 trader/多钱包；`flexFallSwingPct=5`、`secRsiMaxBars=8`、`bar5mRsiMaxBars=4`、`minPriceUpdateBnb=0.003`、`holderDustBnb=0.02`；direct vs `deferWallet:true` + 随机乱序 `applyWalletTick`；5 个检查点各做 200 键投影 + 29 个 T4c 状态字段（排除 T4g `_postPeak*` 累计字段） | 5 个检查点 direct 与 defer 逐键一致（含 `_holderSeries/_holderHistorySnapshots/_priceSeries/_relHighest/RSI/flex/legGap`）；453 ops 全过 |

---

## 2. 源码审查（逐模块对照 JS）

逐行对照 `src/services/FourMemeFactorAggregator.js`、`TrendDetector.js`、`HolderTrendDetector.js` 与 Rust
`t4c_factors.rs / trend_cognition.rs / trend_detector.rs / holder_trend_detector.rs / swings.rs / window_floor.rs / holder_trend.rs / holder_history.rs / rsi.rs / process_tick.rs / wallet.rs / state.rs / types.rs / encode.rs / config.rs / lifecycle.rs / factor_map.rs / util.rs`：

1. **数值/舍入**：round2/round4 均走 `richer_core::jsnum::to_fixed` + `parse_float`；pullback 写点用 `jsnum::round(dd*100)/100`；没有任何 `.round()`/`format!`。`js_math_max_values/js_math_min_values` 实现 JS NaN 传播与 ±0 规则（探针 NaN 输入通过）。`js_or_zero`/`js_or` 复刻 `x || 0`。`jsnum::ceil` 用于浓度桶 K/kBase/kEnd。
2. **Detector 类**：默认值 `||` vs `??` 归一化、原始 JS 配置值保留（`JsValue`）、`updateConfig` `!== undefined` 写入（null 写入、`minSlopeThreshold` 永不更新）、`_calculateCV` 总体方差、slope 0..n-1、median 空→NaN、`_confirmDirection` ≥4/最近 8/前后中位、`_calculateTrendStrength` 系数（Trend 1000/10/10，Holder 500/20/20）与方向乘子、`_fourStepMethod` step2 `direction.passed` undefined 永不拦截且 `details.direction/$jsUndefined`、`detect` 滑动前缀/`firstPassPoint`/`lastStep`/`||0` 归零/通过含 `direction: undefined`、Holder `calculateDecreaseStats` 全部逐位一致。
3. **swings 适配**：直接复用 `richer_core::fa_pure_monitors::detect_swings_core`；`<2` 返回空结构 `lastDir: null`；`ext` 经 `ext_index` 回绑并归一为 `{dt, priceBnb}` 两键；`_trendSwingsOf` 阈值 5；flex 用同块归并 `blkArr` 独立调用（未共享 `_trendCognitionFactors` 结果）。
4. **价格锚与窗口地板**：`_floorLaunchPriceBnb` 由 core 提供（null/≤0 常量 → `None`）；#1/#4/#13/#14/#17 有 `?? _relFirstPriceBnb` 回落，#3/#6 无回落；`per_token_launch` `ignoreLaunchPriceBnb`/`launchPriceBnb>0`/平台常量三级顺序与 JS 一致；`windowFloorStats` / `_dualWindowFloorStats` 逆扫、`(cutoff, now]`、零点不定锚、lastPruned 补齐与提前 break 逐分支一致（探针 25 组随机 + 边界全过）。
5. **trend / holderTrend / RSI 渐进键**：trend 2/4 点门槛、`trendRiseRatio` 含等 vs holderTrendRiseRatio 严格 >、holderTrendRecent4RiseCount <5 显式 null、holderExSniperStartBlock write-once 第 5 块、holderTrendSlopeExSniper 仅 ≥4 点发射、`trendDataPoints/holderTrendDataPoints/holderTrendDataPointsExSniper` 恒在；RSI n≤period→null、首周期简单均值、Wilder 平滑、avgL===0→100、秒桶空秒跳过/回退忽略/同秒覆盖、5m bar current 拼接与 `>=2` 外层门槛，全部与 JS 一致。空态 57 在场（47 null+10 个 0）+23 缺席经独立 JS/Rust 双方核对逐键一致。
6. **trendCognition（21 键）**：早退分支（`arr<2/!lastDir`、dir0 不涨下跌分支）仍出 `launchPullback*`；`dir==-1` 有证据 `riseLegSec=0`；`dir==1` `fallLegSec=0`；浓度起点切双路径（`arr>64 && K>1` 单趟 vs 直扫）、终点切节点二分、tail 窗 `[lastTs-3000,lastTs]` 含左端/clamp [0,100]、surge wake/valley/hiBound、swingDirSwitchN 窗、tradedBlkConc `round2` 最大块、fallMaxDropWithin 单调队列窗含 3000、AfterEntry 新/旧腿反推与全部 null 守卫、flex 同块归并/连续 null-blk 不合并/非法数值回落 8（**除 B1 非 number 类型外**）均逐位一致；`_blockBuyAgg` 时间边界 `>= legStartTs-1 && <= now`、稳定按 t 排序、tie gap 取首、`pre/post` 按时间比较。
7. **holderTrend / holderHistory 状态机**：直接同块覆盖/8 块 cap/`_holderDistinctBlocks` 含定型后继续自增/零价 tick 解耦；defer `_recordHolderEvent` >64 且不同块 ≤10 整环清空 quirk 逐行复刻；`_rebuildHolderSeries` 稳定排序、ExSniper 边界、窗前态逆向撤销（`touched` 插入序）、正放跨 0 计数、8 块截断；holderHistory 直接乱序插入 quirk、同块 ts 取 min、defer Map 聚合 min ts/仅 `wallet&&tokenAmount>0` delta/块升序重放、fast drawdown 全阈值/平台峰/bestHit||bestSpeed/并列 peakBlock 小。均与 JS 源码与探针一致。
8. **写点与顺序**：`process_tick` 中 Step 32 接受分支末尾 `push_price_series_point`；Step 34 顺序 = relPriceTrend.push → dip hook(no-op) → tradedBlockPrices → max5s/max10s → pruneRel → 回调族 pullback → T4d 槽位注释 → RSI 秒/5m 桶 → 可靠价峰链（返回 `post_peak_reset`）→ 块收盘链 → 峰后累计 hook；钱包段在 holderCount/net 更新后、activityEvents 之前按 `deferred` 分派 holderTrend/history 写点；与 spec §5.2–5.4/JS 行序一致（跨切片 hook 位置问题见 §4 N2）。
9. **编码/补丁/getTokenState**：T4c 30 个状态字段全部在 `DEFAULT_STATE_FIELDS`/`EXTRA_STATE_FIELDS` 白名单内，且有 encode + patch 双向分支（`_holderHistoryBlocksMap`/`_positions` 用 `$jsMap` 数字键，`_holderEvents/_holderSeries/_holderHistorySnapshots/_secCurrent/_bar5mCurrent/_priceSeries` 形状与 JS 一致；`_blockBuyAgg` 以有序 `(key,value)` 保留 `$jsMap` 插入序）；`getTokenState` 显式 fields 与默认快照、patch 白名单外字段报错由单测/fixture/探针覆盖。`t4c_state_encode_patch_roundtrip` 覆盖 25/30 个 T4c 字段（未列的 `_blockBuyAgg/_tradedBlockPrices/_tradedBlockCount/_positions/_lastPositionKey` 已由 T4a/T4b 单测、fixture 与独立探针覆盖）。
10. **静态扫描 / 依赖 / 隔离**：生产 `src/` 禁用项 0 命中（含注释）；无 `unsafe`；`Cargo.toml` 依赖仅 `richer-core` + `serde` + `serde_json` + `indexmap`；无 DB/网络/系统时钟/异步依赖；无 fixture ID/测试地址硬编码；无 `#[ignore]`；仅 `factor_map.rs:318` 一处 `debug_assert!` 不变量检查（release 不编译，测试全过）。
11. **无停用服务依赖**：imports 无 narrative/OPB/GMGN 钱包画像/社交抓取等停用模块；`shared.rs` 中 `narrative_factor_overrides` 为 T4a 已预留的惰性字段，T4c 不消费。

---

## 3. 已知偏差 / 跨切片核对

### 3.1 `_relPriceTrend` / `_blockBuyAgg` 沿用 raw `Value` 形态

- **规范输入下无差异**：T4b `push_rel_price_trend` 写入 `{ts:number, price:number, blk:null|number}`，与 JS 写入形状一致；T4c 的 `prop_number` 复刻 JS 算术/关系 ToNumber（缺键 `undefined→NaN`、null→0），`blk` 合并比较用 `jsnum::strict_equal`（`===` 语义），`bb.t` 用 `strict_number_value`（`typeof === 'number'` 语义，字符串/布尔/null 被排除，与 JS 一致）。19 fixtures + 10 独立探针（含随机流、$jsNumber/null/缺失键）全部逐键一致，编码往返不变。
- **非规范 patch 类型属 typed 边界**（非阻塞，建议登记 §8.1/§9.6，同 T4b N6/N7）：
  - `_blockBuyAgg` 的 `bnbB` 为非数值字符串（如 `"0.3"`）：JS `bb.bnbB || 0` 后累加变字符串，`parseFloat(pre.toFixed(4))` 抛 `TypeError: pre.toFixed is not a function`；Rust `value_to_number("0.3")=0.3` 按数值累加返回数字。`bnbB=true` 时 JS `0+true=1` 与 Rust `ToNumber(true)=1` 一致；缺失/null/false/NaN 双方均按 0（探针 `missingBnbB`/`badTString` 验证）。
  - `_relPriceTrend` 的 `ts/price` 为非数值字符串：JS 在 `_trendCognitionFactors` 可陷入不终止（本次探针 120s 未返回，疑似 `riseConcentration`/桶循环的字符串拼接），Rust `prop_number` 按 ToNumber 正常返回；纯畸形 patch 边界，fixture 与生产写入均为数值。

### 3.2 `flexFallSwingPct` 非 number 类型 —— **真实差异（Blocking B1，见 §5）**

- spec §4 L386 明写 `typeof fp.flexFallSwingPct === 'number' && Number.isFinite(...) && >0` 才取原值，否则 8；T4a spec §4.2/§7.3#3 要求非法 `factorParams` 严格按 JS 语义复刻（不校验类型、不得纠错强转）。
- 实现 `config.rs:202-221` 对除 `substantialTickBnb` 外的所有参数统一 `value_to_number`，`flex_fall_swing_pct` 因此把字符串/布尔/数组强转为数值；`trend_cognition.rs:180-184` 只判 `is_finite() && > 0.0`，无法区分「原本就是 number」与「被强转的 number」。
- 已用最小反例 fixture 在真实 JS 与干净快照上复现（12 处断言差异）。

### 3.3 80 键 / 空态 57+23 / getFactorKeys 200

- 独立 JS：`getFactorKeys()` 490 键 / sha `07d95b24…5039`；空 state 完整 build 投影后 T4c 57 在场（47 null + 10 零，精确清单见 §1.4）/23 缺席（精确清单=spec §6.12）。
- Rust：`t4c_units::t4c_empty_state_shape_57_present_23_absent`、`t4c_key_list_sha_and_probe`（80 键 sha `62cec884…fa86`；`get_factor_keys` 200 键）通过；`fa-t4c-default-001` 的 `getFactorKeys` 期望 `$jsSet` 恰 200 键且 fixture 19/19 通过。
- 成熟态 `fa-t4c-live-trend-001` 80 键全在场（15 个 null 合法）。

### 3.4 T4a/T4b 回归、full field encode/patch、getTokenState

- T4a 32 fixtures + 23 units、T4b 20 fixtures + 12 units 全绿；fixture 重算字节不变。
- 测试改动仅：`t4a_units` 键数/事件因子数期望 61+82→61+82+57/200；`t4b_units` 143→200、空构建 120→177；`t4b_fixtures_parity` 的 getFactorKeys 自 143 严格全等改为「T4a∪T4b∪渐进存在性校验 + 投影回 143」以适配 Rust `get_factor_keys` 恒发 200（T4c 侧 `t4c_fixtures_parity` 严格断言 `sorted == T4A∪T4B∪T4C` 恰 200，`t4c_units` 亦断言 200，覆盖未削弱，见 N7）。
- 30 个 T4c 状态字段全部进白名单并有 encode/patch 双向分支；显式 fields 的 `getTokenState` 在 fixture/独立探针中与 JS 逐键一致。

### 3.5 死代码 `_median` / `_olsSlope`

- FA 的 `_median`/`_olsSlope` 未移植（`trend_cognition.rs` 无对应函数）；spec §1.4#6/§7.8 明确「零调用方、不要求暴露；若移植不得被任何键调用」，故非 spec 要求公共 API，不阻塞。
- 两类 Detector 的 `_median` 已实现（`trend_detector.rs::median`，Holder 经同名导入），并在独立探针中覆盖奇/偶/单点/空数组（空→NaN）。

### 3.6 跨切片契约（PositionSeed / TimeMs / `_postPeakReset` hook）

| 契约 | 现状 | 评估与建议 |
|---|---|---|
| `PositionSeed` 字段 | T4c 未新增显式 `buy_signal_at/buy_time/buy_price_bnb` 字段；沿用 T4b `PositionSeed{buy_time:Option<i64>, fields:IndexMap<String,Value>}`，新增只读访问器 `buy_at_nullish()`（`buySignalAt ?? buyTime`，0 有效）与 `buy_price_bnb_strict()`（`typeof number && finite && >0`） | 行为与 JS 逐位一致（探针 11 种 AfterEntry 全过）；与 spec §9.4 建议的字段形态不同但兼容。**T4f** 的 `JsField<TimeMs>` 完整 PositionState 会重写该类型，T4f 开工前需对齐（非阻塞） |
| `TimeMs = f64` 接口 | **未在 T4c 实施**：`FaTick.timestamp: Option<i64>`、`build_factor_map/register_token/build_trigger_factor_map/get_factor_keys … now_ms: i64`；T4c 新增状态 `_rel_highest_at: i64`、`_sec_current.sec: f64`（来自 i64 秒）、`_holder_history_snapshots.ts: Option<f64>`（已用 f64） | T4c spec §2.2 本身定义为 `now_ms: i64`，故 T4c 符合本片 spec；但 **T4f spec r3 §1.4#15/§2.2（与 T4e r2 统一）要求 T4a 接口补丁 `FaTick.timestamp: Option<TimeMs>`、全部 `now` 入口改 `TimeMs=f64`**。该改动延后到 T4f，届时会横切触及 T4c 的 `trend_cognition/trend_detector/holder_history/rsi/holder_trend` 时间参数与 `_rel_highest_at` 等字段；建议 T4f 开卡时列为优先前置 |
| `_postPeakReset` 信号与 hook | `update_rel_highest_peak` 返回 bool（严格 `>` 新峰时 true 并清零四计数）；`process_tick.rs:444-458` 把 bool 传入 `post_peak_accum_hook`（当前 no-op） | ⚠ **潜伏的跨切片位置问题**：Rust hook 调用位于 `if price_reliable { … }` 块**内部**（`process_tick.rs:451`），而 JS T448 峰后累计写点 L3092–3098 在 `if (priceReliable)` 块**外部**（对尘/outlier 买单也累计，只要 `!chainLate`）。T4c 阶段 hook 为 no-op 无现时影响，但 **T4g 接线时必须把 hook 移出 `price_reliable` 块**、补传 `chain_late`，且非可靠 tick 的 `post_peak_reset` 恒为 false，否则 T4g 语义与 JS 不符。另 JS L3025–3027 的 T4f pending-fire 峰槽位（位于峰链之后、块收盘链之前）在 Rust `process_tick.rs` 尚无插槽/注释，T4f 需自行插入 |
| `_updateDipState` 槽位（T4g） | `momentum::update_dip_state_hook` 在 rel push 之后、tradedBlock 链之前调用（no-op） | 与 JS L2863 相对顺序一致 |
| T4d 写点槽位 | `process_tick.rs:437-438` 注释占位在 pullback 之后、RSI 之前 | 与 JS L2905–2983 位置一致 |
| T4e `_blockBuyAgg` 写点 | T4c 只读；Rust 无写点 | spec §1.3/Q2 明确归 T4e。实测真实 tick 未 patch `_blockBuyAgg` 时 JS 已由 T4e 逻辑写入 → `legGap*` 5 键与 Rust 有差（JS 例 `legMaxGapSec=300/pre=0.1/post=1` vs Rust `null/0/0`）；T4e 落地前 T4c 独立验收必须 patch（与研发 fixture 一致） |
| T4g `_postPeak*` 累计 | T4c 只清零；Rust 无累计 | spec §1.3/§5.3(i) 明确归 T4g。实测真实买单 tick 后 JS 累计非零而 Rust 为 0（属预期，T4c 独立验收需 sell/隔离） |

---

## 4. 基线 / 改动范围核对

- `git diff 093732b3..HEAD -- src/` = **0 行**；`config/` = 0 行；`test/` 仅基线 M0 提交新增 `test/_test_rust_parity_compare.cjs`（67 行），T4c 未改 JS 测试/源码。
- `git diff 093732b3..HEAD -- scripts/` 的 26374 行全部来自 T4a/T4b/T4c 对拍 recorder/harness 与既有对拍脚本新增，无现役 JS 运行时代码改动。
- `235edb33` 提交仅含 `rust/crates/richer-fa/{src,tests}` 22 文件（+8114/−27）；`024fbe97` 仅含 fixtures 19 文件 + 2 个 T4c 对拍脚本；`a7a33518` 仅 spec r3 修订；工作区 `rust/crates/richer-fa/` 与 `235edb33` 无差异。
- `scripts/rust-parity/` 下 T4a/T4b 既有 32+20 fixtures 字节未变。

---

## 5. Blocking 清单

### B1. `flexFallSwingPct` 非 number 类型语义与 spec/JS 不符（`value_to_number` 吞掉 `typeof` 守卫）

- **spec 依据**：
  - `M1-T4c-spec.md` §4 L386：`swingPct = (typeof fp.flexFallSwingPct === 'number' && Number.isFinite(fp.flexFallSwingPct) && fp.flexFallSwingPct > 0) ? fp.flexFallSwingPct : 8`（**非 number/NaN/Inf/≤0/缺 → 8**）；
  - §6.9 #69/#64/#70/#65（L683–688）与 §7.4 #4（L986）同款 `valid finite >0 ? … : 8`（§7.4 原文：`(typeof fp.flexFallSwingPct === 'number' && isFinite && >0) ? value : 8`）；
  - §9.2 `fa-t4c-flex-fall-001` 明确「`flexFallSwingPct` 非法值回落 8」；
  - T4a spec §4.2 L501（`factorParams` 未校验类型、严格复刻）、§7.3 #3 L904（`FactorParams` 须保留 JS 值语义或比较层模拟，**不得因 Rust 强类型拒绝/纠错非法值**）。
- **实现位置**：`rust/crates/richer-fa/src/config.rs:202-221` `FactorParams::with_overrides` 仅对 `substantialTickBnb` 特殊处理（L209–217 严格 number），其余全部 `value_to_number(v)`；`trend_cognition.rs:180-184` 仅能看 `f64` 的 `is_finite() && > 0`。结果字符串 `"12"` → 12.0、`true` → 1.0、`[1]` → 1.0，丢失 `typeof !== 'number'`。
- **最小反例**（独立探针 fixture，文件 `/tmp/qa-t4c-probes-cx/qa-t4c-adv-flex-nonnumber.json`；生成脚本 `/tmp/qa-t4c-gen.cjs` + runner `/tmp/qa-t4c-runner.cjs`；可复跑）：
  1. `config.fourmemeWs.factorParams.flexFallSwingPct = "12"`；token `_relPriceTrend`：
     `[{ts:t0,price:0.5e-8,blk:99},{ts:t0+1000,price:1.0e-8,blk:100},{ts:t0+2000,price:2.0e-8,blk:102},{ts:t0+10000,price:1.0e-8,blk:110},{ts:t0+12000,price:1.10e-8,blk:112}]`；`now = t0+12000`；`_positions = {default: {buyTime: t0+1000, buyPriceBnb: 1.0e-8}}`。
     - **JS 期望**（`typeof "12" !== 'number'` → 回落 8%）：`fallLegSecFlex=0`, `fallLegDepthPctFlex=null`, `fallLegSecFlexAfterEntry=0`, `fallLegDepthPctFlexAfterEntry=null`
     - **Rust 实测**（`"12"`→12）：`fallLegSecFlex=10`, `fallLegDepthPctFlex=45`, `fallLegSecFlexAfterEntry=10`, `fallLegDepthPctFlexAfterEntry=45`
  2. 6.5% 回弹序列（区分回落 8 与强转 1）：`[0.5e-8@t0,1e-8@t0+1s,2e-8@t0+2s,1e-8@t0+10s,1.065e-8@t0+12s]`，`now = t0+13000`：
     - `flexFallSwingPct = true` 或 `[1]`：**JS** 按非 number 回落 8% → `fallLegSecFlex=11`, `fallLegDepthPctFlex=46.75`（及 AfterEntry 同值 11/46.75）；**Rust** 强转 1 → `fallLegSecFlex=0`, `fallLegDepthPctFlex=null`（及 AfterEntry 0/null）。
  3. 干净快照实际跑 `RICER_FA_T4C_FIXTURES=/tmp/qa-t4c-probes-cx cargo test … t4c_all_fixtures_parity`：**0/1 passed，12 diffs**（`flexType_str12` 4 项 + `flexTypeB_boolTrue` 4 项 + `flexTypeB_arrOne` 4 项）。研发 fixture `fa-t4c-flex-fall-001` 的非法值只覆盖 `0 / -1 / NaN / Infinity / null / 12`，未覆盖字符串/布尔/数组，故自身未发现。
- **影响面**：仅 `fallLegSecFlex / fallLegDepthPctFlex / fallLegSecFlexAfterEntry / fallLegDepthPctFlexAfterEntry` 4 键在「`flexFallSwingPct` 为非 number 且 ToNumber 后 >0 有限」时偏离 JS；其余 76 键无关。生产规范配置为 JSON number 时无影响，但按严格逐位复刻与 T4a §7.3#3 属阻断性契约违反。
- **最小修复建议**：`config.rs::with_overrides` 对 `flexFallSwingPct` 采用与 `substantialTickBnb` 同款严格数读取：`params.flex_fall_swing_pct = value_strict_number_opt(Some(v)).unwrap_or(f64::NAN);`（非 number/null/bool/string/array → NaN → `trend_cognition.rs` 回落 8；数值 NaN/Inf/≤0 仍回落 8；数字 12 保留 12）；同步在 `fa-t4c-flex-fall-001` 或独立用例补 `"12"`/`true`/`[1]` 三组期望（真实 JS 录制）。若 Lead 认为非 number `factorParams` 可放宽，则需 spec 明确豁免并记 divergence（与 T4a §7.3#3 决议冲突需 Lead 签字）。

---

## 6. 非阻塞遗留 / 建议

| # | 项 | 证据 / 最小例 | 建议 |
|---|---|---|---|
| N1 | **T4e `_blockBuyAgg` 写点延后** | 真实 tick 未 patch 时 JS 已写 `_blockBuyAgg` → `legGap*` 5 键与 Rust 不同（例：JS `legMaxGapSec=300, legGapRatioPct=8.57, legPreGapBuyBnb=0.1, legPostGapBuyBnb=1, legPrePostBuyRatioPct=10` vs Rust `null/…/0/0/null`）；研发 fixtures 与独立探针均按 spec §1.3/Q2 patch 种子隔离 | 非 T4c 缺陷；**T4e** 实现写点+prune 后须跑真实 tick 端到端复核 `legGap*` 与 `_test_leg_gap_split_shape` A 段 |
| N2 | **T4g `_postPeak*` 累计与 hook 位置** | JS T448 L3092–3098 在 `if (priceReliable)` 块**外**（尘/outlier 买单且 `!chainLate` 也累计），Rust `post_peak_accum_hook` 当前在 `if price_reliable` 块**内**（`process_tick.rs:451`，当前 no-op）；真实 buy tick 后 JS `_postPeakBuyBnb` 非零 vs Rust 0（属预期未接线） | **T4g** 接线时把 hook 移到 `price_reliable` 块外（recentTicks 之前），传入 `chain_late` 与 `post_peak_reset`（非可靠 tick 恒 false）；`_postPeakReset` 目前仅块内局部变量，T4c 已实现返回值传递 |
| N3 | **TimeMs=f64 接口延后 T4f** | T4c 及当前 T4a/T4b 全部时间入参/字段仍 `i64`（`FaTick.timestamp: Option<i64>`、`now_ms: i64`、`_rel_highest_at: i64`）；T4f spec r3 §1.4#15/§2.2 已裁定 T4a 接口补丁统一 `TimeMs=f64`（T4e r2 同步）且禁止整数回退 | T4c spec 自身定义 i64，非阻塞；**T4f** 必须横切改 T4c API/字段并补小数 ms 用例；建议 Lead 在 T4f 任务卡列明波及文件 |
| N4 | **PositionSeed 形态** | 实现用 `PositionSeed{buy_time, fields:IndexMap<String,Value>}` + `buy_at_nullish/buy_price_bnb_strict` 访问器，而非 spec §9.4 建议的显式 `buy_signal_at/buy_time/buy_price_bnb` 字段；行为经 11 种 AfterEntry 探针验证一致 | 非阻塞；T4f 的 `JsField<TimeMs>` 重写时保持 `buy_at_nullish` 语义（`buySignalAt ?? buyTime` 0 有效、`buyPriceBnb` 严格 number 且 >0） |
| N5 | **raw Value typed-patch 边界** | `_blockBuyAgg.bnbB="0.3"` → JS `TypeError: pre.toFixed is not a function` vs Rust 数值 0.3；`bnbB=true` 双方 1.5 一致；`_relPriceTrend` 字符串 ts/price → JS 探针 120s 不终止（异常路径）vs Rust ToNumber 正常返回；`bb.t` 字符串被双方排除（JS `typeof!=='number'` / Rust `strict_number_value`） | 规范输入/fixture 全一致；建议在 spec §8.1/§9.6 或 `divergence.json` 登记「patch 只喂 canonical number」，与 T4b N6/N7 同处置；后续可把 `_relPriceTrend` 强类型化（T4b/T4f 时机） |
| N6 | **T4f pending-fire 峰槽位缺失** | JS L3025–3027 位于峰链与块收盘链之间；Rust `process_tick.rs:443-448` 目前峰链后直接块收盘链，无 T4f 注释槽位 | T4f 接线时插入该槽位（不影响 T4c） |
| N7 | **T4b 测试断言放宽** | `t4b_fixtures_parity.rs` 的 getFactorKeys 从严格 `sorted==T4a∪T4b∪渐进(143)` 改为仅存在性校验+投影回 143（因 Rust `get_factor_keys` 恒返回 200）；T4a 类似投影；`t4a_units/t4b_units` 期望改为 200/177 | 接受（T4c `t4c_fixtures_parity` 严格断言 200 键、`t4c_units` 断言 200）；建议保留注释说明；T4i 最终 490 键需重新收紧 |
| N8 | **单测覆盖小缺口** | `t4c_state_encode_patch_roundtrip` 覆盖 25/30 个 T4c 字段，未列 `_blockBuyAgg/_tradedBlockPrices/_tradedBlockCount/_positions/_lastPositionKey`（已由 T4a/T4b 单测、fixture 与独立探针 cover） | 可选：补进 roundtrip 用例使其自洽 |
| N9 | **ledger 状态** | `docs/rust-migration/ledger.json` 中 `M1-T4c` 仍 `status:"pending", owner:null` | Lead 按流程在 B1 修复/复议后用 `gates` 报告同步 ledger/test-matrix |
| N10 | **`getTokenState` 默认字段集合** | 无 `fields` 时返回 `DEFAULT_STATE_FIELDS`（73 项，含 T4a 与少量 T4c 字段如 `_relHighestPriceBnb/_tradedBlockPrices`）；T4c 完整 30 字段快照需显式 `fields`（fixture/探针均显式传） | 与 spec §9.1 白名单语义一致（白名单=可观察，非全默认）；无问题，留注 |

---

## 7. 复现命令 / 临时产物

```bash
# 干净快照（235edb33）
rm -rf /tmp/qa-t4c-clean && mkdir -p /tmp/qa-t4c-clean
git archive 235edb33 rust | tar -x -C /tmp/qa-t4c-clean
git archive 235edb33 src config | tar -x -C /tmp/qa-t4c-clean

export PATH="$HOME/.cargo/bin:$PATH"
CARGO_TARGET_DIR=/tmp/qa-t4c-target cargo test --manifest-path /tmp/qa-t4c-clean/rust/Cargo.toml -p richer-fa --offline -- --nocapture
CARGO_TARGET_DIR=/tmp/qa-t4c-target cargo test --manifest-path /tmp/qa-t4c-clean/rust/Cargo.toml --workspace --offline

# 重算 JS oracle（与仓内 fixtures 逐字节比对）
node scripts/rust-parity/record-fa-t4c-fixtures.cjs --out /tmp/qa-t4c-recompute
node scripts/rust-parity/record-fa-t4a-fixtures.cjs --out /tmp/qa-t4a-recompute
node scripts/rust-parity/record-fa-t4b-fixtures.cjs --out /tmp/qa-t4b-recompute
diff -rq /tmp/qa-t4c-recompute rust/fixtures/fa/t4c

# 独立探针（主 10 个 + 反例 1 个）
node /tmp/qa-t4c-gen.cjs                       # 生成 /tmp/qa-t4c-probes/*.json（用 /tmp/qa-t4c-runner.cjs 独立执行真实 JS）
# 主探针 10/10 PASS：
RICER_FA_T4C_FIXTURES=/tmp/qa-t4c-probes-main CARGO_TARGET_DIR=/tmp/qa-t4c-target \
  cargo test --manifest-path /tmp/qa-t4c-clean/rust/Cargo.toml -p richer-fa --offline \
  --test t4c_fixtures_parity t4c_all_fixtures_parity -- --nocapture
# 反例 12 diffs（预期 FAIL）：
RICER_FA_T4C_FIXTURES=/tmp/qa-t4c-probes-cx CARGO_TARGET_DIR=/tmp/qa-t4c-target \
  cargo test --manifest-path /tmp/qa-t4c-clean/rust/Cargo.toml -p richer-fa --offline \
  --test t4c_fixtures_parity t4c_all_fixtures_parity -- --nocapture

# 源码静态红线扫描
grep -rnE '\.unwrap\(\)|\.expect\(|panic!|unreachable!|todo!|unimplemented!|SystemTime|std::time|Date\.now|\.round\(\)' rust/crates/richer-fa/src/   # 0 命中
```

临时产物（未入库）：`/tmp/qa-t4c-clean`（干净快照）、`/tmp/qa-t4c-target`（独立 target）、`/tmp/qa-t4c-recompute`、`/tmp/qa-t4a-recompute`、`/tmp/qa-t4b-recompute`、`/tmp/qa-t4c-runner.cjs`、`/tmp/qa-t4c-gen.cjs`、`/tmp/qa-t4c-probes/`（含 `qa-t4c-adv-flex-nonnumber.json`）；日志 `/tmp/qa-t4c-clean-fa.log`、`/tmp/qa-t4c-clean-workspace2.log`、`/tmp/qa-t4c-probe-main-clean.log`、`/tmp/qa-t4c-probe-cx-clean.log`。

---

## 8. 最终结论

**FAIL**（M1-T4c 验收未通过；1 项 blocking，其余全部达成）。

- **Blocking（1）**：**B1** `factorParams.flexFallSwingPct` 非 number 类型（字符串/布尔/数组等）JS 按 `typeof === 'number'` 回落 8，Rust 在 `FactorParams::with_overrides` 提前 ToNumber 强转 → 4 个 flex 腿键数值/空值不同；最小反例与 12 处差异已在干净快照复现（§5）。违反 `M1-T4c-spec.md` §4 L386 / §6.9 #69/#64/#70/#65 / §7.4 #4 及 T4a spec §7.3 #3。
- **其余验收项均通过**：干净快照 `richer-fa` 70 测试与 workspace 297 passed 全绿；三套 JS oracle 重算逐字节一致；fixture 元数据 19/19；独立 Node 探针 10/10（1496 ops，80/80 键非 null 覆盖）；空态 57/23 与 getFactorKeys 200 键；无禁用项/依赖红线；T4a/T4b 无回归；基线 JS `src/` 零改动。
- **转 PASS 条件**：修复 B1（最小改动：`flexFallSwingPct` 按严格 number 读取，非 number 回落 8）并补 `"12"`/`true`/`[1]` 真实 JS 录制用例；其余非阻塞项（N1–N10）按建议在 T4e/T4f/T4g 接线时处置即可。修复后建议复核现 19 fixtures + 反例 fixture 转绿即可放行。

---

## 9. 增量复验：B1 修复（commit `29cd1957`）—— **增量结论 PASS**

- 增量验证对象：commit `29cd1957`（`feat(richer-fa): M1-T4d 集中度/钱包/名单族 75 键实现 + T4c flexFallSwingPct 严格类型修复`）
- 隔离说明：验证时并行会话已将 HEAD 推进到文档提交 `4e6e1228`；本轮最终证据仍全部取自 **`git archive 29cd1957 rust src config`** 干净快照（`/tmp/qa-t4c-inc-clean`，独立 `CARGO_TARGET_DIR=/tmp/qa-t4c-inc-target`）；`git diff 093732b3..29cd1957 -- src/` = 0 行；未改仓库代码/spec/fixtures，仅更新本报告，未 commit。
- **增量结论：PASS**（B1 关闭；T4c 全量 20 fixtures / T4a 32 / T4b 20 / workspace 全绿；独立探针主 10 + 反例 1 全部 PASS；无新增 blocking）。

### 9.1 B1 修复核对（`config.rs` + 新 fixture）

- **代码修复**（`29cd1957 rust/crates/richer-fa/src/config.rs:218-229`）：`FactorParams::with_overrides` 新增 `flexFallSwingPct` 特判，与 `substantialTickBnb` 同款按严格 number 读取：
  ```rust
  params.flex_fall_swing_pct = match value_strict_number_opt(Some(v)) {
      Some(n) if n.is_finite() && n > 0.0 => n,
      _ => 8.0,
  };
  ```
  语义核对：`"12"` / `"8"` / `true` / `false` / `[1]` / `{}` / `["12"]` / `null` → 严格数 None → **8.0**；`0`/`-1` → finite>0 不满足 → **8.0**；`$jsNumber:"NaN"/"Infinity"` → **8.0**；数值 `12` → **12.0**；缺键走默认 **8.0**。与 JS `typeof === 'number' && Number.isFinite && > 0` 逐位一致。（同提交把 `flex_fall_leg_factors/trend_cognition_factors/rsi buckets/push_price_series_point/update_rel_highest_peak` 等时间参数切为 `TimeMs=f64`，见 §9.4。）
- **新增 fixture** `fa-t4c-flex-nonnumber-001.json`：66 ops / 36 expectIds；6 组非 number 配置 `"12"` / `true` / `[1]` / `{}` / `false` / `["12"]` × 3 个走势（noRebound/rebound10/rebound5）× helper + build 投影。元数据独立复核：`fixtureSha256` 复算一致、`expectIds` 与 ops 同序、`baselineCommit=093732b3`、`projection.sliceKeyCount=80/sha 62cec884…fa86/projectionKeyCount=200`、`sourceSha256` 4 文件与基线 `093732b3` blob 及工作区一致。
- **独立 JS 重放**：用自写 runner `/tmp/qa-t4c-runner.cjs`（不依赖研发 harness）独立执行新 fixture 的 ops，逐键对比录制 `expect`：**36/36 ids，0 diffs**。
- **独立反例复核**：本报告 §5 B1 的独立反例 fixture（`/tmp/qa-t4c-probes-cx/qa-t4c-adv-flex-nonnumber.json`，35 ops / 10 expectIds：`"12"`,`"8"`,`true`,`false`,`[1]`）此前在 `235edb33` 上为 **0/1 PASS、12 diffs**；在 `29cd1957` 干净快照上现为 **1/1 PASS（exit 0）**。
- **新增单测**：`t4d_units::flex_fall_swing_pct_strict_number_fallback` 覆盖 `"12"/true/[1]/null/0/-1/NaN/Infinity` → 8、数值 12 → 12、缺键 → 8，并行为验证 `flexFallSwingPct:"12"` 走回落 8。

### 9.2 增量测试结果

| 项 | 结果 | 证据 |
|---|---|---|
| 干净快照 `29cd1957` `cargo test -p richer-fa --offline -- --nocapture` | **全绿** | T4a fixtures **32/32** + units **23**；T4b fixtures **20/20** + units **12**；T4c fixtures **20/20**（4173 ops / 459 expectIds / 2 events）+ units **29**；T4d fixtures **22/22** + units **11**；合计 **83 个测试函数**通过、0 failed / 0 ignored；richer-fa 零 warning |
| 干净快照 `--workspace --offline` | **全绿** | **356 passed / 0 failed / 1 ignored**（唯一 ignored = richer-core 既有 `jsnum_fixtures_parity` 1 项）；exit 0 |
| JS oracle 重算（3 套） | **字节一致** | T4c **20 文件 / 4173 ops / 459 expectIds / 2 events**、T4a **32 / 3065 / 564 / 17**、T4b **20 / 3121 / 317 / 36** 全部 `diff -rq` 与仓内 fixture 逐字节一致；T4a/T4b 目录文件数保持 32/20 未变 |
| T4c fixture 元数据（20/20） | **通过** | 全部 `fixtureSha256`/`expectIds` 顺序/`expect` 键序/`eventsExpectCount`/`baselineCommit`/`projection`（80 键 sha `62cec884…fa86`、200 键）逐项通过，`metadata bad = 0` |
| 独立探针主集（10 fixtures / 1496 ops / 396 expectIds / 2 events） | **10/10 PASS** | `RICER_FA_T4C_FIXTURES=/tmp/qa-t4c-probes-main` 跑 `t4c_all_fixtures_parity`：**10/10 PASS**（相对 `235edb33` 无回归） |
| 独立反例 fixture（35 ops / 10 expectIds） | **1/1 PASS** | 原 B1 反例现全绿（`"12"/true/[1]` 全部按 8% 回落） |
| 源码/静态红线 | **通过** | `29cd1957` 的 `richer-fa/src/` 全量禁用模式扫描 0 命中；T4c 相关 10 个文件逐文件 0 命中；基线 `src/` diff 0 行 |

### 9.3 T4c 测试改动审计（无弱化）

- `t4c_units.rs`（diff 335 行）：**仅** `TimeMs: f64` 字面量/类型迁移 + 总键数期望 `200 → 275`（因 T4d 新增 75 键：`38+82+57+23+75=275`）；**空态断言原样保留**：`t4c_empty_state_shape_57_present_23_absent` 仍断言 10 个 0 / 47 个 null / 23 渐进缺席 / present 57（lines 329–343）；`t4c_key_list_sha_and_probe` 仍断言 T4c 80 键 sha `62cec884…fa86`；无测试函数增删、无用例期望值被改小。
- `t4c_fixtures_parity.rs`（diff 35 行）：`clock_now_ms` 改 `f64`（TimeMs）+ `Value::Undefined` 编码分支；`getFactorKeys` 的「恰 200 全等」断言改为「先校验 T4A∪T4B∪T4C 200 键全部在场 → 投影回 200 键集对照 JS」（因 Rust `get_factor_keys` 现恒返回 275 = 200+75）；总键数 275 由 `t4c_units` 锁死（T4b 同款适配，见 §6 N7；T4i 最终 490 锁仍待做）。
- 新 fixture 覆盖 `{}` 与 `["12"]` 两个此前未测的非 number 形态；`t4d_units` 另覆盖 null/0/-1/NaN/Infinity/数字 12/缺键。

### 9.4 跨切片项随 `29cd1957` 的状态更新

| 前序项 | 现状（`29cd1957`） | 结论 |
|---|---|---|
| N3 `TimeMs=f64` 延后 T4f | **已落地**（`types.rs::pub type TimeMs = f64`；`FaTick.timestamp: Option<TimeMs>`；`register_token/build_factor_map/build_trigger_factor_map/get_factor_keys/should_skip_tick_build/processTick/applyWalletTick` 等 `now_ms: TimeMs`；`rsi::update_rsi_buckets(ts: TimeMs)`、`trend_cognition/rsi/t4c_factors` 时间参数 `TimeMs`；state `_rel_highest_at: TimeMs = 0.0`；`PositionSeed.buy_time: Option<TimeMs>`；t4c_units 与 T4c parity harness 同步 f64） | **N3 关闭**（T4f §1.4#15 要求的 T4a 接口补丁已提前合入；T4c 侧已适配，独立探针 10/10 与 T4c 20 fixtures 均通过） |
| N1 T4e `_blockBuyAgg` 写点 | `29cd1957` 已在 `wallet.rs::apply_block_buy_write_points` 写入 `_blockBuyAgg`（键 `t/b/bnbB/wallets`） | **部分/实质改善**：独立探针去掉 `_blockBuyAgg` patch 并以自写 JS runner 重算 expect 后，`qa-t4c-anchors` 在 `29cd1957` 上 **1/1 PASS**（真实 tick 的 `legGap*` 5 键现已与 JS 一致）；prune/其它 T4e 写点由 T4d/T4e 各自验收负责。T4c 自有 fixtures 仍按 spec 保留 patch 隔离 |
| N2 T4g `_postPeakReset` hook 位置 | **未变**：`post_peak_accum_hook` 仍在 `if price_reliable { … }` 块内（`process_tick.rs:595`），JS T448 累计在块外 | 仍留 T4g 接线提醒（见 §3.6/§6 N2） |
| N4 `PositionSeed` 形态 | `buy_time` 已改 `Option<TimeMs>`，仍为 raw `fields: IndexMap<String,Value>` + `buy_at_nullish/buy_price_bnb_strict` 访问器 | 行为不变；T4f `JsField<TimeMs>` 重写时保持 accessor 语义 |
| N6 T4f pending-fire 槽位 | 仍未插入 `process_tick.rs` | 仍留 T4f 接线提醒 |
| N5 raw Value typed 边界 | `_relPriceTrend` 仍 raw `Vec<Value>`；`_blockBuyAgg` 仍 raw `(Value,Value)`（writer 用数值 encode） | 规范输入一致；畸形 patch 边界同前，非阻塞 |

### 9.5 增量复验命令（可复现）

```bash
git archive 29cd1957 rust src config | tar -x -C /tmp/qa-t4c-inc-clean
export PATH="$HOME/.cargo/bin:$PATH"
CARGO_TARGET_DIR=/tmp/qa-t4c-inc-target cargo test --manifest-path /tmp/qa-t4c-inc-clean/rust/Cargo.toml -p richer-fa --offline -- --nocapture
CARGO_TARGET_DIR=/tmp/qa-t4c-inc-target cargo test --manifest-path /tmp/qa-t4c-inc-clean/rust/Cargo.toml --workspace --offline

node scripts/rust-parity/record-fa-t4c-fixtures.cjs --out /tmp/qa-t4c-inc-recompute   # 20 fixtures byte-identical
node scripts/rust-parity/record-fa-t4a-fixtures.cjs --out /tmp/qa-t4c-inc-t4a         # 32 byte-identical
node scripts/rust-parity/record-fa-t4b-fixtures.cjs --out /tmp/qa-t4c-inc-t4b         # 20 byte-identical

RICER_FA_T4C_FIXTURES=/tmp/qa-t4c-probes-main CARGO_TARGET_DIR=/tmp/qa-t4c-inc-target \
  cargo test --manifest-path /tmp/qa-t4c-inc-clean/rust/Cargo.toml -p richer-fa --offline \
  --test t4c_fixtures_parity t4c_all_fixtures_parity -- --nocapture                     # 10/10 PASS
RICER_FA_T4C_FIXTURES=/tmp/qa-t4c-probes-cx CARGO_TARGET_DIR=/tmp/qa-t4c-inc-target \
  cargo test --manifest-path /tmp/qa-t4c-inc-clean/rust/Cargo.toml -p richer-fa --offline \
  --test t4c_fixtures_parity t4c_all_fixtures_parity -- --nocapture                     # 1/1 PASS（原 B1 反例）
```

增量临时产物：`/tmp/qa-t4c-inc-clean`、`/tmp/qa-t4c-inc-target`、`/tmp/qa-t4c-inc-recompute`（20）、`/tmp/qa-t4c-inc-t4a`（32）、`/tmp/qa-t4c-inc-t4b`（20）；日志 `/tmp/qa-t4c-inc-fa.log`、`/tmp/qa-t4c-inc-workspace.log`、`/tmp/qa-t4c-inc-probe-main.log`、`/tmp/qa-t4c-inc-probe-cx.log`。

### 9.6 增量最终结论

**PASS**（commit `29cd1957`）。

- **B1**：已闭合（`config.rs` 严格 number 判定 + `fa-t4c-flex-nonnumber-001` 36 expectIds + `t4d_units` 单测；独立反例 fixture 12 diffs → 0 diff）。
- **T4c 验收面**：20/20 fixtures（4173 ops / 459 expectIds / 2 events）、29 units 全绿；T4a 32/32 + 23、T4b 20/20 + 12 无回归；workspace 356 passed / 0 failed / 1 ignored。
- **独立探针**：主集 10/10 PASS、原反例 1/1 PASS；新 fixture 独立重放 0 diff。
- **剩余非阻塞**：§6 N2/N4/N5/N6/N7/N9/N10 等协调项与 T4e/T4f/T4g/T4i 接线提醒继续有效；无新增 blocking。
