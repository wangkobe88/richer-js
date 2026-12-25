# legacy/js/scripts-tmp — 零引用历史 tmp 脚本归档（冻结，非默认）

> 归档日期：2026-12-25（cleanup phase 2）。
> 来源：`legacy/js/d-tmp-zero-ref.txt` 的 588 个「在已跟踪文本中零外部引用」的 `scripts/tmp-*` 候选中，
> **584 个**已用 `git mv` 移入本目录（保留原文件名；清单见 `../scripts-tmp-manifest.txt`）。

## 为什么留 4 个在 `scripts/`

重新 grep 后以下 4 个在归档时仍被 `scripts/` 中保留脚本或 `strategy-loop-runs/` 文本引用，
因此保留在 `scripts/`（不移动，避免破坏引用）：

- `scripts/tmp-sell-arrival-timeline.cjs`（近期只读复盘脚本；`strategy-loop-runs/` findings/messages 引用；无等价 Rust CLI，保留 JS）
- `scripts/tmp-a79e-cross.cjs`（被 `scripts/tmp-jg32c-shape.cjs` 注释引用）
- `scripts/tmp-t313-pack.cjs`（被 `scripts/tmp-t313-patch-registry.cjs` / `scripts/tmp-t313-stage3.sh` 等引用）
- `scripts/tmp-t313-run-one.sh`（被 `scripts/tmp-t313-stage-variant.sh` / `scripts/tmp-t313-stage3.sh` 等引用）

`scripts/tmp-*` 剩余 88 个（84 个原非零引用 + 上述 4 个）仍留在 `scripts/`，请勿按文件名批量清理。

## 冻结/运行说明

- 本目录是**历史一次性研究/排障/冒烟脚本归档**，不参与任何现行默认流程；**不要**当作现行工具运行。
- 归档脚本中可能存在对旧路径 `scripts/tmp-*.cjs`（包括本目录其他归档脚本）的调用/引用；
  移动后这些路径不再指向原位置（历史脚本保持原文，不做批量改写）。
- 需要运行某个历史脚本请切冻结 tag `legacy-js-final-20261225`（由 Lead 创建），或在临时 worktree 中恢复原路径。
- 现行/近期脚本已逐步切 Rust 默认：见 `scripts/lib/richer-tool-dispatch.cjs` 与
  `docs/rust-migration/gates/rust-cleanup-phase2-report.md`。
