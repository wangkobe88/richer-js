require('dotenv').config({ path: './config/.env' });
const { CaseCollectionService } = require('../src/web/services/CaseCollectionService');
const COLLECTION = 'afd3c34f-19d7-431a-a13f-19d94f9aab0c';
const NOTES = [
  ['0x267ffd6fa690049b3680c1a156fbdca0d0f37777', '做市币'],
  ['0x2e001bae8b74fec10df94e25d365d61eb88d7777', '接受不买入'],
  ['0x2f28e1e2a9d300496c52e83c4a24cdb0bbf57777', '做市币'],
  ['0x47ebf80be2e14e161bd5034eb7502d7fa8ba7777', '做市币但是前期拉太高，接受不买入'],
  ['0x4e100865cdd6f5659b765dad11ffb24a670a7777', '做市币'],
  ['0x5e2d4b9ad7282558364220369320cab425a07777', '上涨回调（在某一价格区间），再上涨'],
  ['0x659e7ea146b430c79306158302a26ee3c62a7777', '上涨后浅回调'],
  ['0x78e7abbbf18d634a1a9167316a7351d1a4047777', '做市币'],
  ['0x7d94c57300e138814616edd181c2b6f6ff197777', '做市币'],
  ['0x8dc53d52c37818ef867cc98a97a7ec44eac67777', 'Tick 交易散点图与交易信号 图显示出了问题，X轴市值异常'],
  ['0x91159c731b5309cce8645670c7ca101952307777', 'X轴市值异常'],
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
