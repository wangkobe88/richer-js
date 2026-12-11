// 审计配套·as-of 买点定位（纯函数，零 DB 零网络；audit.cjs / block-features.cjs 共用）——把一条买信号对到「触发它的那一笔 tick」（fire tick）
//   为什么不能按信号时刻截（2026-12-11 事故）：回测买评估是去抖到期后由**下一笔 tick 的到达**触发，因子表 / 门层都建在这一笔之上；
//   信号行时刻（created_at）是去抖到期时刻，落在上一块与这一块之间；而 tick 的 block_time 只有整秒、一秒里有 2~3 个块——
//   「时刻 ≤ 信号时刻的最后一笔」取到的是该秒链上最晚的一笔，常常在 fire tick **之后**（同秒的后面几个块=马后炮）。
//   首版静态口径「买点最新一笔是卖出」就是这样被污染的：w2 静态 31 回合 vs 引擎键 anchorTickIsBuy==0 只有 20 回合，两者仅 13 回合重合。
//   现行定位：fire 因子表里的 sinceLaunchTrades = 喂进 FA 的全史笔数 N（尘 tick 不喂、离群价行照喂）→ fire tick = 该票非尘 tick 按链上真序的第 N 笔。
//   两道自检：①fire tick 的买卖方向 = anchorTickIsBuy；②前 N 笔的有成交块数 − tradedBlkCount = 块数差。
//     方向不符不认（回落时刻截）。块数差：tradedBlkCount 只数**可靠价 tick** 所在的块（小额 / 离群价 tick 喂 FA、计笔数、不开块）→ 差恒 ≥ 0，
//     小正数是正常的（首版把「差 ≠ 0」一律标 verified_blkdiff，三窗近四成信号中招——实为只含小额 tick 的块）；
//     差 < 0 = 因子表里的笔数比全史有成交块数还少 = 状态被清过（prune 复流后 N 从 0 重计，对到的会是更早的一笔）→ 不认（prune_suspect）。
//   audit.cjs 另打印一行独立佐证：已成交回合的「成交价 ÷ fire tick 价」分位数——定位错了（在急拉里差几笔 tick）这个比值会散开。
'use strict';
const DUST = 0.001; // 回测尘门缺省 minTickBnb：bnb_amount < 0.001 的 tick 不喂 FA（backtest.dustTickGate 缺省开）
const keyOf = (t) => (Number.isFinite(t.bn) ? t.bn : -1) * 1e9 + (Number.isFinite(t.li) ? t.li : 0);
const fed = (arr) => arr.filter((t) => (t.bnb === null || t.bnb === undefined ? 0 : t.bnb) >= DUST);

/**
 * @param {Array} arr 该票全部 tick（已按 链上真序 排好；字段 ms/p/out/bnb/buy/bn/li）
 * @param {Object|null} tf 信号 fire 因子表（数值键）
 * @returns {{ fire: Object|null, fed: Array|null, asis: string, blkDiff: number|null }}
 *   asis: verified=对到 fire tick 且方向自检过（块数差 ≥0 或没法比）｜mismatch=方向不符（不认，回落时刻截）｜
 *         prune_suspect=块数差 <0（状态被清过，不认）｜nofed=缓存里的非尘笔数少于 N（缓存残缺）｜timecut=因子表没带 N（回落时刻截）
 */
function locateFire(arr, tf) {
    const n = tf && typeof tf.sinceLaunchTrades === 'number' && Number.isFinite(tf.sinceLaunchTrades) ? tf.sinceLaunchTrades : null;
    if (!arr || !arr.length || !(n >= 1) || n !== Math.floor(n)) return { fire: null, fed: null, asis: 'timecut', blkDiff: null };
    const f = fed(arr);
    if (f.length < n) return { fire: null, fed: f, asis: 'nofed', blkDiff: null };
    const fire = f[n - 1];
    const side = tf.anchorTickIsBuy;
    if (side === 0 || side === 1) {
        if ((fire.buy ? 1 : 0) !== side) return { fire: null, fed: f, asis: 'mismatch', blkDiff: null };
    }
    let blkDiff = null;
    if (typeof tf.tradedBlkCount === 'number' && Number.isFinite(tf.tradedBlkCount)) {
        const set = new Set();
        for (let i = 0; i < n; i++) set.add(f[i].bn);
        blkDiff = set.size - tf.tradedBlkCount;
        if (blkDiff < 0) return { fire: null, fed: f, asis: 'prune_suspect', blkDiff };
    }
    return { fire, fed: f, asis: 'verified', blkDiff };
}

/** 时刻截（回落口径，asis≠verified 时才用）：时刻 ≤ tMs 的最后一笔有价 tick */
function cutByTime(arr, tMs) {
    if (!arr) return null;
    for (let i = arr.length - 1; i >= 0; i--) if (arr[i].ms <= tMs) return arr[i];
    return null;
}

module.exports = { DUST, keyOf, fed, locateFire, cutByTime };
