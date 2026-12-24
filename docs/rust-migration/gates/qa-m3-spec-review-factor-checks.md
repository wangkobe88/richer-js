# QA 预审报告：M3 factor-checks（因子购买前检查门 / 因子应答器 / 门层决策核 / 模块注册表）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对 `git diff 093732b3..HEAD` 对 5 个目标 JS 文件为空（未变）
- 审阅期间工作区 HEAD：并行会话推进至 `d19f3741`（审阅开始 `c448cf07`；spec 未改动，sha256 见下）
- 审阅对象：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-analysis/factor-checks.md`（1307 行；sha256 `7899b9bd18b4e2b1e7f719751bb92a7076b0fd85272f786958d276531cb823aa`）
- 上游参照：`richer-core/fa-shared-constants.md`、`richer-core/fa-pure-monitors.md`、`richer-core/js-numeric.md`、`richer-analysis/{point-type-routing,cheat-analysis,tpa-sell-gate,buy-point-analysis}.md`、`design/crate-dependency-adjudication.md`、`pointtype-arm-matrix.json`、`ledger.json`、`active-surface.md`、现有 Rust `richer-strategy/src/strategy/module_registry.rs`
- 方法：逐节对照 JS 源码（`factor-pre-buy-check.js` / `factor-responders.js` / `gate-layer.js` / `module-registry.js` / `holder-concentration-factor.js` 及只读依赖 `CheatCheckService.js` / `BuyPointCheckService.js` / `tpa-gate.js` / `buy-point-result-mapper.js` / `act-judge.js` / `cheat-snapshot.js` / `AbstractTradingEngine.js`），独立运行零 DB/零网络 Node 探针，重放 129 个直接引用目标模块的 `_test_*.cjs` 单测；只创建本报告，不改 spec/JS/Rust/台账，不 commit（未 commit）。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `factor-checks.md` | **NEEDS-FIX** | FP183 的 119 门/120 臂码/117 显式激活/3 常规/152 分类映射、119 条判据/阈值/优先级/豁免/失败方向、`onlyHits` 序、`gateActivated`/`filterArmsByClass`/缝隙语义、`gate-layer` 15 导出函数主体、`factor-responders` 10 导出与 CF1/AF3/BPF3 输出、`module-registry` JS 行为、29 pointType policy 数据与 27 个基线红表均经独立实测一致；但存在 **10 项 blocking**：决策核 FA 投影的样例句错误、`_test_gate_layer` 穷举 fixture 规模/policy 数写错、`stripConfirmGateSkipArms` 与 `mm_early_confirm` policy 事实错误、两个非 dormant 门被误标 dormant、跨 spec 所有权与 `module-registry` 双实现/v1 fail-fast 未落定、`allow+cheat` 自相矛盾、门行模板/键数错误、非有限数输入/NaN/Infinity 类型与 fixture 编码缺口、fixture oracle/hash 序列化不可复现。 |

**实测要点**：`GATE_ARM_CODES` 119 门 / 120 唯一臂码、`ACTIVATION_ONLY_ARM_CODES` 117、`CONFIRM_GATE_SKIP_ARM_CODES` 12、常规臂 3、`CHEAT_CLASS_ARM_CODES` 0、`FACTOR_GATE_CATEGORIES` 9、`FACTOR_GATE_CATEGORY_BY_ID` 152（119 门 + 33 非门键）；`factor-pre-buy-check.js` 导出 357 项；`onlyHits` 117 项顺序与 spec §2.3 逐项相同；`buildFactorGates` 119 行序与 §2.4 表逐行一致；默认未裁剪 119 行 `value` 中恰 7 行为 number|null、label 119 唯一；29 pointType 的 `POINT_TYPES.policy` 与 matrix `polDiff=0`，policy 引用的门 id **109/119**、dormant 恰 10、matrix 8 个缺口名=3 个死名（`act_low`/`arb_bot_holdings`/`oversell_residual`）+5 个真实臂码（`fam_holding_thin`/`fam_holding_dumping`/`wash_wallet_cluster`/`split_buy_mid`/`gap_split_shape`）；重放 129 个引用测试 **102 绿 / 27 红**，红色清单与 §11.2 完全逐项一致；两个需确认测试（`_test_loop0237_base_arms` C1、`_test_high_hold_gate_arms` E7）已确认均为测试未跟随现行代码，而非现行判据 bug。

---

## 0. 实测记录（可复现）

### 0.1 基线与文件指纹

| 对象 | 实测 |
|---|---|
| `git diff 093732b3..HEAD -- <5 个目标 JS>` | 空（0 改动） |
| `factor-pre-buy-check.js` | 5802 行；sha256 `8616363d8a5483310c81b70e084ef0f8d0bfeb2ee078efb525782b48f1d42a39`（与 spec 头一致） |
| `factor-responders.js` | 167 行；sha256 `9038af5d690cd301ca99baf0d6cdb9266dd28fa56f00a4e042359221189e7549` |
| `gate-layer.js` | 514 行；sha256 `016740f13978073e530ac90ffde64b38652eb87afe3b0d2027ffffc45d3ff2ae` |
| `module-registry.js` | 133 行；sha256 `8d9a929a9b85006b0282de7d8ab5faeec57fe6a1294ac0d39bb1d019f3156060` |
| `holder-concentration-factor.js` | 120 行；sha256 `1a88f1d2882588f6576347f0b26948aaa2f1dfc6fe4f87afea2f359f0471a227` |
| spec | 1307 行；sha256 `7899b9bd18b4e2b1e7f719751bb92a7076b0fd85272f786958d276531cb823aa` |

### 0.2 单测重放（本地零 DB 零网络）

**全量 129 个引用测试**（`grep -l "factor-pre-buy-check\|factor-responders\|gate-layer\|module-registry\|holder-concentration-factor" test/_test_*.cjs` 得 129；逐个 `node test/<file>`）：

- 结果：**102 exit 0 / 27 exit 1**，与 spec §0.4「102 绿 / 27 红」一致；27 个红文件与 §11.2 表**逐项完全一致**：
  `_test_entry_premise`、`_test_factor_gate_categories`、`_test_high_hold_gap90_arm`、`_test_high_hold_gate_arms`、`_test_high_hold_launch_mcap_dump`、`_test_loop0237_base_arms`、`_test_loop0635_base_arms`、`_test_loop1355_base_arms`、`_test_market_newborn_hot_arm`、`_test_mm_big_block_buy_arm`、`_test_mm_burst_then_dry_arm`、`_test_mm_early_same_wallet_roundtrip_arm`、`_test_mm_exact_roundtrip_arm`、`_test_mm_famous_heavy_arm`、`_test_mm_first_block_pump_fade_arm`、`_test_mm_first_block_small_bundle_arm`、`_test_mm_holder_recent4_weak_arm`、`_test_mm_holder_stall_arm`、`_test_mm_low_block_liquidity_arm`、`_test_mm_machine_net_buy_heavy_arm`、`_test_mm_multi_wallet_bundle_arm`、`_test_mm_pull_speed_arms`、`_test_mm_tail_quiet_arm`、`_test_mm_thin_main_blocks_arm`、`_test_prior_buyers_gone_arm`、`_test_smart_unwound_release`、`_test_strategy_loop_case`。

**核心绿锚重放**：

| 测试 | 实测 |
|---|---|
| `_test_factor_prebuy_check.cjs` | 19 passed / 0 failed |
| `_test_gate_layer.cjs` | 120 通过 / 0 失败 |
| `_test_fp_arm_add_mix.cjs` | 59 通过 / 0 失败 |
| `_test_fp_arm_prune.cjs` | 162 断言全过 |
| `_test_factor_responders.cjs` | 136 通过 / 0 失败 |
| `_test_factor_gate_categories.cjs` | 124 通过 / 6 失败（A2 映射对象键序；C1/C2/C4 分块头门数；D1 两条旧阈值/快照夹具） |
| `_test_crash_form_gate.cjs` | 30 通过 / 0 失败 |
| `_test_holder_concentration_factor.cjs` | 24 passed / 0 failed |
| `_test_act_judge.cjs` | 32 通过 / 0 失败 |
| `_test_act_front_gate.cjs` | exit 0 |
| `_test_cheat_grade.cjs` | 142 断言全过 |
| `_test_cheat_gate_engine.cjs` | 181 通过 / 0 失败 |
| `_test_tpa_gate.cjs` | 29 通过 / 0 失败 |
| `_test_qhlt_filter_arms.cjs` | 18 passed / 0 failed |
| `_test_wp_combo_k_arms.cjs` / `_test_wp_k5_thresholds.cjs` | 全过 |

**两处需确认项独立复核**：

1. `_test_loop0237_base_arms` C1：测试源码 L79 断言常量 40，C1 夹具 L169 仍用 `sybilClusterHolderCircPct: 25` → 门行未激活；源码常量 `HIGH_HOLD_SYBIL_CLUSTER_OVERHANG_MIN_PCT = 40`，旧线 18.8 仅残留在注释。**现行真值=40，测试 C1 夹具陈旧，非判据 bug**。
2. `_test_high_hold_gate_arms` E7：传 `priceVsMean180Pct: 0` 期望放行；当前 `hhr_price_vs_mean180_low`（FP178，`<= 1.56`）先命中 → 拒 `hhr_price_vs_mean180_low`。**属 FP178 新臂的预期行为变化，测试未跟，非判据 bug**。

另：`_test_strategy_loop_case` 唯一失败为版本断言 `'0.2.24' !== '0.2.23'`（环境/文档陈旧）；`_test_smart_unwound_release` 仅 H1 FA 源码位置锁红；`_test_entry_premise` I1 为 `mm_early_confirm` policy 旧副本（新增/移除臂），均与 spec 归类一致。

### 0.3 独立 Node 探针（零 DB / 零网络）

| 探针主题 | 实测结果 | 对照 spec |
|---|---|---|
| 导出/常量 | FP 导出 **357**；`FP183`；`GATE_ARM_CODES` 119 键 / 120 唯一臂码；`ACTIVATION_ONLY_ARM_CODES` 117；`CONFIRM_GATE_SKIP_ARM_CODES` 12；常规 3（`fam_holding_thin/dumping`、`holder_trend_loss`）；`CHEAT_CLASS_ARM_CODES` 0；分类 9；映射 152（119 门 + 33 非门键） | §0.1/§1.1 一致 |
| 哈希（按推断序列化） | `registrySha=sha256(JSON.stringify(GATE_ARM_CODES))=0704d1c6…`；`activationOnlySha=sha256([...Set].join("\n"))=56ef1908…`；`rowIdsSha=sha256(ids.join("\n"))=a81c4e6c…`；`rowLabelsSha=sha256(ids.map(id+":"+label).join("\n"))=ede59383…`；`catsSha=sha256(JSON.stringify(CATEGORIES))=7ecaa898…`；`mapSha=sha256(JSON.stringify(BY_ID))=decdfb6b…`（全部与 spec 数值一致，但 spec **未写序列化算法**） | 数值一致；序列化口径缺失见 B10 |
| `onlyHits` 序 | 从源码解析 117 项、唯一；与 §2.3 逐项比对 `true` | 一致 |
| `buildFactorGates` 行序 | 源码 `g.push` 119 行；运行时默认 `gates.map(id)` 与 §2.4 表 119 行逐行一致；与 `GATE_ARM_CODES` 键序仅 6 处移位（`fam_holding`/`holder_trend_loss` 17/18；`crowd_buy_in` 23→24 等） | §2.4/§2.6 一致 |
| 默认 `evaluateFactorPreBuy(clean,{})` | 返回键序 `pass,reason,version,famous,arms,gates,rawHits,trace`；119 行；行键序 `category,id,label,value,line,hit,code,activated,blocked,source,group`；label 119 唯一；`value` 非字符串恰 7 行（列表中 7 个 id，clean 下为 null，传数值时为原 number）；`pass=true reason=null` | 一致 |
| 25 个直读 `parts.trendFactors` 行 | 由源码映射出 25 个 id，与 §2.4 L430 清单**完全一致** | 一致 |
| §2.7 边界表抽样（46 例：wash/split/gap/reheat/dev_unwound/dev_partial/pure_pair/low_block/huge_block/small_bundle/sybil_thin/fast_drawdown 等 + 5 臂 Infinity） | 46/46 与表期望一致；wash/gap/reheat/holder_trend_loss 在 `Infinity` 下 hit、split `Infinity` 不 hit；`launch_bundle_dom(domPct=Infinity)` 也 hit（无 finite 守卫） | 边界表一致；注记见 B9/§3 |
| `judgeFamousDanger` | thin hit `soldRatio=0.69,totalBuy=1.99`；follow 0.05 豁免/0.2 不豁免；dumping -15.01 hit/-15 不 hit；soldRatio 0.70 clear；`{}` → `no_famous`，`null` → `roster_missing`；`totalBuyBnb:null` 跳过 thin 走 dumping | §2.5.1 一致 |
| `priorBuyersStats` / `armPriorBuyersGone` | capped→reason；5 剩 0/1 命中（0%/20%）；4 剩 1（25%）不中；21 剩 5（23.81%）命中；卖单 tok=0→立即 `tok_missing`；cut 边界含 `dt===cut` | §2.5.2 一致（value 模板见 B7） |
| `lastMinBuyStatsAll` / `armDustPaddedCrowd` | 窗 `(tEnd-60,tEnd]`（40.5 界外/100.5 界内验证）；`0.049` 不算 tiny、`0.0029` 不算 dust；不检查 capped | §2.5.3 一致 |
| `holderShrinkStats` / `armHighHoldHolderShrink` | 6→1, delta -5, growth -83.33, peakDt 10 → hit；`capped`/`no_price`/`tok_missing` 路径 | §2.5.4 一致 |
| 保留判据（非门链） | `judgeMaliciousDump` `single_legs`/`single_whale_anchor`/ratio 0.5 不中/sec 10 不中/20B 豁免/贴锚豁免失效；`judgeCrashNumeric` 全分支；`judgeCrashForm` 全分支；`burstContextBackgroundCold(null)` 抛 TypeError | §2.5.5 一致 |
| 激活/优先级 | fam+holder 同中 → `reason=fam_holding_thin, arms=['holder_trend_loss','fam_holding_thin']`；allow 含两者 → `reason=holder_trend_loss`；allow=`['fam_holding_dumping']` 命中 thin → pass true 且门行 `hit=true,activated=true,blocked=false`；`armAllow:[]`/`armAdd:[]` 等价缺省 | §2.2/§2.3 一致 |
| `filterArmsByClass` + `armClass='cheat'` + `armAllow` | `armAllow=['holder_trend_loss'], armClass='cheat'` → 拒 `holder_trend_loss`（allow 分支优先）；`armAllow=['wash_wallet_cluster']` 同样保留 | 与 §2.2.2 一致；**§2.3 L302 文字自相矛盾，见 B8** |
| `gateActivated('fam_holding', null, null, ['fam_holding_dumping'])` | `true`（allow 分支任意码在 allow 即激活） | §2.2.3 缝隙一致 |
| gate-layer 导出 | 15 导出齐；`GATE_LAYER_VERSION='GL2'`；`resolveGateActivation({})` 键序 `fp,fpExempt,fpActiveArms,tpa,af,cheat,cheatRuleset,bp`；`gateUsage(null)={fp:true,tpa:false,af:true,cheat:true,bp:true}` | §4.1–§4.3 一致 |
| `decideGateLayer` 默认样例（policy={} + fp assessed pass + af mid + cheat healthy + bp neutral + prep ok） | pass true；primary null；rows 5（fam_holding, holder_trend_loss, af_act_level, cheat_factor, stuffing_gate）；statuses assessed/policy_pass/assessed/analyzed/assessed；writeBpRow true；**`faProjection={"blocked":0,"reason":null}`**（非 null） | **§4.6 L812 写 `faProjection null`，见 B1** |
| AF reject + fp assessed pass | primary `{gate:'af',code:'act_front_low'}`；**`faProjection={"blocked":0,"reason":null}`**；仅当 fp 未 assessed（policy skip 无臂、prep 失败、error）才 null | **§4.6 L816「无 FA 投影」不完整，见 B1** |
| prep 失败样例（`insufficient_history/ring_partial/12` + 缺省 policy + cheat healthy） | pass false；primary `bp_gate_insufficient_history`；rows `[af_act_level, cheat_factor, stuffing_gate]`；writeBpRow false；FP/AF/BP 段 insufficient_history，cheat analyzed | §4.6 L814 一致 |
| 全直通 policy | pass true；rows 0；五段 policy_pass；writeBpRow false；faProjection null | §4.6 L813 一致 |
| FP 先拒（armed wash） | primary `factor_gate_wash_wallet_cluster`；faProjection `{blocked:1,reason}`；TPA/AF/cheat/BP 均 not_reached；AF/cheat/BP 有 computed；TPA 无 computed | §4.6 L815 基本一致（TPA computed 措辞见 §3） |
| gate-layer 穷举对拍（`_test_gate_layer` C 段） | 实际 **POLICIES=37（29 注册表 + 8 自定义）**；总组合 **80,660**；输出行「C1 穷举对拍 80660 组（取数 5 态 × policy 37 种…）」 | **§4.8 L865/§10.6 L1084 写 38，见 B2** |
| `factor-responders` | 10 导出；`buildFactorObservation` 键序/空值；`judgeCheatFactor(null)` 输出 status/grade/reasons/levels(10)/buckets(10)/anchors(57)/model；`g23NoE`/`g23NoSlowGrind` 带 rawGrade/ruleset，`bogus`/缺省/`g23` 不带；`unhealthyGrades` 不在产物；`judgeActFrontFactorFull(null/{}` → 全 null 6 键，`{derived:{}}` → `act:null,sbw:'none',arm:'no_evidence',trace:{spanSec:null,tickCount:null}`；四键版无 arm/trace；`answerBuyPointQuestions` 恒 `{answers:{},model:'factor@BPF3',usage:null}` | §3.1–§3.6 一致 |
| `module-registry` JS 行为 | `MODULE_NAMES` frozen 5 项；`listModuleVersions()` 精确；v2 三键→CF1/AF3/BPF3，factorCheck v1→FP183、pointType v1→PT333；null/undefined→{}；[]/字符串/数字/未知模块/未知版本/factorCheck:v2 全部按 spec 文案 throw；`assertModuleKey` 校验通过/抛错文案一致 | §5.2/§5.3 行为一致；**§5.1 代码块形状错误见 B5** |
| 29 pointType policy | `POINT_TYPES` 29（11 active / 18 inactive）与 matrix `polDiff=0`；§8 表每行 activation/usage/激活门数与实测全一致（2/14/15/6/13/28/35/10/5/20/3/6/1 等）；policy 引用门 109/119；dormant 恰 10：`quiet_hold_mcap_low, quiet_hold_top2_concentrated, hhr_weak_rebound_low, mm_late_shape_broken, mm_pure_pair_share, mm_famous_heavy, high_hold_machine_net_buy, mm_early_micro_bundle_single, mm_early_first_block_share_high, high_hold_block_liquidity_heavy`；引用名 113=105 门+5 臂码+3 死名 | §0.2/§0.3/§8 一致（§2.4 两处 dormant 标注见 B4） |
| matrix 差异 | `gateArms.code` 119：含 gate id `fam_holding/wash_wallet/split_buy/gap_split`，缺臂码 `fam_holding_thin/dumping/wash_wallet_cluster/split_buy_mid/gap_split_shape`；`policyReferencedCount=113`；8 缺失名清单一致 | §0.2 一致 |
| `stripConfirmGateSkipArms` | `mm_early_confirm`: 35→**32**（仅移除 `mm_micro_bundle_streak,mm_uniform_buy_amount,mm_dev_partial_sell`）；不修改原对象；`market_maker_regular_pit`: 28→**17**（移除 11 码） | **§8 L1013 写 35→23、28→16，见 B3** |
| 坏输入 | `evaluateFactorPreBuy(null)` / `(undefined)` 抛 `TypeError: Cannot read properties of null (reading 'buyDerived')`；`opts=null` 抛 `Cannot read properties of null (reading 'enableFamous')`；`snapshot={}` 安全 | **§12.2 L1199「null/缺键均安全」需精确化，见 B9/§3** |
| 停用依赖隔离 | 四目标 JS 文件 `require` 仅 analysis 内模块或空；`Date.now` 仅出现在注释；无 narrative/Jev/DB/network/随机；`richer-analysis/Cargo.toml` 当前仅依赖 `richer-core`+serde/serde_json（无 richer-fa） | §9/§12 一致 |

### 0.4 119 门判据逐条核对结论

逐行核对 `factor-pre-buy-check.js` L3156–L5810 后：**119 门判据表达式、阈值、比较符、优先级、豁免分支、finite/typeof 守卫、缺失/非有限 fail-open 方向均与 §2.4/§2.5 一致，未发现判据公式误抄**；§2.7 表中 46 个代表边界全部命中/不中符合。发现的问题集中在规范表注记/键数（B4/B7）、模板（B7）、文字矛盾（B8）与契约/所有权/fixture 层（B1–B3、B5–B6、B9–B10）。

---

## 1. 已核对一致（无需修改）

1. **注册表与计数**：§0.1/§0.2/§0.3 的 FP183、119 门/120 臂码/117 显式激活/3 常规/0 作弊类/12 confirm-skip/9 类/152 键映射；`onlyHits` 117 顺序；`gate_row_order` 119 行序与 6 处移位；25 个直读行；7 个 number|null `value` 行；label 唯一；matrix 119 误口径与 8 名字溯源；29 policy 0 差异；109/119 引用；10 dormant；3 死名合法惰性——全部实测一致。
2. **判据表**：§2.4 表 119 行判据/阈值/类/组/臂码映射与源码一致；§2.2.1–§2.5 的 `filterArmsByClass`/`gateActivated`/`finalizeGateRows`/`evaluateFactorPreBuy` 算法、allow 分支/空数组真值/allow 优先 add、famousReason 优先、cheat 类过滤、SKIP_ARM Proxy、prune 过滤、rawHits 去重序均一致；`gateActivated` allow 多码门缝隙（`fam_holding` 行 `activated=true, blocked=false`）实测复现。
3. **特殊臂函数**：`judgeFamousDanger`（thin/follow/dumping 全边界与 branch/trace）、`priorBuyersStats`（cut 边界、dust、tok_missing、原样钱包键、舍入比较）、`lastMinBuyStatsAll`（窗界/含尘/占比舍入）、`armDustPaddedCrowd`（互补）、`holderShrinkStats`（峰秒/增量计数/缺证据）、保留三判据（`judgeMaliciousDump`/`judgeCrashNumeric`/`judgeCrashForm`）与 `burstContextBackgroundCold` 均与 spec §2.5 一致（`priorBuyersStats` 门行模板数值见 B7）。
4. **`gate-layer.js` 主体**：15 导出清单、`resolveGateActivation`/`gateUsage`/`cheatGateInfo`/`compactCheatComputed` 规则、`fpEffectivePass`/`gateLayerBpPlan`、`decideGateLayer` 全分支、`buildGateLayerRows` 行序与行形状、`buildGateLayerSection` 键序、`summarizeGateLayer`、`stuffingEqWallets`、`t189SbwBurst`/`skipCheat`/`writeBpRow` 均与源码一致；`_test_gate_layer.cjs` 的 4 policy A 段不变量、C 段 `legacyDecide` 对拍、D 段引擎编排锁均可复现（样本/规模口径问题见 B1/B2）。
5. **`factor-responders.js`**：10 导出、CF1/AF3/BPF3 版本与 `factorModel`、`buildFactorObservation` 键序与 `?? null`/activity falsy、`judgeCheatFactor` 全字段与 ruleset 分支、`judgeActFrontFactorFull/4 键` 输入形状与 `{derived:{}}` nuance、`answerBuyPointQuestions` 恒空答案、依赖仅 `cheat-result-mapper`/`cheat-grade`/lazy `act-judge` 全部一致；`actFrontRoute` 与 `judgeStallBurstWave` 接口/常量与当前 `act-judge.js` 一致。
6. **`module-registry.js` JS 行为与错误文案**：全部合法/非法形状、版本列表、v2→CF1/AF3/BPF3、factorCheck/pointType v1、`isFactorGeneration` 一致（Rust 侧归属与 v1 策略见 B5）。
7. **29 pointType 表格与测试清单**：§8 逐类型 activation/usage/激活门数、engine FP opts 映射（`armClass`/`armExempt`/`armAllow`/`armAdd`/`prune`）与真实 `AbstractTradingEngine._gateLayerEvaluate` L2150–L2165 一致；§8 表逐一与矩阵/注册表核对 0 差（除 B3 的 `strip` 数值与 L998/L1013 文本）。
8. **测试锚/基线红**：129 引用测试实测 102/27 与红色清单、核心绿计数均一致；两处需确认项（loop0237 C1 25 vs 40；high_hold_gate_arms E7 FP178 新臂）实测确认为测试陈旧而非判据 bug；§11.2 对 `_test_smart_unwound_release`/`_test_strategy_loop_case` 的非本模块归类正确；`_test_factor_gate_categories` A2 仅对象键序差异、C1/C2/C4 计数/旧 `tradedBlkCount>=8` 阈值夹具、D1 两夹具陈旧均实测一致。
9. **停用依赖隔离与单源约束**：FP/responders/gate-layer/module-registry 无 narrative/Jev/DB/network/系统时钟；`holder-concentration-factor.js` 确实仅 FA 观察键 `bpHolderConcentration`，spec §6 正确要求不重写、由 core/richer-fa 单源提供；`richer-analysis` 不得依赖 `richer-fa` 与 adjudication 一致。
10. **`holder-concentration-factor.js` §6 数值摘要**：三线 45/55/70、分层 10/6/5、一人控盘、簇 50、weak 15/35、价格豁免 ≤10 与源码一致。

---

## 2. Blocking 缺口（须修正后再派 rust-dev / 录制 fixture）

### B1. 决策核 FA 投影样例句错误：assessed pass 也会投影 `{blocked:0, reason:null}`（§4.6 L812/L816）

**位置**：spec L812「…writeBpRow true, faProjection null（fp skip? … 本例传了 assessed fp）」；L816「AF reject_low：…无 FA 投影」。

**JS 事实**（`gate-layer.js` L207–L214；Node 探针）：
- FP `assessed` 分支无条件执行 `faProjection = { blocked: p ? 0 : 1, reason: factorCheck.reason }`；只有 `activation.fp==='skip' && !fpArmed` 的 `policy_pass`、`!prepOk` 的 `prepFailSection`、非 assessed/error/null 才保持 `faProjection:null`。
- 实测：缺省 `policy={}` + `fp` assessed pass + af mid/cheat healthy/bp neutral → `pass:true`、`primary:null`、`faProjection={"blocked":0,"reason":null}`（**不是 null**）。
- 实测：缺省 policy + `fp` assessed pass + AF `reject_low` → `primary:{gate:'af',code:'act_front_low'}`、`pass:false`、`faProjection={"blocked":0,"reason":null}`；只有 FP skip 未 armed（`policy={factorCheckArms:'skip'}`，`fp=null`）时 AF 拒才 `faProjection:null`。
- spec 自身 §4.8 L862 正确写了「pass 也投影 blocked:0」，与样例句矛盾。

**正确期望**：删除 L812 的 `faProjection null` 与 L816 的笼统「无 FA 投影」，改为「FA 投影只由 FP assessed 分支写：pass→`{blocked:0,reason:null}`，拒→`{blocked:1,reason}`；FP 未 assessed（skip 非 armed / prep 失败 / error/缺省）为 null」；`gl_decide_matrix`/样例 fixture 必须锁 pass 投影 `{blocked:0,reason:null}`。

### B2. `_test_gate_layer` C 段穷举规模/policy 清单与 fixture 要求不一致（§4.8 L865；§10.6 L1083–L1084）

**位置**：spec L865「5 取数态 × 38 policy（29 注册表 policy + 9 自定义：空/FP直通/FP作弊类/AF直通/作弊门跳过/BP直通/全直通/FP直通+BP全门） × … >30000 组」；§10.6 L1083（29+9 列出 9 名含「自定义 tpa active」）；§10.6 L1084「复刻 C 段穷举（…上列 38 policy…）」。

**JS 事实**（`test/_test_gate_layer.cjs` L444–L458；`node test/_test_gate_layer.cjs` 输出）：
- `POLICIES.length = 37`：29 注册表 policy + **8** 自定义（空/FP直通/FP作弊类/AF直通/作弊门跳过/BP直通/全直通/FP直通+BP全门），**无 `tpa active`**；L865 说「9 自定义」却只列 8 个名字。
- 实际组合数 **80,660**（输出：「C1 穷举对拍 80660 组（取数 5 态 × policy 37 种 × FP/AF/作弊/BP 各态）」），非 38 policy 的隐含 82,820。
- 另：测试的 `fpOptsOf`（L385–L391）对所有带 `factorCheckArmActivate` 的 policy 都传 `armAllow`，**不区分 `fp==='skip'`**；而引擎 `_gateLayerEvaluate`（L2158–L2162）在非 skip 类型传 `armAdd`（§8 L970–L973 正确）。若 fixture 声称「复刻引擎 opts」，不能直接照抄测试 `fpStatesOf` 的输入构造；需明确区分「C 段原样转录（37 policy，输入为测试所造 fp 状态）」与「引擎 opts 语义（armAllow vs armAdd）」。
- 若按 §10.6 新增「自定义 tpa active」变 38 policy，必须补 TPA 输入态（hit/insufficient_data/fail/error/skip）与对应期望；现 C 段 `decideGateLayer` 不传 tpa，`tpa active` 只会走 error/no_result fail-open，无法覆盖 TPA 拒。

**正确期望**：统一写「C 段真实 = 29+8=37 policy / 80,660 组」；若 fixture 要扩到 38（含 tpa active）须单列 policy 与 tpa 状态维，并写明 80,660 或新组合数及压缩投影/hash；`gl_decide_matrix` 与 `gl_policy_resolution` 分别明确用途；fixture 录制器必须逐 field 由真实 JS `decideGateLayer` 输出录制。另建议明确 80,660 组 fixture 的存储形态（只存 `{policy,fpStatus,afPath,cheatGrade,bpStatus,prepStatus}` → `{pass,primaryCode,faProjection,writeBpRow,t189SbwBurst,statuses}` + 期望 hash，代表性全量 sections 另录），避免巨型 JSON 与 compare 性能问题。

### B3. `stripConfirmGateSkipArms` 预期数与 `mm_early_confirm` policy 描述错误（§8 L998、L1013）

**位置**：spec L1013「对 #20 mm_early_confirm policy：断言输出 policy 去掉 12 码后保留其余 23 码……；普通做市币 policy 剥离后 28→16……」；L998「mm_early_confirm … 35 activate（confirm_age_stale + 9 做市门 + …；**不含** CONFIRM_GATE_SKIP 12 码）」。

**JS 事实**（`factor-pre-buy-check.js` L3383/L3390–L3394；Node 探针读取 `point-type-router.POINT_TYPES`）：
- `mm_early_confirm.policy.factorCheckArmActivate` 共 35 项；与 12 个 skip 码的交集**仅 3 项**：`mm_micro_bundle_streak, mm_uniform_buy_amount, mm_dev_partial_sell`。`stripConfirmGateSkipArms` 输出 **35→32**（移除上述 3 码），原对象未改。
- `market_maker_regular_pit.policy.factorCheckArmActivate` 共 28 项；与 skip 码交集 11 项（`mm_multi_wallet_bundle, mm_exact_roundtrip, mm_big_block_buy, mm_first_block_pump_fade, mm_tail_quiet, mm_low_block_liquidity, mm_micro_bundle_streak, mm_uniform_buy_amount, mm_dev_partial_sell, mm_holder_recent4_weak, mm_machine_net_buy_heavy`）；剥离后 **28→17**（非 16）。
- mm_early_confirm 的 35 项中「做市门」实际为 **8** 项（`mm_heavy_sell_pressure, mm_notorious_holder, mm_giant_buy_block, mm_double_giant_block, mm_big_buyer_dumping, mm_fast_block_pull, mm_burst_then_dry, mm_holder_stall`），无 `mm_pulse_leg`；不能说「不含 12 码」——它明确含 3 个（确认帧补门时才被 strip）。表中括号列出的其余项合并计数也与 35 不够/不符（按「9 做市门」口径会数到 36）。
- 注：spec 末句「Node 实测按 JS 运行结果录制 fixture，不手推」方向正确，但前置断言数字错误会被 fixture 复核当 oracle。

**正确期望**：改为 35→32（移除 3 码清单）；普通做市币 28→17（移除 11 码清单）；`mm_early_confirm` 描述改为 8 做市门且明确含 3 个 CONFIRM_GATE_SKIP 码（在确认帧补门被 strip），或直接以 `POINT_TYPES` 实值引述；fixture 记录 `stripConfirmGateSkipArms` 前后数组逐项。

### B4. 两个非 dormant 门被误标 `(dormant)`（§2.4 L390 / L413）

**位置**：spec L390 `mm_machine_net_buy_heavy …（dormant）`；L413 `high_hold_burst_wave_sell_heavy …（dormant）`。

**JS 事实**（Node 对所有 29 policy 计算 `gateActivated(engine opts)` 并集）：
- `market_maker_regular_pit.policy.factorCheckArmActivate` 含 `mm_machine_net_buy_heavy`（28 项之一）→ `gateActivated` 为 true，是普通做市币现行激活门；§8 第 13 行也把其列入 28 激活门。
- `high_hold_retail.policy.factorCheckArmActivate` 含 `high_hold_burst_wave_sell_heavy`（20 项之一）→ 现行激活；§8 第 25 行列入 20 激活门。
- §0.3 正确列出的 dormant 10 门不含这两者（且含 `mm_pure_pair_share`，该行反未标 dormant，仅注记问题）。

**正确期望**：删除 L390/L413 的 `(dormant)` 标注；保留 §0.3 的 10 门 dormant 清单（如需表格逐行标注 dormant，仅标这 10 个）。

### B5. 跨 spec 所有权 + `module-registry` 双实现 + v1 fail-fast 冲突 + §5.1 代码块形状错误

**位置**：spec §5 L869–L916（含 L877–L895 REGISTRY 代码块、L909–L916 v1 fail-fast）、§13 Q4 L1218 / Q9 L1223、§12.1 L1188、§1.4 L97；对撞：`point-type-routing.md` L5/L22/L81（`module-registry.js` 已由 M1-T2 落 `richer-strategy`）、现有 `rust/crates/richer-strategy/src/strategy/module_registry.rs`、`rust/crates/richer-strategy/tests/strategy_engine_spec.rs` L1737/L2126（`cheatCheck:'v1'` 合法并可解析）、`point-type-routing.md` L22（`POINT_TYPE_VERSION` 在 `richer-strategy::constants`）、`design/crate-dependency-adjudication.md` L154（`richer-strategy` 不依赖 `richer-analysis`）。

**问题**：
1. **代码块形状错**：spec L878 等写 `v1: resolve => require(...).FACTOR_PREBUY_VERSION`（函数），实际 `module-registry.js` L25–L65 是 `v1: { resolve: () => ... }`；spec 下文又写 `REGISTRY[name][key].resolve()`。按 spec 照写会与 JS 不符。
2. **双实现/所有权未定**：factor-checks §5 把 `module-registry.js` 当目标文件并在 §12 要求 `module_registry.rs` 依赖 `factor_checks`/`factor_responders`/point-type-router 版本；但 point-type-routing spec 与现有 Rust 已有 `richer-strategy` 实现（`MODULE_NAMES`、`resolve_modules`、`list_module_versions`、test 已绿）。Q9 仍为 OPEN-QUESTION，Lead 给 QA 的先行裁定也未指定 module-registry 归属；`richer-strategy` 不能反向依赖 `richer-analysis`，若版本常量留在 analysis 会无法单源，除非下沉 `richer-core` 或改归属。
3. **v1 fail-fast 与既有 Rust 冲突**：spec §5.3 L914 要求 `cheatCheck|actFrontGate|buyPointCheck` 的 `'v1'` fail-fast 拒绝；现有 `module_registry.rs` L77–L85 仍把 v1 解析为 `CHEAT_QUESTIONS_VERSION`（D3.81）/`ACT_FRONT_QUESTIONS_VERSION`/`BUY_POINT_QUESTIONS_VERSION`，且 `strategy_engine_spec.rs` 有 `modules:{"cheatCheck":"v1","pointType":"v1"}` 合法用例。Q4 L1218 仍未裁定；若按 §5.3 实现将破坏现有 T2 测试，若不按 §5.3 则 spec 与实现不一致。
4. 现有 Rust `resolve_modules` 为同步 + `ModuleVersionProvider` 注入；spec §5.2 写 async（因 JS v1 ESM）。Rust 应明确保持同步签名并沿用 provider/常量机制，或由 Lead 指定新接口。

**正确期望**：由 Lead 在 Gate 前裁定并签字单一归属（建议 `module_registry.rs` 留 `richer-strategy`，factor-checks 只引用其导出/不改写；或将 `FACTOR_PREBUY_VERSION/CHEAT_FACTOR_VERSION/AF3/BPF3` 常量统一下沉 `richer-core` 供两 crate 共用）；明确 v1 行为（保留解析 vs fail-fast）并同步 Q4/Q9、§5.1 代码块形状、§12.1 依赖图、既有 `strategy_engine_spec` 用例；否则本 spec 无法无损实现且会产生双份注册表。

### B6. Lead 裁定的跨 spec 边界未落地：act-judge / stall-restart / factor-responders / gate-layer 与兄弟 spec 重叠

**位置**：spec L691–L698（§3.5 复述 judgeStallBurstWave/judgeActLevel 判据与常量和 actFrontRoute）、L1224 Q10「act-judge.js 归属…请确认是否已有其他 M3 spec 覆盖（若无，须补 act-judge.md）」、§12.1 L1186–L1188（factor_responders 依赖与 gate_layer tpa 注入 open）；对撞：
- `cheat-analysis.md` L22–L27（`act-judge.js` 全量迁 `cheat::act_judge`、`stall-restart.js` 全量迁 `cheat::stall_restart`、`factor-responders.js` cheat/AF 部分迁 `cheat::responders`、`gate-layer.js` cheat 部分写「`richer-strategy::gate_layer`…本文只锁接口」）、§8.2/8.3 已给出完整 act-judge/stall-restart 判据；
- `tpa-sell-gate.md` item 9 也声明「本文件完整展开（权威）：stall-restart.js」；
- `buy-point-analysis.md` L18–L20/L100 声明 `factor-responders.js` 归 `analysis.factor-gates`、`gate-layer.js` 归 `analysis.factor-gates`、`factor-pre-buy-check.js` 归 `analysis.factor-gates`；
- Lead 先行裁定：`factor-checks` 负责 gate/FP/gate-layer 纯核；`act-judge`/`stall-restart` 引用 `cheat-analysis`，避免双份定义。

**问题**：
1. spec Q10 仍把 act-judge 视为可能无人覆盖的 OPEN-QUESTION，且 §3.5 实际复述了 `judgeStallBurstWave` 全条件与 `judgeActLevel` 返回契约，形成第二份定义；未写「权威=cheat-analysis.md §8.2/8.3」。
2. `stall-restart.js` 在 `cheat-analysis`（§8.3）与 `tpa-sell-gate`（item 9）两处都被声明权威，Lead 裁定引用 cheat-analysis，但 factor-checks 与 tpa-sell-gate 未同步。
3. `factor-responders.js` 在 `cheat-analysis`（cheat/AF 部分）、`buy-point-analysis`（BP 部分）、`factor-checks`（全 10 导出）三处被认领；`gate-layer` 在 `cheat-analysis` L27 被指到 `richer-strategy::gate_layer`，而 Lead 裁定归 factor-checks 纯核；不统一将出现 double impl（或跨 crate 依赖环）。
4. `gate-layer` 依赖 `tpa-gate.buildTpaGateRow`（§4.7 又复述其字段/文案），§12.1 L1187 仍把「trait/闭包注入或同 crate 直接调用」留作 OPEN；需明确 tpa-sell-gate 提供该函数，factor-checks 只调用，不复制判据/行模板。

**正确期望**：本 spec 明确写出单一归属表并关闭 Q10：`act-judge`/`stall-restart`/`act-stage` 的判据与常量以 `cheat-analysis.md` §8 为唯一权威，本 spec §3.5 仅保留消费者所需接口/路由与 `judgeStallBurstWave` 的返回类型契约（删除重复阈值清单或逐条改为引用）；`factor-responders` 10 导出归 factor-checks（或 Lead 明确拆分 cheat::responders 与 factor_checks::responders 并取消另一份）；`gate-layer` 纯核归 factor-checks，cheat-analysis 与 buy-point-analysis 只引用；`buildTpaGateRow` 归 tpa-sell-gate，在 spec 中给出固定调用签名/注入方式（无需等 Lead 再问）；同时由 Lead 通知 tpa-sell-gate/cheat-analysis 修订重复条款。

### B7. 门行模板/键数错误（§2.5.2 L463；§2.4 L348）

**位置 1**：spec L463：`买点前像样买家${decent}个 仍持有${held}个（${holdPct.toFixed(1)}%）…`。
**JS 事实**（`factor-pre-buy-check.js` L3928；Node 探针）：
- 模板实际为 `d(pg.holdPct != null ? Number(pg.holdPct.toFixed(1)) : null, '%')`；先 `toFixed(1)` 再 `Number()` 回数值再模板插值，尾零被去掉：`holdPct=20` 输出 **`（20%）`**（探针实测 `买点前像样买家5个 仍持有1个（20%）｜买过5个钱包 买0.2B 卖0.16B`），不是 `（20.0%）`；`23.81` 才输出 `（23.8%）`。
- 缺失分支实际 `${pg && pg.reason ? pg.reason : '未评估'}`（与 spec `${reason||'未评估'}` 在 `reason=''` 时不同：JS 对 `''` 输出 `未评估`）。
**正确期望**：改为 `Number(holdPct.toFixed(1))` 渲染（或引用 jsnum `to_fixed_to_f64`→`number_to_string` + `%`）；补 20/25/100/23.81 边界 fixture；缺失分支按 `pg && pg.reason ? ... : '未评估'`。

**位置 2**：spec L348 `mm_pure_pair_share` 的 **typical_mm：6 键全 finite**。
**JS 事实**（`isMmPurePairExempt` L1189–L1202）：仅 5 个数值键 `blockGapLe1Pct16, maxBlockBuyBnb, blockLiquidityCv, blockLiquidityMedBnb, bigBuyersCount`（`_mmOkNum` 5 次）；`bundle2WalletBnbSharePct` 是外层 arm 门槛不在 exempt 内。**正确期望**：改为「**5 键全 finite**」；solo_sell 4 键正确。

### B8. §2.3 L302 `allow + armClass='cheat'` 文字自相矛盾

**位置**：spec L302「…allow 在 cheat 下也不保留非常规码（allow 分支不检查 cheat 集；但 engine 不会同时传…）… `armAllow` 与 `armClass='cheat'` 直调时 allow 分支优先、仍保留任意 allow 码（Open-Question 边界，保留 JS）」。

**JS 事实**（`filterArmsByClass` L5194–L5202 先判 `if (allow)` 返回；Node 探针）：
- `evaluateFactorPreBuy(clean, {armClass:'cheat', armAllow:['holder_trend_loss'], trendFactors:{holderTrendSlope:-1,holderTrendGrowthRatio:-30}})` → `pass:false, reason:'holder_trend_loss', arms:['holder_trend_loss']`（常规码在 cheat 下经 allow **保留**）。
- `armClass:'cheat', armAllow:['wash_wallet_cluster']` 命中时同样拒 `wash_wallet_cluster`。
- 仅当 `allow` 为空/缺省时，cheat 分支才按 `CHEAT_CLASS_ARM_CODES ∪ (ACTIVATION_ONLY ∩ add)` 过滤（现 cheat 集为空，故仅 add 的显式臂存活）。

**正确期望**：删除「allow 在 cheat 下也不保留非常规码」句；写成「allow 分支优先于 armClass 检查，差集 `ex` 后保留任意 allow 码；cheat 类过滤只在无 allow 时生效，在此路径仅 `CHEAT_CLASS_ARM_CODES`（空）∪ add 内显式臂存活；engine 的 cheatOnly 模式传 armAdd 不传 armAllow」。

### B9. 非有限数/NaN/Infinity 的类型与 fixture 编码缺口 + 「5 个旧臂」计数 + 坏输入 throw 事实

**位置**：§2.1.2 L173（「5 个旧式臂例外」）、§2.4 L340 row 31（`launch_bundle_dom` 无 finite）、§12.2 L1193（`FactorMap = &serde_json::Map<String, serde_json::Value>`）、L1199（「null/缺键均安全」）、§10.3/§10.9/§14 L1236（要求 `±inf/NaN/字符串` 用例与 `d()` NaN/Infinity 渲染）。

**事实**：
1. §2.1.2/Q7 要求逐位复刻 legacy 臂在 `Infinity` 输入下命中（`wash/gap/late_reheat/holder_trend_loss` 已实测；`split` Infinity 由于 `>=0.3 && <1` 不中）；但源码中**无 `Number.isFinite` 守卫**的臂除 5 个旧臂外，还有 `armLaunchBundleDom`（`typeof domPct==='number'` 即可，探针 `domPct=Infinity` → hit true，`value:"捆绑块占开盘买入Infinity%"`）。spec row 31 自己写了「无 finite」，但 §2.1.2/§14 的「5 个」列表不完整，Rust 实现者若按总则加 finite 会与 JS 分叉。
2. `serde_json::Value` 无法表示 `NaN`/`±Infinity`/`-0`（JSON 数字语法不允许），`as_f64()` 也无法覆盖 JS `Number()` 强转（字符串、null→0、undefined→NaN）；而本 spec 明确要求测试非有限数输入、`d()` 的 `NaN`/`Infinity` 渲染和快照统计的 `Number(t.bnb/t.tok)` 强转。按 L1193 的 `serde_json::Map<String, Value>` + 现有 JSON fixture 机制，**既无法表达输入也无法锁 Infinity 命中**。
3. §10.3/§10.9 未定义非有限数/-0 的 fixture 编码（T4a/T4b 有 `$jsNumber` 等 tag 先例）；recorder/compare 也需知道如何表示 `NaN`/`Inf`/`-0`/`undefined` 与 key-missing。
4. L1199「`evaluateFactorPreBuy` 理论上不抛…探针显示 null/缺键均安全」与实测不符：`evaluateFactorPreBuy(null)` / `(undefined)` 在 `judgeFamousDanger` 读 `snapshot.buyDerived` 时抛 TypeError；`opts=null` 在 `opts.enableFamous` 抛 TypeError；只有 `snapshot={}`、缺字段、trendFactors 缺键安全。服务层 catch 后 fail-open，但纯函数直调契约必须写准（Rust 若需同 JS 行为应明确返回错误/panic 策略，不能声称永不抛）。

**正确期望**：
- 扩展无 finite 守卫清单为 6 个（5+`launch_bundle_dom`，或明确「§2.1.2 主表 5 个 + snapshot 臂 `launch_bundle_dom`」）；
- §12.2 改用 `richer_core::jsnum::JsValue`（其 `Number(f64)` 原生支持 NaN/±Inf）或自定义 `FactorValue { Missing, Null, Bool, Num(f64), Str, ... }`，并规定 `serde_json::Value` 与 `JsValue` 的互转/tag 编码；
- 在 §10.3/§10.9 定义非有限/-0/undefined 的 JSON tag（复用现有 T4 harness 编码规范，含 compare 语义：NaN 逐位/Inf 符号/-0 与 0）；
- 修正 L1199 为「snapshot/opts 缺失或 null 抛 TypeError（service 层 catch→fail-open）；`snapshot={}` 与缺键安全；`trendFactors` 非对象安全」。

### B10. fixture oracle / hash 序列化 / 多码门映射未定义（§10.1 L1040–L1042；§10.6 L1086；§10.3 L1057；§10.4）

**位置**：§10.1 L1040–L1042 六个 hash；§10.6 L1086 `compactCheatComputed` 逐例；§10.3 L1057 `armAllow:[code]` 记录「该臂行」；§10.4/§14 prune 对拍。

**问题与实测**：
1. **hash 序列化未定义**：spec 给出 6 个 64 位 sha 但没有说明输入字节。经实测反推，只有以下序列化能复现全部数值（全部已验证匹配）：`sha256(JSON.stringify(GATE_ARM_CODES))`、`sha256([...ACTIVATION_ONLY_ARM_CODES].join("\n"))`、`sha256(gates.map(g=>g.id).join("\n"))`、`sha256(gates.map(g=>g.id+":"+g.label).join("\n"))`、`sha256(JSON.stringify(FACTOR_GATE_CATEGORIES))`、`sha256(JSON.stringify(FACTOR_GATE_CATEGORY_BY_ID))`。不写清则 fixture 作者无法生成/校验「哈希一致」验收项。
2. **`compactCheatComputed` 无可调 oracle**：`gate-layer.js` 只导出 15 项，`compactCheatComputed` 是内部函数；§10.6 要求逐例录制其去空规则，但 JS 侧不能直接调用（与 T4b R2 同类问题）。正确做法：写清通过导出的 `decideGateLayer` 的 `sections.cheatCheck.computed`（FP/AF 拒时 not_reached、AF 让位 skipped_by_act_front、Usage/cheat 缺失时的 computed）或由 `cheatCheck` 路径间接驱动记录；不要要求私有导出或 JS 手写复刻。
3. **多码门 armAllow 行查找**：§10.3 用 `armAllow:[code]` 后断言「该臂行 gates[id===code]」；对 5 个臂码与门 id 不同（`wash_wallet_cluster→wash_wallet`、`split_buy_mid→split_buy`、`gap_split_shape→gap_split`、`fam_holding_thin/dumping→fam_holding`），`gates.find(g=>g.id===code)` 为 undefined；须规定经 `GATE_ARM_CODES` 反查门行或输出 `code` 字段匹配。
4. **prune 对拍勿断言整对象相等**：`pruneInactiveArms:true` 且 `armAllow` 不含常规码时，`regularNeeded=false` → `famous` 返回 `{hit:0,branch:'disabled',trace:{}}`/`trace:{fam:'disabled'}`；`prune=false` 对同一快照 `famous` 可为 `{hit:1,branch:'fam_holding_thin',trace:{...}}`（Node 探针实测，pass/reason/arms 相同）。§10.4「prune=true vs false 对每策略全快照集合 pass/primary 不变」及 §14「结论不变」须限定为 `pass/reason/arms`（及拦截行为），不得对 `famous/trace` 或全 verdict 做 bit 相等断言。
5. 80,660 组 fixture 体积风险见 B2；建议补记录器脚本契约、fixture 目录 `rust/fixtures/analysis/factor-checks/` 的 `fixture-index.json` 挂载与 compare schema（缺失≠null、ordered object 比较规则）。

---

## 3. 非阻断勘误与细节建议

1. §2.5.2 L463「空 tick（无 dt）`decent:0` 不命中」不精确：`priorBuyersStats({ticks:[{}]})` → `reason:'anchor_missing'`, `decent:null`；`decent:0` 只在存在带 `dt` 但无合格买入的 tick 时出现（探针 `{ticks:[{dt:10}]}` → `decent:0`）。建议分别写清。
2. §2.6 L520「pruneInactive=true 未激活行不生成/不计算」：实际 `evaluateFactorPreBuy` 恒先 `buildFactorGates` 生成全部 119 行（含 25 个直读 `trendFactors` 行与 value/line 插值），再 filter `activated===true`；未激活的显式臂函数不执行（evalArm SKIP_ARM），但直读行判据仍在 build 时计算。对输出无差异，建议措辞改为「输出只保留 activated 行；未激活显式臂函数不评」。
3. §4.6 L815「后续 TPA/AF/cheat/BP 段 not_reached（computed 带原文）」：FP 先拒时 TPA 段是 `{status:'not_reached'}`（**无 computed**）；AF/cheat/BP 有 computed（AF 仅 `usage.af` 时带 `afComputed`；cheat 带 `cheatCompact`；BP 带 `bpComputedSection`）；且 AF/TPA 的 not_reached 条件/键不同。建议拆开列。
4. §7.2 L952「_actFrontFactorChain（…快照/snapshot+state → actFrontRoute）」：`_actFrontPull` 只建 `snapshot`（`buildSnapshotFromRows` 产出含 `.derived`），`_actFrontFactorChain` 不建 `state`；删除「+state」或明确 state 是旧 Jev 链产物。
5. §7.2 L951 省略了 `CheatCheckService.gateBuyPoint` 在 `_factorMode` 分支前仍有的 `_enabled=false → {status:'disabled'}`、空 token → `{status:'invalid_token'}` 与 `stats.gateNoted++` 早退；建议补一句以免 Rust 对拍入口短路差异。
6. §4.6 L812 括号内自问自答（「fp skip? … engine 实际不调 FP？…」）应删；与 B1 一并修正。
7. §2.2.1 代码块标注 `L3156-3369`：`GATE_ARM_CODES` 结束在 3369，但同段 `ACTIVATION_ONLY_ARM_CODES`/`CONFIRM_GATE_SKIP`/`REGULAR_ARM_CODES`/`FAMOUS_REASON_CODES` 到 L3397；建议改为 `L3156-3397`。
8. §11.2 `_test_factor_gate_categories` 行「参与结构 30/点位 35 vs 实际 38?」残留问号；实际测试期望值分别是参与结构 30、点位 35，当前实际分类计数为 `{liquidity:13,participation:35,entry:47,dumping:7,famous:2,anti_cheat:3,organized:12}`（与 §0.4 一致），可删「38?」。
9. §1.1「117 个一次臂函数」措辞不精确：源码导出 `arm*` 共 116 个（另 2 个 `isMm*`），其中含 `armHolderTrendLoss`（常规）、`armPriorBuyersGone`/`armDustPaddedCrowd`/`armHighHoldHolderShrink`（快照臂）与 `armTinyBuyCrowd`（被 dust 复用）；建议改为「全部 `arm*`/`isMm*` 导出函数（共 118 项）」，不要用「117 个一次臂函数」。
10. §2.4 row 104 的 stale 注释（源码注释写 ≤7.5，常量实为 0）与 row 102（旧 18.8/测试 25）可在表中保留「源码线」说明，但 B4 的 dormant 标注必须删除。
11. §2.7 `mm_holder_fast_drawdown_rebound` 未在边界表列一行（源码与 `_test_mm_holder_history_gates` 覆盖）；§10.3 会补，但建议 §2.7 也加一行 `hit=1 + 五键阈值` 以免遗漏。
12. §10.1 `fp_gate_arm_codes_exact` 标题「+gateIds(119)+armCodes(120)」但 `GATE_ARM_CODES` 对象本身即含 id→codes；fixture 需明确 `armCodes` 输出顺序（建议 `Object.values(GATE_ARM_CODES).flat()` 按键序+子码序）及 `gateIds` 是与 registry 键序一致（附录 A）而非排序。
13. §4.6 L819「service 缺席 → tpa={status:'fail',reason:'tpa_service_absent'}」该字面量实际在 `AbstractTradingEngine.js` L2188（非 gate-layer），建议注明归属，以便 fixture 锁（`gate-layer` 只透传 fail 形状）。
14. §12.2「`serde_json::Value::as_f64()` 对非 number 返回 None，对应 typeof number」：对 JSON 整数/浮点为是；但 JS `typeof` 对 `NaN/Inf` 也是 number，见 B9，类型须扩展。

---

## 4. Fixture / harness 独立对拍能力评估

**已具备且可实施**：
- §10 的 fixture 分组（registry/orders/arms/activation/responders/gate-layer/policy/jsnum）覆盖 119 臂、119 门行、4 种激活模式、29 policy、10 个 gate-layer 入口/分支与 3+3 个保留判据；现有 `scripts/rust-parity/fa-t4a-fixture-harness.cjs` 的 codec/`$jsMap` 等模式可复用作分析侧录制骨架。
- 29 policy 表、dormant/引用统计、矩阵差异、哈希值均正确可核（hash 算法见 B10 已给可复现公式）。
- 120 行 `gate-layer` `/ C` 段对拍逻辑（`legacyDecide` 转录）真实存在且可运行；80,660 组在当前 Node 下秒级完成，适合作为「生成器+期望投影/hash」而非全量巨型 JSON；若全量展开每例 gates 119 行将过大，推荐压缩为行为投影 + 代表 case 完整 sections。

**必须补齐（否则 fixture 无法独立录制/验证）**：
1. B2：37/80,660 口径、custom policy 名单、是否加 tpa active + tpa 状态维、`gl_policy_resolution` 与 `gl_decide_matrix` 的分工；`armAllow` vs `armAdd` 的输入构造口径。
2. B5/B6：跨 spec 归属与依赖签名（module_registry、act-judge/stall-restart、buildTpaGateRow）需在 fixture 标签/所属 crate 中明确；当前 spec §1.6 将 `_test_gate_layer` 整体从 `richer-strategy` 改归 `richer-analysis`（仅 D 段归 M5），而 `gate-layer` 又依赖 `cheat-grade`/`buy-point-result-mapper`/`tpa-gate`，需与 M5/tpa-sell-gate 测试归属对账。
3. B7–B10：模板数值（prior value）、dormant 标注、allow+cheat 预期、非有限数编码、hash 序列化、`compactCheatComputed` 可观测路径、arm code→gate id 查找、prune 比较范围、坏输入 throw。
4. §10.6 `gl_cheat_info_compact` 的 `cheatGateInfo` 输入（`cached/exempt/unblocked/model` 形状）需给出字段来源/样本；`compactCheatComputed` 同样经公开 `decideGateLayer` 路径驱动。
5. 建议为 `fp_activation_modes` 指定固定 seed/快照生成器（同 `_test_gate_layer` A 段 mulberry32）并把随机快照数、fuzz 迭代数、比较容差（无浮点容差：全逐位；只有 NaN/Infinity/-0 采用 B9 规定编码）写入 spec，避免「看起来一致」的模糊验收。

---

## 5. 未决风险 / 需 Lead 签字项

1. **module-registry（Q4+Q9）必须裁定**：现 Rust 已有 `richer-strategy::strategy::module_registry` 且 v1 解析合法（`strategy_engine_spec` 依赖）；factor-checks §5 的 fail-fast 与双实现安排会与现有 T2 行为/测试冲突；还需决定版本常量归属（core 共享 vs strategy 内常量），否则 `richer-strategy` 无法单源引用 analysis 版本。
2. **兄弟 spec 同步改口（B6）**：`cheat-analysis.md` L22–L27/§8、`tpa-sell-gate.md` item 9、`buy-point-analysis.md` L18–L20 对 act-judge/stall-restart/factor-responders/gate-layer 的认领必须按 Lead 裁定改成「引用 factor-checks / 引用 cheat-analysis」，否则两个研发按两份 spec 各自实现。Lead 裁定「act-judge/stall-restart 引用 cheat-analysis」需落实到 factor-checks 文本（关 Q10），并由 Lead 处理 tpa-sell-gate 的重复 stall-restart 声明。
3. **fixture 规模/性能**：80,660 组若全量落 JSON（按每例完整 sections）会达百 MB 级并拖慢 compare；需要 Lead 接受「投影+hash/抽样全量」或拆分多文件方案（本报告评估为可行，但 spec 需写死投影字段与 hash 序列化）。
4. **既有 Rust T2 测试回退风险**：若 Q4 选 fail-fast，现有 `strategy_engine_spec` L1737/L2126 等 v1 合法用例必须同步修订并重录 fixture；否则验收会出现旧绿新红。
5. **Q13（factorCheck 段保留 `pvp`/`observe` 恒 null 键）与 Q5/Q6/Q7/Q14**：Q5/Q6/Q7/Q14 与 Lead 的「JS quirk 逐位复刻」裁定一致，建议在 spec §13 标为 resolved；Q13 建议保留（元数据 schema/信号页历史兼容），请 Lead 明确签字。Q1/Q2/Q3 与 Lead 裁定一致（不复活 28 门、保留三旧判据、119 门/120 臂码为准，matrix/台账由 Lead 后修），建议关闭 OPEN 状态。

---

## 6. 结论与放行条件

**`factor-checks.md`：NEEDS-FIX。**

FP183 的判据与决策核主体质量高：119 门判据/阈值/优先级/豁免、120 臂码/117 显式激活/3 常规/152 映射、`onlyHits` 顺序、`gate-layer` 15 导出算法、`factor-responders` 10 导出、29 policy 数据、矩阵事实与测试基线（102/27，27 红清单）均经独立实测核对一致，未发现策略判据误抄。但以下 **10 项 blocking** 必须在 rust-dev 开工与 fixture 录制前修正并由 Lead 签字：

| 编号 | 内容 | 关键位置 |
|---|---|---|
| B1 | FA 投影样本错误：assessed pass/后续门拒仍投影 `{blocked:0,reason:null}`；修正 L812/L816 并锁定 fixture | spec L812、L816；`gate-layer.js` L207–L214 |
| B2 | `_test_gate_layer` C 段实际 37 policy / 80,660 组（非 38）；custom 8 vs 9、tpa active 状态维与 `armAllow/armAdd` 口径需统一 | spec L865、L1083–L1084；`_test_gate_layer.cjs` L385–L391/L444–L458 |
| B3 | `stripConfirmGateSkipArms` 实测 `mm_early_confirm` 35→32（仅 3 码）；普通做市币 28→17（11 码）；行 20 含 3 个 skip 码、做市门 8 个 | spec L998、L1013；`factor-pre-buy-check.js` L3383/L3390–L3394 |
| B4 | 误标 dormant：`mm_machine_net_buy_heavy`（regular 激活）与 `high_hold_burst_wave_sell_heavy`（high_hold_retail 激活） | spec L390、L413；29 policy 实测 |
| B5 | 跨 spec 所有权/双实现：module-registry 已有 `richer-strategy` 实现 + v1 解析测试 vs spec §5 重写与 fail-fast；§5.1 REGISTRY 形状错误；Q4/Q9 未裁 | spec L877–L895、L909–L916、L1218、L1223、L1188 |
| B6 | Lead 裁定的边界未落地：act-judge/stall-restart 未引用 cheat-analysis（Q10 仍 OPEN、§3.5 复述判据）；factor-responders/gate-layer 与 cheat-analysis/tpa-sell-gate/buy-point-analysis 认领冲突；tpa row 注入未定 | spec L691–L698、L1224、L1186–L1188；兄弟 spec |
| B7 | 模板/键数错误：`priorBuyersStats` 门行 value 应 `20%`（`Number(toFixed(1))`）非 `20.0%`；`mm_pure_pair_share` typical_mm 为 5 键非 6 键 | spec L463、L348 |
| B8 | §2.3 `allow+cheat` 文字自相矛盾；实测 allow 分支优先并保留任意 allow 码（含常规码） | spec L302；`filterArmsByClass` L5194–L5202 |
| B9 | 非有限数/NaN/Infinity 类型与 fixture 编码缺口（`serde_json::Value` 不支持）；无 finite 臂实为 6（含 `launch_bundle_dom`）；`evaluateFactorPreBuy(null/opts=null)` 实际 throw | spec L173、L1193、L1199、L1236、L1102 |
| B10 | fixture oracle/hash：`compactCheatComputed` 未导出无 oracle；6 个 hash 未写序列化公式；多码门 `armAllow:[code]` 行查找需映射；prune 对拍勿比 `famous/trace`；80,660 组存储投影建议 | spec L1040–L1042、L1057、L1086、§10.4/§14 |

修正上述项（B1–B4、B7–B10 为纯 spec 文本/规则改；B5–B6 需 Lead 签字并同步兄弟 spec；B2/B10 需补 fixture 录制规范）后，建议做一次定向复审（核对修订文本、hash/样本、module_registry/v1 裁定落盘），无需重审 119 条判据主体。

---

**审阅完成：2026-12-24（rm-qa 独立预审；零 DB/零网络本地 Node 探针 + JS 源码逐行核对 + 129 个 `_test_*.cjs` 全量重放；未改 spec/JS/Rust/其它 docs，未 commit）**

---

## 7. r1 复验（2026-12-24，commit `96bc9eb0`）

- 复验对象：`docs/rust-migration/specs/richer-analysis/factor-checks.md`（**1378 行**；sha256 `bc16c4a020d1c1d343a889c843abc28a6674b8ba5c61c6a5c9721e2441dd2f5f`，与协调消息一致）
- 复验时工作区 HEAD：`7da8fb98`（r1 提交 `96bc9eb0` 之后并行会话继续推进）；5 个目标 JS 文件相对 `093732b3` 仍为空 diff
- 方法：读 r1 全文与 r0→r1 diff；重跑关键 Node 探针（`stripConfirmGateSkipArms`、dormant 并集、prune rawHits、`evaluateFactorPreBuy` 坏输入、module-registry JS v1 值、fixture codec、hash 6 条公式）；核对现有 Rust `richer-strategy/src/strategy/module_registry.rs`、`src/strategy/pack.rs`、`tests/strategy_engine_spec.rs`；核对兄弟 spec `cheat-analysis.md`（工作树存在并行会话未提交修改）、`tpa-sell-gate.md`、`buy-point-analysis.md`。只更新本报告，不改 spec/JS/Rust/其它 docs，不 commit。

### 7.1 B1–B10 闭合核对

| 编号 | r1 核验结果 | 证据/说明 |
|---|---|---|
| B1 FA 投影 | **已闭合** | §4.6 L787/L823/L826/L830/L883 统一为 assessed pass → `{blocked:0,reason:null}`；仅 skip 非 armed/prep 失败/error/null 为 null。与 `gate-layer.js` L207–L214 及探针一致；AF 拒样例已改为保留 blocked:0 投影。 |
| B2 80,660 组口径 | **基本闭合（仅 L880 措辞小误，见 §7.3）** | §4.8 L880–L882、§10.6 L1127–L1128、§11.1 L1157 均改为 37 policy（29+8、无 tpa active）/ 5 取数态 / 80,660 组；明确 `fpOptsOf` 传 `armAllow` 与引擎 non-skip 传 `armAdd` 区别；`gl_policy_resolution` 29+9 与 C 段 37 分列；新增 tpa active 须扩维声明。 |
| B3 strip/行 20 | **已闭合** | §8 #20 L1039 改为 8 做市门、含 3 个 CONFIRM_GATE_SKIP 码、其余 9 不在；§8 L1054、§14 L1297 改为 `mm_early_confirm` 35→32（3 码清单）、普通做市币 28→17（11 码清单）；Node 复测值一致。 |
| B4 dormant 标注 | **已闭合** | L390/L413 `(dormant)` 已删；row 39 `mm_pure_pair_share` 补 `(dormant)`；脚本复核全部实际 10 个 dormant 在 §2.4 表均带标注，现役激活门无误标（row 1 的「RH1/RH2/hhr_weak dormant」是对他臂注记，非本行误标）。 |
| B5 module-registry | **未闭合（残留见 R1）** | 纯解析归 T2 `richer-strategy::strategy::module_registry`、JS REGISTRY 形状（`{ resolve: ... }`）、v1 值 D3.81/AF1/BP69/FP183/PT333 均与 JS 实测一致；但运行时 gate 归属/入口与「既有 T2 测试不改」直接矛盾，fixture 录制口径也缺例外（§7.2 R1）。 |
| B6 跨 spec 归属 | **未闭合（残留见 R2）** | §1.0 归属表已建、§3.5 已删重复阈值/路由、§4.7 TPA 行改注入接口；但 `actFrontRoute` 在 factor-checks 与 cheat-analysis 互相指向且权威规则表已从本 spec 删除；`stall-restart`/`act-stage` 指针与兄弟 spec/Lead 口述不一致（§7.2 R2）。 |
| B7 模板/键数 | **已闭合** | L482 改为 `d(Number(holdPct.toFixed(1)),'%')` 并补 5/1→`（20%）`、4/1→`（25%）`、21/5→`（23.8%）`、5/5→`（100%）`、5/0→`（0%）`、null→`（-）` 及缺失分支 `pg && pg.reason`；L367 改为 typical_mm **5 键**并说明 `bundle2WalletBnbSharePct` 外层门槛；§10.3 L1101 同步。 |
| B8 allow+cheat | **已闭合** | §2.3 L321 改为 allow 分支优先、差集后保留任意 allow 码（含常规码）；仅无 allow 才走 cheat 过滤（CHEAT_CLASS 空 ∪ add）；与 Node 实测一致。 |
| B9 non-finite | **已闭合** | §2.1.2 L192–L193 改为 6 个无 finite 臂（5 legacy + `launch_bundle_dom`，Infinity hit/value 文案）并禁用 `serde_json::Value` 承载非有限/缺失三态；§10 前言/§10.9/§12.2 定义 `$jsNumber`（NaN/±Inf/-0）/`$jsUndefined` 编码且实测复用 `scripts/rust-parity/core-fixture-codec.cjs` 支持；L188/L1247 修正 null/undefined/opts=null 抛 TypeError（Node message 一致）；§10.3 L1100 列 6 臂 Infinity/NaN 边界。 |
| B10 fixture/hash | **未闭合（残留见 R3）** | §10.1 L1081–L1083 6 条 hash 序列化公式已补并 Node 逐条复算一致（`JSON.stringify(GATE_ARM_CODES)` / `[...Set].join("\n")` / `ids.join("\n")` / `id:label.join("\n")` / `JSON.stringify(CATEGORIES)` / `JSON.stringify(BY_ID)`）；`armCodes` 顺序、多码门反查映射、固定种子 fuzz、80,660 投影存储与 `compactCheatComputed` 改经 `decideGateLayer` 路径均补；但 prune 对拍的 rawHits 不变表述错误、compact 的 actFrontGate.computed 路径表述错误（§7.2 R3）。 |

### 7.2 剩余阻断（R1–R3）

#### R1（B5 残留）运行时 v1 fail-fast 的归属/入口自相矛盾，并与既有 T2 测试和 crate 依赖方向冲突

**位置**：spec L931–L952（尤其 L936「既有 T2 测试不改（`strategy_engine_spec.rs` 中 `modules:{"cheatCheck":"v1","pointType":"v1"}` 合法用例继续通过）」、L939「建议放 `richer_analysis::module_registry_gate` 或由 `richer-strategy` 提供谓词…」、L949「1. `richer-strategy::strategy::pack::resolve_strategy_pack` / 引擎启动… 纯解析 + 合法性校验后立即调 gate，拒则引擎启动失败」）、L1227/§12.1「`module_registry_gate.rs` 在 richer-analysis」、§10 前言 L1074「所有 fixture 由真实 JS 导出/服务录制，不得手写期望」、§10.7 L1136 `runtime_v1_gate_table`、Q4 L1270。

**实测/源码反例**：
1. 既有测试 `rust/crates/richer-strategy/tests/strategy_engine_spec.rs` L2000–L2001 `resolve_cfg → resolve_strategy_pack`，L2122–L2142 E1 构造 `modules: {"cheatCheck":"v1","pointType":"v1"}` 并 `resolve_cfg(...).unwrap()` 断言成功、`point_type_disabled_legs=[16,19]`。若按 L949 在 `resolve_strategy_pack` 内「纯解析后立即调 gate」拒 `cheatCheck:'v1'`，该测试必然返回 `Err(Gate0V1Excluded)`，与 L936 声称「既有 T2 测试不改、该合法用例继续通过」直接矛盾。
2. 依赖方向冲突：`design/crate-dependency-adjudication.md` §3.1/L154 规定 `richer-strategy` 不依赖 `richer-analysis`。若 `module_registry_gate.rs` 按 §12.1 放在 `richer-analysis`，`richer-strategy::strategy::pack::resolve_strategy_pack` 无法调用它（反向依赖/环）；若按 L939 的备选放 `richer-strategy`，则 §12.1 的模块清单、§1.0 归属「M3/M2 运行时入口」及 T-F 需改，且现有 `resolve_strategy_pack` 测试仍会被 gate 破坏（除非 gate 仅在引擎/M5 入口且默认不注入 `resolve_strategy_pack`）。
3. `runtime_v1_gate_table`（错误码 `GATE0_JEV_V1_MODULE_EXCLUDED`/message 模板）是**纯 Rust 新策略、JS 无对应实现**：JS `resolveModules({'cheatCheck':'v1'})` 实测返回 `{"cheatCheck":"D3.81"}`，不拒绝。§10 前言「所有 fixture 由真实 JS 导出/服务录制，不得手写期望」与之冲突；须明确该 fixture 是规格权威 Rust 单测/手写契约，还是提供 JS oracle harness，不能笼统归入 JS 录制。
4. L939 本身仍写「建议放 A 或由 B 提供」，且 §5.3（A 纯解析/B 运行时 gate）与 §12.1、§13 Q4 的「入口含 `resolveStrategyPack`」未形成单一可实施落点；Q13 仍「待 Lead 签字」也需随 Gate 一并处理。

**正确期望（二选一并写死）**：
- **方案 A（推荐，不改既有 T2 测试/依赖方向）**：`gate0_check(modules)` 谓词放 `richer-strategy::strategy::module_registry`（或 `richer-core`），`resolve_strategy_pack` 保持纯解析+现有语义（可选仅在 `PackResolveDeps` 显式开启 gate 时调用）；Gate 0 运行时拒 v1 由 M5 引擎启动 / M2 BacktestEngine 配置校验 / M3 服务构造入口在解析成功后显式调用，现有 `resolve_cfg` 用例保持 Ok；
- **方案 B（若必须在 resolve_strategy_pack 内硬拒）**：明确修订 T2 测试清单与 `resolve_cfg` 期望、把 gate 放 `richer-strategy`（非 analysis）、同步 §1.0/§12.1/§13 Q4/§14，并说明既有「合法 v1「用例改为审计/纯解析层」。
- 同时把 `runtime_v1_gate_table` 标为「规格权威/Rust 单测表（无 JS oracle）」或补 JS oracle；给出 `pack.rs` 签名改动、错误传播形状与入口调用顺序（纯解析 → gate → 引擎启动拒绝）的可执行契约。

#### R2（B6 残留）跨 spec 归属指针与兄弟 spec 互相矛盾，`actFrontRoute` 权威规则无落点

**位置**：spec §1.0 L92、§3.5 L711–L712、§13 Q10 L1276；兄弟 spec：`cheat-analysis.md` 当前工作树 §1 表 item 8（stall-restart 非本 spec、owner `tpa-sell-gate.md`）/item 23（act-stage 归 `richer-core`）/§8.3（stall-restart owner tpa-sell-gate）/§8.4（**actFrontRoute 非本 spec、owner `factor-checks.md` §3.5**，仅给「Node 64 组合实测摘要（非规范，以 owner spec 为准）」）；`tpa-sell-gate.md` L10/L47/§3.6.5（stall-restart 全量权威）；`buy-point-analysis.md` L18–L20（factor-responders/gate-layer/pre-buy 权威归 factor-checks，已一致）。

**问题**：
1. **actFrontRoute 语义空洞/循环指向**：factor-checks r1 §3.5 L711 声称 `CheatCheckService`（含 `actFrontRoute` 路由表）完整规格唯一归 `cheat-analysis.md §8.1–§8.4`，并称「本 spec 不重复阈值/路由定义」；而 cheat-analysis §8.4 明确写 `actFrontRoute` 非本 spec、owner=`factor-checks.md §3.5`，只保留非规范的 64 组合摘要。r1 又把 r0 §3.5 原有的 `actFrontRoute` 分支规则整段删除（新 §3.5 只剩「`path` 由 `actFrontRoute(...)` 计算」L712）；当前**两位 owner 都没有规范表**（`act===low/ultra` 的 burst→restart→coldStage→reject 顺序、`high∧wash==='strong'→reject_wash`、`high_skip`、`mid/未知→mid_full`、`AF_REJECT_PATHS`/`AF_SKIP_CHEAT_PATHS` 与 `AF1`/`STALL_RESTART` 布尔组合语义），Rust 实现只能依赖被标非规范的摘要，属规范级缺口。
2. **stall-restart 指针不一致**：factor-checks §1.0 L92 / §3.5 L711 / §13 Q10 L1276 写 `stall-restart.js` 完整规格唯一归 `cheat-analysis.md §8.1–§8.4`；但 cheat-analysis 工作树 §8.3 已改为「非本 spec 定义范围，owner=`tpa-sell-gate.md`」，`tpa-sell-gate.md` 确实全量展开 `stall-restart.js`（§3.6.5）。另外协调消息转述的 Lead 裁定是「act-judge/stall-restart 引用 cheat-analysis」，与工作树兄弟 spec 的最终 owner（stall-restart → tpa-sell-gate）不一致；需 Lead 以最终裁定统一所有 spec，不能留「A 指向 B、B 指向 C」或按消息错指。
3. **act-stage 指针不准确**：factor-checks §1.0 L92/§3.5 L711 把 `act-stage.js` 完整规格归 `cheat-analysis.md §8.1`，而 cheat-analysis §8.1/§1 表 item 23 明确其唯一规格在 `richer-core/fa-shared-constants.md`（M1 已落）、cheat-analysis 只引用。应改指 `fa-shared-constants.md`（或注明经 cheat-analysis §8.1 转引）。
4. 说明：核对时 `cheat-analysis.md` 有未提交的并行会话修改（其工作树版本改为 stall-restart→tpa-sell-gate、actFrontRoute→factor-checks）；`tpa-sell-gate.md` / `buy-point-analysis.md` 已提交同方向版本。无论该修改是否最终提交，factor-checks r1 的上述指针均需按最终裁定同步。

**正确期望**：
- 由 Lead 明确最终 owner 表并同步所有 spec：按当前兄弟 spec 走向，`actFrontRoute` 归 **factor-checks §3.5** → 在本 spec 恢复完整规范表（纯函数行为/参数默认值/falsey 规则/返回字符串全集/边界，附 `_test_act_front_gate` 对拍），cheat-analysis §8.4 保持引用；`stall-restart` 归 **tpa-sell-gate §3.6.5** → factor-checks §1.0/§3.5/Q10 改指 tpa-sell-gate（Lead 若坚持归 cheat-analysis 则反改 tpa-sell-gate/cheat-analysis，二者择一）；`act-stage` 改指 `richer-core/fa-shared-constants`；§1.0 表与 §13 Q10 逐行一致。
- 若 Lead 维持原口述裁定（act-judge/stall-restart 引用 cheat-analysis），则 `tpa-sell-gate.md` 须撤下 stall-restart 全量 owner、cheat-analysis §8.3 恢复全量；本报告只指出当前不一致，需 Lead 以书面裁定收口。

#### R3（B10 残留）`pruneInactive` 对拍字段表述错误 + `compactCheatComputed` 可观测路径写错

**位置**：spec L1110（`prune=true` vs false 「`pass/reason/arms` 与拦截行为（blocked 门/rawHits 相关）不变」）；spec L1130（`gl_cheat_info_compact`「通过导出的 `decideGateLayer` 输出 `sections.actFrontGate.computed`（assessed / fail / marked / not_reached 分支）与 `sections.cheatCheck.computed`（assessed / policy_pass / skipped_by_act_front / not_reached / fail）路径录制 `compactCheatComputed` 规则」）。

**JS 事实（Node 探针，`factor-pre-buy-check.js`）**：
1. `pruneInactiveArms` 下 **`rawHits` 也会变**，不是不变：`clean={ticks:[{dt:400}],cheatDerived:{}}`、`trendFactors={buyCountRatioPct:90,washWalletCount:10}` 时，`pruneInactiveArms:false` → `pass:true, reason:null, rawHits:["wash_wallet_cluster"], gates.length=119`；`pruneInactiveArms:true` → `pass:true, reason:null, rawHits:[], gates.length=2`（未激活显式臂的 hit 行被裁剪后不再进 rawHits）。L1110 把 `rawHits 相关` 放在「不变」括号里错误；`pass/reason/arms` 确实不变（另外 famous/trace 已正确提示不比）。
2. `compactCheatComputed` 仅经 `sections.cheatCheck.computed` 可观测，且只在两个分支：`!fpPass || !tpaPass || !afPass` 的 `{status:'not_reached', computed: cheatCompact}` 与 `plan.skipCheat` 的 `{status:'skipped_by_act_front', computed: cheatCompact}`（`gate-layer.js` L189–L190/L266/L286–L298）。`sections.actFrontGate.computed` 是 `afComputed`（AF 原始结果）或 `prepFailSection(prep)`，**从不含** `compactCheatComputed`；`sections.cheatCheck` 的 `assessed`/`fail`/`policy_pass` 分支返回的是 `cheatComputed` 完整 `cheatGateInfo` 或无 `computed` 键（`policy_pass`），不能用来逐例验证 compact 的去空/保留有值规则。按 L1130 录制会找不到用例。

**正确期望**：
- L1110 改为：`prune=true` vs false 仅 `pass/reason/arms` 与拦截裁决（`blocked` 门行集合）不变；`famous/trace` 与 `rawHits` 可不同（rawHits 按裁剪后 `gates` 计算；gates 行数 119 vs activated 子集）；fixture 对 prune 两臂只比较这些允许字段，并单独录 rawHits 各自期望。
- L1130 改为：`compactCheatComputed` 仅通过 `decideGateLayer` 的 `sections.cheatCheck.computed` 在 `status:'not_reached'`（FP 拒 / TPA hit 拒 / AF reject 拒且 `usage.cheat=true`）与 `status:'skipped_by_act_front'`（AF burst_exempt/restart_exempt/high_skip 且 afActive）两分支录制，逐个构造不同 cheat 输入（healthy/cheat/unhealthy/fail/cached/exempt/strongbackerLike/unblocked/levels 有值/全 null）覆盖去空规则；`assessed/fail/policy_pass` 的 `cheatCheck` 顶层字段是完整 `cheatGateInfo`/无 computed，不用于 compact 断言；`actFrontGate.computed` 与 compact 无关。

### 7.3 非阻断勘误（r1 新增/残留）

1. **§4.8 L880 计数括号表述**：「FP 4 态 / AF 12 态 / cheat 5 态 / BP 9 态（ok 时；取数失败各 1 态）= 80,660」——实际测试对 4 个取数失败 prep 态仍枚举 **cheat 5 态**（只有 FP/AF/BP 降为 1 态），80,660 = 37×(4×12×5×9 + 4×1×1×5×1)。L1128 写对了（cheat 5 态不标 ok/失败），建议 L880 同步去掉歧义。
2. **§7.1 L972**：`BuyPointCheckService.evaluateFactorPreBuy` 实际无 `_factorMode` 分支（`_factorMode` 只在该类 `gateBuyPoint` L428 使用）；该句「入口先记 noted，再进 `_factorMode`/链分支」建议改为「token 校验后记 `factorNoted++`，再进 try/prebuilt 或拉数链」。
3. **§7.2 L991**：「空/非字符串 token → invalid_token」实际 `token = String(tokenAddress || '').toLowerCase()`，非字符串数字会被 String 强转后可能合法；只有强转后为空串才 `invalid_token`。建议精确为「tokenAddress 空/falsy 或 String 后为空串」。
4. **§3.5 L712**：方法名 `CheatCheckService.actFrontFactorFromPrebuilt` 漏前导下划线（JS 为 `_actFrontFactorFromPrebuilt`）；prose 建议统一。
5. **§13 Q13 L1279** 仍为「建议保留（待 Lead 签字）」；若 Lead 按此签或明确改，需在 Gate 前关闭（不阻塞判据，但属流程门）。
6. **§10.7 L1136**：`runtime_v1_gate_table` 为新 spec 契约（见 R1），需在 §10 前言给「非 JS 录制」例外或补 JS oracle。
7. **校验补充**：r1 对 §2.4 全部 119 行判据未改（仅 dormant 标注/row 39 注记/row 31 无 finite 说明变动），§2.7 边界表仍与源码一致；§0.4/§11.2 27 红表与实测一致；`_test_gate_layer` 输出仍 80,660；六 hash 复算值 `0704…`/`56ef…`/`a81c…`/`ede5…`/`7ecaa…`/`decdfb…` 全一致。

### 7.4 r1 复验结论

**FAIL（NEEDS-FIX）**。B1、B2（仅 L880 措辞）、B3、B4、B7、B8、B9 已闭合；B5、B6、B10 各残留 1 项阻断：

| 编号 | 残留阻断 | 关键位置 |
|---|---|---|
| R1 | 运行时 Gate 0 归属/入口自相矛盾：`resolve_strategy_pack` 立即 gate 与「既有 T2 测试不改（cheatCheck v1 合法）」及 richer-strategy→analysis 禁依赖冲突；`runtime_v1_gate_table` 无 JS oracle 与「fixture 全由 JS 录制」冲突；L939 仍「或」未定落点 | spec L931–L952、L1074、L1136、L1227/§12.1、L1270；`strategy_engine_spec.rs` L2000–L2001/L2122–L2142 |
| R2 | 跨 spec 指针互斥：`actFrontRoute` 在 factor-checks↔cheat-analysis 互相指向且规范规则表已被删除（无权威落点）；`stall-restart` 在本 spec 指 cheat-analysis 而 cheat-analysis/tpa-sell-gate 指 tpa-sell-gate；`act-stage` 应指 core `fa-shared-constants` | spec L92、L711–L712、L1276；`cheat-analysis.md` §1 item 8/§8.3/§8.4（工作树含未提交修改）；`tpa-sell-gate.md` §1.1/§3.6.5 |
| R3 | B10 fixture 规则两处事实错误：`prune` 下 `rawHits` 会变（探针 false→['wash_wallet_cluster'] vs true→[]）；`compactCheatComputed` 只在 `sections.cheatCheck.computed` 的 not_reached/skipped_by_act_front 出现，`sections.actFrontGate.computed` 从无 compact | spec L1110、L1130；`factor-pre-buy-check.js` L5662–L5664；`gate-layer.js` L189–L190/L266/L286–L298 |

修正 R1–R3（R1/R2 需 Lead 书面裁定并同步兄弟 spec；R3 为两处规范文本修正）后，建议做一次定向复验（核对 §5.3/§12.1/§13 Q4/Q10 文本、§3.5 actFrontRoute 完整规则表、§10.4/§10.6 fixture 规则与兄弟 spec 指针即可），无需重审已闭合的 119 条判据与其余 fixture 主体。

---

## 8. r2 定向复验（commit `f52fd093`，sha256 `c2533a0d336abd497b1beb56cf3aaebe8ba44a9f4aa7253b59b05e73ff783fa6`，1510 行）

复验范围：R1（§5.3/§10.7/§12.1/§13 Q4 运行时 Gate 0 与 T2 纯解析）、R2（§3.5 AF3/`actFrontRoute` 权威恢复 + 兄弟 spec 引用）、R3（§4.4/§10.4/§10.6 prune/compact 修正）及 §7.3 非阻断项。核对源码：`src/market-analysis/act-judge.js`、`factor-responders.js`、`CheatCheckService.js`、`src/trading-engine/core/gate-layer.js`、`src/market-analysis/factor-pre-buy-check.js`；Rust/兄弟 spec 现状：`rust/crates/richer-strategy/src/strategy/{gate0.rs,module_registry.rs,pack.rs}`、`tests/point_type_routing_spec.rs`（工作区存在未提交实现）、`docs/rust-migration/specs/richer-analysis/point-type-routing.md`（HEAD `b8a4fe43`）、`docs/rust-migration/specs/richer-backtest/backtest-engine.md`、`docs/rust-migration/specs/richer-analysis/cheat-analysis.md`（工作区有未提交修改，sha `092237fe…`；HEAD `4e6e1228`）。

### 8.1 R1 复验：T2 纯解析保真已闭合，运行时 Gate 0 仍有 3 处阻断

**已闭合部分**：
1. A 层明确 `resolve_strategy_pack` 签名/语义不变、内部不调 Gate 0、不在内部拒 v1；`strategy_engine_spec.rs` E1 的 `modules:{"cheatCheck":"v1","pointType":"v1"}` 合法用例继续通过（核对 L2122–L2142），依赖方向保持 `richer-engine/backtest → richer-strategy`、不反向依赖分析 crate；`Gate0V1Excluded`/`gate0_check_modules`/`resolve_strategy_pack_strict` 的签名与 `pack.rs` 现有 `PackResolveDeps`/`ResolvedStrategyPack.strategy_definition` 结构匹配（`pack.rs` L58、L420）。
2. §10 前言已为 `runtime_v1_gate_table` 增加「非 JS oracle、规格权威手写」例外（spec L1197）；§10.7 标 `source:"spec-authoritative-rust-gate0"`；§4.8/§10.6 的 80,660 组合计数已改为 `37×(4×12×5×9 + 4×1×1×5×1)=80,660`，与 `_test_gate_layer` C 段口径一致。

**残留阻断 R1-1（谓词范围与既有 helper/spec 冲突）**：
- spec §5.3 L1060 规定 `gate0_check_modules` 只对 `name ∈ GATE0_EXCLUDED_JEV_V1_MODULES` 且 **`key` 严格等于字符串 `"v1"`** 返回 `Err`；`"v2"` 与「其它（`factorCheck:'v1'`、`pointType:'v1'`、缺席）」都通过；直接传非对象/Array 返回 `Ok(())`。
- 仓库现有并行的 Gate 0 实现 `rust/crates/richer-strategy/src/strategy/gate0.rs` 与单测 `rust/crates/richer-strategy/tests/point_type_routing_spec.rs` L2280–L2345 按 **「三模块在场且值 `!== 'v2'`」** 拒绝，包括 `v3` / `null` / `1` / `["v1"]` 等非 `v2` 值；`point-type-routing.md` L108/L411/L809/L1058 同样写「值 ∉ `v2`（v1/未知）→ 显式报错」；`backtest-engine.md` L186/L342 写 `cheatCheck|actFrontGate|buyPointCheck` 在场且值非 `'v2'` → 抛 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`。按 spec L1060 直接调用 `gate0_check_modules({"cheatCheck":"v3"})` 得 `Ok(())`，与现有单测/兄弟 spec 期望相悖（`{"cheatCheck":"v1"}` 两边一致，分歧在非 v1 的非法/未知值）。

**残留阻断 R1-2（入口顺序与兄弟 spec 相反，导致可观测行为差异）**：
- spec L1065/L1071 写 `resolve_strategy_pack_strict` 实现为 **先调原 `resolve_strategy_pack` → 若 Ok → 再对 `def.prop("modules")` 调 `gate0_check_modules`**；L1070 写「纯解析完成后 gate」。
- 兄弟 spec 明确要求 **先于 `resolveModules`**：`point-type-routing.md` L108/L411/L809/L1058（「先于 `resolveModules`、不解析 Jev 题集版本常量」）；`backtest-engine.md` L186/L342（「先于 `resolveModules`」）。`gate0.rs` 头注也写「fail fast BEFORE `resolveModules`」。
- 可观测反例：策略包 `modules.cheatCheck='v1'` 另带非法卖腿 debounce（或其它 `resolve_strategy_pack` 后段校验错误）→ 按 spec L1065 先返回后者的纯解析错误；按兄弟 spec/现有 helper 的契约应先返回 Gate 0 拒绝，不得解析到 Jev 版本常量。另 `resolve_strategy_pack` 内部已调用 `resolve_modules` 并把 `cheatCheck:v1` 解析成 `D3.81`，即使最终拒绝也已违反「不解析 Jev 题集版本常量」。

**残留阻断 R1-3（错误码/文案/API 与现有 `gate0.rs` 双份并存且互不一致）**：
- spec L1067 规定主错误码 `GATE0_JEV_V1_MODULE_EXCLUDED`，message 为 `Jev v1 模块已按 Gate 0 排除：modules.${module}="${key}" 不可用于运行时执行（仅纯解析/审计可读；现役执行须 "${module}":"v2"）`；`resolve_strategy_pack_strict` 的前缀 `[GATE0_JEV_V1_MODULE_EXCLUDED] `。
- 现有 `rust/crates/richer-strategy/src/strategy/gate0.rs` L18–L105 已定义并导出 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`、`JEV_V1_MODULE_EXCLUDED_BY_GATE0='Jev v1 module excluded by Gate 0'`、`GATE0_JEV_MODULES`、`collect_gate0_jev_module_violations`、`gate0_jev_module_error_message`、`assert_gate0_jev_modules_allowed`；`point_type_routing_spec.rs` L2305–L2345 逐字断言消息含 `[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：...`；`point-type-routing.md` L411/L809/L1058 要求引擎错误「至少含 `Jev v1 module excluded by Gate 0` 与模块键定位」。
- spec §1.0 L91、§5.3 L1053、§12.1 L1357–L1358 完全没有提及现有 `gate0.rs`/上述函数是退役、复用还是被替代，只新增另一套 `GATE0_EXCLUDED_JEV_V1_MODULES`/`Gate0V1Excluded`/`gate0_check_modules` 与另一个错误码/文案；会形成第二份 Gate 0 真相源并直接导致现有 `point_type_routing_spec` 测试失败（或需要双实现）。此外 `point-type-routing.md` HEAD `b8a4fe43` 仍写 `先于 resolveModules`/`值 ∉ v2`/`Jev v1 module excluded by Gate 0`；spec L1074/L1397 把这些差异留给「Lead 另行修正」，但当前仓库并无该修订，属于未落地的跨 spec 阻断。
- 最小闭合要求（二选一并写死）：（a）若以现有 `gate0.rs`/兄弟 spec 为准：复用其谓词（`!== 'v2'`）、`GATE0_JEV_MODULES`、错误码/文案，并在 `resolve_strategy_pack_strict`/backtest 入口按「先于 `resolveModules`」调用；或（b）若 Lead 坚持新 API 名与只拒 `v1`：同步修订 `point-type-routing.md`/`backtest-engine.md` 对应行、明确 `gate0.rs` 的废弃/替换关系、提供旧单测迁移清单，并把 gate 调用前移到 `resolveModules` 之前（例如读 `pack_row.definition` 后先 gate 再纯解析）或书面裁定允许后置 gate 并说明可观测差异。未完成前 R1 不能判闭合。

### 8.2 R2 复验：AF3/`actFrontRoute` 权威已恢复，内容与 JS 一致；cheat-analysis 需提交工作区版本

- spec §3.5 已完整恢复 `actFrontRoute` 精确实现/返回 7 串全集/truthiness/默认参数/决策表/边界（L726–L761），与 `CheatCheckService.js` L159–L168 逐行一致；`judgeStallBurstWave`/`judgeActLevel` 的 LINES 28 键、证据门、7 步判序、17 arm、trace 26 键+coop_dump 3 extra、`opts.lines` 覆盖、cap/burst 反锚与 `act-judge.js` L38–L372 一致；`judgeActFrontFactorFull`/四键包装、`_actFrontFactorFromPrebuilt`/`_actFrontFactorChain` 的返回值键序、条件展开、fail 文案/warn 前缀与 `CheatCheckService.js` L666–L729 及 `factor-responders.js` 一致（仅 `_actFrontFactorFromPrebuilt` 行号范围 spec 写 L696–L727，实际至 L729，属非阻断行号）。
- 兄弟 spec：当前工作区 `cheat-analysis.md` 已把 §8.2 改为「非本 spec 定义范围，owner factor-checks §3.5」，删除常量/判序重复，§8.4 也只留调用契约；§1 表 item 6/8/9/11 与 §12/§14 引用同步。注意 HEAD `4e6e1228` 中 §8.2 仍是旧全文重复（工作区变更为未提交 `M` 状态，sha `092237fe…`），需提交后才算跨 spec 落地；如只按 commit 验收，R2 仍为「工作区已修、提交未含」。`tpa-sell-gate.md` §3.6.5、`fa-shared-constants.md` §5 的 owner 段落均存在（`stall-restart`/`act-stage` 指针一致）。
- 非阻断提示：§3.5.3 L798/L801 的 cap 判据省略了 JS 源码中的 `!== null` 守卫（`idlePct !== null && idlePct >= 60`、`tpm3 !== null`/`thr3 !== null`/`buyMedian !== null` 等；JS 里 `null < 10` 为 true）；建议在规格文本补齐，避免 Rust 实现按 `Option` 简写时与 JS 语义漂移。

### 8.3 R3 复验：已闭合

- §10.4 L1233 已明确 prune true/false 只有 `pass/reason/arms` 与拦截裁决不变，`famous/trace/rawHits` 可变，并记录实测 `rawHits:['wash_wallet_cluster']→[]`、`gates.length 119→2`；Node 复测一致（`factor-pre-buy-check.js` L5664 rawHits 从裁剪后 gates 计算）。§10.5 fuzz 目标与 §14 清单同步。
- §4.4 L868 与 §10.6 L1255 已改为 compact 仅经 `decideGateLayer` 的 `sections.cheatCheck.computed` 两个分支（`not_reached`/`skipped_by_act_front`）录制，明确 `sections.actFrontGate.computed` 不含 compact；核对 `gate-layer.js` L189–L190/L266/L286–L298 与 `compactCheatComputed` L105–L119 一致。

### 8.4 非阻断项核对

已闭合：§4.8/§10.6 80,660 公式与「cheat 仍 5 态」写法（L993/L1253）；§7.1 删除 `evaluateFactorPreBuy` 的 `_factorMode` 分支描述（L1095，与 `BuyPointCheckService.js` L205–L245 一致）；§7.2 token 强转说明（L1114，`String(tokenAddress||'').toLowerCase()` 空串判定）；§3.5.4 方法名下划线（L814）；Q13 已签关闭并写入 `pvp`/`observe` 必出规则（L1406）；§10.7 非 JS oracle 例外（L1197）。仍余：§3.5.3 cap null 守卫简写（见 8.2 非阻断提示）；以及兄弟 spec 提交状态（`cheat-analysis` 工作区修正未提交、`point-type-routing`/`backtest-engine` 与 R1 冲突未同步）。

### 8.5 r2 复验结论

**FAIL（NEEDS-FIX）**。

| 项目 | 结论 |
|---|---|
| R1（T2 纯解析保真 + 运行时 Gate 0） | T2 纯解析保真部分闭合；运行时 Gate 0 **未闭合**：谓词 `key==='v1'` vs 现有 `gate0.rs`/兄弟 spec 的 `!== 'v2'`、入口后置 vs「先于 `resolveModules`」、错误码/文案 `GATE0_JEV_V1_MODULE_EXCLUDED` vs `JEV_V1_MODULE_EXCLUDED_BY_GATE0`/`BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`，且未处理 `gate0.rs` 双实现（spec L1053–L1074/§12.1；`gate0.rs`；`point_type_routing_spec.rs` L2280–L2345；`point-type-routing.md` L108/L411/L809/L1058；`backtest-engine.md` L186/L342） |
| R2（AF3/`actFrontRoute` 权威与归属） | 规格内容闭合（与 JS 核对一致）；待提交 `cheat-analysis.md` 工作区修正（HEAD 仍为重复版） |
| R3（prune/compact） | 已闭合 |
| 非阻断 | 已闭合，另留 §3.5.3 cap null 守卫文本建议与跨 spec 同步事项 |

建议下一步：先以书面裁定统一 R1 的 Gate 0 谓词/调用时机/错误码，并同步 `point-type-routing.md`、`backtest-engine.md`、`gate0.rs` 与测试（或明确新 API 替换关系）；同时提交已修好的 `cheat-analysis.md`。修正后只需定向核对 §5.3/§10.7/§12.1/§13 Q4 与兄弟 spec 指针，无需重审已闭合的 119 门判据、AF3 规则与 R3 fixture。

---

## 9. r3 定向复验（commit `85a6a19d`，sha256 `7c487073fff4709470bb0efc96bd5550307ad6885f281270eb4498ad9711b269`，1548 行）

复验范围：r3 对 R1 的重订（Gate 0 对齐已落盘 `gate0.rs` 的 API/谓词/时机/文案、删除旧自造 helper 名、可选 `resolve_strategy_pack_strict` 包装），并核对 R2/R3 与 r2 非阻断遗留。源代码与兄弟 spec：`rust/crates/richer-strategy/src/strategy/gate0.rs`、`strategy/mod.rs`、`src/lib.rs`、`tests/point_type_routing_spec.rs`、`scripts/...` 不涉及；`cheat-analysis.md` r3 `4dc690ed`；`point-type-routing.md`（HEAD `b8a4fe43`）；`backtest-engine.md`。

### 9.1 R1 复验：已闭合

1. **旧自造 helper 名已从 factor-checks 删除**：全文检索无 `gate0_check_modules`/`resolveStrategyPackStrict`/`GATE0_JEV_V1_MODULE_EXCLUDED`/`GATE0_EXCLUDED_JEV_V1_MODULES`/`Gate0V1Excluded`；仅保留与已落盘 `gate0.rs` 一致的 `GATE0_JEV_MODULES`、`BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`、`JEV_V1_MODULE_EXCLUDED_BY_GATE0`、`Gate0JevModuleViolation` 及 `collect_gate0_jev_module_violations`/`has_gate0_jev_module_violation`/`gate0_jev_module_error_message`/`assert_gate0_jev_modules_allowed`，可选 `resolve_strategy_pack_strict` 为纯包装名（见 L1087–L1092）。
2. **API/谓词与落盘实现逐项一致**（spec L1051–L1082 vs `gate0.rs` L18–L105）：
   - 导出常量/结构/4 函数签名（含 `pub key: Option<String>`、`PartialEq`、`pub value: JsVal`）与 `mod.rs` L50–L53、`lib.rs` L26–L33 的 re-export 一致；
   - 谓词=`JsVal::Object(entries)` 原序扫描，`name ∈ GATE0_JEV_MODULES` 且值 `!== 'v2'`（严格字符串 `"v2"` 放行）；`v3`/`null`/`1`/`["v1"]`/对象等全部收集违规；非对象/数组/nullish 返回空/`Ok(())`，与 `point_type_routing_spec.rs` L2280–L2345 全部断言一致（含 `[]`/`"x"`→Ok、多违规按自有键原序、`key` 字符串 Some/否则 None）；
   - 聚合文案精确匹配 `gate0_jev_module_error_message` 实际模板 `[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：\n  - ...` 及测试 L2342–L2344 样例；无另一错误码/第二套 helper。
3. **调用时机已统一**：spec §5.3 L1086/L1093 写死 `richer-engine` 启动与 `richer-backtest §2.7` 在 `resolve_modules`/纯 `resolve_strategy_pack` 之前调用 `assert_gate0_jev_modules_allowed`（回测映射 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`），与 `point-type-routing.md` L411/L809/L1058 及 `backtest-engine.md` L186/L342 的「先于 `resolveModules`、不解析 Jev 版本常量、不实例化 v1 链」一致。
4. **可选 strict 包装顺序已纠正**：spec L1087–L1092 规定 `resolve_strategy_pack_strict` 在 `strategyId` truthy 且 `deps.pack_row` 存在（读取无错）时**先**对 `pack_row.definition.prop("modules")` 调 gate，`Err` 优先于纯解析内的 `resolve_modules`/卖腿 debounce 等后段校验返回；通过后才委托原 `resolve_strategy_pack`；无 strategyId/pack 缺失/读取失败委托原函数；纯 `resolve_strategy_pack` 签名/行为不变（与 `pack.rs` 现有 `PackResolveDeps.pack_row`/`ResolvedStrategyPack` 字段匹配）。§13 Q4、§12.1/§12.2、§14 清单已同步为复用 `gate0.rs` 四函数、不新建第二份；§10.7 `runtime_v1_gate_table` 与 `gate0.rs`/既有单测对齐，并保留非 JS oracle 例外。
5. **T2 纯解析保真仍闭合**：E1 用例、`strategy_fixtures_parity` 不改；`resolve_strategy_pack` 内部不调 gate、不在内部拒绝 v1；依赖方向不变。

### 9.2 R2/R3 与 r2 非阻断复验

- **R2**：`cheat-analysis.md` r3 已提交 `4dc690ed`（工作区干净），§8.2 改为引用 `factor-checks.md §3.5` 并删除旧全文重复；§1 表、§8.4、§11/§12/§14 指针同步。R2 闭合。
- **R3**：仍闭合（§10.4 prune/rawHits、§4.4/§10.6 compact 两分支）；r2 提出的 §3.5.3 cap null 守卫已在 r3 补齐（L798–L801：`idlePct !== null`、`tpm3 !== null`、`thr3 !== null`、`buyMedian !== null`、`buyN/sellN/buyBnb/sellBnb/dd !== null`），与 `act-judge.js` L250–L320 一致。
- **非阻断遗留（不影响 PASS）**：
  1. 兄弟文档 `point-type-routing.md`（HEAD `b8a4fe43`，早于 r3）多处仍写旧 helper 名 `resolveStrategyPackStrict`/`gate0_check_modules`（L108/L121/L411/L778/L809/L842/L921/L1058/L1122/L1131）及旧「建议 Lead 同步 factor-checks Q4」措辞；其语义要求（∉v2/先于 `resolveModules`/`Jev v1 module excluded by Gate 0`）已与 r3 一致，且 `point_type_routing_spec.rs`/`gate0.rs` 已是权威实现。建议由 Lead 做一次文档名词清理（指向 `assert_gate0_jev_modules_allowed` / 可选 `resolve_strategy_pack_strict`），避免实现者按旧名找不存在符号；这不属于 factor-checks spec 内部阻断。
  2. `rust/crates/richer-strategy/src/strategy/gate0.rs` 与 `tests/point_type_routing_spec.rs` 当前在工作区为 untracked（尚未 commit）；spec 的「已落盘」引用在提交后才完整成立，派工/验收前需随实现提交入库。
  3. 行号小注：spec §3.5.4 `_actFrontFactorFromPrebuilt` 标 L696–L727，实际方法至 L729；不影响语义。

### 9.3 r3 最终结论

**PASS**。

| 项目 | 结论 |
|---|---|
| R1（T2 纯解析保真 + 运行时 Gate 0） | **已闭合**：单一 API 复用 `gate0.rs`，谓词 `!== 'v2'`、原序全量收集、精确文案、先于 `resolveModules` 调用、可选 strict 先 gate 后纯解析；旧自造 helper 名/错误码已删；与 `point_type_routing_spec.rs`/兄弟 spec 语义一致 |
| R2（AF3/`actFrontRoute` 权威与归属） | **已闭合**（`cheat-analysis.md` r3 `4dc690ed` 已提交引用） |
| R3（prune/compact） | **已闭合** |
| 非阻断 | 仅剩 `point-type-routing.md` 旧 helper 名词清理与 `gate0.rs`/测试文件提交状态两项文档/流程事项 |

后续派工前建议顺手完成上述两项非阻断清理；无需再对 factor-checks 的 119 门判据、AF3 规则与 fixture 设计重审。
