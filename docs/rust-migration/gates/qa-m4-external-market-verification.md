# QA 独立验证报告：M4 `richer-collector` · 外盘行情（External Market）

- 验证人：rm-qa（独立验证）
- 日期：2026-12-25
- 验证对象：commit **`51c1c5e4`**（`feat(rust-collector): M4 collector-core QA fixes B1-B8 + external-market implementation (450 cases) + Decimal 方案A/supabase`；验证时工作区分支 HEAD 已在其后，本文一律固定到该 commit 的隔离快照）
- Spec：`docs/rust-migration/specs/richer-collector/external-market.md` r4（快照内 sha256 = `c8e653cd2e4c95f5abb99dafa3a21577f9a525c0973811c547fbe29a3e225ecc`；fixture 录制时 spec sha = `104efc8e…`，对应 commit `82e51811`/`8a6a7bf2` 的 r3+O-15 版本）
- Fixtures：`rust/fixtures/collector/external-market/**`（commit `8a6a7bf2`，8 文件 / 450 cases）
- 方法：`git archive 51c1c5e4` 解到 `/tmp/m4-qa-51c1c5e4` 独立快照（不碰工作树）；`/tmp` 内以 `CARGO_BUILD_JOBS=2 --offline` 构建/测试；只读复用 `/private/tmp/qa-rec-deps/node_modules`（ethers 6.16.0、ws）与仓库 `node_modules/decimal.js` 10.6.0；自写独立 JS oracle / 探针 / Rust probe；只创建本报告，未改代码/spec/fixtures，未 commit。

## 结论摘要

**最终结论：PASS（复验 2，commit `fa2fad3e`；初验 commit `51c1c5e4` 为 FAIL，B1–B4 已于 `fa2fad3e` 全部闭合且无新回归）。**

**初验（`51c1c5e4`）结论：FAIL。** M4 的主体收口质量较高：450 cases 在 Rust 侧全部可重放、独立 JS 源校验一致；`richer-core` Decimal 方案 A 大部分语义（构造不截断、20/60 每步舍入、恰线 tie、`toString` 科学计数边界、`toNumber`、`toFixed`、`pow(192)`/48 位平方、比较）与 decimal.js 对拍通过；无禁用构造、无新第三方依赖、零网络/零 DB/零墙钟（注入 Clock/Timer/Logger/WS/RPC）成立；workspace 729 tests 全绿、collector-core 167 scenarios 回归通过。

但独立 oracle fuzz 与边界探针发现 **Decimal 方案 A 存在明确的算术/幂运算语义偏差（§2.2.5 / §8.4 硬约束未满足）**，并发现 `external-trailing-exit` 的 Decimal60 峰值输入可翻转 `shouldSell`、`discoverMainPool` 缓存共享/调用次数与 JS 不一致。故按 spec §8.4（「方案 A 任一项未满足…不得静默降级」）判 **FAIL**，需修复 blocking 后复验。

## 证据总表

| 项 | 独立验证方法/命令 | 结果 |
|---|---|---|
| 隔离快照 | `git archive 51c1c5e4` → `/tmp/m4-qa-51c1c5e4` | commit 存在于历史且为 HEAD 祖先；快照完整（含 JS 源/fixtures/scripts） |
| `richer-core` 单测 | `CARGO_BUILD_JOBS=2 cargo test -p richer-core --offline` | **147 passed / 0 failed / 1 ignored**；decimal 14 tests（含 143 embedded vectors）全过；0 warning |
| `richer-collector` 单测+external+回归 | `CARGO_BUILD_JOBS=2 cargo test -p richer-collector --offline` | **101 passed / 0 failed**（external_pure 4、external_pool 2、external_watcher 1、external_wiring_parity 1、external_wiring_contract 6、external_ws 1、m4_collector_replay 2、collector_fixture_replay 4、collector_units 27、core_units 10、sender_resolver 10、spec_gaps 20、writer_backfill 10、cli 3）；0 warning |
| collector-core 回归 | `cargo test -p richer-collector --test m4_collector_fixture_replay --offline -- --nocapture` | `m4 collector fixtures: **167 scenarios OK**` |
| 全 workspace | `CARGO_BUILD_JOBS=2 cargo test --workspace --offline --no-fail-fast`（完整快照） | **729 passed / 0 failed / 3 ignored**；仅 richer-config/richer-engine/richer-web 3 条既有 `unused dependency richer-core` manifest warning，M4 目标 crate 0 warning |
| JS 回归锚（§10.2.3） | 快照内 `node test/_test_external_market_watcher.cjs` / `node test/_test_external_trailing_exit.cjs` | **8/8**、**8/8**（rc=0） |
| 450 fixtures 元数据 | 自写脚本核对 8 文件 / index / 源文件 sha | 8 文件、450 cases、expectIds 450、divergence 14、jsOnly 1；baseline `093732b3`、sourceSha256 与快照文件逐项一致、index stats/files/sha256 自洽；无本地路径泄漏（fixtures） |
| recorder `--check` | 需 git baseline + 物化依赖（ethers/ws/decimal.js）；`GIT_DIR=<repo>/.git M4_ETHERS_DIR=... NODE_PATH=...` | **用录制时 spec（`82e51811`，sha `104efc8e…`）临时替换快照 spec 后：`OK --check：8 files + index + sample + large-manifest 字节一致`**；但对 **HEAD r4 spec（sha `c8e653cd…`）直接运行会在第 43 行 hardcoded `SPEC_SHA_ASSERT` 失败**（见非阻塞 N1） |
| Decimal 独立 oracle fuzz | 自写 Rust probe（链 `richer-core` 真实 `Decimal`）+ JS decimal.js 10.6.0 独立 oracle：8753 + 5000 = **13,753 cases**（随机+边界：构造、number、cross precision、plus/minus/times/div、pow、cmp、number threshold、toFixed、toNumber、errcase） | **104 mismatches**，归为 4 类：**38** 零操作数 plus/minus 未舍入；**40** `pow(-0, even)` 符号；**2** `NaN^0`；**24** parse 边缘（underscore/带符号 radix/超长指数/双符号错误文案） |
| Pure fixtures 独立 JS 校验 | 自写独立脚本直接调用快照真实 JS 模块（非 recorder harness） | chain-config 20/20 + trader drift 独立校验一致；swap-decoder 86/86；trailing-exit 71/71；T322 独立 decimal.js 计算一致 |
| Pool-discovery 独立 JS 校验 | 自写 ethers 方法级 provider adapter（独立实现）+ 真实 JS 源 | **73/73**：64 行为 cases + 6 utils + constants + createProvider 2 项（构造无网络/超时字段）全部一致 |
| Watcher/WS 独立 JS 行为 | 自写 fake client/provider/deferred、fake ws/timers/clock 驱动真实 JS 源 | 冷 quote 两解析序（sync-first/swap-first）、EOQ-6 同块、同 tx 去重、两类错误码、logger 抛错吞掉、env 五组合；WS 退避 2/4/8/16/32/60/60、心跳 grace、断线 waiter quirk、多 waiter 超时、帧分派/parse error 全部与 spec/fixtures 一致 |
| 依赖/O-15 | `git diff 51c1c5e4^ 51c1c5e4 -- rust/Cargo.lock rust/crates/*/Cargo.toml`；生产源 grep | 未新增第三方 crate（lock 仅补 `richer-collector→richer-supabase`、`richer-supabase→serde_json` 依赖边）；`richer-core`/`richer-collector` 无 tokio/reqwest/alloy/ruint/bigdecimal/bigint/async/网络 import；`rust_decimal` 仅旧 `parse_decimal/decimal_to_f64` 兼容路径，新链路未使用 |
| 生产源禁用项/零墙钟 | 自扫 `external_market/*.rs`、`external_trailing_exit.rs`、`decimal.rs` 非测试段、`abi.rs`、`timer_trace.rs` | 未命中 `.unwrap()/.expect(/panic!/unreachable!/SystemTime/Date.now/.round()/unsafe`；time 全注入（Clock/Timer）、Logger/WS/RPC trait 注入；唯一 `std::env` 为 `chain_configs::resolve_ankr_urls` 便利入口（另有显式 `_from_env`） |
| 文件/红线 | commit stat + grep | 未改 JS 源（fixtures sourceSha 与 baseline 一致）；未触碰 `richer-engine`/其它业务 crate（仅 richer-core/decimal、richer-collector、richer-supabase 伴随 collector-core QA）；无 DB/网络调用；无 `setExperimentId` 等外部市场无关红线 |

## Blocking（需修复后复验）

### B1. Decimal 方案 A：`plus`/`minus` 零操作数未按 precision 做 ROUND_HALF_UP 舍入

- **位置**：`rust/crates/richer-core/src/decimal.rs` `add_signed`（零 operand 短路分支 `if da.is_empty() { return other.with_sign(nb) }` / `if db.is_empty() { return self.clone() }`，约 L379–384）。
- **最小反例**（20 位）：
  - 输入：`D20('0.123456789012345678901234567890').plus(0)`
  - 期望（decimal.js 10.6.0，`new D20(...).plus(0).toString()`）：`"0.1234567890123456789"`（20 位有效数字舍入后去尾零）
  - 实际（Rust probe）：`"0.12345678901234567890123456789"`（保留 29 位，未舍入）
  - `minus(0)`、`0.plus(x)`、`0.minus(x)`、`D60` 上 >60 位 operand × 0 同族；`0`/`-0` 双方组合与符号匹配，但舍入缺失。
- **独立 oracle 证据**：13,753 cases 中 **38** 条（D20 >20 位 / D60 >60 位 operand 与 ±0 的 plus/minus；含 `0.12345678901234567890123456789`、`1e+51` 长串等）。
- **Spec 依据**：§2.2.5 第 2 条「**每一步**运算按所属实例的 precision（20 或 60）有效数字做 ROUND_HALF_UP 舍入；运算顺序不可合并/重排」；§8.4 第 1 条（硬要求：每步算术按实例 precision + ROUND_HALF_UP 舍入且顺序不合并）与必测项「20/60 每步舍入与顺序」。
- **影响**：外部市场当前主链的 minus/times/div 操作数多为已舍入结果或正数，未直接触发 fixture 失配；但这是共享 `richer-core::decimal` 的硬约束违例，任何后续 Decimal 消费方/新 fixture 都会踩中。
- **修复方向**：零操作数分支同样走 `round_finite`（保留 `-0`/零符号规则），并补 `plus(0)/minus(0)/0.plus(x)` 的 D20/D60 长数字 oracle 向量。

### B2. Decimal 方案 A：`pow` 边界语义偏离 decimal.js（`(-0)^哪怕` 符号、`NaN^0`）

- **位置**：`decimal.rs` `pow_int`：`DecKind::NaN => Decimal::nan(spec)` 在 `exp==0` 前先返回（约 L522）；零底数分支 `exp > 0` 恒用底数符号 `neg`，未按 `exp % 2` 取舍（约 L523–545）。
- **最小反例**：
  - `D20('-0').pow(2)`：期望 JS `toString "0"`、`valueOf() "0"`、`toNumber()===+0`（`Object.is(-0, -0)` 为 false）；Rust 实际 `valueOf "-0"`、`toNumber()` 为 `-0`（bits `9223372036854775808`）。偶数正指数均错（2/4/12/16/32/64/100/192/256/256…；D60 同）。
  - `D20('NaN').pow(0)`：期望 `"1"`（decimal.js `NaN^0 = 1`），Rust 实际 `"NaN"`。
- **独立 oracle 证据**：**40** 条 `pow(-0, even)`（含 D20/D60/fuzz）+ **2** 条 `NaN^0`。
- **Spec 依据**：§2.2.5 第 2 条（`pow` 按实数整数指数语义 + 实例 precision 舍入）、第 7 条/NaN 语义；§8.4 第 1/4 条「精确复刻 §2.2.5 的 decimal.js 语义」。
- **修复方向**：零底数正幂符号 = `neg && exp % 2 != 0`；`NaN^0` 在 NaN 分派前处理 `exp==0 → 1`；补 oracle 向量。

### B3. `external-trailing-exit`：`peakPriceBnb` 为 Decimal60 输入时用 60 位精度参与回撤运算，翻转 `shouldSell`

- **位置**：`rust/crates/richer-collector/src/external_trailing_exit.rs` `state_peak_decimal` 的 `$jsDecimal` 分支（约 L111–125）按 marker 的 `precision:60` 直接返回 D60 `Decimal`；分支 B（L204–214）用 `prev.minus(...).div(...).times(100)` 时以 `prev.spec`（60 位）舍入。
- **最小反例**（fixture 输入格式，`thresholdPct=25`）：
  - 输入：`state.peakPriceBnb = {"$jsDecimal":{"str":"0.6378773463318433359352635126916864","precision":60}}`，`priceBnb='0.4784080097488825019514476345187648'`，`drawdownPct=25`，`nowMs=7`
  - 期望（真实 JS `evaluateExternalTrailingExit`：`new Decimal(D60实例)` 得 **D20** 实例、保留全部输入数字，算术按 20 位逐步舍入 → raw `24.999999999999999999`）：`shouldSell=false`，`triggeredAt` 不写入，`drawdownPct=25`（number）
  - 实际（Rust probe）：`shouldSell=true`，`state.triggeredAt=7`，`drawdownPct=25`
- **为何 fixture 未发现**：`ete.peak_decimal60_input` 的 peak 恰为 20 位 `0.33333333333333333333`，D20/D60 在该例不产生 `shouldSell`/字段差异；换成 >20 位 peak 即暴露。
- **Spec 依据**：§2.6「`prevPeak = ... new Decimal(next.peakPriceBnb)`（默认 decimal.js precision 20）」；§2.2.5 第 1/2 条（跨精度 `new D20(D60)` 保留输入全位数，但**运算**按所属实例 precision 20 舍入）；§4.13 同款；§7.4 trailing 必含「`peakPriceBnb` 非字符串（Decimal/number）」。
- **修复方向**：`state_peak_decimal` 对 `$jsDecimal`（以及其它 Decimal 来源）统一转成 `DECIMAL20` spec（构造器不截断，仅切换 spec；`from_decimal_with(DECIMAL20, &d)` 或直接用 `from_str_with(DECIMAL20, str)`），并补 >20 位 Decimal60 peak 的恰线 fixture。

### B4. `pool-discovery::discover_main_pool` 缓存语义/调用次数与 JS 不一致（caller cache 不共享、token decimals 重复读）

- **位置**：`rust/crates/richer-collector/src/external_market/pool_discovery.rs` `discover_main_pool`（约 L845–863）：初始 `read_decimals_opt` 写入 `o.decimals_cache.clone()` 后被丢弃；`ctx_decimals` 再次 `o.decimals_cache.clone()`（不含刚读到的 token decimals）；`ctx_quote_rates = o.quote_rates.clone()`，函数返回后 caller 的 Map 未更新。
- **最小反例**（同一 provider：pair=TOKEN/WBNB，decimals=18）：
  - 输入：`discover_main_pool(provider, BSC, TOKEN, { decimalsCache: new Map(), bnbUsd: D('400') ... })`
  - JS 实际：初始 `readDecimals(token, o.decimalsCache)` 写入 `TOKEN→18`，`ctx.decimalsCache` 复用同一 Map → 候选 `token0` 命缓存；`decimals@TOKEN` 调用 **1 次**、总 `decimals` 调用 **2 次**、caller Map 变为 `{TOKEN:18, WBNB:18}`。
  - Rust probe 实际（`seed_empty`）：`decimals@TOKEN` **2 次**、总 `decimals` **3 次**、caller `decimals_cache` 长度 **0**（不更新）。
  - quoteRates：`options.quoteRatesSeed={}`（同一 Map）时，JS `ctx.quoteRates` 复用调用方 Map 并把解析出的 quote rate 写回（跨币复用）；Rust clone 后丢弃，返回后 caller Map 仍为 0，且 `discover_main_pool` 签名取 `&DiscoverOptions`，无法回写。
- **Spec 依据**：§2.3.4「ctx 默认：decimalsCache/quoteRates **调用方 Map** 或新 Map」；§2.2.5 注「`quoteRates` 调用方 Map 或新 Map 跨币复用」；§9 EOQ-10 / DIV-M4-003「Rust 提供显式 `PoolDiscoveryConfig`/缓存上下文/`now_sec`，**行为与 JS 相同**」。
- **影响**：候选排序/chosen 结果不变，但 provider 调用次数与 caller 缓存副作用可观察（多一次 `decimals` eth_call、跨币复用失效），与「行为与 JS 相同」不符；`discover_main_pool` 属 ledger 全量 API（watcher 不调用）。
- **修复方向**：初始读取与 `ctx.decimals_cache` 共用同一可变缓存（至少复用 `initial_cache_opt` 作为 ctx cache；理想是 `DiscoverOptions` 接收 `&mut` cache/quote_rates 以保留调用方跨币复用语义）；补「empty caller cache / caller quoteRates seed」fixture。

## 非阻塞遗留与观察

| 编号 | 项 | 证据/说明 | 建议/是否影响验收 |
|---|---|---|---|
| N1 | fixture `specSha256` 与 r4 不一致；`--check` 在 HEAD 直接失败 | 8 文件 `specSha256=104efc8e…`（82e51811/r3+O-15）；HEAD r4 sha=`c8e653cd…`。recorder L43 硬编码 `SPEC_SHA_ASSERT='104efc8e…'`，在 51c1c5e4 上直接 `--check` 报错；替换为 82e51811 spec 后 `--check` 8 文件+index+sample+large-manifest 字节一致（r3→r4 diff 仅措辞/路径/§14，无 fixture 语义变化）。 | 更新 `SPEC_SHA_ASSERT`/fixture specSha 到 r4 或文档明确 `--check` 需配合录制时 spec；内容已独立验证无漂移。建议同步（不阻塞 fixture 内容） |
| N2 | `$jsDecimal` 未落入 `scripts/rust-parity/core-fixture-codec.cjs` | GAP-M4EXT-3 自述仅 harness 侧实现 `encodeExt/decodeExt/validateEncodedExt`；spec §10.2 item7 明确要求写入 core codec 并与 M4-T5 评审；core codec 单测缺失。 | 需 Lead 确认延后或补入；当前 fixtures 自洽 |
| N3 | Decimal parse 边缘与错误文案（24 条 oracle 差） | Rust 接受 `1__0`/`_1`/`1_`（JS 拒绝）；拒绝 `-0x10`/`+0x10`/`-0b101`/`-0o17`（JS 接受）；`1e999…` JS→Infinity、Rust 保留有限 `i64::MAX/4` 指数；`+-1`/`--1`/`+.`/`-.` 错误串 JS 去首符号而 Rust 回显原文。§2.2.5 明确列出的非法构造（`''/abc/null/undefined/true/{}`）文案逐字一致。 | 非必需 surface（radix/underscore/极值）；若要「exact decimal.js」建议对齐校验规则与指数溢出→Infinity/0；补 oracle 向量 |
| N4 | Watcher `log.address` falsy 判定偏离 JS | 独立 JS 探针：`address: 0`（或 false/数组）在 JS `if (!log.address) return` 前返回、不计任何 stat；Rust 仅把 null/空字符串视为空，`js_string_value(0)="0"` 会进入 foreign 判定并 `droppedForeignLogs++`。真实 log address 为字符串，不影响正常路径。 | 建议按 JS truthiness（0/false/空串/空数组）统一早退；不影响 fixtures |
| N5 | `parseBlockNumber` 缺键错误文案 `null` vs `undefined` | fixture 用 `{"$jsUndefined":true}` 覆盖（输出 `undefined`）；若 log 实际缺 `blockNumber` 键，Rust `unwrap_or(Value::Null)` → `blockNumber 非法: null`，JS → `blockNumber 非法: undefined`。 | 小修 `missing` 分支区分缺键/显式 null |
| N6 | `masked_url` 对 URL 以 `/ws/` 结尾时多替换 | probe：`wss://rpc.ankr.com/bsc/ws/` → Rust `.../ws/***`；JS regex `/\/ws\/[^/?]+/` 至少需 1 字符，未匹配返回原串。 | 低概率畸形配置；可按 regex 语义加字符判断或用标准库正则 |
| N7 | `create_provider` 超时边界与形态 | 输入 `-5` → Rust `timeout_ms=0`（JS `??` 保留 -5）；`1.5` → Rust 截断为 `1`（JS 1.5）；且返回 `TimedJsonRpcProviderConfig` 描述结构而非真实 provider（真实 adapter 切片尚未做）。fixture 仅 default 8000 / 1234。 | 适配真实 provider slice 时按 JS `??` 语义（含 0/负数/浮点/nullish）实现，并补边界 case |
| N8 | `WatcherInitInfo` 未承载 `heartbeatMs/rpcTimeoutMs/subAckMs/reconnectMinMs/reconnectMaxMs` 透传；`Watcher` 无 `get_stats`/`_anchoring` | M5 trait 只需 start/stop/watch/unwatch/is_watching/get_watch/chain.wbnb + onPrice；但 spec §2.5.1/§2.5.2 列出构造参数透传与 getStats、_anchorWatch in-flight 去重。同步纯模型下 fixture 通过；真实 adapter 需正确转发这些选项，且不能在 same-ack 上既 watch 内锚定又 `handle_subscribed` 二次锚定（否则 anchorCount/调用次数与 JS 真异步流程不同）。 | adapter/M5 对接时补齐并补同一 ack 单次锚定测试 |
| N9 | Harness 弱断言/测试替身 | ① `emw.logger_throws_swallowed`：JS harness 真抛，Rust `FakeLogger` 未读取 `input.logger.throwLevels` 不抛，且生产 `WatcherLogger::log` 无 catch（Rust 异常=panic）；② `chain_config` 的 `resolveAnkrUrls` 与 `pool.createProvider` 在 test adapter 内重写/仅 source lock，未调生产 `resolve_ankr_urls_from_env`/真实 provider（我已独立 probe 验证生产函数一致）；③ `external_wiring` 的 DIV-M4-001 init/arm/restore/graduation 与 `init` 成功等多为 harness 硬编码/本地模型，`em_wiring_init_failure_failclosed_div_001` 的完整 degraded→retry→recover 用 `TakeoverModel` 本地模型而非生产 wiring；`emw.lgi_fa_graduated_true_quote_present_short_circuit` 也硬编码返回；④ GAP-8 称 `readDecimals` -1/小数/非数由 Rust 直接单测覆盖，实际仅有 u64 trait + `pool.readDecimals_37/255`（类型使负/小数不可达，未见注错单测）。 | 这些不影响 M4 纯模块对拍结论，但 M5/后续必须补真实生产路径测试；logger 吞错契约需 M5 adapter 处理或明确 trait 无异常 |
| N10 | `external_trailing_exit` 生产 state 泄漏 fixture 编码标记 | `json_number` 对非有限 drawdown 使用 `jsnum::encode_number`，返回 `{"$jsNumber":"NaN"}` 对象；仅 `peakPriceBnb` 为 `'NaN'/'Infinity'` 的非法状态触发（`shouldSell=false` 且 fixture 期望 marker）。JS 为 number NaN；若 M5 把 state 序列化进 metadata，将出现 marker 对象而非 null/NaN。 | 非法峰值边缘；建议 M5/state 序列化层显式处理或返回 `Value::Null` 并记录 |
| N11 | `enumerateCandidates`/`evaluateCandidate` 并行语义 | Spec §2.3.4 要求所有 getPair/getPool 并行（Promise.all），任一 reject 整个 reject；Rust 同步 trait 下逐条顺序调用，首个错误即停，错误路径 provider 调用集合/顺序与 JS 不同（结果错误消息一致）；性能也非并行。fixture reject case 只断言 throw 文案，未锁调用数。 | 与同步纯模型取舍相关（Trait 为同步）；若后续生产 adapter/性能需要，改为并发调度并补 error path 调用断言 |
| N12 | Wiring 归属与实现位置 | spec §0.1/§2.7 明确 engine 接线归 M5 `richer-engine`；M4 在 `richer-collector/src/external_market/wiring.rs` 新增纯 helper（DIV-M4-002/B4/predicates/strategy 构造），未改 richer-engine；M5 spec（abstract r5/traders-live r3）引用 external 为唯一权威并认领 `abstract::external` 等模块。未发现接口冲突（M5 trait 所需 watcher 方法/chain.wbnb/onPrice 均存在）；但 `wiring.rs` 属超出 spec §8.1 建议布局的额外切片，M5 不要另建第二份契约实现。 | 建议 PM 在 ledger/active-surface 登记归属；M5 直接复用或明确接缝 |
| N13 | 文档/元数据同步项 | ① `docs/rust-migration/divergence.json` DIV-M4-001/002/003 均存在且 accepted-lead，与 spec 一致（commit 字段写 baseline 而非登记 commit，无功能影响）；② `ledger.json` `collector.external-market` 仍 `status=pending/spec=null/owner=null` 且 JS 列表未含 `external-trailing-exit`；③ `test-matrix.json` 两个 `_test_external_*` 仍 `pending-triage/parityFixture=null`；④ `active-surface.md` 仍「骨架」；⑤ spec §7.4 的 T322 数值示例 `8.007158e-9` 为笔误（真实 Decimal60 `spot=1.09295e-7 × rate=0.07326169797 = 8.00713727963115e-9`，fixture 已按实测录制并在 note 说明，GAP-M4EXT-4）；⑥ spec §6.6 `EvmRpc::get_pool` 签名未含 factory，实现新增 `factory: &str` 参数（因需区分 classic/alpha 两个 V3 factory，fixture `to=factory` 已验证，属合理必要偏差）。 | 均为文档/同步项，不影响当前运行结果，但应在 M4 gate 结项前/由 PM 同步，避免验收审计漂移 |
| N14 | 大 fixture 与真实网络 adapter 边界 | `large-manifest.json` 登记 1500 事件 / 1,430,340 bytes / sha256 的文件在 182（本地无该文件，未做远端核验），且 manifest 明示为**合成确定性序列**（非真实 ANKR 抓帧；GAP-9）；真实 ANKR WSS/HTTP/ethers adapter 未在本 commit 落地。 | 见下节「允许范围判定」 |

## 未做项 / 边界的 spec 允许范围判定

1. **真实网络 adapter（ANKR WSS/HTTP/ethers provider）未实现**：**在 spec 允许范围内（本 slice）**。§8.1/§6.6/§8.4 item3 规定业务逻辑 trait 注入、零网络零 DB 单测，并写明「真实 adapter 切片前纯逻辑/规格/fixture 可零新依赖推进」，真实 adapter 只允许在生产 adapter/support 层按 O-15 锁版本引入 tokio/WS/HTTP/alloy 等；本 commit 确实零新依赖、纯 trait 注入。
   但需明确：当前 `ExternalMarketWatcher`/`AnkrWsClient`/`pool_discovery::create_provider` **不能直接联网运行**（`create_provider` 仅是配置描述结构），真实 adapter + O-15 依赖清单（版本/许可证/传递依赖）评审须在后续 slice 完成，否则外盘无法实盘。
2. **完整 engine 接线留 M5**：**在 spec 允许范围内**。§0.1/§2.7 明确 `FourMemeWssTradingEngine` 的全部外盘挂点/7 抑制点/PCS trader/恢复/毕业由 M5 `richer-engine` 实现，本文只定义契约；M5 spec（abstract r5 / traders-live r3）一致认领。**但 M4 的 88 wiring fixture 不能当作 M5 已实现证明**：`external_wiring_fixture_parity` 大量 op 由 test adapter 本地模拟，DIV-M4-001 完整状态机仅本地 `TakeoverModel` 自证，生产 `wiring.rs` 只覆盖若干纯 helper。M5 验收必须对实际 `richer-engine` wiring 跑独立测试/逻辑全链路验证。
3. **large replay 182 大样本**：**在 spec 允许的 CI/零网络验收边界内**（§7.3 明示大 fixture 不进 git、存 182、测试默认跳过，CI 零网络只跑 git 内 8 小 fixture）。但两点需登记：① 该大样本为合成序列而非 §7.3 所述「真实长序列」，manifest 已自述；② 本地按任务边界无法远程校验 182 文件 bytes/sha256（manifest 声称已上传核对）。若验收要求「真实抓包长序列」，需另补真实录制。

## 通过项要点（供修复复验回归）

- 450 fixtures 全部可被 Rust 重放（`--check` r3 字节一致；8 小文件均 <256 KiB）；独立 JS 源校验（纯函数/ pool / trader drift / T322）未发现 fixture expected 本身错误。
- 关键数值与行为符合 spec：V2/V3 decode、spot/`sqrtPriceX96` (含 dec0/dec1 ±、负指数)、`formatNumeric`、trailing 20 位恰线/tie `24.999999999999999999`/`shouldSell=false`/`drawdownPct=25`/`'0'`/`'NaN'`/`'Infinity'`/`abc`、pool 四闸/原因/tie 稳定排序/quote V2/V3/dust/cache reload、watcher 冷 quote 两解析序/EOQ-6 同块/同 tx 去重/错误码保留、ws-client 退避+心跳+断线 waiter quirk+帧分派、PCS quote 来源（B4）、DIV-M4-002 DB 补全/FA true 不降级/回退、7 抑制点 predicate 与策略构造均符合。
- 无禁用构造、无新依赖、O-15 方案 A 自研 U256/Decimal；工作区构建 729 tests 全绿，collector-core 167 scenarios 全部通过；JS 回归锚 8/8 ×2 通过。

## 复验建议（最小集）

1. 修复 B1/B2 后，重跑独立 oracle fuzz（含 zero operand D20/D60、`pow(-0, even/odd/negative)`、`NaN^0`、parse 边界）与 `richer-core` 全量。
2. 修复 B3：`state_peak_decimal` 统一 D20 spec；追加 `/tmp` 最小反例为 fixture（或测试）并复跑 `external-trailing-exit` 90+。
3. 修复 B4：缓存共享语义对齐 JS（caller cache/quoteRates 回写或至少同调用内初始读与 ctx 共用）；补 empty-seed / quoteRates seed 的 provider 调用次数断言。
4. 处理 N1/N2 元数据（specSha/hardcoded check / core codec）与其余非阻塞项后，再由 M5 QA 对真实 engine 接线与网络 adapter slice 分别验收。

---

## 复验 2（基于 `fa2fad3e`；2026-12-25）

- 复验对象：commit **`fa2fad3e`**（`fix(rust-core,rust-collector): external QA B1-B4 (Decimal rounding/pow/cache) + fixtures 453 (r4 spec)`；当前主分支 HEAD 在其后且有 PM 同步/M5 提交，本文复验固定该 commit 的隔离快照）
- Spec：`docs/rust-migration/specs/richer-collector/external-market.md` r4（快照 sha256 = `c8e653cd…`，与 fixture `specSha256` 一致）
- Fixtures：`rust/fixtures/collector/external-market/**`，**8 文件 / 453 cases**（原 450 + B3 1 + B4 2）
- 方法：`git archive fa2fad3e` → `/tmp/m4-qa-fa2fad3e` 独立快照（不碰工作树）；`/tmp` 内 `CARGO_BUILD_JOBS=2 --offline`；只读复用 ethers 6.16.0/ws/decimal.js 10.6.0；独立 Decimal oracle、collector/pool 探针、JS 行为探针；只改本报告，未改代码/spec/fixtures，未 commit。

### 复验结论

**PASS**。B1–B4 全部闭合，证据如下；同一提交的回归、红线、fixtures 与独立反例均通过，未发现新的 blocking 问题。初验非阻塞遗留中 N1/N3/N4/N5/N6/N7/N9 已在本提交修补，其余遗留维持非阻塞（见下）。

### 复验证据表

| 项 | 复验方法/命令 | 结果 |
|---|---|---|
| 隔离快照 | `git archive fa2fad3e` → `/tmp/m4-qa-fa2fad3e` | 完整快照；spec r4 sha `c8e653cd…` = fixture `specSha256` |
| `richer-core` | `CARGO_BUILD_JOBS=2 cargo test -p richer-core --offline` | **149 passed / 0 failed / 1 ignored**（122 unit + 27 parity；decimal **16 tests**，含 `decimal_zero_operand_and_pow_edges`、`decimal_parse_edges_match_decimal_js`、`decimal_fuzz_oracle_vectors` **1614 vectors**）；**0 warning** |
| `richer-collector` | `CARGO_BUILD_JOBS=2 cargo test -p richer-collector --offline` | **109 passed / 0 failed**（external_pool 7、external_pure 5、external_watcher 2、external_wiring_contract 7、external_wiring_parity 1、external_ws 1、m4_collector_replay 2、collector_fixture_replay 4、collector_units 27、core_units 10、sender_resolver 10、spec_gaps 20、writer_backfill 10、cli 3）；**0 warning** |
| collector-core 回归 | `cargo test -p richer-collector --test m4_collector_fixture_replay --offline -- --nocapture` | `m4 collector fixtures: **167 scenarios OK**` |
| 全 workspace | `CARGO_BUILD_JOBS=2 cargo test --workspace --offline --no-fail-fast`（完整快照） | **789 passed / 0 failed / 3 ignored**；无 FAILED；仅既有 richer-config/richer-engine/richer-web 3 条 `unused dependency richer-core` manifest warning（M4 crate 0 warning） |
| JS 回归锚 | `node test/_test_external_market_watcher.cjs`、`node test/_test_external_trailing_exit.cjs` | **8/8**、**8/8**（rc=0） |
| recorder `--check`（当前 r4） | 快照内 `GIT_DIR=<repo>/.git M4_ETHERS_DIR=... NODE_PATH=... node scripts/rust-parity/record-m4-external-fixtures.cjs --check`（无临时替换 spec） | **RC=0**：`OK --check：8 files + index + sample + large-manifest 字节一致`；逐文件 21/96/91/75/35/46/88/1 = **453 cases**；pool 257,410 B / watcher 255,968 B 均 <256 KiB |
| 453 fixtures 元数据 | 自写脚本核对 8 文件 + index | 8 文件 453 cases；expectIds 453；divergence 14；jsOnly 1；baseline `093732b3`、sourceSha256 逐项匹配、index files/sha256/bytes/caseCount 全一致；`specSha256=c8e653cd…`；无偏差 |
| 独立 pure/pool/JS 校验 | 自写脚本（已切到 `fa2fad3e` 快照） | chain 20/20、swap 86/86、trailing **72/72**（含新增 B3 case）、pool 选定 66/66 + utils/constants 一致；9/9 watcher 行为探针、7/7 ws 行为探针全通过 |
| 红线/依赖/禁用项 | 自扫生产源 + `git diff 51c1c5e4 fa2fad3e -- Cargo.*` | 未新增依赖（Cargo.toml/Cargo.lock 相对 51c1c5e4 无 diff）；`external_market/*.rs`、`external_trailing_exit.rs`、`decimal.rs` 非测试段、`abi.rs`、`timer_trace.rs` 无 `.unwrap()/.expect(/panic!/unreachable!/SystemTime/Date.now/.round()/unsafe`；新增 `catch_unwind` 仅用于吞 logger panic；无新 DB/网络/墙钟路径 |

### B1–B4 闭合核对

| 项 | 修复核验（源码 + 独立反例） | 复验判定 |
|---|---|---|
| **B1** Decimal 零操作数舍入 | `decimal.rs` `add_signed` 零分支改走 `round_finite`。独立 probe：`D20('0.123456789012345678901234567890').plus(0)` / `minus(0)` / `0.plus(x)` 均得 `0.1234567890123456789`；D60 61 位 +0 得 `1e+60`。独立 oracle **8753 cases 0 mismatches** | **闭合** |
| **B2** Decimal pow 边界 | `pow_int` 先判 `exp==0 → 1`（含 NaN/±0/±Inf）；零底数正幂符号 `neg && exp%2!=0`。独立 probe：`D20('-0').pow(2)` → `str "0"`、`valueOf "0"`、toNumber bits `0`；`D20('NaN').pow(0)` → `"1"`。oracle **8753 + 5000 = 13,753 cases 0 mismatches** | **闭合** |
| **B3** trailing Decimal60 峰值 | `external_trailing_exit.rs` `state_peak_decimal` 的 `$jsDecimal` 改按 `DECIMAL20` 构造（保留全部位数、spec=20）。独立 probe 最小反例（peak `0.6378773463318433359352635126916864` / price `0.4784080097488825019514476345187648` / 阈值25）：`shouldSell=false`、无 `triggeredAt`、`drawdownPct=25`、`lastAt=7`，与真实 JS 一致；新增 fixture `ete.peak_decimal60_full_digits_reconstruct_d20`（trailing 90→91）通过 | **闭合** |
| **B4** `discoverMainPool` 缓存共享/回写/复用 | 签名改 `&mut DiscoverOptions`（`discover_main_pool` / `discover_native_rate`），caller `decimals_cache`/`quote_rates` 共享并在返回/错误路径回写；`discover_native_rate` 临时改 `is_native/bnb_usd` 后恢复。独立 Rust probe vs 独立 JS：① 空 `decimalsCache`：Rust `decimals@TOKEN=1`、总 decimals=2、caller cache len=2；JS 相同（原 2/3/0 → 现 1/2/2）；② 预填 token cache：Rust 总 decimals=1、caller len=2；JS 相同；③ 无 cache：Rust 总 decimals=3、token=2；JS 相同；④ 跨币 quoteRates：首 discover T 调 `getPair(Q,WBNB)` 且 `cacheDec=3, cacheQ=1, rate=0.5`；第二次 discover T2 不再调 `getPair(Q,WBNB)`（false）、调用 `getPair(T2,Q)`（true）、`T2 decimals=1`、`cacheDec=4, cacheQ=1, rate=0.5`、chosen=Q，与独立 JS 完全一致；新增 2 fixtures（pool 73→75）通过 | **闭合** |

### N3–N9 修补抽查（fa2fad3e）

- `decimal` parse：独立 8753 oracle 的 24 条 parse 差全部闭合；另加 45 条边界串（`-abc/+NaN/-NaN/-0x0/+0b0/-0o0/0x1_f/1e2_3/1e_2/±超长指数/0e超长指数` 等）独立对比 **45/45 一致**。
- `watcher` 地址 truthiness：`on_client_notification` 改 JS truthiness（0/false/""/null 早退不计 stat；`[]`/`{}` 为 truthy 走 droppedForeignLogs）；新增 `watcher_falsy_address_truthiness_matches_js` 覆盖 6 形态并通过。**注**：初验 N4 括号中把「数组」列为早退项不准确，JS 空数组为 truthy，本次按 truthiness 复验为准。
- `logger` 吞错：生产 `_log` 加 `catch_unwind`；fixture harness `FakeLogger` 按 `input.logger.throwLevels` 真实 panic，`emw.logger_throws_swallowed` 及 watcher parity 通过。
- `parseBlockNumber`/`parseLogIndex` 缺键：返回 `undefined` 文案（显式 null 仍 `null`）；probe 与新增 contract test 通过。
- `mask_ws_url`：URL 以 `/ws/` 或 `/ws/?...` 结尾保持原串；`/ws/key`、`/ws/key?x=1`、`/ws//ws/abc` 与 JS regex 一致；probe 与 contract test 通过。
- `create_provider`：超时字段改 f64，`null→8000`、`0→0`、`-5→-5`、`1.5→1.5`（JS `??` 语义）；probe 与 `create_provider_flags` 通过。

### 复验后仍为非阻塞遗留（不阻断 PASS）

- **N2** `$jsDecimal` 仍在 m4 harness 侧实现，未合入 `scripts/rust-parity/core-fixture-codec.cjs`（GAP-M4EXT-3 / spec §10.2 item7 仍待落实）。
- **N8** `WatcherInitInfo` 未承载 heartbeat/rpcTimeout/subAck/reconnect 等透传、watcher 无 `get_stats`；真实 adapter/M5 对接时需确保同一 ack 不双重锚定。
- **N10** `json_number` 对 NaN 仍返回 `{"$jsNumber":"NaN"}` marker（仅非法峰值 NaN 状态路径）。
- **N11** `enumerateCandidates`/`evaluateCandidate` 仍为同步顺序调用（Spec §2.3.4 Promise.all 并行语义；错误路径调用集合/性能不同，结果一致；fixture 未锁并行时序）。
- **N12** M4 新增 `richer-collector::external_market::wiring` 纯 helper 超出 §8.1 建议布局，engine wiring 仍归 M5；M5 需复用/避免双实现。
- **N13** 文档/元数据：T322 spec 笔误（fixture 已按实测）、`EvmRpc::get_pool` factory 参数偏差；ledger/test-matrix/active-surface 同步在 fa2fad3e 快照仍待 PM（后续主分支已有 PM sync 提交，不在本复验对象内）。
- **N14** 真实网络 adapter 未实现、large replay 为合成序列且本地未远程核验 182；均在 spec §8.4/§7.3 允许边界内（M5/后续 adapter slice 验收）。
- `453 fixtures` 独立 JS 源校验与 Rust parity 均绿；未发现新回归。

**复验 2 结论：PASS（基于 `fa2fad3e`；初验 B1–B4 已闭合、无新回归）。**
