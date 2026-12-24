# M1-T1：richer-strategy ConditionEvaluator 完整迁移

- 里程碑：M1 纯计算内核
- Crate：`richer-strategy`
- 状态：spec 进行中（rm-js-archaeologist）→ 待 QA 预审 → rust-dev 实现
- 负责人：rm-js-archaeologist / rm-rust-dev / rm-qa

## Scope
- JS：`src/strategies/ConditionEvaluator.js`（773 行，全部方法：parseCondition / collectFactorKeys / extractBuyRangeFromCondition / validateCondition / evaluate / evaluateTri / _compileTri* / _evaluateNode* / evaluateWithScore / clearCache）
- Spec：`docs/rust-migration/specs/richer-strategy/condition-evaluator.md`
- 输出：`richer-strategy` 中 AST、解析器、求值器（含三值/Kleene 短路、IS NULL、字符串等值、数值边界）与编译缓存语义。

## 验收
- Rust 单测覆盖 spec 中所有最小例子与边界/反例（零 DB 零网络）。
- 与 JS 差分对拍：至少覆盖 `pointtype-arm-matrix.json` 全部 pointType condition + 全部 sellPointType condition + 全部 gate arm 表达式 + 随机生成的合法/非法表达式 ≥10k 例（脚本 `scripts/rust-parity/fuzz.cjs` 接入）。
- 非浮点/布尔/决策逐位一致；浮点 ≤1e-9；非法语法/未知因子 fail 行为一致。
- 性能基准：条件求值不低于 JS（目标 ≥2×，记录报告）。
- QA 独立 PASS 报告 + Lead 签名。

## 红线
- 不得改 JS 语义/阈值；不得以 active:false 裁剪；AST 输入与字符串输入两种路径都要兼容（JS 历史坑：AST 对象被 String 化导致失效）。
