# richer-js（Rust-first）

BSC four.meme + flap meme 币自动交易引擎（BSC-only）：数据驱动的代币发现、回测、虚拟/实盘交易与策略迭代工具链。

> **2026-12-25 起系统默认语言与默认入口为 Rust**（用户指令：「之后系统默认的语言是 Rust……整个系统的方方面面，都切换为 Rust」）。
> 旧 JS 运行时已**物理封存**至 `legacy/js/runtime/`（用户指令：「把已经迁移为 Rust 版本的 JS 原始代码封存吧，没有明确指令不要触发了」）；原入口 `main.js` / `src/run-engine.js` / `src/web-server.js` 现为拒绝型 shim（默认退出码 2），legacy 入口自身亦带封存守卫，只有显式 `RICHER_ENABLE_LEGACY_JS=1` 才可运行。详见 [legacy/README.md](legacy/README.md) 与 [封存报告](docs/rust-migration/gates/rust-js-runtime-seal-report.md)。
> Rust 迁移方案、覆盖矩阵、Gate 与 QA 台账：[docs/rust-migration/README.md](docs/rust-migration/README.md)；收拢报告：[docs/rust-migration/gates/rust-first-consolidation-report.md](docs/rust-migration/gates/rust-first-consolidation-report.md)。

## 默认入口（Rust）

先构建三个交付二进制（`richer-cli`、`richer-web`、`backfill-token-creates`）：

```bash
npm run build:rust
# 等价：
cargo build --release --offline --manifest-path rust/Cargo.toml \
  -p richer-cli --bin richer-cli -p richer-web --bin richer-web \
  -p richer-collector --bin backfill-token-creates
```

`bin/richer-cli` / `bin/richer-web` 会依次查找 `$RICHER_CLI_BIN` / `$RICHER_WEB_BIN` → `$CARGO_TARGET_DIR/{release,debug}` → `rust/target/{release,debug}`；找不到时打印构建命令并退出 127（不会回落到 JS）。`bin/richer-cli` 缺省把 `RJ_ROOT` 指向本仓库（显式 env 优先）；`bin/richer-web` 缺省注入 `--repo-root <repo>`（显式参数优先）。

| 用途 | 默认 Rust 入口 | 备注 |
|---|---|---|
| 引擎（虚拟/实盘） | `bin/richer-cli engine -e <id>`（`npm start -- engine -e <id>` / `npm run engine -- -e <id>`） | live 必须显式 `--approve-live`；支持 `--dry-run` / `--status` / `--force` / `--max-runtime-ms` |
| 启动实验（兼容旧 `main.js` 用法） | `bin/richer-cli start-experiment -e <id>`（`npm start -- start-experiment -e <id>`） | `engine` 的别名；live 需 `--approve-live` |
| 单实验直跑（virtual） | `bin/richer-cli run-engine -e <id>` | 拒绝 live |
| 回测 | `bin/richer-cli backtest -e <id> [--force] [--dry-run]`（`npm run backtest -- -e <id>`） | 三 token 宇宙通道（源实验 / 时间窗 / Case 集合） |
| 本地 Web | `bin/richer-web`（`npm run web`） | 本地 loopback only，默认 `127.0.0.1`；端口 `WEB_PORT`（缺省 3000，本地 `config/.env` 常规 3010）；**182 禁止启动 web** |
| 工具链 | `bin/richer-cli <tool> ...` | `clone-experiment` / `exp-cleanup` / `strategy deploy|derive-pack|migrate-debounce` / `case-sync` / `cheat-regression` / `golden-dog-miss` / `buy-point` / `build-token-profiles` / `build-wallet-profiles` / `build-gmgn-wallet-profiles` / `gmgn-token-forensics` / `exp-types` / `exp-window` / `backtest-token-case` / `noconv-tokens` / `build-sybil-clusters` / `build-machine-wallets-roster` / `scan-copy-trade-clusters` / `daily-parse` / `scan-unknown-factors` 等 |
| 对拍 / 状态 | `bin/richer-cli parity condition`、`bin/richer-cli status` | `status` 输出 `migrationStage = M7-rust-default`、`defaultLanguage = rust`、默认入口 |
| Rust 测试 | `npm test` / `npm run test:rust` | `cargo test --manifest-path rust/Cargo.toml --workspace --offline`（零 DB 零网络） |

`richer-cli web` 会委托同目录 `richer-web`（或 `RICHER_WEB_BIN`）；`richer-cli collector` 不是独立子命令（实时采集器内嵌于 `engine`，历史 TokenCreate 回填用 `backfill-token-creates`）。

完整子命令见 `bin/richer-cli --help` 与 `docs/rust-migration/README.md`。

## 旧 JS（已物理封存于 legacy/js/runtime；没有明确指令不触发）

JS 运行时已整体迁入 `legacy/js/runtime/`；默认入口、旧路径 shim 与 legacy 入口自身均 fail-closed（退出码 2），只有明确设置 `RICHER_ENABLE_LEGACY_JS=1` 才可运行：

| 项 | 封存状态 | 说明 |
|---|---|---|
| `main.js`、`src/run-engine.js`、`src/web-server.js` | 拒绝型 shim | 原始实现在 `legacy/js/runtime/`；直接调用打印「已封存」并 exit 2；只有 `RICHER_ENABLE_LEGACY_JS=1` 才转发 legacy；默认使用上表 Rust 入口 |
| `src/narrative/**`（`npm run narrative-engine`）、`src/news-monitor/**` | 已封存（Gate 0 不迁移） | 实现移入 `legacy/js/runtime/src/{narrative,news-monitor}`；`package.json` 脚本指向 legacy 路径，守卫默认 refuse；叙事 worker 不在生产运行 |
| `src/` 后端运行时目录 | 兼容符号链接 → `legacy/js/runtime/src/**` | context 文件物理位置已在 legacy；链接仅用于 oracle / parity 录制 / 旧脚本 require 保真（`scripts/rust-parity/**` 等按原路径读取内容与哈希） |
| `src/web/static/**`、`src/web/templates/**` | **仍为现役前端资产（未封存）** | 由 Rust `richer-web` 原样服务；`legacy/js/runtime/src/web/{static,templates}` 以符号链接指回此现役目录 |
| `scripts/**`、`test/**`、`scripts/rust-parity/**`、`config/**` | oracle / fixtures / recorders | Rust 对拍、回归依赖；旧 JS 单测/零引用 tmp 脚本已归档 `legacy/js/test/`、`legacy/js/scripts-tmp/`（见 `legacy/README.md`；`test/` 仅留少量 Rust parity/切换 + Agent Team 核心测试） |
| `npm test` | **Rust 默认测试** | `cargo test --manifest-path rust/Cargo.toml --workspace --offline`（零 DB 零网络） |
| `npm run test:js-legacy`（`plugins/strategy-loop/scripts/test-runner.cjs --legacy`） | 旧 JS oracle 测试（冻结归档） | 冻结旧单测在 `legacy/js/test/`（相对路径需 `legacy-js-final-20261225` tag 或按需恢复，见 `legacy/js/test/README.md`）；`node test/_test_*.cjs` 仅保留少数 Rust parity/切换/Agent Team 测试 |

- Gate 0 明确不迁的模块：**叙事分析引擎 / Jev v1 / gang / legacy preBuy / 默认关的 GMGN 服务 / OPB 在线分类 / news-monitor**；旧代码封存留档不改、默认禁止触发。
- 封存/回退方式、兼容链接与显式启用命令：[legacy/README.md](legacy/README.md)（机器可读清单：`legacy/js/manifest.json`；封存报告：`docs/rust-migration/gates/rust-js-runtime-seal-report.md`）。
- 跑批器 `scripts/tmp-run-backtests-serial.sh` / `scripts/run-backtests-parallel.cjs` 默认 Rust 引擎（`ENGINE=rust` / `--engine=rust`），回退 `ENGINE=js` / `--engine=js`（`RICHER_CLI_BIN` 或 `WT/rust/target/release/richer-cli`，缺失/过期自动离线构建；main `3b996f18f` 已接线）。
- **实盘已切 Rust**：2026-12-25 生产 live 已由 Rust 运行（旧 `a000d92c` 已完成真实买卖验证并经 SIGTERM 优雅停止；当前新实盘 `e6835fa4-4f6a-4f34-8153-f7ab8c905c74` 运行于 Rust，详见 `docs/rust-migration/gates/m5-new-live-e6835fa4-report.md`）。

## 配置

1. 复制环境变量模板并填写（见 `config/.env.example`）：
   ```bash
   cp config/.env.example config/.env
   ```
   需要 `SUPABASE_URL`、`SUPABASE_SERVICE_KEY`（远程脚本/Rust 工具强制 service key；anon 对 `wss_price_ticks`/`wss_events`/`strategy_library` 会被 RLS 静默过滤）、`ANKR_WS_URL` / `ANKR_API_KEY`、`AVE_API_KEY`、`ENCRYPTION_KEY` 等。
2. 策略、点位类型、名单与引擎参数：`config/default.json`、`config/rosters/**`、`config/strategy-packs/**`（策略包本体以 `strategy_library` 库表最新版为准）；叙事配置 `config/narrative-engine.json`（Gate 0 legacy）。

## 目录结构

```
bin/                  Rust-first 启动器（richer-cli / richer-web）
rust/                 Cargo workspace（11 crates）+ fixtures
  crates/richer-core     比较器 / Decimal / jsnum / launch-price / 共享叶子
  crates/richer-strategy ConditionEvaluator / StrategyEngine / point-type router / gate0
  crates/richer-fa       FourMemeFactorAggregator（490 因子键）
  crates/richer-analysis buy-point / TPA / sell-gate / cheat / factor checks / 名单工具库
  crates/richer-backtest 回测引擎 / TickCache / WriteBuffer / Stats / 跑批器
  crates/richer-collector WSS 采集核心 / external-market / backfill-token-creates
  crates/richer-engine   AbstractEngine / 引擎实现 / traders / live adapters / signer
  crates/richer-web      本地 Web 后端
  crates/richer-cli      统一 CLI / 跑批 / M3 工具 / parity
legacy/               旧 JS 归档（README.md、js/manifest.json、runtime/ 封存运行时、test/、scripts-tmp/）
main.js               旧 JS 入口封存 shim（默认 exit 2；实现见 legacy/js/runtime/main.js）
src/                  兼容符号链接 → legacy/js/runtime/src（web/static + web/templates 仍为现役前端资产）
scripts/              工具 JS 参考 / 回归集 / rust-parity 录制器（oracle 资产）
test/                 保留的少量 Rust parity/切换/Agent Team 测试
config/               配置、名单、知识库
docs/                 台账、runbook、rust-migration 规格/覆盖矩阵/Gate 证据
plugins/              Agent Team（strategy-loop / rust-migration）
migrations/           历史 DDL 留档
```

## 文档入口

- 项目规则与操作红线：`CLAUDE.md`
- Rust 迁移总览：`docs/rust-migration/README.md`（`active-surface.md`、`ledger.json`、`pointtype-arm-matrix.json`、`route-matrix.json`、`test-matrix.json`、`divergence.json`、`specs/`、`gates/`）
- 本次 Rust-first 收拢报告：`docs/rust-migration/gates/rust-first-consolidation-report.md`
- JS 运行时物理封存报告：`docs/rust-migration/gates/rust-js-runtime-seal-report.md`
- 旧 JS 归档与回退：`legacy/README.md`
- 交易/叙事/作弊盘/买入点位台账：`docs/*台账.md`、`docs/当前最优买卖策略.md`
- 实盘验收：`docs/live-acceptance-runbook.md`

## 注意事项

- 本项目为自动化交易研究/执行系统；历史回测不代表未来收益，加密资产交易风险极高。
- 不删有数据的实验行（DB 级联会删除 `wss_price_ticks` 历史数据）；不打印/不落库 secret 明文。
- 本地不跑重查询/重实验（Supabase 全表扫描走远程服务器），182 禁止起 web。
- 本仓库默认 BSC-only；其它链历史实验可读，交易/配置查询非 BSC 拒绝。

## License

MIT
