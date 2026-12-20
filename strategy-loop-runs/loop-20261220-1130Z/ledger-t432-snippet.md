
## T432 五条可解释弱腿门控候选 + 金狗误伤修改提案（FP142 / PT283；2026-12-20 loop-20261220-1130Z）

- **来源**：strategy-loop 迭代 loop-20261220-1130Z（propose → 用户要求补 pointType 交易理念/金狗误伤分析/重跑流程 → 5 轮单变量五窗 A/B）。完整报告 strategy-loop-runs/loop-20261220-1130Z/report.md。
- **实现**（C0 8b3e1573，FP141→FP142）：factor-pre-buy-check.js 新增 5 条显式激活臂（零新 FA 键、键缺席/非有限数 fail-open）：high_hold_sell_tick_heavy（buyCountRatioPct<=56.71）、high_hold_act90_heavy（actTotalBnb90s>=6.7491）、mm_reg_blk_net_buy_weak（blkNetBuyRatioPct<=50.59）、mm_reg_act15s_overheated（actTotalBnb15s>=3.9669）、mm_reg_post_gap_buy_thin（legPostGapBuyBnb<=0.594 ∧ legMaxGapSec>0，按 skeptic requiredChanges 修正证据门）；信号页镜像 + 模板 ?v=498。
- **五窗 A/B（对照 C0 8b3e1573 PT282/FP142，588 回合 / 40.14% / 18.57% / +21.8395B；五窗串行 FROZEN_MODE=all/MAX_CONCURRENT=1，10 套实验完整性四条全 0）**：
  - P1 [b0921aa3] high_hold_sell_tick_heavy：19.84% / 40.36% / +22.2200B，ΔROI +1.27pt，5/5 窗（+0.14/+1.93/+1.39/+1.31/+2.15），recent +0.87pt，缩量4.76%，top5/big/毕业误伤0 → auto land，已并入 main（PT283）。
  - P2 [9641fc23] high_hold_act90_heavy：19.68% / 41.02% / +22.3568B，ΔROI +1.11pt，4/5 窗（w3 −0.64），recent +1.14pt，缩量3.4%，top5 0；bigWinnerMiss=1=QI（w3，ROI 116%，wss_events graduation 2026-12-13T04:50:56Z）→ hold_for_user（不落定）。
  - P3 [beafcc48] mm_reg_blk_net_buy_weak：20.50% / 41.40% / +22.1779B，ΔROI +1.93pt，5/5 窗（+1.23/+2.08/+0.97/+1.33/+4.53），recent +1.53pt，缩量7.99%，top5/big/毕业0 → auto land，已并入 main（PT283）。
  - P4 [1d900974] mm_reg_act15s_overheated：21.04% / 41.98% / +22.0454B，ΔROI +2.47pt，5/5 窗（+0.65/+2.81/+2.56/+1.81/+4.07），recent +1.59pt，缩量10.88%，top5 0；bigWinnerMiss=1=筷子（w4，ROI 119%，仅 token_create 非毕业，graduationMiss=0）→ auto land，已并入 main（PT283）（Boss 上线时可选择不上该臂）。
  - P5 [becac7e8] mm_reg_post_gap_buy_thin：19.18% / 40.95% / +21.8217B，ΔROI +0.61pt（<1pt 门槛）/净 −0.0178B，recent +0.66pt，5/5 窗但幅度不足 → autoDecision reject，不落定。
- **落定**：main 集成 C0（FP142 五臂实现均未激活）+ 仅激活 P1（HHR）与 P3/P4（regular），PT282→PT283；主包 trading-standard-v1 v175 零部署；实盘进程未重启（当前仍载 PT282/FP141；是否重启及上线哪些由 Boss 决策）。
- **金狗误伤分析与修改提案（数据验证，非引擎 A/B）**：findings/golden-dog-mis-injury.json/md：当前五窗全信号审计 5,627 BUY signals / B 桶金狗 69 地址；新提案 G-P-20261220-1 mm_giant_buy_block 3→5 BNB（放行 sole 7 信号 hyp300 +0.777B，3 个 max600≥100%，放行金狗 Pampuh/我在北京）、G-P-20261220-2 high_hold_peak_dry 8→6（+1.037B，2 金狗 串子/福咩咩，w4 -0.108）、G-P-20261220-3 high_hold_gap90 90→180s（+0.363B，1 金狗 未央央）→ 下一轮 A/B 优先；历史 GD-P-1/2 等已否决方向不重提。
- **插件/流程**：按用户 2026-12-20 修正——skeptic 只挡无法解释的数据趋势（薄样本/缩量仅风险披露）；提案=待验证设想、A/B 必经、最终实盘上线由 Boss 决策；每轮 3-5 个 A/B；大报告逐提案解释因子/改法/理由+pointType 交易理念/数据+金狗误伤分析专节（插件 v0.2.11+）。
