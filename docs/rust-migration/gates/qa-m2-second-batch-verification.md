# QA 独立验证报告：M2 第二批（配置 / Gate0 / 覆盖矩阵 / Runner / CLI）

- **验证人**：rm-qa（独立验证）
- **日期**：2026-12-25（快照 commit 时间 2026-12-24）
- **验证对象**：HEAD 快照 commit `37efcf4f`（`feat(rust-backtest,rust-cli): M2 batch 2 config/Gate0/coverage/runner/CLI (r4 aligned)`）
- **参考规格**：
  - M2 `docs/rust-migration/specs/richer-backtest/backtest-engine.md` r4（快照内 sha256 `6726f6df938b8ba4ba96b58a4ef82f9dfb95a8202c4af445dab729dd5dca09de`）
  - 配套 `docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md` v2.1（sha256 `663febc26694811986d71ff23180308183c043e73ea72188c98c44534b98b0ad`）
  - M5 `docs/rust-migration/specs/richer-engine/abstract-engine-mechanisms.md` **r5**（当前工作树；r5 提交 `c8a89964`/`cca75ddb`/`a3342139` 晚于快照 `37efcf4f`，快照内该文件为 r4）
  - `docs/rust-migration/gates/qa-m2-m5-spec-reverify.md`、`docs/rust-migration/gates/qa-m2-first-batch-verification.md`
- **隔离方式**：`git archive 37efcf4f | tar -x -C /tmp/qa-m2b`；所有编译/测试/探针只在 `/tmp/qa-m2b`（含临时探针 `rust/crates/richer-cli/tests/qa_probe.rs`，未入库）执行；未触碰工作树并行改动；未修改代码/spec/fixtures；未 commit；仅创建本报告。
- **范围约束**：零真实 DB/网络；静态检查只读代码；`CARGO_BUILD_JOBS=2` 串行执行（未并发 heavy cargo）。

---

## 0. 结论摘要

> **修订状态（复验 3，2026-12-25）**：初验对象 `37efcf4f` → FAIL（6 blocking）；复验 2 对象 `075213c5` → FAIL（B1–B6 闭合，余新 B7）；**复验 3 对象 `570672b8` → PASS**（B7 闭合：真实 PackRow/experiment_id 透传、无标识伪造；131 targeted tests 全绿 0 warning；spec/index 同步；仅余非阻塞 API/措辞建议）。下方 §0–§5 与「复验 2」保留为历史记录，最终结论以文末「复验 3」为准。

**初验结论（`37efcf4f`）：FAIL（NEEDS-FIX）**。第二批补齐了配置解析、Gate0 主体、覆盖矩阵校验、runner 库/驱动与 `richer-cli backtest` 入口，目标 crate 124 测试全绿、0 warning、生产源码禁用项扫描为零、错误文案大体逐字对齐，质量明显高于骨架阶段。但独立反例实测发现 **6 项 blocking**：其中 `memPullTicksFromIndex` 截帽 head 行 `block_time` 与 JS 不一致（T148d 数据缺口）、Gate0 E3/E4 扫描顺序早于 `resolveModules` 标准校验、状态写回 payload 与 spec/JS 不一致（`running` 丢 `stopped_at:null`、`--force` initializing 多写 `updated_at`、启动失败 payload 与 JS/spec 冲突）、抽象 spec r5 已把 `observationSignals` 踢出 E8 而实现仍拒启、serial 失败时 note 与 done 输出顺序与 shell/spec 相反、`FROZEN_MODE=""` 未按 `|| 'auto'` 回落。

| 维度 | 结论 | 一句话 |
|---|---|---|
| `cargo test -p richer-backtest -p richer-cli --offline` | **PASS** | 124 passed / 0 failed / 2 ignored（perf manual），0 warning |
| `cargo test --workspace --offline` | **PASS（附注）** | 575 passed / 0 failed / 3 ignored；4 条其它 crate 历史 manifest `unused dependency richer-core` warning（非本批改动） |
| 生产源码禁用项静态扫描 | **PASS** | `richer-backtest/src`、`richer-cli/src` 无裸 `.unwrap()/.expect(/panic!/unreachable!/SystemTime/Date.now/.round()/unsafe`；`condition.rs` 既有 bench `Instant` 豁免 |
| 依赖符合 O-15 | **PASS（附注）** | 仅新增 workspace 内已有依赖边（`richer-strategy`/`rust_decimal`/`richer-core`/`serde`），无新外部包/异步/网络/加密依赖；直接使用 `rust_decimal` 需注意 20 位精度口径（见 §4） |
| Gate0 E1–E8 / 聚合文案 / E2 helper | **FAIL** | 文案/顺序/正反例大多逐字通过、E2 与 M3 helper 逐字节一致；但 Observation E8 与 r5 冲突、E3/E4 相位顺序错位 |
| 配置解析边界 / preBuy reason / 91 键 | **PASS（附注）** | 退役键/互斥/blockClock 原值串/缺省一致；`reason` S4 正确；91 键（实际 JS 91，非 88）顺序与 `\|\|`/`??` 逐键 0 diff；`factorSellFilter` 校验待 T6 接线 |
| Coverage 机检 | **PASS（附注）** | 29/7/119/490（policyMissing 8）独立计数一致、差集门/最小腿/双 schema 通过；schema 校验有两处宽松（见 §4） |
| Runner / CLI / 锁 / 日志 / 退出码 | **FAIL** | 锁/日志/退出码/并行 warm→frozen/超时/信号/回退基本达标；serial 失败输出顺序、`FROZEN_MODE=""`、状态写回 payload 为 blocking；DB adapter/runner CLI 未接线属遗留 |
| 测试改动（dataless 守卫等） | **PASS** | Linux/182 恒为 false 不影响验收；仅本机 iCloud 占位时跳过真实样本（与缺文件同路径），断言未削弱；ignored perf 合理 |

---

## 1. 独立验证记录与证据表

### 1.1 构建、测试与静态扫描（快照 `/tmp/qa-m2b`）

| 命令/检查 | 结果 | 证据 |
|---|---|---|
| `cargo test -p richer-backtest -p richer-cli --offline` | **124 passed / 0 failed / 2 ignored / 0 warning** | `richer-backtest`: fixtures_parity 14、hourly 4、parallel_plan 4、perf 0(2 ignored)、qa_fixes 11、stats 9、t1_config_gate0 19、tick_cache 13、units 5、write_buffer 11；`richer-cli`: lib 6、m2_t8_cli 13、m2_t8_runner 15；日志 `/tmp/qa-m2b/test_bt_cli.log` |
| `cargo test --workspace --offline` | **575 passed / 0 failed / 3 ignored** | `EXIT=0`；日志 `/tmp/qa-m2b/test_ws.log`。4 条 manifest warning：`richer-collector`/`richer-config`/`richer-engine`/`richer-web` 的 `unused dependency richer-core`（均非本提交改动文件；第一批 QA 已有同类历史 warning） |
| 生产 src 禁用项扫描 | **0 命中** | `grep -rnE '\.unwrap\(\)|\.expect\(|panic!|unreachable!|SystemTime|Date\.now|\.round\(\)|unsafe' rust/crates/richer-backtest/src rust/crates/richer-cli/src` 无输出；`condition.rs` 仅既有 bench `Instant::now()`（豁免范围） |
| 依赖变更（`git diff 37efcf4f^ 37efcf4f`） | 无新增包 | `richer-backtest` +`richer-strategy`+`rust_decimal`；`richer-cli` +`richer-backtest`+`richer-core`+`serde`；均 workspace 已有；`Cargo.lock` 无新版本包（collector 的 `indexmap` 边是既有 manifest 补齐）；无 tokio/reqwest/网络/加密依赖 |
| 测试零真实 DB/网络 | 通过 | 新测试全部 trait/fake/临时目录；无 supabase/HTTP 请求；`m2_perf` 2 项 `#[ignore]` 仅手动 benchmark，合理 |

### 1.2 Gate0 独立核对

| 检查 | 结果 | 证据 |
|---|---|---|
| E1–E8 / E2b 顺序与逐字文案 | **基本 PASS** | `m2_t1_config_gate0.rs` 19 测试通过；临时探针输出聚合头/条目与 M5 §3.6.1/§3.6.3/§3.6.4、M2 §2.7 B 逐字一致；E2 helper 复用 `collect_gate0_jev_module_violations`，组合错误与 M3 `assert_gate0_jev_modules_allowed` message 逐字节相等（`gate0_modules_u1_u2_u3_and_shared_helper_message` 实测） |
| 七字段 buy+sell / 扫描顺序 / null/空串边界 | PASS | `gate0_seven_leg_fields_buy_and_sell_exact_messages`（14 组合 + object String 规则 + buy→sell 顺序） |
| gang 三来源 / 未知平台回落 / U1 U2 U3 | PASS（附注） | 独立探针：config.platform+token meta 输出两条（resolved platforms 去重）；无 gang 的 U3/U1/base 不误拒通过；`eng-gate0-*`/`bt-t1-gate0-*` fixture 未落（见 §4） |
| 默认关服务 / OPB / preBuy / corpusEnrich / externalMarket | **PASS（r4），r5 冲突** | base 根 `preBuyCheck`、base `corpusEnrich.enabled:true`、`externalMarket.enabled:true`、`enabled:"true"` 不触发；E7 两 ws 段、E8 both/单平台/根级路径顺序正确；**`observationSignals.enabled:true` 当前拒启，与 abstract r5 E8 冲突（B2）** |
| **E3/E4 相位顺序** | **FAIL** | 独立反例（§3 B3）：带未知模块 + legacy 腿的包实际返回 Gate0 E3，而 spec 固定序要求先 `resolveModules` 标准错 |
| 模板单一源 | **不违反（见 §4 结论）** | M3 `gate0.rs` 范围=E2 helper；M5 §3.6.1 明确允许 E2b 在引擎侧追加并复用同常量/聚合头格式；E2 与 M3 helper 逐字节一致；仅头部字面量重复，建议 M3 导出/共享收口 |

### 1.3 配置 / preBuy / Coverage

| 检查 | 结果 | 证据 |
|---|---|---|
| 配置缺省/合并/互斥/错误文案 | PASS | `config_defaults_base_merge_and_live_keys`、`config_channels_truthy_boundaries_and_fail_fast`、`config_block_clock_validation_messages`；base 非破坏、ws 浅合并、case/source 互斥、窗口 start>=end、tokenAddresses 空、frozen 双互斥、退役键仅实验 ws 段、`initialBalance`/`tradeAmount`/`stopLoss`/`perCard`/`maxTrackedTokens` 等 |
| blockClock / blockIntervalMs 原值串 | PASS | `'250'` 通过；`"0"`/`"x"`/`null`/`1000`/`false` 错误文案逐字保留 JS String 原值；`blockClock:false` 不校验 |
| 未覆盖边界 | 附注 | no-base 的 1500/5000 引擎兜底仅代码审查；`maxTickRows` 非数值字符串在 JS 比较为 NaN（不拦）而 Rust `resolve_max_tick_rows` 回落 1,000,000（会拦）；`factorSellFilter` 非法校验尚未接线（M3 `engine_contract` 已有实现，待 T6） |
| `preBuyCheckResult.reason` / projection | **PASS** | `prebuy_reason_s4_and_projection`：skip→`'跳过购买前检查'`、缺失/空→`'passed'`、失败原样；独立脚本对比 JS `FactorBuilder.buildPreBuyCheckFactorValues`：**活跃键实际 91 个**（任务描述 88 疑为旧数），Rust `PROJECTION_TABLE` 91 键**顺序 + `\|\|`/`??` 类型逐键 0 diff** |
| Coverage universe 计数 | PASS | 独立 Python 计数：pointTypes 29 / sellPointTypes 7 / gateArms 119（policyMissing 8）/ factorKeys 490；`cross_check_builtin` 与内嵌 PT333/SPT8/FP183 一致 |
| 差集门/schema/最小腿 | PASS（附注） | mini universe 正反例、未知引用、invalid/not passed、M5 `expect.coverage` 数组解析、29 腿最小包通过 Gate0+resolver；validator 两处宽松（见 §4） |

### 1.4 Runner / CLI / 锁 / 日志 / 退出码

| 检查 | 结果 | 证据 |
|---|---|---|
| 二进制/参数/保留子命令 | PASS | `cargo build -p richer-cli` 产出 `richer-cli` 与 `richer` 两个 bin；`--help`/`status`/`parity`/`condition`/`condition-bench`/`backtest --help`/`start-experiment --help` 正常；`backtest` 缺 id exit1；`--experiment` 明确拒绝；`-e/--experiment-id/--force` 及 `=` 形式支持 |
| 锁（wx/cmdline/pid 复用/未知 fail-closed/3 轮/文案） | PASS（附注） | `instance_lock.rs` 与 JS `experiment-instance-lock.js` 对照：payload 键序、wx、stale、3 轮、UnknownAlive holderPid=-1、held/unknown 文案逐字一致；Rust argv 含 `-e <id>` 满足跨引擎互操作；测试覆盖 deny/stale/pid reuse/3 轮 |
| Logger 格式/路径/echo inode | PASS（附注） | 行格式 `[ISO-Z-ms] [LEVEL][module][expId] msg[ \| json]`、UTC 日期路径、append、ERROR/WARN→stderr、minLevel、same-inode 跳过 echo、路径缓存；测试通过；空 experimentId 不回落 JS `'main'`、`ensure_dir` 错误被吞（非 CLI 路径） |
| 退出码三态 | PASS | 锁拒 exit1 且不改状态；实验不存在/模式错/状态错/initialize 错/start 错 exit1 + release lock + failed；ReplayFailed exit0 + ERROR + failed 无 stopped_at + 无 stats；Completed exit0；生产 CLI 无 DB adapter 时 fail-loud exit1（实测 `richer-cli backtest -e qa-probe-none` rc=1 并清理锁） |
| 状态写回序列/payload | **FAIL** | `running` 序列位置与 JS 实际序等价（见 §4 对研发自述的裁定），但 **payload 丢 `stopped_at:null`**、`--force` initializing 多 `updated_at`、启动失败 payload 与 JS/spec 冲突（B4） |
| 并行 warm→frozen / 超时 / 信号 / MAX_CONCURRENT / EXPECT_FP / FROZEN_MODE / ENGINE_FALLBACK | **部分 FAIL** | warm→frozen auto/off/all、SIGTERM→10s SIGKILL、信号停派发二次忽略、spawn 级 fallback、`ENGINE` 透传、EXPECT_FP 默认 FP75、MAX_CONCURRENT 解析测试通过；**`FROZEN_MODE=""` 报错而非 auto（B6）**；serial 无 ENGINE_FALLBACK、spawn 失败无「开始」行（§4） |
| 闸门 R3 | PASS（附注） | clean（忽略 untracked）/ancestor/版本子进程/parallel running 查询 fail-loud/serial 查询失败静默放行（shell parity）/目标实验存在+backtest/重复 ID 拒绝/argv 文案均通过；git status 命令自身失败文案与 JS main.catch 略异（§4） |
| done / summary / log 协议 R2 | **FAIL** | parallel 协议逐字（done 字段序/失败 note 序/缺失日志短形状/相对 out 路径/UTF-16 截断）通过；**serial 失败时 FAIL note 输出早于 done 块，与 shell/spec 相反（B5）**；serial 信号退出 RC 写 `signal:?` 而非 shell 数值（附注） |
| 未实现主循环 fail-loud | PASS | `SkeletonEngine` 有效 U3 包走到 `BACKTEST_UNIMPLEMENTED`，消息含 `exit=1`，`EngineError::exit_code()==1`；`start()` 同码；CLI 初始化失败 exit1 |
| trait 注入 / 假进程 / 零真实 DB 网络 | PASS | 全部 runner 逻辑经 `Fs/Clock/Spawner/Git/VersionProbe/ExperimentQuery` 注入；生产 adapter 缺 DB 显式 `BACKTEST_DB_UNAVAILABLE`；无隐藏网络 |

### 1.5 测试改动审查

| 检查 | 结果 | 说明 |
|---|---|---|
| `m2_fixtures_parity.rs` dataless 守卫 | PASS | 仅 `#[cfg(target_os="macos")]` 读 `st_flags & SF_DATALESS`；Linux/182 恒 false，无影响；macOS 占位时与既有「文件缺失 skip」同路径，不改变断言本身；本地无法核验真实大样本，需 182/CI 保证文件实体存在 |
| `m2_tick_cache.rs` dataless 守卫 | PASS | 同上，仅跳过 `real_sample_cache_decode_if_present`；不削弱 182 验收 |
| 断言充分性 | **有缺口** | 存在无意义断言 `assert!(!c.cache_enabled \|\| c.cache_enabled)`；未覆盖 B1（head block_time）/B3（混合乱序）/B4（running stopped_at null/initializing payload）/B5（serial 输出顺序）/B6（空 FROZEN_MODE）；无 M2-T1 静态扫描自动化测试（手工扫描通过） |
| ignored perf | PASS | `m2_perf` 2 项 `#[ignore]` 为手动 benchmark（27k load / 16MB gzip），合理 |

---

## 2. Blocking（须修复/裁定后复审）

### B1. `memPullTicksFromIndex` 截帽 head 行缺 `block_time` 且未按 JS 就地补写（M2-T1 纯函数）

- **位置**：`rust/crates/richer-backtest/src/pure.rs:296-330`（`mem_pull_ticks_from_index` / `apply_block_time_patch`）
- **最小反例（独立实测）**：5000 行 tick（`timestamp=1700000000000+i`，缺 `block_time`），`anchorMs` 指向末行 → `asOf=5000 > PULL_LIMIT 3000` 触发截帽。JS 在 `asOf` 上**对同一对象引用**补写 `block_time`，`headOnly = rows.slice(0,300)` 的行已被补写；Rust 先 `rows[..cut].to_vec()` 深拷贝 `as_of` 再补，`head` 仍取原始未补写 `rows[..300]`。同时 Rust 不修改原 index 行，而 JS 通过 `asOf` 引用**就地**修改原行（spec §3.7 明确「对 asOf 逐行就地补 block_time」）。
- **实测**：
  - JS（按源码函数原样重放）：`capped=true rows=3300 head0 block_time="2023-11-14T22:13:20.000Z"`，且 `rows[0].block_time` 已被回写。
  - Rust 探针：`PROBE head0 block_time=None tail300=Some("2023-11-14T22:13:22.000Z")`。
- **期望**：截帽输出 head 行（与 tail 一样）带补写 `block_time`；需要时保持对输入行就地补写的语义（或至少输出与 JS 完全一致，并明确原行回写契约）。
- **影响**：T148d/T266 事故防线——门层 `memPullTicksFromIndex` 返回的 head 段（开盘 launch 窗 300 行）缺 `block_time`，Cheat/BP 快照时间分析会静默丢/误判前部行；仅在 `>3000` 行截帽时暴露，普通小样本测试测不到。
- **spec 依据**：M2 §3.7 `memPullTicksFromIndex`（「asOf 逐行就地补 block_time」「headOnly = rows.slice(0,300)」）；§4.6 #2（门层内部补 block_time）；JS `BacktestEngine.js:171-210`。

### B2. `observationSignals.enabled:true` 仍按 E8 拒启，与 abstract r5 E8 例外冲突

- **位置**：`rust/crates/richer-backtest/src/gate0.rs:64-70`（`DEFAULT_OFF_SERVICES` 仍含 `observationSignals`）；测试 `m2_t1_config_gate0.rs:766-786` 将其作为 E8 反例锁定
- **最小反例（独立实测）**：experiment config `{"fourmemeWs":{"observationSignals":{"enabled":true}}}`、无 pack：
  - 实际：`Err(BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY, "... 实验配置 config.fourmemeWs.observationSignals.enabled=true（observationSignals 默认关服务不迁移...）")`。
  - 期望（abstract r5 §3.6.3 E8 / §3.6.1 / §6.9）：E8 服务集 `S={gmgnPreBuy,gmgnWalletStats,accountHealthCheck,gmgnEntryCheck}`（**剔除 observationSignals**）；`observationSignals.enabled:true` **不拒启**（默认关、在范围内迁移、仅实验显式启用时构造/init，失败 catch→null + error 日志、交易继续；**Backtest 零接线**）。Backtest 侧至少不应在 Gate0 因该键 fail-fast；若 M2 决定不实现 observation 行为，应作为显式 div/Lead 裁定，而不是继续沿用旧 E8 条目。
- **备注**：快照 `37efcf4f` 内 abstract 仍为 r4，r5 于 `c8a89964` 落地晚于本提交；因此这是**规格演进后的跨档同步缺口**，不是研发当时漏做，但当前 HEAD 下必须同步 M2 spec §2.7 A#5/§7.3 + 实现 + 测试（含 fixture 正例会误期望拒启）。
- **spec 依据**：abstract r5 §0.1/§3.6.3 E8/§3.6.1/§6.9/OQ-M5-1；`traders-live.md` §4.10.6.1。

### B3. Gate0 E3/E4 扫描早于 `resolveModules`/标准校验（固定顺序违背）

- **位置**：`rust/crates/richer-cli/src/backtest.rs:237-267`（`SkeletonEngine::initialize` 在加载策略包后直接 `check_gate0(&gate_input)`，该函数同时扫 config→modules→E3/E4，见 `gate0.rs:608-631`）；`rust/crates/richer-backtest/src/engine.rs:110-136`（`validate_startup` 同样全量 Gate0 早于 resolver）
- **最小反例（独立探针实测）**：pack `{"modules":{"bogus":"v1"},"buyLegs":[{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5","preBuyCheckCondition":"x > 1"}],"sellLegs":[{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true}]}`，config `{"strategyId":"p","backtest":{"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-06T00:00:00Z"}}`：
  - 实际：`BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`，条目 `策略腿字段 preBuyCheckCondition（buy[0] id=b1）="x > 1" —— ...`。
  - 期望（M2 §2.7 B 固定序 / M5 §3.6.2）：config(E1/E5/E6/E7/E8) → 读包 → E2(M3 helper) → E2b(U1/U2/U3) → **resolveModules/assertModuleKey 标准解析（未知模块 `bogus` → 标准错 `策略包 modules 携带未知模块名 bogus（可用：...）`）** → pointType/sellDebounce/sellKind 等标准校验 → **最后 E3/E4**。即本反例应先返回标准 resolver 错（`BACKTEST_STRATEGY_PACK_INVALID` 路径），不是 Gate0。
- **影响**：同一非法包有多类问题时返回错误类型/文案/测试期望都不同；E3/E4 被错误提升到标准校验之前，违反 r4/M5 多处重复的「r4 唯一固定顺序」。
- **修复方向**：Gate0 扫描器拆相位（config → modules(E2/E2b) → legs(E3/E4)），`SkeletonEngine` 在严格 resolver（≥标准校验）之后再调 legs 扫描；`validate_startup` 同步明确相位或 delegating。

### B4. 状态写回 payload 与 spec/JS 不一致（`running` 丢 `stopped_at:null`、`initializing` 多 `updated_at`、启动失败字段冲突）

- **位置**：`rust/crates/richer-cli/src/backtest.rs:100-130`（`StatusUpdate::to_json` 只在 `Some` 时插入 `started_at/stopped_at`）、`:375-386`（`update_failed`）、`:422-439`（`--force` initializing）、`:468-487`（running）
- **独立实测/对照**：
  1. **`running`**：探针 `StatusUpdate{status:"running", updated_at:"U", started_at:Some("S"), stopped_at:None}.to_json()` → `{"status":"running","updated_at":"U","started_at":"S"}`（**缺 `stopped_at`**）。JS `AbstractTradingEngine._updateExperimentStatus('running')`（L1648-1675）与 spec §5.2.5/§7.2 明确写 `stopped_at: null` 以清掉上次停机残留；当前模型 `Option<String>` 无法区分「省略」与「显式 null」，若后续 DB adapter 直接按 `to_json` 序列化，重启不会清旧 `stopped_at`（统计窗口 end<start/duration 负的旧事故）。
  2. **`--force` 置 initializing**：Rust 写 `{"status":"initializing","updated_at":"U"}`；JS main.js L134 调 `ExperimentFactory.updateStatus(expId,'initializing')`（L125-174），payload 仅 `{"status":"initializing"}`（无 `updated_at`，也不发 Date 调用）；且 JS 内部 catch 返回 false、main.js 不检查返回，Rust 在 `update_status` Err 时直接 `startup_fail` 中止（另见 §4）。
  3. **启动失败置 failed**：Rust 写 `{"status":"failed","updated_at":"U"}`；JS main.js catch L219 调 `ExperimentFactory.updateStatus(expId,'failed')` → payload `{"status":"failed","stopped_at":"<ISO>"}`（无 `updated_at`；实际两处 `new Date()` 后覆盖为后者）。M2 §2.7 L367/abstract r5 又写「启动失败 failed 不写 stopped_at」——**spec 文本与 JS 实际冲突**，需 Lead 裁定并同步 spec/fixture；实现目前按 spec 写 `updated_at` 且不写 stopped_at，但与 JS 逐位对拍（§7.2 #24 `experimentsWrites` exact）必然不一致。
- **对任务中「BacktestApp 在 engine.start 前写 running 与 spec §5.4.1 冲突」的裁定**：**不是正常路径的可观察时序偏差**——JS `AbstractTradingEngine.start()`（L304-319）同样是先 `_updateExperimentStatus('running')` 再 `_runMainLoop()`，BacktestApp 在 `initialize` 成功后、`engine.start()` 前写 running 得到相同 DB 序列与两次 Clock 调用；但**接口所有权与 spec §5.4.1「回测内部管理 running→completed/failed；main.js 不预置 running」不一致**：未来若真实 `BacktestEngineRun::start` 按 spec 自己写 running 会双写，需二选一（将 running 写回移到 engine.start 并让 BacktestApp 只负责 completed/failed/ReplayFailed，或修订 spec/冻结 trait 注释）。此外 `initialize` 失败时 Rust 先锁→失败→写 failed（无 running）符合 JS。
- **spec 依据**：M2 §5.2.5、§7.2 #24/Clock 表（`_updateExperimentStatus`）、§2.7 L367；配套 §5.4.1/§5.4.3 #3；JS `AbstractTradingEngine.js:1648-1675`、`ExperimentFactory.js:125-174`、`main.js:134,219`。

### B5. Serial 驱动失败时输出顺序与 shell/规格相反（FAIL note 早于 done 块）

- **位置**：`rust/crates/richer-cli/src/runner/serial.rs:238-312`（`finish_current` 先 `for line in res.note_lines { self.note(line) }`，后写/打印 done 块）
- **最小反例（独立探针实测）**：serial 1 任务 e1，日志含 1 条 `[ERROR]`，退出码 1：
  - 实际 stdout 顺序：`━━ e1 开始` → `FAIL e1 引擎退出码 1...` / `FAIL e1 完整性三条不为 0` / ... → `EXP=e1\nHEAD=...` done 块 → `串行回测结束 rc=1`；探针位置 `pos_note=153 < pos_done=296`。
  - JS `tmp-run-backtests-serial.sh`（L55-78）/ spec §5.3：`{ echo ... } | tee done | tee -a summary` 先把 done 块写 stdout+summary，再逐项检查 `note "FAIL ..."`；同 summary 文件行序应为 done 原始块在前、FAIL note 在后、最后 `SERIAL_DONE`。
- **影响**：R2/R4 协议顺序（summary/stdout 记录）与 shell 不一致；任何按顺序解析 summary/out 或做字节对拍会失败。parallel 驱动同场景顺序正确（collect 内 note 再 done），serial 是独有偏差。
- **修复**：`finish_current` 先写文件并 `print_stdout(done_text)` + append summary，再发 `res.note_lines`，再发成功 summary_line；`collect_serial_task_result` 可保持解析纯函数返回 note_lines。

### B6. `FROZEN_MODE=""` 未按 JS `|| 'auto'` 回落

- **位置**：`rust/crates/richer-cli/src/runner/gate.rs:179-182`
- **最小反例（独立探针）**：`parse_frozen_mode(Some(""))` → `Err("FROZEN_MODE 仅支持 auto|all|off（当前 ）")`。
- **期望**：spec §5.2.1 + JS `run-backtests-parallel.cjs:55` `const FROZEN_MODE = process.env.FROZEN_MODE || 'auto'`；空串/未设均为 `auto`。空环境变量在脚本/CI 中很常见，会让整批在参数校验阶段拒绝启动。
- **修复**：`None | Some("") => auto`，其它未知仍报错。

---

## 3. 非阻塞遗留、边界判定与勘误

### 3.1 「单一模板源」问题结论（明确）

- M3 `rust/crates/richer-strategy/src/strategy/gate0.rs` 只实现 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`/`JEV_V1_MODULE_EXCLUDED_BY_GATE0`/`GATE0_JEV_MODULES`/`collect_gate0_jev_module_violations`/`has_*`/`gate0_jev_module_error_message`/`assert_*`，其范围是 **E2（三模块非 v2）+ 聚合头**。
- M5 r4 §3.6.1 明确「M5 新增的 unified-v2 完整性检查不是第二套 gate0 helper：它在 M3 helper 之后由 M5 启动校验执行（落 `richer-engine::abstract::gate_orchestrator::assert_unified_gate_modules` 或 `strategy_pack` 内联），复用同一 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY` 常量与同一聚合头格式，仅追加『缺席/不完整』条目」；E3–E8 从未在 M3 范围内。M2 r4 §2.7 B 的「唯一模板源 = M3 实文件 + M5 §3.6.x」是**文案模板来源/逐字对齐要求**，并非要求所有条目函数都在 M3。
- **结论：不违反 r4/M5「唯一模板源」条款，不 blocking。** 实现已复用 M3 E2 helper 且 E2-only 输出与 `assert_gate0_jev_modules_allowed` 逐字节一致（测试+独立代码核对）；E2b/E3–E8 模板与 M5/M2 spec 逐字一致。
- **收口建议（非阻塞）**：M2 将聚合头字面量复制为 `GATE0_AGGREGATE_HEADER`（M3 未导出头常量/函数片段）；M5 落地 `abstract::gate_orchestrator` 时若再写一套 E1–E8 扫描会成为第二份实现。建议 M3 导出聚合头片段/常量，或把 M2 的 E1–E8 扫描/模板上移到共享 `richer-engine::abstract::strategy_pack/gate_orchestrator`（S8 归属），M2 改为薄消费。

### 3.2 交付边界判定（fixtures / recorder / adapter / runner 接线）

| 项 | 边界判定 |
|---|---|
| `bt-t1-*` / `bt-t1-gate0-*`（含 `-failfast-*`/`-notrigger-*`）fixture | M2 §10 M2-T1「交付/验收」明确列出；目前只有 `m2_t1_config_gate0.rs` 单测，**无任何 fixture JSON**。按 spec 文本属 **T1 交付物缺口**：若本批宣称 T1 完成，应在 T1 签收前补齐（或由 Lead 书面豁免并改任务边界）；单测覆盖逻辑但未锁定 fixture/coverage 契约。 |
| `eng-gate0-*` 共享 fixture | M2 §2.7 D/§10 归 **M2-T3** 交付（M5-T1/T2 共用）；本批未做 T3，属**边界外**（后续必须交付）。 |
| M2-T9 录制器 `record-backtest.cjs` | M2 §7.3/M2-T9 明确「待落地交付物，当前尚未落盘」；**边界外**。 |
| DB / `TickQueryClient` 生产 adapter（`UnavailableRepository` / `UnavailableExperimentQuery`） | 本批按 trait 注入+假对象验收；生产路径显式 fail-loud `BACKTEST_DB_UNAVAILABLE`（好于假成功）；属**集成边界外**，但在任何 182 实跑/`ENGINE=rust` 切换/M2-T9 前必须接入（当前 `richer-cli backtest` 无法实际加载实验）。 |
| runner 生产入口 / `ENGINE` 分发接线到 CLI 或 JS 脚本 | 目前只有库+trait/驱动测试，无 runner 子命令；JS `run-backtests-parallel.cjs`/serial 未改。若本批仅交付 R1–R4 库核心则可接受；但 R5 端到端切换与 182 smoke 未验证（边界外/待 integration）。 |
| 序列化/动态：`Gate0Error::to_json` 的 `value` 字段 | 当前 `value` 存 `js_json_stringify` 字符串（如 `"\"v1\""`），`to_json` 输出 JSON 字符串而非原始 JSON 值；spec violation schema 只写 `value`，M3 helper 是 `JsVal`。建议统一为原始 JSON 值或明确文档，避免下游消费歧义（非阻塞）。 |
| `Gate0` E1 resolved platforms 去重 | 当 config.platform=gang 且 caller 也传 `platforms=["gang"]` 时只报 config.platform（探针）；spec 未明确是否要求双条，当前单条语义可接受。 |
| `SkeletonEngine` 未传 case 平台并集 / `has_gang_token_meta` | `initialize` 阶段没有加载 case members/token meta，`has_gang_token_meta=false`、`platforms=None`；E1 的 resolved/token meta 两来源在当前 CLI 路径不可达。属 T2/T3 装载管线边界（非阻塞，但 T3 接线时必须补齐，否则 case 含 gang 成员会漏拒）。 |
| 配置 `factorSellFilter` 非法校验 | `BacktestConfig` 仅存原始 JSON，未调用 M3 `normalize_factor_sell_filter_config`；`SkeletonEngine` 也不会抛 `factorSellFilter 配置非法：…，拒绝启动`（M3 `engine_contract` 已有实现）。待 T6 初始化接线；若 T1 把 §2.5 视为纯校验范围则应提前接入（边界待裁）。 |
| 依赖 `rust_decimal` | 非新包（workspace 既有），O-15 允许既有兼容路径；但 `richer-backtest` 直接依赖并使用 `rust_decimal` 做 `_calculateBuyAmount` 乘法，`richer-core::decimal` 目前仍是 rust_decimal 薄封装而非关切的 `DecimalSpec{20}`；23+ 位有效数字乘积与 JS `decimal.js` 默认 20 位有效数字可能在最末位/`toNumber` 边界翻转，后续 T7 账本/统计禁止直接沿用该路径（非阻塞，需在 T7 前统一 Decimal 精度实现）。 |
| `SystemIdGenerator` | 用 sha1(clock/pid/counter) 生成近似 uuid-v4，非真随机（无新 RNG 依赖）；不落 DB 决策字段，生产唯一性可接受；但 spec §7.2 写 `uuid::Uuid::new_v4()`，需在依赖审批/文档中明确。 |
| `BacktestEngine::new` 时钟耗尽回落 `backtest_0` | 与「ScriptedClock 耗尽=显式失败」略有出入；测试显式断言该回落标签（`engine.id=="backtest_0"`），属内部标签不影响 DB，建议后续改为可失败构造或文档化。 |

### 3.3 Runner / CLI 其他边界与细节

- **parallel spawn 级失败输出**：JS spawn 异步 error 在同步 `note("━━ id 开始")` 之后触发；Rust `StdProcessSpawner` 同步失败直接 `FAIL ... spawn 失败`，缺「开始」行（并行成功/回退路径有开始行）。非阻塞，若做 out 文本对拍需对齐。
- **serial 无 `ENGINE_FALLBACK`**：parallel 实现了 spawn 级 `ENGINE_FALLBACK=js`，serial `launch_next` 未实现；spec §5.4.2 未限定仅 parallel，建议补齐或明确 serial 可废弃（RN-OQ-2）。
- **serial 信号退出 RC**：shell `wait` 得数值（如 143），Rust `ChildExit.code=None` → done `RC=signal:?`；parallel JS 是 `signal:SIGTERM` 形态。需按 serial 口径区分（非阻塞）。
- **serial 超时参数校验**：shell 只查必填非空，不校验 timeout 数值；Rust 对 serial 也强制 finite>0（非法输入行为更严，非阻塞）。`parse_serial_argv` 空 timeout 默认 3600 正确。
- **parallel `git status` 命令自身失败**：JS 走 `main().catch` 输出 `FAIL 跑批器异常`；Rust `工作树状态读取失败: …`。行为均 fail-loud exit1，文案/路径略异（非阻塞）。
- **`trading_mode` null 显示**：JS 模板 `${row.trading_mode}` 对 null 显示 `null`，Rust `Option<String>` 只区分 None → `undefined`；真实表非 null（非阻塞）。
- **parallel 失败 note 时间戳**：`collect_task_result` 所有 note 行共用同一个 `now_ms` 时间戳；JS 每调用 `note()` 各自 `new Date()`。固定时钟 fixture 无差异，真实运行可能跨秒（非阻塞，属观测）。
- **Logger**：`FileLogger::new` 忽略 `ensure_dir` 失败（JS 构造期 `mkdirSync` 抛错）；空 experimentId 不回落 `'main'`（CLI 参数保证非空）。均为边缘路径（非阻塞）。
- **纯函数 `compare_by_chain_order`**：三字段全缺失/全 NaN 时 JS `NaN||NaN||NaN` 返回 `NaN`，Rust 返回 `0.0`；`Array.sort` 比较器两者等效为 +0，但直接 API 返回值有差（非阻塞，建议对齐）。
- **Coverage validator 宽松点**：`eng-gate0-*` 的 `schema=m5-engine-case/v1` 只在 `exit=startup_fail_fast` 分支校验（正例漏检）；`settleScript:[]` 仅存在时校验（缺失不报）；`universe_counts` 需外部另调 `matches_baseline_counts()`，`check_coverage` 本身不拒绝错误矩阵规模（非阻塞，建议收紧）。
- **配置边缘**：`backtest.maxTickRows` 非数值字符串 JS 真值保留字符串做 `>`（NaN 不拦），Rust `js_to_number` 非有限回落 1,000,000 会拦；`tradeAmount` 非数值/非字符串强转 JS 保持原值 vs Rust `js_to_number`；`backtest.initialBalance` 原始类型保留正确；建议后续用共享 JS coercion 组合测试覆盖。
- **M2-T1 静态扫描自动化**：§7.2 A 要求 CI 静态扫描，当前无自动化测试；手工扫描为 0 命中（非阻塞遗留）。

### 3.4 工作区 warning

`cargo test --workspace --offline` 出现 4 条 `unused dependency richer-core` manifest warning（`richer-collector`/`richer-config`/`richer-engine`/`richer-web`），不在本提交改动文件内，非本批引入；如需严格“workspace 0 warning”可另行清理 manifest 或调整 Cargo 配置（非阻塞）。

---

## 4. 独立探针与方法补充

- 隔离快照：`/tmp/qa-m2b`（`git archive 37efcf4f`）。
- 临时探针 `rust/crates/richer-cli/tests/qa_probe.rs`（仅快照内，未入库）实测：
  1. `mem_pull` 5000 行截帽 head `block_time=None`（JS 同步同输入=`2023-11-14T22:13:20.000Z` 且原行已 patched）。
  2. `FROZEN_MODE=""` → `Err("FROZEN_MODE 仅支持 auto|all|off（当前 ）")`。
  3. `StatusUpdate::to_json`：running=`{"status":"running","updated_at":"U","started_at":"S"}`（缺 `stopped_at`）；initializing=`{"status":"initializing","updated_at":"U"}`；failed=`{"status":"failed","updated_at":"U"}`。
  4. `SkeletonEngine::initialize` 混合非法包实际返回 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`（E3）而非 resolver 标准错。
  5. `observationSignals.enabled:true` 实际返回 Gate0 拒绝。
  6. serial 失败 stdout：FAIL notes 位置 153 早于 done 块位置 296。
- CLI 二进制实测：`richer-cli --help`/`richer --help` 含 backtest；`status` 输出 `migrationStage:"M2-batch2"` 且保留 `condition/condition-bench/parity/backtest/start-experiment`；`richer-cli backtest -e qa-probe-none` rc=1、fail-loud `BACKTEST_DB_UNAVAILABLE`、锁已清理；无参数 exit1；`start-experiment --help` rc0。

---

## 5. 建议修复顺序（复审门槛）

1. 修 B1（`memPull` 截帽 head 补写/就地语义 + 加截帽 head 断言）。
2. 修 B3（Gate0 相位拆分：config→modules(E2/E2b)→resolver/标准校验→E3/E4，并补混合反例单测）。
3. 修 B4（状态 payload 三态：running 显式 `stopped_at:null`、initializing/failed 与 Lead 裁定对齐；同步 spec 冲突与 fixture/Clock 消耗）。
4. 修 B2（抽象 r5 Observation 例外：M2 spec 同步 + E8 剔除 + 测试/fixture 更新）。
5. 修 B5（serial 输出顺序）、B6（`FROZEN_MODE=""`）。
6. 补 T1 fixture（`bt-t1-*`/`bt-t1-gate0-*`）或取得 Lead 边界豁免；加回归测试并重跑目标 crate + workspace + 静态扫描。

（本报告仅创建上述文件；未修改代码/spec/fixtures；未 commit。）

---

## 复验 2（commit `075213c5`，2026-12-25）

- **复验对象**：`075213c5e27dbd504ea9be73e8fd6613b3ec8241`（`fix(rust-backtest,rust-cli): M2 batch2 QA B1-B6 + spec sync (r5/v2.2)`）
- **隔离方式**：`git archive 075213c5 | tar -x -C /tmp/qa-m2b2`；全部编译/测试/独立探针只在 `/tmp/qa-m2b2`（临时探针 `rust/crates/richer-cli/tests/qa_probe.rs` 未入库）；未触碰工作树代码/spec/fixtures；未 commit；仅更新本报告。
- **spec sha256 核对（四份均与任务/提交一致）**：
  - `backtest-engine.md` `c8d318564d3c5d985961c5017e24dfd780f2da96ec9f54584bbcf3bb54196982`
  - `tick-cache-writebuffer-stats.md` `6eac8f47499fef661e6e3f921e0acc6c74c44f403d77f935bf59576746ea6f44`
  - `abstract-engine-mechanisms.md` `fd138dc2d9093c143e0627b852b091903ef925a6d5884c94bec81d5599181dff`
  - `traders-live.md` `c3caf31b46be2fe19f08dd806876c0fc34804f1cbe88850dad8ad4b5928705d1`

### R2.0 复验结论

**复验 2 结论（历史）：FAIL（NEEDS-FIX，剩 1 项新 blocking B7；已由复验 3 闭合）。**

- 初验 **B1–B6 全部闭合**（独立反例复测通过；详见 R2.2）。
- 所列高优先非阻塞项（断言清理/parallel spawn 顺序/serial fallback/信号 RC/chain order NaN/coverage 收紧/maxTickRows/Logger）**已闭合**（详见 R2.3）。
- spec 已同步 abstract r5 / traders 新改 / v2.2；B2/B3/B4 跨档表述一致；但新发现 **B7（B3 修复回归）** 与一处 tick-cache 措辞自相矛盾（R2.4）。

| 复验维度 | 结论 | 证据 |
|---|---|---|
| `cargo test -p richer-backtest -p richer-cli --offline` | **PASS** | **130 passed / 0 failed / 2 ignored（perf）**，0 warning（`/tmp/qa-m2b2/test_bt_cli.log`） |
| `cargo test --workspace --offline` | **PASS（附注）** | **735 passed / 0 failed / 3 ignored**；3 条其它 crate manifest `unused dependency richer-core`（`richer-config`/`richer-engine`/`richer-web`，非 M2 改动文件） |
| 生产源码禁用项静态扫描 | **PASS** | `richer-backtest/src`、`richer-cli/src` 无裸 `.unwrap()/.expect(/panic!/unreachable!/SystemTime/Date.now/.round()/unsafe`；仅既有 `condition.rs` bench `Instant` |
| 依赖 / 零 DB 零网络 | **PASS** | 本提交未改 Cargo 依赖；生产测试仍全 trait/fake；生产 adapter 仍 fail-loud 占位 |
| B1–B6 闭合 | **PASS** | 独立探针 5 组 + Node oracle 复算 + 130 测试复测全通过（R2.2） |
| 高优先非阻断闭合 | **PASS** | R2.3 逐项核对 |
| 新回归 / 新矛盾 | **FAIL** | **B7**：标准校验错误信息用假 pack name/version（`p v1`）与假 experimentId（`validate_startup`）代替真实值；tick-cache §5.4.1 #5 一句措辞与 #7/Q-STATUS 矛盾（R2.4） |

### R2.1 测试 / 静态 / 依赖复验证据

- 目标 crate 逐项：fixtures_parity 14、hourly 4、parallel_plan 4、perf 0(2 ignored)、qa_fixes 11、stats 9、t1_config_gate0 **21**（+2：B1 fixture、B3/observation 等）、tick_cache 13、units 5、write_buffer 11、richer-cli lib 6、m2_t8_cli **15**（+2：混合包、status payload）、m2_t8_runner **17**（+2：serial signal RC、serial fallback）。
- workspace：`EXIT=0`，735 passed / 0 failed / 3 ignored；warning 仅 3 条历史 manifest 警告（见上），无本批代码 warning。
- 独立探针（`/tmp/qa-m2b2/rust/crates/richer-cli/tests/qa_probe.rs`，全部通过）：
  1. `mem_pull` 5000 行 head/输入回写/锚点截窗；
  2. `observationSignals` Gate0 正例 + `SkeletonEngine` 走到 `BACKTEST_UNIMPLEMENTED`；`richer-backtest/src`/`richer-cli/src` 无 `OBSERVE`/observation 写点（grep 仅 gate0 注释两处）；
  3. 混合非法包（unknown module + legacy leg）标准错优先；E2 仍先于标准校验；
  4. 状态 payload 5 形态；`FROZEN_MODE=""`；`maxTickRows:"abc"` → NaN 不拦；
  5. serial 输出顺序/信号 RC=143/fallback 顺序。
- Node oracle 独立复算 `rust/fixtures/backtest/mem-pull/mem_pull_capped_block_time.json`：`capped/rows/anchorTickCount/firstId/tailFirstId/headFirstBlockTime/tailFirstBlockTime/indexRow0BlockTime/indexRow299BlockTime` **9/9 全匹配**。
- 生产 CLI `richer-cli backtest` 仍 fail-loud（无 DB adapter exit1、清锁）；`--help/status/parity/condition*` 保留（本提交未改 CLI 参数面）。

### R2.2 B1–B6 闭合核对

| 项 | 状态 | 独立复验证据 |
|---|---|---|
| **B1** memPull 截帽 head `block_time` + 就地回写 | **闭合** | `pure.rs` 签名改 `&mut`，先 `apply_block_time_patch(&mut rows[..cut])` 再切 `as_of`；探针：5000 行 `head0=2023-11-14T22:13:20.001Z`、`tail300=...22.001Z`、`input0=...20.001Z`、`input299=...20.300Z`；anchor 截窗 1000 行时 index[999] 已补、index[1000] 未补；重复调用幂等；Node oracle 9/9 匹配；新 fixture `bt.mem_pull.capped_block_time` 存在并被单测消费 |
| **B2** observationSignals 移出 E8 | **闭合** | `DEFAULT_OFF_SERVICES` 仅四项；Gate0 三形态（fourmemeWs/flapWs/both+root）返回 Ok；`SkeletonEngine` 在 both+root+ws 全开 observationSignals 下通过 Gate0 走到 `BACKTEST_UNIMPLEMENTED`（非 Gate0）；生产 src 无 OBSERVE 构造/写点（Backtest 零接线）；M2 spec §2.7/§5.2/§6.2/§7.3/§10/§12.1/§7.3 正例、abstract r5、traders 同步一致；测试锁定 3 个正例与 E8 集合不含 observation |
| **B3** Gate0 相序（标准校验先于 E3/E4） | **闭合（但引出 B7）** | `check_gate0_config/modules/legs` 拆相位；`SkeletonEngine` 与 `BacktestEngine::validate_startup` 改为 config→modules→`validate_pack_standard`→legs；独立探针混合包（bogus module + preBuyCheckCondition）返回 `BACKTEST_STRATEGY_PACK_INVALID` / `策略包 modules 携带未知模块名 "bogus"` 且不含 preBuyCheckCondition；E2 混合包仍返回 Gate0 E2；无 clock 消耗（与 JS resolvedAt 在全部校验之后一致）；纯 `check_gate0` 全量聚合顺序未变 |
| **B4** 状态 payload / Clock 序列 | **闭合** | 独立探针逐字：running=`{"status":"running","updated_at":"U","started_at":"S","stopped_at":null}`；initializing=`{"status":"initializing"}`；startup failed=`{"status":"failed","stopped_at":"STOP"}`；replay failed=`{"status":"failed","updated_at":"U"}`；completed=`{"status":"completed","updated_at":"U","stopped_at":"STOP"}`。Clock 序列（测试+代码核对）：`--force` 成功=ObservationOnly + running UpdatedAt→StartedAt + completed UpdatedAt→StoppedAt（5 次，initializing 零 Clock）；启动失败=ObservationOnly + `ExperimentStatusStoppedAt`×2 取第二（payload 用第二值）；回放失败=ObservationOnly + running 两次 + replay failed UpdatedAt；与 JS `_updateExperimentStatus`/`ExperimentFactory.updateStatus` 逐位一致。M2 spec §2.7/§5.2.5/§7.2/Q-STATUS、tick-cache §5.4.1 #4–#7/#5.4.3、abstract r5、traders 已同步；「BacktestApp 在 engine.start 前写 running」被 Lead 裁定写入 spec（`BacktestEngineRun::start` 不得再写） |
| **B5** serial done→FAIL note 顺序 | **闭合** | 独立探针：found-log 失败路径 stdout `done pos=40 < FAIL note pos=189`；summary 同样 done 原始块在 FAIL note 前、`SERIAL_DONE` 在末尾；成功路径 success note 在检查后；缺失日志路径保持只 note FAIL 不写 done（shell parity） |
| **B6** `FROZEN_MODE=""` | **闭合** | 独立探针：`parse_frozen_mode(Some(""))` = Auto；`None`=Auto；其它非法仍报 `FROZEN_MODE 仅支持 auto|all|off（当前 X）`；tick-cache §5.2.1 已注明明示空串同未设 |

### R2.3 高优先非阻塞闭合核对

- **Logger**：`FileLogger::new` 返回 `Result`（`ensure_dir` Err 上抛；CLI 打印 `创建日志目录失败` exit1）；空 experimentId 回落 `main`；测试已更新（`logs/experiment-main-...`、`[main]`、ensure_dir 失败）。
- **parallel spawn 输出顺序**：`━━ 开始` 在 spawn 前输出；spawn 失败/fallback 输出在开始之后；测试断言 `start < fallback` 与 `start < FAIL spawn`。
- **serial fallback / 信号 RC**：serial `ENGINE_FALLBACK=js` 已实现并测（首 Rust 命令→node main.js，start<fallback，rc0）；`signal_wait_status` 映射 SIGTERM=143/SIGKILL=137/SIGINT=130/`signal:15` 等，serial done `RC=143` 独立探针通过；未知信号仍 fail 为 `signal:?`（边缘遗留）。
- **chain order NaN**：`compare_by_chain_order` 改为保留最后项（全 NaN/NaN||0||NaN 返回 NaN），测试覆盖；与 JS `||` 一致（此前非阻塞项闭合）。
- **coverage 收紧**：`eng-gate0-*` schema 检查移到两条 exit 分支外；`settleScript` 由可选改必填 `[]`；`check_coverage` 默认校验 29/7/119/490 + builtin cross-check（`check_coverage_with_baseline(..., false)` 仅供 mini 单测）；`CoverageReport.universeErrors` 输出；测试覆盖。
- **maxTickRows**：`resolve_max_tick_rows` 真值输入直接 `js_to_number`（NaN 保留），"abc"→NaN 不拦（guard 不触发），"100"→100，`[]`→0 触发；测试覆盖；非数值字符串错误文案边界见 R2.5。
- **断言清理**：删除无意义 `!c.cache_enabled || c.cache_enabled`；新增 B1/B2/B3/B4/B5/B6 回归测试。

### R2.4 新 blocking：B7 `validate_pack_standard` 用假 pack name/version 与假 experimentId 生成标准错误

- **位置**：`rust/crates/richer-backtest/src/engine.rs:211-243`（`validate_pack_standard` 构造 `PackRow { id: strategy_id, name: strategy_id, version: 1.0 }`，并传 `experiment_id = "validate_startup"`）；调用点 `rust/crates/richer-cli/src/backtest.rs:371`（`SkeletonEngine::initialize` 用假行先跑标准校验）、`engine.rs:137`（`validate_startup`）。
- **最小反例（独立探针实测）**：FakeRepo 返回真实 `PackRow{ id:"p", name:"realname", version:7 }`，definition sellLeg 缺去抖配置（模块 U3 合法），config `strategyId:"p"`：
  - 实际错误：`[T263] 策略包 p v1 有 1/1 条卖腿未按新口径配置去抖...`
  - 期望（JS `AbstractTradingEngine._resolveStrategyPack` 用 DB 行 `data.name`/`data.version`；M1 解析器实际行契约）：`[T263] 策略包 realname v7 有 1/1 条卖腿...`。
  - 同类受影响：`[T202] 策略包 <data.name> definition 非法`（L200-205）、`[T233] 策略包 <name> v<version> 携带已退役段 stallClose`（L319-326）、`[T29X] ...`（L388-398）；以及 `[pointType] 实验 <experiment_id> 的点位类型激活覆盖使买腿清空`（L247-255，实测传 `"validate_startup"` 而非 `ctx.record.id` / 真实实验 id）。
- **影响**：B3 修复前 `SkeletonEngine` 在 `check_gate0` 后直接以真实 `row` 调 `resolve_strategy_pack_strict`，标准错误含真实 name/version/expId；现在 `validate_pack_standard` 先行且失败即返回，真实 resolver 永不到达 → 所有标准校验失败路径（T202/T233/T263/T29X/pointType 清空，以及未来依赖 pack 元数据的错误）的错误诊断身份/版本错误。M2 §2.7/§7.3 要求错误文案逐字精确、fixture 可锁定该文案；属新的回归。
- **修复建议**：`validate_pack_standard` 接收真实 `PackRow`（或至少 `name/version/experiment_id`）并透传给 `resolve_strategy_pack_strict`；`SkeletonEngine` 传 `row`/`ctx.record.id`；`BacktestEngine::validate_startup` 若只拿到 definition，应把可选 pack 元数据作为参数或在 Skeleton/T3 调用处统一使用真实行。补单测：非法 sellDebounce + 自定义 name/version 断言真实值出现。
- **spec 依据**：M2 §2.7 B 固定序（E2/E2b → 标准校验 → E3/E4）、§2.5/§7.3 错误文案逐字；M1/JS `AbstractTradingEngine._resolveStrategyPack` 标准错误模板（`策略包 ${data.name} v${data.version}` / `实验 ${experimentId}`）。

### R2.5 spec 同步检查与新矛盾（非阻塞）

- **已一致**：M2 §2.7 B / §5.2.5 / §7.2 / Q-STATUS-FAILED、tick-cache v2.2 §5.2.1/§5.3/§5.4.1/§5.4.3、abstract r5 §3.6/§0.1/§2.3/§3.6.3/§17.1、traders §0/§4.10.6/§5 均同步 B2 的 Observation 例外、B4 的启动失败 `{status,stopped_at}`/initializing 仅 status/running 显式 null、回放内部 failed 仅 `{status,updated_at}`、以及 BacktestApp running 拆分（`BacktestEngineRun::start` 不得再写 running）。未发现 Observation/E8 或 stopped_at 的旧口径残余（仅指向回放内部 failed 的「不写 stopped_at」表述保留，语义正确）。
- **新措辞矛盾（非阻塞，建议改字）**：`tick-cache-writebuffer-stats.md:1348` 新增句「完成/内部失败写 `completed`/`failed`、`stopped` 写均带 `stopped_at`」易读成内部 failed 也带 stopped_at，与同文 §5.4.1 #7（回放内部 failed `{status,updated_at}` 不写 stopped_at）、M2 Q-STATUS-FAILED、abstract r5 不一致；实际代码/测试是正确的「completed/stopped 带 stopped_at，内部 failed 不带」。建议改为「`completed`/`stopped` 写带 `stopped_at`，内部 `failed` 写 `{status,updated_at}` 不带」。
- **其他遗留**：
  - 新 fixture `mem-pull/mem_pull_capped_block_time.json` 内容/期望经 JS oracle 复算全匹配，但**未登记 `rust/fixtures/backtest/index.json`**，且 schema 与 §7.3 通用 M2 fixture 骨架不同（仅本片单测直接读取）；M2-T1 `bt-t1-*`/`bt-t1-gate0-*` 整套 fixture 仍缺（与初验一致的交付边界遗留，T3 的 `eng-gate0-*`、T9 recorder 仍边界外）。
  - `parallel driver` 的 `t0_ms` 改到 `spawn()` 之前（JS 在 `spawn` 返回后取 `Date.now()`）；正常 spawn 差异为毫秒级，但 fallback 首次失败耗时会计入超时；非阻塞边缘。
  - `rich-cli` 生产入口在获取锁/加载实验前构造 `FileLogger`（日志目录不可写时直接 exit1，不写 failed/不建锁；JS 在引擎构造期才创建 Logger，catch 会 release lock + 启动失败 status）。属于仅日志目录不可写时边缘差异（非阻塞）。
  - `Gate0Violation::to_json` 的 `value` 被代码注释声称为「JS violation schema」字符串（实际 JS 无结构化 violations 对象）；spec 仍未显式定义 `value` 序列化类型，建议在 spec 补一句（非阻塞）。
  - `validate_pack_standard` 双重校验（fake 行 + 真实行再次 `resolve_strategy_pack_strict`）本身语义无害但重复；修复 B7 时建议直接用真实行校验并在通过后复用结果/注入时钟后组装，避免维护两份元数据。
  - 既有非阻塞遗留仍在：DB/`TickQueryClient` 生产 adapter、runner 生产入口/`ENGINE` 分发接线、`rust_decimal` 20 位精度、自动化静态扫描测试、workspace 3 条非本批 manifest warning、`factorSellFilter` 校验 T6 接线、E1 token meta/case 平台并集未接 Skeleton（T2/T3）。

### R2.6 复验后建议

1. 修 B7（真实 PackRow name/version/experimentId 透传 + 回归单测）；修复后目标 crate/workspace 重跑即可关闭本报告。
2. 顺手修正 tick-cache §5.4.1 #5 的「内部 failed 带 stopped_at」措辞。
3. 把 `mem_pull` fixture 登记进 `rust/fixtures/backtest/index.json`（或说明其为 M2-T1 独立 oracle fixture）；按原边界继续推进 T1 fixture/T3/M2-T9。

---

## 复验 3（commit `570672b8`，2026-12-25）

- **复验对象**：`570672b88db229895c4322cbdfca50910c0b8fde`（`fix(rust-backtest,rust-cli): M2 B7 real PackRow/experiment_id passthrough + spec/index sync`）
- **隔离方式**：`git archive 570672b8 | tar -x -C /tmp/qa-m2b3`；编译/测试/独立探针仅在 `/tmp/qa-m2b3`（临时探针 `rust/crates/richer-cli/tests/qa_probe.rs` 未入库）；未改代码/spec/fixtures；未 commit；仅更新本报告。
- **spec sha256 核对**：
  - M2 `backtest-engine.md` `65195d61590b41297778569fbf0d8d6cea29fe2d4025593c9d9e142980caa807`（与任务一致）
  - 配套 `tick-cache-writebuffer-stats.md` `c2d59be406d272b8c1d32e9480fb338270d4e6efd9bfbe52460db2aea256dbba`（与任务一致）
  - abstract `fd138dc2…` / traders `c3caf31b…`（本轮未改，仍与上轮一致）
- **变更面**：仅 6 文件（M2/tick-cache spec、`richer-backtest/src/engine.rs`、`richer-cli/src/backtest.rs`、`m2_t8_cli.rs`、`rust/fixtures/backtest/index.json`）；无测试删除/弱化。

### R3.1 复验结论

**最终结论：PASS（复验 3）。** B7 闭合、无新标识伪造；131 targeted tests / 0 failed / 0 warning、workspace 0 failed、静态扫描 0、红线满足。仅余非阻塞 API/措辞建议（见 R3.4）。

| 维度 | 结论 | 证据 |
|---|---|---|
| `cargo test -p richer-backtest -p richer-cli --offline` | **PASS** | **131 passed / 0 failed / 2 ignored（perf manual）/ 0 warning**；`m2_t1_config_gate0` 21、`m2_t8_cli` 16（+1 B7 回归）、`m2_t8_runner` 17、其余不变（`/tmp/qa-m2b3/test_bt_cli.log`） |
| `cargo test --workspace --offline` | **PASS（附注）** | **779 passed / 0 failed / 3 ignored**（快照含并行分支其它提交）；3 条历史 manifest warning（`richer-config`/`richer-engine`/`richer-web` `unused dependency richer-core`），无本批代码 warning |
| 生产源码禁用项扫描 | **PASS** | `richer-backtest/src`、`richer-cli/src` 无裸 `.unwrap()/.expect(/panic!/unreachable!/SystemTime/Date.now/.round()/unsafe`；仅既有 `condition.rs` bench `Instant` |
| 依赖 / 红线 | **PASS** | 无 Cargo 依赖变更；无新 DB/网络测试；fixture index 新条目 bytes=1386 / sha256=`d47a35ac…` 与实际文件一致；零真实 DB/网络红线满足 |
| B7 闭合 | **PASS** | 见 R3.2；真实 PackRow/experiment_id 透传；无 `validate_startup`/`p 1` 伪造；新增回归测试锁定 T263/T233/T29X/pointType/T202 |
| spec / index 同步 | **PASS（附注）** | M2 §2.7 B 补 B7 条款；tick-cache §5.4.1 #5 措辞已修正（内部 failed 不带 stopped_at）；fixture index 登记 `mem-pull/mem_pull_capped_block_time.json`；仅一处旧句「validate_startup 一律按标准校验」与 B7 例外需措辞收口（R3.4） |

### R3.2 B7 闭合核对（独立探针 + 新测试）

- **实现核对**：
  - `engine.rs:127-197` `validate_startup` 保留旧签名（无 PackRow/expId），`validate_startup_with_pack` 新增真实 `experiment_id: &str` + `Option<&PackRow>`；`effective_def = pack_row.definition || pack_definition`。
  - `validate_pack_standard(cfg_js, experiment_id, pack_row, definition)`：`resolve_modules` + pointType baseline；**有 row 时必须同时有真实 experiment_id**（缺则返回显式 Err「禁止伪造标识」），用真实 row 的 `id/name/version/definition` + 真实 `experiment_id` 调 `resolve_strategy_pack_strict`；**无 row 时不再伪造任何值**，仅做无标识 baseline 后返回 Ok。
  - `SkeletonEngine.initialize`（`backtest.rs:373`）传入 `Some(&ctx.record.id)` 与 `Some(&row)` + `row.definition`；后续真实 resolver 仍用 `experiment_id_js = ctx.record.id` 与真实 row；无 `"validate_startup"`/`p v1` 字面残余（grep 0）。
- **独立探针实测（全部通过）**：真实 `PackRow{name:"realname", version:7}` + `exp-real-42`：
  - `[T263] 策略包 realname v7 有 1/1 条卖腿未按新口径配置去抖…`（非 `p v1`）
  - `[T233] 策略包 realname v7 携带已退役段 stallClose…`
  - `[T29X] 策略包 realname v7 有 1 条卖腿卖出信号二分类配置非法…`
  - T202 definition 非法：`[T202] 策略包 realname definition 非法…`（非 `p`）
  - pointType 全停用：`[pointType] 实验 exp-pt-99 的点位类型激活覆盖使买腿清空…`（非 `validate_startup`）
  - `validate_startup_with_pack`（`realname v7` + `exp-with-pack`）：非法卖腿返回 `EngineError::StrategyPack` 且消息含 `realname v7`；合法包返回 Ok。
  - 无 PackRow 的旧 `validate_startup`：未知模块仍被 `resolveModules` 拒绝；E2/Gate0/E3/E4 仍拒；**T263 非法包在无 row 时返回 Ok**（R3.4 非阻塞说明）。
- **新测试审查（无弱化）**：`skeleton_engine_standard_errors_use_real_pack_identity_and_experiment_id` 覆盖 T263/T233/T29X 真实 name/version + pointType 真实实验 id；既有 T202 嵌入式腿断言新增 `实验 exp1 携带旧内嵌策略腿` 强化；`with_pack` 重构默认元数据与原值一致（`pack-<id>`/v3），未删改既有断言；m2_t1 测试未变。`validate_startup_with_pack` 仓库内尚无直测（独立探针验证通过，建议后续补单测）。
- **spec/index 核对**：M2 §2.7 B 新增「标准校验标识透传（B7）」段，明确真实 name/version/id/experiment_id 与旧 `validate_startup` 无标识边界；tick-cache §5.4.1 #5 已改为「完成/停止写 completed/stopped 且带 stopped_at，回放内部失败写 failed 不带 stopped_at（同 #7）」，与 Q-STATUS/M2/abstract/traders 一致；`rust/fixtures/backtest/index.json` 新增 pure 域条目（bytes 1386 / sha256 与实际一致）。

### R3.3 与前轮闭合项回归检查

- B1–B6 依赖的代码路径本提交未改动（除 `backtest.rs` 传参一行），上轮 130 测试全保留且全绿（现 131）；`mem_pull` fixture、Observation 正例、状态 payload/Clock 序列、serial 顺序、`FROZEN_MODE=""` 均由既有测试继续锁定。
- 静态扫描 0 命中；无新增依赖、无真实 DB/网络调用；目标 crate 0 warning。

### R3.4 非阻塞遗留 / 建议

1. **旧 `validate_startup` 无 row 时跳过完整标准校验（已写入 spec 的降级，建议加固）**：独立探针确认 `BacktestEngine::validate_startup(cfg, Some(T263 非法 pack), None, false)` 返回 **Ok**（仅做 `resolveModules` + pointType baseline，不查卖腿去抖/stallClose/sellKind/pointType 激活/腿绑定）；相对 `075213c5` 是行为降级（当时会拒绝但带假标识）。spec B7 句末已明示此例外，但同段开头仍写「`initialize` 与 `validate_startup` 一律按…标准校验」，存在措辞张力。真实 CLI/`SkeletonEngine` 路径已改用真实 row，不受影响；建议后续将无 row + 有 definition 的情形改为 fail-closed（要求 `validate_startup_with_pack`）或收口该句措辞，并补 `validate_startup_with_pack` 单测。
2. 既有非阻塞遗留不变：T1 整套 `bt-t1-*`/`bt-t1-gate0-*` fixture（当前仅新增 `mem_pull` 1 项）、T3 `eng-gate0-*`、T9 recorder、DB/`TickQueryClient` 生产 adapter、runner 生产入口/`ENGINE` 分发接线、`rust_decimal` 20 位精度、自动化静态扫描、workspace 3 条历史 manifest warning、`factorSellFilter` T6 接线、E1 token meta/case 平台并集（T2/T3）、parallel `t0_ms` 在 spawn 前取值、CLI Logger 在任何锁/状态写之前构造等边缘项。

### R3.5 总评

- **最终判定：PASS（复验 3）**。B7 修复到位：有真实行路径全部使用真实 `id/name/version/definition` 与真实 `experiment_id`，无标识伪造残留；新增回归测试针对 T263/T233/T29X/pointType/T202 锁定；131 目标测试全绿、0 warning、红线通过；spec 与 fixture index 已同步。剩余仅为非阻塞的旧 `validate_startup` API 降级加固与已知边界遗留。
