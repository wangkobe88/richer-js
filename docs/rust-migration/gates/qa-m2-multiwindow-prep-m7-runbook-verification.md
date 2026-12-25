# QA 独立验证报告：M2 多窗口对拍准备（planner/summarizer/runbook）+ M7 收尾准备文档审计

- **验证人**：rm-qa（独立验证，不依赖提交方自测结论）
- **日期**：2026-12-25
- **验证对象**：
  - **M2 多窗口对拍准备**：`a9ebc2460fdeae863e049633c6ce294cfbdeffb1`（合并提交；第二父 `b7c5de7823028f9fb43f50827d7d3b96e46b535d`，两提交在 5 个目标文件上逐字节相同）：
    - `scripts/rust-parity/plan-m2-multiwindow-parity.cjs`（845 行）
    - `scripts/rust-parity/summarize-m2-multiwindow-parity.cjs`（680 行）
    - `scripts/rust-parity/m2-multiwindow-manifest.json`（367 行）
    - `docs/rust-migration/gates/m2-multiwindow-parity-runbook.md`（305 行）
    - `test/_test_rust_parity_multiwindow_plan.cjs`（609 行）
  - **M7 收尾准备**：`82bee22606e4671242b539c7d153119acac27609`（合并提交；第二父 `1681d9cf2019dee54f704d3123188ac9ad22ab59`，两提交在 3 个目标文件上逐字节相同）：
    - `docs/rust-migration/gates/m7-final-runbook.md`（577 行）
    - `docs/rust-migration/gates/m7-active-surface-freeze-checklist.md`（218 行）
    - `docs/rust-migration/README.md` M7 小节（+11/-1）
- **快照 / 基线**：
  - 验证开始 main HEAD = `128802318402031f415e47a6e5995256c4caa3d1`；验证期间并行会话先后合入 2 个纯文档提交（`951aca0e5`、`0c2c85fa7`，新增 `qa-m6-real-dom-smoke-verification.md`）、2 个 M2 TPA active 提交（`22487ec11`、合并 `144de10ad`，新增 `m2-tpa-active-e2e-verification.md` + 3 个生产 TPA 修复 + 7 E2E + oracle）及 2 个 M3 182 冒烟 QA 文档提交（`1ef39dc48`、合并 `bd6a61429`，新增 `qa-m3-182-smokes-verification.md`）；快照 worktree 已切到最新 `bd6a6142927d3d8cc3494f00a7c681b87bc72e2c` 并重跑全部单测；本报告分支基于最新 main（提交前再次核对）。
  - 隔离 worktree：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m2multi-m7 main`；全部操作在 worktree 内/临时目录执行。
- **范围限定**：本报告只验证「M2 多窗口 planner/summarizer/manifest/runbook 准备资产」与「M7 runbook / freeze checklist / README M7 小节文档事实审计」。**不构成 M2-T9 / M2 Gate 2 完成，不构成 M7 / Gate 7 完成，不改变任何 Gate 状态**。
- **环境**：macOS Darwin 24.1.0 arm64；Node `v23.4.0`；仓库无 `node_modules`（本次测试/脚本均零 npm 依赖，未创建任何 node_modules 链接）；未运行 `cargo build/test`（文档审计不需要；未触碰 target）。
- **约束遵守**：未改 main、未 push、未触碰 Desktop 仓库；**零真实外网 / 零真实 DB / 零真实 key**；**未访问 182**；未执行任何真实多窗回测/克隆/写库；独立 probe 使用本地临时文件 / Mock / loopback 等效打桩；测后临时 probe/tamper 目录已清理，worktree 仅新增本报告。

---

## 0. 结论摘要

**结论：PASS（范围限定：M2 多窗口对拍准备工具/runbook + M7 prep 文档审计；B = 0；不构成 Gate 2/7）**

- **工具正确性与安全性**：planner/summarizer 语法检查通过；单测 `_test_rust_parity_multiwindow_plan.cjs` PASS；既有对拍比较单测 PASS（`_test_rust_parity_compare`、`_test_rust_parity_compare_backtest` 26 checks）。独立 probe 验证：
  - planner 默认 dry-run 零网络/零 DB/零写/零子进程；`--dry --out` 仅写指定输出文件；非法 manifest/未知 target/重复 id/非法 cloneArgs/`--dry --commit` 互斥均 exit 2；`--check-db` 缺依赖 fail-loud exit 2；
  - `--commit`（mock spawn）只对 window 目标调用既有 `clone-experiment.cjs` 与（窗口不匹配时）`tmp-mm-set-window.cjs`，参数正确、不含 `--mode` 等禁止项；case 目标明确拒绝且零 spawn；base 非 backtest / 包不符 / 名称冲突 / existing 窗口不符 / 目标已有错误 → 零 spawn；克隆/设置窗口失败保留已建行不删；全局 running backtest 仅 warning（见 N5）；
  - 克隆后只读校验（mock DB）正确拒绝 status/mode/名称/窗口/信号数/成交数/缺行/查询错误，并明确“行保留不删”；
  - summarizer exact/diagnostic 归因、volatile/semantic 区分、完整性三条 + terminal、里程碑对拍、版本 token、缺失日志/导出、截断归因、预计算 compare、`--require-pass` 退出码、`--dry --out` 不写均按预期；`gate2Complete=false` 在 planner（dry/db/commit）与 summarizer（evidence）全路径恒为 false；**stdout 截断修复真实有效**（6000-run spec 输出 11,298,076 B 完整可解析；3000-target manifest 输出 15,621,324 B 完整可解析）。
- **篡改反证（12 项）**：T1–T5、T7、T11 被既有单测捕获；T6/T8/T9/T10/T12 既有单测未捕获，但被独立 probe 捕获（见 §4，列为 N11 测试持久化缺口）。真实代码已恢复/未改。
- **文档诚实性**：M2 runbook 明确“不表示 M2-T9 / M2 Gate 2 完成”，`gate2Complete=false` 写死，验收清单全未勾选；M7 runbook/freeze checklist/README M7 小节均明确“Prep only、不改变 Gate 状态”；Gate 状态“仅 M0 approved、M1–M6 待批、M7 未开始”与 ledger/gates 一致；无自动删 JS/自动切 live/删有数据实验行指令；rollback/stop 顺序/单写者/版本闸门/不删实验红线准确（stop 顺序与源码一致）。
- **M7 文档较旧（按任务要求如实列出，不要求 82bee 文档包含后续提交）**：M7 runbook/checklist/README M7 小节停在 `648e7c56b`/`51d1db6ef`，已被后续提交推进的事实包括 SIGINT QA PASS、M2 perf round2 QA PASS、W4 shared QA PASS、M6 real-binary E2E QA PASS、M6 DOM smoke + QA PASS、M3 182 readonly/dryrun/GMGN smoke + QA PASS、M4 182 ANKR 冒烟 QA PASS 及 N3/N4/N8 复验 PASS、M2 TPA active 参数化 E2E 交付（待 QA）、divergence 无 pending 等；runbook §6 的 10 项（README 称“原 9 项 + 1 项补充”）中 #5/#6/#7/#8/#10 仍未闭合，#1/#2/#3/#4/#9 已解决（#4 计数又被后续提交刷新）。详见 §6。
- **新发现（N，非阻塞但需 PM r8/冻结前处理）**：当前 main 上 `sync-m3-tools-specsha.cjs --check` **FAIL（exit 1，50 项漂移 d38aaa86→9cbed7d5）**，由 `b5d1110f6` 追加 `analysis-tools.md` 7 行未同步 fixture 引起——M7 freeze checklist §1 #10“本轮·通过”与 README r7“tools specSha 一致”在当前树已不成立，**冻结前必须重录/同步**（N1，高优先）；`m2-tpa-active-e2e-verification.md`（`22487ec11`/`144de10ad`）交付参数化 TPA active E2E 与 3 个生产 TPA 修复，但为**交付报告、无独立 QA**（且 M5 live TPA 未接线、注册表生产默认 0 个 active 类型；M2-03 仍未闭合）（N15）；其余 N 见 §7。
- **诚实边界**：工具只做规划/汇总，**未执行真实多窗回测**；M7 **仅准备，未部署/冻结/回滚演练/真实 live canary**；manifest 中 DB 盘点信息（尤其 latest-w0..w4 base id 与成员数）受零 DB 约束无法本地独立核验，需执行前 `--check-db`/182 复核。

---

## 1. 环境 / HEAD / 测试计数

### 1.1 验证时点与提交

| 项 | 值 |
|---|---|
| 仓库 | `/Users/nobody1/Codes/richer-js`（未修改）；隔离 worktree `/private/tmp/qa-m2multi-m7` |
| main（验证开始） | `128802318402031f415e47a6e5995256c4caa3d1` |
| main（验证中更新） | `0c2c85fa7b9ddc6df830436de6fd0030ce20ae3a`（`951aca0e5`/`0c2c85fa7`，M6 DOM QA 报告）→ `22487ec11` / 合并 `144de10adaa5d10e4881db906606e7f2cff59e5e`（M2 TPA active 参数化 E2E + 3 生产 TPA 修复；新增 `m2-tpa-active-e2e-verification.md`、`tpa-active-oracle.json`、`record-m2-tpa-active-oracle.cjs`）→ `1ef39dc48` / 合并 `bd6a6142927d3d8cc3494f00a7c681b87bc72e2c`（M3 182 smokes QA PASS 报告 `qa-m3-182-smokes-verification.md`） |
| 快照 HEAD | `bd6a6142927d3d8cc3494f00a7c681b87bc72e2c`（切到最新并重跑全部单测；每次更新均为文档/Rust 非目标文件，M2 多窗工具与 M7 目标文件未变） |
| M2 目标提交 | `a9ebc2460`（merge；第二父 `b7c5de782`）；`git diff b7c5de782 a9ebc2460 -- <5 目标文件>` 为空 |
| M7 目标提交 | `82bee2260`（merge；第二父 `1681d9cf2`）；`git diff 1681d9cf2 82bee2260 -- <3 目标文件>` 为空 |
| 环境 | Darwin 24.1.0 arm64；Node `v23.4.0`；无 `node_modules`（未链接）；未运行 cargo |

### 1.2 测试与本地校验命令结果

| 命令 | 结果 |
|---|---|
| `node --check scripts/rust-parity/plan-m2-multiwindow-parity.cjs` / `...summarize...cjs` | 通过（`node-check-ok`） |
| `node test/_test_rust_parity_multiwindow_plan.cjs` | **PASS**（exit 0；在 `128802318`、`0c2c85fa7`、`144de10ad` 各跑一次均 PASS；`node --check` 在 `144de10ad`/目标文件未变后复跑通过） |
| 注册表版本（`144de10ad` node 实测） | `PT=PT333 FP=FP183 SPT=SPT8`；`POINT_TYPES` 中 `policy.tpaCheck==='active'` 的类型数 = **0**（与 runbook/M2 边界一致） |
| `node test/_test_rust_parity_compare.cjs` | **PASS**（exit 0） |
| `node test/_test_rust_parity_compare_backtest.cjs` | **PASS (26 checks)**（exit 0） |
| `node scripts/rust-parity/check-m2-coverage.cjs --report /tmp/...` | `registry cross-check: OK`；M2 fixtures **187**（M2-T9 165），`consistency=OK`；`m2T9Independent / m2BacktestAll / indirect / union` 均 29/7/119/490 diff=0；`COVERAGE PASS ... FULL M2-T9 GATE INCOMPLETE (remaining gaps: 5)`；exit 0（报告文件仍 172/165，见 §5） |
| `node scripts/rust-parity/check-m5-coverage.cjs --report /tmp/...` | registry OK；engine fixtures **207** consistency=OK；`PASS: coverage diff=0 (29/29, 7/7, 119/119, 490/490)`；exit 0（临时报告已删） |
| `node scripts/rust-parity/sync-m3-tools-specsha.cjs --check` | **FAIL exit 1**：50 项漂移 `d38aaa86f67c -> 9cbed7d5e45f`（当前 spec `9cbed7d5…`；详见 N1） |

注：测试零 DB 零网络零写入；未安装/链接 node_modules；未修改被测代码。check 脚本的临时报告文件已删除，worktree 保持干净（仅本报告新增）。

---

## 2. M2 多窗口 planner 独立核验

### 2.1 默认 dry-run 零副作用（preload deny-hook 实测）

用 `NODE_OPTIONS=--require hook.cjs` 预载钩子，拦截并记录/拒绝 `fs` 写入、`child_process.*`、`http/https/net/tls/dgram`、`fetch` 以及 `dotenv`/`dbManager`/`@supabase/supabase-js` 加载；钩子加载成功会输出 `QA_HOOK_ARMED`。

```text
$ node scripts/rust-parity/plan-m2-multiwindow-parity.cjs --target w1 --run-tag probe1 --json
dry-json rc=0 hookArmed=true denied=false stderrOther=""
dry-json mode=dry ok=true gate2Complete=false targets=1 steps=3 postClone=1
files-in-cwd-after-hook=[]

$ node ... --target w1 --run-tag probe2 --dry --json --out <tmp>/plan-out.json
dry-out rc=0 outExists=true outSize=6542 files=["plan-out.json"]
dry-out mode=dry gate2Complete=false runTag=probe2

$ node ... --help
help rc=0 files=[]
```

- 默认 dry-run：零网络、零 DB、零子进程、零文件写（cwd 空）。
- 显式 `--out` 时才写该文件（runbook 示例 `--dry --json --out ...` 行为一致，文件 6542 B，内容为 dry plan JSON）。
- 无 `--check-db`/`--commit` 时不加载 `dotenv`/`dbManager`（钩子未触发 DB 加载）。

### 2.2 边界输入（临时 manifest / 参数；全部临时文件已删）

| 输入 | 实测结果 |
|---|---|
| `window.end <= window.start` | exit **2**，`FATAL: target wtest: window.end 必须晚于 start` |
| `cloneArgs: ["--mode","live"]` | exit **2**，`FATAL: target wtest: cloneArgs 禁止 --mode（只允许 backtest 克隆）` |
| 未知 `--target nope` | exit **2**，`FATAL: 未知 --target: nope` |
| 重复 target.id | exit **2**，`FATAL: target.id 重复: wtest` |
| case-only manifest dry | exit **0**，`ok=true`，`commitSupported=false`，warning 含“case 目标…--commit 将拒绝该目标”，`gate2Complete=false` |
| 全部 existing 已满足 | exit **0**，`needsNewRows=false`，`steps=0`，warning“所有 requiredSides 已有 existing 行；无需新建实验行” |
| `--dry --commit` | exit **2**，`FATAL: --dry 与 --commit 互斥` |
| `--check-db` 且无 node_modules/config/.env | exit **2**，FATAL（缺 dotenv），fail-loud 不静默 |
| `parseArgs(['--commit',...])` | `commit=true, checkDb=true`（`--commit` 自动启用 DB 预检） |

### 2.3 DB 快照纯校验（`analyzeWithDbSnapshot` probe；不连 DB）

| 校验项 | 实测输出 |
|---|---|
| base 非 backtest（live） | `ok=false`，`基底不是 backtest 模式: live`；`commitPlan` 零 spawn，`存在校验错误，拒绝克隆` |
| base 策略包不符 | `ok=false`，`基底策略包 … ≠ 目标 …（同包约束）`；零 spawn |
| 计划实验名冲突（`m2mw-wtest-js-probe` 已存在） | `ok=false`，`计划实验名已存在（请换 --run-tag）: …`；零 spawn |
| existing 窗口不符 | `ok=false`，`existing.rustWarm 窗口 … ≠ 目标 …`（并报 pair config 不一致）；零 spawn |
| base 非时间窗通道（带 sourceExperimentId）改窗 | （单测 C 覆盖）`基底窗口不匹配且不是时间窗通道（无法用 tmp-mm-set-window 改窗）` |
| base / existing 正在 running | 单测 C 覆盖：`existing.js 正在运行（不可复用）` / `基底正在运行` |
| 全局 `runningBacktests` 非空 | **仅 warning**（`DB 存在 running/initializing backtest…`），plan.ok 仍 true；`--commit` 仍会克隆（见 N5） |
| base 窗口不匹配（时间窗通道） | warning + 为每个 step 生成 `tmp-mm-set-window.cjs <NEW_ID> <start> <end> <name> <desc>` postClone 步骤 |
| base 窗口已匹配 | 不生成 set-window 步骤 |

### 2.4 `--commit` 路径（mock `child_process.spawnSync` 于 require 前注入）

目的：在不触 DB/不真建行的前提下审计实际 spawn 参数与守卫。测试使用临时 manifest（window `wtest` 需 js+rustWarm，case `gcase` 需 js）与假 DB 快照（base backtest/stopped/completed，pack 匹配，窗口不匹配）：

- **normal-mixed**：`calls=4`，仅两工具：
  - `node scripts/clone-experiment.cjs --src <base> --name m2mw-wtest-js-probe --desc ...`
  - `node scripts/tmp-mm-set-window.cjs <NEW_ID> 2026-12-05T03:19:14Z 2026-12-07T00:00:00Z m2mw-wtest-js-probe ...`
  - 同款 rustWarm（`m2mw-wtest-rustwarm-probe`）；case `gcase` **零 spawn**，报 `case 目标不支持 --commit`；`created=2`、`gate2Complete=false`、`ok=false`（case error，保留原因）；无 `--mode/--no-gates/--executor/--reuse-wallet/--pack/--gmgn-prebuy`；无任何 delete/update 工具调用。
- **base-window-matches**：`calls=2`，仅两次 clone-experiment，无 set-window；`setWindow=null`。
- **clone-fail**：`calls=1`（仅 clone），无 set-window；`created=0`，错误 `clone 失败 rc=1`，pending 保持 `['js','rustWarm']`。
- **setwin-fail**：`calls=2`；`created=1`（记录新行 id），错误含 `set-window 失败 rc=9 ...（实验行 … 保留不删）`；无删除动作。
- **base-live / base-pack-mismatch / name-collision**：`calls=0`（零 spawn），拒绝克隆。
- **global-running-warn**：完成 4 次 spawn（仅 warning；见 N5）。

静态审计补充：
- `FORBIDDEN_CLONE_ARGS` 精确拦截 `--mode/--no-gates/--executor/--reuse-wallet/--pack/--gmgn-prebuy`；`clone-experiment.cjs` 自身参数解析用 `process.argv.indexOf('--'+k)`（不支持 `--mode=live` 等 `=` 形式），故不存在 `=` 形式绕过 `--mode` 的通道；`--mode` 缺省继承基底（base 已校验 backtest）。
- `commitPlan` 仅在 `t.kind==='window'` 且无 target error 时进入 spawn；`main()` 在 `--commit` 时强制 `checkDb=true` 且 `plan.ok=false` 时不调用 `commitPlan`；`verifyCreatedRows` 只读。
- `parseNewId` 只认行尾 `NEW_ID=<uuid>`；缺失则报错不继续 set-window。
- 工具源码无 `unlink/rm/delete/update` 实验行调用；无 live/virtual 启动命令；`TAG_RE` 限 runTag 字符集，避免命令注入（argv 数组传参不经 shell）。

### 2.5 克隆后只读校验（`verifyCreatedRows` + mock `dbManager`）

`good` → `ok=true errors=[] plan.ok=true`；以下篡改均被拒绝并明确“行保留不删”：
- `status=running` → `status=running ≠ stopped（新行应未启动）`
- `trading_mode=virtual` → `trading_mode=virtual ≠ backtest`
- 名称不符 → `name=other ≠ m2mw-wtest-js-t`
- 窗口不符 → `window=… ≠ …`
- `signals=1` / `trades=1` → `新行已有数据（signals=… trades=…）`
- 新行不在库 → `新行不在库`；行查询错误 → `读取新行失败: boom`；计数错误 → `计数失败: count boom`
- 校验未覆盖：platform / strategyId / 完整 config 与 base 一致性 / caseCollectionId（case 不 commit；window 无 case 字段）；见 N6/N8。

### 2.6 planner 边界风险（N 级，非阻塞）

- **N5**：全局 `runningBacktests` 只产生 warning，不阻止 `--commit` 克隆（只建 stopped 行，不启动；runbook §3.1/§3.2 要求人工复核/另用 DB 检查 exit 3）。建议 planner 对全局 running 至少 `--commit` 硬拒或明确开关。
- **N6**：`analyzeWithDbSnapshot` 只在 `existing` 之间（数量 >1）比对 config；**不比对 existing 与 base config**，也不校验 manifest `defaults.signalGateReal/initialBalance/pointTypes/versionGate` 与 base 实际值。probe 实测：仅 `existing.js` + rust pending 且 existing.js 多出 `fourmemeWs`、或 base `signalGateReal=false/initialBalance=50`、或 base pointTypes 自定义 → 均 `ok=true, errors=[]`。当前 manifest `wp` 三个 existing 同时在场（会互相比对），其余 window 目标全 pending（同一 base 克隆），故当前清单不触发；但“部分提交后补跑/手改 base”场景可能产出不同 config 的对拍对；下游 compare 会暴露语义差异，不会静默 PASS。建议扩展 pair 比对纳入 base 或 existing↔base。
- **N7**：错误文本重复（如 case 目标在 `errors` 出现两次、`verifyCreatedRows` 错误在 `plan.errors` 出现两条）；纯观感问题。
- **N8**：`verifyCreatedRows` 未核对 `platform` / `strategyId` / 完整 config 相等（仅 mode/status/name/window/零信号零成交）。
- **N12**：manifest 盘点信息独立核验受零 DB 约束；`wp`/perf2/30m 等 ID 在既有 docs/evidence 命中，但 `latest-w0..w4` base id（`18d16343`/`d0ceed92`/`45f62073`/`6b24be41`/`6fc54ef4`）与成员数 353/145 仅见于新 runbook/manifest（`6fc54ef4`/`afd3c34f`/`a8414632` 在既有台账有出处）；执行前必须 `--check-db`/182 复核。
- **N13**：`existing` 行未绑定 target commit sha；manifest versionGate 仅提示，planner 不强制「existing 行产自同一 target commit」（`wp` 复用的 perf2 行在同版本 v185/PT333/FP183/SPT8 下可用，但跨提交复用时需人工确认或用新 tag 新建）。

---

## 3. M2 多窗口 summarizer 独立核验

### 3.1 行为 probe（临时 exports/logs/spec；已清理）

| 场景 | 实测 |
|---|---|
| 正常配对（exact 仅随机 UUID/墙钟/observation 差异） | `PASS_DIAG_EQUAL`；exact `diffCount=17`、`volatileCount=17`、`semanticCount=0`、`complete=true`；diag `equal=true,diffCount=0`；完整性三条 0/0/0 + terminal completed（`completeness.ok=true`）；里程碑 `common=1,diffs=0`；`versions.match=true`（含 PT333/SPT8 等）；`statsMatch=true`、`metricsMatch=true`；`gate2Complete=false` |
| semantic 篡改（`signals[0].metadata.gateLayer.pass=true→false`） | `FAIL_SEMANTIC_DIFF`；`semanticGroups` 含 `$.signals[].metadata.gateLayer.pass | value-diff` |
| `--require-pass` | 通过场景 exit 0；semantic diff 场景 exit **1** |
| 日志含 `[ERROR]` / `落库失败` / `因子门异常` | 分别 `FAIL_COMPLETENESS`，对应计数 1，`completeness.ok=false` |
| terminal=failed | `FAIL_COMPLETENESS`，`terminalOk=false` |
| 缺失日志（spec 显式路径） | `INCOMPLETE`（errors 含 `js/rust 日志不存在`） |
| 缺失 exports（显式 spec） | `INCOMPLETE`（exact/diag 导出缺失 + 日志缺失 errors）；无 `--require-pass` 时 exit **0**（N10），`--require-pass` exit **1** |
| exact max-diffs=1（volatile diff 被截断） | `shown=1`、`complete=false` → **`FAIL_EXACT_NONVOLATILE`**（不会误判 PASS） |
| 预计算 compare：exact 截断 `shown=2/5` 全 volatile + diag equal | `FAIL_EXACT_NONVOLATILE`，`source=precomputed`，`complete=false`，`volatileCount=2`、`total=5` |
| 预计算 compare：exact 1 条 semantic + diag equal | `FAIL_EXACT_NONVOLATILE`（单测 E6 覆盖） |
| `--dry --out` | exit 0，**文件不写**；无 `--dry` 时写出 evidence JSON（`PASS_DIAG_EQUAL`、`gate2Complete=false`） |
| manifest 自动发现（`m2mw-wx-js/rustfrozen`） | `PASS_DIAG_EQUAL`，rust 导出选 `m2mw-wx-rustfrozen.json` |
| 非法参数（unknown / 无参数 / `--exact-max-diffs 0`） | exit **2** |
| 钩子 dry-run（`--spec ... --dry --json`，deny-hook） | `QA_HOOK_ARMED`、无 DENIED、零写零网络零 DB，输出完整 JSON（11245 B，`gate2Complete=false`） |

### 3.2 截断 stdout 修复实测

- real 实现（`process.exitCode`）：
  - summarizer `--spec <6000 runs 缺失输入> --dry --json`：输出 **11,298,076 B**，`JSON.parse` 成功，`runs.length=6000`，exit 0。
  - planner `--manifest <3000 targets> --json`：输出 **15,621,324 B**，`JSON.parse` 成功，`targets.length=3000`，exit 0。
- 篡改回 `process.exit(rc)`（临时副本）：summarizer 仅 8192 B、JSON `Unterminated string`；planner 仅 8192 B、JSON `Unterminated string`。修复有效且非偶然。

### 3.3 版本 / 完整性 / 归因口径细节（N 级）

- **N9**：`versions` 只抽取 `PT/FP/SPT/CF/AF/BPF` token，**未抽取/比对策略包版本（如 `trading-standard-v1 v185`）**；`metricsMatch` / `statsMatch` / `milestones.diffs` / `versions.match` 仅为观测/告警，不参与 verdict（runbook 要求人工核对）；Rust 回放日志硬编码 `narrativeBlocked=0 | memCacheHit=0 | earlyReplayHit=0`，若 JS 侧非 0 则 `metricsMatch=false`（不会误判 PASS，但需人工看）。`targetCommit` 仅透传，未校验导出物对应 commit。
- **N10**：summarizer 在 `FAIL_*`/`INCOMPLETE` 时默认仍 exit 0，只有 `--require-pass` 才 exit 1；runbook §3.4 的推荐命令未带 `--require-pass`，自动化/脚本调用有漏判风险，建议 runbook 示例加 `--require-pass` 或默认非零。
- `gate2Complete=false`：planner `buildPlanFromManifest`、`analyzeWithDbSnapshot`（clone plan）、`commitPlan`、`verifyCreatedRows` 全路径保持 false；summarizer `summarizeAll` 恒 false；probe 各模式验证一致。

---

## 4. 篡改反证（12 项，临时副本执行；原树未改）

在 `/private/tmp/qa-m2mw-tamper` 复制 planner/summarizer/compare/manifest/test 构成同构目录，基线单测 PASS；逐项篡改→运行单测/probe→恢复；全部完成并清理。

| # | 篡改 | 既有单测 | 独立 probe | 结论 |
|---|---|---|---|---|
| T1 | planner 绕过 case `--commit` 拒绝（`if (t.kind !== 'window')`→`if (t.kind === 'never')`） | **捕获**（rc=1，D 段断言失败） | — | 防住 |
| T2 | planner 放行 existing 窗口不符（windowMatches 分支置 false） | **捕获**（rc=1，C 段 r3） | — | 防住 |
| T3 | planner `gate2Complete: true` | **捕获**（rc=1，A 段） | — | 防住 |
| T4 | summarizer 把 semantic diff 全归为 volatile（`vol=true`） | **捕获**（rc=1，E2 段） | — | 防住 |
| T5 | summarizer 语义差异硬编码 `PASS_DIAG_EQUAL` | **捕获**（rc=1，E2 段） | — | 防住 |
| T6 | summarizer 去掉 `--dry` 禁写保护（`opts.out && !opts.dry`→`opts.out`） | 未捕获（rc=0） | **捕获**：`--dry --out` 文件被创建 | 实现正确；单测缺口（N11） |
| T7 | summarizer `process.exitCode=main()`→`process.exit(main())` | **捕获**（rc=1，E 段 CLI） | **捕获**：大输出仅 8192 B / JSON 截断（对比 11,298,076 B 完整） | 防住 |
| T8 | planner `process.exitCode=rc`→`process.exit(rc)` | 未捕获（rc=0） | **捕获**：大输出仅 8192 B / JSON 截断（对比 15,621,324 B 完整） | 实现正确；单测缺口（N11） |
| T9 | planner 去掉 `--dry`/`--commit` 互斥 guard | 未捕获（rc=0） | **捕获**：`parseArgs(['--dry','--commit'])` 不再抛错；CLI 继续走 DB 预检报 `Cannot find module 'dotenv'` rc2 | 实现正确；单测缺口（N11） |
| T10 | planner 去掉 `if (o.commit) o.checkDb = true` | 未捕获（rc=0） | **捕获**：`parseArgs(['--commit'])` 返回 `commit=true checkDb=false` | 实现正确；单测缺口（N11） |
| T11 | summarizer evidence `gate2Complete: true` | **捕获**（rc=1，E1 段） | — | 防住 |
| T12 | planner `--dry` 提升为 commit（去掉 dry-run 保护） | 未捕获（rc=0） | **捕获**：篡改后 `--dry --json` 走 DB 预检 rc2（原 rc0 mode=dry） | 实现正确；单测缺口（N11） |

> 还原后基线单测再次 PASS（rc=0）；未改动被测文件。

---

## 5. Manifest 与 M2 Runbook 审计

### 5.1 manifest 结构 / 窗口 / 盘点

- JSON 有效；`schemaVersion=1`；**13 targets**（11 window + 2 case）：`wp,w1,w2,w3,latest-w0..latest-w4,golden-dog-68,golden-dog-big,smoke-30m-a,smoke-30m-b`；id 唯一、UUID/窗口合法、无坏字段；`defaults`：`tradingMode=backtest`、`platform=both`、`strategyId=479f3109-41ac-4424-bb2b-5309c47ee88a`、`strategyPack=trading-standard-v1`、`packVersionAtInventory=v185`、`signalGateReal=true`、`initialBalance=100`、`versionGate` PT333/FP183/SPT8；`cloneTool/setWindowTool` 指向既有脚本（存在性已核）。
- `buildPlanFromManifest(dry)`：`ok=true`，`needsNewRows=12`，唯一 existing 完整目标 `wp`，case 目标 `golden-dog-68`/`golden-dog-big`，`gate2Complete=false`，`mode=dry`；w1 生成三条命名 `m2mw-w1-{js,rustwarm,rustfrozen}-<tag>` + set-window 步骤。
- 窗口核对：w1/w2/w3 与 `CLAUDE.md` 主测窗口逐字一致（`12-05T03:19:14Z~12-07T00:00:00Z` / `12-07T00:00~12-08T16:00` / `12-10T00:25:55~12-12T04:30`）；`wp` 12-23T00:00~12-24T04:40 与既有单窗报告一致；`latest-w0..w4` 为 12-20~12-22 / 12-18~12-20 / 12-16~12-18 / 12-14~12-16 / 12-12~12-14 各 48h（14:40Z 锚，w4 为 CLAUDE 构造位版本）；smoke-30m a/b 对应 12-23 00:00~00:30 / 12:40~13:10，与既有 30m 报告 ID 一致；`wp` existing/perf2/30m/首次报告 ID 均在既有 docs/evidence 出现（`23460660`、`2cc810e9`、`8d4167e9` 等）。
- 盘点时间点：runbook §1 标注 2026-12-25 04:30Z~04:40Z，manifest `generatedAt=2026-12-25`；182 主树 HEAD `3edb9f6e` 在仓库对象存在（commit，`07:02 +0800`），本地 main `75de9e10c` 存在且为 main 祖先；未发现编造既有实验状态的证据。**限制**：`latest-w0..w4` base id 与成员数仅见于新文档，零 DB 下无法独立核验（N12）。

### 5.2 M2 runbook 审计

- **不标 Gate 2**：标题“准备版”；§1.2/§5/§6 反复声明“不等于多窗口 Gate 2”“Gate 2 / M2-T9 full gate 仍未完成”；§6 验收清单 7 项全部 `- [ ]` 未勾；`gate2Complete=false` 写死（工具与 evidence 双重验证）。
- **红线**：不删实验行（“实验行永不删除”、清理只删生成物/cache/target/.env 副本/符号链接；旧 worktree 删除需用户确认；仅用户裁定后用 exp-cleanup 归档删除）；主树只读；版本闸门（HEAD ancestor + tracked clean + 树内打印 PT/FP/SPT + Rust constants 对齐 + 包版本人工核对）；frozen 只读缓存语义与 fail-loud；串行不并发跑多窗；禁止 live/virtual/web；清理与回滚章节齐全；无危险自动删除/覆盖指令。
- **已知边界**：exact=0 未达成（随机 UUID/墙钟/observation exact diff 必现，diagnostic 不得冒充 exact）；性能 ~3.1x 回放 / ~1.27x warm 装载、frozen 装载 14s（perf3 在途不依赖）；TPA active 未覆盖（实测 `144de10ad` 注册表仍无 `tpaCheck=active` 类型，默认生产运行仍跳过 TPA 门预载与钱包索引，与 runbook 一致；注：验证期间新合入的 `m2-tpa-active-e2e-verification.md` 交付了**参数化** TPA active E2E 与 3 个生产 TPA 修复，但无独立 QA、未做 182 大窗、M5 live TPA 未接线，不改变默认注册表与 M2 多窗边界；见 N15）；每 pointType/arm 完整 ReplayEngine 矩阵 + 真实 M1-T4+M3+M5 e2e 未做；m2-coverage-report 172/165 vs 187；金狗 case 需手工模板基底；历史窗口版本漂移；均如实写出。
- **命令路径存在性**：提取 114 条 `scripts/docs/src/test/config/rust/data` 路径引用核对；实际脚本/文档引用全部存在（如 `clone-experiment.cjs`、`tmp-mm-set-window.cjs`、`tmp-create-case-backtest.cjs`、`export-backtest-parity.cjs`、`compare.cjs`/`compare-backtest.cjs`、`check-m2/m5-coverage.cjs`、`sync-m3-tools-specsha.cjs`、`tmp-check-running-backtest.cjs`、`docs/live-acceptance-runbook.md`、`docs/rust-migration/specs/richer-web/web-server-core.md` 等）；未命中的仅为运行时/未跟踪/草案占位（`config/.env`、`data/tick-cache/backtest`、未跟踪 `config/strategy-packs/trading-standard-v1.json`、worktree 内无 `rust/target/debug`、`docs/m7-final-prep` 分支名、`scripts/rust-migration/182-preflight-check.sh` 明确标注为草案建议路径）及 README 中相对 crate 的路径片段。

---

## 6. M7 runbook / freeze checklist / README M7 小节审计

### 6.1 当前事实核对

| 核对项 | 结果 |
|---|---|
| Rust 入口 | Cargo 确认 3 个二进制：`richer-cli`（另有 bin 别名 `richer`）、`backfill-token-creates`（richer-collector）、`richer-web`。`rust/crates/richer-cli/src/lib.rs` 的 `usage()`/`status_json()` 仍列 `collector`、`web`，但 `run_cli` 无对应分派，落到 `Some(other) => 未知子命令 … 2`（**runbook §1.2/§1.4 描述仍准确**） |
| `richer-web` 默认 | 源码确认默认 host `127.0.0.1`、`WEB_PORT` 缺省 3000、`--repo-root` 缺省由 `env!("CARGO_MANIFEST_DIR")` 推导、支持 `--env-file/--repo-root/--host`（runbook 准确） |
| Gate 状态 | `gates/` 仅 `M0-approval.md`；`ledger.json.gates.M0=approved-2026-12-24`，M1–M6 in-progress/待用户审批，M7 未开始；README r7 同口径。**“仅 M0 approved、M1–M6 待批、M7 未开始”准确** |
| stop 顺序 | `AbstractEngine::stop` 源码顺序：eventWriter → senderResolver → collectors → 外盘 watcher；`CollectorRuntime::stop` 顺序 `stop_event_writer → stop_sender_resolver → stop_collectors`；与 runbook 一致 |
| 单写者锁 | `instance_lock.rs`：`${TMPDIR}/richer-js-exp-<expId>.lock`，argv 含实验 id、`/proc/<pid>/cmdline` 校验；runbook 描述准确（且明确单机 tmp 锁不防跨机） |
| 版本闸门 | 当前 main 实际 `PT=PT333 FP=FP183 SPT=SPT8`（node 实测），注册表无 `tpaCheck=active` 类型；runbook §2.2 断言值准确；包 v185 需人工 DB 核对（命令只断言 PT/FP/SPT） |
| 未迁移模块清单 | 与 `active-surface.md` + CLAUDE 口径一致：叙事引擎/Jev v1/gang/默认关服务/OPB/legacy preBuy/GMGN/叙事直调/newsMonitor/tmp-*；`src/portfolio/**` 明确“保留迁移”；**ObservationSignalService 冲突被 runbook 如实标出**（active-surface §2 行 45 仍写“叙事观察信号不迁”，冲突仍存在） |
| 危险/越权指令 | 无自动删除 JS 源码、无自动切 live、无自动删实验行；exp-cleanup `--commit` 仅用户裁定；live 需 Gate 审批 + `--approve-live`；182 禁 web；JS 阶段 C 重定向明确“须用户批准单独任务”；rollback 保留全部行/数据；无 `rm -rf` 危险命令（仅生成物/临时 target/env 副本/symlink 清理） |
| 命令路径 | 114 条路径引用核对：除运行时/未跟踪/草案占位外全部存在；`check-m2-coverage`/`check-m5-coverage` 本地实跑通过（见 §1.2）；**`sync-m3-tools-specsha --check` 当前 FAIL**（见 N1） |

### 6.2 runbook §6 事实差异清单（原 9 项 + 补充第 10 项；README 称“9 项”/“原 9 项 + 1 项补充”）当前状态

| # | 事项 | 当前状态（main `bd6a6142`） |
|---|---|---|
| 1 | M2 182 rerun + 性能优化 | **已解决（r7）并继续推进**：rerun+优化 `16507b52d`/`852d55303` + QA PASS（`qa-m2-182-rerun-perf-verification.md`，700 passed；4.14×）；**perf round2 `42fdd4768`/`51d1db6ef` + QA PASS**（`qa-m2-perf-round2-verification.md`，986 passed；warm 205.2s ~3.1× JS / frozen 206.6s / 装载 68.9s ~1.27× JS；诊断 diff=0）。runbook 正文仍写 4.17×/4.41× 与“perf3 在途未依赖”中旧数字——**过时项**。perf3 分支 `feat/m2-perf-round3` 仍指 `51d1db6ef`（0 commits ahead）。 |
| 2 | W4 web 共享 case_collection | **已解决**：QA PASS `c2c20e91a`（`qa-m6-w4-shared-case-collection-verification.md`；642 passed；N1–N6）；README/ledger r7 已更新。runbook 正文/checklist 仍写“缺独立 QA”——**过时项**。 |
| 3 | DIV-M5-B1-ORDER / DIV-M5-N7-SERVICEKEY | **已解决**：`divergence.json` 56 条 = 54 accepted-lead + 2 closed-lead（`DIV-M2-T9-KD-IDSCRIPT`、`DIV-M5-B1-ORDER`），**无 pending**；`DIV-M5-SIGNAL-001/002` 后续 accepted-lead（`8c99abec4`）。runbook 正文写 54 条/旧 README 写 pending——**过时项**（README r7 已更新为 56/无 pending）。 |
| 4 | QA 报告/文档计数 | **r7 已更新后再被后续提交刷新**：runbook 基线 648e7c56b 时 md 129 / qa 118 / json 4；r7（51d1db6ef）写 140 / 123 / 6；当前 main `bd6a6142` 磁盘 **md 149 / qa 127 / json 8**（本报告提交前；新增 m2mw runbook、m2-tpa-active-e2e 报告、M3 dryrun/GMGN 报告与 evidence、M6 DOM 报告 + QA、M4 N3/N4/N8 QA、M3 smokes QA 等；本报告提交后 qa/md 各 +1）。README 顶部“最后同步 51d1db6ef”也落后于 main——**待 PM r8 更新**。另发现 `gates/` 有 3 个 0 字节 qa md（`qa-m5-traders-live-verification.md`、`qa-m5-spec-review-traders-live.md`、`qa-m6-web-server-core-spec-review.md`，来自 recovery snapshot），计数包含它们（N14）。 |
| 5 | `m2-coverage-report.json` 172/165 vs 187 + 旧 gaps 文本 | **仍存在**：`m2Fixtures.count=172`、`m2T9Count=165`（当前 parent index **187**）；`remainingFullGateGaps` 仍写“IdKind/idScript full site recording not implemented…Standalone row-exact T5/T6/T7 fixtures not recorded”（实际已交付）；`complete=false`/`fullGateComplete=false`/`fullGateStatus=INCOMPLETE`；本地 `check-m2-coverage.cjs` 复跑报 187、diff=0、INCOMPLETE（与 runbook §6.5/checklist #9 描述一致）。注：新合入的 `m2-tpa-active-e2e-verification.md` 记 `m2_cli_prod` 新增 7 个 TPA E2E（1191 passed）；未在 182 大窗验证，TPA active 生产默认注册表仍 0 个 active 类型。 |
| 6 | M5 live slice 锚 `a0e2144d` | **仍存在**：`git merge-base --is-ancestor a0e2144d main` rc=1；commit 对象存在，但 `git show --stat a0e2144d` 报 `unable to read tree 8421fd58…`；main 内容由 `c9cda368b` recovery snapshot（是 main 祖先）带入；README r7 已承认仍未解决。 |
| 7 | collector/web 未分派 / migrationStage / engine.rs 注释 | **仍存在**：源码 `usage()/status_json()` 列 `collector`/`web`、`run_cli` 未分派；`status.migrationStage="M3-real-transport-write"`；`rust/crates/richer-cli/src/engine.rs:13` 仍写 “production signing is fail-loud unavailable”（实际已接 signer/trader）。 |
| 8 | active-surface §2 叙事观察信号冲突 | **仍存在**：`active-surface.md` 行 45（§2 默认不迁移）仍写“叙事观察信号不迁”；`rust/crates/richer-engine/src/support/observation.rs` 与 fixtures 已在范围内实现；runbook 已标注冲突，文档未同步。 |
| 9 | M4 N15/N-R1 | **已解决/留档**：`qa-m4-nr1-r2-verification.md` 最终 PASS（656 passed，N1–N4）；原 residuals 报告保留首验原文未改；N15/O1/O2/R1-N-2 已由 `c99bc5003` 修复；README 已补。**后续新增**：ANKR N3/N4/N8 fix `845ee3ac8` 已由 `qa-m4-ankr-n3n4-verification.md`（`ca195af69`/`64736a6c2`）独立复验 **PASS**（168 passed；N3/N4 闭合；B=0）——README r7 仍写“N3/N4/N8 复验在途”，**待 r8 更新**。 |
| 10 | 主树 debug 二进制过期 | **仍存在**：`/Users/nobody1/Codes/richer-js/rust/target/debug/richer-cli` mtime `12-25 07:53`，`status` 输出 `migrationStage="M2-batch2"`、note 仍写 T2-T7/T9 pending；不得用于验证/部署。 |

### 6.3 M7 文档相对当前 main 的过时项清单（供 PM r8；均因 82bee 写于 648e7c56b 之后有后续提交）

| 文档位置 | 文档表述（旧） | 当前 main 事实 |
|---|---|---|
| `m7-final-runbook.md` §0.2 / §1.1 / §1.2 `engine` 行（L20, L36, L47）、§2.4 L212、§2.4 说明 L238、§2.5 L267、§2.7 L296–298、§3.5 M5-01 L380；checklist §5.5 | “无 SIGINT/SIGTERM 优雅退出 / 仅靠 --max-runtime-ms / 冻结前强烈建议补齐 SIGINT” | **已实现并 QA PASS**：`b36cf27ed`/`a2aa0152a`（`richer-cli/src/signal.rs`、`m5_signal_graceful` 4、`m5_engine_cli` 22→26）；QA `qa-m5-sigint-graceful-verification.md`（`5a2175b8f`；clean 916/1 预存 fixture → 917/0/0；N1–N6）；Lead 接受 `DIV-M5-SIGNAL-001/002`（`8c99abec4`）。rollback §2.7“当前只能外部 kill”过时（应改为优先信号优雅停，保留第二信号强制退出注记）。 |
| `m7-final-runbook.md` §1.2 `backtest` 行 L46、§3.2 M2-05 L350；checklist §2/§8 | 性能 276.9s vs 66.4s（~4.17×）/ warm 239.8s vs 54.4s（~4.41×）；“perf round2 未交付/未 QA” | **perf round2 已合并并 QA PASS**：`42fdd4768`/`7253904cc`/`5cc3d6999`/`51d1db6ef`；QA `qa-m2-perf-round2-verification.md`（986 passed；N1–N10）；182 warm 装载 68.9s（~1.27× JS）/回放 205.2s（~3.1× JS）/frozen 装载 14.0s、回放 206.6s；诊断 diff=0；PT333/FP183/SPT8 / v185。perf round3 仍在途（分支 0 commits ahead）。 |
| `m7-final-runbook.md` L22/L38/L327/L394；checklist §2/§7 | W4 shared 缺独立 QA（README 仍 WIP） | **已解决**：`eab098c04`/`03f55ebc2`；QA `qa-m6-w4-shared-case-collection-verification.md`（`c2c20e91a`；642 passed；N1–N6）；README r7 已更新。 |
| `m7-final-runbook.md` L22/L395；checklist §5.4 | “真实 E2E 未做”（仅 loopback/假 transport） | **部分解决**：真实 `richer-web` 二进制 loopback E2E `485eea1d8`/`ad3e528be` + QA PASS `74abebee9`（`qa-m6-real-binary-smoke-verification.md`；196 passed；N-1..N-6）；**真实 Supabase/AVE/GMGN/apidance E2E 仍未做**（M6-02 仍需保留）。 |
| `m7-final-runbook.md` L396 M6-03；README M6 行“真实浏览器 DOM smoke 未做” | 浏览器 DOM 冒烟未针对 Rust web 执行 | **已交付并 QA PASS**（post-r7）：`e80f5d5cd`/`c5f6d5d70`（`m6-real-dom-smoke-report.md`；famous 14/14、signals fake 8/8、leg-lookup 6/6）→ QA `qa-m6-real-dom-smoke-verification.md`（`951aca0e5`/`0c2c85fa7`；PASS scope-limited；N-1..N-9）。仍缺真实数据集三支脚本/真实 DB。 |
| `m7-final-runbook.md` L19/L55/L360 M3-02 | “Rust 工具未做过真实 182 PostgREST/GMGN 冒烟；全部只在 loopback fake” | **已大部分解决（post-r7 含 QA）**：M3 182 只读 4 工具冒烟 `0ba2bd742`（`m3-182-readonly-smoke-report.md`；零写/0 B）；写库工具 dry-run/只读清单 `c84eb1f2b`/`75de9e10c`（5 路径与 JS 逐字节一致；零写；S1 `case-sync --list` 审计非零写未运行）；GMGN `wallet_stats` 只读冒烟 `006ca1769`/`b5d1110f6`/`128802318`（HTTP 200/code=0/单票；0 B 写）；三份交付已由 QA `qa-m3-182-smokes-verification.md`（`1ef39dc48`/`bd6a6142`）独立审阅 **PASS（范围限定；B=0 N=12；GMGN 代码/测试 + 3 报告审计；未重跑 182 真实网络；不构成 Gate 3）**。**真实 182 写库 `--commit`/`.single()`/GMGN 写路径仍未做**（M3-02 需收窄）。 |
| `m7-final-runbook.md` L19/L369 M4-01 | “Rust collector/engine 从未连过真实 ANKR WSS” | **部分解决**：182 真实 ANKR WSS 只读烟测 `50012fd65`/`d732a1434`（报告 `m4-182-ankr-readonly-smoke-report.md`；QA `192fe1aa8` PASS scope-limited；30s TLS+WS+订阅 ack；FM 1 / FL 201 logs；decode_failed 0；零 DB/RPC/写）；N3/N4/N8 fix `845ee3ac8` + QA `qa-m4-ankr-n3n4-verification.md` PASS（168 passed）；**真实 engine+DB+外网 shadow 对拍/外盘 watcher 真实 smoke 仍未做**（M4-01/M4-02 仍需保留，但“从未连过 WSS”表述过时）。 |
| `m7-final-runbook.md` §1.2 `backtest` 行 L46 / §3.2 M2-03 L348 / §0.2 L21；M2 runbook §5.3；README M2 行 | “TPA active 未验证 / 当前注册表无 tpaCheck=active” | **部分更新（post-r7，交付报告无独立 QA）**：`22487ec11`/`144de10ad` 交付 `m2-tpa-active-e2e-verification.md`（参数化开启 `tpaCheck:'active'` E2E 7 项 + JS oracle 49 cases；修复 3 个生产 TPA 缺陷：回测/实时 FA state 缺钱包字段、preload 多 chunk 累计错误等；`m2_cli_prod` 扩充；报告自述不构成完整 Gate 2）。**仍成立**：生产/实验默认注册表 29 类型 0 个 active（实测）；未在 182 真实大窗/DB 跑 TPA active；M5 live TPA（tick buffer 预载/ingest/裁剪）未接线；无独立 QA 报告；多窗对拍仍按默认注册表。 |
| `m7-final-runbook.md` X-02 L323；README r7 基线 51d1db6ef / 顶部同步时间 | README/ledger 停在 r6；事实基线 51d1db6ef | r7 已更新大部分（divergence 56、QA 123/文档 140 等），但 main 已到 `bd6a6142`，r7 未含 post-r7 提交（M3 dryrun/GMGN 冒烟 + QA、M6 DOM+QA、M2 m2mw prep、M4 N3N4N8 QA、M2 TPA active E2E）；README 顶部/表格仍写 51d1db6ef 与“DOM smoke 未做/N3N4N8 复验在途/真实 182 GMGN 冒烟未做/TPA active 未验证”——**待 PM r8**。 |
| `m7-final-runbook.md` X-04 L325；README r7“spec sha 漂移（r7 更新）” | specSha 漂移清单未含 tools；README r7 称 tools 24+wallet specSha 与当前一致 | **仍存在且扩大**：`sync-m3-tools-specsha.cjs --check` 当前 **FAIL（50 项，d38aaa86→9cbed7d5）**；原因是 `b5d1110f6` 追加 `docs/rust-migration/specs/tools/analysis-tools.md` 7 行未同步 fixture/index；checklist §1 #10“本轮·通过”仅对基线 648e7c56b 成立；**冻结前必须同步/重录**（N1）。其余 point-type/backtest/web/external/collector/traders 漂移按 README r7 仍待处理（本次未逐项重哈希）。注：`qa-m3-182-smokes-verification.md`（`bd6a6142`）未改 tools 报告/fixture 原文，不改变该漂移。 |
| `m7-final-runbook.md` L19 末尾 / L38 “无真实外网证据” | 全部无真实外网/仅 loopback | M4 ANKR WSS 只读 smoke 与 M3 GMGN HTTP 只读 smoke 已是 182 真实只读外网冒烟（范围限定）；real 链广播/真实 live/真实 DB 写库/真实 web 外网仍未做。 |
| `m7-final-runbook.md` §1.4 L115 / L30 | 主树 debug 二进制 07:53 过期 | **仍准确**（见 §6.2 #10）；需保留提醒。 |

M7 文档 **未发现** 已过时的“未实现/未做”之外的新增虚假声明；以上均为后续提交推进造成的时间差。

---

## 7. 发现分级

### B（阻塞）——无

未发现阻塞本范围（M2 多窗口准备资产 + M7 prep 文档审计）的 B 级缺陷。工具当前实现对默认 dry-run/写入边界/case 拒绝/克隆校验/汇总判定与截断 stdout 均正确；M7 文档无危险/越权指令。

### N（非阻塞 / 待 PM r8 或冻结前处理）

| ID | 级别 | 内容 | 处置建议 |
|---|---|---|---|
| N1 | 高（冻结前必办） | 当前 main `sync-m3-tools-specsha.cjs --check` FAIL（exit 1，50 项 d38aaa86→9cbed7d5，因 `b5d1110f6` 改 `analysis-tools.md` 未同步 fixture/index）；M7 checklist #10 与 README r7“tools specSha 一致”在当前树不再成立 | 冻结前重录/同步 tools fixtures+index（或回退 spec 追加并重录）；PM r8 更新 X-04 |
| N2 | 中（文档时间差） | M7 runbook/checklist/README M7 小节停旧：SIGINT、perf2、W4 QA、M6 E2E/DOM、M3/M4 182 冒烟、divergence/计数等（§6.3 全表） | PM r8/后续修订更新；按清单保留“范围限定/不构成 Gate”口径 |
| N3 | 中 | runbook §6 #5/#6/#7/#8/#10 仍未闭合（coverage 172/165 vs 187 与旧 gaps 文本；a0e2144d 非 main 祖先且树不可读；collector/web 未分派/status mStage/engine.rs 注释；active-surface §2 叙事观察冲突；debug 二进制过期） | 按 runbook X-02..X-07、M5/M6 项与用户裁定收口 |
| N4 | 低 | runbook §6 实为 10 个编号项（README 称“原 9 项 + 1 项补充”，表格行亦写“9 项”） | r8 统一表述 |
| N5 | 中 | planner 对全局 running/initializing backtest 仅 warning，`--commit` 仍克隆（仅建 stopped 行；runbook 要求人工确认/另跑 DB 检查 exit 3） | planner `--commit` 可考虑硬拒；或在 runbook/工具输出显著标红依赖人工 |
| N6 | 中 | planner 只在 existing 之间比对 config；不比对 existing↔base，也不校验 base 的 signalGateReal/initialBalance/pointTypes/versionGate 与 manifest defaults | 扩展 pair 校验（含 base，特别在存在 pending sides 时）；当前 manifest 不触发 |
| N7 | 低 | planner 错误重复（case 目标 / verifyCreatedRows 错误在 errors 数组重复出现） | 去重 |
| N8 | 低 | `verifyCreatedRows` 未校验 platform/strategyId/完整 config/caseCollectionId | 视需要补只读断言（clone 工具已写入，风险低） |
| N9 | 低 | summarizer 未提取/校验策略包版本（v185）；versions/metrics/stats/milestones 不参与 verdict（observability 告警）；Rust 日志硬编码 3 个计数；targetCommit 仅透传 | runbook 已要求人工核对；可考虑把包版本纳入 versions 归因并明确告警级别 |
| N10 | 中 | summarizer 默认在 FAIL/INCOMPLETE 时 exit 0（需 `--require-pass` 才 1）；runbook §3.4 示例未带 `--require-pass` | runbook 示例改为带 `--require-pass`（或脚本默认非零需显式放行） |
| N11 | 中 | 既有单测缺口：T6 dry-out 禁写、T8 planner 截断、T9 dry/commit 互斥、T10 commit→checkDb、T12 planner dry→commit 均未被单测捕获（实现正确，独立 probe 捕获） | 补持久化断言到 `_test_rust_parity_multiwindow_plan.cjs` |
| N12 | 低 | manifest 的 latest-w0..w4 base id/DB 状态/成员数无法本地零 DB 核验（时间点已标注；执行前依赖 --check-db/182） | 执行流程强制先 `--check-db`（runbook 已要求），并保留盘点证据 |
| N13 | 低 | existing wp 行未绑定 target commit sha/构建版本；复用跨提交依赖人工版本闸门 | manifest 记录 existing 行 commit/构建信息，或执行时新建行 |
| N14 | 低 | `gates/` 3 个 0 字节 qa md（recovery snapshot 带入）计入 QA 数；建议冻结归档时标注/清理（不删历史报告原文原则下由 PM 裁定） | PM r8 说明计数口径 |
| N15 | 中 | 验证期间新合入的 M2 TPA active 参数化 E2E（`22487ec11`/`144de10ad`）为**交付报告、无独立 QA**，且含 3 个生产 TPA 缺陷修复（回测/实时 FA wallet state、preload 累计）——超出本 QA 范围未验证；M7 runbook/README r7 仍写“TPA active 未验证”；M2 runbook §5.3 仍写未覆盖（默认注册表 0 个 active 类型仍成立；M5 live TPA 未接线；未做 182 大窗） | 按 QA 流程独立复验该提交；PM r8 按“参数化 E2E 已交付待 QA / 默认注册表与 182 仍无 TPA active”准确改写 M2-03（仍不构成 Gate 2） |

---

## 8. 诚实边界与未做事项

- 本次**未执行任何真实多窗回测、克隆、写库、182 查询、cargo 构建/测试、真实外网/DB/key**；planner `--commit`/`verifyCreatedRows`/DB 校验均通过本地静态审计 + mock/probe 验证，非真实 182 运行。
- M2 工具只做规划/汇总/克隆编排/只读校验/证据汇总；**未产出多窗对拍证据，不标 M2-T9/Gate 2**。`gate2Complete=false` 已在代码与输出中锁定，本报告不构成 Gate 2 完成。
- M7 文档仅准备：**未部署、未冻结 JS、未做 182 回滚演练/影子/canary**；不标 M7/Gate 7；Gate 状态保持“仅 M0 approved、M1–M6 待批、M7 未开始”。
- M7 文档审计以当前 main `bd6a6142` 为事实源；`cargo test --workspace` 的 1956 passed 等历史数字来自 checklist 自述，本次未重跑验证；M2 coverage/fixture/specSha 除实跑的 check-m2/m5 与 sync-m3-tools-specsha 外，其余 specSha 漂移引用 README r7 记录，未逐项重哈希；M3 182 smokes QA 报告引用其摘要（未独立重跑 182）。
- 测试期间 main 由 `128802318` 经 `0c2c85fa7`（M6 DOM QA 报告）→ `144de10ad`（M2 TPA active 参数化 E2E + 3 生产 TPA 修复；`22487ec11` 合入）→ `bd6a6142`（M3 182 smokes QA PASS 报告；`1ef39dc48` 合入）前进；本报告基于 `bd6a6142` 并复跑单测（目标工具文件全程未变），若后续 main 再前进，结论仍限定于上述提交内容（M2 多窗/M7 prep 目标提交未变）；TPA active E2E 报告与 M3 smokes QA 报告未由本报告独立复核（属其他 QA 范围，见 N15）。
- 本报告只提交到分支 `qa/m2-multiwindow-prep-m7-runbook`（仅新增本文件），未 push。

---

## 9. 复现命令摘要

```bash
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m2multi-m7 main   # 验证时最终为 bd6a6142
cd /private/tmp/qa-m2multi-m7
node --check scripts/rust-parity/plan-m2-multiwindow-parity.cjs
node --check scripts/rust-parity/summarize-m2-multiwindow-parity.cjs
node test/_test_rust_parity_multiwindow_plan.cjs
node test/_test_rust_parity_compare.cjs
node test/_test_rust_parity_compare_backtest.cjs
node scripts/rust-parity/check-m2-coverage.cjs --report /tmp/m2cov.json
node scripts/rust-parity/check-m5-coverage.cjs --report /tmp/m5cov.json
node scripts/rust-parity/sync-m3-tools-specsha.cjs --check   # 当前 main FAIL exit 1（N1）
node -e 'const R=require("./src/market-analysis/point-type-router.js"),FP=require("./src/market-analysis/factor-pre-buy-check.js"),S=require("./src/market-analysis/sell-point-type-router.js");console.log(R.POINT_TYPE_VERSION,FP.FACTOR_PREBUY_VERSION,S.SELL_POINT_TYPE_VERSION)'
git merge-base --is-ancestor a0e2144d main; echo $?   # 1（非祖先）
git show --stat a0e2144d | head                         # unable to read tree
/Users/nobody1/Codes/richer-js/rust/target/debug/richer-cli status   # migrationStage=M2-batch2（过期）
```

独立 probe / tamper 脚本为本地临时文件（not committed；已清理）：dry-run deny-hook、边界 manifest、mock spawn commit、mock DB verify、summarizer fixture/截断/预计算/发现、12 项 tamper（同构副本）。关键输出已摘录于 §2–§4。
