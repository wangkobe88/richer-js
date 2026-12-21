# 改进点最终结论表 · loop-20261221-0513Z（金狗召回优化）

| 编号 | 类型 | 业务理解 | 数据支持 | 验证结果 | 最终结论 |
|---|---|---|---|---|---|
| GD-DEF-20261221 | definition | 金狗不能只看最高收益率；流水盘/高市值流水盘/拉高出货盘与 <4 块极速出内盘票不算金狗 | w0 profile 16546→56 只；w1 19491→78 只；仅 <4 块剔除（两窗均 0）；4~100 块（如表弟49/活出个羊51/电子羊50）均算金狗 | main c76a1271 + 0c865b46；lib/run/config/playbook 同步；单测 32 项通过 | **landed** |
| GD-RECALL-20261221-0 | recall_review | 本轮 w0+w1 金狗召回优化（Track B，修正口径） | 134 只金狗（A22/B69/D3 43）；57 臂 keep54/needs3/exempt0/remove0；6 形态全不立项；18 near-misses；0 候选 | 无提案→不进入 skeptic/A/B；无落定 | **observed_no_candidate** |
| GD-OBS-1 | observation | 低 ROI 根因：普通成交 ROI 仅 3.32%，A 金狗 22 只占利润 88.6% 且多数被卖腿提前截断 | 合并 94 回合 ROI22.22%；A22 ROI84.08% 17/22 胜、占利润88.6%；truncated 16/failed 5/real_capture 1；普通池72笔 +0.4776B/ROI3.32%（28/72胜） | 仅静态诊断，下一步买点/卖侧优化线索 | **observation** |
| GD-OBS-2 | observation | B 桶 69 只全部被 fp 臂拦（HHR48/做市19/早买2），多数多臂共拦；逐臂放宽无跨窗全池正证据 | w0 HHR22/做市3/早买1；w1 HHR26/做市16/早买1；thin_turnover 合并sole n6 +35.39% 但 AF 0/6 放行；peak_dry w0+50.45% vs w1−6.01%（三度 A/B reject）；60s_band 合并sole ex2 −5.10%；net_buy_negative ex2 −46.68%；dev_partial_sell ex2 −53.09%；dev_unwound sole n2 全负 | 不提案、不放宽 | **keep** |
| GD-OBS-3 | observation | D3 43 只触发层盲区（低活跃长尾/高活跃急拉/中高活跃回调），六形态均不立项 | low_activity_longtail16/high_activity_spike_ladder15/mid_high_pullback5/low_activity_slow_heat4/mid_high_steady3；replayHits=[]；前轮 GD-SHAPE 已否证 | 不立项；留待更多窗口/样本 | **rejected_no_viability** |
| GD-DEFERRED | observation | 3 条 needs_evidence 留观察（不进 A/B） | high_hold_gap90、high_hold_thin_turnover、mm_recent_block_rise（详见 deferredNeedsEvidence） | deferredNeedsEvidence only | **deferred** |

`recallProposals=[]`、`candidates=[]`；快出内盘口径修正为 `<4` 块（4~100 块算金狗）。详细逐臂/形态/逐只证据见 `findings/`、`review/`。
