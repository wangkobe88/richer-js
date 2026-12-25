# 真实浏览器 DOM 冒烟缺口补齐报告：`richer-web`（M6 Gate 6 前置，零 DB/外网可执行部分）

- **角色**：rm-integration-dev / qa（交付自测；独立 QA 结论见 §7 补记）
- **日期**：2026-12-25
- **分支 / 基线**：`feat/m6-real-dom-smoke`（worktree `/private/tmp/rm-m6-dom`），基于 main HEAD `51d1db6ef8a6b84ba4b8658154b7f4f356d9aeac`；未改 main、未 push、未碰 Desktop 仓库。
- **范围**：按 `docs/rust-migration/specs/richer-web/real-binary-e2e-smoke.md` §5 评估，补齐零 DB/零真实外网可执行的真实浏览器 DOM 冒烟；评估其余 `tmp-signals-*` 真实数据集脚本的条件。**不构成 Gate 6 完成**。
- **约束**：零真实 DB / 零真实外网 / 零真实 key；Rust 临时 loopback 端口（不占 3010）；cargo 全程 `--offline`；**0 生产代码改动、0 Rust 代码改动、0 Cargo/Cargo.lock 改动、0 新 crate**。

---

## 0. 结论摘要

| 项目 | 结果 | 证据 |
|---|---|---|
| `tmp-famous-group-tooltip-realdom.cjs` → 真实 Rust `richer-web` 二进制 | **PASS 14/14** | H0 + S1/S2/S3/S4/S3b/S5/信号页异常检 + T1/T2/T3/T3b/T4/ticks 页异常检；真实鼠标悬停 + Chart.js canvas 位图差分（浮框盒子区域 99.7%~99.9% 像素变化），浮框含唯一「分组: 中短波段 / 极短收割 / 样本不足」行且位置正确 |
| 同脚本默认内置静态服务模式（回归） | **PASS 13/13** | 未传 `--rust-bin/--base-url` 时行为保持；证明小改测试脚本未破坏原路径 |
| 新增 `tmp-signals-rust-fake-smoke.cjs`（真实 Rust + loopback fake PostgREST + 真实 Chrome DOM） | **PASS 8/8** | 1 实验/1 信号/1 成交/12 ticks 小型 fixture；信号页加载、实验头、选中 token、散点图 12 点 + K 线 12 点、DOM 渲染、仅预期叙事 404 降级；fake 收到全带 service key 的 PostgREST 查询；子进程清理 |
| 新增 `tmp-signals-rust-leg-lookup-fixture.cjs` 驱动既有 `tmp-signals-leg-lookup-realdom.cjs` | **PASS 6/6** | R1/R2/R4×2/R5/R7；内嵌 1 买腿 + 1 卖腿 + 1 条带位置 id 买入信号，条件串卡片对账一致 |
| 纯 Node DOM stub：`tmp-signals-five-layer-smoke.cjs` | **PASS 62/62** | 非浏览器/非 HTTP；加载 worktree 真实 `experiment_signals.js` |
| 纯 Node DOM stub：`tmp-signals-sell-gate-smoke.cjs` | **54 通过 / 4 既有失败** | 失败为 main 既有脚本过期断言（仍按 SPT7/旧腿位断言；当前 main 已 SPT8），非 Rust 引入，未改生产/未伪造通过 |
| Rust 生产 bug / 修复 | **0 / 0** | Rust 模板/静态/`/api/rosters/famous-wallets` 真名单/信号页真实 API 链路均正常；无生产修复 |
| `cargo test -p richer-web --offline` | **196 passed / 0 failed / 0 ignored** | 29 个测试 target（含 0-test lib/doc target）；无 ignored |
| Gate 6 | **未标完成** | 真实数据集 signals 三支脚本、真实 DB、独立 QA、W4 shared 交付/QA、W8/W6/W7 残余等仍未收口 |

---

## 1. 环境与依赖检查

- 平台：Darwin 24.1.0（arm64）；项目仓库 `/Users/nobody1/Codes/richer-js`（main `51d1db6ef`）；隔离 worktree `/private/tmp/rm-m6-dom`。
- Node：`v23.4.0`（自带全局 `fetch` / `WebSocket`，CDP 冒烟**零 npm 依赖**）。
- Chrome：`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` 版本 `Google Chrome 159.0.8154.113`；headless + CDP WebSocket。
- **Playwright / Puppeteer**：主仓无 `node_modules`（`package.json` 也不含二者），未安装任何新依赖、未联网下载浏览器或 npm 包；已存在 `/private/tmp/qa-w5-deps/node_modules` 仅用于两支纯 Node DOM stub 脚本（其需要既有项目依赖如 `decimal.js`）。
- Rust：`rustc 1.100.1 (20ddd0171 2026-11-25)` / `cargo 1.100.1 (3acc79c0c 2026-11-05)`；worktree 内 `cargo build -p richer-web --offline` 与 `cargo test -p richer-web --offline` 全离线成功。
- **CDN 离线策略（诚实边界）**：页面模板引用 chart.js@4.4.0 / chartjs-adapter-date-fns / chartjs-chart-financial / chartjs-plugin-annotation / tailwind CDN。本机已存在预热过的 Chrome profile 缓存（`/tmp/rj-cdp/prof-famousgrp-1798131586225`，含上述 CDN 资源，先前会话产生），本次每次运行**复制为新 profile** 并以 `--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1 --disable-background-networking` **禁止非 loopback 主机解析**，未发起任何真实外网/下载。**干净机器/CI 无该缓存时需先有 CDN 可达环境或预置缓存 profile**（仓库未提交缓存/第三方 JS）。字体 CDN 被阻断产生 `ERR_NAME_NOT_RESOLVED` 资源失败，无页面脚本异常，图表/浮框不受影响。
- 端口：Rust `WEB_PORT=0` 系统分配 loopback 临时端口；fake PostgREST `127.0.0.1:0`；Chrome CDP 97xx/98xx；**全程未占用 3010**。
- 环境变量隔离：启动 Rust 前清理 `SUPABASE_* / WEB_PORT / API_TOKEN / ENCRYPTION_KEY / ALLOWED_ORIGINS / LOG_LEVEL / WEB_BASE_URL / AVE_API_KEY / ANKR_WS_URL / GMGN_* / TELEGRAM_BOT_TOKEN`，只通过临时 `test.env` 注入合成值（`SUPABASE_URL=http://127.0.0.1:<fake|9>`、`SUPABASE_SERVICE_KEY=dom-smoke-…-not-real`、`ANON_KEY=…`）。

---

## 2. 真实 DOM 冒烟执行结果

### 2.1 `tmp-famous-group-tooltip-realdom.cjs` → Rust 二进制（真实二进制 + 真实 Chrome DOM）

**脚本改动（仅测试脚本，默认行为不变）**：
- 新增 `--rust-bin <path>`：走共享夹具启动真实 `richer-web`（临时 repo-root：`src/web/templates`、`src/web/static` 符号链接到本仓库；`config/default.json` 复制后 `ave.apiUrl` 改指 loopback；复制真实 `config/rosters/*`；env file `WEB_PORT=0` 等），从 stdout `WEB_PORT=<port>` 解析端口并轮询 `/health`；结束时 SIGKILL + wait + 删除临时根。
- 新增 `--base-url <url>`（指向已运行实例）、`--profile-dir <dir>`（复用缓存 profile）、`--no-external-net`（Chrome 禁止解析非 loopback 主机）；未传这些参数时仍走原内置模板/静态本地 HTTP 服务。
- `/api/*` 页面内 fetch 桩**保持原样**；额外增加 **H0**：Node 侧直接请求 Rust `/api/rosters/famous-wallets`，核对返回真名单（51 址 / v18 / 全小写 / `behavior` swing+scalper / `behaviorTaxonomy` 中文 label / `profiles` 51 / version）。
- Chrome 以独立进程组启动，清理用整组 SIGKILL。

**实跑命令（零外网）**：
```bash
FB_SHOT_DIR=<tmp> node scripts/tmp-famous-group-tooltip-realdom.cjs \
  --rust-bin rust/target/debug/richer-web \
  --profile-dir <fresh-copy-of-cached-profile> --no-external-net
```
**结果：14 项全绿（exit 0）**：
- `H0` Rust `/api/rosters/famous-wallets` 返回真名单（51 址 / v18 / behavior+behaviorTaxonomy+profiles）。
- 信号页 `/experiment/<uuid>/signals`（Rust 模板 + `/static`，`/api` 页面桩）：
  - `S1` 脚本顺序 `famous_behavior.js?v=1 → sell_debounce.js?v=3 → experiment_signals.js?v=531`，`window.FamousBehavior` 在场；
  - `S2` 分组查询表：swing 钱包 → 中短波段；unknown 钱包 → 样本不足；非名单钱包 → null；
  - `S3` 散点气泡图真实鼠标悬停中短波段钱包点 → 浮框亮、唯一「分组: 中短波段」且在身份行（`twitterName` 显示名，如 `西瓜🔶BNB`，无 `@` 前缀；脚本仅在身份行以 `@` 开头时才校验顺序，本例为显示名）之后、`钱包:` 之前；画布位图整幅变化，浮框盒子区域 **99.8%** 像素变化（`boxDiff`）；
  - `S4` 区块 K 线悬停同点 → 该 famous 段唯一「分组: 中短波段」；同屏带出的极短收割卖出段 → 唯一「分组: 极短收割」；盒子区域 **99.9%** 像素变化；
  - `S3b` 极短收割钱包卖点浮框 → 「分组: 极短收割」；
  - `S5` 普通气泡无分组行；
  - 信号页无未预期页面脚本异常（打桩 404 预期项除外）。
- ticks 页 `/token-ticks?token=0xcc…`（Rust 模板 + `/static`，`/api` 页面桩）：
  - `T1` `famous_behavior.js?v=1 → token-ticks.js?v=1.15`，模块在场；
  - `T2` 气泡图 famous 点浮框 → 唯一「分组: 中短波段」，盒子区域 **99.8%**；
  - `T3` K 线同笔 → 唯一「分组: 中短波段」，盒子区域 **99.9%**；
  - `T3b` 样本不足钱包 → 「分组: 样本不足」（**99.9%**）；
  - `T4` 普通气泡无分组行；
  - ticks 页无未预期页面脚本异常。
- `FB_SHOT_DIR` 导出的悬停后 canvas 位图 PNG + JSON（浮框模型行/像素差分/盒子坐标）逐项与断言一致；**位图证据，非截图**。
- 默认模式回归（不传 Rust/URL，仅 `--profile-dir … --no-external-net`）：**13/13 全绿**（无 H0）。

### 2.2 新增 `tmp-signals-rust-fake-smoke.cjs`：Rust 二进制 + loopback fake PostgREST 的真实信号页 DOM 冒烟

- **共享夹具**：`scripts/lib/rust-web-dom-fixture.cjs`（零外网/零 DB）：
  - **fake PostgREST**（Node `http`，`127.0.0.1:0`）：内存表 + 最小 PostgREST 子集（`eq/neq/in/is.null/not.is.null/gt/gte/lt/lte`、`order`、`offset/limit`、`single` 406 `PGRST116`、`Prefer: count=exact` + `Content-Range`、HEAD）；记录 `method/table/query/apikey/authorization`。
  - **真实 Rust 二进制启动器**：临时 repo-root（templates/static symlink、default.json `ave.apiUrl` 改 loopback、复制真 roster）、清理环境变量、`WEB_PORT=0`、解析端口 + `/health`、SIGKILL + wait + 删临时根。
  - Chrome headless CDP 参数/独立进程组启动/整组 SIGKILL。
- **fixture**：1 个虚拟实验（`dom-fixture-exp`）、1 条 BUY 信号（`strategyId=buy_0_1`）、1 条成交、12 笔 `wss_price_ticks`（5s 间隔、含买/卖、价格/币量/非 outlier 齐全）、其余表空。
- **真实后端链路**：Rust 二进制通过生产 `PostgrestCurlDb`（系统 `curl -K`）向 loopback fake PostgREST 发真实请求；页面不装 fetch 桩。
- **实跑结果（8/8 全绿）**：
  - `P1` 页面加载：`window.experimentSignals` 实例就绪、`#loading` 隐藏、`#signals-content` 可见；
  - `P2` 实验头 = `dom-fixture-exp`；
  - `P3` 信号=1、URL hash `#token=0xcccc…` 选中 fixture 代币；
  - `P4` 散点图与区块 K 线均建出，各含 **12** 个 fixture 数据点；
  - `P5` DOM 渲染「信号数量: 1」/ `TST` / `0xcccc…`；
  - `P6` **仅预期叙事端点 2 条 404 降级**（`GET /api/experiment/:id/narrative-rounds`、`POST /api/experiment/:id/narrative`，spec OQ-2 明确不迁→404）；其余 console.error/exception = 0；
  - `P7` fake PostgREST 收到 `experiments` / `strategy_signals` / `wss_price_ticks` / `trades` 等查询，且**全部**带 `apikey: <service key>` + `Authorization: Bearer <service key>`；
  - `P8` 子进程清理：Rust 进程已退出（wait）、Chrome 进程组已 SIGKILL；测后 `ps` 0 残留。

### 2.3 既有 `tmp-signals-leg-lookup-realdom.cjs` 经 fixture 驱动真实 Rust（PASS 6/6）

- 新增 runner `scripts/tmp-signals-rust-leg-lookup-fixture.cjs`：用同一共享夹具起 Rust + fake PostgREST，fixture 改为内嵌 `strategiesConfig`（买腿 `buy_0_1` 条件 `tokenAgeSec >= 15 AND currentVsLaunchPct >= 5`；卖腿 `sell_0_0` 条件 `profitPercent > 100`）+ 1 条带 `strategyId=buy_0_1` 的买入信号 + 4 笔 ticks；随后以 `baseUrl + expId + tokenAddress` 调既有 `tmp-signals-leg-lookup-realdom.cjs`。
- `tmp-signals-leg-lookup-realdom.cjs` 仅加两个离线测试开关（`CHROME_PROFILE_DIR`、`NO_EXTERNAL_NET`）与 Chrome 进程组清理，断言口径未改。
- **实跑结果：6 通过 / 0 失败**：R1 脚本带版本号；R2 腿样式位置 id；R4 `buy_0_1` 卡上条件 === 本腿条件（1 条信号逐条对账）；R5 无「不展示条件」提示；R7 全程无页面异常。
- 说明：该 fixture 为旧内嵌腿形状，**不替代**真实策略包物化腿/真实实验数据核对。

### 2.4 其余 signals 系列脚本评估结果

| 脚本 | 类型 | 本次结果 | 说明 / 所需环境 |
|---|---|---|---|
| `tmp-signals-five-layer-smoke.cjs` | 纯 Node 最小 DOM stub，零 DB/网络；读真实 `experiment_signals.js` | **62/62 通过** | 非浏览器/非 HTTP/Rust 二进制；可在 worktree 直接跑（需既有依赖，用 `/private/tmp/qa-w5-deps/node_modules`） |
| `tmp-signals-sell-gate-smoke.cjs` | 同上 | **54 通过 / 4 失败（既有过期断言）** | 失败项：R1 仍断言 `SPT7` + 7 档（当前 main 路由返回 `SPT8`）、R2 loader 连带失败、S10 SPT1 旧类型行断言、S14d 腿位置 `sell_8_1`（现行卖腿数组因 T440 拆分已移位）；脚本未随主仓更新，**与本次 Rust 迁移无关**，未修改该脚本/未伪造通过 |
| `tmp-signals-window-ticks-smoke.cjs` | 真实浏览器 + 真实 `fetch(baseUrl)` | **未跑（零 DB 不可行）** | 硬编码 8 个票地址（INCIDENT 4 / COVERED 2 / STRADDLE 2）并现算期望；缺省实验 `a890427c…` 已在历史清理中删除。需带对应 signals/trades/ticks 且满足「未覆盖/已覆盖/跨页尾」前提的真实数据集 |
| `tmp-signals-trade-focus-smoke.cjs` | 真实浏览器 + 真实 `fetch` | **未跑（零 DB 不可行）** | 需该票同时有买/卖成交、ticks >60、存在第二张成交票、存在满足截断 40 条前提的第三张票（K1–K8）；需真实实验数据 |
| `tmp-signals-leg-lookup-realdom.cjs` | 真实浏览器 + 真实 `fetch` | **fixture 驱动通过 6/6**；真实数据集未跑 | 真实策略包（T202 `strategyId`/`strategyResolved` 物化腿）与真实带位置 id 信号仍需测试库数据集 |

**Gate 6 前真实数据集 DOM 冒烟所需环境/步骤（未执行，留档）**：
1. 准备**本地/测试** PostgREST/Supabase（或一次性导出的小型只读数据集），包含：目标实验行（`experiments` + `config`，回测或虚拟）、`experiment_tokens`、带 positional `metadata.strategyId` 与 `metadata.trendFactors` 的 `strategy_signals`、`trades`、`wss_price_ticks`（含窗口前后足够覆盖率）、`narrative_analysis_rounds`、`cheat_detection`、`token_narrative`、`strategy_library`（若 T202 包形状）、rosters/场景文件。**不得在 182 起 web、不得重查询 182 生产库、不得连真实生产 DB**。
2. 在其中三/五窗小型窗口上，自建或选用满足各脚本前提的 `expId`/`tokenAddress`（window-ticks 需改脚本内硬编码 8 票或使用匹配该 8 票的导出数据；trade-focus 需传显式 `expId` + 主票 + 自带第二/第三票；leg-lookup 传显式 `expId` + `tokenAddress`）。
3. 本地起真实 Rust 二进制：`richer-web --repo-root <repo> --env-file <env> --host 127.0.0.1`，`env` 设 `WEB_PORT=<非 3010 端口>`、`SUPABASE_URL`/`SUPABASE_SERVICE_KEY` 指向本地/测试 PostgREST（按需 `ENCRYPTION_KEY`/`AVE_API_KEY` 合成值），临时 repo-root 模板/静态 symlink 真实文件、`ave.apiUrl` loopback。
4. Chrome 侧准备 CDN 缓存 profile（或允许访问页面模板 CDN）后，按 spec §5 表格命令运行 `tmp-signals-window-ticks-smoke.cjs http://127.0.0.1:<port> <expId>`、`tmp-signals-trade-focus-smoke.cjs ... <expId> <tokenAddress>`、`tmp-signals-leg-lookup-realdom.cjs ... <expId> <tokenAddress>`，逐项核对无伪造通过。
5. 上述脚本的期望值从接口现算，fake 极小 fixture 若强行构造多票/截断前提会变成「为脚本定制数据」，不能证明真实数据形状；故本次仅做到 fixture 级 page/leg-lookup 冒烟并如实留档。

---

## 3. Rust 服务方式与反代说明

- **无反向代理**：URL 直接指向真实 `richer-web` loopback 端口；Rust 从临时 repo-root 的符号链接真实模板/静态提供服务；`/experiment/:id/signals`、`/token-ticks` 路由均为 Rust 页面路由（200），`/static/js/*.js` 由 Rust static 处理（含 no-store 头）。
- `tmp-famous-group-tooltip-realdom.cjs` 的页面 `/api/*` 仍由 CDP `Page.addScriptToEvaluateOnNewDocument` 注入 fetch 桩（spec §5 要求保持不变）；Rust `/api/rosters/famous-wallets` 由 H0 从 Node 直接 GET 请求核对（真实读 `config/rosters/famous-*.json`，51 址/behavior/behaviorTaxonomy/profiles 与真文件一致）。
- 新 signals smoke 不注入 fetch 桩：页面所有 `/api/*` 请求由 Rust 真实处理 → 生产 `PostgrestCurlDb` → loopback fake PostgREST；fake 校验每次调用均带 service key 头。
- 所有脚本启动的 Chrome 以独立进程组运行并整组 SIGKILL；Rust 子进程 SIGKILL + wait；临时 repo-root 整树删除；测试后核对无 `richer-web`/Chrome 残留与本脚本临时目录残留。

---

## 4. 发现的 bug / 修复

- **Rust 生产缺陷**：**未发现（B=0，0 生产修复）**。
  - Rust 页面模板/静态加载顺序、`famous_behavior.js` / `token-ticks.js` 版本、`/api/rosters/famous-wallets` 真名单输出、信号页真实 API/PostgREST 适配器、图表渲染均表现正常。
  - 信号页对 `narrative-rounds` / `narrative` 的 404 是 spec OQ-2 已登记「不迁」降级，不是缺陷；新 smoke 单独计数为预期。
- **既有非 Rust 脚本漂移（留档，未修）**：`tmp-signals-sell-gate-smoke.cjs` 4 条断言过期（SPT7→SPT8、T440 卖腿拆分改变位置 id 等），在当前 main HEAD 上即失败；非本次改动引入，不影响 Rust 代码结论。
- **测试脚本改动**：
  - `scripts/tmp-famous-group-tooltip-realdom.cjs`：新增 `--rust-bin` / `--base-url` / `--profile-dir` / `--no-external-net` 与 H0；默认路径保持。
  - `scripts/tmp-signals-leg-lookup-realdom.cjs`：新增 `CHROME_PROFILE_DIR` / `NO_EXTERNAL_NET` 离线开关与进程组清理（断言未改）。
  - 新增 `scripts/lib/rust-web-dom-fixture.cjs`、`scripts/tmp-signals-rust-fake-smoke.cjs`、`scripts/tmp-signals-rust-leg-lookup-fixture.cjs`（全部仅测试工具，不参与生产）。

---

## 5. 测试与静态验证

```text
cargo build -p richer-web --offline                  : OK
cargo test  -p richer-web --offline                  : 196 passed / 0 failed / 0 ignored
node --check <changed/new scripts>                   : OK
```

- 测试套件 29 个 target 汇总：**196 passed / 0 failed / 0 ignored**（0-test lib/doc target 计入行数但不计用例；与既有 w_e2e_binary 9/9 一致）。
- **生产 diff**：`git diff --stat -- rust/crates/*/src src` 为空；**Cargo diff**：`**/Cargo.toml`、`**/Cargo.lock` 为空；无新 crate。
- 新/改脚本外部 URL 仅 `http://127.0.0.1:<ephemeral>`（loopback）；fake key 为明显合成值 `dom-smoke-fake-…-not-real`；无真实密钥/生产主机。
- 清理核对：测试后无 `richer-web --repo-root` / 测试 Chrome profile 进程残留；无 `richer-web-dom-*` 临时根残留；本次 scratch/profile 副本测试后删除（保留仓库既有 `/tmp/rj-cdp/prof-famousgrp-…` 原缓存不被删除）。

---

## 6. 诚实边界与未做项

- **真实浏览器 DOM 已做但为本地 headless Chrome + CDP**；未使用/未引入 Playwright/Puppeteer。
- **CDN 资源来自预热的本地 Chrome profile 缓存**（本次禁止非 loopback DNS，未真实联网）；干净环境需缓存或 CDN 可达。字体 CDN 被阻断，不影响图表。
- **famous 冒烟页面 `/api/*` 仍为页面内桩**（按 spec §5 方案）；Rust API 只额外验证了 `/api/rosters/famous-wallets`（H0）。信号页 smoke 的 fake PostgREST 仅覆盖小型 fixture 与最小查询子集（无 RLS/真实 PG 类型/索引/触发器/复杂聚合/大批量），不代表真实 Supabase 数据全量。
- **真实数据集 signals 三支脚本未跑**（window-ticks / trade-focus / 真实 leg-lookup 包腿）；需本地/测试 DB 数据集与 Gate 6 前环境步骤（§2.4）。未连 182，未重查询 182 生产库。
- **不改 QA 报告原文 / `divergence.json` 既有项**；不标 Gate 6；未做 182 验收、未做真实 TLS/代理/外部 provider。
- Gate 6 仍需：独立 QA、W4 web shared case_collection 交付/QA、W8/W6/W7 残余处置、spec/README 文本收口、真实数据集浏览器 DOM 冒烟与真实 DB/182 测试环境步骤。

---

## 7. 文档刷新补记（2026-12-25；仅文档修正，不改脚本/测试）

- **独立 QA**：`docs/rust-migration/gates/qa-m6-real-dom-smoke-verification.md`（`951aca0e5`/`0c2c85fa7`）**PASS（范围限定；N-1..N-9；不构成 Gate 6）**；同批 W4 共享 `case_collection` 已由 `qa-m6-w4-shared-case-collection-verification.md` QA PASS（范围限定）。
- **N-4 措辞修正**：famous 浮框身份行是 `twitterName` 显示名（如 `西瓜🔶BNB`，无 `@` 前缀），不是 `@推特名`；§2.1 的 S3 描述已按实测更正（证据 JSON 行序为 `西瓜🔶BNB` → `分组: 中短波段` → `钱包:`，观察结论不变）。
- **N-1 / N-2 弱断言留待后续**：QA 指出 `tmp-signals-rust-fake-smoke.cjs` P4 未锁定点数 12（仅断言 `>0`）、P6 未锁定预期叙事 404 条数（仅断言未预期异常为 0）。本次仅文档修正，**不改脚本/测试**；后续收紧脚本断言时再通过 QA 复验。
- **真实数据集仍待做**：`tmp-signals-window-ticks-smoke.cjs`、`tmp-signals-trade-focus-smoke.cjs`、真实策略包 `leg-lookup` 数据集与真实 Supabase/AVE/GMGN/apidance 测试环境均未做（如实留档，不构成 Gate 6）。
