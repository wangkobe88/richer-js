/**
 * 回测跑批器日志解析纯函数（零 DB 零网络；JS / Rust 引擎日志同口径）。
 *
 * 从 `logs/experiment-<id>-<UTC日期>.log` 内容解析：
 *   - 完整性三条：`[ERROR]` / `落库失败` / `因子门异常` 逐行计数
 *   - `📊 收益统计已写入` 尾段、`✅ 回放完成` 尾段
 *   - `策略包解析`（截 260 UTF-16 单元，after last `] `）
 *   - `pointType 模块启用`（截 200）
 *   - `TYPES`：含「点位类型/pointType」且含「激活/不激活/停用」的前 4 行（截 300）
 *
 * Rust `richer-cli backtest` 的日志行格式与 marker 与此同文：
 *   `[ISO] [INFO][BacktestEngine][expId] 📦 策略包解析 | <pack> v<version> | ...`
 *   `[ISO] [INFO][BacktestEngine][expId] 🧭 pointType 模块启用 | PT###`
 *   `[ISO] [INFO][BacktestEngine][expId] ✅ 回放完成，耗时 ...`
 *   `[ISO] [INFO][BacktestEngine][expId] 📊 收益统计已写入: ...`
 *   失败路径含 `[ERROR]` / `落库失败` / `因子门异常` 关键词（见 spec §5.4.3 #7）。
 * 注：Rust 目前无单独「买入点位类型激活」行；`策略包解析` 行带卖出点位类型「激活/停用」，
 * 会被 TYPES 过滤器捕获（非关键断言）。
 */
'use strict';

function countLinesWith(lines, sub) {
  let n = 0;
  for (const l of lines) if (l.includes(sub)) n++;
  return n;
}

function lastLineWith(lines, sub) {
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].includes(sub)) return lines[i];
  return '';
}

function afterLastMarker(line, marker) {
  const i = line.lastIndexOf(marker);
  return i >= 0 ? line.slice(i + marker.length) : line;
}

function afterLastBracket(line) {
  const i = line.lastIndexOf('] ');
  return i >= 0 ? line.slice(i + 2) : line;
}

/** 纯解析：返回完整性计数、协议字段与断言结果（不抛错）。 */
function parseBacktestLog(content, { expectPack = '', expectPt = '' } = {}) {
  const text = String(content == null ? '' : content);
  const lines = text.split('\n');
  const E = countLinesWith(lines, '[ERROR]');
  const W = countLinesWith(lines, '落库失败');
  const G = countLinesWith(lines, '因子门异常');
  const stats = afterLastMarker(lastLineWith(lines, '收益统计已写入'), '📊 ');
  const replay = afterLastMarker(lastLineWith(lines, '回放完成'), '✅ ');
  const packLine = afterLastBracket(lastLineWith(lines, '策略包解析')).slice(0, 260);
  const ptLine = afterLastBracket(lastLineWith(lines, 'pointType 模块启用')).slice(0, 200);
  const typeLines = lines
    .filter((l) => (l.includes('点位类型') || l.includes('pointType'))
      && (l.includes('激活') || l.includes('不激活') || l.includes('停用')))
    .slice(0, 4)
    .map((l) => afterLastBracket(l).slice(0, 300))
    .join('\n');
  const hasStats = text.includes('收益统计已写入');
  const hasPack = expectPack ? text.includes(expectPack) : false;
  const hasPt = expectPt ? text.includes(expectPt) : false;
  const integrityZero = E === 0 && W === 0 && G === 0;
  return {
    E, W, G, stats, replay, packLine, ptLine, typeLines,
    hasStats, hasPack, hasPt, integrityZero,
  };
}

module.exports = {
  countLinesWith,
  lastLineWith,
  afterLastMarker,
  afterLastBracket,
  parseBacktestLog,
};
