#!/usr/bin/env node
'use strict';
/**
 * M3 analysis-tools CLI JS oracle fixture recorder: `case-sync`
 * (`scripts/sync-case-collection.cjs` ↔ `richer-cli case-sync` + shared
 * `richer-analysis::case_collection` core).
 *
 * Runs the real JS script under an in-memory PostgREST-like sandbox preload
 * (fixed Date, fake dbManager, zero DB/network), capturing raw stdout/stderr,
 * exit code and final table state.
 *
 * Usage:
 *   node scripts/rust-parity/record-m3-tools-case-sync-fixtures.cjs          # record
 *   node scripts/rust-parity/record-m3-tools-case-sync-fixtures.cjs --check  # byte compare
 * Output: rust/fixtures/analysis/tools/case_collection_sync_cli.json
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'tools');
const SANDBOX = path.join(ROOT, 'scripts', 'rust-parity', 'm3-tools-case-sync-sandbox.cjs');
const SYNC_CJS = path.join(ROOT, 'scripts', 'sync-case-collection.cjs');
const SERVICE_JS = path.join(ROOT, 'src', 'web', 'services', 'CaseCollectionService.js');
const SPEC_REL = 'docs/rust-migration/specs/tools/analysis-tools.md';
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/record-m3-tools-case-sync-fixtures.cjs';
const FROZEN_NOW = 1767225600000; // 2026-01-01T00:00:00.000Z

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const ABS_PATH_RE = /(?:\/(?:Users|private|home|tmp|var|root)\/|[A-Za-z]:[\\/])/;

const ADDR1 = '0x' + '11'.repeat(20);
const ADDR2 = '0x' + '22'.repeat(20);
const ADDR3 = '0x' + '33'.repeat(20);
const ADDR4 = '0x' + '44'.repeat(20);
const COL_OK = 'c-ok';
const UUID = '11111111-1111-1111-1111-111111111111';

function iso(ms) {
  return new Date(ms).toISOString();
}

function member(col, addr, state, over = {}) {
  return {
    id: `m-${addr.slice(-4)}`,
    collection_id: col,
    token_address: addr,
    platform: 'fourmeme',
    note: '',
    token_meta: { payload: { symbol: 'T' }, blockTimeIso: iso(FROZEN_NOW), sourceEventId: 5, platform: 'fourmeme' },
    sync_state: state,
    sync_error: null,
    sync_started_at: null,
    tick_count: 0,
    event_count: 0,
    tick_watermark_id: 0,
    event_watermark_id: 0,
    last_synced_at: null,
    added_at: iso(FROZEN_NOW),
    ...over,
  };
}

function tick(id, addr, over = {}) {
  return {
    id,
    token_address: addr,
    platform: 'fourmeme',
    tx_hash: `0xtx${id}`,
    log_index: id,
    trade_type: 'buy',
    trader_address: '0xtrader',
    sender_address: '0xsender',
    price_bnb: '0.001',
    price_usd: '0.7',
    bnb_amount: '0.1',
    token_amount: '100',
    price_outlier: false,
    block_number: 1000 + id,
    block_time: iso(FROZEN_NOW),
    received_at: iso(FROZEN_NOW),
    quote_token: null,
    ...over,
  };
}

function event(id, addr, kind, over = {}) {
  return {
    id,
    token_address: addr,
    platform: 'fourmeme',
    kind,
    payload: { symbol: 'T' },
    block_time: iso(FROZEN_NOW),
    ...over,
  };
}

function case_collection(id, name, created) {
  return {
    id,
    name,
    description: '',
    created_at: iso(created),
    updated_at: iso(created),
  };
}

function buildCases() {
  const cases = [];

  // 1. no args → usage exit 1
  cases.push({
    id: 'cs_no_args',
    description: '无 --collection → stderr 用法 exit 1',
    args: [],
    tables: {},
  });

  // 2. --list empty
  cases.push({
    id: 'cs_list_empty',
    description: '--list 无集合 → （无集合）',
    args: ['--list'],
    tables: {},
  });

  // 3. --list rows (counts + formatting)
  cases.push({
    id: 'cs_list_rows',
    description: '--list 两集合（tokenCount/sync 状态/tickTotal 汇总）',
    args: ['--list'],
    tables: {
      case_collections: [
        case_collection('c1', 'Alpha', FROZEN_NOW - 1000),
        case_collection('c2', 'Beta', FROZEN_NOW - 2000),
      ],
      case_collection_tokens: [
        member('c1', ADDR1, 'synced', { tick_count: 10, event_count: 1 }),
        member('c1', ADDR2, 'synced', { tick_count: 20, event_count: 2 }),
        member('c1', ADDR3, 'pending', { tick_count: 5, event_count: 3 }),
        member('c2', ADDR4, 'failed', { tick_count: 7, event_count: 0 }),
      ],
    },
  });

  // 4. --list keyset paging across max-rows=1000 (1200 members)
  {
    const rows = [];
    for (let i = 1; i <= 1200; i += 1) {
      rows.push({
        id: `id-${String(i).padStart(5, '0')}`,
        collection_id: 'c-big',
        token_address: `0x${String(i).padStart(40, '0')}`,
        sync_state: i <= 1100 ? 'synced' : 'pending',
        tick_count: 2,
        event_count: 1,
      });
    }
    cases.push({
      id: 'cs_list_keyset_1200',
      description: '--list 成员 1200 行跨 PostgREST max-rows=1000：keyset 翻页全量聚合',
      args: ['--list'],
      tables: {
        case_collections: [case_collection('c-big', 'Big', FROZEN_NOW)],
        case_collection_tokens: rows,
      },
      captureState: false,
    });
  }

  // 5. collection missing
  cases.push({
    id: 'cs_collection_missing',
    description: '集合不存在 → stderr exit 1',
    args: ['--collection', 'nope'],
    tables: {
      case_collections: [case_collection('c1', 'Alpha', FROZEN_NOW)],
    },
  });

  // 6. by name sync ok (events + ticks)
  cases.push({
    id: 'cs_collection_by_name_sync_ok',
    description: '--collection 名称：事件步 + ticks 步同步成功，输出逐字',
    args: ['--collection', 'Burst 案例'],
    tables: {
      case_collections: [case_collection(COL_OK, 'Burst 案例', FROZEN_NOW)],
      case_collection_tokens: [member(COL_OK, ADDR1, 'pending')],
      wss_events: [event(5, ADDR1, 'token_create')],
      wss_price_ticks: [tick(1, ADDR1), tick(2, ADDR1)],
    },
  });

  // 7. by uuid
  cases.push({
    id: 'cs_collection_by_uuid',
    description: '--collection uuid：按 id 解析并同步',
    args: ['--collection', UUID],
    tables: {
      case_collections: [case_collection(UUID, 'Uuid Set', FROZEN_NOW)],
      case_collection_tokens: [member(UUID, ADDR1, 'pending')],
      wss_price_ticks: [tick(1, ADDR1)],
    },
  });

  // 8. no pending members
  cases.push({
    id: 'cs_no_pending',
    description: '集合全部 synced → 无待同步提示 exit 0',
    args: ['--collection', '全部同步'],
    tables: {
      case_collections: [case_collection('c-all', '全部同步', FROZEN_NOW)],
      case_collection_tokens: [member('c-all', ADDR1, 'synced')],
    },
  });

  // 9. --token already synced
  cases.push({
    id: 'cs_token_no_pending',
    description: '--token 指定已 synced 成员仍按单票同步执行（幂等重跑）',
    args: ['--collection', '全部同步', '--token', ADDR1],
    tables: {
      case_collections: [case_collection('c-all', '全部同步', FROZEN_NOW)],
      case_collection_tokens: [member('c-all', ADDR1, 'synced')],
    },
  });

  // 10. --token missing
  cases.push({
    id: 'cs_token_missing',
    description: '--token 成员不存在 → stderr exit 1',
    args: ['--collection', 'Alpha', '--token', ADDR2],
    tables: {
      case_collections: [case_collection('c1', 'Alpha', FROZEN_NOW)],
      case_collection_tokens: [member('c1', ADDR1, 'synced')],
    },
  });

  // 11. --token uppercase + single sync
  cases.push({
    id: 'cs_token_sync_uppercase',
    description: '--token 大写地址归一后单票同步',
    args: ['--collection', 'Alpha', '--token', ADDR1.toUpperCase()],
    tables: {
      case_collections: [case_collection('c1', 'Alpha', FROZEN_NOW)],
      case_collection_tokens: [member('c1', ADDR1, 'failed', { sync_error: 'old' })],
      wss_price_ticks: [tick(3, ADDR1)],
    },
  });

  // 12. partial failure → exit 2 + summary + stderr list
  cases.push({
    id: 'cs_partial_failure_exit2',
    description: '多票串行，首票 ticks 拉取失败 → FAILED + 汇总 + stderr 清单 exit 2',
    args: ['--collection', 'Partial'],
    tables: {
      case_collections: [case_collection('c2', 'Partial', FROZEN_NOW)],
      case_collection_tokens: [
        member('c2', ADDR1, 'pending'),
        member('c2', ADDR2, 'failed'),
      ],
      wss_price_ticks: [tick(1, ADDR1), tick(2, ADDR2)],
    },
    errors: { 'wss_price_ticks:select': ['tick-boom', null] },
  });

  // 13. lease yield → warn + OK + exit 0
  cases.push({
    id: 'cs_lease_yield_ok',
    description: '--token 命中新鲜 syncing 租约 → warn 让位，CLI 打印 OK exit 0',
    args: ['--collection', 'Lease', '--token', ADDR1],
    tables: {
      case_collections: [case_collection('c-lease', 'Lease', FROZEN_NOW)],
      case_collection_tokens: [
        member('c-lease', ADDR1, 'syncing', {
          sync_started_at: iso(FROZEN_NOW - 60000),
        }),
      ],
    },
  });

  // 14. member lookup gone/error → silent OK (queue leftover semantics)
  cases.push({
    id: 'cs_member_removed_silent_ok',
    description: '同步时成员查询报错/已移除 → 静默 return，CLI 打印 OK（summary 仍 pending）',
    args: ['--collection', 'Removed'],
    tables: {
      case_collections: [case_collection('c-rm', 'Removed', FROZEN_NOW)],
      case_collection_tokens: [member('c-rm', ADDR1, 'pending')],
    },
    errors: { 'case_collection_tokens:select': [null, 'gone', null] },
  });

  // 15. B11 crash-window duplicate event insertion quirk
  cases.push({
    id: 'cs_event_duplicate_quirk',
    description: 'B11：case_events 已有 source_event_id=5 但水位 0 → 普通 insert 重复行（event_count 含重复）',
    args: ['--collection', 'Dup'],
    tables: {
      case_collections: [case_collection('c-dup', 'Dup', FROZEN_NOW)],
      case_collection_tokens: [
        member('c-dup', ADDR1, 'pending', { event_watermark_id: 0 }),
      ],
      wss_events: [event(5, ADDR1, 'token_create'), event(6, ADDR1, 'graduation')],
      case_events: [
        {
          source_event_id: 5,
          collection_id: 'c-dup',
          token_address: ADDR1,
          kind: 'token_create',
          platform: 'fourmeme',
          payload: { symbol: 'T' },
          block_time: iso(FROZEN_NOW),
        },
      ],
    },
  });

  // 16. outer exception (--list error) → 同步失败 exit 1
  cases.push({
    id: 'cs_sync_status_exception',
    description: '--list 查询异常 → 同步失败: msg exit 1',
    args: ['--list'],
    tables: {},
    errors: { 'case_collections:select': 'list-boom' },
  });

  // 17. unknown args ignored
  cases.push({
    id: 'cs_unknown_args_ignored',
    description: '未知参数忽略；集合同步零 tick/零事件合法 synced',
    args: ['--foo', 'bar', '--collection', 'Alpha', '--unknown', 'x'],
    tables: {
      case_collections: [case_collection('c1', 'Alpha', FROZEN_NOW)],
      case_collection_tokens: [member('c1', ADDR1, 'pending')],
    },
  });

  // 18. multiple targets serial + per-token ordering
  cases.push({
    id: 'cs_multiple_targets_serial',
    description: '三票串行同步（[1/3]..[3/3] 顺序 + 各自水位）',
    args: ['--collection', 'Multi'],
    tables: {
      case_collections: [case_collection('c-m', 'Multi', FROZEN_NOW)],
      case_collection_tokens: [
        member('c-m', ADDR1, 'pending'),
        member('c-m', ADDR2, 'failed', { sync_error: 'prev' }),
        member('c-m', ADDR3, 'pending'),
      ],
      wss_events: [event(9, ADDR2, 'token_quote_set')],
      wss_price_ticks: [tick(1, ADDR1), tick(2, ADDR1), tick(3, ADDR3)],
    },
  });

  return cases;
}

function runCase(c) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-oracle-'));
  const specPath = path.join(tmp, 'spec.json');
  const capPath = path.join(tmp, 'cap.json');
  fs.writeFileSync(
    specPath,
    JSON.stringify({ clock: FROZEN_NOW, tables: c.tables || {}, errors: c.errors || {} }),
  );
  const res = spawnSync(process.execPath, [SYNC_CJS, ...c.args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000,
    env: {
      ...process.env,
      TZ: 'UTC',
      NODE_OPTIONS: `--require ${SANDBOX}`,
      CS_SANDBOX_SPEC: specPath,
      CS_SANDBOX_CAPTURE: capPath,
    },
  });
  let cap = { stdout: '', stderr: '', state: {} };
  if (fs.existsSync(capPath)) cap = JSON.parse(fs.readFileSync(capPath, 'utf8'));
  fs.rmSync(tmp, { recursive: true, force: true });
  const captureState = c.captureState !== false;
  return {
    exitCode: res.status == null ? -1 : res.status,
    stdout: String(cap.stdout || ''),
    stderr: String(cap.stderr || ''),
    ...(captureState ? { state: cap.state || {} } : {}),
  };
}

function assertNoAbsolutePaths(doc) {
  const strings = [];
  const collect = (v) => {
    if (typeof v === 'string') strings.push(v);
    else if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === 'object') {
      for (const [k, val] of Object.entries(v)) {
        strings.push(k);
        collect(val);
      }
    }
  };
  collect(doc);
  for (const s of strings) {
    const m = s.match(ABS_PATH_RE);
    if (m) throw new Error(`absolute path leak: ${JSON.stringify(m[0])}`);
  }
}

function main() {
  const check = process.argv.includes('--check');
  const cases = buildCases();
  const ids = cases.map((c) => c.id);
  if (new Set(ids).size !== ids.length) throw new Error('duplicate case ids');
  const recorded = cases.map((c) => ({
    id: c.id,
    description: c.description,
    args: c.args,
    tables: c.tables || {},
    ...(c.errors ? { errors: c.errors } : {}),
    ...(c.captureState === false ? { captureState: false } : {}),
    expect: runCase(c),
  }));
  const sourceSha256 = {};
  for (const rel of [
    'scripts/sync-case-collection.cjs',
    'src/web/services/CaseCollectionService.js',
  ].sort()) {
    sourceSha256[rel] = sha256(fs.readFileSync(path.join(ROOT, rel)));
  }
  const doc = {
    schemaVersion: 1,
    fixtureId: 'tools.case_collection_sync_cli',
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))),
    nodeVersion: process.version,
    clock: FROZEN_NOW,
    encoding: 'plain-json',
    sandbox: 'scripts/rust-parity/m3-tools-case-sync-sandbox.cjs',
    sourceSha256,
    cases: recorded,
  };
  assertNoAbsolutePaths(doc);
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  const outPath = path.join(OUT_DIR, 'case_collection_sync_cli.json');
  if (check) {
    const cur = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
    if (cur !== text) {
      console.error('MISMATCH case_collection_sync_cli.json');
      process.exit(1);
    }
    console.log(`OK --check：case_collection_sync_cli.json 字节一致（${cases.length} cases）`);
    return;
  }
  fs.writeFileSync(outPath, text, 'utf8');
  console.log(`wrote case_collection_sync_cli.json（${cases.length} cases）`);
}

main();
