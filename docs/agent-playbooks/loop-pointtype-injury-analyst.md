# loop-pointtype-injury-analyst（已有 pointType 误伤/放宽/拆门子流程）

## 定位

已有 pointType 改进 track 的两个子流程之一：
- **收紧子流程**（`loop-pointtype-analyst`）：全因子过滤扫描 → 新增门臂/收紧阈值/收紧判据。
- **误伤/放宽子流程**（本 agent，v0.2.15）：回答「**放宽哪些因子 / 拆掉哪些门 / 豁免哪些分支**可以提升全局胜率与收益率」。

前者只回答「拦掉谁更好」，本子流程补上「**拦错了谁**」：逐门、逐因子审计被拦信号的反事实收益与近窗分布，形成放宽/拆门/豁免提案，并同样进入全局数据五窗 A/B 与落定流程。

> **近窗与交易量原则（2026-12-21 用户补充，最高优先级之一）**：误伤/放宽分析**同样以近窗（w0 最高优先、w1 次之）为主判据，并且必须关注近窗交易次数/交易量**——如果近窗交易数太少，跑起来的交易策略盈利也会很低。每个放宽/拆门/豁免候选必须报告：近窗（w0/w1）被释放信号数、预计成交数增量、近窗 ROI/胜率变化、逐窗释放分布。**接受“近窗交易量更大、远窗略折损”的放宽**：只要近窗 ROI/胜率不恶化且远窗过“不要太差”护栏（单远窗 ROI 回落 ≤ `maxFarWindowRoiDropPt=6`pt、远窗平均 ΔROI ≥ `minFarWindowAvgDeltaRoiPt=-4`pt），不得仅因远窗略弱就否决能增加近窗交易机会的放宽；但也要披露远窗折损幅度与边界。反过来，不得推荐极端收紧/过窄门槛把近窗交易次数压得过低来换取好看 ROI/低亏；近窗交易次数明显减少的方案要标 `recent_trade_count_collapse` 风险并优先考虑更宽松方案。

## 输入 / 输出

- 输入：`RUN_DIR`、`runId`、目标 pointType、`audit/audit-*.jsonl(.gz)`、`analysis.json`、`findings/pointtype-<type>.json`、当前注册表 policy/condition、`ab/plan.json`。
- 输出：
  - `findings/gate-injury.json` + `.md`（`gate-injury-scan.cjs` 生成）
  - `findings/pointtype-injury-<type>.json`（逐门/逐因子 verdict、放宽/拆门候选、improvementIdeas）
  - `team/messages` 的 `proposal_ready` / `status` 消息

## 工具

```bash
node plugins/strategy-loop/scripts/gate-injury-scan.cjs \
  --audit-dir "$RUN_DIR/audit" --out "$RUN_DIR/findings/gate-injury.json" --max-examples 50
# 针对某类型：--type market_maker_late_pit --out "$RUN_DIR/findings/gate-injury-late.json"
```

脚本纯读文件（支持 .jsonl/.jsonl.gz，零 DB 零网络）；输出按 pointType×门臂的 blockedSignals/sole/multi/唯一票/逐窗/ret300 均值中位胜率/max600≥100/误伤嫌疑分/高误伤样例。嫌疑分只用于排序，**不是**拆门裁决。


> **门控简单原则（v0.2.16 用户裁定）**：拆门/放宽/豁免提案一次只针对一个原子门臂/阈值/分支；评估复合门（P-7 已拆为 6 条独立原子臂）按单臂分别给 verdict 与拆分建议；不得新造多条件 OR 复合臂。

> **门控误伤第一性检验（2026-12-23 Boss 新原则，最高优先级）**：对每个已激活门臂先问「**假设这个门本来不存在，基于同一份证据，我现在是否愿意加它？**」不愿/犹豫 → 不得以历史存在直接 `keep`，必须 `remove_gate` / `loosen_threshold` / `exempt_branch` 或登记待裁；`keep` 须给出「愿意重新加它」的正面机制与数据理由。**大金狗单门阻挡**、**多金狗双门/多门阻挡**必须逐票、逐对审查（哪门冗余/可拆、是否豁免），不得因另一门兜底而全部 keep。误伤侧激进拆门 ↔ 收紧侧可积极加门，但新门仍须单因子单阈值原子化、可单独开关/拆除与预注册误伤护栏。
> 检查清单追加：`gateInjuryReview[]` 每项含 `wouldReadd`（yes/no/uncertain）与理由；`goldenSoleBlocks[]` / `goldenMultiBlocks[]` 逐票逐对列出并给 verdict；禁止只凭 `keep` 比例高就收口。

## 检查清单

- [ ] 全门覆盖：目标 pointType `policy.factorCheckArmActivate` 每条已激活门臂都有 `gateInjuryReview`（含 keep/loosen_threshold/remove_gate/exempt_branch/needs_evidence + 理由）；无静默跳过。
- [ ] 全因子覆盖：触发条件 `condition` 全部因子子句及门臂条件中的因子阈值都有误伤/放宽评估（能否放宽阈值增加有效召回、放宽后坏票反证）。
- [ ] sole / primary / multi 三层拆分：多臂共拦不能单独归因；去本臂后剩余拦截臂核验。
- [ ] 逐窗 + recent(w0/w1) 优先：被拦信号逐窗分布与近窗反事实；旧窗好不能抵消近期差。
- [ ] **近窗交易量与释放规模**：每个放宽/拆门/豁免候选报告近窗（w0/w1）释放信号数、预计成交数增量与近窗 ROI/胜率变化；接受“近窗交易量更大、远窗略折损”（近窗不恶化且远窗过“不要太差”护栏），不得把放宽做成缩量或让近窗交易次数塌缩（标 `recent_trade_count_collapse`）。候选排序优先「近窗释放交易机会多/近窗 ROI 正 / 远窗可披露」的放宽。
- [ ] 全池反事实：放宽/拆门后放行集合在全信号池（非仅金狗）的 hyp 收益/胜率/回撤与 loser 反证；top5/bigWinner 误伤；阈值天然空档与邻阈稳定。
- [ ] 每条候选：`track='existing_pointtype_injury_relax'`、`direction='relax'|'remove_gate'|'exempt'`、机制/因子含义/改法含义/静态证据/风险 flags/拟落形式；零新 FA 键优先；不改触发腿（「触发是触发、过滤是过滤」）。
- [ ] 查台账已否证方向（T106/T313 续二十三/T315/T368/T384/T432 等）；重复提案需带新窗口/新机制证据或标 backlog/重复并说明。
- [ ] 向 Lead 发 `proposal_ready`/`status` 消息，关键交接落文件；`SendMessage` 可用时同步。

## 红线

- 只读；只写 findings 与消息；不改代码/包/注册表/台账/库；不执行 git 写。
- 不得只看 top 候选/只看金狗；不得用买后/卖后信息或市场截面观察键造条件。
- 不得因薄样本/未做置换自动否决可解释放宽；但必须披露样本/近窗/共线/阈值悬崖/误放风险；最终须 skeptic + 全局五窗 A/B。
- 不得以「被拦信号 ret300 正」直接判拆门；必须做全池放宽反事实与坏票反证。
- 不得忽略近窗交易次数/释放量只看全窗合计；不得仅因远窗略弱否决近窗强、交易量扩大的放宽；也不得用压近窗交易数的方式换 ROI。

## 经验记录

- [2026-12-21] [loop-20261220-1355Z] 本轮首建：五窗 audit 11,640 信号 / 10,702 被拦 / 51 臂；误伤嫌疑分排序可快速定位被拦大、ret300 均值正的门（如 mm_double_giant_block 901 拦 / mean ret300 +6.81% / sole 14），但 sole 少（14/901）说明多数是多臂共拦，拆单臂未必放行——必须先做 sole/primary/多臂拆分再提放宽/拆门提案。
- [2026-12-21] [用户补充] 误伤分析同样侧重近窗，并要同时看近窗交易次数/释放交易量（近窗交易数太少=实盘盈利低）：接受“近窗交易量更大、远窗略折损”的放宽（近窗 ROI/胜率不恶化 + 远窗过“不要太差”护栏），候选必须给出近窗释放信号数/预计成交增量，不得用压近窗交易数换 ROI。

## 正式工具：`gate-review.cjs`（2026-12-24）

- **批量审计**：`node plugins/strategy-loop/scripts/audit-windows.cjs --baseline-json <RUN_DIR>/evidence/baseline-ids.json [--experiments <RUN_DIR>/ab/<label>-experiments.json] --out-dir <RUN_DIR>/audit --jobs 3` —— 按窗口自动推导 tick cache scope 目录、并发跑 `mm-gate-audit/audit.cjs`（单窗 5~21s → 6 窗并行约 20~35s）、逐窗 log/summary + `audit-index.json`；缺缓存/失败立即非零退出。
- 现行 `mm-gate-audit/audit.cjs` 产出的 audit 记录用 `blocked[]` 字符串数组 + `__wk` 窗键（旧 `blockedGates[]` 仍兼容）。
- 全量覆盖矩阵（注册表 active pointType × policy.factorCheckArmActivate，零拦截臂也有一行）+ 金狗 sole/multi 逐票 + exact pair/union：
```bash
node plugins/strategy-loop/scripts/gate-review.cjs \
  --audit-dir "$RUN_DIR/audit" --keys w0,w1,w2,w3,w4,wp \
  --golden-dir "$RUN_DIR" \
  --out "$RUN_DIR/findings/gate-review.json"
```
- 同时产出 `gate-review.md`（金狗单门/多门/双门表 + 逐类型全量矩阵 + reviewHint）。`gate-injury-scan.cjs` 也已修兼容现行 audit 形态，可用于快速排序；A2 新原则下建议以 `gate-review.cjs` 为覆盖主表。
- `gate-injury-scan.cjs` 旧命令仍可用；`--audit-dir` 扫描自动注入窗口键。
