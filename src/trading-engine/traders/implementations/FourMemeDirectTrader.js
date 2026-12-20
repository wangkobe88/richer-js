/**
 * FourMeme 平台交易器
 * 基于 0x0240f3d2 方法签名的直接购买实现
 */

const { ethers } = require('ethers');
const BaseTrader = require('../core/BaseTrader');
const { assertMinOut } = require('../core/preTradeCheck');
const latencyTrace = require('../../core/latency-trace');

class FourMemeDirectTrader extends BaseTrader {
    constructor(config = {}) {
        super({
            name: 'FourMeme TokenManager2',
            type: 'fourmeme-tm2',
            description: 'FourMeme TokenManager2 V2 - 支持通过 BNB 购买和卖出代币',
            riskLevel: 3, // 高风险
            ...config
        });

        // FourMeme 平台配置
        this.fourMemeConfig = {
            // TokenManager1 (V1) 合约地址 - 2024年9月5日之前创建的代币
            v1PlatformAddress: '0xEC4549caDcE5DA21Df6E6422d448034B5233bFbC',
            // TokenManager2 (V2) 合约地址 - 2024年9月5日之后创建的代币
            v2PlatformAddress: '0x5c952063c7fc8610FFDB798152D69F0B9550762b',
            // TokenManagerHelper3 (V3) 合约地址 - 用于查询代币信息
            helperAddress: '0xF251F83e40a78868FcfA3FA4599Dad6494E46034',
            wbnbAddress: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
            // 方法签名
            v1PurchaseMethodId: '0x0240f3d2', // purchase 方法签名 (V1)
            v2PurchaseMethodId: '0x0da74935', // buyToken 方法签名 (V2)
            // Gas 配置
            gasLimit: 600000, // LAT-12 固定档（跳过 estimateGas；TM2 buy/sell 需 ~200~350k，留余量）
            gasLimitHardCap: 900000, // gasLimit 上限（estimate 回滚模式下钳制）
            gasPrice: ethers.parseUnits('10', 'gwei') // 根据实际交易记录调整
        };

        // 当前使用的平台地址（将通过查询确定）
        this.currentPlatformAddress = null;
        this.currentVersion = null;

        // TokenManager1 (V1) 官方 ABI (从 fourmeme_files/TokenManager.lite.abi)
        this.v1PlatformAbi = [
            // 购买函数 (V1)
            'function purchaseToken(address token, uint256 amount, uint256 maxFunds) external payable',
            'function purchaseToken(uint256 origin, address token, address to, uint256 amount, uint256 maxFunds) external payable',
            'function purchaseToken(uint256 origin, address token, uint256 amount, uint256 maxFunds) external payable',
            'function purchaseTokenAMAP(address token, uint256 funds, uint256 minAmount) external payable',
            'function purchaseTokenAMAP(uint256 origin, address token, uint256 funds, uint256 minAmount) external payable',
            'function purchaseTokenAMAP(uint256 origin, address token, address to, uint256 funds, uint256 minAmount) external payable',
            // 卖出函数 (V1)
            'function saleToken(address token, uint256 amount) external',
            'function saleToken(uint256 origin, address token, uint256 amount) external',
            // 查询函数
            'function lastPrice(address tokenAddress) view returns (uint256)',
            'function _tokenInfos(address) view returns (bool initialized, uint256 launchTime, uint256 K, uint256 T, uint256 offers, uint256 ethers, bool tradeEnable, bool liquidityAdded, bool tradingHalt)',
            // 状态查询
            'function _tradingHalt() view returns (bool)',
            'function _minTradeFee() view returns (uint256)',
            'function _tradeFeeRate() view returns (uint256)',
            // 常量
            'function STATUS_COMPLETED() view returns (uint256)',
            'function STATUS_TRADING() view returns (uint256)',
            'function STATUS_HALT() view returns (uint256)',
            'function STATUS_ADDING_LIQUIDITY() view returns (uint256)'
        ];

        // TokenManager2 官方 ABI (从 fourmeme_files/TokenManager2.lite.abi)
        this.v2PlatformAbi = [
            // 购买函数
            'function buyToken(address token, uint256 amount, uint256 maxFunds) external payable',
            'function buyToken(address token, address to, uint256 amount, uint256 maxFunds) external payable',
            'function buyToken(uint256 origin, address token, address to, uint256 amount, uint256 maxFunds) external payable',
            'function buyTokenAMAP(address token, uint256 funds, uint256 minAmount) external payable',
            'function buyTokenAMAP(address token, address to, uint256 funds, uint256 minAmount) external payable',
            'function buyTokenAMAP(uint256 origin, address token, uint256 funds, uint256 minAmount) external payable',
            // 卖出函数 - 按照使用顺序排列，避免函数签名冲突
            // 4参数版本 (0x0da74935) - 优先使用
            'function sellToken(uint256 origin, address token, uint256 amount, uint256 minFunds) external',
            // 2参数版本
            'function sellToken(address token, uint256 amount) external',
            // 3参数版本
            'function sellToken(address token, uint256 amount, uint256 minFunds) external',
            // 6参数版本 (0x06e7b98f)
            'function sellToken(uint256 origin, address token, uint256 amount, uint256 minFunds, uint256 feeRate, address feeRecipient) external',
            // 7参数版本
            'function sellToken(uint256 origin, address token, address from, uint256 amount, uint256 minFunds, uint256 feeRate, address feeRecipient) external',
            // 查询函数 (移除 struct 语法，因为这些函数在 ethers.js 中需要不同的处理)
            // 'function calcBuyAmount(struct TokenManager3.TokenInfo ti, uint256 funds) pure returns (uint256)',
            // 'function calcBuyCost(struct TokenManager3.TokenInfo ti, uint256 amount) pure returns (uint256)',
            // 'function calcSellCost(struct TokenManager3.TokenInfo ti, uint256 amount) pure returns (uint256)',
            'function calcInitialPrice(uint256 maxRaising, uint256 totalSupply, uint256 offers, uint256 reserves) pure returns (uint256)',
            'function lastPrice(address tokenAddress) view returns (uint256)',
            // 状态查询
            'function _tokenInfos(address) view returns (address base, address quote, uint256 template, uint256 totalSupply, uint256 maxOffers, uint256 maxRaising, uint256 launchTime, uint256 offers, uint256 funds, uint256 lastPrice, uint256 K, uint256 T, uint256 status)',
            'function _tradingFeeRate() view returns (uint256)',
            'function _minTradeFee() view returns (uint256)',
            // 常量
            'function STATUS_COMPLETED() view returns (uint256)',
            'function STATUS_TRADING() view returns (uint256)',
            'function STATUS_HALT() view returns (uint256)',
            'function STATUS_ADDING_LIQUIDITY() view returns (uint256)'
        ];

        // TokenManagerHelper3 ABI (从 fourmeme_files/TokenManagerHelper3.abi)
        this.helperAbi = [
            // 代币信息查询
            'function getTokenInfo(address token) view returns (uint256 version, address tokenManager, address quote, uint256 lastPrice, uint256 tradingFeeRate, uint256 minTradingFee, uint256 launchTime, uint256 offers, uint256 maxOffers, uint256 funds, uint256 maxFunds, bool liquidityAdded)',
            // 交易预估
            'function tryBuy(address token, uint256 amount, uint256 funds) view returns (address tokenManager, address quote, uint256 estimatedAmount, uint256 estimatedCost, uint256 estimatedFee, uint256 amountMsgValue, uint256 amountApproval, uint256 amountFunds)',
            'function trySell(address token, uint256 amount) view returns (address tokenManager, address quote, uint256 funds, uint256 fee)',
            // 交易计算
            'function calcTokenIn(address token, uint256 amountEth) returns (uint256)',
            'function calcTokenOut(address token, uint256 amountEth) returns (uint256)',
            'function calcEthIn(address token, uint256 amount) returns (uint256)',
            'function calcEthOut(address token, uint256 amount) returns (uint256)',
            // 特殊交易 (仅适用于 ERC20/ERC20 交易对)
            'function buyWithEth(uint256 origin, address token, address to, uint256 funds, uint256 minAmount) payable',
            'function sellForEth(uint256 origin, address token, uint256 amount, uint256 minFunds, uint256 feeRate, address feeRecipient) external',
            'function sellForEth(uint256 origin, address token, address from, uint256 amount, uint256 minFunds, uint256 feeRate, address feeRecipient) external',
            'function sellForEth(uint256 origin, address token, address from, address to, uint256 amount, uint256 minFunds) external',
            // Pancake 相关
            'function getPancakePair(address token) view returns (address)',
            // 常量
            'function WETH() view returns (address)',
            'function PANCAKE_FACTORY() view returns (address)',
            'function PANCAKE_V3_FACTORY() view returns (address)',
            'function TOKEN_MANAGER() view returns (address)',
            'function TOKEN_MANAGER_2() view returns (address)',
            'function TOKEN_SWAP() view returns (address)',
            'function WHITE_LIST() view returns (address)',
            'function DEFAULT_ADMIN_ROLE() view returns (bytes32)'
        ];

        // ERC20 ABI（用于代币操作）
        this.erc20Abi = [
            'function balanceOf(address) view returns (uint256)',
            'function transfer(address to, uint256 amount) returns (bool)',
            'function approve(address spender, uint256 amount) returns (bool)',
            'function name() view returns (string)',
            'function symbol() view returns (string)',
            'function decimals() view returns (uint8)',
            'function totalSupply() view returns (uint256)'
        ];
    }

    /**
     * 日志输出方法
     * 如果外部设置了 logger，使用外部 logger；否则使用 console.log
     */
    log(message, type = 'info') {
        const timestamp = new Date().toLocaleTimeString();
        const prefix = type === 'error' ? '❌' : type === 'success' ? '✅' : type === 'warning' ? '⚠️' : 'ℹ️';

        if (this.logger) {
            // 使用外部设置的 logger（FourMemeWssTradingEngine live 模式的 logger）
            try {
                const logMethod = type === 'error' ? 'error' : type === 'success' ? 'info' : type === 'warning' ? 'warn' : 'info';
                // 三参标准形状（experimentId, module, message）：单参形状会落 Logger 默认
                // experimentId 的文件（experiment-main-*.log），实验现场与引擎行割裂
                this.logger[logMethod](this._logExperimentId || 'trader', 'FourMemeDirectTrader', message);
            } catch (logError) {
                // 如果 logger 调用失败，回退到 console
                console.log(`[${timestamp}] ${prefix} [FourMemeDirectTrader] ${message}`);
            }
        } else {
            // 回退到 console.log
            console.log(`[${timestamp}] ${prefix} ${message}`);
        }
    }

    /**
     * 设置外部 logger
     * @param {Object} logger - 外部 logger 对象
     * @param {string|null} experimentId - 实验ID（日志归属实验文件）
     */
    setLogger(logger, experimentId = null) {
        this.logger = logger;
        this._logExperimentId = experimentId;
    }

    /**
     * 带超时的交易回执等待（live 加固，迁自 rich-js 防御层）
     *
     * 原 tx.wait() 无超时——pending 卡住（RPC 丢回执/gas 过低长期 pending）会永久
     * 挂起 tick 处理链。语义：
     *   - 确认成功 → 返回回执摘要（含 blockNumber/gasUsed）
     *   - reverted → throw（交易终态失败）
     *   - 超时 → 回查一次链上终态，仍未上链则 throw（错误消息带 txHash），
     *     绝不自动重发（防双买）；后续处置交引擎告警 + _syncHoldings 对账
     *
     * @param {Object} tx - ethers 已发送的交易（有 hash 字段）
     * @param {string} label - 日志/错误消息上下文
     * @returns {Promise<{hash, blockNumber, gasUsed, gasPrice}>}
     */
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
            // 超时回查：receipt 可能刚好已上链（waitForTransaction 的轮询间隙）
            receipt = await this.provider.getTransactionReceipt(tx.hash);
            if (!receipt) {
                // 超时交易可能已发出也可能未发出：reset 让后续发单从链上重取 nonce，
                // 防 NonceManager 内部计数与链上状态漂移后连环拒收（B2）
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
     * WSS 快速回执路径（2026-10-15 提速①）：collector 已见该 tx 的成交 tick（tx_hash
     * 匹配）后，短间隔轮询 getTransactionReceipt 拿**真回执**（绝不用「WSS 见过」冒充
     * ——revert tx 无事件 log 永不进此路径）。任一环节拿不到 → 返回永续 pending 的
     * Promise 让位 Promise.race 另一侧的 waitForTransaction 原路径（绝不 reject，
     * 不抢跑原超时语义：超时回查/reset/throw 由 _awaitReceipt 原逻辑统一处理）。
     */
    async _receiptViaWssSeen(hash, timeoutMs) {
        const seen = await this.txSeenSignal.waitFor(hash, timeoutMs);
        if (!seen) return new Promise(() => {});  // timeoutMs 内 WSS 未见（approve/PCS 卖出/订阅静默丢失）→ 让位
        const interval = this.seenReceiptPollMs ?? 150;     // 单测缩时用实例字段（不进 config）
        const t0 = Date.now();
        const deadline = t0 + (this.seenReceiptPollMaxMs ?? 10000);  // WSS 已见成交 log ⇒ 链上必有 receipt；此窗纯等 RPC 索引
        while (Date.now() < deadline) {
            const r = await this.provider.getTransactionReceipt(hash);
            if (r) {
                this.log(`⚡ WSS 快速回执 | seen→receipt ${Date.now() - t0}ms: ${hash}`, 'info');
                return r;
            }
            await new Promise((res) => setTimeout(res, interval));
        }
        return new Promise(() => {});             // RPC 索引滞后超窗 → 让位原路径
    }

    /**
     * 验证交易器配置
     */
    async validate() {
        try {
            if (!this.config.network?.rpcUrl) {
                throw new Error('网络 RPC URL 未配置');
            }

            // 测试网络连接
            const provider = new ethers.JsonRpcProvider(this.config.network.rpcUrl);
            const network = await provider.getNetwork();

            if (Number(network.chainId) !== 56) {
                throw new Error(`网络不匹配，期望 BSC (56)，实际 (${network.chainId})`);
            }

            return { valid: true, network: network.name };
        } catch (error) {
            return { valid: false, error: error.message };
        }
    }

    /**
     * 准备交易器
     */
    async prepare(wallet) {
        try {
            this.provider = wallet.provider || new ethers.JsonRpcProvider(this.config.network.rpcUrl);
            this.wallet = wallet;

            // 创建 TokenManagerHelper3 合约实例（用于查询代币信息）
            this.helperContract = new ethers.Contract(
                this.fourMemeConfig.helperAddress,
                this.helperAbi,
                this.provider
            );

            // 验证 helper 合约是否存在
            const helperCode = await this.provider.getCode(this.fourMemeConfig.helperAddress);
            if (helperCode === '0x') {
                throw new Error(`FourMeme TokenManagerHelper3 合约不存在于地址: ${this.fourMemeConfig.helperAddress}`);
            }

            // 验证两个平台合约是否存在
            const [v1Code, v2Code] = await Promise.all([
                this.provider.getCode(this.fourMemeConfig.v1PlatformAddress),
                this.provider.getCode(this.fourMemeConfig.v2PlatformAddress)
            ]);

            if (v1Code === '0x') {
                this.log(`⚠️ FourMeme TokenManager1 合约不存在: ${this.fourMemeConfig.v1PlatformAddress}`, 'warning');
            }

            if (v2Code === '0x') {
                this.log(`⚠️ FourMeme TokenManager2 合约不存在: ${this.fourMemeConfig.v2PlatformAddress}`, 'warning');
            }

            this.log('✅ FourMeme 合约连接成功');
            this.log(`   TokenManagerHelper3: ${this.fourMemeConfig.helperAddress}`);
            this.log(`   TokenManager1: ${this.fourMemeConfig.v1PlatformAddress}`);
            this.log(`   TokenManager2: ${this.fourMemeConfig.v2PlatformAddress}`);

            return { success: true, message: 'FourMeme Direct Trader 准备完成' };
        } catch (error) {
            return { success: false, error: error.message };
        }
    }

    /**
     * 设置钱包（重写BaseTrader方法）
     * @param {string} privateKey - 钱包私钥
     */
    async setWallet(privateKey) {
        try {
            // 调用父类的setWallet方法
            await super.setWallet(privateKey);

            // 调用prepare方法初始化合约
            const prepareResult = await this.prepare(this.wallet);
            if (!prepareResult.success) {
                throw new Error(`Failed to prepare trader: ${prepareResult.error}`);
            }

            this.log('✅ FourMemeDirectTrader 钱包和合约初始化完成');
        } catch (error) {
            throw new Error(`Failed to set wallet: ${error.message}`);
        }
    }

    /**
     * 获取池信息（使用 TokenManagerHelper3 查询代币信息）
     */
    async getPoolInfo(tokenAddress) {
        try {
            const tokenContract = new ethers.Contract(tokenAddress, this.erc20Abi, this.provider);

            let name, symbol, decimals, totalSupply;
            let tokenInfo = null;
            let isSupported = false;

            // 尝试获取代币基本信息，如果失败则使用默认值
            try {
                [name, symbol, decimals, totalSupply] = await Promise.all([
                    tokenContract.name(),
                    tokenContract.symbol(),
                    tokenContract.decimals(),
                    tokenContract.totalSupply()
                ]);
            } catch (error) {
                this.log(`代币基本信息获取失败: ${error.message}`, 'warning');
                // 使用默认值
                name = 'Unknown Token';
                symbol = 'UNKNOWN';
                decimals = 18;
                totalSupply = '0';
            }

            // 使用 TokenManagerHelper3 查询代币信息
            try {
                const tokenInfoResult = await this.helperContract.getTokenInfo(tokenAddress);
                tokenInfo = {
                    version: tokenInfoResult.version.toString(),
                    tokenManager: tokenInfoResult.tokenManager,
                    quote: tokenInfoResult.quote,
                    lastPrice: tokenInfoResult.lastPrice.toString(),
                    tradingFeeRate: tokenInfoResult.tradingFeeRate.toString(),
                    minTradingFee: tokenInfoResult.minTradingFee.toString(),
                    launchTime: tokenInfoResult.launchTime.toString(),
                    offers: tokenInfoResult.offers.toString(),
                    maxOffers: tokenInfoResult.maxOffers.toString(),
                    funds: tokenInfoResult.funds.toString(),
                    maxFunds: tokenInfoResult.maxFunds.toString(),
                    liquidityAdded: tokenInfoResult.liquidityAdded
                };

                // 检查代币属于哪个版本的 TokenManager
                if (tokenInfo.tokenManager === ethers.ZeroAddress) {
                    // 如果返回零地址，说明代币不存在或未在 FourMeme 平台注册
                    this.log(`代币未在 FourMeme 平台注册`, 'warning');
                    isSupported = false;
                } else {
                    // 检查是否匹配 V1 或 V2
                    isSupported = tokenInfo.tokenManager.toLowerCase() === this.fourMemeConfig.v1PlatformAddress.toLowerCase() ||
                              tokenInfo.tokenManager.toLowerCase() === this.fourMemeConfig.v2PlatformAddress.toLowerCase();

                    if (isSupported) {
                        // 设置当前使用的平台地址和版本
                        if (tokenInfo.tokenManager.toLowerCase() === this.fourMemeConfig.v1PlatformAddress.toLowerCase()) {
                            this.currentPlatformAddress = this.fourMemeConfig.v1PlatformAddress;
                            this.currentVersion = 1;
                            this.log(`✅ 检测到 TokenManager V1 合约`);
                        } else {
                            this.currentPlatformAddress = this.fourMemeConfig.v2PlatformAddress;
                            this.currentVersion = 2;
                            this.log(`✅ 检测到 TokenManager V2 合约`);
                        }
                    }
                }

                this.log(`代币信息查询成功:`);
                this.log(`   代币名称: ${name} (${symbol})`);
                this.log(`   版本: ${tokenInfo.version}`);
                this.log(`   TokenManager: ${tokenInfo.tokenManager}`);
                this.log(`   报价代币: ${tokenInfo.quote === '0x0000000000000000000000000000000000000000' ? 'BNB' : tokenInfo.quote}`);
                this.log(`   最后价格: ${ethers.formatEther(tokenInfo.lastPrice)} BNB`);
                this.log(`   交易费率: ${Number(tokenInfo.tradingFeeRate) / 10000}%`);
                this.log(`   是否支持: ${isSupported ? '✅' : '❌'}`);

            } catch (error) {
                this.log(`TokenManagerHelper3 查询失败: ${error.message}`, 'warning');

                // 如果 helper 查询失败，尝试直接查询两个版本的合约
                let foundVersion = null;

                // 尝试 TokenManager1 (V1)
                try {
                    this.v1PlatformContract = new ethers.Contract(
                        this.fourMemeConfig.v1PlatformAddress,
                        this.v1PlatformAbi,
                        this.wallet
                    );

                    const v1Price = await this.v1PlatformContract.lastPrice(tokenAddress);
                    if (v1Price > 0) {
                        tokenInfo = {
                            lastPrice: v1Price.toString(),
                            version: '1',
                            tokenManager: this.fourMemeConfig.v1PlatformAddress,
                            quote: '0x0000000000000000000000000000000000000000'
                        };
                        foundVersion = 1;
                        isSupported = true;
                        this.currentPlatformAddress = this.fourMemeConfig.v1PlatformAddress;
                        this.currentVersion = 1;
                        this.log(`✅ 找到 TokenManager V1 合约中的代币信息`);
                        this.log(`   最后价格: ${ethers.formatEther(v1Price)} BNB`);
                    }
                } catch (v1Error) {
                    this.log(`TokenManager1 查询失败: ${v1Error.message}`, 'warning');
                }

                // 如果 V1 没找到，尝试 TokenManager2 (V2)
                if (!foundVersion) {
                    try {
                        this.v2PlatformContract = new ethers.Contract(
                            this.fourMemeConfig.v2PlatformAddress,
                            this.v2PlatformAbi,
                            this.wallet
                        );

                        const v2Price = await this.v2PlatformContract.lastPrice(tokenAddress);
                        if (v2Price > 0) {
                            tokenInfo = {
                                lastPrice: v2Price.toString(),
                                version: '2',
                                tokenManager: this.fourMemeConfig.v2PlatformAddress,
                                quote: '0x0000000000000000000000000000000000000000'
                            };
                            foundVersion = 2;
                            isSupported = true;
                            this.currentPlatformAddress = this.fourMemeConfig.v2PlatformAddress;
                            this.currentVersion = 2;
                            this.log(`✅ 找到 TokenManager V2 合约中的代币信息`);
                            this.log(`   最后价格: ${ethers.formatEther(v2Price)} BNB`);
                        }
                    } catch (v2Error) {
                        this.log(`TokenManager2 查询失败: ${v2Error.message}`, 'warning');
                        isSupported = false;
                    }
                }

                if (!foundVersion) {
                    this.log(`⚠️ 该代币不在任何 FourMeme TokenManager 合约中`, 'warning');
                    isSupported = false;
                }
            }

            return {
                success: true,
                token: {
                    address: tokenAddress,
                    name,
                    symbol,
                    decimals: Number(decimals),
                    totalSupply: totalSupply.toString(),
                    isSupported,
                    tokenInfo
                },
                platform: 'FourMeme TokenManager2',
                type: 'bonding_curve' // FourMeme 使用联合曲线
            };
        } catch (error) {
            return { success: false, error: error.message };
        }
    }

    /**
     * 获取价格报价（使用 TokenManagerHelper3）
     */
    async quotePrice(tokenAddress, amountIn) {
        // 确保 amountIn 是 BigInt 格式（wei）
        let amountInWei = amountIn;
        if (typeof amountIn === 'string') {
            try {
                amountInWei = BigInt(amountIn);
            } catch {
                amountInWei = ethers.parseEther(amountIn);
            }
        } else if (typeof amountIn === 'number') {
            amountInWei = ethers.parseEther(amountIn.toString());
        }

        try {
            // 使用 TokenManagerHelper3 的 tryBuy 函数进行精确预估
            const quoteResult = await this.helperContract.tryBuy(tokenAddress, 0, amountInWei);

            // 动态确定使用的 TokenManager
            const actualTokenManager = quoteResult.tokenManager;
            this.log(`检测到 TokenManager: ${actualTokenManager}`);

            // 验证是否是支持的 TokenManager
            const supportedManagers = [this.fourMemeConfig.v1PlatformAddress, this.fourMemeConfig.v2PlatformAddress];
            if (!supportedManagers.includes(actualTokenManager)) {
                throw new Error(`不支持的 TokenManager: ${actualTokenManager}`);
            }

            // 更新当前使用的平台地址
            this.currentPlatformAddress = actualTokenManager;

            const estimatedAmount = quoteResult.estimatedAmount;
            const estimatedCost = quoteResult.estimatedCost;
            const estimatedFee = quoteResult.estimatedFee;
            const amountMsgValue = quoteResult.amountMsgValue;

            this.log(`价格报价成功:`);
            this.log(`   输入 BNB: ${ethers.formatEther(amountIn)} BNB`);
            this.log(`   预估代币: ${ethers.formatUnits(estimatedAmount, 18)} tokens`);
            this.log(`   预估成本: ${ethers.formatEther(estimatedCost)} BNB`);
            this.log(`   预估费用: ${ethers.formatEther(estimatedFee)} BNB`);
            this.log(`   实际需发送: ${ethers.formatEther(amountMsgValue)} BNB`);

            const price = Number(estimatedCost) / Number(estimatedAmount);

            return {
                success: true,
                amountOut: estimatedAmount,
                price,
                estimatedCost,
                estimatedFee,
                amountMsgValue,
                quote: quoteResult.quote,
                route: {
                    protocol: 'FourMeme TokenManager2',
                    method: 'buyTokenAMAP'
                }
            };
        } catch (error) {
            // tryBuy 失败即报价失败（B3：删旧 lastPrice fallback——它引用从未定义的
            // this.platformContract，恒 TypeError 从未真正生效，是死代码不是兜底）
            return {
                success: false,
                error: `价格查询失败: ${error.message}`
            };
        }
    }

    /**
     * 购买代币（使用 FourMeme TokenManager2）
     */
    async buyToken(tokenAddress, amountIn, options = {}) {
        latencyTrace.markActive(tokenAddress, 'traderBuyStartAt', Date.now());
        if (this.signer && typeof this.signer.setStageHook === 'function') {
            this.signer.setStageHook((stage, at) => {
                if (stage === 'nonceReady') latencyTrace.markActive(tokenAddress, 'nonceReadyAt', at);
                else if (stage === 'signed') latencyTrace.markActive(tokenAddress, 'signedAt', at);
                else if (stage === 'broadcasted') latencyTrace.markActive(tokenAddress, 'broadcastResponseAt', at);
            });
        }
        try {
            // 确保 amountIn 是 BigInt 格式（wei）
            let amountInWei = amountIn;
            if (typeof amountIn === 'string') {
                // 如果是字符串，假设是 wei 格式的字符串，或者需要转换
                try {
                    amountInWei = BigInt(amountIn);
                } catch {
                    // 如果转换失败，可能是 BNB 格式的小数，需要转换为 wei
                    amountInWei = ethers.parseEther(amountIn);
                }
            } else if (typeof amountIn === 'number') {
                amountInWei = ethers.parseEther(amountIn.toString());
            }

            this.log(`准备通过 FourMeme TokenManager2 购买代币: ${tokenAddress}`);
            this.log(`购买金额: ${ethers.formatEther(amountInWei)} BNB`);

            // LAT-3（2026-12-20 执行提速）：独立链上读并行（P0-2 只做了 Flap）：
            // decimals 断言 / 报价 / gasPrice / 买入前 token 余额互不依赖 → 单批并发
            // （ethers JsonRpcProvider batchStallTime=10ms 下并发 eth_call 合并成一个
            //  HTTP JSON-RPC 批量请求；182 实测并发 3 个 _perform 16ms vs 串行 3×~40ms）
            const tokenContract = new ethers.Contract(tokenAddress, this.erc20Abi, this.provider);
            const [, priceQuote, gasPrice, tokenBalanceBefore] = await Promise.all([
                this._assertDecimals18(tokenAddress),               // B5 decimals 断言（fail-closed）
                this.quotePrice(tokenAddress, amountInWei),        // 价格报价
                this._resolveGasPrice(options.maxGasPrice),        // B4 动态 gasPrice
                tokenContract.balanceOf(this.wallet.address),      // 余额差法基准
            ]);
            const preludeDoneAt = Date.now();
            latencyTrace.markActive(tokenAddress, 'preludeDoneAt', preludeDoneAt);
            latencyTrace.markActive(tokenAddress, 'decimalsDoneAt', preludeDoneAt);
            latencyTrace.markActive(tokenAddress, 'quoteDoneAt', preludeDoneAt);
            latencyTrace.markActive(tokenAddress, 'gasPriceDoneAt', preludeDoneAt);
            latencyTrace.markActive(tokenAddress, 'balanceBeforeDoneAt', preludeDoneAt);
            if (!priceQuote.success) {
                throw new Error(`无法获取价格报价: ${priceQuote.error}`);
            }

            // L1 预成交校验（rich-js BURNIE 防线）：报价到手量 vs 引擎按信号价推导的预期量。
            // expectedTokenOut 契约必传（缺失即 throw，逼绕过引擎的调用方显式表态）
            const minOutRatio = typeof options.minOutRatio === 'number' ? options.minOutRatio : 0.5;
            const assertRes = assertMinOut({
                expectedOut: options.expectedTokenOut,
                decimals: 18,
                quoteOutRaw: priceQuote.amountOut,
                minOutRatio,
                context: `buyToken ${tokenAddress}`,
            });
            this.log(`[预成交校验通过] ratio=${assertRes.ratio} 报价到手=${assertRes.quoteOutUi}（minOutRatio=${minOutRatio}）`);

            // 动态创建正确的平台合约（B2：runner=NonceManager signer，发单串行取 nonce）
            const platformAddress = this.currentPlatformAddress || this.fourMemeConfig.v2PlatformAddress;
            const platformAbi = this.currentVersion === 1 ? this.v1PlatformAbi : this.v2PlatformAbi;
            const platformContract = new ethers.Contract(platformAddress, platformAbi, this.signer);

            this.log(`使用 TokenManager${this.currentVersion || 2} 合约: ${platformAddress}`);

            // 使用 buyTokenAMAP 方法 (Buy As Much As Possible)
            const minAmountOut = options.slippageTolerance ?
                (priceQuote.amountOut * BigInt(10000 - options.slippageTolerance * 100)) / BigInt(10000) :
                (priceQuote.amountOut * BigInt(9500)) / BigInt(10000); // 默认5%滑点

            // 准备交易参数（gasPrice 已在上方并行批次取得；gasLimit=估算×1.3 钳 cap）
            const buyData = platformContract.interface.encodeFunctionData(
                'buyTokenAMAP(address,uint256,uint256)',
                [tokenAddress, priceQuote.amountMsgValue || amountIn, minAmountOut]
            );
            const gasLimit = await this._resolveGasLimit(
                { to: platformAddress, data: buyData, value: priceQuote.amountMsgValue || amountIn },
                options.gasLimit || this.fourMemeConfig.gasLimit,
                this.fourMemeConfig.gasLimitHardCap
            );
            latencyTrace.markActive(tokenAddress, 'estimateDoneAt', Date.now());

            this.log(`执行购买:`);
            this.log(`   预期获得: ${ethers.formatUnits(priceQuote.amountOut, 18)} tokens`);
            this.log(`   最小获得: ${ethers.formatUnits(minAmountOut, 18)} tokens`);
            this.log(`   实际需发送: ${ethers.formatEther(priceQuote.amountMsgValue || amountIn)} BNB`);

            // 余额差法基准 tokenBalanceBefore 已在上方并行批次取得（B3）
            latencyTrace.markActive(tokenAddress, 'signStartAt', Date.now());
            let tx;
            try {
                // 使用 buyTokenAMAP 函数 - 明确指定重载版本（B2：nonce 守卫）
                tx = await this._nonceGuard(() => platformContract['buyTokenAMAP(address,uint256,uint256)'](
                    tokenAddress,
                    priceQuote.amountMsgValue || amountIn,
                    minAmountOut,
                    {
                        value: priceQuote.amountMsgValue || amountIn,
                        gasLimit,
                        gasPrice
                    }
                ));
            } catch (error) {
                this.log(`buyTokenAMAP 失败，尝试 buyToken: ${error.message}`, 'warning');

                // 如果 buyTokenAMAP 失败，尝试使用 buyToken (指定代币数量)
                tx = await this._nonceGuard(() => platformContract['buyToken(address,uint256,uint256)'](
                    tokenAddress,
                    priceQuote.amountOut,
                    (priceQuote.estimatedCost || amountIn) + BigInt(1000000000000000), // 添加一点缓冲
                    {
                        value: priceQuote.amountMsgValue || amountIn,
                        gasLimit,
                        gasPrice
                    }
                ));
            }

            latencyTrace.markActive(tokenAddress, 'broadcastAt', Date.now());
            this.log(`交易已发送，哈希: ${tx.hash}`);
            this.log('等待交易确认...');

            const receipt = await this._awaitReceipt(tx, '买入');
            latencyTrace.markActive(tokenAddress, 'receiptAt', Date.now());

            {
                this.log(`✅ 购买成功！`);
                this.log(`   区块号: ${receipt.blockNumber}`);
                this.log(`   Gas 使用: ${receipt.gasUsed.toString()}`);
                this.log(`   Gas 价格: ${ethers.formatUnits(receipt.gasPrice || gasPrice, 'gwei')} Gwei`);

                // 实得 token（B3 余额差法：税后真相；after 读零重读防 RPC 滞后——妹珠案）
                const tokenBalanceAfter = await this._settleBalanceRead(
                    () => tokenContract.balanceOf(this.wallet.address),
                    (after) => after - tokenBalanceBefore > 0n,
                    `买入 token 余额差 ${tokenAddress.slice(0, 10)}`);
                const actualAmountOut = tokenBalanceAfter - tokenBalanceBefore;
                this.log(`   实得: ${ethers.formatUnits(actualAmountOut, 18)} tokens`);

                // 买入成功后后台预授权（MaxUint256 一次授权）——把首次卖出的 approve 移出
                // 卖出路径（2026-12-15 312fab43：首卖前同步 approve 等回执中位 8.4s）
                this._startPreApprove(tokenAddress, platformAddress, { maxGasPrice: options.maxGasPrice });

                return {
                    success: true,
                    transactionHash: receipt.hash,
                    blockNumber: receipt.blockNumber,
                    gasUsed: receipt.gasUsed.toString(),
                    gasPrice: ethers.formatUnits(receipt.gasPrice || gasPrice, 'gwei'),
                    amountIn: ethers.formatEther(priceQuote.amountMsgValue || amountIn),
                    actualAmountOut: ethers.formatUnits(actualAmountOut, 18),
                    expectedAmount: ethers.formatUnits(priceQuote.amountOut, 18),
                    protocol: 'FourMeme TokenManager2',
                    method: 'buyTokenAMAP'
                };
            }
        } catch (error) {
            this.log(`❌ 购买失败: ${error.message}`, 'error');
            return {
                success: false,
                error: error.message,
                protocol: 'FourMeme TokenManager2'
            };
        }
    }

    /**
     * 卖出代币（使用 FourMeme TokenManager2）
     */
    async sellToken(tokenAddress, amountOut, options = {}) {
        // 方法入口日志 - 确保能看到调用
        latencyTrace.markActive(tokenAddress, 'traderSellStartAt', Date.now());
        if (this.signer && typeof this.signer.setStageHook === 'function') {
            this.signer.setStageHook((stage, at) => {
                if (stage === 'nonceReady') latencyTrace.markActive(tokenAddress, 'nonceReadyAt', at);
                else if (stage === 'signed') latencyTrace.markActive(tokenAddress, 'signedAt', at);
                else if (stage === 'broadcasted') latencyTrace.markActive(tokenAddress, 'broadcastResponseAt', at);
            });
        }
        this.log(`========== sellToken 被调用 ==========`);
        this.log(`tokenAddress=${tokenAddress}, amountOut=${amountOut}, options=${JSON.stringify(options)}`);

        try {
            // 确保 tokenAddress 是 checksum 格式（ethers.js v6 要求）
            tokenAddress = ethers.getAddress(tokenAddress);

            // 归一化到 wei 域 bigint（B5 重构：三分支统一先归一，单点做 6 位舍入）
            let amountOutWei = amountOut;
            if (typeof amountOut === 'string') {
                try {
                    amountOutWei = BigInt(amountOut);
                } catch {
                    // 字符串非 wei 整数：按 UI 数量转 wei（18 位口径）
                    amountOutWei = ethers.parseUnits(amountOut, 18);
                }
            } else if (typeof amountOut === 'number') {
                // toFixed 展开防科学计数法（parseUnits 不接受指数记法）
                amountOutWei = ethers.parseUnits(amountOut.toFixed(18), 18);
            }

            // 6 位小数舍入（B5：bigint 域向下截断——FourMeme 合约要求；不经 float
            // 往返，大数量 float 精度丢失会错尾数；向下取整保守不超卖）
            const ROUND_STEP = 10n ** BigInt(18 - 6);
            amountOutWei = amountOutWei - (amountOutWei % ROUND_STEP);

            this.log(`准备通过 FourMeme TokenManager2 卖出代币: ${tokenAddress}`);
            this.log(`卖出数量: ${ethers.formatUnits(amountOutWei, 18)} tokens (假设18位小数)`);

            // 首先需要授权 TokenManager2 使用我们的代币（B2：runner=NonceManager signer）
            const tokenContract = this._erc20Contract(tokenAddress, [
                'function balanceOf(address) view returns (uint256)',
                'function transfer(address to, uint256 amount) returns (bool)',
                'function approve(address spender, uint256 amount) returns (bool)',
                'function allowance(address owner, address spender) view returns (uint256)',
                'function name() view returns (string)',
                'function symbol() view returns (string)',
                'function decimals() view returns (uint8)',
                'function totalSupply() view returns (uint256)'
            ], this.signer);

            // LAT-3：独立链上读并行（decimals 断言 / 余额钳制原料 / gasPrice 互不依赖）
            const platformAddress = this.currentPlatformAddress || this.fourMemeConfig.v2PlatformAddress;
            this.log(`使用的 platformAddress: ${platformAddress}`);
            this.log(`钱包地址: ${this.wallet.address}`);
            const [, tokenBalance, gasPrice] = await Promise.all([
                this._assertDecimals18(tokenAddress),               // B5 decimals 断言（fail-closed）
                tokenContract.balanceOf(this.wallet.address),       // 余额钳制原料
                this._resolveGasPrice(options.maxGasPrice),         // B4 动态 gasPrice（approve/sell 复用）
            ]);
            const preludeDoneAt = Date.now();
            latencyTrace.markActive(tokenAddress, 'preludeDoneAt', preludeDoneAt);
            latencyTrace.markActive(tokenAddress, 'decimalsDoneAt', preludeDoneAt);
            latencyTrace.markActive(tokenAddress, 'balanceBeforeDoneAt', preludeDoneAt);
            this.log(`代币余额: ${tokenBalance} (${ethers.formatUnits(tokenBalance, 18)} tokens)`);

            // 安全检查：确保卖出数量不超过实际余额
            if (amountOutWei > tokenBalance) {
                this.log(`⚠️ 卖出数量超过余额，调整为余额数量`, 'warning');
                this.log(`   原始卖出数量: ${ethers.formatUnits(amountOutWei, 18)} tokens`);
                this.log(`   实际余额: ${ethers.formatUnits(tokenBalance, 18)} tokens`);
                // 使用余额作为卖出数量
                amountOutWei = tokenBalance;
                this.log(`   调整后卖出数量: ${ethers.formatUnits(amountOutWei, 18)} tokens`);
            }

            // 卖0防护（B5，对齐 FlapPortalTrader）：6 位舍入/钳制后为 0 但链上有
            // 余额 → 卖全额（残仓 <1e-6 token 的整清，防死账）；仍为 0 → throw
            if (amountOutWei === 0n && tokenBalance > 0n) {
                amountOutWei = tokenBalance;
                this.log(`⚠️ 6位舍入后为 0，改卖链上全额 ${ethers.formatUnits(tokenBalance, 18)} tokens（残仓整清）`, 'warning');
            }
            if (amountOutWei <= 0n) {
                throw new Error('卖出数量钳制/舍入后为 0（链上无余额）');
            }

            // 买入后预授权在途则先等它落链（join 不重发；内部已 catch 不抛）——
            // 正常持仓期间预授权已完成（Map 已清、allowance 已 Max）零等待
            const approveKey = `${tokenAddress.toLowerCase()}|${platformAddress.toLowerCase()}`;
            const inflightApprove = this._approveInFlight.get(approveKey);
            if (inflightApprove) await inflightApprove;

            const currentAllowance = await tokenContract.allowance(this.wallet.address, platformAddress);
            latencyTrace.markActive(tokenAddress, 'allowanceDoneAt', Date.now());

            // 大额一次授权（2026-10-15 GROK 案：旧精确额度=卖出即耗光，每笔卖出重发 approve+等
            // 回执 3.5-8s；flap/four.meme 同口径改 MaxUint256，首卖一笔授权此后恒充足；
            // 2026-12-15 312fab43 案：回执等待走 _awaitApproveReceipt 快轮询，不再等 ethers 4s 轮询）
            if (currentAllowance < amountOutWei) {
                this.log('授权 TokenManager2 使用代币（MaxUint256 一次授权）...');
                // 显式 gas（FastLegacyNonceManager 要求，不隐式补查；gasPrice 已并行取得）
                const approveData = tokenContract.interface.encodeFunctionData(
                    'approve', [platformAddress, ethers.MaxUint256]);
                const approveGasLimit = await this._resolveGasLimit(
                    { to: tokenAddress, data: approveData }, 100000, 500000);
                const approveTx = await this._nonceGuard(
                    () => tokenContract.approve(platformAddress, ethers.MaxUint256, { gasLimit: approveGasLimit, gasPrice }),
                    'approve');
                await this._awaitApproveReceipt(approveTx, 'approve');
                this.log('✅ 授权完成');
            } else {
                this.log('✅ 授权额度充足，无需重新授权');
            }

            // 余额差法基准（B3）：approve 完成后快照 BNB 余额——approve 的 gas 不混入
            // 卖出实收；后续若 4 参数失败转 7 参数，期间无其他发单，快照仍有效
            const bnbBefore = await this.provider.getBalance(this.wallet.address);

            // 使用 TokenManagerHelper3 预估卖出结果
            let sellEstimate;
            try {
                this.log(`调用 trySell | token=${tokenAddress}, amountOutWei=${amountOutWei}`);
                sellEstimate = await this.helperContract.trySell(tokenAddress, amountOutWei);

                this.log(`trySell 原始返回:`);
                this.log(`   tokenManager: ${sellEstimate.tokenManager}`);
                this.log(`   quote: ${sellEstimate.quote}`);
                this.log(`   funds: ${sellEstimate.funds}`);
                this.log(`   fee: ${sellEstimate.fee}`);

                if (sellEstimate.tokenManager.toLowerCase() !== platformAddress.toLowerCase()) {
                    throw new Error(`代币由不同的 TokenManager 管理: ${sellEstimate.tokenManager}`);
                }

                this.log(`卖出预估:`);
                this.log(`   预估获得 BNB: ${ethers.formatEther(sellEstimate.funds)} BNB`);
                this.log(`   预估费用: ${ethers.formatEther(sellEstimate.fee)} BNB`);
                this.log(`   净收入: ${ethers.formatEther(sellEstimate.funds - sellEstimate.fee)} BNB`);

                // ⚠️ 注意：不提前返回失败
                // trySell 只是预估，可能不准确。即使预估显示净收入 <= 0，
                // 实际卖出仍然可能成功。让合约执行来决定是否可以卖出。
                const netIncome = sellEstimate.funds - sellEstimate.fee;
                if (netIncome <= 0n) {
                    this.log(`⚠️ 警告: 卖出预估净收入 <= 0，但将继续尝试卖出`, 'warning');
                    this.log(`   预估可能不准确，让合约执行决定`, 'warning');
                }
            } catch (error) {
                if (options.expectedNativeOut !== undefined && options.expectedNativeOut !== null) {
                    // fail-closed（rich-js 防线）：引擎路径预估失败即拒绝——旧行为 minFunds=1wei
                    // 裸奔上线等于无滑点保护，貔貅盘/死池会把整仓贱卖
                    this.log(`❌ trySell 预估失败且引擎提供了预期锚，fail-closed 拒绝卖出: ${error.message}`, 'error');
                    throw new Error(`trySell 预估失败（fail-closed 拒绝裸奔卖出）: ${error.message}`);
                }
                this.log(`预估失败: ${error.message}`, 'warning');
                // 预估失败不影响继续执行卖出（独立工具路径，无预期锚）
            }

            latencyTrace.markActive(tokenAddress, 'estimateDoneAt', Date.now());

            // L1 预成交校验（卖出侧绝对锚，与预估 try-catch 分离——校验拒绝不被预估
            // catch 吞语义）：报价净收入 vs 引擎按信号价推导的预期 BNB。
            // expectedNativeOut 由引擎传入（qtySold×信号价/BNB-USD）；缺省时跳过绝对锚
            // （minFunds 仍有 trySell 相对滑点锚），供独立工具调用
            const hasExpectedAnchor = options.expectedNativeOut !== undefined && options.expectedNativeOut !== null;
            const netIncomeEstimate = sellEstimate ? sellEstimate.funds - sellEstimate.fee : null;
            if (hasExpectedAnchor && netIncomeEstimate !== null && netIncomeEstimate > 0n) {
                const minOutRatio = typeof options.minOutRatio === 'number' ? options.minOutRatio : 0.5;
                const assertRes = assertMinOut({
                    expectedOut: options.expectedNativeOut,
                    decimals: 18,
                    quoteOutRaw: netIncomeEstimate,
                    minOutRatio,
                    context: `sellToken ${tokenAddress}`,
                });
                this.log(`[预成交校验通过] ratio=${assertRes.ratio} 报价净得=${assertRes.quoteOutUi} BNB（minOutRatio=${minOutRatio}）`);
            }

            // 设置最小接收金额 (考虑滑点)
            // 注意：minFunds 不能为 0，否则 FourMeme 合约会 revert
            let minFunds;
            if (sellEstimate && sellEstimate.funds > 0n) {
                // 有预估时，使用滑点保护
                minFunds = (sellEstimate.funds * BigInt(10000 - (options.slippageTolerance || 5) * 100)) / BigInt(10000);
                // 确保 minFunds 至少为 1 wei
                if (minFunds === 0n) minFunds = 1n;
            } else if (sellEstimate && sellEstimate.funds === 0n) {
                // 预估 funds 为 0，说明代币 bonding curve 已饱和
                // 使用一个小的非零值作为 minFunds（避免 revert），但交易可能仍会失败
                this.log(`⚠️ 预估获得 0 BNB，代币可能已饱和，将尝试卖出`, 'warning');
                minFunds = 1n; // 使用最小值
            } else {
                // 没有预估时，使用最小值
                minFunds = 1n;
            }

            let tx;

            // 首先尝试使用 4 参数版本（这是成功交易使用的版本）
            // function sellToken(uint256 origin, address token, uint256 amount, uint256 minFunds) external
            const fourParamSellAbi = ['function sellToken(uint256 origin, address token, uint256 amount, uint256 minFunds) external'];
            const platformContract4Param = new ethers.Contract(platformAddress, fourParamSellAbi, this.signer);

            // 准备交易参数（gasPrice 已在上方并行取得；估算放在 approve 完成后——allowance 就绪才能估准）
            const sellData = platformContract4Param.interface.encodeFunctionData(
                'sellToken(uint256,address,uint256,uint256)',
                [0, tokenAddress, amountOutWei, minFunds]
            );
            const gasLimit = await this._resolveGasLimit(
                { to: platformAddress, data: sellData },
                options.gasLimit || this.fourMemeConfig.gasLimit,
                this.fourMemeConfig.gasLimitHardCap
            );

            this.log(`执行卖出:`);
            this.log(`   最小接收: ${ethers.formatEther(minFunds)} BNB`);
            this.log(`   使用平台合约: ${platformAddress}`);
            this.log(`   Gas Limit: ${gasLimit}`);
            this.log(`   Gas Price: ${gasPrice} (${ethers.formatUnits(gasPrice, 'gwei')} Gwei)`);

            this.log(`调用参数 (4参数版本):`);
            this.log(`   origin: 0`);
            this.log(`   token: ${tokenAddress}`);
            this.log(`   amount: ${amountOutWei} (${ethers.formatUnits(amountOutWei, 18)} tokens)`);
            this.log(`   minFunds: ${minFunds} (${ethers.formatEther(minFunds)} BNB)`);

            try {
                tx = await this._nonceGuard(() => platformContract4Param.sellToken(
                    0,              // origin
                    tokenAddress,
                    amountOutWei,
                    minFunds,
                    {
                        gasLimit,
                        gasPrice
                    }
                ));
                this.log(`✅ 4参数版本调用成功`);
            } catch (error4) {
                this.log(`4参数版本失败: ${error4.message}`, 'warning');

                // 尝试 7 参数版本
                this.log(`尝试 7 参数版本...`);
                const sevenParamSellAbi = ['function sellToken(uint256 origin, address token, address from, uint256 amount, uint256 minFunds, uint256 feeRate, address feeRecipient) external'];
                const platformContract7Param = new ethers.Contract(platformAddress, sevenParamSellAbi, this.signer);

                try {
                    tx = await this._nonceGuard(() => platformContract7Param.sellToken(
                        0,                      // origin
                        tokenAddress,           // token
                        this.wallet.address,    // from
                        amountOutWei,           // amount
                        minFunds,               // minFunds
                        0,                      // feeRate (0 = 使用默认费率)
                        this.wallet.address,    // feeRecipient
                        {
                            gasLimit,
                            gasPrice
                        }
                    ));
                    this.log(`✅ 7参数版本调用成功`);
                } catch (error7) {
                    this.log(`7参数版本也失败: ${error7.message}`, 'warning');
                    throw new Error(`所有版本均失败: 4参数(${error4.message}), 7参数(${error7.message})`);
                }
            }

            this.log(`交易已发送，哈希: ${tx.hash}`);
            this.log('等待交易确认...');

            latencyTrace.markActive(tokenAddress, 'broadcastAt', Date.now());
            const receipt = await this._awaitReceipt(tx, '卖出');
            latencyTrace.markActive(tokenAddress, 'receiptAt', Date.now());

            {
                this.log(`✅ 卖出成功！`);
                this.log(`   区块号: ${receipt.blockNumber}`);
                this.log(`   Gas 使用: ${receipt.gasUsed.toString()}`);

                // 实收 BNB（B3 余额差法：bnbAfter−bnbBefore+gasCost——链上到账真相，
                // 替代旧 calculateActualBnbReceived 的「日志启发式+receipt.value」死代码路径，
                // receipt.value 对卖出交易恒 0；after 读零重读防 RPC 滞后——妹珠案）
                const gasCost = (receipt.gasUsed || 0n) * (receipt.gasPrice || gasPrice);
                // 谓词必须 after > bnbBefore（勿写 after-before+gasCost>0：滞后读回 before
                // 时 diff=0、+gasCost 恒正会把「读零」误判有效 → 实收记成纯 gas；
                // 2026-10-25 v36 卖出实收三笔记错事故同款，FlapPortalTrader 反证单测锁死）
                const bnbAfter = await this._settleBalanceRead(
                    () => this.provider.getBalance(this.wallet.address),
                    (after) => after > bnbBefore,
                    `卖出 BNB 余额差 ${tokenAddress.slice(0, 10)}`);
                const actualBnbReceived = bnbAfter - bnbBefore + gasCost;
                this.log(`   实收: ${ethers.formatEther(actualBnbReceived)} BNB`);

                return {
                    success: true,
                    transactionHash: receipt.hash,
                    blockNumber: receipt.blockNumber,
                    gasUsed: receipt.gasUsed.toString(),
                    amountOut: ethers.formatUnits(amountOutWei, 18),
                    actualReceived: ethers.formatEther(actualBnbReceived),
                    protocol: 'FourMeme TokenManager2',
                    method: 'sellToken'
                };
            }
        } catch (error) {
            this.log(`❌ 卖出失败 ==========`, 'error');
            this.log(`错误类型: ${error.name || 'Unknown'}`, 'error');
            this.log(`错误消息: ${error.message}`, 'error');
            this.log(`错误堆栈: ${error.stack || '无堆栈信息'}`, 'error');
            return {
                success: false,
                error: error.message,
                protocol: 'FourMeme TokenManager2'
            };
        }
    }

    /**
     * 检查流动性（针对 FourMeme 的特殊检查）
     */
    async checkLiquidity(tokenAddress, amountIn, isBuy = true) {
        if (!isBuy) {
            return {
                hasLiquidity: false,
                message: '卖出前流动性检查不适用于 bonding curve（按余额+trySell 预估走 sellToken）',
                suggestion: '直接调用 sellToken（trySell 预估 + minFunds 滑点锚）'
            };
        }

        try {
            // 检查代币是否支持
            const poolInfo = await this.getPoolInfo(tokenAddress);
            if (!poolInfo.success) {
                return {
                    hasLiquidity: false,
                    message: `无法获取代币信息: ${poolInfo.error}`
                };
            }

            if (!poolInfo.token.isSupported) {
                return {
                    hasLiquidity: false,
                    message: '该代币不被 FourMeme 平台支持'
                };
            }

            // 尝试价格查询
            const priceQuote = await this.quotePrice(tokenAddress, amountIn);
            if (!priceQuote.success) {
                return {
                    hasLiquidity: false,
                    message: `无法获取价格: ${priceQuote.error}`
                };
            }

            return {
                hasLiquidity: true,
                message: '代币可以通过 FourMeme 平台购买',
                price: priceQuote.price,
                estimatedAmountOut: ethers.formatUnits(priceQuote.amountOut, 18)
            };
        } catch (error) {
            return {
                hasLiquidity: false,
                message: `流动性检查失败: ${error.message}`
            };
        }
    }

    /**
     * 获取代币价格（兼容ITrader接口）
     */
    async getTokenPrice(tokenAddress) {
        try {
            const poolInfo = await this.getPoolInfo(tokenAddress);
            if (poolInfo.success && poolInfo.token.tokenInfo) {
                return poolInfo.token.tokenInfo.lastPrice || '0';
            }
            return '0';
        } catch (error) {
            this.log(`获取代币价格失败: ${error.message}`, 'warning');
            return '0';
        }
    }

    /**
     * 获取代币精度
     * @param {string} tokenAddress - 代币地址
     * @returns {Promise<number>} 代币精度
     */
    async getTokenDecimals(tokenAddress) {
        try {
            const tokenContract = new ethers.Contract(tokenAddress, [
                'function decimals() view returns (uint8)'
            ], this.provider);
            const decimals = await tokenContract.decimals();
            return decimals;
        } catch (error) {
            this.log(`获取代币精度失败，使用默认值 18: ${error.message}`, 'warning');
            return 18;
        }
    }

    /**
     * 获取交易器信息
     */
    getInfo() {
        return {
            ...super.getInfo(),
            v1PlatformAddress: this.fourMemeConfig.v1PlatformAddress,
            v2PlatformAddress: this.fourMemeConfig.v2PlatformAddress,
            helperAddress: this.fourMemeConfig.helperAddress,
            supportedOperations: ['buy', 'sell'],
            contractVersion: 'TokenManager2 V2',
            notes: 'FourMeme TokenManager2 V2 - 支持通过 BNB 购买和卖出代币，使用官方 ABI'
        };
    }
}

module.exports = FourMemeDirectTrader;
