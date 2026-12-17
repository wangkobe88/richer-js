require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const ids = {
    'w4基线 068306e0': '068306e0-4950-46fd-85b0-531a7798357b',
    'w1基线 e3dd7b72': 'e3dd7b72-4cd0-4508-b592-f2214748d241',
    'w2基线 09bac035': '09bac035-00d3-4822-83fb-637823d8d423',
    'w3基线 2f53059e': '2f53059e-4508-45d8-854f-6973248a597d',
    'w4 riseleg b1011f36': 'b1011f36-8c4f-4d93-9eb1-3985597d5216',
    'w4 nodbg 6139f3fe': '6139f3fe-30a0-4582-a3af-8aeeffc3a9fe',
    'w1 riseleg 0c48211d': '0c48211d-5bba-4d0e-8cff-9dc3ecc84cc0',
    'w2 riseleg de11f131': 'de11f131-a717-4881-9d7a-7c1e1542f739',
    'w3 riseleg 76e0bd61': '76e0bd61-f43c-42c3-b83b-5e81afa53b22',
    '虚拟 7ffcee37': '7ffcee37-7b81-409b-89a6-d9424043ad1a',
    '虚拟 e1d945d7': 'e1d945d7',  // 需确认完整 id
  };
  for(const [label,id] of Object.entries(ids)){
    if(id.length<30){ console.log(label, '=> 未提供完整 id，跳过'); continue; }
    const { data, error } = await c.from('experiments').select('experiment_name,status,config').eq('id',id).maybeSingle();
    if(error) throw error;
    if(!data) console.log(label, '=> ❌ MISSING（已删）');
    else {
      const sr=(data.config||{}).strategyResolved||{};
      console.log(label, '=>', data.status, '|', data.experiment_name, '| PT', (sr.modules&&sr.modules.pointType)||'?');
    }
  }
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
