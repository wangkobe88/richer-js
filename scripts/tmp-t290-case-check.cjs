#!/usr/bin/env node
// T290 一次性核对：案源 김마니 0xaea8666d…7777 链上真序 ticks 喂进真实 FA，在买点时刻读两个集中度键
// 数据：/tmp/aea8-focus/ticks-chain.json（本地单票读取落盘；无则跳过）
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FourMemeFactorAggregator = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const FILE = process.argv[2] || '/tmp/aea8-focus/ticks-chain.json';
if (!fs.existsSync(FILE)) { console.log('no ticks file, skip'); process.exit(0); }
const rows = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const ADDR = '0xaea8666dbc035782fb71b0704c0a58d7533e7777';
const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
fa.registerToken(ADDR, { createdAtMs: new Date(rows[0].block_time).getTime(), totalSupply: 1e9, symbol: 'KMM', creatorAddress: null, platform: 'flap' });
let fed = 0;
for (const r of rows) {
    if (!(r.bnb_amount >= 0.002)) continue; // 可靠价入链门
    fa.processTick({ token_address: ADDR, trade_type: r.trade_type, trader_address: r.trader_address, sender_address: r.sender_address,
        price_bnb: r.price_bnb, price_usd: r.price_usd, bnb_amount: r.bnb_amount, token_amount: 0, block_number: r.block_number,
        timestamp: new Date(r.block_time).getTime(), tx_hash: r.tx_hash, log_index: r.log_index });
    fed++;
    const f = fa.buildFactorMap(ADDR, new Date(r.block_time).getTime() + 200);
    if (new Date(r.block_time).toISOString().slice(11, 19) >= '14:51:40') {
        console.log(new Date(r.block_time).toISOString().slice(11, 19), r.trade_type.padEnd(4), 'leg', f.riseLegSec, 'ampl', f.riseLegAmplPct, '| 起点切', f.riseConcentrationPct, '| 终点切', f.riseConcentrationEndPct, '| surge', f.surgeStartSec, '| 末3秒', f.riseLegTailJumpSharePct);
    }
}
console.log('fed', fed, '| keys has EndPct:', fa.getFactorKeys().has('riseConcentrationEndPct'));
