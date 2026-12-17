'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');
const CASES = [
 ['dfe3d767-7019-4225-bdb8-f06cbffc7cd4','GOATKING','0xc7b16ad619d197cbeb8e1cc2de5ed37ce8377777'],
 ['a8b78b51-c35f-4e7f-ac14-55624454a262','Estela','0xe1f27b6bb6aef8851d1ebe11fe7fc1f3c92b7777'],
 ['a8b78b51-c35f-4e7f-ac14-55624454a262','BITCAT','0xb3dfde0fe1b676153814825a1c61687cda587777'],
 ['a8b78b51-c35f-4e7f-ac14-55624454a262','隐4','0x2862fbf52fa58ae445e87204618eb1f385aaffff'],
 ['2be7bf60-a088-4ac8-8650-eed685f50e07','YANG','0x37fa6a8f83aead55a6559d44107b7559526b7777'],
 ['2be7bf60-a088-4ac8-8650-eed685f50e07','吉儿羊','0x34fdcc82bbd498b7bf52ed9cef6678128fc37777'],
 ['2be7bf60-a088-4ac8-8650-eed685f50e07','SATOSHI','0x5c7af68211b5ed81b8d94c5a6d631b52cda07777'],
 ['e8ec4633-5ec0-4a14-8044-71cc9ff54541','Hater','0x531a51f4a40e04cb825e7fa44244e3ef7f097777'],
];
(async () => {
  const db = dbManager.getClient();
  const filters = /fall|chg|trend|drawdown|drop|peak|rise|slope|down|profit|price|mcap|swing|rsi|high/i;
  for (const [exp, sym, tok] of CASES) {
    const { data } = await db.from('strategy_signals').select('created_at,metadata').eq('experiment_id', exp).eq('token_address', tok).eq('action', 'sell').like('reason', '%首块买入钱包%').limit(1);
    const tf = data[0].metadata.trendFactors || {};
    const pick = {};
    for (const [k, v] of Object.entries(tf)) if (filters.test(k) && v !== null && v !== undefined) pick[k] = typeof v === 'number' ? Number(v.toFixed(3)) : v;
    console.log(`\n=== ${sym} (${data[0].created_at})`);
    console.log(JSON.stringify(pick));
  }
})().catch(e => { console.error(e); process.exit(1); }).finally(() => process.exit(0));
