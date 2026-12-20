#!/usr/bin/env node
'use strict';
const path = require('path');
const REPO_ROOT = process.env.RJ_ROOT || '/home/ubuntu/richer-js-loop';
require(require.resolve('dotenv', { paths: [REPO_ROOT] })).config({ path: path.join(REPO_ROOT, 'config/.env') });
const { dbManager } = require(path.join(REPO_ROOT, 'src/services/dbManager.js'));
const TOKENS = [
  ['CHEPE','0x89a2b755de7dd7a4623e7da16d412bab83e17777','fdb6000c-a271-4fe5-b7a3-9359f9058ed0'],
  ['Fsoul','0x410c436566de602735fce487de9cb5840ee07777','fdb6000c-a271-4fe5-b7a3-9359f9058ed0'],
  ['串子','0x6a84438a4b7551529669564022dff424ccd17777','d079d883-5839-4c73-8844-36731ae01884'],
  ['Devbuy','0x870724bf35cd8c773b619e29d95b9b1566327777','d079d883-5839-4c73-8844-36731ae01884'],
  ['KATAKANA','0xcaa0386fe5553bf5385888ae3ce1bb86a6b27777','356cf6cc-20b2-4dda-b0b3-00708fa50249'],
];
(async () => {
  const db = dbManager.getClient();
  for (const [sym, addr, expId] of TOKENS) {
    const { data, error } = await db.from('strategy_signals')
      .select('id,signal_type,action,created_at,executed,reason,metadata')
      .eq('experiment_id', expId).eq('token_address', addr).order('created_at', { ascending: true });
    if (error) { console.error(sym, error.message); continue; }
    const rows = (data || []).filter(s => s.executed === true || s.action === 'sell');
    console.log('\n=====', sym, 'rows', data.length, 'filtered', rows.length);
    for (const s of rows) {
      const m = s.metadata || {};
      const tf = m.triggerFactors || m.factors || {};
      const keys = ['drawdownFromHighestSinceLastBuy','mcapPeakBnb','marketCap','profitPercent','highestSinceLastBuy','peakProfitPct','tokenAgeSec','currentVsLaunchPct','athVsLaunchPct','sellDebounce','sellPointType','sellGateLayer','pointType','burstCooldownArm','triggerType','price','buyPrice'];
      const pick = {};
      for (const k of keys) if (m[k] !== undefined) pick[k] = m[k];
      console.log(JSON.stringify({ id: s.id, type: s.signal_type, action: s.action, at: s.created_at, exec: s.executed, reason: s.reason, price: (s.metadata||{}).price, strategyName: (s.metadata||{}).strategyName,
        mDrawdown: tf.drawdownFromHighestSinceLastBuy, mMarketCap: tf.marketCap, mMcapPeak: tf.mcapPeakBnb, mProfit: tf.profitPercent, mAge: tf.tokenAgeSec,
        sellDebounce: m.sellDebounce, sellPointType: m.sellPointType && { type: m.sellPointType.type || m.sellPointType }, mdKeys: Object.keys(m),
        metaPick: pick }, null, 0).slice(0, 2400));
    }
    const { data: tr } = await db.from('trades').select('id,direction,input_amount,output_amount,unit_price,created_at,metadata').eq('experiment_id', expId).eq('token_address', addr);
    console.log('TRADES', JSON.stringify((tr||[]).map(t => ({ dir: t.direction, in: t.input_amount, out: t.output_amount, unit: t.unit_price, at: t.created_at, meta: t.metadata && {cardTrade:t.metadata.cardTrade, pointType:t.metadata.pointType, price:t.metadata.price, sellDebounce:t.metadata.sellDebounce, exitKind:t.metadata.exitKind} }))));
  }
  process.exit(0);
})().catch(e => { console.error(e.stack || e); process.exit(1); });
