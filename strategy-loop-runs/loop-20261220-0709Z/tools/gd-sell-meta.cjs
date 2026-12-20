'use strict';
const path = require('path');
const REPO_ROOT = process.env.RJ_ROOT || '/home/ubuntu/richer-js-loop';
require(require.resolve('dotenv', { paths: [REPO_ROOT] })).config({ path: path.join(REPO_ROOT, 'config/.env') });
const { dbManager } = require(path.join(REPO_ROOT, 'src/services/dbManager.js'));
const IDS = [
  ['CHEPE-sell','b5c866ae-a329-40e2-80c7-a3dd7dcc7ff6'],
  ['Fsoul-sell','a75c7a9c-5188-4c37-83fc-d63f6c8a90f0'],
  ['串子-sell','7c2a1df1-f2e3-4053-94d5-d3c0361c18e8'],
  ['Devbuy-sell','0571d8e5-0423-4483-a47e-1bb6b4c70e4c'],
  ['CHEPE-blockF','ee3e37b4-fbcc-49a2-a359-837e05627ee1'],
  ['CHEPE-blockA','01ca0830-86a5-4743-93e6-f6be79895a33'],
  ['Fsoul-blockPL','44ba1933-3e07-44d7-b177-cc4b6ccef3bc'],
];
(async()=>{
  const db = dbManager.getClient();
  for (const [label,id] of IDS){
    const {data,error} = await db.from('strategy_signals').select('id,created_at,reason,metadata').eq('id',id).limit(1);
    if(error){console.log(label,'ERR',error.message);continue;}
    const m = data[0].metadata||{};
    const tf = m.trendFactors || {};
    const all = {...m, ...tf};
    const pickKeys = Object.keys(all).filter(k => /drawdown|highest|mcap|profit|price|fallLeg|entryAct|actTotal|tokenAge|chg5|currentVsLaunch|athVsLaunch|profitPercent/i.test(k));
    const pick = {}; for(const k of pickKeys) pick[k]=all[k];
    console.log('\n====',label,data[0].created_at,data[0].reason);
    console.log('keys',Object.keys(m).join(','));
    console.log('trendKeys',Object.keys(tf).join(','));
    console.log('pick',JSON.stringify(pick));
    if(m.sellDebounce) console.log('sellDebounce', JSON.stringify(m.sellDebounce));
    if(m.sellGateLayer) console.log('gateRows', JSON.stringify(m.sellGateLayer.rows.map(r=>({id:r.id,blocked:r.blocked,value:r.value,exempt:r.exempt}))).slice(0,1600));
  }
  process.exit(0);
})().catch(e=>{console.error(e.stack||e);process.exit(1);});
