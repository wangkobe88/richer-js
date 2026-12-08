// 做市币识别·新旧形态差异研究——dump 读取公共件（零 DB 零网络；只读 logs/mmstudy-data/ 的快照）
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const DATA_DIR = path.join(__dirname, '..', '..', 'logs', 'mmstudy-data');

function readJsonlGz(name) {
  const buf = zlib.gunzipSync(fs.readFileSync(path.join(DATA_DIR, name)));
  const out = [];
  let start = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 10) { const line = buf.toString('utf8', start, i); start = i + 1; if (line) out.push(JSON.parse(line)); }
  }
  if (start < buf.length) { const line = buf.toString('utf8', start); if (line) out.push(JSON.parse(line)); }
  return out;
}

function groupBy(rows, keyFn) {
  const m = new Map();
  for (const r of rows) { const k = keyFn(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return m;
}

/** 链上真序（块号, log_index）升序排序——与回测装载同款 */
function chainSort(rows) {
  rows.sort((a, b) => (Number(a.block_number) - Number(b.block_number)) || (Number(a.log_index) - Number(b.log_index)));
  return rows;
}

function loadNewEra() {
  const ticks = readJsonlGz('wss-ticks-new.jsonl.gz');
  const events = readJsonlGz('wss-events-new.jsonl.gz');
  const profiles = readJsonlGz('profiles.jsonl.gz');
  const byToken = groupBy(ticks, (r) => r.token_address);
  for (const arr of byToken.values()) chainSort(arr);
  const profileByAddr = new Map(profiles.map((p) => [p.token_address, p]));
  const createByAddr = new Map();
  const eventsByToken = new Map();
  for (const e of events) {
    if (e.kind === 'token_create' && e.token_address && !createByAddr.has(e.token_address)) createByAddr.set(e.token_address, e);
    if (e.token_address) { if (!eventsByToken.has(e.token_address)) eventsByToken.set(e.token_address, []); eventsByToken.get(e.token_address).push(e); }
  }
  return { ticks, events, profiles, ticksByToken: byToken, profileByAddr, createByAddr, eventsByToken };
}

module.exports = { DATA_DIR, readJsonlGz, groupBy, chainSort, loadNewEra };
