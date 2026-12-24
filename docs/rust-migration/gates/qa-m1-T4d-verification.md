# QA 验证报告：M1-T4d `richer-fa` 集中度 / holders 扩展 / 钱包 / 名单族（75 键）

- 验证人：rm-qa（独立 QA，不信任研发自测）
- 日期：2026-12-24
- 验证对象：commit `29cd1957`（实现：`feat(richer-fa): M1-T4d … 22 fixtures 8401 ops 0 diff`）
- 规格：`M1-T4d-spec.md` r3（`1f9ad3e3`；随后 `5f350580` 修正 `_walletDump.ms` 序键标注，未改行为）
- Fixture/recorder：`2912d0da`（22 fixtures / 8401 ops / 557 expectIds / 2 events）；`scripts/rust-parity/fa-t4d-fixture-harness.cjs` + `record-fa-t4d-fixtures.cjs`
- 语义基线：commit `093732b3`；`git diff 093732b3..HEAD -- src/` = 0 行；`git diff 29cd1957^..29cd1957 -- src/` = 0 行
- 隔离说明：验证全程使用 `git archive 29cd1957` 干净快照 `/tmp/qa-t4d`（rust/src/config）与 `/tmp/qa-t4d-full`（完整树，含 scripts/test/fixtures）；工作区当前有并行会话未提交的 T4e WIP（`rust/crates/richer-fa/src/{encode,state,types}.rs` 已改动 2350+ 行且 `wallet.rs` 未同步），**不在本次验证范围**。未修改仓库代码 / spec / fixtures，仅创建本报告，未 commit。

## 结论摘要

**结论：PASS（复验后；初验 FAIL，唯一 blocking B1 已由 T4e commit `8fc920fc` 统一块表写点修复并经 §6 复验闭合；T4d 75 键实现、22 仓内 fixtures、T4a/T4b/T4c/T4d 回归、loader/状态编码/TimeMs 均通过；T4e 文件归 T4e 验证范围）**

| 项 | 结果 | 证据 |
|---|---|---|
| 隔离快照 `cargo test -p richer-fa --offline` | 全绿 | T4a 32 fixtures + 23 units；T4b 20 fixtures + 12 units；T4c 20 fixtures + 29 units；T4d 22 fixtures + 11 units；共 83 passed / 0 failed / 0 ignored；richer-fa 编译零警告 |
| 隔离快照 `cargo test --workspace --offline` | 全绿 | **356 passed / 0 failed / 1 ignored**（ignored 为 richer-core `jsnum_fixtures_parity` 既有 1 项）；richer-fa 无 warning（其余 12 条为其它 crate manifest `unused dependency`） |
| 真实 JS oracle 重算 | 通过 | 4 个 recorder 输出到 `/tmp`：T4a 32/3065/564/17、T4b 20/3121/317/36、T4c 20/4173/459/2、T4d 22/8401/557/2；`diff -rq` 与仓内 `rust/fixtures/fa/t4{a,b,c,d}` **全部逐字节一致** |
| Fixture 元数据独立核对 | 通过 | 22/22 `fixtureSha256` 复算一致；`expectIds` 与 ops 同序同集、`expect`/`eventsExpectCount` 一致；`sourceSha256`(3) / `rosterSha256`(9) 与当前文件一致；`baselineCommit=093732b3`；`sliceKeySha256=5d975f90…`、`sliceKeys` 75 键顺序与 spec 一致；`projection` 275 键；`jsOracle.getFactorKeys` 490 / sha `07d95b24…` |
| 键集/空态/探针 | 通过 | JS `getFactorKeys()` 490；T4a 61（prefilter 23/23/61）；T4b keys=143；T4c keys=200（空态 57 在场：47 null+10 零，23 渐进缺席）；T4d 75 键 sha 一致、空态 55 零/20 null、Rust `get_factor_keys`=275。**spec 文中 298 为重复计入 GRADUAL 23（见 N1）** |
| 独立 Node 探针（自写 runner，不调研发 harness 执行器） | **21/21 PASS** | `/tmp/qa-t4d-probes` 21 fixtures：空态、集中度/creator 豁免、sweep 10 组/87.7/E1、evenBuckets、TimeMs、famous/smart、inflow、defer-outlier/chainLate/低额卖单、machine/dump/dev/firstBigBuyer/gmgnEntry/bigBuyers/supply0、大小写矩阵、subset/neededKeys、params、prune/multi/resetShared、random×2、keysets、rosters/loaders、near 跨路径、顺序边界、全字段 state encode/patch、needed edge——Rust 对拍全过 |
| 独立边界反例 | **2/2 失败（同一 B1）** | `/tmp/qa-t4d-edge-probes`：blockBuyAgg 裁剪后迟到旧块（JS 50% vs Rust 60%）与 patched `_maxBuyBlockWallets` 后同块小额买（JS 49.5% vs Rust 50.5%）；均 `_maxBuyBlockWallets` 集合 1 vs 2 |
| 源码红线/依赖 | 通过 | 生产 `richer-fa/src` 禁用项（`unwrap()`/`.expect(`/`panic!`/`unreachable!`/`todo!`/`unimplemented!`/`SystemTime`/`std::time`/`Date.now`/`.round()`）**0 命中**；无 `unsafe`；无 fixture 地址/期望硬编码；依赖仅 `richer-core/serde/serde_json/indexmap` |
| T4c `flexFallSwingPct` 修复 | 通过 | 非 number 回落 8 + 数值 12 生效；独立探针（10% 回弹：string `"12"`→0/null，numeric `12`→10/45）JS↔Rust 一致；`fa-t4c-flex-nonnumber-001` 重算字节一致 |
| T4a/T4b/T4c 回归 | 通过 | fixtures 字节不变、全绿；测试改动仅 `i64→f64 TimeMs` 与键数 200→275/143 适配，T4d 新增严格 275 投影；`encode_number` 对整值 f64 仍输出 JSON 整数；时间字段无 `as i64` 截断（grep 仅计数/块号/索引） |
| 基线 JS 无关改动 | 无 | `git diff 093732b3..HEAD -- src/` 为空；`29cd1957` 仅改 `rust/crates/richer-fa/**` |

---

## 1. 执行证据

### 1.1 隔离快照测试

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cd /tmp/qa-t4d   # git archive 29cd1957 rust src config
CARGO_TARGET_DIR=/tmp/qa-t4d-target cargo test --manifest-path rust/Cargo.toml -p richer-fa --offline -- --nocapture
CARGO_TARGET_DIR=/tmp/qa-t4d-target cargo test --manifest-path rust/Cargo.toml --workspace --offline
```

- `t4a_fixtures_parity`: 2 passed（32/32 PASS）+ `t4a_units`: 23
- `t4b_fixtures_parity`: 2（20/20 PASS）+ `t4b_units`: 12
- `t4c_fixtures_parity`: 2（20/20 PASS）+ `t4c_units`: 29
- `t4d_fixtures_parity`: 2（22/22 PASS）+ `t4d_units`: 11
- workspace 合计 **356 passed / 0 failed / 1 ignored**（richer-core 135+1 ignored、richer-backtest 46、richer-cli 6、richer-fa 83、richer-strategy 82、richer-supabase 4）。

### 1.2 JS oracle 重算与元数据

在 `/tmp/qa-t4d-full` 内重跑：`record-fa-t4a/b/c/d-fixtures.cjs --out /tmp/qa-{t4a,t4b,t4c,t4d}-recomp`，结果四片全部与仓内 fixture `diff -rq` 字节一致。独立 Node 脚本校验 22 个 T4d fixture 的 `fixtureSha256`（去 sha 后 `JSON.stringify(copy,null,2)` 复算）、`expectIds` 对齐/无重、`expect` 键集、`events.length===eventsExpectCount`、3 个 `sourceSha256`、9 个 `rosterSha256`、`projection`/`landedSlices`/`missingPrereq`：0 异常。T4d `jsOracle.getFactorKeys` 记录 `fullKeyCount=490`、sha `07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039`。

### 1.3 独立 JS 探针（自写 `/tmp/qa-probe-runner.cjs` + gen1..gen5）

不调用研发 `fa-t4d-fixture-harness.cjs` 执行器；自写 runner 直接 `require` 干净快照的 `src/services/FourMemeFactorAggregator.js`，自行实现 ops（含 async loader 与 fsStub/路径覆盖语义、真实 Date.now 固定、encode 仅在写 fixture 时使用 `core-fixture-codec`），全部期望值均来自真实 JS 执行。生成 `/tmp/qa-t4d-probes` 21 个 fixture，用改造的临时 Rust 测试副本（仅加 `getFactorMapKeys` op；**仓内测试文件未动**）跑 `t4d_all_fixtures_parity`：**21/21 PASS**。

| 独立探针 | 覆盖与独立断言（JS 真值） |
|---|---|
| `qa-t4d-empty` | 空态 75 键 55 零 / 20 null；full count 467、needed `age` 445；state 默认 |
| `qa-t4d-concentration` | top1=30/top2=55/top3=.75/top5=1；21 钱包等值截断；creator/负净/纯卖；sniper 空；bigHolder 恰线 |
| `qa-t4d-sweep` | `sweepBlockStats` 10 组（空/单块/tie 钱包/tie bnb/tie 块/偶中位/零负/空集/null bnb/缺 bnb/round4）；E1 空钱包块（circ=0、wallets=1、post=.15）；87.7；needed 三路径 |
| `qa-t4d-even-buckets` | `.0100`/`.0101` 舍入键、尘下/卖/无钱包不入、无 block 入桶、跨块合并、defer 恰一次、patch roundtrip |
| `qa-t4d-timems` | 小数毫秒窗口严格 >/闭下界/ready 边界/负差/钳 0、状态与事件 f64 保真 |
| `qa-t4d-famous-smart` | near/zone 六边界、lifetime/groups/notorious 排除/大写 raw vs lower、follow 2s、smartPos 400 笔压实 evs=142、group 共享门 |
| `qa-t4d-inflow` | 镜像共享实体 soldTok 同步、接力/ready、断崖/帽 5 vs 6、首事件 write-once、数值 Map key `1` vs `"1"`、presence 0.05 边界 |
| `qa-t4d-defer-order` | 可靠流 75 键 direct/defer（JS 唯一差 `bigBuyersHeldDust`，见 N2）；outlier 3 vs 2、chainLate 2 vs 1、低额卖 50 vs 0；near 锚时机 direct 1 vs defer 0 |
| `qa-t4d-machine-dump-misc` | machine 闭下界/大写 raw/清名单残留；dump tie/地址序/无块到达序/更大买失效；dev 自买/清仓；firstBigBuyer 20%；gmgnEntry entered/unknown/`{}`/clear；gmgnProfiled/router；bigBuyers 恰线；supply0 |
| `qa-t4d-case-matrix` | smartBot/sniper raw、copy/gmgn/famous/dev/inflow 等 raw vs lower、creator sniper 豁免（25%）、dump raw、inflow raw |
| `qa-t4d-subset-needed` | 27 组 neededKeys 共享门交叉副作用（top1Supply→Circ 200、top2Supply/top3/sniper→260、maxCopy/smartCopy circDen、bundle→60.6、famous 组 16、notorious、sybil 78.8、等）；trigger 23 键/混合组合值 |
| `qa-t4d-params` | 22 项 factorParams 覆盖（阈值/窗口/尘线/流入全套）；T4c `flexFallSwingPct`：`"12"`→0/null，`12`→10/45 |
| `qa-t4d-prune-multi` | prune=1→afterPrune null；重注册 T4d 字段全默认；多实例共享 roster/state 隔离；resetShared 清 shared 留 state |
| `qa-t4d-random-001/002` | 自写 mulberry32（90/80 tick，混合大小写/缺块号/迟到块/离群/尘/零钱包/小数 ms/随机参数与名单）；direct + defer（链序 / 乱序回灌）逐键与状态对拍 |
| `qa-t4d-keysets` | 改造 op `getFactorMapKeys`：full/needed 15 组/trigger 23 键与单键的**切片内键集**逐键与 JS 一致（full 274、age 243、htdp 256、hh 244、trigFast 23、trigOne 1） |
| `qa-t4d-rosters` | 9 文件真实加载（351/51/41/5/213/1734/5271/825/6）、schema/ENOENT/4 种 corrupt 文案、smartmoney `{}` vs `{"sources":{}}`、sybil main 缺不读 manual、manual 错后缓存主集、cheatCrew 非法元素 `42`/空串、gmgn/machine 元素过滤、famous behavior 非法分组/名单外 warn、fresh 注入全矩阵 |
| `qa-t4d-defer-near` | near/zone 锚时机：direct near=1/zone .1 vs defer near=0/zone .1 |
| `qa-t4d-order-edge` | P5 挂起到达序、follow 16 锚逐出 max=1、smartPos late 重放、dumpTouch 顶替/同钱包刷新/重扫 |
| `qa-t4d-state-full` | 一次性 patch 全部 41+ T4d 状态字段（含 `-Infinity` 序键、小数 ms、Map/Set/嵌套对象），getTokenState 逐键对拍 + build |
| `qa-t4d-needed-edge` | neededKeys `[]`/`holderTrendDataPoints`/`holderRecent4BlockNetChange`/`tokenAgeSecSinceFirstBigBuy05`/组合的键集（243/256/244/243/…）与值 |

### 1.4 独立边界反例探针（`/tmp/qa-t4d-edge-probes`）

Rust 对拍结果 **0/2 PASS**，两项命中同一 blocking B1：

```text
qa-t4d-edge-blockbuy-prune.json:
  $.edgeSnap.maxBlockBuyCircPct          js=50   rust=60
  $.edgeState._maxBuyBlockWallets.$jsSet js=len1 rust=len2
qa-t4d-edge-patched-maxset.json:
  $.snap.maxBlockBuyCircPct              js=49.5 rust=50.5
  $.state._maxBuyBlockWallets.$jsSet     js=len1 rust=len2
```

---

## 2. Blocking

### B1. T4d 越界实现的最小 `_blockBuy*` 写点与 JS 语义不一致（`wallet.rs:710–713`）〔初验记录；已由 `8fc920fc` 修复，见 §6〕

**归属/spec 依据**：`_maxBuyBlockWallets/_maxBlockBuyTokens/_maxBlockBuyBlk/_blockBuyWalletsAll/_blockBuyBnbAll/_blockBuyAgg` 的写点在 T4d spec §1.3 / §1.4 #3 明确属 **T4e**；T4d 只需提供 `sweep_block_stats`/`max_block_buy_circ_pct` 共享 helper，并用 `patchTokenState` 种子表来验收。`29cd1957` 在 `wallet.rs` step 18 新增了 `apply_block_buy_write_points`（约 L637–725）以让 fixtures 打通，但该最小实现的语义与 JS 不一致，且直接影响 T4d 键 `maxBlockBuyCircPct`（以及 `_maxBuyBlockWallets` 状态快照）。

**JS 语义（JS L4146–4180）**：

```js
if (_bbCur.b > state._maxBlockBuyTokens) {
  state._maxBlockBuyTokens = _bbCur.b;
  state._maxBlockBuyBlk = blockNumber;
  state._maxBuyBlockWallets = _bbCur.wallets;   // 同一 Set 引用；无 else 分支
}
```

`_maxBuyBlockWallets` 之所以能随后续买家增长，**只因它与 `_blockBuyAgg.get(blockNumber).wallets` 是同一 Set 引用**；若该 Set 是 `patchTokenState` 种子出来的独立对象，或该块条目已被 `_pruneBundleEvents` 淘汰后新建，JS 不会再向旧 Set 加钱包（除非 `b > _maxBlockBuyTokens` 才整体替换）。

**Rust 实现（wallet.rs:706–714）**：

```rust
if b_val > state._max_block_buy_tokens { … }
else if state._max_block_buy_blk == Some(bn) {
    if let Some(handle) = &state._max_buy_block_wallets {
        handle.borrow_mut().extend(wallets.iter().cloned());   // ← 无条件按块号把新钱包并入旧句柄
    }
}
```

`else if` 假设“块号相同 = 仍共引用”，在 patched/裁剪重建场景下为假，导致 `_maxBuyBlockWallets` 被多并入钱包、`maxBlockBuyCircPct` 偏大。

**最小反例**（`/tmp/qa-t4d-edge-probes/qa-t4d-edge-patched-maxset.json`，5 ops）：

1. `registerToken("0xem", {createdAtMs:T0,totalSupply:1e9})`
2. `patchTokenState`: `_maxBuyBlockWallets=Set(["0xa"])`, `_maxBlockBuyTokens=100`, `_maxBlockBuyBlk=5`, `_blockBuyAgg=Map()`, `_walletNetTokens=Map([["0xa",50]])`, `_circTokens=100`, `_buyerAddresses=Set(["0xa"])`, `_buyerVolume=Map([["0xa",1]])`
3. `processTick` buy sender `"0xb"`, `block_number=5`, `token_amount=1`, `bnb_amount=0.1`, `price_bnb=1e-6`, `timestamp=T0+100`, `emitFactors:false`
4. `getTokenState(["_maxBuyBlockWallets","_maxBlockBuyTokens","_maxBlockBuyBlk","_blockBuyAgg"])`
5. `buildFactorMap(token, now=T0+1000, expectKeys=T4D 75)`

- **JS 期望**：`_maxBuyBlockWallets = {"0xa"}`（len 1）；`_walletNetTokens={'0xa':50,'0xb':1}`；`_circTokens=101`；`maxBlockBuyCircPct = round(50/101*1000)/10 = 49.5`
- **Rust 实测**：`_maxBuyBlockWallets = {"0xa","0xb"}`（len 2）；`maxBlockBuyCircPct = round(51/101*1000)/10 = 50.5`

**第二例（不使用 patch，走 `_pruneBundleEvents`）**（`/tmp/qa-t4d-edge-probes/qa-t4d-edge-blockbuy-prune.json`）：65 个块（每块 1 tok，block50 买 50M 设 max）→ 第 66 块 `ts=T0+25000` 把旧条目全裁掉 → 旧块 50 迟到 `token_amount=10M` 重建条目（`b=10M ≤ max=50M`）→ patch `_walletNetTokens={'0xmax':50M,'0xlate':10M}`、`_circTokens=100M`。JS `_maxBuyBlockWallets` 仍 `{0xmax}` → `maxBlockBuyCircPct=50`；Rust 扩展为 `{0xmax,0xlate}` → `60`。

**期望/修复方向**：由 T4e 按 JS 引用别名语义实现（给 `_blockBuyAgg` 条目存共享句柄并在淘汰/重建时断开；仅 `b > _maxBlockBuyTokens` 时替换 `_maxBuyBlockWallets`；同块继续增长只改该条目自己的 `wallets`）。若 T4e 不在本 Gate 前落地，则 T4d 侧应修正或回退此最小写点（fixtures 用 patch 种子即可）。修复后新增上述两例为回归 fixture；同时确认 T4e 不重复/双写 step 18 的 6 个字段。

---

## 3. 源码 / 语义审查记录（无其它 blocking）

1. **T4d 75 键公式与门控**：逐族对照 JS 源码与 fixtures/独立探针，75 键读点、neededKeys 共享门（top20 趟 `_needAny` 列表、notorious/famousCopy/sybil/famousGroup/smartBigPos/sweep/cheatCrew、`_circDen` `CIRC_DEN_FACTOR_KEYS` 38 键、bundle 12 键与 `need_bundle_full` 11 键分支）、`_famousGrpBuyWallets` 读门/16 键整组计算、`gmgnEntry` checked=1/unknown/null 投影、`_dumpBest` 全序与 tie-break、`_sweepBlockStats` 平局/median/toFixed(4)、smartPos 压实/迟到稳定排序、inflow 共享 arena + JsKey（数字/字符串键区分、`blockNumber===null` 早退）均与 JS 一致（dev 22 + 独立 21 + 边界探针）。
2. **写点归属与双写**：
   - `_walletEvents`（wallet.rs:131）与 `_firstBigBuyer`（wallet.rs:264–270）各仅有 1 处写点（T4b 属主），T4d 只读 `_first_buyer` 公式；无 T4d 双写。
   - `_evenBuyBuckets` 写点（wallet.rs:596–604）语义正确：`isBuy && walletAddr && bnb>=earlyUniformDustBnb`、四位舍入键、raw Set、无 block 门、block!=null 调 `buy_block_track_hook`（空钩子，T4e 待接）。
   - `_blockBuy*` 最小写点 → **B1**（见 §2）。
3. **`countFactorKeys` parity 的 overhead**：`t4d_fixtures_parity.rs:1446–1462` 用固定 `467-252=215` / `445-243=202` 抵消切片外键；对仓内唯一两个 count op（empty full=467、needed `age`=445）数值正确，且独立 `getFactorMapKeys` 探针证实切片内键集（含 full 274、htdp 256 等）与 JS 精确一致；**但该固定常数会掩盖/错算其它 neededKeys 的真实总数**（实测 JS 总键数：`[]`/age 445、htdp 447、holderRecent 446、tokenAgeSecSinceFirstBigBuy05 446），T4i 须改为真实 467/445/动态计数（见 N3）。
4. **`buildTriggerFactorMap` 23 键 subset**：`lifecycle.rs:394–439` 仅识别 `SUBSET_FAST_T4D_KEYS`（与 JS `_SUBSET_FAST_KEY_LIST ∩ T4D_KEYS` 精确 23 键一致）且无持仓时走“全量构建后筛选”，23 键值与 JS fast 子集逐键相同（探针 `trigFast23` 全等 + 单键/组合值对拍通过）。含非 T4d fast 键（如 `age`+`top2HolderCircPct`）时 JS 走 subset 只返回请求键，Rust 落慢路径返回全量对象的请求键值正确、键集不同——按 spec 属 T4i 完整清单后续（N4）。
5. **inflow arena/JsKey**：`_inflowEntities: IndexMap<JsKey, usize>` + `Vec<InflowEntity>`，镜像共享同一 idx；数字键 vs 字符串键、字符串 `blk` 与数字 `blk` 严格区分、快照重复展开、`patchTokenState` 无法还原共享（spec §3.5 已约定）均验证通过。
6. **roster 注入**：`RosterLoader` 目录/override/stub；9 文件 loader 与 `_parseFamousBehaviorSection` 的真实文件、ENOENT、schema、固定 corrupt payload 文案、幂等/失败重试、sybil main/manual 顺序、cheatCrew 两形状/空串、fresh 注入 `Number(w)||0` 全通过。DB loader（smart_bot/sniper）按 spec Q12 在 crate 仅提供 `paginate_wallet_rows`/缺 client 文案契约（无 async 重试/查询；引擎层承接，见 N5）。
7. **T4c `flexFallSwingPct`**：`config.rs:218–229` 在构造期按 JS 严格 `typeof number && finite && >0` 落默认 8，数值 12 保留；独立探针 `qa-t4d-params` 的 10% 回弹数据验证 string `"12"` → `{fallLegSecFlex:0, fallLegDepthPctFlex:null}`、numeric `12` → `{10,45}`，与 JS 一致。
8. **TimeMs=f64 / 整数形状**：T4d 时间字段/事件/now 全为 f64；`encode_number` 对整值 f64 仍输出 JSON 整数（`jsnum/fixture.rs:44–64`），T4a/T4b/T4c 既有整数状态快照字节/测试回归全过；grep `as i64` 仅出现在计数、块号、索引、lazy i64 字段，无时间截断。小数毫秒探针与既有 timems 夹具全部通过。
9. **静态红线**：生产源码无 unwrap/expect/panic/unreachable/SystemTime/Date.now/.round()；无 unsafe；无 fixture 常量硬编码；依赖仅 4 个。

---

## 4. 非阻塞遗留 / 勘误（N 系列）

| # | 项 | 证据 / 影响 | 建议 |
|---|---|---|---|
| N1 | **spec 298 键算术错误** | 实现/测试/夹具均为 **275**（T4a 38+T4b 82+T4c 80〔含 GRADUAL 23〕+T4d 75）；spec §1.1/§10.5 仍写 «+ 渐进 23 = 298»，T4c spec 自己已写「三片并集 200（T4c 新增 57，23 渐进已在探针内）」；JS 490=T4a38+T4b82+T4c80+T4d75+T4e81+T4f36+T4g31+T4h67 | 更新 T4d spec/ledger 验收数为 275 并记录勘误 |
| N2 | **spec §2.5 direct≡defer 例外表不完整** | 独立可靠流探针：`bigBuyersHeldDust` direct=1 / defer=0（75 键唯一差）。原因：direct 钱包段先于 `priceReliable` 冻结 `_holderDustTokens`（T4a），defer 钱包段在价格段之后；Rust 两条路径均忠实匹配 JS 各自值（探针双路径分别对拍通过） | spec §2.5 增加 dust 冻结时序类例外，避免后续断言「可靠行全键相等」误判 |
| N3 | **`countFactorKeys` 固定 overhead 仅覆盖 full/age** | `t4d_fixtures_parity.rs:1451–1457` 只按 `nk.is_none()` 加 215/202；JS 其它 neededKeys 总键数变化（htdp 447、holderRecent 446、tokenAgeSecSinceFirstBigBuy05 446）；当前无此 fixture，独立 keyset 探针已补切片内键集 | T4i 改为真实 full/needed 计数并用 keysets 探针回归 |
| N4 | **`buildTriggerFactorMap` 混合 key 键集差（T4i）** | `age`+T4d fast 键等组合 JS 走 subset 仅返回请求键，Rust 慢路径返回全量对象；请求键值一致 | 按 spec T4i 补全 `_SUBSET_FAST_KEY_LIST` 176 键与子集实现 |
| N5 | **DB loader 查询/重试在引擎层** | `rosters.rs` 只实现行数组→Set/分页纯函数与缺 client 文案，未实现 4 次尝试/2000*attempt 重试（spec Q12 允许 config/engine 层承接） | 确保 config/engine 侧任务承接契约 |
| N6 | **typed/非规范输入边界**（不影响生产与 fixtures） | 例如 `gmgnEntry*Wallets` 非 number 快照字段 Rust 走 ToNumber 而 JS 原样返回字符串；`sweep` bnb 值 NaN 的 `\|\|0` 差异；`_walletDump`/`_smartPosPeak` patch 传字符串/负零等；inflow 对象 key 非标量无法保 identity | 文档登记；按 spec canonical 输入验收 |
| N7 | **`_maxBuyBlockWallets` 写点性能/表示** | T4d 最小实现用 `Vec<(Value,Value)>` 存 `_blockBuyAgg` 每 tick 重建 `serde_json::Object`，T4e 改写时可一并换成强类型 `BlockBuyAgg`（工作区 T4e WIP 已开始改类型，但 `wallet.rs` 未同步） | B1 修复时统一；T4e 完成后移除 T4d 临时分支避免双写 |
| N8 | **工作区并行 T4e WIP** | 当前工作区 `encode.rs/state.rs/types.rs` 有未提交大改（与 `wallet.rs` 不匹配，无法就地编译 richer-fa） | 非 T4d 缺陷；提醒并行会话修绿后再提交；本次证据全部来自 `29cd1957` 快照 |
| N9 | **T4a/T4b/T4c 测试适配** | 29cd1957 把 T4a/T4b/T4c parity 的 `getFactorKeys` 严格等于 200/143 改为投影 T4a/T4b/T4c 并集（200/143），T4d 侧以严格 275 锁定；单元测试键数更新为 275 | 可接受回归适配；T4i 最终以 490 总门禁复核 |

---

## 5. 可复核记录（临时路径，未入库）

- 干净快照：`/tmp/qa-t4d`（`git archive 29cd1957 rust src config`）与 `/tmp/qa-t4d-full`（完整树）；独立 target `/tmp/qa-t4d-target`。
- 重算目录：`/tmp/qa-t4a-recomp`、`/tmp/qa-t4b-recomp`、`/tmp/qa-t4c-recomp`、`/tmp/qa-t4d-recomp`。
- 独立探针：`/tmp/qa-probe-runner.cjs`、`/tmp/qa-t4d-probes-gen{,2,3,4,5}.cjs`；探针夹具 `/tmp/qa-t4d-probes`（21 文件）、反例 `/tmp/qa-t4d-edge-probes`（2 文件）。
- 临时 Rust 测试副本：`/tmp/qa-t4d/rust/crates/richer-fa/tests/t4d_fixtures_parity.rs` 仅新增 `getFactorMapKeys` op（用于 keyset 探针；仓内文件未改）。
- 关键复跑命令：

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cd /tmp/qa-t4d
CARGO_TARGET_DIR=/tmp/qa-t4d-target cargo test --manifest-path rust/Cargo.toml -p richer-fa --offline -- --nocapture
CARGO_TARGET_DIR=/tmp/qa-t4d-target cargo test --manifest-path rust/Cargo.toml --workspace --offline
RICER_FA_T4D_FIXTURES=/tmp/qa-t4d-probes CARGO_TARGET_DIR=/tmp/qa-t4d-target \
  cargo test --manifest-path rust/Cargo.toml -p richer-fa --offline --test t4d_fixtures_parity t4d_all_fixtures_parity -- --nocapture
RICER_FA_T4D_FIXTURES=/tmp/qa-t4d-edge-probes CARGO_TARGET_DIR=/tmp/qa-t4d-target \
  cargo test --manifest-path rust/Cargo.toml -p richer-fa --offline --test t4d_fixtures_parity t4d_all_fixtures_parity -- --nocapture   # 预期 0/2（B1）
```

**初验最终结论（保留）：FAIL（M1-T4d 75 键与 fixtures 主体通过；1 项 blocking B1：29cd1957 越界实现的最小 `_blockBuy*` 写点 `else if` 并入旧 `_maxBuyBlockWallets` 句柄与 JS 引用别名语义不符，最小 5-op 反例 maxBlockBuyCircPct 49.5 vs 50.5；修正或交回 T4e 按 JS 语义重写后即可转 PASS）。**

---

## 6. 复验（HEAD `31823ebf`，T4e 代码 `8fc920fc`）

- 复验触发：初验报告的 blocking B1 位于 `29cd1957` 的临时最小 `_blockBuy*` 写点（`wallet.rs`）。T4e 实现（`8fc920fc`）已移除该旧写点，统一到 `block_tables.rs::apply_block_buy_tables`。本次基于 HEAD `31823ebf` 重跑初验的两个最小反例、独立探针及隔离快照 `richer-fa` 全切片测试（T4a/B/C/D/E）。
- 版本核对：`git diff 8fc920fc..31823ebf -- rust/crates/richer-fa rust/fixtures/fa/t4d scripts/rust-parity/record-fa-t4d-fixtures.cjs scripts/rust-parity/fa-t4d-fixture-harness.cjs` **为空**（代码/夹具/录制器同 `8fc920fc`）；`git diff 29cd1957..31823ebf --stat -- rust/fixtures/fa/t4d` 为空（T4d fixtures 未变）。
- 隔离说明：复验使用 `git archive 31823ebf` 干净快照 `/tmp/qa-t4d-v2` 与独立 `CARGO_TARGET_DIR=/tmp/qa-t4d-v2-target`。仓库代码/spec/fixtures 未修改，仅更新本报告，未 commit。

### 6.1 B1 修复源码核对

- `rust/crates/richer-fa/src/wallet.rs:643` 改为调用 `block_tables::apply_block_buy_tables(...)`；旧的 `apply_block_buy_write_points` 及 `else if state._max_block_buy_blk == Some(bn) { ... extend(...) }` 分支已移除。
- `rust/crates/richer-fa/src/types.rs` 的 `BlockBuyAgg { t: TimeMs, b: f64, bnb_b: f64, wallets: Rc<RefCell<IndexSet<String>>> }`：块表条目持有共享钱包集合；`rust/crates/richer-fa/src/block_tables.rs:219–265` 在 `cur_b > state._max_block_buy_tokens` 时仅做 `_max_block_buy_tokens = cur_b` / `_max_block_buy_blk = Some(bn)` / `_max_buy_block_wallets = Some(Rc::clone(&a.wallets))`（JS 引用别名语义），无任何 `else` 合并分支；同块继续买只更新 `agg.wallets`（共享同一 `Rc`），因此 `_maxBuyBlockWallets` 保持指向最新最大块的钱包集。B1 的根因（旧 `else if` 把同块新钱包并入已失效的旧块句柄）已消除。

### 6.2 最小反例复跑（原 5-op 与延迟旧块）

命令（在 `/tmp/qa-t4d-v2`）：

```bash
RICER_FA_T4D_FIXTURES=/tmp/qa-t4d-edge-probes CARGO_TARGET_DIR=/tmp/qa-t4d-v2-target \
  cargo test --manifest-path rust/Cargo.toml -p richer-fa --offline --test t4d_fixtures_parity t4d_all_fixtures_parity -- --nocapture
```

结果：**2/2 PASS**。
- `qa-t4d-edge-blockbuy-prune.json`（65 块后 prune、迟到旧块）：JS `maxBlockBuyCircPct=50`、`_maxBuyBlockWallets` len=1；Rust 一致（初验旧实现为 60 / len2）。
- `qa-t4d-edge-patched-maxset.json`（patch `_maxBlockBuyBlk=5`、`_maxBlockBuyTokens=100`、`_maxBuyBlockWallets=Set(["0xa"])` 后同块买 `0xb`）：JS `49.5`、集合 len=1；Rust 一致（初验旧实现为 50.5 / len2）。

### 6.3 隔离快照测试（`31823ebf`）

- `cargo test --manifest-path rust/Cargo.toml -p richer-fa --offline`：**105 passed / 0 failed / 0 ignored**，0 warning。分片：T4a fixtures 32/32 + units 23；T4b fixtures 20/20 + units 12；T4c fixtures 20/20 + units 29；T4d fixtures 22/22 + units 11；T4e fixtures 24/24 + units 20。
- T4d 回归：官方 T4d fixtures **22/22 PASS**（fixtures 字节未变、`t4d_fixtures_parity` 与 `t4d_units` 全绿；测试对 full-map 新接入 T4e 81 键的投影适配不改变 T4d 断言面）。
- `cargo test --manifest-path rust/Cargo.toml --workspace --offline`：**410 passed / 0 failed / 1 ignored**（唯一 ignored 仍为 richer-core `jsnum_fixtures_parity` 既有项）。
- 独立 Node 探针（原 21 个，自写 runner 不依赖研发 harness 执行器）：复验未见 T4d 语义回归。未改临时测试副本直接跑为 19/21，仅 `keysets`、`needed-edge` 因临时 `getFactorMapKeys` op 不在官方测试 harness 中而失败（非实现问题）；在 `/tmp/qa-t4d-v2` 的临时 `t4d_fixtures_parity.rs` 副本补该 op 并按 T4a–D 切片过滤后 **21/21 PASS**（T4e 给 full map 增加的 81 键已按切片隔离；仓库内测试未改）。

### 6.4 复验结论

- **B1 已修复**：原因子（`_maxBuyBlockWallets` 旧块句柄被 `else if` 合并）在 `8fc920fc`/`31823ebf` 统一写点中不存在；两个最小反例由初验 0/2 转为 2/2 PASS。
- **T4d 回归通过**：T4d fixtures 字节未变、22/22 通过，units 11 通过；T4a/B/C 及 T4e 测试均全绿；workspace 全绿。
- **范围说明**：`block_tables.rs`、T4e 81 键与其 fixtures 属 T4e 验证范围；本报告仅确认 T4d 所需的 B1 闭合与 T4d 回归。
- **最终结论：PASS（初验 B1 已由 T4e `8fc920fc` 统一块表写点修复；无新增 blocking；N1–N9 非阻塞项保留为文档/测试备注）。**
