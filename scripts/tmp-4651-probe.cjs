// TPA 优化案源探针：0x4651…7777 直线砸盘——事件 / 分类行 / tick 规模（单票小结果，本地可跑）
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');
const TOK = '0x4651d249efbfe7508456a3e4c13ec69926f77777';
(async () => {
  const db = dbManager.getClient();
  const { data: evs, error: e1 } = await db.from('wss_events').select('kind,block_time,block_number,platform,payload')
    .eq('token_address', TOK).order('block_time', { ascending: true }).limit(20);
  if (e1) console.log('events err', e1.message);
  for (const e of evs || []) {
    const p = e.payload || {};
    console.log(`[event] ${e.kind} ${e.block_time} blk=${e.block_number} platform=${e.platform} name=${p.name} symbol=${p.symbol} quote=${p.quote_token || ''} totalSupply=${p.totalSupply ?? p.total_supply ?? ''}`);
  }
  const { data: prof, error: e2 } = await db.from('token_profiles').select('*').eq('token_address', TOK);
  if (e2) console.log('profiles err', e2.message);
  console.log('\ntoken_profiles rows:', (prof || []).length);
  for (const r of prof || []) console.log(JSON.stringify(r, null, 1).slice(0, 4000));
  const { count, error: e3 } = await db.from('wss_price_ticks').select('id', { count: 'exact', head: true }).eq('token_address', TOK);
  if (e3) console.log('count err', e3.message);
  console.log('\ntick count:', count);
  const { data: first } = await db.from('wss_price_ticks').select('block_time').eq('token_address', TOK).order('block_time', { ascending: true }).limit(1);
  const { data: last } = await db.from('wss_price_ticks').select('block_time').eq('token_address', TOK).order('block_time', { ascending: false }).limit(1);
  console.log('first tick:', JSON.stringify(first), ' last tick:', JSON.stringify(last));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
