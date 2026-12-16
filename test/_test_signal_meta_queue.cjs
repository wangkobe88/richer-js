#!/usr/bin/env node
/**
 * 信号 metadata 异步排队写单测（2026-12-16 执行提速 P0-6，零网络）
 *
 * 背景：买入关键路径原先串行 await 3 次 Supabase 写（signal insert → pointType →
 * 门层五段/gateLayer → 买前观测）。门层留痕与买前观测写不参与决策，改为按 signal
 * 排队异步写（_queueSignalMetadataWrite），隐藏 ~50ms+ 延迟；但必须保证：
 *   1. 同一 signal 的 metadata 写严格串行（防两次并发 merge 读同一缓存基底 → 乱序覆写丢字段）；
 *   2. _updateSignalStatus 入口等待链尾 → 终态 metadata（tradeResult/executed）合并
 *      在全部留痕字段之上，字段不丢；
 *   3. 终态写完缓存 delete（有界）；
 *   4. 单次写失败不阻断终态（warn 留痕）。
 *
 * 运行：node test/_test_signal_meta_queue.cjs
 */

'use strict';
const assert = require('assert');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const { AbstractTradingEngine } = require(path.join(ROOT, 'src/trading-engine/core/AbstractTradingEngine'));

let passed = 0;
function ok(cond, label, detail) {
    if (!cond) throw new Error(`FAIL: ${label}${detail ? ` | ${detail}` : ''}`);
    passed++;
    console.log(`  ✅ ${label}`);
}

function deepClone(x) { return JSON.parse(JSON.stringify(x)); }

async function main() {
    const SID = 'sig-queue-1';
    const log = [];
    let inFlight = 0, maxInFlight = 0;

    const fakeClient = {
        from(table) {
            return {
                update(payload) {
                    return {
                        eq(col, val) {
                            return new Promise((resolve) => {
                                inFlight++;
                                maxInFlight = Math.max(maxInFlight, inFlight);
                                setTimeout(() => {
                                    log.push({ table, col, val, meta: deepClone(payload.metadata || null), executed: payload.executed });
                                    inFlight--;
                                    resolve({ error: null });
                                }, 15);
                            });
                        },
                    };
                },
            };
        },
    };
    const origGetClient = dbManager.getClient;
    dbManager.getClient = () => fakeClient;

    try {
        console.log('\n[1] 排队串行 + 终态等待链尾（字段不丢）');
        {
            const eng = Object.create(AbstractTradingEngine.prototype);
            eng._logger = { warn() {}, error() {}, info() {} };
            eng._experimentId = 'exp-test';
            eng._signalRowCache = new Map([[SID, { id: SID, metadata: { base: 1 }, action: 'buy', token_address: '0xt', token_symbol: 'T' }]]);
            eng._signalMetaWriteChains = new Map();
            eng._sendSignalNotificationWithFilter = async () => {};
            eng._updateSignalStatus = AbstractTradingEngine.prototype._updateSignalStatus;

            // 模拟：门层留痕排队 → 买前观测排队 → 立即进入执行/终态更新
            const p1 = eng._queueSignalMetadataWrite(SID, { gateLayer: { pass: true }, factorCheck: { pass: true } });
            const p2 = eng._queueSignalMetadataWrite(SID, { gmgnPreBuy: { status: 'ok' }, preBuyCheckResult: { canBuy: true } });
            const pStatus = eng._updateSignalStatus(SID, 'executed', { success: true, tradeId: 't1', priceUsd: 1 }, { id: SID, metadata: { base: 1 } });
            await Promise.all([p1, p2, pStatus]);

            ok(maxInFlight === 1, `同 signal 写严格串行（最大并发=${maxInFlight}）`);
            ok(log.length === 3, `更新次数 3（门层 / 买前 / 终态），实际 ${log.length}`);
            ok(log[0].meta && log[0].meta.gateLayer && log[0].meta.factorCheck && !('gmgnPreBuy' in log[0].meta),
                '第 1 笔仅含门层留痕');
            ok(log[1].meta && log[1].meta.gateLayer && log[1].meta.gmgnPreBuy && log[1].meta.preBuyCheckResult,
                '第 2 笔合并第 1 笔基底（门层字段未丢）');
            ok(log[2].meta && log[2].meta.gateLayer && log[2].meta.gmgnPreBuy && log[2].meta.preBuyCheckResult
                && log[2].meta.execution_status === 'executed' && log[2].meta.tradeResult
                && log[2].meta.tradeResult.tradeId === 't1',
                '终态写合并全部留痕字段 + tradeResult（无乱序覆写）');
            ok(log[2].executed === true && eng._signalRowCache.has(SID) === false,
                '终态 executed=true 且写完后缓存 delete（有界）');
            ok(eng._signalMetaWriteChains.size === 0, '排队链 Map 清理干净');
        }

        console.log('\n[2] 单笔 metadata 写抛异常不阻断终态（warn 留痕）');
        {
            log.length = 0; maxInFlight = 0;
            const eng = Object.create(AbstractTradingEngine.prototype);
            const warns = [];
            eng._logger = { warn: (...a) => warns.push(a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')), error() {}, info() {} };
            eng._experimentId = 'exp-test';
            eng._signalRowCache = new Map([[SID + '2', { id: SID + '2', metadata: { base: 2 }, action: 'buy' }]]);
            eng._signalMetaWriteChains = new Map();
            eng._sendSignalNotificationWithFilter = async () => {};
            eng._updateSignalStatus = AbstractTradingEngine.prototype._updateSignalStatus;
            eng._updateSignalMetadata = async () => { throw new Error('boom-meta'); };

            const p1 = eng._queueSignalMetadataWrite(SID + '2', { bad: 1 });
            const pStatus = eng._updateSignalStatus(SID + '2', 'failed', { success: false, reason: 'x' });
            await p1;
            await pStatus;
            ok(warns.some((m) => m.includes('更新信号元数据失败') && m.includes('boom-meta')),
                '排队写异常被捕获并 warn（不产生 unhandledRejection）');
            ok(log.length === 1 && log[0].meta && log[0].meta.execution_status === 'failed',
                '异常后终态仍正常落库（失败信号不被留痕故障卡死）');
        }

        console.log('\n[3] 源码口径：门层/买前观测留痕改排队写（非阻塞）');
        {
            const fs = require('fs');
            const abs = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/AbstractTradingEngine.js'), 'utf8');
            const eng = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js'), 'utf8');
            ok(/this\._queueSignalMetadataWrite\(signalId, metaUpdate\);/.test(abs)
                && !/await this\._updateSignalMetadata\(signalId, metaUpdate\)/.test(abs),
                'AbstractTradingEngine：门层五段写走 _queueSignalMetadataWrite（不 await）');
            ok(/this\._queueSignalMetadataWrite\(signalId, \{\s*\n\s*tokenCreateTime,/.test(eng),
                'FourMemeWssTradingEngine：买前观测/检查留痕走排队写');
            ok(/this\._queueSignalMetadataWrite\(signalId, \{ gmgnPreBuy: gmgnPreBuyInfo \}\)/.test(eng),
                'FourMemeWssTradingEngine：gmgnPreBuy only 分支走排队写');
            ok(/async _updateSignalStatus[\s\S]{0,400}await pending;/.test(abs),
                'AbstractTradingEngine：_updateSignalStatus 入口等待排队链尾');
        }
    } finally {
        dbManager.getClient = origGetClient;
    }
    console.log(`\n全部通过：${passed} 项断言`);
}

main().catch((e) => { console.error('\n❌ ' + (e.stack || e.message)); process.exit(1); });
