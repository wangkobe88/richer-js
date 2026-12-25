# QA 独立复验报告：M4 ANKR 只读烟测 QA N3 / N4 / N8 收口

- **验证人**：rm-qa（独立复验，不依赖提交方自测结论）
- **日期**：2026-12-25
- **验证对象**：main 合并提交 `845ee3ac86242480817d47f064bbca3be8c5f12b`（`fix(rust-collector): close M4 ANKR smoke QA N3/N4/N8 (library-level secret scrub, non-object log count fix, token_valid test)`；双父合并 `192fe1aa82e2b569c6cf2421cf78245b6c30250d` + `3df0463fff3acb126b7350bb5ae56de895a4ba27`；交付分支 `fix/m4-ankr-smoke-n3n4`）
  - 单提交交付 `3df0463ff` 的父为 `192fe1aa8`；合并树与 `3df0463ff` 逐字节相同（`git diff 3df0463ff 845ee3ac8` 为空）。
- **快照基线**：main HEAD `8c99abec49f7d5e383145e8be08eb4cd1c214658`（含 `845ee3ac8` 及后续仅 M5 QA/divergence 文档）
- **隔离方式**：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-ankr-n3n4 8c99abec4`；全部构建/测试/probe/tamper 在 `/private/tmp/qa-ankr-n3n4` 内执行（`CARGO_TARGET_DIR=/private/tmp/qa-ankr-n3n4-target`）；未改 main、未 push、未触碰 Desktop 仓库；tamper 后逐项 `git checkout --` 恢复，被测提交 5 文件与 HEAD 字节级一致。
- **零真实外网 / 零真实 DB / 零真实 key**：cargo 全程 `--offline`；独立 probe 仅纯函数 + 脚本化内存 transport；loopback 测试仅 `127.0.0.1`/`localhost`；example CLI 检查用 `--openssl-program /nonexistent/...` 在传输前返回；**未重跑 182 真实外网**；未打印任何真实 secret（全部为探针哨兵字符串）。
- **环境**：macOS Darwin 24.1.0（arm64，macOS 15.1.1）；`rustc 1.100.1 (20ddd0171 2026-11-25)`；`cargo 1.100.1 (3acc79c0c 2026-11-05)`；`OpenSSL 3.0.16 11 Feb 2025`；`Python 3.12.7`。
- **范围限定**：本报告仅复验 `qa-m4-ankr-readonly-smoke-verification.md` 的 **N3（测试盲区/非对象 log 计数）、N4（库级裸 secret 脱敏）、N8（文档措辞）** 闭合及 N7/N12 文档同步；**不构成 M4 Gate 4 完成，不构成 M4/M5/M6 验收**。

---

## 0. 结论摘要

**结论：PASS（范围限定：N3 / N4 / N8 复验；B = 0；N3/N4 闭合，N8/N7/N12 文档准确；不构成 Gate 4）**

`845ee3ac8`（≡ `3df0463ff`）对 `qa-m4-ankr-readonly-smoke-verification.md` 的 N3/N4/N8 收口与提交声明一致：

- **N3 闭合**：非对象 log 分支现同时记 `logs_decode_failed` 与 `by_type["<non_object_log>"].decoded_failed`，`total == decoded_ok + decoded_failed`、`Σ by_type.decoded_failed == logs_decode_failed` 跨类型一致；新增 `TokenDecoder` 注入缝（`with_token_decoder`）与 `token_valid` false / 非对象三形态测试。独立 probe 覆盖 string/null/array/number/bool 非对象 log + 未知 topic0 + known topic 失败/成功组合，全部计数/样本/延迟/比率与手算一致；tamper 去非对象计数与去 `token_valid` 条件均被新测试捕获。
- **N4 闭合**：库导出 `collect_url_secrets` / `scrub_secrets` / `sanitize_error_text_with_secrets` / `PlatformSmokeReport::failure_with_secrets`，`run_session_with_transport`/`run_smoke_platform` 自动从 `url` + `config.ws_url` 收集 secrets，`SmokeMessageProcessor::with_secrets` 覆盖 RPC error / decode_failed 样本，WsEvent::Error / Close reason / transport errors / failure.detail 全脱敏；example 复用库函数并保留最终 `scrub_secrets`。独立 probe 覆盖裸 secret（非 URL 形态、任意位置/标点/相邻/多 secret/长 secret/CJK）、URL 形 token `<redacted-url>`、先脱敏后 240 截断、长度阈值 7/8/64、path/query/fragment 收集、脚本化 transport 全路径（含 `config.ws_url` 独立 secret 与 decode_failed 数据回显）均无泄漏；tamper 禁 scrub / 绕过 decoder 注入均被捕获。
- **N8/N7/N12 文档**：README 附录与 spec §15.8 已注明经 `50012fd65` 合入 main、报告第 5 行 N8 口径（相对直接父 `0ba2bd742` 仅 5 个烟测文件 +2879/-2；`82bee2260..d732a1434` 另含 `0ba2bd742`/`4aa3fee5a`）、example `SystemTime` vs 库无 `SystemTime`、静态扫描范围 `src/**/*.rs`；QA 报告原文未改；其余 N（N1/N2/N5/N6/N9/N10/N11）如实留档。
- **测试**：独立复现 `richer-collector` **20 suites / 168 passed / 0 failed / 0 ignored**（`ankr_readonly_smoke` **13 passed**）；`RUSTFLAGS="-D warnings" cargo check --tests --examples --offline` exit 0、0 警告；库模块无 unwrap/expect/panic/unsafe/SystemTime/`.round()`；无新 crate/Cargo 变更。

| # | 验证项 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | 提交范围 / 构造 | **PASS** | `845ee3ac8` 双父合并；树 ≡ `3df0463ff`；仅 5 文件 +554/-51；collector.rs/lib.rs/Cargo 零改动 |
| 2 | N3 非对象 log 计数与 `token_valid` 测试 | **PASS** | 代码审阅 + 独立 probe 7/7（混合计数/不变量/样本/延迟/比率）+ tamper T1/T2/T3 捕获 |
| 3 | N4 库级 secret 脱敏 | **PASS** | API 审阅 + probe 边界（7/8/长、多 secret、path/query/fragment、240 截断、CJK）+ 脚本化 transport 全路径 + example 二次 scrub + tamper T4/T5 捕获 |
| 4 | N8/N7/N12 文档 | **PASS** | spec §15.8/README 逐项核对；`50012fd65` 祖先与 collector 等价；`82bee2260..d732a1434` 提交列表；QA 报告原文未改 |
| 5 | 测试 / 警告 / 静态扫描 / 依赖 | **PASS** | 20 suites / 168 passed / 0 failed / 0 ignored；ankr 13；`-D warnings` 0；静态扫描无命中；无 Cargo 变更 |
| 6 | 诚实边界 | **PASS** | 未重跑 182、无真实 DB/key；残余 N 留档；不构成 Gate 4 |

---

## 1. 环境、快照与提交结构

```bash
git -C /Users/nobody1/Codes/richer-js rev-parse HEAD
# 8c99abec49f7d5e383145e8be08eb4cd1c214658
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-ankr-n3n4 8c99abec4
git -C /private/tmp/qa-ankr-n3n4 log --format='%H%n%P%n%s' -1 845ee3ac8
# 845ee3ac86242480817d47f064bbca3be8c5f12b
# 192fe1aa82e2b569c6cf2421cf78245b6c30250d 3df0463fff3acb126b7350bb5ae56de895a4ba27
# fix(rust-collector): close M4 ANKR smoke QA N3/N4/N8 (...)
git log --format='%h %p %s' -1 3df0463ff
# 3df0463ff 192fe1aa8 fix(richer-collector): close M4 ANKR smoke QA N3/N4/N8 (...)
git diff --shortstat 192fe1aa8 845ee3ac8
# 5 files changed, 554 insertions(+), 51 deletions(-)
git diff --name-only 192fe1aa8 845ee3ac8
# docs/rust-migration/README.md
# docs/rust-migration/specs/richer-collector/collector-core.md
# rust/crates/richer-collector/examples/ankr_readonly_smoke.rs
# rust/crates/richer-collector/src/ankr_readonly_smoke.rs
# rust/crates/richer-collector/tests/ankr_readonly_smoke.rs
git diff --exit-code 3df0463ff 845ee3ac8 && echo identical-tree
# identical-tree（合并无额外冲突改动）
git diff --stat 192fe1aa8 845ee3ac8 -- \
  rust/crates/richer-collector/src/collector.rs rust/crates/richer-collector/src/lib.rs \
  rust/Cargo.toml rust/Cargo.lock 'rust/**/Cargo.toml' 'rust/**/Cargo.lock'
# 空：生产 collector/lib 零改动、无新 crate/Cargo 变更
```

- 提交仅触及 ANKR 只读烟测诊断模块 + 其 example/test + 两份文档；**未改** `collector.rs`/`lib.rs`/生产 CLI/生产采集行为。
- 后续 main 提交 `7234ac20d` / `5a2175b8f` / `8c99abec4` 为 M5 QA 报告与 divergence 文档，与本次复验无关。
- 合并关系与文档声明核对：
  ```bash
  git merge-base --is-ancestor 50012fd65 8c99abec4 && echo ok   # ok
  git diff --exit-code 50012fd65 d732a1434 -- rust/crates/richer-collector && echo collector-eq
  # collector-eq：50012fd65 合并后 collector 内容 ≡ d732a1434
  git diff --exit-code 50012fd65 192fe1aa8 -- rust/crates/richer-collector && echo merge-eq
  # merge-eq
  git log --oneline 82bee2260..d732a1434
  # d732a1434 feat(richer-collector): M4 real ANKR WSS read-only smoke tool ...
  # 0ba2bd742 docs(rust-migration): M3 real 182 read-only smoke ...
  # 4aa3fee5a docs(rust-migration): M3 real-182 read-only tool smoke report ...
  git diff --shortstat d732a1434^ d732a1434
  # 5 files changed, 2879 insertions(+), 2 deletions(-)
  ```

---

## 2. N3 闭合验证（非对象 log 计数 + `token_valid` 测试盲区）

### 2.1 代码审阅

- `src/ankr_readonly_smoke.rs` `handle_log` 非对象分支（`log.as_object() == None`）：
  ```rust
  self.report.logs_decode_failed += 1;
  let entry = self
      .report
      .events_by_type
      .entry("<non_object_log>".to_string())
      .or_default();
  entry.total += 1;
  entry.decoded_failed += 1;
  self.push_decode_failed_sample("<non_object_log>", "log entry is not an object");
  self.maybe_push_sample("<non_object_log>", None, None, None, None, false, false);
  ```
  - 修复点：父提交仅累加 `entry.total`，`decoded_failed=0` 与总 `logs_decode_failed` 不一致；现同步累加，满足 `total == decoded_ok + decoded_failed` 与 `Σ by_type.decoded_failed == logs_decode_failed`（全路径仅非对象分支与 known-topic `Err` 分支累加 `logs_decode_failed`，且两处都同步写 by_type）。
  - 非对象分支在 metadata 计数/延迟/distinct 之前 `return`；样本 `token="***"`、`tx="***"`、`block/logIndex=None`、`decode_ok=false`、`metadata_valid=false`；`decode_failed_samples` 记 `[<non_object_log>] log entry is not an object` 并过库级脱敏与 240 截断。
- `field_valid` 守卫：父提交已有 `let valid = metadata_valid && token_valid;`，本提交补 **可注入 decoder 缝**（`pub type TokenDecoder`、`with_token_decoder`，默认仍 `decode_event_token`）以在 committed 测试中制造「解码成功但 token 非法」样例；`Ok(token)` 分支仅 `is_addr(&token)` 为真时计 `field_validity.token_address` / `distinct_tokens`，`valid = metadata_valid && token_valid` 才计 `logs_field_valid` 与 `by_type.field_valid`。
- 新增测试（`tests/ankr_readonly_smoke.rs`）：
  - `non_object_log_branch_counts_consistently_across_platforms`（FM/FL：string/null/array 非对象 + known topic 失败，断言各计数、by_type 全类型 `total==ok+failed`、`sum failed==logs_decode_failed`、样本/失败样本/延迟/JSON）
  - `field_valid_requires_token_valid_even_when_decode_succeeds`（生产 decoder 基线 + `with_token_decoder` 返回 `0x1234`）
  - 测试总数 9 → **13**（另两例为 N4）。

### 2.2 独立 probe（临时测试文件，测后删除；不依赖 committed 测试）

新建 `/private/tmp/qa-ankr-n3n4/rust/crates/richer-collector/tests/_qa_probe_n3n4.rs`（独立 helper/断言），运行：

```bash
source "$HOME/.cargo/env" && cd /private/tmp/qa-ankr-n3n4 && \
CARGO_TARGET_DIR=/private/tmp/qa-ankr-n3n4-target cargo test \
  --manifest-path /private/tmp/qa-ankr-n3n4/rust/Cargo.toml -p richer-collector --offline --test _qa_probe_n3n4
# running 7 tests
# ... ok
# test result: ok. 7 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out
```

N3 相关 probe 结果：

1. `qa_probe_n3_non_object_mixed_counts_samples_latency`（FM 与 FL 双平台）：
   - 输入：2 ack + 1 head（bn `0x30`, ts） + **5 个非对象 log（string/null/array/number/bool）** + 1 unknown topic0（metadata 合法） + 1 known topic 失败（`data=0xdead`, metadata 合法） + 1 known topic 生产 decoder 成功（FM TokenPurchase / FL TokenQuoteSet，metadata 合法）。
   - 结果（两平台均断言通过）：`logs_received=8`、`decoded_ok=1`、`decode_failed=6`、`metadata_valid=3`、`field_valid=1`；field_validity 七项 `address/topics/tx_hash/block_number/log_index/data=3`、`token_address=1`；`distinct_tokens=1`、`distinct_txs=3`、`distinct_blocks=1`；`unknown_topic0={topic:1}`。
   - `by_type["<non_object_log>"] = (total 5, ok 0, failed 5, field_valid 0)`；known event `(2, 1, 1, 1)`；**每个 by_type 行 `total==ok+failed`**，`Σ failed=6==logs_decode_failed`，`Σ ok=1==logs_decoded_ok`，`Σ total=7==logs_received-unknown(1)`。
   - 样本：`samples.len()==8`（5 non-object 全 `token/tx="***"`、无 bn/li、`decode_ok/metadata_valid=false`；成功样本 token 已 `mask_hex` 含 `…`）；JSON 不含完整 token / tx。`decode_failed_samples.len()==6`（5 条 `[<non_object_log>]` + 1 条 known event），全部 ≤240 字符、无控制字符。
   - 延迟：head `count=1 median=100ms`；log `count=3 median=300ms`（3 条 metadata 合法 log 均解析）；`pending_log_latency_unresolved=0`。
   - 比率：`field_valid_rate=1/8=0.125`；`decode_ok_rate=1/7≈0.142857`；JSON `by_type["<non_object_log>"].total/decoded_failed=5`、known event `field_valid=1`。
2. `qa_probe_n3_sample_caps_and_non_object_by_type`：`max_samples=2` 时 5 条非对象 log → `samples.len()==2`（上限生效）、`decode_failed_samples.len()==5`、`by_type["<non_object_log>"]=(5,0,5,0)`、`Σ failed==logs_decode_failed==5`。
3. `qa_probe_n3_token_valid_gate`：
   - 生产 decoder 解码成功（FL/FM 生产编码数据）→ `decoded_ok/field_valid/token_address/distinct_tokens=1`，`by_type=(1,1,0,1)`。
   - 注入 decoder 返回 `Ok("0x1234")` / 40 位大写 hex / 40 位含 `g` → 均 `decoded_ok=1, decode_failed=0, metadata_valid=1, field_valid=0, token_address=0, distinct_tokens=0`，`by_type=(1,1,0,0)`；代码与 JSON `field_valid_logs=0`。
   - 合法 token（注入返回合法地址）+ 非法 metadata（tx 短）→ `meta_valid=0, token_address=1, distinct_tokens=1, field_valid=0`，`by_type=(1,1,0,0)`。
   - 注入 `Err` → `decode_failed=1`，`by_type=(1,0,1,0)`，token 计数不增。

### 2.3 tamper 反证（N3，逐项临时改源码 → `--test ankr_readonly_smoke` → `git checkout --` 恢复）

| # | tamper | 结果 | 捕获测试 |
|---|---|---|---|
| T1 | 去掉非对象 log 分支的 `self.report.logs_decode_failed += 1;` | **FAIL（12 passed / 1 failed）** | `non_object_log_branch_counts_consistently_across_platforms` |
| T2 | 去掉非对象 log 分支的 `entry.decoded_failed += 1;` | **FAIL（12 passed / 1 failed）** | `non_object_log_branch_counts_consistently_across_platforms` |
| T3 | `let valid = metadata_valid && token_valid;` → `let valid = metadata_valid;` | **FAIL（12 passed / 1 failed）** | `field_valid_requires_token_valid_even_when_decode_succeeds` |

恢复后 `git diff --exit-code 8c99abec4 -- rust/` 为空，`--test ankr_readonly_smoke` **13 passed / 0 failed**。

**N3 结论：闭合。** 非对象计数一致性与 `token_valid` 测试盲区均已由代码/测试/probe/tamper 独立验证。

---

## 3. N4 闭合验证（库级裸 secret 脱敏）

### 3.1 代码审阅

- 新增/变更库 API（`src/ankr_readonly_smoke.rs`）：
  - `collect_url_secrets(url)`：去掉 `scheme://` 与 authority（首个 `/ ? #` 前）后，收集路径各段、query 参数值（无 `=` 用整对）、fragment；仅保留 `chars().count() >= 8` 且去重；空/空白返回空；不 panic（含非 ASCII）。
  - `scrub_secrets(text, secrets)`：按字符长度降序（长 secret 先替换），把任意出现（含非 URL 形态/子串/标点相邻）替换为 `***`；空 secret 过滤；无 panic。
  - `sanitize_error_text_with_secrets(input, secrets)`：按空白切 token → 去控制字符 → 含 `://` 的 token 整段换 `<redacted-url>`，否则 `scrub_secrets` → 空格连接 → **最后** `chars().take(240)`（脱敏先于截断，不会截出 secret 前缀）。
  - `sanitize_error_text(input)`：等价 `sanitize_error_text_with_secrets(input, &[])`（保持旧口径：URL 脱敏 + 240 截断）。
  - `PlatformSmokeReport::failure_with_secrets(platform, category, detail, secrets)`；`failure(...)` 委托空 secrets 列表（行为不变）。
  - `SmokeMessageProcessor::with_secrets(secrets)`，供 `push_rpc_error_sample` / `push_decode_failed_sample` 使用 `sanitize_error_text_with_secrets(&..., &self.secrets)`。
- 会话/进程接线：
  - `session_secrets(url, config)` = `collect_url_secrets(url)` ∪ `collect_url_secrets(config.ws_url)`（去重）。
  - `run_session_with_transport`：invalid_url 用 `failure_with_secrets(..., &secrets)`；processor 构造后 `.with_secrets(secrets.clone())`；`WsEvent::Error` → `clean` 落 `transport_errors` 与 `failure.detail`；`WsEvent::Close{code,reason}` → `clean_reason` 落 `close_events[].reason` 与 failure detail。
  - `run_smoke_platform`：invalid_url 与 `openssl_preflight` 用 `failure_with_secrets(..., &secrets)`；其余委托 `run_session_with_transport`。
  - 覆盖路径核对：WsEvent::Error / Close reason / transport errors / RPC error（processor） / decode_failed 样本（processor） / failure.detail（invalid_url、openssl preflight、WsEvent::Error、Close、config_error in example）均已接库级脱敏。
- example（`examples/ankr_readonly_smoke.rs`）：
  - 删除本地 `scrub_secrets`，改为 `use richer_collector::ankr_readonly_smoke::{collect_url_secrets, scrub_secrets, ...}`；`collect_env_secrets` 用库 `collect_url_secrets` 收集 `ANKR_WS_URL` 的 path/query/fragment 并追加裸 `ANKR_API_KEY`；`collect_secrets` 合并各 config `ws_url` 候选；`config_error` 用 `failure_with_secrets(&env_secrets)`；最终 JSON/人类输出仍对整段文本调用库 `scrub_secrets`（二次 scrub 兜底）。

### 3.2 独立 probe（纯函数 + 脚本化 transport，临时文件）

1. `qa_probe_n4_collect_url_secrets_boundaries`：
   - `wss://rpc.example.test:8443/bsc/ws/<64-hex>?api_key=QUERY_SECRET_0001&short=1234567&novalue_long#FRAG_SECRET_0002` → 收集 64-hex 路径、`QUERY_SECRET_0001`、`novalue_long`（无 `=` 整对）、`FRAG_SECRET_0002`；不收集 7 字符值、`bsc`/`ws`/`api_key`/host。
   - 阈值边界：path/query/fragment 7 字符均不入列；8 字符均入列（`12345678`）。
   - query-only（`wss://h?api_key=...`）、fragment-only（`wss://h#...`）、无 scheme（`rpc.example.test/bsc/ws/...`）、多路径段（`/api/v1/SECRET_SEG_ONE/ws/SECRET_SEG_TWO` 收两 secret 不收 `api`/`v1`）、空/空白、CJK 8 字符入列 / 7 字符不入列均通过；`wss://user:password@h/ws/USERINFO_PATH_SECRET` 仍收集 path secret，userinfo 不收集（见发现 QA-N2）。
2. `qa_probe_n4_scrub_secrets_and_sanitize_boundaries`：
   - 裸 secret 各位置/形态：空格分隔、`key=SECRET_A_123,`、嵌入词中 `xSECRET_A_123y`、相邻冒号、引号内、多 secret、长先于短重叠（`AAAA1111`/`AAAA11112222` 输出 `***`）、CJK secret + 标点、空输入/空列表 → 精确匹配期望。
   - URL 形 token 整段 `<redacted-url>`（含无 secret 列表的 `sanitize_error_text`），裸 secret 同文本内 → `***`；控制字符去除与空白归一（`a\0b\tc\nd\r\u{7}e` → `ab c d e`）。
   - **先脱敏后截断**：235 前缀 + 12 字符 secret + `" tail"` → 输出恰 240 字符、末 `"*** t"`、无 secret 前缀 `SEC`；238 前缀 + secret → 240 字符、末 `"**"`、无 `S`；300 字符 secret → 整体 `***`。
   - 空串、纯空白、300 CJK 输入（240 字符不 panic）、CJK secret（`前缀***后缀`）均通过。
   - 阈值端到端：7 字符 URL path secret 不收集→裸文本不脱敏；8 字符收集→`bare 12345678` → `bare ***`。
   - `failure_with_secrets` 的 detail/JSON 同时覆盖 `<redacted-url>` + `***` 且不含 secret；`failure`（无上下文）保持 URL 脱敏。
3. `qa_probe_n4_session_scripted_transport_all_paths`（`run_session_with_transport` + 脚本化 `WsTransport`，零网络）：
   - URL = `ws://127.0.0.1:1/ws/<64-hex key>?api_key=QUERY_SECRET_B999#FRAG_SECRET_C888`；`config.ws_url` = `ws://127.0.0.1:2/ws/CONFIG_SECRET_D777?api_key=CONFIG_QUERY_E666`（不同 secret，验证 `config.ws_url` 也被收集）。
   - 事件队列：Open → 2 ack → head → **decode_failed log**（data = `0x<key>00`，33 字节触发 `abi_decode` 回显 buffer，含 64-hex secret）→ **RPC error**（error.message 含全部 5 个裸 secret 与完整 URL）→ **WsEvent::Error**（`handshake failed: <url> stderr key=<cfg_key> bare=<query> cfg=<cfg_url>`）→ **WsEvent::Close**（reason 含 path key + config query）。
   - 断言全部通过：`!ok`；`failure.category=handshake_error`、detail 含 `<redacted-url>` 与 `***`、无任一 secret、≤240 字符无控制字符；`transport_errors[0]`、`close_events[0].reason`、`rpc_error_samples[0]`、`decode_failed_samples[0]`（含 `0x***00`）均无 secret 且含脱敏标记；`logs_received=1/decode_failed=1`；报告 JSON `to_json()` 全量无任一 secret、无 `deadbeef`，端点 `ws://127.0.0.1:1/ws/***`；传输失败路径 `terminate()`（`terminated=true`, `closed=false`），发送 2 个订阅帧。
4. `qa_probe_n4_processor_decode_failed_sample_scrub`：`SmokeMessageProcessor::with_secrets(collect_url_secrets(url))` + 注入 decoder `Err("decode failed url=wss://... bare=...")` → `decode_failed_samples[0]` 含 `<redacted-url>`/`***`，报告 JSON 无 3 个 secret。
5. example 二次 scrub 实证（本地 CLI，无网络）：
   ```bash
   BIN=/private/tmp/qa-ankr-n3n4-target/debug/examples/ankr_readonly_smoke
   OUT=$(ANKR_WS_URL='wss://rpc.ankr.com/bsc/ws/EXAMPLE_SECRET_KEY_123' \
     "$BIN" --env-file /nonexistent --platforms fourmeme --duration-sec 1 \
     --openssl-program /nonexistent/openssl-xyz --json 2>&1); echo "exit=$?"
   # exit=1
   # secret_hits=0（grep -c EXAMPLE_SECRET_KEY_123）
   # "masked_url": "wss://rpc.ankr.com/bsc/ws/***"
   # "category": "openssl_preflight"
   ```
   stdout+stderr 对哨兵 secret 0 命中，端点已掩码，transport 未启动（openssl 预检前返回）。

### 3.3 tamper 反证（N4）

| # | tamper | 结果 | 捕获测试 |
|---|---|---|---|
| T4 | `sanitize_error_text_with_secrets` 中 `parts.push(scrub_secrets(&clean, secrets));` → `parts.push(clean);`（忽略裸 secret scrub） | **FAIL（11 passed / 2 failed）** | `library_sanitizers_redact_bare_url_secrets_and_url_tokens`、`library_session_redacts_bare_secrets_without_example_scrub` |
| T5 | `handle_log` 中 `Ok(data) => decoder(...)` → `Ok(data) => decode_event_token(...)`（绕过 decoder 注入线） | **FAIL（11 passed / 2 failed）** | `field_valid_requires_token_valid_even_when_decode_succeeds`、`library_session_redacts_bare_secrets_without_example_scrub` |

恢复后全绿（见 §5）。commit/spec 声明的 5/5 tamper（T1–T5）独立复现，全部被 committed 测试捕获。

**N4 结论：闭合。** 枚举的库级脱敏路径（WsEvent::Error / Close reason / transport errors / RPC error / decode_failed 样本 / failure.detail）、边界行为、example 复用与二次 scrub 均通过代码审阅与独立 probe/tamper。

---

## 4. N8 / N7 / N12 文档核对

- **N8（报告措辞口径）**：`m4-182-ankr-readonly-smoke-report.md` 第 5 行确为「相对 `82bee2260` 仅新增本次烟测工具/测试」；独立核对 `git log --oneline 82bee2260..d732a1434` = `d732a1434` + `0ba2bd742` + `4aa3fee5a`（后两为 M3 182 报告），`git diff --shortstat d732a1434^ d732a1434` = `5 files changed, 2879 insertions(+), 2 deletions(-)`。README 附录与 spec §15.8 已写入「准确读法=相对直接父 `0ba2bd742` 仅 5 个烟测文件（+2879/-2）；另含两个 M3 报告提交 `4aa3fee5a`/`0ba2bd742`；不改 QA 报告原文」。
- **N7（分支合入状态）**：README 附录标题与 spec §15.8 标题均更新为「经合并 `50012fd65` 已入 main」；`git merge-base --is-ancestor 50012fd65 8c99abec4` 通过；spec/README 同时保留「历史报告原文不改」说明。
- **N12（SystemTime/静态扫描范围）**：库模块 `src/ankr_readonly_smoke.rs` 对 `unsafe|\.unwrap\(\)|\.expect\(|panic!|SystemTime|\.round\(\)` 扫描 **0 命中**（grep exit 1）；example 仅 `SystemTime` 用于 CLI wall clock（`examples/ankr_readonly_smoke.rs:21,236`），无其他禁用项；`spec_gaps_units::collector_redline_static_scans` 源码确认遍历 `CARGO_MANIFEST_DIR/src` 下 `*.rs`（不含 examples）。README/spec 澄清与事实一致。
- **QA 报告原文未改**：`git diff --exit-code 795eba296 8c99abec4 -- docs/rust-migration/gates/qa-m4-ankr-readonly-smoke-verification.md` 为空；`git diff --stat 192fe1aa8 845ee3ac8 -- docs/rust-migration/gates/` 为空。
- **其余 N 留档**：README 附录/spec §15.8 明确列出 N1（evidence 无采集时间）、N2/N9（182 远程细节/JS 日志未独立复核）、N5（关闭语义）、N6（比率分母）、N10（默认配置静默回落）、N11（宿主路径）留档不阻塞；未声称关闭，诚实。
- README 附录本地测试声明（`ankr_readonly_smoke 13 passed`、全 crate `20 suites / 168 passed / 0 failed / 0 ignored`、tamper 5/5、`-D warnings` 0、无新 crate/Cargo）经 §5 独立复现一致。

**N8/N7/N12 结论：文档更新准确、无夸大、未改 QA 报告原文。**

---

## 5. 本地测试计数、警告与静态检查（独立复现）

```bash
source "$HOME/.cargo/env"
CARGO_TARGET_DIR=/private/tmp/qa-ankr-n3n4-target cargo test \
  --manifest-path /private/tmp/qa-ankr-n3n4/rust/Cargo.toml -p richer-collector --offline
```

| 测试二进制 / suite（20 条 result） | passed | failed | ignored |
|---|---|---|---|
| unittests src/lib.rs | 0 | 0 | 0 |
| unittests src/bin/backfill_token_creates.rs | 0 | 0 | 0 |
| **tests/ankr_readonly_smoke.rs** | **13** | 0 | 0 |
| cli_units | 3 | 0 | 0 |
| collector_fixture_replay | 4 | 0 | 0 |
| collector_units | 30 | 0 | 0 |
| core_units | 10 | 0 | 0 |
| dotenv_units | 3 | 0 | 0 |
| external_pool_fixture_parity | 7 | 0 | 0 |
| external_pure_fixture_parity | 5 | 0 | 0 |
| external_watcher_fixture_parity | 2 | 0 | 0 |
| external_wiring_contract_units | 7 | 0 | 0 |
| external_wiring_fixture_parity | 1 | 0 | 0 |
| external_ws_client_fixture_parity | 1 | 0 | 0 |
| m4_collector_fixture_replay | 2 | 0 | 0 |
| prod_adapters | 39 | 0 | 0 |
| sender_resolver_units | 10 | 0 | 0 |
| spec_gaps_units | 20 | 0 | 0 |
| writer_backfill_units | 11 | 0 | 0 |
| Doc-tests richer_collector | 0 | 0 | 0 |
| **合计** | **168** | **0** | **0** |

- 与提交声明「20 suites / 168 passed / 0 failed / 0 ignored，`ankr_readonly_smoke` 13 passed」**逐项一致**。
- `ankr_readonly_smoke` 13 例：既有 9 例 + 新增 4 例（`non_object_log_branch_counts_consistently_across_platforms`、`field_valid_requires_token_valid_even_when_decode_succeeds`、`library_sanitizers_redact_bare_url_secrets_and_url_tokens`、`library_session_redacts_bare_secrets_without_example_scrub`）；文件无 `#[ignore]`（grep exit 1）；新增测试为纯函数/脚本化 transport，既有 loopback 测试仅 `127.0.0.1`/`localhost`，无外部网络。
- 警告检查：
  ```bash
  RUSTFLAGS="-D warnings" CARGO_TARGET_DIR=/private/tmp/qa-ankr-n3n4-check cargo check \
    --manifest-path /private/tmp/qa-ankr-n3n4/rust/Cargo.toml -p richer-collector \
    --tests --examples --offline
  # exit=0；grep -ci warning = 0；Finished dev profile
  ```
- 静态扫描：
  ```bash
  grep -nE 'unsafe|\.unwrap\(\)|\.expect\(|panic!|SystemTime|\.round\(\)' \
    rust/crates/richer-collector/src/ankr_readonly_smoke.rs
  # exit=1（0 命中）
  grep -nE 'unsafe|\.unwrap\(\)|\.expect\(|panic!|SystemTime|\.round\(\)' \
    rust/crates/richer-collector/examples/ankr_readonly_smoke.rs
  # 仅第 21/236 行既有 SystemTime（CLI wall clock）
  ```
- Cargo 依赖：`git diff --stat 192fe1aa8 845ee3ac8 -- rust/Cargo.toml rust/Cargo.lock 'rust/**/Cargo.toml' 'rust/**/Cargo.lock'` 空；无新 crate、无 Cargo 变更。
- 临时 probe 7/7 passed（未进入仓库测试集，测后删除）；tamper 5/5 捕获（§2.3/§3.3）；最终恢复后全量复跑 168/168、ankr 13/13 全绿。

---

## 6. 发现列表（B / N）

**B（阻塞项）：无。**

**N（非阻塞观察/残余）：**

| 编号 | 类别 | 描述 | 影响/建议 |
|---|---|---|---|
| QA-N1 | 残余脱敏边界 | 库报告 JSON 中服务端协议回显字段 `subscriptions.head_sub_id` / `log_sub_id`（`src/ankr_readonly_smoke.rs:839/845` 原样保存 ack result，`:493/494` 原样序列化）与 `events.unknown_topic0` 键未过 `scrub_secrets`；example 最终对整段输出 `scrub_secrets` 可覆盖 CLI，库调用方直接打印报告时若异常/恶意服务端把 URL secret 回显为订阅 id 或 topic0 则可能保留 | 不在 N4 枚举的 error/sample/failure.detail 路径内；真实 ANKR 订阅 id 为短 hex；建议后续如需绝对保证可对库输出整体 scrub 或对协议字段做形状校验/截断 |
| QA-N2 | 文档/范围澄清 | `collect_url_secrets` 按设计仅收集 path 段 / query 值 / fragment，不收集 userinfo（probe：`wss://user:password@h/ws/USERINFO_PATH_SECRET` 只收 path secret）；生产 `parse_ws_url`/`redact_endpoint` 将含 userinfo URL 判 `invalid_url`，生产路径不接受 userinfo；但库调用方传入任意含 userinfo 字符串时 userinfo 不会被收集 | 与 spec §15.8 描述一致；非阻塞，如需更严格可在文档注明「非合法 WSS URL 的 userinfo 不在候选范围」 |
| QA-N3 | 测试稳定性观察 | 某次 tamper T1 并发运行时，既有无关测试 `loopback_ws_connect_refused_fails_loud_without_leaking_secret` 偶发失败一次；随后 T1 单独重跑与全量重跑均 13/13 通过，未复现；该测试先绑定临时端口再关闭 listener 后连接，可能受并行测试端口复用竞争影响 | 既有测试 harness 现象，非本次提交引入；不阻塞，后续可改用保留 listener 或重试端口以消除偶发 |

**前序 QA 残余 N 状态**：N3/N4 由本提交闭合（本报告 §2/§3）；N8 措辞口径 + N7 合入状态 + N12 静态扫描范围已文档澄清（§4）；N1（evidence 无时间）、N2（182 远程细节未独立复核）、N5（关闭语义）、N6（比率分母）、N9（JS 日志对照未归档）、N10（默认配置静默回落）、N11（宿主路径）保持留档不阻塞。

---

## 7. 范围、未做与结论

- **已做**：提交结构/范围/合并树核对；N3 代码与测试审阅 + 独立 probe（非对象五形态/未知 topic/失败/成功组合、计数不变量、样本、延迟、比率、max_samples、token_valid 注入）+ 3 项 tamper；N4 API/接线审阅 + 独立 probe（URL secret 收集边界、scrub/sanitize 边界与截断顺序、脚本化 transport 全路径、processor 样本）+ example 本地 CLI 哨兵检查 + 2 项 tamper；N8/N7/N12 文档逐项事实核对；全 crate 测试/警告/静态扫描/Cargo 变更检查。
- **未做（如实声明）**：未重跑 182 真实 ANKR WSS（零真实外网要求，182 证据仍按前序 QA 离线审计结论）；未连真实 DB、未使用真实 key、未启动 live/web/回测；未验证长时/弱网/真实重连；**不构成 M4 Gate 4 完成，不构成 M4/M5/M6 Gate 验收**。
- **结论：PASS（范围限定：N3/N4/N8 复验；B=0；N3/N4 闭合，N8/N7/N12 文档准确；不构成 Gate 4）。**

---

## 8. 清理状态

- 临时 probe `rust/crates/richer-collector/tests/_qa_probe_n3n4.rs` 已删除；临时目标目录 `/private/tmp/qa-ankr-n3n4-target`、`/private/tmp/qa-ankr-n3n4-check` 与测试/日志文件已删除。
- 被测代码/文档/测试/证据未被修改（tamper 逐项恢复，`git diff --exit-code 8c99abec4 -- rust/ docs/rust-migration/README.md docs/rust-migration/specs/richer-collector/collector-core.md` 通过）。
- 本报告在隔离 worktree 分支 `qa/m4-ankr-n3n4`（基于 `8c99abec4`）单独提交，仅含本报告文件；不 push；未对 main 做任何写操作。
