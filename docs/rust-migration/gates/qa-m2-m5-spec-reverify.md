# QA 复验报告：M2 `backtest-engine.md` × M5 `abstract-engine-mechanisms.md` S1–S12 同步闭合

- **审阅人**：rm-qa（独立复验）
- **日期**：2026-12-24
- **审阅快照**：commit **`0b039f8c`**（M2 S1–S12 同步提交）
  - M2 `docs/rust-migration/specs/richer-backtest/backtest-engine.md`：sha256 `fda2bd294f0e98c23859c5f34bd867a1f0ba05e68a6e5264d0ed7525b16cdc8c`（1632 行，与任务给定一致）
  - M5 `docs/rust-migration/specs/richer-engine/abstract-engine-mechanisms.md`：sha256 `da66abfdd1d463abdc85317d08ddd570973f7decc2e7316c0fda53365ce1451c`（2057 行，r3，与工作树一致；r3 提交 `8e0f0f5a`）
  - `divergence.json` 已于 commit `0e15cda0` 加入 `DIV-M5-CORPUS`（`git show` 核对）
- **JS 语义基线**：`093732b3`；`git diff 093732b3 <snapshot> -- src/trading-engine src/portfolio src/core/token-pool.js` 为空（行号/事实抽查按该基线）
- **方法**：按 commit 读取（`git show 0b039f8c:...`）避开并行工作树改动（复核时 HEAD 已被并行会话推进到 `1bf6cb57`，两份 spec 未变）；逐条 S1–S12 对照；M3 `gate0.rs` 实文件核对；`config/default.json` 与 JS 源码零 DB 探针抽查；`divergence.json` 查询；fixture 可执行性核对
- **范围约束**：本报告只创建本文；未修改任何 spec/代码/fixture；未 commit；未连 DB/未起实验

---

## 0. 结论

**最终结论（r4 复验）：PASS** —— 规格修订提交 `b49c0905`（M2 sha256 `6726f6df938b8ba4ba96b58a4ef82f9dfb95a8202c4af445dab729dd5dca09de`；M5 r4 sha256 `9cef8b155855399c711823ce0904df03211fa038e1b4257bb859f11ba4ff30e1`）已真正闭合 B1–B4 与 N1–N10；无新增 blocking。详见文末「7. 复验（r4）」。

以下为 r3 快照（`0b039f8c` / M2 `fda2bd29…` / M5 `da66abfd…`）的原始复验记录，当时结论 **FAIL**（B1–B4 已在 r4 修复）：

**r3 原始复验结论：FAIL**（M2 同步基本到位，但跨 spec 仍有 4 项 blocking 残留，其中 1 项是错误模板硬冲突、1 项是 M5 r3 对 M2 同步状态的事实性陈旧、2 项影响 fixture 验收可执行性）。

F2（r2 复验的 B1 留存矛盾）**已真正闭合**；M2 本次同步覆盖了 S1–S12 的实质契约（U1/U2/U3、七字段、默认关服务、reason、owner、`factor_adapter`、共享模块冻结、`DIV-M5-CORPUS`），`DIV-M5-CORPUS` 确已在 `divergence.json`。但：

1. **B1**：M2 §2.7 的 Gate0 **错误文案模板**与 M5 §3.6.1/§3.6.3/§3.6.4、M3 `gate0.rs` 实文件**不一致**（聚合头不同、E2b/E3/E4/E5/E6/E1 条目文案不同），两边的「精确前缀 fixture 锁定」无法同时满足。
2. **B2**：M5 r3 仍声称「M2 writer 正在修订 / S1–S12 待 M2 合并 / 不得视为已同步」，且 §3.7「M2 当前文本」列多行仍是同步前旧文本；M2 已在 `0b039f8c` 落盘，属事实性陈旧，F1 在文档层面未闭合。
3. **B3**：Gate0 fixture **命名/归属**不一致：M2 用 `bt-t1-gate0-*` / `bt-t1-gate0-failfast-*` / `bt-t1-gate0-notrigger-*`（另有孤立的 `bt-t5-failfast-*`），而 M2 §9.2 冻结表与 M5 §13.3.4/§16.2 要求共享 `strategy_pack` 的 `eng-gate0-*`；M2 各切片验收清单未落实 `eng-gate0-*`。
4. **B4**：M2 fixture schema（§7.3）**没有 startup fail-fast 的 expect 字段**（`exit/error_code/error_contains`），而 M2 §2.7 D/§11.4 要求 `bt-t1-gate0-*` 对文案/code/exit 1 做 fixture 锁定；且这些 Gate0 拒启多为 Rust-only 裁定（JS 忽略 prefetch / 忽略默认关服务 / 走旧链），M2 §11.4 所称「JS 录制器 `record-backtest.cjs` 可重放产出同 fixture」对 Gate0 反例不成立（M5 schema 已显式支持 `startup_fail_fast` + `error_code`）。

---

## 1. F1 / F2 闭合核对

### 1.1 F2（B1 残留矛盾：U3 vs「统一门层恒真」+ Gate0 顺序）——**PASS**

- M5 §3.3（L405）已限定为「**U1 合法包（含 `signalGate` 买腿 / 启用门模块的合法包）**恒满足三模块严格 `"v2"` + 两服务 enabled + FP factorEnabled → 统一门层恒启用；**U3 无门纯 `condition` 包**合法但不构造门服务、不调 `_gateLayerEvaluate`」。
- M5 §5.2（L725）已改为「Rust 仅 U1 合法包/含 `signalGate` 的合法包恒 true；U3 无门纯 `condition` 包无门服务、不进入本段」。
- M5 §3.6 顶部（L473）、§3.6.2 判定顺序（L510）、§3.6.4（L535）统一为 `config(E1→E5→E6→E7→E8) → 读策略包 → M3 helper → E2b → resolveModules → 标准校验 → E3/E4 → 组装/加载`；E1 已补进固定扫描序。
- M2 §2.7 B（L358-367）与 §2.2（L185-197）采用同一顺序，一致。
- 未再检出残留的无限定「合法包恒 unified」表述（全文 grep 核对）。

### 1.2 F1（M2 同步 / divergence / OQ-M5-2）——**FAIL（文档状态未闭合 + B1/B3/B4 残留）**

已闭合部分：
- M2 同步提交 `0b039f8c` 已实质覆盖 S1–S12（详见 §2 矩阵）：删除了模块缺席 disabled 矩阵与旧四挂点实现要求；七字段 fail-fast；E7/E8 默认关服务显式启用；`preBuyCheckResult.reason` 口径；`normal` 差异；`entry-premise` owner；`factor_adapter`；共享模块单向依赖与接口冻结表；`DIV-M5-CORPUS`。
- `docs/rust-migration/divergence.json`（HEAD 与工作树）含 `DIV-M5-CORPUS`：`module=richer-engine/corpus enrich`，`status=accepted-lead (Gate0 narrative exclusion; M5 S11)`，由 `0e15cda0` 加入（`git show 0e15cda0` 核对）。
- M2 §12.2 #1（prefetch）与 #8（默认关服务）均已划闭合；M2 §12.1 新增 C20–C23 记录裁定。

未闭合部分（B1/B3/B4）与状态陈旧（B2）见下节。

---

## 2. S1–S12 逐项对照

| # | 事项 | M2（`0b039f8c`） | M5 r3 | 结论 |
|---|---|---|---|---|
| S1 | 模块缺席/混代 → 仅 unified v2 | §2.7 A#3/C（L353、L383-388）、§2.4（L294）、§5.2（L848-850）、§6.2（L1164）：U1/U2/U3；旧四挂点/旧链不实现；`pointType` 缺席→`null` | §3.3（L405）、§3.6.2（L499-511）、§5.2（L725）、§6.2：U1/U2/U3；旧链不实现 | **契约一致**（PASS）；M2 旧矩阵已删除 |
| S2 | `narrativePrefetchCondition` 第 7 字段 | §2.7 A#1（L351，七字段买+卖腿）、§2.7 D（L389）、§2.4（L278 注）、§12.1 C20（L1613）、§12.2 #1 闭合（L1620） | E4（L522）三叙事字段含 Prefetch；§3.7 S2（L546） | **契约一致**（PASS）；M5 S2 行「M2 当前文本」陈旧（B2） |
| S3 | 默认关服务显式 `enabled:true` | §2.3（L247-249）、§2.7 A#5（L355）、§6.2（L1169）、§12.1 C21（L1614）、§12.2 #8 闭合（L1627）：读实验自有键、base 不触发、`corpusEnrich` 不拦、`externalMarket` 忽略 | E7/E8/E10（L525-526、L528）：同集合、读实验自有键、base 不触发 | **契约一致**（PASS）；M5 S3 行陈旧（B2） |
| S4 | `preBuyCheckResult.reason` | §2.7 C2（L384）、§4.2.2 step16（L853）、§5.2.1（L1046）、§3.8 Q-LEGACY-META（L665）、§12.1 C22（L1615）：`reason = checkReason \|\| 'passed'`，纯跳过 = `'跳过购买前检查'` | §5.2 step20（L736）、§10.3（L1455 现为陈旧注记） | **契约一致**（PASS）；JS 实测 `BacktestEngine.js:3701` 逐字一致；M5 L1455/S4 行仍写 M2 为 `'passed'`（B2） |
| S5 | `normal` 丢弃落行 | §2.3（L225）、§4.2.2（L843）、§5.2.1（L1041、L1056）、§6.2（L1170）：回测专属 `backtest.writeNormalSignals=false` 不写行；M5 live/virtual 落 blocked 行不调 `_updateSignalStatus` | §5.2（L723 normal 分支）、§10.3（L1428）、OQ-M5-5 CLOSED（L2016） | **契约一致**（PASS）；`divergence.json` 无独立 S5 条目（现仅在 spec §3.7 S5 登记，见 N7） |
| S6 | `entry-premise` owner | §1.2（L60）、§9.1（L1457）、§9.2 门 2（L1480）、T5/T6 行：owner=`richer-strategy`，不归 `richer-analysis` | §0.2/§10.1/§15.1：owner=`richer-strategy` | **契约一致**（PASS）；M5 L1416、L1919、§3.7 S6 仍写「M2 写 richer-analysis 待同步」= 陈旧（B2） |
| S7 | `factor_adapter` | §1.2（L57）、§2.2 step5（L204）、§2.4（L294）、§9.1（L1459-1460）、§9.2 冻结表（L1488）、§10（L1505）：唯一实现 `richer-engine::factor_adapter`，`EvalFrame::from_fa_fire_map`/`ConversionCounter`，fixture `fa_factor_adapter.json` | §0.2、§10.1（L1402-1405）、§15.1（L1894）、§15.2（L1929）：同函数/计数/fixture/路径；冻结表同为 `adapter_for_frame`/`ConversionCounter` | **契约一致**（PASS）；M5 S7 行「M2 未列」陈旧（B2） |
| S8 | 共享模块路径/owner/切片/单向依赖 | §1.2（L57）、§9.2（L1484-1498 冻结表）、§10（L1518）：单一实现 `richer-engine`；`richer-backtest → richer-engine` 单向；M2-T3/T7 先冻结；接口冻结表对齐 M5 §15.2 | §10.1（L1399-1419）、§15.1（L1907-1940）、§15.2（L1942-1958） | **契约一致**（PASS）；切片清单小漂移（M5 写 M2-T1/T3/T5/T6/T7，M2 写 T3/T5/T6/T7，N7） |
| S9 | E3/E4 扫描范围 | §2.7 A#1/A#3/B（L351、L358-362）、§2.2（L197）、§3.8 Q-PREBUY-STRING（L664）：buy+sell 腿七字段、扫描序 buy→sell、腿内固定序 | E3/E4（L521-522）、§3.6.4（L535）：同范围/同序 | **范围/顺序一致**；**错误条目文案不一致（B1）** |
| S10 | `knownFactorShortCircuit` | §2.3（L240）、§2.7 A#2（L352）、§6.2（L1166）：回测保留 `config.backtest.knownFactorShortCircuit` 检查；M5 不读 `backtest.*` | E11（L529）：M5 忽略 `experiment.config.backtest.*`；E5 仅实验 `preBuyCheck.knownFactorShortCircuit` | **契约一致**（PASS） |
| S11 | `corpusEnrich` / DIV-M5-CORPUS | §2.3（L249）、§2.7 A#5 ③（L355）、§5.2.3（L1072）、§6.2（L1169）、§12.1 C23：不拒启、无语料补采、保留 material id；DIV 已登记 | E10（L528）、§10.3（L1454）、§3.7 S11（L555）：已登记 `0e15cda0` | **一致**（PASS）；`divergence.json` 实含条目（核对通过） |
| S12 | `gmgnWalletStats` | §2.3（L248）、§2.7 A#5 ②（L355）、§6.2（L1169）：在服务集 S，显式 `enabled:true` fail-fast | E8（L526）：含 `gmgnWalletStats` | **契约一致**（PASS）；M5 S12 行「M2 默认关服务忽略」陈旧（B2） |

---

## 3. Blocking 发现

### B1（Blocking，跨 spec 硬冲突）Gate0 错误文案模板不一致（聚合头 + 条目文案）

**依据与反证（逐字对照）**：

| 项 | M2 §2.7 B（L369-379） | M5 §3.6.1/§3.6.3/§3.6.4（L497、L518-524、L535）及 M3 实文件 |
|---|---|---|
| 聚合头 | `[T-Gate0/B1] BacktestEngine 拒绝启动：存在未迁移的 Gate 0 停用服务依赖：` | `[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：`（`rust/crates/richer-strategy/src/strategy/gate0.rs::gate0_jev_module_error_message` 实文件逐字） |
| E2b 缺模块 | `策略包 modules.<module> 缺席（BacktestEngine 仅迁 unified v2 门层：...）` | `策略包 modules.<module> 缺席（M5 仅迁 unified v2 门层：...）` |
| E3/E4 腿条目 | 合并一条：`... —— legacy preBuy/叙事直调/叙事预触发/GMGN 旧条件/cheat 旧条件不迁移` | 拆两条：E3 `... —— legacy preBuy/GMGN 旧条件/cheat 旧条件不迁移`；E4 `... —— legacy 叙事直调/触发/预触发不迁移` |
| E5/E6 config | 合并一条：`实验配置 <path> 在场（=<JSON value>）—— legacy preBuy/永久阻断链不迁移` | 拆两条：E5 `... —— legacy preBuy 链不迁移`；E6 `... —— legacy 永久阻断链不迁移` |
| E1 gang 来源枚举 | `<config.platform\|case member\|token meta>` | `<config.platform\|resolved platforms\|token meta>` |

**最小反例**：一个 U2 包（如 `modules={factorCheck:"v1"}` 无三键、无 signalGate 腿）触发 E2b；或任意非空 `preBuyCheckCondition` 腿触发 E3；或 `config.strategiesConfig.permanentBlockCondition="a"` 触发 E6。按 M2 L370-379 与按 M5 §3.6.4 生成的首条/全串文案不同；M5 §3.6.1 L497 又明确 E2b「复用同一 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY` 常量与同一聚合头格式」、M5 §3.6.4 L535「聚合头唯一」，且 M2/M5 均声明「精确前缀，fixture 锁定」。共享 `strategy_pack`（M2-T3 / M5-T1 验收）只能产出一套字符串，不可能同时满足两边 fixture。M2 L369 还引用「§3.6.3 口径」，但 M2 无 §3.6.3（其引用应指 M5 §3.6.3，且 M5 §3.6.3 的实际文案与 M2 不同）。

**修复建议**：以 M3 `gate0.rs` + M5 §3.6.1/§3.6.3/§3.6.4 为唯一模板源，M2 §2.7 B 逐条改为同一聚合头与同一条目文案（包括 `M5 仅迁...` 措辞、E3/E4/E5/E6 分条后缀、E1 来源枚举），并把「§3.6.3」改为「M5 §3.6.3」；若 M2 坚持独立风格，则必须由 Lead 明确豁免并以 `divergence.json` 登记 + 双 fixture，且修改 M5「聚合头唯一」条款。

### B2（Blocking，事实错误 / F1 状态未闭合）M5 r3 对 M2 同步状态与「M2 当前文本」整体过时

**依据（M5 快照 `da66abfd`）**：
- L512：「M2 §2.7/§6.2 的『模块缺席矩阵』已发 M2 同步任务，待 M2 修订合并后关闭」——M2 已改完（§2.7 C3 旧 disabled 矩阵已删，改为 U1/U2/U3）。
- L537、L541、L558、L2013、L2022、L2043：声称「Lead 已发 M2 同步任务（M2 writer 正在修订…），待合并后关闭」「不得将本表任何一项视为已同步」「OQ-M5-2 维持 CLOSED 但 M2 文本同步进行中」——实际 M2 同步提交 `0b039f8c` 已存在（HEAD 祖先，含 M2 sha `fda2bd29…` 与 M5 sha `da66abfd…` 的当前快照）。
- M5 §3.7 表 L545-556「M2 当前文本」列：S1（模块缺席矩阵）、S2（prefetch 允许忽略 / §12.2 #1 未闭合）、S3（忽略不拒启）、S4（`reason:'passed'`）、S6（`richer-analysis`）、S7（未列 `factor_adapter`）、S9（六字段）、S12（默认关服务忽略）均已是 M2 同步前旧文本，与当前 M2 不符。
- 正文其他陈旧句：L1416（M2 §9.1 写 richer-analysis）、L1455（M2 §2.7 C2 的 `'passed'` 需同步修正）、L1919（M2 §9.1 如仍写 richer-analysis 待合并）、§3.7 S4 行「修 M2 §2.7 C2（及 M2 fixtures）」。
- M2 §2.7 标题（L343）已写「M2 同步（S1–S12）与 M5 r3 §3.7 对齐」，与 M5 自称「不得视为已同步」互相矛盾。

**修复建议**：M5 更新 §3.6.2 L512、§3.6.4 L537、§3.7 状态段 + S1–S12「M2 当前文本」列（改为「已同步于 `0b039f8c`」并记录实际文本/残留差异）、§10.1 L1416、§10.3 L1455、§15.1 L1919、§17.1 OQ-M5-2 注、§18 修订记录；S1–S12 状态改为「已同步（除 B1 文案/B3/B4 fixture 项待修）」。修完后 F1 方可在文档层面关闭。

### B3（Blocking，fixture 命名/归属不一致）Gate0 fixture id 分裂 + 孤立引用 + 切片验收缺位

**依据**：
- M2 §2.7 D（L389）：要求 `bt-t1-gate0-*`、`bt-t1-gate0-failfast-*`、`bt-t1-gate0-notrigger-*`、`bt-t5-failfast-*`（「M2-T1/T5」）。
- M2 M2-T1（L1521）：fixture 仅 `bt-t1-*`、`bt-t1-gate0-failfast-*`、`bt-t1-gate0-notrigger-*`（无 `bt-t1-gate0-*` 具名）；
- M2 M2-T5（L1525）：fixture 列表为 `bt-t5-buy-001`/`bt-t5-skip-normal-001`/`bt-t5-resume-001`/`bt-t5-unified-v2-001`/`bt-t5-u3-pure-001` 等，**无 `bt-t5-failfast-*`**（全文仅 L389 一处出现，属孤立引用）；
- M2 §9.2 冻结表（L1489）共享 `strategy_pack` 必配 fixture = **`eng-gate0-*`、`eng-buy-*`**；M5 §13.3.4（L1756）与 §16.2（L1992）同样要求 `eng-gate0-*`（E1–E11 正反例、七字段、base 不误拒、错误聚合顺序/文案、zero-call），但 M2 的 M2-T3（L1523）与 M2-T5（L1525）验收清单均未列 `eng-gate0-*`，M2-T3 只列 `bt_strategy_pack_*` 测试与 `bt-t3-*` fixture。

**最小反例**：验收脚本按 M5 §13.3.4 检查 `eng-gate0-*` 存在且覆盖 E1–E11；按 M2 切片清单执行只要求 `bt-t1-gate0-*`，两边对「必须存在哪些 Gate0 fixture、由哪个切片交付」无一致答案；`bt-t5-failfast-*` 无任何切片验收/测试名覆盖，无法机检。

**修复建议**：确定单一归属（建议共享 `strategy_pack` 的 Gate0 fixture 统一 `eng-gate0-*`，M2 若要保留 Backtest 专属 Gate0 fixture，则明确 `bt-t1-gate0-*` 为 M2-only 扩展并映射到 `eng-gate0-*` 的复用关系）；删除 `bt-t5-failfast-*` 或补入 M2-T5 清单；在 M2-T3 验收清单补 `eng-gate0-*`（或显式引用 M5 §13.3.4 作为共享必配）。

### B4（Blocking，fixture 验收不可执行）M2 Gate0 fixture 缺少 fail-fast expect 编码，且 JS 录制器无法产出 Rust-only 拒启

**依据**：
- M2 §2.7 D（L389）与 §11.4（L1575）要求正反例 fixture 锁定：聚合/顺序/文案/`code`/exit 1、零调用断言。但 M2 §7.3（L1324-1380）fixture schema 的 `expect` 只有回放产物（`ticksCount/tokenMeta/signals/trades/snapshots/tokenStatuses/experimentsWrites/experimentStats/metrics/counters/logsMustContain/NotContain`），没有 `exit`/`error_code`/`error_contains`/zero-call 断言字段。
- M2 §11.4（L1575）称「JS 录制器 `record-backtest.cjs` 可重放产出同 fixture」。但本批 Gate0 拒启多是 Rust-only 裁定：`narrativePrefetchCondition` 在 JS 回测「允许且忽略」（M2 旧文案已删但 JS 行为未变）、实验级默认关服务 `enabled:true` 在 JS 回测零接线被忽略、非 `"v2"` 三模块在 JS 回测走旧四挂点/旧链。这些路径的 JS 基线不会抛错，录制器无法按 JS 行为产出 `startup_fail_fast` 期望。
- 对照 M5 §13.3.2（L1658-1712）已为 engine schema 定义：`expect.exit = "ok" | "startup_fail_fast"`、`error_code`、`error_contains`、`expect.calls/call_counts`（零调用），且 §16.2（L1993）明确「每个反例 `expect.exit='startup_fail_fast'` + 错误常量/顺序/零调用」。
- 另：`scripts/rust-parity/record-backtest.cjs`、`record-m5-engine-fixtures.cjs`、`check-m5-coverage.cjs` 当前均不存在（属后续切片交付，非 spec 事实错误，但 M2 §11.4 已把它们写成验收可执行前提；M2 的 `rust/fixtures/backtest/index.json` 已存在，M5 `rust/fixtures/engine/` 尚未落地）。

**修复建议**：M2 §7.3 schema 增补 startup-fail-fast expect 形状（与 M5 §13.3.2 共用字段：`exit`/`error_code`/`error_contains`/`calls`/`call_counts`），或显式声明 Gate0 fixture 采用 M5 schema 的子集并给出 `bt-t1-gate0-*` 的 JSON 骨架；同时修正 §11.4「JS 录制器可重放产出同 fixture」为「Gate0 裁定类 fixture 为 Rust-spec fixture（JS 仅作配置解析/零调用参考，不录制 startup_fail_fast）」。

---

## 4. 非阻塞遗留 / 措辞精度

- **N1** M2 §2.2 step 8（L209）：「合法配置下七字段 legacy 字段/配置/模块全部不存在」——「七字段 legacy 字段」重复；且「模块全部不存在」对 U1 不成立（U1 有 checCheck/actFrontGate/buyPointCheck 全 `"v2"` + factorCheck）。建议改为「七字段全空、legacy 配置不存在、门模块仅 U1 全套 `"v2"`+factorCheck 或 U3 全缺」。
- **N2** M2 §2.7 B（L369）「M2 风格沿用 §3.6.3 口径」：M2 无 §3.6.3（应为 M5 §3.6.3；且按 B1 需先对齐文案）。
- **N3** M5 §3.2 step 5（L371）「允许：…；无门模块且无 signalGate 腿的纯 `condition` 包」漏写「且无 `factorCheck`」；按 §3.6.2 U2，`{factorCheck:"v1"}` 无三键无 signalGate 腿是 fail-fast，不是允许。建议与 §3.6.2 同文。
- **N4** M5 §3.6.3 E8（L526）「base 默认全 false」：实测 `config/default.json` 的 `fourmemeWs/flapWs.observationSignals` 键不存在（缺段=关），`onlineProfile` 在 fourmemeWs 为 `{enabled:false}`、flapWs 缺段；建议写「base 默认 false 或缺段=关」。
- **N5** M5 §13.3.2（L1658/L1691）示例仍为 `input.fa.build_factor_results` 以 `<addr>` 为键，而 script 用 `factors_key: "fire-1"`；`factors_key` 语义（是地址键还是具名因子集）未定义，fixture 落地前需消歧（r2 遗留）。
- **N6** M5 §10.1（L1399）写共享模块由「M2-T1/T3/T5/T6/T7」先行落地，M2 §9.2/M2 §10 写 T3/T5/T6/T7；M2-T1 不涉及共享模块（strategy_pack 归 M2-T3）。建议统一为 T3/T5/T6/T7。
- **N7** M2 §12.1 C23 / §6.2（L1616、L1170）称 S5 差异「登记保留」，但 `divergence.json` 仅有 `DIV-M5-CORPUS` 与 live 三项，无 S5 独立条目；若「登记」指 spec §3.7 S5 则可接受，建议注明「spec 内登记，非 divergence.json」以免 Gate 机检误判。
- **N8** M5 §3.6.3 E2/E4 的占位符写 `<JSON>`，M2 写 `<JSON value>`/`<JSON key>`；实际 M3 helper 用 `js_json_stringify()`（字符串带引号）。建议与 B1 一并统一占位符说明。
- **N9** M2 §2.7 A#1（L351）仍写同时扫描「组装后 `strategyArray`」，而 B 固定顺序第 ⑦ 步在 ⑧ 组装之前扫描 `def.buyLegs/sellLegs`；建议删去「组装后 strategyArray」或注明其与 def 同值冗余校验。
- **N10** 录制器/覆盖率脚本（`record-backtest.cjs`、`record-m5-engine-fixtures.cjs`、`check-m5-coverage.cjs`）尚未落盘；M2/M5 分别将其写作 M2-T9/M5-T9 交付。当前两份 spec 的 fixture schema/harness 设计本身可执行，但需在切片落地时同步真实文件（与 B4 相关）。

---

## 5. 引用与 JS 事实抽查

| 抽查项 | 结果 |
|---|---|
| M2 sha256 / M5 sha256 | 与任务给定一致（`fda2bd29…` / `da66abfd…`）；读的是 `0b039f8c` 快照 |
| `DIV-M5-CORPUS` | `divergence.json` 含该条目（`0e15cda0` 新增；`module=richer-engine/corpus enrich`；`status=accepted-lead (Gate0 narrative exclusion; M5 S11)`） |
| M3 `gate0.rs` 常量/函数/文案 | 实读 `rust/crates/richer-strategy/src/strategy/gate0.rs`：`BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`、`JEV_V1_MODULE_EXCLUDED_BY_GATE0`、`GATE0_JEV_MODULES`、`gate0_jev_module_error_message` 聚合头与 M5 §3.6.1 逐字一致；谓词 `!== "v2"`（严格） |
| `config/default.json` | 根级 `preBuyCheck` 存在（base 不触发成立）；`fourmemeWs/flapWs.corpusEnrich.enabled=true`；`gmgnPreBuy/gmgnWalletStats/accountHealthCheck/gmgnEntryCheck/onlineProfile.enabled=false`；`observationSignals` 缺省缺段；`externalMarket.enabled=true` |
| `_gateLayerUnified` | `FourMemeWssTradingEngine.js:501-506`、`BacktestEngine.js:825-831` 公式与 M5 §2.3/§3.6 一致；`BuyPointCheckService.js:125` `factorEnabled = factorCheck.enabled===true`，`packMod('factorCheck')` 在场即 true → U1 满足 `_gateLayerUnified=true` |
| `_classifyPointType` | `AbstractTradingEngine.js:2628-2634`：`_strategyResolved.modules.pointType` 缺席返回 `null`（M2/M5 一致） |
| `preBuyCheckResult.reason` | `BacktestEngine.js:3701`：`reason: preBuyCheckResult.checkReason \|\| 'passed'`；`:3609` 跳过对象 `{canBuy:true, checkReason:'跳过购买前检查'}`（S4 正确） |
| `normal` 路径 | 回测 `BacktestEngine.js:3098-3099、3232-3240` `_skipNormalSignalWrite`；live/virtual `AbstractTradingEngine.js` normal 分支写 blocked metadata 且不调 `_updateSignalStatus`（S5 正确） |
| `platforms.js` | 未知/缺省 → `['fourmeme']`，仅 `'gang'` → gang（B11 一致） |
| 行数/行号 | `AbstractTradingEngine.js` 3482、`FourMemeWssTradingEngine.js` 6703、`FlapWssTradingEngine.js` 65、`TxSeenSignal.js` 76、`token-pool.js` 997 与 M5 §0.1 一致；`BacktestEngine.js` 关键行号（3701 等）命中 |
| JS 基线 diff | `git diff 093732b3 0b039f8c -- src/trading-engine src/portfolio src/core/token-pool.js` 为空 |
| 迁移提交 | `0b039f8c`（M2 sync）、`8e0f0f5a`（M5 r3）、`0e15cda0`（DIV-M5-CORPUS）均在提交历史；M2 文件工作树与 HEAD 一致 |
| fixture 目录/工具 | `rust/fixtures/backtest/index.json` 存在；`rust/fixtures/engine/`、`record-m5-engine-fixtures.cjs`、`record-backtest.cjs`、`check-m5-coverage.cjs` 尚未创建（待 M2-T9/M5-T9） |

---

## 6. 最小修复清单（按优先级）

1. **B1**：M2 §2.7 B 错误文案模板改为 M5 §3.6.1/§3.6.3/§3.6.4/M3 helper 同一聚合头与条目文案（含 E1/E2b/E3/E4/E5/E6 措辞）；修正「§3.6.3」引用。
2. **B2**：M5 更新 §3.7 状态与「M2 当前文本」列、§3.6.2 L512、§3.6.4 L537、§10.1 L1416、§10.3 L1455、§15.1 L1919、§17.1 注、§18，把 S1–S12 标为「已于 `0b039f8c` 同步（B1/B3/B4 待修）」。
3. **B3**：统一 Gate0 fixture 命名/归属（`eng-gate0-*` 为共享必配，M2-T3 验收清单补齐；`bt-t5-failfast-*` 删除或落位；`bt-t1-gate0-*` 与 `eng-gate0-*` 映射明示）。
4. **B4**：M2 §7.3 schema 增补 startup fail-fast expect 字段（对齐 M5 §13.3.2）或显式引用 M5 schema；修正 §11.4「JS 录制器产出同 fixture」表述。
5. 顺手修 N1–N4（措辞/精度），N5–N10 可随实现冻结时处理。

修完 B1–B4 后可再次复验；预计 M2/M5 契约即可达到可实施状态。

---

## 7. 复验（r4）

- **复验快照**：commit **`b49c0905`**（`docs(rust-migration): fix M2/M5 spec reverify B1-B4 + N1-N10 (M5 r4)`）
  - M2 `backtest-engine.md`：sha256 `6726f6df938b8ba4ba96b58a4ef82f9dfb95a8202c4af445dab729dd5dca09de`（与任务给定一致；工作树一致）
  - M5 `abstract-engine-mechanisms.md`：sha256 `9cef8b155855399c711823ce0904df03211fa038e1b4257bb859f11ba4ff30e1`（r4，与任务给定一致；工作树一致）
  - `divergence.json` 未变，仍含 `DIV-M5-CORPUS`（`0e15cda0` 登记）；M3 `rust/crates/richer-strategy/src/strategy/gate0.rs` 相对 `0b039f8c` 无改动；JS 基线 `093732b3` 未变
- **方法**：`git show b49c0905:...` 读取（工作树同 sha）；`git diff 0b039f8c b49c0905` 全量逐 hunk 复读；M2/M5 交叉对照 + `gate0.rs` 逐字核对；`grep` 清查陈旧句/旧 fixture id/占位符；提取 M2 全部 ` ```json ` 代码块做 `json.loads` 解析；筛 S1–S12 状态表与正文
- **结论**：**PASS**（B1–B4 + N1–N10 全部闭合；仅余 N11–N13 非阻塞措辞/文档残留，不影响实现与验收）

### 7.1 B1–B4 复验

| 项 | 状态 | 复验证据 |
|---|---|---|
| **B1** 错误文案模板 | **PASS（闭合）** | M2 §2.7 B（L369-381）已改为「唯一模板源 = M3 `gate0.rs` + M5 §3.6.1/§3.6.3/§3.6.4」，逐字对齐：聚合头 `[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：`（= `gate0.rs::gate0_jev_module_error_message` 实文件格式）；E1 `来源=<config.platform\|resolved platforms\|token meta>`（M5 L518 同）；E2 条目 `策略包 modules.<module>=<JSON value> 为 Jev 代（非因子代 "v2"）—— Jev v1 不迁移`（= `gate0.rs` 实文件 `js_json_stringify` 插入）；E2b 三模板含 `M5 仅迁 unified v2 门层`（M5 L520 同）；E3/E4 分条（M2 L377-378 = M5 L521-522）；E5/E6 分条（M2 L379-380 = M5 L523-524，E5 额外列出 M2 专属 `config.backtest.knownFactorShortCircuit`〔S10〕）；E7/E8 模板一致（M2 L381 = M5 L525-526）。占位符统一 `<JSON value>` := `value.js_json_stringify()`（M2 L369 / M5 L489、L516）；全文无 `<JSON>`/`<JSON key>` 残留（grep 仅命中「不使用 `<JSON>`/`<JSON key>`」说明句）。M2 L369 的「§3.6.3」已明确为「M5 §3.6.1/§3.6.3/§3.6.4」。 |
| **B2** M5 状态/陈旧句 | **PASS（闭合）** | M5 L537/L541/L558/L2015/L2024/L2045 全部更新为「M2 已于 `0b039f8c` 完成 S1–S12 同步」「r4 闭合 B1/B3/B4 后全部闭合」；§3.7 表 L545-556 的 S1–S12「M2 当前文本」列逐行改为已同步实际文本 + 闭合状态，不再有旧文本/「待同步」；L512/§10.1 L1416/§10.3 L1451、L1455/§15.1 L1921/§17.1 OQ-M5-2 注（L2024）/§18 均清除 r3 遗留待同步表述。grep `待 M2\|M2 writer\|同步进行中\|不得将本表\|待同步\|M2 §9.1 写 richer-analysis\|M2 §2.7 C2 的` 仅剩 §18 r4 修订记录自身的描述（L2045），正文零命中。M2 §6.2 L1178 亦改为「S1–S12 已在 `0b039f8c` 同步…r4 闭合 B1/B3/B4 后全部闭合」。 |
| **B3** fixture 命名/归属 | **PASS（闭合）** | 共享归属统一：M2 §2.7 D（L393-404）明确共享 `strategy_pack` 的 Gate0 fixture 一律 **`eng-gate0-*`**（M2-T3 交付、M5-T1/T2 验收共用；路径 `rust/fixtures/engine/fixtures/`）；M2-only 扩展 `bt-t1-gate0-*`/`bt-t1-gate0-failfast-*`/`bt-t1-gate0-notrigger-*` 映射明示（§2.7 D 表 + 骨架 L1431）；M2-T1（L1616）列出 `bt-t1-gate0-*` 等 M2-only；M2-T3（L1618）把 `eng-gate0-*` 列入交付验收；M2-T5（L1620）复用 `eng-gate0-*` 反例；M2 §11.4（L1668）同步；M5 §13.3.4（L1757）/§16.2（L1995）/§15.1（L1923）/§13.3.5（L1778）同步。孤立 `bt-t5-failfast-*` 已从全部验收/测试/fixture 清单删除（M2-T5 明确「无 `bt-t5-failfast-*`」；剩余字面命中仅 L393「已删除」说明、L404「删除（孤立引用）」状态行、L1620/L1668「无」说明，见 N12）。 |
| **B4** Gate0 fixture 可执行性 | **PASS（闭合）** | M2 §7.3（L1395）新增 startup fail-fast expect 形状：`expect.exit ∈ {"ok","startup_fail_fast"}`、`error_code`（Gate0=`BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`）、`error_contains`（首项=聚合头，其后按扫描序精确条目）、`calls`/`call_counts` 零调用；`startup_fail_fast` 省略回放字段、`clockScript/idScript={}`、`settleScript=[]`、`expectMode="exact"`。与 M5 §13.3.2（L1719）字段名/口径一致。主 schema（L1345，含新增 `expect.exit/error_code/error_contains/calls/call_counts`）、`eng-gate0-*` 骨架（L1398）、`bt-t1-gate0-*` 骨架（L1433）**三个 JSON 块均可被 `json.loads` 解析通过**（全文件 4 个 json 块均通过；第 1 块为 §5.2.4 快照无关块）。M2 §7.3 L1471 / §11.4 L1668 明确 Gate0 拒启类为 Rust-spec fixture、JS 仅配置解析/零调用参考、不录制 `startup_fail_fast`；M5 §13.3.5 L1773 同步。骨架内容自洽：`eng-gate0-u1-missing-module-001`（缺 `cheatCheck`）与 `bt-t1-gate0-failfast-001`（`backtest.knownFactorShortCircuit=true`）的 `error_contains` 均与各自模板逐字一致。 |

### 7.2 N1–N10 复验

| 项 | 状态 | 复验证据 |
|---|---|---|
| N1 M2 step 8 措辞 | PASS | M2 L209 改为「七字段全空、legacy 配置不存在；门模块仅 U1 全套 `"v2"`+`factorCheck` 或 U3 三模块/`factorCheck` 全缺」 |
| N2 M2 §3.6.3 误引 | PASS | M2 L369 改为引用「M5 §3.6.1/§3.6.3/§3.6.4」 |
| N3 M5 纯包允许漏 `无 factorCheck` | PASS | M5 L371 改为「无门模块、无 `factorCheck` 且无 signalGate 腿的纯 `condition` 包」，并注明 `{factorCheck:"v1"}` 无三键无 signalGate 属 U2 fail-fast |
| N4 默认值「缺段=关」 | PASS | M5 §3.6.3 E7/E8（L408-409）与 M2 §2.3（L247-248）、§2.7 A#5（L355）均写「base `false` 或缺段=关」并注实测；M5 E8 注 `externalMarket` 不属 E8 |
| N5 `factors_key` 语义 | PASS | M5 §13.3.2（L1661/L1691/L1730）明确 `factors_key` = `input.fa.build_factor_results` 的键（示例 `fire-1`），缺省=token 地址，键缺失 fail-loud；示例键与脚本一致 |
| N6 共享模块切片清单 | PASS | M2 L57/§9.2 门 3（L1576）/L1595/§6.2（L1188）/§12.1 C23（L1711）/§12.2 #4（L1718）与 M5 L1399/§15.1（L1923）/§15.2（L1958）均统一 **M2-T3/T5/T6/T7**；未再检出「M2-T1/T3/T5/T6/T7」 |
| N7 S5 登记口径 | PASS | M2 §6.2（L1187）与 §12.1 C23（L1711）、M5 §3.7 S5（L549）与 §10.3（L1451）均注明「spec 内登记，非 `divergence.json` 条目」 |
| N8 占位符统一 | PASS | M2 L369 与 M5 L489/L516 统一 `<JSON value>`；无旧占位符残留（仅说明句） |
| N9 M2 A#1 def/strategyArray 措辞 | PASS | M2 L351 改为以 `def.buyLegs/sellLegs` 原始字段为准，组装数组同值冗余复核不产生额外违规（与 M5 一致） |
| N10 录制器待落地说明 | PASS | M2 §7.2 L1271、§7.3 L1471、§11.4 L1668、§10 T9 L1624、§12.2 #11 L1725 与 M5 §13.3.5 L1773 均标注 `record-backtest.cjs` / `record-m5-engine-fixtures.cjs` / `check-m5-coverage.cjs` 为 M2-T9/M5-T9 待落地交付物（当前未落盘） |

### 7.3 S1–S12 与正文交叉核对

- M5 §3.7（L545-558）：S1–S12 全部标「已同步闭合（`0b039f8c`）」并修正「M2 当前文本」列；§3.7 单列状态 L558 与 OQ-M5-2 L2015/L2024 一致；`DIV-M5-CORPUS` 仍为唯一 M5 divergence 条目（`0e15cda0`）。
- M2 §2.7 标题（L343）与 Gate 0 裁定段（L345）仍称「M5 r3 §3.7 S1–S12 同步 / 与 M5 r3 §3.6/§3.7 对齐」——属同步来源的历史版本标签（r3 同步、r4 修订），非状态矛盾；M5 自身残余数处 r3 标签见 N11。
- M5 §3.6 headline（L471）已标 `r4 权威`；其中 L473/L510/L535 仍带 `r3` 字样但内容本身（E1/E5→E8 顺序、E3/E4 扫描序、聚合头）与 M2 r4 一致，无实质冲突。
- `gate0.rs` 实文件逐字核对：常量 `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY` / `JEV_V1_MODULE_EXCLUDED_BY_GATE0` / `GATE0_JEV_MODULES`、聚合头与条目模板与 M2 L370-376 / M5 L489、L516-522 逐字一致；谓词严格非 `"v2"`；未见新增第二套错误码/helper。
- 两份 spec 的 json/jsonc 代码块：M2 4 个 `json` 块全部 `json.loads` 通过（含 3 个 fixture 骨架）；M5 `jsonc` schema 为带注释/联合类型示意的 schema（非纯 JSON），字段名与 M2 骨架的 fail-fast 子集一致（`exit/error_code/error_contains/calls/call_counts/coverage`）。

### 7.4 非阻塞遗留（r4 新观察，均不影响 PASS）

- **N11 残余 r3 版本标签**：M5 L399「Gate 0 判定表（… r3 权威）」与 L471「r4 权威」并存；L405「r3 修 F2」、L473「r3 唯一口径」、L510「r3 与 §3.6 顶部同文」、L535「扫描顺序固定（r3）」；M2 L343/L345 仍写「M5 r3 §3.7/§3.6 对齐」。建议顺手改 r4/现行口径，纯措辞。
- **N12 `bt-t5-failfast-*` 字面残留**：M2 L393（「已删除」说明）、L404（删除状态表行）、L1620/L1668（「无 `bt-t5-failfast-*`」）仍含完整 id 字面；语义上已删除、不在任何验收清单，但若 CI 用 grep 断言该 id 零出现会误报。建议改为不带完整 id 的表述（如「旧 T5 孤立引用」）。
- **N13 可选字段说明**：M2 `eng-gate0-*` 骨架采用 M5 schema 的 fail-fast 子集（省 `description`、`input.engine.engine_config`、`expect.state/db_effects/observation_exclude`）；M5 §13.3.2 的 jsonc 示例是完整 case 示意，未显式写「startup_fail_fast 可省略」。字段名无冲突；可在 M5 §13.3.2 顺带注明启动失败 case 可省可选段。

### 7.5 r4 复验结论

**PASS**。`b49c0905` 已闭合 r3 的 B1–B4（错误文案逐字对齐 M3/M5、M5 状态与「M2 当前文本」清零陈旧、Gate0 fixture 归属统一且孤立 id 从清单移除、M2 §7.3 新增可解析的 startup fail-fast schema 与骨架）及 N1–N10；无新增 blocking 矛盾。N11–N13 为纯文档/机检友好的非阻塞建议。M2/M5 可进入实现与 Gate 验收。
