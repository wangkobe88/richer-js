# 每日策略闭环 · 运行手册（runbook）

本文件给出精确命令与硬闸门。执行前先读 `docs/链上量化交易方法论.md` 和主 `SKILL.md`。

## 0. 变量与配置

从 `plugins/strategy-loop/config.default.json` 读取默认值；若 `.claude/strategy-loop.json` 存在则逐键覆盖（浅合并即可，嵌套项按需合并）。常用变量：

- `HOST`（远程 182，默认 `ubuntu@43.153.196.182`）
- `KEY`（默认 `/Users/nobody1/Downloads/clawbot.pem`）
- `REMOTE_REPO`（默认 `/home/ubuntu/richer-js`）
- `WT`（默认 `REMOTE_REPO` 的兄弟目录 `/home/ubuntu/richer-js-loop`；配置可覆盖）
- `TEMPLATE_ID`（基线模板实验 id，配置 `baseline.templateExperimentId` 或 `--template`）
- `TICK_CACHE_PATH`（可选共享 tick 缓存目录，配置 `remote.tickCachePath`；软链到 WT/data/tick-cache 避免每轮重复建缓存与占盘）
- `RUN_ID`（默认 `loop-<UTC YYYYMMDD-HHMMZ>`）
- `LOCAL_RUN_DIR` = `strategy-loop-runs/<RUN_ID>`（本地；项目目录下进 git，保存每次迭代的中间数据与最终报告）
- `COMMIT` = 本地 `origin/main` 的完整 sha（预检确认本地 `HEAD == origin/main`）

所有 ssh 命令写死 `-i "$KEY" -o StrictHostKeyChecking=no -o ConnectTimeout=15 -o ServerAliveInterval=15`。macOS zsh 下不要把 ssh 选项放字符串变量再 `$S` 展开（不会分词）——直接写全或使用数组。

## 阶段 A：五窗基线

### A1. 本地计划与状态

```bash
mkdir -p strategy-loop-runs/<RUN_ID>
node plugins/strategy-loop/scripts/plan-windows.cjs --windows 5 --hours 48 --out strategy-loop-runs/<RUN_ID>/plan.json
node plugins/strategy-loop/scripts/run-state.cjs init --run-id <RUN_ID> --mode <mode> --plan strategy-loop-runs/<RUN_ID>/plan.json
```

`plan.json` 给出 `w0`（最新）…`w4`（最早）的 `start` / `end` ISO 时间（缺省锚=配置 `windows.anchor` 固定五窗，保证跨轮可比；只有要换新窗口时才显式传 `--anchor now` 或指定新 ISO，并在报告注明窗口变更）。若 `--dry-run`，到此打印计划并停止。

### A2. 182 隔离工作树与预检

```bash
ssh -i <KEY> -o StrictHostKeyChecking=no -o ConnectTimeout=15 <HOST> "
  set -e
  cd <REMOTE_REPO>
  git fetch origin main
  if [ ! -d <WT> ]; then git worktree add --detach <WT> <COMMIT>; fi
  cd <WT>
  if ! git diff --quiet || ! git diff --cached --quiet; then echo DIRTY_WORKTREE; git status --short; exit 1; fi
  git checkout --detach <COMMIT>
  test \"\$(git rev-parse HEAD)\" = \"<COMMIT>\"
  test -e node_modules || ln -s <REMOTE_REPO>/node_modules node_modules
  test -e config/.env || cp <REMOTE_REPO>/config/.env config/.env
  if [ -n "<TICK_CACHE_PATH>" ] && [ -d "<TICK_CACHE_PATH>" ] && [ ! -e data/tick-cache ]; then mkdir -p data; ln -s "<TICK_CACHE_PATH>" data/tick-cache; fi
  mkdir -p logs
  echo WT_READY \$(git rev-parse --short HEAD)
"
```

注意：如果工作树已有已跟踪改动，先检查是否是并行会话的未提交内容，**不得 checkout -- 强丢**；停止并让用户处理。若工作树被旧跑批占用，等结束或换配置的新 WT。

**Rust 工具默认（2026-12-25）**：本 runbook 的回测跑批与只读工具入口默认走 `richer-cli`（Rust）。工作树首次跑前建议预构建一次：
`source ~/.cargo/env && cargo build --manifest-path rust/Cargo.toml --release --offline --locked -p richer-cli --bin richer-cli`（产物 `rust/target/release/richer-cli`；也可 `RICHER_CLI_BIN=<path>` 指定）。runner/工具缺失或源码更新时会自动离线构建（可能耗时数分钟，失败 fail-loud 不静默回退）；需回退 JS 时显式传 `--engine=js` / `ENGINE=js`（runner）或 `--engine=js` / `RICHER_TOOL_ENGINE=js`（工具）。完整工具映射与未切清单见插件 README 与 `docs/rust-migration/gates/agent-team-rust-tools-switch-report.md`。

预检（读取基线模板、版本、是否有 backtest 在跑）：

```bash
ssh ... "cd <WT> && LOOP_HEAD=\$(git rev-parse --short HEAD) node plugins/strategy-loop/scripts/inspect-baseline.cjs --template <TEMPLATE_ID>"
```

硬断言：
- `runningBacktests` 为空；
- `template.trading_mode === 'backtest'`，模板 `backtest.startTime/endTime` 存在且不是 source/case 通道（`tmp-mm-set-window.cjs` 会再断言）；
- 记录 `versions.pointType`（如 `PT278`）、`versions.factorPrebuy`（如 `FP140`）、`versions.sellPointType`（如 `SPT6`）、`pack.name` / `pack.version`（期望主包版本串 `v${pack.version}`）；
- 有效激活类型 `template.effectiveActiveTypes` 应包含配置 `baseline.expectedActivation`（若配置了）；如不一致，先核对配置或显式传 `--point-types`（不得默认硬闯）。
- 把结果写入 `state.baseline.versions`、`state.baseline.pack`、`state.baseline.template`。

### A3. 克隆 5 条实验并写入窗口

对 `w0`…`w4` 逐条：

```bash
# 1) 克隆模板（保留当前策略包与配置；若配置 baseline.pointTypes 非空则追加 --point-types <列表>）
ssh ... "cd <WT> && node scripts/clone-experiment.cjs --src <TEMPLATE_ID> --name <RUN_ID>-<wkey> --desc 'daily strategy loop <RUN_ID> <wkey>' [--point-types <list>]"
# 从输出解析 NEW_ID=<uuid>

# 2) 写入窗口（只能在从未跑过的克隆行上执行；脚本写前/写后都有断言）
ssh ... "cd <WT> && node scripts/tmp-mm-set-window.cjs <NEW_ID> <startISO> <endISO> <RUN_ID>-<wkey> 'daily strategy loop <RUN_ID> <wkey>'"
# 必须看到 SET_WINDOW_OK
```

把 `{w0: id, ...}` 写入 `state.baseline.expIds`。若在某一步失败，中断并记录 state；已建但未跑的 stopped 空行保留（不要删）。

### A4. 跑五窗回测（182 后台）

```bash
ssh ... "cd <WT> && setsid nohup env EXPECT_FP=<FP> MAX_CONCURRENT=<n> FROZEN_MODE=<mode> \
  node scripts/run-backtests-parallel.cjs <COMMIT> <RUN_ID> <timeoutSec> <PT> v<packVersion> <id0> <id1> <id2> <id3> <id4> \
  > logs/run-parallel-<RUN_ID>.out 2>&1 < /dev/null &"
```

- **引擎**：默认 `ENGINE=rust`（spawn `[<richer-cli>, backtest, -e <id>, --force]`）；done 文件/summary 追加 `ENGINE=rust`，并记录二进制路径/sha256/HEAD。回退 JS 传 `--engine=js` 或 `ENGINE=js`；Rust 二进制/构建失败直接 fail-loud（不会自动切 JS）。`RICHER_CLI_BIN` 优先，其次 `WT/rust/target/release/richer-cli`，缺失/过期自动离线构建。
- `MAX_CONCURRENT` 取配置 `baseline.runner.maxConcurrent`（缺省 **2**；182 为 4 vCPU / 15GB，上限 **3**，严禁更高）；frozen 任务只读可并发，同 scope 首个 warm 仍由 planner 串行。
- 写缓冲已加信号更新并发帽（8）+ 瞬断退避重试（`BacktestWriteBuffer`，2026-12-20 回测并发化 A）——这是并发 2 的前提；若运行日志有 `[ERROR]` / `WRITE_FAIL` 仍按闸门判失败，不得忽略。

等待期间可多次短轮询（每次 2~3 分钟，打印进度，避免远端静默超时）：

```bash
ssh ... "cd <WT> && tail -n 12 logs/run-parallel-<RUN_ID>-summary.txt 2>/dev/null || true; \
  grep -q 'PARALLEL_DONE' logs/run-parallel-<RUN_ID>-summary.txt 2>/dev/null && echo DONE || echo RUNNING"
```

跑完后逐条读 `logs/run-parallel-<RUN_ID>-<id>-done.txt`，硬断言：
- `RC=0`、`ERROR=0 WRITE_FAIL=0 GATE_EXC=0`；
- 日志有「收益统计已写入」；
- 引擎横幅 / done 文件含期望 `<PT>` 与 `v<packVersion>`；
- 若任一项不满足 → 记 state 失败并停止，**不得**进入分析与落定。

### A5. 基线分析

```bash
ssh ... "cd <WT> && mkdir -p strategy-loop-runs/<RUN_ID> && \
  node plugins/strategy-loop/scripts/analyze-windows.cjs all \
    --ids <id0>,<id1>,<id2>,<id3>,<id4> --keys w0,w1,w2,w3,w4 \
    --config plugins/strategy-loop/config.default.json \
    --out strategy-loop-runs/<RUN_ID>/analysis.json"
ssh ... "cat <WT>/strategy-loop-runs/<RUN_ID>/analysis.json" > strategy-loop-runs/<RUN_ID>/analysis.json
node plugins/strategy-loop/scripts/run-state.cjs set --state strategy-loop-runs/<RUN_ID>/state.json \
  --key analysis --value-json '{"file":"strategy-loop-runs/<RUN_ID>/analysis.json"}'
```

检查输出：`baseline.overall`、`perWindow`、`byType`、`weakPointTypes`、`funnel`、`factorScan`。确认每个实验 `funnel[].reconcile.mismatchTokens === 0`、`officialErrors === 0`、`unmatchedBuyTrades === 0`、`unmatchedRounds === 0`（任一非 0 要停下来核对口径）。

**近窗核心优先（2026-12-21 用户强调）**：改善近窗（w0 最高优先/w1）的胜率、ROI 与交易次数是迭代核心，远窗（w2~w4）只作稳健性背景且允许一定程度折损；`weakPointTypes[*].recent` / `recentWeak` 标出近期（缺省 w0/w1）弱的类型；`factorScan.perType[*].candidates[*].recent` 是近期 DROP/KEEP/baseline/ΔROI，候选 `score` 已对 `recent.deltaRoiPt` 加权 ×2。筛选候选时近期窗口是主判据，旧窗仅作稳健性背景；可用 `--recent-keys w0,w1` 显式指定。

### A6. 金狗漏买扫描（双入口之一）

对配置 `run.goldenDog.scanWindows` 中的每个窗口（缺省 `w0,w1`；`all` 表示五个窗口）——**用该窗基线实验 id 走 `--exp` 模式**（`--window` 模式不读实验信号与实验级激活表，会用整包全部买腿重放，把未激活新类型腿误报成 D4，且分不出 A/B/C）：

```bash
ssh ... "cd <WT> && node scripts/golden-dog-miss/run.mjs --exp <baseline.expIds[wkey]> \
  --pack <pack.name> --min-gain <minGain> --exclude-cat <excludeCat> --deep"
```
（`run.mjs` 默认转调 `richer-cli golden-dog-miss`；回退 JS 用 `--engine=js` 或 `RICHER_TOOL_ENGINE=js`。`build-token-profiles.cjs` 补 profile 默认转调 `richer-cli build-token-profiles`，输出协议行与 daily `parse.js` 同文。）

输出目录会打印 `== 输出 == <WT>/scripts/golden-dog-miss/data/<ts>/`；把 `golden-dogs.json` 与 `report.md` 拉回 `strategy-loop-runs/<RUN_ID>/golden-dog-<wkey>/`：

```bash
ssh ... "cat <OUT_DIR>/golden-dogs.json" > strategy-loop-runs/<RUN_ID>/golden-dog-<wkey>/golden-dogs.json
ssh ... "cat <OUT_DIR>/report.md" > strategy-loop-runs/<RUN_ID>/golden-dog-<wkey>/report.md
```

分析：统计各窗 B / C / D（尤其 D4）数量与拒因（primary / sole），列出误伤好票名单；结合当前策略判断是“该买没买”还是合理过滤。

**金狗详细原因 + 新形态（必交，v0.2.2 起）**——在 182 工作树只读运行两条扫描并拉回：

```bash
ssh ... "cd <WT> && node plugins/strategy-loop/scripts/golden-block-scan.cjs \
  --golden scripts/golden-dog-miss/data/<ts>/golden-dogs.json --exp <基线expId> --window-key <wkey> \
  --out strategy-loop-runs/<RUN_ID>/golden-block-<wkey>.json"
ssh ... "cd <WT> && node plugins/strategy-loop/scripts/golden-shape-scan.cjs \
  --golden scripts/golden-dog-miss/data/<ts>/golden-dogs.json --out strategy-loop-runs/<RUN_ID>/golden-shapes-<wkey>.json"
```

- `golden-block-scan.cjs`：逐只金狗逐信号 blockedGates（arm/label/因子实际值/sole/primary）+ 按臂聚合（金狗被拦数 vs 普通代币数/画像）+ 条件表达式需读 `factor-pre-buy-check.js` / `point-type-router.js` 核对；用于逐臂「能不能去掉 / 能不能豁免」评估（不得仅凭个案）。
- `golden-shape-scan.cjs`：每只金狗前 60 秒 ticks 指标 + 1m/5m K 线 + 形态分型 + 中文趋势描述；用于归纳新形态（D3 零信号金狗也须描述）。
- 产物落 `<RUN_DIR>/findings/golden-dog.json`（新增 `goldenDogBlockDetails` / `blockingArmAssessments` / `shapeProfiles` / `newShapes`）与 `<RUN_DIR>/golden-dog-deep-dive.md`。

- ⚠ D4 深挖重放使用策略包全部买腿（含实验级激活表未启用的类型）；必须核对 `should_buy_type` 在基线有效激活类型内，未激活类型腿的 D4 不算真漏买。
- ⚠ 若输出出现「深挖失败」/`replayError`/残留 `D3_OR_D4` 桶（典型为 fetch failed），该窗结果不完整：必须单票重试（`--only <addr>`）或重跑该窗，不得把未决桶当 D3/D4 统计。

## 阶段 B：实现候选改动

前提：已完成机制审查，收到用户批准（interactive）或处于 auto 模式；本地仓库已跟踪文件干净、HEAD == origin/main。

### B1. 改动落点

- **门臂 / policy（`gate_arm` / `policy_change`）**：
  - 先查是否已有同义臂；优先复用现有 FA 键，在 `src/market-analysis/factor-pre-buy-check.js` 增补臂定义（按现有风格：条件、null/缺失语义、`FACTOR_PREBUY_VERSION` bump 及注释），在 `src/market-analysis/point-type-router.js` 对应类型 `policy.factorCheckArmActivate` 末尾追加臂名并 bump `POINT_TYPE_VERSION`。
  - 不碰主包买腿 / 触发判据；不把过滤写进触发腿。
- **判据调整（`criterion_change`）**：
  - 改 `point-type-router.js` 类型判据（bump PT），并同步主包对应买腿 condition（部署脚本/包内腿），**两层同文**；检查 age 子句与 FA preFilter 并集；跑 `_test_point_type_router` / `_test_reentry_leg` 等相关单测。
- **卖腿配置（`sell_leg_config`）**：按位置 id 末位追加、确认窗 / 冷却 / 硬出口规则；先检查与现有腿的优先级互动。
- **新 pointType / 新 FA 键**：`auto` 模式默认不允许自动落定（`decide.cjs` 会 hold）；需用户明确批准并走完整开发、单测、白名单与 A/B。
- 遵守 `CLAUDE.md` 的所有机制红线（未知因子 fail-fast、无 Date.now、FA 因子表字面量禁止对象展开、新键登记白名单、零 DB 零网络单测等）。

### B2. 单测与提交

- 跑相关单测（至少改到的模块对应测试文件；零 DB 零网络；单测串行跑）。cleanup phase 2（2026-12-25）起：旧 JS 单测归档 `legacy/js/test/`（冻结 oracle，推荐切 `legacy-js-final-20261225` tag 运行；`test-runner.cjs --legacy` 可扫归档）；`test/` 仅保留 Rust parity/切换 + Agent Team 核心测试（清单 `test/README.md`）；默认 Rust 测试 `npm test` = `cargo test --manifest-path rust/Cargo.toml --workspace --offline`。
- 检查 `git diff` 只含本提案改动；不要夹带无关文件。
- 提交并推送（interactive 已在方案阶段确认；auto 由模式授权）：

```bash
git add <改动文件...> && git commit -m "strategy-loop(<RUN_ID>): <一句话方案>" && git push
```

提交后记录 `CANDIDATE_COMMIT=$(git rev-parse HEAD)` 放入 state。若 push 失败，停止并报告，不要用未推送提交跑远程。

## 阶段 C：五窗 A/B 验证

### C1. 生成对照 / 实验臂实验

原则：**两臂同提交、同窗口、同模板激活表，除唯一变量外全部一致**。

- 若候选改动改变了代码 / 注册表 / 因子门版本：对照臂与实验臂都必须从 `CANDIDATE_COMMIT` 建实验（不能拿旧提交的基线当对照）。
- 若只是策略库包部署且代码提交不变：可用基线实验作对照；如不确定，一律在新提交上各跑 5 条对照 + 5 条实验（更贵但更稳）。
- 实验臂通过临时策略包 / 实验级 policy / 注册表修改体现**唯一**变量；若引擎只支持代码改动，则把开关放在实验配置或临时包中，或用现有 `deploy-factor-generation-pack.cjs` 生成对拍包。避免在同一实验里叠两个变量。
- 实验命名：`loop-<RUN_ID>-ctl-w*` 与 `loop-<RUN_ID>-trt-w*`；清除旧窗口残留，核对有效激活表。

在 182 新提交工作树（`git checkout --detach <CANDIDATE_COMMIT>` + HEAD/版本断言）中为两臂各建 5 条并写入五窗。

**合并单批跑（并行化效率要求，2026-12-20 起）**：同一 `CANDIDATE_COMMIT` 下的对照臂（同提交同基线配置只需 5 条，可在本轮所有提案间共用）与各处理臂的全部实验 id 合成**一次** `run-backtests-parallel.cjs` 调用（`FROZEN_MODE=all`，`MAX_CONCURRENT=<baseline.runner.maxConcurrent>` 缺省 2，标签用本轮标签如 `<RUN_ID>ab`，超时秒按任务数放大）。不要按提案/按臂拆成多次 runner 调用——闸门③会互相阻塞排队，并发槽位空转。跑完按每个 done 文件逐条做完整性断言（日志按实验 id 区分），再分臂跑 `analyze-windows.cjs summary`。

### C2. 汇总与对比

分别对对照组与实验组运行：

```bash
ssh ... "cd <WT> && node plugins/strategy-loop/scripts/analyze-windows.cjs summary \
  --ids <ctl0>,<ctl1>,<ctl2>,<ctl3>,<ctl4> --keys w0,w1,w2,w3,w4 \
  --out strategy-loop-runs/<RUN_ID>/ctl-summary.json"
ssh ... "cd <WT> && node plugins/strategy-loop/scripts/analyze-windows.cjs summary \
  --ids <trt0>,<trt1>,<trt2>,<trt3>,<trt4> --keys w0,w1,w2,w3,w4 \
  --out strategy-loop-runs/<RUN_ID>/trt-summary.json"
```

把两份 JSON 拉回本地；构造 `integrity.json`（两组合并检查）：

```json
{"errorCount":0,"writeFailCount":0,"gateExceptionCount":0,"buySignalUnmatched":0}
```

本地：

```bash
node plugins/strategy-loop/scripts/compare-ab.cjs \
  --control strategy-loop-runs/<RUN_ID>/ctl-summary.json \
  --treatment strategy-loop-runs/<RUN_ID>/trt-summary.json \
  --integrity strategy-loop-runs/<RUN_ID>/integrity.json \
  --out strategy-loop-runs/<RUN_ID>/ab.json
```

检查 `ab.json`：`recent`（近期窗口聚合——主表头）、`overall`、`windows`、`volumeDropPct`、`top5Miss`、`bigWinnerMiss`、`graduationMiss`（代理，如能从卖腿确认毕业误伤则覆盖）。`recent.deltaRoiPt <= 0` 或 `recent.maxWindowRoiDropPt` 超线（缺省 1.5pt）时标记 `recent_window_regression`，报告须明确提示；`compare-ab.cjs` 可用 `--recent-keys w0,w1` 覆盖。把 `proposal.ab` 写成 `ab.json` 内容并存入 state / 提案文件。

## 阶段 D：决策与落定

### D1. 决策

- `interactive`：向用户用 ROI / 胜率为主列展示对照 vs 实验（含逐窗、缩量、top5 误伤），用 `AskUserQuestion` 确认落定 / 否决 / 保留观察。
- `auto`：写 proposal JSON（至少 `type`, `mechanism`, `ab`）然后：

```bash
node plugins/strategy-loop/scripts/decide.cjs \
  --proposal strategy-loop-runs/<RUN_ID>/proposal.json \
  --config <merged-config.json> > strategy-loop-runs/<RUN_ID>/decision.json
# 退出码：0=land，10=reject，11=hold_for_user；保留输出 JSON
```

`hold_for_user` 只写报告，不落定；`reject` 记录理由并确保候选改动不生效（若改了代码，提交回退或保持臂未激活/未部署，并在报告注明）。

**近窗核心优先闸门**（`decide.cjs` 内置）：近窗主护栏 `recent.deltaRoiPt ≥ minRecentDeltaRoiPt`（缺省 1）、`recentWindowKeys` 内 ROI 改善数 ≥ `minRecentWindowsImproved`（缺省 2）、近期单窗回落 ≤ `maxRecentWindowRoiDropPt`（缺省 1.5pt），任一不达标 `reject`；近窗强允许远窗弱，但远窗须过“不要太差”护栏：单远窗 ROI 回落 ≤ `maxFarWindowRoiDropPt`（缺省 6pt）且远窗平均 ΔROI ≥ `minFarWindowAvgDeltaRoiPt`（缺省 −4pt），超线 `reject`。报告须列 `recent` 聚合（n/交易次数、胜率、ROI）与近期逐窗，先于 overall；远窗回落作为风险披露。

### D2. 落定清单（仅 decision=land 或用户批准）

1. **台账**：在 `docs/交易策略改进与Case台账.md` 追加 T 编号条目（先查现有最大编号；格式按 7.4 模板）；若涉及作弊 / 买点 / 金狗 case 同步对应台账（CD / BP / JG / LAT）。更新 `docs/当前最优买卖策略.md` 快照。
2. **版本 / 部署**：
   - 代码 / 注册表改动已 commit+push；在 182 主树（或按部署流程隔离树）确认主树干净与 HEAD 包含本次提交、版本打印断言；
   - 若涉及策略包：先 dry-run：
     ```bash
     ssh ... "cd <WT> && node scripts/deploy-trading-strategy.cjs"
     ```
     检查 dry-run 关键输出 / validatePack 通过，再 `--commit`；记录部署版本。不得盲部署。
   - 若配置 `autoDecision.autoDeployStrategyPack=false` 或用户未批准部署 → 只留代码/台账并报告未部署。
3. **实盘重启**：默认不自动重启。除非配置 `autoDecision.autoRestartLive=true` 且用户明确授权；否则报告「实盘进程重启后生效（当前进程仍载旧版本）」。
4. **记忆 / 文档**：必要时更新 auto-memory 的长期纪律/基线 id；不要把实验数字写进 CLAUDE.md。提交并推送文档 / 代码（若 `autoPush=false` 则只提交本地并报告）。
5. **实验保留**：所有实验行保留；禁止删除有数据实验。需要清理时走清单-归档-删除-回读四步且必须用户裁定。
6. 更新 state：`landing = {commit, pushed, deployed, packVersion, ledgerFiles, liveRestartRequired, liveRestarted}`。

## 阶段 E：报告与收尾（`loop-lead` 团队 Lead）

Lead 先读取 `state.json` 与全部 run 产物，写 `<RUN_DIR>/lead/status.json`（进展/缺失/阻塞/nextDispatches/goalMetrics/bottleneck/decisionsNeeded），再生成 `strategy-loop-runs/<RUN_ID>/report.md` 与 `improvement-points.md`（内容按主 SKILL.md 第 8 节）。迭代目标：每个 pointType 胜率/ROI 兼顾交易次数；w0 优先（目标 >10%，理想 20%）；未达目标须给瓶颈证据或继续迭代计划。把核心表格贴回用户回复：

- 五窗基线（胜率 / ROI 为主）；
- weakPointTypes 与金狗漏买摘要；
- 提案机制与静态依据；
- A/B 逐窗与总体、完整性；
- 决策结果与下一步。

## Agent Team 交接补充（v0.2.0；v0.2.6 起 Lead + 迭代归档；v0.2.13 起自治交互）

交接文件形状与提案状态机见 `agent-contracts.md`；本节点只列新增操作命令。

### Agent 间交互与自治 A/B 循环（v0.2.13，2026-12-20 用户要求）

```bash
# 1) Lead 初始化
mkdir -p "$RUN_DIR/team"
node plugins/strategy-loop/scripts/team-bus.cjs init --run-dir "$RUN_DIR"
node plugins/strategy-loop/scripts/team-loop.cjs init --run-dir "$RUN_DIR" --run-id "$RUN_ID" --mode interactive
# 2) Lead 消息交互（同会话也可用原生 ListAgents/SendMessage，双通道留痕）
node plugins/strategy-loop/scripts/team-bus.cjs send --run-dir "$RUN_DIR" --from loop-lead --to loop-pointtype-analyst \
  --type task_assign --subject "分析 <type>" --payload-file <task.json>
node plugins/strategy-loop/scripts/team-bus.cjs inbox --run-dir "$RUN_DIR" --agent loop-lead --json
node plugins/strategy-loop/scripts/team-bus.cjs wait --run-dir "$RUN_DIR" --agent loop-lead --timeout-sec 300 --json
# 3) Lead 每次醒来按 nextActions 派发，持续迭代到收敛
node plugins/strategy-loop/scripts/team-loop.cjs tick --run-dir "$RUN_DIR"
node plugins/strategy-loop/scripts/team-loop.cjs backlog --run-dir "$RUN_DIR" --proposal-id P-xxx --note "留待下轮"
node plugins/strategy-loop/scripts/team-loop.cjs new-round --run-dir "$RUN_DIR" --note "下一轮：..."
node plugins/strategy-loop/scripts/team-loop.cjs set-bottleneck --run-dir "$RUN_DIR" --evidence "..."
node plugins/strategy-loop/scripts/team-loop.cjs set-final --run-dir "$RUN_DIR" --conclusion "最终结论..."
node plugins/strategy-loop/scripts/team-loop.cjs converged --run-dir "$RUN_DIR"   # exit 0=已收敛
# 4) Lead -> loop-ab-executor（实现+单测+推提案分支+派发 runner 跑五窗 A/B）
# 4a) Lead 每轮回测方案规划（跨互斥 pointType 同改法合并 combo / 同类型独立 / 共享对照）
node plugins/strategy-loop/scripts/ab-plan.cjs plan --run-dir "$RUN_DIR" --base-commit <base-arms-sha>
# 4b) Lead -> loop-ab-executor（实现+单测+推提案分支+派发 runner 跑五窗 A/B）
node plugins/strategy-loop/scripts/team-bus.cjs send --run-dir "$RUN_DIR" --from loop-lead --to loop-ab-executor \
  --type implement_request --subject "A/B <groupId/proposalId>" --payload-file <implement-request.json>
# 5) executor -> loop-backtest-runner -> ab_result -> Lead/skeptic -> post_ab -> 下一轮/落定
```

- **A/B 主路径（Agent 自主）**：`skeptic_passed` 且 `autoApproveForAb=true` → Lead 自动 `proposal-store transition --to user_approved` → `implement_request` 给 `loop-ab-executor` → executor 隔离 worktree/分支 `loop/<RUN_ID>/<proposalId>` 实现/单测/commit/推提案分支（`branchPushedForExperiment:true`）→ `ab_request` 给 `loop-backtest-runner` → 五窗 A/B → `ab/<proposalId>.json` + `ab_result` → `ab_done` → `review_request` 给 `loop-onchain-skeptic`（post_ab）→ `approve_land`/`revise`/`reject` → 下一轮或最终结论。
- **权限边界**：仅 `loop-ab-executor` 可在隔离提案分支执行 git 写（add/commit/push 提案分支）；**任何 agent 不得改 main/合并/推 main/部署主包/操作实盘**；主会话按 Boss 批准执行最终合并/部署/实盘变更。
- **消息类型**：`task_assign/status/proposal_ready/proposal_update/review_request/review_result/ab_request/ab_result/implement_request/implement_result/rework_request/question/answer/blocker/escalation/decision/final_conclusion/converge/note`；详见 `agent-contracts.md`。
- **收敛**：`team-loop.json` 的 `convergence.converged=true`（全提案终态 / 记录瓶颈 / 达 maxIterations / set-final）后 Lead 写最终报告并通知 main/Boss。

### 团队 Lead 进展扫描（每阶段完成/异常时派发 `loop-lead`）

```text
brief: RUN_DIR=<abs strategy-loop-runs/<RUN_ID>>; runId=<RUN_ID>; 任务=扫描进展并协调；读 state/findings/review/skeptic/proposals/ab/improvement-points；输出 <RUN_DIR>/lead/status.json（含 nextDispatches[] / goalMetrics / bottleneck / decisionsNeeded）；必要时直接唤起所需 loop-* agent，否则把派发列表交主会话。
```
- Lead 的 `nextDispatches[]` 是主会话下一步派发的依据（优先级 high 先执行）。
- w0 ROI 未达 10%（理想 20%）且无瓶颈证据时，Lead 必须要求继续迭代（新候选/补证/卖侧/宏观/金狗新形态），不得直接收尾。
- 每次迭代的中间数据与最终报告都归档在 `strategy-loop-runs/<RUN_ID>/`（进 git）；远程 `logs/` 只放临时输出。

### Track A2 误伤/放宽/拆门审计（v0.2.15）

```bash
# 读 RUN_DIR/audit/audit-*.jsonl(.gz)，按 pointType×门臂输出被拦信号/sole-multi/逐窗/ret300/max600/高误伤样例
node plugins/strategy-loop/scripts/gate-injury-scan.cjs \
  --audit-dir "$RUN_DIR/audit" --out "$RUN_DIR/findings/gate-injury.json" --max-examples 50
# 单类型：--type <pointType> --out "$RUN_DIR/findings/gate-injury-<type>.json"
```

- 产物喂 `loop-pointtype-injury-analyst` 写 `findings/pointtype-injury-<type>.json`（逐门逐因子 verdict + 放宽/拆门/豁免候选）；与 A1 收紧候选一起由 Lead 送 skeptic + 全局五窗 A/B。
- Track B 金狗召回见 `flow-golden-dog-recall.md`：`golden-dog-recall-proposals.json` 两类候选（`new_point_type` / `existing_gate_remove_or_relax`），必须进全信号池静态 + 全局 A/B。

### 提案管理（本地，零 DB 零网络）

```bash
# 建立提案（status=proposed）
node plugins/strategy-loop/scripts/proposal-store.cjs create \
  --dir strategy-loop-runs/<RUN_ID>/proposals --input <proposal-input.json>
# pre_ab skeptic 裁决（approve_for_ab → skeptic_passed；reject/revise → skeptic_rejected）
node plugins/strategy-loop/scripts/proposal-store.cjs set-skeptic \
  --file strategy-loop-runs/<RUN_ID>/proposals/<id>.json \
  --verdict-file strategy-loop-runs/<RUN_ID>/skeptic/<id>.json --stage pre_ab
# 用户批准 / 实现完成 / A/B 完成 状态推进（patch 可内联 JSON 或 --patch-file）
node plugins/strategy-loop/scripts/proposal-store.cjs transition --file <p.json> --to user_approved
node plugins/strategy-loop/scripts/proposal-store.cjs transition --file <p.json> --to implemented --patch-file <package.json>
# post_ab 终审（approve_land / revise / reject）
node plugins/strategy-loop/scripts/proposal-store.cjs set-skeptic --file <p.json> \
  --verdict-file strategy-loop-runs/<RUN_ID>/skeptic/<id>-post.json --stage post_ab
```

### 分支代码包（实现阶段）

- 从 `main` 拉独立 worktree/分支 `loop/<RUN_ID>/<proposalId>`（主工作区保持干净）：

```bash
git worktree add -b loop/<RUN_ID>/<proposalId> ../richer-js-proposal-<proposalId> main
# 在提案 worktree 内实现最小单变量改动 + 零 DB 零网络单测，提交（不 push）
git -C ../richer-js-proposal-<proposalId> add <files...>
git -C ../richer-js-proposal-<proposalId> commit -m "strategy-loop(<RUN_ID>): <proposalId> <一句话>"
git -C ../richer-js-proposal-<proposalId> rev-parse HEAD   # → package.commit
```

- `package.json` 写入 `{baseBranch:'main', branch, commit, files, diffStat, unitTests, notPushed:true, summary}` 后 `transition --to implemented`。
- **审批前不 push、不合并、不部署**。用户批准后：`git checkout main` → 合并分支 → `git push`（若 main 有并行提交冲突，停下让用户处理，不自动 rebase 丢改动）。
- 被否决提案的分支保留或由用户决定清理；不得由 agent 删除。

### 卖侧诊断（`loop-sell-analyst` 在 182 只读跑）

```bash
ssh ... "cd <WT> && node plugins/strategy-loop/scripts/analyze-sell.cjs \
  --ids <id0>,<id1>,<id2>,<id3>,<id4> --keys w0,w1,w2,w3,w4 \
  --out strategy-loop-runs/<RUN_ID>/sell-analysis.json"
ssh ... "cat <WT>/strategy-loop-runs/<RUN_ID>/sell-analysis.json" > strategy-loop-runs/<RUN_ID>/sell-analysis.json
```

### 实验 Case 分析与解决（`loop-case-analyst`，182 只读；v0.2.20）

任务类型 `experiment_case_analysis`（用户 `--case-url` / `--case`，或 Lead 指派）。对每个 Case 在 182 工作树只读运行 `case-inspect.cjs`，把数据包拉回本地供分析：

```bash
# 单 Case（signals 页 URL；也支持 --case <expId>:<token> 或 --exp <expId> --token <addr[,addr2]>）
ssh ... "cd <WT> && node plugins/strategy-loop/scripts/case-inspect.cjs \
  --url 'http://localhost:3010/experiment/<expId>/signals#token=<addr>' \
  --out strategy-loop-runs/<RUN_ID>/cases/case-<token>.inspect.json"
ssh ... "cat <WT>/strategy-loop-runs/<RUN_ID>/cases/case-<token>.inspect.json" > strategy-loop-runs/<RUN_ID>/cases/case-<token>.inspect.json
# 批量（多 Case）：--out-dir strategy-loop-runs/<RUN_ID>/cases/；需要逐 tick 深挖时加 --ticks-out <file|dir>
```

- 数据包含：实验配置/策略包腿条件、全部 signals（含被拒信号的门链/因子实际值）、trades（买入/卖出记录+近似回合）、前期 ticks（`earlyTicks`，默认 120）、1m/5m K 线（长生命周期票必看）、流动性阶段、参与结构（钱包/金额分档/等额簇/区块捆绑）、信号前后价格与 MFE/MAE。
- 无信号/「为什么没买」：对照 `strategyPack.buyLegs.condition`、实验 `config.pointTypes.active`、`logs/experiment-<id>.log` 触发/冷却/配额日志；必要时 182 `node scripts/backtest-token-case.cjs --src <基底> --token <addr> --commit` 等单票回放（隔离树）。
- 产出：`cases/case-<token>.inspect.json`、`findings/case-<token>.json`、`findings/case-analysis.json`、`findings/case-analysis.md`；向 `loop-lead` 发 `proposal_ready`/`status`；候选经 Lead 走 skeptic pre_ab → ab-plan → 五窗 A/B → post_ab → 落定。
- **两项必答问题（v0.2.23）**：每个 Case 必答 ①`participationAssessment`（是否应该参与本代币交易：`tokenNature` 流动性提供/自然形成/结合 + `providerProfile{capitalStrength,pumpIntent,cheatingFlavor}` + `heat`/`preferenceFit`【热门强庄 vs 砸盘冷门】+ `verdict: participate|avoid|conditional` + `experimentAction` 对照实际）；②`pricePointAssessment`（应参与时：`betterEntry`/`betterExit` 更便宜买点与更高卖点**基于什么事前可算规则** `rules[]` + `observedBetter` 事后参照【只衡量空间、严禁当规则】+ verdict）；规则不得用买后/卖后信息或观察键，需新因子走因子体系能力评估，改进走既有候选链路。
- 必须支付的成本（单票噪声/正常止损/滑点税/大盘同跌/正确拦截等）写 `noChangeReasons[]` **不改**；只有系统性（近窗 w0/w1 优先 + 全池重复出现）+ 机制可解释 + 火帧可得 + 误伤反证才立项；禁止个案加门/改判据。
- **因子体系能力评估与新因子创建（v0.2.21）**：分析前先查现有因子全集（零 DB，本地/182 均可）：
  ```bash
  node -e "const FA=require('./src/services/FourMemeFactorAggregator');const k=[...new FA({}).getFactorKeys()].sort();console.log(k.length);console.log(k.join('\n'))"
  # 逐语义查源码/门臂/注册表
  grep -n "<关键词>" src/services/FourMemeFactorAggregator.js src/market-analysis/factor-pre-buy-check.js src/market-analysis/point-type-router.js
  ```
  能复用现有键/现有键原子组合→优先复用；不能→候选 `type:'new_factor_code'` + `direction:'new_factor'` + 完整 `newFactorSpec`（字段见 `agent-contracts.md`「新因子创建发起契约」）并在 `newFactorRequests[]` 登记，向 Lead 发 `proposal_ready`。实现由 `loop-ab-executor` 在隔离提案分支完成：FA 键（`_buildFactorMap` 普通键禁对象展开 / `getFactorKeys()` 自动收键 / `FactorBuilder` 快照透传与 null 语义 / 无 `Date.now`）+ 门臂/policy（门控简单原则）+ `test/_test_fourmeme_fa_factors.cjs` `ADDED_KEYS` 白名单 + 零 DB 单测 + `_test_fa_factor_map_hot_path` + FP/PT 版本 bump；`autoDecision.allowNewFactorCode=false` → 新因子不自动落定，需 Boss 裁定。

### 阶段 F：实盘运维（`loop-live-ops`，默认只读）

```bash
ssh ... "cd <WT> && node plugins/strategy-loop/scripts/live-status.cjs \
  --out strategy-loop-runs/<RUN_ID>/live-status.json"
ssh ... "cat <WT>/strategy-loop-runs/<RUN_ID>/live-status.json" > strategy-loop-runs/<RUN_ID>/live-ops/live-status-<ts>.json
```

- 快照只读：进程锁（/tmp `richer-js-exp-*.lock` + pid/cwd）、DB live 行与策略包版本、日志尾部 ERROR/最新日志时刻、在跑回测、alerts（error/warn/info）。
- 处置建议写进 `live-ops/<ts>.json`（`requiresUserApproval:true`, `executed:false`）。
- 只有用户在 main 会话明确批准具体动作（部署版本 / 重启 <id> / 停止旧实盘并启动 <newId>）后，主会话才把批准范围写入 brief 让 `loop-live-ops` 执行，并逐动作记 `live-ops/executions.jsonl`；执行后立即重跑快照复查。
- 实盘只能 `node main.js start-experiment -e <id>` 启动；同一时间仅一个实盘实验；旧实盘停进程 + 置 stopped 留行；不删除任何实验行；不自动 kill 未确认进程。

### 改进点最终结论台账（`improvement-points.json` / `.md`）

- 主会话把本轮所有改进点写入 `<RUN_DIR>/improvement-points.json`（字段见 `agent-contracts.md`「改进点闭环与最终结论台账」）；每条必须有业务判断、数据支持、验证结果、最终结论，不能停在分析 agent 报告里。
- 需要实验验证的改进点：先由分析角色审核 + 全信号静态审计，再 `loop-onchain-skeptic` pre_ab；通过的按阶段 B 在独立分支实现（代码 + 零 DB 零网络单测），推候选分支供 182 工作树 checkout（main 不动、不合并、不部署）后按阶段 C 跑五窗 A/B（对照可为本轮五窗基线，需记录代码/版本差异），post_ab 终审；结果回填 `validation.engineAB` 与 `finalConclusion`。
- 收尾由 `loop-lead` 生成 `improvement-points.md` 表（业务理解 / 数据支持 / 验证结果 / 最终结论），并同步 `docs/strategy-loop-backlog.md`。

## 不可做清单（违反即停）

- 本地跑重查询 / 回测 / 全表聚合；182 以外跑部署或写库。
- 不跑完整性三条 / 买信号未匹配 / FIFO 对账就落定。
- 用静态候选数字当预期收益；用买后 / 卖后信息进因子或门。
- 一次实验叠多个变量；触发腿与判据不同文；老触发 + 新判据。
- 遇实现困难擅自改策略定义；加兜底掩盖问题。
- 删除有数据的实验行；改历史 ticks；跳过 DDL 先于代码。
- 未授权操作实盘 / 自动重启实盘；在测试阶段开真实交易；未经用户在 main 会话明确批准即让 `loop-live-ops` 执行部署/重启/停止/切换。
- auto 模式绕开 `decide.cjs` 结果自行落定。
- 除 `loop-ab-executor` 在其隔离提案 worktree/分支外，任何 agent 执行 git 写操作；任何 agent 改 main/合并/推 main/部署主包/操作实盘；skeptic 未 `approve_for_ab` 就实现、未 `approve_land` 就落定（用户显式 override 且写 `overrideReason` 除外）；用户/Boss 批准前合并 main 或部署。
- 把市场截面观察键、买后/卖后信息写成策略条件；让 `loop-market-regime-analyst` 产策略候选。
- 忽略近期窗口优先：用旧窗收益掩盖 w0/w1 退化，或在 A/B 主表头/候选排序中不列近期窗口证据。
