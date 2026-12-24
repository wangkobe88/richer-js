# QA 预审报告：M3 钱包画像与评分（`richer-analysis::wallet_*` / 离线画像 CLI）

- 审阅人：rm-qa（独立预审）
- 日期：2026-12-24
- 语义基线：commit `093732b3`（tag `rust-migration-base-20261224`）；已核对 `git diff 093732b3..HEAD -- src/services/{wallet-profile-builder,wallet-scorer,low-level-bad-action,tiny-level-bad-action,good-action}.js src/market-analysis/tpa-gate.js scripts/build-wallet-profiles.cjs scripts/wallet-profiles/lib/ scripts/shared/wallet-category.js` 为空
- 当前工作区 HEAD：`62ec1a40`（审阅期间工作区另有并行会话的 M3 未提交/未跟踪改动，语义基线文件未变）
- 审阅对象：`/Users/nobody1/Desktop/Codes/richer-js/docs/rust-migration/specs/richer-analysis/wallet-profile-scoring.md`（1307 行）
- 上游参照：`tpa-sell-gate.md`（§3.2.7 / O-2 / O-3）、`active-surface.md`、`gates/qa-m1-spec-review-T4b.md`（预审标准）、Lead 先行裁定（O-2/O-3 严格复刻、ll/tl 全迁记休眠、`mergeOfflineProfile` 纯函数保留、`bad_action_by_human` 显式注入并说明等价性、`HIGH_FREQ_THRESHOLD=200` 落点按 spec、JS quirk 逐位复刻且 divergence 标出）
- 方法：逐节对照 JS 源码（builder 395 行 / scorer 982 行 / low-level 147 / tiny 48 / good 129 / tpa-gate 1299 的画像面 / CLI 362 / lib 两文件 / wallet-category 17），独立运行零 DB/零网络 Node 探针（`/tmp/wp_qa/probe*.cjs`、`q3verify.cjs`），重放相关 `_test_*.cjs`，并核对现有 `rust/` 接口与 `rust/fixtures/analysis/tpa-sell/` 既有对拍资产；只写本报告，不改 spec/代码，不 commit。

## 结论摘要

| 对象 | 结论 | 一句话理由 |
|---|---|---|
| `wallet-profile-scoring.md` | **NEEDS-FIX** | builder/scorer/observable/TPA 消费/CLI 的算法、常量、公式与 Q 段数值主体经逐项探针核对准确（Q3 401 样例可完全复现），4 个相关 JS 单测基线全绿；但存在 **7 项 blocking**：Lead 裁定与 divergence 未落入 spec（OQ 仍开放/自相矛盾）、引用了不存在的 `richer-core::js_date` 且三处名称不一致、CLI `upsertProfiles` 重试次数 6→实际 3、`_getClient()` 无条件调用与 `trimWalletTicksBuffer` 返回计数口径遗漏、GlobalTickCache 状态机摘要含错误/漏分支、Q4 `computeZhuangRetail` 与 `computeZhuangRetailRatio` 两个 ratio 混写及 `tinyLevel` NaN 机制/测试锚事实错误、Q3/fixture 输入欠定且与既有 `tpa-sell` 对拍夹具重复未定归属。 |

> **实测要点**：builder 103/0、scorer 214/0、tpa-gate 29/0、daily-parse ALL PASS（26 检查），无基线红；`buildProfileFromTicks` 29 键、`mergeOfflineProfile` 29 键、`_packProfile` 30 键、`scoreV1` breakdown 12/5 键、`scoreTokenFromHolders` 14 键、`computeZhuangRetail` 19 键、`classifyHolderDetail` 5 键、`DEFAULT_PARAMS` 全量精确值均与 spec 一致；Q1/Q2/Q4/Q5/Q6 的绝大多数数值例逐值复测一致（差异见 §2/§3）。

---

## 0. 本次实测与探针记录（可复现）

### 0.1 基线 JS 单测重放（零 DB）

| 测试 | 实测 | spec 对照 |
|---|---|---|
| `node test/_test_wallet_profile_builder.cjs` | `103 passed, 0 failed`（390 行） | §1.2/§10/§13.2 一致 |
| `node test/_test_wallet_scorer.cjs` | `214 passed, 0 failed`（649 行） | 一致 |
| `node test/_test_tpa_gate.cjs` | `29 通过, 0 失败`（424 行） | 一致 |
| `node test/_test_daily_parse_summary.cjs` | `ALL PASS`（26 检查；实测用脚本真实文案 `万 wallet` 喂 `parseWalletProfilesRun` → `{cache_source:'fresh', rows_scanned:1234567, threshold:3, high_freq_found:12345, tp_tokens:8901, tp_hit:7654, hf_profiles:12345, upserted:12345}`） | §10 L1162 写「未在本轮重跑」，实测可跑且绿（见 §2-B6） |

导出面实测：builder 15 项（4 函数 + 11 常量）、scorer 15 项（含 `isSniperLikeProfile` 别名）、low-level/tiny/good 均与 §1.1 一致；`DEFAULT_PARAMS` 逐键精确值一致且未冻结；`STRATEGIES = {v1}`。

### 0.2 独立 Node 探针（实测反例与锚）

| 探针 | 实测结果 | spec 对照 |
|---|---|---|
| Q1 桶边界/特殊值 | `[0.0003,0.0004,0.019,0.02,0.199,0.2,0.799,0.8]` → dust/tiny/tiny/small/small/medium/medium/big；NaN/Infinity→big，-Infinity/-0→dust | §3.2/§8 Q1 一致 |
| Q1 per-token 桶例 | `rawTotal=2, big=1, small=1, largeTradeCount=1, effectiveTradeCount=2, effectiveTokenCount=1, lowRatio=0.5, lowTinyRatio=0`；`totalBnb` 精确 `2.0500999999999996`（spec 写 2.0501 为显示舍入） | 一致（显示舍入见 §3） |
| Q1 FIFO/AVG | 平手 `avg=1,med=1`；偶数 `avg=20,med=30`；先卖/未平仓 `0/null`；6 笔聚合 `agg=4, avg=0.15`；恰 5000 `agg=2`，4999→1 | §3.3.4/§3.3.5 一致 |
| Q2 bad_action/Tier2 全表 | `{early:2,badBuy:1,badSell:5,crash:6,tier2:2,badCount:6,badAction:true,bb:0.5,bs:0.8333333333333334,tier2Ratio:0.2,eff:10,effTok:3,large:6}`；无 flashCrashPeriod→0；非 wash→0；firstTickTime 0/NaN/ISO→0；plain object tpMap→0 | §3.3.6/§8 Q2 一致 |
| Q2 三特性 | ll `{"buy":{"0.6":{"early":2,"bad":2}},"sell":{"1":{"crash":1,"bad":1}}}`；dup 阈值 `[0.6,0.6]` 单笔→`early:2,bad:2`；tiny `0.2/0.2`；good `2/4`；merge 双侧多出对侧键；单侧返回原引用；双空 null | §4/Q2 一致 |
| Q2 merge 哨兵/冻结/字符串 | 哨兵文案逐字命中；冻结抛 `Cannot add property tier2CrashBlockSellCount, object is not extensible`；`totalBnb:'2'+'3'` → `"23"`；`merge({},{})` 输出缺 `rawTotal/tokenCount/...`（undefined 省略） | §3.4/§3.5/§8 Q5 一致 |
| Q3 bucketOf/64 桶 | `0x0000…`→8、`0x1111…`→8、`0xaaaa…`→56、`0xffff…`→56、真实 GMGN 路由 `0x1de460f363af910f51726def188f9004276bf4bc`→9；1000 合成址分布 `min=4,max=27,zero=0` | §7.2/Q3 一致 |
| Q3 401 样例 | 以 `token=['A','B','C'][i%3]`、`block_time=T0+i*700ms`、`side=i%5===0?'sell':'buy'`、bnb 规则、额外 `A sell1.25@T0+20000@blk777` 复现**全部**数值：full `{raw:3,tick:401,total:65.36149999999994,agg:162,avg:0.40346604938271563,buy:320,sell:81,large:1,eff:25,effTok:3,buckets:{total:3,dust:0,tiny:0,small:0,medium:2,big:1},avgHold:107,medHold:143,bad:5,badBuy:3,badSell:2,early:5,crash:2,tier2:1,tier2Ratio:0.04,bb:0.6,bs:1}`；cut200 `{total:65.36149999999998,agg:165,avg:0.3961303030303029,bad:5…}`；cut137 `{total:65.3615,agg:165…}`；cut399 `{agg:164…}`；4seg `{tick:401,total:65.3615,agg:169,avg:0.3867544378698225,bad:5,tier2:1,buckets:{total:3,dust:0,tiny:0,small:0,medium:3,big:0},medHold:36,firstSeen:T0}` | 数值全对；**但 spec 未写 `i%3` 与 700ms 间隔**（见 §2-B7） |
| Q4 曲线/恶意 cap/两侧独立/偶发豁免 | vol `[0,0,0.415,0.869,1.284,1.738,2,2]`；avg `[0,0,0.699,1,1.301,1.699,2,2]`；cap 锚点 0.4499→不触发 4.25、0.45→3.2/ramp、0.5→2.933、0.6→2.4/mid、0.7→1.6、0.765→1.08、0.8→0.8/high、0.9→0.533、0.95→0.4/severe、1.0→0.24；`badBuy3/10+badSell10/10`→eff 1.0 side sell score 0.24；`badBuy1/100+badSell5/10`→2.933；incidental 边界 0.03/0.0301/0.7999/0.8/tok399/39.99/49 全与 spec 一致，score 4.073 | 一致 |
| Q4 lowVol/Tier2 | lowVol 0→1.6、0.6→1.8、1.2→2.0、2→2.114、4→null、-5→1.6 未压、Inf→null；Tier2 ratio 0.05→3.91、0.3→2.338、0.5→1.7、1.0/1.1→1.275、0.049→4.25、count10→3.825、count20→3.485、count100→2.338、count9→4.25、ratio0.01+count20→4.25、双乘→3.206、ratioNaN→0.30、countNaN→0.55、ratio-1→4.25 | 一致 |
| Q4 ll/tl/ext/human/lowFloat | ll 0.4；键 '0.5' 不读 4.25；ll 大户豁免 4.073；基线已 cap 0.24 时 ll 不重压（保持 0.24）；tl 15/13→tlEff 0.8667 ceiling 1.1；tlCand 9 不压；**`early:NaN` 实测 `tlEarly=NaN||0=0`、tlCand=0（不是 NaN）**；lltlExt hit 1.2（eff .75 cand 12）、no-hit 4.25、guarded 0.4（ceiling 1.2）、默认 null；human cap 大小写/空/ null/sniper/creator 全一致；lowFloat 12/null/NaN/'5'/-1/prev 1.5/prev null/prev=null 全一致 | 主体一致；tl NaN 机制错（§2-B6） |
| Q4 zhuang/ratio/aggregate/stfh | 标准样例 19 键逐值一致；**加 retail 的 zr2 实测 `ratio:0.6`（30/50），`computeZhuangRetailRatio(zr2)=1`**；`computeZhuangRetailRatio` null/{}/pure→Infinity/NaN→Infinity/'10','5','5'→5.5；aggregate all/top/tie/NaN/负 floatPct/topN -1/walletScore null 全一致；stfh creator 1.5/fallback 抬升 1.5 且 fallbackCount 1/空数组/无 walletScore/undefined 抛错/null 抛错全一致 | 标准一致；**Q4 L1090 `ratio=1.0` 混写**（§2-B6） |
| Q5 NaN/Inf/字符串/异常 | `firstSeenMs` undefined 首行→NaN；'bad' 时间→avg/med/NaN；`toFixed` 四边界 `2.337/0.123/0.500/-0.500`；`scoreProfile totalBnb:'80'`→`totalBnb.toFixed is not a function`；`fallbackScore:'3'`→`p.fallbackScore.toFixed is not a function`；partial tier2→`Cannot read properties of undefined (reading '0')`；`badBuy/early=Inf`→eff NaN、cap 0.24、ramp、sell；`badBuy1/earlyInf`→eff 0 不 cap；`applyLowFloatPenalty(prev:{totalScore:null})` 返回 `{totalScore:null,lowFloat}`（无 penalized 键）；`scoreTokenFromHolders walletScore:null`→`Cannot read properties of null (reading 'strategy')` | 一致（tl NaN 机制见 §2-B6） |
| TPA 消费面 | `_packProfile` 30 键/键序、199 保留/200 置空、空 built 回落；`_normalizeTokenProfile` 非法时间→NaN（JSON null）、0 值保留；`_buildProfileFromTicks` align（3000: early2/bad2；1500:1/1；0 跳过:3/2）；`setWalletTicksIndex` 4 行→n=4/w=4/t=3，空回 null；`trimWalletTicksBuffer` 钱包2行+token2行各裁→`{rows:2,wallets:1}`（**token 删行未计入**）；内存窗口严格开区间 T0/T0+2000 仅取中间；`_buildHoldingFactors` 0/null；`_gmgnShareStats` 66.67/缺 map null；`_collectTopHolders` 排序与 gmgn 剔除；cache 负差命中返回 `{...profile,address,netTokens}`；`_getClient` 本体抛错时缓存命中也会失败（L1085 无条件调用）；`_getClient=()=>throwingClient` 缓存命中零 `.from`；O-3 `walletScore:null` + 内存索引 + token 缓存预填 → `{status:'fail', reason:"Cannot read properties of null (reading 'strategy')"}`；`_computeWalletProfile(...,{collectBreakdown:true})` 二次缓存命中返回 `{profile:{...30键}, breakdown, address}`（wrapper 被缓存） | 主体一致；三处契约/quirk 缺口见 §2-B4/§3 |

### 0.3 跨切片既有资产核对（重要）

- `rust/crates/richer-core/src/` 实测无 `js_date` 模块、无 `parse_to_ms`/`to_epoch_ms`；实际存在的是 `richer-core::js`（`js_is_truthy`/`js_number_parse` 等）、`richer-core::jsnum::{to_fixed, to_fixed_to_f64, round, log10, number_to_string, truthy, JsValue}`、`richer-backtest::time_iso::{js_date_parse_ms, js_date_value_ms}`；并行会话在 `richer-analysis` 未跟踪文件里已落 `jstime::{date_parse_ms, date_parse_value, date_ms_of, to_iso_string}` 与 `jsutil::{JsVal, to_num, js_add, truthy, to_fixed_num, ...}`（`lib.rs` 已挂 `pub mod jstime; pub mod jsutil;`）。spec 三处引用的 `richer-core::js_date::parse_to_ms` / `js_date (parse_to_ms)` / `js_date::to_epoch_ms` 及 `richer-core::js_value` 均不存在。
- `richer-analysis/Cargo.toml` 已含 `richer-core`/`richer-strategy`/`serde`/`serde_json`/`indexmap`，依赖声明可行。
- 既有 `rust/fixtures/analysis/tpa-sell/tpa-gate.json` + `scripts/rust-parity/m3-tpa-sell-harness.cjs` 已覆盖本 spec §6 的绝大部分 TPA 画像/缓存/索引面（真实 builder/scorer）：
  - `tpa_gate_helpers`：`_packProfile`（full/empty/199/200/nullish）、`_normalizeTokenProfile`（null/空/全量/坏日期/空串/顶层空回落）、`_buildHoldingFactors`、`_gmgnShareStats`、`_collectTopHolders`（含 gmgn/max）、`_computeFloatStats`、构造校验、**`helper_cache_eviction_200001_clears`/`199999_stays`（以预填桩 Map 触发 200000 清表，无需小 cap 注入）**；
  - `tpa_gate_index`：`setWalletTicksIndex` 形状/告警/空清空、`init/ingest`、`trim` 全套（含 **`index_trim_wallet_and_token_rows_B9`/`index_trim_token_only_rows_B9`**、timestamp 优先/空行）、`destroy`；
  - `tpa_gate_align`：builder 桩下的 `_alignClassifiedAsOf` + `largeTradeBnb`（注明「不冒充 O-2 builder 真值」）；
  - `tpa_gate_evaluate`：真实 builder/scorer 的 `eval_assess_c2`、`eval_live_buffer_c3`、`eval_insufficient_D1`、**`eval_fail_walletScore_null_O3`**、`eval_gmgn_exempt_D3`、`eval_conviction_default_D4`、`eval_conviction_disabled_D4b`、`eval_top5_summary_D5`、`eval_wallet_history_e2e`、`eval_cache_negative_delta_hit` 等；
  - `tpa_gate_db`：`preloadRecentWalletTicks` / `preloadTokenProfiles` / `prewarmTokenProfiles` / `_fetchWalletTicks` / `_fetchWalletTicksBatch`（DB 与内存）/ `_queryTokenProfileChunk` / `_fetchTokenProfiles` 全分支（假 supabase + 零 DB 断言）。
- 本 spec §11 fixture 11 与 W5/W7 与上述资产大面积重叠，但 spec 未声明归属/复用（见 §2-B7）。

---

## 1. 已核对一致（无需修改的部分）

1. **范围/文件行号/导出**：§1.1 十项文件的行号范围、导出清单、`scripts/build-wallet-profiles.cjs` 各阶段行号、`tpa-gate.js` 各方法行号逐项与源码一致；`ledger.json` 缺 5 个 services 文件条目、`test-matrix.json` 两条 `pending-triage`（actual L4306-4323）与 spec 一致；目标 JS 文件相对基线零 diff 属实。
2. **常量**：`DUST/TINY/LARGE/MEDIUM_BNB`、`BAD_BUY_BNB=0.1`、`BAD_SELL_BNB=0.02`、`TIER2_SELL_LO/HI=0.6/2.0`、`BAD_BUY_EARLY_MS=60000`、`BAD_ACTION_RECENT_MS=86400000`、`HOLD_PAIR_MIN_BNB=0.4`、`AVG_AGG_GAP_MS=5000`、类别数组、`DEFAULT_PARAMS` 全量精确值、三观察 `DEFAULT_CONFIG`、`HIGH_FREQ_THRESHOLD=200`、`ZR_*` 阈值均 Node require 实测一致。
3. **builder 算法**（§3）：参数解包/默认值/`!= null` 语义、`Number(x)||0`、`new Date(x).getTime()` 数字/ISO/null/undefined/非法串/数字串行为、per-token maxBnb 桶、FIFO 配对（≥0.4、先 buys 后 sells、稳定排序、NaN 时间、上中位、`Math.max(0...)`）、AVG 意图聚合（`<5000`、方向/跨 token、稳定序 buys 先于 sells）、bad_buy/bad_sell/Tier2 全分支与中性类、中性类整 token 跳过（含 Tier2）、派生比率/字段、29 键键序均与源码与探针一致。
4. **mergeOfflineProfile**（§3.4）：哨兵文案、tier2 缺失写 0 且污染入参、冻结 TypeError、13 标量累加（含字符串拼接/`||0`）、offline 独占字段、`minIgnoreNull`、`badAction` 或、比率重算、29 键键序与缺字段 undefined 语义全部实测一致。
5. **三观察特性**（§4）：low-level/tiny/good 的入口校验、阈值键 `String(s)`、先建 token 条目再判 side、中性类跳过、`age∈[0,60000)`、`bnb>=thr`、重复阈值双计、空/非数组阈值、`enabled:false→null`、plain-object tpMap、merge 单侧原引用/双缺失 null/双侧键不对称（buy 多 crash、sell 多 early）与 good 四键合并均一致。
6. **scorer 算法**（§5.1-5.9, §5.11-5.14）：`scoreProfile` dispatch/浅合并/错误、fallback 分支 5 键/`approx:true`、四维/log 曲线/`toFixed(3)`、两侧独立 `effBadRatio` 与 `hasDenom`、`dim3=0`、恶意 cap 分段线性与锚点/`reason`/`side`、incidental 豁免边界与 detail、ll/tl 硬编码键与大户豁免、lltlExtended 守卫与 detail、lowVol 插值、Tier2 顺序双乘/NaN 兜底、human cap 与 sniper/creator、`badExemption`、classifyHolder 四桶优先级/`_bucketTotal`/恰线、zhuang 聚合权重/ratio/balance/minZR/gapZR、`computeZhuangRetailRatio` 的 Infinity/字符串、`applyLowFloatPenalty`、`aggregateTokenScore` 的 all/top/稳定排序/slice 语义、`scoreTokenFromHolders` 写回/creator 1.5/fallback 计数/14 键键序——除 §2-B6 指出的示例/机制问题外，实现判据与输出结构均准确。
7. **TPA 画像消费面**（§6）与 **tpa-sell-gate §3.2.7/O-3 交叉一致**：`_normalizeTokenProfile`/`_packProfile`(30 键顺序)/`_buildProfileFromTicks`(cachedOnly+align+largeTradeBnb)/`_fetchWalletTicks(Batch)`(开区间/100 批/guard 200/error throw/memory)/`_computeWalletProfilesBatch`(cache/预热/build/pack/回填/clear)/`_computeWalletProfile`/`_fetchAndBuildProfile`/`_computeHolderMetrics`/`_computeWalletScores`/`_buildHoldingFactors`/`_gmgnShareStats`/`_collectTopHolders`/`_isGmgnUser`/`_computeFloatStats`/`setWalletTicksIndex`/`ingestWalletTick`/`trimWalletTicksBuffer`/`preloadRecentWalletTicks`/`preloadTokenProfiles`/`prewarmTokenProfiles`/`destroy` 的字段、顺序、公式、缓存 TTL 语义（diff<ttl、负差命中、ttl=0、clear 时机）与 `walletScore:null` → fail-open 均与 JS 一致（缺口见 §2-B4）。
8. **离线 CLI**（§7）：参数解析/校验、常量（64 桶、TOKEN_BATCH 100、UPSERT_BATCH 200、MAX 2000 万、PROGRESS 100 万）、`bucketOf` 哈希（`|0`/UTF-16/INT32_MIN）、`walletKey`、`makeVisitor` 过滤与护栏、`fetchTokenProfiles`/`normalizeTokenProfileRow`、阶段1-5 流程、spill 7 列格式与背压、`data_through` 按阶段2消费 ticks 现算 maxBt（初值 0→1970）、三特性挂载（顺序 low/good/tiny）、dry-run/resume/checkpoint/清理、输出协议行（被 `parse.js` 泛化正则锚定，实测解析通）均与源码一致（错误/遗漏见 §2-B3/B5，`upsertProfiles` 重试次数例外见 §2-B3）。
9. **停用依赖隔离**（§9）：目标文件 require 面仅 builder/scorer/low/good/tiny/wallet-category/tpa-conviction/fs-libs，不依赖 narrative/Jev/OPB/GMGN API/gang；`gmgnFilter` 仅内存配置；`gmgn_wallet_profiles` 与画像/评分无数据流；三表边界与「不迁 DB/migration」正确。
10. **事故反证**（§10）：T266 缺 `block_time`/NaN 行为、两侧独立取大（1.0 非 0.65）、阈值重定、负 age 排除、大户偶发收紧、hold flat、BSC 2.2 已删均与源码/探针一致。
11. **Q 段数值例**：Q1/Q2/Q4/Q5/Q6 全部可复测的数值例逐项与 JS 一致（Q3 401 全部一致，但需补生成参数；见 §2-B7；例外见 §2-B6）。

---

## 2. Blocking 缺口（须修正后再派 rust-dev / 录制 fixture）

### B1. Lead 裁定与 divergence 未落入 spec，OQ 仍开放/自相矛盾

- **位置**：§12.1 L1206/L1218、§13.3 L1282、§14 L1290（HIGH_FREQ 落点）；§14 L1291（ll/tl 范围）；L1292（merge 变异/冻结/字符串）；L1294（NaN/强制类型）；L1295（`_badActionByHumanSet`）；L1299（O-3 `walletScore:null`）；L1305（undefined 键）；§5.10 L633-645 / §12.1 L1230（显式注入）。
- **问题**：
  1. **HIGH_FREQ_THRESHOLD 落点自相矛盾**：§12.1 默认写在 `richer-analysis/src/wallet/mod.rs` 且标注「暂此，见 O-2」，另一行又列 `richer-core/src/wallet_category.rs?` 可选；§14.2 L1290 建议放 `richer-core`；Lead 裁定「落点按 spec」但 spec 没有唯一落点。须钉死一处（建议 `richer-analysis::wallet::HIGH_FREQ_THRESHOLD`，单点引用并同步 `tpa-gate` 引用说明；若放 core 则同步 `tpa-sell-gate.md`）。
  2. **ll/tl 观察特性**：§14.3 L1291 仍写「须用户/Lead 裁定 A/B/C」，而 Lead 已裁定 A（按 JS 全量迁移纯函数/cap/CLI 输出字段，不删，记录休眠）。正文 §4/§6.5/§9 虽按 A 描述，但须在 §14.3 记录裁定、删除待定措辞。
  3. **`walletScore:null`（O-3）**：§14.11 L1299 仍列「或修正为跳过评分（+divergence）」，与 Lead 裁定「严格复刻 JS quirk（不修 JS）」冲突；须改为锁定 `mergeConfig` → `evaluate` 抛 `Cannot read properties of null (reading 'strategy')` → `{status:'fail'}` fail-open 并引用既有 fixture `eval_fail_walletScore_null_O3`。
  4. **JS quirk 与 divergence**：§14.4/§14.6/§14.17 仍待裁定；Lead 已定「默认逐位复刻，需 divergence 标出」。spec 没有 divergence 清单/ID，`mergeOfflineProfile` 纯返回不改入参（JS 会写 `o.tier2CrashBlockSellCount=0`，冻结对象抛 TypeError，字符串字段 `+` 拼接）、typed 路径无法表达的字符串/对象强制类型、Value 入口是否复刻 `.toFixed is not a function` 等必须逐项声明「bit-exact / Value-layer jsOnly / 注册 divergence.json（`DIV-M3-WALLET-*`）」；否则实现者/QA 无法判定验收口径。
  5. **`bad_action_by_human` 显式注入的等价性论证缺失**：§5.10/§14.7 只说「改显式注入」，未成段说明等价性。须明确：同一评估调用链内 `scoreV1` 与 `classifyHolderDetail`/`zhuangSubtype`/`computeZhuangRetail` 传入同一快照 `Option<&HashSet<String>>`；`Some(空集)` ≡ JS 空 Set（`loaded:true`、无命中）；`None` ≡ JS `null`（`loaded:false`、fail-open）；地址精确大小写匹配；sniper-like（tc≥300 非 creator）与 creator 豁免保持不变；TTL/DB 刷新留在 `load/maybeRefresh` 桩（Clock 注入，纯函数不取钟、不碰 DB、不默认加载），现役无调用方/无 tags 数据 → 默认 `None` 等价于生产现状。
  6. **O-2 台账**：§1.2 L70/§14.1 L1289 的「需 Lead 落 ledger 条目」按 Lead 裁定改为「Lead/PM 后补，不阻塞实现」流程项即可。
- **要求**：更新 §14 各项为「已裁定」记录（附裁定来源/日期），新增「Divergence / jsOnly 登记表」（含是否写入 `divergence.json`），补 `bad_action_by_human` 等价性小节；`HIGH_FREQ_THRESHOLD` 唯一落点写死并同步 §12.1/§13.3/§14.2/§1.1。

### B2. 时间依赖引用了不存在的 `richer-core::js_date`，且三处名称不一致

- **位置**：§0.3 L31（`js_date::parse_to_ms(Value)`）、§12.1 L1221（`richer-core::{..., js_date (parse_to_ms), js_value}`）、L1227（`js_date::to_epoch_ms`）、§14.8 L1296（`js_date`）。
- **JS/仓库事实**：
  - 仓库无 `richer-core::js_date` 模块，无 `parse_to_ms`/`to_epoch_ms`；也无 `richer-core::js_value`（实际是 `richer-core::js` + `jsnum::JsValue`）。
  - 实际可用实现：并行会话已落（未跟踪）`richer-analysis/src/jstime.rs::{date_parse_ms, date_parse_value, date_ms_of, to_iso_string}` 与 `jsutil.rs`（`JsVal`、`to_num`、`js_add`、`truthy`、`to_fixed_num`…），`richer-backtest::time_iso` 另有 `js_date_parse_ms`/`js_date_value_ms`。
  - 语义核对：本模块需要 `new Date(x).getTime()` 语义（Number→TimeClip 截断、null→0、undefined→NaN、Bool→0/1、String→Date.parse）与 `Date.parse` 字符串语义（ISO→ms、非法串/纯数字串→NaN）；实测 `Date.parse("1758500000001")===NaN`、`new Date("1758500000001").getTime()===NaN`、`new Date(null)=0`、`new Date(undefined)=NaN`、`Date.parse(0)=946656000000`（注意 `classified_at=0` 因 `||` 成 falsy 不走 parse → null）。`jstime::date_ms_of` 的 Number/Null/Bool/Undefined/String 分支与之一致（`date_parse_value` 对 "$jsNumber" 编码的字符串会走 num_str→num_str 对 `1758500000001` 仍 NaN）。
- **正确期望**：§0.3/§12.1 统一改为引用实际接口（建议 `richer-analysis::jstime::{date_ms_of, date_parse_value}`；`richer-core::js`/`jsnum::JsValue` 负责 Value/truthy/数值；或明确哪些 helper 需下沉 `richer-core` 并列为前置切片任务），删除 `js_date::*(...)` 与 `to_epoch_ms`。同时 O-8 必须裁定「ECMAScript Date 文法范围」：至少生产形状（ISO `...Z`/`±hh:mm`/数字 ms/null/undefined/非法串/纯数字串）写进 fixture，`jstime::date_parse_ms` 现实现为 ISO-8601 子集（不含旧式 `"Mon, 01 Jan 2026..."` 等 V8 legacy 文法），须写明是否作为 divergence。

### B3. 离线 CLI `upsertProfiles` 重试次数写错（6 → 实际 3）

- **位置**：§7.2 L1004。
- **现文**：「`upsertProfiles`（L168-182）：`wallet_offline_profiles.upsert(batch, {onConflict:'address'})`，批 200，`queryWithRetry` 默认 6 次。」
- **JS 事实**：`scripts/build-wallet-profiles.cjs:177` 为 `await queryWithRetry(async () => {...}, 3);`，同文件 L167 注释「重试 3」；`queryWithRetry(fn, maxRetries=MAX_RETRIES=6)` 中 3 = 最多 3 次尝试（attempt 1/2/3，失败间退避 `1000ms`、`2000ms`）。对照 `fetchTokenProfiles`（L141）确实省略第二参用默认 6（退避 1/2/4/8/16s）。
- **正确期望**：改为「批 200，`queryWithRetry(..., 3)`（3 次尝试，退避 1s/2s）」；`fetchTokenProfiles` 保留「默认 6 次」。CLI 重试/失败 fixture 须按 3 次录制。

### B4. TPA 画像接口契约精度：`_getClient()` 无条件调用、零 DB 夹具表述、`trimWalletTicksBuffer` 返回计数口径

- **位置**：§6.6 L937-948、§6.7 L960、§6.1 L886、§11 fixture 11 L1192。
- **JS 事实**：
  1. `_computeWalletProfilesBatch` 第一行 `const supabase = this._getClient();`（`tpa-gate.js:1085`）**在任何缓存判断之前无条件调用**。实测：若把 `_getClient` 本体覆写为 throw，`_computeWalletProfilesBatch` 在缓存全命中也立刻抛错（`Error: should not touch`）；若 `_getClient = () => throwingClient`（对象，其 `.from()` 抛错），缓存命中直接返回缓存结果、零 `.from` 调用。`_test_tpa_gate.cjs` C1-C3 及 `m3-tpa-sell-harness.cjs` 的 `tpaGate.service` 均为后式打桩。spec §11 L1192 写「（零 DB，`_getClient` 抛错）」会被读成前者，与正确打桩/JS 契约矛盾；§6.6 也未说明「缓存全命中仍需调用 `_getClient()`，只是不触 `.from`/ticks/token_profiles」。
  2. `trimWalletTicksBuffer` 返回 `{rows, wallets}` **只统计钱包索引**：钱包循环 `removedRows += removed`；token 索引循环只 filter/删条目，`kept.length` 变化不计入 `removedRows`/`removedWallets`（`tpa-gate.js:531-554`）。实测：钱包 2 行裁 2、token 2 行裁 2 → `{rows:2, wallets:1}`；钱包无删仅 token 有删 → `{rows:0,wallets:0}`（`_tpa_gate.cjs` B9 与既有 fixture `index_trim_token_only_rows_B9` 同证）。`tpa-sell-gate.md` §3.2.2 已记录该点（其 QA B9），但本 spec §6.7 L960 只写「`_tokenTicksPreloaded` 同 cutoff 同规则；`_liveTicksBufferStartMs=Math.max(...)`；`_liveTicksTrimmedRows += removedRows`；返回 `{rows, wallets}`」，未写 token 删行不计入、`_liveTicksTrimmedRows` 也只加钱包删行；W5 实现若把 token 删行计入，会与既有 fixture 冲突。
- **正确期望**：
  - §6.1/§6.6 明确 `_getClient()` 顶部无条件调用（Rust trait 提供者按此语义：即使全命中也要可取得 client；或显式登记为 divergence 并改 lazy——默认不优化）；§11 L1192 改为「零 DB：`_getClient` 返回桩 client（其 `.from()` 抛错/计数为 0）」，并引用 `_test_tpa_gate` C1-C3 与既有 `tpaGate.service` 零 DB 约定。
  - §6.7 明确返回 `rows`/`wallets`/`_liveTicksTrimmedRows` 仅计钱包索引，token 索引同窗裁剪但不计返回；并引用既有 `tpa-sell` fixture `index_trim_wallet_and_token_rows_B9` / `index_trim_token_only_rows_B9` 作为对拍锚。

### B5. GlobalTickCache 状态机摘要含错误/关键分支遗漏，CLI 边缘行为未写

- **位置**：§7.3 L1021（数据面摘要）、§0.1 L21（时钟例外清单）、§7.2 L1002（visitor）。
- **JS 事实**（`scripts/wallet-profiles/lib/tick-data-cache.js` 全文已读）：
  1. 「MISS（无文件/损坏/columnsTag 漂移/DB 空/DB 比 cache 旧）全量拉」**不正确**：损坏（gunzip CRC/JSON.parse/流 error）发生在读路径 `_streamOnly`/`_staleRewrite` 旧行读，处理是 `_dropCache()` 后 **throw**（`global tick cache 读失败已删除，请重跑: <msg>`），不是当次 MISS 重拉。MISS 触发实际为：data 文件缺失、meta 缺失/非法（`Number.isFinite(maxId)&&Number.isFinite(rows)` 失败）、**size 不匹配**（`meta.gzipBytes !== stat.size`）、`columnsTag` 漂移、`dbMax === null`（DB 空）、`dbMax < meta.maxId`（表回缩）；缺一项都会影响 CLI 行为。
  2. **`dbMaxId()` 调用失败（网络错误）→ 不重拉、保守 `_streamOnly` 复用缓存**（打日志 `max(id) 校验失败(...)，保守用缓存`）；spec 完全未提。
  3. STALE 两阶段失败语义不对称：旧行读阶段失败（损坏或 visit throw）→ `_dropCache()` + throw；增量阶段失败 → 只清 tmp、**保留原 cache** 再 throw；spec 只写「读路径损坏删 cache 后 throw」。
  4. **JS quirk**：`forEachTick` 两处 `_fullFetch` 调用（`dbMax == null` L153、`dbMax < meta.maxId` L159）**省略了 `columnsTag` 参数** → 写出的 meta `columnsTag:null`；下一次运行 `meta.columnsTag !== columnsTag` → 判漂移 → 再删再全量重拉一次。仅这两条分支有该行为（初始无缓存 L126 与漂移分支 L134 传了 columnsTag）。Rust 若逐位复刻须保留，否则登记 divergence。
  5. 其他：`meta` 写入 `savedAt: new Date().toISOString()`、日志耗时均用 `Date.now()`（§0.1 例外清单未列 `tick-data-cache.js`；`prewarmTokenProfiles` 也返回 `Date.now()` 差值）；`onPageGap` 在每页尾及 `_streamRead` 每 2000 行调用（spec 只写每页尾）；`_fullFetch` 的 `maxId` 仅由 `Number(row.id)` 有限值更新。
  6. CLI 边缘（§7.2）：`makeVisitor` 对 `block_time` 非法（`btMs=NaN`）时 `sinceMs != null && NaN < sinceMs` 为 false → **行通过 `--days` 窗**进入阶段1/2（与「窗过滤」字面易误读）；阶段2 spill 用 `JSON.stringify([...])`，`undefined` 字段变 `null`，阶段4 读回后 `new Date(null)=0` 而非 `new Date(undefined)=NaN`；`maxBt` 初值 0，负时间戳不会更新（保持 0 → `data_through` 1970）；`arg()` 把 `--dry-run false` 解析为 value `'false'` 并使 DRY_RUN=false（仅 true 或 `'true'` 生效）。这些影响 CLI 逐位对拍，至少须列出 quirk 或范围声明「以 JS 源码为 oracle，摘要仅导航」。
- **正确期望**：按上述重写 §7.3 数据面（MISS 触发集/读损坏 throw/dbMaxId 失败保守 stream/STALE 两段失败/columnsTag=null quirk/onPageGap 节律/meta savedAt），把 `tick-data-cache` 与 `prewarmTokenProfiles` 的 Date.now 写入 §0.1 例外清单；在 §7.2 补 `makeVisitor` NaN 过窗与 spill JSON null 化 quirk（或显式登记 divergence）。

### B6. 规范表数值/机制与测试锚事实错误（会被 fixture 当 oracle）

| 位置 | 现文 | JS 实测／源码 | 正确期望 |
|---|---|---|---|
| §8 Q4 L1090 | `computeZhuangRetail` 标准样例「加 retail 50/3 → `ratio=(30+20)/50=1.0, minZR=2, gapZR=-1`」 | `computeZhuangRetail(zr2)` 返回 `ratio: 0.6`（`acc.zhuang/Math.max(acc.retail,0.01)=30/50`）；`1.0` 是 `computeZhuangRetailRatio(zr2)=(30+20)/50`（`zr2` 的 retail 持有人为 `{floatPct:50,score:3,tokenCount:300}`，sniper→retail）。完整 zr2：`{retailPct:50,newWalletPct:20,zhuangPct:30,neutralPct:0,zhuangDustPct:30,zhuangBigPct:0,ratio:0.6,balance:0.75,holderCount:3,zhuangScore:2,retailScore:3,newWalletScore:1,neutralScore:null,minZR:2,gapZR:-1,zhuangScoredCount:1,retailScoredCount:1,newWalletScoredCount:1,neutralScoredCount:0}` | 分开写：`zr2.ratio=0.6`；`computeZhuangRetailRatio(zr2)=1.0`（`minZR=2,gapZR=-1`）；补零售持有人 `tokenCount:300` 与完整对象 |
| §8 Q5 L1114、Q4 L1086 | `tinyLevelBadAction` 计数 NaN → `tlCand` NaN → `NaN>=10` false → 不压 / 「tl NaN → `NaN>=0.8` false → 不压」 | `tlEarly=(...early)\|\|0`、`tlCrash=(...crash)\|\|0`、`tlBad=(...bad)\|\|0`：NaN 字段经 `\|\|0` 归 0 → `tlCand=0`、`tlEff=0`、`0>=10` false；`tlEff` 为 NaN 只可能由 `Infinity/Infinity` 等算出（此时 `NaN>=0.8` false 也不压） | 改为「NaN 字段经 `\|\|0` → 0 → tlCand=0；输出同 4.25 不压；`eff/Inf` 情形才得 NaN 也不压」 |
| §10 L1160 | `_test_wallet_profile_builder.cjs`「未测：… `effectiveTokenCount` …」 | 该测试 L115 `eq(p.effectiveTokenCount, 1, ...)`、L340 `eq(m.effectiveTokenCount, 40, ...)` 明确断言 | 从未测列表删除 `effectiveTokenCount`（并在已锁内容补两句） |
| §0.1 L21 | 把 `loadBadActionByHumanSet` 列在「`tpa-gate.js` 的 `TpaGateService` 壳」例外内 | 该函数定义/实现/导出均在 `src/services/wallet-scorer.js`（L948-980）；`tpa-gate.js` 无此符号；它与 `set/maybeRefresh` 同属 scorer 模块态例外 | 归到 `wallet-scorer.js` 例外；另补 `prewarmTokenProfiles`、`tick-data-cache` 的 Date.now |
| L12 | `wallet_offline_profiles`/`gmgn_wallet_profiles`「见 §7.6」 | 全文无 §7.6，相关边界在 §7.4 | 改为 §7.4 |
| §10 L1162 | `_test_daily_parse_summary.cjs`「既有绿（未在本轮重跑）」 | 本轮重跑：`ALL PASS`（26 检查）；且用真实输出 `万 wallet` 喂 `parseWalletProfilesRun` 全字段解析正确 | 改为实测基线绿并列入 §13.2 对拍锚 |

### B7. Fixture 输入不可复现 + 与既有 `tpa-sell` 对拍资产重叠未定归属

- **位置**：§8 Q3 L1065-1073、Q1 L1049、Q5 L1102/L1107、Q6 L1133；§11 L1176-1196；§12.2 W5/W7 L1246/L1248；§7.2/§7.3。
- **问题**：
  1. **Q3 401 样例欠参数**：spec 只描述「i=0..399，side sell 当 i%5=0，bnb 规则，加 A sell 1.25@T0+20000@blk777」，**未写 token 分配与 `block_time` 间隔**。实测多种合理假设结果不同（如 spacing 1000 + `['A','B','C'][i%3]` → agg 164、bad 3/2/1/4/1、avgHold 153/medHold 204）；唯 `token=['A','B','C'][i%3]` 且 `block_time=T0+i*700ms` 可精确复现 spec 全部 401 数值（见 §0.2）。须把这两个参数写进 spec，否则 fixture 写手按文字无法复现。
  2. **Q3 40-tick 样例**（L1065-1069）没有任何 tick 清单/生成规则，仅给结果数字（totalBnb 7.099999999999995 vs …998、agg 29 vs 30、medHold 20 vs 40），无法录制对拍；Q1 L1049 强制转换行省略行序/时间戳（avgBnb 0.8333333333333334 需 `aggregatedTradeCount=3`，6 行值-时间-方向映射不全）；Q5 L1102 字符串拼接例 `avgBnb:11.5` 需 `aggregatedTradeCount=2`（spec 未给）；Q5 L1107 `totalBnb:Infinity → score 2.25` 隐含 `avgBnb=0`（未写）；Q6 L1133 `_collectTopHolders` 第二例输出 `[c20,a10]` 未给完整输入（是否存在 d:20 及 tie 顺序不明）。须补显式输入 JSON 或改注「示例数字，fixture 由 JS 录制器实录并固定输入」。
  3. **与既有 `tpa-sell` 对拍套件重叠**：`rust/fixtures/analysis/tpa-sell/tpa-gate.json`（`tpa_gate_helpers`/`tpa_gate_index`/`tpa_gate_align`/`tpa_gate_evaluate`/`tpa_gate_db`/`tpa_gate_clock`）已用真实 builder/scorer + throwingClient 锁定 §6 绝大多数行为（详见 §0.3），包括 200000 清表（预填 200001）、trim B9、`_packProfile` 199/200、`_normalizeTokenProfile` 坏日期、align（曾用 stub builder，注明不冒充 O-2 真值）、DB 各分支、`walletScore:null` O-3。spec §11 fixture 11「`wallet-tpa-profile-interface-001`」及 §12.2 W5/W7 未说明与它们的关系，若按新 fixture 重录会出现同一接口两套期望/两套 harness；且 §11 L1192「200000 清表——可用小 cap 注入或源码锁」与既有 `tpaGate.cacheEviction` 预填桩做法不一致（JS 硬编码 200000，无小 cap 注入点）。
  4. **CLI 纯函数无 JS 可 import oracle**：`scripts/build-wallet-profiles.cjs` 末尾无条件执行 `main().then(()=>process.exit(0))` 且顶层 `require('dotenv')`/延迟 `dbManager`；无法 `require` 取 `bucketOf`/`walletKey`/`makeVisitor`/`normalizeTokenProfileRow` 做 JS oracle（强行 require 会启动 DB 全表流程）。§11 fixture 5（bucketOf 哈希/1000 址分布）与 W6 未说明 oracle 来源；须定义（如带源码行锁的独立提取 harness 或录制器内复制函数）+ 明确 CLI 用子进程/fake fs+内存 tick source，不触 DB。
  5. **缺 CLI 专属 fixture 条目**：§11 12 条中没有 CLI 阶段/协议行/`computed_at/updated_at/data_through` 固定 clock / checkpoint-resume / spill 桶分布 的 fixture id 与输入契约（§13.1 W6 有测试名，但 §11 无对应 fixture 行，且 `computed_at`/`updated_at` 在 §11 末尾只一句「CLI 测试注入固定 clock」）。
- **要求**：
  - Q3 401 补 `token=['A','B','C'][i%3]`、`block_time=T0+i*700ms`；40-tick 与 Q1/Q5/Q6 欠定示例补显式输入或标为示例并由录制器固定输入+JS 真值；Q6 第二例补完整输入。
  - 明确归属：建议「TPA `TpaGateService` 消费面以既有 `rust/fixtures/analysis/tpa-sell/tpa-gate.json` 为权威（本 spec §6 为交叉引用/增补说明），wallet 新 fixture 只覆盖真实 builder/scorer/observable 纯函数、`_computeWalletProfile`/`_fetchAndBuildProfile`/`_computeWalletProfilesBatch`/`_computeHolderMetrics`/`_computeWalletScores` 直接调用、CLI 与真实 builder 端到端」，并在 §11/§12.2 W5/W7 列清复用 ops（`tpaGate.service` 的 `call`/`evaluate`/`presetCache`/`fillWalletCache`、`tpaGate.cacheEviction`、`tpaGate.alignStub` 仍是 stub 不冒充真值）与新增 ops/文件；`wallet-tpa-profile-interface-001` 改为不重复既有 case 或引用既有 expectId。
  - §11 补 CLI fixture（固定 clock/临时目录/内存 tick source/协议行解析/checkpoint/resume/spill 64 桶），并说明 `build-wallet-profiles.cjs` 不可 require 的 oracle 方式；删除「小 cap 注入」表述（改用既有预填桩/源码锁）。

---

## 3. 非阻断勘误与细节建议

1. **§6.6 `_computeWalletProfile` 的 `collectBreakdown` 缓存污染 quirk**：源码 L896-903 `const profile = await _fetchAndBuildProfile(...)` 在 `collectBreakdown:true` 时拿到的是 wrapper `{profile, breakdown}`，随后 `_walletProfileCache.set(addr,{ts,profile})` 把 wrapper 当 profile 缓存；后续任何 cache 命中返回 `{...wrapper, address}`，即 `{[profile:{30键}], breakdown, address}`（实测确认）。`PositionAnalysisService.analyzeWallet` 直接调 `_fetchAndBuildProfile`，不走 `_computeWalletProfile`，`_computeWalletProfile` 目前无调用方；建议在 §6.6 记录该 quirk（或登记 divergence，Rust 按正常缓存 packed profile 语义）。
2. **§8 Q1 数值显示舍入**：per-token 桶例 `totalBnb` 精确为 `2.0500999999999996`（spec 写 2.0501）；Q 表多处混用显示舍入与精确 f64，建议注明「Q 表数字为可读展示，fixture 以 JS 实录/1e-9 容差为准」（V8 浮点求和顺序已与源码一致）。
3. **§8 Q5 `mergeOfflineProfile` 字符串例 / `totalBnb:Infinity`**：补 `aggregatedTradeCount:2` / `avgBnb:0` 前提（见 B7）。
4. **§8 Q6 `_collectTopHolders` 第二例**：补完整输入（`d:20` 是否在 map、tie 顺序）避免 `[c20,d20,a10]` 与 `[c20,a10]` 歧义。
5. **§6.7 `setWalletTicksIndex` 缺 `block_time` 行过滤说明**：「`0 > sinceMs` 恒 false」仅在 `sinceMs >= 0` 成立（实际 asOf 为 2026 时间戳成立；fixture 若用 0/负 since 需注意 null→0 可能被保留）。另 `new Date(x).getTime()` 对非整数 number 会向零 TimeClip（spec §0.3 写「原值」略宽）。
6. **§5.7/Q4 `tl` NaN 描述**：见 B6；建议同时补一句「Infinity/Infinity → NaN 时 `>=` 为 false 不压」。
7. **§7.3 `preloadRecentWalletTicks` 细节**：`oldestCoveredMs` 初值 nowMs、`pageOldest < sinceMs` 即 break、`_liveTicksBufferStartMs=Math.min(start,sinceMs)` 已写；可补「`bt>=sinceMs` 行才收（等于保留）、页内 `oldestCoveredMs` 按最小 bt 更新」。不影响主体。
8. **§7.1 `--dry-run/--resume` 参数解析**：`arg('dry-run',false)==='true'` 仅接受布尔/`'true'`；`--dry-run false` 实际关闭，建议写明。
9. **§7.2 `upsertProfiles` 日志/注释**：源码注释「重试 3」已与 B3 对应；可同时写「失败 throw 文案 `upsert 失败 batch@${i}: ...`」作为 CLI 错误契约。
10. **§6.2 `_normalizeTokenProfile` 的 `Date.parse(number)` 行为**：`classified_at`/`category_visible_at` 若传数字，JS 走 `Date.parse`（`Date.parse(0)` 被 `||` 跳过；`Date.parse(1234)` 等可能解析为年份而非 ms）；生产 DB 为 ISO 串，建议注明 fixture 数字输入须按 JS 实录。
11. **§12.2 W3/W4 重复测试名**：两行均列 `wallet_scorer_fixture_parity`；建议 W3 独占或改名。
12. **§12.1 `ProfileCache::insert cap=200000`**：JS 为两处硬编码字面量（`>200000 clear`），无构造参数；建议注明 Rust 参数默认 200000 仅测试可调，生产传常量，且清表时机为 `_computeWalletProfilesBatch` 未命中循环结束后/`_computeWalletProfile` set 后。
13. **§0.3 `Date.parse` 失败的 `NaN` 与 JSON 序列化**：spec 已在 §0.4/§8 Q5 注明，fixture 须用 `$jsNumber:"NaN"` 区分 null。
14. **§12.2 W7**：把「随 TPA spec A3」改为具体文件/expectId（`rust/fixtures/analysis/tpa-sell/tpa-gate.json` `eval_assess_c2`/`eval_fail_walletScore_null_O3` 等），并注明 `tpaGate.alignStub` 是 stub builder、`wallet-tpa-profile-interface` 才验真实 builder。
15. **§10 测试锚缺口表补充**：`_test_tpa_gate.cjs` 的「未测」清单实际部分已被既有 `tpa-sell` 对拍 fixture 覆盖（cache 负差/200001 清表/199/200/align/DB 形状），建议在 §10/§11 交叉注明，避免重复造 fixture。
16. **§2.5 边界小事**：`_packProfile(built, null)` 会因 `runtime.source` 抛 TypeError（未写）；`_buildProfileFromTicks` 含 null tick 行会 `t.token_address` 抛 TypeError（§2.5 只写了 builder direct 调用）；`mergeOfflineProfile` 对 truthy 非对象 offline（字符串等）在 strict 下写属性抛 TypeError（未写）；`_normalizeTokenProfile(false/0)` 走 `!r` → null（未写）。可按需补入边缘表。

---

## 4. Fixture / harness 独立对拍能力评估

**总体**：§11 的 12 组 fixture 设计覆盖面完整（builder 基础/坏行为/merge/边界/compaction、observable、scorer params/caps/zhuang/aggregate、TPA 接口、NaN 表），编码约定（缺失≠null、`$jsNumber`/`$jsUndefined`/`$jsThrow`、`$jsMap`、数组顺序、键序）与既有 `rust/fixtures/analysis/tpa-sell` 一致；但需按 B7 澄清归属与补齐可执行口径：

1. **与既有资产的映射（建议）**：
   - 纯函数类（W1-W4）：新增 `rust/fixtures/analysis/wallet-profile-scoring.json`，fixture #1-#10/#12 独立自足，直接 `require` 五个 services 文件（零 DB）录制，无问题。
   - TPA 服务/接口（W5）：§11 #11 与既有 `tpa-sell/tpa-gate.json` 重叠：`_packProfile`/`_normalizeTokenProfile`/`_buildHoldingFactors`/`_gmgnShareStats`/`_collectTopHolders`/`_computeFloatStats`/索引与 trim/缓存清表/align/DB/evaluate 已有细项 case；建议直接引用既有 expectId 作为验收锚，新 fixture 仅补真实 `_buildProfileFromTicks`（非 stub）+`_computeWalletProfilesBatch`（含 cache 命中/回填/预热）+`_computeHolderMetrics`/`_computeWalletScores` 直接调用 + `_computeWalletProfile`/`_fetchAndBuildProfile`；避免同 case 两处维护。若 Lead 决定由本 spec 接管 TPA 画像面，则须同时迁走/标废弃既有 fixture（更大改动，建议不迁）。
   - CLI（W6）：§11 需新增 CLI fixture（临时目录 + 固定 clock + 内存 tick source；覆盖 stage1 协议行/阶段3/阶段4/完成行、64 桶分布、checkpoint/resume、dry-run、spill 7 列、`data_through` 含全非法时间→1970、三特性挂载、`upsertProfiles` 3 次重试）。`bucketOf`/`walletKey`/`makeVisitor`/`normalizeTokenProfileRow` 的 JS oracle 不能用 require 直取，须定义提取方式（建议独立小 harness 复制源码函数并加 sha/行锁，或只在 JS 探针输出期望后硬编码到 fixture 并记录来源）。
2. **必须补齐的 fixture 输入/边界**：
   - Q3 401 生成器参数（`['A','B','C'][i%3]`、`block_time=T0+i*700ms`）；Q3 40-tick 完整 tick 数组。
   - `mergeOfflineProfile` 冻结/字符串/缺字段 undefined 编码按 Lead 裁定拆「Rust typed 对拍」与「jsOnly/Value 层」两档；`DEFAULT_PARAMS` 未冻结 jsOnly 已在 #7 标明。
   - `bad_action_by_human` 显式注入：每条用例显式传 `None`/`Some(∅)`/`Some({0xAA})`，不依赖跨用例全局状态；`classifyHolderDetail`/`zhuangSubtype`/`computeZhuangRetail` 与 `scoreProfile` 同链用例共享同一集合。
   - `_getClient` 零 DB 桩按 B4 用「返回抛错 client」方式；缓存 TTL 负差/200001 清表复用既有 `tpaGate.cacheEviction` 或桩 Map 预填。
   - `lltlExtended`/partial params/tier2 partial/`lowFloat` partial/`badBuy/early=Infinity`/`Tier2 NaN`/`-0`/`Infinity` 输出编码（`$jsNumber`）须有明确期望。
   - CLI `computed_at/updated_at` 固定 Clock；`data_through` 非法时间→`1970-01-01T00:00:00.000Z`。
3. **工作树状态**：`rust/fixtures/analysis/tpa-sell/` 与 `scripts/rust-parity/m3-tpa-sell-*.cjs` 为并行会话未跟踪产物；录制前须按红线 15 固定提交并核对目标 JS 文件 sha（`tpa-sell` fixture 已有 `sourceSha256` 含 `wallet-profile-builder.js`/`wallet-scorer.js`），确保本 spec 不改变 JS 基线文件。

---

## 5. 未决风险

1. **`richer-core` 数值/时间依赖验收未在本报告范围**：本模块重度依赖 `jsnum::to_fixed/to_fixed_to_f64/round/log10/number_to_string/truthy`；`toFixed` 与 `Math.log10` 边界（如 `2.3375→"2.337"`、`4.25*0.55` 尾差）须由 W3 fixture 全表 + 边界邻域差分锁死，不能用 `f64::log10` 裸算。`richer-analysis::jstime` 目前是未跟踪并行实现，须确认其纳入最终提交且通过本模块 Date fixture（含纯数字串→NaN）。
2. **OQ 与 Lead 裁定的落盘形态**：B1 要求 Lead 签字并更新 spec/divergence/ledger；若未同步，`rust-dev` 可能按旧 OQ 选项（跳过评分/fail-fast/pure-return 静默差异）实现，QA 无法判定 PASS。
3. **既有 `tpa-sell` 对拍资产的归属/演化**：B7 的 overlap 裁定若未做，W5/W7 会与 `tpa-gate.json` 产生两套 harness 或互相漂移；另 `tpa-sell` 的 `alignStub` 明确用 stub builder，不能当作 builder 真值验收。
4. **CLI 重试/缓存状态机差异**：B3/B5 修复后，仍需以 fake fs/DB 单测覆盖 FAIL 路径（write/read/gunzip/JSON/columnsTag/size mismatch/DB null/dbMax regression/dbMax query fail/STALE 两阶段失败/retry 3 vs 6）及固定 Clock 输出。
5. **停用依赖与默认投影**：目标代码零 narrative/GMGN API/OPB 依赖已核；风险在于 `wallet_offline_profiles` 产物格式兼容 `sniper-detector`（legacy 面不迁但产物保留）——Rust CLI 输出 profile 29 键+三特性 + `data_through/computed_at/updated_at` 形状须与 JS 逐键一致（B5/B7）。

---

## 6. 结论与放行条件

**`wallet-profile-scoring.md`：NEEDS-FIX。**

公式主体、常量、29/30/14/19/5 键结构、builder/scorer/observable 判据与 Q 段绝大多数数值例经独立探针核对准确，4 个 JS 相关测试基线全绿；但以下 **7 项 blocking** 必须在 rust-dev 开工与 fixture 录制**前**修正并由 Lead 签字：

| 编号 | 内容 | 关键位置 |
|---|---|---|
| B1 | Lead 裁定未落 spec：`HIGH_FREQ_THRESHOLD` 落点自相矛盾（mod.rs 暂此 vs OQ 建议 core）；ll/tl 仍待裁（应记 A 全迁+休眠）；`walletScore:null` 仍列「修正跳过」（应记严格复刻）；quirk/divergence 未登记（merge 纯返回/冻结/字符串、NaN/类型、Value 层）；`bad_action_by_human` 显式注入等价性未明文；O-2 ledger 流程项 | L1206/L1218/L1282/L1290-1295/L1299/L1305、L633-645 |
| B2 | 引用不存在的 `richer-core::js_date::{parse_to_ms, to_epoch_ms}` 与 `js_value`，三处名称不一致；实际可用为 `richer-analysis::jstime::{date_ms_of,date_parse_value}`、`richer-core::js`/`jsnum::JsValue`；O-8 Date 文法范围需裁 | L31、L1221、L1227、L1296 |
| B3 | CLI `upsertProfiles` 重试次数写 6，源码传 `queryWithRetry(..., 3)`（3 次、退避 1s/2s） | L1004；`build-wallet-profiles.cjs:177` |
| B4 | TPA 契约精度：`_computeWalletProfilesBatch` 顶部无条件 `_getClient()`（缓存全命中仍调、仅不触 `.from`；§11「`_getClient` 抛错」应为返回 throwingClient）；`trimWalletTicksBuffer` 返回 `rows/wallets`/`_liveTicksTrimmedRows` 仅计钱包索引、token 删行不计 | L886、L937-948、L960、L1192；`tpa-gate.js:1085/531-554` |
| B5 | GlobalTickCache 摘要错误/漏分支：「损坏」不是 MISS（读损坏删 cache 后 throw）；漏 dbMaxId 失败保守 stream、size 匹配/meta 校验、STALE 两段失败、columnsTag 两分支漏传→下次重拉 quirk、onPageGap 节律、savedAt/耗时墙钟；CLI makeVisitor NaN 过窗、spill JSON null 化等边缘未写 | L1021、L1002、L21 |
| B6 | 规范表事实错误：Q4 `computeZhuangRetail` 加 retail 例混写 `ratio=1.0`（实为 `zr2.ratio=0.6`、`computeZhuangRetailRatio=1`）；tl NaN 机制（`\|\|0`→0，非 tlCand NaN）；§10 未测表错列 `effectiveTokenCount`（已测 L115/L340）；`loadBadActionByHumanSet` 误归 tpa-gate；`§7.6` 断引；`daily_parse` 未重跑陈述 | L1090、L1114、L1086、L1160、L21、L12、L1162 |
| B7 | Fixture 可实施性/归属：Q3 401 缺 `token=i%3` 与 `700ms` 间隔（补上即全部复现）；Q3 40-tick/Q1/Q5/Q6 欠输入；与既有 `tpa-sell` fixtures/harness 大面积重叠未定权威归属与 ops 复用；200000 清表宜用既有预填桩非「小 cap 注入」；CLI 脚本不可 require 的 oracle 方式与 CLI fixture 条目缺失 | L1063-1075、L1049、L1102/L1107、L1133、L1176-1196、L1246-1248 |

> 修复 B1-B7 并核对 §3 非阻断项后，建议做一次轻量 r2 复验（重点复核 §14 裁定落盘/divergence 表、Date helper 引用、Q4/Q5 修正、Q3 参数、§6.6/6.7 精确化、§7 GlobalTickCache 状态机与 fixture 归属），无需重审全部公式。本报告未修改任何其它文件，未 commit。

---

## 7. r2 复验与最终结论（2026-12-24，HEAD `dda7d4ac`）

**复验对象**：`docs/rust-migration/specs/richer-analysis/wallet-profile-scoring.md`（r2 修订 commit `46b1da8a`，HEAD `dda7d4ac` 追加 divergence 登记），实测 sha256 = `04a3c46301d53f8d83d2942e686e73f2120b200ef8b392a22bb5db0db4f138d0`、1397 行（与协调者提供一致）；`docs/rust-migration/divergence.json`（HEAD `dda7d4ac`）实测含 `DIV-M3-WALLET-001/002/003` 三条（status `accepted-lead (spec §15)`）。本轮只读核对 spec/JS/既有 fixture/divergence 并重跑独立 Node 探针，未改任何其它文件，未 commit。

### 7.1 复验方法与本轮探针

| 探针 | 实测结果 | 对照 r2 spec |
|---|---|---|
| 基线 JS 单测（本轮重跑） | `_test_wallet_profile_builder` 103/0；`_test_wallet_scorer` 214/0；`_test_tpa_gate` 29/0；`_test_daily_parse_summary` ALL PASS（26 检查） | §1.2/§10/§13.2 一致 |
| **Q3 40-tick 新生成器**（`tk(i%2?'A':'B', T0+i*2000, i%3===0?'sell':'buy', i%5===0?0.6:0.05, 1, i)` + `A sell 0.7@T0+100500@blk77`，41 tick；tps A wash peak T0+100000/floor T0+200000/vBlocks[77]，B quality；off=slice(0,18)/inc=slice(18)） | full `{raw:2,tick:41,total:7.099999999999995,agg:29,avg:0.24482758620689637,buy:26,sell:15,large:0,eff:9,effTok:2,buckets:{total:2,dust:0,tiny:0,small:0,medium:2,big:0},avgHold:37,medHold:40,bad:3,badBuy:2,badSell:1,early:4,crash:1,tier2:1,tier2Ratio:0.1111111111111111,bb:0.5,bs:1}`；merged `{tick:41,total:7.099999999999998,agg:30,avg:0.2366666666666666,buy:26,sell:15,large:0,eff:9,buckets同上,avgHold:20,medHold:20,bad:3,badBuy:2,badSell:1,tier2:1,tier2Ratio:0.1111111111111111}` | L1102-1105 **逐值一致** |
| **Q3 401-tick 新生成器**（`tok=['A','B','C'][i%3]`、`T0+i*700`、`side=i%5===0?'sell':'buy'`、bnb 规则、`block=1000+floor(i/3)`、price=1；追加 `tk('A',T0+20000,'sell',1.25,1,777)`；B/C 仅 firstTickTime=T0） | full `{raw:3,tick:401,total:65.36149999999994,agg:162,avg:0.40346604938271563,buy:320,sell:81,large:1,eff:25,effTok:3,buckets:{total:3,dust:0,tiny:0,small:0,medium:2,big:1},avgHold:107,medHold:143,bad:5,badBuy:3,badSell:2,early:5,crash:2,tier2:1,tier2Ratio:0.04,bb:0.6,bs:1}`；cut200 `{total:65.36149999999998,agg:165,avg:0.3961303030303029,bad:5,badBuy:3,badSell:2,early:5,crash:2,tier2:1}`；cut137 `{total:65.3615,agg:165,avg:0.39613030303030305,…}`；cut399 `{total:65.36149999999994,agg:164,avg:0.39854573170731666,…}`；4seg `{tick:401,total:65.3615,agg:169,avg:0.3867544378698225,bad:5,tier2:1,buckets:{total:3,dust:0,tiny:0,small:0,medium:3,big:0},medHold:36,firstSeen:T0}` | L1106-1109 **逐值一致** |
| Q1 强制转换 6 tick 新输入 | `{tick:6,total:2.5,buy:4,sell:1,large:1,eff:2,agg:3,avg:0.8333333333333334,big:1,firstSeen:T0}` | L1086 **一致** |
| Q4 zr2 新完整对象 + 两个 ratio | `computeZhuangRetail(zr2)={retailPct:50,newWalletPct:20,zhuangPct:30,neutralPct:0,zhuangDustPct:30,zhuangBigPct:0,ratio:0.6,balance:0.75,holderCount:3,zhuangScore:2,retailScore:3,newWalletScore:1,neutralScore:null,minZR:2,gapZR:-1,zhuangScoredCount:1,retailScoredCount:1,newWalletScoredCount:1,neutralScoredCount:0}`；`computeZhuangRetailRatio(zr2)=1` | L1126-1127 **一致** |
| Q5 merge 字符串完整输入 | `{tickCount:2,totalBnb:"23",aggregatedTradeCount:2,avgBnb:11.5,buyCount:1,sellCount:0,largeTradeCount:0,effectiveTradeCount:0,firstSeenMs:null,badAction:false,badCount14d:0,badBuyCount:0,badSellCount:0,badBuyRatio:0,badSellRatio:0,badRatio:0,tier2CrashBlockSellCount:0,tier2Ratio:null}` | L1139 **一致** |
| Q5 tiny NaN / Infinity 输入 | `{early:NaN,bad:NaN}` → score 4.25、tinyLevelCap applied false 全 null；`{early:Infinity,bad:Infinity}` → score 4.25、applied false 全 null | L1122/L1151 **一致** |
| Q5 Date 行 | `new Date(1758500000001)/1.9/'2025-09-22T00:00:00.000Z'/null/undefined/'1758500000001'/'bad'/true` → `1758500000001 / 1 / 1758499200000 / 0 / NaN / NaN / NaN / 1`（JSON null 显示） | L1162 **一致** |
| Q6 `_collectTopHolders` 第二例完整输入（net a10,b30,c20；routed b0.1） | top `[c20,a10]`；`_gmgnShareStats` `{nonGmgnCount:2, gmgnUserPct:50}` | L1171 **一致** |
| `mergeOfflineProfile` truthy 原始值 offline | `mergeOfflineProfile('x',{})` → `TypeError: Cannot create property 'tier2CrashBlockSellCount' on string 'x'`（strict）；冻结对象 → `Cannot add property ... object is not extensible` | L159/§15 001/divergence 001 **一致** |
| `Date.parse(1234)` | `-23225875200000`（解析为公元 1234 年，非 ms）；`Date.parse(0)=946656000000` | L38/§6.2 L893 **一致** |
| 既有 `tpa-sell` fixture 资产 | `git ls-files` 确认 `rust/fixtures/analysis/tpa-sell/` 5 文件 + `m3-tpa-sell-harness.cjs`/`record-*.cjs` 已入库；r2 引用 expectIds 全部存在（`helper_pack_profile_highfreq_199/200`、`helper_normalize_profile_bad_dates_and_times`、`helper_cache_eviction_199999_stays/200001_clears`、`index_trim_wallet_and_token_rows_B9`、`index_trim_token_only_rows_B9`、`eval_assess_c2`、`eval_live_buffer_c3`、`eval_fail_walletScore_null_O3`、`eval_cache_negative_delta_hit`） | §11/§12.2 复用锚 **全部可寻址** |
| 现有 `rust/` 接口 | `richer-core::jsnum` 根导出确含 `to_fixed/to_fixed_to_f64/round/log10/number_to_string/truthy/JsValue`；`richer-core::js` 有 `js_is_truthy/js_number_parse/js_math_round`；`richer-analysis/src/jstime.rs` 实有 `date_parse_ms/date_parse_value/date_ms_of/to_iso_string`（入参 `richer_strategy::JsVal`；支持 ISO Z/±hh:mm/无时区 UTC/TimeClip/纯数字串 NaN），`jsutil.rs` 有 `to_num/js_add/truthy/to_fixed_num`（两文件当前仍为未跟踪，spec 已列残余风险 ①） | r2 §0.3/§12.1 引用**与实际落盘一致** |
| `divergence.json`（HEAD `dda7d4ac`） | 实含 `DIV-M3-WALLET-001`（merge 变异/冻结/原始值 → 纯返回/jsOnly）、`002`（动态类型强制 → typed 数值 + Value 逐位 + `$jsThrow`）、`003`（Date observed 支持集，legacy 非 ISO 不支），module/summary/status 与 §15 三项一致 | 已登记 |

### 7.2 B1–B7 逐项闭合核对

| 编号 | 闭合证据（r2 行号/内容） | 结论 |
|---|---|---|
| **B1** Lead 裁定/divergence | 头部 L16-21 五条 Lead 裁定；§5.10.1 L660-668 显式注入 5 点等价性论证（同链同快照/Some∅≡空 Set/None≡null/大小写/命中/sniper·creator/TTL 留适配层/无 divergence）；§14 L1351-1373 全部 OQ 改为「已裁定」记录（O-2 流程项不阻塞、HIGH_FREQ 落 core `wallet_profile.rs`、ll/tl 裁定 A 全迁+休眠、merge 纯返回、数值逐位、NaN/类型、bad_action、Date O-8、pack 丢弃、缓存、O-3 严格复刻、mergeLL 照 JS、阈值、CLI/GlobalTickCache、sniper、死字段、undefined 键、就地写回）；§15 L1377-1397 13 条 `DIV-M3-WALLET-*` 表；`divergence.json` 001/002/003 已登记；`HIGH_FREQ_THRESHOLD` 在 L6/L12/L70/L1190/L1262/L1302/L1317/L1344/L1356 单一指向 `richer-core::wallet_profile::HIGH_FREQ_THRESHOLD` | **闭合** |
| **B2** Date 依赖 | L31-40/§6.2 L893 改为实际接口 `richer-analysis::jstime::{date_ms_of, date_parse_value, date_parse_ms, to_iso_string}` + `richer-core::jsnum::JsValue`/`richer_strategy::JsVal` + `jsutil`，删除 `js_date::*`/`js_value`；O-8 已裁定 + `DIV-M3-WALLET-003`；Q5 L1162 新增 8 形状 Date 行且实测一致 | **闭合** |
| **B3** upsert 重试 | §7.2 L1028 改为 `queryWithRetry(..., 3)`（3 次，1s/2s；失败文案 `upsert 失败 batch@${i}: ...`）；`fetchTokenProfiles` 保留默认 6；fixture #17 L1243 显式 3 vs 6 | **闭合** |
| **B4** TPA 契约精度 | §6.1 L866 注明 `_computeWalletProfilesBatch` L1085 顶部无条件 `_getClient()`（全命中仍调、不触 `.from`、本体抛错即失败）；§6.6 L967-968 硬编码 200000 + 预填桩（不做小 cap 注入）+ 无条件 client + `throwingClient` 口径；§6.7 L984 trim 计数仅钱包索引（token 删行不计）并指向 `tpa-sell` B9 既有 expect；§6.6 L969 + §15 005 记录 `collectBreakdown` wrapper 缓存 quirk；fixture #11 改 `wallet-tpa-batch-metrics-001` 复用既有 expect + 只增 batch/metrics ops | **闭合** |
| **B5** GlobalTickCache/CLI 边缘 | §7.3 L1046-1058 逐分支重写：MISS 六触发集（含 meta 非法/size 不匹配/columnsTag 漂移/dbMax null/回缩）、读损坏删 cache+throw（FRESH 文案/STALE 原始错误）、`dbMaxId` 抛错保守 `_streamOnly` 返回 fresh、STALE 两段失败不对称、两处 `_fullFetch` 漏传 `columnsTag` quirk、meta/savedAt/maxId/afterId throw、onPageGap 节律、`_drainIfNeeded`、`_streamRead` 错误监听；§7.2 L1026/1029 makeVisitor NaN 过窗 + spill `undefined→null`；§7.1 L1005 dry-run/resume 参数 quirk；§0.1 L29 补齐 tick-data-cache/data-fetcher/prewarm 时钟例外；§15 009/010 登记 | **闭合** |
| **B6** 数值/机制/测试锚 | Q4 L1126-1127 拆开 `zr2.ratio=0.6` 与 `computeZhuangRetailRatio=1.0` 并给完整 19 键；L1122/L1151 与 §5.7 L599 改为 NaN 字段 `||0`→0、仅 `Inf/Inf` 得 NaN；§10 L1199 把 `effectiveTokenCount` 移入已锁内容（引 L115/L340）并从缺口删除；§0.1 L29/§9 L1187 把 `loadBadActionByHumanSet` 归 wallet-scorer 并补时钟例外；L12 断引改 §7.4；§10 L1202/§13.2 L1332 记 `_test_daily_parse_summary` 实测 ALL PASS（26） | **闭合** |
| **B7** Fixture 可复现/归属 | Q3 L1102 与 L1106 给出 40/401 完整生成器（实测全部数值逐项一致）；Q1 L1086/Q5 L1139/L1144/Q6 L1171 补全输入；L1071 注明 Q 表为展示舍入、fixture 以 JS 实录为准；§11 L1218-1221 裁定 `tpa-sell/tpa-gate.json` 为 TPA 消费面权威、本 spec 仅补纯函数/batch/metrics/CLI；新增 #11 改名与 #13-#19 CLI 7 条 + CLI oracle 两档（源码提取 harness / 子进程沙箱 + `NODE_OPTIONS=--require` 拦截，fake fs/DB/Clock）+ `GlobalTickCache` 可直接 require；§12.2 W0 加 core 常量切片、W5/W7 复用既有 expect；缓存清表改预填桩（列既有 expectId） | **闭合**（另见 §7.3 非阻断措辞） |

### 7.3 r2 非阻断残留（不影响放行，建议顺手订正）

1. **L14 / L1221 仍写「既有 `tpa-sell` 资产为并行会话未跟踪产物」**：实测 HEAD `dda7d4ac` 下 `rust/fixtures/analysis/tpa-sell/` 5 文件与 `scripts/rust-parity/m3-tpa-sell-harness.cjs`/`record-*.cjs` 均已入库（`git ls-files` 命中）；真正仍未跟踪的是 `rust/crates/richer-analysis/src/{jstime,jsutil}.rs`（spec L1280/L1373① 已列残余风险）。建议更新为「tpa-sell 资产已入库，录制前仍核对 sourceSha256；jstime/jsutil 待 TPA 切片入库」。
2. **L1353 / L1373⑤ / L1397 仍写 divergence.json「由 Lead/PM 后补 / 需写入」**：实际 HEAD `dda7d4ac` 已登记 `DIV-M3-WALLET-001/002/003`（内容与 §15 一致，见 §7.1）；建议把三处改为「已登记（dda7d4ac）」以免下游误判缺失（非阻断，已由本轮核对确认在位）。
3. **L1102 标题「40 tick 小样例」**：生成器为 `i=0..39`（40）+ 追加 1 笔 = 41 tick（同段已写「共 41 tick」、full `tick=41`）；建议小标题改「41 tick 小样例」。
4. **L1052 括号「§15 `DIV-M3-WALLET-009` 登记为无 divergence quirk」**：`009` 在 §15 是「bit-exact 复刻（无 divergence）」，未写入 divergence.json（也不需）；建议措辞改「§15 `DIV-M3-WALLET-009`（bit-exact、无 divergence 条目）」。
5. **实现前置（非 spec 缺陷，见 §14.19）**：`jstime.rs`/`jsutil.rs` 仍未跟踪，W0/W1 开工前须确认由 TPA 切片提交或本切片先落盘；`ledger.json`/`test-matrix.json` 归属由 Lead/PM 后补（§14.1 已裁定不阻塞）。

### 7.4 最终结论

**PASS**（本轮 r2 复验）。

- **剩余阻断：0 项**。B1–B7 全部闭合：Lead 五条裁定已落 spec（含 HIGH_FREQ 单一落点、ll/tl A 全迁+休眠、walletScore:null 严格复刻、O-2 流程项、O-8 Date 范围），`bad_action_by_human` 显式注入等价性已成段论证（§5.10.1），`DIV-M3-WALLET-001/002/003` 已在 `divergence.json`（`dda7d4ac`）登记且与 §15 一致；Date 依赖已改为实际落盘的 `richer-analysis::jstime`/`jsutil`/`richer-core::jsnum::JsValue`；`upsertProfiles` 3 次重试、`_getClient()` 无条件调用、`trimWalletTicksBuffer` 仅计钱包索引、GlobalTickCache 全状态机、Q4/Q5/Q3/Q1/Q6 修正数值与生成器全部经独立 Node 探针逐值复测一致；既有 `tpa-sell` 资产复用/归属与 CLI oracle/7 条新 fixture 已定，既有 expectId 全部可寻址。
- **放行前置（流程/实现门，不阻塞 spec 放行）**：`jstime.rs`/`jsutil.rs` 纳入提交（或 TPA 切片先落）；Lead/PM 后补 `ledger.json`/`test-matrix.json` 条目；录制前按红线 15 固定提交并核对 `tpa-sell` `sourceSha256`；将 §7.3 的 4 处非阻断措辞顺手更新。
- 本报告本轮仅追加本节，未修改任何其它文件，未 commit。
