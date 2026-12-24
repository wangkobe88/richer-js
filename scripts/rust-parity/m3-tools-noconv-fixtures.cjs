#!/usr/bin/env node
'use strict';
/** M3 noconv-tokens CLI JS oracle recorder. Zero DB/network. */
process.env.TZ = 'UTC';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'tools');
const SPEC_REL = 'docs/rust-migration/specs/tools/analysis-tools.md';
const FROZEN_NOW = 1767225600000; // 2026-01-01T00:00:00Z
const SANDBOX = path.join(ROOT, 'scripts', 'rust-parity', 'm3-tools-noconv-sandbox.cjs');
const codec = require('./core-fixture-codec.cjs');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const bt = (ms) => new Date(FROZEN_NOW + ms).toISOString();
function trade(id, exp, tok, dir, status, inAmt, outAmt, ms, extra) {
  return { id, experiment_id: exp, token_address: tok, token_symbol: null, trade_direction: dir, status, trade_status: status, input_amount: inAmt, output_amount: outAmt, created_at: bt(ms), executed_at: bt(ms), success: status === 'success', input_currency: 'BNB', output_currency: 'TOK', ...(extra || {}) };
}
function sig(id, exp, tok, sym, ms, action, executed, metadata) {
  return { id, experiment_id: exp, token_address: tok, token_symbol: sym, created_at: bt(ms), action, executed, metadata };
}
function baseTables() {
  const TA = '0x' + 'aa'.repeat(20);
  const TB = '0x' + 'bb'.repeat(20);
  const TC = '0x' + 'cc'.repeat(20);
  const E1 = 'exp-11111111', E2 = 'exp-22222222';
  return {
    E1, E2, TA, TB, TC,
    tables: {
      trades: [
        trade(1, E1, TA, 'buy', 'success', 0.1, 100, 0),
        trade(2, E1, TA, 'sell', 'success', 100, 0.12, 10000),
        trade(3, E1, TA, 'buy', 'failed', 0.2, 50, 20000),
        trade(7, E1, TA, 'buy', 'success', 0.1, 100, 20000),
        trade(8, E1, TA, 'buy', 'success', 0.05, 50, 100000),
        trade(4, E1, TB, 'buy', 'success', 0.05, 50, 30000),
        trade(5, E1, TB, 'buy', 'success', 0.05, 50, 40000),
        trade(6, E1, TB, 'sell', 'success', 50, 0.06, 50000),
        trade(9, E1, TC, 'buy', 'failed', 0.1, 20, 5000),
        trade(20, E2, TA, 'buy', 'success', 0.2, 200, 0),
        trade(21, E2, TA, 'sell', 'success', 200, 0.24, 8000),
      ],
      strategy_signals: [
        sig(10, E1, TA, 'AAA', 0, 'buy', true, { pointType: { type: 'normal' } }),
        sig(11, E1, TA, 'AAA', 14350, 'buy', true, { pointType: { type: 'market_maker_regular_pit' } }),
        sig(15, E1, TA, 'AAA', 100100, 'buy', true, { pointType: { type: 'normal' } }),
        sig(12, E1, TB, 'BBB', 29900, 'buy', true, { pointType: { type: 'normal' } }),
        sig(13, E1, TB, 'BBB', 39950, 'buy', true, null),
        sig(16, E1, TA, 'AAA', 500, 'buy', false, { pointType: { type: 'normal' } }),
        sig(17, E1, TA, 'AAA', 0, 'sell', true, { pointType: { type: 'normal' } }),
        sig(25, E2, TA, 'AAA', 0, 'buy', true, { pointType: { type: 'normal' } }),
      ],
    },
  };
}
function runCase(c) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-oracle-'));
  try {
    fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true });
    for (const rel of ['scripts/tmp-noconv-tokens.cjs', 'scripts/tmp-round-pnl.cjs']) {
      fs.copyFileSync(path.join(ROOT, rel), path.join(tmp, rel));
    }
    for (const link of ['src', 'node_modules', 'config']) {
      fs.symlinkSync(path.join(ROOT, link), path.join(tmp, link), 'dir');
    }
    const specPath = path.join(tmp, 'spec.json');
    fs.writeFileSync(specPath, JSON.stringify({ clock: FROZEN_NOW, tables: c.tables }));
    const res = spawnSync(process.execPath, ['-r', SANDBOX, path.join(tmp, 'scripts/tmp-noconv-tokens.cjs'), ...c.args], {
      cwd: tmp, encoding: 'utf8', timeout: 120000,
      env: { ...process.env, TZ: 'UTC', NODE_OPTIONS: '', NC_SANDBOX_SPEC: specPath, ...(c.matchMs != null ? { MATCH_MS: String(c.matchMs) } : { MATCH_MS: '' }) },
    });
    const stderr = res.stderr || '';
    const firstLine = stderr.split('\n')[0];
    const code = res.status == null ? -1 : res.status;
    return {
      exitCode: code,
      stdout: res.stdout || '',
      stderr: code === 0 ? stderr : firstLine,
      stderrFirstLine: firstLine,
      ...(code === 0 ? {} : { stderrTruncated: true }),
    };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
function buildCases() {
  const D = baseTables();
  return [
    { id: 'noconv_e1', description: '单实验：FIFO 回合 + 加宽匹配(0/5650ms/-100ms) + 开仓 + failed 剔除 + 过滤非 buy/未执行信号', args: [D.E1], tables: D.tables },
    { id: 'noconv_e1_e2', description: '多实验顺序输出 + 空实验表', args: [D.E2, 'exp-empty'], tables: D.tables },
    { id: 'noconv_no_args', description: '无位置参数 → 无输出 exit 0', args: [], tables: D.tables },
    {
      id: 'noconv_two_unmatched_first',
      description: '两笔成功买均未匹配（MATCH_MS=1000）→ 报第一笔 + Error: 前缀',
      args: [D.E1], matchMs: 1000,
      tables: { ...D.tables, strategy_signals: [] },
    },
  ];
}
function main() {
  const check = process.argv.includes('--check');
  const cases = buildCases().map((c) => ({
    id: c.id, description: c.description, args: c.args, tables: c.tables,
    ...(c.matchMs != null ? { matchMs: c.matchMs } : {}),
    expect: runCase(c),
  }));
  const sourceSha256 = {};
  for (const rel of ['scripts/tmp-noconv-tokens.cjs', 'scripts/tmp-round-pnl.cjs']) {
    sourceSha256[rel] = sha256(fs.readFileSync(path.join(ROOT, rel)));
  }
  const doc = { schemaVersion: 1, fixtureId: 'tools.noconv_tokens_match', generatedBy: 'scripts/rust-parity/m3-tools-noconv-fixtures.cjs', baselineCommit: '093732b3', spec: SPEC_REL, specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))), nodeVersion: process.version, clock: FROZEN_NOW, encoding: 'core-fixture-codec.cjs', sandbox: 'scripts/rust-parity/m3-tools-noconv-sandbox.cjs', sourceSha256, cases };
  const text = `${JSON.stringify(codec.encode(doc), null, 2)}\n`;
  const outPath = path.join(OUT_DIR, 'noconv_tokens.json');
  if (check) {
    if (fs.readFileSync(outPath, 'utf8') !== text) { console.error('MISMATCH noconv_tokens.json'); process.exit(1); }
    console.log(`OK --check：noconv_tokens.json 字节一致（${cases.length} cases）`); return;
  }
  fs.writeFileSync(outPath, text, 'utf8');
  console.log(`wrote noconv_tokens.json（${cases.length} cases）`);
}
main();
