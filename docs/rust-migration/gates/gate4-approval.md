# Gate 4 审批记录（代理审批，用户 2026-12-25 授权）

- 日期：2026-12-25
- 审批人：rm-lead（用户 2026-12-25 授权）
- 范围：M4 采集与实时数据链路（`richer-collector` + 外部行情 watcher）
- 结论：**通过（范围限定，残余留档接受）**。M4 collector/外部行情实现与真实外网只读烟测已到位；生产采集切换不在本轮执行（正式 live 继续 JS，单写者原则）。

## 证据

- collector-core / adapters / external-market / 宿主桥接全部 QA PASS；ANKR N3/N4/N8 修复 + QA 复验（`qa-m4-ankr-n3n4-verification.md`）；外盘 watcher N1 重复订阅修复 + QA 复验（`qa-m4-watcher-resubscribe-dedupe-verification.md` `36b07f3be`；667 passed）。
- 182 真实外网只读烟测：ANKR WSS/TLS/订阅/decode 30s 0 errors（`m4-182-ankr-readonly-smoke-report.md`）；外部 watcher 真实池级订阅（A 毕业票 8 logs/2 price/4 raw swaps；B USDT/WBNB 34 logs/9 price/17 swaps；decode_errors 0）（`m4-182-external-watcher-smoke-report.md` + QA）。
- **B1 修复**（`7a4b7e010`/报告 `m5-quote-map-startup-fix-report.md`）：flap quote-map 启动加载改为 16 路后台 keyset 流式 + collector 主循环有界非阻塞 drain；本地 966 passed/0 failed；`-D warnings` 0；独立 QA PASS 范围限定 `qa-m5-quote-map-b1-verification.md`（`494ef21df`；B=0；DEF-1 退避 30→300 修复 `a30fe590e`；GAP-1/GAP-2 留档）；182 真实 shadow 复测 3,829,980 行 / 705,163 非 BNB / 水位 141,358,609 / ~2.3–2.9min 非阻塞 / RSS 采样 ~0.88GB / 强重连 0 / pending 801 重放 / 订阅后 fourmeme 7/7、窗口 token_create 103=54+49。
- 生产影子（virtual `f7a1b16d`，真实 ANKR+DB 15min）链路跑通；并发写安全审计通过（ticks ignore-duplicates、wss_events 重复容忍、实验行隔离）。

## 残余（非阻断，留档接受）

- 真实引擎+DB+外网 **非虚拟** shadow 由 M5 canary 承担；M5 canary 已实测 collector/resolver/流式 quote-map 正常（见 `m5-live-canary-run-report.md`）。
- 外部 watcher 真实宿主 pump 接线的 25% 回撤接管未在毕业持仓上实测（M5 canary 未持仓毕业票）；N1–N13 残余见 QA 报告。
- `wss_events` 并发重复行/首写者胜语义按设计接受；quote-map 首轮全历史 ~2.5min 非阻塞暂存窗为已知残余（可后续做快照缓存/连接复用）。
- 生产采集未切换；正式 live 仍由 JS 进程独占（单一写者）。

## 后续

- M5 live 通过后按 runbook 逐步评估采集切换；任何切换先停旧写者并保留回退。
