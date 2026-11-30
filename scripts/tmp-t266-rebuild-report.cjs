#!/usr/bin/env node
/**
 * T266 token_profiles 重跑报告（182 跑；只读）：重跑前全表备份（NDJSON）vs 库里现行 bsc-v3 行
 *   1) 规模：备份行数 / 现行 bsc-v3 行数 / 其中备份里已有的 / 备份里没有的（新票）/ 备份里仍未重跑的
 *   2) 类别迁移矩阵（备份类别 → 现行类别）+ 两侧分布（只比「两边都有」的行）
 * 用法：node scripts/tmp-t266-rebuild-report.cjs [备份文件]
 *        缺省 /home/ubuntu/richer-js-t266/logs/token-profiles-before-t266-full.ndjson
 */
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const fs = require('fs');
const readline = require('readline');
const { dbManager } = require('../src/services/dbManager');
const { CLASSIFIER_VERSION } = require('./shared/token-classifier');
const BACKUP = process.argv[2] || '/home/ubuntu/richer-js-t266/logs/token-profiles-before-t266-full.ndjson';
const CATS = ['wash', 'high_mcap_wash', 'pump_dump', 'quality', 'high_mcap', 'normal', 'low_quality', 'low_activity'];

(async () => {
  const db = dbManager.getClient();
  const t0 = Date.now();
  const old = new Map();   // addr → { category, v, source }
  const byVer = {};
  const rl = readline.createInterface({ input: fs.createReadStream(BACKUP), crlfDelay: Infinity });
  for await (const l of rl) {
    if (!l) continue;
    const r = JSON.parse(l);
    old.set(r.token_address, { category: r.category, v: r.classifier_version, source: r.source, visFallback: r.category_visible_at && r.classified_at && String(r.category_visible_at).slice(0, 19) === String(r.classified_at).slice(0, 19) });
    const k = `${r.classifier_version}/${r.source}`;
    byVer[k] = (byVer[k] || 0) + 1;
  }
  console.log(`备份：${old.size} 行（${((Date.now() - t0) / 1000).toFixed(0)}s）按分类器版本/来源: ${JSON.stringify(byVer)}`);

  // 现行 bsc-v3 行：主键 keyset 分页
  const now = new Map();
  let last = null, pages = 0;
  for (;;) {
    let q = db.from('token_profiles').select('token_address,category,classifier_version,source,classified_at,category_visible_at,peak_mcap_usd,profile')
      .eq('classifier_version', CLASSIFIER_VERSION).order('token_address', { ascending: true }).limit(1000);
    if (last) q = q.gt('token_address', last);
    const { data, error } = await q;
    if (error) throw new Error('token_profiles 查询失败: ' + error.message);
    if (!data || !data.length) break;
    pages++;
    for (const r of data) {
      now.set(r.token_address, { category: r.category, source: r.source, at: r.classified_at, vis: r.category_visible_at, visFallback: r.category_visible_at && r.classified_at && String(r.category_visible_at).slice(0, 19) === String(r.classified_at).slice(0, 19), mcap: r.peak_mcap_usd,
        blockDump: !!(r.profile && r.profile.block_dump), flash: !!(r.profile && r.profile.flash_crash_period) });
    }
    last = data[data.length - 1].token_address;
    if (data.length < 1000) break;
  }
  console.log(`库里现行 ${CLASSIFIER_VERSION} 行：${now.size}（${pages} 页，${((Date.now() - t0) / 1000).toFixed(0)}s）`);

  // 1) 规模
  let inBoth = 0, newTok = 0, dump = 0, flash = 0, flashOrDump = 0;
  const atH = {};
  const oldDist = {}, newDist = {}, trans = {};
  let changed = 0;
  const toWashFrom = {}; let toWashTotal = 0, toWashDump = 0;
  for (const [a, n] of now) {
    if (old.has(a)) inBoth++; else newTok++;
    if (n.blockDump) dump++;
    if (n.flash) flash++;
    if (n.blockDump || n.flash) flashOrDump++;
    const h = String(n.at || '').slice(0, 13);
    atH[h] = (atH[h] || 0) + 1;
    const o = old.get(a);
    if (!o) continue;
    oldDist[o.category] = (oldDist[o.category] || 0) + 1;
    newDist[n.category] = (newDist[n.category] || 0) + 1;
    if (o.category !== n.category) changed++;
    const k = `${o.category} → ${n.category}`;
    trans[k] = (trans[k] || 0) + 1;
    if (n.category === 'wash' && o.category !== 'wash') { toWashTotal++; if (n.blockDump) toWashDump++; toWashFrom[o.category] = (toWashFrom[o.category] || 0) + 1; }
  }
  console.log('\n══ 1) 规模 ══');
  console.log(`   备份 ${old.size} 行 | 现行 ${CLASSIFIER_VERSION} ${now.size} 行 = 备份里已有的 ${inBoth} + 备份里没有的（新票）${newTok} | 备份里仍是旧版的 ${old.size - inBoth}`);
  console.log(`   现行行里：带块砸盘段 ${dump} / 带闪崩段 ${flash} / 带任一砸盘归因段 ${flashOrDump}`);
  console.log(`   现行行 classified_at 小时分布（UTC）: ${Object.entries(atH).sort().map(([h, n]) => `${h} ${n}`).join(' | ')}`);
  // 可见时刻回退（无空窗 → category_visible_at = classified_at）：回测 as-of 对齐下这些票的类别在买入时刻「尚未可见」
  let visFbNew = 0, visFbOld = 0, visMoved = 0;
  const visFbNewByCat = {};
  for (const [a, n] of now) {
    if (n.visFallback) { visFbNew++; visFbNewByCat[n.category] = (visFbNewByCat[n.category] || 0) + 1; }
    const o = old.get(a);
    if (o && o.visFallback) visFbOld++;
    if (o && !o.visFallback && n.visFallback) visMoved++;
    void a;
  }
  console.log(`   可见时刻走回退（无空窗 → =classified_at）的行：现行 ${visFbNew}（${JSON.stringify(visFbNewByCat)}）| 备份里同为回退 ${visFbOld} | 备份有真实空窗可见时刻、现行反而回退 ${visMoved}`);

  // 2) 迁移矩阵
  // 全表现状：现行 bsc-v3 全部分布 + 备份里未重跑（仍 bsc-v2）行的分布
  const curAll = {}; for (const n of now.values()) curAll[n.category] = (curAll[n.category] || 0) + 1;
  const leftOld = {}; for (const [a2, o] of old) if (!now.has(a2)) leftOld[o.category] = (leftOld[o.category] || 0) + 1;
  console.log(`   现行 ${CLASSIFIER_VERSION} 全部 ${now.size} 行分布: ${CATS.map((c) => `${c} ${curAll[c] || 0}`).join(' / ')}`);
  console.log(`   备份里未重跑（仍旧版）${old.size - inBoth} 行分布: ${CATS.map((c) => `${c} ${leftOld[c] || 0}`).join(' / ')} | 全表合计 ${old.size + newTok} 行`);
  console.log(`\n══ 2) 类别迁移（只比两边都有的 ${inBoth} 行）══`);
  console.log(`   类别变化 ${changed}（${(changed / inBoth * 100).toFixed(2)}%）`);
  console.log(`   ${'类别'.padEnd(16)}${'重跑前'.padStart(9)}${'现行'.padStart(9)}${'变化'.padStart(10)}`);
  for (const c of CATS) {
    const d = (newDist[c] || 0) - (oldDist[c] || 0);
    console.log(`   ${c.padEnd(16)}${String(oldDist[c] || 0).padStart(9)}${String(newDist[c] || 0).padStart(9)}${((d >= 0 ? '+' : '') + d).padStart(10)}`);
  }
  console.log(`   ${'合计'.padEnd(16)}${String(inBoth).padStart(9)}${String(inBoth).padStart(9)}`);
  const other = Object.keys({ ...oldDist, ...newDist }).filter((c) => !CATS.includes(c));
  if (other.length) console.log(`   清单外类别: ${JSON.stringify(other.map((c) => [c, oldDist[c] || 0, newDist[c] || 0]))}`);
  console.log('   迁移（原 → 现行，≥20 行）:');
  for (const [k, n] of Object.entries(trans).filter(([k]) => k.split(' → ')[0] !== k.split(' → ')[1]).sort((a, b) => b[1] - a[1])) {
    if (n >= 20) console.log(`     ${k.padEnd(34)} ${String(n).padStart(7)}`);
  }
  console.log(`   新转 wash ${toWashTotal}（其中带块砸盘段 ${toWashDump}）按原类别: ${JSON.stringify(Object.entries(toWashFrom).sort((x, y) => y[1] - x[1]))}`);
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
