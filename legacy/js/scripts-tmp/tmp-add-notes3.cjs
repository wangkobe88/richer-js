require('dotenv').config({ path: './config/.env' });
const { CaseCollectionService } = require('../src/web/services/CaseCollectionService');
const COLLECTION = 'afd3c34f-19d7-431a-a13f-19d94f9aab0c';
const NOTES = [
  ['0x4cd2d5fa2c193e5e93d443bb5ab4ba718fd27777', '做市币'],
  ['0x515d1185fd48dc68a5669f5236380c3fc4487777', '做市币'],
  ['0x53304d8e81149d1dd17dd9a5e27d6b79ef887777', '高热/轻度做市的味道，特征在于价格拉上来后好久不砸，仅仅浅回调'],
  ['0x56730f92c08ff74e0c5dc27689117cbb0a5d7777', '重新review一下 dev 持仓很大后全部卖出的情况，似乎这也是庄进行对倒交易的常用手法'],
  ['0x59931db399425ec1cc6f2e152ea56bce52d97777', '盘形太恶心，接受不买入'],
  ['0x61000ad14b20f6089cb0704de5fce89732697777', '机器钱包参与很多的弱庄币，接受不买入'],
  ['0x648da877ad02a001f8ec7a7025c082d008b27777', '做市币'],
  ['0x6a1ace4d993ba17b724f1a1dfa983cc43cbb4444', '拉盘太快，接受不买入'],
  ['0x74acbcce8f628f83db166340acaf279337e57777', '轻度做市+热门币，上涨后长期不砸，轻度回调'],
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
  console.log(`\n== 回读核对（${ok}/${NOTES.length} 写入成功）==`);
  for (const r of (rows || [])) console.log('  ', r.token_address.slice(0, 10), '→', r.note);
  process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
