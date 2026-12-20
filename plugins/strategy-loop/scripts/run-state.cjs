#!/usr/bin/env node
'use strict';
/**
 * 每日策略闭环：run 状态文件管理（可断点续跑 / 审计留痕）。
 * 状态默认写入 <repo>/strategy-loop-runs/<runId>/state.json（项目目录下迭代归档，随 git 跟踪；每次迭代中间数据与最终报告都放这里）。
 *
 * 用法：
 *   node run-state.cjs init --run-id <id> --mode propose|interactive|auto --plan <plan.json> [--base <dir>]
 *   node run-state.cjs set --state <state.json> --key a.b --value-json '<json>'
 *   node run-state.cjs set --state <state.json> --key a.b --file <value.json>
 *   node run-state.cjs stage --state <state.json> --name <stage> --status done|failed|running --note "..."
 *   node run-state.cjs log --state <state.json> --message "..."
 *   node run-state.cjs show --state <state.json>
 */
const fs = require('fs');
const path = require('path');

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function atomicWriteJson(file, obj) {
  const abs = path.resolve(file);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  fs.renameSync(tmp, abs);
}

function initState({ runId, mode, plan, baseDir }) {
  if (!/^[A-Za-z0-9._-]+$/.test(runId)) throw new Error('run-id 只允许字母数字 . _ -');
  if (!['propose', 'interactive', 'auto'].includes(mode)) throw new Error('mode 须为 propose|interactive|auto');
  if (!plan || !Array.isArray(plan.windows)) throw new Error('plan 缺 windows');
  const base = path.resolve(baseDir || path.join(process.cwd(), 'strategy-loop-runs'));
  const dir = path.join(base, runId);
  const file = path.join(dir, 'state.json');
  if (fs.existsSync(file)) {
    return { reused: true, file, dir, state: loadJson(file) };
  }
  const now = new Date().toISOString();
  const state = {
    version: 1,
    runId,
    mode,
    createdAt: now,
    updatedAt: now,
    anchor: plan.anchor,
    windows: plan.windows.map((w) => ({ key: w.key, start: w.start, end: w.end })),
    stages: [],
    baseline: null,
    analysis: null,
    proposals: [],
    landing: null,
    log: [],
  };
  atomicWriteJson(file, state);
  return { reused: false, file, dir, state };
}

function setPath(obj, dottedKey, value) {
  const parts = dottedKey.split('.').filter(Boolean);
  if (!parts.length) throw new Error('key 为空');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (cur[k] === null || typeof cur[k] !== 'object' || Array.isArray(cur[k])) cur[k] = {};
    cur = cur[k];
  }
  cur[parts[parts.length - 1]] = value;
  return obj;
}

function touch(state) {
  state.updatedAt = new Date().toISOString();
  return state;
}

function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const arg = (k, dflt) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log('用法见文件头：init | set | stage | log | show');
    return;
  }
  if (cmd === 'init') {
    const runId = arg('--run-id');
    const mode = arg('--mode', 'interactive');
    const planFile = arg('--plan');
    const baseDir = arg('--base');
    if (!runId || !planFile) throw new Error('init 需要 --run-id 与 --plan');
    const plan = loadJson(path.resolve(planFile));
    const r = initState({ runId, mode, plan, baseDir });
    console.log(`${r.reused ? 'STATE_REUSED' : 'STATE_INIT'} ${r.file}`);
    console.log(`RUN_ID=${r.state.runId} MODE=${r.state.mode} ANCHOR=${r.state.anchor}`);
    return;
  }
  const stateFile = arg('--state');
  if (!stateFile) throw new Error(`${cmd} 需要 --state <state.json>`);
  const abs = path.resolve(stateFile);
  const state = loadJson(abs);
  if (cmd === 'set') {
    const key = arg('--key');
    if (!key) throw new Error('set 需要 --key');
    let value;
    const valJson = arg('--value-json');
    const file = arg('--file');
    if (file) value = loadJson(path.resolve(file));
    else if (valJson !== undefined) value = JSON.parse(valJson);
    else throw new Error('set 需要 --value-json 或 --file');
    setPath(state, key, value);
    touch(state);
    atomicWriteJson(abs, state);
    console.log(`STATE_SET ${key}`);
    return;
  }
  if (cmd === 'stage') {
    const name = arg('--name');
    const status = arg('--status', 'done');
    const note = arg('--note', '');
    if (!name) throw new Error('stage 需要 --name');
    state.stages = state.stages || [];
    state.stages.push({ name, status, note, at: new Date().toISOString() });
    touch(state);
    atomicWriteJson(abs, state);
    console.log(`STAGE ${name} ${status}`);
    return;
  }
  if (cmd === 'log') {
    const message = arg('--message');
    if (!message) throw new Error('log 需要 --message');
    state.log = state.log || [];
    state.log.push({ at: new Date().toISOString(), message });
    touch(state);
    atomicWriteJson(abs, state);
    console.log('LOG_OK');
    return;
  }
  if (cmd === 'show') {
    console.log(JSON.stringify(state, null, 2));
    return;
  }
  throw new Error(`未知命令: ${cmd}`);
}

module.exports = { initState, setPath, atomicWriteJson, loadJson };

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error('FATAL ' + (e.stack || e.message));
    process.exit(1);
  }
}
