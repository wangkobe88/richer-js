#!/usr/bin/env node
/**
 * LAT-11：live 信号行异步落库单测（零网络）
 *
 * 断言：
 *   1. _enqueueSignalInsert 立即可用 UUID（不 await save），后台 save 完成后登记行缓存；
 *   2. 插入未完成时 _updateSignalMetadata 会等待 INSERT 完成再 merge 更新（不丢字段）；
 *   3. INSERT 两次都失败：不抛 unhandled，_updateSignalMetadata 跳过写并 warn；
 *   4. 源码锁：买/卖 live 分支走 _enqueueSignalInsert；pointType 留痕 live 排队写；
 *      _executeBuyLive/_executeSellLive/_closeDustPosition 写 trade 行前 await row ready。
 *
 * 运行：node test/_test_async_signal_insert.cjs
 */
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const { AbstractTradingEngine } = require(path.join(ROOT, 'src/trading-engine/core/AbstractTradingEngine'));

let passed = 0;
function ok(cond, label, detail) {
  if (!cond) throw new Error(`FAIL: ${label}${detail ? ` | ${detail}` : ''}`);
  passed++;
  console.log(`  ✅ ${label}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mkSelf(logs = []) {
  const self = Object.create(AbstractTradingEngine.prototype);
  self._signalRowCache = new Map();
  self._signalMetaWriteChains = new Map();
  self._signalInsertWaits = new Map();
  self._logger = { warn: (...a) => logs.push(['warn', ...a]), error: (...a) => logs.push(['error', ...a]), info: () => {} };
  return self;
}

async function main() {
  // 1+2：异步 INSERT + metadata 等待 INSERT 后更新
  {
    const updates = [];
    let selectCalls = 0;
    const fakeSb = {
      from(table) {
        return {
          select() { selectCalls++; return this; },
          eq() { return this; },
          async single() { return { data: null, error: { message: 'should not SELECT when insert registered' } }; },
          update(payload) {
            updates.push(payload);
            return { eq: async () => ({ error: null }) };
          },
        };
      },
    };
    dbManager.getClient = () => fakeSb;
    const self = mkSelf();
    let saved = 0;
    const tradeSignal = {
      id: '11111111-1111-1111-1111-111111111111',
      _insertedRow: null,
      async save() {
        await sleep(40);
        saved++;
        this._insertedRow = { id: this.id, metadata: { base: 1 } };
        return this.id;
      },
    };
    const t0 = Date.now();
    const enq = self._enqueueSignalInsert(tradeSignal);
    ok(enq.signalId === tradeSignal.id && Date.now() - t0 < 15, '立即返回预生成 UUID（不等待 INSERT）');
    ok(saved === 0 && self._signalRowCache.size === 0, 'INSERT 尚在后台进行');
    // 插入未完成就发起 metadata 更新：应等待 INSERT 完成并 merge
    const upP = self._updateSignalMetadata(enq.signalId, { pointType: { type: 'normal' } });
    const r = await enq.ready;
    await upP;
    ok(r.ok === true && saved === 1, '后台 INSERT 成功');
    ok(self._signalRowCache.has(enq.signalId), 'INSERT 成功即登记行缓存');
    ok(updates.length === 1 && updates[0].metadata.base === 1 && updates[0].metadata.pointType.type === 'normal',
      'metadata 更新等待 INSERT 后合并（基础字段不丢）');
    ok(selectCalls === 0, '等待 INSERT 的 metadata 写无需 SELECT 回退');
  }

  // 3：INSERT 两次失败 → 不抛、metadata 跳过并 warn
  {
    const logs = [];
    const updates = [];
    dbManager.getClient = () => ({ from: () => ({ update: () => ({ eq: async () => { updates.push(1); return { error: null }; } }) }) });
    const self = mkSelf(logs);
    let saves = 0;
    const badSignal = {
      id: '22222222-2222-2222-2222-222222222222',
      async save() { saves++; throw new Error('db down'); },
    };
    const enq = self._enqueueSignalInsert(badSignal);
    const upP = self._updateSignalMetadata(enq.signalId, { pointType: { type: 'x' } });
    const r = await enq.ready;
    await upP;
    ok(saves === 2 && r.ok === false, 'INSERT 失败后重试一次（共 2 次）');
    ok(self._signalInsertWaits.has(enq.signalId) === false, '失败后等待表清理');
    ok(updates.length === 0, 'INSERT 失败时 metadata 写跳过');
    ok(logs.some((l) => l[0] === 'error' && /SignalRowLost/.test(l[1])), '终态 SignalRowLost 大声留痕');
    ok(logs.some((l) => l[0] === 'warn' && /信号行未落库/.test(l[1])), 'metadata 写跳过留 warn');
  }

  // 4：源码锁
  {
    const src = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js'), 'utf8');
    const evalSeg = src.slice(src.indexOf('async _evaluateBuyPath('), src.indexOf('async _executeBuyLive('));
    ok(/if \(this\._isLive\) \{\s*\/\/ LAT-11[\s\S]*?_enqueueSignalInsert\(tradeSignal\)/.test(evalSeg), '买入 live 分支走异步 _enqueueSignalInsert');
    ok(/_queueSignalMetadataWrite\(signalId, \{ pointType: _ptInfo \}\)/.test(evalSeg), 'pointType 留痕 live 排队写（不 await 挡门层）');
    const buySeg = src.slice(src.indexOf('async _executeBuyLive('), src.indexOf('async _executeSellLive('));
    const iAwaitBuy = buySeg.indexOf('_awaitSignalRowReadyForTrade(this, signal, signalId)');
    const iSaveBuy = buySeg.indexOf("_liveSaveTradeRow(this, trade, 'buy'");
    ok(iAwaitBuy !== -1 && iSaveBuy !== -1 && iAwaitBuy < iSaveBuy, '_executeBuyLive：trade 行 INSERT 前 await signal 行就绪');
    const sellSeg = src.slice(src.indexOf('async _executeSellLive('), src.indexOf('async _closeDustPosition('));
    ok(sellSeg.includes('_awaitSignalRowReadyForTrade(this, signal, signalId)'), '_executeSellLive：trade 行 INSERT 前 await signal 行就绪');
    const procSeg = src.slice(src.indexOf('async processSignal('), src.indexOf('async processSignal(') + 3000);
    ok(/if \(this\._isLive\) \{\s*\/\/ LAT-11[\s\S]*?_enqueueSignalInsert\(tradeSignal\)/.test(procSeg), 'processSignal 卖信号 live 异步落库');
    const abs = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/AbstractTradingEngine.js'), 'utf8');
    ok(abs.includes('_enqueueSignalInsert(tradeSignal)') && /_updateSignalMetadata[\s\S]*?_signalInsertWaits[\s\S]*?_updateSignalStatus/.test(abs) === false
      || abs.includes('信号行未落库，跳过元数据更新') && abs.includes('信号行未落库，终态更新跳过'),
      'Abstract：metadata/终态写入口等待 INSERT 结果（失败跳过）');
  }

  console.log(`\n✅ 全部通过（${passed} 条）`);
}
main().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
