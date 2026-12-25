#!/usr/bin/env node
/**
 * Flap 买卖链上读并行化单测（2026-12-16 执行提速 P0-2，零 DB 零网络）
 *
 * 背景：FlapPortalTrader.buyToken/sellToken 原先串行 await 互不依赖的 RPC
 * （decimals / quote / 余额 / getFeeData / getBalance）；ethers JsonRpcProvider 默认
 * batchMaxCount=100 / batchStallTime=10ms，并发调用会自动合成一个 HTTP JSON-RPC 批量
 * 请求（182 实测 3 个并发方法共 17ms vs 串行 3×16ms+）。
 *
 * 判定方式：barrier 屏障——每个独立 RPC 桩在「全部并发方都到达」前绝不 resolve。
 *   - 新并行实现：屏障凑齐 → 立即全部 resolve；
 *   - 旧串行实现：第一个 await 永远等不到其它方 → 屏障超时 throw → 用例失败。
 *
 * 覆盖：
 *   1. buyToken：decimals(断言) / quote / getFeeData / balanceOf(before) 四路并发
 *   2. sellToken：decimals / balanceOf / getFeeData 三路并发；quote / getBalance(bnbBefore) 两路并发
 *   3. 源码口径：引擎 _executeSellLive 的 _getOnChainTokenBalance 与 _liveGraduatedInfo 并行
 *
 * 运行：node test/_test_exec_parallel_rpc.cjs
 */

'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { ethers } = require('ethers');
const ROOT = path.resolve(__dirname, '..');
const FlapPortalTrader = require(path.join(ROOT, 'src/trading-engine/traders/implementations/FlapPortalTrader'));
const FourMemeDirectTrader = require(path.join(ROOT, 'src/trading-engine/traders/implementations/FourMemeDirectTrader'));

let passed = 0;
function ok(cond, label, detail) {
    if (!cond) throw new Error(`FAIL: ${label}${detail ? ` | ${detail}` : ''}`);
    passed++;
    console.log(`  ✅ ${label}`);
}

function makeBarrier(names, timeoutMs = 400) {
    const arrived = new Set();
    const pending = [];
    let open = false;
    let timer = null;
    const fail = () => {
        const msg = `屏障超时：应并发到达的 [${names.join(', ')}] 只到了 [${[...arrived].join(', ')}]（实现疑似串行）`;
        for (const p of pending.splice(0)) p.reject(new Error(msg));
    };
    timer = setTimeout(() => { if (!open) fail(); }, timeoutMs);
    if (timer.unref) timer.unref();
    return {
        arrive(name) {
            arrived.add(name);
            if (open) return Promise.resolve();
            if (names.every((n) => arrived.has(n))) {
                open = true;
                clearTimeout(timer);
                for (const p of pending.splice(0)) p.resolve();
                return Promise.resolve();
            }
            return new Promise((resolve, reject) => pending.push({ resolve, reject }));
        },
        arrived: () => [...arrived],
        dispose() { open = true; clearTimeout(timer); for (const p of pending.splice(0)) p.resolve(); },
    };
}

const Q = (s) => ethers.parseUnits(String(s), 18);
const TOKEN = '0x' + '11'.repeat(20);
const SEL_DECIMALS = '0x313ce567';
const SEL_BALANCE_OF = '0x70a08231';
const SEL_ALLOWANCE = '0xdd62ed3e';
const coder = ethers.AbiCoder.defaultAbiCoder();

function makeBaseTrader(provider) {
    const trader = new FlapPortalTrader({ network: { rpcUrl: 'http://localhost:1' }, gasBidMultiplier: 0, gasBidMinGwei: 0 });
    trader.log = () => {};
    trader.provider = provider;
    trader.wallet = { address: '0x' + '22'.repeat(20) };
    trader.signer = {};
    trader.balanceSettleRetryMs = 0;
    trader._awaitReceipt = async () => ({ status: 1, hash: '0xtx', blockNumber: 1, gasUsed: 100000n, gasPrice: 10n ** 9n, logs: [] });
    return trader;
}

async function main() {
    console.log('\n[1] buyToken：decimals / quote / getFeeData / balanceOf 四路并发');
    {
        const provider = new ethers.JsonRpcProvider('http://localhost:1');
        const barrier = makeBarrier(['decimals', 'quote', 'fee', 'balance']);
        let balReads = 0;
        provider.call = async ({ data }) => {
            const sel = data.slice(0, 10);
            if (sel === SEL_DECIMALS) { await barrier.arrive('decimals'); return coder.encode(['uint8'], [18]); }
            if (sel === SEL_BALANCE_OF) {
                balReads++;
                if (balReads === 1) { await barrier.arrive('balance'); return coder.encode(['uint256'], [0n]); }
                return coder.encode(['uint256'], [Q('990')]);
            }
            if (sel === SEL_ALLOWANCE) return coder.encode(['uint256'], [ethers.MaxUint256]);
            throw new Error(`unexpected selector ${sel}`);
        };
        provider.getFeeData = async () => { await barrier.arrive('fee'); return { gasPrice: 10n ** 9n, maxFeePerGas: null, maxPriorityFeePerGas: null }; };
        provider.estimateGas = async () => 100000n;
        const trader = makeBaseTrader(provider);
        let captured = null;
        trader.portalContract = {
            interface: { encodeFunctionData: () => '0xswapdata' },
            getTokenV8Safe: async () => ({ buyTaxRate: 0, sellTaxRate: 100 }),
            quoteExactInput: { staticCall: async () => { await barrier.arrive('quote'); return Q('1000'); } },
            swapExactInput: async (params, opts) => { captured = { params, opts }; return { hash: '0xbtx' }; },
        };
        const res = await trader.buyToken(TOKEN, Q('0.004'), { expectedTokenOut: '900', minOutRatio: 0.5, maxGasPrice: 10 });
        barrier.dispose();
        ok(res.success === true, `买入成功（${res.error || ''}）`);
        ok(barrier.arrived().length === 4, `四路在任一到达前全部并发启动（到达：${barrier.arrived().join(',')}）`);
        ok(res.actualAmountOut === ethers.formatUnits(Q('990'), 18), '成交后余额差记账不变（990）');
        ok(captured && captured.params.minOutputAmount > 0n && captured.opts.gasPrice === 10n ** 9n, 'swap 参数/minOut/gasPrice 不变');
        ok(balReads === 2, 'balanceOf 读次不变（before + after 各 1 次）');
        // 等后台预授权收尾（allowance=Max 应直接返回，不广播）
        await new Promise((r) => setTimeout(r, 10));
    }

    console.log('\n[2] sellToken：decimals / balanceOf / getFeeData 三路并发；quote / getBalance 两路并发');
    {
        const provider = new ethers.JsonRpcProvider('http://localhost:1');
        const b1 = makeBarrier(['decimals', 'balance', 'fee']);
        const b2 = makeBarrier(['quote', 'bnb']);
        let bnbReads = 0;
        provider.call = async ({ data }) => {
            const sel = data.slice(0, 10);
            if (sel === SEL_DECIMALS) { await b1.arrive('decimals'); return coder.encode(['uint8'], [18]); }
            if (sel === SEL_BALANCE_OF) { await b1.arrive('balance'); return coder.encode(['uint256'], [Q('500')]); }
            if (sel === SEL_ALLOWANCE) return coder.encode(['uint256'], [ethers.MaxUint256]);
            throw new Error(`unexpected selector ${sel}`);
        };
        provider.getFeeData = async () => { await b1.arrive('fee'); return { gasPrice: 10n ** 9n, maxFeePerGas: null, maxPriorityFeePerGas: null }; };
        provider.getBalance = async () => {
            bnbReads++;
            if (bnbReads === 1) { await b2.arrive('bnb'); return Q('10'); }
            return Q('11');
        };
        provider.estimateGas = async () => 100000n;
        const trader = makeBaseTrader(provider);
        // 卖出侧 ERC20 合约以 provider 为 runner（单测 signer 为空桩；本用例 allowance=Max 不走 approve）
        trader._erc20Contract = (addr, abi) => new ethers.Contract(addr, abi, provider);
        let swapParams = null;
        trader.portalContract = {
            interface: { encodeFunctionData: () => '0xswapdata' },
            quoteExactInput: { staticCall: async () => { await b2.arrive('quote'); return Q('0.3'); } },
            swapExactInput: async (params) => { swapParams = params; return { hash: '0xstx' }; },
        };
        const res = await trader.sellToken(TOKEN, Q('100'), { expectedNativeOut: '0.25', minOutRatio: 0.5, maxGasPrice: 10 });
        b1.dispose(); b2.dispose();
        ok(res.success === true, `卖出成功（${res.error || ''}）`);
        ok(b1.arrived().length === 3, `首批三路并发（到达：${b1.arrived().join(',')}）`);
        ok(b2.arrived().length === 2, `报价与 BNB 余额基准并行（到达：${b2.arrived().join(',')}）`);
        ok(swapParams && swapParams.inputAmount === Q('100'), 'swap inputAmount 不变');
        ok(bnbReads === 2, 'getBalance 读次不变（bnbBefore + after 各 1 次）');
    }

    console.log('\n[3] 源码口径：引擎 _executeSellLive 并行查链上余额 + 毕业回查');
    {
        const engine = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js'), 'utf8');
        const seg = engine.slice(engine.indexOf('async _executeSellLive('), engine.indexOf('async _executeSellLive(') + 3000);
        ok(/Promise\.all\(\[\s*this\._getOnChainTokenBalance\(signal\.tokenAddress\),\s*this\._liveGraduatedInfo\(signal\.tokenAddress\),\s*\]\)/.test(seg),
            '_executeSellLive：onChainQty 与 gradInfo 同一 Promise.all 并行');
    }

    console.log('\n[4] FourMemeDirectTrader buyToken：decimals / quote / gasPrice / balanceOf 四路并发（LAT-3）');
    {
        const provider = new ethers.JsonRpcProvider('http://localhost:1');
        const barrier = makeBarrier(['decimals', 'quote', 'fee', 'balance']);
        let balReads = 0;
        provider.call = async ({ data }) => {
            const sel = data.slice(0, 10);
            if (sel === SEL_BALANCE_OF) {
                balReads++;
                if (balReads === 1) { await barrier.arrive('balance'); return coder.encode(['uint256'], [0n]); }
                return coder.encode(['uint256'], [Q('990')]);
            }
            throw new Error(`unexpected selector ${sel}`);
        };
        const trader = new FourMemeDirectTrader({});
        trader.log = () => {};
        trader.provider = provider;
        trader.wallet = { address: '0x' + '22'.repeat(20) };
        trader.signer = {};
        trader.currentPlatformAddress = '0x5c952063c7fc8610FFDB798152D69F0B9550762b';
        trader.currentVersion = 2;
        trader.balanceSettleRetryMs = 0;
        trader._assertDecimals18 = async () => { await barrier.arrive('decimals'); };
        trader.quotePrice = async () => { await barrier.arrive('quote'); return { success: true, amountOut: Q('1000'), amountMsgValue: Q('0.004') }; };
        trader._resolveGasPrice = async () => { await barrier.arrive('fee'); return 10n ** 9n; };
        trader._resolveGasLimit = async () => 200000n;
        trader._awaitReceipt = async () => ({ status: 1, hash: '0xbtx', blockNumber: 1, gasUsed: 100000n, gasPrice: 10n ** 9n, logs: [] });
        trader._nonceGuard = async () => ({ hash: '0xbtx' });
        trader._startPreApprove = () => {};
        const res = await trader.buyToken(TOKEN, Q('0.004'), { expectedTokenOut: '900', minOutRatio: 0.5, maxGasPrice: 10 });
        barrier.dispose();
        ok(res.success === true, `FourMeme 买入成功（${res.error || ''}）`);
        ok(barrier.arrived().length === 4, `四路在任一到达前全部并发启动（到达：${barrier.arrived().join(',')}）`);
        ok(res.actualAmountOut === ethers.formatUnits(Q('990'), 18), 'FourMeme 成交后余额差记账不变（990）');
        ok(balReads === 2, 'FourMeme balanceOf 读次不变（before + after 各 1 次）');
    }

    console.log('\n[5] FourMemeDirectTrader sellToken：decimals / balanceOf / gasPrice 三路并发（LAT-3）');
    {
        const provider = new ethers.JsonRpcProvider('http://localhost:1');
        const barrier = makeBarrier(['decimals', 'balance', 'fee']);
        const platformAddr = '0x5c952063c7fc8610FFDB798152D69F0B9550762b';
        provider.call = async ({ data }) => {
            const sel = data.slice(0, 10);
            if (sel === SEL_BALANCE_OF) { await barrier.arrive('balance'); return coder.encode(['uint256'], [Q('500')]); }
            if (sel === SEL_ALLOWANCE) return coder.encode(['uint256'], [ethers.MaxUint256]);
            throw new Error(`unexpected selector ${sel}`);
        };
        let bnbReads = 0;
        provider.getBalance = async () => { bnbReads++; return bnbReads === 1 ? Q('10') : Q('11'); };
        const trader = new FourMemeDirectTrader({});
        trader.log = () => {};
        trader.provider = provider;
        trader.wallet = { address: '0x' + '22'.repeat(20) };
        trader.signer = {};
        trader.currentPlatformAddress = platformAddr;
        trader.currentVersion = 2;
        trader.balanceSettleRetryMs = 0;
        trader._erc20Contract = (addr, abi) => new ethers.Contract(addr, abi, provider);
        trader._assertDecimals18 = async () => { await barrier.arrive('decimals'); };
        trader._resolveGasPrice = async () => { await barrier.arrive('fee'); return 10n ** 9n; };
        trader._resolveGasLimit = async () => 200000n;
        trader._awaitReceipt = async () => ({ status: 1, hash: '0xstx', blockNumber: 2, gasUsed: 100000n, gasPrice: 10n ** 9n, logs: [] });
        trader._nonceGuard = async () => ({ hash: '0xstx' });
        trader.helperContract = { trySell: async () => ({ tokenManager: platformAddr, quote: '0x' + '00'.repeat(20), funds: Q('0.004'), fee: 0n }) };
        const res = await trader.sellToken(TOKEN, Q('100'), { maxGasPrice: 10 });
        barrier.dispose();
        ok(res.success === true, `FourMeme 卖出成功（${res.error || ''}）`);
        ok(barrier.arrived().length === 3, `三路在任一到达前全部并发启动（到达：${barrier.arrived().join(',')}）`);
        ok(bnbReads === 2, 'FourMeme getBalance 读次不变（bnbBefore + after 各 1 次）');
    }

    console.log(`\n全部通过：${passed} 项断言`);
}

main().catch((e) => { console.error('\n❌ ' + (e.stack || e.message)); process.exit(1); });
