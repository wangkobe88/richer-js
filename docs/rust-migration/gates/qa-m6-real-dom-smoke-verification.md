# QA 独立验证报告：M6 真实浏览器 DOM 冒烟（`richer-web`）

- **验证人**：rm-qa（独立验证）
- **日期**：2026-12-25
- **验证对象**：main 合并提交 `c5f6d5d700f9e43a508c5de2348d61d2b2f7482a`（`feat(rust-web-smoke): real Chrome DOM smoke against Rust web (famous tooltip 14/14, signals fake 8/8, leg-lookup 6/6; 0 production changes)`；父提交 `75de9e10ca6499713eecc5d2e59b119b8fa5b7e4` + 交付分支 `e80f5d5cd1254903974c2f990305d527569080a5` / `feat/m6-real-dom-smoke`）
- **范围限定**：**仅验证**「真实本机 Chrome headless/CDP 真实 DOM + 真实 Rust `richer-web` 二进制」的零真实外网/零真实 DB/零真实 key 冒烟脚本、证据与文档声明（famous tooltip 14/14、signals fake PostgREST 8/8、leg-lookup fixture 6/6、纯 Node stub 62/62）。**不构成 M6 Gate 6 完成**；不覆盖真实 DB/真实外网/真实全量实验数据集/完整业务 smoke；`tmp-signals-window-ticks-smoke.cjs`、`tmp-signals-trade-focus-smoke.cjs`、真实策略包 `leg-lookup` 数据集运行未做。
- **隔离方式**：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m6-dom c5f6d5d70`；全部构建/测试/probe 在 `/private/tmp/qa-m6-dom` 执行；未改 main、未 push、未触碰 Desktop 仓库；零真实外网/DB/key；cargo 全程 `--offline`；报告分支 `qa/m6-real-dom-smoke` 基于 `c5f6d5d70`，仅提交本报告。
- **环境**：Darwin 24.1.0（arm64，8 核 / 8 GB）；Node `v23.4.0`；Chrome `159.0.8154.113`（`/Applications/Google Chrome.app`）；`rustc 1.100.1` / `cargo 1.100.1`。预热 CDN 缓存 profile：`/tmp/rj-cdp/prof-famousgrp-1798131586225`（49 MB，含 chart.js 4.4.0 / date-fns adapter / financial / annotation / tailwind 缓存条目）；本次每次运行复制为新 profile（`/private/tmp/qa-m6-profiles/run-*`），未修改原缓存。纯 Node stub 依赖 `/private/tmp/qa-w5-deps/node_modules`（`NODE_PATH`）。验证开始时 3010 已由用户既有 `node src/web-server.js`（PID 44955，12-24 23:14 启动）监听，全程未动、未新增占用。

---

## 0. 结论摘要

**结论：PASS（范围限定：真实 Chrome DOM 冒烟脚本/证据；不构成 Gate 6）**

`c5f6d5d70`（`e80f5d5cd` 合入）仅改 8 个文件：新增共享夹具 + 2 个新冒烟脚本 + 改 2 个既有测试脚本 + 报告/spec/README；**0 Rust 生产代码改动、0 Cargo/Cargo.lock 改动、0 新 crate、0 既有 QA 报告改动**。默认模式回归（famous 13/13）与既有断言口径保持。真实 Rust 二进制 + 真实 Chrome DOM 冒烟独立复现 **14/14、8/8、6/6**，纯 Node stub **62/62**，`cargo test -p richer-web --offline` **196 passed / 0 failed / 0 ignored**（29 targets）。独立编写 2 个外部 probe（名单/模板静态精确对拍 14/14；自定义 fixture 经真实 Rust→loopback fake PostgREST→API 链路 12/12）全部通过；5 项 tamper 反证均被脚本捕获（恢复后工作树干净）。未发现阻塞性缺陷（B=0）；若干断言粒度/措辞细项记为 N（不阻塞）。

| 维度 | 结论 | 一句话证据 |
|---|---|---|
| 范围 / 真实性 / 无生产改动 | **PASS** | `git diff 75de9e10c c5f6d5d70 --name-status` 仅 8 个 scripts/docs 文件；`rust/`、`src/`、`Cargo*`、既有 `qa-*` 均空 diff；c5f = merge(75de, e80f) |
| 默认行为回归 | **PASS** | famous 默认内置静态服务模式 `--profile-dir … --no-external-net`：**13/13**（无 H0）；leg-lookup diff 仅 `CHROME_PROFILE_DIR`/`NO_EXTERNAL_NET` + 进程组清理，断言未改 |
| 真实 Chrome + Rust binary 冒烟 | **PASS** | famous Rust **14/14**；signals fake PostgREST smoke **8/8**；leg-lookup fixture **6/6**；观测到真实 headless Chrome（带 `--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1`、独立 profile）与真实 `richer-web --repo-root <tmp> --host 127.0.0.1` |
| 证据真实性（canvas/位图/API） | **PASS** | 8 份 JSON + 8 张 canvas PNG（1206×410 / 1222×296 / 1222×336）；悬停前后 `bitmap` 变化、`boxDiff` 99.69%~99.94%；浮框 JSON 含唯一「分组: …」行；P4 12/12 点、P6 预期 404=2、P7 全部请求带 service key |
| 纯 Node stub / 语法 / cargo 测试 | **PASS** | five-layer **62/62**；sell-gate **54 通过 / 4 既有失败**（非本次改动引入，R1/R2/S10/S14d）；`node --check` 5/5 OK；cargo **196/0/0** |
| 独立 probe | **PASS** | 名单/模板/静态精确对拍 **14/14**（51 址集合、全 51 behavior deep equal、taxonomy、profiles、5 个模板/JS 字节一致）；fake PostgREST→Rust 链路 **12/12**（自定义实验名/2 信号/1 成交/5 ticks、全部请求自定义 service key） |
| tamper 反证 | **PASS** | 5/5 被捕获：Rust service key 篡改→P7 FAIL（badAuth 10/10）；fixture 实验名+0 ticks→超时失败；2 ticks+改名→P2 FAIL（同时暴露 P4 弱断言，N-1）；Rust roster version 17→H0 FAIL；leg 信号 id 改 `buy_9_9`→R4 失败 |
| 清理 / 零外网 / 无真实 key | **PASS** | loopback 端口随机（Rust/fake 127.0.0.1:0、CDP 97xx/98xx）；3010 未被本任务触碰；密钥均为 `*-not-real`；测后无 `richer-web`/测试 Chrome/临时 repo-root/监听端口残留 |
| 诚实边界 / 文档准确 | **PASS（附 N）** | 报告未标 Gate 6、如实列未做项（window-ticks/trade-focus/真实 pack leg-lookup 数据集、干净 CI 需 CDN 缓存）；细项措辞/断言粒度见 §5 N |

---

## 1. 环境、基线与环境依赖核对

```bash
git -C /Users/nobody1/Codes/richer-js show e80f5d5cd --stat
# 8 files changed, 722 insertions(+), 28 deletions(-)
#  M docs/rust-migration/README.md
#  A docs/rust-migration/gates/m6-real-dom-smoke-report.md
#  M docs/rust-migration/specs/richer-web/real-binary-e2e-smoke.md
#  A scripts/lib/rust-web-dom-fixture.cjs
#  M scripts/tmp-famous-group-tooltip-realdom.cjs
#  M scripts/tmp-signals-leg-lookup-realdom.cjs
#  A scripts/tmp-signals-rust-fake-smoke.cjs
#  A scripts/tmp-signals-rust-leg-lookup-fixture.cjs

git -C /Users/nobody1/Codes/richer-js diff --name-only 75de9e10c c5f6d5d70
# 同上 8 个文件；与 e80f5d5cd 的改动集完全相同
git -C /Users/nobody1/Codes/richer-js diff --name-only 75de9e10c c5f6d5d70 | grep -E '^(rust/|src/|Cargo|package)' || echo NONE   # NONE
git -C /Users/nobody1/Codes/richer-js diff --name-only 75de9e10c c5f6d5d70 | grep -E '^docs/rust-migration/gates/qa-' || echo NONE  # NONE
```

- Chrome：`Google Chrome 159.0.8154.113`；Node `v23.4.0`（内置 `fetch`/`WebSocket`，无 Playwright/Puppeteer、无新增 npm 依赖）。
- 缓存 profile 核对：`find /tmp/rj-cdp/prof-famousgrp-1798131586225/Default/Cache/Cache_Data …` 缓存索引含 `chart.js@4.4.0`、`chartjs-adapter-date-fns@3.0.0`、`chartjs-chart-financial@0.2.1`、`chartjs-plugin-annotation@3.0.1`、`tailwindcss`；复制为新 profile 运行后保持原缓存不属于本任务修改。
- 仓库名册核对：`config/rosters/famous-copy-wallets.json` = version **18** / wallets **51** / behavior 51 条（partial 12、holder 7、swing 12、scalper 10、unknown 10）；`famous-wallet-profiles.json` profiles **51**；taxonomy label：scalper=极短收割、swing=中短波段、unknown=样本不足。

### 1.1 范围与真实性静态核对

- **默认模式保持**：`tmp-famous-group-tooltip-realdom.cjs` 不传 `--rust-bin/--base-url` 时走原内置模板/静态本地 HTTP 服务；`/api/*` 页面 fetch 桩原样保留；H0 仅在 Rust/外部 URL 模式执行。`tmp-signals-leg-lookup-realdom.cjs` diff 仅：`CHROME_PROFILE_DIR`/`NO_EXTERNAL_NET==='1'` 两个开关 + Chrome 改为独立进程组并整组 SIGKILL；断言/口径逐字未改。
- **只连 loopback / 零外网**：新/改脚本外部 URL 仅 `http://127.0.0.1:*`；`startFakePostgrest` 监听 `127.0.0.1:0`；`startRustWeb` 以 `--host 127.0.0.1` + env `WEB_PORT=0`、`SUPABASE_URL=http://127.0.0.1:<fake|9>`、`config/default.json` 的 `ave.apiUrl` 改 `http://127.0.0.1:9`；`ENV_CLEAR_KEYS` 清理 `SUPABASE_* / WEB_PORT / API_TOKEN / ENCRYPTION_KEY / ALLOWED_ORIGINS / LOG_LEVEL / WEB_BASE_URL / AVE_API_KEY / ANKR_WS_URL / GMGN_* / TELEGRAM_BOT_TOKEN`；Chrome 在传 `--no-external-net` 时带 `--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1 --disable-background-networking`（本次所有运行均显式传该开关并观测到进程参数）。fake key 均为明显合成值 `dom-smoke-fake-*-not-real` / `dom-smoke-dummy-*` / probe 自定义 `probe-*-XYZ`。
- **不占 3010**：Rust `WEB_PORT=0` 系统分配临时端口；fake PostgREST `127.0.0.1:0`；Chrome CDP 9700–9899/9800–9949 随机口；实测运行期间监听仅为 127.0.0.1 临时端口，3010 始终是既有 PID 44955 未变。
- **真实 Rust 链路**：fake-smoke 不注入页面 fetch 桩（代码无 `Page.addScriptToEvaluateOnNewDocument`）；页面 `/api/*` 经 Rust 生产 `PostgrestCurlDb`（系统 `curl -K`）到 loopback fake PostgREST；实测 fake 收到 `experiments/strategy_signals/trades/wss_price_ticks/cheat_detection/gmgn_wallet_profiles` 查询，全部带 `apikey` + `Authorization: Bearer <key>`（篡改 key 时 10/10 请求被 P7 判 badAuth）。famous 脚本按 spec 保持页面 `/api/*` 桩，Rust `/api/rosters/famous-wallets` 由 H0 直接 GET 核对（独立 probe 另做了精确深比对）。
- **清理**：`startRustWeb.stop()` SIGKILL + 删临时 repo-root + `waitExited`；Chrome 独立进程组 `kill(-pid, SIGKILL)`；fake `close()`。实测每次运行后均无 `richer-web`/测试 Chrome/`richer-web-dom-*` 临时目录/97xx-99xx 监听残留。

---

## 2. 实际运行结果（独立复现）

所有命令在 `/private/tmp/qa-m6-dom` 执行；Rust 二进制由本 worktree 离线构建到 `/private/tmp/qa-m6-target/debug/richer-web`。

### 2.1 `cargo test -p richer-web --offline`（29 targets）

```bash
source "$HOME/.cargo/env"
cd /private/tmp/qa-m6-dom
CARGO_TARGET_DIR=/private/tmp/qa-m6-target cargo test --manifest-path rust/Cargo.toml -p richer-web --offline
```

- 结果：**196 passed / 0 failed / 0 ignored**（29 条 `test result:` 求和；无 failed/ignored；`w_e2e_binary` 9 passed）；exit 0。与报告声明一致。

### 2.2 语法检查 + 纯 Node stub

```bash
node --check scripts/lib/rust-web-dom-fixture.cjs \
  && node --check scripts/tmp-famous-group-tooltip-realdom.cjs \
  && node --check scripts/tmp-signals-leg-lookup-realdom.cjs \
  && node --check scripts/tmp-signals-rust-fake-smoke.cjs \
  && node --check scripts/tmp-signals-rust-leg-lookup-fixture.cjs      # 5/5 OK

NODE_PATH=/private/tmp/qa-w5-deps/node_modules node scripts/tmp-signals-five-layer-smoke.cjs
# ✅ 四层展示冒烟：62 通过 / 0 失败（exit 0）

NODE_PATH=/private/tmp/qa-w5-deps/node_modules node scripts/tmp-signals-sell-gate-smoke.cjs
# ❌ 卖信号链路三层展示冒烟：54 通过 / 4 失败（exit 1）
# 失败：R1（仍断言 SPT7 七档，当前 main 为 SPT8）、R2（loader 连带）、S10（旧 SPT1 行）、S14d（sell_8_1 旧腿位，T440 拆分后移位）
```

- 核实：`scripts/tmp-signals-sell-gate-smoke.cjs` 未被本提交改动（`git diff --name-only` 不含）；当前 `src/market-analysis/sell-point-type-router.js` `SELL_POINT_TYPE_VERSION = 'SPT8'`；4 失败为既有脚本过期断言，非 Rust 引入。与报告陈述一致。

### 2.3 famous 浮框真实 DOM 冒烟（真实 Rust 二进制）

```bash
FB_SHOT_DIR=/private/tmp/qa-m6-shots/famous-rust \
node scripts/tmp-famous-group-tooltip-realdom.cjs \
  --rust-bin /private/tmp/qa-m6-target/debug/richer-web \
  --profile-dir /private/tmp/qa-m6-profiles/run-famous-rust --no-external-net
```

- **14/14 全绿（exit 0）**：H0 + S1/S2/S3/S4/S3b/S5 + 信号页异常检 + T1/T2/T3/T3b/T4 + ticks 页异常检。
- 观测到真实进程：`richer-web --repo-root …/T/richer-web-dom-* --env-file …/test.env --host 127.0.0.1` 与 headless Chrome `--remote-debugging-port=9864 --user-data-dir=/private/tmp/qa-m6-profiles/run-famous-rust … --host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1 --disable-background-networking`。
- 证据：`FB_SHOT_DIR` 产出 8 份 JSON + 8 张 canvas PNG（1206×410 气泡图 / 1222×296、1222×336 K 线）；全部 `away.opacity=0`、`on.opacity=1`、`painted=true`（`away.bitmap != on.bitmap`）、`boxDiff` 范围 **0.99692–0.99944（99.7%–99.9%）**；示例 S3 JSON：`lines` 含 `⭐Famous 买 | 0.2469 BNB` / `市值: 1.07 BNB` / `西瓜🔶BNB` / `分组: 中短波段` / `钱包: 0x3472cc…4fda7e`；S4 K 线同屏两段分别唯一「分组: 中短波段」「分组: 极短收割」；样本不足钱包 → 「分组: 样本不足」；普通气泡无分组行。与报告描述一致。

### 2.4 famous 默认内置静态服务回归

```bash
FB_SHOT_DIR=/private/tmp/qa-m6-shots/famous-default \
node scripts/tmp-famous-group-tooltip-realdom.cjs \
  --profile-dir /private/tmp/qa-m6-profiles/run-famous-default --no-external-net
```

- **13/13 全绿（exit 0）**，无 H0；未传 `--rust-bin/--base-url` 走内置静态服务，证明默认路径未破坏。与报告一致。

### 2.5 新增 `tmp-signals-rust-fake-smoke.cjs`（真实 Rust + loopback fake PostgREST + Chrome DOM）

```bash
node scripts/tmp-signals-rust-fake-smoke.cjs \
  --rust-bin /private/tmp/qa-m6-target/debug/richer-web \
  --profile-dir /private/tmp/qa-m6-profiles/run-fake-smoke --no-external-net
```

- **8/8 全绿（exit 0）**：
  - P1 页面加载 / P2 实验头 `dom-fixture-exp` / P3 信号=1 且 hash 选中 `0xcc…` / **P5** DOM 渲染「信号数量: 1」「TST」「0xcccc…」。
  - **P4 散点 12 点 / K 线 12 点**（与 fixture 12 ticks 一致）。
  - **P6 预期叙事端点 404 降级 2 条**（`获取叙事分析轮次失败`、`获取叙事分析结论失败`），未预期异常 0。
  - **P7** fake PostgREST 收到 `experiments/strategy_signals/wss_price_ticks/trades` 等查询且全部带 `apikey` + `Bearer` = service key。
  - **P8** Rust 进程已退出；外部核对无 Chrome/临时目录残留。
- 进程观测：Rust 与 fake 分别监听 127.0.0.1 临时端口（如 59172/59171），Chrome CDP 9944；3010 未变。

### 2.6 新增 `tmp-signals-rust-leg-lookup-fixture.cjs`（驱动既有 leg-lookup）

```bash
node scripts/tmp-signals-rust-leg-lookup-fixture.cjs \
  --rust-bin /private/tmp/qa-m6-target/debug/richer-web \
  --profile-dir /private/tmp/qa-m6-profiles/run-leg --no-external-net
```

- **6 通过 / 0 失败（exit 0）**：R1 脚本带版本号（`experiment_signals.js?v=531`）、R2 位置 id、R4 `buy_0_1` 卡条件 === 本腿条件、R4 汇总、R5 无「不展示条件」、R7 无页面异常。与报告一致。

---

## 3. 独立 probe（不依赖脚本自证）

### 3.1 `probe-roster-chain.cjs`（名单精确对拍 + Rust 模板/静态字节对拍）：**14 PASS / 0 FAIL**

- 启动真实 Rust 二进制（临时 repo-root）→ GET `/api/rosters/famous-wallets`：
  - HTTP 200 + `success=true`；`version=18`；`wallets` 51 且**逐址集合与仓库 `famous-copy-wallets.json` 完全相等**（大小写归一后排序比对）；全小写；
  - `behavior` 与仓库文件 **51 条全量 deep equal**；`behaviorTaxonomy` deep equal；`profiles` key 集合 51 与 `famous-wallet-profiles.json` 完全相等。
- Rust 提供的页面/静态与仓库字节逐字节相等（status 200）：`experiment_signals.html`、`token_ticks.html`、`famous_behavior.js`、`sell_debounce.js`、`experiment_signals.js`。
- `rust.stop()` 后 `waitExited` 为 true；无临时目录残留。

### 3.2 `probe-postgrest-chain.cjs`（自定义 fixture 经真实 Rust→fake PostgREST→API）：**12 PASS / 0 FAIL**

- 使用与交付脚本不同的一组自定义 fixture（实验名 `probe-chain-exp-Q7`、UUID、代币 `0xdd…`、2 条信号、1 条成交、5 ticks、自定义 service key `probe-custom-service-key-XYZ`）。
- 通过真实 Rust HTTP API 验证：`/api/experiments` 含自定义实验；`/api/experiment/:id` 含自定义名；`/signals` 返回 **2** 条且含两条自定义 reason；`/trades` 返回 **1** 条含 `Q7T`/`trade-Q7`；`/api/ticks?tokenAddress=…` 返回 **5** 条；`/experiment/:id/signals` 页面 200。
- fake PostgREST 收到的**全部**请求 `apikey` 与 `Authorization` 均为自定义 key；命中表含 `experiments/strategy_signals/trades/wss_price_ticks`；证明 signals 页面/接口数据确来自 fake PostgREST 的真实 Rust 查询响应，而非硬编码。

---

## 4. tamper 反证（临时篡改 → 跑脚本 → 恢复）

| # | 篡改（临时） | 目标脚本 | 结果 | 说明 |
|---|---|---|---|---|
| T1 | `rust-web-dom-fixture.cjs` env file 的 `SUPABASE_SERVICE_KEY` 追加 `-TAMPER` | `tmp-signals-rust-fake-smoke.cjs` | **FAIL exit 1（7 通过 / 1 失败）**：仅 P7 失败，`badAuth=10`（10/10 请求 key 不符） | 证明 P7 真读真实请求头，非自证 |
| T2 | `tmp-signals-rust-fake-smoke.cjs` fixture：实验名改 `tampered-exp-NAME` + `TICKS length 0` | 同上 | **FAIL exit 1**：等待「散点图与 K 线建出来」超时（页面无图），冒烟异常退出 | 证明图表依赖 fake PostgREST 的 12 ticks 真实数据 |
| T3 | 同上：实验名改 `tampered-exp-NAME` + `TICKS length 2` | 同上 | **FAIL exit 1（7 通过 / 1 失败）**：P2 FAIL（expName=`tampered-exp-NAME`）；**P4 仍 PASS（散点 2 点 / K 线 2 点）** | 证明 P2 真校验实验头；同时暴露 P4 仅断言 `>0` 的弱断言（N-1） |
| T4 | wrapper 二进制在 exec 前把临时 repo-root 的 `famous-copy-wallets.json` version 改为 17 | `tmp-famous-group-tooltip-realdom.cjs --rust-bin <wrapper>` | **FAIL exit 1（13 通过 / 1 失败）**：仅 H0 FAIL（`version:17`） | 证明 H0 真核对 Rust 响应与仓库名单版本 |
| T5 | `tmp-signals-rust-leg-lookup-fixture.cjs` 信号 `metadata.strategyId` 改 `buy_9_9` | `tmp-signals-rust-leg-lookup-fixture.cjs` | **FAIL exit 1（4 通过 / 2 失败）**：R4 `buy_9_9` 卡条件 !== 本腿（本腿 undefined）；R4 汇总失败 | 证明 R4 做真实腿 id↔条件对账，非只看脚本自证；同时暴露旧内嵌形状下 R5 空过（N-6） |

全部篡改后 `git checkout -- <file>` 恢复；`git -C /private/tmp/qa-m6-dom status --short` 与 `git diff --stat` 均为空；恢复后未重跑全量（此前全量 clean run 均在原始提交上执行）。

---

## 5. 发现清单（B / N）

### B（阻塞）

**无。**

### N（非阻塞；不影响本次「真实 DOM 冒烟脚本/证据」范围 PASS）

- **N-1（P4 弱断言，已反证）**：`tmp-signals-rust-fake-smoke.cjs` P4 断言 `info.chart && info.candle && info.chartPts > 0 && info.candlePts > 0`，未锁定 `12`。T3 用 2 ticks 时 P4 仍 PASS（日志「散点 2 点 / K 线 2 点」）。报告「各含 12 个 fixture 数据点」是本次 clean run 实际观测（12/12 属实），但脚本不会捕获点数回归。建议断言 `chartPts === TICKS.length` / `=== 12`。
- **N-2（P6 弱断言）**：P6 只断言 `unexpected.length === 0`，未断言预期叙事 404 条数（`narrativeExpected`）；clean run 实测恰 2 条，与报告一致，但若该路由行为变 0 条或更多条，仍可能 PASS。建议断言 `narrativeExpected.length === 2`（或至少 `> 0` 且集合固定）。
- **N-3（P8 清理断言范围）**：P8 只检查 Rust `waitExited` 与 PID 不再存活，未检查 Chrome 进程组已死、临时 repo-root 已删、fake 已关；本次外部 ps/find/lsof 核对无残留、报告「测后 ps 0 残留」成立，但脚本自身断言不足以发现 Chrome/临时根泄漏。
- **N-4（famous 浮框「推特名」措辞与顺序断言）**：实际 tooltip 身份行是 `twitterName` 显示名（如 `西瓜🔶BNB`，无 `@` 前缀），报告写「在 `@推特名` 之后」略不准确；脚本 `famousOk` 仅当存在以 `@` 开头行时才校验其顺序（本例 `iName=-1` 跳过），未强制「非 @ 显示名 vs 分组」顺序。证据 JSON 实际行序为 `西瓜🔶BNB` → `分组: 中短波段` → `钱包:`，观察结论成立；建议断言把 `f.label` 行也纳入顺序检查或直接核对 JSON。
- **N-5（H0 校验粒度）**：H0 校验 version、wallets 数量 51、全小写、swing/scalper 两个 behavior、taxonomy 中文 label、profiles 数量、version；未逐址深比对 51 址集合与全 51 behavior 映射（独立 probe 已做精确深比对并通过）。建议 H0 直接深比对 wallets 排序集合与 behavior。
- **N-6（leg-lookup fixture 的 R5 为空过）**：fixture 使用旧内嵌 `strategiesConfig` 形状 ⇒ 页面 `_packLegsMaterialized=false`，未知 id 走旧回退首腿且不设置 `_legLookupMiss`，因此 R5（无「不展示条件」提示）在该 fixture 不具备区分力（T5 中 R5 仍 PASS）；R4 仍能捕获错配。报告已声明「旧内嵌腿形状，不替代真实策略包物化腿/真实实验数据核对」，但读者不应把 6/6 中的 R5 当作包腿漂移路径已被验证。
- **N-7（离线/清理依赖操作员开关）**：`--no-external-net`/`--profile-dir`（及 `NO_EXTERNAL_NET=1`/`CHROME_PROFILE_DIR`）是可选的；未传时保留旧默认（可能访问 CDN/网络、默认 profile 目录 `/tmp/rj-cdp/prof-*` 不自动删除）。报告已披露 CDN 缓存前提与手工清理；本次全部运行均显式传两个开关并复制/删除 profile。建议文档明确「零外网运行必须传 `--no-external-net` + 预置缓存 profile」。
- **N-8（fake PostgREST 子集边界）**：`filterRows` 仅支持 `eq/neq/in/is.null/not.is.null/gt/gte/lt/lte/order/offset/limit`，`order` 按字符串比较；无 RLS、真实 PostgreSQL 类型/约束/索引/触发器、join/嵌入投影/聚合、写路由语义；临时 repo-root 仅复制 3 个 roster 文件。报告已如实声明子集边界，但 fake 通过不等同真实 Supabase/PostgREST 语义。
- **N-9（异常路径健壮性，可选）**：`startRustWeb` 未挂 `child.on('error')`（spawn 失败可能抛未处理事件）；`tmp-signals-rust-leg-lookup-fixture.cjs` 等待子进程无超时（依赖 leg-lookup 自身 150s `waitFor`）。本次正常路径无影响。

### 诚实边界核对（对照报告）

- **未做项**：`tmp-signals-window-ticks-smoke.cjs`（硬编码 8 票窗口前提）、`tmp-signals-trade-focus-smoke.cjs`（多票成交 + 截断 ticks 前提）、真实策略包 `leg-lookup` 数据集均未运行；所需环境为本地/测试 PostgREST 数据集（或小型只读导出）+ Rust 二进制 + 缓存 profile，禁 182 起 web/禁重查询 182 生产库。报告 §2.4 已列明，未伪造通过。
- **干净 CI/无缓存前提**：本机预热 profile 提供 chart.js 等 CDN 缓存；本次仅用缓存 + 禁非 loopback DNS 的离线路径，未验证「干净环境无缓存 + CDN 可达」路径；报告 §1/§6 已声明。
- **sell-gate 4 失败**：既有脚本过期断言（SPT7 vs 当前 SPT8、T440 腿位），脚本未被本提交改动，非 Rust 引入；报告已如实写明未改、未伪造。
- **Gate 6**：未标完成；本 QA 也不标 Gate 6。未做真实 DB、真实外网、真实 TLS/代理、完整业务浏览器 smoke。
- **报告准确性**：计数/结果（14/14、13/13、8/8、6/6、62/62、54/4、196/0/0、0 生产改动、0 Cargo、0 QA 报告改动）全部独立复现一致；P4 12/12、P6 2 条 404、P7 service key 实测一致；boxDiff 99.7%~99.9% 与本次 99.69%~99.94% 等价。仅 N-4 措辞与 N-1/N-2/N-3/N-5/N-6 的断言粒度属表述/测试强度细项，未见夸大或伪造通过。

---

## 6. 最终结论

**PASS（范围限定：`c5f6d5d70` 的真实 Chrome DOM 冒烟脚本与证据——famous tooltip 14/14、默认静态回归 13/13、signals fake PostgREST 8/8、leg-lookup fixture 6/6、纯 Node stub 62/62、cargo test 196/0/0；不构成 Gate 6）**

- 改动范围干净（0 生产/Rust/Cargo/新 crate/既有 QA 报告改动）、默认行为回归通过、真实 Chrome + 真实 Rust 二进制 + loopback fake PostgREST 链路与 canvas 位图证据成立、独立 probe 26/26 通过、tamper 5/5 被捕获且恢复干净、零真实外网/DB/key、进程与临时目录清理无残留。
- N-1~N-9 为断言强度/措辞/健壮性/子集边界细项，**不阻塞**本次交付范围；真实数据集三支 signals 脚本、干净 CI CDN 前提与 Gate 6 其余收口项仍按报告 §6 留待后续。

---

## 7. 复现命令（摘要）

```bash
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m6-dom c5f6d5d70
source "$HOME/.cargo/env"
cd /private/tmp/qa-m6-dom
CARGO_TARGET_DIR=/private/tmp/qa-m6-target cargo test --manifest-path rust/Cargo.toml -p richer-web --offline
CARGO_TARGET_DIR=/private/tmp/qa-m6-target cargo build --manifest-path rust/Cargo.toml -p richer-web --offline

NODE_PATH=/private/tmp/qa-w5-deps/node_modules node scripts/tmp-signals-five-layer-smoke.cjs
NODE_PATH=/private/tmp/qa-w5-deps/node_modules node scripts/tmp-signals-sell-gate-smoke.cjs   # 已知 54/4（SPT7 过期断言）

# 复制预热缓存 profile 为新副本（每次运行）；实际只用缓存 + 禁非 loopback DNS
cp -R /tmp/rj-cdp/prof-famousgrp-1798131586225 /private/tmp/qa-m6-profiles/run-x
FB_SHOT_DIR=/private/tmp/qa-m6-shots/famous-rust \
  node scripts/tmp-famous-group-tooltip-realdom.cjs \
  --rust-bin /private/tmp/qa-m6-target/debug/richer-web \
  --profile-dir /private/tmp/qa-m6-profiles/run-x --no-external-net
node scripts/tmp-famous-group-tooltip-realdom.cjs --profile-dir <new-copy> --no-external-net   # 默认静态模式 13/13
node scripts/tmp-signals-rust-fake-smoke.cjs --rust-bin /private/tmp/qa-m6-target/debug/richer-web --profile-dir <new-copy> --no-external-net
node scripts/tmp-signals-rust-leg-lookup-fixture.cjs --rust-bin /private/tmp/qa-m6-target/debug/richer-web --profile-dir <new-copy> --no-external-net
```
