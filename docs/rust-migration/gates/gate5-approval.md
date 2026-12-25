# Gate 5 审批记录（代理审批，用户 2026-12-25 授权）

- 日期：2026-12-25
- 审批人：rm-lead（按用户 2026-12-25 明确授权：「测试通过以后，我建议直接替换实盘实验（我迟早也要替换），只是注意额度要对齐」「继续推进，完成后直接切换实盘」；以及 Gate 1–7 代理审批授权「如果你这边认为已经做到位了，就可以通过，之后发现问题再改就好」）
- 范围：M5 交易引擎 / 实盘执行（`richer-engine` + `richer-cli` + 实盘生产切换）
- 结论：**通过（范围限定，残余留档接受）**。M5 引擎核心/交易器/编排/生产适配器/桥接/SIGINT-B-LIVE-2/R1 时序修复均已独立 QA PASS（范围限定）；**生产 live `a000d92c` 已于 2026-12-25 09:01Z 直接切换 Rust 引擎并实测真实买入+卖出闭环、额度精确、完整性 0/0/0**；残余项留档接受，列为后续观察/收口项。

## 证据

- **M5-T9 / 核心切片 / 交易器 / 编排 / 生产适配器 / CLI / 桥接 / SIGINT**：沿用 r5–r7 的 QA PASS（范围限定）链；bridge FAIL B1 → fix `ed46705a2` → 复验 B1/N1–N9/N11 闭合 → 文档级复验 PASS（N-R1 closed；97 suites/894 passed）；SIGINT/SIGTERM `a2aa0152a` → QA PASS 范围限定（917/0/0；N1–N6）；纯 Rust secp256k1 signer、dotenv parity、M4 residuals 均 QA PASS；Lead 裁定 `DIV-M5-SIGNAL-001/002` accepted-lead、`DIV-M5-B1-ORDER` closed-lead、`DIV-M5-N7-SERVICEKEY` accepted-lead；M5 live TPA tick 缓冲按用户 2026-12-25 裁定不扩大战线。
- **B-LIVE-2（停止/定期 stats ERROR）**：`1442218bf`（`richer-cli/src/engine_stats.rs` 生产 `ProdStatsProvider` 注入 + `engine.rs` wiring + `m5_live_stats_provider.rs` 5 tests + `m5_engine_cli` 回归锁）→ 合并 `f414fd0f0`；报告 `m5-live-zero-trigger-fix-report.md`（`8bc79d26a`）；独立 QA `qa-m5-live-stats-provider-verification.md`（`777355419`/合并 `5518c2975`）**PASS（范围限定）**：974 passed / 0 failed / 0 ignored，6/6 tamper，182 虚拟影子 `5dec39ed` stats 写入 22 次 / ERROR=0 / 9 键非 null。
- **B-LIVE-1 / R1（live 触发时序滞后 + FA 11 名单缺失）**：`fee700b96`（live 非阻塞 RPC 池：quote SWR/Refresh、helper token-quote、FourMeme launch-price quote、resolver HTTP fallback 全部移出 pump + FA 11 名单加载 + G4 启动摘要）+ `3b436ffff`（`market_regime_snapshots` 整数按 JS JSON 语义编码）→ 合并 `085ee1212`；报告 `m5-live-trigger-timing-report.md`（`6999aa94b`）；独立 QA `qa-m5-live-r1-timing-verification.md`（`0e57bcdf2`/合并 `4234e11b6`）**PASS（范围限定）**：988 passed / 0 failed / 0 ignored（108 测试二进制），`-D warnings` 0，6/6 tamper；182 12min 虚拟影子 `3813b551` 与生产 JS live 同窗对照 7 条 BUY 同 token/同腿对齐（`UNMATCHED_RUST_N=0`），稳态 4 条延迟 `+12/+15/+222/+562ms`、因子逐键一致、门拒码一致；R1 名单全部非零（famous 7/7、smart 6/7、machine 7/7、sybil 6/7、notorious 7/7、P27 恢复触发）；QA 结论 **条件 GO**。
- **生产 live 直接切换（运行报告 `m5-prod-live-cutover-run-report.md`，commit `f9f05d102`）**：
  - 用户授权直接替换实盘实验（同 id 不新建行；额度对齐）；2026-12-25 09:01:12Z 对生产 JS live `a000d92c-a5d9-46f2-96e1-b69de60ad3cc`（PID 3741395）发 `SIGTERM`，2s 内优雅停止、锁释放、无残留；停止前 FIFO 无持仓，钱包余额 0.623349686743977445 BNB。
  - 09:01:1xZ Rust `--dry-run --approve-live --force` 通过：11 名单（351/51/41/5/213/1734/829/6/5271/0/0）、G4 摘要（v185/479f3109、11 买腿/40 卖腿、卡牌 true perCardBNB=0.001、12/29 类型、SPT8 7、PT333/CF1/FP183/AF3/BPF3）、FA preFilter 11 区间、live 交易器就绪、持仓恢复 0 代币；09:01:27Z 启动 Rust 生产 live（PID **4001849**，实例锁匹配）；DB `started_at=09:01:33.933Z`、`status=running`。
  - 启动完成：双 collector 订阅确认；TokenCreate 回填；流式 quote-map `3,831,479 条 → 非BNB计价=705,357 水位=141381023`；回放 events=12；`回放缺口暂存重放 305 条（换算=71）` 全量重放；无强制重连。
  - **首笔真实买入 09:07:40Z**：CZbunny（Flap Portal `swapExactInput` PCS quote 换算），`input_amount=0.004 BNB`（=4 卡×0.001），`output_amount=151,188.29470986244`，`cardTrade={before:0,cards:4,after:4}`，`pointType=market_maker_regular_pit`（PT333），tx `0x9878b0f162607bde229a7d582f8a64ddfadba8b02119c046f6f8c8cc4cf695d2`。
  - **首笔真实卖出 09:08:11Z**：CZbunny 全清 `output_amount=0.006240325553433034 BNB`，`cardTrade={before:4,cards:4,after:0}`，tx `0xbcd8b7737786d6342667ad4c68b2c5ff8a3eb0ed8d82e6715a6fc98c5238c3f5`；本回合毛收益 +0.0022403 BNB（未扣 gas）。
  - 额度对齐运行期断言全 PASS：单笔 0.004 BNB、卡账本 4→0、策略包 v185/PT333/FP183/CF1/AF3/BPF3/SPT8、12 激活点位/11 买腿/40 卖腿、名单 11 条计数、reserve 0.01/滑点 20%/gas 竞价 4×/0.2 gwei 起/上限 10 gwei/高税 300bps、买信号帽 15/冷却 3000ms/去抖 200ms/1000ms。
  - 09:09:12Z 完整性三条 `[ERROR]=0 / 落库失败=0 / 因子门异常=0`；Rust 进程存活 RSS ~763MB；无 JS 引擎进程并发。
  - 运行二进制来源：182 隔离 worktree `/home/ubuntu/rm-live-cutover`（detached `085ee1212`，含 `fee700b96`、`3b436ffff`、`1442218bf`）；release `richer-cli` sha256 `cbf51d4f6df5e3a158f6ac42c23ef96c43ef6b85d3e755e5b9235c7a5e9a1959`；`status` 打印 `migrationStage=M7-rust-default/defaultLanguage=rust`。**182 主树 `/home/ubuntu/richer-js` HEAD 仍为 `3edb9f6e3` 未动；生产运行来自隔离 worktree 的 `085ee1212` 构建产物 + 上述二进制 sha（并非主树 HEAD）**。
  - 实验行全部保留：`a000d92c`（live，running）、canary `2cc7a481`（stopped）、虚拟影子 `5dec39ed`/`e707a813`/`3813b551`/`32760c4b`（stopped）；未删任何实验行/交易/信号。
  - 回滚路径保留：单次 `SIGTERM 4001849` → 确认 stopped/锁释放 → 182 主树 `node main.js start-experiment -e a000d92c… --force`（JS 旧入口保留；tag `legacy-js-final-20261225`）；回归后新行待观察（stats/首个有效信号）。
- **Gate 5 前序已接受的残余（QA R1）/ 本次留档**：启动后约 2–3min 预热期窄阈值滞后（本次首笔成交发生在 quote-map 完成后 09:07）；G2 `txReceiptViaWss` 未接线（快轮询回执可用）；G3 live 不写 `config.strategyResolved` 审计；G5 `metadata.trendFactors` 键集差与 Rust 信号缺 `latencyTrace`；生产 SIGTERM 单信号优雅停尚未在生产演练（单测/隔离已覆盖）；helper quote 重试 `sleep_ms`、pump 同步 DB 写、resolver async 每请求一线程；M5 B1 QA GAP-1/GAP-2 测试缺口；M5 live TPA 缓冲按用户裁定不扩展；bridge 残余（preflight 未接 CLI、TickHooks Noop、`wait_token_idle` 即时、外盘 SubAck、N11 50ms）。

## 残余（非阻断，留档接受）

1. 预热期 2–3min 窄阈值滞后（启动窗口内 quote-map 流式加载/回放 + 同步 `tm2_token_infos` 等冷启动开销；首笔成交在 quote-map 完成后，稳态正常）。
2. G2/G3/G5 与 `latencyTrace`：不影响成交语义，影响审计/延迟观测/逐键对拍。
3. 生产实盘 SIGTERM 优雅停尚未在 182 生产进程实测；下次维护停/回滚时按 runbook 演练并记录。
4. 首次真实成交后的长期运行观察（stats 30min 首轮写入、连续买卖、卖腿/毕业外盘路由、失败路径回退）由后续 live-supervisor/运维观察，发现问题按「发现问题再改」处理。
5. 182 主树 HEAD 仍 `3edb9f6e3`（生产二进制来自隔离 worktree `085ee1212` + sha `cbf51d4f…`）；主树同步/构建请按 runbook 核对 HEAD 与版本闸门，**不得使用过期 debug 二进制**。

## 后续

- 持续观察生产 live `a000d92c`（Rust）运行指标与完整性三条；下次维护窗演练 SIGTERM 优雅停并按 runbook 记录；G2/G3/G5/latencyTrace 与预热期异步化列为后续迭代。
- M7 最终收口与 Gate 7 见 `docs/rust-migration/gates/m7-final-report.md`（由 Lead 最终复核后另签 `gate7-approval.md`）。
