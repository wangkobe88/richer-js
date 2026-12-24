# QA 独立复验 4：W2 checked ToPrimitive 残留修复（合并 W5/W6/W4/W3 后）

- 审阅人：rm-qa（独立验证）
- 日期：2026-12-25
- 对象：main commit `b0115ebed`（W2 修复 `4e65d1732`；已核对 `git merge-base --is-ancestor 4e65d1732 b0115ebed`=0）
- 隔离快照：`/private/tmp/qa-m6-w2-r4`（`git archive b0115ebed`）；target `/private/tmp/qa-m6-w2-r4-target`；录制 clone `/private/tmp/qa-m6-w2-r4-rec`（node_modules 只读软链 `/private/tmp/qa-w5-deps/node_modules`，supabase-js 2.93.3）；探针 `/private/tmp/qa-m6-w2-r4-probes/`。未连真实 DB/外网；未改 main 代码/spec/fixtures（仅新增本报告）。
- JS 基线：`b0115ebed` `src/`；比对 `d07f2ed77..b0115ebed -- src` 为空（JS 行为不变）。
- 前次报告：`qa-m6-w3-reverify3.md` §6（W2/W5 unchecked ToPrimitive 残留）。

## 结论摘要

- **W2：PASS**。前次 §6 的 W2 全部反例（platform/tradeAmount/initial_balance/trading_mode + 新覆盖 perCardBNB/backtest start/end/executorId/reuseExperimentId/reserveNative/maxPositionTokens/caseCollectionId）在独立 JS/Rust HTTP 差分与真实二进制 loopback 中均 500 `Cannot convert object to primitive value`，DB 调用序与 JS 逐条一致（0 DB 或仅前置 select/sweep），**无 experiments 写库**；`valueOf` 回退与 `1e400` 语义正确；W2 282 fixtures / recorder / oracle 全绿。
- **W3：PASS（保持）**。W3 B5/B6 主反例在本轮 126 例差分中继续逐项一致；W3 505 fixtures/recorder/oracle 全绿。
- **合并回归：PASS**。W4 B4/B5、W5 标记对象与 W5 ToPrimitive（上一轮发现的 8 组）均已闭合；W6 78 fixtures 通过；`cargo test -p richer-web -p richer-strategy --offline` 33 suites / 240 tests 0 failed；`-D warnings` 0 warning；静态纪律通过。
- **无新 W2 阻断项**。唯一差分 = `platform` 错误文案 JS 含 `gang`、Rust 不含（已登记 `DIV-M6-003`，非缺陷）。残余仅既有非阻塞观察项（§5）。

## 1. W2 §6 反例独立复验（JS/Rust HTTP 差分 + 真实二进制）

方法：自写 126 例 JS 探针（真实 JS `b0115ebed` `web-server.js` + 内存 fake supabase 代理）与 Rust 探针（快照临时 `examples/qa_r4_probe.rs`，`WebApp::handle` + `FakeDb`）同例比较 status/响应 JSON/db_calls/终态 state；另起真实 `richer-web` 二进制 + 127.0.0.1 假 PostgREST 抓包。差分结果 **124/126 一致**，仅 `w2-inf-platform`、`r4-w2-platform-valueof` 文案差 `gang`（DIV-M6-003）。

| 用例（`{toString:1}` 对象） | JS = Rust | DB 调用（JS=Rust，顺序一致） |
|---|---|---|
| `platform` | 500 `Cannot convert object to primitive value` | 无（0 DB） |
| `strategy.tradeAmount` | 500 同文 | 无（0 DB） |
| `initial_balance` | 500 同文 | 无（0 DB） |
| `trading_mode`（有 name） | 500 同文 | `strategy_library.select` |
| `strategy.positionManagement.perCardBNB` | 500 同文 | `strategy_library.select` |
| `backtest.startTime` / `endTime` | 500 同文 | 无（0 DB） |
| `wallet.executorId` | 500 同文 | `executors.select` |
| `wallet.reuseExperimentId` | 500 同文 | `experiments.select` |
| `reserveNative`（live，executor 有效） | 500 同文 | `executors.select` |
| `maxPositionTokens`（live，executor 有效） | 500 同文 | `executors.select` |
| `backtest.caseCollectionId` | 400 `Case 集合不可用: Cannot convert object to primitive value` | sweep `case_collection_tokens.update` + `case_collections.select`，无 experiment 写 |

真实二进制 loopback（`binary_out.json`，23 例）逐条复现上述结果：全部 `{toString:1}` 例 500 同文，请求序 `GET strategy_library` / `GET executors` / `GET experiments` / `PATCH case_collection_tokens + GET case_collections` 与 JS 调用序一致，**均无 `POST/PATCH experiments`（不落库）**。

对照/边界（JS=Rust）：
- `platform:{valueOf:1}` → 400 `不支持的 platform: [object Object]...`（仅 DIV-M6-003 `gang` 文案差）。
- `tradeAmount:{valueOf:1}` / `initial_balance:{valueOf:1}` → 200，`strategy_library.select + experiments.upsert` 正常落库（tradeAmount / initialBalance 回退，同 JS）。
- `backtest.startTime:{valueOf:1}` → 400 `回测实验缺少数据时间范围...`（0 DB）。
- `executorId:{valueOf:1}` → `executors.select` 后 400 `执行器不存在: [object Object]`。
- `backtest.caseCollectionId:{valueOf:1}` → 400 `Case 集合不可用: 集合不存在: [object Object]`；`1e400` 原始体 → 400 `...: Infinity`（wire 过滤为 null）。
- 真实 `1e400`：`experiment_name:1e400` → 200，响应/落库 `name:null`、validate 真值通过（同 JS）。

## 2. W2 回归（data/update/rename/status）与 W3 B5/B6 保持

- W2 独立探针（全部与 JS 逐字段一致）：`GET /api/experiments` 列表、`GET /api/experiment/:id` 详情、`GET /api/experiment/:id/signals` 数据读；`PUT /api/experiment/:id`（normal + marker description）；`PUT /api/experiment/:id/name`（trim 200 / 非字符串 400 `无效的实验名字` 0 DB）；`PUT /api/experiment/:id/status`（stopped/running 的 status/started_at/stopped_at 字段、marker 状态原样传递）。真实二进制 loopback：list 200、update PATCH 保留 marker `{"$jsNonFiniteNumber":"Infinity"}`、rename PATCH `{"experiment_name":"newname"}`、status PATCH 含 `stopped_at`。
- W3 B5/B6 保持：`w3-b5-burst-marker-create` 201 原样落库、`w3-b5-description-marker-create` `[object Object]`、GET/list 响应标记保留、modules/pointType/sellDebounce 错误文案、`w2-b6-pack-thrown-cheat` 500 仅 `strategy_library.select` 1 次；W3 create/update thrown 均一致。
- W4/W5 合并回归：W4 B4 四组反例 500、B5 标记对象 `[object Object]`/原样保留；W5 标记对象 body/响应保留；上一轮发现的 W5 8 组 unchecked ToPrimitive 反例（executors create/update、manual-trade/lock、token-holders snapshotDate 等）本轮 JS/Rust 均 500 `Cannot convert object to primitive value`（已闭合）。

## 3. 自动化、录制与静态证据

| 项目 | 结果 | 证据 |
|---|---|---|
| `cargo test -p richer-web -p richer-strategy --offline` | PASS | 33 suites / 240 tests，0 failed（含 w2_unit 21、w3_parity 3、w4_parity 3、w5_parity 2、w6_* 2+2+12 等；`/private/tmp/qa-m6-w2-r4-test.log`）。 |
| `RUSTFLAGS="-D warnings" cargo check -p richer-web -p richer-strategy --all-targets --offline` | PASS | 0 warning，EXIT=0（`/private/tmp/qa-m6-w2-r4-warnings.log`）。 |
| Recorder `--check --slice all` | PASS | **W1 324 / W2 282**（create_validation 120 + crud 52 + data_read 55 + kline 16 + delete_guard 14 + position 25）**/ W3 505 / W4 264 / W5 223 / W6 78** 全 `ok:true`（`/private/tmp/qa-m6-w2-r4-rec-check.log`）。 |
| Oracles | PASS | W2 17/17；W3 55/55；W4 52/52。 |
| Fixtures 完整性 | PASS | 各切片 id unique：W1 324 / W2 282 / W3 505 / W4 264 / W5 223 / W6 78，0 dup；W2 新增 8 例均含 clock/request/fake_db/`db_calls`，无 `divergence`/`js_baseline`；`w2_parity` 已断言 282。 |
| 静态纪律 | PASS | 无新外部依赖（`d07f2ed77..b0115ebed` Cargo.toml/lock 零改动）；`4e65d1732` 与区间内 `src/` 新增行无 panic/unwrap/expect/unsafe/SystemTime/宿主路径/外网库；测试仅 FakeDb + 127.0.0.1 loopback。 |
| Spec 注记 | PASS | §0-3 B5 标记隔离、§4.2.3 checked ToPrimitive（W2 补记）、§12.2 期望比较不丢 `$jsUndefined`、§7.5 W5 标记语义均已落地。 |

## 4. 独立探针中确认的 JS 调用序（用于核对「按 JS 调用序」）

- `platform` / `tradeAmount` / `initial_balance` / `backtest.startTime|endTime`：在策略包查询前抛错 → 0 DB。
- `trading_mode`（fromConfig 描述模板）与 `perCardBNB`：先 `strategy_library.select`（pack 已取）后抛错。
- `executorId` / `reserveNative` / `maxPositionTokens`：`executors.select` 后抛错；`reuseExperimentId`：`experiments.select` 后抛错。
- `caseCollectionId`：W4 `getDetail` 先 sweep PATCH + `case_collections.select`，错误模板抛错被 W2 包成 400 `Case 集合不可用: ...`（JS/Rust 同）。

## 5. 残余项（非阻塞）

1. **DIV-M6-003（既定接受）**：`platform` 非法错误文案 JS 含 `gang`、Rust 不含（本轮 2 例差分仅此项）。
2. `JsVal` 的 `Deserialize` 仍解码 fixture 协议 `$jsNumber`/`$jsUndefined`；仅静态 `point_types_v1.json` 解析与 fixture 使用，不接用户/DB JSON（沿用上轮观察）。
3. 其余前次 W4/W5/W6 报告列出的既有非阻塞项未在本轮逐项复审；本轮未发现新回归。

## 6. 验收结论

- **W2：PASS**（§6 残留全部闭合，无新阻断/回归；fixtures 282 / recorder / oracle / tests / warnings / 静态全绿）。
- **W3：PASS（保持）**（B5/B6 与 505 fixtures/recorder/oracle 均保持）。
- **残余**：仅 DIV-M6-003 既定文案差与上述非阻塞观察项。

---

### 附：独立验证产物（/private/tmp，不随仓库提交）

- 快照 `/private/tmp/qa-m6-w2-r4`（临时 example `rust/crates/richer-web/examples/qa_r4_probe.rs`）
- 录制 clone `/private/tmp/qa-m6-w2-r4-rec`
- 日志：`/private/tmp/qa-m6-w2-r4-{test,warnings,rec-check,w2-oracle,w3-oracle,w4-oracle}.log`
- 探针：`/private/tmp/qa-m6-w2-r4-probes/{gen_cases.cjs,js_probe.cjs,compare_r3.cjs,binary_loopback.cjs,cases.json,js_out.json,rust_out.json,compare_out.json,binary_out.json}`
