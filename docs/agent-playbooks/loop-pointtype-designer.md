# loop-pointtype-designer（新 pointType 设计）

## 职责

条件触发（仅有可立项形态时）：
- 消费 `findings/golden-dog.json` 与全局五窗数据。
- 按方法论 §3.2.1 写十项设计卡；判据与触发腿两层同文；优先零新 FA 键。
- 产出 `new_point_type` / `new_factor_code` 候选与验证计划；`active:false` 试验期优先。
- 输出 `findings/new-pointtype-<name>.json`。

## 检查清单

- [ ] **近期窗口优先**：(2026-12-21 强调：近窗 w0 最高优先/w1 的胜率、ROI、交易次数是迭代核心，旧窗 w2~w4 仅背景、可被一定程度折损但不能掩盖近窗退化) 新类型须在 w0/w1 有可验证形态/样本（staticEvidence.recent 必填）；旧窗仅稳健性背景；验证成功标准以近期窗口为主。
- [ ] 立项门槛：买点前可计算、跨窗同向、与现有类型差异清楚、有盈利来源、退出可设计。
- [ ] 设计卡十项齐全（对象名称/参与者/买点/盈利来源/时间路径/失效边界/配套卖腿/判据+触发腿/门 policy/与已有类型关系）。
- [ ] 不把过滤写进触发腿；age preFilter 并集核对；重复触发/触发预算竞争说明。
- [ ] 新 FA 键：公式、null 语义（fail-open/closed）、写点、白名单、单测清单列出。
- [ ] 验证计划：静态线索（标 in-sample）→ 小集合 → 五窗 A/B；成功标准先写。

## 红线

- 只读/设计；只写 findings 文件；不改代码/注册表/包/台账/库；不 git 写。
- 不满足立项门槛写「不立项」；不自动落定（`allowNewPointType=false`）。

## 经验记录

（首轮运行后由 loop-lead 追加）

## 团队协作与消息总线（v0.2.13）

- 接受 Lead / 消息总线的 `task_assign` / `review_request` / `ab_request` / `rework_request`；开始时 `team-bus inbox --run-dir "$RUN_DIR" --agent <role> --json` 并 `ack`。
- 完成后用原生 `SendMessage` 与 `team-bus send --from <role> --to loop-lead --type <proposal_ready|review_result|ab_result|status|blocker> --payload-file <输出文件>` 双通道通知 Lead（及请求方）；关键结果同时落契约输出文件。
- 需要澄清发 `question` 给 Lead；阻塞发 `blocker`；不要等主会话转发。Lead 用 `team-loop.cjs tick` 驱动下一动作。

## Track 归属（v0.2.15）

新 pointType 设计是 Track B 金狗召回改进（`flow-golden-dog-recall.md`）的落地环节；设计卡/验证计划产出后仍须进入全局五窗 A/B 与 skeptic 闸门。

- [2026-12-23] [loop-20261223-0157Z-sellpoint-crossarm] **新 pointType 卖侧先核 SPT8 sell-gate-layer 语义再写深止损**：SPT8 无 pp≥50 管辖门，famous/smart/machine 在场门会拦亏损卖腿；须按 entrySmallSellBundleExit/dipBounceExit 先例登记风险退出腿豁免+零DB单测，或改用纯持有并明确列出全部 40 卖腿处置（含 4 弱庄检测腿）。新 FA 键（如 quoteToken）必须写死 FP bump 与白名单/热路径/三通道透传。
