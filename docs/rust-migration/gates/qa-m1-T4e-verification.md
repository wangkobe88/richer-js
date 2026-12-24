# QA 验收报告：M1-T4e `richer-fa` 捆绑 / launch / 首块 / 块表 / 当前块 / entrySmallSell（81 键）

- 验证人：rm-qa（独立 QA，不信任研发自测/harness，独立重算与独立探针对拍）
- 日期：2026-12-24
- 验证对象：commit `8fc920fc`（`feat(richer-fa): M1-T4e bundle/launch/首块/块表/当前块 81 键实现（24 fixtures 7187 ops 0 diff）`）
- 规格：`docs/rust-migration/specs/richer-fa/M1-T4e-spec.md` r3（`a19e7568`，sha256 `bbf5f19cad0e5b327e5f4775d15d52bc0e66a5384970965bc54b15ea3ed63b4a`）
- Fixture / Recorder：`d7ab9d66`（`rust/fixtures/fa/t4e/` 24 fixtures / 7187 ops / 457 expectIds / 12 events；`scripts/rust-parity/fa-t4e-fixture-harness.cjs` / `record-fa-t4e-fixtures.cjs`）
- 语义基线：`093732b3`（`rust-migration-base-20261224`）；`git diff 093732b3..8fc920fc -- src/ config/` = **0 行**，`test/` 仅基线 M0 提交新增 `test/_test_rust_parity_compare.cjs`（67 行）
- 隔离说明：全部最终证据在 **`git archive 8fc920fc rust src config scripts test`** 干净快照 `/tmp/qa-t4e-clean`（独立 `CARGO_TARGET_DIR=/tmp/qa-t4e-target`）获得；期间未改仓库代码/spec/fixtures，仅创建本报告，未 commit。T4d 专项验证报告当前尚未产出，故按任务说明参考 `qa-m1-T4b-verification.md` 并以本次实测 T4d 回归为准。

## 结论摘要

> **状态更新（2026-12-24 增量复验，commit `19cc3625`）**：初始 blocking B1 已由 T4f 提交一并修复（`process_tick` 改 `Result<Option<ProcessResult>, FaError>` + `?` 传播）；**增量复验结论 = PASS**（详见 §7）。以下 §1–§6 为针对初始实现 `8fc920fc` 的验证记录，保留作历史依据。

**初始结论（`8fc920fc`）：FAIL（1 项 blocking：direct `processTick` 吞掉 `BundleBlockMissing` 错误、返回 `None` 而非复刻 JS throw；其余验收项全部通过）**
**增量结论（`19cc3625`）：PASS（B1 闭合；T4e 24 fixtures + 全 workspace 全绿；独立探针 0 差异）**

| 项 | 结果 | 证据 |
|---|---|---|
| 干净快照 `cargo test -p richer-fa --offline -- --nocapture` | **全绿** | T4a fixtures **32/32** + units **23**；T4b fixtures **20/20** + units **12**；T4c fixtures **20/20** + units **29**；T4d fixtures **22/22** + units **11**；T4e fixtures **24/24**（7187 ops / 457 expectIds / 12 events）+ units **20**；合计 **105 passed / 0 failed / 0 ignored**；richer-fa 编译零警告 |
| 干净快照 `cargo test --workspace --offline` | **全绿** | **410 passed / 0 failed / 1 ignored**（唯一 ignored=richer-core 既有 `jsnum_fixtures_parity`）；警告仅 5 个骨架 crate 既有 `unused dependency richer-core`（richer-analysis/collector/config/engine/web），richer-fa 零警告 |
| 真实 JS oracle 重算（5 套 recorder） | **字节一致** | T4a 32/3065/564/17、T4b 20/3121/317/36、T4c 20/4173/459/2、T4d 22/8401/557/2、T4e 24/7187/457/12；`diff -rq` 全部与仓内 fixture **逐字节相同** |
| T4e fixture 元数据独立校验 | **24/24 通过** | `fixtureSha256` 复算一致；`expectIds` 与 ops/expect 逐项同序同集；`eventsExpectCount` 一致；`sourceSha256` 3 文件匹配 `8fc920fc` blob 与工作区；`baselineCommit=093732b3`；`projection.sliceKeys`=81 键 / sha `c70a58e1…aed72` / `projectionKeyCount=281`；`fa-t4e-neededkeys-001` `mode=mixed,modes=[neededKeys,subset]`；`jsOnlyExpectIds=["errStrTokenAmount"]` 仅 errors fixture；events tick 严格 8 字段；81/81 键在 fixtures 中有非 null 值 |
| 独立 Node 探针（不依赖研发 harness/recorder/codec） | **通过** | 12 场景（含 3×P24 arms、3×prune arms、6×entrysmall arms、3×random arms）JS↔Rust **0 差异**（浮点容差 ≤1e-9）；覆盖空态 38/42/1、launch 冻结、launch/launchBundle/firstBlock/firstBigBuy/blockGap/curBlock/prevBlock/blockLiquidity/singleSeller/sbEqBnb/roundtrip/entrySmallSell/equalBundle、`_blockBuyAgg>64` prune quirk、blockNumber 0、toFixed 桶、entrySmall 舍入、`bundledEffBuyers300`、neededKeys 69/12、subset 32 键、mixed、events 8 字段、inert pos、TimeMs/vt 小数、raw `_bundleEvents` passthrough、random 三臂 |
| 源码/依赖/静态红线 | **通过** | `rust/crates/richer-fa/src/` `.unwrap()`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`SystemTime`/`std::time`/`Date.now`/`.round()`/`unsafe` **0 命中**；依赖仅 `richer-core`+`serde`+`serde_json`+`indexmap`；无 DB/网络/系统钟；67/67 T4e state 字段在 encode 白名单与快照/patch 两侧有实现；无 fixture 地址/期望硬编码 |
| T4a/T4b/T4c/T4d 回归 | **通过** | 五套 fixtures 字节不变且测试全过；T4a/T4b/T4c/T4d 测试改动仅类型迁移（`Vec<(Value,Value)>`→`IndexMap<i64,BlockBuyAgg>`、`BundleEvent`）与键总数 +81 适配；无断言弱化、无行为语义变化；T4d 22 fixtures 验证 wallet 旧最小 `_blockBuy*` 写点替换等价 |
| 基线 JS 无无关改动 | **通过** | `git diff 093732b3..8fc920fc -- src/ config/` = 0 行；`test/` 仅 M0 对拍器单测；`8fc920fc` 仅改 `rust/crates/richer-fa/{src,tests}` 22 文件 |
| **Blocking** | **1 项** | **B1**：direct `processTick` 遇到 bundle 块表缺失时 `process_tick.rs` 把 `apply_wallet_aggregation` 的 `Err` 吞成 `None`，未按 spec/JS 抛出逐字错误（可达：`_blockBlocks`/`_bundleBlocks` 已含 256 个更高块时来一个乱序旧买单块） |

---

## 1. 隔离快照与测试证据

### 1.1 干净快照 cargo

```text
CARGO_TARGET_DIR=/tmp/qa-t4e-target cargo test --manifest-path /tmp/qa-t4e-clean/rust/Cargo.toml -p richer-fa --offline -- --nocapture
  t4a_fixtures_parity: 2 passed — T4a fixtures: 32/32 PASS
  t4a_units:           23 passed
  t4b_fixtures_parity: 2 passed — T4b fixtures: 20/20 PASS
  t4b_units:           12 passed
  t4c_fixtures_parity: 2 passed — T4c fixtures: 20/20 PASS
  t4c_units:           29 passed
  t4d_fixtures_parity: 2 passed — T4d fixtures: 22/22 PASS
  t4d_units:           11 passed
  t4e_fixtures_parity: 2 passed — T4e fixtures: 24/24 PASS
  t4e_units:           20 passed
  合计 105 passed / 0 failed / 0 ignored；richer-fa 零 warning（另用全新 CARGO_TARGET_DIR 跑 cargo check -p richer-fa 复核零 warning）

CARGO_TARGET_DIR=/tmp/qa-t4e-target cargo test --manifest-path /tmp/qa-t4e-clean/rust/Cargo.toml --workspace --offline
  合计 410 passed / 0 failed / 1 ignored（richer-core jsnum_fixtures_parity 既有 ignored）
  T4e 切片其余 crate：richer-strategy 14+25+3+2+16+2+35+3；richer-supabase 4；richer-cli 6；其余 0 测试 crate 通过
  说明：workspace 输出有 5 条既有 manifest warning（richer-analysis/collector/config/engine/web 的 unused dependency richer-core），非 richer-fa、非本次提交引入
```

注：`qa_probe.rs` 是 QA 临时加在 `/tmp/qa-t4e-clean` 快照内的独立探针测试（不入库），`richer-fa` 测试结果以仓内文件 + 该临时探针分别跑出；上表 105 为不含探针的仓内测试数。

### 1.2 真实 JS oracle 重算（字节级）

在干净快照 `/tmp/qa-t4e-clean` 内实跑 5 个 recorder 到 `/tmp/qa-t4e-recompute/t4{a..e}`：

| 套件 | 重算结果 | 与仓内 fixtures 比对 |
|---|---|---|
| T4a | 32 fixtures / 3065 ops / 564 expectIds / 17 events | `diff -rq` 逐字节一致 |
| T4b | 20 / 3121 / 317 / 36 | 逐字节一致 |
| T4c | 20 / 4173 / 459 / 2 | 逐字节一致 |
| T4d | 22 / 8401 / 557 / 2 | 逐字节一致 |
| T4e | 24 / 7187 / 457 / 12 | 逐字节一致 |

### 1.3 Fixture 元数据独立校验（Node 自写脚本，不经研发 harness）

- 24/24：`JSON.stringify(去 fixtureSha256)` 复算 `fixtureSha256` 一致。
- 24/24：`ops` 中 `expectId` 序列与顶层 `expectIds` **同序同集**，与 `expect` 键序列同序同集；`events.length === eventsExpectCount`。
- 24/24：`slice="M1-T4e"`、`schemaVersion=1`、`baselineCommit="093732b3"`；`projection.sliceKeys` 与 T4E 81 键逐序相等、sha=`c70a58e144f003a044eb76be4a1358df3ef8e15a3bace6b33a02e00c996aed72`、`sliceKeyCount=81`、`projectionKeyCount=281`、`getFactorKeysSliceCount=281`、`factorKeysProjection="T4a∪T4b∪T4c∪T4e(281)"`。
- `sourceSha256` 3 个文件（`FourMemeFactorAggregator.js`/`entry-small-sell-bundle-exit.js`/`launch-price.js`）同时匹配 `git show 8fc920fc:<path>` blob 与当前工作区字节。
- `fa-t4e-neededkeys-001`：`projection.mode="mixed"`、`modes=["neededKeys","subset"]`、`fullFactorsProjected=false`；`nkAge` presentKeys 69 / absentKeys 12 / values 69；`nkFast32` 32 键；`nkSubset32` requestedKeys=actualKeys 32；`nkCallBundle` factors 11 键、out 10 键；`nkSubLiqMed/Cv/Both` 验证 blockLiquidity 共享门。
- `fa-t4e-errors-001`：顶层 `jsOnlyExpectIds=["errStrTokenAmount"]`，对应 op 为 `processTick` 且 `jsOnly:true`、`token_amount:"100000000"`，expect=`{"$jsThrow":{"name":"TypeError","message":"tokenAmount.toPrecision is not a function"}}`；其余 23 fixture 无 `jsOnlyExpectIds`。Rust harness 在 `t4e_fixtures_parity.rs:728` 跳过 jsOnly op、`:2368` 从期望中移除 jsOnly expect。
- `events`：`fa-t4e-defer-order-001`（6 条）与 `fa-t4e-launch-defer-001`（6 条）每条顶层键 `instance/name/tokenAddress/tick/factors`，`tick` 恰 8 字段且顺序为 `token_address,trade_type,price_bnb,price_usd,block_number,timestamp,tx_hash,log_index`。
- inert pos：`fa-t4e-roundtrip-001` 等 patch 的 `_positions` 形状与 spec §9.1 一致（`buyTime/buySignalAt` 小数、`buyPriceBnb`、4 类哨兵字段、`_pwRtWaveGroups:$jsMap[]`、`_pwRtWaveMax:0`）。
- 覆盖检查：24 个 T4e fixture 的 `expect`/`events` 合计覆盖 **81/81 键且全部有非 null 值**（0 键仅默认）。
- random fixtures 实际 distinct tick block 数：random-001=49、random-002=49、random-003=53（均 <64，故不触发 `_blockBuyAgg` prune quirk）；但其 `notes` 未显式写「未覆盖 `_blockBuyAgg` prune quirk」，见 §4 F1。
- `fa-t4e-blockbuyagg-prune-unordered-001` 不在 24 fixtures 中，`docs/rust-migration/fixture-index.json` `smallFixtures` 为空——见 §4 F1。

### 1.4 独立 JS 探针（不依赖研发 harness/recorder/codec）

- 脚本：`/tmp/qa-t4e-probe.cjs`（自写编码器 `$jsMap/$jsSet/$jsNumber/$jsUndefined` + 自写最小 op 执行器，直接 `require` 真实 `src/services/FourMemeFactorAggregator.js`；固定 Date.now 仅用于 `getFactorKeys` 探针）。
- 场景文件：`/tmp/qa-t4e-scenarios.json`；JS 输出 `/tmp/qa-t4e-js-out.json`；Rust 独立探针 `/tmp/qa-t4e-clean/rust/crates/richer-fa/tests/qa_probe.rs` 直接调 `richer-fa` 公开 API 输出 `/tmp/qa-t4e-rust-out.json`。
- 结果：12 场景（含多臂）逐项对比 **0 差异**（数/对象递归比较，容差 ≤1e-9；无结构/键集/缺失差异）：

| 探针场景 | 覆盖点与代表性实测（JS oracle 与 Rust 逐项一致） |
|---|---|
| `empty` | 空态 81 键：**38 个 0 + 42 个 null + `bundledEffBuyers300=1`**；Rust `getFactorKeys` **356** 键（全部 ⊆ JS 490 键，T4e 81 全在）；整数/小数 `now` 键在场一致；初态 `_blkCur=null`、`_bundleEvents=[]`、`_rtArrivalSeq=$jsUndefined`、`_positions=Map()` 等一致 |
| `launch-freeze` | `launchBundleWinMs=5000`：恰等 5000 未冻结、5001 关闭且触发行不入窗；15 launch 键全对（`launchBigBuyBnb=1.14`、`launchBundleClusterSize=2`、`share=35.1`、`launchFirstBlockWallets=2`、`launchFirstWaveWallets=3`、`launchSellBundleClusterSize=1`、`launchFirstSecondBuyBnb=0.4`、`launchPostFirstSecondMaxWalletBuyBnb=0.3`）；`_launchFrozen` 15 字段；窗关后 `_bundleEvents`/`_walletFirstBuyTs` 仍推进、launch maps 停写 |
| `bundle-cluster-p24` | 4 tick 最小反例：direct/ordered 五键全 0、`_bundleEvents` 2 行；reverse `size=2/share=100/ratio=1/evenGap=1/sameTrader=50`、`_bundleEvents` 4 行；JS↔Rust 三臂 0 差异（含 81 键全投影与状态） |
| `blockbuyagg-prune-quirk` | 65 块（blk100 两笔 0.2995+0.5005；64 块各 0.01 跨 31.5s）：direct/ordered `maxBlockBuyBnb=0.8, top2BlockBuyBnb=0.81`（state `_maxBlockBuyBnb=0.7999999999999999`）；unordered apply `[t0, blocks…, t1]` → `0.5005 / 0.5105`；`_blockBuyAgg` 终态（direct 41 项 vs unordered 42 项）与 `_blockBuyAgg` pruned 键一致；JS↔Rust 三臂 0 差异 |
| `equalbundle-block0` | blockNumber=0 8 钱包 0.02 被 falsy 跳过（`_pendingBundleBlock` 非 0 块）；0.0099 跳、`0.01` 与 `0.01001` 同入 toFixed(4) 桶 `0.0100`；最后块不结算；终态 `_maxEqualBundleWallets=2`、pending block 4 bucket `0.0200:{w6}`；路由地址排除等全一致 |
| `entrysmall`（6 臂） | loose05：5×0.055 → dump 1（无 candidate 集）；5×0.0550001 → 0；exact：10×0.015 且 2 个前买 → 1，3 个前买 → 0（candidate {20}）；`0.15+5e-10` 在 `hi=0.15+1e-9` 内；同钱包累计跨线/掉线、qualCount、`_walletFirstBuyBlock`、`_blkCur` 状态逐键一致；全为数值 0/1 非 bool |
| `rtwave-fractional` | inert pos 哨兵全保留（`buyPriceBnb/highestPriceSinceBuyBnb/.../peakProfitPct` 等不变，仅 `_pwRtWaveGroups/_pwRtWaveMax` 改写）；小数 `buyTime=…1200.5/buySignalAt=…1200.75/vt`：组 `100|100:2`（两次同块卖）、`101|101:1`（elapsed 恰 10000.0 入）、`102|102` 不入（elapsed 10000.5>10000）、`103|103:1`（无 vt 回退 timestamp）、max=2；`exactRoundTrip*` 等一致 |
| `blocktables` | 3→4 钱包跨线/4/5/6 钱包块、微捆绑/小额5块/大额/单卖方/块流动性/块间隔/firstBigBuy 12 键全非 null（`tokenAgeSecSinceFirstBigBuy05=7.5`、`08=7`、`minMaxBlockSpan=1/1`、`buyVolume=1.965/1.465` 等）；`bundle2WalletBnbSharePct=95.35`、`bundle4WalletBuyerSharePct=77.78`、`micro 1/1`、`singleSeller=0.22`、`blockGapLe1Pct16/64=100/100`、`blockLiquidityMed=0.2/Cv=1.005`、`buyAmountCore=25/3`、`bundledEffBuyers300=8`、`firstBlockRiseFromLaunchPct=122.41`；`_buyBlocks/_buyBlockWinRing/_smallBundle5*` 等状态逐键一致 |
| `raw-bundle-events-prune` | patch 70 行 T4a 风格 raw 行（含额外 `bn`、缺 `blk/li/trader`）→ prune 后 60 行并**原样保留 raw 形状**（不补/不删键）；65 行未滑出 cutoff → 不剪；`_bundleEvents` 快照 JS/Rust 逐键一致 |
| `needed-subset-mixed` | `neededKeys=['age']`：T4e 69 在场/12 缺席（恰 12 个 `*SinceFirstBigBuy*`）；`neededFast32` 69 在场且 32 请求键值与 full 相等；subset 32 fast keys：`actualKeys=requestedKeys` 32 键、32/32 值=full；`['blockLiquidityMedBnb']` needed → med=0.15 且 cv=0.484 同时算出，subset → 仅 med；`['maxBlockBuyCircPct']` needed → extras `maxBlockBuyCircPct=33.3`、T4e bundle 占位 0；`['bundleClusterSize']` needed → bundleSize=2 且 maxBlockBuyCircPct=33.3；JS↔Rust 全 op 0 差异 |
| `events-two-phase` | 中性卖 tick `deferWallet:true, emitFactors:true` + `applyWalletTick emitFactors:true` → 恰 2 条事件，tick 恰 8 字段，`price_usd=null`（输入 0）、`tx_hash=null`（输入空串）、小数 timestamp `1700000001200.25`；`emitFactors:false` 零事件；T4e 因子投影逐键一致 |
| `random-80` | 确定性 PRNG 80 tick（随机买卖/钱包/金额/块号/块 null/小数 ts/vt/价格游走/随机 factorParams），direct / ordered defer / unordered defer 三臂；在按 spec 跨切片隔离 patch `_firstBlockBuyerBnb` 后，81 键投影 + 27 个 T4e 状态字段 JS↔Rust **0 差异**（原始未 patch 时仅 `firstBlockBuyMaxWalletBnb` 一处因 T4f 写点缺失而差，见 §4 R1） |

补充断言：subset 32 与 full 值逐键相等；`neededFast32` 的 32 请求键值与 full 逐键相等；真实 JS 复现 `token_amount:"100000000"` 抛 `TypeError: tokenAmount.toPrecision is not a function`（与 fixture jsOnly 期望一致）。

### 1.5 独立错误/边界反例（直接 JS 与 Rust 对照）

- **B1 反例（见 §2）**：JS `processTick` 抛出 `[FA] 捆绑拉盘簇：钱包段先于价格段登记（token … 块 500 不在块表）——两阶段喂食契约被破坏`；Rust `process_tick` 返回 `None`、无 `FaError`（状态部分写入与 JS 抛错后一致：`_totalTrades=256`、`_circTokens=2.56e9`、`_bundleBlocks.size=256` 无 500、`_blockBuyAgg` 无 500）。复现：`qa_probe.rs::qa_direct_process_tick_missing_bundle_block` + 同序列 Node 脚本。
- `_bundleEvents` raw passthrough：T4a `prune-helpers` fixture（patched 行带 `bn`、缺 `blk/li/trader`）在 T4a 32/32 中通过；T4e 独立探针同款 0 差异。
- `blockNumber=0`、`toFixed(4)` 桶、entrySmall 舍入、`bundledEffBuyers300=1`、needed/subset/mixed、events 8 字段、inert pos、TimeMs/vt 小数、random 三臂：均见 §1.4 探针实测。

---

## 2. Blocking 清单

### B1. direct `processTick` 吞掉 bundle 缺块表错误（返回 `None`，未复刻 JS throw 文案）

- **spec 依据**：
  - `M1-T4e-spec.md` §2.2（L226）：「错误：`_applyWalletAggregation` 钱包段 buy 块表缺块 → **throw**，文案逐字（§5.2 / §6.4 / §6.7）」；
  - §5.2 步 6（L527–529）：`if (isBuy && blockNumber !== null)` 取 `state._bundleBlocks` 条目不存则 **throw** 逐字，且「此 throw 在任何 `walletAddr`/`bnbAmount` 门之前」；
  - §5.3（L578）：「bundle 块表缺失 **throw**（§5.2 步 6）」；
  - §11.2（L1716）：「错误：bundle 钱包段缺块表抛错文案逐字（§5.2）；`applyWalletTick` 无 state 既有错误；**不吞错（不得 `unwrap_or_default` 冒充）**」；
  - §11.3 #5（L1726）：「bundle 缺块表 throw（文案）」，§3.4 #6（L418）同要求。
- **实现位置**：
  - `rust/crates/richer-fa/src/wallet.rs` 步 6 经 `bundle_wallet_write(...)?` 正确返回 `FaError::BundleBlockMissing { token, block }`（`types.rs:824` 文案逐字正确）；
  - `apply_wallet_tick` 正确 `?` 传播（`wallet.rs:764-772`；`fa-t4e-errors-001.json` `errBundleNoBlock` 覆盖并通过）；
  - **但 direct 路径 `rust/crates/richer-fa/src/process_tick.rs:392-409`**：
    ```rust
    let res = apply_wallet_aggregation(...);
    if res.is_err() {
        return None;
    }
    ```
    `process_tick` 返回 `Option<ProcessResult>`，错误被静默吞为 `None`（与非法 tick 返回 `None` 不可区分），没有抛出/返回任何错误。
- **最小反例（可达，非纯 patch）**：
  1. 新 FA，注册 token（`createdAtMs=T0,totalSupply=1e9,platform=fourmeme`）；
  2. direct `processTick` 依次喂 256 个买单 tick，块号 `1000..1255`（每块 1 笔 0.05 BNB，ts 递增），使 `_bundleBlocks.size=256`；
  3. 再喂一个乱序旧块买单 tick：`block_number=500, ts=T0+5000, isBuy=true`。
     - 价格段：`bundle_track_block` 插入块 500（size=257，max 仍 1255），随即 prune 删最小块 → 删掉的正是刚插入的 500；
     - 钱包段：`bundle_wallet_write` 查 500 不存在 → JS throw。
  - **JS 实测（`/tmp/qa-t4e-clean` node 探针）**：抛出 `Error: [FA] 捆绑拉盘簇：钱包段先于价格段登记（token 0x…0abc 块 500 不在块表）——两阶段喂食契约被破坏`；抛出后状态：`_totalTrades=256`、`_circTokens=2560000000`、`_bundleBlocks.size=256`、无 500、`_blockBuyAgg` 无 500。
  - **Rust 实测（`qa_probe.rs::qa_direct_process_tick_missing_bundle_block`）**：`process_tick` 返回 `None`（`is_none=true`），无 `FaError`/无错误文案；状态与 JS 抛错后一致（`_total_trades=256`、`_circ_tokens=2.56e9`、无 500、`_bundleBlocks.size=256`）。
  - **期望**：Rust 应与 JS 一致地把 `BundleBlockMissing` 作为错误返回/上抛（文案 `types.rs:824` 已逐字正确），不得与「无效 tick 返回 None」混淆；同时保持状态部分写入与 JS 一致（当前状态已一致）。
- **影响面**：仅 direct 路径（`deferWallet=false`，含回测/无 resolver 路径）在 `_bundleBlocks` 裁剪边界后遇到乱序旧买单块时；`applyWalletTick`/defer 路径不受影响（`Ok/Err` 正确）。发生概率低但为 spec 明列错误契约（spec §2.5/§6.4 也把「256 裁剪后晚到钱包段 throw」列为两阶段契约的一部分），且 §11.2 明确禁止吞错；fixtures/单测只覆盖了 `applyWalletTick` throw，未覆盖 direct 路径，因此未被研发自测发现。
- **最小修复建议**：将 `process_tick` 的返回类型改为 `Result<Option<ProcessResult>, FaError>`（或新增可返回错误的入口并由现有入口显式传播，不可静默转 `None`），把 `apply_wallet_aggregation` 的 `FaError::BundleBlockMissing` 原样返回；同步更新 T4a/T4b/T4c/T4d/T4e harness/callers 与单测，并补一条 direct 路径最小反例（或 `fa-t4e-errors-001` 增补 direct 场景）。若因跨切片 API 变更需 Lead 裁定，也须在修订 spec/任务卡中明确 direct 路径错误语义，不能以「返回 None」默认放过。

---

## 3. 源码审查与研发报告偏差/越界核对

### 3.1 静态红线 / 依赖 / 覆盖

- 禁用模式扫描（生产 `rust/crates/richer-fa/src/`）：`.unwrap()/.expect(/panic!/unreachable!/todo!/unimplemented!/SystemTime/std::time/Date.now/.round()/unsafe` **0 命中**（含注释外代码；`#[cfg(test)]` 不在 src 内）。
- 依赖：仅 `richer-core` + `serde` + `serde_json` + `indexmap`（`rust/crates/richer-fa/Cargo.toml` 未新增依赖）；无 DB/网络/系统时钟/异步依赖；`format!` 仅用于错误文案/Map key 字符串（数值路径全部走 `richer_core::jsnum` 的 `round/to_fixed/parse_float/to_precision/number_to_string`）。
- 81 键清单：`T4E_KEYS` 长度 81、排序 sha=`c70a58e1…aed72`；空态 38 零/42 null/`bundledEffBuyers300=1` 由 `t4e_units`、`fa-t4e-default-001` 与独立探针三方锁定；完整 build 333 键（38+82+57+75+81）与 neededKeys 最少 312 键；`getFactorKeys` 356 键（含 T4d 75；T4i 最终 490）；T4e 投影 281 键。
- 67/67 T4e state 字段全部在 `encode.rs` 的 `DEFAULT_STATE_FIELDS`/`EXTRA_STATE_FIELDS` 白名单（camelCase JS 名）中，且有 snapshot 与 patch 两侧分支（脚本核对无缺失）。

### 3.2 Wallet 交付核对（旧 T4d 最小 `_blockBuy*` 写点替换）

- **替换核对**：旧 `wallet.rs::apply_block_buy_write_points`（`_blockBuyAgg` `Vec<(Value,Value)>` + 独立 clone `_maxBuyBlockWallets` + 旧 else-if 扩展）全部并入 `block_tables::apply_block_buy_tables`（`IndexMap<i64, BlockBuyAgg>` + `Rc<RefCell<IndexSet>>` 共享句柄），并在其前补 `_buyAmountsAll`、其后接 `_evenBuyBuckets`（保留 T4d 写点）/`_buyBlockTrack`（T4e）与 launch 钱包段；执行条件/顺序与 JS L4144–4359 对齐。
- **语义等价**：T4d 22/22 fixtures（8401 ops）仍全过且字节重算一致；T4d units 11/11 通过；旧 T4d 在 `b>max` 时 clone set、否则 `else if blk==bn` extend 的逻辑，在新实现中由 **共享 Rc 句柄**（JS 原语义）替代（当 `b` 未超 max 但共享集合同块新增钱包时，Rc 自动可见；prune 后旧句柄与新条目独立，`t4e_units::t4e_max_buy_block_wallets_shared_handle_and_launch_cap` 断言 `Rc::ptr_eq` 与 prune 后独立性）；T4e 独立探针 blocktables/prune 场景中 `_maxBlockBuyBnb/_secondBlockBuyBnb/_maxBlockBuyTokens/_maxBuyBlockWallets` 与 JS 逐键一致。**结论：等价且更贴合 JS 原共享引用语义，T4d 无回归**。
- **`_maxBlockBuyBnb/top2` 分支**：`blockNumber === _maxBlockBuyBnbBlk` → 更新 max；`else if cur > max` 降级旧 max；`else if blockNumber === _secondBlockBuyBlk` 更新 second；`else if cur > second` 新 second —— 与 JS L4189–4208 逐分支一致；`blockNumber=0` 在 `Option<i64>` 下为 `Some(0)`，与 JS 数字比较一致（探针 equalbundle block0 验证其他键；`_maxBlockBuy` 块 0 语义与 JS 一致）。
- **`_sellBlockMap`/`_bundleBlocks`/`_trackSmallBundle5Block`/`_multiWalletBlockBuyers`/`_buyBlockWalletsAll`/`_trackEqualBundleBuy`**：逐条件对照 JS（无 wallet 门金额累计、wallet 门集合/lowercase/路由排除/0.01 尘门/toFixed(4) 桶/block 0 falsy、`_trackSmallBundle5Block` 跨线补全/掉线整减/`<0.2` 严格、`_buyBlockTrack` 0.3 large/32 ring/差量 apply）一致；T4e 探针与 `fa-t4e-blocktables-001`/`equalbundle-001` 锁定。
- **`_trackEntrySmallSellBundle`**：写点位置（walletAddr && bnbAmount>0 外层）、lowercase 钱包、min block（含同块保守）、0.015/0.15+1e-9 边界、qualCount 跨线/掉线 candidate、30s 节流 prune（>64 且 120s，乱序旧 ts 不触发）、`curBlockSellBundleDump` 读点（exact 20%+1e-9 / loose 80%-1e-9 / median .055 / sell>buy / 数值 0/1 / 无块 null / 无 entry 0）与 JS 逐行一致；T4e 探针 6 臂 + `fa-t4e-entrysmall-*` + `-entrysmall-prune-order-001` 锁定。
- **`_noteSameBlockEqBnbPair` vs `_roundTripNoteTick`**：
  - eqBnb：仅在价格段、bnb>0、`li` 有限否则 `1e12+arrivalSeq`、同块卖表 KEEP16 稀疏保留（新块按 `bn-16` 删旧）、买单取 `li` 最小未用且 `|ln(buy/sell)|<=1e-6`、每卖用一次、反向不回补 —— 一致；`fa-t4e-eqbnb-001` + 探针。
  - roundtrip：钱包级望远镜 `rtApproxEq`（1e-9 相对）、`toPrecision(10)` 键、`bn*1e7+li`（无块 `arrivalSeq` 从 0 起）、买更早序覆盖时增量/全量重算分支、sell own/cross/exact 计数与 `_rtCrossExactSellCount/` 差量、`tokenAmount 0/负` 门、`_rtArrivalSeq` 惰性 `$jsUndefined` —— 一致；`fa-t4e-roundtrip-001` + 探针。
- **pos rt wave 契约**：`_roundTripNoteTick` 在 `same>0 && positions 非空 && ownOrd>=1e7 && ord>=1e7` 时调用 `roundtrip::note_post_fill_rt_wave`（同式于 T4f helper）：`_evTs = tick.vt(有限 number) ?? tick.timestamp(有限)`，elapsed ∈ [0,10000] 用小数 f64（无截断），按 `floor(ownOrd/1e7)|floor(ord/1e7)` 分组累加并更新 `_pwRtWaveMax`；只改 `_pwRtWaveGroups/_pwRtWaveMax` 两字段，`PositionSeed` 其余字段（含哨兵）原样保留；探针 `rtwave-fractional` 与 `fa-t4e-vt-fractional-001`、`fa-t4e-roundtrip-001` 均与 JS 一致。
- **`_firstBlockBuyerBnb` / entrySmall reader（T4f 归属）**：
  - `_firstBlockBuyerBnb` 写点（JS L3696–3699）**未实现**（符合 spec §1.3 归 T4f）；`firstBlockBuyMaxWalletBnb` 仅从 state 只读（支持 patch 种子，探针/fixture 与 JS 一致）。**但与 full JS 路径不一致**：未 patch 时 JS 在首块买入会写入该 Map，Rust 始终空 → `firstBlockBuyMaxWalletBnb` JS=0.105 vs Rust=null（见 §1.4 random-80 原始观测与 §4 R1）。
  - `_entrySmallSellBundleFactors` reader（T4f 两键）未实现，符合 Lead 裁定；T4e 交付 `_trackEntrySmallSellBundle` 状态与 `curBlockSellBundleDump`。
  - `_bundleCountingSince`（T4f `setBuyState` 写/`revertEntryAnchors` 清）与 `_maxEqualBundleWallets` 清零（T4f `setBuyState` L4923）未实现；T4e `entryBundleBuyClusters/entryBundlePairGapSec` 读该锚（探针/fixture 通过 patch 种锚验证；full JS 引擎路径在 T4f 落地前会因锚恒 null 而差），见 §4 R1。
- **launch 写点/读点**：`_launchWindowAdvance` 在钱包段 `_circTokens` 之前（JS L4133）且 `firstTickAt=null → ts-0`、`closed` 门、触发行不入窗、冻结短路；`_launchWalletBuys/_launchBlockBuys`（isBuy && walletAddr && !closed）、`_walletFirstBuyTs/_bundleEvents`（不受 closed 门）、`_launchFirstBuys`（5000 帽、已有钱包可更新、Map.set 保序）、`_launchBuyBnb`（无 wallet 门）、`_launchWalletSells/_launchBlockSellWallets`、`_launchBlkFirstTs`（全部 tick min）与 JS 逐条一致；`_launchBundleFactors` 15 键（冻结、holderDust BNB 两套尘线、T172 `blk|round4(bnb*1e4)` 分组/0.19 合并、同块簇钱包数优先、等额链 `<1e-5`/`eqN<3` 归零、f0/fNext 首波 2000ms 含负差、卖簇、两波/首两波 MAX、firstSecond `<1000` 无下界/5000 帽/Map 保序、round 位数）逐位一致；`fa-t4e-launch-*`、`-launch-defer-001`、探针 `launch-freeze`/blocktables 锁定。
- **块表读点**：`cur/prev/peak/sellStreak`、`blockLiquidityMed/Cv`（共享 `_needAny` 门，请求任一即两键均算）、`singleSellerBlockSellBnb`（null-wallet 金额计/同钱包多卖/仅 1 卖方钱包）、`blockGapLe1Pct16/64`（ring 末 16/全 64，≥2 门限）、`sbEq/roundtrip/entryBundle/bundledAvg/micro/buyAmountCore/bundle4/small5/firstBlock 6 键/firstBigBuy 12 键` 与 JS 逐键一致；`fa-t4e-*` 与探针 blocktables 锁定。
- **`_blockBuyAgg>64` prune quirk**：`prune_bundle_events_at`（`_bundleEvents >64` 头部连续 `< cutoff` drain；`_blockBuyAgg >64` 按 `t < cutoff` retain）与 JS L6305–6319 一致；`t` 取首到达 tick ts、乱序 defer prune 后晚到条目以部分和重建，独立探针 direct `0.8/0.81` vs unordered `0.5005/0.5105` 与 spec r3 实测逐位一致（JS↔Rust 0 差异）；`fa-t4e-prune-001` 覆盖其余 prune 行为。
- **`_bundleClusterFactors`**：只实现 11 键（`maxBlockBuyCircPct` 第 12 键由 T4d `concentration::max_block_buy_circ_pct` 提供；T4e 不复制公式）；even 段只读 `_evenBuyBuckets`（T4d 写点保留在 wallet.rs）；无序 defer 5 键结构性不收敛已按 Lead 裁定严格复刻（探针 P24 三臂 0 差异）；`_circDen` 共享 helper 与 T4d 一致（neededKeys 下 `circDen` 只在 `_needAny(CIRC_DEN)` 时求和，探针 `neededCirc`/`neededBundleSize` extras 与 JS 一致）。
- **`BundleEvent` raw passthrough**：patch/decode 时保存原始 JSON row（`raw: Some(row.clone())`），runtime 新写行 `raw: None` 按 JS 规范 6 键输出；`_bundleEvents` prune 仍按 typed `.ts` 比较；T4a `prune-helpers` raw 行 fixture 与 T4e `raw-bundle-events-prune` 探针一致。T4a `t4a_units` 改动把测试构造从 `json!` 改为 `BundleEvent{raw:None}`（仅测试数据形态适配，`fa-t4a-prune-helpers-001` 仍覆盖 raw 行）。
- **编码/反序列化**：`_bundleEvents/_blockBuyAgg/_blockBuyWalletsAll/_blockBuyWalletBnbAll/_multiWalletBlockBuyers/_buyBlocks/_sellBlockMap/_entrySmallSellBlocks/_walletFirstBuyBlock/_blkCur/_prevBlockStat/_bundleBlocks/_bundleClusterTs/_pendingBundleBlock/_launchFrozen/_launchFirstBuys/_rtAmtBook/_sbEqBnbBlockSells/_smallBundle5*` 等编码键为 JS camelCase、`$jsMap/$jsSet/$jsNumber/$jsUndefined` 协议与 fixture codec 同形；`_maxBuyBlockWallets` 共享 handle 编码 `$jsSet`；独立探针 67 字段/多场景状态快照与 JS 编码逐键一致。
- **subset 顺序**：Rust `build_trigger_factor_map`（T4i 完整快路径前的等价占位）在 requested keys 全在 T4D/T4E fast 集合且无持仓时计算 full 后按请求顺序投影、值等于 full；JS harness `projectSubsetResult` 将 requested/actual 排序后比对，Rust harness 同样排序，双方键集/值一致；顺序差异不构成契约（compare 键序无关），且 T4i 将实现真正 fast 公式。`fa-t4e-neededkeys-001` 与独立探针 subset 32/32 值=full。

### 3.3 测试改动审计（T4a–T4d 无弱化）

- `t4a_units.rs`：键总数 `275→356`（+T4e 81），事件 factors `252→333`；`prune_helpers_exact_boundaries` 数据构造改为强类型 `BundleEvent`/`IndexMap<i64,BlockBuyAgg>`，断言值（70→60、首个键 110）逐项不变；`tick()` 补 `vt:None`。
- `t4b_units.rs`：键数 `275→356`、空构建 `252→333`、`tick()` 补 `vt:None`；其余不变。
- `t4c_units.rs`：键数/成熟图 `275→356`（+81）；3 处 `_blockBuyAgg` 测试构造改为 `IndexMap`+`BlockBuyAgg`，时间/金额/期望断言原样；`vt:None`。
- `t4d_units.rs`：`get_factor_keys` `275→356`、空构建 `252→333`、needed age `243→312`（均 +81/含 12 缺席）——断言随切片键集增长，无行为值改小。
- `t4d_fixtures_parity.rs`：`countFactorKeys` 在加 JS out-of-slice overhead 前减去 map 中的 T4e 键数（保持 T4d fixture 记录的 JS 445/467 计数口径）；`getFactorKeys` 从「sorted==275 严格全等」改为「T4a–T4d 全在 + 投影回 T4a–T4d 并集」以适配 Rust 探针恒返回全量已实现键集（356）——与 T4b/T4c 既往适配同款；严格 356 由 `t4e_units` 锁定，T4e fixtures 严格投影 281 键；未发现掩盖 T4e 缺失（探针独立核对 356 含全部 81）。
- T4a/T4b/T4c fixtures parity 测试文件未改；五套 fixtures 重算字节一致；T4d 22 fixtures 全过。
- 研发 git 提交范围：`8fc920fc` 仅 22 个 `rust/crates/richer-fa/{src,tests}` 文件；fixtures/recorders 在 `d7ab9d66`；spec r3 在 `a19e7568`。

### 3.4 基线 JS 与工作区

- `git diff 093732b3..8fc920fc -- src/ config/` = 0 行；`test/` 仅 `_test_rust_parity_compare.cjs` +67（M0 提交）；工作区 `src/test/config` `git status` 干净。
- Fixture `sourceSha256` 与 `8fc920fc` blob 及当前工作区一致（3 文件）。
- 关键 JS 单测在仓库（含 node_modules）复跑：`_test_entry_small_sell_bundle_exit` 20/0、`_test_post_fill_rt_wave_exit` 33/0、`_test_post_fill_wash_exit` 32/0、`_test_first_block_exit` 30/0（T4f）、`_test_round0f_cur_block_buy` 6/0、`_test_sellpoint_cur_block_factors` 23/0、`_test_slow_develop_factors` 17/0、`_test_peak_mcap_factor` 6/0、`_test_mm_rhythm_factors`、`_test_bundle_cluster_factors` 92/0、`_test_launch_bundle_factors` 141/0、`_test_bundle_block_density` 8/0、`_test_even_cluster_factors` 26/0、`_test_traded_block_prune_survival` 9/0；`_test_mm_exact_roundtrip_arm` 12/6（基线红，与 spec §10/Q11 一致）；快照内缺 node_modules 的测试依赖（axios 等）属隔离环境限制，非功能失败。

---

## 4. 非阻塞遗留 / 协调项

| # | 项 | 证据/最小例 | 建议 |
|---|---|---|---|
| F1 | **`fa-t4e-blockbuyagg-prune-unordered-001` 未录且未显式标注未覆盖** | 24 fixtures 无该文件；`fa-t4e-random-001..003` 的 `notes` 未提 `_blockBuyAgg` prune quirk；`docs/rust-migration/fixture-index.json` `smallFixtures: []`；random distinct tick block=49/49/53（<64，不会触发）；spec §12.3 写「若本轮不录须在 fixture-index/notes 显式标注未覆盖」。**实现已由独立探针验证与 JS 逐位一致**（direct/ordered 0.8/0.81 vs unordered 0.5005/0.5105，0 差异） | 补录该 fixture（按 spec §12.3 观察 `_blockBuyAgg/_maxBlockBuyBnb/_maxBlockBuyBnbBlk/_secondBlockBuyBnb/_secondBlockBuyBlk` 与两因子，多臂），或在 fixture-index/notes 显式标注未覆盖；Gate 收口前由 Lead 确认 |
| R1 | **T4f 跨切片写点/reader 缺失导致 full JS 引擎路径仍有差** | 独立探针 random-80 未隔离时：JS `firstBlockBuyMaxWalletBnb=0.105` vs Rust `null`（因 `_firstBlockBuyerBnb` 写点在 JS L3696–3699，归 T4f）；spec §1.3 已裁定 T4f 写/本片读、`_bundleCountingSince` 与 `_maxEqualBundleWallets` 清零归 T4f、`_entrySmallSellBundleFactors` reader 归 T4f；当前 fixtures/探针均用 patch 种子隔离 | **T4f 必须实现**：`_firstBlockBuyerBnb` 写点（条件/键名/累加见 T4e spec §6.10.10）、`setBuyState` 的 `_bundleCountingSince` 写与 `_maxEqualBundleWallets` 清零、`revertEntryAnchors` 清锚、`note_post_fill_rt_wave` 对齐、`_entrySmallSellBundleFactors` reader；T4f 验收须加「真实 tick 端到端」用例验证 `firstBlockBuyMaxWalletBnb`/`entryBundle*`/`entrySmallSell*` 与 JS 一致（T4e 单元已通过 patch 验证读点） |
| R2 | 注释/台账状态小项 | `t4e_fixtures_parity.rs` 文件头注释仍写「M1-T4d … 275 keys」（实际 T4e 281 投影）；`lifecycle.rs` subset 注释仍写 T4d 23-key 清单（已扩展 T4e 32）；`docs/rust-migration/ledger.json` 中 M1-T4e `status:"pending", owner:null`；`test-matrix.json` 尚无 T4e 条目 | Lead/PM 更新 ledger/test-matrix 状态；顺手修注释 |
| R3 | 非规范 typed patch 边界（不阻塞，fixture/生产写入均为 canonical） | ① `_blockLiqMap` 预置 NaN：JS `(NaN||0)+bnb` vs Rust `NaN+bnb`；② `_launchWalletBuys`/`_launchBlockBuys`/`_launchWalletSells` 预置 NaN：JS `||0` vs Rust 保留 NaN；③ `_bundleClusterFactors` 事件 `li` 缺失键（JS `undefined !== null` 可让 size=2 判 evenGap=1，Rust `None` 判 0）；④ `_pwRtWaveMax` 预置 Infinity/非整数；⑤ patched `_launchFirstBuys`/`_launchFirstBuy` 行带额外键或非规范字段会按 typed struct 重新编码（JS 原样保留对象额外键）；⑥ `firstBigBuy` 块键被 patched 为字符串时 JS `Number(blk)` 与 `_blockFirstTsAll.get(anchor)` 键型不一致，Rust typed i64 归一 | 规范输入（数值/bool/null、生产写点、现有全部 fixtures 与探针场景）已逐位一致；建议在 T4i/集成阶段统一 state patch canonical 约定或在 `divergence.json` 登记这些 typed 边界（与 QA T4b N6/N7、T4c N5 同处置） |
| R4 | 环境/报告资产说明 | 快照未含 `node_modules`，依赖 axios 等的 3 个 JS 单测在 `/tmp` 快照内无法运行（主仓库复跑全绿，见 §3.4）；T4d 专项 verification 报告尚缺；`fa-large-t4e-001` 为可选 182 fixture 未提供 | 非 T4e 功能缺陷；由 Lead/PM 归档时补齐引用 |

---

## 5. 复现命令与临时产物

```bash
# 干净快照（8fc920fc）
rm -rf /tmp/qa-t4e-clean /tmp/qa-t4e-target && mkdir -p /tmp/qa-t4e-clean
git archive 8fc920fc rust src config scripts test | tar -x -C /tmp/qa-t4e-clean
export PATH="$HOME/.cargo/bin:$PATH"
CARGO_TARGET_DIR=/tmp/qa-t4e-target cargo test --manifest-path /tmp/qa-t4e-clean/rust/Cargo.toml -p richer-fa --offline -- --nocapture
CARGO_TARGET_DIR=/tmp/qa-t4e-target cargo test --manifest-path /tmp/qa-t4e-clean/rust/Cargo.toml --workspace --offline

# 五套 JS oracle 重算（字节比对）
for s in a b c d e; do
  mkdir -p /tmp/qa-t4e-recompute/t4$s
  node scripts/rust-parity/record-fa-t4$s-fixtures.cjs --out /tmp/qa-t4e-recompute/t4$s
  diff -rq /tmp/qa-t4e-recompute/t4$s rust/fixtures/fa/t4$s
done

# 独立 JS/Rust 探针（12 场景，0 差异）
node /tmp/qa-t4e-probe.cjs
CARGO_TARGET_DIR=/tmp/qa-t4e-target cargo test --manifest-path /tmp/qa-t4e-clean/rust/Cargo.toml \
  -p richer-fa --offline --test qa_probe -- --nocapture

# B1 最小反例（direct processTick 缺 bundle 块表）
CARGO_TARGET_DIR=/tmp/qa-t4e-target cargo test --manifest-path /tmp/qa-t4e-clean/rust/Cargo.toml \
  -p richer-fa --offline --test qa_probe qa_direct_process_tick_missing_bundle_block -- --nocapture
```

临时产物（未入库）：`/tmp/qa-t4e-clean`（干净快照，内含临时 `tests/qa_probe.rs`）、`/tmp/qa-t4e-target`（独立 target）、`/tmp/qa-t4e-recompute/`（五套重算）、`/tmp/qa-t4e-probe.cjs`、`/tmp/qa-t4e-scenarios.json`、`/tmp/qa-t4e-js-out.json`、`/tmp/qa-t4e-rust-out.json`；日志 `/tmp/qa-t4e-fa.log`、`/tmp/qa-t4e-ws.log`、`/tmp/qa-t4e-rec-t4{a..e}.log`、`/tmp/qa-js-*.log`。

---

## 6. 最终结论

**FAIL（M1-T4e 实现验收未通过；1 项 blocking，其余验收项全部通过）。**

- **Blocking（1）**：**B1** direct `processTick` 把 `_applyWalletAggregation` 的 `BundleBlockMissing` 错误静默转为 `None`（`process_tick.rs:392-409`），未按 spec §2.2/§5.2/§5.3/§11.2/§11.3#5 复刻 JS throw 文案；已在干净快照用「256 个高块 + 乱序旧块 500 买单」最小反例复现（JS 抛出逐字 Error；Rust 返回 None、无任何错误），状态部分一致但错误契约违背、且与非法 tick 返回 None 混淆。现有 `fa-t4e-errors-001` 只测了 `applyWalletTick` throw，direct 路径未被 fixture 覆盖。
- **其余全部通过**：干净快照 `richer-fa` 105 测试全绿（T4a 32+23 / T4b 20+12 / T4c 20+29 / T4d 22+11 / T4e 24+20）、workspace 410 passed / 0 failed / 1 ignored、richer-fa 零警告；五套 JS oracle 重算逐字节一致；T4e 24 fixtures 元数据 24/24 与 81 键全覆盖；独立 JS/Rust 探针 12 场景（P24/prune quirk/entrySmall/rtwave/blocktables/needed/subset/mixed/events/raw/random 三臂等）**0 差异**；源码静态红线/依赖/禁用模块零违规；67/67 T4e 字段 encode 双向覆盖；T4a–T4d 无回归、测试改动无弱化；基线 JS 零无关改动。
- **转 PASS 条件**：修复 B1（让 direct `processTick` 以可观测错误返回/传播 `BundleBlockMissing` 并保留逐字文案；若需调整 `process_tick` API 签名，须 Lead 签收并同步 harness/callers/tests），补 direct 路径最小反例测试；其余非阻塞项（F1 的 quirk fixture 补录或显式未覆盖标注、R1 的 T4f 写点/reader 与端到端验收、R2–R4 文档/typed 边界）按建议在 T4f/Gate 收口前处置。修复后复核现 24 fixtures + 独立探针 + B1 反例转绿即可放行。

---

## 7. 增量复验：B1 修复（commit `19cc3625`）—— 增量结论 PASS

- 增量验证对象：commit `19cc3625`（`feat(richer-fa): M1-T4f 持仓/入场/离场状态与硬出口 36 键实现（18 fixtures 2966 ops 0 diff）+ T4e B1 processTick Result 修复`）
- 隔离说明：`git archive 19cc3625 rust src config scripts test` → `/tmp/qa-t4e-fix`，独立 `CARGO_TARGET_DIR=/tmp/qa-t4e-fix-target`；`git diff 093732b3..19cc3625 -- src/ config/` 仅基线 M0 的 `test/_test_rust_parity_compare.cjs`（运行时 JS 0 改动）；工作区并行会话的未提交 analysis/docs 改动未纳入，未改仓库代码/spec/fixtures，仅更新本报告，未 commit。

### 7.1 B1 修复核对（源码 + 独立最小反例）

- **签名与传播**：`rust/crates/richer-fa/src/process_tick.rs:76-79` 改为 `pub fn process_tick(...) -> Result<Option<ProcessResult>, FaError>`；无效 token/timestamp 仍 `Ok(None)`（`:80-86`，与 JS `null` 对应）；direct 钱包段 `apply_wallet_aggregation(...); res?;`（`:415`）向上返回 `FaError::BundleBlockMissing`，不再吞成 `None`；`apply_wallet_tick` 的 `?` 路径与逐字文案（`types.rs`）不变。
- **独立最小反例**（QA 自写 `qa_probe.rs::qa_direct_process_tick_missing_bundle_block`，与 §2 B1 完全同序列：256 个买单块 `1000..1255` + 乱序旧买块 `500` direct）：
  - Rust `process_tick` 返回 `Err(FaError::BundleBlockMissing { token: "0x…0abc", block: 500 })`；`err.name() == "Error"`；`err.message() == "[FA] 捆绑拉盘簇：钱包段先于价格段登记（token 0x…0abc 块 500 不在块表）——两阶段喂食契约被破坏"`，与 §1.5 / §2 记录的 JS throw 逐字一致。
  - 错误后的部分写入状态与 JS 抛错态一致：`_total_trades=256`、`_circ_tokens=256*1e7=2.56e9`、`_bundle_blocks.len()==256` 且无 500、`_block_buy_agg` 无 500。
  - 非法 tick 仍返回 `Ok(None)`：T4e `fa-t4e-errors-001` 的 `nullPtNoToken`/`nullPtTs0`（以及 `nullAwtNoToken`/`nullAwtTs0`）在 19cc3625 上通过；更新后的 harness `match rec.fa.process_tick(&tick, opts).map_err(HarnessError::from_fa)? { None => Ok(Value::Null), ... }` 与 JS null 语义一致。
  - T4f 同提交新增 `t4f_units::t4f_process_tick_propagates_bundle_block_missing`（256 块 + 旧块 500，断言 `Err(BundleBlockMissing{token,block})` 与逐字文案），与 QA 独立反例互补（QA 另断言部分写入状态）。
- **harness/调用方适配核对**：T4a–T4f fixtures harness 均改为 `process_tick(...).map_err(HarnessError::from_fa)?`；各单测为 `process_tick(...).expect("t"/"tick")`；未见吞错兜底或跳过。

### 7.2 测试与 T4e fixtures 复跑（`19cc3625` 干净快照）

| 项 | 结果 | 证据 |
|---|---|---|
| `cargo test -p richer-fa --offline -- --nocapture` | **全绿** | **124 passed / 0 failed / 0 ignored**，零 warning：T4a 32+23、T4b 20+12、T4c 20+29、T4d 22+11、**T4e 24/24 fixtures（7187 ops / 457 expectIds / 12 events）+ 20 units**、T4f 18+17 |
| `cargo test --workspace --offline` | **全绿** | **465 passed / 0 failed / 1 ignored**（既有 richer-core `jsnum_fixtures_parity` ignored）；警告仅 4 个骨架 crate（richer-collector/config/engine/web）既有 `unused dependency richer-core`；`cargo check -p richer-fa` 零 warning |
| T4e JS oracle 重算 | **字节一致** | 在 19cc3625 快照重跑 `record-fa-t4e-fixtures.cjs --out /tmp/qa-t4e-fix-recompute` → 24 fixtures / 7187 ops / 457 expectIds / 12 events；`diff -rq` 与仓内 `rust/fixtures/fa/t4e` **逐字节一致**；`git diff 8fc920fc 19cc3625 -- rust/fixtures/fa/t4e` 为空（T4e fixtures/recorders 未被 T4f 提交触碰） |
| T4e 元数据 / sourceSha | **通过** | 24 fixtures 沿用前次 24/24 元数据校验（sha/expectIds/projection mixed/events/jsOnly 均未变）；`sourceSha256` 3 个文件实测匹配 `19cc3625` blob（与工作区字节一致） |
| 独立 JS/Rust 探针复跑 | **0 差异** | 原 `/tmp/qa-t4e-scenarios.json` 与 `/tmp/qa-t4e-js-out.json` 不变；`qa_probe.rs` 仅适配 `process_tick(...).expect("process tick")`；19cc3625 上 12 场景（P24、prune quirk、entrySmall 6 臂、rtwave/inert pos、blocktables、needed/subset/mixed、events 8 字段、raw prune、empty、launch-freeze、random 三臂）JS↔Rust **0 差异**；Rust `getFactorKeys=392`（356 + T4f 36，T4e 81 全在；T4e fixture 投影 281 不变） |
| T4e 测试改动审计 | **无弱化** | `t4e_units.rs` 仅 `356→392`（+T4f 36）与 `.expect("tick")`；`t4e_fixtures_parity.rs` 仅 process_tick Result 适配与 `countFactorKeys` 减去 T4F 键后 overhead 更新（467-333 / 445-312）；T4a/T4b/T4c/T4d tests 仅 Result/PositionState/键数 +36 适配；无 T4e 断言删除或期望改小 |

### 7.3 与 T4f 提交耦合的 T4e 相关变更核对

- `roundtrip.rs` 删除 T4e 内联 `note_post_fill_rt_wave`，改调 `position::note_post_fill_rt_wave`（T4f `JsField` 版）；独立探针 rtwave 场景 0 差异：小数 `buyTime/buySignalAt/vt`、elapsed 0/10000/>10000、组键累加、`_pwRtWaveMax`、inert pos 哨兵保留全部一致；T4e 24 fixtures 全过。
- T4f 在 `wallet.rs` 新增 Slot 4 `_firstBlockBuyerBnb` 写点（原 §4 R1 的该项）、Slot 11 `_bcRing`、Slot 13 fbExit；`process_tick.rs` 新增 Slot 9 `_nbCumBnb`、Step 32/33/34.7 T4f 写点。T4e 独立探针 12 场景仍 0 差异，T4e 24 fixtures + T4a–T4d 回归全过；T4f 自身 18 fixtures / 17 units 通过（**T4f 的独立验收归 T4f QA，本报告不替代**）。
- **非阻塞观察（类型回退）**：T4f 提交把 T4e `_bundle_cluster_ts` 从强类型 `Option<Vec<TimeMs>>` 改回 `Option<Value>`（`state.rs:99`；`block_tables.rs:143-171` 用 `value_to_number`/`encode_number`；`encode.rs` patch 改为原样 clone）。T4e spec §3.1/§3.4 的强类型约束因此回退；规范数值数组行为与编码不变（T4e 24/24 fixtures + 独立探针 0 差异，含 `fa-t4e-misc-001`/`prune-001`），且更贴近 JS patch 原样保留非数组值。建议 Lead 在 T4f/T4e 文档同步该类型决定，或确认 T4f patch 场景保留 raw 的必要性。

### 7.4 非阻塞遗留状态（更新）

- **F1 仍在**：`fa-t4e-blockbuyagg-prune-unordered-001` 仍未录且 fixture-index/notes 未显式标注未覆盖（T4e fixtures 未变）；实现已在 19cc3625 由独立探针复核与 JS 0 差异。建议补录或按 spec §12.3 明确标注。
- **R1 部分进展**：`_firstBlockBuyerBnb` 写点已由 19cc3625（T4f Slot 4）实现，其余 T4f 写点/reader（`_bundleCountingSince`、`_maxEqualBundleWallets` 清零、`_entrySmallSellBundleFactors`）亦随 T4f 提交落地；T4f 端到端一致性由 T4f QA 验收，T4e 本次独立探针仍按隔离 patch 口径 0 差异。
- **R2–R4**：ledger/test-matrix 状态与注释小项待 Lead/PM 更新（`t4e_fixtures_parity.rs` 头注仍写 T4d 275 等）；非规范 typed patch 边界同前（规范输入全部一致）；快照无 node_modules 的说明同前。

### 7.5 增量复现命令与临时产物

```bash
rm -rf /tmp/qa-t4e-fix /tmp/qa-t4e-fix-target && mkdir -p /tmp/qa-t4e-fix
git archive 19cc3625 rust src config scripts test | tar -x -C /tmp/qa-t4e-fix
export PATH="$HOME/.cargo/bin:$PATH"
CARGO_TARGET_DIR=/tmp/qa-t4e-fix-target cargo test --manifest-path /tmp/qa-t4e-fix/rust/Cargo.toml -p richer-fa --offline -- --nocapture
CARGO_TARGET_DIR=/tmp/qa-t4e-fix-target cargo test --manifest-path /tmp/qa-t4e-fix/rust/Cargo.toml --workspace --offline

# T4e oracle 重算字节比对
node /tmp/qa-t4e-fix/scripts/rust-parity/record-fa-t4e-fixtures.cjs --out /tmp/qa-t4e-fix-recompute
diff -rq /tmp/qa-t4e-fix-recompute /tmp/qa-t4e-fix/rust/fixtures/fa/t4e

# B1 最小反例与 12 场景独立探针（qa_probe.rs 位于 /tmp 快照，不入库）
CARGO_TARGET_DIR=/tmp/qa-t4e-fix-target cargo test --manifest-path /tmp/qa-t4e-fix/rust/Cargo.toml \
  -p richer-fa --offline --test qa_probe -- --nocapture
```

临时产物：`/tmp/qa-t4e-fix`（19cc3625 干净快照，内含临时 `tests/qa_probe.rs`）、`/tmp/qa-t4e-fix-target`、`/tmp/qa-t4e-fix-recompute/`、`/tmp/qa-t4e-fix-fa.log`、`/tmp/qa-t4e-fix-ws.log`、`/tmp/qa-t4e-fix-rec.log`。

### 7.6 增量最终结论

**PASS（commit `19cc3625`）。**

- **B1 已闭合**：direct `processTick` 现在把 `BundleBlockMissing` 以 `Result::Err` 向上返回，`name/message` 与 JS throw 逐字一致，错误后部分写入状态与 JS 一致；无效 tick 仍 `Ok(None)`；最小反例独立复现通过；不改写 `applyWalletTick`/fixtures 既有行为。
- **T4e 验收面全绿**：19cc3625 干净快照 `richer-fa` **124 passed / 0 failed / 0 ignored**（T4a 32+23 / T4b 20+12 / T4c 20+29 / T4d 22+11 / **T4e 24+20** / T4f 18+17），workspace **465 passed / 0 failed / 1 ignored**，richer-fa 零 warning；T4e JS oracle 重算逐字节一致；独立 JS/Rust 探针 12 场景 0 差异；T4e 测试改动仅 Result/count 适配、无弱化。
- **剩余仅非阻塞**：F1（quirk fixture 补录/显式未覆盖标注）、类型回退观察（`_bundleClusterTs`）与 R2–R4 文档/typed 边界；T4f 独立验收由 T4f QA 报告负责。
