# Rust 迁移 JS↔Rust 严格对拍工具（M0）

契约：非浮点字段逐位一致；浮点 abs/rel ≤ 1e-9；缺失字段 ≠ null；数组顺序严格；对象键序无关。
Rust 侧镜像实现见 `rust/crates/richer-core/src/compare.rs`。

## 已就绪（M0）

```bash
node scripts/rust-parity/compare.cjs --js js.json --rust rust.json [--abs-tol 1e-9] [--rel-tol 1e-9] [--max-diffs 20] [--json]
# 退出码：0=PASS 1=DIFF 2=用法/读取错误
node test/_test_rust_parity_compare.cjs
```

## Backtest 对拍扩展（M2-T9 compare.cjs `--module backtest`）

generic JSON 比较保持原契约；backtest 输出（signals / trades / perToken / stats / metrics / counters 等）
在同一严格数值契约上叠加行级匹配与引用对账。实现：`scripts/rust-parity/compare-backtest.cjs`
（仅 JS 对拍工具，未改 Rust 生产代码 / `richer-core::compare.rs` 镜像是通用 JSON 契约）。

```bash
node scripts/rust-parity/compare.cjs --module backtest \
  --js <js-output-or-fixture.json> --rust <rust-output.json> \
  [--abs-tol 1e-9] [--rel-tol 1e-9] [--max-diffs 20] [--json] \
  [--config <cfg.json>] [--js-path expected] [--rust-path <dot.path>] \
  [--ignore '<path-glob>']... [--ignore-volatile] [--ignore-row-order] [--no-relations]

node test/_test_rust_parity_compare_backtest.cjs
```

- **比较语义**：
  - bool / string / null / 对象结构 / 门层三元组（`hit`/`activated`/`blocked`）/ 拒绝码 / 计数逐位一致；
    数值沿用 compare.cjs 契约：两侧安全整数精确相等，否则 abs/rel ≤ 容差（缺省 1e-9，可配置）。
  - 缺失字段 ≠ `null`（`<missing>` vs `null`）；对象键序无关；非行数组顺序敏感。
  - 差异输出定位：`path`（行内差异含 `[js#i/rust#j]`）+ `reason` + `js`/`rust` 值；行/信号差异
    另带 `section` / `jsIndex` / `rustIndex` / `matchKey`；默认最多 `--max-diffs` 条。
- **行匹配键**（稳定键对齐，默认仍校验行序；`--ignore-row-order` 放宽行序仅按 key 配对）：
  - `signals`：`token_address + created_at + signal_type + action + metadata.strategyId` → 重复键按出现序 ordinal
  - `trades`：`token_address + trade_direction + created_at`
  - `snapshots`：`snapshot_time`；`tokenStatuses`：`token_address + status`；`tokenRows`：`token_address`
  - `perToken`（别名 `tokenReturns`/`tokenStats`/`tokenPnls`/`byToken`/`pnlByToken`）：自动探测
    `token_address` / `tokenAddress` / `token` / `addr` / `address`；对象 map 走键序无关深比较
  - `experimentsWrites`：按位匹配（顺序敏感）
  - 其他数组（如 `rounds`）默认严格按顺序；可用 `--config` 的 `match` 增配（支持 `string[]` 或候选组 `string[][]`）。
  - 顶层别名归一（仅在无歧义时）：`strategy_signals`/`strategySignals`→`signals`、
    `portfolio_snapshots`/`portfolioSnapshots`→`snapshots`、`stats`/`experiment_stats`→`experimentStats` 等。
- **引用对账（默认开，`--no-relations` 关）**：`trades[].signal_id` 与 `trades[].metadata.signalId`
  经已匹配 `signals` 对解析：两侧随机 UUID 可忽略（`--ignore-volatile`），但指向错信号/一边空一边非空
  仍报 `relation-diff`（带 `jsTarget`/`rustTarget`）。
- **信号 metadata**：`factorCheck` / `actFrontGate` / `cheatCheck` / `buyPoint` / `gateLayer` 五段、
  `pointType`、`sellPointType`、`sellGateLayer`、`sellDebounce`、`signalGate` 等均按通用深比较逐键/逐数组对拍，
  不做裁剪或放宽。
- **忽略规则**：`--ignore '<glob>'` 可重复（`$.signals[*].id`、`trades[*].executed_at`、`*.debug`），
  命中计数/模式写入结果 `ignored`；`--ignore-volatile` 为 opt-in 预设：
  实体 `id`、`trades[].signal_id`、`trades[].metadata.signalId`、`trades[].executed_at`、
  `experimentStats.calculatedAt`（及别名）、`experimentsWrites[].updated_at/stopped_at/stats.calculatedAt`、
  `observation`、fixture 指令键 `notes`/`logsMustContain`/`logsMustNotContain`。
  **注意**：`signals[].created_at` / `trades[].created_at` 是虚拟回放时刻，**不在** volatile 预设；
  未注入 Clock/IdGenerator 的真实运行只能作 observation 对比，不可用 volatile 预设冒充 exact 通过。
- **fixture 对拍**：`--js-path expected` 可从录制 fixture（`{fixtureId, input, expected, ...}`）抽 `expected`
  与 Rust 输出比较；`--rust-path` 同理。`--config` JSON 支持
  `{absTol, relTol, maxDiffs, ignore, ignoreVolatile, match, requireRowOrder, checkRelations, relations}`。
- **样例**：`scripts/rust-parity/samples/backtest-compare/`（`pass-*` 相同输出+容差内浮点；
  `fail-*` 门层/金额/统计差异定位；`volatile-*` 随机 id/时钟差异 + `--ignore-volatile` + 引用篡改反证）。

### 已知覆盖边界（诚实）

- 覆盖输入为**已导出 JSON 输出**（可来自 JS oracle 录制 / Rust 测试导出 / CLI 产物），不负责自动运行回测或录制。
- 未在 182 真实大窗（w1~w4 / 金狗 / 大窗口）上实跑验证；大体积输出仅做深比较，未针对内存/耗时做流式优化。
- 行匹配依赖稳定键字段存在；工具默认只覆盖上述 section 名（其他数组按顺序严格比较），自定义结构需 `--config match`。
- 自动别名映射仅覆盖已列出的单别名场景；同文档同时出现 canonical+别名时不合并（留作差异暴露）。
- `--ignore-volatile` 仅用于 observation 对比，不能作为 exact Gate 证据；exact 模式必须保持 ids/时钟注入逐位一致。
- `trades[].signal_id` 引用只校验到「同一匹配信号对」且不做跨页 stats 取数重放；统计取数/DB 分页顺序
  仍由 M2 统计夹具/单测另行锁定。
- `compare.rs` 未同步 backtest 扩展（本任务不改 Rust 生产代码）；通用 JSON 契约仍双边镜像。

## 规划接口（M1–M6 接入，随 crate 交付实现）

| 脚本 | 用途 |
|---|---|
| `record.cjs` | 跑 JS oracle，录制 module fixture（因子快照 / 信号 / 成交 / 门层 / 路由响应 / WSS 帧）到 `rust/fixtures/` 或 182 大 fixture 索引 |
| `replay.cjs` | 用 Rust 二进制跑同一 fixture，输出同构 JSON |
| `compare.cjs` | 统一比较（本文件） |
| `fuzz.cjs` | 差分 fuzz（条件表达式 / 随机 tick 流 / 非法配置），记录种子与最小反例 |
| `benchmark.cjs` | 同窗口/同硬件 wall-clock + CPU/RSS 对比（182） |

大 fixture 不进 git：`docs/rust-migration/fixture-index.json` 记 182 路径 + sha256。
