# JS 旧版运行时物理封存报告（2026-12-25）

> 用户指令：「把已经迁移为 Rust 版本的 JS 原始代码封存吧，没有明确指令不要触发了」。
> 前置状态：Gate 0–7 已签批；生产 live 已切 Rust（旧 `a000d92c` 真实买卖 + SIGTERM 演练 PASS；当前实盘 `e6835fa4-4f6a-4f34-8153-f7ab8c905c74` 运行于 Rust）；默认入口 `bin/richer-cli` / `bin/richer-web`。

## 1. 结论

- JS 后端运行时已从活动路径**物理迁入** `legacy/js/runtime/`；原始代码**未删除**（可显式回退/对拍）。
- 旧入口 `main.js`、`src/run-engine.js`、`src/web-server.js` 变成拒绝型 shim：默认打印封存提示并 **exit 2**；只有 `RICHER_ENABLE_LEGACY_JS=1` 才转发 legacy 实现。
- legacy 入口自身（含 `narrative/engine/start.mjs`、`news-monitor/{index,cli}.js`）也带封存守卫；没有明确指令不会触发。
- 现役前端资产 `src/web/static/**`、`src/web/templates/**` 保留原位（Rust `richer-web` 原样服务）；`src/` 后端目录保留兼容符号链接 → `legacy/js/runtime/src/**`，保证 Rust 对拍测试、oracle 录制器与旧脚本只读访问原路径不断裂。
- 182 运行中的 Rust live（`e6835fa4`）与其隔离 worktree 不受影响。

## 2. 物理布局

| 路径 | 内容 / 状态 |
|---|---|
| `legacy/js/runtime/main.js` | 原 `main.js`（实验 CLI；含入口封存守卫） |
| `legacy/js/runtime/src/**` | 原 `src` 后端运行时：`collectors` / `core` / `market-analysis` / `narrative` / `news-monitor` / `portfolio` / `services` / `strategies` / `trading-engine` / `utils` + `run-engine.js` + `web-server.js` + `web/{routes,services}` |
| `main.js`、`src/run-engine.js`、`src/web-server.js` | 拒绝型 shim（默认 exit 2；`web-server` 被 oracle `require` 时返回原类） |
| `src/{collectors,core,market-analysis,narrative,news-monitor,portfolio,services,strategies,trading-engine,utils}`、`src/web/{routes,services}` | 兼容符号链接 → `legacy/js/runtime/src/**` |
| `src/web/static`、`src/web/templates` | **现役前端资产，未封存**（Rust web 使用；Rust 测试仍读此路径） |
| `legacy/js/runtime/src/web/{static,templates}` | 符号链接 → 现役 `src/web/{static,templates}`（legacy web-server 显式启用时可用） |
| `legacy/js/runtime/src/narrative/engine/start.mjs`、`news-monitor/{index,cli}.js` | 原入口；带守卫默认 refuse；`package.json` 的 `narrative-engine` / `news-daemon` / `news-cli` 改指 legacy 路径 |

## 3. 默认禁止触发

未设置 `RICHER_ENABLE_LEGACY_JS=1` 时，以下命令全部打印「已封存」并退出码 2：

```bash
node main.js ...
node src/run-engine.js ...
node src/web-server.js
node legacy/js/runtime/main.js ...
node legacy/js/runtime/src/run-engine.js ...
node legacy/js/runtime/src/web-server.js
node legacy/js/runtime/src/news-monitor/index.js ...
node legacy/js/runtime/src/news-monitor/cli.js ...
node legacy/js/runtime/src/narrative/engine/start.mjs
npm run narrative-engine / news-daemon / news-cli
```

显式启用（仅明确指令 / 排查）：

```bash
RICHER_ENABLE_LEGACY_JS=1 node legacy/js/runtime/main.js start-experiment -e <id> [--force]
RICHER_ENABLE_LEGACY_JS=1 node legacy/js/runtime/src/run-engine.js <experiment_id>
RICHER_ENABLE_LEGACY_JS=1 node legacy/js/runtime/src/web-server.js
RICHER_ENABLE_LEGACY_JS=1 npm run narrative-engine
```

默认入口不变：`bin/richer-cli`（`npm start` / `npm run web` 仍为 Rust，不回落 JS）。

## 4. 相对路径深度处理（保持原始字节 / oracle 哈希不变）

整体下移 3 层后，封存运行时内**指向仓库根**（`config/`、`scripts/shared/` 等）的 `require` / `__dirname` 引用保持原样（**未改写任何被 fixture `sourceSha256` 校验的 JS 源文件字节**）；通过 `legacy/js/runtime/` 下的根级符号链接兼容：

- `legacy/js/runtime/config -> ../../../config`
- `legacy/js/runtime/scripts -> ../../../scripts`
- `legacy/js/runtime/logs -> ../../../logs`
- `legacy/js/runtime/pids -> ../../../pids`
- `legacy/js/runtime/src/config -> ../../../../config`（补 `api-status-service` 与 `JevClient` 原有的 `../../config` / `../../../config` 相对深度）

覆盖的原始引用：`web-server.js` (`../config/default.json`)、`FourMemeFactorAggregator.js` (`../../config/rosters/**`)、`market-analysis/{cheat-snapshot,tpa-gate}.js`、`services/OnlineProfileBuilder.js`、`trading-engine/{core,pre-check,implementations}` (`../../../config|scripts`)、`web/services/{WalletAnalysisDataService,BuyPointSetService,api-status-service}.js`、`news-monitor/{config,index,logs}.js`、`narrative/**` 全部 `config/` 相对路径。

校验：除 6 个入口守卫文件（`main.js`、`run-engine.js`、`web-server.js`、`news-monitor/{index,cli}.js`、`narrative/engine/start.mjs`）外，267 个封存 JS/MJS 与 `HEAD` 原始字节**逐一相同**（含被 fixture `sourceSha256` 校验的 `tpa-gate.js`、`FourMemeFactorAggregator.js`）；270 个封存 JS/MJS 文件所有相对 `require`/`import` 解析失败数 = **0**；`require('./src/...')` 经符号链接加载 `PT333` / FA / tpa-gate 成功。

## 5. 验证结果

| 项 | 结果 |
|---|---|
| 6 个 shim / legacy 入口（无 env） | 全部 rc=2、打印封存提示 |
| `node --check`（main / run-engine / web-server / FA / news config / WalletAnalysisDataService） | SYNTAX_OK |
| 符号链接 require | `src/market-analysis/point-type-router.js` → PT333；`src/services/FourMemeFactorAggregator.js`、`src/market-analysis/tpa-gate.js` 加载成功 |
| 原始字节一致性 | 267 个封存文件与 `HEAD` 字节一致（仅 6 个入口守卫文件有头部插入） |
| Rust 全工作区 `cargo test --manifest-path rust/Cargo.toml --workspace --offline` | 242 个 test result 行全部 `ok`，0 failed / 0 FAILED（含 `wallet_profile_scoring_parity` 的 `sourceSha256` 校验、`fa_shared_constants_parity`、`t4i_fixtures_parity`、`richer-web w6_server`） |
| `_test_fa_factor_map_hot_path.cjs` | 7 passed / 0 failed（经符号链接 require FA） |
| 本地 Web（Rust） | `src/web/static` + `src/web/templates` 未动，服务不受影响 |
| 182 新实盘 `e6835fa4` | 隔离 worktree `/home/ubuntu/rm-live-cutover` 运行，未触碰 |

## 6. 文档同步

- `legacy/README.md`（§0.2 物理封存）、`legacy/js/manifest.json`（`phase3Seal`）
- `README.md`（旧 JS 封存段 + 目录树 + 实盘状态）
- `CLAUDE.md`（legacy 命令段、Rust 迁移状态、入口/live/Web/红线 8）
- 本报告 `docs/rust-migration/gates/rust-js-runtime-seal-report.md`

## 7. 回退（仅在明确指令下）

- 解除封存：`git revert <seal-commit>`（或 `git checkout legacy-js-final-20261225 -- main.js src`，需先处理已移动目录）。
- 不撤销封存、只临时跑旧 JS：按 §3 设置 `RICHER_ENABLE_LEGACY_JS=1`。
- 不删任何有数据的实验行；本次操作零 DB 写、零实验变更。
