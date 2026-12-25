#!/usr/bin/env node
// token_profiles 全表备份（182 跑；只读）——T266 以 --days 重跑前的留档：主键 keyset 分页，逐页追加 NDJSON
// 用法：node scripts/tmp-t266-backup-profiles.cjs [输出路径]
//        缺省 /home/ubuntu/richer-js-t266/logs/token-profiles-before-t266-full.ndjson
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const fs = require('fs');
const { dbManager } = require('../src/services/dbManager');
const OUT = process.argv[2] || '/home/ubuntu/richer-js-t266/logs/token-profiles-before-t266-full.ndjson';
(async () => {
  const db = dbManager.getClient();
  if (fs.existsSync(OUT)) throw new Error(`备份文件已存在，拒绝覆盖: ${OUT}`);
  const t0 = Date.now();
  let last = null, rows = 0, pages = 0;
  const vers = {};
  for (;;) {
    let q = db.from('token_profiles').select('*').order('token_address', { ascending: true }).limit(1000);
    if (last) q = q.gt('token_address', last);
    const { data, error } = await q;
    if (error) throw new Error('token_profiles 备份查询失败: ' + error.message);
    if (!data || !data.length) break;
    fs.appendFileSync(OUT, data.map((r) => JSON.stringify(r)).join('\n') + '\n');
    rows += data.length; pages++;
    for (const r of data) vers[`${r.category}/${r.classifier_version}/${r.source}`] = (vers[`${r.category}/${r.classifier_version}/${r.source}`] || 0) + 1;
    last = data[data.length - 1].token_address;
    if (pages % 50 === 0) console.log(`  已备份 ${rows} 行（${pages} 页，${((Date.now() - t0) / 1000).toFixed(0)}s）`);
    if (data.length < 1000) break;
  }
  console.log(`备份完成：${rows} 行 / ${pages} 页 / ${fs.statSync(OUT).size} bytes → ${OUT}（${((Date.now() - t0) / 1000).toFixed(0)}s）`);
  console.log('分布:', JSON.stringify(Object.entries(vers).sort((a, b) => b[1] - a[1])));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
