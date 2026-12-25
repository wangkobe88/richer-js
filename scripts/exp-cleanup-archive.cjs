#!/usr/bin/env node
// 实验清理·第二步（182 跑，只读 + 写本地文件）：归档——实验整行（含 config）写 json 并打印 md5。
//   库里的信号 / 成交 / token 行不单独导出；分析时落盘的派生数据另行打 tar 放一起。
// 用法：RJ_ROOT=<工作树> node scripts/exp-cleanup-archive.cjs <第一步清单 json> <归档目录>
'use strict';
if (require.main === module) {
  const { runToolDispatch } = require('./lib/richer-tool-dispatch.cjs');
  const _dispatch = runToolDispatch({
    name: 'exp-cleanup-archive',
    wt: require('path').join(__dirname, '..'),
    argv: process.argv.slice(2),
    rustArgs: (args) => ['exp-cleanup-archive', ...args],
  });
  if (_dispatch.handled) process.exit(_dispatch.exitCode);
}
const path = require('path');
const fs = require('fs');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));
const { execFileSync } = require('child_process');
(async () => {
    const listFile = process.argv[2], archDir = process.argv[3];
    if (!listFile || !archDir) { console.error('用法：node scripts/exp-cleanup-archive.cjs <第一步清单 json> <归档目录>'); process.exit(2); }
    const listed = JSON.parse(fs.readFileSync(listFile, 'utf8'));
    const wantIds = listed.candidates.map((x) => x.id).sort();
    const db = dbManager.getClient();
    const rows = [];
    for (let i = 0; i < wantIds.length; i += 50) {
        const r = await db.from('experiments').select('*').in('id', wantIds.slice(i, i + 50));
        if (r.error) throw new Error(r.error.message);
        rows.push(...r.data);
    }
    if (rows.length !== wantIds.length) throw new Error(`归档行数 ${rows.length} ≠ 清单 ${wantIds.length}`);
    const ids = new Set(rows.map((x) => x.id));
    for (const id of wantIds) if (!ids.has(id)) throw new Error('清单里的实验不在库：' + id);
    fs.mkdirSync(archDir, { recursive: true });
    const file = path.join(archDir, 'experiments-archive.json');
    fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), match: listed.match, count: rows.length, experiments: rows }, null, 1));
    fs.copyFileSync(listFile, path.join(archDir, 'cleanup-list-step1.json'));
    const md5 = execFileSync('md5sum', [file]).toString().split(' ')[0];
    console.log(`ARCHIVE_OK ${rows.length} 行 → ${file}｜md5 ${md5}｜${fs.statSync(file).size} 字节`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
