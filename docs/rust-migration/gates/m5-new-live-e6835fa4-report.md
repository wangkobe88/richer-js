# M5 新实盘实验 `live-20261225-rust`（`e6835fa4`）启动报告 + 旧实盘 SIGTERM 演练

- 日期：2026-12-25（UTC 12:03–12:09+）
- 用户指令：「新建实盘实验，跑新的吧」
- 结论：**旧实盘 `a000d92c` 已优雅停止（首次生产 SIGTERM 演练成功，关闭 Gate 5 残余项）并保留 stopped 行；新实盘 `e6835fa4-4f6a-4f34-8153-f7ab8c905c74`（`live-20261225-rust`）已由 Rust 引擎启动运行，配置/额度与旧实盘逐键一致（仅 name 不同）。**

## 1. 旧实盘 SIGTERM 优雅停（生产演练）
- 12:03:01Z 向 Rust 旧实盘 PID 4001849（`a000d92c`）发 `SIGTERM`；3s 内退出。
- 日志：`收到 SIGTERM，开始优雅停止…` → 锁 stop 顺序（collector 停止统计 `submitted=57272… rpcErrors=0`、`引擎停止`、组合快照）→ `优雅停止完成`；结果 JSON `{"ok":true,...,"finalStatus":"stopped","stoppedBySignal":"SIGTERM"}`。
- DB `a000d92c` `status=stopped`, `stopped_at=2026-12-25T12:03:02.924Z`；锁释放；无引擎进程残留；运行期 `[ERROR]/落库失败/因子门异常=0`（09:01–12:03 约 3h，96 笔成交，0 持仓 flat，stats 最后写入 12:01:37Z）。行保留未删。

## 2. 新实盘实验
- 创建：Rust `richer-cli clone-experiment --src a000d92c… --name live-20261225-rust --per-card-bnb 0.001`；`NEW_ID=e6835fa4-4f6a-4f34-8153-f7ab8c905c74`。
- 配置对比：与 `a000d92c` 逐键相同（脚本 diff 仅 `.name`；`strategyResolved` 克隆剥离）；`strategyId=479f3109-41ac-4424-bb2b-5309c47ee88a`（`trading-standard-v1` v185）、executor `98ed90fd-2f61-45ab-a4dd-a3793d3d694f`、钱包 `0xc3c9…cf20`、platform `both`、`perCardBNB=0.001`、buySignalMaxPerToken=15、12 激活点位类型、live reserve 0.01/滑点 20%/maxGas 10 gwei。
- 启动：12:03:08Z 锁获取；PID **190578**；cwd `/home/ubuntu/rm-live-cutover`；二进制 `/home/ubuntu/rm-live-cutover-target/release/richer-cli`（sha256 `cbf51d4f…`，与旧实盘同）；日志 `/home/ubuntu/rm-live-cutover/logs/live-rust-e6835fa4-20261225.log`；DB `started_at=2026-12-25T12:03:14.135Z`、`status=running`。
- 启动核对：11 名单加载计数 351/51/41/5/213/1734/829/6/5271/0/0；G4 摘要（v185/479f3109、11 买/40 卖腿、卡牌 true perCardBNB=0.001、12/29 类型、SPT8 7、PT333/CF1/FP183/AF3/BPF3）；`live 交易器就绪` 钱包 0.620005210588971322 BNB（reserve 0.01）；`live 持仓恢复完成: 0 个代币`。
- 采集加载：双 collector 订阅确认；TokenCreate 回填；`QuoteSet 持久映射加载(异步流式): workers=16` → **3,832,995 条 → 非BNB计价=705,560 水位=141405350**（约 3min 非阻塞）；`回放缺口暂存重放 2279 条（换算=121）` 全部重放；新币持续入池；无强重连。
- 截至 12:08:52Z：`[ERROR]=0 / 落库失败=0 / 因子门异常=0`；PID 190578 存活 RSS ~765MB；尚无新信号/成交（quote-map 完成后仅约 1.5min，静默正常）；旧实验 `a000d92c` stopped 保留。
