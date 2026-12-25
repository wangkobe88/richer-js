#!/usr/bin/env node
// 临时工具：42 只金狗 × 4 个虚拟实验的信号分布（决定开信号页还是 ticks 页）。只读。182 跑。用后删。
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager.js');

const START = '2026-12-05T03:19:00Z';
const END = '2026-12-07T23:59:59Z';
const MIN_GAIN = 500;
const EXCLUDE = new Set(['wash', 'high_mcap_wash', 'pump_dump']);
const VEXP = [
  '6a3806b7-eeef-4864-ac68-e0eaf7af0e4b', // 轮1
  '560d4528-c8dc-4f7f-80a3-148c9af0da5d', // 轮2
  '3dfb2b86-8db6-44ab-8815-dfec206ad2df', // 轮3
  'e52f509c-da0d-411b-9a70-2ca0f19c016e', // 轮4(现行)
];

async function paginate(buildQuery, pageSize = 1000, cap = 500000, label = '') {
  const out = [];
  let offset = 0;
  for (;;) {
    const { data, error } = await buildQuery().range(offset, offset + pageSize - 1);
    if (error) throw new Error(`${label}: ${error.message}`);
    const rows = data || [];
    out.push(...rows);
    if (rows.length < pageSize) break;
    offset += pageSize;
    if (offset >= cap) { console.error(`⚠ ${label} 达上限`); break; }
  }
  return out;
}

async function main() {
  const db = dbManager.getClient();

  // 1) 重圈 42 只金狗（地址+symbol）
  const creates = await paginate(() => db.from('wss_events')
    .select('token_address, block_time, platform, payload')
    .eq('kind', 'token_create').gte('block_time', START).lte('block_time', END),
    1000, 500000, 'token_create');
  const byAddr = new Map();
  for (const r of creates) { const a = r.token_address.toLowerCase(); if (!byAddr.has(a)) byAddr.set(a, r); }
  const addresses = [...byAddr.keys()];
  const profileByAddr = new Map();
  const B = 200;
  for (let i = 0; i < addresses.length; i += B) {
    const batch = addresses.slice(i, i + B);
    const { data, error } = await db.from('token_profiles')
      .select('token_address, category, max_change_percent').in('token_address', batch);
    if (error) throw new Error('profiles: ' + error.message);
    for (const p of data || []) profileByAddr.set(p.token_address, p);
  }
  const dogs = [];
  for (const a of addresses) {
    const p = profileByAddr.get(a);
    if (!p) continue;
    const g = Number(p.max_change_percent);
    if (!Number.isFinite(g) || g < MIN_GAIN) continue;
    if (p.category != null && EXCLUDE.has(p.category)) continue;
    const c = byAddr.get(a) || {};
    dogs.push({ address: a, symbol: (c.payload && c.payload.symbol) || '', gain: g });
  }
  dogs.sort((x, y) => y.gain - x.gain);

  // 2) 查信号（4 个虚拟实验 × 42 地址）
  const sigMap = new Map(); // addr -> {expId -> {buy, sell, execBuy}}
  for (const eid of VEXP) {
    const { data, error } = await db.from('strategy_signals')
      .select('token_address, signal_type, executed, experiment_id')
      .eq('experiment_id', eid)
      .in('token_address', dogs.map((d) => d.address));
    if (error) throw new Error('signals: ' + error.message);
    for (const s of data || []) {
      const a = s.token_address.toLowerCase();
      if (!sigMap.has(a)) sigMap.set(a, new Map());
      const m = sigMap.get(a);
      if (!m.has(eid)) m.set(eid, { buy: 0, sell: 0, execBuy: 0 });
      const e = m.get(eid);
      if (s.signal_type === 'BUY') { e.buy++; if (s.executed) e.execBuy++; }
      else if (s.signal_type === 'SELL') e.sell++;
      else e[s.signal_type] = (e[s.signal_type] || 0) + 1;
    }
  }

  // 3) 输出：address | symbol | gain | 各轮 BUY(exec)/SELL | 是否有任一 BUY 信号
  console.log('address\tsymbol\tgain%\t轮1\t轮2\t轮3\t轮4\t有BUY信号');
  for (const d of dogs) {
    const m = sigMap.get(d.address) || new Map();
    const cell = (eid) => {
      const e = m.get(eid);
      if (!e) return '-';
      const b = e.buy ? `${e.buy}${e.execBuy ? '(' + e.execBuy + '成交)' : ''}` : '';
      const s = e.sell ? `${e.sell}S` : '';
      return b || s || '0';
    };
    const hasBuy = [...m.values()].some((e) => e.buy > 0);
    console.log(`${d.address}\t${d.symbol}\t${d.gain.toFixed(1)}\t${cell(VEXP[0])}\t${cell(VEXP[1])}\t${cell(VEXP[2])}\t${cell(VEXP[3])}\t${hasBuy ? 'Y' : 'N'}`);
  }
}

main().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
