#!/usr/bin/env node
/**
 * FastLegacyNonceManager 单测（2026-12-16 执行提速 P0-1，零 DB 零网络）
 *
 * 背景：ethers v6 NonceManager.sendTransaction 每次都调内层 Wallet.populateTransaction，
 * 导致每笔发单白付一次 eth_getTransactionCount(pending)（随后被 NonceManager 缓存覆盖；
 * 182 实测 ANKR 该 RPC 冷调用 170~324ms）+ 一次重复 getFeeData，swap 调用→tx 广播
 * 实测稳定 301~308ms。
 *
 * 覆盖：
 *   1. sendTransaction：零 getFeeData/零重复 getTransactionCount；raw 解码字段正确
 *      （type=0 / chainId=56 / nonce=分配值 / gasPrice / gasLimit / to / value / data）
 *   2. nonce 串行分配：首单 1 次 getTransactionCount（缓存），并发两单得连续 nonce
 *      且不再打 RPC；reset() 后下一单重新取 pending nonce
 *   3. 契约：缺 gasLimit/gasPrice/to 显式 throw（不隐式补查、不广播）
 *   4. 错误形状兼容：broadcastTranscript 抛 already known / nonce 错时 error 携带
 *      raw（info.payload.params[0] / transaction）→ BaseTrader._errorRawTx 可取回
 *      并算出同一 txHash（_nonceGuard 恢复语义不被绕过）
 *   5. _nonceGuard：nonce 错误取证首发未上链 → reset + 重试一次成功（FastLegacy 下成立）
 *
 * 运行：node test/_test_fast_nonce_manager.cjs
 */

'use strict';
const assert = require('assert');
const path = require('path');
const { ethers } = require('ethers');
const ROOT = path.resolve(__dirname, '..');
const BaseTrader = require(path.join(ROOT, 'src/trading-engine/traders/core/BaseTrader'));
const { FastLegacyNonceManager } = require(path.join(ROOT, 'src/trading-engine/traders/core/FastLegacyNonceManager'));

let passed = 0;
function ok(cond, label, detail) {
    if (!cond) throw new Error(`FAIL: ${label}${detail ? ` | ${detail}` : ''}`);
    passed++;
    console.log(`  ✅ ${label}`);
}

function makeEnv() {
    const provider = new ethers.JsonRpcProvider('http://localhost:1'); // 构造零网络
    provider.getTransactionCount = async () => { env.getTransactionCountCalls++; return env.nextCalls[Math.min(env.nonceCalls++, env.nextCalls.length - 1)]; };
    provider.getFeeData = async () => { env.getFeeDataCalls++; throw new Error('getFeeData should not be called'); };
    provider.broadcastTransaction = async (raw) => {
        env.broadcastRaw.push(raw);
        if (env.failNext) { const e = env.failNext; env.failNext = null; throw e(raw); }
        return { hash: ethers.Transaction.from(raw).hash, raw };
    };
    const wallet = new ethers.Wallet(ethers.Wallet.createRandom().privateKey, provider);
    const env = {
        provider, wallet,
        getTransactionCountCalls: 0, nonceCalls: 0, nextCalls: [7], getFeeDataCalls: 0,
        broadcastRaw: [], failNext: null,
    };
    const nm = new FastLegacyNonceManager(wallet, 56);
    return { env, nm };
}

const TX = {
    to: '0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0',
    data: '0xef7ec2e7deadbeef',
    value: 4000000000000000n,
    gasLimit: 456998n,
    gasPrice: 100000000n,
};

async function main() {
    console.log('\n[1] sendTransaction：跳过 ethers 重复 RPC + raw 字段正确');
    {
        const { env, nm } = makeEnv();
        ok(nm instanceof ethers.NonceManager, '继承 ethers.NonceManager（getNonce/increment/reset 语义保留）');
        const resp = await nm.sendTransaction(TX);
        ok(env.broadcastRaw.length === 1 && resp.hash, '仅 1 次 broadcastTransaction（返回 txResponse.hash）');
        ok(env.getFeeDataCalls === 0, 'getFeeData 零调用（调用方 _resolveGasPrice 已解析）');
        ok(env.getTransactionCountCalls === 1, '首单仅按需取 1 次 pending nonce（后续缓存）');
        const parsed = ethers.Transaction.from(env.broadcastRaw[0]);
        ok(parsed.type === 0, '签名交易 type=0（legacy，BSC 无 baseFee）');
        ok(parsed.chainId === 56n, 'chainId=56（EIP-155 防重放）');
        ok(parsed.nonce === 7, 'nonce=分配的 pending nonce 7');
        ok(parsed.to.toLowerCase() === TX.to.toLowerCase(), 'to 透传');
        ok(parsed.data === TX.data, 'data 透传');
        ok(parsed.value === TX.value, 'value 透传（payable 买入金额）');
        ok(parsed.gasLimit === TX.gasLimit && parsed.gasPrice === TX.gasPrice, 'gasLimit/gasPrice 透传');
    }

    console.log('\n[2] nonce 串行分配 + reset');
    {
        const { env, nm } = makeEnv();
        env.nextCalls = [7];
        await nm.sendTransaction(TX);
        // 并发两单：同步 getNonce 捕获 delta + increment → 连续 8、9，中间零 RPC
        const [r1, r2] = await Promise.all([
            nm.sendTransaction(TX),
            nm.sendTransaction(TX),
        ]);
        const nonces = env.broadcastRaw.map(r => ethers.Transaction.from(r).nonce);
        ok(JSON.stringify(nonces) === JSON.stringify([7, 8, 9]), `连续分配 nonce 7,8,9（实际 ${nonces.join(',')}）`);
        ok(env.getTransactionCountCalls === 1, '后续单零 getTransactionCount（缓存 nonce + delta）');
        ok(r1.hash && r2.hash, '并发两单各自返回 tx 响应');

        // reset 后重新取待打包 nonce（超时/真拒收恢复语义）
        env.nextCalls = [12];
        env.nonceCalls = 0;
        nm.reset();
        await nm.sendTransaction(TX);
        const last = ethers.Transaction.from(env.broadcastRaw[env.broadcastRaw.length - 1]);
        ok(env.getTransactionCountCalls === 2 && last.nonce === 12, 'reset() 后重新取 pending nonce 并沿新值分配');
    }

    console.log('\n[3] 缺 gas 字段显式抛错（不隐式补查 / 不广播）');
    {
        const { env, nm } = makeEnv();
        await assert.rejects(() => nm.sendTransaction({ ...TX, gasLimit: undefined }), /要求显式 gasLimit\/gasPrice/);
        await assert.rejects(() => nm.sendTransaction({ ...TX, gasPrice: null }), /要求显式 gasLimit\/gasPrice/);
        await assert.rejects(() => nm.sendTransaction({ ...TX, to: null }), /缺 to 地址/);
        ok(env.broadcastRaw.length === 0 && env.getFeeDataCalls === 0, '拒发不广播、零隐式 RPC');
        // 并发调用也不应偷走 nonce（校验在分配之前）
        ok(env.getTransactionCountCalls === 0, '参数校验先于 nonce 分配');
    }

    console.log('\n[4] 广播错误形状兼容 _errorRawTx 取证');
    {
        const { env, nm } = makeEnv();
        env.failNext = (raw) => {
            const e = new Error('could not coalesce error (error={ "code": -32000, "message": "already known" }, payload={ "method": "eth_sendRawTransaction" })');
            e.info = { payload: { params: [raw] } };
            return e;
        };
        let caught = null;
        try { await nm.sendTransaction(TX); } catch (e) { caught = e; }
        ok(caught && /already known/.test(caught.message), 'broadcast 错误原样抛出（不吞不改）');
        const t = Object.create(BaseTrader.prototype);
        const raw = t._errorRawTx(caught);
        ok(raw === env.broadcastRaw[0], '_errorRawTx 从 info.payload.params[0] 取回首发 raw');
        ok(ethers.Transaction.from(raw).hash === ethers.Transaction.from(env.broadcastRaw[0]).hash, 'raw→hash 可恢复追踪（already-known 不误判失败）');

        // transaction 字段形状（NONCE_EXPIRED）
        const raw2 = env.broadcastRaw[0];
        const e2 = new Error('nonce has already been used'); e2.transaction = raw2;
        ok(t._errorRawTx(e2) === raw2, '_errorRawTx 的 transaction 字段臂兼容');
    }

    console.log('\n[5] _nonceGuard + FastLegacy：取证未上链 → reset + 重试一次成功');
    {
        const { env, nm } = makeEnv();
        const t = Object.create(BaseTrader.prototype);
        t.log = () => {};
        t.signer = nm;
        t.wallet = env.wallet;
        t.provider = env.provider;
        t._recoveryProviderCache = [{ getTransaction: async () => null }]; // 首发未上链
        let firstRaw = null;
        env.failNext = (raw) => {
            firstRaw = raw;
            const e = new Error('nonce has already been used (info={ "error": { "message": "nonce too low: next nonce 8, tx nonce 7" } })');
            e.info = { payload: { params: [raw] } };
            return e;
        };
        env.nextCalls = [7, 8]; env.nonceCalls = 0;
        const resp = await t._nonceGuard(() => nm.sendTransaction(TX), '测试');
        ok(resp && resp.hash, '_nonceGuard 重试后返回成功响应');
        ok(env.broadcastRaw.length === 2, '首发 1 次 + reset 后重试 1 次（共 2 次广播）');
        const nonces = env.broadcastRaw.map(r => ethers.Transaction.from(r).nonce);
        ok(nonces[0] === 7 && nonces[1] === 8, `首发 nonce 7 被 reset，重试取链上 pending nonce 8（实际 ${nonces.join(',')}）`);
    }

    console.log('\n[6] 与真实 ethers.Contract 集成（approve 调用链）');
    {
        const { env, nm } = makeEnv();
        const iface = new ethers.Interface(['function approve(address spender, uint256 amount) returns (bool)']);
        const contract = new ethers.Contract('0x' + '11'.repeat(20), iface, nm);
        const spender = '0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0';
        await contract.approve(spender, ethers.MaxUint256, { gasLimit: 100000n, gasPrice: 100000000n });
        ok(env.broadcastRaw.length === 1 && env.getFeeDataCalls === 0 && env.getTransactionCountCalls === 1,
            'Contract.approve 经 FastLegacy 只广播 1 次，零隐式 getFeeData / 零重复 nonce RPC');
        const parsed = ethers.Transaction.from(env.broadcastRaw[0]);
        ok(parsed.to.toLowerCase() === contract.target.toLowerCase(), 'Contract target → tx.to');
        ok(parsed.data === iface.encodeFunctionData('approve', [spender, ethers.MaxUint256]), 'ABI 编码 data 透传');
        ok(parsed.nonce === 7 && parsed.gasLimit === 100000n && parsed.gasPrice === 100000000n, 'nonce/gas 字段正确');
    }

    console.log('\n[7] LAT-8：prefetchPendingNonce 预取 + stageHook 分段计时 + 失败清缓存');
    {
        const { env, nm } = makeEnv();
        // 预取：立即触发一次 pending nonce RPC 并缓存，随后 sendTransaction 零额外 nonce RPC
        nm.prefetchPendingNonce();
        await new Promise((r) => setTimeout(r, 5));
        ok(env.getTransactionCountCalls === 1, 'prefetch 预取 1 次 pending nonce');
        const stages = [];
        nm.setStageHook((stage, at) => stages.push(stage));
        await nm.sendTransaction(TX);
        ok(env.getTransactionCountCalls === 1, '预取后发单零额外 nonce RPC');
        ok(stages.join(',') === 'nonceReady,signed,broadcasted', `stageHook 阶段顺序正确（${stages.join(',')}）`);
        ok(ethers.Transaction.from(env.broadcastRaw[0]).nonce === 7, '预取 nonce 用于签名');
        // 取 nonce 失败 → 清缓存不粘滞（下一次可重新取）
        const env2 = makeEnv().env;
        const { nm: nm2 } = (() => {
            const provider = new ethers.JsonRpcProvider('http://localhost:1');
            let fail = true;
            provider.getTransactionCount = async () => {
                env2.getTransactionCountCalls++;
                if (fail) { fail = false; throw new Error('rpc down'); }
                return 7;
            };
            provider.getFeeData = async () => { throw new Error('no fee'); };
            provider.broadcastTransaction = async (raw) => ({ hash: ethers.Transaction.from(raw).hash, raw });
            const wallet = new ethers.Wallet(ethers.Wallet.createRandom().privateKey, provider);
            return { nm: new FastLegacyNonceManager(wallet, 56) };
        })();
        await assert.rejects(() => nm2.sendTransaction(TX), /rpc down/);
        const resp2 = await nm2.sendTransaction(TX);
        ok(resp2 && env2.getTransactionCountCalls === 2, 'nonce 获取失败后清缓存，下一次重取成功（不粘滞拒绝态）');
    }

    console.log(`\n全部通过：${passed} 项断言`);
}

main().catch((e) => { console.error('\n❌ ' + (e.stack || e.message)); process.exit(1); });
