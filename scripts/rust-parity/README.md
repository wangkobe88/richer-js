# Rust 迁移 JS↔Rust 严格对拍工具（M0）

契约：非浮点字段逐位一致；浮点 abs/rel ≤ 1e-9；缺失字段 ≠ null；数组顺序严格；对象键序无关。
Rust 侧镜像实现见 `rust/crates/richer-core/src/compare.rs`。

数值细则：
- **安全整数**（`Number.isInteger` 且 `|v| ≤ 2^53-1`）逐位精确相等；其余数走 `|a-b| ≤ absTol` 或 `≤ relTol·max(|a|,|b|,1)`（缺省 1e-9）。
- **> 2^53 的整数**不保证精确：两侧都超出安全整数范围时走 abs/rel 容差（缺省相对容差在 ~9e15 量级约 9e6）；且 `JSON.parse` 在解析阶段即把 >2^53 整数字面量舍入到最近 double（解析前无法区分）。回测输出的计数/时间戳远小于 2^53、金额为字符串，当前无实际风险；不要用本工具比较大整数 ID/累计值。
- **非有限值**（合法 JSON 导出——JS `JSON.stringify` / Rust `serde_json`——不会产出；手写 `1e999` 字面量会被 JS `JSON.parse` 解析为 `Infinity`）：`±Infinity` 仅同号相等；`NaN` 与任何值（**含 `NaN`**）均不相等；非有限值与有限数永不相等（fail-closed，不落入容差分支）。`serde_json` 拒绝超范围数字，Rust 侧镜像契约只覆盖合法有限 JSON 数。
- **容差校验**：`--abs-tol`/`--rel-tol` 必须为有限非负数，`--max-diffs` 必须正整数；非有限（如 `1e999`→Infinity）、负数、NaN 在 CLI/config/API 一律报错（exit 2 / throw），不静默放行。
- **差异计数**：`diffCount` 是**实际差异总数**（不因 `maxDiffs` 截断）；`shown` 是实际输出条数（`≤ maxDiffs`，`diffs` 数组长度）；文本 `PARITY_FAIL ... diffs=<总数>（显示 <shown>/<总数> 条，上限 <maxDiffs>）`。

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
    另带 `section` / `jsIndex` / `rustIndex` / `matchKey`；`diffs` 默认最多 `--max-diffs` 条
    （`diffCount`=实际总数、`shown`=`diffs` 实际条数）。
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
  仍报 `relation-diff`（带 `jsTarget`/`rustTarget`）。**双侧悬空引用**（`unresolved` / `unmatched-signal`）
  没有匹配信号对可映射，按**具体 id 逐字比较**：同一悬空 id 两侧一致=通过；不同 ghost id 即使在
  `--ignore-volatile` 下也报 `relation-diff`（exact 模式另报字段 `value-diff`）。
- **信号 metadata**：`factorCheck` / `actFrontGate` / `cheatCheck` / `buyPoint` / `gateLayer` 五段、
  `pointType`、`sellPointType`、`sellGateLayer`、`sellDebounce`、`signalGate` 等均按通用深比较逐键/逐数组对拍，
  不做裁剪或放宽。
- **忽略规则**：`--ignore '<glob>'` 可重复（`$.signals[*].id`、`trades[*].executed_at`、`*.debug`），
  命中计数/模式写入结果 `ignored`。通配语义：`*` 匹配单个路径段（对象字面键如 `.foo`）；`**` 匹配任意段；
  `[*]` 匹配数字数组下标（`[0]`）**及 JSON 引号对象 map 键**（`["0xaaa"]`，非标识符键在路径中如此呈现）；
  合法标识符 map 键（如 `.alpha`）用单段 `*`（`$.perToken.*.returnRate`）。忽略规则作用于**已渲染路径**：
  忽略行匹配键字段（如 `created_at`）不会重新对齐行，行仍按原 key 判 missing/extra。`--ignore-volatile` 为 opt-in 预设：
  实体 `id`、`trades[].signal_id`、`trades[].metadata.signalId`、`trades[].executed_at`、
  `experimentStats.calculatedAt`（及别名）、`experimentsWrites[].updated_at/stopped_at/stats.calculatedAt`、
  `observation`、fixture 指令键 `notes`/`logsMustContain`/`logsMustNotContain`。
  **注意**：`signals[].created_at` / `trades[].created_at` 是虚拟回放时刻，**不在** volatile 预设；
  未注入 Clock/IdGenerator 的真实运行只能作 observation 对比，不可用 volatile 预设冒充 exact 通过。
- **fixture 对拍**：`--js-path expected` 可从录制 fixture（`{fixtureId, input, expected, ...}`）抽 `expected`
  与 Rust 输出比较；`--rust-path` 同理（两者在 json/backtest 两个 module 均可用）。`--config` JSON 支持
  `{absTol, relTol, maxDiffs, ignore, ignoreVolatile, match, requireRowOrder, checkRelations, relations}`。
- **json 模式参数边界（fail-loud）**：`--config` / `--ignore` / `--ignore-volatile` / `--ignore-row-order` /
  `--no-relations` **仅 `--module backtest` 可用**；`--module json`（或默认）携带任一即 `FATAL ... exit 2`，
  不再静默忽略（也不静默放过坏 config 路径）。`--js-path` / `--rust-path` 为共享提取参数。
- **样例**：`scripts/rust-parity/samples/backtest-compare/`（`pass-*` 相同输出+容差内浮点；
  `fail-*` 门层/金额/统计差异定位；`volatile-*` 随机 id/时钟差异 + `--ignore-volatile` + 引用篡改反证）。

### 已知覆盖边界（诚实）

- 覆盖输入为**已导出 JSON 输出**（可来自 JS oracle 录制 / Rust 测试导出 / CLI 产物），不负责自动运行回测或录制。
- 未在 182 真实大窗（w1~w4 / 金狗 / 大窗口）上实跑验证；大体积输出仅做深比较，未针对内存/耗时做流式优化。
- 行匹配依赖稳定键字段存在；工具默认只覆盖上述 section 名（其他数组按顺序严格比较），自定义结构需 `--config match`。
  未知顶层 section 不会被静默忽略：经通用递归 walker 逐键/逐数组比较并暴露 missing/extra/value-diff。
- 自动别名映射仅覆盖已列出的单别名场景；同文档同时出现 canonical+别名时不合并（留作差异暴露）。
- `--ignore-volatile` 仅用于 observation 对比，不能作为 exact Gate 证据；exact 模式必须保持 ids/时钟注入逐位一致。
- `trades[].signal_id` 引用只校验到「同一匹配信号对」且不做跨页 stats 取数重放；统计取数/DB 分页顺序
  仍由 M2 统计夹具/单测另行锁定。
- `compare.rs` 未同步 backtest 扩展（本任务不改 Rust 生产代码）；通用 JSON 契约仍双边镜像
  （非有限值 fail-closed 规则仅 JS 侧可达：`serde_json` 不接受超范围数，合法 JSON 导出无 Infinity/NaN）。
- **>2^53 整数**：仅安全整数精确；超出后走 abs/rel 容差（~9e15 量级相对容差约 9e6），且大整数字面量在
  `JSON.parse` 即舍入——不保证精确，不用于大整数 ID/累计值对拍。
- **`--ignore-volatile` 与悬空引用**：随机 id 可忽略，但双侧悬空引用按具体 id 比较，不同 ghost id 仍报
  `relation-diff`（无法证明引用一致时 fail-closed）。
- **json 模式不接受 backtest 专属参数**：`--config`/`--ignore`/`--ignore-volatile`/`--ignore-row-order`/
  `--no-relations` 在 `--module json` 下 exit 2；`--js-path`/`--rust-path` 共享。
- **`[*]` 通配**：只匹配带方括号的段（数字下标或 JSON 引号 map 键）；标识符 map 键路径为 `.key`，用单段 `*`。
  忽略行匹配键字段不会重新对齐行。

## 规划接口（M1–M6 接入，随 crate 交付实现）

| 脚本 | 用途 |
|---|---|
| `record.cjs` | 跑 JS oracle，录制 module fixture（因子快照 / 信号 / 成交 / 门层 / 路由响应 / WSS 帧）到 `rust/fixtures/` 或 182 大 fixture 索引 |
| `replay.cjs` | 用 Rust 二进制跑同一 fixture，输出同构 JSON |
| `compare.cjs` | 统一比较（本文件） |
| `fuzz.cjs` | 差分 fuzz（条件表达式 / 随机 tick 流 / 非法配置），记录种子与最小反例 |
| `benchmark.cjs` | 同窗口/同硬件 wall-clock + CPU/RSS 对比（182） |

大 fixture 不进 git：`docs/rust-migration/fixture-index.json` 记 182 路径 + sha256。

## M3 analysis-tools fixtures specSha 同步（2026-12-25）

- **状态**：M3 只读真实 PostgREST 传输 `4f65b1e96`、写库/剩余真实 PostgREST 传输 `701086041`/合并 `bd3c852eb`、GMGN HTTP 合并 `66952938e` 均已独立 QA PASS（范围限定：`docs/rust-migration/gates/qa-m3-real-transport-{readonly,write}-verification.md`、`qa-m3-gmgn-http-verification.md`）；**不构成 Gate 3**，PM r6 统一全量同步。tools fixtures 的 `specSha256` 已同步当前 `docs/rust-migration/specs/tools/analysis-tools.md`（`d38aaa86f67ce1f0…`），含 M3 写库 QA N1 的 `DIV-M3-TOOLS-005` 登记与 GMGN QA N2 的 spec §2.7.3 dotenv 描述更新。
- **同步脚本（零 DB/零网络/零 node_modules）**：`scripts/rust-parity/sync-m3-tools-specsha.cjs`
  - `node scripts/rust-parity/sync-m3-tools-specsha.cjs` —— 仅更新 24 个 tools fixture 的 top-level `specSha256`、tools `index.json` 的 `specSha256` + 各 fixture `sha256`/`bytes`、`docs/rust-migration/fixture-index.json` tools 24 条目的 `specSha256`/`sha256`/`indexRecordedSha256`/`bytes`/`sha256MatchesIndex`；`cases`/`ops`/`expect`/`sourceSha256` 等语义字段逐键不变，JSON 格式保持原样（幂等）。
  - `node scripts/rust-parity/sync-m3-tools-specsha.cjs --check` —— 只校验；同时全量核对 `fixture-index.json` 的 `smallFixtures`（759 条目）`sha256`/`bytes` 与磁盘一致；有漂移 exit 1。
  - `node scripts/rust-parity/sync-m3-tools-specsha.cjs --self-test` —— 临时目录自检（24 fixtures 漂移检出 → apply → 校验干净 → tamper 单 fixture 后 check 拒 → apply 修复 → 非 tools 条目不变）。
  - `--root <repoRoot>` 可指定仓库根（缺省脚本相对根）。recorders 的 `--check` 仍可用于字节对拍（当前主树无 `node_modules` 时 `record-m3-tools-cli-fixtures.cjs`/`m3-tools-noconv-fixtures.cjs`/`m3-tools-strategy-cli-fixtures.cjs` 因缺 `ws`/`dotenv`/`axios` 无法跑，属既有环境前提，与 specSha 无关）。
