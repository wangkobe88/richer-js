/* 零 DB 零网络：audit-windows.cjs（A2 批量审计编排器） */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');

process.exitCode = 1;
const ROOT = path.resolve(__dirname, '..');
const P = path.join(ROOT, 'plugins/strategy-loop/scripts');
const aw = require(path.join(P, 'audit-windows.cjs'));
const { buildWindowCacheScopeKey } = require(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'));

const checks = [];
function check(name, fn) { try { fn(); console.log(`ok - ${name}`); checks.push(true); } catch (e) { console.error(`FAIL - ${name}: ${e.stack || e.message}`); checks.push(false); } }

check('audit-windows: scope key 与 BacktestEngine.buildWindowCacheScopeKey 逐字一致', () => {
  const pairs = [
    ['2026-12-20T14:40:00Z', '2026-12-22T14:40:00Z'],
    ['2026-12-23T00:00:00Z', '2026-12-23T13:30:00Z'],
  ];
  for (const [s, e] of pairs) {
    assert.strictEqual(aw.windowCacheScopeKey(s, e), buildWindowCacheScopeKey(Date.parse(s), Date.parse(e)));
  }
});

check('audit-windows: buildPlan 推导缓存目录 / 输出 / 缺 id 报错', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rj-auditplan-'));
  const bf = path.join(dir, 'base.json');
  fs.writeFileSync(bf, JSON.stringify({
    windows: { w0: ['2026-12-20T14:40:00Z', '2026-12-22T14:40:00Z'], wp: ['2026-12-23T00:00:00Z', '2026-12-23T13:30:00Z'] },
    expIds: { w0: 'base-w0', wp: 'base-wp' },
  }));
  const args = aw.parseArgs(['--root', dir, '--baseline-json', bf, '--out-dir', path.join(dir, 'audit'), '--keys', 'w0,wp']);
  const plan = aw.buildPlan(args);
  assert.strictEqual(plan.steps.length, 2);
  assert.ok(plan.steps[0].cacheDir.endsWith(path.join('data/tick-cache/backtest', buildWindowCacheScopeKey(Date.parse('2026-12-20T14:40:00Z'), Date.parse('2026-12-22T14:40:00Z')))));
  assert.strictEqual(path.basename(plan.steps[1].outFile), 'audit-wp.jsonl.gz');
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, JSON.stringify({ windows: {}, expIds: { w0: 'x' } }));
  assert.throws(() => aw.buildPlan(aw.parseArgs(['--root', dir, '--baseline-json', bad, '--out-dir', path.join(dir, 'a')])), /缺窗口起止/);
});

check('audit-windows CLI: dry-run + 并发真跑（桩 audit 脚本）+ 缺缓存失败', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rj-auditrun-'));
  const windows = {
    w0: ['2026-12-20T14:40:00Z', '2026-12-22T14:40:00Z'],
    w1: ['2026-12-18T14:40:00Z', '2026-12-20T14:40:00Z'],
  };
  const bl = { windows, expIds: { w0: 'e0', w1: 'e1' } };
  const bf = path.join(dir, 'base.json'); fs.writeFileSync(bf, JSON.stringify(bl));
  const ef = path.join(dir, 'exps.json'); fs.writeFileSync(ef, JSON.stringify({ ids: { w0: 't0', w1: 't1' } }));
  for (const [k, w] of Object.entries(windows)) {
    fs.mkdirSync(path.join(dir, 'data/tick-cache/backtest', aw.windowCacheScopeKey(w[0], w[1])), { recursive: true });
  }
  const stub = path.join(dir, 'stub-audit.cjs');
  fs.writeFileSync(stub, `const fs=require('fs'); const [exp,dir,out]=process.argv.slice(2); fs.mkdirSync(require('path').dirname(out),{recursive:true}); fs.writeFileSync(out,'{"ok":true}\\n'); fs.writeFileSync(out+'.summary.json', JSON.stringify({ exp, signals: 3, sumPnl: 0.5 })); console.log('AUDIT_OK '+out);\n`);
  const outDir = path.join(dir, 'audit');
  const dry = spawnSync(process.execPath, [path.join(P, 'audit-windows.cjs'), '--root', dir, '--baseline-json', bf, '--experiments', ef, '--out-dir', outDir, '--dry-run'], { encoding: 'utf8' });
  assert.strictEqual(dry.status, 0, dry.stderr);
  const dryMsg = JSON.parse(dry.stdout);
  assert.strictEqual(dryMsg.dryRun, true);
  assert.strictEqual(dryMsg.plan.steps[0].expId, 't0');
  assert.strictEqual(dryMsg.plan.steps[0].cacheExists, true);
  const run = spawnSync(process.execPath, [path.join(P, 'audit-windows.cjs'), '--root', dir, '--baseline-json', bf, '--experiments', ef, '--out-dir', outDir, '--jobs', '2', '--audit-script', stub], { encoding: 'utf8' });
  assert.strictEqual(run.status, 0, run.stderr + run.stdout);
  assert.ok(run.stdout.includes('AUDIT_ALL_OK'));
  const idx = JSON.parse(fs.readFileSync(path.join(outDir, 'audit-index.json'), 'utf8'));
  assert.strictEqual(idx.ok, true);
  assert.deepStrictEqual(idx.results.map((r) => r.expId), ['t0', 't1']);
  assert.strictEqual(idx.results[0].summary.signals, 3);
  assert.ok(fs.existsSync(path.join(outDir, 'audit-w1.log')));
  // 缺缓存 → 提前失败
  fs.rmSync(path.join(dir, 'data/tick-cache/backtest', aw.windowCacheScopeKey(windows.w1[0], windows.w1[1])), { recursive: true, force: true });
  const fail = spawnSync(process.execPath, [path.join(P, 'audit-windows.cjs'), '--root', dir, '--baseline-json', bf, '--experiments', ef, '--out-dir', outDir, '--audit-script', stub], { encoding: 'utf8' });
  assert.strictEqual(fail.status, 1);
  assert.ok(fail.stdout.includes('TICK_CACHE_MISSING'));
});

console.log(`\n_test_strategy_loop_audit_windows: ${checks.every(Boolean) ? 'all passed' : checks.filter((x) => !x).length + ' FAILED'}`);
if (checks.every(Boolean)) process.exitCode = 0;
