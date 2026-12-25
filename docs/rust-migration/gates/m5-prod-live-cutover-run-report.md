# M5 生产 live 直接切换运行报告（JS → Rust；维护窗；直接绑定 `a000d92c`）

- 日期：2026-12-25（UTC 09:01–09:09+；切换后持续运行）
- 用户授权：2026-12-25「测试通过以后，我建议直接替换实盘实验（我迟早也要替换），只是注意额度要对齐」「继续推进，完成后直接切换实盘」；维护窗复用同执行器钱包方案此前已获授权。
- 切换对象：既有生产 live 实验 `a000d92c-a5d9-46f2-96e1-b69de60ad3cc`（`live-20261224-r2a-s2`，`both`，v185 主包，12 激活点位类型，perCardBNB 0.001）——**同一实验 id 直接替换引擎**，不新建实验行；canary `2cc7a481` 保持 stopped 留行。
- 二进制：182 隔离 worktree `/home/ubuntu/rm-live-cutover`（detached `085ee1212`，含 `fee700b96` R1/异步 RPC + `3b436ffff` snapshot 编码 + `1442218bf` B-LIVE-2 StatsProvider）；release `richer-cli` sha256 `cbf51d4f6df5e3a158f6ac42c23ef96c43ef6b85d3e755e5b9235c7a5e9a1959`；`status` 打印 `migrationStage=M7-rust-default/defaultLanguage=rust`。构建后 main 仅追加文档/JS 脚本整理提交，Rust 引擎代码未变。
- 结论：**切换成功**——Rust 引擎已经独占生产 live 写者；启动/名单/额度/采集/流式 quote-map/统计 provider 全部就绪；**已实测真实买入并成功卖出闭环**（额度精确 4 卡×0.001=0.004 BNB），完整性三条全 0；无 JS 引擎进程并发。**仍留档残余**：预热期 2–3min 窄阈值滞后风险、G2/G3/G5 缺口、生产实盘 SIGTERM 优雅停尚未实测（单测已覆盖；停机/回滚前再演练）。

## 1. 切换时间线（UTC）

| 时间 | 动作/证据 |
|---|---|
| 09:01:12Z | 向生产 JS live PID 3741395 发 `SIGTERM`；2s 内优雅停止（`🛑 WSS 事件驱动引擎已停止`、`updateStatus status=stopped`），锁释放、无残留引擎进程；停止前已核对 FIFO 无持仓（84 笔成交，0 open positions），钱包余额 0.623349686743977445 BNB |
| 09:01:1xZ | Rust `--dry-run --approve-live --force` 通过（RC=0）：11 名单加载（351/51/41/5/213/1734/829/6/5271/0/0）、G4 启动摘要（v185/479f3109、11 买/40 卖腿、卡牌 true perCardBNB=0.001、12/29 类型、SPT8 7、PT333/CF1/FP183/AF3/BPF3）、FA preFilter 11 区间、live 交易器就绪、持仓恢复 0 代币、status 保持 stopped |
| 09:01:27Z | 启动 Rust 生产 live：`env -u RICHER_ENGINE_TEST_MODE setsid nohup richer-cli engine -e a000d92c… --approve-live --force >> logs/live-rust-a000d92c-20261225.log`；PID **4001849**；实例锁 `/tmp/richer-js-exp-a000d92c-….lock` = PID 4001849 |
| 09:01:33Z | DB `experiments.started_at=09:01:33.933Z`、`status=running`；`live 交易器就绪` 钱包 0.623349686743977445 BNB（reserve 0.01）；`live 持仓恢复完成: 0 个代币` |
| ~09:03:2xZ | 双 collector 订阅确认；TokenCreate 回填（fourmeme 1 / flap 1+回填）；**流式 quote-map 完成** `3,831,479 条 → 非BNB计价=705,357 水位=141381023`；回放 events=12；`回放缺口暂存重放 305 条（换算=71）` 全部重放；新币持续入池（无强制重连） |
| 09:07:18Z | 首条 Rust 买入信号：CZRABBIT P26（`pointType=market_maker_regular_pit` PT333；gateLayer 拦截未成交）；随后 CZRABBIT 重复信号、CZbunny P26、CB/HYbunny 等信号正常产生（与 JS 同链路留痕 `pointType/snapshot/gateLayer`） |
| 09:07:40Z | **首笔真实买入成功**：CZbunny（Flap Portal `swapExactInput(PCS quote conversion)`），`input_amount=0.004 BNB`（=4 卡×0.001），`output_amount=151,188.29470986244`，`cardTrade={before:0,cards:4,after:4}`，`metadata.pointType=market_maker_regular_pit`，tx `0x9878b0f162607bde229a7d582f8a64ddfadba8b02119c046f6f8c8cc4cf695d2`，executed_at 09:07:44.715Z |
| 09:08:11Z | **首笔真实卖出成功**：CZbunny 全清卖出 `output_amount=0.006240325553433034 BNB`，`sold_cards`/`cardTrade={before:4,cards:4,after:0}`，tx `0xbcd8b7737786d6342667ad4c68b2c5ff8a3eb0ed8d82e6715a6fc98c5238c3f5`，executed_at 09:08:15.492Z；本回合毛收益 +0.0022403 BNB（未扣 gas） |
| 09:09:12Z | 完整性三条：`[ERROR]=0 / 落库失败=0 / 因子门异常=0`；日志继续产生 BuyEval 信号；Rust 进程存活 RSS ~763MB、CPU ~8%；无 JS `main.js start-experiment` / 其他引擎进程 |

## 2. 额度对齐运行期断言（全 PASS）

| 项 | 期望（JS 生产） | Rust 实测 |
|---|---|---|
| 单笔买入金额 | `perCardBNB 0.001 × cards 4 = 0.004 BNB` | DB trades 首笔买入 `input_amount=0.004`；`cardTrade={before:0,cards:4,after:4}`；日志 `购买成功（quote 换算）实得 151188.2947…` |
| 卡账本/全清卖出 | 买 4 卡、卖全清 4 卡 | 卖出 `cardTrade={before:4,cards:4,after:0}`、`sold_cards` 清零 |
| 策略包/版本 | v185 / PT333 / FP183 / CF1 / AF3 / BPF3 / SPT8 | G4 启动摘要逐字一致；数据库 signal metadata `pointType.version=PT333`、snapshot 关键键非空 |
| 激活点位/买腿 | 12 类型 / 11 激活买腿 / 40 卖腿 | G4 摘要 `买腿=11 卖腿=40 点位类型激活=12/29 停用专属腿=11 卖出点位类型激活=7` |
| 名单 | 9 roster + DB smartBot/sniper | 11 条加载日志计数 351/51/41/5/213/1734/829/6/5271/0/0 |
| 风控/资金 | reserve 0.01、滑点 20%、gas 竞价 4×/0.2 gwei 起/上限 10 gwei、高税 300bps | 启动日志一致；钱包余额 0.62335 BNB、持仓恢复 0 代币 |
| 买入信号帽/冷却/去抖 | 15/3000ms/200ms/1000ms | G4 摘要 `debounce=200ms/1000ms`；源码配置经 cutover 预检核对（报告 `m5-prod-live-cutover-prep.md`） |
| 统计 provider | 30min interval 写 `experiments.stats` | 已注入 `ProdStatsProvider`（B-LIVE-2 QA PASS）；切换后首轮 30min 定时待观察（09:31Z 左右） |

## 3. 残余/后续

1. **预热期残余**：Rust 重启后约 2–3min 内 quote-map 流式加载/回放期间，窄阈值信号仍可能出现滞后（QA 复核的既知残余）；本次首笔成交发生在 quote-map 完成后（09:07），稳态正常。后续迭代可继续异步化启动窗口内 DB/helper 调用。
2. **G2/G3/G5**：`txReceiptViaWss` 未接线（快轮询回执可用）、live 不写 `config.strategyResolved` 审计、`metadata.trendFactors` 键集差（仅展示/离线分析）；均非阻断，留档。
3. **生产 SIGTERM 演练**：Rust live 的单信号优雅停尚未在生产执行（隔离/单测已覆盖）；下次维护停/回滚时按 runbook 实测并记录。
4. **回滚路径**：若出现异常，单次 `SIGTERM 4001849` → 确认 stopped/锁释放 → 182 主树 `node main.js start-experiment -e a000d92c… --force`（JS 旧入口保留；legacy tag `legacy-js-final-20261225`）；所有实验行保留（`a000d92c`、canary `2cc7a481`、虚拟影子 `5dec39ed`/`e707a813`/`3813b551`/`32760c4b` 等未删）。
5. **运行态**：worktree `/home/ubuntu/rm-live-cutover`（保留 `.env` 600 供重启）；日志 `/home/ubuntu/rm-live-cutover/logs/live-rust-a000d92c-20261225.log`；主树 `/home/ubuntu/richer-js` HEAD `3edb9f6e3` 未动。

## 4. 关联证据

- 预检/runbook：`m5-prod-live-cutover-prep.md`
- R1/时序修复：`m5-live-trigger-timing-report.md`、`qa-m5-live-r1-timing-verification.md`
- B-LIVE-2 统计：`m5-live-zero-trigger-fix-report.md`、`qa-m5-live-stats-provider-verification.md`
- 首次 canary（FAIL，历史）：`m5-live-canary-run-report.md`

## 5. 切换后持续观察（2026-12-25 09:31Z 更新）

- **第 3 轮真实买卖**：09:30:33Z 买入 光（`0.004 BNB` = 4×0.001，cards 0→4）→ 09:30:57Z 卖出全清（`0.003013874782 BNB`，cards 4→0）；切换后累计 6 笔真实成交（3 买 3 卖），全部额度精确 0.004 BNB/笔。
- **首轮 30min 统计写入成功**：09:31:35Z 日志 `统计已保存`；DB `experiments.stats` 更新为 `{winRate:20.4545…, bnbChange:-0.022278…, lossCount:35, profitCount:9, tokenCount:44, totalSpent:0.176…, totalReturn:-12.658…, totalReceived:0.153721…, calculatedAt:2026-12-25T09:31:35.284Z}`（9 键齐全；B-LIVE-2 `ProdStatsProvider` 在生产实测通过，无 `计算统计数据失败`）。
- 完整性三条仍为 `[ERROR]=0 / 落库失败=0 / 因子门异常=0`；PID 4001849 存活（30min+），RSS ~808MB。
