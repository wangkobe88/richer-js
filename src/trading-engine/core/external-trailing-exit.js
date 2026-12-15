/**
 * 外盘回撤退出策略（纯函数，零 IO/零 DB/零 Date.now）
 *
 * 用户裁定（2026-12-15，羊高案）：出内盘的 live 持仓由外盘行情全权接管——
 *   - 外盘首笔成交价作为初始最高价（peak）；
 *   - 之后继续创新高则不卖（"继续涨则不卖"）；
 *   - 从最高点回落 ≥ drawdownPct（缺省 25%）全清剩余仓位。
 * 用 Decimal 做边界比较（25% 恰线必须稳定命中，不能用 float 误差决定卖不卖）。
 */

const Decimal = require('decimal.js');

const DEFAULT_DRAWDOWN_PCT = 25;

/**
 * @param {Object} state - 当前状态 { peakPriceBnb?, lastPriceBnb?, peakAt?, lastAt? }
 * @param {string|number|Decimal} priceBnb - 本笔外盘成交后价格（BNB per token）
 * @param {Object} [opts]
 * @param {number} [opts.drawdownPct=25]
 * @param {number} [opts.nowMs] - 调用方传入时间（禁止函数内 Date.now）
 * @returns {{ state: Object, shouldSell: boolean, isNewPeak: boolean, drawdownPct: number }}
 */
function evaluateExternalTrailingExit(state, priceBnb, opts = {}) {
    const drawdownThreshold = opts.drawdownPct == null ? DEFAULT_DRAWDOWN_PCT : Number(opts.drawdownPct);
    if (!Number.isFinite(drawdownThreshold) || drawdownThreshold <= 0 || drawdownThreshold >= 100) {
        throw new Error(`external trailing exit: drawdownPct 非法 (${opts.drawdownPct})`);
    }
    let price;
    try {
        price = new Decimal(priceBnb);
    } catch {
        throw new Error(`external trailing exit: priceBnb 非法 (${priceBnb})`);
    }
    if (!price.isFinite() || price.lte(0)) {
        throw new Error(`external trailing exit: priceBnb 必须为正有限数 (${priceBnb})`);
    }

    const next = { ...(state || {}) };
    const prevPeak = next.peakPriceBnb != null && next.peakPriceBnb !== ''
        ? new Decimal(next.peakPriceBnb)
        : null;
    const nowMs = opts.nowMs != null ? opts.nowMs : null;

    // 首笔外盘价 = 初始峰值；继续上涨/持平则刷新峰值、不卖
    if (prevPeak == null || price.gte(prevPeak)) {
        next.peakPriceBnb = price.toString();
        next.peakAt = nowMs;
        next.lastPriceBnb = price.toString();
        next.lastAt = nowMs;
        next.drawdownPct = 0;
        return { state: next, shouldSell: false, isNewPeak: true, drawdownPct: 0 };
    }

    const drawdown = prevPeak.minus(price).div(prevPeak).times(100);
    const drawdownNum = drawdown.toNumber();
    next.peakPriceBnb = prevPeak.toString();
    next.lastPriceBnb = price.toString();
    next.lastAt = nowMs;
    next.drawdownPct = drawdownNum;
    const shouldSell = drawdown.gte(drawdownThreshold);
    if (shouldSell) next.triggeredAt = nowMs;
    return { state: next, shouldSell, isNewPeak: false, drawdownPct: drawdownNum };
}

module.exports = {
    DEFAULT_DRAWDOWN_PCT,
    evaluateExternalTrailingExit,
};
