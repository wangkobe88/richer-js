# QA 独立文档级复验：M5 bridge N-R1 文档合并回归修复（轮次 1 `04971dfca` → 轮次 2 `2ad5b117e` → 最终 `af64b26d1`）

- 验证人：rm-qa
- 日期：2026-12-25
- 被测提交：`04971dfca74432525375c485541c4fad5ed71a3e`（父 `1402927225b2f8185419ba7c4b4b634e7ee497d0`；提交说明 `docs(rust-migration): fix QA N-R1 doc merge regression (restore M5 bridge appendix + section refs §15.7)`）
- 对照基线：分支 `772055e78` 的 `docs/rust-migration/README.md` 与 M5 修复正文、`ed46705a2`（合并结果）、前序报告 `140292722:docs/rust-migration/gates/qa-m5-engine-collector-bridge-reverify.md`（N-R1 判 FAIL）
- 隔离快照：`git worktree add -b qa/m5-bridge-docs-reverify /private/tmp/qa-m5-bridge-docs-reverify 04971dfca`（只提交本报告，不 push，不改 main）
- 范围与环境：仅文档级复验 N-R1；不重跑全量测试、不改代码、零 DB/网络。macOS Darwin arm64；git 2.39.3；node v23.4.0。复验时主仓 `main` 已由并行同步推进到 `f38944729`（含 `04971dfca`，后两个提交为 M3 tools specSha/文档小更新，未触及本报告发现的 collector-core / external-market / traders-live 位置）；本报告结论锚定被测提交 `04971dfca`。
- **结论（轮次 1，对象 `04971dfca`）：FAIL（范围限定：仅 N-R1 文档级复验；不构成代码/测试/ Gate 结论）** —— 代码/测试/fixtures 未被改动、README M5 附录三节已恢复且标题已更新，但 N-R1 仍有未闭合的文档残留：前序报告点名的 `collector-core.md §15.7` N10「本 §15.5/15.6」未改；恢复后的 README M5 附录新增两处指向 `collector-core §15.6`（应为 §15.7）；附录残留句仍写「已修复待复验」；多处状态标题仍写「待复验」。
- **复验轮次 2（对象 main `2ad5b117e`，历史记录，见 §4）：FAIL（范围限定：仅 N-R1 文档级复验；不构成代码/测试/ Gate 结论）** —— 轮次 1 的 N-R1-1/2/3 均已闭合；但 `2ad5b117e` 把 README M4 残余收口节两处应指向 collector-core §15.6 的引用误改为 §15.7（§15.6=M4 残余、§15.7=M5 bridge 修复），仍属 N-R1 同类的章节引用错位；其余 README 顶部 PM r5 陈旧项按约定属待 PM r6 同步、不阻断 N-R1。
- **最终复验（轮次 3，对象 main `af64b26d1`，见 §5）：PASS（范围限定：仅 N-R1 文档级复验；不构成代码/测试/ Gate 结论）** —— `cd567b59e` 已把 README M4 残余节两处引用改回 `collector-core §15.6`，`af64b26d1` 把 DIV-M4-006 README 状态同步为 `divergence.json` 的 accepted-lead；N-R1 全部残留项闭合，无新增文档回归，未改代码/测试/fixtures；PM r6 顶部陈旧项仍仅作非阻断记录。

## 1. 检查项与证据（轮次 1，对象 `04971dfca`）

| 检查项 | 结论 | 证据（@ `04971dfca`） |
|---|---|---|
| 改动范围仅文档 3 文件 | PASS | `git diff --stat 140292722..04971dfca`：仅 `README.md`（+5/-4）、`external-market.md`（+1/-1）、`traders-live.md`（+2/-2）；`git diff --name-status` 无代码/测试/fixtures 命中 |
| README M5 附录三节恢复 | PASS（有残留） | 第 207/208/209 行已恢复分支 `772055e78` 的「独立 QA 首轮结论」「QA B1 + N 修复」「残留缺口（诚实，修复后更新）」三节，内容与分支一致 |
| README M5 附录标题/正文反映 reverify + 不标 Gate | 部分 FAIL | 第 202 行标题已写「独立 QA 复验：B1/N1–N9/N11 闭合，仅 N10 文档合并回归〔N-R1〕已修；不构成 Gate 4/5」；第 208 行已写「独立 QA 复验 B1/N1–N9/N11 闭合，仅文档合并回归 N-R1 已修；不标 Gate」；但第 209 行末尾仍写「**独立 QA 首轮 FAIL 已修复待复验**；不构成 Gate 4/5」，与标题/第 208 行矛盾且陈旧 |
| README M5 附录无旧 `in_QA`/未开始 | PASS | 第 202–209 行无「独立 QA 尚未开始/未开始/未 PASS（in_QA）」；旧计数 `5/2/21、93 suites/839 passed` 仅留在第 206 行且明确标注「交付自测数据，非独立 QA」（属历史交付口径，非现行 QA 结论）；第 208 行新计数 14/4/22、877 passed |
| README M5 附录§引用正确 | FAIL | 第 208 行恢复自分支的文本仍有 2 处 `collector-core §15.6`（「列于 collector-core §15.6 待 Lead」「详见 collector-core §15.6。」）——合并后 §15.6 是 M4 残余，M5 B1 修复/候选在 §15.7，应改§15.7 |
| external-market / traders-live 引用改 §15.5/§15.7 | PASS | `external-market.md` 第 1366 行「回归见 collector-core §15.5/§15.7」；`traders-live.md` 第 1717/1718 行均「collector-core §15.5/§15.7」；r8/`§15.6` 引用（external-market 第 1368 行）仍正确指向 M4 残余 N15/DIV-M4-006 |
| collector-core §15.6/§15.7 存在、编号无冲突、内容/标题正确 | 部分 FAIL | 第 15.1–15.7 章节各仅一次、无重复编号；§15.6 第 1359 行=M4 残余收口（DIV-M4-006/N15/O1–O2），§15.7 第 1367 行=M5 B1+N 修复，正文正确；**但 §15.7 第 1382 行 N10 仍写「本 §15.5/15.6」**（合并后应§15.5/§15.7，前序报告 §8 N-R1 明确点名，修复提交未改 `collector-core.md`）；且 §15.5 第 1330 行、§15.7 第 1367 行标题仍标「待独立 QA 复验」 |
| README M4 残余引用 §15.6 正确 | PASS | README 第 211–216 行 M4 残余收口节（DIV-M4-006/O1–O2）两处「详见 collector-core §15.6」正确（内容确在 §15.6） |
| README 顶部状态/待办/并行分支等 PM r5 陈旧记录（已知待 PM r6） | 记录（非单独判定依据） | 最后同步行第 4 行仍 PM sync r5；M4 行第 14 行仍「修复 `772055e78` 已合入待复验」+ 正文「独立 QA 尚未开始/未 PASS（in_QA）」+ 旧 839 + 已闭合缺口；M5 行第 15 行左格已更新但正文仍「独立 QA 未开始/未 PASS（in_QA）」+ 旧 5/2/21/839 +「bridge 残余」+「SIGINT/SIGTERM（N4）」；第 23/29/30–31 行（阻塞与下一步 4/5）、43/44/46 行、169/170 行、178 行仍 in_QA/待复验/已闭合缺口。属已知 PM r6 统一同步项，但 M5 行左右自相矛盾，且前序 N-R1 修复建议本含「同步更新全 README 的 M5 bridge 状态（避免旧 in_QA）」未完成 |
| 未标 Gate | PASS | README 附录/相关 spec 均明示不构成 Gate 4/5 或 M4/M5 Gate；无 Gate 完成宣称 |

## 2. 逐项发现（轮次 1 @ `04971dfca`，已由 `2ad5b117e` 闭合，详见 §4）

- **N-R1-1（前序已点名、未修）**：`docs/rust-migration/specs/richer-collector/collector-core.md:1382`（§15.7 N10）仍为「本 §15.5/15.6」，合并后 §15.6 已重编号为 M4 残余，应改为「本 §15.5/§15.7」。修复提交未触碰 `collector-core.md`。
- **N-R1-2（恢复分支文本引入的错位）**：`docs/rust-migration/README.md:208` 含两处 `collector-core §15.6`（「列于 collector-core §15.6 待 Lead」「详见 collector-core §15.6。」），应指向 §15.7。分支 `772055e78` 当时 §15.6 即 M5 修复，合并重编号后直接抄回未改。
- **N-R1-3（正文状态陈旧/自相矛盾）**：`README.md:209` 末尾仍写「独立 QA 首轮 FAIL 已修复待复验」，而标题第 202 行与第 208 行已写 reverify 闭合/N-R1 已修；同时 `collector-core.md:1330`（§15.5）、`collector-core.md:1367`（§15.7）、`external-market.md:1363`（r7）、`traders-live.md:1712`（§14）标题仍标「待独立 QA 复验/待复验」。
- **N-R1-4（全 README 状态未同步，PM r6 已知项）**：见上表；即使将顶部状态行视为 PM r6 统一同步项，M5 行第 15 行左格已更新而正文仍写 in_QA/旧计数，直接削弱 M5 bridge 状态清晰度。

## 3. 结论与建议（轮次 1）

- **结论：FAIL（范围限定：仅 N-R1 文档级复验；不构成代码/测试/ Gate 结论）**。代码/测试/fixtures 零改动、M5 附录三节已恢复、external-market/traders-live 引用已修、§15.6/§15.7 编号无冲突，但上述 N-R1-1/2/3 属于 N-R1 的文档合并回归/交叉引用/状态诚实残留，故不能判 N-R1 闭合。
- 建议修复（纯文档，改后可直接再复验或由 PM r6 一并收口）：
  1. `collector-core.md:1382`「本 §15.5/15.6」→「本 §15.5/§15.7」；
  2. `README.md:208` 两处「collector-core §15.6」→「§15.7」；
  3. `README.md:209`「已修复待复验」→ 复验闭合表述（与第 202/208 行一致）；
  4. 同步各节标题「待复验/待独立 QA 复验」状态，并由 PM r6 统一清理 README 第 4/14/15/23/29/30–31/43/44/46/169/170/178 行的 bridge `in_QA`/旧计数/已闭合缺口残留。
- 本报告仅文档级复验；不构成 M4 Gate 4 / M5 Gate 5，无真实 ANKR/DB/发单/182 影子验证。

## 4. 复验轮次 2：对象 main `2ad5b117e`（N-R1 残留修补复验）

- 对象：`2ad5b117e47e0ec9da9263e80f72f1739e0d9233`（父 `f38944729`；提交说明 `docs(rust-migration): close N-R1 doc reverify residuals (§15.7 refs, bridge status headings/rows)`）；复验分支已 rebase 至该提交。
- 范围：`git diff --stat 2ad5b117e^..2ad5b117e` 仅 4 个文档（`README.md` +5/-5、`collector-core.md` +3/-3、`external-market.md` +1/-1、`traders-live.md` +1/-1）；无代码/测试/fixtures 改动；仅文档级复验，零 DB/网络、未重跑测试。
- **结论（对象 `2ad5b117e`）：FAIL（范围限定：仅 N-R1 文档级复验；不构成代码/测试/ Gate 结论）** —— 轮次 1 全部 N-R1-1/2/3 已闭合，但修补时对 README 做过宽 `§15.6→§15.7` 替换，把 M4 残余收口节两处**本应保持 §15.6** 的引用误改为 §15.7，构成新的 N-R1 同类章节引用错位回归，故 N-R1 仍未完全闭合。

### 4.1 已闭合项

| 轮次 1 残留 | 状态 | 证据（@ `2ad5b117e`） |
|---|---|---|
| N-R1-1 collector-core §15.7 N10「本 §15.5/15.6」 | 闭合 | `collector-core.md:1382` 已改为「本 §15.5/§15.7」；§15.5 第 1330 行、§15.7 第 1367 行标题已更新为「已合并 `ed46705a2`；独立 QA 复验 B1/N1–N9/N11 闭合（文档 N-R1 已修）」 |
| N-R1-2 README:208 两处 §15.6 | 闭合 | `README.md:208` 现为「列于 collector-core §15.7 待 Lead」「详见 collector-core §15.7。」（该行 §15.7×2、§15.6×0） |
| N-R1-3 README:209「待复验」+ 各节标题 | 闭合 | `README.md:209` 已改为「独立 QA 首轮 FAIL 已修复并复验（B1/N1–N9/N11 闭合；文档 N-R1 已修）」；`external-market.md:1363` r7、`traders-live.md:1712` §14 标题均已更新为已合并 `ed46705a2` + 复验闭合（文档 N-R1 已修）；README 第 202 行标题/第 208 行正文同步一致，均不标 Gate |
| external-market / traders-live §引用 | 保持正确 | `external-market.md:1366`「collector-core §15.5/§15.7」、r8 第 1368 行 §15.6（M4 残余 N15/DIV-M4-006）正确；`traders-live.md:1717/1718` 均「§15.5/§15.7」 |
| collector-core §15.6/§15.7 编号与正文 | 保持正确 | §15.6（第 1359 行 M4 残余收口）与 §15.7（第 1367 行 M5 B1+N 修复）并存，15.1–15.7 无重复编号；§15.7 N10 正文与实现一致 |
| README M4 行状态 | 闭合 | 第 14 行左格/正文已更新为「修复 `ed46705a2` → 独立 QA 复验 B1/N1–N9/N11 闭合（文档 N-R1 已修）」，移除旧 in_QA/已闭合缺口；M3 行与 M3 阻塞项亦同步为 QA PASS/PM r6 注记 |

### 4.2 仍缺项（N-R1 本体，阻断闭合）

- **N-R1-5（新回归，README M4 残余节 §引用错位）**：`docs/rust-migration/README.md:213`（DIV-M4-006 条目「详见 collector-core §15.7」）与 `docs/rust-migration/README.md:216`（M4 O1/O2 评估「详见 collector-core §15.7」）——两者描述的是 M4 残余收口内容，实际位于 `collector-core.md §15.6`（§15.6 第 1359 行=M4 残余；§15.7 是 M5 bridge B1 修复），应保持/改回 **§15.6**。`04971dfca` 时这两处本为 §15.6（轮次 1 核对 PASS），`2ad5b117e` 的全 README `§15.6→§15.7` 替换误伤；与 `external-market.md:1368` 仍写 §15.6 也不一致。前序检查项「README M4 残余部分引用 §15.6 仍正确」因此转 FAIL。

### 4.3 PM r6 非阻断记录（按协调约定不阻断 N-R1）

- README 第 4 行仍 PM sync r5 最后同步；第 15 行 M5 行左格已更新但正文仍「独立 QA 未开始/未 PASS（in_QA）」+ 旧 5/2/21/839 +「bridge 残余」；第 23 行并行分支、43/44 行树、46 行 M5 engine CLI、169 行 M5 bridge 残余清单、170 行 WIP、178 行 M4 fix 注记仍有 bridge `in_QA`/旧计数/已闭合缺口。属已知待 PM r6 统一全量同步项，不计入本轮 N-R1 判定，但 M5 行左右仍自相矛盾，建议 r6 一并清理。m2-coverage 等 M2 旧项与本轮无关。

### 4.4 轮次 2 修复建议与结论

- 唯一 N-R1 本体缺口：`README.md:213`、`README.md:216` 两处「详见 collector-core §15.7」→「详见 collector-core §15.6」（纯文档两处，改后文档级复验即可判 PASS；其余 M5/15.5/15.7 引用与 M4 行状态已正确）。
- **复验轮次 2 结论（对象 `2ad5b117e`）：FAIL（范围限定：仅 N-R1 文档级复验；不构成代码/测试/ Gate 结论）**。无代码/测试/fixtures 改动、无 Gate 宣称、零 DB/网络。

## 5. 复验轮次 3（最终）：对象 main `af64b26d1` — N-R1 闭合 PASS

- 对象：main `af64b26d15274327545c37c3999e3927203de2f1`（父 `cd567b59e08e8ab8a1fb63eadce818101d414403`；复验分支已 rebase 至该提交）。
- 增量：`cd567b59e`（`README.md` +1/-1：DIV-M4-006 与 M4 O1/O2 两处「详见 collector-core §15.7」→「§15.6」）；`af64b26d1`（`README.md` +1/-1：DIV-M4-006 README 状态「待 Lead/PM 裁定」→「`divergence.json` 已 accepted-lead，Lead ruling 2026-12-25」）。`git diff --name-status 2ad5b117e..af64b26d1` 仅 `docs/rust-migration/README.md`，无代码/测试/fixtures；零 DB/网络，未重跑测试。

### 5.1 N-R1 逐项闭合核对

| 项 | 状态 | 证据（@ `af64b26d1`） |
|---|---|---|
| 轮次 2 缺口 N-R1-5：README M4 残余节 §引用错位 | 闭合 | `README.md:213`（DIV-M4-006）与 `README.md:216`（M4 O1/O2）均已改回「详见 collector-core §15.6」；与 `collector-core.md:1359` §15.6（M4 残余收口）、`external-market.md:1368` r8 §15.6 一致 |
| README M5 附录 §引用 | 闭合 | `README.md:208` 「列于 collector-core §15.7」+「详见 collector-core §15.7」；README 全文 §15.6 仅 213/216（M4 残余）正确命中，无 §15.5/15.6 残留 |
| collector-core §15.5/§15.6/§15.7 | 闭合 | §15.5（1330）与 §15.7（1367）标题均标「已合并 `ed46705a2`；独立 QA 复验 B1/N1–N9/N11 闭合（文档 N-R1 已修）」；§15.6（1359）=M4 残余、§15.7（1367）=M5 B1+N 修复，15.1–15.7 编号唯一无冲突；§15.7 N10（1382）「本 §15.5/§15.7」 |
| external-market / traders-live | 闭合 | r7（1363）与 §14（1712）标题已更新为已合并 `ed46705a2` + 复验闭合（文档 N-R1 已修）；external-market 1366、traders-live 1717/1718 均为 `collector-core §15.5/§15.7`；r8 §15.6（M4 残余）正确 |
| README M5 附录标题/正文/状态 | 闭合 | 标题 202、第 208 行、第 209 行「独立 QA 首轮 FAIL 已修复并复验（B1/N1–N9/N11 闭合；文档 N-R1 已修）」一致；第 207/208/209 行三节齐全；附录无 `in_QA`/未开始；旧计数 5/2/21/839 仅在第 206 行且标注「交付自测数据，非独立 QA」；均不标 Gate |
| README M4 行 / DIV-M4-006 状态与 divergence 一致 | 闭合 | 第 14 行已更新为 `ed46705a2` 修复 + 复验闭合；DIV-M4-006 README 状态 accepted-lead 与 `docs/rust-migration/divergence.json:358-362`（`status: accepted-lead (Lead ruling 2026-12-25 ...)`）一致 |
| 代码/测试/fixtures 零改动 | PASS | 合并验证链 `2ad5b117e..af64b26d1` 仅 README；此前 `04971dfca` / `2ad5b117e` 亦仅文档提交 |
| 不标 Gate | PASS | README 与三 spec 均明示不构成 Gate 4/5 / M4/M5 Gate；无 Gate 完成宣称 |

### 5.2 PM r6 非阻断记录（按协调约定不计入 N-R1 判定）

- README 第 4 行仍「PM sync r5」最后同步；第 15 行 M5 行正文仍「独立 QA 未开始/未 PASS（in_QA）」+ 旧 5/2/21/839 +「bridge 残余」（与左格已更新状态不一致）；第 22/23 行并行分支、43/44 行树、46 行 M5 engine CLI、89 行命令注记、170 行 WIP、178 行 M4 fix 注记仍有 bridge/M3 旧 in_QA 或旧计数描述；M4 残余节标题仍写「未合 main / 未 push」。均属已知待 PM r6 统一同步，不构成 N-R1 本体矛盾。
- 另记非阻断历史措辞：`collector-core.md:1359` §15.6 标题「未改 `divergence.json`」为当时历史描述（DIV-M4-006 后续已 accepted-lead）；不影响当前引用正确性。

### 5.3 最终结论

- **最终结论（对象 main `af64b26d1`）：PASS（范围限定：仅 N-R1 文档级复验；不构成代码/测试/ Gate 结论）**。轮次 1/2 报告的 N-R1-1..N-R1-5 全部闭合；README M5 附录三节、标题/正文状态、§15.5/§15.6/§15.7 交叉引用、collector-core 编号与标题、M4 残余 §15.6 引用、DIV-M4-006 accepted-lead 一致性均核对通过；无代码/测试/fixtures 改动、无 Gate 宣称、零 DB/网络。
- 残余仅 §5.2 所列 PM r6 顶部/周边陈旧同步项（非阻断）。本报告仅文档级复验；不构成 M4 Gate 4 / M5 Gate 5，无真实 ANKR/DB/发单/182 影子验证。
