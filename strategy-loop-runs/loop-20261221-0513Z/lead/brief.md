# loop-20261221-0513Z · Lead 阶段简报（Track B 金狗召回优化）

- 模式：interactive；用户请求：**开启一轮金狗召回优化**（金狗召回独立流程）。
- 基准代码：main `2f7890f5`（含 T437 落定 PT289/FP148/SPT6/v175）；实盘 76853db3 运行中。
- 五窗 anchor：`2026-12-21T05:00:00Z`（w0 12-19 05:00~12-21 05:00 / w1 12-17~12-19 / w2 12-15~12-17 / w3 12-13~12-15 / w4 12-11~12-13；各 48h）。
- 基线实验（新建，因当前策略 T437 已落定需最新口径）：
  - w0 `f75bb97d-7898-49ad-b466-198a3a898112`
  - w1 `79dcecaa-0895-4102-b3c5-bd8ec795db39`
  - w2 `434f7ad7-754b-44e0-83e3-a65ac42a8633`
  - w3 `314ab7d1-ac31-45c1-bcb9-215f5fb33e86`
  - w4 `16b17a96-3fb4-4b8a-898c-ecb082476cc3`
- 用户补充要求：
  1. **近窗代币最高收益率数据缺失 → 跑近窗代币 profile**（最大 w0 足够），补全 `token_profiles.max_change_percent`/category。
  2. **金狗不能完全靠最高收益率判定**：流水盘 `wash` / 高市值流水盘 `high_mcap_wash` / 拉高出货盘 `pump_dump` 不算金狗；另有一批「很少几个区块以内一下子拉盘出内盘」也不能算金狗（待用近窗数据识别口径并落地过滤）。
- Track B 流程：跑 `golden-dog-miss --exp <baseline w0/w1> --deep` → 逐只归因 B/C/D + `golden-block-scan.cjs` + `golden-shape-scan.cjs` → `loop-golden-dog-analyst` → 候选（新 pointType / 现有门放宽）→ skeptic → ab-plan → 五窗 A/B → post_ab → 落定（实盘由 Boss 决策）。

## 进展（2026-12-21 05:36Z）

- 五窗基线（PT289/FP148）：335 回合 / 50.75% / ROI 31.16% / +20.8740B；w0 37 回合 / 45.9% / 14.11%。w2/w3 `WRITE_FAIL=1` 为已知 DB 瞬断（因子卖出过滤拦截行落库失败已吞，用户已确认可接受）。
- w0 profile 已重跑：16,546 token（low_activity 14592 / low_quality 1385 / wash 236 / normal 130 / quality 106 / high_mcap 92 / pump_dump 3 / high_mcap_wash 2）。
- 金狗定义更新并落 main `d1a685a4`：category 必在场 ∉{wash,high_mcap_wash,pump_dump} + 非快出内盘（create→graduation ≤100 块，剔除 活出个羊 51 块 / 表弟 49 块）。
- w0 金狗 54 只：A=6 / B=26 / D3=22（无 C/D4）；`golden-block-w0.json`、`golden-shapes-w0.json`、`audit-0513-w0.jsonl.gz` 已产出；已派发 `loop-golden-dog-analyst` 做逐只归因/逐臂评估/形态结论。
