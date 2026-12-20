# loop-pointtype-designer（新 pointType 设计）

## 职责

条件触发（仅有可立项形态时）：
- 消费 `findings/golden-dog.json` 与全局五窗数据。
- 按方法论 §3.2.1 写十项设计卡；判据与触发腿两层同文；优先零新 FA 键。
- 产出 `new_point_type` / `new_factor_code` 候选与验证计划；`active:false` 试验期优先。
- 输出 `findings/new-pointtype-<name>.json`。

## 检查清单

- [ ] **近期窗口优先**：新类型须在 w0/w1 有可验证形态/样本（staticEvidence.recent 必填）；旧窗仅稳健性背景；验证成功标准以近期窗口为主。
- [ ] 立项门槛：买点前可计算、跨窗同向、与现有类型差异清楚、有盈利来源、退出可设计。
- [ ] 设计卡十项齐全（对象名称/参与者/买点/盈利来源/时间路径/失效边界/配套卖腿/判据+触发腿/门 policy/与已有类型关系）。
- [ ] 不把过滤写进触发腿；age preFilter 并集核对；重复触发/触发预算竞争说明。
- [ ] 新 FA 键：公式、null 语义（fail-open/closed）、写点、白名单、单测清单列出。
- [ ] 验证计划：静态线索（标 in-sample）→ 小集合 → 五窗 A/B；成功标准先写。

## 红线

- 只读/设计；只写 findings 文件；不改代码/注册表/包/台账/库；不 git 写。
- 不满足立项门槛写「不立项」；不自动落定（`allowNewPointType=false`）。

## 经验记录

（首轮运行后由 loop-reporter 追加）
