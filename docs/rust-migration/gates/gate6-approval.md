# Gate 6 审批记录（代理审批，用户 2026-12-25 授权）

- 日期：2026-12-25
- 审批人：rm-lead（用户 2026-12-25 授权）
- 范围：M6 Web 后端（`richer-web`）
- 结论：**通过（范围限定，残余留档接受）**。现役路由/服务/静态模板实现与多轮 QA 已到位；生产 3010 切 Rust 尚未执行，按 runbook 在 M7/后续决定；JS web 保持可用作 oracle。

## 证据

- W1–W8 全部切片 QA PASS（51 files/2294 cases；`route-matrix` 覆盖现役路由；停用服务路由按 Gate 0 剔除）。
- Web curl 安全/recorder 边界 QA PASS（181 passed；N-1..N-8）；W4 共享 case_collection + W8/W6/W7 残余 QA PASS 范围限定（`qa-m6-w4-shared-case-collection-verification.md`；642 passed；9/9 tamper）；真实二进制 loopback E2E QA PASS（`qa-m6-real-binary-smoke-verification.md`；196 passed）。
- 真实 Chrome DOM 冒烟（`qa-m6-real-dom-smoke-verification.md` `0c2c85fa7`；famous Rust 14/14、默认静态 13/13、signals fake PostgREST 8/8、leg-lookup fixture 6/6、Node stub 62/62；5/5 tamper）；前端静态 JS/模板未改。
- 服务端行为/安全契约：service-key、无 secret 回传、分页/错误码/JSON 形状与 JS 契约测试；既有 DB 写端点与 M3 共用审计。

## 残余（非阻断，留档接受）

- 真实 Supabase/PostgREST、真实 AVE/apidance/GMGN/ANKR 的 Web 端到端与真实数据集 signals 三支 DOM 脚本未跑（fake PostgREST + loopback + 真实 Chrome DOM 已覆盖主要路径）；后续可在 182/本地小流量按需补测。
- W1–W8/DOM 非阻断 N 项已留档（`qa-m6-real-dom-smoke-verification.md` N-1..N-9 等）。
- 生产 Web 未切换（不启 182 web；本地 3010 JS 继续运行）；无 3010 切 Rust 动作。
- `richer-cli collector/web` 未分派、stale `migrationStage`/`engine.rs` 注释与 debug 二进制过期等文档/入口清理项留 M7 收口。

## 后续

- M7 收口时更新 Web 侧入口/runbook；如实际切换到 Rust web，先做真实 DB 只读/健康检查与回滚演练。
