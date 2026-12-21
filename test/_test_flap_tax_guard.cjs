#!/usr/bin/env node
/**
 * Flap 高税代币拒买守卫 + 执行层配置透传（零 DB 零网络）
 *
 * 背景（2026-12-21 实验 9dab9702 Case 分析）：LoopFloor 链上 getTokenV8Safe
 * buyTaxRate=1000 / sellTaxRate=1000（10%/10% 税，往返摩擦 ~19%），回测/策略无感知；
 * 用户裁定「这种票肯定就不要参与了」。买入 prelude 与 decimals/quote/gasPrice/余额
 * 并行查 getTokenV8Safe，单边税率 > maxTaxBps（默认 300bps=3%）或字段缺失/查询失败
 * → preflightReject（签名前拒单，不计买入连败熔断）。
 *
 * 同时锁定执行层 gas 竞价配置链（BaseTrader / 引擎 live 段默认 4× / 0.2 gwei）与
 * FlapPortalTrader 的 maxTaxBps 配置。
 *
 * 运行：node test/_test_flap_tax_guard.cjs
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');

const ROOT = path.resolve(__dirname, '..');
const FlapPortalTrader = require(path.join(ROOT, 'src/trading-engine/traders/implementations/FlapPortalTrader'));

let passed = 0;
function ok(cond, label, detail) {
    if (!cond) throw new Error(`FAIL: ${label}${detail ? ` | ${detail}` : ''}`);
    passed++;
    console.log(`  ✅ ${label}`);
}

const Q = (s) => ethers.parseUnits(String(s), 18);
const SEL_BALANCE_OF = '0x70a08231';
const SEL_DECIMALS = '0x313ce567';
const coder = ethers.AbiCoder.defaultAbiCoder();

/** 构造打桩 trader；每次买调用 fresh 实例避免余额读计数串扰 */
function mkHarness({ tokenState = { buyTaxRate: 0, sellTaxRate: 100 }, taxError = null, maxTaxBps, gasBidMultiplier, gasBidMinGwei } = {}) {
    const provider = new ethers.JsonRpcProvider('http://localhost:1');
    const st = { tokenBalanceReads: 0, swapSent: false, swapParams: null, swapOpts: null, stateCalls: 0 };
    provider.call = async ({ data }) => {
        const sel = data.slice(0, 10);
        if (sel === SEL_DECIMALS) return coder.encode(['uint8'], [18]);
        if (sel === SEL_BALANCE_OF) {
            st.tokenBalanceReads++;
            return coder.encode(['uint256'], [st.tokenBalanceReads === 1 ? 0n : Q('990')]);
        }
        throw new Error(`stub provider.call: unexpected selector ${sel}`);
    };
    provider.getFeeData = async () => ({ gasPrice: ethers.parseUnits('1', 'gwei'), maxFeePerGas: null, maxPriorityFeePerGas: null });
    provider.estimateGas = async () => 100000n;
    provider.getNetwork = async () => ethers.Network.from(56);
    provider.getTransactionCount = async () => 1;

    const cfg = { network: { rpcUrl: 'http://localhost:1' } };
    if (maxTaxBps !== undefined) cfg.maxTaxBps = maxTaxBps;
    if (gasBidMultiplier !== undefined) cfg.gasBidMultiplier = gasBidMultiplier;
    if (gasBidMinGwei !== undefined) cfg.gasBidMinGwei = gasBidMinGwei;
    const trader = new FlapPortalTrader(cfg);
    trader.log = () => {};
    trader.provider = provider;
    trader.wallet = ethers.Wallet.createRandom().connect(provider);
    trader.signer = new ethers.NonceManager(trader.wallet);
    trader._startPreApprove = () => {};
    trader._nonceGuard = (fn) => fn();
    trader._awaitReceipt = async (tx) => ({ status: 1, hash: tx.hash, blockNumber: 5, gasUsed: 150000n, gasPrice: 1n, logs: [] });
    trader.portalContract = {
        interface: { encodeFunctionData: () => '0xswapdata' },
        getTokenV8Safe: async () => {
            st.stateCalls++;
            if (taxError) throw new Error(taxError);
            return tokenState;
        },
        quoteExactInput: { staticCall: async () => Q('1000') },
        swapExactInput: async (params, opts) => {
            st.swapSent = true;
            st.swapParams = params;
            st.swapOpts = opts;
            return { hash: '0xbuytx' };
        },
    };
    return { trader, st };
}

async function main() {
    console.log('\n[1] 高税代币拒买（10%/10% = 1000/1000 bps）');
    {
        const h = mkHarness({ tokenState: { buyTaxRate: 1000, sellTaxRate: 1000 } });
        const res = await h.trader.buyToken('0x' + '11'.repeat(20), Q('0.004'), { expectedTokenOut: '900', minOutRatio: 0.5 });
        ok(res.success === false, '高税票买入被拒');
        ok(res.preflightReject === true, '拒单带 preflightReject（签名前拒单，不计买入连败熔断）');
        ok(/高税代币拒绝买入/.test(res.error || '') && /buyTax=1000bps/.test(res.error || '') && /sellTax=1000bps/.test(res.error || ''),
            `错误消息含税率与阈值（${res.error}）`);
        ok(h.st.swapSent === false, '未发 swapExactInput（零链上交易）');
        ok(h.st.stateCalls === 1, 'getTokenV8Safe 预检恰 1 次');
    }

    console.log('\n[2] 普通税率放行（0/100 bps）+ 默认 gas 竞价 4×/0.2 生效');
    {
        const h = mkHarness({ tokenState: { buyTaxRate: 0, sellTaxRate: 100 } });
        const res = await h.trader.buyToken('0x' + '11'.repeat(20), Q('0.004'), { expectedTokenOut: '900', minOutRatio: 0.5 });
        ok(res.success === true, `普通税票放行（${res.error || ''}）`);
        ok(h.st.swapSent === true, '走 swapExactInput');
        ok(h.st.swapOpts && h.st.swapOpts.gasPrice === ethers.parseUnits('4', 'gwei'),
            `默认 gas 竞价：链价 1gwei ×4 → 4gwei（实际 ${h.st.swapOpts && ethers.formatUnits(h.st.swapOpts.gasPrice || 0n, 'gwei')}）`);
        ok(h.trader.maxTaxBps === 300, '默认 maxTaxBps=300 bps（3%）');
    }

    console.log('\n[3] 阈值边界：300/300 放行，301 拒绝；maxTaxBps 可覆盖');
    {
        const hPass = mkHarness({ tokenState: { buyTaxRate: 300, sellTaxRate: 300 } });
        const rPass = await hPass.trader.buyToken('0x' + '11'.repeat(20), Q('0.004'), { expectedTokenOut: '900', minOutRatio: 0.5 });
        ok(rPass.success === true, '恰 300/300 bps（=3%）放行（边界 > max 才拒）');

        const hRej = mkHarness({ tokenState: { buyTaxRate: 301, sellTaxRate: 0 } });
        const rRej = await hRej.trader.buyToken('0x' + '11'.repeat(20), Q('0.004'), { expectedTokenOut: '900', minOutRatio: 0.5 });
        ok(rRej.success === false && rRej.preflightReject === true && /buyTax=301bps/.test(rRej.error || ''),
            '301 bps 单边超线拒买');

        const hZero = mkHarness({ tokenState: { buyTaxRate: 0, sellTaxRate: 100 }, maxTaxBps: 0 });
        const rZero = await hZero.trader.buyToken('0x' + '11'.repeat(20), Q('0.004'), { expectedTokenOut: '900', minOutRatio: 0.5 });
        ok(rZero.success === false && /sellTax=100bps/.test(rZero.error || ''), 'maxTaxBps=0 只允许零税（sell 100 拒）');
    }

    console.log('\n[4] 失败语义：查询失败/字段缺失 fail-closed');
    {
        const hErr = mkHarness({ taxError: 'rpc boom' });
        const rErr = await hErr.trader.buyToken('0x' + '11'.repeat(20), Q('0.004'), { expectedTokenOut: '900', minOutRatio: 0.5 });
        ok(rErr.success === false && rErr.preflightReject === true && /税率查询失败/.test(rErr.error || ''),
            'getTokenV8Safe 失败 → 拒买 fail-closed');
        ok(hErr.st.swapSent === false, '查询失败零发单');

        const hMiss = mkHarness({ tokenState: { quoteTokenAddress: '0x' + '22'.repeat(20) } });
        const rMiss = await hMiss.trader.buyToken('0x' + '11'.repeat(20), Q('0.004'), { expectedTokenOut: '900', minOutRatio: 0.5 });
        ok(rMiss.success === false && /税率字段缺失\/非法/.test(rMiss.error || '') && rMiss.preflightReject === true,
            '税率字段缺失 → 拒买 fail-closed');
    }

    console.log('\n[5] 配置覆盖：gas 竞价关闭（0/0）+ maxTaxBps 非法 throw');
    {
        const hOff = mkHarness({ tokenState: { buyTaxRate: 0, sellTaxRate: 100 }, gasBidMultiplier: 0, gasBidMinGwei: 0 });
        const rOff = await hOff.trader.buyToken('0x' + '11'.repeat(20), Q('0.004'), { expectedTokenOut: '900', minOutRatio: 0.5 });
        ok(rOff.success === true && hOff.st.swapOpts.gasPrice === ethers.parseUnits('1', 'gwei'),
            'gasBid 0/0 关闭 → 链价 1gwei 原样');
        let threw = false;
        try { new FlapPortalTrader({ network: { rpcUrl: 'http://localhost:1' }, maxTaxBps: -1 }); } catch (e) { threw = /maxTaxBps 非法/.test(e.message); }
        ok(threw, 'maxTaxBps 非法（<0）构造期 throw');
    }

    console.log('\n[6] 引擎 live 配置链（默认值与透传源码锁）');
    {
        const src = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js'), 'utf8');
        ok(src.includes('this._liveGasBidMultiplier = liveConfig.gasBidMultiplier ?? 4')
            && src.includes('this._liveGasBidMinGwei = liveConfig.gasBidMinGwei ?? 0.2')
            && src.includes('this._liveMaxTaxBps = liveConfig.maxTaxBps ?? 300'),
            '引擎 live 段默认 gasBidMultiplier=4 / gasBidMinGwei=0.2 / maxTaxBps=300');
        ok(src.includes('traderConfig.gasBidMultiplier = this._liveGasBidMultiplier')
            && src.includes('traderConfig.gasBidMinGwei = this._liveGasBidMinGwei')
            && src.includes('traderConfig.maxTaxBps = this._liveMaxTaxBps'),
            'traderConfig 透传三项到 trader');
        const srcBase = fs.readFileSync(path.join(ROOT, 'src/trading-engine/traders/core/BaseTrader.js'), 'utf8');
        ok(srcBase.includes('this._applyGasBid(chainPrice, maxWei)'), 'BaseTrader 动态分支调用 _applyGasBid');
    }

    console.log(`\n✅ 全部通过（${passed} 断言）`);
}

main().catch((err) => {
    console.error(`\n❌ ${err.message}`);
    console.error(err.stack);
    process.exit(1);
});
