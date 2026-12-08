#!/usr/bin/env node
// ============================================================================
// 做市币识别·新旧形态差异研究——数据快照（只读，182 跑；2026-12-08）
//   把研究需要的表数据按 keyset 分页拉成 jsonl.gz，供离线 FA 重放用。
//   任何一步查询失败即 throw（不重试、不吞错）；行数对账不过即非零退出。
//
//   产物（OUT 目录）：
//     collections.json                 case_collections 全表
//     members.jsonl.gz                 case_collection_tokens 全表（备注 + token_meta）
//     case-ticks-<cid8>.jsonl.gz       指定集合的 case_ticks
//     case-events-<cid8>.jsonl.gz      指定集合的 case_events
//     wss-ticks-new.jsonl.gz           wss_price_ticks id >= TICK_ID_LO（恢复虚拟盘后的新数据）
//     wss-events-new.jsonl.gz          wss_events（非 heartbeat）block_time >= EVT_SINCE
//     profiles.jsonl.gz                新数据 token 的 token_profiles 行
//
//   用法：OUT=/home/ubuntu/mmstudy-data node scripts/mm-shape-study/dump.cjs [--skip-collections a,b]
// ============================================================================
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
require('dotenv').config({ path: path.join(__dirname, '../../config/.env') });
const { dbManager } = require('../../src/services/dbManager.js');

const OUT = process.env.OUT || '/home/ubuntu/mmstudy-data';
const TICK_ID_LO = 11267622; // 2026-12-05 03:19:37 首行（wss-ticks-retention-state）
const EVT_SINCE = '2026-12-05T00:00:00Z';
const TICK_COLS = 'id, token_address, tx_hash, log_index, trade_type, trader_address, sender_address, price_bnb, bnb_amount, token_amount, price_outlier, block_number, block_time, received_at, platform, quote_token';

fs.mkdirSync(OUT, { recursive: true });

function openGz(name) {
  const file = path.join(OUT, name);
  const out = fs.createWriteStream(file);
  const gz = zlib.createGzip({ level: 6 });
  gz.pipe(out);
  return { gz, file, out };
}
function writeLine(s, obj) { s.gz.write(JSON.stringify(obj) + '\n'); }
function closeGz(s) {
  // 标准收尾：只 end 源，由 pipe 自动 end 目的地，等目标 'finish'（数据已交给系统）。
  // ⚠首版在 gz.end 回调里手动 out.end(cb)=读侧尚未推完就结束目标文件 → 最后一个文件被截断（profiles.jsonl.gz 缺尾）
  return new Promise((res, rej) => {
    s.out.on('finish', () => res());
    s.out.on('error', rej);
    s.gz.on('error', rej);
    s.gz.end();
  });
}
function must(data, error, label) {
  if (error) throw new Error(`${label} 查询失败: ${error.message} (code=${error.code || '?'})`);
  return data || [];
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const db = dbManager.getClient();
  const t0 = Date.now();
  const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
  const argv = process.argv.slice(2);
  const skipIdx = argv.indexOf('--skip-collections');
  const skipCols = skipIdx >= 0 ? new Set((argv[skipIdx + 1] || '').split(',').map((s) => s.trim()).filter(Boolean)) : new Set();
  const onlyIdx = argv.indexOf('--only');
  const only = onlyIdx >= 0 ? new Set((argv[onlyIdx + 1] || '').split(',').map((s) => s.trim()).filter(Boolean)) : null;
  const want = (k) => !only || only.has(k);
  let newAddrs = new Set();
  // --addrs-from-dump：从 OUT 目录已有的 wss-ticks-new / wss-events-new 快照重建地址集（只重跑 profiles 时用）
  if (argv.includes('--addrs-from-dump')) {
    const seen = new Set();
    const tickFile = path.join(OUT, 'wss-ticks-new.jsonl.gz');
    if (fs.existsSync(tickFile)) {
      await new Promise((res, rej) => {
        const rl = require('readline').createInterface({ input: fs.createReadStream(tickFile).pipe(zlib.createGunzip()) });
        rl.on('line', (l) => { try { const r = JSON.parse(l); if (r.token_address) seen.add(r.token_address); } catch (e) { /* 截断行忽略 */ } });
        rl.on('close', res); rl.on('error', rej);
      });
    }
    log(`--addrs-from-dump：wss-ticks-new 里 distinct token=${seen.size}`);
    const evtFile = path.join(OUT, 'wss-events-new.jsonl.gz');
    if (fs.existsSync(evtFile)) {
      await new Promise((res, rej) => {
        const rl = require('readline').createInterface({ input: fs.createReadStream(evtFile).pipe(zlib.createGunzip()) });
        rl.on('line', (l) => { try { const r = JSON.parse(l); if (r.token_address) seen.add(r.token_address); } catch (e) { /* 忽略 */ } });
        rl.on('close', res); rl.on('error', rej);
      });
    }
    log(`  并入 wss-events-new 后 distinct token=${seen.size}`);
    newAddrs = seen;
  }

  // ── 1) case_collections 全表 ──
  const colRes = await db.from('case_collections').select('*').order('id');
  if (colRes.error) throw new Error('case_collections 查询失败: ' + colRes.error.message);
  const collections = colRes.data || [];
  fs.writeFileSync(path.join(OUT, 'collections.json'), JSON.stringify(collections, null, 1));
  log(`case_collections ${collections.length} 个`);
  for (const c of collections) console.log(`   ${c.id.slice(0, 8)}  ${c.name}  ${(c.description || '').slice(0, 60)}`);

  // ── 2) case_collection_tokens 全表（keyset by id）──
  {
    const s = openGz('members.jsonl.gz');
    let cur = '00000000-0000-0000-0000-000000000000', n = 0, pages = 0;
    for (;;) {
      const { data, error } = await db.from('case_collection_tokens')
        .select('id, collection_id, token_address, platform, note, token_meta, sync_state, tick_count, event_count, added_at, last_synced_at')
        .gt('id', cur).order('id').limit(1000);
      must(data, error, 'case_collection_tokens');
      for (const r of data) { writeLine(s, r); cur = r.id; }
      n += data.length; pages++;
      if (data.length < 1000) break;
      if (pages > 200) throw new Error('case_collection_tokens 翻页数超限');
    }
    await closeGz(s);
    log(`case_collection_tokens ${n} 行`);
  }

  // ── 3) 指定集合的 case_ticks / case_events ──
  for (const c of collections) {
    const cid8 = c.id.slice(0, 8);
    if (skipCols.has(cid8)) { log(`跳过集合 ${cid8}（--skip-collections）`); continue; }
    if (!want('case-ticks') && !want('case')) continue;
    // ticks
    {
      const cntRes = await db.from('case_ticks').select('id', { count: 'exact', head: true }).eq('collection_id', c.id);
      if (cntRes.error) throw new Error(`case_ticks count 失败 ${cid8}: ` + cntRes.error.message);
      const expect = cntRes.count;
      const s = openGz(`case-ticks-${cid8}.jsonl.gz`);
      let cur = 0, n = 0, pages = 0;
      for (;;) {
        const { data, error } = await db.from('case_ticks')
          .select('id, token_address, tx_hash, log_index, trade_type, trader_address, sender_address, price_bnb, bnb_amount, token_amount, price_outlier, block_number, block_time, received_at, platform, quote_token')
          .eq('collection_id', c.id).gt('id', cur).order('id').limit(1000); // PostgREST max-rows=1000：页长写死 1000
        must(data, error, `case_ticks ${cid8}`);
        for (const r of data) { writeLine(s, r); cur = r.id; }
        n += data.length; pages++;
        if (data.length < 1000) break;
        if (pages > 2000) throw new Error(`case_ticks ${cid8} 翻页数超限`);
        if (pages % 50 === 0) { log(`  case_ticks ${cid8} ${n} 行…`); await sleep(50); }
      }
      await closeGz(s);
      log(`case_ticks ${cid8}（${c.name}）${n} 行（count exact=${expect}）`);
      if (n !== expect) throw new Error(`case_ticks ${cid8} 行数对账失败：dump ${n} != count ${expect}`);
    }
    // events
    {
      const cntRes = await db.from('case_events').select('id', { count: 'exact', head: true }).eq('collection_id', c.id);
      if (cntRes.error) throw new Error(`case_events count 失败 ${cid8}: ` + cntRes.error.message);
      const expect = cntRes.count;
      const s = openGz(`case-events-${cid8}.jsonl.gz`);
      let cur = 0, n = 0, pages = 0;
      for (;;) {
        const { data, error } = await db.from('case_events')
          .select('id, token_address, kind, platform, payload, block_time')
          .eq('collection_id', c.id).gt('id', cur).order('id').limit(1000); // PostgREST max-rows=1000：页长写死 1000
        must(data, error, `case_events ${cid8}`);
        for (const r of data) { writeLine(s, r); cur = r.id; }
        n += data.length; pages++;
        if (data.length < 1000) break;
        if (pages > 500) throw new Error(`case_events ${cid8} 翻页数超限`);
      }
      await closeGz(s);
      log(`case_events ${cid8} ${n} 行（count exact=${expect}）`);
      if (n !== expect) throw new Error(`case_events ${cid8} 行数对账失败：dump ${n} != count ${expect}`);
    }
  }

  // ── 4) wss_price_ticks 新数据区（keyset by id）──
  if (want('wss-ticks')) {
    const cntRes = await db.from('wss_price_ticks').select('id', { count: 'exact', head: true }).gte('id', TICK_ID_LO);
    if (cntRes.error) throw new Error('wss_price_ticks count 失败: ' + cntRes.error.message);
    const expect = cntRes.count;
    const s = openGz('wss-ticks-new.jsonl.gz');
    let cur = TICK_ID_LO - 1, n = 0, pages = 0;
    for (;;) {
      const { data, error } = await db.from('wss_price_ticks')
        .select(TICK_COLS).gt('id', cur).order('id').limit(1000); // PostgREST max-rows=1000
      must(data, error, 'wss_price_ticks');
      for (const r of data) { writeLine(s, r); cur = r.id; newAddrs.add(r.token_address); }
      n += data.length; pages++;
      if (data.length < 1000) break;
      if (pages % 20 === 0) { log(`  wss_price_ticks ${n} 行…`); await sleep(50); }
      if (pages > 2000) throw new Error('wss_price_ticks 翻页数超限');
    }
    await closeGz(s);
    log(`wss_price_ticks id>=${TICK_ID_LO}: ${n} 行（count exact=${expect}，采集仍在进行所以 n>=expect 属正常；n<expect 即漏行）`);
    if (n < expect) throw new Error(`wss_price_ticks 行数对账失败：dump ${n} < count ${expect}`);
  }

  // ── 5) wss_events 新数据区（自 max id 向前翻到 EVT_SINCE；PK 范围扫）──
  if (want('wss-events')) {
    const maxRes = await db.from('wss_events').select('id, block_time').order('id', { ascending: false }).limit(1);
    if (maxRes.error) throw new Error('wss_events max id 失败: ' + maxRes.error.message);
    const maxId = maxRes.data && maxRes.data[0] ? maxRes.data[0].id : 0;
    // 粗定位：向前翻，直到某页全部 block_time < EVT_SINCE
    let cur = maxId + 1, loId = maxId + 1;
    for (let i = 0; i < 4000; i++) {
      const { data, error } = await db.from('wss_events')
        .select('id, block_time').lt('id', cur).order('id', { ascending: false }).limit(1000); // PostgREST max-rows=1000
      must(data, error, 'wss_events 粗定位');
      if (!data.length) { loId = 1; break; }
      const oldIdx = data.findIndex((r) => r.block_time && String(r.block_time) < EVT_SINCE);
      if (oldIdx >= 0) { loId = data[Math.max(0, oldIdx - 1)].id; break; }
      cur = data[data.length - 1].id; loId = cur;
    }
    log(`wss_events max id=${maxId}，粗定位下界 id=${loId}`);
    const s = openGz('wss-events-new.jsonl.gz');
    cur = loId - 1;
    let n = 0, kept = 0, pages = 0;
    for (;;) {
      const { data, error } = await db.from('wss_events')
        .select('id, kind, platform, token_address, payload, block_time, created_at')
        .gt('id', cur).order('id').limit(1000); // PostgREST max-rows=1000
      must(data, error, 'wss_events');
      for (const r of data) {
        cur = r.id; n++;
        if (r.kind === 'heartbeat') continue;
        if (!r.block_time || String(r.block_time) < EVT_SINCE) continue;
        writeLine(s, r); kept++;
        if (r.token_address) newAddrs.add(r.token_address);
      }
      pages++;
      if (data.length < 1000) break;
      if (pages > 2000) throw new Error('wss_events 翻页数超限');
    }
    await closeGz(s);
    log(`wss_events id>=${loId}: 扫 ${n} 行，留 ${kept} 行（非 heartbeat ∧ block_time>=${EVT_SINCE}）`);
  }

  // ── 6) token_profiles（新数据 token，批 100）──
  if (want('profiles')) {
    const addrs = [...newAddrs];
    const s = openGz('profiles.jsonl.gz');
    let n = 0;
    for (let i = 0; i < addrs.length; i += 100) {
      const batch = addrs.slice(i, i + 100);
      const { data, error } = await db.from('token_profiles')
        .select('token_address, category, source, classifier_version, classified_at, peak_mcap_usd, max_change_percent, final_change_percent, updated_at')
        .in('token_address', batch);
      must(data, error, 'token_profiles');
      for (const r of data) { writeLine(s, r); n++; }
      if ((i / 100) % 50 === 49) { log(`  token_profiles ${n} 行…`); await sleep(50); }
    }
    await closeGz(s);
    log(`token_profiles ${n} / ${addrs.length} 个地址有行`);
  }
  log('DONE');
}

main().then(() => process.exit(0)).catch((e) => { console.error('FATAL', e.message); process.exit(1); });
