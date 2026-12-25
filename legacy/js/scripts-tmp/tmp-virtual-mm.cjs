require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const { data:sigs } = await c.from('strategy_signals').select('token_symbol,metadata').eq('experiment_id','7ffcee37-7b81-409b-89a6-d9424043ad1a').eq('action','buy').eq('executed',true).limit(5);
  for(const s of (sigs||[])){
    const m=s.metadata||{};
    const pt=(m.pointType&&m.pointType.type)||'';
    if(pt==='market_maker_regular_pit'){
      const gl=m.gateLayer||{};
      const arms=(gl.activation&&gl.activation.fpActiveArms)||[];
      console.log(`做市币信号 ${s.token_symbol}: fpActiveArms=${arms.length} 条`);
      console.log('  含 mm_double_giant_block?', arms.includes('mm_double_giant_block'));
      console.log('  含 mm_holder_stall?', arms.includes('mm_holder_stall'));
      console.log('  arms:', arms.join(','));
      break;
    }
  }
  // 也看 strategyResolved 的 pointTypes 是否有做市 policy
  const { data:e } = await c.from('experiments').select('config').eq('id','7ffcee37-7b81-409b-89a6-d9424043ad1a').maybeSingle();
  const sr=(e.config||{}).strategyResolved||{};
  console.log('\nstrategyResolved.modules:', JSON.stringify(sr.modules));
  console.log('strategyResolved.version:', sr.version);
  console.log('config.pointTypes present?', !!(e.config||{}).pointTypes);
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
