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
        // LAT-8：自有 pending nonce 缓存（替代父类私有 #noncePromise/#delta）——
        // 目的：① 支持 prefetchPendingNonce() 在信号落库/门层期间提前取 pending nonce
        //（首笔 tx 免等 170~324ms RPC；轮询/后续 tx 零 RPC）；② 取 nonce 失败时清缓存
        //（父类私有 promise 拒绝后会永久缓存拒绝态，直到 reset）；③ 供分阶段计时 hook。
        this._nonceBasePromise = null;
        this._nonceDelta = 0;
        this._stageHook = null;
    }

    _emitStage(stage) {
        if (typeof this._stageHook === 'function') {
            try { this._stageHook(stage, Date.now()); } catch (_) { /* 观测失败不影响发单 */ }
        }
    }

    /** 设置阶段计时 hook（诊断用；stage: nonceReady / signed / broadcasted） */
    setStageHook(fn) { this._stageHook = typeof fn === 'function' ? fn : null; }

    /** LAT-8：预取 pending nonce（幂等；失败清缓存不抛，后续 sendTransaction 仍按需重取） */
    prefetchPendingNonce() {
        if (this._nonceBasePromise != null) return;
        this.getNonce('pending').catch(() => {});
    }

    async getNonce(blockTag) {
        if (blockTag === 'pending') {
            if (this._nonceBasePromise == null) {
                // 直接走内层 raw Wallet 的 pending nonce（不碰父类私有 #noncePromise——其
                // 缓存不随本类 reset 清空，且拒绝态永久粘滞）
                const raw = this.signer.getNonce('pending');
                const p = raw.then(
                    (v) => v,
                    (err) => {
                        if (this._nonceBasePromise === p) this._nonceBasePromise = null;
                        throw err;
                    },
                );
                this._nonceBasePromise = p;
            }
            const delta = this._nonceDelta;
            return (await this._nonceBasePromise) + delta;
        }
        return this.signer.getNonce(blockTag);
    }

    increment() { this._nonceDelta++; }

    reset() { this._nonceDelta = 0; this._nonceBasePromise = null; }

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
        this._emitStage('nonceReady');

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
        this._emitStage('signed');
        const provider = this.provider || this.signer.provider;
        const resp = await provider.broadcastTransaction(raw);
        this._emitStage('broadcasted');
        return resp;
    }
}

module.exports = { FastLegacyNonceManager };
