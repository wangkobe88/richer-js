require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const ADDR='0x7137d9cae598bc99c5ecd6a99d211c4093ec7777';
  const EXP='068306e0-4950-46fd-85b0-531a7798357b';
  const { data:sigs, error } = await c.from('strategy_signals').select('metadata').eq('experiment_id',EXP).eq('token_address',ADDR).eq('action','buy').eq('executed',true).maybeSingle();
  if(error) throw error;
  const m=sigs.metadata||{};
  const fc=m.factorCheck||{};
  console.log('factorCheck keys:', Object.keys(fc));
  console.log('arms 内容:', JSON.stringify(fc.arms));
  console.log('gates 数量:', (fc.gates||[]).length);
  console.log('gates 里的 group 分布:', [...new Set((fc.gates||[]).map(g=>g.group))]);
  console.log('gates 里的 id 列表:', (fc.gates||[]).map(g=>g.id).join(', '));
  // 找 mm_double_giant_block 相关的任何字段
  const fcStr = JSON.stringify(fc);
  console.log('factorCheck 里含 mm_double_giant_block?', fcStr.includes('mm_double_giant_block'));
  console.log('factorCheck 里含 mm_holder_stall?', fcStr.includes('mm_holder_stall'));
  // gateLayer 完整
  const gl=m.gateLayer||{};
  console.log('\ngateLayer keys:', Object.keys(gl));
  console.log('gateLayer.summary:', JSON.stringify(gl.summary));
  console.log('gateLayer 里含 mm_double_giant_block?', JSON.stringify(gl).includes('mm_double_giant_block'));
  // factorCheck 里所有含 mm_ 的字段
  const mmFields = {};
  const walk = (o, path) => { if(o&&typeof o==='object'){ for(const [k,v] of Object.entries(o)){ if(typeof k==='string' && k.startsWith('mm_')) mmFields[path+'.'+k]=(typeof v==='object'?JSON.stringify(v):v); if(v&&typeof v==='object') walk(v, path+'.'+k); } } };
  walk(fc, 'fc');
  walk(gl, 'gl');
  console.log('\n所有 mm_ 开头的字段:', JSON.stringify(mmFields, null, 1));
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
