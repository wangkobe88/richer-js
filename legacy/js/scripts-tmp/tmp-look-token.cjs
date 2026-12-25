require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const EXP='6139f3fe-30a0-4582-a3af-8aeeffc3a9fe';
  const ADDR='0x161f4cff6a89adc0a01cfdade9b18c06f0577777';
  const { data:sigs } = await c.from('strategy_signals').select('token_symbol,action,executed,created_at,metadata').eq('experiment_id',EXP).eq('token_address',ADDR).eq('action','buy').order('id',{ascending:true});
  console.log('BUY 信号数:', sigs.length);
  for(const s of sigs){
    const m=s.metadata||{};
    const pt=(m.pointType&&m.pointType.type)||'(none)';
    const gl=m.gateLayer||{};
    console.log(`\n=== ${s.executed?'EXEC':'BLOCK'} @ ${s.created_at} sym=${s.token_symbol} ===`);
    console.log('pointType:', pt);
    if(s.executed){
      const gates=(m.factorCheck&&m.factorCheck.gates)||[];
      for(const id of ['mm_giant_buy_block','mm_double_giant_block','mm_burst_then_dry','mm_fast_block_pull','mm_pulse_leg','mm_pure_pair_share','mm_holder_stall','mm_notorious_holder','mm_heavy_sell_pressure','mm_big_buyer_dumping']){
        const g=gates.find(x=>x.id===id);
        if(g) console.log(`  ${id}: hit=${g.hit} value=${JSON.stringify(g.value)}`);
      }
      // block 相关因子
      const tf=(m.pointType&&m.pointType.snapshot)||{};
      console.log('  snapshot block相关:', JSON.stringify({maxBlockBuyBnb:tf.maxBlockBuyBnb, top2BlockBuyBnb:tf.top2BlockBuyBnb, tradedBlkCount:tf.tradedBlkCount, minMaxBlockSpan:tf.minMaxBlockSpan, currentVsLaunchPct:tf.currentVsLaunchPct, tokenAgeSec:tf.tokenAgeSec, actTotalBnb:tf.actTotalBnb}));
    }
  }
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
