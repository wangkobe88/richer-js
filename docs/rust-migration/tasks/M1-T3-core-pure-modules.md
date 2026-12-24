# M1-T3：richer-core M1 纯模块（block-clock / sell-debounce / replay-yield 等）

- 里程碑：M1 纯计算内核
- Crate：`richer-core`（必要时 `richer-strategy`/`richer-backtest` 子模块）
- 状态：spec 进行中（rm-js-archaeologist）
- 负责人：rm-js-archaeologist / rm-rust-dev / rm-qa

## Scope
- Spec：`docs/rust-migration/specs/richer-core/core-pure-modules.md`（含 `src/trading-engine/core/*` 归属表）
- M1 纯函数：至少 `block-clock.js`、`sell-debounce.js`、`replay-yield.js`（Rust 无语义让出，保留观测指标/时间片统计等价要求），以及 agent 归属表判定为 M1 的其它纯模块。
- M3/M5 模块只列清单，不在本任务实现。

## 验收
- Rust 单测覆盖常量/默认值/边界/时钟注入/状态复位与 spec 全部反例（零 DB 零网络）。
- 与 JS 对拍 fixture（`rust/fixtures/core/*.json`）逐位一致；时钟注入固定值复现。
- QA PASS + Lead 签名。
