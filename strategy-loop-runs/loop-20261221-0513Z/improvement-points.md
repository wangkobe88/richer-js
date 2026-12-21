# 改进点最终结论表 · loop-20261221-0513Z（金狗召回优化）

| 编号 | 类型 | 业务理解 | 数据支持 | 验证结果 | 最终结论 |
|---|---|---|---|---|---|
| GD-DEF-20261221 | definition | 金狗不能只看最高收益率；流水盘/高市值流水盘/拉高出货盘与极速拉盘出内盘票不是可召回金狗 | w0 补齐 16546 token profiles 后 54 只（剔快出内盘 2：表弟49块/活出个羊51块）；w1 19491 token profiles 后 68 只（剔快出内盘 10）；自然空档 49/51→227 块 | main d1a685a4；lib/run/config/playbook 同步；单测 32 项通过 | **landed** |
| GD-RECALL-20261221-0 | recall_review | 本轮 w0+w1 金狗召回优化（Track B） | 122 只金狗（A19/B66/D3 37）；56 臂 keep53/needs3/exempt0/remove0；6 形态全不立项；0 候选 | 无提案→不进入 skeptic/A/B；无落定 | **observed_no_candidate** |
| GD-OBS-1 | observation | 低 ROI 根因：普通成交 ROI 仅 3.32%，A 金狗利润贡献 67.3% 且多数被卖腿提前截断 | 合并 94 回合 ROI22.22%；A19 ROI74.02% 占利润67.3%；快出内盘3只占21.2%；余72笔普通交易 +0.4776B/ROI3.32%（28/72胜）；w0 剔 A6+Top1 余30笔 ROI3.55%；w1 其余42笔 +0.2647B/ROI3.15% | 仅静态诊断，下一步买点/卖侧优化线索 | **observation** |
| GD-OBS-2 | observation | B 桶 66 只全部被 fp 臂拦（HHR48/做市16/早买2），多数多臂共拦；逐臂放宽均无跨窗全池正证据 | w0 HHR22/做市3/早买1；w1 HHR26/做市13/早买1；60s_band 合并 sole n22 ROI−1.30%/ex-top2 −5.10%；peak_dry w0+50.45% vs w1−6.01%（已三度否决）；net_buy_negative 合并 sole ex2 −46.68%；17 near-misses 全反证 | 不提案、不放宽 | **keep** |
| GD-OBS-3 | observation | D3 37 只触发层盲区（低活跃长尾/高活跃急拉/中高活跃回调），六形态均不立项 | w0 D3 22（low_activity_longtail9/high_activity_spike_ladder5/mid_high_pullback4/mid_high_steady2/slow_heat2）；w1 D3 15；replayHits=[]；前轮 GD-SHAPE 已否证 | 不立项；留待更多窗口/样本 | **rejected_no_viability** |
| GD-DEFERRED | observation | 3 条 needs_evidence 留观察（不进 A/B） | high_hold_gap90（w0 sole n8 ROI−1.30%/ex2−5.58，w1 sole0）、high_hold_thin_turnover（合并 sole n6 +35.39% 但6/6 AF reject_low）、mm_recent_block_rise（合并 sole n3 +44.56% 但 ex2 −38.88%） | deferredNeedsEvidence only | **deferred** |

`recallProposals=[]`、`candidates=[]`；详细逐臂/形态/逐只证据见 `findings/`、`review/`。
