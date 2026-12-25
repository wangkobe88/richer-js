#!/usr/bin/env node
/**
 * Flap 非 BNB quote（nativeToQuoteSwap 未启用，如 LTC quote）买卖换算单测
 * （2026-12-20 T425；零 DB 零网络）
 *
 * 事故现场：实盘 bd1c5d51 16:42:53Z squattercoin 0x84a70342…7777（flap，quote=LTC
 * 0x4338665c…）买入失败——Portal quoteExactInput(BNB→token) revert
 * NativeToQuoteSwapNotSupported()（selector 0x6a855977）。链上实测：该 quote 的
 * BNB→token 与 token→BNB 均 revert 该错，但 LTC→token / token→LTC 正常；
 * PCS V2 WBNB/LTC 池有流动性（router.getAmountsOut 可用）。
 *
 * 修复：仅当 Portal 报 0x6a855977 时走 quote 域两段式——
 *   买：PCS BNB→quote（approve quote→Portal）→ Portal swapExactInput(quote→token)
 *   卖：Portal swapExactInput(token→quote)（approve quote→PCS）→ PCS quote→BNB
 * BNB 盘/nativeToQuoteSwap 已启用盘（FXIon/BTCB 等）仍走原直连路径零额外 RPC。
 *
 * 覆盖：
 *   A 错误判定：0x6a855977 各 ethers 嵌套形状命中；其它错误不命中
 *   B 买换算成功：顺序/参数/minOut 锚/L1/余额差/结果字段
 *   C 买换算 allowance 已 Max → 不发 approve
 *   D 买直连路径零扰动（不查状态/不碰 router）
 *   E 买其它错误 fail-closed 零发单
 *   F 买换算无 PCS 路由 → 发单前 fail-closed
 *   G 买换算状态矛盾（nativeSwap true / quote=0）→ 零发单
 *   H 买换算 L1 不达标 → 发单前拒
 *   I 卖换算成功：参数/两段 gas 补偿/结果字段/顺序
 *   J 卖换算 L1 不达标 → 零发单
 *   K 卖换算状态矛盾 → 零发单
 *   L 卖直连路径零扰动
 *
 * 运行：node test/_test_flap_quote_conversion.cjs
 */

'use strict';
const assert = require('assert');
const path = require('path');
const { ethers } = require('ethers');
const ROOT = path.resolve(__dirname, '..');
const FlapPortalTrader = require(path.join(ROOT, 'src/trading-engine/traders/implementations/FlapPortalTrader'));

let passed = 0;
function ok(cond, label, detail) {
    if (!cond) throw new Error(`FAIL: ${label}${detail !== undefined ? ` | ${detail}` : ''}`);
    passed++;
    console.log(`  ✅ ${label}`);
}

const Q = (s) => ethers.parseUnits(String(s), 18);
const WALLET = '0x' + 'aa'.repeat(20);
const TOKEN = '0x' + '11'.repeat(20);
const QUOTE_LTC = '0x4338665CBB7B2485A8855A139b75D5e34AB0DB94';
const WBNB = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';
const ZERO = ethers.ZeroAddress;

function nativeSwapError() {
    const e = new Error('execution reverted (unknown custom error) (action="call", data="0x6a855977")');
    e.code = 'CALL_EXCEPTION';
    e.data = '0x6a855977';
    return e;
}

function mkErc20(addr, st) {
    return {
        address: addr,
        interface: { encodeFunctionData: (fn, args) => `0x${fn}:${args ? args.length : 0}` },
        balanceOf: async (owner) => {
            st.reads.push({ addr, method: 'balanceOf', owner });
            return st.balanceOf();
        },
        allowance: async (owner, spender) => {
            st.reads.push({ addr, method: 'allowance', owner, spender });
            return st.allowance(spender);
        },
        approve: async (spender, amount, opts) => {
            st.approveCalls.push({ spender, amount, opts });
            return { hash: `0xapprove_${st.approveCalls.length}` };
        },
    };
}

/**
 * 全桩 trader。配置：
 *   directQuote: 'ok' | 'nativeSwapError' | Error
 *   buyQuote：Binance BNB/call 返回（直连）或分类函数
 */
function mkTrader(cfg = {}) {
    const events = [];
    const approveCalls = [];
    const portalSwapCalls = [];
    const routerBuyCalls = [];
    const routerSellCalls = [];
    const amountsOutCalls = [];
    const originalQuotes = [];
    const stateCalls = [];
    const errorThrown = [];
    const decimalsChecked = [];
    const startPreApproveCalls = [];
    const erc20Creates = [];

    const trader = new FlapPortalTrader({ network: { rpcUrl: 'http://localhost:1' }, gasBidMultiplier: 0, gasBidMinGwei: 0 });
    trader.log = (m) => events.push({ type: 'log', m });
    trader.wallet = { address: WALLET };
    trader.signer = { reset() {} };
    trader.balanceSettleRetryMs = 0;
    trader.gasStrategy = 'dynamic';
    trader._nonceGuard = (fn) => fn();
    trader._startPreApprove = (token, spender, opts) => { startPreApproveCalls.push({ token, spender, opts }); return Promise.resolve(); };
    trader._assertDecimals18 = async (addr) => { decimalsChecked.push(addr); return 18; };

    let bnbReads = 0;
    const bnbSeq = cfg.bnbSeq || [];
    const receipts = cfg.receipts || {
        '0xrouterBuy': { status: 1, hash: '0xrouterBuy', blockNumber: 101, gasUsed: 120000n, gasPrice: 10n ** 9n },
        '0xportalBuy': { status: 1, hash: '0xportalBuy', blockNumber: 102, gasUsed: 200000n, gasPrice: 10n ** 9n },
        '0xportalSell': { status: 1, hash: '0xportalSell', blockNumber: 201, gasUsed: 180000n, gasPrice: 10n ** 9n },
        '0xrouterSell': { status: 1, hash: '0xrouterSell', blockNumber: 202, gasUsed: 130000n, gasPrice: 10n ** 9n },
    };

    trader.provider = {
        getFeeData: async () => ({ gasPrice: 10n ** 9n }),
        estimateGas: async () => 100000n,
        getBalance: async () => {
            const v = bnbSeq[Math.min(bnbReads, bnbSeq.length - 1)];
            bnbReads++;
            return v === undefined ? Q('10') : v;
        },
        getTransactionReceipt: async () => null,
        waitForTransaction: async () => null,
    };
    trader._awaitReceipt = async (tx, label) => {
        events.push({ type: 'receipt', hash: tx.hash, label });
        const r = receipts[tx.hash];
        if (!r) throw new Error(`no receipt stub for ${tx.hash}`);
        return r;
    };
    trader._awaitApproveReceipt = async (tx, label) => {
        events.push({ type: 'approveReceipt', hash: tx.hash, label });
        return { status: 1, hash: tx.hash };
    };

    // ERC20 合约桩（token 与 quote 分开状态）
    const erc20States = cfg.erc20States || {};
    trader._erc20Contract = (addr, abi, runner) => {
        erc20Creates.push({ addr, runner });
        const key = String(addr).toLowerCase();
        const st = erc20States[key];
        if (!st) throw new Error(`unexpected _erc20Contract(${addr})`);
        if (!st.reads) st.reads = [];
        if (!st.approveCalls) st.approveCalls = [];
        st.approveCalls = approveCalls;
        st.reads = st.reads || [];
        return mkErc20(addr, st);
    };

    trader.portalContract = {
        interface: { encodeFunctionData: (fn, args) => `0x${fn}:${args ? args.length : 0}` },
        getTokenV8Safe: async (token) => {
            stateCalls.push(token);
            if (cfg.tokenStateError) throw cfg.tokenStateError;
            return { buyTaxRate: 0, sellTaxRate: 100, ...(cfg.tokenState || { quoteTokenAddress: QUOTE_LTC, nativeToQuoteSwapEnabled: false }) };
        },
        quoteExactInput: {
            staticCall: async (params) => {
                originalQuotes.push(params);
                if (params.inputToken === ZERO && params.outputToken === TOKEN && params.inputAmount !== undefined) {
                    // 直连 BNB→token
                    if (cfg.directBuy === 'nativeSwapError') throw nativeSwapError();
                    if (cfg.directBuy instanceof Error) throw cfg.directBuy;
                    if (cfg.directBuy === 'ok') return cfg.directBuyOut || Q('1000');
                    throw new Error('quote stub not configured for direct buy');
                }
                if (params.inputToken === TOKEN && params.outputToken === ZERO) {
                    if (cfg.directSell === 'nativeSwapError') throw nativeSwapError();
                    if (cfg.directSell instanceof Error) throw cfg.directSell;
                    if (cfg.directSell === 'ok') return cfg.directSellOut || Q('0.3');
                    throw new Error('quote stub not configured for direct sell');
                }
                if (typeof cfg.onQuote === 'function') return await cfg.onQuote(params);
                throw new Error(`unexpected quote params ${JSON.stringify(params)}`);
            },
        },
        swapExactInput: async (params, opts) => {
            portalSwapCalls.push({ params, opts });
            events.push({ type: 'portalSwap', params });
            const input = String(params.inputToken).toLowerCase();
            const output = String(params.outputToken).toLowerCase();
            let hash;
            if (input === String(ZERO).toLowerCase()) hash = '0xportalBuy';
            else if (output === String(ZERO).toLowerCase()) hash = '0xportalSell';
            else if (output === QUOTE_LTC.toLowerCase()) hash = '0xportalSell';
            else hash = '0xportalBuy';
            return { hash };
        },
    };

    trader.routerContract = {
        interface: { encodeFunctionData: (fn, args) => `0x${fn}:${args ? args.length : 0}` },
        getAmountsOut: async (amountIn, p) => {
            amountsOutCalls.push({ amountIn, path: p });
            if (cfg.routerAmountsOutError) throw cfg.routerAmountsOutError;
            if (typeof cfg.onAmountsOut === 'function') return await cfg.onAmountsOut(amountIn, p);
            if (p[0].toLowerCase() === WBNB.toLowerCase()) {
                return [amountIn, cfg.pcsQuoteOut || Q('0.0416')];
            }
            if (p[0].toLowerCase() === QUOTE_LTC.toLowerCase()) {
                return [amountIn, cfg.pcsBnbOut || Q('0.0039')];
            }
            throw new Error(`unexpected router path ${p.join(',')}`);
        },
        swapExactETHForTokensSupportingFeeOnTransferTokens: async (amountOutMin, p, to, deadline, opts) => {
            routerBuyCalls.push({ amountOutMin, path: p, to, deadline, opts });
            events.push({ type: 'routerBuy' });
            return { hash: '0xrouterBuy' };
        },
        swapExactTokensForETHSupportingFeeOnTransferTokens: async (amountIn, amountOutMin, p, to, deadline, opts) => {
            routerSellCalls.push({ amountIn, amountOutMin, path: p, to, deadline, opts });
            events.push({ type: 'routerSell' });
            return { hash: '0xrouterSell' };
        },
    };

    return {
        trader, events, approveCalls, portalSwapCalls, routerBuyCalls, routerSellCalls,
        amountsOutCalls, originalQuotes, stateCalls, decimalsChecked, startPreApproveCalls,
        erc20Creates, receipts, errorThrown,
    };
}

function baseBuyErc20States(opts = {}) {
    const tokenReads = [];
    const quoteReads = [];
    const tokenBal = [opts.tokenBefore ?? 0n, opts.tokenAfter ?? Q('500')];
    const quoteBal = [opts.quoteBefore ?? Q('1'), opts.quoteAfter ?? (Q('1') + Q('0.0416'))];
    let ti = 0, qi = 0;
    return {
        [TOKEN.toLowerCase()]: {
            reads: tokenReads,
            approveCalls: [],
            balanceOf: () => tokenBal[Math.min(ti++, tokenBal.length - 1)],
            allowance: () => ethers.MaxUint256,
        },
        [QUOTE_LTC.toLowerCase()]: {
            reads: quoteReads,
            approveCalls: [],
            balanceOf: () => quoteBal[Math.min(qi++, quoteBal.length - 1)],
            allowance: () => (opts.quoteAllowance !== undefined ? opts.quoteAllowance : 0n),
        },
    };
}

function baseSellErc20States(opts = {}) {
    const tokenReads = [];
    const quoteReads = [];
    const quoteBal = [opts.quoteBefore ?? Q('1'), opts.quoteAfter ?? (Q('1') + Q('0.0415'))];
    let qi = 0;
    return {
        [TOKEN.toLowerCase()]: {
            reads: tokenReads,
            balanceOf: () => opts.tokenBalance ?? Q('500'),
            allowance: () => (opts.tokenAllowance !== undefined ? opts.tokenAllowance : ethers.MaxUint256),
        },
        [QUOTE_LTC.toLowerCase()]: {
            reads: quoteReads,
            balanceOf: () => quoteBal[Math.min(qi++, quoteBal.length - 1)],
            allowance: (spender) => ((String(spender).toLowerCase() === PCS_ROUTER.toLowerCase()
                && opts.quoteRouterAllowance !== undefined) ? opts.quoteRouterAllowance : 0n),
        },
    };
}
const PCS_ROUTER = '0x10ED43C718714eb63d5aA57B78B54704E256024E';

async function main() {
    // ============ A 错误判定 ============
    console.log('\n[A] NativeToQuoteSwapNotSupported 0x6a855977 判定');
    {
        const { trader } = mkTrader();
        ok(trader._isNativeToQuoteSwapNotSupported(nativeSwapError()) === true, 'A1 顶层 error.data=0x6a855977 命中');
        const nested1 = new Error('x'); nested1.info = { error: { data: '0x6a855977' } };
        ok(trader._isNativeToQuoteSwapNotSupported(nested1) === true, 'A2 info.error.data 嵌套命中');
        const nested2 = new Error('x'); nested2.error = { data: '0x6a855977abcd' };
        ok(trader._isNativeToQuoteSwapNotSupported(nested2) === true, 'A3 error.error.data 前缀命中');
        const msgOnly = new Error('execution reverted (unknown custom error) (data="0x6a855977")');
        ok(trader._isNativeToQuoteSwapNotSupported(msgOnly) === true, 'A4 message 含 selector 命中');
        const other = new Error('execution reverted'); other.data = '0xdeadbeef';
        ok(trader._isNativeToQuoteSwapNotSupported(other) === false, 'A5 其它 selector 不命中');
        ok(trader._isNativeToQuoteSwapNotSupported(null) === false, 'A6 null 不命中');
    }

    // ============ B 买换算成功 ============
    console.log('\n[B] 买换算成功（BNB→LTC via PCS → Portal quote→token）');
    {
        const erc20States = baseBuyErc20States({
            quoteBefore: Q('1'), quoteAfter: Q('1') + Q('0.0416'), quoteAllowance: 0n,
        });
        const calls = [];
        const h = mkTrader({
            directBuy: 'nativeSwapError',
            erc20States,
            pcsQuoteOut: Q('0.0416'),
            onQuote: async (params) => {
                calls.push(params);
                if (params.inputToken.toLowerCase() === QUOTE_LTC.toLowerCase() && params.outputToken === TOKEN) {
                    if (params.inputAmount === Q('0.0416')) return Q('500');
                    if (params.inputAmount === Q('0.0415')) return Q('495'); // 实际 quote 略少
                    return Q('10');
                }
                throw new Error('unexpected quote in B');
            },
        });
        h.trader._assertDecimals18 = async (addr) => { h.decimalsChecked.push(addr); return 18; };
        // 初始 token 余额差：before=0; 成交后 after=500
        const tokenBeforeReads = [];
        const tokenContract = h.trader._erc20Contract(TOKEN);
        // 包装 balanceOf 为序列（初始 0 → after 500）
        let tokenBalReads = 0;
        tokenContract.balanceOf = async () => (++tokenBalReads === 1 ? 0n : Q('500'));

        const res = await h.trader.buyToken(TOKEN, Q('0.004'), {
            expectedTokenOut: 480, minOutRatio: 0.5, slippageTolerance: 20, maxGasPrice: 10,
        });
        ok(res.success === true, `B1 买入成功（${res.error || ''}）`);
        ok(h.stateCalls.length === 1 && h.stateCalls[0] === TOKEN, 'B2 进入换算前查询 getTokenV8Safe(token)');
        ok(h.decimalsChecked.includes(QUOTE_LTC), 'B3 断言 quote token decimals=18');
        ok(h.originalQuotes[0].inputToken === ZERO && h.originalQuotes[0].outputToken === TOKEN, 'B4 先试直连 BNB→token 报价（触发换算）');
        ok(calls.length === 2 && calls[0].inputToken.toLowerCase() === QUOTE_LTC.toLowerCase()
            && calls[0].outputToken === TOKEN && calls[0].inputAmount === Q('0.0416'),
            'B5 发单前用 route 预测 quote 量向 Portal 询价（LTC→token）');
        ok(h.approveCalls.length === 1 && h.approveCalls[0].spender.toLowerCase() === h.trader.flapConfig.portalAddress.toLowerCase()
            && h.approveCalls[0].amount === ethers.MaxUint256 && h.approveCalls[0].opts.gasPrice === 10n ** 9n,
            'B6 先 approve quote→Portal（MaxUint256 + 显式 gasPrice）');
        ok(h.routerBuyCalls.length === 1, 'B7 PCS BNB→quote 发单一次');
        const rb = h.routerBuyCalls[0];
        ok(rb.opts.value === Q('0.004') && rb.opts.gasPrice === 10n ** 9n && rb.opts.gasLimit > 0n, 'B8 PCS 买入 value=0.004 / 带 gas');
        ok(rb.path[0].toLowerCase() === WBNB.toLowerCase() && rb.path[1].toLowerCase() === QUOTE_LTC.toLowerCase(), 'B9 PCS 路径 [WBNB, LTC]');
        ok(rb.amountOutMin === (Q('0.0416') * 8000n) / 10000n, `B10 PCS 买入 minOut = routeOut×0.80（${rb.amountOutMin}）`);
        ok(rb.to === WALLET && rb.deadline > BigInt(Math.floor(Date.now() / 1000)), 'B11 PCS recipient=钱包 / deadline 未来');
        ok(h.portalSwapCalls.length === 1, 'B12 Portal swap 发单一次');
        const ps = h.portalSwapCalls[0];
        ok(ps.params.inputToken.toLowerCase() === QUOTE_LTC.toLowerCase() && ps.params.outputToken === TOKEN, 'B13 Portal swap input=LTC output=token');
        ok(ps.params.inputAmount === Q('0.0416') && ps.params.permitData === '0x', 'B14 Portal swap inputAmount=实得 quote 差（0.0416）');
        // 锚 min(expectedOutRaw=480e18, actual quoteOutTokens=495e18)=480e18 ×0.80 = 384e18
        ok(ps.params.minOutputAmount === (Q('480') * 8000n) / 10000n,
            `B15 minOut 锚取较低者（expected 480 ×0.80 = 384，实际 ${ps.params.minOutputAmount}）`);
        ok(ps.opts.gasPrice === 10n ** 9n && ps.opts.gasLimit > 0n && ps.opts.value === undefined, 'B16 Portal swap 不带 value / 带 gas');
        ok(h.events.findIndex((e) => e.type === 'approveReceipt') < h.events.findIndex((e) => e.type === 'routerBuy')
            && h.events.findIndex((e) => e.type === 'routerBuy') < h.events.findIndex((e) => e.type === 'portalSwap'),
            'B17 顺序：approve → PCS 换币 → Portal swap');
        ok(res.actualAmountOut === ethers.formatUnits(Q('500'), 18), 'B18 实得 token 走余额差（500）');
        ok(res.transactionHash === '0xportalBuy' && res.txHashes && res.txHashes.pcsSwap === '0xrouterBuy'
            && res.txHashes.portalSwap === '0xportalBuy', 'B19 返回双 tx hash 留痕');
        ok(res.quoteToken.toLowerCase() === QUOTE_LTC.toLowerCase() && res.method.includes('PCS quote conversion'), 'B20 返回 quoteToken / method 标注');
        ok(res.gasUsed === String(120000n + 200000n), 'B21 gasUsed=两段之和');
        ok(h.startPreApproveCalls.length === 1 && h.startPreApproveCalls[0].token === TOKEN, 'B22 成功后照常后台预授权 token→Portal');
        ok(h.erc20Creates.some((c) => c.addr.toLowerCase() === QUOTE_LTC.toLowerCase() && c.runner === h.trader.signer),
            'B23 quote 合约绑共享 signer（approve 必须可签名，防 provider runner 发不出 approve）');
    }

    // 实际 quote 低于 expected（锚 quote 域）验证 minOut 取 quote
    console.log('\n[B2] 实际 quote < expected → minOut 锚 quote 域');
    {
        const erc20States = baseBuyErc20States({ quoteBefore: 0n, quoteAfter: Q('0.0415'), quoteAllowance: ethers.MaxUint256 });
        const h = mkTrader({
            directBuy: 'nativeSwapError',
            erc20States,
            pcsQuoteOut: Q('0.0416'),
            onQuote: async (params) => params.inputAmount === Q('0.0416') ? Q('500') : Q('300'),
        });
        let n = 0;
        const tokenContract = h.trader._erc20Contract(TOKEN);
        tokenContract.balanceOf = async () => (++n === 1 ? 0n : Q('300'));
        const res = await h.trader.buyToken(TOKEN, Q('0.004'), {
            expectedTokenOut: 480, minOutRatio: 0.5, slippageTolerance: 5, maxGasPrice: 10,
        });
        ok(res.success === true, `B2a 成功（${res.error || ''}）`);
        ok(h.approveCalls.length === 0, 'B2b allowance 已 Max → 不再发 approve');
        ok(h.portalSwapCalls[0].params.minOutputAmount === (Q('300') * 9500n) / 10000n, 'B2c minOut=实际 quote（300）×0.95');
    }

    // ============ C 买直连路径零扰动 ============
    console.log('\n[C] 买直连路径（BNB 盘 / nativeSwap 已启用）零扰动');
    {
        const erc20States = {
            [TOKEN.toLowerCase()]: {
                reads: [],
                balanceOf: (() => { let i = 0; return () => (++i === 1 ? 0n : Q('990')); })(),
                allowance: () => ethers.MaxUint256,
            },
        };
        const h = mkTrader({ directBuy: 'ok', directBuyOut: Q('1000'), erc20States });
        const res = await h.trader.buyToken(TOKEN, Q('0.004'), {
            expectedTokenOut: 900, minOutRatio: 0.5, slippageTolerance: 10, maxGasPrice: 10,
        });
        ok(res.success === true, `C1 直连成功（${res.error || ''}）`);
        ok(h.stateCalls.length === 1 && h.stateCalls[0] === TOKEN,
            'C2 直连路径仅高税预检查 getTokenV8Safe 1 次（复用不重查）');
        ok(h.routerBuyCalls.length === 0 && h.amountsOutCalls.length === 0, 'C3 不碰 PCS router');
        ok(h.portalSwapCalls.length === 1 && h.portalSwapCalls[0].params.inputToken === ZERO
            && h.portalSwapCalls[0].params.outputToken === TOKEN && h.portalSwapCalls[0].opts.value === Q('0.004'),
            'C4 Portal swap 仍为直连 BNB→token + value');
        ok(h.portalSwapCalls[0].params.minOutputAmount === (Q('900') * 9000n) / 10000n, 'C5 minOut 锚 expected×0.90（原算法不变）');
    }

    // ============ D 买其它错误 fail-closed ============
    console.log('\n[D] 买其它 revert 错误 → 原样失败零发单');
    {
        const err = new Error('execution reverted: TokenNotTradable'); err.data = '0x12345678';
        const erc20States = baseBuyErc20States();
        const h = mkTrader({ directBuy: err, erc20States });
        const res = await h.trader.buyToken(TOKEN, Q('0.004'), { expectedTokenOut: 480, minOutRatio: 0.5 });
        ok(res.success === false && /TokenNotTradable/.test(res.error || ''), 'D1 错误原样返回');
        ok(h.stateCalls.length === 1 && h.portalSwapCalls.length === 0 && h.routerBuyCalls.length === 0 && h.approveCalls.length === 0,
            'D2 仅税率预检 1 次 / 零发单');
    }

    // ============ E 买换算无 PCS 路由 / 状态矛盾 / L1 拒 ============
    console.log('\n[E] 买换算发单前 fail-closed 三臂');
    {
        // E1 无 PCS 路由
        const h1 = mkTrader({
            directBuy: 'nativeSwapError',
            erc20States: baseBuyErc20States(),
            routerAmountsOutError: new Error('PancakeRouter: INSUFFICIENT_LIQUIDITY'),
        });
        const r1 = await h1.trader.buyToken(TOKEN, Q('0.004'), { expectedTokenOut: 480, minOutRatio: 0.5 });
        ok(r1.success === false && /INSUFFICIENT_LIQUIDITY|无有效报价/.test(r1.error || ''), 'E1a 无路由失败');
        ok(h1.approveCalls.length === 0 && h1.routerBuyCalls.length === 0 && h1.portalSwapCalls.length === 0, 'E1b 零发单');

        // E2 状态矛盾：nativeToQuoteSwapEnabled=true
        const h2 = mkTrader({
            directBuy: 'nativeSwapError',
            erc20States: baseBuyErc20States(),
            tokenState: { quoteTokenAddress: QUOTE_LTC, nativeToQuoteSwapEnabled: true },
        });
        const r2 = await h2.trader.buyToken(TOKEN, Q('0.004'), { expectedTokenOut: 480, minOutRatio: 0.5 });
        ok(r2.success === false && /状态矛盾/.test(r2.error || ''), 'E2a 状态矛盾拒绝');
        ok(h2.approveCalls.length === 0 && h2.routerBuyCalls.length === 0 && h2.portalSwapCalls.length === 0, 'E2b 零发单');

        // E2c 状态矛盾：quoteTokenAddress=0
        const h2c = mkTrader({
            directBuy: 'nativeSwapError',
            erc20States: baseBuyErc20States(),
            tokenState: { quoteTokenAddress: ZERO, nativeToQuoteSwapEnabled: false },
        });
        const r2c = await h2c.trader.buyToken(TOKEN, Q('0.004'), { expectedTokenOut: 480, minOutRatio: 0.5 });
        ok(r2c.success === false && /quoteTokenAddress/.test(r2c.error || ''), 'E2c quoteTokenAddress=0 拒绝');
        ok(h2c.approveCalls.length === 0 && h2c.routerBuyCalls.length === 0, 'E2d 零发单');

        // E3 L1 报价不达标（quote 域 100 vs expected 480 ratio=0.208<0.5）
        const h3 = mkTrader({
            directBuy: 'nativeSwapError',
            erc20States: baseBuyErc20States(),
            pcsQuoteOut: Q('0.0416'),
            onQuote: async () => Q('100'),
        });
        const r3 = await h3.trader.buyToken(TOKEN, Q('0.004'), { expectedTokenOut: 480, minOutRatio: 0.5 });
        ok(r3.success === false && /预成交校验|ratio/.test(r3.error || ''), 'E3a L1 拒绝');
        ok(h3.approveCalls.length === 0 && h3.routerBuyCalls.length === 0 && h3.portalSwapCalls.length === 0, 'E3b L1 拒零发单');

        // E4 第 2 段（Portal）在 PCS 换币后失败 → 报错明示 quote 留存钱包（不静默丢）
        let quoteCallNo = 0;
        const h4 = mkTrader({
            directBuy: 'nativeSwapError',
            erc20States: baseBuyErc20States({ quoteBefore: Q('1'), quoteAfter: Q('1') + Q('0.0416'), quoteAllowance: ethers.MaxUint256 }),
            pcsQuoteOut: Q('0.0416'),
            onQuote: async () => {
                quoteCallNo++;
                if (quoteCallNo === 1) return Q('500');
                throw new Error('portal quote boom');
            },
        });
        const r4 = await h4.trader.buyToken(TOKEN, Q('0.004'), { expectedTokenOut: 480, minOutRatio: 0.5 });
        ok(r4.success === false && /第 2 段失败/.test(r4.error || '') && /留存钱包/.test(r4.error || '') && /0\.0416/.test(r4.error || ''),
            'E4a 第 2 段失败错误明示留存 quote 数量', r4.error);
        ok(h4.routerBuyCalls.length === 1 && h4.portalSwapCalls.length === 0, 'E4b PCS 已发 1 笔 / Portal 未发单');
    }

    // ============ F 卖换算成功 ============
    console.log('\n[F] 卖换算成功（Portal token→LTC → PCS LTC→BNB）');
    {
        const erc20States = baseSellErc20States({
            tokenBalance: Q('500'),
            quoteBefore: Q('1'),
            quoteAfter: Q('1') + Q('0.0415'),
            quoteRouterAllowance: 0n,
        });
        const portalQuotes = [];
        const bnbBefore = Q('8');
        const gas1 = 180000n * (10n ** 9n);
        const gas2 = 130000n * (10n ** 9n);
        const received = Q('0.0037');
        const bnbAfter = bnbBefore + received - gas1 - gas2;
        const amounts = [];
        const h = mkTrader({
            directSell: 'nativeSwapError',
            erc20States,
            bnbSeq: [Q('10'), bnbBefore, bnbAfter], // 外层 quote 并行一次 + 换算前 fresh + 成交后
            onQuote: async (params) => {
                portalQuotes.push(params);
                if (params.inputToken === TOKEN && params.outputToken.toLowerCase() === QUOTE_LTC.toLowerCase()) {
                    return Q('0.0416');
                }
                throw new Error('unexpected sell quote');
            },
            onAmountsOut: async (amountIn, p) => {
                amounts.push({ amountIn, path: p });
                if (amountIn === Q('0.0416')) return [amountIn, Q('0.0039')];       // L1 预检
                if (amountIn === Q('0.0415')) return [amountIn, Q('0.00388')];      // 实得 quote 再报价
                throw new Error(`unexpected amountsOut amountIn=${amountIn}`);
            },
        });
        // 外层 sellToken 的 quote(BNB) 需报 native error —— 通过 directSell 配置 + 覆写 portal quote
        const origStatic = h.trader.portalContract.quoteExactInput.staticCall;
        h.trader.portalContract.quoteExactInput.staticCall = async (params) => {
            if (params.inputToken === TOKEN && params.outputToken === ZERO) throw nativeSwapError();
            return await origStatic(params);
        };
        const res = await h.trader.sellToken(TOKEN, Q('500'), {
            expectedNativeOut: '0.0034', minOutRatio: 0.5, slippageTolerance: 20, maxGasPrice: 10,
        });
        ok(res.success === true, `F1 卖出成功（${res.error || ''}）`);
        ok(h.stateCalls.length === 1 && h.stateCalls[0] === TOKEN, 'F2 查询 getTokenV8Safe(token)');
        ok(h.decimalsChecked.includes(QUOTE_LTC), 'F3 断言 quote token decimals=18');
        ok(portalQuotes.length === 1 && portalQuotes[0].inputToken === TOKEN
            && portalQuotes[0].outputToken.toLowerCase() === QUOTE_LTC.toLowerCase()
            && portalQuotes[0].inputAmount === Q('500'),
            'F4 Portal 询价 token→LTC（发单前 fail-closed 询价）');
        ok(amounts[0].amountIn === Q('0.0416') && amounts[0].path[0].toLowerCase() === QUOTE_LTC.toLowerCase()
            && amounts[0].path[1].toLowerCase() === WBNB.toLowerCase(), 'F5 L1 用 PCS getAmountsOut(LTC→WBNB) 折 BNB 域（[LTC, WBNB]）');
        // 先 approve quote→PCS Router（Max）
        const quoteApprove = h.approveCalls.find((c) => c.spender.toLowerCase() === PCS_ROUTER.toLowerCase());
        ok(quoteApprove && quoteApprove.amount === ethers.MaxUint256, 'F6 approve quote→PCS Router（MaxUint256）');
        const tokenApprove = h.approveCalls.find((c) => c.spender.toLowerCase() === h.trader.flapConfig.portalAddress.toLowerCase());
        ok(!tokenApprove, 'F7 token allowance 已 Max → 不补 token→Portal approve');
        ok(h.portalSwapCalls.length === 1, 'F8 Portal swap 发单一次');
        const ps = h.portalSwapCalls[0];
        ok(ps.params.inputToken === TOKEN && ps.params.outputToken.toLowerCase() === QUOTE_LTC.toLowerCase()
            && ps.params.inputAmount === Q('500') && ps.params.permitData === '0x', 'F9 Portal swap token→LTC 参数');
        ok(ps.params.minOutputAmount === (Q('0.0416') * 8000n) / 10000n, 'F10 Portal 卖出 minOut=quote×0.80');
        ok(h.routerSellCalls.length === 1, 'F11 PCS LTC→BNB 发单一次');
        const rs = h.routerSellCalls[0];
        ok(rs.amountIn === Q('0.0415'), 'F12 PCS 输入=实得 quote 差（0.0415，余额差法）');
        ok(rs.amountOutMin === (Q('0.00388') * 8000n) / 10000n, `F13 PCS minOut=实得后重新报价×0.80（${rs.amountOutMin}）`);
        ok(rs.path[0].toLowerCase() === QUOTE_LTC.toLowerCase() && rs.path[1].toLowerCase() === WBNB.toLowerCase()
            && rs.to === WALLET, 'F14 PCS 路径 [LTC, WBNB] recipient=钱包');
        ok(rs.opts.gasLimit > 0n && rs.opts.gasPrice === 10n ** 9n, 'F15 PCS 卖出带 gas');
        ok(h.events.findIndex((e) => e.type === 'approveReceipt') < h.events.findIndex((e) => e.type === 'portalSwap')
            && h.events.findIndex((e) => e.type === 'portalSwap') < h.events.findIndex((e) => e.type === 'routerSell'),
            'F16 顺序：approve quote→PCS → Portal 卖出 → PCS 换 BNB');
        ok(res.actualReceived === ethers.formatEther(received),
            `F17 实收 BNB 含两段 gas 补偿（期望 ${ethers.formatEther(received)} 实际 ${res.actualReceived}）`);
        ok(res.transactionHash === '0xrouterSell' && res.txHashes && res.txHashes.portalSell === '0xportalSell'
            && res.txHashes.pcsSwap === '0xrouterSell', 'F18 返回双 tx hash 留痕');
        ok(res.gasUsed === String(180000n + 130000n), 'F19 gasUsed=两段之和');
        ok(res.quoteToken.toLowerCase() === QUOTE_LTC.toLowerCase(), 'F20 返回 quoteToken');
        ok(h.erc20Creates.some((c) => c.addr.toLowerCase() === QUOTE_LTC.toLowerCase() && c.runner === h.trader.signer),
            'F21 quote 合约绑共享 signer（approve→PCS 可签名）');
    }

    // ============ G 卖换算 L1 拒 / 状态矛盾 ============
    console.log('\n[G] 卖换算发单前 fail-closed');
    {
        // G1 L1 不达标：expectedNativeOut 0.01 vs quote 折算 0.0039 → ratio 0.39 < 0.5
        const h1 = mkTrader({
            directSell: 'nativeSwapError',
            erc20States: baseSellErc20States({ tokenBalance: Q('500') }),
            onQuote: async () => Q('0.0416'),
            onAmountsOut: async (amountIn) => [amountIn, Q('0.0039')],
        });
        const orig1 = h1.trader.portalContract.quoteExactInput.staticCall;
        h1.trader.portalContract.quoteExactInput.staticCall = async (params) => {
            if (params.outputToken === ZERO) throw nativeSwapError();
            return await orig1(params);
        };
        const r1 = await h1.trader.sellToken(TOKEN, Q('500'), { expectedNativeOut: '0.01', minOutRatio: 0.5 });
        ok(r1.success === false && /预成交校验|ratio/.test(r1.error || ''), 'G1a L1 拒绝');
        ok(h1.approveCalls.length === 0 && h1.portalSwapCalls.length === 0 && h1.routerSellCalls.length === 0, 'G1b 零发单');

        // G2 状态矛盾（nativeToQuoteSwapEnabled=true）
        const h2 = mkTrader({
            directSell: 'nativeSwapError',
            erc20States: baseSellErc20States({ tokenBalance: Q('500') }),
            tokenState: { quoteTokenAddress: QUOTE_LTC, nativeToQuoteSwapEnabled: true },
        });
        const orig2 = h2.trader.portalContract.quoteExactInput.staticCall;
        h2.trader.portalContract.quoteExactInput.staticCall = async (params) => {
            if (params.outputToken === ZERO) throw nativeSwapError();
            return await orig2(params);
        };
        const r2 = await h2.trader.sellToken(TOKEN, Q('500'), { expectedNativeOut: '0.0034', minOutRatio: 0.5 });
        ok(r2.success === false && /状态矛盾/.test(r2.error || ''), 'G2a 状态矛盾拒绝');
        ok(h2.approveCalls.length === 0 && h2.portalSwapCalls.length === 0 && h2.routerSellCalls.length === 0, 'G2b 零发单');

        // G3 第 2 段（PCS quote→BNB）在 Portal 卖出后失败 → 报错明示留存 quote
        const h3 = mkTrader({
            directSell: 'nativeSwapError',
            erc20States: baseSellErc20States({ tokenBalance: Q('500') }),
            onQuote: async () => Q('0.0416'),
            onAmountsOut: async (amountIn) => {
                if (amountIn === Q('0.0416')) return [amountIn, Q('0.0039')];
                throw new Error('pcs route boom');
            },
        });
        const orig3 = h3.trader.portalContract.quoteExactInput.staticCall;
        h3.trader.portalContract.quoteExactInput.staticCall = async (params) => {
            if (params.outputToken === ZERO) throw nativeSwapError();
            return await orig3(params);
        };
        const r3 = await h3.trader.sellToken(TOKEN, Q('500'), { expectedNativeOut: '0.0034', minOutRatio: 0.5, slippageTolerance: 20 });
        ok(r3.success === false && /第 2 段失败/.test(r3.error || '') && /留存/.test(r3.error || ''),
            'G3a 第 2 段失败错误明示留存 quote 数量', r3.error);
        ok(h3.portalSwapCalls.length === 1 && h3.routerSellCalls.length === 0, 'G3b Portal 已卖 1 笔 / PCS 未发单');
    }

    // ============ H 卖直连路径零扰动 ============
    console.log('\n[H] 卖直连路径（BNB 盘 / nativeSwap 已启用）零扰动');
    {
        const erc20States = {
            [TOKEN.toLowerCase()]: {
                reads: [],
                balanceOf: () => Q('500'),
                allowance: () => ethers.MaxUint256,
            },
        };
        const h = mkTrader({
            directSell: 'ok',
            directSellOut: Q('0.3'),
            erc20States,
            bnbSeq: [Q('10'), Q('10') + Q('0.3') - 180000n * (10n ** 9n)],
            receipts: { '0xportalSell': { status: 1, hash: '0xportalSell', blockNumber: 9, gasUsed: 180000n, gasPrice: 10n ** 9n } },
        });
        // 覆写 portal swap 返回 0xportalSell（直连卖出用）
        h.trader.portalContract.swapExactInput = async (params, opts) => {
            h.portalSwapCalls.push({ params, opts });
            return { hash: '0xportalSell' };
        };
        const res = await h.trader.sellToken(TOKEN, Q('500'), { expectedNativeOut: '0.25', minOutRatio: 0.5, slippageTolerance: 20 });
        ok(res.success === true, `H1 直连卖出成功（${res.error || ''}）`);
        ok(h.stateCalls.length === 0, 'H2 不查 getTokenV8Safe');
        ok(h.routerSellCalls.length === 0 && h.amountsOutCalls.length === 0, 'H3 不碰 PCS router');
        ok(h.portalSwapCalls.length === 1 && h.portalSwapCalls[0].params.inputToken === TOKEN
            && h.portalSwapCalls[0].params.outputToken === ZERO, 'H4 Portal swap 仍为 token→BNB 直连');
        ok(h.portalSwapCalls[0].params.minOutputAmount === (Q('0.3') * 8000n) / 10000n, 'H5 minOut 原算法不变');
    }

    console.log(`\n✅ 全部通过（${passed} 断言）`);
}

main().catch((e) => {
    console.error('\n❌ ' + (e.stack || e.message));
    process.exit(1);
});
