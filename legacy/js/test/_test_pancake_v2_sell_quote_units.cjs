#!/usr/bin/env node
/**
 * PancakeSwapV2Trader 二跳卖出 minOut 单位正确性（羊高案反证）+ 异常转失败结果
 * 零 DB 零网络：原型实例 + stub factory/router/signer。
 * 用法：node test/_test_pancake_v2_sell_quote_units.cjs
 */
'use strict';
const assert = require('assert');
const { ethers } = require('ethers');
const PancakeSwapV2Trader = require('../src/trading-engine/traders/implementations/PancakeSwapV2Trader');

let pass = 0, fail = 0;
function ok(cond, name, actual) {
    if (cond) { pass++; console.log(`  ✓ ${name}`); }
    else { fail++; console.log(`  ✗ ${name}${actual !== undefined ? ' | 实际 ' + JSON.stringify(actual) : ''}`); }
}

const WBNB = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';
const TOKEN = '0xd1ad9487454b67e8ed79124388d7e4ec994a7777';
const QUOTE = '0x9b8e987e6fec8cf1380c4dca7071e2c7853aeea1';
const WALLET = '0xC3C9a4F7fe43115D282D086610e9f21F2Ed2CF20';

function mkFactory(pairs) {
    const map = new Map();
    for (const [a, b, p] of pairs) {
        const ka = a.toLowerCase(), kb = b.toLowerCase();
        map.set(ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`, p);
    }
    return {
        getPair: async (a, b) => {
            const ka = a.toLowerCase(), kb = b.toLowerCase();
            return map.get(ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`) || ethers.ZeroAddress;
        },
    };
}

(async () => {
    console.log('🧪 PCS 二跳卖出报价/minOut/税币函数 测试\n');

    const tokenAmount = ethers.parseUnits('335368.430480834', 18);
    // 羊高案链上真实量级：335,368 tokens → 二跳末端 WBNB 仅 0.002683 BNB
    // （旧代码把 token/quote 池算出的 ~0.0365 FXIon 数量当 WBNB minOut → 必 revert）
    const EXPECTED_WBNB_OUT = 2683198202798601n;
    const routed = [];
    const encoded = [];
    const sent = [];
    const t = Object.create(PancakeSwapV2Trader.prototype);
    t.wallet = { address: WALLET };
    t.signer = {
        sendTransaction: async (tx) => {
            sent.push(tx);
            return { hash: '0xtx1', wait: async () => ({ status: 1, gasUsed: 21000n, gasPrice: 5n }) };
        },
    };
    let bnbBal = 1000000000000000000n;
    t.provider = {
        getBalance: async () => bnbBal,
    };
    t.config = {};
    t.defaultSlippage = 0.01;
    t.defaultGasLimit = 300000;
    t.defaultDeadline = 300;
    t.tokenInfoCache = new Map([[TOKEN, { decimals: 18 }]]);
    t._routeCache = new Map();
    t._pairAddrCache = new Map();
    t.factoryContract = mkFactory([
        [TOKEN, QUOTE, '0xpairTokenQuote'],
        [WBNB, QUOTE, '0xpairQuoteWbnb'],
    ]);
    t.routerContract = {
        interface: {
            encodeFunctionData(name, args) {
                encoded.push({ name, args });
                return '0xencoded';
            },
        },
        getAmountsOut: async (amountIn, path) => {
            routed.push({ amountIn, path });
            return [amountIn, 36546299094584296n, EXPECTED_WBNB_OUT];
        },
    };
    t.getTokenBalance = async () => ethers.formatUnits(tokenAmount, 18);
    t.getPairReserves = async () => ({ reserve0: 1n, reserve1: 1n, token0: TOKEN, token1: QUOTE, pairContract: null });
    t.ensureAllowance = async () => true;
    t.getBNBBalance = async () => '1';
    t._preTransactionValidation = async () => {};
    t._safeEstimateGas = async () => 100000n;
    t.getOptimalGasPrice = async () => 5n;
    t._nonceGuard = async (fn) => fn();

    const res = await t._sellTokenInternal(TOKEN, tokenAmount, { slippage: 0.2, quoteAddress: QUOTE });
    ok(res.success === true, '二跳卖出模拟执行成功');
    ok(routed.length === 1
        && routed[0].amountIn === tokenAmount
        && routed[0].path.length === 3
        && routed[0].path[0].toLowerCase() === TOKEN
        && routed[0].path[1].toLowerCase() === QUOTE
        && routed[0].path[2].toLowerCase() === WBNB.toLowerCase(),
        '报价走 router.getAmountsOut(amountIn, [token, quote, WBNB]) 完整二跳', routed);
    const enc = encoded[0];
    ok(enc && enc.name === 'swapExactTokensForETHSupportingFeeOnTransferTokens',
        'calldata 用 SupportingFeeOnTransferTokens（税币兼容）', enc && enc.name);
    const minOut = enc.args[1];
    const expectedMin = (EXPECTED_WBNB_OUT * 8000n * 96n) / 1000000n; // slippage 20% + 4% 税余量
    ok(minOut === expectedMin, 'amountOutMin = 末端 WBNB 输出 × 滑点 × 0.96（不再用 quote 数量冒充 WBNB）', minOut.toString());
    ok(minOut < EXPECTED_WBNB_OUT && minOut < 10n ** 16n,
        '羊高案反证：minOut 为 WBNB 量级 (<0.01 BNB)，不是旧代码的 ~0.029 FXIon 数量', minOut.toString());
    ok(enc.args[2].length === 3 && enc.args[2][1].toLowerCase() === QUOTE, 'calldata path=[token,quote,WBNB]');
    ok(sent.length === 1 && sent[0].data === '0xencoded' && sent[0].gasLimit === 120000n,
        '单次发单（无自动重试双卖），gasLimit 120% 缓冲', sent.length);

    // 失败路径：sellToken 捕获异常转 {success:false}（避免冒泡绕过引擎冷却/熔断）
    const t2 = Object.create(PancakeSwapV2Trader.prototype);
    t2.wallet = { address: WALLET };
    t2._assertDecimals18 = async () => {};
    t2._sellTokenInternal = async () => { throw new Error('execution reverted: "PancakeRouter: INSUFFICIENT_OUTPUT_AMOUNT"'); };
    const r2 = await t2.sellToken(TOKEN, tokenAmount, {});
    ok(r2.success === false && /INSUFFICIENT_OUTPUT_AMOUNT/.test(r2.error || ''),
        'sellToken 异常 → 返回 {success:false,error}（引擎可记录连败/冷却）', r2);

    console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
    process.exit(fail > 0 ? 1 : 0);
})();
