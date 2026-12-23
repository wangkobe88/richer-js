/* 零 DB 零网络：prepare-worktree.cjs（隔离 worktree 资产补齐） */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');
process.exitCode = 1;
const ROOT = path.resolve(__dirname, '..');
const P = path.join(ROOT, 'plugins/strategy-loop/scripts/prepare-worktree.cjs');
const pw = require(P);
let failed = 0;
function check(name, fn) { try { fn(); console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}: ${e.stack || e.message}`); } }

check('prepare-worktree: 补齐 node_modules/.env/缺的 migration，幂等且不覆盖既有 .env', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rj-prepwt-'));
  const mainDir = path.join(dir, 'main'); const wt = path.join(dir, 'wt');
  fs.mkdirSync(path.join(mainDir, 'node_modules/pkg'), { recursive: true });
  fs.mkdirSync(path.join(mainDir, 'config'), { recursive: true });
  fs.mkdirSync(path.join(mainDir, 'migrations'), { recursive: true });
  fs.writeFileSync(path.join(mainDir, 'config/.env'), 'SECRET=1\n');
  fs.writeFileSync(path.join(mainDir, 'migrations/a.sql'), '-- a\n');
  fs.writeFileSync(path.join(mainDir, 'migrations/ignored.sql'), '-- ignored\n');
  fs.mkdirSync(path.join(wt, 'migrations'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'migrations/a.sql'), '-- a\n');
  fs.mkdirSync(path.join(wt, 'config'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'config/.env'), 'LOCAL=1\n');
  const plan = pw.planAssets(mainDir, wt);
  assert.deepStrictEqual(plan.map((x) => x.reason).sort(), ['ignored-migration', 'node_modules']);
  pw.applyAssets(plan);
  assert.ok(fs.lstatSync(path.join(wt, 'node_modules')).isSymbolicLink());
  assert.ok(fs.lstatSync(path.join(wt, 'migrations/ignored.sql')).isSymbolicLink());
  assert.ok(fs.realpathSync(path.join(wt, 'migrations/ignored.sql')) === fs.realpathSync(path.join(mainDir, 'migrations/ignored.sql')));
  assert.strictEqual(fs.readFileSync(path.join(wt, 'config/.env'), 'utf8'), 'LOCAL=1\n');
  assert.strictEqual(pw.planAssets(mainDir, wt).length, 0);
});

check('prepare-worktree CLI --dry-run 不落盘且输出动作', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rj-prepwtcli-'));
  const mainDir = path.join(dir, 'main'); const wt = path.join(dir, 'wt');
  fs.mkdirSync(path.join(mainDir, 'node_modules'), { recursive: true });
  fs.mkdirSync(path.join(mainDir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(mainDir, 'config/.env'), 'X=1\n');
  fs.mkdirSync(path.join(wt, 'config'), { recursive: true });
  fs.mkdirSync(path.join(wt, 'migrations'), { recursive: true });
  const r = spawnSync(process.execPath, [P, '--main', mainDir, '--worktree', wt, '--dry-run'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.dryRun, true);
  assert.strictEqual(out.actions.length, 2);
  assert.ok(!fs.existsSync(path.join(wt, 'node_modules')));
  assert.ok(!fs.existsSync(path.join(wt, 'config/.env')));
});

console.log(`\n_test_strategy_loop_prepare_worktree: ${failed ? failed + ' FAILED' : 'all passed'}`);
if (!failed) process.exitCode = 0;
