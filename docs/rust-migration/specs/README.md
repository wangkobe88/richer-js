# JS 语义规格（specs/）

由 `rm-js-archaeologist` 在实现前产出：`docs/rust-migration/specs/<crate>/<module>.md`。

每份 spec 必须包含：
1. **范围**：JS 文件路径 + 导出/入口函数 + 对应 `pointtype-arm-matrix.json` / `test-matrix.json` 条目。
2. **输入/输出契约**：字段、类型、null/缺失语义、排序/顺序、时间/时钟注入点。
3. **核心算法/判据**：逐分支、阈值、优先级、fail-open/closed 方向、错误传播。
4. **边界与反例**：来自 JS 单测/台账事故反证的 fixture 需求（至少覆盖每个 arm/condition 的真假两侧）。
5. **停用模块耦合**：引用的 narrative/gmgn 等字段默认值及对拍要求。
6. **验收测试清单**：Rust 单测名 + 对拍 fixture id + 需要临时开启的 inactive pointType/arm 列表。

规则：spec 不得自行改策略语义；歧义处标 `OPEN-QUESTION` 交 Lead/用户裁定。
