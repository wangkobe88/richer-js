'use strict';

/**
 * BlockClock：回测亚秒虚拟时钟（T308 续，2026-12-06）。
 *
 * 为什么需要它：BSC 出块间隔 450ms（实测 2.221 块/秒，p5~p95 = 449~451ms），但链上 block_time
 * 只有整秒——同一秒里通常有 2~3 个块。回测把 tick.timestamp（整秒）当虚拟时钟喂给买评估去抖器，
 * 同一秒的 tick 在时钟上「同时」到达、静默永远凑不满 signalDebounceMs，于是去抖到期只可能发生在
 * 下一秒的首笔 tick 之前：**回测的评估单位是「一秒」（signalDebounceMs 在 (0,1000) 内取任何值
 * 行为都一样）**。而实盘的去抖是墙钟上的尾随去抖（TickDebouncer real 模式）：同一块的多笔 tick
 * 几毫秒内到齐、相邻块到达间隔中位 450ms——去抖小于块间隔时评估单位是「一个块」。
 * 两个虚拟窗口严格 A/B 的结论：这是虚拟/实盘与回测成交集合不一致的主因（开盘捆绑簇上虚拟在
 * 簇的第 2~3 笔就评估成交，回测看到整簇之后的状态）。
 *
 * 本时钟给每个块一个亚秒时刻（vt）：
 *   - 同一块内的全部 tick 同一时刻（块是评估的最小单位——实盘也无法在同一块里插入交易）；
 *   - 相邻块间隔 = 块号差 × blockIntervalMs（块号是全局单调的，没有成交的块也占时间）；
 *   - vt 的整数秒部分恒等于 block_time：相位钳在 [0,1000) 内，只在秒边界按 block_time 重新对齐
 *     （出块节拍估计与 block_time 不一致时，以 block_time 为准：节拍落后于秒边界 → 抬到秒初；
 *     节拍越过秒末 → 压到该秒最后一毫秒）。
 * 块间隔由 estimateBlockIntervalMs 从回放流实测（缺省 450）；真实出块略慢于所用节拍时节拍会累计超前，
 * 所以回测引擎恒用实测值。
 * 首块的相位未知（block_time 只有整秒）→ 锚在该秒起点；此后每经过一次秒边界抬升，与真实时刻的
 * 差距缩小，最多 20 个块（9 秒）内收敛到 < blockIntervalMs 的公因数 granularity（450ms 节拍下
 * ≤ 50ms）。**相邻块间隔恒 ≥ blockIntervalMs**（抬升只会把间隔拉大），所以
 * signalDebounceMs ≤ blockIntervalMs 时恒为按块评估，与实盘同参数下的行为一致
 * （实测 200ms：块被拆开 0.005%~0.03%、相邻块被合并 0.2%~0.5%）。
 *
 * 用法：输入必须按链上真序（块号、日志序）逐块到达；`annotate(ticks)` 给已排好序的回放数组逐笔
 * 写 `t.vt`。纯计算、零 DB 零网络。
 */

const DEFAULT_BLOCK_INTERVAL_MS = 450; // BSC 出块间隔缺省（2026-12-05/06 两窗 95,321 笔 tick + w1102 抽样实测 2.221~2.222 块/秒）

/**
 * 从回放 tick 流实测出块间隔（ms）：等距抽样 ≤ 256 笔，块号对 block_time 最小二乘斜率 dt/db。
 * block_time 只有整秒——单个采样点的量化误差 ≤ 1s，最小二乘在整条流上平均后可忽略
 * （单测：真实 450.3ms × 10 万块 → 估计误差 < 0.02ms）。固定 450 的节拍遇到略慢的真实出块
 * （450.3ms）会每块超前 0.3ms、每 1500 块（约 11 分钟）累积到半个块——按实测值走才不漂。
 * 估不出来（流太短 / 缺块号 / 跨度不足 1000 块）→ null，调用方用缺省值。
 * @param {Array<Object>} ticks 已按链上真序排好的回放数组
 * @returns {number|null}
 */
function estimateBlockIntervalMs(ticks) {
  if (!Array.isArray(ticks) || ticks.length < 2) return null;
  const n = ticks.length, step = Math.max(1, Math.floor(n / 256));
  const pts = [];
  for (let i = 0; i < n; i += step) {
    const t = ticks[i];
    const blk = Number(t && t.block_number);
    if (t && t.timestamp != null && Number.isFinite(blk)) pts.push([blk, Number(t.timestamp)]);
  }
  if (pts.length < 2) return null;
  const db = pts[pts.length - 1][0] - pts[0][0];
  if (!(db >= 1000)) return null;
  let mb = 0, mt = 0;
  for (const [b, t] of pts) { mb += b; mt += t; }
  mb /= pts.length; mt /= pts.length;
  let num = 0, den = 0;
  for (const [b, t] of pts) { num += (b - mb) * (t - mt); den += (b - mb) * (b - mb); }
  if (!(den > 0) || !(num > 0)) return null;
  return num / den;
}

class BlockClock {
  /**
   * @param {Object} [opts]
   * @param {number} [opts.blockIntervalMs] 出块间隔（须在 (0,1000) 内）
   */
  constructor({ blockIntervalMs = DEFAULT_BLOCK_INTERVAL_MS } = {}) {
    if (!(blockIntervalMs > 0) || blockIntervalMs >= 1000) {
      throw new Error(`BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 ${blockIntervalMs}`);
    }
    this.blockIntervalMs = blockIntervalMs;
    this._lastBlock = null;
    this._lastVt = null;
    this.stats = { blocks: 0, clampUp: 0, clampDown: 0, reanchored: 0, timeRegress: 0, noBlock: 0 };
  }

  /**
   * 某块的时刻（ms）。同块重复调用返回同一时刻。
   * @param {number|null} blockNumber 块号（缺席 → 原样返回 blockTimeMs，不动状态）
   * @param {number} blockTimeMs 该块的 block_time（ms）
   */
  timeOf(blockNumber, blockTimeMs) {
    const secMs = Math.floor(blockTimeMs / 1000) * 1000;
    const blk = Number(blockNumber);
    if (blockNumber == null || !Number.isFinite(blk)) {
      this.stats.noBlock++;
      return blockTimeMs;
    }
    if (this._lastBlock === null || blk < this._lastBlock) {
      // 首块，或块号倒退（输入未按链上真序 / 数据形状异常）：锚到该块所在秒的起点
      if (this._lastBlock !== null) this.stats.reanchored++;
      this._lastBlock = blk;
      this._lastVt = secMs;
      this.stats.blocks++;
      return this._lastVt;
    }
    if (blk === this._lastBlock) return this._lastVt;

    const lastSecMs = Math.floor(this._lastVt / 1000) * 1000;
    const lastPhase = this._lastVt - lastSecMs;
    const s = Math.max(0, Math.round((secMs - lastSecMs) / 1000)); // 相对上一块所在秒前进了几个整秒
    if (secMs < lastSecMs) this.stats.timeRegress++;
    // 按出块节拍推进：距上一块所在秒起点的毫秒数
    let y = lastPhase + (blk - this._lastBlock) * this.blockIntervalMs;
    const lo = s * 1000, hi = (s + 1) * 1000; // 落在本块 block_time 所在秒内的合法区间
    if (y < lo) { y = lo; this.stats.clampUp++; }
    else if (y >= hi) { y = hi - 1; this.stats.clampDown++; }
    this._lastBlock = blk;
    this._lastVt = lastSecMs + y;
    this.stats.blocks++;
    return this._lastVt;
  }

  /**
   * 给已按链上真序排好的回放 tick 数组逐笔写 `t.vt`。
   * @param {Array<Object>} ticks
   * @returns {number} 写入的 tick 数
   */
  annotate(ticks) {
    let n = 0;
    for (const t of ticks) {
      if (!t || t.timestamp == null) continue;
      t.vt = this.timeOf(t.block_number, t.timestamp);
      n++;
    }
    return n;
  }
}

module.exports = { BlockClock, DEFAULT_BLOCK_INTERVAL_MS, estimateBlockIntervalMs };
