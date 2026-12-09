# 交易策略改进与 Case 台账（卷一）

> **归档**：本台账 2026-10-25 建立，初始收录建卷前全部交易侧案（素材=auto-memory 详档 + git 历史；日期、commit 以案发时点为准，凭记忆整理处已标注）。

与 `docs/叙事引擎改进与Case台账.md` 对等的交易侧档案。分工：
- **叙事链路**（URL 分类 / 数据抓取 / Jev 题集 / 叙事门 / 评级 / case 回归）→ 叙事台账（C 编号）
- **交易侧**——买/卖腿门与策略库、因子口径、集中度与对倒、止损与毕业卖、live 执行与事故、回测与数据口径、引擎机制迁移 → 本台账（T 编号）
- 现行机制速览 = 项目 CLAUDE.md（本文不重复维护机制文档）；研究过程详档 = auto-memory（`~/.claude/.../memory/`，索引 MEMORY.md），本文收结论、关键数字与裁定

## 写作纪律

- 案号 T<n> 全局唯一不回收；新案插入所属分节**顶部**，号取全局 max+1
- 每案必带：日期、token 合约地址（symbol 重名不可靠）、事实/根因、裁定、验证数据；有单测则记名
- 已废机制标【已废】并注明继任；「版本」指 strategy_library buy-v2 版本或实验代号，谱系以 DB 各版本 legs 快照为准
- 归因「没买入」先查 strategy_signals + 引擎日志（无日志=条件评估恒假），tick 重放须用已 fire 票快照校准后再下结论（T8 三坑）

## 一、现行买腿门链一屏（buy-v2 v55 快照；live v67 起实跑本屏——T89 门放宽+二次入场+T90 人气门 AND+T91 集中度瘦身+T93 保护瘦身+T96 净买门换轨+T98 剔尘埃人气换键+T105 剔狙击趋势键+T106 删集中度两门/短窗净买 20+T108 GMGN bundler 组退役/CD1 反作弊分级门上线；**T110（2026-11-03）起条件 fire 后加买信号发射节流（3000ms∧10 ticks∧帽 5 全局机制，见 T110 案；**T120（2026-11-05）tick 增量门默认退役——缺省 0=只剩时间窗+帽，显式正值可恢复，见 T120 案**）**；**T115（2026-11-04）v71 实验级发射帽 5→2（第三次检测=退场段接刀观察，见 T115 案）**；早期臂已撤（T84 撤臂 2026-10-29）；**T108b（2026-11-02）起 v67 二次买入关闭（repeat 腿删）+首买 cards 3→4（v55）**——单卡 BNB 0.001，单票首仓 0.004；**T112（2026-11-04）起 v70 实验级变体：净买门拆臂去 netL、短窗 20→12 笔（见 T112 案；库 v56 未动）**）

**T117（2026-11-05）起并存第二条买腿门链——「初始买入信号源门链」（signalGate 腿，纯盘面）**：携带 `signalGate` 段的买腿 condition 语义变为**触发条件**，fire 且 signal 落库成功后依次走**作弊门（二元版，grade 直接决策不走腿表达式）→ 买入点位分析门（BP 门，good/neutral 过）**两门都过才买；无叙事/GMGN/preBuy 任何层（与七个旧门字段互斥 fail-fast throw/400，见 T117 案）。首版载体=库条目 `signal-source-ladder-v1`（**现行 v10 十一腿**：t0b 12 笔·1 BNB·6 真持有者起步即最早臂 + t2-t4 热度递升 + N30/36/45 纯热度 + NL15/20/25 接近发行价三臂（v9 起带 `tradeCount >= 10` tick 数源头门）+ **RL15 重启臂（v10 新增，用户条件串原文）**，v10 起七 t/N 臂加价格门 `AND currentVsLaunchPct <= 80`（low 上界）+ **cheatRecheck 布尔全删、`recheckCondition` 因子表达式接棒（CD381：早臂族=`preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1`、NL 三臂=`priceBackToAlmostLaunch == 1`）**，全腿 `buyPhase:'first'` 每代币只买一次；谱系 v1 七腿→v3 十三腿→v5 九腿回测腿形→v6 删 t0a→v7 删 t1 8 笔档→v8 增 NL 三臂→v9 NL 加 tick 门→v10 价格门+RL15+recheck 表达式，见 T117/T119/T121/T122/T123 案；卡牌形状：引用实验买腿宜配 `cards:4`+`perCardBNB:0.05`——缺省 1 卡下「卖 1 卡」即清光=阶梯退化，T122 bt-v79 案）；触发即消耗（maxTriggers=1，门拒/超时不返还）+ 耗尽腿评估期排除次腿顶上（阶梯接棒）；**回测受控解禁（T121，2026-11-07）**——实验 `backtest.signalGateReal:true` 真调门链（缺省 false=signalGate 腿全量排除恒拒现状不变）。⚠ 引用实验须 `buySignalMaxPerToken ≥ 11` + `cheatCheck.enabled=true` + `buyPointCheck.enabled=true`（BP 门 disabled=fail-closed 全拒零买入）。

```
(tokenAgeSec < 90 OR tradeCount >= 25)                    -- 时窗：90s 快窗 OR 慢热臂（T70/v39：非尘成交≥25 笔，去 600s 帽；preFilter age 无上界=不裁慢热票）
AND marketCap > 4.7 AND marketCap < 27                   -- 市值窗 BNB 域（T84/v43 起 priceBnb×totalSupply 全域 BNB 断代；v34 曾 USD 3.5K-20K）
AND (narrativeRating == 2 OR narrativeRating == 3)        -- 叙事过门（C84 触发模型）
AND holderTrendSlopeExSniper > 0                          -- 趋势（T105/v52：跳过有 tick 的前 4 个不同 block=狙击手段，第 5 块起 ≥4 点上涨才出键，<4 点键缺失 fail-closed；旧键 holderTrendSlope 转纯观察）
AND maxCopyWalletHolderCircPct < 20                       -- 跟单名单单钱包最大（NULL fail-closed）
AND famousCopyWalletCircPct < 15                          -- 极著名钱包（0 语义）
AND (buyVolumeBnb >= 1.25 AND holdersExDust >= 10)        -- 人气门（T90/v46 起 AND「量人双达标」防刷量/多钱包微买；**T98/v50 换键 holders→holdersExDust**——剔尘埃口径：净持仓按首可靠价折算 ≥0.015 BNB 才计持有人（10-29 追裁定 0.002→0.015≈$10.5，$10 以下钱包不算有效承接），刷 holder 的尘埃钱包（单笔刚过 tick 尘门 0.001）不计；无可靠价票退化=holders fail-open；阈值 10/早期 5 不动=口径变小同阈更严）
AND (tradesNetBuyRatioLongWin >= 0 AND tradesNetBuyRatioShortWin >= 20) -- 净买门 AND 形状（T96/v49 换轨「短期开始涨，长期下跌趋势解除」∧ 长窗尾 100 笔净比非负；**T106/v53 短窗 40→20 放宽半档**——放行「短期温和上涨」形状；T88/v48 键名断代：长窗尾 100 笔 LongWin/短窗尾 20 笔 ShortWin，环空=null fail-closed/尾窗全卖=-100；阈值 40 承 T77/T70、20=T106；**T112（2026-11-04）v70 实验级：本行换 `tradesNetBuyRatioShortWin >= 20` 单门——netL 臂拆、短窗 netBuyWinTrades 20→12（factorParams 实验级覆盖，见 T112 案）**）
AND drawdownFromHighest > -70                             -- 崩盘接刀门①（v27）
AND crashSpeedPctPerSec > -10                             -- 崩盘接刀门②（v27）
```

**T93 退出三键 + T106 退出两键（纯观察键，FA 照算照落不进条件串）**：flap 路由门 `(platform != 'flap' OR tradesRouterPct >= 30)`（T70/v39 立——BI 案 router 份额爬坡独拦 12s，25s 行情里只剩拖慢）、`sybilClusterHolderCircPct < 60`（T72 立/T89 放宽 60——Meecot 案 100→59 稀释 150s 接顶全亏，sybil 高位票本身是关联簇拉盘形状）、`top2BundleClusterHoldCircPct`（T67 立/T91 后唯一簇门——换轴 top2HolderCircPct 前两大持有人合计）；**T106/v53 追加退出**：`top2HolderCircPct < 55`（T93 换轴门）+ `top1HolderCircPct < 35`（单钱包最大，T1 谱系）——持有人集中度门整族退役（T91 瘦身/T93 换轴/T95 早期臂放宽谱系终局），对倒/集中度形状改由 copy/famous 名单门+T105 ExSniper 趋势门+T104 stallClose 10s 快出接棒。

**T91a 流通分母口径（v47 起代码侧生效）**：全部 ÷circ 键分母=`max(_circTokens, Σ正净持仓)`——flap 税币零买入纯卖出钱包（初始筹码/税币接收方，Sell 在 Buy 永无）曾把 Σ买−Σ卖 分母压到低于真实在外筹码 → 键值虚高超 100%（孙权 top3=114% 案）；恒等式保证 ≤100、正常票逐输入 bit 不变。

第二层（条件串外，`gmgnCheckCondition`）：**T108/v54 起 bundler 组 `(marketCap < 10.7 OR gmgnBundlerWalletRatio <= 100)` 整组退役**（谱系：T82/v42 起 <8K→T84 10.7 BNB 早期豁免臂；bundler 门 v31 起 65→T89/v45 放宽 100=恒真死条件，删组与现行行为 bit 等价）；**buy-v2 v55 仅存叙事类型×issuer 分档门**（C85 适用集三类；event:W 已撤出=T73），GMGN API 失败 fail-open 放行（T14）；**buy-v2-repeat v4 整键删除**（T100 已删 issuer 臂后仅剩恒真组=GMGN 层不再真调 getTokenInfo，省配额）。GMGN bundler 维度的盘面形状改由 CD1 反作弊分级门接棒（同 v67 上线）。买腿 `maxExecutions=2`（**T89/v45 二次入场**：卖出后同腿可再成交一次）——**T108b 起 v67 repeat 腿整腿移除=二次买入关闭**（卖出后同票永不再进，库条目 buy-v2-repeat v4 留档可复挂）；首买 `cards=4`（T108b，v55）。

## 二、现行卖腿机制要点

- **sizing=卡牌唯一表达**（cards；sellPercentage 已退役 2026-10-24）；全清腿恒精确 1；卡账本 `cardTrade` 绝对值重放恢复
- 全部卖腿 bypass=false 走 **3.5s+5tick 双门槛确认**（首真起计不重置、断流票不得按陈旧快照卖、maxWait 逃生）；**T109（2026-11-03）起证据口径修正**：同笔链上 tick（txHash:logIndex）两段喂食双 touch 只计一份、扫描 null-touch 不凑证据（minTicks=5 恢复设计意图的 5 真笔），且卖腿可配 `sellDebounce:{minTicks,debounceMs,maxWaitMs}` 腿级覆盖（首真起算固化腿门）；**唯一例外 gang-trail-exit bypass=true**（T83：gang 曲线价纯函数无 tick=价格真冻结+App 确认分钟级人在环，与 AMM 快照失真语境刻意不同）
- 引擎级止损双腿（时间 `profitPercent<=0` / 价格）+ 断流票扫描兜底；用户裁定「所有卖出归卖出策略管」，现行实验以卖腿表达止损
- **T104 流动性止损 stallClose（2026-10-29 v63 起实跑；2026-11-02 v67 曾退役=用户指令「卖出臂中的断流臂（断流XX秒全部卖出）删除」；**2026-11-04 v71 复活（T114 用户指令「增加一个断流卖出的卖出臂，断流30秒以上，全部卖出」）——`stallClose:{stallMs:30000}` 配段即生效（机制代码留档未删的本意）**）**：持仓票距上一笔链上成交（FA lastTickAt）**>stallMs 全部清仓**——引擎级 `stallClose` 段（bypass 立即路径 + lockTokenAfterSell=false 放行再买臂），不配=关；实时 1s 墙钟扫描/回测 processTick 前虚拟时钟节流，10s 档回放净 +0.077 BNB/8d、代价=大票利润 −21%（详档 T104）
- 毕业卖：four.meme 市值/72 锚 + flap **资金口径**（池净入金，2026-10-24 替换价格锚）；live 毕业票路由 **PCS V2 外盘**（quote 盘二跳）
- 卖臂族：P4 市值清仓 4.5K / 120s 死票清仓 / rug-exit-account-arm（宣告账号删号删推→全清，v29）/ T79 地板 5500 全类目泛化（v43 起 5500+冻结 10s；**2026-10-28 追裁定冻结 10→16s**，现行 BNB 域形状 `<7.4 AND realHoldDuration>16 AND entryMcap 豁免臂`，v46 生效）/ **T80 回撤锁盈减仓臂·中档 -15（`peakProfitPct>=10 AND dd<=-15 AND 6K<=mcap<20K` 卖 1 卡 cd300s，priority 10 先于拱形 -35 全清；v44 `5be4c248` 2026-10-28 02:30 UTC 起实跑）** / **T97 高点停滞减仓臂（`peakProfitPct>=10 AND secSincePeak>60` 卖 1 卡 cd60 maxExecutions=2；FA 新键 secSincePeak=距持仓期峰值秒数；priority 10 数组序在 T80 前=时间停滞层先于幅度回撤层，打盈转亏 P13 全清之前；v55 编号被 T98 占用后重建 create-v56 换车，v56 `4ac10e23` 2026-10-29 04:05 UTC 起实跑）** / **T99 拱形回撤收紧 -25 下放低两档·减 1 卡（`peakProfitPct>=10 AND dd<=-25` `<8.1` 与 `8.1-27` BNB 两档卖 1 卡 p11/max1，三层梯队 T80 -15 减1卡→T99 -25 减1卡→拱形 -35 全清；SPERM 0x0590…7777 案 dd -41% 才 fire 动机；v58 `12ef2c48` 2026-10-29 起实跑）** / **T107 市值拱形时间全清臂（`mcapPeakBnb > 20.1 AND secSinceMcapPeak >= mcapRiseHalfSec` 全清 p10；FA 三键 token 全生命口径——X=首交易→最高市值耗时，峰值市值超 15K USD（=20.1 BNB @745）后距峰 ≥ X/2 秒未再破新高→全清；库 mcap-arc-fullclose v1，v65 `aed2091d` 2026-10-29 14:33 UTC 起实跑）** / **T113 pump 失衡全清臂（`realHoldDuration >= 30 AND sinceEntryNetBuyRatio >= 90` 全清 p5；FA 新键 sinceEntryNetBuyRatio=本仓成交锚以来 (Σ买−Σ卖)÷(Σ买+Σ卖)×100，锚=setBuyState 快照全史累计差值、补买轮各自重锚、入场后零交易 null fail-closed；v70 13 票探针：入场后 30s 仍单边买的 6 票 4 亏 -7~-37%（比特币银行/蝴蝶喊单/蝴蝶池/共建共赢全亏）；库 pump-imbalance-exit v1，v71 起实跑）**
- 手动交易四按钮（live/virtual，2s 轮询 CAS + 停止卖出锁）
- **T114（2026-11-04）v71 卖臂大修剪——12 删 3 改 1 增，26→15 条**（详档 T114 案）：退役=P4 市值地板/死票族 4 条（快跑 3.5-4K/底部等待/地板 5.5K/死票 120s）、rug-exit-account-arm（去叙事后无推特检测输入）、超买止盈 T85/T78、T84 早期臂离场族 3 条（上位/protect20/600s）；合并=P0(-50)+P2(-35) → 单一 `-40`（minTicks 8 继承）；调参=T99 两档 -25 减仓 max1→**4**+cd**60s**、拱形低档全清 **-35→-45**；新增=stallClose 30s 断流全清（T104 复活）。**现行 v71 15 条：-40 止损 / 时间止损 1h / 毕业①② / T113 失衡 / 收益 100%+50% / T99 -25 两档(max4) / 拱形 -45/-35/-25 三档 / T107 拱形时间 / T97 停滞 / T80 锁盈 -15 + stallClose 引擎级**
- **T116（2026-11-04）GMGN 进场验证卖臂（默认关未接线）**：`fourmemeWs.gmgnEntryCheck` 段（enabled 显式 true 才开；flap 经 _mergedWsConfig 同键）——持仓 holdSec（默认 180s）检查点查一次 GMGN `wallet_tags_stat`（smart/whale/renowned 三类在场数，探针实证分钟级票已填充），全零=无人接力 → FA 五键（gmgnEntryChecked/gmgnEntryPresent+三类计数）→ 卖臂 `realHoldDuration >= 180 AND gmgnEntryChecked == 1 AND gmgnEntryPresent == 0` 全清；任一在场=entered 留仓；unknown（失败/未索引/tags 残缺）fail-open 不投影不误卖 30s 重试；write-once per 持仓轮+清仓自清理+再买入重置；回测零接线因子恒 null（详档 T116 案）

---

## 三、Case 档案

### 甲、买腿门与策略库

### T188/FP22 持仓均等作弊仓臂（筹码结构维度二连：HHI<0.10 团伙分仓指纹）（2026-11-19；案源=T187 同研究链延续——基尼系数深化时发现高 gini 域混「独食/打散」两形状（老鼠舞 0xca5e12e1 top2=92% 但 gini 仅 0.78 的用户质询引出指标选型），换轴 HHI 后四窗归因；用户裁定原话「猫厨师/大美/币安锁 都出现了不正常的直线砸盘」「总体上，这一窗干掉没问题」「HHI 这么低是作弊票的概率比较高」「看看其它回测窗口的误伤吧……可以落」）：

- **指标选型（基尼→HHI 的数学根据）**：基尼=全员成对持仓差，被尾部散户人数推高（同样 top1=89%，尾部 2 户→0.39、60 户→0.87）——「top 集中度」语义被污染；**HHI=Σ(份额²)** 平方加权头部敏感、对尾部尘埃免疫（同形状 0.804→0.792 纹丝不动），可解释形式=有效持有人数 1/HHI。HHI 甜点带 0.10-0.35 与 posH<10 联合=两窗盈利主体（34+34 票 +0.91/+1.58「2~5 个相对均衡的主力」）；独食极值 ≥0.55 两窗 med m15Max 趴零（闷死形状）留观察。
- **臂（FP22 `even_split_crew`，同日二修加流通腿，线值三裁 15→18→16.5 折中）**：`holderHHI < 0.10 ∧ 流通占比 ≥16.5% → 拒`（首版纯 HHI<0.10 落地后用户追裁定「只控流动筹码比例高一些的——『不对劲』这种我还想救一救」：流通占比把「团伙拉升中段」（筹码未派发、肉还在）与「团伙残局」（已充分派发接刀必亏）切开；线值讨论=15（拦 17 票 −0.200 混合带全拦宁拦向）vs 18（拦 7 票 −0.202 但放走 0x531ddef1 −31%@17.9 最大单亏+T8a 案票币安一直都在）vs **16.5 折中（对拍终值：拦 12 票 −0.207 大亏全拦〔0x531d −31%@17.9/CEPE@18.0/DND/低电量/치이카와/Burn/BLACKLAB/五花羊〕/救 15 票 +0.428 大肉全保〔不对劲/猫厨师/프론티어/大美@15.3 混合带救回〕，BNCBSI +19%@16.9/0x5793 +15%@17.2 误伤知情）**——15-16.5 混合带（大美 +24%@15.3/币安共建/币安一直都在/누룽쥐 五正二负）划给放行侧；键源=cheat-snapshot `holderHHI`+`circSupplyPct`〔在场流通=Σ正净÷totalSupply，正净口径与全史净流出差 <1pp 线不受影响〕→ chip 切片；holderHHI null（<2 正净）或 circSupplyPct null（supply 缺）容缺放行——流通腿=救回条件 null 走 fail-open）。挂 CD 臂链 armHolderScatter 后。
- **主体级 HHI 对照（同日三修前研究，否证留档）**：用户提案「合并绑定簇后仍低集中才是问题」——同块首买簇∪等额桶 union-find 合并重算四窗：主体级 <0.15 四窗全正 +0.615（合并后仍低=纯散户打散无害：薄肌 hhiM 0.13/猫厨师 0.09），钱包级 <0.10 的 27 张里 19 张合并后 ≥0.10 升出（团伙分仓合并后主体集中度不低=有恶意主力）——**「低集中坏」在主体级口径被否证，反向加强钱包级线正确性**（坏票坏在组织分仓形态非无主力）；主体级 HHI 留档为识别工具（吕吕 0xe8cb59a8 0.37→0.47 揭示「主庄 59%+同块 6 钱包侧翼 34%」复合结构 vs 纯独食 cz4.ai 0.75→0.75 可区分，但 pnl 无方向）。
- **作弊机制实证（四窗 tick 级取证）**：团伙分仓（多钱包近似均分防集中度检测）天然压低 HHI——币安锁 `0x426c0acab93fda89ceed0026103e310195d57777`（bt-v155）开盘 6 钱包分批买拉到 +35% → **两秒三块 7 笔协同齐砸 0.8B（卖方名单与开盘买方一一对应）**33s 直线砸 −44pp，中间 0x6f9334/0xda0609 同钱包同块先卖后买对倒；大美 `0x61a1f7cf` 0.033B×3/0.123B×4 **同块等额捆绑拉盘进行时**；猫厨师 `0xdc212d5b…7777` 拉到 +116% 后 0x6ed933/0x699387 成对钱包两块 6 笔协同卖 0.87B（含单笔 0.306B）；「不对劲」`0xb84e7e0e…7777`（bt-v140 real+131%）0xffeb17/0x4d54f5 同块等额双买 0.148+0.148 后反复同块双卖+0xbcafff/0xbad177 同块双大买 0.5+0.495B 一秒回卖；프론티어 `0x0b46c992…7777`（+38%）每块 5 钱包成组进场连三块。**四窗全部「正票」均为团伙拉盘中段浮盈（砸前侥幸）与负票（拉完出货残局接刀）同生态两个时点=非误伤**。
- **四窗拦截面**（HHI<0.10，win1012=v155/win1019=v156/win1102=bt-v140 `6e75ed6d`/win1104=bt-v145 `2448116a`，同窗克隆链去重后四个独立窗）：v155 7 票 +0.137 / v156 9 票 −0.151 / v140 8 票 +0.292 / v145 3 票 −0.058，合计 27 票 +0.221；与 T187 重叠面（posH≥25∧非豁免）已由 holder_scatter 认领，**本臂独立增量 11 票**（posH<25 的均等分仓形状：v155 大美 13/币安锁 20/猫厨师 21/Ariie 13 + v156 追逐人生 20/BLACKLAB 16/我的人生 20 + v140 0x8894323f 19/프론티어 13 + v145 2 票）。
- **单测**：`_test_factor_prebuy_check.cjs` 187→**195**——W 段 8 条（W1 币安锁形状/W2 边界 0.099 拒 0.100 放/W3 null 容缺/W4 与 T187 独立并存互认领/W5 gates 门行/W6 猫厨师 0.081 拒+甜点带 0.25 放/W7 HHI 尾部免疫语义锁〔[50,50]→0.5 vs [50,25,25]→0.375〕/W8 版本 FP22）+版本断言四处 FP21→FP22。
- **余留**：HHI≥0.55 独食闷死形状（两窗 med m15Max=0）攒分布；生产灰度随 [[t143-factor-pre-buy-gate]] factorCheck 开关。

### T187/FP21 持有者打散臂（筹码结构维度立法）+ 基尼系数深化观察（2026-11-19；案源=bt-v156 `b8ae9f2e-832f-42db-bbda-8d8701aecb63`〔T167d/FP20 ladder v32+18 卖腿全门链，48h 未用外推窗 10-19~10-21〕+bt-v155 `dddbe79e-480a-402a-aa35-85a72d2f591e`〔win1012 36h 对照窗〕双窗成交面归因；用户裁定原话「基本上就是代币已经交易了一段时间，参与者比较多，筹码已经完全打乱形不成主力了」+「我觉得可以通过 top1-2 的集中度，把薄肌俱乐部救回来。雅迪X5 是一段闪跌闪拉，真实交易根本吃不到好点位。这个策略可以落，落到因子过滤模块即可」）：

- **研究路径**：用户先提「买点总流通筹码占全部筹码比例」轴（对冲 curVs 因发布价不同的漂移）——两窗全量买点重放（FA 同口径流通=Σ买−Σ卖剔尘÷totalSupply）**否证卡上限**（胜率/medMax/成交桶 pnl 随流通单调升、15-25% 两窗最肥 +0.847/+3.126，流通在 bonding curve 语境=买盘充分度非卖压）；低流通 <3%（占 17-18% 信号）质量差但门链几乎全拦（两窗 executed 1 张 −0.003）→ 前置=省门链成本非 pnl。**筹码结构维度**（重放 wallet→净持仓 map 买点快照：t1c top1÷流通〔T91a 分母〕/t1s top1÷总量/posH 正净持有者〔≈FA holders〕/exD 剔尘持有者〔≈FA holdersExDust〕）出形状：posH<10 主力盈利（两窗 +1.34/+4.52）、posH≥25 两窗一致全亏；t1s 3-6% 甜点带（「庄有分量未垄断」两窗 +1.08/+3.07，两端不亏做不了门）；t1c≥60 两窗反号否证（v156 −0.07/v155 +0.67——垄断门不成立的又一证）。信号面梯度平、成交面梯度陡=门链（BP retail_pvp 族）已在筛结构，前置增量集中在本臂。
- **立法（FP21 `holder_scatter`）**：`buyDerived.chip.posHolderCount >= 25 ∧ top1HoldCircPct < 45 ∧ top1Top2HoldCircPct < 60 → 拒`（键源 CD 锚窗口径 chip 族——D3.35 在场流通分母，与 FA holders 族同构）；**豁免臂**=top1-2 集中度任一达线（top1≥45 ∨ 前2≥60）=有主力承接在场放行（用户点名救薄肌 `0x51a17dda04f9da50558ded5e2ff7b3ba39907777`——FA 口径 h=19/exD=14 天然不进门，豁免臂两窗零触发=纯前瞻保护）；锚缺席 null 不评宁不拦（FP 惯例）。挂载=CD 臂链 `armLaunchSquad` 后。
- **对拍（两窗成交面 FA 快照 h + 重放 t1c/t2c 复刻）**：拦 15 票 Σ**−0.264** 止血（v156 10 票 −0.211/v155 5 票 −0.052）零误豁免（进场票 t2c 峰值 45%〔T91a 口径 `0x4c46df4c` 둥이〕，CD 口径放大约 1.1-1.2× 后仍 <60 线）；误伤知情面=3 张正票 +0.109（鲸航 `0x20f3be9e` +0.004 贴零/雅迪X5 `0x0c959153` +0.047 用户裁定闪跌闪拉吃不到点位接受/奶龙中央大学 `0x9d781fa2` +0.024）；亏损头部（DND `0x359309eb` −0.063/老板发财 `0xcd64c7a6` −0.063/低电量人生 `0xac9069a8` −0.057/치이카와 `0x0d78e5d0` −0.057，realPct −23~−32）共同形状=posH 27-51 ∧ t1c 13-28%=筹码散、无人主导。
- **线值口径校准**：重放 posH 与 FA 快照 holders 全信号面对拍 p50 偏差 1/p90=4（早期 400 信号偏差大是 sender 覆盖期），线值直接取 FA 口径 25/15 无平移；`h≥25∨exD≥15` 组合在 FA 口径拦截面 −0.30 vs 纯 h≥25 −0.26（exD 增量=币安神算子 `0xfba35830` −0.046 单票）——**落码取单键 posHolderCount≥25**（CD 口径 chip 无 exDust 键，增量小不值动输入通道）。
- **基尼系数深化（用户追需求「算一下持仓比例的基尼系数，主力已丢失的票很难起来」——观察轴留档不落门）**：正净持仓分布基尼两窗重放——①**门佐证**：T187 被拦票 gini p50=0.65/0.61 vs 放行票 0.45/0.45（「打乱形不成主力」在连续轴上确实是最分散区，门方向自洽）；②**无新止血面**：gini≥0.60 域两窗净 +0.42 非亏损面（薄利+个别大肉 v155 0.75+ 桶 med m15Max 409%），gini<0.30 两窗皆正（+0.32/+1.40，形状=少数对等大户均匀分）；盈利主体 gini 0.30-0.60 ∧ posH<10；③gini≥0.60 形状=「一两个大户+一群尘埃散户」med posH 15-17≈G17 N 通道（无散户入场）域重合。将来 T187 若连续化/换轨，gini×posH 联合是候选观察轴。
- **两窗口径备注**：flap 占 97%（827+826 token 中 805+816），fourmeme 面薄；两窗皆盈利窗无系统性亏损期，「无止血面」结论在亏损窗可能不同（流通占比维度同注）。回测 trades executed_at=墙钟坑（T182 同款）——成交买点时刻须用 signal.created_at 虚拟时钟 join。
- **单测**：`_test_factor_prebuy_check.cjs` 177→**187**——V 段 10 条（V1 DND 形状拒/V2 薄肌 h=19 不进门/V3-V4 豁免双臂/V5 边界严格 25/44.9/59.9/V6 null 容缺/V7 豁免键单缺走另一键/V8 gates 门行渲染/V9 事故反证 t2c 峰值票不误豁免/V10 版本 FP21）+版本断言四处 FP20→FP21。

### T147 bundle-wave-exit 锚后等额捆绑撤离臂——Echo 二案立法（2026-11-16；库条目 bundle-wave-exit v1）

**用户裁定原话**（btv134 复审组尾）：「（Echo 二 0xaa0710da…7777）买入后又出现异常现象（大量捆绑买入），需要立即卖出」。

**案源取证**（锚后 300s per-block 买侧聚合）：锚+3s blk 131209704 **9 钱包同块各 0.076（完全等额）**合计 0.688 + 锚+7s blk 131209712 **同批 9 钱包再各 0.033 双连块**——教科书拉抬阵列，fwd1min 冲 +34.4 后砸回 −10.5。塞单门（`exactEqualBlockMaxWallets>=8`）只看**买点前锚窗**，锚后 3s 涌现时买入决策已过——持仓期实时监控是唯一防线。

**实现**（T133 famous-entry-exit 同构，全事件驱动零时钟）：FA `_trackEqualBundleBuy`（挂 `_applyWalletAggregation` 头部 buy 行=wallet 终态段，每 tick 恰计一次）流式检测同块等额桶（amount.toFixed(4)=T74 evenCluster 同款 key，尘门单钱包 ≥0.01=CD405 同线，剔 `AGGREGATOR_ROUTER_ADDRS`）；**块切换结算**上一块取最大桶→`_maxEqualBundleWallets` 单调 max；**setBuyState 入场清零**（per-仓计数器语义=「本仓入场以来最大簇」——max 型差值会被入场前历史簇淹没〔入场后 5 簇在历史 9 簇下不可见，单测 C1 夹具反证〕，清零直读消灭该缺陷；补买轮各自重锚）；发射键 `sinceEntryEqualBundleWallets`（未持仓 null fail-closed；0=无新簇有证据零值）+FactorBuilder 快照透传。**defer 乱序鲁棒**：乱序回推下 pending 块提前结算=计数低估=不触发卖出=方向安全（宁漏不冒充）；实时直推/回测正序精确。库卖腿 `bundle-wave-exit` v1：`sinceEntryEqualBundleWallets >= 8`（**BP77 塞单门同线同值——同一形状同一根线**：买点前=塞单门拦买，买入后涌现=本臂接力）bypass+cards:'all' 全清。

**单测** `_test_since_entry_bundle_wave.cjs` 11 断言：Echo 主案（9×0.076→9；双连块单调保持）/尘埃路由非等额剔除（max=1 不达线；同钱包 Set 去重 8 恰达线）/入场清零（历史 9 簇屏蔽+入场后 5 簇可见）/未持仓 null/探针含键/FactorBuilder 透传/源码口径五锁。⚠手敲地址陷阱第三次实证：路由夹具首版地址拼错被真名单反证。FA 白名单 146→147（_test_fourmeme_fa_factors 同步）。

**部署**：`scripts/deploy-signal-source-strategies.cjs` 加条目（validateLegs 零错误=dry-run 过）；182 `--commit` INSERT。《当前最优买卖策略》卖腿 16→17（撤离族三 bypass）。

**余留**：生产引用实验须重建 config（copy-in）；触发分布观察（≥8 线灵敏度——Echo 案 9 恰过线，相邻块合并臂未做留余量）；defer 乱序低估窗的实测频率。

### T146/FP3 famous 两法因子门——btv134 复审轮用户两分法立法（2026-11-16；题集 FACTOR_PREBUY_VERSION FP2→FP3）

**用户两分法裁定原话**：「第一种，盘面尚未起来，famous 抢跑，如果持有过多，就很危险，它一般会选择砸盘；第二种，盘面已经热了一段时间，有 famous 参与比较多，它（们）已经收割一遍了，然后我们的低价策略在下跌后接到。这两种在我看来是需要拦住的」+追裁定「第二种我觉得不仅仅要看占买，也看一下占卖」+「好，落地吧」。

**61 张 famous 票全量验证**（btv134 复审收官数据 btv134-famous-full，roster v7 口径；famous 面单独净拖累 −0.18=本轮核心亏损源）：
- **一法（持重危险）**：famous 在场持有（自卖比 <70%——收割未完成）∧（薄盘未起=锚窗总买 <3 BNB ∨ 正在砸=chg30 <−15%）→ 17 张**亏 15 赢 2**（Σ−0.31）。「正在砸进行时」带（持有+chg30 −19~−40：蝲蝲蛄/食蟹猴/RL/BSI/悲伤蛙/SI二）**6/6 全亏零误伤**；薄盘带 11 张亏 9；误伤仅画地为牢双票（买后真拉升 +0.167）。
- **二法（收割砸盘）双门**：自卖比 ≥70% ∧ 占买 ≥10% ∧ **占卖 ≥20%** → 15 张亏 11 赢 4，净改善 **+0.318**。两个关键实证：①**收割完成即跌的倒计时，无需等跌**——「已收割+chg30 正」5 票（Kiki 32.1%/天仔 32.5%/币安联盟 26.3%/tConnect 25.2%/A村 21.7%）全亏（买在 famous 撑着的残余高度上等跌）；②**占卖是主杀伤轴**——famous 卖出占全盘卖出 ≥20%=「这轮下跌就是它砸的」；占卖 14~16% 不达线=盘面自己换手（屁屁 +0.066/鯨 +0.039/悲伤蛙二 +0.036 三张单门（占买 ≥15）误伤票被双门精准放行）。单门（仅占买 ≥15%）净改善仅 +0.198 且误伤 7 张 +0.21。误伤终版 4 张 +0.07（CALLCAT=组1 已裁拦截正确/魔丸+Echo二=捆绑拉升票/Callcat130 平）。
- **合计净改善 ~+0.46**（止血 −0.70/误伤 +0.237）≈本轮净利 45%。

**落地**（FP1/FP2 同构，`src/market-analysis/factor-pre-buy-check.js`）：`judgeFamousDanger(snapshot)` 纯函数——键源 `buyDerived.famousTraces`（roster v7，BP61 载体）+ `cheatDerived.totalBuyBnb` + `buyDerived.chg30Pct`；常量 `FAM_HOLDING_SOLD_RATIO=0.70`/`FAM_THIN_TOTAL_BUY_BNB=3`/`FAM_DUMPING_CHG30_PCT=−15`/`FAM_HARVEST_SOLD_RATIO=0.70`/`FAM_HARVEST_BUY_PCT=10`/`FAM_HARVEST_SELL_PCT=20`；拒码 `fam_holding_thin`（薄盘优先）/`fam_holding_dumping`（砸盘中）/`fam_harvested_dump`。主入口臂序=act 后评（act 拒因优先）、`enableFamous` 分臂灰度开关（缺省 true）、返回 `famous` 键随引擎 `info={...res}` 整包进 signal metadata `factorCheck` 段（零接线改动）。null 容缺：roster 缺失 famousTraces=null→不拦（轴不可评宁不拦，与 FP 总则「拒方向证据缺席不拒」一致）；wallets=[]→放行（有证据的缺席）。

**单测**：`_test_factor_prebuy_check.cjs` 59 断言（G 段 12 条：roster 缺失/无命中/一法三臂+薄盘优先序/画地为牢放行/Kiki 主案/屁屁占卖放行/路过型放行/天仔 chg30 正照拦/主入口臂序+灰度关/数值容缺）。

**前置依赖**：famous roster v7（32 址，本轮 v4~v7 连续四版收录 7 址）；③桶 famous_monopoly Jev 判定与 FP3 并存（Jev 判型留档、FP3 机械拦执行——Kiki/A村案证明 Jev 对已收录钱包执行不稳，代码化才可靠）。

**余留**：生产灰度随 `factorCheck.enabled`（T143 缺省 false，放行待用户裁定）；btv134 全量重放对拍（FP3 判定 vs 预扫 32 张）随本 commit 182 跑；roster 续扩时 FP3 阈值分布复采样。

### T145 ladder v22 双修：①破发豁免臂换历史锚 `launchMinVsFloorPct < 0`（滚动最低 vs min(常量,首买价)）②首两波挡臂 AND→OR 化（f0≥2 ∨ wave≥3 任一达线即挡）（2026-11-15；commit 47679974，库 version 21→22）

**①豁免臂语义修正**：用户质询「launchConstVsPct 因子的含义是否表达了『价格经历过破发所以前期买入者都走了』」——v21 的 launchConstVsPct=**现价** vs 常量=「此刻破发」的**当下状态锚**，立法本意是「**经历过**破发=前期买入者已离场」的**历史事实锚**（ASTER 触发时恰仍在水下 −17%~−21% 故 v21 三窗验证未暴露；深砸后反弹回发行价上方再触发的同形状票会被现价口径漏豁免——ASTER 滚动最低实测 −38.4%（3.4183e-9 vs FL 常量 5.5463e-9），触发时刻已反弹至 −17%）。用户三裁定：「小于参照锚即可；min(常量, 首买价)；替换」。FA 新键 **launchMinVsFloorPct=100×(`_minRelPriceBnb` 滚动最低可靠价 / `floorLaunchPriceBnb(常量, _firstBuyPriceBnb)` − 1)**——分母=T130 口径地板（min(常量,首买价)），**刻意不含 T134 滚动最低**（分子已是滚动最低，分母再含则 ≤0 恒真=豁免臂无条件真废掉首两波门，首版方案讨论中用户「低很多」措辞点破的坑）；严格 `< 0` 才豁免（=0=首笔即最低从未破位不豁免；低开票盘中创任意新低即豁免=阈值取 0 的知情取舍——低开横盘形状不豁免、低开后砸新低=首买者被套离场豁免）；null=未知平台/未见可靠价宁拦不冒充；launchConstVsPct 保留 FA 纯观察（现价口径注释留档）。

**②首两波挡臂 OR 化**：用户质询「`launchFirstBlockWallets < 2 OR launchFirstWaveWallets < 3` 这两个应该是与的关系吧」——字面是放行臂（任一不足就放），挡侧原本已是 AND（f0≥2 ∧ wave≥3 两证据都在才挡）；用户裁定改放行=AND（两安全条件同时满足）→ **挡=f0≥2 ∨ wave≥3 任一达线**（wave≥3 本身即「短窗 3+ 钱包涌入」的组织性证据，不必等 f0 也达线）。点名实例 0x6e3a9755…7777（bt-v134）：f0=1/wave=7/clu=1/age=23s——单先头+下一块 6 钱包涌入（2s 窗 7 钱包）被 v21 OR 放行臂放走，买入 43s 断流止损 −0.0108。

**门串（v22）**：` AND ((launchBundleClusterSize < 3 AND launchFirstBlockWallets < 2 AND launchFirstWaveWallets < 3) OR tokenAgeSec > 60 OR launchMinVsFloorPct < 0)`——挡=age≤60 ∧（簇≥3 ∨ f0≥2 ∨ wave≥3）∧ 非经历过破发；豁免臂对簇/f0/wave 三挡臂同放（同「开盘组织性进场」历史锚语义）。

**对拍证据**：a) **OR 化差集**（v20 期三窗实验放行票中 f0≥2 XOR wave≥3、age≤60∧簇<3）：A 窗 9 票（成交 2 净 +0.0132）/B 窗 7 票（成交 2 净 −0.0502）/C 窗 2 票（成交 1 净 −0.0310）——合计 18 票成交 5 净 **−0.068 温和止血**、误伤正票仅 A 窗 +0.0201 一张；形状 16/18 为 f0=1∧wave≥3。b) **豁免臂换键翻面**（C 基线 bt-v124 首两波靶面 41 票三键齐筛）：v21 豁免保持 3 票（含 ASTER −38.4% 历史锚稳定豁免）；**新放行 5 票（v21 挡→v22 豁免）成交仅 1 票 +0.0375 正票**、4 票未成交=豁免面扩大零损失；**新拦截 5 票全未成交零影响**——其中 4 张 v21 深破发豁免票（−29~−39%）v22=0 被拦：开盘即深低开（首买价即最低从未创新低）形状，v22 正确区分「低开」与「砸落离场」（首买 −40% 低开的票没有「收割后砸落」形状）。B 基线（81 age≤60 票未筛靶面）方向性：新放行 3 票 −0.0710/新拦截 2 票 +0.0440。c) 两改动交互：豁免臂会把部分 XOR 差集票再放出（0x6862f5fd f0=1/wave=3/v22=−2.32 → 豁免买入 −0.0482）——量级 C 窗靶面内新放行仅 1 成交正票，知情接受。

**实现注意**：deploy 脚本 CLUSTER_GATE 单点后处理（14 腿防手写漂移）；182 pull 遭三个 untracked 旧副本挡道（tmp-clone-bt-v130/factor-pre-buy-check.js FP1 旧版/_test_factor_prebuy_check.cjs ms 域旧版——均 origin/main 超集零独有内容，核对后删除放行）。单测 R 段 v22 十分支（R8=0x6e3a 形状反证）+T 段 launchMinVsFloorPct 九断言（T1 ASTER −24 简化形状历史锚钉死反弹漂移/T3-T4 低开票 0 与 −11.11 两态/T7 源码锁分母=首买价禁滚动最低）；launch_bundle 66/validate_legs 46/signal_gate 139/**fa_factors 35 全绿（顺手补登白名单三漏键：T142 launchConstVsPct+T143 factorPreBuyBlocked/factorPreBuyReason——两案落地时漏跑本件，键集 142→146）**。余留：生产引用 v22 需重启实验进程+豁免臂生产触发分布观察+A/B 窗老实验无 f0/wave 键的靶面精确对拍缺位（方向性证据替代）。

### T144 活跃度门迁因子购买前检查门（FP2）+ BP68 act 题整题退役：judgeActivityLevel low 四臂+ultra 两臂+双豁免（2026-11-15；用户裁定「活跃度低可以全部通过因子表达」+预扫描校准追裁定「只过滤极端的拿得准的情况，不要误伤；如果无论如何都很难拿得准那就不要搞了」+「Jev 的检测保持不变」；commit d2f1a0b1）

**立法动机**：act=low/ultra 的票终局不交易（cheat E 通道 unhealthy / BP activity_gate 拒）——烧 cheat 16 题+BP 4 题 Jev 才得「不交易」结论；纯代码前置判定省 Jev。**预期校准**：因子门在信号落库后评估拒不返还触发计数（省 Jev ✓省信号配额 ✗——与 Jev 拒等价无恶化）。

**judgeActivityLevel 判据树**（BP act 题七要素+⑦四臂+burst 档的机械翻译，锚=buyDerived.activity 嵌套 24 键+cheatDerived 扁平+burst 语境族）——**收紧版**（预扫描校准后）：L1 大比例无交易期=idlePct ≥60 ∧ 吞吐 <0.5 **极端联立**；L2 尘埃假活跃=中位 <0.05 ∧ 吞吐 <1；L3 单向死水=笔比 ≥5:1 ∧ 额比 ≥3:1 ∧ 回撤 <5%（极早窗 <60s∧<30 笔反锚豁免）；L4 临近死寂=中位尘埃 ∧ 吞吐死寂**两腿联立**；L5 结构性被 L2 遮蔽删除（L5 四腿含 L2 两腿=严格子集，臂序重排后确认）；U1 协同出货=末 10s ≥10 卖钱包 ∧ 买入趋零（≤2 笔 <0.1B）两腿；U2 极端密度 ≥150tpm ∧ idle<5。B1 burst 语境豁免（出口簇买 ≥0.3+背景冷——T143 同源）；B2 尾段激活豁免（尾 5s 买 ≥3 笔 ≥0.3B——题面⑥三段形状明线）。

**预扫描两轮校准**（v132 全量 1070 信号重放）：首版（题面参考线直译：idle ≥50 单臂/near_dead 单腿）low 809 行 **Newly-blocked 19 票 +0.4520 纯误伤**触发 gate 条款（Go Brrrrr 08:41:44 蓄势静默窗 near_dead 误拦 +0.2783 主源、BOSS +0.103 等 13 张正票）→ 用户裁定「只过滤极端的拿得准的」→ 收紧版 **low 460/ultra 76 行 Newly-blocked 5 票 +0.0170 近零**（Go Brrr +0.013/胖五 +0.006/唐爷爷 −0.002 止血/낚시광 0/凯恩 0）——Go Brrrrr/duanju 双豁免（tail_active）✓。**机械线 vs Jev 判读的差距根源**：Jev 有「背景校验只压不抬+判读权衡」弹性（临近段有真实买入就不判 low），机械单臂线抓不到——收缩到「全窗口径都死」的极端形状后两面对齐。

**BP68**：activity_level 题整题删除（题集 3 题）；mapper ACTIVITY_GATE_POOR_BUCKETS 删除+DIMENSION_IDS 出域；旧档 act 答案整体忽略不 throw。**cheat 侧零改动**（用户裁定「Jev 的检测保持不变」）：16 题同名题照判（activityExemptLevels=['high','ultra'] 豁免链 mid 不豁免照旧/E 通道 act low∧sbw≠burst 兜底照旧/sbw 题照判——因子门机械线漏判的 Jev 权衡面由 E 通道兜底）。reason 码 act_low/act_ultra 七分支+signals 页中文映射（JS 4.48）。单测 factor 47（F 组含题面六个低档正例+协同出货 72 笔 71 卖正例+主入口臂序）/lib 523/svc 41/cheat 三件/sg 139 全绿。

**余留**：灰度生产常开待放行（回测 config factorCheck.enabled 显式 true）；回测对拍 v133（预期 cheat Jev 调用显著下降+净额变化可归因）待用户指令。

### T143 因子购买前检查门（FP1，门链最前纯代码零 Jev）+ BP84 retail_pvp 迁出 Jev（0.29 视同 0.3+「只要买入过即可」追裁定）+ CD408 四臂升格独立门——duanju 0x65aebe91…7777 案三件同车（2026-11-15；commit 38576966+77dc156f）

**案源**：bt-v129 时间窗回测中 duanju `0x65aebe91…7777` 首笔买入 0.2994 BNB（一笔 0.3B 交易扣 gas）差 0.0006 没过「单笔 0.3+」线 → Jev BP 题 market_pattern 判 retail_pvp 0.54（贴线方差）→ pattern_gate 拒；买点后 20~90s 两笔 0.2469 大单进场拉到 +95%。用户据此前两问（「首买不就是 0.3BNB 吗怎么给个 pvp 盘」+「而且是个 burst 为何页面显示活跃度 low」——后者实为 cheat 侧 act 题 low 与 BP 侧 act 题 burst 两道题两个口径，页面并列易误读，拒因实为 pattern_gate 非活跃度门）立法。

**用户裁定七项**：①0.2994 视同 0.3（线定 ≥0.29，±0.01 与 ≥0.19↔0.2 对齐）落大户参与臂+量维度豁免臂两处（同块捆绑合计 >0.3 不动）；②新建因子购买前检查门纯代码零 Jev 放门链**最前**（「因子门的代价最小，在最前面」——被拒票连 cheat 16 题都不烧）；③retail_pvp 从 Jev 迁纯代码（「逻辑完全定死……准确，且不需要燃烧 Jev 的 token」；famous_monopoly/one_wave_dump 留 Jev）；④CD 四纯数值臂升格独立阻挡门全票检（CD400/401/403/405；CD380 wash 依赖 Jev 档留 cheat）；⑤CD401 按用户两分法（「完全机械→因子层给结论 Jev 不做；需判断→因子层只过滤结论交 Jev」）走路线 1=sbw 机械化代理线（burstWaveSeg 非空 ∧ 波贴近锚 ≤60s ∧ 中位尘埃 <0.05 ∧ 净流入 >0——裸 A 面 52 票被代理压到 4 票）；⑥PVP 大户参与**不要求在场只要买入过**（预扫描好似喵 +0.2249/−32° 案「大户单笔 0.4~0.5 买后立刻清仓离场+散单接棒成功」被在场口径全拦 +0.24 误伤——「要求在场误伤有点大，所以就把策略改成只要买入过就可以了」）；⑦②概念在 Jev Prompt 零呈现（「这个概念应该在 Jev Prompt 里头不做呈现」——题面如 PVP 从未存在过）。

**实现**：新模块 `src/market-analysis/factor-pre-buy-check.js`（FP1）——judgeRetailPvp 三步判定树（量维度豁免 volSingle ≥0.29 在场持有 ∨ 捆绑 >0.3 / 大户参与前置 act20≥2 ∨ act30≥1 买入过口径（在场三分降观察键）/ 承接轴数值化：承接在场=win30 买 ≥3 笔 ∧ ≥0.1B（镜像 BP74 线）、承接归零=win30 ≤0.03 ∧ 尾 10s ≤1 笔、大户未卖线 <5%；「卖完离场」形状**结构性归并**第二步 pvp_b 标签——0.2 级全体清仓 ⇒ 无在场大户 ⇒ 参与不满足，B10 锁）+CD 四臂升格门。门链接线：`_factorGateEvaluate` 挂 AbstractTradingEngine 与两门并列，两引擎 signalGate 块 `_sgRecordTrigger` 后插入（因子门→cheat 门→BP 门）；灰度 `fourmemeWs.buyPointCheck.factorCheck.enabled` 缺省 false=fail-open 放行；insufficient_ticks 放行（BP 门兜底拒不双拒）；拒因 `factor_gate_<code>` 域+metadata factorCheck 段；FA 投影 factorPreBuyBlocked/factorPreBuyReason **独立通道** setFactorPreBuyFactors（不共用 cheat 通道——_projectCheatFactors 整包 set 会覆盖）；BuyPointCheckService.evaluateFactorPreBuy 复用 settle/pullTicks/snapshot（一次拉数同时携带 buyDerived+cheatDerived=全部判据原料，零 Jev 零 state 零表写）。BP67 题集：market_pattern 桶域去 retail_pvp 三桶化+②桶题面三步整段删除+大户参与判读/同块捆绑买入两 state 行退役+②概念 prompt 零呈现；旧档 retail_pvp 答案重放=BP60 桶域外 throw fail-closed（设计内）。**单位坑**：snapshot dt 域=相对锚基秒，classifyWallet ×1000 比较恒真 bug 被 F2 蝴蝶案夹具抓住（追裁定后 participation 只看买入过——主判定链幸未受影响）。**单测**：factor_prebuy_check 38（判据树全分支+duanju 反证+四臂夹具+CD401 代理逐腿+源码锁）/buy_point_lib 583（BP67 锁+②绝迹锁+桶域三桶）/buy_point_check_service 41（FP 组：灰度关/minTicks 放行/零 Jev 零表写/anchorMs 截窗）+cheat 三件/signal_gate 139 全绿。signals 页因子门独立段+FACTOR_GATE_REASON_LABELS 七码映射+PVP 判定树十计数折叠面板（JS 缓存 4.46）。

**预扫描（182，bt-v129 全量 1077 信号/286 票同源重放）**：Newly-blocked（因子拒 ∧ 基线买）「买入过」口径下仅 1 张=강형과의약속 −0.0370 净止血（误伤面清零——好似喵 +0.2249/−32°/duanju 均精确放行）；CD 四臂升格零误伤；双拒 117 张=省 Jev 面；duanju 主案票 PASS（volSingle=1→act30=1→big_selling_absorbed 放行）。

**对拍验证（bt-v131，用户指令「bt-v129 同窗重跑对拍」+「跑完不跑更多」）**：⚠bt-v130（f927e187）因 182 主工作树被并行会话重置回 cfddf3da 跑于旧代码=无效载体行留档；有效版 bt-v131（f3dd5537）经独立 worktree（/home/ubuntu/richer-js-t143，不与并行会话抢主树）跑毕——**48 票 +0.2444（45.8%）** vs v129 基线 50 票 +0.5367（48.0%），零 bp_gate_fail。①**duanju 主案票精确兑现**：因子门 PASS（big_selling_absorbed）→ BP67 重判放行 → **exec=true 买入 +0.0293**（v129 时 Jev 误杀的票完整闭环）；②**Jev 节省实证**：cheat 调用 934→288（−646×16 题）+BP 调用 −7×4 题≈万题级/窗；③Newly-blocked 6 票 −0.1963：Go Brrrrr +0.2783（v129 窗冠军）被 `pvp_zero_absorption` 误伤（承接归零线在「暴风雨前静默」形状误判死盘——**已知缺陷观察项**）+加密货币首富 +0.0547（同分支）+강형과의약속 −0.037（预扫描预测 ✓ 止血）+父与子/BOSS/HomeBrew=门链方差（因子:-，v131 里 cheat/BP 拒）；④新进 4 票 −0.040（duanju+三张方差票）；⑤共同 44 张漂移 +0.0307 干净。**净账 Δ−0.2923 = Go Brrrrr 单票误伤主导**（承接归零线待收紧——候选：尾 10s 买=0 恒零+静默时长下限，或 zero 分支加大户持续卖前提；攒批待裁）。**预扫描与实跑差异根源**：因子门前置改变 maxTriggers 消耗时序 → 信号时刻漂移（v131 信号 1091 vs v129 1077）→ 不同时刻的因子判定——预扫描按基线信号时刻重放无法完全预测新时序下的判定。

**BP84 二修（2026-11-15 同日，用户裁定「pvp 盘的检测，不是只看买入侧，不看持有吗。为何搞这么复杂」，commit 44fc02d9）**：PVP 判定收敛为**纯买入侧单一等式**——像样买方=（单笔 ≥0.19 钱包 ≥2）∨（单笔 ≥0.29 ≥1）∨（同块捆绑合计 >0.3）任一在场即不落，**买入过就算不看持有/在场/卖压/承接**。首版承接轴（承接在场/承接归零/大户未卖/卖压归零四线+在场三分 classifyWallet）整体删除——归因：Go Brrrrr 取证（0xdae106c8…7777）显示 08:41:44 时刻 39 秒蓄势静默把承接归零线两腿喂满（win30 买额=0∧尾10s 买笔=0）误判死盘，3 秒后大卖砸出、12 秒后 0.56B 新资金进场拉起 +0.2783；承接/持有/卖压语义本属盘面其它门（entry_shape/活跃度门/Jev ③⑨）不管 PVP。Go Brrrrr 最终拦点=CD401（08:42:17 砸出被接形状：簇卖占比 44%≥30%∧卖额 ≥0.3∧代理线全腿，但簇内买 2.1B>卖 1.9B 净流入为正——**CD401 无承接腿与 CD400/403 姊妹臂结构差异**，承接腿候选攒批待裁）。

**背景活跃度腿（同日第三修，commit bb6d3911，用户裁定「burst 是突然涌入流量，然后可以豁免活跃度低/中；但是这个活跃度本来就高，不属于突然涌入是连着的，那就活跃度直接就是 high 就行了」+两臂同加）**：Go Brrrrr 取证证实**非 burst**——30s 槽 20+ 行/2-3 BNB 吞吐高活跃盘，39s gap 只是节奏喘息（Jev sbw 题全部 6 信号时刻判 0=none 佐证；真沉积=该盘 09:05 后 266s/514s gap）。缺陷=CD401 机械化代理四腿全是簇内性质无背景维度，≥30s 静默段定位器（CD406 给 Jev 判读层定的宽松线）被代理线直接当 burst 判定，高活跃盘任何喘息+密集流量都误判「沉积→突发」。实现：cheat-snapshot 新两键 burstPreSegTicksPerMin/burstPreSegBnbPerMin（静默段起点前 60s 背景窗——「静默之前盘面是否本来就热」）；背景腿 burstContextBackgroundCold（<0.5 BNB/min ∧ <6 笔/min=低/中背景才构成 burst 语境，任一超线/锚缺失不触发宁不拦）**CD401/CD405 两臂共用**（用户裁定两臂同加，常量 BURST_CONTEXT_PRESEG_* 判据同源）；静默 ≥30s+簇 gap<5s 常量不动（用户确认）。预扫描验证（v131 全部 1091 信号重放）：Go Brrrrr 在背景腿救回清单（旧命中→新不命中直接证据）；CD401 18→4 行/CD405 61→49 行（剩余=冷背景真沉积盘）；救回 17 张含 VETO +0.0921（v131 实跑已买到无实伤）。

**bt-v132 三修终局验证（2026-11-15，用户指令「重新回测，只回测最新数据集」——bt-v131 同窗同 config 唯一变量=代码三修，b67b7318）**：**51 票 +0.5963（47.1%）超基线**（v129 +0.5367/v131 +0.2444），零 bp_gate_fail。①**Go Brrrrr 精确救回**：v132 @08:42:17（与 v129 逐位同点位）买入 **+0.2783**——二修（承接轴删除解 zero_absorption 误拦）+背景腿（解 CD401 误拦）双误拦点全解除；②**duanju 主案票保持**：买入 +0.0293（v129 未买）；③救回 5 票=Go Brrrrr +0.2783+够中国 +0.0969（背景腿 CD401 救回清单兑现）+7DOGE +0.0366−HomeBrew −0.0236/강형과의약속 −0.0370（纯买入侧放行知情代价）；丢失 2 票 −0.0681（P小将/吊上天=时序方差）；共同 46 张漂移 −0.0213；④拒因域收敛：PVP 单码 pvp_no_big_participation 52 行（zero_absorption 318/absorption_dust 97 两码随二修消失）+CD401 六行→**零**（背景腿全收）+CD405 24→22/CD403 24→27/CD400 81→163（PVP 面收窄后更多票流到 CD400 臂=拒面转移非新增）；⑤cheat Jev 调用 288→664 回升（因子门拦截面正确收窄的代价——省配额仍相对基线 934 有结余）。

**余留观察项**：①CD401 承接腿（砸出被接形状——Go Brrrrr 08:42:17 形状已被背景腿救回，承接腿候选降级为冷背景盘内的加固项攒批；v132 零命中后攒批优先级更低）；②因子门 FA 投影键生产消费面；③灰度 factorCheck.enabled 生产常开待用户放行（回测实验 config 须显式 true）；④강형과의약속 −0.037 止血面随二修消失（其捆绑 0.3962>0.3 在纯买入侧口径下放行——知情取舍）。

### T142 破发豁免臂立法：ladder v21 门串加放行臂 `OR launchConstVsPct <= 0`——FA 新键=现价 vs 平台常量发行价（纯常量不吃地板），ASTER 0x31e20378…7777 案（2026-11-15；用户裁定原话「最前面一波已经过了，前面的所有狙击也罢什么也罢都已经离场了，价格已经完全破发，这种情况理应豁免」+豁免形状裁定「A 或 B 我觉得就行」→A 常量锚破发；commit 22c1b28c，库 version 20→21）

**案源=C 窗第三窗验证抓到 v20 反例**：C 窗（v72 源 edbd5b38，11-04T14:00→23:59:59 ≈10h，与 A/B 零重叠，用户指令「再找一个合适的虚拟实验作为数据源，再次测试这个策略」）三臂：bt-v124 基线 24 票 +0.4169（50.0%）/bt-v125 簇臂 23 票 +0.3641（43.5%）/bt-v126 v20 20 票 +0.0675（45.0%），v20−v19=−0.2966。「新增挡 4 票 +0.3384 误伤主导」细拆后性质大变——**4 张全部 chainRejected（有信号行），零 gateBlocked**；FA 快照（基线首信号 trendFactors）拆解：BEAGLE（f0=1/wave=2/clu=1）与 ZCASHERS（f0=1/wave=1/clu=1）门串因子根本不达标=触发被门串放行、没买是门链 Jev run-to-run 方差拒的（同刻同票 v124 门链过/v126 cheat 拒，CD319 族）；**唯 ASTER（f0=2∧wave=3∧age=21.2s）是首两波臂真拦**——首触发 17:08:44 被拦（无信号行）→91s 后晚入触发→cheat 门拒→整票错过。

**ASTER 全形状（用户 web 端 signals 页发现）**：17:08:22 首块 `0x319555bc` 买 1.202 BNB @+31.3%+`0xa0edc434` 买 0.299 @+47.5%（f0=2）→17:08:24 wave 块 `0xbae73f5a` 买 0.198 @+58.6%（wave=3）→17:08:28-43 **首两波钱包收割离场**（0x319555bc 分三笔清仓 1.213，末笔 0.632B 砸穿 **−24.0% 完全破发**）→17:08:44（age=22s）v124/v125 买入 @常量锚 −16.8%~−3.1%→17:08:44→54 **10 秒拉到 +131.3%**，v124 12s 后 P7 卖出 +0.1721。语义缺陷=f0/wave 是出生窗历史事实锚（首两波「曾经」组织性进场，age≤60 恒定），把「组织进场→立刻收割→清仓→砸破发→换手完毕的重启位」也当「接开盘刀」挡——正是 BP43 restart「盘面重新计算」的 FA 侧形状，60s 时间界对 22 秒走完一轮的快票不够。簇门无涉（ASTER clu=2）；现有 `priceBackToAlmostLaunch` 救不了（地板锚被砸穿后反弹 +19%>10）。

**豁免选型对拍（A vs B，用户裁定「A 或 B 我觉得就行」→A）**：A=常量锚破发豁免（新键 launchConstVsPct<=0）；B=首两波钱包净持仓豁免（语义更贴但实现重+ASTER 主导钱包已清仓仍有 0.299B 次钱包在场，绝对尘门口径不满足需比例口径）。**A 臂漏放面验证=三窗 20 张首两波臂新增挡票逐张取基线首信号 fire 价算常量锚相对价：A 窗 9 票全 +24~+48%/B 窗 7 票全 +7.7~+49.2%（止血 13 票零漏放）/C 窗唯 ASTER −13.0% ≤0**——精确只放 ASTER，分离带 20pp（最近邻 YiYi +7.7%）。实现注意：metadata.price 是 **USD 计价**（常量换算须 ×745 T84 率或同域相除）；首版验证脚本两层错（USD 误按 BNB 常量算出 +80000%+口径把晚入触发过的票排除成 0 票）。

**实现（ladder v20→v21，22c1b28c）**：门串=` AND ((launchBundleClusterSize < 3 AND (launchFirstBlockWallets < 2 OR launchFirstWaveWallets < 3)) OR tokenAgeSec > 60 OR launchConstVsPct <= 0)`，挡=age≤60 ∧（簇≥3 ∨（f0≥2 ∧ wave≥3））∧ constVs>0（**豁免臂对簇门部分同放**——同「开盘组织性进场」历史锚语义：破发=换手完成）。FA 新键 launchConstVsPct=现价/`_resolveLaunchPriceBnb(platform,quote)`−1（**纯常量、刻意不吃 `_floorLaunchPriceBnb`**——地板被砸穿后反弹掩盖破发），null=未知平台/未见可靠价恒 false 不豁免宁拦不冒充；FactorBuilder 快照透传。单测 R 段七分支+S 段 ASTER 形状反证（S1/S2 两键分离 −16.8 vs +9.47）+源码锁（发射块不吃地板）；launch_bundle_factors 54/validate_legs 46/signal_gate 139 全绿。182 --commit UPDATE version 20→21。

**C 窗 v21 验证（bt-v128，用户指令「只测试 8eddeb38（bt-v126）对应的数据集合即可，暂时不要测试之前的 A/B 窗」）**：bt-v128=bt-v126 config+门串尾 v20→v21（窗口/源逐位同 v126），**22 票 +0.3446（45.5%）vs v126 Δ+0.2771**，零 bp_gate_fail。归因：**ASTER +0.1721 精确救回**（实现与基线逐位一致）+BEAGLE +0.1487（门链方差利好回归，v125 簇臂同样买过，非豁免臂效应）−FIGHT −0.0394（豁免臂新进代价，买点破发票）−川腐 −0.0053（首触发被豁免提前 fire→消耗 maxTriggers+门链拒→晚入窗口消失的时序微变）+漂移 +0.0011——**剔除方差后豁免臂真实增量 ≈+0.127**。四行终局：v124 基线 +0.4169/v125 簇臂 +0.3641/v126 v20 +0.0675/v128 v21 +0.3446——v21 vs v19 −0.0195 打平、vs 基线 −0.0723 近打平，v20 的 ASTER 反噬修复。

**D 窗 v21 验证（bt-v129，回测时间范围新通道首跑；用户指令「机制改成了使用时间窗口……选一个数据较为完整的窗口，再次回测，不要跟 A/B 两个窗重叠」+「钉一下结果」）**：**bt-v129（4af09d63）= 50 票 +0.5367 BNB（胜率 48.0%）**，零 bp_gate_fail（1077 信号行：cheat 732/unhealthy 202/bp_assessment 93/executed 50）干净跑。新通道（cfddf3da 双通道立法）首跑验证成功——config 删 sourceExperimentId，token 宇宙从窗口内 wss_events token_create 派生（fourmeme 968+flap 4580=**5548 票**，不再绑定单一源实验的 experiment_tokens；ticks 缓存 scope=win-<start>_<end> 同窗共享）。窗口=[2026-11-03T15:00Z → 2026-11-04T14:00Z] ≈23h——与 A 窗（11-02T12→11-03T14:58Z）/B 窗（11-05T00→13:45Z）**零重叠**（用户硬约束），与 C 窗（11-04T14:00 起）边界相接不重叠；v69→v72 四实验接力采集无空洞。策略=bt-v128 config 逐位克隆（v21 门）。逐票：正票 24 张 +1.0862/负票 26 张 −0.5495；Top 盈利 Go Brrrrr（0xdae1…7777）+0.2783/好似喵 +0.2249/BOSS +0.1029/VETO +0.0921；Top 亏损半导亻 −0.0592/袁熙 −0.0510/中国屌会飞 −0.0503（亏损尾部收敛 −0.03~-0.06 无深坑）。D 窗为 v21 首个独立窗读数（无对照臂，用户指令单臂）：+0.5367/50 票=单票期望 +0.0107，与 v19~v21 系列各窗单位票期望（+0.008~+0.097）同量级正向。

**附带留档**：bt-v127（v65 源 aed2091d 23.8h 长窗 v21 首跑）跑至装载后被用户改指令中止，引擎优雅停 status=stopped **行保留**；v65 长窗（10-29T14:33→10-30T14:22，8218 token，与三窗零重叠的最长单一源）备将来测试用（新通道下旧源通道仍可用但已无必要——时间范围通道直接覆盖）。归因方法论教训两条：①「新增挡票」分类必须先分 gateBlocked（无信号行=门串真拦）/chainRejected（有信号行 exec=false=门链方差嫌疑）再下结论——C 窗 4 张「误伤」里 3 张是方差；②信号 metadata.price 为 USD 计价，跨域常量换算须同域。

### T141 首两波扩展门立法：ladder v20 全 14 腿门串改 `AND ((launchBundleClusterSize < 3 AND (launchFirstBlockWallets < 2 OR launchFirstWaveWallets < 3)) OR tokenAgeSec > 60)`——v19 簇门补「先头在首块+同波续单在下一块」形状（2026-11-15；用户拍板形状原话「X=2s ∧ f0≥2 这个策略吧，最符合我们理念了」+立法裁定原话「落吧，我觉得能接受」）

**案史链（同日三段）**：①T140 立法（v19 簇门）后口径扩展调研——「扩展为首块+下一有交易块合并首买 ≥3」会多挡 30 票（现门 42 基础 +71%）、止血型净 −0.207（B 窗全绿但 A 窗打平）、放走 5 张止血票，替换口径不可取未立法；②用户在候选形状中拍板「X=2s ∧ f0≥2」→ FA 两键立法（commit `6ba4562e`，回测载体未立法）+等价性单测（`_test_launch_bundle_factors.cjs` 40 例：出生窗入 map 不入首买/P 源码口径反证/Q v20 门串求值挡/放全分支+装载）→ 门控回测 A 窗 bt-v121 干净有效；③B 窗 bt-v122 撞 **TypeSafe 402 billing_error**（余额耗尽）判无效 → 用户「充值了」→ Jev 真调用探针确认恢复（`scripts/tmp-jev-probe.mjs`：静态方法 `JevClient.ask`+criteria dict 两修后 339ms answer=ok）→ 克隆重跑 bt-v123 → 双窗证据闭合 → 立法 v20。

**FA 两键（出生窗 90s 出生锚族，实时/回测同源）**：`launchFirstBlockWallets`=f0 首块首买钱包数；`launchFirstWaveWallets`=f0+**首块后 ≤2s 内第一个有交易块**（buy/sell 都算活跃，块首行时间差口径）首买钱包数之和——「狙击小队先头在首块+同波续单在下一块」合并计数；两键纯事实计数，f0≥2 ∧ wave≥3 提纯由门串组合表达。v19 簇键（同 block ≥3）只抓「整簇同块」形状，漏两波分布形状——v20=簇门 ∧ 首两波门联合：**挡=age≤60s ∧（簇≥3 ∨（f0≥2 ∧ wave≥3））**。

**双窗证据（同码同策略集，唯一变量=v20 门 vs v19 簇门；对照基线=簇臂，用户指正「基线应该是 aa8fb3b3」）**：
- **A 窗**（11-02→11-03，源 67803108）：bt-v121（54dac9c5）71 票 +1.9382（53.5%）vs bt-v116 77 票 +2.1568（53.2%），Δ−0.2186——**门串直接效应为正**：首两波臂新增挡 9 票止血 +0.1227（门串真拦 6 票 −0.0765+门链拒 3 票 −0.0462；正票 2 张 +0.0995=噜噜 `0x0d21b86a…7777` +0.0987 主导）；晚入路径 3 票 −0.0597（SI/POORNANCE，60s 后再触发入场照样亏）；共同票漂移 **−0.28 为门链 Jev run-to-run 方差**（CD319 同族，克隆对照噪声带 ±0.07 之外的主导项）拖累总 Δ
- **B 窗（干净重跑）**：bt-v123（f454a704）33 票 **+3.2098（54.5%）** vs bt-v120 40 票 +3.0193（42.5%），Δ**+0.1905**——分解近乎完美：首两波臂新增挡 7 票止血 −0.1902 **零误伤**（门串真拦 4 票：刘家郡/memectuk/傻福/TRENCHER −0.1238+门链拒 3 票：Dawn/YiYi/Mei −0.0664）+漂移 +0.0058（0 张 |Δ|≥0.03）；晚入 0 票
- **两窗合并**：首两波臂新增挡 16 票 −0.3129 全止血（正票 2/16），与 v19 直接命中 31 张止血同构叠加；vs 无门基线合并 +0.5494（A +0.3850/B +0.1644）；胜率两窗齐升（B 42.5%→54.5% 显著）
- **bt-v122（631bd2c2）无效跑留档**：跑于 TypeSafe 402 billing_error 窗口——cheat 门 jev_error **fail-open 放行**进 BP 门、BP 门 jev_error **fail-closed 硬拒**（`bp_gate_fail`），458/889 信号（51.5%）被拒、executed 仅 17（vs v119 51/v120 40/v123 33），拒因分布对照六实验（v115/116/121/119/120/123 全零 bp_gate_fail）坐实污染；行保留删否由用户裁定。**事故教训**：两门故障语义分裂（cheat 放行/BP 拒）=计费耗尽时买入被结构性压低而非全拒，回测有效性核验=先看 `metadata.execution_reason` 分布里 bp_gate_fail 是否为 0；Jev 402 不可重试直接抛。曾据 v122 得出「B 窗 +0.55 误伤/两窗 −0.77」错误结论（20 票 +0.68 是 402 拒出来的假象，门串真拦仅 4 票 −0.12），作废留档。

**实现（ladder v19→v20，`scripts/deploy-signal-source-strategies.cjs`）**：CLUSTER_GATE 常量换 v20 串（单点后处理循环追加防 14 处漂移，与 bt-v121/bt-v123 回测门串逐字一致）；头部 v20 版本史块+全腿 description 追加「v20/T141 首两波扩展门」；条目 description 前置 v20 段。本地 dry-run validateLegs 零错误（FA 两键 6ba4562e 已发射+P/Q 单测先证）→ 182 `--commit` UPDATE version 19→20（腿形/描述双变化）；单测三件全绿（launch_bundle_factors 40/validate_legs 46/signal_gate 139）。同步《当前最优买卖策略》v20 全文+CLAUDE.md 四处。被挡触发不消耗 maxTriggers（condition 层 fire 前拦）；回测窗未盖出生段的票两键 null 恒 false 宁拦不冒充（生产实时首 tick 起算无此问题）。

**引用注意（v21 生效面）**：库 copy-in 语义=改库不回溯已建实验，bt-v115~v128 回测行买腿仍是 v18 口径（v116/v120=v19、v121/v123=v20、v126/v128=v21 手工等价载体）；生产引用与下一轮回测自动吃 v21。已运行实验重启进程才见新库（当前无运行实验）。

### T140 开盘簇×早入口袋门立法：ladder v19 全 14 腿加 `AND (launchBundleClusterSize < 3 OR tokenAgeSec > 60)` + 创建《当前最优买卖策略》维护文档（2026-11-15；用户裁定原话「接受误伤，再创建一个文档，维护当前最优的买卖策略（因子配置信息）。」+门串确认「ladder 14 买腿 condition 尾加 AND (launchBundleClusterSize < 3 OR tokenAgeSec > 60) 没问题」）

**发现与双窗验证（2026-11-14，全档=auto-memory launch-bundle-cluster-early-entry-pocket）**：开盘段同块捆绑簇（`launchBundleClusterSize`=出生窗 90s 内最大「同 block 首买簇」钱包数，FA launch* 出生锚键 2026-10-17 立、此前纯观察）≥3 ∧ 早入场（age≤60s）= bots/分仓钱包组织性进场，「簇在场时买入」=接刀；60s 后簇筹码已换手价格已消化。双窗回测（同码 f9ee93d2 同策略集，唯一变量=14 买腿 condition 尾加簇门）：
- **A 窗**（11-02→11-03，源 67803108）：bt-v116（aa8fb3b3）77 票 **+2.1568**（53.2%）vs bt-v115（34e78e97）103 票 +1.5532（41.7%），净增 **+0.60**——三路闭合：挡掉面 26 票（22 票簇门直接命中止血 +0.2213+4 票门链方差 +0.1138）/交集漂移 +0.4960（10/10 变动票全部「门拦→晚入」：被挡触发不消耗 maxTriggers，60s 后条件恢复再触发）/新增面 0（门只挡不造）。诚实口径：硬止血 +0.22；晚入 +0.50 是单跑已实现值（路径运气未量化）
- **B 窗**（11-05，源 c6efed13，策略集与 v116 逐位一致——首版载体 v117/v118 误用 v102 老 config 被用户发现裸 `profitPercent > 100` 卖腿后裁定「肯定要用 aa8fb3b3 一致的交易策略」返工为 bt-v119/bt-v120）：bt-v120（415b4ea0）40 票 **+3.0193**（42.5%）vs bt-v119（883e2513）51 票 +3.0454（39.2%），Δ**−0.03 中性**——簇门直接命中 9 张净 +0.0184（7 负票止血 +0.1509 对冲 2 正票误伤 −0.1693：谷谷 +0.0964 cluster=3 age=17.5、100 +0.0729 cluster=6 age=39）；A 窗晚入路径 B 窗完全缺席（被拦票 60s 后无一成功再触发——快票死了或被门链拒）
- **两窗合并**：直接命中 31 张（A 22+B 9）实现 −0.2029=止血净 **+0.203** 真实同向（代表票跨窗重叠 ZELDA/SI/突突车）；胜率两窗均升。定位=中性偏正止血型门非利润型（保守 +0.17/双窗、乐观 +0.58）
- **误伤面（知情接受）**：A 元宝王 +0.122/万梗捏 +0.092/Insidejob/Carl；B 谷谷/100 两张正票（A 窗「剔除面零肥尾」结论在 B 窗不完全成立）
- **机理=结构非热度（与 act 门跨窗翻转发证对照）**：2×2 交互毒性格子仅「早入∧有簇」（A −0.144/B −0.477），其余三格全正（晚入∧有簇 B +2.369=最好格=memes 类在内；早入∧无簇两窗皆正=簇条件有独立判别力非年轻毒性马甲）；簇 3~6 × age 30~60 全组合两窗皆负无刀锋。act 热门跨窗泛化失败三轴（符号一致/零肥尾/网格稳定）本门全部满足。开盘后逐 block 扩展分析（208 token 出生段块 0-8）定标 60s 界：41-80 块段两窗胜率最低、>80 块（60s+）利润主导；块维度其余切面判别力弱不立新门

**实现（ladder v18→v19，`scripts/deploy-signal-source-strategies.cjs`）**：LEGS 定义后**单点后处理**追加（`const CLUSTER_GATE = ' AND (launchBundleClusterSize < 3 OR tokenAgeSec > 60)'; for (const l of LEGS) { l.condition += CLUSTER_GATE; … }`——防 14 处手写漂移，与 bt-v116/bt-v120 回测门串逐字一致）；头部 v19 版本史注释块+全腿 description 追加「v19/T140 加开盘簇门」；条目 description 前置 v19 段。本地 dry-run validateLegs 零错误（簇键在 FA `_buildFactorMap` 发射=三防线认得，bt-v116/v120 回测实跑先证）→ 182 `--commit` UPDATE version 18→19（腿形/描述双变化）。**60s 门恒在出生窗活值域内**（launchBundleWinMs=90000，60s<90s=不触冻结值）；回测窗未盖出生段的票簇键 null 恒 false 宁拦不冒充（生产实时首 tick 起算无此问题）；门在 condition 层 fire 前拦=被挡不消耗 maxTriggers；与 v18 15s 抢速门部分重叠（口袋主体 age 17~44s 在 15s 门外）。档位依据：组织性下限 3=evenCluster size≥3 同款先例；60s 界两窗网格定标。

**顺带清库**：deploy 脚本 ENTRIES 内 `low-zone-stall-exit`（T133 低位滞涨撤离臂）条目删除——v115 系当前最优 16 卖腿不含本臂且库里本就无条目（历史弃用态），保留会在 --commit 时 INSERT 复活弃用臂入库污染「从库引用」菜单；留注释防复活。famous-entry-exit v2 为 v115 系现役卖臂继续维护（SKIP 幂等）。

**《当前最优买卖策略》文档（`docs/当前最优买卖策略.md`，同指令第二件）**：维护当前最优买卖策略因子配置的活文档——买腿 ladder v19 十四腿 condition 全文（recheckCondition 两式/buyPhase/maxTriggers/bpPassLevels）+ 卖腿 16 条全文（按保命止损/毕业/获利了结/深回撤/拱形峰值/撤离六族分组，famous HOLD 豁免句单列）+ 机制配置（三必配键 buySignalMaxPerToken 15+cheatCheck/buyPointCheck enabled、卡牌 4×0.05、T110 节流、stallClose、回测特化 vs 生产默认差异表：awaitMs 60s/alwaysRecheck 回测 true 生产 false）+ 证据链（v110/113/114/115/116/119/120 回测行）+ 维护规则（改库→bump→同步本文档→台账→单测）。**策略演进同步维护本文档**入维护规则第一条。

**引用注意（v19 生效面）**：库 copy-in 语义=改库不回溯已建实验，bt-v115/116/119/120 回测行买腿仍是 v18 口径（v116/v120=手工等价簇门载体）；生产引用与下一轮回测自动吃 v19。已运行实验重启进程才见新库（当前无运行实验）。

### T139 launch 地板返工：撤销 T138 恒常量回退，恢复 T134 完整滚动地板 min(常量, 首买, 滚动最低)（2026-11-14；用户裁定原话「T138 回退吧，还是改成 配置/初始价格/后续价格 的最低价」）

**案史（launch 锚三度反向全链）**：T127（df9c7a6b）立平台 curve 常量 → T130（acf8835a）首买地板 min(常量, 首笔买入可靠价)，动机=67ad68e0/6efa11ce 低开票涨幅被常量口径系统性低估、27.5/40 价格门误拒 → T134（4e0f485a）滚动地板 min(常量, 首买, ≤t 滚动最低可靠价)，v100 族一 9/9 案方案三（idx2 −29.3%/idx192 −31.7% 首买后运行期新低而锚不动形状） → **T138（c37ab2ee，2026-11-14 早）整体回退恒常量**，据「低开票 curVs 被 min 低锚系统性抬高 ~20pp → ladder v18 十四臂 28.5 门+BP 统一位置门 28.5 误拒『价格略高一点买入不进来』」；**bt-v114（685c9518，132 票 +1.5848）即 T138 恒常量口径跑出的对照行** → **T139（本段，同日晚）用户复核后撤销 T138、恢复 T134 完整机制**——三要素地板：min(平台常量, 代币首笔买入价, ≤t 滚动最低可靠价)。

**实现**：`git revert c37ab2ee` 干净回滚（T138 是单一主题 commit、其后仅 b0e556b6 克隆脚本不碰代码），四模块恢复 T134 形状：①`launch-price.js` `floorLaunchPriceBnb(launchConst, minRel)` 导出恢复；②FA `_firstBuyPriceBnb`（write-once，`===0 && isBuy` 只认 BUY）+`_minRelPriceBnb`（滚动最低，BUY/SELL 皆更、min 幂等=乱序回放收敛）两 state 字段恢复，`currentVsLaunchPct` 与 `_countFamousNearLaunchBuy`（T133 famous 计数）两发射锚恢复 `_floorLaunchPriceBnb(_resolveLaunchPriceBnb(平台,quote), state._minRelPriceBnb || state._firstBuyPriceBnb) ?? state._relFirstPriceBnb`；③BP snapshot 地板原料=锚窗 rel 全量最低（T134 后 launchCovered 门退役——min 是窗内因果统计量，截窗长票窗内 min ≥ 全局 min=锚只偏高不冒充低锚）；④CD D3.66 `burstExitVsLaunchPct` 分母=floorLaunchPriceBnb(常量, 锚窗 waveTicksAll min)。自动继承零改动面与 T138 commit 记录一致（priceBackToAlmostLaunch/T133·T136 famous 计数区间/athVsLaunchPct·minVsLaunchPct 族/TPA asofRelFirst）。

**顺带修一桩存量断言漂移**：`_test_current_vs_launch_factor` I5 源码序锁（滚动更新点须在 famous 计数写点之前——同 tick 锚已含本笔价）的匹配串是两参 `this._countFamousNearLaunchBuy(state, priceBnb)`，而 T136（0abbaa30）给该函数签名加 `bnbAmount` 第三参改了调用点为三参且**未同步本测试**（文件不在 T136 改动清单）→ I5 在 T136→T138 两日间实际恒红未被察觉；本次 revert 后重跑当场暴露，修正为三参匹配串（序锁语义不变），断言旁注明漂移案由。**教训：源码锁断言的匹配串必须随签名改动同 commit 更新，否则假红会训练出「跳过该测试」的坏习惯。**

**单测 13 件全绿**（revert 恢复 T134 期望值+I5 修正）：current_vs_launch_factor 32（I/J 段恢复 T130/T134 期望：运行期新低锚同修/乱序三序收敛）/ since_entry_factors 72（J7c 恢复）/ cheat_market_reset 20（B2-B4b 恢复 T130 期望：低开 curVs=+25 事故反证归位）/ cheat_detection_lib 701（D3.66 断言恢复地板口径 ba5e 出口 +35.4）/ fourmeme_fa_factors 35 / buy_point_lib 589 / cheat_gate_engine 172 / backtest_quote_token_passthrough 9 / cheat_detection_service 200 / cheat_grade 133 / buy_point_check_service 37 / signal_source_factors 43 / signal_gate_engine 139。

**行为影响（知情恢复）**：T138 所据误伤形状随恢复重新在场——低开/新低票 currentVsLaunchPct 被低锚系统性抬高（6efa11ce −20% 低开票全生命周期涨幅虚增 ~20pp 量级），28.5 价格门对该族票的准入面重新收紧；用户在收到 T138 误伤分析后仍明确裁定恢复三要素地板=知情取舍，t0a/RL 等低位臂对该族票的覆盖预期由地板口径统一呈现。bt-v114（恒常量口径）与后续 T134 口径回测（bt-v115 计划）构成口径 A/B 对照。CLAUDE.md 主段已更新为 T134 完整口径+三度反向案史句；T133 段发射锚旧表述（`_floorLaunchPriceBnb(平台常量,首买价)`——T134 当年漏更）同步换滚动最低口径；CD cheat-snapshot D3.66 注释「T130 地板同分母」→「T134 同分母」。

**余留**：①生产实验重启进程才生效（FA state 进程内存态，当前无运行实验）；②bt-v115（bt-v114 config 克隆+T139 代码）跑 T134 口径对照待用户指令；③28.5 域观察（T129 挂账）：地板口径下低开票 curVs 抬高回归，与 T138 时观察方向相反。

### T137 KOL HOLD 两键：sinceLastFamousBigBuySec + recentFamousSellBnb——famous 高位入场延缓卖出（FA 观察键先行，2026-11-13；用户裁定原话「就是已经涨了比较大幅度，例如 100% 以上，的票，能不能用 famous 入场，进一步延缓卖出，吃到高点」→ 反事实成立（V2×R1 +2.32/V2×R3 +1.87）→「好，A。」=FA 立两键观察+克隆实验带完整 HOLD/释放机制回测验证）

**研究脉络**（KOL/famous 高位入场与卖出时机，全档=auto-memory kol-famous-study；V107 53 票基底反事实）：原始思路「famous 高位持续买入→抑制卖出」终局否证（ba5e famous 高位买卖秒级交织=对倒拉抬，净额口径在对倒盘恒正无区分力）；反向发现 famous 大卖/买入停止事件剂量单调（停前 5min 买 ≥1B → 15m 中位 -50.2%）。用户精确口径收口=**卡 fire 时 pp≥100（安全垫：只动已翻倍卡，利润锁定大半，ea78/4b4a 等 pp<100 场景被排除换安全）∧ 120s 内有 ≥0.1B famous 买（V2）→ HOLD 该卡到释放点**：V2×R1（释放=停止确认）+2.32（11 卡：28ad 4 卡 +1.50 吃到贴 ATH +1101% 49s/来财 3 卡 +1.04 贴顶 6s/ba5e -0.20 唯大负/谷谷 -0.02）；V2×R3（释放=停止∨首大卖先到）+1.87 且 ba5e 三卡转正。**V1（60s 净买 ≥0.3）被否**：famous 买入是间歇大笔非连续流，净额窗口口径漏 28ad 前三卡——触发口径必须「120s 内出现过一笔 ≥0.1B 买」。peak-protect（peak≥80∧回撤-35 全清）在 HOLD 期间天然充当强制释放通道（V108 ba5e 07:42:37 +0.0902 恰在 R2 首卖点附近），无需新兜底。

**实现（本条=FA 两键先行，条件串/库条目随回测验证跟进）**：
- `sinceLastFamousBigBuySec`（HOLD 触发载体）=距最后 ≥`famousBigBuyBnb`（缺省 0.1，factorParams 可覆盖）famous 买的秒数（(now−lastAt)/1000 toFixed(1)；now 由 buildFactorMap 传入——禁 Date.now 红线）；`recentFamousSellBnb`（释放臂载体）=`famousSellWinMs`（缺省 60000）窗内 famous 卖出合计（0=无卖出有证据零值非 null——「famous 没在卖」是有效证据）。**token 级键未持仓也发射**（观察用）
- 写点=T133 同款双段（价格段 deferWallet 门+wallet 段 smartBotEligible 补跑恰一次）；lastAt=Math.max 防回拨（defer 乱序晚到行不回退）；卖事件环求和交换律=乱序无害+摊销裁剪（>64 条裁 5×窗外头部）；挂 priceReliable 块（异常价行不构成在场证据）
- **null 语义 fail-open**：从未有大买/roster 未加载 → 恒 null → 裸比较恒 false → HOLD 恒不触发（无 famous 的票零影响——与 T133 near_launch 计数同向）
- 条件串形状（HOLD 臂，逐卡止盈腿 AND 链追加）：`profitPercent < 100 OR sinceLastFamousBigBuySec IS NULL OR sinceLastFamousBigBuySec > 120 OR recentFamousSellBnb >= 0.2`——IS NULL 臂=无 famous 放行（**缺此臂则 null 裸比较恒 false=全部 pp≥100 卡被误 HOLD，致命**）；释放=停止（>120s 无大买）∨ 首大卖（窗内 ≥0.2）；peak-protect 腿不加 HOLD（兜底释放通道保持原样）
- 单测 `_test_since_entry_factors` K 段 21 断言（精确值/贴线 0.1/防回拨/卖行不推 lastAt/窗边界/defer 双段恰一次/裁剪保窗内/HOLD 臂真值表五场景/源码锁/roster 空 fail-open）+ FA 键白名单 138→140（`_test_fourmeme_fa_factors`）+ FactorBuilder 快照透传两键（不落库即丢防线）

**bt-v110 回测验证达成（2026-11-13，80e3867f；V108 克隆唯一增量=五条逐卡减仓腿 idx4(P7 pp>100)/idx6/idx7(P11 回撤-25)/idx12(P10 secSincePeak)/idx13(P10 回撤-15) 条件尾 AND 追加 HOLD 臂；全清族/拱形/保命/peak-protect 刻意不加=兜底通道）**：**54 票 +3.4854 vs V108 +2.7163 = 净增 +0.7691**（克隆噪声带 ±0.07），卖信号 70→67 行（28ad 三卡合并进全清）。归因分解：
- **28ad Δ+0.7410 = HOLD 主战场兑现**：三卡（P7 pp=134/235+P10 pp=177）全部 HOLD（fire 时刻 fB=43/76/23s ∧ fS=0——famous 只买不卖），07:20:45 peak-protect pp=676 一次全清 4 卡 +1.5517B（V108 分卖只得 +0.81）——「吃到高点」教科书兑现
- **谷谷 Δ-0.0329 = 预期内贴线小负**：pp=102 贴线触发 HOLD，释放后 pp=37 卖出（反事实预测 -0.02 同量级）
- **来财/ba5e 零差异零伤害=首大卖释放臂精确工作（非失灵）**：182 FA 直喂重放对质（`tmp-t110-replay.mjs`，roster 加载后与实跑 bit 一致）——来财 12:32:18 fB=67 该 HOLD 但 **fS=0.2511≥0.2 释放臂当场放行**（12:31:14 起 famous 卖流 0.598+0.668+0.251+0.243=边买边卖对倒形状）；第二卡 fB=151>120 停止确认放行；ba5e 07:41:10 fB=null 放行、07:42:34 fB=19 但 **fS=0.6097 释放臂放行**（07:42:14 famous 首大卖=反事实 R2 救急信号点）——V2×R3「停止∨首大卖先到」的实跑版，ba5e 救急功能精确兑现
- 其余 ±0.05=stallClose 票买没买差异（alwaysRecheck Jev run-to-run 方差）
- **重放工具坑留档**：FA 模块级 roster 是 static async `loadFamousCopyWallets()` 外部调用填充（BacktestEngine:343/WssEngine:599 两引擎加载），裸 `new FA()` 重放必 fB=null——重放脚本必须先 await 加载
- vs 反事实 R3 +1.87 差额=来财 +1.04 未兑现（释放臂 fS≥0.2 保守：famous 卖 0.25B 即放，反事实 HOLD 到 12:36:35 贴顶）——释放阈值/窗口为后续调参面

**余留**：HOLD 臂是否入策略库正式条目+生产实验待用户裁定；释放臂调参面（fS 阈值 0.2/famousSellWinMs 60s）；样本警告=正贡献集中 28ad 一张（+0.74，「吃足大金狗」本意，无大金狗窗口零触发零伤害）；冲击成本未计（28ad 顶附近逐卡放 <10% 冲击估计仍 +0.5 量级）；单日窗口跨窗未验。

### T135 ladder v18：t0/t0a 最早臂加 tokenAgeSec >= 15 抢速门——bt-v102 买点因子分析立法（2026-11-11，abb70b81；用户裁定原话「好，加。然后回测」）

**前置因子分析**（bt-v102=c961a49d，BP74 版 109 成交票/胜率 36.7%/净 +2.0922；三轮交叉 `/tmp/factor-v102*.cjs` 留档 182）：买点 `buyPoint.anchors` 115 锚+cheat levels 16 题档位+触发腿+首卖出路全量分桶，找胜率/收益提升方向。

**立法依据（年龄分桶单调，最强信号）**：P1 腿（t0 6 笔臂，93 票主体）按买点 tokenAgeSec 拆——≤12s 30 票胜率 27% 净 **-0.37** / 12~25s +0.49 / 25~200s +1.32 / >200s 15 票胜率 60%。全体腿 `age<15s` 精确拦截面 36 票净 -0.25：**止血 24 票 -0.70 vs 误伤 12 票 +0.45（净增量 +0.25/+12%）**；误伤最大仅 NoStock +0.16（age=13 贴线）；大正票 memes(+0.66)/M4GA(+0.63)/来财(+0.51)/小四(+0.49)/吉祥(+0.13) 与 t0 立法案票吉祥 ea78（age=24）全部不过线。**语义**：15s 内走完 6~9 笔=开盘 bot 抢速盘（BP ④「开局抢完衰竭」的 FA 侧画像）；t0b（12 笔）起不加——<15s 形状样本不足无区分度。

**同批否证方向（留档防翻烧）**：
- 「尾5买<3 笔拦截」：误伤 11 正票 +0.93（含小四 +0.49/吉祥 +0.13/海水过滤器 +0.09 三张 stall_burst 大肉票）vs 止血 -1.17 → 打平还杀肉票，弃
- CZ 盲区「尾10 卖>买」：来财本身尾 10 卖 ×20 钱包却 +257% 反证（卖压巨大≠要跌），正负票无区分度，弃（BP74 攒批撤销）
- 豁免通道反直觉再证实（bt-v90 同款）：无豁免 healthy 直过 22 票胜率 14% 净 -0.36 < activity_high 豁免 37% +1.16 < stall_burst 71% +1.29——**豁免票才是盈利来源，不收紧豁免**；CD397 新 sbw 判法 19 票 63% +1.34 优秀
- 断流止损 72 票 -1.31=最大单出口亏损但属果非因（burst 15 票断流合计 -0.00 不亏，亏的全是非 burst 死票）；利润兑现靠 P7 回撤臂（7 票 +2.68）
- chg5>6.6 桶（正在涨）胜率 52% 净 +2.08 显著优，但来财（chg5 -16.71 +257%）反证「拦急跌」不可一刀切

**改动**（`scripts/deploy-signal-source-strategies.cjs` v18，182 --commit 已部署库 17→18）：t0/t0a condition 尾加 `AND tokenAgeSec >= 15`（FA 因子键既有，`tokenAgeSec=age×60` 同源；触发前 FA 层拦=不烧 Jev 配额）。t0b/t2-t4/N/NL/RL 十二腿不动。

**顺手修 deploy 脚本两处误报 UPDATE**（每次重跑必无谓 bump）：①dup 查询漏 select `description` → `descChanged` 恒真；②`strategy_library.legs` 是 jsonb（Postgres 规范化键序）→ `JSON.stringify` 顺序比较恒不等——比较改键序无关规范化（递归 sortKeys）+补 select；v18 部署验证两卖条目正确 SKIP（不再 1→2 空 bump）。

**回测**：bt-v103=b9e0f341（克隆 bt-v102 同窗同源：buyStrategies 换库 v18 快照 14 腿全 cards:4，卖腿 17 条原样 100% 臂在）——**85 票 | 胜率 37.6% | 净额 +2.2469 BNB (+13.22%)**（钱包口径 100→102.0657 +2.07%）；vs bt-v102 109 票 36.7% +2.0922：**净增量 +0.1547、胜率 +0.9pp、成交票 -24**。

**净增量归因**（v102↔v103 成交票 diff 对拍，`/tmp/diff-v102-v103.cjs`+`/tmp/verify-age-cut.cjs` 留档 182；账目闭合 +0.2395-0.0729+0.0009-0.0127=+0.1548 ✓）：
- **年龄门干净拦截 27 张净 -0.2395 → 止血 +0.2395**（与静态预期 36 票 -0.25 高度吻合）：u15 36 张中 9 张被其它腿 age≥15s 后接棒/t0 二次触发买回（苍蝇/吉祥/谷谷/施工鸭/我丢雷老某/TRENCHER/FlapGuy/SI/羊王），真正消失=27 张 u15+FOM；止血票与静态止血 24 票高度重合（OCTO -0.0712 领衔）
- **FOM（age=23s≥15）被门链 run-to-run 方差误拦 -0.0729**（v102 正票，v103 Jev 换桶拒）——非年龄门效果
- **新增 4 张 +0.0009**（汽茫 +0.0345/meme.jpg/菲比/﷽﷽﷽﷽，门链方差）
- **同票漂移 10 张 -0.0127**：9 张=u15 接棒票路径变化（谷谷 u15→接棒 +0.0327→+0.1292 更晚买更赚 / TRENCHER +0.0139→-0.0421 / 施工鸭 -0.0010→-0.0484 接棒点更差，双向方差非单向损耗）+屎壳郎 -0.0001 级
- 亮点观察：**羊王在 v103 被 cheat 门拉黑** `[A_strong:slow_grind_pump,E_low_activity]`（v102 age=2s 买入 +0.0108）——但 v103 接棒 9 张之一仍成交 +0.0113（t0 触发在拉黑前已完成）；GNusmas 回放结束强平 -21.53% 收尾

**结论**：年龄门立法兑现——止血量级与静态分析吻合（27 张 -0.24），实跑净增量 +0.155 低于静态 +0.25 的缺口全部可归因（FOM 方差误拦 -0.073+接棒路径方差 -0.013），无未解释残差。

**余留**：age 15 线敏感度（12/18 未扫，单窗口样本不细分）；「正在涨」买点方向（chg5 正桶优势）无立法载体攒批。

### T134 滚动地板：launch 锚推广为 min(常量, 首买, ≤t 滚动最低可靠价)——v100 族一 9/9 案方案三落地（2026-11-11，4e0f485a；用户裁定原话「第三，一个轻微的补丁，就是如果出现价格比首交易/配置价格更低，那么以其为准」+第 17 批 idx164 正式裁定「点位偏高，修正相对价格计算方式，如果出现了比配置价格/首买低的价格，以新价格为基准」）

**机制**（三消费点同源换锚，前置调研=`scripts/cheat-detection/data/launch-price-three-options-research.md` bccd9dca）：
- **T130 地板原料推广**：`floorLaunchPriceBnb(const, x)` 的第二参从「首笔 BUY 可靠价」推广为「≤t 滚动最低可靠价」——FA state 新增 `_minRelPriceBnb`（processTick priceReliable 块滚动更新；**min 幂等=defer 双段喂食/任意序回放收敛**，≤`_firstBuyPriceBnb` 恒成立）；**sell 低价同样入地板**（真实成交价，不限 BUY——FA `_firstBuyPriceBnb` write-once 仍只认 BUY，发射层已换）；锚只降不升（回升不回拨）；无下移速率上限（报告待裁细节 2 按缺省执行）
- **三消费点**：①FA `currentVsLaunchPct`+T133 `sinceEntryFamousNearLaunchBuys` 区间门（锚与发射口径同源不变）；②BP snapshot 锚窗 `rel` 全量 min（**launchCovered 门退役**——min 是窗内因果统计量：截窗窗内 min≥全局 min 恒成立=锚只偏高不冒充低锚，旧门针对 write-once 首买的中途窗冒充形状对 min 语义无意义）；③CD snapshot burst 锚族（`burstExitVsLaunchPct` 等分母）waveTicksAll 全可靠价 min
- **回测 as-of 防前视天然满足**（报告待裁细节 3）：三消费点全部按信号/锚时刻截窗计算（BP/CD 锚窗重算、FA 进程态滚动），绝不吃全史最低

**182 对拍读数（bt-v100=11fc182a，族一 9 票信号锚，tmp-t134-launch-parity.cjs）**：
- **复算旧==生产旧 9/9**（含同秒多笔按 (block_number,log_index) 链上真序——id 序≠链上序，idx192 首秒两笔 4.4905/4.1271 链上序 4.1271 在前）——对拍管线正确性验证
- **信号锚处 T134 增量有限（诚实读数）**：idx182 +3.4pp（launch 5.4025→5.2582=sell 低价入地板、22.6→26.0 仍过门）/idx143 +0.9pp/idx95·164·165·2·192·180 六票不变——**族一 9 案的深跌大多发生在买点之后**（损失来自 crash 后市，as-of 锚修不了事后；idx192/180 的窗内低点 T130 首买地板已捕获）
- **锚追踪语义验证达成**（末点全窗对照）：旧锚全程不动制造「破发/贴发行价」幻觉（idx2 -16.3/idx180 -16.0/idx182 -10.4/idx192 -8.2=almost_launch 域可买），新锚正确追到全窗 min（idx2 3.9229e-9=-29.3%/idx192 3.7868e-9=-31.7%/idx180 4.0015e-9=-27.9%，与调研全史 min 逐一吻合）——「深跌后反弹、现价距真实底部很远但 vs 发行价看着不高」的低价幻觉显性化=立法语义在机制层兑现；研究「9/9 命中」指机制域覆盖（min 是运行期新低非起点错），非 9 案历史 gate 决策翻转
- idx167 memectuk bt-v100 无 BUY 信号无成交（review 票链路不在本实验，留档）

**单测**：`_test_current_vs_launch_factor`（H/I1-I3 断言随语义更新+**新增 J 段六断言**：运行期新低下移/只降不升/低开+新低复合/乱序 min 收敛/min>常量不降锚/outlier 尘假低点不砸锚；I5 源码锁含滚动更新点先于 famous 计数写点的 indexOf 序锁）/`_test_cheat_market_reset`（B3 夹具改纯高开+**新增 B4 滚动地板段**+B4b launchCovered 门退役断言）；顺手补登 T133 批漏登 FA 键白名单两键（actTotalBnb/sinceEntryFamousNearLaunchBuys——`_test_fourmeme_fa_factors`）

**影响面**（统一门 28.5/盘型位置门⑥≤10/BP priceLevel 六桶/ladder 十一臂 28.5/CD burst 第四腿/CD381 priceBackToAlmostLaunch/T133 famous 区间门全部随锚自动生效）；**余留**：方案二 four.meme 读 K（token_create 异步 `_tokenInfos` word10 闭式 P₀，修 21.8% 高开档锚错）待第二批落地；idx164/165「反弹可观即偏高」的门槛侧问题（minVs-aware 门）不在本案权限内攒批

### T133 四条批量：t0 6 笔+两次 Jev（maxTriggers 2）+actTotalBnb 低活跃门（买腿全腿+镜像卖臂）+famous near_launch 入场撤离臂；库 v17（2026-11-10，46d4d44d；用户裁定原话「再允许 tradeCount 为 6 的数据允许过两次Jev模块」「使用因子表达出"低活跃度"这个情况，请在买入条件中，也加入，毕竟买入是不接受低活跃度」「买入后有 famous 钱包在 near_launch 区间内入场，立即全部卖出」「代币在价格 low 区间（不包含 near_launch 区间），活跃度掉到 low，立即全部卖出」）

**四条逐项**：
- **① t0 笔数门 7→6 + `signalGate.maxTriggers` 1→2（t0 专属）**：「允许过两次 Jev 模块」=首次 Jev 门拒（cheat/BP 任一门拒）后允许再判一次。**无双买实证（三道防线）**：`_onFactorsUpdated` 买腿分支入口 `!_buyingTokens.has && status !== 'bought'` 门 + live `_runBuyEvaluation`/回测同位 `status === 'bought'` 单仓 return + T132 per-tick 路径防重入——买入成功后第二次触发永不被评估（计数不消耗）；首次门拒/执行失败 → status 不变 → 下个满足触发条件 tick 用掉第二次 Jev。触发计数 per (token,legId) 进程态（AbstractTradingEngine `counts >= (maxTriggers ?? 1)`）。**cheat/BP 双门 minTicks 7→6 同线配套**（DEFAULTS；T131 8→7→T133 6）——t0 6 笔档触发即过预门。**信号帽连带**：t0 两次+其余 13 腿各 1=最坏 15 信号/票 → 引用实验 `buySignalMaxPerToken >= 15`（v16 时代 14）。
- **② 各处 27.5→28.5（BP69 同车，见 BP 台账）**：deploy 脚本十一臂（t0a/t0b/t2-t4/N30/N36/N45/NL15/NL20/NL25）+BP 统一门常量；RL15 ≤20/RL10 ≤10 刻意不动。
- **③ famous 进场撤离臂（库 famous-entry-exit v1）**：FA 新键 `sinceEntryFamousNearLaunchBuys`（T113 差值 latch 家族）——全史单调计数器 `_famousNearLaunchBuys`（famous roster 钱包可靠价买入逐笔过 near_launch 区间门 `curVs ∈ (+10,+40]` 计数；launch 锚与 currentVsLaunchPct 同源 `_floorLaunchPriceBnb(平台常量,首买价) ?? 首可靠价`；锚不可得不计数宁漏不冒充；**curVs 取 toFixed(2) 与 currentVsLaunchPct 发射口径同源**——裸浮点在边界 10% 处 P0*1.1/P0 残差 >10 误计，单测 J1 锁）+setBuyState 时刻快照 `entryFamousNearLaunchBuys`+持仓期差值 `Math.max(0, 当前−快照)`（补买轮各自重锚；未持仓 null fail-closed）。**计数双段喂食**（smartBot 同款）：写点①processTick 价格段（priceReliable 块 `!deferWallet` 门）+写点②`_applyWalletAggregation` 补跑段（`price_accepted: true` 透传置位）→ 每 tick 恰计一次，直推/defer/回测三路径 bit 一致。卖腿 `sinceEntryFamousNearLaunchBuys >= 1` bypass cards:'all' 全清——BP61/65 案法（famous 在场=收割前兆）立法到交易侧。
- **④「低活跃度」单一因子表达 + 买卖双侧镜像**：FA act\* 家族第 9 键 **`actTotalBnb`**（10s 滑窗买+卖合计，`_activityFactors` 派生）——阈值 0.1 依据=CD act 题「1 BNB/min 死寂线」10s 折算 ≈0.167 取略放宽（金额吞吐比笔数重要）；ea78 n=6 时刻 10s 窗 0.751 BNB 远超线不受影响。**买腿**：全 14 腿加 `AND actTotalBnb >= 0.1`（买不进低活跃度——与 T133 指令④）；**卖臂**（库 low-zone-stall-exit v1）`currentVsLaunchPct > 40 AND currentVsLaunchPct <= 80 AND actTotalBnb < 0.1` bypass cards:'all' 全清——low 区=BP43 六桶 +40~80 **刻意不含 near_launch +10~40**（贴发行价的低活跃是黄金点域非撤离域）；已脱离发行价区+成交枯竭=滞涨死盘立即撤。两臂 bypass 立即路径=「立即全部卖出」语义（不等 3.5s+5tick 确认窗——与 stallClose/毕业卖同族保命腿待遇）。

**单测**：since_entry J 段 7 项 39 全绿（区间口径/名单外+卖腿/差值 latch 三态/未持仓 null/defer 双段恰一次/名单缺失/源码锁五件——J7b 区间判据+J7c 锚链同源+J7d FactorBuilder 透传+J7e null 域）+activity L 段 6 项 49 全绿（精确公式/真值表/窗过滤/探针/透传/禁 Date.now）+buy_point_lib 494（BP69 断言同步：边界 27.6 放行/28.6 拒）+双门服务 DEFAULTS=6 源码锁。

**部署**：库 16→17 UPDATE（signal-source-ladder-v1）+famous-entry-exit/low-zone-stall-exit INSERT（182 --commit）；bt-v100=首引用实验（克隆 bt-v96：14 买腿 v17+18 卖腿+帽 15）。

**bt-v100 读数（11-10 终态，938 信号 BUY 824）**：成交 114 票 **+0.0242**（盈利 30/114）vs bt-v96 +0.9421/57——净额回落定性归因=BP61-66 ③桶收紧拦掉 bt-v96 大赢票（28ad +0.3045 等）+28.5/t0 6 笔/BP68 spike 放宽摊薄，非 T133 四条本身变差。**maxTriggers=2 精确生效**：P1 triggerNo 分布 {1:106, 2:156} 全局 max=2 超限 0；0x338a 米票严格 2 行（初读「6 个 P1」=读数正则 `/P1/` 误匹配 P10-P13 的统计污染，专项 probe `/P1[^0-9]/` 验证）。**28.5 域（curVs∈(27.5,28.5]）**：78 行 BUY 9 笔 executed（Dawn 28.21/赵公主 27.83/YiYi 28.37/帕鲁家族 27.92/NoStock 28.12/SB 27.65/毛根女子 28.48/持械入宋 28.14/FLAPLESS 28.12）。**两新卖臂触发 0/0**（回测窗口样本未遇 famous near_launch 入场/low 区滞涨形状，生产首触发待观测）。cheat grade 分布 {cheat:424, unhealthy:133, healthy(豁免←cheat):167, healthy(豁免←unhealthy):61, healthy:39}；BP rule {pattern_gate:110, gates_passed:114, entry_gate:41, activity_gate:2}。**28ad 拒案**（07:15:42 t1=cheat A_strong 四联拒→07:15:54 t2=cheat activity_high 豁免过但 BP ③薄盘臂拒）引出 **BP70 ③桶 burst 重启盘尘埃残仓豁免臂**（63fc3326 版本内不 bump，判型对拍 10/10——详 BP 台账 BP70 案）。**余留**：28.5 域误放观察（「再继续观察」）；两卖臂生产首触发；t0 6 笔臂触发面生产分布。

### T132 signalGate 触发腿 per-tick 评估（绕 debounce burst 合并）——ea78 t0 点位零信号双重根因修复（2026-11-10，313f161c+61f4d57c+18cfd8f2；用户指令「修复后，单独的回测一下 0xea78…」兑现链）

**动机（事故现场）**：ea78（flap）n=7（05:48:33，+21.61%）与 n=8（同秒，+27.75% 破 27.5）**毫秒级同 block_time 秒**。T131 落地后两次单票回测（4087f6cc/a53dd50b）均零 BUY 信号——裸 FA 重放（registerToken platform:'flap' + DB 行逐 processTick + buildFactorMap）n=7 时刻四键真（tradeCount=7/buyVol=1.529/holdersExDust=5/curVs=+21.61），引擎内却零触发。**双重根因**：①TickDebouncer burst 合并——n=7/n=8 同刻进同一 burst，fire 回调 `_runBuyEvaluation` 在 fire 时刻重读因子已含 n=8 → curVs 27.75 破线翻假，单 tick 真窗被吃掉（实时引擎同形状同样 miss）；②tickBuildSkip 默认开时未持仓窗内票（C 类）主循环 factors=null，per-tick 挂点首版写在 `if (factors)` 内=恒短路——ea78 全程未持仓=纯 C 类，per-tick 一次都没评过。**第三 bug（首跑实锤）**：StrategyEngine.evaluate 的 excludeStrategyIds 消费 `.has`（与 _signalGateExcludedIds 同型=Set），首版四处传数组 → `excludeIds.has is not a function` 回测 failed（回测二未崩只因 ② 恒短路从未执行到）。

**落法（三 commit）**：
- **T132（313f161c）**：signalGate 触发腿 per-tick 评估绕 debounce——本 tick 因子直评命中即 `_buyDebouncer.clear` + 直调 `_evaluateBuyPath`（opts.evalExcludeIds 限定只评 signalGate 腿，混合腿实验 legacy 行为 bit 不变）；防重=`_evaluateBuyPath` 入口 buyingTokens.add；回测 eval 进 `_inflightEvals`（`_advanceDebouncer` 下一 tick 前 drain，n=8 翻假因子永不覆盖 n=7 判定）。debounce 防毛刺对触发腿冗余（maxTriggers 消耗+T110 节流+门链 fail-closed 兜底）。基类 helper `_signalGatePerTickExcludedIds()`（null=无 signalGate 腿快速 no-op）。
- **T132b（61f4d57c）**：回测 C 类票（tickBuildSkip 未持仓窗内）signalGate 实验现补全量 `buildFactorMap`（fire 路径同款重读）；非 signalGate 实验恒 null 快速跳过零成本，tickBuildSkip 性能收益对 legacy 实验保留。
- **T132c（18cfd8f2）**：排除集全链 Set 化（基类 helper 返回 Set + 两引擎 per-tick 并集 + 两 `_evaluateBuyPath` 并集 length→size）。

**单测**：signal_gate_engine 131（E10 四断言改锚+C 类补 build 锚+Set 锚）/backtest_tick_build_skip 43（C5 距离上限 400→3000 放宽）全绿。

**回测（ea78 第四跑 2fad5c9a，v16 库+t0 腿）**：**链路全通读数**——`05:48:33`（=北京 13:48:33=t0 立法点位）t0 腿（legId buy_0_1/P1·首买，v15 序 t0=p1）正确触发；cheat 门真调 healthy（levels 全 low，cached:false）放行；**BP 门拒在 none 统一位置门**：market_pattern=none（正常盘面，②③⑥异常桶均未判）→ 现价 +27.8% > 27.5 → rule=pattern_gate prob=0.98 拒（entry_shape=spike 0.49 同向）。**根因=BP 锚窗秒粒度**：锚=block_time≤created_at 行集，n=7/n=8 同秒 05:48:33 → 锚窗恒含 n=8（actTickCount=8、mcap 7.09=n=8 价实锤），现价取锚窗末价即 n=8 的 +27.75%，差 0.25pp 破线。**语义判定=保护正确非 bug**：n=7/n=8 毫秒竞态下真实可成交价已是 +27.75%，BP 用 27.5 拒掉=T129「系统不买 >+27.5%」的正确执行（entry spike 0.49 同向佐证）。结论：t0 立法点位「触发即有效判定」达成（信号正确发出+cheat 过），该票最终不成交是价格保护门设计内代价；ea78 09:59 回落段死结（cheat 判定域）已随 CD395 回退不处理留档。

### T131 ladder v15 十四腿：t0 最早臂（7 笔档）+ cheat/BP 双门 minTicks 8→7——ea78 开盘 25 秒窗差一笔案（2026-11-10；用户裁定原话「针对这个问题，增加一个买入臂吧。cheat 重新解析并不能解决这个问题」「之后的买入点位肯定远不如早期的」+ minTicks 红线配套裁定「可以适当降低一下，例如降低为 7」）

**动机**：吉祥 ea78 `0xea7886d5…7777`（flap，token_create 2026-11-05T05:48:04Z=北京 13:48:04）形状=「开盘贴发行价慢攒 25 秒 → t+30s 17 笔 2.26 BNB 拉到 +131% 永久离开买窗，此后 4h 最低 +67%」：用户质询「13:48:33（北京）为啥没发出信号？他的购买点应该在这个时间点之前」——逐 tick 重放四门实证 t0a（9 笔/1 BNB/6 人/≤27.5）在唯一价格窗（开盘前 29 秒）内**差 1 笔差 2 人全程未同时满足**（t+29s 时 n=7/买额 1.53B/钱包 5/curVs +21.6%；t0a 要 9 笔第 8 笔已 +27.8% 出窗、第 9 笔 +44.8% 深出窗）；8 笔档同样死结（第 8 笔 +27.8% 恰破 27.5 线）——**笔数门 7 是唯一能接住该点位的档**。同日 CD395「拉黑票价格重检臂」立项施工后被用户回退零落地（「感觉这不是针对这个 case 的方案，建议先回退，不要引入更多变量」+「担忧对于 cheat 票在上涨后归零区间翻盘」——ea78 的 09:59 回落段死结归 cheat 门判定域非本批职责，回退后引擎三文件 git restore 零残留）。

**落法（`scripts/deploy-signal-source-strategies.cjs` v15 + 两 service DEFAULTS）**：
- **t0 最早臂**：`tradeCount >= 7 AND buyVolumeBnb >= 1 AND holdersExDust >= 4 AND currentVsLaunchPct <= 27.5`（RECHECK_EARLY 早臂族式重检；priority 1 起步即最早臂，原 t0a…RL10 顺移 +1 成十四腿；库条目 version 15→16）。笔数门与预门同线=触发即有效判定；4 人门低于 t0a 的 6 人（ea78 t+29s 实测 5 钱包，v5 旧 t0a 6 笔档同为 4 人门先例）。风险留档：极早窗 7 行证据 Jev 判定方差大，由门链（cheat 16 题+BP 题集）兜底；触发面自然收窄（「低开慢攒+点火即拉飞」形状——开盘即冲快的票价格迅速 >27.5 不触发）。
- **minTicks 8→7 配套**（`CheatCheckService`/`BuyPointCheckService` 两处 DEFAULTS）：7 笔触发时锚窗恰过双门预门不再 insufficient_ticks 白烧（BP 锚 anchorTickCount ≥ tradeCount=7 恒成立）；生产 config 无显式覆盖（DEFAULTS 直效）。历史 v5 t0a 6 笔档（无价格门时代 69 触发被删）/v7 删 t1 8 笔档均为不同参数不同环境，本次 7 笔档带 27.5 价格门+门链环境重生。
- **signals 页旧文案顺手修正**（`experiment_signals.js` ?v=4.44）：insufficient_ticks 分支「未判定·放行——BP9 裁定放行」为 BP9 时代残留，现行 BP10=硬拒，改为「未判定·拒——BP10 裁定 insufficient_ticks 硬拒（数据不够就挡住）」。

**单测**：validate_legs 46/signal_gate_engine 127/cheat_detection_service 140（Y1b 改显式传 minTicks: 8 保锚截窗用例本意、Z2-2 短窗夹具 7 行→6 行随 DEFAULTS 降——「天然短窗 insufficient_ticks」语义断言锚定新默认线）/buy_point_check 36/cheat_gate_engine 170 全绿（其余用例显式传 8 自洽不受 DEFAULTS 影响）。

**回测**：ea78 单票回测四跑（backtest-token-case.cjs，bt-v98 基底+库 v16 换腿）——前两跑（4087f6cc/a53dd50b）零 BUY 引出 T132 双重根因修复（见 T132 案），第四跑（2fad5c9a）t0 腿正确触发+cheat healthy，BP 统一位置门 27.5 拒（同秒 n=8 价 +27.8%，保护语义正确）——详读数见 T132 案。

### T130 发行价地板补丁：launch 锚=min(平台常量, 代币首笔买入可靠价)——低开票 currentVsLaunchPct 族换地板锚（2026-11-09；用户裁定原话「我发现很多币的第一次购买价格，低于普遍代币的发布价格……这里再打一个补丁，如果代币首次购买价格低于我们配置的代币初始价格，那么地板改为首次购买价」；例票 67ad68e0/-4.9%、6efa11ce/-20.2% 两张 flap quote 盘）

**动机**：flap quote 盘（及个别低开票）首笔成交价可显著低于平台常量（67ad68e0 首笔 buy 5.2737e-9 vs FL 常量 5.546e-9=-4.9%；6efa11ce 4.4263e-9=-20.2%）——T127 常量锚下这类票 currentVsLaunchPct 整体抬高（6efa11ce 首 tick 即 +20%=low 档），near_launch(≤+40)/almost_launch(≤+10) 位置判定与 T129 27.5 价格门系统性失真：低开票的「发行价」事实是首买价不是常量。

**落法（`launch-price.js` 新函数+三个消费者）**：
- **`floorLaunchPriceBnb(launchConstBnb, firstBuyPriceBnb)`**：无常量锚（gang/未知）返回 null=调用方保留旧口径首可靠价；`firstBuy > 0 && firstBuy < const` 取 first 否则 const（min 语义只降不升，高开不抬地板）。
- **FA（`FourMemeFactorAggregator.js`）**：state 新增 `_firstBuyPriceBnb: 0` write-once（processTick priceReliable 块内首可靠价冻结点之后 `=== 0 && isBuy` 才冻结——只认 BUY 行，回放任意序收敛、defer 两段喂食价格段同步到达无竞态、FA state 全史内存=天然全局首买不受窗口限制）；`currentVsLaunchPct` 发射锚链 `_floorLaunchPriceBnb(_resolveLaunchPriceBnb(...), state._firstBuyPriceBnb) ?? state._relFirstPriceBnb`；**`priceBackToAlmostLaunch`（CD381 重检锚）走 factors.currentVsLaunchPct 自动吃到新锚**，`_anchor.minVsLaunch` 单调 min 口径不变。
- **BP snapshot（`buy-point-snapshot.js` launch 族）**：`constLaunch !== null` 时 `firstBuyRel = launchCovered ? (锚窗首笔可靠 BUY 行价 || 0) : 0` → `launchAnchor = floorLaunchPriceBnb(constLaunch, firstBuyRel)`——**launchCovered=false（截窗不含出生段）时宁用常量**（中途窗首行不是「首买」，不冒充）；launchPriceBnb/athVsLaunchPct/minVsLaunchPct/currentVsLaunchPct 四键全换地板锚；gang 无常量维持 rel[0] 旧口径。
- **CD burst 锚（cheat-snapshot.js，CD392 同车）**：burst 波起点 `burstWaveStartVsLaunchPct` 分母同款地板（waveTicksAll 首笔可靠 BUY 行价）。

**ladder v15 不变**：本批无腿改动（价格门阈值照旧读 currentVsLaunchPct 因子，换锚后低开票读数自动修正）；若低开票密集上线导致 27.5/40 门实际放行面变化，属语义修复非阈值漂移。

**单测**：`_test_current_vs_launch_factor.cjs` 新 I 段五断言（低开 +25/高开不降锚 +20/write-once 只认 BUY/gang 无常量旧口径/源码锁）；`_test_cheat_market_reset.cjs` B2-B4（BP 低开 launch=首买/高开常量/launchCovered=false 用常量）；13 件相关单测全绿（cheat_gate_engine 170/detection_service 140/detection_lib 640/grade 135/market_reset 17/mem_pull 109/buy_point_lib 476/buy_point_check 36/signal_source 43/signal_gate 127/fa_factors/quote 9）。

**回测（bt-v94，2026-11-09，四改同车）**：例票 6efa11ce 시룩 bt-v91/bt-v92 零信号 → bt-v94 05:36:41 P1 触发（cheat 拒）/05:36:54 P2 触发（cheat→豁免 activity_high+BP assessed）成交 4 卡净 -0.0320——地板锚让首 tick 读数从 +20%（low 档）回到 almost_launch 域、价格门过→信号链闭合；例票 67ad68e0 英伟达SI 3 信号触发（04:34-04:35 P1/P2/P3，两版均无信号）但全被 cheat 门拒（grade=cheat 无豁免资格）——触发层修复到位、门链照常把关非 T130 职责。注意 6efa11ce 实际成交地址 `0x6efa11ceafb7af0b56b37e9140c0c390077777`（flap 票尾 7777=常态）。



**动机（bt-v91 涨幅 Top10 前期低点分布复盘）**：254 票池涨幅 Top10（+499%~+1426%）**前期最低点全部在 +23.9% 以内**——memes +1426%（前期最低 +0.9%）、苍蝇 +1200%（+3.3%）、来财 +1200%（+16.6%）、高大上 +1041%（**-10.9% 破发**）、M4GA +772%（+0.9%）、突突车 +663%（+0.3%）、吉祥 +652%（+12.9%）、7 +543%（+0.3%）、Dawn +525%（+12.0%）、海水过滤器 +524%（-0.6% 破发）；6 票前期低点 ≤+3.3%、2-3 票直接破发（=RL 臂目标域）。**所有大涨幅票的入场窗口都在 +27.5% 以下——门上界 80 收进 27.5 不损失任何正收益分布、砍掉全部 +27.5~80 追高域**（该域无正收益分布支撑）。分界线 27.5=用户给定（涨幅 30% 以下减半档容差）。

**改动（`scripts/deploy-signal-source-strategies.cjs`，库 version 14→15）**：t0a/t0b/t2/t3/t4/N30/N36/N45 八臂 `AND currentVsLaunchPct <= 80`→`<= 27.5`（v10 价格门）；NL15/NL20/NL25 三臂 `<= 50`→`<= 27.5`（v8 NL 价格门）；**RL15 ≤20/RL10 ≤10 刻意不动**（已低于 27.5 上界，重启臂深区分档保留）；recheckCondition/量门/priority/腿数零变化（13 腿不变）。锚=T127 平台 curve 常量（fourmeme 4.496e-9/flap 含 quote 盘 5.546e-9，BNB 域）。

**同车**：CD390 cheat 豁免收紧（activity 桶对 cheat 全档关闭，详作弊盘台账 CD390 段）——同一次批量裁定第 2 条；回测对照=bt-v92（克隆 bt-v91 同窗，ladder v14 库快照+CD390 门语义）。

**验证（bt-v92 `0514e1bc` 完整窗口同窗重跑，11-09 跑毕）**：**净 -0.1063/24 票（7 正 17 负 29.2%）vs bt-v91 基线 +0.9039/62 票（27.4%）——净额差 -1.01**。分解：交集 21 票 -0.4308→**-0.1092（改善 +0.32**，27.5 门砍掉交集票更差入场点）；新进 3 票 +0.0029；被砍 41 票 **+1.3347**（13 正）——**T129=最大砍面**（BUY 信号 1642→1123，+27.5~80 回落域触发消失；大正票 M4GA +0.515 复合损失——06:57 +47 域 t0a 触发被砍、07:52 回落域再触发时 burst 窗口已变形被 cheat 门拒、78cd05cf +0.409 v92 零信号）；grade 方差翻 cheat 3 张（c84a0ff2 +0.412/f485ec1d/9fb45eaf，v91 净 +0.5135 全正，v91 unhealthy/healthy 豁免直过→v92 同版题集翻 cheat 被拒——CD319/387/388 同族 run-to-run 方差非本次改动增量）；**CD390 纯增量 15 张**（v91 cheat∧activity_high 豁免买进→v92 拒）v91 净额合计仅 **+0.1698**（4 正 11 负，28ad2c7d restart 立法票 +0.293 一张撑正、余 14 张合计 -0.123）——CD390 自身代价温和；CD388 增量 0 张（v91 已拦 ultra∧cheat）。**动机句「+27.5~80 追高域无正收益分布支撑」被证伪的一半**：前期最低点 ≤+23.9% 的统计为真，但 bt-v91 的正收益**成交时点**大量落在 +27.5~80 回落途中（M4GA/78cd05cf/c84a0ff2 类），27.5 门把回落承接成交一并砍掉——「入场窗都在低位」≠「系统在低位成交」。单窗口单次跑+Jev grade 方差 ±0.5 级噪声，方向裁定归用户。

### T126 ladder v13 NL/RL 五臂量门提高：15 笔/2.5 BNB——冲高砸落小票放行收紧（2026-11-08；bt-v83 完整窗口 -1.9158 复盘裁定 B；commit `44ee397a`，同车 CD384 fail-closed=裁定 A，详档见作弊盘台账 CD384 段）

**动机（用户裁定原话「A/B 两个建议接受」）**：bt-v83 完整窗口（`b0b3bf11`，11-05 全量票 × v12 十三腿）净 -1.9158，其中 87 票净 -1.383 为 reset 截窗 fail-open 放行的 30~120 行生命周期小票（CD384 收 cheat 侧），量门侧「10 笔/1.5 BNB」对同形状小票无区分度——30 行票 tradeCount 也能到 20-30、1.5 BNB 买量几分钟凑满；87 票腿分布 NL15 19 票 -0.39/RL15 23 票 -0.28/NL20 6 票 -0.11/NL25 3 票 -0.08/NL 触发占比过半。腿级亏损全景（194 成交票）：t0b 27 票 -0.70/NL15 42 票 -0.60/NL20 21 票 -0.41/RL15 26 票 -0.28 全负，唯 t0a 36 票 +0.33 大正。

**改动**：NL15/NL20/NL25+RL15/RL10 五臂 `tradeCount >= 10→15 ∧ buyVolumeBnb 统一 ≥2.5`（NL25 原即 2.5 不变量门只抬笔数）——量门抬到 NL25 既有线五臂同线；t0a/t0b/t2-t4/N 系刻意不动（t0a 9 笔档为「点火即拉飞」早臂语义，t0b 27 票 -0.70 是 activity 豁免域问题非量门问题——豁免通道票留给门链侧处置）。腿数/结构/priority/recheckCondition 零变化（13 腿不变）；库 version 13→14。

**部署链**：本地 dry-run validateLegs 零错误（p9-p13 全 tradeCount >= 15 AND buyVolumeBnb >= 2.5）→ commit+push → 182 pull+`--commit` → strategy_library version 13→14（腿形变化=true）。

**验证（bt-v84 `cd5759bf` 完整窗口同窗重跑，11-08 达成）**：净 -0.4902（bt-v83 -1.9158）。NL/RL 五臂全收缩：NL15 42 票 -0.60→18 票 -0.1475、NL20 21 -0.4136→12 -0.2249、NL25 5 -0.1305→6 **+0.0589 转正**、RL15 26 -0.2779→6 **+0.0193 转正**、RL10 1→0 消失；同窗 t0a 36 +0.3295→22 +0.0855（部分 t0a 票本就是 reset 小票被 CD384 硬拒）、t0b 27 -0.70→24 -0.2308（activity 豁免域残余，非量门域）；正腿扩大（t2 +0.1451/t4 +0.0828）。完整差异分解见 CD384 段验证。

### T125 ladder v12 十三腿：t0a 更早人气臂（9 笔档）——「点火即拉飞」形状接住（2026-11-08；高大上 0x838657df…7777 单票回测零触发案）

**动机（用户裁定原话）**：「增加一个 tradeCount >= 9 AND buyVolumeBnb >= 1 AND holdersExDust >= 6 AND currentVsLaunchPct <= 80」（条件串原文直用）。案由：高大上 0x838657df…7777（06:43:53 创建→08:18:05 毕业 94 分钟 10.12x）单票回测（gaodashang-bp46=63a5c315，v11 十二腿）**全窗零触发**——FA 真重放确认「点火即拉飞」形状：前 13 分钟死盘（仅 1 笔 0.70 BNB）→ 06:57:05 第二笔 0.70 BNB 点火 2 秒 9 笔 → 06:57:07 tc=11 时 t0b（12 笔门）差 1 笔（curVs +47.4 其余三门全过）→ 06:57:11 tc=12 时 curVs 已 +82.5 破 ≤80 门（差 2.5 个点）→ 15 秒后 +368%→毕业。**量门攒够与价格拉离是同一场爆发**——t0b 十二笔门槛差一笔错过全窗。

**ladder v12 十三腿**（库 signal-source-ladder-v1 version 12→13，`scripts/deploy-signal-source-strategies.cjs`，commit 07e5903a）：

1. **t0a 更早人气臂新增 p1**：`tradeCount >= 9 AND buyVolumeBnb >= 1 AND holdersExDust >= 6 AND currentVsLaunchPct <= 80`——点火初段（tc 9-11、价格尚 ≤+80）即可触发；recheckCondition=RECHECK_EARLY（早臂族）；`buyPhase:'first'`/maxTriggers:1/cards:4 与全腿同。命名= v5 旧 t0a（6 笔档，v6 删）重生，参数不同（9 笔/1 BNB/6 持有者）注释留痕。
2. **priority 顺移**：t0a=1 起步即最早臂，原 t0b(1→2)/t2(2→3)/t3(3→4)/t4(4→5)/N30(5→6)/N36(6→7)/N45(7→8)/NL15(8→9)/NL20(9→10)/NL25(10→11)/RL15(11→12)/RL10(12→13)。
3. 引用实验须 `buySignalMaxPerToken ≥ 13`（腿数 12→13）+cheatCheck.enabled+buyPointCheck.enabled；谱系：v11 RL10 深重启臂 → **v12 t0a 9 笔档**。

**部署链**：本地 dry-run validateLegs 13 腿零错误 → commit+push → 182 pull + `--commit` → strategy_library version 12→13（腿形变化=true）。

**验证（gaodashang-v12=4b3fa2a9 单票回测，同窗对照 63a5c315）**：**t0a 触发达成**——06:57:07（点火后 2 秒、+47% 区）触发 p1 腿；cheat 门判 **cheat 三臂 pump,holdings strong**（A 主判拒）——死盘 13 分钟+2 秒爆发形状 activity_level 判 low（全窗 idlePct 极高），不在 CD379 豁免集 {high,ultra} → 原判保持拒，无 pumpExempt（豁免出口才打标）。零成交=门链设计内行为：单庄点火拉飞票 cheat 体系定性 pump 盘照拒（10x 毕业错过=「死盘点火」形状的已知保守面，与 CD380 四修「高活跃 pump 豁免+位置钳制」不冲突——该豁免域 activity high 以上，本票 low）。生产首跑对拍攒批（t0a 触发面分布/点火票 cheat 拒率/activity 边界票豁免面）。

### T124 ladder v11 十二腿：RL10 深重启臂（≤+10 含破发）——重启臂成对分档（2026-11-08；bt-s01 0x28ad2c7d cheat 翻案迟滞案同日收口链，CD380 三修/CD382 同车）

**动机（用户裁定原话）**：「再增加一个买入臂 tradeCount >= 10 AND buyVolumeBnb >= 1.5 AND currentVsLaunchPct <= 10」（条件串原文直用）。案由链：bt-s01 0x28ad2c7d 复盘——CD382 截窗+CD380 三修后 07:15:58（almost_launch 买窗内）cheat 翻案 healthy 达成，但生产翻案在 07:16:15（价格已 +70% 拉离）且 RL15 触发即消耗不返——**翻案速度与入场臂位置门联合决定 almost_launch 买窗能否吃到**；RL15（≤+20）在砸回段一旦触发消耗，破发深半区（≤+10）无臂可接。RL10=重启臂成对分档的深档：与 RL15 同 tradeCount/buyVolumeBnb 门槛，位置门更深（≤+10=almost_launch 深半区含破发）。

**ladder v11 十二腿**（库 signal-source-ladder-v1 version 11→12，`scripts/deploy-signal-source-strategies.cjs`）：

1. **RL10 深重启臂新增 p12**：`tradeCount >= 10 AND buyVolumeBnb >= 1.5 AND currentVsLaunchPct <= 10`——BP43 restart 第七桶的深档入场点（涨起后洗回 almost_launch 深半区/破发段=BP44「盘面重置判序」最优先形状）；recheckCondition=RECHECK_EARLY（`preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1`——重启臂天然要 almost_launch 重检）；`buyPhase:'first'`/maxTriggers:1 与全腿同。
2. 腿序 p12 追加在 RL15（p11）之后；引用实验须 `buySignalMaxPerToken ≥ 12`（腿数 11→12）+cheatCheck.enabled+buyPointCheck.enabled。
3. 谱系补一条：v10 价格门+RL15+recheck 表达式 → **v11 RL10 深重启臂**（T123 段谱系句同步）。

**部署链**：本地 dry-run validateLegs 12 腿零错误（version 11→12 UPDATE）→ commit+push → 182 pull + `--commit` → strategy_library version 11→12 回读 → 下次引用实验 copy-in 快照生效（改库不影响已建实验）。

**验证**：单测 `_test_signal_gate_engine` 119/`_test_cheat_gate_engine` 118 同批全绿（库形状变化不涉引擎代码）；生产首跑对拍攒批（RL10 vs RL15 触发分布/破发段入场前向收益/CD381 forceRecheck 联合）。

### T123 ladder v10 十一腿：全臂价格门 ≤+80+RL15 重启臂+cheatRecheck→recheckCondition 表达式接棒（2026-11-08；用户六条批量需求之 4/5，CD381/BP43 同车）

**动机（用户原话）**：「4. 所有的买入臂都要加入价格要求，都要在 low 范围内（现在除了强庄币开 low 外，其它都不开）」+「5. 增加买入臂 tradeCount >= 10 AND buyVolumeBnb >= 1.5 AND currentVsLaunchPct <= 20」（条件串原文直用）；同车需求 3「重检以或的形式放到作弊检测的因子表达式中，所有买腿都要加」=cheatRecheck 布尔全删、recheckCondition 因子表达式接棒（CD381 案，见 CD 台账——本侧只记库条目形状）。

**ladder v10 十一腿**（库 signal-source-ladder-v1 version 10→11，`scripts/deploy-signal-source-strategies.cjs`）：

1. **七臂加价格门**（t0b/t2/t3/t4/N30/N36/N45）：condition 尾加 `AND currentVsLaunchPct <= 80`——low 上界新档（BP43 六桶分界 low=+40~80）；null（未见可靠价）裸比较恒 false=宁拦不冒充，与 NL 臂 fail-closed 方向一致。NL15/20/25/RL15 自带 ≤50/…/≤20 价格门不加。
2. **RL15 重启臂新增 p11**：`tradeCount >= 10 AND buyVolumeBnb >= 1.5 AND currentVsLaunchPct <= 20`（用户条件串原文）——BP43 restart 重启盘第七桶的入场点载体（BP 侧判「交易量充分后洗回起点」的票，位置 ≤+20=almost_launch 档）；recheckCondition=RECHECK_EARLY。
3. **recheckCondition 两式接棒 cheatRecheck**：RECHECK_EARLY=`preCheatResult == 'unhealthy' OR priceBackToAlmostLaunch == 1`（t0b/t2/t3/t4/N30/N36/N45/RL15 八腿——早臂族语义：unhealthy 每信号重检 + 价格回到 almost_launch 重检）；RECHECK_STICKY=`priceBackToAlmostLaunch == 1`（NL15/20/25 三腿——高热度臂原 cheatRecheck=false 粘滞省配额，只有价格重检才真调）；全腿 signalGate `{maxTriggers:1, recheckCondition, bpPassLevels:['good','neutral']}`，cheatRecheck 字段全删（CD381 回落兼容字段，库条目不再携带）。
4. 引用实验须 `buySignalMaxPerToken ≥ 11`（腿数 10→11）+cheatCheck.enabled+buyPointCheck.enabled。

**部署链**：本地 dry-run validateLegs 零错误（version 10→11 UPDATE）→ commit+push → 182 pull + `node scripts/deploy-signal-source-strategies.cjs --commit` → 下次引用实验 copy-in 快照生效（改库不影响已建实验，须新建/换车）。

**验证**：单测 signal_gate_engine 119/cheat_gate_engine 118/validate_legs 同批全绿；生产首跑对拍攒批（重启臂触发面/价格门拦截分布/CD381 forceRechecks 计数）。

### T122 接近发行价三臂（ladder v8 十腿：NL15/NL20/NL25）+ FA 新键 currentVsLaunchPct + bt-v78 跑后两纠（2026-11-07；bt-v77 完整窗口复盘同轮两改之一，与 CD379 活跃度豁免同车）

**动机**：用户原话「参考购买前检测中『接近发布价』的判断，在买入触发条件中，增加一个 buyVolumeBnb >= 1.5 且『接近发行价』｜buyVolumeBnb >= 2 且『接近发行价』｜buyVolumeBnb >= 2.5 且『接近发行价』三个触发条件」——热度够+价格还贴发行价的入场点（BP near_launch 判据搬运：currentVsLaunchPct ≤ +50% 含破发）。

**FA 新键 `currentVsLaunchPct`**：`(state._relPriceBnb > 0 && state._relFirstPriceBnb > 0) ? parseFloat((100 * (state._relPriceBnb / state._relFirstPriceBnb - 1)).toFixed(2)) : null`——分子分母同可靠价链（与 BP snapshot 的 arc.last/rel[0] 同源；T98 尘门首可靠价冻结基准同源）；null=未见可靠价 fail-closed（裸比较恒 false 不触发=宁拦不冒充）；与 TPA `TPAPre_asofRelFirst`（审批时刻冻结快照）语义刻意分开（单测 F 段锁两键分叉：setAsofMs 后冻结键停、实时键推进）。FactorBuilder 快照白名单透传（fourmeme_fa_factors 白名单 132→133 键）。新单测 `_test_current_vs_launch_factor`（15 断言：精确值/冻结基准/null 语义/探针收键/透传/TPA 分叉/源码口径锁）。

**ladder v8 十腿**（库 signal-source-ladder-v1 version 8→9）：NL15 p8 `buyVolumeBnb >= 1.5 AND currentVsLaunchPct <= 50` / NL20 p9 `>= 2` / NL25 p10 `>= 2.5`——三条 cheatRecheck=true（t0b 早臂族同款每买信号重判）、无 tradeCount/holders 门=比 t 系更早可触发；引用实验须 buySignalMaxPerToken ≥ 10。

**bt-v78 首跑**（完整窗口对照 bt-v77，CD379 同车）：1461 信号 114 买（NL15 臂 243 信号 70 买=最大贡献者；t0b 228→34、t2 156→8、NL20/25 因首买已耗 0-1 买）29 赢 85 亏 **-0.00883 BNB**；**跑后用户两纠**：

1. **卖腿全清缺陷**：用户裁定「卖出应该是以卡牌的形式逐步卖出的……参考 Live 实验中的卡牌设置」+补充「一部分卖出臂是卖出一个卡牌仓位，还有的是清仓，不同臂设置不同」——bt-v77/78 卖腿只抄了 v74 的 3 条全清臂（p5 pump 失衡/p6 GMGN 进场/p10 mcap 拱），任何退出整仓倒；**bt-v79 换 v74 全量 16 腿卡牌阶梯**（1 卡×6/2 卡×2/全清×8：止损双腿+毕业两档 0.9/0.98+止盈 >100%/50% 卖 1 卡+峰回撤族 1 卡/全清混合+cd/maxExecutions 原样），perCardBNB=0.001 不变。
2. **BP10 翻案**（见 BP 台账 BP10 案）：insufficient_ticks 数据不足从放行改拒——bt-v78 中 **53/114 买入走 insufficient_ticks 漏网**（例票 0x18cf6407884dddfa54442a6becea915f850c7777 anchorTickCount=3 放行买入 15s 后止损 -0.00053，用户点名）；BP10 后这类票全拒。

**bt-v79**（1b1f9ee3）：bt-v78 基座+ladder v8 十腿+CD379 豁免+v74 全量 16 卖腿+BP10 拒——三改同车的干净窗口对照。

**bt-v79 跑中三纠（2026-11-07，用户三条裁定）→ ladder v9 + bt-v80**：

1. **卡牌买入形状修正**：用户观察 bt-v79「还是没有按照卡牌来卖出」+「应该是买入买 4 个卡牌，是不是买入就买了一个呢」——实证**判断正确**：bt-v79（及 v74 live 原配置）买腿无 `cards` 字段=缺省 1 卡（`cards ?? 1`，引擎 `_buyAmountFor` 口径），31 笔买入 input_amount 全 0.0010、31 笔卖出 cardTrade 全 `{before:1, after:0}`、**零票有第二次卖出**——持 1 卡时任何「卖 1 卡」腿 `min(cards=1, 余卡=1)`=清光，卡牌阶梯完全退化成整仓倒。裁定**买腿 cards=4 + perCardBNB 0.001→0.05（单卡 0.05 BNB、每笔 0.2 BNB）**——「卖 1 卡」=25% 仓位、卡牌语义真正生效；回测 initialBalance 缺省 100 BNB 资金充足。
2. **NL 三臂 tick 门（ladder v9，库 version 9→10）**：用户裁定「NL 三臂也根据问题调整一下，tickCount >= 10」——FA `state.tickCount`（846 行）与发射键 `tradeCount`（889 行）之间**零 return 恒等**（每进 FA 的 tick 两键同步 +1），且 BP 锚 `anchorTickCount`（落库行含尘 tick）≥ tradeCount ⇒ 条件串用 `tradeCount >= 10` 即用户所指 tickCount ≥ 10，且保证 NL 触发时 BP 锚窗必过 minTicks=8（三臂不再产生 insufficient_ticks；bt-v78 53/114 漏网主源头从触发侧封堵，BP10 拒从门侧兜底=双防线）。NL15/20/25 三臂条件变为 `tradeCount >= 10 AND buyVolumeBnb >= 1.5/2/2.5 AND currentVsLaunchPct <= 50`。
3. **bt-v80**（7a8ac18a）=bt-v79 基座+买腿库 v9 copy-in（全腿 cards=4）+perCardBNB 0.05——卡牌卖出形状+NL tick 门+BP10 三改同车的最终对照；bt-v79 跑完留档（BP10 拒效果对照仍有价值：买入信号/门链判定与 sizing 无关）。



### T121 回测门链真调受控解禁（backtest.signalGateReal）+ ladder v5/v6 两跑 + signals 页门链明细展示（2026-11-07；推翻 T117 裁定④「回测恒拒」，用户裁定基于 v73 时段数据回测真实调用 cheat+BP 门链）

**受控解禁机制**（缺省 `false`=恒拒现状 bit 不变，其它回测实验零影响——sim-8a51 等不受波及）：
- **服务层防前视+隔离**：`CheatCheckService/BuyPointCheckService.gateBuyPoint(..., opts)` 新增 `opts.anchorMs`——有限正数时 `_pullTicksDb` 的 tail/head 两查询均加 `.lte('block_time', new Date(anchorMs).toISOString())`（回测时 DB 已有全史，纯 tail 查询=拉信号时刻之后的行=马后炮；截窗后锚计数 anchorCountAt 语义不变=「≤anchor 行中最新 pullLimit 行」；生产不传=bit 一致）；`config.persist:false`（**回测恒由 BacktestEngine ctor 硬编码注入、不走实验 config**）→ `_writeRow` 跳过（stats.persistSkipped 留观测，**绝不写 cheat_detection/buy_point_analyses 全局表**——防污染生产 bootstrap/粘滞判定域）+ CheatCheckService `_bootstrapHistory` 直接 return（禁读生产历史行——生产判定锚窗≠回测锚窗，复用=秒回错判定）；进程内粘滞/拉黑/inflight 照常（回测进程内语义完整）
- **门链三方法搬 `core/AbstractTradingEngine.js`**（单一真相源）：`_cheatGateEvaluateBinary`/`_cheatGateHardReject`/`_bpGateEvaluate` + 辅件 `_projectCheatFactors`/`_cheatExitPosition`/`_cheatGateLateConsume`/`_sgTriggerCount`/`_sgRecordTrigger` 从 FourMemeWssTradingEngine 物理搬移，FourMeme 调用点 `this.*` 不变；`_cheatExitPosition` 内部 `Date.now()` 改可传 nowMs（FourMeme 调用点显式传 bit 一致、回测传虚拟时钟）
- **BacktestEngine 接线**：`_signalGateReal = config.backtest?.signalGateReal === true`——仅 false 时组装 `_sgExcludedIds` 排除集（现状锁定）；true 时 signal 落库成功后与 FourMeme 同位真调门链（metadata 三段 `signalGate/cheatCheck/buyPoint` 照落 signal 行，triggerNo 预读+1；`anchorMs` 传当刻虚拟时钟）；服务构造读 `config.fourmemeWs` 同键，不注入 waitIdle/pullTicks（无 collector/resolver——数据已在 DB 无 flush 边界，settleDelayMs:0）
- **单测**：`_test_cheat_detection_service`/`_test_buy_point_check_service` 补 anchorMs 截窗（lte 传参）+ persist 跳写/禁 bootstrap 断言；`_test_signal_gate_engine` 搬移后全绿；排除集条件化断言（false=组装、true=null）

**ladder v5 九腿首跑**（库 version 6，commit `41013aa9`；实验 `415749ba-8bac-418e-bfe2-04b8624973eb`「bt-v75」）：v4 十三腿删 t6 暴跌抄底整腿 + D25-D55 五档回撤臂（回撤族整体退役），增 t0a `tradeCount >= 6 AND buyVolumeBnb >= 0.75 AND holdersExDust >= 4` / t0b `>= 12 AND >= 1 AND >= 6` 两条更早人气臂，全腿 `buyPhase:'first'`（T100 纯配置零新代码）。源=v73 `c6efed13-ce9d-41b0-89a5-8ca8b029a609`（2026-11-05 11:31:27→13:45:10 UTC，both）窗；gate.awaitMs 60000 + settleDelayMs 0 + memSource 关 + `buySignalMaxPerToken 9`。**结果**：13 token 买入全平仓，合计 **-0.0020 BNB**（未平仓 0）。

**v6 八腿第二跑**（库 version 7，commit `c515da0b`；实验 `b67513a8-a389-4297-86d0-868a5b8eab1a`「bt-v76」）：用户裁定原话「去掉买腿 tradeCount >= 6 AND buyVolumeBnb >= 0.75 AND holdersExDust >= 4 再跑一次」——t0a 删除、priority 重排 t0b→1 … N45→8。**结果**：287 BUY 信号（腿触发分布 P1 t0b 48 / P2 t1 55 / P3 t2 39 / P4 t3 31 / P5 t4 31 / P6 N30 29 / P7 N36 27 / P8 N45 27）→ 作弊门 186 cheat 拉黑 + 81 unhealthy + 20 healthy（cached 粘滞 13）→ BP 门 20 assessed = 15 拒（poor/else_poor 10 + poor/pattern_gate 4 + poor/activity_gate 1）+ 5 放 → **5 笔买入全平仓全亏合计 -0.0010 BNB**（팔꿈치 매수 0x1ff6da98 -0.0001 / 29 0xdc191037 -0.0002 / SI 0x04a65d5c -0.0003 / 羊王 0x5a8d94c6 -0.0002 / 热搜拼好歌 0xcba062de -0.0002）；insufficient_ticks 放行 0。**persist 隔离验证**：cheat_detection/buy_point_analyses 按 source_experiment_id 与 analyzed_at≥回测窗双查**均零行**。

**两跑对照**：共同买入 4 token（팔꿈치 매수 0x1ff6da98 / SI 0x04a65d5c / 羊王 0x5a8d94c6 / 热搜拼好歌 0xcba062de）；t0a 边际=+8 token 买入（13 vs 5，竖琴海豹 0xbc6c3459 / 刘家郡 0x996e6d92 / 坟头蹦迪 0x1417a158 / SI 0x1f24d0af / SI 0xea7dc082 / 钱从四面八方来 0x6f1d06df / 玩币归赵 0x6c06ee23 / FOR 0xa7cc6168 / 小奶格 0x0710b38f）且 8 票全亏——**t0a 6 笔档更早入场点的票未被门链拦下且全亏，t0a 价值未证实**（删 t0a 后 v6 亏损同步减半 -0.0020→-0.0010）。

**v7 七腿第三跑·完整窗口**（库 version 8，commit `edc451b9`；实验 `ff1c8725-e6dd-46fb-a877-43fb6f463098`「bt-v77」）：用户裁定原话「tradeCount >= 8 AND buyVolumeBnb >= 0.75 AND holdersExDust >= 6 删除」——t1 8 笔档删除、priority 重排 t2→2…N45→7；**窗口 2026-11-05T00:00:00Z→13:45:10Z 完整一天**（源实验 token 集 3629 不变、ticks 全进窗；`forceRefreshCache:true` 防 BacktestTickCache token 集变化 STALE 增量静默缺行——缓存判定不看 addresses，token 集变化须全量重建）。**结果**：1153 BUY 信号 → 13 token 买入全平仓 4 赢 9 亏，胜率 30.8%，净 **-0.0008 BNB / -6.20%**（最好 0x78cd05cf +0.00053 / 最差 0x68690152 -0.00049）。**完整窗口兑现**：BP39 回归集 8 通过锚 token **全部产生 BUY 信号**（前两跑窗起点 11:31 锚在窗外结构性买不到——清零）；3/8 执行（0x275c17eb -0.00008 / 0xb88113c9 +0.00023 / 羊王 0x5a8d94c6 -0.00019），5/8 门链拒，拒因全挖出：**無為 0xb97d5772** cheat 拉黑 `A_strong:slow_grind_pump + R_abnormal_dominant + N_no_retail_entry0.0`（首信号即拉黑、后续 gate_blocked 秒回）；**SB 0x92aac04f** 前 2 信号 unhealthy[J_holdings_strong+M_hyper_activity]→第 3 信号起 cheat healthy 但 **BP 门 pattern_gate early_sniper_decay(0.58) 连拒 5**（锚窗 11-27s：athVsLaunchPct +82.2% ∧ currentVsAth −23.7% ∧ 开盘段占比 100%——正是 BP39「④开盘拉高出货盘」目标形状）；**Shellbank 0x24436292** unhealthy[N_no_retail_entry 6.7→5.3]×6；**RI 0xc88bf785** unhealthy[J_holdings_strong]；**CR 0xbcb27c14** unhealthy[D_famous_dominance+J_holdings_strong+R_abnormal_dominant+N0.0]×7。

**锚时刻错位实证（离线 BP 重析 vs 门链实判）**：BP39 离线 run 对同 token 不同锚时刻判定不同——RI S125 neutral(anchorTicks=11) / S126 poor·early_sniper_decay(32)；CR S138 neutral(11) / S139+ poor·famous_monopoly(48-188)。回测门链锚=信号时刻（阶梯腿各触发点），与回归集锚（成交时刻/腿首触发）天然错位；且 5 拒中 4 票拒在 **cheat 层**（离线 BP 重析不含该层）——「回归集通过锚」不等于「门链在信号时刻放行」，两口径对拍须锚时刻对齐后再比。

**三跑对照**：bt-v75 九腿 13 买 **-0.0020** / bt-v76 八腿 5 买 **-0.0010** / bt-v77 七腿 13 买 **-0.0008**（信号量 415749ba≈290→287→1153 随窗口放宽递增；三跑均零整体正收益，删臂轨迹 t0a/t1 的边际亏损贡献递减）；门链联合通过率 13/1153≈1.1%。

**signals 页门链明细展示**（commit `a9de5e78`，模板 `?v=4.32`；起因=用户看 v73 突突车 0x78cd05cf…777 「为什么没有买入」——该票实际买过两轮（P1 healthy+good 0.61 执行、P7 good 0.5 执行），P2-P5 BP poor 拒仅一行拒因不可读）：signalGate 段（legId/第 N 次·触发即消耗/BP 放行档/cheatRecheck/门序）+ cheatCheck「16 题档位明细」details（中文题名+英文键+词档徽章按严重度着色降序+L=数值）+ buyPoint 完整明细（综合徽章+p/rule/passed+质量题两行+九维度+「盘面锚值 N 锚」四列网格）+ `cheat_gate_*/bp_gate_*` 门链拒因中文映射。

**余留观察**：①门链联合通过率三跑 1.7%→1.1%，三跑零整体正收益票——触发条件侧（人气里程碑）与门链质量侧联合校准待更多时段样本；②回测门链 Jev 配额消耗速率未单独计量（gateAwaitMs 60s 下全程零竞速超时）；③cheat 拉黑 65%（186/287）与生产分布（CD158 系列）量级一致性待对照；④**两门语义张力待裁定**：無為 0xb97d5772=BP29 案「强庄教科书」翻案票（BP 侧 strong_backer=最好类型、三大户锁仓缓推），cheat 侧 D3.57 slow_grind_pump strong+A 通道拉黑——BP「强庄最好」与 CD「缓推机器盘拉黑」对同一形状结论相反，须用户裁定豁免链（候选=庄家身份非 famous+锁仓未卖不适用 A 通道）；⑤SB 0x92aac04f 门链实判 poor 与 BP39 新判据方向一致（开盘拉高出货目标形状），但该票未进 BP39 换代对拍集——离线 neutral 0.92 是 BP36 旧版判定，重抛对拍待做。

### T117 买入策略整体调整：signalGate 信号源门链（触发条件 → 作弊门二元版 → BP 门）+ 阶梯策略库条目 + FA 五触发键 + BP2 题面改版+引擎融合（2026-11-05 落码；用户方案「之前增加了买入点位的 Jev 分析，尚未跟实验引擎融合，我梳理了一下方案，不仅仅涉及买入点位 Jev 分析，算是买入策略的一次整体调整」）

**用户四裁定（2026-11-05）**：①**纯盘面**（新链路不看叙事评级，叙事引擎继续服务其他腿）；②**BP 通过档=good 或 neutral**（poor/insufficient 拒）；③**触发即消耗**（进门链就计数，门拒/超时不返还——7 条阶梯策略递进阈值=多次机会设计）；④**回测恒拒**（带 signalGate 的腿回测天然不触发）。

**机制（signalGate 腿字段，字段存在性即门）**：

- 腿归一化段 `{maxTriggers(缺省 1), cheatRecheck(缺省 false), bpPassLevels(缺省 ['good','neutral'])}`（`normalizeSignalGate` 单点，loadStrategies throw / validateLegs 400 同口径）；仅买腿可配；**与七个旧门字段互斥 fail-fast**（narrativeTrigger/Call/Prefetch、preBuyCheck、repeatBuyCheck、gmgnCheck、cheatCheckCondition——并存=两套门行为未定义）；StrategyEngine `evaluate` 加第 6 参 `opts.excludeStrategyIds`
- **门链块**（signal 落库成功后）：①`_sgRecordTrigger` 计数 +1（触发即消耗，进程态重启归零；落库失败不消耗）②作弊门二元版 `_cheatGateEvaluateBinary`：cheat→拉黑+清仓+signal failed `cheat_gate_cheat` 硬拒；unhealthy→signal failed `cheat_gate_unhealthy` 拒（**cheatRecheck=true 下个买信号重判 ≈CD158 现行；=false service 侧粘滞秒回拒省配额**——CheatCheckService `gateBuyPoint` opts 新增 `recheckUnhealthy`，默认 true=存量零变化）；healthy→过；**检测层故障（insufficient_ticks/fail/disabled/超时）fail-open 放行进 BP**（BP 门兜底）③BP 门 `_bpGateEvaluate`：assessed→bucket ∈ bpPassLevels 过/拒（`bp_gate_assessment`）；**timeout/fail/insufficient/disabled/异常全 fail-closed 拒**（`bp_gate_*` 域；disabled=配置矛盾 loud warn+signal failed）——BP 是点位判定唯一来源无据不买，与 cheat 门 fail-open 刻意不同向；通过/拒绝均落 signal metadata `buyPoint` 段（研究主数据）
- **计数三件套**：`_signalSourceTriggerCounts` Map<token, Map<legId, count>>；`_signalGateExcludedIds(token)` 耗尽腿 id Set 传 evaluate 第 6 参（**阶梯接棒**：t1 耗尽后次 tick t2 顶上）；signal metadata `signalGate` 段带 `triggerNo`（落库前预读 +1）
- **finally 收口补丁**：买路径退出点复查 cheat 拉黑补清仓（`cheat 迟到判定（买路径收口）`）——超时放行→迟到拉黑在 buying 窗内到达时 `_cheatGateLateConsume` 被拦截=持仓滞留缺口（CD158 秒级窗已有；门链串 BP 门放大至 ~30-50s 一并修好）
- **回测恒拒**：BacktestEngine loadStrategies 后一次性 `_sgExcludedIds`=全部 signalGate 腿（fail-fast 校验保留、运行期天然不触发）
- **透传白名单**：`signalGate: s.signalGate || null` 实时+回测两处（漏透传=门静默失效，v15 GMGN/v69 cheat 透传事故同款形状，源码锁）

**FA 五触发键（T117，t5-t7 条件原料）**：`recentBlockDropPct`（≤4 已闭合块收盘环+当前块实时收盘、1/2/3 块窗最深跌幅、环 <2 null、块号单调 guard 免疫乱序——迟到块丢弃不污染=刻意语义）、`mcapFromPeakPct`（100×(1−现价×supply/mcapPeakBnb)，任一缺失 null）、quiet 静默段三键 `quietSpanMs/quietSurgeBuyBnb/quietSurgeSec`（静默状态机挂 lastTickAt 更新**前**、gap≥quietThresholdMs（factorParams 缺省 60000）定格+重开 surge 波、surge 带 ts≥startTs guard 防迟到污染、quietSurgeSec 用 buildFactorMap 入参 now 禁 Date.now）

**库条目 `signal-source-ladder-v1`**（`scripts/deploy-signal-source-strategies.cjs`，本地 dry-run 零错误；182 --commit）：t1 `tradeCount>=8 AND buyVolumeBnb>=0.75 AND holdersExDust>=6`（cheatRecheck:true）/ t2 `>=16/>=1/>=9`（true）/ t3 `>=20/>=1.2/>=12`（true）/ t4 `>=24/>=1.5/>=12`（false）/ t5 `recentBlockDropPct>=12`（占位待校准）/ t6 `marketCap>0 AND marketCap<=7.5 OR mcapFromPeakPct>=60`（marketCap>0 前卫防 supply 缺失=0 误触发）/ t7 `mcapFromPeakPct>=60 AND quietSpanMs>=60000 AND quietSurgeBuyBnb>=0.5`；maxTriggers 全 1、priority 1-7（t1 最优先）

**BP2 题面改版+引擎融合**：题集版本 BP1→**BP2**（综合题按用户五条判读框架重写：①活跃度门槛②拉高拒+低市值豁免（mcapBnb ≈8-9 BNB 以下）③急砸抄底④阴跌流失拒（holdersDelta60 为负）⑤常态可买+激烈不合理拉盘拒）；snapshot 增 5 锚（mcapBnb/mcapPeakBnb/mcapFromPeakPct=priceArc×totalSupply 自算、holdersNow/holdersDelta60 两遍重放）；新表 `buy_point_analyses`（DDL `migrations/create_buy_point_analyses.sql`，182 手工执行）+ 新服务 `BuyPointCheckService`（五状态 assessed/timeout/fail/insufficient_ticks/disabled；settle 双模/mem 行环双源/首行 prompt 全文/冷却/inflight 镜像 CheatCheckService）；配置 `fourmemeWs.buyPointCheck`（flap 经 _mergedWsConfig 同键）——详档 BP 台账 BP2 案

**单测六件**：`_test_signal_gate_engine`（新，91 断言：双门全分支/计数三件套/互斥/透传源码锁/finally 收口）、`_test_signal_source_factors`（新，43：FA 五键手算/乱序语义/quiet 状态机）、`_test_buy_point_check_service`（新，26：五状态/迟到丢弃/首行 prompt/inflight/settle/冷却）、`_test_buy_point_lib`（扩至 144：BP2 版本+5 新锚+渲染+透传）、`_test_strategy_library_validate_legs`（扩 H 段）、`_test_fourmeme_fa_factors`（白名单补 T117 五键+存量欠账 73 键清点补登：T107/T113/T116/CD cheat 族/holderTrend——前批加键未同步白名单断言的欠账一并清）

**余留**：①182 手工 DDL（`buy_point_analyses`，DDL 先于代码红线）→ 182 `deploy-signal-source-strategies.cjs --commit` ②新虚拟实验（引用 ladder 条目+cheatCheck.enabled+buyPointCheck.enabled+**buySignalMaxPerToken≥7 显式**）③BP2 对拍（182 跑 `run.mjs --set bp-2026-11-03-live4` 232 点位，跑前知会）④冒烟观察门链三段 metadata（signalGate/cheatCheck/buyPoint）

### T120 tick 增量门默认退役：buySignalCooldownTicks 缺省 10→0（T110 双门拆单门；2026-11-05；用户翻案原话「关 ticks 门（我并未要求增加这个机制的）」+质疑原话「前期这个间隔的笔数太大了，何况我在买臂里头就增加了 tradecount 条件，为何还要再加一个机制」）

- **案由（v73 逐代币复审 #11 白猪AI `0x11e20998df0c514ae8c9e829f983bc2868a97777` 滑走 22.9%）**：t1 三键（tradeCount≥8∧buyVolume≥0.75∧holdersExDust≥6）06:19:06 第 9 笔首齐，但被 tick 增量门拦到**第 12 笔**才发射（06:19:06 之前 t6 v1 盲买腿 06:18:54 已发射记账——throttle 锚=lastFireTicks 当时 WSS 只到第 2 笔，12−2=10 恰满半开窗），@5.777→@7.099=**+22.9% 滑走**→ATH 成交→-40.2%。**结构性发现：token 级 throttle 锚=lastFireTicks 被任何腿的发射记账垫高（13 腿共享，t6 盲买腿 1.5s 触发即垫锚）——腿级里程碑设计被 token 级增量门整体后移**。
- **职能重叠论证（用户质疑成立，翻案依据）**：T110 立法时（2026-11-03）防重复职能=「担心纯时间窗在高频 tick 流下烧光次数帽」；T119 v3 十三腿上线后该前提消失——①**全腿 maxTriggers=1 触发即消耗**（per (token,legId) 计数，无重复发射形状）②**腿自带 tradeCount 里程碑**（8/16/20/24/30/36/45 七档天然间隔）③时间门 3000ms+发射帽（v74=13）兜底配额。tick 门只剩「延迟首发射」负作用。实跑拦截占比佐证：**v74 93/108（86%）、v73 2900/3212（90%）的 throttle 拦截来自 tick 门**（时间门只拦 10-14%）。
- **改动（缺省翻转，机制代码保留——0=关既有语义，显式正值仍生效）**：`BuySignalThrottle` 构造缺省 cooldownTicks `10→0` + 头注翻案段；`config/default.json` **三平台段**（fourmemeWs/flapWs/gangWs）`10→0`；两引擎构造注释同步；单测 `_test_buy_signal_throttle.cjs` A 组断言缺省 3000/5/10→3000/5/0（47 断言全绿）+头注 T120 段+**A9 组 tick 门全量用例保留**（显式传 10 的机制行为维持锁定——机制在、只是默认关）；创建页节流区块文案更新（「冷却ticks(0=关)」placeholder 0+T120 说明）。admit 挂点/半开窗/被拦不记账语义零改动。
- **部署链**：commit+push → 182 pull → v74 `7cb423af` config `buySignalCooldownTicks` 10→0（DB update）→ **重启前持仓确认**（live-restart-positions-check 铁律：卡账本净额口径）→ 重启进程生效。注意缺省翻转只影响「无显式配置」的新实验——v74 config 显式带 10 须 DB 改 0（clone 脚本 copy-in 的显式值优先于缺省）。
- **余留**：①冒烟验证=tick 门零拦截（tickDropped 不再增长）、时间门照常（cooldownDropped 正常计数）②throttle 锚垫高效应随 tick 门退役整体消失（时间锚同理被垫但 3s 窗小、非结构性）③未来翻案恢复=显式配正值即可（单测 A9 锁定行为不漂移）。

### T119 信号源阶梯 v3：13 腿多臂版——三条纯热度腿+五档回撤臂上车、t5/t7 删臂（库条目 signal-source-ladder-v1 version 2→3；2026-11-05 吉祥 0xea7886d5 复盘五轮裁定）

- **案（v73 `c6efed13` 票 `0xea7886d5…7777` 吉祥，复盘数据全 182 真跑）**：05:48 开盘 43 秒 45 笔急拉 → 首峰 $9.5k（13.3 BNB）→ 05:49:33 首波深回撤 -31.7%（vs 发行 +37%）→ V 反 ATH $29.7k。生产仅 t4@+88% 买入（信号时刻双截窗重析 t1=neutral 0.76 应过门——被 BP settle ~6s 锚窗漂移吞成 poor 0.90，settle 延迟治理归用户线 B11）。用户问「充分回撤点（05:49:33）为何没触发，有必要增加最高点下跌幅度的臂」→ 五轮裁定落 v3。
- **裁定链（五轮）**：①加臂（条件串用户给定原文）：三条纯热度腿 N30/N36/N45（`tradeCount>=30/36/45 AND buyVolumeBnb>=1.5 AND holdersExDust>=12`）+ 五档回撤臂 D25-D55（纯阈值+峰门 `mcapPeakBnb>=15`，AskUserQuestion 选定；不加活跃度门——BP 门 market_heat 已兜底）；②**急拉票回撤点 BP11 接受现状复裁维持**（见下实证）；③合并制探索（「间隔族/回撤族各合并为一腿、全部因子表达」）——`maxTriggers>1`+T110 节流机制版与 `tradeCount == N` 等值 OR 链全因子版均验证可行（求值器 ==/OR 支持、三防线 validate 通过），**用户否决：等值带被 debounce 吞**（买腿 signalDebounceMs 200 slot 合并+fire 重评，等值点窗尾重评时 tradeCount 已 +1=翻假丢里程碑；范围带 `>=N AND <=N+k` 能撑但每带一条=变相多臂）——「实在不好搞，还是原来的多臂方案」；④删臂：t5 急砸（`recentBlockDropPct>=12` 阈值本为占位）与 t7 跌底放量（`mcapFromPeakPct>=60 AND quietSpanMs>=60000 AND quietSurgeBuyBnb>=0.5`）两臂删除；⑤配额约束（用户明示「每一次触发要消耗 Jev 额度，但错过点位又很可惜，这是个折中」）：每触发=cheat 首析 1 Jev（healthy 粘滞后免）+BP 1 Jev，13 腿最坏 ~14 Jev/票。
- **v3 终稿（13 腿，priority 1-13，maxTriggers 全 1 触发即消耗）**：t1/t2/t3/t4 原样（cheatRecheck true/true/true/false）→ N30(p5)/N36(p6)/N45(p7) 纯热度（false）→ t6 低市值 OR ≥60% 深回撤（p8，v2 峰门版条件不动）→ D25(p9)/D30(p10)/D35(p11)/D45(p12)/D55(p13)（`mcapPeakBnb>=15 AND mcapFromPeakPct>=N`，全部 false）。排布=N30-45 插 t4 后 t6 前（流量里程碑递进）；D 臂浅到深排 t6 后——回撤进行时先穿浅档先消耗、加深后深档接力=「每个深度一次机会」；t6（低市值 OR 超深 60%）优先于 D 档可见。**引用要求：新实验 `buySignalMaxPerToken >= 13` + cheatCheck.enabled + buyPointCheck.enabled**；copy-in 隔离（v73 引用 v1 快照不动，v3 须新实验/换车）；mine-ladder 按名拉最新 version 自动跟进。
- **实证留档（182 真跑，部署依据）**：①全阶梯重放（含阶梯接棒+T110 节流 3s∧10ticks 串行消耗）——吉祥案 N30/N36/N45 实际触发落点 -4.7%/-15.6%/-14.9%（vs 发行 +70~92%）全在贴高段与 t2/t3 同域=BP 大概率 poor 烧配额，慢热票（0.2 tick/s 节流 10ticks≈50s）里程碑才摊开；②**峰门 15 意外后果**：吉祥首峰 13.3 BNB<15——D 臂在用户想要的 05:49:33 首波回撤点根本不触发，实际首触滑到 ATH 后贴高回落段（BP12 重析 poor 0.98 阴跌无反弹）；③首波点位 BP12 真跑：W25@-25%（前向 5 分 +267%）/W30@-30%（+290%）均 **poor 0.67**——BP11「maxChg5 过线+near_launch+浅回调」接受现状同形状，急拉票回撤点 BP 拒=设计内代价、回撤臂价值在慢推票（maxChg5 温和深回撤企稳=good/neutral 正路径）；④重放节拍=每腿 max(3s, 10 ticks)≈6-7s（快票 ~1.6 tick/s）。
- **删臂留档**：t5 recentBlockDropPct 与 t7 quiet 三键（quietSpanMs/quietSurgeBuyBnb/quietSurgeSec）FA 触发键保留无消费者——未来翻案可复用（FA 五触发键注释同步）。
- **部署链**：deploy 脚本回写 13 腿+注释五轮裁定链 → dry-run（validateLegs 零错误 v2→v3 UPDATE）+单测复跑（signal_gate_engine 92/validate_legs 46 全绿）→ 182 `--commit` version 2→3 回读 13 腿 → **换车兑现：v74 `7cb423af-9505-47c6-a200-79f77139908a`「v74-实盘-both-T119十三腿-CD376router-1105」2026-11-05 13:45:11 UTC 起跑**（用户指令「建74吧，router 的改良也一起上」；clone-v74 脚本防呆=库 v3 十三腿/t5t7 零残留/D 臂五档/源 v73 七腿 v1+帽 10/stallClose 30s+0.02/cheat·BP 双开/卖腿 16 全过 → 13 腿 copy-in+帽 13+refs v3×13；29 策略=13买+16卖装载确认、双平台 platforms=fourmeme,flap；**CD376 路由事件映射扩 5 源（cef0bcd4）随新进程生效**）。停机切换=零持仓确认（企飞文创 13:42:27 自清、国风 13:43:39 自清 -23%，266 token 净额全 0）→ v73 SIGTERM 12s 优雅停置 stopped 留行。顺带解决 v73 t6 v1 开盘盲买（v3 峰门版条件）。
- **v4 追加（2026-11-06 t6 双流动性门；v73 复审 T029/T032 案，库 version 3→4）**：t6 两臂（跌回低市值 OR ≥60% 深回撤）各加 `AND buyVolumeBnb >= 1.5 AND actBuyBnb >= 0.3`，t1-t4/N 腿/D 臂五档不动。用户指令「marketCap > 0 AND marketCap <= 7.5 需要加峰门/流动性门，这个希望能接住暴跌的底，而不是第一个 tick」（峰门 v3 已修首笔盲触发一半，v4 补流动性门；AskUserQuestion 裁定「actBuyBnb >= 0.3 跟 buyVolumeBnb >= 1.5 都加」）。双门语义：`buyVolumeBnb >= 1.5`=全局累计买入量（到过 15 峰的票近冗余，防极端无量形状）；`actBuyBnb >= 0.3`=近 10s 滑窗有人真金白银买=底部承接证据（防阴跌死盘底/首 tick 级盲触发）。**BPA-035 关联发现（T029 无税人生 t6#1 首笔触发）**：极早点即便过 BP9 insufficient_ticks 放行，BP15 活跃度门（market:low+activity:low 双 low）仍 activity_gate 拒——首笔入场结构性死路；v4 在触发层就拦掉无量首笔=不烧 cheat/BP Jev 配额。T032 FFFF=换代改善实例（BP2 good 0.49 放行吃到 -20.5% vs BP15 poor 0.64 拦）。阈值 1.5/0.3=用户裁定原值无分布依据待票池校准；13 腿数/引用要求（帽 ≥13+cheat·BP 双开）不变；v74 引用 v3 copy-in 快照不动，v4 生效须换车重引用（下次启动新实验按此）。

### T118 断流足额门：微量成交不算流动性证据（stallClose.minTickBnb ≥0.02 BNB；0x48ce 案；2026-11-05；用户指令「『4 笔微量成交（0.002/0.002/0.0067/0.01）』这个级别的交易就给忽略掉吧，至少 0.02 吧」）

- **案（v73 `c6efed13` 票 `0x48ce…7777`）**：05:32:46 最后一笔足额成交（0.07 BNB）后，庄家 05:32:52-05:33:20 连续 4 笔微量成交（0.002/0.002/0.0067/0.01 BNB）——**全部过尘门 0.001 进 FA、逐笔推进 `lastTickAt`**，30s stallClose 判据永不满足；随后 05:33:29 起 0.39 BNB pump 拉高 +11% 再同秒砸盘，我们被 T116 进场验证臂（realHoldDuration=202s）在 05:34:32 深度回落位全清。**足额门若在场：水位停在 05:32:46，05:33:16 即触发全清，早 2min、价位高约 11%**。微量成交=挂单撑盘/维持「还活着」表象的控盘手段，撑不起真实对手盘——「有流动性」的证据必须够格。
- **机制（水位切换，非条件因子）**：FA 新增 `lastSubstantialTickAt` 水位（state 工厂缺省 null；`processTick` 价格段 `bnbAmount ≥ 阈值` 才推进，与 `lastTickAt` 同点同 `Math.max` 防回拨；**买卖两向同判**——大卖也是流动性；阈值经 `setSubstantialTickBnb(v)` 由引擎 ctor 注入，`Number.isFinite && >0` 否则关）；两引擎 `_scanStallClose` 判据水位：`stallClose.minTickBnb` 配置（`_stallCloseMinTickBnb`）→ 切 `lastSubstantialTickAt`，不配 → 原 `lastTickAt` 口径 bit 一致（存量实验零变化）。**水位 null fail-open 不卖**（本进程未见过足额 tick——与 lastTickAt-null 重启恢复语义同向；刻意不做入场锚定 v1：重启恢复重放 setBuyState 带历史 buyTime，锚定=恢复即秒卖的陷阱形状）。回测 `_scanStallClose` 同判据镜像（parity 红线；asOf=lastSubstantialTickAt+stallMs 检测时点不变式保持）。策略名带档 `流动性止损-无成交超时(30s,≥0.02BNB)` 观测留痕；`lastTickAt` 全量口径照推（idleSecSinceLastTick/act* 滑窗等既有消费者零影响）。
- **单测**：`_test_stall_close.cjs` 21→38 断言新增 D 段三件——D1 真 FA 水位（0x48ce 事故现场反证：微量三连不推进/lastTickAt 照推/恰等阈值 ≥ 推进/足额卖推进/迟到旧足额不回拨/阈值关恒 null/后补开启不追溯）；D2 实时引擎水位切换（同形状开=触发、关=零触发/水位 null fail-open/策略名后缀）；D3 回测镜像（asOf parity）。**顺手修存量竞速**：A 段「恰等阈值不触发」断言依赖测试体与引擎内部两次 `Date.now()` 间隔 0ms（晚 1ms 即 stalledMs=10001 翻越边界，stash 验证原始版 5/8 次假红）——runScan 扫描期冻结墙钟（锚=调用方同一 now），10 连跑全绿。受影响回归 11 件（fa_factors/signal_source/since_entry/stop_loss_rules/sell_leg_scan/sell_debounce/card_position/holdings_replay/mcap_arc/sec_since_peak/backtest_trigger_leg）全绿。
- **部署链**：v73 config `stallClose` 段 `{stallMs: 30000}` → `{stallMs: 30000, minTickBnb: 0.02}`（实验级单键，重启进程生效）；**生效前置=重启前持仓确认**（live-restart-positions-check 铁律）。
- **余留**：①足额门触发频率/早出代价观察（大票二次起飞形状 vs 微量撑盘形状分布）②阈值 0.02 校准（现值=用户指令原值，无分布依据）。

### T115 买信号发射帽收紧 5→2：砍掉第三次作弊检测的退场段接刀（v71 `936e1bd9` 实验级 config 变更+重启生效；2026-11-04；用户指令「买入策略也改一下，当前的买入策略只允许发出两个购买信号。（我发现检测第三次，往往是 unhealthy 的现象已经起了作用，在退场的时候买入，盘面起不来了）」）

- **机制对应（非买腿 maxExecutions）**：「发出两个购买信号」的载体=T110 节流键 `fourmemeWs.buySignalMaxPerToken`（发射帽，**无论信号是否通过都计数**：门拒/执行失败/save 失败均不退还），非买腿 `maxExecutions`（那是**成交**上限，v71 早已是 2）；发射帽同时=**每代币作弊检测次数上限**（CD158 粘滞配额封顶——cheat 门烧配额在执行层之前）→ 帽 2 = 同 token 第 1/2 次发射各检测一次，**第三次 admit 直接 capDropped 静默拦截**（不落信号行不烧后续门），「检测第三次」根本不发生
- **动机（用户观察）**：第三次检测时点盘面往往已在退场段（unhealthy 现象已起作用）——前两次信号抓启动段、第 3+ 次信号时间上越拖越接近庄家出货段，买入即接刀、盘面起不来；与其依赖检测滞后于盘面（cheat 粘滞评级追不上出货节奏），不如直接砍发射次数=更早的时点截断
- **改动**：v71 config `fourmemeWs.buySignalMaxPerToken` 5→2 单键（另两键 3000ms/10ticks 不动）；both 实验引擎级恒读 fourmemeWs 段=双平台同生效；机制零改码（T110 键既有），`_test_buy_signal_throttle.cjs` 47 断言全绿复跑确认
- **风险留观**：①首两次信号全被门拒（如 cheatGrade=unhealthy 拒买不拉黑可重判——但 unhealthy 每信号自动重判也吃发射数）的好票彻底没机会（放行=依赖首两次窗口内 rating 翻正）②观察信号/手工买不走本层不受影响；与 T114 同批待重启一次双吃
- **生效条件**：须重启 v71 进程（与 T114 卖臂修剪同批）

### T113 pump 失衡全清臂：FA 新键 sinceEntryNetBuyRatio（自入场累计净买比）+ 库新条目 pump-imbalance-exit v1 + create-v71（2026-11-04；用户指令「我想卖出策略上也可以加强一下，如果买入后比较长阶段，例如 30 秒后买/卖比例依然严重失衡 就全部卖出」+「针对 pump 的卖出策略…放到 V71 里头」）

- **动机（v70 `f0898589` 五 pump 漏网家族的卖侧保险）**：CD165/CD166/CD175/CD181/CD182 五案同构轨迹「E 拦前 N 信号→act 抖动翻 healthy→放行买入→20 分钟 -50%+」——买侧 D3.57 已立法拦截（v71 起吃到），本臂=入场后盘面维度的最后一道：**买入成交 30s 后若盘面仍单边买（没有形成健康双向流）= 机器推盘无真实对手盘，趁推着走全部卖出**，等来的就是砸盘。
- **v70 13 票探针分离度（182 跑，入场锚=我们钱包首笔链上 buy tick；净买比=(Σ买−Σ卖)÷(Σ买+Σ卖)×100）**：入场后 30s 窗净买比 =100（纯单边）的 6 票中 **4 票全亏**：比特币银行 -37.3%、蝴蝶喊单 -32.2%、蝴蝶池 -27.4%、共建共赢 -7.0%；仅火龙果树 +3.7%、7DOGE +6.6% 微利（30s 时点 pump 仍在推，早卖同向正收益）。T=90 与 T=100 在 13 票同触发集（90=容 1 笔尘卖 ≤5% 卖占比，取 90 防抖）。
- **载体选型（滚动窗反证）**：现有 `tradesNetBuyRatioShortWin`（尾 12 笔滚动窗）被**入场前买潮污染**——同锚对拍 S12@+30s ≥90 只中 3/6 票（比特币银行 76/蝴蝶池 39/蝴蝶喊单 0 全漏），且死盘时滚动窗静止在入场前旧值=语义漂移 → 必须新增**自入场语义**专用键。act* 滑窗需因子间算术（求值器无算术文法）且 30s 滚动窗随持有增长漂移，弃。
- **FA 实现（零新增累计器）**：锚=setBuyState 时刻快照全史累计 `totalBuyBnb/totalSellBnb`（processTick 价格段每行恰一次推进，defer 路径价格段即时喂）→ pos 记 `entryTotalBuyBnb/entryTotalSellBnb`，`_positionFactors` 差值派生三键 `sinceEntryNetBuyRatio/sinceEntryBuyBnb/sinceEntrySellBnb`（差值 Math.max(0,·) 防 defer 乱序瞬时负；加法交换律收敛真值；入场前旧 tick 晚到两侧同污染方向抵消，竞态窗=锚点附近 1-3s 接受）。**null 语义**：入场后零交易 → b+s≤0 → ratio null 恒 false fail-closed（死盘不靠本键触发，归断流扫描/止损管——与滚动窗死盘误触发的关键差异）。补买轮各自重锚=每仓独立「入场以来」。差值不消费 now → 回测虚拟时钟天然兼容（asOf 推进读数不变，单测 E 段锁定）。自身买入 tick 计入「自入场买」（0.004 BNB 占比微小，与探针口径一致）。
- **分轨边界（刻意不覆盖）**：FLAP世界 -48.6%/MAX -43.0% 两大重灾是「入场即反转」形状（30s 窗净买比 48/21 已现卖压，不属「持续失衡」）——由 D3.57 买侧拦截管；负向失衡臂（入场后净卖为主）13 票最负仅 -25（厉娜 -10.7）无分离度证据，不立。
- **腿形状**：`realHoldDuration >= 30 AND sinceEntryNetBuyRatio >= 90`，cards='all' 全清，priority 5（rug-exit p2 > T113 p5 > mcap-arc p10——失衡出场先于拱形时间维度），bypass=false 走 3.5s+5tick 双门确认，maxExecutions 刻意不设（卖出失败每轮重试直到清仓）。库 `pump-imbalance-exit` v1（id 49862cfe，validateLegs 400 口径入库）。
- **单测**：`_test_since_entry_factors.cjs` 24 断言（A 精确公式/B null fail-closed/C 未持仓全清复位/D 补买重锚/E 时间无关/F 卖腿真值表/G 探针收键/H FactorBuilder 透传/I 源码口径：派生段禁 Date.now+Math.max(0)+锚快照字段+累计器位置）；受影响回归 netbuy_window/card_position/holdings_replay/sec_since_peak/mcap_arc/stop_loss/sell_leg_scan/sell_debounce/strategy_library_validate_legs/prebuy_short_circuit/signal_metadata_cache 全绿。
- **部署**：v71 克隆 v70 config + 第四卖腿引用；停 v71 前置=v70 两未清仓（7DOGE/蝴蝶池）已由用户手动全清+链上 balanceOf 归零复核（2026-11-04 07:36 UTC）。

### T112 净买门拆臂：去 tradesNetBuyRatioLongWin 臂 + 短窗 netBuyWinTrades 20→12（v70 `f0898589` 实验级 config 变更+重启生效，库 buy-v2 v56 未动；2026-11-04 VETO 案）

- **案**：VETO `0xb96e4da8…7777`（flap），12:40:32 创建（UTC+8）→ 12:41:26 冲首峰 1.08e-8 → 12:42-12:45 回落横盘 4.3~6.6e-9 → 12:45:59 二次拉升 → 引擎 12:46:13 首买（fire 价 5.97e-9，成交 6.10e-9）。用户裁定级提问「买入为何晚了？最好的加仓点位没买上，是否市值限制？」+「我的感觉是在 12:43:19 就该买了」。
- **诊断（链上真序重放对拍，重放首放行 tick 04:46:12 ↔ 生产 fire 04:46:13 秒吻合=引擎链路零额外延迟）**：12:43:19 时 12 个子句 10 过——市值门 5.91 BNB ∈ (4.7,27) 宽松过（**排除市值限制**）、buyVol 7.98、ExDust 14、slopeEx 0.043、drawdown -45.3 全过；**唯一拦=净买双键 netL=-18.15 ✗ / netS=9.24 ✗**（T96 AND 形状）。轨迹：长窗（尾 100 笔≈40s 记忆）被 12:41:26 峰后砸盘段拖住（-14→-45），12:43:28-12:44:07 短窗一度过 20（23→72）但长窗最接近 12:43:44 只到 **-0.6** 差 0.6 没归零；12:44:17-12:45:35 二次回踩短窗深负（-158）；12:45:59 拉升启动 netS=39.6，**12:46:12 砸盘段滑出 100 笔窗长窗首转正（27.3）∧ netS=24 双门同过即买**——等门代价 = 较 12:43:19（5.9e-9）贵约 44% 进场。
- **用户裁定**：①「把条件 tradesNetBuyRatioLongWin ≥ 0 给去了」——T96 AND 形状拆臂，净买门只剩短窗单门；②短窗窗口「直接改为 12」——`fourmemeWs.factorParams.netBuyWinTrades` 20→12（factorParams 实验级覆盖机制，T87 立项键；引擎 `new FA({fourmemeWs: wsMerged})` 直达 `_fp`）。
- **四窗重放支撑（20/15/12/10 同票对比，新条件首放行时刻）**：win=20 → 12:43:26（价 6.32e-9）；win=15/12/10 → **12:43:19 价 5.906e-9 = 用户点位（age 167s，netS@12=32.9）**。副作用检查：12:41 冲高段（12:41:30-12:42:47 回踩）四窗 netS 全深负不放行、12:44-12:45 回踩段深负不放行；放行覆盖 93~94/393 tick 断续 7-8 段四窗同族（无断续恶化）。**N=12 vs N=10**：10 窗 12:43:50 即翻负（9）、12:47 后频繁深负（-43/-177）更敏感——T87 立项时 N=10 曾因「0xdf7a fire 帧 -531 集中卖压形状」排除（彼时有 netL 兜底），netL 拆臂后 N=10 单门裸奔风险更高，12=「该点位能进+不过敏」折中档。
- **生效动作**：v70 config 两处改（condition 净买门组 `(L >= 0 AND S >= 20)` → `S >= 20`；factorParams 加 `netBuyWinTrades: 12`）+ 回读校验 + 优雅重启（PID 3459248 → 3552466，05:24 UTC，26 策略零 ERROR）；重启前账本持仓确认零未清仓（8 token 全平）。**库 v56 未动**——v70 的「去叙事」克隆本就实验级未升库（v56 仍带 narrativeRating 臂），同性质实验级调参，形状稳定后再裁定是否固化库版本。
- **风险留观**：netL 拆臂=「长窗净卖压未解除」形状不再拦截（首峰砸盘票短窗反弹即可进场——本票 12:43:19 正是该形状，用户裁定接受换取 2m54s 早进场）；12 笔窗单笔大卖更快打穿翻负（断续段数 8 vs 20 窗 6，同族）——v70 观察点：进场提前量 vs 首峰砸盘票损耗。

### T110 买信号发射节流：per-token 冷却双门（时间 AND ticks）+ 发射帽（引擎级全局机制 `BuySignalThrottle`；2026-11-03 CD158 重构同批立法，用户五点需求之 3/5——机制案无 token）

- **用户需求原话（CD158 五点之 3、5）**：「购买信号发出增加冷却期（实验层配置），默认 3 秒，3 秒内不允许再发信号（无论上次是否通过）」「买入信号有数量限制（无论是否通过），每代币默认最多 5 次 → 每代币最多 5 次作弊检测」。**裁定②（AskUserQuestion）**：冷却/上限=**全局买信号机制**（所有实验生效，回测同步生效）——非作弊门专属配置。
- **追裁定（同日）**：「改一个小细节，信号发出的冷却时间 3 秒，改为 3 秒 + 10 个 ticks，也就是说，不仅仅有时间作为冷却条件，再加一个 ticks 冷却条件（还是担心很快把次数用光了，后续好机会上不了车）」——动机=纯时间窗在高频 tick 流（BSC 0.75s 出块+act=ultra 票实测 436 ticks/min）下 3s 内即可连发把帽烧光；ticks 门保证两次发射之间必有新链上交易证据（新证据=新信息，不是同一形状反复射击）。
- **机制**（`src/trading-engine/core/BuySignalThrottle.js`，两引擎共用单一类）：配置三键 `fourmemeWs.buySignalCooldownMs`（默认 3000，0=关）/`buySignalCooldownTicks`（默认 10，0=关）/`buySignalMaxPerToken`（默认 5，0=不限）；flap/gang 经 `_mergedWsConfig` 同键；创建页「买信号发射节流」独立区块三输入（回测不剥离）。放行条件=帽未超 ∧（cooldownMs≤0 ∨ now−lastFireAt≥cooldownMs）∧（cooldownTicks≤0 ∨ tickCount 非有限 ∨ tickCount−lastFireTicks≥cooldownTicks）——**双门 AND 半开窗**（恰等于阈值放行）。
- **ticks 口径=FA `state.tradeCount`**（全量链上交易数，live/回测同源 processTick 每行恰一次递增；fire 时 factorResults.tradeCount 恒在场——tickBuildSkip 出窗票不 emit factorsUpdated，fire 时 `_runBuyEvaluation` 独立全量重建）——无平行计数器漂移。
- **被拦不记账**（时间锚/tick 锚/计数均不动=连续拦不续窗不烧帽）；首发射锚=−Infinity 天然过；**tickCount 非有限=该门跳过退化纯时间**（fail-open 放行不吞发射机会——tradeCount 恒有值，缺席=接线异常形状；与「好机会上不了车」立法本意同向；非兜底而是显式缺失语义，注释+单测锁死）。
- **挂点**：live=`FourMemeWssTradingEngine` 作弊拉黑双源短路后、latestPrice 前（`admit(tokenAddress, Date.now(), factorResults.tradeCount)` 真墙钟；拦截=静默 return 先于 markBuyFire/信号落库——不落信号行不烧后续门，metrics.buySignalThrottled 计数）；回测=`BacktestEngine` 叙事否决短路后同款（`admit(tokenAddress, nowTs, …)` fireTs 虚拟时钟，核心类禁 Date.now 红线）；stop clear（进程内存态重启归零）。
- **「无论是否通过」**：admit 检查+记账一体——门拒（叙事/作弊/GMGN）/执行失败/save 失败均不退还（用户原话语义）。OBSERVE 观察信号/手工买不走本层（独立路径零引用）；**发射帽同时=作弊检测每代币检测次数上限（CD158 粘滞配额封顶——无帽连续分析的安全阀）**；观测计数 cooldownDropped/tickDropped/capDropped 分键。
- **验证**：`_test_buy_signal_throttle.cjs` 47 断言全绿（A 段 core：半开窗/被拦不记账铁证（冷却锚不重置）/帽封顶不加计/0=关/缺省 3000/5/10/token 级隔离/clear/源码禁 Date.now；A9 段 tick 门七组：双门 AND 独立拦/恰 +10 放行/被拦不记 tick 锚铁证/首发射 tc=0 天然过/undefined·NaN 退化放行零 tickDropped/tickDropped·cooldownDropped 分键；B 段两引擎接线源码锁：挂点序/时钟源/构造三键/`_buySignalThrottle` 恰 4 处引用=OBSERVE 手工买零引用）+`_test_backtest_trigger_leg.cjs` 桩补真实 throttle 全关中性。
- **已知后果**：进程内存态重启归零（叙事触发状态机同款先例）；同 token 跨策略腿共享节流（per-token 语义=腿间不重复发射）。

### T108 v67 反作弊分级门上线 + GMGN bundler 组退役 + T104 断流臂退役（库 buy-v2 v53→v54 / buy-v2-repeat v3→v4 / 新实验 `e3d00085` 换车三变更；2026-11-02 用户指令「可以新建实验了，将反作弊模块上线。其中 GMGN 的检测条件 gmgnBundlerWalletRatio <= 100 删除，卖出臂中的断流臂（断流XX秒全部卖出）删除」+ 追认「(marketCap < 10.7 OR gmgnBundlerWalletRatio <= 100) 全部删除即可」）

- **三变更（v66 `4012ce39` 基底逐项改，其余 bit 一致）**：①**CD1 反作弊模块上线**——cheatCheck 双开 `enabled:true + gate.enabled:true`（G8 十二通道分级买门 D3.33 13 题；首析门走缺省 `tradeCount >= 15`、重判走增量门缺省 60s∧20tick、FA 34 键投影；cheat 拉黑秒回零 Jev+持仓立即清仓联动、unhealthy 拒买 3 次用尽拉黑）②**GMGN bundler 组整组删除**——buy-v2 v53→v54 `gmgnCheckCondition` 删 `(marketCap < 10.7 OR gmgnBundlerWalletRatio <= 100) AND ` 前缀仅存 issuer 分档门；buy-v2-repeat v3→v4 整键删除（T100 已删 issuer 臂后整条即恒真组）③**T104 断流臂退役**——stallClose 段移除（机制代码留档，配段即复活；断流票交 30s 持仓卖腿兜底扫描 + P13 时间止损接管）。
- **bundler 组删除语义**：ratio 为 0-100 百分比，`<=100` 恒真 → 整组 OR 恒真 → **删组与现行行为 bit 等价**（并省 GMGN getTokenInfo 配额）；**只删 ratio 项会留 `marketCap < 10.7` 单臂=大票全拒语义灾难**，故整组删（用户追认「全部删除即可」）。GMGN bundler 维度盘面形状改由 CD1 分级门接棒（E/G/H/K 通道簇/对敲/纯卖形状覆盖面远大于单一 ratio 键）——两变更同批上线刻意互补。
- **实现链（无代码改动=纯配置+库版本）**：UPDATE strategy_library 两腿（version 乐观并发 `.eq('version',旧)` 守卫，description 追加留痕）→ 本地组装 v67 config（克隆 v66 深拷贝改三处+两买腿换库新快照 copy-in+libRefs 版本对齐）→ `loadStrategies` 四因子集校验（与引擎 627/712 行同实参，27 策略装载过）→ `ExperimentFactory.createFromConfig` 走 web 同链 INSERT（validate+upsert 全字段）。
- **部署链（已上线 v67，2026-11-02 06:29 UTC 起跑）**：182 HEAD `66980ac` 已含 cheatCheck 全链（先日批次八收官提交，无需新 pull）→ `setsid nohup node main.js start-experiment -e e3d00085-b796-4973-91fc-05013c438488`（PID 1696674；⚠️启动 ssh 会挂住——先例命令尾部 `exit 0` 不可省，本次漏带靠 TaskStop 杀 ssh 收场，setsid 进程组脱离不受影响=v13 事故防护生效）→ 验证：27 策略装载（P1·首买 issuer 门 / P1·再买无 gmgn 键）、config dump 三变更全落地（cheatCheck 双开/stallClose 缺席/两腿 v54·v4）、ERROR 级=0、「🛡️ 流动性止损已启用」行 **0 次**=stallClose 退役断言、platforms=[fourmeme,flap] 双 trader 连接成功、DB status=running、尾部实时处理新 token（语料补采流动）。
- **观察点**：①CD1 分级门线上实效——首析频率（tradeCount>=15 门）、gate 买点 await 竞速 15s 内完成率、cheat/unhealthy 拦截分布（对照回归集 128 票 G8 基线）、拉黑+清仓联动首次触发案例；②GMGN 配额节省幅度（repeat 臂不再真调+buy-v2 仅 issuer 门票真调）；③断流票出场路径变化——stallClose 10s 全清退役后断流票依赖 30s 卖腿扫描（P13 时间止损 60min 深处兜底），断流阴跌票持有时长分布对比 v63-v66；④buy-early-narrative v10 / buy-v2-momentum v1 库条目仍带死条件组（未被 v67 引用未改，复挂前须先清）。

### T108b v67 首日事故修复 + 两调参 + signal-stats 反作弊列（CheatCheckService require 路径 `4d7f4207` / buy-v2 v54→v55 cards 3→4 + 实验删 repeat 腿关闭二次买入 / 页面列 `5397e062`；2026-11-02 同日追记，用户指令「请把代币的二次买入也关闭吧」+「第一次买入 4 张卡」）

- **CheatCheckService 生产路径 require 事故（v67 上线 2h 内反作弊全灭零可见度）**：`_client()` 写成 `require('../../services/dbManager')`——market-analysis 在 `src/` 下、services 同层须一层 `../`，错误路径解析到项目根 services → MODULE_NOT_FOUND 被 `_chain` 外层 catch 吞成 `{status:'fail'}`：CheatPrefetch 43 次预触发发起**全部灭**、cheat_detection 零表行、「盘面观测」零日志、gate 买点恒 fail 放行（fail-open 语义反成放风）。定位链=零日志零表行 → 182 单票 probe（注入 console logger 直跑 noteBuyPoint）复现 stack 落 `_client()`。**漏网面=单测 `deps.dbClient` 注入短路生产 require 路径从未被走到**——修复后补防线四断言（源码反证不含错误路径/require 字面量在场/一层上层/require.resolve 真实模块系统烟测，零 DB 零网络），detection_service 84→88。
- **两调参（v67 config+库同步）**：①**关闭二次买入**——v67 `strategiesConfig.buyStrategies` 删 buy-v2-repeat v4 整腿+libRefs 移除该条（**库条目留档不删**，重启 repeat 实验直接引用即可）；②**首买 4 张卡**——库 buy-v2 v54→**v55**（cards 3→4，description 留痕；乐观并发 `.eq('version',54)` 守卫），v67 首买腿换 v55 快照 copy-in。首仓=perCardBNB 0.001×4=0.004 BNB（原 3 卡 0.003）；卖 sizing 走 tokenCards 账本自动跟随无需动卖腿。
- **重启链与教训**：kill 旧进程（1696674）→ **裸重启被拒**（kill 时关停钩子置 stopped，start-experiment 只认 initializing → 需 `--force`；本次先裸启吃了一次 failed 状态再 --force 拉起，PID 1716301 07:00 UTC 起）→ 启动 ssh 挂住 120s 教训**再现**（命令尾 `& exit 0` 带了仍挂=setsid 后台进程持有 sshd 会话，TaskStop 杀本地 ssh 收场，远端脱离进程组无恙）→ 验证：**26 策略装载**（`P1·首买: 买入 ×2 | 优先级:1 | 4卡` ✓/无再买腿✓）、status=running、ERROR=0。
- **signal-stats 反作弊列**：新端点 `GET /api/experiment/:id/cheat-detections`（cheat_detection 按 source_experiment_id 瘦列拉行，analyzed_at desc 前端首见即最新）+ 表头「人工评级」后「反作弊」列（可排序 cheat=2/unhealthy=1/healthy=0；badge 🚫作弊/⚠️不健康/✅健康/⏱超时·❗错误·已观测灰，title=版本+时间+通道明细；无分析 '-'；js v4.12）。本地 3010 playwright 真实 DOM 四形状+排序+空态全验证。
- **观察点**：①修复后 cheatCheck 首析/表行/「盘面观测」日志恢复（对照事故期 2h 空窗）；②反作弊列首批真实数据形态（badge 分布对照回归集基线）；③首买 4 卡仓位节奏（单票敞口 0.004）与触发频率变化；④二次买入关闭后「卖出后同票永不再进」的错过/避免分布（对照 T89 二次入场初衷）。

### T108c v67 首日事故第二弹：cheat gate 调用点 faState 块外越界引用炸断全部买点（`_evaluateBuyPath` 作用域事故；2026-11-02 与 T108b 同窗叠爆，J1.151 重启换车时发现）

- **现场**：重启前持仓点查（卡账本净额 trades 零行+两行「持仓恢复完成: 0 个代币」）→ 日志尾暴露 `[ERROR][BuyEval] 买腿评估异常: faState is not defined`——**128 次全灭、≥4 票受害**（八小/币安一直都在/猴子币/豆豆），首次 07:16:52 UTC，每 tick 重现（07:39 猴子币 1s 内两连炸）。gate/观察两分支同炸：`gate 分析 0 行`、trades 零行=v67 gate 开启后**买路径全程瘫痪**（gate 竞速从未真正跑过一次）。
- **根因**：`const faState` 原声明在 `_evaluateBuyPath` 的 **preBuy 块内部**（2203），而 CD1 gate 调用 `_cheatGateEvaluate(tokenAddress, token, faState, …)`（2352）与观察分支 noteBuyPoint meta 的 `faState?.platform/totalSupply`（2361/2366）在**块外**——C84 新模型腿（v67 buy-v2 v55 全腿）跳过 preBuy 时块不执行，块外引用未声明标识符 → ReferenceError。观察分支被同段 catch 吞成 warn（CD1 上线以来买点观察挂点从未成功过——与 T108b require 事故同窗叠加，两事故各自独立全灭）。**影响面恰=v67**（此前实验 cheatCheck 全关，该块零执行）。
- **漏网面**：gate 单测直调 `_cheatGateEvaluate`（faState 显式传参），从未走 `_evaluateBuyPath` 调用点；`faState?.` 可选链形状让人误以为空安全——**可选链防的是值 null，防不了标识符未声明**。
- **修复**：faState 提升到 `_evaluateBuyPath` 函数入口（`getTokenState` 返回活引用 `Map.get`，提升零语义变化——preBuy 块消费同一对象）；块内原声明删。单测防线 E7（源码口径锁两断言）：声明必须先于 preBuy 块条件+函数体内恰一处声明（块级重复声明回流即红），`_test_cheat_gate_engine` 65→67 断言全绿；直调买路径四件复跑全绿（gmgn_check_layer 78/manual_trade_queue 127/stop_loss_rules 69/cheat_detection_service 92）。
- **部署链**：随 J1.151（C259）+T108b `_log` 修复同批重启生效（182 pull→零持仓确认→TERM 优雅停→--force 起）；重启后首验=买点 gate 真跑。事故期对照事实：cheat_detection 已落 207 行**全部来自预触发通道**（T108b require 修复后恢复，verdict=observed 无 error）——买点观察与 gate 两挂点因本事故从未执行过一次。
- **观察点**：①重启后 gate 买点竞速 15s 完成率首见（事故期全部没跑成）；②事故窗 07:16-重启 期间 4 票行情结局（错过 vs 避坑对照）；③重启后预触发/买点两通道行量对照（事故期买点通道占比 0）。

### T107 市值拱形时间全清臂（FA 新因子三键 + 库新条目 mcap-arc-fullclose v1 + create-v65；2026-10-29 用户指令「再增加一个卖出臂，持续记录代币从首次交易到最高市值的时间，假设这个时间为 X 秒，代币市值大于 15K 后，如果代币从最高点已经经过了时间长度 X/2 秒（没有再次突破最高点），则全部清仓」；初稿 7K/X 后同日改 15K/X/2）

- **形状（卖腿 24→25，全清 `cards:'all'` p10，插 T97 secSincePeak 腿前——p10 同档稳定排序首中即赢：拱形完成全清 ⊃ T97/T80 减 1 卡；bypass=false 走 3.5s+5tick 双门；maxExecutions 刻意不设=卖出失败每轮重试直到清仓）**：`mcapPeakBnb > 20.1 AND secSinceMcapPeak >= mcapRiseHalfSec`——X=首次交易→最高市值耗时；峰值市值超 15K USD（=20.1 BNB，T84 换算率 bnbUsd≈745）后距峰已流逝 ≥ X/2 秒且未再破新高 → 全部清仓。**时间维度出场**，与 T99 回撤深度维度互补：浅回落阴跌票 -25/-35 永远够不着，本臂按「再等半个涨程还没新高」截断；与 T104 stallClose 也互补（断流票归 stallClose，本臂管仍在成交但再不起飞票）。
- **FA 三键（token 级全生命口径，与持仓期 secSincePeak/peakMarketCapSinceLastBuy 分轨；零新状态——复用既有 `highestPriceBnb/highestPriceAt` 全生命峰+`firstTickAt` 首 tick 锚）**：`mcapPeakBnb`=highestPriceBnb×totalSupply（峰=任意接受价轨：outlier 不推/chainLate 不推/尘价照推，与 drawdownFromHighest 同峰同价流）；`secSinceMcapPeak`=(now−highestPriceAt)/1000（now=buildFactorMap 入参，回测虚拟时钟）；`mcapRiseHalfSec`=（highestPriceAt−firstTickAt)/2000——**X/2 预计算**（条件求值器无算术文法，除法不能写条件串）。
- **语义细节**：再破高 → 峰推进=计时归零+X 变大（X/2 只会长不会缩）；无接受价/totalSupply 缺失 → null 恒 false fail-closed（marketCap 族惯例，时间键独立照出观察）；**首峰即首 tick（开跌即峰票）X=0 → X/2=0 → secSinceMcapPeak>=0 恒真：过市值门即清（忠实用户口径，非兜底）**；进程晚接管/回测窗口晚于真实首交易 → firstTickAt 偏晚 X 低估 → 提前触发（保守出场方向，trend age 家族同限）。
- **实现链**：FA 三键发射+FactorBuilder 快照白名单三键 → 单测 `_test_mcap_arc_exit.cjs`（37 断言：X/2 精确值/再破高重置/outlier 不推峰/尘价推峰/X=0 退化/supply 缺失 fail-closed/asOf 虚拟时钟/源码口径锁/快照透传/探针收键/条件四态）→ `bump-t107-mcap-arc-fullclose.cjs --commit`（库 v1 `7d51d440` 已建，防呆=条目防重/条件串与单测 COND 逐字/三键探针/腿形状）→ `create-v65.cjs`（克隆 v64 单变量插腿；防呆=源 24 腿+插位锚定 T97 前/剥除新腿恢复原文逐字节/refs 恰追加 3→4）。⚠️部署红线：182 须先 pull 至含 FA 三键提交再建/跑 v65（旧 FA=未知因子三防线拒启）。
- **部署链（已上线 v65，2026-10-29 14:33 UTC 起跑）**：用户「换吧」→ 182 HEAD 已含 `3c1a74d`（"Already up to date"，新键代码就位）→ v64 `0e7c7e09` 零持仓确认（trades 2 行 1 token：AGENC 0xad05…7777 buy 13:46:45 output 534925.9198285847 → sell 13:48:10 input 逐位一致=全清，净 0）→ TERM 2631956 优雅停（5s 退出，status=stopped）→ `create-v65.cjs --commit` 出 **`aed2091d-f22f-4660-ae62-42f48a9048de`**（T107 idx14 P10 cards=all 插 T97 腿前✓/refs 4 条含 mcap-arc-fullclose v1✓/防呆全过）→ 启动 PID **2663184**（setsid+--force）→ 验证：27 腿装载（P1·首买 ExSniper·ShortWin20·无集中度门✓/P1·再买 (-70,-40)✓/**启用卖腿精确 25 含 T107 P10 全清卡**）、stallClose {stallMs:10000}✓、双平台 platforms=[fourmeme,flap] 双 collector 双 trader✓、ERROR 级=0（唯一 error 字样=火星羊头叙事直调 30s 超时 INFO 字段 rating=9 正常语义）、叙事 worker 2586282 跨换车不动✓、wallet 同 0xc3c9…cf20。
- **观察点**：①触发频率与峰值市值分布（>20.1 BNB 峰票占比）；②被清票事后走势（V 反打脸率 vs 阴跌截断收益）；③X 分布（快泵票 X 小=X/2 窗窄更凶，慢牛票宽窗耐心）；④与 T97/T99/stallClose 的实际分工占比（谁先触发）；⑤开跌即峰 X=0 即清形状票的结局。

### T106 主腿放宽：删集中度两门 + 短窗净买门 40→20（buy-v2 v52→v53；2026-10-29 用户指令「……AND holderTrendSlope > 0 AND top2HolderCircPct < 55 AND top1HolderCircPct < 35 AND …… 中 top2HolderCircPct < 55 AND top1HolderCircPct < 35 直接删除，tradesNetBuyRatioShortWin >= 40 改为 tradesNetBuyRatioShortWin >= 20」；同批撤 T84 early 臂语境「触发太少了，没有啥用」）

- **形状（仅首买主腿；repeat v3/early 不涉——early 同批整腿撤）**：①`top2HolderCircPct < 55 AND top1HolderCircPct < 35 AND ` 整段删除——持有人集中度门整族退役（top1=T1 谱系 35、top2=T93 换轴 55；T91 瘦身→T93 换轴→T95 早期臂放宽→本条终局），两键转纯观察 FA 照算照落（一屏「T93+T106 退出五键」段）；②`tradesNetBuyRatioShortWin >= 40 → >= 20`——T96 AND 形状的「短期开始涨」臂放宽半档，放行「短期温和上涨」形状；**LongWin >= 0 不动**（「长期下跌趋势解除」语义保留，短窗 20 ∧ 长窗净卖的反弹票仍拦）。
- **动机**：买腿触发太少，整体放宽提高交易频率（同日撤 T102 momentum、撤 T84 early 同向三连放宽）。集中度门此前两次收紧谱系（T91 删单块门/T93 换轴）均围绕对倒防护，本条反向全删=把对倒形状防护交给 copy/famous 名单门+T105 ExSniper 趋势门（狙击手段已剔）+T104 stallClose 10s 快出兜底。
- **新条件串（库 v53 全文）**：`(tokenAgeSec < 90 OR tradeCount >= 25) AND marketCap > 4.7 AND marketCap < 27 AND (narrativeRating == 2 OR narrativeRating == 3) AND holderTrendSlopeExSniper > 0 AND maxCopyWalletHolderCircPct < 20 AND famousCopyWalletCircPct < 15 AND (buyVolumeBnb >= 1.25 AND holdersExDust >= 10) AND (tradesNetBuyRatioLongWin >= 0 AND tradesNetBuyRatioShortWin >= 20) AND drawdownFromHighest > -70 AND crashSpeedPctPerSec > -10`
- **实现链**：`bump-t106-concentration-slim-shortwin20.cjs --commit`（v52→v53；防呆=源 v52 锚定 ExSniper 恰一次/两门+ShortWin40 恰一次 → 换后两键零出现/ShortWin20 恰一次/KEEPS 全门锚定/first 路由 buyPhase+maxEx2/trigger+gmgn 不动）→ `create-v64.cjs --commit`（四变量同批，见 T105 部署链）。单测：无新机制（纯条件串删段+阈值变更，两键 FA 照算既有形状）。
- **观察点**：①触发率上升幅度（三连放宽合流后 P1·首买频次）；②集中度形状票（top1≥35/top2≥55 段）混入率与其结局——名单门+趋势门+stallClose 是否接得住；③ShortWin 20-40 段「弱反弹」票胜率（T96 拦的「短反弹长净卖」形状是否仍在 LongWin 臂拦住）；④对倒簇票（猪五花/Konasu/鲸元卷同款）在新门链下的实际亏损面。

### T105 剔狙击段 holder 趋势新键 holderTrendSlopeExSniper（FA 新因子两键；2026-10-29 用户指令「扣除有交易后前 4 个 slot 的数据，前四个 slot 都是狙击手，是否真的有流动性涌入得看后面；扣除后最少 4 个 slot 有 holder 上涨趋势即可」+「跳过的 slot 需要有交易」）

- **动机**：holderTrendSlope 现口径的 8 点滑窗在票出生初期被狙击手段污染——前几个 slot 的狙击手买入把斜率推高，火点看到的是「狙击手冲高」而非「真流动性涌入」。v60 六张亏损票火点 age 5.4-50s、dp 4-8，全部在这个污染窗内火。
- **语义/口径**：跳过段=**有 tick 的前 4 个不同 block**（HOLDER_TREND_SKIP_SLOTS=4；无交易的块既不产生序列点也不计入跳过数——slot=有交易的 slot，E2 断言锁定）；ExSniper 序列=第 5 个不同 block 起的 `_holderSeries` 子集（同源 8 点滑窗、同块覆盖语义）；≥4 点才出 `holderTrendSlopeExSniper`（`>0` 门），点数恒出 `holderTrendDataPointsExSniper`（观察键）；<4 点 slope 键缺失 → `>0` 恒 false **fail-closed**。边界 `_holderExSniperStartBlock` write-once：非 defer 路径新不同 block 计数定型；defer 路径 `_rebuildHolderSeries` 排序后首扫定型（环裁剪保最近 10 块≥8 点窗、先于定型不可达；万一发生=边界偏晚多剔=更严 fail-closed，E6 全倒序回推对拍）。**旧 11 键 bit 不动**（新键加在 holderTrend 段尾，旧序列/旧 slope 零分叉，E3b/E5 锚定）。
- **改动面**：FA 新增两键（getFactorKeys 手动并入 slope 键；dataPoints 探针自收）+ FactorBuilder 两处快照白名单透传（E8 源码断言）；代码 commit `ddc0f3c`（2026-10-29）。单测=`_test_holder_trend_slot_series.cjs` E 节 8 case（前 4 slot 全剔/无交易块不计跳过/斜率手算对拍/旧键不受污染/狙击爆发后横盘反证 slope=0 拦/窗滑出后与旧键 bit 一致/defer 倒序回推一致/白名单源码断言），34/34。
- **部署链**：用户裁定 2026-10-29「好，换吧」→ `bump-t105-exsniper-slope.cjs --commit`（**buy-v2 v51→v52 已入库存**，仅换主腿趋势段 `holderTrendSlope > 0 → holderTrendSlopeExSniper > 0`；early v10/repeat v3/momentum 库条目不动——repeat/momentum 火点时窗早滑出出生段=换键零行为差，early 无此门）→ `create-v64.cjs`（克隆 v63=T103+T104+撤 momentum 版，源按 experiment_name 'v63-' 运行时发现；防呆=旧段恰一次/新段恰一次/剥 ExSniper 无裸残留/全门锚定/除 condition 外库腿与源主腿逐字一致/stallClose 逐字保留；**执行时升版并入 T106+撤 T84 early 成四变量同批**，库锚定相应 v52→v53、refs buy-v2 51→53 且 early 条目移除 3→2，early 撤腿防呆=repeat 腿 JSON 逐字不动断言）→ **已上线 v64**（2026-10-29 13:41 UTC 起跑）：v63 daf868b7 零成交零持仓 TERM 优雅停 → create-v64 --commit 出 `0e7c7e09-5b3c-4e14-b039-fce040199f83`（PID 2631956）→ 启动日志验证 26 腿（P1·首买 ExSniper 段✓/P1·再买 v3 (-70,-40) 区间段逐字保留✓/24 卖腿）、stallClose 启用行在、ERROR=0、双 collector 4 订阅；182 HEAD 已含 ddc0f3c（旧 FA 三防线 throw 未触发=新键代码就位）。
- **v60 8 票重放对拍（tmp-t103-exsniper-replay.cjs 双口径）**：火点快照 dp≤7 ⟹ 序列未滑出出生段 → dpEx=dp−4<4 **火点必拦**；dp=8 用链上真序重放判（wallet 段追平后形状）。P1·首买 5 票：MWEZI 0x20d2fa63…7777（−0.002011，dp5）、大肚柴犬 0x763ef316…7777（−0.001888，dp6）、날다람쥐 0x297d33af…7777（−0.001727，dp6）火点拦；WOFL 0x681c4dc9…7777（−0.000166，dp8，链上 dpEx=5 slopeEx=0.121>0）**不拦**；赢单 0x5ca91444…7777（+0.004565，dpEx=8 slopeEx=0.042>0）**不拦=保住**。P2 三票（柴犬大肚 −0.001399/饕小宝 −0.000685/赢单 0x4a4417ad +0.004534）——**early 腿条件无此门，换键零影响**（要拦 P2 亏损票须 early 加门，另行裁定）。
- **实效=延迟语义而非拦死（关键结论）**：live 火点 dp 是 wallet 段滞后态（sender RPC 回推 1-3s，比链上真序少 1-4 点；MWEZI live 序列指纹 [1,1,6,9,12] dp5 vs 链上 9 块）→ 新门在 live 实效**比回测口径更严**；火点被拦后引擎 per-tick 重评，wallet 段追平（1-3s）后 ExSniper 补齐——MWEZI/大肚柴犬链上口径火点 slopeEx 已 >0（0.060/0.043）=**追平即放行照买**；仅 0x297d 真晚 9s 且价低 7%（dpEx 火点仍 3<4）。v60 亏损票共性=前 4 slot 后 holder 仍在涨 → 该门对这批票是「等第 5 slot 起的证据」；**真拦死形状=前 4 slot 冲高后横盘/回落**（slopeEx≤0，E4 单测形状，v60 无此形状票）。
- **重放校准三坑复发实录**：trades metadata 腿名不存在（正确源=strategy_signals.metadata.strategyName）；roster 异步 loader 不 await → maxCopyWalletHolderCircPct 恒 null 拦死；registerToken 不带 totalSupply → marketCap 恒 0 拦死。对拍火点 oldOk 全 false 即这三坑信号。
- **观察点**：①换键上线后 P1·首买触发率下降幅度与火点 age 分布右移；②被拦票追平后放行的「晚进场成本」分布（v60 样本=1-9s、价差 −7%~0）；③真拦死（slopeEx≤0 永不放行）票占比与其躲过的结局；④dpEx=4-5 贴边放行票 vs dpEx≥6 票胜率差；⑤P2 early 是否补同门（另裁）。

### T103 再买臂腰斩门放宽：drawdownFromHighest 区间 (-70,-50) → (-70,-40)（buy-v2-repeat v2→v3；2026-10-29 用户指令「把 drawdownFromHighest ∈ (-70,-50) 改为 drawdownFromHighest ∈ (-70,-40)」）

- **案由（날다람쥐 浅腰斩 rebound 零再买问询→裁定放宽）**：v60 `0x5ca91444c8ab56f50a4117232c06ed4eff7d7777`（four.meme，날다람쥐，12:08:06 创建）——12:08:26 P1·首买 3 卡（0.006 BNB，价 8.3e-9/mcap≈8.3）→ 12:09:11/28/50 三腿各卖 1 卡全清（卖价 1.25-1.6e-8）→ **12:09:53 卖出后最低 1.079e-8=距全时峰 -45.2%（未过 -50 门）**→ 12:10:51 起新高推进，12:23:23 全时峰 3.55e-8（较低点 **+230%**）零再买。三买腿逐一对照（机制全按设计运行）：首买腿 T100 轮次路由完成一轮后永久不可见；再买腿 T101 区间门全程 0 tick 进入 (-70,-50)；early 腿 mcap 6.0-6.7 窗卖出后未回（最低≈10.8）∧ 12:18 后 age>600 关死——**-40~-50 段浅腰斩 rebound 是 T101 上线首日即现的实际形状**（T101 观察点③贴边分布的答案：贴的不是 -50/-70 边，是 -50 内侧）
- **语义**：仅上界 -50→-40（「从最高点跌超 40% 即可再买」）；下界 -70（v27 接刀门）不动；口径不变（任意接受价轨全时峰回撤、非 position 域键清仓后可评估、无最高价=0 fail-closed）；首买/early/momentum 臂不动
- **改动面**：仅库条件串（零代码、无新因子、无新单测需求）；`bump-t103-repeat-drawdown-40.cjs` 防呆=T101 同款（源区间段恰一次→新区间段恰一次+换后残留 -50 反证/T100 全门锚定/repeat 路由 buyPhase+maxEx=1/trigger+gmgn 不动）
- **部署链**：bump-t103-repeat-drawdown-40.cjs（v2→v3 committed 2026-10-29）→ create-v62.cjs 已备未跑 → **并入 create-v63.cjs 同批换车**（T103+T104 stallClose+撤 T102 momentum 三变量一批；防呆=源四腿 v61 形状+库 v3 锚定（version/buyPhase/maxEx/新区间段在+旧段无/trigger/gmgn/全门锚定）+除 condition 外库腿与源再买腿逐字一致+主腿/early 逐字不动+refs 仅 buy-v2-repeat 2→3 且 momentum 条目移除）→ **v63 已上线生效（13:23 UTC，再买腿 (-70,-40) 区间段装载验证过）**
- **观察点**：①-40~-50 新增段触发率（对照 -50~-70 段）②浅腰斩 rebound 票胜率（-45% 案形状：腰斩浅=砸盘者筹码清洗可能不充分）③-40 贴边分布（-35~-40 被拦票结局，将来再放宽依据）④buyPhase 互斥下与首买/momentum 同票零竞争不变

### T102 低评级强势独立买入臂 buy-v2-momentum（新库条目 v1：rating==1 镜像臂 + buyWallets≥40 动量门 + tokenAgeSec<600 快窗；2026-10-29 用户重申目标函数「快速交易，快速买入试图高点卖出，只要增长是用户带来的、不是作弊票、峰值高就行」+ 裁定「给 rating==1 但强势的票一个单独的买入臂」）

- **案由（Ragu 品味否决误拦）**：flap 票 0xf1dca9bf42c5f565063f493f693455c86dff7777（Ragu，10-29 09:42:31 创建）——作者 @AnaMariaNicoar4（display name「Ana-Maria \| BNB Chain」，蓝V，875 粉）gm 随笔推+狗图 → Jev 判 `bsc_meme_user_event_fit` sf+fit=0.26<0.5 → **web3FitMassBlock（C141 硬门）拦 low**；另一拦截桶 event_empty_content 0.73。市场结局：**61 秒 6.7x**（09:42:54 首价 → 09:43:55 峰），前 60s **71 个 distinct 钱包**/126 笔买/净买 +51%/top1 买占比 8%/89% 走 GMGN 聚合路由=干净用户盘；同一推 3 分钟内 spawned 19 个仿盘（全 low，17 个峰 ≤1.8x）。评级 09:42:58 已落地（首 tick 后 4s——管线速度不是瓶颈），逐门回放 buy-v2 v51 @rating+10s：**除 narrativeRating 外全部因子门已过**——唯一拦点=叙事质量否决
- **裁定链**：用户先裁定方向 A（库改不动的 OR 臂方案）后细化为**独立臂**（主/early 腿零改动、独立阈值/归因/关停）；同轮建议「币安员工+蓝V 等同 superIP A 档」经定量否决（见下）改由本臂承接交易目标：**叙事评级诚实留 low，买层按「非作弊+用户增长」判据放行**
- **臂形（create-buy-v2-momentum.cjs，整腿复制 buy-v2 v51 四处差异）**：①评级门换向 `(narrativeRating == 2 OR == 3)` → `narrativeRating == 1`（与主臂 rating 互斥=同票零竞争，P1 同级无遮蔽问题）②`buyWallets >= 40`（T76 K 组全史买家数——「用户带来的增长」判据载体）③`tokenAgeSec < 600` 快窗上限 ④maxExecutions 2→1（快打一枪）；集中度 55/35/copy 20/famous 15/人气 1.25&ExDust 10/净买 AND 门/崩盘双门/GMGN（含 issuer 分档臂——首买时点计数干净，T100 裁定沿用）**逐字不动=作弊票防线不变**
- **7 天全量回放定阈值（8415 终态评级票逐 tick 因子重放，182 跑；因子近似口径见脚本头注：roster 门不评/holderTrend 10s 桶代理/crashSpeed 滑窗代理/arrival=rounds 首行回落 analyzed_at）**：X=0（纯评级换门）958 fire 峰30min 中位 1.31x/≥3x 9%/≥2x 21%——与 rating 2|3 对照组（385 fire 中位 1.33x/13%/26%）**同质=质量否决在这些因子门之上无可测分选力**；buyWallets 门在新鲜票（≤600s）内分选力真实：buyW≥40 → 134 fire ≥3x **13%**/≥2x **31%**/<1.2x 28%（对照 13%/27%/34%，完全对齐）vs 无门 21% ≥2x；age>600 老票 fire 劣质（<1.2x 占 50%，多为 analyzed_at 回退工件，live C84 trigger 创建秒级发起分析不会有此形状）→ 600s 上限；first-day 截断样本教训=PostgREST **max-rows=1000 截 range 分页**（每页必须 ≤1000 判断翻页）
- **回放关键数字**：进场倍率中位 1.90x（对照组 1.47x——动量门等crowd 证据入场偏晚，Ragu 实测 X=40 进场 3.97x 峰 +68%）；到峰中位 ~2-3min；fire 量 ~19/天（对照 ~49/天）；平台分布 flap 121/fourmeme 13——**动量价值集中 flap**，four.meme 低评级票过门后中位 1.06x（量级可容忍不专门拦）
- **蓝V/员工注册表建议（同轮裁定=不动）**：注册表消费臂（C117 强制标准路径/J1.56 作者原话票/J1.58 空洞豁免）**只看在册不看 tier**（C137 案头注）——「等同 A 档」实际=进注册表=CZ 同权救援链。定量否决：近 7 天 **49% 发币带蓝V**（5430/11020，X 蓝V=$8/月付费商品）、蓝V+自称 BNB/Binance/币安关联名 1599（~230/天）vs 注册表现仅 ~25 手工锚定账号——开闸=每天 230+ rug 伪装拿 CZ 级救援，方向与 C97/C250/C256（反伪关联）相反；且叙事翻正对买门的边际价值≈0（主臂与动量臂过同一套因子门）。备选落点=state 事实行（「作者蓝V（付费可得）；自称 BNB Chain 员工（未核验）」信息注入不触发豁免链）待用户裁定
- **机制零改动面**：trigger 状态机 per-token 单份（`_narrativeTriggerCondition()` 取首条买腿 trigger 串）——多 trigger 腿零额外 Jev 调用；rating==1 票 retry 臂语义不变；拉黑不消费（C84 trigger 腿天然）；引擎/FA/回测零代码改动
- **部署链（已完成）**：create-buy-v2-momentum.cjs（committed v1 2026-10-29，id=d10e968a-7ca8-4398-af4c-4d797fc002bb）→ create-v61.cjs 克隆 v60 追加 momentum 腿（a5e0631）→ 停 v60（27 trades 8 票全平零持仓，净额+cardAfter 双口径）→ **v61 `5298b7bd-8374-458d-b9e3-c5fe581e681d` 12:28 UTC 起跑 PID 2585490**（28 腿：P1·首买 ×2/P2 ×2/P1·再买 ×1/P1·首买×1 momentum + 24 卖腿装载全对，ERROR=0，起跑即实时处理新票）；换车同批部署 C257/C258（worker 同步重启 PID 2586282）
- **【撤臂】2026-10-29 用户指令「帮忙把叙事分析不通过的强势票臂给下了吧，看了一下新实验，亏的有点惨，再看看」→ 当日撤下（v63 起不在装载，库条目 v1 留档随时可复挂）**。v61 实跑核查（`scripts/tmp-v61-momentum-check.cjs`，45 成交/14 round，rating 归属=买点 `metadata.factors.trendFactors.narrativeRating`）：**momentum 臂 7 round 已实现 +0.01058 BNB**（docusaurus 0xc26dd111…/0x5d9d61c2… 两轮 +0.0048/+0.0064 即 +80%/+107% 贡献全部利润；ALICE/LOTTERY/超级TeslaSI/1105 小亏 −0.0001~-0.0026）vs **rated 臂 rating=3 的 7 round 全军覆没 −0.01067 BNB**（永笑/喵古拉伯爵/AGF×2/甘米熊/熊猫和甘米熊/bMeme，无一正）——「亏的有点惨」的实际主体是 rated 臂 rating=3 票，momentum 臂当日是盈利主力；按指令撤 momentum 臂、亏损归因已如实呈报（rated 臂亏损面留观察，未动）。样本量注：14 round/半日样本极小，docusaurus 形状（ConsenSys 关 docusaurus 梗，真事件票）复现频率未知
- **观察点**：①momentum 触发率与被拦仿盘占比（19 仿盘形状里 buyW≥40 能进几个）②进场偏晚成本（1.9x vs 对照 1.47x——若放行票普遍峰值 ≤2x 可降门 30）③four.meme 侧中位 1.06x 是否持续（若持续可评估平台分臂）④rating==1 票 retry 翻正为 2|3 时主臂接管轮次（momentum maxEx=1 已耗则不再买）⑤对照组差距（≥3x 13% vs 9%@X=0）是否被 buyW≥40 完全收平（回放已收平，live 复核）⑥【撤臂后】rated 臂 rating=3 全亏面是否持续（若持续=评级质量门本身的问题，另立案）

### T101 再买臂加腰斩门：drawdownFromHighest 区间 (-70,-50)（buy-v2-repeat v1→v2；2026-10-29 用户指令「再次买入的条件，增加一个从最高点下跌超过 50%」）

- **案由与语义**：再买臂（T100 buy-v2-repeat）此前与首买主条件逐字一致（唯一区隔=GMGN 删 issuer 分档臂）；用户裁定再买须额外满足「从最高点下跌超过 50%」——再买轮定位=**深回调抄底形状而非趋势中继**。与既有崩盘接刀门 `drawdownFromHighest > -70`（v27）合并成区间 `(-70, -50)`：跌幅不足 50%（含新高票/浅回调票）或崩穿 -70 的票，再买轮均不可见（首买臂 buy-v2 v51/early v10 不动）
- **口径**：`drawdownFromHighest`=(当前价−全时最高价)/最高价×100，**任意接受价轨**（outlier/chainLate 不推峰，FA `_acceptPrice` 推进最高价）——非 position 域键，清仓后再买轮（无持仓）可评估，与 profitPercent/peakProfitPct 族（fire 价锚、持仓域）刻意不同源；无最高价/无现价=0 有证据零值 → `< -50` 恒 false **fail-closed**（没见过正价谈不上回撤，拦合理）
- **改动面**：仅库条件串（零代码、无新因子，无新单测需求）；`bump-t101-repeat-drawdown-50.cjs` 防呆=T100 移植全门锚定（tokenAge/tradeCount、mcap 窗、叙事门、holderTrendSlope、集中度 55/35、copy 20/famous 15、ExDust 人气门、T96 净买 AND 门、crashSpeed）+ repeat 路由（buyPhase='repeat'/maxExecutions=1）+ trigger/gmgn（T100 删 issuer 臂形状）不动 + 新区间段恰一次/段外无裸 -70 残留
- **部署链**：bump-t101-repeat-drawdown-50.cjs（v1→v2 committed 2026-10-29）→ create-v60.cjs（克隆 v59 260e9339，防呆=源再买腿 v1 裸 -70 形状+库 v2 五重锚定+区间段恰一次+主/early 逐字不动+refs 1→2）→ 停 v59（持仓确认 5 票全平卡账本净额 0，TERM 优雅停）→ **v60 `c53a703a-5b9a-4c03-a874-64e3f65fd6f8` 11:09 UTC 起跑（27 腿装载：P1·首买 ×2/P2 ×2/P1·再买 ×1，ERROR=0；换车同批带上 C255/C256 叙事侧代码）**
- **观察点**：①再买臂触发率——区间门与其余门同真窗口多窄（腰斩 50%+ 票还须 narrativeRating 2/3 ∧ holderTrendSlope>0 ∧ 短窗净买≥40 ∧ 崩速>-10/s，可能极稀）②被放行票结局（腰斩票+短窗强净买=rebound 形状的胜率 vs 首买）③贴边分布（-50/-70 边界票占比，将来阈值微调依据）

### T100 首买/再买策略层分臂 `buyPhase` 路由（买腿 2→3：buy-v2 v50→v51 加 `buyPhase:'first'` + 新库条目 buy-v2-repeat v1 `buyPhase:'repeat'` 删 GMGN issuer 分档臂 maxEx=1；2026-10-29 用户裁定「把首买买入臂跟再买买入臂区分开来。当前表达式跟首买一致，但是把这个发币数量条件给删除」+ 再买次数 1 + early 臂不动 + 立即换车）

- **案由（Sprout 二次入场误拦问询→裁定分臂）**：用户问 v56 内 `0x33196e0763841a198b48507885f6ce46c7877777`（Sprout，flap，project 类叙事票）首买成功后二次入场（06:16-06:17，已全清 round 1）为何被拒「推特账号发代币的数据更新了？」——信号 metadata GMGN 拒因 `gmgnIssuerTokenCount <= 1` 不满足。**链上实证（非 serial issuer，是借壳污染）**：宣告推特 @sproutbnb 真实（10-28 注册、0 粉、仅本币宣告）；06:08:56-06:09:09 **13 秒内 4 个不同钱包用同一 meta CID（同推特/同网站）连发 4 个 Sprout 票**（nonce 3630980-3630984 相邻=同一 Gas 中枢批量操作）+1 抢名票——恶意用户借壳该推特账号发币，GMGN **推特维度归因计数** `twitter_create_token_count`（risk-fields.js→`gmgnIssuerTokenCount`）时间线：06:09:59 首买时=1（干净，issuer 分档门 C85+T73 判断**正确**）→ 06:16 拒买时=5（污染）→ 现查=8
- **裁定语义**：首买时点该计数干净，issuer 门保留（正主首买过滤有效）；再买时点计数被借壳者污染不可参考——**首买/再买在策略层分成两条独立腿**，再买臂主 condition/trigger 与首买逐字一致，仅 GMGN 条件删 issuer 分档臂（剩 T82 mcap 豁免 OR bundler 两臂）；再买 maxExecutions=1（总买入=首买 1+再买 1，对齐现行 v50 maxEx=2 语义）
- **机制（显式路由字段，防条件分叉绕门）**：纯靠 priority/maxExecutions 隐式分流在两臂条件分叉时会漏（首买轮走再买臂绕过 issuer 门）→ 腿字段 `buyPhase: 'first' | 'repeat'`（缺省 null=不限，存量 bit 一致）：loadStrategies 值域+side 校验 throw 拒启、validateLegs 同口径 400（三防线风格）；`evaluate()` 腿循环内路由——'first' 仅 `completedPairs.length===0` 可见、'repeat' 仅 `>0` 可见（判据与现行 currentRound/repeatBuyCheckCondition 同源；tokenData 缺失视作 round 0=repeat 不可见，保守防首买绕门）；GMGN/preBuy 条件串天然跟随选中腿（GmgnRiskCheckService 零改动）；FourMeme/Backtest 装载映射白名单透传（v15 漏透传事故防线）+ 腿名后缀 `·首买`/`·再买`（两臂同 P1 的 signals 页唯一区分位）
- **priority=1 刻意不降（快票遮蔽反证）**：Sprout 形状=7 分钟内买→全清→再买，此时 tokenAgeSec≈450<600 early 臂（P2，带 issuer 门）仍真——再买臂若 P3 会被 early 遮蔽误拦；再买臂 P1+buyPhase 互斥（首买轮 repeat 不可见）保两臂同 P1 不竞争（单测 C4 锁序）
- **单测**：`_test_buy_phase_routing.cjs` 30 断言全过——A 透传/值域拒启/B 轮次路由（round0 只见 first、round1 只见 repeat、无标记两轮恒见、tokenData 缺失保守）/C ★**事故现场反证**（round0 首买臂带 issuer 全串被选中、repeat 不可顶上=首买必须过门；round1 选中删臂版）/D validateLegs 400/E 源码透传+后缀锁定/F **web 链路保真+展示锁定**（复制按钮整包/创建页 rawConfig 整包取回/库编辑器 spread 基底+空值显式删/六处展示位——任一环剥字段=repeat 腿轮次无条件可见=首买绕 issuer 门）
- **部署链**：create-buy-v2-repeat.cjs（v51+v1，五重锚定）→ create-v59.cjs（克隆 v58，防呆=买腿 T98/T96 形状+卖 24 含 T99 拱形腿+再买腿五重锚定+refs v50→v51/v1）→ 停 v58（持仓确认零持仓）→ **v59 起跑（buy 3 腿：P1·首买 + P2 early + P1·再买）**
- **Web 展示层补齐（e45af0e，同日用户指令「复制按钮也都需要调整」）**：数据链路核验全部安全（复制=腿数组整包/sessionStorage；创建页=addBuyStrategy 存 rawConfig 整包、collectFormData 整包取回；库编辑器=原始 JSON spread 基底+表单覆盖；从实验导入=rest spread）——补的是**可见性**六处：①创建页腿卡徽章（首买轮/再买轮，紧跟 P 徽章——复制 v59 后两 P1 腿凭徽章可区分）②创建页库浮层 legLines（buy-v2 与 buy-v2-repeat 主条件同串，凭标记区分）③库页列表 legLines ④库页从实验导入 legLines ⑤库页腿编辑器加 buyPhase 下拉（可见+可编辑；空值**显式删**——spread 基底保留原值，不删则 UI 改不回「不限」）⑥实验详情页策略卡轮次徽章
- **撞号注记**：本案原拟 T99/v57——T99 与 v57/v58 编号均被并行会话拱形回撤案占用（git 5345620/171a1e2），按 T92 撞号先例改号 **T100**、换车目标改 **v59**（SRC=v58 12ef2c48 现役，卖腿 24 快照全承继）
- **观察点**：①再买臂触发率与被放行票结局（借壳污染形状的票二次入场是否正确放行）②首买臂误放面（issuer 门仅保 round 0，round 0 内计数已被污染的形状仍拦不住——已知边界）③buyPhase 路由与 repeatBuyCheckCondition 并存语义（再买臂无该字段=裸评，旧轮检查不叠加）④early 臂再买轮遮蔽是否绝迹（P1·再买恒压 P2）

### T99 拱形回撤收紧 -25 下放低两档·减 1 卡（卖腿 22→24：`<8.1` 与 `8.1-27` BNB 两档 `dd<=-25` 卖 1 卡臂，p11/cards:1/max1；2026-10-29 用户指令「增加2个卖出臂 peakProfitPct >= 10 AND drawdownFromHighestSinceLastBuy <= -25 AND marketCap >= 8.1 AND marketCap < 27 以及 peakProfitPct >= 10 AND drawdownFromHighestSinceLastBuy <= -25 AND marketCap < 8.1」+ 纠正「只是卖一个卡，不是全清」）

- **案由（SPERM 高点回撤问询→裁定收紧）**：用户问 0x059019085d8899589e3863d08b284616db8e7777（v56 flap 税币）「为什么高点下跌 35% 止损臂没有触发」——查证：**触发了且票已全清**，只是执行腿挂 P4 名下。事实链：05:03:32 买 3 卡（fire 价锚 8.7427e-9）→ 05:04:39 峰 1.25253e-8（peakProfitPct=+43.27%）→ 05:05:31 价 7.649e-9 时 dd=-38.9% ≤ -35 ∧ mcap 7.65<8.1 ∧ peak≥10 → **拱形 -35 低档臂首真**建立 3.5s+5tick 确认窗 → 窗内 05:05:34 跌破 7.4 地板（mcap 7.3815 擦边）**P4 地板清仓臂（priority 4）也变真** → 05:05:35.249 fire（=首真+3500ms 毫秒吻合）重评全腿择优 **P4 以 priority 4<11 抢走执行名分**（两腿均 all 全清实质无差）→ 链上成交成本口径 -29.3%（dd 执行时已 -41.1%，比 -35 首真时深 6+ 点）。用户裁定把 -25 下放低两档收紧
- **新臂语义（三层回撤梯队）**：T80 -15 减 1 卡（13.4-27，p10 先评保 V 反余仓）→ **T99 -25 减 1 卡（<27 全域，p11，max1 恰一次——dd 回升再落 -25 不重卖，max1 已耗）**→ 拱形 -35 全清（同 p11 数组序在后=深跌兜底）+ >=27 档 -25 全清；dd 单调下探时 -25 恒先于 -35 首真=确认窗（3.5s+5tick）前移——SPERM 案反事实 -25 首真 05:05:27（早 4s、价位高 ~25%）
- **已知交互（观察点）**：低档 <7.4 段 P4 地板臂（p4 全清）同刻双真恒先评=直接全清，T99 减 1 卡在该段被压制（余 2 卡交 -35/deeper 臂处置=与 8.1-27 段行为有差，观察）；dd=fire 价锚起算与链上实价（税+冲击 ~17%）差异照旧
- **部署链（两次换车）**：v57 版（`create-v57.cjs` 5345620，T99 双腿误配 cards:'all'）06:32:21 UTC 起跑后发现用户意图=1 卡 → v57 零成交零持仓 → 06:4x UTC TERM 停 → `create-v58.cjs`（171a1e2，cards all→1 修正，防呆=T99 双腿 cards:'all' 原状反证+改后恰两条 cards:1+T97/T80/拱形 -35×2/-25 高档锚定）→ **v58 `12ef2c48-3bf5-45cb-a874-6b87f5433190` 起跑（26 策略装载、ERROR=0、T99 双腿 idx 9/10 cards=1 落库验证）**；v56 六票全平零持仓 → 06:31:52 UTC 优雅停（源链：v56 4ac10e23=T98+T97 同车）；零代码改动纯 config（三因子全在 FA）
- **观察点**：①-25 触发率与被 V 反打脸率（7cat 案 -45 容忍的反面=收紧代价）②减 1 卡后余 2 卡终局（-35 全清接管的占比 vs V 反回本）③SPERM 同形状票的执行 dd 分布（-25 首真→fire 间确认窗损耗是否收窄到 ~3 点内）④<7.4 段 P4 压制行为差

### T98 人气门换键 holders→holdersExDust 剔尘埃口径（两臂同改：buy-v2 v49→v50 + buy-early-narrative v9→v10 + FA 新键 `holdersExDust`；2026-10-29 用户裁定「我认为还是极小持仓者剔除（这样不会让假活跃票进门），可以新搞一个因子，替换现有的 holders 因子」）

- **案由（holders 口径问询→裁定）**：用户问「holders 这个因子，有没有去掉持仓数量已经清零或者非常小的持有者？」——查证：①清零者已剔（跨 0 边界 ±1 增量维护）②极小持仓无任何门槛——唯一相关的门是 collector tick 尘门 0.001 BNB 拦**单笔成交行**落因子，「卖剩渣」残仓与刷 holder 钱包照计 holders。用户裁定剔极小持仓者，新因子替换
- **口径**：`holdersExDust` = 净持仓按**首可靠价**折算 ≥ `holderDustBnb`（初版 0.002 → 同日追裁定 **0.015** 现行，factorParams 可覆盖、显式 0=关）的钱包数——刷 holder 的假活跃票（多钱包各买刚过 tick 尘门的 0.001-0.0015 BNB）不再计入人气门分子
- **阈值 0.002 依据**：0.001 只能剔「卖剩渣」剔不掉刷量钱包（单笔刚过 tick 尘门的钱包恰是刷 holder 主力档）；0.002=2× tick 尘门+perCardBNB 单卡仓位——低于单卡仓位的钱包不构成有效承接
- **实现（FA 增量维护，非读取点过滤）**：尘门=**token 域常量 T=holderDustBnb÷首可靠价**（价格涨跌不扰动计数=「投入」口径）；首价冻结点（`_relFirstPriceBnb` 首次非零）固化 T 并一次性全 map 重扫纠 T=0 期间计数（每 token 一生恰一次 O(map)，P2a 回测热点零影响）；此后与 holderCount 跨 0 同点做**跨尘门边界 ±1 增量**（门=常量→单钱包变动不影响他钱包跨界→归纳等价、任意序重放收敛——defer 乱序回推无害）；读取点全扫方案被否（回测 130 万 tick × 万钱包 map 热点回归）
- **fail-open 方向**：无可靠价票 T=0 退化=holders（宁多计不放大门拦截力）；显式 holderDustBnb:0 恒等 holders（关=旧口径）
- **单测**：`_test_holders_ex_dust.cjs` 21 断言全过——A 基础口径/B 卖剩渣出局（holders 照计=对照口径不动）/C 尘钱包清仓/D ★**假活跃票现场反证**（10 钱包各 0.0015 BNB+1 大钱包：holders=11 过旧门 vs holdersExDust=1 新门拦死——门语义反转实证）/E 首价缺失退化/F 首价晚到固化重扫/G 显式 0 恒等/H 乱序 parity/I 探针收键+FactorBuilder 快照透传/J 源码口径断言；连带 `fourmeme_fa_factors` 白名单补 5 只存量欠账键（T93 top2HolderCircPct/T94 top1S+top2S/T97 secSincePeak/T98 holdersExDust）→ 35 通过 0 失败
- **部署链**：代码 023befb + 部署脚本 e20aa9b → 182 pull → `bump-t98-holders-exdust.cjs --commit`（v50/v10，防呆=旧段恰一次/裸 `holders >=` 零残留/兄弟门 12+11 段锚定）→ v54 持仓确认（握手小猫 `0x3b942497…7777` OPEN 885031 token≈0.006 BNB 3 卡，T95 先例同形状弃管）→ v54 TERM 优雅停（03:49:29 UTC，PID 2248290）→ `create-v55.cjs` → **v55 `7ab210a5-3133-4f58-90e4-5bceb23efbfa` 03:49:58 UTC 起实跑**（PID 2275098；ERROR=0、23 策略装载、两腿 holdersExDust 段各恰一次、双 collector 实时采正常）。阈值不动（主 10/早期 5）：口径变小同阈=更严，观察后可调
- **撞号注记**：T97 案卷原「v55 create 脚本备好待换车」——v55 编号被本案占用（T98 先行换车）；T97 已重建 `create-v56.cjs`（fa6058d，克隆 v55/T98 快照+插腿，防呆锁 T98/T96/T95/T93 形状）并于同日上线 v56 `4ac10e23`——两改进同车无覆盖
- **追裁定（同日晚，holderDustBnb 0.002→0.015）**：用户问「dust 是过滤了持仓市值多少的代币？我观察买入的时候，持仓稍微大一点的钱包应该没几个」——澄清口径（尘门过滤的是**钱包**非代币；按**首可靠价**折算=买入成本口径非当前市值，涨价不洗白/跌价不误伤）+ Jenner 票 `0xa3362c21c25e5da5236e8b60d461af512e897777` BUY 时刻 16 持仓钱包折算分布实查（≥0.2 BNB 仅 4 个、0.0096-0.002 档 7 个）印证「稍大钱包没几个」属实 → 裁定「把阈值改为 0.015」（≈$10.5，$10 以下钱包不算有效承接）。影响预估：Jenner 形状票 holdersExDust 16→9，主腿 `>= 10` 门过不了=触发率显著收紧；**条件串阈值 10/5 不动、库不 bump**（收紧由尘门口径实现）。FACTOR_PARAM_DEFAULTS 进程启动读入——v58 `12ef2c48` running 不动（换车链并行会话管理），重启/下次换车生效。单测同步：A-I 组显式传 `{holderDustBnb: 0.002}` 锁原语义（设计原则=**测机制非默认值**，以后调默认不破测试），J4 断言默认 0.015，21 断言全过
- **观察点**：①触发率变化（口径变小同阈=更严的拦截面；0.015 后显著收紧——两档收紧叠加）②被拦「假活跃票」结局（D 组形状：多尘埃钱包凑 holders 过旧门、真实承接 wallets 数少）③holdersExDust 与 holders 差值分布（0.002/0.015 双档对照——差值大=尘埃钱包浓度高）④holderCount 与 holderCountExDust 双键并存，holders 旧键保留纯观察

### T96 净买门换轨 OR→AND「短期开始涨，长期下跌趋势解除」（两臂同改：buy-v2 v48→v49 + buy-early-narrative v8→v9；2026-10-29 用户裁定「把买入条件 tradesNetBuyRatioLongWin >= 40 OR tradesNetBuyRatioShortWin >= 40 改为 tradesNetBuyRatioLongWin >= 0 AND tradesNetBuyRatioShortWin >= 40」「两个臂都改」）

- **新形状**：`(tradesNetBuyRatioLongWin >= 0 AND tradesNetBuyRatioShortWin >= 40)`——短窗（尾 20 笔）须强净买 ≥40（短期开始涨）∧ 长窗（尾 100 笔）净比非负（长期下跌趋势解除）。**严格收紧（新 ⊆ 旧 OR 门）**：旧过新不过=①长≥40 但短<40（长强短弱，短期已熄火）②短≥40 但长<0（短窗反弹、长窗仍在净卖=下跌趋势未解除）。null 语义不变：长短窗同源于 `_activityEvents` 环（环空两者皆 null，`>=` 恒 false fail-closed；T87/T88 口径零变化）
- **部署链**：库 bump-t96-netbuy-reshape.cjs（v49/v9，防呆=两源段恰一次/旧 OR 臂零残留/兄弟门锚定）→ v53 f1cd791b 起跑 5min 零成交即停（T95 刚部署就被本批换车替代，无弃管）→ create-v54.cjs → **v54 `0007ff5a-8a17-4e31-928f-53af7e3f2d2e` 03:08:41 UTC 起实跑**（PID 2248290；日志 config 两腿新净买段 ×2、旧段零残留、ERROR=0、23 策略装载）
- **观察点**：①触发率（净买门收紧的拦截面——「长强短弱」形状票占比）②被新门拦截票的结局（若「短弱」其实是买点更早的代价，拦掉的是入场太晚的票则属正向）③「短反弹长负」形状票结局（拉盘出货中段 vs 真反转初段）④与 T95 放宽的合流效应（早期臂双向变动：集中度放宽放行 + 净买收紧拦截）

### T95 早期臂集中度门放宽 +10（buy-early-narrative v7→v8：top1HolderCircPct 35→45 / top2HolderCircPct 65→75；2026-10-29 用户裁定「低市值臂的当前 top1/top2 因子再放宽一些」）

- **依据（3 天 13 live 实验 1050 票、492 有窗票阈值网格，tmp-top-supply-analysis 182 跑）**：top1 是主 binder（单维 35→45 新增 13 票 up 中位 32.8%；top2 边际小——65→75 单维仅 1 票）；组合档 `t1<45 ∧ t2<75` 新增 18 票 up 中位 41.6%、up≥30% 占 11/18、dn 中位 -15%、pnlΣ +0.0039；**再宽 t1<65 up 中位掉到 20.9%=质量下滑**，故 +10 封顶（T85 同节奏）。机制背景=Binancians 0x04c1 案早期流通分母小占比虚高（窗内 top1 49.9-62.5 从未达 35，早期臂结构性失明——T94 supply 分母观察键同步落码攒分布，门是否换分母待观察后再裁）
- **部署**：bump-t95-early-arm-loosen.cjs（库 early v8）→ 查 v52 持仓（2 票 OPEN 各 0.006 BNB：「42」0x027804cc/「할머니 강아지」0xd49e4375，用户裁定「直接停，弃管两票」）→ 停 v52 bc77ac6c → create-v53.cjs → v53 f1cd791b 03:03:20 UTC 起实跑（**5min 后被 T96 换车替代**，零成交零弃管）。主腿 buy-v2 v48 逐字不动=对照臂
- **观察点**：①早期臂触发率（新增面=top1 45-55 段票形状）②对照臂分歧（同票主臂/早期臂先后 fire 形状）③被放行票结局（对倒票混入面——top1 45-55 段的坏人浓度）

### T94 前 1/2 大净持仓占总量比例观察键（FA 新键 `top1HolderSupplyPct`/`top2HolderSupplyPct`，纯观察不进条件串；2026-10-29 Binancians 早期臂失效归因用户裁定「早期 top1 top2 持仓流通量占比一般来讲就是会很高……不应该以流通量为分母，而是以总量为分母」「先新增占总量比例的因子，再继续观察一段时间再说怎么用」）

- **驱动案（Binancians 0x04c172a2bcf8ac8cae1518e028a3335bbfab7777，flap）**：早期臂 mcap 窗 6.0-6.7 BNB 仅 01:16:57-01:17:07 开 10s（首 tick 6.78 高开在窗上方→回落进窗→拉走出窗），窗内 `top1HolderCircPct` 49.9-62.5 / `top2HolderCircPct` 78.8-98.7 **全程高企**——早期流通未铺开（分母 circ 只占总量小部分），首买家占比天然虚高；`top1<35` 翻真时刻 01:17:29 已出窗 22s——**集中度稀释速度赶不上市值出窗速度，早期臂窄窗对该形状结构性失明**（最终主臂 01:17:32 fire）。用户裁定方向：占比应看「买到总量的多大比例」，先落观察键攒分布，换门与否及阈值后续再定
- **键口径**：分子与 top1/top2HolderCircPct 完全同源（`_top1Net` / top20 前缀 `_nA+_nB`，只收正净、净卖者出局、<2 正持有人退化=top1），分母换 `state.totalSupply`（TokenCreate 终态；flap/gang 恒 1e9）——度量「前 1/2 大持仓者买到总量的比例」不受流通进度污染。null 语义：totalSupply 缺失(=0) → null（marketCap/shares 族同惯例 fail-closed）；supply 在无 tick → 0 有证据零值。不变量：恒 ≤ 同名 circ 键（supply ≥ _circDen）、恒 ≤100（正净持仓源自池内买入，Σ正净 ⊆ 池累计流出 ≤ supply）
- **纯观察（T74/T76 先例）**：不进任何条件串、不 bump 库版本；FactorBuilder 快照白名单透传（OBSERVE/signal metadata 落库可后验），旧 FA 历史信号无键 → null 不掩盖
- **交付**：FA `_buildFactorMap` 计算段+发射字面量两键 + FactorBuilder 白名单 + `_test_top_holder_supply.cjs`（20 断言：A 公式精确值双分母对照/B ★早期流通反证 circ 60 虚高 vs supply 3（30M/1e9）/C 恒 ≤ 不变量/孙权纯卖形状分离（circ 分母被压 supply 不动）/退化负净出局/乱序 parity/supply 缺失 null+空窗零值/探针/快照透传/源码锁）。分析工具 `tmp-top-supply-analysis.cjs`（182 跑，3 天 13 live 实验 BUY+OBSERVE 候选池双口径逐 tick 重放，窗内决策原料落 JSON 供阈值网格）
- **观察点**：①快照攒 top1S/top2S 分布及其与票结局的相关性（circ 口径同帧对照）②早期臂 top1/top2 门是否换 supply 分母及阈值（用户裁定后再动）③flap 与 four.meme 票两平台分布差异（flap 税币纯卖钱包只影响 circ 分母，supply 口径天然免疫）

### T93 保护条件瘦身：删 flap 路由门+sybil 门，top2 块簇门→top2 持有人门（buy-v2 v47→v48 + buy-early-narrative v6→v7 + FA 新键 `top2HolderCircPct`；2026-10-29 BI/Meecot 迟买归因用户裁定「恐怕这些保护条件还要再进一步瘦身，不然真的没法搞了。sybil 门 直接去掉，tradesRouterPct 直接去掉，top2BundleClusterHoldCircPct 改为 top2 持有者的门」；阈值拍板 主 55/早期 65 承接；v52 起实跑。注：与戊段 T92（KYA 恢复轮询案）同日并行撞号，本案编号 T93）

- **驱动案一（BI/Binance Inu 0xa7ef3d3d483aab96228a331af89321ef38eb7777，flap 税币，整段行情 25s 走完）**：rating=3 +4.4s 就绪（leadMs=22.6s 全耗在条件门等待）→ binder=flap 路由门 `(platform != 'flap' OR tradesRouterPct >= 30)` **独拦 12s**（GMGN 聚合路由份额 +20s 才过 30%——路由主导盘的占比爬坡是结构性慢变量）+ top2 块簇门最后收口（+25s，一号买家 0.99 BNB 顶门上；重放 at-fire DEMOTED=DB sender 回填偏差形状，OBSERVE live 轨迹佐证）→ fire=+27s 买在顶部右侧 2.194e-8（反事实 +17s @1.476e-8 价差 +48.6%，ΔF=+0.000849），11.6s 后 -68% 止损——快速事件票的门时间常数（routerPct/holders 积累速度）与行情节奏不匹配的典型形状
- **驱动案二（Meecot 0x8671d681ee38039892bbad010b89813fb25e7777，flap，同名三连发之一）**：rating=3 +4.4s 就绪 leadMs=179s，长杆=sybil 大簇门——OBSERVE 轨迹 sybil=100(+13s)→77.3(+73s)→66.4(+133s)→**59(+183.5s 擦线 1 点过 60 门 fire)**，其余门 +31s 起已全真；期间盘整卖潮把净买窗（nBLW 48→16/nBSW 94→32）与 slope 打翻负、fire 前一瞬恢复（nBSW 91.9）；反事实 +31s @6.64e-9 vs fire 9.65e-9（ΔF=+0.0033），两段 episode 全亏（-38%/-33%）——**sybil 高位票本身就是关联簇拉盘形状，等散户稀释 150s 换来的仍是接顶**（T89 35→60 放宽后 sybil 未退场，只是拦的票变少）
- **三处瘦身（两腿同款）**：①删 ` AND (platform != 'flap' OR tradesRouterPct >= 30)` ②删 ` AND sybilClusterHolderCircPct < 60` ③`top2BundleClusterHoldCircPct < 55/65` → `top2HolderCircPct < 55/65`（阈值承接）。**三键全部退为纯观察键**（FA 照算、roster loader 不动、OBSERVE/signal metadata 照落——同 T91 删门留键先例；sybil 扫描建库链路 `scan-sybil-clusters` 不动）
- **新键 `top2HolderCircPct` 口径**：前两大净持仓**合计** ÷ 同一 `_circDen`（T91a max(circ,Σ正净)）×100——与 top1HolderCircPct 同口径同分母；原料复用 top20 降序前缀 `_nA/_nB`（只收正净 `v<=0 continue` → 恒 ≥ top1、恒 ≤100 恒等式天然成立）；<2 个正持有人退化=top1 值（bundle top2「不足两块退化 top1」同款语义）；0=有证据零值非 null；净卖者自然出局。**与块簇门语义差（换轴非微调）**：块簇门按「块」聚合并集去重（同块 4 钱包等额簇=全簇合计 100 拦），持有人门只看前两大（同形状 (10+10)/40=50 放）；反向跨块复买囤筹两门同拦（wallet 域聚合力天然在，单测 C4）
- **交付**：FA `top2HolderCircPct` 计算+发射（FactorBuilder 快照白名单透传）+ `_test_top2_holder_circ.cjs`（24 断言：公式精确值/巨鲸+二号仍拦/★块簇 vs 持有人口径分离反证/退化与负净出局/T91a 孙权形状 ≤100 反证/乱序 parity/探针/快照透传/源码锁/ConditionEvaluator 55/65 直评）+ `bump-t93-protect-slim.cjs`（删除段恰一次+换名源段恰一次+三旧键零残留+platform 子句零残留+KEEP 兄弟门锚定+trigger/gmgn/maxExecutions=2 不动锚）+ `create-v52.cjs`（克隆 v51 d41b9c29 唯一变量=两买腿 ←库 v48/v7 copy-in）
- **观察点**：①触发率与买点提前量（BI/Meecot 类快速事件票的三门等待形状应消失）②对倒/sybil 票漏拦面（top1<35+top2Holder 55/65+跟单/著名名单四门接棒；sybil 观察键照落可后验）③flap 路由盘无 router 门后的亏损分布（T70 立门动机=flap GMGN 路由盘质量差，但占比是慢变量在秒级行情里只剩拖慢）④top2Holder 阈值 55/65 的实际拦截分布（恒 ≥ top1=35，两者兼拦=单户垄断形状；OBSERVE 帧分布后验再调）

### T91 集中度族瘦身 + 流通分母口径修复（buy-v2 v46→v47 + buy-early-narrative v5→v6 + FA 分母 max 修法；2026-10-28 孙权 0x3b1b…7777 top3=114% 案用户裁定「便宜门只保留 top1 top2 集中度条件吧。但无论如何一个，都要解决大于 100 的问题」；v51 起实跑）
- **驱动案（孙权 0x3b1b28cf8e4ba5699670b5628691a3f9e5577777，flap 税币 taxToken:true，14:20:36 创建）163s 成交延迟归因**：叙事 14:20:48 完成（age=12s 单轮 high，`leadMs=162s`=叙事领先买点的量非耗时——初判「叙事轮次在等」系归因错误）；便宜门（净买/mcap 窗/routerPct/人气 AND/tradeCount）14:20:50 全过；top1 14:20:38 早过；**bundle<35 与 top3<75 拖到 14:23:17 才过（161s 最后收口门）**→ BUY 14:23:31 mcap 17.0（OBSERVE 帧序列：14:22:56 mcap=6.25 → 14:23:31 mcap=17.0 拉升段过门，买贵 ~63%）
- **top3=114%>100 病根**：flap 税币零买入纯卖出钱包（初始筹码/税币接收方 40 个，Σ−226M≈22.6% 供给：Sell 事件在、Buy 事件永无）把 `_circTokens`=Σ买−Σ卖 压到低于真实在外筹码 → 所有 ÷circ 键（top1/copy/famous/sybil/bundle 三门/top2/top3/even）系统性虚高偏严——OBSERVE 帧 top3 序列 91.8→**114（14:21:51，signals 页所见帧）**→87.2→BUY 时 48.5
- **T91a 分母修法（FA `FourMemeFactorAggregator`）**：全部 ÷circ 键分母统一 `max(_circTokens, Σ正净持仓)`——恒等式：分子只计正净持仓（top1/名单族/块簇并集/even 并集 ⊆ Σ正）→ 分母取 max 后**恒 ≤100**；正常票（无纯卖钱包）Σnet(买入钱包)=circ ⇒ Σ正 ≤ circ ⇒ max 恒取 circ=**逐输入 bit 不变**（four.meme 全量历史键值零扰动）；读取点单趟求和（`_bundleClusterFactors` 签名扩第三参 `circDen`，scan-bundle-clusters 直调点同步）；写点零改动。修正分母重放孙权：top3 age=12s 即 <75、top2 14:21:07、bundle 14:21:54——**163s gap 几乎全是口径虚高假拦截**
- **T91b 条件瘦身**：两买腿删 `bundleClusterHoldCircPct`（35/45）与 `top3BundleClusterHoldCircPct`（75/85）两门，留 `top1HolderCircPct < 35` + `top2BundleClusterHoldCircPct < 55/65`（top3 恒 ≥ top2 ≥ top1 共线性高、边际拦截价值小；top1/top2+名单门四道仍在）。T67/T68 两门退役留档
- **交付**：`bump-t91-concentration-slim.cjs`（删除段恰一次+删后零残留+KEEP 兄弟门锚定+T89/T90 形状锚）+ `create-v51.cjs`（克隆 v50 ced5d5a9 唯一变量=两买腿 ←库 v47/v6 copy-in）+ `_test_circ_denominator_cap.cjs`（孙权现场反证/正常票 bit 不变/负净抵扣/全清仓零值/混合恒等式扫描/乱序 parity/源码锁七组 19 断言；既有 bundle/even 测试源码锁同步新签名）；FA 改动点=`_buildFactorMap` 分母入口+`_bundleClusterFactors` 五处分母位+top1/copy/famous/sybil 四处
- **观察点**：①孙权类税币票买点提前量（拦截窗消失）②删两门后对倒票漏拦面（top1/top2/名单门接棒，T74 even 观察键仍在）③÷circ 键 >100 是否绝迹（恒等式保证，OBSERVE 帧抽查）

### T90 人气门 OR→AND（buy-v2 v45→v46 + buy-early-narrative v4→v5 同批；2026-10-28 用户裁定「买入量/持有者必须改为与的关系，防止前期就很少的人刷量，或者多钱包极小量买入；强势臂同样至少需要一个与条件，这两个必须都满足基础要求」；v50 `ced5d5a9` 14:55 UTC 起实跑）
- **两腿改动（阈值拍板）**：主腿 `(buyVolumeBnb >= 1.25 OR holders >= 10)` → `(buyVolumeBnb >= 1.25 AND holders >= 10)`（阈值原值直接 AND）；早期臂 `(buyVolumeBnb >= 0.25 OR holders >= 4)` → `(buyVolumeBnb >= 0.25 AND holders >= 5)`（人臂 +1）。其余门/sybil 60/bundler 100/maxExecutions=2 承 T89 不动
- **分界分析（`tmp-pop-and-gate-analysis.cjs`，182 跑，样本=10d 叙事通过池 rating high|mid stride4 → 127 活跃：dead 全史 buyB<3 共 58 / mid 3-10 共 34 / alive ≥10 共 35）**：①600s 时点死票 buyB p50=1.35/holders p50=8，活票 buyB p50=14.46/holders p50=62——死/活分界带 ≈buyB 2 / holders 10-18；②早期臂 OR(0.25|4) 下死票 **100% 过门**（52/58 首达标帧=「量到 0.25 而人 <4」单钱包/寡头刷量形状——用户担心形状实证）；AND(0.25&4) 死票 91%、**AND(0.25&5) 83%**，mid/alive 100% 不动；③主腿 OR(1.25|10) 死票 57%/mid 97%/alive 66%；AND(1.25&10) 死票 33%/alive 63%（活票损失 3pp）；主腿 OR 过门死票 23/33=buyB≥1.25 但 holders<10（量到人不到）
- **交付**：`bump-t90-pop-and.cjs`（OR/AND 子串恰一次防呆+KEEP_SEGS 兄弟门锚定+T89 形状锚）+ `create-v50.cjs`（克隆 v49 596bfb92 唯一变量=两买腿 condition ←库 v46/v5 copy-in；库-实验 gmgn/trigger 逐字一致+条件除人气门段外逐字一致防线）；停 v49 前零仓确认（兔咯咯 0x7b18…7777 已被引擎 14:45:49 自动全清 -28%，孙权 0x3b1b…7777 早全平）→ v50 `ced5d5a9-6d24-49b2-80bd-5fbb069a81ec` 起跑 0 ERROR，两条 AND 串装载确认
- **换车插曲（182 部署防线实证）**：首跳 `git pull` 被本地未跟踪同名分析脚本挡道静默失败（`tail -1` 吞了 error）——重跑显错后删除再拉成功；教训=pull 后必须 `git log` 核对 HEAD 到位再跑下游脚本
- **观察点**：①触发率变化（v49 短跑 14:20-14:55 为对照段；主腿死票 57%→33% 拦截面、早期 100%→83%）②被拦票结局抽样（新拦的 OR 过 AND 不过票是死票还是被误伤活票——矩阵说 3pp 损失，实盘验证）③刷量形状是否再现（量到人不到首达标帧应消失）

### T89 门放宽三处 + 二次入场 maxExecutions 1→2（buy-v2 v44→v45 + buy-early-narrative v3→v4 同批；2026-10-28 用户裁定「叙事通过的票无人问津占大多数，流动性非常不好，条件明显偏严格，导致买入的票在高位」；v49 `596bfb92` 14:20 UTC 起实跑）
- **四处改动（两腿同批）**：①人气门 ExSybil 键→原键 `(buyVolumeBnb >= 1.25 OR holders >= 10)`（用户澄清「就是 buyVolumeBnbExSybil/holdersExSybil 恢复回 buyVolumeBnb/holders」——纯键替换，OR 结构与阈值不动：主 1.25/10、早期 0.25/4；FA 两键常驻发射，ExSybil 键保留观察）②sybil 簇门 `sybilClusterHolderCircPct < 35 → < 60`（用户拍板 60；0 语义不变）③GMGN bundler 门 `<= 65 → <= 100`（用户拍板 100；10.7 豁免臂/issuer 分档门/C85 适用集保留）④`maxExecutions 1 → 2`（二次入场）
- **二次入场机制链（引擎零代码改动，纯策略字段）**：成交计数闸（StrategyEngine evaluate，per-token per-strategy）2 次后才封；持仓中 `status==='bought'` 不进买腿分支=单仓语义「买了没卖不会再买」；全清卖删卡账本（`_tokenCards.delete`）→ 再买满 3 卡（**卡牌总数 6 帽跨轮共享不变**——非每轮新 3 卡，累加制 cardTrade before/after）；completedPairs 轮次>0 走 `repeatBuyCheckCondition`（两腿未配=跳过 preBuy 检查不拦截）；GMGN repeat 轮同条件串照评。案发=**BATCOIN `0xd1459d41ff9651101ace78770e38f0508e557777`**：v47 首轮止损离场后被震荡拉起，卖后 77min 条件多次可满足但 maxExecutions=1 拦死
- **归因依据（v47 四票样本，tmp-buy-delay-attribution-v47）**：sybil 门 2/4 binder（Michistellar 独拦 36.4s/+4.5%）；蝙蝠币 0xc79a 滞后 267s 全在 GMGN bundler 层（114.3>65 ∧ mcap 13.15>10.7 豁免线，33 连拒等砸盘）；v48 全程零成交（起跑 2h trades=0）亦佐证触发面过窄
- **交付**：`bump-t89-gate-loosen.cjs`（四处旧形状恰一次防呆+兄弟门锚定+trigger 不动+maxExecutions===1 锚点+expectedVersion 乐观并发）+ `create-v49.cjs`（克隆 v48 f9c2ec74 换腿 v45/v4 三字段 copy-in：condition/gmgn/maxExecutions；库-实验=变更段替换后逐字一致防线）；v48 优雅停（2s 退出零仓）→ v49 `596bfb92-b07a-452e-b437-988db6e2438d` 起 14:20 UTC（引擎装载「买入 ×2」确认 maxExecutions 生效）
- **观察点**：①交易数量提升幅度（v48 零成交基线）与买点位置是否仍高位；②sybil 60/bundler 100 新拦截面——被拦票分布与误放对倒票（T72 反演「<35 是排除器非排序器」边界外移后的净效应）；③二次入场轮胜率（BATCOIN 形状震荡下车票 vs 死票二次接刀）；④人气门回原键=对倒票自拉自买重新计数进分子（ExSybil 当年的动机），与 bundle 三门（不动）的交叉防线是否足够

### T88 净买门全史臂断代换长窗 M=100 笔（tradesNetBuyRatio → tradesNetBuyRatioLongWin；三键改名 ShortWin/LongWin/ShortWinBnb；2026-10-28 用户两段裁定「全量买卖比我觉得没必要，还是为了检测一个趋势」+「先定 100 吧」）
- **裁定链**：用户提议全史键换窗口键+两窗改名（ShortWin/LongWin）并授权我定 M → 首版 M=300（数据最优档）→ 用户质疑「两个窗大小差异过大，不太合理」并要求拿**叙事分析通过的代币**回测 → 补第三套回放证实买点行为全档同帧（用户直觉成立）→ 用户拍板 **M=100**（20:100=5 倍配比）
- **键名三断代**：`tradesNetBuyRatio`（全史）删 → `tradesNetBuyRatioLongWin`（尾 `netBuyWinLongTrades`=100 笔）；`tradesNetBuyRatioWin` → `tradesNetBuyRatioShortWin`（尾 20 笔不变）；`tradesNetBuyWinBnb` → `tradesNetBuyShortWinBnb`（观察键）。OR 臂 `(tradesNetBuyRatioLongWin >= 40 OR tradesNetBuyRatioShortWin >= 40)`，**阈值 40 不动**。`tradesRouterPct` 刻意维持全史（路由占比无「砸盘拖低」形状，分子分母同源无时漂）。**null 语义断代**：环空=null fail-closed（旧全史键「全空=0」退役——`>=40` 门下等价恒 false）；尾窗全卖=-100 有证据零值；M>n 时长窗=全史值（中小票 bit 一致最小干预）；prune floor=max(短,100,32)
- **三套回放数据（182，tmp-nwin-long-scan/pool + tmp-nwin-narrative-pool）**：①fire 样本 302 已买票——首放行帧六档（50/80/100/150/200/300）**零扰动**；决策帧翻车面 15/5/**4**/2/2/0，翻车票全为「近期砸盘+长史强净比」的**第二波大赢家**（M=100 四票 0x8daaf48c/0xb1ab482264/0x55d32194cf/0x43abc54aa0 win100=14.8/−23.3/33.7/19.5，peak 235~487%，n=495~1485 长命票）——M 越小「死记忆」截得越狠；②全量池 208 活跃票——六档**纯新增=0**（换轨不创造新买点），n≥100 仅 72 票；③**叙事通过池**（用户质疑驱动补测）——10d high|mid 234 活跃（stride2，197 买点满足）**六档买点完全同帧**（早 0 晚 0）：tN 决策帧票龄中位 **7 笔**（p75=14），M≥票龄即=全史 → **M 实质=长命票记忆上限而非买点参数**，M=100 与 300 买点零差异，差异只在 n>100 的二波票
- **M=100 裁定依据**：配比直觉（5 倍）+③同帧实证零买点代价；已知接受代价=①的 4/302≈1.3% 长命二波票误拦（peak 200%+ 赢家）
- **交付**：FA（factorParams 长窗参数+`_netBuyWinFactors` 三键+floor 长窗入保底）+ FactorBuilder 快照白名单三键 + 单测四文件全绿（netbuy_window 44[新增 K/K2 长窗边界：150 笔密集流 50 卖滚出长窗→100、151 笔新卖 97.47 精确值/floor=100 不裁穿]/activity_window 43[floor=100 文案]/fa_early_trades 21[断代声明+M>n 序列 bit 一致]/fa_factors 35[49 键清单三新键]）；策略库 bump `bump-t88-netbuy-window.cjs`（buy-v2 v43→v44 + buy-early-narrative v2→v3，旧 OR 臂子串恰一次防呆+兄弟门锚定）；**v47→v48 换车**（copy-in 快照+旧键名配新 FA=三防线拒启 → 必须新建实验，不能原地改 config）
- **观察点**：①长命二波票（n>100 且 win100<40 但全史≥40）误拦面实跑频率与峰值分布——攒批后可议 M 上调或加「全史过线+短窗不塌」三臂；②ShortWin 放行票证据薄形状（`tradesNetBuyShortWinBnb` 过小，T87 观察点承继）；③重启自愈=重启后 M 笔内 LongWin 为「重启后史」（全史键同款已知形状，M 笔后恢复）

### T87 flap collector 盲期暂存白名单 + 净买窗换轨 N 笔尾窗（2026-10-28 0xdf7a5f8356ef771128e8bde49527409981c47777 案用户三问①③；commit ebe880e + 201f225）
- **案发**：0xdf7a（flap BNB 盘）09:12:14 Created、09:14:37 才首次进 FA——QuoteSet 持久映射 **362 万行惰性加载 ~2m53s**（触发点=启动后首个 logs 订阅确认帧，已是尽早点；耗时在加载本身），盲期内**全部 trade/graduation 暂存（含 BNB 盘）**，0xdf7a 家族三票恰创建于盲窗内 → +47% 涨幅盲区、叙事发起/买点整段推迟；用户三问①「叙事分析为何这么晚」②「中途为何不能买」（已答：fire 时已涨停帽/市值窗出带+涨后回撤门，非机制拒绝）③「10 秒窗口换交易数窗口吧，取一定数量的交易数量，否则慢热 10s 内无腥味」
- **修复①盲期白名单（ebe880e）**：本进程 Created 的 token（`_sessionCreatedTokens`）或实时 QuoteSet 已 apply 的 token（`_nonBnbQuoteTokens` 命中）计价当下即为链上真值（QuoteSet 事件与 trade 同订阅流、按链上 log 序必先于依赖它的 trade 到达）→ **即时处理不暂存**；历史票（重启前创建、映射未加载完）维持原暂存语义；decode 失败保守暂存。已知暴露面=QuoteSet tx 与 trade tx 间断连卡缝低概率形状，不加兜底（用户确认）。量级=flap 日创建数百票常驻数天仅百 KB 级。单测 `_test_flap_session_created_backfill_bypass` 34 断言（T9=0xdf7a 五连 tick 现场反证全程零暂存）+回归 watcher_quote_conversion 85/tick_buffer_watermark 73/embedded_collector_architecture 42
- **修复③净买窗换轨（201f225，T77 承继）**：FA `netBuyWinMs`(10000) → `netBuyWinTrades`(20)，`tradesNetBuyRatioWin`=**尾 N 笔**（到达序环尾）(Σ买−Σ卖)÷Σ买×100。**null 语义随换轨统一**：环空=null fail-closed；尾窗全卖=−100 有证据零值（T77「10s 零买=null」退役——慢热票 10s 内常无行情，时间窗 null 恰好掐掉目标形状：0xdf7a fire 帧 win10=−531.67 集中卖压 / win20=**82.05**）；`tradesNetBuyWinBnb`=尾窗买量观察键照旧。OR 臂条件串零改动（`tradesNetBuyRatioWin >= 40` 键名不变=23 策略零拒启）
- **N=20 裁定数据**（tmp-nwin-scan 318 fire 票 + tmp-nwin-pool 全量池 stride40 抽样 197 活跃票，均 182 跑）：fire 样本三值拆解——全史臂扛 273、10s 窗臂扛 **0**、win10=null 基数 0（被净比门拦的票无 signal 行不可见=选择偏差实证，fire 样本只能量回归不能量收益）；全量池——拦截面（现行放 N 版拦）全 N=0 零回归风险，新增面 N=20 peak p50 24.3%/peak≤0 仅 11% 最优，**add 帧全晚于 base 帧**=N 窗真实行为是砸盘后残余证据非提前量；两案票决策帧 N=20 最强（MUSK2028 87.1/0xdf7a 82.0）；**N=10 排除**（0xdf7a 决策帧 −531=尾窗恰含集中卖压段，笔数太少被单笔大卖主导）
- **实现细节**：读点 `_netBuyWinFactors(state)` 去 now 参数=零周期判定（asOf 推进读数不变）；裁剪 `_pruneActivityEvents` **环尾 floor=max(netBuyWinTrades,32) 笔永不裁**（`maxCut=evts.length−floor` 上限）——纯时间界会把稀疏票 N 窗证据裁穿（每 tick 裁头部后环恒剩 ~2×activityWinMs 行）；act\* 读点按 ts 过滤对滞留旧行天然不可见无损；复用 `_activityEvents` 事件环（求和交换律=defer 乱序回推无害）。单测 `_test_netbuy_window_factors` 重写 33 断言 + activity_window 43/fa_factors 35；**fa_factors 存量失败顺手收口**（stash 验证 main 同败）：T84（722cd8e）marketCap/fdv/peakMarketCapSinceLastBuy BNB 域断代漏登记豁免+entryMarketCap 白名单 48→49，契约由 _test_mcap_bnb_domain 锁定
- **观察点**：①N=20 放行票盯 `tradesNetBuyWinBnb`（尾窗买量过小=证据薄的形状是否成亏票主力）；②对倒放量形状（尾窗净比先回 40 的短暂正净流）是否需收紧——T77 同名观察点换轨后重开；③flap 盲区修复实跑验证=`sessionBypassDuringBackfill` 计数增长且新票 Created→首 tick 秒级

### T86b gang 全自动第二轮穷尽分析终局——毕业票 PCS/打新子空间市场否证，项目停止（2026-10-28 用户指令「你再分析一遍，尽最大努力，如果不行，就先停止项目了」→ 结论=全部子空间不成立，用户批准停止）
- **源码级复核（第一轮八条链攻击未破）**：gangfun/gang-launchpad 全源码逐行——`CurveLogic.sol` L169/L281 buy/sell 全查 `_requireAgent(c, trader)` **无豁免臂**（「issuer 豁免」是 Four.meme protocol=2004 特性 gang 没有）；`buyFor/sellFor` 走 `_forTrader` 只许 listed router+`trader==tx.origin`；`FairLogic` create 查当前 gate/mint 查快照 gate/withdraw 无门但份额=pad 内部记账不可转；链上实测 `agentGateEnabled()`（selector 0x4753600b）V3/V2 pad 均=true；V2/Soft/U/S pad 停止新创建（CLI help 原文）=存量市场无流量
- **毕业票 PCS 空间（第二轮唯一技术面突破）→ 市场面否证**：毕业票在公开 AMM（PCS V2 router），**EOA 直签不需要 .ai/BAW/GangRouter，全自动零技术障碍**（引擎 graduated_pcs_routing 分支可复用）——但 182 实测回放（/tmp/graduated-pcs-replay.json）：V3 track 全历史毕业票仅 **3 张**（GBOT/AGORA/TICK，≈3-4 张/天）；轨迹无稳定形态（GBOT 5m 0.90→0.67 活跃 12min 死透；AGORA 5m 冲 1.86→1h 0.86 全回吐；TICK 慢牛 2.3x 但 1h -25% 洗盘=div 100 持有分红型）；**swapBack 结构性持续卖压**（毕业 unsold token 按块预算卖回池 ~1M tokens/block，卖/买笔数比 1.5-1.6x 恒逆风）；池深 14-23 BNB；完美捕获 10-20% 的绝对收益上限 ≈ **0.01-0.02 BNB/天（$7-14/day）**——工程投入不成比例
- **打新（fair mint）子空间彻底否证**：21 条 sale 17 minting 滞留/4 launched（**完成率 ~19%**，81% 资金只能 withdraw 保本+gas）；FairLogic L315-316 migrate 无扣费全额进池（10000×sharePrice+LP_SUPPLY 5 亿枚）→ **PCS 首价≡mint 成本价（比值恒 1.0）无结构性价差**；launch 后相对 mint 成本 **4/4 全面破发**（Gangstar now 0.51/杠 0.80[5m 冲 6.22→1h 0.47 腰斩=抢首块者即砸盘者]/MYT-a 0.26/MYT-b 0.39），抢筹者卖/买比 1.7-3.9x 结构性集体出逃——mint 自动+launch 后任何时点卖出=负期望
- **其余路径快速排除**：曲线期「BAW 买入持有到毕业再 PCS 卖」=接 92.6% 纯互割全程阴跌；曲线期 token 锁仓不可转（`pullFor` 仅锁仓 token）退出唯一路径=pad.sell 查 .ai；poolSell requireConfirmation 即使自动也已无意义（毕业票市场否证在先）
- **终局裁定（plan 批准）**：gang 全自动所有子空间不成立，**项目停止**。gang-live-v1 `0bf223e5` 已于 07:59 UTC 停妥（status=stopped/零持仓/试单 8 笔闭环留行）；gang 引擎/collector/GangBawTrader/单测全部留档不删（官方 `setAgentGate(false)` 关门或开放 Agent ID 代注册即可翻案复用——观察哨不建，翻案条件记录在案届时一轮 getLogs 即可确认）；four.meme/flap 主战场不受影响
- 教训：**平台接入前先算市场账**——gang 全链路技术投入（采集/虚拟/回测/BAW 半自动 live/EOA 考察）前置，而「供给量×可捕获利润×全自动可行性」三轴的市场账在第二轮才算清；技术上可行的子空间（毕业票 PCS EOA 直签）市场上限 $7-14/day 不足以支撑工程。翻案三条件（gate 关/代注册/GangRouter 加曲线 sell）任一落地时先重算市场账再谈工程

### T86 gang 创建即买半自动否证 + EOA 全自动终局判定——.ai 门不可绕（2026-10-28 用户指令「必须搞定全自动交易，否则这个事情只能停」；结论=EOA 直签路线死路，三选一待裁定）
- **创建即买实跑否证（策略侧定案）**：半自动通道（买自动/卖 App 确认）下 E2 创建即买不成立——三票实测同批对比 **0s 买入 +11.77% / +5s +2.72% / +22s -2.24%**，利润窗口 <5s 而 App 确认分钟级=结构性不成立；持仓已全部清仓（T2/T3/GFIRST 卖出闭环，HONK 粉尘跳过）。曲线票卖出**恒 PENDING_CONFIRMATION**（3/3 稳定，与金额/pad/时间窗无关；abnormalTxnHandling 无全放行档）
- **requireConfirmation 判定机制（external-sign.md 补齐）**：baw 后端风控对 calldata 知识库判定——经 GangRouter（白名单合作合约）的买=自动 BROADCASTED；pad.sell 直调=medium_risk 须确认。**GangRouter 刻意无曲线 sell 入口**（头注明示 sellFor/withdrawFor only for listed aggregators）=结构性差异绕不开
- **EOA 直签路线证据链（八条全闭合）**：①claim 落点=BAW 地址**不可选**（官方 FAQ 原文「claim tx from that wallet」——五步全在 App 内）；②soulbound **Non-transferable**+One ID per user（nobody88.ai 已绑 BAW）；③registry.register 需 Binance 后端 signer `0x457C…5882` EIP-712 签名，无公开 API；④BAW sign-message 可签任意 EIP-712 但签名者=BAW MPC key≠后端 signer 不被接受；⑤adminRegister 被官方自定性 **backdoor**（agent-id-monitor README critical 事故级）；⑥**链上全历史扫描**：registry 部署块 127950748（~2026-10-08）至 130255537 共 230 万块 **127,160 条 mint，抽样 59 笔全部 tx.from==to 零代铸形状**（工具 182 /tmp/tmp-agentid-mint-full.cjs v2：网络重试+checkpoint 续跑；v1 死于瞬时网络错静默退出教训）；⑦BAW MPC 密钥不可导出+官方 CLI 零私钥路径；⑧**Agent ID 体系横跨 Four.meme（protocol=2004）与 gang 同 registry `0x60B9…022F` 同 1B/10M 帽**=Binance 级身份层非 gang 单平台问题；issuer 豁免只救「发行者卖自己的票」不解决跟单买
- **EOA trader 设计输入已齐（.ai 打通即可开工）**：V3 买=GangRouter.v3BuyBNB 单 tx（wrap→approve→buyFor→残余 unwrap 全在一个 tx，无需预 approve）；V3 卖=直调 pad sell（approve pad，WNB 到手）；V2=WBNB approve V2 pad+buy/sell；pad Registry previewBuy/previewSell 可作 L1；NonceManager 复用+余额差法实收
- **观察点（官方放开即翻案）**：①`agentGateEnabled` 开关——`setAgentGate(bool,address) onlyOwner`（owner=48h Timelock→Safe），gate 关闭时 EOA 直调 pad 自由（router 反 revert RouterNeedsGate），可挂 setAgentGate 事件监控观察哨；②GangRouter 若未来加曲线 sell 入口且风控按「入口白名单」放行→半自动变全自动（poolSell 的 requireConfirmation 判定未实测——模拟 revert 拿不到风控字段，须真金 0.002 BNB 买毕业票实测，留用户裁定）；③毕业迁 PCS 后（rankType 30）任何 EOA 可交易但利润窗口已过
- **三选一待裁定**：a. 等官方渠道/开关（观察哨可选）；b. 二号 Binance 账号+BAW 仍半自动（不解决问题）；c. 项目停

### T85 早期叙事臂 bundle 三门放宽 +10（2026-10-28 用户直接指令「bundleClusterHoldCircPct < 35 AND top2BundleClusterHoldCircPct < 55 AND top3BundleClusterHoldCircPct < 75 改为 … < 45 … < 65 … < 85」；库 buy-early-narrative v1→v2 + create-v47，待用户确认后换车）
- **背景（T84 余留项收口）**：早期臂回放 +0.0328/119 票是**乐观上界——bundle 三门未计**（tmp-early-narrative-arm-replay 未算三门；T84 观察点①已记「实跑更严」）。三门阈值 35/55/75 原为主腿 4.7-27 全带池标定（T1/T67/T68 三案：BITCAT/AIFLY/邪恶卡皮，票池含成熟期分散盘）；早期臂 6.0-6.7 BNB 带票龄 <600s、买家基数小，集中度天然更高——原阈值对该带偏紧，放宽 +10=向回放口径（三门未计）收回偏移
- **裁定与形状**：仅早期臂（库 `buy-early-narrative` 独立条目）三门各 +10：`bundleClusterHoldCircPct < 45 / top2 < 65 / top3 < 85`；**主腿 buy-v2 v43 维持 35/55/75 不动**=两带同键分歧的天然 A/B 对照。其余门/rating 2|3/600s 窗/6.0-6.7 带/承接 0.25/4/净买 40/top1 35/copy 20/famous 15/sybil 35/flap router/崩盘双门全部不动
- **已知放行形状（诚实记录）**：三门原为 T67（AIFLY top2=57.2）/T68（邪恶卡皮 top3=77.8）两对倒案所立——新阈值 65/85 下**两案票 fire 形状均放行**（57.2<65、77.8<85；top1 门两案本就过）。邪恶卡皮在早期臂回放中即输家（-35%，被 600s 止损兜住）——放宽=接受早期带内由 600s 止损/protect20/27 上位离场兜底对倒形状，代价待实跑分布裁定
- **实现链**：`bump-buy-early-narrative-v2.cjs`（v1→v2：三子串各恰一次替换，13 兄弟门+top1/sybil `< 35` 键名区分防误伤锚定，gmgn 10.7 臂/trigger/cards 3 防呆）；`create-v47.cjs`（克隆 v46 `6581c288`，唯一变量=买腿[1] condition ← 库 v2 copy-in，libraryRefs buy-early-narrative 1→2；库/实验 gmgn+trigger 逐字一致+「v2 条件=源条件仅三门段差异」防漂移断言）。**copy-in 红线**：v46 在跑持 v1 快照，生效须停 v46→建 v47→启 v47 同批（重启前持仓确认卡账本净额口径）
- 单测：无新机制（纯条件串阈值变更，FA 因子与评估器既有形状）；防线=脚本断言+三防线未知因子检查不涉新键
- **观察点**：①放宽后早期臂触发率 vs 回放 ~6%（三门收紧差收窄）；②三门放行的对倒形状亏损频次（-35% 级止损兜底出现率）；③主腿 35/55/75 对照臂分歧（同键异阈的自然实验）

### T84 早期叙事臂 + 市值量纲全局 BNB 切换 + entryMarketCap 入场锚（2026-10-28 用户三裁定「可以按照你的方案试试，把这个买入策略加上……两个买入策略，一共 6 张卡，每次买入 3 张卡。卖腿按照你的思路调整……市值都是用的美金……建议全部换成 BNB 市值」；库 buy-v2 v43 + buy-early-narrative v1 + create-v46，待 virtual 验证后换车）
- **回放依据（scripts/tmp-early-narrative-arm-replay.cjs，182 跑 8 天 2599 叙事通过票）**：v3 矩阵最优 g3-hiBand×e1=市值带收窄 4500-5000 USD（BNB 域 6.0-6.7）+ 时间止损 600s → 119 票净 +0.0328 BNB、胜率 18%、+13.8%/票（v2 的 +7.5% 翻倍；九天全正；对照同期 live 实际成交 -0.0285）。门验证两结论：**可松承接量门**（0.25/4→0.10/2 零增益零损失=门本不构成约束）、**不可松净买质量门**（40→25 有害，放进来的是卖压票）。4000-4500 USD 死亡带（46 张非断流票仅 1 赢家）→ 带收窄至 4500-5000；断流死亡票占全池亏损 38%（hc90 折价敏感性≈无损）；stop600>stop900、mcapExit 2 万优于 4 万。买入窗口真实且快：passAt→fire p50=24s（C84 不变量「发起门量级<买门量级」保证分析先于主腿可满足，中间即窗口）
- **市值量纲切换（甲）**：FA `marketCap`/`fdv`/`peakMarketCapSinceLastBuy` 三键 USD 域（×lastImpliedBnbUsd）→ BNB 域（priceBnb×totalSupply）——BNB 价 731-745 波动使 USD 阈值漂移 ±2%；观察信号默认阈值 12000→16。**附带收益**：price_usd 缺失/为 0 时 USD 域恒 0/死臂，新域免疫（单测 B 段反证）。阈值换算（bnbUsd≈745）：buy-v2 带 3500/20000→4.7/27；T82 gmgn 豁免臂 8000→10.7；P4 清仓带 3500-4000→4.7-5.4；<3500 地板→4.7；T80 三档 6000/10000/20000→8.1/13.4/27；T79 地板 5500→7.4；观察信号 v44 显式 20000→27。**上线红线**：旧 USD 数字配新 BNB 域因子=市值门恒死，库条目/实验快照/进程代码必须同批
- **entryMarketCap 入场锚（乙，零新引擎机制——全落 FA setBuyState 生命周期）**：首买 fire 价口径市值（anchorBnb×totalSupply，BNB 域）记入 pos；**补买不覆盖**（臂身份=首买锚定，clearBuyState 全清重置）；锚/总量缺失→null fail-closed（豁免臂 `>=X` 恒 false=原腿照管、专属臂 `<X` 恒 false=不触发，两侧退回现行卖腿保护）；重启恢复继承 buyPriceBnb「重启后首价近似」语义；`getHolderFactors` 同源输出+FactorBuilder 快照白名单透传+getFactorKeys 探针自动收键（未知因子三防线自动认得）
- **卖腿适配（丙，v46=18→21 腿）**：T79 地板（10s 冻结）与流动性衰竭腿（120s+buyVolumeBnb<2）对早期仓=买完就卖 → 两腿加 `AND (entryMarketCap >= 7.4 OR realHoldDuration > 1800)`（1800s 后地板回归兜底）；P4 清仓带（4.7-5.4）与 <4.7 地板**刻意不豁免**=深度坠落保护。新增三条早期臂专属腿（`entryMarketCap < 7.4` 域限定）：27 上位离场（mcap_exit 全清）/ protect20（曾 +20% 回落≤0 全清）/ 600s 止损（10min 无利润全清）
- **6 卡制（丁）**：主腿 buy-v2 cards 4→3 + 早期臂 cards 3（两腿共 6 卡、每腿每次买 3 卡=0.006 BNB/腿 fire；回放口径 0.002/票，仓位 3 倍化后滑点冲击待 virtual 观察点）
- 单测：`_test_mcap_bnb_domain.cjs` 14 断言（精确公式/price_usd 扰动恒等/bnbUsd=0 免疫反证/fdv 镜像/峰值 BNB 域/源码禁 bnbUsd 乘子防复活）+ `_test_entry_market_cap.cjs` 28 断言（首买锚/补买不覆盖双向/全清重置/null fail-closed/T79 豁免 7 臂真值表/专属腿 10 臂真值表/快照透传）；观察信号缺省断言 12000→16 同步；setBuyChange 相关存量 6 件零回归
- **部署序（copy-in 红线）**：182 pull → bump-buy-v2-v42（T82 臂）→ bump-buy-v2-v43（BNB+cards3）→ create-buy-early-narrative-v1 → create-v46（克隆 v44 重建买腿+卖腿换算+obs 27）→ create-v46-virtual 验证轮（run-engine 直跑）→ 人工核对后停 v44 启 v46（重启前持仓确认）。**v44 在跑进程持旧代码+旧 USD 快照=自洽，窗口期不得单独重启 v44**
- **观察点**：①早期臂实跑触发率（回放 6%≈15 票/天；bundle 三门回放未计=实跑更严）；②0.006 BNB 单腿 fire 的滑点；③entryMarketCap 重启近似对豁免臂的漂移（重启后首价≠首买价）；④null 锚仓退通用腿的分布；⑤mid 评级占比（回放 9 票 +0.0008 无贡献不推翻用户裁定）
- **【撤臂】2026-10-29 用户指令整腿删除（「触发太少了，没有啥用」；随 v64 同批生效，库 buy-early-narrative v10 条目留档可复挂，refs/腿 3→2、P2 通道关闭）**：撤前实跑核查（v46 起 1.3 天，P2 归属=strategy_signals `metadata.strategyName='买入策略 P2'`；BNB 口径 buy→input_amount/sell→output_amount）：**27 信号/24 成交 round，净 -0.0289 BNB、胜率 3/24=12.5%**——唯一像样赢单 0x4a4417ad…7777 +0.0045（T105 对拍同款赢单，ExSniper 门亦不拦），死仓 -0.006 ×3（0xac1a6fc5/0x3b942497/0x80b81993）。观察点①（回放 6%≈15 票/天）实跑远低于回放且净亏=触发少且亏，撤得有数据支撑；②滑点/③锚漂移/⑤mid 占比随撤臂终结；④通用腿退路=卖腿族照常兜底。早期带（mcap 6.0-6.7）票此后唯一通道=P1·首买腿（4.7-27 带覆盖）。
### T83 gang live 通道全链打通——GangBawTrader 半自动 + trailing -5% 卖腿（2026-10-28 用户裁定「直接使用 trailing -5%（30min 超时），直接实盘……Trader 使用 Gang 特有的，WSS 只订阅 Gang 相关的事件」）
- **卖腿数据定论（裁定依据）**：72h getLogs /378 WNB 票/0.002 BNB 同批对拍——E2 trailing -5%@30min **+22.27%**（胜率 89.2%、中位 +16.94%）vs 固定 5min +13.58% vs 固定止盈 +20% +12.89%；回撤挡单调递增（-5>-10>-15>-20>-30，无「震出后二次冲高」形状）；30min 超时≈6h（22.27 vs 22.15）。机理=gang 出生冲量市场（到峰中位 12s、峰值中位 ×1.30、峰后长尾阴跌不回头），trailing 出场点=峰值×0.95 远优于 5min 时点价
- **通道架构**：trader=`GangBawTrader`（不 extends BaseTrader——签名链全在官方 gang CLI+Binance App 侧）：两段式 preview→requestId→execute；买全自动 BROADCASTED（V2 `gang buy --bnb` 分步 wrap-bnb→approve-quote / V3 `gang v3 buy --amount` 直付）；卖恒 medium_risk→PENDING_CONFIRMATION→Telegram 告警+轮询 `baw wallet tx-history`（300s 上限，超时告警「勿再确认旧单」防迟到确认双卖）。**防双买/双卖状态机**：execute 状态未知/回执超时→`_unresolved` 锁同 token 拒绝后续（绝不自动重发，`_syncHoldings` 余额差对账接盘链上事实）；reverted=终态确定解锁；expired requestId 重跑 preview 恰一次；单飞行队列串行（BAW 外部状态机）。卖出到账 **WNB（WBNB ERC20）非 native BNB**——实收=WNB balanceOf 差（gas 从 native 扣不混入，比 EOA 余额差法少一步补偿）
- **引擎接线**：BAW 第三形态钱包（address-only 无 privateKey，仅 gang 放行）；`_liveTraderTypeFor('gang')='gang'`；preflightReject 分流（V2 1% 帽 `expectRefund≠0` 拒单不计买入熔断——非 token 买不进是金额形状问题）；**毕业票不路由 PCS**（BAW 无 EOA 签名链，`_ensurePcsTrader` 读 privateKey 必炸）——`_graduatedManualIntercept` 钩子三处拦截（自动卖/手工卖/上游 graduatedManual 分流不计卖熔断+长冷却 30min 告警去重）；web 三防线解除+BAW 第四源（address-only 仅 gang 放行）+liveDefaults 查表 gangWs
- **策略库条目**（deploy-gang-live-strategies.cjs，182 跑 --commit）：`gang-genesis-buy`（`currentPrice > 0 AND tokenAgeSec < 60`，裸条件腿=叙事链路整机零激活——buy-v2 的 narrativeRating 腿对 gang 恒 miss 永不买；maxExecutions=1、cards=1 × perCardBNB=0.002 试单额度）+ `gang-trail-exit`（`drawdownFromHighestSinceLastBuy <= -5 OR holdDuration >= 1800`，cards='all' 全清；**bypassDebounce=true**：gang 曲线价=纯函数（Q=Q0+dw4）无 tick=价格真冻结，等 tick 确认无意义+App 确认是分钟级人在环，与现行「卖腿 bypass=false」裁定的 AMM 快照失真语境刻意不同）；实验级 stopLoss {priceStopPercent:-50, scanIntervalSec:30} 断流兜底
- 单测：`_test_gang_baw_trader.cjs` 47 断言（防双买反证=状态未知后零新 CLI 调用+序列锁定）+ `_test_gang_live_wiring.cjs` 25 断言（毕业拦截行为级 throw 桩=绝不调 _ensurePcsTrader）+ `_test_gang_architecture.cjs` E 项反转 33 断言；受影响存量单测 6 件零破坏
- **观察点（首日）**：PENDING→confirmed 确认延迟分布；CLI 失败率；devMode 续期（`baw wallet settings` 日检）；1% 帽命中（0.002 不应触）；首笔买卖闭环 txHash+`_syncHoldings` 对账 diff；确认超时后旧单滞留 App 双卖风险；trailing 实盘 vs 模拟对拍

### T82 GMGN bundler 门 mcap 早期豁免臂——分母个位数段 ratio 是采样噪声（0xa44e…7777 案，2026-10-28 用户裁定「如果价格小于 8K 就豁免一下这个条件」；库 buy-v2 v42 + create-v45，待 v45 上线生效）
- **案发路径**：v44 `5be4c248` signals 页 0xa44ef3ea…7777（event:E）`gmgnBundlerWalletRatio` 出现 **>100 值**（111.1/166.7）。归因：ratio=`bundler_wallets/top_wallets×100` 直出 GMGN `wallet_tags_stat`（`risk-fields.js` 提取→`mapGmgnRiskFactors` 映射），**分子分母不是子集/全集关系**——GMGN 不保证 bundler≤top；39 个 BUY 信号值序列 58.8→66.7→71.4→90.9→100→111.1→166.7 反推全为小整数分数（10/17→2/3→5/7→10/11→n/n→10/9→**5/3**），分母个位数到十几=超早期标签统计窗口极小，一两个标签变动即 ±30pp 跳变。**超早期读数=采样噪声的机制化承认**：同盘 3min 内 58.8→166.7 剧变本身证明该窗口的值无判定力（首评 58.8 恰过门买入 -22%，40s 后 66.7 起锁死=两读数都只是噪声抽样）
- **裁定与形状**：市值 <8000 USD（严格小于）时豁免 bundler 门——`(marketCap < 8000 OR gmgnBundlerWalletRatio <= 65) AND (原 narrativeCategory/issuer 分档门不动)`。**豁免只盖 bundler 门**：serial issuer 分档门与市值无关不被牵连放行（mcap<8K + project + issuer=6 仍拒，单测锁定）。marketCap=FA fire 因子表 USD 市值（观察信号同源键），引擎经 buyContext 第三键透传（T76 buyContext 加键，与 buyWallets/buyVolumeBnb 共存互不污染）、回测 context 直并同刻同源（重放=fire 时刻真值无穿越）；**null=市值证据缺失不豁免**（豁免门保守方向——ConditionEvaluator 对 null 比较恒 false 天然落地，与 famous/sybil 拦截门「名单缺失恒 0 放行」刻意相反）；covered=0 fail-open 放行语义不变（API 不可用优先于一切门）
- **实现链**：`GmgnRiskCheckService` 键集+`marketCap`（27→28 键，loadStrategies/validateLegs 三防线自动认得）+checkAndEvaluate buyContext.marketCap 并入（`typeof number` 才收，旧形状不带键=null 照拒）；引擎/回测双向透传挂点各一处；库 `bump-buy-v2-v42.cjs`（唯一变量=gmgn 串整串替换，fire/trigger/兄弟门防呆锚定）；实验 `create-v45.cjs`（克隆 v44 5be4c248，唯一变量=gmgn 串←库 v42 copy-in，libraryRefs 41→42）。（2026-10-28 注：create-v45.cjs 已删——T84 v43/v46 以 10.7 BNB 形状吸收该豁免臂实跑，v45 编号未使用，库 v42 行留档）
- 单测：`_test_gmgn_check_layer.cjs` G 段 15 断言（7500 放/7999.9 放/**8000 恰好拒**（严格 <）/9000 拒/null 不豁免/project+issuer=6 仍拒/58.8 与 166.7 在 <8K 段等价放行=案发现场反证/covered=0 fail-open 不变/checkAndEvaluate 透传三形状/T76 注意力键共存/存量条件串零影响/键集/源码口径双向）78/0；`_test_gmgn_wallet_stats_layer.cjs` A3 键计数 27→28 同步 19/0
- **观察点**：豁免放行票的 bundler 真值分布（≥8K 后是否被原门接住）；与早期叙事臂（mcap 3500-5000）叠加的进场前置量变化

### T78 evenCluster amountKey 四位舍入——历史回放反证 6 位严格键对案票恒 0（2026-10-27，用户裁定「增加的特征，可以利用历史数据算一下值」直接救回 T74 键）
- **案发路径**：T76 观察键回放（`scripts/replay-observation-factors.cjs`，182 全量 28230 BUY 信号/6686 token）核对 T74 案票 `0x8c4aa42debd1b1015af12945adc589c7e4ae7777`——生产键 fire 时（19:30:01.379）evenClusterHoldCircPct=**0**，台账记录 **81.6%**。取证（fire 前 25 笔买行）：25 档 distinct 金额 **11 个间隔 <0.001**（0.16471/0.16474 式刻意微差）——`toFixed(6)` 严格相等下三档簇（0.1647×6 / 0.2470×6 / 0.1314×3）**全部 size<3 不成桶=键对设计目标形状失效**；四位舍入三档全中。根因=T74 分析时用四位舍入分组、落地键却照抄 launch uniform 臂 6 位口径——**分析口径≠键口径**的失误；团伙微差金额正是对精确等额检测的规避手段，6 位键天然打不中
- **修复**：FA amountKey=`(Math.round(b*1e4)/1e4).toFixed(4)`（数值归一后定 4 位，规避浮点累加误差形状）；launch uniform 臂 6 位口径刻意不动（snipe 精确等额场景，误报率另案评估）；回放脚本同步。**若不做历史回放直接部署=死键**——观察键先回放分布的流程价值实证
- **六位口径分布先跑一轮的副产品**（回放 CSV key6 口径留档 182 `/tmp/obs-factors-key6.csv`）：evenPct>60 断崖在 6 位口径已可见（去重 925 成交票：>60 桶 15 票胜率 13% vs (40,60] 47%）；evenWallets>15 六票全亏——断崖由**精确等额**团伙贡献，微差团伙在 6 位口径落 evenPct=0 桶（口径失效偏置）；四位口径重跑分布见 T76 回放记录
- 单测：`_test_even_cluster_factors.cjs` incidentTicks 档一/档二改案票真实微差形状（A1-A3 断言值不变即 T78 反证）+ I 段四断言（微差成桶/跨档不并桶/源码防复活 `toFixed(6)` 写点不得复活/缩微现场锁三笔互异），26/0；`_test_replay_observation_factors.cjs` 12/12
- **部署注意**：代码侧 FA/脚本 hunk 被并行 T77 会话 commit 卷入 `ad06287`、I 段在 `f4575eb`；182 v41 进程重启才吃到新口径（与 T74/T76 观察键同批）

### T77 净买门滚动窗 OR 臂——MUSK2028 迟买案（2026-10-27 落地 W=10s，用户裁定先跑观察）
- **案发**：MUSK2028 `0x8f531e8ebcbad9ec2c402e112b6b22bea52f7777`（flap，live v41 `40754e0d`）叙事 23:13 rating 3 完成，fire 23:21:01（**+467s 迟买**）→ -39.8%。逐臂重放：rating 落定后其余 16 臂陆续全过、**净买门独拦全程**——开盘砸盘把全史 `tradesNetBuyRatio` 拖低（23:17 十秒窗净比已回 100%、全史 23:21 才爬回 51.5 过线=买在恢复完成的局部顶）。用户洞察定案：「大幅度下跌的那一端，成为了 netBuy 的负担，其实只要 netBuy 窗口大于阈值就可以买，这样买入就早了」
- **OR 臂设计**：`tradesNetBuyRatio >= 40` → `(tradesNetBuyRatio >= 40 OR tradesNetBuyRatioWin >= 40)`——结构上零拦截回归（全史臂保持原判），窗口臂只新增放行位。FA 两键：`tradesNetBuyRatioWin`（`netBuyWinMs` 默认 10000，factorParams 可覆盖；窗内 (Σ买−Σ卖)÷Σ买×100）+ `tradesNetBuyWinBnb`（窗买量观察键不进条件串）；**null 语义刻意分叉**：窗内零买=null 缺近期证据 fail-closed（`>=40` 恒 false），全史键无买=-100 有证据零值；复用 `_activityEvents` 事件环（求和交换律=defer 乱序回推无害；wallet 段喂食 GMGN 回推 1-3s 竞速缝隙与 famous/act\* 同款已知形状），`_pruneActivityEvents` cutoff 两窗取 max
- **W 扫描（182，177 票 8 窗 10-120s，全史重放+真卖腿模拟）**：fired 7/7 baseline 复现（priceMatch≈1）；案票 W10 23:17:07 进 +46.85 / W20 23:17:23 进 +46.51（wb 0.27/0.028）——**6/7 其余 fired 全窗 bit-identical**；blocked 170 票仅 2 张新开（币安舰队 W10 -13.88 / 国库币 W10 -22.28，均已知代价）。W15 最差选择（案票进场点 wb=0.0089 微买 100% 假信号形状）；0.05 地板伤 W20 案票（wb=0.0278）不伤 W10（0.27）——**最终不设地板**（null 语义天然 fail-closed，最简）
- **国库币 `0xf8fd797df01ec05383ef48e720f2e6c2b6ac7777` 新开亏损剖析（收紧观察点）**：前 20s 买 31.9/卖 26.2 BNB、开盘 3s 内三大买家全净卖（0x16b1 买 3.33/+3s 卖 4.33 等）、全史净比峰值仅 18.4% 从未接近 40——**从第一秒起的对倒放量**，非「先砸后回」；W10 臂放进的是对倒流里滚动窗恰为正的反弹瞬间（进场后 40-80s 两桶连续净卖、价腰斩、-35 止损）——**窗口臂对「对倒放量中的短暂正净流」无区分度**，后续收紧候选（窗口×全史双确认类）待观察期数据
- **W 裁定**：20（直觉）→ W10/W20 数据分不开（案票差 0.34pp、三票合计差为噪声）→ 用户终裁 W10「先跑一段时间看看」
- 单测：`_test_netbuy_window_factors.cjs` 27/0（公式/边界/乱序回推对拍/null vs 全史 -100 分叉/防前视 asOf/裁剪两窗 max/参数覆盖/探针/FactorBuilder 透传/源码口径+OR 臂真值表三态）；`_test_fourmeme_fa_factors.cjs` 键集 46→48；`_test_activity_window_factors.cjs` H2 断言随裁剪 max 形状更新（43/0）
- 部署（已收口 2026-10-27）：库 buy-v2 v41（乐观并发 40→41，validateLegs 预检过）；live v42 `99c106e8`（06:29 UTC PID 628434）实跑；观察期盯窗口臂独立放行的票（metadata 有 tradesNetBuyWinBnb 审计）

### T76 注意力空转观测键四键 + GMGN 零区分度观测键清理（2026-10-27，用户裁定；阈值待分布另议）
- **背景（gmgnVisitingCount 全量调查）**：起于用户问「近期的买入是不是都记录下 visiting count 了？这个变量能看出什么规律不？」——182 上 10-24 起 **184 条 BUY 信号**全量回读：①覆盖 **184/184 covered=1**（唯一 covered=0 行=BNC 13:54:43 GMGN 超时 fail-open 放行→-43.5%，即 T73 案现场那笔，逐秒对上台账）②vc 本质=**GMGN 滚动窗口非累计值**（BNC 3 分钟内 10→36 后回落 9），fromCache 102/184（TTL 5s 命中即同值）③盈亏三桶（vc 低/中/高）胜率 33%/36%/22% **无单调**——vc 单独不构成门④对倒票 0x8c4a（T74 案）vc=11：链上流量大而外部注意力低，比值有信号但太新/索引延迟期失真
- **裁定（用户 2026-10-27 三条）**：①「错位信号」（链上流量大/外部注意力低的反向比值）**不做**——「我同意你的观点“错位信号”比较不好」（GMGN 索引延迟+票太新页面无人看，时机敏感）②**新增注意力空转因子**：「VC 高但买入者少（获得了注意力但没有吸引力）」+「或者说 VC 高买入量小」——**钱包宽度与 BNB 深度两条口径都要**③**GMGN 零区分度观测键清理**：「如果 GMGN 其它观测键的区分度极低，可以把因子去掉节约资源」——whaleWallets/creatorCreatedCount 47 票全零
- **实现（观察键不进条件串，T74 同纪律）**：
  - FA 新键 `buyWallets`（独立买入钱包数=K 组 `_buyerAddresses` 全史 Set size——曾买入即计入、清仓不回退，与 holders 分母分离；复用既有原料零新增维护；与 buyVolumeBnb 同刻同源；FactorBuilder 快照白名单透传）
  - GMGN 层四键：`gmgnBuyWallets`/`gmgnBuyVolumeBnb`（原料透传）+ `gmgnVisitorsPerBuyer`（vc÷buyWallets）/`gmgnVisitorsPerBuyBnb`（vc÷buyVolumeBnb）——`GmgnRiskCheckService.computeGmgnAttentionFactors` 静态纯函数单一真相源；实时=checkAndEvaluate **第六参 buyContext**（引擎 fire 因子表传入、不占第五参位=存量零影响）；回测=BacktestEngine 组装点 spread 同一函数（快照 vc 是 token 级常量=已知时序穿越，同 narrativeRating 常量注入声明；buyWallets/buyVolumeBnb 回测 FA 同源无穿越）
  - 零值语义（famous 0 语义裁定同向）：buyWallets=0 且 vc>0 → 比值取 vc（零买家全额空转上限形状，**有数不 null**——null 使 `<=N` 门恒 false 误拦）；vc=0 → 0（正常新票恒放行）；covered≠1 → 比值 0 不合成（fail-open 形状一致）；round1 保留 1 位小数。合成键写进 `{...factors}` 拷贝**不污染 TTL 缓存共享对象**（下次命中不带陈旧比值）
  - 键集：GMGN_CONDITION_FACTOR_KEYS 扩四键（23→27，条件可引用；观察期不部署条件串）
  - whale/creator 清理三断面：`risk-fields.js` 提取删（hasAny 判定自然收窄；narrative 侧 grep 无消费）/`mapGmgnRiskFactors` 映射删（renowned/smart 保留）/_noDataResult 删；**同一次 API 响应字段，删除不省配额**——省映射与审计体积；历史快照行含旧键被忽略（防复活反证=「键:」定义形状正则）
- 单测：`_test_gmgn_attention_ratio.cjs` 21/0（A 纯函数真值表 8：各零值/零买家上限/round1/covered 门；B 第六参集成 4：透传合成/缺省不并键/缓存不污染/fail-open；C FA buyWallets 5：计数/复买幂等/清仓不回退对照 holders/null wallet/defer 两阶段 parity；D 键集+ConditionEvaluator+FactorBuilder 4；E 源码口径 4 含 whale/creator 三文件防复活）；`_test_gmgn_risk_factors.cjs` 21/0 翻新（OBS0 删两键/猪五花输入带旧字段被忽略+防复活断言）；`_test_fourmeme_fa_factors.cjs` 键集 45→46；`_test_gmgn_wallet_stats_layer.cjs` A3 键集 23→27+C2 第五参恒 null 形状同步（19/0）
- 遗留：①阈值=v22-v40 fire 票池回放分布裁定（含 buyWallets 与两比值键）②182 v41 进程重启才吃到新键（与 T74 观察键同批重启）③vc 滚动窗口语义：fire 时刻读数=近期窗口非累计，门设计若用须记此口径

### T74 等额买簇三观察键——0x8c4a…7777 对倒案（2026-10-27 落观察键，用户裁定；阈值待分布另议）
- **案**：0x8c4aa42debd1b1015af12945adc589c7e4ae7777（four.meme，10-26 19:29:31 UTC 创建，live v41 40754e0d）——19:30:01.378 fire 买 4 张卡、19:30:51 清仓 **-46.1%**（9.59e-9→5.17e-9）。fire 窗（30s）30 钱包 **28 个双向操作（两栖 93%）**、两栖钱包买入占总买入 **92.1%**；等额档簇 0.1647×6 / 0.2470×6 / 0.1314×3 / 0.1643×3 / 0.1232×2 成批同秒进出
- **节奏化绕门实证**：fire 前最后 10s 连续 7 笔买入 0 卖出，把全史 `tradesNetBuyRatio` 推到 **40.73** 恰过 40 门；fire 后 0.8s 起簇钱包集中出货（19:30:02–19:30:55），全窗终值净买仅 3.1%——「先买后卖」节奏对协同簇无免疫力。**五门全部擦线放行**：bundle 32.4/35、top2 52.1/55、top3 69.7/75、sybil 23.4/35、netBuy 40.73/40——对准门刻度打的形状（sybil 名单 T72 版只盖 8/30，22 新钱包不在册）
- **反事实**：等额买簇（≥3 钱包同额）并集持仓 fire 时 **81.6%**（≥2 口径 89.4%）——bundle 门按块/时间聚合对「每块 2-3 钱包、跨 5 块 5 档金额」分批形状结构性稀释，金额指纹跨块一把聚合；且证据在**买入当刻**可见，不受延迟卖出掩护（两栖判据 fire 时仅 39% vs 事后 92%——「看卖出行为」判据被时间差打对折，本键无此软肋）
- **裁定（用户 2026-10-27）**：落 **观察键不进条件串**，票池分布出来再议门（22 钱包补 sybil 名单另议）
- **实现**：FA 三键 `evenClusterHoldCircPct`（合格桶钱包**并集去重**当前正净持仓 ÷ `_circTokens` ×100）/ `evenClusterWallets`（并集钱包数）/ `evenClusterGroups`（合格桶数）；合格桶=size≥3 金额桶（<3=常见巧合，launch 等额臂同款裁定）；原料 `state._evenBuyBuckets`（amountKey=`bnb.toFixed(6)`；尘门 `earlyUniformDustBnb` 0.01 以下不入，launch 臂同款参数；全史不裁不进 `_pruneBundleEvents`，Set.add 幂等 defer 乱序收敛）；写点 `_applyWalletAggregation`（wallet 段=sender 真值，GMGN 路由行不假聚合）；读点 `_bundleClusterFactors` 纯函数；FactorBuilder 快照白名单三键透传（不落库即丢）；回测同构（processTick 同管线）；0=无合格桶/流通≤0 有证据零值
- 单测：`_test_even_cluster_factors.cjs` 22/0（A 事故缩微反证 even 74.3 ≫ top3 44.6 ≫ 单块 14.9 语义分离度／并集去重（桶相加错口径虚超 111%）／清仓不计分子但 wallets/groups 照计／尘门／逆序+defer 两阶段 parity／源码口径断言：写点体内禁 Date.now、桶不进 prune、白名单三键）；`_test_fourmeme_fa_factors.cjs` 键集白名单 42→45
- 遗留：①阈值=v22-v40 fire 票池回放分布后裁定（回测同构可直接跑）②launch 等额臂（流量口径+出生窗冻结）与本案存量全史口径正交互补不重复③「全簇延迟卖出」形状（fire 前零卖出）本键仍可见（等额买入指纹即证据）；纯手动不同额分仓不在射程

### T73 event:W 撤出 GMGN issuer 分档门适用集——BNC开市钟案（2026-10-26，用户裁定；buy-v2 v40）
- **案**：0xd0b89e79167a375e93d614ee23357b8039fc777（BNC开市钟🔔，four.meme，10-26 13:50 UTC，live v40）——即 C242 新事件豁免对拍票（BNC 撞 BNB Standard 蓝筹、语料=敲纳斯达克钟）。叙事 high 75.58（rating 3）全链过门，13:50:46→13:54:42 连续 **28 次 BUY 信号全被 GMGN 条件拦**：`narrativeCategory='event:W'` 落 C85 分档门适用集 → 要求 `gmgnIssuerTokenCount <= 1`，GMGN 真调成功返回 issuer **25 连发**（bundler=0 过臂、含 5s TTL 缓存命中同数据）→ 拦 4 分钟；13:54:43 那次 GMGN **超时 5000ms → fail-open 放行**（T14 裁定设计行为，evaluated=false 留痕）买入 0.004 BNB，14:02:15 全清 0.00226 BNB **-43.5%**
- **裁定（用户 2026-10-26）**：「event:W 本质跟其它类一样，都是基于事件/传播的 meme 币，叙事往往由第三方推文陈述，肯定不要求 gmgnIssuerTokenCount <= 1」——**event:W 撤出适用集**，剩余 `{project, account_based_meme, web3_native_ip_early}`。C85 当时把 event:W 收进适用集的映射（2026-10-17 原话「由其它用户自己发币（meme）了，也算适用」→标准路径前缀值）废止；与 C85 否决史②「事件源账号被多方蹭发多币是常态」同精神；T70 曾把该臂记为智子票残余风险（「实调时 creator serial>1 会拦」），本案实证咬人
- **连带发现（BNC 分类错误，叙事侧）**：event_category choice=W conf 0.86（W 0.88/D 0.10/E 0.02）——但 **v40 进程 08:50 UTC 起跑锁定 J1.135**，C241 的 W 域收窄锚（J1.138：W=发布新项目、成熟平台公告/市场动作归 D、第三方抢注不进 W 数学）不在实验进程题集（引擎叙事直调进程内嵌、不消费 worker——当天 worker 已迭代至 J1.141/142）。按 J1.138 判据 BNC（第三方票 + BNB Standard 敲纳斯达克开市钟=成熟平台市场动作）应归 **D** 不进 W 数学。顺带实验进程的 J1.135 分析覆盖了 token_narrative 全局缓存行（C242 对拍写的 J1.139 行被冲掉）。→ 换代实验拉最新代码解决；v41 起跑后 BNC 定向重析验证归 D，J1.138+ 下仍 W 再立叙事侧新案补「上市敲钟/成熟项目里程碑动作→D」锚
- **实现**：库 buy-v2 升 **v40**（gmgnCheckCondition 撤 `AND narrativeCategory != 'event:W'`，bundler 65/IS NULL 臂/其余不动）；实验 v41 config 内嵌同款；单测 `_test_gmgn_check_layer.cjs` 真值表翻新：`event:W+issuer=3 → 放`（T73 反证，防未来把 event:W 加回 != 链）、noNullArm 反证形状同步撤臂（59/0）
- **部署（补记，2026-10-26 完成）**：v40 14:55 UTC 优雅停（stop 顺序 eventWriter→senderResolver→collectors ✓，ticksBuffered==ticksWritten 2688/2688、45908/45908 零丢行，卡账本零持仓 ✓）；**v41 `40754e0d-ef67-4c8a-99df-78c4374ecb37`**（`v41-实盘-both-eventW撤适用集-1026`，both/live）15:00 UTC 182 起跑 PID 108161，18 策略零拒启、双 collector、sybil 1228 实载；代码 9157817（v41 进程锁定 J1.142=C244 题集）。叙事侧后续：BNC 在 J1.142 重析仍 W（锚缺口坐实）→ **C245/J1.143 里程碑划界锚**（既有项目上市敲钟类动作归 D；970f698 部署 worker 113686，对拍 BNC W→D high 92.89、W 四对照零翻转——详档叙事台账 C245）；v41 下次换代拉 J1.143

### T72 sybil 名单扩判据——0x2fe5 flap 团伙案：二档强边+分发号通道+manual 锚定（2026-10-26，用户裁定）
- **案**：0x2fe5328cf2ea8cd632161564464c1e6c2e347777（flap，10-26 06:12 UTC）用户盘感「前期参与者不像真实用户」——证实为 **377 票规模作业团伙**常规作业：开盘 90s 离散等额档簇（0.0987×9 / 0.1973×8，显化之歌 9-28 案同款档位制）+同块对倒（+3s 同块等额 0.2488×2→同块卖）+**+96s 场外分发货批**（8 钱包零买入纯卖同一秒进场）+同块 10 钱包齐出（blk 129847718）；GMGN 路由占买 53.3%、top1 买入占比仅 2.6%（分仓绕单钱包集中度门）；峰值 +213% 后 -54%。**flap 代币尾号 7777=平台常态非 vanity 指纹**（四.meme 语境才成立，本案修正）
- **跨票铁证**：纯卖批 9 钱包 10-06 21:53 同批出生、39/40 团伙票必到；0xefb1dc×0x24a57c 586 票镜像共现（co=192 even=192 满级）；0x7154c0…2022 分发号 **2686 票零买入纯卖**；钱包分批滚动养号（10-06/10-16/10-17/10-20 批）
- **名单漏网三根因**（10-25 版 570 钱包名单 vs 本团伙）：①**co≥50 物理盲区**——新批次总票数没刷够 50，比例指纹再强（三胞胎批 co=33-35、同步卖/等额 0.85-0.91）也进不了一档；②**size=2 镜像对被 minSize=3 剪**——0xefb1dc 对 co=192 满级强边照漏（FLY 形态假定主名单覆盖不成立于本案）；③**分发号 pair 域结构性隐身**——scan pair 只统计首买滑窗，零买入钱包在 pairs 里不存在（0x7154c0 2686 票查无 pair 的真因）
- **裁定（用户）**：①重扫 pair 缓存重建名单 ②加第二档强边 co≥20 且 同步卖/等额≥0.85（补根因①；0.85 收紧防误咬真跟单——leader-follower 的 even/sellSync 比例天然高，低比例档全靠 co≥50 兜底）+分发号通道 buys==0 且 sells>0 且 tokens≥50（补根因③；真实用户零买入纯卖 50+ 票不可能）③manual 人工锚定 3 对镜像钱包（补根因②，`config/rosters/sybil-clusters-manual.json`，famous 同款惯例用户裁定增删，build --commit 不覆盖，FA loader 合并）——「谨慎一些防止误伤」：manual 只收铁指纹（pair 满级镜像对+本票同块对倒实证），扩展候选 190 个跨票钱包**刻意不收**（内含 ANCHOR 真跟车大户 0xbf004b 等，单维共现误伤）
- **实现**：scan `dumpPairs` 增 `meta.wallets`（per 钱包 tokens/buys/sells，active 域）；build 重构抽纯函数 `buildClustersFromPairs`（一二档边+连通分量+分发号，CLI `--tier2-co/--tier2-ratio/--dist-tokens` 参数化）；产物 json params/clusters/distributors 审计；FA `loadSybilClusters` 合并 manual（缺文件 ENOENT 静默=无锚定常态，schema 错 fail-loud）
- 单测：`_test_sybil_build_clusters.cjs` 22/0（真值表全打桩自 182 实测 pair 值：乌龟批/三胞胎二档/0xd5155c 0.846 边界外/镜像对 size=2/分发号三断言/老缓存兼容/参数化）；`_test_sybil_cluster_factor.cjs` 31/0（D2b manual 并入、F6 判据锁扩档）
- **部署（2026-10-26 完成并生效）**：182 重扫 pair 缓存（923 万行全表→14 天窗 252 万行，76.4 万 pair+wallets 段 24079 个，8 分钟）→ build --commit → **238 簇+95 分发号/1222 钱包**（旧 155 簇/570）push（95debb7）；182 单测 31+22 全绿。探针全命中：乌龟四钱包（簇 #95）/纯卖批 9/9（簇 #6）/0x7154c0 分发号；镜像对 4/4 仍不进=manual 兜底生效。**v40 已重启生效（11:35 UTC PID 4189609，用户裁定）**：停机零持仓（0 trades）零丢行；FA loader 启动日志实载 **sybil 1228 = 主名单 1222 + manual 6**；18 策略装载零拒启/双 collector 订阅确认/DB running/0 ERROR
- 遗留观察：①0xd5155c×0x00c60c（co=26 比例 0.846）差 0.4pp 在二档外——重扫后 co/比例会动，连续漏网再议 tier2Ratio 0.8（F1 参数化已备）②**名单∩主名单重叠 230 个（旧版 215）既有形状**：sybil 一档判据从 10-25 起就与 copy-wallet-roster 大面积重叠（同钱包双口径计入：copyWallet 单钱包+syb 合计+人气双扣）——T66 删门反演带着 215 重叠验证过门价值，非 T72 引入的回归；ANCHOR 0xbf004b×0xd6ab395c co=434 even=1.00 满级镜像连入 syb 名单=同形状。**「排除主名单成员」=改一档既有口径**（215 旧成员掉出，门行为大变）——未擅动，须用户裁定+回放验证后再议（排除后 union 1222→937，团伙票探针不受影响）

### T71 earlyTrades\* 族整族删除——冻结窗无消费者（2026-10-26，用户裁定；T70 换载体次日收尾）
- 裁定：用户指令「earlyTrades 的系列因子可以删除」——T70 已把净买/路由门换 `tradesNetBuyRatio`/`tradesRouterPct` 全史实时载体，FA 出生锚 90s 冻结窗 10 键（PerWallet/MaxWalletTrades/NetBuyRatio/Top1BuySharePct/Top1BuyBnb/BuyBnb/RouterPct/UniformBuyCluster{Ratio,Wallets,N}）无剩余消费者，整族退役。T70 的「十键保留观测对照」维持一日即翻案
- **连带作废：C89 GMGN 钱包画像层数据口**——`FA.getEarlyTopBuyers`（early 窗 top-N 买家）随族删除，引擎接线整链删（ctor service 构造/`_walletProfilePrefetchCheck` 预取挂点/`_gwpConditionLegExists` 门/stop 清态/fire 补查段），`checkAndEvaluate` 第五参恒 null=存量零影响形状。纯函数层保留：`GmgnWalletStatsService`（可被任意钱包榜调用）、`gmgn_wallet_profiles` 表、离线建库脚本、单测——将来重启 gwp 层须换**全史**数据源重新接线（Phase 1 观察模式未上线即随本批搁置）
- **刻意保留（launch\* 复用面）**：`earlyUniformDustBnb`(0.01) 尘埃门与 5000 钱包帽——launch uniform 等额臂唯一消费者，常量改名 `_LAUNCH_MAX_WALLETS`（语义=launch 首买 map 帽）；launch\* 独立窗宽不受本批影响。legacy preBuy 宿主（`EarlyParticipantCheckService` DB trailing 90s 窗+FactorBuilder :213 起观测键+router-gate-state+BacktestEngine preBuyResult 透传）独立存续不删——旧腿语境仍可用
- 删除面（FA）：processTick early trader 段 / applyWalletTick early wallet 段 / state `_early*` 14 字段 / `_earlyWindowAdvance`+`_earlyTradesFactors` 两函数 / `_buildFactorMap` 10 键发射 / `getEarlyTopBuyers` / PROTOCOL_ADDRS import（FA 内唯一消费者=early top1 剔除，留墓碑）；FactorBuilder 10 键透传删（历史信号 JSONB 快照中的旧值保留展示，新快照 → null 不掩盖）
- **部署红线（fail-fast 三防线设计内）**：v39 实验 71f87b50 条件引用 `earlyTradesPerWallet`/`earlyTradesRouterPct` 已删键——拉 T71 代码后重启 loadStrategies 即拒启。切序必须同批：182 pull → **停 v39** → `bump-buy-v2-v39.cjs --commit`（第 4 替换删 ` AND earlyTradesPerWallet < 4`，防呆=替换后条件不含任何 `earlyTrades` 子串）→ `create-v40.cjs --commit` → 启 v40。跑中进程不受 pull 影响（内存已载）
- 单测：`_test_fa_early_trades_factors` **整文件重写**（主体=trades\* 两键公式/口径/trader 层/只计买腿/全史实时性/零值/探针；F 段防复活三级反证：getFactorKeys 无 earlyTrades\* 前缀键 / buildFactorMap 十键全 undefined / `getEarlyTopBuyers`·`_earlyWindowAdvance`·`_earlyTradesFactors` 无实现 / 源码墓碑外无活标识 / state 无 `_early*` 字段）21/0；`_test_fourmeme_fa_factors` 白名单 −10 键+探针防复活 35/0；`_test_gmgn_wallet_stats_layer` C 段翻接线删除反证 19/0；`_test_narrative_trigger_condition` E5 第五参恒 null 形状 47/0；launch_bundle 17/0；legacy 侧（early_per_wallet 30/router_gate_state 66/sniper 59/top1_buy_share 33/sender_switch 46/prebuy 系）全绿——legacy 宿主零扰动
- **反事实验证（`scripts/tmp-t70-two-token-replay.cjs`，182 逐 tick 重放 v39 新条件 17 门，rating 按轮次完成时刻注入=币安1986 +7.4s/智子 +10.5s，dust≥0.001）**：**两票均会买入**——智子 fire **+110s**（价格 9.40e-9/mcap 6946，净买 **54.19**、路由 55.62，最后过门=top2 门 54.9<55；旧冻结版 49.8<50 永拦）；币安1986 fire **+222s**（净买 **80.03**、路由 **51.66**、holders 32/vol 2.28，实时路由占比 +150s 上 35.45 后全门过；旧冻结版路由 0 永拦）。**GMGN 第二层不可历史重放**（无 API 快照，缺数据按 fail-open 语义放行；残余风险=智子 event:W 适用集的 issuer 分档臂实调时 creator serial>1 会拦）。40 分钟后毕业的智子=新条件下 +110s 进场的盈利票实证

### T70 全史实时净买/路由两键换载体——智子/币安1986 双案（2026-10-26，buy-v2 v39；early 90s 冻结窗对慢热票结构性失真）
- 案：v39 71f87b50 运行期两票叙事全放行（智子 mid/event:W/64.96 rating 投影正常、币安1986 high/event:E/88.84）却都没买，**拦点全在买腿因子**——
  - **智子 0x4451f373e343fb95c5121863d048597cec5b7777**（flap——token_create/ticks 双证；T70 初稿误记 four.meme，T71 反事实重放时勘误，create 04:53 UTC）：唯一拦点 `earlyTradesNetBuyRatio >= 50` 恒不满足——90s 窗终值 **49.8%**（买 3.19/卖 1.60 BNB，25 钱包真热闹票），rating 就绪后逐 tick 全程 9%→49.8% 差 0.2pp 没上穿；routerPct 44.5/perWallet 1.56/buyVolume 3.19/市值 4291 全过。**40 分钟后毕业（funds 12.59 BNB）=被净买比门拦掉的盈利票**
  - **币安1986 0xd6c7e7c95c11524c43e5d13506843fb18aed7777**（flap，create 04:18 UTC）：决定性拦点 `earlyTradesRouterPct >= 30`（flap 臂）——前 90s 仅 creator EOA 自倒 2 笔（1 买 0.299+1 卖 0.149），路由买入 0 → **冻结 0% 恒拦**；次要拦点量门（0.299<1.25 且 holders 1<10 冻结）。90-300s 散户蜂拥 **110 笔 77 钱包**也改不了冻结快照=「慢热票」结构性盲区
- 根因：earlyTrades* 族=出生锚定 90s 累计窗**冻结因子**（首个出窗 tick 后读数恒定）——设计假设「首窗定盘」，当前流动性不足市场慢热票普遍，窗后真实的散户参与/净买方向永远进不了门
- 用户三裁定（2026-10-26）：①净买比门放宽 50→**40**；②买窗改「90s **或** ticks≥25」（流动性不足市场，去掉 T63 的 600s 时间上限）；③**换实时载体**——不消费 early 冻结键，新键直接取买点时刻值
- 因子：`tradesNetBuyRatio`=(Σ买−Σ卖)÷Σ买×100（全史 BNB 额口径；纯买 100/全卖 −100/全空 0 有证据零值）/ `tradesRouterPct`=Σ(trader∈AGGREGATOR_ROUTER_ADDRS 买入 BNB)÷Σ买×100（trader 层只计买腿，口径逐字对齐 early 同名臂）。恒累计无窗无冻结——买点评估即当时真值；分子累计 `state.totalRouterBuyBnb` 写点与 early 版同走 AGGREGATOR_ROUTER_ADDRS（单一真相源）
- 部署：FA state+processTick 累计+`_buildFactorMap` 发射两键 + FactorBuilder 快照白名单透传（旧 FA/历史信号 → null 不掩盖）；库 buy-v2 v38→v39（bump-buy-v2-v39.cjs 三替换：`earlyTradesNetBuyRatio >= 50`→`tradesNetBuyRatio >= 40`、`earlyTradesRouterPct >= 30`→`tradesRouterPct >= 30`、`(tokenAgeSec < 90 OR (tradeCount >= 25 AND tokenAgeSec < 600))`→`(tokenAgeSec < 90 OR tradeCount >= 25)`；16 兄弟门锚定+gmgn/trigger 逐字不动）；live v40 克隆 v39 71f87b50 库 v39 整条 copy-in（create-v40.cjs 防呆：源=v38 快照形状含 early 两键消费+600s 帽/库 v39 含 trades* 两键/谱系逐字一致）
- 刻意保留：earlyTrades* 十键**照常产出落快照**（观测对照——同盘冻结值 vs 实时值漂移量可复盘）；`earlyTradesPerWallet < 4` 等其余 early 消费不动（用户只点名两键）；T63 慢热或臂的 ticks 阈值沿用 25
- **preFilter 影响（设计内）**：去 600s 帽后 `extractBuyRangeFromCondition` OR 侧 null 降级 → age 无上界 → preFilter 不再裁剪慢热票（T63 曾以帽为必要件保 10min 包络；本批取舍反转=慢热票覆盖优先，未持仓票逐 tick 构建 CPU 上升接受）。`_test_fa_prefilter` A14 注释随改（A14 形状=v39 线上形状）
- 单测：`_test_fa_early_trades_factors` H 段 10 断言（H2 核心反证=复刻币安1986 形状：窗内 dev 自倒 2 笔→出窗路由蜂拥 3×0.4，`tradesRouterPct` 0→80 而 `earlyTradesRouterPct` 冻结 0 不变；H4=智子 49.8 差 0.2pp 形状的解：后续 tick 继续改实时值；公式精确值/trader 层口径/只计买腿/零值形状/探针收键/G6 源码锚定）44/0；`_test_fourmeme_fa_factors` 白名单 +2 键 34/0；fa_prefilter/live_prefilter_parity/bundle/activity/backtest_tick_build_skip/strategy_library_validate_legs 全绿
- 诊断教训（本轮两踩）：wss_events 无 block_number 列（真列=block_time）、token_narrative 无 rating 列（真列=final_rating）——supabase-js error 不打印时 data null 被 `||[]` 吞成「无行」假象；查前先 select('*') limit 1 探列名+每次检查 error

### T68 top3 门 top3BundleClusterHoldCircPct < 75——第三块并集（2026-10-26，buy-v2 v38，4ef5109；当日观察键→转门）
- 动因：用户要求扩展看第三块——邪恶卡皮 0x4e7ef189e1e1a0b4c59940d13cc6110544887777（v38 e5438645 fire 2026-10-25 16:20:33，rating=2）fire 时刻 top1=28.5 / top2=53.4 **均过门**（35/55），但 top3=**77.8**——前三块买家并集囤走流通 3/4。同日对照：BLACKBELT 0x46ea…7777（v37，T67 反事实重放票）fire 时刻 top2=56.2 被 55 门拦、top3 同刻 63+。邪恶卡皮持有 4 分钟即触发卖腿（16:24:27 卖出）
- 因子：`top3BundleClusterHoldCircPct`=最大三块（持仓口径选块）买家集合**并集去重**当前正净持仓合计 ÷ 流通 ×100；不足三块退化=top2；恒 ≥ top2 ≥ top1（并集域单调扩）；三槽级联扫描（top1/2/3 维护法，级联降位）；全零块不占首槽防线与 top2 同款
- 阈值裁定：用户拍板 **75**（拦邪恶卡皮 77.8、放 74 以下）——样本 2（BLACKBELT 63+/邪恶卡皮 77.8）由用户直接裁定不再攒
- 部署：FA `_bundleClusterFactors` 三槽级联 + `_buildFactorMap` 发射 + FactorBuilder 白名单 + 快照 10 键（4ef5109 观察键批次）；库 buy-v2 v37→v38（bump-buy-v2-v38.cjs，top2 臂后恰一追加 `AND top3BundleClusterHoldCircPct < 75`，兄弟门锚定防误伤）；live v39 71f87b50-fe47-442a-8933-f22ea5d78d3d 实跑本屏（库 v38 整条 copy-in，create-v39.cjs 防呆：源 v37 快照形状/库 v38/gmgn+trigger 逐字一致；首启 2026-10-26 02:53 UTC PID 3922871 崩于 4ef5109 边角见下事故段，de5b163 修复后二启 03:19 UTC PID 3937184）。**v38 e5438645 终态**：零持仓全平后停（02:40 UTC graceful，卡账本净额 0 核查；02:40:09~02:45 插曲见下）
- 单测：`_test_bundle_cluster_factors` Q1-Q6（三块阶梯 100/复买跨块 tie 占两槽去重 83.3 非 113/退化链 单块=两块=三块/清仓块零贡献 65/65/逆序 parity/Q6 零和块抢占第三槽事故反证+源码锁守卫）+ L1 快照 10 键；`_test_fourmeme_fa_factors` 白名单 +1 键 34/0
- 校准：重放 fire tick（16:20:32.000）t1=28.5/t2=53.4 与引擎 fire 快照**逐位一致**（T8 校准锚纪律）
- **A3生活指南反事实（2026-10-26 用户问「新策略能不能拦」+「盘面感觉大多参与者不是真人」）**：0xe55177ee49cce65ec2f9ee05a45031fd3de87777（flap，rating=3，v38 实买 01:47:26 0.004 BNB → 02:06:44 P4 卖 -28%）。110 ticks 链上真序重放（尘门 0.001；⚠️mcap 链需 price_usd 而 wss_price_ticks 无此列——live collector 内存 tick 才有，重放补 price_bnb×718 由 fire 价 USD/BNB 反推）；首可买 01:47:22 ≈ 真实 fire 01:47:26 校准锚成立。**结论：v39 拦不住**——fire 时刻 top3=50.2 < 75 照买；v38 可买窗（01:47:22→01:52:22 共 10 tick）top3 min 34.6 / max 50.3 全 <75，v38/v39 可买集完全一致，top3 门对本票零拦截。「不是真人」直觉的量化印证：earlyTradesRouterPct=**64.2%**（买量近 2/3 走 GMGN 聚合路由）、b1=34.0 贴 35 门线、b2=50.2 贴 55 门线内、top1Holder=17.9、47 钱包 110 行人均 1.35 笔、sybil/famous/copy 名单全零命中（新钱包群不在任何名单）；最近的拦截位=b1/b2（收紧 1pp/5pp 即拦，代价未扫描）——未动，待用户裁定
- v38 终态插曲（已定性收案）：v38 原进程 3584931 收到 TERM 02:40:00 UTC 优雅停（停时零持仓）；02:40:09 有一次**来源不明**的同实验重启（PID 3914763，main log 仅一行引擎创建，重启起源至今未明——疑用户本人操作）；其 02:45:55 消亡**已定性=top3 级联 null 崩溃**（见下事故段：TickDebouncer 路径无 catch → uncaughtException 静默崩死，无停止日志行=崩死形状而非人为 stop；「疑人为操作」作废）。切 v39 前以「净持仓 0+进程消亡+pgrep 确认」三查放行，v39 由实例锁防线接管
- **v39 首启事故（已收案，根因=4ef5109 top3 观察键批次边角）**：首启 02:53 UTC（PID 3922871）后 02:53~03:04 flap 37 条 `[TokenBought]/[TokenSold] 解码失败: Cannot read properties of null (reading 'has')`（tx 未落 wss_price_ticks，占同窗 flap ticks ~2%），03:05 前后进程崩死（/tmp/v39-start.log 捕获 uncaught 栈：`_bundleClusterFactors` 2400:48 → buildFactorMap → _runBuyEvaluation → TickDebouncer onFire——timer 路径无 catch 直接 uncaught；「03:04 后自愈归零」作废，实为进程死了没人再报错）。**根因**：恰两块票第二块持仓和=0（买家全清仓）时，三槽级联第三分支 `_s(0) > _top3Sum(-1)` 恒真——零和块抢占 `_top3Ws` 而 `_top2Ws` 仍 null，读点裸 `_top2Ws.has(_w)` 即炸；37 条「解码失败」是同一 bug 的 flap handleLog 路径表现（catch 吞成解码失败，feedFa→buildFactorMap 同源）；v38@3914763 的消亡同因。**修复 de5b163**：读点 null 守卫（`_top2Ws !== null &&`）零语义变化（零和块买家净持仓非正，`_v>0` 守卫下占哪槽分子贡献都是 0）；单测 Q6/Q6b/Q6c 事故现场反证（恰两块+第二块清仓不崩、退化值=top1、源码锁守卫形状）；修复后 v39 二启 03:19 UTC PID 3937184（双 collector 就位/零 ERROR）。代价：flap 37 ticks 永久丢失（quote 缺口由下次 flap collector getLogs 回放自愈）、v39 首启 03:05~二启 03:19 间双平台采集空洞（无实验运行期空洞=接受口径）、无持仓损失（崩时零持仓）

### T67 top2 存量第二道门 top2BundleClusterHoldCircPct < 55——AIFLY 案（2026-10-25，buy-v2 v37，0x0baecc80613610f8c6051e55c136505a4750777）
- 案：AIFLY fire 时刻筹码结构重放——块 129715692（创建块）4 bundler 等额毛买 179.87M 后 9s 起分批协同卖出洗白到零；块 129715693 单钱包 0xf539901b4c4830ef118ccd2745ca725341577bc6 囤筹 58.58M（当时流通 88.4%）。fire 时 top1（bundleClusterHoldCircPct，存量口径）=34.8 **恰擦线低于 35 门放行**（分子=bundler 剩余持仓块），top2（最大两块买家并集）=57.2——两块合计囤筹过半的盘放行即亏
- 因子：`top2BundleClusterHoldCircPct`=最大两块（持仓口径选块）买家集合**并集去重**当前正净持仓合计 ÷ 流通 ×100；同钱包复买跨块只计一份（相加口径双计可虚超 100%）；不足两块退化=top1；恒 ≥ top1（并集域 ⊇ top1 域）；原料 `_blockBuyWalletsAll` 全史 Map（与 T1 同源同防线）；0=无买入块/流通≤0 有证据零值
- 阈值裁定：95 票 fire 时刻重放扫描（近 3 天 BUY 信号票、真 FA 全量重放、尘门 0.001、链上真序、喂至 fireTs）——50 拦增量含净赢家 +0.0068（拦截率 62% 误伤面大）；**55** 拦 AIFLY 57.2、增量仅漏 1 张 55.3 赢家（净 +0.0023）；60 数据最优但漏 AIFLY。用户裁定 55
- 部署：库 buy-v2 v36→v37（`AND top2BundleClusterHoldCircPct < 55`）；live v38 e5438645-4274 实跑本屏（2026-10-25 15:32 UTC 起，库 v37 整条 copy-in，PID 3584931）；v37 ca8f9493 停前全平（BLACKBELT 0x46ea…7777 引擎卖腿 15:27:46 自动卖清 -43.5%，豆奶/K线人生/初一卡账本 after=0 手验全平）
- **BLACKBELT 反事实验证（2026-10-25）**：真 FA 全窗重放（99 ticks）v36 形状首破 15:23:27 ≈ 实际 fire 15:23:30.872 校准成立；top2 全窗最低 56.2（fire 时刻 56.2/63.2，之后 61.5→242 一路走高）从未 <55，31s 后 top1 亦破 35——**v38 下该票全窗无 tick 可 fire=买信号根本不产生**，-43.5% 亏损票被门拦下，正是本门设计形状
- 单测：`_test_bundle_cluster_factors` P1-P6（并集去重 66.7 非 133/不重叠两块 100/单块退化=top1/AIFLY 现场缩微 34.8+57.1/BITCAT 不变量 top2 85.8≥top1 63.3/逆序 parity）83/0；`_test_fourmeme_fa_factors` 白名单 +2 键（bundleClusterHoldCircPct 漏登记随本批补）34/0；create-v38.cjs 防呆（源=v36 快照形状无 top2 臂/库必须 v37/gmgn+trigger 逐字一致）
- 编号裁定：24126eb commit message 与 create-v38 脚本注释曾误标「T65」——T65 已被卖臂矩阵案占用（11c19e9 先入台账），按「先入台账者得号」本案取 **T67**，git 历史不改

### T63 买窗慢热或臂——灰灰案（2026-10-25，buy-v2 v35，0x0da1d47f702d04e72eb8482e2f4c214eb5dd7777）
- 案：flap 慢热票 90s 窗内人气臂差 0.109 BNB / 2 holders 没买（rating=3 age 10s 早已过）；主升全在窗外——146s 人气臂过但 bundle 100%/slope 负拦，**223s 全臂首过**（mcap 5736=1.18× 开盘），峰值 55796（x11.5）毕业；mcap<20K 永久死线 667s
- 改动：v34→v35 age 门 `(tokenAgeSec < 90 OR (tradeCount >= 25 AND tokenAgeSec < 600))`——「交易数据走过一定量」（FA `tradeCount`=非尘 tick 累计，live/回测同口径）；其余 15 臂不动
- 阈值依据：灰灰 90s 关窗 tc=19 / 223s 买点 tc=29 → N=25（高于死票终值且留 4 笔余量）；600s 帽=20K 死线圆整
- **外层 600s 帽是必要件非参数**：裸 `OR tradeCount >= N` 臂无 age 约束 → `extractBuyRangeFromCondition` OR 侧 null 降级 → preFilter 整体失效（监控池淘汰默认关=未持仓票永久逐 tick 构建）；带帽则 OR 并包络 {max 1.5}∪{max 10}=10min 窗，构建成本有界。`_test_fa_prefilter` A13/A14 形状锁死（A14=无帽反证）
- 生效路径：改库不影响已建实验（快照语义）——2026-10-25 05:01 UTC 起 live v37 ca8f9493（买腿=库 v36 整条 copy-in，T63+T1 一并生效）实跑本屏；v36 cf3d8177 已停（停前卡账本净额全零核查）
- 归因法：182 逐 tick FA 重放（尘门 0.001/链上真序/rating 完成时刻注入/sybil roster 预载）——同 T10 迟买归因法；GMGN 第二层历史快照不可得未重放

### T1 bundleClusterSharePct 两口径 A/B 对比——月亮币案（2026-10-25，已裁定：换门）
- 票：实验 cf3d8177 全部 13 笔买入（月亮币 0xcb69aab56621eb562563254f682931f50d717777 / OST 0x290203a898eecc537fd89afcea281d44e2177777 / BNB Legend 0x0b66b5d4dc76dc7cae9e8f94df97026062057777 等，全清单见实验 trades）
- 用户观点：该键名字=「最大区块协同钱包群的持仓占比」，持仓占比不应有 10s 滚动窗。B 版口径=每钱包记录其有购买行为的块簇，簇成员**当前正净持仓合计**÷流通，全块取 max
- 方法：真 FA 逐 tick 重放（v34 全门同构、其余门逐字相同、叙事取 rounds 首个 2|3 轮完成时刻注入），对比两口径各自**首破时刻/价格**，盈亏按同卖出路径缩放
- 结果：合计 retA（现行流量口径）66.5% → retB（存量口径）**107.8%（+41.3pp）**；9/13 票 B 更早或同刻放行、4/13 更晚。最大赢家月亮币 B 提前 15s（age 25s 放行 vs 40s）+29.5pp；最大代价 OST −40.1pp——流A=100/存B=64 说明拉升簇**真囤 64% 流通**，存量门等消化 47s 买贵 22%（票终仍 +123.8%）；BNB Legend 流A=100/存B=19=快进快出交易簇被流量门误拦 34s
- 语义分歧本质：流量门拦「10s 内簇主导买盘」（误伤交易簇），存量门拦「簇真持仓≥35%」（对真囤簇更晚放）
- caveat：13 票全是流量门实际放行过的票（选择偏差），无 tB=never 样本
- **裁定（2026-10-25）**：不加键并存，**直接替换**——FA 新因子 `bundleClusterHoldCircPct`（全史 max over 块(该块买家集合当前正净持仓合计)÷流通×100；原料 `_blockBuyWalletsAll` 全史不裁刻意不与 `_blockBuyAgg` 共引用；恒 ≥ maxBlockBuyCircPct——后者按毛买入最大选块、本键按持仓最大选块；0=无买入块/流通≤0 有证据零值）替换门位，阈值 35 不动；旧键 bundleClusterSharePct 保留发射（纯观察）。库 buy-v2 v36（v35 被 T63 慢热或臂占用）、单测 O1-O8（两键分离/清仓回落/全史不裁/prune 回推并集防线）、v37 实验 create-v37.cjs（买腿整条取库 copy-in，T63+本批一并生效）
- 详档：auto-memory `bundle-ab-compare`

### T2 buy-v2 v34 市值窗 15K→20K + 观察信号——₿DOG 案（2026-10-23，71b7e3a，live v35 ddc51b6d）
- 票：₿DOG 0x85cd…7777（flap 11 秒毕业盘）
- 叙事 high 87.32 落地时市值 29K 已出 15K 买窗——「叙事过但没买」的票 condition false=零行零日志零留痕；其余因子全过（GMGN 路由 68.4%、buyVolume 12+ BNB、netBuyRatio 95%）
- 裁定：市值门 `<15000`→`<20000` + **观察信号**（叙事 2|3 或市值>20K → ≤3 行/票 `signal_type='OBSERVE'` 恒不触发交易，事件首记+60s 补采，重启重建续接）
- ⚠️copy-in 快照语义：改库不动在跑实验，须新建实验引用 v34 才生效

### T3 buy-v2 v30 五腿 AND 化+bundle 35+去 NULL——v29 形状诊断（2026-10-22，1a307a0，实验 v31 8ddda72d）
- 起因：bundle 50→35 提问牵出 v29 形状诊断——`(famous<40 OR 五腿)` 中 287 票 fire 快照 famous≥40 **零出现**（max 14.6）=五腿死代码
- 裁定三件：①五腿（slope/bundle/top1/copy）无条件 AND——静态回放拦 179/287、被拦净 -0.0211，误伤 27 正票 ②bundle 50→35 增拦 55 票净 -0.0291（与 sybil 同锚）③famous/sybil/crashSpeed 三键 null→0（「famous 不应有 NULL，最低是 0」），裸比较与原 IS NULL 臂逐输入等价；主名单 copy 维持 null fail-closed
- 单测：fa_factors 零 diff 豁免形状 / recent_ticks_scan / sybil / copy_roster 四文件

### T4 earlyTradesNetBuyRatio>=50 门——e8da 批次（2026-10-22，buy-v2 v29）
- 23 票 fire 时刻净/毛比回放：赢家 3/3 全 **69-73%** 干净下界；输家 <50% 的 6 只全拦（MAYA-eb2f 19/喵方丈 49/SUMMER 48/binance 41/MEOW 37/PIKACAT 25）；误伤仅 PHP +0.0001；阈值 50-58 稳健平台
- 语义=「买入时刻卖压已吃掉一半买盘（换手出货盘）不接」；null/除零不可达（fire 必过人气门蕴含买行）
- **netBuyVolumeBnb 绝对净量轴否决**：7777 族是真实买入后砸盘非对倒刷量，输家 12/12 fire 前净≥1.25 与赢家完全重叠；净量曲线不单调，「等冲破」语义不成立

### T5 maxBlockBuyCircPct 门上线即撤——乌龟案后续（2026-10-20，5b4eca8，buy-v2 v24；门当日移除）
- 口径变更：10s 滚动窗最大单块买入 → **全史最大单块买入**（滚动版大块滑出窗后归零只能当冷却；乌龟 0xb2782a4a27b1fc104c377a06e3cf455ca0fe7777 fire 真值 29.0% 恰过 `<30` 门）
- v27 `<25` 门 111 票回放 **110/111 全拦**、11 笔实盘拦 10（含 3 正票）→ 当日裁定先行移除，口径待重议（因子仍发射不进条件）
- 口径断代：2026-10-20 前落库快照的该键值不可比
- 单测：_test_bundle_cluster_factors（滚动簇键出窗归零、maxBlockBuyCircPct 保留反证）

### T6 崩盘接刀双门——7777 马斯克人生案（2026-10-20，实验 v27 37b19a9f）
- 单块 -88% 接刀：暴跌把市值砸进买入窗（量门市值门全过）是结构性漏洞
- 裁定：`drawdownFromHighest > -70 AND crashSpeedPctPerSec > -10`；mbd（maxBlockBuy）不单用

### T7 GMGN 三层门与 fail-open——乌龟/FAKER 案族（2026-10-17~20）
- 三层链：fire 因子 → preBuy → GMGN（`GmgnRiskCheckService` 5s 超时/5s TTL/inflight join；前序全过才真调=配额最小化）
- **fail-open 裁定（2026-10-20 乌龟案）**：API 失败/超时/未索引/冷却 → covered=0 放行——事故=GMGN IP 级 RATE_LIMIT_BANNED 三连拒买、恢复后 47s 才成交；GMGN 是附加风控层，不可用不得拦买点。**条件表达式评估异常（键集外/语法）仍 fail-closed 拒**
- bundler 门 75→65（2026-10-22 库 v31；65-75 段 17 票净 +0.0101=收紧略亏代价，样本薄照指令执行）；visitingCount 刻意不参与 hasAny
- 事故教训（v15 映射白名单 b053b87）：因子映射键集变更须对拍存量

### T8 e8da MAYA 极速票挤压——没买归因（2026-10-21/22）
- 票：MAYA 0xe8da305a…7777（flap 税币，18s 毕业）；v28 买了兄弟票 0xeb2f6eab…7777（26.4s fire）
- 叙事 R1 16:00:35 就绪，但全门通过窗仅 16:00:36.0-37.3（11 tick）；fire 评估节拍（200ms/1s 去抖）每次恒假
- 根因=**holders>=10（钱包段，sender 回查滞后 >1.5-2s）× mcap<12000（价格段，即时）评估时刻不相交**——极速票的买窗本质是「钱包段滞后 vs 价格段即时」的赛跑 → v28~v30 批次由此触发（T3/T4）
- 三坑：uuid 列范围查询静默空（22P02）；列名陷阱（无 side/name/created_at）；「blockNumber 桶×8 块」=每块一点 8 点封顶非「8 块一桶」

### T9 C84 买腿链路重构——触发模型上线（2026-10-17，v21 cf92cbd3）
- 新链路：叙事发起条件（FA 因子）→ 后台多轮分析 → 单一买条件（含 rating==2 OR ==3）→ GMGN；全部因子同一 FA 因子表评估，消除 fire/预检查两阶段因子漂移；unrated(9) 放行废止
- v19 量门撤销抢第一波（买条件删 buyVolumeBnb>=1.0、发起门 0.5→0.1）；关键不变量：**发起门量轴 < 买门可满足点**（库条目须维持）
- 发起门 0.1 调用量验证（200 新 token 抽样）：发起率 12%→17.5% 仅 +46%，绝对量 7-14 次/h 离瓶颈差 2-3 数量级
- Pingus 0xe786…7777 延迟归因：leadMs 9.9s 不是引擎慢——市值臂真那 5s 量门没攒满，量门攒满时市值刚上穿，等 slope 出值（≥4 块桶）才全过
- 互斥 fail-fast：trigger×call 同腿拒启；legacy 链整链保留

### T10 buy-v2 v15 三门+市值豁免——0x581a 案（2026-10-16 前后）
- 三门：量 1.0 / holders>3 / 市值<5K 豁免三门
- 方法论沉淀：**迟买归因=真 FA 逐 tick 重放法**（重放全量 ticks 记首破点，绝不能 fire 时点静态快照——方向都能反；后成全部买门分析的标准方法）

### T11 g80u40 双门案——桂花小鸟（2026-10-13/14，0xbe5a8a5a…7777）
- 回测对拍（220 票级）：g80（bundler≤80）拦 69 票净 **-26.0**（猪五花/SNORKL/CAT 大赢家全在高段，与 09-27 否决结论一致）→ 撤；u40（userPct≥40）拦 62 票净 -9.41（大赢家与亏票同挤 20-37 区间区分度不足）→ 留实跑观察
- 小王子 0x71b58f07…7777 案：TPAPre 快照 write-once 不翻案（「好票后面 GMGN 用户会增加」）→ FA 实时因子 gmgnUserPct（66ed250），90s 买窗内实时翻正过门

### T12 v7 三门对拍终局（2026-10-13）
- sameName 门删 / er 右臂 +0.77 / GMGN 门 +2.23；P4b=门拦截归因权威分类器

### T13 TPA tokenScore 门消融终局（2026-10-12，129 票对拍）
- 门净效应 **-6.99 BNB**、阈值曲线全档负单调（≥0.8 拦 5 票 -0.84 → ≥2.5 拦 60 票 -6.99）；拦截票胜率 52%=放行票 52%（分数零区分度）
- 13 票全景（09-28 定稿阈值 2.2）：score-only 拦 5/13 全亏票 0 误拦；「拦作弊需作弊形状信号（同秒等额批次等时间维度），非 TPA 调参」
- uniform 前置门同日否决（全阈值负；高 uniform 桶净正——「作弊者卖掉后散户接盘」定量成立）
- 谱系：09-27 母版 6(SOL)→BSC 1 BNB→2.2 score-only→10-12 消融→10-17 v21 TPA 段删除（enforce 无门控差异，条件不引用即无拦）

### T14 holderTrendCV 门否决（2026-10-03，231 票）
- 单主题类 35 票 in-sample 最优档，全类每档翻负（>0.25 档 -3.448）；火热票 holder 快速涌入本身就是高 CV 形状，高 CV≠对倒
- 结构性盲区：首买 <10s 票 CV=null fail-open，85 张 null 票净 +4.872 占全类总净额 **41%**——快枪票是利润大头，CV 门天然管不到
- 教训：立门前必须全类验证；同语料家族甄别因子缺口仍开放

### T15 d46b1b6c 买过滤 LLM 逐票归因（2026-10-0x）
- 评 3 胜率<评 2；虚高重灾区=产品发布簇；label-leak 教训（归因分母须剔除决策用了该标签的票）

### T16 再入场腿扩窗定论（2026-09-30，B0w2/B1w2）
- P2 扩窗配对回测 **+0.665/19h**（50 fires/10 exec）；机会后段集中（8/10 在 20:35Z 后）——首轮 12h 窗「微正」是截尾假象
- vr 门 B2 取消：router 门接管 71 票（净 -2.26）、vr 独有 19 票亏率 73.7% 但净额 +1.173 → 零增量负贡献
- 操作成规：回测对重建后必核验三件套（token 集合覆盖窗/追加腿 condition 有效措辞/窗口参数）——v1 追加腿恒 null 零触发与基线 bit-identical 假象

### 乙、因子口径

### T127 发行价口径换平台 curve 常量锚——currentVsLaunchPct 族分母不再用首笔成交价（2026-11-08；commit `df9c7a6b`）

- **问题**（用户发现，例票苍蝇 0x2a5fdaaf…7777/实验 68017ac6、小四 0xca7b4ed5…ffff/实验 cd5759bf）：`currentVsLaunchPct` 全族（BP 位置门/黄金点/CD reset 截窗、FA 因子、ladder v13 价格门）的发行价锚=**锚窗首可靠价**（≈首笔成交后价格），不是 curve 定义的真发行价。合约实证（详档 auto-memory launch-price-curve-constants）：**两平台都是 curve 定义的固定发行价**——four.meme 模板制 143 档（主流档 P₀=4496173469e-18 BNB/枚=初始市值 4.4962 BNB 占绝大多数，跨档闭式 P₀=K×8.66989e-19 五档全验，143 档初始市值横跨 ~700 倍）；flap BNB 盘 tier 制（主力档 CURVE_RH_BNB(20)：r=6.14、h=107036752 → P₀≈5.546e-9=初始市值 5.55 BNB，LibCurve `(1e9+h−s)×(eth+r)=k`）。旧锚失真两源：①首单滑点抬锚（主流档票 92% <1.33 倍，温和）②高价位模板票旧锚贴首笔均价、真发行价高得多（小四 maxRaising=1988.1 档 P₀=6.34e-7，旧锚 7.68e-7 失真 +21%；「首单抬锚 170 倍」旧归因**错误**——该票是模板高价档非滑点）
- **裁定**（用户原话）：「不需要我认为 fourmeme 使用主流档即可。flap 也是使用主力档即可。价格门的话只能是重新回测看一下效果了。」——**统一平台常量，不逐票 eth_call**；ladder/位置门阈值不重设计，换锚后重新回测对照
- **落码**：新模块 `src/market-analysis/launch-price.js`（零依赖叶子，防循环依赖）三态接口 `resolveLaunchPriceBnb(platform, quoteToken)`：'fourmeme'→FM 常量；'flap'∧无 quoteToken→FL 常量；其余（flap quote 盘/gang/未知/null）→**null=调用方保留旧口径**。五个消费点：①BP snapshot launch 族（launchPriceBnb/currentVsLaunchPct/athVsLaunchPct/minVsLaunchPct——常量锚恒有效不看 launchCovered，截窗长票/高价模板票失真消除；null 平台走 launchCovered 门+toFixed(10) bit 不变）②CD `computeMarketResetIndex(rows, platform)`（quote 盘判 rows 行 quote_token；service 调用点传 tokenMeta.platform；回归 runner 三调用点同步）③FA `currentVsLaunchPct` 分母 `_resolveLaunchPriceBnb(state.platform, state.quoteToken) ?? _relFirstPriceBnb`（_relFirstPriceBnb 首值冻结保留=quote/gang/TPA 域仍用；_asofRelFirst 审批时刻冻结刻意不动）④回测 TICK_SELECT_COLUMNS 加 `quote_token`（BacktestTickCache columnsTag 漂移→全量重拉一次设计内 ~4.5min/平台）⑤**顺手修回测两门 supply 断链**：BacktestEngine `_cheatGateEvaluateBinary`/`_bpGateEvaluate` 曾把 factorResults（因子表）当 faState 传→BP 市值族+CD supply 族锚恒 null（bt-v83/v84 702/707）；改传 `getTokenState(tokenAddress)`（与实时侧 FourMemeWssTradingEngine 同姿势）
- **单测七件**（策略=夹具 platform 缺席锁旧口径 bit 回归+常量锚专段价格域乘常量保百分比断言数值不变）：cheat_market_reset 35（B 段旧口径锁+C 段常量锚 FM/FL/quote/gang 四臂）/current_vs_launch_factor 21（G 段公式源码锁+常量字面量锁+H 段四平台臂）/buy_point_lib 455/cheat_detection_service 142（priceTicks 工厂价乘 FL 走真常量链路）/cheat_gate_engine 136（CD381 轨迹价换 FM 域百分比 bit 不变）/buy_point_check_service 39（pump 门常量锚专断言）/fourmeme_fa_factors 35（顺手补 CD381 漏更的 preCheatResult/priceBackToAlmostLaunch 白名单）
- **对照回测 bt-v85**（`ba242cca-2237-4e31-9807-75a87871b7ba`，克隆 bt-v84 同窗 2026-11-05 00:00~13:45:10 同配置 ladder v13+CD384+全量卖腿+signalGateReal，唯一变量=发行价锚代码；总时长 ~14min，含 tick 缓存 columnsTag 漂移全量重拉 ~9min）——**净 -0.4902 → +0.8112 BNB（改善 +1.30，完整窗口首次正收益）**：

| | bt-v84 旧首可靠价锚 | bt-v85 curve 常量锚 |
|---|---|---|
| BUY 信号 | 1442 | 1776（fire 面变化本身=锚差异读数） |
| 成交票 | 128（花 25.60 收 25.11） | **37（花 7.40 收 8.21）** |
| 胜率/每票期望 | 28.1% / -0.0038 | 29.7% / **+0.0219** |
| reset_insufficient 拒 | 281 | 346（破发域扩大→reset 触发面+65） |
| ④ early_sniper_decay 成交 | 100 票净 **-0.5693** | 29 票净 **+0.9485** |
| ⑦ restart / ① strong_backer | 14 票 +0.3169 / 7 票 -0.0866 | 6 票 -0.0855 / 0 票（被 ≤40 位置门拒） |
| t2/t3/N36 腿成交 | 15/8/3 | 0/1/0（价格门拦掉） |

- **读数**：①新锚下 curVs 分母换 curve 零点——主流档票（首可靠价>FM 常量）curVs 整体上移、flap 部分开盘砸盘票下移（来财 52.19→29.27），**价格门（≤80/50/20/10/40）实质大幅收紧**：开盘冲高④票批量被拒，剩下贴近发行价的④票=黄金形状大正；②大正票三保二——M4GA 0xba5ed45b +0.5152 与 0x78cd05cf +0.4088 两实验都成交，**来财 0xc84a0ff2…7777（+0.3017）v85 被 BP 门综合评估拒（bp_gate_assessment，8 信号全拒；curVs 更低非位置门——BP 盘型判读随锚输入变化，单票 Jev 方差待观察）**；③小四 0xca7b4ed5…ffff（高价档票，v84 -0.0109）如预期被拒；④v85 独有成交仅 3 票全小负（-0.06/-0.004/-0.009）；⑤误拒代价=restart/strong_backer 正票（0x962ba5c2 +0.2234、0x165d20f5 +0.2008、0x373b917c +0x2002 等被位置门拒）——价格门阈值按旧锚校准，换锚=阈值等效收紧，**是否重新校准阈值待用户裁定**（现状=严格版已净正）
- **⚠️断链事故（2026-11-09，用户复盘 0x32f18a98…7777 涨幅质疑发现）：上表 bt-v85 对照结论作废**——TICK_SELECT_COLUMNS 加了 quote_token 列、FA state.quoteToken write-once 捕获点（processTick tick.quote_token）也在，但**两处上游组装对象都漏传该键**：①BacktestEngine._loadWssTicks 的 this._ticks.push 组装；②flap collector _feedFa 的 FA.processTick 组装（decoded.quoteToken 在场未透传）→ flap quote 盘票 state.quoteToken 恒 null → resolveLaunchPriceBnb('flap', null) 误判 BNB 盘用 FL 常量分母（正确=quote 盘无常量锚→旧口径首可靠价）。**bt-v85 信号面 162 token 中 128（79%）是 quote 盘票 curVs 全部失真**（例票 0x32f18a98：正确口径 07:06:19=+11.12、误 FL=+13.24；首可靠价 6.03e-9 vs FL 5.546e-9 per 票失真方向不定）；**cheat 门 CD 侧（service 拉 DB 行自带 quote_token 列判对=旧口径）与 FA/腿门/BP 门分母分裂**——CD382 日志「最低 11.1%/6.5%」=旧口径、trendFactors curVs=FL 口径同信号两读数。**实时链（虚拟/live）同款断链但零污染**（T127 部署 df9c7a6b 后无实时实验运行）。修复=两处组装对象各补一行 quote_token 透传；单测 _test_backtest_quote_token_passthrough.cjs 9 断言锁死（FA 三态互异功能锁+两处源码锁+write-once 首个非空捕获语义）；**对照须 bt-v86 重跑**（bt-v85 终态不能重跑——BUY 信号行翻倍污染红线）

### T127 续：quote 盘发行价锚同 FL 常量——赵公主案（2026-11-09；commit `242f5769`）

- **案由**（赵公主 `0x5793b7ead75851206529f98cfe89db54511a7777`，bt-v89 `b7941b0c` 亏损 Top1 -0.0867，BP53 ultra_router_entry 豁免放行票）：用户目测「买入的价格是 near_launch 吗？目测要更高」——门链判 curVs=38.5（≤40 放行），但该分母=**首 tick 8.26e-9**（quote 盘首笔成交价=常量×1.49，开盘 1.675 BNB 大单冲击后）非 curve 零点。四轮追问（定了常量吗→这是 BNB 价格吗→默认初始价格对的上不→落码）实证：**quote 盘（flap 非 BNB 计价）池初始价就是 FL 常量**——wss_events token_quote_set 近 400 票中 389 零成交（97% 无人交易顺带留档）、11 张有成交票首 tick（price_bnb=换算后 BNB 域）全部 5.10~5.68e-9、**p50=5.55e-9=FL 常量 1.00x**（11/11）——T127 调研「per-token snapshot 定价（QuoteCurveAuth fromPrice USD 逐票可变）无常量可言」结论**实证错误**，生态同 four.meme「43 档但主流档占绝大多数」
- **域澄清（调查中误判教训留档）**：FA signal metadata 的 `launchPrice=0.000005897` 是 **USD 域旧前端兼容键**（=price_bnb×lastImpliedBnbUsd≈714，FA 注释「兼容旧前端」）非 BNB 域分母——曾据此误推「quote 盘发行价 1063 倍高于常量、用常量会 +170,000% 全灭」后认错修正；DB `wss_price_ticks.price_bnb`=**BNB 域**（flap collector 落库前 quote→BNB 换算，赵公主首 tick 三列自洽：bnb_amount/token_amount=6.45e-9 均价 < 边际价 8.258e-9，大单冲击 28%）；FA curVs/BP snapshot 全 BNB 域同源自洽无双重换算
- **裁定**（用户原话）：「落码吧，quote 盘也直接用常量」——`resolveLaunchPriceBnb` flap 分支恒返回 `FLAP_LAUNCH_PRICE_BNB`，**curVs 分母三态塌缩成两态**（flap 无论 quote 与否=FL 常量；fourmeme=FM 常量；gang/未知=null 旧口径）；quoteToken 参数保留（调用方签名不变，透传链现存消费者=毕业阈值学习 per-quote/PCS 二跳路由）
- **影响面**：quote 盘票全部 curVs 族载体一致收紧（锚下移 8.26e-9→5.55e-9 → curVs 变大 → 价格门更严）——BP 位置门（⑥≤10/⑦①⑤⑧=40）、CD381 priceBackToAlmostLaunch（锚 ≤+10）、CD382 reset 截窗（exitThreshold=launch×1.1）、FA 因子、ladder NL/RL 价格门；与 BP56「门链全部放行出口价格上界统一 near_launch」同向
- **对拍（182 达成）**：赵公主 11:17:12 锚 BP 门重判——curVs 38.5→**107.3**、综 neutral(ultra_router_entry exempt curVs:38.5/router:30.7)→**poor(pattern_gate)** 翻拒 ✓（④桶 early_sniper_decay 0.90、router60=30.7 照旧 ≥30 但 BP56 价格腿 curVs≤40 失效拦截）；CD 侧 grade=healthy 不变（散户盘非作弊盘，拦截本就在 BP 门层）。买点价 1.1498e-8÷FL=+107.3% 超 near_launch ≤40 近 3 倍——-0.0867 亏损正是 quote 盘首 tick 锚偏松放走的
- **单测三件同步**：current_vs_launch H 段 quote 盘断言改常量口径（3FL/FL−1=+200 vs 旧口径 +50 数值互异锁死）/backtest_quote_token_passthrough 三态→两态改写（A/D 段口径统一锁，B/C 源码锁保留防透传链再删）/cheat_market_reset C4 quote 盘=FL 常量；本地+182 全绿。**存量失败留档**：cheat_mem_pull_ticks D2 `pull.fromMem` 源码锁断言（现实现为 `pull0.fromMem`，rename 时断言未跟上，与本轮无关待裁定）
- **回测记账域留档不修（调查副产品）**：BacktestEngine 虚拟成交价 `signal.price` 为 USD 域 → ÷BNB 预算枚数虚低 ~714 倍，但买卖同域抵消**净盈亏正确**（=0.2×卖买价比）；trades 行 unit_price 语义标错域——是否立案待用户
- **回测对照 bt-v90 `cebf56f5`**（v89 克隆同窗，唯一变量=quote 盘 FL 常量锚；BUY 1642 信号/成交 65 票/净 **+0.6126** vs v89 +0.9261/73 票，-0.3135 仍正收益）：
  - **赵公主细读（核心验证票）**：v89 11:17:12 executed（ultra_router_entry curVs 38.5）-0.0867 → v90 四条信号常量口径 curVs 逐步回落 **75.5→62.5→48.7→31.5**，前三条 pattern_gate 拒（>40），11:18:16 第四条 **BP46 高热近价豁免放行**（sniper_decay_heat_price：heat=high ∧ openShare 66.2<80 ∧ curVs 31.5≤40）gates_passed 成交 → 净 **-0.0112**（-0.0867→-0.0112 缩 87%）——新锚不是把票拒掉，是**把买点从 +107% 山顶压到回落段 +31.5%**，位置门按设计工作
  - 换手面：v89 独有 15 票合计 ≈**+0.09**（翻拒面=收紧代价，含 0xea7886d5 +0.2941 大正票——BP53 对拍正票被新锚价格腿误拒）；v90 独有 7 票 ≈**-0.12**（新增面全小亏）；其余净差在共有票买点移动
  - **豁免通道×净额（v90 票级）**：stall_burst 4 票 +0.4506 ＞ activity_ultra 12 票 +0.1603 ＞ activity_high 42 票 +0.0698 ＞ healthy 直过 7 票 **-0.0682（唯一净负通道）**；**亏损 Top5 单票全部 activity_ultra**（0x45ec0489 -0.0948 t0b/0x68bb8cd4 -0.0740 t0a/0xc62d2dff -0.0660 t3/0x04323e04 -0.0634 t0a/0x75d5286d -0.0614 t2=BEM）——「单票亏损深度集中 ultra 豁免」成立（用户观察印证），但 ultra 通道净额为正（0xc84a0ff2 +0.4023/0x32f18a98 +0.1592 两张正票同域）——**与 CD384 挂账「activity 豁免域=唯一亏损源待裁定（CD379×门链联合校准）」同形状并档**
  - 结论：quote 常量锚方向正确（单票最大亏损直接砍掉、BP56 价格腿钳制生效），代价=误拒面 ≈+0.09 与买点整体后移——口径修正非策略优化，窗口净额下降为知情取舍
- **余留**：生产 quote 盘票 curVs 分布观察（首个引用实验吃到）；价格门阈值按旧锚校准问题（T127 原余留）在 quote 盘侧同解——换锚=等效收紧，重校与否待裁定

### T17 信号/执行双口径——0xc7fe 案（2026-10-15）
- 事故：fire 锚 1.1445e-8 → 检查 12s 冲高 +23.6% → 成交价介于中间 → 峰值从成交时刻起算 → P11 回撤臂不具资格走 P2 止损 -53%（反事实 P11 提前 75s 多回收 ~+50%）
- 裁定：**信号体系全用 fire 时刻/价格**（markBuyFire pending 双轨峰，peakAny/peakRel）；`holdDuration`=fire 起算，新键 `realHoldDuration`（物理持有）+ `buyExecutedPriceBnb`；止损时间臂读 realHoldDuration，**P4 腿须显式 realHoldDuration>10** 保「成交后 10s 缓冲」
- 回测 parity 红线：无 pending 标记时 setBuyState 逐位退化旧行为；单测 _test_prebuy_peak_backfill

### T18 holderTrend slot 化 11 键（2026-10-14，d0cf735，buy-v2 v10）
- 10s 墙钟桶 80s 窗 → **blockNumber 桶×8 块≈4s 窗**（同块覆盖/8 块封顶；与价格接受链解耦——离群/零价 tick 照推进）；slope 出值 ≥4 点≈2s（旧 40s）
- W=8 定长数据：182 重放 48h 6000 盘/941 票/86,508 评估点——区分度对 W 平坦（22-25pp），翻转率是主效应（W4 15.5%→W8 7.1%）
- 买门配套：`holderTrendSlope > 0` **NULL fail-closed**（旧 OR NULL 臂在 4s 语义下近乎恒真=门不存在）
- 历史断代：键名原地改语义，旧信号 metadata 不可比；FactorBuilder slim 补 11 键（序列不可重建，不落库即丢=买门复盘唯一数据源）

### T19 act* 8 键活跃度滑窗（2026-10-15，155cb0b）
- 取代同日删除的 cycle 分桶路由【T34】；`actBuyBnb/actSellBnb/actNetBnb/actTrades/actTraders/actBuyers/actSellers/actNewTraders`，`activityWinMs` 默认 10s
- 要点：wallet=sender||trader；照计语义（无 outlier/chainLate 过滤，与 tradeCount 同口径）；空窗全 0 非 null（写条件不用 IS NULL 防 null 拦）；禁 Date.now；与 tickBuildSkip 天然无互斥
- 单测 _test_activity_window_factors（44 断言）

### T20 sniper 判定+持仓因子（2026-09-22~24）
- 判定标准：tc>=100 & (hold<300s | null+sym<0.1)；画像 miss=非 sniper
- sniperHoldingPct <50 门 354 票验证；拦截伴随 SnipersWallets≥2

### T21 top1BuySharePct + tokenAgeSec 秒键（2026-09-24，fc574c2）
- 90s 过期洞（EarlyParticipant 窗过期后 top1 不再更新）→ FA 加 tokenAgeSec=age×60 同源双路径修正；+2.114 验证回测

### T22 FA 因子清理+周期冷档（2026-10）
- 删 68 死键（保留三类：条件引用/白名单/观察键）；tps 分母按存活归一+cycleEarlySec(90) 修冷档起步延迟

### 丙、对倒 / sybil / 集中度案族

### T66 sybil 买门删门反演——维持现状（2026-10-25，v37 ca8f9493+v36 cf3d8177 全量 10,389 票逐 tick 重放）
- 假设：「syb 高不是坏事」→ 删 `sybilClusterHolderCircPct < 35` 子句 A/B 重放（v36 买门 JS 化、叙事门恒真做差分；名单=10-25 版 570 钱包；**对拍=实际成交 24/24 全落 BOTH**）
- **NEW 14 票**（其余门全过、仅 sybil 拦）× 真卖腿模拟（17 腿全形状：3.5s+5tick 确认窗/cooldown/4 卡记账）：**14/14 全亏，均值 -24.6%（-11.4%~-38.5%）**；出场=[11] 回撤×6、[4] 市值带+量弱×7、[2] 止损×1；无一摸到 +50 止盈腿（卖前最高峰 +47.9%）；全窗峰 +112~+133% 的三张（金铲铲 0xeeb391a7c79a5e38470ba8ab345b4d5f0e5f7777 / 币安拉新 0xac02e7b4383958b7da3993082b36ce2d57277777 / 小航 0x760a0ec0a95ce61a158616dcb94d9542df647777）全被 [11] 回撤门在暴涨前甩下车（峰 +17%~+48% 后回撤 35% 触发全清，大 pump 在清仓之后）
- **关键形状**：[11] 出场主力是回撤门非止盈门（峰≥+10% 后自买后高点回撤 -35 全清）→「涨超 35% 就不赔」不成立，保本需峰值 ≥+53.8%（0.65×峰值 ≥ 买点）；与 T64 同一 whipsaw 课题
- **EARLIER 20 票**：等 syb<35 平均买贵 ~12%（BNCB Bank 0xc0c17f622c… +53.9%、火星人马文 0x4b0da40d73… +36.2%、松弛蛙 0x1d2e1ad229af6c7809d2a3d87939559eb4c47777 +28.4%；20 中 14 票提前买更便宜、仅 2 票实际更便宜）——等待代价真实存在但小于拦截收益
- 裁定（2026-10-25）：**sybil 门维持现状**；代价面在意时方向=调阈值/豁免形状而非删门
- caveat：narrativeCategory/issuerAccountState 两腿重放无源恒不触发（保护性早清缺席=模拟偏乐观，实际只会更差）；flap 毕业腿无 funds_bnb 不触发（14 张全未毕业无影响）；只测单一子句（人气门 buyVolumeBnbExSybil/holdersExSybil 本身仍扣簇钱包）
- 工具=scripts/sybil-gate-ab-replay.cjs、scripts/sybil-new-sell-sim.cjs（182 跑）

### T23 GMGN 蓝筹验证八族 FAIL（2026-10-23）
- 八族验证全 FAIL 收口；48 票+182 重启待裁定。详档 auto-memory gmgn-bluechip-validation

### T24 copy 名单+双因子——FLY 案（2026-10-16，2026-10-18 扩编）
- `maxCopyWalletHolderCircPct`=名单钱包**单钱包最大**净持仓÷流通（刻意最大非合计）；名单 null→恒 null→`<N` 恒 false=**fail-closed**
- famous 名单独立于主名单（scan --commit 不影响）：`famousCopyWalletCircPct < 15` 主门 20 的收紧门
- 名单=350 钱包；维护=重跑 scan --commit → push → 重启实验（静态快照，滑掉的手工钱包人工保留）

### T25 sybil 大簇合计门——乌龟案（2026-10-20，bcc786a，buy-v2 v25）
- 乌龟 0xb2782a4a27b1fc104c377a06e3cf455ca0fe7777 四钱包 co=116~165、同步卖 84~142、等额买 88~122 却不在 350 名单——主名单 memberNeedsLeader+minFollowers 剪掉「三五钱包闭环抱团谁都不算 leader」的 sybil 小簇
- 单钱包口径对分仓簇天然漏检：fire 时单钱包 10.4% 过 famous 15 门，**合计 38.9%**
- `sybilClusterHolderCircPct`=簇内钱包合计正净持仓÷流通×100；<35（v22-v24 111 票回放：拦 26 票、误伤 5 正票，被拦净 -0.0217=总亏损 58%）；155 簇/783 钱包
- 0 语义（2026-10-22 同 famous）：文件缺失/空→恒 0 放行；生成脚本 build-sybil-clusters.cjs（强边 co≥50 ∧ 同步卖/等额≥0.5 → 连通分量 size≥3）

### T26 Agentum project 地板+launch* 等额簇（2026-10-0x，4671b01）
- project 类 5.5K 地板；launch* 前缀等额簇 4 键；币安丝删门；GMGN BSC 量字段不填充坑

### T27 鲸元卷同块等额簇（2026-10-0x）
- **同块等额簇相对差<1e-5 才是分离信号**（松散同额不算）；详见 auto-memory equal-amt-cluster-jingyuanjuan-case

### T28 猪五花 tpw<4 门（2026-09-2x，0x…7777 sybil 案）
- tradesPerWallet<4 拦职业钱包簇；六裁定；uuid 无序 keyset 跳行坑

### T29 Konasu bundle 门时序洗白（2026-10-01 前后）
- 首买+10s 窗时序洗白（bundle 门只看首买块，跟单块分离）；豁免臂短路 90.7%

### T30 7777 尾号团伙（2026-10-0x）
- vanity 地址尾号团伙 sniper-like→retail 反向盲区（先快抢后接盘的反向画像）；TPA 双盲区

### 丁、卖腿 / 止损 / 毕业卖

### T170b almost_launch 断流延长两档化：60s→90s + 破发档 180s（FA 新键 currentVsFloorPct=现价 vs T130 地板刻意不吃滚动最低）（2026-11-18；案源 bt-v153 `d3453504-03d5-480c-89e0-483db930361c` token `0x88edc0d6e4ba98eadf4b6f86b41540a438d67777` signals 页复审——用户先质疑「almost launch 的断流卖出延长到 1 分钟半是不是没搞」，取证=该票 **61s 卖出其实已是 T170 60s 延长窗耗尽**（最后足额 09:17:40 → 卖出 09:18:41=60s+1s 节流扫描第一拍；信号名 `_emitStallCloseSell` 固定拼基础阈值 `_stallCloseMs` 显示「40s」=展示冒充误导），随后裁定两档化）

**用户裁定原话**：「almost launch 改为 1 分半吧。如果是已经相对 配置/首买价格 -5% 以上，也就是破发，则延长到 3 分钟（注意这里应该不是 currentVsLaunchPct，currentVsLaunchPct 是相对于配置价/首买价/已经历的最低价 的上涨幅度，而这里必须要去掉 "已经历的最低价"，否则如果之前就破发过，这里就只能比之前的破发价还要低，这不行）」。

**立法**：stallClose 域延长单档→两档——①almost 档（检测时点 `currentVsLaunchPct ≤ +10` 含破发）阈值 60s→**90s**（`almostLaunchStallMs` 缺省 90000）；②新增**破发档**：FA 新键 **`currentVsFloorPct`**（现价 vs **T130 地板=min(平台常量, 首笔买入可靠价)**，**刻意不吃 T134 滚动最低**）`≤ −5` → **180s**（`breakdownStallMs` 缺省 180000）。两档恒 `max(stallMs,·)` 只延长不缩短、各自显式 0=关对应臂、因子 null 对应臂 fail-closed 不触发（两臂独立——curVs null 时 floorPct 在场照走破发档）、破发档优先（更深域更长窗）。

**⚠口径立法核心（用户点名坑）**：破发判定**不能吃 currentVsLaunchPct**——该键分母=T139 完整地板 `min(常量, 首买, 滚动最低)`，历史破发过的票滚动最低垫低地板使 curVs 变成「相对历史最低价的涨幅」：票曾深砸 −50% 后回弹到发行价下方 −7% 时 curVs 显 +86%（almost 域外漏延长），真实位置是破发。破发档锚与 `launchMinVsFloorPct`（T145）同分母（T130 地板）不同分子（本键=现价当下状态锚，彼键=滚动最低历史事实锚）。单测 K2 锁死分叉形状。

**实现**：纯函数 `core/stall-close-almost-launch.js` 重构两档（`resolveStallCloseExtension` 返回 `{almostLaunchMs, breakdownMs}` 双臂+`effectiveStallExtension` 档位判定唯一出口返回 `{ms, tier}`；旧单档 API `resolveAlmostLaunchStallMs`/`shouldExtendStallWindow`/`isAlmostLaunchDomain` 退役）；两引擎同判——实时 `_scanStallClose` 越基础阈值后判档（档内 ≤ms continue）；回测域内耗尽真卖重锚 **档位阈值点** asOf（almost 90s/破发 180s 各自重锚，域外保持 T104 基础检测点 parity 不变）；**信号名修**：`_emitStallCloseSell` 显示实际生效阈值+档标注（`无成交超时(90s·almost_launch域延长)`/`(180s·破发域延长)`/域外原 40s 形状），延长臂卖出不再冒充基础阈值（本案复审被误导的直接根因）。FA 键集白名单/FactorBuilder 快照透传/两引擎 ctor 启动日志同车。

**单测**：`_test_stall_close.cjs` E 段重写 79/0（两档归一化七形状/档位判定含 ★历史破发回弹票 curVs=+86 域外但 floorPct=−7 → 破发档接住/实时破发档 95s 不卖 185s 卖+档位透传/回测双档重锚 asOf/fd57 事故现场反证保持）；`_test_current_vs_launch_factor.cjs` K 段 9 断言（K1 无新低两键同值/★K2 两键分叉/K3 低开票破发 −6.25/K4 恰界 −5/K5 null/K6 快照透传/K7 源码锁=本键发射段不含 `_minRelPriceBnb || _firstBuyPriceBnb` 原料防将来误换 T139 口径）；FA 键集白名单 35/0 补登 currentVsFloorPct。

**案例档位验证（0x88ed flap 票）**：末足额 09:17:40 curVs（T139）=+8.84%（与 SELL trendFactors 记录精确一致）→ almost 档；floorPct（T130）=+0.78% > −5 → 非破发档。新口径下该票 91s 卖（90s 窗+1s 节流，较旧口径多等 30s；下一波流量在 125s 后 90s 窗仍接不住=该票时序本身不翻案，fd57 形状（5s 后来流量）由 90s 覆盖）。

**生效语义**：引擎级机制零库改动，存量实验 config 不变自动吃新缺省（显式 `almostLaunchStallMs`/`breakdownStallMs` 可分别覆盖/关闭）；生产/回测下轮重启生效。**余留**：破发域 180s 延迟离场代价面（阴跌票 3 分钟才走）待窗口实验观察。

**同日追裁定两件（0x86a6d63d…7777 复审引出——该票 10:34:26 断流 40s 全清时 profitPercent=+107.5%、curVs=+142.77%，断流边界砍在高浮盈位）**：①**基础 stallMs 模板默认 40000→50000**（用户裁定原话「默认断流卖出时间，也改为 50 秒吧，再救一点 case 回来」——文档/克隆模板层改动同 2026-11-17 30s→40s 先例，引擎不加缺省：stallClose 段在但 stallMs 未配仍=机制关，存量实验显式配置不变）；②**断流卖出信息 signals 页展示**（用户裁定原话「页面上断流卖出信息，也请展示对哈」）：两引擎 `_emitStallCloseSell` 挂 `stallCloseInfo={stalledSec,tier,effectiveSec}` → 卖信号 metadata `stallClose` 段（回测侧 TradeSignal metadata 显式白名单透传）→ signals 页 SELL 行 extraInfo「断流: Ns·almost_launch域延长(90s)/破发域延长(180s)/无标注=域外基础阈值」（模板 ?v=4.63，五层冒烟 34/0）。

**T170c 破发档撤回（2026-11-19，d345c `2fe55b27-e275-4792-b3bd-e815bb045be8` 对拍否证，用户裁定原话「好，破发档撤销吧」）**：d345c=d345b 同窗同配置（36h win1012/ladder 十四腿+18 卖腿/signalGateReal/T186 pumpArmHold）唯改 stallMs 40000→50000+182 现行代码 `f2548323` 两档机制（d345b 跑在旧 T170 60s 单档代码上——启动日志「延长到60s」实锤，本对照=代码+配置双升级；⚠d345b 启动时 182 未同步 9a57d275，并行 T186 会话用本地未提交改动跑三段对拍）。**整体打平**（+5.1515/108 票/46.3% vs +5.1915/107 票/49.5%），**分档拆解定生死**：域外 50s 档 14 票 **+0.0962**（9正/5负，四小龙 +0.0574/AU +0.0352 等被救回）+2 张多等到流量重开不再断流 **+0.0927**（全正）=50s「再救一点 case」立法方向实证正确；almost 90s 档 3 票 −0.0461（2正/1负，C总SI −0.0581 主导，样本小）；**破发 180s 档 12/12 全负 Σ−0.1515 零翻案**（瑞娅 −0.041/Lora −0.0285/面包又鸟 −0.0239/치이카와 −0.0238 等）——「价格已破发=再跌空间小」假设被否证：破发域断流的票恰是**还在阴跌**的票，多等 3 分钟没有恢复期权只有延迟离场代价（T170b 落地时留的观察项闭环）。**撤回落法=T120 缺省退役同款**：`resolveStallCloseExtension` 破发臂缺省 0=关（显式 `breakdownStallMs>0` 可恢复），机制代码/FA `currentVsFloorPct` 键/信号名档标注/stallClose metadata 段/单测 EXT_ON 形状全保留；克隆链抄基底 config（无键）不再吃到 180s。单测 87/0（E0 增撤回锁死两断言：缺省配置破发票 curVs 域外不延长照卖/域内落 almost 档非破发档）。d345c 实验行保留（completed，数据在案）。

### T183 因子卖出过滤门双扩：smartHold 聪明钱臂 + pump 失衡臂签名管辖（2026-11-18；案源 bt-v150 `8ebaccce-62c6-4209-a2a0-40f361c49bf9` token `0x2f17249e8d291ecb422fc5c0fc0eb313b7a57777`；用户裁定原话「卖出信号过滤中，除了基于 famous，也把聪明钱的买入行为放进去，如果聪明钱也在买入，那么挡住卖出」+「卖出臂 realHoldDuration >= 30 AND sinceEntryNetBuyRatio >= 90 AND sinceEntryBuyBnb >= 1 也要过这个过滤」）

- **案源取证**：BUY 18:23:15 @6.54e-9 → **P5（pump-imbalance-exit v3 泵失衡臂）18:23:49 全清 @1.02e-8，pp=57.54**——T157c 管辖门 `profitPercent>=100` 恰好放走（泵失衡臂常在 pp<100 触发=结构性缝隙）；卖后 5min 最高价 **+479%**（1.02e-8→峰值 ~5.9e-8）。卖前窗盘面：famous roster 35 址零命中；**聪明钱 `0xb959d86f…0ad7` 卖前 2s 买 0.0494 BNB**（唯一窗内命中；60s 窗聪明钱零卖出）——famous 0.1 大买线漏拦该笔 → smart 线独立定线 0.02。
- **聪明钱载体立法**：名单=`data/kol-study/smartmoney-accum.json` **sources.smartmoney 键集**（GMGN `/v1/user/smartmoney` 流快照 union 累积，182 持续采集——signals 页 🧠 标记 `/api/rosters/smart-money-wallets` 同源单一真相；sources.kol 对照流刻意不进=KOL 载体归 famous roster 防双语义；本案时点 158 址/24 快照）。FA `loadSmartMoneyWallets()`（famous loader 同模板：幂等+在途去重；**文件缺失=空 Set fail-open 不抛**〔data/ 研究工件非必配，实验机无文件=臂未启用不锁死卖出〕；schema 不符才抛）；两引擎 ctor 在 famous 装载后同钩子装载（fail-open warn）。**静态快照语义**：进程启动加载一次，累积器更新须重启实验进程（famous roster 同款）；回测前视声明=名单是采集时点快照（copy/sniper/famous「启动加载当前态」同款已接受近似）。
- **FA 流三件（T137 逐行镜像）**：`_noteSmartFlow`/`_smartSellWindowBnb` 双段喂食（价格段 `!deferWallet` 门 + wallet 段 `smartBotEligible` 补跑，每 tick 恰计一次；不依赖价格区间——HOLD 关心「还在入场」行为本身）；state `_smartBigBuyLastAt`（Math.max 防回拨）+`_smartSellEvents` 事件环（摊销裁剪保 5×窗）；发射键 `sinceLastSmartBigBuySec`（null=从未有大买/名单空 → 不命中 fail-open）+`recentSmartSellBnb`（0=无卖出有证据零值）；参数 `smartBigBuyBnb: 0.02`（**刻意低于 famous 0.1**——GMGN smartmoney 流钱包单笔规模小于 KOL，立法案唯一命中 0.0494；与 smartBotMinBuyBnb 参与线同值）+`smartSellWinMs: 60000`；FactorBuilder 快照两键透传。
- **smartHold 臂（factor-sell-filter.js）**：`smartHold:{maxSinceBuySec:180, sellReleaseBnb:0.4}`（famousHold 同窗同释放线；`enabled:false` 一键单关回滚 T157 形态；省略=全默认开）。拦截=管辖内 ∧ sinceLastSmartBigBuySec≤180 ∧ recentSmartSellBnb<0.4；**双臂独立判、双中 famous 优先留痕**（rule='famous_hold'，info 带两臂判据+阈值）；管辖判定=pp≥minProfitPct **∨ pump 臂签名**（见下）。旧配置（无 smartHold 键）归一化后自动带 smartHold=新行为对存量实验即刻生效（用户立法意图=加法扩展；单关开关留回滚）。
- **pump 臂签名管辖（第二条裁定）**：触发腿 **condition 引用 `sinceEntryNetBuyRatio`**（T113 泵失衡全清家族唯一签名键——三防线保证真键；**子串匹配非条件文本清单**，T157b 全文匹配退役不复活：v3→v4 改阈值不影响识别，单测 J11 反证锁）→ **无论 pp 过门**（含 pp 缺失——腿自身触发已是明确卖出意志，pp 不构成放行条件）。语义自洽：泵失衡臂「他人净买极失衡→顺势兑现」的卖出证据与 HOLD 证据同源——famous/聪明钱还在入场时该臂最不该卖（本案正是聪明钱买 2s 后被全清）。
- **端到端重放**（`scripts/tmp-2f17-replay-t183.cjs`：真实 roster+真实 266 ticks 过 FA 链上真序重放）：卖出帧 pp=55.08、sinceLastSmartBigBuySec=2、recentSmartSellBnb=0 → P5 腿 blocked=true rule=smart_hold pumpArm=true；P7 对照腿（pp<100 非 pump）放行=存量语义不变。⚠重放伪影教训：按 block_time 排序喂 tick 时同秒行乱序（127258231/244 先于 127258230/210）触发 chainLate 拦真价链 → **重放必须 (block_number, log_index) 链上真序**。
- **影响面扫描**（`scripts/tmp-t183-impact-scan.cjs`，bt-v150 全部 SELL）：策略腿卖出 61 条（stallClose 等保命腿 101 条不走策略评估天然不管辖）中**新增拦截 7 条**——pump 管辖 3（P5 pp=86.0/57.5/53.9 全 <100 域）+ pp≥100 域 smart 臂 4（P7×2/P10×2，pp=101~139 famous 不在场而聪明钱在窗 38~89s）；**前向对照 7/7 卖后 5min 最高价>卖价（中位 +109.4%），零反向例证**（上界口径=完美逃顶假设，真实收益取决于后续卖腿；但方向零「拦错」证据）。bt-v150 原有 1 条 famous_hold 拦截行保持不变（famous 优先+臂判定逐位同 T157c）。
- **单测**：`_test_factor_sell_filter.cjs` 92→**129** 断言（I 段 smart 臂判定树 15：命中/出窗/释放线/null 容缺/双中 famous 优先/单关回滚/阈值覆盖；J 段 pump 签名管辖 12：立法案帧 P5 pp=57.5+smart 2s 拦截/非 pump 对照放行/两参调用向后兼容/pp 缺失仍管/无 HOLD 证据放行/观察键单引用不触发/famous 臂同受管辖/阈值漂移抗性/引擎包装透传腿；K 段配置归一化 9：smartHold 未知键/负值/enabled 非 bool/非对象/**famousHold 省略时 smartHold 非法同报错（早退分支漏检首版反证）**/常量锁）；`_test_since_entry_factors.cjs` 增 M 段 14 断言（立法案 0.0494 命中 0.02 线/0.02 贴线/0.0199+非聪明钱不记/Math.max 防回拨/卖行进环+60s 出环/空名单与未加载 null/探针收键/FactorBuilder 透传/loader 源码口径/双段写点在场）；`_test_fourmeme_fa_factors.cjs` 白名单 155→157 登记两键（35/0 全绿）；signals 前端冒烟两件全绿（smart-money-marks 17/five-layer 34，模板 ?v=4.62）。
- **部署注意**：①实验机须有 `data/kol-study/smartmoney-accum.json`（182 同机天然在；本地/其它机缺文件=smartHold 恒放行 fail-open）②存量实验 config 无须改（smartHold 默认开）；单关=`factorSellFilter.smartHold.enabled:false`③累积器更新后须重启实验进程。**余留**：生产分布观察（smart 0.02 线灵敏度——名单仅 24 快照仍在积累，覆盖面随采集扩大）；pump 签名键若未来他臂复用 sinceEntryNetBuyRatio 会误入管辖（当前唯一消费者=pump-imbalance-exit，单测 J9 观察键反证锁相邻）。

### T128 拱形臂持仓期化：mcapPeakBnb/secSinceMcapPeak/mcapRiseHalfSec 三键从 token 全生命口径换入场后峰轨道（2026-11-09；commit `3641316a`；用户指令「卖出策略也需要调整一下 mcapPeakBnb > 20.1 AND secSinceMcapPeak >= mcapRiseHalfSec mcapPeakBnb/secSinceMcapPeak/mcapRiseHalfSec 改为持有后的 Peak（其它的类似臂也要换）。否则如果Peak在持有之前，会很快卖出」）

- **事故形状（用户报告「如果 Peak 在持有之前，会很快卖出」）**：T107 三键原口径=token 全生命（`state.highestPriceBnb/highestPriceAt/firstTickAt`）——票先冲高大峰（mcap 30 过 20.1 门）后回落、策略在回落段入场（入场市值 15 未过门）→ 旧口径拿**持有前**的峰 30 过市值门 + secSinceMcapPeak 已流逝巨大 + X/2（=全生命涨程/2，持有前完成）也早过 → **入场即秒清**（拱形臂把上一轮行情的峰当作本仓的拱顶）。bt-v90 系回测多票「买入数秒即 T107 全清」同形状。
- **换轨道（与 secSincePeak/peakMarketCapSinceLastBuy 持仓期族并轨）**：`mcapPeakBnb`=`pos.highestPriceSinceBuyBnb×totalSupply`（入场后峰价；setBuyState 初始化 `Math.max(buyPriceBnb, state.currentPriceBnb, pend.peakAnyBnb)`——入场时刻现价/挂起峰不低于锚，fire→成交窗冲高不丢）、`secSinceMcapPeak`=(now−`pos.highestPriceSinceBuyAt`)/1000（now=buildFactorMap 入参回测虚拟时钟）、`mcapRiseHalfSec`=max(0,(峰时刻−`pos.buyTime` 成交锚))/2000（**X=本仓入场→峰的涨程**——条件求值器无算术文法预计算惯例保留）；峰推进任意接受价轨（outlier/chainLate 不推、尘价照推，与 secSincePeak 同门同价流）；无持仓 → 三键 null fail-closed（marketCap 族惯例；卖腿仅持仓期评估零影响）。消费面唯一=mcap-arc-fullclose v1 卖腿（BP snapshot 的 mcapPeakBnb 是锚窗口径独立实现不动；FactorBuilder 快照键名不变）→ **in-place 语义改：库条件串零改动、无版本 bump**。
- **语义细节**：再破新高 → 峰推进=计时归零+X 变大（X/2 只会长不会缩）；**X=0 退化保留**（入场即峰且入场市值>20.1 → secSinceMcapPeak>=0 恒真=过门即清——忠实口径非兜底；当前 ladder 入场市值普遍 <8 BNB 该形状罕见）；fire→成交窗冲高回填使峰时刻可早于 buyTime → max(0,·)=0 同归 X=0；事故形状反证=持有前峰 30+入场 15 → 持仓期峰 15 不过门**不再秒卖**。
- **单测** `_test_mcap_arc_exit.cjs` 重写 44 断言（A 未持仓 null／**B 事故形状反证（全生命峰 30 不泄漏进持仓期键）**／C 持仓期拱形 rise→half-time→fire+恰在线上含等／C6 持仓期峰不过门恒 false／D 再破高重置计时+X 变大／E 不新高峰值时刻不动／F outlier 幽灵峰不推+尘价新高推峰／G X=0 过门即清／H supply 缺失 fail-closed／I 清仓归 null+asOf 虚拟时钟差值精确+源码锁（发射式形状 `positionFactors.X ?? null`+旧全生命口径反证锁）／J FactorBuilder 快照透传+白名单源码锁／K 探针收键+条件四态）；关联 9 件单测全绿（fa_factors/cheat_detection_service/cheat_grade/signal_gate_engine/stop_loss_rules/stall_close/sell_debounce/sell_leg_scan/graduation_sell）。
- **对照回测 bt-v91**（`94c89601-427b-42b1-8828-9c6d47d05f9b`「bt-v91-完整窗口-cheat每信号重判-拱臂持仓期化」，克隆 bt-v90 同窗 2026-11-05 00:00~13:45:10 同配置 ladder v14，**三变量叠加**：①CD388 ultra∧cheat 不豁免（0fbc3c88，bt-v90 跑于其前未含）②本案拱臂持仓期化③CD389 gate.alwaysRecheck=true（唯一 config 变量——cheat 门拉黑/粘滞/bootstrap 秒回全绕每买信号真调 Jev，跑时长预计数小时）；基线 bt-v90 净 +0.6126/65 成交）——**结果见本案续段（跑毕补录）**。

**bt-v91 读数（2026-11-09 跑毕，07:49 UTC completed）**：净 **+0.9039 / 62 成交（17 正 45 负，27.4%）** vs 基线 +0.6126/65（15 正 50 负，23.1%）——净额 +0.2913（+47.6%）、胜率 +4.3pp。差异票 Δ 合计 +0.2848（消失 11/新成交 8/双侧 7）。
- **本案（拱臂持仓期化）专属验证**：<30s 卖 9 笔 → 4 笔，**消失的 5 笔全部 P10（拱臂）负收益秒卖**——苍蝇 hold=4s prof=-14.9%（事故原案：买点对 10min 后毕业 ~9x、卖在 4s 局部底）、SI 4s -13.3%、Dawn 10s -15.5%、Stockless 17s -8.6%、4 23s -7.0%；P7/P9 快腿止盈（+64.5%~+197%）零影响；持有中位 87→89s；P10 总触发 20→15；流动性止损 51→55 次（持有变长副产品，断流票等待拱臂归 stallClose 管=设计内）。
- 三变量合成读数（拆分归因见 CD388/CD389 案）：豁免矩阵 ultra|cheat 格子 20 票 -0.395 → **消失**（CD388 拦截）；非豁免 healthy 直过 7 票 -0.068 → 11 票 **+0.416**（重判翻案贡献）；唯一显著正票损失=谷谷 +0.1592 未买（v91 拦截面内）；high|unhealthy 格子 19 票 +0.122 → 21 票 -0.368（重判后更多票落 unhealthy 豁免且买亏——豁免域内部结构变化，挂账 CD379×门链联合校准）。

### T116 GMGN 进场验证卖臂：持仓 180s 无聪明钱/鲸鱼/KOL 在场全清 + 买点观察帧（新机制 GmgnEntryCheckService + FA 五键 + 引擎扫描，默认关；2026-11-04 落码 / 2026-11-05 v72 接线+买点观察帧；用户指令「我还想再增加一个卖出臂，就是如果持仓3分钟，调用一下 GMGN API，无聪明钱/鲸鱼/KOL 进场，就全部卖出。你觉得合适吗？感觉不好分析，可以先帮我做一下实现。」+「V72 买入的时候，GMGN API 也需要调用一次，只进行辅助数据观察，暂时先不设置条件」）

- **可行性探针（落码前置，2026-11-04 `scripts/tmp-gmgn-entry-probe.cjs` 六票 0.3-1.0min）**：GMGN `getTokenInfo` 的 `wallet_tags_stat` 对分钟级票**已完整填充**（0.3min=18 秒票 tags/holders 全在动）——索引近乎实时，**无「数据滞后退化成 3 分钟无脑全清」风险**；`whale_wallets` 字段在原始响应里（extractGmgnRisk 未提取，本侧自提），三类 `smart_wallets`（聪明钱）/`whale_wallets`（鲸鱼）/`renowned_wallets`（KOL）**一次调用全覆盖**，零额外配额（=买侧 GmgnRiskCheckService 同款 getTokenInfo，per 持仓轮恰一次）
- **「在场口径」论证（holders-stat ≠ 进场过，但殊途同归）**：GMGN tags 统计的是**当前在场**标签钱包数——聪明钱 3min 内进出后离场 → 计 0 → 卖，而「聪明钱已经跑路」的票本来也是该卖的形状；三类任一 >0=entered 留仓。top_traders+tag 过滤口径（真「进场过」）每票多烧 2 调用且「进过已走」形状同样该卖，弃
- **机制形状（C166 AccountHealthMonitor 母版）**：`fourmemeWs.gmgnEntryCheck {enabled（**默认关 enabled===true 物化**）/holdSec 180/scanIntervalSec 10/retryIntervalSec 30/timeoutMs 8000/failCooldownMs 60000}`（flap 经 _mergedWsConfig 同键；default.json 段已入）；引擎 10s 扫描 → `realHoldDuration ≥ holdSec`（成交时刻起算，断流期继续走=断流票到点照查）→ Service 检查**恰一次**（write-once per 持仓轮——「3 分钟无人进场」单向判定不随盘面滚动翻案）→ FA 五键投影 `gmgnEntryChecked`（1=检查完成）/`gmgnEntryPresent`（1=三类任一在场/0=全零/null=未确定）+ 三类计数观测键（gmgnEntrySmart/Whale/RenownedWallets）
- **fail-open（与买侧 2026-10-20 GMGN 裁定同向）**：失败/超时/未索引/key 缺失/冷却/**tags 三键任一非有限数（tags_malformed——缺失键当 0=「查不到当零进场」误卖方向，宁可不判定）** → state='unknown' 引擎**不投影**（因子 null → 卖臂条件恒 false 不误卖），retryIntervalSec 30s 后重试；inflight join+失败冷却 60s（GmgnRiskCheckService 同款组织，但无 TTL 复用——per 持仓轮 write-once 无重复调用语义）
- **卖臂条件形状（建议，v72 未接线待裁定）**：`realHoldDuration >= 180 AND gmgnEntryChecked == 1 AND gmgnEntryPresent == 0`，cards='all' 全清（priority 建议 6：T113 p5 失衡之后收益族之前），bypass=false 走 3.5s+5tick 双门——活跃票 5 真笔秒级确认；断流票凑不齐证靠 maxWait 120s 逃生链重评仍真卖出
- **生命周期**：清仓自清理（扫描轮全量比对）+ 再买入重置（策略买/手工买两处 `_resetGmgnEntryFor` 双保险，防 sold→rebuy 残留 'none' 首tick误卖）+ stop 逐 token 清；回填竞态防线=st 实例同一性校验（narrative identity 同款，防重置后旧结果冒充新轮）
- **回测零接线**（BacktestEngine 无本链路，因子恒 null 条件恒 false——动态网络数据对历史 fire 时序穿越，accountHealthCheck/gwp 同款裁定）
- **单测**：`_test_gmgn_entry_check.cjs` 39 断言（A 三态判定+残缺反证/inflight/冷却/无 key；B 五键投影+getFactorKeys 探针收键+条件实评 fail-open 方向；C 扫描 write-once/重试节流/自清理/竞态/重置/卖中跳过；D 源码口径九条）；受影响回归 account_recheck_engine/signal_metadata_cache/stop_loss_rules/sell_debounce_mechanisms 全绿（18+56+69+86）
- **适配性意见（用户问「你觉得合适吗」）**：合适——与 T113 失衡全清/stallClose 同族「入场后盘面质量保险丝」，且探针证实数据源可靠；边界留观：①3min 检查点后聪明钱才进场的票会被误卖（固有代价，换「无人接力早离场」的截断收益，T115 同逻辑：晚到的信号质量差）②极小盘 top_wallets 个位数时三类恒 0 属常态（分母噪声）——好票本来就少人接，方向可接受；首版先跑观察 grade/触发频率再调 holdSec
- **T116b 买点观察帧（2026-11-05 用户指令，追加）**：买入成功点（策略买+手工买双挂点 `_recordGmgnEntryBuyObs`）fire-and-forget 查一次三类在场数，结果（含 unknown）落 **signal metadata `gmgnEntryObs`**（`_updateSignalMetadata` 缓存通道）——与 180s 检查点构成「买点 vs 3min」两帧对照，攒分布后再裁定是否进条件；**纯观察不进任何门**（用户「暂时先不设置条件」）；每笔成交恰一次调用（补买轮各记一帧）；调用频次裁定（用户确认问「是在3分钟的时候进行一次 GMGN 调用吗？其它时间不会调用吧？」——答：0~180s 零调用（扫描只读 FA 内存因子）、到点恰一次 write-once 终结、失败 unknown 才 30s 重试且 service 60s 冷却打网 ≤1 次/分/票、不到 180s 被清的仓零调用）；v72 买腿无 gmgnCheckCondition（T108 后）=买点此前零 GMGN 调用，本钩子为买点唯一一次
- **生效条件**：v72 config 加 `gmgnEntryCheck` 段+卖腿引用+进程重启（代码已 push，182 pull 后生效）

### T114 v71 卖臂大修剪：12 删 3 改 1 增（26→15 条）+ stallClose 30s 复活（2026-11-04，v71 `936e1bd9` 实验级 config 变更+重启生效，库未动；用户九点指令）

- **用户指令原文（九点）**：①「profitPercent <= -50 跟 profitPercent <= -35 矛盾了，改为 profitPercent <= -40 吧，原先两臂全部删除」②「反作弊不走推特检测了，"Rug 前兆臂" 可以删除」③「市值地板/死票清仓族（4 条，全部 P4）全部退役」④「超买止盈族 全部退役」⑤「T84 早期臂专属离场族 全部退役」⑥「增加一个断流卖出的卖出臂，断流30秒以上，全部卖出」⑦⑧「dd <= -25（<8.1 档与 8.1-27 档）最大执行次数改为4，冷却1分钟」⑨「dd <= -35 AND marketCap < 8.1 改为 dd <= -45 AND marketCap < 8.1」
- **删 12 条**：P0 `<= -50` 与 P2 `<= -35`（①合并）、P2 rug-exit-account-arm（②动机=v71 去叙事（v56b）后推特账号检测无输入， issuerAccountState 恒 null 腿恒 false 形同虚设；libraryRefs 同步删孤儿 ref）、P4 四条（③快跑 3.5-4K/底部等待 <3.5K/地板 5.5K（minTicks 10 覆盖随腿删）/死票 120s）、T85 `rsi>85` 与 T78 `(78,85]`（④）、T84 三条（⑤上位离场 27/protect20/600s）。**残余语义接管**：地板/死票族的「阴跌归零票截断」→ 拱形回撤三档+T107 时间维度+stallClose 30s（死票即断流）+时间止损 1h 兜底；超买减仓 → 收益阶梯 50%/100% + T99 -25 两档（max4 后可打光 4 卡=全清等效）接管
- **增 1 条（①合并臂）**：P2 `profitPercent <= -40` 全清，minTicks 8 继承原 -35 主止损确认门（T109b 全窗去重后=8 真笔），maxExecutions 不设（失败每轮重试），profitPercent null 恒 false fail-closed；断流冻结票归 stallClose 管
- **⑥实现选型=配 `stallClose:{stallMs:30000}` 段（T104 复活）而非卖腿形状**：卖腿走确认窗双门（minTicks 需新 tick 凑证——断流票零新 tick 永远凑不齐，只能 maxWait 120s 强制逃生）+ 卖腿兜底扫描断流判据 60s 起评+30s 周期，实际离场 ≥90-150s 且语义拧巴；stallClose=bypass 立即路径+1s 墙钟扫描+lockTokenAfterSell=false 放行再买，30s 语义精确成立（机制代码/单测全程留档，配段即生效——T104 退役时「配段即复活」设计兑现）
- **改 3 条**：⑦⑧ T99 两档 `dd<=-25`（<8.1/8.1-27）maxExecutions 1→4 + cooldownSec 60——原「max1 恰一次、dd 回升再落不重卖」语义退役，改为「持续/反复回撤每 60s 减 1 张、最多 4 张」（4 卡票可打光=减仓腿兼全清）；⑨ 拱形低档全清 -35→-45（低市值档噪声容忍回深，向 v2-A 模板原文「低市值档 -45」回归——原条件 -35 与模板描述 -45 不一致即本次纠正；中档 -35/高档 -25 不动）
- **改后 v71 15 条卖腿（priority 序）**：p1 时间止损 1h / p2 止损 -40（minTicks 8）/ p3 毕业① 0.9 卖2 / p5 T113 失衡全清 / p7 收益 >100% cd80 max2 / p8 毕业② 0.98 卖2 / p9 收益 >50% cd300 / p10 T107 拱形时间全清 / p10 T97 停滞减仓 cd60 max2 / p10 T80 锁盈 -15 cd300 / p11 T99 -25 低档 max4 cd60 / p11 T99 -25 中档 max4 cd60 / p11 拱形 -45 低档全清 / p11 拱形 -35 中档全清 / p11 拱形 -25 高档全清；+引擎级 stallClose 30s 断流全清
- **验证**：改动脚本 12 删除+3 修改目标 condition 等值断言各恰 1 命中+改后 15 条回读核对；15 条全过 loadStrategies 等价校验（parseCondition→validateCondition vs FA getFactorKeys 探针，零未知因子）；stallMs=30000 单测 `_test_stall_close.cjs` 既有形状覆盖（机制未改码，纯 config 数值）
- **生效条件**：须重启 v71 实验进程（182 现跑进程持旧 config 内存态）；库未动（12 删 3 改均为实验 config 快照本体；-40 合并臂是否升库 replacement 待形状稳定后裁定——同 T112「实验级调参先跑再固化」先例）

### T109 卖确认去抖 tick 去重 + 腿级 sellDebounce 覆盖段（SellConfirmDebouncer/FA emit/StrategyEngine/validateLegs/库页五处；2026-11-03 0x89e4…7777 flap 梗案诊断后用户指令「解决一下 touch 两次的问题吧。此外，能不能把 debounce 的条件放到卖出臂中，作为卖出臂的配置，这样，这个止损臂我可以再增加一些 ticks 的要求」）

- **事故现场（0x89e4 flap 梗，live `67803108`）**：P2 止损腿 `profitPercent <= -35` 首 true 16:53:28.5，3 真笔 true tick（16:53:28/32、16:54:08）后 fire 16:54:08.094——`sellDebounceMinTicks=5` 的证据门被 3 笔凑满，**实际证据稀释减半**
- **根因（touch 两次）**：FA 两阶段喂食下 `processTick`（价格段）与 `applyWalletTick`（wallet 段回推，EOA 快路 ~1ms 后）**各 emit 一次 factorsUpdated** → `_onFactorsUpdated` → 卖腿评估每笔链上 tick 跑两次 → 真条件时 touch 两次 ticksSeen 双计（3 笔 ×2 −首真 1 =5 恰好 fire）。回测单段喂食无此形状=虚拟↔回测证据口径分叉
- **修复①（tick 去重）**：`SellConfirmDebouncer.tickIdentity`=`txHash:logIndex`（实时 collector camelCase/回测 snake_case 双命名既定支持；FA 两处 emit 的精简 tick 补透传 `tx_hash/log_index`——emit 对象原本不含链上标识，修复前置）；同键重复 touch **零效应**（stats.deduped 计数）；**tick=null（扫描兜底快照评估）不再凑 ticksSeen**（旧实现 30s 扫描周期当证据凑数，违背 2026-10-16「窗后新 tick 数」裁定语义；仍可起 pending，maxWait 逃生链起点保留）；无链上键 tick 对象按独立证据计（存量兼容）
- **修复②（腿级 sellDebounce 段）**：卖腿可选 `sellDebounce: {minTicks, debounceMs, maxWaitMs}` 逐键覆盖引擎级缺省（fourmemeWs/flapWs `sellDebounce*`），缺省回落；**pending entry 首真起算时固化当时的腿门**（窗口内不同腿命中 touch 不改门，防优先级竞争下门参数抖动；fire 重评命中另一腿不读门）；`_tryFire/advance` 全改读 entry 级参数；debounceMs=0 腿级=即时卖（bypass 同效）。实时/回测两引擎同构（回测构造补存 MinTicks/MaxWaitMs 实例字段对齐 `_applyWsConfig`）
- **校验链（buyPhase T100 同款 fail-fast）**：`normalizeSellDebounce`（StrategyEngine 模块函数单一真相源，值域 minTicks 整数 0-1000/两时长 0-600000ms、键白名单、空段{}=null 等价未配）→ loadStrategies 非法 throw 拒启 + 非卖腿携带 throw ↔ `validateLegs` 400 共享同函数防双路径漂移；库页卖腿表单折叠区三输入（空=不覆盖）+ 列表 bits 展示 `卖确认≥Ntick`
- **行为变化说明（存量实验无 sellDebounce 字段=腿级零变化；tick 去重对存量是收紧）**：同笔 tick 不再双计 → minTicks=5 的实质门槛从 ~3 笔恢复为设计意图的 5 笔——这正是修复目的
- **单测**：`_test_sell_debounce_mechanisms.cjs` 41→75 断言（新增六段：事故现场反证 3 笔×双投递凑不满 5 不 fire/snake_case 去重/聚合交易同 tx 不同 logIndex 各计/null tick 扫描不凑证据/腿级四参数覆盖+固化+缺省回落/装载校验六拒启形状+validateLegs 同口径）；受影响存量 sell_leg_scan_fallback/stop_loss_rules/graduation_sell_and_anchor/card_position/buy_phase_routing/validate_legs/fa_deferred_wallet_feeding 等 14 件全绿
- **生效条件**：须重启实验进程（v68 PID 2072229@182 现跑旧代码）；**P2 止损臂已应用腿级覆盖（2026-11-03 追记，用户拍板 minTicks=8）**：实验 `67803108` config 卖腿 `profitPercent <= -35` 加 `sellDebounce:{minTicks:8}`（DB 单行更新+validateLegs 单腿校验+回读断言腿数 25 不变；**该腿不在策略库**——库 sell 侧仅 3 条无一含此条件，改的是实验 config 快照本体；rug-exit 的另一条 P2 腿 issuerAccountState 未误伤）；UI 同批=创建页只读卡逐键徽章（卖确认≥Ntick/确认窗ms/确认帽ms）+库引用浮层 bits+实验详情页三徽章（experiment_detail.js ?v=5.2→5.3）。效果=-35 止损臂须 **8 真笔** true tick 确认（去重后口径，debounceMs/maxWaitMs 回落引擎级 3500ms/120s），其余卖腿维持引擎级 minTicks=5；**P4 市值地板卖臂已应用腿级覆盖（2026-11-03 再追记，用户裁定 5→10）**：0x5694…7777（Mamesuke flap）卖飞案诊断后用户指令「这一腿的 debounce 也多加一些 ticks 数量吧，从 5 改为 10」——实验 `67803108` config 卖腿 idx19 `marketCap > 0 AND marketCap < 7.4 AND realHoldDuration > 16 AND (entryMarketCap >= 7.4 OR realHoldDuration > 1800)` 加 `sellDebounce:{minTicks:10}`（DB 单行更新+validateLegs 单腿校验+回读断言腿数 25/P2 腿 minTicks=8 未碰/带覆盖腿恰 2）。**语义提示**：0x5694 案 fire 时间线（首 true 16:56:44→第 5 真笔 16:57:01 fire，盘面薄凑证 16.8s）——minTicks=10 在薄盘上凑证可能拖到 **maxWaitMs=120s 强制逃生窗**（fire 仍重评，翻假不卖）：地板臂对薄盘票的实效≈首 true 后 ≤120s 离场（证据先齐则更早），比旧 5 笔口径显著更钝，方向=让渡 V 反谷底离场换确认厚度，与用户意图一致；该腿同样不在策略库（实验 config 快照本体）
- **残留渗漏发现（2026-11-04 0x1cffe…7777 币圈首富案，v69 `8a51f2fd`，用户问「debounce 生效了吗」）**：P4 地板臂（minTicks=10 同款 idx19 腿）02:10:16.118 fire（日志「卖出策略 P4（去抖确认后）」）——**机制生效面**：①确认窗+恢复清除生效：第一窗 02:09:45 首真（mcap 7.386<7.4）→ 02:09:47 回升 7.406 条件翻假 pending clear 没卖（mcap 随后回弹 8.85=假破位，恢复清除按设计防住）②时间窗满足（第二窗 arm≈02:10:11 → fire ~4.7s ≥3.5s）③fire 走去抖确认路径且重评因子 marketCap=6.8846<7.4 仍真。**缺陷=T109 相邻去重挡不住 defer 交错回推**：第二窗 arm（blk131542453 li58 7.3248）→ fire 期间链上真序 true tick 仅 6 笔（blk453 li58/blk454 li50 7.0798/blk459 li59 7.0111/blk461 li113 7.2229+li138 6.9736/blk463 li51 6.8846）——arm 首真不自计，价格段证据最多 5 份 <10 → **≥5 份证据只能来自 wallet 段回推 touch**（SenderResolver 首见钱包 cache miss → RPC 回查 1-3s 乱序回推，applyWalletTick emit 的 tick 携带旧 tick 的 `txHash:logIndex`）。实锤=fire 时刻因子 marketCap=6.8846=li51 价而下一笔价格 tick li114（7.0938）在 fire 之后——触发 fire 的是回推 touch（或 li51 价格 touch 但计数已被回推撑满）。根因：`tickIdentity` 去重只挡**相邻同 key**（`key === existing.lastTickKey`），交错序（A价,B价,A钱包,B钱包）每步 key≠lastTickKey 全部计证据 → **证据门实质 ≈ minTicks/2**（0x89e4 原案恰是 EOA 快路同 tick 背靠背双投递=相邻形状所以奏效；首见钱包——meme 盘狙击一次性钱包高占比——恰是 cache miss 乱序回推主人群）。语义注意：回推 touch 评估时 state 价格=最新价（applyWalletTick factors 从 state 构建），**条件判定不被旧价污染，污染的只有证据计数**。影响：现行 P2 minTicks=8 实质≈4-5 真笔、P4 minTicks=10 实质≈5-6 真笔即 fire；本笔 fire 价 6.8846、成交 −21.33%，后续链上价回升（li114 7.0938/02:10:20 7.234）——不渗漏口径 fire 更晚可能卖在略高价。**候选修复（待用户裁定，未落码）**：pending entry 维护 seenKey Set（有界 ≤minTicks+1），key 已在 Set=零效应；落码须配交错回推形状反证单测（A价,B价,A钱包,B钱包 序列恰计 2 证据）
- **修复③（T109b，2026-11-04 同日用户拍板「修吧」落码）**：去重键从相邻单值 `lastTickKey` 升级为 **entry 级 `seenKeys` Set 全窗去重**——arm 首真 key 预占 Set（arm 自身 wallet 段回推零效应），touch 时 key 已在 Set=零效应（stats.deduped）；**有界 ≤minTicks+1**（封顶时点=证据门已满足 ticksSeen≥minTicks，此后记不记录零行为差异——ticksOk 单调为真，封顶后重复 key 不拦截=文档化无害，省薄盘长窗内存）。语义后果：minTicks 恢复设计意图真笔数（P2=8 恢复 8 真笔、P4=10 恢复 10 真笔）——薄盘票确认窗实质变厚，可能拖到 maxWait=120s 强制逃生（fire 仍重评翻假不卖），与 T109 修复初衷一致。单测 `_test_sell_debounce_mechanisms.cjs` 75→86 断言（T109b 新段：0x1cffe 现场缩形 6 真笔×12 交错投递（含 arm 回推、同 tx 双 logIndex）恰攒 5 证据不 fire=旧相邻去重 11 凑满提前 fire 反证/Set 有界 30 key 封顶 4 且计数照计/封顶后重复不再拦截/arm key 预占回推零效应）；相邻回归 sell_leg_scan_fallback/stop_loss_rules/graduation_sell_and_anchor/card_position/buy_phase_routing/validate_legs/fa_deferred_wallet_feeding/backtest_trigger_leg/run_engine_graceful_stop 九件全绿。生效条件=重启实验进程（v70 现跑旧代码）

### T104 流动性止损 stallClose：持仓票无成交 >10s 全部清仓（引擎级机制 `stallClose` 段，v63 起实跑；2026-10-29 用户提案「如果发现有10秒钟没有交易，全部清仓」→ 看完回放裁定「可以，上吧。二次起飞的看看再买臂能不能捕捉到，我想如果一个票没流动性了，就是要赶紧跑。」）

- **动机**：meme 币断流=庄撤/池死的先导信号，持仓滞留死票占用资金且终局多为阴跌归零；现行栈只有 P4 120s 死票清仓（mcap<4.5K 才触）与断流卖腿兜底扫描（>60s 无 tick 才评卖腿、还得过确认窗）——都偏晚
- **回放定标（`scripts/tmp-stall10s-close-analysis.cjs` + `-sweep.cjs`，182 跑，近 8 天 199 live round，tick 级反事实；触发口径=持仓中距上一笔链上成交（wss_price_ticks，含 outlier 行）>10s，买入时空窗已 ≥10s=即买即触发）**：
  - **10s 档**：触发 131/199 round（66%）；**净 Δ +0.0773 BNB/8d**（实际 −0.0684 → 模拟 +0.0089）；改善 111 round（Σ+0.1185）/代价 20 round（Σ−0.0412）
  - **代价面（大票）**：峰值 ≥100% 的 34 round 被截 16、利润被砍 11——大票利润 0.110→0.087 BNB（**−21%**）
  - **阈值扫描 10/15/20/30/45/60s**：10s 净Δ最大但大票损失也最大；60s 大票捕获反而 +0.0017（与断流判据 60s 同口径）——净Δ与右尾保全是单调度交换，**用户拍板取 10s**（目标函数=资金周转快跑）
  - **信号本质**：10s 空窗本身非预测信号——触发后恢复交易的 round 中 44% 恢复价更高，p50=−0.3%；价值=截断左尾（死票不拖）+资金周转，非择时
- **再买臂接回面（`scripts/tmp-stall-close-repeat-recapture.cjs`，用户第二问「二次起飞的看看再买臂能不能捕捉到」）**：触发后再涨 ≥30% 的 37 round 里——**可接回仅 6**（落 T103 腰斩区间 (−70,−40) ∧ T96 净买双窗过 ∧ 近似门过；含派大星 接回后 +410%）；**24 个落过腰斩区间但净买双窗从未过**（跌 40% 时短期窗必是砸盘净卖=T96 结构性时点错配，等净买转正时价格多已离开区间）；**7 个从未跌进区间**（V 型不回头：OST +739%、小航 +710%、佩狗 +350% 等，永失）——结论：stall-close 与再买臂衔接存在结构性缝隙，属已知接受面（T103 放宽到 −40 已把缝隙收窄一档）
- **机制（引擎级，对齐 stopLoss 家族——非卖腿、非库条目）**：实验 config `stallClose: { stallMs: 10000 }`，不配=机制关闭（存量实验零变化）；判据=FA `lastTickAt`（进程内 tick 时戳，非尘 tick 口径——尘 tick 不推进 lastTickAt）距 now **> stallMs**（严格大于）；触发→`_emitSellSignal` 全清链（cards='all'/sellPercentage=1）+ **bypassDebounce=true 立即路径**（空窗期零 tick，卖确认窗 3.5s+5tick 双门的 tick 证据永远凑不齐——bypass 是机制成立前提）+ **lockTokenAfterSell=false**（清仓≠拉黑，放行再买臂接回）；strategy id='stallClose' 命名档位随 stallMs
- **挂点两态**：实时=`_runMainLoop` 1s 墙钟 setInterval（`Math.min(1000, stallMs)`；tick 驱动路径在空窗期全部沉默，墙钟是唯一活体）；回测=主循环 **processTick 之前**虚拟时钟 1s 节流扫描（feed 后 lastTickAt 已推进会漏检自己的空窗——顺序红线）；**因子 asOf=lastTickAt+stallMs（检测时点 parity）**：实时检测刻=空窗满 10s 的下一扫描拍、回测=同刻虚拟时钟，价格冻结在空窗前末 tick 两侧同价
- **守卫族**：selling/buying 执行中跳过（不重入）；token.status!=='bought' 跳过；`lastTickAt` 缺失（重启恢复初期）fail-open 不卖；`buildFactorMap` null（prune 后）跳过；`_stallCloseMs=null` 自守卫 no-op（不依赖调用方门）
- **单测**：`scripts/_test_stall_close.cjs`（零 DB 零网络，22 断言）——A 实时扫描八形状（超时/窗内/恰等阈值 `>` 语义/lastTickAt 缺失/执行中/sold/build null/未配置）+ B strategy 构造（cards='all'/sellPercentage=1/bypass/lockTokenAfterSell=false/tick=null）+ C 回测（★asOf=lastTickAt+stallMs 非 nowTs 断言=检测时点 parity 红线）；相邻回归 stop_loss_rules 69 / sell_leg_scan_fallback 21 / run_engine_graceful_stop 24 / backtest_trigger_leg 12 / graduation_sell_and_anchor 49 / card_position_mechanisms 28 全过
- **部署链**：create-v63.cjs（克隆 v61 `5298b7bd`，T103 再买腿 v2→v3 + 注入 `stallClose={stallMs:10000}` + **撤 T102 momentum 臂（4 买腿→3，同批第三变量，用户同日指令）**；防呆=源无 stallClose 段+新实验恰 10s 档+momentum 腿恰移除+T103 全套锚定承继；refs 防呆二次修复=动态计数+rug-exit 锚定，59c87e1）→ **v63 `daf868b7` 已上线（2026-10-29 13:23:52 UTC PID 2619969：27 腿=3 买+24 卖装载全对/momentum 已不在、「🛡️ 流动性止损已启用」行在、ERROR=0、双 collector 各 2 订阅确认；源 v61 13:22:49 UTC TERM 优雅停、45 trades 15 token 净额全 0 零持仓换车）**
- **观察点**：①触发频率与触发时点距买点分布（即买即触发占比=买腿门放进死票的信号）②触发后 30min 票价走势（截断左尾实证）③大票被截面（−21% 代价的实跑复现）④再买臂接回实际成交（回放预测 6/37 形状）⑤与 P4 120s 死票清仓/断流兜底扫描的分工重叠（stall 10s 先触后两者基本退化为冗余层）⑥停机窗口期（换车时）在持票的 stall 计时重启归零语义（进程内存态，接受）

### T97 高点停滞减仓臂 secSincePeak（FA 新键 + 卖腿 `peakProfitPct >= 10 AND secSincePeak > 60` 卖 1 卡 cd60 maxExecutions=2；2026-10-29 用户提案+拍板；v56 `4ac10e23` 已上线）

- **动机（用户原话）**：「止损臂触发的太多，往往导致盈利流失，卖在了低点」——盈转亏票（曾冲高 +20% 终局 ≤0）在拱形/止损全清臂以低点价整仓认赔；在**时间停滞**早段先减仓锁盈，余仓留给现行栈
- **载体（FA 新键 `secSincePeak`）**：`(now − pos.highestPriceSinceBuyAt)/1000`——距持仓期峰值秒数，创新高归零重计。**峰推进=任意接受价轨（priceAccepted 块）与武装门 peakProfitPct 的可靠价轨（尘门 0.002+outlier）分轨**：outlier（>1000× 中位数判）不推峰；尘 tick 不卡尘门——尘价新高可重置计时但不可武装（单测 F 组分轨反证）；now=buildFactorMap 入参禁 Date.now（回测=虚拟时钟同源）；无持仓/无峰 → null，`> 60` 恒 false fail-closed；FactorBuilder 快照白名单透传（不落库即丢）；getFactorKeys 探针自动收键（三防线认得）
- **定标（`scripts/tmp-since-high-arm-scan.cjs`，182 跑，5 天 16 live 实验 113 episode 反事实回放；FA 口径 tick + 3.5s+5tick 双门状态机；Δ=Σ_fires[qtyPerCard×firePrice − 实际每卡所得]）**：
  - **N=60 统一窗最优 +0.0109 BNB**（90s=+0.0074 稳健档；用户「先定 60」拍板）；maxFires=2 峰值（3 张 +0.0089/1 张 +0.0069）；peak≥10 优于 20/30
  - **盈转亏子集（峰≥+20% 终局≤0，n=29）Δ+0.0107≈全量收益**——结构干净：收益全部来自痛点票
  - **双阈值（首张 N1 短+第 2+ 张 N2 长窗 120-300）全面差于统一 60s**——崩盘票等确认的落袋损失 > 火箭误杀节省（用户提案「一长一短配合」被数据否证）；**profitGate>0 反而 -0.0024**——主力贡献在跌回成本线下仍未收复段
  - 误杀面=二次腾飞火箭（佩狗 99c106e8 峰+263% 终+502% Δ-0.0022、创业时代 71f87b50 Δ-0.0020、OST cf3d8177 Δ-0.0015，合计≈-0.0072）
  - Caveat：单周偏跌 regime，「N 越短越好」可能部分是行情特性；回放口径偏差（一阶近似）：锚=入场后首接受价（FA 真实=fire 价）、尘 tick 扫描全跳 vs 引擎峰轨不卡尘门（重置方向=保守）
- **与 T80 的双层梯队**：同 priority 10、数组序 T97 在前=同 tick 双真先评——T97 打**时间停滞**（峰后 60s 未创新高即减仓，无需回撤幅度）；T80 打**幅度回撤**（dd≤-15）。T97 fire 后 60s 冷却中 T80 可顶上（StrategyEngine 每 tick 单腿 fire+冷却跳过低优先级顶上语义）。打点在盈转亏主通道 P13（`peak>=20 AND profit<=0` 全清）之前
- **落地**：代码 9fa07aa（FA 发射+快照+单测 `_test_sec_since_peak.cjs` 25 断言全过+create-v55.cjs）；v55=克隆 v54 `0007ff5a` 21→22 卖腿插 T80 前，买腿 T96 形状/库 49/9/其余 config 逐字不动（防呆锁定）；**已知口径差异**：扫描 maxFires=min(2,nCards−1) 保 1 卡，引擎 maxExecutions=2 不保——2-3 卡票（部分成交少数形状）停滞可全清，接受
- **上线**（2026-10-29 04:05:32 UTC，v56 `4ac10e23-83a7-4177-80f1-c3e7ed3bdddd`，PID 2285542，代码=182 HEAD fa6058d）：用户批准「上吧（本事件中途上了其它改进，所以请不要覆盖了哈）」。中途改进=T98 剔尘埃人气键先行完成 v54→v55 换车（v55 `7ab210a5` 03:49 UTC 起跑仅 ~16min）；本案重建 create-v56（fa6058d）克隆 v55/T98 快照+插 T97 腿（idx 12、T80 顺移 13），买腿 holdersExDust 双腿/库 refs v50/v10/rug-exit:1/其余 21 卖腿逐字不动=不覆盖。停 v55（SIGTERM ~5s 优雅停「引擎已停止」）→ 建 v56 → 起跑，停机窗口 <2min。验证：22 卖腿零拒启、**T97 启用行「P10: 卖出 ×2 | 优先级:10 | 1卡 | 冷却60s」**、T80「P10 冷却300s」共存、ERROR=0、双 WSS（FlapPortalTrader 连接成功）、famous roster 3 个（7749c39 同 pull 生效）。**停机持仓遗留（弃管先例 v52 同款）**：v55 币安圣子 2×0.006 BNB（04:03 R1 rating=3 触发 2 笔买入，停机在持）+ v54 遗留握手小猫 0.006 BNB——均不再被引擎监控，可手动处置。**追注（同日早）**：v55 编号被 T98 占用的撞号史见上文速览行
- **观察点**：①触发频率与 fire 时点的 secSincePeak/profitPct 分布（是否打在「横盘阴跌未触 -15」预期域）②被减仓票余仓终局（减仓保余仓是否换回）③二次腾飞误杀面（佩狗形状复现频率）④与 T80/P9 同冷却域互不抢 ⑤60s 冷却内新高的归零重计形状（fire 前刻回弹救回比例）

### T80 回撤锁盈减仓臂·中档 -15（2026-10-28 用户指令；v44 `5be4c248-1fe3-423f-a26e-9383ae76e451` 已上线）
- **指令**：「增加 `peakProfitPct >= 10 AND drawdownFromHighestSinceLastBuy <= -15 AND marketCap >= 6000 AND marketCap < 20000` 卖臂，冷却时间5分钟」——市值区间与拱形中档 -35 全清腿完全相同，回撤容忍收紧到 -15 且带 5min 冷却
- **形状**：cards=**1**（逐卡减仓）/ priority=**10**（空位，先于拱形族 11 评估）/ cooldownSec=**300** / maxExecutions 刻意不设（冷却即节奏上限，P9 同款）/ bypass=false 走 3.5s+5tick 双门；peakProfitPct=fire 价起算 running max（拱形臂同源）；dd null（未武装/无峰）→ 恒 false fail-closed；marketCap=fire 时刻实时市值（刻意非 peakMarketCapSinceLastBuy）
- **cards=1 是推断非指令原文**：用户未说明卖量；带「冷却」的现役腿仅 P7/P9 两条且均为逐卡减仓节奏臂，而全清臂（cards='all'）全部 cooldownSec=null——全清成功后持仓即零冷却冗余，且与「卖出失败每轮重试直到清仓」惯例冲突 → 取 P9 同款逐卡减仓。**若意图为全清，改本腿 cards 即可**（v44 零数据行零风险）
- **与拱形中档 -35 的梯队语义**：同区间两臂并存——-15 先评（10<11）卖 1 卡锁盈保 V 反余仓；持续满足每 5min 逐张减仓；深跌穿 -35 由全清臂兜底认赔。-35 腿从「中档唯一回撤出口」变「减仓后深跌层」（7cat 案 V 反保护初衷余留：-35 前的震荡只丢 1 卡）
- **落地**：v44 克隆 v43（T79 换代同款流程）——17→18 卖腿（新腿插 P9 后/拱形三档前），buy-v2 v41 引用/perCardBNB 0.002/钱包均不动；validateLegs 单腿通过；18 腿整包在库校验器下 4 条**存量**腿报 cards 形状警告（`"1"` 字符串，v43 同形状在跑=引擎侧兼容的既有宽松差，非本次引入、未顺手改）
- **上线**（2026-10-28 02:30:03 UTC，PID 1326761，代码=182 HEAD f6d34a9）：停机前持仓三查全零——①trades 减账 6 平 1「开」（普通人 `0x934b16d6…7777` 净余 17,936 枚=DB 记账口径差异）②**链上 balanceOf 终裁 2.5e-11=零持仓**；v43 SIGTERM ~5s 优雅停零丢行（ticksWritten==ticksBuffered 5135/5135+76817/76817）；v44 起跑 19 策略零拒启，**新腿日志行「P10: 卖出 | 优先级:10 | 1卡 | 冷却300s」**，拱形 P11×3 与 P9 冷却腿共存；live 持仓恢复 0 代币；flap 回放缺口 589 条停机窗口自动补齐；停机窗口 ~4min
- **修订**（2026-10-28 03:06 UTC 用户指令「改成 … marketCap >= 10000 AND marketCap < 20000」，上线 ~35min 后）：市值下限 6K→10K——中档 6K-10K 段回落到只走拱形 -35 全清（无 -15 减仓层），触发域收窄到中高段；改 config 后同实验 kill+setsid 重启生效（PID 1351348），零成交零持仓直接重启免清仓，19 策略零拒启、新 condition 进启动 config 日志（旧 6000 形状零残留）
- **观察点**：①触发后 V 反回升票的余仓收益（减仓保余仓是否换回）②与 P9（同 5min 冷却、profitPercent>50 域）互不抢——peak>10 武装且回落 +2% 时 profitPercent 大概率 <50，两臂条件域近不重叠 ③dd<=-15 持续满足的连环减仓节奏（4 卡票最坏 5min×3 卖光）是否需要 maxExecutions 帽

### T79 市值地板卖臂 5500 全类目泛化——反事实四方案对拍（2026-10-27 用户裁定；v43 `7dd26b85` 备好待启动）
- **用户假设**：「买入的票，做的假设是强势票。如果假设不成立，就需要立即止损，当前的止损点还是有点低了，一旦亏损就会比较大。但可能导致好票提前卖」→ 地板全清臂（明确走标准 debounce 双门，不 bypass）+ 追问「冻结 10 秒持仓时间会不会防止好票误伤」
- **方法**（`scripts/mcap-floor-sell-replay.cjs`，182 跑）：近 5 天 10 个 live 实验全部 **83 持仓 episode**（含 open 双侧盯市；弃买=0 无截断偏差）；FA 口径 tick 回放（接受价：尘 tick 不喂/outlier 不推价 × bnbUsd 前向填充 × totalSupply token_create 终态；fdv 对拍 0.85-1.2 验证）；fire 状态机全语义（3500ms+5tick 双门首真起计不重置/翻假 clear/120s maxWait 强制逃生）；fire 时刻余量强平、fire 后实际交易丢弃；冻结=入场 N ms 内条件恒 false（=realHoldDuration>N 门）
- **四方案**（Δ 合计 BNB，83 episode 对齐）：
  - 5000 无冻结：**+0.0113** 零误杀（割针底 3 桶合计仅 -0.00034；10 实验全正 Δ）
  - 5000+冻结10s：+0.0083——**比无冻结纯亏 -0.003**（崩塌票头 10s 价差最大：ZECsy 改善翻割针底、火箭云 4997→4351 才卖）；低线零误杀时冻结=纯推迟代价
  - 5500 无冻结：+0.0067 误杀 3（松弛蛙入口 5817 回踩 5355=-8% 即被割、Δ-0.0087 本窗口第二大赢家；胜率 26→23）
  - **5500+冻结10s：+0.0161 全场最优**——误杀 3→1（初一 7.8s 触发被救、松弛蛙 10.0s 边界被救、富途牛牛 16.5s 站住后破线的 V 反救不了且卖价更低）；胜率 26→28/83
- **收益折算**：+0.0161 BNB（÷0.336 总投入=83 笔×0.004）→ 5 天回合收益 **3.8%→8.6% ×2.2**；不改变买入频率与本金占用，纯截亏损。结构证据：触发票平均终局 **-29%/票 vs 未触发 +73%**（5K 线本窗口完美分隔强弱）；debounce 成交价中位=阈值×0.90（P10 -27%）；冻结只救「入场头 10s 内破线」的误杀（防误杀第一杠杆=线高，冻结=第二杠杆只对高线有意义）；20s+ 更长冻结无案例支撑不采
- **落地形状**＝泛化现行 P4 类似腿（去分类限定）：`(project OR web3) AND marketCap>0 AND <5500 AND realHoldDuration>10` → `marketCap > 0 AND marketCap < 5500 AND realHoldDuration > 10`（cards=all/bypass=false 不变）——模拟臂恰=该腿全类目形状，+0.0161 是叠在现行栈（#14 已覆盖 project/web3）上的纯增量。**冗余说明**：卖腿 #2（3500-4000/>10s）与 #3（<3500/>120s）被泛化腿完全蕴含变死代码，留存无害不删（最小改动）。买门 marketCap>3500 与臂交叠（入口<5K 票被秒卖）已在模拟覆盖内，买门不动
- **Caveat**：单周单 regime 样本（5K 完美分隔可能是行情特性）；5500+冻结 vs 5000 无冻结差距 +0.005 中 ~+0.002 是路径噪声（橘祥/火箭云/BPC fire 价碰巧更高）；反事实=tick 价无滑点（0.004 小单影响可忽略且 debounce 回落价已按保守方向计入）
- **上线**（2026-10-27 14:55 UTC）：v42 零持仓优雅停（咯咯慈善/罗小黑战记已自行清仓）→ v43 `7dd26b85-16ac-43dd-a4f7-98840198cebf` 起跑（182 PID 938474，双 WSS 连接/零 ERROR/零拒启）；同批裁定 **perCardBNB 0.001→0.002 ×2**（单票买入 0.004→0.008，v43 config 内）；182 叙事 worker 同日重启至 b6ab961。**观察点**：触发后 30min 内回到 5.5K 以上的票数（误杀探测器）；下周可再对拍验证 5500+冻结 vs 5000 无冻结排序稳健性
- **追裁定（2026-10-28）：冻结 10→16s**（用户指令 `realHoldDuration>10`→`>16`，原 USD 5500 形状随 T84 已是 BNB 域 7.4）；v46 `6581c288` 实验行改定（改行脚本 182 `scripts/tmp-update-v46-t79-16s.cjs`，子串恰一次断言/库侧无同条件条目防漏），07:26 UTC 重启生效（PID 1520024，23 策略零拒启/停机持仓复核 2 trades 全平/0 ERROR）。现行形状：`marketCap > 0 AND marketCap < 7.4 AND realHoldDuration > 16 AND (entryMarketCap >= 7.4 OR realHoldDuration > 1800)`——地板 7.4 与 T84 豁免臂不动，只改冻结；P4 清仓带的 10s 缓冲刻意不动

### T65 卖臂阈值错开矩阵+holders 档位——不立 syb/top1 卖门（2026-10-25，v37 ca8f9493+v36 cf3d8177 成交票反事实回放）
- 缘起：「sybil≥35 / top1≥35 / holders≤N 卖点阈值不能跟买点一样，否则容易被震下去」→ 21 臂更宽阈值矩阵（syb 50/70/90、top1 50/65/80、×3tick 持续确认、syb≥50∧h<0.6h0 双因子、h≤2..6 档位）
- **绝对阈值臂全灭**：阈值拉多宽都救不回——松弛蛙 0x1d2e1ad229af6c7809d2a3d87939559eb4c47777 在宽臂 -134pp 误杀保留；止血集中在窄档、拉宽后止血先消失误杀还在。结构根因：**赢家早期筹码天然集中=拉盘形态**（豆奶 0xf3065ae23e3199f0b26840675f59dc5770567777 h0=8、OST 0x290203a898eecc537fd89afcea281d44e2177777 h0=5——人气门 OR 语义放进场的高集中赢家）
- **holders 相对回落臂**区分度完美（赢家 7/7 零触发）但触发滞后（触发时价格已跌透）=无操作价值
- **h 档位**：h≤2 唯一打平（+0.3pp 零误杀）；h≤2/3/4 全零误杀净效应≈0；**h≤4→h≤5 悬崖（Σ -139.1pp）**——OST 买点 holders 恰 5，h≤5 含等值=第一 tick 即触发收益 0%，h≤4=严格 <5 对恒 5→5 永不触发；h≤6 多杀李平安 0x707e838bbc16ce1de95e33b077e28ee657457777 / BNB传奇 0xbd2a3d13f4b59b8d58badeea9749dc3d22387777（晚触发更差）
- 裁定（2026-10-25）：**不立 syb/top1 卖门；holders h≤4 是零误杀上限但不新增（净效应≈0）**
- 工具=scripts/sell-gate-wide-matrix.cjs、scripts/sell-gate-h-tiers.cjs（182 跑）

### T64 止盈臂 trailing 改造对拍——暂缓（2026-10-25，live v36 cf3d8177 反事实回放）
- 提议：`profitPercent>50 / >100 即卖` 两止盈臂改 trailing——「峰值>50 且回撤>10」「峰值>100 且回撤>7.5」。语义三防线：峰值=买后运行 max 只增不减（瞬时 profit 会自关开关：峰 80 回到 45 时条件翻假）；回撤=当前回撤非历史 max（越过前的坑不得触发）；价格域+可靠峰值轨（outlier 不推峰，防幽灵峰值假触发）。逐 tick 评 `peak>50 AND dd>10` 与「上涨 50% 后回撤>10%」数学等价，无需带状态新因子
- 方法：cf3d8177 全部 13 success 买入（live 真实成交路径）× wss_price_ticks 链上真序回放；outlier 剔除；锚=成交后 tick 市价（**v36 记账量纲事故致 trades.unit_price 域不可信**：11/13 票 USD 域落库，uR 自检 [0.001,0.98] 实证；2 票 BNB 域 [0.96,709]）；两臂同加 +5tick 延迟口径（对齐 3.5s+5tick 双门确认窗，不对称比较会偏袒旧臂）
- 结果（受影响=峰值过 50 的 6 票；其余 7 票两案同不触发）：即时口径 sum −17.2pp / 双延迟口径 sum −19.1pp，3 好 3 坏：
  - 松弛蛙（峰 85.5）：旧臂确认窗**免费跟涨 54.7→85.5**，new 延迟口径反输 −22.9
  - 土狗（峰 56.8=触发即巅峰）：两臂同挨刀，延迟口径 new +7.1（即时口径 −39.2 是不对称比较的假象）
  - OST（峰 79.3）：−10.4；慈善币安（峰 51.0）/传奇之路（峰 53.6）：边缘峰 whipsaw −1.8/−21.9
  - BNB传奇（峰 103.8）：arm2 右尾捕获 +27.2~+36.1，**唯一结构性强赢**
- 结论：**暂缓上线**（n=6 单日全 flap，样本薄不足以调参）。结构洞察：①双门确认窗让旧臂在上涨票上天然带 ~3.5s 免费跟涨，「即卖吃不到涨幅」的前提在本引擎已弱化 ②右尾捕获只在 peak>100 成立 ③主要亏损源=峰值 51-57 边缘带刚 arming 即死
- 备选假设（下批样本再验，勿按 n=6 定参）：仅加 arm2（50 固定保留+峰值>100 后 trail7.5；本样本独立 +27.2 且不动其余 5 票）/卡牌分仓（一卡固定落袋+余卡 trailing）。工具=scripts/ab-sell-trailing-compare.cjs（182 跑）

### T31 graduation 资金口径+PCS 路由+sellPercentage 退役——豆皮/水案（2026-10-24，063f659+00339fc+32bf002）
- 豆皮 0x1fad…7777 / 水 0x25e2…7777（两票均 quote 盘，水=USD1）出内盘未清仓
- **flap graduationProgress 价格锚替换资金口径**：R=毕业市值/首市值恒比假设实证不成立（两票峰值 0.716/0.754 够不着 0.9/0.98 毕业臂=死臂）；新口径=池净入金 Σ(0.98×buy)−Σ(1.0204×sell) ÷ 毕业阈值，零价格依赖
- **PCS trader 构造崩溃**：PancakeSwapV2Trader 缺 log() 构造期即崩——毕业票手工卖自 10-22 上线起**从未成功过**（用户两次按钮清仓全失败的真因）；修复+quote 盘二跳 [token,quote,WBNB]
- **旧 L1 锚事故形状**：PCS 分支带 minOutRatio/expectedNativeOut=断流后恒陈旧信号价（0.17-0.39×）quote 活报价必拒→30min 熔断 7 连败
- sellPercentage 退役：sizing 唯一表达=cards（存量携带 fail-fast 拒启）；P3/P8 毕业臂 cards 1→2
- 单测：graduated_pcs_routing / graduation_sell_and_anchor / card_position / validate_legs / stop_loss_rules

### T32 止损「不回头」拐点调研+protect 三臂否决（2026-09-29，233 票）
- 三结构性结论：①回峰拐点 -15% 后不足半数回峰（43%），但「弹≥5%」概率任何深度 40-60% 不归零——震荡下车的真实代价是 5-10% wick ②击穿后持有期望恒 **-33%**（衰减不减速，不存在「跌够了会稳」）③flap 市值死地板 5-6 BNB（跌破 66% 不回；拐点带 8-10 BNB）
- 分层：flat 峰值<1.1×（36% 的票）击穿时刻中位买后 0-1min——现行 60min/-50 平均晚 30-60min 在终局价接刀
- protect 腿三臂配对回测全净负不采纳：A 无门 +2.33 / B(-25) +1.43 / C(-30) +1.26；2 票误杀 -2.29（CUE dd -32.5 时浮盈 +22.7% 全清 11 秒后冲 5.2×）——「冲顶前最后深蹲」横截面与真死不可分；-35 静态甜点仅 2 票依据不立门

### T33 v12 卖臂谱系+买入熔断（2026-10-15，a5d34af）
- 卖臂族：P7 分卡止盈/P2 止损/P4 市值清仓 4.5K（**marketCap>0 防线必带**——无值票 marketCap=null 恒 false 误放）/P9；tick 滞后教训（死票靠扫描路径）
- **买入熔断**：连败≥3（只计发单后链上失败，前置拒绝/资金不足不计）拉黑至进程重启+Telegram；「2 败 1 成」翻正清零
- 手工清仓=插 manual_trade_requests 行（后升级四按钮 T42）

### T34 引擎级 stopLoss 整包继承（2026-10-13）
- P11 与止损臂管的风险不同（回撤保护 vs 保命），整包继承而非二选一；鸡蛋案 c402609 同批=卖腿确认窗 2000ms+v12 全卖腿 bypassDebounce=false

### T35 账本票 -50% 价格止损 V 反误杀（2026-09-28，0xb47acc41…7777）
- score 4.20 全场最高=TPA 正确放行的好票；买入后 10s 闪跌 -56% 触发无确认窗价格止损全清，随后 V 型反弹至买价 3 倍
- 定性：无确认窗价格止损对「闪崩即 V 反」盘卖在坑底（卖侧结构性问题，确认窗/分级减仓候选——后由 3.5s+5tick 双门槛确认落地）

### T36 P4 120s 死票清仓臂（v26 批次内，2026-10-19）
- 持仓 >120s 无 tick 的死票清仓，配对 +0.0373 该批次最大单项。详档 auto-memory popularity-gates-v26

### T37 rug-exit-account-arm 账号健康卖臂（C166 交易侧，2026-10-2x）
- 持仓期检测宣告账号删号/删推（rug 前兆早于价格）→ FA issuerAccountState → 卖臂条件全清；裸调 apidance 绝不走 TwitterFetcher 缓存层（失败 1h 冷却会吞删号信号）；回测零接线因子恒 null（时序穿越防线）；库卖腿 v29 已上

### 戊、live 执行与事故

### T111 flap quote 汇率 V2 主源灰尘池挂价污染——买入口径失真+卖出 L1 恒拒熔断循环（MAX/METAB 案，2026-11-04 v70 首日）
- 案：v70 `f0898589`（both live 去叙事）02:46:29 买入 MAX 0xbe0d62b9a00a9ca8ba917a3f790c25af68cb7777（flap，0.004 BNB→453,550.85 tokens）；7s 后 P10 卖腿 fire，live 卖出**连续 5 次被 L1 预成交校验拒**（`报价到手 0.0040 < 预期 0.0097 × minOutRatio 0.5 (ratio=0.4156)`，02:46/02:48/02:49/02:51/02:53）→ per-token 卖出熔断 30min 循环（熔断按 tokenAddress 计，其它票不受影响）；账面 profitPercent -43%（虚高口径），链上真实浮亏 ≈-40%（可卖 0.0024 BNB vs 成本 0.004）
- 根因=**三级源①PCS V2 quote/WBNB reserves 无最小流动性门槛**：MAX 是 METAB 计价盘（quote=0x7425889fe94f9d693e8daefe88bcced6acfef4c0，QuoteSet 正常到达），METAB/WBNB 的 V2 池是灰尘池——WBNB 侧储备仅 **1.4e-5 BNB**，挂价 rate=**2.0966** vs 真实市场价 ≈0.87（V3 USDT fee2500 池流动性 1.9e22 充足），**虚高 ~2.4 倍**；V2 主源命中即 return（只拦「储备=0」）→ 全部 METAB 计价盘 tick price_bnb 系统性虚高 2.42 倍 → ①买入侧预期 tokensOut 少算 2.43 倍=「实收更多」不触发买侧滑点防护放行买入；②卖出侧 expectedNativeOut=qty×虚高信号价 → 链上真实报价恒 0.41× → L1 恒拒。对齐既有设计原则「零流动性 V3 池挂价不可信必须拦」——V2 侧漏了同款防线
- 修复（用户裁定「修门槛+重启」）：`_fetchQuoteRateV2` 加灰尘门槛——WBNB 侧储备 < `flapWs.quoteRate.v2MinWbnbReserve`（默认 **0.01 BNB**）→ null 降级 V3（WBNB→USDT 中转）；静态纯函数 `FlapAnkrWsCollector.isDustV2WbnbReserve` + stats `v2DustPairDowngraded` 计数 + debug 日志
- 自愈路径已验证成立：METAB 走 V3 USDT 中转拿真实 rate → tick 回归真实 → FA 价格修正 → 卖腿预期锚修正 → L1 通过自动清仓；同 quote 另一票 0x5771…7777 零信号未买入（无第二受损仓）。**实际自愈时间线**：03:09:46 重启 → 03:13:01 汇率源切 V3 USDT 中转（pool=0xC215…D80B fee2500）→ **03:15:01 MAX 全仓卖出成交 0.0022781 BNB（-43.0% 认损）**，修复生效→清仓仅 2 分钟；同窗新进程上 0xea44…7777 票完整闭环（03:08 买 0.004 → 03:13 卖 0.004148，+3.7%）
- 单测：`_test_watcher_quote_conversion.cjs` T16 段（100/100）——事故池值 1.42e-5 BNB 拦/恰界 0.01 不拦/自定义阈值；降级链三形状（主源短路/V2 灰尘→V3 WBNB/USDT 中转换算 ÷bnbUsd）+ bnbUsd 未就绪宁 miss 不冒充；源码口径锁（门槛在 V2 函数内+降级计数先于 rate 计算+stats 键+配置默认在场）
- 取证坑留档：182 对 wss_price_ticks/wss_events 的 token_address 无索引查询（ilike 前导通配/无 id 窗的 eq）statement timeout **被吞成空 data**（假象「表无行」）——验证落库活性须用 id 探针窗（`gte id desc`）；trades 列名=price 不存在（真列 price_bnb）

### T92 already-known 恢复轮询单端点全 miss→卖出误判失败丢 trade 行——多端点并行恢复（KYA 案，2026-10-29）
- 案：v51 `d41b9c29` KYA 0x587c61b4a5052b7e5e0563be61b9be0a0aa27777（flap，3 卡 0.006 BNB）21:02:16 全清卖出 tx `0x0fff…c83` **已上链成交**（status=1 块 130349778，gasUsed 697289，实收 0.0042089268551733835 BNB 进钱包），但请求层响应丢失重发同一 raw → 节点 `-32000 "already known"` → `_recoverTxFromAlreadyKnown` 取证成功进入恢复轮询，**主 provider（bsc-dataseed1.binance.org，LB 集群）getTransaction 12×500ms=6s 全 miss** → 恢复失败 fail-closed 判「卖出失败」不落账 → trade 行缺失；21:05:33 卖腿再 fire 时链上仅剩 4.4973e-11 零头被 T75 粉尘门就地清账（out=0 行）→ token-returns 页 FIFO 把 0.006 本金记成 **-100%**（真实 -29.85%）
- 根因=恢复路径单端点依赖：tx 实际已上链，但同一 LB 端点的事务索引滞后 6s+ 即饿死轮询；已有机制（T38/T69 三形状取证 + 恢复追踪）链路无恙，缺的是轮询视野
- 修复两件（用户批准「修正吧」）：①**数据补账**：补 21:02:16 真实卖出 trade 行（input 939203.17/output 0.0042089268551733835 BNB，unit_price=USD 域换算 bnbUsd≈752.18，cardTrade 3→0，`metadata.manualCorrection` 案号留痕幂等）+ ExperimentStatsService 重算 stats（totalReturn -15.53→-11.64、bnbChange -0.0168→-0.0126）；重放安全核对：`_loadHoldingsLive` 卖行 remainRatio=max(0,…) 钳 0、qty=0 跳过粉尘行、卡账本只认 after 绝对值——补行即可、粉尘行免改；②**代码加固**：BaseTrader 新增 `_recoveryProviders()`（主 provider + `BSC_RECOVERY_RPC_URLS` 同源备用池 dataseed2/3+defibit1/2，懒构造 `_recoveryProviderCache` 测试可注入锁单端点）+ `_pollTxResponse` 重写为 `Promise.allSettled` 多端点**并行**轮询（任一端点见 tx 即恢复；单端点 throw/miss 不吞恢复；12 轮×500ms 窗不变，超时日志改「全部端点未见」）
- 单测 _test_nonce_manager [3e]（44 通过 0 失败）：(a) 主端点恒 miss+备用第 2 轮命中→恢复成功（含双端点调用计数断言）；(b) 主端点 throw ECONNRESET+备用命中→allSettled 隔离仍恢复；(c) 源码口径三断言（`_recoveryProviders`+`Promise.allSettled(providers.map`+池含 dataseed2）；既有 5 处 provider 打桩全部预置 `_recoveryProviderCache=[t.provider]` 锁单端点（零网络红线，含 3b-b 换 provider 同步换 cache）；相邻套件 live_hardening/tx_seen_receipt/gas_dynamic/approve_max_grant/flap_minout_signal_anchor 全绿
- 观察点：**182 上运行中的 v51 进程（PID 1833938）持旧代码，多端点恢复下次重启/部署才生效**；同实验 28 SELL 中仅此 1 笔 already known（同周 T38 双发同族）；排查/补账脚本 `tmp-check-587c-{meta,ticks,trades}.cjs` / `tmp-fix-587c-trade-backfill.cjs` 入库留档
- 方法论：already-known 恢复失败≠交易失败，凡恢复超时先人工核链上回执再改账（本案回执 status=1 直接反证）；LB 公共端点不可作唯一取证视野

### T81 税币买卖数量不闭合→web FIFO 误判「持仓中」——全清腿残量归零（普通人案，2026-10-28，3b71f7c）
- 案：v43 `7dd26b85` 普通人 0x934b16d660628ea14174a2387b1ca50585e67777（flap 税币）00:21 UTC 买 0.008 BNB 余额差法实收 717,544.49；00:46 全清卖出时链上余额仅 699,608.24（~2.5% 持有期内被税/反射抽走）→ live 卖出行 `input_amount`=链上实际卖量（账面>链上按链上卖）→ trades 买卖数量天然不闭合，token-returns/trades 两页 FIFO 剩 17,936 被误判「持仓中」，**并误渲染「卖出全部」手动按钮**（renderManualTradeButtons 以 hasUnmatchedBuy 判持仓——显示 bug 兼功能 bug，点了会对已清仓票发起真实卖出）
- 口径事实（引擎侧无恙）：PM 全清腿 ledgerQty=账面原值精确清零（T75 链路）、experiment_tokens.status='sold'、cardTrade 4→0；trades 行如实记链上事实（买=balanceOf 前后差、卖=链上实际卖量），不闭合是税币链上事实非记账错误——**修复放 web 解释层，不改 trade 行真值**
- 修复（experiment_token_returns.js / experiment_trades.js 两处 FIFO 卖出分支）：全清判据 `metadata.sellPercentage>=1 OR cardTrade.after===0`（virtual 2838 行/live 3262 行/毕业卖/手工卖统一写点）命中且队列仍有剩余时——剩余数量归零（持仓判定/status/CSV/手动按钮全走 hasUnmatchedBuy/remaining 族）、剩余成本并入本对成本（税损已实现，pairCost=0.008 全部买成本实现，returnRate −29.03%=诚实全回路）；案票验证 exited/零剩余 + 三对照=无标记历史形状 bit 不变/部分卖（sellPercentage=0.5）不清零/虚拟精确买卖 drain 空转
- 关联残留（未动非事故）：`_loadHoldingsLive` 重启重放 trades 净额同样得出 17,936 账面 → 链上 balanceOf 对账兜底（数量以链上为准，实际剩 ~3.5e-8 粉尘=卖量 6 位小数舍入尾差）；卡账本重放 after=0 → 无卖腿 sizing，粉尘仓静置，T75 粉尘门为第二道防线

### T75 全清腿记账 undershoot 幽灵仓——Number 往返吃 ulp 留 3e-11 + 粉尘残仓清理门（ELON2028 案，2026-10-27）
- 案：v41 40754e0d ELON2028 0xf5f3f01bacbfc2a8f08451eee501712693377777（flap）已全部卖出后卖腿持续 fire——23:26-03:01 共 **11 笔 revert**（每笔 337,726 gas ≈ 0.0000168863 BNB，合计 ~0.000186 BNB），L3 熔断 30min 冷却 + 卖腿「失败每轮重试」= **~31min 一轮永动烧 gas**+TG 告警循环；web 侧「部分卖出 100%|余仓=0.0000 余卡=0」假象（显示格式掩蔽 3e-11 残仓）
- 根因两层：①**记账 undershoot**——`_executeSellLive` 卖量 `new Decimal(Number(holding.amount)).mul(sellPct).toNumber()` Number 往返吃末位 ulp：PM Decimal 账面 `296034.40598014063` → double 化 `296034.4059801406` → 残仓恰 **3e-11** → PM `remainingAmount.eq(0)` 删仓判据不成立 → 持仓不删 status=bought 幽灵仓常驻；**E5d 当年只修了虚拟路径（2807 行 Decimal 直通），live 路径漏了同款**。②**终止路径缺失**——链上真粉尘 1.7684893e-11 > 0 → externalDisposal 臂（只认链上=0）接不住 → SyncHoldings 每 5min「按链上数量卖出」1.77e-11 个 → flap Portal 产出 ~3.34e-19 BNB 必 revert（custom error 0x76baadda）
- 修复两件（用户批准「两件一起做」）：①全清腿（sellPct>=1）记账量=账面 Decimal 原值 `ledgerQty`（PM remaining 精确归零删仓；部分卖保持链上请求量，余仓本就允许非零，下一条全清腿精确清掉）；②**粉尘残仓清理门** `dustCloseValueBnb`（default.json fourmemeWs.live 1e-4 BNB ≈ $0.06，显式 0 关门）——预期卖出所得 `expectedNativeOut=qty×信号价/bnbUsd` < 线 → 不发链上卖单，`_closeDustPosition` 就地清账删仓+落清仓 trade 行（inputAmount=账面原值/outputAmount='0'，重放 remainRatio 钳 0 防复活；metadata.dustClose 留痕）+warn+TG 告警；**锚缺失（价/汇率任一 ≤0 → expectedNativeOut=null）fail-open 照发**（不误杀正常仓）；externalDisposal（链上=0）语义不变先于粉尘门；部分腿命中同清全账（部分腿所得已 < 线时整仓必然也不值 gas）
- 单测 _test_live_dust_close 27 断言：T1 事故现场反证（ELON2028 实数 buy 394712.54130685417 + partial 98678.13532671354 → holding 296034.40598014063 全清 → PM 精确删仓；**旧 Number 往返形状 PM2 重放 → 残仓恰 '3e-11' 与日志账面值逐位一致不删仓**）/T2 门命中 0 tx+PM 删仓+trade 行留痕+告警恰 1 次/T3 正常仓照发/T4 锚缺失 fail-open/T5 externalDisposal 原样/T6 部分腿余仓语义不变/T7 显式 0 关门
- 受影响既有套件 12 个全绿（live_record_trade_clamp 17、graduation_sell_and_anchor 49、sell_leg_scan_fallback 21、manual_trade_queue 119、holdings_replay_precision 21、graduated_pcs_routing 25 等）；live_dual_platform 源码断言正则一并修正（存量失败=2026-10-24 PCS 路由重构后未跟上，git stash 验证与本次无关）
- 重启后行为预判：重放 book 残差+链上粉尘可能再注入粉尘仓，但首个卖腿 fire 即被粉尘门就地清掉（一次性，无 gas 无告警风暴）——链条闭合；全实验仅此一票中招
- 方法论：日志「余仓=0.0000」显示格式不可作清仓证据，须看 PM positions 键是否存在+SyncHoldings 偏差告警；ulp 级事故反证必须字符串/Decimal 构造（T46 同坑）

### T69 nonce 取证第三形状——NONCE_EXPIRED transaction 字段（邪恶千问幽灵卡案，2026-10-26）
- 案：v38 e5438645 邪恶千问 0xb05b2024f03fb05aa7229e168bfb014f4e567777（flap 税币，4 卡 0.004 BNB）16:23:00 第 1 卡卖出 tx nonce 1777 **已上链成交**（0xc01d…a01，block 129737025，实收 0.0014973 BNB 进钱包），但 ANKR 节点 getTransaction 索引滞后 → ethers broadcastTransaction 轮询超时后查 nonce 已消费 → 抛 NONCE_EXPIRED，首发 raw 在 **error.transaction** 字段（info 里只有 error 无 payload.params）→ T2/T38 取证只认 info.payload → 取证 undefined → fail-closed 判「卖出失败」不落账 → 账面 4 卡、链上 3 卡
- 连锁：后续 3 次卖出全部成功但错位记账（16:26/16:28/16:29:53 各 1 卡，此后链上只剩 1.4e-11 尘埃）；16:31:14 起「账面第 4 卡」（幽灵）按链上余额 1.4e-11 报价卖出 → revert "AS" 每轮重试，每 ~31min（断流票扫描节拍）熔断+TG 告警循环，至修复已连败 21 次
- 资金无损：4 卖合计 0.007462 BNB > 成本 0.004（+86%），幽灵卖出 BNB 真实到账，纯记账缺失
- 修复：`_errorRawTx(error)` 共用取证源（payload.params[0] 臂 + **transaction 臂**：raw 字符串 / TransactionResponse.serialized 两形状）；`_recoverTxFromAlreadyKnown`/`_probeNonceErrorTx` 双双改走——取证命中 → 轮询 getTransaction 恢复首发追踪（上链则照常 awaitReceipt 记账）；两源全缺仍 fail-closed。至此 nonce/already-known 三形状齐（T38 payload 臂 / T2 nonce payload 臂 / 本案 transaction 臂）
- 单测：_test_nonce_manager [3d]（transaction raw 字符串与 serialized 两形状恢复反证 / 双源全缺 fail-closed 语义不变 / 源码口径）38 断言
- DB 修正：补 16:23 幽灵卖出 trade 行（cardTrade 4→3，metadata.manualRepair 留痕）+ 后三行 cardTrade 顺次改 3→2/2→1/1→0——重放恢复只认 cardTrade.after 绝对值（后写覆盖），**只补行不改后行=最终仍挂 1 幽灵卡**；修正后重放 0 卡 0 仓与链上一致
- 对账方法增量：balanceOf 按 block 回放定位余额消失点（eth_call 带 blockNumber 逐块二分）；幽灵卡排查先看 SELL 信号 metadata.tradeResult.reason 是否 NONCE_EXPIRED（nonce too low: next N+1, tx nonce N 的 N+1 即证明首发已上链）

### T38 v36 三记账事故——卖出实收记零/already-known 双发/读零虚增（2026-10-25，412cb77）
- 三独立形状（同根因族：ANKR HTTP 负载均衡滞后读+发送层 already-known 误判）：①卖出实收记零（旧谓词 `(after-before+gas)>0n` 撞滞后读 diff=0+gas 恒正→实收记成纯 gas）②already-known 当拒收重发（首发响应丢失但 tx 已入 mempool，重发撞 already known 误归类→reset+重签 nonce+1：BNB传奇 0xbd2a3d13…7777 幽灵卖出+松弛蛙 0x1d2e1ad2…7777 双买各 0.004）③余额差读零→估算兜底虚增 11%
- 修复：谓词改 `after > bnbBefore`；`_recoverTxFromAlreadyKnown`（从 error payload 提取 raw→Transaction.from(raw).hash→getTransaction 轮询，**绝不 reset 重发**）；单测 _test_sell_settle_predicate / _test_nonce_manager
- DB 修正 6 项（幂等 guard+metadata.correction 留痕）；13 token 重放归零后重启
- 对账方法论坑：ERC20 to=wallet 查 topics[**2**]；getLogs 块窗≤4999 且 head 留 500 块余量；多段路由买入需 filter+sum

### T39 手动交易双支持上线（2026-10-22，a784f99+e8cde92）
- token-returns 页四按钮（买一卡/卖一卡/卖全部/停止卖出锁）+引擎 2s 轮询 CAS；手动操作落 signals+trades（isManualTrade+cardTrade）
- 真实资金闭环实测 +0.95%（BNC stock 0x78a7c4ca…7777）
- 两上线修复：POST 列名 PGRST204（experiments 无 name 列→「实验不存在」误报全挂；打桩单测拦不住真实列名错→T11.10 源码口径反证）；非 cards 全清 cardTrade 缺键→重启后卡数虚高
- 尘 tick 死盘票买拒是正确行为（FA 价格链真无价 fail-closed）

### T40 妹珠买入量纲事故（2026-10-20，2c04c2e）
- fallback 漏乘 bnbUsd 低估 **719×**；残仓处置成规=DB 修正留痕→重启对账→manual 全清

### T41 蓝蛙 minOut revert 案（2026-10-21，a944127 四件）
- quote 滞后块虚高卡死 minOut+8.6s 盲区；修复=`minOutAnchor=min(信号价期望,quote)` 取较低者（平稳/暴跌盘锚 quote、暴涨盘锚信号价期望）

### T42 滑点 5→20——BI 案（2026-10-19，39c32e2）
- 内盘高滑点≠浪费（拉盘期滑点付的是即时成交权）+「暴涨期没买到=解盘」；web 兜底硬编码复发同批修复

### T43 双跑事故族——重启竞态+粉尘+v21 双记账（2026-10-18/20）
- --force 不杀旧进程双跑坑（同 txHash 双记账实证；**轮次表并行 R1 是发现特征**）→ 单实例锁 7118e3b
- 粉尘 1e-11 即恢复持仓（阈值必须 0）；重启 SOP 四步（kill→确认真死→核持仓→setsid nohup --force）
- 实盘重启前持仓确认规程：复核口径=**卡账本净额非 trades 行计数**（中国龙案=超龄窗卖腿停摆成死仓）

### T44 d97a fire→成交 9.1s→N3 默认开（2026-10-17，0xd97a…7777）
- copy 门如实工作（31.2%>20 拦）；9.1s 主因叙事链路时延 → 叙事预触发（N3）默认开（tick 时刻预评+后台 getRating，与 fire 直调共用 inflight join）

### T45 live 买入提速四件套（2026-10-14，41e1dcb）
- WSS 快速回执（自家 WSS 见成交 tick 即轮询拿 receipt；拿不到让位原路径 bit 一致）/语料就绪即评门/vision 预判门 C72（1 题判语料是否已足够免图）

### T46 卖出延迟 13-17s 三段——GROK 案（2026-10-15，ac1da67）
- 三段病因：每笔重复 approve（最大项，精确额度卖即耗光）/receipt 4s 栅格（ethers pollingInterval 默认 4000 全仓未设）/预发串行
- 修复：MaxUint256 一次授权（首卖一笔此后恒充足跳过）+记账精度钳制（**全 Decimal 比较**——double 吞 1e-11 差异致钳制静默失效）；修复后纯路径 1.33s（~10×）
- 遗留：每票首卖仍付一笔 approve ~8.4s（Approval 事件不在 WSS 白名单管不到；候选=成交后后台预 approve 待裁定）
- 部署时点幽灵大扫除：7+1 核销（账面尾数幽灵会让卖腿空转 revert 烧熔断计数）；JS double 精度坑：事故现场反证必须双字符串/Decimal 构造

### T47 v11 live 首验（2026-10-14）
- hardCap OOG 假 revert（estimateGas 拒绝≠链上必败）；市值门 15K（极速拉盘票不买）；非 BNB 计价盘放开买入（元宝案）；卖出分派错案翻案 fcc639a；gas 下限 8ec4ec5

### T48 live 验收遗留（2026-10-1x）
- 加固全部完成（L1 assertMinOut/L3 卖出熔断/买入熔断/L5 回执绝不自动重发/maxPositionTokens）；**真实资金 0.001 BNB 闭环 runbook 待用户执行**（docs/live-acceptance-runbook.md）

### 己、回测与数据口径

### T49 回放链上真序修复——凑凑案（2026-10-08）
- 根因：`sort(id)` bigserial 分配序≠提交序（watcher 延迟落库产生 id 序与 block_time 交叉）→ 未来 3s 的峰提前喂进价格史，P11 算出 +49% 假峰→-35% 假回撤提前全清 -3.5%（真时序该票涨到买价 4.8 倍）
- 修复：`compareByChainOrder`（block_number, log_index, id tie-break）；单测 _test_backtest_chain_order
- A/B 对拍：**纯排序效应 +4.74 BNB**（R0 旧 +2.01 → R1 新 +6.75）；乱序前视系统性伤害卖腿（假峰提前触发回撤保护提早离场）
- 可比性断裂：历史回测绝对数字失真；同窗相对比较仍成立（同批行同 id 序，乱序确定性）

### T50 虚拟↔回测一致性对拍（2026-10-10，a21fa102）
- 配对口径：sourceExperimentId=虚拟自身（虚拟自己就是采集器→两边数据完全同源）；对拍须用 metadata.timestamp（executed_at=运行墙钟）
- 差距演进：A -1.243 → B -1.029 → **C -0.989（差 +0.1045 反转为回测略优）**；CZ 案「价按 fire、时按完成」口径纠缠待裁定
- **graduation 前视事故**：`_loadGraduationEvents` 装载即填 `_graduatedTokens` → 买入成功点查到 14s 后才毕业的标记直接@买价补卖 0%——修复=标记挪到消费点填充（红线 6）
- 「零毕业卖出日志」谜底：毕业票全被 P11 在事件前竞速卖掉，机制正常非 bug
- 坑：`.in()` URL 超 8KB 批 50 上限；trades 列名 trade_direction；wss_events.block_time=落库墙钟（链上块时间在 payload.blockTimeMs）

### T51 BacktestTickCache+回测性能（2026-10-0x~10-1x）
- (sourceExperimentId,platform) 粒度全量缓存运行期过滤（任意窗口共用 bit-identical）；**探针与装载必须锚定无序形状**（`ORDER BY id` planner 弃索引 8s 超时）；maxTickRows 默认 100 万大窗口须放宽
- P3-P18 性能批次（STALE delta 侧车 tmp+rename 原子重写等）；_test_backtest_keyset_paging 存量失败待裁定

### T52 flap USD/BNB 量纲坑（2026-09-28 首犯，10-14 再犯）
- trades.unit_price=USD 口径，wss_price_ticks.price_bnb=BNB 口径，比值≈BNB/USD（~777）——直接比价得出「-99% 归零」错误结论，正确口径下实为 +540%
- 同族再犯：快照因子键 firstPrice/currentPrice/fdv/marketCap 全是 USD，`*Bnb` 后缀键才是 BNB
- 同秒多块票对拍必须 (block_number, log_index)

### T53 four.meme 盘型语义（2026-10-03 链上实测）
- **quote=0x0 是正常 BNB 盘**（不是 WBNB）；ERC20 quote 盘 78% 但绝大多数 funds=0 死盘；`version=0+mgr=0x0+全零`=毕业删档
- BSC getLogs 端点矩阵：dataseed 禁/publicnode 只服务链头 5k 块/**ANKR 付费连接 wss→https 同路径即 HTTP RPC**（历史 getLogs 唯一可用源）

### T54 flap QuoteSet 冒充事故（2026-10-0x）
- quote_token 误标致价格换算冒充；全量回填闭环（协议真起点块 51,316,728）。详档 auto-memory flap-quote-impersonation-incident

### T55 PCS V3 Swap 改版签名（2026-10-0x）
- Swap 事件尾多两个 uint128 fee 字；标准签名扫池全 0 静默假象（「池子不存在」误判）。详档 auto-memory pcs-v3-swap-signature

### T56 双平台口径（2026-10-0x）
- platform='both' 单引擎 per-token 分派；**回测/查询 platform 单值 `.eq` 循环勿 `.in` 多值**（planner 弃索引）；live=单引擎双 trader 同一钱包共享 NonceManager（shareSignerFrom 红线）

### 庚、机制迁移与架构

### T57 FA 两阶段喂食+chainLate——鸡蛋案（2026-10-14，0x906e95e2…7777）
- WSS 实测不慢（flap p50=0.72s/p99=1.24s）；3.6s 断供真因三段：①sender RPC 回查（并发 4）阻塞 FA 喂食乱序 ②lastTickAt 无条件赋值被迟到 tick 回拨 ③currentPrice 被迟到旧价覆盖→**fire 价低锚 61% 的直接来源**
- 修复=两阶段喂食：价格段 WSS 到达即喂（fire 价不被回查延迟污染），wallet 段 pushRow 回推补（holders/K 组/GMGN routedBuy 用真 sender）；chainLate 复合水位（block,logIdx）拦迟到旧价；holderTrend 事件环形缓冲+逆向撤销重放（唯一序无关解）
- 测试坑：合成 tick 须全局递增 log_index（真实链上块内 li 严格递增，恒 0 撞 chainLate 判据）
- 单测 _test_fa_deferred_wallet_feeding（49 断言含事故现场反证）

### T58 watcher 架构废除回迁直连（2026-10-09，c4abb88）
- 动机：watcher DB 中转 ~1.5s+bigserial 乱序失真 → 实验进程内嵌 ANKR WSS collector（引擎直消费内存回调，DB 仅持久化）
- 三约束：采集覆盖=现役 both 实跑实验即事实采集器（单平台实验只持单 collector）；ticks 新行 experiment_id 恒 NULL；watcher 四正交改进全部随迁（topic0 白名单/SenderResolver/quote map 持久化/断流自愈）
- 首启 27s 崩溃教训：logger 实例方法解引用裸调用丢 this → unhandledRejection（Node 24 默认 fail-loud）——**桩方法体内必须用 this 才能暴露解引用丢失**
- TPA 触发耗时：live 缓冲 2ms/offline 111ms（watcher 时代 1-2s/批，三个数量级）；断流风险用户裁定接受不加 watchdog
- 单测 _test_embedded_collector_architecture（42 断言）

### T59 卡牌仓位机制迁移（2026-09-27，96e32d4）
- 迁自 rich-js：perCardBNB 开关（不配零变化）；卡账本 `_tokenCards` 维护在卖出成功分支，trades metadata cardTrade 绝对值重放恢复
- 重放精度钳制：`Insufficient token balance` 差异≤相对 1e-9 → 钳到持有量重试；单票失败只跳过不中断恢复

### T60 策略库上线+创建页只读化（2026-09-28，2e18361+77fac2b）
- `strategy_library` 快照 copy-in（引用=只读快照卡，改库不影响已建实验，**改库须重启实验进程**）；脏 groups/cycle fail-fast throw 拒启（静默失效=腿恒可见是危险方向）
- 创建页只读化（77fac2b）：腿只能来自库引用（用户裁定：所有实验策略必须来自库引用，不手写腿）；routes 必须走 dbManager service key（anon 被 RLS 静默过滤）
- 2026-10-24 sellPercentage 加入 fail-fast 族；groups/cycle 由 act* 接棒【cycle 分桶路由已废 2026-10-15】

### T61 OPB 在线分类+dataPrefetch 退役（2026-10-0x / 10-17）
- OPB：实时代币分类双门触发+60s 扫描补救，写 token_profiles（全局 PK 不挂实验防级联删）；重启过渡期全史路径防涨幅失真；阈值判定与离线 classifyToken 共用单一真相
- dataPrefetch/visionPrefetch 随 C84 整链退役（存量实验带该段=静默丢机制）

### T62 效率优化六批次（2026-10-15）
- preFilter live 平移默认开（**AST 直传防线**——String() 化恒 null 静默失效）；strategy_signals 进程内缓存（成功才提交，绝不以缓存遮蔽落库失败）；永久阻断条件编译缓存（new Function 模块级）
- 规程：一个阶段只跑一个实验（起新前先停旧，须用户确认）；验收实验只用最佳策略不自编极简

**T150 站立抛压三修（2026-11-16，bt-v136 误伤面归因引出，commit 22be8fac）**：BINANCE（+0.159 被拦最大误伤）归因=组织开盘被首两波门持有 60s→价格过 28.5 门→错过。用户两裁定立法：①「我们整个策略希望解决的问题是早期参与者太多所以抛压会大，那么小额持仓自然就不应该算在其中」——f0/wave/clu 计数只认净持仓>尘线（T98 `_holderDustTokens` 同口径；0=无首可靠价退化只剔已清仓 net≤0）；已清仓/尘埃钱包抛压已释放不计，冻结前每次读取现算=小队出货后计数实时回落；②「launchFirstWaveWallets 只看两个 slot 不太够……2 秒以内都可以放进去」——波窗从「首块后第一个活跃块」扩为 2s 内**全部块**（0x6e3a 案 0.0385×3 等额三连买在第二块漏计——用户看页面对拍发现）；③同车修 clu 选优 BNB→钱包数（0x6e3a 的 0.594 鲸单单钱包簇压住 6 钱包簇/0.1155 三连买簇致 clu=1 退化——簇键语义=同块钱包数）。等额簇两键（launchEqualCluster*）刻意不滤（0x0385×3 出货后金额指纹仍在——出生期取证纯观察语义，不在门串）。**13 票对拍**：BINANCE 救回（f0 2→1/wave 4→2/clu 2→1 放行）；虚拟猫咪/SAFU 仍挡（组织钱包在场=真站立抛压 wave2s=3）；0x6e3a 解禁（小队 23s 全清=抛压已释放——按抛压理念为正确行为，其后续断流 −0.0108 归 actTotalBnb/act_low 低活跃门职责，v136 全链下大概率仍拦）；A村 clu=11/币安村/LongCat/食蟹猴 clu=3 簇键照拦；中国村/B/Kiki/POORNANCE 放行但它们 v136 实际被 FP4/cheat 拦（本改动不影响其结局）。门串零改动（同名键语义升级自然传导）。单测：V 段 10 断言（V1a 尘额剔除在清仓前已生效/V1b 全清仓计数塌放行/V1c 等额键不滤/V2 站立保持仍挡/V3 BINANCE 形状/V4 鲸单劫持修复/V5 dustTok=0 退化/V6 实时回落）+I1/I2（wave 5→8 全块）/K1（[1,1]→[1,3] 旧「第一个块」反证随立法替换）/P3 源码锁换新实现 81/0 全绿。**回测验证待用户放行（「先不要回测，还有一些地方要调整」）**。

**T152 门链非阻塞化（2026-11-16 效率根修，commit 67c9d142）【2026-11-17 T154 已整体回退——架构恢复原始 debounce 阻塞式，详 T153/T154 案】**：`_advanceDebouncer` 不再每 tick `await Promise.all(inflightEvals)`——门链 fire-and-forget 跨 token 并行（`_buyingTokens` 防同 token 重复=语义安全），段边界+收尾统一 drain。**根因链**：每 tick 阻塞等 Jev 网络返回（~1.4s/链×~2800 信号）→ 97% 墙钟在阻塞上（纯回放仅 2.3s=v139 实证）→ 33h 窗 54min。修后 33h 窗 **1.8min（29× 提速）**。行为变化：虚拟时钟在门链期间继续推进（对齐实时引擎），信号数从 ~2800 降至 ~700（此前阻塞设计人为冻结虚拟时钟使条件可重复触发）——**该行为面巨变即用户否决根因（非纯性能优化）**。**排查全档**：v139 纯回放 2.3s 定案→A/B shadow 对照排除→直方图 167 链×1.38s=230.5s 占 97%→T148b mem 形状/锚双修（前视+miss 根因）→T152 非阻塞化。仪表：效率分解+直方图+miss 日志+FP4 计时（全退役或保留为观察件）。

**T151 前期买入太多推迟臂验证（2026-11-16 bt-v137/v138 T152 跑）**：v137（T150 基线）+1.11 74 票 vs v138（T151 推迟 60s@1B）**+1.86** 54 票 → **净效果 +0.75**。止血面：v137 独买 25 票 Σ−0.88（推迟臂拦掉的全是亏损票——CBC −0.062/BINANCE −0.064/共进 −0.060/MONSTER −0.042/街舞小猫 −0.033 等）> 预扫估计 −0.52；代价面：v138 独买 5 票 Σ−0.18（小树/薄饼/GIGA 等）；共同票 49 张 ΣΔ+0.04（延迟入场价更优的微正贡献）。FA 键 launchBigBuyBnb（D2 累计口径：出生窗每钱包累计买 ≥0.2B 的钱包合计——D1 首买/D3 首2s总量 否证）；ladder v25 全腿 ` AND (launchBigBuyBnb < 1 OR sinceFirstTradeSec > 60)`。【2026-11-17 T154 回退架构复跑终值（ladder v26 同窗）：v137 +0.72 113 票 46.0% vs v138 +1.53 129 票 48.8%（318 笔）→ 净效果 +0.81；上列 T152 时代读数（+1.11/+1.86/+0.75）作废】

**T148 门链拉数 mem 路径三修（2026-11-16~17 效率二轮，零架构变更）**：T152 排查中暴露 mem 拉数三 bug 叠加：①T148b `memPullTicksFromIndex` 返回纯数组而非 `{rows,anchorTickCount,capped}` → 服务 `Array.isArray(mem.rows)` 恒 false=持续 miss → 每次回退 DB 前固定 600ms sleep（回测墙钟黑洞）；②T148c 锚过滤读 `block_time`（mem 索引行无该属性恒 undefined）→ `undefined <= anchorIso` 恒 false → 全行被过滤=0 行 miss——改读 `timestamp`（数字恒在场）；③T148d cheat/BP snapshot 消费 `block_time` 而 mem 行只有 `timestamp` → 快照分析全崩 100% 门拒（0 成交事故）——导出行 `r.block_time = new Date(r.timestamp).toISOString()` 重建（用户质询「怎么能用当前时间」澄清：timestamp=tick 原始时刻非 Date.now）。修后 33h 窗 **~8.6min**（v138 retry 514s 实测，vs 54min 起）。单测 `_test_backtest_mem_pullticks.cjs` 10 断言（形状/timestamp 锚/重建口径）。

**T149 sinceFirstTradeSec 双年龄门（2026-11-16，bt-v135 0x3441cc2a 案，ladder v23→v24）**：FA 新键=距首笔可靠买秒数（write-once `_firstTradeAtMs`；null fail-closed 宁拦）。动机=创建后静默 ~50s 才开交易的票：首两波满员但 tokenAgeSec=72>60 年龄单门放行接刀。首两波口袋门年龄放行臂改 `(tokenAgeSec > 60 AND sinceFirstTradeSec > 45)` **双门 AND**（创建锚与首笔交易锚都要过界）；v23 首版误整臂替换为单门（用户澄清「我是要加一个 sinceFirstTradeSec > 45 不是把原来的去掉」，存续几分钟仅 bt-v136 误跑消费）→v24 修正并存。单测 `_test_token_age_sec.cjs` I 段 7 断言。

**T153/T154 门链架构实验与整体回退（2026-11-16~17）**：效率追查期间先后部署 T152 非阻塞（debouncer 去 await）→T153 两阶段模型（信号检测/门链并行评估/交易重放执行三段，目标 54min→6-8min）——用户两裁定否决：「我认为 debounce 是对的呀」「我只是在原来的 Jev 信号判断流程前面增加了一个预先判断，为什么要改架构？意义何在」→**T154 全量回退**：T132 逐 tick 评估、T152 非阻塞、T153 两阶段全部删除，恢复原始 `await Promise.all(inflightEvals)` 阻塞式（tick→debounce 200ms→fire→FP4→cheat Jev→BP Jev→买，全腿统一）。**教训**：①非阻塞/两阶段改变虚拟时钟推进语义（门链期间时钟继续走 vs 阻塞冻结），信号数 ~2800→~700=行为面巨变非纯提速；②架构红线=性能问题优先修 bug（T148 三修后 8.6min 已达标）不动架构，动架构须用户明示。回退后最终架构复跑（33h 窗 2026-11-02T06→11-03T15，ladder v26）：**bt-v137（T150 基线）+0.72 113 票 46.0% / bt-v138（T151 推迟臂）+1.53 129 票 48.8%（318 笔）**，耗时 477/514s。

**T155/T156 BP 位置门退役（2026-11-17，5d89cea0）**：预检发现同信号 FA `currentVsLaunchPct=28.29`（触发过线）而 BP 门独立算出 40.5 拒买——两体系同指标不同源（FA=T139 地板全史滚动锚；BP=锚窗内重算）数值漂移不一致，用户质询「为什么要重复算？为什么会不一致？」「这两个要一致的吧……全部要对齐 FA」。裁定「现在买入价格，完全是被信号触发因子表达式控制，为什么又要再做一次判断」→**T156 删 mapper none 桶统一位置臂**（`NORMAL_ENTRY_LAUNCH_PCT=28.5` 整段删除；ladder 条件已有 curVs ≤28.5=FA 因子表值独占价格控制）；BP 门职责收窄=盘型/点位形状/活跃度/筹码。T155（FA curVs 透传 BP ctx）随撤销——位置门已删无需透传。对拍 +0.64 增量（33h 窗）。

**策略调整五件+豁免线三连收回（2026-11-16~17，88a5bc90+163dac43+e32d7a0a+6f947adf+2d5de4d3）**：①**bundle-wave-exit 卖臂删除**（T147 立法次日用户收回；FA 键 sinceEntryEqualBundleWallets 保留纯观察）②**stallClose 30s/0.02→40s/0.01**（用户裁定「30秒断流卖出，改为40，且对交易额度最小要求降低为 0.01B」）③**破发豁免线三连**：<0→<10（「launchMinVsFloorPct < 0 改为 < 10 其它臂也要这么改」）→v27 <10→<5+**推迟门同享豁免臂**（盘型门和推迟门都豁免经历过回调的票）→v28 **收回 <0**——**0x59c6af88…7777 给币安的一封情书案**（flap，age=16s/wave=6/簇=4 首两波门本该拦，v26 豁免线 <10 把 launchMinVsFloorPct=**2.06** 的浅回落冒充「经历过破发」放行，−28.41% stallClose 40s 止损）；机理=分母地板 min(常量,首买价)，浅回落票滚动最低天然贴地板上方几个点，只有 **<0 真跌破地板**才算「前期买入者已离场」抛压释放——用户看完信号页快照后即时收回 ④**famous roster v9=34 址**（+0xdd6f…3134 用户点名「也进 famous」）⑤**FactorBuilder 补 launchBigBuyBnb 快照白名单**（T151 落地漏登——信号页「无快照(历史信号)」显示根因，e32d7a0a）。v27 载体 bt-v139（16b41929）跑 3min 停止留行；**v28 载体 bt-v140（6e75ed6d）33h 窗结果（2026-11-17）**：127 票 +1.18%（45.7%，299 笔）vs v138（v26）Δ−0.36——三路归因（scripts/tmp-v140-diff.cjs）：①共同 112 票 Δ−0.29（Cashless 单票 −0.15 主导=晚入时点漂移+Jev run-to-run 方差混合）②v138 独买 17 票近中性：误伤 7 张 Σ+0.32（噜噜 +0.1006/万梗捏 +0.0924/RAM +0.0919）vs 止血 10 张 Σ−0.35（**0x59c6 Muu-chan −0.0560=立法案票精确兑现拦下**、Anon BnB −0.0486/CZ −0.0411）③v140 独买 15 票 Σ−0.09（推迟门豁免臂〔minVs<0 不再推迟〕新增入场：4 赢 Σ+0.17 vs 11 亏 Σ−0.26 净负——本窗读数，攒批观察）。vs 无推迟臂基线 v137 仍 +0.46。

**T157 因子卖出过滤门（2026-11-17，famous HOLD 迁移+D 修）**：卖出环节新增「基于因子的卖出信号过滤模块」（对标买侧 T143 因子购买前检查门形态：纯代码零 Jev/零 DB/零网络，腿级 opt-in）。**案源 0x29921a53…7777**（bt-v140 flap 票复盘）：买入 14:11:11@fire 价、pp 破百 14:12:29、四笔卖出（14:12:50 P7@+105.6 / 14:15:18 P7@+190.8 / 14:15:50 P10 / 14:16:26 P10）清仓 +127%，14:30 峰值 +870.9%。用户质询「卖出前 3 分钟有 famous 买入」——链上取证（roster v9 对拍）：最后 famous 大买 14:12:08（0xef395d6a 0.1478）；famous 侧 14:11:55~14:15:45 七笔卖 ~0.85 BNB 撤退。四笔放行归因：①=recentFamousSellBnb 0.287≥0.2 释放（14:12:37 第三笔 famous 卖进 60s 窗触发，时间线与 debounce 3.5s+5tick 精确吻合）；②③④=sinceLast 190/222/258s>180 出窗（②距 180 线仅 10s）。页面金▲门槛 0.005 vs HOLD 大买线 0.1 口径差（14:14:16 的 0.0411/14:15:04 的 0.0248 图上▲机制不认）+14:11:17 的 0.0987 差 0.0013 不达线=三处视觉/贴线错位。**两裁定落地**：①famous HOLD 阻挡逻辑自 5 条卖腿条件串（bt-v115~v140 克隆链：P7 pp100/P11 回撤 8.1 档+8.1~27 档/P10 secSincePeak/P10 回撤-15 mid帽）**迁移至引擎级过滤门**——腿恢复干净条件+携带 `factorSellFilter` 字段；②**D 修**：famous 买卖并存时「买优先于卖」，释放线 0.2→**0.4**。**机制**：`core/factor-sell-filter.js` 纯函数单一真相源（normalizeFactorSellFilter 归一化+judgeFactorSellFilter 判定）；挂点=两引擎 `_evaluateSellPath`（evaluate 返回后、bypass/去抖分流前）+`_reconfirmAndSell`（fire 重评）双插桩——拦截=视同腿未触发（与原释放臂假=evaluate 不返回 bit 对齐：清 pending、放行后重新首真起算，等价性单测 D 段 240 帧对拍锁定）；包装 `_factorSellFilterEvaluate` 挂 AbstractTradingEngine（T121 单一真相源先例）+日志去重（同 token+腿持续拦截只打首条）；拦截=famousHold 规则：`pp≥100 ∧ sinceLastFamousBigBuySec≤180 ∧ recentFamousSellBnb<0.4`（放行四形状=原释放臂逐条取反；null 语义否定形状实现 bit 对齐——recentSell null 不构成释放保持拦截、pp 缺失 fail-open 放行）；阈值腿级可覆盖（minProfitPct/maxSinceBuySec/sellReleaseBnb，缺省 100/180/0.4）；止损/毕业卖/cheat 清仓/stallClose/手工卖不走策略腿评估天然不管辖（与原释放臂范围一致）；famous-entry-exit bypass 腿不带字段不受管辖（两机制互不代位）。校验三防线：loadStrategies throw（仅卖腿可配+形状值域）+validateLegs 400 同口径（normalizeFactorSellFilter 单点）+`scan-unknown-factor-conditions` 天然兼容（字段非条件串）。单测 `_test_factor_sell_filter.cjs` 126 断言（A 归一化全形状/B 判定树全分支/**C 事故现场反证：四卖出帧回放——卖出① 0.287∈[0.2,0.4) 差异带新线拦截= D 修靶心**/D 240 帧等价对拍（唯一差异=D 收紧带）/E 校验链/F 日志去重）。**腿迁移待下轮克隆应用**（bt-v140 已完成不回改）：5 条腿删 `(profitPercent < 100 OR sinceLastFamousBigBuySec IS NULL OR sinceLastFamousBigBuySec > 180 OR recentFamousSellBnb >= 0.2)` 释放臂整体+加 `factorSellFilter: true`；P10/P11 腿释放臂第一条 `profitPercent < 100` 的保护域语义由模块 minProfitPct=100 承载（bit 等价）。回测验证待跑。

**T157b 因子卖出过滤门全腿化二修（2026-11-17 同日，用户两裁定）**：①「所有的卖出信号都要经过这个新模块的过滤，所以不需要加 factorSellFilter true」——**腿字段退役**（携带即拒启，sellPercentage/groups 先例风格），改为实验级配置 `fourmemeWs.factorSellFilter`（flap/gang 配各自 ws 段；回测 wsSection 同键；缺段=关零行为；配置非法/arms 未知因子/语法错 throw 拒启——validateCondition 吃 AST 须先 parseCondition）；②「famous 的阻挡不是针对所有臂的，应该是要把该阻挡的触发条件放到卖出因子过滤模块中」——**管辖臂清单 arms 配置在模块内**：归一化空白后与触发腿 condition 精确匹配（`profitPercent  >  100` 与 `profitPercent > 100` 同键；阈值改写=显式失配放行），命中管辖臂才评估 famousHold（止损/毕业/pump-imbalance/bypass 深回撤/famous-entry-exit/时间止损等失配恒放行，famous-entry-exit 互不代位）。形状：`{enabled:true, famousHold:{minProfitPct:100, maxSinceBuySec:180, sellReleaseBnb:0.4, arms:[5 条干净条件]}}`。**信号页升级（拦截可观测性）**：连续拦截 per (token,腿) 只落首行 SELL blocked 信号行（`metadata.execution_status='blocked'`+`execution_reason`+`factorSellFilter` 判据段=管辖臂+三因子值+阈值；created_at=回测虚拟时钟同源；fire-and-forget 落库失败 warn 不阻塞卖评估）——前端蓝紫「🛡 已拦截」徽章（区别红色🚫拒绝）+famous HOLD 判据明细卡（浮盈/距 famous 大买/60s 卖出+放行条件句）+图表靛蓝虚线 `SELL 🛡` 标注（区别「SELL ✗」失败）；blocked 行恒显示不受「显示被拒绝」开关滤（非拒绝类）。单测重写 104 断言（A 配置全形状/B 管辖臂匹配含空白变体与五类失配腿/C 判定树/**D 事故反证四帧**/E 240 帧等价对拍/F 退役防线/G 引擎包装落行桩+日志去重+非管辖臂零落行/H 初始化 throw 面）；回归七件套全绿（signal_gate 139/sell_debounce/validate_legs 46/stall_close 38/sell_leg_scan 21/tick_build_skip 43/manual_trade_queue）。克隆应用样例=bt-v140 config 加段+5 条腿删释放臂（干净条件=arms 同款文本）。

**T158 FP5 尾声延伸活跃度门（2026-11-17，btv140 复审 BP-T013 1105 案，commit 5e433091）**：用户裁定原话「如果买入点位，是属于『代币曾经充分上涨了』（可以使用代币的上涨幅度/交易总额来标记），那么活跃度要求进行一下延伸，不仅仅是最近的30秒活跃度要求高，买入点位前2分钟，都要求高活跃度。主要是因为，代币到了尾声有些小波动，但是已经完全支撑不起上涨了，除非活跃度持续保持。这个策略比较复杂，我建议还是在因子过滤（层）搞」。案源 BP-T013 1105(二) `0x3fe6ec12…7777`（+0.001 打平）：ath +233.7%→距峰 −63.5% 尾声、总成交 47.3 BNB；尾 10s 流量 2.35 BNB/min（30s 活跃判过）但 win120 买入 0.2475 全部集中在最后 30s——前 90 秒零买入、win120 吞吐 0.42 BNB/min。**判据（FP4→FP5）**：前提双标记 athVsLaunchPct ≥+100% ∧ totalVolumeBnb ≥20 BNB（与 BP78 dump 豁免「交易了比较久」同线）；延伸活跃不足任一命中即拒 `act_tail_flat`：腿1 win120 整体吞吐 <1 BNB/min（CD 死寂线同源）∨ 腿2 前 90s 延伸段买入（win120BuyBnb−win30BuyBnb）<0.1 BNB；锚缺失不拦（宁不拦哲学）；灰度 enableTail。127 票扫描：命中 3 票（T013/T019 Echo/T096 币安共建，tpm 0.33~0.6）与充分上涨但持续活跃放行面 7 票（猴子币 7.9/CEPE 13.3/GCB 12.0 BNB/min、延伸买 ≥4.9B）分离带极宽，线 1↔2/0.1↔0.2 不翻动命中面；唯一正票=+0.001 打平票。182 全量重放：主案 pass=false reason=act_tail_flat trace 精确复刻；FP 整门拦截面恰=3 张其余 124 票零翻动。单测 75/0（J 段 9 用例）。

**T159 FP6 famous 高控+砸落观察臂 + 因子门门/值对 gates（2026-11-17，btv140 复审 BP-T007 小树案，commit fa28b911+8d67364f）**：案源 BP-T007 小树 `0x92598590…7777`（−0.042）：cheat 门四码齐发（A_strong:pump+D_famous_dominance famDom=100%+J+R）grade=cheat 被 activity_high 豁免翻 healthy 放行。用户裁定：「这样吧，这个场景（持有不多还没砸）先不阻挡购买，不过可以在因子过滤这个环节中，把这种情况标记一下（不阻挡过滤），留待之后再寻找方案。因子过滤这个环节其实也是形成了好多个门控，跟 Jev 购买前检查模块由各个锚组成门控一样，所以因子过滤的输出也整理一下形成门/值对这样的格式，在信号页面中也要展示各个门的值」。**先导扫描**：19 票「D 码∧activity 豁免」口袋净 +0.095——dom≥90∧chg30≤−20 形状 5 票止血 4（memes/小树/XXX/CEPE Σ−0.15）与误伤 1（鯨 +0.052，dom100/chg30−50/自卖比 0.97 与亏票全轴同形状）不可分，净 −0.099/窗；FP3 两法（流量口径）19 票全 fam_clear——famousDominancePct（cheatDerived 筹码口径=famous∪60s 跟单者在场筹码控制度，小树 100% vs 本人占买仅 9.6%）是「明显 famous 盘」的正确度量但 FP3 从未消费。**落法（FP5→FP6）**：①观察臂 `fam_dominance_fall`：dom≥90 ∧ chg30≤−20 → `observe` 标记不进 arms/reason/pass（留待攒分布找分化轴）；②gates 门/值对 16 门（PVP/act 六臂/CD 五臂/FP3 两法/FP5 尾声/FP6 观察）每门 {id,label,value,line,hit,observe}——evaluateFactorPreBuy 返回+service 整包透传+引擎 info 加 gates/observe 字段落 metadata.factorCheck；③signals 页 factorCheck 段渲染门/值对表（命中红🚫/观察黄👁，默认展开）+observe chip。**182 全量重放**：pass 面不变（FP5 3 张）+observe 5 票精确命中（小树/memes/CEPE/鯨/XXX）+gates 均值 16.0 门；BP-T007 gates 抽样 FP3 两法值直接可见（自卖比 0.845/占买 9.6%/占卖 9.7%——差线原因一目了然）。单测 FP 80/0（K 段 5）+service 41/0。**连带**（同日复审序）：勾年 BP-T004「年轻冲高回落族」扫描证明无机械分离轴（win30 净流/尾 5s 买/总额/holders 全反直觉），用户接受现状不立门——25 票族 Σ+0.274 含五大赢家（币安热搜/CZ/屁屁/TRUMP/鯨），同形状损耗为设计内。

**T160 FP7 尾声腿3 砸穿发行价不可抄底 + CD414 短窗持续密集砸盘臂（2026-11-17，btv140 复审 BP-T009 猴子币 0xd827bc26…7777 案，commit 6c6981ca）**：用户两裁定：①「不要接『已经交易了很久，盘子整体已经到了末尾』的情况，未起来/小波一次的票都可以，但是这种已经经历了大涨/丰富交易的票，不可抄底（我们抄底的点位，基本上是走向灭亡的点位）」——tail 门（T158 FP5）加腿3：ath≥+100%∧总额≥20B 前提下 **minVsLaunchPct≤3**（锚窗涨起后最低价砸穿/贴近发行价=灭亡确认）→ 拒 `act_tail_flat`（branch tail_broke_floor），**活跃持续不救**（猴子币 win120 131 笔/min/85 买家=砸盘流量自身制造的高活跃，FP5 腿1/2 结构性漏过）；127 票扫描 ath≥100∧vol≥20∧minVs≤5 面 4 票全负 Σ−0.045 零误伤，vsAth 深回撤轴（≤−50/−60）误伤 GCB +0.032（回落深但未砸穿=还有救）——「砸穿发行价」是「走向灭亡」的精确操作化，分离带命中面 max 0.3 vs 正票最近 5.9（GIGA），线取 3；②「这个票出现了捆绑密集砸盘，是非常明显的作弊了，出现这种现象的票，也要挡住」+澄清「异常是这十几秒综合体现的，所以这个感觉是一个持续稍微长时间段的密集砸盘」——**CD414 臂**：win30 独立卖钱包 ≥15 ∧ 卖出 ≥2 BNB ∧ 净流 ≤−1.5 BNB → 拒 `cd414_dense_dump`（案形=锚前 15s 54 笔卖出 3.73B/**47 个独立卖钱包** vs 买 0.44，含同组 5 钱包连续两块等衰减序列 0.0574→0.0556→0.0539…程序化分仓抛售+单块 5 笔 0.13~0.19 齐砸；单块轴 dumpBlock 误伤 CZ/DPRK 获利离场——持续段综合+净流腿是分离关键）；**observe fam_dominance_fall 命中票排除**（XXX/鯨=上轮 T159 famous 先观察裁定面，两轴正交各管各的）实拦 3 票全负 Σ−0.056 零新误伤。182 全量重放：拦截面 3→6（+猴子币/币安兄弟〔腿3〕+MEOW〔CD414〕）observe 5 票不变 XXX/鯨正确放行；gates 17 门（tail 值加 minVs+cd414 门）。单测 FP 89/0（L 段 9）+service 41/0。

**T161 famous 发行价上方域三键+famous-trim 两段减仓卖臂（2026-11-17，Qmini 0x7008466bef405bceb5fe3a23265710ea2a9e7777 案）**：**案源时间线**（bt-v140 flap 票）：07:50:00 创建（首笔买价 4.92e-9 **低开**于 flap 常量 5.546e-9 → T134 地板=首买价，全票 curVs 抬高 ~12.6pp）→ 07:50:31 我方 NL 臂买入 4 卡 @地板锚 +18.86%（fire 快照实证）→ 07:51:00 famous 0xd216cf8e 买 0.3456 BNB@+51.96% → 07:51:55 域内全部砸光 0.3576@+45.14%（55s 回合净清仓）→ 07:52~07:54 阴跌四段离场（P11 −6%/P10 −10.5%/P10 −14.2%/stallClose −19.5%）。**机制缺口双根因**（用户质询「为什么 sinceEntryFamousNearLaunchBuyBnb 没触发」）：①T133 旧域 (+10,+40] 对 +52% 零命中=**低开票拉升段 famous 进场结构性盲区**（地板锚抬高效应）——即使 0.6 BNB 也不触发 famous-entry-exit；②T136 金额门 0.5 > 0.3456。快照铁证：sinceLastFamousBigBuySec=61（FA 见到 famous 买）而 near_launch 键=0。**四裁定落地**：①判定域=**(+10,+60] 地板锚**（首版 80 收窄 60——用户裁定「保守一点防把好票提前卖了」：>+60 famous 进场=正常接力不计）；②旧腿 famous-entry-exit（0.5 全清门）**不动**（两套域并存各计各的，阶梯：≥0.2 卖 2 卡 → 域 (10,40] 内 ≥0.5 全清）；③腿 A 金额门 0.2；④「全部砸光」=域内卖 ≥ 域内买（净 ≤0，砸存量老底仓同计=净撤退语义）。**FA 新三键**（T113 latch 家族，`_noteFamousLaunchZoneFlow` 双段喂食挂 T137 写点①②同位）：`sinceEntryFamousLaunchZoneBuyBnb`（腿 A 门）/`...SellBnb`（观察）/`...NetBnb=Buy−Sell` 可负（≤0=腿 B）——锚/呈现口径同 T133（floorLaunch+curVs toFixed(2)），setBuyState 锚快照+补买轮重锚，未持仓 null fail-closed；buildFactorMap 最终 return 显式映射三处接线（positionFactors return+null 域+最终映射——**漏最终映射=newFA 重放 Buy=undefined 事故**，单测 L1 先抓）。**卖腿两条件（克隆链内联，bypass 立即路径）**：A=`sinceEntryFamousLaunchZoneBuyBnb >= 0.2` cards:2 maxExecutions:1（成交口径计数=result.success 分支，失败重试兼容；ladder 全腿 buyPhase:'first' 单仓轮语义下跨轮不复位无影响）；B=`...BuyBnb >= 0.2 AND ...NetBnb <= 0` cards:2 maxExecutions:1；卡账本 min(2,余卡) 钳制，A+B=4 卡全离场。单测 `_test_since_entry_factors.cjs` L 段 20 断言（区间口径含 60 闭界/收窄反证 65/80、名单外、砸老底仓净撤退、两域并存互不污染、latch/补买重锚/未持仓 null、**L5 事故现场端到端重放**（flap 低开票：famous 买 0.3456@+51.96 计入新域/旧域零命中盲区实锤/砸光 Net=−0.012）、条件串真值表、源码口径锁（域界 60 单点+累计器+FactorBuilder 白名单））；fa_factors 键集白名单 149→152 登三键。**本案期望行为**：07:51:00 腿 A 卖 2 卡@~+27%（入场价 +18.9% 计算）+07:51:55 腿 B 再卖 2 卡@~+22% → 全部离场均值 ≈−5~+10% vs 实际四段 −6/−10.5/−14.2/−19.5%。回测验证挂起（与 T157b 等最终一起测）。

**T162 launch 三键买入额过滤修正（2026-11-17，0x1dc9122695e298ad3cfd2445e127ca8358e47777 案引出，commit 8308899c FA 段+本条）**：用户质询「首买入就是 3 个钱包绑定，为何 launchFirstBlockWallets 等因子没有捕捉到」→ 诊断=捕捉到了但被 T150 站立抛压过滤剔掉；用户两裁定修正：①**措辞修正**「小额持仓这个措辞不太对，应该是小额买入。我的意思是，前期的小额买入，就不要计算在钱包里头」——立法本意是买入额尘线（holderDustBnb=0.015 BNB，BNB 域直接可比、显式 0=关=raw 人头；判据=出生窗累计买入 `_launchWalletBuys`，T151 同源累计口径分单不漏计），不是净持仓；②**净持仓口径整体否证**「改成净持仓之后，不太对，因为这时抛压是已经丢给别人了，已经砸了，盘子已经往坏了走，还是需要冷却的」——小队清仓=抛压已砸给接盘方、盘面已坏，恰是需要冷却的信号而非放行理由；**计数不随卖出回落（清仓照计）**，方向与 T150「抛压已释放不计」完全反转。T150 ②（wave 扩 2s 全部块）③（clu 选优钱包数）保留。**案源现场**（bt-v140 `0x1dc9…7777`）：首块 3 钱包捆绑（0.3451/0.1490/0.1291）5~19s 内全部翻袋出货（0x423608 t+5s 全清 +0.075/余两个尘埃残仓）→ fire t+20s 净持仓过滤 f0 崩 0（wave=2/clu=2=t+2s 块还在站的 0x522fbc/0x465444）→ G1 放行 −0.023（t+116s 流动性止损 40s 全清）；raw 口径 f0=3/clu=3 本会被拦——修正后此形状恢复拦截。**知情代价**：T150 原立法动机票 BINANCE（+0.159 组织开盘被拦最大误伤）修正后回到被拦（wS 类清仓钱包照计 wave 达线）——用户裁定方向知情接受（单测 V3 断言锁死该语义）。无可靠价票独立性提升：过滤在 BNB 域无价格换算，旧口径 _holderDustTokens 退化形状消失（V5）。**生效面**：FA 侧同名键语义升级自然传导（G1/G2 门串零改动）；bt-v137/138/140 均跑在旧口径上，下轮回测/生产重启起吃新口径；等额簇两键（launchEqualCluster*）维持不滤（金额指纹纯观察）。单测 launch_bundle 87/0（V 段六断言语义反转：V1b 清仓不回落=案源反证/V3 BINANCE 回挡/V5 无价格依赖/V6 不回落+P3 源码锁禁 `_walletNetTokens` 净持仓口径回流）；顺手补齐 W5 deploy DELAY_GATE v27 豁免臂漏更（`OR launchMinVsFloorPct < 0`，并行会话 v27 落地时测试未跟——存量失败非本案引入）。

**T157c 因子卖出过滤门管辖门简化（2026-11-17 同日三修，用户裁定）**：「这种卖出因子检查的形式不太对——famous 卖出阻挡直接就是 `profitPercent > 100` 即可：当前收益大于 100 就要被 famous 卖出门管住，**所有的卖出臂都要过这个条件**，任何一个卖出臂如果收益大于 100 就要过 famous 判断，不管收益率这个因子在不在卖出臂中；配置信息直接放到卖出因子过滤模块中，不要再另外放置」。**落地**：①T157b 的 `arms` 条件文本清单匹配整链退役（携带即报错防旧配置静默失效）——配置漂移失配风险随之消灭；②管辖判定=`minProfitPct(100)` 本身：judge 两参化（只吃因子表，不看触发腿条件形状），pp≥100 的任何卖信号（含 bypass 保命腿）统一进 famousHold 评估，pp<100（止损/低盈亏减仓）恒放行；③配置最简化：`{"enabled":true}` 即开（famousHold 整体省略=全默认 100/180/0.4，三键可选覆盖）。**知情面**：bypass 腿（peak-protect 深回撤/famous-entry-exit）同受管=「famous 还在入场就不急着卖」HOLD 语义一致适用；famous-entry-exit 触发域=near_launch (10,40]（价格贴发行价）与 pp≥100（已翻倍）天然近似互斥，冲突面极小。单测重写 92 断言（B 段管辖语义翻转=全臂 pp≥100 同拦/pp<100 恒放行含止损域；G7/G8 引擎包装层全臂管辖落痕断言；H5 arms 携带 throw；A8 退役防线；D/E 事故反证与 240 帧对拍保持——四帧判定与 T157b 同判，管辖门边界 100 处 `>=` vs 原外层 `>` 无行为差〔原外层 `>100` 不触发腿〕）；回归五件套全绿（signal_gate 139/sell_debounce/validate_legs 46/sell_leg_scan 21/since_entry 90）。克隆配置样例收敛为 `"factorSellFilter":{"enabled":true}`。

**T163 famous 进场卖臂 2s 延迟（2026-11-17 改号自 T162——与并行会话买侧 T162 launch 三键过滤修正撞号，0xa32a8fd19df56f8d8f33e49c2d9153a5272477 案——⚠用户 URL 手敲尾段多一位（…27247777），DB 兜底 like 前缀命中）**：用户课题「sinceEntryFamousNearLaunchBuyBnb >= 0.5 这个卖出臂延迟 2 秒，砸盘 famous 的跟单，看一下延迟多久最好」。**触发面统计**（近 10 天 20 个 bt 实验 SELL 信号 BuyBnb≥0.5）：仅 2 票 3 次——票1 a32a（famous 0xbf004bff=FOM 钱包 08:06:13 买 0.4905+08:06:45 买 0.0736 小笔过线→立即卖 pp+7.9%；触发后跟单潮 +1s+12.1%/+2s+22.8%/+3s+33.0%/+5~8s 峰值+35.2%/+30s 仍+30%）、票2 8921（08:40:41 触发 pp+10.8%；潮头极短 +1s+7.0%/**+3s −0.3%**/+15~17s 二波+17.5~18.9%/**+51s 起崩 −12→−33%**）。**结论 2s=两票皆正的安全点**（+3s 票2 转负；15s+ 高方差不该赌二波）——用户直觉与数据吻合。**实现=T109 腿级 sellDebounce**（bypass:false+`{minTicks:0,debounceMs:2000}`，fire 重评 BuyBnb 单调 latch 恒真必卖）；**因子表达式路线被本案否决**：过线笔常为小笔（0.0736<0.1 大买线不刷 sinceLastFamousBigBuySec）→ `AND sinceLastFamousBigBuySec >= 2` 的延迟锚在大买上早已超时=零延迟失效。**适用面**：famous-entry-exit（≥0.5 全清）+T161 腿 A（≥0.2 卖 2 卡）同改；**T161 腿 B（Net≤0 砸光）刻意不加**——famous 已在砸=跌势等 2s 逆势（Qmini 案砸光后阴跌实证），保持 bypass 立即。克隆腿 JSON 形态见 memory t161/t157；零代码改动（T109 机制现成，sell_debounce_mechanisms 单测既有覆盖）。

**T163b 库部署（2026-11-17 同日，改号同上）**：①`famous-entry-exit` **v3**（id 5837710e）：腿改 `bypassDebounce:false`+`sellDebounce:{minTicks:0,debounceMs:2000}`（2s 延迟），金额门/区间/description 全文留档；②新条目 `famous-trim-exit` **v1**（id 49cb5681，sell）：腿 A（`sinceEntryFamousLaunchZoneBuyBnb >= 0.2` cards:2 maxExecutions:1 bypass:false+2s 延迟）+腿 B（`...BuyBnb >= 0.2 AND ...NetBnb <= 0` cards:2 maxExecutions:1 bypass 立即）。部署前 validateLegs+loadStrategies 双预检、部署后合并核验全绿。下轮克隆引用：`famous-entry-exit` v3 + `famous-trim-exit` v1（copy-in 快照）。

**T164 FP8 慢拉卸货臂 + famous 收割完残局臂（2026-11-17，btv140 批1 二部 T024/T025 案，commit 5db98695）**：两裁定：①T024 币安一直都在 `0x7e99d2d9…7777`（−0.020，ath +121.8% 仅 10.4 BNB 量）——「024 需要挡，它属于涨幅跟量不匹配的票，作弊方自己慢速拉盘然后卸货，你可以看一下它的交易，其实是不正常的，这个可以增加一个独立的因子门」：**182 分段取证**=102min 窗 0~40min 直线缓推（pumpStable 59 点 R²=0.951 斜率 2.48%/min 边拉几乎零卖）→45~50min 单段卸货 1.62B（−30%）→50~90min 段段纯卖阴跌砸穿（minVs 4.3）→95~100min 完全死寂→买点=3 户 0.53B 死盘反弹（win120 仅此 3 户）；**slow_pump_unload 臂**：pumpStablePoints≥30 ∧ R²≥0.95 ∧ secSinceAth≥600s ∧ win120 吞吐<1B/min → 拒；127 票 2 票全负零误伤（T024+T096 币安共建——后者 FP5 腿1 已拦同族独立覆盖）；vol 10~20「大火过但量不丰富」带整体 Σ+0.495 赢家带（不对劲/CZ/屁屁/Cashless）——vol 20 线不放松的实证。②T025 memes `0x2bef2b61…7777`（−0.051）——「比较典型的 famous 收割完的形态，famous 离场（或者基本离场）并且已经大涨过，这种肯定不能碰，看看怎么控吧」：**fam_harvested_final 臂**：athVsLaunchPct≥+100 ∧ famousTraces 自卖比≥0.9 ∧ 占买≥10% ∧ chg30≤−20 → 拒；127 票 3 票=memes/CEPE 止血 Σ−0.077+鯨 +0.052 同形状知情误害（自卖比 0.969/chg30 −50 与 memes 1.047/−28 全轴重叠不可分，鯨同时是 FP6 observe 面）；自卖比轴从 FP6 observe（dom 轴）5 票精确切出收割完成度最高 3 张（小树 0.845/XXX 0.768 留观察）；M2 线 chg30≤−20 腿排除悲伤蛙（dom 31.8 低）。FP7→FP8；gates 19 门（fam_harvest_final 避 FP3 fam_harvest id 撞）；单测 FP 100/0（M 段 11）；**182 全量重放拦截面 6→10 张**（T024/T025/CEPE/鯨 新增精确兑现，observe 5 票保持——memes/CEPE/鯨 拦截+观察双留痕）。

**T165 T113 确认窗腿级减弱 2000/2 + 组装层透传缺口修复（2026-11-17，bt-v140 05d2/bea7 双案）**：案源=用户质询 05d2 `0x05d26fca…7777`「买入后只买不卖价格持续拉升，作弊形态检测全清为何没触发」。**诊断**（tick 级重放，与信号快照 bit 对拍）：T113 曾 fire——+30.000s 双条件唯一同时满足 tick（ratio=95.32/hold 恰 30s，前 13s 量门已过但时间门未到）→ 3.5s+5tick 确认窗内 +30~39s 零 tick 证据不足转等待 → +39s 首笔卖出 0.0901 把 ratio 打回 80.4 翻假 clear；此后累计分母被 17 笔共 1.32B 卖出永久稀释（回 90 需 25+B 纯买），峰值仅 73.9。**05d2 本非目标形态**（入场后买 4.5/卖 1.3=29% 换手拉升，非零抛压买单墙；实际 P7/P1 卖 +56.6% 优于早出 +32%）。**bea7 `0xbea734d9…7777`=真目标形态实证**：入场后 39 笔纯买 0.39B 零卖出（ratio 恒 100）→ +63s 单块 5 笔砸 0.45B（100→−14）→ 现行窗 fire 于 +32s 但 5-tick 凑不齐、+63s 已翻假，-7.9% 漏卖；2000/2 在 +54s（砸前最后纯买 tick）+9.6% 成交救回 +0.035。**127 票档位矩阵**（阈值 {90,80}×窗 {3500/5,2000/2,1500/1,1000/1,bypass}，确认窗状态机逐 tick 重放）：现行窗与 80 线全零成交（瓶颈=确认窗非阈值）；**2000/2 唯一正收益档 +0.027**（bea7 救回−54b8 小伤）；1500/1 起转差、80+bypass 最差 −0.086（放进换手拉升票早卖砍利润：a295 +17.3 vs 实际 +43.4 等 3 张全负）。**两裁定落地**：①阈值 90 不动（「只买不卖」纯度 95% 语义保持）；②全腿 bypass=false 裁定不动，T113 腿级 `sellDebounce:{minTicks:2,debounceMs:2000}`（T109 腿级覆盖机制）。库部署 `pump-imbalance-exit` **v2**（id 49862cfe，validateLegs+loadStrategies 双预检+读回核验 ✓）。**T165b 透传缺口事故（部署时发现）**：两引擎「实验 config 腿→strategyArray」组装白名单（FourMemeWss 卖腿段/BacktestEngine）**漏透传 sellDebounce**——T109 立法（2026-11-03）至发现日腿级覆盖在实验路径从未生效（单测只锁 StrategyEngine 装载层=漏网，v15 GMGN 透传事故同款形状），**T163b 库部署的 famous-entry-exit v3/famous-trim-exit v1 腿 A 的 2s 延迟此前全是死配置**（实验路径走引擎级 3500/5）。修复=两处组装段加 `sellDebounce: s.sellDebounce,` 原样透传（归一化仍在 loadStrategies 单点）+单测源码锁 `testEngineAssemblySellDebounceSourceLock`（88 断言全绿，防白名单重组再丢）；生效面=下轮克隆/生产重启起 2s 延迟与 2000/2 才真生效。诊断/矩阵脚本 `scripts/tmp-diag-05d2-*.cjs`/`tmp-diag-t113-*.cjs` 留档。

**T166/FP9 famous 系突发波臂（2026-11-17，btv140 复审 BP-T048 TYB `0x21bf04d3…7777` 案）**：用户信号页点名裁定「burst 是纯 famous 带起来的，这种 burst 得阻挡住」。**案形取证**（182 波级重放）：499s 完全静默 → 12:33:28 同块 3 笔完全等额 0.2640B（其一=famous roster `0x20ff…e756`，另两笔 `0x53f0`/`0x0e8c`=同块同额镜像跟单/分仓）+1 笔 0.099 GMGN 路由单，1-2s 拉起 +30% 锚点即落波内；cheat 门 A_strong（equal_amount_split+slow_grind_pump+burst_spike_concentration）originalGrade=**cheat**，被 **activity_high 豁免**翻 healthy 放行（撑起 act=high 的流量正是 famous 系这 0.891B 自己）→ P1 买入止损 −0.036，前向 15min −23.4%。全窗 famous∪跟单在场筹码控制 **97.6%**、跟单者占正净持 82.8%、famous∪跟单占全窗买 83.9%——但既有 famous 臂全失明：FP3 famousTraces 分子只计本人不含跟单（占买 14.7%）、FP6 observe 要 chg30≤−20（拉升起点还没砸）、FP8b 要 ath≥100+收割完；cheat 门 famous 载体已随 CD416 退役（载体=BP③/FP/卖侧）。**立法**：`buyDerived.famBurstWave` 波内构成直供（波=最后 ≥30s 静默段出口起行间 gap<5s 连续活跃簇——CD407 burst 流量簇同源口径；famous 系=roster 本人 ∪ 同块同额 toFixed(4) ≥2 且簇内含 ≥1 famous 的镜像簇成员；famousFirstInWave=roster 钱包全窗首买落在波内=发动者非早就在场者；无 ≥30s 段/roster 缺失整体 null）+ FP9 臂四腿：贴锚 ∧ 波买 ≥0.3B（CD401/CD402 波量级线同源）∧ famous 系占波买 **≥80%** ∧ 首进波内 → 拒 `fam_burst_wave`（与 FP6 observe dom 轴 post-dump 正交：本臂管 pre-dump 的进场波）。**影响面**（127 票全量扫描+FP9 全量重放对拍）：精确命中主案 1 票零误伤——次高 Cashless 60.2%（波内一半散单参与 +0.064）与赛博乞讨 56%（波不贴锚=历史遗迹）正确放行，share≥30% 波语境全窗仅 3 票分离带 28.7pp；vs FP5 基线其余 7 张翻动均为 FP5/FP7/FP8 既有臂命中面（版本差非 FP9 增量）。FP8→FP9；gates 20 门（fam_burst_wave 门值四元组：静默/波买/famous 系占比/首进）；单测 FP 108/0（N 段 8）+lib A12 段 8 断言（波定位/构成/发动者/早进场反例/无段 null/roster 缺失 null/波尾截断/镜像簇尘门 0.001）。诊断/对拍脚本 `scripts/buy-point/tmp-btv140-t048-burst.mjs`/`tmp-btv140-famburst-scan.mjs`/`tmp-btv140-fp9-parity.mjs` 留档（famburst-scan/fp9-parity 案例价值留 git，余 tmp 用后即删）。

**T167/FP10 famous 低价全清冷却臂（2026-11-17，btv140 复审 BP-T055 Muuchan `0x20574150…7777`/BP-T056 MUCHAN `0x6ac55462…7777` 两信号页案）**：用户信号页点名裁定原话「famous 低价全清之后，立马接盘，不是个好策略。famous 低点位卖出，后续一般来讲就跟着砸盘。至少冷却一段时间再说」。**案形取证**（182 famousTraces 重放，`tmp-t167-fam-lowexit-forensics.mjs`）：两张**同名票前后脚**（MUCHAN 14:42:05 创建/Muuchan 14:43:39 跟发，买入相隔 48s 全链门放行）——T055=famous `0xfb4e…3953` t+93s 买 0.2878B（+39.4% 入场）→ t+115s 砸 0.2642B（**卖在 +21.2%**，hold 22s，残仓 0.0236）→ **17s 后**我们接盘 → 15min −22.3% 止损 −0.042；T056=famous `0xb4e1e5` t+236s 买 0.2815B（+16.2%）→ t+266s 全清 0.2802B（**卖在 +21%**，hold 30s，残仓 0.0012）→ **8s 后**接盘 → 5min −16.8%（早卖逃脱 +0.006）。既有 famous 臂全失明：FP3 二法占卖 ≥20 不达（8%/14.3%）+一法要自卖比 <0.7（已清完反而不拦）；FP8b 要 ath≥100+chg30≤−20（ath 62/39、chg30 −10 双出线）；FP9 要 burst 波语境（非静默后波形状）。**立法**：`famousTraces` 群体退出四键新直供（`lastSellDt`/`lastSellPriceBnb`/`lastSellVsLaunchPct`——T134 地板锚与 currentVsLaunchPct 同分母/`lastSellToAnchorSec`；**可靠价行口径**：outlier/零价/dt 缺失跳过不冒充退出价，全 null fail-closed）+ FP10 五腿：像样参与（群体买 **≥0.2B 绝对额，刻意不用占比门**——T055 占买仅 6.7% 出线，0.2 级=PVP 大户参与族同线）∧ 全清（自卖比 ≥0.9 FP8b 同线 ∧ 在场残仓 ≤0.05B BP70 尘埃残仓线）∧ 卖在低价域（末笔卖价较地板发行价 **≤+40%**=near_launch 上界，T161 域/位置门 40 同线）∧ 冷却未满（末笔 famous 卖距锚 **≤120s**=「立马接盘」；窗外=冷却完成照常评估）→ 拒 `fam_low_exit_cooldown`。**影响面**（127 票边际扫描，对照现行 FP 门放行面 27 famous 票 + FP10 全量对拍）：翻动恰 4 票净 −0.047——T055 −0.042/T107 漏洞獵人 −0.020 止血 Σ−0.062 + T029 赛博乞讨 +0.009/T056 +0.006 两张小正票误伤（T056=用户点名票本身，fwd15m −16.8% 印证「跟着砸盘」）；命中票 gap 全 ≤25s、60/120/300 窗等效取 120；分离带干净——왹냥 0.097B（参与不足）/Xilo 0.812/小微 0.832/食蟹猴 0.814（自卖比未全清）/悲伤蛙 0.0534 残仓+150s（双出线）全部正确放行，exit≤40 门外正票（屁屁 +0.096 残仓 0.22 在场持有/GCB +0.032/二郎 +0.010）零触碰。FP9→FP10；gates 21 门（fam_low_exit 门值四元组：末卖/距锚/买额/残仓）；单测 FP 118/0（O 段 10）+lib 539（A9 群体退出四键手算+outlier 末卖不冒充+全 outlier null）+service 41 全绿；对拍脚本 `tmp-t167-fp10-parity.mjs` 留档（基线=/tmp/t167-pass2.json 现行 FP 放行面快照）。**生产生效**随 factorCheck.enabled 灰度（与 FP5~FP9 同门，182 已同步 3090b08b）。

**T168 pump-imbalance-exit 买入额度门（2026-11-17，bt-v140 `0xfa99d9b5…7777` 案，库 v3）**：用户信号页点名裁定原话「realHoldDuration >= 30 AND sinceEntryNetBuyRatio >= 90 这个卖出臂，至少买入额度要有一定限制，不要一点小额度买就下车了」。**案形取证**：fa99 14:48:20 入场（0.2B/4 卡）→ 39s 内他人买 11 笔共 **0.399B**（一笔 0.197+其余 0.01~0.05 尘埃单）**零卖** → 净买比 100 触发全清 +14.59%；**卖后 10min maxUp +214.6%/窗末 +119.2%**——真 pump 延迟到来（后 10min 他人买 12.08B），触发时刻的「单边买」只是没人卖不是有强买盘。**全触发面扫描**（bt-v109/110/111/115/131~134/136~138/140 十一实验去重，`tmp-t113-buylim-scan.cjs` 182 跑）：本臂现行代触发仅 **5 次**——0.236B（bt-v110 cdf0，后 10min 死盘，持有到窗末仅差 1pp=非避险）/0.399B（fa99 +214.6%）/0.895B（54b8 后 +22.9%）/1.183B（b2b3 后 +60.3%）/1.348B（9c01 后 +47.1%）——**4/5 卖在半山腰、0/5 躲过实际下跌**；T113 立法动机（v70 时代 30s 单边买 4/6 崩 −7%~−37%）的保护对象已被买侧门链（T143 因子门+cheat+BP）结构性前置拦截，触发面变质为健康票首波拉升。**立法**：condition 追加 `AND sinceEntryBuyBnb >= 1`（FA T113 原料观察键升条件串；入场锚以来他人链上买累计，不含本仓虚拟成交——fa99 实证 0.399=链上逐笔和；未持仓 null fail-closed 与 ratio 同向）。**定线四档裁定取 1.0**（0.5=famous 像样进场线拦两票/1.0 再拦 54b8/1.5 本样本 5/5 全拦=事实停用/直接停用）：拦 0.399/0.236/0.895 三次，1.183/1.348 巨量单边形状保留逃生门。**部署**：strategy_library `pump-imbalance-exit` v2→v3（`tmp-deploy-t113-v3.cjs`，validateLegs+loadStrategies 双预检 AST 三比较叶断言）；存量实验 copy-in 不受影响，下轮克隆生效；纯库改动零代码零单测（FA 键既有）。**余留**：1.183/1.348 两票巨量形状仍卖早（b2b3 +60.3%/9c01 +47.1%）攒批待裁——若再现同形状考虑 1.5 线或臂整体存废复审；触发面极小（11 实验 5 次）本身即「臂接近无用工」信号。

**T169 launchBigBuyBnb 大户线 0.2→0.19（2026-11-17，bt-v140 信号页 `0x6fc24f5c…7777` 案引出）**：用户质询「launchBigBuyBnb 是怎么算的？里头卡的阈值是 0.2 吗？建议换成 0.19」。**口径确认**：T151 FA 键=出生窗（首 tick+90s，launchBundleWinMs）内**每笔买入**按钱包（sender||trader）累计进 `_launchWalletBuys`（累计口径分单 0.15+0.15 不漏；窗关停写冻结），因子值=累计买入 **≥大户线** 的钱包全部累计之和（原硬编码 0.2，`FourMemeFactorAggregator._launchBundleFactors`）；消费点=ladder G2 推迟门 `(launchBigBuyBnb < 1 OR sinceFirstTradeSec > 60 OR launchMinVsFloorPct < 0)`——门串不变，线在 FA 计算内部。**案源现场**（182 出生窗逐钱包重放）：`0x6fc2…7777` 出生窗 11 笔买，`0x98f58c5a…` 累计 **0.1973 BNB** 恰卡 0.2 线下漏计 → launchBigBuyBnb=0.8614 < 1 推迟臂放行；0.19 口径=1.0587 ≥ 1 该票进推迟域（该票 15min 末 −19.0%，8s 峰值仅 +9.7%）。**立法**：大户线 0.2→**0.19**（0.19~0.2 视同 0.2 级——BP19 大户参与「≥0.19 视同」/T143「0.2994 视同 0.3」同惯例，贴线单 0.19x 按大户计）；生效面=G2 推迟门（合计跨 1 线的票由放行转推迟）+信号页因子值微升，G1 首两波门/clu 计数不受影响（尘线 holderDustBnb 0.015 独立）。**生效语义**：FA 侧计算改，回测/生产下轮重启起吃新口径（bt-v137/138/140 均跑在 0.2 上）；strategy_library 零改动（门串不含该线，无需重部署）。单测 launch_bundle 88/0（W1c 新增：0.1973 计入/0.1899 门外边界断言）；FA 键集白名单断言失败为 CD418/CD419 并行会话余留（HEAD 干净态同败，与本案无关）。

**T170 almost_launch 域断流延长（2026-11-17，bt-v140 信号页 Cashless `0xfd571fd6…7777` 案）**：用户裁定原话「如果价格都跌到 almost launch 这个范围，断流时间就延长到 1 分钟吧，没啥等待成本，但是有可能可以救回来大票」。**案形取证**：flap 票 Cashless，11:30:04 买入（P1·首买 0.2B/4 卡）→ 末足额笔 11:30:13（卖 0.281B）后断流 → **11:30:54（41s）触发 `流动性止损-无成交超时(40s,≥0.01BNB)` 全清 −10.76%**；检测时点 curVs≈0%（T134 地板锚下已贴地板）——**5 秒后 11:30:59 即来 4×0.11B 足额买盘重开流量**（足额水位本会重置），**66s 后 11:32:00 价格到卖出价 ~2.4 倍（+140%）**：断流边界恰好砍在大票恢复前夜。**立法**：stallClose 断流阈值在「检测时点 `currentVsLaunchPct` ≤ +10（含破发，BP43/BP50 almost_launch 域同线）」时放宽到 **60s**（`stallClose.almostLaunchStallMs` 缺省 60000，恒 `max(stallMs,·)` 只延长不缩短；显式 0/负=关延长臂；stallClose 段整体未配=机制照旧全关）；curVs null（未见可靠价/未知平台）不延长=原阈值照卖（fail-closed 缺证据不给恢复期权）。**实现**：纯函数单一真相源 `core/stall-close-almost-launch.js`（T157 factor-sell-filter 同款形态：配置归一化+域判定+延长判定），两引擎同判——实时 `_scanStallClose` 越基础阈值后 build 因子判域（域内 ≤60s continue，1s 墙钟自然在 >60s 首 pass 卖出）；回测侧延长判定吃基础检测点因子（断流期 state 冻结价格键与延长点无差），**域内票延长窗耗尽真卖时检测点重锚 `lastTickAt+almostLaunchStallMs`**（=实时墙钟 fire 时刻的回放等价，时间键 parity），**域外/缺证据票哪怕晚检（全市场静默后首检落 >60s）也保持 T104 基础检测点 asOf=lastTickAt+stallMs 不被延长臂污染**（parity 红线，单测锁死）；stallMs 本身 ≥60s 的配置延长臂自动 no-op。**单测** `_test_stall_close.cjs` E 段 70/0（纯函数七形状/实时域内外与缺证据/臂关零变化/**fd57 事故现场反证**=延长窗内足额买盘到达水位重置全程零卖出/回测 asOf 双锚断言）。**182 单票回放兑现**（backtest-token-case，基座 bt-v140）：同票 11:30:07 买入后**断流止损信号行消失**，P7 卖在 11:31:49 pp=+122.9%+P1/P11 11:32:38 收尾，净 **+0.1424（+71%）vs 基底 −0.0215（−10.76%）**，单票 Δ≈+0.164。**生效语义**：引擎级机制零库改动，存量实验 config 不变自动吃缺省 60s（显式 `almostLaunchStallMs:0` 可退回）；回测/生产下轮重启起生效（bt-v140 本体仍跑在旧口径上）。**余留**：延长只多等 20s，破发域断流票的延迟离场代价面（阴跌票 60s 才走）待下轮窗口实验观察；`_test_stop_loss_rules` 存量失败为并行会话 signalGate harness 缺 strategyEngine（HEAD 干净态同败，与本案无关）。〔**2026-11-18 T170b 两档化**：60s→90s+破发档 180s（FA 新键 currentVsFloorPct 去 T134 滚动最低）+信号名修实际生效阈值，见 T170b 案；本文 60s 为当时口径。〕

**T171/FP11 famous 极早快闪双支臂（2026-11-17，bt-v141 `3916fb15` 复审用户点名两票）**：用户裁定原话「famous 非常早期就上车了，感觉基本无救」「直接立法直接拦吧，当然也看看有没有误伤」+二修收紧「这次先控极早入场这种情况吧，就是前几个顺位，或者前几秒入场」。**案形取证**（182 famousTraces 重放）：거침없이 `0x288b3aad…7777`（−0.0553 全窗最差）=famous `0xe1e3…9407`（天仔案点名址，11-02 当天又一例）t+4s/**全盘第 2 笔买** 0.23B（+8.7%）→ t+23s 卖清 0.248B（**19 秒快闪**）+ `0xef39…` t+55s 进 t+130s 清光，峰值 +33% 落在 **+12s**（峰=famous 自己打的）、53h 尾态 −18%；SI（Superhuman intelligence）`0x13ccc4b9…7777`（−0.0508 最差 3）=famous `0xa83b…73`（roster 双主力）t+7s/**全盘第 2 笔买** 0.749B（+25.9%，开盘 7 秒单笔打到 +26）→ 36s 内卖 75%（0.564B）**残仓 0.185B 挂剑**，峰 +50%@+48s 买完即峰、尾态 −18%；SI 买点=+63s（famous 末卖后 20s 立马接盘），**cheat 原判 cheat 被 activity_high 豁免翻 healthy 放行**（CD379 豁免面又一例）。**既有 famous 臂全失明**：FP10 全清双线（卖比 0.9/残仓 0.05B）SI 双出线+거침없이 距末卖 193032s 冷却窗外（开盘快闪的死是永久的，120s 冷却不够）；FP8b 要 ath≥100（两案 69/48）；FP3 一法占卖 ≥20 不达。**立法**（FP 因子门新臂，FP10→FP11）：前提三腿=**极早入场**（二修定形：群体首买距出生 ≤10s **∨** 全盘 BUY 顺位 ≤5，两轴 ∨——「前几个顺位或者前几秒」；止血面首@4~9s/顺位 2~8，SI 0xe18f 同名票 67s/位 54 出前提按裁定放行）∧ 群买 ≥0.2B（FP10 同线绝对额）∧ 证据在场，双支——**A 支 `fam_early_flip_partial`**（砸到一半+大额残仓挂剑：自卖比 ≥0.7 ∧ 残仓比 presenceNet/groupBuy ≥0.15；famous 卖了大头但剩 ≥15% 残仓，任何反弹都是它的出货位）；**B 支 `fam_early_flip_exit`**（清仓走人连底仓不留：在场净 ≤0.01B ∧ 自卖比 ≥1.0；卖光还多卖了利润=纯粹过路收割，票对它已无价值）。**分离轴发现**：残仓有无=「票还活着」的信号——famous 留底仓=还有参与利益（放行面 5 张 famous 正票残仓比 0.030~0.076 全 <0.15 且残仓 0.015~1.07 全 >0.01，自然出线：悲伤蛙 +0.007/GIGA +0.031/情书 +0.087/不对劲 +0.276/我画地为牢 +0.321 在场持有 1.07 卖比 0.557=仍在场非快闪）。**btv141 54 成交票全量对拍**（famous 极早参与票 10 张，tmp-t171-famearly-scan.mjs 182 跑）：双支拦 **5 张全负 Σ−0.160 零正票误伤**——A 支 {SI 0x13cc −0.0508（set 被 cheat/unhealthy 过滤剔除外置本地重放验证：7s/位 2 极早前提内）/Xilo −0.0273（8s/位 8）/食蟹猴 −0.0255（9s/位 6）}，B 支 {거침없이 −0.0553（4s/位 2）/富个鸟 −0.0014（6s/位 5）}；分离带：A 支残仓比拦面 0.186~0.247 vs 放行 0.030~0.076（线 0.15）、B 支卖比拦面 1.111~1.344 vs 放行最高 0.964（线 1.0）+残仓 gap 0 vs 0.015（线 0.01，情书贴线敏感度锚）；极早轴 ∨ 语义=慢速开盘票（前 10s 无几笔交易）由顺位轴兜住、单轴在场即评（dt 缺失顺位在场照判）。**知情代价**（用户「看看有没有误伤」披露）：ladder 面不对劲早窗 13 点（fwd5max +298%，首@2s 清光）中 B 支——事前视角与 거침없이 同形状不可分，且该批点在现行门链无成交（实际成交锚 famous 买 1.94B 残仓 0.148 不中臂）；富个鸟 2 点（fwd5max +21%）同族。**函数级对拍**（tmp-t171-fp11-parity.mjs 182 跑真 FP11 代码 × 499 点）：trades 命中 4 张全负 Σ−0.1095 零误伤+SI 0x13cc 外置=与扫描一致（거침없이/富个鸟 reason=act_low 认领但 arms 留痕双码，拒向不变）；ladder 29 点分布一致。**实现**：snapshot famousTraces 新直供 `groupFirstBuyDt`（wallets 首买最早时刻）+`groupFirstBuyRank`（全盘 BUY 行序中首个 roster 买笔序号；无命中 null fail-closed 宁漏——BP61 铁律判据粒度直供）；FP 臂序挂 FP10 后（低价域+距锚 ≤120s 子集形状 FP10 码更具体先认领）；gates 新增 `fam_early_flip` 门（值=首买/顺位/买额/卖比/残仓比，信号页 T159 门值对自动展示）；版本 FP10→FP11。单测 factor_prebuy 131/0（P 段 13 断言：两案复刻/五放行形状/极早双轴边界/三数值边界/键缺席/gates）+lib 542+check_service 41（版本断言跟 bump）。**生效语义**：FP 门挂 signalGate 门链最前（T143 灰度 factorCheck.enabled），bt-v141 实验已开该开关——下轮窗口回测起生效；生产灰度随 FP 族。**余留**：极早前提外 famous 快闪票（SI 0xe18f 型 67s/位 54，−0.0208）按「这次先控极早」裁定放行攒分布；B 支残仓 0.01 线情书 0.015 贴线（单票敏感度）；不对劲早窗 13 点 fwd5max +298% 机会成本=「同形状事前不可分」知情接受面；`_test_stop_loss_rules`/launch_bundle FA 键集白名单存量失败为并行会话余留（HEAD 干净态同败，与本案无关）。

**T167b/FP10 famous 破发豁免（2026-11-17，bt-v143 `e5941591` 信号页 28ad `0x28ad2c7d08d83a85467bd4afcfd673dfce564444` 案=BP70 restart 判例票本体）**：用户信号页点名「这个 famous 留仓不多，但是也有 1/4 了，不算全清。看下如何救回来」→ 对拍澄清「1/4」实为 FP10 门值「末卖@+25.3%」（末笔卖价格位置）误读，famous 实际全清（`0xb4e1e5` 低买高卖全清 0.121B@+7%、`0xfb4e…3953` 割肉卖 94% 留 0.0152B——自卖比 0.994/残仓比 4.3%，两钱包=T055/T056 立法案同款惯犯）；但**救回诉求成立**：该票锚后 60s +169%/5min +676%/max +1054%（07:20:19）——FP10 拦掉一张 10 倍重启票（bt-v96 时代为 +0.3045 restart 立法票，BP70 判例本体）。**用户裁定豁免轴**（三轮）：「与其使用 1/4 豁免，我觉得可以使用 famous 买入后破发豁免，破发意味着这个 famous 带来的流量已经基本清场了，之后这一波起来，基本是不受影响」+口径确认（破发锚二选一问询）「这个破发了吧？15:15:42 比买入价格低」→ **破发锚=盘面跌破 famous 买入价（成本线）**。**轴选型对拍**（182 `tmp-t167b-fp10-breach-parity.mjs`，127 票面 FP10 四命中票+28ad）：「末卖价低于成本」（用户读数口径）分不开——T055 sellBreach 13.1% ≈ 28ad 11.5%；**有效轴=群体首买后盘面最低较 famous 加权成本深破**：28ad **28.8%** vs 四命中票全 ≤14.3%（T029 14.3/T055 13.1/T056 12.4/T107 4.4——T107 末卖价高于成本=盈利清仓 breach 4.4），分离带 14.5pp。**立法**：famousTraces 新直供两键 `groupEntryAvgBnb`（famous 可靠价买行 BNB 加权平均入场价）/`postEntryMinBnb`（群体首买 dt 之后盘面可靠价最低——**时序限定首买前低价不算**，低位进场票不构成「流量清场」证据；两键任一 null fail-closed 不豁免宁拦不冒充）+ FP10 五腿命中后加豁免检查：破深 `(1−postEntryMin/groupEntryAvg)×100 ≥ FAM_LOW_EXIT_BREACH_EXEMPT_PCT(20)`（分离带中点偏保守）→ 不 push `fam_low_exit_cooldown`（**豁免票自然落入 FP11 继续评估**——else-if 链形状）；gates FP10 门值追加破深+「→破发豁免」标注，line 补「∧ 破深<20%」。**对拍兑现**：4 票原判全保持（T055/T107 止血 ∩ T029/T056 误伤照旧）+28ad 精确豁免（182 落码后重放）。FP11→FP12；单测 FP 135/0（O11-O14：28ad 形状豁免/T055 保持+20.03 过线/容缺三态/gates 标注）+lib 542+service 41 全绿。**生产生效**随 factorCheck.enabled 灰度（FP 族同门）。

**T172 同块等额首买=单用户（launchBigBuyBnb 合并口径，2026-11-18，bt-v143 `e5941591` 信号页 Ardot `0x683165bf8c05ced9392b1628c1433bc9799f7777` 案，commit 4deb7d53）**：用户提案原话「首block只有2个钱包，贴线，前期大户买入额0.85也贴线。我看了下，可以把同块等额买入也视为单用户买入，这样就又多了一次大户买入，这个票能控住」。**案源现场**（flap 票，14:01:03 出生）：首块 2 钱包 0.4008+0.2470（f0=2 贴 G1 挡线）+0.1982 大户（+12s）= bigBuy **0.846<1** 推迟门放行 → 21s fire 买入 → 40s 断流止损；**漏计的等额对**=blk131637251 两钱包 0.13582946/0.13580056（+18s，相对差 2e-4——不满足旧 eq 簇 1e-5 链式判据，**四位归一后同为 0.1358**），单钱包均 <0.19 线、T151 累计口径也各只有 0.1358 → 两条现行路径都漏。**立法**：`_launchBundleFactors` bigBuySum 计算——首买**同 block** ∧ 金额**四位归一全等**（`Math.round(b*1e4)/1e4`，`_evenBuyBuckets` 同款浮点安全口径）∧ ≥earlyUniformDustBnb 尘门的 ≥2 钱包组=同一实体分仓**视为单用户**：组内 `_launchWalletBuys` 累计合并过 0.19 线（T169）计入，**组钱包不再单独计**（防重复；组指纹=首买行、金额=全量累计，T151 分单不漏语义保留；首买 map min 覆盖+累计求和序无关=defer 乱序收敛；f0/wave/clu 计数不动）。案源 FA 重放精确兑现 **0.846→1.1177 ≥1** 进 60s 推迟档。**影响面**（182 扫描 bt-v143 44 成交票，`tmp-t172-impact-scan.cjs`）：跨线票 3 张全亏损 Σ−0.1184——Ardot（minVsFloor=−0.96 豁免臂短路，随 T173 −10 线解除）/ตุ๊กตุ๊ก 0.825→1.1010（豁免臂不在场合并即生效 −0.0419）/油宝 0.894→1.1644（−6.3 同随 T173 解除）；旧口径已 ≥1 推迟域 24 张无变化。**门控回测挂起**（用户裁定「先不跑」，影响面 3 张方向全负）。单测 launch_bundle X 段 8 条（案源反证/非同块不合并/同块不等额不合并/组内不重复计/尘门/合并不足线/累计口径/乱序收敛）。⚠诊断脚本重放口径教训：喂全窗行再 buildFactorMap(fire) 得到的是**全窗终值**（0.2957 晚 5s 也计入），对拍 fire 真值须以信号行 metadata 为准（T173 案 3 据此纠正）。

**T173 破发豁免线 −10 + 0.79 档中间窗 45s（2026-11-18，bt-v143 两案：驴党 `0xf37fe6de269801669bdee0e6825a3df107267777` / 驴来 `0x531ddef154a5f162fee6c9d438513c8bed4a7777`，ladder v28→v29）**：三裁定三件同车。**①豁免线 <0→−5→−10 两步收线**：首裁（Ardot −0.96 浅破发被豁免放行引出）用户裁定原话「破发有一个问题，就是这里，其实并不是真正的破发，只是低于首购买价，而首购买因为是大额所以偏高。我想这样吧，豁免 -5% 以下」——语义=launchMinVsFloorPct 分母含首买价，大额首买滑点抬高锚，浅负值是锚噪声非真破发；二裁（案 3 驴来 −8.75 在 −5 线下仍被豁免放行 −0.0625 引出）用户选 −10。**影响面**（182 扫描 fire 真值）：(−10,−5] 带成交票 6 张 5 负 1 微正，但其中 4 张晚触发（since 86~2172s，G1 年龄放行臂 60s+45s 后恒放、与豁免无关）——豁免线真正作用域=≤60s 窗内 2 张全止血：**驴来**（clu=3 本被 G1 挡、−8.75 豁免放走 → −10 线 G1 接住 −0.0625）+**油宝**（clu=3/f0=3/wave=6 + T172 合并 bigBuy 1.1644≥1 双门拦 −0.0316）；≤−10 的 4 张 Σ+0.2832 与 ASTER −38.4 深破发照豁免。**②0.79 档中间窗 45s**：用户裁定原话「大户买入额 0.8，这种情况，我想也要推迟一下，但是可以不需要 60 秒这么多」（驴党案：bigBuy=0.7934 **在 0.8 线下**、36s fire、minVsFloor=0 豁免不在场、G1 全不达线 → 现行三臂全放行 −0.0148）；G2 门串改两档=`AND (launchBigBuyBnb < 0.79 OR (launchBigBuyBnb < 1 AND sinceFirstTradeSec > 45) OR sinceFirstTradeSec > 60 OR launchMinVsFloorPct < -10)`——**0.79~0.8 视同 0.8 级**（T169 惯例，案源 0.7934 必须覆盖；整 0.8 线拦不住本案）、45s 与 G1 年龄门 T149 同线、≥1 档维持 60s、豁免臂 −10 同享两档。**③G1/G2 同线收 −10**（CLUSTER_GATE+DELAY_GATE 两常量）。**案 3 归因链**（驴来）：fire 时 bigBuy=0.6954（第二笔大户 0.2957 在 fire 后 5s——全窗终值 0.9911 不能前视）→ 0.79 档线外、等额合并无组（0.0516/0.0514 相对差 0.45% 非分仓指纹）→ 唯一拦它的路=G1 clu=3，被 −8.75 豁免 → −10 线解除。**部署**：deploy 脚本 v29（版本史+CLUSTER_GATE/DELAY_GATE 改串），单测 launch_bundle 105/0（U6c 驴来反证/W4d 驴党/W4e Ardot/W4f 油宝/W4f2 深破发照豁免/W4g −10 边界）；顺手回写 famous-entry-exit 库 v3 形状（T162 2s 确认窗——deploy 脚本停 v2，--commit 会回退 T162，键序无关比较 SKIP 验证零漂移）。**生效语义**：strategy_library v29 UPDATE 后生产/回测下轮克隆/重启生效；bt-v143 行留档仍 v28 口径。**余留**：门控回测挂起（用户「先不跑」）；豁免 −10 线推迟域晚触发票（86s+）不受豁免影响=推迟门 60s 臂本就放行，豁免线收益面集中在 ≤60s 窗。

**T174/FP13 burst 弱波拦截线（2026-11-18，burst 复审立法，用户裁定「落线A」，commit ccc43719+改号补丁）**：burst 三维度分析（bt-v141/142/143 90 票去重、59 成交 Σ+1.07；用户裁定**净收益 ≤5% 计损**基准——「链上手续费滑点高昂」，59 票净胜仅 21/36%）后的立法：**burst 语境（≥30s 静默段出口波在场）∧ 波内无 ≥0.15 大户 ∧ 出口前压箱 <1B → FP 门拒 `burst_weak_wave`**。三维度判别力：大户轴（0.15 线，用户自 0.2 收紧）单调（0/1/≥2 户 → 均 +0.013/+0.012/+0.037，≥2 组抓到 Cashless 3 户+184%/比格多栋 5 户）；压箱轴单调（<1B/1~3B/≥3B → +0.015/+0.021/+0.023）；波涨幅中性（≥100% 票被 28.5 位置门清零，「特别大不行」已隐含控制；反而是波涨 <10% 死波最弱均 +0.005）；burst 出口位置（burstExitVsLaunchPct）中性（0~10 vs 10~28.5 低位优势全由 Cashless 一张贡献；地板锚含滚动最低致「破发启动」口径不可见）。**「或」口径否证**（用户追问「大户0 且 压箱<1B 改成或会怎样」）：单轴命中组均 +0.030~+0.034（仅大户0 压箱厚=给币安的一封情书 4.9B 压箱+43%/仅压箱薄有大户=Cashless 3 户+184%/币安 2 户+37%）——或口径拦 40/59 票把全部利润主力误伤，**两轴=互补证据非独立风险**，刻意联立。**联立面 16 票**：账面 +0.012/净胜仅 3/13 计损、扣 16×0.2B×5%≈0.16 磨损真实经济价值 ≈−0.15 该拦；误伤 3 张小正票（프론티어+38%/duanju+14.7%/野猪ins+6.8% Σ+0.19）知情接受。**载体**：`buy-point-snapshot` 新 `burstWaveQuality` 三键（出口定位=famBurstWave 同款最后 ≥30s 段；波窗=[出口,出口+60s] CD405 同源；`whaleWallets`=波窗 per-wallet 买合计 ≥0.15 计数（跨笔累计）；`preWaveBuyBnb`=出口前锚窗累计买入 SELL 不计；无段整体 null 宁不拦）+ FP 臂挂 CD405 后（臂链 else-if）+ gates `burst_weak` 门；FP12→FP13。**182 对拍**（tmp-fp13-parity，btv141+btv143 成交集 543 点去重 98 票）：burst_weak_wave 命中 7 张**全为线A 票零额外误伤**；厉娜 0x650cc9 在生产锚窗口径下大户=2 被 act_ultra 先序认领（复审 30min 拉窗口径差=set 锚窗截断致出口定位不同，非缺陷）；set trades 源=live 实验成交，回测特有 8 张线A 票不在集（duanju/野猪ins 等）——全量闭环待克隆 A/B（bt-v144 已建 `a869d119` 同窗同配置唯一差 FP13 臂，**启动待用户指令**）。单测 lib（A13 段 9 条：恰线边界 0.15/0.1499、跨笔累计 0.16 达线、波窗外行不计（gap<30s 防出口后移夹具陷阱）、压箱恰 1B 严格小于、无段 null）/FP（Q 段 8 条含或口径反证夹具 Cashless/情书）/service 全绿。**生产生效**随 factorCheck.enabled 灰度（FP 族同门）；复审工具 `scripts/buy-point/tmp-burst-review.mjs`（sbw=burst 票整理+波构成×四名单+三维度切分）与名单更新链（copy roster 351→716 户 45 天窗重扫，锚全过 FLY 30/34，**未 push 待裁**）同日。⚠案号撞车教训二例：并行会话 T173（ladder v29）与本案同日抢号，本案改 T174（T170 时代同坑）——commit 前必查台账尾段。

**T175/AF1 前置活跃度门：cheat 门链分流重构（2026-11-18，用户提案「把活跃度检测（对倒交易也放进去）放到 cheat→购买前检查前面——高→跳过 cheat 直接进购买前检查、低/过高直接拒、中→再进 cheat+BP；省 Jev 资源+结构更清晰」，先数据验证后立法）**：

**数据验证**（182 `scripts/tmp-act-front-gate-review.mjs`，bt-v141/142/143 三窗 signalGateReal 真调现行 D3.77/G22+FP13，token 首判 n=554）：档位分布 **low 299(54.0%)/mid 105(19.0%)/high 140(25.3%)/ultra 10(1.8%)**——mid 仅 19%=81% 票可走分流捷径；act×grade 交叉：low 92% 被拒（cheat 170/unhealthy 105/healthy 24）、mid 58% 拒、**high 0.7% 拒（CD379 豁免后 cheat 10 题对 high 票近乎纯白跑）**、ultra 100% 拒；Jev 题数账首判口径现行 7202 → 提案 ~3447 **省 52%**（信号行级 53%）。**三个差异面全部有数据支撑**：①high∧cheat 拒三窗唯一 1 票=FFFF `0x6af6cd7f`（N 通道聚合路由入口 0%、未成交、前向 10min max=0% 拒对无伤）→ 由 **FP14 N 通道升格臂**（n_no_retail_entry，G17 同线同值）零成本闭合；②low∧sbw=burst 24 票=burst 豁免放行面（净额 Σ≈+0.087 小正：誓死效忠币安 +0.0233/AIB +0.0183/撒泼打滚 +0.0109 等）→ 前置门带 sbw 题+burst 豁免臂保真（不带=倒退回 ba5e「burst 票低活跃误杀」矛盾）；③档位漂移面：low∧cheat 拉黑 170 票中 19 票后续信号漂 mid/high（~10 漂 high，庄家对倒放量拉流量惯技）→ 由信号链前段既有拉黑双源短路闭合（短路在门链之前，跳过 cheat 不放行拉黑票）。**顺带发现**：T144/FP2 机械 act 臂（act_low/act_ultra）三窗 554 票**零命中**（Jev 判 low 的 299 票全部穿过机械线）——前置 Jev 门与机械线完全不重叠非重复建设；wash 对倒在 high/mid 档三窗零 strong（high: none 120/weak 19/moderate 1）=对倒前置是防线性质非拦截主力。

**立法**（门链 FP→**AF1**→cheat→BP 四段）：`_actFrontGateEvaluate`（挂 AbstractTradingEngine 与三门并列，两引擎门链段 FP 后 cheat 前接线）→ `CheatCheckService.evaluateActFront`（**复用 settle/pullTicks 双源/snapshot/state 全链件，gateBuyPoint/G 通道/豁免链/粘滞/回归集零改动**；JevClient.ask 3 题 label=act-front）→ 分流纯函数 `actFrontRoute`：**low/ultra∧sbw≠burst → 拒 `act_front_low/ultra`**（与现行 E/M 通道同向且不拉黑同语义）；**low/ultra∧sbw=burst → burst_exempt 跳过 cheat 直进 BP**（ba5e 立法保持）；**high∧wash=strong → 拒 `act_front_wash`**（CD380 wash denied 臂语义搬家——用户「对倒交易也放进去」）；**high∧wash≠strong → high_skip 跳过 cheat**（CD379 豁免显性化省 10 题；info=skipped_by_act_front 留痕+levels.stallBurstWave 保 BP67 cheatBurst 透传链）；**mid → mid_full 照走 cheat 全 10 题+BP**（含 3 题重复判=mid 票 16 vs 13 题代价，换 cheat 域零改动——prefill 注入优化留后续）；**检测层故障（insufficient/fail/timeout/act 答案缺席/读档未知桶）fail-open 放行进 cheat 全链**（GMGN「数据不可用不得拦买点」同向）。**题集**=`buildActFrontQuestions()` 取 `buildCheatQuestions()` 同一构建产物三键（**引用而非复制=单一真相源**，cheat 题集演进自动同步）+独立版本 `ACT_FRONT_QUESTIONS_VERSION='AF1'`（仅锁组成；题面本体变化走 CHEAT_QUESTIONS_VERSION）。**语义要点**：每信号真调不粘滞不落表（档位时变；轨迹落 signal metadata `actFrontGate` 段）；与 cheat 链共享 `_failUntil` 冷却+独立 `_actFrontInflight` join；mid 票 cheat 链再次 settle 幂等；跳过路径 FA cheat 键族不投影（无判定值不冒充，pumpExempt 展示层打标随 BP55 退役仅展示损失知情接受）；回测 anchorMs as-of 截窗防前视（T121 同款）；灰度 `cheatCheck.actFrontGate.enabled` 缺省 **false**=现行全链 bit 不变（flap 经 _mergedWsConfig 同键；web 服务端布尔校验同批）。

**FP14 N 升格臂**：`factor-pre-buy-check.js` CD 臂链最前加 `n_no_retail_entry`（`cd.routerEntryBuyPct < NO_RETAIL_ENTRY_PCT(10)` 严格小于——恰 10.0 不触发、snapshot 层 <15 笔样本薄 null 保护天然继承；cheatDerived=BP snapshot 的 base.derived 整包引用零投影改动；cheat 侧 G17 N 通道照留=mid 全链票同判双留痕）。

**单测**：`_test_act_front_gate.cjs` 58/0（A 段 actFrontRoute 全分支 10 条/B 段 AF1 题集组成+三题题面与 cheat 题集逐字一致/C 段 evaluateActFront 全路径含 fail-open 五态+inflight join+竞速超时+不落表+不粘滞/D 段引擎灰度与分流消费（Object.create 原型打桩+源码口径锁）/E 段 FP14 N 臂四态）；改到哪跑哪：cheat service 200/cheat_gate_engine 180/cheat_grade 120/cheat_lib 629/factor_prebuy 143（版本断言 FP13→FP14 同步）/buy_point_check_service 41（同）/buy_point_lib 551/signal_gate_engine 140（anchorMs 源码口径锁随 AF 门插入后缩进同步+新增 AF 挂点断言）全绿。

**余留**：①182 静态分流对拍（三窗 554 首判模拟分流 vs 现行 grade 对照，预期行为差异=0——C 面 N 臂闭合/D 面 burst 豁免保真/E3 拉黑短路闭合）；②克隆回测实测 Jev 配额省额（预期 ~50%）+净收益对照；③生产灰度随 FP 族 factorCheck.enabled 同节奏待用户放行。

**T175b 对拍收官（同日 182 静态分流对拍 `scripts/tmp-act-front-parity.mjs`）：551/554 决策一致（99.5%），分流路径分布 reject_low 275/high_skip 140/mid_full 105/reject_ultra 10/burst_exempt 24=554 ✓；3 张差异票全部=FP14 N 升格臂拦现行 A_strong∧high 豁免放行票（萨摩耶 N=6.3 −0.0142/我画地为牢 N=0.0 **+0.0875**/PAYAI N=9.5 **+0.0762**，净 −0.15）→ **N 升格臂证伪撤回**（commit 与撤回同日、未在任何窗口生效，FP 版本不回退——并行 T174b FP15 已叠上）：现行语义里 N 通道豁免免疫只在 N 为最重码时生效，A strong∧high 票豁免放行（N 伴随无效）是有意边界，无条件 FP 臂超范围。**C 面重定**：FFFF `0x6af6cd7f` 5 行 BUY 里仅 1 行 act=high（08:06:29 sbw=burst∧N 单码 unhealthy——首版对拍 tokFirst 按 id 升序取行被 uuid 无时间序污染选中该行；该行豁免未翻待查，疑 CD410 anchors 链或 E 秒回路径，留档不阻塞），4 行 act=low/mid 提案下走 reject_low/mid_full（mid 行 cheat N 免疫照拒）→ token 级多数信号兜住+0 成交=AF1 跳过路径接受的丢失面（「act 恒 high∧纯 N」票三窗 0 成交实证）。**对拍教训**：信号行分页按 id（uuid 无时间序）——per-token 首判行选取必须按 created_at 排序，id 序=随机行（tmp 脚本已注记）。

**T175d AF1 上线回测兑现（2026-11-18 用户指令「这一波改进都上线，回测 a869d119 对应数据集合」——bt-v145 `2448116a` = bt-v144 同窗同配置（23h win1103/ladder 十四腿+18 卖腿/signalGateReal）唯一 config 差 `cheatCheck.actFrontGate.enabled=true`，代码层携带 FP15/T174b 大户合并；工具 `scripts/tmp-clone-bt-v145.cjs`+`tmp-af1-parity-report.mjs`）**：**净 +2.1736 vs 基线 +1.5591，净差 +0.6145**；cheat 真调 **310→49 省 84%（2610 题）**超预期（此窗 low 占比 58%：reject_low 182/high_skip 66/mid_full 49/reject_ultra 7/burst_exempt 12=316 评估零故障）；成交 44 vs 40。**差集归因**：①M4GA `0xba5ed45b…7777` +0.6772 主导——v144 同时刻信号被 FP13 burst_weak_wave 误拦（波内无 ≥0.15 大户∧压箱薄），v145 FP15 大户合并口径（T174b 同块∨同额并为一个钱包）修复误拦+AF1 high_skip 放行跳 cheat→BP neutral 买入兑现（双层叠加：FP15 修复为主、AF1 放行同向）；②FFFF `0x6af6cd7f…` **−0.0240=C 面损失实证**（08:06:29 AF=high_skip→跳 cheat→BP neutral 买入止损——对拍预警的「act 恒 high∧纯 N」形状；同票 mid/low 行分流正确：mid_full→cheat unhealthy 拒/reject_low 拒）——量级 vs N 升格臂撤回救的 3 张豁免票净 +0.15 划算，知情接受；③其余新增小亏 3 张 Σ−0.046/止血 1 张 +0.007。**alwaysRecheck 交互注记**：bt-v144/145 均 `gate.alwaysRecheck=true`（研究态）——拉黑短路被绕过，E3 漂移面在本窗不闭合（生产缺省 false 闭合正常），解读漂移票时须带此上下文。生产灰度 actFrontGate.enabled 仍缺省 false 待放行（本对拍=回测验证达成）。

**T175c signals 页五层门链展示（2026-11-18 用户指令「现在购买信号有五层（信号发出/因子检查/活跃度/作弊/购买盘面检查），信号页面把这 5 层信息展示清楚」）**：①signalGate 触发行重写为「⚡信号源门链（五层）」——触发行（腿/triggerNo/放行档/重判条件）+**五层 pipeline 总览徽章行**（①信号触发→②因子检查→③活跃度→④作弊→⑤BP 买点，每层 ✅过/🚫拒（带原因缩写）/⏭跳过（③high·跳过作弊、④被③跳过）/🟡豁免过/⚠故障·放行/—未启用·直通（②③灰度关、④cheatCheck.enabled=false）/—未到达（④⑤前层拒）+hover title 详释；旧「门序：因子门→作弊门→BP 门」三序文案退役）；②新增 AF1 独立卡片（🌡️前置活跃度门·第 2 层·Jev 3 题——活跃度/sbw/对倒三档徽章（档位色 gateBucketClass 同源）+分流 path 徽章（拒买 low∧非burst/ultra∧非burst/high∧对倒 strong/⏭burst 豁免跳过④直进⑤/⏭跳过④直进⑤/✅mid 照走④全链/⚠答案缺席放行）+AF 版本与「每信号真调不粘滞·题面与作弊门同源」注记；故障态=⚠放行+fail-open 进④全链说明；灰度关=段缺席零痕迹不渲染）；③作弊卡新增 `skipped_by_act_front` 跳过分支（⏭被③活跃度门跳过徽章+path/act/sbw 留痕——档位判定指回②卡片）；④四卡标题统一层级序号「🧮因子门（第 1 层·纯代码零 Jev）/🌡️活跃度门（第 2 层·Jev 3 题）/🚨作弊盘检测门（第 3 层·Jev 10 题）/🎯BP 买入点位门（第 4 层·Jev 3 题）」——顺修旧文案「16 题档位明细→10 题」「Jev 15 题/G15→10 题/G22」；⑤模板 JS bump v4.50→v4.60（本地 web 缓存键纪律）。**渲染冒烟** `scripts/tmp-signals-five-layer-smoke.cjs`（stub DOM 加载真实 experiment_signals.js，六形状〔A reject_low/B high_skip+跳过/C mid 全链过/D burst_exempt/E 灰度关/F AF 故障放行〕34 断言全绿——⚠stub 坑：`_escapeHtml` 靠真实 DOM textContent→innerHTML 转义行为，stub 必须做 getter/setter 联动，否则所有经 escapeHtml 的动态值渲染成空串〔首版 13/34 假失败〕）。

**T174b/FP15 burst 弱波大户合并口径（2026-11-18 二修，bt-v144 `a869d119` 信号页 M4GA `0xba5ed45b42479e0a75316de7bf990ec90a3e444` 案，用户裁定原话「如果 burst 中钱包购买是捆绑或者同额，视为一个钱包。这样这个可以豁免无大户」，commit b3c02deb+ee573fb5）**：M4GA=CD420 豁免票（错过锚后 +730%）再被 FP13 首版逐户计数误拦（07:40:46 首信号 burst_weak_wave：波内大户 **0 户**/压箱 0.9107B——frenzy 波由 0.02~0.04 级杂单同块/相邻 slot 堆起，逐户无一过 0.15 线）。**合并口径**（T172 launchBigBuyBnb 同族）：波窗内**同块捆绑 ∨ 同额**（per-wallet 买合计 toFixed(4) 四位归一）的钱包=同一实体（并查集聚合，实体金额=Σ成员 ≥0.15 计一个大户；组内钱包不再单独计防重复；合并为放行方向误差——巧合同额散户并组=漏拦非误拦，方向安全）；新观测键 `whaleMergedGroups`（过线实体中成员 ≥2 的组数）+ gates burst_weak 门值改「N实体(合并M组)」。**182 生产锚窗重放（block_time≤锚 无前视）验证**：M4GA 波窗 0.766B/10 户 → FP13 逐户 0 户 → **FP15 合并 2 实体（2 合并组）→ burst_weak 不再拦**；宽窗（含锚后）7 实体/6 合并组同向。FP14 被 T175/AF1 占号 → **FP15**。**v144 FP13 首版生产命中面 5 张**：床虱地图/MBF/TukTuk（线A 预期兑现）+M4GA（本案修复）+PHANTAZIA `0x2dc1a512`（复审 59 成交票外新面，FP15 下留待重跑观察）；M4GA 修后当前 FP 拒因=n_no_retail_entry（T175/AF1 N 通道升格臂——聚合路由入口 <10%，另案域）。单测 lib A13b 段 4 条（同块 3×0.05 恰过线 0.15/同额跨块 0.16/合并不足线 0.10 照拦/独立钱包回归 0 户）；⚠夹具坑：显式 block 须大于 row 默认块号（1000+dt）——链上真序 (block,log_index) 排序下 block<dt 基准的行会排到窗前致出口定位 null。⚠2026-11-18 双撞号：T173（ladder v29）→本案改 T174；FP14（T175/AF1）→二修改 FP15——并行会话密集期 commit 前必查台账+版本常量双处。

**T176「活跃度尚在+严重破发」买入门提案否证（2026-11-18 用户提案研究，三窗 80h 系统性否证——不立法零改动）**：用户提案「增加一个买入的门：活跃度尚在+严重破发。严重破发意味着盘面所有卖压基本已经去掉，活跃度尚在说明还有关注度，可能比 burst 还要好；但严重破发点位卖压严重容易被判低活跃度（非真低）/crash/one wave，需要筛选+豁免」。**验证载体**：bt-v141 `3916fb15`（11-02T06→11-03T15 33h，2386 信号，+2.091B/103 票）+bt-v142 `8a7b6b09`（23h，986 信号，+0.595B/39 票）+bt-v144 `a869d119`（24h，1296 信号，+1.559B/40 票）三连续窗（signalGateReal/cheat+BP+factorCheck 全开/ladder v28），tick=三窗 win-* BacktestTickCache ~50 万行重放；口径：破发口袋=`launchMinVsFloorPct ≤ −10`（T173 豁免线同值「经历过破发」历史事实锚），**atLow**=`currentVsLaunchPct ≤ 5`（T134 地板锚下≈贴滚动最低=此刻在深破发低位），前向收益=锚时刻可靠价 entry 的 +60/300/900s max/last，dead300=锚后 300s 零 tick（买入卖不掉），episode=per token 180s 聚类取首。**核心读数（三窗合并）**：atLow 76 eps **avgL300 −1.3%/胜率 13%/avgL900 −0.6%/mr300≥20 仅 7%/dead300 21 张（28%）**，est5m −0.19B、dead 计 −100% 口径 **−4.39B**；口袋全体 159 eps avgL300 +0.8%（dead 计 −5.16B）；更深 mvf≤−20 胜率 0%（v141 九票 −7.9%）。**burst/成交双基线对照（「比 burst 还好」反证）**：BURST 85 eps avgL300 **+15.3%**/胜率 36%/est +2.59B（dead 计 +1.59B），EXEC 182 eps +13.4%/est +4.88B；已实现同向 burst 成交 55 票 +1.117B vs 破发域成交 23 票 +0.351B（ASTER +0.28 主导）——破发低位全面差 5~10 倍。**用户担心的筛选维度全部试过无一翻正**：尾 10s 买 ≥3 笔∧≥0.1B（BP74 买入力线，n=7，L300 −4.4%）/锚前 30s 买 ≥0.1B（−2.5%）/锚前 60s ≥6 笔（−2.4%）/chg5≥−5 非急跌（−3.7%）；**全宇宙扫描**（不依赖信号触发，611 个破发 token first-touch 现价≤min(常量,首买)×0.90）：pumped∧买侧在场 60s 线 n=138 L300 +2.6% est +0.72B 但 dead 计损 ≈−0.08B、未拉起过全负、**「稳定在破发区 ≥60s 且活跃」更差**（n=328，dead 121 张，dead 计 −23B）；**覆盖缺口**（无信号触发的破发点 493 个）同口径无隐藏 alpha。**机制反证**：atLow 锚前 30s 卖压行行 S≫B（MEOW 买 0.35/卖 2.44、RedCoin 0.55/4.16）——**破发低位卖压并未去掉**，28% 票锚后 300s 一笔成交都没有（彻底死盘接了卖不掉）；肥尾存在但不可兑现（CAT mr300 +61.6%→L300 +0.01%、Joe +53%→−0.31%，大反弹 5 分钟内蒸发）。**门链拦截方向正确**：atLow 76 eps 全部被拦 0 成交、被拦点位平均后续为负；FP act_low/act_ultra 确为最大拒因（v141 56 FP/27 CHEAT/6 BP）但拦截与结果一致——**豁免=系统性买入死亡盘**；与既有立法互洽（FP5/FP7 尾声臂 ath≥100%∧砸穿发行价拒、BP63 暴跌回 almost_launch 也不豁免、BP59 急跌进行时拒均同方向前案）。**提案中对的部分已在线上**：破发域利润在反弹确认后（cur>5 recovered 区 93 eps avgL300 +1.7%、被拦反弹段 n=72 avgL300 −0.5% 平均也是负=门链无过度拦截），正是 ladder v29 G1/G2 豁免臂 `launchMinVsFloorPct < −10`+RL 臂已放行的 ASTER 形状。**攒批留档**（个案待裁不属本案权限）：街舞小猫 `0xdf554991…`（CH:unhealthy 拒，mr300 +117%/L300 +85.6%）、安犬 `0x4eaa8c…`（BP stuffing_gate 拒，+83%/+72.2%）、宇宙旅行者 `0xf352a6a9…`（FP cd405/CH:cheat 拒，+54.9%/+38.5%）。**结论：不立法**——不加 ladder 腿/不改 RL 臂/不加 FA 因子/不给 FP/AF1/cheat/BP 加破发豁免臂/不跑回测；今后破发域买点提案先过 dead 计损口径+burst 基线对照（[[act-heat-gate-not-cross-window]] [[volume-threshold-gate-not-cross-window]] 同族否证纪律）。

**T177 ≥10 捆绑绝对 veto——FA launchSellBundleClusterSize + ladder v30（2026-11-18 bt-v147-af1-36h-win1012 `9b31baf4` 复盘，token `0x65104a556200d2ac4fc0462c14b240e3ca307777`（flap，2026-10-12 窗），用户裁定原话「这个已经不属于常规情况，是太明显的作弊了，我觉得在代币早期交易中，出现 10 个或以上的捆绑，无论买入还是砸盘，都不要买了」）**：**案源时间线（钱包级对齐实证）**：t+1s blk127113689 **10 钱包同块买入 0.9878 BNB**（每户 0.08~0.12 等额带，launchBundleClusterSize=10，拿走流通 ~55%）→ 拉到 +69.7% ATH → t+24s blk127113741 **同 10 钱包 100% 重合、同块砸出 0.8728 BNB、块内 −24.5%**（价格击穿地板至 launchMinVsFloorPct=−1.82）→ 砸后 12s「承接」=**新的 3 钱包同块等额簇 0.0988×3+1 笔 0.0998**（承接比 0.525——组织性买入被当市场承接）→ 引擎 00:16:07 买入 4 卡（9 笔臂 buy_1_2，curVs +15.7%）→ 接刀簇 00:16:55 翻转离场后盘面彻底死亡 → **00:17:40 流动性止损-无成交超时(40s) 全清 −62.4%**（约 −0.125 BNB；空心池自砸）。**门链三信号判定（根因=四层同时失效）**：①信号 1/2（00:15:55/58，t0 腿两触发）FP 因子门正确两拒——act_ultra（末 10s 卖钱包 12 协同出货）+cd403（卖方 10、承接比 0.07）✓；②信号 3（00:16:07）全链洗白：FP 过（10s act 窗滚过砸盘、CD400/403 承接比 0.525≥线）、AF1 act=high → **high_skip 跳过 cheat 整门**（且即使跑了，A 主判大概率 strong ∧ act=high 也会走 CD379 活跃度豁免放行——「高活跃度」本身是操纵流量制造的，与 btv134 攒批「activity_high 豁免收紧」同族）、BP 反弹两件套 normal_dip 0.89（chg5 +15.7 ∧ 未收复 −15.4>−20）；③ladder 自身 G1 首两波门本应拦（clu=10∧wave=18∧age≤60）但 **T142 破发豁免臂被庄自己砸出来的 −1.82<0 触发放行**（豁免前提「经历过破发=筹码已换手」被簇持仓锚直接证伪——砸后簇仍持流通 ~39%；v29 已收 <−10 挡住本案原 fire，但 age>60 双年龄放行臂不查簇持仓、00:16:27 后仍有条件全真的再火窗口）。**核心结构缺陷=所有砸盘检测臂（CD400/403/act_ultra/AF1/CD412）都是「锚时刻窗」点判定——砸后 12s 反弹把一切窗口洗白；cheat 拉黑粘滞本可补时间盲区但前两信号死在 FP 层从未到 cheat（无记忆可粘）+第三信号被 AF1 skip。** **立法（条件层绝对 veto——早于 FP/AF1/cheat/BP 全链、被挡触发不消耗 maxTriggers、出生窗冻结=token 属性锚窗滑不掉）**：①FA 新键 `launchSellBundleClusterSize`=出生窗（launchBundleWinMs 90s）内最大**同块卖出簇**钱包数——wallet=sender||trader、blk→Set 累计幂等（defer 乱序收敛）、尘线=每钱包出生窗累计卖出 ≥holderDustBnb（T162 买入尘线同线，显式 0=raw 人头）、null wallet 行不入簇（解析缺失 router 归一少计宁漏）、空窗 0 有证据零值、出窗随 _launchFrozen 冻结；**买入侧已有 launchBundleClusterSize 只覆盖首买簇，「分批建仓后同块合砸」形状买入键结构性漏——卖出键独立接住（同源窗同族算法镜像）**；②ladder **v30** 全 14 腿 condition 尾加 `AND launchBundleClusterSize < 10 AND launchSellBundleClusterSize < 10`（BUNDLE_VETO_GATE，deploy 脚本单点常量）——**≥10 捆绑=工业级操纵绝对 veto，无年龄放行、无破发豁免**（ASTER 换手豁免语义的边界=3~9 簇；≥10 一律不买）；0=空窗放行；null 恒 false 宁拦（fail-closed 与 U5 同向）。FactorBuilder 白名单透传+fa_factors 键集白名单 153 键登记。**验证**：单测 `_test_launch_bundle_factors` Y 段 11 断言（案源 10/10/分批建仓合砸买键漏卖键接住/尘线/累计口径分单不漏/多块 max/出窗冻结/乱序收敛/router 归一/门串四形状/deploy 逐字锁/白名单）120/0；**案源真实 ticks 回放**：三条信号时刻双键全部 10/10 → veto 全拦（决定性锚均早于信号 1 无回放前视）；**同窗误伤对照（bt-v147 全部 200 张成交买点票增量喂至首信号）**：197/200 放行——有机分布 buyClu ≤7、sellClu ≤8，10 线分离带干净；3 张被拦：案源（−62.4% 救回 ✓）+`0xa6247e7c…`（同款形状 10 户同块砸 1.83B 后买入 94s **−2065%** 巨亏——真拦截大救 ✓）+`0xc2b672c2…`（12 户捆绑买 0.262B→44s 后同块砸 0.223B→11 分钟后引擎买入 **+671.6%** 大赚——**窗口内唯一误伤、机会成本如实留档**：本窗 veto 净 P&L 为负（救回 ≈+0.33 BNB〔-62.4%×0.2+近乎全损 0.2〕vs 误伤 ≈−1.34 BNB），用户知情接受——立法依据是风险识别非窗口 EV，与胜率型过滤门否证族（T176/交易额阈值门）刻意不同向：本案拦截与「工业级操纵」识别一致性 2/3、唯一漏放形状（小额度 12 户 0.262B 闪进闪出）若将来成为系统性代价再议金额门）。**顺手修**：fa_factors 键集白名单 CD416 遗留漏更（cheatFamousDominance 两键已随批退役仍在白名单=HEAD 既有 34/1 失败）补登。部署：deploy 脚本 182 --commit v29→v30；引用实验换车 clone 即得。⚠CRITICAL 时序：本案 cheat 从未跑过（FP 拒+AF1 skip）→ cheat 拉黑记忆对「FP 先拒后反弹再火」形状结构性无效——绝对 veto 放条件层是唯一不依赖窗口/不依赖记忆的层。

**T179 做市/作弊团队黑名单绝对 veto——FA cheatCrewBuyBnb + ladder v31 G5 同车（2026-11-18 bt-v147-af1-36h-win1012 `9b31baf4` 复盘，token `0x6b035d9826e679191a66af51f0255b7c36e37777`（这就是人生这个过程，flap，−0.0152）与 `0x66ca3d48dba9a59e4d9796afb39877310e9c7777`（−0.0247）两案，用户裁定原话「我认为是要走 B 的，作弊钱包名单这个事迟早要做。只是做市/作弊有时候很难区别，我的感觉是我们自己控不住的形态，例如像这种，甚至有一些 burst，可能都有这种团队在其背后，找出它们来，加入到黑名单然后控住」）**：**案源形状（两票同款流水线）**：开盘 2-3 钱包建仓 → 多钱包同/邻块砸出 **−7~−9%** 的底 → **≤2s 内新钱包簇买入 0.4~0.6 BNB 立即拉回**（+12~14%）→ 引擎买进 pull → 团队派发 → 死盘 40s 流动性止损。**门链穿透路径（pull 波本身被当健康证据）**：FP1 pvp `big_buyers_present`（拉起的 0.2~0.3 级钱包=「像样买方在场」）；BP73 第一步反弹两件套（票1 chg5 +4.49 转正+已收复 23pp）/BP74 第二步买入力在场（票2 pull 波在尾 10s、买在 chg5 −7.68 的下落中）豁免 crash；票1 act=high 还让 AF1 high_skip 跳过 cheat 整门；砸块 3 户/0.44B/−8.4% 全部贴在 CD400（4 户/0.5B）与 BP77 恶意砸盘（−10%）线下。**形状层否证（胜率型过滤门否证第四例，不立法形状臂）**：瞬时V面（recentDip5≤−6.5 ∧ ago≤3s ∧ burst5≥0.3 ∧ 已拉回 ∧ age≤90）本窗 15 票净 **+0.2385**（8 负/6 正/1 零），肥尾赢家住在形状内——0xaf55 +0.1955（dip −33 宽 pull 15 户 0.1 级）/0x935d +0.115/0x6fd4 +0.107；钱包数帽（≤6/≤7/≤8）与深度帽敏感度全不稳。**钱包层取证（跨票指纹）**：拉升三件套 `0x06f0a63c…1cfc`（0.296 档）/`0x0b2259e1…5424`（0.2~0.3 档）/`0x727864fa…0bf2`（0.059 档）在 0x6b03 与 0x2939 两票**金额逐笔复现**；开盘三件套 0x86c7…762c/0x82cc…35c9/0x0048…b597 跨票复用；对倒钱包 0x3cec…12fd（同块先卖后买）跨票复用；182 pair 缓存（45 天）内边：三件套 co 207~358 同块率高、laterA=0 恒定角色序。**经济分离（fire 可见口径=名单钱包在买点前已买入）**：三件套 ≥2 成员足迹 **40 票（全 flap）我们 −0.42**（24 负/15 正，止损封顶 avg −0.006/票，最大单亏 −0.0625）vs **其余 161 票 +2.00**，最大误伤 +0.071。**roster v1 六址（用户过目收录）**：三件套+`0x27ac0351…fe76`（0.38 档大 pull 自由人，0xff6a/0x66ca 两案+跨 12 票，face −0.036）+`0x66c81cf6…7231`（pair 双边：0x06 co119 同块 75%+0x0b co32 等额 100%）+`0x1bd3c9ac…644e`（pair 三边 co74/28/18）。**刻意不收（留档排除依据）**：openers 三址（openers-only 4 票净 +0.098、含 0xaf55 +0.196 大赢家——同伙 openers 的票被外部宽波接管后照付胖尾）；churn 三址（0x3cec/0x0d44/0xef09——churn-only 面净正、0xef09 跨 2910 票泛生态）；hop1 其余 35 址（跟单/动量生态，新增面多为正：0x558eb +0.603/0x379cc +0.174——收了切赢家；动量 bot 0xa8662c60 跨 68 票也是跌后买但我们 +2.28=跨票频次不分操纵/动量的实锤）。**机制**：①FA 新键 `cheatCrewBuyBnb`=名单钱包本 token 累计买入 BNB（**K 组 _buyerVolume 读时扫**——famous/sybil 同款零写点，defer 两段喂食/乱序回放/回测天然安全；卖腿不计、累计不冻结不回退=身份标记非净持仓）+`cheatCrewWallets` 命中成员数观察键；②roster `config/rosters/cheat-crew-wallets.json`（famous loader 模板：文件缺失→空 Set→因子恒 0；**0 语义=famous 去 NULL 同方向**——名单缺失/空/无命中恒 0，`cheatCrewBuyBnb == 0` 裸比较放行，未启用零影响）；③两引擎 loader 接线 fail-open（加载失败恒 0 放行）；④FactorBuilder 快照两键；⑤ladder **v31 G5** 全 14 腿尾加 `AND cheatCrewBuyBnb == 0`——条件层绝对 veto（早于全门链/被挡不消耗 maxTriggers/**无年龄放行无破发豁免=身份 veto 非形状判定**）。单测 `_test_cheat_crew_roster.cjs` 16 断言（案源反证 0.6043/卖腿不计/0 语义双形状/defer 恰一次/乱序收敛/探针收键/白名单透传/loader/大小写命中/源码锁禁 Date.now/引擎接线/G5 门串）。**⚠维护红线（跨窗实证）**：bt-v145（2448116a，11-04 23h 窗）老三件套仅 3 票=**钱包数周轮换，静态名单会过期**——维护流程=182 pair 缓存（45 天）定期扩簇（tmp-crew-expand.cjs 种子扩展，多边成员=同块率高+lA+lB≪co 的团队指纹 vs lB≈co 的跟单者）+用户裁定增删，先例 roster v10 苏琳镜像址案；用户长期愿景=「控不住的形态（瞬时V/burst 等）背后团队」逐个找出来收进名单。同车部署：v31=T178（两波捆绑买入 G4，并行会话案 0xa025b8d8）+T179（本案 G5）一发；fa_factors 键集白名单 153→157。对拍=两跑：**bt-v149（177eb99e，v31 全腿）作废留档**——库腿不携带 `cards` 字段（回测口径 cards:4 是引用实验侧加的，2026-11-07 卡牌形状裁定），整腿替换丢失 → 全部买腿退化 1 卡 0.05B/笔、共同面收益整体 ~4x 缩水的机械伪影（⚠克隆整腿换库快照必须逐腿补 cards:4，与 trading_mode 陷阱同族）；**bt-v150（8ebaccce，库 v32 腿+cards:4 修正）成立**：125 票 Σpnl **+2.2102** vs 基底 203 票 +1.9059=**净增 +0.3043**（票数 −78）；分解=拦截面 83 票 −0.6305 全避（**G5 crew 面 47 票止血 +0.5348**✓ 与预扫 −0.42~−0.54 兑现；非 crew 36 票净 −0.0957=误伤 6 正票 Σ+0.7036〔大头 0x4678 +0.4108/0xaf55 +0.1955 归因 T173 豁免线 <0→<−10 已知代价域，非本轮门——G3/G4/G6 全不达线实证〕vs 止血 30 负票 Σ−0.7993）+新买 5 票 −0.1363+共同面 120 票 drift −0.19（Jev 方差+famous roster v10 一址差异，108/120 首买同时刻=门链未扰动共同入场点）。

**T178 两波捆绑买入绝对 veto——FA launchBuyBundleWaves/DominancePct + ladder v31 G4（2026-11-18 bt-v147-af1-36h-win1012 `9b31baf4` 复盘，token `0xa025b8d8fb396890c0b469d8f056727e99577777`（Ploy，flap quote 盘，2026-10-12 窗，成交 −0.0133/−6.7%），用户裁定原话「一个超多钱包捆绑砸盘，砸掉的流动性应该占总体比例很高，非常明显的作弊了。控不住就加个因子过滤」+澄清「2 次超过钱包捆绑买入，且占总流动性比例太高」）**：**案源时间线（钱包级逐笔对齐实证）**：t+0s 单鲸 `0x3d4c4f80…` 点火 1.6947B（4 笔同块）+ 运营方预持钱包 `0xe7d7e244…`（未买先卖 1.35B）开砸 → **t+3s blk127178460 第一波：7 钱包同块买入 0.9187B**（0x14ad/0x9edc/0x88f5/0x6f40/0x380b/0xe8fd/0xca8d，各 0.076~0.178 不等额）→ **t+7s blk127178468+469 相邻两块第二波：同组 7 钱包复购 0.9845B**（3+5 户）→ 捆绑组+单鲸合计 3.60B 占出生窗买入 ~76% → 拉到 +51% → **t+16-17s blk127178489+490 同组 9 户两相邻块全清砸 2.08B**（30s 窗 17 卖家 3.98B）→ t+19s/25s 双信号（buy_9_10/buy_10_11）放行，t+25s 买入 0.2B@+? → t+107s 卖出 −6.7%。**门链全放行根因（三层同时失效）**：①FP15 全臂贴线未中——pvp `big_buyers_present`（操纵者自己就是 0.2/0.3 级大买方+同块捆绑 1.69B）、cd403 卖方 6<8 ∧ 承接比恰 0.30 双未中、cd412 卖方 6<15、cd414 30s 卖方 17≥15∧3.98B≥2B 但**净 +0.51 被承接翻正**（≤−1.5 才拦）、act_ultra_sell 末 10s 买 5 笔 0.48B（≤2 笔才拦）；②AF1 act=high（砸盘流量本身制造高活跃）→ **high_skip 跳过 cheat 整门**；③BP 过。结构性同 T177：锚窗点判定臂被「砸后承接翻正+高活跃」洗白。**T177 复刻=控不住实锤**：launchBundleClusterSize=7（首买簇只见第一波——**第二波是同组钱包复购、非首买，首买簇键结构性看不见**）/launchSellBundleClusterSize=6（同块卖出簇最大 6<10；两相邻块 9 户不合块）双双 <10，G3 不拦。**立法（条件层绝对 veto，T177 同形：早于全门链/被挡不消耗 maxTriggers/出生窗冻结 token 属性锚窗滑不掉/无年龄放行无破发豁免）**：①FA 两新键——`launchBuyBundleWaves`=出生窗（90s）内「≥`LAUNCH_BUNDLE_WAVE_MIN_WALLETS`(5) 个尘线钱包同块买入」的**块数**（raw 逐块 per-wallet Map 累计**含复购波**——正是首买簇键的盲区形状；尘线=每钱包出生窗累计买入 ≥holderDustBnb〔T177 卖键同线判据，read 时对 _launchWalletBuys 评=live 部分窗值+出窗冻结终值；显式 0=raw 人头〕；null wallet 行不入=router 归一少计宁漏）+`launchBuyBundleDominancePct`=这些波块的尘线钱包买入合计÷出生窗总买入（_launchBuyBnb，sharePct 同分母含 null wallet 行）×100 一位舍入；空窗 0 有证据零值；写点挂 T151 _launchWalletBuys 同位（窗推进先行——触发出窗行不入窗）；Map 累加交换律 defer 乱序收敛；②ladder **v31 G4** 全 14 腿尾加 `AND (launchBuyBundleWaves < 2 OR launchBuyBundleDominancePct < 30)`。**对照分布（同窗 203 成交票 as-of 首买口径，`scripts/tmp-a025-control-scan.cjs` 182）**：waves≥2 单轴 11 票多为有机热门盘（低占比域全放行）——**占比才是分离轴**：waves≥2 ∧ dom≥30 恰 3 命中=本案（2 波/33.2%/rw7/−0.0133）+`0x51d9e3`（10 波/32.9%/rw10/−0.0485 持续捆绑盘）+`0xfacf70`（同形状 2 波/30.4%/rw10/**+0.0195 唯一正票小额**），净 −0.042；下一档 dom25% 即小额（0x0a32f4 +0.010）；`repeatW≥6`（跨波复购钱包数）备选轴 6 命中净 −0.086 但 2 正票（+0.033/+0.0195）——按用户口径（波数∧占比）取 G4 形状。**与 G3 互补不重叠**：T177 案 0x6510（单块 10 户）waves=1 → G4 不重复拦；单波高占比（0x645886 dom79.5% waves=1 +0.037/0x426c0a 47.4% +0.011）不在两波口袋内知情放行——单簇域归 G3（≥10）与 G1（3~9 可冷却）分层。**验证**：单测 `_test_launch_bundle_factors` Z 段 11 断言（案源形状回放 waves=2 dom=100→63.8 精确值/**首买簇键看不见第二波反证** launchBundleClusterSize=7/有机低占比放行/尘线/4+1 尘下不算波/出窗冻结第三波不计/乱序收敛/router 归一/门串六形状含 null 宁拦/deploy 逐字锁/白名单+探针）138/0；案源真实 ticks 对照扫描独立复算 waves=2 dom=33.2%（t+7s 两波已成形=fire 时刻即拦）。FactorBuilder 快照两键透传+fa_factors 键集白名单（153→157 与 T179 同车）。**部署**：与 T179 同车 commit 401197fb（并行会话主笔同车提交+push+182 同步），库 `signal-source-ladder-v1` v30→v31（182 已 --commit，updated 2026-11-18T09:35:50Z）；对拍=两跑：**bt-v149（177eb99e，v31 全腿）作废留档**——库腿不携带 `cards` 字段（回测口径 cards:4 是引用实验侧加的，2026-11-07 卡牌形状裁定），整腿替换丢失 → 全部买腿退化 1 卡 0.05B/笔、共同面收益整体 ~4x 缩水的机械伪影（⚠克隆整腿换库快照必须逐腿补 cards:4，与 trading_mode 陷阱同族）；**bt-v150（8ebaccce，库 v32 腿+cards:4 修正）成立**：125 票 Σpnl **+2.2102** vs 基底 203 票 +1.9059=**净增 +0.3043**（票数 −78）；分解=拦截面 83 票 −0.6305 全避（**G5 crew 面 47 票止血 +0.5348**✓ 与预扫 −0.42~−0.54 兑现；非 crew 36 票净 −0.0957=误伤 6 正票 Σ+0.7036〔大头 0x4678 +0.4108/0xaf55 +0.1955 归因 T173 豁免线 <0→<−10 已知代价域，非本轮门——G3/G4/G6 全不达线实证〕vs 止血 30 负票 Σ−0.7993）+新买 5 票 −0.1363+共同面 120 票 drift −0.19（Jev 方差+famous roster v10 一址差异，108/120 首买同时刻=门链未扰动共同入场点）。引用实验换车 clone 即得。**知情取舍留档**：0xfacf70 +0.0195 同形状票被拦（识别型立法接受，T177 0xc2b6 同例）；低占比两波票（dom<30）全放行未拦——若将来「低占比多波」成为系统性代价再议 repeatW 轴。

**T180 首两波大部队×高占比绝对 veto——ladder v32 G6 零新键（2026-11-18 bt-v147-af1-36h-win1012 `9b31baf4` 复盘，token `0x17b09420d03be61401cdfaf57160b3e6f8737777`（flap，2026-10-12 窗，成交 −0.0218/−10.9%），用户裁定原话「这个：……signals#token=0x17b09420…第二个区块，直接挤进去八个购买，这种也是太明显的作弊异常，看一下，控住是否合理，怎么控」）**：**案源时间线（逐笔对齐）**：t+0s 首块单鲸 `0x3c2f0294…` 买 0.50B → **t+1s 第二块（相邻 blk127175883+884 同秒）8 钱包挤入 1.26B**——5 户 0.178~0.208 等额带（0.1861×2 逐位全等）+2 户 0.0995+1 户 0.0498 → 捆绑组+鲸合计占出生窗买入 ~76% → t+41s **鲸全清 0.67B（+34% 离场）** → 组员 82~122s 分散退出 + t+104s 第二波 0.099 等额带 6 户（出生窗外）→ 死盘 → **fire t+298s**（buy_3_4 腿；前四信号被 AF1 reject_low/FP 拒）→ cheat healthy → 买入 −10.9%。**现行全链拦不住的实证**：G1 首两波门被 `tokenAgeSec>60` 年龄放行——launchFirstWaveWallets=9（f0=1 鲸+同秒 8 户全入 2s 波窗）是出生窗冻结的 token 属性但 G1 只管前 60s；G3 clu=5<10（5+3 相邻块拆开）；G4 waves=1（884 块 3 户<5 不成波）；T179 G5 名单无此组。**立法评估（用户问「控住是否合理」）**：wave≥8 **单轴不可控**——三窗实证 bt-v147 17 命中净 **+0.416**（da405bd0 wave13 **+0.2538**/86a6d63d wave9 +0.1592/eaa64479 wave10 +0.0844 赢家在内）、bt-v141 6 命中 +0.051、bt-v134 10 命中 +0.065——8~21 钱包 2s 挤入在有机热门盘常见（各窗 6~9% 票面），纯人头 veto=胜率型过滤门否证族同款切胖子；**占比轴才分离**：`wave≥8 ∧ dom≥30` 三窗（436 票）命中=本案 −0.0218（救回）+facf70（G4 已拦冗余）+0x6510（G3 已拦冗余）+0x384fef57（bt-v134，wave=21/dom37.8/**+0.0034 近零**知情——21 钱包挤入比本案更极端，识别型拦截 T177 0xc2b6 同例）+bt-v141 零命中零代价。**结论=控住合理**，且**零新 FA 键**：G6=`AND (launchFirstWaveWallets < 8 OR launchBuyBundleDominancePct < 30)`——两键均现行（T150 wave 键/T178 占比键），纯条件串改动。**分层收口**：G1 wave 3~7=可冷却域（60s 放行）/G6 8+∧dom≥30=永久 veto/G3 单块簇 ≥10=永久；绝对 veto 无年龄放行无破发豁免、被挡不消耗 maxTriggers（T177/T178 同形）。8=用户口径的第二块 8 户。**验证**：单测 `_test_launch_bundle_factors` AA 段 11 断言（案源 wave=9/f0=1/dom=41.5 精确值/**clu=5∧waves=1 现行全链拦不住实证**/有机 wave12∧dom0 放行/边界 wave7 dom79 放〔0x645886 +0.037 知情——单簇小部队归 G1 冷却域〕/wave8 dom26.5 放〔ebbe7af1 +0.0726〕/wave21 dom37.8 拒/null 宁拦/deploy 逐字锁/零新键回归锁）149/0；cheat_crew_roster 版本锁随 v32 同步 16/16。**部署**：commit 653ee17a，库 v31→**v32**（182 已部署 14/14 腿含 G6，2026-11-18T09:59Z）；引用实验换车 clone 即得。**顺手修**：T178 台账补录时 heredoc 定界符污染尾部两行已清。

**T180 二修·迁移因子过滤模块（同日，用户裁定原话「这个阻挡没问题，放到因子过滤模块吧，不要放到信号触发模块了」）**：G6 自 ladder v32 条件串**整段撤出**（库 v33=尾门回 G1~G5，G4/G5 不动），迁至**因子购买前检查门 FP17 `launch_squad_dominance` 臂**（`src/market-analysis/factor-pre-buy-check.js`，置 FP 臂链首=结构指纹域先于 cd400 族；灰度随 `fourmemeWs.buyPointCheck.factorCheck.enabled`）。**判定线不变**（wave≥8 ∧ dom≥30）；载体换 buy-point-snapshot 新锚 `buyDerived.launchSquad{waveWallets,domPct}`——FA launch 键 snapshot 镜像（waveWallets=T150 launchFirstWaveWallets 口径：f0+首块后 2s 全部块尘线**首买**钱包；domPct=T178 launchBuyBundleDominancePct 口径：≥5 尘线钱包同块买入块〔raw 含复购〕合计÷出生窗总买入；尘线 0.015/wallet=行 sender||trader router 归一为 1/null block 不入块聚——全同 FA）。**容错方向**：截窗未覆盖出生段（firstDt>90）或窗内零买 → launchSquad=null 不评放行（拒方向证据缺席不拒=FP 模块惯例；防分母截断虚高 domPct 误拒）。gates 新门行「T180·首两波大部队×高占比」（signals 页②因子检查卡直显 wave/dom 值）。**跨层对拍**：案源夹具 FA 键与 snapshot 锚同值（wave=9/dom=41.5）。单测三件：`_test_factor_prebuy_check` T 段 8 断言（案源拒/有机放/边界 7-放 8∧29.9-放 21∧37.8-拒/null 放/gates/迁出锁）+`_test_buy_point_lib` T 组 6 断言（锚计算=FA 同值/有机 12∧0/不覆盖 null/尘线 0∧0/零买 null）+`_test_launch_bundle_factors` AA 段改迁移指针（FA 键事实+迁出锁）。commit d29af82f；库 v32→**v33** 182 已部署（G6 残留 0 腿/G4 G5 各 14/14）；FP 版本随后被并行 T182 叠至 FP18（本臂不变在位）。**语义变化留档**：ladder 条件层=被挡不消耗 maxTriggers（触发前拦）；FP 层=消耗一次触发后走因子门拒（signal 落库留 factorCheck 轨迹）——拒因从条件恒假变为 `factor_gate_launch_squad_dominance` 域信号行，生产灰度未开 factorCheck 时本臂不生效（用户知情裁定）。

**T181/FP16 大周期 burst 残局拦截臂（2026-11-18 bt-v147-af1-36h-win1012 `9b31baf4` 复盘，token 瓦尔哈 `0x5fb747c626da99bf83b01ac367832de3fb3e7777`（flap·BNB 盘），用户裁定原话「按照我们的理念，已经走过一轮比较大生命周期的代币，不买 burst」+「这个上涨应该是超过一倍了，交易量应该也够，看看为何没有拦住」）**：**案源生命周期**：18.6min 走完主周期——t+96s ATH **+138.2%**（BP 地板锚口径；vs flap 常量 +113%）→ t+120s 砸回 +34% → 一路阴跌（t+761s 起）→ **静默 343s** → t+1103s 起 14s burst 波（12 笔买 0.70B/5 笔卖 0.55B，仅 5 钱包）→ t+1117s P13（RL15 类 `buy_12_13`）触发买入 0.2B → **95s 零足额成交 stallClose(40s) 逃生 +0.0075B（+3.8%）**→ 之后归零路（27.7h 后最低 vs 常量 −14.5%）；全史总量 17.63B（买 9.63/卖 9.36）/57 买入钱包/182 ticks。**为何没拦（四层同时被同一形状溶解）**：①**T139 滚动地板溶解价格门**——一路阴跌票滚动最低≡现价 → launch 地板随现价下移 → FA `currentVsLaunchPct=0` 恒过任何价格门（RL15 `<=20` 形同虚设，量门靠历史累计恒真）；②**FP5 尾声门差一口气**——四证据中三全中（ath 138.2≥100 ✓/win120 吞吐 0.63<1 ✓/前 90s 延伸买 0B<0.1 ✓/minVs 0%≤3% ✓）唯总额 17.63<20B 差 2.37B；CD401 簇卖占 44.6%≥30 ✓ 卖额 0.5549≥0.3 ✓ 但 sbw 机械化代理线中位尘埃腿不成立（波内钱包中位 0.1 级≥0.05 尘埃线——大周期票的 burst 波可以有非尘埃钱包，正是 CD401 放过本案的原因）；③**AF1 act=high∧sbw=burst → high_skip 跳过 cheat**（burst 波 12 笔拉起临近密度 2.51B/min；就算真跑 cheat，act=high 档 CD379 豁免也放）；④**BP 全过**（盘型 none——0.2 级买方 ×14/0.3 级 ×7 在场不落②；entry_shape normal_dip——BP74 第一步反弹两件套 chg5 +4.07 转正；act 题第五档 burst 不拦 BP54；位置门 26.6≤28.5）。**结构性根因：现行体系无任何一层以「生命周期已完成」为输入**——价格门看现价（被地板锚溶解）、FP5 看总额 20B（差一点）、burst 相关通道全部是放行方向的豁免链。**立法（FP16，`factor-pre-buy-check.js` 臂链 burst_weak 后）**：`armLifecycleBurstResidual` 三腿联立——`athVsLaunchPct >= 100`（用户原话「涨超一倍」）∧ `totalVolumeBnb >= 15`（本案 17.63 锚定，FP5 的 20 线拦不住本案）∧ burst 结构在场（`burstLastGapSec >= 30` CD406 BURST_STALL_GAP_SEC 同线 ∧ `burstSecSinceWaveEnd <= 60` 波贴近锚 SBW_PROXY 同线 ∧ `burstWaveSegBuyBnb >= 0.3` CD402 波质量线同线——即 CD401 结构前提**去掉中位尘埃腿**）→ 拒 `lifecycle_burst_residual`；**深破豁免 `launchMinVsFloorPct < -10`**（G1 五连收线同线，用户选定）——null 语义：拒方向证据缺席不拒、豁免证据缺席不豁免。**保护面对拍（三层各司其职，全 182/本地真实 ticks 锚窗回放）**：ASTER `0x31e2…7777` 全史 12.38B<15 → **总量腿天然保护**；28ad `0x28ad…4444` 全史 59.37B/15x 但 **12 条 executed 信号（全部 07:15:58 同锚）锚窗内仅 ath 58.2%/总 4.54B——大周期段早已滑出 pullLimit 3000 锚窗 → ath/量腿天然放行**（「慢重启」形状）；深破豁免保护面=快速深破重启票（大周期仍在窗内+破位 >10pp=换手彻底，ASTER 同语义快版）。**本案端到端回放**：锚窗真实快照 `minVsFloor=-1.22%`（浅破不豁免）→ **FP16 HIT 拦截** ✓（与生产 BP 锚 ath 138.2/总 17.6282/波买 0.6905/波卖占 44.6 逐位一致=回放链路 bit-identical）。**同窗对照（bt-v147 全部 203 executed BUY 信号回放）**：拦 2/放行 201/err 0——第二命中 Mia Vicky `0x04794f99…7777`（ath 259.7/总 18.12/minVsFloor −7.28 浅破/静默 179s/波买 0.69）为同形状票（买入后断流 stallClose 逃生 +0.0025）；两张拦截面均为「断流逃生微赚」形状（与本案同族——运气好微赚运气差全亏的流动性赌博），立法依据=形状识别非窗口 EV；17 张「大周期在窗」（ath≥100∧总≥15）票因静默段 null（无 burst 结构）正确放行=「不买 burst」语义精确不误伤持续活跃票；贴线票 `0x0a32f476…`（波买 0.2989<0.3）放行。**顺带修复（CD412 投影链同族缺陷）**：`buyDerived.launchMinVsFloorPct` 键此前**恒缺席**（FP 门 snapshot 不合并 FA 因子，CD412 破发豁免腿 `bd.launchMinVsFloorPct <= 0` 自立法读恒 undefined 静默失效——方向=更拦安全但违背立法意图，CD405 案「投影链五点教训」第六例）——本批在 buy-point-snapshot 产**锚窗版键**：分子=锚窗全量最低可靠价（截窗长票窗内 min≥全史 min=只偏高不冒充，T134 同约定）、分母=min(平台常量, 首笔 BUY 可靠价)（T142 语义：刻意不含滚动最低；低开票 minRel≤首买恒成立 → v≤0，=0 为首笔即最低从未破位不豁免严格 <0）、首买不在窗内分母退化常量、无常量平台 null。**版本**：FACTOR_PREBUY_VERSION FP15→FP16。**单测**：`_test_factor_prebuy_check.cjs` 156/0（R 段 8 条=本案形状/深破边界 −10.01 放 −10 拦/豁免证据缺席照拦/ath 99.9 与总额 14.99 反例/burst 结构四反例/主入口挂载/gates 展示/CD412 豁免腿修复四态；S 段 5 条=锚窗版键浅破/深破/gang null/低开票 floor=首买价/端到端真实回放锚定双票）+ buy_point_lib 555/buy_point_check_service 41（版本断言同步）全绿。**部署**：引擎代码级（实验级灰度 `fourmemeWs.buyPointCheck.factorCheck.enabled`，bt-v145 起回测已开=下轮同窗回测自然生效）；CD412 豁免腿同批激活。

**T182/FP18 尾部接刀臂（2026-11-18，bt-v147 0x51d9e360…7777「选择」案触发的研究立法——两轮工作：卖侧否证+买侧分离）**

**第一轮（卖出侧否证，不立法）**：用户案 0x51d9（flap，ATH+269% 回落 -73%，launch+17% 买入，买后峰 +2.3%，136s stallClose -24.2%）提直觉「活跃很久+深跌+性价比位买入应配不同卖出策略（见好就收/不涨快卖/不宜久持）」。5 实验 428 买点六模拟全否证：尾部组（活跃 ∧ curVs≤28.5）TP8 单点 -6.3% / TP8_half -12.4% / TO60 -9.5% / 极速止损-8%@45s +5.7%——全输现状（B 组 +9.55%）；根因=尾部买本质是**深 V 反弹期权**（赔付端 86a6d63d 45s -16%→462s +399%/da405bd0 +126.9% 被快卖砍掉）；「持有太久」执行层不存在（负票现状出局 p50=137s，stallClose 已内建快撤）。亏损根源=**买入侧**：负票（mx<3，25/72）买后从未起涨，任何卖法救不了。留档 memory `tail-low-entry-sell-side-not-viable`；⚠工具坑=回测 trades executed_at 是墙钟、created_at 才是虚拟时钟。

**第二轮（买入侧分离研究→本臂立法）**：起涨/死盘事前因子 3/3 跨窗分离（v141/v142/v147）——买前 5s 动量（死盘 p50=0.0% vs 起涨 +2.9%）/riseSpeed（7.9 vs 3.5）/对手方重叠率（0.70 vs 0.77）；rsi14Sec 单因子最强但不稳（v141 反向）弃。**域限定是灵魂**：对照组（早期/薄量票）同 chg5<-5 接刀全量 epΣ=**+295.7 肥尾在场**（dae106 +88/40efb3 +86 深针=入场机会）——去域腿做全票通用门=砍早期肥尾（act-heat/volume-threshold 胜率否证族镜像）。双腿刀排插针：chg30≥-5 企稳的瞬间深针=V 型反弹票（dae106 chg5=-13.1/chg30=-1.7→ep+88）刻意放行。bt-v149（ladder v31 同窗复验）三重方向复现。

**判据（buyDerived 现成键，零新锚）**：域（athVsLaunchPct ≥+40「拉高过」∧ currentVsLaunchPct ≤+28.5「回到触发线内」）∧ 刀（chg5Pct <-5「5s 急跌」∧ chg30Pct <-5「30s 同向=崩塌进行时非插针」）→ 拒 `tail_dip_knife`。null 容缺不拦（T143 哲学）。

**验证**：428 买点 buildBuyPointSnapshot 重放（复刻 _pullTicksDb 单列 block_time 形状——双列 ORDER BY block_number 在 182 弃索引超时）：双腿命中 43 票（尾部 8 Σ-136/E 组 35 Σ-140）epΣ=**-276pp 全负**、正票仅 7 张 +159.8pp 知情代价（最大 935d1464 +57.6 chg5=-21/chg30=-34.5 深崩中真反弹）；**端到端对拍零差异**（真 evaluateFactorPreBuy 43=研究谓词 43，仅谓词=仅真函数=0）。阈值面稳健（chg5<0∧rise≥0 全变体 epΣ -130~-186 全负）。

**落地**：factor-pre-buy-check.js FP18（并行 T180 二修已把版本断言预同步 FP18 让位；臂序 armLifecycleBurstResidual 后）+gates 门行「T182·尾部接刀」（信号页②因子检查卡）+单测 U 段 10 断言（案源 0x4e2d2891 真实回放值/d域外两放/插针放/边界 -5.0 恰线上不拦/深崩 6dcc/四键 null 容缺/gates 门行/版本锁）174/0+check_service 41+buy_point_lib 561 全绿；灰度随 `fourmemeWs.buyPointCheck.factorCheck.enabled`（生产未开，与 T180/T181 同状态待统一放行）。与 BP59「急跌进行时」轴同语义不同载体——BP 判型方差/BP74 买力豁免放行的面由本纯代码臂兜住。研究脚本 182 `scripts/tmp-tail-entry-sell-study*.cjs`+`tmp-tail-fp*.cjs`（1~10 段+复验+校准+终验）。

**T184 聪明钱涌入状态机+smart-inflow-relay v1 独立回测（2026-11-18，用户两假设连环立法：①famous 分类提案（同日否证留档）②「famous/聪明钱连续涌入互相接盘=好信号」——本文）**

**引子（bt-v150 两误伤案）**：`0xa38b2d94…7777`（FP3 两拒，拒后 +461%）/`0xe7b177aa…7777`（BP 门+FP3 dumping 拒，拒后 +621%）——收割型 famous 快闪砸出全被外部流量接力接住。FP 族拦截面同窗 61 票 58 负中位 -19.4%（整体方向正确），两案=3/61 右侧尾部但肉量（+2.03B）盖过 58 张总止损（-2.61B）。

**famous 分类提案否证（用户提案「短持砸盘型照拦、不砸盘长持型豁免持仓」）**：182 全行为画像（实体=首笔 ≥0.05B、快闪=全清∧首买→末卖 ≤120s）——roster v10 35 址=**19 harvester+4 mixed+10 insufficient+0 holder**，头部中位持有 9~46s（0xa83b 87 票 rate 0.97 medHold 9s；两案触发者 0x3472 6 清仓全快闪）；roster 收录标准（GMGN kol 前排∪点名）天然全是高频 KOL，**名单不存在长持型=分类零作用面**。留档 memory `famous-classify-proposal-rejected`。

**涌入信号研究（用户假设验证）**：实体=名单钱包首笔 ≥0.05B 买入（同块∧金额差<1% 镜像并簇）；事件=600s 窗内 ≥3 实体 strict 接力（相邻首买价 ≥前者×0.98）∧ 链额 ≤5B（>10B 机器对倒桶正率 0% 排除）；每票首事件、事件秒入场。bt-v150 36h 窗三宇宙：famous-only 50 票六参数组全正 +1.2~1.7B / SM-only（smartmoney-accum 158 址）51 票 +1.57B / **UNION 191 址 140 票 60s∧SL20% +3.06B（胜率 39%）——mixed 互接链 106 票 +2.16B=主体贡献**（跨类接力链使事件数远超两名单之和，用户「互相接盘」直觉核心形状）。形状=快进吃脉冲：peak 中位 +43~58%、峰时 p50 仅 29~34s、last 中位 -45%（须快出不能持有）；事件价 vs 首价 p50 +189% 天然中高位与 ladder ≤28.5 域不相交（用户「不适合低价区」实证，atVs<100% 桶 3 票全负）。⚠smartmoney 名单 11-17 起累积用于 10 月窗有前视风险。

**FA 落地（T184 三键）**：参数六枚（inflowMinFirstBnb 0.05/inflowWindowMs 600000/inflowPriceTol 0.02/inflowMaxChainBnb 5/inflowReadyHoldMs 60000/inflowMirrorAmtTol 0.01，factorParams 可覆盖）；状态机 `_noteSmartInflow`/`_evalInflowEvent`——实体表 per token（wallet→{ts,blk,price,amt,members}），镜像并入首见实体（链额相加）、事件 write-once 锁存+chainSize/chainBnb 快照；写点双段（价格段挂 **chainLate 域外**——实体发现用行价不依赖价格可靠链，迟到行照建实体，T133/T137/T183 在价格可靠块内被迟到跳过=刻意不同位；补跑段 smartBotEligible defer 防双计）；发射 `smartInflowReady`（事件后 60s 保持窗，now=buildFactorMap 入参）/`smartInflowChainSize`/`smartInflowChainBnb`（null=无事件）。单测 `_test_smart_inflow_factors` 26 断言+fourmeme_fa_factors 键集白名单 157→160。

**bt-v151 独立回测（f7f21986，用户指令「单独回测不与当前策略混淆」）**：bt-v150 同窗同 maxTickRows、策略整体替换——买腿 `smartInflowReady == 1`（cards:1、buyPhase:first）+卖腿 `realHoldDuration >= 60` 全清 bypass+止损 -20%/扫描 10s、perCardBNB 0.2、门链全删（cheat/BP/factorCheck/stallClose）=研究模拟口径纯净复现。**结果：151 票成交 +2.1607 BNB（胜率 39.07%，59 胜 91 负）**——与模拟 +3.06B 差额=入场时刻偏移（debounce 200ms+节流 3s 冷却的次 tick 价追高）+止损滑点+多 11 票；胜率与研究 39% 完全一致；top 票=研究大肉精确兑现（0x390b 巨鲸 +0.47B/0x9ea1 狮子 +0.39B/0xf6c0 +0.34B）。同窗对照：现行 ladder 体系 bt-v150 +2.21B（203 票）——备选策略单窗战绩与整个 ladder 相当。

**余留**：跨窗验证（换 2~3 窗+smartmoney 名单 as-of 截断）是入法前置；live 执行滑点未计；事件票与 FP 族门冲突（立腿需独立门链或豁免）。memory `fam-inflow-relay-signal-study`。**专题全档=`docs/聪明钱涌入信号专题台账.md`（SI-1~SI-4 编号，含研究判据全文/三宇宙证据/实现档案/回测对照——本条为压缩版）**。

**T185 peak-protect-exit 确认窗 + recoveryHold 低位回涨臂（2026-11-18；案源 bt-v153 `d3453504-03d5-480c-89e0-483db930361c` token `0x89aa0e56ed746727f53e8bc720b747487e4e7777`；用户裁定原话「这个 peakProfitPct >= 80 AND drawdownFromHighestSinceLastBuy <= -35 卖出腿需要加 debounce」+「debounce 确认后，卖出条件也要调整一下，如果是暴跌后价格低（买入价格区间，或者略高）且正在回涨（也就是说这是我们的买入策略要买的点位），就拒绝卖出。可以在卖出因子过滤中增加一个过滤」）**：

- **案形取证（bt-v153 signals 页+tick 级重放）**：20:18:02 买入（P1·首买）→ 20:18:49~59 拉到峰（tick 级峰 9.84e-9，fire 价起算 peakProfitPct≈+97%）→ **20:19:39~42 四秒内 6 笔 0.066~0.237 BNB 卖单把价格从峰 -21% 砸到 -44%**（dd 首穿 -35 在 20:19:41）→ bypass 立即全清卖在谷底区（profitPercent +20.25，卖价≈5.6e-9=-43% vs 峰）→ **20:20:00 起 V 反（dd 回升过 -35 线用时 18.5s）**，2 分钟后 +211%（卖价 2.35 倍）。7cat 案（拱形 v2-A 立法动机）同族：闪砸 V 反被 bypass 卖在半山腰。
- **裁定 1（debounce 档位二选一，用户选默认窗）**：3.5s+5tick 默认确认窗（bypass→false，与现行全部卖腿一致）；30s 腿级窗被否——知情面=本案 18.5s 恢复默认窗防不住（fire 重评时 dd≈-44 仍真照卖、卖价还略差 8~10%），默认窗只防秒级插针（dd 穿 -35 一两秒弹回）；用户知情选择先小步走。
- **裁定 2（recoveryHold=T157 因子卖出过滤门第三臂）**：debounce 确认（fire 重评）时刻「暴跌后价格已回低位且正在回涨=买入策略要买的点位」→ 拒绝卖出。三腿联立：`peakProfitPct >= 80`（高浮盈武装在场=「暴跌后」操作化，peak-protect-exit 武装门同线）∧ `currentVsLaunchPct <= 40`（买入区间 28.5+「略高」=near_launch 上界 40 同线，含破发）∧ `chg5Pct > 0`（正在回涨）→ rule='recovery_hold' 拦截。**独立管辖**（不依赖 T157c pp≥100 门：深回撤卖出 pp 常 <100〔本案 +20.25〕，挂 pp 管辖永不生效）；null 三形状（peak/curVs/chg5 任一缺席）fail-open 放行（宁卖不冒充买点，与 T157 不锁死卖出同向）；recoveryHold.enabled=false 一键回滚 T183 形态；留痕序 famous>smart>recovery。挂点=两引擎 `_evaluateSellPath`（首评，拦截=清 pending 不进确认窗）+`_reconfirmAndSell`（fire 重评）天然继承——拦截=视同腿未触发，回涨结束（chg5≤0）或 dd 恢复后重新首真起算，行为=「回涨期间不卖」。
- **FA 新键三枚（chg5Pct/chg10Pct/chg30Pct）**：可靠价短窗动量载体——`_relPriceTrend` 时序 {ts,price}（priceReliable 链内 push：chainLate/outlier/尘不进=链序无乱序；defer 只迟 wallet 段不受影响；`_pruneRelPriceTrend` 摊销裁剪 2×65s 窗 _pruneBundleEvents 同款）；口径与 BP snapshot chgOf 逐字同源（末可靠价 vs W 秒前最近可靠价，窗内无更早价自序列首价起算）；**cutoff 基准=序列末 ts 非 now**（断流票动量冻结在末 tick=无新证据不冒充「正在回涨」）；空序列 null fail-closed。chg5Pct=recoveryHold 主判据、chg10Pct/chg30Pct 纯观察落 metadata（阈值待触发分布裁定）；FactorBuilder 快照白名单三键透传（不落库即丢）。
- **部署**：库 peak-protect-exit **v2**（bypassDebounce false+description 追记）；实验级 `fourmemeWs.factorSellFilter.recoveryHold`（缺省全默认开：80/40/0；flap/gang 经 _mergedWsConfig 同键；回测 wsSection 同键）。**已建实验 config=copy-in 快照不受库更新影响——后续克隆模板须换库腿（或克隆脚本替换）**。
- **单测**：`_test_factor_sell_filter` L 段 30 断言（L1-L30：立法案帧独立管辖/pp<100 仍拦/三腿逐一拆边界 79/40/40.1/0/-0.5/null×3/famous>smart>recovery 留痕序/enabled:false 回滚/阈值覆盖含负 minChg5Pct 宽松档/归一化六防线/引擎包装落行+日志）；`_test_fourmeme_fa_factors` T185 段 8 断言（chg5/10/30 手算精确值/尘 tick 不进链反证〔-17.43 vs 10 分离〕/断流冻结不随 now 漂移/空 token null/摊销裁剪 300 tick 后真值）+键集白名单 +3 键；`_test_sell_debounce_mechanisms`/`_test_current_vs_launch_factor`/`_test_signal_metadata_cache` 回归全绿。

**T183a+T186 因子卖出过滤门：AST 签名管辖修复 + pumpArmHold 泵失衡臂默认拦截（2026-11-18 深夜；案源=bt-v153 同基底 d3453504 三连环误伤案——用户报票 `0x2f17249e…7777` 熊二〔「卖出前刚有一个聪明钱买入，这应该被过滤的吧」〕+`0x7fce36b5…7777` BIBI〔「价格提升是自然形成的，不是作弊流」+「BIBI 也应该拦住卖出」〕+`0x40efb3d5…7777` 狸花猫〔「这个 case 有临近的 famous 买入」〕；裁定原话「先这样吧，这一臂卖出默认过滤掉，等我找到应该卖出的作弊票，我再提供过来构建信号通过的策略，没有的话，这一臂就相当于废了好了😂」；commit f2548323）**：

- **T183a 修复（AST 签名管辖从未生效）**：StrategyEngine `loadStrategies` 构建腿对象时 `condition` 字段放的是 `parseCondition()` 的 **AST 对象**（非字符串）→ T183 首版签名管辖检查 `typeof leg.condition === 'string'` 在引擎实跑中**恒 false** → pump 臂签名管辖（pp<100 域）自部署起从未生效。证据链：①d345 六笔 P5 卖出全部漏拦（熊二卖出帧 `sinceLastSmartBigBuySec=2`/狸花猫 `sinceLastFamousBigBuySec=29`——判定条件齐备必拦却 executed）；②同进程 Tiltpad（pp=148）/황비（pp=101~190）拦截成功=pp 管辖分支工作正常，反证死路恰在签名分支；③182 纯函数喂同帧数据判定 blocked=true——排除代码版本问题；④T183 当时「端到端重放精确兑现」用手构**字符串腿**重放=引擎装载形状（AST）从未被测试覆盖的盲区。修复=loadStrategies 腿对象保留原始条件串 **`conditionText`** + factor-sell-filter `legConditionText()` 双形状兼容（字符串腿/AST 腿；AST 无 conditionText=不管辖 fail-open，修复前引擎形状事故反证锁定）。
- **T186 pumpArmHold（泵失衡家族腿默认全拦）**：`factorSellFilter.pumpArmHold`（缺省**开**；`{enabled:false}` 回滚 T183 形态）——pump 臂签名管辖成立即拦 `rule='pump_arm_hold'`（臂级默认=主因留痕，优先于 famous/smart 证据型留痕），**无需 HOLD 证据**。立法依据：d345 六笔+bt-v150 同窗九笔 P5 触发**全部 pp<100**（34.6~86）且卖后 15min 峰全正（+7%~+479%，六票合计 +1424pp）=触发面 100% 误伤；T168 复盘（fa99 案）已发现十一实验 5 次触发 4/5 卖早 0/5 避险、v70 时代机器推盘对象已被买侧门链前置拦截、触发面变质为健康票首波拉升——臂本意的「应该卖出」案例当前为零。放行判据（真作弊票「应该卖出」的信号特征）**待用户提供案例后立法扩键**（归一化未知键拒绝防线已立）。
- **三段对拍（182，同窗同配置 bit 不动链式克隆）**：d345（bug 基线）**+2.41%** → d345a（a76a1c82，T183a 修复）**+4.20%**（熊二 P5→smart_hold 拦后持到毕业全清；狸花猫 P5→famous_hold 拦后 P7 晚 2.5min 卖）→ d345b（c73b62be，T186 默认拦）**+4.95%**（pump_arm_hold 拦 12 次：六目标票+Live/Ritual 等全拦，BIBI/BNCBSI/熊翠花/大美四笔零 HOLD 证据误卖全部兑现用户裁定）。注意 d345b 各票 fire 帧 pp 与基线略异（首拦后下一 tick 重评，评估时点位移）=拦截=视同腿未触发的既定语义。
- **部署链**：本地修复+单测 → scp 两文件 182 手动部署（factor-sell-filter/StrategyEngine；recoveryHold 因 182 FA 无 chg5Pct 键恒 fail-open 零行为安全）→ d345a/d345b 对拍 → commit f2548323 push → 182 scp 副本与 origin 零差异确认后 checkout+pull 到位（终验 BIBI 帧 pump_arm_hold 拦截）。
- **单测**：`_test_factor_sell_filter` 167→**180**——M 段 T183a 8 条（AST 腿无 conditionText 事故反证〔修复前引擎形状=漏拦根源〕/AST+conditionText 签名命中/熊二帧 smart_hold/狸花猫帧 famous_hold/**真实 loadStrategies 装载腿形状端到端锁定**/evaluate 返回腿引擎实跑链路）；N 段 T186 13 条（BIBI 帧 pp=80.9 零 HOLD 证据默认拦/info.pumpArmHoldEnabled/pp≥100 域同拦/famous 在场留痕 pump_arm_hold 主因优先/非 pump 腿 pp<100 放行不变/非 pump 腿 pp≥100 smart 臂照旧/enabled:false 回滚/AST 腿端到端/归一化五防线〔省略=开、显式 false、非 bool 拒、未知键拒、装载腿端到端〕）；J/M 段块内 const CFG 遮蔽为 T183 回滚形态保历史断言语义。StrategyEngine 消费面回归（sell_debounce/validate_legs/unknown_factor/signal_gate_engine/buy_phase_routing 等）全绿。

**T167c/FP19 FP10 豁免最短冷却：破发豁免须距 famous 末卖 ≥10s（2026-11-19；案源=c73b `c73b62be`（d345b 同窗克隆）信号页 0x6075e97a4553c71ec1ef1a5bb29200e184f17777 苏琳案，用户裁定链「famous已经离场后，跌到了买入区间，然后有一点承接。但是还是感觉非常危险，感觉这一类模式没有好票」→「改成10秒呢」→「28ad famous卖后是不是破发了？可以豁免，也应该豁免」→「那就 归零豁免+10秒冷却？」→「好，落吧」；commit db082845）**：

- **案形取证**：0x6075=famous 双镜像惯犯（`0xa83b73f5`=SI 案 roster 双主力同款 + `0x85b605b4`）t+10s 各买 0.2717B（合计 0.5434B，顺位 6/7）→ t+83s 双双清光（自卖比 1.065 残仓 0）→ 票 +154% 山顶砸落；买点 t+89s @+3.8%（距 famous 末卖 5s），末 10s「承接」仅散户 3 笔 0.0988B 对 4.9B 卖量；买后 0% 回升、40s 断流止损、10min 归零 +0.4%。门链 4 信号拦 3（P1#1 FP3 famous持重+CD400 / P1#2 T182 接刀 chg5=-14.3%+协同出货 / P3 **漏网**——「一点承接」6 秒内把 chg5 从 -14.3% 洗回 +0.16% 洗掉 T182 域、买侧回来 3 笔洗掉协同出货「买趋零」腿、承接 0.0988>0.05 洗掉 CD400 零承接）；famous 侧 FP11 极早前提双差一线（首买 @t+10s 差 <10 线/顺位 6 差 ≤5 线）、FP10 五腿全过被 **T167b 破发豁免**吃掉（破深 26.2%≥20）。
- **面验证否证两方向（182 `tmp-fp10-breach-anchor-scan{,2,3}.cjs`，21 个 factorCheck 开的回测实验、成交信号级口径+同窗克隆系去重）**：豁免面=破深≥20 放行面 10 张去重成交票（4 正 6 负 Σ**+1.30**，28ad +1.4261 主导，中位 -0.016）——「这类没有好票」不成立，期望为正靠尾部。**30s 线否证**：28ad 成交信号距锚仅 **16s**（清场隔归零 +0.9%+重启波 1.45B/14 笔，锚窗快照口径）——30s 误杀 +1.43 vs 止血 6 负 Σ-0.17；**新流量线否证**：0.93B/0.55B 新买的负票（f63f/ee83）与 0.08~0.13B 新买的正票（d23b/e15f）交叉无单调关系。28ad 完整还原：第一代 famous t+95/97s 清仓割肉 @+25~31% → 卖后盘面砸到 **+0.9% 基本归零**（清场以破发归零兑现）→ 重启波 → 买点 +27% → 最高 +1425.7%；第二代 famous（0x877af2/0xa7d4/**0xa83b** t+374s +1122% 追进）是重启后的新世代——豁免保第一代清场离场语义正确。
- **立法（用户三裁定）**：①10s 线（「改成10秒呢」）——距锚 4~16s 分布上 0x6075 型真空接刀 4 张（0~9s Σ-0.149）与 28ad 分界，净 +0.108；②不延长（14/15s 只多拦两张小负 -0.022 但距 28ad 仅 1~2s，dist 锚窗快照同型票浮动 2~3s 常见，误杀一张丢 +1.4 级尾部，刻意留 6s 余量）；③语义=T167b 豁免「famous 流量已清场」在末卖瞬间不成立——**末卖后数秒内的深破=砸落进行时**（famous 卖压直接砸出来的破发），豁免须 `lastSellToAnchorSec >= FAM_LOW_EXIT_EXEMPT_MIN_GAP_SEC(10)`。实现=FP10 消费点豁免判据加 cooled 腿 + gates 渲染 exempted 标注同构（≤10s 不标「→破发豁免」防审计误读）+ line 补「≥10s」+ **FACTOR_PREBUY_VERSION FP18→FP19**（判据收紧须可区分新旧运行）。
- **对拍（182 `tmp-t167c-fp19-parity.cjs` 成交锚重放，11/11 端到端全过）**：4 张真空接刀全拒（0x6075/0c90 由 FP10 新腿认领 dist 9/7；ee83/f73e 由更前 T182 臂认领 dist 9/6——else-if 互斥拒码归因不同但端到端同拒，真跑微反弹逃逸 T182 时 FP19 接住）；28ad 重放 dist=**19s**（余量比 v2 的 16s 更大）豁免保持；8baf(34s)/a035(15s) 照常放行；f63f(13s) 被 T182 顺带拦（漏网吧票意外止血 +0.015）；**c2af8c09 域外澄清**——重放自卖比 0.882<0.9 五腿缺一，v2 扫描四腿近似口径误分类为豁免票，实际非新腿误伤照常放行（误伤面比预估小 0.0035）。端到端账：拒 7 张（止血 5 负 -0.164+误伤 2 正 +0.037）= 净 **+0.127**。⚠重放锚（首笔成交 trade 时刻）vs 信号锚有 1~3s dist 漂移属口径差非缺陷。
- **单测**：`_test_factor_prebuy_check.cjs` 174→177——O15（0x6075 形状破深 28.8+距锚 5s→拒+gates 不标豁免）/O16（边界 10s 含豁免、9s 拦）/O17（28ad 16s 形状保持豁免+line 含 ≥10s）；版本断言四处 FP18→FP19。既有 O11-O14 豁免断言夹具距锚 17s 零翻动。buy_point_lib 567 全绿。
- **扫描口径坑留档**：gates 渲染「→破发豁免」标记不分域内外（距锚>120s 冷却完成行也带标）——域判据须自查五腿；pnl 必须归**成交信号**而非首域内信号；同窗克隆系（bt-v147~153+d345a/b/c 同 token 计 7 次）须去重否则 Σpnl 重复放大（v1 扫描 265 票「豁免面 +2.55」即重复计数伪值）。

**T167d/FP20 FP10 豁免换轨：末卖后在外流通谷值 ≤9%（2026-11-19；案源=T167c 同日二修——bt-v154 端到端暴露 10s 冷却线「多信号自愈」缺陷后用户两轮口径修正；裁定原话①「28ad famous卖后是不是破发了？可以豁免，也应该豁免」②「并不是持仓集中度，我的意思是，famous卖出后，还有多少筹码在外头（其他人可以用于砸盘的）」③「我认为应该是卖出后，最低的『老筹码残余』，也就是famous卖出后，最低的在外流通量还剩多少。如果没有多少了，代表抛压彻底清除，之后的流量算是新一波，所以就可以豁免」+补充「famous卖出行为后，买入之前」；commit 04aeafea+f556d0f1）**：

- **T167c 端到端否证（bt-v154 同窗克隆对拍）**：FP19 判定全程正确（0x6075 的 03:02:45/48 信号 dist 5/9s 被拒）但 4 秒后 03:02:52 信号 dist=13s≥10 豁免放行——**只推迟 4 秒未阻止成交**（pnl -0.0363→-0.0337）；0c90 同款。根因=dist 随时间单调增长（末卖固定、锚在走），signalGate 多信号序列必然等到 dist 过线，除非 10s 内信号耗尽/触发窗跑掉。端到端 FP19 净贡献≈+0.0008 噪声级；bt-v154 总差 -0.1057 全部来自并行改动（act_low/act_tail_flat/tail_dip_knife 拦 7 票 -0.027+新成交 2 票 -0.044+共同票漂移 -0.033）。
- **研究三部曲（182 tmp-t167c-chips-axis/supply-axis/supply-trough）**：①持仓集中度轴否证（用户裁定「并不是持仓集中度」——28ad 三大户 76% 集中 vs 0x6075 散持 27 钱包，方向反直觉且样本 2 不可分）；②老筹码残余轴（legacy=末卖前在场∩仍持有，0x6075 18.4%/28ad 2.0%）面验证 ≤8% 三正/10.8% 起交错 4 正 5 负——分离不干净；③**在外流通谷值轴（用户口径三修定稿）**=末卖后→买点前 Σ(BUY−SELL).tok 的最小值÷谷值时刻曲线累计流出×100：11 票排序 8baf 0.0（完全回池出清）/28ad 2.9/c2af 5.3/d23b 8.5 四张全正 Σ+1.469 vs 0x6075 10.0/e15f 11.7/f63f 11.7/f73e 11.9/ee83 18.5/0c90 19.0/a035 40.3（六负 Σ-0.171+e15f 一正误伤）——**9% 线（d23b 8.5 与 0x6075 10.0 gap 中点）净止血 +0.164、28ad 余量 3 倍**；8baf 在 legacy 轴误伤（13.1%）被谷值轴救回（完全出清=最强豁免证据）。
- **时序事实修正（28ad 完整还原）**：第一代 famous t+95/97s 清仓割肉 @+25~31% → **卖后**盘面砸到 +0.9% 基本归零（归零在最后一次卖出之后——famous 卖在半山腰非底部）→ 归零出清（谷值 2.9%）→ 重启波 1.25B/14 笔三钱包重建仓（在外筹码 92% 是末卖后新钱）→ 买点 +27% → 最高 +1425.7%；第二代 famous（0xa83b 惯犯 t+374s +1122% 追进）是重启后新世代。价格轴「破深」三口径漂移（锚窗 26.2/全段 71.9/现价较成本 93）实证用户「使用价格可能不太准」。
- **立法**：famousTraces 新直供键 `postSellTroughPct`（快照层逐 tick 维护 outFloating/circ，lastRelSell 起含同刻取最小；tok 缺失行计 0=谷值偏高 fail-closed 方向）；FP10 豁免换轨=破深≥20 ∧ 谷值≤`FAM_LOW_EXIT_TROUGH_EXEMPT_MAX_PCT(9)`（**T167c 10s 冷却线随退役**）；gates value 加「谷值X%」+豁免标注同构+line 更新；版本 **FP19→FP20**。**capped 窗 fail-closed 补丁（f556d0f1）**：生产 BP 门 tail 帽 3000+head 300，慢票锚窗中段被裁时累计起点失真（f63f/a035 重放实证 11.7→2.8/40.3→5.6 漂移）→ `snapshot.capped=true` 置 null 不豁免保持拦（宁拦不冒充）。
- **对拍（182 成交锚重放，生产 tail 口径）**：判定精确——0x6075 谷值 10% 拒 ✓/0c90 19% 拒 ✓/e15f 11.7% 拒 ✓/28ad 2.9+8baf 0.0+c2af 5.3+d23b 7.2 四张豁免全保 ✓。四张「预期失败」拆解：ee83=**域外**（bt-v147 成交锚五腿缺一，且重放被 tail_dip_knife 拒=端到端本就不会买）；f73e=谷值 0.1%（出清极彻底，按用户语义该豁免；T182 也在拦）；f63f/a035=「出清过+新流量自己失败」（-0.022 合计，老供给已清、失败归新流量——**语义内知情漏面**）。⚠重放锚（各实验成交时刻）与面验证锚（全实验首成交）不同票谷值读数会漂移——f63f 面验证 11.7%（c73b 系锚）vs bt-v147 锚 2.8%。
- **端到端三段对比（同窗 36h bit 不动链式克隆，dddbe79e=clone-experiment.cjs 首用）**：c73b 基线 +5.1915（107 票）→ bt-v154(FP19) +5.0858（102）→ **bt-v155(FP20) +5.4014（101）**——FP20 较 FP19 净增 **+0.3156**、较基线 +0.2099：少买 6 票全负/零 Σ-0.174 止血（**0x6075 -0.034/0c90 -0.040 精确未成交=立法主案兑现**+0x6a613344 -0.056/0xa8a9c37c -0.040/0xb7081f1a -0.005/0x9c694337 0）∧ 多买 5 票全正 Σ+0.131（0x76d14e55 +0.075 领头——门链多信号路径依赖：FP20 换轨后触发时点位移落在好买点）；e15f 未买（知情误伤 +0.007）；f63f/a035 语义内漏面本窗未触发成交。⚠bt-v155 日志无「回测完成」字样但 status=completed 4.5min——完成关键词监控口径坑留档。
- **单测**：FP 177/0（O15 0x6075 形状谷值 18.4 拒+标注同构/O16 边界 9.0 含 9.1 拒 null 拒/O17 28ad 2.9 豁免+line 含 ≤9%；FT 夹具默认 postSellTroughPct:5）；lib 570（A9 +T167d 手算 6.5% 精确值〔0.4e8/6.2e8 三行序列推演〕+null 形状+capped 形状）。

**T189 burst 承接冷盘两批卖出（2026-11-19；案源=bt-v156 信号页用户报票三连：`0x577c885d…7777` 重生之我在币安广场赚100个亿〔「这个也太极端了，感觉这么激烈的spike（burst）不会有好下场」〕+`0x583a37e3…7777` Burn N Burn+`0x6bd2cd2e…7777` 火星；十一轮假设验证后用户方案定稿，裁定原话链：①「burst 触发买入后，15 秒做一次判断，30 秒还可以再做一次」②「我的想法，不是30秒做确认，而是15秒已经明确的就卖了，30秒再补充一批」③「我怕30秒，有一些已经等不及，收割方已经收割喽」④「如果出现那种买入后冷盘，过长时间再有流量进入，这种就干脆接受误伤好了。大多数盈利盘不是这样的」）**：

- **三主案形状**：①577c=静默 90s 后孤立脉冲（2 秒 7 钱包 0.91B 拉 +31%，含同块捆绑 0.44B+等额对 0.1485×2），fire=波第 6 笔 @+24.89（t0 腿 buyVolumeBnb≥1 首达 tick 合法 fire），买后 4s 起纯卖砸回发行价、91s stallClose −19.9%；②583a=开盘即脉冲（age 34s 无静默段），fire @+20.04 后 2 秒 ATH+58%，12 笔纯卖零买砸死 −22.1%；③64f4=火星（burst5 波 9 钱包 0.6928B=**同块捆绑纯度 100%**，GMGN 30d 数据=同策略机器人副本农场：9 钱包买数 1346~1388/票数 1506~1532 差 <3%、金额刻意错开 0.0769/0.0770/0.0771 防同额检测），41s 基础档 stallClose 平手离场。链路漏点=cheat sbw=burst 豁免语义（CD397「沉积后爆发是好形状」放行自拉伪造 burst）/FP15 大户轴被捆绑大单短路（T174b 合并口径把 0.1485×2 等额对/0.15/0.177 自拉单算「大户认可」→ 577c 3 实体/64f4 1 实体≠0 联立不成立；**与 T174b M4GA 案裁定相抵是同一合并规则的两面，未动**）/actFront high_skip 跳过 cheat 整门（583a/64f4）/BP spike 桶无消费（BP68 退役+T156 删位置门后 spike 成无门区）。
- **前十一轮假设全否证（四窗 98 票=spike∪锚chg5≥25 成交票去重，pnlΣ+4.23/胜率 46%/Top3 占 67%/截尾彩票结构——亏损端被卖腿压在 −31% 内、利润全靠尾部，任何过滤器的判据噪声天然比止血面大一个量级）**：①涨幅 cap（35+ 桶是平均收益率最高组 +45.3%/中位+27.9%/胜率 60%；ba5e chg5=34.2→+338.6/efbd 60.6→+96.6 大赢家全在拦截面）；②净卖快逃（Δ−0.23，「砸了就死」vs「深蹲 V 回」触发时刻不可分）；③TPA 离线画像（无分离+事后画像前视，data_through 10-22~11-16 晚于票）；④GMGN 钱包身份（专业/小散二分反向——输家组专业密度 54%>赢家 46%，全小散组胜率 71% 全场最高被误杀；wash_trader 标签 2/53 输家命中 0/45 赢家方向对但覆盖 4%；**389 波内钱包整体画像：70% 带 gmgn 标签、24% gmgn_go 跟单机器人、人类小散仅 17%、一半 30d 亏损中位 −1$——burst 参与者主体=GMGN 生态流量机器，「散户自发流量」假设不成立**）；⑤同构集群指纹（6bd2 副本农场 tokRatio=1.058/amtRatio=1.0029 特异但全量仅命中 1 票 pp=0；放宽簇口径误杀 40ef +0.997 机器人生态赢家；**gmgn_go 农场本身就是 BSC meme 的正常流动性生态——40ef +498% 就是农场波**）；⑥波顶 trailing 全档负（2f17 路径回撤恰在 30~35% 之间）；⑦成本止损（87/98 曾浮亏 10%、efbd 买后第一秒即 −10%——深回踩是这族票持有期必经之路，「无价格止损」恰是现状优点）；⑧破发切片（ba5e 未破发+338.6、三输家全破发——破发是 71/98 常态背景非判据，T142 放行臂语义已覆盖）；⑨波后 60s 流量骤降快卖（萎缩组 42 票实际 pnlΣ≈0——**stallClose 已把它们平价处理，无血可止**；7c89 波后萎缩后来 +85% 误杀）；⑩波后 15s 买额<0.1 快卖初版 +0.61 系**波定位 bug 幻觉**（fa99 的 densest 窗错位到 fire 后另一波、模拟卖价 +577% vs ATH+49%，修正波末≤fire+5s 约束后 −0.14）；⑪「新钱包」口径 fire 后 15s（+0.38 但主案不触发——fire 在波中段的票波尾买家天然新钱包被当承接）。
- **定稿判据（第十一轮「burst 成员剔除」修复波尾污染）**：承接=**非 burst 成员钱包**的买入额——crew 集=触发波窗（fire 前最密 5s 窗，波末≤fire+5s 宽限）内买过的钱包（583a 波尾 1.34B 自拉续买全被剔除→承接 0；c97a 波后 t+3/5/19s 新钱包跟进 0.17B 在场→免疫）。**两批卖**：批1（fire+15s 承接<0.1B）立即 bypass 全清（「15 秒已经明确的就卖了」）；批2（15s 存活者）：快线=段内承接累计<0.05B ∧ 距末笔承接 ≥8s ∧ now≥fire+23s 立即卖（「收割方已经收割喽」——531d 23s 卖 −0.044 vs 30s 兜底 −0.055）+ 30s 段末承接<0.05B 兜底；30s 承接 ≥0.05B 解除（c97a 段末 0.098 免疫，Y 线 0.05 与 0.098 余量 0.048——**Y=0.1 误杀 c97a −0.296，线值敏感点留档**）。知情代价（用户裁定接受）：迟到流量型小正票四窗合计 −0.37（3f5a −0.048/769b9f −0.042/fa99 −0.016 级），无尾部票。回放 Δ净 **+0.5715**（改善 47 +0.942/恶化 27 −0.370）：577c −7.4%（实际−19.9%）/583a **+14.1%**（实际−22.1% 转正）/531d −4.4%（−31.2%）/37d9/e1cd/df0e 全止血；大赢家全免疫（2f17 承接 0.745B/40ef 0.836/ba5e 1.16/efbd 0.804/c97a 0.17/7c89 2.292）。**与 stallClose 互补**：stallClose 管零成交断流，本机制管「有成交但无新钱包承接」（577c/583a 死时全是卖单 tick=stallClose 盲区）。
- **实现**：纯函数 `core/burst-cooldown-exit.js`（locateBurstCrew 波窗定位+crew 冻结/buildBurstCooldownView 检查点回溯视图——无累计状态 defer 乱序天然容忍/evaluateBurstCooldown 状态机）；FA 三接口（armBurstCooldown 买成交点登记 t0+ownWallets〔live 自己链上买 tick 排除——0.2B 自买会直接豁免整机制〕/getBurstCooldownView/clearBurstCooldown；ring={ms,side,w,bnb} 挂 _applyWalletAggregation 每行恰一次 wallet 终态口径，setBurstCrewRingEnabled 开关默认关零开销；clearBuyState 全清同步解除）；实时引擎（FourMemeWss：1s 墙钟 timer 与 stallClose 同组织/_emitBurstCooldownSell bypass 全清 cards:'all' stallClose 同族保命腿不走卖确认窗与卖出过滤门）+回测引擎（虚拟时钟主循环 stallClose 同位 1s 节流扫描，asOf=检测点 tickTs）。配置=实验级 `burstCooldown` 段（段在场即启用 {}=全默认；flap/gang 继承自动获得）。strategy 落 `burstCooldownInfo` {batch,w1Bnb,w2Bnb,crewSize,elapsedSec}。
- **单测**：`_test_burst_cooldown_exit.cjs` 19 断言——四主案夹具（577c 同块捆绑 7 crew 含 fire+1s 波尾/583a 波中段续买全 crew 剔除承接 0/c97a w1=0.17 免疫+w2=0.098 快线量门免疫+30s release）、ownWallet 排除、null wallet 计量不计人、defer 两段喂食 ring/crew 正确、clearBuyState 同步解除、批1 迟到扫描仍有效、线值锁定（X=0.1/Y=0.05/15s/8s/30s）。回归：stall_close 87/0、holdings_replay 21/0、sell_leg_scan 21/0、factor_sell_filter、backtest_chain_order、card_position 全绿。
- **余留**：四窗端到端克隆对拍（182）待跑；c97a 类「承接恰在 23~30s 间才来」的票快线 as-of 判定（无段末前视）与回放口径差待端到端校准；Y 线 c97a 余量 0.048 脆弱点观察；GMGN 389 钱包数据（/tmp/gmgn-wallet-stats.jsonl）与「burst 参与者=GMGN 生态流量机器」画像作为后续 burst 相关立法底图留档。

**T190/FP23 相邻双块捆绑砸盘尾承接臂（2026-11-19；案源=bt-v156 信号页用户报票 `0x2b63c82e…7777` ASCEND（flap）「大量捆绑砸盘尾声票，看看怎么拦截」；选线裁定「这个 case 极端多了，捆绑卖方远大于 4，并且跌幅也足够大（砸盘的流动性占比高），我认为这是核心特征。还是按照我们的原则，拦截的话，尽量不要造成隐含误伤，只拦极端情况」=CD403 线卖方 ≥8；追裁定「这个 case 还有一个特性，就是它偏前期，后期代币的下跌段，出现连续两个 slot 砸盘 8 个，我认为也算正常。反正，注意误伤」=前期域腿）**：

- **案形取证**：t0 首发 0.7013B 单笔大买 + t+8s 同块 3 钱包等额捆绑买 3×0.2296（分仓团伙建仓）拉 ATH +49%（地板口径）→ t+17s 起连续出货（0.474/0.455 单笔大卖）→ t+29s **相邻双块 128591346+128591347 合计 12 卖方砸 0.761B（块内 -21.1%）** → 买点 t+39s 落砸盘末笔后 9s 的「缓跌尾声」（chg5=-3.39 恰好躲过 FP18「进行时」-5 线）→ 买后无 V 反一路阴跌，90s 断流 almost_launch 延长档止损 **-16.4%**。
- **全链六层漏点归因（本案是罕见的多层同时失明）**：①FP 因子门 pvp 臂被「买入过口径」豁免——像样买方（0.2 级×4/0.3 级×1/捆绑 0.7013B）正是砸盘团伙自己的建仓（BP84「买入过即可」口径的盲面）；FP18 tail_dip_knife 差 1.6pp（「尾声缓跌」躲过「进行时」判据）；②AF1 act=high（吞吐 7.36B/min——**砸盘流量本身制造高活跃**）∧wash=none（先买后隔块卖非同块对敲）→ **skip 整个 cheat 门**；③cheat 即使跑了：CD400/CD403 的 nearDump 达标块=**单块 ≥4 卖方 ∧ ≥0.5B**，本案最恶性单块 9 卖方仅 0.4184——**跨两块分摊的捆绑砸盘在 CD 单块口径下结构性失明**；④BP 门砸块锚全部在场（dump2BlockSellers=12/0.761B/-21.12%/secToAnchor=9/已见承接 16.1%<30%）但 **Jev 判 entry_shape=normal_dip prob 0.43**——BP82 贴锚臂判据在题面里，拼装失败（BP61 铁律又一支：判据散落锚 Jev 组装不可靠）；⑤ladder 条件层 G3/G4/塞单门全管**买入侧**捆绑，卖出侧组织性砸盘在买链无纯代码载体；⑥AF1 skip 与 CD 单块口径叠加=唯一的多钱包砸盘数值臂（cheat dump 族）双重屏蔽。
- **立法（CD408 先例第三例：CD 数值形状升格 FP 纯代码臂）**：`dump_pair_low_absorption` 臂——**前期域（tokenAgeSec ≤600s——用户「偏前期」案特性，后期下跌段双块 8+ 卖方=市场化恐慌抛售放行）** ∧ `buyDerived.dump2Block`（BP77 相邻 block 对合并同款锚）卖方 ≥8（CD403/BP77 塞单门同线）∧ 合并卖额 ≥0.5B ∧ 跌幅 ≤-10%（snapshot 预筛 -8 一档宽防截断）∧ 距锚 ≤60s（「尾声」窗——历史砸盘遗迹已充分换手不拦）∧ 承接比 <0.3（非贴锚用 followBuyRatio 60s 完整窗/贴锚 <10s ratio 恒 null 时回落 followBuyBnb÷卖额=BP82 贴锚臂同款；followBuyBnb 已剔 BP85 同块闪进闪出）→ 拒。BP78 总额豁免照抄：锚窗总额 ≥20B（市场化抛售≠庄出逃）不拦。臂序挂 cd403 后（同族 dump 承接族，单块口径先认领）。版本 **FP22→FP23**。零新增 snapshot 键（dump2Block 十键+tokenAgeSec 全在）。
- **跨窗验证（三窗离线重放+真模块端到端）**：离线（BP 线 variant A ≥4 卖方）：10-19 窗 118 成交命中 2 票全负 Σ-0.059（本案 -0.0328+**AZ 案票 0x397ada63 -0.0259**=famous roster v12 同票）、10-12 窗 106/11-04 窗 44 **零命中零误伤**（两窗大盘 pnlΣ +2.6/+2.2 非窗口效应）；未命中最差 5 票全是别的死法（单鲸卖/承接 ≥58%/跌幅 ≤8.5%）分离带宽。**CD403 线（≥8，用户选定）牺牲 0x397a（5 卖方/0.698B/-13.5%/承接 14.2%）用户知情**。真模块端到端（182 buildBuyPointSnapshot+evaluateFactorPreBuy 重放）：10-19 窗 FP23 拒 14（旧臂 13 张判定零扰动+dump_pair 恰 1=本案，门值「卖方12 卖0.761B 跌-21.12% 距锚9s 承接16.1% 龄38s」）；10-12 窗 dump_pair 零命中。**承接线边界两侧实证**：0xcab4199b（贴锚 2s/8 卖方/1.0B/-25.8% 猛砸但承接 58.9%=承接形成放行）→ 放行后 **+0.044 盈利**（三段减仓 pp 28/23/18）vs 本案承接 16.1% 亏——「达三成=承接形成」（BP82 线）在 FP 臂内同样成立。
- **单测**：`_test_factor_prebuy_check.cjs` 195→**207**——DP 段 10 条（DP1 案值六腿全中/DP1b 前期域三态〔700s 后期不拦/恰 600s 拦/龄 null 容缺〕/DP2 卖方 7 不拦〔0x397a 知情漏〕/DP3 卖额 0.4 不拦/DP4 跌幅 -9 不拦/DP5 距锚 120s 历史遗迹不拦/DP6 承接 0.35 双口径不拦/DP7 BP78 总额豁免含恰 20/DP8 null 全族容缺/DP9 主入口端到端 reason+gates 门值）；历史版本断言 6 处→FP23。回归：cheat_detection_service 200/cheat_gate_engine 180/buy_point_check_service 41 全绿（后者的 FP3 版本断言同步）。
- **部署链**：本地单测 → scp factor-pre-buy-check.js 182（先核对 182 文件=6766c872 无手改漂移）→ 真模块重放验证 → commit push → 182 checkout+pull（scp 副本与 origin 零差异）。
- **余留**：生产灰度随 factorCheck.enabled（缺省 false）待放行；0x397a 类 5~7 卖方中期形状（BP 线 ≥4 与 CD403 线 ≥8 之间的带）攒分布后可裁是否降线；「砸盘的流动性占比」（砸卖额÷锚窗总额）已在门值留痕未做腿。

**T191/FP24 FP16 总额线降线 15→11（2026-11-19；案源=bt-v156 信号页用户报票 chibi `0x854d4f2f…7777`（flap）「记得立过因子门，盘面尾声不接burst，为何没拦住」；先扫描否证→用户翻案净账裁定）**：

- **案形**：10 分钟生命小票走完一轮（ATH +107.5%）→ 51s 静默 → 0.4178B burst 波（5 钱包）→ P2 腿 15:14:55 买点落在波内（chg5 +12.85 反弹恰好废掉 FP18「崩塌进行时」判据）→ 40s 断流 stallClose **−0.0228**。FP16 六腿中四腿全过（ath 107.5≥100/静默 51≥30/波买 0.4178≥0.3/波近锚 0s）唯独总额 11.5295<15 差 3.47B 漏面；AF1 act=low∧sbw=burst 跳过 cheat；BP passed。前两笔 P1 信号（15:12:0x 崩塌中段 chg5 −10.29/−5.94）已被 FP18 tail_dip_knife 正确拦下——**门链在工作，漏的是线值带非机制**。
- **扫描与核验（四实验两窗）**：FP16 落地（b04d4035 11-18）后跑过的全部实验=v154/155（win1012）+v156/157（win1019），10~15B 带成交近失票 5 张全部真 snapshot 六腿回放核验（ath 与生产 gate 值逐位一致=重建保真）。**方法论两坑**：①gate 显示值缺「波近锚 sinceWaveEnd/深破豁免 minVsFloor」两条腿，解析显示值做翻转分析会把豁免票误计进翻转面（首版扫描即中招——0x953866a7/0x4c6c9378 均为深破豁免票而非总额腿失）；②platform 必须读 `wss_events.platform` 列（payload 无此键，回落 fourmeme 常量会把 flap 票的 ath/minVsFloor 算错——本带成交近失票全是 flap）。
- **带内净账（翻转=token 全部执行买信号腿换拦）**：T=10~11.5（唯一能拦 chibi 的区间）止血 chibi −0.0228 vs 误伤 0x8fbb5ae7 **+0.0321**（形状同构：flap/ath 137.7/静默 77s/波买 0.579B/总额 12.67——**总额线在带内无分辨力**）+0x9391a6d2 0.000 → 净 −0.0093；T=12~14 纯误伤或零票；win1012 唯一正票 0x953866a7(+0.0272) 系深破豁免腿（−11.87）正确放行、任何阈值都不拦。两窗合计任何阈值位置净效果零或负=数据不支持降线。
- **立法（用户翻案）**：用户令「扫数据支持就调」→ 扫描结论不支持 → 用户看完 0x8fbb5ae7 信号页后裁定「**接受这个误伤**」→ `LIFECYCLE_MIN_TOTAL_VOLUME_BNB` **15→11**（案源 11.5295 向下取整，T181 立法 17.63→15 同构；T∈[10,11.5] 两窗拦面完全相同=带内数据等价）。深破豁免腿（<−10）不动=真重启票放行面保住。版本 **FP23→FP24**。
- **单测**：R4 改写（10.99 不拦/11.00 恰线拦/14.99 新拦截带）+R9 案值三票（chibi 11.5295/0x8fbb 12.6675/0x9391a6 14.0218 全拦）+R10 豁免两票（−11.87/−15.34 放行）——207→**209** 全绿；版本断言 8 处+buy_point_check_service 1 处→FP24（41/0）。
- **部署链**：本地单测 → commit push → 182 checkout（T190 会话 scp 的 FP23 副本）+pull → 真判官端到端重放对拍（五票：拦 3/豁免 2 零意外）。
- **余留**：生产灰度随 factorCheck.enabled（缺省 false）待放行；<11B 带漏面（0xc6028bf0/0x645886da/0x2140d3e3 族）攒分布观察；「同构形状异结局」的分离轴在波内结构（钱包构成/波涨幅）非总额线，攒批再议。

**T192/FP25 大周期卖压残局臂（2026-11-19；案源=bt-v156 信号页用户报票 `0x54e33173…7777`（flap）「类似问题，为啥没拦住」+追裁定「这个不是 burst，但从我的角度也应该被拦」「这种小反弹，在代币尾声状态，应该都起不来」）**：

- **案形**：走完一轮（ATH +124.4%/总额 15.67B）→ 32s 静默 → **卖单砸簇**（CD407 簇卖占 58.7%/0.49B，+10s 处 4 钱包同秒卖 0.338B）→ +17s 双买 0.173×2 反弹，ladder P11 腿恰在反弹瞬间 fire（chg5 +7.91 把 FP18「崩塌进行时」两腿刀废掉）→ 买入 0.2B → 90s almost_launch 延长档断流止损 −0.0034（v157 口径 +0.0168）。12 行信号里前 6 笔已被 FP18×4/act_low/AF1 reject_low 拦下——**门链在工作，漏的是最后一笔的臂盲区**。
- **FP16 为何失明（≠T191 总额线）**：成交信号总额 15.67≥15 旧线也过、ath/静默/波买全过，卡在 **D3.67 波锚 null**——「波」=出口后 60s 内按**笔数**最密 5s 窗，本案最密窗被 +10s 4 钱包同秒卖簇劫持、窗内零 BUY → `burstSecSinceWaveEnd` 无法计算 → 波近锚腿「拒方向证据缺席不拒」fail-open。**结构性根因=FP16 混用两族键**：波买读 CD407 流量簇族（有买 0.3467 过线）、波锚读 D3.67 波族（被卖簇劫持 null）——簇里有买、最密窗被卖占，出现「波买过线但波锚缺席」的缝。今晨双门 FP21（posH=22<25 户数腿失）/FP22（HHI=0.126≥0.10 集中度腿失）均差一点且均系筹码维度非生命周期维度天然不管此形；砸盘族臂全差量级（CD400 同块 4 卖方 0.338B<0.5B 线、T190 双块 4~6<8 卖方、CD401 无 burst 语境资格）。
- **立法**：`lifecycle_sell_residual` 臂——FP16 同主干（ath≥100 ∧ 总额≥11（T191 线）∧ 静默≥30s ∧ 深破豁免<−10 全复用）+ CD407 最大流量簇两腿（**卖占比 ≥50 ∧ 卖额 ≥0.3B**=CD401 同线）+ 簇贴近锚（**新 snapshot 键 `burstSecSinceSegEnd`**=最大簇末行距窗末秒 ≤60s——D3.67 波锚在卖簇劫持形状下结构性 null，本键以簇自身末行定位「流量事件结束距锚」，历史簇遗迹不评）→ 拒。分工：**买入涌入归 FP16（D3.67 波锚+波买 ≥0.3）、卖出砸出归本臂（CD407 簇键+簇末距锚）**，两臂对称不修波定位器。版本 FP24→FP25。
- **跨窗验证（两窗全成交真 snapshot 重放）**：win1012 101 笔成交买信号新臂 **0 命中零误伤**（主干过线仅 1 张买主导票 sellPct=0 正确放行且 pnl +0.0097）；win1019 105 笔 **精确命中 1=案源票**（58.7/0.49/簇距 0s），零额外面；sellPct≥60 漏案源（58.7）→ 定 50（40/50 面相同取紧者）；**混合缝隙（FP16 波锚 null∧簇买 ≥0.3∧卖占<50∧主干过）两窗 0 笔**——理论边不存在；T191 burst 臂对 chibi/0x8fbb 认领不受扰（判官面 3=burst 2+sell 1）。端到端 182 真判官重放同面。
- **单测**：factor_prebuy 209→212（R11 案值〔FP16 波锚 null 失明+卖压臂精确接住〕/R12 边界〔49.9 不拦 50 恰线/0.29 不拦/簇距 61s 不拦/总额 10.99 不拦〕/R13 null 容缺+深破豁免+买主导分工）；cheat_detection_lib 新增 CD407 ⑦ 段（burstSecSinceSegEnd 案形簇末距锚 0/历史遗迹 62s/无段 null）637 断言全绿；版本断言 9 处→FP25；buy_point_check_service 41/0。
- **实现注记**：`_prev` 在簇扫描循环里是**行对象非 dt 值**（首版 `_bestEndDt=_prev` 产 NaN 被单测当场抓住——簇末距锚必须取 `_prev.dt`）。
- **余留**：生产灰度随 factorCheck.enabled 待放行；案源票 v157 口径 +0.0168（T189 卖栈下该票小赚）知情接受——本臂语义按用户裁定「尾声卖出流量对称不接」不为单票 pnl 松线；「方向无关推广」（买主导簇也用簇锚替代 D3.67 波锚）攒批观察。**⚠v4 起临时关闭（2026-11-22 用户裁定「burst 无承接快速卖出机制先关闭，对金狗伤害太大」）**：包 definition 移除 burstCooldown 段（恢复=加回 `burstCooldown:{}`）——金狗集合实证链 JG-4（下雨了 28s 切卖后 ×7.88）/JG-13（牛屁 15s 切 ×10.06）/JG-19（Waterdrop）/JG-34（ZKind 24s 切+49.2% 平仓卖后 ×10 级、牛屁 29s 切平手）+T189b 已录误伤 10 笔中位 +2.2%——批1 15s/批2 30s 承接窗对慢热承接形状结构性过短（承接 45~74s 到达），金狗 30 票四轮回测该机制累计切掉 3~4 张 ×8~10 级尾部；关闭后卖出侧回归 stallClose（50s 流动性）+卖腿阶梯兜底。对照=bt-v179（v4）vs bt-v178（v3）。

**T189b burst 承接冷盘 sbw 确认资格线（2026-11-19；案源=bt-v157 对拍实验 `2bdf98ab-d85f-40fa-84b5-d79099e1006c` 信号页用户报票两连：天狗 `0xe9e82d1f…7777`「burst 中卖方占比太高，不是拦截吗？」→ 查证 CD401 量线双过但 sbw=none 资格线不过+grade=healthy 无独立拦截路径 → 用户转向卖出侧「这个是波窗口径提早卖的误伤，既然不认为是 burst，为什么走 burst 的卖出策略？」；圆圆 `0x419c12c85c034f7e9f2d8a6a4de604059db77777`〔手敲少一个 7，experiment_tokens 前缀检索纠正〕「不是 burst 算成了 burst，结果卖早了」；裁定原话「**burst 需要 sbw 确认**」）**：

- **案形取证（两案同构）**：①天狗：波窗 17:20:44~49 crew 3 钱包 **0.2631B<0.3（CD402 量级参考线内侧 0.037）** → AF1/cheat 两处 sbw=none（Jev 忠实执行量级线）+ grade=healthy → 门链放行买入（P1 fire 17:20:51）→ T189 批 1 于 fire+15s 检查：承接窗 [fire, +15s] **零买行** → bypass 全清 −12.9%；**承接流在检查点后 2~5s 进场**（17:21:08~11 六个全新钱包 0.6754B，全部非 crew）→ 卖后 maxRel **+133%**（17:23 波段 +44%/17:28 +108%）。②圆圆（=T170b 立法案源票）：burstMaxGapSec=1017 死盘小流量波 **0.2156B<0.3** → sbw=none → 批 1 于 fire+15s 清仓平出 −0.0004%；卖后 07:51:54 maxRel **+88%**（T170b 档 +147%）——**T170b 刚把 stallClose 延到 50s 要救的票，T189 提前 35s 卖掉（两机制在这票上打架）**。
- **归因=买/卖两侧 burst 口径分裂（设计内漏洞）**：cheat/BP 侧 sbw=Jev 二桶题（CD402 量级线波买 ≥0.3B 才算 burst）；T189 侧=纯代码波窗（fire 前 60s 最密 5s 窗，`locateBurstCrew`）**零资格线**——买入成交点无条件 arm（两引擎 `if (this._burstCooldown) armBurstCooldown(...)`）。T189 的「burst」实为「触发波」语义（任何波触发的买入后观测新钱包承接），立法四窗回放 98 票全是 ladder 触发票未区分波厚薄。结果=买侧判「波太薄不够 burst」放行（CD401 等臂全不进入）、卖侧不问波厚薄按 burst 清仓——一把尺放进、另一把尺卖出。
- **资格线净账（对拍实验 2bdf98ab 全量 T189 卖出 88 笔，按买信号 sbw 分组+卖后 15min maxRel vs 卖前可靠价）**：**sbw 未确认 50 笔**（有走势 21）——误伤面 10 笔（e9e8 +151%/5731 +167%/061c +252%/d8cf +58%/1612 +42%/02d0 +12%/441f +9%/aa65 +18%/82e5 +32%/e6bb +27%）vs「止血面」7 笔**全部 −0~−2% 平票**（不卖由 stallClose/卖腿接管损失有限），中位 +2.2%——**该组卖出净效果显著为负，资格线挡掉为净收益**；sbw 确认 38 笔（有走势 13）误伤 4（0445 +191%/f10c +104%/5346 +78%/87d6 +54%）vs 止血 5（−2~−8%），中位 +1.0%——保持 T189 立法时知情误伤面不变化。
- **立法**：两引擎 `_evaluateBuyPath` 门链段提取 `t189SbwBurst = cheatGate.info.levels.stallBurstWave === 1`（AF1 skip 路径合成同键 `sbw==='burst'?1:null`；全题路径 sticky/fail-open info 缺 levels → false），arm 点改 `if (this._burstCooldown && t189SbwBurst)`；**fail-closed**：sbw 缺席（检测故障/超时/非 signalGate 腿/legacy 直调）=无 burst 证据不 arm，与 BP `_cheatBurstForBp`「宁拦不冒充」同向——副作用=cheat 门未开的实验配 burstCooldown 段也不 arm（sbw 只能来自门链，语义内）；资格=买点时刻判定 arm 时锁定（与 crew 冻结同语义，不受后续重判影响）。留痕：不 arm 时 logger info「⏭️ sbw 未确认 burst」+signal metadata `burstCooldownArm:{armed}` 段（对拍可见）。
- **单测**：`_test_burst_cooldown_exit.cjs` 19→**20**——新增 T189b 源码口径锁（两引擎全部 `armBurstCooldown(` 调用点前 200 字符窗须含 `t189SbwBurst` 条件+sbw 判定赋值式在场，防未来重构丢资格线——sender_resolver 源码锁先例）。回归：stall_close/card_position/holdings_replay/sell_leg_scan/sell_debounce/factor_sell_filter/backtest_chain_order/signal_gate_engine 全绿；两引擎 require 加载零异常。
- **余留**：对拍实验（2bdf98ab 同窗克隆臂 vs 基线）重跑验证天狗/圆圆 armed=false 且 confirmed 组卖出零漂移；确认组 4 笔大涨误伤（0445 +191% 等）为 T189 原有知情面，若再报票按原余留观察线处理；「sbw 确认组 vs 未确认组」的分组净账方法可复用为 T189 后续调参底表。

**T193/FP26 尾段买力枯竭+卖压在场臂（2026-11-19；案源=bt-v158〔`7ae8e398-c875-454a-942b-bc1accfacd53` win1019 48h 全门链〕交易数据因子分析开放课题——用户命题「从因子过滤方面入手，看看满足什么条件的币或者买入点位容易亏」→ 候选形状跨窗验证 → 用户确认形状「30 秒内的活跃度相当部分被卖出掌控，买入又偏弱」+裁定「把这个臂落进 FP26」）**：

- **数据底座**：104 成交票净 +1.736 胜率 48%，亏损主体=**stallClose:almost 断流出场的 20 票 0 胜 Σ−0.698**——这些票买点画像：尾 5s 买 μ2.15 笔、30s 窗卖 μ7.4 笔、60s 卖方 μ11.85 个、16/20=sbw=none∧act=high。「买进去就断流」不是被砸死是**没人再交易**，买点时刻盘面其实已死、卖单流量制造活跃假象。
- **候选臂跨窗验证（三窗 273 票：w1019 bt-v158/w1012 bt-v150/w1103 bt-v145，纪律=先跨窗否证肥尾）**：D1 尾10s卖钱包≥2∧win30卖≥7 **三窗全伤否证**（w1103 +1.62——PIKACAT 类大赢在内）；A2/A3 未收复深跌族（recentDip5UnrecoveredPct≤−15 及加尾5买Bnb 变体）win1012/1103 翻坏否证；B2 sbw≠burst∧尾5买Bnb<0.1 翻微正否证；sbw 数值代理（burst5Bnb<0.3）分布完全重叠不可行（sbw=burst 有波买 0.000 的票）。**存活=尾段买力枯竭+卖压在场：win30 卖单 ≥5 ∧ 尾 5s 买入 ≤1 → 拒 `tail_no_buyer_pressure`，三窗 20 票 0 胜 17 负 2 平净 −0.44**；w1019 命中 8 票含该窗前两大亏（大小姐 `0x1ec898…7777` −0.0699/吕吕 `0xe8cb59…7777` −0.0693）且 8/8 全部断流出场；阈值敏感性 selN=5 最优（4 引入 3 张赢票/8 丢命中面）、sbw 腿可省（sbw=burst 子集仅 1 票 −0.018 也负——纯数值版无前视可直接挂最前门，FP 门在 cheat/AF1 之前拿不到 sbw）。
- **形状语义（与现有体系正交性）**：「卖压驱动的假活跃」——act 族 L1~L5 盯吞吐死寂（<1B/min），卖单撑起的 4~5B/min 假活跃结构性失明，**方向性信息无消费者**；CD414 管重砸盘（15 户/2B/净−1.5）本臂管线外轻量阴跌（互斥序=cd414 后重砸盘码先认领）；FP18 管进行时崩塌（chg5/chg30 双负）本臂不限动量管「跌完仍无人接」（命中面 FP18 形状仅 5/20，chg5 −16~+9 全域）；BP74「买入力在场豁免」（尾10s 买≥3∧0.1B 放行）题面判读的纯代码反向镜像——Jev 未稳定执行反向拦（BP61 铁律又一支）。时间结构：30s 窗管方向（流量被卖方掌控）、尾 5s 管当下（接盘者已走——30s 整体买入可以不小/净流可正，「曾经来过」不算数）。
- **边缘命中票阿峰理论 `0x0524…57777`（bt-v150 −0.0262）**：开盘收割余波型——净流 +0.44 买 9 笔>卖 7 笔、actNearTail10SellWallets=0（与典型阴跌不同）；杀伤形状=dip −21.5% 未收复 −9.71+反弹中接刀（chg5 +3.47），unrec 恰浅于已否证 A1 臂 −10 线 0.29pp 从缝里漏过被本臂尾段腿接住（逐笔：19s 生命周期 0x637a 四笔连卖 0.93B → 尾 5s 仅剩 1 笔 0.0988B 小买〔该买家 14s 后快闪〕→ 买点后三买家全部撤退断流 −13.1%）。
- **实现**：`armTailNoBuyerSellPressure(bd)`——`bd.activity.nearTail5BuyN ≤ 1 ∧ bd.win[30].sellN ≥ 5`，纯现成键零新增 snapshot 键；null 容缺不触发（宁漏不冒充）；gates 门行 `tail_no_buyer`（值=尾5s买N笔/30s卖N笔）。版本 FP25→FP26。
- **端到端重放（182 真模块 anchors→snapshot 重放）**：三窗 20/20 精确命中**零漏零多**（w1019 8/w1012 11/w1103 1），命中面净 −0.4411 与离线口径 bit 一致。
- **单测**：factor_prebuy 212→**219**（X1 三窗案值六票全拦含 sbw=burst 唯一命中/X2 边界 t5n=2 不拦 selN=4 不拦 selN=5 恰线 t5n=0 照拦/X3 null 容缺三形/X4 与 CD414 互斥分工〔重砸盘码先认领〕/X5 反例保护〔PIKACAT t5n=5∧selN=20 大赢放行〕/X6 gates 门行/X7 版本）；版本断言 9 处→FP26；buy_point_check_service 41/0。
- **次级观察攒批（本案分析产出未立案）**：C1/C2 慢性大户出货族（bigHolderSellBnb60≥0.1 无砸块/exitSellers≥8）三窗两负一微伤 Σ−0.16~−0.29 与砸块族正交；sbw=none∧act=high 组 47 票胜率 32% 但 Σ 微正 +0.47（大赢在家）不可一刀切；腿 buy_2_3 六票全负/平样本小；T189 burstCooldown 本窗整体小正（≈+0.5）T189b 资格线验证有效。⚠口径：样本=「过全门链后成交」票集，重放数字=门链之上的增量。
- **余留**：生产灰度随 factorCheck.enabled 待放行；A1 臂 unrec 线 −10→−9.5 放宽（阿峰理论类开盘收割余波票）单票动线不值留档待同类再现；C1/C2 攒批。

**T194/FP27 大户静默卸货臂（2026-11-19；案源=bt-v158 因子分析续挖〔同 T193 数据底座〕——C1/C2 慢性大户出货族收紧腿扫描存活者，用户问「C3 中大户是如何定义的？famous/聪明钱要不要合并在里头」→ 三口径对拍否证合并 → 看完 21 票信号页裁定「好，先落吧」）**：

- **大户定义（既有锚复用）**：`bigHolderSellBnb60`（buy-point-snapshot 卖压族）=锚窗全量 ticks 算 per-wallet 净 token 持仓（买加卖减、剔 9 址聚合路由伪钱包、无钱包行不计）取**正净持仓 top5**（BP_TOP_HOLDER_N=5），近 60s 窗这 top5 的卖出 BNB 合计——**纯结构性口径与名单无关，清仓离场者净 ≤0 自动出局**=天然只量「在场持有者偷偷卖」。
- **立法**：`bigHolderSellBnb60 ∈ [0.1, 0.3) ∧ athVsLaunchPct < 80` → 拒 `holder_quiet_unload`——「上升/中途庄提前离场」：还持有大量筹码的人在轻量出货而生命周期尚未走完（ATH<80），此时出货=阴跌抽血前兆非兑现。与 FP16/FP25（ath≥100 走完一轮残局门）互补=**生命周期两方向闭环**。版本 FP26→FP27，挂 else-if 链 FP26 后（断流预测器先认领重叠面，大小姐/라이언族同拒不同码）。
- **三窗重放**：21 票胜 5 **净 −0.374 三窗全负**（w1019 −0.250〔9 票含 Tự do tài chính 0x3f29d7…7777 −0.0740/大小姐 −0.0699〕/w1012 −0.100〔라이언 −0.0462 等 8 票〕/w1103 −0.024〔TI/정책콕 4 票〕）；误伤面仅 5 张全部 ≤+0.03（天狗 +0.0294/水军 +0.0263/Doki +0.0096/火星酱 +0.0084/AI +0.0100）零大赢票。
- **⚠上界 0.3 必须（非单调实证）**：bhs≥0.3 重出货三窗反而 **+0.30 正**——重砸=换手完成有人接走（ASTER 类深砸重启形状），轻出货 0.1~0.3 才是抽血；裸下界版（≥0.1 无上界）三窗 −0.33 但 w1103 +0.083 翻伤。ath<80 单独三窗 +5.13 正=分离来自组合非 ath 腿；80 严格小于恰线不拦。
- **famous/聪明钱合并否证（三口径对拍，182 锚窗 ticks 重放）**：top5∪famous(37址)∪smartmoney(158址) 口径的 B 独有增量（名单卖出 ≥0.1 ∧ top5 不在带内）三窗 **+1.44 净伤**——w1103 memes（famous 卖 0.3538 但 top5 仅 0.0099）+1.4261 三窗最大赢票一票否决、w1019 CMC（sm 卖 0.3144）+0.1728；w1012 famous 面（KIM 0.4585/AIA 0.6522/老干妈 0.4153 全亏 −0.16）有肉但被 memes 倒贴抹平。结构性原因：名单钱包在 B 增量面的典型形状 top5=0（已边卖边走不在持仓结构里），「在场重仓持有」的名单钱包已在 top5 隐式覆盖；裸 60s 卖出额无分离力=现有 famous 门族全部带形状腿（FP10 全清自卖比+低价域/FP9 波内占比 ≥80%/FP11 极早快闪）正因如此。**C3 维持纯 top5 结构口径**。
- **端到端（182 真模块）**：三窗 21/21 精确命中零漏零多；FP26 重叠 4 票（w1019 1/w1012 3）由 else-if 序先认领=同拒不同码行为等价。
- **单测**：factor_prebuy 219→**227**（Y1 三窗案值六票/Y2 带状边界〔0.099 不拦 0.1 恰线 0.3 上界不拦 KIM 0.4585 不拦〕/Y3 ath 边界〔80 恰线不拦 100.1 残局域归 FP16/25〕/Y4 null 容缺/Y5 与 FP26 else-if 分工/Y6 天狗知情误伤+深砸重启放行/Y7 gates/Y8 版本）；版本断言 9 处→FP27；buy_point_check_service 41/0。
- **余留**：生产灰度随 factorCheck.enabled 待放行（与 FP26 同批）；bhs 带 [0.1,0.3) 上下界分布观察（误伤 5 张 bhs 全 0.11~0.28 无带内偏侧=带值健康）；w1012 famous 面单独看有肉（−0.16）但被 memes 否决——若将来 famous 门族扩形状腿可参考该面。

**T193 GMGN 钱包画像库首建+BP 门参与者观察段（2026-11-19；案源=用户报票张雪电摩 `0x7174c6d4…7777`（flap 10-20，6 分钟生命 +87% 拉升→00:32:16 三笔连砸 -42%→阴跌归零）「这也是 pump 作弊，之前希望通过买方远大于卖方的卖出臂卖出，后来发现误伤太多了。我想获取一下参与者的 GMGN profile」）**：

- **参与者画像五层异常（56 钱包 GMGN 30d 全量实证）**：①官方 bot 标签 36%（gmgn/gmgn_go 15+arbitrager 5，零 smart/insider/kol）②30d 平均 293 票高频刷量矩阵 ③33/54 亏损 Σ-8704$ 稳定小亏打工形状 ④**7 钱包 last_timestamp 同秒 11-03 20:41 批量停机**（恰为案内 0.15~0.2B 对倒主力占全场成交 24%，全为 11~25 票低频小号=一次性批次号，另 6 钱包 11-15 13:26 批次）⑤大号机器人案内尘埃单打密度+小号扛主力资金分工。**T113 净买比臂误伤根源=形状层无分离度，分离轴在参与者身份层**（用户裁定离线建库：绝不引擎实时逐钱包 API）。
- **库**：`gmgn_wallet_profiles` 表首建（10-18 C89 旧结构表存在但 CREATE IF NOT EXISTS 静默跳过列未换——首跑 460 次成功 API 空烧事故，修=DROP 重建+脚本 upsert fatal 停机+启动表结构预检）。30d 口径（7d 对间歇作业号误判死钱包：案内主力 11-03 停机后 7d 零交易）+realized_profit 新列；4273 钱包（14 天 ≥0.01B buy+sell 全扫）45 分钟零失败入库。
- **基线校准（4273 库分布）**：bot 标签 76%/30d 票数 p50=246/亏损 62%/小亏带 53%/≤30d 新号 27%——**单指标无判别力**（健康票买家同形状），阈值立法必须组合形状+真实信号分布，故第一版=纯观察键。亿级 realized_profit（-25~-50 亿 ×3）=sandwich/arbitrager 统计伪值，中位数天然免疫。库是「当前活跃圈」快照：案内 56 钱包仅 10 在库（14 天窗滑过案发期）——实时门够用、历史案复盘重扫当时窗口。
- **消费端**：①BP 门观察段（`fourmemeWs.buyPointCheck.participantProfile.enabled` 缺省 false）：锚窗 top10 买家（≥0.01B 聚合口径）查表聚合 PP1 段（medianTokenNum/smallLoserPct(-2000,0]/youngPct≤30d/botTagPct）落 digest+signal metadata，**不进门不拦截**；回测 persist=false 不跑=时序穿越防线；查表失败段级 fail-open。②工具 `scripts/gmgn-token-forensics.cjs`：任意票盘面×画像×top 钱包×同秒停机组×聚合键，零配额全查库（--fetch-miss 显式补拉）。③GmgnWalletStatsService 列名 30d 化同步（保留层零接线）。实现陷阱：`Number(null)=0` 且 finite——画像字段 null 会冒充 0（rp=null 落进小亏带），单测 B4/B6 反证锁定；尘 tick 聚合口径（单笔 0.005×3 过线）=拆单规避面知情锁。单测 `_test_participant_profile.cjs` 19 断言全绿（含「观察键不进 FP 判定层」源码锁）。
- **余留**：生产灰度未开（实验 config 显式加段）；维护节奏=182 每一两天增量跑；阈值立法待分布（同秒停机组=事后取证指纹不可进实时门）。

**T195/FP28 早窗启动失败死盘臂（2026-11-20；案源=bt-v162〔d29420e7 10-03~05 48h sender 完备热窗首测〕因子分析——热窗真数据断流族 27 票 0 胜 Σ−0.926 亏票剖面新族「低 ATH 早龄死盘」；用户看 43 票信号页后先问「actNearTail5BuyN 的意思是？」〔凑凑 0xb921…7777 答疑：t5N=1 构成=窗内一笔 0.0075B 尘单、t-6s 0.49B 买力恰在格外=5s 窗边界效应〕再裁「actNearTail5BuyN 似乎如果改为 6-7 秒，一些误伤能救回来」点名 Missy/唐三角两票 → 窗宽重放证实〔Missy tail5/6/7=[0,3,3] 6s 即救出+0.0405/唐三角 [2,2,2] 三窗同值=真死盘救不回〕→ 终裁「改成 7 秒吧，然后落吧」）**：

- **立法**：`athVsLaunchPct < 40`（开盘以来从没拉起来过——FP18 域〔ath≥40「涨过又崩」〕的**镜像盲区**）`∧ tokenAgeSec < 90`（早窗开盘段）`∧ nearTail7BuyN ≤ 2`（**新 snapshot 键**=锚前 7s 半开窗 (tEnd-7,tEnd] 买入笔数，行数口径与 nearTail5 族同构并存——5s 族仍是 BP 题面判读原料题集不 bump，7s 单键仅本臂消费）→ 拒 `launch_fail_dead`。「启动失败」三腿精确定义：**t7 腿是分离关键**——去掉该腿（仅 ath<40∧age<90）四窗合计 +0.70 正=同域但尾段买力 ≥3 的是「正在启动」好票。7s 取代 5s=用户裁定（Missy 0x89aa…7777 实证买力在 t-6s 格=边界效应；7s 一步到位不纠结 6s——真死盘 7s 内也凑不满 3 笔）。版本 FP27→FP28，挂 else-if 链 FP26 后同「尾段买力」族相邻（FP26 卖压证据更具体先认领）。
- **跨窗验证（四窗全 sender 完备：w1003 热 v162/w1019 中 v158/w1012 中 v150/w1103 冷 v145）**：离线 anchors 5s 版 43 票胜 8 净 −0.631 四窗全负、误伤 8 张全 ≤+0.043 零大赢；**182 真模块端到端重放（buildBuyPointSnapshot+evaluateFactorPreBuy 真函数链、真键 7s 口径）四窗全负 29 票胜 6 净 −0.393**（−0.177/−0.034/−0.083/−0.099）——7s 窗放走 14 票：Missy/凑凑（tail7=3/4 边界票救出）+Maggie −0.068（tail7=3 知情放走、MOLLY −0.065 保住）+テスラSI能飞 +0.249 大赢保险（真口径下本就不命中 5s 版也未命中——现算口径 artifact 曾误纳入）；误伤面不变：车水马龙 +0.039/Bramble +0.043/唐三角 +0.004（≤2 笔真死盘语义内）。
- **与现有臂正交**：FP18 域互补（涨过又崩 vs 从没涨起、ath 40 同值界线两侧）；FP26 卖压带外（命中票 selN 大多 1~4 无卖压流）；act 门外（AF 常判 high/mid 有流量非死寂）；null 容缺不触发（宁漏不冒充）。
- **同轮否证勿重跑**：W3 未收复深跌热窗版（unrec≤−6.5 三窗大翻正 w1103 +1.58=热窗特有偏差）、W4 单庄轻出货（top1Sell∈(0,36] 三窗翻正）、W2 FP27 域外 bhs 带（混合两负两正）、W5 t5N≤2∧selN∈[1,4] 轻卖压带（w1012 +0.089 翻正攒批）。
- **实现**：snapshot 尾段键族加 nearTail7BuyN（bpInWin 同款半开窗）；armLaunchFailDead(bd) 三常量 LAUNCH_FAIL_MAX_ATH_PCT=40/MAX_AGE_SEC=90/MAX_TAIL_BUY_N=2；gates 门行 launch_fail_dead。
- **单测**：factor_prebuy 227→**236**（Z1 案值 MOLLY/小团子/奶娃踢馆/唐三角/Z2 7s 救出面 Missy/凑凑/テスラ/Z3 三对边界/Z4 null 容缺/Z5 t7 分离关键锁/Z6 与 FP26 else-if 分工/Z7 **snapshot 新键口径锁**〔bpInWin 半开窗：t-6s 买在 7s 窗内 5s 窗外〕/Z8 gates/Z9 版本）；buy_point_lib activity 键数锁 27→28 同步；版本断言 9 处→FP28；buy_point_check_service 41/0。
- **余留**：生产灰度随 factorCheck.enabled 待放行（FP26/27/28 同批）；「锚=trade.created_at vs 信号 fire tick」重放锚差亚秒级（buildTradePoints 同款近似）；Maggie 型「尾 7s 恰 3 笔」带攒批观察。

**T196 实盘恢复前对齐填洞（2026-11-20；案源=用户「经过比较长时间改进，感觉效果不错，可以恢复进行实盘了。在上实盘之前请帮忙验证下，过去一段时间的改进是否都上到了实盘引擎，实盘流程是否跟回测流程的改进对齐了，如果还有差异，找出来，把洞填上」）**：

- **审计结论（三路探索）**：实盘停止于 **2026-11-05 v74**（库 v3/v4 十三腿时代），其后 511+ 条改进全部只在回测验证。**代码层无洞**（全部机制挂 AbstractTradingEngine 单一真相源，live 路径可达、signalGate 腿在场天然真调门链 FP→AF1→cheat→BP 与回测同序、无回测有而 live 缺的买卖决策钩子）；洞在三层：①**配置层（最大）**——default.json 缺省几乎全关（buyPointCheck.enabled=false=BP 门 fail-closed 全拒零买入、factorSellFilter/stallClose/burstCooldown/accountHealthCheck/observationSignals 缺段即关静默回退、buySignalMaxPerToken 缺省 5 截断 15 信号阶梯、sellDebounceMinTicks 缺省 0 丢 5-tick 卖确认门），旧 clone 工具只确保 4 个 enabled 布尔+cards:4+条件性 stallMs，且 **copy-in 快照语义决定从 v74 克隆=永远停在十三腿旧库**；②数据层——182 需 pull+`data/kol-study/smartmoney-accum.json` 在场核对（不进 git、182 采集器常跑应比本地新，缺席=T183 smart 臂**静默**恒放行；cheat-crew-wallets.json 缺失=G5 veto 静默失效）；③行为分叉——T132 per-tick live 仍启用而回测 11-17 已撤（T154）=回测验证效果（bt-v15x）全是无 per-tick 形态。
- **用户四裁定**：①per-tick **撤销对齐回测**（开关方案）；②burstCooldown **启用**（docs 基准漏记=文档滞后）；③模板基底**真正开启时再定**；④单笔金额**开启时再定**——**本次范围=先对齐代码**（不建实验不启动不动 182）。
- **落地**：①`clone-experiment.cjs --mode live|virtual`：剥 backtest/virtual 段→钱包两源（--executor/--reuse-wallet 兼 executorId 引用与密文两形态，**绝不接受明文私钥参数**）→live 段（缺省同 default.json）→**剥回测专用 settleDelayMs:0**（live 携 0=跳过 settle→sender 未定值→wallet 口径退化；剥键回落 4000 waitIdle 帽=同语义不同实现）→**Tier2 live 标准段**（docs 第四节基准逐键+裁定新增 burstCooldown{}/signalGatePerTickEval:false；段级一层深 merge 防浅合并顶子键；Tier1 全模式不动=回测克隆 bit 不变）+库版本 WARN+--dry `===CONFIG_JSON===` 输出+启动前 checklist 打印；②引擎 `signalGatePerTickEval` 开关（缺省 true 存量零变化）+init「⛓ 门链配置」汇总行（四门+maxPerToken+perTick+卖过滤一行打齐——v69 西红柿同族静默盲区核对锚点）；③docs 第四节补 burstCooldown/signalGatePerTickEval+生产vs回测特化段重写（live 对齐裁定后 live 实验显式携带回测验证口径 60s/true）；④runbook 修「双平台 live 400 拒绝」过时句+新增 §4b 恢复实盘 checklist（名单日志核对表/冒烟/纪律）；⑤删 untracked 副本 factor-pre-buy-check.cjs（零引用防漂移）。
- **验证**：新 `_test_clone_experiment.cjs` 38/0（转换链/深合并反证/等值零噪音/fail-fast/both 只注入 fourmemeWs——引擎 `_wsConfigSectionName` 只读单段）；九件回归全绿（含顺手修两件**存量漂移**：act_front_gate FP15→FP28〔T195 并行会话漏更〕、observation_config 三断言锚点/形状随 2737a432 演进）；**--dry 端到端冒烟**（bt-v159 基底+--reuse-wallet v74 executorId 形态）：live 产物逐键对齐 docs 基准、仅 8 处补齐/剥离（基底已带大部分标准值=零噪音）、回测路径 0 处改动、未写库。
- **开启时操作序列（已落 runbook §4b，本次不执行）**：选基底（须引用库 v33）→--dry 逐键 diff→182 pull+名单/数据核对→同 config virtual 冒烟 1-2h（门链五层徽章/🛡拦截/5-tick；**T157 factorSellFilter+T161 famous-trim+T163 famous-entry v3 三件 docs 明言「未回测验证统一挂起」=实盘首跑重点观察**）→scan-unknown-factor-conditions→0.001 BNB 验收 runbook（用户执行）→查持仓（链上 balanceOf 终裁）→screen 启动→「⛓ 门链配置」行核对。叙事 worker 与 ladder 实盘**零依赖**（NarrativeDirectCaller 直调+OBSERVE 读进程内 FA），重启=低优先级卫生项。
- **余留**：awaitMs 60s/alwaysRecheck true 的 Jev 配额消耗高于生产旧缺省（15s/false）——回测验证口径如此照抄，冒烟期观察计费面；库腿旧快照风险由版本 WARN+「只从已引最新库基底克隆」纪律兜底。

**T197/FP29 分仓出货残局盘臂（2026-11-20；案源=用户看 GMGN 后点两票「味道很像」深查——CI 0xf818ac2c〔Cuteness Inu〕/MOLLY 0xd657ad14〔SPACE PANDA〕bt-v162 双票 −26.4%/−32.7% 全程仅 9/10 钱包 25-27 笔、creator 同秒大额首买、等额同块团伙、买点落在庄家最后一棒后 1-9s、买后 90s 断流 stallClose almost 域离场；取证三层：①CI creator 0x6ce58d1f=三天发 92 票的 flap 工业化工厂（wss_events 全窗 token_create 扫）、MOLLY creator 0xb27ef259=一次性新钱包但阵容与工厂共享（尘埃 bot 0x975c7c 两票+全部抽样工厂票开盘 1-2s 都有 0.005B 探测单、MOLLY 演员 0xcf5780a8 上过工厂票 money、等额多胞胎贯穿连金额复用 0.247）②MOLLY 出货户 0x04d7cae5 只买 0.246B 却卖 1.321B=筹码全来自 creator 链上 transfer 分仓（GMGN buy=1/sell=0/token=42 职业分仓账户）+三胞胎 0x247×3 同块等额对倒+镜像对 3s 同步进出③闭环账本=0x04d7 卖 1.32B 接盘方全为同伙合计 1.31B 真实外部买方=0；用户裁定立法「这个需要立一个门，因为涉及到流动性/活跃度问题，恐怕是要放到活跃度检测这个环节，或者在因子过滤环节拦住也行」→ 研究三轮收敛后终裁「落吧」）**：

- **立法（挂 FP 因子门——纯代码数值臂，挂点裁定依据=「完全机械→因子层给结论 Jev 不做」CD400 先例路线；AF1 是 Jev 题且生产灰度关）**：`oversellBnb ≥ 0.5B`（**新 snapshot 键**=超卖钱包〔单钱包卖 ≥0.3B ∧ 卖>买×1.5=curve 外筹码来源账户，链上 transfer 分仓在买卖账本上的唯一可见指纹〕卖出合计；口径常量 BP_OVERSELL_WALLET_MIN_BNB=0.3/BP_OVERSELL_BUY_RATIO=1.5 在 snapshot 侧）`∧ anchorWalletN ≤ 12`（**新 snapshot 键**=锚窗独立钱包数，aggregateWallets per-wallet 买/卖账本剔路由同研究口径）→ 拒 `oversell_residual`——「活跃度是自产的」：分仓账户在出货+盘面参与者极少，对倒制造的假活跃骗过 act 门（MOLLY AF1 act=high 跳过 cheat 整层）。**门线 0.5/12 在臂侧**（OVERSELL_MIN_BNB/OVERSELL_MAX_WALLETS）。独立 if 注册不进 else-if 互斥链（结构证据臂与 launchSquad 同族——首版误插链中劫持 holder_quiet_unload 的 else-if 被 Y5 单测当场抓住）。
- **四窗跨窗验证（w1003 热 v162/w1019 中 v158/w1012 中 v150/w1103 冷 v145，433 成交票）**：**9 票全负零正票 Σ−0.147**（MOLLY −0.0654〔超卖 1.10B/8w〕/ZEC −0.0627/BI −0.0035〔1.20B〕/OOC −0.0098〔1.44B〕/nissan −0.0058/calico・FROGE・岳不群・FLOW 平），与 FP26/27/28 命中面零重叠（MOLLY 或被 FP28 先拦=净增量 8~9 票）；**182 真模块端到端重放（buildBuyPointSnapshot+evaluateFactorPreBuy 真函数链）9/433 精确命中净 −0.147 与研究口径零偏差**（首跑 w1003 全漏=e2e 脚本信号查询被 PostgREST 1000 帽截断致锚 null 的脚本 artifact，分页修复后精确对齐）。
- **两腿缺一不可=组合分离**：超卖单腿 92 票 Σ+0.71 正（creator 预留筹码兑现遍地——Tiltpad +0.246/ASTER +0.15/PIKACAT +0.28 正票都有「买 0.00 卖 0.3」钱包）；钱包≤10 单腿 114 票 Σ+1.21 正（小盘本身非空头信号）；合取才全负。敏感性：钱包 12→14 翻正（Σ+0.047，13/14 钱包票有真实参与者群——**钱包 ≤12 是硬腿**）；量线 0.4 引 2 正票 Σ0.023/0.6 丢 4 票=0.5 最优带。
- **同轮否证勿重跑**：①等额同块买入簇（56 票 26 正 Σ+1.35——GMGN 跟单生态常态，memes +1.43 即 7 钱包等额 0.11 跟单）无分离力不可立法；②self-wash 同钱包先卖后买 ≤120s（11 票 3 正 Σ+0.29）无分离力；③**「同步卖出」维度买点不可见**（三胞胎 07:32:01 才同块卖、买点 07:31:54 看不到——买点门只能用锚前可见形状，同步卖出腿只能做卖出侧信号 T161/T167 同族）——时序约束入档。
- **覆盖缺口（知情）**：**CI 型（纯对倒无 transfer 超卖）不在域内**——CI oversell=0（creator 0.625/0.497=1.26 倍、对倒手 0x7f28 0.889/1.004=0.88 倍均真实买卖闭环），且 FP28 因 ath 41.1 恰过 40 线 1.1pp 漏（对倒堆出的假 ATH 污染「从没拉起来过」语义）——CI 型出路=creator 维度（0x6ce5 三天 92 票连环发币工厂指纹/creator 31s 全清），需 wss_events creator 查询=新数据依赖，**另案研究不混本臂**；工厂票全窗仅 CI 骗过门链（92 票中 10 票触发信号 9 票被拒）。
- **实现**：buy-point-snapshot computeBuyPointDerived 加 oversell 三键（oversellBnb/oversellerN/anchorWalletN；wallets 空=全 null 容缺；0=有证据零值）；factor-pre-buy-check FP28→FP29+armOversellResidual+独立 if 注册（evenSplitCrew 后）+gates 门行；导出 armOversellResidual/两常量。
- **单测**：factor_prebuy 236→**243**（AA1 四窗案值 MOLLY/ZEC/OOC/BI/AA2 两腿缺一不可〔钱包 13/14 放=硬腿〕/AA3 边界 0.5 恰线拦 0.49 放・12 拦 13 放/AA4 null 容缺/AA5 独立 if 非互斥〔FP26 同场双码〕/AA6 gates/AA7 版本）；buy_point_lib 加 V 段六条（V1 MOLLY 案形状 1.321/1/8・V2 CI 反证 1.26 倍不算超卖・V3 倍率两侧 1.47 放 1.53 拦〔「恰 1.5」=浮点噪声边界无语义〕・V4 单户尘门 0.29 外・V5 伪钱包行零钱包全 null・V6 两户合计口径）570 断言；版本断言 8 处→FP29（act_front_gate/buy_point_check_service 同步）；cheat 三件套回归全绿。
- **余留**：生产灰度随 factorCheck.enabled 待放行（FP26/27/28/29 同批）；CI 型 creator 维度另案（用户已示「要不要并行开案也请示下」待裁）；famous 连续尘埃现象〔famous-continuous-dust-sell-run memory〕攒案例中与本臂正交。

**T198/FP30 机器持筹垄断臂（2026-11-20；案源=同日 router/GMGN 标签两轴否证研究链收口——用户起点「这个活跃度算高吗？」0x4fe71b03〔bt-v162 庄 55s 脉冲案：AF1 act=high→high_skip 跳过作弊门、r60=0.8、画像命中 99%、流量轴全场最干净却 top1 净持仓 63%〕→ 用户依次提案 router 入口轴（四窗否证：r60<10=利润主体带 +3.45 含 28ad +1.43/ba5e +0.68，拦=自断利润）→ GMGN 画像标签「两相印证」（命中覆盖率≈全体无方差）→「得看比例」（有梯度无负袋：占比 <30% 胜率 65%→≥90% 43% 每格净正）→ 2D 矩阵（两轴独立无交互门）→「其它标签」（tags 轴：gmgnUser 更锐利同款梯度不可拦、**arbBot 流量 ≥20% 首个跨窗负袋** 18 票 −0.29）→ **用户洞察「我觉得还得看一下买入点位的持仓比例，不能光看参与者」→ 持仓口径立刻分开流量分不开的赢/输**（28ad top1 29%/正持人 8 筹码摊开 vs 死盘 top1 36~76%/正持人 3~7 坐着等接盘；arbBot 持筹 ≥30% 23 票 6 胜 −0.23 四窗全负且 28ad 24%/ba5e 0% 天然门外）→ 用户裁定「arbBot 持仓占比直接落因子门」+「profile 预加载到内存切勿每次取」）**：

- **立法**：`arbBotHoldCircPct ≥ 30`（**新 snapshot 键**=arbBot 组净持筹占在场流通——组=GMGN 画像 tags ∩ {arbitrager, sandwich_bot, wash_trader} 并集钱包集，净持筹=Σ(buyTok−sellTok) **可负**（组清仓离场→负值恒放行=方向安全，卖光的不坐庄），分母=Σ正净 D3.35 在场流通同域；wallets 剔聚合路由伪钱包同口径）→ 拒 `arb_bot_holdings`——「机器坐着筹码」存量口径死盘：套利/三明治/洗盘机器组合计坐掉三成在场流通=无有机持有人纯机器互吃；**流量轴结构性失明的补集**：机器买完停止买入后流量降回 11~18% 但筹码坐着（0x788fd8a9 流 11%/持 45%、0x64ed2dab 流 9%/持 61%——流量版 ≥20% 线漏 12 票被本口径接住）。线值 30=四窗校准（10~30% 带 +1.93 正不带中间带；25~30% 贴线 8 张观察未拦其中 3 张已被 holder_scatter/fam_holding_thin 接住）。独立 if 注册不进互斥链（存量口径与流量/结构臂正交）。null（钱包集未注入/wallets 空/Σ正净 ≤0）容缺不拦〔宁漏不冒充〕；空集（表空/查询失败）→ 0 有证据零值 fail-open 臂钝化。
- **四窗跨窗验证（w1003 热 v162/w1019 中 v158/w1012 中 v150/w1103 冷 v145，433 成交票）**：**23 票 6 胜净 −0.226 四窗全负**（w1003 12 票 −0.147/w1019 6 票 −0.040/w1012 1 票 −0.009/w1103 4 票 −0.030），误伤 6 张最大 +0.032 零大赢；**182 真模块端到端重放（真 snapshot+真门+真画像库 625 址）23/23 逐票精确命中净 −0.226 与研究口径零偏差**（0xcbc1b4cb 91.3%/0x5333dbdb 75.7%/0x64ed2dab 61.3%…）；28ad（arb 持 24%）/ba5e（0%）门外=与流量版本质差异：重启团伙票流量上与死盘同形、存量上筹码摊开，**人群质量轴负端不可拦的结构性天花板（28ad 第三次逃生：gmgnUser≥90%/画像 93%/arb 流量 15% 全中）在存量口径下天然解除**。
- **实现**：①buy-point-snapshot computeBuyPointDerived 第三参 `arbBotWallets`（Set 注入制——**snapshot 侧零 DB**；famousRoster 同款单测可注入；未注入=null 容缺=旧 runner/离线工具零行为）产 `arbBotHoldCircPct/arbBotHolderN` 两键；②BuyPointCheckService：`ARB_BOT_TAGS` 常量+**ctor 预热**（factorEnabled∨enabled 即 fire-and-forget 分页 keyset 拉全表→实例级缓存**每进程恰一次查询**，用户裁定信号路径零查库；deps.arbBotWallets 直注=单测零 DB 路径；失败空集 fail-open warn）注入 factorCheck 与 BP 门两 snapshot 构建点（BP digest 同步带键留痕）；③factor-pre-buy-check FP29→FP30+armArbBotHoldings+独立 if+gates 门行。静态快照语义=更新须重启进程（famous/smartBot 同款，回测前视近似知情接受）。
- **单测**：factor_prebuy 243→**250**（AB1 案值 61 拒/AB2 边界 29.99 放 30 恰线拦/AB3 null·undefined 容缺/AB4 负值放行〔清仓离场=28ad 语义护栏〕/AB5 独立 if 与 oversell 双码/AB6 gates/AB7 版本）；buy_point_lib 加 W 段七条（W1/W2 rowsA 手算 55.08%/13.69%・W3 未注入 null・W4 空集 0・W5 组员清仓 0/0・W6 组净负 −200%・W7 伪钱包剔）570 断言；check_service 41→**43**（FP5 **预加载恰一次锁**——两评估零重复查库〔用户裁定锁〕+标签过滤、FP6 直注命中 33.33%+空集钝化）；版本断言 FP29→FP30（act_front_gate 同步）；cheat 三件+signal_gate 回归全绿。
- **同轮研究存档（memory/router-entry-gate-not-viable，同类提案先查勿重跑）**：router r60<10 拦截=利润主体带否证；画像命中无方差（库=全体活跃者，BSC meme 活跃圈仅 ~3-5k 人）；画像占比/gmgnUser 占比=胜率梯度真实（<30% 65~69% 胜）但无负袋=只配正向倾斜候选；arbBot 流量 (0,5%)=全场最优带（60% 胜 +4.03，套利机器只去有真实流量可套的盘=流动性在场信号，正向倾斜候选第二轴勿拦）；流量版 arbBot≥20%（18 票 −0.29 四窗全负）攒批并入本臂域；[10,30) router 带三格全负 n=11 攒批；fresh_wallet 历史不可用（当下态标签）；真「钱包是否 GMGN 用户」实时验证路径=PP1 观察段+T116b 买点帧（T193 余留）。
- **★平台归因边界（2026-11-20 用户质询「router 只针对 flap 代币，我们分析对象是 flap 吗？」引出的混淆修正）**：四窗实验全部 platform=both，**433 成交票=426 flap+7 four.meme**——GMGN 聚合路由流量**只出现在 flap**（flap 锚窗路由 count 占比中位 70.4%、four.meme 中位 **0%**=four.meme 交易不经 9 址路由合约）；**T198 命中面 23/23 全 flap=验证域 100% flap**，four.meme 域零命中样本（28ad 24%/ba5e 0% 均在门外）——臂在 four.meme 上保持键计算+容缺方向（画像库含 four.meme 交易者，28ad 画像命中 93% 实证），无数据支撑拦或放=知情边界入档。**同轮归因修正（router 轴否证的机理叙事）**：r60<10 带 +3.45 中 **+2.20 来自 7 张 four.meme 票**（28ad/ba5e 所在平台=结构性零路由，非「直连流是利润引擎」）；flap 域内部 r60<10 带 39 票 +1.25 亦正、r60≥30 带 376 票 +4.37——否证结论不变（拦 r60<10=杀 four.meme 全域+flap 低渗透带）但机理=平台+GMGN 渗透度混合效应；gmgnUser/画像占比/arbBot 等**标签轴机理与平台无关**（GMGN=钱包级标签，28ad/ba5e 两张 four.meme 票的 gmgnUser 91%/画像 93%/arbHold 24%/0% 均正常算出=跨平台可用实证）——限定的是**校准与统计的样本域**（98% flap），four.meme 域为「零命中样本未验证」非「不适用」；机理上平台绑定的只有 r60 轴自身（four.meme 恒 0%）。G17 N 通道（CD374 routerEntryBuyPct）在 four.meme 语义=恒 ≈0%（M4GA 被拦案即实例）=已立法域行为不受本修正影响。
- **余留**：生产灰度随 factorCheck.enabled 待放行（FP26/27/28/29/30 同批）；25~30% 贴线带 8 张观察（3 张已被他臂接住）；画像库维护=182 每一两天增量跑（T193 节奏）；arbBot 集重启生效=实验进程生命周期内静态；four.meme 域命中面样本随新窗攒（当前零样本）。

**T199 断流/冷盘卖出创建页可配置化（2026-11-20；案源=0x4509204c…7777「下雨了」bt-v163〔7d60bc05〕burst 承接冷盘批2 快线卖飞案——用户看 signals 页点名「这个票的断流卖出有点太可惜了」并提出生命周期假设「代币基本没被交易过=无注意力沉淀，burst 买入期可能不够」，随后追加工作指令「断流卖出机制作为实验的一个配置项或者说作为交易策略的一部分，跟买入/卖出策略一样做到可以配置」）**：

- **案发形状（0x4509 flap，2026-10-03）**：14:47:16 出生→开盘 70 笔（买 4.73B/卖 3.74B/30 钱包，3 分钟）→**730s 完全静默**→15:02:21 复活（老持仓出货+回补）→15:03:13 P2 腿 fire（AF1 act=low∧sbw=burst→burst_exempt 跳 cheat 直进 BP 过）0.2B 买入 @5.98e-9。**批1 免死实况**：crew 窗平密度平手（4 行=4 行）first-found 判给更早的 [15:02:26-30] 窗（{c2dee6,ffbd5a}），fire 同秒波内续买 b6864c/0x427739 合计 0.218B 被计入「承接」→w1Bnb≥0.1 批1 不触发（误标但良性=多活 8s）。**15:03:13→15:03:37 本票零 tick→批2 快线 @23s（枯竭 8s）15:03:37 全清 @+8.62%（0.0172B 落袋）**；**真承接 0x671f57 0.198B 于 fire+28s 到场=卖出后 4 秒**，随后 153 钱包/买 19.4B 涌入，15:13:54 峰值 4.873e-8≈卖价 7.9 倍（错过 ≈+690%）。若只有 30s 兜底（无快线）：28s 承接 0.198≥0.05→30s 解除→仓位存活。快线立法时已知收益仅 531d 一案 −0.011 差值（23s 卖 −0.044 vs 兜底 −0.055），本案为快线已知成本面首次出现「迟到大流量」形状（与 T189 知情代价面「迟到流量型小正票 −0.016~−0.048」量级完全不同）。
- **用户生命周期假设存档（未立法）**：「代币基本没被交易过→无注意力沉淀→burst 后承接来得慢」——本案语义=「burst 波窗前长静默（730s）的死票复活」，非「全史零交易」（开盘段有真实流量）；可操作化判据候选=波前静默时长（burstLastGapSec 族已有锚），**阈值立法须四窗跨验后再裁，本案仅取证存档**。
- **落地（纯配置化，机制线值零改动）**：创建页新增「🛑 断流/冷盘卖出」区——stallClose（勾选+stallMs/minTickBnb/almostLaunchStallMs/breakdownStallMs 四键）与 burstCooldown（勾选+五键）双块；物化「关=不写段」（引擎无缺省）；stallClose 勾选但断流门空→落默认 50000（防「段在而 stallMs 未配=引擎侧关」的假启用）；**web 复制链此前静默丢这两段的缺口同批闭合**（回填表单→提交显式重写 round-trip；此前只有 CLI clone-experiment.cjs 携带）；服务端形状校验（脏对象/越域 400+`check2Sec>check1Sec` 死配置拦截）；virtual/live/回测三态同读不剥离。模板 sendFile 按请求读盘刷新即生效，web-server.js 路由改动须重启 web 进程。
- **对拍建议（留给后续裁定）**：克隆 bt-v163 对照臂 `bc-confirm-sec 8 vs 600`（600=事实砍快线只留批1+兜底）跑同窗对拍，量化快线净贡献后再裁快线存废/生命周期条件化。
- **T199b 死票复活形状跨窗研究结果（2026-11-20 同日，六窗 392 成交买点/285 mechanical burst，v140/v145/v155/v156/v158?/v163，脚本 `scripts/tmp-silence-burst-study.cjs` 182 跑，T189 源码级逐秒重放）**：①**假设方向成立**——波前静默越长即时承接率越低：首承接 ≤15s 到达率 A(<10s 连续盘,n=130)=80% → B(10-60s,n=86)=56% → C(60-300s,n=39)=49% / D(>300s,n=30)=57%，30s 内零承接 A=4% → C=15%/D=10%（「无注意力沉淀→跟随者来得慢」机械成立）；②**但快线大错过不集中在死票桶**——快线杀 56 张中前向+10min >50% 共 9 张，静默分布 5 张 <60s / 3 张 60-300s / 1 张 ≥300s=**静默条件化不制导**；③**主导杀手是批1 非 5 秒抢跑**——D 桶 30 票批1 杀 20/快线杀 4/兜底 1/解除 5；首承接落在 (23,30]s 的翻转面全窗仅 ~9 张且部分已被批1 先杀（D 桶两张 (23,30] 承接票均 w1@15s 先杀）——**快线 vs 兜底的判定差异面极小**，与快线立法时已知收益仅 531d −0.011 相互印证；④**「等更久」不是免费的钱**——D 桶被杀票 +10min 前向上界看着肥（若干 +50~155%）但**实际整轮 ROI 中位 ≈0%/多数 ≤0**：复活行情到来前常有中间静默窗，现行 stallClose(50s) 同样会杀，上界吃不到（0x7f326b12 前向+154.5% vs 实际+3.7%/0x2cb845ba +61.9% vs +5.5%）；⑤**0x4509 未进研究 universe 暴露 crew 窗 tie-break 缺陷**：`locateBurstCrew` 平密度（4 行=4 行）first-found 判更早窗，把贴 fire 真波（15:03:12-13 四户 0.416B）换成旧波（15:02:26-30 两户 0.148B）→ 机械门(crewBnb≥0.29)滤掉本案、引擎侧同秒续买 0.218B 误计承接救活批1——**平手取 crewBnb 大者（或更晚窗）值得修**，但注意修后本案批1 提前到 15s 杀=修 tie-break 与延长耐心是两件独立事。**结论：T189 主设计（批1 主杀+快线边际小）跨窗基本站得住；0x4509=批1 误活+快线 5 秒抢跑的双层巧合尾部事件；快线存废可用 T199 配置开关（bc-confirm-sec 8 vs 999）克隆对拍量化，预期差异小**。
- **T199c crew 窗平密度 tie-break 修复（2026-11-20 用户裁定「还是修复（虽然救不了本案）」）**：`locateBurstCrew` 旧形状 `n > best.n` 严格大于=first-found 判更早窗——0x4509 案真波（贴 fire 4 户 0.4159B）与旧回补簇（[t-47s,t-42s] 恰好 5s 边界含两笔卖单，4 行 buyBnb 0.0988）平密度 4=4，crew 判给旧窗 → 波成员同秒续买 0.218B 误计承接救活批1（fire+24s 才被快线杀，真承接 fire+28s 晚到 4s）；另一 manifestation=卖单簇赢密度时 crew 可为空集（承接全量误计、机制欠火）。**修复=平手依次比 ①窗内买力大者（CD402 量级线同逻辑）②窗末更晚（贴 fire——crew 语义锚=「触发我们买入的那波」）**，`(n, buyBnb, endMs)` 字典序降序。**影响面（tmp-4509-tiebreak-impact.cjs，六窗 307 armed，旧/新逻辑独立副本对拍）**：crew 换窗 42、判定翻转 10——**全部同向=卖出提前到批1@15s**（正确剔除假承接），其中 2 张晚卖价差 −35.8%（0x3816a4ab）/−23.7%（0xa9fc1e0c）=早卖躲过 decay、3 张 release 误活改杀（实际 −2.4/−3.6/+2.0%≈平）、其余价差 ≈0；另 22 张旧空 crew 票（卖簇赢密度形状）新进机械 armed、0 张反向退出——**修复方向温和正确化**。单测四夹具（0x4509 事故现场反证〔w1=0 批1 15s 触发=知情效果〕/买力第一序/等买力窗末兜底/卖簇不产空 crew）24/0 全绿。**知情边界：修复后 0x4509 死得更早（15s）不救本案——与延长耐心是两件独立事；T189 主设计（批1 主杀）跨窗站得住（T199b）**。

**T200/FP31 fam_holding_thin 中等跟单豁免（2026-11-20；案源链=bt-v163 全臂对拍 5 张「方差」票深查——YC 0x4307e2fc…7777 同时刻 pass→fam_holding_thin 翻转=FP3 输入 famous roster 跨天环境漂移误拦 → 用户提出 famous 跟单假设「不怕 famous 砸盘（除非买很大），怕的是买入后大量跟单形成卖压；跟单不多（burst 它发起）可买」→ 四窗〔w1003/w1019/w1012/w1103，sender 完备〕famous 在场 98 票真 snapshot 重放验证：宽定义〔首买后全窗非 fam 买〕fam<0.2∧跟单≥1.5 唯一负组 7 票 29% Σ−0.104 表面支持；用户再裁 slot 级窄定义「同 slot 交易以及之后 1-2 个 slot，再远的归因于 famous 有点过」→ 归因确实更干净〔蚊脑 0x..宽 3.39B 窄仅 0.002B=宽定义远端堆积错归因〕但形状变 **U 型非单调**：零响应 <0.05B 5 票 win20%〔对倒无人问津〕/中等响应 [0.05,0.2) 7 票 **win71% 最好带**〔有机热度〕/重跟单 ≥0.2 13 票 win31%〔泡沫〕；fam≥0.3 大买域跟单再重也正〔29 票 Σ+2.07 memes/PIKACAT 在此〕；famous 老仓〔首买距锚>180s〕17 票 win82% 最稳 → 用户裁定「中等跟单 0.05~0.2 可以先豁免」）**：

- **立法**：FP3 一法薄盘分支（soldRatio<0.70 ∧ totalBuyBnb<3 ∧ wallets>0）命中且 `famousFollowBnb ∈ [0.05, 0.2)` → 豁免放行（branch=`fam_holding_thin_exempt_follow`，reason=null 留痕 trace 带 famousFollowBnb+followExempt）；带两端外（<0.05 零响应/≥0.2 泡沫）照拦；**豁免证据缺席（famousFollowBnb null=famous 首买 block 缺失）不豁免保持拦**（宁拦不冒充——原 thin 证据仍在场）；dumping 分支与二法收割不受豁免影响。版本 FP30→FP31。
- **新 snapshot 键 `famousFollowBnb`**（famousTraces 同源循环）：famous 群体首买 block 起 3 slot（block 差 ∈[0,2]≈2.25s）内**非 famous** 买入合计——slot 级窄定义（用户裁定口径）；famous 自买/首买前/差 ≥3 不计；首买 block 缺失 → null fail-closed。
- **效果口径**：thin 分支四窗成交面仅 3 票存在感极低=本豁免主要价值在前瞻保护 + YC 类 roster 漂移误拦减害（中等带票不再被误拦）；U 型两端带（零响应/重跟单）照拦维持原判。
- **单测**：factor_prebuy 250→**256**（AC 段六条：豁免带边界 0.049/0.05/0.199/0.2/null/证据缺席 trace 双留痕/dumping 分支隔离/常量线/版本）；buy_point_lib X 段三条（slot 口径锁：同 slot 0.3+差1 0.1+差2 0.2=0.6、首买前/差3/famous 自买不计；famous 全 BUY block 缺失 →null；无命中 →null——⚠夹具坑：famous 多笔买时 famFirstBlock 取有 block 的最早笔，测「缺失」须全笔置 null）；版本断言 16 处→FP31；check_service 43/0。
- **研究留档（memory famous-follow-slot-study）**：宽 vs 窄定义差异、U 型全档、fam≥0.3 域全正、老仓 82% 最稳、7 票组拆解（常乐猫/社保/미티=真即时跟单 vs 蚊脑=纯远端堆积）；后续观察点=下窗 famous 在场票积累后重裁（U 型两端带是否需要独立臂/零响应带是否有立法价值）。

**T201/FP32 大户推迟门 G2 迁入因子过滤模块（2026-11-20；案源=행복의 날개 0x7b0c9b1b…7777〔flap quote 盘，bt-v163 7d60bc05 win1003 48h 全臂〕用户排查「代币创建阶段为何没有信号」引出——逐 tick 手工重放定位=t0 腿在 08:31:55（age 26s）唯一帽内窗六条件首次同时满足、唯被 G2 大户推迟门拦（4 个 ≥0.19B 大户 26s 内毛买 1.22B≥1 → 推迟到首笔交易 60s 后），60s 后价格已在 +28.5% 帽上至 08:41:36 才回落；**condition 层拦截零留痕=排查痛点的直接证据**（页面上连「未成交信号」都没有——信号行只在条件串为真 fire 后才落库）**；用户三连裁定：①「还是 A 吧，因为类似的阻挡模块，都是放在因子过滤模块中的」（A=FP 普通臂拒=消耗 maxTriggers+T110 信号桶，知情接受）②「放到因子过滤模块后，才能支持比较复杂的策略（后续的改进）」③「所以先做这件事」）**：

- **迁移形态（T180/FP17 launch_squad 同款先例照抄）**：G2 大户推迟门自 ladder v33 条件串整段撤出 → FP 因子门新臂 `big_buy_defer`（FP31→FP32）；**判定线与条件串时代逐字一致**：`launchBigBuyBnb ≥0.79 档 → 推迟到 sinceFirstTradeSec>45、≥1 档 → >60（T151/T169/T173 三代线不动）、深破 launchMinVsFloorPct<−10 豁免`；键缺席（launchDefer null=截窗未覆盖出生段/零买；sFT null=窗内无可靠买价）不评=放行（老票 sFT>60 域放行语义等价，launchSquad 同约定）；臂序挂 launch_squad 后=绝对 veto 优先认领。
- **消耗语义变化（用户知情裁定）**：FP 普通臂拒=fire 已消耗 maxTriggers+T110 信号桶——推迟窗内近触发现在**落行留痕可定位**（signal 行 factorCheck 段 gates 带三锚值+signals 页 ②🚫 徽章），代价是推迟期触发烧桶、60s 后入场改由剩余腿/触发数接棒（此前 condition 层被挡不消耗 maxTriggers）。备选 B（非消耗 defer 类）用户否决——一致性优先。
- **新 snapshot 键 `launchDefer` 三锚**（buy-point-snapshot `computeBuyPointDerived`，FA launch 键镜像，T180 launchSquad 镜像样板）：`bigBuyBnb`=出生窗（dt≤90）每钱包累计买入（≥0.001=FA minTickBnb 尘 tick 不进因子镜像；raw 全量含复购不滤 outlier——「前期买入太多」历史事实载体口径）经 T172/T173 同块等额合并（首买同块四位归一全等 ≥2 钱包组=一个「用户」，指纹尘门 0.01=FA earlyUniformDustBnb 镜像）后、单钱包/合并组累计 ≥0.19（T169 线）者合计；`sinceFirstTradeSec`=锚末−首笔可靠买价时刻（T149 口径镜像，谓词与 firstBuyRel 同款 !outlier∧priceBnb>0）；`minVsFloorPct`=T145 锚窗版已有键直传（深破豁免腿复用零重算）。**跨层对拍**：案源形状 1.2207/分单累计 0.7/等额合并 1.1176 与 FA W/X 段同值。
- **实现清单**：①buy-point-snapshot 常量三枚（BP_LAUNCH_DEFER_{MIN_TICK,UNIFORM_DUST,BIG_BUY}_BNB）+launchDefer 块+return 键；②factor-pre-buy-check armBigBuyDefer+常量六枚+臂注册（launch_squad 后）+gates 门行（`大户合计XB 距首笔交易Xs 破发X%`）+版本 FP32+导出；③deploy 脚本 DELAY_GATE 常量+拼腿行删净（T180 同款迁出即删）、ladder v33→**v34**、腿/库 description 补 v34 叙述；④FA 侧零改动（launchBigBuyBnb/sinceFirstTradeSec/launchMinVsFloorPct 键与消费者保留——G1 首两波门仍引用 sinceFirstTradeSec/launchMinVsFloorPct，纯镜像源头不动）。
- **单测**：launch_bundle W 段改臂形（W2~W4h 案例矩阵逐条翻转对拍：heavy/mid 两档/驴党贴线/Ardot 浅破/油宝 −6.3 带/深破豁免边界 ±10/键缺席五形状+floor null 照拦；W5 迁出锁=deploy 无 DELAY_GATE 残留+FP32 臂在位）143/0；factor_prebuy 新 AD 段七条（案源 1.22@26 拒+gates 三锚展示/sFT>60 释放/两档矩阵/深破豁免/launchDefer null/臂序 squad 先认领/版本+六常量线）+版本断言 FP31→FP32 全量 13 处，263/0；buy_point_lib 新 T2 段八条（U1 案源 1.2207+sFT=21/U2 等额合并 1.1176 跨层对拍/U3 分单累计 0.7/U4 outlier 不设 sFT 锚但资金照计/U5 截窗 null/U6 尘 tick 不入账/U7 minVsFloor 直传+无常量平台 null）579 断言全绿。
- **余留**：①库部署 v34 须 182 `--commit`（本地 dry-run validateLegs 零错误、版本 33→34、14 腿条件串已无 launchBigBuyBnb 引用）；②**灰度随 `fourmemeWs.buyPointCheck.factorCheck.enabled`（缺省 false）**——生产 factorCheck 未开前 G2 等于退场（v34 条件串已不带该门），与 FP17/FP26~31 同批放行即恢复；③对拍建议：同窗克隆 v34 vs v33 看推迟窗内信号行落痕与「消耗致 60s 后入场由次腿顶上」的实际时点位移（本案形状预期：:55 两条 big_buy_defer 拒行+t0 桶耗尽后 08:41 由 t0a 接棒）；④大户卖压分解研究（用户假设「大户买入引入的卖压不仅来自大户自己」——本案 :55 五倒手钱包同秒清仓 0.73B>大户自身残余 0.61B 支持）与「大户已清仓提前解除」臂=后续复杂策略候选，迁移后可在 FP 模块内直接实现（正是本次迁移的动机②）。

## T202 策略库二期：交易策略唯一来源改造（架构案，2026-11-20 用户需求「为了更加便于对效果进行测试，对比等等」）

- **需求四条原文裁定**：①实验配置只指定一个交易策略（存策略库；含买/卖/断流卖出具体策略+因子过滤器/Jev 活跃度检测/购买前检查等模块版本号；内容不进实验 config；卡牌/交易额属实验层）；②凡在策略中的配置实验不再拥有，只通过策略 ID 从库获取，**不需要前向兼容**；③当前交易策略拷贝入库、库中旧条目可清除；④模块经版本号引用，代码只维护 ~2 版。**四项设计追问裁定**：版本语义=启动时取最新（库是唯一真相源，改包重启生效）；包范围=买/卖腿+stallClose+burstCooldown（factorSellFilter 留实验层）；**卡牌张数全部入策略**（用户改口「把卡牌的配置信息也全部纳入到交易策略中好了。但是卡牌对应的 BNB 额度，依然是实验层配置」——仅 perCardBNB 留实验层）；四模块独立版本（cheat 与 actFront 拆开）。
- **表重塑**：strategy_library v2——side/legs 两列退役换 `definition jsonb`（buyLegs/sellLegs 非空数组 CHECK+name UNIQUE+version 乐观并发保留）；v1→v2 幂等迁移（DO 块按旧列在场判定一次性 DELETE 旧条目）。部署红线沿用：DDL 先于新代码在 182 执行。
- **引擎接线**：`AbstractTradingEngine.initialize` 插 `_resolveStrategyPack`（dbManager 查库——引擎进程查库是现状非新增；modules 版本键经 `src/market-analysis/module-registry.js` 注册表解析为具体代码代次 FP32/D3.81/AF1/BP69，未知键 fail-fast 拒启）→ 缓存 `_strategyDefinition`+写回 `config.strategyResolved={id,name,version,resolvedAt,modules}` 审计（best-effort 失败仅 warn）；`_buildStrategyConfig` 薄读缓存（两引擎组装点零改动）。**门链 enabled 合成注入**：`_packMod(m)=modules[m]!=null`——cheat/BP/FP 经 ctor cfg 注入（两 Service 零 diff，规避并行会话 CD424 冲突）、AF1 换引擎旗；stallClose/burstCooldown 两引擎切包源（回测 parity 天然一致）。**旧内嵌腿拒启**（throw 指引 clone --pack 转换）；启动日志新增「📦 策略包解析」行、门链汇总行改打包版本。
- **web**：POST /api/experiments 必填 `strategyId`（uuid+库存在性+validatePack 双保险 400）；旧腿载荷/四 enabled 键/顶层 stallClose/burstCooldown 携带即 400；创建页腿 UI→**策略包选择器**（包信息卡+腿全文折叠；复制链携带 strategyId、旧形状源提示手选包）；/strategy-library 页改**策略包编辑器**（双侧腿编辑器复用+机制段表单+模块版本下拉 `/module-versions` 注册表单一真相；**「从旧实验导入」=旧形状迁移路径**：腿+stall/burst+门链旗→modules 推断）；详情页策略区渲染包卡+strategyResolved 审计+包 definition 全文。
- **脚本**：`deploy-trading-strategy.cjs` 新建（唯一部署通道；条目 `trading-standard-v1`=买 ladder **v34** 十四腿〔自 HEAD 旧 deploy LEGS 逐字重建——bt-v163 模板仍带 v33 条件串 G2 未迁出，故买腿不走模板提取；cards:4 按张数入包裁定烘焙补齐〕+卖 18 腿/stallClose{50s,0.01}/burstCooldown{}〔自 bt-v163 config 逐字提取，卖腿 cards='1' 字符串规范化为数字=引擎 normalizeCards 等价〕+四模块 v1；validatePack 预检+同名 upsert 键序无关比较）；旧 deploy-signal-source-strategies.cjs 退役 tombstone（防 --commit 复活旧形状入库）；clone-experiment.cjs 重写（Tier1 门链注入/cards:4 补/stallMs 标准化全废=包拥有；`--pack <名|uuid>` 旧形状必填转换/新形状换包对拍；stripPackOwnedKeys 剥归包键留痕；LIVE_STD 剥五 enabled+两机制段保纯 ops）；backtest-token-case.cjs `--lib`→`--pack` 整包换（混搭对拍=先建混搭包——腿不可内联不变式）；scan-unknown-factor-conditions 适配包形状（新形状实验经库扫 definition、包缺失=finding）。
- **单测**：新 `_test_strategy_pack.cjs` 44 断言（module-registry fail-fast+v1→具体版本映射/validatePack 全规则含 stall/burst/modules 未知键与顶层键白名单/_resolveStrategyPack 三分支含写回 best-effort）；clone 单测重写 48 断言（stripPackOwnedKeys 六处剥离+幂等/applyPackReference 四分支/Tier2 ops 无 enabled）；两全引擎构造测试（embedded_collector_architecture/gang_architecture）改直填 `_strategyDefinition` 免 DB；gmgn_check_layer 补 T110 throttle 桩（存量缺桩自 T110 回测接线起 C 段不可达，HEAD 对照实锤后顺手修）；act_front_gate 装载断言迁 `_packMod('actFrontGate')`+FP 版本断言修漂移（FP28→FP32）；buy_phase_routing F 段断言迁 T202 web 链路（库页 legLine 轮次/创建页无腿收集/复制链 strategyId/详情页包卡）；launch_bundle/cheat_crew_roster/since_entry/factor_prebuy 四件读旧 deploy 源码的版本锁断言全部迁 deploy-trading-strategy.cjs 烘焙文本（G1/G3/G4/G5 门串逐字在位验证）。**全量 264 件并行扫：16 失败全部与 HEAD 重合=存量**（worktree 对照法；keyset_paging 为 CLAUDE.md 已载待裁定项）。
- **部署序列（182，严格顺序）**：①SQL Editor 执行新 create-strategy-library.sql → ②deploy-trading-strategy --dry 核对→--commit 入包 → ③git pull+重启 web-server → ④**先建新基底回测跑通短窗**（clone bt-v163 --pack trading-standard-v1；旧 bt-v15x 基底新代码拒启=对拍链靠此接续）→ ⑤live 维护窗口停旧起新 → ⑥存量旧实验行一律不动（红线）。
- **余留**：①182 部署序列执行（DDL→deploy→pull→新基底）——生产生效点；②旧 live 实验恢复链 clone --pack 走查（live-restore-alignment checklist 的「⛓ 门链配置」核对行换「📦 策略包解析」行）；③T161 famous-trim 两腿随首包入库（docs「待验」标注维持——包版本演进时再裁去留）；④混搭包工作流首次使用时验证库页导入路径。

## T203 FP 拒后门内重试机制（signalGate.fpRetry，2026-11-21 用户裁定立法）

**案源**：bt-v164（9e9163de，w1003 48h，v34+FP32 包）0xb6eeb994aa5ea8e2b5bd4fde8e57e15b0ecd7777（flap）被 FP28·早窗启动失败死盘拒——用户指出「信号对应的买入之后立即跟着有买入，实际上是一波小的 burst，信号在 burst 中途触发导致没检测到」。取证（tmp-fp28-b6ee-case.cjs）：触发腿=buy_0 最早臂（`buyVolumeBnb>=1` 里程碑），t-1s 那笔 0.198B 点火买单恰好把累计买入推过 1 BNB 门槛 fire——**信号被点火买单本身引爆，锚落在点火波前部**；FP28 三腿 `ath26.8<40 ∧ 龄72<90 ∧ 尾7s买2笔` 全中，而那 2 笔就是点火单自己（0.198+0.096）。burst 本体在 +99~105s（13 笔 0.31B），锚时不可见=防前视正确；**结构性缺陷=锚相位**：用户思想实验「延迟 2 秒发信号是不是就能通过」——成立，+2s 锚的 7s 窗数到 4 笔（0.074×2 进窗）→ t7N 腿失效 FP28 放行。与 Missy 案（5s→7s 窗宽边界）不同类：这不是窗宽问题，是「锚落在波的哪个相位」的无信息随机性——里程碑/抢速类触发天然落在波前部，t7N 数出来必然 1~2。

**机制机制排查（为什么 maxTriggers=2 没救回）**：T110 冷却检查在信号落库**之前**（admit 即记账），+1s 的再触发 tick 被 3s 冷却吞掉（不消耗触发但也不发射）；冷却过后下一 tick 已 +31s，`actTotalBnb` 衰减到 0.026<0.1 条件已死，第二触发永不发生。

**批量取证（tmp-fp28-ignition-scan.cjs / tmp-fp28-fpretry-sim.cjs，182 跑）**：bt-v164 FP28 拒 101 笔（纯 46/混 55）——单窗超立法时四窗总和 43 的 2.3 倍（v34 锚点碰撞面远大于旧锚验证面）；t7Bnb≥0.25 点火金额豁免面=13 中纯 7 票 Σ终值 +0.223（含 0x5859 +85.9/0x1b18 +44.5/0xb6ee +28.9 三大赢家）；「下一/下下 tick 重评」模拟=纯 46 拒票救回 18 票但救回面 Σ终值 **−0.125**、未救回面反而 +0.623（大赢家 0x5859 burst 在 +120s、0x1b18 burst 后置=重试够不着；重评救回的多为「又来几笔小买然后继续死」票）。**用户终裁（机制与效果解耦）**：「可以不用做太多分析，这相当于是给实验运行打补丁，如果效果不好，只能怪效果层面没做好」——机制件落地，经济性交给效果层验证；同日裁定重试语义归属：「冷却机制是信号触发条件之间的，因子过滤不通过之后的重试作为信号触发条件之内的事情（交易策略的一部分，不作为实验层配置，但实验引擎要支持）」。

**立法（形状 A 门内挂起重评）**：

- **`signalGate.fpRetry`**（normalizeSignalGate 新键，整数 ∈[0,10] 缺省 **0=存量腿零行为**；归策略包腿定义=效果层旋钮，实验引擎只提供能力）。`fpRetry>0` 的腿 FP 门 assessed 拒后登记 pending（同 token 覆盖=最新信号接管；纯逻辑状态机 `core/FpRetryTracker.js` 零 DB 零网络，时钟注入）。
- **重评节奏**：后续 tick 距上次评估 ≥2s（spacing，防同秒连 tick 烧穿预算）才重评；登记起 >30s 地平线过期（陈旧信号不复活，`expired` 留痕）。重评=以**当前时刻**为锚重建 snapshot 重跑 FP 三腿（live 拉到最新 tick 天然新锚；回测 anchorMs=tickTs as-of 截窗防前视）。
- **通过=同一信号续跑**：actFront→cheat→BP→执行（`_evaluateBuyPath` 的 `opts.resume` 形状：跳过条件评估/T110 admit/信号落库/`_sgRecordTrigger`/FP 门五段；signalId 直传原信号行，**不另落行、不消耗新触发、不走 T110**——冷却管触发之间的发射，重试在触发之内）；入场锚=续跑 tick 现价（重评通过即有效 fire 时刻，markBuyFire/firePrice 均以续跑点重打——避免旧锚记账虚增 profitPercent）。Jev 只花在重评通过（真有可能买）的信号上。
- **不过=remaining−1**，耗尽终态；attempts 全程累积落 `metadata.fpRetry` 段（budget/attempts[{n,verdict,reason,at}]/exhausted/expired——signals 页 JSON 可查，行状态由续跑终点自然更新）。
- **挂点**：实时=`_onFactorsUpdated` 买腿分支（observation 后 T132 前，到点本 tick 由重试路径接管防同 tick 双路径竞发）；回测=主循环买分支（debounce touch 前，**虚拟时钟 tickTs 驱动零 Date.now**、inflight 收集保回放串行语义；tickBuildSkip 跳 build 的票 pending 在场时补 build）。共享 glue 在 AbstractTradingEngine（`_fpRetryOnReject`/`_fpRetryTick`+`__fpRetryInflight` 防重入——重评 await 期双 tick 不双派发）。

**单测**：新 `_test_fp_retry_gate.cjs`（A 归一化缺省 0/合法域/非法三形状+字符串 Number 强转=maxTriggers 同款；B 状态机 budget0 no-op/spacing/耗尽/通过清/地平线/覆盖/功能代码零 Date.now；C **0xb6ee 事故现场反证**——锚时 t7N=2 拒→+1s spacing 未到→+2s 重评 t7N=4 翻转=用户思想实验机化；D 引擎胶水源码锁——两引擎 T110/落库/_sgRecordTrigger 三跳过+resume 直传 signalId+回测挂点 tickTs/anchorMs 截窗）。signal_gate_engine 旧三断言随形状更新（归一化期望对象补 fpRetry:0；门链挂点锁改 if(!opts.resume) 包裹形）。邻居 strategy_pack/strategy_library_validate_legs/clone_experiment/buy_phase_routing/live_hardening/backtest_trigger_leg/backtest_chain_order/backtest_narrative_gate/backtest_perf_probe/write_buffer_async/replay_observation_factors/experiment_stats_fifo 全绿。

**余留**：①~~生效须策略包腿显式带 `signalGate.fpRetry>0`~~ **已生效（2026-11-22 用户裁定「fpRetry 的立法交易策略更新到当前交易策略中，下次测试需要生效」）**：deploy-trading-strategy.cjs 全 14 买腿 signalGate 加 `fpRetry: 1`（最小非零值保守起步——失败重试耗 maxTriggers 预算语义下取 1；高热度四臂 recheckCondition 形状不同须两轮替换 10+4=14 全覆盖）→ 182 --commit **trading-standard-v1 v1→v2**，docs 快照同步；生效动机=金狗 JG-23 批 1 BIBI 实证（0xb6ee 案源票在 bt-v177 被 `launch_fail_dead`（FP28 判据同款 ath26.8/龄72s/尾7s买2=点火单自己）原样误拦、拒点后 ×9.8——v1 未带 fpRetry 零行为的实时证据）；引用实验重启/新建实验自动取 v2；②w1003 单窗重试面 naive Σ−0.125 的负信号留档（效果层开闸前知情：本机制在该窗救回面偏负，豁免线方向为正——两修法救的票几乎不重叠，是否同开/怎么开由效果实验裁；**金狗集合 30 票重跑=首个效果对照窗，重跑时 BIBI 若救回即 T203 首个正例**）；③signals 页 fpRetry 段暂无专用徽章（metadata JSON 可查，要展示再走 T175 冒烟流程）。

**T203c 重评间隔修订+包 fpRetry 1→2（2026-11-22 用户裁定「延迟 2 秒就没用了……不需要延迟，只要 debounce 过了就行」+「重评最多两次，一共 3 次」）**

- **案源（本尊重跑打脸）**：bt-v178-jindog-v2-fpretry（b486464b，金狗集合 a8414632，包 v2 fpRetry:1 已正确解析）0xb6eeb994aa5ea8e2b5bd4fde8e57e15b0ecd7777 仍被 FP28 `launch_fail_dead` 拒（`execution_reason: factor_gate_launch_fail_dead`，锚：ath 26.8%/龄 71s/尾 7s 买 1 笔），且 `metadata.fpRetry={budget:1,expired:true,attempts:[]}`——**零重评过期**。case_ticks 实测节奏：19:10:57 触发 → 拒后 +0.8s（19:10:58）/+1.8s·+1.9s（19:10:59×2）三笔点火买单 → 断流 → +31.8s（19:11:29）。三笔**全落在 2s spacing 内不评**，下一笔已超 30s 地平线——机制的原目标形状（锚相位截到 burst 前半段）被自己的间隔饿死。上轮留痕「案源票 v2 下依然没救回但机制正确工作」对本案**不成立**：BIBI（att=[]）是真断流（地平线内无后续 tick），0xb6ee 是有 tick 而被间隔拦截，两者不同类。
- **根因（设计错误）**：spacing=2000 的立论「点火第 3 笔买单落地通常 1~5s」被快波否证（+0.8s 即落完再断流）；预算（fpRetry）本身已是重评次数上限，间隔只该承担 debounce 级节流（同块多笔 tick 不逐笔烧预算），不该承担「等证据发育」——间隔越大越接不住快波，与机制目的相悖。
- **裁定**：①spacing 缺省 2000→**200ms**（=买腿 signalDebounceMs 节奏；FpRetryTracker 构造缺省两引擎共享，horizon 30s 不动，normalizeSignalGate 合法域不变）；②包全 14 买腿 `fpRetry: 1→2`（首评+重评共 3 评）。判据对拍（`armLaunchFailDead`=ath<40 ∧ 龄<90s ∧ 尾 7s 买≤2，N≥3 过；ath/龄两腿在重评时刻恒在域内，只有尾 7s 腿随 tick 翻转）：#1 首评 N=1 拒 → #2 +0.8s N=2 仍拒（烧一次）→ #3 +1.8s N=3 **过**；重评 2 次恰好用尽，**少一次都接不住**（budget 1 反证=+0.8s 拒即耗尽）。
- **实现**：`core/FpRetryTracker.js` 构造缺省 spacingMs 200；`deploy-trading-strategy.cjs` 14 腿 `fpRetry: 2`+ENTRY_DESC。单测 `_test_fp_retry_gate.cjs`：B 段间隔断言随形（100ms 不评/200ms 到点/间隔自上次评估起算）；C 段重写=bt-v178 实测节奏反证机化（旧 2s 间隔四笔 tick 全不评即过期=**事故重演锁**；新缺省+budget 2 三评翻转通过；**budget 1 反证锁**=包必须 ≥2 的立法依据）；全绿。本地 dry-run 校验通过。
- **定向对拍（`backtest-token-case.cjs`，bt-case-b6ee-T203c-v3=27c0b011，182，包 v3+新代码）**：同一信号行（buy_0_1 t1，19:10:57.2）`failed→executed`——`fpRetry.attempts=[{n:1, at 19:10:58, reject launch_fail_dead}, {n:2, at 19:10:59, pass}]`=三评序列与判据对拍逐字吻合；AF1 `act=low ∧ sbw=burst → burst_exempt` 跳 cheat；BP neutral 过；19:10:59 买入 0.2B → **19:11:29 被 `burst承接冷盘(15s承接0<0.1B)` 批 1 全清，+2.35%（+0.0047B）**——fire+15s 内非 burst 成员承接 <0.1B（19:11:29 三笔合计 0.026B），T189 机制按设计离场；bt-v164 时代同票终值 +28.9% 的肥尾在含 burstCooldown 的现行包下吃不到=效果层课题非机制问题。
- **余留**：①包 **v3 已 182 部署**（2026-11-22 06:43，commit 1d39deff；写库前单行读库核对=库内 v2 vs 脚本差异恰 14 处全为 fpRetry）；②残余形状知情：拒后前两笔 tick 来得太早（证据未翻）而决定性买单更晚 → 3 评仍耗尽（密度高=证据涨得快，实际风险小；再不够加 fpRetry 值=效果层旋钮）；③AF1 仍是 FP 放行后的瓶颈层（本案走 burst_exempt 通道通过；首轮 3 行 pass 死 act_front_low 留档不变）；④效果层：重评放行后的持仓结局由 burstCooldown/stallClose 决定——金狗集合整体重跑（包 v3）看净增量。

## T204 FP33 tail_dip 有机盘豁免（金狗 JG-6 쿠우타 0xc0e896dd…7777 案，2026-11-21 用户裁定「好，落吧」）

**机制**：`tail_dip_knife`（T182/FP18）臂命中时九腿全真 → 豁免放行——「famous 快闪砸出黄金坑+散户自然传播」形状（做市商痕迹弱 ∧ 散户通道主导 ∧ 量级带 [3,8]B ∧ famous 参与且无重跟单）。灰度键 `fourmemeWs.buyPointCheck.factorCheck.tailDipOrganicExempt`（缺省 false=FP32 行为 bit 不变；flap 经 _mergedWsConfig 同键）；null 语义=豁免证据缺席不豁免保持拦（宁拦不冒充——豁免方向要求证据齐全，与臂族拒方向容缺相反）。

**九腿线值**（三窗跨验线，全部 cheatDerived/famousTraces 自足键不依赖 FA）：washPairCount=0（null=零对敲与 0 同判）∧ noBuySellPct<10 ∧ holderHHI<0.2 ∧ totalBuyBnb∈[3,8] ∧ routerEntryBuyPct≥60 ∧ top1BuyPct<15 ∧ sameBlockHoldCircPct≤60（cd 口径替代 FA bundleClusterHoldCircPct：Eagle 反例 83.2/쿠우타 53.1/SI 20.5）∧ famousTraces.groupBuyBnb≥0.1 ∧ famousCohortMaxWallets≤3。**新 snapshot 键 `famousCohortMaxWallets`**（buy-point-snapshot.js：famous 任一买笔所在 block 内非 famous 独立 BUY 钱包数 max——人头口径与 famousFollowBnb 金额口径刻意分开；roster 缺失→null）。

**挂点**：evaluateFactorPreBuy 互斥臂链 tail_dip 分支改 `_tdArmHit && !tailDipExempted`（豁免不 push arms→链继续走 cd412/FP10/FP11 后续臂=其他 famous/砸盘臂仍可拒）；留痕=verdict.tailDipExempt{code:'tail_dip_organic_exempt'}+trace.tailDipExempt（灰度关/域外/腿不全不注=形状不变）。

**证据链**（完整=金狗台账 JG-6/JG-6b）：w1003 375 被拦票右尾 9% 真实存在、流量筹码轴+cheat 轴双 AUC 否证后用户五轮精化出本形状；三窗跨验右尾 5（+494~+1030）/损耗 21=期权结构（用户翻案「其它窗没有误伤啊」修正否证框架）；AF1 门链 27/28 全过、右尾 5/5 纯行在场豁免即成交、「其他臂兜底」时序否证留档。

**单测**：`_test_factor_prebuy_check.cjs` AE 段 12 断言（쿠우타 正例三留痕/kroea 跟单 4/Eagle 捆绑 83/SB 巨量 19.8/量下界 2.5/大哥 famous 0/roster null/对敲 2/insider 15/cd 键缺/域外不注记/灰度缺省关）全绿 275/0；版本断言全量 FP32→FP33（14 处）+邻居 buy_point_check_service 1 处。buy_point_lib 583/factor_sell_filter 180/cheat_detection_service 200/cheat_grade 120/cheat_market_reset 20 邻居全绿。

**验证计划（用户裁定流程）**：Case 集合 `JG6-taildip豁免对拍`（6fd0372f，三窗 LEG6 命中 112 票）同包两臂对拍——灰度关（=FP32 基线）vs 开（豁免生效），看真实 PnL/右尾 5 张成交/损耗面结局（libido 由 FP10 接住与否=对拍指标）。同轮 roster v14：用户点名 +0xf7a9…928b8 入 famous（libido 案——快进快出 0.132B 净 0，非跟单型）。

**T204c FP34 对拍定案+转正（2026-11-21 用户裁定「好，落这个豁免」）**：2489 票门族全集两臂对拍——豁免净增 +0.6427 BNB（+26.4%，133→142 票/胜率 54.9→55.6%），增量 12 票 8 正 4 负；右尾 5 张死因碎片化留档（lifecycle/fam_early_flip/AF1/BP 各拦一张=全链冗余防御已知成本）；SI tail_no_buyer 豁免未生效疑 roster v14 跟单人头副作用待复查。转正=default.json buyPointCheck.factorCheck.tailDipOrganicExempt=true（实验开 factorCheck 随开；registry 键内跟随代码 v1→FP34 库包零改动）。同轮 JG-6c 基建：Case 集合装载分页化（2489 票破 1000 页上限，27bf805e）+集合扩容 2489 全 synced。全档=金狗台账 JG-6c/JG-6d。

## T198b FP36 arbBot 持筹垄断臂流通腿豁免（0x2ee9…7777 误伤案，2026-11-21 用户裁定「好，这么立法吧」）

**案源**：bt-v164（w1003）0x2ee9458681c134e9c7cd933b7af94be50a1f7777「躺赢人生」两笔买信号全被 `arb_bot_holdings` 拒（持筹 31.47→35.18%），锚后 ~6.9×（06:50 锚价 6.3e-9 → 07:03 峰 4.33e-8）。深挖：3 户中真正坐筹的是**两个镜像 sandwich_bot**（0xedcbcc3173a69c86b5c67f75b5656cd70b65399c / 0x073c01e779677c6ce5085840794d3647ac183efb——等额同块差 ~30 log 位、各自独立 tx、不同出资方、30d 画像 2.8k/3.2k 笔 · 1.4k/1.6k 票 · 胜率 28%/23% · 已实现 −$9.1k/−$15.1k 的双开机），锚点零卖出只是刚 load 完货的**瞬时库存**：06:55:30 双双砸 0.39B@2.2×、07:03:56 顶部区再砸@~5×，全天往返非坐筹——「机器持筹=死盘」判读在该票失效（top1 无标签大庄 0.453B/43.9% 臂反而看不见）。signals 页同窗加 ⚙️机器钱包图标记（dc9804e5：`/api/rosters/arb-bot-wallets` 端点+散点/K线双图橙▲棕▼，famous>聪明钱>机器优先级链）。

**机制**：arbBotHoldCircPct 分母=在场流通（Σ正净）——流通小时机器占比被小分母放大、占总供应比例小（0x2ee9 流通 13.7%×35%≈**总供应 4.8%**），垄断名不副实、砸不深；流通 ≥16.5%（FP22 同线「筹码已充分派发」）机器绝对仓位大才真砸得动。

**立法**：`armArbBotHoldings` 加流通腿——持筹 ≥30 ∧ `chip.circSupplyPct ≥16.5` 才拦；**<16.5 豁免放行**；circSupplyPct null（totalSupply 缺席）=豁免证据缺席**不豁免保持拦**（FP33 fail-closed 惯例，与 FP22 拦方向容缺相反）。无灰度键（四窗验证已毕直接立法，FP22 流通腿同款先例）。常量 `ARB_BOT_HOLD_EXEMPT_MAX_CIRC_PCT=16.5` 与 FP22 `HOLDER_EVEN_CREW_MIN_CIRC_PCT` 同线共享语义。版本 FP35→FP36；gates 门行 value 加流通%、line 注豁免语义。

**四窗验证**（v164 热窗 419 命中行 metadata 真值〔引擎 FP32 产物，arbHold/circ 键口径跨版本不变〕+ 182 replay 老三窗现存真身 v159 ce102e94/v155 dddbe79e/v145 2448116a 共 14 命中；⚠原四窗 UUID 7ae8e398/8ebaccce/d29420e7 已删失效）：

- **深跌分离（最强证据）**：豁免放回面（流通<16.5）288 行前向 60min **0 票 ≤−30%**（最差 −26.9%）vs 维持拦截面 130 行 **15 票**深跌（最差 −41.9%）——「流通小=砸不深」机制四窗方向全一致。
- **右尾集中热窗**：放回面 ≥+100% 9 行全在 v164（0x2ee9 两行领衔 +316%/+320%）；Username123（80.3%@流通 16.1）贴线回收。
- **期权结构知情**：纯成交面 31 行（热窗 24+老三窗 7），热窗 21/24 行 ret30 为负（中位 −12.7%）靠 0x2ee9 单票撑（粗算 +0.13B），中温冷窗放回面 9 行 ret30 全负 0 右尾（−0.15B）——平时小额损耗换热窗爆发，与 FP33 同构但右尾浓度更低。
- **敏感性**：线 10/12 丢右尾（0x2ee9@14.5/Username123@16.1）；16.5 收住右尾主体。

**对拍**：老三窗 replay 改 arms 判定后 14→5（=流通 ≥16.5 保留面），豁免 9 票=流通<16.5 面精确重合。

**单测**：`_test_factor_prebuy_check.cjs` AB 段扩 AB8~AB12（0x2ee9 案值豁免/MiniMaxM3.1@22.4 仍拦/16.49 vs 16.5 边界/null 两形状照拦/gates 值含流通%）299/0；版本钉 FP35→FP36 全量 14 处+`r.version` 4 处；邻居 buy_point_lib 583/check_service 43（版本钉 1 处）/cheat_detection_lib 657 全绿。

**验证脚本**：tmp-t198-circ-exempt.cjs（本地 v164 metadata）/tmp-t198-circ-replay182.cjs（182 老窗；v3 修复=token_create 行级 platform 列+tokenMetaFromCreatePayload 三参签名；experiment_tokens 全量分页 win1019 量级超时→arbHold 判定与 supply 解耦、命中后按需查）。

## T205 活跃度阶段前提+尾部接刀量腿（FP35/G23，金狗 JG-15 GWC 0xb712…7777 复活拉回案，2026-11-21；**本条=2026-11-22 补档占位，留待继续解决**）

> **补档说明（缺口留痕）**：FP35/FP37/FP38 代码注释引用「交易 T205/T205b」，但原实施会话未写入本台账（尾编号停在 T204 系）——2026-11-22 金狗 JG-6f 核验时发现的双份悬空引用之一。本条由 commit 26cf5bee/f40b49f6/24c4b594 提交信息重建，细节以提交信息与代码注为准，待复核补全。用户裁定（2026-11-22）：「先都备注记录一下，留待继续解决」。全案金狗侧=金狗台账 JG-15（同日补档占位）。

**案源与用户两原则**（26cf5bee）：GWC 死盘 56min→0.84B 真金复活→4 笔尘埃卖 0.164B 空簿打出 −6% 被 tail_dip_knife+act_low 双拦，锚后 +932% 毕业。①「活跃度拦截的价值在火过一段时间后的流动性失去，前期不重要」——act=low 阶段前提 `isColdStage(锚前 ATH<80，FP27 同线)` 贯通三挂点（FP act low 五臂 `factorCheck.actStageColdExempt` / AF1 reject_low→mid_full / cheat 分级门 E 通道 G23 共读 `cheatCheck.gate.actStageColdExempt`；共享线 act-stage.js；cheat snapshot 新键 athVsLaunchPct 地板锚=min(平台常量,窗内最低可靠价) 三点同源；低活跃票最终守门员=E 通道，不贯通则上游放行的 low 票死在下游）；②「量极少的跌不是从高点下来的」——tail_dip_knife 加必要腿锚前 30s 卖额 ≥0.3B（CD401 同线，`factorCheck.tailDipVolumeLeg`；win30 缺席=臂不触发）。ultra 刻意不受阶段影响；ath null=照拦 fail-closed；三灰度键缺省 false=零行为。

**三窗面**（bt-v164/159/155）：act 语义拒绝 2054 票 ATH<80 带右尾 8.7%/死 63% vs ≥80 带 6.5%/71%（金狗 30 票 9 票 ≥100% 右尾死于此面）；td+act 双拦∧卖<0.3∧ATH<80=149 票右尾 9.4%/死 44% 全场最肥（量腿单独放行 131 票 4.6%=与阶段前提交集才是肥面=空簿漂移同源误读双出口）。单测六件全绿（FP 294/AF1 65/grade 127 含黄金集 42 票零漂移/lib 657/service 200/bp_check 43），案源反证断言 AG1 锁生产行 arms=['tail_dip_knife','act_low']。

## T205b 阶段放行三反锚 FP37 落而复撤（2026-11-21 f40b49f6 落 → 2026-11-22 24c4b594 撤回；**同上补档占位**）

**落（FP37，用户裁定「落 ABC，胜率保持的高一点」）**：T205 对拍增量面 215 票胜率 41.9%/净 +1.408 的三个坏面刀口——A 纯卖触发 actBuyBnb=0（20 票 20% 胜率/Σ−0.243 零尾；⚠GWC 原案即此形状=知情代价，重放中本就死 FP27 top5 卖 0.164B 轻出货臂，救赎攒批另案）/ B 复活已展开 idlePct<40（56 票 34%/Σ−0.471 零尾）/ C 无同块买入波（cheat levels sbwLv=0 面 49 票 29%；FP 时序拿不到 Jev 答案→cd.maxBlockBuyCount≤2 数值锚代理，标定 60 票 33%/Σ−0.02 交集 46/49，mbc[3,4] 段 112 票 43%/Σ+0.99 是肉线不可上移）——组合效果 110 票胜率 50.0%/净 +1.838 双升（A∪B∪C∪D 胜率 57% 但净跌破基线=D 否证留档）；实现=stageCold 放行条件加三腿全 fail-closed（nearTail10BuyN≥1 ∧ idlePct≥40 ∧ maxBlockBuyCount>2），只作用于放行路径火过票/非放行票行为不变，rides actStageColdExempt 零新灰度。

**撤（FP38，v174 对拍否证）**：三腿标定面 41.9%→50%，重放验证反降（168 票 39.9%/净 +1.17 vs v173 215 票 41.9%/+1.41）——切走 63 票净Σ+0.14（C 腿独切 28 票 +0.35 正脸=代理键失真）+漏切 55 张标定坏面（Σ−0.43）；根因=「留痕 metadata 标定分离轴→运行时快照实现」键保真链路结构性不可靠（三键两两不同 cap/settle 源）+重放 Jev 重掷面不稳。**撤回=放行条件回纯 isColdStage(ath<80)，FP37 三常量整链移除（仅存在于研究臂 v174 未投产）；增量面 41.9% 胜率=期权结构本体（亏损端全 ≤0.06 干净止损），胜率化妆实证代价=净额回撤，勿重提同族提案除非键保真先解**。单测 AH 段换撤回源码锁（常量绝迹+注记在场+纯卖触发形状行为锁）302/0。

## T206 tail_dip_knife 深破豁免（FP39，金狗 JG-18 一姐 0xfc23…7777 案，2026-11-22 用户裁定立法）

**案源与裁定**：signals 页复盘「一姐 23:43:02 为何无信号」——FA 真重放证明 15:43:02 主升第一秒 7 笔 burst（0.76B 全新钱包，5 命中跟单/女巫簇名单+1 famous）的第 2~4 笔 tick 上 P9/P2 条件全真（真窗存在），但回测 T154 所有买腿统一 debounce（2026-11-17 裁定撤销 per-tick）合并同秒 burst 后 advance 末笔重读因子 curVs=32.2 已出 28.5 域→条件窗被吞；根因链上游=P1 预算 2/2 在主升前 28s/60s 被 FP 两拒（`holder_quiet_unload`→`tail_dip_knife`）耗尽，15:42:32 被拒时 `launchMinVsFloorPct=-11.21`（锚窗滚动最低深破发行价 11pt）/chg30 −32.8%，此后 +350% 毕业零成交。**用户裁定**：debounce 吞窗=必然机制非问题（交易不可能插入同 block）；可解两思路中弃「放宽价格门」，取「**基于破发的情况豁免 tail_dip_knife——基本到了很底部，没啥可以跌的了**」。

**实现**：`armTailDipKnife` 加豁免腿——`launchMinVsFloorPct < -10`（锚窗滚动最低 vs 地板锚深破 10pt，**FP16/FP25/FP32 深破豁免 G1 五连收线同线**；严格 `<`，-10 恰在线上照拦=FP16 R2 同构；CD412 破发豁免 ≤0 是拦方向另一族先例不取）→ 臂不触发；豁免挂 T205 量腿之前（深破票量腿灰度无关恒放行）；null=豁免证据缺席不豁免保持拦（FP33/FP36 fail-closed 惯例）；gates 门行 value 加破发%。无灰度键（三窗验证毕+用户直接裁定，FP36 同款先例）。版本 FP39。

**三窗跨验**（`scripts/tmp-fc23-td-fwd.cjs` 182 跑；bt-v164/w1003 热+bt-v159/w1019 中+bt-v155/w1012 冷；**单臂拒行**〔arms 恰只含 tail_dip_knife=豁免后真正放回形状，叠臂行被其他臂继续拦〕864 首拒行票，锚后 30min 前向收益）：

| 分层 | 票数 | 正票率 | 中位 fwd | ≥+100% | ≤−30% |
|---|---|---|---|---|---|
| 深破 <-10 | 183 | 10% | **−3.9（最轻）** | 5 | **2（最少）** |
| 浅破 [-10,0] | 306 | 10% | **−14.0（最重）** | 9 | 10 |
| 浅水 (0,10] | 237 | 11% | −12.0 | 19 | 4 |
| 未破 >10 | 137 | 15% | −9.9 | 9 | 7 |

**分离方向与用户语义精确吻合：刚破一点还在跌的路上（浅破层损耗最重），深破才是跌无可跌（深破层损耗最轻深跌最少）**。右尾 5 票 ≥+100%（一姐 +585% fwd/+607% peak 领衔、0xe7b1 +587%/0xbb7b +124% fwd/+424% peak、0x3e2b +145% peak）=FP33 同款期权结构（平时小额损耗换行情日爆发）；深跌 2 票（−34.8/−45.2）=放回面最大损耗可控。敏感性：线放 ≤0（CD412 同线）面翻倍至 489 票且把损耗最重的浅破层整个放回不取；0x6dc1（−9.66，peak +107%）卡 -10 线外留拦=知情代价（G1 同线纪律不为一票移线）。

**与既有豁免族关系**：FP33 有机盘豁免（九腿）/FP34 扩臂走 `tailDipExempted` 门层机制（灰度键）；本豁免=臂内域腿（无键直接立法），与量腿（必要腿收窄）方向相反互不干扰；豁免后破发行不再进 arms，FP33 豁免对破发行自然不再需要。

**单测**：AI1~AI8（案值 -11.21 豁免/浅破 -5 照拦/边界 -10.01 vs -10 严格小于/null 两形状照拦/量腿共存深破恒放行/0x6dc1 卡线外仍拦/gates value 含破发%/版本钉）310/0；邻居 buy_point_lib 583/check_service 43（版本钉同步 FP39）/cheat_detection_lib 657 全绿。182 pull 后重启实验生效。金狗侧=JG-18 追加立法档。

## T206b FP26 tail_no_buyer_pressure 同款深破豁免（FP40，一姐案 JG-18 续，2026-11-22 用户裁定「同样豁免破发」）

**裁定与案源**：FP39 单票实证（cf51c210）揭示一姐被同域臂族围堵——t1（15:42:05）被 FP26 接棒拒（尾5s买1∧30s卖5）、t2 即使触发 FP26 同命中（win30卖6∧尾5s买0）；用户裁定 FP26 加同款深破豁免。

**实现**：`armTailNoBuyerSellPressure` 加豁免腿——`launchMinVsFloorPct < TAIL_KNIFE_BREAK_EXEMPT_VS_PCT`（**与 FP39 同一把线 -10**，常量注释改两臂共用）→ 臂不触发；null=豁免证据缺席不豁免保持拦；gates tail_no_buyer 行 value 加破发%；无灰度键（同 FP39 先例）。版本 FP40。

**三窗验证**（`tmp-fc23-tnb-fwd.cjs` 182，单臂拒行 304 首拒行票锚后 30min；w1012 冷窗无单臂拒行）：深破层 51 票损耗最轻（中位 fwd −4.3/深跌仅 1 票=吕吕 0xe8cb −39.7 锚后价维度，实际买入走 stallClose 止损 −0.07 级=FP26 原档案案源票知情放回）vs 浅破层 117 票较重（−10.2/深跌 2）——**与 tail_dip 面（FP39）同构分层方向**；右尾薄（0x6d7b minVs−21.4 peak+100%）期权语义同源。

**一姐可达性知情**：t1 时刻 minVsFloor=−5.45 浅破仍在豁免线外（两臂均照拦）——一姐的完整解锁需 t2 路径（深破时刻双豁免 ✓）+回测 debounce 锚不再漂移（形状敏感）+AF1 act=low 放行（T205 灰度）；本豁免主要价值=三窗深破面整体（51 票损耗最轻带）与 FP39 组成同域双豁免。单测 AJ1~AJ7（案值豁免/t1 浅破仍拦/边界/null/gates 值/双臂共存整体放行/版本钉）317/0+全量版本钉 FP40；邻居 lib 583/service 43/cheat 657 全绿。

## T207 / FP41 even_split_crew 实体口径豁免——捆绑购买=一个钱包（同首买块合并实体 HHI≥0.10 不拦；JG-31 ZKind 案立法）

**裁定**：用户 2026-11-22 三轮收敛（「A 吧」→「是不是直接豁免 burst 这种形态即可」→「合理的豁免方式是捆绑购买看成是一个钱包」→「a 吧，直接立法，我们快速推进，先粗糙一点」）。

**理念**（用户原话）：「这个门主要是控制在交易中筹码完全分散无主力的票，但是如果是聚合购买说明多个钱包实质是一个，这与基本理念违背」——本门的对象是**实质主体**而非钱包数，聚合购买的多钱包=一个主体，钱包口径 HHI 把「一个主体分 N 路进场」误量成「N 个独立持有者均分」=度量与理念错位；实体口径是**忠实度量修正**而非放水豁免。

**机制**：FP22/T188 臂（HHI<0.10 ∧ 流通≥16.5 拒）加豁免腿——`holderHHIEntities`（同首买块的正净持有钱包合并成实体再算 Σ份额²）≥0.10 → 不拦。语义=GMGN「捆绑」行为单位口径：同块同通道同档进场的钱包群（跟单簇/分身矩阵）视为一个实体，合并后仍有主力（新实体接管/团伙矩阵在场）≠「均分无主力」残局，双腿全低才是真分散。实证（ZKind 0xa79e 锚同块 6 钱包 0.1B 档：tx.to 全=GMGN 路由 0x1de460f3、gas 全 1M、nonce 各异、金额差 32%/token 数量差 50%=六路独立滑点——**等额/等量指纹〔T74 金额桶/T172 同块等额〕对滑价序列结构性判不出**；散户 0.0746→合并 0.3475/51% 实体）。FP14 burst_weak_wave whaleWallets「同块捆绑并实体」先例同构。

**键链路**：cheat-snapshot.js `holderHHIEntities`（firstBuyBlockOf 复用，头买块在窗外=独立实体；<2 实体/posTokTotal≤0→null 有证据的缺席）→ buy-point-snapshot chip 切片透传 → armEvenSplitCrew 豁免腿（在流通腿前短路；**null/undefined=豁免证据缺席不豁免保持拦**——旧快照无键 bit 不变）；gates 门行 value 加实体值；不进题面/state/FA 投影；registry 动态解析无需登记。

**验证**（tmp-jg24-fp22-fwd/sbw/ent.cjs 182，全域两窗 w1003/w1019——FP22 版本仅此两全域窗在，冷窗缺失留档）：
- 三轮路线否证链：A 判据（quiet≥60s∧surge≥0.1）热窗 +27.9/中窗 +0.1 跨窗不稳；sbw 代理（CD401 结构前提）3/3 正中位 +76.3 但面窄且案源被背景腿拒。
- **实体口径**（立法采纳）：豁免面 43 行 fwdPeak 中位 +10.8 vs 照拦 118 行 +1.7、≥50% 密度 10/43 vs 9/118、零深亏峰、跨窗稳定；单臂真实放行 4 行=ZKind +256/国际脸/0x2bb16aef/만세 三险票（峰 +5~+26、30min 末 −31~−39 有峰可逃）知情。
- 反证：不对劲 40/41、猫厨师 6/6 合并口径仍拦（流通腿救回的正票无影响）；Burn 负票时点豁免但有 +53.7 逃命峰；**伤害面=币安锁型拉高中段簇在场→豁免→120s 内遭大卖**（全史 16 采样 6 豁免 1 危险时点）知情留档、攒批复审。
- 端到端冒烟：ZKind case_ticks 真数据→computeDerived→散户 0.0985 ∧ 实体 0.434 → 豁免 ✓（tmp-jg24-ent-smoke.cjs）。

**单测**：_test_factor_prebuy_check W9~W12（ZKind 现场反证案值 0.0746/0.3475/17.3、真均分双低照拦 0.0956、豁免线边界 0.099/0.100、null/undefined 保持拦、gates 实体值）322/0；版本钉全量 FP41；邻居 buy_point_check_service 43/lib/cheat 系全绿。

**知情遗留**：①ZKind 在 bt-v177 相位豁免后 BP 位置门（curVs≈40.4>28.5）接棒拒该行仍买不进（fire 快照 15.96 门内=实跑相位可达）；②「簇在场秒砸」豁免票前向分布攒批复审；③182 部署后生效（生产灰度=factorCheck.enabled 既有开关，无新增灰度键——直接立法粗版）。金狗侧全档=JG-31。

## T208 TickDebouncer 到期即结算——回测虚拟时钟 fireTs=真实到期时刻（0x76b0 中文房间案，2026-11-22 用户裁定「这个修复了即可，不需要效果测试，这是 debounce 设计的目标」）

**案源**：bt-v177-jindog-v34-rerun（金狗集合重跑）0x76b0dc29…7777 中文房间（flap quote 盘，10-04）。11:30:25 静默 94s 后单笔 0.1977B 点火买触发 leg buy_0_1（t0 六笔最早臂）进买评估去抖；该票此后静默 10s，旧形状 `advance(nowTs)` 把 fireTs 落在下一笔 tick 11:30:35 的推进时刻——FA asOf/信号 created_at/T110 时钟/FP 锚窗全体漂移 10s。**FP40 临近段（锚前 30s）中位被 :35 尘买 0.0253 拉下 0.05 线 → act_near_dead 一票翻转拒**（离线 FP 纯函数锚对拍：:25.2 锚中位 0.1977=点火单自己 → pass=true 进后门；:35 锚拒判与线上信号行逐字复现）；24s 后 wave 到，×9~12 毕业。另一 razor edge：act 10s 窗 gap 恰 10000ms 整、点火买 0ms 余量压线存活——gap 再长=actTotalBnb 掉 0 → 真触发静默丢失（「真窗只存在于一笔 tick」类）。

**裁定与定性**：用户质疑「debounce 窗之内无行为，就应该触发」成立——real 模式本就如此（setTimeout 到期即回调，fireTs=真实到期时刻），virtual 模式的「到期欠账下一笔 tick 结算」不是 debounce 语义而是虚拟时钟实现副作用。与 T154（2026-11-17 撤 per-tick、统一 debounce 阻塞式）不冲突：撤的是「每 tick 评估」，本修不动架构/不加评估点/信号量不变，只把**同一条 pending 的结算时刻**从「推进时刻」改回「到期时刻」。与一姐案「debounce 吞窗=必然机制（交易不可能插入同 block）」的区别知情：那案覆盖同块 burst 合并，本案是静默隔档（链上可以在 :25.2 成交、live per-tick 也会当拍评）——邻接形状，本修同时消解两族的锚漂移。

**机制**：`core/TickDebouncer.js` `advance()` ——fire 时 fireTs=条目真实到期时刻 `min(lastTouch+debounceMs, burstStart+maxWaitMs)`（先到期腿），不再用推进时刻 nowTs；fireTs≤nowTs 由到期条件保证无需钳制。real 模式零变化（timer 路径本就到期回调）；touch 立即路径（debounceMs≤0）零变化；burst 重置/maxWait 语义零变化。回测链路 fireTs 单一入口 `_runBuyEvaluation(token, tick, fireTs)`——因子 asOf/信号时刻/FP anchorMs 全部自动跟随。**SellConfirmDebouncer 刻意不动**：卖确认窗是证据驱动（minTicks 凑证据才 fire），fire 必须落在 tick 到达时刻=设计语义非欠账。

**单测**：新增 `_test_tick_debouncer.cjs` 17/17（A 段=0x76b0 事故现场反证：gap 10s fireTs=25200 而非 35000；B 密集形状零漂移；C maxWait 双腿先到=1000 非 1100/推进 1200；D 多条目各自到期；E 立即路径/real no-op/clear；F 尾 drain fireTs=自身到期而非 +10min 推进值）。邻居：chain_order 14/0、buy_signal_throttle 47/0、signal_gate_engine 141/0、fp_retry_gate 全绿、card_position 28/0、sell_debounce_mechanisms 88/0、backtest_trigger_leg 12/0。**效果测试豁免**（用户裁定）；回测结果会漂（静默票锚整体前移）=预期行为非回归。

**关联**：T203 fpRetry（同票三层因果链的第一层，本案双层=本修+T205 灰度未开；详 auto-memory t203-fp-retry-gate）；T154/T132/一姐案（架构裁定链）；金狗侧 0x76b0 留档待用户裁定是否记 JG。

## T208/FP42 big_buy_defer 换手豁免腿（2026-11-22 JG-32f 用户框架立法，用户裁定「go」）

**豁免条件**：首波（开盘 10s 内买 ≥0.1B）as-of 全清仓（净持 ≤10% 买）∧ 后波 ≥2 家持有（净持 ≥50%）∧ famous 所在块（≥2 买钱包）买入占比 <15% → 不推迟直接放行。用户框架原话：「前期 sniper 走光，有人接盘（初步证明了传播力），但接盘的力量不能是 famous + 跟单买入，否则就成了 famous 收割票」——**只用于本门豁免场景**。

**验证链**（金狗台账 JG-32d/e/f 全链）：①B 形状 24 票双臂端到端（bt-v178/180，集合 fd3fcb3f）——FP 全关臂 15 票买入 +0.644（真实卖腿）、登天猫 +256.4% 端到端买到=FP32 唯一拦截层；②famBlkBun 口径（买入点位时刻 famous 所在块≥2w 占比）B' 臂 15 票分离——≥15% 的 6 票 5 负 1 微正（丁真/女大/人生指南/MEME），=0 含全部大赢家；③全域独立门**否证勿重提**（无条件分层肥尾密度 3.4~4.3% 无差+杀金狗尾部 릴테이 966/下雨了 888/MOYNOK 918；金狗重合 5/30=干净换手型子族）；④**FP32 域内 2×2 定谳**（tmp-jg32f-domain.cjs，374 拒点四窗）：B∧fam<15 n=16 stall +1.62B（唯一正组）fwd 中位 54.6% 肥尾 2（登天猫 918/Greg 222）；B∧fam≥15 n=8 stall −0.20B 零肥尾；非 B 350 张 stall −4.5B=豁免严格限 B 不外溢。

**实现**：buy-point-snapshot launchDefer 三锚扩 firstWaveCleared/laterHolders/famBlockPct（首波窗 10s/波线 0.1B/清仓 10%/持有 50%；roster 缺失 famBlockPct=null）→ factor-pre-buy-check armBigBuyDefer 豁免腿（null 任一=证据缺席不豁免保持拦 FP33/36/39 惯例）+gates 门行三键展示；版本 FP41→FP42。单测：_test_factor_prebuy_check AD8/AD9（豁免九形状）+ _test_buy_point_lib Y1~Y7（登马甲镜像夹具精确值+famous 同块 29.9% 口径锁）。

**知情点**：线值（15%/10s/0.1B/2 家）w1003 主导后验、冷窗 B 样本 1~2 张/组；真实卖腿口径全域对照（JG-32d 遗留 350 张非 B 票）未跑但豁免严格限 B 形状域。牢大破口（纯脉冲无 famous 作弊票）不在本豁免面内——归 AF1 high 通道被脉冲冒用问题域（钱包级跨票黑名单前置取证未启动）。

**T208 兑现对拍（bt-v181 f7344de1，B 形状 24 票集合+现行 v2 包+FP42 代码）**：豁免腿机制全验证 ✓——登天猫 big_buy_defer 豁免正确触发（三键 首波清仓✓/后波持8/fam 0%）但同锚（05:50:29，v2 包相位比 bt-v177 v1 早 3s）**T198 arb_bot_holdings 真实命中**（持筹 51.07%/6 户 ∧ 流通 23.82%≥16.5 两腿全真非 bug）→ 未买入；赵娜丽莎豁免买入 **+61.6%**（A 臂被 act_tail_flat 拒 6 次的新增赢面）；人生指南仍拒 ✓；牢大 fam 0% 按定义放行=已知破口（作弊票另案）；丁真买入走既有深破豁免（−16.26<−10 FP40 族）路径非新腿（fam 9.9%@38s 锚 vs 取证 16%@23s=锚时点分母稀释漂移非 bug）。净效果 9 票 +0.3995/+22.2% vs A 臂 4 票 +0.058。**遗留观察（攒批）**：登天猫类要进场还差 T198 早期瞬时库存豁免评估（51%/6 户=arb bot 快进快出窗口，JG-16 0x2ee9 镜像案同族=T198b 流通腿当年立法动机形状）——另一立法点另案。

## T209/FP43 launch_fail_dead 换手豁免腿（2026-11-22 登天猫 0xf38f48cf…7777 案，用户裁定「launch_fail_dead 门，做跟大户买入门同样的豁免」+「确保这个票，在所有门能开的前提下买入！不要把门全关了做测试」）

**豁免条件**：FP42 三键原样镜像共线（BIG_BUY_DEFER_EXEMPT_* 同源，改须两处同改）——首波（开盘 10s 内买 ≥0.1B）as-of 全清仓 ∧ 后波 ≥2 家持有（净持≥50%）∧ famous 所在块买入占比 <15% → 不拦。语义：早窗点火相位（ath 未爬过 40 线即 fire）与「没拉起来过+尾段没人买」的启动失败死盘同形，但换手结构自证传播力（首波 sniper 走光+后波有机接盘），FP28 定性不成立。null 任一/launchDefer null=豁免证据缺席不豁免保持拦〔FP33/36/39/42 惯例〕；无灰度键（同 FP39/40/42 先例）。

**案源链**（本台账 T208 兑现对拍的直接续案）：登天猫（flap，10-04 05:50:10 创建）在 FP 门全开下的首拒点随豁免链前移逐级漂移——FP41 前拒 big_buy_defer → FP42 豁免后首评（19.2s，ath 33.5<40 ∧ 龄<90 ∧ 尾7s买≤2）拒 **launch_fail_dead** → fpRetry 重评（26s）FP28 已自愈（ath 56.6）、FP42 放行 defer，却撞上 6 户 arb 机器同秒建仓 51.07% 拒 arb_bot_holdings（T208 遗留点）。FP 全关对照臂（bt-v180 B 臂）同锚买进 +256%。**本腿立法后首评（19.2s）豁免三键全真（首波清仓✓/后波持3/fam 0%）→ FP 零命中 pass**；首评即过=fpRetry 不再发生=26s 机器瞬时库存窗（T198 路径）自然绕开——T209 与 T198 瞬时库存豁免（仍挂攒批）在本票上互补不冲突：T209 救首评相位、T198 救重评相位，其它票的重评路径仍会撞 T198。

**实现**：factor-pre-buy-check armLaunchFailDead 豁免腿（三域腿全真后再评豁免，launchDefer 键源=FP42 同一 snapshot 键零新增）+ gates 门行三键展示（value 增 首波清仓/后波持/famous同块）；版本 FP42→FP43（module-registry factorCheck v1 键内跟随代码，包无需重部署）。单测 _test_factor_prebuy_check Z10~Z12（豁免九形状+证据缺席照拦+案源全链 evaluate 零命中+gates 展示），327/0 全绿。

**验证**：离线 FP 重放（生产 arbBot 名单 625 址+wss_price_ticks 真行）——@05:50:29.2（fire 锚）pass=true 零命中；@05:50:32 同；26s/45s/58s 锚各自照拦（arb_bot/big_buy_defer+holder_scatter+cd400/holder_scatter+even_split）=豁免严格限首评相位不外溢。后段链路同锚 B 臂实证：AF1 act=high→high_skip 过、cheat skipped、BP 门 Jev assessed passed → 全链开。**知情点**：豁免面全域伤害面对拍（launch_fail_dead 拒行全集前向收益分层）未跑——用户裁定「确保这个票买入」优先直接立法（FP42 域内 2×2 的 B∧fam<15 组已含本形状 stall +1.62B 唯一正组背书）；Jev 门（AF1/BP）同锚结果有极小非确定性翻转风险，非代码可控。

**T209 兑现对拍（bt-v183 b7dc515d，clone bt-v178 同集合 30 票+启动解析最新包 trading-standard-v1 v4〔T203c fpRetry:2/200ms〕，唯一代码变量=FP43）**：**登天猫 0xf38f48cf…7777 全门开启下买进 ✓**——BUY @05:50:29.2（fire 锚）`FP43 pass=true 零命中`（launch_fail_dead 豁免三键 首波清仓✓/后波持/famous同块全真）→ AF1 high/high_skip → BP assessed passed → 买 0.2B@发行价域；卖侧 famous_hold/smart_hold 四次拦截留痕+P7/P10 四笔卖出回收 0.7129B=**净 +0.5129B（+256.4%），与 FP 全关对照臂（bt-v180）逐字一致**——FP28 换手豁免=该票唯一缺失关，fpRetry 路径（26s arb_bot 机器瞬时库存窗）自然绕开。整臂 10 票成交 +1.8749B vs bt-v178 5 票 +0.2365B——**多变量知情**（v4 包 T203c fpRetry:2+200ms 与 FP43 同轮叠加，新增 5 票=登天猫/下雨了/AGI/쿠우타/BIBI、牛屁 0→+0.417/ZKind/神龙犬改善，非单变量归因）；豁免面全域伤害面对拍（launch_fail_dead 拒行全集前向分层）仍留待攒批。

## T210 停滞再启动通路（FP44+AF1 restart_exempt，金狗 JG-37 中文房间 0x76b0dc29…7777/铁匠 0x39ed13cc…7777 案，2026-11-22 用户裁定「这个策略从来也不是为了召回所有的好票，只是给一个好票模式一个通路」+「这个通路跟 burst 一样，豁免前面的 cheat/unhealthy（可能会有一些 bad case 但是再看）」）

**案源与根因**：中文房间在 bt-v179 唯一拦截=AF1 `act=low ∧ sbw=none → reject_low`（因子门 35 臂 0 命中、BP 门真调 3/3 neutral）；铁匠/胖橘貓死在更前的因子门低活跃臂。结构性根因=信号在静默后第一笔 tick 上触发，AF1 的 as-of 锚就是这笔——CD422「出口行孤笔」→ sbw=none → 拒；AF1 拒是终态（fpRetry 只挂 FP 拒）。除非出口块自带 ≥2 笔非尘单，首笔评估结构性不可能是 burst。

**用户定义（原话）**：「这是一个代币经历了前期的交易期（有一定的交易丰富度），但是没有明显上涨以及很大流量（所以依然处于生命周期前期），一部分用户持续持仓不肯卖出，如果是庄家可能要做庄，如果是散户一般是真心看好。很久未卖，这种情况下，经过较长的沉寂期（证明持仓意愿）后，又有购买进入」。

**形状（`src/market-analysis/stall-restart.js` 纯函数单点，六腿全事前可算；线值=用户用「2 张认可+6 张否决」校出的初值）**：①结构=最后一个 ≥30s 静默段（非尘行集 CD424 口径）的出口行是非尘买入（≥0.03B）∧ 出口行起 5s 波窗内非尘行恰 1 行（孤笔；多行=真波归 sbw）∧ 信号锚在其上（≤2s）；②沉寂 ≥60s；③沉寂前独立钱包 ≥12（买卖都算）；④出口行之前仍持仓者 ≥6（净持仓×窗内首可靠价 ≥0.015B，FA holdersExDust 同线）∧ 占前期像样买家 ≥55%；⑤锚前最高价较发行价 <80%（act-stage 共享线）；⑥出口行之前总成交 <5B。任一腿证据缺席 → 不命中（放行方向 fail-closed）。原料=cheat 快照新键族 `stallRestart*` 九键（与 sbw 主链同行集同出口行；**不进 state/题面/FA 投影=Jev 输入零变化**）。

**效果（命中才改变行为）**：因子门低活跃五臂整体让位+burst 弱波臂让位（FP43→**FP44**，module-registry v1 键内跟随代码、包无需重部署）；活跃度前置门 `act=low ∧ 命中 → restart_exempt`，与 burst 同等 skipCheat 直进 BP（cheat/unhealthy 一并豁免=用户知情）；优先级 burst > restart > 冷阶段 > 拒；sbw 保持 none=T189 不 arm。**刻意保持拦**：散户 PVP（像样买方缺席）与其它臂——因子门拒因链「低活跃优先」会把 `pvp_no_big_participation` 盖住，松口径 83 张里 19 张同时像样买方缺席、**零右尾**（12 张翻倍全在另 64 张）；未命中票返回对象/trace 形状 bit 不变（留痕只在命中时加键）。无灰度键（FP39/42/43 先例）。

**四窗实证（w1103/w1012/w1019/w1003 共 6.5 天；人群=因子门 act 族拒+AF1 reject_low 每票首 2321 票，182 窗口缓存）**：基线 30 分钟内最高价 ≥2 倍 4%；松口径形状（孤笔重启∧冷阶段∧持仓者≥3∧留存≥30%∧额<5B）83 票 14%（T205 式仅冷阶段宽放行面 1030 票 6%）；孤笔重启但已火过 40 票 8% 死 8 张（「生命周期前期」必要）。**严口径命中 14、补丁后能通过 9**（翻倍 4：英伟达SI 3.6x/牢猫 3.5x/铁匠 5.8x/中文房间 9.4x）；严口径剔掉但仍翻倍的 4 张按定义不属本模式（BSI 前期仅 5 钱包/湖南沉寂 36s/ME 8 钱包/破零羊持仓者 3）。**两条定性结论**：(a) 用户肉眼判的「模式」含信号后流量是否真回来——信号后 5 分钟 ≥5 新买家的 20 张含全部 8 张翻倍票、其余 32 张零翻倍，而锚前 12 项特征（重启次序/沉寂时长/前期钱包/价格站位/持仓者/尘埃…）都分不出 → 本通路定位=低命中通路而非召回（JG-9「无强判别」在信号级复现）；(b) 确认式买入撞价格门：中文房间下一笔在重启后 33s、那时价 +36.6% 已出 28.5% 买入域。

**实现**：新模块 stall-restart.js（常量+evaluateStallRestart）；cheat-snapshot.js computeDerived 增九键；factor-pre-buy-check.js judgeActivityLevel 加 `stallRestartHit` 让位条件+弱波臂调用点守卫+门行 `stall_restart`（exempt 徽标）+返回/trace 留痕；CheatCheckService.js actFrontRoute 加第五参+`_actFrontChain` 留痕（act=low 票落 legs+fail）；AbstractTradingEngine skipCheat 认 restart_exempt；信号页五层展示（通路徽标/门行 indigo/chip 命中与失败腿，experiment_signals.js ?v=4.68）。单测 `_test_stall_restart.cjs` **78/0**（A 纯函数六腿边界/null；B 真实成交夹具——中文房间〔静默 94s/钱包 17/持仓者 9/留存 0.6/ATH 37.9〕与铁匠〔166s/16/8/0.615〕命中且逐位等于研究口径，用户否决的 meem/SAMSUNG/FFRIES/世界模型/灭霸/瓦尔哈拉在预期腿上不命中；C 因子门端到端（弱波让位严格限形状域内、PVP 拒因照常）；D 分流/引擎/链留痕；E 版本钉+源码锁）；邻居 FP 327/AF1 65/grade 127/lib 657/service 200/引擎 180/BP service 43 全绿；**键保真**=生产实现对 83 张重判 命中 14=研究 14（交集 14，182 跑）。顺带同步两处存量版本钉漂移（AF1 测试钉 FP38、BP service 测试钉 FP41）。commit c2878158。

**金狗集合兑现对拍（bt-v184 1048779f，clone bt-v179 同集合 30 票+同包 v4，唯一代码变量=T210）**：**10 票 +1.8749B → 12 票 +2.1838B（胜率 90%→91.7%），原 10 票逐票分文未变**（纯增量）；新增=中文房间 **+0.1657B（+82.9%）**、铁匠 **+0.1432B（+71.6%）**——链路逐字：FP44 pass → AF1 `restart_exempt` 通路✓ → cheat skipped_by_act_front → BP neutral → executed。胖橘貓未进：前期仅 5 个钱包不满足丰富度，三信号仍拒于 FP holder_quiet_unload / act_low（JG-21 原判全回撤）。

**整窗对拍（成本面；通路归因=买入信号 metadata `factorCheck.trace.stallRestart='hit'`〔引擎 factorCheck info 不带顶层 stallRestart，留痕在 trace〕或 `actFrontGate.path=restart_exempt`）**：bt-v185 d8352372（1103 窗 24h）成交 38 票 +2.5162B，**通路 3 票全胜 +0.2413B**（JAV +0.0195/Look At Coins +0.1051/英伟达SI +0.1167——因子门命中 3 行全过 → AF1 restart_exempt → BP neutral → 成交）；bt-v186 03273fe9（1012 窗 36h）成交 118 票 +5.7872B，**通路 2 票全胜 +0.0180B**（币安魂 +0.0041/雪球锁 `0x7b63c63b…7777` +0.0139——旧实验拒行人群之外、现行代码才走到低活跃臂的新面）。**两窗通路 5 票零亏 +0.2593B（占两窗总净额 +8.3035B 的 3.1%）**；Look At Coins（捆绑涌入案源）这轮反而 +0.1051B=现有卖腿在其崩前已了结。1019 窗 bt-v187 e3fd32ec（调度脚本抢跑起步、装载期即停，零信号零成交，置 stopped 留行）与 1003 窗**用户裁定暂不跑**：「跑完一个就停了吧，先不跑全量回归，先攒修改」——多窗整窗对拍与其余改动一起攒批后回归（交易侧回归攒批纪律同叙事侧）。

**余留**：①用户裁定的「bad case 再看」=作弊门被跳过的票（9 张里 5 张作弊门非低活跃原因会拦：JAV 内部人卖出 54%/英伟达SI 缓慢拉盘/Look At Coins 无散户入场/铁匠 内部人卖出 29%/ONHOLD 缓慢拉盘）上线后攒批复审；②严口径命中但被「像样买方缺席」拦的 4 张（蝶变的力量/heyi×2/蝴蝶世界——前期无 0.2 级买单，用户定义未要求买家体量）待裁；③卖出侧「买入后十几钱包捆绑涌入全清」臂用户裁定**先不加**（案源 Look At Coins 0xed38a346…7777：重启后 44~47s 连续 7 块 11 个全新钱包〔7 个同为 0.0986 默认档〕把价推到 +50%、16 个买家里 15 个已卖；现有 T147 同块等额 ≥8 腿管不到=单块最多 4 钱包）；④本地 web 须重启才吃到 ?v=4.68；跑中实验须重启才生效（静态代码）。金狗侧全档=金狗台账 JG-37。

## T211 因子卖出过滤门管辖线 100→50（2026-11-22 金狗 bt-v179 0x4509…7777 复盘案，用户裁定「将触发 famous/聪明钱阻挡的 pp 改为 50」）

**案源**：bt-v179（金狗 v4 包重跑）0x4509…7777（flap）signals 页复盘——用户观察「后面的卖出没有被聪明钱买入挡住」。ticks 离线重放与引擎留痕逐位对拍（15:05:20 被 smart_hold 拦帧 sinceSmart=92s/smartSell60=0.1246 复现一致；买锚 fire 价 6.203e-9 由 15:04:13/15:05:20 两行引擎 pp 反推吻合）确认**机制全程健康**：15:03:48 smart 0x4af2561b 大买 0.0989B → 15:04:13 泵失衡臂被 pump_arm_hold 拦（T186）、15:05:20 被 smart_hold 拦（pp=102.2 首次进旧管辖门）。后四笔放行各因：①15:07:43 P10 pp≈+55.0 门外+smart 出窗 235s 双保险放行；②15:08:15 P11 pp≈+77.3 门外——smart 0x2ed7b456 23s 前大买 0.0988B；③**15:09:02 P10 pp≈+92.8 差 7.2 点门外——smart 0x2c26f58b 1s 前大买 0.3292B 照卖=靶心**；④15:10:51 P7（profitPercent>100 主了结）pp≈+195.1 辖内但同钱包 60s 内自卖 0.4104B ≥ 0.4 释放线=撤退信号压倒（正确放行，T157 D 修语义，T211 不动）。

**裁定**：①②③共因=T157c 管辖门 pp≥100（2026-11-17 立「pp<100 恒放行」本意放行止损/低盈亏减仓域）把 famous/smart HOLD 证据挡在门外——用户裁定管辖线 100→50：`FACTOR_SELL_FILTER_DEFAULTS.minProfitPct` 单点缺省改 50，famous/smart 两臂共用同门同改；pump 臂签名管辖（无论 pp）与 recoveryHold 独立管辖（peak≥80）不受影响；释放线 0.4/新鲜窗 180s 不动；止损域 pp<50 恒放行不变。

**实现**：`core/factor-sell-filter.js` 默认值单点+注释五处同步（头部 T157c 段标注 T211、新增立法段、bypass 互斥性段、DEFAULTS 注释、judge 管辖注释）；`AbstractTradingEngine.js` 判定注释两处同步；CLAUDE.md 机制段与 `docs/当前最优买卖策略.md` 四处现行态同步。实验 config 携带 `factorSellFilter:{enabled:true}` 即吃新缺省（覆盖键 `famousHold.minProfitPct` 语义不变）；**已跑/跑中实验不追溯，重跑/重启生效；182 须 pull**。

**单测**：_test_factor_sell_filter 189/0——A2/A11/C13/H6 缺省值断言 100→50；B3 放行带改 [-40,0,49.9]+新增 B5（pp=50 恰达）/B6（pp=92.8 案源域=旧线放走带）；C10/C16 边界 50/49.9；G5 跌破门帧 90→45；I9→pp<45 门外+I9b（pp=57.5=T183 立法案值从门外变辖内反证）；J3/J3b/J4/J9 帧移门外保签名断言纯净；N5 放行因改注「零 HOLD 证据」；E 对拍域收 pp≥100（pp∈[50,100)=T211 刻意扩管辖收紧带，非等价性对象——原腿 fire 域外空洞）；**新增 O 段案源四帧锁定**（O1 pp=92.8+smart 1s 拦=靶心/O2 77.3+23s 拦/O3 辖内出窗 235s 放行/O4 释放线 0.4104≥0.4 放行/O5 案源腿均非 pump 签名）。邻居 sell_debounce_mechanisms 88/0、clone_experiment 52/0。

**知情点**：扩管辖收紧面=[50,100) 域所有「famous/smart 180s 内大买 ∧ 60s 卖出<0.4」的卖信号改拦（含低盈亏减仓/深回撤腿）——金狗 30 票与全域伤害面前向收益对拍未跑（182 重跑 bt-v183/bt-v179 同集合对照即可量化，四帧里 ②③ 两笔将改拦、④ 释放臂放行不变）；famous-entry-exit（near_launch 域）与 pp≥50 互斥性减弱（pp 锚=本仓买价≠发行价锚，低开票可同低）但 HOLD 顺延与该腿「famous 撤离快跑」语义同源不冲突。signals 页徽章展示动态阈值零改动。

## T212 fpRetry 重评资格门控：腿条件翻假跳过不烧预算（2026-11-22 金狗 bt-v179 GWC 0xb71209cb…7777 复盘案，用户裁定「每一个条件的重试，也是要满足因子表达式条件的基础上进行的」）

**案源与根因**：bt-v179（金狗 v4 包）0xb71209cb…7777（flap GWC）signals 页复盘「07:54:49 为啥没有信号」→ 三路证据链还原（signal metadata / 182 引擎日志 / 真 FA 本地重放 `scripts/tmp-b712-fa-replay.cjs` 零网络重算）：①07:54:35.2 P1·首买唯一一次触发（74s 静默后 4 笔卖 tick，curVs +26.33% 贴线域内）被 FP 因子门 act_low 拒（act_idle 静默死寂 98.6% + FP27 大户静默卸货 60s top5 卖 0.15B/ath 43.5%）；②fpRetry 两次重评——+0.8s 仍 act_low 拒；**+12.8s（07:54:48.0）= 拉升波首 tick 时刻，腿条件已双翻假（curVs +31.4% 破全腿统一价格门 28.5 ∧ actTotalBnb 0.0985<0.1），这次重评两头皆死路**：FP 拒=白烧最后一发预算（bt-v179 实况 attempts n=2 耗尽终态）/ FP 过=被 BP 统一位置门（≤+28.5 已拉离拒）拦下、还白烧一次 cheat/BP Jev 配额——纯浪费（用户原话「脱了裤子放屁」）；③07:54:49.2 全波落地后 debounce 评估：十二合取项唯一 false=curVs +57.89%（九笔买单 1 秒 +25% 自己冲破买域）；07:55:18 闪卖回踩只到 +40.28%、07:56:06 起 +96%/+184% 更远，08:00:34 毕业全程零成交。结构性矛盾=**域内时刻=静默（FP 拒低活跃）/有活跃时刻=已出域（价格门拒）**——本票在这套门链下结构性买不进（与 JG-36 SI 案「debounce 吞 burst 首笔窗口」同族但更紧：波内首 tick 即出域，per-tick 评估也救不回；地板=滚动最低 3.9295e-9）。

**裁定（原话）**：「每一个条件的重试，也是要满足因子表达式条件的基础上进行的」——FP 重评资格=腿触发条件当刻复评门控。**翻假=跳过本次重评**（不烧预算、pending 保留到 30s 地平线照旧兜底终态，条件回真的下一个到点 tick 照常评）；**刻意不做「翻假即终态」**（讨论原案否证）：T203c 案源 0xb6ee 形状=FP 证据发育期价格快速上移、腿条件短暂翻假是常态，终态会把救回面砍掉；且终态后条件回真须全新触发（重吃 T110+全门链）慢于 pending 续跑。评估异常=保守方向按翻假跳过+warn（对齐门链「条件评估异常 fail-closed 拒」方向）。

**实现**：`AbstractTradingEngine.__fpRetryTickInner` 在腿对象查找后、`_factorGateEvaluate` 前插 `_fpRetryLegConditionPasses(strategy, factors, tokenAddress)`（AST 纯读零开销，ConditionEvaluator 懒实例缓存；factors=挂点传入全量因子表与触发评估同源——实时=factorsUpdated 发射物/回测=buildFactorMap(addr,tickTs)；腿无 condition 理论不可达〔signalGate 腿经 validateLegs 恒有〕→true 保持 T203 原语义）——实时/回测双挂点共享 glue 单点生效；翻假分支 `tr.noteSkip`+debug 留痕；`FpRetryTracker` pending 增 `skips` 计数（noteSkip 纯观测不动 lastEvalAt/remaining——spacing 语义不变、条件回真下个到点 tick 即评），过期/拒两条 metadata 留痕路径带 `skipped`（attempts 偏少可诊断）。CLAUDE.md fpRetry 段与《当前最优买卖策略》同步。

**单测**：`_test_fp_retry_gate.cjs` 新增 E 段——E1 noteSkip 纯逻辑（skips 计数/预算不动/lastEvalAt 不动/无 pending no-op）；E2 **事故现场反证**（0xb712 真时间线重放：fire 37/26.33/0.1504 条件真→+0.8s 条件真评 FP 拒→48.0/49.2/55.0 三刻翻假全跳过→+42.8s 地平线终态，attempts 恒 1、skips=3、预算剩 1 未白烧；对照无门控=+12.8s 即耗尽〔bt-v179 实况重演〕）；E3 源码锁（门控调用点在 `_factorGateEvaluate` 之前/noteSkip/skipped 落痕/noteSkip 零 Date.now）。邻居 9 件（act_front_gate/cheat_gate_engine/cheat_detection_service/factor_sell_filter/live_buy_failure_observability/participant_profile/run_engine_graceful_stop/signal_gate_engine/signal_metadata_cache）全绿。

**效果与知情点**：本票结局不变（curVs 再没回域——30s 过期终态 vs 旧形 48.0 耗尽，都是不买；FP27 大户静默卸货在 49.2 也仍命中，FP 层本就过不去），机制收益=①预算不再烧在注定零产出的翻假窗口；②堵住「FP 过+条件翻假」形状白烧 cheat/BP Jev 配额的通道；③metadata.skipped 使 attempts 偏少可归因。对 T203c 0xb6ee 救回形状零损（条件真时刻照常评）。**182 须 pull+重启实验才生效（进程态代码）；已跑/跑中实验不追溯**。

## T214 强庄胚子两 FA 键+强庄重启臂 v35 P15 候选（2026-11-22 LAB 0x1a081086…7777 案；⚠命中面分析否证③线、待用户终裁臂存废）

**案源与形状修正**：bt-v184（金狗集合）LAB（flap）signals 页复盘「前面交易一阵后冷却然后再起来」形状。初判「creator 底仓 61% 扛价」**有误**——钱包级逐笔还原（`scripts/tmp-1a08-creator.cjs`）：creator 首笔 0.75B 自买（117.27M 枚）→ **11~55s 分 8 笔递减卖出 0.44B** → 132s 清至 4.3% → 148s 深静默 → 283s 买回 0.25B（39.84% 首笔量）→ 295~316s 全新钱包鱼贯 0.13~0.18B/笔（71% 走 GMGN 系聚合路由）拉到毕业 +750%。真实形状=**清仓庄二次进场**非底仓庄扛价；「价格稳在发行价上方」的支撑=开盘段散户接走了 creator 的货+曲线残留深度，非庄底仓（用户「没有持有者但价格在发行价上=有持有者」的观察里那个持有者=creator 残仓 5M 枚 4.3%）。全周期现行体系零买入归因：61s P1 唯一信号被 FP26 尾段买力枯竭正确拒（当时砸盘进行中）→ 重启波可触发窗 296.0s 单 tick（holdDust 3→4 恰逢 curVs +25.3%，同秒次笔 +31.6% 出域）被 debounce 合并结构性吃掉（T132 per-tick 已于 2026-11-17 撤销）；常量锚 curVs 全程偏高 ~25 点=creator 首笔大买推高起跑线（首买价锚 vs 常量锚口径之争未单独立法，用户观察「发布价格比配置价格高不少」成立）。

**用户裁定（立法动机）**：「强庄币胚子的模式：散户出清 ∧ 价格未破发 ∧ 首笔大买家底仓仍在 + 长期沉寂 + 又有流量涌入。这个场景下要求持有者扣除 dust 大于一定数量就没有任何意义，帮忙加一个从买入信号产生到最后走通的路径」+「先完成这个修改，然后还是需要看看它命中的票的情况。单纯为了一个 case 去搞一个策略还是危险的，还是绕不开分析，如果分析结果不成立还要回退」。

**实现（873dec93 已 push）**：①FA 两新键：`quietExitVsLaunchPct`（最近静默段出口行可靠价 vs **T130 地板** min(常量,首买价)——刻意不含 T134 滚动最低，T170b 防洗白同款口径；出口行尘/outlier→null 宁 null 不冒充）与 `firstBigBuyerHoldPct`（首笔 ≥0.3B BUY write-once latch 大买家〔factorParams `firstBigBuyerMinBnb`〕，现净持仓÷首笔 tokens×100，**路径无关**=「底仓仍在」与「清仓回场」在键上统一为「庄此刻在场」——LAB 案源修正后此键是唯一能同时覆盖两形状的表达；无 latch→null fail-closed 真空冷却盘不适用）+FactorBuilder 白名单+单测 I 段 60 断言（含滚动最低不垫低分母反证/latch write-once/清仓 0/加仓 >100）；②deploy 脚本 v5 P15 强庄重启臂候选（T117 signalGate：quietSpan≥60s ∧ surge≥0.4 ∧ surgeSec≤30 ∧ 出口价∈[0,28.5] ∧ 现价∈(0,40] ∧ holdPct≥40 ∧ actTot≥0.1 ∧ launch 双 veto+cheatCrew，**刻意不带人气门**；maxTriggers=2+fpRetry=2）——**未部署**（命中面未过不 --commit）；③`scripts/tmp-t214-scan.cjs` 命中面扫描工具（182 跑：真 FA 重放+1s 簇 debounce 模拟+简版收益模拟〔−40% 止损/毕业/50s 停滞/窗尾强平〕）。

**命中面分析（T215 三窗，2026-11-22 跑于 182）**：w1004（金狗案源窗 12h，10399 token/1673 重放）+w1012（bt-v186 窗 36h，4251 重放）+w1103（bt-v185 窗 24h，1266 重放），评「除③外全过」fire（③线值分组汇总）：

| 组（每票首 fire） | n | 净 BNB | 胜率 | 三窗分布 |
|---|---|---|---|---|
| ③null（无 0.3B 首买 latch） | 77 | +0.971 | **48%** | +0.44/+0.42/+0.12 全正 |
| ③[0,10)（庄清光） | 70 | +0.903 | 39% | +0.20/+0.21/+0.50 全正 |
| ③[10,40)（LAB 带） | 6 | +0.551 | 17% | 全靠 LAB，余 5 票 −0.06 |
| ③≥40（庄在场） | 61 | +2.106 | 31% | +0.18/**+2.00**/−0.08 |
| 全部（③无） | 214 | **+4.531** | 39% | +1.41/+2.60/+0.52 全正 |

**③线否证**：≥40 组盈利 98% 集中在 w1012 两张毕业票（뉴이재명 +1.148/개구리씨 +0.807，去 top2 后 +0.046）；w1103 该组全亏；胜率 31% 低于无③的 39% 与 null 组的 48%；LAB 是 [10,40) 孤例。**「庄在场」无跨窗分离度，是负资产**。基线四件套（散户出清+未破发+沉寂+突涌）三窗全正才是稳定面；域外带（curVs 28.5~40）=现行腿结构性买不到的独占增量（89 票 +2.73，大赢家 뉴이재명/海水过滤器〔后者 hold=0 庄清光组〕均域外）。四张大赢家（LAB/뉴이재명/개구리씨/海水过滤器）在③任何线组合下都被切掉一部分——**无③基线版全吃**。

**模拟口径已知偏差（知情）**：先喂后结算=fire 买价偏低一 tick（LAB 模拟 6.327 vs 真实 debounce fire@295.2 价 6.677）；无门链（FP/AF1/cheat/BP 会再拦）；同票双 fire 只计首；老票晚期 fire（如 538622s）实跑不发生（TokenPool 淘汰）；「域内重叠」未评现行腿人气门（LAB 域内但 holdDust<4 现行腿仍不触发=非真重叠）。

**待用户终裁**：A=P15 去③基线版（四件套+全域 (0,40]）→ 182 部署 v5+clone 对拍端到端（门链真调增量净额）后决定生效；B=回退整臂（FA 两键留观察，四件套攒批）；C=P15 只留域外带（28.5<curVs≤40）结构性补充版。③线两版（≥40 原案/≥30）数据均不支持。

## T216 点位类型辨别与对应策略（pointType 模块）——T213b gatePolicy 泛化为引擎通用机制（2026-11-23，金狗 JG-39→JG-41 线收口案）

**入口**：用户由 T213b（好散户币通路 gatePolicy 归包）提案泛化——「当因子满足某条件时，后续门控（因子门+Jev 门）一部分可开一部分可关；模块与因子过滤模块类似基于因子实现；现行普通流程收编为『普通点位』类型；未来有强庄币雏形/强庄币拉盘前期等类型」。三项裁定：①类型注册表全局维护随模块版本（包经 modules.pointType 启用）②T213b gatePolicy 迁入作首个类型 retail_golden_pit、gatePolicy 退役③Jev 门支持 skip（cheat 门跳 16 题但引擎拉黑短路保留）。

**落地**：`src/market-analysis/point-type-router.js`（POINT_TYPE_VERSION='PT1'，优先级阶梯首匹配：retail_golden_pit〔黄金坑条件+policy 三键〕→ normal 兜底〔policy={} =现行全门〕；condition 复用 ConditionEvaluator；assertPointTypesValid 启动防线三防线同款）；module-registry 注册 pointType；AbstractTradingEngine per-signal `_classifyPointType`（两引擎门链块首分类一次 policy 线穿四门 ctx；metadata pointType 段含因子快照）；四门 policy 维度：factorCheckArms full/cheatOnly/skip、actFront normal/pass、cheatCheck full/skip（拉黑保留）、buyPoint full/stuffingOnly/skip。单测 point_type_router 11/11。⚠作用域事故：pointTypePolicy 误声明在 resume 块内=块外 ReferenceError（T203b 同款，bt-v193 首跑实锤「pointTypePolicy is not defined」，修复+源码锁锚 sgRecordTrigger 142/0）。

**黄金坑腿口径终裁（用户三轮修正，两处我方擅自添加被撤）**：①价格域**换回 currentVsLaunchPct≤28.5 地板尺**（earlyReturn 首价尺系我方误推断非用户裁定——commit 标注错误已更正；地板尺=全引擎同口径，代价=开盘高于平台常量票的**第二波**坑出域）②回撤**撤下限只留 ≤50 上限**（30 下限系我方添加；MOYNOK 第一波坑底 dd 28.8% 差 1.2pp 案驱动裁定）③墙龄 ≤900s 无下限（量门 4-15B 做 seasoning）。MOYNOK 验证：t+75/103s 早期点非黄金坑形状（ath 33.7<40/dd 19-25/vol 3.5<4——门链豁免救不了不自触的腿）；t+535s 第一波坑底全条件通过（curVs 地板 25.7% ✓ ath 46.9% ✓ 量 5.8B ✓ dd 28.8% ✓ 无下限版）。

**bt-v195 终形验证（89 票 golden-pit-35 集合）**：96 触发 → FP 作弊臂拦 16（cd400×7/arb_bot×6/act_ultra×2/launch_squad×1）→ AF1 直通 → **CD 全链拦 27（cheat×22/unhealthy×5——含案源 MOYNOK@t+535s 判 unhealthy，唯一保留的真流量闸拦下自己人）** → BP 塞单门 0 拦 → **成交 49 笔/18 票，总 PnL −0.2882B**（7 胜 11 负，最好问·九天 +0.045 最差麦当劳侠 −0.067）；卖出侧 famous_hold 仍在工作（因子卖出过滤拦 2）。门链机制端到端按设计工作。

**教训**：①克隆链虫——clone 不带 --pack 时 strategyId 沿父链继承，bt-v192 实跑旧包（gatePolicy 从未生效）直到 bt-v194 显式 --pack 才真验；后续克隆一律显式 --pack。②pkill -f 自匹配杀自身 ssh shell（[9]adafdef 防自匹配）。③tmp 部署脚本 upsert 不走版本递增链（研究包可接受，正式包走 deploy-trading-strategy.cjs）。

**余留**：①MOYNOK@535s CD unhealthy 判定值复核（作弊门把自己案源拦了——16 题快照待看）；②bt-v195 18 票 PnL −0.29 的分布复盘（7 胜全小赢、负票全浅亏——形状的 EV 问题回到 JG-41 结论，机制层已完整交付）；③未来类型（强庄币雏形/拉盘前期）按需追加（bump POINT_TYPE_VERSION）。工具：`scripts/tmp-deploy-golden-pit-pack.cjs`（git 外）、实验 bt-v188~195 谱系（bt-v193 stopped 留行=作用域事故现场）。

## T217 补（bt-v196 终验）：观测级门控端到端兑现——0xa04ee1ed/MOYNOK 双翻身

**bt-v196（0c525f8e，89 票 × PT2）对拍 bt-v195**：信号 96→115、成交 49→**81**、CD:cheat 拦 22→**8**（「唯一 strong=slowGrindPump」14 票翻身=差集精确生效）、FP 拦 16→16（normal 语义零变化 ✓）、PnL −0.2882→−0.4287。**案源 0xa04ee1ed CD 判 healthy 买进 ✓**（06:47:17 买入——g23NoSlowGrind 下 slowGrindPump strong 不产 cheat）；**MOYNOK 同批翻身买进 +0.1405B 全场第一**（bt-v195 死在 unhealthy=act low，正是裁定③去掉的 E 通道）。用户架构观全兑现：「原始因子→FP 门结果因子 / Jev 观测档位因子 / PointType=什么情况（因子表达式）走哪些门（因子表达式），顺序只为省 Jev 配额」。

**余留（与 T216 余留②汇流）**：EV 损耗集中卖腿侧——两大翻身票均被早送（MOYNOK +0.14 vs 研究 stall 2.45x；0xa04ee1ed 5 分钟离场 vs max60 9.11x）；多进 32 笔整体小亏。下一课题=「通路买进后拿不住」的卖腿复盘（含 almost 域 90s 流动性止损/卖确认窗在坑位类型的适配性）。

## T217 补 2（bt-v197）：黄金坑腿 v6 龄门 ≥90s——用户判据兑现（PnL −0.4287→−0.0553 亏损砍 87%）

用户裁定（2026-11-23 原话「因子中增加条件 tokenAgeSec 大于 90（交易了一段时间，大户还是不肯卖）」）：包腿+pointType 路由两处加 `tokenAgeSec >= 90`（c8a471c4，测试 89s 负例 12/12）。bt-v197（2b22253f，89 票）对照 bt-v196：BUY 信号 115→54、成交票 ~40→28、**PnL −0.4287→−0.0553（亏损砍 87%）**——90s 门切掉的正是 60~89s 年轻坑（浅亏集中带）；**全部盈利票无损保留**（MOYNOK +0.140/问·九天 +0.085/KASUMI +0.049/大表哥 +0.043），负票全部 ≤−0.061。减法只切垃圾不切肉——单窗成立，跨窗稳健性随下次整窗对拍顺带验证。黄金坑腿终形 v6：`tokenAgeSec 90-900 ∧ buyVolumeBnb 4-15 ∧ currentVsLaunchPct<=28.5（地板尺）∧ athVsLaunchPct 40-100 ∧ mcapFromPeakPct<=50（无下限）∧ bigBuyersCount>=3 ∧ bigBuyersHeldDust>=3 ∧ famousCopyWalletCircPct>0`。余留不变：卖腿早送（MOYNOK +0.14 vs 2.45x）为最大 EV 损耗源。

## T217 补 3（bt-v199 v8 双裁定）：famous 持仓上限 + arb 豁免——**首次正收益**（+0.0228）

用户双裁定（2026-11-23）：①「这一类型也豁免 arb_bot_holdings」（0xd64e 案 41% 机器单笔坐筹 6x 右尾——被动库存≠主动坐庄）②「famous 不能持仓太多，否则人也不敢买」上线 `famousCopyWalletCircPct <= 10`（用户裁线 10%，0xe14d 收割残仓 16.6% 死票锚定）。两处同步（2a368fd1，负例 16.6→normal 13/13）。

**bt-v199（608b8f75）对照 bt-v198**：BUY 54→**9**、成交 28→8 票、**PnL −0.0553→+0.0228（首次转正）**、亏损面全压分币级（最差 −0.006）；盈利 4 票=币安会飞 +0.012/羊百亿 +0.009/大表哥 +0.008/Laura +0.004。定向验证：0xe14d（famous 16.6%）**零信号 ✓**；0xd64e 零信号——**绑定约束=famous 41.28% >10**（41% 坐筹的 wash_trader `0x7a23…` 同时在 famous 名单=标签交叉分析的四只三挂钱包之一，famous 上限与 arb 豁免撞车、前者先生效，顺带兜住 famous 名单卫生问题；墙龄 123<160 双保险）。v9 存活信号 famous 全落 5~10% 带。

**黄金坑腿 v8 终形**：`tokenAgeSec 160-900 ∧ buyVolumeBnb 4-15 ∧ currentVsLaunchPct≤28.5（地板尺）∧ athVsLaunchPct 40-100 ∧ mcapFromPeakPct≤50 ∧ bigBuyersCount≥3 ∧ bigBuyersHeldDust≥3 ∧ famousCopyWalletCircPct (0,10]`；policy=`FP cheatOnly+臂豁免〔slow_pump_unload/arb_bot_holdings〕/AF1 pass/CD g23NoSlowGrind/BP stuffingOnly`。版本谱系 v1→v8：v5 地板尺回迁/v6 龄 90/v7 龄 160/v8 famous 帽+arb 豁免。

## T217 补 4（bt-v203 PT4）：arb_bot_holdings 豁免真正落地——PnL +0.1203→+0.8009（金鲨号单票 +0.664）

**PT3→PT4（d5867240）**：v8 裁定 arb_bot_holdings 臂豁免此前**只存在于 commit 信息未写入文件**（v8 补丁脚本 famous 帽 AssertionError 中途失败、同脚本第 3 处 arb 豁免连带未执行，bt-v202 0xd64e 仍被 FP 拦实锤）；PT4 补落+版本 bump+A1 测试断言全 policy。**教训二连：线值改动必须写完跑测试断言（A1 深层断言全 policy 即可挡住半落地）**。

**bt-v203（7d39f5fa）对照 bt-v202**：39 信号不变（腿条件未动）、成交 51→60、票数 20→23、盈利 8→11、**PnL +0.1203→+0.8009**。**定向验证 0xd64e=金鲨号**：BUY ✅（fp.pass=true arms=[]〔arb 豁免生效〕→ CD healthy → BP neutral）→ 卖出链完整工作（因子卖出过滤门 6 次拦截：pump_arm_hold×1/smart_hold×3/famous_hold×2——拿住机制在保护）→ 3 次卖腿清仓 cost 0.200/gain 0.864/**+0.664**（占全场收益 83%，单票集中如实注记）。**act 族臂拦截残留=零**（cheatOnly 构造性排除——用户「活跃·临近死寂豁免」要求已在机制内满足，12 码中唯一活跃度码 act_ultra 仍拦=协同出货真流量维度刻意保留）。

**黄金坑谱系成绩单（89 票同集合）**：v4 −0.2882 → 观测级 −0.4287 → v6 龄90 −0.0553 → v7 龄160 ≈平 → v8 famous帽 +0.0228 → v9 去帽 +0.1203 → **PT4 +0.8009**。余留：①单票集中（金鲨号 83%）——跨窗 OOS 验证待做 ②卖腿早送课题不变（MOYNOK +0.14 vs 2.45x）。

## T218 多粒度冷窗四键（用户提案「分时间活跃度因子」）：bt-v204 三窗冷门兑现——PnL +0.8009→+0.8620

**提案（2026-11-23 用户原话）**：「famous 进了代表叙事问题不大，并且盘子冷了一段时间，大户还是不肯走。但很多代币是热交易后面的退潮期，没有经过稍微长时间的考验。增加一套因子：分时间活跃度因子（距买点 15s/30s/1min/5min）。买入点位需要 15s/30s/1min 均为 low——明确退水期、大户还不走，说明票有点儿意思」。数据背书：金鲨号 0xd64e（+0.664）三窗 0.006/0.194/0.201、MOYNOK 535s 锚（+0.140）三窗 0.005/0.107/0.113——两大赢家全为「冷却后买入」形状（我方首算 MOYNOK 用错锚 598s 得出 3.7B，用户直觉纠正——598s 是第二波坑底、真买点 535s 是静默冷点）。线值=宽松版（用户裁 0.1/0.3/1.0）。

**实现（339a3f8d）**：FA 四键 actTotalBnb15s/30s/60s/300s——_activityFactors 单趟嵌套累计（与 act 10s 窗同环同源、闭区间对齐 act 语义）、_pruneActivityEvents 保留窗扩 max(2×activityWinMs, activityWinLongMs=360s)、FactorBuilder 快照透传、键集白名单+4；条件三窗进腿+pointType 路由（PT5）两处。单测 _test_activity_window_multi 12/12（窗口边界/乱序回推求和交换律/裁剪保留/探针收键/now 注入防前视）。

**bt-v204（590b3021）对照 bt-v203**：信号 39→**32**（三窗门杀 7 个退潮热买触发）、票数 23→20、盈利 11→8、**PnL +0.8009→+0.8620（+7.6%）**；双赢家全保留（金鲨号 +0.664 三窗 0.006/0.194/0.201 ✓、MOYNOK +0.140 三窗 0.072/0.174/0.180 ✓——引擎锚比手算 535s 略晚故 15s 窗 0.072 仍远过线）；负票压浅（最深 −0.030）。与 stallClose 的关系=设计自洽：冷点买+不反弹→50s 流动性止损快逃（等第二波过滤器）。**黄金坑谱系**：v4 −0.2882 → 观测级 −0.4287 → 龄90 −0.0553 → 龄160 ≈平 → famous帽 +0.0228 → 去帽 +0.1203 → PT4 arb豁免 +0.8009 → **PT5 三窗冷门 +0.8620**。余留：金鲨号单票集中 77%、卖腿早送、跨窗 OOS。

## T218 补（bt-v205 v11 冷窗线收紧）：三窗全部真冷——PnL +0.8620→+0.8443（微降换语义纯度）

用户复审 0xa04ee1（bt-v204 买入，三窗 0.081/0.294/0.773）裁定「依然不够冷，再控制下活跃度」；线值用户裁「15s≤0.12 / 30s≤0.25 / 60s≤0.5——15 秒没有什么特殊的，1 分钟内都要低」（15s 放宽不误杀、30s/60s 主刀）。PT5→PT6（d056ff3d，fixture 补三窗真值 12/12）。

**bt-v205（d151d500）对照 bt-v204**：信号 32→31、票数 20→19、盈利 8→6、**PnL +0.8620→+0.8443（−0.018 微降）**；0xa04ee1 **零信号 ✓**（用户指定票被杀）；金鲨号 +0.664/MOYNOK +0.140 双赢家保留。**关键机制验证**：31 触发点三窗**零越线**；v204 的热点位票换到更冷点位触发（0x1ea1b8：60s 0.948→新点三窗全 0.043——收紧让 fire 推迟到冷却段）、无更冷点的票（0x37d131）自然出局——「线值收紧=点位整体变冷」非「杀票」。微降成本=换点后部分票盈利略差。黄金坑谱系追加 **PT6 +0.8443**。余留不变：金鲨号集中 79%、卖腿早送、跨窗 OOS。

## T219 补（bt-v207）：stall 大户豁免否证回退，卖出阻挡扩展保留——PnL +0.9068 新高

**回退（用户裁定「回退大户持仓断流卖出豁免吧」，1c3604c6）**：bt-v206 对拍否证（流动性止损卖行 16→0、PnL +0.8443→+0.5449——豁免关掉 stall 逃生门，「大户在场」在坏票上是残局〔残仓大户卡死盘〕，14 票变坏 −0.36 远超 4 票变好 +0.065）；缺省 null=关（T219 前行为），显式 `bigHolderExempt:true`（默认 3/30）可恢复（T170c 破发档同款留档形态）。**保留**：卖出阻挡管辖扩展（curVs≥10 第二把尺）+ famous 低价止盈豁免（near_launch 建仓 ≥0.2B ∧ 已开始卖 → famousHold 放行）。

**bt-v207（015abcfa）对照**：信号 31、票数 19、盈利 6、**PnL +0.9068**（vs v205 +0.8443/ v206 +0.5449）——stall 豁免回退后卖行恢复 17（≈v205 16+路径差 1）；**保留两打磨净贡献 +0.0625**（MOYNOK +0.172 维持 v206 水平、大表哥 0.043→0.066→0.074 连升）；bot3 回浅亏（−0.006/−0.012/−0.030）。**黄金坑谱系**：…PT6 线收紧 +0.8443 → T219 全量 +0.5449（否证）→ **T219 回退 stall+保留卖出扩展 +0.9068**。现行卖出侧终形=factorSellFilter 管辖 pp≥50∨curVs≥10∨pump 签名 + famousHold/smartHold（180s/0.4）+ famous 低价止盈豁免 + stallClose 无大户豁免。余留：金鲨号集中 73%、跨窗 OOS。

## T220 famous 总供应占比帽否证：3%/5% 双线杀最大赢家 + per-wallet 画像无分离——键留观察不进门（2026-11-23）

用户假设（0x37d131…7777 案原话）：「famous 持仓占总供应量 5% 以上太多不敢买，理想最好别过 3%，但这个你看会不会杀好票」。数据验证（bt-v207 触发面 famous 最大持仓钱包×supply 占比分布）：**金鲨号 famous（0x7a2363a4，wash_trader 三挂钱包之一）持 9.81% 恰是全场最大赢家（+0.664）**——3%/5% 双线均把它切走；其余各票 max famous 占比 3.3~9.5% 与结局无单调关系（5.34%→−0.0302、5.96%→+0.0194、5.09%→−0.0011 混杂）。

**per-wallet 个体画像**（用户点名 bf00「老哥持有 5% 以上恐怕不是不行，它是个大割，杀跟单很猛，用户看到就不敢上了」）：bf00 作最大 famous 的 3 票结局混杂（0xf10324 4.22% pnl 0 / 0x37d131 6.95% −0.0043 / 0xfc305b 3.82% +0.0193）无干净分离；且 bf00 在 MOYNOK（正票 +0.172）上同样是「持续倒卖+底仓不动」收割者画像——「大割钱包在场」不是一票否决信号（反而可能是黄金坑推手）。**用户裁定「针对某个钱包的策略还有点早」→不立法**。

**落地**：FA 新增 `famousCopyWalletSupplyPct`（supply 口径单钱包 max 净持仓占比）**纯观察键不进门**（计算+发射+FactorBuilder 透传+键集白名单+_test_famous_follow_slot G2 收键）；famousCopyWalletCircPct 无帽现状维持（v9 裁定去帽不翻案）。

## T221 famous 跟单拥挤门 + 90s 冷窗（bt-v207 触发面复审两裁定）：famousFollowSlotMaxWallets ≤8 / actTotalBnb90s ≤1.0（2026-11-23）

用户两裁定：①0x2a05…7777 案「famous 的跟单太多了，同区块都挤爆了，抛压会很大，这种其实看到了也不敢上的」——「跟单我们就算 famous 买入后 1-2 个 slot 即可，远期的买入算是健康的，可以不管」②0x53691a…7777 案「盘子刚冷下来，一分钟的低活跃度期可能还是不太够，是否 1.5 分钟好一些」→线值 ≤1.0（用户选推荐项）。

**实现**：①FA 新键 `famousFollowSlotMaxWallets`——每个 famous 买入事件开 **2s 闭窗（含同块同行 ts）**，数窗内非 famous 买入钱包数（去重），全 famous 买点取 max；原料 `_activityEvents` 环（行带真 wallet、每 tick 恰 push 一次——读点全量扫=defer 乱序回推序无关；环保留 ~6min 使远期 famous 买自然出窗=「远期买入算健康」的机制化）；名单未启用/无 famous 买→0 fail-open（famousCopyWalletCircPct 同 0 语义）；famous 自身买不计、卖行不计。②`actTotalBnb90s`（90s 窗，与 15/30/60/300 同族单趟嵌套累计）。两键进黄金坑腿（v12）+pointType retail 条件（**PT6→PT7**）+FactorBuilder 快照透传+键集白名单。单测 `_test_famous_follow_slot` 13 断言（闭窗口径/famous 自身不计/卖行不计/乱序序无关/大小写归一/探针收键）+`_test_activity_window_multi` 14/14（90s 边界/嵌套自洽）+router 负例（跟单 16→normal、90s 1.4→normal、恰 8 过线）。

**线值锚**（前轮实测）：0x2a05 同块 16 钱包×1.355B vs MOYNOK 买点前 4 vs 金鲨号 0——≤8 分界干净。**bt-v208 对拍待跑**。

## T221 补（bt-v208 兑现+语义修正）：90s 门杀 0x53691a 兑现；跟单键环剪掉案源 → 改全生命周期单调 max——PnL +0.9390

**bt-v208（dbea1c97，v12 首跑）对照 bt-v207**：BUY 信号 31→28、成交票 19→17、盈利票 6→6、**PnL 0.9068→+0.9390（+0.032）**；双赢家全保留（金鲨号 0.664/MOYNOK 0.172）。**90s 门兑现**：0x53691a（−0.0302 负票）零信号被杀 ✓。

**跟单键案源 miss 归因（0x2a05 快照 famousFollowSlotMaxWallets=0 实锤）**：案簇在 t+23s（bf00 0.32B 买后 2s 内 16 钱包×1.36B），fire 在 **t+411s**——簇比 fire 早 388s，超出 `_activityEvents` 环 6min 保留窗，读点环扫描时簇已被剪掉 → 键恒 0 门未拦。**语义修正**：用户「看到了就不敢上」=污点不洗 → 键改**全生命周期单调 max**（写时锚累积：famous 买开 2s 闭窗锚〔含同块同行，建锚扫环补收先到行+per-tick 落入迟到行〕，锚数量界 16 无时间闭合——乱序迟到行恒找到锚，逐出最旧并入 max；读点=max(已并入, 活跃锚) O(16)）。单测补 H/I/J 三段（生命周期不洗/同块先到补收/锚逐出）13→17 断言。

**≤8 线在生命周期口径下的触发面**（bt-v208 触发点全史重算）：16（0x2a05，0.0000）/13（0x130291，0.0000）/11（0xf10324，−0.0124）三张越线全零/负；六赢家全 ≤8（大表哥 0x6dc1 恰 8 过线、金鲨号 5、MOYNOK 4）——**线值干净：切 3 非赢家零误伤**。预期 v13 增量 +0.0124。

## T222 臭名昭著钱包总流通持仓占比门（bf00 大割集合）：notoriousWalletCircPct ≤30——用户翻案立法（2026-11-23）

**入口**：T220 曾否证 per-wallet 画像（bf00 三票结局混杂）并按用户「针对某个钱包的策略还有点早」收档；用户随后翻案「我说的那个钱包，还是处理一下吧，因子名字可以是：臭名昭著钱包总流通持仓占比。BSC 链上有那么几个钱包，是真的用户看到就想躲的，这是其中之一，它持仓不多还行。就先在这个很特殊的钱包集合中放它一个就好了」。

**实现**：①`config/rosters/notorious-wallets.json` 新集合（用户维护，首个成员=bf00 0xbf004bff…ced4903）②FA 新键 `notoriousWalletCircPct`=集合钱包**合计**正净持仓 ÷ 流通(_circDen, T91a) ×100（合计口径=「总流通持仓占比」——集合是一个团伙印象的整体，非单钱包 max；负净持仓自然出局；0 语义=未启用/空/无命中放行）③loadNotoriousWallets 双引擎接入（famous 同款 fail-open）④单测 `_test_notorious_wallet` 9 断言（合计口径反证单钱包 max/T91a 分母/负净出局/大小写/真实 roster 文件形状）。

**线值裁定**（触发面 bf00 净流通占比分布）：50.3（平）/43.2（+0.019 正）/38.9（**0x37d131 案源**，−0.004）/25.6/24.5/24.6/21.3（−0.012）/MOYNOK 18.7（+0.172）……占比与结局不单调分离（MOYNOK 本身 bf00 占 18.7%）。用户裁 **≤30**：拦 38.9/43.2/50.3 三票垄断档（含最初点名案源 0x37d131），MOYNOK 距线 11 点安全；样本成本 −0.015（0xfc305b 正票被切，知情代价）。**注意**：该门是「心理安全门」非 EV 门——「用户看到就不敢上」的自实现性在回测里测不出反事实上行（MOYNOK 在 bf00 18.7% 下照样拉 10x）。

**腿 v13+PT8**：`notoriousWalletCircPct <= 30` 与 v12 两门（90s ≤1.0 / 跟单 ≤8）并列进黄金坑腿+pointType retail 条件；router 负例测试（38.9→normal/恰 30 过线）。**bt-v209 对拍待跑**。

## T221 补 2 / T222 补（bt-v209 终验）：三门齐上 PnL +0.9321——跟单门三杀零误伤、notorious 门自清算语义兑现（2026-11-23）

**bt-v209（08a885d7，v13）对照 bt-v208**：BUY 28→24、成交票 17→14、盈利 6→5、**PnL 0.9390→0.9321（−0.0069）**；五赢家全保留（金鲨号 0.664/MOYNOK 0.172/大表哥 0.074/币安会飞 0.021/家 0.020）。切单恰 4 票无新增：0x2a05（跟单 16，0.0000）/0x130291（跟单 13，0.0000）/0xf10324（跟单 11，**−0.0124**）/0xfc305b（notorious 43.2，**+0.0193**）——ΔPnL −0.0069 = 三跟单杀 +0.0124 − notorious 误伤 −0.0193，分毫不差。**三门合计（vs bt-v207 基线）**：90s 门 +0.0302（杀 0x53691a）+ 跟单门 +0.0124 − notorious 门 −0.0193 = 净 +0.0233（0.9068→0.9321 差 0.0253，余差=0.53691a 与切票间成交路径差）。

**notorious 门自清算语义（关键验证）**：案源 0x37d131（v208 fire 点 bf00 38.9%）未被切——旧 fire 点条件翻假后腿 per-tick 续评，bf00 收割减仓至 **22.94** 后同票更晚点位重新 fire（snapshot notorious=22.94/followSlot=5/90s=0.638），结局 −0.0043 不变；0xcc6b2e 同款（50.3→13.4 后 fire，恰 followSlot=8 贴线）。**门拦的是「bf00 高占比的时点」而非「bf00 出现过的票」——大割走了/减仓了就是健康票，与用户「它持仓不多还行」逐字一致**。0xfc305b（43.2% 且 bf00 未减仓）被切=line 裁定时的知情代价（正票 +0.0193）。

**黄金坑谱系**：…T219 回退 +0.9068 → v12 两门（90s+跟单环版）+0.9390 → **v13 三门（跟单生命周期版+notorious≤30）+0.9321**。现行黄金坑腿 v13 终形：龄 160-900 ∧ 量 4-15B ∧ 地板尺 ≤28.5% ∧ ATH 40-100% ∧ 回撤 ≤50% ∧ ≥3 大买家过尘线 ∧ famous 持有 ∧ 冷窗 15s≤0.12/30s≤0.25/60s≤0.5/90s≤1.0 ∧ 跟单 ≤8（全生命周期）∧ notorious ≤30。余留：金鲨号单票集中 71%（0.664/0.932）、卖腿早送、跨窗 OOS 待跑。

## T223 锚点买盘存在门（用户提案「死寂点对策」）：anchorTickIsBuy / anchor15sMaxBuyBnb 两键 + 腿 v14/PT9——bt-v210 胜率 36%→80% 但 MOYNOK 差 0.01B 近失（2026-11-23）

**入口**：用户提案「买入点有可能是完全死寂的不回弹点——如果买入点是个买入 或者至少买入点 15s 内有至少一笔还算说的过去的买入，完全死寂的概率就大大降低」；我方首轮直接模拟否证（锚前 15s 零买入 17/24、赢家全在死寂点），用户纠正「不能看因子过滤，有一些会在后面买入嘛」+「所有后面要上涨的币，都需要有买入的呀」——**机制精髓：死寂点被挡后腿在更晚点位重 fire=等第一笔像样买盘落地的反弹确认等价形式**。

**实现**：FA 两键（`_activityFactors` 同趟扫描零额外成本）：`anchorTickIsBuy`=环中 max ts 行（锚 tick）是否买入 1/0（无行=0 fail-closed）、`anchor15sMaxBuyBnb`=15s 窗最大单笔买额（0=无买）；条件 `(anchorTickIsBuy == 1 OR anchor15sMaxBuyBnb >= 0.03)`（**括号必须——数组元素 ' AND ' 拼接防 OR 优先级歧义**）；线值用户裁 ≥0.03B（15s 冷窗 0.12 的四分之一）。单测 activity A+ 五断言（锚方向/最大单笔/无行 0/乱序序无关）+router 负例/正例/边界三连。

**bt-v210（5dab9191，v14）对照 bt-v209**：BUY 24→7、成交票 14→5、盈利 5→4、**胜率 35.7%→80%（4/5）**、**PnL 0.9321→0.7621（−0.170）**；**零出血**（最差 0x37d131 平出 0.0000，v209 最深 −0.0072）。赢家去向：金鲨号 0.664 保（锚 tick 就是买）✓；大表哥 0.074→0.072、币安会飞 0.021 原样（更晚点位重 fire 等效）；家 0.020→0.005（重 fire 点位变差）；**MOYNOK 0.172 全失**。**用户论点在胜率/风险维度证实**：买盘存在条件把命中率从 1/3 提到 4/5、死寂点出血清零。

**MOYNOK 近失归因（关键）**：第二波首笔 0.125B 落在旧 fire 点后 45s——该 tick 时 curVs≈8.2%（价格域 28.5 内 ✓）、锚 tick 就是买（v14 新门 ✓）、30/60/90s 冷窗全过，**唯一卡死=15s 窗 0.13 > 0.12**（fire 后至该 tick 共 4 笔）。若该笔 fire=在 10x 波起点入场（优于 v209 +0.172 的静点买）。旧冷窗线与新买盘门在同一形状上对撞——**v14 把「买入点」推向「第一笔像样买盘」，而 PT6 收紧的 15s 线恰好把波首笔挡在门外**。线值取舍（15s 0.12→0.15 放行波首笔 vs 保持 PT6 语义）待用户裁定。余留：金鲨号集中 87%（0.664/0.762）、跨窗 OOS。

## T223 补 2（bt-v213/v214）：价格域双尺 OR——v16 线 5 无效（flap quote 盘换算坑）+ 用户裁线 15 接回 MOYNOK，PnL +0.8711（2026-11-23）

**v16 无效归因（用户「似乎依然不凑效」）**：v213 与 v211 bit-identical——MOYNOK 波首笔引擎真值 **earlyReturn=+8.2%**（非我手算 −0.9：wss_price_ticks 的 price_bnb 对 flap 非 BNB quote 盘是 quote 域原始价，引擎 FA 换算成 BNB 域后 currentPrice 完全不同——plat=flap/curPx 5.683e-6 实证）。`earlyReturn < 5` 差 3.2 点，触发面上零命中故 bit 一致。**教训：flap quote 盘价格因子手算必须过换算口径，引擎快照是唯一真值**。

**v17 线 15（用户裁定「那就 earlyReturn < 15」）→ bt-v214**：BUY 8→11、票 5→8、**PnL 0.7585→0.8711（+0.113）**、胜率 80%→62.5%。**MOYNOK 波首笔 17:27:16 买进 +0.160**（curVs 30.13/earlyReturn 8.2/15s=0.131——锚买门+冷窗+双尺全链兑现，vs v209 静点买 +0.172 略低=波首笔价已高于坑底）；五老赢家全保留（大表哥点位因 debounce 200ms parity 修复移 1s）。**15 线代价**：两张高涨幅域外票——0x2c3fdb（curVs **94.12**/earlyReturn 12.0，−0.023）+0x94c3cd（38.11/9.4，−0.020）。**线 <10 可挡 0x2c3fdb 保 MOYNOK 余量 1.8；<9 再挡 0x94c3cd 余量 0.8**——待用户裁定。

**现行黄金坑腿 v17**：龄 160-900 ∧ 量 4-15B ∧ (curVs ≤28.5 ∨ earlyReturn <15) ∧ ATH 40-100 ∧ 回撤 ≤50 ∧ ≥3 大买家过尘线 ∧ famous 持有 ∧ 冷窗 15s≤0.31/30s≤0.4/60s≤0.5/90s≤1.0 ∧ 跟单 ≤8（全生命周期）∧ notorious ≤30 ∧ (锚买 ∨ 15s 内 ≥0.03B 买)。**谱系**：…v12 +0.9390 → v13 +0.9321 → v14 +0.7621（80% 胜率零出血）→ v15 +0.7585 → v16 无效 → **v17 +0.8711**。debounce parity 修复（bt-v 族实验 config 缺 signalDebounceMs 键、回测落 1500ms 缺省 vs default.json 标准 200ms）自 v213 起生效。

## T223 补 3（bt-v215 v18 终形）：curVs 硬上限 33.5——双尺背离极端票清零，PnL +0.9147 / 胜率 83% / 零亏损（2026-11-23）

用户裁定（「再加上一个条件，无论 earlyReturn 多少，curVs 最高 33.5」——0x2c3fdb 案：fire 价相对首价仅 +12%〔earlyReturn 8.2 同类〕但地板尺 94.12〔发行后 9 分钟深跌 −63% 再拉回，相对滚动地板近 3 倍〕，用户信号页直感「第一笔价格怎么这么高」）。腿 v18：`(curVs ≤28.5 ∨ earlyReturn <15) ∧ curVs ≤33.5`——首价尺豁免与地板尺硬帽正交：接深坑拉回（MOYNOK 30.13）但不接拉上天的（94.12/38.11）。

**bt-v215（4fb228ad）对照 v214**：BUY 11→9、票 8→6、**PnL 0.8711→0.9147（+0.044）**、胜率 62.5%→**83.3%（5/6）**、**零亏损票**（最差 0x37d131 平出 0.0000）；0x2c3fdb/0x94c3cd 双挡无重 fire；五赢家全保留（金鲨号 0.664/MOYNOK 0.160/大表哥 0.072/币安会飞 0.017/家 0.001）。**「死寂点对策」系列终形**：v14 锚买门（死寂点不买等买盘）+ 冷窗放宽（15s≤0.31/30s≤0.4 放行波首笔）+ 双尺 OR（地板尺域内∨首价尺<15）+ 地板硬帽 33.5。**现行黄金坑腿 v18 全文**：`tokenAgeSec 160-900 ∧ buyVolumeBnb 4-15 ∧ (curVs ≤28.5 ∨ earlyReturn <15) ∧ curVs ≤33.5 ∧ athVsLaunchPct 40-100 ∧ mcapFromPeakPct ≤50 ∧ bigBuyersCount ≥3 ∧ bigBuyersHeldDust ≥3 ∧ famousCopyWalletCircPct >0 ∧ actTotalBnb15s ≤0.31 ∧ 30s ≤0.4 ∧ 60s ≤0.5 ∧ 90s ≤1.0 ∧ famousFollowSlotMaxWallets ≤8 ∧ notoriousWalletCircPct ≤30 ∧ (anchorTickIsBuy == 1 ∨ anchor15sMaxBuyBnb ≥0.03)`。**谱系**：…v14 +0.7621 → v15 +0.7585 → v16 无效 → v17 双尺15 +0.8711 → **v18 双尺+硬帽 +0.9147**。余留：金鲨号集中 73%（0.664/0.915）、跨窗 OOS、卖腿早送。

## T224 黄金坑策略正式落定+并入主包（用户两裁定「正式落定成当前策略的一部分」+「跟当前策略合并在一起」）：trading-standard-v1 v6 十六腿——bt-v216 集合对拍 0.9065 ≈ 单腿包 0.9147（2026-11-23）

**裁定链**：用户「不扫了，把这个策略正式落定成当前策略」→ 澄清「应该说当前策略的一部分」→ 再澄清「跟当前策略合并在一起」——黄金坑买腿（retail-good-path-v1 v18）并入主包 trading-standard-v1 作 **priority 16 兜底臂**（v5→v6 两版：v5 加腿、v6 补 modules.pointType:'v1'）。**pointType label 改名**（用户裁定「名字可以再准确一点」）：retail_golden_pit → **「Famous入场-大户在场-长时间冷寂-有买入的低价坑-二波潜力币」**（id 不变=数据/审计稳定）。**刻意不带 ladder 尾部 veto 组**（G1/G3/G4/G5/cheatCrew——出生窗簇键对 160s+ 坑位语义不同、捆绑/作弊由 FP cheatOnly 臂+CD 16 题兜底，T216 裁定）；fpRetry 保持 0（研究口径）。

**关键语义**：①buyPhase:'first' 每票只买一次——ladder 腿优先级高先触发，黄金坑臂=「早期未被 ladder 腿买走」票的坑位接棒；②pointType 模块随主包启用（v6）——点位分类与腿无关：ladder 腿触发点若因子恰满足 retail 形状同走好散户通路（FP cheatOnly+臂豁免/AF1 pass/g23NoSlowGrind/stuffingOnly），模块设计本意。

**bt-v216（32667790，主包 v6 跑 golden-pit-35 集合）对照 bt-v215（黄金坑单腿包）**：交易 15 票 vs 6 票、**PnL 0.9065 vs 0.9147（−0.008）**。**黄金坑腿（buy_15_16）正常接棒**：金鲨号 0xd64e（+0.664，最大赢家仍归它）+大表哥 0.058+家 0.005；**MOYNOK 归 t0 腿（buy_0_1 triggerNo=2）+0.160**——波首笔同一 tick 上 t0 条件（actTotalBnb≥0.1）与黄金坑条件同时满足、t0 优先级高先触发，同点位同结局（合并后行为等价）；ladder 各腿在集合票上新增 9 票净 ≈+0.002 中性（0x8ea194 +0.096 等 vs 0xfb3262 −0.044 等）。pointType PT13 生效（启动日志 modules=pointType:PT13 ✓）。主窗口 ladder 行为对拍（pointType 启用的全域影响面）待用户裁定是否跑。

## T225 强庄重启臂立法-否证-回退全弧（T214 案源 LAB 0x1a081086…7777；v35 立→T215 命中面否证③→T225 独舞严档否证→v37 回退移除，2026-11-23 用户裁定「如果这个形态没有好票，那就放弃这个形态」）

**全弧**：T214（2026-11-22）LAB 案立法动机=用户裁定「强庄币胚子：散户出清 ∧ 价格未破发 ∧ 首笔大买家底仓仍在 + 长期沉寂 + 又有流量涌入，holdersExDust 在此场景没有意义」→FA 两键（quietExitVsLaunchPct/firstBigBuyerHoldPct）+v35 P15 强庄重启臂（详见 T214 条目）。T215 三窗命中面（w1004 金狗窗 12h+w1012 36h+w1103 24h，7190 token 重放）否证③线：≥40 组盈利 98% 集中两张毕业票、w1103 全亏、null 组（无 0.3B 首买）胜率反而最高 48%——判据方向与数据相反；LAB 本尊 holdPct=39.85 差 0.16pp 不过线=原版连案源都召回不了。四件套基线（除③）三窗 +4.53/39% 但肥尾集中+模拟口径膨胀（老票晚期 fire 实跑不发生）。

**T225 独舞严档**（2026-11-23 用户四要素重设：①前期大钱包抢筹码=latch 首笔 ≥0.3B ②适当卖出不全清=holdPct>0 ③拉盘前大钱包持大比例=**出口时刻 latch 钱包占流通 ≥X**（脚本层快照，`scripts/tmp-solodance-scan.cjs`）④其它用户全部离场=出口正净持仓钱包数少；四件套保留+价格域 28.5）。LAB 链上精确画像修正：出口时刻（283s 拉盘前）creator 独占流通 ~100%（latchCircPct=100/exitHolders=2）——用户「庄家拿到全部筹码然后拉盘」准确（此前「creator 底仓 4.3%」是占首笔量口径，占流通口径=独占；e4ae 在 0~61s 段已卖剩 132s 清仓量）。**三窗严档（circ≥50∧holders≤2）10 票：LAB +0.610（毕业）唯一大赢，其余 9 张全死盘**（BIBI/宿命对视 circ=100% 平手、Willow/必孕套/Fomies/庄周/吕吕 −0.4%~−26% 慢亏，庄独占无人接力 stall 离场）——「一个钱包的独舞」命名精确：多数独舞没有观众。holders≤3 档 14 票补进 개구리씨 +0.81（毕业，circ=80/holders=3 近独舞）+12 张死盘。w1012 严档 8 票 **−0.185/13%**、w1103 微亏。

**裁定与回退**：用户「每一种 pointType 还是需要一定的合理性，并且在系统中能够复现，否则这个 pointType 不能激活」+「没有好票就放弃」→ ①不立 pointType 独舞类型（point-type-router 占位注释 strongbacker_egg/pump 留档）；②deploy 脚本移除 v35 P15 强庄臂（v37 十五腿=v34 十四腿+T224 黄金坑），182 已部署 v6→v7；③FA 两观察键保留（quietExitVsLaunchPct/firstBigBuyerHoldPct 无消费者零影响，单测 I 段留防线）。

**留档观察**：①LAB 与 9 张死盘的本质差异=独舞之后**观众是否进场**（LAB 295~316s 几十个新钱包 0.13~0.18B/笔、71% 走 GMGN 散户通道）——「庄独占+散户回流确认」若未来立 pointType 需加回流确认维度（涌入波新钱包数/路由占比），strongbacker 占位处续写；②四件套基线（沉寂+涌入+出口未破发）本身三窗全正但肥尾集中+晚期 fire 膨胀，如重启需票龄界与门链真调对拍；③LAB 案源全弧与 curVs 锚口径之争（首买价 vs 常量）见 T214 条目——锚上移臂未单独立法。

## T224 补（2026-11-23）：类型 id 改名 + 全域对拍攒批裁定

①**id 改名**（用户裁定「retail_golden_pit 也改一下吧，当前这个名字太泛了」）：`retail_golden_pit` → **`famous_holder_cold_pit`**（label 六要素 id 化：famous 入场背书+大户在场+冷寂考验+低价坑；「有买入」=机制、「二波潜力」=目标刻意不入 id）；PT13→PT14（policy/condition 零变化，id 为审计维度 bump）；主包 description 同步 → v8。历史信号行快照存 label（旧名显示正常，前端不查注册表）——数据/审计兼容由快照自包含保证。
②**全域对拍攒批**（用户裁定「先不全窗测试，先攒修改最后整合在一起测试」）：pointType 随主包启用的 ladder 全域行为变化（retail 形状点位门链放宽）纳入攒批清单——与后续修改整合后统一对拍，本轮不单独跑主窗口。

## T226 famousHold 大买线 0.1→0.09（用户裁定「有时候需要付 gas」）：0xa38b…7777 개구리 씨 案源 0.09836 贴线 miss 续窗失败（2026-11-23）

**案源**（bt-v223-solodance8-armfix `ae353b9f`，token 0xa38b2d9478d8a9ed87ec0fc93ea29e3e69dc7777）：用户信号页质询「卖出点位前 11:38:02 有 famous 买入，为什么没挡住卖出」。取证：famous `0x5576…5e81`（roster 命中）11:38:03 单笔 **0.09836 BNB < 旧线 0.1**（差 1.6%）不记 `_famousBigBuyLastAt`，其后 20+ 笔全为 ~0.001 尘埃单亦不到线；180s HOLD 窗从 11:36:09 那笔真大买起算 → 11:39:09 过期 → **11:39:20 放行卖出（+67%）**。机制本身工作正常：famous_hold 拦 3 次（11:36:09/11:36:58/11:39:06）+ smart_hold 拦 3 次，共推迟卖出 3 分 11 秒（peak 100%→157%）；卖后 1s 有 1.38B 非名单大买拉 35% 为后话。

**裁定与改动**：用户裁定「famousBigBuyBnb=0.1 改为 0.09，因为有时候需要付 gas」——famous 发 0.1 意愿单经路由/gas 后链上净额常见 0.098x，0.1 整线把这类单全部漏记。改 `FourMemeFactorAggregator.js` `_fp.famousBigBuyBnb` 默认值 0.1→0.09（factorParams 可覆盖不变）；smart 线 0.02 刻意不动（注释对齐）。单测 `_test_since_entry_factors.cjs` K2 段换新线闭界断言 + K2a2 案源反证（0.09836 必记时刻）；`_test_factor_sell_filter` 门判侧注入因子值不受影响复跑 195/0。**生效条件=进程重启**（跑中实验须重启）；回测重跑才反映新线。

## T225 终段：独舞形态重立+正式发布并入主包（用户裁定「把这个 pointType 对应的策略正式发布，合并到系统当前的交易策略中」，2026-11-23）

**重立弧线**（初版 v35 回退后，用户以四轮精确化裁定重设判据）：①时序画像（「开盘大户小户买→大户小户卖→(大户留仓)沉寂→拉盘」）②「盘面干净=卖出潮后无新资金跟进」（非开盘段安静——开盘热闹允许，ZKind 1.47B 持续接力才脏）③尾窗改 actTotalBnb60Ex15≤0.05（「一分钟活跃度=15秒活跃度」——固定 180s 尾窗对短周期票把开盘老买入盖成跟进假阳性，개구리씨 0.1175 实为开盘散户 0.1001+三尘）④大户之外总买入线 quietExitOthersBuyBnb≤0.3（湖南 0.597 闪进闪出团伙案；8 票引擎口径毕业票 max 0.267 与湖南 0.597 区间干净分）⑤拉盘波不绑卖 quietSurgeSellBnb≤0.05（ZEC 0x5bd4…7777 案：fire@135s 同秒买 0.604∧卖 0.5084 对倒绑定）⑥FP 臂豁免 fam_holding_thin+oversell_residual（개구리씨 被前者拦 ×4；残局形状与独舞语义不冲突）⑦pointType 豁免低活跃两道同源拒（actFront:pass + cheatCheck:g23NoE——E 通道判据=act=low∧sbw≠burst 与 AF1 reject_low 同一证据组合；A/L/M/N 真作弊照判）。

**机制沉淀**：①FA 出口快照键族（quietExitBigBuyers/OthersBuyBnb/TailBuyBnbEx/EndWithSell/LatchHoldPct——quiet 定格点快照，上界=定格前一笔防苏醒本笔自计）+quietSurgeSellBnb（波内卖出累计）+actTotalBnb60Ex15（段值键）；②cheat-grade 规则集 g23NoE（G24@差集机制第二例）；③**FP 臂差集盲区修复**（filterArmsByClass 的 famous/tail/pvp 三族 reason 此前不经过 armExempt——只滤 arms 数组 cd 族；개구리씨 豁免无效的根因）；④solodance-8 Case 集合（8 票候选池，ec84fa49）+solodance-test-v1 对拍包（1 独舞买腿+v7 卖腿）。

**验证链**（solodance-8 集合，signalGateReal 真调门链）：bt-v217（初版四件套：LAB 腿触发+FP 过+AF1 拒）→bt-v218（PT15 AF1 豁免：cheat E 拒）→bt-v220（PT17 g23NoE：LAB 全链 +225.81%）→bt-v223（PT19+臂差集修复：개구리씨 过 FP 重试 ×4 →+67.22%）→bt-v224（T226 famousHold 线 0.1→0.09：개구리씨 +138.48%）→**bt-v225（主包 v9 十六腿：+0.7286/胜率 100%/6 死盘全拦——LAB/개구리씨 与独立包 bit 一致，重叠触发的湖南/ZEC 走 normal 门链被 AF1/FP 正常拦）**。

**正式发布**：trading-standard-v1 v8→v9（ladder v38 十六腿=v34 十四+T224 黄金坑 P16+T225 独舞臂 P17）；独舞臂九键与 pointType strongbacker_solo_dance（PT19）同串；signalGate{maxTriggers:2,fpRetry:2}。初版 v35（firstBigBuyerHoldPct≥40 线）经 T215 命中面否证的教训留档：单键「庄在场」无分离度，终版=快照时序形状（唯一/留仓/卖收尾/死透/不绑卖）+门链类型化豁免。

**余留**：out-of-sample 未跑（独舞腿三窗全域命中面——solodance-8 是事后池，新窗验证攒批）；개구리씨 型（短周期）与 LAB 型（慢周期）在 60Ex15/othersBuy 线上的全域分布待观察；跑中实验须重启吃 v9。

## T227 famousHold 状态窗臂：famous 仍持仓 ∧ 卖出挂起未满 60s → HOLD 不限 180s（用户裁定「famous 有持续入场的话，famous 卖就没关系」；案源 개구리씨 0xa38b…7777 bt-v223 卖后 +421% 只拿到 +67%）（2026-11-23）

**动机**（T226 续案）：用户「这些大票还是卖得太早，还有没有其它方法能再延迟卖出」。개구리씨 案：11:39:20 卖出（+67%）后 famous `0x5576…5e81` 全程零卖出持续买，卖后 10min 最高 +421%。方向提案 A~D 中用户选 A（时间窗→状态窗）。

**侦察三轮**（182 `scripts/tmp-famhold-state-scan.cjs`，5 窗+金狗 67 token 卖出面，命中 6 票；flap quote 盘价格域坑=第一轮 -99.9% 全废，tick 域相对口径修复）：①任何卖即放 +24.9（개구리씨 单票主导）；②0.4 释放线 **-29.9 被否证**——famous 撤退全是分批小额快闪（单笔 0.01~0.16、60s 窗 ≤0.266），等达线已跌 20~28pp；③**卖后 60s 无新买 +9.4**（用户裁定形状：买入续命——개구리씨 卖 0.16 后 49s 买 0.025 续命保 +34.7 段；「卖了就消失」60s 后放——金鲨号 -7.5→+3.5 翻正、0x1a44 -20.5）。E3 深跌出口全轮 1 次、E4/E5 兜底工作正常=无锁死形状；硬出口全在门外（stallClose/毕业/止损不过 filter）+pp<50∧curVs<10 出管辖。

**立法**：①FA 新键 `famousSellPendingSec`（卖出挂起秒数：`_famousSellPendAt` 单调推进防乱序回拨、famous 买入 ts≥挂起清 null 续命〔晚到买不清〕、null=无挂起）+FactorBuilder 快照透传（famousCopyWalletCircPct 同轮入白名单）；②门侧 `FACTOR_SELL_FILTER_DEFAULTS.stateNoRebuySec=60`（0=显式关）：状态臂命中=`circPct>0 ∧ recentSell<0.4 ∧ ¬(pendSec≥60)` OR 进 famousHit（cheapExit 豁免同判、时间窗臂独立并存）；null/0 全 fail-open（旧 FA 不拦）。单测：`_test_since_entry_factors` K11 六断言+K9f 扩（111/0）、`_test_factor_sell_filter` S 段 13 断言含案源反证帧（208/0）。**生效=进程重启**；对拍两臂（win1012 窗 A=默认开/B=stateNoRebuySec:0）随后补录。

**T227 对拍补录（win1012 36h 窗两臂，同包 solodance-test-v1 v1）**：A 臂（状态臂默认开）100→**100.6982（+0.70%）** vs B 臂（stateNoRebuySec:0）100→**100.6129（+0.61%）**=净增 **+0.0853**，全部来自案源本尊 개구리씨：B 臂 03:41:12 起四腿分批全清 0.477（+138.5%——T226 新线 0.09 时间窗贡献，两臂同享）；A 臂状态臂续拦到 03:45:24（释放链=famous 03:44:15 卖 0.16 挂起→03:45:04 买 0.025 续命→03:45:18 卖 0.48 达撤退线，**与侦察反事实 E1_big_sell 逐秒吻合**）三腿全清 0.5627（**+181.4%**）。Giggle 英雄两臂 bit 一致（+171.5%）零扰动、无新增亏损票。⚠单窗单票贡献（案源本尊兑现）——生产分布待观察，与侦察 6 票（金鲨号翻正/0x1a44 小亏）合成完整证据链。

## T227d 状态窗释放语义修正：卖出金额退役，唯一释放判据=180s 无任何 famous 新入场（用户裁定「止盈也很常见，但是它们止盈没关系，只要有新入场的即可」）（2026-11-24）

**用户纠错**：T227 首版「03:45:18 卖 0.48 达撤退线释放」不对——链上取证 famous 03:45:18 卖 0.4805 后 **03:48:03 买 0.1316 回归**+三笔小买（03:48:22/30/36），03:48~49 拉到 5.93e-8（比 03:45:18 高 159%）。大额卖出=波段止盈非撤退，只要近期还有新入场就不该放。

**侦察对照（同 6 票，释放=sinceAnyBuy>180）**：개구리씨 **+116.5**（hold 到 03:49:04 断流出口 3.68e-8，吃到主升）vs 挂起形状 +34.7；**其余 5 票全部卖点即释放（Δ ±3 内）**——卖点时 180s 无 famous 买的票状态臂零干预（旧形状 0x1a44 -20.5/0x0888 -22.4 的拖尾代价消失）。形态极干净：机制只在「famous 还在买」的票上工作。

**修法**：①FA 新键 `sinceLastFamousAnyBuySec`（任意金额 famous 买最后时刻——小买 0.025/0.01 也推进，在大买线 early-return 之前；乱序 Math.max 单调）；②状态臂=`circPct>0 ∧ anyBuySec ≤ releaseNoBuySec(180)`，**压制 0.4 撤退线**（famousHit=(¬released ∨ stateHit) ∧ (sinceLast 窗内 ∨ stateHit)）；配置键 stateNoRebuySec→**releaseNoBuySec**（缺省 180，0=关——无存量配置安全改名）；famousSellPendingSec 键保留纯观察（门侧不再消费）；③FactorBuilder 透传 anyBuySec。单测 K12 四断言（115/0）+S 段重写 15 断言（210/0，S3=撤退线被新入场压制的案源靶心）。时间窗臂/cheapExit 语义不变。

**T227d 对拍事故与修复（bt-v228 两臂 bit 一致=状态臂零增量）**：개구리씨 03:41:12 放走反查——FA blocked 帧 anyBuy 恒停 03:38:03：**famous 流写点①在 priceReliable 区内，尘门（minPriceUpdateBnb 0.002）把 0x00098 尘埃买整段滤掉**（T137 以来 famous 流键固有口径），而「只要有新入场」语义不限金额。修=anyBuy 推进挂**全量区**（尘门豁免，defer 假 wallet=路由不在 roster 不误记）+applyWalletTick 无 smartBotEligible 门补跑（幂等单调 max 双写无害；尘行 priceReliable 重算 false 恰是最需补的行）。大买键/卖出环/near_launch 口径不动（仍可靠价门）。本地事故现场重放 anyBuy@03:39:20 77→12 ✓；单测 K12e 三断言（119/0）。

**T227d 对拍终数（bt-v229 两臂，尘买修复后）**：A 臂 100→**101.1362（+1.14%）** vs B 臂 100.6129（+0.61%，三轮全同=基准稳定）=**净增 +0.5233**（T227 首版 +0.0853 的 6 倍）。개구리씨 完整链：03:41:12 P7 帧 anyBuy=124s（尘买修复后）状态臂拦（连续拦截不重复留痕）→ 03:42:14 大买/03:45:04 小买/03:48:03 回归+三小买持续刷新 anyBuy → hold 穿全部波段 → **03:49:16 毕业事件全清 0.2→1.0029（+401.5%）**（毕业卖=独立硬出口不过 filter，恰在 03:49 峰值区接住）。Giggle 英雄 +171.5% 三轮零扰动。三轮谱系：T227 首版（60s 挂起+0.4 线）+0.0853 → T227d 未修尘买 0（bit 同事故）→ **T227d+尘买修复 +0.5233**。

**T227d 金狗集合复跑（bt-v230，2026-11-24 用户指令「更新这个策略到当前策略。然后重新回测一下当前的金狗集合」）**：克隆 bt-v184 基底（strategyId 启动解析=v9 包+182 代码含 T226/T227d/尘买修复），case 集合 30 票。**12 票，引擎终值 103.0272（+3.03%），逐票合计 +3.0665 vs T210 基线 +2.1838 → 净增 +0.8827**。卖出侧（同买票对拍）：**AGI 0x898a +0.1417→+0.6513（+0.51，状态臂旗舰：04:07:28~04:08:49 五连 famous_hold anyBuy 22~103s，hold 到 04:10:21/04:11:50/04:12:40 三笔+04:14:09 毕业全清 3.35e-5 vs 首卖尝试 ~1.2e-5）**、登天猫 +0.028（侦察案源，anyBuy 183s>180 按时释放）、**牢猫 0xe836 +0.0778→−0.0236（−0.10 伤害面攒批：famous 持续小买 anyBuy 19~35s 但价格阴跌，hold 89s 至 famous 清仓 circPct→0 释放卖在更低点）**、其余 7 票逐票一致零扰动。买入侧（v9 包演进非 T227d）：新进 **MOYNOK +0.4032（JG-39 案源终于买进=T223 v18 双尺生效）**+**LAB +0.4516（T225 独舞臂兑现）**；消失 下雨了 −0.2267（4 买信号全被门链拒）+神龙犬 −0.1812（零触发）。**牢猫伤害面入 0x1a44 同族攒批**（famous 假续命形状：小买不断但价格阴跌——无金额线的已知代价，待票量裁定）。

## T228 smartHold 状态臂：T227d 逐行镜像（用户裁定「现在聪明钱没有用到 hold 压制中吗？如果没有用肯定要用的」）（2026-11-24）

**现状确认**：smartHold 此前只有时间窗臂（180s 大买 ∧ 60s 卖<0.4），无状态臂——smart 不在 hold 压制中。**镜像形状**：状态臂命中=`smartCopyWalletCircPct>0 ∧ sinceLastSmartAnyBuySec ≤ releaseNoBuySec(180)` → HOLD 不限时且**压制 smart 0.4 撤退线**（`smartHit=(¬released ∨ stateHit) ∧ (sinceLast 窗内 ∨ stateHit)`）；释放唯一判据=180s 无任何 smart 新入场（任意金额买算入场，尘买计入——**写点直接挂全量区+applyWalletTick 无门补跑，T227d 尘买坑一次到位不复发**）。配置 `smartHold.releaseNoBuySec` 缺省 180、0=显式关（SMART_HOLD_DEFAULTS 动态归一化自动认得）。FA 两新键：`smartCopyWalletCircPct`（单钱包最大正净持仓÷流通，0=名单空/无命中放行）+`sinceLastSmartAnyBuySec`（null=从未买 fail-open）；FactorBuilder 快照透传。**风险同源**：sm 名单前视（时间窗臂本来就在用，状态臂零新增风险）。单测 M6 五断言+T1~T12 十二断言（`_test_since_entry_factors` 123/0、`_test_factor_sell_filter` 222/0）。对拍（win1012 两臂 A=默认/B=releaseNoBuySec:0）随后补录。

**T228 对拍补录（win1012 三臂）**：A（famous+smart 双状态臂）101.1362 = C（famous 开+仅 smart 关）101.1362 **逐位相同=smart 状态臂本窗零边际**；B（双关）100.6129=famous 状态臂 +0.5233 复验。归因：win1012 可延迟面（개구리씨 等）全由 famous 状态臂覆盖，无「famous 缺席而 smart 在场」票。**smart 状态臂真实分布观察点=金狗集合重跑（31 票含 개구리씨）**——机制已立法（222 断言锁定），分布证据待集合跑。⚠对拍臂克隆基线注意：隔离 smart 须从 famous-on 基底克隆（从 famous-off 基底克隆会双关混淆——首轮 B 臂事故，C 臂补正）。

## T228b 方向四（whaleHold raw bluechip roster）探针否证（2026-11-24）

**动议**（用户「GMGN 提供 whale 钱包获取……它们是蓝筹币的持仓大户，跟内盘没啥关系可以用」→ 方向四=bluechip_owner 标签 roster 做 whaleHold 臂）。**侦察**（5 窗 58 卖点面反事实）：bluePresence **20/58（34%）**、famousAlready **0**（独立于 famousHold）、stateHit 11 票 Δ mean +2.1/med +0.3/5 负——面上有独立增量，但**钱包归因否证**：11 命中点持有者 winrate 全 0.13~0.26（除一张 0.555）、profit 全负（−21249/−48298/−17659 等）——**bluechip_owner 标签=曾经持过蓝筹的重度内盘交易者（~2000 票/30d），不是「蓝筹闲钱」，进场行为与散户无异零判别力**；且 2026-11 标签重放 10 月窗=时间错位（今日蓝筹持有者≠案发时蓝筹持有者，前视风险实体化）。**裁定：raw roster 否证不立法**；「whale」真身转向链上行为轴（方向二：≥0.2B 大买家留存）。roster 文件留档不 commit（24 址+提取脚本 tmp-whalehold-*.cjs）。

## T228c 方向二（链上大买家留存在场臂）探针否证（2026-11-24）

**动议**（用户「方向二有点拿不准，也可以试试」——whale 真身=链上行为：≥0.2B 大买家队列留存）。**侦察**（5 窗 58 卖点面，Part A 臂反事实+Part B 留存率判别）：A 命中 **56/58**（大买家在活跃票无处不在，盲拦全场 Δ med −6.5/35 负不可立法）；**B 判别倒置**：留存率 [0.5,1]（大户还在）45 票 30min 最高均值 **+56.1%** vs (0,0.5)（大户基本走了）11 票 **+131.5%**——「大户在场」不预测上行、反而在场形状后续上行偏小。与既有证据族同向：JG-40 famous 最后一棒/休眠点火幸存者反转/JG-41 负 EV。大正 outlier（0x4509 +322/개구리씨 +116.5）恰是 famous/smart 名单已覆盖案源。**裁定：不做 blanket 大买家臂**；「延迟卖出」信号轴收口=curated 名单（famous 39+smart 158）为唯一有效载体，raw 标签/raw 大单队列均否证。探针工具留档 tmp-bigbuyer-retention-scan.cjs。

**T228 金狗集合复跑补录（bt-v232，31 票含 개구리씨，2026-11-24）**：103.8347（+3.83%）vs bt-v230（30 票）103.0272（+3.03%）**净增 +0.81 全来自 개구리씨 +0.8029**——T225 独舞腿 03:34:46 买进、T227d famous 状态臂连拦 03:36:09/03:39:06/03:39:20 三次卖尝试（anyBuy 14/1/12s 尘买计入）、hold 到 03:49:16 毕业全清。**smart 状态臂首现分布=2 拦截行**（MOYNOK anyBuy=177/famAnyBuy=185、登天猫 anyBuy=152/famAnyBuy=183——均 famous 已出窗而 smart 在场）：登天猫 +0.5406→+0.5512（**+0.011=smart 状态臂金狗集合首笔可归因增量**）；MOYNOK 净额不变（拦点非绑定）。其余 12 票逐票一致零扰动。

## T229 十四腿价格门早回场 OR 臂（earlyReturn<15 ∧ curVs≤33.5）（2026-11-24）

**案源**：bt-v230（金狗集合 v9 包）GWC 0xb712…7777（JG-38 第二生命）——07:53:08 重生波 0.74B 一秒穿出 +28.5% 买域（波顶 41.7%），07:53:16.2 抛压回踩 30.26% 却零信号：回测买评估统一走去抖（T132 逐笔直评已于 2026-11-17 用户裁定撤销），评估锚=波后 200ms 到期时刻——波内域内时刻（11.25%/23.41%）从未被评估；反事实逐笔直评亦死（域内两笔 holdersExDust 2/3<4——第一生命只留 1 个 ≥0.015 持有者，波买家没攒够）。用户指令「给常规的所有臂，也增加一个 earlyReturn 的或条件吧，至少让 07:53:16.200 能有信号…earlyReturn 也要加 curVsLaunchPct 限制，只是放宽一些」。

**形状**：十四腿价格门改 `(基线 OR (earlyReturn < 15 AND currentVsLaunchPct <= 33.5))`（基线=28.5×12 腿 / 20 RL15 / 10 RL10；**常量与黄金坑臂 p16 同族**）。`earlyReturn`=现价较**首笔可靠成交价**涨幅（FA `firstPriceBnb` 基准）——「价没离开出生价多少」语义，非回踩计时。

**阈值卡点验证**（本地 FA 全量重放+去抖 200/1000 虚拟时钟逐 fire 评估新包）：07:53:16.2（curVs 30.26/earlyReturn 14.11）✅ p1~p3 触发；07:53:17.2（29.24/13.22）✅；07:53:08.2 波顶（41.71/24.15）T+Y 双拦；07:53:21.2 回弹（34.4/17.74）双拦；07:54:48.2 T203d 重评时刻（31.4/15.11）T 拦（差 0.11）→ fpRetry 重评仍 skip、T203d 行为不变；07:54:35.2 基线臂照常触发零变化。T=15/Y=33.5 为「目标时刻放行+全部对照时刻照拦」的黄金坑同族解。

**部署**：包 v9→v10（ladder v39；182 --commit 已执行 2026-11-24）；docs/当前最优买卖策略.md 已同步。

**T229 金狗集合对拍（bt-v233 v10 vs bt-v232 v9，2026-11-24 用户指令「干吧」）**：引擎终值 103.8078 vs 103.8347 = **−0.0269**；信号 110/42 vs 104/42（+6 BUY 行）。**GWC 目标兑现**：07:53:16.2 触发成功（buy_0_1 no1，price 4.0243e-6/earlyReturn 14.1% 与本地回放逐位一致）→ FP 因子门 **holder_quiet_unload** 拒（波钱包 0.74B 买→8 秒后 0.21B 卖卸货形状被识破）+fpRetry 23:53:17.0 重评同臂再拒 → GWC 依旧零成交；07:54:35.2 第二触发 act_low 拒（v9 同款）。**豁免面伤害首次量化**：AGI 0x898af40efe…7777 −0.0271——T229 让 buy_2_3 提前 29s 在 (28.5,33.5] 带触发（04:01:32.2 vs v9 基线臂 04:02:01.2），首评 act_low 拒→fpRetry 04:01:57 过→买价 5.75e-6 较 v9 5.57e-6 高 3.3%→四卡卖净额 0.6242 vs 0.6513（「提前触发但门链放行时买更贵」=放宽面的结构性代价，与 bt-v148 教训同向：回调段 (0,28.5] 才是利润主体）。MOYNOK×4/扁头×1 新信号零成交影响。**背景**：GWC 被拦点此后拉到 4.03e-5（发行价 ~12 倍、07:53 被拦点 ~10 倍）——holder_quiet_unload/act_low 两拒点错过的形状=JG-38 后续立法候选。

## T228d 机器钱包首入延迟卖探针否证（2026-11-24 用户假设「机器钱包也很鸡贼，不好票一般不上」）

**形状设计**：609 址机器标签（dex_bot/arbitrager/sandwich_bot，winrate 中位 0.211）做「在场」必 blanket——信号改为**首入事件**（机器钱包首次买入本票=筛票行为，180s 新鲜）。**侦察**（5 窗 58 卖点）：PartA 首入臂 hit 33/58 Δ mean −0.4/med −7.8 不可立法；PartB 判别分桶有表面梯度（距首入 ≤60s→30min 最高 +85% vs never +16%）但**PartC 质量子集否决**：winrate≥0.5 的 26 个「真鸡贼」机器钱包首入仅 2/56 命中且均值 +1.8% vs 全样本 +62.6%——好 bots 的首入不预测上行。**裁决**：PartB 梯度=活跃度混淆（机器首入近=票在活跃波=act/chg 已有信号）；选择性机制被 PartC 直接打穿。不立法，与 bluechip/大买家同族归档（见 whale-hold-signal-arc memory）。工具 tmp-machine-arrival-scan.cjs。

## T228e 毕业后浪费研究（2026-11-24 用户「它们出内盘比例很高，但是我们只得到一倍半的收益，太浪费了」）

**量化**（金狗 31 票：20 张毕业=65%；bt-v232 部署 2.60B 回收 6.48B=2.49x 总倍数/1.49x 净利）：GMGN 1m K 线×wss ticks（USD 同域）——毕业→PCS 上市空窗**中位 4.2h**、**上市价/毕业价中位 x0.21（上市即 −79%）**、上市后 24h 峰值中位 +10%（>+50% 仅 2/19：AGI +136.5%/0xac50 +152.7%，但两票上市后峰值仍只有毕业价的 43%/13%）。**裁决：毕业全清=峰值捕获点非浪费点**——内盘薄池末段价格虚高，PCS 重定价平均 −79%，最好票都追不回毕业价；「hold 穿毕业」被数据否证。**「一倍半」的真正瓶颈在买入侧召回**：31 票只买进 13 票（18 张被门链挡），收益随部署规模线性受限——买入召回课题独立另开。工具 tmp-post-grad-{study,gap}.cjs；⚠gap 首轮跨域垃圾值教训=flap quote 盘 tick 价与 GMGN USD 不同域，比值必须 price_usd 同域。

## T228f mcap-arc 合理性审视（2026-11-24 用户「mcap-arc 是个未被证明很有效的策略，请帮忙详细的审视一下其合理性，看看能否补丁或者删除」）

**机制**：`mcapPeakBnb > 20.1 AND secSinceMcapPeak >= mcapRiseHalfSec` 全清（T107，2026-10-29 用户设计：X=首交易→最高市值耗时，峰值市值 >15K USD 后距峰 ≥X/2 未破新高→全清；2026-11-09 持仓期化）。**审视发现（金狗集合 bt-v232 归因，FA 真重放+setBuyState 锚）**：P10 族 9 笔卖出**全部 arc 腿触发且全部 X=0**（mcapRiseHalfSec=0s——入场即峰退化形状）。根因=我们的买点是强势突破点，持仓期峰就在入场时刻——arc 的「半衰期等待」永不启动，腿退化成**「持仓市值过 20.1 → 秒全清」的市值天花板**。T107 持仓期化时的假设「ladder 入场市值普遍 <8 BNB 该形状罕见」被金狗数据打穿（9 笔 mcapPeak 4279~5683 BNB，全是已 pump 后入场）。

**实证**：9 笔全清中 7 笔卖后 30min 峰值 +77%~+619%（60s 均价 ≈0=卖点不在跌势里，纯天花板触发）；2 笔合理（牛屁 60s 均价 −21.9%/登天猫 −30.3%）。**补丁选项**：a) **X 下限补丁**（条件加 `mcapRiseHalfSec >= 60`——入场即峰不武装，由 P11 回撤族/毕业卖接管；对金狗集合等价删除，对早期入场慢热票保留真弧线保护）b) 删除（P11 dd≤-25/35/45 分层已是下跌确认语义兜底）c) 全清改 2 卡。翻 T107 G 案裁定（「忠实用户口径」）须用户点头。工具 tmp-mcap-arc-review.cjs（⚠trades.executed_at=墙钟坑再犯，BUY 信号 created_at 才是虚拟时间）。

**T228g 对拍补录（bt-v234 v11 vs bt-v232 v9，金狗 31 票）**：104.0288（+4.03%，36 笔）vs 103.8347（42 笔）**净增 +0.195**；逐票零买侧变化（T229 OR 臂本集合无命中）——全部=卖腿改动。胜 5 亏 2：**AGI +0.651→+0.765（+0.114，趋势化 P7 延迟吃到续涨）**、LAB +0.452→+0.539（+0.087）、쿠우타 +0.024/牛屁 +0.025/登天猫 +0.028；**MOYNOK +0.403→+0.337（−0.066，旧 arc 天花板退出恰卖进 +22% 动量=补丁代价——X=0 真实弧线里也有好出口）**、中文房间 −0.018。개구리씨 +0.8029 不变（famous 状态臂→毕业全清链路不受影响）；其余 6 票零扰动。交易数 42→36=延迟后部分止盈被取消/合并。**两腿混合增量，单腿分离待 win1012 双窗单变量臂**。

**T228h 对拍补录（bt-v235 v12 vs bt-v234 v11，金狗 31 票）**：104.5669（+4.57%，44 笔）vs 104.0288——**账 +0.538 但真实可归因 ≈+0.032**：MOYNOK +0.115（arc chg 门兑现：v11 天花板退出点在 +22% 涨势，v12 按住后高位清）−登天猫 0.083（arc 条件翻转后 P10/P7 分批落进跌势重排）；**ARB +0.511=Jev 门链随机性**（v11 P3 买 exec=false 被门链拒/v12 同票同腿 exec=true 过——买腿两包逐字相同，BP/cheat 门 LLM 判定非确定）——**signalGateReal 回测逐票结果含 Jev 随机成分，跨臂对拍大额单票差异须先核 gate 路径再归因**。其余 10 票零扰动。

## T228i stallClose 50→55s + 保护性铁律（2026-11-24 用户裁定）

**改动**：包 v13 `stallMs` 50000→55000（断流清仓延迟 5s——金狗 5 笔 stall 卖点复流面：卖后 30min 峰值中位 +172%）。**★用户铁律（原话「去掉是万万不能的，只能基于某一些条件调整，它在很多场景是救命用的」）**：**stallClose 永久保留，只允许基于条件的参数调整（如本裁定的窗长延长/T170 两档域），任何提案不得删除/禁用 stallClose**——断流票唯一逃生门，删除=断流死仓无限挂起。后续任何卖出侧改动评审都须过此红线。

**T228i 对拍补录（bt-v236 v13 vs bt-v235 v12，金狗 31 票）**：104.1926（+4.19%）vs 104.5669 账 −0.374，**真实可归因 +0.133**：**铁匠 +0.143→+0.276（+0.133）——v12 在 01:10:29 断流 50s 被 stall 全清，v13 的 50~55s 窗内恢复成交重置水位，多拿 3 分钟 01:13:28 P7/01:14:20+ P10 高位分笔卖**；**ARB −0.511=Jev 门链再翻转**（v11 拒→v12 过→v13 拒，同买腿三轮两翻——signalGateReal 金狗对拍噪声地板 ≈±0.5B，跨臂大额单票差异一律先核 gate 路径）。其余 11 票零扰动。**裁定：stall 55s 保留生效**（真实正增量+铁律保护）。

## T230/FP45 FP27 换手豁免腿（2026-11-24；案源=GWC 0xb712…7777 续——T229 早回场 OR 让 07:53:16.2 触发成功〔bt-v233 实跑验证〕，但 FP27 holder_quiet_unload 以「60s top5 卖 0.2282 ∈[0.1,0.3) ∧ ath 43.5<80」拒：链上取证卖家=8s 前波买家自己、各卖 23~32% 留仓 68~77%、07:53:21 有机接盘 0.0986B——止盈换手非离场；被拦点后拉到 4.03e-5（锚点 10 倍）。用户裁定「这个门应该是拦截 top 持有者砸盘，但是这个 case，其实就是换个手。看看如何豁免吧」→「好，就先这样，先落这个策略。先不做扩大测试，最后再说」）

**形状**：FP27 臂加换手豁免——`bigHolderSellerMinBuyRatio60 ≥ 1`（新快照键=top5 每个 60s 窗卖出大户〔>0.005 尘线〕的 **窗内买入/卖出比最小值**；0=存在纯卖方=老庄离场照拦；null=证据缺席不豁免保持拦〔FP33/36/39/40/42/43 惯例〕）。语义=「每个卖出大户都是窗内净买入者=先买后卖留仓，换手/止盈非砸盘离场」——「离场 vs 换手」的判别在钱包层（老庄只出不进 vs 卖者即买者），正是 T194 立门时缺失的形状腿。

**扫描面证据（248 行/170 唯一命中点全量重放，182 tmp-fp27-turnover-scan.cjs）**：豁免面（minPerW≥1）63 点 fwd30m 中位 **14.9%**/21 张 >30%/8 张 >100%（GWC 901/0xfc23 821/0xea78 545/0x19c1 242/0x2335 242 全在面内）vs 保持拦面 107 点中位 7.3%；单调梯度 7.3→14.9→19.1→22.2（对应阈值 ≥1/≥1.5/≥2）。败票对照 0xefc1bddd（−11.1%）top5 内纯卖方（卖 0.172 买 0）→ 腿正确不豁免；纯抽血族（ratio<0.5，44 点中位 0.0%）全在保持拦面=原立法面完好。

**风险面知情**：w1019 立法窗 bt-v159 拦截面有 4 行会被豁免打开（0x583a37e3 minPerW 1.96/0x55cbd6fa 1.66/0xe5ca4c18 1.79/0x849b5273 2.19——minPerW≥2.5 可全保但属数据拟合线，用户裁定「先不做扩大测试」）——端到端对拍（bt-v159 克隆 win1019，基线 91 票 +2.3985 已知）留待用户排期。

**实现**：版本 FP44→FP45；buy-point-snapshot 卖压族新键（尘线常量 `BP_TURNOVER_SELL_DUST_BNB=0.005`）；factor-pre-buy-check armHolderQuietUnload 豁免腿+gates 门行文案注；单测 factor_prebuy 328/0（Y9 六断言：GWC 案值豁免/纯卖方照拦/1.0 恰线/0.999 拦/null 不豁免/全链）、buy_point_lib T230 四断言（换手 min=3/纯卖方 0/尘卖 null/零买入 0）、buy_point_check_service 43 断言（版本钉 FP45）。

**余留**：①bt-v159 端到端对拍（上述）；②第二拒点 23:54:35.2（卖者买于 87s 前=窗外，minPerW=0 不豁免+act_low 双拦）不在本豁免域——若将来要救需 act 族+窗宽同改，另案；③生产灰度随 factorCheck.enabled 现行态（代码无灰度键，FP39/42/43 先例）。

## T228j 机器钱包流轴探针（2026-11-24 用户曲线上观察「机器钱包很活跃」→ 法医+流轴）

**法医（쿠우타 0xc0e896）**：14 机器钱包/143 行（14.3%）——静默期小打小闹（0.07~0.15B 混杂）→ **02:50~03:12 拉升期净买入洪流**（02:51 单分钟 2.14B×17 笔、03:07 1.06B×14、03:08 1.32B×11），卖出全程零星，终态 12 钱包净多头 4.11e8 token——**选择性吸筹形状，不是 churn 对倒**（用户「鸡贼」假设在案源票上成立）。

**流轴探针（5 窗 58 卖点）**：presence 轴（首入）此前已否证（mean −0.4）→ **流轴（180s 净买额）明显更好**：PartA 净吸筹臂（hold 到净流翻负）hit 26 Δ mean **+14.4**/med −2.3/15 负（正尾 中文房间 +266.7/0x40ef +145.1/쿠우타 +88.8/AGI +53.0/MOYNOK +46.4；负尾 M4GA −67.6/神龙犬 −40.9/牛屁 −38.1）；PartB 净买额分桶单调：≤0→+50.1%、(0,0.05)→+46.9%、[0.05,0.2)→+68.4%、**≥0.2B→+104.5%**；买占比无判别。**高危活跃度混淆**（大额净买⇔爆发波⇔动量）——立法前须活跃度匹配对照（actTotalBnb180 分层 × 机器流正负）。工具 tmp-kuwota-machine-forensic.cjs、tmp-machine-flow-scan.cjs。

**T228j 补：活跃度匹配对照通过（2026-11-24）**：PartD——actTotalBnb180 ≥1B 层内 mNet>0 vs ≤0 = **+69.7% vs +52.6%（+17pp 分离，下尾 −34.2 vs −42.2 更浅）**——机器净流入在活跃度之上携带独立信息，系五条 raw 信号线中**首个通过混淆对照**。**立法前余留**：①第二窗交叉验证（金狗 29 卖点+win1012 独立窗，≥0.2B 桶复测）②臂形状收窄（阈值 ≥0.2 把命中面从 26 收到 9 好桶，负尾金狗票 牛屁 −38.1/神龙犬 −40.9 须被阈值剔出）③动量维未交叉控（chg30 与机器流可能重叠，立法形状建议含 chg 正动量合取）。候选臂形状：卖点 180s 机器净买 ≥0.2B ∧ chg30>0 → hold 到净流翻负/机器静默 180s。

## T228k machineHold 机器回调吸筹 hold 臂立法（2026-11-24 用户「好，立法吧」）

**裁定链**：用户曲线上观察「机器钱包很活跃」→ 法医 쿠우타（14 机器钱包选择性吸筹：02:51 单分钟 2.14B×17 净买洪流、终态 12 钱包净多头）→ 流轴探针（presence 轴否证后改 flow 轴）→ **活跃度匹配对照通过**（≥1B 层 mNet>0 vs ≤0 +38pp）→ **chg30 交叉控定形**（≥0.2B∧chg30≤0 桶 +158.5%/−19.0% vs 追高桶 +45.0%/−46.1%——机器在回调中接货=选择性吸筹，追高=散户化）→ 第二窗复验（win 样本复现+金狗样本弱正 n=3）。

**形状**：`factorSellFilter.machineHold`（缺省开 `{minNetBuyBnb:0.2, maxChg30Pct:0}`，enabled:false 单关）——命中=`machineNetBuy180 ≥ 0.2 ∧ chg30Pct ≤ 0` → HOLD；释放=两腿任一翻转（净流回落/动量转正）自动出臂，机器静默 180s 由流环窗自然衰减归零。**实现**：FA 机器名单（config/rosters/machine-wallets.json，GMGN dex_bot/arbitrager/sandwich_bot 标签 609 址静态快照，加载 fail-open 同 smart）+ 流环 `_machineFlowRing`（买正卖负符号流，**写点挂 _applyWalletAggregation 恰计一次段**——直推/ defer 两路径唯一汇合点，⚠教训：processTick 全量区+聚合段双写点=双计，首版 N1 断言 0.8 暴露后删 processTick 点）+ `machineNetBuy180`（180s 窗净额，0=无机器行有证据零值；尘行照收探针口径）+ FactorBuilder 透传；filter 臂挂序 pump>famous>smart>**machine**>recovery，留痕 rule='machine_hold'。单测 FA N 段 7 断言（133/0）+ filter U 段 13 断言（235/0）。对拍（金狗集合 A=默认/B=machineHold:false）随后补录。

**T228k 对拍补录（bt-v237 两臂，金狗 31 票）**：A（machineHold 开）104.1977 vs B（关）104.5531 账 −0.355，**归因=A 臂零命中（machine_hold 拦截行 0）**——「机器回调吸筹」形状卖点在 win 探针样本（n=8 +158.5% 桶）不在金狗集合卖点时序；**A/B 差异全系 Jev 噪声**（躺赢人生 B 臂买进 +0.359/A 臂未买进——买腿两臂相同、BP/cheat 门 LLM 判定三翻同族）。**裁定：臂保留生效**（fail-open 零成本，真实价值面=更广窗生产分布观察；金狗集合无该形状）。

## T231 黄金坑臂两改：队列线 0.2→0.19 + 龄上界撤除（2026-11-24；案源=0x4509…7777「下雨了」flap 票——T211 案源同票）

**裁定链**：用户问「famous_holder_cold_pit 能不能买入 0x4509…7777」→ 本地逐 tick FA 重放（生产同款名单加载+flap totalSupply 1e9）证 19 合取项全程无一刻全真，相邻三 tick 各差一项：15:02:21（双胞胎清仓卖 tick：age 905+锚非买+bbh 2）→ **15:02:26**（famous 0xffbd5a03/0xc2dee6ab 同步回场首买各 0.0494：age 910+bbh 2——其余全过，含 act 四窗 0.30 贴线、锚买 0.0494、famC 6.44、curVs 12.3）→ 15:02:30（累计 0.2222 双双入队 bbh 2→4：age 914+act15s 0.40 超 0.31）。engine 实证 ladder 腿同一时刻 15:02:21.2 P10/15:02:26.2 P1 开火、15:03:12.2 P2 成交——买点=回场本身，臂错过纯属形状失配。用户裁定两条：①「把 0.2 阈值改为 0.19（尽量不要用这种类整数额度作为阈值，因为有时候要付 GAS）」②「年龄没必要要求小于 900——很简单的道理，这个模式空窗期时间长一些根本没关系，可以大幅度拓宽下年龄阈值」。

**形状**：①FA `bigBuyerCohortMinBnb` 默认 0.2→0.19（参数可覆盖不变）——案源双胞胎回场三笔累计恰 0.1975，差 0.0025 被 0.2 类整数线卡在队列外 4 秒（bbh 2→4 推迟到 15:02:30；0.19 线 15:02:26 即入队）；同族先例 T226 famousBigBuyBnb 0.1→0.09（0xa38b 0.09836 案）。②黄金坑臂条件串 `tokenAgeSec <= 900` 整段撤除（下界 160 保留）——案源坑长 12 分 10 秒整段断流（14:48:16 最后一笔买→14:50:11 最后 sell→15:02:21 下一笔），famous 回场落在旧窗口关闭后 10 秒。剩余龄约束=买量带 [4,15B] 事实封顶（长命票买量自然出带）。

**实现**：FA 默认值+三处口径注释；point-type-router famous_holder_cold_pit condition 同撤（**PT19→PT20**，腿=何时触发/类型=触发后怎么走门——两处必须同改）；deploy-trading-strategy PACK_DEFINITION p16 腿 condition 同撤+description 补 T231；单测 golden_pit_factors（默认线 0.19 边界：0.19 入队/0.189 不入队/显式 0.2 覆盖仍生效）+ point_type_router（A2b2 age 910/A2b3 age 3600 命中正例）；docs/当前最优买卖策略.md 黄金坑章节同步（条件全文/龄门判据/大买家 bullet）。旧包条目 retail-good-path-v1 不随改（gatePolicy 已退役无引用实验）。

**验证**：本地重放 0x4509 逐 tick——改后 **15:02:26 时刻 19/19 全真 fire**（curVs 12.3/锚 0.0494/act 四窗 0.30/bbh 4〔0.19 线入队〕/famC 6.44/athVs 99.05 贴带上缘）；fire 后 pointType=famous_holder_cold_pit policy（FP cheatOnly+臂豁免/AF1 pass/CD g23NoSlowGrind/BP stuffingOnly）→ 门链路径完整；fire 价 5.04e-9 较毕业价 2.9e-8 潜在 ×5.7（卖出链行为待回测实证）。

**余留**：①端到端回测（金狗集合或 0x4509 单票 bt 克隆跑 v14）验证实际成交与卖出链；②0.19 线的广面影响（更老票 bbh 普遍 +N——stallClose bigHolderExempt 缺省关不受影响〔T219 已否证回退〕，开启时 bbh 口径同变需知情）；③买量带 [4,15B] 成为新的龄事实上限——若将来还要救更长命票需另案放宽；④bt-v159 类端到端对拍时 0x4509 臂 fire 点（15:02:26）与 ladder P1 fire 点（15:02:26.2）同秒竞发——p16 maxTriggers=1 且 ladder 已先买时 buyPhase first 语义下 p16 不重复买，实际行为以回测为准。

## T232 黄金坑臂冷窗 15s 线 0.31→0.4（2026-11-24；案源=0x4509…7777 T231 续——bt-v238 回测实证）

**裁定链**：T231 两改（队列线 0.19+龄上界撤除）落地后金狗集合 bt-v238 回测——0x4509 四条 BUY fire 全 executed=false，p16 零开火。case_ticks 同源逐时刻 probe：15:02:26.2（P1 fire）黄金坑条件**唯一差项=actTotalBnb15s 0.349 > 0.31（差 0.039）**——debounce fire 在 tick+200ms，15s 窗把 15:02:21 双胞胎离场卖 0.2506 与回场买 0.0988 同窗计入，「由冷转热第一笔买入」本身 0.0988 被 5 秒前离场卖污染。路由分类翻假→normal→FP 全臂→act_low 拦死（因子门在本克隆 enabled；bt-v179 时代 fail-open 曾放行 P2）。用户疑「触发臂优先级问题」——机制上首中即停成立（StrategyEngine.evaluate 返回最高优先级），但本案 p16 自身条件未真、优先级未轮到说话；且 pointType 设计即「ladder 触发点恰是黄金坑形状同走黄金坑通路」——修 act15s 线后 P1 fire 分类 famous_holder_cold_pit 即走轻门（FP cheatOnly 不评 act 族）。用户裁定「好吧，把 actTotalBnb15s 阈值放宽」。

**形状**：①actTotalBnb15s 0.31→**0.4**（与 act30s 同线——嵌套约束 15s≤30s 在 0.4/0.4 处成立；PT10 原裁定「15 秒窗大于 0.31 再砍好了」复议兑现——本案恰是「再砍」时刻，且超线的是离场卖不是买入量）②**差额上界两线**（用户裁定「act15s 比较大的时候 60s 跟 15s 的差额要控制一下」+「应该是还有个 90s」）：`actTotalBnb60Ex15 ≤ 0.15`（复用 T225 段值键）+ **新键 `actTotalBnb90Ex60 ≤ 0.1`**（t90−t60，FA 段值键同族）——15s 窗热可以、**火起前一分半都必须基本冷**，拦截「前 45s/60~90s 也热」的伪坑形状；MOYNOK 60Ex15=0.108/90Ex60=0 与 0x4509 两差额=0 零误伤。

**实现**：router condition（**PT20→PT21**）+ deploy PACK_DEFINITION p16 腿 condition + description；FA `_computeActivity`/`_buildFactorMap` 新键 90Ex60（FactorBuilder 透传同批补 60Ex15 漏登）；单测 point_type_router A2l 重锚（0.349 真值正例/0.4 恰线/0.41 负例）+A2l4~6 差额两线边界负例、activity_window_multi F 段（60Ex15/90Ex60 精确值+闭区间边界）、fa_factors 白名单补登 90Ex60+**T227d/T228 批次 5 键漏登清点**（sinceLastFamousAnyBuySec/famousSellPendingSec/smartCopyWalletCircPct/sinceLastSmartAnyBuySec/machineNetBuy180——历史漏登，T232 清点发现一并补）；docs 条件全文+冷窗/差额 bullet 同步；包 deploy v14→v15。

**验证（已兑现，bt-v239）**：0x4509 15:02:26.2 P1 fire 分类 famous_holder_cold_pit→轻门链通过→成交 0.2B→**+1.3179（+659%）**；集合 14 票 +4.9898（vs bt-v237 基线 +4.2489 = +0.7409；分解 +1.3179〔0x4509〕−0.4521〔MOYNOK 90Ex60 误伤〕−0.1249〔쿠우타 Jev 噪声〕）。

**余留**：①bt-v240 结果补录（买侧差额键验证）（0x4509 是否成交+归因腿+金狗集合整体 PnL 与 bt-v237 基线对照）②15s=30s 同线后两窗信息重叠——若将来再放宽须先拆 15s/30s 语义（另案）。

**T232 补 3：差额键换买侧口径（2026-11-24；案源=bt-v239 回测误伤 MOYNOK 0xc66b）**

**裁定链**：bt-v239（v15，act15s 0.4+差额 total 0.15/0.1）跑完：0x4509 ✅ 买入 +1.3179（fire 15:02:26.2 分类 famous_holder_cold_pit 轻门成交 0.2B，卖链 pump/famous/smart hold 拦 8 次后 P10 +90% 1 卡+毕业 +848% 3 卡，合计 +659%）；集合 +4.9898（+0.7409）。**但 MOYNOK 0xc66b 失票 −0.4521**：fire 17:27:16.2 带 90Ex60=0.1022 超 0.1 线 0.0022——法医=带内**三笔全为离场卖**（rel −71.2/−69.2/−67.2s 0.0955/0.0051/0.0015，上一波 P5 波的离场残留）+随后 50s 零 tick+fire 本身回场买 0.125。用户裁定「调整一下，不要误伤」+「超 0.1 线 阈值尽量不要用 0.1 这种类整数，往往导致误伤」+「是不是区分一下买卖行为？」→ 差额键换**买侧**：新键 `actTotalBnb60Ex15Buy`（t60Buy−t15Buy）/`actTotalBnb90Ex60Buy`（t90Buy−t60Buy），线 **0.15/0.12**——热度只计买入，离场卖=坑位回撤本身照放（首版 total 口径把「上一波卖压残留」误当热度）。

**实现**：FA `_activityFactors` 循环买侧并行累计（门结构镜像 total 侧 W15/W60/W90）+ `_buildFactorMap` 组装 + FactorBuilder 透传（三键）；router condition 换买侧键（**PT22→PT23**）+ deploy p16 腿 condition/description + docs；单测 activity_window_multi F 段混卖断言（60Ex15Buy=0.3/90Ex60Buy=0.1 精确值+闭区间边界）、point_type_router A2l4~7（0.15/0.12 边界、0.16/0.13 负例、MOYNOK 卖不拦回归）、fa_factors 白名单补登两键。total 侧 60Ex15/90Ex60 键留 FA 作观察键（T225 腿继续用 60Ex15）。包 deploy v15→v16。

**验证（已兑现，bt-v240）**：16 票 / 胜率 87.5% / **+5.5668**（vs bt-v237 基线 +4.2489 = **+1.3179**）——**MOYNOK 买回 +0.4521 ✅（带卖不拦兑现）、0x4509 保持 +1.3179 ✅、쿠우타 也买回 +0.1249（Jev 噪声归位）**；16 票=v238 原 15 票+0x4509 纯增量，**零误伤**。T231+T232 全链四改端到端收官：0.19 队列线/龄上界撤除/act15s 0.4/买侧差额 0.15-0.12。

## T233 stallClose 断流卖出腿化（2026-11-24 用户裁定「将断流卖出策略同样使用因子表达式进行表达，作为卖出臂的一部分……同样进入卖出臂的过滤检测」；案号说明：T232 已被黄金坑臂冷窗线占用——本条目正式号 **T233**，过程稿/早先提交中写 T232 处均指本条目）

**架构**：stallClose 从引擎独立机制（1s 扫描+直构造 strategy+绕过 filter）改造为**策略包普通卖腿**：`(idleSecSinceLastSubstantialTick >= 90 AND currentVsLaunchPct <= 10) OR (idleSecSinceLastSubstantialTick >= 55 AND (currentVsLaunchPct > 10 OR currentVsLaunchPct IS NULL))`，id='stallClose'/priority 0/cards all/bypassDebounce（保命形状，T228i 铁律）；FA 新键 idleSecSinceLastSubstantialTick（足额水位，factorParams.substantialTickBnb 缺省 0.01 自注入）；两引擎 1s 断流驱动（45s 预扫门+评估全部卖腿——回测顺带补「断流票其它卖腿永不评估」parity 缺口）；factorSellFilter stall 签名 → **recoveryHold 对 stall 腿放行**（三键价格冻结会永久拦的保命反证），famous/smart/machine 臂照常（时间键自然衰减 ≤180s）；signal metadata 同形状迁移（前端零改动）；T219 豁免退役（bt-v206 否证）、破发档不回迁（d345c 否证）。

**对拍（金狗 31 票，A=v17 stall 腿 vs B=v16 对照条目）**：A 105.5165 vs B 105.5010（B 两轮逐位同=零 Jev 翻转）**+0.0155**；**stall 行时点 6 行中 5 行 Δ=0s**，唯一差异 LAB +75s=famous_hold 拦 stall 腿（anyBuy 121→128→>180 自然衰减放行——「大户在场先不卖」兑现，75s 后照卖）。事故两件：①require 锚文本 .js 后缀漏插（isStallSellLeg ReferenceError）②预扫门用全量 lastTickAt 被尘埃喂饱致驱动饿死（BIBI +89s——改足额水位同旧判据修复）。单测 `_test_stall_sell_leg` 42 断言（真值表/水位/驱动/filter 反证/共存）；回归 94/235/133/41/44/52/24 全绿。

**P2 清理（对拍通过后，2026-11-24）**：删两引擎旧 stallClose 机制（定时器/`_emitStallCloseSell`/`_scanStallClose`/持仓字段）+删 `core/stall-close-almost-launch.js`（史注并入 stall-sell-leg.js）+删 `_test_stall_close.cjs`；StrategyLibraryService 删 validateStallCloseSection、stallClose 进 RETIRED_PACK_KEYS（400 引导）；**引擎 fail-fast**（`_resolveStrategyPack` 见 definition 携带 stallClose → throw「[T233] 已退役」——v16 及更早残留包静默失保命防线）；前端：strategy-library 删 stallClose 表单段（改卖腿签名检测列表徽章）+旧实验导入激活 stallClose → 注入标准断流卖腿（旧 stallMs 参数不复刻）+create/experiment_detail 包卡徽章同改；`_test_strategy_pack` B9-B12 换 RETIRED+stall 腿键校验、C8 引擎 fail-fast 断言（45 绿）；`_test_factor_sell_filter` T233a-e 追加（240 绿）；deploy 脚本 dry-run 过（16 买/19 卖）。experiment_signals.js metadata.stallClose 读取形状保留零改动。

**信号页/创建页二轮调整（用户点名）**：①blocked 行附 stallClose 上下文（`_persistFactorSellFilterSignal` 对 stall 签名腿写 metadata.stallClose——信号页「断流: Ns·档」对拦截行同样可见，单测 F8a-c 锁定普通腿零污染）②信号页 machine_hold 拦截明细分支（🤖 盒：machineNetBuy180/chg30 判据线；**rule 优先序**——machine 行同时携带 famous/smart 未命中证据键，按证据键分支会冒充 famous/smart 拦截，machine 分支必须前置；五层冒烟 45 绿+?v=411 bump）③断流上下文注释改 T233 语义（'breakdown' 档只存于 T170b 历史行，分支保留）④创建页复制链注释/回填退役注释同步。

## T234 famous_conviction_pit 新点位类型：famous/聪明钱高位重参与-深回撤低位坑-反弹确认（2026-11-24 用户提案「famous/聪明钱强认同健康盘深坑」；案源=躺赢人生 0x2ee9…7777）

**入口**：signals 页复盘 0x2ee9…7777（JG-16 T198b 案源同票）——用户形状描述「非常健康的散户票的深坑：famous 在不短的时间内入场了三个、点位都不算低（很高的叙事认同）、没有大的跟单，一部分用户离场砸出深坑；深坑时活跃度已经不够了，但重新起来的概率不低。建议立一个新的 pointType——首先要识别 famous/聪明钱的大幅度认同，然后基于此豁免低活跃度以及购买前检查关于点位的评判」。

**链上取证（核验用户形状）**：famous roster 10 钱包买过、首波三钱包 06:49:36/39/41 买在 curVs +64/85/82%（0.35/0.025/0.38B）；**首波三钱包 5~40 秒内翻手卖回坑里（famous 的卖就是坑的挖掘者）**，fire（06:50:23）时 famous 净持仓只剩 ~0.18B 碎仓；真·高位强认同买入（+228~593%）发生在 fire 之后；smart 名单 fire 前零参与。跟单：2s 口径 max=14（07:02 顶部追高段 a1426 被簇拥）vs **块口径同块 max=3**——用户「没有大的跟单」判断在块语义下成立。坑：ATH 2.14× → 坑底 curVs +28%（−40% 坑深），P1 首买信号两笔 fire（06:50:23/31），死因=T198b arbBot 臂+AF1 act_front_low（fpRetry pass 后接棒），锚后 6.9×（07:03 峰 4.33e-8）。

**四窗探针**（tmp-conviction-scan.cjs，182 跑，事件锚=JG-41 同款拉高→回撤→坑底+确认；四窗 w1003/1012/1019/1103）：
- 金狗 65 坑底事件中 **61 个在黄金坑价格域外**（curVs 中位 +101%）——形状主战场域外；域外池臂 A 分离强（A60≥1.0：n=752 ge2x 22.5% vs 基线 15.9%、end60mean 1.051，≥2x 提升四窗全正）但 stall 出血 46%、stallMed 0.74（JG-41 同款深 V）
- **用户裁定「不开当前VsLaunchPct 的更高购买阈，确认买在低位，即使亏损也是有限亏损」→ 域外高 curVs 形状刻意不做**（亏损无界），立法面=域内低位深坑
- 域内池：BASE n=2140 gold=4 ge2x 4.8% mean 0.995；臂 A（A40≥0.5∧nW≥3）n=333 gold=1(0x2ee9) ge2x 6.9% mean 1.040
- 臂 B（fire 时留仓额）不加分（A∧B 更差）→ 数据裁定「买过/重参与」口径（用户 Q1 双臂对照裁定=探针先行；JG-40「买过 58/61 负」否证面由坑底+反弹确认+低位域三锚兜底）
- 跟单门域内线扫全中性（形状定义非胜负手）；quiet-surge 口径池小且全负（域外深坑是活跃盘回撤形状非沉寂苏醒）→ 域内坑现有 P1/t0 腿本来就会触发，**纯 pointType 立法零新腿零包改动**

**立法**（用户逐项裁定：臂 A 线值「A40≥0.5且≥3钱包」〔「入场了三个」原话口径〕；跟单「保留同块≤8」〔「famous 跟单一般看同区块，以及未来 1-2 个区块的行为，尤其是同区块」——现行键取同块语义〕；命名「famous_conviction_pit」；出血「接受，先上对拍」；豁免面全套）：

新类型 condition：`tokenAgeSec >= 60 AND mcapFromPeakPct <= 62 AND (currentVsLaunchPct <= 28.5 OR earlyReturn < 15) AND currentVsLaunchPct <= 33.5 AND famousSmartHighBuyBnb >= 0.5 AND famousSmartHighBuyN >= 3 AND famousFollowBlockMaxWallets <= 8 AND (anchorTickIsBuy == 1 OR anchor15sMaxBuyBnb >= 0.03)`；policy=`{factorCheckArms:'cheatOnly', factorCheckArmExempt:['slow_pump_unload','arb_bot_holdings'], actFront:'pass', cheatCheck:'g23NoSlowGrind', buyPoint:'stuffingOnly'}`（arb_bot_holdings=案源死因臂，T198b 流通腿之外的兜底；**二修 g23NoE→g23NoSlowGrind**=A 主判排 slow_grind_pump+去 E 通道两件套——bt-v241 实证 famous 带量入场形状 slowGrindPump=3 唯一 strong 进 A 主判拒 grade=cheat，黄金坑 g23NoSlowGrind 案源 0xa04ee1 同款误伤；A 其余通道/L/M/N 照判）。类型序=阶梯第三位（黄金坑/独舞之后）——重叠形状由已验证的黄金坑先匹配。

**FA 三新键**（零 DB 零网络）：`famousSmartHighBuyBnb/N`=famous∪smart 名单钱包**买入时** curVs（地板锚）≥+40%、单笔 ≥0.02B 的累计额+独立钱包数（全生命周期单调「买过」口径；双段写点 T133 同款每 tick 恰计一次；地板缺失 fail-closed）；`famousFollowBlockMaxWallets`=famous 买后**同块**非 famous 买入钱包数全生命周期单调 max（锚定 bn、bn 推进闭合+16 容量界，与 T221 2s 键并行共存不动）。

**单测**：`_test_famous_conviction_pit.cjs` 21 断言（臂 A 口径/尘线/低点跳过/双段恰一次/地板 fail-closed 守卫；同块语义/+1 块不计/闭合保持；六轴负例全走 normal/assertPointTypesValid 真键集）；回归 point_type_router 43/golden_pit 14/famous_follow_slot 17/strategy_pack 45/strategy_library_validate_legs 46/cheat_gate_engine 180 全绿。

**对拍 1（bt-v241，PT24/g23NoE）**：+5.5165（16 票）vs bt-v240 +5.5668 = **−0.0503**；类型命中 3 信号（0x2ee9/0x28ea×2）全被 cheat 拒 grade=cheat——slowGrindPump=3 唯一 strong 进 A 主判（famous 带量形状假阳性）→ 差集选型错误，引出二修。**对拍 2（bt-v242，PT25/g23NoSlowGrind）**：**17 票 +5.9355** vs bt-v240 16 票 +5.5764 = **+0.3591**；逐票分解=0x2ee9 新增 +0.359（买 0.2B @4.894e-6 → 全清 @1.368e-5 **+179.6%**——P1 首买→类型命中→cheat g23NoSlowGrind 过→BP stuffingOnly 过→买入兑现）+LAB +0.016（=T233 v17 stall 腿已知混杂 +0.0155）+0xc0e8 −0.006（卖点噪声），其余 13 票逐位一致。**纯 T234 增量 ≈ +0.353、案源本尊兑现**。

**三修（PT26，2026-11-24 用户逐项裁定）**：①condition 加 `athVsLaunchPct <= 130`（用户裁定「限制代币历史上涨的最大幅度——上涨幅度很大的票流动性已彻底释放、生命周期走完，期望的是小热一把后砸出来的坑」；w1003 全窗 31 类型成交票 fire 时 ath 分布：≥141 死区 16 票 −0.334 vs 赢家聚集带 ≤125〔CZCOIN 122.04/躺赢人生 113.92/小赵 121.5〕，线 130=赢家留 8 点安全距）②FA 臂 A 剔除臭名昭著钱包（用户裁定「臭名昭著钱包就不算在 famous 命中数量中」——a83b 案：famous roster 同框大割；w1003 9 票含 notorious 高位买，剔除后 8 票 N<3 失去匹配免损 +0.165，赢家与我相关 N=5→3 仍过零受损）③notorious 名单点名 +0xa83b73f5…8811。**对拍 3（bt-v244，PT26 金狗）= +5.9355 与 PT25 逐位一致**（ath 上限/notorious 剔除对金狗零影响——0x2ee9 ath 113.92 ≤130、a83b 买入在 fire 后）。

**四修（PT27，2026-11-24 用户裁定「让这一个 pointType 豁免触发后后续的门控，然后回测观察，有一些门可能还是加回来好」）**：policy 全豁观察版=`{factorCheckArms:'skip', actFront:'pass', cheatCheck:'skip', buyPoint:'skip'}`（famous/聪明钱重参与=已验证好票背书→门链全豁；引擎拉黑短路在门链外层保留）。观察期形状，结束后按裁定加回或回滚。**我的预判（待数据验证）**：①BP 塞单门 stuffingOnly 零成本建议先加回（BP67 用户明裁机械防线，w1003 命中面无 stuffing 拒案例）②cheat g23NoSlowGrind 的等额簇 strong 12 票 92% 拦对——全豁代价=买 12 死票换 0x28ea 一个 10×，数据出来定。**对拍 4（bt-v246/247，PT27 全豁 skip）**：金狗 17 票 +5.9355（与 PT25/26 逐位一致——**0x28ea 被 ath 130 帽切出类型**：fire 时 ath=132.09，2.09 点贴线误伤，pt=normal 死 FP tail_dip_knife/fam_early_flip）；w1003 类型 17 票 +0.4291（vs PT26 半豁 +0.4721——全豁多买 4 票：BIGNANCE +0.047/武士咪 −0.006/XSI·kroea·B·ACC 恶化 −0.02~−0.03，**门整体在赚钱**）。
**对拍 5（bt-v248/249，PT28 全豁+ath≤140）**：ath 130→140（0x28ea 贴线案：130~140 区间空档〔128.36 下一位 141.37〕→抬线唯一新增=0x28ea 零新增死票）；**金狗 18 票 +6.0698 = +0.4934 vs 基线（0x28ea 买进 +67.1%、0x2ee9 +0.359 双兑现）**；w1003 类型 20 票 **+0.5586**（0x28ea +0.134/CZCOIN +0.149/0x2ee9 +0.359 三赢家，亏损面 B·ACC/JARVIS/加密英雄/XSI/kroea −0.024~−0.033 档）；全窗 235 票 +8.1207。**0x28ea 兑现 +67.1% 而非探针 10.9×——锚后 60min 内到过 10.9× 但卖腿在 +67% 清仓（卖侧拿住课题另案，本立法不扩）**。
**定稿（PT29，用户裁定「全豁+stuffingOnly」）**：policy=`{factorCheckArms:'skip', actFront:'pass', cheatCheck:'skip', buyPoint:'stuffingOnly'}`。逐门估价：①cheat 等额簇通道本样本该豁（拦 kroea 免损 +0.017 vs 拦 0x28ea 错失 +0.134 净 −0.117；假阳性已被 ath≤140+notorious 剔除两道收紧吸收）②FP dump 族噪声级（净 ≈−0.03）③BP 塞单门零成本加回（BP67 明裁机械防线；0x28ea 塞单锚 3<8 不拦）——生产/新窗若见等额簇死票成群再议 cheat 差集加回（g23NoEql）。**七修/八修（PT31/32，2026-11-24 用户裁定链）**：⑦condition 加 `tokenAgeSec <= 900` 龄上界（用户裁定「famous 认同明确、流动性潜力没有释放时低价入场，偏前期而不是后期」——w1003 20 票龄分布 ≤200s 13 票含全部大赢家〔0x28ea 66s/0x2ee9 72s/CZCOIN 115s/BIGNANCE 74s〕；900s 切 6 票净 +0.012，代价=小赵 +0.033〔**用户裁定小赵=作弊票，切掉没有问题**〕）⑧ath 上限换**地板口径键 athVsFloorPct** 线 200（用户裁定「athVsLaunchPct 应该跟 currentVsLaunchPct 保持一致，否则首买入价太高就会允许太高的买入点位——或者换个因子」→ 新键：分子=可靠价全时峰、分母=T139 地板〔与 currentVsLaunchPct 逐字同源〕；T213 首可靠价锚键不动〔golden pit 已锁〕。地板口径如实放大涨幅：20 票 10 票超 140 含 3 赢家〔CZCOIN 198.6/BIGNANCE 140.9/小赵 144.8〕→ 线 200 保全部赢家、只切加密英雄 235.4 亏票；与龄门合算 13 票 +0.606 预测）。**对拍 6（bt-v252 金狗 PT32）= 19 票 +6.2685**（双案源 0x28ea+0.134/0x2ee9+0.359 与 PT29 逐位一致=+0.4934；+0.199=神龙犬 0x3bebfa16 跨 run FP oversell_residual 评估噪声〔pt=normal 两版一致、与类型无关〕）。**对拍 7（bt-v253 w1003 PT32）= 全窗 237 票 +7.9615、类型成交 21 票 +0.3732**——类型面跨 run 波动（21 票含新增 永生 −0.063/梅姿 −0.054 等全豁成本票与 Jev/fire 集噪声，五版区间 0.37~0.56）；金狗对拍是稳定验收指标（+0.4934 双案源跨 PT25→32 恒定）。**九修（PT33，2026-11-24 用户裁定「保守一点吧」）**：athVsFloorPct 线 200→150（2.5 倍语义）。案源=永生 0x9f70 复查——fire（07:51:58）时峰值=flap 配置价 2.86 倍（+186.15%），186<200 未过线买入后亏 −0.063，用户「这个涨幅没有过线嘛？相对于配置价格也过了 2 倍了吧」质疑成立（图上 +254% 深谷=fire 后 07:52~08:53 砸到 −19% 破发，fire 时刻滚动地板未破配置价，早先探针 +254% 用全史最低价含 fire 后=参照错）。线 150：w1003 换算 9 票 +0.486 vs 200 线 21 票 +0.373（切 CZCOIN +0.149/与我相关 +0.010 两赢家=知情代价，亏票永生/梅姿/MEMEROOM/人生决策/JARVIS 等 −0.237 免损）；金狗双案源 137.6/114.8 均在 150 内不受影响。**用户裁定不再回测**——PT33 即定稿（对拍行 bt-v254/255 已启动留档不分析）。**收口余留**：①生产虚拟实验重启生效 ②等额簇死票成群监测（再议 g23NoEql）③0x28ea 卖侧拿住课题（+67% vs 10.9× 潜力）④21 票类型面的跨 run 波动根因（fire 集差异）留观察。

## T235 FP29 oversell_residual 沉寂豁免：洗筹离场距买点 ≥55s 不拦（2026-11-24 用户裁定「这个庄的洗筹码的手段，洗完了后沉寂要比较久，可以通过买入前的沉寂时间豁免」；案源=神龙犬 0x3beb…7777）

**入口**：bt-v244-jindog-v16-pt26 金狗回测 signals 页复盘——神龙犬 P1·首买被因子门拒，用户看盘定性「超卖是庄的洗筹码手段，洗完后盘面沉寂较久才再启动，可用买入前的沉寂时间豁免」。

**链上取证（tmp-3beb-oversell.cjs，本地单票）**：09:20:57 出生（creator 0xce030970 买 1.49B）→ 09:21:00 首波 0.29B 抛 → **194s 死寂** → 09:24:14 苏醒 tick：`0xdca522c9` 账本零买入、低于发行价（4.17e-9）卖 1.4481B（curve 外筹码 transfer 分仓指纹）→ **58s 沉寂** → 09:25:12 两笔买 0.492B（quietSurge 波）触发 P1 → FP29 拦（超卖 1.4481B(1 户)/锚窗钱包 8）→ **前向 +960%（+176.8s 峰 5.40e-8）、09:28:09 毕业**。假说与数据完全吻合：洗筹离场后沉寂、沉寂后苏醒才是启动。

**全量扫描（tmp-oversell-quiet-scan.cjs，182 跑）**：71 个 factorCheck 实验全部 FP29 命中行按 (token, fire 秒) 去重 → 198 个命中点；键=**超卖户最后一笔卖距锚秒数**（gapOversell）。切割（fwd 30min 峰/谷，锚价基准）：
- 保持拦面 <30s n=130：胜 47%、**大赢(≥50%)率仅 4.7%**、深跌(≤-20%) 14%——贴锚出货=接刀盘，FP29 核心猎区不动
- 30-55s 带：深跌集中区（该带放行性价比差）
- **≥55s 豁免面 47 行=21 票**：大赢 10 行（**3beb +960 / 7c3ad817 +688 / f82b045c +298**）+中赢 2（+59/+35）；深跌 5 行多为赢家回撤（唯一坏例 4d31428c flat→-25%）
- ≥60s 最干净（深跌 3）但案源 58.2s 恰好被挡；≥90s 深跌 0 但面缩到 33 行
- 对照：gapPrev（紧贴买点沉寂）不分离（大赢 3/45 vs 18/153）——判别力在「洗筹离场距买点的时间」不在「买点前的静默」；MOLLY 主案 d657ad14 gapOver=0s 保持拦 ✓

**立法（用户裁定线=55s）**：`oversellSecToAnchor`（buyDerived 新键：超卖户最后一笔卖 tick dt 距锚末 tick dt 秒数）`>= 55` → 不拦——洗筹离场与买点间隔足够久=洗筹阶段已结束、新一轮启动非接刀；**null（无超卖户/锚 dt 缺失/wallets 空）=证据缺席不豁免保持拦**〔FP33/36/39/42/43/45 惯例〕；55s 线与 stall 断流卖腿同族（非类整数线）。两腿组合分离不动（超卖 ≥0.5B ∧ 钱包 ≤12 仍是进门前提）。FP45→**FP46**。

**改动**：buy-point-snapshot.js oversell 族第四键 oversellSecToAnchor（ticks 单趟扫描超卖户最后卖 dt，无 O(n²)）；factor-pre-buy-check.js armOversellResidual 豁免臂+OVERSELL_QUIET_EXEMPT_SEC=55 导出+版本头 FP46+gates 门行 value 加「距锚 Xs」、line 加豁免说明。单测：_test_buy_point_lib V7/V7b/V7c（贴锚 0/案形状 58/无超卖 null）+_test_factor_prebuy_check AA8（55 恰线豁免/54 保持拦/null 保持拦/3beb 案值不拦+整门 pass）+AA7 及全文件 12 处版本钉 FP46、_test_buy_point_check_service FP3、_test_stall_restart 版本钉同步；回归 factor_prebuy_check 329/cheat_detection_lib 657/buy_point_lib 588/buy_point_check_service 43/retail_path_gate_policy 14/point_type_router 43/stall_restart 78/cheat_gate_engine 180 全绿。

**对拍（金狗集合 49 票宇宙，A=bt-v251 FP46 vs B=bt-v256 FP45 重跑——2026-11-24 对拍前并行会话将集合 31→49 票，B 基线 bt-v250 已删，故 A/B 同宇宙重跑）**：A +6.9536（23 票 21 胜 1 负）vs B +6.6991（21 票）= **+0.2545**；逐票分解=**神龙犬 3beb +0.1987 案源兑现**（P1 首买 0.2B → 毕业全清 ≈+99%；B 臂同点位被 FP29 拦）+バイナンスペイ 0xc283bf2b +0.0558（**Jev 噪声**：A 臂 AF1 判 high 过、B 臂判 low 拒——非 FP46 差异）+其余 21 票逐位一致零误伤（scan 预测坏例 4d31428c 不在 49 票宇宙内无坏例进场）。**纯 FP46 增量 = +0.1987，案源兑现零误伤**。

## T236 缓慢发育潜力币早期点位（pointType slow_develop_early）：前期没涨过+慢速+相对大额 三刀豁免 AF1 低活跃（2026-11-24 用户提案+裁定）

**入口**：用户复盘一姐 0xfc23…7777（flap，金狗集合 JG-44）signals 页——「前期平均交易额比较大，但是总活跃度则偏低……早期默默发育的好票，一开始没那么热但是看到的都相对看好」→ 提案「平均交易额（捆绑算一个）相对比较大，能不能豁免活跃度低」→ 用户追加第二刀「总交易数量也不会多」→ 理念「前期币没涨过，慢速的相对大额交易」→ 用户定名 pointType「缓慢发育潜力币早期点位」。

**案源**：一姐 0xfc23…7777——前期 75s 26 笔/tpm 20.8/买 2.46B/15 买家/等额簇 2 组 4 钱包/捆绑 avgTrade 0.189/athVs 39.9/curVs 13.2；锚后 +499% 毕业（峰 +528%）。gate 命运随包版本漂移：bt-v244(PT26) 死 BP 门、bt-v252(PT32) 死 cheat A_strong（coordinated_sell_back；top1 流通 51%/top2 73%/捆绑同路由 100%）、bt-v254(PT33) 死 AF1 act=low——该票骑在 act mid/low 边界，且带强庄签名。

**三窗扫描（tmp-avgtrade-activity-scan.cjs 182 流式 + tmp-avgtrade-summary2.cjs 本地；口径=捆绑并钱包〔同块+金额 2% 带+≥2 钱包并一个实体，D3.53 同参数〕；面=AF1 低活跃拒面）**：
- A 面（win1103+win1019 去重 141 票）avgTrade 分层=倒 U：<0.1 中位 0%、[0.1,0.15) 7%、**[0.15,0.2) 中位 6% 但 ≥50% 率 18%**（vs 邻档 5-11%）、[0.2,0.3) −1%、**≥0.3 七票全负**——「越大越好」延伸段否证（≥0.3=单庄对倒形状，0x8fea avg 0.445 典型）
- B 面（FP act 族拦 651 票）零分离=低活跃因子臂拦面纯死盘域，avgTrade 不救
- jindog（bt-v254）AF1 拒锚 7 个全 +450~890% 且 avgTrade 全落 [0.148,0.196]——金狗选择偏只算一致性佐证
- **三刀叠切（athVs<60 ∧ 笔数≤40 ∧ avg∈[0.13,0.2)）n=22：中位 41%/≥50% 36%/≥100% 4**（0xbd48 +614/一姐 +499/0x824c +487/0x042b +146/0xe637 +98/0x8cf3 +68/0x09f0 +58/0xf6bd +56；代价 ~14 票平庸/死盘）。线值取舍：0.15 下沿误杀 0x5731 +1016/0xbd48 +614（avg 0.116/0.136）；0.2 上沿切 0xf057 +419（avg 0.202）留待观察；athVs<40 更紧（n=9 中位 47%）但 n 薄
- win1103（bt-v145）随用户清理实验删除，0xf057/0x94ea 数据丢失

**立法（用户裁定三刀+命名）**：新 pointType `slow_develop_early`（label「缓慢发育潜力币早期点位」，PT34）——condition：`athVsLaunchPct < 60 AND sinceLaunchTrades <= 40 AND bundledAvgTradeBnb300 >= 0.13 AND bundledAvgTradeBnb300 < 0.2`；policy=`{actFront:'pass'}` 只豁 AF1（慢速低活跃是形状本征非风险信号），cheat/BP 照走（一姐类 A_strong 强庄签名仍拦=知情边界；cheat 侧豁免另议不随本类型）。排位=著名类型之后（famous 背书票保持更强豁免优先命中，单测 E6 锁定）。FA 两新键：`sinceLaunchTrades`（全史总笔数单调计数，_applyWalletAggregation 两路径汇合点每行恰计一次、序无关 defer 免疫）、`bundledAvgTradeBnb300`（300s 窗捆绑口径平均交易额：买环+读点按钱包去重保链序最早=defer 乱序免疫；0=有证据零值非 null；分子含复购、尘买 <0.001 不进簇检测算独立实体）+观察键 `bundledEffBuyers300`。**口径警告**：FA 键与扫描口径存在地板分母（athVsLaunchPct vs 窗内地板）与窗长（300s vs 全史）差异——线值以对拍校准，可能需 PT bump。

**单测**：_test_slow_develop_factors.cjs 17 断言（一姐精确值/2% 带宽合并/尘买不并簇/复购口径/defer 乱序 parity/窗口裁剪/卖行计数/空态零值/getFactorKeys 探针/源码口径）；_test_point_type_router.cjs E 段 7 断言（三刀边界真值表/null fail-closed/优先级）；回归 bundle_cluster 92/activity_window_multi 24/golden_pit 14/unknown_factor_reject 24/strategy_pack 45 全绿。

**对拍 1（bt-v256-jindog-pt34-slowdev 金狗 A/B，2026-11-24 跑毕）**：**24 票 +7.4861（胜率 91.7%，1 亏）vs bt-v254 基底 19 票 +6.2685（89.5%，1 亏）= 总差 +1.2176**。分解=**纯 T236 增量 +0.9411**（3 笔类型驱动新成交 3/3 全赢：ARB 0x824c **+0.5325**/テスラSI能飞 +0.2423/圆圆 +0.1663）+ 跨 run fire 集噪声 +0.2766（レニニ +0.2208/バイナンスペイ +0.0558——非类型成交，同前代对拍噪声族）。类型分类 14 信号：成交 5（含登天猫/BIBI 基底同购非增量）、**一姐类型分类锚（15:42:03）FP 全过、死 cheat A_strong（coordinated_sell_back+slow_grind_pump 双 strong——bt-v252 同款死法）**；日志中 holder_quiet_unload/tail_no_buyer 命中的是 pt=normal 的其它锚〔首报误记为类型锚死 FP，已更正〕、**0xbd48 死 cheat unhealthy**；面上其余 FP 命中=AGI act_near_dead+fam_holding、0xe9e8 holder_quiet_unload+fam_holding、ARB/0xefbd 死 cheat=cheat、其余 6 锚未成交（AGI 已购票后续锚/腿耗尽等）。**误伤面=零新增亏损票（两代同为 1 亏）**。**二修（PT35，2026-11-24 用户裁定「holder_quiet_unload 判它大户静默卸货、tail_no_buyer 肯定都是要豁免的，因为这是低速慢热票，其它不合理阻挡的因子门也请先豁免；cheat Jev 检测跟活跃度高的票一样，也是豁免」）**：policy 改全豁+塞单门 `{factorCheckArms:'skip', actFront:'pass', cheatCheck:'skip', buyPoint:'stuffingOnly'}`（T234 famous_conviction_pit 定稿同款）：FP 整门直通（慢速低活跃与 act 族/尾段/卸货臂结构性冲突，逐臂差集会漏——面上 act_near_dead/fam_holding/holder_quiet_unload 均已命中过类型票）；cheat 16 题跳过（一姐案 A_strong 双 strong 即本类型形状本征；引擎拉黑短路在门链外层保留）；BP 只评塞单门（BP 活跃度门对 low 形状必拦=放行链必须连坐，塞单门 BP67 明裁机械防线零成本兜底）。单测 router E1 policy 断言同步；50/50+17/17 全绿。**OOS 验证 1（单臂包 slow-dev-only-v1，w1003 全窗，2026-11-24 用户「全局影响面+只开这一个买入臂」）**：单臂作为独立触发腿**过度触发**——57.7% 进度即 3009 信号/2779 交易（开盘 15~46s、athVs<60 的早期票平均交易额天然落 [0.13,0.2) 带——三刀形状**没有低活跃上下文时太松**，扫描时带内浓度是条件在 AF1 拒面上的结果）。结论：**形状定位=标准腿触发点上的 policy 豁免层（现行 pointType 用法），不是独立买腿**；慢速上下文（act=low/笔数约束与活跃度门的联动）是判别力来源。单臂包留档不并入主包。**2026-11-24 用户裁定「这一个臂只能处于非激活状态，它产生的信号实在太多了」——slow-dev-only-v1 已标记非激活（包描述固化+零引用，bt-v258 stopped 留档），任何实验不得启用。**

**过度触发根因分析（2026-11-24，bt-v258 全窗 2163 BUY 信号/2036 token=5.3% 覆盖面，每 token 恰 1 次=非刷屏是面广）**：三刀形状在开盘早期是普遍形状非稀缺形状——age p50=32.2s（46.6% <30s）、athVs p50=14.9%（开盘未涨是常态）、累计笔数 p50=10 笔（开盘 2 分钟内 ≤40 恒真无约束力）、带内=「1 大户 0.3B+2 散户 0.1B→avg 0.167」早期盘常态；**且命中面 actTotalBnb(10s) p50=0.42/p90=1.09——流量根本不低，不是低活跃票**。根因=「慢速」只落在累计笔数上界（开盘期不构成约束），真正的低活跃判别（AF1 临近段流量判读）在单腿里缺席、抢速门只有下界无上界。扫描时带内浓度是**条件在 AF1 拒面（act=low 已筛）上的条件概率**，单腿把它当无条件概率。教训：形状的「慢速」必须用流量上界表达（tpm/窗口额上限），累计笔数上界在开盘期无效；pointType 形态（挂在标准腿触发点上）天然保留语境=14 信号，单腿形态丢语境=2163 信号。**OOS 验证 2（bt-v259 w1003 标准包 A/B：PT35 代码 vs bt-v255 PT33 基线）：2026-11-24 用户叫停**（22.1% 进度 1234 信号——「信号数量太大了，不用继续回测了没必要」；实验行置 stopped 留档不删）。
**对拍 2（bt-v257 金狗 PT35，2026-11-24 跑毕）**：**29 票 +7.8737（93.1%，1 亏）vs v256 24 票 +7.4861 = +0.3876**。分解：**案源本尊兑现——一姐 +0.3937**（全豁后 FP skip→AF1 pass→cheat skip→BP stuffingOnly 一路通过，0.2B 买进 +197% 清仓）；新进 4 票（0xefbd +0.3143〔原死 cheat A_strong〕/0xbd48 +0.0376〔原死 cheat unhealthy〕/0xe9e8 +0.0456〔原死 FP 卸货臂〕/0x9378 +0.0003 平）；ARB +0.0255/BIBI +0.0135 改善（类型票提前锚买进吃满，ARB 首锚 +278.98%）；**全豁代价首证=AGI −0.4429**（+0.7651→+0.3222：04:00:27 被 act_near_dead 拦过的差锚被放进，多买 0.2B 在差位）。误伤面=仍 1 亏（牢猫同票）。**收口**：观察期继续——若后续窗口/生产里 act 族差锚成群，按 T234 PT27→29 路径把 act 族差集加回；线值新窗复核；0xf057/0x94ea 攒批补；ARB/一姐卖侧拿住课题同族。**收口余留**：①对拍 2 兑现后观察死票成群（若 FP/cheat 全豁放进来大量亏票，再议差集收紧——T234 PT27→29 同款路径）②线值在新窗口数据进来后复核 ③0xf057/0x94ea（win1103）随实验清理丢失，新窗攒批补 ④ARB +0.5325 vs 扫描 +487% 潜力=卖侧拿住课题（0x28ea 同族）。

**PT36 停用豁免层（2026-11-25 用户裁定「给 pointType 增加一个是否激活的参数，像这个还在迭代中的，激活为否，不生效」）**：OOS 裁定「这一个臂只能处于非激活状态」此前只落实了触发臂（包零引用），**pointType 豁免层仍在全局注册表生效**——分类层与腿无关，任何腿的触发点撞三刀即吃 PT35 全豁 policy。**bt-v258（w1104 24h 窗，v17 标准包）实证：692 个买入信号中 37 个（5.3%，与 OOS 覆盖面同数字）被分类 slow_develop_early 且全豁执行**（FP skip/AF1 pass/cheat skip/BP stuffingOnly；案=긴와 0x6862 P1·首买 06:07:40，快照 athVs 26.92/笔数 10/avg 0.1852）——OOS 只拦了「形状自己产生信号」，没拦「别的腿信号撞上形状就免检」。修复：每类型新增 `active` 布尔字段（assertPointTypesValid 必填校验、非布尔 throw），classifyPointType 跳过 active:false 类型（不命中/无 policy/无留痕，回落后续类型）；slow_develop_early 置 false，其余四类型（黄金坑/独舞/conviction_pit/normal）true。POINT_TYPE_VERSION PT35→PT36（pack 引用 v1 自动跟随，零包重部署）。单测 router E 段改断言（三刀全形状→normal 零豁免面）+B4/B5 缺字段/非布尔 throw+E6 全类型 active 形状锁；51/51 全绿。**重做三刀（「慢速」改流量上界表达）时翻 active:true+bump**。

## T237 Jev 死板计算题 → 纯代码因子化四题（2026-11-24 用户裁定「把一部分 Jev 门改为因子门……有一些地方 Jev 执行的也是死板的计算，使用因子反而更加稳定」+「A 档这几个全都搞吧」；评估报告见对话记录——判卷标准=「Jev 在该题里只做算术和数值比较、不做语义归纳→因子化候选」）

**裁定与落法**（四题+A 档全做；三个子决策）：
1. **FP47a `judgeMaliciousDump`**（BP69 entry_shape 恶意砸盘桶代码化）：四腿（卖额≥0.5 ∧ 块内跌幅≥10% ∧ 卖方≥4 剔路由 ∧ 承接比<0.5）∨ 单鲸版（≥1.0 ∧ 最大卖家≥30）∨ 相邻两块臂；贴锚臂（距锚<10s 承接窗未启→第四腿改「已见买入<砸卖额30%」BP82）；BP78 总成交额豁免（≥20 BNB 且非贴锚形状，mapper L313-333 逐字内联）——**dumpBlock 候选预筛线（0.3B/8%）宽于四腿，臂自带腿自验**。
2. **FP47b `judgeCrashNumeric`**（crash 数值判序代码化）：①反弹两件套放行（判序在前=打断家族唯一出口）→急跌进行时（chg5≤-10 ⓟ ∧ |chg5−chg10|≤5 ⓟ）→趋势打断三口（摆点轴三腿含上升腿≥60s∧≥20%形态前提/同深轴/打断余波域）→臂 B 判序四步制（买力在场≥3笔∧≥0.1B 放行/深段未收复坐实拒）→臂 A（反例区分腿近窗换手在场不落）。「无回调+无换手」形态复核（价格拱归纳）留 Jev 兜底。
3. **cheat 影子对拍（wash_pair + insider_supply_sell）**：`cheat-shadow-judge.js` 档位机械线（wash 占比轴 10/25/50 ⓟ+3/5 对碰撞反锚；insider 双口径 25/25+网络≥2 户+题⑤单钱包总量<15% 豁免+创建者剔除；③④节奏/等额升档刻意不译留 Jev）；insider 锚族 6 键走全管道；codeLevels 投影 FA 观察键——**门侧零消费**（A 主判/L 通道仍读 Jev 档位，转正等 365 票分离度报告后裁定）。
4. **holder_concentration FA 观察键 `bpHolderConcentration`**（BP69 筹码分层线机械翻译：≥10 三线>45/>55/>70 免佐证/6~9 过线+簇佐证≥50 ⓟ/≤5 豁免域+一人控盘 top1>90∧买过≥10 只1~2人拿货/价格豁免 ≤+10 含破发 strong 降观察）——chip gate 停用中零门消费，恢复时直接消费。

**架构原则**：兜底双层结构（BP68「E 通道保留兜底」同哲学）——FP 臂拦门链最前（省 AF1+cheat+BP 整次 Jev），**BP 题面不动、BUY_POINT_QUESTIONS_VERSION 不 bump**；FP 灰关/漏判时 Jev 照判全判据。反锚链完整复刻（G9/CD133 红线）；CD397 边界不碰。插位=cd405 后 burst_weak_wave 前（dump 族尾归位+存量臂 claim 零扰动）；不进 CHEAT_CLASS_ARM_CODES（armClass='cheat' pointType 场景让位）。依赖新键 win120MaxBuyBnb（additive）。

**前置修复**：T233 P2 清理（0c748efd）区域删除误删引擎四方法+live 层方法块（ctor 即崩）——整块恢复（commit 0c0dd640）。

**commit**：0c0dd640（恢复）/4c6a14f6（FP47a/b+单测 AK 段 32 断言）/e89c2c9f（BP runner 对照列）/e55cbedf（cheat 影子 13 文件）/30e6a415（holder 因子）。

**验证**：_test_factor_prebuy_check 360 绿 / holder_concentration_factor 24 / cheat_shadow_judge 22 / cheat_detection_lib 660（含锚数锁 88） / cheat_grade 142（黄金集 42 票零变化）/ cheat_gate_engine 180 / cheat_detection_service 200 / buy_point_lib 588 / retail_path 14 / strategy_pack 45 / stall_restart 78 / unknown_factor 24 全绿。fourmeme_fa_factors 键集断言=存量失败（基线提取坏，新 11 键已登记 ADDED_KEYS=202，债待修）。非影响域单测失败均经 stash 对比确认存量。

**余留**：①182 真调对拍——BP runner 代码臂对照列（误伤面=Jev 非拒桶但代码 hit 逐票复核）+cheat 365 票「Jev 档 × 代码档」分离度报告；②ⓟ 六组候选线（急跌深线/同深差/臂A卖线/wash 四线/insider 四线/holder 分界+簇佐证）对拍校准后用户裁定；③cheat 影子分离度达标→转正裁定（A 主判/L 通道切换）；④holders/entry 因子生产分布观察。

## T238 famous_departure_pit 新点位类型 + priority 18 专属腿：famous 低价参与后离场的坑（2026-11-25 用户裁定「增加这个新的 pointType」；案号说明：T237 已被 Jev 因子化四题占用——本条目正式号 **T238**，过程稿/commit 63b57b6c/单测/代码注释中写 T237 处均指本条目；案源=来财 0xc84a…7777，金狗台账 JG-39）

**起因（金狗「希望进 famous 坑臂」标签 5 票召回研究）**：用户给未买入票打标签分类，5 票标「希望进 famous 坑臂」（彪弟/超级汪汪队/ChillGuy/来财/小狗山，标签统一整理见 JG-39）。bt-v261（v17 包）全量回测归因=**现有 famous 两键结构性抓不住「famous 低价参与后离场的坑」形状**：

- `famousCopyWalletCircPct`（黄金坑类型用）=名单钱包**净持仓在场**——5 票 famous 钱包全是开盘快进快出（1~15s 买、几秒~几十秒卖光，净持仓≈0），键恒 0；
- `famousSmartHighBuyBnb/N`（conviction 类型用）=**高位重参与**（买时 curVs≥40%）——这些钱包全在开盘低价段买，键恒 0。

5 票 famous 全史参与额 1.35~3.2B 全部真实（名单交集取证：彪弟 6 F 钱包 1.971B/来财 3 F 钱包 1s 内 2.4B），用户观察正确，但「参与痕迹」在因子层面不存在。

**形状三锚**（condition 全文）：
```
tokenAgeSec >= 30 AND tokenAgeSec <= 900
AND athVsFloorPct <= 150 AND mcapFromPeakPct <= 62
AND (currentVsLaunchPct <= 28.5 OR earlyReturn < 15) AND currentVsLaunchPct <= 33.5
AND famousLifetimeBuyBnb >= 0.5        -- ★新 FA 键：famous 名单全史累计买入额（0 语义）
AND famousCopyWalletCircPct <= 1       -- 已离场（与上式联立=参与过但基本走光）
AND famousFollowBlockMaxWallets <= 8   -- 同块跟单宽松形状门
AND (anchorTickIsBuy == 1 OR anchor15sMaxBuyBnb >= 0.03)  -- 反弹确认（PT9）
```
刻意**不放 act 冷窗族**：开场 famous 大买大卖=形状本征，act 窗必高（来财 30s act30s=13.4），冷窗线必误伤；低活跃风险由 policy actFront:'pass' + 三锚兜底。

**policy**（用户裁定 T234 定稿同款）`{factorCheckArms:'skip', actFront:'pass', cheatCheck:'skip', buyPoint:'stuffingOnly'}`——famous 离场砸盘形状天然触发 FP dump 族与 cheat slowGrind 假阳性；引擎拉黑短路在门链外层保留；BP67 塞单门零成本兜底。

**专属触发腿 priority 18**（condition 与类型同款，p16/p17 自触发先例）：ladder 主流腿挂开盘簇门（来财首波 11 钱包+waves 3），30s 黄金窗口全腿零触发——无专属腿则类型空转。fpRetry=0（policy 全豁后 FP 恒过，重评无意义）；maxTriggers=1。

**端到端兑现（本地 case_ticks 真 FA 重放）**：来财 39~42s 窗口 p18 腿触发 6 次、分类 famous_departure_pit（famousLifetimeBuyBnb=2.424/curVs=26.6/athVsFloor=148.79 贴 150 线 1.2 点）→ 锚后 60s +103%/600s +1200%。**同专题 4 票刻意不召回**（彪弟/ChillGuy famous 未真离场〔a05ec35f 170s 进场持有/0x85b605b4 纯卖但 a83b 净 +0.302 在场〕、超汪汪队/小狗山 域外或超涨——T210「给一个好票模式一条通路，不求召回」同款定位）。

**FA 新键 famousLifetimeBuyBnb**：famous 名单全史累计买入额（不判价不判尘——尘已被 tick 层挡；单调累计不随卖出回退「参与过」口径）；双段写点（价格段 !deferWallet/wallet 段 smartBotEligible）每 tick 恰计一次（T133 同款）；0 语义（名单未启用/空/无命中=0 fail-open，与 famousCopyWalletCircPct 族同）。

**版本**：POINT_TYPE_VERSION PT36→PT37；包 trading-standard-v1 v17→v18（买 17 腿）。

**commit**：63b57b6c（FA 键+router 类型+单测 18 断言+deploy 脚本 p18 腿+FA 键集白名单存量补登 8 键〔athVsFloorPct/sinceLaunchTrades/bundledAvgTradeBnb300/bundledEffBuyers300/cheatSameBlockHoldCircPct/cheatEqualBandHoldCircPct/cheatBuyerWalletCount/bpHolderConcentration 历史漏登〕+T234 三键一并补登）。

**验证**：_test_famous_departure_pit 18/0；point_type_router 51/51；famous_conviction_pit 29；famous_follow_slot 17；copy_wallet_roster_factors 34；fourmeme_fa_factors 42（键集白名单修复后）；strategy_library_validate_legs 46；unknown_factor_reject 24；backtest_narrative_gate 12 全绿。scan-unknown-factor-conditions 零命中。包 deploy dry-run 校验通过，182 --commit 已部署（v17→v18）。

**对拍（bt-v262-jindog-v18-full144 vs bt-v261，2026-11-25，182 跑，77s 回放 136,854 ticks）**：**31 票 +10.2029 BNB（+164.56%）vs 28 票 +8.9073 = +1.2956**。逐票：来财 +1.2966 案源完整兑现（12:31:49.2=创建后 39.2s p18 腿 fire〔本地重放 39~42s 窗口精确一致〕→ pointType=famous_departure_pit → 0.2B 买入 → 5.7min 后卖 1.4966B=+648%）；SI 0xac50 −0.0013（ladder p1 触发票分类命中离场坑类型→全豁放行→90s 止损——**policy 全豁代价首证**，量级=Jev 噪声地板千分之一）；火星酱 +0.0003（debounce 相位噪声，pt=normal 非本类型）；**其余 28 票逐位零变化零误伤**。

**二修（PT38，2026-11-25 用户裁定「那就不要要求非要完全离场。其实如果价格降低到位了，没有离场有什么关系？famous 持有并不是坏事」）**：离场门 famousCopyWalletCircPct<=1 整段删除——famous 在场持有=背书（JG-43 补的否证面是「famous 在场作为活跃度豁免的宽口径」，本类型窄口径=参与痕迹+坑位域+反弹确认三锚，坑位域已挡追高）；id 改名 famous_participation_pit（departure 不再贴切，审计维度 bump PT14 先例）；famousLifetimeBuyBnb≥0.5 自身防「从未参与」票。**5 票扫描：二修后召回面不变（仍仅来财）**——彪弟挂锚买盘门（86s 域内时刻前 15s 无买=无反弹确认）、ChillGuy/小狗山挂 ath 150 线（190.65/519）、超汪汪队域外（curVs 最低 36.8）。5 票小集合「famous坑5票」（c87002db）已建（用户指令「前期测试，测试这个小的就行」）；包 v19 已 182 部署；对拍 bt-v263（5 票集合 × v19，2026-11-25）：1 票 +1.2966（来财，与 v18 逐位一致）——二修在 5 票上召回面零增量，其余 4 票锁位见下

**三修（PT39，2026-11-25 用户裁定「豁免 famous 特别多的（5 个或以上）」+「可能过拟合，如果之后发现问题再回退」——知情接受）**：新键 famousLifetimeBuyN（famous 全史参与钱包数，独立地址单调累计）≥5 时锚买盘门豁免——famous 众多=最强买盘确认（彪弟 6 F 钱包快进快出+86s 死寂点锚前 15s 无买被锚门挡死，但 famous 众背书下死寂点=拉盘方起点，锚后 600s +1195%）；豁免臂只开锚门（ath 150 线/域/龄照判）。本地重放彪弟 86~88s 窗口 p18 触发 4 次+类型命中。对拍 bt-v264（5 票集合 × v20，2026-11-25）：**2 票 +2.0783 vs v19 的 1 票 +1.2966 = 彪弟 +0.7817 完整兑现**（86.2s p18 fire→0.2B 买入→357~381s 分 3 笔卖出收 0.9817B=+391%；来财 +1.2966 逐位一致；其余 3 票零变化零误伤）

**四修（PT40，2026-11-25 用户裁定「都执行」）**：①ath 线 150→200——ChillGuy 190.65 解锁（用户判据「最高点并不算高；刚放出来暴涨到很高点位（过热/被操盘）才危险」；190 vs 小狗山 580/超汪汪队 357 分界；用户预告「涨太高就有死盘，之后还要加宽度控制」留档）②龄下界 30→20——小狗山 24s 点解锁（24s 全过只挂龄 30：famous 0.554B 达标+锚 15s 买 0.277B 在场，30s 等待纯误伤；24s 买入后 ath 580=+680%；15s 抢速门不碰）。⚠时区教训：用户报的时刻是**北京时间**（20:19:23=UTC 12:19:23=创建后 24s），首轮按 UTC 错查成 8h 断流死盘——先确认时区再归因。超汪汪队 39s（UTC 11:21:18）：ath 357+mcap 73.58 双锁「开盘暴涨」仍拦（与用户判据一致）。对拍 bt-v265（5 票 × v21，2026-11-25）：**4 票 +3.5154 胜率 100%**——ChillGuy 101.2s 买入 +0.9607/+480%、小狗山 24.2s 买入 +0.4439/+222%（龄 20 解锁）、来财 +1.3291（买入点由 39.2s 提前到 22.2s，龄 20 线同享更早点位，较 v20 多 +0.0325）、彪弟 +0.7817 逐位一致；超汪汪队 39s 仍拦（ath 357>200+mcap 73.58>62 双锁「开盘暴涨」，与用户判据一致）；零误伤

**金狗全量对拍（bt-v266 144 票 × v21，2026-11-25）**：**34 票 +12.4242 vs v17 基线 28 票 +8.9073 = +3.5169**——5 票专题 4 票 +3.5154（主体）+bibi 0x5e7a +0.0321（**金狗集合内唯一新召回**：p18@29s 买入，但卖腿 271s 早清仓只吃到 +16%，24h 扫描 f600=+3.839——卖侧拿住议题实锤）+躺赢人生 −0.064（**p18 提前 28s 截胡 conviction 案源买点**：v17 06:50:30.2 conviction 买入 vs v21 06:50:02.2 p18 买入，买贵）+MOYNOK +0.0347/SI −0.0013 微噪声。

**24h 全局扫描（10-20 全天 13,127 票，2026-11-25 用户指令「单独测试一下这个 pointType，看看全局能召回什么票」）**：famous 参与候选 252 票 → p18 命中 74 票。**fwd 分布：60s 中位 −6.2%/正票 23%、300s 中位 −13.3%/正票 18%、600s 中位 −17.4%/正票 16%——600s 均值 +10.9% 全靠 7 张右尾**（彪弟 +9.2/bibi +3.8/小狗山 +2.9/changpengzhao +2.1/Pepina +0.7/binance +0.6/SUMMER +0.5，含 2 案源）；扣 12% 税+滑点 EV≈负。**结论：全局无筛选 base rate 薄（1/6 正票），金狗 4/5 大赢=幸存者筛选放大——用户过拟合担忧实锤；金狗级宇宙内增量干净为正**。回测观察实验 bt-v267（24h 窗口 × v21 信号页）已启动。

**24h 回测观察实验（bt-v267，2026-11-25 用户指令「在这24小时上做一个回测，这样会产生这些票的信号页面」）**：宇宙 9,960 票（窗口通道），回放 ~7h（门链 Jev 真调为主要耗时；信号 1,443+ 条 BuyEval）：**112 张成交 | 胜率 24.1% | 净额 +0.3255（+1.45%）**——中位单票 −0.017、正票 27/112；p18 类型 executed 42 张、正票 6/42（14%）、最大赢家小狗山 +0.4439、亏损面 37 张碎亏带。**与 24h 扫描互证：p18 无筛选宇宙=负期望，金狗 4/5 大赢=幸存者筛选放大**（金狗集合 34 票胜率 88.2% +12.42 vs 全局 112 票 24.1% +0.33）。

**五修（PT42，2026-11-25 用户纠正「为什么没有限制 famous 的参与者数量？我应该是要求至少为 3 个」）**：PT37 初版设计遗漏——只放了金额线 0.5B（沿用 T234 BuyBnb 线），N 线仅 PT39 豁免臂（N≥5）无下界门槛，T234 conviction 的 N≥3 同款线未移植。famousLifetimeBuyN>=3 加为必要条件：24h 扫描 74 命中票 N 分布 46/24/3/1，N≥3 收窄到 4 票（彪弟 N=5 +9.23/binance N=3 +0.555/2 负）；代价=bibi N=1 右尾票（f600 +3.84）被砍+小狗山召回点 24s→31s（N=2→3，31s 锚 tick 买入仍召回）+changpengzhao/Pepina 等 N=1/2 右尾被砍——知情接受；5 票专题来财/彪弟/ChillGuy N 均≥3 不受影响。⚠并行会话冲突：T239（steady_trend_climb，PT41）先落——本修正式号 PT42，包 v22 已被 T239 占→本修 v23；FA 键集白名单补登 T239 新键 priceMa60SlopePct。对拍 bt-v268（5 票×v23）/bt-v269（金狗×v23）——（待补数）

**五修对拍（bt-v268 5 票×v23/bt-v269 金狗×v23，2026-11-25）**：v23=T238 五修+T239 叠加态——金狗 64 票 +18.8361（vs v21 34 票 +12.4242=+6.412，主体=T239 30 张新票）；T238 专题在叠加态下：来财/ChillGuy 不变、**彪弟/小狗山被 T239 p19 腿截胡**（78.2s/60.2s 买贵 −0.45）、bibi 被 N≥3 砍（预期）——T239 排位议题归该会话。

**六修（PT43，2026-11-25 用户裁定「N 为 2 的话，看看聪明钱的购买数量，如果超过 2，也可以豁免」）**：新键 smartLifetimeBuyN（smart 名单全史参与钱包数，同 famousLifetimeBuyN 口径）；N 必要条件改 `(famousLifetimeBuyN >= 3 OR (famousLifetimeBuyN == 2 AND smartLifetimeBuyN >= 3))`——小狗山案 24s 时 famous N=2 但 smart 3 钱包已参与（15s 0x1c2b/0x2993/0x8866）→ 解锁（⚠五修对拍时发现小狗山价格窗口仅 24s 附近：24s curVs=9 域内→35s 已 50.67 出域，N≥3 硬线=彻底砍小狗山，用户裁定 smart 豁免臂救回）；famous=1 不豁免（用户未裁定）。全局 24h 扫描（PT43 正确口径）：**命中 11 票**（PT40 74→PT42 6→PT43 11），大赢 3（彪弟 +9.2/小狗山 +2.9/binance +0.56），600s 正票 3/11=27%（vs PT40 16%）、中位 −18%——右尾分布不变但召回面收窄正票率提升；smart 豁免臂新增 5 票仅小狗山正（豁免臂净正靠单票）。bt-v270（5 票×v24）：**4 票 +3.2615 胜率 100%——5 票召回 4/5 全部恢复**。⚠扫描脚本坑：loadSmartMoneyWallets 漏加载两轮（sed 模式不匹配）导致 PT43 扫描假 6 票——回测引擎双名单加载正确为真相源。对拍 bt-v271（金狗×v24）——（待补数）

**七修（PT44，2026-11-25 用户裁定「可以」×2）**：龄上界 900→300（KOK 377s/코하쿠 802s 两负票被砍）+buyVolumeBnb≥3（PinkCare 2.42 死盘拒；案源最低小狗山 4.26）。全局 11→8 票。

**八修（PT45，2026-11-25 用户裁定「只控拉升斜率」+「就这么落」）**：新键 max5sRisePct（5s 窗历史最大涨幅单调 max）+famousEarlyBuySharePct（前 10s famous 买占比）——`(max5sRisePct<=50 OR famousEarlyBuySharePct>=30)`：陡升∧低 famous 占比=野拉盘拦。开源圣人 2s +74%/占比 23.69 拦、来财 2s +109% 更陡但占比 38.36 放（「谁在拉」是真分界——纯斜率线先误伤案源）；线 30 定值=23.69 与 38.36 空隙居中（初版 50 被真重放否决——10s 窗把 famous 拉完后的跟风买计入分母）。全局 8→3 票（拦 4 负+误伤 binance +56% 正票——其形状与负票同构救不回，净期望正）。

**九修（PT46，2026-11-25 用户裁定「破发豁免吧」）**：斜率门加 `OR launchMinVsFloorPct < 5`——binance 触发@40s 时历史最低 vs 地板=+4.22（键值正确，77s 才砸 −7.2% 真破发在触发点之后；⚠首轮误诊「BNB 域汇率抹平」已修正——键无失真）；<5 近破发线兜住 40s 点；代价=奶龙 0 漏放；币安之夜/开源圣人更晚深砸真破发后经本臂换点位重触发（fwd −18→−0.8/−37→−11.9 损失收窄）。**全局终态 7 票：3 正（彪弟 +923/小狗山 +293/binance +56）+4 负（鲸天魔道团 −28/奶龙 −17/开源圣人 −12/币安之夜 −0.8）**。包 v27 已部署。

**余留**：①金狗全量 × v27 对拍（bt-v271 v24 时代，需补 v27 终态确认）②「宽度」控制（用户预告）③卖侧拿住+p18×conviction 排位议题 ④Fora 做市/鲸天魔道团负票判据暂缓 ⑤「高热无间断」词序变体归一待裁

**三窗生产分布验证 + 十修趋势门（PT70，2026-11-27 用户指令「给这一个臂增加一下限制条件……至少买入点位，在临近购买点位的趋势，应该是上涨的，而不是下跌的，否则就会接刀太多」+「把所有的命中票放到一个 case 集合里头，然后通过价格趋势做一下分析，看看能不能过滤损失票」）**：三窗全命中 79 票入 case 集合「famous参与坑三窗命中」（46a11aef，wss_events 快照全 synced）——w1003 48h 55 票 −1.186B 胜率 9%｜w1019 48h 16 票 +1.997B 胜率 38%（T238 案源 4 票 ChillGuy/彪弟/小狗山/binance = +2.30B，其余 12 票 −0.30B）｜w1102 56h 8 票 −0.157B 胜率 13%——**非案源票 75 票 −1.65B 稳定亏损：w1019 正收益完全来自九修拟合的立法案源票，首个真实生产分布窗即暴露**。**因子过滤分析=否证三候选门**：w1003 面板扫描零误伤门（uniqueTraderCount≥12 切 29 负/recentBlockDropPct≥19.5 切 22/LongWin≤-5 切 22）在 w1019 全翻车——A 切 ChillGuy（trader=23）、B 切彪弟/小狗山、C 切 4 大正票（**LongWin 极负恰是 famous 快进快出砸坑的本征形状**）；类型判据 15 键唯一跨窗方向一致的 athVsFloor 收紧与 PT40 裁定矛盾（ChillGuy 190.7 正是四修抬线 200 专门解锁的）。**十修两臂（唯一跨三窗方向验证的慢变量组合，fire 落库真值扫描）**：①反弹下界 `max5sRisePct >= 39`——与八修 ≤50 陡升门合成 [39,50] 带（坑里必须有像样拉升=正票全部经历过 ≥40% 的 5s 暴拉段〔famous 拉盘痕迹〕，9 张「没被拉起来」的负票死票被切 +0.354B 零误伤；正票 p25=51.1 距 12pt；39=类整数线 40 偏移纪律）②趋势臂 `(priceMa60SlopePct IS NULL OR priceMa60SlopePct >= 0)`——60s 均线斜率非负=临近买点趋势上涨（T239 steady 同款键「线是否往上」；null=龄<60s 放行保住小狗山 24s 案源；切 15 负 +0.326B，误伤猫头鹰 w1003 +0.024 知情接受）。两臂合计切 20 负 +0.565B、误伤仅猫头鹰、边际 +0.541B；分窗 w1003 +0.22/w1019 +0.04/w1102 +0.04 全为正。类型判据（point-type-router POINT_TYPE_VERSION PT70）与 p18 腿判据同款同步；单测 F10 新增正向+反向断言（90/90）。引擎 A/B 对拍（bt-v332 vs bt-v329，w1003 全窗）进行中。

**十一修（PT71，2026-11-27 用户指令「把最近数秒的趋势一样也要改为向上，像 0x4754…7777 明显的下跌趋势票不能接」+「收益最大的几个票都是跌到底后反弹，而且快速拉盘不给低价时间，如果将趋势改为正，很多票会损失，就只能把价格要求放宽」）**：短趋势门 `chg3Pct >= 0` + 价格域放宽 curVs 上限 33.5→50。集合 A/B（v57 vs v56，bt-v334 vs bt-v332）：**Δ −1.48B**——5 张庄操纵赢家〔ChillGuy/彪弟/躺赢人生/VETO/超智时代〕整个生涯无 tick 同时满足「趋势翻正+价格域」而永不触发（用户预判「快速拉盘不给低价时间」实证）；避免接刀 18 负票 +0.66B；追高口径剩 36 票 5 正 31 负依然 −0.30B。回升幅度 chg3−chg5 正负无区分度（负票中位 3.1 反更高）；chg3≥−30 零误伤切 9 负 +0.361B 仅边缘佐证。

**十二修（PT72，2026-11-27 用户裁定「回退到 v332 版本的策略。然后整个这个 pointType 设置为不激活。原因很简单，这个臂的起源是那几个被操盘严重的票，但是其盘形并不常见，通用价值不太行，要召回它们损失票就会太多，先恢复到最好的策略版本吧但是设置为不激活，之后如果再有想法再试试」）**：判据回退十修版（PT70 终形，chg3 门与 curVs50 全部撤销；commit 119a0011 回退）；famous_participation_pit active:true→false（分类跳过+专属腿 P18 不组装，T236 slow_develop_early 同款机制；翻 true 时 bump POINT_TYPE_VERSION）。**类型经济性结论**：真实分布三窗（w1003/w1019/w1102 全命中 79 票）盈利全靠庄操纵运气票——案源 4 票 +2.30B 占全部正收益，非案源票 75 票 −1.65B；纪律化（十修切 21 票边际 +0.541B）后仍靠庄票，再纪律化（十一修追高门）类型不盈利。留档：case 集合「famous参与坑三窗命中」（46a11aef）79 票全 synced 可供后续想法快速验证；v55-baseline 包条目（5682eb89）留作对拍资产。

## T239 持续趋势新点位类型 steady_trend_climb（PT41）+ priority 19 专属腿：金狗「上涨趋势形成后一直拉盘/散户慢速拉升盘」两分类立法（2026-11-25 用户提案；commit 7b4b7bee；金狗台账 JG-47）

**起因（金狗集合标签分类 → 形状立法）**：用户给金狗集合未买入票打标签（102/103 张未买入票带标签，72 种表述），指示「对『上涨趋势形成后一直拉盘』『散户慢速拉升盘』这两个分类进行处理，形成一个单独的 pointType」。用户四点观察：①代币经过酝酿（磨底或不磨直接上），趋势形成后持续向上 ②涨速不能太快（太快=接盘期），只接受慢速磨/中等速度 ③持续上涨的票往往没有特别低的价格点位，且趋势形成需要一定价格高度，但也不接受过高——买入点价格范围可适当扩大 ④识别「趋势已形成」的方法=价格均值回归线（线往上，拒绝太陡峭也拒绝太平）。

**四项裁定（2026-11-25）**：①价格域最多接受上涨 80% 的点位（「低价是这个游戏能赢的根本之一，先看看召回」）②速度上限双管：斜率带+act30s 流量帽 ③policy 先全部豁免、再看如何收紧 ④前期暴拉断点先跑分布再定。

**182 校准（case_ticks 5s 网格，48 目标票=两标签∪、17 反例=快拉标签差集）**：草案 age≥120 与 curVs≤80 自相矛盾（30~80% 域窗多在前 120s）→ 龄下界降 60s。**cap 扫描**：80 档召回 14/48（29%）/反例渗透 1/17/窗口 +300s 中位 2.00x/30min≥2x 95%；120/150/200/300/500=召回 18/20/23/26/29、渗透 6/8/11/13/15（≥2x 率 95→91→92→86→82→66% 缓降）。**前期暴拉断点分布实证无分离度**（目标 v60 中位 184.9 vs 反例 184.8；峰60 217.6 vs 322.4 略有分离但重叠大——Donkey 开盘 +60%@4s/AMC +40%@5s 同是快发射后回落磨底）→ 断点刻意不加，**80 cap 本身即抗暴拉主闸**（驴来 v30=134/WISP/PONZI/BORU/SHEN/ANONAID 全被域本身杀掉）。已买入对照对齐：我画地为牢/Muu-chan/AGENTINE 从 80 档起命中、RESILIENT/胖五（垂直票）不命中。

**落地（2026-11-25，commit 7b4b7bee，包 v22 已 182 部署）**：
- FA 新键 `priceMa60SlopePct`=MA60 均线在 60s 地平线上的涨跌 %（用户方法「均值回归线」；原料 _relPriceTrend 2×65s 保留恰够 120s 前窗，outlier/尘/chainLate 不进；前窗空 null fail-closed；序列末 ts 基准断流冻结）；FactorBuilder 白名单透传
- 路由 PT41 新类型 steady_trend_climb（label「趋势成形-中低速持续拉盘-低位域入场-持续上涨币」；排位=famous 系之后/slow_develop_early 之前，active:true）：condition=`tokenAgeSec>=60 ∧ curVs∈[30,80] ∧ 斜率∈[5,60] ∧ actTotalBnb30s<=3.9`（类整数线纪律 4→3.9）；policy 全豁+stuffingOnly（FP skip/AF1 pass/cheat skip/BP stuffingOnly——慢速低活跃是形状本征 T236 同款论证；slow_grind_pump 即本类型形状本征 cheat 16 题跳过；引擎拉黑短路在门链外层保留；「先全部豁免，然后再看如何收紧」）
- 主包 p19 腿：类型条件+ladder 全腿基线（actTotalBnb>=0.1+age>=15），maxTriggers 1/fpRetry 0/cards 4/buyPhase first
- 单测：_test_price_ma_slope 10 断言（精确值/窗边界半开闭/null fail-closed/outlier 1000×带/尘/chainLate/冻结/探针收键）+point_type_router F 段 9 断言（60/60）

**对拍（bt-v268-jindog-v22-full144 vs bt-v266-jindog-v21-full144，2026-11-25，182 跑）**：**64 票 +19.2551 vs 34 票 +12.4242 = +6.8309 BNB（+55%）**。新增 30 票（几乎全 p19/steady_trend_climb；正 25/负 5）：股城 +0.998、MUCHAN +0.781、喵蛙 +0.766、我画地为牢 +0.735、秦思雨 +0.705、ARB +0.453、章鱼 +0.447、AID +0.405、梗 +0.320、Donkey +0.292、宝宝咪 +0.256、一姐 +0.250、BNB͏ +0.199、吉祥 +0.175、진로 두꺼비 +0.165、Muu-chan +0.139、돼지 H +0.122、CZ +0.050、火星酱 +0.047、Laura +0.043、天狗 +0.038、こうさぎ +0.037、AMC +0.023；新亏 5 票：花里奇萌宠乐园 −0.079、大芒果 −0.073、NURI −0.052、행복의 날개 −0.037、比格多栋 −0.003。**回退 4 票（p19 提前抢跑既有腿买点）**：memes −0.312（22s 提前）、彪弟 −0.254（8s 提前）、쿠우타 −0.120（47s 提前，A 正 +0.119 翻成 B 碎亏 −0.002）、STAND INU 0xac50 −0.059（9s 提前）——机制=趋势条件在 token 生命周期更早点即真，p19 先 fire 消耗 buyPhase，原腿（p1/p18）不再触发；3 张仍正（彪弟 0.528/memes 1.197），量级合计 −0.745 对 +6.83 净。AGI 0x898a：buy_2_3 旧腿 fire 点分类命中 steady_trend_climb → 全豁放行（类型与腿无关的全局分类=设计语义，旧腿 fire 点同走新通路）。

**余留**：①p19 抢跑排位议题——趋势腿与既有腿的触发竞争（buyPhase/排位/「已有持仓不抢」候选臂）待用户裁定 ②「收紧」路径：80 档真实回测已兑现，cap 放宽（120/150）与 policy 逐门加回（先 cheat 还是先 AF1）以对拍数据说话 ③卖出侧：新增票的右尾拿住（bibi/躺赢人生案同族议题，T238 余留②）④校准口径遗留：5s 网格+act10 基线 vs 回测 per-tick 的召回面差异（回测 30 票 > 校准 14 票——校准保守）⑤标签词序变体归一（T238 余留④）待裁

**24h 全局扫描（bt-v269-24h-1020-v22，v27 包=p19+T238 九修终态，2026-11-25 用户指令「找一个 24 小时窗口测试全局效果；命中过多即中断」）**：宇宙 13,127 票。**p19 命中 251 票（1.9%——未触 1000 中断线；对照 famous 坑臂同窗 74 票）**，251 信号全 action=buy（全豁 policy）。fwd 分布（T238 bt-v267 同款口径）：60s 中位 **+3.1%**/均值 +5.8%/正票 57%；300s 中位 −11.1%/正 40%；600s 中位 −19.3%/均值 +4.8%/正 33%——均值全靠右尾（≥50% 31 票/≥100% 11 票：股城 +743/bibi +503/彪弟 +453/AID 0x4f8c +356/秦思雨 +353/SI 0xfd7a +286/SIGIL +182/changpengzhao +126）。**实验口径总盈亏：bt-v269 +3.1793（117 正 148 负）vs bt-v267(v21) +0.3255 = Δ+2.85；p19 触发票 226 张合计 +2.5251**——全局中位为负但卖腿体系管成正合计（小亏快切+右尾放大，趋势跟随型轮廓）。⚠口径：v21→v27 夹带 T238 五修~九修（famous 坑全局召回 74→7 收窄），增量主体仍为 p19。结论=全局 base rate 仍薄（600s 正票 1/3），但带卖腿的实盘口径净为正——金狗 +6.83 与全局 +2.85 双口径兑现，cap 80 维持（用户裁定「尚未证明效果，先不放宽」）。
**24h 扫描数据健康校验（2026-11-25 用户问「10-20 08:00~10-21 08:00 数据正常吗/路由钱包解析尚未开启会影响吗」）**：①sender 解析窗口内实测完备——fourmeme NULL 0.00%（17548/17548 非零址）、flap 0.01%（229484/229513）；09-30T09 代际边界远在窗口之前，无影响（且 p19 触发四键=价格/金额键不依赖钱包身份，受影响面仅卖出侧名单臂——实测完备故同样真实）②三天 3h 桶无零桶无断流，昼夜曲线一致（峰值北京 20:00~01:00）③10-20 15:00-15:30 UTC（北京 23:00-23:30）create 922 只=真实发行潮（block_time 与 created_at 桶分布逐桶一致，非重启回填）——扫描日=三天发行最热日（13,127 vs 10,470/9,312），p19 命中部分来自该新币潮。
**二修对拍（act30s 3.9→1.9，PT47，2026-11-25 用户裁定「砍吧」；commit 76ec024a；包 v28 已 182 部署）**：①金狗集合 bt-v273(v28) vs bt-v272(v27)：**56 票 +18.5982 逐位零变化**（集合票 p19 触发点无 [2,3.9) 档命中——该档全在 24h 全局）②24h 全局 bt-v274(v28) vs bt-v269(v27)：**275→265 票，+3.1793→+3.6067 = +0.4273**——被切 10 票全为负票（币安公主 −0.093/长鹏 −0.080/cz4 −0.079/小黑 −0.065/Xitter −0.064/ACard −0.043/大表鸽 −0.039/bibi −0.033/gtafy −0.026/Nina −0.023）+知情代价 3 正票（진로 두꺼비 −0.165/放屁车 −0.070/코하쿠 −0.040——用户逐票翻信号页后裁）；部分档内票改在合规时刻重 fire（鹤一 −0.050→−0.001/alice −0.053→−0.018/KOK −0.081→−0.057 同票改善）；新入口小负（彪弟 0x8f8b −0.016/뽀로로 −0.037 时序噪声级）。负票 148→138。

**V2~V3.2 引擎 A/B 迭代链（2026-11-26，187 票趋势集合=「上涨趋势命中-w1003」421cc25a，对拍链 v35→V2→V3→V3.1→V3.2；用户逐票 review 裁定收刀）**：
- **V2（t239-v2 包，四刀）**：chg10≥0∧chg30≥0（趋势摊在时间上）+anchorTickIsBuy==1（锚买门）+贴峰≤5∨破发+龄≤1200。**大胜**：总账 99.94→100.69（+0.69%→+2.43% 链尾）、92 票/胜率 41.3%/ROI 4.8%（vs v35 171 票/33.9%/0.8%）。构成=被切 79 票净 −0.455（21 赢家 +1.967 误伤）+同票 92 张点位优化 +0.149。死因归因三误伤：贴峰门单杀金鲨号 +0.519/中国龙 +0.162 等 4 赢家（「回调后趋势」离峰 16~27% 是形状本征）；龄门切 Bata/김현식/YIHECOIN 等 6 张老票赢家 +0.475（重启/冷寂票）；chg 门切 Binny（反弹初期 chg30=−2.16）。被切票×标签矩阵：下跌趋势 10 票 −0.516/无上涨趋势 9 票 −0.566/虚假流量 6 票 −0.404——用户六类问题票命中。
- **用户逐票裁定（龄门 19 票信号页全面 review）**：Bata/김현식/YIHECOIN=「冷寂期过后交易才活跃」的重启票（放行）；改变人生=「一直冷」不能玩；CHARITY=最高涨幅可控；Hawking=塞单门拒（BPF3 唯一拒因，机制正确）；MEME=全小额 pvp 形状；MOYNOK=单 block 拉盘避开；우연/Radishchev/캐시덕=购入点下跌趋势（chg 刀已切）；**买入点位之前的交易额疑点→根因=FA prune（30min 无活动整删 state）冷寂重启票全史累计键归零重计——新键 lifetime* 修复**（见下）。
- **V3（t239-v3 包，六刀）**：贴峰 5→30（∨破发）+龄刀撤除+lifetimeBuyVolumeBnb≤12（∨破发）+famous 脉冲门（sinceLastFamousBigBuySec>60 ∨ IS NULL）+一直冷门（qs<120s ∧ act300<0.5 拒）+单块拉盘门（龄>1200 ∧ 死寂≥300s ∧ maxBlockBuyCircPct≥20 拒——用户裁定「只针对年龄大的票，防死寂票单 block 拉盘作弊」）。**102.34（+2.34%）/99 票/胜率 49.5%/ROI 12.9%/p19 腿 ROI 17.3% 胜率 53.3%**。被 V2 误切赢家全部回归（金鲨号/Bata/中国龙/김현식/YIHECOIN 等 17 票 +0.978）；famous 尾气三票（诚信猫/我的刀盾/BIGNANCE）被 famous 脉冲门切净。
- **V3.1（t239-v31 包，窄刀）**：+`(tradesRouterPct < 90 OR chg10Pct >= 3 OR chg30Pct >= 3)`（Deployer 案：router 91 无散户通道 ∧ 对敲假动量 chg 微正穿透 0 线；用户裁定「那就上你的窄刀吧」）。**102.43（+2.43%）/98 票/胜率 50.0%/ROI 13.4%**——唯一被切票=Deployer −0.085 零误伤。
- **V3.2（t239-v32 包，新钱包持仓刀；2026-11-26 用户终裁「策略整体可以收口，等下一轮再优化」）**：+`freshWalletHoldPct < 80`——新 FA 键（新钱包=无 GMGN 画像∨胜率 0；净持仓 token ÷ 流通代理；增量维护任意序收敛；画像集=gmgn_wallet_profiles 30d 快照引擎启动注入；未注入 null fail-closed）。起因=用户裁定「无 GMGN 画像/胜率为 0 全部视为新钱包」+作弊票研究（CI/오징어게임/贾维斯 top 钱包全部「买一笔卖一笔」成对快进快出=机器流量主导；新钱包持仓占比作弊票 63.5~100% vs 赢家 15~79%；40 张作弊标签票统计）——**GMGN 画像命中率/内容、成对率（锚前口径）、新钱包买入占比均验证无区分后此键落刀**。**102.54（+2.54%）/77 票/胜率 51.9%/ROI 17.6%**——切 21 票（亏家 12 张 −0.62：中国人能飞/오징어게임/왕/피코/Hiko/复利协议…；9 张「误伤」赢家 +0.53 经用户逐票 review 认可：Friedcat/俩杯咖啡/Fomuse/狗王查理/Spottr/BINNY 等=「虚假上涨作弊盘」标签票，卖出点位直线暴跌不实成立；**Fomuse 0xd802 深查：fire+150~180s 段 −24.0% 闪崩、全史最大回撤 47.9%；用户终裁（2026-11-26）「但总体上，它肯定是误伤」——闪崩存在但 +0.078 盈利真实，记为下轮优化候选（其 V3.2 未成交链=chg30=−4 负段 p19 不触发→ladder 腿顶上分类 normal→FP 拒 launch_fail_dead+act_low，非本刀直接切）**）。
- **全程特征否证记录（作弊票 fire 时刻识别边界）**：GMGN 画像命中率（作弊 2~8/10 vs 赢家 0~7/10 重叠）、画像内容（winrate/profit/tags 全重叠）、成对快进快出率（±120s 强区分但=前视；锚前口径机器还没卖无区分）、新钱包买入占比（赢家中国龙 71.6% ≈ 作弊 CI 73.4%）、GMGN 实时持仓（终态归黑洞无信息）——**结构性结论：作弊暴露全部在 fire 之后，fire 时刻及之前不可识别；唯一可行方向=持仓期撤离腿（留待后续）**。
- **配套修复（同轮）**：①**FA 跨 prune 全史累计三键** lifetimeBuyVolumeBnb/lifetimeSellVolumeBnb/lifetimeTradeVolumeBnb（캐시덕 0xe48e 案：prune 整删 state 后 buyVolumeBnb 归零重计，冷寂重启票全史口径系统性低估；模块级 Map prune 不清；旧键语义保持现有腿零变化）②**token-returns/trades 页 FIFO 同秒多笔卖单乱序误算**（Темир 案 −48% 假亏损：全清残量归零在循环内把兄弟半仓成本并入本对；修=循环内只记标记、全部行处理后吸收+排序 executed_at 决胜键）③**BPF3 塞单门拒不冒充 poor 桶名**（Hawking 案展示误导）④**信号页图表交易气泡 hover 展示 GMGN 钱包画像**（作弊盘 review 工具）。

## T240 做市节奏新点位类型 market_maker_rhythm_pit（PT48）+ priority 20 专属腿：金狗「做市/操控痕迹」分类立法（2026-11-25 用户提案「做市痕迹票：有庄在搞事，一般来讲会很强势」；commit dcddb0b6；金狗台账 JG-48）

**案号说明**：过程稿/commit/代码注释/单测中写 **T237** 处均指本条目（T237 已被 Jev 因子化四题占用，T238 先例同款处理）——正式号 **T240**。

**起因（金狗集合标签分类 → 形状立法）**：用户给金狗集合未买入票打标签（参照 bt-v261 v17 全 144 票跑：未买入 116 票已打标签 115 票），指示对「做市/操控痕迹」类票处理：①识别——用户观察「交易形成很强的节奏性，每一个 block 基本上都有交易，没有特别大的自然波动，经常是捆绑的同额度交易」，要求先读 ticks 再因子化；②入场——「往往没有非常低的价格，但一般来讲都会有次低价的黄金坑，敲定一个价格」；③形成 pointType。

**数据实证（182 case_ticks+graduation 事件，工具 scripts/tmp-mm-rhythm*.cjs）**：
- **识别三指标与对照干净分离**（做市核心 28 票 vs 对照 14 票，30min 窗中位）：**tps 2.47 vs 0.57**（对照最高一姐 1.23）/ **blkCov 81% vs 17%** / **gapLe1 95.1% vs 61.2%**——用户的节奏观察全部坐实。
- **24 张闪电毕业票**：flap 生命 9~72s（graduation 事件逐票核实——MINI CAO 17s +598%/币安生活 9s +955%/BABYSTAR 15s +597%/RESILIENT 137s +1044%），做市盘几秒内打满 bonding curve 直接毕业=「有庄所以强势」的机制层解释。
- **等额捆绑口径反证**：naive 全窗 4dp 等额重复率不分离（对照 0.0988/0.0494 常见档更高）；真正的形状=同钱包同额度阶梯连打（币安生活 9 钱包 ×0.1100 轮转 20+ 笔/秒、MINI CAO 0.4922×8、NURI 3 钱包 ×0.0528×7）——细分口径才分离，**识别条件不依赖捆绑键**（节奏三键已够）。
- **现状缺口实证**：bt-v261 这 32 票 28 张零信号（对照 14/14 全 fire）——不是被门挡，是现行腿 15s 抢速门+价格门结构性够不着（15s 时价格已 +200~500% 或已毕业）→ **光做 pointType 救不了，必须同时加腿**。
- **坑位数据（深砸=深度≥20% 且谷后回升≥50% 谷深，n=166）**：全生命谷位分布 −34%~+527% 中位 +148%；早期坑（开盘 10s 内）谷位 −34%~+120%；坑谷随时间抬高——做市票没有相对发行价的低价，坑=相对峰的次低价。早期窗（龄 3-60s fire 口径）节奏键命中：MM 28/32（4 张长寿票节奏被稀释属预期）、对照 2/14（Donkey/花里奇早期 rush=假阳性面，以对拍定夺）。

**立法（三件套）**：
1. **FA 新键**（识别）：`tradesPerSecSinceLaunch`=全史笔数÷秒龄（零新状态现成可算；null=龄 0 fail-closed）+ `blockGapLe1Pct64`=最近 64 tick 块间隔 ≤1 占比 %（新状态块间隔环，到达序 push 截尾 64、负间隔钳 0、环不足 2 间隔 null fail-closed；序列不可重建 act* 同款语义，FactorBuilder 白名单透传）——单测 `_test_mm_rhythm_factors.cjs` 6 组。
2. **新买腿 priority 20**（自触发=p18/p19 先例；signalGate `{maxTriggers:1, recheckCondition:null, fpRetry:0, bpPassLevels:['good','neutral']}`；cards:4）：
   ```
   tokenAgeSec >= 3 AND tokenAgeSec <= 60
   AND actTotalBnb >= 0.1
   AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct64 >= 85
   AND mcapFromPeakPct >= 30
   AND currentVsLaunchPct <= 120
   ```
   ★刻意不含全腿 15s 抢速门（本形状的结构性缺口所在）；3s 下界=节奏键有据起点；`mcapFromPeakPct>=30`=坑深（做市票坑深 20~40% 居多取 30 主档）；**curVs≤120=用户裁定「那就取 120% 试试」**（早期坑谷位 −34%~+120% 全覆盖）。
3. **pointType market_maker_rhythm_pit（PT48）**：label「做市节奏盘-每块有交易-机械阶梯拉盘-中途深砸次低价坑-闪电毕业暴拉币」；condition 与腿同款；policy 全豁+塞单门 `{factorCheckArms:'skip', actFront:'pass', cheatCheck:'skip', buyPoint:'stuffingOnly'}`（秒级生命 Jev 门物理赶不上——awaitMs 15s 级 vs 坑持续 1-3s；做市形状天然触发 wash/slow_grind 假阳性，一姐案 A_strong 同款；T234 定稿同款论证）；**active:false 迭代期**（T236 机制）——腿照 fire 但类型不豁免、信号走 normal 全门链=天然 A/B 对照。

**用户裁定三连（2026-11-25）**：①「那就取 120% 试试」→ curVs≤120 ②「live 链上确认现在没那么慢了，但是那种超快的拉盘票，可以不跟」→ 超快票（生命 <5s）live 物理接不住认漏、virtual 照抓 ③节奏线 1.5/85 按中位差距取，同意。

**余留**：①bt-v262-jindog-v29-mm-rhythm（v29 全 144 票，active:false）终态对拍——看 p20 腿 fire 面（MM 28 票命中数 vs 对照 2 票假阳性）+ normal 门链对 fire 的拦截路径（=翻 active:true 的证据）②翻 true 后的 A/B（v29 active:false vs v29 active:true）③长寿做市票（吉祥/NURI/BORU/猫——节奏被稀释识别不到，现行腿已可 fire，FP 拦截族另案）④假阳性 Donkey 类线值收紧备选（gapLe1 85→90/tps 1.5→2）⑤卖侧：毕业全清=flap 域收益上限，右尾拿住同族议题。
**口径补记（2026-11-25 用户裁定「不要展示 BNB 的变化，展示收益率吧」+数据行核查）**：收益率口径汇总——金狗 v21 投入 6.80B→ROI +182.71%；v22（+p19）投入 12.80B→+150.43%（p19 边际资本 6.00B 赚 +6.83=边际 +113.8%）；v27=v28 投入 11.20B→+166.06%（逐位一致）。24h 全局 v21 投入 22.4B→+1.45%；v27 投入 55.0B→+5.78%；v28 投入 53.0B→**+6.81%**（PT47 一刀 ROI +1.02pp、负票 148→138）。⚠数据事件：bt-v267（v21 24h）与 bt-v269（v27 24h）两实验行被删（含 trades/signals 级联，用户自行删除）——本条目此前捕获数字留存，v27 24h 投入按 275×0.2B 重建（v28 实测 265×0.2=53.0B 恰整数印证每票单笔 0.2B）；今后 24h 基线如再需要须重跑。

### T240 二修：价格域改 curVs≤200 主键 + earlyReturn≤30 辅助臂（PT49，2026-11-25 用户裁定）

**v1 对拍实证（bt-v262-jindog-v29-mm-rhythm，v29 包）**：p20 腿 fire **10 次全在非闪电票**（CZ/来财/苍蝇/릴테이/SI/牛/超级汪汪队/bibi/超级智能/DYOR），全被 FP 门拒（big_buy_defer 5/tail_flat 2 等）、PT:normal、零误伤零收益；**24 张闪电票零 fire**。

**归因链（逐层实证）**：①我给的「早期坑谷 −34%~+120%」表是首价锚口径，条件却写了 curVs（平台地板锚）——闪电票实际首价普遍高于地板常量（MINI CAO 首价 8.996e-9 vs 地板 5.546e-9=+62% 起步）；②回测所有腿统一走 200ms debounce 评估（per-tick 为性能裁决不启用）；③双重夹击下唯一通过 tick（MINI CAO 1.19e-8，curVs=114）落在评估网格空隙——重放实证通过窗=1 tick。

**用户裁定**：「使用 curVs，阈值可以调整，但是 earlyReturn 的定价太依赖首次购买的额度了，可以作为辅助」→ 主价键 curVs（阈值放开）、earlyReturn 辅助臂。

**组合扫描（182 全 144 票 FA 重放 × 30 档，可落地窗=≥3 连续 tick）**：curVs 120/150/200/250/300 × mcapFP 20/25/30 × ER辅助 0/30——**200/30 档召回 7 张闪电票（MINI CAO/BABYSTAR/memeless/SXSI/puter/BI/长鹏）且假阳性面 10 最小**（200/25 同召回但 FP 16）；250 再解锁 .AI（+906%）代价 +2 FP；earlyReturn≤30 辅助臂实测零边际（地板-首价背离票两尺同胀）——但按用户裁定保留纯救援兜底。召回上限 ~10/28：币安生活/BSI 类坑浅（深<30%）或坑晚于 +300%（毕业太快），=「超快拉盘票不跟」自然边界。

**落地**：腿+类型条件 `(currentVsLaunchPct <= 200 OR earlyReturn <= 30)`（PT48→PT49，commit dbfad70c）；对拍=bt-v263-jindog-v31-mm-rhythm2（v31 全 144 票，active:false）。
**三修对拍（athVsFloorPct<150，PT48，2026-11-25 用户裁定「先卡 athVsFloor 小于 150」；commit a72f95db；包 v30 已 182 部署）**：对拍设计=**基线包条目 t239-pt48-baseline**（v30 定义仅移除 p19 ath 门；对拍工作流「两包条目」）——⚠**口径教训：策略库同名条目原位版本化，A 臂克隆早于部署但运行时会解析最新版——bt-v272/273「PT47 金狗逐位零变化」实为 A=B 都跑 v28 的退化对拍（PT47 金狗真实效果未测；24h PT47 对拍 bt-v269 先于 v28 部署完成故有效）**。三修对拍（同含 T237 p20 腿）：金狗 A(无ath) 54 票 投入 10.80B→ROI 163.29% vs B(有ath) 53 票 10.60B→**165.90%**——仅切 CZ 0x8fef 一张（盈亏 −0.0502，其 ROI 25% 低于组合均值故总 ROI 反升）；24h A 244 票 48.80B→7.59% vs B 246 票 49.20B→7.47%（Δ −0.029≈零成本，+2 票=合规时刻重 fire 时序噪声）。⚠类型侧 ath 门为代码全局（PT48 路由对两臂同生效），A/B 测得=leg 侧边际；类型侧真实效果=v28→v30（콕 343%/0x1fe0c62e 282% 单极强化票类「多轮涨跌/超大拉盘后」点不再被全豁买入——v28 265 票→v30 246 票，该对含 T237 腿噪声）。语义兑现=用户定性范畴修正（「已经涨跌了好几轮了，肯定不是上涨趋势企稳」「非常纯粹的单极强化票，不属于要搞的范畴」），成本≈零。
**v30 窗口复测（10-20T00:00Z~10-21T00:00Z=北京 10-20 08:00~10-21 08:00，bt-v278，2026-11-25 用户指令「改了后还是要在 10-20 08:00~10-21 08:00 测试」）**：p19 信号 239→**216**（ath 门切 23 张，与分桶预测吻合）；p19 参与票 198：正 94/负 101/合计 +3.355、中位 −0.0000（v28 为 −0.0041）、胜率 47.5%（v28 43%）；fwd 三档全改善（60s 中位 +5.4%/正 64%〔v28 +3.1%/57%〕、300s −7.2%/44%、600s −16.3%/正 35%/均值 +7.0%〔v28 +4.8%〕）；act30s [2,3.9) 档=0（PT47 兑现）；卖出构成 stallClose 45% 仍为最大项（夜间发行潮短命票）。版本演进（同窗 ROI）：v21 112 票 22.4B→1.45% → v27 275 票 55.0B→5.78% → v28 265 票 53.0B→6.81% → **v30 246 票 49.20B→7.47%**——三刀各司其职：立腿 +4.3pp、砍流量档 +1.0pp、卡 ath 语义修正零成本（胜率/中位/fwd 全面提升）。

### T240 三修：market_maker_rhythm_pit 翻 active:true（PT50，2026-11-25 用户裁定「翻 active:true 直接对拍」）

**bt-v263（v31）识别层兑现实证**：p20 腿 fire **17 条**，其中 **6 张闪电做市票全部 fire 在深砸谷内**（MINI CAO 20:54:54=1.19e-8 谷底 curVs=114 ✓/BABYSTAR/puter/SXSI/BI/memeless）；全部 exec=failed 被 FP 门拦（act_tail_flat ×3 闪电票主力死因/big_buy_defer ×6/launch_squad_dominance ×3/fam_harvested_dump ×2）、PT:normal——**全豁 policy 的理由在 fire 面上逐条实证**。v263 比 v262 少买 3 票（喵蛙/BNB/CZ）归因=并行会话 T239 三修（p19 加 athVsFloorPct<150），与本腿无关。用户裁定翻 true：类型全豁生效，17 fire 全实买（假阳性面=11 张非 MM fire），对拍=bt-v264-jindog-v32-mm-rhythm3（v32 全 144 票）对照 bt-v263 逐票看增量。

**bt-v264 对拍兑现（2026-11-25，v32 active:true vs bt-v263 v31 active:false）**：**+3.8973 BNB（+21.5049 vs +17.6076），+14 票（53→67），胜率 88.1%**。p20 实买 15 executed/2 被 BP 塞单门挡（BIAGENCY/puter=bp_gate_assessment——全豁 policy 唯一保留的机械防线工作正常）。逐票：**闪电做市票 6 张 5 买 1 挡全正**（SXSI +0.8778/BABYSTAR +0.5656/MINI CAO +0.2836/memeless +0.2813/BI +0.1669；puter 塞单挡）；**假阳性面 11 张净 +1.7443**（DYOR +1.1213/牛 +0.5499/bibi +0.3541/超级智能 +0.2192/CZ +0.1124 正，SI −0.0392/超级汪汪队 −0.0968/苍蝇 −0.1053 负）——做市节奏形状顺带捞到非标签大鱼；**换点抢跑 3 票 −0.3939**（来财 1.3291→1.0402/릴테이 0.1342→0.0518/バイナンスペイ 0.0784→0.0558——p20 提前抢占既有腿更优点位，T239 余留①「排位/触发竞争」同族议题）。**余留**：①换点抢跑候选修法（「已有持仓不抢」臂/优先级后移）待用户裁定 ②假阳性收紧已无紧迫性（净正）③182 现役虚拟实验重启吃 v32 ④卖侧右尾拿住（新增票毕业/趋势卖出表现并入常规观察）。
**四修回滚（PT52，2026-11-25 用户裁定「回滚吧」；commit c3982025；包 v34=v30 定义已 182 部署）**：chg30≤30 暴起门+反磨顶门（PT49/PT51）引擎对拍否决——bt-v281(v33) 191 票 +0.2913 vs bt-v278(v30) 246 票 +3.6771 = **Δ −3.3859**。扫描预测 +0.70 失准机制：**门在腿条件上推迟触发点而非删除杀集**——快涨期 chg30 恒 >30 的票唯一达标时刻其它键已出窗被永久错过（SI +0.44/SIGIL +0.23/heyi.ai +0.22/AID +0.21/changpengzhao +0.17 等合计 +2.7 被切）+时序扰动（debounce/腿竞争/buyPhase）新买 35 张负票 ≈−1.2；case 目标虽打中（大小姐/老板发财/빵쏭 被切）但代价不可接受。**教训入档：门效果预测必须引擎级 A/B，fire 点扫描只可粗筛**——PT47/PT48 引擎 A/B 流程正确、PT49 扫描预测流程翻车；若重试暴起/磨顶形状过滤须走引擎 A/B（或改成「触发后校验」挂 FP 层=杀信号不推迟触发）。留档：快照包 t239-pt48-baseline/t239-v30-snapshot 与实验 bt-v281/282/283 数据行保留（用户处置）。

---

## T241 Jev 退役·门链因子代（架构案，2026-11-25 用户裁定「退役 Jev 的使用……Jev 的所有门，都改为因子门……活跃度检测改为信号触发层面的因子，活跃度高/中/burst 分别对应 3 个 point Type……Jev 的调用框架与 Prompt 等等都保留，防止以后再使用」；评估要求「这是一个比较大的改进，我自己也拿不准，请你尽兴评估，如果有不合适的地方，你完全可以反对我」）

**评估取证**（现行代码核对 + 三个已完成回测的只读查库：bt-v274〔10-20 全天 24h，包 v28〕/ bt-v278〔同窗，包 v29〕/ bt-v279〔金狗集合 144 票〕；每票 0.2 BNB）：

- **类型票已是主体**（24h 全局 v28）：900 信号 / 265 成交 / ROI +6.81%（+3.6067）。类型票 250 信号 → 223 成交（84%），盈亏占 95.5%；normal 623 信号 → 39 成交。四个全豁类型 policy = `cheatCheck:'skip'` + `buyPoint:'stuffingOnly'`，塞单门是纯代码——**这四类零 Jev 调用**。
- **normal 通路漏斗**（623 信号）：FP 因子门拒 528（85%；act_low 186 / crash_numeric 52 / malicious_dump 33 / big_buy_defer 29 / holder_scatter 29 / act_ultra 26 / cd400 24 …）→ AF1（Jev）95 = reject_low 45 / high_skip 26 / mid_full 17 / burst_exempt 7 → cheat（Jev，仅 mid）17 = cheat 5 + unhealthy 1 + healthy 11；BP（Jev，high + mid + burst）50 = neutral 39（全成交）+ poor 5（famous_monopoly 4 / crash 1）。**因子门是主力，Jev 是补刀**：每天约 165 次 Jev 调用，放行 39 笔，拦 56 个信号。
- **经 Jev 门的盈亏占比**：24h v28 39 票 ROI **+2.29%**（+0.178）占总盈亏 4.9%；24h v29 38 票 **+0.07%**（+0.005）占 0.1%；金狗集合 17 票 +79.3%（+2.70）占 15.3%。细分 v28 / v29：mid_full 10 票 +12.3% / 7 票 +5.5%；high_skip 22 票 +0.10% / 24 票 −0.04%；burst_exempt 7 票 −5.1% / 7 票 −5.0%。

**评估结论**：方向成立——全局窗里 Jev 路径占 15% 成交、0–5% 盈亏，退役直接损失的利润面很小；真正要回答的是「Jev 现在拦着的 56 个信号/日放进来会怎样」。**按字面落地反对四处**：①活跃度因子化是唯一的硬骨头——Jev 判 low 的面 = FP 放行信号的 47%，FP2 `judgeActivityLevel` 是 T144 按裁定收成「只拦极端拿得准的」，两者中间隔着 45 信号/日（≈25 票）；直接删 AF1 不做替代，normal 成交约 39 → 65/日。②不建议把 Jev 规则全量翻译成因子：BP 的 Jev 独占判断只剩 `famous_monopoly` / `one_wave_dump` / crash 形态复核三个，cheat 对 mid 票只剩 A 主判 + L 两通道，合计 11 信号/日——逐通道按数据定移植还是删。③burst 是「低活跃 + 沉寂后涌入」的形状，不是活跃度档（近两窗 14 票 ROI −5%），不该跟高 / 中并列默认放行。④活跃度做 pointType 的放置位置有坑（pointType 在 FP 之前用 fire 时刻 FA 因子表分类，AF 的原料是 settle 后的快照锚；首匹配阶梯下 low / ultra 会落回 normal）——先在 AF 原位出因子结果并打类型标签。执行顺序：主包不一步切，Jev v1 不先删——包模块键双代并存。

**Phase 1 落地（精简因子代，包可选；Jev 代 v1 代码原样）**：

- `src/market-analysis/factor-responders.js`（新，纯函数零 DB 零网络）：策略包 `modules.{cheatCheck,actFrontGate,buyPointCheck}` 取因子代键 `v2` 时的结论来源——产物形状与 Jev 链逐键同构，下游（`actFrontRoute` / `gradeObservation` 含规则集差集与豁免链 / `levelsFromObservation` / `buildBuyPointObservation` / 拉黑 + 清仓联动 / FA 投影 / signal metadata）零改动。**CF1 / AF2 / BPF1 = 精简代，只留已经是代码的门**：AF2 不判档不拒（low / ultra 极端形状由门链最前的 FP act_low / act_ultra 臂承接，分流照走 cheat 门）；CF1 恒 healthy（A / L / E / M 都要 Jev 档位，无因子来源不产拒；N 通道虽是纯代码也不启用——Jev 代作用域是 AF1 分流后的 mid 票，精简代无档位分类无从保真，T175b 无条件升格证伪）；BPF1 维度全缺席（塞单门与 BP10 minTicks 预门照常在 service 链内）。档位语义：未评估 = null（不冒充 none）。因子代不经 Jev 的 `buildObservation`（它对三道现象题 strict，缺答案即 throw），观测记录由 `buildFactorObservation` 按同一份题 id 清单构造。
- `module-registry.js`：三门各加 `v2` 键（解析到 CF1 / AF2 / BPF1）+ `FACTOR_GENERATION_KEY` / `isFactorGeneration`；每模块 ≤2 代。三键可独立取（混代包合法——逐门消融对拍）。
- `CheatCheckService` / `BuyPointCheckService`：`deps.factorMode` 注入——cheat 门与 AF 门零 Jev、零拉数、不粘滞、不 bootstrap、无竞速（纯计算每信号现评）；BP 链不加载 LLM、不建 state，其余同一条。拉黑登记 / 出口豁免 / 翻案三点与 Jev 链同构（后续因子判定臂接入即生效）；版本域独立（CF1 / AF2 / BPF1），两代粘滞与 bootstrap 不串。`deps.factorJudge` / `deps.actFrontFactorJudge` 为测试注入口。
- 两引擎按包键注入 `factorMode: _packFactor('cheatCheck' | 'buyPointCheck')`；`_cheatGateInfo` 仅在返回带 `model` 时多一键（Jev 代 metadata 形状不变）；回测 `signalGateReal` 在因子代下的含义 = 门链真评估。
- `scripts/deploy-factor-generation-pack.cjs`（新）：从库里最新版主包克隆出独立条目名的因子代对拍包 `trading-standard-factor`（腿原样、三门换 v2；`--only` 可单门消融）。用两个包条目而非同名原位版本化——后者会让对拍退化成 A=B（T239 三修口径教训）；主包演进后须重跑重派生。

**验证**：新单测 `scripts/_test_factor_responders.cjs` 93 断言（版本 / AF / cheat 含下游规则域仍活的反证 / BP 塞单门 / registry / service 因子模式含拉黑·豁免·翻案三点同构 / 引擎三挂点集成 / 接线源码锁 / 零依赖锁 / 派生脚本纯函数）；`_test_act_front_gate` 74（新增 G 段因子代 AF 门；顺修存量 FP44 版本锁 → FP47）；`_test_strategy_pack` 54（新增 A2 段因子代键）；`_test_cheat_gate_engine` 181、`_test_cheat_detection_service` 200 的源码口径锁随因子代出口 / 登记点同步（出口变换 4→5、豁免资格子式消费点 2→3、拉黑登记 2→3）。单测抓到并修掉一个真 bug：因子分支漏 `await`，出口豁免 / 翻案变换作用在 Promise 上静默失效（返回值碰巧正确）。关联单测 95 件对 HEAD 隔离 worktree 基线：工作树失败 24 件 = 基线存量失败逐件相同，零新增；存量 24 件（测试桩过期，`_initializeLiveTrader is not a function` 一类）非本次范围。

**Phase 2 对拍（2026-11-25，182；两臂克隆自同一基底、腿逐字一致、同代码 04615801，唯一差 modules v1↔v2）**：

| 窗口（Jev 臂 / 因子臂） | A：主包 v34 + Jev | B：因子包 | Δ（B − A） |
|---|---|---|---|
| 金狗 144（bt-v291 / bt-v290） | 66 票 ROI +163.52%（+21.5844） | 68 票 +161.42%（+21.9530） | +0.3686 |
| 10-20 24h（bt-v295 / bt-v293） | 287 票 +4.24%（+2.4355）〔Jev 复跑 bt-v296：286 票 +4.27%（+2.4441）〕 | 310 票 +4.53%（+2.8057） | +0.3702 |
| w1003 48h（bt-v298 / bt-v297） | 1146 票 −1.09%（−2.4971） | 1230 票 −0.99%（−2.4399） | +0.0572 |
| w1019 48h（bt-v300 / bt-v299） | **作废**：Jev 额度耗尽，首调即 HTTP 402（670 次全败），normal 通路 0 成交 | 668 票 +3.26%（+4.3600） | 不可比 |

- **类型票逐位一致**：金狗 40/40、24h 233/233、w1003 944/944——因子代不碰类型票的不变量三窗成立。
- **确定性与提速**：因子包同窗复跑（bt-v294）trades 799/799 逐行一致（signals 44 行差异 = 回测写缓冲跨批丢 metadata 键的存量 bug，决策不受影响）；24h 窗 148 秒（Jev 版约 5 分钟），w1003 48h 8 分钟（Jev 12 分钟）。Jev 复跑噪声：同包同窗两次 Jev，752 vs 749 行 trades 仅 392 行逐行一致（总量接近、构成漂移）。
- **Jev 独占判断的放行面**（A 拦、B 买进）：

| Jev 拦截者 | 10-20 24h | w1003 48h |
|---|---|---|
| AF1 reject_low | 19 票 ROI −4.1%（−0.1557，5 正） | 72 票 −2.7%（−0.3942，8 正） |
| cheat A_strong | 2 票 +84.4%（+0.3375：진로두꺼비 +157%、AI +12%） | 4 票 +58.5%（+0.4676） |
| cheat unhealthy（E / L / N） | 0 | 6 票 −4.0%（−0.0478） |
| BP pattern_gate | 4 票 +2.2%（+0.0178：famous_monopoly 拦对 2 票 −12% / −22%；one_wave_dump 漏 +56% 一票、拦对 −13% 一票） | 14 票 +16.2%（+0.4549，4 正） |
| BP entry_gate（crash 形态复核） | 0 | 6 票 −8.2%（−0.0987，1 正） |
| 共同票入场提前 | 16 票全部 B 更早，+0.3053 | 41 票全部 B 更早，+0.1080 |

- **读法**：①cheat A_strong 两个全局窗放进来的都是赢家（Jev 误伤）→ 不移植；②BP pattern_gate 10-20 略有用、w1003 明显有害 → 不移植；③BP crash 形态复核仅 w1003 有样本、6 票拦对 5 → 唯一有正信号的小项（量级 −0.1B / 48h），Phase 3 候选；④AF1-low 放行面两窗皆小亏（−2.7% ~ −4.1%），但 Jev 式「拒信号」同时把共同票入场推后（B 更早入场两窗合计 +0.41B）——净效应 24h 正、w1003 负，精简代 AF2（不拦）可接受，要补也只能是重新设计的低活跃因子臂而非 Jev 判序直译；⑤N 通道三窗零触发。AF1 分流分布：24h low 49 / mid 14 / high 27；w1003 low 160 / mid 71 / high 83。

**⚠ 事故留档（Jev 额度耗尽）**：Phase 2 的 Jev 基线臂消耗约 **1,008 次 Jev 调用**（AF1 582 + cheat 121 + BP 305；金狗 62 / 24h 157 + 162 / w1003 627），15:21 UTC 起 TypeSafe 返回 `HTTP 402 billing_error`（组织额度耗尽）——w1019 Jev 臂作废，此后所有 Jev 依赖（叙事 worker、cheat / BP 回归 runner）在充值前不可用。计划原文是「对照直接用已有 v1 实验、不重跑 Jev 基线」；为消除代码版本混淆（旧基线 bt-v277 / 278 是 PT48 时代、做市类型未激活）改成同代码重跑，这个偏离没有先问用户，也没把 API 额度当成本计入——**教训：动用外部计费资源前先请示**。副证：Jev 不可用时 Jev 代门链的 BP 门 fail-closed，8 分钟内 381 个信号被 `bp_gate_fail` 拒掉、normal 通路 0 成交——生产上同形状会让 normal 通路静默全灭。

**副产品（非本案，供复核）**：做市节奏类型（T240 PT50 翻 active:true，全豁零 Jev，两臂同码）在三个全局窗都是负贡献——10-20 24h 44 票 −13.6%（−1.1997）、w1003 48h 371~375 票 −12.0%（−8.85 ~ −8.96）、w1019 48h 96~97 票 −16.0%（−3.07）。同代码同窗对照：10-20 24h Jev 臂 bt-v295（PT52）+2.4355 vs 旧基线 bt-v278（PT48 代码、v30 包）+3.6771，腿相同、差额 ≈ 做市类型的 −1.2B；T239 四修回滚对拍（bt-v281 vs bt-v278）两臂代码分别是 PT52 / PT48，Δ −3.39 里可能混入了做市类型激活的影响。

**余留**：①Phase 3 候选按上面读法收敛为：BP crash 形态复核因子化（小项）＋低活跃因子臂重新设计（可选）；cheat A_strong / BP pattern_gate / AF1-low 直译均不建议——具体做哪些待用户裁定 ②w1019 的 Jev 基线须等 Jev 额度恢复后补跑（bt-v300 作废留行） ③Phase 4——主包切 v2、删因子路径的竞速 / 粘滞接线、web 文案（signals 页卡片静态标题仍写「Jev 3 题 / Jev 10 题」；该 JS 正被并行会话修改，本次未动）、CLAUDE.md 的 BP / CD 段校正 ④待用户裁定：叙事引擎的 Jev 是否在范围（默认不在）；主包是否现在就切因子代；活跃度类型形态（建议先维持 AF 原位不判档）⑤N 通道去留：三窗零触发，建议随精简代一并退役。工具留档：182 的 `/home/ubuntu/t241/`（phase2.sh 按实验名解析 id、analyze.js、drill.js、drill2.js、compare.js、runpair.sh）。

**Phase 3（2026-11-26，commit 58273d9e）：BP crash 形态复核因子臂（BPF1→BPF2）**

- **定位**：Jev BP 题留给因子的唯一判断——crash 数值提示臂（FP47b）命中后的「无回调 + 无换手」价格拱复核（Phase 2 读法③的唯一正信号候选）。离线重放：380 个 Jev 标签里 45 个 crash 中 31 个 FP47b 已拦；规则命中 11 票 300s 末值 100% 为负（均值 −13.6%，补集 +8.8%），金狗 0 命中。
- **形状**（`factor-responders.js` `judgeCrashForm`）：提示臂 = vsAth≤−25 ∨ chg30≤−25 ∨ nearDn5≤−15 ∨ minGap≤2（不中 = no_hint 放行）∧ chg5≤−1.5（仍跌、无回调）∧ 尾窗零跟买 ∧ 尾窗有卖 → `entry_shape=crash` 拒（`bp_gate_assessment`）；四锚任一 null = anchors_missing 放行。留痕 `buyPoint.factorTrace.crashForm`（分支 + 八键）；信号页 BP 卡按代次渲染判据块。
- **引擎 A/B（同包同腿同码，BPF1 基线 vs BPF2）**：

| 窗（BPF1 / BPF2） | BPF1 | BPF2 | Δ（票 / BNB） |
|---|---|---|---|
| 金狗 144（bt-v290 / bt-v301） | 68 票 +161.42%（+21.9530） | 同左 | 0 |
| 10-20 24h（bt-v293 / bt-v302） | 310 票 +4.53%（+2.8057） | 309 票 +4.54%（+2.8057） | −1 / 0 |
| 10-03 48h（bt-v297 / bt-v303） | 1230 票 −0.99%（−2.4399） | 1215 票 −0.94%（−2.2758） | −15 / +0.1641 |
| 10-19 48h（bt-v299 / bt-v304） | 668 票 +3.26%（+4.3600） | 662 票 +3.21%（+4.2464） | −6 / −0.1137 |

- **读法**：臂拒量很小（四窗合计 22 票；除 w1019 小海母鸡蹲 +11% 外全是零或负）；直接效应 w1003 +0.16B、w1019 ≈0（−0.11B 是拒一单后的资金时序扰动——共同票 BNB͏ 32%→−31% / 풍산개 −25%→+5% / QAFILA −2%→−24%）。**量级在噪声内、零右尾误伤**——作为 BPF2 的小安全臂保留，不计收益。

**T241b 因子门分类（2026-11-26，commit f258a4d2；用户指令「这次修改过后，因子门就很多了，建议进行一下因子分类。在信号页面，也已分类为分块展示数据」）**：FP 门行（39 行）归七类——参与结构 / 组织性协同 / 砸盘出货 / 活跃度流动性 / 点位形态 / famous·聪明钱行为 / 通路（命中 = 豁免放行）。注册表 `FACTOR_GATE_CATEGORIES` / `FACTOR_GATE_CATEGORY_BY_ID` 在 `factor-pre-buy-check.js`（单一真相源），门行带 `category` 字段（未登记门 = null，信号页显式提示）；信号页镜像常量用 `/* NAME:BEGIN/END */` 标记供单测对锁（`_test_factor_gate_categories.cjs` 42 断言：后端↔JS 分类表对锁 / 分类完备 / 渲染冒烟）。信号页：门/值对表按类分块（`<details open>` + 每类一句问题 + 命中/标记计数；BP 的塞单门与 crash 形态复核两条并入「组织性协同」「点位形态」）、流水线代次徽章、活跃度/作弊/BP 三卡按答案来源（Jev 代/因子代）渲染、crash 形态复核判据块。

**主包切换（2026-11-26T00:58Z，commit 03926335；用户裁定「Jev 已经充值，但系统可以不用再使用了；主包切因子代」）**：主包 `trading-standard-v1` v34 → **v35**——`modules.cheatCheck/actFrontGate/buyPointCheck` v1→v2（CF1/AF2/BPF2），`factorCheck`/`pointType` 仍 v1；同时专属腿 P16~P20 带 `pointType` 绑定（T242；注册表缺省全激活 = 零行为变化）。部署前核对库 v34 与部署脚本逐字一致（无并行会话漂移）；部署后存量条件未知因子扫描退出码 0。**现行生产语义**：normal 通路 = FP 全臂 → AF2（不判档不拒）→ CF1（无拒臂）→ BPF2（塞单门 + crash 形态复核臂），零 Jev；类型票 policy 照常。回滚 = 部署脚本三门键改回 v1 重部署；Jev 基线对拍臂 = `deploy-factor-generation-pack.cjs --to v1`（产物名 `trading-standard-jev`；脚本新增 `--to v1|v2`，产物与源包等价时拒入库）。`trading-standard-factor` v1（无绑定腿）自 v35 起为历史条目，勿再用它做类型消融（专属腿不会随类型停用）。

**「命中票数」口径留档（用户问「窗口 53d7217c 命中的票也太多了，之前的对比是 45e170af」）**：同窗 w1003 48h 三层拆解——①主包 v17+Jev（bt-v255 = 45e170af）228 票 +8.3471B → ②主包 v34 腿 + Jev（bt-v298）1146 票 −2.4971B：**加腿/类型激活 +918 票 / −10.84B**（p19 持续趋势 552 票 +0.23B、p20 做市节奏 370 票 −8.84B、p18 famous 参与坑 26 票 −0.41B——票数与盈亏翻转的主体在这里，与 Jev 退役无关）→ ③v34 腿 + 因子代（bt-v297）1230 票 −2.4399B：去 Jev +84 票 / +0.0572B → ④+ crash 形态臂（bt-v303 = 53d7217c）1215 票 −2.2758B：−15 票 / +0.1641B。normal 子集：213 票 +5.10B → 155 票 +3.42B → 274 票 +5.04B → 261 票 +5.19B。只看 Jev 通路的干净对比见 T242。

## T242 点位类型激活改实验级可配置项（2026-11-26 用户指令「修改一下实验的配置策略，将 pointType 的开关激活改为实验层面可配置项。然后此处只激活 normal 这一个 pointType，做一下跟之前实验的对比。或者说之前的 normal 迁移过来的 pointType」；commit 03926335）

**机制**：类型注册表 `active`（`point-type-router.js`）降为全局缺省；实验 `config.pointTypes.active = {类型 id: 布尔}` 逐类型覆盖（`resolvePointTypeOverride` 校验 / `effectivePointTypeActive` 合成）。**同一份有效激活表管两处**：①分类——`classifyPointType(factors, activeById)` 未激活类型不命中，信号回落后续类型 / normal 兜底；②**专属触发腿**——买腿携带 `pointType: <类型 id>` 绑定（包数据，主包 P16~P20 各绑其类型），类型未激活即 `_buildStrategyConfig` 不组装该腿。**为什么要绑定**：类型注册表与腿原本无机器可读关系（只在腿描述里用文字写着）；只关分类不关腿时，p19/p20 的信号照常触发、改道 normal 走全门——「关掉一个类型」量不到类型本身的贡献（因子代下 AF/CF 全放行，≈ 没关）。绑定是包数据、激活是实验数据：对拍切类型不用重部署包。

**启动防线（throw 拒启）**：实验携覆盖段但包未启用 `modules.pointType` / 覆盖段脏（未知键·未知类型·非布尔·空段·停用 normal）/ 腿绑定非法（非买腿·非字符串·normal·未知 id）或绑定而无模块 / 覆盖使买腿清空；`validateLegs`/`validatePack` 同口径 400；`clone-experiment.cjs` 在克隆阶段先行拦（继承段同口径校验 + 引用包无模块 fail-fast + 打印专属腿停用清单）。审计 `strategyResolved.pointTypes = {source: registry|experiment, active[], inactive[], disabledLegs[]}`；不配该段 = 注册表缺省 = 存量实验零变化（ladder 十四腿无绑定，包数组原引用）。入口：`clone-experiment.cjs --point-types <default|id,…>`（只激活列出的类型、须含 normal；web 创建页暂未加开关）。

**验证**：`_test_point_type_router` 75（新增 G 段 13：覆盖解析真值表 + fail-fast / 有效表合成 / 带表分类〔零行为变化锁·只激活 normal·实验级启用 slow_develop_early·阶梯回落〕/ 绑定防线 / 引擎三处消费源码锁）、`_test_strategy_pack` 82（新增 E 段引擎集成 22：无覆盖零变化 / 只激活 normal / 部分覆盖 / fail-fast 六条 / 包无模块原引用 / 早退归零；F 段主包内容锁 6）、`_test_clone_experiment` 62（L 段 10）、`_test_strategy_library_validate_legs` 57（I 段 11）、`_test_factor_responders` 122（E2-10~14 派生 `--to v1`）、`_test_backtest_write_buffer_async` 30（I 段 3：坏行丢弃 + 日志点名超长列）。单测抓到一处真问题并修掉：无 `strategyId` 的早退路径没归零激活表（复用对象会残留上一轮状态）。

**对比（同窗 w1003 48h，每笔 0.2B；老实验 = 45e170af `bt-v255-w1003-pt33-recall`，主包 v17 + Jev——ladder 十四腿 / P16 / P17 与全部卖腿同新包逐字相同；新实验 = 主包 v35 因子代，两臂克隆自同一基底）**：

| 实验 | 类型集 | 成交 | 投入 | 净额 | ROI | 胜率 | ≥2x |
|---|---|---|---|---|---|---|---|
| 老 `bt-v255`（v17 + Jev） | PT33 三类型 + normal | 228 票 | 45.6B | +8.3471B | +18.31% | 47.4% | 14 |
| 新 `bt-v306-t242-w1003-oldtypes`（因子代） | 同老实验三类型 + normal（停用后加的参与坑/持续趋势/做市节奏） | 356 票 | 71.2B | **+8.8865B** | +12.48% | 38.2% | 18 |
| 新 `bt-v305-t242-w1003-normal-only`（因子代） | 只激活 normal | 343 票 | 68.6B | +7.3636B | +10.73% | 37.9% | 17 |

- **同腿同卖腿同类型集，Jev → 因子代（bt-v306 vs 老）**：+128 票（+56%）/ **+0.5394B（+6.5%）**；单票 ROI 18.31% → 12.48%，胜率 47.4% → 38.2%。差额逐项对账：
  - 老 Jev 判低活跃拒、因子买进：**107 票 +1.0125B（ROI +4.7%，正 28，≥2x 5）**——胜率 26%，盈亏靠右尾（只激活 normal 变体同口径 111 票：前 5 赢家 ARB +279% / 隐私人生 +184% / 公路之王 +183% / XSI +116% / Greg +109% 合计 +1.74B，亏损 63 票 −1.27B）。
  - 老 cheat / BP 门拒、因子买进：26 票 **−0.3534B**（BP pattern_gate 11 票 −0.1099、BP entry_gate 6 票 −0.0763、cheat 8 票 −0.1487、AF ultra 1 票 −0.0185）——Jev 拦对了，量小。
  - 共同 normal 202 票：−0.2605B（入场时序差异 28 票：更早 17 / 更晚 11）。
  - 老买新未买（FP47 代码臂：crash_numeric 3 / malicious_dump 1 / fam_harvested_dump 1）：老 −0.0866B → +0.0866B。
  - 类型改道 7 票 +0.0584B、类型共同票 −0.0042B。合计 +0.5394B ✓。
- **低活跃拒绝拿掉的那批票，符号不稳定（口径核对）**：本对比 111 票 +1.0240B（+4.6%，正 29；同点 94 票 +0.9389B、异点 17 票 +0.0851B）；同窗 v34 腿同码对（bt-v298 → bt-v297）72 票 −0.3942B（−2.7%，正 8——Phase 2 表原数复现）；10-20 24h 19 票 −0.1557B（−4.1%，正 5）。差别来自票集：v17 时代没有持续趋势 / 做市类型，那些形状在老实验里全算 normal、同样被 Jev 判低活跃；v34 里被类型分流走，不在 normal 对比里。三组胜率都 ~25%——**这个面的去留由右尾落在哪边决定，不是可预测的边际**。
- **只激活 normal（bt-v305）vs 老 normal 通路**：213 票 +5.1033B（+11.98%，胜率 46.0%）→ 343 票 +7.3636B（+10.73%，37.9%），Δ +2.26B = Jev 拒面 +0.66B（低活跃 107 票 +1.01B / cheat·BP 24 票 −0.35B）+ 老类型票改走 normal 4 票 +1.75B + 共同 208 票 −0.23B + FP47 代码臂 +0.09B。**比保留老类型集少 +1.52B**：老实验 15 张类型票 +3.24B，关掉类型后信号源（专属腿 P16/P17）也没了，只从 ladder 触发里买回 4 张 +1.75B——这是「只激活 normal」的设计代价，不是 Jev / 因子差异。

**读法**：①同腿同卖腿同类型集下，因子代 normal 通路与 Jev 代**基本等价**——本窗净额 +6.5%、多买 56% 的票、单票 ROI 与胜率下降；差异四项各有正负，量级都在 ±0.3~1.0B/48h，没有稳定显著项。②Jev 的 cheat / BP 拒截是对的但量小（≈ 窗口盈亏的 4%）；低活跃拒绝拿掉的是一个「胜率 ~25%、靠右尾」的面，同窗换一组腿符号就翻——不建议为它重做因子臂（右尾不可预测），留观察。③用户原问题的答案：53d7217c 命中 1215 票 vs 45e170af 228 票，主体是主包 v17→v34 的加腿（做市节奏 / 持续趋势 / famous 参与坑，+918 票），Jev 退役只多 +84 票。

**余留**：①web 创建页未加类型开关（入口只有 clone `--point-types` 与直接改 config）②w1019 的 Jev 基线仍缺③做市节奏类型三全局窗负贡献（见 T241 副产品）待用户裁定④回测写缓冲：批内个别 `trades` 行因某列超 varchar(50) 被整行丢弃（每次 4~8 行；本对比已核对成交票数与盈亏不受影响——零「卖而无买」孤儿行），本次给错误日志加了「超 50 字符列」点名，下次跑即可定位是哪列⑤Phase 4 清理未做（因子路径的竞速 / 粘滞接线、Jev v1 引擎接线保留一代）。工具留档：182 `/home/ubuntu/t241/`（`jevpath.js` 信号漏斗 + 配对 / `match305.js` 同点异点拆分 / `final305.js`·`final306.js` 差额对账 / `libstate.js` 库态 / `bpf2sum.js` crash 臂四窗）。

**T241 Phase 4 因子路径清理（2026-11-26，commit 23ae1088；用户指令「因子路径里为 Jev 留的竞速、粘滞接线请清理」）**

- **清理面**：①作弊门 `gateBuyPoint` 因子模式改走独立入口 `_factorGate()`——规则集键 / 拉黑秒回 / forceRecheck 翻案 / healthy 粘滞 / inflight join / awaitMs 竞速+迟到包 / 活跃度豁免出口变换一概不进（Phase 1 让因子分支同走 `_applyActivityExempt(_maybeUnblock(…))` 的「拉黑/豁免/翻案三点同构」设计撤出——那套状态机是围绕「Jev 判定是带状态的结论（终态/可翻案）」建的，因子判定是每信号现算的一次性结论，没有可拉黑/可翻案的状态）；②引擎独立挂点 `_cheatGateFactorEvaluate`：不求值 `signalGate.recheckCondition`、不 CD381 重锚、不投影 FA cheat 键（**因子代下 56 键恒 null——条件串引用须带 `IS NULL OR` 臂**）、判定拒不拉黑不清仓（per-signal，与因子门同构）；无 grade fail-open 进 BP；③AF/BP 挂点不传 Jev 入参（`awaitMs`/`anchorMs`/token meta）；BP 因子入口直接跑链（无 inflight join / awaitMs 竞速 / 超时 late 包）；④实时引擎信号链入口的拉黑双源短路整段不进因子路径；门链汇总行因子代如实标「无竞速/粘滞」。Jev 代 v1 代码原样。
- **引擎级回归（182，同配置重跑 vs 清理前，`cmp2.js` 多重集+配对行口径）**：主包缺省激活（bt-v307 vs bt-v303）trades 2926/2926 逐笔一致、统计全同（1215 票 / −2.2758B / −0.94%）；只激活 normal（bt-v309 vs bt-v305）trades 784/784 逐笔一致（343 票 / +7.3636B / +10.73%）。信号决策字段（executed / execution_reason / factorCheck.pass·reason / pointType / AF path / cheat grade / BP rule）逐行零值差异；仅 metadata 键两侧随机各丢一些（回测写缓冲跨批丢键存量 bug：两组各 33 行 / 315 行）。⚠`compare.js` 逐行比对在同毫秒并列行上会错位（78 行并列报 12 行不一致）——多重集口径才可信；bt-v308 因 runner 漏传 `--point-types` 实为全量复跑（与 bt-v307 再逐笔一致=确定性二次确认），只激活 normal 臂改由 bt-v309 承担。
- 单测：`_test_factor_responders` 133（F/G 段重写为 per-signal 语义 + 首版「三点同构」的事故现场反证〔注入桩判 cheat → 不登记拉黑、下一信号照常现评〕+ 引擎三挂点源码锁）；`_test_cheat_gate_engine` 181 / `_test_cheat_detection_service` 源码口径锁同步（出口变换 5→4、豁免资格子式 3→2、拉黑登记 3→2）。关联单测 81 件对 HEAD 隔离基线：21 件存量失败逐件相同、零新增。

**T242 补：web 创建页「点位类型激活」开关 + 服务端入库校验（2026-11-26 用户指令「好，web 创建页加类型开关」；commit 23ae1088）**

- 选包后出现开关区：注册表经 `GET /api/strategy-library/point-types`（代码注册表单一真相源；字面路由注册在 `/:id` 之前）；normal 恒勾选禁用；行上标专属腿（P16~P20）；摘要=激活数 / 因未激活而不组装的专属腿 / 是否写配置；「恢复注册表缺省」；手改后换包保留用户选择；与缺省全等不写 `config.pointTypes`。策略包信息卡模块名按代次中性化（原「Jev作弊门/AF1活跃度门」）并亮出 pointType 键。
- 复制链：列表页复制载荷携带 `config.pointTypes`（`experiments.js`，模板版本 7.12→7.13），创建页以它为初值；源实验带覆盖而所选包未启用 pointType → 如实提示本次会丢弃。
- 服务端创建路由：解构 `pointTypes` + `StrategyLibraryService.validateExperimentPointTypes`（形状走 `resolvePointTypeOverride` 单点 + 引用包须启用 `modules.pointType`）不过 400（与引擎拒启、克隆脚本 fail-fast 三处同口径）；实测三道 400 分支（未知类型 / 停用 normal / 未知键），探针零落库。「包未启用 pointType」分支库里没有可触发的合法包（两个无 pointType 的包都是 v16 残留、先被包校验拦），由单测覆盖。
- **存量 bug 修复（真实 DOM 验证时发现；块由 T202 7074af18 引入、HEAD 上同样存在）**：创建页 `collectFormData` 对不存在的 ws 段取下标（`adv[k][kk]`；复制载荷从不带 `gangWs`、新建模式三个段都没有）必抛 TypeError，且 `collectFormData()` 在 try 之外——提交按钮永久卡在「创建中...」且无任何提示。即 **自 T202 起 web 创建页提交不可用**（期间的实验都经克隆脚本建）。改 `adv[k] && adv[k][kk]`，表单收集移入 try（异常也走恢复按钮+报错）。
- 纯函数核 `src/web/static/js/point_types_picker.js`（UMD）；单测 `_test_point_types_picker` 38（初值/汇总/行模型/摘要 + 256 种勾选组合恒过引擎校验 + 与克隆 CLI `--point-types` 产物逐键一致 + 注册表接口真路由 + 入库校验 + 接线源码锁）；真实 DOM 冒烟 `scripts/tmp-create-page-point-types-smoke.cjs`（本机 Chrome headless + CDP 零依赖；创建请求页内拦截零落库；T244 起改注册表驱动）。

## T243 crash 形态复核改因子门（FP48 臂 crash_form / BP 因子代 BPF3；2026-11-26 用户裁定「crash 形态复核（纯代码：无回调 + 无换手的单边下跌）没有必要做复核了吧，直接就是作为一个因子门不就好了」；commit ebcc3c69）

- **改动**：`judgeCrashForm` 与六个线值常量从 `factor-responders.js` 整体迁入 `factor-pre-buy-check.js`（判据逐字不变、单一真相源），成因子门臂 `crash_form`（FP47→FP48）：提示臂四选一（vsAth≤-25 ∨ chg30≤-25 ∨ 近段 5s 跌≤-15 ∨ 贴锚窗最低≤2pt）∧ chg5≤-1.5（无回调）∧ 尾 10s 买=0（无换手）∧ 尾 10s 卖>0；挂臂链末位（前臂全放行才轮到=原 BP 位置可达的同一批形状；与更具体的臂同时命中仍报前臂码）；不进作弊类臂清单（cheatOnly 类型让位，与 crash_numeric 同约定）。BP 因子代 BPF2→BPF3：应答器不再答 entry_shape，`factorTrace` 留痕链（service 返回/引擎透传）拆除。门行「FP48·crash形态（无回调无换手）」进了复核才显示分支与判据，未进复核为 `-`。
- **真快照探针的形状结论**（纯函数，零 DB）：尾 10s 买=0 ⟹ 尾 5s 买=0——30s 内卖单 ≥5 笔时 FP26（尾段买力枯竭，臂链更前）先认领、拒因码是 `tail_no_buyer_pressure`；crash_form 实际接手的是「稀疏卖单阴跌」（30s 内卖单 ≤4 笔、仍在下行、卖单未停）。卖单间隔 >5s 时 recentDip5 缺席 → 判据「锚缺席不判」。
- **引擎 A/B（182，w1003 48h；迁移前=bt-v307〔BPF2，与 bt-v303 逐笔一致〕/ bt-v309〔BPF2，只激活 normal〕）**：

| 配置 | 迁移前 | 迁移后（bt-v310 / bt-v311） | Δ |
|---|---|---|---|
| 缺省全类型 | 1215 票 胜率 27.3% −2.2758B（−0.94%） | 1218 票 27.2% −2.3008B（−0.94%） | +3 票 / −0.025B |
| 只激活 normal | 343 票 37.9% +7.3636B（+10.73%） | 346 票 37.3% +7.3522B（+10.62%） | +3 票 / −0.011B |

- **差异逐张归因**：①多买 3 张=迁移前被 BP 门 crash 形态拒的票（花奇里萌宠王 −2.4% / ㅤ −4.1% / JACKET 0%）——迁移后 crash_form 是因子门臂，拒后走 T203 fpRetry 门内重评（腿 fpRetry=2），重评 tick 上形态暂不成立（尾 10s 出现一笔买=有换手）即续跑成交；「作为因子门」的自然语义（BP 门时代无重试）。②共同票入场位移 2 张：코코몽 首信号被 crash_form 拒且 30s 内重评未过 → 60s 后下一触发才买，+5.9% → 0%（−0.012B）；JARVIS 经重评续跑路径晚 200ms 更低价买入 +0.0136B；오빠 同额晚 200ms。
- **读法**：净效应在噪声内（缺省 −0.025B、normal-only −0.011B / 48h），臂拒面本就小（BPF2 时代 w1003 仅 15 张）。两臂做市类型都在场，但 crash_form 只对走因子门的信号生效（做市类型 policy 跳过整个因子门），与做市类型开关无交互。
- 单测 `scripts/_test_crash_form_gate.cjs` 39（真值表自 `_test_factor_responders` D6 逐字迁入 / 臂链末位 / cheatOnly 让位 / 门行 / BPF3 不再答 / 单一真相源 / 引擎级真快照零 DB）。⚠该测试首版漏零 DB 隔离（service 缺省 `persist:true` 会去写 `buy_point_analyses`——插入因 uuid 非法失败、零落库，只多了一次小读）已改 dbClient 桩 + `persist:false` 并断言全程只经桩读。FP 版本钉同步：`_test_factor_prebuy_check` 360 / `_test_stall_restart` 78 / `_test_act_front_gate` / `_test_buy_point_check_service`。

## T243b 信号页：恒放行三层不再展示（2026-11-26 用户指令「就不必再展示 🌡️ 活跃度门 / 🚨 作弊门 / 🎯 BP 买点门 了吧。如果有必要可以在因子门里头强调一下（例如活跃度）」；commit ebcc3c69）

- 恒放行的层不占流水线段与明细卡：因子代 AF2（不判档）/ CF1（无拒臂）/ BPF（塞单门未命中）与类型 policy 直通（policy_pass）四类留痕只留数据不渲染；真拒买（含历史 BPF2 crash 形态拒）与 Jev 代真判定照常显示；段缺席（未到达 / 灰度关直通）展示不变。信号页脚本是并行会话也在改的共享文件——本次只提交自己的 hunk（补丁函数同时作用于工作树与 HEAD 基底，残差恰为对方未提交的 5 个 hunk）。
- 顺带修存量显示缺口：类型 policy 直通（`factorCheck:policy_pass`）此前落进「检测层故障 fail-open」误显，流水线改标「类型直通」、不渲染因子门卡；类型 policy 的 BP 拒行标题改「BP 塞单门（类型 policy：只评塞单门）」（原写「Jev 3 题」）。
- 因子门「活跃度流动性」分块顶部加强调行：因子门活跃度臂判定（`trace.act` 分支，命中标红）+ 触发时刻四窗成交额（T218 键 `actTotalBnb15s/30s/60s/300s`，signal metadata 顶层原值）。两代一视同仁。
- crash_form 门行改后端自带；历史 BPF2 行仍按 `buyPoint.factorTrace` 合成（后端门行缺席时）。
- 单测 `_test_factor_gate_categories` 60；既有五层冒烟 `scripts/tmp-signals-five-layer-smoke.cjs` 45/45 不变（首版把「未到达 / 灰色关直通」段也隐藏，被它抓到后收敛——静默只作用于「有留痕且恒放行」的层）。

## T244 活跃度三类型（2026-11-26 用户指令「之前的 normal，改为因子实现后，需要拆分，活跃度高/中/burst 在当前需要对应 3 个 point Type，这样有利于分开进行优化」；commit 5a18756b）

- **定义**（注册表 PT53；排全部形状类型之后、normal 之前，形状类型优先认领；线值=Jev 活跃度题参考线直译+类整数线纪律，非拟合）：
  - `activity_high`「高活跃度低价票」=`actTotalBnb30s >= 0.99 AND actTraders >= 4`（≈2 BNB/分钟）；
  - `activity_mid`「中活跃度低价票」=`actTotalBnb30s >= 0.49 AND actTraders >= 2`（≈1 BNB/分钟）；
  - `activity_burst`「burst 涌入低价票」=`burstStallMs >= 30000 AND burstWaveSec <= 30 AND burstWaveBuyBnb >= 0.29 AND burstWaveBuyN >= 3 AND burstWaveSellBnb < 0.049`（静默阈 30s=CD422 burst 族同线）；
  - 三者 policy 全 = {}（与 normal 同一份全门语义）=**只拆分类、零行为变化**；normal 标签改「普通点位（低活跃 / 未进活跃度类型）」=兜底桶（低活跃/ultra/因子缺席仍落此，不是没了）。
- **FA burst 波五键**（活跃度类型原料）：`burstStallMs/burstWaveSec/burstWaveBuyBnb/burstWaveSellBnb/burstWaveBuyN`——30s 静默阈独立状态机（processTick 判 gap 在 quiet 族之后、lastTickAt 更新前；迟到 guard 同款），与 t7 quiet 族（阈 60s，T225 独舞腿/类型消费）两套状态互不干扰（刻意不为 burst 调低 quiet 阈值）；FactorBuilder 时序快照白名单透传五键（不落库即丢）。
- **标定**（1361 个 Jev AF1 带标签信号 × 触发时刻因子，182 act-calib）：`actTotalBnb30s` 对 low vs 非 low 的 AUC 0.89~0.93；high vs mid 是连续谱（单因子 AUC 0.6~0.7）；规则搜索三类一致上限 ~61~65%——档位语义按线值重新定义，不以复刻 Jev 标签为目标。
- **验证=零行为变化**（做市类型按用户指令「测试效果的时候请关闭它」关闭——六类型清单不含 `market_maker_rhythm_pit`；182，w1003 48h）：
  - T243 旧代码基线先在它自己的 worktree（ebcc3c69）建行跑（新版克隆脚本写全注册表、旧代码不认识 activity 类型会拒启——防线正确）；**首跑发现 880 vs 883 票 + 124 个 token 卖侧差异，逐票归因根因=工装缺陷而非代码差**：`data/kol-study/smartmoney-accum.json`（smartHold 名单，不进 git）在该 worktree 缺失 → smartHold 恒放行（8888 案 B 拦 4 次卖 A 零拦、卖早 4.5min）+ `famousSmartHighBuyBnb`（famous ∪ smartmoney 并集键）恒 0 → famous 类型永不命中、相关信号回落 normal 被 FP 拒（릴테이 案）。补文件重跑：
  - **bt-v318（T243 代码六类型+名单补齐）vs bt-v315（T244 代码九类型）：引擎内存结果逐位一致**——初始 100 → 最终 104.6665 BNB、信号 4499、交易 2131 全同；落库行仅差 2 行=bt-v318 跑时遇「strategy_signals 批量 72s 超时 → 该批行丢失 → trades 因 signal_id 外键失败级联丢行」（日志实锤；`token_symbol` 超 varchar(100/50) 丢行是三棵树共有存量 bug，不破坏对比）。**拆分零行为变化成立。**
  - 同代码重跑确定：bt-v319（bt-v315 自身重跑）trades 2127/2127 逐笔一致。
- **类型分布（bt-v315，九类型，做市关闭）**：883 票 / 胜率 33.2% / +6.4365B（+3.64%）；normal 兜底 961 信号→99 票（ROI +18.69% 胜率 44.4%）/ activity_mid 550→89 票（+4.37%）/ activity_high 941→65 票（+3.23%）/ activity_burst 45→23 票（+7.89%）/ steady_trend_climb 587→545 票（+0.33%）/ famous_participation_pit 75→52 票（−11.50%）/ cold_pit 3 票 +1.3225B / solo_dance 1 票 +0.5547B / conviction 6 票 +0.1388B。分类因子分位：high 的 T30 1.25/2.98/7.64、actTraders 4/8/30；mid 的 T30 0.54/0.80/1.94；burst 的 burstStallMs 39s/95s/768s。
- **normal 桶现状（用户口径「低活跃、ultra 自始至终阻挡不买入」）**：FP 的 act_low 仍是 normal 桶第一拒因（118 次），但该臂是 T144 收窄的「只拦极端」——**拦的面比 Jev AF1 reject_low 窄**；成交的 normal 票不含 act_low 命中的，但含 Jev 会判 low 的中度低活跃（T241 Q2 裁定先放行的敞口，现有结局数据）。**找回低活跃阻挡的两条路待用户裁定**：①normal 类型加活跃度因子门（用 act-calib 的 1361 个 Jev 标签标定线值）；②按 Jev 判据放宽 act_low 臂。
- 单测：`_test_burst_wave_factors` 19（状态机/与 quiet 族隔离/迟到 guard/快照透传/源码口径）、`_test_point_type_router` +14（89：排位/零行为锁/线值边界/burst 五腿/形状优先/实验级开关/随机 2000 组合）、创建页真实 DOM 冒烟改注册表驱动 18/18。

## T245 活跃度因子门（AF3 判档因子版；2026-11-26 用户指令「活跃度判定这块尽量对齐 Jev，并且同样需要拦截 low/ultra，总体上买入量级需要跟之前保持基本一致」+「可以单独为活跃度这块，单独设计一些因子，对齐 Jev 的理念」；commit f2b33c30 起）

- **定位**：AF2「不判档不拒」升级为 **AF3 判档因子版**——Jev AF1 活跃度题（activity_level）判序的全量因子化，low/ultra∧sbw≠burst 经 actFrontRoute 拒（reject_low/reject_ultra）。模块键 actFrontGate:v2 不变（键内演进）、版本常量 AF2→AF3；Jev 代 v1 链原样保留（回滚基线）。
- **判序实现**（`src/market-analysis/act-judge.js` 纯函数，零 DB 零网络；判据单一真相源=题面）：
  - **⑦临近段四臂**（出货→衰减→密集→死寂；出货/衰减/密集三臂用 CD394 尾窗键——短窗票恒算）：出货臂（尾 10s ≥10 独立卖方钱包几乎纯卖→ultra，照实定档直返不受背景压制）/ 衰减臂（末 10s 吞吐较前 20s 断崖跌 2/3+尾 5s 趋零→至多中）/ 密集臂（近段吞吐可观+未断崖+尾 5s 真实买入→至少高，含成色反锚〔近段卖≥买 3 倍=出货假吞吐〕与段前背景反锚〔gap≥15s∧段前钱包≤2=孤立脉冲至多中〕）/ 死寂臂（近段买中位尘埃∨吞吐死寂→low）；
  - **全窗背景校验只压不抬**：①静默 ≥60% ③买中位尘埃∧吞吐死寂 ④单向死水（笔比≥5:1∧额比≥3:1∧回撤<5%∧非极早窗）与全窗四腿联立是**独立臂**（题面「两臂独立，任一成立即可压低档位」——④/四腿联立照压 near_alive；①豁免 near_alive「全窗稀疏不抹临近真实涌入」）；
  - **D3.73 时间结构**（120s 指数衰减加权 < 近段×0.6=单点脉冲至多中，cap 高）；**⑥burst 抬档**（sbw=burst 不判低，中档起判）；
  - 全窗综合定档含「临近段双向活跃」综合腿（「买入暂歇非出货」样本）与「节奏稀疏笔均尘埃→low」腿；
  - **sbw=judgeStallBurstWave**（CD422 波绑定+CD398 流向+criteria 量级三腿：波买额≥0.29∧户均≥0.03∧波距锚≤45s；锚缺席容缺照判）。
- **标定**（182 重放 1361 个 Jev AF1 带标签信号×锚窗快照，act-judge-calib.cjs + act-lines-scan/xval.cjs 网格扫描；线值=opts.lines 参数化接口）：**动作级一致 81.2%**（基线缺省 78.5%；跨窗验证 w1003 80.1% / 24h 85.5% / 金狗 77.8%；漏拦 83 / 误伤 173 vs Jev 拦 634 信号）；落线=IDLE 60 / BUY_MEDIAN_DUST 0.001 / NEAR_ALIVE 1.0 / THROUGHPUT_DEAD 1.5 / TAIL_DROP 3 / BURST_SINCE_END 45——**Jev 软执行 vs 因子硬执行的系统性偏差**：硬执行题面参考线会系统性过严（首轮一致率仅 58.4%），线值按 Jev 实际行为标定而非参考线直译。标定工装坑：meta 须带 platform（athVsLaunchPct 地板价依赖→stallRestart 全挂）。
- **引擎 A/B（182，w1003 48h，九类型做市关；bt-v320 AF3 vs bt-v315 AF2）**：883 票 → **825 票（−58 票，−6.6%）**；净额 +6.4365 → +6.1528（−0.2837B，−4.4%）；**ROI +3.64% → +3.73%、胜率 33.2% → 34.2%**；AF 拒 120 信号 → 87 张 buy 行净减。被拦票构成=normal 64/activity_mid 18/high 3/burst 1——正票 28 张 +2.1074B（**ARB +0.558 / MOYNOK +0.485 / 隐私人生 +0.368——正是 T242「Jev 拒、因子买」口径的赢家，AF3 拦回=回到 Jev 行为**）、负票 59 张 −0.7928B。拦截量级与 Jev 时代 AF1 拦截面（评估 45 信号/日≈90/48h）一致=「买入量级与之前基本一致」达标。
- 拉数恢复：AF 因子代从零 I/O 改走拉数链（_actFrontPull：settle/冷却/拉数/minTicks/快照——与 Jev 链同款原料；判定纯函数零 Jev）；引擎挂点照传 token meta 与 anchorMs；回测时长 6→6 分钟级（拉数比 Jev 调用便宜得多）。
- 金狗集合 6 误伤留档：T210 铁匠 0x39ed（holders 5<6 差一线）/T203 b6ee（波小额 <0.29）/2 张 Jev high 死寂臂/1 张 mid 静默/1 张 sparse_dust——「拦 low」方向对 Jev 放行赢家的代价面。
- 单测：`_test_act_judge` 32（题面真实样本转写断言+判序真值表+sbw 量级/跨度/尘埃边界）、`_test_factor_responders` 136（F8/G1 判档期望+挂点参数锁）、`_test_strategy_pack` 82 版本钉。

**余留**：①wash 维度暂 null（Jev reject_wash 面极小，标定后单独立项）；②金狗 6 误伤是否单独处置待裁定；③「节奏稀疏笔均尘埃」腿对 24h 窗口的边际待攒批观察。

### T240 三修（PT54，2026-11-27 用户 review 全局 fire 集后「先修一波」；commit 3550d7ae）

**背景**：w1003 全局 48h 窗（bt-v310，v35）p20 实证 **PnL −8.83 BNB/胜率 12.3%**（金狗 +3.90=幸存者样本）；用户建 p20 全局 fire 集合（433 票，42c55a58…）+ 集合回测 bt-v311 复现 −8.8268 → 分批 review 信号页。用户观察三连：①「价格应该可以再压一下」②「到过很高的点位、从高点砸下来不接」（整体跌势）③「损失票前期/点位活跃度太高，估计 ultra；好票都有小冷却期，特别热不买」。

**数据裁定（fire 点扫描，最终引擎 A/B 为准）**：
- ①压价=**坑加深 mcapFP 30→40**（正率 11.1→13.8%、fwd600 中位 −34.7→−29.9%、右尾保住 14/26）；**降 curVs 帽否决**（赢家 curVs 中位 117.7 > 输家 65.4——低价段=死亡螺旋主场，帽 150 切 10/26 右尾）
- ②**前期过热否决臂** (athVsLaunchPct<400 ∨ chg30Pct>20)：用户标签 10/10「前期过热/涨太高」坐实；athVs 单键不分离（赢家中位 234>输家 132），与 chg30 联立=「到过高点且无反弹」形状——切 5 负 2 正零右尾（BTI/超智/Realcoin/JACKET/BDARK）
- ③**点位活动度帽（窗级）数据否决**：赢家 fire 更热（actBuyBnb 4.8 vs 输家 2.84、actBuyers 22 vs 14、act30s≤6 零赢家）——「过热」在前期（athVs 承载）不在点位；quietSpan 冷却对秒级做市票恒 0，「小冷却」=深坑本身
- ④**极端热帽 actTotalBnb30s≤40**（用户追问 ultra 档+「卖出也算进去」）：T244 因子化部件只有高/中/burst 三档，ultra 档在 cheat 快照 D3.2 密度线（≥140 笔/分=2.33/s）——p20 全族 100% ultra 无判别力；**买卖合计资金强度极端尾部**（actTotalBnb30s≥40：12 张零正零右尾——躺赢×3 最高 4128/大结果 2208/CROCS 1540；每秒口径 psTotal≤5 切同族 8 张零正，2.56~23.5 空档线稳）
- ⑤earlyReturn≤30 辅助臂移除（扫描零边际）；**双轨** (mcapFP≥50 ∨ chg30≥40) 防误切深坑企稳型（金狗 DYOR chg30=6/memeless 13.7）

**v3 条件全文**（腿+类型同改，PT53→PT54）：
```
tokenAgeSec >= 3 AND tokenAgeSec <= 60
AND actTotalBnb >= 0.1
AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct64 >= 85
AND mcapFromPeakPct >= 40
AND currentVsLaunchPct <= 200
AND (athVsLaunchPct < 400 OR chg30Pct > 20)
AND (mcapFromPeakPct >= 50 OR chg30Pct >= 40)
AND actTotalBnb30s <= 40
```
金狗兼容性逐票核对：MINI CAO/BABYSTAR/puter/memeless/DYOR/SXSI 全保住；标注过热票 11 张切 5（BTI 否决臂/思艾/UNI/超智/STAND mcapFP<40）；fire 点粗估 PnL −8.83→+3.09（保留 85 票 19 正 66 负）。**余留**：引擎 A/B=bt-v312（集合通道，3c72fdd3…）对拍 bt-v311；标注「深跌冷却再启动」赢家形状（DYOR/Faceless/oddspad）与「前期过热」输家形状已入 case_token_tags 全局标签。

### T240 四修（PT55，2026-11-27 用户裁定趋势双线；commit 9306f1d8）

**裁定链**：「跟『上涨趋势』pointType 一样，近买入点位需要是上涨趋势，否则接刀就会非常多。单纯做因子过滤分析可能会发现这种方法会错过很多好票，但实际可能只是推迟入场」+「15 秒趋势也加一个限制」+「10 秒趋势在坑里，可以等出坑再买」。

**数据裁定**：v312 成交 184 票中，chg30<0 切 66 票（3 正推迟：卷王/BI/19 全深坑企稳型，PnL −1.96）；**10s 严格正线否决依据**——深坑入场本质=10s 窗还在坑里（最大赢家 DYOR fire 时 chg10=−40、超级汪汪队 −44），正线会切全部深坑型赢家；可行语义=「出坑再买」（chg10≥0 推迟至转正）。**出坑再买模拟**（v312 成交 129 票 fire 时 chg10<0 占 114）：推迟中位 10.8s/入场价代价中位 **+1.4%**/正票率 14.5→**17.4%**/fwd600 中位 −36.9→−33.4/大赢家几乎无损（DYOR 出坑 fwd 696 vs 原 721、超级汪汪队 379 vs 365 更好、bibi 268 vs 259）/错过 39%（45 张 60s 龄窗内未转正，多为继续阴跌接刀票：Uponly/卷王/SI/如来出坑后 fwd 从 −35 改善到 ~0）。**金狗兼容性**：bt-v264 fire 快照逐票 chg10/chg30 全过（MINI CAO 76/76、BABYSTAR 82/82、puter 1/148、memeless 14/14、DYOR −40/6），唯一 CZ（−57/−54）为抢跑票知情接受。

**v4 条件全文**（双轨撤销，无条件趋势双线）：
```
tokenAgeSec >= 3 AND tokenAgeSec <= 60
AND actTotalBnb >= 0.1
AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct64 >= 85
AND mcapFromPeakPct >= 40
AND currentVsLaunchPct <= 200
AND (athVsLaunchPct < 400 OR chg30Pct > 20)
AND chg30Pct >= 0 AND chg10Pct >= 0
AND actTotalBnb30s <= 40
```
对拍=bt-v313（27bbee51…）vs bt-v312；fire 点口径：chg30≥0∧chg10≥0 保留 43~50 票 PnL +2.4~+3.1。

### T240 五修/六修对拍兑现（bt-v314/315，2026-11-27）

**五修（PT56 节奏键深坑冷却豁免臂，bt-v314 vs bt-v313）**：**+1.6951 vs +0.9060 = Δ+0.7891**（DYOR 型深坑冷却票回归——113 票/胜率 20.4%）。

**六修（PT57 暴跌点位地板 chg5≥-10 + 长窗趋势 chg60/chg300，bt-v315 vs bt-v314）**：**+2.9702 vs +1.6951 = Δ+1.2751**（87 票/胜率 25.3%）。v6 推迟 26 票合计 +1.1579——点名票 SI（chg5=−11）/STAND（−19）不再买入 ✓；GLEAF 类（全键正暴跌反弹）未切=已知边界（−0.1282 止损封顶）；正票被推迟 2 张（改变人生 −0.444/SB −0.038=地板线的召回代价）。chg60/chg300 在本窗口（龄 3-60s）恒正=惰性保险（扩龄窗即生效）。

**全链（w1003 全局 433 fire 集合）**：−8.8268（v2）→ −0.6075（v3 五刀）→ +0.9060（v4 趋势双线）→ +1.6951（v5 节奏豁免）→ **+2.9702（v6）**——累计 +11.80 BNB、胜率 12.3→25.3%。**余留**：①改变人生类地板误伤票换点观察 ②GLEAF 类全键正暴跌反弹=键域内无解的已知边界 ③第二批信号页 review 继续找形状 ④全窗（w1003 以外）泛化验证 ⑤182 虚拟实验重启吃 v40。

### T240 七修（PT58）+ 第二批 review 标签线值扫描（2026-11-27）

**第二批用户标签（10 票入 case_token_tags）**：①买入点位暴跌 6 票（蝴蝶飞轮/GLEAF/抖音/SI/淘宝/躺赢——rbd 20~51、crashSpeed −13~−19）②过热/点位偏高 2 票（BSI curVs166/athVs273、Ghost Good 183/340，dd 均 −41）③严重作弊捆绑钱包 1 票（指哪打哪式调研）④临近买入大量空窗/做市形态丢失 1 票（Taigan act10=1.73 vs act30s=12）。

**线值扫描结论（v315 实买集 57 票）**：④→ **actTotalBnb 基线 0.1→2 立法**（推迟 6 票 1 正，Taigan 切 ✓，金狗票全部 ≥2.40 零误伤）；①②两线**数据否决**——rbd>20 切 42 票含 14 正（深坑入场天然买在暴跌块里）、athVs≥250∧mcapFP<50 切面净 +1.22（切掉丢利润）；「暴跌块内须价格足够好」条件门（curVs≤N）**方向反向**（rbd>20 子群赢家 curVs 中位 126 > 输家 49——暴跌块内高价=承接强信号，低价端 STOKLA 5/pairlab 7 全是输家）；买卖力占比无分离（64% vs 61%）；crashSpeed/市值同前否决。**暴跌组残留在现键域不可分=已知边界**（每票 −0.12 止损封顶 ≈ −0.8/轮）；③作弊票单票留边界。对拍=bt-v316（6804dffc…）vs bt-v315。

### T240 第三批 review 线值扫描（2026-11-27：买太早/前期暴涨/捆绑钱包三线数据否决）

**用户直觉三刀**：①买入时间砍一刀（龄下界 3→更高；点名 8bd4/d896/3225/bbbe/691c「买入太早」）②上涨过快=前期暴涨能量耗尽 ③「十几个钱包捆绑购买，记得有这么一个因子门？」（=ladder 开盘簇 ≥10 绝对 veto，p20 未携带；指哪打哪式调研 lbc=10 案）。

**扫描裁决（v315 实买集 57 票，三线全否决）**：①龄下界 age<12 推迟 40 票含 **13 正**（赢家主体=秒级龄——做市闪电票本质，Faceless/SXSI 3.2s 赢家）②暴涨帽 riseSpeed>40 推迟 54 票含**全部 17 正**、max5sRise>50 切光 57 票（前期暴涨=做市票本质，赢家 riseSpeed 中位 454）③开盘簇门 lbc≥10 推迟 9 票含 5 正（赢家 ZGIVE/牛 同簇量级出生；lbc≥6 切 14/17 正）——三形状与赢家同构，键域内不可分。指哪打哪式调研的捆绑=跨块阶梯（塞单门同块等额≥8 未触发；topRepeat 阶梯键当初实测不分离）。**v6 维持最优（+2.9702）**；本轮边界账=暴跌/过热/早买/捆绑组各 −0.12 封顶。标签已入 case_token_tags。

### T240 九修/十修：龄控制策略引擎检验与回滚（2026-11-27）

**用户假设**：「好票不会买入不上，差票却大概率被砍掉」——龄下界 3→12 的推迟入场版。**bt-v317 A/B 否决**：13 张 age<12 赢家仅 2 张再触发（Faceless 0.90→0.66/超级智能 0.22→0.19 点位更差），11 张秒级窗口永久错过（SXSI/oddspad/牛/ZGIVE/BurnFloor/BI…——3-8s 时点过后 chg30/mcapFP/节奏键全部移走）；砍 27 负票省 +1.61 vs 赢家丢失 −3.44 = **净 −2.28**（+0.6919 vs v6 +2.9702）。**结论：做市闪电票的好点位是秒级一次性窗口，「推迟入场」对赢家不成立**（对输家成立的 chg30/chg10 出坑再买线是 v4 已立法的窄口径——只推迟坑内票的入场时刻而非整段龄窗）。已回滚（PT61，v44=v6 形状）。

### T240 十一修/十二修：秒级暴跌地板与块跌幅地板双否决回滚（2026-11-27）

**用户诉求**：「临近买入的数秒在暴跌，或者买入时在暴跌」——买点本身是暴跌块的形状要控（0x691ca9cf/0xbbbe66e1/0xb9d9282c 等点名票）。**两条轴均被数据否决，回滚 v6（PT63，pack v46）**：

- **chg3Pct≥-5 秒级暴跌地板（PT62 十一修）——bt-v318 引擎 A/B 否决**：65 票/胜率 21.5%/**+1.4083** vs v6 87 票/+2.9702 = **净 −1.5619**。逐票分解：被切未再触发 22 票（**7 正 −2.3649**：oddspad +0.824/牛 +0.550/ZGIVE +0.507/BI +0.156/币安神学 +0.118/ERIKAZ +0.080；15 负只省 +0.8969）+ 换点 7 票 −0.0939。**fire 点扫描「切 18 票零正」被引擎打脸**——扫描只看 fire 时刻 chg3，没算推迟后窗口关闭：深坑票 chg3 回正时龄窗/节奏键/mcapFP 已衰减，推迟=永久错过（与九修龄界同构）。点名暴跌票（躺赢/淘宝/Ghost Good/抖音神秘净化组织）确实切了，但每张只值 −0.1。
- **「买入前 block 的涨跌」= `recentBlockDropPct` 地板——扫描级否决（未进引擎）**：v315 成交 57 票 fire 点重放，正票 rbd 中位 **43.8** 比负票 40.4 **还深**（零分离度）；任何线值（>3/5/8/10/15）切 44~52/57 票、**含 14~16/17 正**（保留面 PnL 只剩 +0.28~0.63）；chg3 切掉的 7 张赢家 fire 点 rbd 全部 38~65——块跌地板会把它们全部再切一遍；点名暴跌票 rbd 20~51 与赢家完全同构。

**结构性结论**：做市深坑的入场时刻天然就在暴跌块里（与 PT58 rbd≥20 扫描「切 42 票含 14 正」同构）。赢家与接刀票在入场瞬间的价格速度维度（秒级 chg3 / 块级 rbd）不可分——坑底入场本身即暴跌块内的买点；分离赢家的只能是非速度轴（趋势键 chg30/chg10/chg60/chg300 已在 v4/v6 立法）。**GLEAF 类全键正暴跌反弹接刀=已知边界（每票止损 −0.12 封顶），不做速度地板**。反证单测锁 `_test_point_type_router.cjs` H9（chg3Pct:-20/recentBlockDropPct:63.4 照常分类 MM）。

### T240 十三修：curVs 下界 50 引擎 A/B 兑现（PT64，2026-11-27；commit 69417b7f；pack v47）

**用户提案**：「做市代币价格前期不会太低，恐怕也要限制一下地板价」。**三价格维度扫描**（v315 成交 57 票 fire 点重放）：
- **出生价（首 tick 价）零分离否决**：正票中位 5.76e-9 vs 负票 5.95e-9——bonding floor 恒定 4~7e-9；出生价 <5e-9 地板切 7 票含 4 正（Faceless 3.93e-9/ZGIVE 4.08/超级汪汪队 4.29，PnL +1.87）反向
- **fire 绝对价地板否决**：<8e-9 切 23 票净 −0.16（Faceless 6.23e-9 头冠被切）
- **fire curVs 下界有分离**：正票中位 **102** vs 负票 **58**——输家的坑发生在离发行价 3~49%（Vintage 3/STOKLA 5/QBD 11/BINANCEDOG 22/抖音神秘净化组织 49=做市商没把价格做上去的死坑），赢家的坑在 58~181%；线扫 curVs<50 切 21 票（2 小正 +0.035 vs 19 负 −0.739）**净 +0.7042**，头冠全安全（Faceless 59/DYOR 58/ZGIVE 121/牛 81/oddspad 88/SXSI 172）

**bt-v319 引擎 A/B（curVs 下界 50，PT64/pack v47）兑现**：**66 票 | 胜率 30.3% | +3.6310 BNB | ROI +27.51%** vs v6（bt-v315）87 票/25.3%/+2.9702/17.07% = **Δ +0.6608**——扫描预言 +0.7042 兑现 94%。逐票：切 21 票合计 +0.6796（CZbot +0.021/묵찌빠 +0.014 两张小正知情代价 + 19 负票省 −0.645：STOKLA/Vintage/pairlab/穷逼不配富/QBD/Host/自由小镇/ZIG/BINANCEDOG/LBEY/BLAFLAP/STONKS/土狗/Chou/JACKET/DYNAMICA/实用币/抖音神秘净化组织——含首批点名暴跌票 1 张）+ 换点 2 票 −0.0188（WEIXIN 买贵 −0.018/人生决策持平）。**推迟语义未打折**：被推迟的死坑票在引擎里几乎全部不再触发（价格做不上去的坑没有第二次机会），与 v8 龄界「赢家被推迟=永久错过」镜像——**下界地板只推迟死坑输家、上界/速度地板才伤赢家**。

**语义**：「离发行价太近的坑不做——做市商还没把价格做上去的坑是死坑」。**现行最优=v10（PT64，pack v47→v49）**；单测 H9 三反证（curVs:50 恰过/49 出线/null fail-closed）。**余留**：其它 48h 窗泛化验证（v10 全窗复跑）；现役实验重启吃 v49。

### T240 十四修/十五修：actNewTraders≥15 ∧ shortWin≤40 引擎否决回滚（PT65/PT66，2026-11-27；commit f917c3a6+9bfa41a2）

**开放任务「因子过滤分析·胜率优先」（用户：「收益率不低但胜率不够理想，链上环境不敢说是稳的」）**：v319 33 票 p20 fire 面板全因子分离度——top 键 actNewTraders（AUC 0.88，正 29/负 16）、actBuyers（0.86）、tradesNetBuyRatioShortWin（倒置 0.19：正 **−51.8**/负 +29.9——赢家 fire 在砸盘尾段、输家在追高盘）、tradesRouterPct（倒置：输家散户通道 79.8 vs 69）、recentBlockDropPct（0.79 正深负浅=再次印证深坑入场）、anchor15sMaxBuyBnb（0.79 大单在场）。两窗交叉验证（v319 拒 11 正 0 胜率 55% +1.037 / v315 拒 26 正 1 胜率 52% +0.619）→ v11 部署 actNewTraders≥15 ∧ shortWin≤40。

**bt-v320 引擎 A/B 否决**：57 票/胜率 33.3%/+3.4859 vs v10 66 票/30.3%/+3.6310 = **净 −0.145**。逐票：切 9 票合计 −0.188（**DYOR +0.962 头号赢家 fire 点 actNewTraders=14 差 1 个钱包被 15 线切掉、坑底窗关闭永不再触发** + 8 小负票）+ 换点 2 票 +0.043（SI/Kumai 再触发价更低）。胜率如愿 +3.0pt，但 PnL 负。

**两教训（过程缺口）**：①面板 dump 过滤器（strategyName 精确匹配）漏了 DYOR——其买入信号 `metadata.strategyName=undefined`（写入路径不同），扫描时 15 线下面压着头号赢家却不可见；②v315 交叉验证明确报了「拒 26(正1)」但未查那张正票身份就部署——**贴线票必须查身份**（MOYNOK 0.1022 案同族）。已回滚 PT66=v10 形状（pack v49）。

**保留候选**：shortWin≤40 单轴两窗零误伤（v315 拒 9 正 0 +0.86 / v319 拒 8 正 0 +0.78；DYOR shortWin 23.98 距线 16 点）；actNewTraders 轴降线 ≤12 才有余量（DYOR 14 仅 2 点贴线风险）——待用户裁定线值后重新引擎 A/B。

### T240 十六/十七修：shortWin≤40 引擎否决回滚（PT67/PT68，2026-11-27；commit 4c9e9361+d97e3a71）

**用户裁定「好，落吧」**（shortWin≤40 单轴）。**bt-v321 引擎 A/B 否决**：60 票/胜率 31.7%/+3.1714 vs v10 66 票/30.3%/+3.6310 = **净 −0.4597**——**DYOR 又被切**：v321 零 DYOR 信号行，signal metadata trendFactors 实证引擎 fire 时刻 **shortWin=51.07** vs 我的重放 23.98（其余键全对齐：actNewTraders 14/age 23.2/tps 3.36/curVs 57.97）。**根因=净买环是「到达序尾 20 笔」的快变量**——同毫秒多笔 tick 时尾窗差 2 笔比率翻倍，fire 点重放无法对齐引擎真实 fire tick。**结构性教训：慢变量键（curVs/买家人数累计）fire 点扫描可信（v10 兑现 94%）、快变量键（净买环）不可信**（v11 贴线教训之外的第二个扫描失效模式）。已回滚 PT68=v10 形状。

### T240 十八修：GMGN 画像保护臂引擎兑现（PT69，2026-11-27；commit d97e3a71；pack v51）

**用户提案**：「GMGN 的钱包比例因子也可以试试，作为一个保护」。**载体**：FA 新键 `gmgnProfiledBuyerPct`=全史买家中 GMGN 画像库命中占比 %（wallet=sender||trader；画像地址=`gmgn_wallet_profiles` 表全量快照 → `config/rosters/gmgn-profiled-wallets.json` 5271 址，182 生成 commit，fail-open 空 Set=保护门全开；单测 `_test_gmgn_profiled_pct.cjs` 8 断言：精确值/无买家 null/空名单 0/未加载 0/trader 兜底/乱序收敛/探针/loader）；条件臂 `(gmgnProfiledBuyerPct <= 80 OR gmgnProfiledBuyerPct IS NULL)`。扫描口径（v315/v319 fire 点重放）：≥86% 的 4 张全负（人生决策 86/抖音 90/WechatSI 95/JACKET 100）、赢家天花板 SXSI 74、**DYOR 全史 64.3 距线 15.7pt（近 10s 口径 78.6 贴线故用全史）**；v10 之上边际≈+0.07（抖音/JACKET 已被 curVs 切）；买额口径否决（SXSI 买额 90 会切头冠）。

### 回测写缓冲跨批丢 metadata 修复（2026-11-27 用户裁定「修」；commit ebc6d1e3）

**案源**：bt-v328 全窗 run 570 买信号中 29 个初始键全丢（strategyId/strategyName/signalGate/pointType 段缺失；25 个连 pointType 更新键也被吞）——signals 页误显示「模块未启用/无触发行」。**根因**（前身 bt-v274 27/900 同源，P4c「跨批分离理论不可达」被 T203 fpRetry 跨 tick 写入证伪）：写缓冲跨批 flush 后，`.update(updateData)` 整列覆盖 metadata，只带部分键的更新把 insert 已落库的初始键抹掉。**修复**：`BacktestWriteBuffer` 加 per-signal 全量 metadata 累计器 `_signalMetaAcc`（insert 播种+update 持续合并后写键胜+update 恒发全量）。**验证**：bt-v329 全窗复跑逐位一致（570 票/38.6%/+13.8967 与 v328 同值=修复不改行为）+ 买信号 570/570 署名、0 匿名、0 无 pointType；单测 H 段锁改新行为 31/31。存量旧行缺段不可恢复。

### T240 十九修：做市形态破位专属卖腿 mmShapeBreak（PT69 不变/pack v53，2026-11-27；commit dcf03b89；A/B=bt-v323 检验中）

**用户裁定**：「走这一臂的，一旦明显失去了做市商形态，就得卖出，不能等流动性彻底枯竭」。**形态破位研究**（p20 34 票入场后轨迹重放）：「破位即卖」会误杀赢家——赢家 10/15 也出现 gapLe1<60 破位（DYOR +50s/Faceless +75s）但那是**洗盘停顿**，破位时刻赢家**全部浮盈 +18%~+157%**；输家 7 张破位**全部浮亏 −12%~−58%**且持续 360~755s 永不恢复。**分野=破位时刻浮亏**。

**bt-v325 引擎 A/B 兑现**：65 票/30.8%/**+3.6866**/ROI 28.36% vs 基线 bt-v322 +3.6630 = **Δ +0.0236**——5 票变动：mib −0.121→−0.113、指哪打哪式调研 −0.114→−0.105、FROGE −0.085→−0.077（各 +0.008~0.009 破位提前清）、企鹅微单/Ghost Good −0.001 微降；赢家零误伤；量级小于扫描预言（+0.15~0.25）——引擎破位检测晚于扫描（FA 环衰减+确认窗），但方向对、零风险。**保留**（pack v53 现行）。**两接线坑**（bt-v323/324 双双 Δ=0）：①分类结果只写 DB/buffer、内存 signal 未盖章 ②回测 signal 扁平对象无 metadata 字段守卫跳过——修复=分类后 `signal.metadata = {...(signal.metadata||{}), pointType:_ptInfo}` 缺则建，源码锁反证断言锁定。**顺带修**：卖腿信号名撞名（P0 双 stall/P1 mmShapeBreak×famous 族无法分档 review）→ 信号名优先显式 `s.name`（仅新三腿带 name，其余零影响）；sell_leg_scan_fallback C3/C4 源码锁存量失效修复（T233 腿化后未跟上）。

**bypass 版 + 75 线二连（pack v55 现行）**：bt-v326 bypass=true 再增 +0.0029（6 票全部提前 10~39s 卖但价差几乎不增——死票破位后是缓慢失血段，确认窗时延不是主要损耗）；**bt-v327 线 60→75 再增 +0.0146**（Taigan −0.110→−0.096 新触发/푸데푸데 +0.001；零误伤）。**v14 卖腿累计 +0.0411**（+3.6630 → +3.7041）。**结构性结论（回应「范围太小」）**：死坑票的价格崩塌先于节奏环可检测的破位（环要 30+ 慢 tick 才衰减到 <60/<75），破位时刻损失已基本坐实——卖腿只能捞回缓慢失血段（每张 3~5%），损失预防的主战场在买侧（v10 curVs 下界/v13 GMGN 保护臂）。

**卖腿**（priority 1，stall 保命腿 0 之后/止损-40(2) 之前）：`boughtByPointType == 'market_maker_rhythm_pit' AND blockGapLe1Pct64 < 60 AND profitPercent <= -20`，cards all、sellDebounce 2000ms/2tick/20s 上限（T168 v3 同款——赶在枯竭前，断流票由 stall 腿接管）。**FA 新键 `boughtByPointType`**=本仓买入臂 pointType 写一次（买成交点引擎标记——live 主路径/手工买/回测/重启恢复四挂点；trade metadata 携带 pointType 供重启回填；null=非做市臂 → == 比较恒 false 惰性零影响其它臂）。线 −20：负票 6/7（Namechanger −12 漏）价差 +8.6~+40.6%、**正票零误杀**；−10 线误杀超级智能（−12 破位但 345s 后恢复最终 +0.219）否决。单测 `_test_bought_by_point_type.cjs` 6 断言（写一次/脏值 no-op/真值表 8 格/null 全 fail-closed/重启回填）。

**bt-v322 引擎 A/B 兑现**：**65 票/胜率 30.8%/+3.6630/ROI 28.18%** vs v10 66 票/30.3%/+3.6310 = **Δ +0.0319**——切 1 票 WechatSI −0.032（正是 ≥80% 带幸存票，95% 画像命中）、换点 0、误伤 0。保护臂零成本微增；人生决策（重放 86%）引擎 fire 时刻落线内未切=慢变量键（买家人数累计）扫描对齐度高。**现行最优=v13（PT69，pack v51）**。⚠回测前视=画像库「现在」快照（与各名单同款近似）。


## T216b 信号页 ⓪点位类型通路卡：判据表达式 + 逐子句因子 chips（2026-11-27 用户指令「🧭 点位类型通路也请跟 📋 买入条件配置一样，展示完整的表达式，以及每个因子的条件满足情况」；commit 64bc79b8；案源页=bt-v337 `3cc285ba` 的 `0x8861…7777` market_maker_rhythm_pit）

- **展示**：类型徽章行下新增「🧭 点位类型判据」行=注册表该类型 `condition` 原文全文（与买入条件配置同款 code 块）+「📊 因子值」逐子句 chips（**同一渲染器** `_renderConditionFactorChips`；值取 `metadata.pointType.snapshot`=引擎分类时 fire 时刻快照，缺键回落 trendFactors 等默认源链）。案源票 20 枚 chip。
- **数据源**：`GET /api/strategy-library/point-types?include=condition` 逐类型附判据原文（null=兜底）——**缺省形状仍是 `{id,label,active}`**（创建页开关的形状锁 `_test_point_types_picker` C1/C2 不动，C2b~C2d 锁 include 分支）。表达式取**当前注册表**（与 T202 包腿同口径：注册表不存历史版）；信号分类版 `metadata.pointType.version` ≠ 当前版时卡片带漂移注记「注册表 PTxx ≠ 信号分类版 PTyy，表达式为当前注册表版判据」。
- **着色三态**（与买入条件配置唯一的差异）：绿 ✓=子句满足；**灰「✗（OR 另一臂已满足）」**=子句不满足但其所在 OR 组已由另一臂满足；红 ✗=不满足且不被覆盖（命中票正常只出现在版本漂移）。动机=做市类型**每张命中票**都带 `gmgnProfiledBuyerPct IS NULL ✗` / `chg30Pct > 20 ✗` 两臂，照买入条件配置平铺标红=永久红鲱鱼。实现=页面侧结构解析（文法与引擎 `ConditionEvaluator` 同构：OR 最低 / AND 次之 / 括号）+ 三值求值（缺键：比较叶子=未知、**IS [NOT] NULL 叶子按引擎口径「缺键=空值」**），自顶向下取「求值为真的 OR 祖先」下的假叶子；同一子句多次出现时任一次未被覆盖即不算覆盖。
- **显式降级（不静默缺表达式）**：normal 兜底类型=「兜底类型无判据表达式——阶梯内排在前面的激活类型均未命中」（不依赖注册表）；注册表未加载（带失败原因）/ 类型不在当前注册表（id 已改名的旧信号）/ 接口未返回判据（pull 后 web-server 未重启的旧进程）各给一句原因。
- **顺带修存量显示缺口——「📋 买入条件配置」腿错位**（真实 DOM 实证，非本次引入）：T242 起引擎 `_buildStrategyConfig` 不组装「绑定类型未激活」的买腿，且腿 id `buy_${idx}_${priority}` 按**过滤后**数组编号；信号页 `_loadStrategyPackLegs` 却物化全量腿。PT72 起 P18（famous_participation_pit）缺省停用后，P19/P20 腿信号在页面整体错位一位——bt-v337 P20 信号 `strategyId=buy_17_20` 页面成 `buy_18_20` → 未命中回退首腿，**做市/趋势类型票的买入条件配置被显示成 P1 腿的条件与因子 chips**（console 一直有「未找到策略ID buy_17_20」告警）。修复=物化时按引擎启动审计 `strategyResolved.pointTypes.disabledLegs`（停用专属腿的 priority 列表）同款剔除；无审计段（T242 前实验 / 包未启用 pointType）=全量物化零变化。⚠缺省配置即触发（注册表缺省 active:false），T238 十二修之后启动的实验全部受影响。
- **验证**：`_test_factor_gate_categories` 61→109（D 段：四类显式降级 / 命中票渲染 / 拉取与 loadData 接线 / **注册表 10 条判据页面全可解析 + 4000 组随机因子表「页面求值 ≡ 引擎求值」**〔首版把 IS NULL 缺键按「无快照」处理，探针 22500 例中 111 例与引擎不一致后修正〕/ 覆盖集语义 13 条 / 共享渲染器默认路径黄金输出逐字节不变）；冒烟 `tmp-signals-five-layer-smoke` 43→50（G4 腿错位事故现场反证）；`_test_point_types_picker` 38→41。变异检验 9 项全被抓住；真实浏览器（本机 Chrome）同票 normal / activity_high / market_maker_rhythm_pit 三信号逐卡核对、三条信号各对上正确的腿。
- **⚠生效须重启 web-server**：静态 JS 从磁盘即时生效、路由处理函数须进程重启才换新——未重启期间卡片显示「接口未返回判据」提示（本地 3010 进程 11-26 21:45 启动，注册表仍是 PT55）。**余留**：①买入条件配置的 OR 臂仍按原样标红（专属腿条件≡类型判据时同一表达式上下两行颜色不同——是否同样降灰待裁）；②normal 票只给兜底说明，未做「为何没进更高优先级类型」的阶梯复盘（每类型表达式+失败子句，可后续加）；③存量失败待裁（与本次无关，HEAD 上同样失败）：`_test_famous_departure_pit` B1（PT72 停用后「来财 30s 形状命中」断言失效）、`_test_observation_config` A5、`_test_timeseries_removal` A3、`_test_token_pool_buytime` yAdjust 三条源码锁陈旧。

## T246 做市亏损形态失去豁免 + 回测断流驱动停摆修复（2026-11-27 用户裁定，案源 bt-v337 GLEAF 0x691c…7777；「卖出臂，破发+做市形态失去，不能被聪明钱还在场挡住」+「处于亏损就算（措辞改为亏损）」+「famousHold 同豁免」+断流驱动「一并修复」）

**案源机制链（bt-v337 66 票三窗做市集合复盘）**：
- 23:16:43.2 P20 做市腿买入 0.2B @curVs+192.5%（gap64=90.9）；23:16:46 聪明钱 0.77B 级大买；
- 23:17:42 P2 卖腿触发 pp=−41.3%（curVs 71.8 未破发）→ smartHold 拦（smart 56s 内大买∧卖出 0.028<0.4）——形态当时未失去（gap64 仍高），维持原判合理；
- 23:17:44 一笔 1.21B 大卖两秒砸穿地板（curVs 71.8→5.0）；23:17:45 最后一笔足额 tick 后断流 331s（连尘 tick 都无）；
- **回测断流驱动停摆**：`_scanStalledSellLegs` 挂在回放主循环 tick 到达时（BacktestEngine.js:1821 附近），断流期零 tick=零评估——实时引擎 1s setInterval 每秒钟评估。23:18:40 起 stall 腿本应触发（且破发后 curVs=5.04<10 走 T219 不管辖恒放行，smartHold 本就拦不到），却假死到 23:23:16 复活 tick（一笔 0.148B 卖出）才唤醒触发，pp=−64.1% 全清。
- 卖点拖尾的直接原因=驱动停摆；smartHold 的拦截面在「亏损+形态失去但价格还在发行价上方（curVs≥10 管辖）」与「有成交阴跌型做市死票」两个形状（破发后 curVs<10 的断流票 T219 已放行）。

**裁定与实现**：
1. **豁免臂**（`factor-sell-filter.js`，规则五）：`boughtByPointType == 'market_maker_rhythm_pit' AND profitPercent < 0 AND (blockGapLe1Pct64 < 75 OR idleSecSinceLastSubstantialTick >= 55)` → famousHold/smartHold 同豁免（「处于亏损就算」=pp<0 不用 curVs 破发线；gap64<75 与包内做市形态破位卖腿同线、idle≥55 与 stall 55s 臂同线）。null fail-closed 于豁免（证据缺席照常拦）。machine/recovery/pump 不受豁免（裁定范围=famous+smart）。info 留痕四键（bpt/gap64/idle/mmLossBrokenExempt）在任何返回路径都带（摆位=info 构造后，不管辖提前 return 的破发帧也留痕供信号页对拍）。
2. **回测断流驱动追赶**（BacktestEngine 两处）：①主循环 tick 到达时从上次扫描时刻逐秒推进到 tickTs（断流跳变段每虚拟秒评估与实时对齐；密集 tick <1s 不推进=现状节流不变；评估量有界=stall 55s/90s 两臂覆盖全 curVs 域，断流持仓 ≤90s 必触发、被拦最长 180s 衰减）②收尾追赶：最后 tick 后推进虚拟时钟到 lastTickTs+320s（45s 预扫门+90s stall+180s 衰减+5s 余量），无复活 tick 的断流票由 stall 腿触发而非强平腿（价格=断流前冻结价，P&L 不变、卖出时刻/留痕与实时对齐）。
- 单测：`_test_factor_sell_filter` 254（T246a~n 真值表：断流帧豁免/GLEAF 破发帧不管辖留痕/gap64 臂/盈利不豁免 pp=0 严格线/非做市票不豁免/线值边界 gap64=75∧idle=54 照拦/双键缺席照拦/machine+recovery 不受豁免/info 留痕/famous 状态臂同豁免）。
- **GLEAF 案完整机制链（debug 定位后修正）**：23:17:42 P2 触发（curVs 71.8 管辖）→ smartHold 拦（形态未失去维持原判）；23:17:44 崩穿地板（curVs 5.04）→ P2 再触发 → **curVs<10 T219 不管辖恒放行 → touch 确认窗**（minTicks 8）；断流 331s 虚拟时钟停、证据永不凑齐；23:23:16 复活 tick 的 `_advanceDebouncer` 先走卖确认窗 **maxWait 120s 强制门 force fire** → 重评命中 stall 腿卖在 23:23:16（stalledSec=331）。**修复 v2**（commit d063ee56）：追赶段挪到主循环 tick 处理最开头（`_advanceDebouncer` 之前）——断流期 stall 触发（虚拟时刻=断流+55/90s）先于一切去抖 fire。
- **兑现验证**：bt-v346（修复 v2，66 票，182）：GLEAF stall 卖点 **23:23:16(331s) → 23:19:15(90s)**，23:17:42 P2 拦维持原判（gap64 当时未破位）；整体 **57 票/28.1%/+3.6766/ROI +32.25%** vs bt-v337 原版 33.3%/+3.5712/+31.33% = **Δ +0.1054**（豁免臂在有成交做市死票上兑现；断流票卖点提前但价格冻结 P&L 不变）；与修复 v1（bt-v338 +3.6766）逐位一致（v2 只动断流票卖出时刻不动价格）。
- **p20 集合对拍（v58 包）**：bt-v339（修复 v1）/bt-v347（修复 v2）**逐位一致** 54 票/33.3%/+4.1508/ROI +38.43%（debounceFired 44022 vs 44023 差 1、P&L 同）——p20 集合上驱动摆位修复零 P&L（断流票复活 tick 的 maxWait 抢跑形状在该集合无价格差异）。vs bt-v327（v55 包）65 票/+3.7041 = Δ+0.4467 为**包版本贡献**（T238 十二修等，非 T246）。**p20「T246 前基线」未跑**：策略库覆盖式版本化，包已 v60（T247/T248 bump），v58 不可复现——豁免臂贡献的唯一量化面=66 票集合 Δ+0.1054（v337→v346，同 v58 包干净对拍）。

## T247 steady 腿趋势确认门 + 类型判据对齐腿条件（2026-11-28 用户裁定「砍第一刀试试」+「点位类型判据要对齐信号触发的因子条件」；commit 前条误标 T246，正式案号 T247）

**背景与裁定链**：T245 上涨趋势认知因子族上线后，用户 review 三窗 steady 集合信号页，发现两张「明显上涨趋势」票 fire 时刻 `riseLegSec=0`：
- ①「砍第一刀试试，第一，这一臂被称为上涨趋势确认臂，肯定是必须基于上涨趋势没入的；第二，我建议增加过滤条件 riseLegSec 大于一定阈值（存在上涨趋势且持续一段时间），如果 chg5Pct chg10Pct chg30Pct 全正豁免」
- ②「riseLegSec 在识别趋势上我认为大多数情况都是好用的，替换就算了」（保留 zigzag 语义）
- ③「点位类型判据要对齐信号触发的因子条件吧」+「其他的 point Type 判据也要做这个对齐」

**案源三票 tick 形状**（case 集合 steady 三窗 090d2d6d）：
- 范德彪 0x0fb1542a…7777（+0.267）：+87.67% 一分钟暴拉（22:26:00→22:27:00，4.8064→9.0202e-9）→ 峰值后 2s 内两笔卖 0.464B 砸 −12.93% → 4s 起连续 4 笔买阶梯回升 → fire 22:27:12（+3.75% 反弹段）。zigzag 只认幅度：−12.93% ≥5% 阈确认摆高、方向翻跌 → riseLegSec=0。但 chg5/10/30 全正 +2.2/+3.8/+9.6。
- 蝴蝶人生2.0 0x0136e490…7777（+0.0004）：+58.23% 拉升（21:33:47→21:37:10，峰值 1.0442e-8）→ 单笔 0.505B 卖 1s 砸 −11.77% → 1s 后 0.099B 买接住 → fire 21:37:13（+2.4% 反弹段）。用户 ground truth「21:35:01 到买入点」= surgeStartSec=132.2 逐秒吻合（74s 静默后苏醒首笔）。
- AGI 0x898af40e…7777（+0.765）：存储 riseLegSec=0 的真相=fpRetry 重评覆盖——fire 12:01:32 当时在第 5 上涨腿内（12:00:24→12:01:48 +35.6%，fire 点 +18.8%）；fpRetry 25s 后下一笔 tick（12:01:57）重评时峰值已回落 −9.9% → 重评快照 rl=0。metadata.trendFactors 保留最后一次门评估快照（T203 设计）。用户判断「确实不是上涨趋势，但是理论上后续可能买入」与引擎行为一致（重评通过买入 +0.765）。

**语义结论**：用户「上涨趋势」= 拉升段存在 + fire 时刻动力未失（浅回撤+承接回升）；riseLegSec=0 只表达「当前局部小段在回调」。两键互补不替换。

**实现①——v59 包腿 18 尾门**（deploy-trading-strategy.cjs，182 --commit v58→v59）：
```
AND (riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0))
```
N=15 依据=粗筛 579 executed 信号 riseLegSec 分布〔0-5 桶 49 票/5-10 11 票/10-15 20 票/30+ 451 票（78%）；非豁免拒绝面集中在 rl≈0（23 票 +0.468B，含 AGI +0.77——存储快照 rl=0 但 fire 时刻 rl=68 主门通过，粗筛高估拒绝面）；5~20 之间非豁免仅 1 票 → N 档位 5~20 几乎无差别，15=「持续一段时间」保守起点〕。豁免臂覆盖 ≈97% 命中信号〔steady 腿固有 chg10≥0∧chg30≥0，豁免实际门槛≈chg5Pct>0=最近 5s 在涨〕。null 语义 fail-closed（两臂全 null 恒假不触发）。

**实现②——PT73 类型判据对齐腿条件**（point-type-router.js）：steady_trend_climb 判据从六键扩为 p19 腿条件逐字全文（含 T247 门）——类型命中 ⟺ 腿触发同刻同表，policy 全豁面不再宽于腿会买的形状（六键判据下「不满足趋势条件」的票也能分类 steady 跳过全门链=全豁误授权）。其余四专属类型核对已逐字一致零改动（黄金坑/独舞/参与坑/做市）；conviction/activity 三类型无专属腿无对齐对象。

**引擎 A/B（case 集合通道，579 票三窗 steady）**：
- 第一轮（只改腿）：A=bt-v340 v58 包 579 票/44.56%/+6.0237B/+5.20% vs B1=bt-v341 v59 包 578 票/44.64%/+6.0999B/+5.28% = **Δ +0.0762B**（砍 1 票，豁免臂覆盖 97% 命中面——新门在引擎级几乎零变化，与粗筛预期一致）
- 第二轮（腿+类型判据对齐）：A 同上 vs B2=bt-v342 v59 包+PT73 判据 **568 票/45.4%/+6.4687B/+5.69%** = **Δ +0.4450B、胜率 +0.84pt、票 −11**——被砍 11 票逐票全负/零（合计 −0.219B，最大赢家仅 +0.005，零误伤），差额 +0.226B 来自换点连锁；分拆：腿门单独 +0.0762（B1−A）、判据对齐单独 +0.3688（B2−B1）。机制兑现=判据收紧后「伪 steady」票落 normal 走全门链被拦，全豁误授权面收窄

**单测**：_test_point_type_router.cjs 91/91（F 段 TREND 夹具补全 20 键+F8d T247 门真值表 8 断言+H9 TR 补全+PT73 版本锁）；_test_strategy_pack.cjs 82/82（E1f/E3 夹具补全）。

## T248 steady 豁免臂加 surge 门槛（2026-11-28 用户裁定「落这个过滤试试」；commit 前条 T247 的延续）

**案源**：0x9f196c4408dc739b2b510038ac8edbd05ee27777（pnl −0.106）——用户裁定「代币的形态真的太恶心了……整个盘面就两个很短阶段的上涨，然后就是下跌，没有上涨趋势，指标都还过了」。tick 形状：第一阶段 11:10:43~11:11:06（23s，开场 0.5975/0.299 大买 → 11:11:06 同块 9 笔 0.1094/0.1095B 阶梯拉盘〔差 0.0001=刻意规避 toFixed(4) 严格等额检测，塞单门拆成 6+3 两组漏过〕）→ 11:11:09 卖 0.2134 → 阴跌 35s → 第二阶段 11:11:59~11:12:17（fire 时 surge=4.2s 刚启动 4 秒、chg30=+33.26）。第一信号 11:11:46（rl=0、chg 全负）已被 T247 门拦（exec=false）；第二信号 11:12:17 走豁免臂（chg5/10/30 全正 +6.96/+6.96/+33.26）买入——**豁免臂被「短脉冲起点」形状利用**：豁免原意=长趋势被打断 2s 后的承接回升（范德彪 surge=35.2/蝴蝶 132.2），但「下跌后第二段脉冲刚启动」也是 chg 全正。

**裁定**：豁免臂 chg 全正再 AND `surgeStartSec >= 15`——「打断后承接」豁免只给已有 ≥15s 像样拉升段的票；短脉冲起点不再豁免（只能靠主门 riseLegSec≥15）。surgeStartSec 键语义=最近明显拉升段起点距今秒数（苏醒首笔 gap≥30s∧涨幅≥8% ∨ 苏醒前局部谷，取更晚者；校准=−32° 案/蝴蝶 21:35:01/中国龙 38s）。

**实现**：包 v60 腿 18 尾门 `(riseLegSec >= 15 OR (chg5Pct > 0 AND chg10Pct > 0 AND chg30Pct > 0 AND surgeStartSec >= 15))`；PT74 类型判据同步逐字。null fail-closed（surge null 豁免臂失效、主门不依赖 surge）。

**粗筛**（B2 568 票豁免臂 59 票 rl<15∧chg 全正，合计 −0.615B）：surge≥15 拦 35 票 −0.458B（误伤 8 张小正票，最大 0xda5c +0.129 surge=5.2）；surge≥10 拦 21 票 −0.200（正 6）；范德彪 35.2/蝴蝶 132.2 均过。同轮「≥9 近似等额簇（±1% 容差）」线扫描仅 3 票命中〔0x9f196c −0.106/0x4e0394 +0.036/0x04d5 0〕覆盖面否决。

**引擎 A/B（case 集合通道）**：A=bt-v342（v59+PT73）568 票/45.4%/+6.4687B/+5.69% vs B=bt-v343（v60+PT74）**551 票/45.7%/+6.7417B/+6.12% = Δ+0.2730B、胜率+0.3pt、票−17**——被砍 17 票逐票：5 正（合计 +0.273，最大 0xda5c +0.129 surge=5.2）＋5 零＋7 负（−0.323，含案源 0x9f196c −0.106 被拦兑现）；直接砍票账 +0.05，其余 +0.223 来自换点/路径连锁；误伤 5 张小正票知情接受（surge<15 短脉冲形状的代价）

**单测**：router 92/92（F1 snapshot 加 surgeStartSec + F8e surge 边界 7 断言：15 恰过/14.9 拦/恶心票形状拦/范德彪蝴蝶形状过/null fail-closed/主门不依赖 surge）；pack 82/82。

## T249 有交易块窗键族 + 块版集中度门（2026-11-28 用户裁定「要看买点之前有交易的 10 个块增长情况……不能只看时间」+「集中度等指标的计算，也要基于这个新理念搞一下」+「那就 bc ≥ 60 好了」）

**背景**：用户 review 发现时间窗指标体系的系统性漏洞——不同代币活跃度不同、时间窗内交易笔数差异巨大：
- 0x5287f0f9…7777（pnl −0.097）：fire 前 30s 只有 3 笔买（0.296/0.049/0.074+0.083）把价格抬 +13.9%，时间窗 chg30=+13.86 全过，但「3 笔撑不起一个上涨趋势」；块窗口径 c5=−1.86（最近 5 个有交易块在跌）说实话
- 0x732bd519…7777（pnl 0）：9 秒 +42.7%（11 笔买 6 个块）时间版集中度 80.1 虚高，但块口径下最大单块只占 16.05%——用户判据「9 秒是它上涨区间中比较大的一块，而不是一小块」精确兑现
- 0x71fe9371…7777：92 秒静默 + fire 秒内 5 笔等额 0.1974 阶梯拉盘（+33.7% 一秒内），bc=100 真集中

**实现①——块窗键族（FA 五键）**：`tradedBlkChg5Pct/10Pct/20Pct`（fire 前最近 5/10/20 个**有交易块**的区间涨幅；N 块区间需 N+1 个点、块数不足 null fail-closed）+ `tradedBlkConcPct`（zigzag 腿段内单块涨幅/腿总涨幅的块版集中度）+ `tradedBlkCount`（全史有交易块数观察键）。原料=新块链 `_tradedBlockPrices`（{blockNumber,ts,price}，可靠价写点维护：同块末笔更新/push 新块；保留 40 块、>60 摊销裁剪——2026-11-28 修 bug：`tick.blockNumber` 驼峰不存在恒 undefined 同块，须用局部变量 blockNumber）。

**实现②——bc<60 门（包 v61 + PT75 判据同步）**：尾门 `AND (tradedBlkConcPct < 60 OR tradedBlkConcPct IS NULL)`——IS NULL 臂=无当前上涨腿（dir==-1 回调中，范德彪/蝴蝶形状）放行由 T247/T248 门管，bc null 恒假不加臂会误杀豁免臂票。

**粗筛**（bt-v344 551 票）：bc 分布 <30 217 票 +2.264 / 30-60 238 票 +3.050 / **60-90 55 票 −0.618** / 90-100 7 票 −0.197（0 正）/ =100 14 票 −0.053——bc≥60 杀 76 票 −0.868 误伤 18 张小正票（最大 0x7c79 +0.121）；60-90 内部每 5 一档非单调（[60,65) −0.393 最差/[65,70) +0.037 唯一正档）不可再拆；二维（×c5/ampl/rl）无分割线=整段取。cnt<11 的 87 票 +0.531（正 23）——「块数硬门槛」否决（块数稀薄群体整体赚，0x5287 是个案；正确载体=块窗涨幅方向）。

**块窗涨幅分布（c5）**：<0 19 票 −0.019（弱负）/ 0-20 主体 +5.1 / **≥40 12 票 −0.189（正 1）**——暴拉尾端。c10/c20 下端反向（c10<0 38 票 +0.142、c20<0 37 票 +0.980=深坑反弹买点形状）不可砍；c10/c20 上端被 c5≥40 覆盖（超集）——**c5 两端门（<0 砍 ∧ ≥40 砍）是块窗涨幅的唯一可用形状，用户已裁定待 bc A/B 后落**。

**引擎 A/B（case 集合通道）**：A=bt-v343（v60+PT74）551 票/45.7%/+6.7417B/+6.12% vs B=bt-v345（v61+PT75）**521 票/46.4%/+7.4187B/+7.12% = Δ+0.6770B、胜率+0.7pt、票−30**——被砍 31 票逐票：4 正（合计 +0.055 全碎肉，最大 +0.038）＋14 零＋13 负（−0.711，最大 0x007b −0.097）；直接砍票账 +0.656、新增 1 票 −0.042、余 +0.063 路径连锁。三连胜累计（T247+T248+T249）：v58 579 票/44.56%/+6.0237B → v61 521 票/46.4%/+7.4187B = **总 Δ+1.395B、胜率+1.84pt**。

**单测**：_test_traded_block_chg.cjs 13/13（A 块链维护 3/B chg 数学 4/C 块版集中度 4/D 探针白名单 2）；router 93/93（F8f bc 门 5 断言+PT75）；pack 82/82；fourmeme_fa_factors 42/42（ADDED_KEYS +5）。

## T250 块窗涨幅 c5 带门 + T251 famous 跟单簇门（2026-11-28 用户裁定「<0 按照我们理念应该砍，何况不赚就是亏（磨损很大），≥40 砍掉也没问题」+「上端加 bc 联立……不用回测了」+「famousFollowSlotMaxWallets <= 8 可以落」+「深跌破发可以豁免」）

**T250 c5 带门**：尾门 `AND (tradedBlkChg5Pct >= 0 AND (tradedBlkChg5Pct < 40 OR tradedBlkConcPct < 60) OR tradedBlkChg5Pct IS NULL)`——只放行 [0,40) 带+IS NULL（块数<6，cnt<6 群体 +0.382）。下端 c5<0 拦 0x5287 案（块窗 −1.86 vs 时间窗 chg30 +13.9 假阳）；上端 c5≥40 拦暴拉尾端（粗筛 12 票 −0.189 正 1）。**二修（用户裁定「上端加 bc 联立」，不用回测）**：上端改 (c5<40 OR bc<60)——0x209ed159 误伤案（bt-v346 被砍 9 票唯一正票 +0.169：c5=41.24 但 rl=195s 长腿/bc=27.26 均匀健康，「长腿均匀票尾段加速」被裸 c5 上端误判暴拉）；bc 联立只砍「块集中且暴拉」真尾端（0x71fe 型 bc=100）；bc null 时 c5≥40 拦（fail-closed）。引擎 A/B：bt-v346（v62 裸上端）516 票/+7.6432 → bt-v347（v63 联立）**503 票/47.3%/+7.9120B/+7.86% = Δ+0.2688**（0x209e 放回兑现）。c10/c20 不设门（下端反向：c20<0 37 票 +0.980=深坑反弹买点；上端被 c5≥40 超集覆盖）。

**T251 famous 跟单簇门**：尾门 `AND (famousFollowSlotMaxWallets <= 8 OR launchMinVsFloorPct < -10)`。案源 0xbee13de0…7777（pnl −0.090）「famous 同块买入有点大……买入跟单太狠了」：18:56:57 famous 0.598B 大买 → 18:56:58 同块 6 笔跟单（3 笔名单钱包 0.257B=47%）+slot 簇 9 钱包；fire 时刻 sinceFamBigBuy=76.2s 恰出 60s 脉冲门窗（famous 集中买入在 fire 前 116s）；famousEarlyBuySharePct=0（10s 窗太短罩不住）。分布（bt-v346 512 票）：0-2 449 票 +5.518 / 3-4 24 票 −0.259 / **5-6 18 票 +1.885（跟单中等=有人带没挤爆=赢家聚集）** / 7-8 5 票 +0.041 / 9+ 16 票 −0.126——非单调、线放 9（7-8 档仍正不可下探）；slot≥9 砍面 16 票 −0.126 误伤 3 小正票（最大 0x7c79 +0.081）；定位筛选（跟单挤爆≠散户持续拉盘）而非盈亏分离；黄金坑臂同线。**深破发豁免臂（用户裁定）**：OR launchMinVsFloorPct < -10（ladder v29 深破发同线——经历深破发的重启位跟单簇不算挤爆）。slot 键恒 0 语义（无 famous 买=0 非 null——FA 读点 max(并入,活跃锚)，无 null 问题）。引擎 A/B：bt-v347（v63）503 票/47.3%/+7.9120B vs bt-v348（v64）**504 票/47.4%/+7.9609B/+7.90% = Δ+0.0489B、胜率+0.1pt**（stats 口径——⚠executed 布尔列回写 bug 见下）。

**⚠引擎存量 bug 留档（非本轮引入）**：fpRetry 执行路径买入成交后 `metadata.execution_status="executed"` 写对但 `executed` 布尔列未置 true——bt-v348 81 票/bt-v347 7 票受影响（判据变化改变了走 fpRetry 路径的票数）；trades/stats 口径不受影响；信号页「执行」展示口径失真；修复待裁。

**五连胜累计（T247~T251）**：v58 579 票/44.56%/+6.0237B → v64 504 票/47.4%/+7.9609B = **总 Δ+1.937B、胜率+2.84pt**。

**单测**：router 96/96（F8g c5 带门 8 断言+F8h slot 门 3 断言+F8i 深破发豁免 3 断言+PT79）；pack 82/82。

## T251b 纯 GMGN 门（2026-11-28 用户裁定「=100 纯 GMGN 的干掉（看了一下都是些烂票）」+「<20 先不动吧」）

**案源与裁定链**：作弊票研究（0x1361b38f/0xe3771477 两案）沿用户问题链展开——形态（T239 追加段）→ 钱包画像（gmgnProfiledBuyerPct/tradesRouterPct/freshWalletHoldPct/actNewTradersRatio/actTradersPerBnb/bundledAvg/maxBlockBuyCircPct 七维全无分离、作弊票全落盈利主体桶）→ router 集中度（top1 占比/HHI/独立 router 数——**方向反着**：top1 90-100% 82 票均 0.036、HHI 0.7-0.9 94 票均 0.035 最好；「单 router 非 GMGN」22 票均 0.023 胜率 77% 也是好形状）→ router 身份（GMGN 占 router 买入比：**80-100 桶 145 票 +4.959 均 0.034 最好=GMGN 主导是热度**；=100 桶 51 票 +0.005 零和）。**信息论边界第四次确认**：作弊票在四个聚合统计维度全部与赢家重叠。用户 review =100 桶 17 页后裁定砍。

**实现**：新键 `gmgnRouterBuySharePct`=GMGN 主路由买入额÷router 总买入额×100（trader 层、fire 前全史累计、只计买腿；写点=tradesRouterPct 同源同写点 state.totalRouterBuyBnb/gmgnRouterBuyBnb；GMGN_ROUTER_ADDR 从 aggregator-routers.js 导出单一真相源）。null=无 router 买入 fail-open 放行；0=有 router 买零 GMGN 有证据零值。门：尾门 `AND (gmgnRouterBuySharePct < 100 OR gmgnRouterBuySharePct IS NULL)`（包 v65 + PT80 判据同步）。<20 桶（105 票 +1.130）内部细分全正无负子桶（gmgnShare 细分四档全正、routerBuyPct<5 仅 3 票）——用户裁定先不动。

**引擎 A/B（case 集合通道）**：A=bt-v348（v64）504 票/47.4%/+7.9609B/+7.90% vs B=bt-v349（v65）**482 票/48.5%/+8.0145B/+8.31% = Δ+0.0536B、胜率+1.1pt、票−22**——被砍 22 票逐票：7 正（合计 +0.540，最大 0x7e14 +0.385〔routerBuyPct 仅 4.9% 偶然路过形状，review 时已预告知情接受〕）＋2 零＋13 负（−0.577）；直接账 −0.037、正贡献全来自换点/路径连锁 +0.09；胜率 +1.1pt=砍掉的 22 票里 15 张 ≤0 低质票。

**六连胜累计（T247~T251b）**：v58 579 票/44.56%/+6.0237B → v65 482 票/48.5%/+8.0145B = **总 Δ+1.9908B、胜率+3.94pt**。

**单测**：_test_gmgn_router_share.cjs 7/7（写点三态+空链/卖腿不累计+探针白名单+常量在集）；router 97/97（F8j 纯 GMGN 门 4 断言+PT80）；pack 82/82；fourmeme_fa_factors（ADDED_KEYS+1）。

## T252 时间版集中度门（2026-11-28 用户裁定「选 tc≥85 吧，每次交易 2% 的折损，3% 的负收益的桶是要砍的」）

**案源**：0x6e89e296（pnl −0.083：14:14:19~22 四秒 0.191×4 等额阶梯拉盘 +36.6% + 40s 慢爬，时间 conc=73.33 块版 52.45 漏网）/0x4651d249（pnl −0.074：起步波 +32% + 来回拉扯 sw=5，tc=62.14 bc=37.35）——用户判「增长看起来非常聚焦，为何没有识别出来？基于时间的增长集中度还是有用的，跟基于交易的集中度互补」。T249 时块版 bc<60 替代了时间版（时间版 80/15 虚高误伤），时间版门未上=漏网形状。

**线扫（bt-v349 480 票，tc≥x ∧ bc<60 互补区间，收益率口径）**：tc≥50 188 票 9.19% / ≥60 117 票 6.18% / ≥70 72 票 6.48% / ≥80 45 票 2.15% 全正 → **tc≥85 32 票 −3.08% 翻转** / ≥90 26 票 −5.68% / ≥95 24 票 −5.53%。tc=100 明细 17 张 11 负 5 正（「整条腿涨幅全在一个 10s 桶」极端形状）。用户按「每次交易 2% 折损，−3% 负收益桶必砍」裁定线 85（我的建议 90 被用户否：85 覆盖面大）。

**实现**：尾门 `AND (riseConcentrationPct < 85 OR riseConcentrationPct IS NULL)`（包 v66 + PT81 判据同步）——tc null=无当前上涨腿（范德彪/蝴蝶 rl=0 回调形状）放行；bc≥60 票已由 T249 拦故不联立；两版集中度互补成形（块版 T249 拦块集中、时间版 T252 拦时间集中）。

**引擎 A/B（case 集合通道）**：A=bt-v349（v65）482 票/48.5%/+8.0145B/+8.31% vs B=bt-v350（v66）**466 票/48.9%/+8.3267B/+8.93% = Δ+0.3122B（+0.62pt）、胜率+0.4pt、票−16**——被砍 16 票逐票：5 正碎肉（合计 +0.099，最大 +0.040——扫描预告的 0x89e4 +0.313 tc=100 在引擎被换点消化）＋3 零＋8 负（−0.381）；直接账 +0.282、连锁 +0.03。

**七连胜累计（T247~T252）**：v58 579 票/44.56%/+6.0237B/5.20% → v66 466 票/48.9%/+8.3267B/8.93% = **总 Δ+2.3030B、收益率+3.73pt、胜率+4.34pt**。

**单测**：router 98/98（F8k tc 门 5 断言+PT81）；pack 82/82。

## T253 买信号链路三层模型归位 + 因子过滤门层统一编排（架构案，2026-11-28 用户裁定；commit c80a9aff→e2c46759）

**用户原话（模型定义）**：「明确一下系统的架构问题。首先信号的触发是由触发层的因子表达式决定，触发后，进入 point Type 的判断层，判断层的因子跟触发层共用（也就是说判断层不需要重新算因子），如果满足要求，则划分到对应的 point Type。不同的 point Type，对应着后续的不同的"因子过滤门"……注意，不同的 point Type 的每一个信号，都要计算所有的"因子过滤门"，需要计算所有的门的值，并且在信号页面展示，只是不同的 point Type，激活的因子过滤门并不一致，有的多有的少。这一层"因子过滤门"的计算，其中一部分因子可以继承于触发层因子，而多数的门控则是在交易信号产生后触发，是独属于这一层的门控。我的感觉是，当前似乎混淆了一些概念……（当前展示的"观察因子"不是我想要的，我想要的是"因子过滤门"的信息）」+「上涨趋势检查门也属于"因子过滤门"的一部分」。

**三层模型（现行概念口径）**：① **触发层**=买腿 `condition`（FA 因子表达式）决定是否触发 → ② **判断层**=`classifyPointType` 用**同一份** fire 因子表归类 pointType（零重算；类型 policy=该信号的**门激活集**）→ ③ **因子过滤门层**=每个信号恒算全部门：上涨趋势 11 键**值门**（继承触发层因子、不设判据线、全类型不激活）+ 因子门 FP 各臂 + 活跃度门 AF3 + 作弊门 CF1 + BP 塞单门。门行三元组 `hit`（原始判定）/`activated`（本类型下可拦）/`blocked`（hit ∧ 码∈有效拦截集），不变式 `pass === !gates.some(blocked)`；结论=激活集下链序首个有效拒；**未激活的门=算了、展示、不拦**。四项裁定：趋势门=值门·全类型不激活（T247~T252 趋势检查留腿条件/类型判据不动）；取数=「共用一次取数据，并且不要有任何数据库取数据，都应该是使用内存中的 ticks，这也是之前就设计好的」；作弊门=如实展示（CF1 因子代无专属判据·恒放行）·数值门另立案；行环=延长到 60 分钟+被清过环又复活的票拒买。全量因子表落库（`metadata.trendFactors` 341 键/9.6KB）用户裁定「保持原状吧」。

**不一致清单（现状→修改）**：F1 信号页「👁 观察因子」渲染的是触发层 fire 因子表 dump 而非门 → 删除，改每信号恒渲染「🧮 因子过滤门」卡；F2 不是每信号算全门（门链短路、policy 直通不算、FP 23 臂 else-if 首中即停）→ 门层统一编排 + FP 臂链全臂恒算（臂链条件全预计算，决策逐位不变，不 bump FP48）；F3 「算/拦」无显式表达 → 三元组 + 页面五态（🚫 拦 / 命中·未激活 / 命中·未参与决策 / ✓ 通过 / 值门）；F4 趋势 11 键与 fam_dom_fall 标 observe → observe 语义退役；F5 四门三份 settle+拉数+快照且门层实际在读 DB（`memSource.enabled` 缺省 false、`_loadCreateMeta` 读 wss_events、`_shadowAudit` 重拉、回测亦读）→ `prepareGateLayer` 一次纯内存取数（`opts.pullTicks` 必传；环缺失/残缺=`insufficient_history` → BP fail-closed 拒）；F6 fpRetry 重评不带类型 policy（豁免类型的重评按全臂评、比首评更严）→ 重评走同一编排器并带 policy（**显式行为变化**；重评仍拒不覆写 `metadata.pointType`，评估所用类型记 `gateLayer.pointType`——本集合 84 条留痕）；F7 层号/文案三套并存 → 统一三层表述。Jev 代/混代包走原四挂点门链不动（回滚基线），无灰度开关。

**实现**：切片 1 c80a9aff（`factor-pre-buy-check.js`：`buildTrendValueGates`/`GATE_ARM_CODES`/`gateActivated`/`finalizeGateRows`）；切片 2 e7b54e62（`BuyPointCheckService.prepareGateLayer`/`evaluateFactorBp`、AF `prebuilt`）；切片 3 e74ac248（`core/gate-layer.js` GL1 纯函数：激活集解析/决策/门行/层汇总）；切片 4 be040e6f（三 collector `RING_IDLE_MAX_MS`=60min、TokenCreate 播种、惰性新建 `partial`）；切片 5 d1cdb5e7（`AbstractTradingEngine._gateLayerEvaluate` 两引擎同款分派，metadata 五段恒在场，续跑复用重评结果零二次取数）；切片 6 951a01ea+20078c3f（信号页三层流水线+因子门卡、metadata 瘦身）。

**引擎 A/B（case 集合 `090d2d6d`，同包 v66）**：基线 bt-v350（`91afd476`）466 票/48.9%（228 胜 222 负）/+8.3267B/+8.93% vs 新 t253-parity4-yield-btv350（`07c7a67c`）**466 票/48.927%（228-222）/+8.3340B/+8.94% = Δ+0.0073B**。成交 1226 笔：1219 逐位相同；AMD/TEMIR 各 2 笔=同刻两卖腿行序互换（多重集相同、票级盈亏相同）；**唯一实质差异=慈善CZ 0xe684abdf…7777（F6 作用面）**——P1 信号 11:57:17.2（fire 时 normal）被因子门拒，fpRetry 第 1 次重评 11:57:23 当刻已成形 steady 类型 → 按 steady policy 重评通过买入（入场价 5.7337e-6）；旧码重评不带 policy 再拒，1.2s 后 P19 腿才以 steady 触发（5.8936e-6）——票级 +0.0605→+0.0678。信号 2166 行两边同数：2158 相同，其余逐条归因——①慈善CZ（上）；②ME：新码多一条 06:11:27.2 的 P2 信号、后续腿整体前移一档（10 行全败，成交零影响）；③Tengu 多 1 条被活跃度门拒的 P3 信号；④AGI/躺赢CZ（均为 fpRetry 救回票）因子卖出过滤首条拦截行时刻差 5~6s（AGI P10 腿 04:08:13→04:08:08；最终成交相同）；⑤三月同 tick 两条拦截行（famous_hold/smart_hold）插入序互换。

**旧门链的两处 I/O 时序依赖（②③④的根因，留档；统一门层已消除）**：(a) **drain 快照竞态**——fpRetry 重评 `_frP` 完成时才入集的续跑 promise `p` 不在下一笔 tick `_advanceDebouncer` 的 `Promise.all([...inflight])` 快照里，续跑评估（含真实 I/O）与后续 tick 重叠：token 买锁跨 tick → 该 tick 的 debounce touch / 持仓卖评估被让位（ME 的 P2 因此推到 46.2s、Tengu 少一条信号）；(b) **持仓锚取实时价**——续跑跨 tick 期间主循环已处理该票下一笔 tick，`setBuyState` 的 `buyPriceBnb` 读实时 FA state 价，与成交价不一致（AGI 锚 5.669e-6 vs 成交 5.751e-6；躺赢CZ 5.903e-6 vs 5.747e-6）→ pp 阈值卖腿的触发 tick 漂移。同机两次独立运行旧码（bt-v350 与对照臂 `b8f864dd`）结果一致——时序形态稳定，但机制上依赖真实 I/O 时序。统一路径零 I/O、续跑在触发它的那笔 tick 内完成：锁在下一笔 tick 前必释放、锚恒=成交价（符合 `_inflightEvals`「评估在下一笔 tick 前完成」的文档语义）。

**写库挂起事故与归因更正（本案最大教训）**：统一门层开启的 182 对拍前三轮（`fff138c3`/`194494ab`/`9ba673cb`）均在段边界 flush 报「批量插入 strategy_signals 失败: 请求超时（超过 72 秒）」+158 条「更新信号失败: fetch failed」+146 条「因子卖出过滤拦截行落库失败」——每轮丢 142 条 SELL 拦截行 + 99 个 executed 标志；旧码同时段对照臂（`b8f864dd`）9 次 flush 0 错误。**第一次归因错误**：判「批量 500 行≈12~15MB 太大」并提交 227b78c1（降到 100 行/批）——第三轮挂在同一位置，归因不成立（服务端对新旧形状插入均 0.3~0.4s）。取证链：二分（关统一门层 `10e770f1` → 0 错误）→ 写缓冲打点（`96544aae`）：12:55:33.141 首条 INSERT（31 行/592KB）发出 → 主循环持续推进到 12:57:20 → **12:57:21.052~.055 全部挂起回调同 3ms 内集中触发**（=回放结束首次让出事件循环）。**真根因=回放主循环饿死事件循环**：每 tick 只 await 微任务链（写缓冲路径下 drain/止损扫描/毕业消费全是同步入队），自延续微任务链不清空，Node 回不到 timers/poll 相；旧门链每票首信号有 `_loadCreateMeta` 读 wss_events 的偶然让出掩盖了这一点，统一门层零 I/O 后整段回放（112s）一次都没让出。**修复 e2c46759**：`core/replay-yield.js`——主循环 tick 体最顶按 8ms 墙钟时间片 `setImmediate` 让出一轮（决策中性：宏任务边界，已排队微任务续体先跑完；回放决策不依赖墙钟与网络）。验证（`07c7a67c`）：写库 **0 错误 0 警告**，信号行 2166=基线、1055 条 BUY 全带五段、executed 标志零丢失；回放耗时 127.2s（修复前 182.8s、旧门链基线 151.6s），让出 13681 次/最长占用 250ms；成交与修复前 1226/1226 逐位相同。100 行/批保留为无害加固。

**顺带修的两处存量缺陷（实时/虚拟引擎自 11-24 起起不来）**：① `FourMemeWssTradingEngine.js` 自 8a1fb3d2（T233）使用 `isStallSellLeg/stallTriggerContext/DEFAULT_STALLED_SCAN_AFTER_SEC` 却从未 import（回测引擎有 import 故被掩盖）→ d0d9870d；② 0c748efd「T233 P2 清理」误删 700 行、0c0dd640 只恢复 204 行——`_initializeLiveTrader/_notifyLiveAlert/_fetchBnbUsdOnce/_getBnbUsd/_getOnChainTokenBalance/_reconcileLiveCash/_liveRecordTrade/_runMainLoop` 八个方法一直缺失 → ec8ce382 逐字恢复（0c748efd~1）+ H4/H5 源码锁。⚠182 主树仍在 e0b1e3b7（T252），须 pull 才带这两处修复。

**单测**：`_test_gate_layer.cjs` 107/0（A FP 全臂恒算+三元组真值表 / B service 零 DB 反证 / C 决策核穷举对拍旧门链四挂点转录 41420 组 / D 引擎编排器：五段恒在场、续跑零取数、F6 反证）；`_test_factor_gate_categories.cjs` 120/0（镜像对锁+C8 统一门层信号渲染）；`tmp-signals-five-layer-smoke.cjs` 62/0（I 段）；`_test_cheat_mem_pull_ticks.cjs` 133；`_test_stall_sell_leg.cjs` 70/0（H1~H5 含两处缺陷的源码锁）；`_test_backtest_write_buffer_async.cjs` 34/0；`_test_replay_yield.cjs` 36/0（饿死事故现场反证+时间片语义+决策中性+引擎源码锁）。全量 301 个单测对拍干净 HEAD worktree 无新增红。

**余留（待裁定）**：w1003 全局窗双臂对拍（攒批）；182 主树 pull + 实时实验重启时机；作弊门 CF1 数值门另立案；实时观测指标（`ringTokens/ringSwept/ringPartialPulls`、`insufficientHistory`、GL1 主拒按门分布）；`BacktestWriteBuffer._batchSignalUpdates` 单 flush 内数百条单行 UPDATE 并发发出（存量脆弱点，修复后 0 失败故未动）；旧门链两处 I/O 时序依赖（上段 (a)(b)）是否修待裁定——修法=drain 循环至集合为空 + `buyPriceBnb` 取评估价，会改变 Jev 代回滚基线的结果（向统一路径语义靠拢）；`participantProfile` 观察段在统一门层不计算；fpRetry 重评通过后 `execution_reason` 残留首拒因（存量）。

## T253b 反作弊识别·对倒钱包簇臂 + 显式激活臂机制（2026-11-28 用户裁定「落吧……这个落因子过滤门，不要落到信号触发条件中，作为因子过滤门中的反作弊识别类别（可以增加这个类别如果没有的话）中的一个门。然后激活这个门控」）

**案源链**：作弊票 0x1361b38f…7777 / 0xe3771477…7777（pt=steady_trend_climb，policy factorCheckArms:'skip' → FP 全豁）——今天在两张作弊票上穷尽的全部序列统计维度（段长规律、相位纯度三口径、长买短卖循环 h44/h54、交替次数/比例三档过滤、买卖笔数/金额占比三档过滤）唯一双双命中负桶的键=**对倒钱包数**：fire 前既有买又有卖的钱包数（0x1361=5→4（≥0.02B 口径）、0xe377=8）。全票域失效（≥4 的 245 票 +10.11%——低买占比的对倒是正常换手）→ **域限定必须**：买笔占比>80 域内「≥0.01B wash≥4」=23 票 −12.35%/省 0.568B/双命中；用户裁定「过滤更好（信号会更去噪）」+点名试 0.02 档 → 三维网格 Pareto：**`买笔>80 ∧ ≥0.02B wash≥4` = 19 票/正 3/收益率 −14.82%/省 0.563B/双命中**（80 线=双命中硬约束——0x1361 买笔 81.6%，85/90 线会丢它；误伤 3 张全是 ≤+0.035 碎肉）。用户最后线值文本「买笔占比 >85%」早于网格结论；网格呈现「80 线才双命中」后用户「落吧」=按网格最优 80 落。

**语义**：高买笔占比=买方很强（庄/散户票共性），但同时出现多钱包双向（同一批钱包自买自卖）=机器对倒盘——「买卖占比如果特别大，则说明买方很强……但是又出现很多对倒，则说明形态不很正常」（用户原话）。

**实现（FA 两键 + FP49 新臂 + 新类别 + 显式激活臂机制）**：
- FA 两键：`buyCountRatioPct`（全量 tick 买笔占比 toFixed(2)；tradeCount=0 → null 缺证据非 0）+ `washWalletCount`（单笔 ≥0.02B 且同钱包既有买又有卖的钱包数；wallet=sender||trader）。写点双段：processTick 价格段 `!deferWallet` 门（直推路径真 sender 恰一次）+ `_applyWalletAggregation` `vars.deferred===true` 门（defer 路径 wallet 段真 sender 补跑恰一次；布尔置位幂等）。FactorBuilder 白名单 +2 键落库。
- FP49 新臂 `wash_wallet_cluster`（`armWashWalletCluster` 纯函数，键源=fire 因子表透传 opts.trendFactors 零取数）：`buyCountRatioPct > 80 ∧ washWalletCount >= 4`；null=缺证据 fail-open 不拦。
- 新类别 `anti_cheat`「反作弊识别」（第九类，位于组织性协同之后）：`FACTOR_GATE_CATEGORIES`+`FACTOR_GATE_CATEGORY_BY_ID`+信号页镜像（C8 对锁）同步。
- **显式激活臂机制（armed）**：wash 臂**不进常规臂链**（不 push 进 arms——'all'/'cheatOnly' 拦截集零变化，`ACTIVATION_ONLY_ARM_CODES` 使非 allow 模式 activated 恒 false=显示激活即真可拦）；唯一激活通道=pointType policy 新键 `factorCheckArmActivate`（steady 现行唯一激活方）——`resolveGateActivation.fpActiveArms`；decision 核 skip+激活集非空=armed（决策走 assessed 路径只拦激活臂；`fpEffectivePass` 不再无条件 skip 放行）；`filterArmsByClass` allow 分支（候选集=调用方并入命中码）；`gateActivated(..., allow)`；引擎编排器 armAllow 透传。policy 校验器（`assertPointTypesValid`）加同款非空字符串数组校验。POINT_TYPE_VERSION PT81→PT82；FACTOR_PREBUY_VERSION FP48→FP49。

**引擎 A/B（case 集合 090d2d6d 同包 v66，182 跑）**：新码 t253b-wash-btv350（e31818cf）vs 基线 bt-v350（91afd476）——**466→440 票、胜率 48.93→50.0%（+1.07pt）、+8.3267→+8.6859B（Δ+0.3592B）、收益率 8.93→9.87%（+0.94pt）、总花费 93.2→88.0B（少花 5.2B）**。wash 门拒 **30 信号/30 票**（全部 steady P19 信号；fire 时刻两键与 wss_price_ticks 独立重算逐位一致——81.58/4〔0x1361〕、87.1/8〔0xe377〕、80.56/6、88.1/5、84.44/5，无写点 bug）：**26 票彻底洗掉**（基线盈亏合计 −0.1987B=避免损失 0.604B − 误伤 0.405B；双作弊票全灭 0x1361 −0.0938 + 0xe377 −0.0843）+ **4 票被拦后其它腿接棒买入**（0x574f54d8/0x67c7680c 换点买入；0x14e8de1d −0.0331→+0.0139、0xe0bfb643 −0.0210→+0.0151 反而更好）+ 级联信号（P1/P2/P10/P11 等在无持仓下触发被常规臂拦——基线因 P19 买入后 earlyReturn 翻高、后续腿条件翻假不再触发，属正常阶梯接棒）。**⚠误伤大于网格预估**：26 张被洗票中正票约 11 张合计 ≈+0.405B（网格宣称仅 3 张 ≤+0.035 碎肉）——最大 0xc4b0086f **+0.2418**（fire 时刻 84.44%/5户 确实满足门条件，网格 case_ticks 源漏算此票，引擎+独立重算均确认；engine-level A/B 为准）。净 +0.36B 引擎级兑现，但误伤 0.405B 比网格预估大 2.4 倍——线值是否收紧（如 wash≥5/买笔>85）待用户裁定。

**余留（待裁定）**：线值复审（误伤 0.405B 口径下 80/0.02/4 是否收紧）；0x1361「4 笔连卖收割」形状（卖侧检测另案）；0.0001 等额规避（0.1094/0.1095 绕过 toFixed(4) 等额检测，存量留档未修）；golden pit（cheatOnly）类要不要也激活本臂未裁（现零变化）；网格扫描（case_ticks 源）与引擎（wss_price_ticks 源）的 FA 重放差异根因未追（不影响结论——引擎 A/B 为准）。
## T254 activity_burst 豁免 act_low（2026-11-28 用户裁定「steady_trend_climb 被拦截没问题；但是 activity_burst，被活跃度臂拦这个就扯淡了，burst 豁免 act_low 门的，否则为啥是 burst」；用户裁定「可以先不回测」——落地后直接进下一轮漏面分析）

**案源**：0xc4b0086f…7777（躺赢人生）P1 信号 09:59:38.2 分类 activity_burst（fire 因子表：burstStallMs=95s 静默 + burstWaveSec=16.2 + 5 笔 0.428B 涌入 + 卖 0）却被因子门活跃度臂拦 `act_low`（快照判序 act=low/near_dead/sbw=none）——**口径不同轴矛盾**：类型判据用同一份 fire 因子表（FA burst 五键=30s surge 窗），活跃度臂/快照判序用 CD422 口径（断流出口行 5s 密集窗，孤笔不成波）——该波 5 笔摊在 16s、首 5s 窗不成波 → sbw=none → 判 low。判断层（分类）已是权威：burst 类型自带活跃度语义，act_low 门对它=矛盾门。

**实现（T244「按桶分别调门」第一步；PT82→PT83）**：activity_burst policy {} → `{factorCheckArmExempt: ['act_low'], actFront: 'pass'}`——差集撤 act_low 臂 + AF3 直通（AF 判档对 burst 类型同样矛盾）；其余臂照拦。配套修 `filterArmsByClass`：act 族 reason 同过差集（此前 actLevel 直出 reason 不经 `_fx`——T225 修只覆盖 pvp/tail/famous 三族，差集对 act_low 无效）；撤除后链序让位——**pvp_no_big_participation 接棒拦「无像样买家的 burst」**（0xc4b0086f P1 将改由 pvp 拦，不是全豁）。high/mid 不动（policy 仍 {}——用户只点 burst；0.99/0.49 线天然与 low 判档互斥，出现矛盾再调）。

**单测**：`_test_gate_layer.cjs` C4g/C4g2/C4h（差集撤 act 臂+让位接棒+AF 直通；穷举对拍 51680 组含新 policy 全过）；`_test_point_type_router.cjs` H1/H2（PT83+burst policy 形状）。

**余留**：引擎 A/B 未跑（用户裁定先不回测——直接进损失票漏面分析轮）；activity_high/mid 是否同调待观察；pvp 接棒对 burst 桶的拦截面待下一轮数据。


## T255 steady 再激活 fam_holding 臂（2026-11-28 用户裁定「把 fam_holding 加入到拦截吧，这个从道理上也说的通，先不用测试」）

**来路**：T253b 落成后用户指令「再做一轮因子以及门控的分析，还有没有损失票，撞上了比较多的门控，但是没有打开激活，或者通过哪个因子能过滤掉的」——漏面分析（tmp-t254-leak-analysis.cjs，182 跑，新码 run e31818cf 440 票）：损失票确实大量撞上 steady 未激活的门，但**逐门核算省/误伤几乎全部为负**（af_act_level 省 87 票 −3.03B vs 误伤 131 票 +6.44B；pvp −1.00 vs +2.60；holder_scatter −0.98 vs +1.62；act_dust −0.77 vs +1.03；act_near_dead −0.58 vs +1.24；even_split_crew −0.78 vs +0.82）——steady 全豁不是漏，赢票同样大面积撞这些门。**唯一净正候选=fam_holding**：损失 13 票 −0.576 vs 误伤 2 票 +0.287（87% 精度，净 +0.29）；fam_harvest 10 票 −0.25 vs 5 票 +0.28 微负不加入。

**实现（PT83→PT84）**：steady `factorCheckArmActivate` += `fam_holding_thin`/`fam_holding_dumping`（判据=自卖比<0.7 ∧（总买<3B ∨ chg30<−15%）——famous 在场但盘薄/砸落）。语义=「famous 背书盘薄=纯跟风无资金承接」的 steady 票几乎全是输家。用户裁定先不用引擎 A/B。

**配套分析结论（用户裁定「请分析一下吧」，未落地）**：①holderTrend 负斜率（入场持有者流失）——fire 快照四分位 Q1（−0.35~−0.01）76 损失票 −3.26B，桶合计 −1.76B；阈值待线扫描 ②bundleClusterHoldCircPct/top2HolderCircPct 高位桶（37.9+/46.3+）79/78 损失票——用户裁定「控制极端值都有意义，阈值高一些防误伤」，待线扫描。

**单测**：gate_layer C4a/C4d/D6b（armed 激活集=fam_holding+wash）+router F1/H1/G8+smoke I7（激活 3/55）。

## T256 参与结构三臂（持有者趋势流失 + 捆绑簇/前二极端集中；2026-11-28 用户裁定「slope ≤ −0.05 跟 ratio ≤ −25 结合用如何？然后再加 bundle ≥ 70 以及 top2 ≥ 80 吧」→「top2 ≥ 70 吧」+「看起来 top2 ≥ 70 误伤也不大」）

**来路**：T255 漏面分析的第二问「通过哪个因子能过滤掉的」——440 票 fire 快照分度扫描（tmp-t254-threshold-scan.cjs，182）发现三族强负信号：①**holderTrend 负斜率**（入场时持有者正在流失——「持有者在流失，价格的涨幅就没了意义」用户原话；d1 桶 44 票 40 损失）②捆绑簇持筹高位 ③前二持仓高位（「控制极端值都有意义，不过可以控制的阈值高一些防止误伤」）。

**线扫描**（fire 点粗筛）：slope≤−0.05 单线 47 票 4 赢 / ratio≤−25 单线 54 票 3 赢——**联立 AND 后 44 票仅 2 赢碎肉（+0.013）**、损失 42（−2.071）、净 −2.058（拦≈+2.06B）；bundle≥70 = 19 票 18 损失 1 赢(0)、拦≈+0.96B 零实质误伤；top2 用户改口 80→70 = 38 票 36 损失 2 赢（+0.077）、拦≈+1.67B。三线并集 47 票/44 损失（含 3 赢碎肉合计 +0.013）。两族互补：趋势族并集 60 损失票 ∪ 集中度族并集 43、集中度独有 12 票。

**实现（FP49→FP50；PT84→PT85）**：三臂进**常规臂链**（'all' 类型照拦；链序末位=宽形状臂让位具体臂；不进 CHEAT_CLASS——cheatOnly 类型让位）+ steady `factorCheckArmActivate` 追加三码（armed 激活）。判据：`holder_trend_loss`=slope≤−0.05 ∧ growthRatio≤−25 联立（双负才拦；单线误伤面大）；`bundle_extreme`=bundleClusterHoldCircPct≥70；`top2_extreme`=top2HolderCircPct≥70。键源=fire 因子表透传（holderTrendSlope/holderTrendGrowthRatio/bundleClusterHoldCircPct/top2HolderCircPct，零取数）；null 缺证据 fail-open 不拦。类别=参与结构（新三臂归「有没有像样的买家和主力」）。门行恒算展示。

**单测**：`_test_wash_wallet_arm.cjs` C+ 段（联立真值表：恰值双真/单真不拦/null fail-open/全链命中）；gate_layer C4a/C4d/D6b（steady 激活集 6 门）；router F1/H1/G8（PT85）；镜像 A2/A3 对锁（参与结构 6 门）。

**引擎 A/B（182 跑，t256-participation-arms=d7c4878f vs wash 版 e31818cf vs 原始基线 bt-v350）**：全链 **466→440→416 票、胜率 48.9→50.0→51.4%、+8.3267→+8.6859→+9.0970B、收益率 8.93→9.87→10.93%**——本批（fam_holding+三臂）Δ **+0.4111B / +1.06pt / 胜率 +1.4pt**。被洗 25 票（wash 版口径）：负票避免 ≈ +0.686B、正票误伤 6 张 ≈ +0.420B、净 ≈ +0.266B（余量=换点买入+级联）。**⚠最大误伤 0xb2ada41a +0.2555 = T255 的 fam_holding_thin 杀的**（自卖比 0、总买 2.2875B < 3B 线 → 判薄盘——但 famous 2.29B 在场其实是重仓背书非薄盘；fire 点扫描时误伤预估 2 票 +0.287，引擎实跑 6 张 +0.42B——fire 点扫描 vs 引擎 A/B 的固有差距，纪律「门效果必须引擎 A/B」再实证）。fam_holding_thin 3B 线是否收紧（如 2.5B/2B）待用户裁定。三臂门行零漏（executed 信号命中 0=全拦）；拒因被链序首臂认领（fam 63 信号/40 票认领最多）——真命中面以门行为准。

**T255 修正（2026-11-28 用户裁定「行，修吧」+「修了后也先不用再回测了」；FP50→FP51）**：fam_holding_thin 总买线 **3→2B**——命中面扫描：[2,2.5) 桶 4 票（3 损失 −0.156 / 1 赢 +0.256=0xb2ada41a）豁免后净 +0.099；[1.5,2) 桶 8 票全损失保持拦；[2.5,3) 2 损失保持拦。2.29B famous 重仓背书（自卖比 0）不再判薄盘。不回测（用户裁定）。

**余留（待裁定）**：'all' 类型误伤面按类型拆分验证；slope/ratio 单线否证（联立已定）。

## T257 下跌趋势确认卖腿（2026-11-28 用户提案「把识别上涨趋势的经验用到卖出侧……下跌趋势确认后，如果价格处于低位，就要卖出……暂时仅用于上涨趋势这一个 pointType。这也符合这一臂的特点，一旦失去上涨趋势，就是应该立即卖掉的」+ 裁定「并且这个卖出臂，不受 famous/聪明钱 买入影响」）

**背景**：卖出侧现状=断流卖腿+最后止损兜底，「好多票卖的太晚」——上涨趋势认知（T245 七键）已有成熟镜像原料：把「趋势确认」概念翻转到下跌方向，在趋势丧失的早期（而非断流/深亏）离场。

**FA 下跌趋势认知两键（上涨腿镜像；T245 zigzag 同源零新状态）**：`fallLegSec`=当前下跌腿已持续秒数（下跌中=最近确认高点起算；上涨中=0 有证据零值；未定向整体下跌=序列最高点起算；未定向整体不涨=null 缺证据 fail-closed）；`fallLegDepthPct`=自腿起点（确认高点）累计跌幅 %（正数；无腿 null）。与 rise 腿互斥同刻取一。FactorBuilder 白名单 +2 落库。

**包卖腿 trendLostSell（v67，priority 1=stall 保命腿之后、做市破位同级；cards all；bypassDebounce=true）**：
`boughtByPointType == 'steady_trend_climb' AND fallLegSec >= 15 AND fallLegDepthPct >= 8 AND (profitPercent <= 0 OR currentVsLaunchPct <= 10)`
- bpt=steady 专属（写一次键；其它类型持仓恒 false 惰性零影响——「暂时仅用于上涨趋势这一个 pointType」）
- 下跌趋势确认=时长 ≥15s（T247 riseLegSec 同线镜像）∧ 深度 ≥8%（TREND_SWING_PCT=5 确认摆动后的二次确认）
- 低位/持平/亏损双锚：pp≤0（fire 价口径）∨ curVs≤10（低位兜底——profit 锚缺失仍可触发）
- 15s/8%/10 三线为初值（镜像族+低位锚），线值待引擎 A/B 后按数据收紧

**factorSellFilter T257 豁免签名**（用户裁定「不受 famous/聪明钱 买入影响」）：触发腿 condition 引用 fallLegSec → famousHold/smartHold 状态臂不拦（famous 180s 内大买/在场持仓都不能留住已死趋势）；machineHold/recoveryHold/pumpArmHold 不受豁免（裁定范围=famous+smart）；info 留痕 `downtrendJurisdiction`；签名走 legConditionText 双形状兼容（AST/条件文本）。

**T257b 全腿豁免（2026-11-29 用户裁定 B「趋势确认时全腿豁免」，案源 c859cf6c 0x1ecae339…7777）**：P11 峰值回撤保护腿 10:37:26 pp=-10.6 触发卖出，被 smartHold 拦（smart 9s 前在 chg5 −17% 急跌中抄底=接飞刀；此时 fallLegSec=9 未到 15s 线，P11 又无 fallLegSec 签名 → `downtrendJurisdiction:false`）；8s 后 trendLostSell 达标（fallSec 17/depth 23.2%）成交，但 pp 已 −22.8——晚卖 8s 多亏 12pp。用户裁定：趋势确认（fallLegSec≥15 ∧ fallLegDepthPct≥12，与包内腿同线）∧ 亏损段（pp≤0）→ **无签名腿（峰值保护/止损域等）的 famous/smart 状态臂同样不拦**——「下跌趋势确认的亏损票，smart/famous 的买入（含接飞刀）不为卖出背书」。null fail-closed 于豁免（fall 键/pp 缺席照拦）；腿签名豁免与 pp 无关照旧；machine/recovery/pump 照拦。info 留痕 +`downtrendConfirmedExempt`/`fallLegSec`/`fallLegDepthPct` 三键。⚠本豁免救不了 10:37:26 那一笔本身（拦截时 fallSec=9<15）——覆盖的是「趋势已确认但触发腿无签名」的形状。线值常量 `DOWNTREND_CONFIRM_SEC/DEPTH_PCT` 在 factor-sell-filter.js，与包内 trendLostSell 线须同改。

**单测**：`_test_uptrend_cognition_factors.cjs` D 段（下跌中/上涨中/dir=0 整体下跌早期/浅回撤不成腿/点数不足/探针白名单）；`_test_factor_sell_filter.cjs` T257a~e（豁免放行/无签名对照照拦/machine·recovery 不受豁免/AST 双形状）+T257f~o（全腿豁免放行/14.9·11.9·pp+0.01 三边界照拦/pp=0 恰值豁免/null fail-closed/smart 臂+状态臂同豁免/machine·recovery 不受豁免/info 留痕/管辖外留痕）；`_test_fourmeme_fa_factors.cjs` ADDED_KEYS +2。

**引擎 A/B（t257-trendlost-sell=6328938b vs t256 版 d7c4878f）**：423 票/42.3%/+8.3413B/**9.86%** vs 416 票/51.4%/+9.0970B/10.93%——**−0.756B / −1.07pt / 胜率 −9.1pt**：15s/8% 太松，trendLostSell **210 次全成交**（近半票被卖），同票对比变差 57 票 −4.54 vs 变好 130 票 +4.21。**线扫描（fire 时刻两键×票级盈亏差）**：depth 单线 8 线净 −0.60〔8% 是正常回调噪音区〕、**12 线=甜点净 +0.74**（获益 75 次 +1.99/伤害 39 次 −1.24）、15 线 +0.54；**sec 线全负**（≥30/45/60 净 −1.45/−0.51/−0.32）——长下跌腿=赢家洗盘形状，深度才是趋势断裂判据、时间不是。**用户裁定「15s/8% 对卖出肯定是不行的」→ 修正：depth 8→12、sec 15 不动（v68）**。

**v68 引擎 A/B（t257-trendlost-v68=b50dc50e vs v67=6328938b——干净对拍：唯一变量=depth 8→12）**：**423 票持平、+8.3413→+9.5867B（Δ+1.2454B）、收益率 9.86→11.33%（+1.47pt）、胜率 42.3→43.7%（+1.4pt）**；trendLostSell 210→189 次（−21=浅回撤 8~12% 后收复的票不再误杀——线扫描外推的方向兑现，引擎级 +1.25B 大于扫描预估 +0.74：晚触发组的卖点与级联同向改善）。**全链收益率 8.93（原始基线）→ 10.93（t256）→ 11.33%（v68）**。⚠v68/v67 的 423 票与胜率口径（43.7%）对 t256（51.4%）的差异不归卖腿：T255 fam 2B 线解禁 43 张低胜率票稀释（买侧改动），卖腿净贡献以 v68-vs-v67 的 +1.25B 为准。

**余留**：curVs≤10 与 pp≤0 重叠面（低位臂实质是 profit 锚缺失兜底）；15s/12 线是否再细调（depth 12→15 档扫描 +0.54 备查）；recoveryHold 是否也要豁免观察（用户裁定只 famous/smart）。

## T258 买入涨幅域收窄 80→70（2026-11-29 用户裁定「切」；同日 T258 重入场臂撤回案）

**来路**：用户指令「看看买入价格维度吧」（→「或者说买入涨幅维度」）——15% 目标下找买入侧空间。v68 run 423 票 buy-fire 快照价格族扫描：curVs 各桶**全净正**（28.5-33.5 +1.43 / 33.5-40 +1.72 / 40-50 +1.73 / 50-60 +1.08 / 60-70 +2.90 肥尾 / **70-80 +0.15 最弱桶**）。70-80 桶 53 票 66% 输面（35 损失 −0.594 / 18 赢 +0.742——16 张 ≤0.066 碎肉 + 2 中赢 0x0fb1542a +0.253〔用户亲点上涨趋势案源〕/0xec74ec6b +0.198）；**桶内赢/输 fire 键全无差别**（curVs/ath/chg 族/gmgn/holderTrend 全贴）——信息论边界第 N 次。chg30≥30 追高桶同理（25 输/8 赢，赢家 0x732bd519 +0.528 级肥尾）。**用户裁定「切」**：ROI 净 −0.148 知情牺牲、胜率 +（砍 66% 输面桶）。

**实现（PT85→PT87——PT86 号留档未使用；包 v68→v69）**：steady 判据 `curVs ≤ 80 → ≤ 70`（注册表+包 p19 腿条件**同改**保持判据对齐，T247 铁律）。

**同日撤回案（重要教训）**：T258 重入场臂（sinceEntryNetBuyRatio<0）当日提出当日撤回——用户质疑「是不是买入后才有的？」完全正确：sinceEntry/peak/position 族为**持仓期键**（未持仓 null；首买 fire 恒 null；清仓归 null）。且当日扫描被**卖信号快照污染**（executed 列 bug 使部分买入行被跳过→快照落到卖信号=持仓期值，「93 票全损失零误伤」=「卖出时本仓净卖主导」的循环论证）。**分析工具铁律：票级 fire 因子扫描必须只取买入信号快照（reason 含买入 ∧ metadata.execution_status=='executed'）**。修正重扫后买侧 fire 因子零候选（今天的门已把可分维度挖尽；gmgn 高桶全净正；漏门 2 条）。

**引擎 A/B（t258-curvs70=65451881 vs v68 b50dc50e——干净对拍：唯一变量=域上界 80→70）**：**423→378 票、+9.5867→+9.7773B（Δ+0.1906B）、收益率 11.33→12.93%（+1.60pt）、胜率 43.7→46.0%（+2.3pt）、交易 977→876**——**fire 点扫描（−0.148 净负）预测方向翻反**：切桶释放的资金/时点级联整体为正（扫描只算桶内票终态、算不到资金再配置与级联交互——「引擎 A/B 是终判」纪律再实证）。全链收益率 **8.93→9.87→10.93→11.33→12.93%**。

**余留**：15% 目标（12.93 距 15 剩 ~2pt——「买得更少」腿条件整体收紧 / w1003 全局窗验证 / 接受平台）；70-80 桶右尾赢家（0x0fb1542a +0.253）牺牲已知情。

## T259 止损线 −40→−30 + 卖点评估 + w1003 全局窗验证（2026-11-29 自主研究，用户离席授权「持续的研究一段时间」）

**止损线扫描**（wss_price_ticks 重建 378 票持仓期最大浮亏 × 最终盈亏）：dd[−40,−30) 桶 22 票 **21 终亏 −0.654 / 仅 1 收复 +0.063**（−30 截断正期望）；−25 太浅（误杀面含 +0.627 大收复）；dd≤−40 仅 1 票（现行 −40 已把深亏截完）。**落地 −30（包 v70）**。**引擎 A/B（t259-stop30=4e4d7332 vs v69 65451881）=逐位相同（378 票/46.0%/+9.7773B/12.93%）**——本集合窗零作用面：trendLostSell（pp≤0）与 stall 断流腿在 profitPercent 触 −30 前已清仓（dd 扫描量价格回撤、卖决策走更早的腿）。**保留 −30**（非 steady 仓/其它窗口的保护，w1003 验证见分晓）。

**trendLostSell 卖点评估**（v69 156 笔执行 × fwd 5/10min 价格）：**73.5%/76.6% 卖对**（fwd 中位 −9.9%/−12.9%）；~12-15% 卖后 +20% 反弹（反弹组 vs 卖对组 fire 键无强分离——fallLegSec 51 vs 35、pp −5.5 vs −8.2 高度重叠，不修，防过拟合）。

**买腿盈亏扫描**（v69）：P19 买 345/378 票（91% 主导）——腿级无额外损失集中面；「买得更少」在 P19 上已到 T247~T258 门链极限。

**入场反应扫描（自主研究继续）**：v69 378 票入场后 30s/60s 价格反应 × 最终盈亏——**入场后 30s 跌 ≥10% 的票 34/34 全损失 −1.154B 零赢；60s 跌 ≥10% 60 票 57 损失 −1.702B（95%）/3 赢 +0.29**。「买完立刻崩=接错刀」——现行卖侧最早动作 trendLostSell（fall 确认 15s+12%）太慢。**落地新卖腿 entryCrashExit（包 v71）：`realHoldDuration <= 60 AND profitPercent <= -10` 全清（priority 0 保命级/bypassDebounce）**；factorSellFilter 豁免签名（condition 含 'realHoldDuration <= 60' → famous/smart 不拦——形态死亡同 T257 哲学；machine/recovery/pump 照拦）；单测 T259a~d。⚠w1003 窗口含 symbol>100 字符的垃圾票致 23 行信号插入失败（~1% 丢弃，留档）。

**entryCrashExit 引擎 A/B（t259-entrycrash=a7355156 v71 vs v69）**：378 票/44.4%/+9.7095B/12.84% vs 378 票/46.0%/+9.7773B/12.93%——**净 −0.0678B、胜率 −1.6pt，负收益撤回（92dba5ed，包 v72=v70 内容）**。扫描预测（60s −10% 57/60 终亏）与引擎相悖：①与 trendLostSell（pp≤0 一两分钟内同卖）高度重叠，边际只是提前几十秒；②fire 价锚 vs tick 价锚差异致实际触发集≠扫描桶；③3 张收复票 +0.29 被误杀。教训重申：**fire 点扫描只可粗筛，引擎 A/B 才是最终裁决**（连续第三例：curVs70 预测 −0.148 实 +0.19、entryCrash 预测正实负——扫描与引擎之间隔着 fire/exec 价差+腿间重叠+debounce 时序）。止损 −30 保留（集合窗零作用面无害）。

**T259e top2_extreme 臂退役（FP57/PT90，2026-11-29 用户裁定「撤吧」）**：
**当前态回测收官（t259d-verify=6e064849，合并 main〔含并行会话 T260 卖出链路/T261 市值分档/T262 卖腿清理〕+ 库 v76 包）**：389 票/48.1%/+10.5925B/**13.62%** vs 基线 383/46.48/+10.3017B/13.45% vs r4 382/46.6/+10.3716B/13.58%——Δ（r4→verify）+0.22B/+1.5pt/+7 票大部分归并行会话卖出侧（其 T261 自报 13.58→13.65% 一致）；本侧 T259d 修正（top1/top2 键零消费者=纯观察键变化）与 top2 撤臂（本窗零覆盖）引擎行为贡献≈0——**修正/撤臂零回归验证通过**。用户裁定 A：接受合并态，13.62% 为当前系统回测基准。T259d 预留修正改变了 top2 键输入分布——修正后双窗全档净正：集合窗 [60,70) 20 票 65% 胜率 +0.207 / **[70,80) 18 票 67% 胜率 +0.587** / ≥80 1 票 −0.025；w1003 窗 [60,70) 58 票 +2.628 / **[70,80) 34 票 +0.789** / **≥80 21 票 57% 胜率 +1.262**——现行 70 线正好坐进两个正桶，任何线（含 ≥85：w1003 净 +0.50 仍正）都调不出负桶。高浓度区极端双峰：top2≥85 内最大赢家 1a08 +0.525（top2=99.0）/1b55 +0.159（90.3）/5a6e +0.100（85.4）与 rug 输家 d896 −0.112（88.1）/b9d9 −0.091（86.5）共存——庄家主导盘 fire 时刻不可分（与 top1 同款结论；top1 轴同裁定不上线——[50,60) 微负桶 14 票量小、[60,70) 12 票 67% 胜率 +0.515 强正、AGI 8467 级赢家扎堆高浓度区）。当年 T256 top2≥70 校准（38 票 36 损）=未修正口径+bt-v349 单窗 fire 点扫描，修正+双窗后证据不再成立。**落刀**：armTop2Extreme/常量/门行/链挂点/导出整链删除；steady factorCheckArmActivate 撤出 top2_extreme；FACTOR_GATE_CATEGORY_BY_ID+web 镜像保留键（历史行归类）；top2HolderCircPct FA 键保留=观察键。单测：wash C+2 断言 armTop2Extreme===undefined 反证整链删除。

**T259d creator 预留筹码修正（2026-11-29 用户指令「通过修正，进一步修正 top1 持仓的因子」——案源 0x6e128724/0x72875527）**：两票均被 fire 时刻 top1 单笔砸盘砸死（fire+38s/65s 砸 0.738B/0.782B=fire 后总卖 58%/56%，价格 −29%/−35%）；6e1287 的 top1=creator 本人（自买 0.356B 造势后把预留筹码一并砸出），7287 的 top1=白手套（creator 在**创建交易内**即全额转出 8.10% 预留给 0x4665）。**口径根因**：creator 预 mint 无 buy tick 不进 _walletNetTokens——FA top1 29.2%/43.6% vs 真实 43.7%/61.3%（7287 白手套修正后 top2 72.3 跨 T256 70 线）。**三新轴扫描全否证**（creator 自买占比全档净正 [15,30)% 59 票 +0.932；直得份额 (6,10]% 53 票 +1.961；白手套活跃 87 票 +1.552 胜率 56%——白手套在买=庄家执行钱包在做事是赢家形状）——失败在 fire 后，信息论边界再添一例。**回填**：三窗（11-02 14:00~11-04 22:00 / 10-19 08:00~10-21 08:00 / 10-03 08:00~10-05 08:00）87,774 token 创建 tx receipt 批量解析（mint 恒 1e27=10 亿枚、creator 直得 0~15.5%、白手套=创建 tx 内 ≥80% 直得转出收款方）→ 落 wss_events payload（creatorReserveRaw/creatorReserveTransferTo）。**修正实现**：FA registerToken 存预留键+白手套标签；buildFactorMap 把预留并入账本（白手套在场加给白手套、否则 creator；与池内净买合并同一钱包条目），_circDen 同加保持 T91a ≤100 不变量，supply 键同分子；无预留数据零修正逐位不变。回测三通道：窗口通道 mapper 映射（token-create-meta 七键→九键）/源实验·Case 通道 _mergeCreatorReserveMeta 批量补键（.in ≤100；键为创建时刻不可变事实合并稳定）。⚠live 采集 receipt 拉取未接（缺键=零修正）；⚠T256 top2 70 线校准于未修正数据——修正后预留票 top2 上移（7287 类形状新过线），重校准待 A/B。单测 `_test_creator_reserve_holding.cjs` 9 断言（合并数学精确值/白手套归口/无数据逐位不变/合成条目/≤100/大小写/源码口径）。

**T259b 空窗分界形状门（2026-11-29 用户三步裁定「只看买入多然后空窗后买入少」+「空窗要足够大……至少一分钟」+「以空窗为分界，前买多后买少」→「落 45s/75%/1.5×」→ 改裁「落为因子过滤门，不是落到因子表达式里头」→ 终裁「收紧到 ab53 形状」）**：语义=「前期上涨后停滞、后期微涨突破到买点：临近买点已无动量、涨幅主体在前期、盘面异常」。判据=`legMaxGapSec >= 45 ∧ legGapRatioPct >= 75 ∧ legPrePostBuyRatioPct > 150`（腿内最大块间空窗秒/占腿时长%/前段买额÷后段买额×100；null fail-open 不拦；比值键=FA 预计算——ConditionEvaluator 无算术，腿版首用 `pre<=post*1.5` 被括号校验拒）。FA 五键（_trendCognitionFactors 读 _blockBuyAgg 腿窗块序列；ab53 形状 96s/95%/前 1.174B 后 0.252B）。阈值网格 12 格全负但量小（max 4 票）；45/75/1.5× 命中 2 票纯损失 −0.062B 照落（只针对 steady 臂）。**落位**：首版落包腿尾子句（v73）；A/B 首跑 failed=相邻块同时间戳（BSC 同秒多块）→ 最大间隔 0 → gapIdx=-1 越界（守卫 `gapIdx>=1` 才算前/后段+单测 A4 锁现场）；**用户改裁落因子过滤门（FP55/PT89，包 v74）**——新增臂 `gap_split_shape`（点位形态类）显式激活臂（ACTIVATION_ONLY_ARM_CODES），steady policy factorCheckArmActivate 唯一激活方（split_buy 同款「只针对持续上涨臂」），包腿子句撤出、web 分类镜像 gap_split→entry；FA 五键保留（fire 因子表透传零取数）。单测 `_test_leg_gap_split_shape.cjs` 13 断言（FA 写点/臂边界/null fail-open/留痕键/包腿不含子句/steady 唯一激活方）。

**引擎 A/B 反证与终裁（同日）**：腿版（v73）A/B 拦 4 票 Δ −0.2105B；门层版（v74）拦 7 票 **Δ −0.3659B / −0.24pt**（376 票/46.5%/+9.9358B/13.21% vs 基线 383/46.48/+10.3017B/13.45%——门层版被拦信号烧触发预算不再重试，结构性更严）。7 票全貌（fire 时刻 FA 实测）：省面 ab53 −0.060（96s/94.86/rr 465.38）/202a −0.029（89/89.7/313）/94fd −0.002（55/91.4/156）/d4f5 −0.002（52/76.3/185）vs 误伤 150d **+0.266**（53/81.3/252）/7ceb **+0.189**（134/82.6/170）/04ca +0.014（71/86.4/319）——**三轴全交错不可分**，逐票试线（60s 线 −0.11/rr≥300 −0.08）唯一净正=只拦 ab53。**用户终裁「收紧到 ab53 形状」→ FP56：95s/90%/4×**（⚠权威快照 ratio=94.86<95，用户初选 95 线会把案源本尊放走，落 90；gap 96 与 95 线差 1s=历史跨度不受 fire 漂移影响；P19 fpRetry=0 被拦即终态无重评放行）。**引擎 A/B（t259b-gapshape-r4=215298e0 vs 基线 e0ae0f64）：382 票/46.6%/+10.3716B/13.58% vs 383/46.48/+10.3017B/13.45%——Δ +0.0698B / +0.13pt / 胜率 +0.12pt，只拦 ab53 一张（execution_reason=factor_gate_gap_split_shape），净正兑现**。FA 五键保留=观察键（null 放行零副作用）。

**T259b 拆单撑盘带臂 split_buy_mid（FP53/PT88，引擎 A/B 兑现——今日七线第一条正信号）**：90s 窗内单钱包买笔 ≥3 的钱包合计买额占窗内买额 [15,30) → 拒（「有机器式拆单买盘、无压倒性主力」；ASSET 28.6% 案；<15 噪音/≥30 强庄吸筹正形状刻意不拦）。信号来源=GMGN 捆绑研究第七线（连续买入判捆绑）唯一跨窗存活：w90×[15,30) 双窗一致净负 26 票 20 损 −0.399B。**引擎 A/B（t259b-splitbuy=40e47caa vs wash-w6 基线 90c1a6ef）**：382 票/46.6%/+10.2698B/**13.44%** vs 395 票/45.6%/+10.0085B/12.67%——**净额 +0.2613B（扫描预测 +0.126 的一倍，量纲效应正面：被拦票资金不部署）、胜率 +1.0pt、ROI +0.77pt，集合窗历史新高 13.44%**。实现：FA 三键（_activityEvents 第二遍零额外取数）/FP53 臂 activation-only（wash 同款）/steady 激活（PT88）/前端镜像+v=431/单测 19+冒烟 62。

**w1003 全局窗验证（t259b-splitbuy-w1003=21d1682b vs e5663a32 基线）**：388 票/42.3%/+15.9936B/**20.72%** vs 391 票/41.9%/+15.1105B/19.32%——**净额 +0.8831B、胜率 +0.4pt、ROI +1.40pt**。拆单臂双窗齐兑现（集合窗 +0.26B/+0.77pt、w1003 +0.88B/+1.40pt；w1003 Δ 含 wash w6 释放面）。**ROI 链条：集合窗 13.44%、w1003 窗 20.72% 双历史新高**。

**T259b T249 块链跨 prune 清零修复（bd7c7995，0xab53f52e 案，决策级缺陷修复）**：开盘 4 块入链 → 112min 静默 → P17 prune 清 token state → 复流重注册块链/计数清零——引擎快照 tradedBlkCount=5/blk5=null，FA 重放同数据应有 9 块 blk5=51.14（faPruned=4048 实证 prune 高频）。修复=模块级 Map 跨 prune 存活（registerToken 回填+写点同步计数）。**A/B（c859cf6c vs e0ae0f64）= 逐位一致零行为变化**（集合窗无票因残缺链改判；T249/T250 校准未被污染）。0xab53f52e 修后仍买（c5=51 触发 T250 上端检查但 bc≈37<60——101s +39% 摊 5 块、块集中度不高，现有门形状覆盖不到「块少匀速快拉」票，知情留档）。单测 `_test_traded_block_prune_survival.cjs` 6 断言（含事故现场反证）。

**T259b 买支撑轴否证（2026-11-29 用户裁定「卖之后一定会有买入否则怎么可能有上涨」）**：腿内第一笔买距 fire 分桶——「买支撑=0（首买即 fire）」5 票净 +0.375（1 损 4 赢，含 AGI 898af40e +0.322/8467 +0.074——T246 校准「理论上是后续可能买入」同款形状）；1-30s 49 票 +1.299/30-100s 138 票 +6.296/≥100s 173 票 +2.268 全正。「腿内须有先于 fire 的买支撑」不可立法。ab53 案十五条轴全收官：集合窗全部无净负桶、唯一负子桶 w1003 翻正。

**T259b 买支撑区间最大空窗占比轴否证（2026-11-29 用户终裁口径「maxGapRatio 换成首买到 fire 之间最大空窗的比例」）**：首笔非 dust 买（≥0.01B）到 fire 区间内最大块间空窗÷区间时长——[95,100) ab53 本桶 23 票净 +0.633（13 损 −0.19/10 赢 +0.82）、[80,95) 26 票 +0.062、全桶无负；「买支撑内部大空窗」（簇状买盘）与真实赢家同构。ab53 案十七条轴全收官。

**T259b 上涨脚语义修正实验回退 + 买支撑占比轴否证（2026-11-29 用户裁定链）**：①语义修正（riseLegSec/riseLegAmplPct 从第一笔买重锚，5bfbc004）引擎 A/B 净负：366 票/46.7%/+8.918B/12.18% vs 基线 383/46.5/10.302/13.45（−1.38B——重锚后 tc 系统性冲高、T252 旧线 85 误拦 11 张赢家 +0.80；T246 N15 拦 3 张 +0.15）；参数手调对拍包（N5/surge5/tc115）更差 374/45.7/8.693/11.62（tc 线放宽在全员口释放正确被拦票）——**回退（3ac316c8）**，语义方向留档待完整重校准。②maxGapRatio 终裁口径=腿内首笔非 dust 买（≥0.01B）距 fire 占比：≤20% 桶 30 票净 +1.051（13 损 17 赢）全桶无负——8467 型（像样买只在 fire 附近）与赢家同构。ab53 案十六条轴全收官。

**T259b 上涨脚规则否证（2026-11-29 用户裁定「上涨腿至少要有个上涨脚，明显的交易才能算涨幅的开始，至少也得是个小买入，不能是卖出」）**：8467 案（+0.074）腿起点=两笔 0.05B 小卖、238s 空窗的「卖锚假腿」——腿锚类型×pnl 扫描：**卖锚腿 199/367 票（54%）净 +6.406**（16d66818 +1.36/90269edb +0.68/d64e +0.52/f098d388 +0.37 全卖锚）；买锚腿合计 168 票 +3.81。机制=底部卖单砸出低点、买盘接手回升是上涨腿的正常结构（zigzag 摆低点天然由卖单创造）；ab53 反是买锚腿异类且输了。**「腿必须买锚」修正方向与数据相反不可立法**；8467 薄锚在 pnl 维度不构成问题。ab53 案十四条轴全收官。

**T259b 腿内最大空窗占比轴否证（2026-11-29 用户裁定「最大空窗期在上涨腿中占比呢」）**：maxGapRatio=腿内最大块间间隔÷腿时长（ab53=96s/101s≈95%）——集合窗全桶无负：≥80% 桶 25 票净 +0.648（12 损 13 赢、损失率 48%）、[95,100) ab53 本桶 5 票净 +0.149（1 损 4 赢）。无需交叉验证。ab53 案十三条轴全收官：集合窗全部无负桶、唯一负子桶 w1003 翻正——**fire 时刻链上形状与真实赢家不可分的最终结论**。

**T259b 短腿高比值子桶单窗奇效否证（2026-11-29 用户裁定「只看腿够长的票，并且在 [20,∞) 内部看看能不能拆」）**：腿≥60s∧块速/时间速比≥20x 内部拆分——集合窗腿[60,150)s 桶 14 票净 −0.076（9 损，ab53 形状本尊）；**w1003 交叉验证翻正**：同桶 17 票净 +0.571（7 损 10 赢）、比值档 [20,30)/[30,50) 同步 −0.038/−0.047→+0.478/+1.137。**单窗奇效=否证（PT70 纪律）**——十一条轴钓鱼后的小负桶，ab53 形状在 w1003 是正形状。ab53 案十二条轴全收官。

**T259b 冷寂/腿空窗/块速时间速矛盾三轴否证（2026-11-29 用户裁定链：「买入时间跨度非常长中间极长冷寂期=矛盾」+「看上涨腿的构成，时间集中度特别高」+「从交易角度极快、从时间角度极慢」）**：①gapSec 轴（全史最大交易间隔）大 gap 桶净正 +0.401；组合 gap≥30min∧窗买比≥75% 18 票净 +0.120（gap 区间与赢家交错：124min 输家 vs 124min 赢家 4f0e +0.117）；②腿内空窗占比 ≥60% 桶 18 票净 +0.318（口径缺陷：长短腿空窗语义混同——ab53 96s 空窗/101s 腿 vs 1d8c 17244s 长腿 97% 空窗 +0.054 同桶）；③**块速/时间速比**（perBlk÷perSec，腿内口径）：≥20x 桶 75 票 32 损 43 赢净 +0.364、**损失率 43% 低于全池均值**——「块快×时间慢」缝隙跳跃形状略偏赢（长腿慢票天然高比值且含赢家）。ab53 案十一条轴收官：作弊确认特征（13 钱包同块集体出货）位于 fire 后 10s，fire 时刻一切形状与真实赢家同构。

**T259b 单向块纯度轴否证（2026-11-29 用户裁定「它们出现协同的单 block 砸盘，这恐怕不太对」）**：砸盘镜像=泵波纯买单块（ab53=571/577/578/584/797 五块全纯买 111 秒零卖）——fire 前 120s 纯买单块占比 100% 桶 100 票净 **+2.276**（732bd519 +0.53/9cfb +0.45/65ae +0.43/7349 +0.16 全纯买窗口赢家）——真实快速上涨同样形成零卖单窗口，纯度与机器波同形。ab53 案八轴测试收官：涨速五轴+一人一笔+号群复用+单向块纯度全否证；**作弊确认特征（13 钱包同块集体出货）在 fire 后 10 秒，fire 时刻一切镜像与真实用户趋势同构**。

**T259b sybil 号群黑名单提案否证（2026-11-29 用户裁定「如果这些钱包是持续用的，可以放到钱包黑名单里」）**：前提成立——ab53 泵波钱包全是集合常客（1ee07 49 票/47db6 41 票/3c8b 37 票），但**高频钱包群体净正**：≥5 票 2673 钱包净负仅 223 个且亏损极小（最大 −0.187）、被买票 pnl 合计 +1519.6B；≥20 票 256 钱包净负 4 个 +397.4B。ab53 波最活跃号 1ee07 +0.538/47db6 +0.628——在别的票赚得比这张亏得多。**结论：高频复用钱包=GMGN 生态常客，拉黑=拉黑利润引擎；作弊在时序协同（111 秒内一人一笔泵+同块集体砸）不在钱包身份——信息论边界第七例（作弊信息在 fire 时刻之后的协同时序里）**。

**T259b ab53f52e 反作弊破绽盘点（2026-11-29 用户裁定「这个票从反作弊角度有没有什么破绽」）**：全链 65 行结构=开盘两钱包假对转（creator 0x44af 买 0.029 卖 0.029 + 0xe766 买 0.099 卖 0.096）→ 112min 死寂 → **27 老号一人一笔波（0.05-0.2B 窄带、全直连、画像库命中 12/14 但创建时间全 8-259 天前零新号）拉 +46% → fire 后 10 秒 13 钱包同块集体出货单块 −27%**。「一人一笔」占比轴扫描否证：100% 桶 171/369 票净 +4.300（真实散户抢筹同形——16d66818 +1.36/90269edb +0.68/f098d388 +0.37 在桶内）。**结论：该票作弊性质在 fire 时刻链上不可判定**——真正破绽（同块集体出货）是 fire 后事件；fire 时刻形状与真实用户趋势同构（用户原话「如果是用户形成的这个趋势，可能是个大的好票」）。信息论边界第七例。

**T259b 块均涨幅轴否证（2026-11-29 用户裁定「块少匀速快拉形状能搞吗」）**：perBlkRisePct=riseLegAmplPct÷腿内交易块数（0xab53f52e=9.19%/块 101s 5 块 −0.060）——分桶全正（唯一负桶 [0,1) 慢速端 −0.109）；≥4%/块 102 票净 **+3.668**（f098d388 +0.374/89e42b0b +0.288/c157dcc0 +0.155/90269edb +0.676 全在桶内）——「块少匀速快拉」与「真资金快速拉升」逐轴不可分（块数/腿长/每块涨幅全同分布）。⚠修正：0x209ed159 在现行跑 e0ae0f64 里是 −0.045 输家（「+0.169 赢家」是旧切集 bt-v346 口径）。steady 涨速维度全轴测完：时间斜率/块窗带 c5/块集中度 bc/时间集中度 tc/块均涨幅——0xab53f52e 类形状信息论边界确认，无可用新轴。

**T259b 斜率条款双改进提案否证（2026-11-29 用户提案）**：①MA60→45s：60 拒而 45 过仅 8 票 +0.024 碎肉，60 过而 45 拒 78 票净 **+3.928**（45s 噪声大把赢家踢出带）——60s 保留，horizon 损失面 8-19 票无肉；②交易块口径涨速（时间缝隙骗人提案）：blk5≥30 且时间斜率过带的 37 票净 **+0.769 正**（f098d388 +0.374/89e42b0b +0.288/c157dcc0 +0.155 在内）拦不得；案源 0xab53f52e（−0.060）tradedBlk 三键全 null（全史有交易块不足 6，chg5=chg30=6.94 冷票瞬间拉）块链键覆盖不到。**steady 斜率条款 `priceMa60SlopePct >= 5 AND <= 60` 维持原样**。

**T259b 现行最优裁定 + 浅回调砍搁置（2026-11-29 用户裁定）**：**现行最优=e0ae0f64 策略**（主包 v72 + 拆单门 FP54/PT88：383 票/46.5%/+10.3017B/13.45%）。对拍包 ab-nopullback-shallow-pb8（steady 腿追加 `(launchMaxPullbackPct <= 0 OR launchMaxPullbackPct >= 8)` 砍浅回调票）双跑：单刀 331 票/50.45%/+9.9802B/15.08%、**与拆单门叠加 324 票/50.9%/+10.0807B/15.56%**（两刀无抵消、集合窗 ROI 最高）——用户裁定「(launchMaxPullbackPct<=0 OR >=8) 也合乎道理，但是我担忧过拟合，再考虑一段时间，**先搁置它的正式并入**」。

**T259b 终裁（FP54 绝对值带 + 仅 steady 激活，用户裁定链）**：①判据从占比带 [15,30) 改为**拆单买额 [0.3,1) BNB**（用户「我觉得看买入BNB绝对值吧」+ d64e 小额占比虚高案——0.188B/38.9% 是分母小非拆单真）：双窗绝对值轴一致净负 [0.3,1)（V69 ≥0.3 12 票 10 损 −0.288 / w1003 [0.3,1) 17 票 12 损 −0.326，合计 28 票 21 损 −0.609；占比带 26 票 −0.399 更深）；**上界 1B=主力吸筹带刻意放行**（w1003 [1,∞) +0.888：a2dc +0.962/2ee9 +0.359/28ea +0.134 三赢家，用户复核过 7 票信号页——中间带阈值过拟合担忧知情留档）。②**激活范围（用户终裁「落这个门吧，只针对持续上涨趋势臂……检测上涨是不是来自单极，适合上涨趋势门，并不适合其它臂，例如做市商臂，拆分买入没有一点问题」）**：仅 steady_trend_climb 激活（显式激活臂机制 + C5a 单测扫描注册表全类型锁定）。③**引擎 A/B（t259b-splitbuy-abs=e0ae0f64 FP54 vs 40e47caa FP53）**：383 票/46.5%/+10.3017B/**13.45%** vs 382 票/46.6%/+10.2698B/13.44%——微胜 +0.03B 且机制诚实，FP54 保留；链上最终态：集合窗 13.45%、w1003 窗 20.72%。

**T259b wash 对倒线 4→6（FP52，用户裁定「净额保留吧」）**：误伤面复析（t253b-wash 30 票=19 真阳 −0.7635/11 误伤 +0.4049）网格唯一净正候选 wc≥6 → 落地（78faef92）。引擎 A/B（t259b-wash-w6=90c1a6ef vs 基线 65451881）：395 票/45.6%/+10.0085B/12.67% vs 378 票/46.0%/+9.7773B/12.93%——**净额 +0.2312B（超网格预估 +0.06：释放票未被其它臂全部接住）、ROI −0.26pt、胜率 −0.4pt**（释放 19 票部署 ~3.4B 资金、边际 ROI 6.8%<池均 12.9%）。用户裁定**保留**（净额优先）。教训：fire 点扫描只量 pnl 不量资本占用 → 第四例扫描与引擎相悖（量纲缺陷）。

**T259b GMGN bundler 信号四线否证（用户发起 ASSET 0xfdaafd34 捆绑研究）**：①token 级 trader 标签（maker_token_tags=bundler）59/60 集合票 GMGN 未收录=覆盖死（唯一有数据的 ASSET 上 fire 前 90s 窗 20 买 9 笔 bundler 钱包、信号强但无样本可评）②钱包级无 bundler 标签（wallet_stats tags 仅 ["gmgn"]）③fund_from 同窗（画像库 4780 钱包注资映射，零前视）：hitN=1 桶损失率 66% vs 48% 但全桶净正（AGI/b2ad 赢家在桶内）④同源团伙买额占比（用户假设「上涨主体由同源团伙带来→挡」）：shareCum 15-30% 唯一微弱负桶（−0.024/14 票），30%+ 桶 2/4 大赢家净 +0.351；w90 (0,15] 损失率 69% 拦=净 −0.49；⑤腿内买额占比（用户细化「在上涨腿中的买入额度占比」）：≥15% 的 43 票 18 输 −0.40 vs 25 赢 +1.98（净 +1.58），高占比全是大赢家（fa99 77.3% +0.139/b2ad 47.7% +0.256/9026 33.6% +0.676）——根因：fund_from 关联钱包大头是 GMGN 跟单用户，跟单拉盘与团伙机器盘在注资边上同形；⑥三策略拆解（用户指令「定位到具体的策略」）：S1 新钱包+注资方同场 69 命中净 +1.825 无分离；S2 注资方=creator 覆盖 1/361 不可用（creator 马甲不在 GMGN 画像库收录范围）；**S3 同庄多马甲（≥2 钱包/庄）73 命中损失率 42% 净 +3.421=正向信号**（跟单群正常参与，正相关赢面）。定位结论：GMGN 判捆绑=资金流图完整性+注资时点+注资方标签，我们库缺后两者，买入侧复刻路径关闭（六线全否证）。**根因=同源注资跟着买是 GMGN 跟单生态常态（作弊手法与正常跟单同形，与 FP41 实体豁免同构）**。四线全否证不立法；ASSET 案 GMGN 捆绑证据链（9a87←ff7c 注资同场收割/creator 在组内/开盘前 1 分钟新建钱包/同块集体清仓）留档。

**w1003 全局窗验证（t259-w1003-validate=e5663a32 vs bt-v336 基线）**：**391 票/41.9%/+15.1105B/收益率 19.32%** vs 基线 **525 票/41.7%/+15.406B/14.67%**——**收益率 +4.65pt 泛化兑现**（买得更少：391 vs 525 票、总花费大降使净额微降 −0.30B 下 ROI 大涨；胜率 41.7→41.9 持平）。今天全链（T253b~T259）在第二窗口成立。⚠23 行信号因 symbol>100 字符垃圾票插入失败（~1% 丢弃）。

**余留**：entryCrashExit 引擎 A/B（包 v71 vs v69）跑中。

## T260 卖出信号链路三层模型归位 + 卖出点位类型（SPT1）+ 卖出过滤门层（SG1）（架构案，2026-11-29 用户裁定；commit=本节所在提交）

**用户原话（模型定义）**：「我们将买入环节，基本上确定为买入触发，point Type归类以及因子门过滤三个部分。卖出这一侧，我也想理顺一下，也更改为卖出触发，基于卖出因子的卖出信号过滤两个环节。其中，卖出信号过滤，也改为门控，不同的卖出触发条件，对应着不同的门控……这样，什么时候触发卖出，什么时候可能被挡住，将非常清楚。」→ **中途改向**（否决首版「卖腿直接挂门」方案）：「如果让不同的卖出因子表达式也就是触发信号，直接挂上卖出因子门，那么卖出因子门控就成了卖出策略的一部分需要放到策略实体中。这跟我们的理念不太符合。我想，是不是也给卖出也制定一个 point Type（也就是买入跟卖出信号都有各自的 pointType），对卖出的信号进行分类，分类之后再对应不同的门控。这样的好处，一个是实现方式跟买入完全对应，第二，也更清晰，触发是触发，point Type 分类是分类，门控是门控，这三层，可以分开优化。」

**四条裁定（同日）**：① 门控配置不进策略实体——卖腿只管触发，不绑定类型、不配门；② **第一阶段纯重构·行为逐位等价**（T219 第二把尺与三条豁免原样转写，规则调整另走 A/B）；③ 初版卖出类型「最小切分四类」（桶线沿用现行管辖线 50% / +10%，不引入新线；以后按数据加桶、逐桶调门）；④ 卖出类型注册表**代码侧恒生效**（不做 `modules` 模块键——策略包零改动，避免「漏升包=静默换路径」）；实验级类型开关本轮做引擎层+克隆脚本，创建页勾选框下一轮。

**现状症结（改前）**：「哪些门对哪个卖出信号生效」没有任何配置载体，全靠 `judgeFactorSellFilter` 里的隐式判据拼出——盈亏/价格尺（pp≥50 ∨ curVs≥10）、按条件串子串认腿三种签名（泵失衡臂 / 断流腿 / 下跌趋势腿）、三条信号态豁免；且只有**被拦**才落带判据的 SELL blocked 行，**放行成交的卖信号不带任何过滤信息**。

**三层模型（现行概念口径，与买侧 T253 同构）**：① **卖出触发层**=卖腿 `condition`（策略包）→ ② **判断层**=`classifySellPointType` 用**同一份**卖出评估时刻因子表归类（`src/market-analysis/sell-point-type-router.js` `SPT1`，阶梯首匹配兜底末位：`big_profit` 大幅盈利状态 `profitPercent >= minProfitPct` / `above_launch` 已拉离发行价·未达大幅盈利 `currentVsLaunchPct >= almostLaunchPct` / `break_even_near_launch` 小幅盈利·贴近发行价〔刚回本〕`profitPercent >= 0` / `normal` 浮亏·贴近或破发；**类型 policy=本信号的门激活集**——前两类全门激活，后两类不激活 famous·聪明钱·机器三门；前两类并集=旧管辖范围，后两类=管辖外）→ ③ **卖出过滤门层**=`src/trading-engine/core/sell-gate-layer.js` `SG1`：**每个卖信号恒算全部 5 个门**（`pump_arm_hold` 泵失衡臂默认拦截 / `famous_hold` famous 在场不卖 / `smart_hold` 聪明钱在场不卖 / `machine_hold` 机器回调吸筹不卖 / `recovery_hold` 低位回涨〔买点〕不卖），门行三元组 `hit`/`activated`/`blocked`，`activated = 类型 policy 激活 ∧ 实验级开关 ∧ 触发腿特例`，不变式 `pass === !rows.some(blocked)`，结论=链序首个「激活∧命中」；**未激活的门=算了、展示、不拦** → ④ 执行（拦截=视同腿未触发，清确认窗）。

**逐位等价的转写口径**：五门判据逐条转录旧函数；旧 `factor-sell-filter.js` **一行不改**（对拍基线+配置归一化+拦截行 info 来源）。信号态豁免留判据内（T246 做市亏损形态失去 / T257b 下跌趋势确认∧亏损 → famous·聪明钱不拦；T219 famous 低价建仓止盈 → famous 不拦）；三条触发腿签名转成**门内规则**（写在门注册表、不进策略包）：T186 泵失衡默认拦=门本身；T183 泵失衡臂触发腿恒受 famous·聪明钱·机器门管（仅实验级关闭 T186 时可达）；T257 下跌趋势确认腿不被 famous·聪明钱门拦；T233 断流腿不被低位回涨门拦。后两条本质是「分类依赖触发腿」，与按因子归类不同构，故留门内——将来是否改成独立类型另案。硬出口（引擎级止损/毕业卖/cheat 清仓/burstCooldown/手工卖/回测强平）不经过门层（现状不变）。

**实现**：`sell-point-type-router.js`（与 `point-type-router.js` 逐项同形：注册表/`classifySellPointType`/`assertSellPointTypesValid`/`resolveSellPointTypeOverride`/`effectiveSellPointTypeActive`；判据阈值参数化——沿用实验级 `factorSellFilter.famousHold.minProfitPct / almostLaunchPct`，分类线=管辖线单一真相源）；`core/sell-gate-layer.js`（`resolveSellGateActivation`/`evaluateSellGateArms`/`decideSellGateLayer`/`judgeSellGateLayer`=引擎唯一入口；各配置段按缺席守卫——未激活的门也要算判据）；`AbstractTradingEngine`（`_resolveStrategyPack` 解析 `config.sellPointTypes` 覆盖+审计 `strategyResolved.sellPointTypes`；`_initFactorSellFilter` 启动防线 `assertSellPointTypesValid`；`_factorSellFilterEvaluate` **名字/签名/返回形状不变**、决策改出新核、多带 `pointType`/`gateLayer`；拦截行附 `sellPointType`+`sellGateLayer`）；两引擎四挂点把门层产物传进 `_emitSellSignal`（实时 `signal.metadata` / 回测显式白名单）；`clone --sell-point-types <default|id,…>`；路由 `GET /api/strategy-library/sell-point-types`；信号页卖信号块三层流水线+⓪类型卡+「🛡 卖出过滤门」卡（成交与被拦同样渲染；历史行无该段保持原渲染；硬出口标「不经过」；`?v=432`）。

**包装层两条硬约束（既有单测以裸对象调用 `_factorSellFilterEvaluate`）**：放行路径零日志（G5/G6 锁日志条数）；不得新增对 `this` 其它方法或 `logger.error` 的调用——故分类放在 `judgeSellGateLayer` 内，引擎只传 `this._sellPointTypeActiveById`。`_test_manual_trade_queue.cjs` 对 `_emitSellSignal` 签名的字面锁改前缀匹配（该单测基线即中止于此锁之前，见存量问题 6）。

**等价性与验证**：
- **新旧逐位对拍**：核心键全交叉 201,600 帧 + 种子随机 400,000 帧（18 配置变体〔阈值覆盖/各臂开关/缺段〕× 13 腿变体〔null/字符串/AST 带与不带 conditionText/泵失衡/断流/下跌趋势/伪签名〕；拦截帧 159,781 = 39.9%，五类 rule 全出现）`blocked`+`rule` **零分歧**；旧 271 断言在「决策来源=新核」下重放全绿（354 次判定零分歧）；不变式 300,000 帧随机 policy（`pass===!some(blocked)`、`blocked===hit∧activated`、policy 只改 activated 不改 hit）。**对拍「抓得住」反证**：注入「machine_hold 命中时误放行」28,911 次 → 对拍报出 28,911 次分歧。
- **行为级端到端**：两引擎真跑「评估 → 门层 → `_emitSellSignal` → 落库 metadata」四形态（被拦清确认窗 / 放行带门层 / 硬出口不留段 / 卖出过滤未启用不留段）。
- **真实浏览器**（Chrome headless + CDP，夹具=真实后端产物）：被拦 / 刚回本「命中·未激活」/ T246 豁免 / 硬出口四形态渲染核对；修两处桩 DOM 看不出的问题——门行值列整串塞一列折成六七行（→ 按「 · 」拆 chip + 列宽四成）；汇总「命中 0」而表内有豁免行（→ 汇总单列豁免数）；门层留痕在场时不按硬出口展示（优先级锁）。
- **单测**：`_test_sell_point_type_router.cjs` 43/0；`_test_sell_gate_layer.cjs` 60/0（A 注册表 / B 穷举对拍 / C 旧断言重放 / D 不变式 / E 现场反证 / F 包装层 / G 接线源码锁 / H 行为级端到端）；`_test_stall_sell_leg.cjs` 70→71（F8d 手构 res 零污染）；`_test_clone_experiment.cjs` 62→73（M 段）；冒烟 `tmp-signals-sell-gate-smoke.cjs` 26/0。回归 25 个相关单测对拍干净 HEAD worktree **无新增红**（`_test_stop_loss_rules` 1 红、`tmp-signals-five-layer-smoke` 4 红、`_test_manual_trade_queue` 中止=既有基线）。
- **引擎 A/B（182，2026-11-29 用户指定基线 `215298e0` t259b-gapshape-r4——跑在 `c6e67904`，与 `03efe022` 之间除本案只有一个纯台账提交，两臂唯一代码差异=T260）**：新臂 `8c821bfc` t260-sell3l-parity-2152（同包 trading-standard-v1 **v74**、同 case 集合 `090d2d6d`、`signalGateReal`、卖出过滤启用）——**382 票 / 胜率 46.60% / ROI 13.58%（13.5753%）/ 净额 +10.3716B**，与基线完全相同（winRate / bnbChange / totalReturn 双精度逐位相等）；**成交 885 笔逐笔一致**（多重集零差异：代币/方向/数量/价格/虚拟时刻/metadata，成交→信号关联一致）；**SELL 被拦行 222 行按 (token×腿×原因) 计数一致**、本对连时刻也一致（smart_hold 102 / famous_hold 91 / pump_arm_hold 29）；票级对账 `tmp-ab-compare.cjs` 共同票盈亏变化全空。新臂留痕自洽：725 行卖信号中 723 行带门层（2 行=硬出口毕业卖），不自洽 0 行；卖出点位类型分布 big_profit 205（拦 124）/ above_launch 505（拦 98）/ normal 13 / 刚回本 0。
- **信号留痕的 11 行差异=运行间固有抖动（对照实验定性，非 T260）**：基线 vs 新臂有 11 行卖信号 metadata 不同，全是持仓锚派生因子（`trendFactors.buyPriceBnb / entryMarketCap / peakProfitPct / profitPercent / sinceEntryBuyBnb / sinceEntryNetBuyRatio`，Koala / BNB领头羊 / 二郎 / BSI / Aline 五票）。**用旧代码把基线原样复跑一臂（`5535bd17` t260-sell3l-baserep-2152，主树 `c6e67904`）**：旧 vs 旧成交同样 885 笔逐笔一致，信号 metadata 却差异 **15 行**（同一族且比新旧之间的 11 行更多；另含躺赢CZ 首条拦截行时刻 15:00:31→15:00:25——T253 记过的 fpRetry 救回票现象）；复跑 vs 新臂只差 6 行；三方对照：Koala / BNB领头羊 / 二郎 / Aline 四票=「复跑与新臂一致、基线独自不同」，BSI 与 ME=「基线与新臂一致、复跑不同」。结论：这 11 行落在旧代码自身复跑的噪声底之内。**三臂成交两两逐笔一致、被拦行两两计数一致——重构逐位等价成立。**

**余留**：创建页「卖出类型激活」勾选框（下一轮）；卖出类型加桶（先扫历史卖信号浮盈/价格分布再提案）；三条触发腿特例是否改成独立类型另案；T219 第二把尺是否收敛为纯「盈利期」=停用 `above_launch` 类型做 A/B（杠杆已就位）；回测信号留痕运行间抖动是否修（存量问题 7）。182 主树已快进 `03efe022`（单测绿）；当前无实验在跑，后续启动的实验自动走新链路。

**顺带核实的存量问题（本案未改动，是否另案由用户裁定；第 7 项为对拍对照实验的副产物）**：
1. **burstCooldown 回归**（T233 P2 清理 `0c748efd` 连带删除）：实时/虚拟引擎 `this._burstCooldown` 只被读、从未赋值（仅 `BacktestEngine.js:876` 赋值）→ 包里加回 `burstCooldown` 在实时侧静默不生效；回测 `BacktestEngine.js:1869` 仍调用已不存在的 `_scanBurstCooldown` → 带该段的包回测首个 tick 即 TypeError。现因主包不带该段而休眠——**恢复 T189 前必须先修**。
2. **`stalledScanAfterSec` 白名单漏透传**：两引擎从已装载策略对象读该键（`FourMemeWssTradingEngine.js` / `BacktestEngine.js` 断流驱动段），两份腿字段白名单都没透传 → 恒落缺省 45s（包内恰为 45，暂无影响）。
3. **前端旧拦截明细按证据键猜臂**：持久化的 `metadata.factorSellFilter` 没有 `rule`，`fsf.rule` 分支恒不中——新行由「🛡 卖出过滤门」卡接手，历史行维持现状。
4. **主包 peak-protect 腿为 v1 bypass 形状**：T185（11-18）把库条目 peak-protect-exit 改成 v2「bypass=false 走 3.5s+5tick 确认窗」，但 T202 迁包（`7074af18`，11-20）带进主包的是 v1 `bypassDebounce:true`（部署脚本腿描述仍写「v1…bypass 立即全清不等确认窗」）——T185 的确认窗在主包未生效；以哪边为准待裁定（涉及交易行为，未动）。
5. **`docs/当前最优买卖策略.md` 卖腿表漂移（已随本案对齐）**：16 条→22 条；止损线 −40→−30（T259）；断流双臂 / 做市形态破位 / 下跌趋势确认四腿补入；P7 趋势化、拱形腿 chg 门与 X≥60s、pump 腿 `sinceEntryBuyBnb >= 1` 等条件补全；peak-protect 腿 bypass 形状出入如实注记。
6. **`_test_manual_trade_queue.cjs` 基线中止**：「终态 success」断言失败后 `:357` TypeError（干净 HEAD 同样失败）——其 11.8 段对 `_emitSellSignal` 签名的字面锁因此执行不到；本案已把该锁改前缀匹配，并在 `_test_sell_gate_layer.cjs` G9 独立再锁同一检查。
7. **回测信号留痕存在运行间固有抖动（存量，非本案引入；本案对照实验首次量化）**：同一份旧代码两次运行，成交逐笔一致，但 15 行卖信号 metadata 不同（多重集口径）——①**fpRetry 救回票的持仓锚**：差异票全部是「FP 拒后重评救回」买入的票（382 个成交票中 16 个；差异票 Koala / BNB领头羊 / ME / Aline / BSI / 躺赢CZ 各 1 次重评、二郎 2 次），其 FA 锚在两次运行里随机落在**买信号 fire 价**或**救回时刻价**之间（Koala：基线=fire 价 7.31998e-9，复跑与新臂=7.33932e-9；BSI：新臂=fire 价 5.64538e-9，基线与复跑=5.79076e-9；BNB领头羊：基线=7.24106e-9，复跑与新臂=fire 价 6.88514e-9），带动 `profitPercent` 等派生因子快照漂移（ME 同一条被拦行 pp 49.2 vs 51.3）；②**fpRetry 救回票首条拦截行时刻**运行间差数秒（躺赢CZ 6s）。机制**未取证**（代码上锚取 `await _executeBuy()` 返回那一刻的 `faState.currentPriceBnb` 而非固定取 fire 价或成交价；两种观测取值恰为 fire 价与救回时刻价，疑与救回续跑执行时读到的 FA 现价随运行时序而变有关——待打点确认；T253「统一路径锚恒=成交价」的结论与此并存待核）。本次窗口未改变任何成交；**「回测逐位一致」只在成交层成立，信号行级对拍须预留这层噪声**（判读任何回测 A/B 的信号行差异时同理）。对拍三实验行 `215298e0` / `8c821bfc` / `5535bd17` 留档不可删。

## T261 卖出点位类型改按市值五档（SPT2）+ 分档门控（2026-11-29 用户裁定；commit=本节所在提交）

**用户原话（模型定义）**：「我想把 point Type 由基于"自己盈利多少"，改为不同的市值区间（因子表达式使用BNB市值，但是备注中补充一下美元市值），分为：超高/高市值/中等市值/低市值/地板市值 五个档位。大概来讲，地板市值好理解，就是接近发布价格，低市值就是尚未脱离地面，中等则是小涨幅，高市值已经大涨；超高则是已经基本确认为金狗。其中，超高市值/高市值 被 famous/聪明钱等门block，中等市值只被 famous 临近买入block，低市值/地板市值 不被block」+「请你帮我分析一个合适的阈值出来，首先现在 5535bd17 对应的集合上测试」+「改完后再次回测，并对比前后效果」。**这是行为变更，不是重构**——T260 的 SPT1（按浮盈 / 现价较发行价四类）是与旧链逐位等价的最小切分，本案把它换成按市值分档门控。

**阈值分析（只读，182；集合 `090d2d6d`——`5535bd17` 对应集合：382 张成交票 / 725 条卖信号 / 217,483 行 case_ticks；卖信号明细取 `8c821bfc`〔与 `5535bd17` 成交逐笔相同、每条卖信号带门层明细〕；被拦行不带因子快照，市值取 tick 序列推导——与成交行自带 `marketCap` 可核对 503 条、中位比值 1.00）**：

| 市值达到 X（BNB） | ≈美元 | ≈发行倍数（flap 5.546） | 达到 X 的票 | 最终 ≥ 3× | 最终 ≥ 6×（+500%） | 最终 ≥ 10× |
|---|---|---|---|---|---|---|
| 6.0 | $4.5K | 1.08× | 381 | 19% | 8% | 3% |
| 8.1 | $6K | 1.46× | 308 | 23% | 10% | 4% |
| 10 | $7.5K | 1.80× | 205 | 35% | 15% | 6% |
| 13.4 | $10K | 2.42× | 112 | 64% | 28% | 12% |
| 20 | $14.9K | 3.61× | 56 | 100% | 55% | 23% |
| 27 | $20K | 4.87× | 37 | 100% | **84%** | 35% |
| 33.3 | $24.8K | 6× | 31 | 100% | 100% | 42% |

- 入场市值 p5 ~ p95 = 6.0 ~ 9.1（中位 7.5）→ 入场基本落在「低市值」档，6.0 以下 = 跌回发行价附近。
- 卖出时刻市值分布：p5 = 5.75 / p25 = 7.28 / p50 = 8.78 / p75 = 12.29 / p90 = 19.83 / p95 = 25.68；四档占比 地板 6% / 低 34% / 中等 38% / 高 18% / 超高 3%。
- 27 取作「基本确认金狗」：到线 84% 最终 ≥ +500%；33.3（恰 6×）才是 100%（「已确认」）。13.4 是晋级概率的跳变点（64% 对 35%）。8.1 / 13.4 / 27 是现行卖腿已有的市值线。

**两项裁定（AskUserQuestion，2026-11-29）**：① 线 = **6.0 / 8.1 / 13.4 / 27 BNB**（≈ $4.5K / $6K / $10K / $20K）；② **低位回涨门与泵失衡臂默认拦门五档保留**（它们不是「大户在场」类门；低位回涨只可能在地板 / 低市值档命中，这两档不过它等于全关）——「不被 block」= 不受 famous / 聪明钱 / 机器在场门拦。

**现行注册表（`sell-point-type-router.js` `SPT2`，判据=FA `marketCap`，BNB 市值）**：`ultra_cap` 超高市值（基本确认金狗）`>= 27` / `high_cap` 高市值（已经大涨）`>= 13.4` / `mid_cap` 中等市值（小涨幅）`>= 8.1` / `low_cap` 低市值（尚未脱离地面）`>= 6` / `normal` 地板市值（接近发行价，兜底：< 6 或市值不可得）。门控：超高·高 = famous+聪明钱+机器在场门全拦；中等 = 只被 famous 拦；低·地板 = 不被在场门拦；低位回涨 / 泵失衡默认拦五档全激活。每档带美元备注（745 USD/BNB，只作展示）。五门判据、判据内三条豁免、三条触发腿特例**一行未改**；`famousHold.minProfitPct / almostLaunchPct` 自 SPT2 起不参与门控。

**实现**：`sell-point-type-router.js`（SPT2 五档 + `SELL_CAP_LINES` + `note` / `sellCapUsdNote`，分类不再读实验配置阈值）；`core/sell-gate-layer.js`（`judgeSellGateLayer` 分类调用去掉 thresholds——唯一逻辑改动）；`AbstractTradingEngine._initFactorSellFilter` 启动日志改按市值五档描述；路由 `GET /sell-point-types` 加 `note` / `lines`；信号页类型卡加美元备注 chip、兜底档显示兜底说明、删「本实验阈值」注记（`?v=433`）；旧版（SPT1）信号行：类型不在当前注册表 → 显式提示 + 徽章旁标分类版，不冒充新版备注。

**验证（本地）**：`_test_sell_point_type_router.cjs` 重写 52/0（五档阶梯 / 四条线两侧边界 / 市值不可得兜底 / 分档门控矩阵对锁 / 美元备注 / 覆盖 / 启动防线）；`_test_sell_gate_layer.cjs` 重组 79/0——**B 段改「判据对拍」**：默认策略已与旧链不等价，由测试侧按旧管辖规则注入 policy 后仍与旧链 201,600 + 400,000 帧逐位相同（五门判据与合成逻辑未被改动的锁）+ 常驻「对拍抓得住」反证（注入偏差 → 零漏报）；**C 段换成 SPT2 策略真值表**（五档 × 在场组合、与旧链的差异方向留证、实验配置 pp/curVs 管辖线不再参与门控）。冒烟 `tmp-signals-sell-gate-smoke.cjs` 33/0；真实浏览器（Chrome headless + CDP）核对中等档与地板兜底档的类型卡。`_test_factor_sell_filter.cjs` 271 全绿——**其 G 段测的是引擎包装层（行为已变），夹具补 `marketCap`、放行帧改用「市值回到低市值档」**；A~F 等直调旧模块的断言未动，`factor-sell-filter.js` 零改动。回归 26 个相关单测无新增红（`_test_stop_loss_rules` 1 红、买入侧冒烟 4 红=既有基线）。

**信号级预估（真效果以引擎 A/B 为准）**：高 / 超高两档门控不变；中等档放走 43 条（28 票，全是现在被「聪明钱在场」拦的）；低档放走 23 条（17 票）；地板档放走 6 条（4 票）。

**引擎 A/B（182，2026-11-29 用户「改完后再次回测，并对比前后效果」；基线 `5535bd17` vs 新臂 `ca19a64c` t261-spt2-mcap-5535——同包 v74、同 case 集合 `090d2d6d`；182 主树留在 `59069e7b`，新臂在 detached worktree `4c8821df` 跑；**是否采用待用户裁定**）**：

| | 基线（SPT1 等价口径） | 新臂（SPT2 市值五档） | Δ |
|---|---|---|---|
| ROI | 13.58%（13.5753%） | **13.65%（13.6451%）** | +0.07pt |
| 胜率 | 46.60%（178 胜 / 188 负） | **48.69%（186 / 180）** | +2.1pt |
| 净额 | +10.3716 BNB | +10.4248 BNB | +0.0533 BNB |
| 成交票 | 382 | 382（买入侧零变化：首买腿与时点 0 票变化） | — |
| 卖出成交 / 被拦行 | 503 / 222 | 513 / 158 | +10 / −64 |

- **新臂按市值档**（卖信号数 / 成交 / 被拦；被拦按门：famous / 聪明钱 / 泵失衡；「放行」= 在场判据命中但本档未激活而成交）：

| 档 | 卖信号 | 成交 | 被拦 | famous | 聪明钱 | 泵失衡 | 放行 |
|---|---|---|---|---|---|---|---|
| 地板 | 40 | 40 | 0 | 0 | 0 | 0 | 4（famous 2 / 聪明钱 2） |
| 低 | 229 | 228 | 1 | 0 | 0 | 1 | 23（famous 7 / 聪明钱 19） |
| 中等 | 253 | 191 | 62 | 37 | 10（均为泵失衡腿的连带命中） | 28 | 22（全是聪明钱） |
| 高 | 125 | 45 | 80 | 36 | 72 | 0 | 0 |
| 超高 | 22 | 7 | 15 | 9 | 11 | 0 | 0 |

- **盈亏归因**（38 票有变化：改善 25 票合计 +0.5180 / 变差 13 票合计 −0.4647；按每票「首条新规则放行的卖出」所在档位与被放行的门）：

| 首条放行卖出 | 票 | 改善 / 变差 | Δ 合计（BNB） |
|---|---|---|---|
| 中等档 · 聪明钱门 | 17 | 11 / 6 | **+0.0536** |
| 中等档 · 连锁（无直接放行卖出） | 1 | 0 / 1 | −0.0087 |
| 低档 · 聪明钱门 | 12 | 8 / 4 | +0.0207 |
| 低档 · famous 门 | 4 | 3 / 1 | −0.0059 |
| 低档 · famous+聪明钱 | 2 | 1 / 1 | −0.0084 |
| 地板档 | 2 | 2 / 0 | +0.0020 |

- **解读**：① 中等档放开聪明钱门是主要正贡献，方向与持有价值旁证一致（中等档仅聪明钱在场时持有 30 分钟中位 0.65x、61% 跌超 30%）；② 低档合计近中性（+0.0064，18 票里 12 改善 6 变差）；③ **回吐高度集中**：比格多栋 `0x150dd7d0` −0.1799（中等档、聪明钱门放行后卖出，基线持有卖得更高）与大结果 `0x4f0e6325` −0.1113（低档 famous）两张占全部回吐的 62%；收益端分散（最大两张 너드 캣 `0xe7e80e9c` +0.0729、페비콘 `0xd73e07b5` +0.0719）。④ steady 分桶（官方胜率口径）：A 从无回调 59.0 → 59.7%（净 +3.9840 → +3.9711）；B 浅回调 25.7 → 28.4%（+0.1817 → +0.2883）；C 有回调 43.5 → 46.4%（+5.4475 → +5.3775）。**结论：净小正（ROI +0.07pt、胜率 +2.1pt），但这是单集合单窗口的结果，且盈亏两头都集中在少数票上——不构成强泛化证据。**

**观察点**：① 低市值档「仅聪明钱在场」的 15 张票，持有 30 分钟中位 0.94x、27% 涨超 20%，略好于不在场的 0.82x / 11%——与「低市值不拦」的设想方向略有出入，样本小；中等档则与设想一致（famous 在场 0.79x / 32%，仅聪明钱 0.65x / 61% 跌超 30%）。② 高 / 超高两档 famous / 聪明钱在场时 30 分钟持有中位 0.54x ~ 0.62x；这两档门控本案不变，是否另案 A/B 待裁。③ 阈值是注册表常量；若要扫线可再加实验级覆盖与克隆参数。

## T262 卖腿市值条件清理（-25 切卡腿去市值域合并，主包 v74→v75）+ 其余市值条件与下跌趋势臂引擎对拍留档（2026-11-29 用户裁定；commit=本节所在提交）

**用户原话**：「peakProfitPct >= 10 AND drawdownFromHighestSinceLastBuy <= -25 AND marketCap < 8.1 中 marketCap < 8.1 可以删除」+「其它的市值条件看看那还有没有可以删除的」+「还有一个问题请一并查一下，我们应该有一个下跌趋势检测臂，为何这个没触发？」（signals 页案源 OPENX `0x222079e3…8888`，实验 `ca19a64c`）。

**背景与盘点**：T261 起卖出点位类型按市值五档门控；卖腿条件里的市值域限定是**触发层**的回撤容忍分档（低市值容忍深、高市值收紧），与门控分层是两层事，不能因为「市值已经交给类型管了」就一概删——逐条看它有没有在起作用。主包 22 条卖腿带市值条件的 7 条全在回撤族。SPT2 臂 `ca19a64c`（同包 v74、case 集合 `090d2d6d`）卖信号按信号时刻市值档的分布（成交数[票数]/被拦）：

| 腿（priority） | 条件 | <8.1 | 8.1~13.4 | 13.4~27 | ≥27 |
|---|---|---|---|---|---|
| -25 减 1 卡（11，cd 60，max 4） | `peakProfitPct >= 10 AND drawdownFromHighestSinceLastBuy <= -25 AND marketCap < 8.1` | 13[11] | — | — | — |
| -25 减 1 卡（同参数孪生腿） | `… <= -25 AND marketCap >= 8.1 AND marketCap < 27` | — | 21[18]/11 | — | — |
| -45 全清（11） | `… <= -45 AND marketCap < 8.1` | 1[1] | — | — | — |
| -35 全清（11） | `… <= -35 AND marketCap >= 8.1 AND marketCap < 27` | — | 1[1] | — | — |
| -25 全清（11） | `… <= -25 AND marketCap >= 27` | — | — | — | 0/3 |
| -15 减 1 卡（10，cd 300） | `… <= -15 AND marketCap >= 13.4 AND marketCap < 27` | — | — | 6[6]/25 | — |
| 市值拱形全清（10） | `mcapPeakBnb > 20.1 AND …` | — | — | 0/2 | — |

读数：-25 减 1 卡两腿参数逐字相同（cards 1 / cooldown 60 / maxExecutions 4），只差市值域——合并是纯整理；**深回撤全清三腿合计只成交 2 笔**（P1 断流 / 下跌趋势腿先走 + -25 减 1 卡腿数组序在前且占着票级确认窗 + 60s 冷却），三档分档在本集合几乎不出手。

**落地（用户指令，等价整理；`scripts/deploy-trading-strategy.cjs`，主包 v74 → v75，卖腿 22 → 21）**：① -25 减 1 卡腿去掉 `marketCap < 8.1` → `peakProfitPct >= 10 AND drawdownFromHighestSinceLastBuy <= -25`（全市值档）；② 中档孪生腿整腿删除（条件成为前者的子集、参数相同）；③ `>=27` 档 -25 全清腿在 sellLegs 数组里**前移到切卡腿之前**（同 priority 11 数组序先评）——否则 >=27 档会先减 1 卡、全清排后，改变「超高市值回撤 25% 直接全清」原语义。⚠ 合并有一个结构性副作用：切卡腿的 60s 冷却与 4 次上限原来低 / 中两腿各记各的，现在跨市值档共用；加上卖出确认窗是**票级**共用（任一非 bypass 腿首真起算、fire 时卖当时排在最前的腿——`_evaluateSellPathAt` / `_reconfirmAndSell`），一轮回撤里市值跨过 8.1 的票，别的腿成交时刻会差几秒。所以**不是逐位等价**。

**引擎 A/B（182，2026-11-29；基底=SPT2 臂 `ca19a64c`：382 票 / 胜率 48.69%（186/180）/ ROI 13.65% / +10.4248 BNB；各臂=detached worktree `25b14a6d`（SPT2 代码）+ 独立对拍包 `t262-ab-*`，同 case 集合 `090d2d6d`，串行七臂；工具 `tmp-t262-ab-packs.cjs`（对拍包派生+克隆）/ `tmp-t262-trade-diff.cjs`（成交逐笔+按腿条件对账+差异票时间线）/ `tmp-t262-chain.sh`（串行链））**：

| 臂 | 实验 | 改动 | ROI | 胜率 | Δ 净额（BNB） | 变化票（改善 / 变差） |
|---|---|---|---|---|---|---|
| a1 | `9b86f1cf` | **落地形状**：-25 切卡去市值域 + 合并 + >=27 全清前置 | 13.64% | 48.7%（186/180） | −0.0030 | 3（2 / 1） |
| a1n | `cd7f8119` | 同 a1 但保持数组序（>=27 档先减 1 卡） | 13.64% | 同 | −0.0030 | **成交与 a1 逐笔一致**（只差信号行） |
| a2 | `5d829c99` | 深回撤全清三档并两档（删 -45 低档腿、-35 腿去市值域 → <27 一律 -35） | 13.65% | 48.4%（185/181） | +0.0069 | 5（4 / 1） |
| a3 | `930421fd` | -15 锁盈减仓去市值域（全市值档） | 13.58% | 50.0%（191/175） | −0.0494 | 48（33 / 15） |
| a4 | `b5044b74` | 市值拱形去 `mcapPeakBnb > 20.1` | 13.64% | 48.7% | −0.0004 | 17（11 / 6） |
| b1 | `4476a81a` | 下跌趋势腿加 OR 臂「腿龄 >=15s 且 自持仓峰回撤 >=25%」 | 13.66% | 48.7% | +0.0104 | 4（3 / 1；相对 a1 只多 OPENX 一票） |
| b2 | `e6f658e3` | 下跌趋势腿加 OR 臂「腿内深度 >=25% 免腿龄」 | **13.78%** | 48.4%（185/181） | **+0.1005** | 9（7 / 2；相对 a1 净增 7 票 5 好 2 坏 +0.1035） |

a1 的 3 票差异=上面说的冷却 / 确认窗簿记时序：Koala `0x33ca6138` −0.0048 → −0.0040（合并腿冷却中，-45 全清腿接手）、农民 `0x706c5797` 0.0218 → 0.0222（峰后 60s 切卡晚 2s）、羊帆起航 `0x4693807b` 0.0060 → 0.0018（峰后 60s 切卡 07:18:27 → 07:18:48）。

**其余市值条件逐条结论（只对拍、未落地，待用户裁定）**：
- **深回撤全清三档（-45 / -35 / -25）→ 可以并成两档**（`>=27: -25`，`<27: -35`）：删 2 处市值条件、少 1 条腿，A/B +0.0069 BNB（4 好 1 坏）。好的面=低市值档不用再等到 -45：OPENX 余仓 −30.81% → −22.41%、STACK `0x574f54d8` −10.97% → −5.37%；坏的一面=羊帆起航原本靠 -45 的容忍扛过一个反弹（+0.0060 → −0.0092，胜转负）。样本 5 票、净额在噪声内——是「删了不亏、结构更简单」，不是「删了更赚」。
- **-15 锁盈减仓的 13.4~27 域 → 不建议删**：放开到全市值档后该腿 6 → 21 笔、48 票变化，ROI −0.07pt、净额 −0.0494（胜率 +1.3pt，但两头都大：+0.2885 / −0.3379）——低市值段 -15% 回撤噪声多，这条域限定在起作用。
- **市值拱形的 `mcapPeakBnb > 20.1` → 删不删都一样**：去掉后拱形腿 0 → 14 笔成交、17 票变化，净额 −0.0004（+0.1682 / −0.1686 两头抵消）。没有收益，不值得动。

**下跌趋势臂「为何没触发」诊断（OPENX `0x222079e3…8888`，flap；case_ticks 喂真 FA 逐 tick 重放，工具 `tmp-t262-leg-probe.cjs`）**：腿 `sell_3_1` `boughtByPointType == 'steady_trend_climb' AND fallLegSec >= 15 AND fallLegDepthPct >= 12 AND (profitPercent <= 0 OR currentVsLaunchPct <= 10)` **触发了，但晚了 45 秒**——07:12:54 才全清余仓（pp −30.81%）；实际成交=07:12:16 -25 切卡腿卖 1 卡（−27.67%）+ 07:12:54 下跌趋势腿清 3 卡（−30.81%），合计 −0.0601 BNB。

| 时刻 | 浮盈（市值） | 事件 | 下跌腿两键（腿龄 / 腿内深度） |
|---|---|---|---|
| 07:11:49 | 0（8.77） | 首买 steady_trend_climb | — |
| 07:12:04 | 峰 +26.6%（10.74） | zigzag 高点 | — |
| 07:12:09 ~ 14 | +22.5% → −27.7%（10 秒 −43%） | 闪跌 | **腿龄 5 → 10s**（不足 15）；腿内深度 8% → 42.9% |
| 07:12:10 | −5.87% | -25 切卡腿首真（确认窗起算） | 腿龄 6s |
| 07:12:16 | −27.67%（6.34） | 切卡腿成交 1 卡 | 腿龄 12s |
| 07:12:19 | 反弹 +12.9%（6.34 → 7.16） | **≥5% 反弹 → zigzag 确认低点，下跌腿清零** | 腿龄 0；深度 null |
| 07:12:21 ~ 37 | −18% ~ −23%（自峰 −35% ~ −40%） | 新下跌腿自反弹高点起算 | 腿龄 2 → 18s；**腿内深度只有 4% ~ 5%** |
| 07:12:54 | −30.81%（6.07） | 单笔砸出腿内深度 15.2% → 下跌趋势腿成交 | 腿龄 35s；深度 15.24% |

两个原因都是因子定义使然、不是 bug：① **腿龄线 15s**：腿龄从 zigzag 高点起算，整个闪跌只用了 10 秒，闪跌期间这条腿永远够不着 15s；② **5% 反弹把腿清零**：`fallLegDepthPct` 是「腿内深度」（自最近确认高点），不是「自持仓峰回撤」——反弹后新腿从反弹高点起算，价格明明已自峰 −38%、浮亏 −18% ~ −23%，腿内深度却只有 4% ~ 5%，卡了 35 秒。同期别的腿也接不住：-25 切卡腿在 60s 冷却里、-45 全清（低市值档）差 2 个点没到（最深 −42.88%）、止损 −30 差 2.3 个点、断流腿不成立（一直有成交）。

**候选修法（只对拍、未落地）**：b1=补原因②（下跌腿龄 >=15s 且自持仓峰回撤 >=25%）——本集合只影响 OPENX 一票（余仓 −30.81% → −21.86%，+0.0134），说明「反弹后腿内深度不够」的形状在本集合很少；**b2=补原因①（腿内深度 >=25% 不看腿龄）**——相对 a1 净增 7 票 5 好 2 坏 +0.1035：OPENX 07:12:10 以 −5.87% 离场（+0.0484）、가나 `0x1ecae339`（**T257b 案源**——当时「拦截时 fallSec=9<15，本豁免救不了那一笔」的同一形状）−22.80% → −10.62%（+0.0237）、SJ `0xadfd6db4` +0.0211、POLY3 `0xc20043c1` +0.0148、Tiny Vikings `0x60bdf975` +0.0134；alice `0xf91c4e5c` 闪跌后 V 反（+0.0147 → −0.0003）、羊帆起航（+0.0060 → −0.0008）两票变差。b2 与 T257 首轮「sec 线单独下调全负」不矛盾——它不是统一降腿龄线，是深闪跌的例外臂。**样本 7 票、单集合单窗口；25% 是首猜线未扫**（落地前建议扫 20 / 25 / 30 / 35 + 换窗 w1003 复验）。

**余留**：① a2（全清并两档）是否落地待裁；② b2 是否立法待裁（扫线 + 换窗）；③ 对拍包 `t262-ab-*` 七条与七个实验行（`t262-<臂>-spt2`）留档不可删，裁定后对拍包可清理；④ 顺带看到：`normal` 兜底档的留痕快照是空对象（兜底档无判据表达式 → 不收因子值），信号页看不到当时的市值，也不区分「市值 <6」与「市值不可得」——展示层小缺口，不影响门控，待裁；⑤ 182 主树代码仍在 `59069e7b`（SPT1），本次主包 v75 从 worktree 部署，主树代码未动。

**T262 续：深回撤全清三档并两档落地（2026-11-29 用户「好，落吧」；commit `23a4ab26`，主包 v75 → v76，卖腿 21 → 20）**：落地形状=对拍臂 a2——删低市值档 -45 全清腿、-35 全清腿去市值域 → `peakProfitPct >= 10 AND drawdownFromHighestSinceLastBuy <= -35`；`>=27` 档 -25 全清腿不变（数组序仍在 -25 切卡腿之前）。现行 priority 11 三腿=[`>=27` -25 全清 → -25 减 1 卡（cd 60 / max 4）→ -35 全清]。**部署核对**：部署前库内主包仍是 v75、部署脚本候选 definition 与对拍包 `t262-ab-a2-fullclose-2tier` v1 除 description 外逐键相同（即 a2 臂 `5d829c99` 的对拍结果直接适用，未另跑）；部署后库内 v76 == 部署脚本（整包、键序无关）。主包仍带市值条件的卖腿剩 3 处：`>=27` 全清腿的 `marketCap >= 27`、-15 锁盈减仓的 `13.4~27`、市值拱形的 `mcapPeakBnb > 20.1`（后两项维持不动）。闪跌臂 b2 维持未落地（未扫线）。

**T262b 顺带修复：信号页「腿 id → 条件串」张冠李戴（2026-11-29 用户报：实验 `e6f658e3` 票 `0x209ed159…7777` 显示「策略: 下跌趋势确认-趋势丧失全清(steady) (sell_3_1)」但因子表达式是 `idleSecSinceLastSubstantialTick >= 90 AND currentVsLaunchPct <= 10`）**：存量显示 bug（T202 物化包腿起就有，与本案包改动无关）。根因两层：① 引擎给信号写的腿 id 恒为位置 id（`sell_<序号>_<优先级>`——两引擎组装点覆盖包腿自带 id），页面物化却保留包内 id（`stallCloseAlmost` / `stallCloseBase` / `mmShapeBreak` / `trendLostSell`）、查询处 `s.id || 位置 id`——这四条腿永远查不中；② 查不中时静默回退首腿条件，把问题盖成「看起来有条件」。受影响面：上述四条卖腿的信号卡（条件与因子 chips 都是首腿断流 90s 臂的）、硬出口信号（`stopLossPrice` / `graduationSell`… 合成 id，同样挂首腿条件）、手工交易（`strategyId=null`，经「无腿 id→首腿」挂上首腿条件）。修法（`experiment_signals.js`，模板 `?v=434`）：物化时位置 id 恒覆盖包内 id（原名留 `packLegId`）；带腿 id 未命中不再回退——显式提示「腿 X 在当前策略包的腿里找不到：不展示条件」（硬出口 / 手工交易按设计不带腿：不提示、不挂条件）；不带腿 id 的调用点保持首腿条件（观察信号卡「买入条件（对拍）」有意依赖，首版一刀切改掉会让该功能消失——逐调用点核对时发现并收窄）；版本漂移注记改写为明确警告。单测 `scripts/_test_signals_leg_lookup.cjs` 51 断言（事故现场反证：修复前脚本上 14 条红；含引擎 id 形状与页面接线源码锁、观察卡行为锁）；真实 DOM 核对 `scripts/tmp-signals-leg-lookup-realdom.cjs`（用户案源页 8/0）；`tmp-signals-five-layer-smoke` 与基线相同（59/3，3 条=存量硬编码门数漂移）。**遗留（待裁）**：包在实验启动后改版 → 页面按**当前库版**展示（库不存历史版）——本案两次升主包（v74 → v76，P11 腿合并 / 换位）后，所有在 ≤v74 上跑的主包实验（含 SPT2 臂 `ca19a64c`）的 P10 / P11 / P1 卖腿条件对不上：位置恰好相同的 `sell_9_11` 显示成 `>=27` 全清腿条件（带漂移警告），其余显示「找不到」。根治需引擎启动时把腿快照写进 `strategyResolved`（管新实验）+ 按包版本历史回填（管存量实验），涉及引擎启动路径与实验行批量更新，待用户裁定。

## T263 卖腿去抖=卖出策略的一部分（逐腿显式配置，引擎级缺省退役）+ 下跌趋势确认腿改普通确认窗 + 各页面去抖展示（2026-11-29 用户裁定；commit `af5e0054`，主包 v76 → v77）

**用户原话（四轮递进）**：①「下跌趋势确认-趋势丧失全清(steady) 没有配置debounce 吗？」②「debounce信息需要在各个页面展示清楚，也包括信号页面。 不过这个腿我认为要加上debounce，普通的debounce即可」③「普通的卖出腿 debounce」④「debounce 不要搞什么 引擎级默认 策略吧，每一个卖腿都要有自己的 debounce 策略跟冻结时间，都得配置，全部作为卖出策略的一部分」。

**起因**：该腿（`trendLostSell`，包数组第 4 位=信号腿 id `sell_3_1`）自 v67 引入起带 `bypassDebounce:true`（T257 立法「趋势确认不需要确认窗」），而各页面都不渲染旁路标记——实验详情页对包引用实验只出「包 definition 全文」JSON、策略库列表只出「卖确认≥Ntick」、信号页对去抖零展示。结果旁路腿与「走实验级确认窗」的腿在页面上长得一样；确认窗的三键又散在两处（实验配置 ws 段 `sellDebounceMs/sellDebounceMinTicks/sellDebounceMaxWaitMs` 的引擎级缺省 + 腿级 `sellDebounce` 部分覆盖），没有一处能看全。第④轮裁定把配置归属一并收口：**去抖是卖出策略的一部分，不属于引擎/实验层**。

**规则（现行）**：每条卖腿必须显式二选一——`bypassDebounce:true`（立即卖）/ `sellDebounce:{debounceMs,minTicks,maxWaitMs}` 三键齐全（确认窗：debounceMs=冻结时间 >0、minTicks=窗后新 tick 证据数〔0=纯时间〕、maxWaitMs=证据凑不齐的等待上限）。缺配置 / 缺键 / 并存 / 冻结 0 → `normalizeSellLegDebounce` 报错：`loadStrategies` 拒启、`validateLegs` 400（创建实验与策略库保存同口径）、`_resolveStrategyPack` 启动防线整包逐腿点名（T263 前的包重启即被拒，直到迁移）。非卖腿携带 `sellDebounce` 照旧拒。**引擎级缺省退役**：两引擎不再读 ws 段三键（实验 config 自带=忽略 + 启动告警一次，不拒启——现存 59 个实验〔回测 55 + 实盘 4〕全部带克隆标准段 `sellDebounceMinTicks:5`）；`default.json` 三 ws 段删 `sellDebounceMs`；`clone-experiment.cjs` live 标准段不再注入 `sellDebounceMinTicks`。分流唯一出口 `core/sell-debounce.js resolveSellLegDebounce`——装载后的卖腿既非旁路也无三键=绕过装载的手构对象，**直接 throw 不兜底**（用户原则：兜底掩盖问题）。回测收尾残留 pending 的虚拟时钟推进改为「各确认窗卖腿最大冻结时间 +1」（旧式引用 `_sellDebounceMs` 会算出 NaN=永不冲刷——本案逐行审 diff 时抓到）。

**留痕**：策略卖信号落 `metadata.sellDebounce`——旁路 `{mode:'bypass'}` / 确认窗 `{mode:'window',debounceMs,minTicks,maxWaitMs,waitMs,ticks,forced?}`（`SellConfirmDebouncer` fire 回调新增第 4 参=entry 快照：首真时刻、证据数、首真固化的三键、是否到上限强制）。硬出口（引擎级止损 / 毕业卖 / cheat 清仓 / burst 冷盘 / 强平）不过确认窗、不留段。

**主包 v77（卖 20 腿，数量与 v76 相同）**：立即卖 5 腿（断流双臂 / 做市破位 / 高浮盈保护 / famous-trim 腿 B）+ 确认窗 15 腿——普通窗 3500ms·5tick·120s ×12〔含 **`trendLostSell`：旁路 → 普通确认窗**（第②③轮裁定）〕、止损 −30 证据 8tick、pump 失衡 2000ms·2tick、famous 进场撤离 / trim 腿 A 2000ms 纯时间。**「普通」的取值依据**：现存 59 个实验的 ws 段全部是 `sellDebounceMinTicks:5` + `sellDebounceMs` 缺省（default.json 3500）+ 上限 120s——把这套值显式写进腿，对现行全部实验**除 `trendLostSell` 外 19 腿的生效值逐腿相同**（部署前脚本逐腿对拍：去抖生效值或其它字段变化的腿数=1）。库内 v77 与部署脚本候选 definition 键序无关逐键相同。

**页面（第②轮裁定）**：口径模块 `src/web/static/js/sell_debounce.js`（UMD；腿 → 描述、留痕 → 文案、保存前预检；预检规则是服务端 `normalizeSellLegDebounce` 的镜像，单测 36 形状对锁）四个页面共用——
- **信号页**：每张策略卖信号卡恒出一行「⏱ 去抖」= ①腿配置（当前库版腿）+ ②本信号实际（留痕：实际冻结时长 / 证据数 / 到期重评仍成立 / 到上限强制重评）。历史信号（T263 前无留痕）只出 ① 并明示「该信号产生时未留痕」；包已改版随 T262b 漂移注记（旧旁路时代的 `sell_3_1` 信号=①当前库版确认窗 + ②留痕「立即卖」并陈，不拿新配置冒充旧行为）；硬出口=「不经过（硬出口立即执行）」；手工交易不出行；未迁移的包腿如实标「旧口径·腿级覆盖+实验级缺省」。
- **实验详情页**：包引用卡新增「卖出腿一览」表（# / 卖腿 / 优先级 / 卡牌 / ⏱ 去抖 / 触发条件），「去抖」列恒在场；未迁移包出警示行（新启动实验会被拒启）。旧内嵌腿形状的策略卡每条卖腿恒出徽章。
- **策略库页**：列表逐腿行带去抖短文案、卡片汇总行（立即卖条数 / 各确认窗组合条数 / 未合规警示）；编辑器卖腿=一等公民去抖段（单选 确认窗 / 立即卖 + 冻结时间 / 证据 tick / 等待上限三框 + 实时预检状态行 + 「填普通确认窗」），卖腿区头部「未配置卖腿填普通确认窗」一键补齐（已合规的腿不动），保存前逐卖腿预检一次点名全部不合规腿；旧 T109「逐键覆盖引擎级缺省」的收集与文案零残留。
- **创建页**：包信息卡卖腿去抖汇总 + 逐腿一览；未迁移包红字警示（创建会被服务端拒绝）。

**存量包**：策略库 26 个包。主包 v77 已合规；迁移脚本 `scripts/migrate-sell-debounce-legs.cjs`（纯函数单测覆盖）dry-run 实测——**20 个可迁移**（T263 后形态的包，按旧口径实际生效值补齐：部分段补缺键 / 未配=3500·5·120s，逐包 version+1，写库前全量备份 `logs/sell-debounce-migration-*.json`；并存与非法不自动改）；5 个 T233 前的包（`jg32c-b24-nofp` / `golden-pit-v1` / `retail-good-path-v1` / `solodance-test-v1` / `trading-standard-v1-v13-对照`）带已退役顶层段 `stallClose`、本就不可启动，脚本不写。**20 个包的 `--commit` 待裁**（副作用：引用它们的实验信号页会出现「策略包已改版」漂移注记，尽管腿条件逐条不变）。

**验证**：
- 单测 `scripts/_test_sell_debounce_leg_config.cjs` 194 断言（服务端规则真值表 / 引擎口径纯函数 / debouncer fire 快照 / 两引擎分流端到端〔桩对象真跑引擎方法，含非法腿 throw 不兜底〕/ 两引擎真实 `_emitSellSignal` 留痕 / 主包内容锁 / 页面镜像对锁 / 四页渲染 / 迁移脚本 / 退役键清理）。全量单测对 HEAD 干净副本：309 → 310 文件，**零新增失败**（31 个存量失败不变）。`_test_replay_yield` C2「开/关让出处理序逐位相同」在高负载下偶发失败——HEAD 64 次里 10 次、本案 5 次，与本案无关的负载敏感 flake，留档。
- 真实 DOM（本机 Chrome headless + CDP 打本地 3010）13 项核对：四页脚本加载顺序、卖信号卡数=去抖行数、详情页表头与逐行去抖列、库页汇总/逐腿行/编辑器 20 行状态、创建页汇总与逐腿一览，全程页面脚本零异常。
- **182 端到端**（worktree `/home/ubuntu/richer-js-t263`， detached `af5e0054`）：部署 `trading-standard-v1 v76 → v77`；单票回测 `t263-e2e-selldebounce`（`7f685612`，票 `0xb60c21ac…7777`，基底 `e6f658e3`）——启动日志「卖确认去抖=腿级配置（T263）[立即卖×5 ｜ 冻结2000ms·证据0tick·上限120s×2 ｜ …×1 ｜ 冻结3500ms·证据5tick·上限120s×11 ｜ 冻结3500ms·证据8tick·上限120s×1]」+ 退役键告警一次、零错误；`sell_3_1` 下跌趋势确认腿日志「（去抖确认后）」成交，信号行 `metadata.sellDebounce={"mode":"window","debounceMs":3500,"minTicks":5,"maxWaitMs":120000,"waitMs":5000,"ticks":16}`；信号页该卡显示「⏱ 去抖 [冻结 3500ms · ≥5 tick · 上限 120s] [本信号：确认窗 3500ms · 实际冻结 5000ms · 证据 16 / ≥5 tick · 到期重评仍成立]」。

**余留**：① `trendLostSell` 旁路 vs 确认窗是用户直接裁定落地，**未做引擎 A/B**（确认窗=卖出平均推迟 ≥3.5s，闪跌形状下成交价更差、浅回调形状下可免卖——T257 线扫描里「拉长等待」方向为负，可对拍量化）；② 182 主树仍在 `59069e7b` 未快进（沿 T261/T262 惯例，主包切换待裁）——v77 对旧引擎代码向后兼容（旧 `normalizeSellDebounce` 接受三键齐全段），本案部署与端到端都在 worktree 跑；③ 本地 web-server 进程须重启才有新 `validateLegs`（创建/保存时拒绝未迁移包）；页面展示是静态文件已即时生效；④ 引用主包 v≤76 的实验：信号页出漂移注记，其历史 `sell_3_1` 信号当时是立即卖（无留痕，页面按 ①腿配置+未留痕提示展示）；⑤ 买腿评估去抖仍是引擎级 `signalDebounceMs`，不在本案；⑥ 实验 config 里残留的 `sellDebounceMinTicks:5` 无害（启动告警），是否批量清理待裁。

## T264 TPA 重构为统一门层独立门段（tpa-gate，单文件维护）+ 旧 trigger/block 体系全废（2026-11-29 用户裁定；commit=本节所在提交）

**用户原话（四轮递进）**：①「我想先把 TPA 模块做一下修改，第一，将 TPA 由信号触发层改为 因子门，这样，只有在触发信号的时候才消耗资源计算，也能更清晰的知道它是否有效；第二，将 TPA 改为实时计算，也就是说，基于信号触发的时候，该代币的持仓，计算 TPA 分数以及附属分数。至于之前构建的block体系，可以一并废除掉。这个改进完成后，再测试一番试试，建议 TPA 由单独一个代码文件进行维护（虽然属于因子门），如果实在无意义，可以去掉。」②（AskUserQuestion）完全实时 / 独立门段+默认关（观察模式）/ 旧管线全删+页面迁移；③（计划驳回一轮）「实时Live实验也没必要进行DB查询，我记得没错的话，所有需要的信息应该都在内存里」→ live 同样零 DB（内存 tick 缓冲）。

**起因**：TPA 长期停用（旧 trigger 管线 getVerdict 买路径零调用纯影子）。0x32b10257 复盘触发重新审视：虚拟激活全窗（383 票）显示 TPA 是唯一「案源输家全中」的模块（32b1=1.567/1eca=0.51/7287=0.805/ab53=0.578 全低分），score/ratio 分档 ROI 全正但旧配置不可用（ratio<1 唯一微负桶 6 票；score 分档 ROI 正相关——钱包画像信息值得保留为门链一环）。

**规则（现行）**：
- **新文件 `src/market-analysis/tpa-gate.js`（单文件维护）**：纯函数核（`resolveTpaLines`/`evaluateTpaGate`/`buildTpaGateRow`/`buildTpaFactorsSnapshot`，零 DB 零网络禁 Date.now）+ service 壳 `TpaGateService`（async，DB 只在此层）。判定：**hit ⇔ tokenScore≤lines.scoreThr(2) ∨ 庄散比≤lines.ratioThr(0.3)**；ratio=∞/null 不 hit；gmgnExempt=1 → hit 强制 false（code='gmgn_exempt'）；insufficient_data/fail → **fail-open pass**（与 FP/AF 同向，BP 门 fail-closed 兜底不变）。默认线沿用旧 zhuangCondition 初值，配置化待 A/B 校准。
- **门层集成**（core/gate-layer.js GL1→GL2）：GATE_CHAIN `['fp','tpa','af','cheat','bp']`；`resolveGateActivation` 新键 `tpa`（policy `tpaCheck:'active'` 才激活，缺键=skip=默认关）；decideGateLayer TPA 段在 FP 之后——FP 拒→not_reached（惰性未算）/ skip→policy_pass / assessed 原文透传 hit→`primary={gate:'tpa',code:'tpa_gate_<code>'}` / insufficient/fail→pass fail-open；af/cheat/bp 的 not_reached 与 BP 计划同步加 tpaPass；门行 `tpa_position`（category=participation，FP 之后 AF 之前）。
- **引擎接线**：`_gateLayerEvaluate` 惰性调用（仅 `activation.tpa==='active' ∧ GL.fpEffectivePass` 才 `await this._tpaGateService.evaluate({tokenAddress, faState, asOfMs: anchorMs})`——编排器决策路径零 Date.now，null=service 内取墙钟）；fpRetry 重评同路径自然复用（FP 过才首次算，续跑直传零二次计算）；metadata 一次写六段（+tpaGate 恒在场）+ `tpaFactors` 快照（仅 assessed；TPAPre_* 键名与旧体系全兼容 + TPAAnalyzed 恒 1，signals 页块零改动，删 retention/asofRelFirst 两行展示）。**信号时刻零 DB**：live=initWalletTicksBuffer + 启动期 preloadRecentWalletTicks 回填 + collector `_onTickBuffered` 逐笔 ingestWalletTick + 5min prune trimWalletTicksBuffer + prewarmTokenProfiles 分类预热（无条件轻量构造，config.tpaGate 缺省全默认）；回测=setWalletTicksIndex 内存索引（注入后 DB 分支不可达，FAKE_CLIENT 单测反证）+ preloadTokenProfiles 预载。
- **旧体系全废（不迁）**：trigger 触发门/checkAndTrigger/verdict/enforce/落表 token_position_analyses/离线画像三路径（wallet_offline_profiles 表与 build-wallet-profiles.cjs 保留——sniper-detector/EarlyParticipantCheckService 独立消费）/retention 冻结/setAsofMs/三 bad-action 观察特性；`src/services/TokenPositionAnalyzer.js`、`tpa-factor-keys.js`、`scripts/_test_tpa(_live_ticks_trim).cjs`、`scripts/tpa-replay-token.cjs` 整文件删；FA 删 TPA 注入块/setHoldingFactors/setRetentionBasis/setAsofMs/_walletMaxNetTokens/maintainTpaTracks 旗标/getFactorKeys 手动清单；FactorBuilder 删 buildTpaFactorSnapshot；两引擎删旧 TPA 构造/预载三连/checkAndTrigger/perf.tpa/成功路径 tpaFactors 双写；BacktestWriteBuffer 删 analysis upsert 通道；create 页 TPA 只读 UI 全删、复制链路改透传 tpaGate；PositionAnalysisService 双源（新源=strategy_signals `metadata->tpaGate->>status=assessed` keyset 分页映射成旧行形状 verdict=hit?'block':'approve'，旧源回退=旧表零新源时有行走原路径）；`_getVerdictCondition` 改读 config.tpaGate.lines。
- **行为变化（刻意）**：`_walletRoutedBuyBnb` 恒维护——FA 自身 `gmgnUserPct` 因子不再受「实验无 TPA 段」开关影响（旧语义恒 null → 现恒可算；条件串引用带 IS NULL 臂的存量实验行为从 null→数值，上线前须跑 scan-unknown-factor-conditions 确认，台账留档）。

**验证**：新单测 `scripts/_test_tpa_gate.cjs` 28 断言（线边界恰线/∞/null/gmgnExempt/top5 截断/快照键全集/insufficient-fail fail-open/行五态/FAKE_CLIENT 反证/decideGateLayer 链序与 primary）；`_test_gate_layer` C3a 等 60 行期望同步；全量单测 309 文件对 HEAD 基线 worktree 逐一对拍——**零新增失败**（24 个存量失败全部先于本案存在：parallel 会话遗留的版本钉/源码锚/F2 票数等，已顺带修 4 个纯版本钉〔FP51→FP57：act_front_gate/crash_form_gate/factor_prebuy_check/stall_restart〕+factor_prebuy G/AC 节按 FP51 线 3→2 语义改夹具）；signals 页五层冒烟 62 通过（60 门）。

**182 引擎 A/B 结果（2026-11-29 落档；四臂=集合窗 090d2d6d × w1003 双窗各基线/TPA 臂；TPA 臂=resolveGateActivation 缺省激活补丁〔worktree，不并主线〕+ 默认线 2/0.3）**：
| 窗 | 臂 | 票 | 胜率 | 净额 | 收益率 |
|---|---|---|---|---|---|
| 集合窗 | 基线 9c4cf824 | 390 | 51.0% | +9.4906 | +12.17% |
| 集合窗 | TPA 216411d8 | 33 | 63.6% | +2.8370 | +42.98% |
| w1003 | 基线 592b9f42 | 419 | 43.4% | +14.7962 | +17.66% |
| w1003 | TPA 8f1718a3 | 67 | 34.3% | +3.8321 | +28.60% |

TPA 门分布：集合窗 assessed 523 / hit 484（全 low_score；ratio 臂 482/484 为 ∞ 空转）/ gmgnExempt 0；w1003 assessed 729 / hit 649（low_score 639 + low_zhuang_ratio 10）。拦截对拍（token 级 FIFO pnl，同 tmp-tpa-window-scan 口径）：**集合窗拦 369 token 省面 −4.17（166 亏）vs 误伤 +10.89（191 赢）→ 净 +6.72 好票被拦；w1003 拦 410 token 省面 −4.68 vs 误伤 +15.62 → 净 +10.94 被拦**——默认线独立成门不可用（误伤 2.6×省面）。**线扫描（已落库数据零重跑）**：score≤0.8/1.0/1.2/1.5/2.0 各档净额全正（拦越多误伤增长越快，无净负区间）——score 低分轴无「省面>误伤」的可用线。**正信号=放行集质量**：TPA 放行成交的票显著好于基线平均（集合窗 33 票基线 23 赢 +3.22/10 亏 −0.16=70% 胜率 vs 基线 51%；w1003 67 票盈亏比 3.1:1 净 +4.16 BNB）——score 的判别力在「高分=好票」侧，不在「低分=坏票」侧。**事故留档**：A/B 首轮 TPA 臂零交易（`GL.fpEffectivePass is not a function`——导出遗漏，skip 短路掩盖，D1t 回归已补）；门段留痕缺 hit 键（三元组只活在门行，段内补 hit+E4 锁）。**新钱包 2.2 豁免删除 + 线校准两轮 A/B（2026-11-30 用户裁定「新钱包的 2.2 分极大的干扰了结果，调整成给原始分，然后再试试」；commit `9544bbba`）**：

**⚠ 2026-11-30 T266 续更正（引用下文两轮线校准前必读）**：下文 A/B 的钱包画像建立在一个回测引擎事故上——`BacktestEngine._loadWssTicks` 组装的回放 tick 只带 `timestamp`，TPA 钱包索引按 `t.block_time` 取时间，缺字段的行被静默过滤，画像只剩被门层 mem pull 就地补过的票上的 ticks（修复 `ensureTicksBlockTime`，单测 `_test_backtest_tpa_tick_time`）。集合通道修复前后同为线 2 放行 1/390（钱包历史只有集合票自身 ticks；上表 33 票是「带 2.2 新钱包中性分 + 画像残缺」两项叠加时的结果，未单独拆过）；窗口通道影响大（T266 口径下 3 → 35 票）。**「默认线 2 全拦」「0.5 线两窗皆负」两条证据不再成立，须在修复后代码重跑**（✅ 已重跑，见 T266 续二：线 0.5 两窗不再为负〔集合窗持平、w1003 ROI +1.40pt 净额 −1.00 B〕；线 2 集合窗仍整窗被拦〔钱包历史薄〕；**用户裁定 TPA 门维持不激活**）；全档见 T266 续 / 续二。
- 代码：wallet-scorer 删 BSC 新钱包 2.2 中性分豁免（scoreTokenFromHolders 内块+常量+导出）；creator 1.5 门（母版 2026-08-19 独立裁定）不动；THESIS 案源回归被拦形状断言锁定（_test_wallet_scorer 204 断言）。行为变化：新钱包回归 scoreProfile 原始分——0x4651d249 案 token 总分 1.79→0.993（前 8 大持仓者 2.2→0.85~1.04）。
- A/B ①默认线 2（worktree 激活补丁同 T264）：score 全域压缩下移（mean 1.79→0.95）→ **线 2 变成几乎全拦**——集合窗 530/531 拦、仅成交 1 票；w1003 成交 36 票 +1.01。
- 线扫描（token 级）：**低分尾桶首现净负区间**（2.2 时代无任何净负线）——集合窗 score≤0.5 拦 9 票 6 亏 2 赢净 −0.058；w1003 ≤0.6 净 −0.067（样本小）。
- A/B ②scoreThr 0.5（worktree DEFAULT_LINES 补丁）：**引擎 A/B 两窗皆负**——集合窗 380 票 +7.5573/+9.94% vs 基线 390 票 +9.4906/+12.17%（−1.93B）；w1003 392 票 +11.8957/+15.17% vs 基线 +14.7962/+17.66%（−2.90B）。拦截集对拍本身 4 亏 −0.070/5 赢 +0.188 误伤>省面；接棒链（同 token 它腿照买）把 token 级省面吃掉——**「fire 点扫描净负 ≠ 引擎收益」第三实例**（memory 铁律：门效果必须引擎 A/B）。
- **TPA 拦截门路线三连否证**（默认线 2 误伤 2.6×省面 / 0.5 线引擎负 / 全拦失效）：按用户裁定保留不激活、实现留档；唯一持续正信号=放行集质量（高分票好），正向用法待另案。

**损失过滤能力全面分析（2026-11-30 用户指令「对集合窗做一次全面的信号发出层因子以及因子门的损失过滤能力分析」；基线臂 9c4cf824，脚本 tmp-t264-loss-analysis.cjs，完整输出 logs/t264-loss-analysis-2026-11-30.txt）**：

*口径*：票级 FIFO pnl（390 票 +9.4906 与 stats 逐位对拍 ✓）；发出层因子=买信号 metadata.trendFactors（fire 时刻 350 键快照，仅执行信号落库）；门臂=metadata.factorCheck.gates 三元组；⚠拦截对拍量的是「拦截集 pnl 质量」非「门链边际贡献」（被拦信号 token 常被它腿接棒成交，边际需引擎重跑）。

*B 发出层因子（全 350 键 AUC vs 亏损标签）*：**AUC 全域 ∈[0.357,0.615]，单轴无强判别**（信息论边界全键覆盖式确认）。方向一致的三族：①famous/聪明钱「距上次买入秒数」族全 AUC<0.5——sinceLastFamousAnyBuySec 0.357（58 覆盖，0~19s 桶亏损 73% → 最老桶 25% 单调）、famousSellPendingSec 0.377（39）、sinceLastSmartBigBuySec 0.380、sinceLastFamousBigBuySec 0.392——**famous 刚买过的票买点=接盘风险**（与卖侧 famous_hold/smart_hold 同源，买侧方向相反；与金狗 famous 涌入正面信号的关系=时间窗差异，早期进场 vs 接最后一棒待区分）；②活跃度/追高族全 AUC>0.5——actTotalBnb15s/60s/30s/90s 0.572~0.577、priceTrendSlope 0.583、chg300Pct 0.564、riseSpeed 0.571、max5sRisePct 0.562、actNewTraders 0.565——**信号时刻盘面越热越容易亏**（⚠与现行 AF 门拦 low 的方向相反：数据显示 low/死盘是安全桶）；③过早买入——age/sinceFirstTradeSec AUC 0.42（<1.3min 桶亏损 55% vs 6min+ 36% 单调）。单调性最好单因子=quietExitVsLaunchPct（31%→59% 亏损率单调，132 覆盖）。

*C 门臂拦截对拍*：**现行门体系在集合窗是「反向过滤」——所有七类拦截集净额全正（误伤>省面）**，多数臂精度 <45.1%（基线亏损率）=比随机还差：af_act_level 拦 513（亏 73/赢 104，净 +1.35，精度 41%）、holder_trend_loss 209 拦（+0.91）、crash_numeric 225 拦（+0.64）、act_idle 179 拦（+0.38）。**精度 >55% 且可用的只有三条**：tail_no_buyer 57%（28 亏/21 赢）、fam_holding 57%（12/21）、malicious_dump 55%（11/20，唯一净负 −0.069）+ 小样本 arb_bot_holdings 100%（2 票）。类别聚合：liquidity 拦 960 净 +2.90 / participation +1.65 / entry +0.64 / dumping +1.18 / famous +0.54 / organized +0.01 / anti_cheat −0.006——**门链拦掉的好票系统性地多于坏票**（其价值在「换胜率/控频率」，不在「纯省损失」）。

*D 漏网面*：执行亏损信号 302=零命中 68（22.5% 盲区）/ 命中未激活 108（35.8%）/ 被拦 126（41.7%，它腿接棒）。**未激活命中集无一是净负**（af 未激活命中省面 −1.78 vs 误伤 +5.86=3.3×；pvp 同形状）→ 扩大激活堵漏网无利可图。拦截集高度重叠（af∩crash_numeric Jaccard 0.45 等）——同一批票被多臂重复拦、且都是误伤为主。

*结论*：①买侧 fire 时刻单轴判别力不足，唯一可解释结构=famous 接盘/追高热盘/过早三族弱信号；②现行 FP/AF 门链「损失过滤」能力在集合窗不成立（反向过滤），三条 55%+ 精度臂可保留观察；③AF 拦 low 的方向与数据相悖——**亏损桶是 high 活跃（追高）**，可考虑活跃度门方向修正的研究（⚠AF 门拦 low 同时承担死盘防呆职责，不可直接翻转，需独立分析）；④候选立法方向：买侧「famous 刚买接盘」门（sinceLastFamousAnyBuySec 短窗拦）——样本小（58）且与金狗 famous 进场正面信号有时间窗矛盾，先观察不立法。

**打磨方向**（按用户裁定保留不激活）：score 转「好票确认/放行」正向用法或与边界票组合门；ratio 臂需重估口径（∞ 主导）；线若独立用仅在 ≤1.0~1.2 且须组合门。

**余留**：① **182 部署 + 虚拟 TPA 门全窗重放**（默认线 hit 集=score≤2∨ratio≤0.3 拦截/省面 vs 误伤统计）待跑；② **引擎 A/B**（tpaCheck:'active' 对拍实验 vs 基线，集合窗+w1003 双窗：拦截集=hit 集验证 + 回测耗时增量）待跑——测试期开启=目标类型 policy 加 `tpaCheck:'active'`+bump PT92；③ **无效应预案**（2026-11-29 用户后续裁定「倒是也不着急，如果不好用，可以保留一下不激活就好，因为具体实现尚未打磨」）：A/B 无效应 → **保留不激活**（缺省 skip 本就是观察模式，代码/门层/页面全部留档，实现待打磨），不整链删除；④ live 冒烟（观察信号延迟/启动回填行数；position-analysis 页双源；signals 页 tpa 卡）；⑤ 旧实验 config 的 tokenPositionAnalyzer 段静默忽略（不校验不拒启）；本地 web-server 须重启才有新 validateLegs 与 PositionAnalysisService。

**T263 续：卖腿确认窗取值引擎对拍（2026-11-29 用户「下跌趋势确认腿改成普通确认窗，普通情况应该是 冻结 1500ms · ≥3 tick · 上限 60s。一般来讲我们在卖出阶段，冻结 1.5 秒就够了，但这个也是我拍的。我建议回测一下」+「其它卖出臂，难道都是 冻结 3500ms · ≥5 tick · 上限 120s？我记得只有某一两个策略是这样的」+「请使用 6e064849 对应的集合进行测试吧」）**

**起底——v76（T263 前）20 条卖腿的实际生效值**（回答「只有某一两个」）：腿上显式写过去抖的只有 4 条且都只写了一部分（止损 −30 `minTicks:8`、pump 失衡 `2/2000`、famous 进场撤离 / trim 腿 A `0/2000`）；6 条旁路（断流双臂 / 做市破位 / 下跌趋势确认 / 高浮盈保护 / trim 腿 B）；**其余 10 条腿上什么都没写，走的是引擎级缺省**——3500ms 来自 `default.json`、5 tick 来自实验配置（现存 59 个实验全部带 `sellDebounceMinTicks:5`）、120s 是引擎兜底。v77 只是把这 10 条腿实际在跑的值原样写上去。

**方法**：182 worktree `/home/ubuntu/richer-js-t263`（detached `af5e0054`，因子代三门零 Jev），串行一次一个实验，工具 `scripts/tmp-t263-ab-packs.cjs`（对拍包构建）/ `tmp-t263-ab-report.cjs`（报告）/ `tmp-t263-parity.cjs`（成交层逐笔对拍）。两个窗、同一批买入逐臂相同（Δ 全部来自卖出侧）：
- **集合** `pt三窗-steady_trend_climb`（`090d2d6d`，steady 类型持仓；390 票 / 投入 78 B；基底与 `t259d-verify` 6e064849 同集合同配置）
- **全局窗 w1003**（10-03 00:00 ~ 10-05 00:00，全部点位类型；419 票 / 83.8 B；基底 `t259b-splitbuy-w1003` 21d1682b）

**有效性的两个前置核对**：① **等价性**——主包 v77 跑在新代码（a0）/ 新代码重跑（rep）/ 旧代码 `d63d3a53`（T259e）三臂成交 935 笔逐笔相同、390 票 PnL 逐位相同：T263 重构行为中性，且回放在同一时段内确定。② **跨时段漂移**——同为 v76 形状的 `t259d-verify`（11:38）/ `t262-a2-spt2`（10:55）/ a3（13:57）互差 ~15 票、±0.16 B（买入门输入的 DB 快照随时间漂移，如新钱包画像），**跨时段的「vs verify 13.62%」不可当噪声底；只有同批对拍有效**。

**核心发现——冻结时间几乎不起作用，卡的是 tick 证据门**：v77 现状下确认窗腿的实际等待**100% 超过 3.5s 窗口**（回放虚拟时钟按 tick 推进，稀疏票凑满 5 笔新 tick 要十几到几十秒）：

| 腿 | 全局窗 w1003（v77） | 集合（v77） |
|---|---|---|
| P10 高点停滞 | 92 笔·等 29.1s·中位 22.5s | 108 笔·等 28.9s·中位 23.0s |
| 下跌趋势确认 | 50 笔·等 17.1s·中位 11.0s·成交均浮盈 −14.4% | 108 笔·等 16.8s·中位 10.0s·−14.7% |
| 止损 −30（证据 8tick） | 21 笔·等 24.5s·中位 4.0s·**成交均浮盈 −42.0%（触发线 −30%）** | 0 笔 |
| P11 −25 减 1 卡 / P7 / −35 / −15 | 10.0s / 15.8s / 9.1s / 11.4s | 13.7s / 10.9s / 6.0s / 9.0s |

「1500ms · ≥3 tick」的实际等待是中位 3~15 秒（全局窗：高点停滞 14.0s、下跌趋势确认 7.0s）；「纯 1.5s」（0 tick）才是中位 2~3 秒。

**结果（ROI=PnL÷投入，毛口径，与 verify 13.62% 同口径）**：

集合（390 票）：

| 臂 | 配置 | PnL B | ROI | 对 v77 |
|---|---|---|---|---|
| a0 | v77 现状 3500/5/120 | +9.4906 | 12.17% | — |
| a2 | 仅下跌趋势确认腿 → 1500/3/60 | +9.6807 | 12.41% | +0.19 B（66 好 / 31 差） |
| a7 | 仅下跌趋势确认腿 → 纯 1.5s | +9.7958 | 12.56% | +0.31 B（80 / 35） |
| **a3** | **下跌趋势确认腿 → 立即卖（v76 行为）** | **+10.4172** | **13.36%** | **+0.93 B / +1.19pt（107 好 / 33 差）** |
| a1 | 12 条普通窗腿 → 1500/3/60 | +9.6103 | 12.32% | +0.12 B（123 / 66） |
| a6 | 12 条普通窗腿 只证据门 5→3 | +9.5257 | 12.21% | +0.04 B（102 / 65） |
| a5 | 12 条普通窗腿 → 纯 1.5s | +9.6112 | 12.32% | +0.12 B（134 / 75） |
| a4 | 15 条全 → 1500/3/60 | +9.6103 | 12.32% | 与 a1 逐位相同（4 条特殊腿在此集合无成交差异） |

全局窗 w1003（419 票）：

| 臂 | 配置 | PnL B | ROI | 对 v77 |
|---|---|---|---|---|
| w0 | v77 现状 | +14.7962 | 17.66% | — |
| w1 | 12 条普通窗腿 → 1500/3/60 | +13.4705 | 16.07% | **−1.33 B / −1.58pt（93 好 / 52 差）** |
| w5 | 12 条普通窗腿 → 纯 1.5s | +13.2653 | 15.83% | −1.53 B / −1.83pt（108 / 55） |
| w4 | 15 条全 → 1500/3/60 | +13.5754 | 16.20% | −1.22 B / −1.46pt |
| **w3** | **下跌趋势确认腿 → 立即卖** | **+15.4387** | **18.42%** | **+0.64 B / +0.77pt（49 好 / 11 差）** |
| w8 | 只有止损 −30 → 1500/3/60 | +14.9332 | 17.82% | +0.14 B / +0.16pt（11 好 / 3 差；成交均价 −38.5% vs −42.0%） |
| **w9** | **下跌趋势确认腿立即卖 + 止损 −30 → 1500/3/60** | **+15.5757** | **18.59%** | **+0.78 B / +0.93pt（60 好 / 14 差）** |

**机理（按腿卖出所得）**：卖腿分两类、方向相反——
- **崩盘型腿（下跌趋势确认、止损 −30）等得越久亏得越多**：下跌趋势确认腿卖出时浮盈 −14.4%（确认窗）vs −8.2%（立即卖）；立即卖多出的 14 笔成交来自原本被断流腿/强平腿更晚处理的票（断流 55s 所得 38.80 → 36.91、下跌趋势确认所得 7.79 → 10.95）。**T257 立法原话「一旦失去上涨趋势，就是应该立即卖掉的」被两窗数据支持**；T263 首版给它加的 3500/5/120 确认窗是负贡献。
- **回调/减仓/止盈型腿（高点停滞、−25/−15 减卡、P7、−35 全清）的等待是有价值的**：全局窗把普通窗改短后，减仓腿更早卖出（−25 减 1 卡 54 → 77 笔、高点停滞 92 → 107 笔），随后继续上涨的大赢家仓位变薄——毕业全清所得 9.26 → 7.68、高浮盈保护 12.92 → 11.34；集合上此效应不可见（只有 2 笔毕业），所以集合 +0.12 B、全局窗 −1.33 B。单调：越快越差（3500/5/120 > 1500/3/60 > 纯 1.5s）。

**结论**：① 用户提的「普通 = 1500/3/60」对 10 条继承来的普通腿**否证**（全局窗 −1.58pt）——保持 3500/5/120；② 下跌趋势确认腿**应回到立即卖**（集合 +1.19pt、全局窗 +0.77pt，两窗一致）；③ 止损 −30 腿的证据门 8 → 3 tick（1500/3/60）小而一致的正贡献（+0.16pt，均价 −42.0% → −38.5%）。组合 w9 = +0.78 B / +0.93pt（效应可加：0.64 + 0.14）。**主包改不改、怎么改待用户裁定**（v77 现行仍是下跌趋势确认腿 3500/5/120 确认窗）。

**工具坑留档**：PostgREST `max-rows=1000` 静默截断（[[supabase-postgrest-max-rows]]）——首版报告 `.limit(9000)` 在全局窗只统计到每臂前 1000 笔成交（416 买 + 584 卖「恰好 1000」），得出「买入 416→400」「−2.89pt」的错误拆分；改 keyset 分页后买入逐臂相同 419 票、Δ 全部来自卖出侧。**成交 >1000 笔的实验一律分页**；「买入笔数随卖腿改动而变」本身即是截断的红旗（卖腿不影响买入门）。

**留档（勿删）**：对拍包 9 个 `t263-ab-a1…a9-*`；实验行——集合 a0 `f4f89623` / a2 `d2f957d4` / a3 `f63c3ae7` / a1 `b03216ca` / a4 `3d3a3f94` / a5 `8f93a655` / a6 `91ec98fe` / a7 `4546bc1b` / rep `38b7bc5e` / parity-old `06672f75`，全局窗 `t263-w1003-a0` `64d3e526` / a1 `5f67c58f` / a5 `7993c1ea` / a4 `9d0d435d` / a3 `01f81560` / a8 `7bfab15e` / a9 `2a1629b5`。**余留**：① 主包是否按 ②③ 改（待裁）；② 普通窗反方向（更长 / 更多 tick，如 3500/8、5000/8）未扫——单调趋势提示值得试；③ 止损腿纯时间 / 更短证据（1500/1、1500/0）未扫；④ 跨时段 DB 快照漂移的具体输入未定位（疑 `gmgn_wallet_profiles` 30d 滚动窗 → `freshWalletHoldPct`）。

## T265 卖出体系重整：卖腿 20 → 9（止盈 / 止损 / 特殊情况）+ 被门拦截的卖腿按腿起冷却 + 断流腿单臂化 + 第六门「强下跌趋势」（2026-11-30 用户裁定；commit `a1cf13f9` / `8cda6b67`，主包 v77 → v78）

**用户原话（五轮递进）**：①「当前，卖出腿杂而乱，尚未形成一个体系，导致卖出点位本质不可控，不可靠，极难改进。我这边想做一下一个卖出体系系统的整理，将卖出策略分类，落定，不符合当前理念的细节需要修改。卖出策略主要分为止盈/止损/特殊情况处理三个部分，其中止盈分为两类： 1. 毕业止盈，两臂不需要改动； 2. 收益 100% 止盈1卡，将 "chg5Pct < 0 AND chg30Pct < 0" 替换为下跌臂检测，检测到小幅度的下跌即可，去抖改为 1500ms，冷却时间改为1分钟；（这一臂止盈，主要为了让利润持续但是又不能下跌太多） 止损也分为两类： 1. 断流止损，只保留一个发出条件，就是 idleSecSinceLastSubstantialTick >= 55 即可，冷却时间 10 秒，也就是如果断流，每 10 秒发出一次全卖信号，这个信号可能被后续的因子过滤拒绝； 2. 下跌止损卖出：基于下跌检测，检测下跌趋势形成，一旦形成全部卖出；（去抖改为2500ms，冷却时间 10 秒） 特殊情况处理： 1. 尖刺上涨，检测价格出现超短时间大幅度拉升，卖出1卡，去抖改为 1500ms，冷却 60 秒； 2. 做市破位策略保留。」+「请完成本策略修改，然后进行回测验证，我预计这个策略在早期还是会有很多问题，我们随后一一修正。」②两轮提问的裁定：删除范围「保留硬止损 −30 作兜底」；下跌止损「恐怕需要一个比较复杂的逻辑，可能是多个腿，fallLegSec >= 15 AND fallLegDepthPct >= 15 可以作为第一个（12% 有点小，改成 15% 吧）。例如如果下跌腿很短，但是同样幅度比较大，恐怕也是要卖的，可以慢慢丰富」；止盈小跌「出现确认下跌腿即可（≈5%）」；尖刺「5 秒内涨 ≥30%」+「要求浮盈 ≥20%」；去抖「带 ≥3 tick，上限 60 秒」。③回测中途：「有结论了吗？当前只有 持续上涨 这一买入臂的效果是调优过的，建议使用 090d2d6d 集合测试，其它测试仅作为辅助就好」「初步选择一个效果还不错的策略，然后跑一下回测，我对数据进行一下观察，先不搞太多回测了」。④方向：「下跌止损 A（腿龄 ≥15s ∧ 回撤 ≥15% 就全清） 高市值/超高市值的 pointType 可以 拒绝这个腿； 然后再增加一下 腿龄 ≥30s ∧ 回撤 ≥20% / 25% / 30% 这几个腿，看看让不同市值范围怎么接纳这些腿」「你初步尝试一下，不要过度测试，我需要先看到一个效果还不错的基线，然后通过我的指示再调整」。⑤方法：「实现方法上，可以给高市值增加一个 "强下跌趋势" 的因子门，如果这个门检测到下跌趋势不够，那么就把这个信号过滤掉。 还是维持 信号触发是触发，过滤是过滤的原则。」

**规则（现行，主包 v78 卖 9 腿；数组顺序 = 评估顺序，同优先级先评前者）**：

| # | 类 | 库内 id（信号位置 id） | p | cards | 次数 | 冷却 | 去抖 | condition |
|---|---|---|---|---|---|---|---|---|
| 0 | 止损 | `stallStop`（`sell_0_0`） | 0 | all | 不限 | 10s | 立即卖 | `idleSecSinceLastSubstantialTick >= 55` |
| 1 | 特殊 | `mmShapeBreak`（`sell_1_1`） | 1 | all | 不限 | — | 立即卖 | 原样（做市票失去节奏且浮亏） |
| 2 | 止损 | `downtrendStopA`（`sell_2_1`） | 1 | all | 不限 | 10s | 2500ms·≥3tick·60s | `fallLegSec >= 15 AND fallLegDepthPct >= 15` |
| 3 | 止损 | `downtrendStopB`（`sell_3_1`） | 1 | all | 不限 | 10s | 2500ms·≥3tick·60s | `fallLegSec >= 0 AND fallLegDepthPct >= 25` |
| 4 | 止损 | `hardStopLoss`（`sell_4_2`） | 2 | all | 不限 | — | 3500ms·≥8tick·120s | `profitPercent <= -30`（原样，兜底） |
| 5 | 止盈 | `graduationTakeProfit1`（`sell_5_3`） | 3 | 2 | 1 | — | 3500ms·≥5tick·120s | `graduationProgress >= 0.9`（原样） |
| 6 | 特殊 | `spikeUpTrim`（`sell_6_5`） | 5 | 1 | 不限 | 60s | 1500ms·≥3tick·60s | `chg5Pct >= 30 AND profitPercent >= 20`（新腿） |
| 7 | 止盈 | `profitTakeProfit100`（`sell_7_7`） | 7 | 1 | 2 | 60s | 1500ms·≥3tick·60s | `profitPercent > 100 AND fallLegDepthPct >= 5` |
| 8 | 止盈 | `graduationTakeProfit2`（`sell_8_8`） | 8 | 2 | 1 | — | 3500ms·≥5tick·120s | `graduationProgress >= 0.98`（原样） |

- **改造对照**：v77 的 20 腿里保留 4 条原样（做市破位 / 硬止损 −30 / 毕业①②）+ 改造 3 处（断流 almost+base 双臂 → 单腿 55s；`trendLostSell`〔限 steady ∧ 浮亏或贴发行价 ∧ 12%〕→ 下跌止损A〔全部持仓、15%〕；收益100%止盈的条件与冷却）+ 新增 2 条（下跌止损B、尖刺上涨）；**移出主包 12 腿**=回撤保护 6 条（-25 全清 / -25 减 1 卡 / -35 全清 / -15 锁盈 / 高点停滞 / 市值拱形）+ 高浮盈保护 + pump 失衡 + 时间止损 + famous 三条（进场撤离 / trim A·B）——腿定义留档 `af5e0054`，对拍包 `t265-ab-v77-frozen`（v77 定义原样）；FA 键全部照常计算，`pump_arm_hold` 门在主包内成为不可达路径。
- **写法上的刻意选择**：下跌止损B 写 `fallLegSec >= 0 AND …` 是为了带上「下跌趋势腿」签名（卖出过滤门按 condition 含 `fallLegSec` 识别 → famous / 聪明钱不拦，T257）；收益100%止盈**不含** `fallLegSec`（不继承该豁免，门控行为保持）。T257b「下跌趋势确认 ∧ 亏损」豁免深度线同步 12 → 15（`factor-sell-filter.js` 常量，与 A 同线——否则豁免比腿先触发）。

**引擎语义变更（全局，不随包回滚）**：① **卖腿被卖出过滤门拦截 = 一次已发出的卖信号**（「如果断流，每 10 秒发出一次全卖信号，这个信号可能被后续的因子过滤拒绝」）——`cooldownSec` 自「成交后起算」改为「卖出信号发出后起算」：`TokenPool.touchStrategyCooldown` 只写钟不计次（`maxExecutions` 仍只数成交）；两引擎首评 + fire 重评的 `fsf.blocked` 分支各一处（回测用虚拟时钟）；冷却中 `StrategyEngine.evaluate` 跳过该腿 → 被拦的高优先级腿不再挡住低优先级腿（被拦的断流腿不再挡住硬止损），期满重试；无 `cooldownSec` 的腿零变化。② `stallTriggerContext(factors, leg)`：tier 随触发腿——单腿 55s 的卖出 `tier:null / effectiveSec:55`，不再被标成「almost_launch 域延长 90s」；条件串含 `idleSecSinceLastSubstantialTick >= 90` 子句的存量腿 / 未传腿 = 按因子派生（原行为）。③ `buildStallLegConditionSingle()` 新增（旧 OR 单腿 / 双臂 builder 保留 = 存量包与回滚基线）。

**页面**：实验详情页「卖出腿一览」加「次数」「冷却」两列（卖出策略的腿级参数可见；冷却悬停说明「成交或被卖出过滤门拦截」）。其余三页去抖展示随包自动变为九腿分布。

**对拍一：九腿首版 vs v77（同批串行，2026-11-30 01:18~02:25 UTC；代码 182 worktree `richer-js-t263`@`af5e0054`〔旧〕/ `richer-js-t265`@`a1cf13f9`〔新〕）**：

| 窗口 | 臂 | 票数 | PnL(B) | ROI | 胜率 | 卖出成交 |
|---|---|---|---|---|---|---|
| **集合 090d2d6d**（主测；基底 9c4cf824） | v77 腿 @旧代码（改前真身） | 390 | +9.4906 | 12.17% | 199/390 51.03% | 545 |
| | v77 腿 @新代码（隔离引擎改动） | 390 | +9.4860 | 12.16% | 199/390 | 544 |
| | **v78 九腿首版** | 390 | **+7.5955** | **9.74%** | 205/390 52.56% | 410 |
| | v78 去掉下跌止损 A+B（归因） | 390 | +8.8548 | 11.35% | 190/390 | 452 |
| w1003 全局 48h（旁证；基底 592b9f42） | v77 腿 @旧代码 | 418 | +14.9962 | 17.94% | 182/418 | 592 |
| | v77 腿 @新代码 | 419 | +14.7605 | 17.61% | 182/419 | 584 |
| | **v78 九腿首版** | 419 | **+11.9710** | **14.29%** | 192/419 45.82% | 468 |
| | v78 去尖刺上涨腿 | 419 | +12.0802 | 14.42% | 191/419 | 441 |
| | v78 去下跌止损B | 419 | +11.4324 | 13.64% | 190/419 | 470 |
| | v78 去下跌止损 A+B | 419 | +16.0301 | 19.13% | 168/419 | 504 |
| | 下跌止损只在亏损时触发（候选） | 419 | +14.1334 | 16.87% | 155/419 | 493 |

- **引擎改动影响可忽略**：v77 腿在新旧代码上集合窗 −0.0046 B（2 好 / 2 差 / 386 同）、w1003 −0.24 B（含新代码多买 1 票）→ v77n ↔ v78 的差可全部归于卖腿。同码重跑（v2 首跑的集合窗 v77o `7389b1a2`）逐位相同 +9.4906。
- **九腿首版比改前差**：集合窗同代码 **−1.8905 B / −2.42pt**（胜率 +1.54pt；票级变好 116〔+2.80 B〕/ 变差 76〔−4.69 B〕/ 不变 198）；w1003 −2.79 B / −3.33pt。
- **根因 = 下跌止损A 把赢家在正常回撤里全清**（集合窗逐腿）：A 168 笔——盈利中卖出 70 笔（均 +51%）/ 亏损中 98 笔（均 −15.4%）；B 20 笔——盈利中 12（均 +45.6%）/ 亏损中 8。tick 级：A 盈利侧成交后 30 分钟内 **54% 创出 ≥+20% 高点（29% ≥+50%）**，亏损侧 27%；v77 亏损侧的「下跌趋势确认」是 24%。变差最大：김현식 `0x16d6…7777`（v77 毕业全清 +1.365 → A 在 +201% 清 +0.402）、제로、duanju、章鱼、AGI、MAI、金鲨号——w1003 上变差前 7 票里 6 票在 v77 是毕业离场。
- **归因（w1003）**：两条下跌止损合计 **−4.06 B**（去掉后 +16.03 B / 19.13%，反超 v77；变好 58〔+10.57 B〕/ 变差 146〔−6.51 B〕）；**B 单独 +0.54 B**（短腿深跌腿是正贡献）；**尖刺腿 −0.11 B**（≈零；27 笔成交里 17 笔在入场 60 秒内触发）；只在大市值生效的「只在亏损时触发」+2.16 B 但胜率 45.8 → 37.0%。
- **按卖出时刻市值分档**（v78 下跌止损成交后 30 分钟反弹 ≥+20% 占比，集合窗 / w1003）：地板 24% / 20%，低 29% / 30%，中等 52% / 56%，高 67% / 76%，超高 100% / 67%——A 在地板 / 低市值是真止损，在中等以上越来越偏洗盘。

**第六门「强下跌趋势」（SG2，用户裁定⑤；commit `8cda6b67`）**——触发是触发、过滤是过滤：卖腿不动（A 仍 15s·15%、B 仍任意腿龄·25%），在卖出过滤门层加第六门 `strong_downtrend_hold`（链序末位；留痕版本 SG1 → SG2）：
- **管辖**=触发腿是下跌止损腿（condition 引用 `fallLegSec`）；**判据**=`fallLegSec >= minLegSec ∧ fallLegDepthPct >= minDepthPct`，强度线取**本信号卖出点位类型的 policy.strongDowntrend**（注册表）；未设 = 本类型不激活（下跌止损照 15s·15% 触发即放行）；因子缺失 = 无证据不算强；恒开随类型 policy（无实验级段，与 famous_hold 同款）。
- **不够强 → 过滤掉该卖信号**（被拦 = 视同腿未触发，T265 冷却 10s 后重试，强度够了再放行）。未在卖腿选择层引入「类型排除腿」：被拦的 A 进冷却期间其余腿照常评估，无遮蔽。
- **强度线初值**（`STRONG_DOWNTREND_LINES`，待调）：高市值 **30s·20%**、超高市值 **30s·30%**；中等 / 低 / 地板未设。用户原话里的三条线（30s·20% / 25% / 30%）不单列成腿——A 的触发条件是其超集，功能等价，卖腿表保持 9 条。
- **对拍二：基线（集合窗，实验 `t265-coll-sg2` = `0e30e845-9612-4440-bed9-18c1d3552d45`，03:04 UTC）**：

| 版本 | PnL(B) | ROI | 胜率 | 卖出成交 |
|---|---|---|---|---|
| v77（同代码） | +9.4860 | 12.16% | 199/390 51.03% | 544 |
| v78 九腿首版 | +7.5955 | 9.74% | 205/390 52.56% | 410 |
| **v78 + 强下跌趋势门（基线）** | **+9.5402** | **12.23%** | 204/390 52.31% | 423 |

  相对九腿首版 **+1.9447 B / +2.49pt**（胜率 −0.26pt；10 票变好 +2.92 B / 16 票变差 −0.98 B / 364 票不变）；相对 v77 +0.05 B / +0.07pt（胜率 +1.28pt；114 好 +3.24 B / 77 差 −3.19 B / 199 同）。门共过滤 A 29 次（24 票）、B 17 次（17 票）。例：김현식 在超高市值档 15s·21.7% 被过滤 → 毕业全清 +1.365（首版 +0.402）；MAI +0.231 → +0.801；제로 +0.201 → +0.526。基线逐腿：断流止损 202（202 票，均 +6.3%）、A 164（盈利侧 65 均 +40.7% / 亏损侧 99 均 −15.5%；被强下跌趋势门拦 29）、B 20（被拦 17）、收益100%止盈 20（13 票，均 +190%；之后 8 票由 A 全清）、尖刺上涨 13（12 票）、毕业全清 3 + 毕业① 1。w1003 上未跑基线（用户裁定③：集合窗为主、不过度测试）。

**问题清单（供逐条修正，均未处理）**：① 强度线初值是拍的——中等 / 低 / 地板未设线：中等档 A 的盈利侧成交卖后 30 分钟 54% 反弹 ≥+20%（集合窗 42 笔里 35 笔是盈利侧），是下一个最明显的候选；② B（闪跌腿）同受该门管：高 / 超高市值下腿龄 <30s 的闪跌一律被过滤（符合「强下跌趋势」语义，但是否符合意图待确认）；B 在**盈利侧**的成交多为洗盘（集合窗 12 笔盈利侧里 8 笔 5 分钟内反弹 ≥+20%）；③ 尖刺上涨腿：w1003 净贡献 −0.11 B，63% 的成交在入场 60 秒内（DYOR `0xa2dc…` 毕业前被减 1 卡 −0.18 B）；④ 收益100%止盈只卖 2 卡后的余仓没有保护——麦麦 `0xece9…` 止盈 2 卡后由断流止损在 −29% 收尾（峰值 +181%；w1003）；去掉下跌止损的臂里 19 票回吐 ≥40pt；⑤ 确认窗 60s 上限在流动性枯竭的票上强制成交（A 强制 4~6 次；Greg `0x988f…` 等 60s 后在 −19% 成交，v77 的旁路腿高浮盈保护在 +109% 就走）；⑥ 相对 v77 仍变差的票集中在小市值（duanju / 章鱼 被 B 清、AGI 被 A 清在亏损侧）——门按用户裁定只设在高 / 超高市值；⑦ 收益100%止盈 / 尖刺上涨被 famous / 聪明钱在场门拦的次数多（集合窗基线：止盈 famous 17 + 聪明钱 16、尖刺 13 + 8）。

**事故留档**：① **并行会话（T264）清理脚本扫掉本案实验行**——v1 驱动先建 8 行停在 stopped，`/tmp/t264-cleanup-del.js`（按 `trading_mode=backtest ∧ created_at>=2026-11-28` 全扫、只保留其两条基线、任一目标 running 即中止）在 00:57~01:02 UTC 那轮把它们与本案两个原基底 `5d829c99` / `21d1682b` 一并删除，首臂从 01:01:54 起 FK 报错 8211 行作废（kill）；改用该脚本显式保留的两条基线 `9c4cf824`（集合）/ `592b9f42`（w1003，配置与原基底相同），驱动改「逐臂克隆 → 立即启动」（v2/v3）；对方后续脚本已加 `!name.startsWith('t265')`。② 同一时段库侧 PostgREST 报「Could not query the database for the schema cache」（对方级联删除 + 三个引擎并发）：v2 首批 coll-v78 启动即败、其后 6 个克隆全败，行 `a02e08d1` / `5fbdffaf` 留 stopped 零数据；02:03~02:06 再发生一次（w-nstb 首跑作废后重跑）。③ `pkill -f` 匹配到自己的 ssh 命令行把远端 shell 杀了（已知坑）；接续驱动的「无 run-engine 进程」判据用 `pgrep -f` 会被别的会话命令行里的同名字符串假阳性卡死——改按指定 PID 等待。④ 排障时漏 `--dry` 实建了一行克隆 `80b839d1`（w-nodt），直接拿来跑没有浪费。⑤ 对方会话在 01:40 UTC 起的新实验解析到的是本案刚部署的 v78 主包（改包对新启动实验即时生效）。

**验证**：单测——新增 `_test_sell_block_cooldown.cjs` 61（只写钟不计次 / 冷却中跳过低优先级腿顶上 / 两引擎调用矩阵〔回测虚拟时钟〕/ **事故现场反证 = 去掉 touch 即复现「被拦的断流腿挡住硬止损」**〔变异验证：删两处调用 → C1a 失败〕/ 源码锁）；`_test_sell_debounce_leg_config.cjs` 212（主包内容锁按九腿重写：骨架 / 三类逐腿 / 退役零残留 / 单一真相源对锁）；`_test_stall_sell_leg.cjs` 104（I 段：单腿真值表 / 触发上下文随腿 / 三调用点源码锁）；`_test_sell_gate_layer.cjs` 98（SG2：I 段 14 条——注册表线 / 真值表 15 例 / **只增一行不改旧行** / 门行文案 / 两引擎包装层 / 启动防线；D 段随机 policy 带强度线的六门不变式）；`_test_sell_point_type_router.cjs` 54；全量 `_test_*.cjs` 对 HEAD 干净副本两次（a1cf13f9 前 / 8cda6b67 前）均零新增失败（基线 24 个既有失败逐个相同；`_test_replay_yield` C2 压力敏感断言两树同率偶发）。部署——182 `--commit` v77 → v78，库版与部署脚本候选键序无关逐键相同（182 + 本地单行读回）；派生包 `trading-standard-jev` v1（Jev 代基线，卖 9 腿；此前库内无此名）。页面——真实 DOM（本机 Chrome headless）23 项：信号页去抖行为九腿分布且零「almost_launch域延长」、详情页「次数 / 冷却」两列、库页 / 创建页九腿；stub-DOM 渲染冒烟 `tmp-signals-sell-gate-smoke.cjs` 37 项（含 S11：高市值 15s·15% 被过滤 / 40s·22% 放行 / 中等市值不受管）。

**余留 / 待裁**：① 强度线逐档取值（见问题清单①②）；② 主包仍是 v78 九腿 + 代码侧第六门——182 主树未快进（本案代码在 worktree `richer-js-t265`@`8cda6b67`），live / 虚拟实验重启才吃到新代码与新包；③ 本地 web-server 须重启才有新注册表接口（类型卡「下跌强度线」标签与第六门 chip）；门卡里的「强下跌趋势」行不依赖它；④ 库不存历史版：v≤v77 实验的信号页 / 详情页按当前位置 id 展示腿条件——同一位置 id 已换腿（`sell_2_1` 原是做市破位），页面带改版注记；⑤ T263 续的待裁项（下跌趋势确认腿立即卖 / 主包怎么改）已被本案取代；20 个存量包的去抖迁移仍待裁；⑥ 回滚：把 `af5e0054` 的 v77 定义按原名重部署即 v79（182 另有部署前备份 `logs/strategy-trading-standard-v1-before-t265.json`）；引擎改动①②不随包回滚；第六门回滚 = 注册表删掉 `strongDowntrend` 维度。

## T265 续二 卖出反馈修正：下跌止损F（只缩腿龄不降深度）+ 确认窗按卖出点位类型覆盖 + 中等市值强下跌线（短线在涨不卖）+ 第七门「低活跃度断流过滤」（缺省关闭）+ 实验级类型 policy 覆盖（2026-11-30 用户看基线实验 0e30e845 逐票复盘后的六条反馈；commit `dd7b71ba` / `bad4fd75`，主包 v78 → v80〔v79 为误部署的首版内容，见事故留档④〕）

**用户原话**：①「根据我的反馈修一波吧：1. …/signals#token=0x3636…7777 卖出信号发出偏晚，已经没垫背的才卖； 2. 0x7955…7777 价格丝毫未跌的断流，应该等一等； 3. …#token=0xaea8…7777 卖出信号发出偏晚；3. 检查下debounce 是否运行正常 …#token=0x84ff…7777 4. …#token=0x2ef5…7777 没有断流，为啥触发了断流臂；5. …#token=0x43fd…7777 卖早了，市值中等，debounce 需要久一点，卖出的时候不能是买入/或者短线上涨趋势。」②「我觉得对于低市值代币，下跌腿可能 15 秒有点长」③「这个票 0x7955…7777 可以这么处理，增加一个低活跃度代币断流信号过滤门，如果代币在买入点位之前，活跃度就很低，那么它的断流在价格基本不降的前提下，就要宽松些。价格不降低直接过滤断流信号（或者只接纳时间更长的断流卖出，需要数据支持），价格如果降低明显，则接受断流卖出。」

**逐票诊断（基线 0e30e845，工具 `scripts/tmp-t265-case-dump.cjs <实验> <票>`）**：

| 票 | 类型 | 基线发生了什么 | 根因 | 处理 |
|---|---|---|---|---|
| BOOMPIPI `0x3636…7777`（①） | 地板市值 | 下跌止损A +43s 触发（腿龄 104s、深度刚到 15%）→ 3tick 证据凑不齐，**60s 上限强制** → +106s 卖在 −22.3% | 确认窗证据门在成交稀疏票上卡死 | 低/地板市值快窗 1000ms·1tick·上限 3s |
| 김마니 `0xaea8…7777`（③） | 地板市值 | A +53s 触发 → +113s 强制 → −28.0%（证据 2/3） | 同上 | 同上 |
| 章鱼 `0x43fd…7777`（⑤） | 中等市值 | 下跌止损B +88s 触发（腿龄 9s·26%）→ 5s 窗后 +93s 卖在 +35.5%，随后峰值 +439% | 中等市值无强度线（T265 续只给高/超高设了线），短腿闪跌即卖 | 中等市值强度线 15s·15% + blockIfUptrend；中等市值确认窗 8000ms·5tick·60s |
| ODDSCAT `0x84ff…7777`（③′） | 中等市值 | A（59s·18.7%）2500ms·3tick 窗 → 3.0s / 4 证据 → +102s 卖在 −6.3%，4 秒后反弹 | **debounce 按配置正常运行**（不是故障） | 同⑤的中等市值窗 |
| FLAP人生 `0x7955…7777`（②③） | 中等市值 | +86s 断流止损卖出 +1.9%（距峰值 0%），买点前 30s 成交 0.287 B | 断流时价格未跌 | 第七门（**A/B 否证，缺省关**，见下） |
| 币安家族 `0x2ef5…7777`（④） | 低市值 | +55s 断流止损卖出 | 窗内有两笔 0.0099 B / 0.0085 B 买单——**低于足额门 0.01 B 不计水位**，是断流判定贴线，不是断流臂误触发 | 维持足额门 0.01 不动（见「数据支持」） |

**数据支持（182 只读扫描，2026-11-30，基线实验 202 笔断流止损成交）**：①「没有断流为何触发」——卖出前 55s 窗内只有不足额成交的票卖后更差（[0.005,0.01) 桶 57 票 5 分钟中位 −10.7%），足额门调低只会多接刀 → **维持 0.01**。②「断流未跌等一等」——卖出时未跌（回撤 ≤3%）的 109 笔，卖后 5 分钟中位 −6.5%、64% 在 5 分钟内探到 ≤−5%；卖后 30s 内 62% 有新成交但首笔价中位 0%；按买点前活跃度分桶未见有利子群 → 扫描即偏负，最终以引擎 A/B 裁定（下）。

**改动（定稿）**——触发是触发、过滤是过滤；全部走「卖腿菜单 + 类型 policy 门」：

- **包（主包 v80，卖 10 腿）**：① 新增 **下跌止损F** `downtrendStopF`=`fallLegSec >= 5 AND fallLegDepthPct >= 15`（**与 A 同深度、只把腿龄 15s 缩到 5s**；快窗 1000ms·≥1tick·上限 3s；冷却 10s；名「下跌止损F-短腿快确认全清」），**追加在卖腿数组末位**（priority 1；同优先级内评估序=做市破位 → A → B → F；既有 9 腿位置 id 不变，F=`sell_9_1`）——排在 A/B 之前会让 F 在中等及以上市值被强下跌门每 10 秒拦一次、把 A 的确认窗清零（被拦=票级清 pending，单测 F10d 事故现场反证）。② 下跌止损 A/B 的确认窗按卖出点位类型覆盖 `sellDebounce.byType`={中等市值 **8000ms·5tick·60s**；低市值·地板市值 **1000ms·1tick·上限 3s**}（其余类型基础三键 2500ms·3tick·60s 不变）。
- **门侧（代码注册表 `sell-point-type-router.js` / `sell-gate-layer.js`，不进包）**：① 强下跌趋势线**中等市值 15s·15% + blockIfUptrend**（`chg5Pct > 0` 或 10s 主动买额 > 卖额=「短线在涨 / 买入」→ 强度够也过滤；证据缺失=不算在涨）——T265 续遗留问题①落地；高 30s·20% / 超高 30s·30% 不变；低/地板**不设线**（A/B/F 都放行，B「深跌不看腿龄」原意保留）。② **第七门「低活跃度断流过滤」`stall_quiet_hold`（SG3）**：断流止损腿 ∧ `entryActTotalBnb30s < 0.49`（买信号 fire 时刻前 30s 成交额；未锁存 null=不生效）∧ `drawdownFromHighestSinceLastBuy > -3` → 过滤断流信号；`mode='filter'`（未跌即过滤、无上界）/ `'extend'`（只接纳更长的断流：idle ≥ `extendIdleSec` 120s 才放行）。**缺省关闭**（对象维度与 strongDowntrend 同款：缺席=不激活；类型 policy 或实验级覆盖显式写参数才启用；未启用时原始判定照算只展示不拦）。
- **引擎**：① FA 新键 `entryActTotalBnb30s`（`markEntryActivity`：**只有策略买成交点**锁存、写一次、as-of 严格上下界——不直接调 `_activityFactors`〔它只设下界，而锁存发生在晚于 fire 的买成交点〕；手工买 / 重启恢复=null）；T203 续跑携带原信号登记时刻 `signalRegisteredAt`（回测续跑的 fireTs 是重评 tick，不带回去则实盘 `signal.timestamp` 与回测窗口错位）；FactorBuilder 快照白名单透传。② `resolveSellLegDebounce(strategy, typeKey)` 按**本信号卖出点位类型**取确认窗三键（类型取门层分类产物，无产物现分类一次；首真固化；留痕 `metadata.sellDebounce.type`；`maxSellDebounceMs` 计入覆盖窗）。③ 实验级类型 policy 覆盖 `config.sellPointTypes.policy={类型 id 或 '*': {维度: 值}}`（`resolveSellPointTypePolicyOverride` 脏值 throw 拒启；门层各判据一律读分类产物里的有效 policy=注册表 ∪ '*' ∪ 类型专属；审计 `strategyResolved.sellPointTypes.policyOverride`；启动日志逐类型打有效 policy；克隆 `--sell-policy '<json>'`）。
- **页面**：`sell_debounce.js` 镜像 byType（预检文案与服务端逐字相同、`effectiveForType ≡ resolveSellLegDebounce`）；信号页去抖行按本信号类型展示实际生效窗（「冻结 8000ms · ≥5 tick · 上限 60s（中等市值覆盖；基础 …）」）；实验详情 / 创建页逐类型覆盖行；策略库卡片汇总 + **编辑器「按类型覆盖 JSON」框**（此前编辑器保存一次就把主包 A/B 腿的 byType 静默丢掉）；类型卡门 chips：信号留痕无某门键=「—」=该信号产生时门层尚无此门；强度线标签优先取信号留痕的有效 policy。
- **工具**：对拍包 `tmp-t265b-ab-packs.cjs`、驱动 `tmp-t265b-ab-run*.sh`、报告 `tmp-t265-sell-system-report.cjs`（九臂 + 第七门影响面 + 确认窗按类型）、单票复盘 `tmp-t265-case-dump.cjs`、断流扫描 `tmp-t265-stall-scan{,2,3}.cjs`、真实 DOM `tmp-t265b-realdom.cjs`。

**对拍（集合窗 pt三窗-steady_trend_climb 090d2d6d，基底 9c4cf824，390 票 / 投入 78 B；同批串行 2026-11-30 05:03~05:44 UTC；代码 182 worktree `richer-js-t265`@`dd7b71ba`〔定稿臂@`bad4fd75`〕；第七门两模式经实验级 policy 覆盖启用）**：

| 臂 | 实验 | 配置 | PnL(B) | ROI | 胜率 | 票级 变好 / 变差 / 不变（对参照臂） |
|---|---|---|---|---|---|---|
| 续基线 | `0e30e845` | 主包 v78 九腿 + 强下跌门 SG2 | +9.5402 | 12.23% | 204/390 52.31% | — |
| 同代码基线 | `1e83dece` | v78 冻结包 + 基线当时门层状态 | +9.5402 | 12.23% | 204/390 | **≡ 基线逐笔相同**（390 票全不变）——引擎改动在旧配置上零行为变化 |
| 修正首版（F 5s·10%） | `16f8a023` | F + 按类型窗 + 中等市值线；第七门关 | +9.6285 | 12.34% | 197/390 | 对基线 +0.11pt：120（+2.83 B）/ 84（−2.74 B）/ 186 |
| 首版 + 第七门 filter | `a8272391` | 同上 + filter | +8.6620 | 11.11% | 162/390 41.54% | **对首版 −1.24pt**：18（+1.11 B）/ 68（−2.07 B）/ 304 |
| 首版 + 第七门 extend | `5ebdda08` | 同上 + extend 120s | +9.0169 | 11.56% | 169/390 43.33% | **对首版 −0.78pt**：22（+0.97 B）/ 53（−1.59 B）/ 315 |
| 拆解：去掉 F | `7789666a` | 按类型窗 + 中等市值线 | +9.8736 | 12.66% | 195/390 | 对基线 +0.43pt |
| 拆解：只留按类型窗 | `15580dae` | A/B byType（无 F；中等市值线关） | +9.8648 | 12.65% | 198/390 | 对基线 +0.42pt：103（+1.78 B）/ 78（−1.45 B）/ 209 |
| 拆解：只留中等市值线 | `2672c8fa` | v78 九腿 + 中等市值线 | +9.7987 | 12.56% | 199/390 | 对基线 +0.33pt：4（+0.82 B）/ 19（−0.56 B）/ 367 |
| 拆解：F′ 5s·15% | `cc7544d8` | F′ + 按类型窗 + 中等市值线 | +10.1574 | 13.02% | 201/390 51.54% | 对「去掉 F」+0.36pt：30（+0.55 B）/ 5（−0.27 B）/ 355 |
| **定稿基线** | **`26700249`** | **主包 v80 本体、无任何覆盖** | **+10.1574** | **13.02%** | 201/390 | **≡ F′ 对拍臂逐笔相同；对续基线 +0.79pt / +0.6172 B：109（+2.40 B）/ 78（−1.79 B）/ 203** |

**数据裁定（三处与首稿不同）**：
- **F 只缩腿龄不降深度**：首稿按「低市值 15 秒有点长」同时降了深度（5s·10%）——F 成交 91 笔，66 笔在亏损中（均 −10.4%），对「去掉 F」**−0.31pt / −0.245 B**，变差 26 票 −1.55 B 全是 10~15% 浅回调里被提前卖掉的后来赢家（TEMIR +0.376 → +0.093、不对劲 +0.202 → −0.028、给币安的一封情书 +0.165 → −0.018）。改回 15%（只缩腿龄）后对「去掉 F」+0.36pt / +0.284 B（变好 30 / 变差 5 / 不变 355）——F′ 成交 23 笔，腿龄中位 11s。
- **第七门缺省关闭**：两模式皆负。filter：被拦过断流信号的 86 票 Σ +0.48 B（胜 32），之后仍由断流止损卖出 33 票 / 由其它腿收尾 54 票；**用户举例的 FLAP人生 `0x7955…7777` 本身：+86s 断流被过滤 → +870s 由下跌止损A 在 −21.4% 卖出，+0.004 → −0.043 B**（「卖后 3 分钟在 +1~+6%」只是前 3 分钟，之后跌 −32%）。变好的 18 票里有币安家族（+0.001 → +0.037）、羊角（+0.024 → +0.333）、김여정（+0.018 → +0.308）——持有可能等到二次拉升，但概率与幅度都不占优。extend 优于 filter（+0.46pt）但相对关仍 −0.78pt。→ 机制保留、缺省关，启用须显式写参数。
- **低 / 地板市值不设强度线**：首稿曾给低/地板设 5s·10% 线——等于让「深跌不看腿龄」的 B 腿在低市值被强度门拦（3 秒跌 30% 的闪跌要等腿龄满 5s），与「低市值要快」相反；改为不设线。

**逐票复核（定稿 `26700249` vs 续基线 `0e30e845`）**：BOOMPIPI +106s/−0.0445 B → **+49s/−0.0352 B**（下跌止损A，快窗）；김마니 +113s/−0.0559 B → **+61s/−0.0371 B**；章鱼 +93s/下跌止损B/+0.0709 B → **+817s 下跌止损B（高市值档 90s·26%）/+0.4211 B**（+88s 的短腿 B 被中等市值强度线过滤）；ODDSCAT +102s/−0.0126 B → +391s/−0.0109 B（中等市值 8s 窗，中途峰值 +24%）；币安家族、FLAP人生 不变。定稿逐腿：断流止损 185、下跌止损A 170（盈利侧 58 均 +41.3% / 亏损侧 112 均 −12.7%；被强下跌门拦 52）、F 23、收益100%止盈 22（14 票 Σ +5.16 B）、尖刺上涨 13、下跌止损B 7（盈利侧 4 笔均 +113%）、毕业全清 3 + 毕业① 1。确认窗按类型：低市值 127 笔（强制 62）等待中位 3.0s、地板 31 笔中位 4.0s、中等 34 笔（强制 3）中位 8.5s。

**事故留档**：① 同代码基线臂首跑配错——只关了第七门、没关中等市值线（续二新增），与基线门层状态不可比 → 启动 2 分钟后停，行 `a8433fee` 留 stopped；改正为「第七门关 ∧ 中等市值强下跌线关 ∧ 高/超高线原值」后重跑 `1e83dece`。② `pgrep -f` 模式串命中承载本条 ssh 命令的远程 shell，把自己的会话杀了（T265 已记过的坑再犯）——改按 PID / `[n]ode` 形括号写法。③ 库侧 PostgREST「Could not query the database for the schema cache」：fixflt 启动时读毕业事件连续失败（行 `ae9351d3` 留 stopped）、fixext 克隆失败 → 探测库恢复后重跑两臂。④ **误部署**：182 worktree 切换被此前 scp 上传的未跟踪副本（同名脚本已进提交）挡住，`git checkout` 失败，而部署命令没有以「切换成功」为前提就 `--commit`——**主包被升成 v79，内容是已否证的首版（F 5s·10%）**（dry-run 输出里写着 `>= 10`，未拦）；约 20 秒后（05:39:50 → 05:40:08 UTC）切到 `bad4fd75` 重新部署为 **v80 定稿**并核对「主包 ≡ 当前部署脚本」。窗口内没有任何实验创建 / 启动引用主包（05:30Z 起只有本案一个冻结包臂），无人吃到错误版本。**此后部署前置校验（已固化进操作顺序）：`git rev-parse HEAD` 前缀匹配 + 部署脚本 dry-run 断言 F 条件与第七门缺省，任一不满足即中止不部署。**⑤ 报告工具扩写时笔误（`winBySpt` 未定义）——首次出报告即暴露，修正后重跑。

**验证**：单测——新增 `_test_entry_activity_latch.cjs` 20（as-of 严格上下界 / 写一次 / no-op / 两引擎买成交点接线 / 续跑锚 / 端到端第七门结论含缺省关）；`_test_sell_gate_layer.cjs` 123（SG3 七门：J 段第七门缺省关 J0 + 显式启用后真值表 14 例 / filter·extend 两模式 14 例 / 只增一行不改旧行 / 门行文案 / 两引擎行为〔被拦不发卖信号 + 起腿冷却；价格跌了即放行；缺省照常卖〕；I 段中等市值 blockIfUptrend 真值表与两引擎 I6f；F 段包装层 policyById 透传；D 段随机 policy 含第七门开关/模式/参数的七门不变式 30 万帧）；`_test_sell_point_type_router.cjs` 82；`_test_sell_debounce_leg_config.cjs` 279（byType 真值表 / 页面镜像对锁〔非法形状错误文案逐字相同 + 生效窗逐位对拍〕/ 主包十腿内容锁含 F10d、F10f 事故现场反证 / 编辑器保真）；`_test_clone_experiment.cjs` 93（`--sell-policy` N1~N18 含「改激活不动 policy」事故现场反证）；`_test_fourmeme_fa_factors` 白名单登记新键。全量 313 文件对基线零新增失败（`_test_replay_yield` 并发压力偶发，单独复跑 3/3 通过）。冒烟——`tmp-signals-sell-gate-smoke.cjs` 52（七门 / 第七门缺省关 S12d 与显式启用 S12 / 中等市值短线在涨过滤 S11d / byType 去抖行 S14）、`tmp-signals-five-layer-smoke.cjs` 62。真实 DOM（本机 Chrome headless）`tmp-t265b-realdom.cjs` 19 项全过（定稿实验 4 张票的信号页 / 详情页十腿与逐类型覆盖行 / 策略库卡片 + 编辑器 byType 保真 + 预检 / 创建页；页面脚本零异常）。部署——182 `--commit` v78 → v79（误）→ v80（定稿），`tmp-t265b-ab-packs.cjs --check-lib` 主包 ≡ 当前部署脚本逐键相同；派生包 `trading-standard-jev` v1 → v2（卖 10 腿）；`trading-standard-factor` 仍是 v1（卖 19 腿旧版留档——源包已是因子代，派生脚本按设计拒入库）。

**余留 / 待裁**：① **第七门**：已实现、缺省关。是否要在更窄条件下启用（如要求断流时价格不低于买入价、或更低的活跃度线）由用户裁定——本集合两种模式皆负，且 FLAP人生 本身开门后变差；② 中等市值线在已有按类型窗之上**边际中性**（+0.01pt；变好 10 / 变差 10）——单独 +0.33pt 全靠章鱼、duanju 两张（+0.70 B），19 票变差 −0.56 B；它是反馈⑤的直接落地故保留，线值 15s·15% 与 blockIfUptrend 判据（`chg5Pct > 0` / 10s 主动买 > 卖）是初值；③ 胜率 204 → 201（−0.77pt）是 ROI +0.79pt 的代价；④ 回测里确认窗成交落在「证据凑齐后的下一个全局 tick」（实盘由 timer 即时触发）——快窗在回测里等待中位 2~3s，属回测粒度；⑤ 足额门 0.01 贴线（币安家族型）维持不动，是否要给「窗内只有尘埃成交」单独处理待裁；⑥ 182 主树未快进（本案代码在 worktree `richer-js-t265`@`bad4fd75`）；live / 虚拟实验重启才吃到主包 v80；本地 web-server 已重启；⑦ w1003 全局窗未跑（用户裁定集合窗为主、不过度测试）；⑧ 主包 v79 是误部署的首版内容（已被 v80 覆盖，库不存历史版）——v≤v78 实验的信号页 / 详情页按当前库版 v80 展示腿条件：F 追加末位，前 9 腿位置 id 与 v78 相同，腿条件不漂移，仅去抖列显示 byType；⑨ 中止 / 失败行 `a8433fee`、`ae9351d3` 留 stopped 未删（是否删除由用户裁定）。

## T265 续三 第八门「活跃度尚在不小亏离场」（activity_hold，SG4）：下跌止损腿 ∧ 卖出评估时刻近 30s 成交 ≥0.49B ∧ 浮盈在 −10%~0 → 过滤——引擎 A/B 否证，**缺省关闭**（2026-11-30 用户裁定；commit `37df4207`〔首版：中等市值缺省开启〕/ `e22c57e4`〔缺省改关 + 启动日志修正〕，主包不动=v80）

**用户原话**：「“中等市值卖早了”，如果活跃度失去了，我认为卖了也对，但是活跃度尚在则不应该接受小亏离场」

**落地口径**（触发是触发、过滤是过滤——门控配置不进策略包，落成卖出点位类型 policy 的对象维度；与第七门同款）：

- **管辖**=下跌止损腿 A/B/F（condition 引用 `fallLegSec`，与强下跌趋势门同管辖）；**活跃度尚在**=卖出评估时刻 FA `actTotalBnb30s` ≥ 类型线（缺省 0.49 B/30s——与第七门、买入侧 `activity_mid` 同一把尺；缺证据 null=不算尚在）；**小亏**=`profitPercent` 在 (−10%, 0)。三者同时成立 → 过滤该卖信号（被拦=按腿冷却 10s 后重试）。活跃度失去 / 亏到 −10% 及以下 / 缺证据 → 照常放行；硬止损 −30 与断流止损不受管（非下跌止损腿）。
- **每个卖信号恒算全部门**：类型未启用的照算只展示不拦（门行如实写「本类型未启用」）；链序末位，与强下跌趋势门同时命中时 primary 仍是 `strong_downtrend_hold`；被拦 / 成交的卖信号都带 `metadata.sellGateLayer`（`v=SG4` 八行）。
- **开关与参数**：`policy.activityHold = {minActBnb30s?, maxLossPct?}`——对象维度缺席=不激活、`'skip'`=显式关、对象=启用（缺键取 `ACTIVITY_HOLD_DEFAULTS` 0.49 / 10）；实验级 `config.sellPointTypes.policy`（`clone --sell-policy '{"mid_cap":{"activityHold":{}}}'`=只开中等市值、`'{"*":{"activityHold":{}}}'`=全类型）。**注册表五档皆未列=缺省关闭**。

**先于落地的只读扫描（182 `logs/t265c-activity-scan.cjs`，定稿基线 26700249 的下跌止损成交 200 笔）**：「活跃度尚在 ∧ 小亏」44 笔——卖后 1 分钟中位 −9.7%、5 分钟 −15.4%、30 分钟 −18.8%，5 分钟为正的只有 25%，88% 在 5 分钟内断流；换七种「活跃度」口径（总额 ≥0.99 / ≥买点前一半 / 10s 交易人数 ≥2 / 10s 有买 / 10s 买 ≥0.05B / 总额 ≥0.49 且有买 / 10s 净买 >0）无一能把「卖后反弹」分出来，买侧口径更差（10s 有买：14 笔 5 分钟中位 −17.3%）。卖后反弹的那几张（草台班子 −9.4% → 30 分钟 +21.4%、오빠 −7.5% → +58.7%、ヤントウ羊头 −6.1% → +42.1%）被卖时近 10 秒同样只有卖没有买。中等市值下跌止损成交 29 笔里小亏只有 3 笔（ODDSCAT −5.5% → 5 分钟 −7.9%；八嘎狗 −1.2% → +3.8% / 30 分钟 −11.5%）。→ 扫描即偏负，按「门效果必须引擎 A/B」裁定。

**对拍（集合窗 pt三窗-steady_trend_climb 090d2d6d，基底 9c4cf824，325 票 / 投入 65 B；同批串行 2026-11-30 07:07~07:17 UTC；代码 182 worktree `richer-js-t265`@`915a8b75`〔注册表缺省=只开中等市值〕；驱动 `scripts/tmp-t265c-ab-run.sh`，报告 `tmp-t265-sell-system-report.cjs --arms actoff,actmid,actall --driver-log logs/t265c-ab-driver.log`）**：

| 臂 | 实验 | 配置 | PnL(B) | ROI | 胜率 | 票级 变好 / 变差 / 不变（对同代码基线） |
|---|---|---|---|---|---|---|
| 同代码基线 | `8cee1f2f` | 第八门显式关（`{"*":{"activityHold":"skip"}}`） | +9.7492 | 15.00% | 177/325 54.46% | — |
| 只开中等市值 | `1373f343` | 注册表缺省 @915a8b75 | +9.6576 | 14.86% | 176/325 54.15% | **−0.14pt / −0.0916 B：0 / 4 / 321** |
| 全类型启用 | `fcd204a0` | `{"*":{"activityHold":{}}}` | +9.4685 | 14.57% | 182/325 56.00% | **−0.43pt / −0.2806 B：9（+0.2391 B）/ 35（−0.5197 B）/ 281** |

三臂买入票完全相同（Δ 全部来自卖出侧）。⚠同代码基线对定稿基线 `26700249`（+10.1574 / 13.02% / 201/390）买入集 390 → 325：少的 65 票 Σ +0.5491 B，来自其间的 T267 买侧臂 `late_reheat`（代码缺省生效，T267 自己的 A/B 另案）；两臂都买入的 325 票里 4 好 / 2 差 / 319 不变（+0.14 B）。**所以第八门的效果必须对同代码基线比，不能对 `26700249` 比。**

**第八门拦过哪些票、后来怎样（`tmp-t265c-activity-hold-trace.cjs` + `scripts/tmp-t265c-trace-cuts.py`）**：

- **只开中等市值 6 张，0 好 / 4 差 / 2 不变**。CCTV `0x5cb5…7777`：+87s 峰值 +79% 回落到 −0.2%、近 30s 成交 1.39 B（全是卖：+81s 两笔 0.35/0.31 B）→ 下跌止损B / F / A 三次被拦 → +103s 再砸 0.8 B → **+193s 下跌止损F −24.7%**（对照 +95s 下跌止损A +0.2%；−0.050 B）；SXSI `0xc3cd…7777` −7.9% 被拦 → +86s 下跌止损B −25.1%（对照 −14.5%；−0.021）；八嘎狗 `0xb48e…7777` −0.6% 被拦 → +357s 下跌止损A −9.0%（对照 −1.2%；−0.016）；BEYOND `0xf5fc…7777` −7.2% → −23.0%（对照 −20.5%；−0.005）；강남 스타일、狼王共建 被拦但离场不变。
- **全类型 50 张，9 好 / 35 差 / 6 不变**。变差的 35 张：对照离场浮盈中位 −6.8% → 本实验 −13.7%，首次被拦到离场中位 **19 秒**（对照 2 秒），离场腿 下跌止损A×21 / B×9 / F×3 / 断流止损×2——被拦后跌势没停，二十秒后跌破 −10% 线照样卖，只是卖得更低。变好的 9 张：对照 −4.5% → +5.3%，持有中位 84 秒——오빠 `0x7152…7777`（−7.3% 被拦 → +667s 断流止损 +39.3%，+0.094 B）、ヤントウ羊头 `0xabdb…7777`（−6.1% → +235s +21.4%，+0.055）、淡定哥 `0xb2a8…7777`（−1.1% → +14.5%，+0.031）、INU、歌利亚远征、BNB͏、スペースXは飛べる、MOCO、HDOG；全在低市值档。
- **分桶（全类型 50 张，按首次被拦时刻）**：浮盈 (−3, 0]：15 张 Σ−0.139（4 好 / 10 差）；(−6, −3]：8 张 Σ−0.055（2 / 6）；(−10, −6]：27 张 Σ−0.087（3 / 19 / 5）。近 30s 成交额 <0.7 B：12 张 Σ−0.035（1 / 7 / 4）；0.7~1.5：28 张 Σ−0.238（3 / 23 / 2）；≥1.5：10 张 Σ−0.009（5 / 5，持平）。市值档：中等 6 张 Σ−0.103（0 / 4 / 2）、低 39 张 Σ−0.107（9 / 27 / 3）、地板 5 张 Σ−0.070（0 / 4 / 1）。被拦后最终以盈利离场 9 / 50。**没有哪个子群稳定为正**。

**数据裁定（缺省关闭）**：

- **按成交总额算「活跃度尚在」，识别出的多是单边出货进行中**——那 1 B+ 的「成交」就是砸盘本身。用户的直觉对应的是真实现象（9 张票扛过回撤后盈利离场），但在本集合里 35 : 9 不占优，且中等市值 0 : 4。
- **只开中等市值同样为负**（−0.14pt，4 张全变差）：中等市值下跌止损成交里小亏本就只有个位数（本批 6 张被拦），样本小，但方向与全类型、与只读扫描一致。
- → 机制保留、**五档缺省关闭**（与第七门同款：对象维度缺席=不激活，显式写参数才启用）。现行基线不变：卖侧行为与续二定稿逐笔相同（`coll-actdflt` ≡ `coll-actoff`，见下）。

**复拍（缺省改关后的代码 `e22c57e4`，2026-11-30 07:27~07:44 UTC）**：`coll-actdflt` `c1f5ccc9`（注册表缺省、无任何覆盖）≡ `coll-actoff`（325 票全不变，+9.7492）——**缺省关闭后的代码在卖侧与续二定稿逐笔相同**；`coll-actmid2` `79f4a0fa`（显式只开中等市值）≡ `coll-actmid`（325 票全不变）；`coll-actall2` `2d7cce1d` 对 `coll-actall` 324 票不变、1 票 +0.005 B——Aline `0xe7da…7777`：首拍 +78s 下跌止损A −1.62%（近 30s 成交 0.595B）被拦 → +139s 强制重评以 +1.64% 卖出；第二次跑 +79s 首评时浮盈已是 +4.13%（不在小亏带）直接成交。第三次跑 `coll-actall3` `743e7654` 与首拍 325 票全不变（Aline 走首拍路径）→ **同一配置多跑之间的回测抖动**（首评差一个 tick），不是缺省改动引入。启动日志：显式启用臂逐类型打出「活跃度尚在不小亏离场（30s 成交≥0.49B ∧ 浮盈 −10%~0 时拦）」，缺省臂不打。

**改动**：① `sell-point-type-router.js`——`ACTIVITY_HOLD_DEFAULTS {minActBnb30s: 0.49, maxLossPct: 10}`、policy 维度 `activityHold` 校验（对象 / `'skip'`；键白名单、>0、上界 <100；注册表与实验级覆盖同一出口 `validatePolicyDims`）；② `core/sell-gate-layer.js`——门链末位 `activity_hold`、留痕版本 `SG3 → SG4`、判据与门行文案；③ `AbstractTradingEngine._spPolicyNote` 启动日志逐类型打有效 policy（第八门启用才打）；④ 无包改动、无新 FA 键（`actTotalBnb30s` / `profitPercent` 已在因子集）。

**验证**：单测——`_test_sell_gate_layer.cjs` 123 → 153（K 段：K0 缺省关闭五档未列 + K0b 缺省放行 + **K0c 缺省现场反证〔注册表写回 activityHold 即复现首版被拦行为〕** / K1 真值表 20 例〔显式只启用中等市值〕/ K2 参数与开关 10 例 / K3 只增一行不改旧行 / K4 链序 / K5 门行文案 7 例〔含缺省关的门行〕/ K6 两引擎行为 9 例〔显式启用被拦 + 缺省照常进去抖〕/ K7 启动防线 / K8 现场帧 CCTV·草台班子；A/D 段门数锁 7 → 8、D 段随机 policy 含第八门开关 / 参数的八门不变式 30 万帧；B 段对拍夹具显式关掉第八门——旧链判据逐位不变）；`_test_sell_point_type_router.cjs` 82 → 90（A6 / A22b 缺省关闭、C34b~f 校验、C35 实验级覆盖、D9 启动防线、D10 探针收键）。全量 314 文件对基线零新增失败（`_test_replay_yield` 并发压力偶发）。冒烟 `tmp-signals-sell-gate-smoke.cjs` 52 → 60（S15a~e：显式启用被拦 / 活跃度失去放行 / 亏得更多放行 / 低市值未启用 / **缺省照常卖出**；S13b SG3 历史信号第八门 chip 标「—」）。真实 DOM（本机 Chrome headless）`tmp-t265b-realdom.cjs`（门卡行数随信号留痕版本 SG3 七行 / SG4 八行；`ACT8=mid|all` 指定实验显式启用范围）19 项全过（只开中等市值臂 `1373f343` 的 CCTV / SXSI / 八嘎狗 三张票：八行门卡 +「🛡 被 activity_hold 拦截」卡 + 类型卡第八门 chip；显式关的同代码基线臂 `8cee1f2f` CCTV 同票 19 项全过）。⚠同场发现两处**既有失败**来自并行会话的 T267 提交（`c6c0e4f4` 新增因子臂未同步）：`_test_leg_gap_split_shape.cjs` C2 源码锁（显式激活集多出 `late_reheat`）、`tmp-signals-five-layer-smoke.cjs` I3/I6/I7/I8（门数 60 → 61、因子臂 40/45 → 41/46）——不属本案，未动。

**事故留档**：① 对拍驱动的 `--desc` 实参里写了内层双引号（`{"*":{"activityHold":{}}}`）——bash 双引号串被截断、`*` 还会做 glob 展开；提交前用桩函数逐参打印发现（每臂恰 5 个实参）→ 改写描述并加注（`915a8b75`）。② 启动日志 `_spPolicyNote` 首版直接读 `p.activityHold.minActBnb30s`——实验级只给空对象（全类型启用臂）时打出 `30s 成交≥undefinedB ∧ 浮盈 −undefined%~0`（仅日志，判据用的是合并缺省后的参数）→ 缺键补缺省后再打（`e22c57e4`）。③ 单测批量补丁第 19 对锚点命中 0（同一脚本前一对已改过该处）——脚本整体中止不写文件，去掉冗余对后重放；④ 单测 K6e 把 `rule` 写成 `gateLayer.rule`（实际在门层产物顶层 `fsf.rule`）——行为正确、断言写错，改断言。⑤ Edit 批里第一处（import）未命中、第二处（用到新 import 的代码）已写入——立即核对补上，未带病提交。

**余留 / 待裁**：① **是否仍要开**：用户的判据在本集合被否证，缺省关；如要开=注册表对应档写 `activityHold` 或实验级 `--sell-policy`，一行可切；② **换「活跃度」口径再试**：七种口径在只读扫描里都分不出反弹，买侧口径更差；要再试须先给出新的可事前计算的判据（例如回撤前的买方结构、庄散轴画像等），不要在本口径上继续调线；③ 小亏上界 10% / 活跃线 0.49 是初值，分桶未见有利子群；④ 被拦≈20 秒后跌到 −13% 才放行——若真要「活跃度尚在不小亏离场」，更接近用户原意的形态可能是「小亏 + 活跃度尚在时改走更长的确认 / 只减一部分」，而不是整笔扛到 −10%；⑤ 182 主树未快进（代码在 worktree `richer-js-t265`@`e22c57e4`）；本地 web-server 须重启才有八门注册表接口；⑥ 中止 / 失败行无新增（本案三臂 + 复拍三臂全部跑完）。

## T266 TPA 恶意行为归因重定（卖出线 2.0 → 0.02、买入线 1.0·3s → 0.1·60s、靶向率两侧独立）+ 代币分类块砸盘判据（bsc-v3：≤2 个 block 直线砸盘 ≥30% → 流水盘，不看回弹）（2026-11-30 用户裁定；commit=本节所在提交）

**用户原话（三轮递进）**：①「我们在此进行 TPA（代币 / 钱包画像）方面的优化。首先 0x4651d249efbfe7508456a3e4c13ec69926f77777 有明显的直线砸盘行为，看看如何划分为流水盘类别」；②「我认为买入 / 卖出线必须要改，先看看改了后的效果，这里的阈值还是从 SOL 链迁移过来的，针对的是 SOL 的数量，所以买线 / 卖线必须大幅度下降。主要的作弊捕捉其实是卖侧，而不是买入，有卖在闪崩段的信息就可以，但是买入的时间范围我认为也可以延长。此外，wash 票本身的识别也可以适当放松一些，"1-2 个 block 直线大幅度砸盘，不被回弹豁免"」；③「接纳建议 1 跟 3，但是买入侧，我觉得还是可以动的，否则太别扭，但是如果觉得没有用，也可以去掉」。

**起因（案源票 `0x4651…7777`，饺子，flap，2026-10-03T16:47 创建，峰值市值 $6415）**：现行流水盘 = 闪崩「8s 窗内较高点跌 ≤−50% ∧ 谷底后反弹 <1.3×」∧ 市值 ≥4K——本案 8s 窗最深 −34.9%、最终回撤 −40.9% → `normal`。形状 = 8 个钱包在 4 个连续 block（约 1.8s）内各卖 0.125~0.197 BNB 全部清仓，每笔砸掉约 5%（4 个开盘 2 秒内买入、4 个 +27~58s 买入；creator `0xda37ea…` +36s 前已卖完预留筹码）。两张基线臂（`9c4cf824` / `592b9f42`）都在 +63s 峰值处买入 0.2 BNB，各亏 −0.0744。光改标签对本案零效果：本案砸盘钱包是一次性的，且全部金额在旧阈值之下。真正的缺口在归因：对现行闪崩段（≤−50%）卖家做跨票同现分析，找到常驻砸盘团伙——45 钱包×21 票 / 33×19 / 28×46 / 10×11（每票 28~42 人在场、各买 0.07~0.26 BNB、1~3.5 分钟内分批进场、同步清仓砸盘，合计每团伙净亏 5~23 BNB）+ 4 钱包×17 票（各 0.8 BNB 开盘买，卡在 1.0 线下）；票都被标成了 wash，但**前 12 个团伙 178 个钱包按现行规则重算只有 30 个进惩罚区、四大团伙 116 个为 0**。逐笔卡点：四大团伙买入落在开盘 3 秒内的只占 0~1.1%（卡的是时间窗，买入金额线降到 0.1 仍 0 命中）；卖在闪崩段内的占 84~97%，段内单卖中位 0.06~0.15 BNB（卡的是卖出线 2.0，过 0.2 线的只有 10~18 对）。

**规则（现行）**——`src/services/wallet-profile-builder.js` 常量单一真相源：

| 项 | 旧（母版 SOL 阈值 ×0.4 直搬） | 新 |
|---|---|---|
| bad_sell | wash 票闪崩段内单卖 ≥2.0 BNB | **≥0.02 BNB**（=金额桶 tiny 档上界，尘埃卖不计；「有卖在闪崩段的信息就可以」） |
| bad_buy | 开盘 3 秒内单买 ≥1.0 BNB | **开盘 60 秒内单买 ≥0.1 BNB** |
| 靶向率 effBadRatio | (badBuy+badSell)/(earlyBuy+crashSell) 合并 | **max(buyRatio, sellRatio) 两侧各自比率取大**（`wallet-scorer` scoreV1，由 builder 四个计数现算，不读预计算比率字段） |
| Tier2 区间 | [0.6, BAD_SELL_BNB) | [0.6, `TIER2_SELL_HI_BNB`=2.0)（独立常量，计数口径不变） |

- **代币分类块砸盘判据**（`scripts/shared/token-classifier.js`，`CLASSIFIER_VERSION` bsc-v2 → bsc-v3；常量 `BLOCK_DUMP_MAX_BLOCKS=2` / `BLOCK_DUMP_DROP_THRESHOLD=−30`）：`findBlockDump(ticks)`——价格视作 step function，≤2 个 **block 号连续** 的 block 内，末价较上一 block 末价跌 ≥30% → 最早命中段；命中 ∧ 峰值市值 ≥4K → `wash`（**不看谷底后回弹、不进 `high_mcap_wash` 中性类**，先于中性类判定）；<4K 维持原分类。归因窗口 `flash_crash_period` = 闪崩段优先、无闪崩段时回落块砸盘段（两类砸盘段不重叠时单一窗口字段只覆盖闪崩段——已知限制）；`profile.block_dump` 留档。
- **链上真序**：块末价依赖块内顺序——`mapDbTickRow` 带 `logIndex`；`findBlockDump` 内部按 `(blockNumber, logIndex, ts)` 稳定排序（无 logIndex 保持输入序 = 在线 `_clsTicks` 到达序）；`build-token-profiles.cjs` 取 `log_index` 并按 `(ts, blockNumber, logIndex)` 排序（原只按 block_time——BSC ~0.45s/块、99% 的票同秒多笔，同秒乱序 20 次实测 1.1~1.8% 可分类票类别翻转，主方向 wash→high_mcap_wash）；OPB 全史路径同款；在线路径 `_enqueueClassification` 算块砸盘段并透传（第 7 参）。
- **知情副作用**：① `earlyLargeBuyCount` 同时是庄散轴 rush 维度的行为计数（`_zhuangDims`：比例 ≥0.3 或次数 ≥10）——买入线 / 窗变更后早期买入者更多归 zhuang，**庄散比臂（ratio ≤0.3）命中降到 0~4**（原 7~12）；② low-level / tiny-level 两档阈值高于新基线 = 事实休眠（观察字段留档）；③ 存量 `token_profiles` 须用 bsc-v3 重跑才带块砸盘标签；④ 在线路径 `_clsTicks` 会裁剪 peak 60s 窗之前的 tick，peak 之前的块砸盘在线可能看不到（离线全史重跑补正）。

**验证**：单测——`_test_token_classifier.cjs` 128（块砸盘：不看回弹 / 2 块累计 −29.9% 边界 / 非连续 block 不串窗 / 单块命中 / 块内 logIndex 真序〔输入乱序反证〕/ 市值 <4K 不改类 / 高市值不走中性类 / 案源票边界转写 / 在线 OPB 接线〔FA 真喂〕；中性类保留场景改为 6 块各 −11% 缓跌）；`_test_wallet_profile_builder.cjs` 103（新线两侧边界：买入 0.099 / 0.12、59.9s / 60s，卖出 0.019 / 0.02、0.066 记；Tier2 计数零变化）；`_test_wallet_scorer.cjs` 214（**两侧独立的事故现场反证**：sell 10/10 + buy 3/10 → 0.24〔合并口径 13/20=0.65 只压到 2.2〕/ 反向不稀释 / 比率由计数现算）；`_test_tpa_gate.cjs` 28。全量 `_test_*.cjs` 311 文件对 HEAD（`87dd9794`）基线 worktree 逐文件对拍：**零新增失败**（24 个既有失败两边相同）。生产 vs 模拟对拍（64,472 票 = 4 窗口 + 集合票，生产 `findBlockDump` / `classifyToken` 输入打乱）：块砸盘段 2,207 票两边命中且数值相同、0 不一致；类别 0 不一致（wash 707 → 1,628；≤1 块 −30% 为 1,415、≤2 块 −25% 为 2,484；新增里八成以上发生在全局最高价之后；案源票两块累计 −26.7% 在 30% 线下不命中，改 25% 才覆盖——改线须同步台账）。**真实库行迁移**（182 只读，w1003 窗口全部 6,630 张可分类票 / 80 万行，按离线管线同款取数与映射新旧两版对跑，`logs/tmp-tpa-v3-transition.log`）：共 645 票类别变化；wash 389 → **1,021**——只修排序 +48（61 票变化，中性类 high_mcap_wash 112 → 63）、块砸盘判据再 +584；新增 wash 按原类别：normal 223 / high_mcap 109 / quality 94 / high_mcap_wash 90 / low_quality 78（市值 4K~6K）/ pump_dump 41；重跑后 high_mcap_wash 只剩 20。

**效果模拟**（`scripts/tmp-tpa-rule-sim.cjs`，本地零 DB：真实 `TpaGateService.evaluate` 注入 ticks 索引与标签缓存，两窗基线臂每票**首个买入时刻**评估，默认线 score≤2 ∨ ratio≤0.3，分类可见时刻对齐 = 回测口径；数据 = 4 窗口 + 集合 tick 缓存 160 万行 / 71,962 钱包；ROI = 放行集 Σpnl ÷ (票数×0.2)）：

| 规则 | 集合窗 放行票（亏/赢） | 放行 ROI | w1003 放行票（亏/赢） | 放行 ROI |
|---|---|---|---|---|
| 基线全部成交票 | 390 | 12.17% | 419 | 17.66% |
| 现行 | 43（24/18） | 9.4% | 87（50/33） | 17.2% |
| 只降卖出线 0.1 | 26（15/11） | 10.6% | 45（26/17） | 22.5% |
| 只降卖出线 0.02 | 23（14/9） | 12.5% | 41（23/16） | 26.3% |
| 卖 0.02 + wash 放宽 ≤2 块 −30%（买侧不动） | 16（11/5） | 15.0% | 31（19/11） | 10.8% |
| 买侧不动、只把靶向率改成两侧独立 | 15（10/5） | 17.4% | 26（15/10） | 19.2% |
| **+ 买侧 0.1·60s + 两侧独立比率（=落码值）** | **14（8/6）** | **25.8%** | **26（14/12）** | **26.8%** |
| 对照：同上但靶向率保持合并 | 42（24/17） | 13.1% | 102（59/42） | 19.3% |
| 对照：去掉买入案底（只留卖出侧） | 24（15/8） | 15.3% | 39（24/13） | 11.5% |

- **卖出线是主杠杆**：只降卖出线两窗放行 ROI 即同向上升；钱包侧（全窗口径）有卖出案底的钱包 243 → 6,227，四大团伙 116 个全部有卖出案底且进惩罚区（0.02 再往下降到 0.005 只多 468 个钱包，边际很小）。
- **买入侧**：单独降买入线（0.2 / 0.1）或只延长窗口，放行 ROI 全部 ≤ 基线（集合窗 5.6~10.3%、w1003 10.7~14.9%），且四大团伙靠买入规则只抓到 1~5 个；叠加在卖出线上、靶向率仍合并时把放行 ROI 拉回 10.1% / 18.6%——合并分母下买入候选一多就稀释卖出侧。改两侧独立后，买线 0.1~0.2 × 窗 60~120s 是平台区（集合窗 25~30%、w1003 22~27%），30s 窗在 w1003 偏弱（14.6~16.7%）。三个选项里只有「动」明显更好：**动**（降线 + 延窗 + 两侧独立）25.8% / 26.8%；**不动** 15.0% / 10.8%（只把靶向率改独立：17.4% / 19.2%）；**去掉买入案底** 15.3% / 11.5%——去掉与不动相当，都远不如动 → **买入侧「动」而不是「去掉」**。
- **口径提醒**：放行集只有 14~26 张票，几张票就能让 ROI 摆动 5~10 个点，差异不构成显著证据；放行集胜率不高于基线，ROI 改善来自大赢家和更小的亏损；**当拦截门仍不成立**（任何规则下拦截集里的赢家金额都是亏损额的 3~10 倍）——TPA 门仍是缺省 skip 的观察模式。钱包侧代价：惩罚区钱包 797 → 13,026（其中单次事件 6,182）。
- **工具坑留档**：模拟脚本首版加载集合缓存时把「集合独有」的 95 张票只保留了 1 行（跳过条件写成「已存在」而非「已从窗口缓存加载」）——完整重跑对拍后对各表影响可忽略（仅一格 10.8% → 10.1%）；对拍夹具喂 `classifyToken` 必须用时间升序输入（打乱输入只适用于 `findBlockDump`）；③ 模拟标签首版只给「转成 wash」的票记块砸盘归因窗口，而生产 `classifyToken` 对峰值市值 <4K 的块砸盘票也记（类别不变，但段内卖出进靶向率分母）——对齐后落码值与买入侧网格逐格不变，上表三行对照已按对齐口径更正（原记 17.4% / 19.2%、10.1% / 18.6%、12.4% / 14.8%），「去掉买入案底比不动更差」的说法同批更正为「去掉与不动相当」；④ 报「数字变了」之前先确认两轮同口径——生产代码已切新口径后，对照臂须显式注入旧公式（半截重跑误报过一次）。

**余留 / 待裁**：① **182 部署与引擎 A/B 未跑**——需要先用 bsc-v3 重跑 `token_profiles`（全局表，会影响并行会话带 TPA 门的实验的标签环境）再在集合窗出一臂 TPA 激活臂（主测窗口 = 集合 `090d2d6d`），须与 182 上的并行实验协调后进行；② `wallet_offline_profiles` 停更（用户裁定「暂时没有开启虚拟实验了，这个先这样」）——TPA 门走实时画像不依赖它，但离线观察字段（ll / tl / goodAction）仍是旧阈值下的快照；③ 庄散比臂在新线下基本不再命中，是否重估口径待裁；④ 块砸盘幅度线 30% 不覆盖案源票（需 25%），是否再放宽待用户看 A/B 数据后定；⑤ 回滚：`wallet-profile-builder` 三常量 + `TIER2_SELL_HI_BNB` 改回 / `wallet-scorer` `effBadRatio` 一行改回合并 / 分类器 `BLOCK_DUMP_*` 置为不可命中并重跑 token_profiles。

## T267 老票临买复热因子门臂（late_reheat，FP58/PT92）：票龄≥300s ∧ 近30s成交≥0.3B 的 steady 票拦截（2026-11-30 用户裁定；commit=本节所在提交）

**用户原话（三轮递进）**：①「这个票 0x84ffe7dad569376ce72d6faf7bf548bfb49b7777 买入点位之前，已经经历了大量交易（交易数/额），这种票，一般来讲也不偏好，看看效果如何」+「我是指 上涨趋势 这个臂」；②「如果一个票的前期活跃度低，买入的时候低问题不大，但是如果前期活跃度高，买入的时候降低了，那么可能就不太好」（→ 数据否证：衰减桶持平或更好，真正弱桶在反方向）；③「好，把 ≥300s ∧ 近30s热（a30≥0.3）这一批滤掉吧，我看基本没啥好东西，理念也比较清楚，就是票老且冷（叙事认同范围不大），但是靠临买入一波热度上来的，所以一上来大概率就挂掉。为了让系统更加清楚，也是给一个因子门吧」+「只针对 持续上涨趋势 这一臂」。

**起因（案源票 ODDSCAT `0x84ff…7777`）**：基线实验 0e30e845（T265 续二定稿 v80）里第 13 号样本——8 个买入信号被因子门拦下（tail_dip_knife / tail_no_buyer_pressure / malicious_dump / holder_scatter），第 9 个以 `steady_trend_climb` 类型（factorCheckArms=skip）成交 0.2 BNB，1 分半钟后下跌止损A 卖出 −0.0126 B（−6.3%）。成交信号的「上涨趋势」值门显示：历史回调 22 次、300s 方向切换 10 次、上涨腿 93.2s；fire 快照 lifetimeBuyVolumeBnb=9.06 B、actTotalBnb300s=7.29 B、tokenAgeSec=395.2s——买入前已大量交易。

**数据研究（fire 点扫描级，基线 0e30e845 全部 390 成交票）**：
- **第一轮否证「买入前大量交易=不偏好」**：lvb（全生命周期买入额）单调向好——<1.5B 141 票 +8.86% / 1.5-2.5B 115 票 +9.86% / 2.5-5B 74 票 +16.91% / 5-10B 29 票 +27.71%；launchPullbackN 11-15 档 13 票 +32.63% 胜率 92.3%（全场最强桶）、≥16 档 24 票 +16.95%；组合桶「回调≥11∧切换≥6」16 票 +28.85% 胜率 62.5%（ODDCAT 在桶内排第 4 差，是个例）。
- **第二轮否证「前期高→买入降=不好」**：三种衰减口径全持平或正——前 270s≥2B∧近30s<0.3 的 35 票 +12.31%；lvb≥5∧a30<0.3 的 8 票 +54.11% 胜率 87.5%；龄≥300∧a30<0.3 的 47 票 +16.89% 胜率 78.7%（冷却老票=回落蓄势/重启形状，T210/T231 类正形状）。
- **真弱桶（反方向）**：票龄≥300s ∧ 近30s仍热（a30≥0.3）——71 票 ROI **+2.76%** / 胜率 **40.8%**（票龄<300 同热 157 票 +17.98%）；**71 票 100% 全是 steady_trend_climb**（steady 其余 288 票 +14.73% / 胜率 53.8%）。a30 贴线带 [0.28,0.32] 10 票 +5.29% 整体不差，但 0.301/0.303 两赢家（+0.0449/+0.0998）紧贴 0.3 线外（类整数线贴线误伤候选，A/B 对照线 0.35）；[0.35,0.45] 档 17 票 −3.28% 是最弱带；龄贴线 [280,320] 4 票混合无集中误伤。另见「买点最后 10s 零成交」32 票 +4.13% 胜率 31.3%——未立法留档。

**规则（现行）**——`factor-pre-buy-check.js` 常量单一真相源（FP57 → **FP58**）：
- 判据（fire 因子表透传零取数，两键均 FA 恒发射键）：`tokenAgeSec >= 300 AND actTotalBnb30s >= 0.3`；null 缺键 fail-open 不拦〔宁漏不冒充〕。
- **激活范围（用户终裁「只针对 持续上涨趋势 这一臂」）**：显式激活臂（`ACTIVATION_ONLY_ARM_CODES` + `GATE_ARM_CODES.late_reheat`）——不进常规臂链（'all'/'cheatOnly' 拦截集零变化），唯一激活通道=steady policy `factorCheckArmActivate`（`point-type-router.js` PT91 → **PT92**）；其它类型零激活（C5a 注册表全类型防线锁）。门行归「活跃度流动性」类（`late_reheat: 'liquidity'`），label「活跃度·老票临买复热」，value=票龄/近30s，line=判据文案。
- 语义（用户原话）：「票老且冷（叙事认同范围不大），但是靠临买入一波热度上来的，所以一上来大概率就挂掉」——老票+临买复热是 steady 类型本征域内的坏子集；老票+冷却（重启/坑位形状）刻意不拦（正形状，见第二轮数据）。

**验证**：单测——新增 `_test_late_reheat_arm.cjs` 17（判据真值表 age 299.9/300、act30 0.2999/0.3、单键 null fail-open、ODDCAT 本尊 fire 快照命中；激活范围三态〔无 allow 恒算不拦 / cheatOnly 不激活 / allow 才拦〕；C5a steady 专属防线 + resolveGateActivation；门行值/类别；FP58 版本+常量+ACTIVATION_ONLY 源码口径）；`_test_gate_layer.cjs` 116（门行数 45→46、armed 激活集 7→8 等 8 处形状锁同步）；`_test_factor_gate_categories.cjs` 120、`_test_crash_form_gate.cjs` 40、`_test_point_type_router.cjs` 98、`_test_factor_prebuy_check.cjs` 360、`_test_split_buy_arm` / `_test_wash_wallet_arm` / `_test_act_front_gate` / `_test_stall_restart` / `_test_buy_point_check_service` / `_test_factor_responders` / `_test_strategy_pack` / `_test_point_types_picker` / `_test_clone_experiment` 全过（FP57→FP58、PT91→PT92 版本断言随演进同步）。

**余留 / 待裁**：① **引擎 A/B 未跑**（182，集合窗 090d2d6d 主测：基线臂 vs 新臂拦 71 票的放行集效果——拦掉的 71 票 Σ+0.39B 净正，收益主要来自「别的信号补位」的机会成本，非省损失；对照线 0.35 可作第二臂）；② 0.3 线是用户口径的类整数线——贴线两赢家 +0.145 是否知情接受、要不要改 0.29/0.31/0.35 待 A/B 数据；③ 生效范围=全因子代包统一门层（现行主包 v35+）；Jev 代/混代包路径 skip 直通不拦（与 wash/split_buy/gap_split 同款，回滚基线 bit 不变）；④ 182 主树未快进（本案代码在本地 main 提交 `本节所在提交`）；⑤ 老热桶里 29 个赢家（含若干 +0.05~0.09 的中赢）会被拦——知情牺牲面待 A/B 逐票复核。

---
## T266 续 回测 TPA 钱包画像残缺事故修复（tick 缺 block_time）+ 集合窗 / w1003 引擎 A/B（修复前后）+ 模拟器保真度 + 钱包历史口径 + 三轴扫描（门线 / 评分锚点 / 案底占比）+ token_profiles 45 天重跑（2026-11-30 用户追问「线肯定要重新划」「但是跟模拟差距太大，还是要分析一下原因」「跑数据从最新的数据往前回溯 14 天，或者回溯更久」；代码=`adb45d85`〔共享暂存区被并行会话的提交一并带走，提交信息为 T265 续三；13 个文件里 12 个属本案〕；台账 + CLAUDE.md=本节所在提交）

**用户原话（本段）**：「跑吧」；「跑画像的话，这次就不要截断了（之前我记得截断14天，这次因为都是比较久的历史数据」；「跑数据的话，从最新的数据，往前回溯 14 天吧，或者回溯更久，你可以调研下」；「“分数中位数 0.95（线是 2）” 线肯定要重新划」；「但是跟模拟差距太大，还是要分析一下原因」；「请继续」。

### 0. 结论先行

1. **模拟与引擎差距的主因是一个回测引擎事故（已修）**：`BacktestEngine._loadWssTicks` 组装的回放 tick 对象只带 `timestamp`、不带 `block_time`，而 TPA 钱包索引按 `t.block_time` 取时间——缺字段的行被 as-of 截窗**静默过滤**，钱包画像只剩「已被门层 mem pull 就地补过的票」上的 ticks。修复（`ensureTicksBlockTime`）后 w1003 窗口通道 TPA 臂成交 3 → 35 票、票级分中位 0.93 → 1.06，模拟器（库内标签）与引擎逐票分数 83% 在 ±0.02 内、线 2 结论 99.6% 一致。**T264 的两轮线校准 A/B 与本案首版集合窗 A/B 都建立在这份残缺画像上。** live / virtual 不受影响。
2. **集合窗（主测窗口）修不修都只放行 1 票**——结构性原因：集合通道回测的钱包历史只有集合票自身 ticks（持仓钱包累计成交中位 0.33 BNB），不是门线画错。在集合窗上评估 TPA 的任何归因 / 线值调整都不会有响应。
3. **重划线救不了拦截门**：门线 11 档 × 3 口径、评分锚点 15 组 × 5 线 × 3 口径、案底占比 16 种判据——拦截集亏损率贴基线或略高，无净负桶（本策略盈亏 2.8~3.7:1，硬拦需拦截集亏损率 >74~79%）。
4. **T266 对分数的实际作用 = 恶意封顶面扩大**：封顶命中 2.1% → 19.7%（集合窗）/ 4.0% → 33.3%（w1003）的钱包×票，票级分中位 1.39 → 1.03 / 1.83 → 1.09。「在砸盘段卖出」是活跃交易者的常规离场行为，作封顶触发过宽。

### 1. 引擎 A/B（TPA 臂 = worktree 激活补丁 + `tpaGate.profileLookbackDays=36500`；T266 归因口径；库内 bsc-v3 标签）

| 窗 | 臂 | 实验 | 主包 | 票 | 胜率 | 净额（BNB） | ROI |
|---|---|---|---|---|---|---|---|
| 集合窗 `090d2d6d` | 基线 | `97862db1` | v78 | 390 | 52.3%（204/171/15） | +9.5402 | +12.23% |
| 集合窗 | TPA·未修 | `1e99deb0` | v78 | 1 | — | −0.0002 | — |
| 集合窗 | TPA·**修复后** | `ca9157f2` | v80 | 1 | 0%（0/1） | −0.0002 | −0.08% |
| w1003 | 基线（同批同包） | `70eb336a` | v80 | 388 | 49.2%（179/185/24） | +12.6464 | +16.30% |
| w1003 | TPA·未修 | `171f841e` | v80 | 3 | 33.3% | +0.0435 | +7.25% |
| w1003 | TPA·**修复后** | `38b61d07` | v80 | 35 | 54.3%（19/16/0） | +0.7414 | +10.59% |

- 集合窗 TPA 门段：未修 买信号 2,284 / assessed 532 / hit 531（全 `low_score`）/ 放行 1，分数 p10/p50/p90 = 0.62/0.95/1.35；修复后 2,284 / 455 / 454 / 放行 1，0.66/1.01/1.53（放行的是同一张票 `0x989180c0`）。被拦 389 票 = 170 亏（Σ−4.33）/ 204 赢（Σ+13.87）。
- w1003 TPA 门段：未修 4,996 / 728 / 725 / 放行 3，0.45/0.93/1.57；修复后 4,903 / 713 / 672 / 放行 41 个信号（成交 35 票，6 个放行信号被后门拒），0.40/1.06/1.99。修复后未成交的 353 张基线成交票：亏 168（Σ−4.69）/ 赢 162（Σ+16.61），其中 TPA `low_score` 拦的 188 票基线净额 +9.63；TPA 臂 35 票全部是基线也成交的票（29 票盈亏逐位相同）。
- w1003 基线 `70eb336a` = 决策中性对拍的带修复臂（见下节）；T264 基线 `592b9f42`（包 v77，419 票 +14.7962 / 17.66%）只作历史参照。w1003 只作旁证。
- 事故留档：TPA 臂首跑启动即败（配置脚本把 `tpaGate` 段以 JSON 字符串写入 jsonb 列）→ 改写为对象后复用同一实验行重跑；报告脚本首版按 `action === 'BUY'` 过滤买信号得 0（买信号看 `signal_type`）。

### 2. 事故：回测 TPA 钱包画像残缺（已修）

- **现场**：`_loadWssTicks` 的 tick 字面量只有 `timestamp`（FA 只读它）；`TpaGateService._fetchWalletTicksBatch` 的索引分支 `ms = new Date(t.block_time).getTime()`、`buildProfileFromTicks` 的 `bt = new Date(t.block_time).getTime()`——`undefined` → NaN → `ms > sinceMs && ms < asOfMs` 恒 false → 行被丢弃，**不抛错**。只有被门层 `memPullTicksFromIndex`（T148d）就地补过 `block_time` 的行可见，即「已出过买信号的票」上的 ticks；空画像的分数签名 = 0.25（成交额 0 + 单笔 0 + 持仓 0.25）。
- **发现路径**：w1003 TPA 臂（窗口通道，钱包历史是全市场 ticks）仍只放行 3/453 票 → 与模拟器（同刻 24~30 票放行）逐票对拍，同时刻分数只有 17/453 相同 → 逐项排除：标签（换成库内标签仍 17/453 相同）、画像缓存 TTL（按引擎信号时序带 TTL 复现仍 21/728 相同）→ 182 上按引擎同款口径（时间窗过滤 + `_computeWalletProfilesBatch` 内存索引 + 库内标签）独立复现 = 模拟器数字（逐钱包计数逐个相同）→ 差异只能在引擎进程内的索引行形状 → 读码定位。
- **修复**：`BacktestEngine.ensureTicksBlockTime(ticks)`（模块级导出）——`_runLoadPipeline` 在 `tpa.setWalletTicksIndex(this._ticks)` 之前按 `timestamp` 就地补 `block_time`（与 T148d 同款 ISO 格式），启动日志带补写行数；`TpaGateService.setWalletTicksIndex` 对缺 `block_time` 的行**告警计数、不改写**（行形状契约写进 JSDoc）。
- **验证**：单测 `scripts/_test_backtest_tpa_tick_time.cjs` 12 断言——事故现场反证（只带 `timestamp` 的回放 tick 注入后 4 笔全被过滤、分数签名 0.25；只对 TOK_A 做一次真实 `memPullTicksFromIndex` 后画像只剩 TOK_A 的 2 笔、TOK_B 的砸盘段卖出不可见）/ 修复（行数、ISO 格式、幂等、既有值不动）/ 修复后画像 = 全量（含从未被 pull 的票；靶向率 max(1/2, 1/1)=1 → 封顶 0.24）/ as-of 截窗照常严格 / 与 mem pull 互不干扰 / 源码锁（去掉修复调用即失败，已反证）/ 服务侧告警计数。全量 `_test_*.cjs`（314 文件）对 HEAD（`915a8b75`）基线 worktree 逐文件对拍：**零新增失败**（25 个存量失败两边相同）。首轮曾报 2 个「新失败」：`_test_backtest_window_token_universe` K3 是 BacktestEngine 导出快照锁（七件 → 八件，已随修复更新）；`_test_replay_yield` C2 是墙钟时间片敏感测试在 6 并发下的偶发（两树单跑各 3 次、3 并发复跑全过），与本案改动无关。**182 决策中性对拍**：TPA 不激活的 w1003 基线臂 去修复（`449e17bc`，启动日志「补 block_time 0 笔」）vs 带修复（`70eb336a`，「补 814659 笔」），同包 v80——成交 825/825、买信号 3,994/3,994、卖信号 730/730 **逐笔相同**（`tmp-t266-neutral-cmp.cjs`，两臂 388 票 +12.6464 / 16.30%）。
- **影响面**：仅回测引擎里 TPA 门的画像取数；TPA 缺省 skip，现行实验零行为变化。live / virtual 走 `ingestWalletTick` / `preloadRecentWalletTicks`（落表行形状，带 `block_time`）不受影响——**此前回测 TPA 的分数比 live 系统性偏低**。
- **对存量结论的影响**：T264 A/B（`216411d8` 33 票 / `8f1718a3` 67 票 / 默认线 2「线 2 变成几乎全拦」/ `scoreThr 0.5` 两窗皆负）与本案首版集合窗 A/B 均在残缺画像上得出。集合通道修复前后都是 1 票（历史薄主导），集合窗侧结论不变；**窗口通道 / 今后任何带 TPA 门的回测须在修复后代码上重跑**才作数。

### 3. 修复后的模拟器保真度（`tmp-tpa-rule-sim.cjs --labels=<库内标签导出>`）

模拟器两处与引擎对齐：① 标签 = 库内 `token_profiles` 行（`tmp-t266-labels-export.cjs` 导出 `_normalizeTokenProfile` 同形状，含 `category_visible_at`）——此前用「形状普查类别 + 模拟块砸盘」标签，无空窗的票在模拟里立即可见、引擎里按 `classified_at` 回退不可见；② 钱包历史口径 `--universe=case|w1003|all`。

| 对拍（w1003 修复臂 `38b61d07` vs 模拟器，库内标签，同刻） | 逐位相同 | 差 ≤0.02 | 差更大 | 线 2 结论一致 | 分数 p10/p50/p90（引擎 / 模拟） |
|---|---|---|---|---|---|
| 修复前 `171f841e`（每票首个评估时刻，新鲜画像） | 17/453 | 39 | 397 | 422/453 | — |
| 修复后（每票首个评估时刻，新鲜画像） | 297/452 | 80 | 75 | **450/452** | — |
| 修复后（全部 713 个被评估信号按引擎时序 + 画像缓存 TTL） | 487/713 | 122 | 104 | — | 0.40/1.06/1.99 · 0.39/1.06/1.98（平均差 −0.008） |

残余差异来源：引擎钱包画像缓存 TTL（10min 虚拟时钟，同一钱包复用旧画像）与持仓态（FA `_walletNetTokens`）同刻的微小出入。模拟器口径边界：在「基线臂该票首个买入时刻」或「引擎首个评估时刻」评估一次；引擎对每个过了 FP 门的买信号都评估，信号受发射帽 / 腿触发即消耗约束——T264 A/B ① w1003 引擎成交 36 票 < 模拟旧口径首买时刻放行 133 票即此因。

### 4. 钱包历史口径（修复后仍成立的结构性差异；库内标签）

| 钱包历史口径 | 持仓钱包累计成交 p25/p50/p75/p90（BNB） | 单笔均额 p25/p50/p75/p90（BNB） | 只交易过本票 / 累计成交 ≤0.4 BNB | 票级分 p10/p50/p90 | 线 2 放行 |
|---|---|---|---|---|---|
| 集合通道回测（引擎；钱包历史只有集合票自身 ticks，579 票 / 21.7 万行） | 0.10 / 0.33 / 1.16 / 2.98 | 0.029 / 0.071 / 0.119 / 0.186 | 31.9% / 53.5% | 0.64 / 0.96 / 1.35 | 1 / 390 |
| 全窗（4 窗口 + 集合，160 万行） | 0.25 / 1.22 / 6.30 / 38.17 | 0.033 / 0.080 / 0.147 / 0.300 | 16.4% / 31.6% | 0.60 / 1.03 / 1.82 | 20 / 390 |
| w1003 窗口通道（48h 全市场 ticks，88.4 万行；w1003 成交票） | 0.58 / 3.67 / 35.27 / 169.21 | 0.040 / 0.110 / 0.286 / 1.032 | 11.7% / 21.3% | 0.46 / 1.09 / 2.00 | 33 / 419 |

- 票级分 = 持仓量加权钱包分；钱包分 = 累计成交额（0.4→0、80 BNB→2，母版 SOL 量 ×0.4 直搬）+ 单笔均额（0.04→0、4→2）+ 0.25，案底只经恶意封顶压分。集合通道里一半持仓钱包累计成交 ≤0.33 BNB、三成是只买过这一张票的新钱包 → 成交额维度均值只有 0.23（全窗 0.61、w1003 0.92）。
- live 缺省 = 启动预载 24h（`liveTicksPreloadMaxMinutes` 1440）+ 运行期累积、回看 14 天、不裁窗 → 门的松紧随进程运行时长漂移；**门线不可跨环境移植**。
- T266 案底在三种口径下的可见度：每票 top 持仓者里「有卖出案底」钱包数均值 0.12（集合通道）/ 1.89（全窗）/ 2.97（w1003）。

### 5. T266 对分数的实际作用（库内标签，`--rules=old` 对照；同数据、同锚点、同钱包历史）

| | 集合窗·全窗 旧口径 | 集合窗·全窗 T266 | w1003 旧口径 | w1003 T266 |
|---|---|---|---|---|
| 恶意封顶命中（钱包×票） | 2.1% | **19.7%** | 4.0% | **33.3%** |
| 钱包分均值：封顶前 → 后 | 1.24 → 1.19 | 1.24 → **0.90** | 1.73 → 1.61 | 1.73 → **1.03** |
| 票级分 p10/p25/p50/p75/p90 | 0.82/1.06/1.39/1.84/2.31 | 0.60/0.75/1.03/1.36/1.82 | 1.07/1.35/1.83/2.21/2.77 | 0.46/0.71/1.09/1.58/2.00 |
| 线 2 放行（分数臂） | 65/390 | 20/390 | 133/419 | 33/419 |
| 有 ≥1 个卖出案底持仓钱包的成交票 | 36/390 | 261/390 | 57/419 | 320/419 |

- 集合通道：T266 前后都是 1/390 放行（封顶命中 0.3% → 4.8%，票级分中位 1.00 → 0.96）。
- 机制：靶向率 = 该钱包「砸盘段卖出」里落在恶意类票上的占比——bsc-v3 下带砸盘归因段的票多数是 `wash` → 比率趋近 1 → 封顶到 0.24~0.4（纯恶意地板；母版「候选 ≥1 即施罚」）。压低总分的封顶**只有恶意封顶**（低交易额中性化 / low-level / tiny-level / ll·tl 扩展 / 人工名单 / Tier2 衰减命中 ≈0%）。
- 探索臂「封顶要求同侧案底 ≥2 / ≥3 次」只把命中降到 13.0% / 10.8%（w1003 25.8% / 22.4%）、线 2 放行 28 / 31（w1003 42 / 45）——被压的多是重复出现者，不是一次性恐慌卖。

### 6. 三轴扫描（库内标签；每票投入按 0.2 BNB；ROI% 主列、净额括注）

**① 门线**（T266 口径）：

| scoreThr | 集合窗·集合通道（=主测窗口引擎口径） | 集合窗·全窗 | w1003（窗口通道） |
|---|---|---|---|
| 基线 | 390 票 12.2%（+9.491） | 同左 | 419 票 17.7%（+14.796） |
| 0.5 | 383 票 12.2%（+9.361） | 367 票 11.3%（+8.291） | 354 票 19.1%（+13.537） |
| 0.6 | 361 票 13.0%（+9.397） | 348 票 11.6%（+8.097） | 337 票 20.0%（+13.466） |
| 0.8 | 270 票 15.6%（+8.431） | 267 票 9.8%（+5.233） | 275 票 16.2%（+8.922） |
| 1.0 | 166 票 15.3%（+5.074） | 207 票 10.6%（+4.396） | 228 票 17.4%（+7.954） |
| 1.2 | 87 票 11.7%（+2.034） | 136 票 12.4%（+3.361） | 171 票 8.3%（+2.839） |
| 1.5 | 18 票 3.6%（+0.129） | 73 票 9.2%（+1.340） | 113 票 5.6%（+1.274） |
| 2.0 | 1 票 | 20 票 19.8%（+0.792；11 亏 / 9 赢） | 33 票 19.2%（+1.268；18 亏 / 15 赢） |
| 2.5 | 0 票 | 6 票 76.4%（+0.916；1 / 5） | 13 票 28.6%（+0.744；7 / 6） |

按分位把线划到 p10（0.6）= 集合窗 ROI +0.8pt、净额 −0.09 BNB；划到中位（1.0）= 拦掉 57% 的票换 +3.1pt ROI、净额 −4.4 BNB。**没有任何一条线让拦截集净负**；线 ≥2 的高 ROI 出自 6~20 张票的尾部。（引擎侧 `scoreThr 0.5` 的两窗实测见 T264 A/B ②——未修画像，需重跑才作数。）

**② 评分锚点**（钱包分成交额 / 单笔均额上界 `volCeil` ∈ {2,4,8,20,80} × `avgCeil` ∈ {0.4,1,4}，15 组 × 5 线；离线重算走生产 `scoreTokenFromHolders`，缺省锚点下与 `evaluate` 逐票一致 390/390、419/419）：

| 口径 | 锚点缩到 2/0.4 后票级分 p50 | 拦截集亏损率范围（基线） | 拦截集净额（赢−亏）最好的一组 |
|---|---|---|---|
| 集合窗·全窗 | 1.03 → 1.60 | 43.8~47.4%（46.9%） | −4.711 |
| w1003 | 1.09 → 1.55 | 48.0~53.7%（53.5%） | −9.123 |
| 集合窗·集合通道 | 0.96 → 1.52 | 43.5~47.0%（46.9%） | −2.242 |
| w1003 成交票在集合通道口径下（161 票） | — | 42.3~49.7%（53.5%） | −0.679 |

锚点收缩只把分布整体抬高，**拦截集的亏损率始终贴着基线**——重标刻度不改变「低分 ≠ 坏票」。另：买入时刻「代币流入钱包占比」p10~p90 = 14.1~25.1%（集合窗）/ 8.7~26.4%（w1003），scorer 低流通降权（<12% → 票级分压到 ≤2.0）只覆盖 15 / 102 票，不是主因。

**③ 案底占比**（T266 直接作用的那一维；全窗口径）：

| 分桶 | 集合窗（基线亏损率 46.9%） | w1003（基线 53.5%） |
|---|---|---|
| 有卖出案底的持仓钱包数：0 / 1 / 2 / 3~5 / 6~9 / ≥10 | 41.3% / 41.6% / 49.2% / 53.3% / **68.8%**（16 票）/ 50.0% | 38.9% / 56.3% / 58.5% / 52.6% / **69.6%**（46 票）/ 63.6% |
| 有卖出案底钱包的持仓占比：<10% / 10~25% / 25~50% / ≥50% | 41.0% / 52.9% / 54.5% / 52.2% | 40.1% / 64.8% / 57.1% / 60.9% |
| 进惩罚区的持仓钱包数：0 / 1 / 2 / 3~4 / 5~9 / ≥10 | 35.7% / 49.0% / 38.9% / 46.4% / 55.2% / 70.0%（10 票，净 −0.082） | 29.6% / 46.3% / 49.0% / 54.5% / 59.5% / 63.2% |
| 判据「案底钱包 ≥3 且持仓占比 ≥50%」 | 拦 23（12 亏 / 9 赢，57.1%）：省面 0.27 / 误伤 0.49 | 拦 82（50 / 29，63.3%）：省面 1.94 / 误伤 4.69 |
| 判据「受罚钱包持仓占比 ≥50%」 | 拦 74（42 / 29，59.2%）：省面 1.04 / 误伤 2.34 | 拦 171（104 / 57，64.6%）：省面 3.52 / 误伤 7.16 |
| 判据「受罚钱包 ≥1」 | 拦 331（156 / 163，48.9%）：省面 3.94 / 误伤 12.42 | 拦 391（201 / 163，55.2%）：省面 6.29 / 误伤 20.43 |
| 已知砸盘团伙成员在持仓者里 ≥1 | 24 票 7 亏 / 17 赢（29.2%） | 51 票 25 亏 / 24 赢（51.0%） |

- **方向对、幅度不够**：持仓者里案底钱包越集中，亏损率越高（集合窗 41% → 53% → 69%；w1003 39% → 58% → 70%），但最高 63~70% 仍低于盈亏平衡线。
- **盈亏不对称决定了硬拦的门槛**：平均赢 / 平均亏 = 0.0694 / 0.0246 BNB（2.8:1，集合窗）、0.1173 / 0.0314（3.7:1，w1003）→ 拦截集亏损率须 **> 73.9% / 78.9%** 拦截才不丢净额。三条轴上没有任何一桶越线。
- 已知砸盘团伙成员在持仓者里的票反而是赢家居多（集合窗 17/24）。

### 7. token_profiles 45 天重跑（用户「跑数据从最新的数据往前回溯 14 天，或者回溯更久」）

- **回溯窗调研**（182 只读）：最新 tick = 2026-11-16T08:00:31（之后采集空转）；自最新往回的 tick 行数 14d ≈ 55.8 万 / 21d ≈ 167 万 / 30d ≈ 379 万 / 45d ≈ 876 万；新建票 14d（按最新锚）≈ 1,400 / 30d 2.6 万 / 45d 42 万；库里 token_profiles 对各窗的覆盖抽样：14d 19% / 30d 29% / 45d 100% / 60d 97%，且全是 bsc-v2。取 **45 天**（自 10-02：覆盖 w1003 与 sender 完整期，全部行换 bsc-v3）。
- **工具**（`c2356fba`）：`build-token-profiles.cjs --days <N> [--resume <file>]`——取票按天切片 + 片内复合 keyset（不切片时每页都要对「游标到窗尾」的全部行排序，182 实测 ~480ms/页、首屏 5s、库有负载时超 8s statement timeout；切片后 454 次查询均 164ms、峰 912ms）；处理改 2000 token/块流式（拉 ticks → 排链上真序 → 分类 → upsert）；`--resume` 块 upsert 全部成功才记块号、文件首行全集指纹不符即拒跑；输出协议行逐字保留（「token 全集 N」带后缀会被 daily 管线解析成 null——单测抓出并还原）。单测 `_test_build_token_profiles.cjs` 60 断言（内存迷你 PostgREST 桩）。
- **运行**（182 worktree `richer-js-t266`，驱动 `tmp-t266-rebuild-run.sh`：查询失败即抛、只在进程非零退出后带 `--resume` 重启）：05:37:52 → 06:30:13，两次尝试——第 93 块处遇 PostgREST `PGRST002`（schema cache 瞬断）退出，20 秒后带续跑文件接着跑完；写前全表备份 `logs/token-profiles-before-t266-full.ndjson`（487,128 行 / 490MB）。
- **结果**（`tmp-t266-rebuild-report.cjs`）：全集 419,513 票（新建 token 419,513 行）= 备份里已有的 268,701 + 备份里没有的（新票）150,812；备份里仍是 bsc-v2 的 218,427 行（45 天窗外的老票）。全表 637,940 行。现行 bsc-v3 分布：low_activity 368,062 / low_quality 28,599 / wash 7,961 / normal 7,724 / quality 3,616 / high_mcap 3,011 / pump_dump 443 / high_mcap_wash 97。
  - 两边都有的 268,701 行：类别变化 5,354（1.99%）；**wash 3,073 → 7,814（+4,741）**——normal 1,758 / quality 845 / high_mcap 789 / low_quality 614 / high_mcap_wash 467 / pump_dump 264 / low_activity 14（新转 wash 4,751 里带块砸盘段 4,740）；high_mcap_wash 565 → 97；low_activity → low_quality 354。
  - 可见时刻走回退（无空窗 → `category_visible_at = classified_at`）的行 381,136（low_activity 368,062 / low_quality 8,703 / wash 1,776 / normal 1,482 / high_mcap 870 / quality 95 / pump_dump 148）——回测 as-of 对齐下这些票的类别在历史买入时刻「尚未可见」，其砸盘段卖出 / 早期买入不进案底（保守方向，回测 ≠ live；live 由 OPB 在 idle 或 60s 扫描时落行）。

### 8. 余留 / 待裁

- ① **T264 两轮线校准 A/B 须在修复后重跑**（✅ 已重跑，见下方「T266 续二」：线 0.5 修复后两窗不再为负，集合窗持平、w1003 ROI +1.40pt 但净额 −1.00 B；线 2 集合窗仍几乎全拦）——原判断：「TPA 拦截门路线三连否证」里的「默认线 2 全拦」「0.5 线两窗皆负」两条证据不再成立；集合窗侧（历史薄）不受影响。
- ② **集合通道回测对 TPA 是盲的**：要在主测窗口上评估 TPA，需给集合通道预载全市场钱包 ticks（功能未做），或改用窗口通道。（TPA 维持不激活后搁置，未启动。）
- ③ TPA 拦截门：三轴扫描均无净负拦截桶——**用户裁定（2026-11-30，看完下方「T266 续二」重跑结果）「好，维持不激活吧」：TPA 门维持缺省不激活，不再调线。**
- ④ T266 口径的评分副作用知情：恶意封顶命中 20~33% 的持仓钱包×票；「封顶要求同侧案底 ≥N 次」只小幅缓解。案底记录照记、是否收紧封顶触发（如同步 + 复现）——TPA 不激活则封顶面无交易侧影响，随 ③ 搁置（未裁定）。
- ⑤ 回测 / live 的钱包历史口径不一致（回测 = 实验自身 ticks；live = 24h 预载 + 运行期累积）——任何 TPA 结论跨环境引用前先对齐。
- ⑥ 块砸盘幅度线 30% 不覆盖案源票（需 25%）；庄散比臂在新线下基本不命中——沿用上节待裁。
- 工具坑留档：模拟器喂给 `classifyToken` 的标签与库内行是两套（无空窗票的可见时刻、无形状记录票的类别）——**模拟器一律加 `--labels`**；zsh 下未加引号的 `$A` 不分词（一串路径当成一个参数，`readdirSync` ENOENT）；ssh 内嵌 `sed "…/\$p"` 的 `$p` 会被远端 shell 展开成空（用 `awk '/起点/{f=1} f'`）；PostgREST `PGRST002` 瞬断在 182 当天多次出现，长任务须可续跑。

## T268 疑似弱庄币体系：从持续爬升拆出 pointType + latch + 四条时间触发卖腿 + 卖出过滤门第九门「弱庄形态变热保持」（2026-11-30 用户裁定；commit=本节所在提交）

**用户原话（多轮递进）**：①「低活跃度的票（买入点之前较长时间段），我发现太容易遭遇"断头台"了，就是本身票是单极弱庄缓慢拉盘……同 block 基本上就最多一个交易（对比一下，强庄币往往使用捆绑交易隐藏自己），最后一下子暴跌……虽然这一批，有一部分我们尚且能盈利，但是确实不符合我的交易理念。我想请你做一下深入的研究，阅读一下ticks，看一下它们的的形态，能不能控住，控住性价比如何」；②「买入侧拆出去是对的，卖出侧通过买入的point Type触发也是对的。但是卖出侧，不应该再给一个新的类型，因为代币的形态可能发生变化（弱庄币有可能就变成热门币了），就还是不用增加卖侧的类型，直接增加一个门就好了，就是检测这种不良的弱庄形态是否持续，持续则卖出，否则出现变热的情况，就拦住」；③「默认确认窗吧；只 hold 到某时点，之后交给常规卖腿即可。例如持有一分钟发出卖出信号，如果形态没破就卖了，破了的话其实也就可以不用走这个腿（当然也可以继续走，但是过滤侧拦住），如果发现破了只是幻觉再卖出😂）具体策略你思考下吧」。

**起因（用户 8 案例）**：0x7955/0x2e0b/0x0ba5/0xa7dd/0xc200/0x3e54/0xe164/0xff98（8 票 Σ≈0：3 亏 −0.011~−0.031、5 赚碎肉 +0.004~+0.052）。ticks 实测共同形状（fire 时刻全部可观测）：8/8 全 `steady_trend_climb`（factorCheckArms=skip 全豁）；launchPullbackN=0（7/8——发行以来一次 ≥5% 回调都没有）；lvb（全生命周期买入额）0.93~1.52 B（**极冷票，整个票从出生到买点只成交 ~1 BNB**）；tradedBlkConcPct 10~34%（同块捆绑极少——强庄用捆绑隐藏自己、弱庄单块单笔）；买笔占比 82~100%（几乎单边买盘）；笔均 0.07~0.20 B；峰后回撤 33~69%（断头台，末价全回发行地板）。

**数据研究（基线 0e30e845）**：
- **买入前分不开（信息论边界）**：弱庄形状桶 B（无回调∧lvb<1.5∧捆绑<30∧pvpL2≤1）69 票 ROI +11.89%/胜率 60.9%/Σ+1.64B——与 steady 全体 +12.37% 持平；桶内赢家输家各键完全交叠（0x9cfb +0.664 vs −0.070 在 fire 时刻长得一模一样）。各单轴无负桶（无回调 141 票 +12.02%、lvb<1.2 的 89 票 +6.73%、捆绑<15 的 24 票 +21.74%）。**拦的性价比为负**：拦形状 B=放弃 +1.64B 净收益（含 42 赢家）去省 27 输家 ≈0.7B。
- **买入后分得开（69 票买入后走势，case_ticks 全量拉取）**：形态没变（后 5m<0.5 的 7 票）平均峰值仅 2.2%、Σ+0.016——该尽快卖；形态破了分两种：**钓鱼砸盘**（0x9ff0 后60s=14.84B、峰值 +137%@22s、42s 崩——买入后秒级涌入一次砸完，评估时已冷）vs **真接力**（0x9cfb 30s 峰@294s、峰值 +697%@355s、后15m=46B——持续涌入）。区分度=热度是「秒级一次性」还是「持续」——触发时刻近 30s 窗成交额自然分开两者。

**规则（现行）**：
- **买侧 pointType `suspected_weak_zhuang`「疑似弱庄币」**（PT92→**PT93**，用户裁定「判据=持续爬升的条件加上新的表达式」）：判据=steady 判据全文（T247 对齐 p19 腿）∧ `launchPullbackN == 0 ∧ lifetimeBuyVolumeBnb < 1.49`（类整数线纪律 1.5→1.49）`∧ (tradedBlkConcPct < 30 OR tradedBlkConcPct IS NULL)`；排 steady 前（形状子集优先认领，非弱庄回落 steady 零变化）；policy 同 steady（全豁+显式激活臂集 8 臂）——**买侧零行为变化，纯分类拆分**。
- **latch 键 `entryWeakZhuangShape`**（FA `markEntryWeakZhuang`，两引擎买成交点写一次、首买定终身、非布尔 no-op；null=未锁存〔手工买/重启恢复〕=时间腿不触发、门不生效）：买入成交信号 pointType 是否 suspected_weak_zhuang → 1/0。
- **四条时间触发卖腿（主包 v81，卖 10→14，追加数组末尾=位置 id sell_10_2~sell_13_2 不漂移）**：`entryWeakZhuangShape == 1 AND`（realHoldDuration≥60 / ≥180 / ≥300 / profitPercent≥50），全清、P2（与硬止损同级、数组序在后）、冷却 60s（被拦也起冷却=每分钟一个评估机会）、默认确认窗 1500ms·3tick·60s（用户裁定「默认确认窗」）。5min 是最后时间评估点，之后交给常规卖腿体系。
- **卖出过滤门第九门 `weak_zhuang_heat_hold`（SG4→SG5，恒开无 policy 维度、无实验级段）**：触发腿特例=只拦弱庄时间腿（签名键 entryWeakZhuangShape；断流/下跌止损/硬止损/毕业卖不受拦，offBy=`leg_not_weak_zhuang_time`）；判据=`entryWeakZhuangShape == 1 ∧ actTotalBnb30s >= 0.19`（触发时刻近 30s 仍放量=形态破了且热度持续→**拦下卖信号保留**；热度冷却/没破/幻觉破→放行卖；**每个触发点独立评估、无跨信号状态**）；null fail-open 宁卖不冒充热度。

**验证**：单测——新增 `_test_weak_zhuang_system.cjs` 27（类型判据真值表含 lvb 1.489/1.49 边界、排位、policy 同 steady；latch 写一次/非布尔 no-op/探针收键/FactorBuilder 透传；第九门真值表〔0.189/0.19 热度线、domain、腿签名、触发腿特例、恒开〕；两引擎 markEntryWeakZhuang 接线+四腿在包源码口径）；`_test_sell_gate_layer.cjs` 153（SG5 九行、九门不变式 30 万帧、弱庄腿入随机腿集）；`_test_sell_debounce_leg_config.cjs` 279（主包 14 腿内容锁：F1/F4/F5/F6/F19/F21/F24/F24b/G8/I1~I3/J4/J23/K13）；`_test_point_type_router.cjs` 98（PT93）；`_test_late_reheat_arm`/`_test_split_buy_arm` C5a 防线扩为 steady+弱庄两类型；`_test_entry_activity_latch` 20；全批 20 个受影响单测零新增失败。部署 dry-run validatePack 通过（14 腿、去抖全合规）。前端零硬编码门 id——第九门在信号页「🛡 卖出过滤门」卡自动渲染。

**引擎 A/B（182 集合窗 090d2d6d，2026-11-30；基线 `a51f5352`=旧代码+v80 冻结包 `t268-ab-v80-frozen`〔ae06f00e〕/ 新臂 `4fba02a1`=新代码+主包 v81）**：总 ROI 15.00% → **15.16%**（+0.16pt）、胜率 54.5% → **56.0%**（+1.5pt）、净额 +9.7492 → **+9.8512**（+0.102 B）；非弱庄票零变化（0 票差异=体系隔离干净）。机制运行：65 票分类弱庄、时间腿触发 604 次、第九门拦 64 次、时间腿成交卖出 354 次（弱庄票主卖出通道，每 60s 一评）。弱庄票 32 票盈亏变化：**变好 15 票 +0.55 B**（0x9281 hold 4 次 −0.002→+0.083、0x4693 +0.012→+0.097、0x8dab +0.016→+0.093、0x9186 hold 2 次 +0.093→+0.155）/ **变差 17 票 −0.44 B**（0xe1ec +0.211→+0.024 峰值 +111% 被 +50% 腿卖飞、0xd0aa −0.050、0x088f −0.040、0xe164 −0.036）。误伤诊断=**「上涨50%」触发腿在间歇性拉升中近 30s 成交不足 0.19 → 门判冷却 → 放行卖飞**（真接力票 0x9cfb +0.598 两臂相同——5min 时点仍热被 hold，结局不受影响）。

**用户裁定（2026-11-30「先维持现状吧，这一腿能够稳定盈利是最重要的。主要怕弱庄币普遍的最后的那个大砸盘，所以早点走不碍事」）**：**定稿维持现状**——接受 50% 腿在间歇拉升中的卖飞（+0.16pt 小正、宁可早走不接断头台），热度线 0.19 与 1/3/5min 时点不作第二臂调整。

**余留 / 待裁**：① 182 主树快进 c3391324（部署已在 t268-arm worktree 完成，主包 v81 生效）；② 老包（≤v80）无四腿无第九门——旧实验照旧；③ 弱庄票 lvb<1.49 线在买入成交后仍会上涨（latch 已锁定分类，卖侧消费 latch 不受影响）；④ 卖飞票 0xe1ec/d0aa 类在真实盘里是否同形状（回测确认窗语义：证据凑齐后下一全局 tick 成交）留作观察。


---

## T266 续二 T264 线校准 A/B 在修复后代码上重跑：线 2 / 线 0.5 × 集合窗 / w1003（2026-11-30 用户「好，重跑一下试试呗」；commit=本节所在提交）

**用户原话**：「好，重跑一下试试呗」（对上节「需要你定 ① T264 的线校准 A/B 要不要在修复后重跑」的答复）。

**口径**：修复后代码（worktree `richer-js-t266` @`1c994381`，含 `ensureTicksBlockTime`）；T266 归因口径 + 库内 bsc-v3 标签；TPA 臂 = worktree 激活补丁 + `tpaGate.profileLookbackDays=36500` + `tpaGate.lines={scoreThr, ratioThr:0.3}`（门线=实验级配置，不改代码）；每窗同批同包基线（主包 **v80** 定义）。集合窗基线买入集是 **325 票**（非上节的 390）——其间并行会话的 T267 买侧臂缺省生效，同代码基线才可比。

### 1. 结果（票级 FIFO；ROI% 主列、净额括注）

| 窗 | 臂 | 实验 | 票 | 赢/亏/平 | 胜率 | 净额（BNB） | ROI | 对基线 |
|---|---|---|---|---|---|---|---|---|
| 集合窗（主测） | 基线 | `b7a6cc46` | 325 | 177/138/10 | 56.2% | +9.7492 | +15.00% | — |
| 集合窗 | TPA 线 2 | `76e13052` | 1 | 0/1/0 | 0% | −0.0002 | −0.08% | ROI −15.08pt / 净额 −9.75 B |
| 集合窗 | TPA 线 0.5 | `8ab9d4be` | 317 | 173/134/10 | 56.4% | +9.5351 | **+15.04%** | ROI +0.04pt / 净额 −0.21 B / 票 −8 |
| w1003（旁证） | 基线 | `70eb336a` | 388 | 179/185/24 | 49.2% | +12.6464 | +16.30% | — |
| w1003 | TPA 线 2 | `c5e3d11e` | 35 | 19/16/0 | 54.3% | +0.7414 | +10.59% | ROI −5.71pt / 净额 −11.91 B / 票 −353 |
| w1003 | TPA 线 0.5 | `f5517ea2` | 329 | 158/149/22 | 51.5% | +11.6439 | **+17.70%** | ROI +1.40pt / 净额 −1.00 B / 票 −59 |

### 2. 门段与逐票对拍

| 臂 | 买信号 | assessed / hit / 放行（执行） | 分数 p10/p50/p90 | 基线成交而本臂未成交 |
|---|---|---|---|---|
| 集合窗·线 2 | 2,284 | 455 / 454（全 `low_score`）/ 1（1） | 0.66 / 1.01 / 1.53 | 324 票：亏 137 / 赢 177（亏损率 43.6% = 基线全集 43.8%），基线净额 +9.75 → **整窗被拦** |
| 集合窗·线 0.5 | 1,396 | 372 / 11（全 `low_score`）/ 361（317） | 0.66 / 1.00 / 1.54 | 8 票：TPA 全拦 7（亏 3 / 赢 4，基线净额 **+0.21**——4 张赢家 Σ+0.24）+ 放行过没买成 1 |
| w1003·线 2 | 4,908 | 715 / 674 / 41（35） | 0.40 / 1.06 / 1.99 | 353 票：TPA 全拦 352（亏 168 / 赢 161，亏损率 51.1% ≈ 基线 50.8%），基线净额 +11.91 |
| w1003·线 0.5 | 4,145 | 529 / 106（`low_score` 89 + `low_zhuang_ratio` 17）/ 423（329） | 0.33 / 1.02 / 2.00 | 59 票：TPA 全拦 58（亏 38 / 赢 18，**亏损率 67.9%** vs 基线 50.8%），基线净额仍 **+0.87** |

- w1003 线 0.5 的 ROI +1.40pt 来自「拦掉的 58 票 ROI 低于平均但净额为正」：赢 19 张 Σ+2.07、亏 38 张 Σ−1.19——**方向对（亏损率 68%）、幅度不够**（盈亏平衡需 77.9%），与上节案底轴扫描同构；净额少 1.00 B。
- TPA 臂成交票全部是基线也成交的票（集合窗 317/317、w1003 329/329），盈亏逐位相同 317 / 323 张。
- 同批复跑的 w1003 线 2 臂 `c5e3d11e` 与上节 `38b61d07` 逐位相同（35 票 +0.7414 / 10.59%）。

### 3. 与 T264 线校准（修复前）对照

| 臂 | 修复前（T264：旧归因口径、包 v77、画像残缺） | 修复后（本案：T266 口径、bsc-v3、包 v80、同批基线） |
|---|---|---|
| 集合窗·线 2 | 530/531 拦、成交 1 票 | 454/455 拦、成交 1 票（不变——集合通道钱包历史只有集合票自身 ticks） |
| 集合窗·线 0.5 | 380 票 +7.5573 / 9.94%（对基线 −2.23pt、−1.93 B） | 317 票 +9.5351 / **15.04%**（对基线 **+0.04pt、−0.21 B**） |
| w1003·线 2 | 36 票 +1.01 | 35 票 +0.7414 / 10.59%（对基线 −5.71pt） |
| w1003·线 0.5 | 392 票 +11.8957 / 15.17%（对基线 −2.49pt、−2.90 B） | 329 票 +11.6439 / **17.70%**（对基线 **+1.40pt、−1.00 B**） |

**结论**：
1. T264 的「`scoreThr 0.5` 引擎 A/B 双窗皆负」不再成立——修复后线 0.5 两窗都不为负：集合窗持平（+0.04pt ROI、−0.21 B，在噪声内），w1003 ROI +1.40pt 但净额 −1.00 B（旁证窗，59 票）。
2. 线 2 在集合窗（主测窗口）无论怎么修都是整窗被拦——结构性原因（钱包历史薄），不是线值问题。
3. TPA 作拦截门在主测窗口仍没有正贡献；w1003 线 0.5 的「ROI 升、净额降」与三轴扫描的结论一致（低分票亏损率高于基线，但赢家金额仍大于亏损金额）。是否继续（给集合通道预载全市场钱包 ticks 后在主测窗口重测线 0.5~0.6）待用户裁定。

### 4. 事故留档

- 批次中途（10:14:50 UTC）并行会话把主包 `trading-standard-v1` 部署到 **v81**（T268：新增 4 条卖腿引用因子 `entryWeakZhuangShape`）——本 worktree 代码在 T268 之前，最后一臂 w1003 线 0.5（`d6f7595e`，已 stopped 留行无数据）启动即被未知因子三防线拒绝（「策略[sell_10_2] condition 引用未知因子」= 防线按设计工作）。处置：驱动加 `T266_PACK` 钉包，用并行会话的冻结包 `t268-ab-v80-frozen`（v80 定义另存）补跑为 `f5517ea2`（后缀 -r2b）。
- 冻结包与已跑臂同定义的核对（`tmp-t266-pack-verify.cjs`，按侧别比条件串集合）：冻结包买 19 / 卖 10、无 T268 因子；对本批三个 v80 臂的启动日志，仅包 4 条 = 未激活类型专属腿 P18（不组装）+ 3 条卡牌腿（日志行形「卖出 ×1」解析不到、实际已加载），仅日志 0；对照现行 v81 多出 4 条 T268 卖腿。
- 报告脚本的未成交归因首版只看每票首个买信号（把「后被 TPA 拦」的票算成 not_reached），已改为按该票在本臂全部买信号的 TPA 结论（TPA 全拦 / 放行过没买成 / 没到 TPA）。

**用户裁定（2026-11-30）**：「好，维持不激活吧」——**TPA 门维持缺省不激活**（激活唯一通道仍是 pointType policy `tpaCheck:'active'`）。现状核对（`tmp-t266-tpa-state.cjs`，182 只读）：策略库 47 个条目 0 个 definition 带 `tpaCheck`；非终态实验 0 个带 `tpaGate` 配置；182 各代码树无激活补丁残留、缺省线仍 2 / 0.3——现状即满足，无代码改动。

**余留**：① 集合通道预载全市场钱包 ticks——未启动（TPA 不激活，暂无需要）；② T266 封顶面 20~33%——TPA 不激活则无交易侧影响，搁置；③ 引用 `f5517ea2` 时注意它指向并行会话的冻结包条目 `t268-ab-v80-frozen`（对方若改动 / 删除该条目，实验不可重跑）。

## T269 卖出过滤门两条判据内豁免：冲高落袋腿不受在场门拦（A/B +0.31pt）+ 直线砸盘腿不过强下跌趋势门（A/B −0.48pt）——**两条均缺省关闭（用户裁定「都不开」）**+ 尖刺腿 10 秒快速高拉臂（否证，−1.57pt）（2026-11-30 用户看缺省臂实验 c1f5ccc9 逐票复盘的三条反馈；commit `33feade0` / `a6993c08` / `fe11d376`，主包不动=v81）

**用户原话（逐票复盘，三条）**：
① 「http://localhost:3010/experiment/c1f5ccc9…/signals#token=0xe7e80e9c…7777 在16:49:17 算是一个快速高拉点位，这个点位能不能识别出来，卖一卡」
② 「…#token=0x115fff65…7777 这种作弊倾向的直线砸盘，不要被强下跌趋势门过滤」
③ 「…#token=0x6aa17c23…7777 13:03:41 这种快速拉升点位，要卖一张卡」

**逐票诊断（缺省臂 c1f5ccc9，工具 `scripts/tmp-t265-case-dump.cjs` / `tmp-t269-spike-scan.cjs --token … --trace 起,止`）**：

| 票 | 用户指的时刻（买入后） | 发生了什么 | 为什么没按用户期望走 |
|---|---|---|---|
| Gigacz `0x6aa1…7777`（③） | 13:03:41 = +82s | 浮盈 +92.9%、chg5 +35%——**尖刺上涨腿触发了**（条件 chg5Pct >= 30 ∧ pp >= 20），famous 42s 前大买 | **被 famous_hold 拦下**（「famous 在场不卖」）；+85s 收益100%止盈腿同样被拦；峰值 +128%，最后 +317s 下跌止损A +70.4% 离场 |
| 너드 캣 `0xe7e8…7777`（①） | 16:49:17 = +147.8s | 10 秒 +37 个点（10s 前 +68.5% → +105~110%）；**chg5 最高只有 +20.1%**（5 秒窗口里基价跟着抬高）、chg10 +21.8~24.1% | 尖刺腿 30 线没过；更早 +122.8s 有一个 tick chg5 +31.7%（浮盈 +52.8%）碰到过线，但 1.5 秒确认窗后重评时 chg5 已回落到 +18.9%——没卖；峰值 +110%，最后 +225s 下跌止损A +28.7% 离场 |
| 牛牛 `0x115f…7777`（②） | +145s | 一笔 **1.268 B** 的卖单 3 秒把价格从 +62.5% 砸到 +18.2%；卖家 `0xf4bc…633d` 在本池此前只买过 0.083 B——**卖出的 token 是它持仓的 16 倍**（筹码不是在本池买的） | 下跌止损B（+145s，浮盈 +16.6%）、F（+146s）、A（+156s，短线在涨）三次被**强下跌趋势门**以「腿龄不够 / 短线在涨」拦下；之后反弹到 +51% 再砸两轮，最后 +402s −2.4% 离场 |

**落地口径**（触发是触发、过滤是过滤——门控配置不进策略包；两条都写在门里，是否生效由类型 policy 决定）：

- **冲高落袋腿不受在场门拦**（③）：触发腿是冲高落袋腿（condition 含 `chg5Pct >=`——主包=尖刺上涨「冲高落袋 1 卡」）∧ 类型 policy `spikeExempt == 'active'` → famous / 聪明钱 / 机器三个在场门不拦该卖信号（豁免码 `spike_trim`）；低位回涨门与泵失衡臂照常；腿只卖 1 卡，其余仓位仍受全部在场门保护。**注册表缺省：超高 / 高 / 中等市值三档启用**（在场门激活的档）；低 / 地板市值在场门本就不激活、不列；实验级 `--sell-policy '{"*":{"spikeExempt":"skip"}}'` 可关。
- **直线砸盘腿不过强下跌趋势门**（②）：FA 新键 `fallLegMaxDrop3sPct`——**当前下跌腿内任意 3 秒窗口的最大跌幅 %**（滑动窗口最小值 O(n)；腿级锁存：腿内出现过直线砸盘，之后腿龄增长、确认窗后重评仍认得）；类型强度线可选键 `dumpDropPct`（真数 >0 且 <100）∧ 该键 ≥ 线 → 第六门不拦该下跌止损信号（强度线与 blockIfUptrend 都不再管；豁免码 `straight_dump`）。**注册表缺省：五档强度线皆未写 = 关闭**。
- 两条在信号页：门行状态「⏭ 豁免」+ 豁免码文案（`冲高落袋 1 卡腿（T269）` / `直线砸盘腿（T269）`）；直线砸盘启用时强下跌趋势行值列多一个「腿内3秒最大跌幅」chip、线列与 ⓪ 类型卡强度线标签带豁免后缀；启动日志逐类型打「冲高落袋腿不受在场门拦 / +直线砸盘（腿内3秒跌≥25%）不过滤」。

**对拍（集合窗 pt三窗-steady_trend_climb 090d2d6d，基底 9c4cf824，325 票 / 投入 65 B；同批串行 2026-11-30 10:49~11:20 UTC；代码 182 worktree `richer-js-t265`@`33feade0`〔复拍@a6993c08〕；主包 trading-standard-v1 v81（T268 十四卖腿）；驱动 `scripts/tmp-t269-ab-run.sh`，报告 `tmp-t265-sell-system-report.cjs --arms t269-base,… --driver-log logs/t269-ab-driver.log`）**：

| 臂 | 实验 | 配置 | PnL(B) | ROI | 胜率 | 票级 变好 / 变差 / 不变（对同代码基线） |
|---|---|---|---|---|---|---|
| 同代码基线 | `e58a758c` | 主包 v81，两条豁免关 | +9.8512 | 15.16% | 182/325 56.00% | — |
| 冲高落袋腿不受在场门拦 | `cd9a7c6e` | 实验级 spikeExempt active | +10.0557 | 15.47% | 182/325 | **+0.31pt / +0.2046 B：8（+0.4887 B）/ 5（−0.2841 B）/ 312** |
| 直线砸盘腿不过第六门 | `cbb3da37` | 三档强度线加 dumpDropPct 25 | +9.5368 | 14.67% | 183/325 | **−0.48pt / −0.3144 B：3（+0.2668 B）/ 4（−0.5812 B）/ 318** |
| 再加 10 秒快速高拉臂 | `c5e40f82` | 对拍包 `t269-ab-main-spk`（尖刺腿条件加 OR 臂 `chg10Pct >= 20 AND profitPercent >= 50`）+ spikeExempt | +9.0383 | 13.91% | 185/325 | 对豁免臂 **−1.57pt / −1.0174 B**：16（+0.5116 B）/ 10（−1.5290 B）/ 299 |
| 复拍：注册表缺省 | `4dcf49a7` | 缺省改启用后、无覆盖 | +10.0557 | 15.47% | 182/325 | **≡ 豁免臂逐笔相同（325 票全不变）** |
| 复拍：显式 skip | `2b31e7a6` | 缺省改启用后、`spikeExempt: skip` | +9.8512 | 15.16% | 182/325 | **≡ 同代码基线逐笔相同（325 票全不变）** |

六臂买入票完全相同（Δ 全部来自卖出侧）。

**数据裁定（三处）**：

- **冲高落袋腿不受在场门拦——成立，落为缺省**（用户③）：+0.31pt / +0.2046 B，变好 8 / 变差 5。Gigacz `0x6aa1…7777`：+84s 尖刺腿以 +124% 卖出 1 卡，+0.141 → +0.168 B；梗 `0x89e4…7777` +0.169（尖刺两卡、首卡 +245%；最后 +19.5% 离场）、페비콘 `0xd73e…7777` +0.151、FlapCALL `0x4ade…7777` +0.040（最后 +2.5% 离场）、.ai +0.040、折叠桌 +0.034、AID +0.019、金鲨号 +0.009。变差 5 张全是后来走得更高的强势票：阿丑 `0x9cfb…7777` −0.128（毕业全清 +546%）、章鱼 −0.078、duanju −0.038、不对劲 −0.024、TEMIR −0.017。代价面集中在毕业级大赢家上（提前卖 1~3 卡）。
- **直线砸盘腿不过强下跌趋势门——机制保留、缺省关闭**（用户②）：−0.48pt / −0.3144 B，变好 3 / 变差 4，带豁免行的票 6 张。牛牛 `0x115f…7777`：+156s 下跌止损A 以 +8.1% 卖出（对照 −2.4%），+0.021 B ✓；WEIPAY `0x9ff0…8888` +0.222（+131% 卖出，对照一路跌到 −16.6%）；NUBS +0.024。变差第 4 张 차시오 `0x9f6c…7777` 只差 −0.0001 B。变差 3 张是**同形状的洗盘**：TEMIR `0xf098…7777` +318s 3 秒砸 28% → 下跌止损F +49% 卖出（对照拿到 +187.8%，−0.277 B）；阿丑 +297s 3 秒砸 34% → +219% 卖出（对照毕业 +546%，−0.227 B）；宝宝咪 `0xb2ad…7777` +324s 3 秒砸 30% → +160% 卖出（对照 +221%，−0.078 B）。**「3 秒内砸出 25%」在强势票上是洗盘、在出货票上是顶，形状本身分不出来**。
- **「作弊倾向」的钱包侧证据**（`logs/t269-dump-sellers.cjs`，182）：牛牛主砸单钱包卖出 token = 其在本池可见持仓的 **1621%**（筹码不是在本池买的）；对照 TEMIR 的 5 个卖家各卖掉自己持仓的 100%（此前各买 0.25~0.35 B 的普通早期买家）、阿丑的 5 个卖家画像完全相同（各买 0.170 B / 4 笔，同批 4 个 tx 4 个块各卖 81%——捆绑组集体获利了结）——这两张是洗盘。「卖家卖出超过其在池内可见持仓」能把牛牛从 TEMIR / 阿丑里分出来，但宝宝咪的头号卖家卖了 1.058 B、此前在本池 0 买入（同样是凭空筹码），之后照样回到 +221%——**在这个样本上「凭空筹码」也不是可靠的见顶信号**（6 张里按它筛剩牛牛 +0.021、宝宝咪 −0.078）。
- **尖刺腿加 10 秒快速高拉臂——否证**（用户①的识别问题）：对豁免臂 −1.57pt / −1.0174 B。김현식 `0x16d6…7777` −0.732（毕业前被多卖 3 卡：+226% 一路卖到毕业 +682%）、MAI `0x732b…7777` −0.506、宝宝咪 −0.133、梗 −0.069；变好 16 张幅度都小（章鱼 +0.076、AID +0.072、长猫2.5 +0.059…）。**너드 죣本身 +0.014 B，但卡不是卖在 16:49:17**：10 秒臂在同一条票更早的 +123.8s（10 秒涨 32%、浮盈 +62.8%）就触发，+129s 以 +57.3% 卖出 1 卡，60 秒冷却把 16:49:17 那波挡在外面——事后看的顶，事前的「快速拉升」在它之前已经出现过一次。

**只读扫描（182，落刀前粗筛；结论以引擎 A/B 为准）**：
- 快速拉升卖一卡（`scripts/tmp-t269-spike-scan.cjs`，325 票，各判据取持仓期首次成立、模拟 1500ms 窗后卖 1 卡、与该卡随末笔离场卖做静态对比）：现行尖刺腿条件 chg5≥30 ∧ pp≥20 → 34 票，卖在识别点好 22 / 差 11，Σ −0.227 B（中位 +0.015 B）——多数票冲高后回落，少数大赢家一路拉；chg10≥20 ∧ pp≥30 → 59 票 Σ −0.704 B；chg10≥10 ∧ pp≥80 → 40 票 Σ −0.306 B。八种「活跃度 / 涨速」口径无一种合计为正。
- 直线砸盘（`scripts/tmp-t269-dump-scan.cjs`，价格自近 60s 峰回撤 ≥25% 的首次穿越，按峰到穿越的秒数分桶）：≤3 秒 14 次（12 票；其中被第六门拦过 4 次）、(3,5] 秒 2 次、(5,10] 秒 6 次、>10 秒 89 次；**≤5 秒 ∧ 被第六门拦过 6 次，6/6 卖在穿越处更好、Σ +0.74 B、穿越后 30 秒中位 −44%**；>5 秒的 95 次穿越后 30 秒中位只有 −4%。牛牛那次不在「≤5 秒」桶里——峰是一个 +63.7% 的小买单、离砸单 8 秒（这也是 FA 键从「自腿起点起算的固定窗」改成「腿内任意窗口」的原因）。

**改动**：① FA `FourMemeFactorAggregator`：新键 `fallLegMaxDrop3sPct`（`_trendCognitionFactors` 内 `fallMaxDropWithin`：右往左单调双端队列=滑动窗口最小值；`FALL_DUMP_WINDOW_MS = 3000`；无下跌腿=null；FactorBuilder 快照白名单透传）；② `sell-point-type-router.js`：`SELL_POLICY_VALUE_DOMAIN.spikeExempt = ['skip']`（开关维度，不是门——不出现在类型卡门 chips 里）；强度线可选键 `dumpDropPct`；ultra_cap / high_cap / mid_cap policy 加 `spikeExempt: 'active'`；③ `core/sell-gate-layer.js`（留痕版本仍 SG5，门数不变）：`SPIKE_LEG_SIGNATURE_RE = /\bchg5Pct\s*>=/`；famous / smart / machine 三门在冲高落袋腿 ∧ spikeExempt=active 时 `exempt='spike_trim'`；第六门 `straightDump`（`downtrendLeg ∧ dumpDropPct 在场 ∧ fallLegMaxDrop3sPct ≥ dumpDropPct`）→ 不拦、`exempt='straight_dump'`；两个豁免码进 `SELL_GATE_EXEMPT_LABELS`；④ 启动日志 `_spPolicyNote`；⑤ 信号页 ⓪ 类型卡强度线标签带直线砸盘后缀（`experiment_signals.js?v=438`）。无包改动。

**验证**：单测——`_test_sell_gate_layer.cjs` 153 → 168（L 段：冲高落袋腿签名 / 注册表缺省〔三档 active、五档无 dumpDropPct〕/ 直线砸盘豁免真值表 10 例 / 冲高落袋腿豁免真值表 9 例〔含注册表缺省、实验级 skip 事故现场〕/ 只改豁免行 ×2 / 门行文案 / 包装层透传 / 两引擎行为〔实时：skip 被拦起冷却 vs 缺省进确认窗；回测：直线砸盘腿 8 秒确认窗后重评仍凭腿级锁存豁免并卖出〕/ 双向缺省现场反证；D 段随机 policy 加两条豁免、腿加冲高落袋腿的九门不变式 30 万帧）；`_test_uptrend_cognition_factors.cjs` 34 → 48（E 段：一笔砸出 / 腿级锁存 / 慢跌 / 窗外跌幅不算 / 腿未满窗 / 无腿 null / dir=0 早期下跌 / 牛牛形状 / **随机序列暴力对拍 O(n²)** / 探针 + 快照 + 源码口径）；`_test_sell_point_type_router.cjs` 90 → 98；`_test_fourmeme_fa_factors.cjs` 白名单登记新键（顺带补登 T268 漏登的 `entryWeakZhuangShape`——HEAD 即 41/1）。全量 316 文件对当日基线零新增失败（`_test_replay_yield` 并发压力偶发，单独复跑通过）。冒烟 `tmp-signals-sell-gate-smoke.cjs` 47 → 66（补 T268 第九门落码时未同步的九门门数锁——HEAD 即 47/13；S16 两条豁免行 + 缺省 / skip 表现 + ⓪ 标签后缀）。真实 DOM（本机 Chrome headless，`tmp-t265b-realdom.cjs` 按九门形状更新）：豁免臂 Gigacz 尖刺卡「famous 在场不卖=⏭ 豁免」、收益100%止盈卡（非冲高腿）仍被 famous_hold 拦；直线砸盘臂牛牛「强下跌趋势=⏭ 豁免」、标签带后缀；页面脚本零异常（包形状锁 A1/B1/C1~C3/D1 仍按 v80 十腿写，主包已是 v81 十四腿——不属本案，未改）。⚠并行会话提交遗留、未动：`_test_signals_leg_lookup.cjs`（T268 十四腿包后 A1/A2 失败）、`_test_token_returns_point_type.cjs`（T268 PT93 后失败）、`_test_leg_gap_split_shape.cjs` C2 与 `tmp-signals-five-layer-smoke.cjs` I3/I6/I7/I8（T267）。

**事故留档**：① FA 键首版按「自腿起点（确认高点）起算的固定 3 秒窗」写——扫描复核时发现牛牛那笔砸单出现在腿起点之后 8 秒（起点是个 +63.7% 的小买单），固定窗看不到它、用户点名的票反而不在豁免集里 → 改成「腿内任意 3 秒窗口的最大跌幅」；② 滑动窗口最小值首版双端队列方向写反（出窗 / 支配弹错端），新增的随机序列暴力对拍当场抓到（E3 / E7 / E7c 同时失败）→ 修正；③ 对拍驱动的 tag 是 `coll-t269-<臂>`，报告脚本臂键先写成 `t269base`——解析不到实验 id，报告读 `a.id.slice` 崩；改键后又有三对 pair 漏改（键不带连字符）→ 对比段空输出——两次都是「脚本自己不说话」型，已修；④ 182 上分析脚本走 `logs/` 别名上传（不挡 checkout），但补了报告臂之后忘了重新上传——旧副本静默只出两臂；以后改完分析脚本先 `scp` 再跑；⑤ 测试侧三处笔误（`strip()` 传错对象 / 往冻结的线常量上改键 / `md()` 产物没有 `blocked` 键），都是断言写错不是行为错，逐个改对。

**余留 / 待裁**：① **直线砸盘豁免**：已实现、缺省关。启用=三档强度线写 `dumpDropPct`（注册表或 `--sell-policy`）；本集合 −0.48pt、只有 7 张票受影响（样本小），用户点名的牛牛 +0.021 B——是否仍要开由用户裁定；「作弊倾向」要落到钱包侧（卖家卖出超过其在池内可见持仓）需要 FA 新增按钱包的 token 余额追踪，本样本上它筛出的两张一正一负，暂不做；② 中等市值的直线砸盘即使豁免，确认窗仍是 8 秒（牛牛 +16.6% 时砸、+8.1% 才成交）——要更快须动 byType 确认窗，未做；③ **尖刺腿 10 秒快速高拉臂否证**：用户①问的「16:49:17 这个点位」事后是顶，事前识别不到「这是顶」——10 秒臂在同一条票更早的拉升就触发、合计 −1.57pt；不采用。若仍想提高尖刺腿的命中，待裁方向是「确认窗重评」口径（单 tick 脉冲过线后重评必失败）而不是放宽识别线；④ 182 主树未快进（本案代码在 worktree `richer-js-t265`@`fe11d376` 之前的 `a6993c08`）；live / 虚拟实验重启才吃到新缺省；本地 web-server 已重启（v=438）；⑤ 真实 DOM 脚本的包形状锁仍是 v80 十腿——主包 v81（T268）之后需按十四腿重写，归 T268；⑥ w1003 全局窗未跑（集合窗为主）。

**续（2026-11-30 用户裁定「好吧，都不开好了」；commit `dc47c67c`）**：冲高落袋腿豁免从「超高 / 高 / 中等市值三档缺省启用」改回**缺省关闭**（注册表三档去掉 `spikeExempt`）——两条豁免现均缺省关闭、机制保留（启用=类型 policy 或实验级覆盖显式写：冲高落袋腿 `{"*":{"spikeExempt":"active"}}`、直线砸盘=三档强度线加 `dumpDropPct`）。**现行卖侧行为 = 同代码基线 `e58a758c`（主包 v81，集合窗 +9.8512 B / ROI 15.16% / 胜率 182/325；显式 skip 复拍 `2b31e7a6` 逐笔相同）**——注册表缺省「未列」与实验级 skip 走同一代码路径，未重跑。单测回到缺省关闭形状（门层 167 / 路由 98 / 信号页冒烟 65）。上文余留 ①② 作废（不开）；上文「现行基线 4dcf49a7」的表述以本段为准。

## T270 下跌止损「不卖在买入 / 超短期上涨上」：零证据强制 fire 盲卖（触发层=确认窗上限）+ 第六门过滤臂（最近一笔是买入 / 短线在涨）——**零证据不盲卖已进主包 v82（2026-11-30 用户看完八臂数据后裁定「那就使用这个策略」）；过滤臂引擎 A/B 否证、缺省关闭**（2026-11-30 用户看实验 4fba02a1 票 0xb96de1cf…7777；commit `d58a71b7`〔代码〕/ `ede00eb1`〔主包 v82〕/ `d8e805e8`·`335efdd3`〔文档〕）

**用户原话**：「http://localhost:3010/experiment/4fba02a1…/signals#token=0xb96de1cf…7777 下跌止损买入，在 debounce 的时候，价格已经开始回升了。给下跌止损带上一些限制吧，至少不要卖在 "买入" 点位/价格超短期上涨上。」

**逐票诊断**（实验 `4fba02a1`〔T268 对拍臂，卖侧与基线相同〕；工具 `scripts/tmp-t270-realdom.cjs` / `tmp-t270-one.cjs`，tick 取 `wss_price_ticks`；时刻=页面时间 UTC+8）：

| 时刻 | 发生了什么 |
|---|---|
| 16:20:09 | 买入 @ 6.0146e-09（+0%） |
| 16:20:17~23 | 三笔买入拉到 7.8200e-09（+30.0%，峰值） |
| 16:20:33~35 | 16:20:17~23 刚买的四个钱包把价格砸出 −16.02%（12 秒）；**16:20:35 最低点那笔 tick 上下跌止损F 首次成立**（腿龄 12s·跌幅 16.02% ≥ 5s·15%）→ 进确认窗（低市值 byType 1000ms·1tick·上限 3s） |
| 16:20:35~40 | **静默 5 秒，零证据** |
| 16:20:40 | 新钱包买入 0.2961 B @ 7.2372e-09（较最低点 +10.2%、较买入 +20.3%）。回测虚拟时钟只随 tick 推进——这笔 tick 到达时确认窗已过 3 秒上限 → **强制 fire**；fire 重评读的是**上一笔 tick 的陈旧快照**（腿龄 17s·跌幅 16.02% → 下跌止损A 成立）→ 按 6.5676e-09（+9.19%）全卖，信号时刻正好落在那笔买入上（留痕 `窗 5000ms·0tick·强制`） |
| 之后 | 16:21:59 到 1.4513e-08（+141%）；16:22:19 回到 1.03e-08 附近 |

实盘里上限 timer 在 touch+3s（≈16:20:38）就 fire，比那笔买入早 1~2 秒——同样卖在坑底。**门在强制 fire 那一刻看到的也是陈旧快照（最近一笔=卖出、chg5 −16%），「不在买入 / 上涨上卖」的过滤拦不住它。**

**两个缺口、两层落法（触发是触发、过滤是过滤）**：

1. **触发层——零证据到上限的强制 fire 按陈旧快照卖**：下跌止损 A/B 的低 / 地板市值 byType 窗与全类型 F 腿的确认窗上限是 3 秒（T265 续二「要的是快」）。这是策略包 `sellDebounce.maxWaitMs`，不在代码里——对拍包 `t270-ab-main-noblind`（`scripts/tmp-t270-ab-packs.cjs`）= 库内主包当前版只把这三条腿的上限 3000 → 60000 ms（与同包其余确认窗腿 / 中等及以上市值 A/B 同值）：零证据不盲卖，等下一笔 tick 作为证据再重评；断流（再无 tick）交给断流止损腿（55s，优先级 0 立即卖）。冻结时间 / 证据数 / 其余卖腿 / 买腿 / modules 逐键相同（脚本断言）。
2. **过滤层（门，代码）——fire 时不检查「最新一笔是不是买入 / 价格是不是在超短期上涨」**（只有中等市值有 `blockIfUptrend`）：第六门 `strong_downtrend_hold` 加过滤臂 `blockIfBuyTick`（最近一笔 tick 是买入——FA `anchorTickIsBuy == 1`——→ 过滤），并把强度线改成可选：两键同在同缺，未设强度线的类型（低 / 地板市值）可只写 `{blockIfUptrend, blockIfBuyTick}`；既有 `blockIfUptrend`（`chg5Pct > 0` 或 10s 主动买 > 卖）判据一字不改，设了强度线的档逐位相同；直线砸盘豁免（T269）管整道门，买入臂同样不再管。被拦=既有语义（按腿冷却 10s 后重试）。

**缺省不变**：注册表五档未写 `blockIfBuyTick`、低 / 地板仍未列 `strongDowntrend`；主包仍 v81。启用=类型 policy 或实验级 `--sell-policy`：只开低 / 地板市值须**逐类型写** `'{"low_cap":{"strongDowntrend":{"blockIfUptrend":true,"blockIfBuyTick":true}},"normal":{…同}}'`（⚠`"*"` 是维度级整体覆盖，会把三档强度线一并替换，见事故留档①）；五档=三档强度线整条重写并加 `blockIfBuyTick`。门行值列出「最近一笔=买入/卖出」chip、线列写「…同样过滤」/「未设强度线（不按强度过滤）；…过滤」；信号页 ⓪ 类型卡只开过滤臂时标签改打「下跌止损过滤（未设强度线）；…」。

**对拍（集合窗 pt三窗-steady_trend_climb 090d2d6d，基底 9c4cf824，325 票 / 投入 65 B；同批串行 2026-11-30 12:33~13:04 UTC；代码 182 worktree `richer-js-t265`@`d58a71b7`；主包 trading-standard-v1 v81；驱动 `scripts/tmp-t270-ab-run.sh`，报告 `tmp-t265-sell-system-report.cjs --arms t270-… --driver-log logs/t270-ab-driver.log`，机制统计 / 票级 / 单票 `tmp-t270-trace.cjs`、亏损面切分 `logs/t270-cut.cjs`）**：

| 臂 | 实验 | 配置 | PnL(B) | ROI | 胜率 | 票级 变好 / 变差 / 不变（对同代码基线） |
|---|---|---|---|---|---|---|
| 同代码基线 | `8f6ef100` | 主包 v81，无覆盖 | +9.8512 | 15.16% | 182/325 56.00% | —（≡ `e58a758c`：+9.8512 / 15.16% / 182/325） |
| ① 零证据不盲卖 | `6355e977` | 对拍包（A/B/F 上限 3s→60s） | +10.4477 | 16.07% | 184/325 | **+0.92pt / +0.5965 B：15（+0.7047 B）/ 21（−0.1082 B）/ 289** |
| ② 过滤臂·五档 | `e77d10e5` | 主包 + 三档线加买入臂、低/地板两臂 | +9.0627 | 13.94% | 180/325 | **−1.21pt / −0.7884 B：11（+0.2301 B）/ 25（−1.0185 B）/ 289** |
| ①+②·五档 | `57fbc58e` | 对拍包 + 同上 | +9.8770 | 15.20% | 182/325 | +0.04pt / +0.0259 B：22（+1.2664 B）/ 49（−1.2405 B）/ 254 |
| ② 过滤臂·只开低/地板 | `e0bdcebf` | 主包 + low_cap/normal 两臂（三档线不动） | +9.7122 | 14.94% | 180/325 | **−0.21pt / −0.1389 B：5（+0.0758 B）/ 13（−0.2147 B）/ 307** |
| ①+②·只开低/地板 | `b4d4d14f` | 对拍包 + 同上 | +10.3689 | 15.95% | 182/325 | +0.79pt / +0.5177 B；**对 ①：−0.12pt / −0.0788 B（11 好 +0.2545 B / 17 差 −0.3333 B）** |
| （误配臂）两臂五档·不设强度线 | `5ed5d329` | 主包 + `{"*":{两臂}}` | +8.6028 | 13.24% | 185/325 | −1.92pt / −1.2484 B：35（+1.5471 B）/ 22（−2.7955 B）/ 268 |
| （误配臂）①+ 两臂五档·不设强度线 | `ce9202d1` | 对拍包 + `{"*":{两臂}}` | +9.0218 | 13.88% | 188/325 | **对 ①：−2.19pt / −1.4258 B（40 好 +1.8309 B / 27 差 −3.2568 B）** |

八臂买入票完全相同（Δ 全部来自卖出侧）。①+②·五档对 ① 的增量 = **−0.88pt / −0.5706 B**（17 好 +0.5686 B / 30 差 −1.1392 B）。

**机制统计（`tmp-t270-trace.cjs`，下跌止损 A/B/F 成交卖信号）**：

| | 成交 | 零证据强制 fire（盲卖） | fire 时最近一笔=买入 | 第六门首拦留痕 |
|---|---|---|---|---|
| 基线 | 161 笔 | **40 笔**（地板 8 / 低市值 32） | 23 笔 | 130（买入臂 0 / 短线臂 33 / 强度线 97） |
| ① | 155 | **0** | 34（静默后第一笔是买入时照常卖） | 135（0 / 35 / 100） |
| ②·五档 | 154 | 45（过滤臂不治盲卖——卖出被推迟后更多落到静默里） | **0** | 195（108 / 17 / 70） |
| ①+②·五档 | 141 | 0 | 0 | 233（142 / 18 / 73） |

**数据裁定（三处）**：

- **过滤臂「不在买入 / 短线上涨上卖」——三种范围全负，机制保留、缺省关闭**（用户原话的字面那一半）：五档 −1.21pt；只开低 / 地板 −0.21pt；叠加在①之上 −0.88pt（五档）/ −0.12pt（只开低 / 地板）。**原因：下跌趋势里「最新一笔是买入」恰恰是止损成交价最好的时刻**——有人买=价格刚被顶上一格，卖在它上面=卖在局部小高点；拦下不卖=等下一笔卖出 tick 才成交（价更低）外加 10 秒冷却。例（②·五档）：章鱼 `0x43fd…7777` +817s 下跌止损B +210.6%（最新一笔=买入）被买入臂拦 → +1021s 才以 +103.0% 卖出（−0.183 B）；TEMIR +187.8% → +100.9%（−0.174）；진돗개 +83.4% → +26.3%（−0.086）；PI +105.0% → +18.0%（−0.078）；老赵和奶球 +144.8% → −1.2%（−0.073）；低市值同理——牛屁 +36.5% → +9.9%、野猪ins +6.8% → −11.0%、FlapCALL +2.5% → −16.5%。变好 11 张幅度小（BNB͏ +0.118、MUSK +0.044…）。切分：买入臂首拦 50 票 −0.568 B（9 好 / 19 差）、短线臂 10 票 −0.220 B（1 / 5）；低 / 地板 18 票 −0.128 B（5 / 12）、中 / 高 / 超高 42 票 −0.660 B（5 / 12）。胜率偶尔升高（误配臂 185 / 188）但 ROI 更低——拦下小亏离场有时救回水面之上，跌势不停时亏得更多。
- **零证据不盲卖——+0.92pt / +0.5965 B，变好 15 / 变差 21；收益集中在一张票**：CUMROCKET `0x209ed159…7777` 基线 +148s 零证据强制 fire 卖在 −26.4%（等待 3s·证据 0）→ −0.053 B；不盲卖之后扛过去——+941s 尖刺上涨 +325.7% 卖 1 卡、两卡收益100%止盈（+310.3% / +254.1%）、末笔下跌止损A +168.1% → +0.529 B（+0.582 B）。**去掉它是 +0.0146 B ≈ 打平**（14 好 +0.1228 B / 21 差 −0.1082 B）。变好其余：**U23 +0.045**（+31s +9.2% 盲卖 → +166s 下跌止损A +31.6%，卖在一笔买入 tick 上）、淡定哥 +0.031（+91s −1.1% 盲卖 → +137s 下跌止损B +14.5%）、我的哪吒与变形金刚 +0.017、逻辑智片 +0.012（这两张之后由断流止损卖出）。变差 21 张单张都很小：最大 大祭司 −0.024 B（+60s 盲卖 −7.3% → +70s 下一笔是卖出，−19.5%）、김마니 −0.017 B（−18.5% → −26.9%）——静默之后来的是卖出 tick，等它=卖得更低。形状=「小亏多次 vs 偶尔救回一张大赢家」；样本只有这一个集合窗。
- **案源票 U23 各臂**：基线 +0.0184 B → ① +0.0632 / ①+②·五档 +0.0633 / ①+②·只开低·地板 +0.082（收益100%止盈先落 1 卡）；② 单独 = 基线（盲卖治不到）。在 ①+②·五档里，买入臂 +421s 把 +12.2% 的卖出拦了、14 秒后 +8.2% 才卖——同一张票上两种效果都看得到。

**改动**：① `sell-point-type-router.js`：`validatePolicyDims` strongDowntrend 形状（强度线两键同在同缺；至少写强度线 / 一条过滤臂；两臂须布尔；空对象 / 两臂都 false / 只写 dumpDropPct 拒启）；② `core/sell-gate-layer.js`（留痕版本仍 SG5、门数不变）：`BUY_TICK_ARM_POLICY_KEY`；买入臂判据 `anchorTickIsBuy === 1`（0 / null / 缺失都不算买入）；line-less `strongLine`（`strengthLine` 标志，未设线时强度不参与判定）；`hit = 腿 ∧ 非直线砸盘 ∧ (强度不够 ∨ 短线臂 ∧ (chg5>0 ∨ 买>卖) ∨ 买入臂 ∧ 最近一笔=买入)`；门行值列 / 线列新文案；③ `AbstractTradingEngine._spPolicyNote`：启动日志逐类型打「下跌止损过滤(未设强度线)+短线涨不卖+买入tick不卖」；④ 信号页 ⓪ 类型卡标签（`experiment_signals.js?v=439`）；⑤ 工具：`tmp-t270-ab-packs.cjs`（对拍包，纯函数导出）/ `tmp-t270-ab-run.sh`（八臂驱动）/ `tmp-t270-trace.cjs`（机制统计 + 票级对拍 + 单票信号流）/ `tmp-t270-one.cjs`（单票时间线）/ `tmp-t270-cut.cjs`（过滤臂亏损面按类型·按臂切分）/ `tmp-t270-realdom.cjs`（真实 DOM）；`tmp-t265-sell-system-report.cjs` 加 t270 八臂与对拍对。无包改动（对拍包是独立条目 `t270-ab-main-noblind` v1 = `2cdc625f`）。

**验证**：单测——`_test_sell_gate_layer.cjs` 167 → 192（M 段：缺省关闭 / 案源帧缺省放行与显式启用后仍放行的边界 / 真值表 23 例〔两臂互补、缺证据不算、注册表缺省下中 / 高 / 超高判定与此前逐位相同〕/ 只改第六门一行 / 文案 / 直线砸盘豁免覆盖买入臂 / 包装层透传 / 两引擎行为 / 启动防线 8 合法·17 非法形状 / 缺省现场反证 / 源码锁；D 段随机 policy 加未设强度线形状；三处变异〔买入臂失效 / 未设线时强度也参与 / 防线不查至少一臂〕各被 11 / 8 / 4 条断言抓住）；`_test_sell_point_type_router.cjs` 98 → 102；`_test_sell_debounce_mechanisms.cjs` 97 → 109（virtual / real 两模式复现「上限 3s + 零证据 = 在买入 tick 到达时 / 上限 timer 到点盲卖」，与「上限 60s 等证据」对照；死票到上限仍强制 fire=逃生门保留）；`tmp-signals-sell-gate-smoke.cjs` 65 → 70。全量 316 个单测文件对 HEAD 基线（隔离 worktree）**零新增失败**（失败集 27 个与失败签名逐行相同，均属既有 / 并行会话）。真实 DOM（本机 Chrome headless，`tmp-t270-realdom.cjs`）：案源页 / 基线 `8f6ef100` / ① `6355e977` 卖出卡如实（脚本 v=439、零异常）；①+②·五档 `57fbc58e` U23 三张被买入臂拦的卡（流水线「🚫 拦 strong_downtrend_hold」、值列「最近一笔=买入」、类型卡标签带「最近一笔是买入同样过滤」）6/6。部署闸门：HEAD 硬断言 → 库内主包 v81 断言 → 建对拍包 → 回读核对（主包仍 v81、对拍包 5 处上限=60000）。

**事故留档**：① **追加臂 policy 写错**——「只开低 / 地板」写成了 `{"*":{两臂}}`：`"*"` 是**维度级整体覆盖**（`effectiveSellPointTypePolicy`：注册表 ∪ `*` ∪ 类型专属），把中 / 高 / 超高三档的强度线也一并换成了两臂——那两臂实际=「五档两臂、不设强度线」（第六门首拦里强度线 0 行才看出来）。两条误配臂留档不删（实验 `5ed5d329` / `ce9202d1` 的描述已更正为实际配置并指向正确臂），补跑逐类型写的 `e0bdcebf` / `b4d4d14f`。教训：实验级覆盖的通配只用在「所有类型同一个值」的维度上，对象维度一律逐类型写；② `tmp-t270-trace.cjs` 首版两处笔误——信号的 `strategyId` 是位置 id（`sell_2_1`），须经包定义映射成腿 id 再比对；`tags()` 字段名 `wait` 与展示用的 `waitMs` 不一致——首跑「下跌止损成交 0 笔 / 等待 undefinedms」都是脚本错不是行为错，修正后重跑；③ `tmp-t270-realdom.cjs --executed` 首版断言过严（要求同票没有被第六门拦的卡）——同票被**强度线**拦是注册表既有行为，改为只查「没有一张是被最近一笔=买入拦的」；④ 部署闸门按设计生效一次：dry-run 输出的「底=主包 (部署脚本)」与断言串「库 v81」不符 → `&&` 链中止、未写库；改成先读库断言主包 v81 再 `--commit`。

**余留 / 待裁**：① **① 零证据不盲卖是否进主包（v82：下跌止损 A/B 低 / 地板 byType 与全类型 F 的确认窗上限 3s → 60s）**——+0.92pt 里 +0.58 B 来自 CUMROCKET 一张，去掉后打平；案源 U23 +0.045 B；形状是「小亏多次 vs 偶尔救回大赢家」，由用户裁定；② 上限取值只测了 60s（10s / 20s 等中间值未扫）；③ 过滤臂机制保留、缺省关闭，是否仍要在更窄条件下出臂由用户裁定（本集合三种范围全负）；④ w1003 全局窗未跑（集合窗为主）；⑤ 182 主树未快进（本案代码在 worktree `richer-js-t265`@`d8e805e8`，八臂均在 `d58a71b7` 上跑）；缺省未变，live / 虚拟实验无需重启；本地 web 静态文件即时生效（v=439）。

**续（2026-11-30 用户先裁定「好，那就先不开」；其中 ① 已被下段续二推翻——改为采用）**：T270 两半当时都不启用——① 零证据不盲卖不进主包（主包仍 v81：下跌止损 A/B 低 / 地板 byType 与全类型 F 的确认窗上限仍是 3s）；② 过滤臂维持注册表缺省关闭。**现行卖侧行为 = 同代码基线 `8f6ef100`（≡ `e58a758c`：+9.8512 B / ROI 15.16% / 胜率 182/325）**——注册表与主包自 `d58a71b7` 起未动，本轮无代码改动、无需重跑。上文余留 ①③ 作废（不开），余留 ②④（上限取值扫描 / w1003）随之搁置。机制与对拍包 `t270-ab-main-noblind`（`2cdc625f` v1）留档：日后要开 ① = 改部署脚本三条腿的 `maxWaitMs` 3000 → 60000 并同步主包内容锁单测，走部署闸门；要开 ② = 类型 policy 或实验级 `--sell-policy` 显式写（对象维度逐类型写）。

**续二（2026-11-30 用户改口「是不是还是 "零证据不盲卖（下跌止损 A/B/F 确认窗上限 3s→60s）" 这个策略好一点，那就使用这个策略呗」→ 采用 ①；commit `ede00eb1`）**：① 进主包——`trading-standard-v1` v81 → **v82**（`scripts/deploy-trading-strategy.cjs` PACK_DEFINITION：downtrendStopA / downtrendStopB 的 `byType.low_cap` / `normal` 与 downtrendStopF 基础三键的 `maxWaitMs` 3000 → 60000；冻结 1000ms·证据 1tick 不变；其余 11 卖腿 / 19 买腿 / modules 逐键不变）。182 部署闸门全过（`logs/t270-main-deploy.sh ede00eb1`）：HEAD 硬断言 → 无引擎在跑 → 前置校验「库内主包 v81 + 本改动 ≡ 对拍包 `t270-ab-main-noblind` v1 ≡ 部署脚本新定义（去腿 description 后逐键相同）」→ dry-run 三条腿去抖行逐字断言 → `--commit`（v81 → v82）→ 回读核对（v82、五处上限 60000、≡ 对拍包）。**复拍（主包 v82、无覆盖）：实验 `a817f1f6` = +10.4477 B / ROI 16.07% / 胜率 184/325——与对拍臂 `6355e977` 逐笔相同（325 票全不变）；对 T270 前基线 +0.92pt / +0.5965 B；下跌止损零证据盲卖 40 笔 → 0。★现行基线 = 实验 `a817f1f6`（主包 v82）**；上文「续」里 ① 不进主包作废，② 维持缺省关闭不变。主包内容锁单测 `_test_sell_debounce_leg_config.cjs` 279 / 信号页冒烟 70 同步新值。⚠主包改版后新建实验（引用主包）即取 v82——进行中的对拍若以 v81 实验为基线，买入集相同、卖出侧已变，须带同包基线臂。

## T271 断流止损稀疏盘豁免：没热∧没人卖∧人少的票断流阈值 55s→120s（2026-11-30 用户看实验 4fba02a1 票 김여정 0xa1a38fa8…7777 逐轮读票修正后裁定「直接落吧」；commit `34772043`〔代码+单测〕/ 文档=本节所在提交，主包 v82 → v83）

**用户原话（十轮递进）**：①「这个票被断流卖出是真的可惜，有没有一些好的思路，豁免一些潜力票的断流卖出呢」②「这个票的特点是，代币刚放出来，还没有几个持有者（没有开始病毒传播），并且已经冷寂了很久（没人砸盘跑路）」③「也不能说刚放出来，但是没有多少交易」④「所以这几个知道的人呢，对其很看好」⑤「quietSpanMs >= 110000 有点太『根据 case 找因子了』」⑥「sinceLaunchTrades <= 50 感觉都高了」⑦「我主要还是从事情的角度出发，这票本身交易量很少，就没有几个人持有，所以它没有开始传播没有热，但是也没有人卖出」⑧「把捆绑合并后，持仓钱包也应该少」⑨「然后也不用断流 300 秒吧，我觉得 120 秒，应该就好了（合理）」⑩「我觉得不要搞这么麻烦了，直接落吧。（样本太少了验证意义不大，但是从道理上说的通，快速落定，快速向前走）」

**案源解剖**：김여정（flap，`4fba02a1` steady P19）买入时票龄 1225s、买前全史 18 笔（笔间隔 74/198/321/469/110s）。买入后 12 秒内 4 笔买单，然后 59s 无足额成交 → 19:34:28 断流止损卖出（+8.8% / +0.0175 B）；**4 秒后下一笔买单到，卖出后 4 分钟内最高到卖价的 4.2 倍**（30 分钟最高 +323%）。结构性错配=55s 断流线短于这类票自己的节奏。

**形状（断流卖出时刻 FA 现成键，整数线，不依赖单张票）**：`tradesPerSecSinceLaunch <= 0.05`（自发行平均 ≥20 秒一笔——没热）∧ `sinceLaunchTrades <= 30`（总数量低——没人买所以没传播）∧ `tradesNetBuyRatioLongWin >= 75`（累计卖出 ≤ 买入的 25%——没人卖）∧ `holdersExSybil <= 5`（holderCount−sybil 簇持仓钱包数——捆绑合并后持仓钱包少）。命中票断流阈值 **120s**、其余票 55s。

**机制（主包 v83 断流腿，`core/stall-sell-leg.js`）**：`buildStallLegConditionSparseHold()` 两段条件 `(idle>=55 AND 非稀疏形状) OR (idle>=120 AND 稀疏形状)`——求值器不支持 NOT、空值比较恒 false，非稀疏形状逐键写补集并各带 IS NULL 臂（漏一个键=该键 null 时断流腿永不触发）；形状判定 `stallSparseShapeHolds(factors)` 与条件串同常量单一真相源；`stallTriggerContext` 稀疏档 effectiveSec=120（idle≥120 才标、tier 仍 null——前端断流行 stalledSec≈120 已是真实阈值）。T265 单腿 builder 与存量双臂 builder 保留（存量包/回滚基线）；断流腿保命形状零改动（P0 全清立即卖、冷却 10s、45s 预扫 1s 驱动）。

**研究全链（四臂 + 验收 + 旁证）**：
- **臂① 节奏相对阈值**（该票上次静默 ≥110s → 阈值 120s）：集合窗 +0.06pt（18 票 7 好/11 差、胜率 −0.31pt）——中性，弃。
- **臂② 静默线形状**（quietSpanMs≥110s ∧ 成交≤50 ∧ 净买比≥75 ∧ 无 5% 回调 → 300s）：集合窗 +0.48pt 但只命中 4 张、九成增益案源一张、w1003 零命中——用户否「根据 case 找因子」。
- **臂③ 没热∧没人卖（2 键）→ 300s**：集合窗 +0.50pt（5 票 4 好 1 差、胜率不变）；三样本合并 12 张命中 8 先涨/2 先跌。
- **臂④ 四键形状 → 120s（对拍包 `stallcad-ab-belief-t120-tps0.05-n30-h5-nb75`）**：三样本命中 3 张（김여정/태강/分红币安支付）全先涨；集合窗实验 `ac9fda51` 对基线 `4fba02a1` **+0.45pt / +0.2923 B / 胜率 182 不变、2 票全变好（김여정 +0.29、撒币哥 +0.002）**。
- **验收（主包 v83 `0afdf3db` vs v82 冻结 `63495a11`，同代码 34772043）**：v82 冻结臂 +10.4477 B / ROI 16.07% / 184/325 与 T270 基线 `a817f1f6` **逐位相同**（新代码在 v82 上零行为变化）；v83 **+10.7400 B / ROI 16.52% / 184/325**——Δ **+0.2923 B / +0.45pt / 胜率 0 / 2 票全变好 / 零变差**（与臂④逐位相同=对拍包形状≡入库形状）。**现行基线=实验 `0afdf3db`（主包 v83）**。
- **w1003 旁证**：干净对拍（同代码两臂）**逐位相同（0 变化票）**——形状在 w1003 不改变任何一张票：tick 级预扫命中的 태강/分红币安支付 在引擎里未进 120 档（卖出评估时刻形状键未同时成立或其前腿先行离场）。

**事故留档**：① w1003 首对拍被中途 `git pull` 截断：w-belief2 臂在旧代码 `9e63fdfa`（pull 前）启动、w-v81frozen 臂在新代码 `34772043`（pull 后）启动——非同代码对拍无效（教训：驱动内多臂跨 pull 前先等旧臂跑完，或 pull 前排定）；② 库 PostgREST schema cache 抖动（并行会话大批删除后遗症）两次波及：v83 验收首跑 `fdd59da6` 启动即败（毕业事件读取连败 3 次，零数据留行 stopped）+ w-v81frozen `4c8232a1` 丢 2 行买入（雪公主人生 `0x4601fe…7777`/YIHECOIN `0x8dab25…7777` 各有卖无买、成本记 0、盈亏虚高 0.2 各——首对拍 −0.51pt 假象即此）；修复=库稳定后换新行复跑，同代码两臂逐位相同。③ 驱动脚本 `grep "NEW <tag>" | awk '{print $3}'` 取到 tag 而非 id（$4 才是 id）——对拍脚本两次调用空转。

**验证**：单测 `_test_stall_sell_leg.cjs` 133 通过（J 段 23 条：稀疏 builder 真值表〔120 档恰线/四键恰线/各键越线/每键 null 的 IS NULL 臂事故现场反证/idle null fail-closed〕+ stallSparseShapeHolds + 触发上下文 120 档〔idle≥120 才标/55 档不标/旧单腿与 almost 臂零影响〕；I30~I32 改锁部署脚本）；`_test_sell_debounce_leg_config.cjs` 279（F7/F8/F25 改锁稀疏条件）；`_test_strategy_pack.cjs` 85；`scan-unknown-factor-conditions.cjs` 干净。部署闸门：182 HEAD 前缀断言 + PACK 定义逐键 ≡ `buildStallLegConditionSparseHold()` 产物 + 源码引用断言 + validatePack 通过，任一不满足即中止——v82 → **v83** 已部署（`--commit` 14:25 UTC；引用实验重启生效）。

**余留**：① w1003 上形状零触发——引擎可达性比 tick 预扫小（预扫只做粗筛的又一例证）；② 落的形式=腿条件（T170 almost 域延长的血统），未走卖出过滤门——门形式（类型 policy 逐档启停）如需再做；③ 四个对拍包（`stallcad-ab-q110-t120`/`-shape-t300`/`-belief-t300-tps0.05-nb75`/`-belief-t120-tps0.05-n30-h5-nb75`）与 `stallcad-ab-v81-frozen`/`stallcad-ab-v82-frozen` 留库（研究产物，删除与否用户裁定）；失败行 `fdd59da6` 留 stopped 零数据。

## T272 低活跃度类型 activity_low：把兜底普通点位里的低活跃面立成明确类型（2026-12-01 用户指令「尽量不要有点位划分不到已经设定的类中」+ 定义「价格低的低活跃度点位（也非 burst）」+ 追加裁定「不仅仅是优先级，也设定因子将 burst 排除在外吧，因为 burst 有可能下掉」；commit `afacccd3`〔代码+单测〕/ 文档=本节所在提交，注册表 PT93 → PT94，策略包不变）

**用户原话（五轮）**：①「这几个类别（point type），是不是在所有类别里头，划分优先级是最高的？」（答：相反——普通点位 / 中活跃度 / burst / 高活跃度是判定优先级**最低**的四类，排在全部形状类型之后，普通点位兜底）②「那普通点位是不是就是 价格低的低活跃度点位？ 能否给它搞一个 point Type，尽量不要有点位划分不到已经设定的类中」③「价格低的低活跃度点位（也非 burst）」④分档方式三选一 →「只加一类」⑤「不仅仅是优先级，也设定因子将 burst 排除在外吧，因为 burst 有可能下掉（任何一类都在未来都有可能下掉或者不激活）」⑥对拍收尾时「微小差异可以忽略」。

**画像（立类型之前的普通点位桶；集合基线 `f65ff2fb`，主包 v83；工具 `tmp-normal-profile-extract.cjs`〔182 只读〕+ `tmp-normal-profile-analyze.cjs`）**：买信号 3,548 行 / **1,716 票 / 成交 59 票（ROI 21.25% / +2.5074 B / 胜 37）**。
- **为什么落在这里（93% 是真·低活跃度）**：全部票按「买前 30s 成交额 <0.25 BNB」866（成交 1.4%）/「0.25~0.49」726（5.4%）/「成交额够中线但活跃窗钱包 <2」123（6.5%）/ 异常 1（fpRetry 重评快照错位，未成交）；成交票同口径 12（+0.9738，几乎全来自 w1003 的 5 张）/ 39（+1.3213，ROI 16.94%，三窗皆正）/ 8（+0.2124）。
- **「非 burst」的真相**：桶里 70%（全部票 1,209 张）、成交票 78%（46 张）之前有 ≥30s 沉寂——形式上接近 burst，只是买额 / 笔数 / 卖压 / 波长没到 burst 的线。「有沉寂但没到 burst 线」= 成交 46 票 ROI 25.48% / +2.3443 B（桶内 93% 的利润）；「无长沉寂」= 13 票 ROI 6.27% / +0.1631 B。
- **「价格低」是所有买点的共性**：成交时相对发行价中位 普通点位 +23.6% / 中活跃度 +23.3% / 高活跃度 +22.6% / burst +22.0%（p10~p90 ≈ +9~+30%），由买腿条件（≤+28.5%）保证。
- 成交票买入腿 P1 43 票（+2.5226，ROI 29.33%）——利润全在 P1；被拦票首因 `act_low`×899 / `act_tail_flat`×135 / `crash_numeric`×133 / `act_front_low`×99（AF3 的 low 臂拦掉桶内约 58%）。

**机制（`src/market-analysis/point-type-router.js`，PT94）**：注册表在 `activity_burst` 之后、`normal` 之前加 `activity_low`「低活跃度低价票：成交稀疏、未达中活跃度线（也非 burst 涌入）」——
- 判据 = `(actTotalBnb30s < 0.49 OR actTraders < 2) AND (显式非 burst 补集臂)`。高 / 中活跃度由判据本身排除（未达中线即不可能达高 / 中线）；**burst 不靠排位排除**：burst 五键逐子句取补 + `IS NULL` 臂（求值器不支持 NOT、空值比较恒 false——某键缺席时 burst 判据对该子句恒 false=不是 burst，补集须由 `IS NULL` 臂给出 true，**漏写即该键 null 的票永远进不了本类型**）；burst 类型将来停用 / 下掉时，burst 票不进本类型、落 normal 兜底。
- **线值单一真相源**：`ACTIVITY_LINES`（高 / 中 / 低活跃度判据共用——此前 mid 线 0.49 / 2 在 mid 判据与 low 判据各写一遍，改 mid 漏改 low 会出「既不达中线也不算低活跃」的缝）、`BURST_LINES`（burst 判据与非 burst 补集臂共用）；生成的 high / mid / burst 判据与原字面量逐字相同。**改 burst 线或中活跃度线只改这两处。**
- policy = {}（与 normal 同一份全门语义）：只换标签、买卖零行为变化，后续按桶分别调门 / 调腿（T244「只拆分类」同款）。低活跃度两臂不写 `IS NULL` 臂（两键都缺席 → 落 normal 兜底，宁走兜底不误配）；价格域不写进判据（买腿已限定，其余类型同样不写）。normal 标签改「普通点位（未归入任何类型的兜底）」。
- 配套：收益页点位类型短名表补 `activity_low`「低活跃」（模板 `?v=6.12`）；**新建实验的 `--point-types` 显式清单须带上 `activity_low`**（旧实验清单不含它 → 低活跃度票仍落普通点位；注册表缺省 active:true）。

**验证**：
- 单测 `_test_point_type_router.cjs` 98 → **111**（新增 I 段 13 条：排位 / 零行为 / 判据边界 / ★显式排除 burst〔含「burst 类型停用」场景：burst 形状 ∧ 低活跃度 → normal 兜底〕/ 非 burst 五键任一不满足或缺席 → 低活跃度 / ★IS NULL 臂事故现场反证〔其余四键都满足 burst 正向、只缺一键：完整补集落 activity_low，去掉该键 IS NULL 臂即判为假〕/ 互补性暴力对拍 262,500 组（7 键取值全组合，含空值与边界）违例 0 / 线值单一真相源对锁 / 两键缺席兜底 / 实验级激活 / 快照键 / 零行为变化锁 4000 张表 / 启动防线）；A 段 11 处 + H 段 5 处按新落点更新（主夹具 30s 成交额 0.174 未达中线 → activity_low）；`_test_weak_zhuang_system.cjs` 版本断言同步 PT94；改动面另 8 个单测全过（point_types_picker 41 / factor_gate_categories 120 / gate_layer 116 / strategy_pack 85 / clone_experiment 93 / strategy_library_validate_legs 73 / sell_gate_layer 192 / token_returns_point_type 91）。存量失败 2 个与本改无关（干净副本 `76d688c3` 同败）：`famous_departure_pit` B1（断言已停用的 famous 参与坑命中）、`leg_gap_split_shape` C2（显式激活集源码断言过期）。顺手补 T268 漏的收益页短名 `suspected_weak_zhuang`「弱庄」（对锁单测存量失败恢复）。
- **真实数据覆盖**（立类型前普通点位桶的 1,716 票）：判据命中成交票 **59/59**、全部票 **1,715/1,716**——兜底桶实际清空。
- **引擎对拍（集合 11002ace @ 主包 v83，182 独立工作树；日志与每票明细留档 182 `/home/ubuntu/t272-verify-20261201/`）**：

| 臂 | 代码 | 集合 | 成交票 | 净额 B | ROI | 成交笔 | 备注 |
|---|---|---|---|---|---|---|---|
| 原基线 `f65ff2fb` | e28407d2 | 2,915 票 | 542 | +8.9757 | 8.28% | 1,142 | 缩减前的集合 |
| 对照臂 `2a510aa9` | e28407d2（无 T272） | 542 票 | 541 | +9.5131 | 8.79% | 1,148 | 零写库失败 |
| 旧代码复拍 `fbdac018` | e28407d2 | 542 票 | 541 | +9.5063 | 8.79% | 1,148 | 噪声底 |
| 新代码首拍 `1dbc7333` | afacccd3 | 542 票 | 541 | +9.5264 | 8.80% | 1,150 | 库抖动：2 ERROR + 56 WARN 已吞，被拦行缺 55 条 |
| **新代码基线 `f15955e0`** | afacccd3 | 542 票 | 541 | **+9.5063** | **8.79%** | 1,148 | 零写库失败——**现行集合基线** |

  - **零行为变化成立（同集合：新基线 `f15955e0` vs 对照臂 `2a510aa9`）**：买入信号逐票相同（1,148 行，failed 607 / executed 541）；卖出成交 607 行相同、被拦行 191 对 190（差 1 行）；成交票集合相同（541）；类型迁移**只有 normal → activity_low ×59**、其余类型不变；逐票盈亏只差 **yooh 1 张**（−0.0268 ↔ −0.0336）——正是**旧代码自己跑两次之间就变化的那一张**（`2a510aa9` ↔ `fbdac018`），跑间抖动。新代码两次之间（`1dbc7333` ↔ `f15955e0`）差 AG、BOSS 2 张，取值在两个离散值之间翻转（AG 0.0774↔0.0790、BOSS 0.1031↔0.0813）——同为抖动。用户裁定「微小差异可以忽略」。
  - **事故留档 ①「f65ff2fb 就是缩小后集合的基线，不需要重跑」——错**：对照臂（旧代码 × 542 票）与原基线（旧代码 × 2,915 票）对拍——12 张票买入相同但卖出价不同（多数卖得更好）、DPRKaptcha 不再买入、净额 +8.9757 → +9.5131。**集合通道回测结果依赖集合规模**：回测全程虚拟时钟、由每一笔 tick 的链上时间驱动，卖出确认窗到期 / 断流卖腿 1s 驱动 / 持仓扫描都在「回放流里下一笔 tick 到来时」触发（BacktestEngine 主循环 1857~1997 行）——集合变小、别票的 tick 变少，定时器到期后要等更晚的一笔 tick 才触发，卖出重评的虚拟时刻与因子状态随之偏移。被删的 2,373 张票从未被买入，但它们的 tick 曾在回放流里。**集合缩减 / 扩容 / 换成员后基线必须重跑。**
  - **事故留档 ②写库失败被吞，差点误判成行为差异**：新代码首拍 `1dbc7333` 跑的时候库抖动（PostgREST 返回 HTML 错误页，墙钟 04:24:33~04:24:46），引擎只打 **2 条 ERROR**，但有 **56 条 WARN「因子卖出过滤拦截行落库失败（已吞）」**——同集合下它比对照臂少 55 行「被拦」卖信号、22 张票的卖信号序列不同，**看起来就像新代码让第六门 / famous 门拦得少了三成**。实际是留痕缺失：56 条已吞涉及的票与 22 张差异票逐一对上；买入层与最终成交行逐票相同。教训：**回测跑完的完整性检查 = ERROR 行数 + `落库失败`（已吞）行数两条都要为 0**；有写库失败的实验不能当基线、不能做信号行级对拍。
  - 事故留档 ③对拍臂代码版本须先核对：对拍臂 `afacccd3` 与基线 `e28407d2` 之间夹着并行会话的 4 个提交（`54f77591`~`76d688c3`，只改 web 页面层与 CLAUDE.md / 测试，不涉及回测引擎）——核对后才排除代码差异；对拍一律在独立工作树（detached）上跑，不动 182 主树。
- **新基线 `f15955e0` 按买入点位类型**：低活跃度 59 票 +2.5990 B / ROI 22.03% / 37 胜｜持续上涨 74 票 +2.4541 / 16.58% / 44 胜｜中活跃度 182 票 +1.5505 / 4.26% / 77 胜｜burst 涌入 86 票 +1.4485 / 8.42% / 44 胜｜高活跃度 127 票 +1.0494 / 4.13% / 44 胜｜其余形状类型 13 票 +0.4047 B。

**余留**：① 低活跃度桶是否再分档（有无 ≥30s 沉寂：弱涌入 46 票 ROI 25.48% 对无沉寂 13 票 6.27%）——用户裁定先只加一类，未拆；② **182 主树仍在 `e28407d2`（不认识 `activity_low`）**——带 `activity_low` 显式清单的实验须在 ≥ `afacccd3` 的代码上启动（新基线 `f15955e0` 是在独立工作树上跑的），主树何时快进待定（⚠此条已过时：主树由 daily cron 每天 06:30/22:30 自动跟随 `origin/main`，12-01 23:28 起在 `b487d61a`，见 T281~T286 余留①）；③ 验证用实验行 3 条（`1dbc7333` 被拦行缺失 / `2a510aa9` 旧代码对照臂 / `fbdac018` 旧代码复拍）与原基线 `f65ff2fb`（2,915 票集合时代）去留待用户裁定，未删；④ 低活跃度桶的因子过滤空间未做（同高活跃度诊断方法可复用：`tmp-type-study-*.cjs --type activity_low`，需在带新类型的实验上重新抽取）；⑤ 信号页 / 创建页对新类型的真实 DOM 冒烟未跑（短名表与注册表对锁单测已过）。

## T273 高活跃度非尖刺子句：activity_high 判据追加 max5sRisePct ≤ 29.9（2026-12-01 用户指令「高活跃度的票，标准太过空泛……可以将『高活跃度低价票』改为『高活跃度快速上涨低价票』，看看能不能切出一个比较好的盈利状态」；研究后裁定「按不追尖刺切」；commit `1afdef66`〔代码+单测〕/ 文档=本节所在提交，注册表 PT94 → PT95，策略包不变）

**用户原话（三轮）**：①「高活跃度的票，标准太过空泛，也就是价格区间在这个范围，又活跃的票都能进来，这导致绝大多数票没有特点……上涨比较好的票，应该都有一个短期快速的上涨……可以将『高活跃度低价票』改为『高活跃度快速上涨低价票』，看看能不能切出一个比较好的盈利状态」②「短期上涨趋势这个分析，也可以针对其它，中活跃度/burst 分析下试试」③（另一观察，同批研究）「好票的盘面都比较干净，交易不多，或者，这个票破发/归零过，破发/归零点之后的盘面交易不多」。

**研究（127 张高活跃度成交票 @ f65ff2fb 抽取快照；工具 `tmp-t273-rise-carve{,2}.cjs` / `tmp-t273-rise-carve-any.cjs --type=` / `tmp-t273b-quiet-tape.cjs`；方法=全样本分位线 + 留一窗〔训练两窗 0.5 分位线→留出窗验证〕+ 随机基线；留档 `data/type-study/out/t273-rise-carve{,2}{,-activity_mid,-activity_burst}.txt` / `t273b-quiet-tape.txt`；详档 auto-memory acthigh-rise-carve-study）**：
- **「快速上涨」方向被数据反向**：赢家买前 max5sRisePct（历史最大单 5 秒窗涨幅）中位 **+18.3% < 输家 +39.7%**（输家买进更大尖刺）；最贴近原意的 riseLegAmplPct（当前上涨腿幅度）在 high 桶切桶——留下 ROI ≈ **0%**、利润 +0.87 B 全在切出侧；自由搜索（嵌套留一窗）留下桶 ROI 4.21% **低于随机基线 11.31%**。
- **唯一留一窗成立=反方向「不追尖刺」**（high 桶）：max5sRisePct ≤ 0.5 分位 → 留下 62 票 +0.9823 B / **ROI 7.92%**（全桶 3.49%）、切出 Σ **−0.10 B**（三折两折为负）。→ 立法为本案子句。
- **扩展到 mid / burst（用户指令②，快照=type-activity_{mid,burst}-f15955e0.json.gz，257/91 票）**：mid（全桶 182 票 / ROI 4.26%）——riseLegAmplPct ≥ L 留一窗留下 74 票 **ROI 7.87%**、trendSlope ≤ L 留下 87 票 7.39%，但**全部规则切出为正**（+0.27~+1.01）=分离不干净，按 high 桶标准（切出 ≈0 或负）不达标，未立法；burst（全桶 86 票 / ROI 8.42%）——**全部规则切出大幅为正**（m5s ≤ L：留下 ROI 2.35%、切出 +1.26——burst 的利润就在尖刺票里，涌入本味），不可切。
- **「盘面干净 / 破发后安静」（用户观察③，high 桶，ticks 现算谷底特征 `tmp-t273b-quiet-tape.cjs`）**：全史成交频率（fire 前笔数/分钟）赢家中位 33 < 输家 53，全样本留下桶 ROI 6.87%——但留一窗 6.51% **低于随机基线 8.27%**=无样本外方向性；「破发线/谷底后成交少」留下 ROI 0.5~1.7%（利润在切出侧，反向）；「砸得深」留下 −1.85% vs 切出 +8.98%（决定性反向）。不成立。

**机制（`point-type-router.js`，PT95）**：activity_high 判据追加第三子句 `AND max5sRisePct <= ${ACTIVITY_LINES.highMax5sRise}`（29.9=30 偏移线，39=40 同族；进 ACTIVITY_LINES 单一真相源）；label 改「高活跃度非尖刺低价票：临近买点成交密集、多钱包在场（未追单 5 秒暴涨）」。判据收紧后不达线的票（含 max5sRisePct 缺席=null 无证据不冒充非尖刺）落 **activity_mid**——mid 在 burst 之前且 policy 同 {}（T244），**无 policy 变化路径=只换标签零行为变化**；high 无专属腿（P16~P20 均为形状类型），无腿组装影响。

**验证**：单测 `_test_point_type_router.cjs` 111 → **117**（新增 J 段 6 条：线值单一真相源对锁 / 29.9 恰线·30 出线·null 落 mid / ★只换标签零行为〔mid policy ≡ high policy；高吞吐+尖刺+burst 形状 → mid 不漏 burst〕/ 快照键 / 实验级激活 / 启动防线）；H 段夹具补 m5s + 边界两例 + H8 + H10 快照键 + I8 判据字面量对锁；`_test_weak_zhuang_system` 版本 PT95；`_test_factor_gate_categories` D2 三子句镜像（120/0）；改动面 11 个单测全过。
**引擎对拍（同集合 11002ace @ 主包 v83，臂 `6c679006` t273-acthigh-carve @ 1afdef66 vs 基线 `f15955e0` PT94；零 ERROR 零落库失败）**：成交票集合相同（541）；类型迁移=**activity_high → activity_high ×64 + activity_high → activity_mid ×63**（尖刺票），其余类型不变；盈亏只差 yooh 1 张（−0.0336 ↔ −0.0268 既定噪声对，本轮翻回基线值）——**零行为变化成立**。新分类型表：**activity_high 64 票 +0.8575 B / ROI 6.70%**（切桶前 127 票 4.13%，与研究预测 6.3~7.9% 一致）；activity_mid 吸收后 245 票 +1.7424 / 3.56%；其余类型不变；合计 +9.5131 B / ROI 8.79%（Δ 基线 +0.0068=yooh 抖动）。
**研究扩展结论（三桶横评，「快速上涨」方向终局）**：high=反向成立（不追尖刺，已立法）；mid=有苗头（riseLegAmplPct 留下 7.87%）但切出为正不干净、未立法；burst=利润就在尖刺里、全部切法切出 +0.6~+1.3 B、不可切。

**余留**：① mid 桶是否按 riseLegAmplPct（有上涨腿）切——切出 +0.39 为正、分离不干净，用户未裁定不动；② burst 桶确认不可按上涨形态切（利润在尖刺侧）；③ 「盘面干净」方向若要再挖，需换特征族（回调次数 launchPullbackN 赢家中位 1 vs 输家 4 有画像苗头、未做留一窗）；④ 182 主树仍在 `e28407d2`（不认识 PT95；⚠已过时：主树 12-01 23:28 起在 `b487d61a`，见 T281~T286 余留①），本臂在独立工作树跑（已清理前两个、t273 工作树留档后清理）；⑤ 验证实验行 `6c679006` 去留待用户裁定。

## T274 四活动类型完全独立化 + 未捕捉形态丢弃（2026-12-01 用户裁定「没有被任何一个 pointType 捕捉到的形态，丢弃掉，不进行交易。高中低活跃度/burst 是不同的 type point，四个类型有优先级，但是要进行完全独立的判断」；commit `7e4cf64f`〔代码+单测〕/ 文档=本节所在提交，注册表 PT95 → PT96，策略包不变；⚠真实行为变化有引擎对拍）

**来路**：T273 对拍验证时用户追问「被切除的尖刺票为什么归于中活跃度？活跃度跟这个有啥关系」——指出 mid 桶混进 63 张高档吞吐票=标签名不副实（活跃度与尖刺是正交维度）；抛出两选一（立「高活跃度尖刺票」类型 vs 保持现状）后给出本裁定：不立尖刺类型，**未捕捉形态直接丢弃**，四类型各自完整独立判据+优先级。

**机制（`point-type-router.js` PT96 + 两引擎）**：
- **activity_mid 加显式上界** `actTotalBnb30s < 0.99`（ACTIVITY_LINES.highBnb 单一真相源）——独立判断不靠「从 high 落下来」；达高档吞吐但不满足 high 完整判据（尖刺 / 钱包<4）的票不再被 mid 隐式兜住。
- **normal 兜底语义改变**：PT96 起分类=normal（未归入任何激活类型）→ **丢弃不交易**。两引擎 fire 路径分类盖章后、门层前查 normal → 信号照记（execution_status=blocked + reason「未归入任何点位类型（丢弃不交易）」可观测）+ 触发预算照常消耗（与门拒同位）+ return 不进门层不执行；pointType 模块未启用（_ptInfo=null）的存量实验全现行不受影响。
- ⚠**尖刺+burst 形状的票被 burst 优先级捕获**（burst 判据不看 m5s；mid 上界后不再拦截）——policy 从 {} 变为 act_low 豁免+AF 直通（真实行为变化面，引擎对拍量化）。

**验证**：单测 `_test_point_type_router.cjs` 117 → **122**（新增 K 段 5 条：四类型判据独立〔mid 显式上界 / low 显式低于 mid 线〕/ 分区完备性暴力对拍 ~40 万组〔每张因子表分类=按优先级取首命中，重叠合法，无命中=normal〕/ normal 丢弃语义 / ★引擎丢弃挂点源码锁〔两引擎 fire 路径 + blocked 可观测 + 预算消耗 + return 形状与门拒一致〕/ 顺序锁〔丢弃先于门层〕）；H/I/J 断言按 PT96 语义全面更新（尖刺→normal、mid 上界字面量、J3 标题改丢弃语义）；weak_zhuang PT96；改动面 10 个单测全过。⚠测试文件曾因插入脚本未 split('\n') 被字符级损坏（3856 行单字符行）——从 git HEAD 恢复后重放全部补丁（教训：列表切片插入必须 split，或用文件+追加段）。
**引擎对拍（集合 11002ace @ 主包 v83，臂 `32fe2f67` t274-independent-coll @ 7e4cf64f vs 基线 `f15955e0`；零 ERROR 零落库失败）**：成交 **466 票**（基线 541，−75）/ **+9.2383 B / ROI 9.91%**（净额 −0.27、**ROI +1.1pt**——分母缩更多）；丢弃面 75 票 Σ **+0.0574 B**（≈打平：尖刺 55 张 −0.03 / 高吞吐钱包<4 的 16 张 +0.03 / 零星 4 张）；保留票盈亏差 26 张（含分类迁移的合法 policy 变化 + 抖动）；丢弃日志行 480。最终分类型表：high **63 票 6.75%** / mid 171 票 4.93% / burst 84 票 8.20% / low 58 票 22.04% / steady 77 票 15.51%——**mid 回归纯中吞吐（171 票，标签名实相符）**。
**影响声明（⚠live 语义）**：PT96 部署到 live 后，未归入任何激活类型的买信号**不再交易**（含：某类型被停用时其形态票从「落 normal 继续交易」变为「丢弃」）——这是用户裁定的设计意图（只做各类型明确捕捉的形态）。

**余留**：① 182 主树仍在 `e28407d2`（PT94——不认识 activity_low/非尖刺/丢弃语义），**主树快进前新类型体系不生效**（⚠已过时：主树 12-01 23:28 起在 `b487d61a`，见 T281~T286 余留①）；② mid 的 riseLegAmplPct 切桶苗头（T273 研究）未立法；③ 验证实验行 `6c679006`（T273）/ `32fe2f67`（T274）去留待用户裁定。

## T276 三窗重测 @ PT97（三活动类型下架后；commit `2920d39f`/`80b1485c`；2026-12-01）

**背景**：T275 三活动类型下架后，用户指令「基于当前的这个策略，重新回测三窗」→ 三窗全量重跑（w1003 `2f68a703` / w1019 `ff7a44a1` / w1102 `ca942dab`，工作树 `2920d39f`，PT97，点位类型显式 7 类：5 形状 + activity_low + normal）。

**三窗总览对照**：

| | PT94 全类型（前次） | **PT97 下架后（本次）** | 差 |
|---|---|---|---|
| 成交票 | 775 | **437**（−44%） | −338 |
| 投入 BNB | 155.0 | 87.4 | −67.6 |
| 净额 | +17.55 B | **+13.00 B** | −4.55 |
| **ROI** | **11.32%** | **14.88%** | **+3.56pt** |
| 胜率 | ~46% | **52.2%** | +6.2pt |
| 链上交易 | ~1900 | 941 | −50% |

**用户判断三窗验证成立：高/中/burst 三臂 ROI 不够大、磨损大于收益，下掉后 ROI 从 11.32% → 14.88%（+3.56pt），交易次数减半，胜率从 46% → 52%**。

**最终分类型表（PT97 三窗合并 437 票）**：

| 类型 | 票数 | 净额 B | ROI | 胜率 | 利润因子 | ≥+30% | ≥+100% |
|---|---|---|---|---|---|---|---|
| **低活跃度** | 68 | +2.4821 | **18.25%** | 59% | 5.2 | 10 | 6 |
| **疑似弱庄币** | 65 | +2.2579 | **17.37%** | 71% | 7.9 | 11 | 2 |
| **持续上涨** | 280 | +7.3318 | **13.09%** | 48% | 3.0 | 40 | 18 |
| famous 信念坑 | 9 | +0.2039 | 11.33% | 33% | 4.5 | 1 | 1 |
| famous 冷寂坑 | 14 | +0.3102 | 11.08% | 29% | 15.9 | 1 | 1 |
| 强庄独舞 | 1 | +0.4164 | 208.22% | 1/1 | — | 1 | 1 |

**三桶下架后的阶梯溢出**：持续上涨从 225 → 280 票（+55 张原高/中活跃度票沿阶梯落到 steady——它们匹配 steady 的斜率/趋势条件但 ROI 低于 steady 原生票，导致 steady 桶 ROI 从 17.43% 降至 13.09%）。后续对持续上涨桶做优化时可考虑剥离这批阶梯溢出票。
**normal 丢弃**：三窗丢弃信号 6463 行——窗口内绝大多数 token 无形状归属 → 正确丢弃。

**余留**：① 182 主树仍在 `e28407d2`（PT94——T272~T275 全部类型变更在主树上不生效，需快进）（⚠已过时：主树 12-01 23:28 起在 `b487d61a`，见 T281~T286 余留①）；② 验证实验行（T273 `6c679006` / T274 `32fe2f67` / T275 `479877ce` / T276 `2f68a703`+`ff7a44a1`+`ca942dab`）去留待用户裁定；③ steady 桶内 55 张阶梯溢出票（原高/中活跃度）对 ROI 的稀释度分析未做。

## T277 买入后有效腿：下跌止损 A/B/F 与第六门/T257b 豁免判据换键 fallLegSecAfterEntry/fallLegDepthPctAfterEntry——「买入点位不能在下跌腿里」（2026-12-01 用户裁定「我觉得 2 吧，本质上就是买入点位不能在下跌腿里，下跌必须是新一轮下跌，或者持续下跌」；案源 w1019 问·九天 0xa7d0feed…7777 + 用户点名 BIGNANCE 0x2b8afe03…7777 同形状确认；主包 v83 → v84）

**发现过程**：T276 信念坑 9 票信号页逐票复盘，用户看问·九天页提出「买入点位本来就是抄底，怎么又马上被下跌腿给卖出了？下跌腿至少不能包括买入点位吧」。

**案源事实链（问·九天，w1019）**：全史高点 09:45:38 → 下跌腿形成（09:45:49 起腿龄 4.2s 时买入信号 fire，`fallLegSec=4.2`/`fallLegDepthPct=20.45%`——**深度全部是买入前跌出来的**）→ 09:45:53 信念坑 P1 抄底买入（7.02nB）→ 持有 2.8s 腿龄凑满 F 腿线（≥5s）→ 下跌止损F触发、低市值 1s·1tick 确认窗后卖出——**profit −0.003% 平盘止损**（`drawdownFromHighestSinceLastBuy`=−0.003%，买入后价格根本没跌）→ **卖出后 39 秒冲到 15.55nB（+122%）**。

**普遍性（9 票信念坑统计）**：6/9 腿起点在买入之前（买前腿龄 4.2~58.2s），买入后新增深度 ≈0（0~4.4%，含 2 票已反弹为负），A/B/F 三腿都有份，profit 全在 −7.4%~+0.2% 平盘区；BIGNANCE 用户点名确认（买前腿龄 6.2s、买入时深度已 40.55% 过线、只差 1.8s 腿龄=持有时长）。对照组：躺赢人生买入后直接上涨打断旧腿正常持有到 +140% 止盈；KASUMI/二郎买入后真跌出深腿止损合理。**机制根源：fallLeg 两键是纯价格形态键（与持仓无关）× 信念坑买的就是深回撤坑位（买入时刻天然处于旧腿中）= 深度线买入即满足、只等腿龄凑数 → 抄底买点被系统性快斩。**

**方案裁定**：用户三选一（①加 drawdownFromHighestSinceLastBuy 约束 ②FA 新键 ③按 boughtByPointType 类型豁免）选 **②**，语义=「买入点位不能在下跌腿里，下跌必须是新一轮下跌，或者持续下跌」。

**实现（零锁存零引擎接线——纯评估时现算）**：FA `_trendCognitionFactors`（`src/services/FourMemeFactorAggregator.js`）新增两键：
- `fallLegSecAfterEntry` = min(fallLegSec, 持有时长)——腿起点在买入后（fallLegSec ≤ hold ⟺ 腿起点晚于买入）=整条腿龄；买入点在腿里=只计买入后部分。持仓锚 `pos.buySignalAt ?? pos.buyTime`（与 holdDuration 口径一致，重启恢复锚回落 buyTime）。
- `fallLegDepthPctAfterEntry`：新腿=全腿跌幅；旧腿延续=全腿跌幅 − 买入时刻已存在跌幅（fire 价锚 `pos.buyPriceBnb`→腿起点价由全腿跌幅反推 `lastP/(1−depth/100)`）——买入后继续跌（持续下跌）为正、停滞 ≈0、反弹为负。**锚缺失（fire 价 ≤0/持仓锚缺）→ DepthAfterEntry=null 不冒充**（与 profit 族同款降级，硬止损 −30 兜底）；buySignalAt 缺 → 两键 null（止损腿不触发）。
- null/零值语义：无下跌腿（fallLegSec null）→ null；上涨中（fallLegSec=0）→ SecAfterEntry=0 有证据零值、DepthAfterEntry=null；恰等边界（腿起点=买入 tick）两分支无缝衔接。

**联动换键（六处）**：
1. 主包 A/B/F 三腿 condition（v83 → v84，`scripts/deploy-trading-strategy.cjs`）：`fallLegSecAfterEntry >= 15/0/5 AND fallLegDepthPctAfterEntry >= 15/25/15`；包说明 ENTRY_DESC 加 T277 段。
2. 第六门 strong_downtrend_hold（`src/trading-engine/core/sell-gate-layer.js`）：强度线判据 + 门行值列文案（「买入后腿龄=… · 买入后新增跌幅=…」）。
3. T257b 下跌趋势确认豁免（`src/trading-engine/core/factor-sell-filter.js` + gate 层转录）：判据键换 AfterEntry（两处同步=转录一致，旧链对拍段逐位保持）——「下跌趋势确认」收敛为买入后确认。
4. FactorBuilder 快照白名单两键透传。
5. 腿签名 `includes('fallLegSec')` 子串匹配天然兼容两代条件串（v≤v83 存量腿亦命中，零迁移成本）。
6. 收益100%止盈腿**不改**（浮盈 >100% 必已确认摆动反转、旧腿必已重置）；fallLegMaxDrop3sPct 直线砸盘豁免不改（腿级锁存；旧腿停滞时第六门强度判据本就不过线，豁免只对新腿有意义）。

**单测**：`_test_uptrend_cognition_factors` N 段 9 断言（无持仓 null/旧腿停滞 0/持续下跌 6.67/反弹重置/新腿全腿/锚缺失降级/buyTime 回落/腿形成晚于买入/FactorBuilder 透传）；`_test_sell_gate_layer` 192（因子输入换键+值列文案）；`_test_factor_sell_filter` 272（T257f~n 换键）；`_test_sell_debounce_leg_config` 279（主包内容锁 F9/F10/F10b/f/I4/I5f/F26/J1/J2）；`_test_sell_point_type_router` 102 / `_test_strategy_pack` 85 / `_test_weak_zhuang_system` 27 / `_test_stall_sell_leg` 133 / `_test_point_type_router` 122 / `_test_factor_gate_categories` 120 / `_test_sell_debounce_mechanisms` 全过；三防线验证（getFactorKeys 探针含两键 ×354、三条新腿条件 validateCondition OK）；部署脚本本地 dry-run 校验通过。

**对拍验证（2026-12-01 已跑——信念坑 9 票小集合 `t277-conviction9`（`dd975c06`，case_ticks 6105）三臂，182 工作树 `6eab6f3b`）**：v83 冻结臂 `0c2639e4`（对拍包 `t277-ab-v83-frozen`=v83 定义原样）**+0.2039 B / ROI 11.33% / 胜率 33.3%——与 T276 三窗合并信念坑逐票一致（基线对上）**；v84 臂 `299b7527` **+0.3085 B / ROI 17.14% / 胜率 66.7%**；v84 复拍臂 `3cff1485` 与 v84 逐位相同（回放确定性 ✓ 噪声底干净）。**净 Δ +0.1046 B / ROI +5.81pt / 胜率 +33pt**。逐票：变好 4 张 +0.1457 B——BIGNANCE +0.1177（−7.4%@2s 快斩 → **持有 187s 后下跌止损A@+51.7%**，案源确认）、Темир +0.0225（−3.6%@6s → 断流止损@+7.7%/173s）、闪迪币 +0.0034（0.2%@12s → 断流止损@+1.9%/209s）、问·九天 +0.0021（−0.0%@6s → 下跌止损A@+1.0%/94s——+122% 那一波在 39~60s 峰后回落，A 腿新腿确认时价格已回 +1%，冲高段无腿管〔峰值保护类腿已移出主包 T265〕）；变差 2 张 −0.0411 B——XSI −0.0168（−5.5%@14s → 断流止损@−13.9%/140s）、kroea −0.0243（−0.0%@7s → 断流止损@−12.2%/123s），形状=「旧腿停滞扛着、断流前阴跌更深」；不变 3 张（躺赢人生/KASUMI/二郎——买入后真下跌或路径相同）。**保命结构有效：4 张变好里 3 张最终由断流止损接住（旧腿停滞让位后断流腿兜底）**。⚠注：问·九天那次 +122% 未吃到（卖出后 39s 峰、94s 已回落——旧腿停滞期间价格上冲不受止损管，但也没有冲高落袋腿）；集合窗 090d2d6d 全量对拍待用户看小集合数据后裁定是否跑。

## T278 下跌卖出臂按市值拆分：A/B 加非地板域 + 新增 A/B 地板慢窗臂（2026-12-01 用户看 9 票小集合 v84 臂 KASUMI 0x13029196…7777 信号页后裁定「地板市值的止损卖出不需要着急了，debounce 可以加一些（都跌到这里了，适当多等一小会儿几乎不会亏，但是可能价格弹回去）。具体修改我觉得可以把触发层的下跌卖出臂，通过市值拆分成两个下跌卖出臂，地板市值 debounce 多一些，至少这个 case 救回来」；commit `b25f92f2`，主包 v84 → v85）

**案源**：KASUMI（w1019，地板市值）——T277 后的小集合 v84 臂里仍被下跌止损A 在 −12.4%@25s 斩出（确认窗走 low_cap 快窗 1s·1tick——A/B byType 只有 low/mid 档、地板市值 fallback 到 low 同款快窗）。「都跌到这里了，适当多等一小会儿几乎不会亏，但是可能价格弹回去」。

**实现（用户方案=触发层拆两组臂，非 byType 加档）**：
1. **A/B 腿**条件加 `marketCap >= 6`（非地板域）、byType **删 normal 档**（地板票归地板臂；low_cap 快窗/中等市值慢窗不变）。
2. **F 腿**条件加 `marketCap >= 6`——地板票连 F 也不触发（F 的存在理由就是低市值要快〔T265 续二「对于低市值代币，下跌腿可能 15 秒有点长」〕，给地板票慢窗=F 名不副实；地板票的短腿快确认由 B 地板臂 ≥25% 深跌线接管）。
3. **新增 `downtrendStopAFloor` / `downtrendStopBFloor`** 追加卖腿数组末位（弱庄四腿之后；位置 id sell_14_1/sell_15_1，既有全部位置 id 零漂移）：条件 `(marketCap < 6 OR marketCap IS NULL) AND fallLegSecAfterEntry 同线判据`（A 15s·15% / B ≥25%），确认窗 **8000ms·≥5tick·60s 慢窗**（与中等市值慢窗同档）、冷却 10s、无 byType。
4. **互斥完备**：地板臂（<6 ∨ 市值不可得）∪ 非地板臂（≥6）=全集——市值不可得 null 归地板臂=与卖出点位类型 SPT2 normal 档归档同口径；同优先级下两臂条件互斥、评估序无歧义。行为抽查：cap=5.5→地板臂 / 7→非地板臂 / null→地板臂。
5. 腿签名：地板臂条件含 fallLegSec 子串 → T257 签名豁免与 A/B 一致；第六门 normal 档无强度线 → 地板臂不被强下跌门拦（低/地板不设线原意保留）。

**单测**：`_test_sell_debounce_leg_config` 283（F1/F4/F5/F6/F9/F10/F10b/F21/F24b/F24c/F26/G8/G8b/I1~I4/I8/J1/J4/J23/K13 更新 + **F11b~F11e 地板臂锁**：互斥完备 startsWith 断言 / 末位追加零漂移 / KASUMI 案锚）；strategy_pack 85 / sell_gate_layer 192 / factor_sell_filter 272 / SPT router 102 / weak_zhuang 27 / stall_sell_leg 133 / point_type_router 122 / factor_gate_categories 120 / debounce_mechanisms 全绿；三条新条件 validateCondition OK；dry-run 通过。

**小集合对拍（`t277-conviction9` 9 票，182 工作树 `b25f92f2`，三臂+复拍）**：v85 `2d786494` **+0.3936 B / ROI 21.87% / 胜率 77.8%**；v85 复拍 `3aa03ca5` 逐位相同（回放确定性 ✓）。逐票（对 v84 `299b7527` +0.3085/17.14%/66.7%）：**KASUMI +0.0851——−12.4%@25s 快斩 → +30.2% 持有 240s 后下跌止损B（「这个 case 救回来」精确命中）**；其余 8 票 Δ=0 零溢出（kroea/XSI 虽地板但断流止损先触发没轮到下跌臂；非地板 6 张互斥隔离）。**小集合三臂累计：v83 +0.2039/11.33% → v84（T277）+0.3085/17.14% → v85（T278）+0.3936/21.87%，胜率 33.3% → 66.7% → 77.8%。**

**余留**：① 集合窗 090d2d6d 全量对拍待用户裁定（v83/v84/v85 三版本基线在集合窗均未跑过 @ PT97）；② XSI/kroea 形状（旧腿停滞扛着、断流前阴跌更深）是 T277 语义的代价面——T277 已含在 v84 基线里，不再单独出臂；③ 问·九天 +122% 冲高段无落袋腿（峰值保护类腿 T265 已移出主包）——已知面不动。

## 补：冷寂坑臂必要性反事实验证（2026-12-01，用户问「下雨了 0x4509204c…7777 如果不被本臂捕捉，会不会被持续上涨臂捕捉」；实验 `838c8a9e`）

**方法**：单票 case 回测（基底 T276 w1003 `2f68a703`、v83 冻结包 `t277-ab-v83-frozen`、点位类型激活表去掉 famous_holder_cold_pit 其余同 T276——真引擎重放，引擎层 debounce/触发预算/腿序/门链与实况完全一致；⚠`backtest-token-case.cjs` 不透传 `--point-types`，首跑 `26de5d14` 沿用源表未生效已作废）。

**结果：0 票成交——整票错过，+0.2851 B（+143%）归零**。反事实世界里「下雨了」被 5 条腿先后触发、全部被因子门拒：

| 时刻 | 腿 | curVs | act30 | 拒因 |
|---|---|---|---|---|
| 15:02:21 | ladder P10 | 10.0% | 0.25 | **FP act_low**（低活跃度臂） |
| 15:02:26 | ladder P1 | 14.5% | 0.35 | FP act_low |
| 15:02:30 | ladder P1 | 16.9% | 0.40 | FP act_low |
| 15:03:12 | ladder P2 | 26.9% | 0.20 | FP act_low |
| 15:03:50 | **steady P19** | 61.5% | 0.44 | **FP late_reheat**（T267 老票临买复热臂：票龄 ≥300s ∧ act30 ≥0.3） |

之后 15:04~15:06 二波主升（峰 +143%）——curVs 冲过 70 出 steady 域，任何腿不再 fire。

**结论**：两道门前后夹击——二波确认前=**act_low 拦**（冷寂坑形状天然低活跃，正是 FP 活跃度臂的拒绝面）、二波确认后=**late_reheat 拦**（老票临买已热，正是 T267 臂的拒绝面）。冷寂坑类型通路的本质=「给低活跃冷寂坑一条 FP act_low 豁免通道」（类型 policy actFront:pass），删掉它这张票在任何时点都买不进去。冷寂坑臂不可由持续上涨臂或任何 ladder 臂替代（引擎级证明）。与「问·九天 +122% 冲高段无落袋腿」互为姊妹观察：冷寂坑管进不管出（断流腿兜底），二波确认后的追入通道不存在（且被 late_reheat 刻意拦住——T267 的立案初衷就是拦这个形状）。

**实验行留档**：`26de5d14`（无效对照）/ `838c8a9e`（有效反事实）——去留待用户裁定。

## T279 再点火回补腿（未激活）：买过并清仓的票安静 ≥60s 后再点火时回补一次 + 全史急跌窗因子 max10sDropPct + ★FA preFilter 区间并集事故（2026-12-01 用户裁定「这一臂先把代码落了，但是先不激活（ROI 不到 15% 且收益聚焦，我觉得风险略高，之后再优化一轮再说吧）」；因子 commit `17384555`〔提交信息写的 T276 应读作 T279〕/ 案号更正 `2c70662e`〔注释写成 T278，亦应读作 T279〕/ 腿+注册表+单测+web 短名 `d80976d4`，注册表 PT97 → PT98，主包定义加 P21 未激活腿——**未发版**，文档=本节所在提交）

**用户原话（时间序）**：①「基于 0afdf3db… 的数据，再做一下分析，金狗（暴涨币）在持续上涨臂上，有没有较为明显的特征」②「感觉不好辨别是不是该拿，你有什么好主意吗？」③「只能从这些票的共同形态去针对性修改策略」④「二次交易的话，我建议也是只使用检测 趋势上涨 策略」⑤「点位的价格肯定不能多高都上（我甚至认为只能是比较低的价格），点火强度（买入额度）至少不能是很小的数额」⑥ 看完 D 版 20 张信号页：「1. 一般第二次购入之前，如果票已经大火，则基本上这是尾声，如果前一次不够强，这一次才有机会起来；2. 这种在第二次购入前，出现了作弊式砸盘 0x640ab5508a2933880a17f7d226f449949e0e7777 0x7c1e61ce0caa3a74d0bd2a01c0d0690e79a57777 不要买；3. 0xe978e82e81985541f99bfa2b277446df06467777 0x7e99d2d9054d59a1661e33bfa11c0fe248ce7777 0x89e42b0bfe286b8f7f93c4c7e2bc65e6f8af7777 这种纯粹就是活跃度变低，不是冷寂后再次启动」⑦「진돗개 的页面开一下」→ 听完「单块跌幅挡不住它 10 秒 −37% 的急跌，要改成任意 10 秒内最大跌幅需新加因子」后「没问题，就这么干吧」⑧「跑完了吗」⑨「这一臂先把代码落了，但是先不激活（ROI 不到 15% 且收益聚焦，我觉得风险略高，之后再优化一轮再说吧）」

**来路（金狗×持续上涨臂研究，auto-memory golden-dog-features-steady-arm-study）**：买入时刻认不出金狗（213 个因子最强 AUC 0.60~0.64，嵌套留一窗下单因子 +0.44 B 比随机假世界差）；「拿着不改」全否（断流豁免 / 彩票卡 / 分批止盈 / 移动止损 / 距峰时间 / 半止损 / 弱庄时间腿豁免引擎 −0.2356 B）；卖飞的慢金狗共同形态=台阶式慢爬但对照组同形。可行方向=**清仓后再点火时回补一次**（事件研究 1430 个再点火事件 +4.8%）。

**机制（落地形状=未激活；现行买卖零行为变化）**：
- **注册表 PT98 新类型 `stall_reignition_reentry`「断流再点火回补」**：排阶梯首位；`active:false`；判据=`boughtByPointType IS NOT NULL AND quietSpanMs >= 60000 AND quietSurgeSec <= 30 AND anchor15sMaxBuyBnb >= 0.05 AND anchorTickIsBuy == 1`；policy=`{factorCheckArms:'skip', actFront:'pass', cheatCheck:'skip', buyPoint:'stuffingOnly'}`（再点火信号锚前窗天然低活跃=AF3 必拒、价格位置可能超 BP 统一位置门、因子门常规臂链在冷寂后首笔上必拦——T210 停滞再启动同款结构性冲突；门控全部写进腿条件、线值随包可调不必 bump 注册表；塞单门=机械防线兜底）。
- **主包定义末位买腿 P21**（`scripts/deploy-trading-strategy.cjs`）：`pointType: stall_reignition_reentry`（T242 绑定——类型未激活即不组装）、`buyPhase:'repeat'`（T100：首回合买→全卖完成后才可见）、`maxExecutions:1`、`cards:4`、`signalGate{maxTriggers:1, fpRetry:0, bpPassLevels:[good,neutral]}`；condition=类型判据 + 两道门 + 三条形态门：
  `boughtByPointType IS NOT NULL AND quietSpanMs >= 60000 AND quietSurgeSec <= 30 AND anchorTickIsBuy == 1 AND anchor15sMaxBuyBnb >= 0.09 AND currentVsLaunchPct <= 50 AND athVsFloorPct <= 120 AND max10sDropPct <= 30 AND tokenAgeSec >= 15 AND tokenAgeSec <= 1200`
- **未激活的机制**：类型 `active:false` → 分类跳过 + 专属腿不组装；缺省审计 `strategyResolved.pointTypes.disabledLegs=[18,21]`（主包 20 条买腿缺省组装 18 条）。启用=实验级 `--point-types` 显式列出（web 创建页「点位类型激活」同理）。
- **FA 新键 `max10sDropPct`**：任意 ≤10 秒窗（含端点）自窗内最高可靠价到窗末价的最大跌幅 %，全史锁存（写点每笔可靠价以本笔为窗末倒扫、遇出窗即停）；0=无下跌有证据零值。与 T269 `fallLegMaxDrop3sPct`（当前下跌腿内 3 秒）的区别=窗宽 10 秒 ∧ 不限腿 ∧ 全史；与 `maxBlockDropPct`（单块）的区别=跨块的几秒级急跌也算。
- **⚠类型按形态认领、与腿无关**：启用后「买过并清仓」的票上，任何买腿（不限 P21）满足再点火形状的信号都归本类型并走全豁 policy；四个对拍窗口里首回合腿从不在清仓后再买（回补回合数=回补信号数逐窗相等），实测零影响——这是启用本类型时的机制前提。

**研究全链（引擎对拍，182 对拍工作树 `richer-js-re-ab`〔e28407d2+注册表对拍补丁+FA 补丁〕；净额=成交口径相对同窗基线的增量，基底：集合窗 090d2d6d `0afdf3db` +10.7400 B / ROI 16.52%、w1102 `b7594e15` +2.9523 B / 7.00%、w1019 `6746f67b` +4.5818 B / 10.56%、w1003 `30a2327c` +10.0142 B / 14.43%；主包 v83·PT93）**：

| 版本 | 集合窗 Δ / ROI（回补回合） | w1102 Δ / ROI | w1019 Δ / ROI | w1003 Δ / ROI |
|---|---|---|---|---|
| 不设限回补（点火 ≥0.05B） | +0.6234 B / 12.24%（139） | +1.4171 / 7.41%（84） | +0.8445 / 9.32%（74） | +1.3189 / 12.03%（124） |
| A 价≤+80% ∧ 点火≥0.08B | +0.5736 / 12.74%（119） | +1.3075 / 7.50%（73） | +0.7539 / 9.49%（64） | +0.9698 / 12.07%（108） |
| B 价≤+80% ∧ 点火≥0.09B | +0.5474 / 12.80%（116） | +1.2974 / 7.56%（70） | — | — |
| **D 价≤+50% ∧ 点火≥0.09B** | +0.5774 / 13.57%（92） | +1.2180 / 7.64%（62） | +0.8569 / 10.15%（51） | +1.2676 / 13.12%（83） |
| C 价≤+80% ∧ 点火≥0.19B | +1.3795 / 15.82%（58） | +0.3604 / 6.73%（35） | −0.1189 / 8.86%（35） | +1.3320 / 14.22% |
| 价≤+50% ∧ 点火≥0.19B | +0.3959 / 15.13% | +0.4197 / 7.11% | −0.0521 / 9.21% | +0.3017 / 13.36% |
| **D + ①②′③（落地定义，②′=max10sDropPct）** | +0.3292 / 15.72%（27） | +1.1070 / 8.67%（23） | +0.6146 / 11.01%（19）〔落地定义复核臂 `a3254761`；首跑 `8e40fc8c` 引擎总 Δ +0.5545 含首回合并集事故 −0.0601〕 | +0.7289 / 13.95%（38） |

- 末行说明：集合窗（`7a394a48`）与 w1102（`aa92d943`）两臂是用「只有上界」票龄子句的包跑的，但这两窗首回合与 D 臂逐票相同（325/325、211/211——新生票评估时点未受影响），数可用；w1019 用落地定义复核臂；w1003 用落地定义干净臂（见验证段）。首跑 w1003 臂 `86be0ce0`（只有上界）= +0.7899 B / ROI 13.92%（≈41 回合；DB 长名票丢行）。
- **用户「二次交易只用趋势上涨策略」否证**（对拍包 `re-ab-steady-again` / `re-ab-steady-reign`）：四份合计 +0.154 B（集合窗 +0.0494 / w1003 −0.0674 / w1019 +0.0662 / w1102 +0.1058），ROI 四处全降；「趋势上涨条件 ∧ 再点火」−0.0624 B。
- **价格位置与点火强度（用户意见⑤）**：0.09 线=放进 0.1B 档（20 张抽样里点火额就两档：0.1B 档 ×8、0.2B 档 ×4），0.19 线=只留 0.2B 档以上——48h 三窗合计 D +3.3425 B vs 0.19 线 +0.67 B（等更大的波=进得更晚更高，两张大赢家超级团队 `0x47c15e6613d163d9002d1e062a40a99ad41d7777` +0.733、Books `0xad6eba0468d6a815e769004b3225d2f3275f7777` +0.386 的点火都在 0.09~0.19 之间）；C 的集合窗 +1.38 B 是 KUMAIYK `0x2d19ce3de82e808364f06a91aea1b96630427777` 单票 +1.1504（去掉后 57 回合 +0.229 B）。
- **三条意见各落一道门（离线=引擎）**：回补买信号 `metadata.trendFactors`=fire 时刻全量因子表（182 抽出 `resig-*.json.gz`）；三个量（历史最高位置 / 全史急跌 / 票龄）随时间只增不减——某一刻不满足则之后永不满足，**离线剔除 = 引擎结果**（集合窗臂 `2bcfc3e1` 与离线逐位相同：27 回合 +0.3292 B）。D 的 282 回合上：① `athVsFloorPct ≤120` 剔 89 回合 Σ +0.33 B（+120~200% 段 51 回合仅 +0.038 B=死区；≤80 线会切掉超级团队与 Books → 只剩 57%）；② `maxBlockDropPct ≤30`（单块版）剔 12 回合 +0.0587 B 全是小结果；②′ `max10sDropPct ≤30` 剔 53 回合 +0.2499 B（**其中 CMC `0x641078fec1cf98bfb5e22fc5288d96dcdd017777` +0.2422 一张——首回合持仓 20 秒内急跌 36%、离场 2.5 分钟后再点火 +121%；线放 40 留得下，30~40 段其余 32 回合 −0.034 B**）；③ `tokenAgeSec ≤1200` 剔 148 回合 +0.5304 B（>20 分钟每回合 +1.8% vs 20 分钟内 +11.6%，四窗方向一致；**③ 的翻译不是字面的**：静默时长 / 近 300 秒成交额分不出来——静默 60~90s 的回补反而最好，票龄才是「活跃度变低」最清晰的对应，用户点名三张票龄 34 / 102 / 70 分钟）。①∧②′∧③ 离线=110 回合 +2.9789 B（D 引擎口径 +3.9199 B 的 76%）/ 每回合 +13.5%（D +6.8%）/ 盈平亏 63·23·24；引擎落地定义=107 回合 +2.7797 B / 每回合 +13.0%（差在 w1003 的 DB 缺行口径）。
- **「平」回合**=回补买在唯一一根点火上、之后再无足额成交、55s 后断流止损按原价卖出（模拟记 0，约占四分之一；实盘只亏手续费与自身冲击）。
- **现行主包现状对拍（T275 之后；工作树 `richer-js-re-ab2`）**：集合 11002ace 542 票 @ v83——同代码基线 `ad0a6fc1` 208 票 +4.3959 B / ROI 10.57% → +回补腿 `17369401` **+0.5124 B / 18 回合（9 盈 6 平 3 亏，每回合 +14.2%）/ ROI 10.86%**，首回合 208 票逐票相同；@ v84 同（`9efe1f1e` → `dd6f5c02` +0.5124 B）。**四分之三是 Books 一张 +0.3859 B，去掉后 17 回合 +0.1265 B（每回合 +3.7%）**——T275 把首回合从 541 票砍到 207 票后回补来源随之变小（旧配置 w1102 的大赢家超级团队 / KVNX 不在现状首回合集合里）。w1102 旁证窗 （落地代码端到端，主包 v85，T275 类型激活集）基线 `046331e0` 127 票 +1.8864 B / ROI 7.43% → 实验级启用回补类型 `d09f70ed` **+0.1452 B / 11 回合（6 盈 4 平 1 亏，每回合 +6.6%）/ ROI 7.36%**，首回合 127 票逐票相同；最赚 PaperDog `0xc5432ededd3fae68f0859dfda98d5ceb62fa7777` +0.1034 B，去掉后 10 回合 +0.0418 B（每回合 +2.1%）。（⚠首读 `352b873b` +0.0333 B / 3 回合作废——那是「只有上界」的包，首回合 6 票被并集事故改变。）。
- **裁定（意见⑨）**：ROI 不到 15% 且收益聚焦 → 落码不激活，之后再优化一轮。

**事故留档**：
- **★① FA preFilter 区间并集改变首回合（本案最大事故，两轮才定位）**：x30 臂 w1019 的首回合有 2 张票与 D 臂不同（니우라이 `0xa12c03a563f0e9c6e6d8a7b0173d7ce357417777`：D 由 P1 在出生 17 秒买、x30 由 P3 在出生 7 秒买；`0x8d70fffe3890c57e8f10b804a6440ac413ef7777`：D 没买、x30 由 P3 买了），合计 −0.0601 B。首判「跑间抖动」——**错**：同代码复拍臂 `59739ff8` 与 x30 首跑逐笔相同；D 包现在重跑 `010842fb`（含 FA 补丁）与 D 首跑逐位相同（新因子键无辜、环境与数据无漂移）→ 差异由包决定。读码定位机制：各买腿 condition 的 age 子句经 `ConditionEvaluator.extractBuyRangeFromCondition` 取**并集**注入 FA preFilter，未持仓票 age 落在并集外→`BacktestEngine` tick 路径 `shouldSkipTickBuild` → `continue`（在买腿去抖 `_buyDebouncer.touch` 之前）——并集决定票出生多少秒后才进因子构建与腿评估；主包首回合并集下界=15 秒（P1/P2/P17；做市 P20 的 3 秒与参与坑 P18 在实验里未激活不组装），回补腿只有上界的 `tokenAgeSec <= 1200` 给出区间 [-∞,20) → 并集下界变 -∞（引擎日志 `preFilterSkipped` 45099 → 0），出生头 15 秒的 tick 新进去抖评估，最早臂 P3（`tradeCount >= 12 …` 窄窗口）被提前抓到。**首版「修法」下界 3 秒只按注册表缺省配置（做市在=下界 0.05 分钟）校准——错**：对拍实验一律关做市，下界实为 0.25 分钟，3 秒仍把并集从 15 秒拉到 3 秒（`preFilterSkipped` 45099 → 25624，臂 `46001fa2` 同样 2 张票首回合改变）。**落地写下界 15 秒**（=首回合买腿最小下界；对回补逻辑是空条件——回补最早也要首回合清仓后再安静 60 秒）：复核臂 `a3254761`（w1019，落地定义逐字）：`preFilterSkipped` 45099=基底、首回合 217 票逐票全同、回补 19 回合 +0.6146 B / ROI 10.56% → 11.01%——落地定义下首回合零扰动成立。单测 `_test_reentry_leg` D 段锁两种配置下的并集不变 + 两种事故现场反证。**⚠余留约束**：把 P1/P2/P17 也停用、只剩形状腿的配置里 15 秒下界仍会拉宽并集（60 秒 → 15 秒）；结构性修法（回补腿的 age 区间只对「买过并清仓」的票生效——preFilter 分「从未买过」/「买过」两组区间）待用户裁定。**通用教训：给任何买腿加/改 age 子句都不是纯提效改动，是首回合行为改动；对拍两臂的 `preFilterSkipped` 计数必须相同。**
- **② 案号三次撞号**：因子提交 `17384555` 写 T276 → 并行会话 `431b699b` 把 T276 用在「三窗重测 @ PT97」、T277 用在「买入后有效腿」→ 改注释为 T278（`2c70662e`）→ 并行会话 `b25f92f2` 把 T278 用在「下跌卖出臂按市值拆分」→ 本案=T279。教训：同日两个会话并行立项，案号要「先提交台账占号」再写进代码注释——本案第三次才做对（`d80976d4` 先在台账追加 T279 标题占号，同提交把注释改成 T279）。
- **③ 等待器空转**：zsh 不给 `$S`（ssh 选项串）分词，`ssh $S '…'` 把整串当成 -i 的一个参数→每次都失败→轮询空转到超时，后台任务通知迟到 80 分钟（run7/run10 两次）。
- **④ 驱动脚本两处**：run8 在 re-ab7 结束 22 秒后撞上并行会话的实验（REFUSE 即退）→ 改「等别人引擎结束再开」；run9 首版从建包输出首行取包名取到「数据库客户端已初始化」→ 克隆全败（零行产生），kill 重写。
- **⑤ 库高压**：x30 首跑 w1019 的 tick 缓存「锚定探针失败（schema cache）→ 绕过缓存直拉」，行数与缓存相同、复拍臂走缓存结果逐位相同；w1003 x30 臂长名票 `value too long` 丢行（DB 口径回合数偏低，引擎终态为准）；v84 集合窗基线臂 56 条写库被吞（引擎终态为准）。
- **⑥ 提取时点**：实验没跑完就抽取会得到残缺快照（w1102 旁证臂首读「25 张首回合不同」是假象，跑完重抽后才是真结果）。
- **⑦ 占号替换截断（提交前拦住）**：把台账里的 T279 占号段替换成正文时用了「截到占号标题、丢弃其后全部内容」的写法，把并行会话已追加在后的 T280 段一并删掉——提交前核对 `git diff` 的删除行发现，从 HEAD 原样接回。教训：替换占号只删占号那几行，提交前逐条看删除行。
- **⑧ 存量单测漂移（非本案）**：干净 main 上 `_test_signal_gate_engine` / `_test_traded_block_chg` / `_test_famous_departure_pit` / `_test_leg_gap_split_shape` / `_test_top2_holder_circ` / `_test_top_holder_supply` / `_test_narrative_trigger_condition` / `_test_live_prefilter_parity` / `_test_mcap_bnb_domain` / `_test_narrative_retry_config` / `_test_fa_issuer_account_state` / `_test_fa_early_trades_factors` / `_test_activity_window_factors` / `_test_signals_leg_lookup` 本来就挂；T277 新加的 `fallLegSecAfterEntry`/`fallLegDepthPctAfterEntry` 没登 `_test_fourmeme_fa_factors` 的键白名单（「键集新增恰=N」挂 1 项）。判「是不是我弄坏的」用临时 worktree 跑同一批。

**验证**：
- **单测**：`_test_reentry_leg` 23（A 注册表条目与激活表 / B 分类真值表〔判据边界 / boughtByPointType 缺席永不命中 / 首匹配优先 / 未激活跳过〕/ C 主包 P21 形状锁与 validatePack 与绑定断言 / ★D preFilter 并集〔两种配置下不变 + 只有上界→-∞ 反证 + 下界 3s 在关做市配置里 15s→3s 反证 + 引擎 tick 路径源码锁 + 余留约束〕/ E 未知因子防线 / F web 短名表）；`_test_max10s_drop_factor` 25（T279 因子：真值表 / 锁存·裁剪·尘 tick / 13560 tick 随机暴力对拍 / 探针+快照透传+源码口径 / 事故现场反证）；`_test_strategy_pack` 91（E1d / E7a~e 未激活不组装·显式启用才组装 / F1 / F2 / F2b 主包内容锁）；`_test_point_type_router` 122（E6 / G12 / H1 PT98）；`_test_point_types_picker` 41（A1 / A8~A11）；`_test_weak_zhuang_system` 27；`_test_sell_debounce_leg_config` 283；`_test_token_returns_point_type` 91；`_test_fourmeme_fa_factors` 42（键白名单补登）；`scan-unknown-factor-conditions.cjs` 干净；部署脚本 dry-run「买 20 腿 / 卖 16 腿 / P21→stall_reignition_reentry」校验通过。
- **端到端（落地代码上启用回补腿）**：落地代码 `d80976d4` 上（真注册表 PT98、类型缺省未激活；主包现行版 v85；对拍两臂只差 `--point-types` 带不带 `stall_reignition_reentry`；工作树 `richer-js-re-ab2`）——**不启用=零行为变化、启用=回补腿组装并按定义触发**：w1102 旁证窗 `046331e0` → `d09f70ed` +0.1452 B / 11 回合 / ROI 7.43% → 7.36%、首回合 127 票逐票相同；542 票集合 `9d0ee9ce` → `54f3bd83` +0.5124 B / 18 回合 / ROI 10.49% → 10.79%、首回合 208 票逐票相同；两对的 `preFilterSkipped` 两臂相同（34993 / 5436）。旧基底落地定义四窗合计 **107 回合 +2.7797 B（每回合 +13.0%）**；w1003 干净臂 `7f90d922` +0.7289 B / 38 回合 / ROI 14.43% → 13.95%（`preFilterSkipped` 133464=基底；DB 长名票丢行，回合数按引擎成交笔数 816−740=76 核对）。
- **未跑**：`scripts/tmp-create-page-point-types-smoke.cjs`（真实 DOM 冒烟须本地 3010 重启到新代码——并行会话共用，未重启）。

- **并行会话协同留痕**：本案腿提交 `d80976d4` 之后，并行会话在其上提交 T280（`f049b1d8`，activity_low 改名 `unfired_low_activity`，注册表 PT98 → PT99）与 T280b（`ee7067f1`，PT99 → PT100）——CLAUDE.md 的 T279 条目（机制条 / 单测清单 / 红线 14 / 新增买腿因子第 6~7 步）当时在工作树里未提交，被 T280 的文档提交一并带进库；`_test_reentry_leg` / `_test_point_type_router` 的版本断言由并行会话同步改成 PT100（本文档提交时复核 23 / 123 全过）。落地端到端对拍（run16）跑在 `d80976d4`（PT98）上；现行注册表已是 PT100，启用清单里的低活跃度类型须写新名 `unfired_low_activity`。

**余留**：① 主包未发版——P21 在部署脚本里，随下次任何人从 main 发版进库（类型未激活=不组装，零行为变化）；发版前 182 主树须先快进到含 PT98 注册表的提交（否则旧代码不认识腿绑定的类型，用主包的实验启动即被拒）；182 主树上跑着常驻叙事 worker（`node src/narrative/engine/start.mjs`，27 天）——切代码前须用户点头；② （已办）代码注释里的案号随 `d80976d4` 更正为 T279；③ 下一轮优化入口：改线只改腿 condition（不必 bump 注册表）——② 线 30/40（CMC 取舍）、在新现状上重测、回补来源随首回合类型集变化；④ preFilter 结构性修法待裁（见事故①）；⑤ 未验证项：时间独立的新窗口、实盘滑点（断流票卖出对手盘薄）；⑥ 工件留库未删（用户裁定）：实验行（不设限 `87354068`/`4a04d4a3`/`0f09fff1`/`1dd7f7fb`；A `81232cdf`/`ee527cec`/`909c87cb`/`1d8fcc58`；B `71099683`/`55187870`；D `79e7e11d`/`dd45944f`/`88346292`/`af07de43`；C `16f125c6`/`a604fe52`/`df453b52`/`60dbfaf6`；0.19 线 `019d6eae`/`29ac09ef`/`8a455f2e`/`c4fad71e`；三条规则 `2bcfc3e1`/`7a394a48`/`aa92d943`/`8e40fc8c`/`86be0ce0`；复拍与根因 `59739ff8`/`46001fa2`/`010842fb`/`a3254761`/`7f90d922`；现状对拍 `ad0a6fc1`/`17369401`/`9efe1f1e`/`dd6f5c02`/`61638a47`/`352b873b`〔作废数〕/`046331e0`/`d09f70ed`/`9d0ee9ce`/`54f3bd83`；更早的弱庄时间腿豁免对拍 `f387c134`/`47b1df36` 等；启动失败零数据 `2941ca15`/`5756c380`）、对拍包（`re-ab-stall-reign` / `re-ab-steady-again` / `re-ab-steady-reign` / `re-ab-sr-p80-i008` / `-p80-i009` / `-p50-i009` / `-p80-i019` / `-p50-i019` / `re-ab-sr-p50-i009-a120-d30-t1200` / `-a120-x30-t1200`〔v2〕/ `-a120-x30-t3-1200-b83` / `-a120-x30-t15-1200-b83` / `-a120-x30-t15-1200`〔v85 基底〕）、182 两个对拍工作树（`/home/ubuntu/richer-js-re-ab`、`/home/ubuntu/richer-js-re-ab2`）。

## T280 activity_low 名实相符改造：分类判据加「尚未过火」ATH<80% + 改名 unfired_low_activity + 类型内关闭 FP act_low 臂（2026-12-01 用户裁定「那也就是说，除了未火过的 activity_low point type，其它的都会被拦截？那何苦不把 ATH<80% 作为 point Type 的触发条件呢，把 point type 由 低活跃度 改为 尚未过火的低活跃度票，然后把低活跃度的因子门在这个臂里头关闭。否则也太别扭了」+「activity_low 名字也改一下哈」；commit 本节所在提交，注册表 PT98 → PT99）

**治理动机（名实相符）**：改造前 activity_low 分类（act30<0.49 或 traders<2 ∧ 非 burst）下 FP act_low 臂仍激活，能否成交取决于 **T205 阶段前提（ATH<80% 让位）这条隐藏条件**——同分类的票「未火过成交 / 火过被拒」。实证：T276 三窗低活跃度桶 68 票成交里 59 张未火过（中位 ATH=27%，Σ+2.34 B）、9 张火过靠其它豁免零星通过（Σ+0.14 B）；反事实「下雨了」（ATH=99% 火过）五次 fire 分类同为 activity_low、全部被 act_low 拒（`838c8a9e`）。分类标签与门行为脱节=「太别扭」。

**改造三件**：
1. **分类判据加 `athVsLaunchPct < 80`**——与 T205 isColdStage 同线（`ACT_STAGE_HOT_MIN_ATH_VS_PCT=80`，act-stage.js 单一真相源 require 进注册表）；ATH null=无证据不冒充未过火 → 落 normal 丢弃（不写 IS NULL 臂，与 T272 两键同纪律）；恰线 80 → normal（严格小于）。
2. **改名**：id `activity_low` → **`unfired_low_activity`**；label「低活跃度低价票：成交稀疏、未达中活跃度线（也非 burst 涌入）」→「**尚未过火的低活跃度票：成交稀疏、发行以来从未大涨（也非 burst 涌入）**」。⚠旧实验 config 激活表里的 `'activity_low'` 键自 PT99 起为未知键=启动防线 fail-fast 拒启（存量 completed 实验不重启不受影响；克隆复现须用新 id）。
3. **policy 加 `factorCheckArmExempt: ['act_low']`**（独舞臂豁免同款机制）——类型内关闭 act_low 臂：分类已声明「尚未过火」，act_low 拦截对该形状重复且矛盾。对未火过票行为零变化（T205 本就让位）=纯语义收口；其余 FP 臂（pvp/对倒族/famous 等）与 AF/cheat/BP 照走。

**影响面**：火过又冷的票（ATH≥80 ∧ act30<0.49）不再归本类型 → 落 normal 丢弃——它们原本也买不进（act_low 拦），**成交面零变化、信号统计从拒行变丢弃行**；火过又冷的坑由冷寂坑臂接（判据 athVsLaunchPct 40~100 覆盖）。前端 POINT_TYPE_SHORT 键同步（`unfired_low_activity: '未火低活'`）。

**单测**：`_test_point_type_router` 123/123（A2 出带夹具改期望 normal / H1 版本 PT99 / H5 夹具补 ATH + **H5b 新断言**〔未过火线单一真相源 / 火过 99→normal / 恰线 80→normal / null→normal / 79.9→low / policy 豁免断言〕/ H7·H14·I3·I5·I6·I9·I11·I12 夹具补 ATH 维度 / I2 policy 断言重写 / I9 加 ATH 缺席→normal 第三线纪律 / I13 八键）；`_test_reentry_leg` 23/23（id 改名+PT99+B5 夹具补 ATH）；`_test_weak_zhuang_system` 27/27（PT99）；strategy_pack 91 / point_types_picker 41 / sell_point_type_router 102 / clone_experiment 93 / factor_gate_categories 120 全绿。行为五例验证：未火过 27→low、火过 99→normal、null→normal、恰线 80→normal、79.9→low。

**余留**：① 182 主树仍在 e28407d2（PT94）——T272~T280 全部注册表变更待快进（⚠已过时：主树 12-01 23:28 起在 `b487d61a`，见 T281~T286 余留①）；② 新建实验 `--point-types` 清单须写 `unfired_low_activity`（旧清单里的 activity_low 会拒启）；③ 三窗重测（PT99 口径：低活跃度桶 68→59 票、9 张火过票落丢弃）待用户指示是否重跑。

**T280b 真引擎验证（同日，实验 `8ad2a963` @ 182 工作树 `ee7067f1`）**：单票回测「下雨了」@ v83 冻结包+T276 激活表（cold_pit=true）+PT100 新 policy——**成交 +0.2754 B（+137.7%，下跌止损A 离场，与 T276 实况 +142.5% 的 5pt 差=回放噪声底量级）**。门层实证：P16 fire → 分类 famous_holder_cold_pit → **FP status=assessed（61 门全算）**、命中臂 ×4（act_low / holder_trend_loss / late_reheat / act_front_low）**全部被豁免或直通、拦截臂=[]**；同帧一条 ladder fire 分类 normal → blocked 丢弃（T274 语义正常）。⚠首跑卡死实证了 T280 改名防线：工具克隆源激活表带旧键 `activity_low` → PT99+ 注册表未知键 → 启动防线拒启、实验停 initializing——修正激活表（activity_low→unfired_low_activity）后正常（该实验行即带修正后 config）。验证实验行 `8ad2a963` 留档待裁定。

**T280b 14 票集合重跑（同日，集合 `t280-coldpit14`=`ac74d98c`、实验 `4c1b7893`+复拍 `b5c5c4a1` 逐位相同=噪声底 0）**：冷寂坑 14 票 @ PT100 全门+豁免 = **8 成交 / 6 被挡 / ΣΔ −0.0985 B（对 T276 实况 +0.3102 → +0.2117）**。被挡 6 张在 T276 实况全是 ±0~+3.7% 平盘/微利票（Σ+0.037）——无大赢家误伤，**下雨了 +138% 保留**。挡住机制两层：① 5 张第一 fire 分类 normal 丢弃（T280 unfired 加 ATH 线——「火过又冷」票不再被 unfired 接住）；② 4 张冷寂坑 fire 被新激活的 famous 族防御臂拦（fam_harvested_dump / fam_early_flip_exit / fam_early_flip_passive / act_tail_flat——cheatOnly 时代被一刀切放行）。代价：5 张原「断流 ±0 退出」变「小亏 −2%~−10% 退出」（Σ−0.05，买点/卖出路径漂移）+大表哥 +3.7% 被挡。⚠克隆实证改名防线第二例：clone 工具对源实验激活表旧键 activity_low fail-fast 拒绝（`--point-types` 显式新清单解决）。实验行 4c1b7893/b5c5c4a1 留档待裁定。

**T280c 14 票集合重跑（同日，实验 `53ece021` @ PT101+v86，对照 T276 实况）**：**5 成交 / 9 出局 / +0.2738 B（ΣΔ −0.0364）**。逐票：下雨了 +138% 保留（−0.0097 噪声）；제로 +12%（较实况 +2% 漂移正向 +0.0196——P16 腿线不满足〔fire 前静默 158s〕后由 ladder+unfired 通路接住）；币安好物 −8%/嘟嘟 −4%/whale −0% 照旧。出局 9 张=**8 张假冷寂全部消失**（大表哥/家/SXSI/お兄ちゃん/SI/羊行千里分类 normal 丢弃、Cedric 腿线不满足无 fire〔静默 79s〕、WWM 被 crash_numeric 拦〔122s〕）+四赤哈阵（真冷寂 370s 但被 fam_early_flip_exit 拦——T280b 防御臂面）。对照预测：fire 前静默数据 8 张 <300s 全部出局 ✓ 逐票吻合。净损 −0.0364 主因=大表哥 +3.7% 被挡（假冷寂侧唯一正收益）。实验行 53ece021 留档待裁定。

**T280d 14 票集合重跑（同日，实验 `0db719a2` @ PT102+v87）**：**2 成交（下雨了 +0.2754 / 嘟嘟 −0.0083）/ 12 出局 / +0.2671 B（ROI 66.78%）**——与数据预测逐票吻合：双条件（famousCirc ≥5 ∧ 剔臭名参与 ≥2）满足的下雨了（6.06%/2 钱包）与嘟嘟（14.86%/2 钱包）保留；제로（粉尘 5.9e-15/1 钱包）被腿线挡后其它腿 fire 被 late_reheat 拦；币安好物（17.39% 但 1 钱包）/whale（12.90% 但 0 钱包剔臭名）腿不 fire、其它 fire 被 tail_no_buyer/crash_numeric/holder_trend_loss/tail_dip_knife 等拦；其余 8 张假冷寂照旧分类 normal 丢弃。**同日四轮治理链**：T276 实况 14 成交 +0.3102（cheatOnly+旧判据）→ T280b（FP 全门+豁免）8 成交 +0.2117 → T280c（买前断流线）5 成交 +0.2738 → T280d（famous 收紧）2 成交 **+0.2671**——净额几乎无损地收掉了 12 张低价值票，保留唯一大赢家。实验行 0db719a2 留档待裁定。

## T280f 三窗重测 @ PT103+主包 v87（T277~T280e 全量生效；2026-12-01 用户指令「这个改进落了以后，重新回测 3 窗吧，已经攒了一些修改了」；实验 w1003 `b5d6e9fb` / w1019 `c1a91e85` / w1102 `b635833d`，commit 本节所在提交）

**生效清单**：主包 v87（T277 买入后有效腿+T278 地板慢窗臂）+ PT103（T280 unfired_low_activity 尚未过火线+act_low 豁免 / T280b 冷寂坑 FP 全门+精准豁免 / T280c 冷寂坑买前断流线 maxTickGapSec≥300 / T280d 冷寂坑 famous ≥5%+剔臭名参与 ≥2 / T280e steady「买前涌入钱包过多」FP59 crowd_buy_in）。

**总览对照（对照=T276 实况 PT97+v83）**：

| | T276 实况 | **T280e 重测** | Δ |
|---|---|---|---|
| 成交票 | 437 | **402** | −35 |
| 净额 | +13.0024 | **+13.1042** | **+0.10** |
| **ROI** | **14.88%** | **16.30%** | **+1.42pt** |
| 胜率 | 52.2% | 54.7% | +2.5pt |

**分类型**：
- **持续上涨**：280 → 260 票（FP59 拦蜂拥票+路径漂移）、**+7.33 → +7.60（净额反升）、ROI 13.1% → 14.6%**——FP59「买前涌入钱包过多」验证成立：拦掉的 16 张蜂拥票是纯亏损面（w1019 落库 crowd_buy_in 拦截行实证）
- **未火低活**（改名+ATH 线后）：68 → 69 票、+2.48 → +2.45（≈持平）
- **弱庄**：65 → 61、+2.26 → +1.98（路径漂移）
- **冷寂坑**：14 → **2 张**（+0.31 → +0.28）——四连收紧后只剩下雨了 +0.2754 与 1 张，与 14 票集合验证一致
- **信念坑**：9 → 9、+0.20 → +0.39（漂移正向）；独舞不变
- 三窗完整性：ERROR=0 / 落库失败=0 三窗全零

**结论**：**票数 −35、ROI +1.42pt、胜率 +2.5pt、净额持平略正**——T277~T280e 六项改造的净效应=磨损收掉、利润保住、ROI 抬升。⚠w1003 首跑踩防双进程锁（第一轮 setsid 嵌套引号翻车残留进程 PID 598313 实际跑完、实验 completed、5854 行信号——第二轮秒退为防线正确行为；数据从 DB 取，无损失）。实验行三窗留档待裁定。

**T280g 验证（同日，v88 部署后三窗+单票）**：**0x8ea194 本尊**——捆绑拉盘腿 @ 12:42:13（第二簇出现瞬间）触发全清 **+60.0%**（原 −2.6% 离场，改善 62.6pt）；**三窗触发 4 票全部正收益**（w1003 2 票 +0.158/+0.425、w1102 2 票 +0.213/+0.459——含 732bd519 大赢家被卖在更高位 +0.459、w1019 0 票）。**三窗总账（v88 vs v87）**：w1019 +3.98（+0.27）/ w1102 +1.97（+0.24）/ w1003 +7.60（21.58%）——**合计 +13.54 B，bundlePumpExit 纯增 +0.44 B**。单票 clone 工具验证（--token 不自动跑）未走通、以三窗数据替代验证。实验行 43227afc/ced31084/a47a80a9 留档待裁定。

**自主迭代·立法候选核线（同日）**：unfired 立法候选大样本核线完成——①票史活跃度上界（H3）**不成立**：69 票全域分布 tradeCount [15,25) 桶最好（34.5%），高笔数桶 [35,∞) 20 票低收益但非亏损（+0.8%/+3.4%），7 张 H3 差票是组合形状非笔数单维，立法会误伤 [50,∞) 11 张正票；②票龄下界 ≥120s **边际确认**（1~2min 桶 4.1%/大亏 29% 全桶最差、单调改善）但幅度有限；③act30 收紧 <0.35 切桶收益薄。**三个候选均不够格本轮立法**——留档 logs/t280d-unfired-study-20261201/ 待大样本。

⚠ **本段结论作废（T286 更正，见下方 T281~T286 条）**：`44adcfab` 跑在 PT105 代码上，其中 unfired 信号的因子门评估每次都抛异常被 fail-open 放行（日志「因子门异常（fail-open 放行）」105 条）——「crowd 臂零拦截」不是涌入值小，而是门根本没算；「PT104 69 票 +2.28」一行也是同一批无效跑批（见 T281 真验证 33ecee44 = 53 票 +2.13）。原始记录保留如下。

**T282 验证（同日，实验 `44adcfab` @ PT105 69 票集合全史）**：**63 成交 / +2.27 B / ROI 18.04% / 胜率 61.9%**。三方对照（同集合）：T280e 实况（PT103）69 票 +2.45 / PT104（tc 线）69 票 +2.28 / **T282（PT105）63 票 +2.27**——三方全部在跑间噪声带内（±0.17）。**crowd 臂（线 12）在 unfired 桶零拦截**（69 票 crowd 值全部 <12——涌入形状主要在 steady 桶，激活无害但无效果）；6 张不成交全部是跑间漂移（act_front_low/分类漂移），净效应≈0（拦对省 −0.063 = 非差票丢 −0.063）。**unfired 桶买入侧过滤最终定论**：四假设验证/嵌套留一窗/票龄/act30/tradeCount/crowd 六个维度全部不成立或幅度薄——**该桶没有有效的买入侧过滤面**；差票的改进空间在卖出侧（T280g 已覆盖捆绑拉盘子形状）。「fire 帧 tc 天然 ≤35」教训入档：生命周期统计量不能做买入时刻过滤器。

## T281~T286 unfired 桶治理：tradeCount 刀 + 「买点正在下跌腿」臂（FP60）+ 因子门「差集 × 激活」同类型崩溃修复（2026-12-01 用户多轮裁定；commit `dfd2964c`〔T281〕/ `3a001575`〔T282，撤回作废〕/ `a0a8ec01`〔T283，steady 侧撤回〕/ `e92ce1fd`〔T284〕/ `60ac72fb`〔T285〕/ `35e2e4db`〔T286〕；注册表 PT103 → PT104 → PT105 → PT106 → PT107 → PT108；FP59 → FP60 → FP61；主包 v89 → v90）

**数据底座**：集合 `t281-unfired69`（`97eba0ae`，69 票 / case_ticks 17,125）= T280e 三窗里「尚未过火的低活跃度票」类型的**全部成交票**（用户裁定「不是 20 张差票，是命中这个策略的所有的票」→「成交 69 就可以」「不需要被拦的」）。集合回测一律**删除窗配置**（按票全史回放——首跑 `cbaa774c` 继承了 w1102 的窗口配置只覆盖 15 张，用户指出「测试 69 张票为啥只取 11 月窗，这从来也不是我的要求」）。

**T281 tradeCount ≤ 35（用户「第一刀，先砍 tradeCount 大于 35 的，交易数太多，不符合冷寂发育未火票」）**：判据加 `AND tradeCount <= 35`（恰线保留；null=无证据不冒充低调 → 落 normal 丢弃）。静态依据=69 票 tradeCount 分桶 [15,25) ROI 34.5% 甜蜜点、[35,∞) 递减（0.8% / 3.4%）。**真引擎验证（33ecee44，必须 checkout 到本提交的代码）**：

| | 无刀（T280e 三窗实况，PT103） | **有刀（PT104）** | Δ |
|---|---|---|---|
| 成交 | 69 | **53** | −16 |
| 净额 | +2.4471 B | +2.1312 B | −0.32 B |
| **ROI** | 17.73% | **20.11%** | **+2.38pt** |
| 胜率 | 58% | 58.5% | +0.5pt |

拦掉的 16 张=fire 帧 tradeCount>35 的**平庸正票**（Σ +0.316 B、票均 ROI 9.9% < 桶均 17.73%）；净额代价 −0.32 B、ROI +2.38pt。

**T282 错误撤回（作废）**：T281 提交后 182 工作树**没有 checkout 到该提交**就跑了集合回测（两轮实际跑在 PT103 代码），据此得出「刀零拦截、fire 帧 tradeCount 天然 ≤35」的假结论并撤回判据——**是用户打开信号页、看到判据里没有 tradeCount 才抓出来的**。T282 加的 unfired 激活 `crowd_buy_in` 保留。T284 恢复判据（用户「怎么又回退了」）。

**T283 错位落地（steady 侧已在 T285 全部撤回）**：用户批准「①FP 门臂 rise_leg_absent ②P17 腿 OR 臂线 15→30」两条建议。我把臂激活在 steady/弱庄、腿线改进 steady——但证据样本（PT104 幸存 51 票里 `riseLegSec==0 ∧ fallLegSec>0` 的 10 票：胜率 20% / 大亏 50% / 三窗全负 / 0 大赢家 / Σ −0.186）**100% 是 unfired 分类**，steady 激活一张也拦不到。用户裁定「臂肯定要在 unfired 激活，不在 steady 激活」「这个迭代跟 steady 没关系，只是借助它的理念」「steady 的 P17 腿需要撤掉」「不要影响到它」。

**T285 落定**：① `rise_leg_absent`（判据 `riseLegSec == 0 ∧ fallLegSec > 0`）唯一激活方 = `unfired_low_activity`；steady/弱庄 不激活。② 撤回 T283 对 steady 的全部改动：P17 腿与 steady/弱庄 类型判据 OR 臂 `riseLegSec` 线 30 → 15（T247「判据=腿全文」两处同改）。**硬断言（对 T283 之前的提交 `0e79b34c`）**：部署脚本逐字节相同 / steady·弱庄 类型条目相同 / 主包定义相同 / 注册表只有 unfired 一条变了。主包 v89 → v90（库差异断言「仅线值还原后 ≡ 本地」；v90 定义 = v88）。

**T286 事故与修复（T285 验证 rise_leg_absent 零拦截时查出）**：
- **现象**：信号行 `factorCheck.reason = "exempt.includes is not a function"`、`pass=undefined`；引擎日志 **WARN「因子门异常（fail-open 放行）」**：T282（PT105）**105** 条 / T283（PT106）**105** 条 / T285（PT108）**72** 条；**T283 三窗 `t283-w1003/w1019/w1102`（`6b4dfdfe` / `e7534224` / `35990d6a`）同款 1048 / 891 / 681 条（12-01 23:45 收尾核对时补查——当天只查了集合跑批的完整性、漏了这三个三窗；`6b4dfdfe` 另有 28 条 ERROR=长名票落库缺陷）**；PT103（T280f/T280g 三窗）与 PT104（33ecee44）为 **0** 条。
- **根因 ①（崩溃）**：unfired 自 T282 起 policy 同带 `factorCheckArmExempt` + `factorCheckArmActivate`（此前无类型同时带两者）。`gateActivated` 的 allow 分支对 `gatePolicy.exempt`（`new Set`）调 `.includes` → TypeError → `evaluateFactorPreBuy` 整段抛异常 → service `catch` 返回 `status:'error'` → 决策核 fail-open 放行。**这三次跑批里 unfired 信号的全部 FP 臂都没工作**。
- **根因 ②（语义缺口）**：引擎对任何 fp 模式都传 `armAllow`，而 `filterArmsByClass` 的 allow 分支=「只留 allow 内臂码」（设计契约：`factorCheckArmActivate` 只在 `skip` 下消费）——全臂链类型带激活清单，即便不崩，常规臂链也会被整条替换。
- **修复**：`gateActivated` 把 exempt 归一化为数组；`filterArmsByClass` / `evaluateFactorPreBuy` 新增**叠加式** `armAdd`（常规臂链照常 + policy 显式激活的显式激活臂命中码并入有效拦截集，差集仍可撤；与替换式 `armAllow` 互斥）；引擎统一门层按 fp 模式分派——`skip` → `armAllow`（替换式，steady/弱庄 不变）、其余 → `armAdd`。替换式 / 全臂链+差集 / 纯全臂链三种既有形状 bit 不变；Jev 代四挂点原门链未动。顺带清掉 T280e 误写的 `GATE_ARM_CODES` 错键 `crowd`（键集 49≠门行 48）。
- **测试**：新增 `_test_fp_arm_add_mix` 27 断言（事故现场反证〔突变检验：去掉归一化行 19 条失败〕/ 叠加式 12 例 / 三种既有形状零变化 / 全类型 policy 防线 / 引擎分派源码锁 / 无混合门）。同时清掉当天 T280e/T283 升版本与加门时**没跑测试**欠下的债：FP 版本钉 FP58→FP61 七件、门数 46→48、激活清单 +crowd_buy_in/+rise_leg_absent、`signals_leg_lookup` 主包内容锁（17 卖腿 / T271 断流条件 / T277·T278 下跌止损A 条件）。因子门相关 33 个测试文件全部 exit=0。
- **作废的旧结论**：上方「T282 验证」整段；T283 的「ec8655b0 与 PT105 逐位相同=载体错位」（真因=两次的因子门都崩了）；**T283 三窗结果（`6b4dfdfe` / `e7534224` / `35990d6a`）同理不可当基线——现行三窗基线仍是 T280g 的 `43227afc` / `ced31084` / `a47a80a9`（v88，未含 tc 刀与下跌腿臂）**；「unfired 桶买入侧过滤六维度全否」里基于引擎的部分。静态分析（嵌套留一窗等）不受影响。

**最终验证（a5925825 @ PT108 + FP61 + 主包 v90；三道闸门=checkout 硬断言+工作树内打印/直证版本、182 工作树实跑回归单测 4 件、主包差异断言；完整性三条全 0 含「因子门异常」）**：

| | PT104（tc 刀，无下跌腿臂） | **PT108+FP61（tc 刀 + 下跌腿臂）** | Δ |
|---|---|---|---|
| 成交 | 53 | **43** | −10 |
| 净额 | +2.1312 B | +2.3172 B | **+0.1860 B** |
| **ROI** | 20.11% | **26.94%** | **+6.83pt** |
| 胜率 | 58.5%（31/53） | **67.4%（29/43）** | +8.9pt |

**逐票归因**：两边都成交的 43 票盈亏**零变化**；少掉的 10 张=静态预测的那 10 张（OLD 实况 Σ −0.186：8 亏 2 盈），Δ 与静态估计逐位吻合。引擎日志「因子门拒买 | <票> rise_leg_absent」**15 次 / 13 张票**——10 张预测票全部在内（人生好物、FOMOB 各被拒 2 次），另 3 张（呱呱和辣条、-32°、🫰）两次跑批都没成交过、不影响结果。**读信号行时的注意点**：被下跌腿臂首拒的信号会进 FP 拒后重评（T203d「以当刻为准」），重评按**重评 tick 的因子重新分类**并用该类型 policy——那 10 张里有 6 张在重评时已不再分类为 unfired（policy=`{}`：act_low 不再豁免、下跌腿臂不激活），被常规臂再拒，所以**信号行上最终记的拒因是重评帧的常规臂**（crash_numeric / act_low / 分类丢弃），首拒原因只在引擎日志里。

**unfired 桶当日全程（同一 69 票集合）**：69 票 +2.4471 B / 17.73% → tc 刀 53 票 +2.1312 B / 20.11% → +下跌腿臂 **43 票 +2.3172 B / 26.94%**（对日初：−26 票、−0.13 B、ROI +9.21pt）。

**⚠证据性质**：下跌腿臂的判据与线值来自**这同一个 69 票样本**的因子分析，上表是**样本内**验证；样本外效力须用新时间窗验证（用户知情）。

**余留**：① **182 主树（12-01 23:28 更正并处理）**：此前各案余留写的「主树仍在 `e28407d2` 待快进」不准确——主树由 daily cron（`30 6,22 * * *` → `scripts/daily-model-update/cron-run-daily.sh` → `run-daily.js` 起首 `git pull --rebase origin main`）**每天两次自动跟随 `origin/main`**：12-01 06:30 → `e28407d2`、22:30 → `0e79b34c`（PT105/FP59=T282 收口版——tc 刀已撤，且正是 unfired 因子门崩溃 fail-open 的那版；T272~T286 里只有 T272~T282 在上面）。**23:28 已手动快进到 `b487d61a`**（PT108/FP61/门键 48；闸门=已跟踪文件干净 ∧ 无引擎进程 ∧ `--ff-only` ∧ HEAD 硬断言 ∧ 主树内打印版本断言；主树内回归单测 12 件全绿；叙事 worker 未动）。22:30~23:28 窗口内主树 `logs/` 无实验日志写入=没有实验吃到坏版本。**今后「主树待快进」只是到下一个 cron 触发点的滞后（≤12h），不是待裁定项**——要立刻生效就带闸门 `git pull --ff-only origin main`；② 当日验证实验行约 25 个与三个小集合（`t277-conviction9` / `t280-coldpit14` / `t281-unfired69`）去留待裁；③ unfired policy 里的 `crowd_buy_in` 至今无正反证据（T282~T285 的三次跑批因子门都是崩的；T286 修复后这一跑里也无票命中）——留观察；④ steady 桶自身数据也显示同形状（`riseLegSec==0 ∧ fallLegSec>0` 5 票 0 胜 Σ −0.141；`[15,30)` 31 票 19% 胜 Σ −0.406）——用户已裁定本迭代不动 steady，仅留档；⑤ T280f / T280g 三窗结果基于 PT103（因子门异常 0 条）仍有效，但未含 tc 刀与下跌腿臂，三窗全量重测待用户指示。

**卖出侧诊断（2026-12-02，用户问「基于 a5925825 的数据，还有没有优化空间了呢」；只读分析零改动；工具 `scripts/tmp-type-study-analyze4/5/6.cjs`，快照 `data/type-study/type-{unfired_low_activity,steady_trend_climb}-a5925825.json.gz`）**

*口径*：a5925825 成交 43 张 = unfired 分类成交 41 + 经 FP 拒后重评改道为 steady 成交 2（嘉豪协会 `0xf07646ae…7777` −8.9% / MOYNOK `0xc66b1c0b…7777` −17.5%——首拒后重评换了类型，下跌腿臂对 steady 不激活故放行，两张都亏；n=2 留档）。纵向价格一律 tick 链相对 fire 价，成交价只用 `trades.unit_price` 之比（flap 非 BNB 盘 unit_price=USD 口径、tick.price_bnb=BNB 口径，直接相除会得出 −99% 的假回吐——量纲坑再犯一次，见 memory flap-usd-bnb-denomination）。

*结构*：+2.3172 B / ROI 26.94% / 胜率 29/43。≥+30% 的 8 张 +2.1491 B（占净利润 92.7%），其中 ≥+100% 的 6 张 +1.8828 B；14 张不赚的合计 −0.1972 B（最差 −17.5%）。利润集中在 w1003（28 张 +2.1558 B），w1019 8 张 +0.1807 B，w1102 7 张 −0.0193 B。买腿 P1 29 张 +2.3013 B（ROI 39.7%），P2~P4 12 张 +0.0686 B（2.9%）。

*买入侧*：嵌套留一窗单因子最佳=测试窗拦掉 +1.6882 B 的赢家（经验 p=0.934）、两因子 +0.1727 B（p=0.557）；全样本最高 AUC 0.75，阳性对照（成交 vs 被拦 10 张）最高 0.94。亏损票买入时刻认不出；即使完美拦掉全部 14 张不赚的也只多 +0.20 B。**结论=买入侧没有可检出的过滤空间**。被拦的 10 张（下跌腿臂首拒）事后 0/10 曾涨 ≥+50%、30% 在 5 分钟内跌 ≤−20%，臂拦对了（样本内）。

*卖出侧*（事后口径：赢家「持有期峰值 − 实际收益率」合计 +1.3485 B，其中 ≥+100% 的 6 张 +0.8398 B；全部为静态叠加，未跑引擎）：

| 杠杆（静态叠加） | 本桶 Δ | 读法 |
|---|---|---|
| 高浮盈回撤保护：峰值≥30% 后回撤≥15% 全清 | **−0.70 B**（触发 8：4 好 / 4 差）；≥50%·≥20% −0.30 B；仅 ≥100%·≥15% +0.04 B | 多倍股中途回调深：MAJOR 会在 +48% 被洗出（实际 +218%）、铁匠 +16%（实际 +120%）、牢猫 +69%（实际 +155%） |
| 断流不卖、再等一波（先碰 +20% 止盈 / −20% 止损） | 全部 28 张 +0.04 B（10 好 / 7 差 / 11 没碰到）；**仅断流时浮盈≥10% 的 7 张 +0.28 B（7/0/0）** | 后者是样本内巧合——同口径在 v83 时代快照上不成立：中活跃度 18 张 3 好 / 13 差（−0.40 B）、高活跃度 5 张 2/2/1、burst 14 张 6/5/3 |
| 减卡腿（尖刺落袋 6 笔 / 收益100%止盈 5 笔） | 净 −0.2143 B（5 帮忙 / 6 拖后腿），其中牛屁两笔 −0.244 B | 去掉牛屁 +0.03 B，中性 |
| 卖出过滤门（famous_hold 6 个 / 强下跌线 5 个被拦信号，全在 MAJOR·牢猫·Tuktakpotato·咆哮小猫 四张大赢家上） | 逐信号手算约 +0.03 B（MAJOR 被拦反而多赚 +0.126 B，牢猫 −0.052 / Tuktakpotato −0.032 / 咆哮小猫 −0.013） | 中性 |

**结论=本桶在现有买卖体系下没有稳健的剩余空间**：亏损面小且事前认不出；账面回吐集中在 6 张多倍股，但回撤保护 / 断流等待 / 去减卡 / 去门四个方向在本桶都是平或负。「卖完还大涨」的个案（中文房间 `0x76b0…7777` 下跌止损A +117% 离场后 30 分钟内再 +334%、MOYNOK F 腿 −17.5% 离场后 +872%、火星酱 断流 +0.2% 离场后 +450%、铁匠 捆绑离场 +129% 后 +216%）属于「清仓后再点火回补」（T279，用户裁定暂不激活）的范畴。

*附带线索（非本桶，待用户裁定是否起引擎 A/B）*：同一个回撤保护叠加在 v83 时代的高 / 中 / burst 活跃度快照（127 + 182 + 86 = 395 张，PnL +3.89 B）上方向相反——「峰值≥30% 后回撤≥15% 全清」delay=0 +2.93 B（触发 74：67 好 / 7 差）、delay=3 +2.15 B（53：45/7）、delay=10 +1.79 B（32：26/6）；保守格「峰值≥50% 后回撤≥30%」+1.55 / +1.30 / +0.75 B（18/15/10 触发，坏 0/0/1）。⚠静态口径偏乐观（不建模卖出过滤门拦截与确认窗）、这三类已下架（T275，其票现多溢出进 steady）、且 T265 两窗对拍里 v77 回撤保护腿相对「九腿 + 第六门」近似中性——只算线索，结论须引擎 A/B。

## T287 高活跃度 point type 重新激活并改名「高活跃度票持续交易中的回调低点」：id activity_high → high_activity_pullback_low + 判据加「回调中」子句（riseLegSec == 0 ∧ fallLegSec > 0）（2026-12-02 用户裁定「把方向明确一下，中活跃度不管，现在只希望恢复高活跃度 point type，我的直观感受是，高活跃度票的最佳买入点是大上涨趋势中的回调点位，因为已经活跃度较高，交易比较丰富，在回调点位上车更加稳健，胜率会更高」+「肯定是要基于当前的最优策略激活」+「名字改为：高活跃度票持续交易中的回调低点」+「先不进行 3 窗回测，现在集合 11002ace 进行」+「activity_high 也要改」；commit `db2920f6`〔代码+单测〕；注册表 PT108 → PT109；主包不变 v90）

**来龙去脉**：T285 把「买点正在下跌腿」臂（FP60 `rise_leg_absent`）落在 unfired 之后，用户要求「再次迭代一下高/中活跃度这两个 type point，使用 riseLegSec == 0 ∧ fallLegSec > 0，或者借助这个理念，基于 54f3bd83 分析一下试试，看能不能明显提升效果」（研究=auto-memory hm-fall-leg-carve-study）。同一判据在两个类型上**方向相反**——高/中活跃度开着时的真实成交按成交时刻腿状态切（三窗去重票）：中活跃度下跌腿 31 票 −0.11 B / 零大赢、上涨腿 129 票 +1.45 B / 5.6%（方向对，但剔后 ROI 仍远低于组合=重启即摊薄）；高活跃度下跌腿 19 票 +0.92 B / ROI 24.3%（5 张大赢家）、上涨腿 45 票 −0.12 B / −1.3%（**方向反**：FP60 用在高活跃度上会把利润全砍掉）。⚠该研究的盈亏口径是主包 v83 回测=早于 T277/T278——用户看 蝴蝶人生2.0 `0x8894323f7d264cdd8c5bd635036c06db1eb87777` 信号页后指出「地板市值的下跌止损不是改为较长期 debounce，并且下跌腿不能包含买入点吗？」：v83 的下跌止损看全腿，买在旧下跌腿里的票买入瞬间就满足条件被即刻送走（逐笔核对：高活跃度下跌腿 15 笔止损卖出里 9 笔、中活跃度 26 笔里 17 笔是「旧腿驱动」；该票 4.8s 以 +2.8% 被送走，其后 5 分钟内最高 +53.9%）——两个下跌腿臂的数字在现行卖腿下不成立，必须现行代码重跑。用户据此裁定只恢复高活跃度、基于当前最优策略、只在集合上测。

**改动**（`src/market-analysis/point-type-router.js`）：① `activity_high` → **`high_activity_pullback_low`**（id=用户命名的 id 化），label=「高活跃度票持续交易中的回调低点」逐字，`active:false → true`（T275 下架撤销）；② 判据=T273 三子句 + 「回调中」子句 `AND riseLegSec == 0 AND fallLegSec > 0`（`PULLBACK_IN_FALL_LEG` 单一真相源——买点处于**已确认的下跌腿**中〔FA zigzag 5%：现价较最近确认高点已跌 ≥5%、其后低点尚未确认 ≥5% 反弹〕；「回调低点」只有事后才知道，可操作口径=正在回调、反弹未确认。上涨腿中=反弹已确认〔追涨〕、未定向·整体下跌早期腿〔之前没有已确认的上涨，不是回调〕、腿键缺席/null 一律不归本类型 → 落 normal 丢弃〔T274〕）；③ policy 仍 `{}`（现行全门语义：FP 常规臂链 → AF3 → CF1 → BPF3 塞单门，不加豁免）——⚠与 FP60 `rise_leg_absent` 是同一谓词、方向相反（那边是 unfired 的拒绝臂），**本类型永不激活 rise_leg_absent**（激活=拦死整个类型，单测锁）；④ 中活跃度 / burst 仍下架（用户「中活跃度不管」）；⑤ id 改名=旧实验 `config.pointTypes.active` 里的 `'activity_high'` 键自 PT109 起为未知键=启动防线 fail-fast 拒启、不设别名（T280 `activity_low → unfired_low_activity` 先例）——**克隆 12-01 起带显式激活表的实验须用 `--point-types` 显式清单写新 id**。注册表缺省 active:true=新建实验不带覆盖段即激活。「大上涨趋势」（用户理念的前提）未量化进判据（见下方线索）。页面：收益表短名「高活跃」→「高活回调」；信号页因子 chip 精确零不再渲染成 `0.000e+0`（回调中子句 `riseLegSec == 0` 每张卡都会出现）。

**单测**：`_test_point_type_router` 加 L 段（注册表条目〔active / label 逐字 / 判据全文 / policy〕/ 回调中子句真值表〔下跌腿 / 上涨腿 / 未定向下跌 / 腿龄恰 0 / 负值 / NaN / 键缺席与 null〕/ ★事故现场反证〔去掉回调中子句=回到 T275 判据，上涨腿中的高活跃度买点重新归本类型〕/ ★与 FP60 同谓词源码锁 + 4000 组对拍 / 实验级开关 / ★★旧 id 拒启 / 启动防线 / ★10 键分区暴力对拍 ~2 万组）并同步 E6 / G12 / H1·3·4·8·10 / I8 / J1·3·4·5；`_test_point_types_picker`（A8 / A9 缺省激活数）/ `_test_reentry_leg`（A1 / A4 / B2）/ `_test_strategy_pack`（E1d 审计清单）/ `_test_factor_gate_categories`（D2 五枚绿 chip + D2b 零值格式化）同步；相关 11 件全绿（路由 134 / 因子门分类 121 / 策略包 91 / 门层 116 / picker 41 / 回补腿 23 / …）。两个信号页冒烟（`tmp-signals-five-layer-smoke` 4 项 / `tmp-signals-sell-gate-smoke` 8 项）在未改动的 HEAD 上同样失败=存量夹具过期，未修。

**引擎验证（集合 11002ace 542 票 @ 主包 v90 / PT109 / FP61；同代码两臂串行；182 HEAD=`db2920f6` 闸门通过、启动日志版本串 PT109 / FP61；完整性三条两臂全 0）**：

| | 基线臂 `967bf06e`（现行策略，新类型关） | **新类型臂 `05b99065`** | Δ |
|---|---|---|---|
| 成交 | 158 | **182** | +24（全部是新类型） |
| 投入 | 31.60 B | 36.40 B | +4.80 |
| 净额 | +4.9388 B | **+5.8773 B** | **+0.9384 B（+19.0%）** |
| **ROI** | 15.63% | **16.15%** | **+0.52pt** |
| 胜率 | 54.4%（86/158） | 52.2%（95/182） | −2.2pt |

两边都成交的 158 票盈亏**逐位相同**（纯增量，无溢出改道）；其余六类分类型表零变化（持续上涨 116 票 9.50% / 尚未过火 34 票 34.43% / 独舞 1 / 信念坑 4 / 弱庄 2 / 冷寂坑 1）。基线臂 `967bf06e` = 主包 v90 在本集合上的首个同代码基线。

**新类型桶**：24 票 / +0.9384 B / **ROI 19.55%**（高于组合 15.63%=不摊薄）/ 胜率 9/24（38%）/ ≥+30% 5 张 / ≤−15% 7 张。赢家 9 张 +1.3414 B（中位 +39.1%）、输家 15 张 −0.4030 B（中位 −14.6%）；**前 3 张（登天猫 `0xf38f48cfe9e84920e7de4d47823a0fba95a87777` +277.8%〔T280g 捆绑拉盘离场腿全清〕/ テスラSI能飞 `0x8e5da4b2689cf7b694ea195e6bcb078027797777` +158.5% / Grеg `0xac63032fbc14423f87a9c10eae13bb3cfe1c7777` +107.7%）=净利的 116%**，剔除后 21 张 −0.1495 B（−3.56%）——仍是「多数小亏到中亏、少数暴涨」的凸性形状。最后出场腿：断流止损 ×16（+0.1470 B，4 胜）/ 下跌止损A ×4（+0.3307 B，全赢）/ A 地板慢窗 ×2（−0.0835 B）/ F ×1（−0.0114 B）/ 捆绑拉盘离场 ×1（+0.5555 B）。

**信号漏斗**：分类为本类型的信号 121 → 成交 24（7 张经 FP 拒后重评成交）/ 被门拦 97（crash_numeric 18 / act_low 12 / big_buy_defer 11 / malicious_dump 9 / fam_harvested_dump 7 / act_ultra 6 / cd400 6 / tail_no_buyer_pressure 6 / cd403 5 / 其余零星）——门链拦掉约 80%，与研究期「原始形态多数不好、成交的是门链筛剩的少数」一致（被门拦下的 343 个同形态买点 2 分钟内曾涨 ≥+10% 仅 20%）。

**与 v83 回放对照（同批 18 票：v83 Σ +0.9910 B → 现行 Σ +1.0718 B）**：现行卖腿下旧腿驱动的即刻止损消失——蝴蝶人生2.0 +2.8%@5s → +6.8%（断流 146s）、SC `0x2361e9d4…7777` −8.4% → +4.8%、登天猫 186.7% → 277.8%；代价是输家拿得更久亏更深（登天牛 `0x9a017aaf…7777` −1.2% → −14.6%、猫车 `0x2591d385…7777` −6.0% → −19.1%、PETS `0xc993a552…7777` −6.2% → −25.7%、Yuki −4.2% → −11.8%、루피 `0x4601c21c…7777` −13.9% → −21.8%）。现行新增 6 张（v83 未成交）：芒果超媒 +1.8% / 勾年 −2.0% / CASINO −12.6% / 펭수 −16.0% / 金小川 −16.1% / Maggie −21.8%，Σ −0.1333 B。SXSI（`0xe0a4c25f…7777`，未定向整体下跌早期腿）按严格子句不归本类型（v83 回放里 +48.7%）。

**「大上涨趋势中的回调」线索（⚠样本内 n=24、单子句切分，只作线索未立法）**：赢家买点前的趋势背景明显更强——chg60 中位 +14.1% 对 +1.1%、chg300 +14.1% 对 +2.5%、发行以来回调次数 2 对 4、市值 6.4 对 5.8。单子句：`chg300Pct >= 5` 留 16 票 +1.0948 B / 34.2%（9 张赢家全在）、切 8 票 −0.1564 B / 0 胜；`marketCap >= 6` 留 15 票 +1.1605 B / 38.7%（赢家全在）、切 9 票 −0.2221 B / 0 胜（地板市值 0/9）；`launchPullbackN <= 2` 留 10 票 +1.1482 B / 57.4%。与用户理念同向，但线是在这 24 张上挑出来的。

**证据性质**：本集合就是提出假设的样本（登天猫 / テスラSI能飞 / Grеg / 麦麦 即研究期的大赢家）——上表是**样本内**验证，只回答「现行卖腿下方向是否仍成立」；样本外效力须三窗（用户裁定先不跑）。

**余留**：① 三窗样本外验证待用户；② 「大上涨趋势」背景子句（chg300 / 市值 / 回调次数）是否进判据待用户；③ 本地 3010 的注册表接口是进程启动时的旧表（仍是 `activity_high`），看新实验信号页的类型卡须重启 3010；④ 两个信号页冒烟的 12 项存量失败待修。工具：`scripts/tmp-t287-coll-run.sh`（182 两臂驱动，带版本闸门）/ `tmp-t287-export.cjs` / `tmp-t287-compare.cjs`；数据 `data/type-study/t287-pair.json.gz`（不进 git）。

### T287 续 「大上涨趋势」背景三子句：earlyReturn >= 9.9 ∧ chg5Pct >= -9.9 ∧ chg30Pct >= -9.9（注册表 PT109 → PT110；2026-12-02 用户读图分组 +「也可以再读一下它们的 ticks」+「还是盈亏非常分明的，试试看能不能落定成一个具体策略」+ 裁定「落吧，不过先不着急跑 3 窗，稍等」+「还是先用小集合测试一下」；commit `7f07229f`〔代码+单测〕）

**起因**：T287 落地后用户看信号页读图，把新类型的成交票分成两组——「这个臂针对的应该是**大的上涨趋势中的回调点**，例如 テスラSI能飞 `0x8e5da4b2…7777` / 登天猫 `0xf38f48cf…7777` / CMC `0x641078fe…7777` / RSI `0x7c2523d7…7777`（卖飞的问题后面再处理）/ 蝴蝶人生2.0 `0x8894323f…7777`」；「有的是**大上涨趋势失去了**：跌破大的上涨趋势 = 뿌까 `0xa2b3b5a7…7777` / Yuki `0x3c83c393…7777`；下跌不是闪跌、在持续了 = FROGE `0x53fc76f2…7777` / Bybit AI `0xb4d606eb…7777` / SC `0x2361e9d4…7777`；或者大趋势不上涨 = 登天牛 `0x9a017aaf…7777` / 루피 `0x4601c21c…7777`」——「还是盈亏非常分明的」。

**读 ticks**（`scripts/tmp-t287-readticks.cjs`：开盘=100 的逐秒价格指数，B=买入秒、^=峰值秒）：A 组=多笔阶梯爬升后的**单笔**回落（登天猫 104→119→124→133 后一笔到 124；テスラ 100→129 后一笔到 119；RSI 100→142 到 127）；B1=3 秒内连续三笔下跌把最后一段上涨全部回吐到启动位（뿌까 123→109→109→101）/ 两笔闪崩回开盘位（Yuki 114→95）；B2=SC 见顶后 70 秒下台阶、Bybit AI 开盘 5 秒脉冲后阴跌 24 秒；**FROGE 买入那一笔与 A 同形**（139→135→131→124），买入后下一秒才 124→104→97；B3=登天牛首笔即最高、59 秒震荡后破位，루피 16 秒横盘、两笔脉冲到 126 后回吐；CMC=128→97 一笔闪崩、买入后 2 秒反弹到 142。

**落定**：全部用既有 FA 键，零新因子——

| 子句 | 含义 | 对应用户分类 |
|---|---|---|
| `earlyReturn >= 9.9` | 大趋势仍在：买点较**首笔成交价**仍高约 10%（`earlyReturn`=现价/首个被接纳 tick 价−1；`currentVsLaunchPct` 是地板锚，分不出「已回到启动位」的票） | B3 大趋势不上涨 / 部分 B1 |
| `chg5Pct >= -9.9` | 回调不是崩盘：买入前 5 秒跌幅 <10% | B1 跌破大的上涨趋势 |
| `chg30Pct >= -9.9` | 下跌未成势：买入前 30 秒跌幅 <10% | B2 下跌不是闪跌、在持续 |

线值=类整数线纪律（10→9.9），`UPTREND_CONTEXT_LINES` 单一真相源、判据末段由其生成。policy 不变（`{}`）、label 不变。

**证据**：
- *样本内*（集合 11002ace 实验 `05b99065` 新类型 24 票）：留 11 票 **+1.0753 B / ROI 48.9%**（6 胜：登天猫 / テスラ / Grеg / 麦麦 / RSI / 芒果超媒；输：金融SI −2.1 / 펭수 −16.0 / 金小川 −16.1 / FROGE −22.5 / PETS −25.7），切 13 票 −0.1369 B（3 张小赢：「1」+39.1 / 蝴蝶 +6.8 / SC +4.8）。组合口径推算 ≈ 169 票 / +6.0141 B / ROI 17.79%（基线 15.63%、不加子句 16.15%）——**542 集合上的 PT110 引擎臂尚未跑**（用户裁定先用小集合）。
- *独立样本*（⚠线是在上面 24 张上挑的，故另做）：被门拦下、**从未成交**的同形态买点的事后价格路径（代理，非引擎盈亏）——样本 A=新臂被拦 97 个（集合票）：留 9 → 2 分钟内曾涨 ≥10% **78% 对全体 30%**、2 分钟末中位 **+6.9% 对 −6.6%**；样本 B=f65ff2fb 抽取 292 个（另一批票）：留 26 → 2 分钟末中位 **−10.9% 对 −21.3%**、5 分钟末为正 **27% 对 11%**。阈值网格 4×4×4=63 格里样本 B **62 格**留票两项占比都不低于全体（样本 A 27 格两项都更好、其余反弹率升而 5 分钟为正率持平）=方向稳健非贴线。
- *不采用*：`marketCap >= 6`（样本内切掉 9 张全输的地板票，两个独立样本上方向相反——留票更差）；`fallLegSec <= 15`（切掉赢家「1」19s / 蝴蝶 48s）；`launchPullbackN <= 2`（样本内好、独立样本一般）。
- *与用户分组不一致（知情边界）*：蝴蝶人生2.0（用户归 A）被 earlyReturn 5.0 / chg30 −18.7 挡；CMC（用户归 A）被 earlyReturn 挡——且 CMC 在现行判据下**本来就不归本类型**（T273 非尖刺线：max5sRisePct 46.2 > 29.9，两个版本的臂里都是 normal 丢弃）；FROGE（用户归 B2）被留。

**小集合引擎验证**（用户「还是先用小集合测试一下」；集合 `t287-pullback25`〔`f82d0438`〕= 新类型在集合 11002ace 的全部成交票 24 张 + CMC = 25 张，成交票口径同 T281 先例，note=用户读图分组；24 张 tick 行数与 542 集合副本逐票相同。三臂同集合串行，主包 v90；182 HEAD=`db2920f6`〔PT109 两臂〕/ `7f07229f`〔PT110 臂〕闸门通过；完整性三条三臂全 0）：

| 臂 | 实验 | 成交 | 投入 | 净额 | **收益率** | 胜率 |
|---|---|---|---|---|---|---|
| 类型关 | `0322064a` | 0 | — | 0 | — | — |
| PT109（不加子句） | `0d34e903` | 24 | 4.80 B | +0.9384 B | 19.55% | 9/24（37.5%） |
| **PT110（加三子句）** | `1a7757b4` | **11** | 2.20 B | **+1.0753 B** | **48.88%** | **6/11（54.5%）** |

- PT109 臂的新类型桶与 542 集合上逐位相同（24 票 +0.9384 B / 19.55%）=小集合没有放大偏差；PT110 臂的 11 笔与 PT109 臂**逐位相同**、零新增成交=三子句是纯过滤、无改道副作用；被挡 13 票 Σ −0.1369 B（赢 3 / 输 10）。
- 信号漏斗：PT109 归本类型 31 → 成交 24 / 门拦 7（crash_numeric 4 / cd400 / big_buy_defer / cd414）；PT110 归本类型 11 → 全成交；另有 32 条回调低点形状的信号（14 票）被三子句挡在分类层（落 normal 丢弃）。

**单测**：`_test_point_type_router` 加 M 段（线值对锁 / ★三子句边界真值表 / ★案源帧回归〔用户分组 11 票 + 其余 13 票 fire 因子逐键转写，过线 11 张；CMC 知情边界〕/ ★事故现场反证〔逐条拆子句：去掉 earlyReturn 线 → 루피·猫车回到本类型；chg5 / chg30 在本样本内与 earlyReturn 互为冗余面、独立样本上是主泛化项〕/ 启动防线）并同步 H / I8 / J / L 夹具与快照八键（L8 网格扩到 13 键 40 万+ 组）；`_test_reentry_leg` 版本锁、`_test_factor_gate_categories` D2 八枚绿 chip 同步；相关 9 件全绿（路由 140）。

**余留**：① 542 集合与三窗的 PT110 引擎臂未跑（用户「先不着急跑 3 窗，稍等」；三窗全类型成交票 775 张里 235 张不在本集合=部分样本外）；② 三条线值是否再调 / 是否保留 earlyReturn 线（它挡掉了用户归 A 的蝴蝶人生2.0）待用户看小集合信号页后裁定；③ 小集合 `t287-pullback25` 与三个验证实验行去留待裁。工具：`scripts/tmp-t287-make-coll.cjs`（建集合）/ `tmp-t287-switch-coll.cjs`（换集合）/ `tmp-t287s-run.sh`（小集合驱动，带版本闸门）/ `tmp-t287s-compare.cjs`（三臂对比）/ `tmp-t287-readticks.cjs` / `tmp-t287-trend-{struct,rules,oos,grid}.cjs`。

### T287 续二 「持续交易中」票龄上限：tokenAgeSec <= 59.9（注册表 PT110 → PT111；2026-12-02 用户看完 PT110 小集合 11 票信号页后点名 + 裁定「好，落」；commit `6c601c16`〔代码+单测〕）

**起因**：用户点名 金融SI `0xba6a027e…7777` / 펭수 `0xf44bf42d…7777` / PETS `0xc993a552…7777`——「从我的角度，并不认为它们属于活跃票，就是活跃度出现断档或者总体不算活跃。这一臂的好票，基本就是一直活跃拉盘（我们趁着回调进场），不属于这个趋势的都不行」。读 ticks（`scripts/tmp-t287c-act.cjs`）：金融SI 全程稀疏、最长 69 秒无成交后第 246 秒两笔闪一下就买（票龄 251s）；PETS 前 59 秒只有 3 笔（32 秒空窗）→ 69~73 秒一段 14 秒脉冲后回落买入（97s）；펭수 全程每 10~15 秒一笔（104s 21 笔）；同形的 金小川 `0x230f3e9c…7777`（用户未点名）前 44 秒零成交、最后 30 秒才活跃（84s）。6 张赢家票龄 19~53s。

**「持续活跃」怎么量化（独立样本=被门拦下、从未成交的同形态买点 97 + 292 个的事后价格路径；`tmp-t287c-{oos,cont,bucket}.cjs`）**：
- **成交密度类不成立**——`tradesPerSecSinceLaunch`（整体活跃）/ 前 30 秒成交额 / 5 秒桶覆盖率 / 连续活跃时长 / 拉盘段 tick 数，方向相反或不稳：`tps >= 0.29` 在样本 B2（已过趋势三子句的 26 个）留票 5 分钟末为正 15% 对切票 67%；样本 B 上「近 30 秒成交占 60 秒比重高（刚热起来）」反而更好（2 分钟曾涨 ≥10% 24% 对 8%）。
- **断档线 `maxTickGapSec` 是票龄的代理**：全样本看空窗越长反弹越少（A ≥45s 档 11% 对 ≤20s 档 40~53%；B ≤10s 档 31% 对其余 9~14%），但**控制票龄后消失甚至反向**（B：老票·无长断档 2% vs 老票·有长断档 10%）；样本内的断档票全是老票 → 不单独加。
- **票龄在两个独立样本上都单调**（2 分钟内曾涨 ≥10% 占比）：

| 票龄 | <30s | 30~45s | 45~60s | 60~90s | 90~150s | ≥150s |
|---|---|---|---|---|---|---|
| 样本 A（97） | 50%（8） | 67%（9） | 60%（5） | 25%（12） | 33%（21） | 14%（42） |
| 样本 B（292） | 36%（50） | 32%（19） | 25%（8） | 13%（56） | 7%（41） | 7%（118） |

  5 分钟末为正率同向；与早期高活跃度研究同向（[[acthigh-factor-filter-study]]：利润几乎全在买入时票龄 <30 秒的票上）。⚠已过趋势三子句的子集很小（A2 n=9 / B2 n=26），票龄方向在其中一份里不稳（B2 老票 7 张反而略好）——票龄线的依据主要是两批大样本 + 样本内成交票。

**落定**：判据末位追加 `AND tokenAgeSec <= 59.9`（`CONTINUOUS_TRADE_MAX_AGE_SEC` 单一真相源，类整数线纪律 60→59.9）——语义=「还在第一分钟的连续活跃段」：票的整段生命就是那波活跃拉盘，回调低点是这波拉盘里的回调；超过一分钟后才出现的高活跃度回调点多是老票再热 / 沉寂后闪一下。label / policy 不变。子句在**类型判据**里不在买腿 condition 里，不影响 FA preFilter 的 age 区间并集（红线 14 只管买腿；单测 N7 源码锁）。

**小集合引擎验证**（`t287-pullback25`；三臂干净、完整性全 0；PT109/PT110 两臂代码=`db2920f6`/`7f07229f`，PT111 臂代码=`6c601c16`〔含并行会话 T288 的捆绑簇口径改动〕；主包均 v90）：

| 臂 | 实验 | 成交 | 投入 | 净额 | **收益率** | 胜率 |
|---|---|---|---|---|---|---|
| 类型关 | `0322064a` | 0 | — | 0 | — | — |
| PT109（不加子句） | `0d34e903` | 24 | 4.80 B | +0.9384 B | 19.55% | 9/24 |
| PT110（+趋势三子句） | `1a7757b4` | 11 | 2.20 B | +1.0753 B | 48.88% | 6/11 |
| **PT111（+票龄上限）** | `dac9dbd7` | **7** | 1.40 B | **+0.9594 B** | **68.53%** | **6/7（85.7%）** |

- 票龄线**按设计生效**：PT110 的 11 票里不再成交 4 票=金融SI −2.1% / 펭수 −16.0% / 金小川 −16.1% / PETS −25.7%（Σ +0.1197 B），零新增成交；另有 5 条信号（这 4 票）被票龄线挡在分类层。留下的 7 票里 6 票与 PT110 逐位相同。
- **⚠登天猫 277.8% → 160.0% 与票龄线无关**：PT110 臂里它有 3 次「捆绑拉盘-作弊离场全清」信号（最后一次 +277.8% @233s 成交全清）；PT111 臂（代码已含 T288：捆绑簇钱包数 5→8）一次都没有，改由「收益100%止盈 1 卡」+130.3% 与「下跌止损F」+169.8% 分两段出在 +160.0%（−0.2355 B）。同代码口径的票龄线效果=PT110 定义 11 票 +0.8398 B / 38.2%（推算：仅登天猫受 T288 影响、其余 6 票逐位相同）→ PT111 7 票 +0.9594 B / 68.53%（**+0.1197 B、ROI +30.3pt**）。T288 对本臂最大赢家的这一影响留给用户 / T288 案裁定。
- 首跑实验 `97a7e2f3` 日志 7 条「更新信号失败: current transaction is aborted」+ 1 条 wallet 画像预载 statement timeout WARN（库侧事务中止，与判据无关）——成交层与干净重跑逐位相同，信号行状态不完整，不作信号级对拍、不当基线；干净重跑=`dac9dbd7`。

**单测**：`_test_point_type_router` 加 N 段（线值对锁 / ★票龄边界真值表 / ★案源帧回归〔PT110 小集合 11 票逐键转写，过线 7 张〕/ ★事故现场反证〔去掉票龄子句=PT110 判据，四张老票回到本类型〕/ ★迷你暴力对拍 189 组 / 启动防线+快照九键 / ★红线 14 源码锁）并同步 H / I8 / J / L / M 夹具与判据全文（M 段票龄恒给足值 30=只检验趋势三子句）；`_test_reentry_leg` 版本锁、`_test_factor_gate_categories` D2 九枚绿 chip 同步；相关 10 件全绿（路由 148）。信号页冒烟 12 项存量失败不变。

**余留**：① 542 集合与三窗的 PT110 / PT111 引擎臂未跑（用户「先不着急跑 3 窗」「先用小集合」）；② T288 对登天猫的影响；③ 小集合与各验证实验行去留待裁。工具：`scripts/tmp-t287c-{act,oos,cont,bucket}.cjs`、`tmp-t287s-compare.cjs`（多臂逐票）；数据 `data/type-study/t287-small-arms2.json.gz`。

**T288 捆绑拉盘离场腿收紧：相邻簇间距线 + 簇钱包数线（2026-12-02，用户裁定「entryBundleBuyClusters >= 2 这两个捆绑块，需要间隔很近，并且捆绑钱包数量再一些」→ 看对拍后裁定「间距线进主包，那就 30 秒呗」；主包 v90 → v91 已部署——落定段见本条末尾；以下为裁定前的过程记录）**

*裁定与案源*：用户看完铁匠 `0x39ed13cc…7777` 信号页（「卖完还大涨」四张之一）：入场后两个捆绑簇在 +142.8s（8 钱包 0.82B）与 +355.8s（9 钱包 0.94B），**间隔 213 秒**——T280g 首版规则（`entryBundleBuyClusters >= 2`，簇=同块 ≥5 钱包 ∧ 合计 ≥0.2B）不问间距，在 +356.8s 全清于 +129%，之后 30 分钟内再 +34%、6 小时内最高 +154%。

*这条腿过去卖过的票*（三窗 t280g-w* + 69 票集合 t283 回测里实际成交该腿的 22 张，形状重建脚本 `scripts/tmp-bundle-cluster-182.cjs`，行数逐票对账）：19 张卖对（之后 5 分钟内最差 −15%~−74%），3 张卖早（阿丑 / CUMROCKET 两簇间隔 1s 但 9~13 钱包、之后 +205%~+434%；铁匠间隔 213s）。⚠统计方向：卖对的多是 5~6 钱包的小簇，卖早的反而是 8~13 钱包的大簇。

*实现*（`cceebb99` / `85aca729` / `6839b261`）：
- FA 新键 **`entryBundlePairGapSec`** = 相邻两簇首笔时刻的最小间距（秒；单调锁存取小——A、B 相距远而 B、C 相距近时仍认 B、C 这一对；不足两簇=null → 裸比较恒 false 不触发）；相邻=在「够格的簇」序列里相邻（中间隔着不够格的小簇不算打断）。
- **簇钱包数线做成 FA 参数** `factorParams.bundlePumpMinWallets`（实验级 `fourmemeWs.factorParams` 可覆盖——调线 / 对拍臂不改代码）；**缺省维持 5**（见对拍）。金额线抽成常量 `BUNDLE_PUMP_MIN_TOTAL_BNB=0.2` 不变。
- 部署脚本里主包 `bundlePumpExit` 条件改为 `entryBundleBuyClusters >= 2 AND entryBundlePairGapSec <= 30`（间距线在腿条件里，改线=改包）——**库里主包仍是 v90、仍是旧条件，未部署**。
- **簇聚合改订单无关的两段式块表**：首版是钱包段里的顺序聚合器（块号一变即 flush）——位置对（真实 sender 在钱包段才齐），但实时两阶段喂食下钱包段乱序回推、不同块的 tick 交错到达时，同一个块会被拆成两个半块而漏计（单测 D8：910×4 → 912×4 → 910×4 → 912×4 首版计数 0、现行计数 2）。现行：价格段 `_bundleTrackBlock` 登记买入块首笔时刻并推进最大买入块号（块号 < 它=已闭合）；钱包段 `_applyWalletAggregation` 顶部写钱包与金额后判本块（晚到的钱包段把已闭合块推过线时补计）；直推路径每块的判定时刻与首版 flush 时刻逐位相同（引擎级等价性对拍见下）。
- 单测 `_test_t280g_bundle_pump_exit` 9 → 33 断言：铁匠形状不触发 / 案源 0x8ea194 形状触发 / 最小间距锁存 / 钱包段乱序回推（倒序 / 跨块交错 / 晚到补判）/ 契约 fail-loud / 块表裁剪 / 钱包数线参数（缺省 / 覆盖 8 / 部分覆盖 / 覆盖 7）。`_test_fourmeme_fa_factors` 键集白名单补登 7 键（T277 / T280c / T280d / T280e / T280g 落键时均未登记，该测试此前一直是红的）+ 失败详情改给双向差集。

*对拍*（用户 2026-12-02 裁定「是不是不用跑大集合，就把三窗里这条腿卖过的 22 张票组成一个小 case 集合，测试即可」——小集合 `t288-bundle22`=`d423478d`；完备性：收紧后的规则只在首版会触发的票上才可能触发，22 张以外两臂必然逐位相同）：

| 臂（簇钱包数线 W · 相邻簇间距线 G） | 净额 | ROI | 胜率 | 用到本腿 | Δ净额 / ΔROI（对首版） |
|---|---|---|---|---|---|
| 首版腿（≥5 钱包，不限间距）`281db847` @ `d6e465aa` | +6.4013 B | 160.03% | 20/20 | 20 票 | — |
| **W5 · G30（只加间距线）** `694c8c42` | **+6.9170 B** | **172.92%** | 19/20 | 13 票 | **+0.5157 B / +12.89pt** |
| W6 · G30 `91731f4f` | +6.1831 B | 154.58% | 19/20 | 8 票 | −0.2182 B / −5.46pt |
| W7 · G30 `b0cf2883` | +5.7232 B | 143.08% | 19/20 | 3 票 | −0.6781 B / −16.95pt |
| **W8 · G30（两条裁定的首个取值）** `3f1169d2` | +5.7232 B | 143.08% | 19/20 | 3 票 | −0.6781 B / −16.95pt |
| W5 · G60 `f9d0db95` | +6.7240 B | 168.10% | 19/20 | 16 票 | +0.3227 B / +8.07pt |
| W8 · G60 `b5a12bdc` | +5.7100 B | 142.75% | 19/20 | 4 票 | −0.6913 B / −17.28pt |

口径：成交 20 票（NURI / 萬倍幣 在现行代码与配置下未成交）；七臂 + 等价性臂全部**串行**跑批，三条完整性检查（`[ERROR]` / `落库失败` / `因子门异常`）全 0；对拍包 `t288-ab-tight`（G30）=`c686d6d1`、`t288-ab-gap60`=`55d91b6b`，均由库内主包 v90 派生、只改本腿条件；W5 / W6 / W7 臂=实验级 `factorParams.bundlePumpMinWallets` 覆盖；两臂代码之间夹着并行会话的 `6c601c16`（只改未激活类型 high_activity_pullback_low 的判据，对这些票零影响）。**等价性臂**（新代码 `6839b261` + 现行主包 v90，`8a525220`）与对照臂逐票盈亏完全相同（+6.4013 B / 160.03%）——现行主包 + 新代码 ≡ 首版行为。

逐票读法（全表留档 `logs/t288-bundle-exit-20261202/matrix-7arms.txt`）：
- **间距线是净正的那一半**：铁匠所有带间距线的臂 +119.9% → +142.9%；MAI +229.5% → +320.7%（不再被本腿打断，拿到毕业止盈 +480%）；TEMIR +79.1% → +174.8%；.ai +60.7% → +93.2%；CUMROCKET +258.1% → +325.7%；牛屁 +268.2% → +298.3%。代价：POLY3 +43.3% → −9.0%（两簇间隔 100s，之后跌到 −9% 才被下跌止损B 卖掉）、章鱼 −20pt、老赵和奶球 −6pt、梗 −6pt。G60 比 G30 少救 TEMIR / .ai 两张（它们的触发对间隔 46~69s）。
- **钱包数线是净负的那一半，且单调**：抬到 6 丢 WEIPAY（5→5 钱包：+164.8% → +3.9%）、章鱼（+341% → +238%）、牛屁（−42pt）、Gigacz（+108% → +70%）、金鲨号（−13pt）；抬到 7 再丢梗（6→9：+206.9% → +52.7%）、PI（−34pt）、페비콘（−30pt）；7 与 8 在本集合等价（没有恰为 7 钱包的成对簇）。**这条腿最有价值的几次离场恰恰是 5~6 钱包的近邻簇**。
- 唯一三臂都救不了的卖早票：阿丑（9 → 13 → 10 钱包，间隔 1~3s，+68.8% 离场后 +434%）——它是间距又近、钱包又多的「标准形状」，按定义就该触发。

*现状*：① 代码（FA / FactorBuilder / 部署脚本 / 单测）已 push，FA 钱包数线缺省 5；② **主包未动**（v90，旧条件）；③ 部署脚本里的包定义已含间距线条件（`<= 30`），下次任何人发版会带进去——发版前须用户确认间距线取值。

*余留（待用户裁定）*：① 间距线是否进主包、取 30 还是 60（对拍 30 优于 60）；② 钱包数线取值（对拍：维持 5 最好，6 / 7 / 8 均净负；若仍要抬，改 FA 缺省常量或实验级 factorParams）；③ 当日实验行去留：脏跑批 4 条（`0d5c599d` / `543d9a4d` 542 集合两臂、`59576283` / `d4fb81fd` 22 集合首跑两臂——并发压库写库失败，只作预览）、中途停掉的 `c78bca47`（w1003 对照臂）、未启动的 6 条窗口臂（`36e44926` / `0234334c` / `1427e543` / `48618723` / `a1bf5cdc` 等）、干净 8 条（`281db847` / `694c8c42` / `91731f4f` / `b0cf2883` / `3f1169d2` / `f9d0db95` / `b5a12bdc` / `8a525220`）；对拍包 2 条；小集合 `t288-bundle22`；182 对照工作树 `/home/ubuntu/richer-js-t288base`（@ `d6e465aa`，用户裁定后可删）。

**T288 落定（2026-12-02）**：用户看完七臂对拍后裁定「**间距线进主包，那就 30 秒呗**」；钱包数线未另指示 → 按对拍维持 5。

- **主包 `trading-standard-v1` v90 → v91**（182，`470f391c`，02:37Z）：`bundlePumpExit` 条件 `entryBundleBuyClusters >= 2` → `entryBundleBuyClusters >= 2 AND entryBundlePairGapSec <= 30`（描述同步）；其余 16 条卖腿、20 条买腿、modules 逐腿相同（部署前库内 v90 vs 待部署定义逐腿差异断言=恰 1 处）。
- **部署闸门**：工作树 checkout 硬断言 + 工作树内版本断言（注册表 PT111 / 因子门 FP61 / 键在场 / 钱包数线缺省 5 且可覆盖 8 / 完整腿条件 / 17 腿 / 末位 / bypass·P2·冷却 10s）+ 工作树内单测 5 件全绿 + dry-run 内容断言（⚠dry-run 打印腿条件截断到 56 字符，新条件 59 字符——断言串按截断后的前缀写）+ 库内主包「现行条件=首版」前提断言 + 逐腿差异恰 1 处。
- **部署后验收**：主包 v91 实跑 22 票小集合（实验 `bbeb6547`，代码 `470f391c`，三条完整性检查全 0）= **+6.9170 B / ROI 172.92% / 胜率 19/20 / 用到本腿 13 票**，与对拍臂「W5·G30」（对拍包 `694c8c42`）**20 票卖腿序列（各自排序后）全同、盈亏零差异**；对首版对照臂 Δ +0.5157 B / +12.89pt。
- **现行语义**：入场后出现两个捆绑拉盘簇（同块 ≥5 钱包买入 ∧ 合计 ≥0.2B）且相邻两簇间隔 ≤30 秒 → 立即全清。调线不改代码：间距线=改包腿条件；钱包数线=实验级 `fourmemeWs.factorParams.bundlePumpMinWallets`。
- **⚠未做**：v91 下的三窗 / 542 集合窗 / 集合窗 090d2d6d 全量基线（v90 时代的基线实验引用同一包条目，重启即换 v91；v91 与 v90 的差异只在 22 张触发票上——542 集合预览〔脏跑批，仅方向〕：ROI 16.37% → 15.17% 是「8 钱包」臂，不是现行 30 秒臂）。
- **引用包的对拍条目**：`t288-ab-tight`（`c686d6d1`，定义 ≡ 主包 v91）、`t288-ab-gap60`（`55d91b6b`）——零引用，未删（去留由用户裁定）。
- 当日新增实验行共 19 条（上段所列 18 条 + 验收臂 `bbeb6547`）；182 对照工作树 `/home/ubuntu/richer-js-t288base`（@ `d6e465aa`）与部署工作树 `richer-js-t277`（@ `470f391c`）留着。

**未火低活跃度臂·上涨腿质量诊断（2026-12-02，用户「我们现在要求这个慢速未火臂还是要处于上涨状态，那我觉得要评判一下上涨腿的质量，例如涨幅非常聚焦的上涨腿，很短的上涨腿，只有极少量交易的上涨腿，量特别小的上涨腿，感觉都不太好」；只读分析零改动；工具 `scripts/tmp-unfired-riseleg-quality.cjs explore|test|detail` + `tmp-unfired-riseleg-composite.cjs`，输出留档 `logs/unfired-riseleg-quality-20261202/`。**样本口径=用户裁定「扩大到被门拦的信号范围没有意义吧，只看执行交易的即可」**——首稿曾把 375 张被拦信号的事后价格路径当旁证，按裁定撤出，不作为依据）**

*口径*：四个维度各两三个代理——聚焦度：`riseConcentrationPct`（腿内最大 10 秒桶涨幅占腿幅）/ tickShare（腿内单笔 tick 最大跳涨占腿幅）/ last3sShare（买入前最后 3 秒涨幅占腿幅）；腿长 `riseLegSec`；交易数：腿内买入 tick 数 / 钱包数 / 可靠 tick 数；量：腿内买入合计 / 买卖合计 / `actTotalBnb30s`。样本（全部是执行交易的票）：①现行基线 `e69ddd7e`（主包 v91）成交 43 张（全部有上涨腿——无腿票已被 FP60 砍）②T280e 三窗 69 张（砍两刀之前；13 张无上涨腿；其余 56 张有腿）。

**结论=「很短 / 只有极少量交易 / 量特别小」三个方向与假设相反：它们正是这条臂利润的来源，按这三条拦买等于砍掉九成利润**（合成组见下表——合成组里的「单笔 tick 占腿幅 ≥50%」量的是整条腿是不是一笔拉起来，不分开头结尾，不是用户所说的聚焦；用户所指的「涨幅聚焦」=**涨幅集中在买入前最后一跳**，按此定义的结论不同：大亏全部集中在这类买点，见本条末「续·涨幅不平衡」）。

| 合成组（很短 ≤10s / 腿内买入 ≤1 笔 / 腿内买入 ≤0.2B / 单笔 tick 占腿幅 ≥50% 任一命中） | 票 | 胜 | Σ PnL | 大赢（≥+30%） | 大亏（≤−10%） | 占净额 |
|---|---|---|---|---|---|---|
| 现行 43：命中任意一种 | 19 | 14 | +2.1492 B | **7** | 2 | **90%** |
| 现行 43：四种都不命中 | 24 | 15 | +0.2472 B | 1 | 3 | 10% |
| 69：无上涨腿（`riseLegSec=0`） | 13 | 4 | −0.1889 B | 0 | 6 | −8% |
| 69：有腿且命中任意一种 | 31 | 21 | +2.3434 B | 7 | 4 | 96% |
| 69：有腿且都不命中 | 25 | 15 | +0.2925 B | 1 | 2 | 12% |

- 单代理阈值扫描（现行 43）：每个维度「差」的一侧胜率都不低于整体——腿内买入 ≤0.3B 8 张 6 胜（中位 +13%）、腿内买入 ≤2 笔 9 张 6 胜、腿龄 ≤30s 6 张 4 胜 0 大亏、单笔占腿幅 ≥50% 18 张 13 胜（中位 +8%、7 张大赢）。69 张里「腿很短 / 量很小」显示为负的那部分全是无腿票。
- **嵌套留一窗 + 随机假世界**（阈值只在两窗挑、第三窗验）：现行 43 全代理搜索 p=0.998、69 张有腿 56 张 p=0.999——选出来的「拦差腿」规则在留出窗拦掉的全是赢家；18 个代理单做（43 张 / 56 张两组）无一在留出窗省钱：有实际拦截量的规则被拦 Σ 全为正，p 值低的几个只是因为训练窗挑出来的规则在测试窗几乎拦不到票。
- 逐票：大赢里 咆哮小猫（腿 13 秒、腿内只有 1 笔买入 0.20B、单笔占腿幅 100%）+94.4%、铁匠（单笔占 93%）+142.9%、中文房间（2 笔）+117.3%、MAJOR（3 笔 0.39B）+218.2%；亏得最多的 MOYNOK（腿 113 秒 9 笔 1.12B −17.5%）/ 相机（3 笔 0.35B −17.3%）/ LPX20（10 笔 0.74B −15.1%）按四条标准都是「好腿」。
- 道理：这条臂的定义就是冷门低活跃度票（`actTotalBnb30s < 0.49 OR actTraders < 2` ∧ `tradeCount <= 35`），上涨腿天生是一两笔成交堆出来的；这条臂唯一真正差的腿是「没有上涨腿」（FP60 rise_leg_absent，T285 已砍）。
- 首稿曾把「腿涨幅一半以上发生在买入前最后 3 秒」当成未通过的苗头——用户指出这才是其所说的「涨幅不平衡」，按此定义重量见下。

**续·「涨幅不平衡」= 用户所指的聚焦（2026-12-02 用户：「『腿的涨幅有一半以上发生在买入前最后 3 秒』这就是我的涨幅不平衡的问题」；只看执行交易的票；工具 `scripts/tmp-unfired-riseleg-imbalance.cjs`，输出 `logs/unfired-riseleg-quality-20261202/imbalance.txt`）**

量法：买入前最后 N 秒完成的涨幅 ÷ 整条当前上涨腿的涨幅（可靠价链；N=1/2/3/5/10 秒结果几乎相同——那一跳就在最后一秒）。

| 「最后 3 秒涨幅占腿幅」 | 现行 43 张 | 砍两刀前有上涨腿的 56 张 |
|---|---|---|
| =0（最后 3 秒没涨） | 20 张｜13 胜｜**0 大亏**｜6 大赢｜Σ +1.9919 B | 23 张｜15 胜｜0 大亏｜6 大赢｜Σ +2.1676 B |
| (0,50] | 15 张｜13 胜｜0 大亏｜1 大赢｜Σ +0.3119 B | 19 张｜12 胜｜1 大亏｜1 大赢｜Σ +0.2654 B |
| **≥50%（买点就是腿的最后一跳）** | **8 张｜3 胜｜5 大亏｜1 大赢｜Σ +0.0886+0.0039=+0.0925 B｜中位 −14.8%｜买后 60 秒内最低中位 −6.4%** | **14 张｜9 胜｜5 大亏｜1 大赢｜Σ +0.2030 B** |

- **断崖在 50%**：50% 以下的 35 张没有一张大亏；≥50% 的 8 张里 5 张大亏（相机 −17.3% / MOYNOK −17.5% / LPX20 −15.1% / BC −14.8% / Farkhat AIminov −11.6%），逐窗 w1003 4/6、w1102 1/1，w1019 没有这种买点也 0 大亏。56 张同形（≥50% 的 14 张 5 大亏）。
- **检验①大亏集中度**：8 张的组抓到 5/5 大亏——把该占比在样本内打乱 5000 次，同样大小的组平均只抓 0.93 张、抓到 ≥5 张的比例 <0.0002（按约 30 个候选规则粗算多重比较仍 <0.006）；56 张：14 张抓 5/6，期望 1.50，p≈0.001（×30≈0.03）。
- **检验②整组硬拦不省钱**：组内净额为正（含 Tuktakpotato +108.8%；56 张组内 9 胜），嵌套留一窗 p=0.34 / 0.35（留出窗被拦 Σ 为正）。静态代价：现行 43 → 35 张，**ROI 27.86% → 约 32.9%（+5pt），净额 −0.09 B**；56 张 → 42 张，ROI 约 23.5% → 29.0%，净额 −0.20 B。组内买后 60 秒内最高中位 +2.8%、组外 +9.6%——这类买点的上行也小。
- **对照**：腿内最大一跳距买点 <1s（买点就是那一跳）的 26 张里 7 张大赢、Σ +1.78 B——「买在跳涨那一笔上」本身不是问题；问题是**这一跳之前腿几乎没有涨幅**（整条腿的涨幅就是最后这一跳）。
- **状态=仅诊断、未立门**。候选形状：FP 显式激活臂（仅 unfired 激活、叠加式，与 rise_leg_absent 同款）——买入前最后 3 秒涨幅占当前上涨腿 ≥50% → 拒；需新增 FA 键（腿尾涨幅占比，`_trendCognitionFactors` 纯读）。⚠静态口径不等于引擎效果：臂拒后 fpRetry 会在后续 tick 重评，价格站住、那一跳滑出 3 秒窗后同一个信号会以相近价格买成（Tuktak 类赢家可能保住、亏损票以回落后的价格进场或不再买）；下一笔 tick 紧跟着来则仍在窗内、耗尽重试预算。**效果须引擎 A/B，等用户裁定是否落臂**。

**建议=不按「短 / 交易极少 / 量小」给这条臂加门**（未做任何代码 / 包改动）；「涨幅不平衡（买点是腿的最后一跳）」是另一个问题——大亏全在这里，是否立臂待用户裁定。反向候选留档待裁：「四种都不命中」的 24 张只贡献 +0.25 B 且含 3 张大亏——「只买差腿」样本内 ROI 27.86% → 约 57% 但净额少 10%，须引擎 A/B 才算数。

**T289 上涨腿「涨幅不平衡」臂 spike_end_entry：落码（未激活）+ 引擎对拍（2026-12-02，用户「『腿的涨幅有一半以上发生在买入前最后 3 秒』这就是我的涨幅不平衡的问题」→「好，继续」）**

*形状与依据*：见上方「未火低活跃度臂·上涨腿质量诊断·续」——执行交易的票里，买点前最后 3 秒完成的涨幅占整条上涨腿 ≥50%（整条腿的涨幅几乎就是买点前这一跳）的 8 张含全部 5 张大亏，<50% 的 35 张 0 张大亏；置换检验成立；整组硬拦静态不省钱（组内含 Tuktakpotato +108.8%）→ 须引擎 A/B。

*落码*（`40651be4`，**只落臂不激活**——T279 先例，任何类型的 policy 都未列它=恒算只展示不拦，主行为不变）：
- FA 新键 **`riseLegTailJumpSharePct`**：窗口=[链上末价点−3s, 末价点]（锚在末价点而不是 now——评估延迟 / 断流走钟不改读数；买入价=末价），取窗内最低价 m，占比=(末价−m)÷(末价−腿起点价)×100，夹 [0,100]。**窗内只有买点这一笔（前一笔在 3 秒以前=静默后的第一跳）→ 0**——现行大赢家 咆哮小猫 / 铁匠 / MAJOR / 中文房间 / 牢猫 都是这样买到的，不算「不平衡」；腿龄不足 3 秒 → 100；无上涨腿 / 腿无涨幅 → null。与 `riseConcentrationPct`（整条腿是不是一个 10 秒桶拉起来的，不分腿头腿尾）不是一回事。
- 因子门 **FP61 → FP62**：新臂 `spike_end_entry`「点位形态·买点是上涨腿的最后一跳」，判据 `riseLegTailJumpSharePct >= 50`（`SPIKE_END_ENTRY_MIN_SHARE_PCT`），ACTIVATION_ONLY；门键 48 → 49；信号页镜像 / FactorBuilder 透传 / 键集白名单同步。
- 单测：`_test_uptrend_cognition_factors` +O 段 9 条（事故形状 58.33 / 静默后第一跳=0 / 腿龄不足=100 / 窗内先跌后拉 / 锚在末价点 / 随机游走 300 条序列不变式 + 朴素实现对拍 / 探针·快照·源码口径）；`_test_fp_arm_add_mix` +F 段 7 条（真值表 / ★未激活恒只展示 / 叠加式·替换式激活 / 差集可撤 / 结构锁 / 与「一笔拉起」的区别）；FP 版本钉九件、门数断言同步。全量 320 个测试文件相对改动前零新增失败。

*引擎对拍*（69 票集合；对照=现行基线 `e69ddd7e`（主包 v91、臂关）；对拍臂=代码 `40651be4` + **182 工作树里未提交的注册表补丁**（unfired 的 `factorCheckArmActivate` 加 `spike_end_entry`，版本串标 PT112-AB / AB2），跑完已撤、工作树干净；四臂串行干净跑批，三条完整性检查全 0；臂一「复拍」= 补丁二首次没打上时的原样重跑，与臂一逐位相同=结果确定）：

| 臂 | 成交 | 净额 | ROI | 胜率 | 大亏（≤−10%） | Δ净额 / ΔROI |
|---|---|---|---|---|---|---|
| 对照（臂关）`e69ddd7e` | 43 | +2.3964 B | 27.86% | 29/43 | 5 | — |
| **臂一：仅 unfired 激活** `cb2b9c2c` | 39 | +2.3369 B | **29.96%** | 28/39（71.8%） | **2** | −0.0595 B / **+2.10pt** |
| 臂一复拍 `9cc6a830` | 39 | +2.3369 B | 29.96% | 28/39 | 2 | 同上 |
| 臂二：unfired + steady 都激活 `5c81963b` | 37 | +2.4082 B | 32.54% | 28/37（75.7%） | 0 | +0.0118 B / +4.68pt |

- **臂一逐票**（36 张与对照盈亏相同）：不再买 相机（−17.3%）/ BC（−14.8%）/ Farkhat AIminov（−11.6%）/ 币安剧场（+11.9%）；**Tuktakpotato 首拒后 62 秒被 steady 腿以高 32% 的价格买成，+108.8% → +50.8%（−0.116 B）**；LPX20 −15.1% → −18.2%；币安社区人生 +1.9% → +1.4%。
- **被拒信号的两条后续路径**（引擎日志「因子门拒买 | <票> spike_end_entry」9 次 / 8 张票）：① fpRetry 重评——重评按当刻因子**重新分类**，LPX20 首拒帧是 unfired（占比 60.13）、重评帧分类成 steady（其 policy 不含本臂）→ 买成（漏过去；买在重评帧、价格略高：−15.1% → −18.2%）；币安剧场 / 相机 重评仍被因子门拒（本臂 / crash_numeric），BC 重评过因子门后被前置活跃度门（act=low）拒 → 三张都不再买；币安社区人生 重评两帧后过门买成（+1.9% → +1.4%）。② 首拒后票继续走，被别的类型的腿买成——Tuktakpotato 62 秒后走 steady P19（占比 9.64）。MOYNOK（−17.5%）成交帧本来就是 steady 分类，臂一管不到。（**验收时按引擎日志 + 信号行逐票复核，更正首稿两处**：LPX20 不是「同一秒同一价格」——首拒帧价 5.5925e-6、重评帧买价 5.8014e-6；人生指南不是重评买成——首拒的 P1 信号在对照臂同样没过（后续门），36 分钟后同类型 P2 信号买成、两臂结果相同。另有 人生指南 / MAJOR / 中国功夫 三张的本臂终拒信号，在对照臂也都是被别的门拒掉的——拦不拦结果不变。）
- **臂二（量漏洞用）**：steady 也激活后 LPX20 / MOYNOK 不再买（大亏 0 张），其余与臂一相同。⚠臂二只在这个集合上验了「重评改道」这一条路——69 票集合里 steady 类型成交只有 2 张，**steady 自己的桶（三窗 260 张）没测**，不能据此给 steady 激活。
- ⚠证据性质：线（50%）与窗口（3 秒）是在这同一批成交票上定的，两个对拍臂都是**样本内**；样本外须新时间窗。

*现状与余留（落码当天的首稿，已被下条裁定取代）*：臂已落码未激活，主包 / 注册表现行行为不变（182 主树在 `6c601c16`，daily cron 22:30 会把 `40651be4` 的未激活臂拉过去，行为不变）。待用户裁定：① 是否给 unfired 激活（臂一：ROI +2.10pt、净额 −0.06 B、大亏 5 → 2）；② 要不要堵「重评改道成 steady」这条路（需先在 steady 自己的桶上测臂二，三窗）；③ 当日新增 3 条对拍实验行去留。

**T289 激活与验收（2026-12-02，用户「1. 激活； 2. 持续上涨臂 不在这里改，先不用动。」）**

*裁定*：① 给未火低活臂（`unfired_low_activity`）激活 `spike_end_entry`；② 持续上涨臂不动——steady / 弱庄 的 policy 不改，「首拒后重评改道成 steady」与「首拒后被 steady 腿买成」两条路都留着。

*落码*（`6705ae4f`，注册表 PT111 → **PT112**）：`unfired_low_activity` 的 `factorCheckArmActivate` = `['crowd_buy_in', 'rise_leg_absent', 'spike_end_entry']`（叠加式——常规臂链照常，另把三条显式激活臂的命中并入有效拦截集）；**steady / 弱庄 的替换式清单一字未动**（各 9 条，不含本臂）；判据与线值不变（`riseLegTailJumpSharePct >= 50`，FP62），主包不动（v91）。注册表 policy 是代码不是包——**不发版**：182 主树拿到这个提交后，新启动的实验即生效（重启旧实验同样按现行注册表跑）。单测：`_test_fp_arm_add_mix` F 段 7 → 12 条（激活面恰为 unfired / unfired 现行形状经引擎分派命中即拦 / steady·弱庄 清单与 PT111 逐字相同且命中放行 / 全注册表逐类型扫描——命中时拦的只有 unfired / 夹具与注册表对锁 / 版本与源码锁〔注册表源码里激活串恰出现一次〕），D1 全类型防线的命中面加上本臂；`_test_point_type_router`（148/148）与 `_test_reentry_leg` 版本钉同步；全量 320 个测试文件相对改动前零新增失败（26 个既有失败与改动前同一批）。

*验收*（182 工作树 `6705ae4f`，提交原样、无补丁；闸门=HEAD 硬断言 + 工作树内打印 PT112 / FP62 / 49 门 / unfired 清单 / steady 不含 + 8 件回归单测全绿；串行单跑；69 票集合 `t281-unfired69`，主包 v91；实验 **`c3cbd28e`**）：**39 票 / 净额 +2.3369 B / ROI 29.96% / 胜率 28/39（71.8%）**，用时 69s，三条完整性检查 0 / 0 / 0，引擎日志版本串 PT112 · FP62。**与对拍臂一 `cb2b9c2c` 逐票盈亏全部相同**（39 票 Δ 全 0；6 票只是同刻卖信号行的落库顺序不同）；对臂关对照 `e69ddd7e`：43 → 39 票、ROI 27.86% → 29.96%（+2.10pt）、净额 −0.0595 B、大亏 5 → 2。

*逐票归因*（引擎日志 + 信号行；红线 16——新臂「拦了多少、拦的是谁」逐票对上）：引擎日志「因子门拒买 | <票> spike_end_entry」9 次 / 8 张票，全是**首帧拒**。去向四类——

| 去向 | 票 | 首拒后 | 结果变化 |
|---|---|---|---|
| 重评被别的门拒 → 不再买 | 相机（67.55%）→ crash_numeric；BC（50.52%）→ 前置活跃度门 act=low | 重评之后都没买成 | −17.3% / −14.8% 两张亏损不再发生（+0.0346 / +0.0296 B） |
| 重评仍被本臂拒 → 不再买 | 币安剧场（81.65%） | 重评帧占比仍 ≥50 | +11.9% 的盈利不再发生（−0.0237 B） |
| 无重评（预算内腿条件翻假）→ 不再买 | Farkhat AIminov（50.48%） | — | −11.6% 不再发生（+0.0233 B） |
| 首拒后换了帧 / 换了信号买成 | Tuktakpotato（50.99%）→ 62 秒后 steady P19；LPX20（重评帧改道 steady）；币安社区人生（腿龄 1.2 秒=100 → 两帧重评后过门） | 买价变高 | +108.8% → +50.8%（−0.1161 B）；−15.1% → −18.2%（−0.0061 B）；+1.9% → +1.4%（−0.0011 B） |
| 本臂终拒、但对照臂同一信号也没买成 | 人生指南（99.54%）/ MAJOR（50.41%）/ 中国功夫（93.74%） | 同类型后续信号照常买成 | 无（两臂相同） |

另有 3 行「命中·未激活」只展示：MOYNOK / 哥哥 的成交帧与 LPX20 的重评帧，分类都是 steady——按裁定不拦。

*观察*：腿龄不足 3 秒的买点占比记 100（整条腿都在窗口里）→ 同样被拦——币安社区人生即此（腿龄 1.2 秒首拒、约 10 秒后买贵 0.5%）；本集合里这类买点只有这一张。

*余留*：① ⚠证据仍是**样本内**（线 50% / 窗 3 秒在这批成交票上定的；对拍与验收都是同一个 69 票集合），样本外须新时间窗；② **unfired 69 票集合的现行基线自 PT112 起 = `c3cbd28e`**（39 票 / +2.3369 B / 29.96%）；`e69ddd7e` 只是「臂关」的历史对照（同一实验行重启会按现行注册表跑出臂开的结果）；③ 542 集合与三窗的 PT112 全量基线未跑（等用户指示）；④ 实验行去留待裁：`cb2b9c2c` / `9cc6a830`（臂一与复拍）/ `5c81963b`（臂二，现行为里不存在）/ `c3cbd28e`（验收=现行基线）；⑤ 182 主树已带闸门快进到 `35e78a64`（含 `6705ae4f`，11:59 CST）；本地 3010 web 未重启（信号页的注册表接口仍是旧表）。

**持续上涨臂·「高而短的上涨腿」诊断（2026-12-02，用户看 w1102 实验 `a47a80a9` 票 Moonbix `0xdf4059f6d5d8ba29e98f7c9e0e07daa474677777`（持续上涨 P19）——「感觉点位不好，上涨腿，高而且短。能不能把高而短的情况找出来，看看效果」+ 定义澄清「高是指上涨腿本身的起点，就已经涨幅比较大」+「如果是从底部，一个比较小的涨幅上来，我认为没问题」；只读分析零改动；工具 `scripts/tmp-tallshort-extract.cjs`（182 抽取，只读零写库）+ `tmp-tallshort-analyze.cjs`（本地复算 A~J 段），输出留档 `logs/tallshort-study-20261202/`；快照 `data/type-study/tallshort/exec-{43227afc,ced31084,a47a80a9}.json.gz`）**

*口径*：高 = 买点所在上涨腿的**起点**相对首价（发行价）已有的涨幅 = FA 既有键 `riseLegStartVsFirstPct`；短 = 腿龄 `riseLegSec`。样本 = 三窗基线（主包 v88：w1003 `43227afc` / w1019 `ced31084` / w1102 `a47a80a9`）**执行交易的票** 402 张（每票恰一条成交买信号；Σ +13.5416 B / ROI 16.84% / 胜 221），其中持续上涨 260 张（Σ +8.0702 B / ROI 15.52% / 胜 129；256 张买点在上涨腿里、4 张无腿）。原料 = 成交买信号 fire 时刻 `trendFactors` + 票级盈亏（trades）。案源 Moonbix：腿起点 +19.9%（持续上涨腿里 86 分位）、腿龄 40.2s（14 分位）、腿幅 10.11%（2 分位）→ −27.7%（下跌止损 A 地板，持有 56s）。⚠首稿按字面把「高」当成腿幅（`riseLegAmplPct`）——Moonbix 腿幅在 2 分位、按腿幅切「高而短」并不差（中位切分 58 张 Σ +2.85 B，三窗皆正），用户澄清后改按腿起点重量。

*结论（三条）*：

1. **「高而短」确实低胜率，但整组硬拦不省钱**。持续上涨里「起点 ≥+10% ∧ 腿龄 <45s」20 张——7 胜（35%）、中位 −15.0%、大亏 12 / 大赢 3（折叠桌 +159.1% / TEMIR +79.1% / .ai +60.7%）、Σ **+0.1765 B**；静态拦掉 ROI 15.52% → 16.45%（+0.93pt）但净额 −0.18 B，逐窗 −0.03 / +0.32 / −0.11 B。大亏集中度成立（12/20=60% vs 全样本 30%，超几何 p=0.003），胜率差不显著（35% vs 51%，Fisher p=0.24）。「高 × 短」规则族（起点 8 档 × 腿龄 5 档共 40 条）嵌套留一窗：三折选出的规则各不相同（起点≥5∧<30 / ≥15∧<45 / ≥20∧<30），留出窗被拦 Σ 合计 **+0.3127 B（拦掉的是赚钱票）**；随机假世界 p=0.057。收窄到「起点 ≥+15% ∧ 腿龄 <30s」9 张 2 胜 Σ −0.2454 B（0 大赢 / 7 大亏，三窗皆负）——但这时起作用的已经是「短」（见 3）。
2. **「高」本身不是问题**：腿起点与收益的秩相关 −0.01（三窗 −0.06 / +0.04 / +0.03）；「起点 ≥+10% ∧ 腿龄 ≥45s」47 张 49% 胜、Σ +2.3398 B、ROI +24.9%（高于类型均值 15.5%）；起点最高一档（≥+20%，不限腿龄）ROI +28.0%。
3. **稳定差的是「腿太短（<30s）」，且不管起点高不高**。持续上涨腿龄 <30s（含 4 张无腿）27 张——6 胜（22%）、中位 −15.2%、大亏 18 / 大赢 1、Σ **−0.4729 B**，逐窗 −0.1453（16 张）/ −0.1570（6）/ −0.1706（5）三窗皆负；Fisher 胜率 p=0.004、大亏集中度 p<0.001、随机假世界 p<0.001、嵌套留一窗三折都选出同一条线。静态：持续上涨 ROI 15.52% → 18.33%（+2.81pt）、净额 +0.47 B。<35s 同形（34 张 Σ −0.4853 B，三窗皆负）；30~35s 是过渡带（7 张 3 胜 Σ −0.0124 B）、35~40s 起转正（5 张 3 胜 3 大赢 Σ +1.2938 B）。⚠只限持续上涨：未火低活 <30s 23 张 48% 胜 Σ +0.0973 B、疑似弱庄没有 <45s 的腿、信念坑 9 张（8 张无腿、1 张 7 秒腿）78% 胜。

*「从底部、较小涨幅上来没问题」——数据支持，只有一个例外*：底部（起点 <+10%）∧ 小幅（腿幅 <20%）17 张 53% 胜、中位 +0.2%、Σ +0.3143 B、大亏 2 ✓；底部 ∧ 大幅 ∧ 腿龄 ≥30s 164 张 54% 胜 Σ +5.5894 B ✓（其中 30~45s 的 10 张含 김현식 +558.4% / 梗 +206.9%，Σ +1.5307 B）。**例外 = 底部 ∧ 腿龄 <30s：10 张 2 胜、Σ −0.1816 B、大亏 7**——从底部起来的腿只要还没到 30 秒同样差。

| 持续上涨（买点在上涨腿里的 256 张） | 腿龄 <30s | 腿龄 ≥30s |
|---|---|---|
| 高（腿起点 ≥+10%） | 13 张｜4 胜（31%）｜Σ −0.1413 B | 54 张｜26 胜（48%）｜Σ +2.6575 B｜ROI +24.6% |
| 底部（腿起点 <+10%） | 10 张｜2 胜（20%）｜Σ −0.1816 B | 179 张｜97 胜（54%）｜Σ +5.8856 B｜ROI +16.4% |

二维网格（行=腿起点相对首价，列=腿龄；格内 票数｜胜率｜Σ PnL B｜大赢/大亏；持续上涨 256 张）：

| 起点＼腿龄 | <30s | 30~45s | 45~60s | 60~90s | ≥90s |
|---|---|---|---|---|---|
| <5% | 5｜20%｜−0.1119｜0/4 | 10｜50%｜+0.4278｜2/3 | 8｜25%｜+0.0419｜2/4 | 47｜43%｜+1.6243｜9/16 | 94｜57%｜+1.9261｜11/18 |
| 5~10% | 5｜20%｜−0.0697｜0/3 | 2｜50%｜+1.0983｜1/0 | 2｜100%｜+0.3095｜1/0 | 2｜100%｜+0.1139｜1/0 | 14｜79%｜+0.3436｜1/1 |
| 10~15% | 4｜50%｜+0.1041｜1/1 | 2｜0%｜−0.0721｜0/2 | 3｜33%｜−0.0338｜0/1 | 6｜67%｜+0.3777｜1/2 | 6｜33%｜−0.0710｜0/3 |
| 15~20% | 1｜100%｜+0.0003｜0/0 | 2｜50%｜+0.2628｜1/1 | 2｜50%｜−0.0157｜0/1 | 2｜50%｜−0.0160｜0/1 | 4｜25%｜+0.0191｜1/1 |
| ≥20% | 8｜13%｜−0.2457｜0/7 | 3｜67%｜+0.1270｜1/1 | 5｜60%｜+0.4180｜1/0 | 10｜50%｜+1.0268｜3/2 | 9｜56%｜+0.6347｜2/2 |
| 合计 | 26%｜−0.3229 | 47%｜+1.8438 | 45%｜+0.7200 | 48%｜+3.1267 | 57%｜+2.8524 |

- 案源所在的「30~45s」一列合计 19 张 9 胜 Σ +1.8438 B；其中起点高的 7 张 3 胜 Σ +0.3177 B。**折叠桌 `0x9f2b80…7777`（w1019：起点 +15% / 43s / 腿幅 11% / 票龄 107s → +159.1%）与 Moonbix（+20% / 40s / 10% / 135s → −27.7%）形状几乎相同、结果相反**——这个形状决定的是低胜率，不是必然亏损。
- 「高而短」20 张的买后路径：60 秒内曾 ≤−10% 的 10/20（50%）vs 其余 236 张的 44（19%）；首次 −10% 用时中位 53s vs 205s；5 分钟内曾 ≥+20% 的 9/20（45%）vs 110/236（47%）——两个方向都更剧烈；离场 下跌止损 A 9 / A 地板 6 / 断流 3 / 捆绑拉盘 2。
- 腿起点改按地板价（`currentVsLaunchPct` 的锚，由现价较地板涨幅与腿幅反推）再切一次，结论同：<30s 一列五行四行为负（−0.13 / −0.13 / +0.09 / −0.15 / −0.01）；30~45s 一列四行为正、30~40% 行 3 张 −0.05 B。
- 短腿集中在年轻票（<30s 的 27 张里 20 张票龄 <120s），但年长票的短腿同样差（票龄 ≥180s 的 5 张 2 胜 Σ −0.0244 B；票龄 <120s ∧ 腿龄 <30s 20 张 4 胜 Σ −0.4026 B）——按票龄拦会连带砍掉年轻票的其它利润（票龄 <120s 共 96 张 Σ +2.8214 B）。
- 全部类型合看同向：「起点 ≥+10% ∧ 腿龄 <45s」23 张 10 胜 Σ +0.4424 B；「≥+20% ∧ <45s」11 张 3 胜 Σ −0.1187 B；全部类型的「腿龄 <30s」61 张 Σ +0.2720 B（未火低活的短腿是正的）。

*候选（未落、等用户裁定）*：持续上涨类型「腿龄 <30s 不买」。落法=FP 显式激活臂（如 `rise_leg_too_short`，判据 `riseLegSec < 30`），仅 steady 的 `factorCheckArmActivate` 列出（替换式，与 late_reheat / crowd_buy_in 同款）——触发是触发、过滤是过滤。静态≈引擎的依据：P19 `signalGate.fpRetry: 0`、`maxTriggers: 1`，门拒即终态不再重评（差异只剩「别的腿稍后接棒」）。另一种落法=把 P19 条件里的 `riseLegSec >= 15` 抬到 `>= 30`（等腿长到 30 秒再触发=延迟进场，不是不买；静态算不出来，须引擎对拍）。**效果须引擎 A/B；本条仅诊断，未做任何代码 / 包 / 注册表改动。**

*两种落法的区别（分析脚本 K / L 段粗估）*：「等腿长到 30 秒再买」（把 P19 条件 `riseLegSec >= 15` 抬到 `>= 30`）大概率≈原地不动——23 张短腿票里 22 张的腿活到了 30 秒（腿起点后 30 秒内没有较运行最高价回落 ≥5% 的可靠价），30 秒处价格较原买价 −3.9%~+6.0%、中位持平，延迟后还是同一笔交易；只有 TEMIR（+79.1%）的腿在 21 秒断过。**有效的是「拦掉」，不是「等一等」**。旁支：腿龄 ≥30s 且新一波拉升刚开始（`surgeStartSec < 15`）的 40 张 50% 胜、Σ +3.0991 B、ROI +38.7%（腿龄 30~45s 的 4 张含 김현식 / 梗 / 折叠桌三张大赢）；腿龄 <30s 的 23 张里 19 张 `surgeStartSec` 也在 15~30s；「腿龄被断流撑长」（腿龄 ≥30s 但 `surgeStartSec < 30s`）的 64 张 45% 胜、Σ +3.3435 B——差的是「腿起点距今不足 30 秒」，不是「拉升刚发生不久」。

*续·腿起点高度 × 腿幅（2026-12-02 用户「『腿起点高度 × 腿幅』也可以看看」；分析脚本 M 段）*：两维强负相关（腿龄分层内秩相关 −0.57~−0.74——腿的终点被类型判据钉在 +30~70% 区间：起点高的腿只能再涨一点、从底部起的腿必须涨得多才进得来）。3×3（行=腿起点 <5% / 5~15% / ≥15%，列=腿幅 <15% / 15~25% / ≥25%；票数｜胜率｜Σ PnL B｜大赢/大亏）：底部行 4｜50%｜+0.05｜1/1 ／ 22｜23%｜+0.02｜1/6 ／ 138｜54%｜+3.84｜22/38；中段行 4｜50%｜+0.00｜0/2 ／ 24｜54%｜+0.52｜2/6 ／ 18｜61%｜+1.58｜4/5；高起点行 17｜47%｜+1.62｜6/6 ／ 22｜36%｜−0.18｜1/9 ／ 7｜71%｜+0.76｜2/1。**九格里唯一 Σ 为负的=「起点 ≥+15% ∧ 腿幅 15~25%」22 张（8 胜、大亏 9、三窗皆负 −0.06 / −0.07 / −0.05）——其中腿龄 <30s 的 6 张 Σ −0.1826 B，腿龄 ≥30s 的 16 张 Σ +0.0042 B（7 胜）：负的全部来自短腿**。「高起点 ∧ 小腿幅（<15%）」17 张 47% 胜 Σ +1.62 B（6 张大赢：折叠桌 / .ai 等）= 高起点腿里大赢的来源，拦掉 ROI −2.0~−2.3pt。列看：腿幅 15~25% 一列 68 张 38% 胜 Σ +0.36 B 最弱（打平），利润在两端（<15% 25 张 +1.68 B、≥25% 163 张 +6.18 B）；腿幅与收益秩相关 +0.05（三窗 −0.01 / +0.01 / +0.18）、腿起点 −0.01——两维都不单调。(起点 × 幅) 规则静态无一省钱（被拦 Σ +0.27~+1.93 B）。

*续二·「高」阈值上扫（2026-12-02 用户「riseLegStartVsFirstPct 10% 我直观感觉，不算高了，你试过更高阈值吗」；分析脚本 N 段）*：①「高 ∧ 腿龄<30s」被拦净额随阈值：≥+10% 13 张 −0.1413 B（w1003 −0.003）→ **≥+15% 9 张 2 胜、0 大赢 / 7 大亏、−0.2454 B → ≥+20% 8 张 1 胜、−0.2457 B**（三窗皆负 −0.107 / −0.081 / −0.057）→ ≥+25% 7 张 −0.1871 → ≥+30% 6 张 −0.1527 → ≥+35% 5 张 −0.1050；阈值抬高只是把底部短腿移出组、省的钱变少（不带「高」的腿龄<30s 共 27 张 −0.4729 B；其中起点 <+20% 的 19 张 5 胜 Σ −0.2272 B，三窗皆负 −0.038 / −0.076 / −0.113）。②「高 ∧ 腿龄<45s」：≥+10% +0.1765 / ≥+15% +0.1444（折叠桌在 +15% 档）→ ≥+20% 11 张 3 胜 −0.1187 B（w1019 +0.04）→ ≥+25% −0.0600 → ≥+30% 9 张 −0.0256 → ≥+35% 6 张 1 胜 −0.1361 B（三窗皆负）。③「高」不限腿龄：≥+5% ~ ≥+25% 都高于类型均值（ROI +18.8%~+28.8%，净额 +1.6~+4.3 B）；**≥+30% 起转差：17 张 6 胜（35%）Σ +0.2932 B、ROI +8.6%、中位 −11%（+0.31 / −0.03 / +0.02）；≥+35% 10 张 3 胜 Σ −0.1321 B（0 大赢 / 6 大亏；−0.06 / −0.09 / +0.02）**——持续上涨腿里起点 ≥+30% 的只占 7%、≥+35% 占 4%，样本太小只能留档。④基准换成「腿起点较地板价（最低价）」同向：「高 ∧ <30s」≥+25% 8 张 1 胜 −0.2457 B（三窗皆负）；「高 ∧ <45s」≥+30% 10 张 3 胜 −0.0810 B（w1019 +0.04）；「高」不限腿龄各阈值都为正（≥+30% 30 张 +0.98 B）。⑤短腿内部按起点分档不单调（腿龄<30s：<5% 5 张 −0.11 / 5~10% 5 张 −0.07 / 10~15% 4 张 +0.10 / 15~20% 1 张 0 / 20~30% 2 张 −0.09 / ≥30% 6 张 −0.15）。

## T290 涨幅聚焦度·终点切 riseConcentrationEndPct：FA 新观察键（只落键、未进任何腿 / 门）+ 时间集中度门固定桶相位漏洞的量化 + 持续上涨桶三窗静态粗筛（2026-12-02 用户「用两种算法，一种从腿起点算，一种从腿终点算，两个结合着用，算法应该更加 solid 一些」→「从腿终点算，可以再加一个因子试试」）

*案源*：김마니 `0xaea8666d…7777`（w1102 实验 `a47a80a9`，持续上涨 P19 首买 @14:51:49.200，价 6.2988e-9，−27.95% 由下跌止损 A 地板臂清仓）。用户看信号页问「数轮涨幅的聚焦程度应该很高吧，10 秒应该覆盖涨幅的绝大部份」→ **量化成立**：全票 34 笔可靠价两轮上涨——开盘同块 3 钱包各 0.1645B 拉完 +19.2%（0 秒）；低点 `4.1908`（14:51:07 一笔卖单）后**断流 33 秒**、9.2 秒内 8 钱包 8 笔买入 1.16B 拉完 **+50.3%**（头 2 秒 4 笔到 68% → 1 秒后秒倒 −9.7% → 停 4 秒 → 3 笔到 78% → 最后一笔 0.1974B +20.2% 到顶 = 买点）。买点后 1 秒首笔卖单，8 个拉升钱包最晚 +149 秒全部卖出。

*为什么 T252 时间集中度尾门（`riseConcentrationPct < 85`）没拦*——键的口径是**固定桶**：自腿起点起每 10 秒切一桶，取最大桶涨幅 ÷ 腿幅。
- 腿起点 = 断流前最后一笔卖单。桶边界落在拉升开始后第 7 秒，把 9.2 秒的一波流切成 39.2% + 8.0% 两桶 → 最大桶占比 **77.83** <85 放行。同一条腿按「任意 10 秒窗」算是 **100%**。
- 逐 tick 看：买点前一秒（+102s）起点切 97.51（本会被拦）→ 最后一跳落进**新桶**：分子不变、腿幅 40.15% → 50.30%，占比摊到 77.83 才放行。
- **相位反证**（单测 P2，同一波流只改「腿起点后的断流时长」1~59 秒）：起点切读数在 58.33~100 之间摆，59 个相位里只有 6 个（d ≡ 1 mod 10，整段落在一个桶里）≥85——本形状 90% 的桶相位漏网。`riseLegSec >= 15` 同理：42.2 秒腿龄里真实拉升只有 9.2 秒（`surgeStartSec`），该键只在 `riseLegSec < 15` 的 OR 臂里才被看。
- 与 T289「涨幅不平衡」（末 3 秒占比 `riseLegTailJumpSharePct`）的关系：本票末 3 秒占比 31.97（<50 不命中）——两个口径抓不同形状（末 3 秒抓「最后一跳」，10 秒覆盖抓「整条腿是一波流」）。

*落码*（只落键不进门——没有任何腿 / 注册表判据 / 门引用它，现行买卖零行为变化）：
- FA 新键 **`riseConcentrationEndPct`**：`_trendCognitionFactors` ③'——与③同口径的镜像，桶从**链上末价点往回**切（桶 k=[末价点−(k+1)W, 末价点−kW)，越过腿起点的那一桶半窗截断、桶起价=腿起点时刻现价），桶涨幅=(桶末现价/桶起现价−1)×100，现价=≤该时刻的最近一笔；节点现价二分取（成本 ≈ 桶数 × log n，③是桶数 × n）。锚=末价点 `lastP.ts` 不是 now；null / 出值条件与③逐项相同（无上涨腿 / 腿幅 <5 / 腿龄 0）。性质：① ≤10 秒且贴着买点的一波流恒 100（最后一个桶恒对齐末价点）；② 腿长恰为 10 秒整数倍时两键相等（节点集合相同）；③ 两键各是一个相位采样，取大仍 ≤ 滑动窗上界（任意 ≤10 秒窗内自最低现价到窗末的涨幅 ÷ 腿幅——两键的每个桶都是它的一个候选窗）。
- FactorBuilder 快照透传 / 键集白名单登记 / 信号快照 `trendFactors` 自动带。
- 单测 `_test_uptrend_cognition_factors` +P 段 10 条：null 条件逐项同③ / ★事故形状（真实 34 笔链上真序转写：起点切 77.83 = 引擎信号快照值、终点切 100；+102s 帧 97.51）/ ★事故现场反证（59 相位）/ 镜像对称（确定性 2 例 + 整数秒随机 300 条）/ 互补的另一面（一波流在腿头：起点切 97.56、终点切 48.78）/ 随机游走 300 条与朴素镜像逐位对拍 + 滑动窗上界 / 锚在末价点 / 探针·快照·源码口径。

*静态粗筛*（工具 `scripts/tmp-t290-end-conc-study.cjs`；样本 = 三窗 T280g 基线 `43227afc` / `ced31084` / `a47a80a9`〔主包 v88〕steady 类型**执行交易** 317 票，全部由 P19 成交；fire 帧按引擎同款 detectSwings 复刻腿起点，起点切朴素实现与信号快照值 317 票比对不一致 1 票）：

| 读数 | 票 | Σ PnL | ROI | 胜率 | 大亏 ≤−10% | 大赢 ≥+50% |
|---|---|---|---|---|---|---|
| steady 全部 | 317 | +10.2014 B | 16.09% | 54.3% | 82 | 31 |
| 终点切 <85（新门留下） | 297 | +9.1566 B | 15.42% | 54.9% | 76 | 28 |
| **终点切 ≥85（新门会拦）** | **20** | **+1.0449 B** | **26.12%** | 45.0% | 6 | 3（全 ≥+150%） |
| 两键都 <85 但滑动窗 ≥85（两键仍漏） | 6 | +0.1069 B | 8.91% | 33.3% | 3 | 1 |
| 滑动窗 ≥85（全相位口径） | 26 | +1.1518 B | 22.15% | 42.3% | 9 | 4 |

- 终点切分布：<50 200 票 / 50~70 71 / 70~85 26 / 85~<100 5 / =100 15。现行起点切 <85 的 317 票里，**26 张（8.2%）其实是「10 秒一波流贴着买点」**——此前读数全在 85 以下。
- **新门会拦的 20 张逐票**：6 张大亏（김마니 −28.0% / 빵쏭 −23.1% / FELIX −18.4% / 金额AI −16.6% / KUMAIYK −16.0% / 阿尔泰 −10.5%）+ 5 张小亏 + 6 张小赢 + **3 张大赢**（宝宝咪 +209.2% / 梗 +206.9% / 折叠桌 +159.1%，Σ +1.1502 B）；**去掉 3 张大赢，其余 17 张 Σ −0.1053 B**。vs 全样本：≥+150% 占 15% 对 4.4%，大亏率 30% 对 25.9%，胜率 45% 对 54.3%——**低胜率、长右尾的偏态形状，整组硬拦 = 放弃右尾**：静态拦掉 ROI 16.09% → 15.42%（−0.67pt）、净额 −1.04 B。
- 与另一条线「持续上涨·腿龄 <30s」候选的重叠：20 张里腿龄 <30s 的只有 4 张（빵쏭 / KUMAIYK / 加密货币首富 / Taz，Σ −0.0954 B，无大赢）；腿龄 ≥30s 的 16 张 Σ +1.1403 B（3 张大赢 +1.1502 B、其余 13 张 −0.0099 B）。腿龄被断流撑长是常态：316 张可比票里 61% 腿龄 − 拉升时长 ≥10 秒，中位腿龄 94.2 秒 / 中位拉升 60.2 秒。
- 线索（样本太小不下结论）：3 张大赢里 2 张腿幅 <15%（折叠桌 11.38% / 宝宝咪 13.2%），6 张大亏腿幅全部 >19%；「终点切 ≥85 ∧ 腿幅 <15%」3 张全赢 Σ +0.7323 B。
- ⚠静态直接账只是粗筛：P19 尾门是腿条件，不满足 = 不触发，之后条件再满足仍可触发（换点 / 路径连锁看不见）；T252 当时线扫 −3.08% 的桶引擎 A/B 后仍为正贡献（Δ+0.3122 B）。**本键作硬门静态方向为负，引擎 A/B 未跑、等用户裁定。**

*读法与余留*：
- 「涨幅集中」本身不决定盈亏：T252 拦掉的「≥85」是紧贴**腿起点**的一波流（之后还有缓涨 / 横盘再买）；本键抓到的「贴着买点的一波流」是另一种形状——胜率低、大亏多，但右尾长。两键互补（一波流在腿头 → 起点切高、终点切低；在腿尾 → 反之；在腿中段两边都可能切在中间），**各管一端、都不是全相位上的确界**；要彻底去掉相位依赖须换「任意 10 秒窗」口径（本键的滑动窗上界，三窗静态：26 张 +1.1518 B / 22.15%，同样是正的）。
- 现状：`riseConcentrationEndPct` 恒算、落信号快照，只观察不拦。待用户裁定：① 是否起引擎 A/B（对拍包 = P19 尾门追加 `AND (riseConcentrationEndPct < 85 OR riseConcentrationEndPct IS NULL)`，与注册表判据同步）；② 是否只作观察键。
- ★取数坑：`/api/ticks` 按 block_time 排序，**同秒（同块）多笔不保证链上真序**（本票同块三笔买被排成 6.60 / 5.88 / 6.23，直接喂 zigzag 会切出假摆点）——tick 级分析一律按 `(block_number, log_index)` 取序。案源复核工具 `scripts/tmp-t290-case-check.cjs <ticks-chain.json>`（本地单票读取落盘后喂真实 FA，在买点时刻读两键）。
- **阈值扫描**（用户「可以把阈值再极端一些，90/95/100 试试」；同一静态样本，`tmp-t290-end-conc-study.cjs` 阈值扫描段）：

| 线（终点切 ≥ 线） | 拦 | 被拦组 Σ PnL | ROI | 胜 | 大亏 | ≥+150% | 去掉 ≥+150% 后 | 留下组 ROI（全体 16.09%） | 逐窗 w1003 / w1019 / w1102 |
|---|---|---|---|---|---|---|---|---|---|
| 85 | 20 | +1.0449 B | 26.12% | 9 | 6 | 3 | 17 张 −0.1053 B | 15.42% | +0.4758 / +0.2238 / +0.3453 |
| 90 | 18 | +1.0395 B | 28.88% | 7 | 6 | 3 | 15 张 −0.1107 B | 15.32% | +0.4755 / +0.2238 / +0.3402 |
| 95 | 18 | 同 90 | | | | | | | |
| 100 | 15 | +1.0543 B | 35.14% | 6 | 5 | 3 | 12 张 −0.0959 B | 15.14% | +0.4879 / +0.2262 / +0.3402 |

  - 85 ≤ x < 100 只有 5 张（Taz 86.14 +0.1% / FlapCALL 88.88 +2.5% / 八嘎狗 95.84 −1.2% / 金额AI 98.84 −16.6% / 佛修狗 99.47 +10.4%）——90 与 95 之间没有票，两线相同。
  - **线越高被拦组 ROI 越高**：3 张 ≥+150% 的大赢全在 =100 这一档（一波流最纯粹）；每条线三窗都为正（各靠一张大赢）；主体 12~17 张合计 −0.10 B 左右、不随线变化；留下组 ROI 在每条线上都低于全体。没有任何一条线让该形状成为负桶。bootstrap（按票有放回 10000 次）被拦组净额 >0 的比例 96.4%~96.9%（样本内）。
  - 滑动窗口径同向：≥85 26 张 +1.1518 B / 22.15%；≥90 22 张 +1.1335 / 25.76%；≥95 19 张 +1.1977 / 31.52%；≥100 11 张 +0.3862 / 17.55%（w1003 +0.4879 / w1019 −0.0458 / w1102 −0.0559；bootstrap 78.0%——只剩宝宝咪一张大赢）。
  - 结论不变：阈值决定不了盈亏方向，只决定被拦组里大赢的权重。
- **用户裁定（2026-12-02）**：「好的明白了，那就不落门，迭代到这里」——`riseConcentrationEndPct` 保留为观察键（恒算、落信号快照），不起引擎 A/B、不进任何腿 / 注册表判据 / 门，主包不动；本案收口。
- **追问（2026-12-02 用户「之前的『涨幅不均衡检测』从腿开头算……现在从尾巴算，发现靠近尾巴涨幅大反而好，但是之前的算法是不是有可能误伤『涨幅靠近尾巴』的好票」）——T252 起点切尾门对贴买点一波流的误伤概率（相位重放）**：思想实验 = 同一波流形状只把「腿起点后的断流时长」换成 1~59 秒（桶相位转一圈），数起点切 ≥85 的相位占比（`tmp-t290-end-conc-study.cjs` 相位重放段；自检：d=真实断流时长时读数回等于信号快照——26 张 26 张一致、对照 145 张一致）。
  - 贴买点一波流（滑动窗 ≥85）26 张：被拦相位占比平均 **35.9%**（逐张 10%~92%：三张 ≥+150% 大赢 20% / 51% / 51%，김마니 10%，怡帅 92%，加密货币首富 / KUMAIYK 71%）；按概率加权，被拦部分 Σ **+0.4913 B**（≥+150% 三张 −0.4572 B 损失、大亏 9 张 +0.0900 B 少亏、其余 −0.1241 B）。
  - 对照：其余形状 291 张被拦相位 **0%**——T252 实际只作用于「10 秒一波流」这一种形状，且不分腿头 / 腿尾。
  - 历史：T252 上线 A/B（bt-v349 → bt-v350）被砍 16 张 = 5 正碎肉 +0.099 B（最大 +0.040）+ 3 零 + 8 负 −0.381 B，线扫预告的 +0.313 那张被换点消化——当时未见大赢被误伤（集合通道样本；A/B 只看得到「最终没买成」的差异，看不到被拦后换点的全部影响）。⚠三个实验行 2026-12-02 查已不在库，无法回看当年被拦的贴尾巴票；腿条件不满足不落信号行，现行三窗下被拦的同类票也只能靠对照臂看。
  - 结论：**会误伤**——现行门约拦掉三分之一强的贴买点一波流（好坏一起拦）。要确认 / 修 = 对拍包 P19 尾门加放行臂 `OR riseConcentrationEndPct >= 85`（贴尾巴的一波流不受起点切门管；注册表判据同步）跑引擎 A/B；**等用户裁定**。
- **引擎对照（2026-12-02 用户「可以，起吧」；三窗两臂，现行代码 PT113 + 主包 v91）**：基线臂 = main `5c3e5a16` + 主包 v91；对拍臂 = 同一提交 + 注册表放行臂的 182 本地提交（工作树 `richer-js-t290ab` @ `3056b436`：steady / 弱庄 两条类型判据尾门同步加 `OR riseConcentrationEndPct >= 85`，版本串 PT113-AB290）+ 对拍包 `t290-ab-endpass` v1（`c6784b94`，= 主包 v91 仅改 P19 尾门）。两臂其余配置逐字相同（点位类型 = 现行缺省激活 minus 未正式发布的做市类型）；走时间窗全量（集合通道的成员只有成交票，测不到被拦的票）；六臂串行，闸门逐臂断言 HEAD / 已跟踪文件干净 / 判据与版本串 / 因子键，启动 90 秒核对回测引擎标记与版本串。工具 `scripts/t290-serial-run.sh`、`tmp-t290-ab-patch.cjs`、`tmp-t290-ab-pack.cjs`、`tmp-t290-ab-compare.cjs`。

| 窗口 | 基线（票 / 净额 / ROI / 胜率） | 对拍（放行臂） | Δ（对拍 − 基线） |
|---|---|---|---|
| w1003 | 146 / +7.8581 B / 26.91% / 60.3% | 146 / +7.8848 B / 27.00% / 61.0% | 0 票 / +0.0268 B / +0.09pt |
| w1019 | 98 / +4.5800 B / 23.37% / 55.1% | 99 / +4.5863 B / 23.16% / 55.6% | +1 / +0.0063 B / −0.21pt |
| w1102 | 100 / +2.4867 B / 12.43% / 60.0% | 102 / +2.4516 B / 12.02% / 57.8% | +2 / −0.0350 B / −0.41pt |
| **合计** | **344 / +14.9247 B / 21.69% / 胜 202（大亏 69 · 大赢 42）** | **347 / +14.9227 B / 21.50% / 胜 203（大亏 70 · 大赢 42）** | **+3 / −0.0019 B / −0.19pt** |

  - **打平**。两边都成交且买点 / 盈亏 / 卖腿序列完全相同的 336 张；有差异 12 张，拆开是三股方向相反的力（全部是持续上涨类型）：
    ① **买点提前 6 张，全部变好，Σ +0.0941 B**——基线本来就会买到的票，对拍臂在放行帧早 4~48 秒买到：共进 早 48s（+106.7% → +122.3%，+0.0313 B）/ 梗 早 4s（+200.9% → +215.8%，+0.0298 B）/ 地球online 早 15s（−2.2% → +4.6%，+0.0137 B）/ 超牛 早 5s（+21.4% → +25.4%）/ FELIX 早 4s（−18.4% → −15.2%）/ TRADEARENA 早 10s（−15.0% → −12.4%）。
    ② **新买回 4 张，0 胜，Σ −0.0695 B**——基线里被 T252 完全拦掉的票：全民红果 −28.9%（−0.0578 B）/ 薄荷绿 −3.8% / 相信 −2.0% / 四只羊 0.0%。**没有一张好票**。
    ③ **丢 1 张：CeBM `0xcb879a…7777`（基线 +13.3%，对拍未成交，−0.0266 B）**——对拍臂 P19 在早 38 秒的放行帧触发（起点切 100 / 终点切 100、腿龄 20 秒），被因子门 `late_reheat`（T267 老票临买复热臂）拒；P19 每票只触发一次，预算被这一帧用掉 → 38 秒后合格的那一帧（起点切 58.03）不再触发。
    另 1 张（牛屁）是同秒卖腿排序抖动，与放行臂无关（P1 腿、unfired 类型，两边买点相同）。三张 ≥+150% 的大赢里只有梗受影响（提前 4 秒，多赚 0.03 B）；折叠桌 / 宝宝咪 两臂逐位相同。
  - **完整性**：六臂「落库失败」= 0、「因子门异常」= 0，引擎内存统计与成交表逐票合计六臂全部对上。w1003 两臂各有 27 / 29 条 `[ERROR]` = 长名票信号行写不进库（`token_symbol` 列宽 100，三张票 symbol 长 143 / 220 / 311；T280g 基底同一窗口当时同样 27 条 = 存量缺陷，不影响成交）；对拍臂 w1003 另有 2 条瞬时写失败（`fetch failed`：一条已丢弃信号的 UPDATE、一批 experiment_tokens），不涉及成交与盈亏。
  - **结论**：① T252 **没有误伤好票**——被它完全拦掉的 4 张全是小亏；它的真实代价是让 6 张本来会买的票晚 4~48 秒进场（合计 −0.094 B，占三窗净额 0.6%），而它拦掉亏损票省下的 0.070 B 正好抵消。② 放行臂**不加**：净额打平、ROI −0.19pt（多占用 0.6 B 买入换来零净收益），且带 CeBM 式反效果（放行帧被下游门拒 → 触发预算被消耗 → 合格帧不能再触发）。T252 尾门与 85 线保持原样，本案收口。
  - **相位重放的静态估计（+0.49 B）为什么偏高**：它假设被拦帧所在票的盈亏分布与成交票相同；实际上「被拦后再也没等到合格帧」的票（=新买回那 4 张）是亏的，而且静态看不到触发预算消耗。又一例「门加在腿条件上 = 推迟 / 改变触发动力学，fire 点扫描与相位重放只能粗筛」（T239 同款）。
  - **副产物 = 现行代码首个三窗全量基线（PT113 + 主包 v91，含 T291 修键与 T292 两臂）**：w1003 `7b7c9b63` / w1019 `27cc52fa` / w1102 `a49ff622`，合计 344 票 / +14.9247 B / ROI 21.69% / 胜率 58.7%（对拍臂 w1003 `574cf733` / w1019 `c5993c5b` / w1102 `474f8290`）。
  - **余留（去留待用户裁定）**：6 条实验行；对拍包 `t290-ab-endpass`；182 工作树 `richer-js-t290base`（@ `5c3e5a16`）/ `richer-js-t290ab`（@ `3056b436`，含未推送的本地提交）；跑批日志 `/home/ubuntu/scratch-t290/`。

**上涨腿内钱包数 × 结果诊断（2026-12-02，用户看 w1102 实验 `a47a80a9` 票 链上领头羊 `0xc2867c3e60cd53b7d9a8b1eceb6d7dd72e347777` 信号页：「涨幅腿内，挤进去了超大量的钱包。明显作弊票，看看涨幅腿钱包太多的票，是不是都不太好」；只读分析零改动——未做任何代码 / 包 / 注册表改动；工具 `scripts/tmp-riseleg-crowd/{extract,analyze,list,summary,overlap,member-check}.cjs`〔未提交，同既往 tmp 研究脚本〕，输出留档 `logs/riseleg-wallet-count-20261202/`。样本口径=执行交易的票）**

*口径*：腿窗口 = [fire − riseLegSec, fire]（FA 快照 zigzag 5% 当前上涨腿；=0 / null → 无腿），腿内结构由逐票 ticks 现算（wallet = sender||trader，含尘 tick——「挤进来多少钱包」按页面看到的成交算）。样本（全部是成交票）：①三窗 @ 主包 v88（`43227afc` / `ced31084` / `a47a80a9`，PT103）402 张（有上涨腿 375 / 无腿 27；Σ +13.5416 B）——其中现行代码仍会买的 374 张（未火臂 T281 / T285 之后不再买的 28 张 Σ −0.0853 B，单列；剔除后结论不变）；②542 集合 @ PT109 / v90（`05b99065`）182 张（有腿 153；Σ +5.8773 B）。结果 = 票收益率（成交口径）+ 事后路径（买后 60 秒 / 5 分钟末 / 5 分钟内最高最低，不受卖出体系影响）。182 只读抽取（HEAD `470f391c`，脚本只依赖 dbManager）逐票行数对账全过；快照 `data/type-study/riseleg-{43227afc,ced31084,a47a80a9,05b99065}.json.gz`。

**结论=「涨幅腿钱包太多 → 都不太好」不成立，方向相反**：腿内钱包最多的那批票胜率更高、大亏更少；任何「钱包多」口径硬拦都是拦掉净正的票。

| 腿内买入钱包数 | 票 | 胜率 | Σ PnL | ROI | 大亏（≤−10%） | 大赢（≥+30%） | 买后 5 分钟内曾跌 ≥15% |
|---|---|---|---|---|---|---|---|
| 1~4 | 53 | 62% | +2.5674 B | 24.22% | 9 | 10 | 23% |
| 5~7 | 74 | 49% | +3.6900 B | 24.93% | 17 | 14 | 39% |
| 8~10 | 71 | 45% | +0.7686 B | 5.41% | 24 | 7 | 56% |
| 11~14 | 77 | 57% | +3.7477 B | 24.34% | 22 | 13 | 51% |
| 15~19 | 59 | 63% | +1.6810 B | 14.25% | 11 | 11 | 32% |
| ≥20 | 39 | 67% | +0.7741 B | 9.92% | 5 | 4 | 26% |

（三窗有上涨腿 375 张；腿内钱包数 p25 / 中位 / p75 / p90 / 最大 = 6 / 10 / 15 / 20 / 46）

- 最差的是**中间档 8~10 个钱包**（胜率 45%、ROI 5.4%、买后 5 分钟内急跌 56%）；钱包 ≥15 的 98 张胜率 64%（其余 277 张 53%）。按现行仍买的 97 张算：大亏率 16.5% 对 26.6%、买后 5 分钟内急跌 29.9% 对 44.4%、ROI 12.57% 对 20.43%（单票赚得少但更稳）；逐窗 Σ PnL +0.8993 / +1.0854 / +0.4530 B 全正（w1003 23 张胜率 70% 对 56%、w1019 34 张 53% 对 50%、w1102 40 张 70% 对 47%）；分类型：持续上涨 ≥15 的 56 张胜率 59% 对 48%、弱庄 41 张 71% 对 70%；未火臂没有 ≥15 钱包的票。按腿长 / 全部买家数 / 成交笔数 / 腿内买入额 / 买前 30 秒成交额各切三分位共 15 层：「≥15 钱包」的 Σ PnL 14 层为正（例外只有 1 张票）、胜率 13 层不低于其余、5 分钟内急跌比例 13 层更低。
- **事前分组置换检验**（各窗内腿内钱包数最高 1/5，74 张；窗内置换 2000 次）：大亏 14 张，随机期望中位 17（P(随机 ≥ 实际)=0.88——比随机更少）；Σ PnL +1.9729 B，随机中位 +2.6177 B（P=0.23）。
- **嵌套留一窗 + 假世界**（24 个刻画 × 各阈值；阈值只在训练两窗挑、留出窗看）：腿内钱包数 / 买入笔数 / 首次买入钱包 / 只买一次的钱包 / ≤0.05B 小买钱包 / 回补钱包 / 占全部买家比例 / 占成交比例 / 密度 / 腿内买入额 / 腿内中位金额 / 单块最多买入钱包 / 腿内卖出钱包 / 买前 30·60·90·120 秒买入钱包 / 60 秒新面孔 / 90 秒小买钱包 / 60 秒买入额 / 60 秒中位金额 / 全部买家数 / 成交笔数 / 腿长——全指标搜索：三窗留出窗被拦 27 张 Σ **+1.5533 B**（假世界 p=0.79）、集合 16 张 Σ +0.2269 B（p=0.23）；单指标 24 条 × 两份样本共 48 个 p 值里只有集合上的「买前 30 秒买入钱包数」（p=0.005）与「买前 90 秒小买钱包数」（p=0.029）低于 0.05，两者在三窗上留出窗被拦 Σ 为 +2.2812 B（p=0.76）/ +0.6464 B（p=0.28）——不成立（原因见下方「旁支发现」）。
- 事后路径（不受卖出体系影响）同向：≥15 钱包的票买后 5 分钟末中位 +6.9%（其余 −6.3%）、5 分钟末为正 60%（其余 40%）。
- 集合样本同形：≥15 钱包 18 张 11 胜 7 亏 Σ +0.4050 B；最差仍是 8~10 档（41 张 16 胜 25 亏 Σ −0.2010 B）。
- **唯一有单调关系的是钱包密度（个 / 分钟），但不是「都不好」而是波动更大**：三窗（现行仍买）密度 <2 的 48 张胜率 67% / ROI 35.64% / 大亏 2；≥8 的 144 张（40%）胜率 46% / ROI 12.76% / 大亏 47（全部大亏 86 张的 47）/ 大赢 21 / Σ **+3.6748 B**（逐窗 +1.4811 / +0.7751 / +1.4186 B 全正，胜率 48% / 35% / 51% 对 66% / 59% / 60%）；集合 ≥8 的 50 张胜率 40% / ROI 5.08% / Σ +0.5083 B。密度单做嵌套留一窗 p=0.58 / 0.53——不能硬拦。案源密度 3.2 / 分钟，落在 2~4 档（47 张胜率 66% / ROI 17.75%）。
- **案源票的位置**：腿内 18 个钱包在三窗有腿 375 张里排第 64（前 17%）；同窗 w1102 腿内钱包 ≥18 的 28 张 20 胜 8 亏（Σ +0.3051 B），案源按收益倒数第 2（最差 BNB时代 −16.9%）——它是「多钱包腿」里的少数亏家，不是多数。

*案源票读法*（ ticks 见 `logs/riseleg-wallet-count-20261202/case.txt`）：真正的作弊形状是一组协同钱包的两轮「同块拉 → 同块砸」，不是钱包数量——+53s 五个钱包各 0.16~0.18B 同块买入（另两笔 0.30B / 0.18B）→ +58s 其中五个同块各卖约 0.2B（5 秒内快进快出）→ 沉寂 214 秒 → +278s 其中三个各约 0.17B 同块买回 → +331~435s 十几个一次性小钱包（中位 0.0235B、约 5 秒一个）把价格一级一级顶上去 → 我方 +402s 买入（P19 持续上涨，票龄 402s、腿龄 338s、腿幅 33.36%；腿内 18 钱包 = 15 新面孔 + 3 回补、全部只买一次、13 个 ≤0.05B；`buyCountRatioPct` 75 / `washWalletCount` 9——差 5 个点没过 FP49 wash_wallet_cluster 的 80 线）→ +439s 该组三个钱包同块各卖 0.17~0.20B → 下跌止损A（低市值 1 秒窗）−15.25% 离场 → 阶梯小买继续，买后 5 分钟末价格比买价高 12.1%（止损卖在团伙砸盘的坑底）。同窗 w1102 腿内钱包比它多的 24 张（快乐鸭 46 个 +1.1% / 蝴蝶池 37 个 +13.6% / FLAP世界 31 个 +23.3% / 蝴蝶喊单 29 个 +41.6% …）都是「全部买家都在腿里、每个钱包只买一次、小票」的同款形状。

*这套「作弊形状」在成交票里同样不预测亏损*（三窗现行仍买 374 张；金额线 0.05B；`scan-cheat.txt` / `cheat-shape-lists.txt`）：

| 形状（括号=案源取值） | 票 | 胜 / 亏 | Σ PnL | 反例 |
|---|---|---|---|---|
| 买前出现过同块 ≥5 钱包卖出（5） | 10 | 8 / 2 | +0.5128 B | 梗 +206.9%（同块砸 7、双向钱包 15）/ BIGNANCE +40.8% |
| 买 ≥0.1B 后 10 秒内卖 ≥0.1B 的钱包 ≥4（6） | 20 | 14 / 6 | +1.8775 B | 페비콘 +205.1% / 金鲨号 +212.4% / 共进 +106.7% / 躺赢人生 +104.0% |
| 腿内「砸过又买回」钱包 ≥3（3） | 9 | 5 / 4 | +0.3716 B | SIGIL +194.6%（同为 3） |
| 腿起点紧随协同砸块（10 秒内同块 ≥3 钱包卖出） | 19 | 7 / 12 | +0.7639 B | 胜率 37% 是唯一偏低的，但含 梗 / 比格多栋 +194.3% / 球球 +47.2%——净额持平（留出窗被拦 Σ +0.0083 B，p=0.17） |

七个团伙形状（另含同块买入最多钱包数、FA `washWalletCount`、`buyCountRatioPct`）嵌套留一窗：三窗留出窗被拦 Σ +1.6811 B（p=0.83）、集合 +0.5237 B（p=0.57）。买笔占比线降到 75 也无用：≥75 的 220 张 125 胜 Σ +7.5622 B。

**★旁支发现：542 集合 `11002ace` 不是三窗成交票的超集——对现行成交的覆盖率 42%**（`member-check.cjs`，按地址查 `case_collection_tokens`，成员总数 542）：三窗 v88 的 402 张成交票里只有 179 张是集合成员，**223 张不是**（Σ +8.2772 B、38 张大赢）；按现行代码仍会买的 374 张算，集合实验（PT109 / v90）成交 156 张（41.7%），**218 张不在集合里（Σ +8.3129 B）**。分类型（三窗现行成交票里在集合实验中也成交的 / 三窗现行成交）：持续上涨 115 / 260、**弱庄 2 / 61**、未火 34 / 41、信念坑 3 / 9、冷寂坑 1 / 2、独舞 1 / 1。原因=集合是 11-01 按「v83 时代命中过 普通点位 / 中活跃度 / burst / 高活跃度 四类的票」建的——纯持续上涨 / 弱庄成交、没有四类信号的票不在里面（김현식 +558.4% / MAI +229.5% / SIGIL +194.6% / WEIPAY +164.8% / AID +134.2% 都不是成员）；[[acthigh-factor-filter-study]] 里「集合 11002ace = 三窗成交票并集」的说法不准确。影响：①只在该集合上验证的结论，对三窗 58% 的现行成交票（含几乎全部弱庄票）没有发言权；②同一指标两份样本结论可以相反——「买前 30 秒买入钱包 ≥7」集合 32 张 10 胜 22 亏 Σ −0.1198 B，三窗 90 张 41 胜 Σ +2.8751 B（多出的 60 张里有上述大赢家；共同 30 张两版盈亏几乎相同）。

*建议*：不按「涨幅腿钱包数」加门 / 加臂。集合覆盖率待用户裁定——可选：按现行代码重跑三窗、以其实际成交票重建主测集合。⚠本诊断的三窗样本是 v88（PT103）：其后买侧只动过未火臂（T281 / T285 已单列，T289 激活 spike_end_entry 亦仅未火臂）与新增的高活跃度回调类型（T287），现行代码（PT112 / v91）下的三窗全量基线仍未跑。

**T291 `anchorTickIsBuy` 锚 tick 定序修复：取链上最新一笔（2026-12-02，用户看 w1102 回测 `a47a80a9` 信号页问「买入点位的触发，不是对应卖出行为吗？」→ 诊断后裁定「嗯，修键」；commit 本节所在提交）**

*事故现场*（GCB `0x0f063eeb8d7535ff252d2aaa31b4ae890e497777`，flap；w1102 回测 `a47a80a9`，主包 v88，P19 持续趋势臂 `buy_16_19`）：首买钱包 14:03:53 买 1 BNB，静默 37 秒后 14:04:50 起三笔涌入买合计 0.77 BNB。

| tick | 时刻（UTC） | 状态 | P19 条件 |
|---|---|---|---|
| 买 0.0995B，块 131253818 | 14:04:54.000 | 峰值价（较地板 +65.3%），上涨腿内 | ❌ `tradedBlkConcPct=86.55≥60`（T249）∧ `riseConcentrationPct=86.55≥85`（T252），其余合取项全真 |
| 卖 0.3403B，块 131253819（首买钱包） | 14:04:54.000（同秒） | 较峰值 −8.6%，下跌腿确认、上涨腿结束 | ✅ 两个集中度键变 null，`IS NULL` 臂放行；`riseLegSec=0` 走 T247/T248 豁免臂（chg5/10/30 全 +12.06% ∧ surgeStartSec 41.2）；**`anchorTickIsBuy == 1` 靠同秒并列过关** |
| 去抖 200ms 到期 | 14:04:54.200 | 在砸盘后的状态上评估 | 买入 4 卡 0.2 BNB，市值 8.381 BNB（`fallLegSec=0.2`=下跌腿起点） |

- 结局：14:05:07 / 14:05:19 两个同块涌入买家清仓；14:05:47 首买钱包剩余 114,105,659 枚（=首买 153,711,975 − 已卖 39,606,316，逐位吻合）经另一发起地址 `0x030d39fc…` 全砸 0.69 BNB，价回地板，下跌止损A地板 −33.83%（0.2 BNB → 0.1323 BNB，−0.0677 BNB）。
- 验证方法：本地喂真 FA 按链上真序逐笔重放（`scripts/tmp-gcb-0f06-buy-trigger-replay.cjs`，单票小读取）；fire 帧 trendFactors 与信号行 348 键相同。

*根因两条*：

1. **键缺陷（本案修）**：`anchorTickIsBuy` 取「max ts 行」用的是 `e.ts > maxTsSeen` 严格大于——同一秒多笔 tick（BSC 亚秒出块下是常态）取的是该秒**先入环的一笔**而不是链上最新一笔：买→卖同秒报「买入」，卖→买同秒报「卖出」。GCB 买→卖同秒，键=1，P19 的锚买子句过关。把键纠正为 0 后重放：fire 帧**没有任何腿为真**，这笔亏损不会发生。同秒并列此前无单测覆盖（`_test_activity_window_multi` A+ 段只测不同时间戳）。
2. **设计上的缝（未动——用户只裁「修键」）**：T249/T252 集中度门的 `IS NULL` 臂（「无当前上涨腿→放行，由 T247/T248 门管」）+ T247/T248「打断后承接」豁免臂——把上涨腿打断的那笔砸盘本身同时关掉两道集中度门，而涨幅仍在 5/10/30 秒窗内（chg 全正）。峰值处因「太集中」被拦的票，被砸一下反而放行。要不要堵（例如无当前上涨腿时改评上一条已完成上涨腿的集中度）待用户裁定。

*落码*：
- FA 活动环事件加 `li: tick.log_index`（与 T280e 的 `bn` 同点入环；三 collector `_feedFa`/`_feedWallet` 与回测 tick 恒带）。锚定序=ts 最大 → 同秒并列按块号 → 同块按 logIndex（`>=`：完全同位后入环者胜，回放喂序即链序）；无坐标行（单测裸 tick）排在带坐标行之后。`anchor15sMaxBuyBnb` 与 act* 族不变。
- **消费方**（文本零改动、行为随键变）：主包 P19 持续趋势腿（`anchorTickIsBuy == 1` 必备子句）；P16 冷寂坑 / P18 参与坑的 OR 臂（`OR anchor15sMaxBuyBnb >= 0.03`）；P21（未激活）。类型判据：`steady_trend_climb` / `suspected_weak_zhuang`（必备子句——锚=卖单的买点不再归这两类，改落后续类型或 normal 丢弃）、`famous_holder_cold_pit` / `famous_conviction_pit` / `famous_participation_pit` / `stall_reignition_reentry`（OR 臂或未激活）；T270 `blockIfBuyTick`（缺省关）。主包不重部署、`POINT_TYPE_VERSION` 不 bump。
- 单测 `scripts/_test_anchor_tick_chain_order.cjs` 23 条：A 真值表 11（事故形状 / 卖→买 / 同块按 logIndex / 同秒三笔 / 不同秒 / 完全同位 / 无坐标 / ts 优先 / 无行）；B 序无关 3（直推乱序全排列 / defer 两阶段钱包段乱序回推 / `anchor15sMaxBuyBnb`）；C ★事故现场反证 6（GCB 13 笔真实 tick × deploy 脚本主包真腿：C1 见顶帧锚=买且 P19 被两道集中度门拦 / C2 fire 帧 `fallLegSec=0.2` 键=0 / C3 P19 为假且唯一为假的合取项就是锚买子句 / **C4 键覆写成旧值 1 → P19 为真** / C5 全腿扫描：修后无腿为真，旧值下唯一为真的是 P19 / C6 其后每帧键恒 0）；D 源码锁 2；E 加字段不动 act* 族 1。**旧代码上 23 条里 15 条失败（含 C2 / C3 / C5）**。
- 全量单测：隔离 worktree（HEAD `62c3568a`）对拍——改动前 319 文件 26 个存量失败；改动后 320 文件 = 同 26 个存量失败（报错逐条相同）+ `_test_replay_yield` 1 次（时序抖动型：不碰 FA，基线裸跑 6 次亦有 1 次失败）= 零新增；共享工作树（含并行会话未提交改动）321 文件 26 个存量失败。

*影响面（静态粗筛 + 小集合引擎对拍，2026-12-02）*：
- **静态粗筛**（只读零写库；三窗 v88 执行成交 402 笔 + unfired69 `c3cbd28e` 39 笔的 fire 帧；工具 `scripts/tmp-t291-scan.js`〔182 跑〕，输出 `data/type-study/t291-anchor-scan/`）：fire 帧「同一秒多笔 tick」很常见（w1003 83/176、w1019 49/112、w1102 41/114）。旧键值与链上最新一笔不符的执行买信号 11 笔，逐笔核对后**真受影响 6 笔**——全是 P19 触发、同一秒先买后卖：w1003 阿尔泰 / STOCKZ / 김현식 / POLY3 / ARBRADAR + w1102 GCB（案源）。其余 5 笔不受影响：3 笔（剑士猫 / GI / 特区熊，unfired 类型）走过 fpRetry 重评，信号行 `trendFactors` 是**最后一次重评帧**的快照而不是 `created_at` 帧（⚠做 fire 帧静态扫描时，带 fpRetry 的信号须按 `fpRetry.attempts` 末次时刻取帧）；2 笔（BIGNANCE / 蝴蝶神火）由 ladder 腿触发，现行注册表下锚取 1 / 0 分类都是 normal（不随键变）。「卖→买同秒」（旧 0 → 新 1）在执行成交里 0 笔——该方向只会出现在此前被推迟或被丢弃的信号上，信号表里看不见，须全量引擎 A/B。
- **小集合引擎对拍**：集合 `t291-anchor6`（`fbc3ea87`，= 上述 6 张）；两臂同配置=克隆自 `c3cbd28e`〔主包 v91 / PT112 / FP62〕只换集合；基线臂代码 `78ffda9a`（修键前）→ 实验 **`57c25854`**，修键臂 `2db3ea9c` → 实验 **`ced8f563`**；闸门=HEAD 硬断言 + 已跟踪文件干净 + 工作树内打印并断言 PT112 / FP62 与「锚定序在位 / 旧严格大于在位」；完整性三条全 0；`preFilterSkipped` 两臂同为 43。

| 票 | 旧键臂：触发时刻 / 类型 / 买价（BNB）/ 净额 | 修键臂 |
|---|---|---|
| 김현식 | 09:36:12.2 / steady / 9.406e-9 / +1.1168 B | 09:36:16.2（晚 4s）/ steady / 9.420e-9 / +1.1149 B |
| 阿尔泰 | 19:06:49.2 / steady / 7.743e-9 / −0.0211 B | 19:06:50.2（晚 1s）/ steady / 7.770e-9 / −0.0217 B |
| ARBRADAR | 09:11:59.2 / 弱庄 / 7.323e-9 / +0.0104 B | 09:12:02.2（晚 3s）/ 弱庄 / 7.507e-9 / +0.0053 B |
| STOCKZ | 12:21:36.2 / 弱庄 / 7.854e-9 / +0.0581 B | 12:21:46.2（晚 10s）/ **steady** / 8.167e-9 / +0.0436 B |
| POLY3 | 22:36:54.2 / 弱庄 / 7.355e-9 / −0.0180 B | 22:36:55.2（晚 1s）/ 弱庄 / 7.416e-9 / −0.0195 B |
| GCB | 14:04:54.2 / steady / 8.381e-9 / −0.0677 B | **无成交**（其后链上最新一笔全是卖单） |
| 汇总 | 6 票 / +1.0786 B / 胜 3 | 5 票 / +1.1225 B / 胜 3（Δ **+0.0439 B**） |

- **读法**：修键在这 6 张上的效果=「同秒被砸那一帧不触发，等下一笔买单（锚=买）再触发」——5 张晚 1~10 秒、买价略高（Σ −0.0238 B），GCB 没等到买单、不成交（+0.0677 B）。⚠小集合只覆盖「不再于该帧触发」一个方向，且是同批票上的样本内结果；基线臂数字与三窗 v88 的旧数字不同（如 POLY3 旧记 +0.0865 B、这里 −0.0180 B）是因为代码 / 主包版本与集合规模都变了（v91 / PT112 / 6 票集合），与本案无关。**542 集合与三窗的全量修键 A/B 不跑**（用户裁定修键落定、不再做效果对拍——见本条「现状与余留」）；「卖→买同秒」方向的净效果因此没有定量。

*现状与余留*：修键已推送（**`2db3ea9c`**，落在 `78ffda9a` 之上——origin 在提交期间被并行会话推进，隔离 worktree 里 cherry-pick 保线性，patch-id 相同）。在该提交上复跑全量单测：修前 320 文件 28 个失败（26 存量 + 本案单测在旧代码上失败 + `_test_replay_yield` 时序抖动）→ 修后 26 个存量失败，零新增。182 主树已于 12-02 04:20 UTC 带闸门（已跟踪文件干净 ∧ 无引擎进程 ∧ `--ff-only` ∧ 工作树内 PT112 / FP62 与「锚定序在位」断言 ∧ 回归单测）快进到 `7ab0880b`，之后从主树起的回测都带修复。

**落定（2026-12-02 用户裁定「本修复先落定吧，但是先不用测试。因为是功能性改进，必须要改的」）**：锚 tick 取链上最新一笔是功能性 / 正确性改进，不以其盈亏效果为采纳条件——542 集合与三窗的全量修键 A/B **不跑**，上表的小集合对拍只作留档。成因②（集中度门 `IS NULL` 臂被砸盘解封）不在本次裁定范围内、未动；要处理须另行立项。新增实验行 `57c25854` / `ced8f563` 与集合 `t291-anchor6`（`fbc3ea87`）留档，去留由用户决定。

**续·「腿内后期大多数买入是超小额」诊断（2026-12-02，用户同日续问：「0xc2867c3e…7777 应该是一种作弊形态，3 个大额交易，加上一大堆的小交易。单纯看钱包数量，可能不太好弄，因为 3 张大额稀释了钱包数量。能不能用『腿内后期全部都是超小额』拦一下，我认为好票不应该出现这种形态」→「或者说大多数都是超小额」→「同块同额捆绑我认为要视为一个钱包」→「『≥5 笔买入』感觉卡的还是有点低」→ 看完下表后裁定「那就按照 原始笔数 >=5 落吧」→「minTickBnb = 0.001 感觉可以稍微大一点」「在这个因子里头」；只读分析，落码与对拍见下方 T293；工具 `scripts/tmp-riseleg-crowd/tiny{,2,3,4}.cjs` + `lastmin.cjs` + `dustscan.cjs` + `final-stats.cjs`〔未提交〕，输出留档 `logs/riseleg-wallet-count-20261202/`）**

*口径*：只看买点之前的成交。「后期」= 买前最后 W 秒（诊断扫 15~180 秒）；「超小额」= 单笔 < T BNB（扫 0.019~0.149）；「大多数」= 小额占比 ≥ P（扫 50%~100%）。参与者三种数法——原始买入笔数 / 捆绑合一（FA `crowdWallets30s` 同口径：同块号 + 金额 6 位小数相同的多地址算 1 个）/ 钱包级合一（同组钱包并查集连成一体——同一批钱包换金额、换块再刷仍是同一体——再按（连通体, 金额）去重）。样本同上条（三窗 v88 现行仍买、有上涨腿 360 张；542 集合 153 张）。

**①「全部都是超小额」（占比 100%）不成立**：案源最后一秒有一笔 0.1426B 买入（钱包 `0xb3884f05…`，+40 秒紧随团伙砸盘、亏损离场，疑似成员）——小额线取 0.02~0.1 时案源自己都不命中，只有大额线 ≥0.149 才命中（最后一笔大额距今 124s、其后 15 笔）。成交票里这个形状几乎不存在：「腿内最后一笔 ≥0.029 的买入距今 ≥15s、其后 ≥3 笔全小额」三窗与集合都是 0 张。「几笔大额 + 一堆小额」的组成法（腿内 ≥k 笔大额 ≥0.149、其后全是 <T 的小额）各格净正或只有个位数票（≥ −0.08 B）。

**② 放宽成「大多数」（占比 ≥75%、小额线 0.049、窗口 60 秒）后出现稳定的负格**（含尘口径=连 <0.001 的尘 tick 一起数）：

| 数法 | 三窗命中 | 胜 | Σ PnL | ROI | 大亏 / 大赢 | 分窗 Σ（w1003 / w1019 / w1102） | 最大统计量校正 p |
|---|---|---|---|---|---|---|---|
| 原始买入笔数 ≥5 | 20 | 5（25%） | −0.3343 B | −8.36% | 10 / 0 | −0.1063 / −0.1291 / −0.0988 | 0.004 |
| 捆绑合一参与者 ≥8（FA 口径） | 13 | 4（31%） | −0.1891 B | −7.27% | 7 / 0 | −0.0659 / −0.0599 / −0.0633 | 0.036 |
| 钱包级合一参与者 ≥8 | 13 | 5（38%） | −0.1538 B | −5.92% | 7 / 0 | −0.0333 / −0.0599 / −0.0606 | 0.066 |

- **不是「最后一分钟成交多」本身在起作用**：三窗最后 60 秒买入 ≥5 笔的 265 张里，超小额占比 <50% 的 168 张 ROI +19.5%、50~75% 的 77 张 +9.0%、≥75% 的 20 张 −8.8%——单调；换均额 / 中位额 / 买入总额统计量都是净正的弱组（均额 <0.05：67 张 +0.44 B）。门槛 4 打平或为正（+0.24 B）；占比放宽到 67% 即翻正；小额线 0.079 翻正；窗口 45~60 秒（45 秒略强），90 秒转弱。
- **事后路径同向**（与卖腿无关）：命中票买后 5 分钟末中位 −15%~−18%（其余 −1%）、5 分钟内最高中位 +8%~+9%（其余 +18%）。命中票全是 P19 持续上涨腿的信号（`fpRetry: 0`、`maxTriggers: 1`——门拒对该腿是终态）；`crowdWallets30s` 中位 7、无一过现行 `crowd_buy_in` 的 12 线；与 T292「持续上涨腿龄 <30s」只重合 1 张。典型结构：heyi −22.7% = 两笔大额（0.198 / 0.395）之后同一钱包连刷十笔 0.001；SXSI −14.5% = 同一组 7 个钱包换着金额刷了 5 轮（0.0404 / 0.0141 / 0.038 / 0.0353）。
- **检验（如实）**：①最大统计量校正（整张网格 数法 × W × 门槛 × 小额线 × 占比 里命中 ≥10 张的格子，假世界取同网格最负格）p 见上表；②事先指定格对窗内同规模随机子集 p=0.0005 / 0.0075 / 0.010；③**嵌套留一窗**：原始笔数族通过（留出窗被拦 Σ −0.2643 B、p=0.004），两种捆绑合一族**不通过**（p=0.46~0.75）——邻近格（门槛 4 / 占比 67% / 窗口 45 秒）在训练窗与留出窗之间翻转。⚠格子小（占成交票 3.3%~5.6%）、效果量小、静态≠引擎。
- ★钱包级合一首版有两处 bug（同一批钱包多轮刷量被逐组重复扣减成负数 / 同一钱包多笔不同金额被覆盖），用 heyi / SXSI / Muu-chan / 案源四张逐笔对照才发现——Muu-chan +41.9%（37~39 秒前五个钱包各 0.13~0.20B，占比 62%）不在任何一种口径的命中集里。

**③ 尘线（落码口径）**：collector 的尘 tick（< `minTickBnb` 0.001）实时**不喂 FA**，回放主循环却对全部行调 `processTick` → 活动环在两端形状不同（heyi 的十笔 0.001 实为 0.00099=尘 tick，live 的 FA 看不到）。因子键内自带「单笔 ≥ 尘线才计」的过滤后回放≡实时；用户「minTickBnb = 0.001 感觉可以稍微大一点，在这个因子里头」→ 扫描（三窗现行仍买 360 张，原始笔数 ≥5 ∧ <0.049 占比 ≥75%）：

| 因子内尘线 X（单笔 < X 不计） | 命中 | 胜 | Σ PnL | ROI | 大亏 / 大赢 | 分窗 Σ |
|---|---|---|---|---|---|---|
| 0.001（= collector 尘线） | 13 | 4 | −0.2285 B | −8.79% | 7 / 0 | −0.106 / −0.092 / −0.030 |
| 0.0019 ~ 0.0039 | 12 | 4 | −0.1916 B | −7.98% | 6 / 0 | −0.069 / −0.092 / −0.030 |
| 0.0049 | 11 | 4 | −0.1668 B | −7.58% | 5 / 0 | −0.069 / −0.092 / −0.005 |
| 0.0069 ~ 0.0099 | 10 | 4 | −0.1436 B | −7.18% | 4 / 0 | −0.069 / −0.069 / −0.005 |
| 0.0149 | 5 | 0 | −0.1298 B | −12.98% | 3 / 0 | −0.029 / −0.069 / −0.032 |

  尘线每抬一档**只少拦亏票**（0.0019 少拦 햄 볶는거야 −18.5% → 0.0049 再少拦 POSTBOX −12.4% → 0.0069 再少拦 吉羊羊 −11.6% → 0.0149 连 4 张小赢也不拦），抬到 0.0049 以上 w1102 打平。取 **0.0029**（0.003 以下的买单当尘单：0.001 的三倍、0.002 这种机器人整额挡在外面，三窗仍都为负）。被尘线挡在外的是靠 0.001~0.003 尘买单凑笔数的票（heyi / 豆介 / C泡泡 等——要覆盖它们须让 collector 把尘 tick 喂进活动环，另一件事）。

**最终口径**（原始笔数 ≥5 ∧ 单笔 <0.049B 占比 ≥75%，窗口 60 秒，尘线 0.0029）：三窗现行仍买 360 张里 **12 张 4 胜（33%）、中位 −8.9%、大亏 6 / 大赢 0、Σ −0.1916 B、ROI −7.98%**，逐窗 −0.0694（3 张 1 胜）/ −0.0925（3 张 0 胜）/ −0.0297（6 张 3 胜）三窗皆负；其余 348 张胜率 56%、ROI +19.22%。分类型：弱庄 5 张 1 胜 −0.0951 B / 持续上涨 7 张 3 胜 −0.0965 B，全部 P19 信号。梯度（最后 60 秒 ≥5 笔的 247 张）：占比 <50% 的 186 张 ROI +16.6%、50~75% 的 49 张 +8.3%、≥75% 的 12 张 −8.0%。事后路径：命中 5 分钟末中位 −15.0%（其余 −1.7%）、5 分钟内最高中位 +10%（其余 +18%）、最低中位 −17%（其余 −8%）。逐票：赢 🅿️ +7.2% / 黑洞燃烧 +4.9% / 扁头 +4.4% / $FLYP +1.3%；亏 币安一直都在 −0.6% / ヤントウ羊头 −6.1% / 吉羊羊 −11.6% / POSTBOX −12.4% / SXSI −14.5% / 链上领头羊 −15.3% / xFirmity −24.6% / 하콩템 −28.5%。集合样本同口径 2 张（链上领头羊 / 하콩템）0 胜 Σ −0.0874 B。全部 375 张里另有 1 张未火类型的命中（蝴蝶神火 +8.7%，P1 腿）——未火不激活。引擎可见性复核：按「fire 时刻 FA 已处理的 tick 数」（`sinceLaunchTrades`）重算，命中判定与按时刻重算零差异。

## T292 持续上涨「高而短的上涨腿」两条显式激活臂：rise_leg_too_short（上涨腿不足 30 秒）+ rise_leg_start_high（上涨腿起点过高）——仅 steady / 弱庄 激活（因子门 FP62 → FP63，注册表 PT112 → PT113；2026-12-02 用户裁定「那就把『腿龄 <30s，不分起点』干掉，以及把腿高度超过 30% 干掉」；主包不动）

*形状与依据*：见上方「持续上涨臂·『高而短的上涨腿』诊断」三段（正文 + 续·腿起点×腿幅 + 续二·阈值上扫）——案源 Moonbix `0xdf4059f6d5d8ba29e98f7c9e0e07daa474677777`（w1102 `a47a80a9`，P19，−27.7%：腿起点 +19.89% / 腿龄 40.2s / 腿幅 10.11%）。用户定义两条澄清：「高是指上涨腿本身的起点，就已经涨幅比较大」「如果是从底部，一个比较小的涨幅上来，我认为没问题」；看完阈值上扫后裁定两条都干掉：「腿龄 <30s，不分起点」+「腿高度超过 30%」。

*落码*：
- 因子门 **FP62 → FP63**（`src/market-analysis/factor-pre-buy-check.js`）：
  - `rise_leg_too_short`「点位形态·上涨腿不足 30 秒」：`riseLegSec < RISE_LEG_TOO_SHORT_SEC(30)`——严格小于（30.2s 放行；三窗 5 秒细桶 15~30s 三桶逐窗皆负、30~35s 过渡带）；`riseLegSec=0`（fire 时处于下跌腿）有证据零值同拦（27 张里 4 张 riseLegSec=0 的 0 胜 Σ −0.15 B）；null（无可靠价证据 / 未定向整体下跌）fail-open。
  - `rise_leg_start_high`「点位形态·上涨腿起点过高」：`riseLegStartVsFirstPct > RISE_LEG_START_HIGH_PCT(30)`——严格大于「超过 30%」（重生 30.29% 拦、宝宝咪 29.96% 放）；null fail-open。
  - 两键皆 FA 既有键（fire 因子表透传零取数，无新 FA 键 / 无 FactorBuilder 透传改动）；类别 entry（点位形态）；`GATE_ARM_CODES` / `ACTIVATION_ONLY_ARM_CODES` 登记（显式激活臂集 7 → 9）；门行排在 spike_end_entry 之后、rise_leg_too_short 在 rise_leg_start_high 之前=两臂同命中时腿龄臂领拒因；信号页镜像 `experiment_signals.js` 同步。
- 注册表 **PT112 → PT113**（`point-type-router.js`）：`steady_trend_climb` 与 `suspected_weak_zhuang` 的 `factorCheckArmActivate` 末尾各加两臂（替换式清单 9 → 11）。弱庄=steady 子集形状 policy 同 steady 的既有不变式（单测锁）；其判据 `launchPullbackN == 0`（发行以来无回调 → 当前腿起点≈首价、腿龄≈票龄 ≥60s）使两臂结构性不命中——三窗 61 张 0 命中。
- **判据（类型命中条件）/ P19 腿条件 / 主包（v91）零改动**——触发是触发、过滤是过滤；FA preFilter 区间并集不受影响（红线 14）。
- **只针对持续上涨**：未火低活（腿龄 <30s 23 张 48% 胜 Σ +0.0973 B）、信念坑（9 张全是 7 秒腿 78% 胜）等类型不激活（逐类型扫描单测锁）。
- 单测：`_test_fp_arm_add_mix` +G 段 11 条（真值表 / ★激活面=steady+弱庄 / ★★steady 现行形状经引擎分派拦 / 弱庄 policy 同 steady / 两臂同命中链序 / ★与 rise_leg_absent 的区别 / ★其余类型不激活 / 替换式·叠加式·差集可撤 / 结构锁 / ★案源帧回归 17 票两键转写 / 版本与源码锁）；`_test_gate_layer` D6e~h（两臂引擎级端到端：steady 短腿帧拒 / 起点帧拒 / Moonbix 帧放行 / unfired 同帧只展示）+ 计数钉 49 → 51 门同步；FP / PT 版本钉 14 件同步。突变检验：撤注册表激活 → 15 条失败；线值边界（`<=` / `>=`）→ 各被抓；onlyHits 链序对调 → 4 条；删信号页镜像 → 镜像对锁 2 条 + 结构锁。全量 320 个测试文件：改动前基线〔`7e58213e` 干净工作树〕26 个失败文件、改动后逐个汇总行相同=**零新增失败**（两套全量并跑时 `_test_replay_yield` 偶发 1 次时序抖动，单跑两边 36/0）。

*三窗 v88 静态重放*（`scripts/tmp-t292-replay.cjs`：402 张执行交易的票的成交买信号 fire 因子表，经**真门层代码路径**〔注册表 policy → resolveGateActivation → evaluateFactorPreBuy〕重放；与诊断口径〔只看两键〕逐票对账 0 不一致）：

| 臂 | 拦掉 | 胜 | 大赢 / 大亏 | Σ PnL | 逐窗 w1003 / w1019 / w1102 |
|---|---|---|---|---|---|
| rise_leg_too_short（腿龄 <30s） | 27 | 6 | 1 / 18 | −0.4729 B | −0.1453 (16) / −0.1570 (6) / −0.1706 (5) |
| rise_leg_start_high（起点 >30%，且不短腿） | 11 | 5 | 2 / 4 | +0.4459 B | +0.3549 (5) / +0.0521 (4) / +0.0389 (2) |
| 合计 | 38 | 11 | 3 / 22 | −0.0270 B | +0.2096 (21) / −0.1049 (10) / −0.1317 (7) |

- 持续上涨 260 张：基线 +8.0702 B / ROI 15.52% / 胜 129 → 只拦第一条 +8.5431 B / 18.33% / 胜 123 → **两条都拦 +8.0972 B / 18.24% / 胜 118**。⚠**第二条叠在第一条上边际为负**（多拦 11 张 5 胜 +0.4459 B：페비콘 `0xd73e07b5…7777` +205.1% / .ai `0xe63adf2d…7777` +60.7% / 中国功夫 +18.3% / 厉娜 +16.9% 在内；亏的 6 张 하콩템 −28.5% / 햄 볶는거야 −18.5% / 莫伊诺克 −15.5% / AISTREAM −11.9% / 뽀로로 −5.5% / 김정은 −0.8%）——按裁定落，撤第二条=注册表两处清单各删一个臂码 + bump。
- 被拦的 27 张短腿里 6 张赢：TEMIR +79.1% / 目标人生 +23.2% / NP +13.8% / Tengu +11.5% / 卷卷 +10.6% / Taz +0.1%；亏的 21 张含 GCB −33.8% / pDOG −32.1% / 饺子 −29.3% / 重生 −23.8% / 빵쏭 −23.1%。
- 其余类型零拦截：疑似弱庄 61 张 0 命中；未火低活 69 张原始命中 23 张（未激活）；信念坑 9 / 冷寂坑 2 / 独舞 1（未激活）。
- ⚠案源 Moonbix（40.2s / +19.89%）两臂都不命中——用户点名的「高而短」在 30s 线与 30% 线之外（30~45s ∧ +15~20% 档 7 张 3 胜 Σ +0.32 B：折叠桌 +159.1% 与 Moonbix 形状几乎相同、结果相反——整组硬拦留一窗不省钱，见诊断段）。

*引擎对拍*（182，2026-12-02；集合 **`t292-steady260`**=`13736651`——三窗 v88 持续上涨执行交易的全部 260 张票〔清单由本地快照导出、不手敲〕，260/260 synced 零失败；两臂同配置=克隆自 `c3cbd28e`〔主包 v91 / PT112 / FP62 / 做市类型关 / 高活跃度回调低点类型关〕只换集合；**对照臂**=改动前代码 `577ddb7f` → 实验 **`ffe517c9`**，**两臂**=`317f7d3f` → 实验 **`719d07f8`**；闸门=隔离工作树 HEAD 硬断言 + 已跟踪文件干净 + 工作树内打印并断言版本〔对照 FP62 / PT112 / steady 清单不含两臂；两臂 FP63 / PT113 / 清单含两臂 / 线值 30·30〕+ 启动日志版本串第二道确认；串行跑批，两臂完整性三条全 0）：

| 臂 | 成交票 | 投入 | 净额 | ROI | 胜率 | 大赢 ≥+30% | 大亏 ≤−10% |
|---|---|---|---|---|---|---|---|
| 对照（改动前）`ffe517c9` | 256 | 51.20 B | +8.4981 B | 16.60% | 129（50.4%） | 39 | 76 |
| **两条臂** `719d07f8` | **219** | 43.80 B | +8.2010 B | **18.72%** | 118（53.9%） | 36 | **55** |
| Δ | −37 | −7.40 B | −0.2970 B | +2.13pt | −11 | −3 | −21 |

- **逐票对账**：两臂都成交的 219 张盈亏逐位相同（零连带变化）；只在对照成交 37 张、只在两臂成交 0 张；37 张**全部**由新臂在 P19 首买信号上拒（类型 steady_trend_climb / PT113、腿 buy_16_19、每张恰拒 1 次），非两臂拒因导致的「不再买」0 张。
- **逐臂**（被拦票在对照臂的盈亏）：
  - `rise_leg_too_short` 26 张｜胜 6｜Σ **−0.2138 B**｜逐窗 +0.0461（16）/ −0.1570（6）/ −0.1030（4）——w1003 为正是 TEMIR 一张（对照臂里卖到 +0.3496 B，v88 口径只有 +0.1582 B）；与静态 27 张差的那张=GCB（T291 修键后 P19 不再触发，两臂都无买信号）。6 张赢：TEMIR +0.3496 / 目标人生 +0.0463 / Tengu +0.0229 / 卷卷 +0.0212 / NP +0.0277 / Taz +0.0003。
  - `rise_leg_start_high` 11 张｜胜 5｜Σ **+0.5109 B**｜逐窗 **+0.3549（5）/ +0.1171（4）/ +0.0389（2）——三窗全正=拦掉的是赚钱票**：페비콘 +0.4101 / .ai +0.1865 / 中国功夫 +0.0366 / 厉娜 +0.0338 / 琪露诺 +0.0051 赢，하콩템 −0.0569 / 햄 볶는거야 −0.0369 / 莫伊诺克 −0.0311 / AISTREAM −0.0239 / 뽀로로 −0.0110 / 김정은 −0.0015 亏。
- **三分法（逐票独立）**：对照 256 票 +8.4981 B / 16.60% → **只拦第一条 ≈ 230 票 +8.7119 B / 18.94%**（省 0.21 B、+2.34pt）→ **两条都拦 219 票 +8.2010 B / 18.72%**（第二条再 −0.51 B、−0.22pt）。**引擎结论与静态一致：第一条有效；第二条叠在第一条上净额与 ROI 都是负的**——按用户裁定两条都已落；是否撤第二条（注册表两处清单各删 `rise_leg_start_high` + bump）待用户看完数据裁定。
- 两臂同命中的 6 张（Anus / NP / 重生 / 빵쏭 / 마찌 / SA）门行三元组两行全真、拒因记腿龄臂（链序在前）——与单测 G3 / D6e 一致。
- FA preFilter 区间并集两臂同为 age∈[0.25,∞)（红线 14：腿条件未动）。
- 清单里两臂都没成交的 4 张（与本案无关、现行代码下已不买）：「4」`0xe2b2ef69…7777` act_front_low（归 unfired）/ 红果 `0x7e3ace49…7777`、币安一直都在 `0x7e99d2d9…7777` 归 normal 丢弃 / GCB `0x0f063eeb…7777` 零买信号（T291）。
- ⚠样本内（集合=案发样本上定线的那 260 张）；小集合只覆盖「首拒后不再买」方向（P19 `maxTriggers: 1`，37 张每张恰拒 1 次、无改道成交）。
- 留档：182 `scratch-t292/`（setup / serial / compare 日志）、本地 `logs/t292-ab/`；工具 `scripts/tmp-t292-setup.cjs` / `tmp-t292-compare.cjs` / `tmp-t292-serial-run.sh`；182 对照工作树 `richer-js-t292base`（`577ddb7f`）与 `richer-js-t292`（`317f7d3f`）留着。

*读法与余留*：
- P19 `signalGate.fpRetry: 0` / `maxTriggers: 1` → 门拒即终态不重评，静态≈引擎（差异只剩「首拒后被别的腿 / 类型稍后买成」）。
- 「等腿长到 30 秒再买」（把 P19 条件 `riseLegSec >= 15` 抬到 30）粗估≈原地不动（23 张短腿票 22 张的腿活到 30 秒、30 秒处价较原买价持平）——有效的是「拦掉」不是「等一等」。
- ⚠v91 + PT113 下的三窗 / 542 集合 / 集合窗 090d2d6d 全量基线未重跑（等用户指示）；样本内。
- 主包不变（v91），无需发版；注册表 policy 是代码——提交被 182 主树 pull 到即对新实验生效。

## T293 最后一分钟涌入的买单大多是超小额：tiny_buy_crowd（买前 60 秒原始买入 ≥5 笔 ∧ 单笔 <0.049B 占比 ≥75%）——仅 steady / 弱庄 激活（因子门 FP63 → FP64，注册表 PT113 → PT114；2026-12-02 用户裁定「那就按照 原始笔数 >=5 落吧」+「minTickBnb = 0.001 感觉可以稍微大一点」「在这个因子里头」；主包不动；代码 `6c8376f2` + 读点无上界修正 `8a7203a7`）

*形状与依据*：见上方「上涨腿内钱包数 × 结果诊断·续」三段（①「全部都是超小额」不成立 ②「大多数」稳定负格 ③ 尘线）——案源 链上领头羊 `0xc2867c3e60cd53b7d9a8b1eceb6d7dd72e347777`（w1102 `a47a80a9`，P19，−15.25%：最后 60 秒 13 笔买入、11 笔 <0.05B）。用户的四轮修正（「或者说大多数都是超小额」→「同块同额捆绑视为一个钱包」→「≥5 笔卡得低」→ 看完三数法对照后回到「原始笔数 >=5」）与尘线裁定全部落在下方口径里。

*落码*：
- FA 两键（`FourMemeFactorAggregator.js`，`_tinyBuyCrowdFactors` 活动环 `_activityEvents` 纯读一次遍历、now 注入）：
  - `buyCount60s`=买前 60 秒内、单笔 **≥ 尘线 0.0029B** 的买入笔数——**原始笔数口径**（不去重钱包、不合并同块同额捆绑；窗内 0 笔=0 有证据零值）；
  - `tinyBuySharePct60s`=其中单笔 **<0.049B** 的占比 %（窗内 0 笔=null 缺证据 → 臂 fail-open）；
  - **尘线过滤在键内而不只靠 collector**：实时 collector 不把 < `minTickBnb`(0.001) 的尘 tick 喂 FA、回放主循环却对全部行调 `processTick`——两端活动环形状不同；键内统一按「≥ 尘线」过滤后回放≡实时；
  - **读点无上界**（`8a7203a7` 修正，act* 窗同款「无上界容忍」）：实时买评估走 `buildFactorMap(token, Date.now())`——now 是墙钟、tick.ts 是区块时间，首版照 `crowdWallets30s` 写的 `e.ts > now` 上界会在墙钟略滞后时把刚到达的 fire tick 自己排除（实时比回测少数笔）；环里只有已到达的行，无前视，回放 now=当前 tick 时刻环内恒无更晚的行 → 对回放零行为变化（验收臂逐票相同）；
  - 三线（窗 60000ms / 尘线 0.0029 / 小额线 0.049）=FA 模块常量，静态挂载 `TINY_BUY_CROWD_LINES`（单测对锁；调线=改常量 + bump FP 版本）；FactorBuilder 快照透传两键。
- 因子门 **FP63 → FP64**（`factor-pre-buy-check.js`）：`tiny_buy_crowd`「参与结构·最后一分钟涌入的买单大多是超小额」——`buyCount60s >= 5 AND tinyBuySharePct60s >= 75`（线值 `TINY_BUY_CROWD_MIN_BUYS` / `TINY_BUY_CROWD_MIN_SHARE_PCT`）；键缺席 fail-open；ACTIVATION_ONLY，追加在显式激活臂末位（与 `crowd_buy_in` 同命中时由后者领拒因；与 T292 腿龄臂同命中由 `rise_leg_too_short` 领拒因）；类别 participation（与「买前涌入钱包过多」同族：那边量人数、这边量单笔金额结构）；信号页镜像 `experiment_signals.js` 同步。
- 注册表 **PT113 → PT114**（`point-type-router.js`）：`steady_trend_climb` 与 `suspected_weak_zhuang` 的 `factorCheckArmActivate` 末尾各加本臂（替换式清单 11 → 12）。弱庄 policy 同 steady 的不变式保持——**与 T292 两臂不同，弱庄会命中**（三窗 v88 弱庄 5 张 1 胜 Σ −0.0951 B）。
- **判据（类型命中条件）/ P19 腿条件 / 主包（v91）零改动**——触发是触发、过滤是过滤；FA preFilter 区间并集不受影响（红线 14）。
- **只针对持续上涨 / 弱庄**：未火 / 信念坑 / 高活回调等类型不激活（未火类型在全部 375 张里唯一命中是一张赢家 蝴蝶神火 +8.7%；逐类型扫描单测锁）。
- 单测：新增 `_test_tiny_buy_crowd_arm` 38 条（FA 两键：探针 / ★案源本尊逐笔转写 13 笔·84.62% / ★无上界事故现场反证 / ★尘线与小额线边界 / ★原始笔数口径与 crowdWallets30s 捆绑合一对照 / 先喂后读 as-of / 环裁剪不穿窗 / 臂真值表 / ★★「成交多但不是超小额」事故现场反证〔去掉占比子句=这些票全被拦〕/ 12 张命中票逐键转写 / 激活范围与注册表真 policy 经引擎分派 / 对锁）；`_test_fp_arm_add_mix` +H 段 9 条；`_test_gate_layer` D6i~m（引擎级端到端：steady 拒 / 成交多非超小额放行 / unfired 只展示 / 弱庄拒 / 键缺席放行）+ 计数钉 51 → 52 门同步；FA 键集白名单；FP / PT 版本钉 15 件同步。
- 突变检验 17/17 被杀死（撤 steady 激活 → 4 个文件 24 条；撤弱庄激活 → 3 个文件 12 条；笔数线 5→4 / 占比线 75→70 / 去掉占比子句 / 不进 ACTIVATION_ONLY / onlyHits 漏接线 / 类别改 entry / FA 去尘线过滤 / 窗口 60000→30000 / 小额线 0.049→0.059 / FactorBuilder 不透传 / 删信号页镜像 / 版本回退 ×2 / **恢复 now 上界 → 2 条**）。全量单测：改动前基线（`317f7d3f` 干净工作树，补 `config/.env` 软链后串行跑）320 个文件 26 个存量失败；改动后（`8a7203a7`）321 个文件、同一批 26 个逐个相同=**零新增失败**。⚠并跑两套全量会因 `config/.env` 缺失与时序抖动（`_test_replay_yield`）出假差异——基线 worktree 须补 `.env` 软链、两套串行跑。

*引擎对拍*（小集合 `t293-tiny22`=`25c5bcb5-a028-47ef-bd0a-aacdde4c0783`：三窗 v88 成交票里含尘口径 ∪ 最终口径命中票的并集 22 张——本臂只可能拦到 v88 里成交过的票；主包 v91；配置克隆自 `ffe517c9`〔T292 对照臂：持续上涨 / 弱庄 / 未火 / 冷寂坑 / 信念坑 / 独舞激活，做市与高活回调关〕只换集合；对照 `9354fc61`〔`5c3e5a16`：PT113 / FP63〕vs 本臂 `64a02732`〔`62d5640e`：PT114 / FP64〕；两臂各在独立工作树串行跑，闸门=HEAD 硬断言 + 已跟踪干净 + 工作树内版本断言）：

| 臂 | 成交票 | 投入 | 净额 | ROI | 胜 | 大亏（≤−10%） |
|---|---|---|---|---|---|---|
| base（改动前） | 16 | 3.20 B | −0.2067 B | −6.46% | 5 | 7 |
| **t293（本臂激活）** | **6** | 1.20 B | **−0.0732 B** | **−6.10%** | 1 | **2** |
| Δ | −10 | | **+0.1335 B** | +0.36pt | −4 | −5 |

- 共有 6 票盈亏逐位相同；只在 t293 成交 0 张（被拒的票没有被别的腿稍后接走）。完整性三条（`[ERROR]` / `落库失败` / `因子门异常`）两臂全 0。
- **本臂拒 10 张**（base 盈亏 Σ −0.1335 B、4 胜 6 亏；引擎日志「因子门拒买 … tiny_buy_crowd」10 次，门行三元组全真）：亏 xFirmity −24.6% / 链上领头羊 −15.3% / SXSI −14.5% / POSTBOX −12.4% / 吉羊羊 −11.6% / ヤントウ羊头 −6.1%；赢 扁头 +4.4% / 🅿️ +7.2% / 黑洞燃烧 +4.9% / $FLYP +1.3%。**逐票归因：引擎 fire 帧两键读数与静态诊断逐票一致**（xFirmity 27 笔 / 77.78%、SXSI 50 / 92%、黑洞燃烧 24 / 91.67、链上领头羊 13 / 84.62%、🅿️ 11 / 81.82% …）。
- 清单 22 张里两臂都没成交的 6 张：T292 两臂拦 2（햄 볶는거야 起点 +34.5% / C泡泡 腿龄 25.2s）、normal 丢弃 3（加密生存指南 / 蝴蝶神火 / 币安一直都在——现行代码下这些票的成交帧已不归持续上涨）、未火活跃度门 1（하콩템 `act_front_low`）。即静态口径的 12 张命中票里 币安一直都在 / 하콩템 两张在现行代码下已不成交。
- **两臂都成交的 6 张（Σ −0.0732 B，1 胜 5 亏）=只靠尘买单（<0.0029）凑笔数的票**：heyi −22.7% / 豆介 −16.0% / 王者归来 −1.3% / FLAP股票 +4.4% / 🍆 0.0% / 相信币安 0.0%——尘线把它们的「笔数」挡在 5 以下。其中 heyi / C泡泡 的刷量单是 <0.001 的尘 tick（实时 collector 不喂 FA），任何 ≥0.001 的尘线都够不着；豆介 / 🍆 / FLAP股票 / 相信币安 / 王者归来 是靠尘埃单凑占比或笔数（把 <0.0029 的尘埃单算回后占比才过 75%）——降尘线都够不着，由 T294（见下）含尘口径互补臂接住。
- **验收臂** `99bffae0`（`8a7203a7`=对拍臂 + 读点无上界修正）：6 票、净额 −0.0732 B、ROI −6.10%、本臂拒 10 次，**与对拍臂逐票盈亏相同**——修正对回放零行为变化（同集合复拍亦零抖动）。
- ⚠小集合只覆盖「v88 里成交过的票」：T291 修键后新出现的成交帧不在集合里；样本内。

*读法与余留*：
- P19 `signalGate.fpRetry: 0` / `maxTriggers: 1` → 门拒即终态不重评；对拍里零改道（没有「首拒后被别的腿买成」）。
- 小集合上 ROI 只从 −6.46% 到 −6.10%：拦掉的 10 张本身就是净亏（−0.1335 B），留下的是尘刷票；臂的价值在「不接 heyi 之外的超小额顶价盘」，不在提高这个集合的胜率。全量效果须三窗 / 542 集合（静态预期：三窗现行仍买 360 张里 12 张 Σ −0.1916 B、大亏 6 → 0）。
- **⚠v91 + PT114 下的三窗 / 542 集合 / 集合窗 090d2d6d 全量基线未重跑（等用户指示）；样本内。**
- 尘线 0.0029 的已知代价=只靠尘买单凑笔数的票不拦（上表 6 张）。要拦 heyi 型「一个钱包刷 <0.001 尘单」须让 collector 把尘 tick 喂进活动环（只进活动环、不进价格 / 持仓链）——另一件事，未立项。
- 旁注：`crowdWallets30s`（FP59）仍带 `e.ts > now` 上界，实时墙钟略滞后时会少数最新一笔——本案未动，留档。
- 主包不变（v91），无需发版；注册表 policy 是代码——提交已在 origin/main，182 主树下一次 pull 即对新实验生效。
- 实验行 `9354fc61`（对照）/ `64a02732`（本臂）/ `99bffae0`（验收）、集合 `t293-tiny22`（`25c5bcb5`）、182 工作树 `richer-js-t293base` / `richer-js-t293` 留档，去留待裁。

## T294 最后一分钟买入多为超小额·靠尘埃单凑够：dust_padded_crowd（T293 的含尘口径互补臂）——仅 steady / 弱庄 激活（因子门 FP64 → FP65，注册表 PT114 → PT115；2026-12-02 用户看完 T293 小集合对拍后裁定「「只靠尘买单凑笔数」那这个情况我觉得再通过一个机制识别并挡住吧」+「挡住尘埃单本来的期望是摒除这种特别小的干扰，但是如果全部都是尘埃单，那就是另一回事了」；主包不动；代码 `bc7219db`）

*形状与依据*：T293（`tiny_buy_crowd`）拦的是「单笔 ≥ 尘线 0.0029B 才计」的口径，小集合对拍后留下的 6 张=**只靠 <0.0029 尘买单凑笔数**的票（heyi −22.7% / 豆介 −16.0% / 王者归来 −1.3% / FLAP股票 +4.4% / 🍆 / 相信币安）。用户据此要求再立一个机制挡住「只靠尘买单凑笔数」。三条量化结论（三窗 v88 现行仍买 360 张，快照近窗口径复算）：
- **字面「全部都是尘埃单」在成交票里不存在**：尘埃单占比 ≥80% 为 0 张、≥70% 仅 heyi 1 张——不能按「尘埃单占比」单独立线；
- **「尘埃单占比过半」是赢家形状**：≥50% ∧ ≥5 笔 = 13 张 8 胜 Σ +0.1919 B（Web3人生 +29.1% / ID heyi +28.8% / 蝴蝶AI +26.3% / ギュウライ +22.2% / 蝴蝶躺赢 +16.3% …）——拦了亏钱；
- **可拦的是「最后一分钟没有像样买入、小额与尘埃单凑过线」这一族** = 含尘口径的 T293 规则。静态：含尘口径 20 张 5 胜 Σ −0.3343 B（逐窗 −0.1063 / −0.1291 / −0.0988、大亏 10 / 大赢 0），其中 T293 已拦 12 张，**本臂增量 8 张 1 胜（FLAP股票 +4.4%）、中位 −8.7%、大亏 4 / 大赢 0、Σ −0.1427 B**（逐窗 −0.0369 / −0.0369 / −0.0691）；542 集合同口径增量 3 张 0 胜 Σ −0.0775 B。增量 8 张：FLAP股票 +4.4% / 🍆 0.0% / 相信币安 0.0% / 王者归来 −1.3% / 豆介 −16.0% / C泡泡 −17.2% / 햄 볶는거야 −18.5% / heyi −22.7%。事后路径：增量票买后 5 分钟末中位 −16.8%（其余 −0.9%）、5 分钟内最高中位 +2.2%（其余 +18.4%）。
- 检验（如实）：事先指定格对 T293 未拦池（348 张）同规模随机子集 p=0.0070；含尘网格（下线 0/0.001 × 门槛 4/5/8 × 占比 67/75/90/100%）最大统计量校正 p=0.053；嵌套留一窗三折里两折选中本格（N≥5 ∧ 占比≥75%）且留出窗皆负（w1003 −0.0369、w1102 −0.0691）、一折训练窗选了邻近的 67% 格（留出窗 +0.284 B=不成立）——**75% 线是孤岛，放宽到 67% 或门槛降到 4 翻正**。

*落码*：
- 因子门 **FP64 → FP65**（`factor-pre-buy-check.js`）：新增显式激活臂 `dust_padded_crowd`「参与结构·最后一分钟买入多为超小额·靠尘埃单凑够」——**T293 同一条判据**（买前 60 秒买入 ≥5 笔 ∧ 单笔 <0.049B 占比 ≥75%）在**含尘埃单**口径上命中 ∧ 上一臂 `tiny_buy_crowd`（FA 两键、键内尘线 0.0029）未命中 → 拦。**数据源=门层快照近窗**（含 collector 尘 tick：实时 collector 行环对尘 tick 照常 `_ringPush`、只是 `_feedFa` 不喂；回测 tick 索引全量——两端同源），故本臂**不读 FA 键做统计、只读 FA 两键判上一臂是否已命中**。两个纯函数：`lastMinBuyStatsAll(snapshot)`（近窗口径 (tEnd−60, tEnd] 逐字同款 buy-point-snapshot `bpTEndOf`/`bpInWin`；金额非正 / 非数=坏行不计；快照无 dt → null）+ `armDustPaddedCrowd(tf, snapshot)`。三镜像线（窗 60s / 小额 0.049 / 尘线 0.0029）与 FA `TINY_BUY_CROWD_LINES` 逐值对锁（因子门模块零依赖 FA）。**两臂互补**：上一臂命中则本臂不命中（同一信号两门行不同时 blocked，T293 已拦的归 T293）；并集恒等于含尘口径（上一臂键缺席时本臂独自判，不留缝）。ACTIVATION_ONLY，追加在显式激活臂末位（`tiny_buy_crowd` 之后）；类别 participation。
- 注册表 **PT114 → PT115**（`point-type-router.js`）：`steady_trend_climb` 与 `suspected_weak_zhuang` 的 `factorCheckArmActivate` 末尾各加本臂（替换式清单 12 → 13）。弱庄 policy 同 steady 的不变式保持；**与 T293 同激活面**（未火 / 信念坑 / 高活回调等类型不激活）。
- **判据（类型命中条件）/ 主包（v91）零改动**——触发是触发、过滤是过滤；FA preFilter 区间并集不受影响（红线 14）；信号页镜像 `experiment_signals.js` + 模板 `?v=441 → 442`。
- 单测：新增 `_test_dust_padded_crowd_arm` 40 条（`lastMinBuyStatsAll` 近窗口径 / 含尘与小额线·尘线边界 / 坏行 / null 语义 / ★heyi 案源帧 / ★8 张增量票计数转写 / ★T293 的 12 张命中票归 T293 / ★★事故现场反证〔拿掉快照里的尘 tick=本臂瞎掉〕/ ★「尘埃单占比过半」赢家不拦 / ★随机暴力对拍 2925 组两臂互补·并集=含尘口径 / 激活范围与注册表真 policy 经引擎分派 / 镜像三线对锁 / 引擎接线源码锁 / 三 collector 尘 tick 入环跨文件对锁 / 真快照构建器 + 真 FA 两端口径端到端）；`_test_fp_arm_add_mix` H 段（清单与版本锁）；`_test_gate_layer` D6n~s（引擎级端到端：steady 拒 / 两臂互补 / unfired 只展示 / 弱庄拒 / 键缺席不留缝 / 无尘不误拦）+ 计数钉同步（52 → 53 门、67 → 68 行、参与结构 8 → 9 门、显式激活臂 10 → 11）；FP / PT 版本钉 15 件同步。
- 突变检验 19/19 被杀死（撤 steady / 弱庄激活、去互补子句、尘埃单不计、小额线 0.049→0.059、窗口 60→30、尘线 0.0029→0.0019、不进 ACTIVATION_ONLY、onlyHits / buildFactorGates 漏接线、类别改 entry、版本回退 ×2、删信号页镜像、引擎接线去掉 fire 因子表 / prebuilt 快照、共享笔数线 5→4、占比 ≥ 改 >、统计函数不认卖出定 tEnd）。全量单测：基线（origin/main `1eab1bbf` 干净工作树 + `config/.env` 软链串行跑）321 个文件 26 个存量失败；改动后 322 个文件 27 个失败=26 存量 + `_test_replay_yield`（时序抖动，隔离复跑 3 次 2 过 1 挂，与本改动无关——它只测回放主循环，本改动不碰）→ **零新增失败**。

*引擎对拍*（小集合 `t293-tiny22`=`25c5bcb5`：三窗 v88 成交票里含尘口径 ∪ 最终口径命中票并集 22 张；主包 v91；配置克隆自 `ffe517c9` 只换集合；**base=验收臂 `99bffae0`〔`8a7203a7`：PT114 / FP64——T293 已激活〕，本臂 t294=`4a6f60b6`〔`bc7219db`：PT115 / FP65〕**；两臂各在独立工作树串行跑，闸门=HEAD 硬断言 + 已跟踪干净 + 工作树内版本断言；base 先复跑（`cda88055` @ `8a7203a7`）确认集合确定性——与 `99bffae0` 逐票同 6 票，无集合漂移）：

| 臂 | 成交票 | 投入 | 净额 | ROI | 胜 | 大亏（≤−10%） |
|---|---|---|---|---|---|---|
| base（T293 已激活，T294 未激活） | 6 | 1.20 B | −0.0732 B | −6.10% | 1 | 2 |
| **t294（本臂激活）** | **0** | 0 | **+0.0000 B** | — | 0 | **0** |
| Δ | −6 | | **+0.0732 B** | — | −1 | −2 |

- **本臂拒 6 张**（base 成交的 6 张全部被 `factor_gate_dust_padded_crowd` 拒，逐票=同一 P19 信号 `buy_16_19`、type steady_trend_climb；fire 帧两键与静态逐票一致）：FLAP股票 +4.4%〔FA 16/68.75% → 含尘 20 笔·尘埃单 4·占比 75%〕/ 🍆 −0.9%〔2/50% → 含尘 5 笔·尘 3·80%〕/ 王者归来 −1.3%〔6/50% → 含尘 12 笔·尘 6·75%〕/ 相信币安 −0.0%〔10/70% → 含尘 12 笔·尘 2·75%〕/ 豆介 −16.0%〔8/62.5% → 含尘 12 笔·尘 4·75%〕/ heyi −22.7%〔4/50% → 含尘 18 笔·尘 14·88.89%〕。门行三元组全真；被拒前这些票在 base 里的 P19 信号 `executed=true`，t294 里 `executed=false` + `execution_reason=factor_gate_dust_padded_crowd`。
- **两臂互斥无误**：T293 的 11 张 steady/弱庄 命中票仍由 `tiny_buy_crowd` 拒（本臂不抢拒因）；两臂不同时 blocked。C泡泡 / 햄 볶는거야 两张含尘口径命中票在 base 已被 T292 两臂拦（不在 base 成交集里），本臂不影响它们。
- **零改道**：6 张被拒后无「稍后被别的腿买成」——被拒后的接棒信号（如 heyi `buy_10_11`、豆介 `buy_3_4` 等）全部归 normal 丢弃（T274）；只在 t294 成交 0 张。完整性三条（`[ERROR]` / `落库失败` / `因子门异常`）两臂全 0。

*读法与余留*：
- P19 `signalGate.fpRetry: 0` / `maxTriggers: 1` → 门拒即终态不重评；本臂只在「T293 已拒之外」多拦，两臂互补、无改道预期。
- **⚠v91 + PT115 下的三窗 / 542 集合 / 集合窗 090d2d6d 全量基线未重跑（等用户指示）；样本内。**
- 本臂是 T293 的姊妹臂：并集恒等于「含尘口径的 T293」；T293 挡的是「单笔 ≥0.0029 的超小额顶价盘」，本臂补上「尘埃单把笔数 / 占比凑过线」的那一族。
- 主包不变（v91），无需发版；注册表 policy 是代码——提交在 origin/main，182 主树下一次 pull 即对新实验生效。

## T295 开盘捆绑块占比过高→断头台：launch_bundle_dom（出生窗捆绑块占窗买 dom≥30 单轴）——仅 steady / 弱庄 激活（因子门 FP65 → FP66，注册表 PT115 → PT116；2026-12-02 用户看 dom≥30 的 steady 成交票信号页「卧槽，这一个策略居然命中了这么多断头台的票」「所谓断头台就是快速瀑布砸盘」→「形成一个新的因子门控吧，落到持续上涨臂」；主包不动）

*形状与依据*：用户看 steady 成交票信号页，发现「开盘密集拿筹码 → 拉高 → 断头台（快速瀑布砸盘）」一族。三窗现行基线（`t290-base` w1003/w1019/w1102，主包 v91 + PT113）steady 成交 226 张里，`dom`（= launchBuyBundleDominancePct / T178 口径：出生窗内「≥5 尘线钱包同块买入」的尘线钱包买入合计 ÷ 出生窗总买入 ×100）≥30 的 11 张：6 负 5 胜、净 −0.058B、ROI −2.64%。**买入后快速瀑布砸盘**（10s 窗最大跌幅）验证了用户直觉：dom≥30 的 11 张买入后 10s 窗跌幅均值 28.4%、跌≥15% 9/11、跌≥20% 7/11；对照组 dom<30 的 214 张跌≥20% 仅 50%（107 张）——dom 高是「快速瀑布砸盘」的集中前兆。

- **两轴拆解（为何是 dom 单轴，不是 wave 或直线拉）**：①`wave`（首2s 钱包数）单轴不成立——wave≥8 的 7 张里 dom=0（纯散户自然挤入）的 3 张全赚 +11.31%，dom>0 的 4 张 −6.65%（`launch_squad` T180 设计注释「占比轴才分离」同款结论）；②`riseConcentrationPct`（腿内最大 10s 桶涨幅占比=直线拉）在 steady 里**反而正相关**（≥60 的 52 张 ROI 30.63% vs <40 的 80 张 14.60%）——「直接往上拉」本身是好形状，坏的是「开盘团伙同块扫筹」。
- 大亏 3 张：BNB时代 0xbfe80d15…7777 −16.94%（dom 33.1）/ 链上领头羊 0xc2867c3e…7777 −15.25%（dom 50）/ SXSI 0xc3cda407…7777 −14.48%（dom 38.6）。同档也有赚的（BNB国库 dom 65.6 +10.5%、圣火喵喵教 dom 44 +13.4% 但经历深回调）——用户判定基于**盘形**（断头台/快速瀑布砸盘）而非最终盈亏：深 V 拉回也是危险盘形，一起拦。dom 不是单调负桶（dom≥40 打平），但「开盘团伙扫筹→瀑布砸盘」的机制先验清楚，按用户裁定落。

*落码*：
- 因子门 **FP65 → FP66**（`factor-pre-buy-check.js`）：新增显式激活臂 `launch_bundle_dom`「组织性·开盘捆绑块占比过高（断头台前兆）」——判据 `snapshot.buyDerived.launchSquad.domPct >= 30` **单轴（不看 wave）**，与 `launch_squad`（wave≥8 ∧ dom≥30 常规臂）的分野=首波钱包数不足 8 但 dom 高的票（团伙分块分批扫筹）同样拦。键源与 `launch_squad` 同数据源同 null 语义（截窗未覆盖出生段/零买 → fail-open 不冒充）；常量 `LAUNCH_BUNDLE_DOM_MIN_PCT=30` 与 `LAUNCH_SQUAD_MIN_DOM_PCT` 同线（T178 dom 口径单一真相源）。ACTIVATION_ONLY，追加显式激活臂末位；类别 organized。
- 注册表 **PT115 → PT116**（`point-type-router.js`）：`steady_trend_climb` 与 `suspected_weak_zhuang` 的 `factorCheckArmActivate` 末尾各加本臂（替换式清单 13 → 14）。弱庄 policy 同 steady 的不变式保持；与 T292/T293/T294 同激活面。
- 判据（类型命中条件）/ 主包（v91）零改动；FA preFilter 区间并集不受影响（红线 14）；信号页镜像 `experiment_signals.js` 加 `launch_bundle_dom: 'organized'`。
- 单测：新增 `_test_launch_bundle_dom` 26 条（判据真值表 domPct 29.9/30/30.1/0 / ★不看 wave / launchSquad 缺失与 domPct 非数字与 snapshot 缺失 fail-open / 注册锁 / ★注册表全类型防线〔仅 steady / 弱庄 激活〕/ resolveGateActivation 映射 fp=skip / 经真门层分派拒 / 突变撤激活=放行 / ★wave<8 但 dom 高=本臂拦 launch_squad 不命中〔互补〕/ 门行文案对锁 / 信号页镜像）；`_test_fp_arm_add_mix` / `_test_factor_prebuy_check` / `_test_gate_layer` / `_test_point_type_router` / `_test_crash_form_gate` / `_test_dust_padded_crowd_arm` / `_test_tiny_buy_crowd_arm` / `_test_leg_gap_split_shape` 等版本钉与计数钉同步（FP65→FP66、PT115→PT116、显式激活臂 11→12、GATE_ARM_CODES 53→54 门、门行 68→69）。

*读法与余留*：
- **⚠样本内、未跑引擎对拍**：本臂按用户裁定先落码；静态口径=三窗 steady 成交 226 张里 dom≥30 的 11 张净 −0.058B（拦 11 张、其中 5 张最终盈利会一起被拦——用户知情「断头台盘形即使深 V 拉回也不买」）。三窗 / 542 集合 / 集合窗全量引擎 A/B 待用户指示。
- 本臂与 `launch_squad` 互补：wave≥8 ∧ dom≥30 的票两臂都命中（`launch_squad` 常规臂链序在前、非 steady 类型仍由它拦）；steady/弱庄 里 `launch_squad` 被 skip，靠本臂显式激活拦 dom≥30 单轴。`launch_squad` 判据本身未动（非 steady 类型行为 bit 不变）。
- 主包不变（v91），无需发版；注册表 policy 是代码——提交在 origin/main，182 主树下一次 pull 即对新实验生效。

---

**T296 纠正过错式买入两臂（未激活）：下跌止损后·涨势恢复回补 + 断流后·交易流恢复回补（2026-12-02 用户「很多地方卖飞了」+「如果是因为止损卖出，那么就因为涨势恢复买入，如果是因为断流卖出，那么就因为交易流恢复买入」；commit 本节所在提交）**

*来意*：延续首次买入判断、对卖出及时纠错——机械止损（断流 / 下跌）卖飞后允许再上车一次。两条触发各自独立成臂（两个 pointType 类型 + 两条 `buyPhase:'repeat'` 买腿），每票最多补一次、回补额度=卡牌上限 4 卡。

*前期定位*：T279 已落「通用再点火回补」（`stall_reignition_reentry`，P21，active:false 未激活——ROI 摊薄 + 收益聚焦）。本两臂是它的**细分收紧**：加离场锁存（`lastExitKind` 区分触发源）+「恢复上涨」确认门（`riseLegAmplPct >= 5`），对症 T279 弱点。

*离线探索（本地零 DB，通用回补臂四窗 421 回合；脚本 `scripts/tmp-reentry-recovery-study.cjs`）*：
- 回补对象 100% 机械止损：断流 214（54% 胜 / +2.44B / 边际 +5.70%）+ 下跌 181（41% / +1.62B / +4.47%）+ 弱庄 26（54% / +0.14B / +2.79%）+ **其它 0**（止盈/毕业零回补=quiet-reignition 天然只在机械止损后触发，本质就是纠错式）。
- 「恢复上涨」门强分离好坏：fire 时 `riseLegSec>0` 292 回合边际 **+6.20%** vs `=0` 129 回合 **+2.26%**；`riseLegAmplPct` 单调（5~10% +3.4% → 10~20% +8.1% → ≥20% +9.1%）。
- 加门 `riseLegAmplPct>=5`：边际 +4.99% → +6.20%、四窗净额保留 88~99.9%、大赢家保 89%（ampl>=10 只保 61%——甜蜜点 ≈5）。
- 分对象不对称：断流门提升大（→ +10.71%@ampl>=10）；下跌核心是「已涨回 vs 还在跌」（riseLegSec>0 +6.11% vs =0 +1.88%）。

*机制*：
- **FA 两键**：`lastExitKind`（最近一次策略卖出腿 kind，**覆盖写**——'stall'/'downtrend'/'weak_zhuang'/'other'；`classifyExitKind` 按卖腿 condition 签名判定：stall=`idleSecSinceLastSubstantialTick`、downtrend=`fallLegSecAfterEntry`、weak_zhuang=`entryWeakZhuangShape`、其余 other，无 condition 的引擎级止损/毕业卖归 other）/ `rebought`（已回补，**写一次**=跨腿每票补一次去重）。两键都进 FactorBuilder 时序快照白名单（锁存态不可离线重算，不落库即丢）。
- **引擎接线**（两引擎同款）：卖出成交点 `markLastExitKind(token, classifyExitKind(strategy))`；买入成交点 `buyPhase==='repeat'` → `markRebought(token)`。
- **注册表 PT113 两类型**（active:false，阶梯前两位）：
  - `downtrend_recovery_reentry`「下跌止损后·涨势恢复回补」判据 `boughtByPointType IS NOT NULL AND lastExitKind == 'downtrend' AND riseLegSec >= 5 AND riseLegAmplPct >= 5`；
  - `stall_recovery_reentry`「断流后·交易流恢复回补」判据 `boughtByPointType IS NOT NULL AND lastExitKind == 'stall' AND quietSpanMs >= 60000 AND quietSurgeSec <= 30 AND anchorTickIsBuy == 1 AND anchor15sMaxBuyBnb >= 0.05 AND riseLegSec >= 5 AND riseLegAmplPct >= 5`。
  - policy 全豁+塞单门（同 T279：回补信号锚前窗天然低活跃、常规门链必拦——T210 停滞再启动同款结构性冲突）。
- **主包 P22/P23**（priority 22/23，`buyPhase:'repeat'`、`maxExecutions:1`、`cards:4`），condition=类型判据 + `rebought IS NULL` + 三道门（价 ≤+50% / `athVsFloorPct<=120` / `max10sDropPct<=30`）+ 票龄 15~1200s 双边（下界 15s=首回合买腿最小下界，preFilter 区间并集红线）。

*卡牌额度*：止损/断流卖出=全清（`cards:'all'`），回补时持仓恒 0、额度恒满 4 卡。用户提的「卖 2 卡剩 2 卡最多补 2 卡」=部分减仓后补仓，是新的 buyPhase 语义，本案不做（用户「先搞 A，减仓后补仓之后再说」）。

*单测*：新 `_test_corrective_reentry.cjs` 30 项（classifyExitKind 真值表 / 两锁存 / 注册表逐字 / 腿形状 / preFilter 并集不变 / 未知因子 / 引擎接线源码锁）；改 `_test_reentry_leg`（排位+买腿数 20→22）、`_test_strategy_pack`（内容锁 P16~P23）、`_test_point_type_router`、`_test_point_types_picker`、`_test_weak_zhuang_system`、`_test_fp_arm_add_mix`（版本 PT112→PT113）、`_test_sell_debounce_leg_config`（买腿数+桩补 markLastExitKind）、`_test_fourmeme_fa_factors`（键白名单）、`_test_token_returns_point_type`（短名「跌后回补」「断流回补」）。

*现状与余留*：落码未激活（两类型 active:false、主包 P22/P23 未发版），现行买卖零行为变化（deploy dry-run 通过）。引擎 A/B 待跑（先小集合，542/三窗等用户指示）：现行现状基线 vs 臂1 vs 臂2 vs 两臂合。⚠样本内（同三批日期窗）、离线是条件分析非引擎 A/B、现行 P21 已带 ignition+价门增量可能更小。详档 memory `reentry-corrective-rebuy-study`。

**T296 续（v2/v3 + 续二，2026-12-02 迭代）**
- **v2（PT119）**：去 athVsFloorPct / currentVsLaunchPct 门（用户「athVsFloorPct<=200、currentVsLaunchPct<=100 可以去掉试试」+「再次买入点位距离卖出不能间隔太多交易，否则不是纠错」）→ 加 `secSinceLastExit <= 300` 纠错时效（卖出后 300s 内才回补）。
- **v3**：臂1 加回 `currentVsLaunchPct <= 120`（用户「止损币二次买回需要控制价格区间，高价不接回」——vsL>120 三笔全是接刀 −0.084B）。v3 A/B（w1104 窗口 11-02 14:00~11-04 22:00 北京时间，87 票）：base +1.1596B/6.66% vs both +1.4245B/5.84%（both 净额 +0.265B、ROI 略降）。
- **续二（PT120，本节）**：用户「止损后再次购入的时候，也同样需要检测上涨腿的质量。这个基本理念跟第一次购入一致」。把两回补类型判据与主包 P22/P23 腿条件里的「恢复上涨」从裸 `riseLegSec >= 5` 加严为首买持续上涨臂 P19 同款四道上涨腿质量门：① `riseLegSec >= 15 OR (chg5/10/30 全正 AND surgeStartSec >= 15)`（T246/T248 趋势确认，腿要持续）② `riseConcentrationPct < 85 OR IS NULL`（T252 时间版集中度）③ `tradedBlkConcPct < 60 OR IS NULL`（T249 块版集中度）④ `tradedBlkChg5Pct ∈ [0,40) OR bc<60 OR IS NULL`（T250 块窗涨幅带）；保留 `riseLegAmplPct >= 5`（回补的恢复上涨确认）。⚠数据（v2 17 笔跌后回补）接刀多为 conc=100 单桶集中短腿，但最大赢家 Muu-chan（+0.1310）是 leg 8.2s conc 100 短腿集中=反例，机械套首买 riseLegSec>=15 / conc<85 会误杀——17 笔样本太小不可拟合，落地原则性方案后回测看数据。单测判据常量对齐 + PT119→PT120（五文件版本断言同步）。余留：续二回测待跑（w1104 窗口 11-02 14:00 ~ 11-04 22:00 北京时间）。
- **续三（PT122，2026-12-03 用户 review 断流回补票信号页后两条反馈）**：①断流判定改（累计口径）——FA `lastSubstantialTickAt` 水位从「单笔 ≥0.01 才推」改「55s 窗口内累计 ≥0.01 才推」（buy+sell 合计、55s 窗口过期重置防跨窗凑额；用户「55 秒窗口内交易总额大于阈值即可，不一定非要一个交易」；断流腿 condition 不变仍 idleSec>=55；commit `7701ec99`）。②弱庄无承接排除——用户「断流卖出时若弱庄无承接门通过（确认弱庄）就不再买回；是通过弱庄无承接通过门获取信息，不是买入时被检测为弱庄币」：新增 FA 键 `lastExitWeakZhuang`（覆盖写，1=断流卖出时 weak_zhuang 通过门 hit）、两引擎卖出成交点 stall 分支从 `sellGate.gateLayer.rows` 提取 weak_zhuang 门 hit 锁存、P23 腿 + stall_recovery_reentry 判据加 `lastExitWeakZhuang != 1` 排除（commit `b440b322`）。
- **续四（PT124，2026-12-03 用户「把这个策略落定，回补两臂开启」）**：三窗引擎 A/B 回补贡献 w1019 +0.36B / w1102 +0.99B / w1003 无回补，方向为正。downtrend_recovery_reentry / stall_recovery_reentry 两类型 active:false → true，缺省即组装 P22/P23（不再需 --point-types 显式列出）；主包腿定义不变、无需重部署。commit `e4b6840e`（与并行会话 T298 同工作树，commit 交错——最终 HEAD 状态正确）。

**T297 卖出信号二分类：主动卖出 vs 状态检测 + 通过门机制（弱庄币重构，2026-12-03 用户裁定「为了支持进一步的策略，对卖出策略再做一个调整，将卖出触发的信号分为两类：①主动要求卖出 ②卖出状态检测」；commit 本节所在提交）**

*来意*：当前卖出体系只有一类信号 + 一类门（过滤门只拒绝）。弱庄币（T268）靠把 `entryWeakZhuangShape == 1` 写进卖腿 condition + 第九门 `weak_zhuang_heat_hold` 判断「变热→拦住」，无法扩展成统一的「持有一段时间后检查异常」体系。弱庄不一定是唯一要尽快卖出的形态，之后还会加更多形态。

*用户已确认的两条决策*：① 通过门发现「无异常」→ **记录留痕**（落「检测未通过·持有」信号，走现有 blocked 去重）；② SG5「弱庄变热保持」→ **并入通过门条件**，改为「弱庄币且未变热」的通过门（用户补充裁定「『弱庄变热保持』这个门改为『弱庄币且未变热』的通过门」）。

*机制（卖腿两类信号 + 门层两类门）*：
- **卖腿字段**（策略包，三防线同源 `normalizeSellKind`——loadStrategies 拒启 / validateLegs 400 / `_resolveStrategyPack` 启动防线）：`sellKind` 缺省 `'proactive'`（主动卖出，过滤门不拦即可通过）| `'detection'`（状态检测，过滤门不拦且通过门发现异常才执行）；检测腿必填 `passGate`（通过门 id，白名单 `SELL_PASS_GATE_IDS`），主动腿禁带、非卖腿禁带。
- **门层两类门**（`sell-gate-layer.js`）：过滤门 `blocked = hit ∧ activated`（拒绝）；通过门（`kind:'pass'`）`blocked = activated ∧ !hit`——hit=异常检出（应卖）、未检出→拦截留痕持有。不变式 `pass === !rows.some(blocked)` 两类统一。所有信号仍恒算全部门、只用法不同（主动信号下通过门不参与，offBy=not_detection_signal）。
- **弱庄币重构（首个检测形态）**：4 条腿 condition 去掉 `entryWeakZhuangShape == 1 AND` 前缀 → 检测腿（`realHoldDuration >= 60/180/300`、`profitPercent >= 50`）；新增通过门 `weak_zhuang` 判据 = `entryWeakZhuangShape == 1 ∧ actTotalBnb30s < 0.19`（弱庄且未热；act30 缺失 fail-open 归未热，与旧 SG5 一致）；删除过滤门 `weak_zhuang_heat_hold`。通过门排链首（检测信号「未检出」是首要拦因，须先于过滤门）。
- **行为等价 + 留痕**：弱庄·未热·到时→卖 / 弱庄·变热→拦（现经通过门不过+留痕）/ 非弱庄·到时→拦（通过门不过+留痕，**新增**——旧实现是腿不触发无痕）。「未通过」走现有 blocked 去重（连续拦截 per (token,腿) 只落首行）+ **照常起冷却**——既避免每 tick 重复检查，也避免宽条件检测腿（`realHoldDuration>=60` 对一切持仓真）长期遮蔽同优先级 `bundlePumpExit`（仅触发那一 tick 遮蔽、冷却窗口内让位）。**续（同日用户裁定「profitPercent>=50 这一臂只检测一次（或者把冷却时间改为1小时）realHoldDuration>=60/180/300 也是各检测一次（或者冷却1小时），这样每个代币一般情况最多也就四次主动检测」）**：四条检测腿 `cooldownSec` 60 → **3600（1 小时）**——四个检测点（60/180/300/profit50）各只检测一次、被拦后不反复重试（留痕最多四次；meme 币持有周期远短于 1 小时，实践等价于「只检测一次」）。语义变化：弱庄币变热被 hold 后不再每 60s 重新评估一次（1 小时后才再看），改由 180/300/profit50 三个后续检测点独立评估 + 5min 后交给常规卖腿体系。
- **classifyExitKind 同步**（T296 lastExitKind 锁存源）：弱庄签名由 condition 子串 `entryWeakZhuangShape` 改 `sellKind==='detection' && passGate==='weak_zhuang'`，保留 condition 子串兼容旧腿。

*版本*：门层 `SELL_GATE_LAYER_VERSION` SG5 → SG6；主包 v91 → v92（deploy dry-run 校验通过，`--commit` 在 182 执行）。通过门恒开（无 policy 维度、不随 factorSellFilter 配置开关——检测腿宽条件须恒过通过门，否则无条件卖出）。

*单测*：改 `_test_weak_zhuang_system`（C/D 段改通过门真值表 + D3/D5 源码锁）、`_test_sell_gate_layer`（链序 / 通过门 blocked=activated∧!hit / D1 随机不变式混检测腿 / G 段源码锁）、`_test_strategy_library_validate_legs`（新增 I 段 sellKind/passGate 真值表）、`_test_corrective_reentry`（A4b 弱庄检测腿新签名）、`_test_sell_debounce_leg_config`；冒烟 `tmp-signals-sell-gate-smoke`（R1 链序 + 通过门行渲染 + 补 T277 遗留的 fallLegSecAfterEntry 旧键）。

*余留*：主包 v92 尚未部署（182 `--commit`，前置校验按红线 15 硬断言）；行为等价对拍（弱庄·未热→卖 / 变热→持有 两类逐笔一致）+「非弱庄币」新增留痕行为核查待跑（先小集合，542/三窗等用户指示）。


---

**T298 做市识别重构：以「捆绑钱包+大额」为本（2026-12-03 用户逐票订正金狗集合做市标签 → 落定 bundleBlockDensityPct ≥50 + blockGapLe1Pct16）**

*来意*：`market_maker_rhythm_pit` 采集版（PT121）只留四节奏键（age≥3 ∧ act≥2.5 ∧ tps≥1.5 ∧ gap64≥85），把热门用户参与票也算进做市。用户反复纠正识别本质：**做市=机器捆绑钱包买（等额/非等额都算）+大额单**，不是「没有空块」更不是 tps；空窗要看形态形成后的近期节奏（启动阶段空窗豁免）。

*关键演进（用户逐票订正驱动）*：
1. 分离键最初判为 tps+actTotalBnb（「同块等额」被误判不分离）——**根因=登天猫/WISP 被误标成负例**（它们其实是做市）。标签订正后，捆绑密度成为最强分离器。
2. **「等额捆绑」→「捆绑钱包」**：用户「有些做市者不用等额捆绑，就是捆绑钱包；等额捆绑是明显特征，但非等额捆绑也没问题」→ 做市块不看「等额」，只看「同块 ≥3 钱包」（机器钱包簇）。
3. **gap64 → gap16**：用户「前期允许更大比例空缺，做市也要启动阶段，形态形成后没太大空缺」→ 近期 16 tick 窗口，启动空窗滚出。

*判据（PT123）*：`tokenAgeSec>=3 ∧ actTotalBnb>=2.5 ∧ tps>=1.5 ∧ blockGapLe1Pct16>=85 ∧ bundleBlockDensityPct>=50`；`bundleBlockDensityPct`=做市块（大额单≥0.3B ∨ 同块≥3钱包）÷买入块数（闭合块≥8 才出值）。

*标签订正（用户逐票）*：正样本剔除 AgentS/SHEN/iphone use（空窗太多/后期机器参与）；登天猫/WISP/BORU/柴犬/思/bi/超级汪汪队 归正（用户「都算是做市形态」）；登天猫/heyi(0xec2f) 判定可不召回。

*验证（金狗集合 case_ticks 重放，must-recall 23 票）*：density≥50 召回 100% / NEG 误杀 26% / 精确 43%；density≥55=96%（漏 cz4 密度/gap 错峰票）/20%；density≥60=87%/19%。

*版本*：`POINT_TYPE_VERSION` PT123（判据在注册表，主包不变）；同批并行会话 T296 续四 bump 到 PT124。

*单测*：新增 `_test_bundle_block_density`（捆绑钱包口径：≥3钱包等额/非等额、大额下界 0.3、块闭合、min8 null）；改 `_test_point_type_router`（H9 MM 夹具+负例）、`_test_fourmeme_fa_factors`（新键 bundleBlockDensityPct/blockGapLe1Pct16 登记）；版本断言随 PT124 同步。全过。

*余留*：①「慢涨价格门」未加——用户点名易盈利形态「价格增长偏缓」，精确率仍 43%，涨得快的 famous/闪电票漏进 NEG 待加价格上界；②做市交易策略腿（第二步）待识别稳定后单独立项。

---

**T299 做市买入规则三条 + 块级上涨腿两键（2026-12-03 用户看 20 张做市成交票信号页后「买入策略改进意见」）**

*来意*：识别（T298 bundleBlockDensityPct）已落定，但做市票的买入没做趋势/价格/开盘形状约束，易接盘。用户三条：①做市票也要检测上涨趋势（用上涨腿），拒绝非上涨趋势——做市币把单个区块当作一笔交易，块内卖出不影响腿，衡量腿质量（长度）②限制价格，太高点位不接（4% 0x52deaa2d）③缓慢拉盘/逐块逐步拉盘可接受，「迅速拉盘+首块巨量买入」不接受（꽁꽁 0x9c588f8b、币安生活 0x2e9a908e）。

*新 FA 键（块级上涨腿两键，T299）*：原料复用 T249 `_tradedBlockPrices`（有交易块末价链，同块末笔更新/新块 push，块内买卖自然抵消=「单块=一笔」）。`blockRiseLegSec`=严格块级上涨腿（末块起往回连续 price≥前一块的腿长，末块即跌→0）；`flexibleRiseLegSec`=灵活块级上涨腿（最长后缀内每点相对后缀内运行峰回撤 <FLEX_RISE_PULLBACK_PCT=5 的腿长，轻微回撤不断腿）。块<2 两键 null fail-closed。

*判据（PT125）*：`market_maker_rhythm_pit` 追加 `flexibleRiseLegSec>=10 ∧ currentVsLaunchPct<=300 ∧ firstBlockBuyShare<=0.5 ∧ launchBundleClusterSharePct<=40`。⚠阈值=「先砍一刀」的轻线（反例：币安生活 riseLegSec=0 下跌腿、4% curVs 58140% 数据 bug〔首笔 bnb_amount 已修，case_ticks 重同步〕、꽁꽁 首块占比 0.8/开盘簇 67.1），待三窗对拍后调。

*数据修复*：3 个 token（Мерген 0x5b5ec057 / 顺宝 0x75201498 / 4% 0x52deaa2d）首笔 bnb_amount 错误已修（110.95/99.86/13.62 → 0.603/0.343/0.208 B），case 集合 `mm-collect-t298-3w`（eace3644，121 票）已重同步。

*单测*：新增 `_test_block_rise_leg`（5 项：null/整腿/末块跌=0/轻微回撤不断/大回撤断）；改 `_test_point_type_router`（H9 MM 夹具+5 负例）、`_test_fourmeme_fa_factors`（两键登记）；版本断言 PT124→PT125（5 文件 10 处）。全过。

*余留*：做市卖出腿优化（大赢家拿住/亏损票早走）待单独立项。

**T299 续（2026-12-03 阈值重划——PT126 纯识别 → PT127 两条规则，用户「先去掉所有阈值再跑，再基于数据划分阈值」）**

*首跑翻车*：三条规则集合回测（62bf225e）把 121 票砍到 3 票、净额 −0.02%——阈值过重，几乎全砍光。

*PT126 纯识别基线*：撤销三规则（回 T298 识别口径），集合回测（4ad580e9）**117 票 +2.3438 B / 10.02% / 31.6%**。

*四键桶分析（117 票，fire 帧 trendFactors）×盈亏*——结论三条规则方向多错：
- **块级上涨腿两键（strict `blockRiseLegSec` / flexible `flexibleRiseLegSec`）均不分离**：做市币买点时刻块级上涨腿天然短（值分布 0×49 / 0.2×18 / 1.2×16 …），`blk==0` 的 49 票（42%）净 +0.567、flex 0.2 的 44 票 +1.283 是利润核心。要求 `≥N`（N=1/2/3/4/5/7/10）被砍桶**恒为正**；唯一净负桶是反向的「长腿 ≥7s」（追高，5~10 票 −0.236~−0.588，价格带 180~415%，与现价上限重叠）→ **两键整体放弃**。
- **firstBlockBuyShare 方向反了**：`<0.3` 差（71 票 −0.340、胜率 27%）、`0.5~0.9` 反而好（21 票 +1.14）、`>0.9` 极端差（3 票 −0.135）——原「首块巨量买入不接受」不成立 → **放弃**。
- **launchBundleClusterSharePct >40**：唯一干净一刀，5 票全亏 −0.417 → **保留 ≤40**。
- **currentVsLaunchPct**：`[80,300)` 是甜点区（76 票 +2.56）、`≥600` 差（11 票 −0.344）、原 `≤300` 过重（300~600 微正 +0.070）→ **放宽到 ≤600**。

*PT127 定稿*：`market_maker_rhythm_pit` 判据追加 `launchBundleClusterSharePct<=40 ∧ currentVsLaunchPct<=600`，砍掉块级上涨腿两键与 firstBlockBuyShare。集合回测（3aaf2dde）**102 票 +3.1051 B / 15.22% / 34.3%**（砍 15 票 −0.761 B，全部命中 lbc>40 或 curVs≥600，零误杀）；净额 +2.344 → +3.105（+0.761 B）。⚠样本=117 票、尾部桶（5/11 票）偏小，属样本内结论，未做留出验证。

*单测*：`_test_point_type_router` H9 夹具补 `launchBundleClusterSharePct:20` + 两规则负例（lbc 41/null、curVs 601/null）；版本断言 PT126→PT127。全过 148/148。`_test_block_rise_leg` 两键保留（仍计算、仅判据不再引用）。

---

**T299 续二（PT128~PT133 做市买入判据逐刀收紧，2026-12-03 用户继续逐票订正 + 落定最终条件）**

*来意*：PT127 两条规则（lbc≤40 + curVs≤600）落定后，用户在信号页继续逐票订正做市识别，指出三类仍漏进/误纳的面：①做市币不会太靠近发行价（curVs 下界）②做市=慢涨强做市（首块占比不能过高、捆绑密度要更严）③「代币很热额度大但捆绑交易缺失」的超活跃散户盘被误选进来。每刀都基于 fire 帧 trendFactors × 盈亏的桶分析边落边回测。

*判据演进（均落在 `market_maker_rhythm_pit` 类型判据，逐版 bump POINT_TYPE_VERSION）*：
- **PT128 curVs 加下限 ≥80**：做市商还没把价格做上去的坑是死坑（离发行价太近不做）——与 PT127 的 ≤600 构成价格带 [80,600]。
- **PT129 慢涨强做市**：加 `firstBlockBuyShare < 0.25`（首块买入占比不能过高=不是「首块巨量买入」的迅速拉盘）+ `bundleBlockDensityPct` 50→55。
- **PT130 块数下限 `tradedBlkCount >= 8`**（用户「下限定8，落进去」）：44 票内 <8 的 6 票 17% 胜率 −0.123 vs ≥16 的 23 票 48% 胜率 +0.666。
- **PT131 块跨度 `minMaxBlockSpan >= 8`**（用户「破发后一秒爆拉砍掉」）：从最低价块到买点前最高价块的块跨度（含两端）；NIGGALON 一秒爆拉底峰相邻跨度 5、3 张输家全部跨度 ≤6 净额 −0.136，慢涨票跨度大；tradedBlkCount≥8 不变。
- **PT132 捆绑 BNB 占比 `bundle2WalletBnbSharePct >= 60`**（用户「代币很热额度大但捆绑交易缺失→超活跃散户也会被选进来」）：同块 ≥2 钱包块的合计 BNB ÷ 买入块合计 BNB（BNB 加权，块数口径不分离）。初版线 63：35 票样本 <63 的 8 张全负 −0.645B、引擎实砍 11 张含 1 张边界赢家 0xf8f219cd → 用户裁定降到 60。
- **PT133 庄无钱门 `(actTotalBnb >= 3.75 OR currentVsLaunchPct <= 100)`**（用户「弱庄/分仓太小/庄无钱」+「弱庄币+低价也可以」）：强庄（actTotalBnb≥3.75）随便买、弱庄只在低价（curVs∈[80,100]，因下界已 80）买——0x5cca 弱庄+低价 +0.422 豁免召回、0x578a/0x3f7e/0xaec0/0x0ec2 弱庄+高价四张全负 −0.261 砍掉；下界 3.75 卡在赢家 0x5867=3.88 之下防误砍。

*最终判据（PT133）*：`tokenAgeSec>=3 ∧ (actTotalBnb>=3.75 ∨ curVs<=100) ∧ tradesPerSecSinceLaunch>=1.5 ∧ blockGapLe1Pct16>=85 ∧ bundleBlockDensityPct>=55 ∧ firstBlockBuyShare<0.25 ∧ tradedBlkCount>=8 ∧ minMaxBlockSpan>=8 ∧ bundle2WalletBnbSharePct>=60 ∧ launchBundleClusterSharePct<=40 ∧ curVs∈[80,600]`（policy 不变：factorCheckArms skip / actFront pass / cheatCheck skip / buyPoint stuffingOnly）。

*新 FA 键（三个）*：`tradedBlkCount`=全史有交易块数；`minMaxBlockSpan`=有交易块链里「最低价块↔最高价块」块跨度（含两端）；`bundle2WalletBnbSharePct`=同块≥2钱包块的合计 BNB÷买入块合计 BNB（与 bundleBlockDensityPct 同块闭合路径，0.01 尘门）。

*单测*：`_test_point_type_router` H9 MM 夹具同步补各新键；`_test_fourmeme_fa_factors` 登记三新键；`_test_bundle_block_density`/`_test_block_rise_leg` 补 minMaxBlockSpan/tradedBlkCount；版本断言 PT127→PT133（跨 PT128~PT133）。全过。

*余留*：三窗全量回测 + 做市卖出侧优化（下一步，见 T299 续三）。

---

**T299 续三（SPT3 做市币止损卖出体系 + mmStopLoss 卖腿，2026-12-04 用户「给做市商币单独卖出 point Type」）**

*来意*：做市币买入判据（PT128~PT133）落定后看卖出侧——做市票的 −20% 止损信号被卖出过滤门（famous/聪明钱/机器在场）挡住卖不掉。用户裁定「给做市商币一个新的卖出 point Type（直接基于买入 point Type 就可以），然后例如 famous 入场之类的过滤门就不要阻挡了」。

*SPT3 四修（判据演进）*：
1. **SPT3 初版**：做市币首档，famous/聪明钱/机器在场门全部跳过（skip）。引擎 A/B **−1.28B 负**——这三个在场门其实在**保护赢家**（做市票涨势中 famous/聪明钱在场，跳过=把赢家也卖了）。用户「就是应该『只在亏损时跳过』」。
2. **SPT3 续**：改名 `market_maker_loss`「只把输家划分进来」。初判据 `profitPercent < 0`（浮亏即卖）引擎 A/B **−0.13B 负**——「pp<0」分不开「回调中的赢家」和「真输家」。用户「不能 pp<0 就卖，所谓输家也不是这么简单判断的」。
3. **SPT3 续二**：改用回撤深度 `drawdown ≤ -50`。用户「回撤深度参数…合理区间 30%~40%」「还是要基于数据看的」→ 随即「等一下，这里的回撤深度，不如改为亏损比例」——回撤深度被否，改亏损比例。
4. **SPT3 续三（定稿）**：`profitPercent <= -25`。用户「后期快要出内盘往往还有一波回撤，其实这个快卖策略，只是针对止损罢了」+「亏损比例阈值 ≤-25，适当 debounce，本策略不完全针对这一批数据」（阈值扫描峰值在 ≤-20，用户取更稳健的 −25）。浅亏/洗盘 <25% 不卖，走市值档照常护盘。

*机制（两条通道，判据同款）*：
- **卖出点位类型 `market_maker_loss`（SELL_POINT_TYPE_VERSION SPT3）**：排在市值五档**首位**（阶梯首匹配优先认领）。判据 `boughtByPointType == 'market_maker_rhythm_pit' AND profitPercent <= -25`；policy=`{famousHold:'skip', smartHold:'skip', machineHold:'skip'}`——亏过 25% 大概率做市者已跑，大户在场门不拦（三个在场门仍保护其它卖出信号）。`boughtByPointType`=FA 写一次键（买入成交点 `markBoughtByPointType` 按信号点类型锁存、首买定终身，复用既有键），卖腿条件引用它不影响其它策略（用户「可以把买入 point Type 放入到因子条件中，这样不会影响到其它策略」）。
- **卖出腿 `mmStopLoss`（T299 续，追加卖腿数组末位，位置 id sell_17_1）**：同判据、`cards:'all'` 全清（用户「条件满足全清没有问题」）、priority 1、冷却 10s、确认窗 `sellDebounce` 2500ms·≥3tick·上限 60s（用户「如果定 ≤−20 的话，那我认为是要确认窗的…误伤代价偏大…适当 debounce」）。null 语义：boughtByPointType 非做市 / profitPercent null → 恒 false 不触发 fail-closed。
- **配套**：T246 做市形态失去豁免（famous/smart 不拦）的签名从触发腿 condition 迁移到 `boughtByPointType == 'market_maker_rhythm_pit'`（与 SPT3 判据同源，判据形状 gap64<75 ∨ idle≥55 保持原样）。

*主包版本*：trading-standard-v1 → **v99**（182 `--commit`，deploy dry-run 校验通过）。

*验证（三窗全量回测，v99 + 做市臂激活；用户「不用对比基线，只跑最新的策略就好了」= 本轮为最新策略单臂，无同窗基线 A/B）*：
- w1003 **147 票 / 胜率 57.1% / +8.8779 B / +26.42%**；
- w1019 **94 票 / 54.3% / +4.3050 B / +18.72%**；
- w1102 **93 票 / 55.9% / +3.4912 B / +15.18%**；
- 合计 **334 票 / +16.6741 B**。
- 完整性：w1019/w1102 三条全 0；w1003 有 29 条 `[ERROR]` = `strategy_signals.token_symbol varchar(100)` 溢出（37 个 zalgo/unicode 乱码 symbol 票的 BUY 信号行插入被拒丢弃，全部 status=monitoring 从未买入、0 成交，**盈亏不受影响**）——既有 schema 问题，待后续加宽 token_symbol 列或写入侧截断。

*单测*：`_test_sell_point_type_router`（SPT3 首位排位 + market_maker_loss 判据 + policy skip）、`_test_sell_debounce_leg_config`（18 腿 + mmStopLoss 确认窗三键）、`_test_sell_gate_layer`、`_test_signals_leg_lookup`、`_test_point_type_router`（版本断言 PT133）、`_test_fourmeme_fa_factors`（boughtByPointType 键）。

*余留*：① 本轮三窗回测跑在含 `pump_arm_hold` 门的 SG6 代码上——并行会话已另行提交「删除泵失衡臂整族」（commit 02d22205，SELL_GATE_LAYER_VERSION SG6→SG7、删泵失衡臂门 + T113 自入场累计净买三键 sinceEntryNetBuyRatio 族），若采用需对三窗重跑；② `token_symbol` 列加宽待裁定。

---

## T300 实盘开启前引擎全链路 Review 与九项缺陷收口（D1–D9，2026-12-04）

*背景*：系统自 2026-11-05（v74 旧形状）停止实盘后，T120~T299 全部演进均在 `BacktestEngine` 上验证，现形状主包（`trading-standard-v1`）从未在 live 运行。实盘重开前逐项对拍 `FourMemeWssTradingEngine`（live/virtual）与 `BacktestEngine`，确认策略/门层核心逻辑全部经 `AbstractTradingEngine`/FA 共享无遗漏，同时暴露 2 处致命、5 处高危、2 处低危缺陷；用户裁定「D1–D9 全部修 + machine_hold 接进回测（基线之后重跑）+ 链上成功后记账失败保持成功语义并大声报错」。

*九项修复*：
1. **D1（致命）`_initializeDataSources` 丢失三段启动调用**：`0c748efd`（11-24 T233 P2 清理）误删、`ec8ce382`（11-28）只恢复方法体未恢复调用（发生在 11-20 实盘对齐审计之后）→ `this._trader` 恒 null（每笔 `_executeBuyLive` 抛 TypeError、3 次拉黑）、`_loadHoldingsLive`/`_loadHoldings` 永不调用（重启后持仓变死仓）、`this._burstCooldown` 恒 undefined；且引擎日志照常打印「🚀 事件循环已启动」不自曝。修复：按 `0c748efd~1` 原文补回 `this._burstCooldown` 解析段（置于 `burstCooldown` interval 守卫之前）、`if (this._isLive) await this._initializeLiveTrader()` 与 `await (this._isLive ? this._loadHoldingsLive() : this._loadHoldings())`（置于启动汇总行之前，顺序由源码锁锁定）。
2. **D2（致命）`factorSellFilter` 缺失/关时 `weak_zhuang` 通过门被早退绕过**：`AbstractTradingEngine._factorSellFilterEvaluate` 首行 `if (!this._factorSellFilterCfg) return {blocked:false}` 在调用 `judgeSellGateLayer` 前即早退（`judgeSellGateLayer` 本身已支持无配置下检测腿仍过通过门）→ 无 `factorSellFilter` 实验（如 web 创建页建的 live 实验）里，非弱庄 +12% 正常持仓持有 61s 即被 `weakZhuangTime60`（`realHoldDuration>=60`）全清。修复：早退收窄为 `if (!this._factorSellFilterCfg && !_detectionLeg)`；拦截日志对 `weak_zhuang` 走专属格式避免 `info=null` 吐 `undefined`；非检测腿零日志原形状保持。
3. **D3（高）live 买入成交行缺 `metadata.pointType` 且重启恢复断链**：virtual `_executeBuy` 写了 `pointType` 但 live `_executeBuyLive` 漏写；`_loadHoldingsLive` 构造 `lastBuy` 漏带 `metadata`；virtual `_loadHoldings` 亦漏带 `pointType` → 重启后做市仓位 `mmShapeBreak`/`mmStopLoss` 永不触发。修复：三处补齐透传 + 落锚日志追加 `买入臂=`；`entryWeakZhuangShape` 按 FA 既定契约重启不伪造锁存保持 fail-closed。
4. **D4（高）fpRetry 续跑成交 `markEntryActivity` 时间锚错**：WSS `_evaluateBuyPath` 每次重建 `signal`（`timestamp: new Date()`），续跑成交锁存到重试时刻而非原 fire（ABS 注释称「实时持原 signal 对象」与代码不符）。修复：WSS 续跑分支取 `opts.resume.signalRegisteredAt`，缺省保持 `signal.timestamp`（fire 时刻）；更正 ABS 注释。
5. **D5（高）链上成交后 `trade.save()` 抛异常把真实成交判成失败（买卖对称）**：卖出 `_executeSellLive` 无 try/catch 穿透到 `_executeSell` catch → 跳过 `markAsSold`/卡账本/轮账本/`clearBuyState` = 僵尸仓；买入 `_executeBuyLive` catch 调 `_registerBuyFailure` 返回 false → 不 `markAsBought`/`setBuyState`、重复买入 3 次误报买入熔断。现实触发=长名/zalgo 票 `trades.{token_symbol,input_currency,output_currency}` varchar 溢出。修复：模块级 `_liveSaveTradeRow(self, trade, direction, signal, txHash)` 接住 `save()` 异常（覆盖 buy/sell/dust 三处），保持成功语义不触发连败/熔断，大声打 `logger.error` 专属可 grep 标签 `[LIVE_TRADE_ROW_LOST][buy|sell|dust]` 并写明「需人工核对」与重启恢复后果；配套 `scripts/sql/migrate-token-symbol-width.sql` 纳入版本管理（须在开实盘前于 Supabase SQL Editor 执行）。
6. **D6（中）回测引擎缺失 `_scanBurstCooldown` / `_emitBurstCooldownSell`**：`0c748efd` 误删两方法体但保留主循环调用点与配置块（主包 `burstCooldown:null` 掩盖）。修复：从 `0c748efd~1` 原文恢复两方法至 `BacktestEngine`。
7. **D7（高）回测从未加载 `machine_hold` 机器钱包名单**：`FourMemeFactorAggregator.loadMachineWallets()` 全仓只在 WSS 调用，回测里 `machineNetBuy180≡0`、`machine_hold` 门从未拦截而 live 在 ultra/high 档生效。修复：`BacktestEngine` 补调 `loadMachineWallets()`，并立两引擎 `load*` 集合对锁。⚠行为变更：此前全部回测基线的卖侧结论皆在 `machine_hold` 关闭下产出，新旧回测不可直接对比，三窗基线待用户另行重跑。
8. **D8（低）单测过期版本锁同步**：`_test_reentry_leg`、`_test_corrective_reentry` 的 `POINT_TYPE_VERSION` 断言从 `PT125` 同步到现行 `PT133`（排位断言仍成立未动）。
9. **D9（低）FA 模块级三张按 token 键控 Map 迁入实例级**：`_tradedBlockChainsByToken`、`_tradedBlockCountsByToken`、`_lifetimeVolumes` 从模块级迁为构造函数实例字段（`pruneStaleTokens` 只删 `this._states`，跨 prune 存活与单实例语义逐位不变），消除同进程双 FA 实例串扰（`_test_live_prefilter_parity` 4 处失败自然转绿 24/0）；同步更新 `_test_traded_block_prune_survival` / `_test_lifetime_volume_keys` 源码锁并增双实例隔离反证。

*知情项留档（未在本次改动）*：① PCS V2 二跳 `[token,quote,WBNB]` 卖出 `amountOutMin` 按 token/quote 储备计算（quote 量纲）传给 WBNB 终点，flap 非 BNB 盘毕业票必 revert（fail-closed 不丢本金，须人工）；② live 毕业 Telegram 告警文案与 55s 后断流腿自动走 PCS 卖出存在抢跑矛盾；③ 断流票确认窗 `touch(null)` 在 real 模式起窗 60s 强 fire、virtual 模式 no-op；④ T259d creator 预留筹码 live 采集侧未拉 receipt；⑤ 重启前已创建的票 collector 行环 `partial:true` → BP 门拒买（只影响老票、不影响持仓卖出）。

*单测*：新增 `_test_live_trade_row_lost`、`_test_live_restore_point_type`；扩充 `_test_embedded_collector_architecture`（G1~G6）、`_test_weak_zhuang_system`（E1~E8）、`_test_entry_activity_latch`（E1/E1b）、`_test_burst_cooldown_exit`（U1~U2c）、`_test_traded_block_prune_survival`（C1/D1~D3）、`_test_lifetime_volume_keys`（D1/E1~E3）；更新 `_test_reentry_leg`/`_test_corrective_reentry`。34 件相关单测全部通过；`docs/live-acceptance-runbook.md` §4b 与 `CLAUDE.md` 同步。

---

**T299 续四（主包 P20 触发条件对齐 PT133 + 三窗 v100 + 62 张三规则对拍 + 集合扩为 151 张，2026-12-04）**

*来意*：T299 续三之后三窗回测（主包 v99）里做市臂只成交 2 张，用户问「是不是信号触发层的问题」。查实：主包 P20 专属腿的 condition 仍是 T240 旧判据（curVs 50~200 / 龄窗 3~60s / mcapFP≥40 / 趋势门 / gmgnProfiledBuyerPct≤80 等），而类型判据已到 PT133——小集合实验用的是临时包 `mm-collect-v1`（P20=T298 中期 4 键）。commit `630f85ff`：P20 condition 整体对齐 PT133（12 子句逐条相同），主包 v99 → **v100**。

*三窗 v100*（`314d158a` / `323a6474` / `10fe43b9`）：459 票 +15.1120 B / ROI 14.45%（v99：334 票 +16.6741 B / 20.95%）；做市腿买成 129 张约 −1.43 B（26 张毕业 +5.34 B、做市币止损清掉 49 张 −3.63 B）——买得多反而更差。

*62 张三规则对拍*（代码 `80020bbc`，配置取自小窗原实验日志）：R3=触发老 4 键只触发一次+判据 PT133（`5642dda6`）**23 票 +2.3965 B / ROI 52.10%**；R2=触发「老 4 键 ∧ PT133」（`1d54bf26`，用户方案）36 票 +1.7257 B / ROI 23.97%（多买的 13 张 1 胜 12 亏）；R3 的 23 张两臂同帧买入、盈亏逐位相同。

*★根因=小集合测试的触发条件与类型判据不同源*：`mm-collect-v1` 的 P20 是 T298 中期 4 键（gap64 版，比 PT123 定稿还早），PT128~PT133 的条件只进注册表。类型判据只在触发那一帧判一次，归 normal 即丢弃并消耗触发预算（`BacktestEngine.js` T274 段），P20 `maxTriggers=1`——**每加一个条件，减掉的是「第一次触发那一帧还不满足」的票，不是「不满足该条件」的票**。R2 相对 R3 多买的 13 张被 R3 挡掉的理由多是首帧差一点：捆绑密度恰为 50（线 55）×5、捆绑 BNB 占比 59.75/53.92/48.52/40（线 60）、块数·跨度 6~7（线 8）、actTotalBnb 3.68（线 3.75）。基底集合 `mm-collect-t298-3w`（121 张）同款产物：全市场三窗 4 键触发 1384 次，第一帧满足当时判据的只有 121 张。

*用户裁定*：① 老 4 键最终必须和现行条件在信号层 / 分类层**融合成同一份完整条件**，不采用「信号层只放 4 键、只触发一次」（「可能策略会过拟合当前数据，不够 solid」）；②「首次变热时特征齐不齐」作为最后一个选择；③ 先聚焦 case 集合，成熟再放三窗；④ 集合 `mm-slow-rise-62`（b41b0d18）补入 v100 三窗做市腿买成票里缺的 89 张 → **151 张**（名未改；151 张全 synced，89 张新成员 tick 数逐票与源表一致）。

*151 张两条基线*：R1=现行主包 v100（`706fbe28`）129 张 −1.3849 B / ROI −5.37% / 胜 32（对 v100 三窗做市腿：128 张共有、124 张盈亏逐位相同；4 张毕业票毕业卖出所得差 0.7%~4.7% 合计 +0.045 B；另有 1 张 145 字符乱码 symbol 票此前因 `trades.input/output_currency varchar(50)` 落库失败没进 trades 表——按表算的 v100 做市腿数字真值 ≈ 129 张 −1.43 B）→ **集合内 ≈ 三窗**，可在集合上迭代；R3（`41a8ec11`）24 张 +2.3033 B / ROI 47.99%（与 62 张上的 23 张盈亏逐位相同 + 同一张乱码票）。

*单测/工具*：`scripts/tmp-mm-p20-vs-registry.cjs`（触发腿 ≡ 注册表判据逐子句比对）、`tmp-mm-reconcile2.cjs`（62 张四象限对账）、`tmp-mm-ab62-{pack,exp,analyze}.cjs`、`tmp-mm-c151-{exp,analyze}.cjs`、`tmp-mm-add89.cjs`、`tmp-mm-verify151.cjs`（182 跑、只读）。

---

**T299 续五（做市买点显式条件两步对拍：早熟上限 + famous 占比极端，2026-12-04 用户「一步步来」）**

*来意*：用户「要呈现做市币特征就要早一些，否则就不要了」→ 不用「只判一次」，改写成显式条件：等完整特征第一次成立时，票的累计量还必须足够小（全史笔数 / 有交易块数上限）；随后「famous 买额占比 >20% 或持仓占比 >20% 也可以上」。全部在 151 张集合上迭代，只改对拍包的 P20（腿条件 ⊇ 注册表判据，回测结果与两层同文逐位相同；线值定稿落地时才改注册表 + bump 版本 + 同步测试）。

*第一步·早熟上限*（累计计数单调 → 上限作触发条件 ≡「完整特征首次成立帧」上静态切）：

| 臂 | 条件（追加在 PT133 之后） | 买成 | 盈亏 | ROI | 盈利 / 毕业 | 分窗 w1003 / w1019 / w1102 |
|---|---|---|---|---|---|---|
| 基线 R1 | — | 129 | −1.3849 B | −5.37% | 32 / 25 | −0.77 / +0.57 / −1.18 |
| A `34302256` | `sinceLaunchTrades <= 80` | 93 | +0.1825 B | +0.98% | 25 / 19 | +0.37 / +0.61 / −0.79 |
| B `48c9e7b9` | `tradedBlkCount <= 20` | 68 | +0.5797 B | +4.26% | 19 / 13 | +0.66 / +0.34 / −0.42 |
| C `094b4deb` | 两条一起 | 65 | +0.6097 B | +4.69% | 18 / 12 | +0.82 / +0.21 / −0.42 |

A 挡 36 张（7 胜 6 毕业 −1.57 B，老 4 键那条的 24 张全留）；B 挡 61 张（13 胜 12 毕业 −1.96 B，含 24 张里的 9 张：INU/Kumai/chibi/SIF 四张毕业）；C=B 再多挡 3 张（HEYI +0.1268 毕业）——两条件重叠极重（B 的 68 张里 65 张本就满足 A）。票龄上限不单调（10~15 秒长齐的那段最差）且 24 张与其余 105 张买入时票龄中位数相同（15.2s），不适合做条件；tps / 块速率越高越差（方向反）。⚠w1019 上早熟条件是负贡献（+0.57 → +0.21）。

*第二步·famous 占比极端*：先落码 **FA 两新键**（commit `e36760ae`）——`famousBuySharePct`=famous 名单钱包全史累计买入额 ÷ 全史总买入额 ×100；`famousHoldSharePct`=famous 名单钱包合计正净持仓 ÷ 全部钱包正净持仓合计 ×100（分母=T91a 同一个 Σ正净持仓；随 famous 卖出下降）；0=名单未加载/空/无命中/分母为 0。

| 臂 | 条件 | 买成 | 盈亏 | ROI | 盈利 / 毕业 | 分窗 w1003 / w1019 / w1102 |
|---|---|---|---|---|---|---|
| G `2c356c03` | PT133 ∧ 买额占比 ≤ 20% | 120 | −0.7565 B | −3.15% | 32 / 25 | −0.32 / +0.51 / −0.94 |
| H `75b5b9bd` | PT133 ∧ 持仓占比 ≤ 20% | 119 | −0.7412 B | −3.11% | 32 / 25 | −0.33 / +0.53 / −0.94 |
| D `fa3ba9b0` | 早熟两条 ∧ 买额占比 ≤ 20% | 56 | +1.1053 B | +9.87% | 17 / 12 | +1.14 / +0.21 / −0.24 |
| E `69fe7531` | 早熟两条 ∧ 持仓占比 ≤ 20% | 56 | +1.1199 B | +10.00% | 17 / 12 | +1.10 / +0.20 / −0.18 |
| F `07cfdea3` | 早熟两条 ∧ 两个占比都 ≤ 20% | 54 | **+1.2793 B** | **+11.85%** | 17 / 12 | +1.17 / +0.20 / −0.10 |

⚠**占比条件不是单调的——作触发条件会「等占比被后来的买入稀释到线以下再买」**，引擎结果 ≠ 首帧静态切：G/H 单独加时，首帧占比 >20% 的 33~36 张里只有 9~10 张始终没等到（挡掉的全是亏损票 −0.68/−0.76 B），其余在 1~18 秒后占比回落被买上（晚买使 币安神学 +0.1385 → +0.0884/+0.0528、cz4 +0.1244 → +0.0657/+0.0291 等毕业票少赚）。叠在早熟两条之上（D/E/F 对 C）：只多挡 9~11 张（仅 1 张盈利票 币安神学 +0.1385、0 张毕业票，−0.51~−0.66 B），12 张毕业票全部保留；w1102 从 −0.42 改善到 −0.24 / −0.18 / −0.10。24 张里留 14/24。

*单测*：新增 `scripts/_test_famous_share_factors.cjs`（21 条：0 语义 / 公式精确值 / 流量不回退·存量随卖出下降 / 合计口径 vs 单钱包 max / 已清仓钱包与净卖者不进分母 / 键域大小写 / 条件串可用性与 fail-open 方向 / 源码锁）；`_test_fourmeme_fa_factors` 键集白名单登记两键。受影响存量单测与基线逐条对比零新增失败（9 条失败为基线同样失败的存量项）。对拍工具（182 跑、只读）：`scripts/tmp-mm-s1-{pack,exp,analyze}.cjs`、`tmp-mm-s1c-{pack,exp}.cjs`、`tmp-mm-s2-{pack,exp,analyze}.cjs` 及配套 run.sh。

*余留*：① 全部为样本内结果（三窗同一份数据上挑线值），定稿前须留出验证；② 线值定稿后落地=注册表判据 + P20 同文 + bump POINT_TYPE_VERSION + 同步测试；③ w1019 上早熟条件负贡献待看；④ 主包仍为 v100（未加任何新条件），对拍包 `mm-ab151-*` 共 8 条留库；⑤ `mm-slow-rise-62` 已是 151 张，名不副实待用户裁定是否改名。

## T301 持续上涨臂 × famous/聪明钱在场：能不能缓解「被假上涨欺骗」——现行三窗 208 票诊断（2026-12-05 用户看 v102 虚拟实验 幸运羊 + w1102 回测 Qmini 两张 P19 亏损票后提问「持续上涨这个策略有个问题，就是它太容易被恶意做市（作弊）团队欺骗，被假上涨欺骗，能不能用 famous/聪明钱的入场，去缓解一下这种作弊盘的问题」；**只读分析零改动——未做任何代码 / 包 / 注册表改动；处置待用户裁定**）

*缘起与案源取证*（用户点名两张，逐笔核对 wss_price_ticks）：
- **幸运羊** `0xddac1b96ad14827874763c3d8005a50caa847777`（flap；v102 虚拟实验 `6a3806b7`，2026-12-05 06:30:01Z，P19·首买，−35.3% / −0.0706 B）。全生命周期 73 秒 / 共 24 笔：+0s 首笔 0.015 B 单钱包 → 静默 36 秒 → +36/42/47/53/59s **五笔 0.2475~0.2871 B 经同一个路由 trader `0x3508dca95a64c9378cb07ef6f40553a50905372a`、五个不同 sender**（`0xf294e16a480da58f220b7c6a0399198bf5378455` / `0xdc0243c274eb941ab94af1371877ac89ad0ae9e5` / `0xd939c0435aff2a4e23db3fc8972b0860cecd1d11` / `0x300e00173bc12bba95b12996dc9964cd5d7c2739` / `0xdef630fc02dd5cf630b21d23328330d031bcf634`）每 6 秒一笔阶梯拉价（每笔 ≈+7%）→ +60s 两个直买钱包 `0xf8d5590c2393a788d44af36c7f13f337899feb00` / `0xa8b8d51d6784f78d1afae0ba7b8b4fab50fe05ed` 同块各买 **0.2144 B**（P19 在这笔上触发）→ **+65s〔我方买入后 5 秒〕五个路由 sender + `0xf8d5590c` 同块 523251 全部清仓**，+66~73s 其余钱包全出，代币归零。我方 0.2 B = 全史成交 1.86 B 的 11% = 唯一接盘方。fire 帧：AF3 判 act=low / arm=one_way_dead / path=reject_low（steady 类型 policy `actFront:pass` → 只算不拦）、`big_buy_defer` 命中（steady 未激活）、同块等额簇 2 钱包、`freshWalletHoldPct` 78.03（线 80）、famous / smart 全 0。
- **Qmini** `0xbd02010785c4dd5e0899a2c0478c82ed9c517777`（flap；w1102 `3ee8a7ea`，2026-11-02 07:56:29Z，P19·首买 −9.3% → P23 回补 −19.4%，全回合 −14.4% / −0.0574 B；CD425 已查其形状与善意庄同构）。48 笔：+0s 创建者 `0x97c93c11d695198829f28a05c9ace1c48d23889c` 买 0.30 B → +36s 三钱包同块各 ≈0.08 → +73~75s 三钱包同块 ≈0.08 + 0.12（P19 +74.2s 触发）→ +85s 创建者清仓 → +162s 再两钱包同块 → +221~224s 前三波买家同块全卖（我方 +140s 已被断流止损离场）→ +247/+273s 新钱包各买 0.16~0.18（P23 +273s 触发）→ **+281s〔回补后 8 秒〕七笔同块卖出**。fire 帧：AF3 act=mid / burst_raised → mid_full、CF1 healthy、top1 33.8%、famous / smart 全 0。

*样本与口径*：现行三窗基线（主包 v101 + PT134：w1003 `789acce8` / w1019 `dac4085c` / w1102 `3ee8a7ea`；353 票 +19.0642 B / 胜 198 对账逐位相同）里**首笔成交类型 = steady_trend_climb 的 208 票**（P19·首买 206 + ladder 2；w1003 88 / w1019 60 / w1102 60）。盈亏 = **首回合口径**（首笔持续上涨成交 → 持仓首次归零；P23/P24 回补回合不混入）：胜 106 / 净 +8.1723 B / ROI 19.64%；全回合 +9.9053 B = 三窗净额的 52%——持续上涨是现行最大盈利来源。「在场」= fire 帧 FA 键 `famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1`（买过即算，任意金额）。

*结果一：在场票 ROI 约三倍，但只来自右尾*
| | 票 | 首回合净额 | ROI | 胜 | 中位 | p90 | ≤−10% | ≤−15% | 「秒砸」 | ≥+50% | ≥+100% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 名单在场 | 74 | +5.5562 B | 37.5% | 39 | +1.2% | +144% | 24.3% | 16.2% | 1 | 17.6% | 16.2% |
| 不在场 | 134 | +2.6161 B | 9.8% | 67 | 0.0% | +38% | 29.1% | 15.0% | 9 | 9.0% | 3.6% |
- 逐窗 ROI（在场 vs 不在场）：w1003 52.66% vs 7.35%｜w1019 20.56% vs 21.73%（**无差异**）｜w1102 40.31% vs 2.86%。
- 逐笔核对口径（钱包 = sender‖trader，fire 前链上买入∩现名单 famous 50 址 ∪ smartmoney 158 址）：在场 68 票 +4.7049 B / 34.59% vs 不在场 140 票 +3.4674 B / 12.38%，三窗同向（w1019 21.83% vs 20.85% 持平）。
- **亏损侧两组相同**（逐笔口径）：≤−10% 26.5% vs 27.9%（p=0.87）、≤−15% 16.2% vs 15.0%（p=0.84）、≤−25% 1 vs 3；分布左端逐分位重合（p10 −17% vs −18%、p25 −10% vs −11%）。「fire 前买家在 fire 后 60s 内的出货比」两组中位都是 8%、≥60% 出货 5/68 vs 12/140——**有名单钱包在场的票，拉盘团伙照样出货**。
- **「秒砸」（首回合 ≤−15% ∧ 首个卖出持有 ≤60s）**：1/68 vs 9/140（Fisher p=0.17）——方向与用户直觉一致但不显著（共 10 张，全部落在「出货比 ≥30%」的票里）。十张：Moonbix `0xdf4059f6d5d8ba29e98f7c9e0e07daa474677777`（有名单 −27.7%）、大脸妹 `0xd136aa913c889791487230d963bda06d65477777`、감자 `0xfbd32fa789e0441c4b82d132f2361e395a1c7777`、KIKI `0x1361b38f6ca7bf3fe62506ef600dc255656b7777`、U1 Pro `0x74eddbf993e2218e8013eb35ef7efc80de887777`、FELIX `0x0e68a2c6a51ec0d9b12d6066dc7692fc123f7777`、단결둔 출신의 너 `0x7316548733b24576fd4877693580c79fed1d7777`、蝴蝶龟 `0x10954b2f181d2842a833ff794f9dd68862e47777`、LeTired `0x84b55c84c7551e518a07d916eecf5f569dfe7777`、STOCKFLIP `0x0b52905a441b5f798e543ee8bee4d2cdda4e8888`。
- **差异全在右尾**：≥+100% 16.2% vs 3.6%（p=0.004）、≥+50% 17.6% vs 9.3%（p=0.11）。
- **无名单 ≠ 假上涨**：不在场 134 票仍有 12 张 ≥+50%、净 +2.62 B；无名单 ≥+100% 五张：MAI `0x732bd5190992ecb2365e080c2d3d37880cb17777`（+400.3%）、章鱼 `0x43fdbccd0397c129cb233a5c5bc08226a8667777`、SIGIL `0x32dd998be9f11f747700b0cd0fd68c1e10cb7777`、김여정 `0xa1a38fa8146040b3e67311c4b58c1915d4b27777`、AID `0x4f8c6b789e55ce414fb972d2e5ce6c8521eb7777`。有名单且 ≤−15% 十一张（Moonbix / 策略导师 / BEYOND / 咔咕哩 / 币圈首富 / MOYNOK / AGI / 金额AI / 大祭司 / 黄金银行 / alice）。
- **「被假上涨欺骗」在亏损侧的占比**：首回合亏损 102 票 Σ −2.2826 B，其中首个卖出 ≤60s 的 25 票 Σ −0.5628 B（24.7%）；其余 77 票（−1.72 B）是 1~10 分钟内的普通回撤止损（下跌止损A 44 张 / 断流止损 38 张）。盈利 106 票 Σ +10.4549 B，利润因子 4.6。

*结果二：名单买额占比*（有名单钱包的票内）：占比 ≥20% 9 票 2 胜 +0.36 B（w1003 0/4、w1019 0/2、w1102 2/3）；≥30% 3 票 0 胜 −0.08 B；5~20% 47 票 ROI 28.46%（三窗均高于其余）；<5% 12 票 +1.67 B（靠 w1003 两张大赢）。与 T299 续五「famous 占买额 >20% → 负」同向，样本太小。

*结果三：案源形状签名（fire 帧事前可算）*：Qmini 签名（fire 前某一块 ≥3 个不同钱包近额买 ±15%）命中 **73 票、ROI 29.33%**（其余 135 票 14.41%）= 赢家常态，不可拦（CD425 同结论）；幸运羊签名（末 30s ≥3 个钱包各买 0.2~0.3 B）仅 4 票 1 胜 3 亏 −0.0948 B——三窗皆负但量级太小；「空窗 ≥30s 后再拉且买额 ≥10×」9 票 +1.0633 B。AF3「只算不拦」的判档在 steady 内同样不分（act=low 114 票 ROI 16.75% vs 其余 23.16%，三窗皆正）；逐 FP 门扫描唯一三窗同负的是 `act_dust`（20 票 −0.1428 B）。

*★限定一：回测窗口早于两份名单的建集时间——「在场」类结论带前视*：famous 名单是用户点名集合，2026-10-18 建（2 址）→ 11-02 5 址 → 11-16 29 址 → 11-24 50 址；smartmoney-accum 2026-11-17 起累积 158 址（GMGN 快照，标签含事后盈利）。**现名单在场的 35 张 famous 票里，fire 当时已入库的钱包也买过的只有 6 张**（w1003 0 张——名单尚未建；w1019 4 张 −0.0542 B；w1102 2 张 +0.0193 B），famous 侧的全部正效应来自窗口之后才点名的钱包（0x7a2363a4 / 0xfb4e4fa4 / 0x19977673 等首录 11-06~11-16）；smart 侧无法做 as-of 截断（w1003 距首份快照 6 周、受标签循环影响最弱，效应也最强：72.0% vs 6.9%）。
*★限定二：前向样本（v102 虚拟实验，名单 = 12-05 现状、无前视）目前只有两张 steady*：HOPE `0xa7497be4cd473647c79c6595a4cb4ad458e07777`（famous 1 / smart 1，famous 买 0.296 B）−15.1%；幸运羊（0 / 0）−35.3%——在场的那张照样亏。

*结论*：① 「名单钱包买过」**不是作弊过滤器**——亏损率、大亏率、团伙 60s 出货比两组相同；它是**右尾标记**（≥+100% 的比例 16.2% vs 3.6%），ROI 差距全部来自大赢家更多。② 硬要求「持续上涨必须有 famous/聪明钱买过」= 砍掉 134~140 张（65%）、静态少赚 +2.62~+3.47 B（首回合 steady 净额的 32~42%、三窗净额的 14~18%），换 ROI 19.6% → 34.6%~37.5%。③ 回测证据带名单前视，不能据此立法；引擎 A/B 在这三窗上同样被前视污染（三窗均早于名单）。

*余留（待用户裁定）*：A 维持现状，用 v102 虚拟实验前向观察（每张 steady 信号快照已带 `famousLifetimeBuyN` / `smartLifetimeBuyN` / `sinceLastFamous*` / `sinceLastSmart*`，工具可直接对虚拟实验出同一张表；≥60~80 张再看）；B 另起一条并行虚拟对照臂（P19 腿 + 注册表判据同文追加 `AND (famousLifetimeBuyN >= 1 OR smartLifetimeBuyN >= 1)`，182 独立工作树本地提交不进 main）专门收前向对照；C 无名单票减半仓（需引擎 A/B，卡牌口径联动卖出，未展开）。本轮未改任何策略。

*工具*（未提交，同既往 tmp 研究脚本）：`scripts/tmp-fsm-steady-extract.cjs`（182 只读抽取：已成交买信号 fire 快照 + 成交 + 卖信号；`<输出目录> <实验 id 或前缀>…`）、`tmp-fsm-steady-ticks.cjs`（208 票 [首笔, fire+10min] ticks）、`tmp-fsm-steady-analyze.cjs`（本地零 DB：`check` 对账 / `split` 名单切分 / `arms` 逐门 / `dist` 分布 / `xtab` 出货比交叉 / `share` 占比 / `loss` 亏损侧 / `roster` as-of 名单）。数据：182 `/home/ubuntu/scratch-fsm/`、本地 `/tmp/ddac/fsm*`（临时）。教训：① 名单类因子的回测结论先核对窗口 vs 名单建集时间（`git log -- config/rosters/*.json` + smartmoney `startedAt`）；② 分析脚本里 `Number(null) === 0` 会把「从未有名单钱包买」的 null 当成 0 秒（首版「180s 内有买」202/208 的假结果由此而来）。

## T302 持续上涨 × 持仓均衡性（top 持仓占比）：现行三窗 208 票诊断——筹码最集中的约两成是「零大赢、期望≈0」的尾部（前两大持仓合计÷总量 > 15~16%），净额中性、ROI +4~6pt；★信号八成来自 creator 预留修正，而该修正只在回测三窗回填范围内生效（2026-12-05 用户「请帮忙进一步研究下『持续上涨』这一个 point type，基于持仓均衡性（top 持仓占比）有没有可以优化的空间」；**只读分析零改动——未做任何代码 / 包 / 注册表改动、未跑引擎 A/B；处置待用户裁定**）——**★本节主结论已被文末「T302 续 ★更正」推翻（creator 预留实为 dev 自买的重复计数），以续段为准**

*缘起*：做市线刚落定集中度双控（T299 续六 C4：`top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40`），用户追问持续上涨类型在持仓均衡性维度有无同类空间。此前该臂的全因子泛扫结论是「没有明显可过滤空间」（2026-12-01，v83 280 票，嵌套留一窗 p=0.951）；本案按用户点名的维度做定向拆解。

*样本与口径*：现行三窗基线（主包 v101 + PT134：w1003 `789acce8` / w1019 `dac4085c` / w1102 `3ee8a7ea`）里首成交类型 = steady_trend_climb 的 **208 票**（w1003 88 / w1019 60 / w1102 60；flap 206）；旁证样本 = 历史三窗（主包 v88·PT103，`43227afc` / `ced31084` / `a47a80a9`）260 票（同一批日期、代码版本不同，**不是独立样本**）。盈亏 = **首回合口径**（引擎收益统计同款 FIFO 划分，首笔持续上涨成交 → 持仓首次归零；回补回合不混入）：胜 106（51%）/ **+8.1723 B / ROI +19.64%**（w1003 +20.2% / w1019 +21.2% / w1102 +17.2%），整票 +9.9053 B；大亏（≤−10%）57 张 Σ −1.8564 B、大赢（≥+50%）25 张、毕业 4 张（赢家 26 张 Σ +8.1810 B = 全部首回合利润，中间 125 张 +1.8476 B 与亏家相抵）。买入时刻指标 = fire 帧 FA 快照键 + 逐票 ticks 现算（钱包 = sender‖trader）+ `wss_events` token_create 回填键（creator 预留），共 53 个持仓 / 买入集中度刻画。

*结果一：没有「省钱型」过滤*——53 刻画 × 两方向 × 分位线的阈值扫描，被拦组净额最负的规则也只有 −0.24 B（占首回合利润 3%），且全是持仓 / 买入集中度；「选指标 + 定线」都放进训练窗的单指标族嵌套留一窗：现行 oof **+1.7961 B**（经验 p=0.818）、历史 +2.4194 B（p=0.943）= 样本外拦掉的是赚钱票，三折选出的指标互不相同。与 12-01 泛扫同结论。

*结果二：筹码最集中的约两成是零大赢、期望≈0 的尾部*。最干净的刻画 = FA 现成键 `top2HolderSupplyPct`（前两大净持仓合计÷总量），五分位（现行）：

| top2HolderSupplyPct | 票 | 胜率 | 票均 ROI | Σ首回合 | 大亏 | 大赢 |
|---|---:|---:|---:|---:|---:|---:|
| ≤6.65% | 42 | 48% | +14.1% | +1.1857 B | 11 | 5 |
| (6.65, 8.18] | 42 | 52% | +17.8% | +1.4988 B | 15 | 5 |
| (8.18, 11.01] | 41 | 73% | +53.4% | +4.3768 B | 5 | 10 |
| (11.01, 15.88] | 42 | 48% | +16.1% | +1.3538 B | 10 | 5 |
| **> 15.88%** | 41 | **34%** | **−3.0%** | **−0.2428 B** | 16 | **0** |

线值敏感性（「> 线 拦」；现行 / 历史）：

| 线 | 拦（票） | 被拦 Σ首回合 | 大亏 / 大赢 | 留组 ROI | ΔROI | 被拦逐窗 Σ（现行） |
|---|---|---|---|---|---:|---|
| >14 | 54 / 60 | −0.1579 / −0.1685 B | 20/0 · 22/1 | +27.0% / +20.6% | +7.4 / +5.1pt | −0.01 / −0.22 / +0.07 |
| >15 | 46 / 52 | −0.1428 / −0.0785 B | 18/0 · 20/1 | +25.7% / +19.6% | +6.0 / +4.1pt | +0.02 / −0.22 / +0.05 |
| **>16** | 40 / 45 | **−0.2176 / −0.3067 B** | 15/0 · 18/**0** | +25.0% / +19.5% | +5.3 / +4.0pt | +0.01 / −0.22 / −0.01（历史三窗全负） |

- **留组 ROI 三窗全升**：线 15 → w1003 +20.2%→+26.0%、w1019 +21.2%→+30.1%、w1102 +17.2%→+21.0%；历史 +15.8%→+19.9% / +20.2%→+26.7% / +10.6%→+12.8%。线 16 同（六折全升）。
- **嵌套留一窗（只定线）**：现行 oof **−0.0803 B**（被拦 44 票，大亏 16，**大赢 0**；假世界 1500 次 p=0.013，大赢数 p=0.033）；历史 oof **−0.1913 B**（41 票，大赢 0；p=0.009 / 0.025）。三折线值 15.75 / 16.55 / 14.40 与 16.88 / 16.21 / 15.58——拐点跨窗稳定在 14~17。集中度六键两两 AND 族（校正族内选择）oof +0.2479 / +0.0728 B（p=0.040 / 0.010）。
- **分层对照**（不是别的量的代理）：按像样持有人数 / 买家数 / 票龄 / 市值 / 较发行价 三分 × 窗，被拦 46 票在**每一格**都≈0 或负（如持有人 ≤9：拦 24 票 +0.3% vs 留 55 票 +17.5%；>12：拦 12 票 −6.9% vs 留 49 票 +42.2%）；「若与同格留组同质应得」+1.95~+3.31 B vs 实际 −0.14 B。
- **影响面（落地时弱庄同加）**：持续上涨 + 弱庄合并 264 票（历史 321），线 16 拦 42 / 47 票 Σ −0.2990 / −0.3882 B、零大赢、留组 ROI +18.7%→+22.9% / +15.7%→+19.1%。
- 同维其它刻画都不如它：`top1HolderSupplyPct > 10`（45 票 Σ −0.017）、`buyTop1Share > 30`（31 票 +0.018，只定线 p=0.024 但净额不省）、持仓 HHI > 1600（60 票 −0.058；只定线 oof +0.61 / −0.12 B，p=0.27 / 0.013，两样本不一致）、`top2Pos > 45`（59 票 +0.066）。「太分散」一侧没有坏桶（最分散五分位胜率 60~64%、Σ +3.0~3.5 B）。整体区分力：有效持有人数 1/HHI 对「赢 vs 输」AUC 0.693（逐窗 0.63 / 0.74 / 0.78）、买入侧第一大买家占比 0.285（0.27 / 0.24 / 0.33）——越均衡越容易出大赢家，但整条分布上不省钱（最大买家占比 `top1Pos` 只定线 oof +0.90 / +0.43 B）。

*结果三：构成与机制*。被拦的最高五分位 41 票里 **90% 是 flap creator 预留主导**（T259d：创建 tx 里 portal→creator 直得筹码并入 top1/top2；208 票中 74 票「预留 > 池内最大买家」，预留÷总量 中位 3.44% / p75 7.43% / p90 11.23% / max 18.58%，预留=0 的 51 票）；第一大钱包在首块买入 51%（其余 24%）、买入额中位 0.50 B（其余 0.25）、像样持有人 9 vs 11、买家 16 vs 19。creator 预留本身是倒 U：=0 → 51 票 57% +28.9%（大赢 8）；(0, 8.49%] → 116 票 Σ +5.29 B（大赢 16）；**> 8.49% → 41 票 41% −0.8% Σ −0.0663 B（大亏 18 / 大赢 1）**，但只定线嵌套较弱（p=0.046 / 0.092）——不如「预留 + 大买家」合计的 top2 键。**买后先深跌、少数 30 分钟后才有第二波**（最高五分位 41 票，自 fire 价）：5 分钟价中位 −16.9%、30 分钟 −28.0%；5 分 / 30 分 / 全程最高中位 +11.0% / +12.5% / +13.0%；曾 ≥+50% 的 8 / 13 / 13 张——**不是没行情，是首回合拿不住**（30 分钟价中位 −28%，不止损更亏）；曾 ≤−20% 的 20 / 30 张；毕业 0。离场：下跌止损 A 15 张（3 胜 −0.16 B）、断流 19 张（11 胜 +0.18 B）、A 地板 / F 7 张全亏。案例（现行，`top2HolderSupplyPct` 降序）：蝴蝶首富共建 `0x9701ee213f320dc27d6df3c1c482442912267777`（34.9%，+21.1%）、小武 `0x37d131b930e53dfc830ede12fd0ac728363b7777`（33.2%，−4.5%）、AGI `0x898af40efeadb41fd0b6f8990dc44898266e7777`（30.0%，−17.2%；creator 预留 18.58% 为样本最大）、FELIX `0x0e68a2c6a51ec0d9b12d6066dc7692fc123f7777`（25.9%，−18.4%）、NUBS `0x2dcaf0e97ce89dffa43679dc88c15975d3737777`（20.9%，−21.7%）、김마니 `0xaea8666dbc035782fb71b0704c0a58d7533e7777`（19.9%，−28.0%）、zCAT `0x872432e1ac07995a47edd981b9a65ad26cd17777`（18.5%，−25.4%）、策略导师 `0xb8a623d5044667f5c13d51f844a24e3591457777`（16.9%，−24.3%）、大脸妹 `0xd136aa913c889791487230d963bda06d65477777`（16.2%，−25.2%）；赚钱端：蝴蝶首富共建 `0x9701ee213f320dc27d6df8c1c482442912267777`（34.9%，+21.1%）、校长C总人生 `0x30a39bd48f87dfe75e7907e75062ba6c89c57777`（15.9%，+37.8%）、球球 `0x3f29f8fb55af79b8fdb087cdf5373e61627b7777`（15.3%，+47.2%，该档最高）。逐票清单（两样本 × 线 15 / 16，含全地址、creator 预留%、纯买家口径值）= `logs/steady-hold-study-20261205/blocked-*.tsv`。

*结果四：只在持续上涨（与弱庄）上成立，不能做成全类型门*——同一规则（> 15）在现行三窗其余类型上被拦组是赚的：做市 6 票 +0.4676 B（大赢 2）、独舞 1 票 +0.4164 B、冷寂坑 1 票 +0.4947 B、信念坑 7 票 +0.0979 B、未火 3 票 +0.0579 B；弱庄 3 票 −0.1516 B（同向，最高五分位 11 票 36% −5.8% 大亏 5 大赢 0）。信念坑 / 独舞 / 做市本来就靠大户持仓，集中是预期内的形状。

*★限定：信号八成来自 creator 预留修正，而该修正只在回测三窗回填范围内生效*。`creatorReserveRaw` 是 T259c 离线回填到 `wss_events` 的键（用户裁定范围=回测三窗）；实时 / 虚拟 / live 的 collector info 不带它，FA `_reserveAdj.tokens=0` → **实时路径的 `top1/top2HolderSupplyPct`、`top1/top2HolderCircPct` 只计池内买家**（T300 知情项「T259d creator 预留筹码 live 采集侧未接」）。用纯买家口径复算（= 实盘语义）：回测语义 > 15 的 46 票里只有 **8 票**在实盘语义下也 > 15（Σ −0.045 B）；固定线 > 14 在纯买家口径下只拦 13 / 17 票（Σ −0.09 / −0.17 B），只定线嵌套不显著（oof +0.73 / +0.41 B，p=0.362 / 0.100）；纯买家口径 `top2HolderCircPct > 45` 拦 59 / 70 票、大赢 0 / 1，但 Σ +0.066 / −0.054 B。⇒ ① 本案候选在实盘 / 虚拟 / 三窗之外的回测窗口里**不会按回测的方式生效**，落地前提 = 先给实时路径接通创建 tx receipt 的 creator 直得解析（并补齐要回测的窗口）；② 同一原因，做市判据 PT134 的集中度双控在虚拟 / 实盘里更宽松（回测中被它拦下的票有一部分会放行），v102 虚拟实验与三窗外窗口的做市结果不能按回测语义读。

*结论*：① 持仓均衡性维度上**没有省钱型过滤**（最负 −0.24~−0.31 B，全族样本外不成立）；② **有一个干净的「零期望尾部」**：`top2HolderSupplyPct > 15~16%`（约两成票）零大赢、票均 −2~−3%、大亏 15~18 张，逐窗零大赢、留组 ROI 三窗全升；拦掉它 = 净额中性略正（+0.08~+0.31 B）、ROI +4~6pt、胜率 51%→56%，**不损失任何大赢家**——是风险 / 资金效率优化，不是利润引擎；③ 信号主体是「dev 预留筹码大 + 买家集中」的上涨缺乏广泛接力，买后先砸；④ 只对持续上涨 / 弱庄成立。

*余留（待用户裁定）*：A 是否落——落法 = steady / 弱庄 policy `factorCheckArmActivate` 追加显式激活臂（判据 `top2HolderSupplyPct > 15` 或 `> 16`，null fail-open；因子门 FP66 → FP67、注册表 bump），不动 P19 腿条件（腿条件加子句 = 推迟触发语义，与臂不等价）；引擎 A/B 未做（臂是「触发后校验」，静态口径下预期≈引擎，须实测；对拍两臂 `preFilterSkipped` 应相同）。B 线值：14~17 是平台区，15 拦得多（ROI 提升最大）、16 净额最稳（两样本被拦组零大赢、历史三窗全负）。C **前置于 A**：是否先接实时 creator 预留解析（同时决定做市线集中度双控在实盘的语义）。D 样本内挑的线，建议再用三窗之外的新窗口留出验证（需先补回填）。本轮未改任何策略。

*工具*（未提交，同既往 tmp 研究脚本）：`scripts/tmp-steady-hold/lib.cjs`（快照加载 + 首回合 FIFO 划分〔取自 `scripts/tmp-round-pnl.cjs` 纯函数〕+ fire 帧持仓结构现算 + token_create 回填键）、`analyze.cjs <mode>`（`overview / calib / buckets / natural / scan / nested / one / strat / who / post / cases / profile / corr / weak / merged / types`）；抽取沿用 `scripts/tmp-riseleg-crowd/extract.cjs`（182 只读），回填键补抽 `events.cjs`（同地址多行全保留——同事件有重复写入，首版只看第一行漏了回填键）。数据：182 `/home/ubuntu/scratch-steadyhold/`、本地 `data/type-study/steadyhold-*.json.gz`、`logs/steady-hold-study-20261205/`。口径坑：① FA top1/top2 ≠ 池内最大买家——含 creator 预留修正（现算 top3/top5 与 FA 逐位对账一致、top1/top2 对不上才发现）；② `trades[].signal_id` 才是卖信号 id，回合末笔卖出取 `t.id` 会全部匹配不上；③ 窗内置换检验里视图对象必须真的被规则函数消费（首版 `run` 闭包仍读原数组，假世界与实测逐位相同）。

### T302 续 ★更正：「creator 预留」实为 dev 创建交易内自买——回测里的 T259d 修正是同一笔筹码的重复计数；实盘 / 虚拟的零修正才是正确口径；本节主结论作废（2026-12-05 用户裁定「1. 先接实时 creator 预留解析；2. 然后落 top2HolderSupplyPct > 16；3. 然后再看看 top1」——落码前核对实时口径，逐票拉创建交易回执后发现前提不成立；**仍未改任何代码 / 包 / 注册表，处置待用户裁定**）

*怎么发现的*：要接实时解析，就得逐字复刻回填脚本的口径。把 FA 的并入逻辑（池内净持仓 + creatorReserveTokens，记在白手套 / creator 名下）现算一遍去对 FA 快照，发现对不上的票 FA 值恰是两倍（运气 `0xe6b854961ab2e449b230ca42a93de3090b5a7777`：FA top1HolderSupplyPct 16.36%，而池内 creator 持仓 8.18% = creatorReserveRaw 8.18%）——同一笔筹码算了两遍。于是对现行三窗 **353 张成交票全部**只读拉创建交易回执（182，`scratch-steadyhold/receipts-all.cjs`，按日志逐条比对）：

| 创建交易内 creator 收到的本币（R） vs 同一交易内 creator 名下 TokenBought / TokenPurchase 的买入量（B） | 票 | 含义 |
|---|---:|---|
| R = B > 0 | **329** | 全部是 dev 自买——有事件、有 tick、本就在 FA 持仓里 |
| R = 0 | 24 | dev 没自买 |
| **B = 0 < R（无买入事件的免费直得）** | **0** | **不存在** |
| 混合 | 0 | |

- 链上结构（flap）：mint 全量进 portal（`Transfer 0x0→portal 1e27`），creator 的币只来自创建交易里的一笔 `TokenBought`（trader=creator）——flap dev 自买中位 **0.50 BNB / 4.66% 总量**（353 票口径：=0 24 张、中位 4.29%、p75 8.10%、p90 11.23%、max 27.63%；≥7.5% 的 92 张）。four.meme 5 张同理（`TokenPurchase`，account=creator）。**没有「creator 预 mint」这回事**。
- T259d 两张案源同样：「SILO」`0x6e12872452a51ba784127f62a3de912873137777` 的「预留 5.59%」= 创建交易内自买 0.308 BNB 的 55.88M；「币安金狗」`0x72875527f15154a9a140328f2d0f2e5ff0897777` 的「预留 8.10%」= 自买 0.5 BNB 的 81.04M（随后同交易转给白手套 `0x466544a7008718f2ecdcdaee8e55c82d92c87976`）。T259d 记的口径根因「creator 预 mint 无 buy tick 不进 _walletNetTokens」不成立。
- **回测路径**：FA `top1/top2HolderSupplyPct`、`top1/top2HolderCircPct` = 池内净持仓 **+ creatorReserveTokens** → dev 自买被计两次；且这个量是静态的——dev 把币卖光后仍按创建时的自买量计入（白手套情形记在白手套名下）。现算「池内净持仓 + R」与 FA 快照对账：**286 / 288 张有键成交票相对差 <5%**。
- **实时 / 虚拟 / live 路径**：collector info 不带回填键 → 零修正 → `top1/top2` 四键 = 纯池内买家净持仓 = **正确口径**。⇒ 不是「实盘缺解析」，而是**回测多算了一次**；主节「落地前提 = 先接实时 creator 预留解析」作废——接上反而会把实盘也变成重复计数。

*对主节结论的更正*
- 翻倍口径 `top2HolderSupplyPct > 16` 的 40 张（现行）拆开：**16 张** dev 自买多且到买点仍持有（Σ +0.0224 B，大赢 0）+ **24 张** dev 已经卖出、只是回测把创建时的自买量静态算进去（Σ −0.2399 B，大亏 11，大赢 0）。这 40 张在正确口径下 `top2HolderSupplyPct` 中位只有 **11.30**，> 16 的仅 8 张。历史 260 票同构（20 张 Σ −0.0945 + 25 张 Σ −0.2122）。
- **正确口径重做**（纯买家，= 实盘语义；现行 / 历史，只定线嵌套留一窗）：

| 刻画（> 线 拦） | 被拦（现行 / 历史） | Σ首回合 | 大赢 | 嵌套 oof | p |
|---|---|---|---:|---|---|
| dev 当前净持仓÷总量 > 8% | 19 / 24 | −0.0145 / −0.1618 B | 0 / 0 | +0.30 / +0.12 B | 0.093 / 0.033 |
| `top1HolderSupplyPct`（纯买家）> 10% | 12 / 16 | +0.0181 / −0.0581 B | 0 / 0 | +1.08 / +0.35 B | 0.61 / 0.089 |
| `top2HolderSupplyPct`（纯买家）> 14% | 13 / 17 | −0.0916 / −0.1678 B | 0 / 0 | +0.73 / +0.41 B | 0.36 / 0.10 |
| `top2HolderCircPct`（纯买家）> 45% | 59 / 70 | +0.0656 / −0.0539 B | 0 / 1 | +0.07 / +0.65 B | 0.025 / 0.28 |
| dev 创建时自买÷总量 > 8% | 61 / 69 | **+1.3843 / +0.9007 B** | 5 / 4 | — | 不可拦 |

⇒ 正确口径下「筹码最集中的约两成是零大赢、期望≈0 的尾部」**不成立**：剩一个很小的尾巴（dev 到买点仍持有 > 8% 总量：19~24 张、零大赢、Σ ≈ 0~−0.16 B），效应量小、两样本 p 值 0.09 / 0.03，**不建议落**；主节的「线值 15 / 16、ROI +4~6pt、合并弱庄 −0.30 / −0.39 B」全部是重复计数口径的产物，作废。top1 与 top2 在正确口径下都不分盈亏——主节里「top2 比 top1 强」同样是口径假象（top2 把 dev 自买和另一大户相加，翻倍后更容易越线）。

*对现行做市判据的影响（比持续上涨那条更要紧）*：PT134 的 `top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40` 是在**翻倍口径**的回测上校准的——做市买点票龄 15~60 秒、dev 还没卖，回测里 top1 ≈ 2×创建时自买，所以这条在回测里的实际语义 ≈「dev 创建时自买 < 7.5% 总量」；而 v102 虚拟与实盘走正确口径，同一行代码的语义是「dev 自买 < 15%」——**实盘比回测宽松一倍**（353 张成交票里 dev 自买 7.5%~15% 的有 78 张）。另：回测窗口起点后 8 小时的票不在回填范围（回填窗 UTC 08:00 起、回测窗 00:00 / 06:00 起），现行 353 张成交票里 **65 张无键、零修正**跑的（steady 41、做市 5、信念坑 6、未火 8、弱庄 5）——做市大赢家 제로（dev 自买 15.24%，+359.6%）正因为无键才过线，若有键按回测口径 15.24 > 15 会被拦掉。即 T299 续六 C4 的回测结果是「82% 翻倍口径 + 18% 正确口径」的混合，且做市线的三窗数字不能按单一语义读。

*处置（待用户裁定）*：A **撤销回测里的重复计数**（T259d 并入整段退场或回填键不再消费），让回测 = 实盘 = 纯买家口径——正确性修复，不以盈亏为采纳条件，但它会改变现行做市判据的回测行为；B 撤销后**做市判据的两条集中度子句须按正确口径重新校准**（151 集合上重跑 M2 / C1 / C4，线值会变；需引擎 A/B）；C 持续上涨 `top2HolderSupplyPct > 16` **不落**；D 「补回填缺口」不再需要（修正本身要撤）。本轮零改动。

*工具 / 数据*（未提交）：`scratch-steadyhold/receipts-all.cjs`（182 只读：353 张创建交易回执 → R / B / 支付方式）、`receipt-raw.cjs`（逐 log 结构）、本地 `data/type-study/steadyhold-all-receipts.json`；`scripts/tmp-steady-hold/lib.cjs` 增 `correctedTop`（FA 并入逻辑逐字复刻，对账 99%）、`devHoldSupply` / `devInitBuyPct` / `trueTop*`（正确口径）。口径坑：① 快照 tick 的钱包字段是**索引**不是地址（拿地址去查净持仓表全空）；② flap `TokenBought` 无 indexed 参数，token / trader / amount 全在 data（按 topics 取会全部漏匹配）；③ 回填脚本对「任意 token 合约的 to===creator」求和（16 张票混入了找零的别的币，量级可忽略）。

## T303 「上涨 → 下跌到底（破发）→ 短时间涌入一批流量 → 再上涨」形状：现行三窗 353 票诊断——同形票在全部买信号与成交票里都是孤例；「短时间涌入」方向与直觉一致但只有 5 张；三窗同向的弱标记是「上涨腿起点在首价之下」（2026-12-05 用户看 w1102 回测 김마니 P19 −27.95% 后提问「其曲线是，上涨一定幅度，下跌到底，再上涨。上涨后下跌到底我觉得没问题，但问题是下跌到底后很短时间涌入一批流量。如果是破发后，缓慢涌入流量我觉得正常，这个给一种非常浓厚的作弊味道，K线也是非常难看，请帮我找一下，是不是类似的票，比较容易亏损」；**只读分析零改动——未做任何代码 / 包 / 注册表改动、未跑引擎 A/B；处置待用户裁定**）

*缘起与案源取证*（逐笔核对 wss_price_ticks，38 笔）：**김마니** `0xaea8666dbc035782fb71b0704c0a58d7533e7777`（flap；w1102 `3ee8a7ea`，2026-11-02 14:51:49Z，P19·首买，−27.95% / −0.0559 B，持有 112.8s 下跌止损A地板全清）。形状三段：①+0s 首钱包 `0x61e697835cb1bc6f0d3e7fccb83e6b819c066f1e` 买 0.699 B → +20s **同块三钱包各 ≈0.164 B**（`0x27cbfc4b1113971d9fba3cf98316074c5ca83913` / `0xe49925d802a1fb5bc38a7e3fb90e55da63dee7de` / `0x8ad19b5c77c81025fb5dff04349af06e92886dfa`，同一聚合路由）推到较首价 +19.2%；②+27s 首钱包清仓得 0.799 B → +36s 等额三钱包**同块全卖**，价砸到约 −23%，+61s 创最低 **−24.3%**（第一波 4 个钱包 4/4 在砸盘段清仓）；③静默 33s → +94~103s **9 秒 8 笔 1.159 B、8 个全新钱包**（+95s 同块 0.0998 / 0.1975 / 0.1997 三笔、+100s 同块 0.0988 / 0.0988 两笔）拉回 +50.3%，P19 在最后一笔上触发；**+104s 起拉升钱包逐个出货**（+104s 0.239 B / +108s 0.208 B / +156s 0.167 B / +166s 0.264 B），第一波钱包与拉升钱包零重叠。

*样本与口径*：现行三窗基线（主包 v101 + PT134：w1003 `789acce8` / w1019 `dac4085c` / w1102 `3ee8a7ea`）**全部成交票 353 张**（w1003 156 / w1019 102 / w1102 95；整票 +19.0642 B / 胜 198 与基线逐位相同）。盈亏 = **首回合口径**（同 T301/T302）：353 票 197 胜 140 负 16 平 / **+17.3600 B / ROI 24.59%**（逐窗 34.82 / 19.87 / 12.86%；回补回合另 +1.70 B 不计）。形状特征一律从逐笔 ticks 现算（353 票 55,541 行，逐票行数对账通过、fire tick 价与信号价零偏差）：发行价 = 首笔买入后价格；前高 = 买点前最高可靠价；低点 = 前高之后的最低可靠价；「破发」= 低点较发行价 <0；「涌入」= 低点之后到买点的非尘买入。案源票现算值与信号快照逐项吻合（+19.16 / −24.28 / +50.3 / 8 笔 1.1588 B 跨度 9s 最大间隔 33s ↔ `athVsLaunchPct` / `launchMinVsFloorPct` / `riseLegAmplPct` / `burstWaveBuyN` / `actBuyBnb` / `burstWaveSec` / `legMaxGapSec`）。

*结果一：同形票是孤例——触发层与成交层都是*。三窗**全部买信号 12,450 条**（成交 417）里，「上涨腿起点较首价 ≤−10% ∧ 块级上涨腿 <10s ∧ 腿涨幅 ≥40%」（≈案源形状）**只有 1 条 = 김마니 自己**；「腿起点 <0 ∧ 块级腿 <10s」共 607 条、成交仅 6 条（其余未进入成交——normal 类型丢弃或被门拦）；P19 持续上涨腿 519 条信号里「腿起点 <0 ∧ 时间腿 ≥20s ∧ 块级腿 <10s」6 条（成交 2：김마니、ZDONUT `0xe1ec60fee5c2ea3264795eddd28bb60929a47777`）。P19「腿起点 <0」进入类型通路的 121 条里被拦 62 条，主拒因 = `late_reheat` 41 / `crowd_buy_in` 6 / `launch_bundle_dom` 4 / `split_buy_mid` 4 / `dust_padded_crowd` 3。v102 前向 6 张成交票无同形票。→ 这种形状已被「normal 丢弃 + 因子门」挡在门外，不是系统性漏勺。

*结果二：放宽到「破发后反弹到位」的票偏弱，但不是「容易亏」*（首回合）：

| 形状（由宽到严） | 票 | 胜/负/平 | ROI | Σ首回合 | 中位 | ≤−15% | ≥+100% | 逐窗 ROI |
|---|---:|---|---:|---:|---:|---:|---:|---|
| 全体成交票 | 353 | 197/140/16 | 24.59% | +17.3600 B | +1.8% | 13% | 36 | 34.82 / 19.87 / 12.86 |
| 买点前破发（前高后跌破首价） | 50 | 28/16/6 | 14.36% | +1.4362 B | +1.2% | 12% | 2 | 21.08 / 1.14 / 9.69 |
| 破发 ∧ 前高≥10% ∧ 反弹≥20% | 35 | 18/13/4 | 11.09% | +0.7761 B | +0.6% | 14% | 1 | 17.45 / −1.08 / 9.69 |
| 破发≤−10% ∧ 前高≥15% ∧ 反弹≥30% | 11 | 7/4/0 | 5.79% | +0.1273 B | +1.2% | 27% | 0 | 4.90 / 1.19 / 8.26 |
| 破发 ∧ 一批涌入（末 10s≥80% ∧ ≥3 笔） | 3 | 1/1/1 | 1.21% | +0.0073 B | 0.0% | 33% | 0 | 15.79 / — / −27.95 |
| 严格同形（破发≤−15% ∧ 前高≥15% ∧ 反弹≥40% ∧ 低点距买点≤60s） | **1** | 0/1/0 | −27.95% | −0.0559 B | — | — | — | — / — / −27.95 |

- 亏损率（≤−15%）与全体相同（14% vs 13%），差在**不出大赢家**（35 票 1 张 = 3% vs 全体 10%）——与 T302「零大赢、期望≈0 的尾部」同型，净额仍为正。深破发后明显反弹的 11 张：김마니 −27.9 / 단결둔 `0x7316548733b24576fd4877693580c79fed1d7777` −17.6 / 薄饼 `0xd1f1dfb7a9ca444149c94899c4f9f904269f7777` −16.8 / 嘉豪协会 `0xf07646ae10d5f149842264cd725a1a9a06ce7777` −8.9 ｜ Daisuke `0x87a293a236d9a2bf2debe02a6b84ae7b015a7777` +0.6 / 撒币哥 `0xefa812ab8fd8ee9f94bdba07e0f4fbbd31da7777` +1.2 / エゾモモンガ `0x97ba3f19cbbaa21130861c9a3bdcee4fae9c7777` +6.5 / 하빔이 `0x7918c37e32a1988f1cb0e6f8a3e516c077567777` +6.6 / 怡帅 `0xc0b0488d5fa6af23e5011af2c107a9da06817777` +6.9 / 改变人生 `0xa3ce625c028653952eaaa472e9e56258ca337777` +35.8 / 共进 `0x3fd616367bed543cdb8623ba4322ef44bae77777` +77.2（全部 steady；除 김마니 外都是「缓慢涌入」）。

*结果三：「短时间涌入」vs「缓慢涌入」——方向与直觉一致，但只有 5 张、换样本方向翻转*。「破发 ∧ 反弹≥20%」35 张按**低点距买点**切：≤60s **5 张 2 胜 2 负 1 平 ROI −3.91%**（김마니 −27.95 / 薄饼 −16.79 / 币安人生 `0xe3cb4d60162fcd937aad4ede9b83ec44739e7777` 0.00 / 币安热搜 `0x83addeaf34bc11cbed9501efd231515d2c7d7777` +15.10 / 大輔 `0x5b78cceda4dc7dac719e17e76d0000e73c5a7777` +10.10）｜60~120s 12 张 6 胜 6 负 +2.52%｜>120s **19 张 11 胜 5 负 3 平 +21.52%**（零亏损 ≤−15%）。置换检验：快 vs 慢 差 −25.4pt **P=0.074**、≤120s vs >120s 差 −20.9pt P=0.053、快 vs 其余 P=0.122。
- ★**不稳健**：① 5 张里 4 张在 w1102（w1019 零张）；② 同一切法放到「深回调（前高回撤≤−25%）∧ 反弹≥20%」45 张上**方向相反**（≤60s 7 张 +34.73% / 60~120s 16 张 +14.55% / >120s 22 张 +7.29%；其中未破发的 28 张：≤60s 4 张 +68.19%）——「快=差」只在破发票里出现；③ 用「流量挤在末 10s」定义「一批涌入」：破发票里仅 3 张（Z型宇宙 `0x52f7365bfe2317ed36b3eafa97a1e26c45c17777` 0.00 / 김마니 −27.95 / U23 `0xb96de1cf087d8d13fd3f8eb41005fa6485457777` +31.58），全体 10 张 6 胜 3 负 1 平 ROI 42.93%；「时间腿≥20s 但块级腿<10s」全体 25 张 15 胜 10 负（steady 15 张 7 胜 8 负、中位 −2.6%、ROI +48.25%，其中起点在首价之下的只有 김마니 一张）——「一批涌入」赢家输家都有，区分不了（T301 Qmini 签名、CD425 同结论）。

*结果四：三窗同向的弱标记在另一个维度——上涨腿起点在首价之下*（FA 现成键 `riseLegStartVsFirstPct < 0`，即这波上涨腿是从破发区起步的）：

| 上涨腿起点较首价 | 票 | 胜/负/平 | ROI | Σ首回合 | ≥+100% | 逐窗 ROI |
|---|---:|---|---:|---:|---:|---|
| A <0（破发区起步） | 82 | 39/33/10 | 9.48% | +1.5544 B | 2 | 15.55 / 0.90 / 5.09 |
| B 首价~+10% | 175 | 104/68/3 | 23.61% | +8.2636 B | 14 | 27.79 / 22.97 / 18.66 |
| C ≥+10% | 61 | 32/27/2 | 33.74% | +4.1162 B | 12 | 53.82 / 26.72 / 9.45 |

- A vs B 差 −14.13pt（置换 P=0.042）。**仅 steady_trend_climb**：A **59 票 26 胜 29 负 4 平 ROI 4.07% / +0.4806 B / 零大赢家**，逐窗 5.84 / −0.15 / 5.00%（27 / 15 / 17 票），其余 149 票 25.81%（26.59 / 28.35 / 22.04%）——三窗同向，差 −21.74pt（P=0.007）；随机同规模子集净额/ROI ≤ 实际的比例 0.020。起点细分（steady）：≤−20% 7 票 −3.47% / −20~−10% 17 票 +6.30% / −10~0 35 票 +4.50% ｜ 0~+10% 108 票 +24.66%（逐窗 23.8 / 24.9 / 25.6）｜ +10~+20% 26 票 +11.17% ｜ +20~+30% 15 票 +59.52%（>+30% 已被 `rise_leg_start_high` 臂拦）——<0 的三档都低，≥0 不单调。
- **留一窗（只用两窗选「起点<线」的线、第三窗评估；steady）**：三折选线 0 / −15 / −15；测试窗被拦 27 票 +5.84%（+0.3151 B，大赢 0）/ 3 票 +4.97%（+0.0298 B）/ 5 票 +3.75%（+0.0375 B），留组 ROI 26.59% vs 全组 20.22% ｜ 22.08% vs 21.23% ｜ 18.44% vs 17.22%——三折同向，oof 被拦 35 票净 **+0.3824 B**（正）。全类型同法：三折都选 −7.5，oof 40 票 +0.5525 B（大赢 1）。
- **不是省钱型**：被拦桶是正期望，拦掉 = 静态少赚 +0.48 B（steady 首回合 +8.17 B 的 6%）换 ROI 约 +4pt；控 token 年龄（<180s / 180~600s / ≥600s）三段 A 组都低于 B（−0.06 / 17.99 / 8.29 vs 24.89 / 22.45 / 17.41%）。最差的一格 = **steady ∧ 起点<0 ∧ 票龄<180s：21 票 5 胜 15 负 1 平 ROI −2.27% / −0.0955 B / ≤−15% 43% / 零大赢家**（对照同龄起点≥0 的 90 票 +25.4%）。21 张里只有 4 张是「明显反弹后买」（김마尼 / 단결둔 / 薄饼 / 糖豆 `0x9af972a2e0335107a4b5cd198a5a65b39c6277777`），其余 17 张是「破发后慢慢爬、买在小回调低点」：大脸妹 `0xd136aa913c889791487230d963bda06d65477777` −25.2 / 감자 `0xfbd32fa789e0441c4b82d132f2361e395a1c7777` −22.1 / LeTired `0x84b55c84c7551e518a07d916eecf5f569dfe7777` −17.0 / 大祭司 `0xd0451a539ce2d4321f72e7f1e91c65db8ed87777` −16.4 / PizzaGuy `0x77deaba13d4be27b7ab8c52c5bfd35f766fc7777` −16.1 / alice `0xf91c4e5c3fb54fcc1aeb10ddb3fa7e89f8787777` −15.4 / Cashless `0xfd571fd6f29d0a72135233ae0a21868d6ca27777` −12.6 / NET `0x96744b9fe6e2898696238e948fe4ace0546477777` −10.7 / 熊猫 `0x4cdd476005bb25d06e6cc9a61dac5e1923a17777` −7.0 / Looogen `0xa9b2b5105de496984a239bd471191beb4b4c7777` −4.8 / 誓死效忠币安 `0xdaae24feebb0f3f80ef8f448b2e8bf244c567777` −2.0 / 鼠鼠币 `0x4313d0935cfac42a852290dd26d1381762177777` −0.6 ｜ 币安理财 `0x029d09094fd956068a5d5c3e3f47ccf397607777` 0.0 ｜ 糖豆 +18.1 / TEMIR `0x40a1d2f05a99e0632eb16ffc577dea995d94ffff` +31.2 / 重生之我在币安广场赚了1 `0x640ab5508a2933880a17f7d226f449949e0e7777` +35.5 / 校长C总人生 `0x30a39bd48f87dfe75e7907e75062ba6c89c57777` +37.8 / Muu-chan `0xfa99d9b5bee5b3dac7fd525c6a696afd87637777` +41.9。
- 非 steady 类型上不成立：unfired 19 票 +16.95%（大赢 1）、独舞 1 票 +208.22%、弱庄 2 票 +3.30%、信念坑 1 票 0.00%。

*案源票为什么漏网*：因子门 69 个门行零命中，steady 激活的 14 臂全部差一段——`rise_leg_too_short` 线 30s（时间腿 42.2s 过线，**块级腿只有 7.2s**）、`crowd_buy_in` 线 12（买前 30s 涌入 8 钱包）、`wash_wallet_cluster` 买笔占比线 80%（65.22%，对倒 7 户）、`rise_leg_start_high` 线 +30%（起点 −24.29%，方向相反）、`late_reheat` 线 300s（票龄 103s）、`gap_split_shape` 空窗≥95s ∧ 占≥90% ∧ 前段>4×后段（33s / 78.2% / 前 0B 后 1.159B）、`launch_bundle_dom` 0%；AF3 act=high ∧ sbw=burst → high_skip；BP stuffingOnly 同块等额 2 钱包（线 8）。腿龄臂量的是**时间腿**，静默把 42s 的腿撑过了 30s 线——按块算只有 7.2s。

*结论*：① 用户问的「同形状票是否容易亏损」——**在现行策略里没有足够样本回答**：全部买信号里严格同形只有案源 1 条；成交票里「破发后反弹到位」35 张偏弱（ROI 11.1% vs 24.6%，不出大赢家）但净额为正、亏损率不高于全体；② 「短时间涌入比缓慢涌入更危险」——方向一致（快 5 张 −3.9% vs 慢 19 张 +21.5%），但只有 5 张、集中在一个窗口、换到未破发的深回调票方向相反，**不足以立据**；③ 数据里站得住的是更宽的一刀：**持续上涨腿从首价之下（破发区）起步的 59 票三窗 ROI 都在 0~6%、零大赢家**（留一窗三折同向、p≈0.02），是正期望的「低效桶」而非亏损桶。均为 fire 点静态对比，不建模触发动力学，数字不作预期收益（gate-effect-engine-ab）。

*余留（待用户裁定）*：A 维持现状（孤例不立法；T301 同款前向观察——v102 每张信号快照已带 `riseLegStartVsFirstPct` / `blockRiseLegSec`，工具可直接对虚拟实验出同一张表）；B 把「上涨腿起点在首价之下」做成 steady / 弱庄的显式激活臂（判据 `riseLegStartVsFirstPct < 0` 或 `<= -10`，与 `rise_leg_start_high` 对偶；落法 = 因子门 FP66 → FP67、policy `factorCheckArmActivate` 追加、注册表 bump + 单测）——静态 ROI 约 +4pt、净额约 −0.48 B，**须引擎 A/B，且对拍为正也不自行设缺省**；C 仅给「时间腿被静默撑长」补块级腿龄臂（`blockRiseLegSec < 10 ∧ riseLegSec >= 20` ∧ 起点<0）——三窗全部买信号里只多拦 4 条，价值很小，不建议。本轮未改任何策略。

*工具*（未提交，同既往 tmp 研究脚本）：`scripts/tmp-vshape-extract.cjs`（182 只读抽取：已成交买信号全量快照 + 成交 + 卖信号 + 逐票 ticks [首笔, 首买+10min]，keyset 翻页 + 逐票行数对账 + 主键去重；`<输出.json.gz> <实验 id 或前缀>…`，可对虚拟实验跑）、`tmp-vshape-build.cjs`（本地零 DB：ticks → 前高/低点/反弹/涌入特征 + 首回合与整票盈亏；案源对账 `--show <token>`）。数据：182 `/home/ubuntu/scratch-fsm/vshape-*`、本地 `/tmp/t303/`（临时）。口径注意：FA `launchMinVsFloorPct` 分母是 min(平台常量, 首买价)，与「前高之后跌破首价」不是同一集合（65 vs 50 张，交集 28）；`blockRiseLegSec`（T299 块级上涨腿）是「时间腿被静默撑长」的直接度量。

### T302 续二 ★复核确认（用户「谨慎对待你关于『实盘的值才是对的，回测是错的』的这个判断，当时应该是做了不少分析定位问题的」）：重复计数成立——真实 FA 重放 + 链上 Transfer 日志 + 全市场抽样三重独立验证；但上一轮两处表述需更正（2026-12-05；**仍零改动，处置待用户裁定**）

*复核方法*（不再依赖现算反推，三路独立证据）：① **真实 FA 重放**（182 主树 `90513953` 的 `FourMemeFactorAggregator` + `wss_price_ticks` 真实行，19 张票；带 / 不带 `creatorReserveTokens` 两臂注册，tick 对象形状逐字同 `BacktestEngine._loadWssTicks`；`processTick` 入口无 age 门槛、preFilter 只在 build 层，创建交易内的 tick 恒进 state）——带修正一臂与信号快照**逐位相同**（19 张 top1c 差值全 0，仅慈善CZ 因帧错位差 4.35），重放可信；② **链上余额**（`eth_getLogs` 拉本币 `Transfer` 里 from / to ∈ {creator, 白手套} 的全部日志，逐条累加）；③ **全市场等间隔抽样**（三窗 `token_create` 行 300 个，不限于成交票）。

*结论一：重复计数成立*

| 票 | 创建交易内 creator 收到本币 R | 对应的 `TokenBought` ↔ tick 行 | FA 池内 dev 方向持仓（不带修正） | 链上 fire 时刻余额 | top1HolderCircPct 带修正 → 不带 |
|---|---|---|---|---|---|
| SILO `0x6e12872452a51ba784127f62a3de912873137777`（T259d 案源） | 55.88M（5.59%） | #107 BUY trader=creator 付 0.308 BNB ↔ tick #107 55.88M | **64.62M** | **64.62M** | **44.25 → 29.86** |
| 币安金狗 `0x72875527f15154a9a140328f2d0f2e5ff0897777`（T259d 案源） | 81.04M（8.10%） | #242 BUY trader=creator 付 0.5 BNB ↔ tick #242；同交易转给 `0x466544a7…87976` | 白手套 **81.04M** | 白手套 **81.04M** | **62.30 → 45.25** |
| 运气 `0xe6b854961ab2e449b230ca42a93de3090b5a7777` | 81.82M | #323 ↔ tick #323 | 81.82M | 81.82M | 71.17 → 55.24 |
| FELIX `0x0e68a2c6a51ec0d9b12d6066dc7692fc123f7777` | 112.28M | #618 ↔ tick #618 | 112.28M | 112.28M | 63.02 → 46.01 |
| zCAT `0x872432e1ac07995a47edd981b9a65ad26cd17777` | 134.95M | #503 ↔ tick #503 | 0（已清仓） | 0 | 35.57 → 20.63 |
| 重生之我在币安广场赚了100个亿 `0x640ab5508a2933880a17f7d226f449949e0e7777` | 121.32M | #185 ↔ tick #185 | 0（已清仓） | 0 | 34.22 → 44.19 |

- R = 同一交易里 creator 名下 `TokenBought`（four.meme 为 `TokenPurchase`）的买入量——dev 付了钱的买入，有事件、有 tick、已在 `_walletNetTokens`。T259d 案源 SILO 的「FA 29.2% vs 真实 43.7%」：重放不带修正 29.86%、带修正 44.25%——「真实」=（池内 64.62M + 再加一次自买 55.88M）÷（流通 + 55.88M），自买算了两遍；链上 fire 时刻 creator 真实余额 64.62M = **不带修正**的 FA 池内值。
- 全市场抽样 300 个创建交易：R = 创建交易内自买 150、R = 0 150、**无买入事件的直得 0**。flap 两种创建路径（calldata selector）：`0x8cb5772c`（tx.from = creator，直接调 portal）/ `0xf752ef6c`（经发币服务合约——`TokenCreated.creator` 是该合约 `0x90497450…`，真实 dev = tx.from，币最终转给 tx.from；回填脚本把这个 tx.from 标成「白手套」——**所谓白手套 = 经服务合约发币的真实 dev 钱包**，不是代持）。

*结论二：T259d 当时观察到的现象是真的，但根因是「普通转账」，不是「预留」*（更正上一轮「根因不成立」的笼统说法）。SILO 完整链上轨迹：创建块自买 55.88M → 块 128806195 再买 8.74M（余额 64.62M，我方 fire，FA 原口径看得见它是最大持仓者）→ fire 后约 65 秒 **从 `0x763137fc…`（池内第二大持仓者）收到 55.03M** → 随即一次性砸出 120.41M。「砸出的量 > 自己买的量」成立；多出来的是同伙钱包**普通转账**转入的，不是预 mint（推断：这笔 55.03M 恰与创建时自买量 55.88M 接近，容易被读成「预留筹码一并砸出」）。同款：AGI `0x898af40efeadb41fd0b6f8990dc44898266e7777` 的 creator 把 70M 普通转账分发给三个钱包（其一 `0xa6784185…` 是 FELIX 的 creator；链上余额 0，FA 池内仍记 70.03M）；小武 `0x37d131b930e53dfc830ede12fd0ac728363b7777` 的 creator 把 70.39M 转给 `0xc1dc1500…`（「重生…」的 creator；链上 69.39M，FA 池内 139.78M）。**普通转账不是买卖事件、不进 tick，FA 的持仓口径看不到**——这才是 T259d 原始动机（dev 实际掌控的筹码被低估）指向的真实缺口；它的修正没有补这个缺口，反而把自买重复计入。⇒ 「实盘的值才是对的」应读作：**不带修正时实盘 = 回测且无重复计数；但它也不是完整的链上真相（不跟踪转账归集 / 分发）**。

*结论三：带修正相对不带修正的三种失真*（更正上一轮「做市判据实盘比回测宽松一倍」的过度简化）：① dev 仍持有自买且 tick 钱包 = R 归属钱包 → top1 翻倍（运气 16.36 → 8.18、币安金狗 16.21 → 8.10、齐齐哈尔 11.40 → 5.70；做市票 SI 12.64 → 7.86、太空熊 9.77 → 4.53〔后者是 dev 已清仓、回测按 R 静态计入〕）；② dev 已卖出 / 清仓 → 回测仍按创建时自买量静态计入（zCAT、重生——重生的 top1c 反而由 44.19 降到 34.22，因为分母也多加了 R）；③ tick 钱包 ≠ R 归属钱包（经服务合约发币且 sender 解析落在 creator 上）→ top1 不变、top2 多一份（做市票 kawaii：top1s 9.49 不变、top2s 18.98 → 14.29；1、HOME 同款）。做市判据 `top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40` 在回测里是这三种失真的混合，实盘 / 虚拟（零修正）没有；撤不撤、怎么重校准，须在 151 集合上用引擎 A/B 定。

*处置（待用户裁定）*：A **撤销回测里的重复计数**（T259d 并入退场，回测 = 实盘）；B 做市判据两条集中度子句按不带修正的口径重校准（151 集合 M2 / C1 / C4 重跑）；C（新增）**「dev 团伙实际掌控的筹码」若要识别**，是另一个课题——需要跟踪 creator 及关联钱包的 `Transfer` 归集 / 分发（买点前就能看到「第一大持仓者把币转给了谁 / 从谁收到」），与创建时自买量无关；D 持续上涨 `top2HolderSupplyPct > 16` 不落。本轮零改动。

*工具 / 数据*（未提交；182 `/home/ubuntu/scratch-steadyhold/`）：`fa-replay.cjs`（真实 FA 两臂重放 + 回执 `TokenBought` ↔ tick 行对应 + `eth_getLogs` 余额轨迹 → `fa-replay.json`）、`market-sample.cjs`（等间隔抽样 + calldata selector）、`transfer-detail.cjs`（creator 相关 Transfer 逐条对照 ticks）。坑：重放脚本 select 列漏 `token_address` → `processTick` 全部 return，两臂输出成「无 tick」状态（100% / 0%）——带修正臂与信号快照逐位对账是发现它的办法；`eth_getLogs` 单批失败会让余额算成负数，须逐条打印核对。

### T302 续三 落地：回撤 + 做市判据重校准 + 「修正前的信息」在正确口径下的对应物（2026-12-05 用户「好，继续吧」→「1.回撤；2.校准」「3. 先不做；4. 基于新数据，看看 top2HolderSupplyPct 等指标还有没有用，修正前有明显用，修正后反而无用，这个并不合理」）

*A. 回撤落地*（代码 `a4fb4fb4`，已 push）：逐字反向恢复 T259d 引入提交 `8a461470` 的形状——FA `registerToken` 不再存预留两键、`_creatorReserveAdjustment` 与 `_buildFactorMap` 并入块删除、top1/top2 四键恢复 `_top1Net` / `_nA + _nB` ÷ `_circDen` / `totalSupply`（留 T302 史注）；`token-create-meta` 两键映射删除（恢复七键）；`BacktestEngine` `_mergeCreatorReserveMeta` 与两处 `registerToken` 透传删除；`wss_events` 回填键留在库里不消费。单测：`_test_creator_reserve_holding` → `_test_creator_reserve_retired`（12 条：四键纯池内口径精确值 / 携带两键不再改变任何输出 / 真实形状复刻〔dev 自买 55.88M 只计一份〕/ 窗口通道七键 / 源码锁）；`_test_backtest_window_token_universe` F8/F9 恢复七键。全量 332 文件相对回撤前**零新增失败**，且 `_test_top2_holder_circ` / `_test_top_holder_supply` 两个原口径测试由失败恢复通过（它们在 origin/main 上失败正是因为重复计数）。唯一策略消费者 = 做市判据 PT134 的集中度双控；实时 / 虚拟路径零变化。182 主树由 daily cron 自动跟进。

*B. 做市判据重校准*（151 集合 `mm-slow-rise-62`，182 隔离工作树 `/home/ubuntu/richer-js-t302` @ `a4fb4fb4`；每臂重跑闸门〔HEAD 硬断言 + 回撤反证单测 + PT/FP 打印〕；对拍臂注册表判据与包 P20 同文〔本地补丁，跑完恢复〕；七臂完整性三条全 0）

| 臂（151 集合） | 票 | 胜率 | 净额 | 收益率 | 毕业票 | 相对「无集中度」少买 |
|---|---:|---:|---:|---:|---:|---|
| Y 集中度两条全去掉（= M2）`47ab6b48` | 35 | 42.9% | +2.0891 B | +29.84% | 12 | — |
| **C4′ 现行线值 top1s≤15 ∧ top2c≤40（回撤后口径）`1dac7504`** | **30** | **50.0%** | **+2.5445 B** | **+42.41%** | **12** | 5 张全亏 Σ −0.3462，零毕业误杀 |
| L1 top1s≤8 ∧ top2c≤32 `2c80e1df` | 20 | 60.0% | +2.4534 B | +61.33% | 9 | 15 张 Σ −0.3472，含 3 张毕业票 |
| L2 top1s≤8 ∧ top2c≤35 `941db277` | 21 | 57.1% | +2.3927 B | +56.97% | 9 | 14 张，含 3 张毕业票 |
| L3 只控 top2c≤32 `fc00ecec` | 26 | 53.8% | +2.4269 B | +46.67% | 11 | 9 张，含 1 张毕业票 |
| L4 top1s≤9 ∧ top2c≤35 `b2b15a0b` | 26 | 50.0% | +2.3410 B | +45.02% | 10 | 9 张，含 2 张毕业票 |
| C4 回撤前（原口径，历史记录）`9d576206` | 21 | 61.9% | +2.6267 B | +62.54% | 10 | 14 张，含 2 张毕业票 |

- Y 与回撤前的 M2 逐位相同（判据不引用 top 键，符合预期）。静态网格预判 L1 留 21 张 +2.70 B，引擎实得 20 张 +2.4534 B——收紧线值误杀毕业票（SI `0xb614af05…7777` +162.8%、1 `0x837fc83c…7777` +66.8%、BI `0x72656926…7777`），四条收紧臂净额全部低于线值不动。
- **结论：线值 15 / 40 不动**。回撤后口径下它只拦极端集中且全亏的 5 张（제로 `0x…` −22.8%、MEMES −31.1%、FROGE −42.4%、永生 −37.4%〔w1003〕、Laura −39.4%〔w1019〕），不伤任何毕业票，净额六臂最高；BI 晚 1 秒买入 +23.3% → +77.9%。注册表与主包零改动。
- 回撤前后差：C4′ 比 C4 多买 9 张（胜 2，Σ −0.1914）：太空熊 `0x1780d53a…7777` **+159.4% 毕业**、BI +23.3% 毕业（两张毕业票原口径被误杀——dev 自买 14.3% / 17.6% 翻倍后越过 15 线）、太空熊 −59.4%、牛 −41.2%、超智 −53.2%、BSI −35.0%、傻猫 −26.8%、PIKACAT −30.3%、FUNNY −32.5%。这 9 张纯口径 top1s 只有 7.3~17.6，与赢家高度重叠——**纯持仓集中度分不开它们**；原口径能拦，是因为判据实际在充当「dev 创建时自买 ≥ 7.5% 且仍在场」的代理（见 D）。

*C. 回撤后三窗全量基线*（主包 v101 + 判据原线值，代码 `a4fb4fb4`；完整性三条全 0；回合口径逐票对账全部通过）

| 窗 | 回撤前（票 / 胜 / 净额 / 收益率）| **回撤后** | 做市类型回合 回撤前 → 回撤后 |
|---|---|---|---|
| w1003 | `789acce8` 156 / 90 / +11.2136 B / 31.68% | **`4ac98b94` 162 / 92 / +11.3108 B / 30.90%** | 11 票 +2.5378 → 17 票 +2.6349 |
| w1019 | `dac4085c` 102 / 55 / +4.4162 B / 17.95% | **`56fb0230` 104 / 55 / +4.3019 B / 17.21%** | 8 票 +0.1112 → 10 票 −0.0031 |
| w1102 | `3ee8a7ea` 95 / 53 / +3.4344 B / 14.68% | **`7194a09d` 96 / 53 / +3.3694 B / 14.28%** | 2 票 −0.0568 → 3 票 −0.1218 |
| 合计 | 353 / 198 / +19.0642 B | **362 / 200 / +18.9821 B** | 21 票 +2.5922 B（+61.7%）→ 30 票 +2.5100 B（+41.8%） |

持续上涨回合 87 / 60 / 60 票、净额逐位相同（判据不引用 top 键）；其余类型不变。回撤前三行保留在库（引用同一包条目，重启即按回撤后代码跑）；**现行三窗基线 = `4ac98b94` / `56fb0230` / `7194a09d`**。

*D. 第 4 项：「修正前明显有用」的信息去了哪里*（现行 208 票 / 历史 260 票，首回合口径，正确口径）

1. **纯池内口径的四个 top 键没有稳定判别力**：只定线嵌套留一窗 p（现行 / 历史）——`top1HolderSupplyPct` 0.61 / 0.089、`top2HolderSupplyPct` 0.36 / 0.10、`top1HolderCircPct` 0.43 / 0.20、`top2HolderCircPct` 0.025 / 0.28；被拦组里都有赢家。
2. **旧口径的「有用」来自修正项**：旧 `top2HolderSupplyPct > 16` 的 40 张拆开——16 张 dev 当前持仓 > 8%（Σ +0.0224）、24 张 dev 已卖出或持仓小、回测仍按创建时自买量计入（Σ −0.2399）。按「R = dev 创建时自买÷总量」×「d = 买点时 dev 当前持仓÷总量」（现行 208 票）：R∈(8,12] ∧ d>8 → 10 张 4 胜 **0 大赢**；R≥12 ∧ d>8 → 9 张 3 胜 **0 大赢**；R≥8 ∧ d=0（dev 已清仓）→ 37 张 21 胜 5 大赢 Σ **+1.5196 B**。R 单独不预测（≥8% 的 61 张 Σ +1.38 B 含 5 大赢），d 单独弱（`devHoldPos > 25`：28 张零大赢 Σ +0.05；历史 35 张 Σ −0.14）。
3. **正确口径下的对应物**：旧判据 `top1s ≤ 15` 在 dev 未卖出时 = 2×自买 ≤ 15，即**自买 ≤ 7.5%**——把它写成有语义的规则「**dev 创建时自买 ≥ 7.5% ∧ 到买点仍未清仓**」（单调指标 `devUnwound`，线值来自旧判据的语义等价、非在持续上涨样本上挑）：

| 样本 | 被拦 | 胜 | Σ 首回合 | 大亏 / 大赢 | 逐窗 Σ | 嵌套 oof | p(Σ) / p(大赢数) |
|---|---:|---:|---:|---|---|---:|---|
| 现行 208 票 | 25 | 8 | **−0.1278 B** | 8 / **0** | +0.09 / −0.20 / −0.01 | −0.1278 B | 0.007 / 0.036 |
| 历史 260 票 | 31 | 10 | **−0.2751 B** | 12 / **0** | +0.05 / −0.25 / −0.08 | −0.2751 B | 0.003 / 0.023 |

量级与旧口径规则（40 / 45 张，Σ −0.22 / −0.31 B）相当，语义清楚：dev 创建时大买、且到买点还没走。做市票同款（Y 的 35 张，静态）：「R ≥ 7.5 ∧ 仍持有过半」拦 10 张 9 亏（Σ −0.5467 B，只误杀 BI 一张毕业票），留 25 张 14 胜 +2.6359 B / 票均 +52.7% / 毕业 11——即 B 节里回撤放行的那 7 张亏损票可以被这条规则拦回，且不碰 제로（自买 15.2% 但已清仓，+359.6%）与太空熊（毕业）。**w1019 / w1102 留样少、151 集合偏富**，采用前须引擎 A/B。

*落地形态（待用户裁定，未动）*：需两个新 FA 键——`devSelfBuySupplyPct`（创建交易内 dev 自买 token ÷ totalSupply）与 `devHoldSupplyPct`（dev 钱包集合当前正净持仓 ÷ totalSupply）。dev 钱包集合 = creator ∪ 创建交易内买入 tick 的钱包（`tick.tx_hash === 创建 txHash`），零额外 RPC、实时 / 回测同源；回测窗口通道 meta 需补 `createTxHash`（`wss_events` payload 已有 `txHash`）。落点两处可选：(a) 做市判据追加子句（求值器只支持 AND / OR：`devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL`）；(b) 持续上涨 / 弱庄显式激活臂 `dev_unwound`。用户第 3 项（跟踪同伙钱包的普通转账归集 / 分发）按指示不做。

*工件*（留库未删，删除由用户裁定）：校准实验行 `47ab6b48` / `1dac7504` / `2c80e1df` / `941db277` / `fc00ecec` / `b2b15a0b`，三窗基线 `4ac98b94` / `56fb0230` / `7194a09d`；对拍包 `mm-ab151-t302-{l1-8-32,l2-8-35,l3-c32,l4-9-35}`；182 工作树 `/home/ubuntu/richer-js-t302`（tick 缓存目录已拷入三窗缓存）与 `/home/ubuntu/scratch-t302/`（`gate.sh` / `registry-patch.cjs` / `exp.cjs` / `pack.cjs` / `run.sh`）；本地 `scripts/tmp-steady-hold/`。坑：① 隔离工作树对拍臂的注册表补丁跑完必须恢复（`run.sh` 每臂收尾 `git checkout -- <文件>` + `show` 双确认）；② 窗口通道回测的 tick 缓存按工作树隔离（`data/tick-cache/backtest/<scopeKey>`），新工作树须拷入否则全量重拉；③ 单调指标里大量 0 值时分位线全为 0，「> 0」即命中，`one` 模式照常可用。
### T302 续四 追问「之前的 top1/top2 角度都没有效果了吗」（2026-12-05，用户认可「dev 自买且未清仓」方向后的追问；只读分析、零改动）

正确口径（纯池内买家净持仓）下，top1/top2 的效果**按类型分**：

- **做市类型：有效，线值 15 / 40 不动即最优**（续三 B 节）。机制=票龄只有 6~23 秒、dev 刚买完还没动，「最大持仓者」通常就是 dev 或开盘捆绑簇。无集中度 35 张里最大持仓者是 dev 的 12 张：胜率 25% / 票均 +4.1% / 9 张大亏；不是 dev 的 23 张：52% / +43.3% / 7 张大赢。原线值拦的 5 张全亏里 3 张（MEMES / 永生 / Laura）最大持仓者就是 dev（持仓 15~27%）、2 张（제로 `0x…` / FROGE `0x…`）是其它大户。
- **持续上涨类型：方向性在、净过滤效果没有**。① 方向性两样本同向：最高五分位胜率明显低——`top2HolderSupplyPct` 41% / 票均 +7.4%（整体 51% / +19.6%）、`top1HolderSupplyPct` 39% / +7.3%、`top2HolderCircPct` 44% / +2.3%（历史 42% / +8.4%、40% / +4.5%、42% / +1.5%）；但最高 20% 的 41 张里仍有 1 张大赢家、Σ 为正（+0.6 B）——拦掉少赚。② **原因=最大持仓者是谁**：最大持仓者不是 dev 的 157 张（75%）按 top1 高低切无差别（高 78 张 49% / +22.9% vs 低 79 张 53% / +18.3%）；最大持仓者是 dev 的 51 张（25%）里，top1 > 9.9% 的 25 张 40% / +2.3% / **0 大赢**，≤ 9.9% 的 26 张 62% / +30.5% / 5 大赢（历史同款：34% / −2.3% / 0 大赢 vs 64% / +21.5% / 5 大赢）。③ 排除「dev 自买 ≥ 7.5% ∧ 未清仓」的 25 张后剩 183 张：`top1HolderSupplyPct` / `top2HolderSupplyPct` 最高 20% 胜率 50~53%、票均 +23~25%，与整体无异——**没有剩余信息**；唯一还有点方向的是 `top2HolderCircPct`（÷流通）最高 20%：36 张 42% / +0.2% / 0 大赢 / Σ +0.013 B（历史 46 张 41% / +1.1% / 1 大赢 / +0.10 B）——零大赢但净额 ≈ 0，嵌套 p 现行 0.025 / 历史 0.28，不稳。

⇒ top1/top2 是「匿名」集中度，不区分最大持仓者是 dev 还是普通大户；持续上涨里散户大户持有多不预测亏损，dev 持有多才预测。该类型上 top1/top2 的判别力几乎全部是「最大持仓者恰是 dev」的投影，把身份挑明（dev 新键）后它自己不再携带信息。做市与持续上涨的差别在票龄：dev 还没来得及卖的时候匿名集中度够用，拉了一分钟之后必须点名。工具 `scripts/tmp-steady-hold/`（`s4e` 拆解脚本在 `/tmp/steadyhold/`，数据同续三）。

## T303 续 回撤后基线复核（2026-12-05；主文的基线表述以本段为准——结论逐位不变）

*缘起*：主文提交（`adebb5b0`）之后，并行会话落地 T302 回撤（`a4fb4fb4`：T259d creator 预留并入整链退场，回测 top1/top2 四键恢复纯池内口径）并重跑三窗，现行三窗基线变为 w1003 `4ac98b94` / w1019 `56fb0230` / w1102 `7194a09d`（`mm-v101-t302r-3w-*`，主包 v101 + PT136）。主文样本是**回撤前**三窗（`789acce8` / `dac4085c` / `3ee8a7ea`，PT134，353 票；用户提问的信号页即其中的 w1102）。本案在回撤后三窗上**整体重跑**了成交票抽取、全部买信号抽取与全部统计。

*结果：结论逐位不变*。回撤后 362 票 = 主文 353 票 **+ 9 张做市类型**、消失 0 张；共同 353 张的类型 / 首买时刻 / 首回合与整票盈亏 / 形状特征（前高、低点、反弹、`riseLegStartVsFirstPct`、`blockRiseLegSec`）**零变化**，案源票完全相同——形状特征不依赖被回撤的口径，新增 9 张（买点票龄 6~23s）无一破发、无一腿起点 <0。9 张 = 太空熊 `0x7f40d8c2e56f9c441934e71da4d5c7772b137777` +159.35% / BI `0x72656926d1c785a169e62a7a261e2fe028d57777` +77.94%（两张毕业级）+ 太空熊 `0xcced56e1df1712407cc37f9816b0de29ca037777` −59.42 / 超智 `0x7f686b10c405af9cb0ad8ddefa56c768b99a7777` −53.17 / 牛 `0x8f532088f0cf2225889b2d95efeca946930e7777` −41.16 / BSI `0x6f398d59c60ecef05ac3c81df4b5fcf81ee97777` −34.96 / FUNNY `0x4a475cf44f382acfaa0c5237f9dbda2014a07777` −32.52 / PIKACAT `0x061cf9d8477680d32aa57542b114197e0bdc7777` −30.33 / 傻猫 `0xc60554e41610a55c97dd9e88bf973e7ef43f7777` −26.81（七张亏损，9 张合计 −0.0822 B）。
- **逐位不变的项**：形状漏斗六档（50 / 35 / 11 / 3 / 1 张及各自胜负与 ROI）、快慢分层（5 张 −3.91% / 12 张 +2.52% / 19 张 +21.52%，P=0.074）、腿起点 <0 的 82 张与 steady 59 张（4.07% / 逐窗 5.84 / −0.15 / 5.00 / 零大赢家 / +0.4806 B）、留一窗三折、steady 置换 P=0.007 与假世界 0.020、P19 触发层 519 条及拒因分布、「严格同形 = 全部买信号里 1 条」。
- **随分母更新的数字（回撤后）**：全体 362 票 199 胜 147 负 16 平，首回合 ROI **23.86%** / +17.2778 B（逐窗 33.83 / 18.94 / 12.39%；整票 +18.9821 B / 胜 200）；「破发后反弹到位」35 张 vs 其余 差 −14.15pt（P=0.126；主文 −14.99 / 0.107）；腿起点 ≥+10% 组 65 票 32.13%（主文 61 票 33.74%）、无上涨腿组 40 票 41.04%（主文 35 票 48.94%）；全类型留一窗 w1003 留组 32.27% vs 全组 28.37%（主文 33.15 / 28.98）；全部买信号 12,442 条（成交 426；主文 12,450 / 417），「腿起点 <0 ∧ 块级腿 <10s」603 条成交 6 条（主文 607）。
- 口径提示：本案后续引用一律以回撤后基线为准；两套三窗实验行目前都在库，回撤前三行是重复计数口径的历史记录（见 T302 续三）。余留 A / B / C 不变，仍待用户裁定。

## T304「dev 自买未清仓」两处落地：FA 两键 devSelfBuySupplyPct / devHoldSupplyPct + 持续上涨 / 弱庄显式激活臂 dev_unwound（因子门 FP66 → FP67，注册表 PT136 → PT137）+ 做市判据子句（主包 P20 同文）——2026-12-05 用户裁定「两处都落」（代码 `29fdb8aa`；引擎验收见本条末 / 续）

*缘起*：T302 回撤 T259d「creator 预留并入」后，top1/top2 四键=纯池内买家净持仓口径；旧口径判据的判别力来自修正项把 dev 创建时自买叠进持仓。续三 D 节找到的正确口径对应物=「dev 创建时自买 ≥7.5% ∧ 到买点仍未清仓」（现行三窗持续上涨 25 张 8 胜 0 大赢 Σ −0.1278 B / 历史 31 张 10 胜 0 大赢 Σ −0.2751 B，嵌套留一窗 p 0.007 / 0.003；线值 7.5=旧判据 `top1HolderSupplyPct <= 15` 的语义等价线——dev 未卖出时旧口径=2×自买）。用户：「「dev 自买且未清仓」 我觉得没问题，但是之前的 top1/top2 角度都没有效果了吗」（→ 续四）→「两处都落」= ① 做市类型判据追加子句 ② 持续上涨 / 弱庄显式激活臂。

### A. 落地内容

| 件 | 内容 |
|---|---|
| FA 两键 | `devSelfBuySupplyPct` = 创建交易内（`tick.tx_hash === 创建 txHash`）买入 token 量 ÷ totalSupply×100（单调累计，不随卖出回退）；`devHoldSupplyPct` = dev 钱包集合（creator ∪ 创建交易内买入 tick 的**真实 sender**——经发币服务合约创建的票 creator 字段是合约、真实 dev=该笔买入的 tx.from）当前正净持仓合计 ÷ totalSupply×100（随 dev 卖出下降、清仓=0）。一个交易只有一个签名者：创建交易内的全部买入都算「发起方自买」（比续三的回执口径 R=creator 收到的量略宽——同交易里多钱包买入的票会被算进去） |
| 原料与数据源 | `registerToken` 新增 `createTxHash`（write-once）+ creator 种子；三 collector meta 透传 `info.txHash`；回测窗口 / Case 通道经 `token-create-meta` 取 `payload.txHash`（八键），源实验通道取 `raw_api_data.txHash`，prune 复流 / `_registerToken` / live 恢复路径 `_restoreLiveTokens` 三处同口径透传。182 小读核对：`wss_events` token_create payload 带 `txHash`；151 集合 `token_meta.payload` 151/151 带；**源实验通道存量 `experiment_tokens.raw_api_data` 只有 `{source, creator, totalSupply}`、无 txHash → 自买键恒 0 = 不命中（fail-open）** |
| 写点 / 读点 | 写点=`_applyWalletAggregation`（直推 / defer 两路径唯一汇合点=两阶段喂食下**恰计一次**；钱包段自带 tx_hash）；读点=top20 单趟循环里累加 dev 集合的正净持仓（序无关）。不变式：**两键不改任何既有键**（同一 tick 序列带 / 不带 createTxHash，全因子表除两新键外逐位相同——T259d「并入改写 top1/top2」的反向锁） |
| 降级面 | 缺创建交易信息 / totalSupply=0 → null 或 0，规则不命中；prune 复流重注册、进程重启后创建交易不重放 → 自买键从 0 起；**不跟踪普通转账**（同伙钱包间归集 / 分发不是买卖事件，与 top1/top2 四键同界——用户第 3 项裁定先不做） |
| 显式激活臂 | `dev_unwound`（FP67）：`devSelfBuySupplyPct >= 7.5 AND devHoldSupplyPct > 0`；`ACTIVATION_ONLY_ARM_CODES` + 注册表 steady / 弱庄 policy `factorCheckArmActivate` **末位**（各 14 → 15 臂，替换式）；null / 非数字不命中（fail-open）；门行「参与结构·dev 自买未清仓」展示「创建时自买 x% 当前持仓 y%」；恒算展示、未激活类型不拦 |
| 做市子句 | PT137：判据末尾 `AND (devSelfBuySupplyPct IS NULL OR devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)`——**恒等于「本臂不命中」**（单测 70 组输入域暴力对锁，含 null / undefined / 恰线 / 负值）；做市走触发层（两层同文、不设门——T299 续七纪律），命中=不归做市、落后续类型；deploy 脚本 P20 同文。续三提案的子句没有 `devSelfBuySupplyPct IS NULL` 臂（自买缺证据而持仓>0 时会误拦），落地时补齐 |
| 单测 | 新增 `scripts/_test_dev_unwound_arm.cjs`（48 条：FA 两键真值表 / ★两阶段 ≡ 直推 / ★不改既有键 / 随机排列 300 组 / 臂真值表 / 仅 steady·弱庄激活〔突变撤激活=放行、差集可撤、其余类型逐个放行〕/ ★做市子句 ≡ NOT 臂 / 两层同文 / 数据源跨文件对锁）；13 组突变检验（写点去掉创建交易判定、读点去累加、注册去种子、线值 7.5→7、去未清仓子句、null 改 fail-closed、改读快照、撤激活、子句去 IS NULL 臂、主包去子句、回测 / collector 不透传、价格段也写一次）**全部被抓住**。既有单测版本钉 / 清单 / 门行数同步；全量 333 文件相对基线**零新增失败**，4 个基线即失败的过期钉（launch_bundle_dom / dust_padded_crowd / tiny_buy_crowd / fp_arm_add_mix）恢复通过 |

### B. 口径更正（T302 续四）

续四「最大持仓者是 dev 的 51 张里，`top1` > 9.9% 的 25 张 40% / +2.3% / 0 大赢 vs ≤ 9.9% 的 26 张 62% / +30.5% / 5 大赢」——这里的 `top1` 取的是**信号行 fire 因子表快照值**，而那批信号行出自回撤前的三窗实验（`789acce8` / `dac4085c` / `3ee8a7ea`），即**带修正的原口径**（dev 未卖出时=2×自买；51 张里 38 张如此）：中位 9.86%。纯口径（回执 R + 钱包净持仓现算）同 51 张中位 5.70%，按中位切：高 25 张 11 胜（44%）/ 票均 +6.5% / Σ +0.326 B / 1 大赢，低 26 张 15 胜（58%）/ +26.4% / Σ +1.372 B / 4 大赢；纯口径 > 9.9% 只剩 10 张（4 胜 / +2.5% / Σ +0.050 B / 0 大赢）。**方向不变（最大持仓者是 dev 且持有多→大赢少），对比度比续四写的弱**。规则本身不受影响（R 取自创建交易回执、d 取自 dev 当前持仓，都是纯口径）：同 51 张里「自买 ≥7.5 ∧ 未清仓」命中 21 张 8 胜 / −0.5% / Σ −0.0195 B / 0 大赢，未命中 30 张 18 胜 / +28.6% / Σ +1.7172 B / 5 大赢（历史 65 张：命中 26 张 9 胜 / −3.2% / 0 大赢，未命中 39 张 23 胜 / +18.5% / 5 大赢）。续四正文数字不回改，以本条为准。

### C. 引擎验收（待补：151 集合做市子句 A/B、主包部署、三窗全量）

- 对拍基线：151 集合 C4′ `1dac7504`（回撤后现行线值，代码 `a4fb4fb4`——与本次提交之间只有台账提交，引擎行为同代码）；三窗 `4ac98b94` / `56fb0230` / `7194a09d`（362 票 +18.9821 B / 胜 200）。
- 口径提示（T299 续七）：做市子句的静态估计出自「自买 ≥7.5 ∧ 仍持有**过半**」，落地口径是「未清仓（持仓 >0）」——真实效果以引擎为准；新门「零拦截 / 多拦截」须逐票归因到信号行门行三元组。

## T303 续二 用户裁定：先不落，继续观察（2026-12-05）

用户看完 15 张信号页（回撤后三窗 steady ∧ 腿起点在首价之下 59 张里按首买时刻等距取样：9 胜 6 负；清单 `data/type-study/out/open-tabs/t303-under0-15-{rows.json,urls.txt}`，工具 `scripts/tmp-t303-open15.cjs`）后裁定：「这个策略有合理之处，就是如果跌破首价，可能是币热度不够，但是也有可能是庄的操盘手段，我感觉还是有一些好票的，而且从最底部起来，我认为不是什么『坏事』。还是先不落，再想想继续观察吧」。

- **处置**：余留取 A——**不落臂**（B「上涨腿起点在首价之下」显式激活臂、C 块级腿龄臂均不做），策略零改动；本案由「待裁定」转「继续观察」。
- **裁定理由留档**：「跌破首价」有两种成因——热度不够 / 庄的操盘手段——不可一刀切当负面信号；从底部起来的票里有好票，「从最底部起来」本身不是坏事。
- **观察安排**：v102 前向虚拟实验每张买信号快照已带 `riseLegStartVsFirstPct` / `blockRiseLegSec` / `burstWaveSec`，`tmp-vshape-extract.cjs` 可直接对虚拟实验出同一张表；与 T301 余留 A 的前向观察合并，攒到足量 steady 成交票（≥60~80 张）再出表，不自行起臂。

### T304 续 引擎验收：主包 v102 部署 + 151 集合做市子句 + 三窗全量（2026-12-05；代码 `29fdb8aa` / 台账 `898d4478`，182 隔离工作树 `/home/ubuntu/richer-js-t302` @ `898d4478`）

*部署*：闸门（HEAD 硬断言 + 树内 `PT137` / `FP67` / 线值 7.5 / 做市判据尾子句 / steady·弱庄激活臂 15/15 / `P20≡判据` + `_test_dev_unwound_arm`·`_test_gate_layer` 通过）→ 备份 v101 定义（182 `richer-js-t302/logs/strategy-trading-standard-v1-before-t304.json`）→ 内容断言「待部署定义 vs 库内 v101 **恰好只差 P20 一条腿的 condition**（追加做市子句）」→ dry-run 校验通过 → `--commit`：**`trading-standard-v1` v101 → v102**（12:22:29Z；部署后读回与待部署定义逐位相同）。未知因子扫描 4 处命中全在 11-05 的两条旧实盘实验行（sell 腿引用已删除的 `sinceEntryNetBuyRatio`，T113 泵失衡臂删除的存量遗留，与本案无关）。引用主包且未完成的实验行只有 v102 虚拟实验 `6a3806b7`（重启后生效）。

*A. 151 集合（做市子句；只激活做市 + normal 的同配置克隆，对拍基线 C4′ `1dac7504`）*

| 臂 | 票 | 胜率 | 净额 | 收益率 |
|---|---:|---:|---:|---:|
| C4′ 基线（主包 v101，PT134 文本 @ 回撤后口径）`1dac7504` | 30 | 50.0% | +2.5445 B | +42.41% |
| **做市子句（主包 v102 + PT137）`79ea5cc7`** | **17** | **70.6%** | **+2.6933 B** | **+79.22%** |

掉 13 张、多 0 张、其余 17 张盈亏逐位相同（完整性三条全 0）。掉的 13 张逐票归因（182 `scratch-t302/t304-devkeys.cjs`：工作树现行 FA 重放 `wss_price_ticks` 到基线 fire 时刻）——**13 张全部「创建交易内自买 ≥9.19% ∧ dev 仍持仓 >0」**，与判据逐票一致：

| 票 | 自买 % | fire 时 dev 持仓 % | 基线盈亏 |
|---|---:|---:|---:|
| kawaii `0xbda5b9a2…` / BPF `0x77e6b621…`（创建交易内 4 笔买入） | 9.49 / 11.49 | 9.49 / 11.49（一股没卖） | −0.0460 / −0.1015 |
| FUNNY `0x4a475cf4…` / 傻猫 `0xc60554e4…` | 17.13 / 9.77 | 13.36 / 7.26 | −0.0650 / −0.0536 |
| PIKACAT `0x061cf9d8…` / BSI `0x6f398d59…` | 13.00 / 13.03 | 7.41 / 8.44 | −0.0607 / −0.0699 |
| 牛 `0x8f532088…` / 超智 `0x7f686b10…` | 16.17 / 10.65 | 8.08 / 5.14 | −0.0823 / −0.1063 |
| 太空熊 `0xcced56e1…` / SI `0xb614af05…` | 13.84 / 9.19 | 4.64 / 3.45 | −0.1188 / −0.0526 |
| **BI `0x72656926…`**（毕业） | 17.58 | 12.48 | **+0.1559** |
| **「1」`0x837fc83c…`**（毕业） | 9.33 | 3.73 | **+0.1336** |
| **太空熊 `0x7f40d8c2…`**（毕业） | 14.26 | 6.02 | **+0.3187** |

10 张亏损 Σ −0.7567 B、3 张毕业级赢家 Σ +0.6082 B → 净 +0.1488 B。**代价=三张毕业票**：落地口径是「未清仓 = 持仓 > 0」（用户原话「dev 自买且未清仓」），这三张的 dev 在买点已卖出六成 / 六成 / 三成但没清完；续三 D.3 的静态估计用的是「仍持有过半」，所以当时写「只误杀 BI 一张」。两种口径在这 13 张上的分野：按「持有 ≥ 自买的一半」会放过太空熊（0.42）/「1」（0.40）/ 太空熊 `0xcced`（0.34）/ SI（0.38）/ 超智（0.48），其余照拦——净额差只有 +0.03 B 量级且是事后切线，**不自行改口径，留用户裁定**。

*B. 三窗全量（主包 v102 + FP67 steady / 弱庄臂 + 做市子句；同配置克隆，对拍基线 `4ac98b94` / `56fb0230` / `7194a09d`）*

| 窗 | 基线（票 / 胜 / 净额 / 收益率）| **新臂** | 掉的票（做市子句 / steady·弱庄臂） |
|---|---|---|---|
| w1003 | `4ac98b94` 162 / 92 / +11.3108 B / 30.90% | **`40bfbb01` 150 / 87 / +11.1358 B / 32.95%** | 12（7 / 5） |
| w1019 | `56fb0230` 104 / 55 / +4.3019 B / 17.21% | **`63a487fe` 89 / 51 / +4.5703 B / 21.76%** | 15（4 / 11） |
| w1102 | `7194a09d` 96 / 53 / +3.3694 B / 14.28% | **`c6a563f7` 85 / 49 / +3.5334 B / 16.83%** | 11（2 / 9） |
| 合计 | 362 / 200 / +18.9821 B / 22.28%（回合口径）| **324 / 187 / +19.2395 B / 25.38%** | 38（13 / 25） |

四条验收实验完整性三条全 0；每窗「多 0 张、盈亏变化 0 张、其余逐位相同」——改动面精确等于命中面，零副作用。回合口径分类型（引擎同一函数 `scripts/tmp-round-pnl.cjs`）：

| 类型 | 基线（回合 / 胜率 / 净额 / ROI） | 新臂 | Δ |
|---|---|---|---|
| market_maker_rhythm_pit | 30 / 50% / +2.5100 B / 41.83% | 17 / 71% / +2.6588 B / 78.20% | −13 回合 / +0.1488 B |
| steady_trend_climb | 207 / 51% / +8.1046 B / 19.58% | 184 / 53% / +8.2928 B / 22.53% | −23 回合 / +0.1882 B |
| suspected_weak_zhuang | 56 / 66% / +1.6866 B / 15.06% | 55 / 67% / +1.7233 B / 15.67% | −1 回合 / +0.0367 B |
| downtrend_recovery_reentry / stall_recovery_reentry / unknown | 33 / 31 / 6 回合，+0.9229 / +0.7813 / +0.1394 B | 27 / 28 / 5 回合，+0.8506 / +0.8050 / +0.0717 B | −10 回合 / −0.1163 B（被拦首买票上不再发生的回补回合） |
| 合计 | 426 / 54% / +18.9821 B | 379 / 57% / +19.2394 B | −47 回合 / +0.2573 B |

- **做市子句**：掉的 13 张与 151 集合是同一批票（同上表），三窗做市回合 +2.5100 → +2.6588 B；逐窗 −0.0445 / +0.0267 / +0.1666 B（w1003 为负=两张毕业票在 w1003）。
- **steady / 弱庄臂**：逐票归因 25 张（steady 24 + 弱庄 1 `币安金狗 0x72875527…`），新臂信号行 `execution_reason=factor_gate_dev_unwound`、`factorCheck {reason:'dev_unwound', arms:['dev_unwound'], version:'FP67'}`、门层 `summary {total:70, blocked:1, activated:15}`；重放核验 25 张全部命中（自买 7.88%~18.58%）：**dev 一股没卖 16 张 / 卖过一部分 7 张 / 基本清仓只剩浮点残余 2 张**。被拦票在基线的整票盈亏：10 胜 Σ +0.3363 B（蝴蝶首富共建 +0.0864 / 改变人生 +0.0780 / 慈善CZ +0.0677 / 八嘎狗 +0.0400 / MUSK +0.0384 …）、15 负 Σ −0.4449 B → **Σ −0.1086 B**（静态估计 25 张 Σ −0.1278 B，同量级；静态只看了 steady，引擎多拦到 1 张弱庄）。逐窗（整票口径）−0.1304 / +0.2417 / −0.0027 B——**收益集中在 w1019，w1003 为负、w1102 打平**；另带回补回合少 10 回合 −0.1163 B。
- 样例留痕（w1019 八嘎狗 `0xb48eccbd…7777`）：fire 因子表 `devSelfBuySupplyPct=15.103 / devHoldSupplyPct=15.103 / top1HolderSupplyPct=15.103`——纯口径下最大持仓者就是 dev 且一股没卖。

*C. 结论与余留（待用户裁定）*

1. 两处合计：362 → 324 票、胜 200 → 187、**+18.9821 → +19.2395 B（+0.2574 B）**，三窗收益率全部上行（+2.05 / +4.55 / +2.55pt），回合口径 ROI 22.28% → 25.38%。**现行三窗基线自本案起 = `40bfbb01` / `63a487fe` / `c6a563f7`（主包 v102 + PT137）**；151 集合现行 = `79ea5cc7`（17 票 +2.6933 B）。
2. 口径提示一：做市子句挡掉 3 张毕业级赢家（太空熊 +159% / BI +78% /「1」+67%），它们的 dev 在买点已卖出三到六成。「未清仓 = 持仓 > 0」是用户原话的直译；是否改成「仍持有 ≥ 自买的一半」之类——留用户看信号页后裁定，本案不自行加线下限。
3. 口径提示二（数值边界）：`devHoldSupplyPct > 0` 会把「dev 已清仓、只剩浮点残余」也算未清仓——25 张里 2 张（策略导师 `0xb8a623d5…` 残余 3.7e-16% / Cashless `0xfd571fd6…` 1.5e-15%，基线各 −0.0486 / −0.0252 B）。修正方向=键级数值尘埃线下取整为 0（如 dev 净持仓 < 总量的 1e-9 记 0，两处消费者零改条件串）；按此修正这两张会恢复买入（新臂三窗净额约 −0.074 B）。要不要加，待用户确认。
4. ★**更正 T302 续三 B**：「收紧线值误杀毕业票（SI `0xb614af05…7777` +162.8% …）」里的 SI 地址写错——`0xb614af05…7777` 是同名亏损票（C4′ / Y / L1 / 回撤前 C4 里都是 −26.3%，L1 没拦它）；被 L1 误杀的毕业票 SI 是 **`0x20be207c…7777`（+0.3257 B = +162.8%）**，另两张「1」`0x837fc83c…` / BI `0x72656926…` 地址无误（L1 相对 C4′ 掉 10 张 Σ +0.1082 B）。
5. 已知降级面：源实验通道（`backtest.sourceExperimentId`）存量 `experiment_tokens.raw_api_data` 无 `txHash` → 两规则在该通道恒不命中；进程重启 / prune 复流后创建交易不重放 → 自买键从 0 起。均为放行方向。

*工件*（留库未删，删除由用户裁定）：验收实验行 `79ea5cc7` / `40bfbb01` / `63a487fe` / `c6a563f7`；182 `/home/ubuntu/scratch-t302/`：`gate304.sh`（闸门）、`deploy-check304.cjs`（部署内容断言）、`verify-deploy304.cjs`、`run304.sh`（串行跑批：闸门 → 起引擎 → 等完成 → 完整性三条）、`t304-compare.cjs`（两实验票级差集 + 新臂拒因）、`t304-devkeys.cjs`（dev 两键逐票重放归因）、`t304-token-trades.cjs`、`t304-cmp-*.json` / `t304-devkeys-*.json`、`t304-types-{base,new}.txt`；日志 `richer-js-t302/logs/t304-*.log`。坑：① `strategy_signals` 没有 `execution_status` 列（在 `metadata.execution_status` / `metadata.execution_reason`）、`trades` 的方向列是 `trade_direction`；② `experiments.id` 是 uuid，前缀查找用 `.gte/.lte` 区间（`.like` / `id::text` 都不行）；③ scratch 目录脚本 `require('dotenv')` 要写 `path.join(WT, 'node_modules/dotenv')`。

## T305「聪明钱买过的持续上涨」独立点位类型 smart_money_trend_climb：持续趋势判据全文 ∧ 聪明钱买过，排疑似弱庄币之后 / 持续上涨之前，policy ≡ 持续趋势——纯观测拆分、买侧零行为变化（注册表 PT137 → PT138；2026-12-05 用户裁定「如果说有聪明钱的币还是效果明显高一截，那可以把聪明钱买过后形成上涨趋势，单独拎出来作为一个 point Type（持续上涨臂的判断条件，增加聪明钱买过作为条件就好），单独进行观测，其它再逐步找优化空间」；代码 `d1d206c3`〔台账=本节所在提交〕）

*缘起*：T301（2026-12-05）诊断「持续上涨臂太容易被恶意做市团队欺骗、被假上涨欺骗，能不能用 famous/聪明钱的入场缓解」——两张案源 幸运羊 `0xddac1b96ad14827874763c3d8005a50caa847777`（v102 虚拟 −35.3%）/ Qmini `0xbd02010785c4dd5e0899a2c0478c82ed9c517777`（w1102 −9.3% → 回补 −19.4%）都是拉盘团伙票、famous / 聪明钱全 0；T301 结论=名单在场以右尾标记为主、回测带名单前视、硬要求少赚 32~42%。用户追问「名单钱包是指 famous 还是 famous + 聪明钱」→ 拆开（v101 基线）：只 famous 买过的 13 票 ROI 6.2% ≈ 都没有（9.8%），只聪明钱买过的 39 票 47.2%（三窗皆高）——**效果全在聪明钱一侧**。随后用户给出当天新出的三窗基线 `mm-v102-t304-3w-*`（主包 v102 + PT137：w1003 `40bfbb01` / w1019 `63a487fe` / w1102 `c6a563f7`，324 票 +19.2395 B / 胜 187）要求「再分析一把」，并给出落地方向（上引裁定）。

*新基线复核（只读；持续趋势首买 184 票，首回合口径；对账 324 票 +19.2394 B / 胜 187 与 T304 续台账逐位一致）*：

| 按买点帧 `smartLifetimeBuyN`（引擎自己的键） | 票 | 首回合净额 | ROI | 胜 | ≤−10% | ≤−15% | 「秒砸」 | ≥+50% | ≥+100% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 聪明钱买过 | 57 | +5.4821 B | 48.1% | 32 | 19.3% | 12.3% | 0 | 21.1% | 19.3% |
| 未买过 | 127 | +2.8107 B | 11.1% | 66 | 29.9% | 15.0% | 8 | 10.2% | 3.9% |

- 逐窗 ROI：w1003 72.0% vs 6.8%（18 / 65 票）｜w1019 22.8% vs 32.0%（21 / 28 票，**无差异**）｜w1102 53.7% vs 2.0%（18 / 34 票）。互斥四组：两边都买过 20 票 44.7% / 只 famous 12 票 8.1% / 只聪明钱 37 票 49.9% / 都没有 115 票 11.4%。
- 「秒砸」=首回合 ≤−15% ∧ 首个卖出持有 ≤60s（两张案源的失败形态）：聪明钱买过 **0/57** vs 8/127（Fisher p=0.06；v101 基线 0/61 vs 10/147 p=0.036）——方向支持用户直觉；大亏率只略轻（p=0.15 / 0.82）；差距主要在右尾（≥+100% p=0.001）。首回合分位：聪明钱买过 p10 −15.8% / 中位 +1.4% / p90 +148.9% vs 未买过 −17.6% / +0.6% / +50.8%。fire 前买家 60s 内出货比中位两组都是 8%（有聪明钱的票拉盘团伙照样出货）。
- 「聪明钱买过」在别的类型上不成立：未火低活 5 票 9.9% vs 32 票 34.0%（方向相反）、信念坑 21 票里 19 票有聪明钱 ROI 13.2%——该标记只对持续趋势形状有意义。
- 用户条件「有聪明钱的币还是效果明显高一截」在合计口径成立（48.1% vs 11.1%），w1019 例外如实留档。

*T301 勘误*：T301 的「逐笔核对口径」读的是 `data/kol-study/smartmoney-accum.json`（11-18 旧快照 158 址），而引擎自 2026-12-03（`4c2296ed`）起加载的是 `config/rosters/smartmoney-accum.json`（209 址，随 git）——T301 里「逐笔核对口径 68 票 +4.7049 B / 34.59% vs 140 票 +3.4674 B / 12.38%」「秒砸 1/68 vs 9/140 p=0.17」「≤−10% 26.5% vs 27.9%」与「smartmoney 158 址」均作废；用引擎实际名单重算后逐笔核对与快照口径逐票一致（v101：74 / 134；v102：69 / 115）。T301 主表（快照口径）与全部结论不受影响；「秒砸」按聪明钱单口径比 T301 报的更强（见上）。

*落地（代码 `d1d206c3`）*：
- 注册表 `point-type-router.js`：新条目 `smart_money_trend_climb`（label「聪明钱已买入-趋势成形-中低速持续拉盘-低位域入场-持续上涨币」，`active:true`），`condition = STEADY_TREND_CLIMB_CONDITION + ' AND smartLifetimeBuyN >= 1'`；排位=疑似弱庄币之后、持续趋势之前（弱庄优先认领不变——弱庄卖出侧按类型 id 消费）；`policy` ≡ steady（独立浅拷贝）。`POINT_TYPE_VERSION` PT137 → PT138。
- **持续趋势判据 / policy 提为模块级单一真相源** `STEADY_TREND_CLIMB_CONDITION` / `STEADY_TREND_CLIMB_POLICY`（纯搬移：与改动前条目逐字全等、其余 15 个条目逐条全等），steady 与新类型共用一份；弱庄条目不动（自带全文副本，单测锁「弱庄 = steady 全文 ∧ 三键」）。显式激活臂清单在注册表源码里仍恰出现 2 次（常量 + 弱庄条目）——各臂单测的源码计数锁不变。
- **定位=纯观测拆分，买侧零行为变化**：同一条 P19 腿触发、同一刻同一张因子表分类、门层激活解析全等——只是把「聪明钱买过」的 steady 票打上新类型标签；统计 / 信号页 ⓪类型卡 / 收益表按类型分开看。
- **实验级开关语义**：存量实验显式激活表未列本类型 → 注册表缺省激活；停用本类型 = 合并回 steady 原样；**停用 steady = P19 专属腿不组装、两类都没信号**——「只交易聪明钱那一半」不能靠停用持续趋势做（主包 P19 仍绑 `steady_trend_climb`、未加聪明钱子句；要做须改主包腿=行为变更，另走引擎 A/B）。
- 页面：收益表短名「聪明钱」+ 模板 `?v=6.15`；主包不变。
- 存量防线锁同步：七个臂单测里「激活面=恰 steady / 弱庄」改为持续上涨家族三类型（`fp_arm_add_mix` G2/G5/H2/H5 + F2c 循环、`dev_unwound_arm` E7/E11、`dust_padded_crowd_arm` / `tiny_buy_crowd_arm` / `late_reheat_arm` / `launch_bundle_dom` / `split_buy_arm` 的 C5a / C4）；版本钉 PT137 → PT138（九个文件）。

*单测*：新增 `scripts/_test_smart_money_trend_climb.cjs`（31 条：注册表形状 / 排位 / 判据≡常量+一子句 / policy≡steady 逐字且独立拷贝 / 激活清单全文锁 / 激活面=家族三类型 / 启动防线 / 分类真值表〔计数边界·null·缺席·NaN〕/ ★6000 张随机表子集性暴力对拍〔新类型命中 ⟺ 聪明钱买过 ∧ 停用新类型时落 steady〕/ ★弱庄优先认领不变 / 案源帧回归〔引擎落库真实快照转写：幸运羊 / Qmini → steady，HOPE `0xa7497be4cd473647c79c6595a4cb4ad458e07777` / MAI `0x732bd5190992ecb2365e080c2d3d37880cb17777` / 김현식 `0x16d668187d7aab2219fe55ddf862622bd1c47777` → 新类型；停用新类型五张全回落 steady〕/ 实验级激活 + P19 绑定 + 引擎专属腿过滤源码锁 / ★门层等价〔六条显式激活臂命中帧逐门相同 + 1500 张随机帧对拍 + 突变反证〕/ 主包不变 / 源码与短名锁）。突变检验七处各被抓住：排位挪到弱庄前 3 条、去掉子句 9 条、线值 1→2 9 条、新类型清单少一臂 8 条、active:false 8 条、BP 维度走样 4 条、版本不 bump 1 条。全量单测对 origin/main（`f9edbe97`）基线：333 个存量文件状态零变化、零新增失败（存量 23 个失败文件不变——其中 `_test_point_types_picker` A8/A9/A11 与 `_test_factor_gate_categories` D1/D9a 是回补两臂恢复激活 / 做市判据 OR 臂之后未同步的过期断言，非本案引入）。

*引擎验收（182 工作树 `richer-js-t305` = origin/main `f9edbe97` + 本提交〔tree 与本地提交一致〕；三窗基线各克隆一份重跑、继承基底 config；启动日志 `pointType 模块启用 | PT138`、激活表含 `smart_money_trend_climb`、主包 v102 / FP67 / AF3 / BPF3 与基线相同）*：

| 窗 | 基线（mm-v102-t304）| 新实验（t305-smart-steady-3w）| 用时 | 完整性三条（ERROR / 落库失败 / 因子门异常）| 成交 / 被拦买信号 / 卖信号（两边逐条相同）| 已成交买信号类型：steady → 新类型 + steady |
|---|---|---|---|---|---|---|
| w1003 | `40bfbb01-a738-46a4-8696-1b19a837f6c4` | `052ac1af-0a80-42d3-895c-0cb70fec5e8a` | 7 分 13 秒 | 0 / 0 / 0 | 370 / 5723 / 580 | 83 → 18 + 65 |
| w1019 | `63a487fe-a1dd-493d-8aa1-d042417822cf` | `7f2ad0cd-d097-44f8-8ad4-4961ca28b714` | 5 分 12 秒 | 0 / 0 / 0 | 220 / 3540 / 348 | 49 → 21 + 28 |
| w1102 | `c6a563f7-b746-49fd-99bb-2e92a3ae2336` | `2716261f-ccaf-465b-bb21-53dd5de60970` | 2 分 52 秒 | 0 / 0 / 0 | 218 / 2882 / 306 | 52 → 18 + 34 |

- **零行为变化**：三窗合计 324 票 / +19.2394 B / 胜 187 两边逐位相同；成交（票 / 方向 / 时刻 / 数量）与票级盈亏逐张相同（不同 0）；已成交买信号、被拦买信号（含拒因）、卖信号（含卖出腿 / 卖出点位类型）逐条相同。
- **标签拆分与引擎自己的聪明钱键一致**：改标 57 条已成交买信号（逐窗 18 / 21 / 18），每条在基线同一信号的 fire 快照里 `smartLifetimeBuyN >= 1`；仍标 `steady_trend_climb` 的 127 条（65 / 28 / 34）全部 < 1——与上面的静态切分 57 / 127 完全一致。
- 新实验按首买类型的票级盈亏（全回合口径）：`smart_money_trend_climb` 57 票 / 31 胜 / +5.5101 B（逐窗 +2.5746 / +0.9614 / +1.9741）；`steady_trend_climb` 127 票 / 65 胜 / +4.4669 B（+1.1950 / +2.1996 / +1.0723）；其余类型两实验相同。

*余留*：
1. **前向观测**：本类型只作观测载体——v102 虚拟实验（`6a3806b7`，仍在跑 PT136 代码）须在 182 主树 pull 到本提交后重启才带新标签（重启丢进程态：发射帽 / 冷却钟 / FP 挂起 / 去抖窗），**何时重启由用户定**；前两张：HOPE（聪明钱买过）−15.1%、幸运羊（未买过）−35.3%。
2. 两类分别调策（仓位 / 门 / 卖腿）待前向样本；w1019 无差异待看；名单随 GMGN 快照累积变化（进程重启加载）。
3. 「只交易聪明钱那一半」若要做=主包 P19 加子句 + 注册表同文（行为变更，引擎 A/B）。
4. 本地 3010 须更新到本提交并重启后才显示新类型卡与短名。

*工具*：`scripts/tmp-fsm-steady-{extract,ticks,analyze}.cjs`（未提交；analyze 新增 `parts` / `smartside` 子命令，名单路径已改为 `config/rosters/smartmoney-accum.json`）；182 `/home/ubuntu/scratch-t305/`（`t305-182-run.sh` 串行跑批器 + `tmp-t305-parity.cjs` 对账）；验收实验行留库未删（见上）。教训：① 名单类因子的本地分析必须读引擎实际加载的文件（`loadSmartMoneyWallets` 的路径）——`data/kol-study/` 下是过期副本；② 切分以引擎自己落的键（`trendFactors.smartLifetimeBuyN`）为准，逐笔核对只作旁证；③ 调试脚本里地址按前缀 / 程序取，不手敲（本轮一次手敲多一个字符，已写出去的地址逐个对库核对无误）。

## T306 非聪明钱持续上涨臂（T305 之后的 steady_trend_climb）因子过滤空间扫描：没有经得起验证的过滤因子；唯一弱候选「买前 120 秒无停顿」（2026-12-06 用户指令「扫一扫非聪明钱持续上涨臂，这一臂有没有因子可以用于过滤呢」；**只读分析零改动——未改任何代码 / 包 / 注册表，未跑引擎对拍**）

*样本与口径*：现行三窗 mm-v102-t304（w1003 `40bfbb01` / w1019 `63a487fe` / w1102 `c6a563f7`，主包 v102 + PT137）steady 首买成交票 184 张里买点帧 `smartLifetimeBuyN < 1` 的 **127 张**（w1003 65 / w1019 28 / w1102 34）：全回合 +4.4670 B / ROI 13.8% / 胜 65 / 大亏（≤−10%）37 / 大赢（≥+50%）14；首回合 +2.8107 B / 8.7% / 胜 66。可扫因子 288 个（fire 快照 207 / 活跃度判档轨迹 26 / 逐笔工程特征 46 / 门层只算不拦的臂命中 9）。方法与 T276 持续上涨 280 票、高活跃度 127 票两次诊断同一套（嵌套留一窗 + 随机假世界），另补 AUC 假世界、「三窗皆负条数」假世界、注入对照、卖后路径；两种盈亏口径（全回合 / 首回合）结论一致。

*结论：没有可用的过滤因子*（五条证据）：
1. **买入时刻分不出盈亏**：AUC「盈利 vs 亏损」最强 0.67（≥0.70 的 0 个）；「大亏 vs 其余」最强 0.72——唯一 ≥0.70 的一族是「买前最后一分钟涌入」（`buyCount60s` / `e_last60NewWallets` / `e_last60Trades` / `crowdWallets30s` / `e_last60Wallets`；AUC 假世界 p=0.010，是真标记）。**但它标的是「波动大」不是「会亏」**：最高两成（`buyCount60s >= 10`）33 张大亏率 48% 对其余 22%，ROI 却相同（+14.7% 对 +13.5%）——大亏 16 张、大赢 4 张都在里头；拦掉它 Σ +1.23 B；族内嵌套留一窗 +1.50 B（p=0.85）。
2. **嵌套留一窗样本外拦掉的是赚钱票**：选择准则「被拦票均收益率最低」单因子 +0.80 B（p=0.52）/ 两因子组合 +0.70 B（p=0.91）；「被拦票 Σ 最低」单因子 +0.29 B（p=0.11）/ 组合 +0.23 B（p=0.52）；首回合口径更差（+1.00 / +1.62 B，p=0.84 / 0.96）。三折选出的因子互不相同。
3. **亏损在因子空间里是摊开的**：全样本 3377 条规则里被拦 Σ 最负的只有 −0.22 B，而盈亏打乱后同一规则集的最负规则中位 −0.31 B（p=0.92）；「三窗皆负」的规则真实 6 条 / 3012、假世界中位 22 条（比乱猜还少，p=0.06）。
4. **门层现成的臂没有值得激活的**：只算不拦的臂里 Σ 为负的只有 `burst_weak`（5 张 0 胜 −0.11 B）/ `act_dust`（12 张 −0.04 B），假世界 p=0.25；其余臂命中的多是赚钱票（`act_idle` 16 张 13 胜 +0.72 B、`act_near_dead` +0.58 B、`pvp` 15 张 +0.46 B〔含 2 张大赢〕、`spike_end_entry` 9 张 +0.47 B〔3 张大赢〕）。
5. **检出下限**：注入对照——买点因子要与盈亏相关 ≥0.7，127 张样本的嵌套留一窗才稳定看得出（相关 0.45 时 60 折里只有 9 折被选中）。弱效应存在但看不出，不能排除；要更细只能等前向样本。

*唯一值得记一笔的弱候选：买前 120 秒内最长无成交间隔 < 18 秒（买前没有停顿）*（逐笔工程特征 `e_maxGap120`，非 FA 现成键）：11 张 2 胜 / 7 大亏 / 0 大赢，ROI −10.5%，Σ −0.23 B（首回合；全回合 −0.22 B），三窗皆负（−0.056 / −0.047 / −0.129）；单因子嵌套留一窗（方向 + 阈值只在训练两窗选）在 241 个因子里排第 1，三折阈值都是 <18；「间隔越长越好」的相关三窗同号（0.17 / 0.21 / 0.28）；分档 [10,18) 10 张 −13.2% → [18,30) +12.0% → [30,50) +13.7% → [50,121) +13.4%；8 张「秒砸」里 4 张在里头（蝴蝶龟 `0x10954b2f181d2842a833ff794f9dd68862e47777` / KIKI `0x1361b38f6ca7bf3fe62506ef600dc255656b7777` / U1 Pro `0x74eddbf993e2218e8013eb35ef7efc80de887777` / Moonbix `0xdf4059f6d5d8ba29e98f7c9e0e07daa474677777`）。⚠**为什么不能据此落刀**：把 241 个因子全部打乱后，「排第 1 的那个」的三折 Σ 典型就是 −0.19 ~ −0.31 B——它的成绩与乱猜里的第一名同量级；量级也只有三窗净额的 1.2%；全史最大间隔（`maxTickGapSec`）最低一成是 +0.29 B，说明它说的不是「从未停过」而是「最近两分钟没停」，11 张撑不起这么细的区分。要做=FA 新键（买前 120s 滑窗最长间隔）+ steady 家族显式激活臂 + 引擎 A/B，预期收益很小。
- 同族但不跨窗的另两条：类型判据自身下沿 MA60 斜率 [5,7) 25 张 ROI −1.6%（w1102 一窗撑）；柔性腿长 <68 秒 23 张 −3.9%。三条并集 45 张（35%）ROI −1.1%，去掉后其余 82 张 ROI 17.7%，但 w1003 一窗为正（+0.14 B）。

*利润集中在哪*：买时历史最高价较发行价 ≥39%（`athVsLaunchPct > 38.6`）的 50 张 = 全臂利润的 69%（+3.06 B；14 张大赢里 9 张）——「留」的一侧有结构，「拦」的一侧没有。

*亏损票画像（买点看不出、卖后才见分晓）*：61 张亏损票持有中位 99 秒、卖出时较买价中位 −12.8%；持有期内 59% 曾浮盈 ≥5%、36% 曾 ≥+10%（22 张「赚过又亏出去」）；卖出后 30 分钟内回到买价之上 17 张（28%）；8 张「秒砸」票卖后基本零回弹（真·假上涨，约 −0.33 B，占这一臂首回合亏损 1.46 B 的 23%）。

*处置*：不建议在这一臂加买点过滤（与 T276 持续上涨 280 票「没有明显可过滤空间」一致）；「买前无停顿」留档攒样本（前向 + 下次三窗），不落。工具（未提交）：`scripts/tmp-nosmart-steady-scan.cjs`（主扫描：`<数据目录> [--null N] [--outcome full|first]`）、`tmp-nosmart-steady-followup.cjs`（单调性 / 假世界条数 / 卖后路径 / 离场腿）、`tmp-type-study-extract.cjs`（182 抽取，三窗各一份）；数据 `data/type-study/nosmart-v102/`（三窗 gz + `out/`）。教训：① flap 虚拟成交行的 output÷input 是美元价量纲（token 数量被缩放过），价格一律取链上可靠价；② 「全样本最负规则」必须配同规则集的假世界参照——本样本真实最负比假世界中位还浅；③ 单因子嵌套的名次要配「全体因子打乱后第 1 名」的假世界，否则第 1 名看着像信号；④ 抽取产物的 `actFrontGate` / `factorCheck` 在成交信号顶层而不在 `metadata` 下（`L.build` 的 `rec.md` 只带 trendFactors，要回 `raw.tokens[].firstExec` 取）。

## T307「对倒中形成的弱上涨腿」诊断：方向在非聪明钱持续上涨臂成立一半——弱腿从底部起来没事、往复过之后才差；但「对倒几轮」的常规度量无区分度，只有最严格的「买前同块自买自卖」在弱腿里分出 8 张全亏（2026-12-06 用户假设「上涨腿有时候是在对倒中形成的很弱的腿。如果上涨腿从底部上来，即使比较弱/矮也没事，但是如果是交易对倒中（已经对倒交易数轮）形成的一个很矮的上涨腿，估计不太行」；**只读分析零改动——未改任何代码 / 包 / 注册表，未跑引擎对拍**）

*样本与度量*：v102 三窗 `mm-v102-t304-3w-*` steady 首买成交票 184 张（聪明钱 57 / 非聪明钱 127 分列），首回合口径。「对倒」没有现成因子，由逐笔 ticks 现算七项（fire 之前）：往返过的钱包数 rt1 / ≥2 轮往返钱包数 rt2 / 往返总次数 / 往返卖出额 / **同块自买自卖**（同一钱包在同一区块内既买又卖）/ 同块等额对手方块（±1%）/ 当前腿内往返钱包；腿来路两项：腿起点较首价 `riseLegStartVsFirstPct`、买前 ≥5% 回调次数 `launchPullbackN`。

*事实一：「很矮的腿」在持续上涨买点本来就少，而且必然不是从底部来的*：腿幅 <22% 非聪明钱 23/127、<15% 6 张、<12% 2 张（聪明钱那半各 11 / 2 / 2）。类型要求买点已涨 ≥30%（`currentVsLaunchPct` 30~70），从底部起来的腿必然 ≥30% 高；矮腿只能是「起点已被抬高」的腿——「矮腿 ∧ 从底部」在数据里几乎不存在（<22% 仅 2 张）。

*事实二：弱腿按来路拆开，方向与用户假设一致（非聪明钱 127 张）*。「弱腿」= 柔性腿长 <68s 或 MA60 斜率 <8（50 张）；「从底部」= 腿起点 ≤ 首价+2% ∧ 买前零回调；「非底部」= 买前已有 ≥1 次 ≥5% 回调（二者在弱腿内恰好二分）：

| 非聪明钱 steady | 票 | 胜 | 大亏 | 大赢 | ROI | Σ（逐窗） |
|---|---:|---:|---:|---:|---:|---|
| 不弱 ∧ 从底部 | 21 | 16 | 3 | 5 | +36.2% | +1.5187 B（+0.370 / +1.031 / +0.118） |
| 不弱 ∧ 非底部 | 56 | 32 | 15 | 6 | +12.1% | +1.3605 B（+0.430 / +0.716 / +0.215） |
| **弱腿 ∧ 从底部** | 9 | 4 | 2 | 1 | **+8.0%** | +0.1443 B（+0.177 / +0.022 / −0.055） |
| **弱腿 ∧ 非底部** | 41 | 14 | 18 | 1 | **−2.6%** | −0.2129 B（−0.100 / +0.026 / −0.138） |
| 　其中 买前有同块自买自卖 | 8 | **0** | 6 | 0 | −15.6% | −0.2502 B（−0.133 / −0.049 / −0.068） |
| 　其中 没有 | 33 | 14 | 12 | 1 | +0.6% | +0.0373 B（+0.033 / +0.075 / −0.070） |

- 从底部起来的弱腿确实没事（9 张 +8.0%，靠 진돗개 `0xde54ff231a4cbff0c2adb74f5ec81f0205057777` +88.7% 一张撑着，4 胜 5 亏）；往复过之后的弱腿整体为负，**亏损全部集中在带对倒签名的 8 张**，其余 33 张持平。

*事实三：「对倒几轮」的常规度量没有区分度*——往返钱包数、≥2 轮往返钱包、往返总次数、腿内往返钱包、同块等额对手方块，在弱腿里「有」的反而略好或不差（矮 <25% ∧ 往返钱包 ≥2：28 张 +4.0% vs <2：8 张 −8.4%；腿内往返钱包 ≥1 的 71 张 ROI +16~23% vs 0 的 56 张 +2.3%）。只有**同块自买自卖**（最严格的自成交签名）有区分度：MA60 斜率 <8 的 34 张里有它的 7 张 0 胜（Fisher 单侧 p=0.014），没有的 27 张 14 胜 +3.5%。金额门槛 ≥0.01 BNB 仍有 5 张全亏（−0.148 B）；3 张只有尘埃级自成交（大脸妹 / 80억분의1 / INU）。混杂核对：8 张 vs 33 张的买前成交笔数（中位 23 / 27）、买家数（15 / 18）相近，按成交笔数三分每档「有」的都是全亏——不是成交活跃度的替身。

*警示（为什么不能据此落刀）*：① 样本 8 张 / 9 张；② 留出窗检验（弱腿指标 × 来路指标 × 阈值的规则族，训练两窗选、留出窗量）：非聪明钱臂三折 −0.0953 B，对「盈亏打乱」假世界 p=0.047，但对「来路度量打乱、腿的度量不动」假世界 p=0.242——来路条件不能证明比「非底部的弱腿」本身多带信息；同一批亏损票用「买前回调 ≥1」「腿起点 ≥2%」也能圈出（全样本最负规则 柔性腿长<68 ∧ 回调≥1：20 张 4 胜 −0.31 B）；③ 单独看（不看腿）同块自买自卖区分度弱：有 25 张 +1.5% vs 没有 102 张 +13.4%（置换 p 0.08~0.11）；④ **聪明钱那半完全相反**：弱腿 ∧ 非底部 23 张 ROI +90.9%、10 张大赢、+4.18 B——同一规则族在全部 184 张上留出窗 +2.60 B（p=0.99，拦掉的是大赢家）。任何此类判据只能挂在非聪明钱类型（`steady_trend_climb`，T305 之后已与聪明钱类型分开）上。

*8 张逐票（首回合；柔性腿长 / MA60 斜率 / 腿幅 / 起点较首价 / 回调次数 / 同块自买自卖金额与位置）*：김마니 `0xaea8666dbc035782fb71b0704c0a58d7533e7777` w1102 −28.0%（67s / 5.8 / 50.3% / −24.3% / 3 / 0.026B 腿前）｜大脸妹 `0xd136aa913c889791487230d963bda06d65477777` w1003 −25.2%（35s / 5.2 / 40.4% / −13.6% / 1 / 尘埃）｜감자 `0xfbd32fa789e0441c4b82d132f2361e395a1c7777` w1003 −22.1%（68s / 7.3 / 48.5% / −8.7% / 2 / 0.017B 腿内）｜80억분의1 `0x1d282ad45ea1e16cfce36103e9b4600093857777` w1019 −13.8%（114s / 7.2 / 28.4% / −4.1% / 3 / 尘埃）｜INU `0x7574f7aa01890c345f321c88758b1614946e7777` w1003 −12.1%（94s / 5.7 / 21.9% / +22.1% / 6 / 尘埃）｜NET `0x96744b9fe6e2898696238e948fe4ace054647777` w1019 −10.7%（89s / 5.8 / 17.8% / −0.2% / 2 / 0.022B 腿前）｜熊猫 `0x4cdd476005bb25d06e6cc9a61dac5e1923a17777` w1003 −7.0%（59s / 6.1 / 57.5% / −14.7% / 2 / 0.012B 腿内）｜我的哪吒与变形金刚 `0xaeb4e29652ce40ad27b001cbccadae5bb9c77777` w1102 −6.2%（67s / 24.7 / 51.7% / +3.1% / 3 / 0.048B 腿内）。其中 3 张是 T306 的「秒砸」票（大脸妹 / 감자 / 김마니），6 张落在 T306 的 MA60 斜率 <7 弱形状簇里。

*处置*：不落。候选留档 =「MA60 斜率 <8（或柔性腿长 <68s）∧ 买前有同块自买自卖（≥0.01 BNB）∧ 非聪明钱」（需 FA 新键：买前同块自买自卖的钱包数 / 金额；静态预期 −0.15~−0.25 B / 三窗）；下一步 = 用户看这 8 张（与从底部起来的 9 张对照）确认形状是否是「对倒中形成的弱腿」+ 前向与下次三窗攒样本复验。工具（未提交）：`scripts/tmp-wash-leg-study.cjs`（主诊断：`<数据目录> --subset all|nosmart|smart`）；本地临时 `/tmp/ddac/tools/{weak-origin,weak-origin-nested,sameflip2}.cjs`；数据与输出 `data/type-study/nosmart-v102/out/`。教训：① 首版「同块自买自卖」把块内成交数组当对象读（`x.w` 恒 undefined）→ 数成了「同块既有买又有卖」的块数（76 / 51 的假分裂），修正后 102 / 25——新度量先做两种写法对拍；② 子集分析里票下标必须按子集重编（假世界的置换值按全样本下标取会取错）。

### T307 续「弱腿，往复过」判据拆解与敏感性（2026-12-06 用户看完 8 张票后两点反馈：「看不出明显的作弊痕迹，一般来讲对倒交易太严重作为作弊处理，但是非常零星的出现，不好判定为有问题」「更加感兴趣的是弱腿、往复过这一部分整体的情况，这一部分具体的辨别策略是」；只读分析零改动）

*用户裁定*：「同块自买自卖」零星出现不判为作弊——T307 正文「事实三」的对倒签名读法作废，那 8 张只当「非底部弱腿」簇的尾部描述，不作判据。

*判据口径（全部现成 FA 键）*：**弱腿** = `priceMa60SlopePct < 8`（最近 60 秒可靠价均价较再前 60 秒均价的涨幅不足 8% = 买点前一分钟已经走平；类型判据斜率带 [5,60] 自身的下沿）∨ `flexibleRiseLegSec < 68`（块级柔性上涨腿——自腿内峰回撤 <5% 不断腿——不足 68 秒）；**往复过** = `launchPullbackN >= 1`（发行以来已出现 ≥1 次自高点回撤 ≥5%）；与「从底部」（回调 0 次）在弱腿内恰好二分。

*组成与表现（非聪明钱 127 张，首回合）*：斜率 <8 34 张 ∪ 柔性腿 <68s 23 张（重叠 7）= 弱腿 50 张（39%）；**弱腿 ∧ 往复过 41 张：14 胜 / 18 大亏 / 1 大赢，ROI −2.6%，Σ −0.2129 B**（w1003 22 张 −0.100 / w1019 6 张 +0.026 / w1102 13 张 −0.138）；弱腿 ∧ 从底部 9 张 +8.0% +0.1443 B；不弱 ∧ 往复过 56 张 +12.1% +1.3605 B。

*组内结构（全样本切面，⚠ 探索性）*：

| 41 张里的切面 | 票 | 胜 | 大亏 | 大赢 | ROI | Σ | 逐窗 |
|---|---:|---:|---:|---:|---:|---:|---|
| 回调 1~2 次 | 27 | 10 | 11 | 1 | ≈0 | −0.011 | |
| 回调 ≥3 次 | 14 | 4 | 7 | 0 | −7.2% | −0.202 | −0.036 / −0.038 / −0.127 |
| 腿起点 > 首价+10% | 12 | 2 | 7 | 0 | −10.0% | −0.239 | −0.132 / −0.011 / −0.097 |
| **票龄 <180s** | 26 | 6 | 14 | 0 | −7.5% | −0.388 | −0.318 / +0.022 / −0.092 |
| 票龄 ≥180s | 15 | 8 | 4 | 1 | +5.8% | +0.175 | +0.218 / +0.004 / −0.047 |
| **买前 30 秒涨幅 `chg30Pct` ≥8%** | 24 | 5 | 15 | 0 | −9.0% | −0.430 | −0.331 / −0.007 / −0.092 |
| `chg30Pct` <8% | 17 | 9 | 3 | 1 | +6.4% | +0.217 | |
| 首个卖出在买入后 2 分钟内 | 23 | 6 | 11 | 0 | | −0.448 | |

- **亏家画像**：3 分钟内的新票、已经历 ≥1 次 5% 回撤、最近一分钟均价走平或腿很短、但最后 30 秒又急拉 ≥8% → 买入后两分钟内止损。年轻票（<180s）里有往复过的 55 张：弱腿 26 张 6 胜 Σ −0.39 B vs 不弱 29 张 15 胜 +0.85 B（Fisher 单侧 p=0.028；Σ 置换 p=0.0014）；年轻 ∧ 弱腿 ∧ 从底部 6 张 +0.14 B、年轻 ∧ 不弱 ∧ 从底部 14 张 +0.71 B。
- 聪明钱那半同一形状相反：弱腿 ∧ 往复过 23 张 +4.18 B（其中票龄 <180s 11 张 +2.48 B、5 张大赢）→ 任何此类判据只能挂在非聪明钱类型上。

*稳定性（为什么仍不能落刀）*：① 斜率口径单独最稳但量小（S=6~9：12~31 张，−0.02~−0.09 B；S≥10 转正）；② **柔性腿 68 秒是刀锋**：F=68 → 20 张 −0.31 B，F=80 → 33 张 +0.38 B（68~80 秒的 13 张是赢家）；③ **阈值交给另两个窗口选后留出窗失效**——弱腿 × 往复过族三折 +0.67 B（盈亏打乱假世界 p=0.61）、加入票龄维 +0.39 B（p=0.21）、窄族（票龄 × 斜率）−0.02 B（5 张，p=0.19）：训练窗选出的都是更宽的规则，到 w1019 拦到大赢家；④ 票龄切分主要是 w1003 一窗现象（年轻 −0.318 / 年长 +0.218；w1019、w1102 两边都接近 0）。

*可落形态（待用户定；均须引擎 A/B）*：(a) 触发层——P19 腿条件与注册表判据同文追加 `(priceMa60SlopePct >= 8 OR flexibleRiseLegSec >= 68 OR launchPullbackN == 0)`，语义=推迟触发、等腿变强再买；(b) 因子门显式激活臂、仅挂 `steady_trend_climb`（T305 之后可与聪明钱类型分开）：`launchPullbackN >= 1 AND (priceMa60SlopePct < 8 OR flexibleRiseLegSec < 68)`，触发即消耗；(c) 加细 `tokenAgeSec < 180`（26 张）或 `chg30Pct >= 8`（24 张）。全部现成 FA 键；静态量级 −0.2~−0.4 B / 三窗。与既有臂的关系：T292 `rise_leg_too_short`（腿龄 <30s）/ `rise_leg_start_high`（腿起点 >30%）这 41 张都已通过；「最后 30 秒急拉」与 T289 `spike_end_entry`（买点是腿的最后一跳，仅未火类型激活）同族。

*工具*（未提交；脚本副本与输出在 `data/type-study/nosmart-v102/out/`，脚本在其 `tools/`）：`weakleg-criteria.cjs`（定义 / 组成 / 阈值敏感性 / 嵌套）、`within41.cjs`（组内 15 个切面 + 逐票清单）、`young41.cjs`（票龄 × chg30 加细 + 聪明钱对照）、`refine-nested.cjs`（加细族嵌套 + Fisher / 置换）。

### T307 续二 拆维度更正：「弱腿 = 斜率<8 ∨ 柔性腿<68s」的「或」撤回（2026-12-06 用户「priceMa60SlopePct < 8 跟 flexibleRiseLegSec < 68 放在一起感觉很奇怪，这两个似乎不是一个维度」；只读分析零改动）

- **用户判断成立**：`priceMa60SlopePct` 是**速度**（最近一分钟均价涨幅），`flexibleRiseLegSec` 是**时长**（块级柔性腿已走多久）；「或」是 T306 扫描里两条排名靠前的弱形状规则的拼接，不是从定义推出来的。**续一的「弱腿 50 张 / 往复过 41 张」分组及其亏家画像（票龄 <180s、最后 30 秒涨幅 ≥8%）全部降级为建立在这个拼接上的探索性结果，不再引用。**
- 拆开后各维度单独看（非聪明钱 127 张，首回合；来路 = 往复过〔回调 ≥1〕97 张内）：
  - **时长**：柔性腿 <68s 20 张 4 胜 0 大赢 Σ −0.31 B，且与速度无关（斜率 <8 / ≥8 两格都为负：7 张 1 胜 −0.16 / 13 张 3 胜 −0.15）——信号确实在时长这一侧；**但阈值不稳健**：68~80s 13 张 9 胜 +0.69 B（SIGIL `0x32dd998be9f11f747700b0cd0fd68c1e10cb7777` +0.389 一张占一半）、80~100s 又转负（13 张 4 胜 −0.11 B）；62~68s 一档 7 张 0 胜 −0.199 B 撑起 −0.31 B 的三分之二；换另一个腿长键 `riseLegSec`（zigzag 腿龄，与柔性腿 Spearman 0.89，短腿集合只重叠 12 张）同一想法只有 腿龄 <60s 18 张 7 胜 Σ −0.03 B。只用时长的嵌套留一窗 −0.13 B（13 张；盈亏打乱假世界 p=0.034、回调次数打乱假世界 p=0.29）。核对：`flexibleRiseLegSec` 未被块链长度（保留 40~60 块）封顶（fire 前可靠价块数中位 16，0 张因子值落在链跨度上）。
  - **速度**：斜率 <8 28 张 11 胜 Σ −0.06 B；分档 [5,6) −0.09 / [6,7) +0.05 / [7,8) −0.02 不单调；与收益率的秩相关三窗不同号（0.24 / −0.27 / 0.11）；在腿短的票里 −0.16（7 张）、腿够长的票里 +0.10（21 张）——速度在时长之外没有独立作用。
  - **高度（腿幅）**：无区分度（往复过里 <25% 33 张 +0.12 B；秩相关三窗不同号）。
- 各维度与收益率的秩相关（全体 127 张）：时长 A（柔性腿）0.22 / 时长 B（腿龄）0.20 **三窗皆正**（腿越长越好——弱单调趋势，与 T292 腿龄臂同向）；腿速（腿幅 ÷ 腿龄）−0.12 三窗皆负；MA60 斜率 0.14、腿幅 0.14 三窗不同号。
- **结论**：拆开后没有可落刀的效应——时长有弱单调趋势但阈值不稳、换键不复现；速度、高度无稳定关系；聪明钱那半仍相反（弱腿∧往复过 23 张 +4.18 B）。不落。脚本与输出在 `data/type-study/nosmart-v102/out/`（`dims` / `duration` / `flexcap` / `dims-corr`）。

## T308 虚拟实验 ↔ 回测一致性：回测尘 tick 门（backtest.dustTickGate）三窗 A/B + 两个虚拟窗口严格 A/B——尘 tick 不是主要区别；主因是买腿评估时机（实时触发腿 per-tick vs 回测统一去抖·同一秒 tick 全部喂完才评估），其次 wallet 段滞后（2026-12-05 ~ 12-06；尘门代码 `b42457fc`；**策略包 / 注册表零改动**，回测引擎新增一个缺省关的开关——尘门缺省是否翻开、虚拟/实盘是否关 per-tick 对齐回测，均待用户裁定）

*用户指令链*：① 12-05「请直接开启一个虚拟实验，收集数据并初步验证效果，有问题及时调整。虚拟实验的目的是收集数据+初步验证效果，效果应该跟回测保持基本一致」→ ② 12-06「基于 560d4528 / 6a3806b7 的数据，做一下同策略同数据范围的回测，看看虚拟实验跟回测的一致性如何」→ ③「可以先加这个尘 tick 门，然后回测 3 窗看看，如果效果更好，那么保留这个改动。否则的话，应该是 实盘/虚拟盘 对齐回测的策略」→ ④「如果效果相差非常小，那么我觉得保留这个修改即可。因为去掉尘埃交易还是相对合理的。但我觉得需要再次基于两个实盘的窗回测，验证尘埃买卖是主要的的区别」。

*两轮虚拟实验（主包现行；four.meme + flap；1 卡 0.05 B）*：
- 第一轮 `6a3806b7-eeef-4864-ac68-e0eaf7af0e4b`（主包 v101 / 注册表 PT136；12-05 03:19~14:26 UTC，优雅停止）：10 票 5 盈 5 亏 −0.1424 B；做市类型零触发；窗口内两次 Supabase 故障 fail-safe（`token_create` 事件重试成功；两张票 `experiment_tokens` 行丢失，零成交影响）。
- 第二轮 `560d4528-c8dc-4f7f-80a3-148c9af0da5d`（主包 v102 / PT138；12-05 14:27 UTC 起，12-06 04:20 仍在跑）：窗内（到 12-06 03:30）5 票 4 盈 1 亏 +0.4340 B；QXM `0xf69ed2396a2b65655b15c6641cc9606b18ad7777` 卖出门层拦 8 次放 1 次 +184%；`smart_money_trend_climb` / `dev_unwound` 判据在实时被正确求值但未命中。⚠两轮配置均未设 `fourmemeWs.signalGatePerTickEval` → 触发腿 per-tick（缺省）。
- 首轮同窗对照（尘门之前）：A `885901ca-0050-45d8-aaf9-4eaf0f5161bf`（@`90513953`，留档包 `ab-v101-archived` `6a33df04` = 主包 v101）5 票 −0.0092 B；B `1dd2c00b-997c-4a6a-938e-5caafca0c315`（到 12-06 02:08，@`a5126483`）4 票 +0.2675 B。凡两边都成交的票：同腿同类型、买入差 ≤1s、卖出多数逐秒相同；虚拟多买、回测不多买。

*回测尘 tick 门（代码 `b42457fc`）*：实时/虚拟 collector 对 `bnbAmount < minTickBnb`（缺省 0.001）的尘 tick 直接不喂 FA（只落表），回测此前把表里每一行都喂 `processTick` → 价格段计数类因子（`tradeCount` / `buyCount` / `buyVolumeBnb`…）比实时多算尘单。改动=喂 FA 前按同一判式跳过，**只跳过 `processTick` 一行**（首见注册 / 入池 / 落库 / 卖腿扫描 / 门层取数照常）；实验级开关 `backtest.dustTickGate`，缺省 false=旧行为。单测 `scripts/_test_backtest_dust_tick_gate.cjs`（32 断言，含「门开 ≡ 只喂足额基准」与四种突变反证）。

*三窗 A/B（指令③；基线 `t305-smart-steady-3w-*` = `052ac1af` / `7f2ad0cd` / `2716261f` @ `a5126483`；尘门开 `dust-on-3w-*` = `3b014b5e` / `278a626e` / `da2af155` @ `b42457fc`——两版非文档差异只有尘门本身；完整性三条全 0）*：

| 窗 | 尘门关（票 / 胜 / 净额 / ROI） | 尘门开 | Δ 净额 |
|---|---|---|---|
| w1003 | 150 / 87 / +11.1358 B / 32.95% | 153 / 89 / +11.1729 B / 32.29% | +0.0371 B |
| w1019 | 89 / 51 / +4.5703 B / 21.76% | 89 / 50 / +4.4849 B / 21.36% | −0.0854 B |
| w1102 | 85 / 49 / +3.5334 B / 16.83% | 85 / 49 / +3.5264 B / 16.79% | −0.0069 B |
| 合计 | 324 / 187 / +19.2394 B / 25.38% | 327 / 188 / +19.1842 B / 25.04% | **−0.0552 B / −0.34pt** |

- 构成：成交票集合 仅尘门关 4 张（+0.1201 B：Binance AI P `0x0f91c499` / ID heyi `0x53462d34` / FROGE `0x223fce40` / 奶蛇 `0x4300ab89`）、仅尘门开 7 张（+0.1136 B：抖音 `0xd0aa2586` +0.1376 … 小武 `0x37d131b9` −0.0281）；两臂都成交但盈亏不同 38 张净 −0.0488 B（折叠桌 `0x9f2b8080` +0.0605；MAJOR `0xcdfacb32` −0.0416 / SJ `0xadfd6db4` −0.0326 / 币安社区人生 `0x207394d3` −0.0182 / テスラSI能飞 `0x8e5da4b2` −0.0149——同票换了买入或卖出时刻）。买信号 12,524 → 12,369（类型丢弃 −300、门拒 +141）。**尘门对三窗净额几乎中性**。

*两个虚拟窗口的严格 A/B（指令④；同代码 / 同包 / 同配置 / 同窗口，两臂唯一差别 `backtest.dustTickGate`）*：A 窗两臂跑在回移工作树 `/home/ubuntu/richer-js-mm-nothreshold` @ `1664a868`（= 第一轮虚拟的代码 `90513953` + `b42457fc` 原样 cherry-pick，仅 182 本地提交；包=留档包 `ab-v101-archived`）；B 窗两臂在主树 @ `b42457fc`（与第二轮虚拟启动时 `a5126483` 的非文档差异只有尘门；包=主包 v102）；配置克隆自首轮对照回测并逐键对虚拟 config 复核（含 `strategyResolved` 三份有效表逐字相同）；窗口取自各轮虚拟运行区间（B 延到 12-06 03:30，三个实验都裁到窗内）。四条完整性全 0、尘门启用行与各臂预期一致：

| 窗（UTC） | 虚拟 | 尘门关 | 尘门开 |
|---|---|---|---|
| A `6a3806b7`（12-05 03:19~14:27） | 10 票 −0.1424 B | `6dbb36d8` 5 票 −0.0092 B（与 `885901ca` 汇总逐位相同=同窗重跑零噪声） | `c6aa77df` 6 票 −0.0578 B |
| B `560d4528`（12-05 14:27~12-06 03:30） | 5 票 +0.4340 B | `20e56e32` 5 票 +0.2529 B | `5282b405` 5 票 +0.2529 B（与关逐位相同） |

- **成交集合**：A 两边都成交 5 → 6、仅虚拟 5 → 4、仅回测 0；B 两边都成交 4、仅虚拟 1、仅回测 1（两臂相同）。→ **尘门只让 A 窗多买回 1 张、改变 1 张的入场；B 窗零变化。**
- 信号对齐（同票 ±3s）：A 类型一致 91.9% → 95.5%、结论一致 91.2% → 94.4%；B 94.5% → 95.3%、93.0% → 93.8%。

*因子级对拍（同一笔 tick 上比 fire 因子表——两边 `currentPriceBnb` 相等；A 214 条 / B 95 条同事刻信号）*：全部键相等 A 81.3% → 88.6%、B 81.5% → 90.1%；计数类核心键 A 48.8% → 71.1%、B 49.4% → 76.1%。**尘门收敛的恰是价格段键**（A 窗 32 个：`tradeCount` 不等 169/211 → 8/214、`buyCount` 169 → 8、`buyVolumeBnb` 169 → 8、`buyWallets` 154 → 22、`graduationProgress` 174 → 16、`firstPrice` / `launchPrice` / `currentPrice` → 0 …）；**尘门开之后仍大量不等的是 wallet 段键**：`sinceLaunchTrades` 不等 109/214 且**全部虚拟 < 回测**、`holders` 80/214、`actTrades` 103/214、`actTraders` 96/214、top 持有者族——这些键写在 `_applyWalletAggregation`（sender 定值后的 wallet 段），实时第一次评估时在途 tick 还没算进去。

*逐票归因（尘门开之后仍不一致的票；「评估时机」= 见下节）*：

| 票（地址） | 虚拟 | 回测·尘门开 | 归因 |
|---|---|---|---|
| 𓃵²⁰²⁷ `0x11b01ed5db2cea83b466df3c76a607bd2c2d7777` | 03:32:17 P1 unfired +0.0030 | 同刻同类型 +0.0030（尘门关时不买：笔数 74 → 类型 normal 丢弃） | **尘 tick** |
| Freeze `0x76ceaf4b07fc163246d7fce096e7efab13127777` | 08:58:58 steady +0.0023 | 08:58:58 steady +0.0026（尘门关时 08:57:52 提前以 unfired 买 +0.0542） | **尘 tick**（关时早触发） |
| bro `0xf918a62bf153890ab6a6e448783174863fd27777` | 03:39:08 P1 unfired +0.0121（簇第 1 笔到达 1ms 后） | 不买（整簇之后才评估 → 03:40:01 才再触发，`rise_leg_absent` 拒） | 评估时机 |
| Freeze `0xa42abeefa73dceb33dfface1047e165d98287777` | 08:38:20 P1 unfired −0.0077（簇第 2 笔；`trades=11 < tc=12`） | 不买（P19 `late_reheat` 拒；P1 08:40:07 类型 normal 丢弃） | 评估时机 |
| sats `0xa2fc546cc3504270bb4a362836b79dd71a747777` | 11:39:41.218 P1 unfired −0.0169（簇第 2 笔，curVs 16.56%） | 11:39:41.2 触发 → 因子门拒 → 10s 后重评时类型已变 normal → 丢弃（整簇后 curVs 20.01%） | 评估时机（尘门关时笔数 37 → 开 35，虚拟 33：差的 2 笔是足额单） |
| 发财羊 `0xaf1c622f71389d1ae4c6cc35a2882eb9b0457777` | 14:22:19 P19 steady −0.0762（一笔卖单到达 1ms 后成交；`trades=11 < tc=12`；3 秒后 11 笔砸盘） | 无信号 | 评估时机 + **wallet 段滞后** |
| ORANGE `0xb42bbd58484f742fccded5a711cbd84e13567777` | 15:33:02 P1 unfired +0.0137（簇第 2 笔） | 无信号 | 评估时机 |
| 難難難 `0x26388d11d12a1ad881d55a92c776cfd3df0e7777` | 02:29:29 P19（簇第 2 笔）→ BP 门 tick 不足被拒、触发消耗 | 02:29:32 P19 成交 −0.0146 | 评估时机 |
| Jimmy `0x8a4b02df2675b896104c8dfc6fb6d6d642417777` | 18:52:58 簇第 3 笔判 unfired → `holder_quiet_unload` 拒；19:01:23 P19 成交 +0.0098 | 18:52:58 整簇后判 steady → P19 成交 −0.0273 | 评估时机（类型判定翻转） |
| QXM `0xf69ed2396a2b65655b15c6641cc9606b18ad7777` | 18:42:13 +184% | 18:40:16 +134%（`strong_downtrend_hold` 边界：腿深度 25.33 vs 21.73 对 30% 线） | 到达序 / 价格序列 |

*评估方式重放（同一张票、同一批表里 tick、真 FA + 包腿条件 + `classifyPointType`；把差异拆成 S1 评估时机〔合并评估 vs per-tick〕/ S2 wallet 段滞后 / S3 时间基准〔now=去抖到期 vs 到达时刻〕）*：
- 代码事实：实时 `FourMemeWssTradingEngine._onFactorsUpdated` 对触发腿 per-tick（每笔 tick 的 `factorsUpdated` 立刻评估，价格段与 wallet 段各评一次；缺省 `signalGatePerTickEval=true`，两轮虚拟日志 `perTick=on`、per-tick 命中 730 / 365 行）；回测 `BacktestEngine` 所有买腿统一走 `_buyDebouncer`（T154，2026-11-17 用户裁定「debounce 是对的，只是加了预检不应改架构」）——`block_time` 整秒，同一秒的 tick 全部喂完、去抖到期（首触 tick 时刻 +200ms）才评估一次。
- **回测形态**（合并评估 + wallet 完整 + now=到期）复现回测信号：A 306/317（96.5%）、B 137/139（98.6%）；未复现 = 回补腿 P22/P23（需持仓状态，重放器不跟踪仓位）与 SATOSHI（清扫后复活票，回测复流重锚后历史清零）。
- **实时形态**（per-tick + wallet 滞后 + now=到达）复现虚拟信号：A 305/336（90.8%）、B 151/161（93.8%）；**首买成交信号 10/10、5/5**。
- **只保留 S1**（per-tick + wallet 完整 + now=tick）：A 295/336（87.8%）、B 142/161（88.2%）；首买成交 9/10（差的一张=发财羊，需 S2）、5/5。S3 单独不改变任何结论。

*结论*：① 尘 tick 的影响真实但小：三窗 −0.0552 B；两个虚拟窗口上只解释 2 张票（𓃵²⁰²⁷ 救回、Freeze `0x76ceaf4b` 入场对齐），**「尘埃买卖是主要区别」不成立**。② **主因 = 买腿评估时机**：开盘捆绑簇（同一块 3~5 笔大买单，2ms~450ms 内到达）上，虚拟在簇的第 2~3 笔就评估成交（笔数还少、价还低，常判 unfired），回测看到的是整簇之后的状态 → 条件不成立 / 类型变 normal / 被因子门拦；7 张不一致的票里 6 张只靠这一个差异即可复现虚拟信号。③ 其次 wallet 段滞后（实时第一次评估时本笔 tick 的 wallet 段尚未补喂；信号上直接可见 `trades < tc`）：发财羊即在此状态下成交、3 秒后砸盘。④ **回测成绩对应的是「统一去抖 / 整秒合并」形态；现行虚拟/实盘缺省不是这个形态**——2026-11-20 已为实时留了对齐开关 `fourmemeWs.signalGatePerTickEval=false`（当时「先对齐代码，基底/金额开启时定」）。

*待用户裁定（均未动）*：(a) 尘门缺省是否翻开（翻开=后续回测在尘口径上与实时一致；三窗基线数字会小幅移动：324 → 327 票、+19.2394 → +19.1842 B）；(b) 虚拟/实盘是否设 `fourmemeWs.signalGatePerTickEval=false` 对齐回测的评估形态（重启实验生效；A 窗虚拟多买的 4 张 1 盈 3 亏 −0.0887 B、B 窗 ±1 张，样本极小不足以判优劣）；(c) 关掉 per-tick 后仍存的残余——实时去抖是墙钟 200ms（同秒内间隔 >200ms 的 tick 不合并）而回测合并粒度是整秒、S2、清扫复活重置、FP 拒后重评改写信号终态类型、到达序影响价格序列——要不要让回测按到达时刻模拟 200ms 去抖（表里有 `received_at`）属架构决策。

*更正*：首轮对拍曾把「回测喂尘 tick」列为最大来源（依据=𓃵²⁰²⁷ 一张票的笔数差），本条严格 A/B + 重放推翻该排序；三窗尘门 A/B 首版对比脚本只显示盈亏差异前 30 张，曾据此报「其余 38 张差异可忽略」，实际被截掉的 4 张（−0.1073 B）是总 Δ 的大头。

*工具（未提交；182 主树 `scripts/` 有副本；`tmp-v-ab-dust-exp.cjs` / `tmp-v-ab-eval-replay.cjs` / `tmp-v-ab-eval-batch.cjs` 在 `richer-js-mm-nothreshold/scripts/` 亦有副本——A 窗的重放须在该工作树跑）*：`tmp-v-ab-exp.cjs` / `tmp-v-ab-run.sh`（首轮两臂）、`tmp-v-ab-compare.cjs`、`tmp-v-ab-dust-exp.cjs --arm A|B [--commit]`（建严格 A/B 臂，四道闸门）、`tmp-v-ab-dust-run.sh`、`tmp-v-ab-dust3.cjs <虚拟> <关> <开> [--all-signals] [--all-keys]`（三方对拍 + 同一笔 tick 逐键表）、`tmp-v-ab-dust-token.cjs` / `tmp-v-ab-timeline.cjs`（单票 tick 审计 / 时间线）、`tmp-v-ab-sigmeta.cjs`、`tmp-v-ab-eval-replay.cjs` / `tmp-v-ab-eval-batch.cjs`（评估方式重放）、`tmp-dust-ab-exp.cjs` / `tmp-dust-ab-run.sh` / `tmp-dust-ab-compare.cjs`（三窗）。

## T309 下跌止损F：加长确认窗 +「不卖在买入 tick 上」——现行口径三窗里 F 发过卖出信号的全部 89 票小集合九臂对拍：买入 tick 子句代价≈0 略正；加长窗口的净收益全部来自一张高市值票，低市值组单调变差（2026-12-06 用户看第二轮虚拟实验 560d4528 票 ORANGE 卖出后指示；**纯策略包改动、零代码；对拍包已建，主包 / 部署脚本 / 单测均未动——待用户裁定**）

*用户指令*（2026-12-06）：「这一臂 debounce 的时间有点短，请加长一些，并且，不能卖出在买入行为上（似乎有的臂已经这么做了）」——这一臂=下跌止损F（`downtrendStopF`，位置 id `sell_9_1`）。

*案源*：第二轮虚拟实验 `560d4528-c8dc-4f7f-80a3-148c9af0da5d`（主包 v102 + PT138，触发腿 per-tick 开）票 ORANGE `0xb42bbd58484f742fccded5a711cbd84e13567777`（flap 非 BNB 计价盘）。按引擎实际收到 tick 的时刻（`wss_price_ticks.received_at`）还原：15:33:02.649 P1 首买（unfired_low_activity，7.1564e-9 BNB）→ 15:33:28 峰值 9.6733e-9（+35.2%）→ 15:33:33~39 七个钱包连续卖出 0.88 B → **15:33:39.558** 卖单 0.215 B（7.9411e-9，腿深 17.9%）到达：下跌止损F 首次成立、起 1 秒确认窗 → **15:33:40.014** 谷底卖单（7.6453e-9，较峰值 −20.97%）到达 → **15:33:40.560** 确认窗到点重评：引擎手里的最新 tick 仍是谷底这笔（卖出信号价与其 price_usd 逐位相同；`reboundFromLow5sPct=0`、`anchorTickIsBuy=0`）→ 条件仍真 → 15:33:40.62 虚拟成交 **+6.83%** → **15:33:40.902 回升第一笔买单才到（晚 340 ms）**，同块另两笔推到 +27.6%、下一块 +52%，15:37:08 最高 +287.6%，之后回落到买价附近。**卖出那一刻价格并没有回升，差的是 0.34 秒时序**；信号页把 tick 画在链上整秒、成交标记画在墙钟，图形上像「回升后才卖」（工具 `scripts/tmp-sell-arrival-timeline.cjs <实验> <票>`）。

*现状核对*：
- 现行 F 腿：`marketCap >= 6 AND fallLegSecAfterEntry >= 5 AND fallLegDepthPctAfterEntry >= 15`（T265 续二 / T277 / T278），确认窗 1000ms·≥1tick·上限 60s（T270），冷却 10s，priority 1，同优先级评估序=做市破位 → A → B → F；管辖=卖出过滤门「强下跌趋势」（中等市值 15s·15%、高 / 超高 30s·20% / 30%；低市值不设线）。
- 「已经这么做了」的臂=**做市币止损腿 `mmStopLoss`**（`boughtByPointType == 'market_maker_rhythm_pit' AND profitPercent <= -25 AND anchorTickIsBuy == 0`，T299 续六 S1′，`74dc3cce`）——子句写在**腿条件**里：确认窗中途来买单 → 条件翻假 → pending 当场清掉、下一笔成立的卖单 tick 重新起算，无冷却。本案按该先例做=纯策略包改动。
- T270 的门层过滤臂 `blockIfBuyTick`（管 A/B/F 三腿、被拦=10s 冷却）是另一个形态：三种范围 A/B 全负、缺省关（见 T270）。

*对拍设计*：底=库内主包 v102，只改 F 腿，七条对拍包 `t309-ab-f-{c1,c2,c3,c5,d3,e2,e3}`（validatePack 预检 + 回读核对）。**范围**=现行口径三窗基线（尘门开臂 `3b014b5e` / `278a626e` / `da2af155`，即回测缺省行为）里 F 发出过卖出信号（成交或被拦）的**全部 89 张票**（F 成交过 26 / 只被拦 63；三窗里整票净额 Σ +15.58 B）——改动只会让 F 更晚卖或不卖（子句更严），不会让基线里 F 从未 fire 的票新 fire，89 张之外零影响（T288 同款完备性）。集合 `t309-fsold89`（`b4a7f9e6-66f8-457d-be6d-43c17fc17a3c`，81,251 ticks，逐票 synced）。代码 `af36201b`（182 隔离工作树 `/home/ubuntu/richer-js-t309`；PT138 / FP67；回测尘门缺省开、块时钟缺省关；每臂启动前闸门=HEAD 硬断言 + 已跟踪干净 + 工作树内版本断言）。配置=克隆 `dust-on-3w-w1003` 只换 backtest 段（集合通道）与 strategyId。**九臂完整性三条全 0；复拍臂 base2 与对照臂逐位相同（噪声底 0）**。

| 臂（实验） | F 腿改动 | 净额 B | Δ净额 | ROI | 胜 | 好/差/不变 | G1 低市值成交 17 张 | G2 中高市值成交 8 张 | G3 只被拦 64 张 | 去掉最大一张后 Δ |
|---|---|---|---|---|---|---|---|---|---|---|
| base `178ee07c` | 现行 | +15.4409 | — | 71.49% | 63 | — | — | — | — | — |
| base2 `be6ed9f5` | 现行（复拍） | +15.4409 | 0 | 71.49% | 63 | 0/0/89 | 0 | 0 | 0 | 0 |
| **c1 `28cf0f90`** | **只加子句** | **+15.5836** | **+0.1428** | 72.15% | 63 | 6/2/81 | −0.0229（1/2） | +0.1265（1/0） | +0.0391（4/0） | +0.0162 |
| c2 `25f32f19` | 窗 2000ms + 子句 | +16.6673 | +1.2265 | 77.16% | 63 | 8/13/68 | −0.0846（2/11） | +1.2837（2/2） | +0.0274（4/0） | **+0.0244** |
| c3 `bd19d0b9` | 窗 3000ms + 子句 | +16.5103 | +1.0694 | 76.44% | 63 | 7/14/68 | −0.1370（2/12） | +1.1929（2/2） | +0.0135（3/0） | **−0.1327** |
| c5 `e7e3c392` | 窗 5000ms + 子句 | +16.3970 | +0.9561 | 75.91% | 62 | 6/21/62 | −0.1661（2/14） | +1.1324（2/5） | −0.0102（2/2） | **−0.2460** |
| d3 `50b3677e` | 窗 3000ms、不加子句 | +16.4363 | +0.9955 | 76.09% | 63 | 2/15/72 | −0.1220（1/13） | +1.1175（1/2） | 0（0/0） | **−0.2066** |
| e2 `a01f0db8` | 子句 + 仅低市值 byType 2000ms | +15.5219 | +0.0811 | 71.86% | 63 | 7/11/71 | −0.0846（2/11） | +0.1265（1/0） | +0.0391（4/0） | −0.0455 |
| e3 `2438fca9` | 子句 + 仅低市值 byType 3000ms | +15.4695 | +0.0286 | 71.62% | 63 | 7/12/70 | −0.1370（2/12） | +0.1265（1/0） | +0.0391（4/0） | −0.0979 |

（净额=逐票 Σ卖出所得 − Σ买入投入，投入 21.60 B；分组按「对照臂里 F 对这张票做过什么」：G1=低市值且 F 成交、G2=中 / 高市值且 F 成交、G3=F 只被强下跌门拦过〔中 / 高 / 超高市值的赢家，整票 Σ +14.59 B〕；括号=好 / 差张数。）

*读数*：
- **加长窗口的净收益全部来自一张票**：下雨了 `0x4509204c…7777`（w1003，高市值）对照臂 F 在 +247.1% 卖出（腿龄 53s、腿深 20.24% 恰过高市值强度线 20%）→ 加长后 fire 晚 2 秒、深度落回线下被门拦 → 扛到毕业 +847.6%（+1.2021 B）——强度线边界效应，不是规律；四个加长臂都靠它（c2 / c3 / c5 / d3 去掉它分别是 +0.0244 / −0.1327 / −0.2460 / −0.2066）。
- **ORANGE 所在的低市值组（G1）加长后单调变差**：窗越长越差（2000ms −0.0846 → 3000ms −0.1370 → 5000ms −0.1661），17 张里只有 2 张变好（花花和胖虎 `0xafc06957…7777`：F@+10.5% → 不卖 → 下跌止损A@+24.2%，+0.0273；FlapCALL ≈0），11~14 张真跌票因为多等 1~4 秒被别的腿在更低价接走（Tiny Vikings F@−7.8% → B地板@−19.1%、撒币哥 −8.3% → −17.3%、Qmini −19.4% → −26.8%、车水马龙 3000ms 档断流止损@−17.0%）。**ORANGE 这种「首真后 1 秒内 V 型反弹」是 17 张里的少数（2 张）。**
- 中 / 高市值 8 张里 F 是赢家的移动止盈腿，加长后同样少赚：AID +134.2% → c3 下跌止损B@+95.6%（−0.0773）、躺赢人生 +91.7% → c3 A@+62.5%（−0.0584）、牢猫 +154.6% → c5 A@+150.0%。
- **买入 tick 子句代价≈0、略正**：c1 变好 6 张（Σ +0.1663）/ 变差 2 张（Σ −0.0235）。收益主要来自 BNB `0xbd48247f…7777`（对照臂 F 在 +47.0% 且最近一笔=买入时卖出 → 加子句后不卖 → 两卡收益100%止盈 + 尖刺落袋 + 下跌止损A@+25.0%，+0.1265）；G3（只被拦的赢家）4 好 0 差（逆袭人生 +0.0269、KASUMI +0.0089、问·九天 +0.0026、テスラSI能飞 +0.0007——子句改变 F 首真 / 被拦的时刻，后续卖腿成交价略好）。代价=登峰咪（F@+10.7% 卖在买单上 → 不卖 → A@+0.8%，−0.0198）、alice（−0.0037）。同窗 3000ms 下子句的边际（c3 对 d3）+0.0739 B（5 好 / 4 差）。去掉 BNB 后 c1 = +0.0162。加子句后各臂「F 成交且最近一笔=买入」= 0（对照臂 3 行）。
- F 成交行数：对照 25 → c1 22 → c2 11 → c3 7 → c5 4 → d3 13 → e2 13 → e3 10（加长后真跌票改由 A / B / 地板臂 / 断流腿卖出）。
- G3 的 64 张大赢家在 c1 / c2 / c3 / d3 / e2 / e3 里合计 ≥0——加长窗口没有把被强度线护住的赢家放出去。
- 与 T270 的结论同向：下跌趋势里「最新一笔是买入」多半是止损成交价最好的时刻，拦下 / 多等 = 下一笔卖出 tick 才成交（价更低）。

*口径提示*：① 回测卖确认窗按整秒 tick 时钟推进——「1000ms」在密集盘上实际≈0.5~0.8 秒（首真 tick 落在秒内任意时刻、下一秒首笔才 fire），实时 2 秒≈回测 2~3 秒档；结论看方向与单调性，不拿标称值对号。② ORANGE 是「开盘簇第 2 笔成交」的票，回测整秒合并评估下不买（T308），不在样本里；按到达时刻推演，它需要窗 ≥ 约 1.35 秒才不在谷底卖，**只加子句救不了它**（子句臂在 ORANGE 上仍会在谷底卖出：确认窗到点时回升还没到）。③ 89 张集合偏富（含三窗里的大赢家），数字不外推全市场；小集合对该改动完备，但样本内。

*待用户裁定（主包未动）*：建议=落买入 tick 子句（c1）、窗口维持 1000ms；若仍要加长，2000ms 是代价最小的档（去掉下雨了 +0.0244，低市值组 −0.0846）。裁定后落地：`scripts/deploy-trading-strategy.cjs` PACK_DEFINITION 的 F 腿 → 182 部署闸门；`_test_sell_debounce_leg_config.cjs` 主包内容锁（F 腿窗 / 条件 / 页面汇总串）与 `_test_sell_gate_layer.cjs`、`_test_signals_leg_lookup.cjs` 里锁 F 腿形状的断言同步；本台账续 + `docs/当前最优买卖策略.md` + CLAUDE.md 卖出体系条的 F 腿数字。

*资产*：对拍包 7 条 `t309-ab-f-{c1,c2,c3,c5,d3,e2,e3}`（c1 `606bcc3b` / c2 `63c7e09e` / c3 `fa594357` / c5 `3a1e0ad1` / d3 `4b4612c2` / e2 `e4413bae` / e3 `11e9d3b0`；新建零引用属正常）；实验行 9 条 `t309-fsold-{base,base2,c1,c2,c3,c5,d3,e2,e3}`；集合 `t309-fsold89`；182 `/home/ubuntu/scratch-t309/`（`fsold.json` / `packs*.json` / `results.json` / `run2/results.json` / `compare2.txt`）。工具（未提交；本地与 t309 工作树 `scripts/`）：`tmp-t309-fsold.cjs`（三窗基线里找 F 发过信号的票）/ `tmp-t309-packs.cjs` · `-packs2.cjs`（派生对拍包）/ `tmp-t309-coll.cjs`（建集合 + 等同步）/ `tmp-t309-run.cjs`（逐臂「建行即启动」串行驱动，带红线 15 闸门）/ `tmp-t309-compare.cjs`（多份 results + 分组拆解）。

*裁定与落地（2026-12-06，用户「好，基于数据决策，采纳你的建议」）*：**落买入 tick 子句（c1）、窗口维持 1000ms**——主包 F 腿 condition 末尾加 `AND anchorTickIsBuy == 0`，确认窗三键不动（1000ms·1tick·上限 60s）。落地清单（全部纯策略包/文档改动，零引擎代码）：① `scripts/deploy-trading-strategy.cjs` PACK_DEFINITION 的 F 腿（condition + description 追加 T309 说明）；② `scripts/_test_sell_debounce_leg_config.cjs` 主包内容锁 F10b（条件串）+ J1b（列表行 endsWith）同步；③ `docs/当前最优买卖策略.md`（卖腿分布摘要 / §三表格行 / 正文 F 腿描述）；④ CLAUDE.md 卖出体系条的 F 腿条件串与 T309 说明。`_test_sell_gate_layer.cjs` / `_test_signals_leg_lookup.cjs` 里 F 腿是门层/物化的自包含假腿（旧键签名），不锁主包 content，零改动。本地单测全绿（283 / 53 / 193 / 91 / 23）。**部署（2026-12-06，182 t309 工作树 checkout `3ad05e9e` + 闸门 PT138 / FP67 / F 腿新条件断言 + `--commit`）：主包 v102 → v103（id 不变 `479f3109`）**。回读核对：F.cond=`marketCap >= 6 AND fallLegSecAfterEntry >= 5 AND fallLegDepthPctAfterEntry >= 15 AND anchorTickIsBuy == 0`、窗口 1000ms·1tick·上限 60s 不动、18 卖腿 / 22 买腿。**验收：① 定义层——v103 主包与 c1 对拍包 `t309-ab-f-c1`（`606bcc3b`）除 description 外逐字相同（卖 18/18、买 22/22 零差异）=部署上去的内容=测过的内容；② 运行时——以集合 `t309-fsold89` 复跑（实验 `505a0fb3`，主包 v103，完整性三条全 0）对 c1 臂 `28cf0f90` 的差异（88 vs 89 票 / Δ −0.2223 B）来自块时钟缺省翻开（T308 续二，买侧评估时机），非 F 腿——c1 臂跑在旧代码 `af36201b`（块时钟关）、复跑在 `3ad05e9e`（块时钟开）**。

## T308 续 买腿评估时机对齐落地：实盘/虚拟 per-tick 缺省关 + 去抖取 200ms + 回测亚秒块时钟（backtest.blockClock）——去抖参数实测、三窗 A/B、延迟链校正与延迟成本（2026-12-06；代码 `af36201b` / `5ac1c2bb`；主包与注册表零改动）

*用户裁定（2026-12-06，看完 T308 两个虚拟窗口严格 A/B 与真 FA 重放后）*：①「尘门缺省翻开」；②「虚拟/实盘关掉 per-tick 对齐回测，去抖这个机制本来就是针对实盘的实际情况（无法在同 block 中插入交易）去设计的，当然要去抖」；③「根据 bsc 链 block 的速度，我觉得合理的去抖应该是 300ms，实盘/回测都可以采用这个参数，但是这个参数你也可以思考一下，我的想法未必合理」→ 看到「块内散布 p99 约 40~70ms，极端 200~400ms」后改「那如果这样，我觉得可以取 200 ms 好了」→「延迟多久需要在效果上做平衡，延迟太久容易捕捉不到点位」→「所以我建议是 200ms，最多 300ms，只要在绝大多数情况下运行没问题，就可以的」。**定稿：去抖 200ms（default.json 原值未动）。**

*去抖参数实测（`scripts/tmp-debounce-study.cjs`；两个虚拟窗口 95,321 笔 tick + w1102 抽样 63,930 笔）*：

| 量 | 12-05 两窗 | w1102（11 月初） |
|---|---|---|
| BSC 出块间隔 | 450ms（2.221 块/秒，p5~p95 = 449~451ms） | 450ms（2.222） |
| 同票同块多笔 tick 到达散布 | p50 3ms / p95 24 / **p99 71** / max 404ms；>100ms 占 0.4% | p50 2 / p95 15 / **p99 36** / max 202；>100ms 占 0.1% |
| 同票同秒相邻块「上块末笔到达 → 下块首笔到达」 | p5 351 / p50 449ms | p5 377 / p50 450ms |
| 模拟实盘尾随去抖 D=100：块被拆开 / 相邻块被合并 | 0.2% / 0.1% | 0.0% / 0.5% |
| **D=200** | **0.03% / 0.2%** | **0.005% / 0.5%** |
| D=300 | 0.007% / 0.5% | 0.0% / 0.6% |
| D=450 / D=500：相邻块被合并 | 13.6% / 22.1% | 11.1% / 18.9% |

→ 去抖落在（块内到达散布，块间隔）之间时评估单位=一个块；200 与 300 的行为差 <0.6% 的评估次数，**≥450ms 合并率跳到 11%~22%**（别设到块间隔以上）。

*★更正 T308 的延迟数字*：T308 引的「到达延迟 p5 213 / p50 675 / p95 1125ms」= `received_at − block_time`，被整秒 block_time 系统性高估（真实出块时刻在那一秒内）。用亚秒块时钟估出每块真实时刻后（`scripts/tmp-arrival-latency.cjs`）：**collector 首次看到某个块 p5 122 / p50 182 / p90 256 / p95 300 / p99 512ms**（flap p50 181 / p95 287；four.meme p50 197 / p95 503）。实盘反应链（p50）：出块 → +182ms collector 看到 → +200ms 去抖 → 决策（约出块后 382ms；95.1% 的情况此时下一个块还没出）→ 门链处理到虚拟成交 **p50 135~142ms / p90 205~270ms / max 350ms**（前两轮虚拟 46 笔成交实测）→ 发交易再等 1~2 个块上链。**去抖占决策前反应时间的一半以上**，决策时刻卡在下一个块（450ms）出块前夕。

*★延迟成本（现行策略自己的买点；`scripts/tmp-latency-cost.cjs`）*——回测按决策时的价成交，实盘晚 N 个块；若全部仍按 N 块后的价成交，多付的等效成本：

| 晚 N 个块 | 整秒合并臂（383 笔 / 花费 76.6 B） | **按块评估臂（403 笔 / 80.6 B）** | 占按块臂利润（+18.85 B） |
|---|---|---|---|
| 1 块（0.45s） | +0.5144 B（0.67%） | +0.4490 B（0.56%） | 2.4% |
| **2 块（0.90s，实盘典型）** | +0.8199 B（1.07%） | **+0.7396 B（0.92%）** | **3.9%** |
| 3 块（1.35s） | +0.9409 B（1.23%） | +0.8370 B（1.04%） | 4.4% |
| 5 块（2.25s） | +1.3839 B（1.81%） | +1.4085 B（1.75%） | 7.5% |
| 10 块（4.5s） | +1.8095 B（2.36%） | — | ≈9.6% |

N 块内价格有变动的买点只占 17.5%（1 块）~53.8%（10 块），变动者中位 +2.5%~2.8%、均值 +4.4%~+5.9%（右侧长尾：10 块时 17% 已涨 >10%）。**每多等一个块大约吃掉利润的 1.5%~2%（头两个块），第三个块起约 0.5%**；去抖 200 → 100 最多让成交提前一个块，上限价值 ≈ 0.29 B / 三窗（≈1.5% 利润）。⚠回测未建模这段延迟：按块臂的真实预期利润约比回测低 4%（2 个块）。

*★关键事实：回测里去抖参数此前不起作用*：tick.timestamp 是整秒 block_time，同一秒通常 2~3 个块；回测去抖器用它计时，同一秒的 tick「同时」到达、静默凑不满 → 评估单位=一秒，`signalDebounceMs` 在 (0,1000) 内取任何值行为都一样。要让回测真正按 200ms 去抖，须给它亚秒时钟。

*改动一（`af36201b`）*：
- 回测尘 tick 门缺省开（`backtestConfig.dustTickGate !== false`；显式 false 才回旧行为=2026-12-06 之前全部回测基线的口径）。
- 实时/虚拟引擎 per-tick 缺省关（`this._wsConfig.signalGatePerTickEval === true`；2026-11-20~12-05 期间缺省为 true）。启动日志核对锚：`perTick=off`、`事件循环已启动（debounce=200ms maxWait=1000ms`。
- 回测亚秒块时钟 `backtest.blockClock`（**缺省关**；`src/trading-engine/core/block-clock.js`）：给每个块一个亚秒时刻——同块同刻、相邻块间隔=块号差×节拍、整数秒恒等于 block_time（节拍落后于秒边界 → 抬到秒初；越过 → 压到秒末）。**只进买侧**：买评估去抖推进 / FP 重评节拍 / 门层内存拉数 as-of 截窗（`memPullTicksFromIndex` 优先 vt）；卖确认窗 / 止损 / 断流扫描恒用整秒 tickTs。`TickDebouncer.touch` 增第三参 touchTs（virtual 模式计时；real 模式无视）。

*改动二（`5ac1c2bb`）——首版事故*：`af36201b` 用「块号对 block_time 最小二乘」实测块间隔（450.108~450.214ms）。用真实 tick 流核对（`scripts/tmp-bclock-stats.cjs`）发现它被链上偶发停顿（每几分钟一次、一次约 1 秒）撑大：节拍略微超前 → 回钳 4.2%~4.9%，**相邻块时钟间隔被压到最小 225ms（w1003）~352ms**，离 200ms 去抖线太近。BSC 出环节拍本身就是 450.0ms（协议值）：固定 450 在 w1003 / w1102 / 12-05 两窗的真实流上回钳次数全为 0、相邻块间隔恒 ≥ 450ms；停顿由秒边界抬升重新对齐。→ 撤估计器，块间隔=协议节拍 450（实验级 `backtest.blockIntervalMs` 可显式覆盖，非法值构造即抛）+ 节拍校验（回钳占比 > 1% 打 ERROR 留痕，跑批后完整性检查能抓到）。用有偏估计跑出的首批时钟开臂（`4ccb6903` w1102 88 票 +3.5807 B；`7e650770` w1019 中途终止）不作最终数，行保留。

*单测*：`_test_backtest_block_clock`（72 断言：真值表〔秒边界以 block_time 为准 / 单调 / 相邻块间隔 ≥ 块间隔 / 20 块内收敛〕+ ★含停顿真实流〔协议节拍回钳 0、停顿由抬升重新对齐、把流内平均间隔当节拍会被校验拒绝〕+ ★事故现场反证〔sats 形状：时钟关=同秒两块合并评估 2 次（4 笔 / 5 笔）、开=按块评估 3 次（3 / 4 / 5 笔）；去抖 600ms>块间隔跨块合并〕+ 卖侧恒用整秒 + 门层按 vt 截 + ★实盘尾随去抖 vs 回测块时钟合成真值流逐块一致率 98.8% 且旧行为显著更低 + 源码锁）；`_test_backtest_dust_tick_gate` 32 → 36（缺省开）。16 个突变全部被断言抓住。全量 337 个零 DB 单测对纯净 main：只在改动后失败的 0 个（既有失败 45 个不变，`replay_yield` 由败转过）。

*三窗 A/B（固定 450 节拍 @ `5ac1c2bb`；基线=尘门开臂 `3b014b5e` / `278a626e` / `da2af155`；时钟开臂 `73aa4d3b` / `8db49e5a` / `952e2b37`；五条完整性三条全 0；固定 450 在 164 万笔 tick / 64 万个块上回钳 0 次）*：

| 窗 | 时钟关（整秒合并=旧回测形态） | 时钟开（按块评估=实盘去抖形态） | Δ |
|---|---|---|---|
| w1003 | 153 票 / 89 胜 / +11.1729 B / 32.29% | 165 票 / 95 胜 / +11.1236 B / 29.90% | +12 票 / −0.0494 B / −2.39pt |
| w1019 | 89 票 / 50 胜 / +4.4849 B / 21.36% | 90 票 / 51 胜 / +4.1454 B / 19.55% | +1 票 / −0.3395 B / −1.80pt |
| w1102 | 85 票 / 49 胜 / +3.5264 B / 16.79% | 88 票 / 51 胜 / +3.5807 B / 16.13% | +3 票 / +0.0543 B / −0.66pt |
| **合计** | 327 票 / 188 胜 / **+19.1842 B / ROI 25.04%** | 343 票 / 197 胜 / **+18.8497 B / ROI 23.39%** | +16 票 / +9 胜 / **−0.3346 B / −1.66pt** |

- 构成：成交票集合 仅时钟关 3 张（+0.3177 B：テスラSI能飞 `0x8e5da4b2` 回补 +0.3387 / PCAT `0x226e8d75` +0.0105 / 黄金银行 `0xeeca6f7d` −0.0315）、仅时钟开 19 张（+0.0300 B：9 盈 10 亏）；两臂都成交但盈亏不同 52 张合计 −0.0469 B（ShindeN' `0x0fafae23` +0.2184 → −0.0606 一张占 −0.2790，其余 51 张合计 +0.23）。买信号 12,369 → 12,112、成交 383 → 403。按类型：做市节奏臂 17 → 20 票但单回合票盈亏 +2.6588 → +2.1344 B（对评估时机最敏感——捆绑块节拍）。
- **回归检查**：新代码 + 时钟关 ≡ 旧臂（w1102：3,256 条信号行 + 218 笔成交逐位相同；`af36201b` 与 `5ac1c2bb` 各验一次）。
- 虚拟 B 窗（第二轮虚拟 `560d4528` 的窗口）：时钟关 5 票 +0.2529 B → 时钟开 4 票 +0.2802 B；回测与虚拟的买信号同事刻对齐 79.5% → 84.5%；Jimmy 首个信号与虚拟一致（P1 unfired 被 `holder_quiet_unload` 拒）。⚠两轮旧虚拟都是 per-tick 开，不能直接验证对齐——见下。

*第三轮虚拟实验 `3dfb2b86-8db6-44ab-8815-dfec206ad2df`*（`虚拟-both-主包v102-PT138-去抖200ms-perTick关`）：2026-12-06 05:10Z 从 182 主树 `af36201b` 起跑，**第一个与回测同一评估形态的虚拟实验**；配置继承第二轮 `560d4528`（12-05 14:27Z ~ 12-06 05:09Z 跑 14h42m，`kill -INT` 优雅停止，7 票 8 回合全平 +0.4421 B，行保留）。跑出成交后做「同窗回测（blockClock=true）vs 虚拟」对拍才是对齐是否成立的真正验证。

*⚠运行中暴露的实盘缺口（未改，待裁定）*：12-06 05:30 / 05:38 / 05:58Z Supabase 三次抖动（各 10~13 秒；前一日两次）。引擎 fail-safe：手工交易锁刷新保留旧镜像（121 条 ERROR）、事件写入进重试队列（第一次抖动进队列的 6 条核对全部补写成功）；**但抖动窗口内创建的 7 张票（第一次 4 张 `0x4415990494…` / `0xa6d2bc9755…` / `0x324b54213d…` / `0xbce9956205…`，第二次 3 张）被 `_handleNewToken` 在 `saveToken` 失败后直接放弃——永久不监控、不交易**（第一轮虚拟 12-05 的两次故障同样丢 2 张）。实盘开启前建议修：新票先进因子/入池，落库改异步重试。

*待用户裁定*：(a) `backtest.blockClock` 缺省是否翻开（= 回测采用实盘的去抖评估形态；代价=三窗 −0.33 B / ROI −1.66pt，存量「整秒合并」基线成为历史口径）；(b) 抖动丢票缺口是否修；(c) 回测是否加「成交延迟 N 个块」的可配建模（量化实盘预期：2 个块 ≈ 吃掉 4% 利润）。

*工具（未提交；182 主树 scripts/）*：`tmp-debounce-study.cjs`（去抖参数实测）、`tmp-arrival-latency.cjs`（真实到达延迟）、`tmp-latency-cost.cjs`（延迟成本）、`tmp-bclock-stats.cjs`（真实流上的块时钟间隔分布）、`tmp-bclock-ab-exp.cjs` / `tmp-bclock-ab-run.sh`、`tmp-bt-identical.cjs`（两条回测逐位对比）。

## T308 续二 回测亚秒块时钟缺省翻开 + 效率受控计时 + 对齐首次实证（2026-12-06；代码 `b7aa77a4`；主包与注册表零改动）

*用户裁定（2026-12-06，看完 T308 续的三窗 A/B）*：① 「翻开（但是看一下效率方面的代价，如果让回测变慢太多，再议）」→「效率测试，两个窗测试一下足够了」；② 抖动丢票缺口「先不搞了」；③ 回测成交延迟建模「也先不搞，会导致机制变复杂，最终效果直接参考实盘即可」。**②③ 不落码、留档，不再主动提。**

*效率受控计时（182，背靠背、同机同缓存、期间不跑别的分析脚本；六条臂的结果与源实验逐位相同；`scripts/tmp-bclock-perf-exp.cjs`）*：

| 窗 | 时钟关（整秒合并） | 时钟开（按块评估） | 代价 |
|---|---|---|---|
| w1102 第一轮 | 回放 146.7s / 整条 231s / 评估 199,331 次 | 回放 156.8s / 整条 241s / 评估 226,375 次 | 回放 +6.9% / 整条 +4.3% / 评估 +13.6% |
| w1102 第二轮（顺序调换） | 回放 151.4s / 整条 241s | 回放 160.0s / 整条 251s | 回放 +5.7% / 整条 +4.2% |
| w1003 | 回放 343.3s / 整条 457s / 评估 390,587 次 | 回放 397.4s / 整条 512s / 评估 461,262 次 | 回放 +15.8% / 整条 +12.0% / 评估 +18.1% |

回放时间八成以上在「去抖到期后的买评估」段（advance：w1102 116.6 → 126.5s、w1003 272.2 → 320.1s），代价与多出的评估次数成正比——按块评估的次数就是比整秒合并多 11%~18%。**结论：回放耗时 +6%~16%、整条回测用时 +4%~12%，最忙的窗绝对值多约 55 秒，不属「变慢太多」→ 按裁定翻开。**（T308 续里从旧日志估的 +18%~24% 偏高：当时有别的分析脚本在抢资源。）

*改动（`b7aa77a4`）*：`BacktestEngine` `this._blockClockOn = backtestConfig.blockClock !== false`（显式 `backtest.blockClock=false` 才回旧行为=整秒合并评估=2026-12-06 之前全部回测基线的口径）；启动日志标明「已启用（缺省）」/「关」。**存量回测实验行没有该键——重跑或克隆后即按块评估**（已落库的结果不变）。单测 `_test_backtest_block_clock` 72 → 76（开关形状锁改 `!== false`；对构造器真实表达式求值：缺省 → 开 / 显式 false → 关 / 显式 true → 开；突变「缺省翻回关」被抓住）；相关 16 组零 DB 单测通过。

*★现行三窗基线（按块评估形态 = 实盘同一评估形态，代码 `5ac1c2bb`/`b7aa77a4`，主包 v102 / PT138，尘门开）*：w1003 `73aa4d3b`（165 票 +11.1236 B）/ w1019 `8db49e5a`（90 票 +4.1454 B）/ w1102 `952e2b37`（88 票 +3.5807 B）= **343 票 197 胜 +18.8497 B / ROI 23.39%**。整秒合并形态（`3b014b5e` / `278a626e` / `da2af155` = 327 票 +19.1842 B / ROI 25.04%）自本案起为历史口径；回归锚：新代码 + `blockClock=false` ≡ 旧臂（w1102 `7282ab7d` vs `da2af155` 逐位相同）。

*★对齐首次实证（第三轮虚拟 `3dfb2b86-8db6-44ab-8815-dfec206ad2df` vs 同窗回测；窗口 2026-12-06 05:10:27 ~ 06:56:00Z；回测 `valign3-按块评估-w3a` = `bf40b48c`〔新缺省〕与 `valign3-整秒合并-w3a` = `8c5ca534`〔`blockClock:false`，对照〕；`scripts/tmp-valign-exp.cjs`）*：

| | 虚拟（per-tick 关 + 去抖 200ms） | 回测·按块评估（新缺省） | 回测·整秒合并（对照） |
|---|---|---|---|
| 成交 | 2 票 3 回合 +0.0423 B | **2 票 +0.0423 B**（Jaccard 100%，盈亏差 0.0000 B） | 2 票 +0.0423 B |
| 逐票 | Pepepedia `0x16c8fab37bde7c7b991d202f481149b93b257777` 两回合 +0.0059（06:12:14 买 / 06:13:23 卖 / 06:17:41 回补买 / 06:19:09 卖）；金铲子 `0xc7a4740ccdab52b70d4e4ce7331292c99a5d7777` +0.0364（06:25:38 买 / 06:28:32 卖） | 买入同秒同类型（steady_trend_climb）、卖出同秒同腿（断流止损）、盈亏逐位相同 | 同左 |
| 买信号对齐（同票 ±3s） | 43 条 | 42 / 43（97.7%），类型一致 97.6%，结论一致 95.2% | 42 / 43 |
| fire 因子表逐键相等（同事刻信号） | — | 全部键 94.2%；计数类核心键 98.6% | 91.7%；98.5% |

对照前两轮（per-tick 开）虚拟的同一张表：信号对齐 78%~85%、因子表全部键相等 78%~85%、计数类核心键 49%~71%——**关掉 per-tick 后钱包段滞后造成的因子差异基本消失**（评估在末笔 tick 之后 200ms 才做，sender 解析通常已完成）。残余 3 条信号：OM `0xa910a64cf13f016825ddc5b598097696a18c7777`（两边都被门拒，拒因不同：`crash_numeric` vs `malicious_dump`）；PeiPei `0xa771d75dfc1276ca1ca5c07437c64288692b7777` 05:23:01（同一秒两个块各一笔卖单，到达 05:23:01.306 / .762——回测按块评估在块 `137706224` 那笔上判 normal 丢弃；虚拟 200ms 后评估、该笔的 wallet 段尚未补喂〔`trades=33 < tc=34`〕判 unfired 被 `tail_dip_knife` 拒；两边都不买）；PeiPei 05:24:06（虚拟有信号、回测无同时刻信号）。⚠样本只有 2 票 3 回合、且这两张都不是开盘捆绑簇形状（本窗整秒合并臂同样对上）——**对齐是否在捆绑簇上成立，要等虚拟攒出这类成交再看**。⚠「卖出序列完全相同」统计恒为 0 是两引擎信号行的腿名字段不同（虚拟记 `P0`、回测记腿全名），时刻与盈亏实际一致。

*留档（不落码）*：抖动丢票缺口——Supabase 抖动窗口内出生的新票被 `_handleNewToken` 在 `saveToken` 失败后永久放弃（12-05~12-06 五次抖动共丢 9 张，详 T308 续）；回测成交延迟建模——现行回测按决策时的价成交，实盘晚约 2 个块 ≈ 多付 0.74 B / 三窗（≈利润的 3.9%，详 T308 续延迟成本表），以实盘效果为准。

*新增实验行（均留档）*：计时臂 `perf-off-w1102-a` `a31401fd` / `perf-on-w1102-a` `65e68df7` / `perf-on-w1102-b` `03c8fa56` / `perf-off-w1102-b` `3a13e579` / `perf-off-w1003` `0274a539` / `perf-on-w1003` `42594cb3`；对齐臂 `bf40b48c` / `8c5ca534`。工具（未提交；182 主树 scripts/）：`tmp-bclock-perf-exp.cjs`、`tmp-valign-exp.cjs`、`tmp-bclock-ab-run.sh`（开关判式已随 `b7aa77a4` 更新）。

## T288 续 捆绑拉盘离场腿超高市值豁免（2026-12-07 用户裁定「entryBundleBuyClusters >= 2 AND entryBundlePairGapSec <= 30 豁免超高市值」；主包 version+1，纯策略包改动零代码）

*裁定与理由*：T280g/T288 的 bundlePumpExit 腿在「入场后 ≥2 个近邻捆绑拉盘簇（间距 ≤30s）」上无条件立即全清。但到超高市值（marketCap >= 27 = SPT2 ultra_cap 线、基本确认金狗）这一步的票，两次近邻捆绑簇更可能是鲸鱼正常扫货而非作弊，无条件全清会把已确认金狗卖飞 → 条件加 `AND (marketCap < 27 OR marketCap IS NULL)`：marketCap >= 27 不触发；市值不可得（marketCap=0 或 null）照触发 fail-open——bundlePumpExit 是作弊检测离场腿，宁抓不纵（不可因市值未知漏抓）。

*改动（零代码）*：`scripts/deploy-trading-strategy.cjs` bundlePumpExit 腿 condition + description 加注（阈值 27 硬编码在腿条件里，与 T278 地板臂 `marketCap < 6` 同款，改线=改包）。单测 `_test_t280g_bundle_pump_exit.cjs`：新增 B8b 超高市值豁免真值表（恰线 27 / 远超高 100 → 不触发；26.99 / 0 / null → 触发）；夹具 totalSupply 1e9→1e7（price 1e-6 下 marketCap 1000→10，落回非豁免域，既有 fire 真值表零牵动）。

*验证*：T280g/T288 单测 34 通过；卖腿去抖 283 / 信号页腿查询 53 / 策略包 91 / 断流卖腿 134 全绿；部署脚本 dry-run validatePack 通过。**已部署 182（v103 → v104）；用户裁定不需要回测（2026-12-07「直接改了就行」）。**

## T310 回补腿「防接盘」门槛加小盘子豁免臂（2026-12-07 用户裁定「tokenAgeSec 不合适，限制交易总额/交易总数上限更好」→ 标定后裁定「保留年龄 + 小盘子豁免」；主包 v104 → v105，纯策略包改动零代码）

*案源*：P0 对比回测 e539b9db 票 CZ人生 0xb08c82…7777——断流止损卖出时 tokenAgeSec=2763s（46min），但全史仅 35 笔 / 3.16 BNB（冷寂坑），被三条回补腿的 `tokenAgeSec <= 1200` 门槛误判「生命周期后期」，卖出后一路 +956% 未买回。

*裁定与理由*：三条回补腿（P21 再点火 stall_reignition / P22 下跌回补 downtrend_recovery / P23 断流回补 stall_recovery）末尾的「防接盘」门槛 `tokenAgeSec >= 15 AND tokenAgeSec <= 1200`，本意是 T279「区分冷寂后再次启动 vs 活跃度变低」。tokenAgeSec（时间）不是好代理：46 分钟却只成交 3.16 B 的冷寂坑，生命周期远没到「后期」。用户先提「改用交易总额/交易总数上限」；标定三窗基线 353 个断流/下跌止损离场事件后发现 **lifetimeTradeVolumeBnb 维度也无区分度**——「被 age 挡掉、卖出后涨≥10%」的 11 张（该回补）vol 中位 12.3 B 反而高于「卖对」的 24 张（6.6 B）：「卖出后还能恢复上涨」的票多半是流动性好的大盘子，交易额大 ≠ 接盘风险高。故不替换、保留年龄上限 + 给小盘子加 OR 豁免臂：`tokenAgeSec >= 15 AND (tokenAgeSec <= 1200 OR lifetimeTradeVolumeBnb <= 10)`。

*线值 10 B*：覆盖 CZ人生（3.16 B）+ 组2 冷寂坑 5/11 张（厉娜 2.9 / 全球冰封 4.4 / 牛屁 4.77 / mini-drama 5.7 / 哭泣奶龙 6.3，卖出后 +10%~+103%）；vol 10~16 的（野猪ins 12.3 / YIHECOIN 12.6 / 大芒果 16.3）已不算「冷寂」，仍被年龄拦住。

*改动（零代码）*：`scripts/deploy-trading-strategy.cjs` 三条回补腿 condition 末尾 `tokenAgeSec <= 1200` → `(tokenAgeSec <= 1200 OR lifetimeTradeVolumeBnb <= 10)` + description 追加 T310 + ENTRY_DESC 追加。preFilter 影响：OR 臂含非 age 比较 → `extractBuyRangeFromCondition` 该 OR 返回 null，age 区间上界变 ∞（下界 15s 保留，红线 14 满足——只放宽不拉低下界）。

*验证*：部署脚本 dry-run validatePack 通过；w1003 单窗对拍（v102 基线 `73aa4d3b` vs v105 新实验 `2323b170`）：回补腿新增 4 回合（태강 −0.012 / 哭泣奶龙 +0.018 / 치즈볼 +0.043 / 牛屁 +0.074）净 +0.12 B（3 正 1 微负，其中哭泣奶龙/牛屁=标定预测的冷寂坑）；整体 −1.0584 B 逐票归因=发行价 P₀ 锚重构（`51e2a01b` 等，`b7aa77a4→6284ea15` 引擎改动）致下雨了/锦宝 等首回合 `currentVsLaunchPct` 判定翻转，**与 T310 无关**（回补腿改动纯策略包、零引擎代码，且不依赖发行价锚）。用户裁定「直接落定，不用再做同一代码 v104 vs v105 对拍」。**已部署 182（v104 → v105）**。

## T311 集中度/静默卸货族流通量门槛（2026-12-07 用户裁定「流通量小但是持仓集中，这并非是坏事」；FP67 → FP68，纯因子门代码改动零策略包）

*案源*：P0 对比回测 e539b9db 票 0x813b9c936c55f080500f4107d74a632679667777——统一门层被 `bundle_extreme`（bundleClusterHoldCircPct 84.8% ≥ 70）与 `holder_quiet_unload`（top5 60s 卖 0.2703 B ∈[0.1,0.3) ∧ ath<80）双拦。但这是**庄扫筹后拉盘**：一生买入仅 1.35 B / 流通 ~0.75 B / 4 个 holder（极薄票）——08:07:02 同块 4 钱包各 0.2229 B（=0.89 B 捆绑）→ trim 0.27 B（≈流通 36%，实为庄 trim 三成非抽血）→ 继续加仓 → 最后 **12.5×**。fire 时刻 `bundleClusterSize=0`（近窗无活跃捆绑簇）——84.8% 是「全史最大块买家当前持仓 ÷ 流通」在小分母上的比例饱和，非团伙坐庄。

*裁定与理由*：「流通量小但是持仓集中」是薄票的天然形状（谁买谁就是高占比），不是「庄坐庄待砸」的证据；薄票 top5 大比例出货是跟进的散户离场，非庄家抽血。故给两条集中度/静默卸货臂加**流通量门槛**：`lifetimeBuyVolumeBnb >= 10`（一生累计买入 BNB，fire 因子表透传零取数）才拦。与 T310 的「小盘子豁免」（`lifetimeTradeVolumeBnb <= 10`）是同一「10 B 小盘」量级线、方向相反（本臂=小盘不拦；T310=小盘豁免回补）。

*改动（`factor-pre-buy-check.js`）*：新纯函数 `concentrationMeaningful(factors)`（lifetimeBuyVolumeBnb ≥ CONCENTRATION_MIN_LIFETIME_BUY_BNB=10；null/非数 fail-open 不拦）；`armBundleExtreme` 与 `armHolderQuietUnload` 各加该门槛（后者加第二参 `factors`，调用点透传 `opts.trendFactors`）；两门行 value/line 加「流通买」展示。`FACTOR_PREBUY_VERSION` FP67 → FP68。**线值 10=初始值待校准**（须 182 扫「薄票误杀面 vs T256/T194 保护面」后定线）。

*验证*：单测 `_test_factor_prebuy_check.cjs` 366 通过（Y10 流通量边界 + Y+ bundle_extreme 事故现场反证：84.8%/1.35B 不拦、9.99 不拦、10 拦、null fail-open）；相关 arm 单测全绿（gate_layer 131 / fp_arm_add_mix 59 / wash_wallet_arm 24 / tiny_buy_crowd 38 / dust_padded_crowd 40 / smart_money_trend_climb 31 / bundle_cluster_factors 92）；版本钉 FP67→FP68 同步 14 处。

---

## T313 做市币识别·新旧形态差异分析：现行判据在新数据区休眠（83 小时命中 8 只、做市标签金狗 0 认出），不符在三层——强度与时间尺度、捆绑块从 3 钱包变 2 钱包、早熟窗与首块占比；调整方案 = 识别层换「同块双钱包占比」+ 买点过滤层重标定 + 新立「控盘持有型」（2026-12-08 用户指令「当前的做市币识别策略，来自于一个多月之前的数据，跟当前的做市币形态已经有一定的不符合，但是到底哪里不符合，请深入研究……最终形成差异分析的结论以及如何进行策略调整的方案」；**只读研究零改动——未改任何代码 / 包 / 注册表，未跑引擎对拍**；金狗台账 JG-50；全档 `docs/做市币识别-新旧形态差异分析与调整方案.md`；T312 = dev_unwound 留存比改 U 型，提交 `e34acace`，台账未单列）

*案源*：`docs/近期新一轮金狗集合-Review结论.md` §四待验证 #2——近期新一轮金狗集合 `afd3c34f` 68 张里备注含「做市」的 29 张，做市臂 0 买入；用户 PQSP `0x20701984…7777` 备注「这个跟之前的做市代币有较大差异，可能需要调整识别策略」。

*数据与口径*：代码 `55f17722`（主包 v105 / PT138）。新数据区 = `wss_price_ticks` 12-05 03:19 ~ 12-08 14:49（约 83 小时）全量 503,380 笔 / 25,236 个有成交的 token，其中 ≥8 笔的活跃票 3,853 个；旧对照 = 仍在库的 Case 集合 `a8414632`（做市痕迹 23 张正样本）/ `42c55a58`（w1003 窗 T240 做市腿 fire 集 433 张）。重放与回测同取数路径（`processTick → buildFactorMap`，按块评估，尘门 0.001）；现行判据拆 20 个原子子句，合取与注册表全文 40 万组随机输入暴力等价对锁；历史版本判据（PT48 ~ PT137）从 git 历史逐版提取（重放核带其中 12 版全文）。金狗 = ticks 自算最高涨幅 ≥500%（新数据区 115 只；`token_profiles` 口径 66 只）。对拍锚：现行判据 w1 窗重放命中 3 只 = 基线 `a086efe1` 做市类型 3 条买信号（全部成交）逐只相同。

*结论一：现行判据在新数据区休眠*。83 小时命中 8 只（约 2.3 只/天），1 只后来 +1147%，其余 7 只峰值 +106% ~ +293%、30 分钟时 6 只距峰 −54% ~ −68%。w1 `a086efe1` 做市 3 回合 1 胜 +0.0201 B（ROI +3.35%）、w2 `6900e5f5` 0 回合、68 票集合回测 `a890427c` 0 回合；对照老三窗 17 回合 +2.6588 B / ROI 78%（T304）。首中后 30 分钟静态结局：新中位 +12% / 25% 再涨 ≥50%，老 w1003 fire 集中位 +88% / 50%。

*结论二：逐版漏斗（标签票被该版认出的张数，旧做市 23 / 新做市标签 29）*：T240 终版 PT69 2 / 0 → 节奏四键 PT118 22 / 22 → T298 识别 PT126 23 / **11** → 价格带 PT128 22 / 11 → 首块占比 PT133 10 / 5 → 早熟窗等 PT134 3 / 0 → dev 子句（现行）1 / 0。**现行判据在老正样本上也只认 1 张**——它从设计上是老形态上的高精度买点，不是做市币识别器（类型 policy 全豁免，判据是唯一防线，PT127 起每轮都在往严里加买点条件）。

*结论三：逐票归因（29 张）*：节奏键（`tradesPerSecSinceLaunch >= 1.5 ∧ blockGapLe1Pct16 >= 85`）全程不成立 7 张；识别层 11 张（`bundleBlockDensityPct` 全程 <50 6 张、近期块间隔与密度不同时成立 4 张、成交额与节奏键时间错位 1 张）；`firstBlockBuyShare < 0.25` 6 张；早熟窗 / famous 子句 5 张；认出 0 张。老 23 张：首块占比 10 张、PT134 过滤 7 张、dev 子句 2 张、节奏键 1 张、价格上限 1 张、同块双钱包占比 1 张、认出 1 张。

*结论四：三层错位（中位数，老做市 23 对 新做市标签 29）*：
- **强度与时间尺度**：10 秒 50 笔 / 13 个买入块 / 29 个买家 / 9.8 BNB / +188% 对 14 笔 / 5 块 / 12 个买家 / 2.8 BNB / +75%；30 秒 +598% 对 +104%；60 秒 +842% 对 +155%；到 +500% 用时 20 秒对 181 秒；生命 26 秒（已毕业）对 17 分钟。子句首真年龄：捆绑密度 3 秒对 9 秒（新 11 张从未成立）、块数 ≥8 5 秒对 12 秒、价格 +80% 2 秒对 8 秒；早熟窗有效期中位 13 秒对 32 秒。
- **捆绑结构**：首 10 秒买入块按钱包数（1 / 2 / ≥3）= 老 34% / 16% / 49%，新 46% / 19% / 35%——新形态是「同块 2 个钱包、金额相等」的钱包对（狼笑了 `0x74acbcce…7777` 第 1 秒三钱包各 0.1935 B、第 4 秒 `0x935aa1…`+`0xa3a117…` 各 0.4344 B；同一对钱包在 PQSP `0x20701984…7777` 第 8 秒各买 0.4356 B）。节奏人群同口径对比（新 445 只 / 旧 425 只）：T298 识别层金狗召回旧 **91%** 对新 **41%**；节奏核成立期间「同块 ≥2 钱包块的 BNB 占比」最大值中位 83 对 86 没变，变的是 ≥3 钱包块的密度（70 对 47.5）。
- **买点过滤层**：各形状条件在新形态上 9 ~ 45 秒才成立，早熟窗 32 秒就关；`firstBlockBuyShare < 0.25` 要等后续买入稀释首块才成立（老 18 秒 / 新 16 ~ 45 秒），单独丢了老 10 张、新 6 张。

*结论五：新形态的可量化指纹*（现行判据里都没有）：
- **控盘持有（上涨后不砸）**：距峰值回撤 60 秒 / 5 分钟 / 30 分钟——新做市标签 −6.4% / −5.1% / 0，没涨起来的票 −11.6% / −28.3% / −38.5%，作弊类 −13.1% / −34.1% / −51.4%；5 分钟卖买比 0.63 对 0.84。
- **多钱包协同买入前移**：前 60 秒「等额钱包对」买入块数 0 / 1~2 / 3~5 / 6~9 / 10~14 / ≥15 的金狗率 1.6% / 2.9% / 9.6% / 5.4% / 30% / 47%（3,611 只票，金狗 115）。漫游 bot（3.5 天买 ≥60 个 token 的 392 个钱包）在做市票与没涨起来的票里买入额占比中位 30% 对 39%——是跟随者，不区分金狗。
- **dev 自买**：老做市痕迹 26 张里 19 张（73%）dev 自买 ≥7.5%（12 张 ≥15%）——dev 自买就是做市库存；现行 dev 子句永久排除老 13 / 新 5 张正样本；新数据金狗率随自买比例呈 U 型（<1% 5.6% / 1~5% 3.1% / 5~7.5% 2.1% / 7.5~15% 2.5% / ≥15% 5.2%），T312 已把 steady / 弱庄的臂改 U 型，做市判据这条子句仍是单边。
- **四类**：① 密集捆绑型 12 张（节奏 3 秒即出现）/ ② 前疏后密型 9 张（节奏中位 48 秒才出现，「前期空比较多，后期形态才显著」）/ ③ 全程稀疏台阶型 10 张（표표 `0xc71697ea…7777`、GCC `0x21957451…7777`、NATIVE `0xfb637553…7777` 等）/ ④ 长沉寂后点火 2 张（QRA `0xb3df8ef1…7777` 沉寂 9.3 小时）。①② 与老做市同类只是线值与时间窗对不上，③④ 是另一种形状。

*方案（均未落地，等用户裁定；每步一个引擎对拍臂）*：
- **A 识别层换口径**：判据去掉 `bundleBlockDensityPct >= 55`，由已有的 `bundle2WalletBnbSharePct >= 60` 承担捆绑结构（P20 腿同文）。节奏人群内金狗召回：新 41% → 76%（再加价格带 / 块数跨度 → 71% / 67%，金狗率 22% / 24%），旧 91% → 96%（91% / 87%）。全量新数据区只删密度子句：候选 36 → 134 只，涨过 +500% 的 9 → 32 只；首中 30 秒 +143%；首中后 30 分钟静态中位 +32% 对现行 +21%。
- **B 买点过滤层重标定**：早熟窗叠在换口径识别层上新 160 / 39 金狗 → 99 / 19（金狗率 24% → 19%）、旧 232 / 41 → 157 / 25（18% → 16%）——两个时代都只削召回不提纯，方向是改成相对窗口；首块占比不宜作识别条件；famous / 集中度逐条对拍；dev 子句与 T312 对齐。粗静态「首中即买 + 固定止盈止损」在各版本上期望都接近 0（均值 −6% ~ +7%），候选面扩大约 3.7 倍后不能直接全买，A 必须接 B。
- **C 新立「控盘持有型」类型**：新数据区 115 只金狗里节奏识别（换口径）覆盖 40 只（35%），持有型识别覆盖 101 只（88%），并集 108 只（94%），现行 1 只；43% 的新金狗是不在节奏人群里的持有型。识别底座草稿（FA 现有键）`tokenAgeSec >= 60 AND athVsFloorPct >= 100 AND mcapFromPeakPct <= 15 AND currentVsFloorPct >= 60 AND anchorTickIsBuy == 1`：468 只（约 135 只/天）、金狗率 22%、做市标签 26/29、首中 103 秒 +109%、30 分钟静态中位 +32%——只适合做类型底座，买点（浅回调再启动）需引擎对拍配真实卖腿；需新 FA 键 `secSinceAth` / `multiWalletBlockCount60s` / `eqPairBlockCount60s`（先做观察键）；policy 不能全豁；断流止损 55 秒对稀疏持有期过早（用户 CZ人生「断流卖出有点早了」）。

*边界*：新数据只有 3.5 天，29 张是目测标签带选择偏置，金狗率不能外推为实盘胜率；旧对照 w1003 fire 集带 T240 腿深坑 / 价格域偏置；静态前向不建模触发预算 / 去抖 / 卖腿 / 门链，方案效果一律以引擎对拍为准。

*工具（`scripts/mm-shape-study/`，除 `dump.cjs` 外零 DB 零网络；快照在 `logs/mmstudy-data/` 不进 git，182 副本 `/home/ubuntu/mmstudy-data/`，工作树 `/home/ubuntu/richer-js-mmstudy`）*：`dump.cjs`（182 拉快照）/ `lib.cjs` / `replay-lib.cjs`（重放核 + 版本判据 + 原子子句对锁 + 研究变体）/ `labels-replay.cjs` / `universe-replay.cjs` / `shape.cjs` / `snap.cjs` / `hold-replay.cjs` / `view.cjs` / `bucket.cjs` / `t01` ~ `t18`（各表）。

**T313 续 A 臂对拍：金狗集合召回门 + 两个 36h 窗（2026-12-08 用户裁定「A 先试试，先通过金狗集合测试吧，确认召回率尚可，然后再去 12-05 11:19 ~ 12-06 23:19、12-06 23:19 ~ 12-08 11:19 两个窗测试」；对拍工作树 `/home/ubuntu/richer-js-t313a` @ `47183b36` + 注册表临时补丁，主包 / origin 零改动）**

*怎么落的*：「A = 识别层换口径」两种读法各一臂。**A0**（字面最小改动）= 现行判据只删 `bundleBlockDensityPct >= 55`；**A2**（识别层整体换口径）= `tokenAgeSec >= 3 AND actTotalBnb >= 2.5 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 AND bundle2WalletBnbSharePct >= 60 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600 AND tradedBlkCount >= 8 AND minMaxBlockSpan >= 8`。对拍包 `t313-a0-mm-nodensity`（`381785d6`）/ `t313-a2-mm-swap`（`80ee8e62`）= 主包 v105 整包克隆、只把 P20 腿 condition 换成同一份注册表判据（两层同文，回读断言）；实验行=克隆基线只换包。四次回测完整性三条全 0、逐票与引擎官方对账通过。

*金狗集合 68 票（召回门）*：基线 `a890427c` 做市类型 0/68、8 票 +1.8724 B；**A0 `1d994164` 做市类型 2/68（做市标签 1/29）、10 票 +2.0060 B——过不了门**（重放预告 2/68 与引擎一致；早熟窗、首块占比仍在挡），不进窗口；**A2 `5ca952eb` 做市类型 25/68（做市标签 21/29）、33 票 24 胜 +4.9111 B；做市回合 25 个 17 胜 +3.1388 B / ROI 62.78%——过门**。按形态类召回：① 密集捆绑 12/12、② 前疏后密 8/9、③ 全程稀疏台阶 1/7、④ 长沉寂 0/1。重放预估 27、引擎 25：领头羊 `0x0eb0bd2c…7777` 重放 149 秒成立但持续上涨腿 61 秒已先买；PQSB `0x796c6acc…7777` 做市信号被塞单门拦（同块等额 10 钱包）。

*两个 36h 窗（A2 整包对同代码基线）*：w1 基线 `a086efe1` 71 票 27 胜 +1.0138 B（5.57%）→ A2 `507b87ae` **147 票 46 胜 −0.2510 B（−0.71%）**；w2 基线 `6900e5f5` 57 票 22 胜 +1.8347 B（12.74%）→ A2 `e45d8e90` **126 票 41 胜 +2.4440 B（8.49%）**。两窗合计 128 票 +2.8485 B → 273 票 +2.1930 B（Δ −0.6555 B）；做市回合 153 个 / 38 胜 / **−0.5300 B（ROI −1.73%）**：w1 84 回合 20 胜 −1.1526 B、w2 69 回合 18 胜 +0.6225 B。**召回上去了**：窗内金狗（快照最高涨幅 ≥500%）买到数 w1 5 → 25/61（做市类型 20）、w2 4 → 19/48（做市类型 15），合计 9 → 44/109；基线原有 128 票一张没少。**PnL 没上去**：做市回合里金狗 35 个 23 胜 +3.8252 B，非金狗 118 个 16 胜 −4.3552 B。w1 有 6 张票首买类型/时刻变了（−0.16 B）、下跌回补多 15 回合 −0.25 B；w2 其它类型逐票不变。漏掉的金狗约七成是「全程无密集节奏」（w1 22/36、w2 19/29）——识别层调不到，归方案 C。

*旧过滤子句在 153 个做市买点上的静态切分（只定方向）*：`firstBlockBuyShare < 0.25` 真 69 票 18 胜（金狗 18）**+0.5527 B** / 假 84 票 20 胜（金狗 17）−1.0828 B，两窗同向——最值得先加回；top1/top2 假侧 20 票 3 胜 −0.4065 B、famous 双占比假侧 24 票 4 胜 −0.1653 B、dev 放行臂假侧 52 票 11 胜 −0.0980 B（小幅有用）；**早熟窗（假侧 65 票 16 胜 +0.4483 B）、庄无钱门（假侧 32 票 +0.3470 B）、famous 参与或低价（假侧 45 票 +0.6054 B）三条反向**——砍掉的是赚钱的那一半。买点价格 80~100% 的 48 票（金狗 7）−1.0635 B 最差、150~300% 的 47 票（金狗 13）+0.3681 B。因子门层现成臂分不开（`rise_leg_too_short` 命中 153/153、`crowd_buy_in` 152/153）。

*处置*：A2 召回成立但不能直接用；主包未动。**待用户点名**：B1 = A2 加回首块占比（⚠触发条件会推迟买点，引擎结果 ≠ 静态切分）/ B2 = A2 价格下界 80 → 150（非单调条件，须引擎验证）/ top1·top2 与 famous 双占比可作第二条；早熟窗、庄无钱门、famous 参与或低价不建议原样加回。工具 `scripts/tmp-t313-*` + `scripts/mm-shape-study/t19`~`t22`；全档 `docs/做市币识别-新旧形态差异分析与调整方案.md` §六。

## T314 信号页价格图「X 轴/市值轴异常」：展示窗口与 ticks 基数错位——窗口落在已加载页之外时自动按窗口时间范围区间补拉，时间标注窗与三图 X 轴同源于展示窗口（2026-12-08 用户 review 金狗集合 afd3c34f 时报「X 轴市值异常 / X 轴显示异常」；纯前端展示层改动，零策略包零引擎零 DB）

*案源*：金狗集合「近期新一轮金狗」`afd3c34f-19d7-431a-a13f-19d94f9aab0c`（68 票）回测 `a890427c`（主包 v105）信号页，四张票的「Tick 交易散点图与交易信号」异常：逆袭羊 `0x8dc53d52c37818ef867cc98a97a7ec44eac67777`、Troll `0x91159c731b5309cce8645670c7ca101952307777`、￥ `0xddca1e50c7a039e1d2993d9b0d62b009a1597777`、myCoin `0xee1535260b5184c67135e567ec896d1e746c7777`。

*现象（真实 DOM 复现）*：图上零气泡；X 轴=当天 00:00 → 次日 00:00 的假 24 小时范围、全部信号线挤在最左；「市值 (BNB)」对数轴刻度到 1e10。

*根因*：两层。①页面 ticks 基数=最早一页（`/api/ticks` 单页上限 1000 条、block_time 升序），而默认展示窗口=首末信号 ±5min、与页范围无关——这四张票出生数小时后才启动，信号全在页外（逆袭羊：页 12:11→13:45、信号次日 00:04→00:40；myCoin：1000 条挤在出生后 6 分 27 秒内），窗口过滤后一条 tick 不剩；Chart.js 零数据点时时间轴退化成「今天」、对数轴刻度失真。②同根因的轻一档变体：页尾落在窗口中途——领头羊 `0x0eb0bd2c033d4498bd08fdb9c0bdc3b811de7777`（页到 07:00:00、窗口到 07:25:44）与小鼠航天员 `0x979d45859965e0bee9e0e82376f0789a73937777`（页到 23:44:06、窗口到 00:03:06）窗口后 19~25 分钟没有气泡，+204% / +114% 的卖出成交标在空白处（用户未报，修复合并覆盖）。排查中另查出三处同源问题：(a) Troll 唯一的 BUY 信号线不画——信号 `created_at` 23:10:41 比触发它的末笔 tick 23:10:40 晚 1 秒（去抖器等满 1000ms 上限才结算）、其后 5 分钟无 tick，而信号线按「窗内首末 **tick**」过滤，这条线被当成窗口外剔掉（本实验 27 张有信号的票里 1 张）；(b) Troll 散点图轴缩成 1 秒宽的毫秒刻度（`7:10:39.999 a.m.`~`7:10:40.923 a.m.`）——散点图只画足额 tick（≥0.005 BNB），±10min 窗口里 2 笔 tick 有 1 笔是尘额，轴只由 1 个气泡撑出，K 线图 / Holder 图却是 10 分钟；(c) 首版用 `suggestedMax=末笔 tick` 修 (b)，结果信号线被挡在轴外——chartjs-plugin-annotation 3.0.1 的 `adjustScaleRange` 见到 `min/suggestedMin` 就不再把轴外扩到标注处。

*改动（`src/web/static/js/experiment_signals.js`；模板 `?v=448 → 449` + 工具栏状态条 `#window-ticks-status`）*：
1. **展示窗口区间补拉**：`_displayWindowBounds`（窗口界唯一公式：N 秒窗口=[首 tick, 首 tick+N 秒]；默认=首末信号〔买卖 ∪ 观察〕± padMs）→ `_prepareWindowTicks` 渲染前判 `_rangeCovered`（完整基数恒覆盖；单页基数=最早一页连续前缀，窗尾 ≤ 末条 tick 即覆盖）→ 未覆盖 `_ensureWindowTicks` 按窗口时间范围精准补拉（`/api/ticks from/to` 分页，不拉全量；与成交聚焦共用 `_fetchTicksRange`，聚焦窗口仍走原 `_prepareTradeFocus`）；窄窗不足 10 条时连 ±10min 放宽档一并补拉；补拉的 ticks 作窗口数据源（`_windowTicksSource`）。接线三处：换票加载链 `loadKlineForToken`、「应用/重置」统一走 `_renderWindowMode`、关闭成交聚焦回默认窗口（`_applyTradeFocus` else 分支）。同窗口并发请求合一；过期响应（等待期间换票 / 改窗口模式 / 进成交聚焦 / 加载全量）不落缓存、放弃本次渲染（序号判定）。
2. **失败显式不冒充**：补拉失败=状态条红字带原因、窗口照画基数里落在窗内的部分；接口形状防线（from/to 未生效=旧进程回最早一页）改**逐页即检**（原为整轮分页拉完才验——自动补拉下会把该票全史翻完才报错）。
3. **空窗口占位**：窗口内确无 tick 不建图，占位写明原因（补拉失败 / 区间内无记录 / 已加载 N 条 ticks 均不在窗口内）+ 窗口时刻；同时清上一张票的钱包聚焦条。
4. **时间标注窗=展示窗口界**：`_trimTicksByWindow` 额外产出 `annStart/annEnd`（有展示窗口=窗口界，无=窗内 ticks 界），买卖信号线 / 观察 / 叙事轮次 / 反作弊标注三图统一按它过滤；成交标注仍按窗内 ticks 界 +5min 缓冲（存量语义）。
5. **三图 X 轴建议范围**：`_suggestedXRange(annotations)`=窗内 ticks 界 ∪ 本图标注位置，散点图 / K 线图 / Holder 图叠加（钉轴模式不叠加）；散点图与 K 线图 X 轴逐位相同。
6. 成交标注的 USD→BNB 汇率序列改取窗口数据源（页外成交不再借用基数页尾数小时前的 tick 汇率）。

*行为变化面*：① 默认 / N 秒窗口在基数未覆盖时多发 1~数个区间请求（窗口内 ticks 超 1000 条才分页；事故四票各 1~3 页），已覆盖的票零请求（存量路径逐位不变）。② 落在末笔 tick 之后的信号线（去抖上限结算；断流类由 1s 驱动在无 tick 时发出）现在会画出，轴延伸到信号处。③ 散点图轴两端铺满窗内 ticks 界（与 K 线图对齐）。成交聚焦模式：钉轴语义、补拉请求形状、失败处理均不变。

*验证*：
- 零 DB 零网络单测 `test/_test_signals_window_ticks.cjs`（stub DOM 加载真实页面脚本，fetch 打桩成 wss_price_ticks 内存模型：单页上限 / from-to / offset 分页 / 失败注入）**160 通过**：四张事故票按真实时刻复刻的现场反证（仅凭基数裁剪=0 条）+ 修复后逐票断言、跨页尾、覆盖真值表、放宽规则、N 秒窗口、三种失败 + 重试、过期响应四象限、并发合一 + 分页、Troll「信号落在末笔 tick 之后」、空窗口占位、窗口界唯一公式、端到端 `loadKlineForToken`、18 条接线源码锁。**突变检验 26 个突变体（逐处撤回修复 / 改坏接线）+ 修复前原始脚本全部被抓住**。单测自身两次教训：async 函数 `return p` 被 promise 采纳 → 死等 → 事件循环排空、进程以**退出码 0 假成功**（现开头置 `exitCode=1`，只有跑到汇总才改写）；期望值不手算（心算 2030 实为 2023），按夹具现算。
- 真实 DOM（Chrome headless + CDP）`scripts/tmp-signals-window-ticks-smoke.cjs` **64 通过**：事故四票自动补拉后三图 X 轴逐位相同且落在展示窗口内、覆盖全部信号时刻、市值轴 0~1000 BNB、补拉请求 from/to 逐字、气泡点数=接口现算（81 / 1 / 63 / 53）；Troll 信号线 0 → 1、轴右端到信号时刻；已覆盖票零补拉；跨页尾两张买入票页外卖出落在真实 K 线上；N 秒窗口应用 / 重置；HTTP 500 与「接口忽略时间范围」注入=状态条红字 + 占位、区间请求恰 1 次；全程无未预期异常。
- 既有资产：成交聚焦冒烟 `scripts/tmp-signals-trade-focus-smoke.cjs` **维护后 46 通过 × 6 张票**（缺省案源 bt-v340 `8b7850d5` 已被清理 → 换 a890427c 哈基仙人 `0xe469fbad03e211e04a81d9a856e6bf72440e7777`；K6/K7b 的补拉请求按 from/to 认领聚焦窗口那次、新增默认窗口补拉断言、K8 豁免两条预期报错；K7b 在本实验找不到合规第三票、按设计跳过，其改写后的断言**未被实际执行**）；腿 id 查询真实 DOM 69 通过；无标签标注冒烟通过；引用信号页脚本的 14 个既有单测在隔离 HEAD worktree 上对拍，退出码持平。
- 预存红灯（基线同样失败、非本次引入、未修）：`_test_token_pool_buytime` 2 条（引擎 lastBuy.timeMs 源码锁 + 已撤除信号标签的 yAdjust 锁）；`tmp-signals-five-layer-smoke` 4 条、`tmp-signals-sell-gate-smoke` 28 条（门数 / 激活数等内容锁过期）。

*坑留档*：① `_test_factor_gate_categories` D8d 源码锁拿「源码里首个 `showKlinePlaceholder(`」当 `loadData` 段右边界——在 `loadData` 之前新增对该方法的调用会让切片为空而变红（`_showEmptyWindowPlaceholder` 因此放在 `showKlinePlaceholder` 定义旁）；② 标注插件见到 `min/suggestedMin` 就不再外扩轴，要同时「轴铺满窗口」和「标注撑轴」只能自己把标注位置并进建议范围；③ 冒烟选票：成交窗口须被单页覆盖，否则每次改秒数都真补拉、固定 sleep 读到上一步的状态；④ 在 async 函数里 `return promise`=跟着一起等（要把进行中的调用原样交回调用方须包一层对象）。

---

**T313 续二 B1 臂 + 落地结构裁定（2026-12-08 用户「那就一步步走吧，先加回首块占比 <0.25」+「之前的做市币识别 point Type 我建议不要动，改个名字设置为不激活，然后增加一个新的，一个旧版本一个新版本。做市币形态本来就会有变化，所以我觉得在系统中长期维持两个版本更好」；对拍工作树 `/home/ubuntu/richer-js-t313a`，主包 / origin 注册表零改动）**

*B1 臂*：判据 = 识别层换口径（A2）+ `firstBlockBuyShare < 0.25`（触发条件写法）。对拍包 `t313-b1-mm-swap-firstblk`（`81733bab`）；集合 `64c3ee1d`、w1 `08072029`、w2 `aa483147`；三次回测完整性三条全 0。金狗集合 68：做市类型 **18/68（做市标签 16/29）**、26 票 +4.0140 B、做市回合 18 个 11 胜 +2.1417 B（A2 是 25/68、21/29、+3.1388 B；少掉的 5 张做市标签 HORNETS / SEAL / 雪球自拉2027 / 奶蛋 / 秦始皇 全是密集捆绑型）。两窗：w1 117 票 +0.0424 B（A2 −0.2510 B）、w2 108 票 +2.3244 B（A2 +2.4440 B）；合计 225 票 +2.3668 B（A2 +2.1930 B、基线 +2.8485 B）；做市回合 103 个 / 23 胜 / **−0.3518 B**（A2 153 个 38 胜 −0.5300 B）。窗内金狗做市首买 35 → 26。

*为什么只换来 +0.18 B*（A2 → B1 做市买点逐票对）：被挡掉 50 张（w1 32 + w2 18：38 张亏 −2.2326 B 避免了、12 张赚 +1.0986 B 丢了）= +1.134 B；**买点被推迟 36 张**（w1 11 + w2 25：首块占比后来被稀释到 <0.25 才触发，中位晚 16~22 秒、最长 75~89 秒）做市回合 −0.0492 → −1.0050 B = −0.956 B。集合同理（挡掉 7 张净丢 +0.5857 B、推迟 6 张 +0.8863 → +0.4749 B）。§六的静态切分只算了「挡掉」没算「推迟」——触发条件 ≠ 静态切分的实例。

*静态复核（买点帧门语义：触发那一帧判、拒不推迟；A2 两窗 153 个做市买点）*：不设门 −0.5300 B｜首块占比 <0.25 留 69 票（金狗 18）**+0.5527 B**｜价格 ≥100% 111 票 +0.2917 B｜价格 ≥150% 52 票（金狗 18）**+0.9708 B**｜首块占比 ∧ 价格 ≥150% 23 票 +1.3430 B｜首块占比 ∧ 集中度 +0.2703 B｜首块占比 ∧ famous 双占比 +0.1199 B。⚠静态不建模被拒后别的类型会不会再买；价格类条件写进触发条件同样会推迟。

*结论*：B1 不是答案；**买点过滤应做成门而不是触发条件**（识别层只管认出来，买点好坏交给门——与「触发是触发、过滤是过滤」一致）。

*落地结构（用户裁定）*：旧类型 `market_maker_rhythm_pit` 判据不动、label 加「旧版」、`active:false`；新类型独立新增（判据=新识别层触发，买点过滤走它自己的 policy 门，专属腿追加买腿数组末位不动既有位置 id）；做市专属卖侧（做市止损腿 / 形态破位腿 / 硬止损排除 / 卖出点位类型「做市币止损」/ 做市亏损形态失去豁免）扩到认两个类型；牵涉注册表、部署脚本、`sell-point-type-router.js`、`sell-gate-layer.js`、`factor-sell-filter.js`、web 收益页短名；版本 PT138 → PT139、主包 v105 → v106。新类型判据与门未定稿，**落库时机待用户点名**（缺省=定稿后一次落库）。

*待点名*：把首块占比做成买点帧门 / 把价格下界（≥150%）做成买点帧门——都要先在因子过滤门层加一个只对新做市类型激活的臂。工具 `scripts/tmp-t313-stage3.sh`、`scripts/mm-shape-study/t23`（重放预估）/ `t24`（两臂逐票比较）/ `t21 --combos`。

---

**T313 续三 做市臂（识别层换口径 A2）逐条迭代到 `b70-cd3-not10`：gap16 ≥80 → 首块供应量占比 <20% → 卖压臂 → 交易块数 ≤70 → 下跌止损冷却 3s → 臭名钱包臂——做市回合 −0.5300 → +2.3440 B，两窗整票首次净额与 ROI 双双超过 v105 基线；「买点前的节奏」维度与柔性下跌腿否证（2026-12-08；用户「一步步加条件吧，这样更稳妥」「加完了后，请先不要着急继续加，我们一步步来」；**做市判据本体只在 182 工作树临时补丁，主仓注册表与主包做市腿 P20 未动**；本段为补记——当时只写在提交信息与 auto-memory 里）**

*怎么跑的*：每臂 = 182 工作树 `/home/ubuntu/richer-js-t313a` 上 `scripts/tmp-t313-patch-registry.cjs <变体>` 打临时补丁 → `scripts/tmp-t313-pack.cjs` 建两层同文对拍包（P20 condition = 注册表判据，回读断言）→ 克隆基线只换包（集合 `a890427c` / w1 `a086efe1` / w2 `6900e5f5`）；每臂先离线重放预估（`scripts/mm-shape-study/t23-arm-replay-forecast.cjs`）再引擎对拍。全部回测完整性三条全 0；`preFilterSkipped` 三窗与 A2 全等（452 / 14039 / 13766）。

| 臂（逐条叠加） | 改动 | 对拍包 | 实验（集合 / w1 / w2） | 金狗 68 | 两窗整票 | 做市回合 |
|---|---|---|---|---|---|---|
| A2 | 识别层换口径（见 T313 续） | `t313-a2-mm-swap` | `5ca952eb` / `507b87ae` / `e45d8e90` | 33 票 +4.9111 B | 273 票 +2.1930 B | 153 票 38 胜 −0.5300 B |
| A2G80 | `blockGapLe1Pct16 >= 85 → 80` | `t313-a2g80-mm-gap80`（`5b348553`） | `5bf7ed7f` / `64c7d53a` / `494a9dc0` | 34 票 +5.7511 B | 286 票 +2.7870 B | 166 票 44 胜 **+0.0930 B**（首次翻正） |
| F20 | 首块买入占总供应量 `firstBlockBuySupplyPct < 20` | `t313-a2g80f20-mm-fb20`（`a5a24d75`） | `2c158609` / `e6b50263` / `46a87bf8` | 30 票 +5.4833 B | 260 票 +3.5083 B（首超基线 +2.8485 B） | 140 票 37 胜 +0.8147 B |
| SP110 | FP70 显式激活臂 `mm_heavy_sell_pressure` | 同包、门层激活 | `ab9d6851` / `0fce9f59` / `3a0fb95f` | 29 票 +5.3978 B | 247 票 +3.8977 B | 127 票 35 胜 +1.1664 B |
| B70 | `tradedBlkCount >= 8` → `>= 8 AND <= 70` | `t313-a2g80f20-b70-mm`（`1363828a`） | `34159d05` / `0f529785` / `60098782` | 28 票 +5.4401 B | 243 票 +4.1209 B | 123 票 35 胜 +1.3897 B |
| CD3 | 5 条下跌止损腿 `cooldownSec` 10 → 3（纯卖侧） | `t313-a2g80f20-b70-cd3`（`bc988447`） | `f487bf0f` / `36b2cf9b` / `457dc8fb` | +5.5717 B | +4.3551 B | — |
| NOT10 | FP71 显式激活臂 `mm_notorious_holder` | 同包、门层双激活 | `4a6f663f` / `4da72246` / `c45de7ca` | **26 票 +5.5581 B** | **230 票 +4.9836 B（ROI 9.03%）** | **109 票 35 胜 +2.3440 B（ROI 10.75%；w1 +0.1372 / w2 +2.2067 两窗皆正）** |

*逐条依据*：
- **A2G80**（用户「这些币不像之前的做市币的间隔那么紧凑，到了紧凑的时候往往价格已经偏高」）：离线扫 85 / 80 / 75 / 70 / 65 / 60 / 50 / 0（`t26-gap16-scan.cjs`）——`>=80` 是唯一甜点，低于 80 新增的 13 张 0 金狗、86%~89% 先跌 −30%。拆解：同时刻不变 110 票、**买点提前 43 票（24 变好 / 14 变差 / 5 平，+0.3506 → +1.3401 B）**、新增拉入 13 票 1 盈 12 亏（−0.3665 B）。
- **六条规律**（用户看最亏 20 票后）：「1. `0x472820f73f9d18289477eba6a23c9615c6027777` 拒绝第一个块买太多的；2. `0x2cafed1f8acbfa613cb44bd08e8b9f8db4cc7777` 不要破发的；3. 从高点暴跌下来的不要 `0x31442d89063fe9f6fc12db9b3f5c109b2ce37777`；4. `0x53f6644fab7296037fa847b8753b76d5af8d7777` 额度太小没钱的盘面不要；5. `0xbb3bd9f26b518249a492752f510805692f4b7777` 小交易零散进行，捆绑够多吗？这个应该不是做市币；6. 我建议关注一下买卖力量均衡，一般来讲，感觉持续买买买拉盘没有卖出的，不太好。」→ 先落第 1 条：「拒绝第一个块买太多，能不能用供应量占比？当然用买额，如果数据证明成立也可以」。
- **F20**：FA 新键 `firstBlockBuySupplyPct`（提交 `8ad8349e`；价格段累计首个成交块的买入 token 量 ÷ 总量，首块闭合即锁死、永不随时间稀释；单测 `_test_first_block_buy_supply_pct`）。线值 20 是断崖（`[15%,20%)` ROI +16.5% 对 `[20%,25%)` −25.7%），与 1.5 BNB 买额几乎同效且无量纲。**与静态预测逐位全等**：零推迟、零新增、零其它腿接盘，挡掉 26 张（19 亏 −1.1292 B / 7 盈 +0.4076 B）。
- **SP110**（用户选定 `tradesNetBuyRatioLongWin <= 50 AND currentVsLaunchPct > 110`，低价 ≤+110% 豁免；提交 `be78da5b`，FP69 → FP70；不进常规臂链、仅 `policy.factorCheckArmActivate` 显式激活才拦）：挡掉 13 张，与静态预测逐位全等；低价金狗 美猴王 / 🦋 / ZEPE 全豁免。
- **B70**（用户「或者不要用交易数，而用有交易的区块数，更合适一些」→「好，跑完后加 tradedBlkCount <= 70」）：挡掉 w1 4 张全亏 −0.2233 B（HODL `0xbe0b…7777` −0.0432 / PQSP `0x4672…7777` −0.0507 / HODL `0x3144…7777` −0.0871 / 1 `0x8b18…7777` −0.0423）。
- **CD3**（用户看 7TVM `0x560c4254…7777` / AI `0x6f0168c8…7777` 信号页「卖的晚了」→「下跌趋势臂的冷却时间要短一些」→「试试 3 秒吧」）：案源=下跌止损信号被强下跌门拦截后 10 秒冷却过长、错失主跌段。A/B 三线全正、面广：集合 +5.4401 → +5.5717 B（6 好 0 差）；两窗 +4.1209 → +4.3551 B（变化 29 票 20 好 / 9 差）——做市票 21 票变化（14 好 / 7 差，+0.2744 B）、非做市票 8 票（6 好 / 2 差，−0.0398 B）。**用户裁定「下跌止损五条腿的这个冷却时间改进就这么落」→ 提交 `0b91bb96`，主包 v105 → v106**（`downtrendStopA/B/F/AFloor/BFloor`；**已进主包，对所有实验生效**；AI 本尊仍未变）。
- **NOT10**（用户看 `0f529785` 亏损前 20 发现 CZ效应 / 安安羊 / STARCOIN / LOOP 是「接盘了臭名昭著钱包」；提交 `3d612dcd`，FP70 → FP71，`notoriousWalletCircPct >= 10`）：拦 14 票 13 亏 1 盈，避损 +0.6072 B（w2 8/8 全亏 −0.4468 B）。

*否证两条*：
- **「买点前的节奏」维度全面否证**：用户两个维度（「是否有节奏感，是不是有机器在持续提供流动性」「拉盘意愿强不强」）并人工标注 30 张（做市 21 / 非做市 8 / 两可 1，`data/type-study/mm-rhythm/labels-20261209.json`）。试过块覆盖率 / 块间隔 / 断档 / 档位化 / 梯队 / 重复钱包 / 钱包组跨块重复 / 翻转率 / 步长离散度 / 尖刺 / 块内单步 / 横盘占比 / 最长横盘等十几种口径——标注票上分不开、全量上两窗不同向。结论：**买点前的 ticks 量不出「机器持续提供流动性」，该特征在买入后才显现**（买后 60 秒梯队数 <10 只错 2 张，可做卖出侧判断，未做）。「流动性持续」第一条筛除未落。
- **柔性下跌腿否证**（用户「核心问题还是下跌腿被重置了，能不能使用一个 flexible 的算法，轻度回弹不要重置」→「好，你选一个容忍阈值即可」→「似乎效果不太好」）：提交 `97ba4ede`——FA 四键 `fallLegSecFlex` / `fallLegDepthPctFlex` / `fallLegSecFlexAfterEntry` / `fallLegDepthPctFlexAfterEntry`（同块末价归并 + `factorParams.flexFallSwingPct` 缺省 8% 回弹不重置）+ 第六门自适应读键（单测 `_test_flex_fall_leg`）。引擎 A/B 两窗 **−1.1835 B**：洗盘保护被击穿、卖飞大赢家（领头羊 −0.6172 B 等）；案源 AI / 7TVM 本尊无变化。**代码保留、无腿引用 = 零影响。**

*处置*：做市臂最优版本 `b70-cd3-not10`（判据 = A2G80 + `firstBlockBuySupplyPct < 20` + `tradedBlkCount >= 8 AND <= 70`，门层双激活 SP110 + NOT10）**用户选 B「只落新臂，新版做市继续留 182 补丁」未落库**（两版并存落地清单见 auto-memory `mm-two-version-point-types`；⚠PT139 与主包 v106 / v107 已被 T315 与冷却改动用掉，落库时版本须顺延）。⚠ 182 工作树 2026-12-09 已切到 `8b49752b` 跑 T315，注册表临时补丁已不在——重跑做市臂须先 `node scripts/tmp-t313-patch-registry.cjs a2g80f20_sp110_b70_not10`。配套：ticks 页 URL 直达时间窗 `?within=<秒>`（`b6539105`，用户「开 ticks 页面看前期形态」）。

## T315 新增「前期流动性充裕·低位入场」点位类型与买腿 early_liquidity_entry（注册表 PT138 → PT139、主包 v106 → v107 加 P24；★默认不激活的试验臂）——2026-12-09 用户新理念「不去纠结流动性的来源……代币创建过后一段时间，流动性相当部分来自大户/捆绑交易，并且价格上涨一定幅度后不大降或持续慢速上涨，尽可能寻找一个好的低价点位买入」；提交 `074fed1d`（新臂）+ `8b49752b`（续·门链全豁免）

*案源与裁定*：T313 续三做市臂迭代到 `b70-cd3-not10` 后用户转向：「我想不去纠结“流动性的来源”，现在看来，庄操盘手段各异，流动性来自普通用户也未尝不可。能否基于这个理念，增加“前期流动性充裕”的买入臂，尽可能以低价买入。基本理念是，代币创建过后一段时间，流动性相当部分来自大户/捆绑交易，并且价格上涨一定幅度后不大降或持续慢速上涨，尽可能寻找一个好的低价点位买入。」参数：「1. 我觉得两者合计，可以把新增加的做市币识别的一些特性迁移过来，但是不侧重检测流动性形态了；2. 涨幅下限可以先设置 40%，再调整。不大降……可以不要求；3.「满足条件即买」吧。可以把新增的做市买入臂也设置为不激活，然后构建一个策略后试试新的理念。」→「1. 可以 60%；2. 那就留个低门槛；3. 名字没问题。跑一遍吧，三个窗口，1 个新金狗窗，2 个回测窗。」落地范围：「B（只落新臂，新版做市继续留 182 补丁）；用正常门链；票龄下限 5 秒、不设上限。」

*落地*：
- 注册表（`src/market-analysis/point-type-router.js`，PT139）新类型 `early_liquidity_entry`，label「前期流动性充裕-涨后站稳-低位入场」，`active:false`；判据 `tokenAgeSec >= 5 AND currentVsLaunchPct >= 60 AND launchBigBuySharePct >= 30 AND buyVolumeBnb >= 1`；**插在 `unfired_low_activity` 之后、`normal` 之前**（价位域与持续上涨 / 疑似弱庄的 30~70% 重叠，首匹配须排其后——同时满足前序类型的信号被先认领、照走那个类型的正常门）。
- FA 新键 `launchBigBuySharePct` = 出生窗大户买额 `launchBigBuyBnb` ÷ 累计买入额 ×100（分母 0 → null）。**为什么做成独立键**：首版判据写 `launchBigBuyBnb >= 0.3 * buyVolumeBnb`——引擎 `ConditionEvaluator` 能算（常数 × 因子），但信号页判据解析器 `_parseConditionTree` 只认「因子 比较运算符 字面量」→ 页面「解析失败」、页面与引擎求值 6800 组不一致，被 `_test_factor_gate_categories` D9a/D9b「页面结构求值 ≡ 引擎求值」抓住（**两层不同文事故**；判据里的比例一律做成独立 FA 键）。
- 主包 v107 买腿 P24（追加买腿数组末位；`pointType: early_liquidity_entry`、`buyPhase: 'first'`、`maxExecutions: null`、`maxTriggers: 1`、`fpRetry: 0`、`cards: 4`）；类型未激活 = 腿不组装（v106 及既有实验零变化）。首版 policy `{}`（正常门链）。
- 收益页短名 `流动性`；单测 `test/_test_early_liquidity_entry.cjs`（FA 键精确公式 / 注册表条目与排位 / 真值表 / ★两层同文 + 算术写法事故现场反证 / 腿形状 / 分类 / 短名，33 通过）。preFilter 并集不变：现行做市腿下界本来就是 3 秒，新腿 5 秒下界不改变并集。

*首轮对拍（正常门链；182 工作树 `richer-js-t313a` @ `074fed1d`，主包 v107；实验 = 克隆基线 + `--point-types <注册表缺省激活 12 类型>,early_liquidity_entry`；六次回测完整性三条全 0）*：

| 窗口 | 基线（注册表缺省激活） | 新臂（正常门链） |
|---|---|---|
| 金狗 68（集合 `a890427c`） | `d14104e4` 8 票 +1.8802 B | `d95b825a` 13 票 +3.7381 B |
| w1 36h（12-05~12-06，`a086efe1`） | `dff5d7fd` 71 票 27 胜 +1.0470 B（5.75%） | `f04863f4` 103 票 +2.5046 B（9.63%） |
| w2 36h（12-06~12-08，`6900e5f5`） | `417fd150` 57 票 23 胜 +1.7609 B（12.06%） | `6f51e245` 88 票 +1.3099 B（6.06%） |

类型 = early_liquidity_entry 的新腿回合 3 / 32 / 33 票，净额 +0.9516 / +0.5254 / −0.4026 B——正收益全靠 3 张金狗，非金狗两窗都亏；现行腿基本不受影响（逐位不变 8 / 66 / 55）。**门链归因：未成交票的主拒因 73% 是因子门 `big_buy_defer`**（金狗 34/47、w1 191/263、w2 181/244）——该臂「刚出现大买单先别追」与判据「大户买额占比 ≥30%」选票方向结构性冲突；`launch_squad_dominance` 8 / 40 / 31；买点门 `insufficient_ticks` 1 / 11 / 9；活跃度门 0 / 0 / 2。金狗 68：45 张触发未成交、13 张判据从未满足、7 张被别的腿先买走。

**T315 续 门链全豁免（2026-12-09 用户看完首轮「那我觉得把门链关了吧，先跑裸数据看看情况，金狗召回率太低了」→ 给出 A（全关）/ B（只关 `big_buy_defer` 一条臂）两选项 →「先全关，先跑」；提交 `8b49752b`）**

类型 policy 由 `{}` 改为与做市类型**逐字相同**的全豁免 `{ factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' }`（因子门 / 活跃度门 / 作弊门跳过，买点门只留塞单门——`insufficient_ticks` 仍 fail-closed）。policy 是类型级、不在主包里，**不需要重新部署主包**。单测同步（policy 全豁免且与做市类型逐字相同，B3 / B3b / G2）。工具 `scripts/tmp-t315-gates.cjs`。

**T315 续二 全豁免新臂三窗对拍 + 裸数据买点画像（2026-12-09；182 工作树 `richer-js-t313a` @ `8b49752b`，主包 v107 / PT139；基线沿用首轮；**只读分析——未改任何代码 / 包 / 注册表**）**

*怎么跑的*：批处理脚本本地写文件 → scp → md5 逐字节核对 → `setsid nohup`；脚本内自带防线——目标提交硬断言、已跟踪文件零改动（未跟踪只放行 `node_modules`）、注册表版本与 policy 断言（`PT139` / 全豁免）、类型激活清单与首轮逐字对拍、无在跑任务、三基底 `--dry` 预检，任一不过即中止不建实验行。全豁免臂：金狗 `8b8f316b` / w1 `00469cca` / w2 `6e53f67c`；三次回测完整性三条全 0、交易零失败（169 / 887 / 796 笔全成功）、策略包解析行「专属腿停用 P18/P21」（P24 已组装）。

| 窗口 | 基线 | 首轮（正常门链） | **全豁免** | Δ（对基线） |
|---|---|---|---|---|
| 金狗 68 | 8 票 7 胜 +1.8802 B | 13 票 +3.7381 B | **57 票 47 胜 +15.5520 B（+112.70%）** | +13.6717 B |
| w1 36h | 71 票 27 胜 +1.0470 B（5.75%） | 103 票 +2.5046 B | **346 票 122 胜 +4.8757 B（5.71%）** | +3.8287 B |
| w2 36h | 57 票 23 胜 +1.7609 B（12.06%） | 88 票 +1.3099 B | **318 票 106 胜 +2.3541 B（3.11%）** | +0.5932 B |

*腿级归因（⚠口径见坑留档①；按 `signalGate.legId = buy_20_24`）*：P24 发出信号 53 / 318 / 293 条，成交 51 / 287 / 266；其中被前序类型先认领、照走各自正常门的成交 2 / 4 / 0 笔（unfired_low_activity、steady_trend_climb 等；w2 这类 16 条信号全被各自类型的门拦下）。
- **P24 回合**：金狗 51 回合 38 胜 +12.2564 B（成本 10.2 B，均 ROI +120.2%）；w1 287 回合 102 胜 +3.0122 B（成本 57.4 B，+5.2%）；w2 266 回合 81 胜 +0.7034 B（成本 53.2 B，+1.3%）。
- 纯增量（基线没买过、P24 首买）49 / 275 / 261 票，净额 +13.8225 / +4.0509 / +0.7504 B。**基线已买而被 P24 提前买走** 2 / 12 / 5 票，多数略差（更差 2 / 9 / 4；净额变化 −0.1508 / −0.2222 / −0.1572 B——例：MoneyMon `0x3bc61211f0ea8b59d405347f0e3d266a56d27777` 持续上涨腿 17:55:40 买 +0.5279 B → P24 17:52:51 买 +0.4844 B；哈基仙人 `0xe469fbad03e211e04a81d9a856e6bf72440e7777` +0.0598 → −0.0475 B）。
- **现行腿零变化**：不含 P24 回合的票 6 / 59 / 52 张与基线逐票逐位相同，基线票一张没少。
- **金狗 68 召回**：P24 买到 51、其它腿买到 6、未买 11（10 张判据从未满足；1 张 `0x6a1ace4d993ba17b724f1a1dfa983cc43cbb4444` 被塞单门的 `insufficient_ticks` 拦）。首轮 13 → 全豁免 57。

*尾部依赖与资金效率*：w1 ROI ≥100% 的 10 回合 +5.9434 B、其余 277 回合 **−2.9312 B**；w2 17 回合 +7.1257 B、其余 249 回合 **−6.4224 B**——裸信号是彩票型：约 4~6% 的回合成为大赢家并供养全部收益。P24 回合成本收益率 5.2% / 1.3%，基线现行腿回合 5.8% / 12.1%；整窗收益率 w1 持平（5.75 → 5.71%）、**w2 12.06 → 3.11%**。

*因子门「照算不拦」留痕（全豁免下 `factorCheck.computed.arms` = 正常全臂链会命中的臂；只看走全豁免的 P24 回合）*：命中 ≥1 臂的回合 w1 251 个 35.5% 胜 +1.6036 B（均 +3.2%）、w2 231 个 30.7% 胜 +1.0738 B（+2.3%）；**一臂未命中的回合并不更好**——w1 32 个 +0.5254 B（+8.2%）、w2 35 个 −0.3705 B（−5.3%）。首轮挡掉七成的 `big_buy_defer`（231 / 216 回合，+1.4910 / +0.3855 B）在这条腿上没有区分度；`holder_scatter` 命中的回合两窗都是正的（+1.0054 / +1.4439 B，拦了反而亏）；`launch_squad_dominance` w1 +0.9138 / w2 −0.3397 B 不同向。一致为负的都是小臂：`malicious_dump`（5 / 10 回合，−0.0837 / −0.3898 B）、`fam_early_flip_exit`（1 / 3 回合，−0.0480 / −0.1706 B）。活跃度门同理：本来会拒的 low 档 6 / 11 回合 w2 +0.4313 B。**结论：门链不是这条腿的筛子，全豁免不亏待它；要分开赢家亏家得另找买点条件。**

*裸数据画像（w1 / w2 各自独立统计，只认两窗同向；240 个 fire 因子多重比较，当线索看）*：
- **与回合 ROI 的秩相关（w1 / w2）**：负——`bundleBlockDensityPct` −0.24 / −0.25、`launchBigBuySharePct` −0.19 / −0.21、`actTotalBnb` −0.21 / −0.17、`bundledAvgTradeBnb300` −0.18 / −0.22；正——`sinceFirstTradeSec` 0.19 / 0.18、`buyCount` 0.18 / 0.18、`buyWallets` 0.18 / 0.16、`holders` 0.16 / 0.17、`tokenAgeSec` 0.17 / 0.15。
- **涨幅**：60~70% 入场（160 / 147 回合，约占 55%）两窗均正（+1.9735 / +1.3495 B）；70% 以上各档不同向。**票龄**：5~6 秒首评那一档两窗均负（−0.1551 / −0.3562 B）。**大户占比**：30~50% 胜率最高（55% / 47~58%，均 ROI +27.1~6.6% / +17.6~20.1%），≥70% 胜率 24~39%——「大户占比越高越好」在普通市场不成立（金狗集合里高占比档 ROI 更高，但那是赢家条件样本）。
- **亏损标记一：做市块密度 `bundleBlockDensityPct >= 60`**（做市块 = 单笔 ≥0.3 B 或同块 ≥3 钱包；null = 买入块 <4）。≤50 各档两窗全正（(0,25] 65 / 61 回合 +2.0444 / +1.5183 B；(25,50] 97 / 97 回合 +2.3721 / +1.5390 B）；**≥60：51 / 49 回合、胜率 18% / 20%、−1.6709 / −1.7644 B**，大赢家 0 / 2，金狗 8 只（均 +32%）；(50,60) 灰区只有 10 / 10 回合（w1 靠一张大赢家 +0.6850 B、w2 −0.4077 B）。null 档（买入块 <4 = 最早期入场）64 / 49 回合 −0.4184 / −0.1819 B，但金狗 14 只均 ROI +164%。
- **亏损标记二：买前 30 秒成交额 `actTotalBnb30s >= 4.56`**：60 / 51 回合、胜率 30% / 27%、−1.3642 / −1.2723 B；在 5~8 秒、8~15 秒、≥15 秒三个票龄段内两窗全负（不是票龄的影子）。
- **并集（任一命中）**：89 / 78 回合（约占新腿成交三成）、胜率 27% / 26%、**−2.1400 / −2.2018 B**，大赢家 0 / 2；金狗 12 只（均 +27.5%）。**其余回合**：198 / 188 回合、胜率 39% / 32%、**+5.1522 B（成本收益率 13.0%）/ +2.9052 B（7.7%）**，大赢家 10 / 15；金狗 39 只（均 +148.7%）。
- 平台：P24 成交 96% 是 flap（w1 277 / 287、w2 255 / 266）——这两窗 flap 是主战场（w1：flap 8818 票 19.3 万笔 tick，four.meme 2515 票 1.8 万笔），按票触发率 flap 约为 four.meme 的 8 倍。

*坑留档*：① **归因不能按点位类型**——注册表首匹配，P24 发出的信号若同时满足排在前面的类型会被先认领、带那个类型的 policy 过门；按「类型 = early_liquidity_entry」统计新腿会漏成交（本轮 w1 漏 4 笔、金狗漏 2 笔），一律按 `signalGate.legId`。② **PostgREST select 同名键互相覆盖**（后者胜）：表列 `reason` 与 `factorCheck.reason` / `buyPoint.reason`、`actFrontGate.status` 与 `buyPoint.status`——首版 `tmp-t315-gates.cjs` 打印的「fp 拒因」其实是买点门的 reason、「af 状态」其实是买点门的 status（主拒 `primary.code` 不受影响）；已修。③ ssh 命令里套三层引号的 heredoc 会把 `node -e "…'…'…"` 的引号剥光（类型清单取空 → 三窗克隆被参数校验拒，零实验行）；批处理一律本地写文件 → scp → md5 核对 → 起跑。④ 工作树「干净」断言须放过未跟踪的 `node_modules`（运行依赖），只断言已跟踪文件零改动。⑤ `experiments` 表名称列是 `experiment_name`；按信号整列拉 `metadata` 须先按腿过滤再分批。

*处置*：**未改任何代码 / 包 / 注册表**（policy 仍是全豁免、类型仍不激活）。召回问题解决（金狗 13 → 57），门链不是筛子；亏的那三成成交集中在「做市块过半」与「买前 30 秒成交额过大」两群，两窗同向。⚠线值是样本内选出的，落地前须引擎对拍 + 留出窗验证。**待用户点名下一步**（一步一个对拍）：a) 给 P24 加子句（`bundleBlockDensityPct IS NULL OR bundleBlockDensityPct < 60`、`actTotalBnb30s < 4.56`——写进触发条件 = 当时不满足就继续等、以后满足再买〔买点推迟，T313 续二 B1 的教训〕；做成买点帧门 = 当帧判、拒不推迟，须在因子门加只对本类型激活的臂）；b) 先看这两群亏损票的 ticks 页；c) 追 10 只没触发的金狗卡在哪个子句。工具：182 只读 `scripts/tmp-t313-tokens.cjs` / `scripts/tmp-t315-p24.cjs`（按腿拉信号 + 留痕）/ `scripts/tmp-t315-sigs.cjs` / `scripts/tmp-t315-gates.cjs`；本地 `scripts/mm-shape-study/t31-early-liq-bare.cjs`（零 DB，CONFIG 填实验 id）。

**T315 续三 用户理念三层 + 20 张标注 + 关 famous 卖出冻结重跑：把好票卖在低点的不是 famous 冻结，而是「捆绑拉盘-作弊离场」腿（2026-12-09；只读分析 + 回测，未改代码 / 包 / 注册表）**

*用户理念*（看「做市块密度 ≥60」命中 20 张信号页后，三段原话）：①「捆绑交易的占比只是表象。给我的感觉是，好票的流动性是逐步释放的，就是每个区块都比较饱满，坏票则是区块流动性严重不均衡」；②「好票主要的形态分为两种，一种是慢速拉盘，也就是流动性缓慢均匀释放，另一种是拉盘后（可以速度比较快）横盘，本质也是流动性慢速释放。基本理念是，流动性不能集中在购买前。此外，如果流动性不够，意味着不够强势也不要搞。强势币的回调没问题，但是弱势币就不要了」；③「流动性均匀释放是本质，但是也可能是大量流动性均匀释放，拉盘速度本身不慢，但是较为均衡」（**速度与总量都不是约束**）。标注 10 张（消息以「；」结尾，未标 ≠ 好）：Q/EDGE `0x3df069aa4fc2eaf8a2934c3ef0fcc28f65e37777` 买入力量首 block 占比太大 / MoneyMon `0x3bc61211f0ea8b59d405347f0e3d266a56d27777` 深跌豁免 / 月球币 `0x05fb75f4882501db15df080e483c673806fe7777`、比特币永存 `0x8d4c7449cb841998b28dcd0bca4266c32a537777`、PQC `0x59da2f3c09e5108f2a9845ce0b9b0384b61a7777` 不均衡 / SEPE `0xb4e52c54a140c2b2d5dda89de66cf88d84f77777` 严重不均衡 / SATOSHI `0x110a69779beb68c1232b307d26091df297407777`、นับตังค์ `0x298867db49c74c625aa717206946bad44e227777`、外卖行者 `0xbeab3e454ca3a224bae54a4535198ea939e67777`、甲亢哥 `0xe2bba30f9d5323c10d5be6956718976be5ae7777` 不强势；清单 `data/type-study/out/open-tabs/t315-p24-dens60-20-rows.json`，标注 `data/type-study/t315-early-liq/labels-20261209-dens60.json`（`data/` 不进 git）。⚠「深跌豁免」我读作卖出侧意思（已向用户求证，未答复）。

*买点前逐块流动性核对*（工具 `scripts/tmp-t315-blocks-pop.cjs`：P24 全部成交 556 票按引擎买点时刻的累计买 / 卖额校准截到 fire 那一笔〔校准成功率 ≈93%〕，逐秒 / 逐块成交额；候选量 `scripts/mm-shape-study/t32-liq-metrics.cjs`）：
- **「流动性不能集中在购买前」成立**：密度 ≥60、买前 30s 成交额 ≥4.56 之外新增「快速拉升 ∧ 买前已从高点回撤 ≥12%」（速度 = 买点涨幅 ÷ 票龄 ≥10.4%/秒；70 回合，胜率 18% / 22%，−1.26 / −0.91 B；比特币永存形状：冲到 +233%、3 B 卖出块砸回 +79%、反弹到 +105% 触发）；三标记并集 98 / 89 回合 −2.69 / −2.45 B，其余 188 / 176 回合 +5.70 / +3.20 B；买时正在回落（买前 3 秒价格比买点高 ≥10%）13 张 0 胜。
- **「均衡度」做不成买点条件**：逐秒成交额的峰值占比 / 前 2 秒占比 / 基尼 / 变异系数 / 首秒后规模比等，w1 / w2 方向不一致；固定票龄 5~7 秒档（157 票）后仍不一致——用户眼里的「不均衡」数值上最贴近做市块密度。
- **「流动性不够 = 不强势」不支持**：薄量组（每秒成交额低于合并中位 0.245 B）胜率 41% / 34%，高于厚量组 34% / 26%；「慢 ∧ 薄」78 / 82 票 w1 +1.97 B、w2 −0.69 B。
- **「拉盘后横盘」不比仍在拉升好**：买前 3 秒价格在买点 ±10% 内 81 / 66 票 +2.5% / −4.9%，仍在拉升 108 / 107 票 +6.1% / +8.1%。
- 买点侧「强势币的回调没问题」与数据相反：快速拉升 ∧ 买前回撤 ≥12% 是最差的一群；买入后拿着不卖属卖出侧，未量。

*测试口径调整 → t315c*（用户：「现在因为有 famous 买入则卖出冻结的机制，导致很多好票没有在高点位卖出，反而卖在了低点。famous 卖出冻结对于整体效果可能有意义，但是对于测试有时候会搞偏，建议是测试中先把 famous 买入导致的卖出冻结先关闭」）：基线 + 全豁免新臂各三窗，全带 `--sell-policy '{"*":{"famousHold":"skip"}}'`（启动行「不拦 famousHold」5 次、日志 famous_hold 拦截 0 条；smartHold 未动）；六次回测完整性三条全 0。

| 净额 | famous 冻结开（旧） | famous 冻结关（t315c） |
|---|---|---|
| 基线 金狗 / w1 / w2 | +1.8802 / +1.0470 / +1.7609 B | `4758c5b1` +1.8429 / `c5ba8551` +1.0343 / `7fc96ac3` +1.7280 B |
| 新臂 金狗 / w1 / w2 | +15.5520 / +4.8757 / +2.3541 B | `a586d2f2` +12.1938 / `ddd58883` +4.8760 / `c91f0b07` +0.9157 B |

**与预期相反**：金狗集合上冻结在帮忙（关掉后新臂 −3.36 B：更好 1 张 Σ+0.02、更差 8 张 Σ−3.38——龙井两张 −0.95 / −0.70 B、币安先生 −0.58、Ollie −0.50、GrokBot −0.33、春绿蛙 +0.2012 → −0.0540）；w1 持平（346 张里更好 22 张 Σ+0.79、更差 9 张 Σ−0.79）；w2 −1.44 B。买点不变（P24 成交信号逐笔相同）→ 干净盈亏上复核，上列五条结论全部不变（并集 w1 −2.31 / w2 −2.24 B，其余 +5.32 / +1.36 B）。

*真正把好票卖在低点的是「捆绑拉盘-作弊离场」腿*（famous 冻结反而在挡它）：春绿蛙 `0x1c61595724a8e8aa3b57fd5743a129d92fd37777` 冻结开被 famous_hold 等门拦下 → +132% / +163% 止盈；冻结关 → 买入后 124s 被捆绑离场腿全清在 −27%，之后又涨 4 倍。币安先生 `0x7d94c57300e138814616edd181c2b6f6ff197777` 冻结关 → 买入后 4s 全清在 +25.6%，之后毕业 +317%。该腿（`entryBundleBuyClusters >= 2 AND entryBundlePairGapSec <= 30 AND (marketCap < 27 OR marketCap IS NULL)`）在基线臂两种口径 0 次触发，**只在新臂持仓上触发**（冻结关 98 笔 = w1 41 / w2 44 / 金狗 13；冻结开 64 笔）——新腿判据本就选大户 / 捆绑占比高的票。成交卖出浮盈中位 +30%、持仓中位 29~33s；卖后币价继续创新高 63 / 98（其后 ≥+100% 的 42 笔），但卖后最低中位 −33%（拿着会先挨止损，静态不定论）。卖飞集中在：只两个簇（71 笔里 52 笔卖后见顶；≥3 簇 27 笔里 11 笔）、触发时最新 tick 是买单（77 笔里 54；最新是卖单 21 笔里 9）、chg5 > 0（62 笔里 47）、卖出浮盈 ≥30%（48 笔里 36）、市值 13.4~27 B（65 笔里 49）；卖对的是浮盈 <0、市值 8~13.4 B、价格正在回落的那批。新臂首买持仓的首笔卖出（冻结关，两窗）：下跌止损A 243（胜 44，净 −7.76 B）／断流止损 78（+0.37）／捆绑离场 67（胜 55，+3.58）／尖刺上涨 1 卡 43（+4.31）／下跌止损B 39（−1.95）／F 31（−0.47）／硬止损 22（−1.72）／收益100%止盈 10（+3.21）／毕业 7（+3.39）。

*工具*：182 只读 `scripts/tmp-t315-blocks.cjs`（单票逐块表 + 卖出信号）/ `scripts/tmp-t315-selllegs.cjs`（成交卖信号）/ `scripts/tmp-t315-path.cjs`（买后 30 分钟路径）。⚠**大输出经管道（`| grep`）会在 64KB 处被截断**（65537 字节、JSON 断在中间）——工具一律 `fs.writeFileSync` 直接写文件。⚠实验名「t315c基线-…」与「t315c新臂-…」并排，用户曾把基线 `c5ba8551`（71 票 / 188 笔）当成新臂问「交易数怎么少这么多」。

**T315 续四 捆绑拉盘离场腿簇数线 2 → 3（主包 v107 → v108；2026-12-09 用户「“捆绑拉盘离场腿” 提升一下要求吧」→ 看到金狗窗首臂结果后裁定「那就改成 ≥3 簇」）**

*改动*：主包卖腿 `bundlePumpExit`（`sell_16_2`）condition `entryBundleBuyClusters >= 2 AND …` → **`entryBundleBuyClusters >= 3 AND entryBundlePairGapSec <= 30 AND (marketCap < 27 OR marketCap IS NULL)`**；cards all / bypassDebounce / P2 / 冷却 10s / 位置 id 不变；纯策略包改动零代码（FA 两键不动）。单测 `test/_test_t280g_bundle_pump_exit.cjs` 按新口径改写（40 通过）：凡「两簇 → 触发」的断言（A4 / B2 / B8 / B8b / D0 / D3 / D8 / E1 / E3 / C2）改成「两簇不触发 ∧ T288 口径在同一张因子表上为 true」，正向路径由 B2 续 / **D3b（两阶段喂食下第三簇乱序回填 → 3 簇触发）** / E1b / F 段承担；F1 = ★事故现场反证（新臂持仓形状两簇 → 现行 false、T288 口径 true）。⚠**原案源 0x8ea194「两簇 9 钱包、间隔 2s」形状自此不再触发**（用户知情）。

*三臂引擎对拍*（口径 = 新臂全豁免 + famous 冻结关；参照 = t315c 新臂；对拍包 = 主包 v107 整包克隆只改该腿，`scripts/tmp-t315-bp-pack.cjs` 回读断言；九次回测完整性三条全 0）：

| 臂 | 金狗 68 | w1 36h | w2 36h | Δ 合计（对参照） |
|---|---|---|---|---|
| 参照：原腿（≥2 簇） | `a586d2f2` +12.1938 B | `ddd58883` +4.8760 B | `c91f0b07` +0.9157 B | — |
| **≥3 簇（采用）** | `b521c200` **+12.8639 B**（+0.67） | `c0a44ace` **+4.3186 B**（−0.56） | `57a4bf35` **+1.6770 B**（+0.76） | **+0.87 B** |

金狗与 w2 变好、w1 变差。对拍口径是 famous 冻结关；缺省口径（冻结开）下未单独对拍——基线臂本腿 0 次触发，对现行实验零影响。
