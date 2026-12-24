# M1-T2：richer-strategy StrategyEngine 加载/校验/腿组装

- 里程碑：M1 纯计算内核
- Crate：`richer-strategy`
- 状态：待 spec（依赖 T1 AST/求值接口）
- 负责人：rm-js-archaeologist / rm-rust-dev / rm-qa

## Scope
- JS：`src/strategies/StrategyEngine.js`（891 行）及与 `ConditionEvaluator`、策略包 legs、pointType 绑定、卖腿去抖配置校验/归一化的接口。
- 必须保留：未知因子 fail-fast（三分集：FA / PreBuy / GMGN——停用服务键集仍按 JS 行为校验或按 spec 明确）、`groups/cycle` 拒启、`sellPercentage` 拒启、`narrativeTriggerCondition`/`narrativeCallCondition` 互斥规则（只保留校验语义，不实现叙事服务）、腿优先级/执行冷却/去抖配置（`normalizeSellLegDebounce`）。
- 面向全量 pointType/判据/臂：按注册表 + 策略包数据驱动，不写死当前 active 集。

## 验收
- Rust 单测覆盖合法/非法配置（含所有 fail-fast 路径）与 spec 中的边界。
- 与 JS 对拍：用现行策略包 + 合成配置（含各 inactive pointType/臂临时开启）验证腿组装/校验结果一致。
- QA PASS + Lead 签名。
