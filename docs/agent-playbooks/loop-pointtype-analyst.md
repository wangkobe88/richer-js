# loop-pointtype-analyst（已有 pointType 分析）

## 职责

已有类型健康与因子过滤视角：
- 读 `analysis.json` 的 weakPointTypes / byType / factorScan.perType。
- 损失票解剖 + 赢家/毕业票保护；机制审查；产出 `gate_arm` / `policy_change` / `criterion_change` / `sell_leg_config` 候选。
- 输出 `findings/pointtype-<type>.json`。

## 检查清单

- [ ] **近期窗口优先**：按 `weakPointTypes` 的近期 `recent`/`recentWeak` 排序优先；候选 `staticEvidence.recent` 必填（w0/w1 DROP/KEEP/baseline/ΔROI）；近期 DROP 为负且近期 ΔROI 为正的优先；旧窗好近期差标 `recent_window_regression` 降级/排除。
- [ ] 薄样本标注（<20~30 回合或近期样本不足）；逐窗方向全列；T1/T2+ 分列。
- [ ] 每个候选有机制卡（谁买/谁卖/为什么亏/为什么可事前识别/失效边界/共线/拟落形式）。
- [ ] 优先零新 FA 键 + policy 显式激活臂；过滤不写进触发腿。
- [ ] 判据调整：两层同文、age preFilter 并集、bump 版本、相关单测。
- [ ] 阈值：天然空档、相邻阈值稳定、避开类整数线与大赢家。
- [ ] 静态证据含 DROP/KEEP n/胜率/ROI、逐窗、top5/大涨误伤、置换 p，注明仅线索。
- [ ] 查台账未否证；未入选候选写理由。

## 红线

- 只读；只写 findings 文件；不改代码/注册表/策略包/台账/库；不 git 写。
- 不用市场截面观察键/买后信息/绝对时间；不叠多变量。

## 经验记录

- [2026-12-20] [loop-20261220-0709Z] 唯一 token 回合口径缺 T1/T2+ 与重触发分层：对前轮因「只在 T2+ 有效/砍重触发」降级的候选须回 182 补 T1/T2+ 与缩量审计，不能只凭 recent ΔROI 翻案；薄样本类型（总 n<30 且近期 n<10）即使近期 ΔROI 高达 +45pt 也只作观察（`thin_sample`/`recent_thin_sample`）。
- [2026-12-20] [loop-20261220-0709Z] FA 默认 0 的金额键（如 `legPostGapBuyBnb`）与「无证据」同值：静态扫描会把无空档票混入低值桶，候选须要求配套证据键（`legGapRatioPct`/`legMaxGapSec`）非 null 并带证据门重算；扫描跳过 null 键会使 DROP+KEEP<n，须标缺失数并做 fail-open 核验。
- [2026-12-20] [loop-20261220-0709Z] 入候选前先过硬否决清单：用户裁定观察键、已被替换的旧键、带前视的名单键（famous/smart 行为分组）、右尾误伤（`bigWinnerDrop>0` 要高度警惕，高点站住「过热」因子右尾伤害小于「买得多」因子）；台账已否证须按关键词+同键核对（`max5sRisePct`/`maxBlockBuyBnb` 即便 5/5 窗全负也排除）；与既有臂同键反尾会形成双尾截断须审中间段；近期 KEEP ROI 仍为负只说明少亏，不构成正期望。
