require('dotenv').config({ path: './config/.env' });
const { CaseCollectionService } = require('../src/web/services/CaseCollectionService');
const COLLECTION = 'afd3c34f-19d7-431a-a13f-19d94f9aab0c';
const NOTES = [
  ['0x760c34f066aec4f70b02babdacee515f323f7777', '又是一个 dev 自买票，自买比例阈值是不是太低了，导致误伤'],
  ['0x796c6acc04db57c7524db7db951c69ffece37777', '感觉是有有钱的恶庄在操盘，低点买一点也是对的'],
  ['0x813b9c936c55f080500f4107d74a632679667777', '低活跃度臂为什么没激活？'],
  ['0x8b1848c394ad74c46989f0e715ebc7e250707777', '做市币'],
  ['0xacebf9fe9fdebcbfa6e73ff8074dc2f9fab07777', '做市币'],
  ['0xb08c82a40bea185a74d1662bdfd293a892a07777', '断流卖出有点早了'],
  ['0xb562dbd2ddb8061df36bad8e42e70b25cac7ffff', '恶庄币，拉盘太早太猛，不买'],
  ['0xbcff1e00b2d91e3d77168ea9fb89fc1aea9d7777', '机器参与过多的弱庄币，可买'],
  ['0xbf80d8fd5c6a9e5e11f558417d4f986399597777', '做市币（机器钱包多）'],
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
