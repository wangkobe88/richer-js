#!/usr/bin/env node
// scripts/rust-parity/record-backtest-rows.cjs 零 DB 零网络单测：
// --only 重录/索引/父索引更新（B1）、--check --only 漂移检测（B2）、全量 --check、
// 临时 --out、多 id/重复/前缀语义。全部在临时目录副本中执行，不污染仓库 fixtures。
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const nodeCrypto = require('crypto');
const { spawnSync } = require('child_process');
process.exitCode = 1;

const REPO_ROOT = path.resolve(__dirname, '..');
const RECORDER = path.join(REPO_ROOT, 'scripts', 'rust-parity', 'record-backtest-rows.cjs');
const FIXTURES_DIR = path.join(REPO_ROOT, 'rust', 'fixtures', 'backtest', 'M2-T5T7-rows');
const PARENT_INDEX = path.join(REPO_ROOT, 'rust', 'fixtures', 'backtest', 'fixture-index.json');

const ID = {
    T5_1: 'bt-t5-row-buy-force-sell-001',
    T5_2: 'bt-t5-row-buy-fail-insufficient-balance-001',
    T5_3: 'bt-t5-row-buy-debounce-fire-001',
    T6_1: 'bt-t6-row-sell-bypass-001',
    T7_2: 'bt-t7-row-stats-multi-token-001',
};

const sha = (buf) => nodeCrypto.createHash('sha256').update(buf).digest('hex');
const jsonText = (v) => JSON.stringify(v, null, 2) + '\n';

const repoIndexBytes = fs.readFileSync(path.join(FIXTURES_DIR, 'index.json'));
const repoParentBytes = fs.readFileSync(PARENT_INDEX);
const repoFixtureBytes = new Map(
    fs.readdirSync(FIXTURES_DIR)
        .filter((f) => f.endsWith('.json'))
        .map((f) => [f, fs.readFileSync(path.join(FIXTURES_DIR, f))]),
);

function runRecorder(recorder, args) {
    const r = spawnSync(process.execPath, [recorder, ...args], {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        timeout: 120000,
        env: { ...process.env, TZ: 'UTC' },
    });
    assert.ok(!r.error, `spawn failed: ${r.error && r.error.message}`);
    const msg = `${r.stdout || ''}\n${r.stderr || ''}`;
    return { status: r.status, msg };
}

function makeSandbox() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-row-rec-backtest-rows-'));
    tmpDirs.push(dir);
    const scriptDir = path.join(dir, 'scripts', 'rust-parity');
    fs.mkdirSync(scriptDir, { recursive: true });
    const recorder = path.join(scriptDir, 'record-backtest-rows.cjs');
    fs.copyFileSync(RECORDER, recorder);
    for (const name of ['src', 'config', 'node_modules']) {
        const target = path.join(REPO_ROOT, name);
        if (fs.existsSync(target)) fs.symlinkSync(target, path.join(dir, name), 'dir');
    }
    const outDir = path.join(dir, 'rust', 'fixtures', 'backtest', 'M2-T5T7-rows');
    fs.mkdirSync(path.dirname(outDir), { recursive: true });
    fs.cpSync(FIXTURES_DIR, outDir, { recursive: true });
    const parentPath = path.join(dir, 'rust', 'fixtures', 'backtest', 'fixture-index.json');
    fs.copyFileSync(PARENT_INDEX, parentPath);
    return { dir, recorder, outDir, parentPath };
}

function tamperInputAmount(file, value = '9.99') {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    doc.expected.trades[0].input_amount = value;
    fs.writeFileSync(file, jsonText(doc), 'utf8');
}

function tamperNotes(file) {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    doc.expected.notes += ' TAMPERED';
    fs.writeFileSync(file, jsonText(doc), 'utf8');
}

function tamperIndexSha(file, id, value = '0'.repeat(64)) {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entry = doc.fixtures.find((e) => e.id === id);
    assert.ok(entry, `index tamper target missing: ${id}`);
    entry.sha256 = value;
    fs.writeFileSync(file, jsonText(doc), 'utf8');
}

const tmpDirs = [];
function mkTmp(prefix) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
}

try {
    // 0. 仓库默认输出全量 --check 正常（只读，不改任何文件）
    let r = runRecorder(RECORDER, ['--check']);
    assert.strictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /--check OK: 9 fixtures, index byte-identical/);
    assert.deepStrictEqual(fs.readFileSync(PARENT_INDEX), repoParentBytes);
    assert.deepStrictEqual(fs.readFileSync(path.join(FIXTURES_DIR, 'index.json')), repoIndexBytes);

    const sbx = makeSandbox();
    const sbxFixture = (id) => path.join(sbx.outDir, `${id}.json`);
    const sbxIndex = path.join(sbx.outDir, 'index.json');

    // 1. 沙箱全量 --check 正常
    r = runRecorder(sbx.recorder, ['--check']);
    assert.strictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /--check OK: 9 fixtures, index byte-identical/);

    // 2. B2: 篡改 fixture 后 --check --only 必须失败并指明漂移；全量 --check 同样失败
    tamperInputAmount(sbxFixture(ID.T5_1));
    r = runRecorder(sbx.recorder, ['--check', '--only', ID.T5_1]);
    assert.notStrictEqual(r.status, 0, `--check --only must fail on drift:\n${r.msg}`);
    assert.match(r.msg, new RegExp(`drift ${ID.T5_1}\\.json`));
    assert.ok(!/--check OK/.test(r.msg), `drift must not print OK:\n${r.msg}`);
    r = runRecorder(sbx.recorder, ['--check']);
    assert.notStrictEqual(r.status, 0, `full --check must fail on drift:\n${r.msg}`);
    assert.match(r.msg, new RegExp(`drift ${ID.T5_1}\\.json`));

    // 3. B1: --only 在已有 index.json 的默认输出目录真实重录并同步子/父索引
    r = runRecorder(sbx.recorder, ['--only', ID.T5_1]);
    assert.strictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /wrote 1 fixture \+ index \(9 indexed\)/);
    assert.match(r.msg, /parent fixture-index\.json/);
    assert.deepStrictEqual(fs.readFileSync(sbxFixture(ID.T5_1)), repoFixtureBytes.get(`${ID.T5_1}.json`));
    assert.deepStrictEqual(fs.readFileSync(sbxIndex), repoIndexBytes);
    assert.deepStrictEqual(fs.readFileSync(sbx.parentPath), repoParentBytes);

    // 4. --check --only 正常时输出准确计数/信息（不再笼统称 9 fixtures byte-identical）
    r = runRecorder(sbx.recorder, ['--check', '--only', ID.T5_1]);
    assert.strictEqual(r.status, 0, r.msg);
    assert.match(r.msg, new RegExp(`selected 1/9 fixtures \\(${ID.T5_1}\\)`));
    assert.match(r.msg, /parent fixture-index\.json entries consistent/);
    assert.ok(!/--check OK: 9 fixtures/.test(r.msg), r.msg);

    // 5. 子索引 sha 独立漂移：--check --only 拒绝，--only 修复索引
    tamperIndexSha(sbxIndex, ID.T6_1);
    r = runRecorder(sbx.recorder, ['--check', '--only', ID.T6_1]);
    assert.notStrictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /index entry drift bt-t6-row-sell-bypass-001: sha256/);
    r = runRecorder(sbx.recorder, ['--only', ID.T6_1]);
    assert.strictEqual(r.status, 0, r.msg);
    assert.deepStrictEqual(fs.readFileSync(sbxIndex), repoIndexBytes);
    assert.deepStrictEqual(fs.readFileSync(sbx.parentPath), repoParentBytes);
    assert.deepStrictEqual(fs.readFileSync(sbxFixture(ID.T6_1)), repoFixtureBytes.get(`${ID.T6_1}.json`));

    // 6. 父索引条目独立漂移（默认输出）：--check --only 拒绝，--only 只修复父索引条目
    tamperIndexSha(sbx.parentPath, ID.T5_2);
    r = runRecorder(sbx.recorder, ['--check', '--only', ID.T5_2]);
    assert.notStrictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /parent entry drift bt-t5-row-buy-fail-insufficient-balance-001: sha256/);
    r = runRecorder(sbx.recorder, ['--only', ID.T5_2]);
    assert.strictEqual(r.status, 0, r.msg);
    assert.deepStrictEqual(fs.readFileSync(sbx.parentPath), repoParentBytes);
    assert.deepStrictEqual(fs.readFileSync(sbxIndex), repoIndexBytes);

    // 7. fixture 缺失：--check --only 报 missing，--only 重录恢复
    fs.rmSync(sbxFixture(ID.T5_3));
    r = runRecorder(sbx.recorder, ['--check', '--only', ID.T5_3]);
    assert.notStrictEqual(r.status, 0, r.msg);
    assert.match(r.msg, new RegExp(`missing ${ID.T5_3}\\.json`));
    r = runRecorder(sbx.recorder, ['--only', ID.T5_3]);
    assert.strictEqual(r.status, 0, r.msg);
    assert.deepStrictEqual(fs.readFileSync(sbxFixture(ID.T5_3)), repoFixtureBytes.get(`${ID.T5_3}.json`));
    r = runRecorder(sbx.recorder, ['--check', '--only', ID.T5_3]);
    assert.strictEqual(r.status, 0, r.msg);

    // 8. 未知 id / 缺参数 fail-loud
    r = runRecorder(sbx.recorder, ['--only', 'does-not-exist']);
    assert.strictEqual(r.status, 1, r.msg);
    assert.match(r.msg, /--only no match: does-not-exist/);
    r = runRecorder(sbx.recorder, ['--check', '--only', 'does-not-exist']);
    assert.strictEqual(r.status, 1, r.msg);
    assert.match(r.msg, /--only no match: does-not-exist/);
    r = runRecorder(sbx.recorder, ['--only']);
    assert.strictEqual(r.status, 2, r.msg);
    r = runRecorder(sbx.recorder, ['--only', `${ID.T5_1},`]);
    assert.strictEqual(r.status, 2, r.msg);

    // 9. 多 id / 逗号 / 重复 / 前缀：去重后真实重录两项并保留其余索引条目
    tamperInputAmount(sbxFixture(ID.T5_1));
    tamperInputAmount(sbxFixture(ID.T7_2));
    r = runRecorder(sbx.recorder, ['--only', `${ID.T5_1},${ID.T5_1},bt-t7-row-stats`, '--only', ID.T5_1]);
    assert.strictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /wrote 2 fixtures \+ index \(9 indexed\)/);
    assert.deepStrictEqual(fs.readFileSync(sbxFixture(ID.T5_1)), repoFixtureBytes.get(`${ID.T5_1}.json`));
    assert.deepStrictEqual(fs.readFileSync(sbxFixture(ID.T7_2)), repoFixtureBytes.get(`${ID.T7_2}.json`));
    assert.deepStrictEqual(fs.readFileSync(sbxIndex), repoIndexBytes);
    assert.deepStrictEqual(fs.readFileSync(sbx.parentPath), repoParentBytes);
    r = runRecorder(sbx.recorder, ['--check', '--only', `${ID.T5_1},bt-t7-row-stats`, '--only', ID.T5_1]);
    assert.strictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /selected 2\/9 fixtures/);

    // 10. 沙箱全量 --check 在全部修复后仍为 0；全量录制仍产出与仓库逐字节一致
    r = runRecorder(sbx.recorder, ['--check']);
    assert.strictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /--check OK: 9 fixtures, index byte-identical/);
    r = runRecorder(sbx.recorder, []);
    assert.strictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /wrote 9 fixtures \+ index \(9 indexed\)/);
    assert.match(r.msg, /parent fixture-index\.json/);
    for (const [f, bytes] of repoFixtureBytes) {
        assert.deepStrictEqual(fs.readFileSync(path.join(sbx.outDir, f)), bytes, `full write drift: ${f}`);
    }
    assert.deepStrictEqual(fs.readFileSync(sbx.parentPath), repoParentBytes);

    // 11. --out 临时目录（副本）：修复工作、--check --only/全量正常、不触碰仓库父索引
    const outCopy = path.join(mkTmp('rm-row-rec-out-'), 'fixtures');
    fs.cpSync(FIXTURES_DIR, outCopy, { recursive: true });
    tamperInputAmount(path.join(outCopy, `${ID.T5_1}.json`));
    r = runRecorder(RECORDER, ['--check', '--only', ID.T5_1, '--out', outCopy]);
    assert.notStrictEqual(r.status, 0, r.msg);
    assert.match(r.msg, new RegExp(`drift ${ID.T5_1}\\.json`));
    r = runRecorder(RECORDER, ['--only', ID.T5_1, '--out', outCopy]);
    assert.strictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /wrote 1 fixture \+ index \(9 indexed\)/);
    assert.ok(!/parent fixture-index\.json/.test(r.msg), `--out must not touch parent:\n${r.msg}`);
    assert.deepStrictEqual(fs.readFileSync(path.join(outCopy, `${ID.T5_1}.json`)), repoFixtureBytes.get(`${ID.T5_1}.json`));
    assert.deepStrictEqual(fs.readFileSync(path.join(outCopy, 'index.json')), repoIndexBytes);
    assert.deepStrictEqual(fs.readFileSync(PARENT_INDEX), repoParentBytes);
    r = runRecorder(RECORDER, ['--check', '--only', ID.T5_1, '--out', outCopy]);
    assert.strictEqual(r.status, 0, r.msg);
    assert.match(r.msg, new RegExp(`selected 1/9 fixtures \\(${ID.T5_1}\\)`));
    assert.ok(!/parent fixture-index\.json/.test(r.msg), r.msg);
    r = runRecorder(RECORDER, ['--check', '--out', outCopy]);
    assert.strictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /--check OK: 9 fixtures, index byte-identical/);

    // 12. --out 全新空目录：--only 写 1 fixture + 1 条 index，--check --only 通过
    const freshOut = path.join(mkTmp('rm-row-rec-fresh-'), 'out');
    r = runRecorder(RECORDER, ['--only', ID.T6_1, '--out', freshOut]);
    assert.strictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /wrote 1 fixture \+ index \(1 indexed\)/);
    assert.deepStrictEqual(fs.readFileSync(path.join(freshOut, `${ID.T6_1}.json`)), repoFixtureBytes.get(`${ID.T6_1}.json`));
    const freshIdx = JSON.parse(fs.readFileSync(path.join(freshOut, 'index.json'), 'utf8'));
    assert.strictEqual(freshIdx.fixtures.length, 1);
    assert.strictEqual(freshIdx.fixtures[0].id, ID.T6_1);
    assert.strictEqual(freshIdx.fixtures[0].sha256, sha(repoFixtureBytes.get(`${ID.T6_1}.json`)));
    r = runRecorder(RECORDER, ['--check', '--only', ID.T6_1, '--out', freshOut]);
    assert.strictEqual(r.status, 0, r.msg);
    assert.match(r.msg, new RegExp(`selected 1/1 fixtures \\(${ID.T6_1}\\)`));

    // 12b. QA N-新1..5 边缘纪律：歧义前缀 fail-loud、索引缺失/损坏/重复/父条目顺序
    //      — all in an isolated sandbox so each case starts/restores cleanly.
    const edge = makeSandbox();
    const edgeFixture = (id) => path.join(edge.outDir, `${id}.json`);
    const edgeIndex = path.join(edge.outDir, 'index.json');
    const resetEdge = () => {
        for (const [f, bytes] of repoFixtureBytes) fs.writeFileSync(path.join(edge.outDir, f), bytes);
        fs.writeFileSync(edgeIndex, repoIndexBytes);
        fs.writeFileSync(edge.parentPath, repoParentBytes);
    };
    const restoreEdge = resetEdge;

    // N-新1: ambiguous prefix must fail-loud (non-zero) with candidates, no writes.
    for (const token of ['bt-t7', 'bt-t5', 'b']) {
        r = runRecorder(edge.recorder, ['--only', token]);
        assert.notStrictEqual(r.status, 0, `ambiguous --only ${token} must fail:\n${r.msg}`);
        assert.match(r.msg, new RegExp(`--only ambiguous prefix "${token}"`));
        assert.ok(!/wrote \d+ fixture/.test(r.msg), `ambiguous prefix must not write:\n${r.msg}`);
        r = runRecorder(edge.recorder, ['--check', '--only', token]);
        assert.notStrictEqual(r.status, 0, `ambiguous --check --only ${token} must fail:\n${r.msg}`);
        assert.match(r.msg, new RegExp(`--only ambiguous prefix "${token}"`));
        assert.deepStrictEqual(fs.readFileSync(edgeIndex), repoIndexBytes);
        assert.deepStrictEqual(fs.readFileSync(edge.parentPath), repoParentBytes);
    }
    // Exact id still wins even when it is a prefix of other ids.
    r = runRecorder(edge.recorder, ['--check', '--only', ID.T5_1]);
    assert.strictEqual(r.status, 0, r.msg);
    assert.match(r.msg, new RegExp(`selected 1/9 fixtures \\(${ID.T5_1}\\)`));

    // N-新2: missing index.json with existing fixture files -> fail-loud, no partial index/write.
    fs.rmSync(edgeIndex);
    tamperInputAmount(edgeFixture(ID.T5_1));
    const tamperedT51 = fs.readFileSync(edgeFixture(ID.T5_1));
    r = runRecorder(edge.recorder, ['--only', ID.T5_1]);
    assert.notStrictEqual(r.status, 0, `--only with missing index must fail:\n${r.msg}`);
    assert.match(r.msg, /missing index\.json.*refusing to write partial index/);
    assert.ok(!fs.existsSync(edgeIndex), 'missing-index failure must not create a partial index');
    assert.deepStrictEqual(fs.readFileSync(edgeFixture(ID.T5_1)), tamperedT51, 'missing-index failure must not write fixtures');
    r = runRecorder(edge.recorder, ['--check', '--only', ID.T5_1]);
    assert.notStrictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /missing index\.json/);
    resetEdge();

    // N-新3: corrupt child index -> formatted error (not bare SyntaxError), no writes.
    fs.writeFileSync(edgeIndex, '{ bad', 'utf8');
    tamperInputAmount(edgeFixture(ID.T5_1));
    r = runRecorder(edge.recorder, ['--only', ID.T5_1]);
    assert.notStrictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /invalid index\.json:/);
    assert.ok(!/SyntaxError/.test(r.msg), `corrupt index must not surface bare SyntaxError:\n${r.msg}`);
    assert.deepStrictEqual(fs.readFileSync(edgeFixture(ID.T5_1)), tamperedT51, 'corrupt-index failure must not write fixtures');
    assert.strictEqual(fs.readFileSync(edgeIndex, 'utf8'), '{ bad');
    r = runRecorder(edge.recorder, ['--check', '--only', ID.T5_1]);
    assert.notStrictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /invalid index\.json:/);
    assert.ok(!/SyntaxError/.test(r.msg), r.msg);
    resetEdge();

    // N-新3: missing parent / corrupt parent -> formatted error before any child write.
    fs.rmSync(edge.parentPath);
    tamperInputAmount(edgeFixture(ID.T5_1));
    r = runRecorder(edge.recorder, ['--only', ID.T5_1]);
    assert.notStrictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /missing parent fixture-index\.json/);
    assert.deepStrictEqual(fs.readFileSync(edgeFixture(ID.T5_1)), tamperedT51, 'missing parent must not partially write fixtures');
    assert.ok(!fs.existsSync(edge.parentPath));
    r = runRecorder(edge.recorder, ['--check', '--only', ID.T5_1]);
    assert.notStrictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /missing parent fixture-index\.json/);
    resetEdge();

    fs.writeFileSync(edge.parentPath, '{ bad', 'utf8');
    tamperInputAmount(edgeFixture(ID.T5_1));
    r = runRecorder(edge.recorder, ['--only', ID.T5_1]);
    assert.notStrictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /invalid parent fixture-index\.json:/);
    assert.ok(!/SyntaxError/.test(r.msg), `corrupt parent must not surface bare SyntaxError:\n${r.msg}`);
    assert.deepStrictEqual(fs.readFileSync(edgeFixture(ID.T5_1)), tamperedT51, 'corrupt parent must not partially write fixtures');
    assert.strictEqual(fs.readFileSync(edge.parentPath, 'utf8'), '{ bad');
    resetEdge();

    // N-新4: duplicate selected parent entry -> --only fail-loud, no partial write.
    const dupParent = JSON.parse(fs.readFileSync(edge.parentPath, 'utf8'));
    const t52Entry = dupParent.fixtures.find((e) => e.id === ID.T5_2);
    assert.ok(t52Entry, 'T5_2 parent entry missing');
    dupParent.fixtures.push(JSON.parse(JSON.stringify(t52Entry)));
    fs.writeFileSync(edge.parentPath, jsonText(dupParent), 'utf8');
    tamperNotes(edgeFixture(ID.T5_2));
    const tamperedT52 = fs.readFileSync(edgeFixture(ID.T5_2));
    r = runRecorder(edge.recorder, ['--only', ID.T5_2]);
    assert.notStrictEqual(r.status, 0, r.msg);
    assert.match(r.msg, new RegExp(`parent fixture-index\\.json duplicate entry ${ID.T5_2}`));
    assert.deepStrictEqual(fs.readFileSync(edgeFixture(ID.T5_2)), tamperedT52, 'duplicate parent must not partially write fixtures');
    r = runRecorder(edge.recorder, ['--check', '--only', ID.T5_2]);
    assert.notStrictEqual(r.status, 0, r.msg);
    assert.match(r.msg, new RegExp(`parent fixture-index\\.json duplicate entry ${ID.T5_2}`));
    resetEdge();

    // N-新4 (child): duplicate selected child index entry -> fail-loud, no writes.
    const dupChild = JSON.parse(fs.readFileSync(edgeIndex, 'utf8'));
    const c52 = dupChild.fixtures.find((e) => e.id === ID.T5_2);
    dupChild.fixtures.push(JSON.parse(JSON.stringify(c52)));
    fs.writeFileSync(edgeIndex, jsonText(dupChild), 'utf8');
    tamperNotes(edgeFixture(ID.T5_2));
    r = runRecorder(edge.recorder, ['--only', ID.T5_2]);
    assert.notStrictEqual(r.status, 0, r.msg);
    assert.match(r.msg, new RegExp(`index\\.json duplicate entry ${ID.T5_2}`));
    assert.deepStrictEqual(fs.readFileSync(edgeFixture(ID.T5_2)), tamperedT52);
    r = runRecorder(edge.recorder, ['--check', '--only', ID.T5_2]);
    assert.notStrictEqual(r.status, 0, r.msg);
    assert.match(r.msg, new RegExp(`index\\.json duplicate entry ${ID.T5_2}`));
    resetEdge();
    restoreEdge();

    // N-新5: missing parent entry at a non-last M2 position -> --only inserts at
    // canonical sorted position so full --check stays green and bytes match repo.
    const missingParent = JSON.parse(fs.readFileSync(edge.parentPath, 'utf8'));
    missingParent.fixtures = missingParent.fixtures.filter((e) => e.id !== ID.T5_3);
    fs.writeFileSync(edge.parentPath, jsonText(missingParent), 'utf8');
    r = runRecorder(edge.recorder, ['--only', ID.T5_3]);
    assert.strictEqual(r.status, 0, r.msg);
    assert.match(r.msg, /wrote 1 fixture \+ index \(9 indexed\)/);
    assert.deepStrictEqual(fs.readFileSync(edge.parentPath), repoParentBytes, 'missing non-last parent entry must be inserted in canonical order');
    r = runRecorder(edge.recorder, ['--check', '--only', ID.T5_3]);
    assert.strictEqual(r.status, 0, r.msg);
    r = runRecorder(edge.recorder, ['--check']);
    assert.strictEqual(r.status, 0, `full --check must pass after sorted parent insertion:\n${r.msg}`);
    assert.match(r.msg, /--check OK: 9 fixtures, index byte-identical/);
    resetEdge();

    // N-新5 final-entry case still works.
    const missingLast = JSON.parse(fs.readFileSync(edge.parentPath, 'utf8'));
    missingLast.fixtures = missingLast.fixtures.filter((e) => e.id !== ID.T7_2);
    fs.writeFileSync(edge.parentPath, jsonText(missingLast), 'utf8');
    r = runRecorder(edge.recorder, ['--only', ID.T7_2]);
    assert.strictEqual(r.status, 0, r.msg);
    assert.deepStrictEqual(fs.readFileSync(edge.parentPath), repoParentBytes);
    r = runRecorder(edge.recorder, ['--check']);
    assert.strictEqual(r.status, 0, r.msg);
    resetEdge();

    // 13. 测试结束仓库 fixtures/父索引字节未被触碰
    assert.deepStrictEqual(fs.readFileSync(PARENT_INDEX), repoParentBytes);
    assert.deepStrictEqual(fs.readFileSync(path.join(FIXTURES_DIR, 'index.json')), repoIndexBytes);

    console.log('_test_rust_parity_record_backtest_rows PASS');
    process.exitCode = 0;
} finally {
    for (const d of tmpDirs) {
        try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {}
    }
}
