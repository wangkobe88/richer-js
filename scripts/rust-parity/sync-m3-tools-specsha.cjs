#!/usr/bin/env node
'use strict';
/**
 * 同步 M3 analysis-tools fixtures 的 specSha256（只改元数据，不改 cases/ops/expect/sourceSha256）。
 *
 * 背景：`docs/rust-migration/specs/tools/analysis-tools.md` 在 §9/§9A/§9B 交付记录后
 * spec sha256 变化，而 `rust/fixtures/analysis/tools/*.json`、`rust/fixtures/analysis/tools/index.json`
 * 与 `docs/rust-migration/fixture-index.json` 的 tools 条目仍锁旧 v6 sha。本脚本做确定性最小更新：
 *   - 24 个 tools fixture：仅 top-level `specSha256`（JSON 其余字段逐键不变）；
 *   - tools `index.json`：top-level `specSha256` + 各 fixture 条目的 `sha256`/`bytes`；
 *   - `docs/rust-migration/fixture-index.json`：tools 24 条目的
 *     `specSha256`/`sha256`/`indexRecordedSha256`/`bytes`/`sha256MatchesIndex`（其它条目不动）。
 *
 * 用法（零 DB / 零网络 / 零 node_modules）：
 *   node scripts/rust-parity/sync-m3-tools-specsha.cjs            # 更新磁盘（幂等）
 *   node scripts/rust-parity/sync-m3-tools-specsha.cjs --check    # 只校验，不写；有漂移 exit 1
 *   node scripts/rust-parity/sync-m3-tools-specsha.cjs --root <repoRoot> [--check]
 *   node scripts/rust-parity/sync-m3-tools-specsha.cjs --self-test  # 临时目录自检（tamper→check 拒→apply→check 过）
 *
 * 退出码：0 一致/更新成功；1 漂移或校验失败；2 用法/结构错误。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const SPEC_REL = 'docs/rust-migration/specs/tools/analysis-tools.md';
const TOOLS_DIR_REL = 'rust/fixtures/analysis/tools';
const TOOLS_INDEX_REL = `${TOOLS_DIR_REL}/index.json`;
const FIXTURE_INDEX_REL = 'docs/rust-migration/fixture-index.json';

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function stringify(doc, indent) {
  return `${JSON.stringify(doc, null, indent)}\n`;
}

function assertOnlyKeysChanged(before, after, allowedKeys, label) {
  const strip = (o) => {
    const c = JSON.parse(JSON.stringify(o));
    for (const k of allowedKeys) delete c[k];
    return JSON.stringify(c);
  };
  if (strip(before) !== strip(after)) {
    throw new Error(`${label}: 出现允许字段之外的语义变化（仅允许 ${allowedKeys.join(', ')}）`);
  }
}

/**
 * 计算期望的磁盘内容，不直接写入。
 * 返回 { specSha, fixtureTexts: Map<file,{text,beforeText,sha256,bytes}>, indexText, fixtureIndexText, ... }
 */
function plan(root) {
  const specPath = path.join(root, SPEC_REL);
  if (!fs.existsSync(specPath)) throw new Error(`缺少 spec: ${SPEC_REL}`);
  const specSha = sha256(fs.readFileSync(specPath));
  const toolsDir = path.join(root, TOOLS_DIR_REL);

  const fileNames = fs.readdirSync(toolsDir).filter((f) => f.endsWith('.json')).sort();
  if (!fileNames.includes('index.json')) throw new Error(`缺少 ${TOOLS_INDEX_REL}`);
  const fixtureNames = fileNames.filter((f) => f !== 'index.json');
  if (fixtureNames.length !== 24) {
    throw new Error(`tools fixture 数量异常：期望 24，实际 ${fixtureNames.length}`);
  }

  const fixtureTexts = new Map();
  for (const name of fixtureNames) {
    const file = path.join(toolsDir, name);
    const beforeText = fs.readFileSync(file, 'utf8');
    const before = JSON.parse(beforeText);
    if (before.spec !== SPEC_REL) {
      throw new Error(`${name}: spec 字段非 ${SPEC_REL}: ${before.spec}`);
    }
    if (typeof before.specSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(before.specSha256)) {
      throw new Error(`${name}: specSha256 缺失或形状非法`);
    }
    if (stringify(before, 2) !== beforeText) {
      throw new Error(`${name}: 现有格式非 JSON.stringify(indent=2)+NL，拒绝重排`);
    }
    const after = { ...before, specSha256: specSha };
    assertOnlyKeysChanged(before, after, ['specSha256'], name);
    const text = stringify(after, 2);
    const buf = Buffer.from(text, 'utf8');
    fixtureTexts.set(name, {
      file,
      beforeText,
      beforeSha: before.specSha256,
      text,
      sha256: sha256(buf),
      bytes: buf.length,
    });
  }

  // tools/index.json：top-level specSha256 + 每 fixture 条目 sha256/bytes（从更新后的 fixture 实算）
  const indexFile = path.join(root, TOOLS_INDEX_REL);
  const indexBeforeText = fs.readFileSync(indexFile, 'utf8');
  const indexBefore = JSON.parse(indexBeforeText);
  if (indexBefore.spec !== SPEC_REL) throw new Error(`tools index spec 非 ${SPEC_REL}`);
  if (stringify(indexBefore, 2) !== indexBeforeText) {
    throw new Error('tools/index.json 现有格式非 JSON.stringify(indent=2)+NL，拒绝重排');
  }
  const indexAfter = JSON.parse(JSON.stringify(indexBefore));
  indexAfter.specSha256 = specSha;
  const seen = new Set();
  for (const entry of indexAfter.fixtures || []) {
    const fx = fixtureTexts.get(entry.file);
    if (!fx) throw new Error(`tools/index.json 条目 file 不在 fixture 磁盘集合: ${entry.file}`);
    seen.add(entry.file);
    entry.bytes = fx.bytes;
    entry.sha256 = fx.sha256;
  }
  for (const name of fixtureNames) {
    if (!seen.has(name)) throw new Error(`tools/index.json 缺少 fixture 条目: ${name}`);
  }
  // 仅允许 specSha256 与 fixtures[].sha256/bytes 变化
  const stripIndex = (o) => {
    const c = JSON.parse(JSON.stringify(o));
    delete c.specSha256;
    for (const e of c.fixtures || []) {
      delete e.sha256;
      delete e.bytes;
    }
    return JSON.stringify(c);
  };
  if (stripIndex(indexBefore) !== stripIndex(indexAfter)) {
    throw new Error('tools/index.json 出现允许字段之外的语义变化');
  }
  const indexText = stringify(indexAfter, 2);

  // docs/rust-migration/fixture-index.json：仅 tools 24 条目元数据
  const fiFile = path.join(root, FIXTURE_INDEX_REL);
  const fiBeforeText = fs.readFileSync(fiFile, 'utf8');
  const fiBefore = JSON.parse(fiBeforeText);
  if (stringify(fiBefore, 1) !== fiBeforeText) {
    throw new Error('fixture-index.json 现有格式非 JSON.stringify(indent=1)+NL，拒绝重排');
  }
  const fiAfter = JSON.parse(JSON.stringify(fiBefore));
  let toolsEntries = 0;
  for (const entry of fiAfter.smallFixtures || []) {
    if (entry.spec !== SPEC_REL && !String(entry.path || '').startsWith(`${TOOLS_DIR_REL}/`)) continue;
    const name = path.basename(entry.path);
    const fx = fixtureTexts.get(name);
    if (!fx) throw new Error(`fixture-index.json tools 条目无对应 fixture: ${entry.path}`);
    if (entry.path !== `${TOOLS_DIR_REL}/${name}`) throw new Error(`fixture-index.json 路径异常: ${entry.path}`);
    if (entry.spec !== SPEC_REL) throw new Error(`fixture-index.json 条目 spec 异常: ${entry.path}`);
    entry.specSha256 = specSha;
    entry.sha256 = fx.sha256;
    entry.bytes = fx.bytes;
    if (Object.prototype.hasOwnProperty.call(entry, 'indexRecordedSha256')) entry.indexRecordedSha256 = fx.sha256;
    if (Object.prototype.hasOwnProperty.call(entry, 'sha256MatchesIndex')) entry.sha256MatchesIndex = true;
    toolsEntries++;
  }
  if (toolsEntries !== 24) {
    throw new Error(`fixture-index.json tools 条目数异常：期望 24，实际 ${toolsEntries}`);
  }
  // 非 tools 条目必须逐键不变
  for (let i = 0; i < (fiBefore.smallFixtures || []).length; i++) {
    const b = fiBefore.smallFixtures[i];
    const a = fiAfter.smallFixtures[i];
    const isTools = b.spec === SPEC_REL || String(b.path || '').startsWith(`${TOOLS_DIR_REL}/`);
    if (!isTools && JSON.stringify(b) !== JSON.stringify(a)) {
      throw new Error(`fixture-index.json 非 tools 条目被改动: ${b.path}`);
    }
  }
  for (const k of Object.keys(fiBefore)) {
    if (k !== 'smallFixtures' && JSON.stringify(fiBefore[k]) !== JSON.stringify(fiAfter[k])) {
      throw new Error(`fixture-index.json 顶层字段被改动: ${k}`);
    }
  }
  const fixtureIndexText = stringify(fiAfter, 1);

  return {
    root, specSha, fixtureTexts,
    indexFile, indexBeforeText, indexText,
    fiFile, fiBeforeText, fixtureIndexText,
  };
}

/** 全量核对 fixture-index.smallFixtures 的 sha256/bytes 与磁盘；返回 mismatch 列表。 */
function verifyFullFixtureIndex(root, { requireSpecCurrent = false, specSha = null } = {}) {
  const file = path.join(root, FIXTURE_INDEX_REL);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  const bad = [];
  let checked = 0;
  for (const entry of doc.smallFixtures || []) {
    const p = path.join(root, entry.path);
    if (!fs.existsSync(p)) {
      bad.push(`${entry.path}: 磁盘缺失`);
      continue;
    }
    const buf = fs.readFileSync(p);
    const actualSha = sha256(buf);
    if (buf.length !== entry.bytes) bad.push(`${entry.path}: bytes 不符 disk=${buf.length} index=${entry.bytes}`);
    if (actualSha !== entry.sha256) bad.push(`${entry.path}: sha256 不符 disk=${actualSha.slice(0, 12)} index=${String(entry.sha256).slice(0, 12)}`);
    if (Object.prototype.hasOwnProperty.call(entry, 'indexRecordedSha256') && entry.indexRecordedSha256 !== actualSha) {
      bad.push(`${entry.path}: indexRecordedSha256 不符`);
    }
    if (entry.sha256MatchesIndex === false) bad.push(`${entry.path}: sha256MatchesIndex=false`);
    if (requireSpecCurrent && entry.spec === SPEC_REL && entry.specSha256 !== specSha) {
      bad.push(`${entry.path}: specSha256 不符 index=${String(entry.specSha256).slice(0, 12)} current=${specSha.slice(0, 12)}`);
    }
    checked++;
  }
  return { checked, bad, total: (doc.smallFixtures || []).length };
}

function run(root, { apply = false } = {}) {
  const p = plan(root);
  const fixtureMismatches = [];
  for (const [name, fx] of p.fixtureTexts) {
    if (fx.text !== fx.beforeText) fixtureMismatches.push(`${name}: specSha256 ${fx.beforeSha.slice(0, 12)} -> ${p.specSha.slice(0, 12)}`);
  }
  const indexMismatch = p.indexText !== p.indexBeforeText;
  const fiMismatch = p.fixtureIndexText !== p.fiBeforeText;

  if (apply) {
    let written = 0;
    for (const [name, fx] of p.fixtureTexts) {
      if (fx.text !== fx.beforeText) {
        fs.writeFileSync(fx.file, fx.text, 'utf8');
        written++;
      }
    }
    if (indexMismatch) {
      fs.writeFileSync(p.indexFile, p.indexText, 'utf8');
      written++;
    }
    if (fiMismatch) {
      fs.writeFileSync(p.fiFile, p.fixtureIndexText, 'utf8');
      written++;
    }
    const verify = verifyFullFixtureIndex(root, { requireSpecCurrent: true, specSha: p.specSha });
    if (verify.bad.length) {
      for (const b of verify.bad) console.error(`  ✗ ${b}`);
      throw new Error(`apply 后全量 fixture-index 校验失败（${verify.bad.length} 项）`);
    }
    const p2 = plan(root);
    const stillFixture = [...p2.fixtureTexts.values()].filter((fx) => fx.text !== fx.beforeText).length;
    if (stillFixture || p2.indexText !== p2.indexBeforeText || p2.fixtureIndexText !== p2.fiBeforeText) {
      throw new Error('apply 后仍存在漂移（脚本非幂等）');
    }
    return {
      mode: 'apply', specSha: p.specSha, written,
      fixturesUpdated: fixtureMismatches.length, indexUpdated: indexMismatch, fixtureIndexUpdated: fiMismatch,
      verify, changed: fixtureMismatches,
    };
  }

  // check 模式：fixture 期望内容 + fixture-index 全量磁盘实算
  const verify = verifyFullFixtureIndex(root, { requireSpecCurrent: true, specSha: p.specSha });
  const bad = [];
  for (const m of fixtureMismatches) bad.push(`fixture ${m}`);
  if (indexMismatch) bad.push('tools/index.json 与预期不一致（specSha256 或 fixtures[].sha256/bytes）');
  if (fiMismatch) bad.push('docs/rust-migration/fixture-index.json 与预期不一致（tools 条目元数据）');
  for (const b of verify.bad) bad.push(`fixture-index ${b}`);
  return {
    mode: 'check', specSha: p.specSha, bad,
    fixturesUpdated: fixtureMismatches.length, indexUpdated: indexMismatch, fixtureIndexUpdated: fiMismatch,
    verify, changed: fixtureMismatches,
  };
}

function selfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-specsha-selftest-'));
  try {
    fs.mkdirSync(path.join(tmp, path.dirname(SPEC_REL)), { recursive: true });
    const specV1 = '# spec v1\n';
    fs.writeFileSync(path.join(tmp, SPEC_REL), specV1, 'utf8');
    const oldSha = '0'.repeat(64);
    const newSha = sha256(Buffer.from(specV1, 'utf8'));

    const toolsDir = path.join(tmp, TOOLS_DIR_REL);
    fs.mkdirSync(toolsDir, { recursive: true });
    const names = [];
    for (let i = 0; i < 24; i++) {
      const name = `f${String(i).padStart(2, '0')}.json`;
      names.push(name);
      const doc = { schemaVersion: 1, fixtureId: `tools.f${i}`, spec: SPEC_REL, specSha256: oldSha, ops: [{ op: `op${i}`, expect: i }] };
      fs.writeFileSync(path.join(toolsDir, name), stringify(doc, 2), 'utf8');
    }
    const idxFixtures = names.map((f) => {
      const b = fs.readFileSync(path.join(toolsDir, f));
      return { id: f.replace(/\.json$/, ''), file: f, bytes: b.length, sha256: sha256(b) };
    });
    fs.writeFileSync(path.join(toolsDir, 'index.json'), stringify({ schemaVersion: 1, spec: SPEC_REL, specSha256: oldSha, fixtures: idxFixtures }, 2), 'utf8');

    const otherRel = 'rust/fixtures/core/x.json';
    fs.mkdirSync(path.join(tmp, path.dirname(otherRel)), { recursive: true });
    const otherBuf = Buffer.from(stringify({ fixtureId: 'core.x' }, 2), 'utf8');
    fs.writeFileSync(path.join(tmp, otherRel), otherBuf);
    const fiEntries = names.map((f) => {
      const b = fs.readFileSync(path.join(toolsDir, f));
      return { path: `${TOOLS_DIR_REL}/${f}`, spec: SPEC_REL, specSha256: oldSha, sha256: sha256(b), indexRecordedSha256: sha256(b), sha256MatchesIndex: true, bytes: b.length };
    });
    fiEntries.push({ path: otherRel, spec: 'docs/rust-migration/specs/core.md', specSha256: '1'.repeat(64), sha256: sha256(otherBuf), bytes: otherBuf.length });
    fs.mkdirSync(path.join(tmp, path.dirname(FIXTURE_INDEX_REL)), { recursive: true });
    fs.writeFileSync(path.join(tmp, FIXTURE_INDEX_REL), stringify({ schemaVersion: 1, smallFixtures: fiEntries }, 1), 'utf8');

    // 1) drift check must fail
    const c1 = run(tmp, { apply: false });
    if (newSha === oldSha || c1.bad.length === 0) throw new Error('self-test: 初始漂移未被 --check 捕获');
    // 2) apply fixes
    const a1 = run(tmp, { apply: true });
    if (a1.fixturesUpdated !== 24 || !a1.indexUpdated || !a1.fixtureIndexUpdated) throw new Error('self-test: apply 未更新预期范围');
    // 3) clean check passes
    const c2 = run(tmp, { apply: false });
    if (c2.bad.length !== 0) throw new Error(`self-test: apply 后 check 仍有漂移: ${c2.bad.join('; ')}`);
    // 4) tamper one fixture back to old sha -> check rejects -> apply repairs
    const tampered = path.join(toolsDir, names[0]);
    const doc = JSON.parse(fs.readFileSync(tampered, 'utf8'));
    const originalSha = doc.specSha256;
    doc.specSha256 = oldSha;
    fs.writeFileSync(tampered, stringify(doc, 2), 'utf8');
    const c3 = run(tmp, { apply: false });
    if (c3.bad.length === 0) throw new Error('self-test: tamper 后 check 未失败');
    const a2 = run(tmp, { apply: true });
    if (a2.fixturesUpdated !== 1) throw new Error(`self-test: tamper 修复应仅 1 文件，实际 ${a2.fixturesUpdated}`);
    const c4 = run(tmp, { apply: false });
    if (c4.bad.length !== 0) throw new Error('self-test: tamper 修复后 check 仍失败');
    if (JSON.parse(fs.readFileSync(tampered, 'utf8')).specSha256 !== originalSha) throw new Error('self-test: tamper 修复值不符');
    // 5) non-tools entry untouched
    const fiDoc = JSON.parse(fs.readFileSync(path.join(tmp, FIXTURE_INDEX_REL), 'utf8'));
    const otherEntry = fiDoc.smallFixtures.find((e) => e.path === otherRel);
    if (otherEntry.sha256 !== sha256(otherBuf) || otherEntry.specSha256 !== '1'.repeat(64)) throw new Error('self-test: 非 tools 条目被改动');
    console.log(`OK self-test：24 fixtures 漂移检出 → apply → 校验干净 → tamper 修复（${newSha.slice(0, 12)}…）`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  const args = process.argv.slice(2);
  const known = new Set(['--check', '--apply', '--self-test', '--root']);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!known.has(a)) {
      console.error(`未知参数: ${a}`);
      process.exit(2);
    }
    if (a === '--root') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) {
        console.error('--root 缺少目录参数');
        process.exit(2);
      }
      i++;
    }
  }
  if (args.includes('--self-test')) {
    selfTest();
    return;
  }
  const ri = args.indexOf('--root');
  const root = ri >= 0 ? path.resolve(args[ri + 1]) : path.resolve(__dirname, '..', '..');
  const check = args.includes('--check');
  if (args.includes('--apply') && check) {
    console.error('--apply 与 --check 互斥');
    process.exit(2);
  }
  try {
    const res = run(root, { apply: !check });
    if (check) {
      if (res.bad.length) {
        for (const b of res.bad) console.error(`MISMATCH ${b}`);
        console.error(`FAIL --check：${res.bad.length} 项漂移（spec sha256=${res.specSha}）`);
        process.exit(1);
      }
      console.log(`OK --check：24 tools fixtures + index + fixture-index 全量 ${res.verify.checked} 条目 sha256/bytes 与磁盘一致（spec sha256=${res.specSha}）`);
      return;
    }
    console.log(`OK sync：${res.fixturesUpdated} fixtures specSha256 更新（${res.specSha}）；tools/index.json ${res.indexUpdated ? '已更新' : '无需改'}；fixture-index.json ${res.fixtureIndexUpdated ? '已更新' : '无需改'}；写入 ${res.written} 文件；全量 ${res.verify.checked} 条目校验 0 错配`);
  } catch (e) {
    console.error(`FATAL ${e && e.message ? e.message : e}`);
    process.exit(1);
  }
}

if (require.main === module) main();
module.exports = { plan, run, verifyFullFixtureIndex, selfTest, SPEC_REL };
