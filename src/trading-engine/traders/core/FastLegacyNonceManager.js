/**
 * BSC legacy 快速 NonceManager（2026-12-16 交易执行提速 P0-1）
 *
 * 背景（实盘 b2f2c713 日志分析 + 182 实测）：
 *   - swap 调用 → tx 已广播稳定 301~308ms，而同一 ANKR 节点其它 RPC 仅 15~40ms；
 *   - ethers v6 NonceManager.sendTransaction 每次发单都会：
 *       1) 先调内层 Wallet.populateTransaction() → 再发一次
 *          eth_getTransactionCount(pending)（随后 tx.nonce 又被 NonceManager 的缓存值
 *          覆盖——纯浪费；182 实测 ANKR 该 RPC 冷调用 170~324ms）；
 *       2) populateTransaction 在 gasPrice 已显式传入时仍调 getFeeData()（调用方
 *          _resolveGasPrice 已查过一次）。
 *   - 本类继承 ethers.NonceManager：保留 getNonce/increment/reset 的缓存与串行语义
 *     （共享同一实例 = 同一地址单一 nonce 分配源），只重写 sendTransaction——用已分配
 *     nonce 直接本地签 legacy(type=0, chainId=56) 交易并 broadcastTransaction，零隐式 RPC。
 *
 * 调用方契约：必须显式传 gasLimit / gasPrice（缺失即 throw，不做隐式补查——隐式补查
 * 正是本案要消除的开销，也会把漏传暴露成显式错误）。
 */

const { ethers } = require('ethers');

class FastLegacyNonceManager extends ethers.NonceManager {
    /**
     * @param {ethers.AbstractSigner} signer 内层签名者（raw Wallet，需带 provider）
     * @param {number|bigint} chainId EIP-155 chainId（BSC = 56）
     */
    constructor(signer, chainId) {
        super(signer);
        const cid = Number(chainId);
        if (!Number.isFinite(cid) || cid <= 0) {
            throw new Error(`FastLegacyNonceManager 缺有效 chainId: ${chainId}`);
        }
        this.chainId = cid;
    }

    async sendTransaction(tx) {
        if (tx.gasLimit == null || tx.gasPrice == null) {
            throw new Error('FastLegacyNonceManager 要求显式 gasLimit/gasPrice（拒绝隐式 RPC 填充）');
        }
        if (!tx.to) {
            throw new Error('FastLegacyNonceManager 缺 to 地址');
        }
        // 与 ethers NonceManager.sendTransaction 同款：getNonce 同步捕获 #delta，再 increment
        // （中间不能有 await，避免并发调用拿到同一个 nonce）
        const noncePromise = this.getNonce('pending');
        this.increment();
        const nonce = await noncePromise;

        const rawTx = {
            type: 0,
            chainId: this.chainId,
            nonce,
            gasPrice: tx.gasPrice,
            gasLimit: tx.gasLimit,
            to: tx.to,
            value: tx.value ?? 0n,
            data: tx.data ?? '0x',
        };
        const raw = await this.signer.signTransaction(rawTx);
        const provider = this.provider || this.signer.provider;
        return await provider.broadcastTransaction(raw);
    }
}

module.exports = { FastLegacyNonceManager };
