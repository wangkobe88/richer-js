/**
 * Flap Portal 交易器（BSC flap.sh 内盘 live 直连）
 *
 * Portal（0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0）是 TransparentUpgradeableProxy
 * （ERC1967），交易接口按官方文档（docs.flap.sh trade-tokens）：
 *   - quoteExactInput((address,address,uint256)) → uint256（非 view，staticCall 模拟；
 *     inputToken/outputToken 用 0x0 表示 BNB）
 *   - swapExactInput((address,address,uint256,uint256,bytes)) payable → uint256
 *     （permitData 走 approve 路径传 '0x'；仅支持 bonding curve 内盘状态，毕业盘 revert）
 *   - fee：1% 协议费 + 税币 transfer 税（V1-V3 税币地址后缀 7777）
 *
 * live 加固（与 FourMemeDirectTrader 同层防线）：
 *   - L1 预成交校验（core/preTradeCheck）：报价 vs 引擎信号价预期（BURNIE/尘埃报价防线）
 *   - _awaitReceipt 超时等待（120s 默认；超时不重发防双买）
 *   - 实际成交用余额差法（BNB/token balanceOf 前后差 + gas 补偿）——对税币到手量、
 *     非 BNB quote 盘内部换路径天然免疫（TokenSold 事件 eth 字段在非 BNB 盘记 quote 币，
 *     事件解析有口径歧义；余额差到账即真相）
 *
 * 非 BNB 计价盘（quote_token 非 NULL）：
 *   - 项目方 nativeToQuoteSwap 启用（如 FXIon/BTCB quote）：Portal 内部完成 BNB↔quote，
 *     quoteExactInput/swapExactInput 直接用 0x0 作输入/输出（原路径零变化）。
 *   - nativeToQuoteSwap 未启用（如 LTC quote）：Portal quoteExactInput 直接 revert
 *     NativeToQuoteSwapNotSupported()（selector 0x6a855977，链上实测 2026-12-20）。
 *     此时改走「PCS V2 Router 换 BNB↔quote + Portal swapExactInput 在 quote 域买卖」：
 *       买：PCS swapExactETHForTokensSupportingFeeOnTransferTokens(BNB→quote)
 *           → approve quote→Portal → Portal swapExactInput(quote→token)
 *       卖：Portal swapExactInput(token→quote) → approve quote→PCS Router
 *           → PCS swapExactTokensForETHSupportingFeeOnTransferTokens(quote→BNB)
 *     仅在 Portal 报 0x6a855977 时触发（getTokenV8Safe 复核 quoteTokenAddress 非零且
 *     nativeToQuoteSwapEnabled===false，状态矛盾 fail-closed）；BNB 盘/已启用盘零额外 RPC。
 */

const { ethers } = require('ethers');
const Decimal = require('decimal.js');
const BaseTrader = require('../core/BaseTrader');
const { assertMinOut } = require('../core/preTradeCheck');
const latencyTrace = require('../../core/latency-trace');

const BNB_ADDRESS = ethers.ZeroAddress; // Portal 契约口径：0x0 = BNB
// Portal v5.23.1 NativeToQuoteSwapNotSupported() selector（OpenChain verified）
const NATIVE_TO_QUOTE_SWAP_NOT_SUPPORTED = '0x6a855977';
const WBNB_ADDRESS = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';
const PCS_V2_ROUTER = '0x10ED43C718714eb63d5aA57B78B54704E256024E';

class FlapPortalTrader extends BaseTrader {
    constructor(config = {}) {
        super({
            name: 'Flap Portal',
            type: 'flap-portal',
            description: 'Flap.sh Portal swapExactInput - BSC 内盘直连交易',
            riskLevel: 3, // 高风险
            ...config
        });

        this.flapConfig = {
            // Portal 代理合约（配置可覆盖；默认对齐 config/default.json flapWs.contracts.portal）
            portalAddress: (config.contracts && config.contracts.portal)
                || '0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0',
            // 非 BNB quote 且 Portal nativeToQuoteSwap 未启用时的 BNB↔quote 换算路由
            pcsRouter: (config.contracts && typeof config.contracts.pancakeV2Router === 'string' && config.contracts.pancakeV2Router)
                || PCS_V2_ROUTER,
            wbnb: (config.contracts && config.contracts.wbnb) || WBNB_ADDRESS,
            gasLimit: 1500000, // LAT-12 固定档（实测税币/two-hop 最高 735k gasUsed，留 ~2× 余量；不再每条等 estimateGas）
            gasLimitHardCap: 2000000, // B4：动态 gasLimit 上限（estimate×1.3 钳制）。2026-10-14
            // 700000→2000000：非 BNB 计价盘卖出多跳路径实测 estimate 811k-889k（우땅이 案，
            // estimateGas 模拟成功但被 cap 钳 700k → 子调用 OOG 假 revert 连败熔断）；
            // gas 0.05gwei 下 2M cap 满用成本 0.0001 BNB
            gasPrice: ethers.parseUnits('10', 'gwei'),
        };

        // 高税代币拒买阈值（bps）：Portal getTokenV8Safe 的 buyTaxRate/sellTaxRate（100=1%，
        // 1000=10%）。2026-12-21 实验 9dab9702 LoopFloor（10%/10%，往返摩擦 ~19%）用户裁定
        // 「这种票肯定就不要参与了」→ 买入前与 quote/decimals 并行查税率，单边超过阈值即
        // preflightReject（拒单发生在签名前；不计买入连败熔断）。默认 300 bps（3%；Boss 2026-12-21 裁定「不超过 3%」）。
        const rawMaxTaxBps = this.config.maxTaxBps != null
            ? this.config.maxTaxBps
            : (this.config.trading && this.config.trading.maxTaxBps);
        const maxTaxBps = rawMaxTaxBps == null ? 300 : Number(rawMaxTaxBps);
        if (!Number.isFinite(maxTaxBps) || maxTaxBps < 0) {
            throw new Error(`maxTaxBps 非法: ${rawMaxTaxBps}（须为 ≥0 的 bps 数字）`);
        }
        this.maxTaxBps = maxTaxBps;

        // 官方文档接口（元组单参数形态；与 implementation 0x27a0...4e20 选择器比对一致：
        // swapExactInput 0xef7ec2e7 / quoteExactInput 0xfc847c2b）
        this.portalAbi = [
            'function quoteExactInput((address inputToken, address outputToken, uint256 inputAmount) params) returns (uint256 outputAmount)',
            'function swapExactInput((address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, bytes permitData) params) payable returns (uint256 outputAmount)',
            'function getTokenV8Safe(address token) view returns (uint8 status, uint256 reserve, uint256 circulatingSupply, uint256 price, uint8 tokenVersion, uint256 r, uint256 h, uint256 k, uint256 dexSupplyThresh, address quoteTokenAddress, bool nativeToQuoteSwapEnabled, bytes32 extensionID, uint256 buyTaxRate, uint256 sellTaxRate, address pool, uint256 progress, uint8 lpFeeProfile, uint8 dexId)',
            'event TokenBought(uint256 ts, address token, address trader, uint256 amount, uint256 eth, uint256 fee, uint256 postPrice)',
            'event TokenSold(uint256 ts, address token, address trader, uint256 amount, uint256 eth, uint256 fee, uint256 postPrice)',
        ];

        // PancakeSwap V2 Router 子集（非 BNB quote 且 Portal nativeToQuoteSwap 未启用时换算用）
        this.pcsRouterAbi = [
            'function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)',
            'function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable',
            'function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)',
        ];

        this.erc20Abi = [
            'function balanceOf(address) view returns (uint256)',
            'function approve(address spender, uint256 amount) returns (bool)',
            'function allowance(address owner, address spender) view returns (uint256)',
            'function decimals() view returns (uint8)',
            'function symbol() view returns (string)',
        ];
    }

    log(message, type = 'info') {
        const prefix = type === 'error' ? '❌' : type === 'success' ? '✅' : type === 'warning' ? '⚠️' : 'ℹ️';
        if (this.logger) {
            try {
                const logMethod = type === 'error' ? 'error' : type === 'success' ? 'info' : type === 'warning' ? 'warn' : 'info';
                // 三参标准形状（experimentId, module, message）：单参形状会落 Logger 默认
                // experimentId 的文件（experiment-main-*.log），实验现场与引擎行割裂
                this.logger[logMethod](this._logExperimentId || 'trader', 'FlapPortalTrader', message);
            } catch {
                console.log(`[${prefix}] [FlapPortalTrader] ${message}`);
            }
        } else {
            console.log(`[${prefix}] [FlapPortalTrader] ${message}`);
        }
    }

    setLogger(logger, experimentId = null) {
        this.logger = logger;
        this._logExperimentId = experimentId;
    }

    /** 交易器配置验证（连通性：Portal 代理合约 bytecode 存在） */
    async validate() {
        try {
            if (!this.config.network?.rpcUrl) {
                throw new Error('网络 RPC URL 未配置');
            }
            const code = await this.provider.getCode(this.flapConfig.portalAddress);
            if (code === '0x') {
                throw new Error(`Portal 合约不存在: ${this.flapConfig.portalAddress}`);
            }
            return { valid: true };
        } catch (error) {
            return { valid: false, error: error.message };
        }
    }

    async prepare() {
        const code = await this.provider.getCode(this.flapConfig.portalAddress);
        if (code === '0x') {
            throw new Error(`Flap Portal 合约不存在于地址: ${this.flapConfig.portalAddress}`);
        }
        // B2：runner=NonceManager signer——swap 发单串行取 nonce（this.wallet 保持 raw
        // Wallet，余额差法/日志里的同步 address 用法不受影响）
        this.portalContract = new ethers.Contract(this.flapConfig.portalAddress, this.portalAbi, this.signer);
        // 非 BNB quote 换算路由同样绑共享 signer（nonce 单一分配源，严禁另建 wallet/signer）
        this.routerContract = new ethers.Contract(this.flapConfig.pcsRouter, this.pcsRouterAbi, this.signer);
        this.log(`✅ Flap Portal 连接成功: ${this.flapConfig.portalAddress}`);
        return { success: true, message: 'Flap Portal Trader 准备完成' };
    }

    /** 设置钱包（重写：BaseTrader 建 wallet 后挂 Portal 合约） */
    async setWallet(privateKey) {
        await super.setWallet(privateKey);
        const prepareResult = await this.prepare();
        if (!prepareResult.success) {
            throw new Error(`Failed to prepare trader: ${prepareResult.error}`);
        }
    }

    /** 共享钱包/nonce（双平台 live）：portalContract 绑定 this.signer 在 prepare——
     * 共享覆盖 signer 后必须重建合约绑定，否则 portal 发单仍走旧 NonceManager */
    async shareSignerFrom(other) {
        super.shareSignerFrom(other);
        await this.prepare();
    }

    /**
     * 报价（staticCall 模拟，不上链）：买入 direction='buy' 即 BNB→token，
     * 卖出 direction='sell' 即 token→BNB
     * @returns {Promise<bigint>} 到手量 base units（token 或 BNB，18 decimals）
     */
    async quote(tokenAddress, amountInWei, direction = 'buy') {
        const params = direction === 'buy'
            ? { inputToken: BNB_ADDRESS, outputToken: tokenAddress, inputAmount: amountInWei }
            : { inputToken: tokenAddress, outputToken: BNB_ADDRESS, inputAmount: amountInWei };
        return await this.portalContract.quoteExactInput.staticCall(params);
    }

    /** Portal quoteExactInput 通用入参（quote 域买卖用；0x0=BNB 口径同 quote()） */
    async _quoteTokens(inputToken, outputToken, amountInWei) {
        return await this.portalContract.quoteExactInput.staticCall({ inputToken, outputToken, inputAmount: amountInWei });
    }

    /** ethers 嵌套 revert 错误里提取 revert data（selector 判定用，不吞原始错误） */
    _revertDataCandidates(error) {
        if (error === null || error === undefined) return [];
        if (typeof error === 'string') return [error];
        if (typeof error !== 'object') return [];
        const out = [];
        if (typeof error.data === 'string') out.push(error.data);
        if (error.error && typeof error.error === 'object' && typeof error.error.data === 'string') out.push(error.error.data);
        if (error.info && error.info.error && typeof error.info.error === 'object'
            && typeof error.info.error.data === 'string') out.push(error.info.error.data);
        if (error.revert && typeof error.revert === 'object' && typeof error.revert.data === 'string') out.push(error.revert.data);
        else if (typeof error.revert === 'string') out.push(error.revert);
        if (typeof error.message === 'string') out.push(error.message);
        return out;
    }

    /** Portal NativeToQuoteSwapNotSupported()（0x6a855977）判定——非 BNB quote 且
     * 项目方未启用 nativeToQuoteSwap 时 quoteExactInput 直接 revert 此错误 */
    _isNativeToQuoteSwapNotSupported(error) {
        return this._revertDataCandidates(error)
            .some((d) => String(d).toLowerCase().includes(NATIVE_TO_QUOTE_SWAP_NOT_SUPPORTED));
    }

    /** 滑点保留比例（bps，如 slippageTolerance=20 → 8000n；缺省 1% → 9900n） */
    _keepBps(options) {
        const slip = options.slippageTolerance;
        if (slip === undefined || slip === null) return 9900n;
        if (typeof slip !== 'number' || !Number.isFinite(slip) || slip <= 0 || slip >= 100) {
            throw new Error(`slippageTolerance 非法: ${slip}（须 ∈ (0,100)）`);
        }
        return BigInt(10000 - Math.round(slip * 100));
    }

    /** Portal 代币状态 → quoteTokenAddress / nativeToQuoteSwapEnabled（quote 域换算前置复核）。
     *  prefetchedState=买入 prelude 已取回的 getTokenV8Safe 结果——复用避免重复 RPC。 */
    async _getTokenQuoteState(tokenAddress, prefetchedState = null) {
        const st = prefetchedState || await this.portalContract.getTokenV8Safe(tokenAddress);
        const quoteTokenAddress = st && st.quoteTokenAddress;
        if (!quoteTokenAddress || quoteTokenAddress === ethers.ZeroAddress) {
            throw new Error(`Portal getTokenV8Safe 无 quoteTokenAddress: ${tokenAddress}`);
        }
        return {
            quoteToken: ethers.getAddress(quoteTokenAddress),
            nativeToQuoteSwapEnabled: st.nativeToQuoteSwapEnabled,
        };
    }

    /** 高税代币买入前拒单判定：读 Portal getTokenV8Safe 的 buyTaxRate/sellTaxRate（bps）。
     *  字段缺失/非有限数 fail-closed（不拿未知税率票冒险）；单边 > maxTaxBps 拒买。 */
    _evaluateBuyTax(tokenAddress, tokenState) {
        const rawBuy = tokenState && (tokenState.buyTaxRate ?? tokenState[12]);
        const rawSell = tokenState && (tokenState.sellTaxRate ?? tokenState[13]);
        const buyTaxRate = Number(rawBuy);
        const sellTaxRate = Number(rawSell);
        if (!Number.isFinite(buyTaxRate) || !Number.isFinite(sellTaxRate)) {
            return {
                allowed: false,
                error: `税率字段缺失/非法（buyTax=${String(rawBuy)} sellTax=${String(rawSell)}），拒绝买入: ${tokenAddress}`,
            };
        }
        if (buyTaxRate > this.maxTaxBps || sellTaxRate > this.maxTaxBps) {
            return {
                allowed: false,
                buyTaxRate,
                sellTaxRate,
                error: `高税代币拒绝买入（buyTax=${buyTaxRate}bps sellTax=${sellTaxRate}bps > 上限 ${this.maxTaxBps}bps）: ${tokenAddress}`,
            };
        }
        return { allowed: true, buyTaxRate, sellTaxRate };
    }

    /** 异步 approve(MaxUint256) 一次性授权（quote 域换算用；allowance 已 Max 跳过——
     *  Max 一次后恒充足，不需要每笔读后按本次额度判断，避免残留部分额度漏补授权） */
    async _approveMaxIfNeeded(contract, tokenAddress, spender, currentAllowance, gasPrice, label) {
        if (currentAllowance >= ethers.MaxUint256) return;
        this.log(`授权 ${label}（MaxUint256 一次授权）: ${tokenAddress.slice(0, 10)}… → ${spender.slice(0, 10)}…`);
        const approveData = contract.interface.encodeFunctionData('approve', [spender, ethers.MaxUint256]);
        const approveGasLimit = await this._resolveGasLimit(
            { to: tokenAddress, data: approveData }, 100000, 500000);
        const approveTx = await this._nonceGuard(
            () => contract.approve(spender, ethers.MaxUint256, { gasLimit: approveGasLimit, gasPrice }),
            'approve');
        await this._awaitApproveReceipt(approveTx, label);
        this.log(`✅ 授权完成（${label}）`);
    }

    /** 带超时的交易回执等待（与 FourMemeDirectTrader._awaitReceipt 同语义：超时不重发防双买） */
    async _awaitReceipt(tx, label) {
        const timeoutMs = this.txWaitTimeoutMs ?? 120000;
        // 2026-12-16 执行提速 P0-3：广播后立即独立快轮询 getTransactionReceipt（默认 120ms），
        // 不依赖 collector 的 WSS tick：
        //   - 成功交易：实测 txSent→确认 p50 833~996ms，其中 46/111 笔被 WSS seen 后的
        //     400ms 轮询量化档拖慢（101~500ms）；直轮询可在节点出回执后 1 个间隔内拿到；
        //   - revert 交易：无成交 tick 永远等不到 WSS seen → 旧路径回退 ethers 4s 轮询，
        //     实测 8.1s 才发现失败；快轮询 ~0.5~1s 即可拿到 status=0 回执。
        // WSS 路径（txSeenSignal，若注入）与 waitForTransaction 原路径保留在同一 race 中；
        // 快轮询超窗返回永续 pending 让位原路径（超时/reset/不重发语义不变）。
        const stop = { stopped: false };
        const fastPath = this._receiptFastPoll(tx.hash, stop);
        const wssPath = this.txSeenSignal ? this._receiptViaWssSeen(tx.hash, timeoutMs) : null;
        let receipt;
        try {
            receipt = await (wssPath
                ? Promise.race([fastPath, wssPath, this.provider.waitForTransaction(tx.hash, 1, timeoutMs)])
                : Promise.race([fastPath, this.provider.waitForTransaction(tx.hash, 1, timeoutMs)]));
        } catch (error) {
            const isTimeout = String(error.message || '').toLowerCase().includes('timeout')
                || error.code === 'TIMEOUT';
            if (!isTimeout) throw error;
            receipt = await this.provider.getTransactionReceipt(tx.hash);
            if (!receipt) {
                // 超时 reset：防 NonceManager 计数与链上状态漂移后连环拒收（B2）
                this.signer.reset();
                throw new Error(
                    `${label}确认超时(${timeoutMs / 1000}s)，txHash=${tx.hash} —— 请人工核查链上终态（已停止等待，未重发防双买）`);
            }
            this.log(`${label} waitForTransaction 超时但回查已上链: ${tx.hash} status=${receipt.status}`, 'warning');
        } finally {
            stop.stopped = true;
        }
        if (receipt.status !== 1) {
            throw new Error(`${label}链上执行失败(reverted): ${tx.hash}`);
        }
        return receipt;
    }

    /**
     * 广播后立即快轮询 getTransactionReceipt（2026-12-16 执行提速 P0-3）：
     * 不依赖 WSS tick，成功/revert 交易都按 120ms 间隔拿真回执；单次查询异常
     * 不判失败（继续轮询，超窗后让位原路径）。stop.stopped 由 _awaitReceipt 在
     * race 落定后置位，停掉残余定时器。
     */
    async _receiptFastPoll(hash, stop = {}) {
        const interval = this.fastReceiptPollMs ?? 120;
        const maxMs = this.fastReceiptPollMaxMs ?? 10000;
        const t0 = Date.now();
        while (!stop.stopped && Date.now() - t0 < maxMs) {
            try {
                const r = await this.provider.getTransactionReceipt(hash);
                if (r) {
                    this.log(`⚡ 快速回执 | 广播→receipt ${Date.now() - t0}ms: ${hash}`, 'info');
                    return r;
                }
            } catch {
                // 单次回执查询异常（LB 瞬时错误）不判失败：继续轮询，超窗后让位原路径
            }
            await new Promise((res) => setTimeout(res, interval));
        }
        return new Promise(() => {});
    }

    /**
     * WSS 快速回执路径（2026-10-15 提速①）：与 FourMemeDirectTrader 同构——seen 后
     * 短间隔轮询拿真回执；拿不到 → 永续 pending 让位 waitForTransaction 原路径。
     */
    async _receiptViaWssSeen(hash, timeoutMs) {
        const seen = await this.txSeenSignal.waitFor(hash, timeoutMs);
        if (!seen) return new Promise(() => {});
        const interval = this.seenReceiptPollMs ?? 150;
        const t0 = Date.now();
        const deadline = t0 + (this.seenReceiptPollMaxMs ?? 10000);
        while (Date.now() < deadline) {
            const r = await this.provider.getTransactionReceipt(hash);
            if (r) {
                this.log(`⚡ WSS 快速回执 | seen→receipt ${Date.now() - t0}ms: ${hash}`, 'info');
                return r;
            }
            await new Promise((res) => setTimeout(res, interval));
        }
        return new Promise(() => {});
    }

    /**
     * 购买代币：BNB → token（swapExactInput payable）
     * options.expectedTokenOut：引擎按信号价推导的预期 token 数（UI 单位）——契约必传
     * （缺失即拒绝，见 preTradeCheck）；options.minOutRatio 默认 0.5
     */
    async buyToken(tokenAddress, amountInWei, options = {}) {
        latencyTrace.markActive(tokenAddress, 'traderBuyStartAt', Date.now());
        if (this.signer && typeof this.signer.setStageHook === 'function') {
            this.signer.setStageHook((stage, at) => {
                if (stage === 'nonceReady') latencyTrace.markActive(tokenAddress, 'nonceReadyAt', at);
                else if (stage === 'signed') latencyTrace.markActive(tokenAddress, 'signedAt', at);
                else if (stage === 'broadcasted') latencyTrace.markActive(tokenAddress, 'broadcastResponseAt', at);
            });
        }
        try {
            tokenAddress = ethers.getAddress(tokenAddress);
            if (typeof amountInWei !== 'bigint') {
                amountInWei = BigInt(amountInWei.toString());
            }

            this.log(`准备通过 Flap Portal 购买: ${tokenAddress} 金额 ${ethers.formatEther(amountInWei)} BNB`);

            // 2026-12-16 执行提速 P0-2：独立读并行（ethers JsonRpcProvider 默认
            // batchMaxCount=100 / batchStallTime=10ms → 并发 eth_call/gasPrice 合成
            // 一个 HTTP JSON-RPC 批量请求；182 实测 3 个并发方法总耗时 17ms vs 串行 3×16ms+）：
            //   decimals 断言 / 报价 / gasPrice / 买入前 token 余额（差额法基准）互不依赖
            const tokenContract = this._erc20Contract(tokenAddress, this.erc20Abi, this.provider);
            const quotePromise = this.quote(tokenAddress, amountInWei, 'buy')
                .then((value) => ({ ok: true, value }), (error) => ({ ok: false, error }));
            const tokenStatePromise = this.portalContract.getTokenV8Safe(tokenAddress)
                .then((value) => ({ ok: true, value }), (error) => ({ ok: false, error }));
            const [, quoteRes, gasPrice, balanceBefore, tokenStateRes] = await Promise.all([
                this._assertDecimals18(tokenAddress),               // B5 decimals 断言（fail-closed）
                quotePromise,                                       // 报价（staticCall；毕业盘/非 BNB 盘 revert = fail-closed）
                this._resolveGasPrice(options.maxGasPrice),         // B4 动态 gasPrice + 竞价抬升
                tokenContract.balanceOf(this.wallet.address),       // 余额差法基准：买入前 token 余额
                tokenStatePromise,                                  // Portal 代币状态：高税拒买（同时供非 BNB quote 路径复用）
            ]);
            latencyTrace.markActive(tokenAddress, 'preludeDoneAt', Date.now());
            if (!tokenStateRes.ok) {
                const reason = tokenStateRes.error && tokenStateRes.error.message
                    ? tokenStateRes.error.message : String(tokenStateRes.error);
                const msg = `税率查询失败（getTokenV8Safe），拒绝买入: ${tokenAddress} ${reason}`;
                this.log(`❌ ${msg}`, 'error');
                return { success: false, preflightReject: true, error: msg, protocol: 'Flap Portal' };
            }
            const taxCheck = this._evaluateBuyTax(tokenAddress, tokenStateRes.value);
            if (!taxCheck.allowed) {
                this.log(`❌ ${taxCheck.error}`, 'error');
                return { success: false, preflightReject: true, error: taxCheck.error, protocol: 'Flap Portal' };
            }
            if (!quoteRes.ok) {
                if (this._isNativeToQuoteSwapNotSupported(quoteRes.error)) {
                    return await this._buyViaNonNativeQuote(tokenAddress, amountInWei, options, {
                        gasPrice, balanceBefore, tokenContract, tokenState: tokenStateRes.value,
                    });
                }
                throw quoteRes.error;
            }
            const quoteOut = quoteRes.value;

            // L1 预成交校验（BURNIE 防线）：expectedTokenOut 契约必传
            const minOutRatio = typeof options.minOutRatio === 'number' ? options.minOutRatio : 0.5;
            const assertRes = assertMinOut({
                expectedOut: options.expectedTokenOut,
                decimals: 18,
                quoteOutRaw: quoteOut,
                minOutRatio,
                context: `flap buyToken ${tokenAddress}`,
            });
            this.log(`[预成交校验通过] ratio=${assertRes.ratio} 报价到手=${assertRes.quoteOutUi}（minOutRatio=${minOutRatio}）`);

            // minOut 锚取 quote 与信号价期望的较低者（2026-10-16 蓝蛙 0x9499…7777 案）：
            // quote staticCall 基于滞后块状态，暴涨盘瞬时偏差可 >5% 滑点容忍——本案
            // quote=551,500（对应价 5.27e-6）而 tx 上块真实可得仅 ~501k，minOut=523,926
            // 卡死 revert 烧 gas；信号价期望（WSS 实时 tick 锚，498,800）更接近上块真实。
            // 取 min=两口径中更悲观的输出估计：平稳盘 expected≈quote 行为不变；暴跌盘
            // quote 更低锚 quote（保护语义不变）；暴涨盘 quote 虚高时锚信号价期望。
            // expectedTokenOut 为 UI 单位，assertMinOut 已保证其存在（契约必传）。
            const expectedOutRaw = (options.expectedTokenOut && options.expectedTokenOut > 0)
                ? BigInt(new Decimal(options.expectedTokenOut).mul(1e18).toFixed(0))
                : null;
            const minOutAnchor = (expectedOutRaw && expectedOutRaw < quoteOut) ? expectedOutRaw : quoteOut;
            if (expectedOutRaw && expectedOutRaw < quoteOut) {
                this.log(`minOut 锚取较低者（quote 滞后块虚高防 revert）: quote=${ethers.formatUnits(quoteOut, 18)} expected=${ethers.formatUnits(expectedOutRaw, 18)}`, 'warning');
            }
            const minOutputAmount = options.slippageTolerance
                ? (minOutAnchor * BigInt(10000 - Math.round(options.slippageTolerance * 100))) / BigInt(10000)
                : (minOutAnchor * BigInt(9900)) / BigInt(10000); // 默认 1% 滑点容忍（fee 已在报价内）

            // B4 动态 gas：链上价≤上限用链上价（gasPrice 已在上方并行批次取得）；
            // gasLimit=估算×1.3 钳 cap（依赖 minOutputAmount，须在报价后串行）
            const buySwapData = this.portalContract.interface.encodeFunctionData('swapExactInput', [
                { inputToken: BNB_ADDRESS, outputToken: tokenAddress, inputAmount: amountInWei, minOutputAmount, permitData: '0x' },
            ]);
            const gasLimit = await this._resolveGasLimit(
                { to: this.flapConfig.portalAddress, data: buySwapData, value: amountInWei },
                options.gasLimit || this.flapConfig.gasLimit,
                this.flapConfig.gasLimitHardCap
            );
            latencyTrace.markActive(tokenAddress, 'estimateDoneAt', Date.now());

            latencyTrace.markActive(tokenAddress, 'signStartAt', Date.now());
            this.log(`执行 swapExactInput: BNB→token value=${ethers.formatEther(amountInWei)} minOut=${ethers.formatUnits(minOutputAmount, 18)}`);
            const tx = await this._nonceGuard(() => this.portalContract.swapExactInput(
                { inputToken: BNB_ADDRESS, outputToken: tokenAddress, inputAmount: amountInWei, minOutputAmount, permitData: '0x' },
                { value: amountInWei, gasLimit, gasPrice },
            ));
            latencyTrace.markActive(tokenAddress, 'broadcastAt', Date.now());
            this.log(`交易已发送，哈希: ${tx.hash}`);

            const receipt = await this._awaitReceipt(tx, '买入');
            latencyTrace.markActive(tokenAddress, 'receiptAt', Date.now());

            // 实得 token（余额差，税后真相；after 读零重读防 RPC 滞后——妹珠案）
            const balanceAfter = await this._settleBalanceRead(
                () => tokenContract.balanceOf(this.wallet.address),
                (after) => after - balanceBefore > 0n,
                `买入 token 余额差 ${tokenAddress.slice(0, 10)}`);
            const actualAmountOut = balanceAfter - balanceBefore;
            this.log(`✅ 购买成功 | 区块 ${receipt.blockNumber} 实得 ${ethers.formatUnits(actualAmountOut, 18)}`);

            // 买入成功后后台预授权（MaxUint256 一次授权）——把首次卖出的 approve 移出
            // 卖出路径（2026-12-15 312fab43：首卖前同步 approve 等回执中位 8.4s）
            this._startPreApprove(tokenAddress, this.flapConfig.portalAddress, { maxGasPrice: options.maxGasPrice });

            return {
                success: true,
                transactionHash: receipt.hash,
                blockNumber: receipt.blockNumber,
                gasUsed: receipt.gasUsed.toString(),
                gasPrice: ethers.formatUnits(receipt.gasPrice || gasPrice, 'gwei'),
                amountIn: ethers.formatEther(amountInWei),
                actualAmountOut: ethers.formatUnits(actualAmountOut, 18),
                expectedAmount: ethers.formatUnits(quoteOut, 18),
                protocol: 'Flap Portal',
                method: 'swapExactInput',
            };
        } catch (error) {
            this.log(`❌ 购买失败: ${error.message}`, 'error');
            return { success: false, error: error.message, protocol: 'Flap Portal' };
        }
    }

    /**
     * 非 BNB quote 且 Portal nativeToQuoteSwap 未启用（LTC quote 等）买入：
     *   PCS V2 Router swapEth→quote → approve quote→Portal → Portal swapExactInput(quote→token)
     * 仅在 quoteExactInput 报 0x6a855977 后进入；状态复核不符/路由无报价即 fail-closed，
     * 发任何 tx 之前先过 L1 预成交校验（用 route 预测 quote 量向 Portal 询价）。
     */
    async _buyViaNonNativeQuote(tokenAddress, amountInWei, options, ctx) {
        const { gasPrice, balanceBefore, tokenContract, tokenState } = ctx;
        if (!this.routerContract) throw new Error('PCS V2 Router 未初始化（prepare 未执行）');
        const state = await this._getTokenQuoteState(tokenAddress, tokenState);
        if (state.quoteToken === BNB_ADDRESS || state.nativeToQuoteSwapEnabled !== false) {
            throw new Error(`NativeToQuoteSwapNotSupported 与 Portal 状态矛盾: quote=${state.quoteToken} nativeToQuoteSwapEnabled=${state.nativeToQuoteSwapEnabled}`);
        }
        const quoteToken = state.quoteToken;
        this.log(`非 BNB 计价盘（${quoteToken}）nativeToQuoteSwap 未启用 → 走 PCS V2 换算: BNB→quote→token`);
        const minOutRatio = typeof options.minOutRatio === 'number' ? options.minOutRatio : 0.5;
        const keepBps = this._keepBps(options);
        const quoteContract = this._erc20Contract(quoteToken, this.erc20Abi, this.signer);
        const quotePath = [this.flapConfig.wbnb, quoteToken];

        // 并行读：quote decimals 断言 / quote 余额基准 / PCS 路由报价 / quote→Portal allowance
        const [, quoteBalanceBefore, routerOutArr, quoteAllowance] = await Promise.all([
            this._assertDecimals18(quoteToken),
            quoteContract.balanceOf(this.wallet.address),
            this.routerContract.getAmountsOut(amountInWei, quotePath),
            quoteContract.allowance(this.wallet.address, this.flapConfig.portalAddress),
        ]);
        const predictedQuoteOut = routerOutArr && routerOutArr[routerOutArr.length - 1];
        if (!predictedQuoteOut || predictedQuoteOut <= 0n) {
            throw new Error(`PCS 路由无有效报价（${quotePath.join('→')}）: ${String(predictedQuoteOut)}`);
        }
        const pcsMinOut = (predictedQuoteOut * keepBps) / 10000n;
        if (pcsMinOut <= 0n) throw new Error('PCS 买入换算 minOut 为 0，拒绝执行');

        // 发 tx 前 L1 校验：用 route 预测 quote 量向 Portal 询 token 报价 vs 信号价期望
        const predictedTokenOut = await this._quoteTokens(quoteToken, tokenAddress, predictedQuoteOut);
        const assertRes = assertMinOut({
            expectedOut: options.expectedTokenOut,
            decimals: 18,
            quoteOutRaw: predictedTokenOut,
            minOutRatio,
            context: `flap buyToken(quote=${quoteToken}) ${tokenAddress}`,
        });
        this.log(`[预成交校验通过] ratio=${assertRes.ratio} 报价到手=${assertRes.quoteOutUi}（minOutRatio=${minOutRatio}，quote 域）`);
        const expectedOutRaw = (options.expectedTokenOut && options.expectedTokenOut > 0)
            ? BigInt(new Decimal(options.expectedTokenOut).mul(1e18).toFixed(0))
            : null;

        // approve quote→Portal（发 PCS 换币之前；拒绝则零 BNB 损失）
        await this._approveMaxIfNeeded(
            quoteContract, quoteToken, this.flapConfig.portalAddress, quoteAllowance, gasPrice, 'quote→Portal');

        // 第 1 步：PCS BNB→quote
        const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);
        const pcsBuyData = this.routerContract.interface.encodeFunctionData(
            'swapExactETHForTokensSupportingFeeOnTransferTokens',
            [pcsMinOut, quotePath, this.wallet.address, deadline]);
        const pcsGasLimit = await this._resolveGasLimit(
            { to: this.flapConfig.pcsRouter, data: pcsBuyData, value: amountInWei }, 300000, 800000);
        this.log(`执行 PCS 换算: BNB→quote value=${ethers.formatEther(amountInWei)} minOut=${ethers.formatUnits(pcsMinOut, 18)}`);
        const tx1 = await this._nonceGuard(() => this.routerContract.swapExactETHForTokensSupportingFeeOnTransferTokens(
            pcsMinOut, quotePath, this.wallet.address, deadline,
            { value: amountInWei, gasLimit: pcsGasLimit, gasPrice },
        ));
        this.log(`换算交易已发送，哈希: ${tx1.hash}`);
        const receipt1 = await this._awaitReceipt(tx1, '买入换算');

        const quoteAfter = await this._settleBalanceRead(
            () => quoteContract.balanceOf(this.wallet.address),
            (after) => after - quoteBalanceBefore > 0n,
            `买入 quote 余额差 ${quoteToken.slice(0, 10)}`);
        const quoteReceived = quoteAfter - quoteBalanceBefore;
        if (quoteReceived <= 0n) {
            throw new Error(`买入换算 quote 到账为 0（tx=${receipt1.hash}）`);
        }

        // 第 2 步：Portal quote→token（用实得 quote 量重新询价并取锚）
        let quoteOutTokens;
        try {
            quoteOutTokens = await this._quoteTokens(quoteToken, tokenAddress, quoteReceived);
            if (!quoteOutTokens || quoteOutTokens <= 0n) {
                throw new Error(`Portal quote→token 报价为 0（quote=${quoteToken}，quoteReceived=${quoteReceived}）`);
            }
        } catch (e) {
            throw new Error(`买入换算第 2 段失败（PCS 已换得 ${ethers.formatUnits(quoteReceived, 18)} ${quoteToken} 留存钱包）: ${e.message}`);
        }
        const minOutAnchor = (expectedOutRaw && expectedOutRaw < quoteOutTokens) ? expectedOutRaw : quoteOutTokens;
        if (expectedOutRaw && expectedOutRaw < quoteOutTokens) {
            this.log(`minOut 锚取较低者（quote 域）: quote=${ethers.formatUnits(quoteOutTokens, 18)} expected=${ethers.formatUnits(expectedOutRaw, 18)}`, 'warning');
        }
        const minOutputAmount = (minOutAnchor * keepBps) / 10000n;
        const portalSwapData = this.portalContract.interface.encodeFunctionData('swapExactInput', [
            { inputToken: quoteToken, outputToken: tokenAddress, inputAmount: quoteReceived, minOutputAmount, permitData: '0x' },
        ]);
        const portalGasLimit = await this._resolveGasLimit(
            { to: this.flapConfig.portalAddress, data: portalSwapData },
            options.gasLimit || this.flapConfig.gasLimit,
            this.flapConfig.gasLimitHardCap
        );
        this.log(`执行 swapExactInput: quote→token input=${ethers.formatUnits(quoteReceived, 18)} minOut=${ethers.formatUnits(minOutputAmount, 18)}`);
        let receipt2;
        try {
            const tx2 = await this._nonceGuard(() => this.portalContract.swapExactInput(
                { inputToken: quoteToken, outputToken: tokenAddress, inputAmount: quoteReceived, minOutputAmount, permitData: '0x' },
                { gasLimit: portalGasLimit, gasPrice },
            ));
            this.log(`交易已发送，哈希: ${tx2.hash}`);
            receipt2 = await this._awaitReceipt(tx2, '买入');
        } catch (e) {
            throw new Error(`买入换算第 2 段失败（PCS 已换得 ${ethers.formatUnits(quoteReceived, 18)} ${quoteToken} 留存钱包）: ${e.message}`);
        }

        const balanceAfter = await this._settleBalanceRead(
            () => tokenContract.balanceOf(this.wallet.address),
            (after) => after - balanceBefore > 0n,
            `买入 token 余额差 ${tokenAddress.slice(0, 10)}`);
        const actualAmountOut = balanceAfter - balanceBefore;
        this.log(`✅ 购买成功（quote 换算）| 区块 ${receipt2.blockNumber} 实得 ${ethers.formatUnits(actualAmountOut, 18)}`);

        this._startPreApprove(tokenAddress, this.flapConfig.portalAddress, { maxGasPrice: options.maxGasPrice });
        const totalGasUsed = (receipt1.gasUsed || 0n) + (receipt2.gasUsed || 0n);
        return {
            success: true,
            transactionHash: receipt2.hash,
            blockNumber: receipt2.blockNumber,
            gasUsed: totalGasUsed.toString(),
            gasPrice: ethers.formatUnits(receipt2.gasPrice || gasPrice, 'gwei'),
            amountIn: ethers.formatEther(amountInWei),
            actualAmountOut: ethers.formatUnits(actualAmountOut, 18),
            expectedAmount: ethers.formatUnits(quoteOutTokens, 18),
            protocol: 'Flap Portal',
            method: 'swapExactInput(PCS quote conversion)',
            quoteToken,
            txHashes: { pcsSwap: receipt1.hash, portalSwap: receipt2.hash },
        };
    }

    /**
     * 卖出代币：token → BNB。
     * options.expectedNativeOut：引擎推导的预期实收 BNB（UI 单位）；提供时启用绝对锚
     * 校验 + 预估失败 fail-closed（与 FourMemeDirectTrader 卖出契约一致）
     */
    async sellToken(tokenAddress, amountOutWei, options = {}) {
        latencyTrace.markActive(tokenAddress, 'traderSellStartAt', Date.now());
        if (this.signer && typeof this.signer.setStageHook === 'function') {
            this.signer.setStageHook((stage, at) => {
                if (stage === 'nonceReady') latencyTrace.markActive(tokenAddress, 'nonceReadyAt', at);
                else if (stage === 'signed') latencyTrace.markActive(tokenAddress, 'signedAt', at);
                else if (stage === 'broadcasted') latencyTrace.markActive(tokenAddress, 'broadcastResponseAt', at);
            });
        }
        try {
            tokenAddress = ethers.getAddress(tokenAddress);
            if (typeof amountOutWei !== 'bigint') {
                amountOutWei = BigInt(amountOutWei.toString());
            }

            this.log(`准备通过 Flap Portal 卖出: ${tokenAddress} 数量 ${ethers.formatUnits(amountOutWei, 18)}`);

            // B2：runner=NonceManager signer（approve 走签名发单）
            const tokenContract = this._erc20Contract(tokenAddress, this.erc20Abi, this.signer);

            // 2026-12-16 执行提速 P0-2：独立读并行
            //   decimals 断言 / 链上余额（钳制原料）/ gasPrice 互不依赖 → 单 HTTP 批量
            const [, tokenBalance, gasPrice] = await Promise.all([
                this._assertDecimals18(tokenAddress),               // B5 decimals 断言（fail-closed）
                tokenContract.balanceOf(this.wallet.address),       // 余额钳制原料（税币可卖量=余额）
                this._resolveGasPrice(options.maxGasPrice),         // B4 动态 gasPrice（allowance 之后亦须用）
            ]);
            latencyTrace.markActive(tokenAddress, 'preludeDoneAt', Date.now());
            if (amountOutWei > tokenBalance) {
                this.log(`⚠️ 卖出数量超过余额，钳制为余额 | 请求 ${ethers.formatUnits(amountOutWei, 18)} 余额 ${ethers.formatUnits(tokenBalance, 18)}`, 'warning');
                amountOutWei = tokenBalance;
            }
            if (amountOutWei <= 0n) {
                throw new Error('卖出数量钳制后为 0（链上无余额）');
            }

            // 买入后预授权在途则先等它落链（join 不重发；内部已 catch 不抛）——
            // 正常持仓期间预授权已完成（Map 已清、allowance 已 Max）零等待
            const approveKey = `${tokenAddress.toLowerCase()}|${this.flapConfig.portalAddress.toLowerCase()}`;
            const inflightApprove = this._approveInFlight.get(approveKey);
            if (inflightApprove) await inflightApprove;

            // approve（大额一次授权，与 four.meme 同口径；2026-10-15 GROK 案：旧精确额度=卖出即耗光，
            // 每笔卖出重发 approve+等回执 3.5-8s，改 MaxUint256 首卖一笔此后恒充足；
            // 2026-12-15 312fab43 案：回执等待走 _awaitApproveReceipt 快轮询，不再等 ethers 4s 轮询）
            const currentAllowance = await tokenContract.allowance(this.wallet.address, this.flapConfig.portalAddress);
            latencyTrace.markActive(tokenAddress, 'allowanceDoneAt', Date.now());
            if (currentAllowance < amountOutWei) {
                this.log('授权 Portal 使用代币（MaxUint256 一次授权）...');
                // 显式 gas（FastLegacyNonceManager 要求，不隐式补查；gasPrice 已并行取得）
                const approveData = tokenContract.interface.encodeFunctionData(
                    'approve', [this.flapConfig.portalAddress, ethers.MaxUint256]);
                const approveGasLimit = await this._resolveGasLimit(
                    { to: tokenAddress, data: approveData }, 100000, 500000);
                const approveTx = await this._nonceGuard(
                    () => tokenContract.approve(this.flapConfig.portalAddress, ethers.MaxUint256, { gasLimit: approveGasLimit, gasPrice }),
                    'approve');
                await this._awaitApproveReceipt(approveTx, 'approve');
                this.log('✅ 授权完成');
            }

            // 报价 + L1 绝对锚（expectedNativeOut 提供时）；BNB 余额基准（余额差法）与报价并行
            const hasExpectedAnchor = options.expectedNativeOut !== undefined && options.expectedNativeOut !== null;
            let quoteOut;
            let bnbBefore;
            {
                const [qRes, bnb] = await Promise.all([
                    this.quote(tokenAddress, amountOutWei, 'sell').then(
                        (v) => ({ ok: true, v }),
                        (e) => ({ ok: false, e })),
                    this.provider.getBalance(this.wallet.address),
                ]);
                bnbBefore = bnb;
                if (qRes.ok) {
                    quoteOut = qRes.v;
                } else {
                    const error = qRes.e;
                    if (this._isNativeToQuoteSwapNotSupported(error)) {
                        return await this._sellViaNonNativeQuote(tokenAddress, amountOutWei, options, { gasPrice });
                    }
                    if (hasExpectedAnchor) {
                        this.log(`❌ quoteExactInput 失败且引擎提供了预期锚，fail-closed 拒绝卖出: ${error.message}`, 'error');
                        throw new Error(`quoteExactInput 失败（fail-closed 拒绝裸奔卖出）: ${error.message}`);
                    }
                    this.log(`预估失败（无预期锚，独立工具路径继续）: ${error.message}`, 'warning');
                }
            }

            if (hasExpectedAnchor && quoteOut !== undefined && quoteOut > 0n) {
                const minOutRatio = typeof options.minOutRatio === 'number' ? options.minOutRatio : 0.5;
                const assertRes = assertMinOut({
                    expectedOut: options.expectedNativeOut,
                    decimals: 18,
                    quoteOutRaw: quoteOut,
                    minOutRatio,
                    context: `flap sellToken ${tokenAddress}`,
                });
                this.log(`[预成交校验通过] ratio=${assertRes.ratio} 报价净得=${assertRes.quoteOutUi} BNB（minOutRatio=${minOutRatio}）`);
            }

            const minOutputAmount = (quoteOut && quoteOut > 0n)
                ? (options.slippageTolerance
                    ? (quoteOut * BigInt(10000 - Math.round(options.slippageTolerance * 100))) / BigInt(10000)
                    : (quoteOut * BigInt(9900)) / BigInt(10000))
                : 1n; // 无报价（预估失败且无锚）：最小非零值，合约语义 minOutput>0

            // B4 动态 gas（approve 完成后估算——allowance 就绪才能估准；gasPrice 已并行取得）
            const sellSwapData = this.portalContract.interface.encodeFunctionData('swapExactInput', [
                { inputToken: tokenAddress, outputToken: BNB_ADDRESS, inputAmount: amountOutWei, minOutputAmount, permitData: '0x' },
            ]);
            const gasLimit = await this._resolveGasLimit(
                { to: this.flapConfig.portalAddress, data: sellSwapData },
                options.gasLimit || this.flapConfig.gasLimit,
                this.flapConfig.gasLimitHardCap
            );
            latencyTrace.markActive(tokenAddress, 'estimateDoneAt', Date.now());

            latencyTrace.markActive(tokenAddress, 'signStartAt', Date.now());
            this.log(`执行 swapExactInput: token→BNB amount=${ethers.formatUnits(amountOutWei, 18)} minOut=${ethers.formatEther(minOutputAmount)}`);
            const tx = await this._nonceGuard(() => this.portalContract.swapExactInput(
                { inputToken: tokenAddress, outputToken: BNB_ADDRESS, inputAmount: amountOutWei, minOutputAmount, permitData: '0x' },
                { gasLimit, gasPrice },
            ));
            latencyTrace.markActive(tokenAddress, 'broadcastAt', Date.now());
            this.log(`交易已发送，哈希: ${tx.hash}`);

            const receipt = await this._awaitReceipt(tx, '卖出');
            latencyTrace.markActive(tokenAddress, 'receiptAt', Date.now());

            // 实收 BNB（余额差 + gas 补偿——交易费也出自钱包；after 读零重读防 RPC 滞后）
            const gasCost = (receipt.gasUsed || 0n) * (receipt.gasPrice || gasPrice);
            // 谓词必须 after > bnbBefore：滞后读回 before 时 diff=0、+gasCost 恒正会把
            // 「读零」误判有效 → 实收记成纯 gas（2026-10-25 v36 三笔事故：BUDDY 真实
            // 0.002564 记 0.0000269、传奇之路 0.003099 记 0.0000181、BNB传奇 0.000989
            // 记 0.0000315——记错值恰=本笔 gas）。after>before ⇔ 实收>gas，正常卖出
            // （minOut 保护）恒成立；不成立=粉尘形状，重读后原样保留走引擎估算兜底
            const bnbAfter = await this._settleBalanceRead(
                () => this.provider.getBalance(this.wallet.address),
                (after) => after > bnbBefore,
                `卖出 BNB 余额差 ${tokenAddress.slice(0, 10)}`);
            const actualBnbReceived = bnbAfter - bnbBefore + gasCost;
            this.log(`✅ 卖出成功 | 区块 ${receipt.blockNumber} 实收 ${ethers.formatEther(actualBnbReceived)} BNB`);

            return {
                success: true,
                transactionHash: receipt.hash,
                blockNumber: receipt.blockNumber,
                gasUsed: receipt.gasUsed.toString(),
                gasPrice: ethers.formatUnits(receipt.gasPrice || gasPrice, 'gwei'),
                amountOut: ethers.formatUnits(amountOutWei, 18),
                actualReceived: ethers.formatEther(actualBnbReceived),
                protocol: 'Flap Portal',
                method: 'swapExactInput',
            };
        } catch (error) {
            this.log(`❌ 卖出失败: ${error.message}`, 'error');
            return { success: false, error: error.message, protocol: 'Flap Portal' };
        }
    }

    /**
     * 非 BNB quote 且 Portal nativeToQuoteSwap 未启用（LTC quote 等）卖出：
     *   Portal swapExactInput(token→quote) → approve quote→PCS Router
     *   → PCS V2 Router swapExactTokensForETHSupportingFeeOnTransferTokens(quote→BNB)
     * L1 锚校验用 PCS getAmountsOut(quoteOut→BNB) 折成 BNB 域与 expectedNativeOut 对比；
     * 实收 BNB = 全钱包余额差 + 两笔 swap gas 补偿（approve 在 bnbBefore 采样之前完成）。
     */
    async _sellViaNonNativeQuote(tokenAddress, amountOutWei, options, ctx) {
        const { gasPrice } = ctx;
        if (!this.routerContract) throw new Error('PCS V2 Router 未初始化（prepare 未执行）');
        const state = await this._getTokenQuoteState(tokenAddress);
        if (state.quoteToken === BNB_ADDRESS || state.nativeToQuoteSwapEnabled !== false) {
            throw new Error(`NativeToQuoteSwapNotSupported 与 Portal 状态矛盾: quote=${state.quoteToken} nativeToQuoteSwapEnabled=${state.nativeToQuoteSwapEnabled}`);
        }
        const quoteToken = state.quoteToken;
        this.log(`非 BNB 计价盘（${quoteToken}）nativeToQuoteSwap 未启用 → 走 quote 域卖出 + PCS 换算: token→quote→BNB`);
        const keepBps = this._keepBps(options);
        const hasExpectedAnchor = options.expectedNativeOut !== undefined && options.expectedNativeOut !== null;

        // Portal token→quote 报价（发 tx 前 fail-closed：毕业/无流动性等直接拒）
        const quoteOutQuote = await this._quoteTokens(tokenAddress, quoteToken, amountOutWei);
        if (!quoteOutQuote || quoteOutQuote <= 0n) {
            throw new Error(`Portal token→quote 报价为 0（quote=${quoteToken}）`);
        }
        const quoteContract = this._erc20Contract(quoteToken, this.erc20Abi, this.signer);
        const quotePath = [quoteToken, this.flapConfig.wbnb];
        const [, quoteBalanceBefore, quoteRouterAllowance, routerOutArr] = await Promise.all([
            this._assertDecimals18(quoteToken),
            quoteContract.balanceOf(this.wallet.address),
            quoteContract.allowance(this.wallet.address, this.flapConfig.pcsRouter),
            this.routerContract.getAmountsOut(quoteOutQuote, quotePath),
        ]);
        const bnbOutEst = routerOutArr && routerOutArr[routerOutArr.length - 1];
        if (!bnbOutEst || bnbOutEst <= 0n) {
            throw new Error(`PCS 路由无有效报价（${quotePath.join('→')}）: ${String(bnbOutEst)}`);
        }
        if (hasExpectedAnchor) {
            const minOutRatio = typeof options.minOutRatio === 'number' ? options.minOutRatio : 0.5;
            const assertRes = assertMinOut({
                expectedOut: options.expectedNativeOut,
                decimals: 18,
                quoteOutRaw: bnbOutEst,
                minOutRatio,
                context: `flap sellToken(quote=${quoteToken}) ${tokenAddress}`,
            });
            this.log(`[预成交校验通过] ratio=${assertRes.ratio} 报价净得=${assertRes.quoteOutUi} BNB（quote 域换算，minOutRatio=${minOutRatio}）`);
        }

        // approve quote→PCS Router（放在 bnbBefore 采样前，其 gas 不进实收差）
        await this._approveMaxIfNeeded(
            quoteContract, quoteToken, this.flapConfig.pcsRouter, quoteRouterAllowance, gasPrice, 'quote→PCS');

        const bnbBefore = await this.provider.getBalance(this.wallet.address);

        // 第 1 步：Portal token→quote
        const minOutputQuote = (quoteOutQuote * keepBps) / 10000n;
        if (minOutputQuote <= 0n) throw new Error('Portal token→quote minOut 为 0，拒绝执行');
        const sellSwapData = this.portalContract.interface.encodeFunctionData('swapExactInput', [
            { inputToken: tokenAddress, outputToken: quoteToken, inputAmount: amountOutWei, minOutputAmount: minOutputQuote, permitData: '0x' },
        ]);
        const portalGasLimit = await this._resolveGasLimit(
            { to: this.flapConfig.portalAddress, data: sellSwapData },
            options.gasLimit || this.flapConfig.gasLimit,
            this.flapConfig.gasLimitHardCap
        );
        this.log(`执行 swapExactInput: token→quote amount=${ethers.formatUnits(amountOutWei, 18)} minOut=${ethers.formatUnits(minOutputQuote, 18)}`);
        const tx1 = await this._nonceGuard(() => this.portalContract.swapExactInput(
            { inputToken: tokenAddress, outputToken: quoteToken, inputAmount: amountOutWei, minOutputAmount: minOutputQuote, permitData: '0x' },
            { gasLimit: portalGasLimit, gasPrice },
        ));
        this.log(`交易已发送，哈希: ${tx1.hash}`);
        const receipt1 = await this._awaitReceipt(tx1, '卖出');

        const quoteAfter = await this._settleBalanceRead(
            () => quoteContract.balanceOf(this.wallet.address),
            (after) => after > quoteBalanceBefore,
            `卖出 quote 余额差 ${quoteToken.slice(0, 10)}`);
        const quoteReceived = quoteAfter - quoteBalanceBefore;
        if (quoteReceived <= 0n) {
            throw new Error(`卖出换算 quote 到账为 0（tx=${receipt1.hash}）`);
        }

        // 第 2 步：PCS quote→BNB（用实得 quote 量重新报价取 minOut）
        let receipt2;
        try {
            const routerOutSell = await this.routerContract.getAmountsOut(quoteReceived, quotePath);
            const bnbMinOut = routerOutSell && routerOutSell[routerOutSell.length - 1];
            if (!bnbMinOut || bnbMinOut <= 0n) {
                throw new Error(`PCS 路由无有效报价（${quotePath.join('→')}，quoteReceived=${quoteReceived}）`);
            }
            const minOutBnb = (bnbMinOut * keepBps) / 10000n;
            if (minOutBnb <= 0n) throw new Error('PCS 卖出换算 minOut 为 0，拒绝执行');
            const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);
            const pcsSellData = this.routerContract.interface.encodeFunctionData(
                'swapExactTokensForETHSupportingFeeOnTransferTokens',
                [quoteReceived, minOutBnb, quotePath, this.wallet.address, deadline]);
            const pcsGasLimit = await this._resolveGasLimit(
                { to: this.flapConfig.pcsRouter, data: pcsSellData }, 300000, 800000);
            this.log(`执行 PCS 换算: quote→BNB amount=${ethers.formatUnits(quoteReceived, 18)} minOut=${ethers.formatUnits(minOutBnb, 18)}`);
            const tx2 = await this._nonceGuard(() => this.routerContract.swapExactTokensForETHSupportingFeeOnTransferTokens(
                quoteReceived, minOutBnb, quotePath, this.wallet.address, deadline,
                { gasLimit: pcsGasLimit, gasPrice },
            ));
            this.log(`换算交易已发送，哈希: ${tx2.hash}`);
            receipt2 = await this._awaitReceipt(tx2, '卖出换算');
        } catch (e) {
            throw new Error(`卖出换算第 2 段失败（Portal 已卖出，钱包留存 ${ethers.formatUnits(quoteReceived, 18)} ${quoteToken} 未换回 BNB）: ${e.message}`);
        }

        const gasCost1 = (receipt1.gasUsed || 0n) * (receipt1.gasPrice || gasPrice);
        const gasCost2 = (receipt2.gasUsed || 0n) * (receipt2.gasPrice || gasPrice);
        const totalGasWei = gasCost1 + gasCost2;
        const bnbAfter = await this._settleBalanceRead(
            () => this.provider.getBalance(this.wallet.address),
            (after) => after > bnbBefore,
            `卖出 BNB 余额差 ${tokenAddress.slice(0, 10)}`);
        const actualBnbReceived = bnbAfter - bnbBefore + totalGasWei;
        this.log(`✅ 卖出成功（quote 换算）| 区块 ${receipt2.blockNumber} 实收 ${ethers.formatEther(actualBnbReceived)} BNB`);

        const totalGasUsed = (receipt1.gasUsed || 0n) + (receipt2.gasUsed || 0n);
        return {
            success: true,
            transactionHash: receipt2.hash,
            blockNumber: receipt2.blockNumber,
            gasUsed: totalGasUsed.toString(),
            gasPrice: ethers.formatUnits(receipt2.gasPrice || gasPrice, 'gwei'),
            amountOut: ethers.formatUnits(amountOutWei, 18),
            actualReceived: ethers.formatEther(actualBnbReceived),
            protocol: 'Flap Portal',
            method: 'swapExactInput(PCS quote conversion)',
            quoteToken,
            txHashes: { portalSell: receipt1.hash, pcsSwap: receipt2.hash },
        };
    }

    /** 流动性检查：quoteExactInput 可得即有内盘流动性（毕业盘/未初始化盘 revert） */
    async checkLiquidity(tokenAddress, amountIn, forEstimate = false) {
        try {
            const amountInWei = typeof amountIn === 'bigint' ? amountIn : ethers.parseEther(amountIn.toString());
            const quoteOut = await this.quote(tokenAddress, amountInWei, 'buy');
            return {
                hasLiquidity: quoteOut > 0n,
                message: 'Flap Portal 内盘报价可用',
                estimatedAmountOut: ethers.formatUnits(quoteOut, 18),
            };
        } catch (error) {
            return { hasLiquidity: false, message: `Flap Portal 报价失败（毕业盘或不可交易）: ${error.message}` };
        }
    }

    /** 代币价格（BNB/token 口径，quote 1 BNB 反推；兼容 ITrader 接口） */
    async getTokenPrice(tokenAddress) {
        const quoteOut = await this.quote(tokenAddress, ethers.parseEther('1'), 'buy');
        if (quoteOut <= 0n) return '0';
        // price = 1 / amountOut（BNB per token）
        return ethers.formatEther(ethers.parseEther('1') / quoteOut);
    }

    getInfo() {
        return {
            name: this.config.name || 'Flap Portal',
            type: 'flap-portal',
            platform: 'flap',
            chain: 'bsc',
            portalAddress: this.flapConfig.portalAddress,
            description: this.config.description || 'Flap.sh Portal 内盘直连交易器（swapExactInput）',
        };
    }
}

module.exports = FlapPortalTrader;
