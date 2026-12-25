# QA 独立复验报告：M4 QA N-R1（curl 任意 3xx+Location 跟随）与 N-R2（RPC 固定字严格解码 vs 裸 ABI 尾随措辞/测试锁）

- **角色**：rm-qa（独立复验，不依赖提交方自测结论）
- **验证对象**：main 提交 `2eefce26e78d1a79c4e83c11b718946478a51952`（双父合并 `16507b52dcafb1d4228de485b6438cc98f4f12ad` + `d3c500cd7a926f24f07754fb4d21e48c7d01b7c4`；`d3c500cd7` = 分支 `fix/m4-n-r1-r2`，其基线 `a62f8996ba5da802444870a87868761297d3e500`；提交标题 `fix(rust-supabase): curl parser follows any 3xx+Location per curl -L (N-R1) + RPC-vs-bare ABI doc/test (N-R2)`）
- **复验基线文档**：`docs/rust-migration/gates/qa-m4-residuals-verification.md` §6 N-R1 / N-R2（以及 §2.2、§2.4）
- **范围限定**：**仅复验 N-R1（`parse_curl_stdout` 任意 `3xx`+非空 `Location` 跟随行为）与 N-R2（RPC 固定字严格解码 vs 裸 `abi_decode` 尾随语义的文档/测试锁）**，以及改动范围、合并冲突解决、测试/警告/tamper 证据。**不构成 M4 Gate 4，也不构成 M5/M6 验收**；未做真实 ANKR/182 影子对拍、无真实外网/DB/真实 key。
- **隔离方式**：`git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m4-nr12 2eefce26e`；全部检查/测试在快照内执行；未改 main、未 push、未触碰 Desktop 仓库。最终分支 `qa/m4-nr1-r2` 基于 `2eefce26e`，仅提交本报告。
- **零真实外网 / 零真实 DB / 零真实 key**：cargo 全程 `--offline`；所有 curl/HTTP 探测仅 `127.0.0.1` loopback 原始 TCP；ethers 探针为本机已安装 6.16.0（`/private/tmp/qa-w5-deps/node_modules/ethers`）；独立 probe 用临时测试文件加入快照运行，测后全部删除；未打印 secret。
- **环境**：macOS Darwin 24.1.0（ProductVersion 15.1.1，arm64）；Node `v23.4.0`；系统 `curl 8.9.1 (arm64-apple-darwin20.0.0) libcurl/8.9.1 OpenSSL/3.0.16 zlib/1.2.13 libssh2/1.11.0 nghttp2/1.57.0`；`rustc 1.100.1 (20ddd0171 2026-11-25)`；`cargo 1.100.1 (3acc79c0c 2026-11-05)`；快照 HEAD `2eefce26e78d1a79c4e83c11b718946478a51952`。

---

## 0. 结论摘要

**结论：PASS（scope-limited：N-R1 / N-R2 闭合；不构成 Gate）。**

| # | 验证项 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | N-R1 任意 3xx+Location 跟随 | **PASS** | `parse_curl_stdout` 仅把 `matches!(code, 301\|302\|303\|307\|308)` 改为 `(300..=399).contains(&code)`（其余条件不变）；独立 Node 原始 TCP 实测 curl 8.9.1 `-L` 对 **300..=399 全部 100 个状态码 + Location 均跟随**（100/100）；Rust 独立 probe 对 300..=399 全码纯解析+真 curl 均 200/2 请求；无/空/全空白 Location 终态、多跳 300→304→399→200、中间响应带 body、body 以 `HTTP/` 开头、101/仅 1xx/截断/非法状态码 fail-loud 全部符合；重定向循环 exit 47/51 次请求；GMGN 无 `-L` 路径 302+Location 及 300/304/305/306/308/399+Location 均 fail-loud（1 请求、不接触目标、不泄 key） |
| 2 | N-R2 RPC 严格解码 vs 裸 ABI 尾随 | **PASS（附 N）** | `abi.rs` 改动逐行全为 `///` 注释、无行为变化；独立 Node ethers 6.16.0 实测 `decode(uint256, 2 words)` → `42`、`[uint256,uint256]` 3 words → `1,2`；独立 Rust probe 裸 `abi_decode` 同结果，且 RPC 固定字解码器严格（`balance_of` 32B ok/64B Err、`slot0` 7 ok/8 Err、`observations` 4 ok/5 Err、`get_reserves` 4 words Err、`decimals` 2 words Err、`uint[]` 尾随 word Err）；文档措辞准确（附 1 条测试注释精度 N） |
| 3 | 自动化测试 / 警告 / 静态扫描 | **PASS** | `cargo test -p richer-supabase -p richer-collector -p richer-engine --offline` = **70 result lines / 656 passed / 0 failed / 0 ignored**；`curl_transport` 14、`prod_adapters` 39、`m5_prod_adapters` 30；`richer-cli --test m3_gmgn_http` 14 passed；工作区 `RUSTFLAGS="-D warnings" cargo check --tests --offline` exit 0、0 警告；改动生产文件禁用模式 0 命中；无 Cargo 变更/无新 crate |
| 4 | tamper 反证 | **PASS** | T1 恢复 5 码 → 4 个新测试 FAIL；T2 语义去掉 Location 非空/空白判断（presence-only）→ 2 个测试 FAIL；T3 大小写敏感 Location → 4 个测试 FAIL（含混合大小写 `LoCaTiOn`）；恢复后哈希一致、三 crate 全量重现 656 passed。另注：仅把条件中冗余 `v.trim()` 去掉（`!v.is_empty()`）行为等价、14 tests 全过（header 解析处已先 `trim()`） |
| 5 | 改动范围 / 合并冲突解决 / 诚实性 | **PASS（附 N）** | 合并相对首父仅 7 文件；生产行为改动仅 `curl_transport.rs` 1 行条件（`abi.rs` 仅注释）；README 保留 M2 摘要与 W4 附录、含 N-R1/R2 更新、无冲突标记；未改 `divergence.json`/未标 Gate；发现 README M4 节「验证」行合并解冲突时回退了 main 既有事实（见 N-MRG） |

---

## 1. 环境与快照

```bash
git -C /Users/nobody1/Codes/richer-js rev-parse HEAD
# 2eefce26e78d1a79c4e83c11b718946478a51952
git -C /Users/nobody1/Codes/richer-js worktree add --detach /private/tmp/qa-m4-nr12 2eefce26e
git -C /private/tmp/qa-m4-nr12 log -1 --format='%H %P'
# 2eefce26e78d1a79c4e83c11b718946478a51952 16507b52dcafb1d4228de485b6438cc98f4f12ad d3c500cd7a926f24f07754fb4d21e48c7d01b7c4
git -C /private/tmp/qa-m4-nr12 merge-base d3c500cd7 16507b52d
# a62f8996ba5da802444870a87868761297d3e500
```

- 分支提交 `d3c500cd7` 基线 `a62f8996b` 与 README/§15.6 声明的「基线 `a62f8996b`」一致；其父即 `a62f8996b`。
- 快照内无未跟踪 `config/strategy-packs`；所跑测试不依赖该目录。
- 独立 probe 临时文件（测后已删，快照工作树干净）：`rust/crates/richer-supabase/tests/_qa_m4_nr12_curl_probe.rs`、`rust/crates/richer-collector/tests/_qa_m4_nr12_abi_probe.rs`、`rust/crates/richer-cli/tests/_qa_m4_nr12_gmgn_probe.rs`；Node 探针 `/private/tmp/qa-m4-nr12-*.mjs`。

---

## 2. N-R1：`parse_curl_stdout` 任意 3xx+Location 跟随

### 2.1 实现审查

`rust/crates/richer-supabase/src/curl_transport.rs`（diff vs 首父 `16507b52d`）生产行为仅 1 行：

```diff
-        if matches!(code, 301 | 302 | 303 | 307 | 308) {
+        if (300..=399).contains(&code) {
             let has_location = block_headers
                 .iter()
                 .any(|(k, v)| k == "location" && !v.trim().is_empty());
```

其余为文档注释与实际行为说明同步（`1xx` 跳过/`101` fail-loud、任意 3xx 非空 Location 跳过、无 Location/空/空白终态、仅重定向无最终块 fail-loud、body 以 `HTTP/` 开头不误判）。

规则核对（与调用方）：

- 头块状态码解析：取状态行第二 token 解析 `u16` 且限定 `100..=999`，否则 Err；头键统一 `to_ascii_lowercase()`、值 `trim()`；缺少空行终止即 Err。
- `101` → Err（含 `101` 文案）；`100..=199` 跳过（interim，头不泄漏）。
- `300..=399` 且存在 `location` 键、值 `trim()` 非空 → `continue`；否则作为最终响应返回 `(code, block_headers, remaining_data)`。
- 循环结束仍未返回最终块：`saw_header_block` 真 → Err「缺少最终 HTTP 响应块（仅见 1xx/重定向头）」，假 → Err「缺少 HTTP 响应头」。
- 调用方：`run_curl_raw` → `parse_curl_stdout(out.stdout)?`；`SafeCurlTransport`、`richer-engine` `prod::curl_http` 重导出、`richer-collector` `adapters` 重导出均随之传播 `String` 错误。`richer-cli` `gmgn_client::CurlGmgnTransport` 通过 `richer-engine` 重导出调用同一 parser，但 `build_gmgn_curl_args` **刻意无 `-L`**（避免 `X-APIKEY` 跨重定向泄漏）；`richer-web` 的 `db_http.rs`/`ave_client` 是各自独立 curl 实现，不调用此 parser。
- 下游消费方（`HttpJsonRpcTransport`、`chain.rs`、`postgrest.rs`、`EvmRpc` 等）均要求 `(200..300)`，非 2xx 仍 fail-loud，无静默错数据。

### 2.2 独立 probe：真实 curl 8.9.1 行为矩阵

**(a) 全量 3xx 跟随判定（Node 原始 TCP + 系统 curl）**：每个 `300..=399` 返回 `3xx + Location: /next`，第二请求回 200。

```text
FOLLOWED_COUNT=100
NOT_FOLLOWED=none
ERRORS=none
```

即 curl 8.9.1 `-L` 对 **全部 100 个 3xx 状态码**携带非空 Location 都跟随，parser 的 `300..=399` 与之一致（含 QA 原报告未逐一测的 309..398）。

**(b) 边界语义（Node 原始 TCP + 系统 curl；直读 stdout）**：

| 场景 | 真实 curl 8.9.1 | parser 规则 | 一致 |
|---|---|---|---|
| `302`/`300` + Location + 非空中间 body（Content-Length: 10/5） | 跟随 2 次请求；`-i -L` stdout **不输出中间响应 body**，直接下一个 `HTTP/1.1 200` 头块 | 跳过首块，第二块为最终 200 | 是（独立 Rust probe 经 `run_curl_raw` 返回 200/`ok`） |
| `304`+Location、`300→304→399→200` | 跟随；多跳 4 请求 | 跳过各 3xx 块，返回 200 | 是 |
| `Location:`（空）/ `Location:    `（全空白） | **不跟随**（1 请求）；返回原 3xx + body | `trim()` 后为空 → 非 Location → 最终响应 | 是 |
| `location:` / `LoCaTiOn:` | 跟随（大小写不敏感） | 头键小写化 → 跟随 | 是 |
| 多个 `Location` 头：`empty` + `/next` | 跟随 `/next` | 任一非空即跳过 | 是（follow 决策一致） |
| 多个 `Location` 头：`/first` + `/second` | 跟随第一个 `/first` | 任一非空即跳过（不解析目标路径） | 是（follow 决策一致；parser 不负责选 URL） |

**(c) Rust 独立 probe（经 `run_curl_raw` 真实 curl + 纯解析）关键输出**：

```text
PROBE_PURE all 300..=399 + Location -> 200 OK
PROBE_PURE location case/whitespace/tight-colon follow OK
PROBE_PURE all 300..=399 no/empty/whitespace Location -> final OK
PROBE_PURE duplicate Location headers follow OK
PROBE_PURE multi-hop 300->304->399->200 OK
PROBE_PURE 101/1xx-only/redirect-only/truncation/malformed fail-loud OK
PROBE_PURE HTTP/-prefixed body kept verbatim OK
PROBE_CURL all 300..=399 + Location -> 200 (2 reqs) OK
PROBE_CURL no/empty/whitespace Location -> final (1 req) OK
PROBE_CURL multi-hop 300->304->399->200 (4 reqs) OK
PROBE_CURL 302 with intermediate body (curl omits body) -> 200 OK
PROBE_CURL 200 body starting with HTTP/ preserved OK
PROBE_CURL 101 fails loud: curl 传输中断（exit 52）
PROBE_CURL 1xx-only fails loud: curl 传输中断（exit 52）
PROBE_CURL redirect loop err=curl 请求失败（exit 47） requests=51
```

- 重定向循环：curl 默认 `--max-redirs 50`，初始+50 次跟随 = **51 次请求**后退出码 **47**，`curl_failure_message` 映射为 `curl 请求失败（exit 47）`（含 `curl`、不回显 stderr/URL/key），parser 不参与，fail-loud 与文档一致。
- 101 实测 curl 8.9.1 先 exit 52（`curl 传输中断（exit 52）`）；parser 101 分支由纯解析测试与独立 probe 覆盖（与 QA residuals N-R6 观察一致）。
- 纯解析覆盖：`100/102/103` interim→200（interim 头不泄漏）；仅 1xx、300/304/399+Location 仅重定向无最终块、截断 `HTTP/1.1 200 OK\r\nX-Trunc`、非法状态行（`abc`/`99`/`1000`/缺码）、空/非 HTTP 均 Err；`200` 后 body 为 `HTTP/1.1 302 Found\r\nLocation: /x\r\n\r\npayload` 保持原样；`100 + 304(无 Location)` 返回 304。
- 说明：纯解析对 `Location:\t \r\n` 也视为空白→最终；真实 curl 对纯空白 OWS 亦不跟随（实测空格；tab 属 HTTP OWS 同规则，parser `trim()` 处理）。

**(d) GMGN 无 `-L` 路径（不回归）**：

- 代码审查：`richer-cli/src/gmgn_client.rs::build_gmgn_curl_args` 固定 `-sS --noproxy * -m <secs> -K <cfg> -i -X GET`，**无 `-L`**；`CurlGmgnTransport` 仍调用同一 `parse_curl_stdout`。
- 独立 probe（真实 `CurlGmgnTransport` + 系统 curl + loopback）：

```text
PROBE_GMGN_NO_L 302+Location Err=curl 输出缺少最终 HTTP 响应块（仅见 1xx/重定向头） reqs=1
PROBE_GMGN_NO_L 300/304/305/306/308/399+Location fail loud (1 req each)
PROBE_GMGN_NO_L 302-no-Location transport status=302 body=""
```

- 302+Location 与 300/304/305/306/308/399+Location 均单请求、无跟随、parser Err，不接触 `Location` 目标、错误不含 `X-APIKEY`（目标侧 `accept()` 非阻塞确认零连接）。
- 302 无 Location：parser 按规则作为最终响应返回 status=302（`m3_gmgn_http` 既有测试覆盖 302+Location；GMGN 业务层对非 JSON body 报 `non_json_error`，若 body 恰为 `{"code":0,...}` 则按业务层放行——属既有行为，未因 N-R1 改变）。N-R1 将 300/304/305/306/399+Location 的无 `-L` 路径由「返回原状态+body」收紧为 parser fail-loud（更保守），无回归。

**N-R1 结论**：行为与 curl 8.9.1 `-sS -i -L` 实测一致；所有要求项通过；无阻断发现。

---

## 3. N-R2：RPC 固定字严格解码 vs 裸 `abi_decode` 尾随

### 3.1 行为未变核对

- `git diff 16507b52d 2eefce26e -- rust/crates/richer-collector/src/abi.rs` 仅有 8 行 `///` 文档注释新增；过滤 `+` 行中非 `///` 后为空（`NONE`）。
- `rust/crates/richer-supabase/src/curl_transport.rs` 生产行为仅 N-R1 1 行条件（见 §2.1）。
- `rust/crates/richer-collector/tests/prod_adapters.rs` 仅新增测试 `bare_abi_decode_ignores_trailing_word_but_rpc_decoders_are_strict`（+46 行），既有测试未改。
- `rpc.rs` 未改动；其严格检查为既有行为：`require_abi_words`（精确 `words*32`）、`decode_slot0` `!= 7*32`、`decode_observations` `!= 4*32`、`decode_uint_array` `data_end != bytes.len()`、`balance_of`/`liquidity` `!= 32`、`get_reserves` `!= 96`。

### 3.2 独立 probe：ethers 6.16.0（Node）vs Rust 裸 codec vs RPC 解码器

**ethers 6.16.0（`/private/tmp/qa-w5-deps/node_modules/ethers`，本机 Node v23.4.0）**：

```text
ethers decode(uint256, 2 words): OK ["42"]
ethers decode(uint256,uint256, 3 words): OK ["1","2"]
ethers decode(uint256, 1 word): OK ["42"]
ethers decode(uint256, 1 word + 1 byte trailing): OK ["42"]      <-- 注意：ethers 连非 32 对齐尾随也忽略
ethers decode(bool, true + trailing word): OK ["true"]
ethers decode(uint256[], extra trailing word): OK [["5"]]        <-- ethers uint[] 也忽略尾随 word
ethers decode(uint256, zero words): ERR BUFFER_OVERRUN
ethers decode(uint256, 31B): ERR BUFFER_OVERRUN
```

**Rust 独立 probe（临时测试 `_qa_m4_nr12_abi_probe.rs`，测后删除）**：

```text
PROBE_BARE Uint256 2 words -> 42
PROBE_BARE [Uint256,Uint256] 3 words -> 1,2
PROBE_BARE non-aligned trailing bytes -> Err(BUFFER_OVERRUN): data out-of-bounds (... length=33, offset=64, code=BUFFER_OVERRUN, version=6.16.0)
PROBE_BARE insufficient data -> Err
PROBE_RPC balance_of 32B ok / 64B Err(bad balanceOf result)
PROBE_RPC decimals 2 words -> Err
PROBE_RPC get_reserves 4 words -> Err
PROBE_RPC slot0 7 words ok / 8 words Err(invalid slot0 result)
PROBE_RPC observations 4 words ok / 5 words Err(invalid observations result)
PROBE_RPC uint[] valid ok / trailing word Err(trailing data in uint[] result)
```

- 裸 `abi_decode`：对静态类型忽略尾随 **整 word** 返回首词，与 ethers 一致（2 words→42；3 words 2 类型→1,2；Bool 同）；但 Rust 额外要求总长 32 对齐（33 字节尾随 Rust Err，ethers OK）——`collector-core §15.6` O1 已如实写「Rust 额外要求总长 32 对齐」，行为未改。
- RPC 固定字解码器：`balance_of` 32B→42 / 64B→Err；`slot0` 7 词 ok / 8 词 Err；`observations` 4 词 ok / 5 词 Err；`get_reserves` 4 词 Err；`decimals` 2 词 Err；`uint[]`（`router_get_amounts_out`）有效数组解出 `["100","200"]`、尾随 word Err；`get_pair` 2 词 Err。均严格，符合 N-R2 文档说法。
- 注：ethers 对 `uint[]` 尾随 word 实际接受（返回 `[5]`），Rust `decode_uint_array` 更严格（文档已归为「比 ethers 更严格，fail-closed」，未宣称 parity）。

### 3.3 文档措辞核对

- `collector-core.md §15.6` O1：「Rust 额外要求总长 32 对齐；固定字 **RPC 解码器**要求精确 word 数（对静态尾随脏数据比 ethers 更严格，fail-closed，不改），裸 `abi_decode` 本身不强制精确 word 数」——准确，与独立 probe 一致。
- `collector-core.md §15.6` O2 新文：「**静态 uint256 尾随额外字节拒绝**并不在裸 ABI codec 中——裸 `abi_decode(Uint256, 2 words)` 与 ethers 一样忽略尾随返回首词；严格拒绝发生在 RPC 固定字解码器（`require_abi_words`、精确 `bytes.len()` 检查如 `EvmRpc::balance_of` 64B → Err、`decode_slot0` 7 词 / `decode_observations` 4 词 / `decode_uint_array` `data_end != bytes.len()` 尾随拒绝）」——逐项与源码/probe 一致。
- `external-market.md` r8 注记：仅更新共享 parser 的任意 3xx+Location 规则与 `prod_evm_rpc` 200/4xx/5xx 语义不变；与实现一致。
- `README.md` M4 O1/O2 行与 N-R1/R2 收口行：核心措辞准确；但测试注释「ethers BUFFER_OVERRUN parity」不准确（见 N-R2-A）。
- `abi.rs` 新注释：「for static types (e.g. `Uint256`), trailing whole words are ignored ... same as ethers v6 `AbiCoder.decode` with default (`allowLoose=false`)」——对「尾随整 word」成立；ethers 连非对齐尾随字节也接受，Rust 更严格（O1 已记录）；建议可补一句避免读者认为完全等同。

**N-R2 结论**：行为未变；测试锁正确；文档核心准确无矛盾（附测试注释精度 N）。

---

## 4. 自动化测试 / 警告 / 静态扫描

```bash
source "$HOME/.cargo/env"
CARGO_TARGET_DIR=/private/tmp/qa-m4-nr12-target \
  cargo test --manifest-path /private/tmp/qa-m4-nr12/rust/Cargo.toml \
  -p richer-supabase -p richer-collector -p richer-engine --offline
# 70 result lines / 656 passed / 0 failed / 0 ignored；EXIT=0
# （grep -E 'test result:.*failed' 过滤 ' 0 failed' 后为空）
```

| 套件/检查 | 结果 |
|---|---|
| 三 crate 全量（richer-supabase + richer-collector + richer-engine） | **70 suites / 656 passed / 0 failed / 0 ignored**（tamper 恢复后复跑同结果） |
| `richer-supabase --test curl_transport` | **14 passed** |
| `richer-collector --test prod_adapters` | **39 passed** |
| `richer-engine --test m5_prod_adapters` | **30 passed** |
| `richer-cli --test m3_gmgn_http` | **14 passed**（恢复后复跑 14 passed） |
| 工作区 `RUSTFLAGS="-D warnings" cargo check --tests --offline`（11 crate 全部 Checking） | **exit 0，0 warning，0 error** |
| 生产改动文件禁用模式扫描（`.unwrap(`/`.expect(`/`panic!`/`unsafe`/`SystemTime`/`.round(`） | `curl_transport.rs`/`abi.rs` 均 0 命中；diff 新增行 0 命中 |
| `git diff 16507b52d 2eefce26e -- 'rust/**/Cargo.toml' rust/Cargo.lock` | 0 行（无新 crate/无 Cargo 变更） |

---

## 5. tamper 反证

基准哈希（tamper 前/恢复后一致）：

```text
ee67191b47ff6abacfd5115b2f427b1ba8172d3007df4c3372602821ae73643c  rust/crates/richer-supabase/src/curl_transport.rs
faf6a2aa1d7b83f8744a8c9e59a249aff62794cbed33af0087b186c222369f01  rust/crates/richer-collector/src/abi.rs
```

| tamper | 改动 | committed 测试结果 | 捕获 |
|---|---|---|---|
| T1 恢复仅 5 个重定向码 | `if (300..=399).contains(&code)` → `if matches!(code, 301 \| 302 \| 303 \| 307 \| 308)` | `test result: FAILED. 10 passed; 4 failed`：`parse_follows_any_3xx_with_location_until_final_response`、`curl_loopback_any_3xx_with_location_follows_to_200`、`parse_rejects_101_and_malformed_or_incomplete_output`、`curl_loopback_multi_hop_3xx_chain_follows_to_200` | 捕获（4 新测试 FAIL，与提交说明一致） |
| T2a 语义去掉 Location 非空/空白判断 | `.any(\|(k, v)\| k == "location" && !v.trim().is_empty())` → `.any(\|(k, _v)\| k == "location")`（presence-only） | `test result: FAILED. 12 passed; 2 failed`：`parse_returns_redirect_without_location_as_final_response`、`curl_loopback_any_3xx_without_or_empty_location_is_final` | 捕获 |
| T2b 仅去掉条件内冗余 `trim()` | `!v.trim().is_empty()` → `!v.is_empty()` | `test result: ok. 14 passed; 0 failed` | 行为等价（见下） |
| T3 Location 大小写敏感 | 去掉头键 `to_ascii_lowercase()` 且条件改 `k == "Location"` | `test result: FAILED. 10 passed; 4 failed`：`parse_follows_any_3xx_with_location_until_final_response`（含 `LoCaTiOn` 用例）、`parse_follows_redirect_blocks_with_location_and_keeps_final_body`、`parse_returns_redirect_without_location_as_final_response`、`parse_skips_all_1xx_interim_blocks_until_final_response` | 捕获 |

- T2b 说明：`curl_transport.rs:214` 在解析头行时已对值执行 `.trim()`，故空白-only Location 存为 `""`；条件里的 `!v.trim().is_empty()` 是防御性冗余，仅去掉它不改变任何可观察行为（14/14 仍过），不算有意义的语义 tamper。语义去空白判断由 T2a 证明被捕获（含真实 curl loopback 用例）。
- 每次 tamper 后均 `git checkout -- rust/crates/richer-supabase/src/curl_transport.rs` 恢复，哈希回到 `ee67191b…`；随后全套三 crate 复跑 **70 suites / 656 passed / 0 failed / 0 ignored**，`m3_gmgn_http` 14 passed。

---

## 6. 改动范围、合并冲突解决与诚实性

- 相对首父 `16507b52d` 改动仅 7 文件：`README.md`、`collector-core.md`、`external-market.md`、`abi.rs`（仅注释）、`prod_adapters.rs`（+46 测试）、`curl_transport.rs`（生产行为 1 行条件 + 注释）、`tests/curl_transport.rs`（+195 测试）。相对分支提交 `d3c500cd7`，合并结果差异为 main 侧既有提交内容 + README 冲突解。
- `grep` 冲突标记（`<<<<<<<`/`=======`/`>>>>>>>`）在全部 7 个改动文件中 0 命中。
- README 冲突解决后保留：`## M2 182 真实窗口对拍 + M2-T9 … 交付摘要（2026-12-25；PM r6 同步）` 整节、`## M6 W4 共享核心切换 + W8/W6/W7 残余处置交付附录` 整节，以及 N-R1/R2 收口条目；`git diff 16507b52d 2eefce26e -- README.md` 仅改 M4 残余节 8 行。
- 未改 `divergence.json`；提交标题/说明、README、spec 均未宣称 M4 Gate 完成（README 首部状态表仍写 M4 待 Gate 4；N-R 收口条目标注进 §15.6、不标 Gate）。
- 诚实性限制：未做真实 ANKR 外网、真实 PostgREST/DB、真实 key、182 影子对拍；GMGN 仅 loopback curl 运输与既有 14 测试；范围仅 N-R1/N-R2。

---

## 7. 发现（B / N）

**阻断（B）**：无。

**非阻断（N）**：

- **N-R2-A（测试注释精度，非阻断）**：`rust/crates/richer-collector/tests/prod_adapters.rs` 新测试注释写 `Non-word-aligned trailing bytes still fail the bare codec (ethers BUFFER_OVERRUN parity).`。实测 ethers 6.16.0 对 `uint256` 33 字节输入（1 word + `ff`）返回 `42`（不抛 BUFFER_OVERRUN），仅 0/31 字节等不足时才 `BUFFER_OVERRUN`；Rust 额外 32 对齐要求是比 ethers 更严格（`collector-core §15.6` O1 已写明），并非 parity。断言本身正确；建议改注释为「ethers accepts; Rust stricter (32-byte alignment, malformed-only fail-closed)」。`abi.rs` 注释说「trailing whole words ... same as ethers」对整 word 成立，可补注 ethers 也接受非对齐尾随字节、Rust 更严格。
- **N-MRG（README 合并解冲突回退既有验证事实，非阻断）**：`docs/rust-migration/README.md` M4 残余节「验证」行由首父的「50 suites/350 passed（47 binaries + 3 doc harness）；四 crate 98 result lines/820 passed；`prod_adapters` 38、`curl_transport` 9、`w7_unit` 11、`m5_prod_adapters` 30；…独立 QA 复验（`qa-m4-residuals-verification.md`）7/7 tamper 捕获并恢复；无新 crate；残余 N-R1..R8 留档；不构成 Gate 4」被解冲突成分支基线的旧句「…`curl_transport` 9 …；tamper 3 项均捕获并恢复；无新 crate」。导致该行与 README 首部状态表（仍写 7/7 tamper、N-R1..R8）及 `qa-m4-residuals-verification.md`（7/7 tamper）不一致，并丢掉「残余 N-R1..R8 留档 / 不构成 Gate 4」措辞（节标题仍写「不构成 Gate」）。建议恢复首父细节后再追加 N-R1/N-R2 条目；不影响代码/N-R1/N-R2 功能结论。
- **N-DOC-GMGN（文档措辞略宽，非阻断）**：`collector-core §15.6` N-R1 条目写「`richer-cli --test m3_gmgn_http` 14 passed（无 `-L` 消费方回归，3xx 仍 fail-loud）」。实测无 `-L` 的 GMGN 路径：3xx+Location 由 parser fail-loud；3xx 无 Location 仍按最终响应返回原状态（此为该函数设计），GMGN 业务层在 body 非 JSON 时报错、但若 body 为 `{"code":0,...}` 会按 `code` 放行（既有行为，未因 N-R1 回归）。建议措辞限定为「3xx+Location fail-loud；无 Location 3xx 按终态返回（既有）」。
- **N-COV（测试覆盖边角，非阻断）**：`curl_loopback_any_3xx_without_or_empty_location_is_final` 的 empty-location 只发 `Location: `（一个空格），未含多空格/全空白真实 curl 用例（纯解析测试覆盖 `Location:    `，独立 probe 实测真 curl 全空白不跟随）；`curl_loopback_redirect_loop_fails_loud_at_curl_cap` 仅断言 `err.contains("curl")` 且 `count > 2`，未断言 exit 47（独立 probe 确认实际为 `exit 47`、51 次请求）。不影响功能正确性。

---

## 8. 复验结论

**PASS（scope-limited：N-R1 / N-R2 闭合；不构成 Gate）。**

- N-R1：`parse_curl_stdout` 对任意 `3xx`（`300..=399`）携带非空 `Location`（大小写不敏感、空白值不算）跳过，与系统 curl 8.9.1 `-sS -i -L` 全 100 码实测一致；无/空 Location 终态、1xx/101/截断/非法/仅重定向 fail-loud、多跳/循环/body 前缀语义均正确；GMGN 无 `-L` 路径 fail-loud 无回归。
- N-R2：仅注释+文档+测试锁，无行为变化；裸 `abi_decode` 静态尾随整 word 忽略与 ethers 6.16.0 一致，RPC 固定字解码器严格拒绝尾随；文档核心措辞准确。
- 测试 70 suites / 656 passed / 0 failed / 0 ignored（curl_transport 14、prod_adapters 39、m5_prod_adapters 30），m3_gmgn_http 14 passed，工作区 `-D warnings` 0 警告；3 项 tamper 均被 committed 测试捕获并恢复全绿；改动范围符合声明、无冲突残留、未标 Gate。
- 上述 N 项均为文档/注释/测试覆盖边角非阻断，不影响 N-R1/N-R2 验收。

---

*报告产出：独立 rm-qa 复验；分支 `qa/m4-nr1-r2`（基于 `2eefce26e`）；未 push。*
