require('dotenv').config({ path: './config/.env' });
const { CaseCollectionService } = require('../src/web/services/CaseCollectionService');
const COLLECTION = 'afd3c34f-19d7-431a-a13f-19d94f9aab0c';
const NOTES = [
  ['0xc71697ea2cac357d16284a7b8be9712b28a97777', '机器钱包参与多的做市币（上涨后不砸轻度回调）'],
  ['0xc924653a5e70fffee9f4ed2b1a99f9be952d7777', '做市币'],
  ['0xd6f216716ae9f4ac97950e70322bb8c9d4037777', '热门+做市币，前期慢发育'],
  ['0xd716fcdf4b598a1b4bc4d52050f17ef1f98c7777', '机器钱包参与多的做市币'],
  ['0xd80b3795569b29ad593d51f565002cb8d9557777', '做市币'],
  ['0xfd029bac560232f470fdea64a613c32162c87777', '做市币，同样前期有一个拉升浅回调期'],
  ['0x1119c4222327c428568d3fd6fe99fc8f6f097777', '做市币'],
  ['0x16d2577987bc16e06ac9c56566393a5ffb557777', '做市币'],
  ['0x1c61595724a8e8aa3b57fd5743a129d92fd37777', '做市币'],
];
(async () => {
  const svc = new CaseCollectionService();
  let ok = 0;
  for (const [addr, note] of NOTES) {
    try { await svc.updateTokenNote(COLLECTION, addr, { note }); ok++; console.log('OK', addr.slice(0, 10)); }
    catch (e) { console.error('FAILED', addr, e.message); }
  }
  const { data: rows } = await svc._client().from('case_collection_tokens')
    .select('token_address, note').eq('collection_id', COLLECTION)
    .in('token_address', NOTES.map(n => n[0]));
  console.log(`\n== 回读核对（${ok}/${NOTES.length}）==`);
  for (const r of (rows || [])) console.log('  ', r.token_address.slice(0, 10), '→', r.note);
  process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
