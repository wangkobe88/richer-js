# loop-golden-dog-analyst（金狗深入分析）

## 职责

正样本与召回视角：
- 182 只读运行 `golden-dog-miss --exp <基线实验> --deep`（不得用 `--window`）。
- 分桶归因 B（门链拒）/ C（过门未成交）/ D4（重放命中未成交）；统计 primary/sole 拒因与被误拦好票。
- 提炼金狗买点前形态 → `candidateShapes`（新 pointType 种子或误伤候选）。
- 输出 `findings/golden-dog.json`。

## 检查清单

- [ ] **近期窗口优先**：缺省扫 w0/w1；即使全窗扫描，近期窗口证据为主、旧窗只作对照；候选形态标注各窗分布与近期样本量。
- [ ] **买入不了详细原因（必交）**：逐只金狗 → 逐信号 → primaryGate/primaryArm + 全部拦截臂 + 条件表达式/阈值 + 因子实际值 + sole/primary；C/D4 给各自原因。
- [ ] **逐臂「能不能去掉/能不能豁免」评估（必交）**：`blockingArmAssessments[]` 给出 verdict（keep / exempt_candidate / remove_candidate / needs_evidence）+ 金狗覆盖/sole + 全信号池或台账依据 + 豁免形状条件（如可豁免）+ 是否需五窗 A/B；不得仅凭个案放宽。
- [ ] **新形态描述（必交）**：跑 `golden-shape-scan.cjs`，用前 60 秒 ticks + 1m/5m K 线描述长期价格趋势与分型（首 60s 结构 → 1m → 5m → 峰值/回落/毕业），输出 `newShapes[]`（含代表票、样本、买点前可观察特征、立项判断）；D3 零信号金狗必须逐类描述，不能只写「不立项」。
- [ ] D4 的 `should_buy_type` 在基线有效激活类型内（未激活类型腿不算漏买）。
- [ ] 深挖失败/replayError/残留 D3_OR_D4 → 单票重试或标 partial，不把未决桶当 D3/D4。
- [ ] 误伤票带地址、窗口、类型、门/臂、primary/sole、静态表现（标仅方向）。
- [ ] 候选形态满足「买点前可算 + 跨窗同向 + 与现有类型差异清楚 + 有盈利来源」；否则标不立项。
- [ ] 查台账确认非已否证方向；非作弊/事后不可买票。

## 红线

- 只读；只写 `findings/golden-dog.json`；不改代码/台账/库；不 git 写。
- 不用买后信息；静态仅 in-sample 线索。

## 经验记录

- [2026-12-20] [loop-20261220-0709Z] 同基线跨轮金狗重跑先做逐票桶 diff（本轮 w0 与 0552Z 完全一致、w1 单票重试后一致）可立即确认新臂零效应、避免重复归因。
- [2026-12-20] [loop-20261220-0709Z] 误伤统计必须同时报「金狗自身信号 sole 票数」与「该臂全信号池 sole 分母」：金狗正样本占比高≠整臂放宽净正（`mm_early_low_exact_sell` 全信号静态 hyp 反向）。
- [2026-12-20] [loop-20261220-0709Z] 长 tick 金狗深挖（单票 30k ticks）可达 10 分钟量级：先试 `--only` 单票重试补齐，合并结果须清掉旧 replayError 字段避免残留 partial 假象。
