#!/usr/bin/env node
/**
 * 买入后异步预授权 + approve 回执快轮询 单测（零 DB 零网络）
 *
 * 背景（2026-12-15 实盘 312fab43 分析）：60 笔成交全在 Flap 盘，每票首次卖出前在
 * 卖出路径同步 approve(MaxUint256) + 等回执——approve tx 不产生 trade tick、走不了
 * WSS 快回执，落到 ethers waitForTransaction 4s 轮询：52 次授权中位 8.4s，卖信号→
 * 成交中位 9.5s、成交价/信号价中位 0.9695、尾部 −17~−31%（BINYA/NONSTOP/咩咩/Hotd0g）。
 * 修复两步：
 *   A. 买入成功后 Asynchronously 预授权（BaseTrader._startPreApprove）——把 approve
 *      移出卖出路径；卖出入口 join 在途预授权（_approveInFlight），不重发。
 *   B. approve 回执走快轮询（BaseTrader._awaitApproveReceipt）——窗内拿不到回落
 *      _awaitReceipt 原路径（超时/reset/不重发语义不变）。
 *
 * 覆盖：
 *   1. _startPreApprove：非阻塞注册 / 已 Max 零发送 / 发单形状(MaxUint256+gas) /
 *      同 key 并发 join 只发一笔 / 失败吞掉（不抛+Map 清理+可重试）
 *   2. _awaitApproveReceipt：快轮询胜出（waitForTransaction 桩挂 3s 的事故现场反证）/
 *      窗耗尽回落 _awaitReceipt / status=0 → throw reverted
 *   3. 卖出路径（FlapPortalTrader.sellToken 全流程打桩）：
 *      ★事故现场反证——预授权在途时卖出：join 等待后 allowance 已 Max → approve
 *        只发 1 笔（去掉 join 的实现会在 allowance 仍 0 时补发第 2 笔）；
 *      ★无在途预授权（重启后持仓）→ 走原同步补授权 + 快轮询（不回 4s 轮询）；
 *      ★预授权失败后 → 卖出原同步补授权照常成功
 *   4. 源码锁：两 trader buyToken 成功分支接 _startPreApprove、sellToken join 在途 +
 *      approve 改 _awaitApproveReceipt；_awaitReceipt 的 race 形状不动
 *
 * 运行：node test/_test_preapprove.cjs
 */

const path = require('path');
const { ethers } = require('ethers');
const ROOT = path.resolve(__dirname, '..');

let passed = 0;
function ok(cond, label) {
    if (!cond) throw new Error(`FAIL: ${label}`);
    passed++;
    console.log(`  ✅ ${label}`);
}

const Q = (s) => ethers.parseUnits(s, 18);
const TOKEN = '0x' + '11'.repeat(20);
const WALLET_ADDR = '0x' + 'aa'.repeat(20);

function readSrc(rel) {
    return require('fs').readFileSync(path.join(ROOT, rel), 'utf8');
}

/** 假 ERC20：allowance / balanceOf / approve；approve 上链效果由 receipt 回调模拟 */
function makeFakeErc20(st) {
    return {
        interface: { encodeFunctionData: () => '0x095ea7b3' },
        allowance: async () => { st.events.push('allowance-read'); return st.allowance; },
        balanceOf: async () => st.tokenBalance,
        approve: async (spender, amount, opts) => {
            st.approveCalls.push({ spender, amount, opts });
            st.events.push('approve');
            if (st.approveFail) throw new Error(st.approveFail);
            return { hash: st.approveHash || `0xappr${st.approveCalls.length}` };
        },
    };
}

/** 预授权场景的 trader 桩（provider 只需 getFeeData/estimateGas/getTransactionReceipt） */
function makePreApproveTrader(st, Ctor) {
    const FlapPortalTrader = require(path.join(ROOT, 'src/trading-engine/traders/implementations/FlapPortalTrader'));
    const Trader = Ctor || FlapPortalTrader;
    const trader = new Trader({ network: { rpcUrl: 'http://localhost:1' } });
    st.logs = st.logs || [];
    st.events = st.events || [];
    st.approveCalls = st.approveCalls || [];
    trader.log = (m) => st.logs.push(m);
    trader.wallet = { address: WALLET_ADDR };
    trader.signer = { reset() {} };
    trader.provider = st.provider || {
        getFeeData: async () => ({ gasPrice: 10n ** 9n }),
        estimateGas: async () => 100000n,
        getTransactionReceipt: async (h) => ({ status: 1, hash: h, blockNumber: 1, gasUsed: 100n, gasPrice: 1n }),
        waitForTransaction: async (h) => ({ status: 1, hash: h, blockNumber: 1, gasUsed: 100n, gasPrice: 1n }),
    };
    trader.approveReceiptPollMs = 2;
    trader.approveReceiptPollMaxMs = 300;
    const fake = makeFakeErc20(st);
    trader._erc20Contract = () => fake;
    return { trader, fake };
}

async function main() {
    // ============ 1. _startPreApprove ============
    console.log('\n[1] _startPreApprove（买入后后台预授权）');
    {
        // 1a. 非阻塞 + 发单形状（MaxUint256 / spender / 带 gas）
        const st = { allowance: 0n };
        const { trader } = makePreApproveTrader(st);
        const SPENDER = trader.flapConfig.portalAddress;
        const p = trader._startPreApprove(TOKEN, SPENDER, { maxGasPrice: 10 });
        ok(trader._approveInFlight.size === 1, '1a: 调用即同步注册 in-flight（不阻塞调用方）');
        await p;
        ok(st.approveCalls.length === 1, '1a: allowance 不足 → 发一笔 approve');
        const c = st.approveCalls[0];
        ok(c.amount === ethers.MaxUint256, '1a: approve 额度 = ethers.MaxUint256');
        ok(c.spender.toLowerCase() === SPENDER.toLowerCase(), '1a: approve spender = Portal');
        ok(c.opts && c.opts.gasLimit > 0 && c.opts.gasPrice > 0n, '1a: 带动态 gasLimit/gasPrice（防低 gas pending 卡 nonce）');
        ok(trader._approveInFlight.size === 0, '1a: 完成后 in-flight Map 清理');
        ok(st.logs.some((m) => m.includes('预授权完成')), '1a: 日志打出预授权完成');

        // 1b. allowance 已 Max → 零发送（eth_call 一次都不发 approve）
        const st1b = { allowance: ethers.MaxUint256 };
        const t1b = makePreApproveTrader(st1b).trader;
        await t1b._startPreApprove(TOKEN, t1b.flapConfig.portalAddress, {});
        ok(st1b.approveCalls.length === 0 && st1b.events.indexOf('allowance-read') >= 0,
            '1b: allowance 已 ≥ Max → 零 approve 发送（只读一次 allowance）');

        // 1c. 同 key 并发 join 只发一笔
        const st1c = { allowance: 0n };
        const t1c = makePreApproveTrader(st1c).trader;
        const p1 = t1c._startPreApprove(TOKEN, t1c.flapConfig.portalAddress, {});
        const p2 = t1c._startPreApprove(TOKEN, t1c.flapConfig.portalAddress, {});
        ok(p1 === p2, '1c: 同 key 并发调用返回同一 promise（join）');
        await p1;
        ok(st1c.approveCalls.length === 1, '1c: join → approve 只发一笔');

        // 1d. 预授权失败：内部吞掉（不抛/不产生 unhandledRejection）+ Map 清理 + 可重试
        const st1d = { allowance: 0n, approveFail: 'execution reverted: approve' };
        const t1d = makePreApproveTrader(st1d).trader;
        await t1d._startPreApprove(TOKEN, t1d.flapConfig.portalAddress, {}); // 不应 reject
        ok(true, '1d: 预授权失败不抛给调用方');
        ok(t1d._approveInFlight.size === 0, '1d: 失败后 Map 清理');
        ok(st1d.logs.some((m) => m.includes('预授权失败')), '1d: 失败有告警日志');
        st1d.approveFail = null;
        await t1d._startPreApprove(TOKEN, t1d.flapConfig.portalAddress, {});
        ok(st1d.approveCalls.length === 2, '1d: 失败后再次调用可重新发单（不锁死）');
    }

    // ============ 2. _awaitApproveReceipt ============
    console.log('\n[2] _awaitApproveReceipt（approve 回执快轮询）');
    {
        const FlapPortalTrader = require(path.join(ROOT, 'src/trading-engine/traders/implementations/FlapPortalTrader'));
        // 2a. 事故现场反证：waitForTransaction 桩 3s（ethers 4s 轮询形状）+ 短间隔轮询命中
        const trader = new FlapPortalTrader({ network: { rpcUrl: 'http://localhost:1' } });
        trader.log = () => {};
        trader.approveReceiptPollMs = 10;
        trader.approveReceiptPollMaxMs = 1000;
        const receiptStub = { status: 1, hash: '0xfast', blockNumber: 9, gasUsed: 50000n, gasPrice: 1n };
        let receiptCalls = 0;
        trader.provider = {
            waitForTransaction: () => new Promise((res) => setTimeout(() => res(receiptStub), 3000)),
            getTransactionReceipt: async () => (++receiptCalls >= 2 ? receiptStub : null),
        };
        const t0 = Date.now();
        const got = await trader._awaitApproveReceipt({ hash: '0xfast' }, 'approve');
        const cost = Date.now() - t0;
        ok(got === receiptStub && receiptCalls === 2, `2a: 快轮询第 2 次命中返回真回执（calls=${receiptCalls}）`);
        ok(cost < 500, `2a: 毫秒级返回（实测 ${cost}ms ≪ waitForTransaction 3s ≪ 事故现场 8.4s）`);

        // 2b. 轮询窗耗尽 → 回落 _awaitReceipt 原路径（waitForTransaction 结果胜出）
        const trader2 = new FlapPortalTrader({ network: { rpcUrl: 'http://localhost:1' } });
        trader2.log = () => {};
        trader2.txWaitTimeoutMs = 1000;
        trader2.approveReceiptPollMs = 5;
        trader2.approveReceiptPollMaxMs = 20;
        const receipt2 = { status: 1, hash: '0xslow', blockNumber: 10, gasUsed: 50000n, gasPrice: 1n };
        let waitCalls = 0;
        trader2.provider = {
            waitForTransaction: async () => { waitCalls++; return receipt2; },
            getTransactionReceipt: async () => null,
        };
        const got2 = await trader2._awaitApproveReceipt({ hash: '0xslow' }, 'approve');
        ok(got2 === receipt2 && waitCalls === 1, '2b: 快轮询窗耗尽 → 回落 _awaitReceipt 原路径');

        // 2c. status=0 → throw reverted（校验不豁免）
        const trader3 = new FlapPortalTrader({ network: { rpcUrl: 'http://localhost:1' } });
        trader3.log = () => {};
        trader3.approveReceiptPollMs = 5;
        trader3.approveReceiptPollMaxMs = 200;
        trader3.provider = {
            waitForTransaction: () => new Promise(() => {}),
            getTransactionReceipt: async () => ({ status: 0, hash: '0xrev', blockNumber: 11, gasUsed: 50000n, gasPrice: 1n }),
        };
        let threw = false;
        try {
            await trader3._awaitApproveReceipt({ hash: '0xrev' }, 'approve');
        } catch (e) {
            threw = /reverted/.test(e.message);
        }
        ok(threw, '2c: 快轮询拿到 status=0 → throw reverted（与 _awaitReceipt 同语义）');
    }

    // ============ 3. 卖出路径：join 在途预授权 / 同步补授权 ============
    console.log('\n[3] sellToken：join 在途预授权（事故现场反证）+ 同步补授权兜底');
    {
        const FlapPortalTrader = require(path.join(ROOT, 'src/trading-engine/traders/implementations/FlapPortalTrader'));

        /** 全流程 sellToken 桩：approve 的「链上生效」由 getTransactionReceipt 模拟（见 onReceipt） */
        function setupSell(st, opts = {}) {
            st.logs = st.logs || [];
            st.events = st.events || [];
            st.approveCalls = st.approveCalls || [];
            st.tokenBalance = Q('500');
            st.allowance = st.allowance ?? 0n;
            const trader = new FlapPortalTrader({ network: { rpcUrl: 'http://localhost:1' } });
            trader.log = (m) => st.logs.push(m);
            trader.wallet = { address: WALLET_ADDR };
            trader.signer = { reset() {} };
            let bnbReads = 0;
            const approveHash = '0xapprove';
            trader.provider = {
                getBalance: async () => (++bnbReads === 1 ? Q('10') : Q('11')),
                getFeeData: async () => ({ gasPrice: 10n ** 9n }),
                estimateGas: async () => 100000n,
                waitForTransaction: async (h) => ({ status: 1, hash: h, blockNumber: 2, gasUsed: 100n, gasPrice: 1n }),
                getTransactionReceipt: async (h) => {
                    if (h === approveHash) {
                        if (st.approveOnChainAtPoll && !st.approveOnChainAtPoll()) return null;
                        st.allowance = ethers.MaxUint256; // 模拟 approve 上链后 allowance 生效
                        return { status: 1, hash: h, blockNumber: 2, gasUsed: 50000n, gasPrice: 1n };
                    }
                    return { status: 1, hash: h, blockNumber: 2, gasUsed: 100n, gasPrice: 1n };
                },
            };
            const fake = makeFakeErc20(st);
            fake.interface = { encodeFunctionData: () => '0xdata' };
            trader._erc20Contract = () => fake;
            trader._assertDecimals18 = async () => 18;
            trader.balanceSettleRetryMs = 0;
            trader.approveReceiptPollMs = 2;
            trader.approveReceiptPollMaxMs = 300;
            trader.portalContract = {
                interface: { encodeFunctionData: () => '0xswapdata' },
                quoteExactInput: { staticCall: async () => Q('0.1') },
                swapExactInput: async () => ({ hash: '0xswap' }),
            };
            return { trader, fake };
        }

        // 3a. ★事故现场反证：预授权在途（approve 已发、尚未上链 allowance=0）时卖出
        //     join 等待 → 回执到达 allowance=Max → 不再补发第二笔 approve
        {
            const st = { allowance: 0n, approveHash: '0xapprove' };
            let pollNo = 0;
            const { trader } = setupSell(st);
            trader.approveReceiptPollMs = 40;
            trader.approveReceiptPollMaxMs = 1000;
            // 让 approve 在 getTransactionReceipt 第 2 次（≈40ms 后）才「上链」——
            // 保证卖出进入时预授权仍 in-flight
            st.approveOnChainAtPoll = () => (++pollNo >= 2);
            const p = trader._startPreApprove(TOKEN, trader.flapConfig.portalAddress, {});
            // 等 approve 交易发出（in-flight 已注册、approve 调用已发生）
            const tWait = Date.now();
            while (st.approveCalls.length < 1 && Date.now() - tWait < 200) {
                await new Promise((r) => setTimeout(r, 1));
            }
            ok(trader._approveInFlight.size === 1 && st.approveCalls.length === 1,
                '3a: 卖出前预授权在途（in-flight 有条目 + approve 已发 1 笔）');
            const sellOk = await trader.sellToken(TOKEN, Q('100'), { expectedNativeOut: '0.1', minOutRatio: 0.5 });
            await p;
            ok(sellOk.success === true, '3a: 卖出成功');
            ok(st.approveCalls.length === 1, '3a: ★join 后 allowance 已 Max → approve 只发 1 笔（不重复发；去掉 join 会看到 2 笔）');
            ok(st.allowance === ethers.MaxUint256, '3a: 链上 allowance 已就位（MaxUint256）');
            ok(trader._approveInFlight.size === 0, '3a: 收尾后 in-flight 清空');
        }

        // 3b. ★无在途预授权（重启后持仓/预授权没跑）→ 原同步补授权分支照常工作，且走快轮询
        {
            const st = { allowance: 0n, approveHash: '0xapprove' };
            let pollNo = 0;
            const { trader } = setupSell(st);
            st.approveOnChainAtPoll = () => (++pollNo >= 1);
            const waitHashes = [];
            const origWait = trader.provider.waitForTransaction;
            trader.provider.waitForTransaction = async (h) => { waitHashes.push(h); return origWait(h); };
            const sellOk = await trader.sellToken(TOKEN, Q('100'), { expectedNativeOut: '0.1', minOutRatio: 0.5 });
            ok(sellOk.success === true, '3b: 无在途预授权卖出成功');
            ok(st.approveCalls.length === 1 && st.approveCalls[0].amount === ethers.MaxUint256,
                '3b: 同步补授权仍发 approve(MaxUint256)');
            ok(!waitHashes.includes('0xapprove') && waitHashes.includes('0xswap'),
                '3b: approve 回执由快轮询拿到（未落到 waitForTransaction 4s 轮询）；swap 仍走原 _awaitReceipt');
        }

        // 3c. ★预授权失败后卖出：原同步补授权 branch 照常成功
        {
            const st = { allowance: 0n, approveFail: 'execution reverted: approve', approveHash: '0xapprove' };
            const { trader } = setupSell(st);
            await trader._startPreApprove(TOKEN, trader.flapConfig.portalAddress, {});
            ok(st.approveCalls.length === 1 && trader._approveInFlight.size === 0,
                '3c: 预授权失败（1 笔失败 approve）→ in-flight 清理');
            st.approveFail = null;
            st.approveOnChainAtPoll = () => true;
            const sellOk = await trader.sellToken(TOKEN, Q('100'), { expectedNativeOut: '0.1', minOutRatio: 0.5 });
            ok(sellOk.success === true && st.approveCalls.length === 2,
                '3c: 卖出时同步补授权成功（第 2 笔 approve）并完成卖出');
        }
    }

    // ============ 4. 源码锁 ============
    console.log('\n[4] 源码锁（接线形状）');
    {
        const base = readSrc('src/trading-engine/traders/core/BaseTrader.js');
        ok(base.includes('this._approveInFlight = new Map()'), 'BaseTrader: _approveInFlight 初始化');
        ok(base.includes('_startPreApprove(tokenAddress, spender, options = {})'), 'BaseTrader: _startPreApprove 定义');
        ok(base.includes('async _awaitApproveReceipt(tx, label'), 'BaseTrader: _awaitApproveReceipt 定义');

        const flap = readSrc('src/trading-engine/traders/implementations/FlapPortalTrader.js');
        const flapBuyIdx = flap.indexOf('this._startPreApprove(tokenAddress, this.flapConfig.portalAddress, { maxGasPrice: options.maxGasPrice });');
        ok(flapBuyIdx > 0 && flapBuyIdx < flap.indexOf('return {', flapBuyIdx) && flapBuyIdx - flap.indexOf('✅ 购买成功') < 600,
            'FlapPortalTrader: buyToken 成功分支接 _startPreApprove（不 await）');
        ok(flap.includes('const inflightApprove = this._approveInFlight.get(approveKey);') && flap.includes('if (inflightApprove) await inflightApprove;'),
            'FlapPortalTrader: sellToken 入口 join 在途预授权');
        ok(flap.includes("await this._awaitApproveReceipt(approveTx, 'approve');"), 'FlapPortalTrader: 同步 approve 回执走 _awaitApproveReceipt');
        ok(/if \(currentAllowance < amountOutWei\)[\s\S]{0,900}approve\(this\.flapConfig\.portalAddress,\s*ethers\.MaxUint256,\s*\{/.test(flap),
            'FlapPortalTrader: approve 仍字面在 currentAllowance < amountOutWei 条件内（一次授权后恒跳过）');
        ok(flap.includes('Promise.race([fastPath, wssPath'), 'FlapPortalTrader: _awaitReceipt race 形状（fastPath+wssPath+waitForTransaction）');
        ok(flap.includes('_receiptFastPoll'), 'FlapPortalTrader: 快轮询回执 _receiptFastPoll 在位');

        const fm = readSrc('src/trading-engine/traders/implementations/FourMemeDirectTrader.js');
        const fmBuyIdx = fm.indexOf('this._startPreApprove(tokenAddress, platformAddress, { maxGasPrice: options.maxGasPrice });');
        ok(fmBuyIdx > 0 && fmBuyIdx - fm.indexOf('实得:') < 1500 && fmBuyIdx < fm.indexOf('return {', fmBuyIdx),
            'FourMemeDirectTrader: buyToken 成功分支接 _startPreApprove');
        ok(fm.includes('const inflightApprove = this._approveInFlight.get(approveKey);') && fm.includes('if (inflightApprove) await inflightApprove;'),
            'FourMemeDirectTrader: sellToken 入口 join 在途预授权');
        ok(fm.includes("await this._awaitApproveReceipt(approveTx, 'approve');"), 'FourMemeDirectTrader: 同步 approve 回执走 _awaitApproveReceipt');
        ok(/if \(currentAllowance < amountOutWei\)[\s\S]{0,900}approve\(platformAddress,\s*ethers\.MaxUint256,\s*\{/.test(fm),
            'FourMemeDirectTrader: approve 仍字面在 currentAllowance < amountOutWei 条件内');
        ok(fm.includes('Promise.race([fastPath, wssPath'), 'FourMemeDirectTrader: _awaitReceipt race 形状（fastPath+wssPath+waitForTransaction）');
        ok(fm.includes('_receiptFastPoll'), 'FourMemeDirectTrader: 快轮询回执 _receiptFastPoll 在位');
    }

    console.log(`\n全部通过：${passed} 项断言`);
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
