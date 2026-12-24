# Rust 迁移 JS↔Rust 严格对拍工具（M0）

契约：非浮点字段逐位一致；浮点 abs/rel ≤ 1e-9；缺失字段 ≠ null；数组顺序严格；对象键序无关。
Rust 侧镜像实现见 `rust/crates/richer-core/src/compare.rs`。

## 已就绪（M0）

```bash
node scripts/rust-parity/compare.cjs --js js.json --rust rust.json [--abs-tol 1e-9] [--rel-tol 1e-9] [--max-diffs 20] [--json]
# 退出码：0=PASS 1=DIFF 2=用法/读取错误
node test/_test_rust_parity_compare.cjs
```

## 规划接口（M1–M6 接入，随 crate 交付实现）

| 脚本 | 用途 |
|---|---|
| `record.cjs` | 跑 JS oracle，录制 module fixture（因子快照 / 信号 / 成交 / 门层 / 路由响应 / WSS 帧）到 `rust/fixtures/` 或 182 大 fixture 索引 |
| `replay.cjs` | 用 Rust 二进制跑同一 fixture，输出同构 JSON |
| `compare.cjs` | 统一比较（本文件） |
| `fuzz.cjs` | 差分 fuzz（条件表达式 / 随机 tick 流 / 非法配置），记录种子与最小反例 |
| `benchmark.cjs` | 同窗口/同硬件 wall-clock + CPU/RSS 对比（182） |

大 fixture 不进 git：`docs/rust-migration/fixture-index.json` 记 182 路径 + sha256。
