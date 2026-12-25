#!/usr/bin/env node
'use strict';
/**
 * 正式单测运行器（零 DB 零网络；单测自身不得联网/连库）。
 *
 * 目标：把 Agent Team 的「改完代码 → 跑一堆受影响单测 → 区分自己引入的回归与 main 存量失败」
 * 收敛为一条命令：
 *   node plugins/strategy-loop/scripts/test-runner.cjs --changed [--base origin/main]
 *        [--only _test_gate_layer,_test_point_type_router] [--jobs 4] [--timeout-sec 180]
 *        [--known-failures test/_test_known_failures.json]
 *        [--write-known-failures <file>] [--json <out>] [--list] [--strict]
 *
 * 特性：
 *  - 默认扫描 `test/`（cleanup phase 2 起仅保留 Rust parity/切换 + Agent Team 核心测试）；
 *    `--legacy` 扫描 `legacy/js/test/`（冻结旧 JS oracle；相对路径已不指向仓库根，见
 *    `legacy/js/test/README.md`，推荐在 `legacy-js-final-20261225` tag worktree 中运行）。
 *  - `--changed`：按 git diff（baseRef..worktree，含未提交）选中受影响测试；映射
 *    来源=变更测试文件本身 + 变更源码文件名/差异标识符/导出符号匹配测试文本；
 *    代码变更若没选中任何测试则安全回退全量并标 fallbackAll。
 *  - 并行执行 `--jobs N`（缺省 4）；时序敏感测试（replay_yield 等）固定走串行 lane。
 *  - 每测试独立 TMPDIR + 超时 SIGKILL；输出只保留截断 tail，避免日志爆炸。
 *  - 已知基线失败文件：同一文件 failCount/tail 完全吻合 → `known_failure`（不阻断），
 *    同一文件出现新失败数变化 → `new_failure`（阻断）。exitCode：0 无新失败 / 1 有新失败 / 2 参数错误。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const SERIAL_TEST_PATTERNS = [/replay_yield/i, /_test_backtest_parallel_runner/i];

function testDirFor(repoRoot, legacy = false) {
  return legacy ? path.join(repoRoot, 'legacy', 'js', 'test') : path.join(repoRoot, 'test');
}

function discoverTests(repoRoot, { legacy = false } = {}) {
  const dir = testDirFor(repoRoot, legacy);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /^_test_.*\.cjs$/.test(f)).sort().map((f) => path.join(dir, f));
}

function normalizeTestSpec(repoRoot, spec, { legacy = false } = {}) {
  const dir = testDirFor(repoRoot, legacy);
  const s = String(spec).trim();
  if (!s) return null;
  let base = path.basename(s);
  if (!base.endsWith('.cjs')) base = `${base}.cjs`;
  if (!base.startsWith('_test_')) {
    // 允许传去掉 _test_ 前缀的名字
    const alt = `_test_${base}`;
    if (fs.existsSync(path.join(dir, base))) return path.join(dir, base);
    if (fs.existsSync(path.join(dir, alt))) return path.join(dir, alt);
    return path.join(dir, base);
  }
  return path.join(dir, base);
}

function gitLines(repoRoot, args) {
  try {
    const out = execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out ? out.split('\n').filter(Boolean) : [];
  } catch (_) { return []; }
}

const STOPWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'true', 'false', 'null', 'undefined', 'require', 'from', 'import', 'export',
  'async', 'await', 'typeof', 'Object', 'Array', 'Number', 'String', 'Boolean', 'Math', 'JSON', 'module', 'exports',
  'class', 'extends', 'this', 'that', 'with', 'without', 'value', 'values', 'result', 'results', 'test', 'tests', 'check',
  'assert', 'strictEqual', 'deepStrictEqual', 'ok', 'console', 'log', 'line', 'lines', 'file', 'files', 'data', 'node',
  'path', 'root', 'true', 'false', 'else', 'elseif', 'continue', 'break', 'throw', 'try', 'catch', 'finally', 'new', 'for',
  'while', 'if', 'else', 'switch', 'case', 'default', 'void', 'delete', 'in', 'of', 'instanceof', 'NaN', 'Infinity',
  'push', 'map', 'filter', 'reduce', 'join', 'split', 'slice', 'length', 'keys', 'values', 'entries', 'includes', 'match',
  'replace', 'startsWith', 'endsWith', 'trim', 'String', 'Number', 'Boolean', 'Set', 'Map', 'Promise', 'Date', 'Error',
  'source', 'target', 'notes', 'note', 'summary', 'total', 'count', 'name', 'item', 'items', 'index', 'args', 'argv',
  'entry', 'liquidity', 'dumping', 'organized', 'famous', 'anti_cheat', 'trend', 'participation',
  'main', 'usage', 'utf8', 'core', 'engine', 'trading-engine', 'market-analysis', 'scripts', 'plugins', 'strategy-loop', 'src', 'test', 'tests', 'build', 'parse', 'format',
  'mean', 'median', 'quantile', 'rateStats', 'mulberry32', 'prepare', 'parseArgs', 'zlib', 'package', 'winRate', 'read', 'write', 'text', 'error', 'err', 'len', 'size', 'type', 'key', 'val', 'object', 'array', 'string', 'number', 'boolean', 'exports', 'root', 'path', 'json', 'http', 'https', 'config', 'default', 'options', 'option', 'output', 'input', 'status', 'result', 'results', 'args', 'argv', 'mode', 'label', 'title', 'desc', 'description', 'reason', 'reasons', 'final', 'known', 'search', 'sort', 'order', 'group', 'limit', 'offset', 'start', 'end', 'time', 'date', 'day', 'week', 'month', 'year', 'hour', 'minute', 'second', 'millisecond', 'ms', 'sec', 'run', 'call', 'apply', 'bind', 'new', 'old', 'first', 'last', 'next', 'prev', 'min', 'max', 'avg', 'sum', 'all', 'any', 'some', 'every', 'find', 'filter', 'map', 'reduce', 'includes', 'has', 'get', 'set', 'add', 'remove', 'delete', 'update', 'create', 'clone', 'copy', 'move', 'reset', 'clear', 'flush', 'close', 'open', 'load', 'save', 'store', 'cache', 'lock', 'unlock', 'guard', 'check', 'validate', 'normalize', 'parse', 'format', 'render', 'print', 'log', 'warn', 'info', 'debug', 'trace', 'fatal', 'throw', 'catch', 'finally',
]);

function extractTokens(text) {
  const out = new Set();
  for (const m of String(text).matchAll(/[A-Za-z_][A-Za-z0-9_]{3,}/g)) {
    const t = m[0];
    if (!STOPWORDS.has(t)) out.add(t);
  }
  for (const m of String(text).matchAll(/'([A-Za-z0-9_\-.:]{4,})'|"([A-Za-z0-9_\-.:]{4,})"/g)) {
    const t = m[1] || m[2];
    if (t && !STOPWORDS.has(t)) out.add(t);
  }
  return out;
}

function exportedSymbolsFromSource(src) {
  const out = new Set();
  const mod = src.match(/module\.exports\s*=\s*\{([\s\S]*?)\n\};?/);
  if (mod) {
    for (const m of mod[1].matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*(?::|,)/g)) out.add(m[1]);
    return out;
  }
  for (const m of src.matchAll(/^module\.exports\.([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)) out.add(m[1]);
  if (out.size) return out;
  for (const m of src.matchAll(/^(?:function|const|let|var|class)\s+([A-Za-z_][A-Za-z0-9_]*)/gm)) out.add(m[1]);
  return out;
}

/** 去掉行尾注释（尊重引号），避免版本注释长行污染 token。 */
function stripLineComment(line) {
  let q = null;
  for (let i = 0; i < line.length - 1; i++) {
    const c = line[i];
    if (q) { if (c === '\\') { i++; continue; } if (c === q) q = null; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; continue; }
    if (c === '/' && line[i + 1] === '/') return line.slice(0, i);
  }
  return line;
}

/** 从 diff 提取高信号 token：代码区字符串字面量（arm 名称/版本号） + diff 中出现的导出符号。 */
function extractDiffTokens(diffText, exportedSet = new Set()) {
  const out = new Set();
  for (const rawLine of String(diffText || '').split(/\r?\n/)) {
    if (!rawLine || /^(?:\+\+\+|---|@@|diff |index )/.test(rawLine)) continue;
    if (!(rawLine.startsWith('+') || rawLine.startsWith('-'))) continue;
    let body = rawLine.slice(1).trim();
    if (!body || body.startsWith('//') || body.startsWith('*') || body.startsWith('/*')) continue;
    body = stripLineComment(body);
    for (const m of body.matchAll(/['"`]([^'"`\n]{4,})['"`]/g)) {
      const lit = m[1];
      if (!STOPWORDS.has(lit) && (/^[a-z][a-z0-9_]{3,}$/.test(lit) || /^[A-Z]{2,}\d+[A-Z0-9_]*$/.test(lit))) out.add(lit);
    }
    for (const m of body.matchAll(/\b[A-Za-z_][A-Za-z0-9_]{4,}\b/g)) {
      if (exportedSet.has(m[0]) && !STOPWORDS.has(m[0])) out.add(m[0]);
    }
  }
  return out;
}

function gitZList(repoRoot, args) {
  try {
    const out = execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\0').filter(Boolean);
  } catch (_) { return []; }
}

function changedFilesFromGit(repoRoot, baseRef) {
  const tracked = gitZList(repoRoot, ['diff', '--name-only', '--diff-filter=ACMR', '-z', baseRef]);
  const untracked = gitZList(repoRoot, ['ls-files', '--others', '--exclude-standard', '-z']);
  return [...new Set([...tracked, ...untracked])].filter((f) => f && !f.startsWith('strategy-loop-runs/') && !f.startsWith('logs/'));
}

/**
 * 纯决定：根据变更文件 + 各测试文本选受影响测试。
 * @param {string[]} changedFiles - repo-relative
 * @param {Array<{file:string, text:string}>} testTexts - file 绝对路径或相对
 * @param {Object} fileTokens - changedFile -> Set(tokens)（可选；缺省由测试方注入）
 */
function selectTestsByTokens(changedFiles, testTexts, fileTokens = {}) {
  const changedSet = new Set(changedFiles);
  const tokens = new Set();
  const directTests = new Set();
  for (const f of changedFiles) {
    if (/^(?:legacy\/js\/)?test\/_test_.*\.cjs$/.test(f)) directTests.add(path.basename(f));
    const metaOnly = /\.md$/i.test(f) || /^docs\//.test(f) || /^test\//.test(f) || /package(?:-lock)?\.json$/i.test(f);
    if (!metaOnly) {
      const base = path.basename(f).replace(/\.[^.]+$/, '');
      if (base && base.length >= 4 && !STOPWORDS.has(base)) tokens.add(base);
    }
    for (const t of (fileTokens[f] || [])) if (t && !STOPWORDS.has(t)) tokens.add(t);
  }
  const tokenList = [...tokens];
  const selected = [];
  const reasons = {};
  for (const t of testTexts) {
    const bn = path.basename(t.file);
    if (directTests.has(bn)) {
      selected.push(t.file); reasons[bn] = ['changed-test']; continue;
    }
    const hit = tokenList.filter((tok) => t.text.includes(tok));
    if (hit.length) { selected.push(t.file); reasons[bn] = hit.slice(0, 8); }
  }
  return { files: selected, reasons, tokens: tokenList, changedFiles };
}

function selectImpactedTests(repoRoot, { baseRef = 'HEAD', only = null, legacy = false } = {}) {
  const allTests = discoverTests(repoRoot, { legacy });
  const changedFiles = changedFilesFromGit(repoRoot, baseRef);
  if (Array.isArray(only) && only.length) {
    const selected = [...new Set(only.map((s) => normalizeTestSpec(repoRoot, s, { legacy })))].filter((f) => fs.existsSync(f));
    return { files: selected, reasons: Object.fromEntries(selected.map((f) => [path.basename(f), ['--only']])), tokens: [], changedFiles, allTests, fallbackAll: false };
  }
  const testTexts = allTests.map((f) => ({ file: f, text: fs.readFileSync(f, 'utf8') }));
  const fileTokens = {};
  for (const f of changedFiles) {
    const abs = path.join(repoRoot, f);
    if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue;
    const toks = new Set();
    // 文档/策略归档不参与源码测试选择；test/ 下变更测试直接选中，不再抽 token（避免测试文本通用词污染）
    if (/\.md$/i.test(f) || f.startsWith('docs/') || f.startsWith('test/')) { fileTokens[f] = toks; continue; }
    const isCode = /\.(?:js|cjs|mjs)$/.test(f);
    let exported = new Set();
    if (isCode) {
      try { exported = exportedSymbolsFromSource(fs.readFileSync(abs, 'utf8')); } catch (_) {}
    }
    if (/\.json$/i.test(f)) {
      if (/package(?:-lock)?\.json$/i.test(f)) { fileTokens[f] = toks; continue; }
      // 配置/名单：用文件名片段（如 sybil-clusters -> sybil/clusters）匹配相关测试，不展开大 JSON 内容
      for (const part of path.basename(f, path.extname(f)).split(/[-_.]+/)) {
        if (part.length >= 4 && !STOPWORDS.has(part)) toks.add(part);
      }
      fileTokens[f] = toks; continue;
    }
    const diff = gitLines(repoRoot, ['diff', '--unified=0', baseRef, '--', f]).join('\n');
    if (diff) {
      for (const t of extractDiffTokens(diff, exported)) toks.add(t);
    } else {
      // 未跟踪新文件：只取导出符号（不扫全文通用词）
      for (const t of exported) if (t.length >= 4 && !STOPWORDS.has(t)) toks.add(t);
    }
    fileTokens[f] = toks;
  }
  const res = selectTestsByTokens(changedFiles, testTexts, fileTokens);
  let selected = res.files;
  let fallbackAll = false;
  const codeChanged = changedFiles.some((f) => /^(?:src|scripts|plugins)\//.test(f));
  if (!selected.length && codeChanged) {
    selected = allTests; fallbackAll = true;
  }
  return { files: selected, reasons: res.reasons, tokens: res.tokens, changedFiles, allTests, fallbackAll };
}

function parseFailCount(out) {
  const text = String(out || '');
  const patterns = [
    /(\d+)\s+failed/i,
    /(\d+)\s*项?失败/,
    /失败[:：]?\s*(\d+)/,
    /(\d+)\s+通过\s*\/\s*(\d+)\s+失败/,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m) return Number(m[1]);
  }
  return null;
}

function canonicalizeTail(text, repoRoot) {
  let s = String(text || '');
  s = s.replace(/\(node:\d+\)/g, '(node:PID)');
  const variants = new Set();
  if (repoRoot) {
    variants.add(path.resolve(repoRoot));
    try { variants.add(fs.realpathSync(repoRoot)); } catch (_) {}
    try { variants.add(path.dirname(fs.realpathSync(path.join(repoRoot, 'node_modules')))); } catch (_) {}
  }
  const list = [...variants].filter((x) => x && x.length > 1).sort((a, b) => b.length - a.length);
  for (const v of list) s = s.split(v).join('<ROOT>');
  return s;
}

function tailOf(stdout, stderr, repoRoot = null, max = 4) {
  const s = `${stdout || ''}\n${stderr || ''}`.trim();
  if (!s) return '';
  const lines = s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
    .filter((l) => !/ExperimentalWarning: CommonJS module/.test(l)
      && !/Support for loading ES Module in require\(\)/.test(l)
      && !/Use `node --trace-warnings/.test(l));
  const raw = lines.slice(-max).join(' | ').slice(0, 600);
  return canonicalizeTail(raw, repoRoot);
}

function runSingleTest(repoRoot, testFile, { timeoutMs = 60000, maxBuffer = 256 * 1024 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rjtr-'));
    const child = spawn(process.execPath, [testFile], {
      cwd: repoRoot,
      env: { ...process.env, TMPDIR: tmp },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = ''; let stderr = ''; let timedOut = false;
    const append = (buf, chunk) => {
      const s = chunk.toString('utf8');
      return (buf + s).length > maxBuffer ? (buf + s).slice(-maxBuffer) : buf + s;
    };
    child.stdout.on('data', (c) => { stdout = append(stdout, c); });
    child.stderr.on('data', (c) => { stderr = append(stderr, c); });
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch (_) {}
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
      resolve({ file: testFile, status: 'error', rc: -1, durationMs: Date.now() - started, failCount: null, tail: canonicalizeTail(String(err && err.message || err), repoRoot), timedOut: false });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
      const combined = `${stdout}\n${stderr}`;
      const tail = tailOf(stdout, stderr, repoRoot);
      let status = 'pass';
      if (timedOut) status = 'timeout';
      else if (code !== 0) status = 'fail';
      resolve({
        file: testFile, status, rc: code == null ? -1 : code, signal: signal || null,
        durationMs: Date.now() - started, failCount: parseFailCount(combined), tail,
        timedOut,
      });
    });
  });
}

async function runTests(repoRoot, files, { jobs = 4, timeoutMs = 60000 } = {}) {
  const start = Date.now();
  const results = [];
  const serialLane = [];
  const normalLane = [];
  for (const f of files) {
    if (SERIAL_TEST_PATTERNS.some((re) => re.test(path.basename(f)))) serialLane.push(f);
    else normalLane.push(f);
  }
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= normalLane.length) break;
      const r = await runSingleTest(repoRoot, normalLane[i], { timeoutMs });
      results.push(r);
    }
  };
  const n = Math.max(1, Math.min(Number(jobs) || 1, normalLane.length || 1));
  await Promise.all(Array.from({ length: n }, () => worker()));
  for (const f of serialLane) results.push(await runSingleTest(repoRoot, f, { timeoutMs }));
  results.sort((a, b) => path.basename(a.file).localeCompare(path.basename(b.file)));
  return { results, durationMs: Date.now() - start, serialLane: serialLane.map((f) => path.basename(f)) };
}

function loadKnownFailures(file) {
  if (!file || !fs.existsSync(file)) return { entries: new Map(), meta: null };
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const arr = Array.isArray(raw) ? raw : (Array.isArray(raw.failed) ? raw.failed : []);
  const entries = new Map();
  for (const e of arr) {
    const name = typeof e === 'string' ? e : path.basename(e.file || e.name || '');
    if (!name) continue;
    entries.set(name, typeof e === 'string' ? { file: name, failCount: null, tail: null } : e);
  }
  return { entries, meta: { generatedAt: raw.generatedAt || null, commit: raw.commit || null } };
}

function annotateKnownFailures(results, known) {
  const entries = known && known.entries ? known.entries : new Map();
  for (const r of results) {
    const bn = path.basename(r.file);
    if (r.status === 'pass') { r.known = entries.has(bn); r.final = r.known ? 'baseline_now_pass' : 'pass'; continue; }
    const k = entries.get(bn);
    if (!k) { r.known = false; r.final = r.status === 'timeout' ? 'timeout' : 'new_failure'; continue; }
    const sameCount = k.failCount != null && r.failCount != null && Number(k.failCount) === Number(r.failCount);
    const sameTail = k.tail != null && k.tail === r.tail;
    r.known = true;
    r.final = (sameCount || sameTail) ? 'known_failure' : 'known_file_changed';
  }
  return results;
}

function buildKnownFailurePayload(results, repoRoot) {
  let commit = null;
  try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim(); } catch (_) {}
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    commit,
    note: '已知基线失败清单：同文件 failCount/tail 命中→known_failure（不阻断）；同文件失败数/tail 变化→known_file_changed（阻断）。用 test-runner --write-known-failures 更新。',
    failed: results.filter((r) => r.status !== 'pass').map((r) => ({
      file: path.basename(r.file), status: r.status, rc: r.rc, failCount: r.failCount, tail: r.tail,
    })),
  };
}

function parseArgs(argv) {
  const out = {
    changed: false, baseRef: null, only: null, jobs: 4, timeoutSec: 180,
    knownFailures: null, writeKnownFailures: null, jsonOut: null, list: false, quiet: false, strict: false,
    legacy: false,
    root: path.resolve(__dirname, '..', '..', '..'),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--changed') out.changed = true;
    else if (a === '--legacy') out.legacy = true;
    else if (a === '--base') out.baseRef = argv[++i];
    else if (a === '--only') out.only = String(argv[++i]).split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--jobs') out.jobs = Number(argv[++i]);
    else if (a === '--timeout-sec') out.timeoutSec = Number(argv[++i]);
    else if (a === '--known-failures') out.knownFailures = argv[++i];
    else if (a === '--write-known-failures') out.writeKnownFailures = argv[++i];
    else if (a === '--json') out.jsonOut = argv[++i];
    else if (a === '--list') out.list = true;
    else if (a === '--quiet') out.quiet = true;
    else if (a === '--strict') out.strict = true;
    else if (a === '--root') out.root = path.resolve(argv[++i]);
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

function usage() {
  return [
    '用法: node plugins/strategy-loop/scripts/test-runner.cjs [--changed [--base <ref>]] [--only a,b]',
    '  [--jobs 4] [--timeout-sec 180] [--known-failures <file>] [--write-known-failures <file>]',
    '  [--json <file>] [--list] [--quiet] [--strict] [--root <repo>] [--legacy]',
    '  --legacy: 扫描 legacy/js/test/（冻结旧 JS oracle；相对路径需 tag/路径恢复，见 legacy/js/test/README.md）',
  ].join('\n');
}

function defaultBaseRef(repoRoot) {
  try { execFileSync('git', ['rev-parse', '--verify', '--quiet', 'origin/main'], { cwd: repoRoot, stdio: 'ignore' }); return 'origin/main'; } catch (_) {}
  return 'HEAD';
}

async function main(argv) {
  const args = parseArgs(argv);
  if (args.help) { console.log(usage()); return; }
  const repoRoot = args.root;
  let sel;
  if (args.legacy && !args.quiet) {
    process.stderr.write('[test-runner] --legacy：扫描 legacy/js/test/（冻结旧 JS oracle；相对路径 __dirname/.. 已不指向仓库根，推荐切 legacy-js-final-20261225 tag 运行）\n');
  }
  if (args.only && args.only.length) sel = selectImpactedTests(repoRoot, { only: args.only, legacy: args.legacy });
  else if (args.changed) sel = selectImpactedTests(repoRoot, { baseRef: args.baseRef || defaultBaseRef(repoRoot), legacy: args.legacy });
  else sel = { files: discoverTests(repoRoot, { legacy: args.legacy }), reasons: {}, tokens: [], changedFiles: [], allTests: discoverTests(repoRoot, { legacy: args.legacy }), fallbackAll: false };
  if (!sel.files.length) {
    const out = { ok: true, selected: 0, passed: 0, failed: 0, newFailures: 0, durationMs: 0, note: '无选中测试（变更仅文档/非代码，或路径不匹配）' };
    console.log(JSON.stringify(out, null, 2));
    if (args.jsonOut) { fs.mkdirSync(path.dirname(args.jsonOut), { recursive: true }); fs.writeFileSync(args.jsonOut, JSON.stringify(out, null, 2) + '\n'); }
    return;
  }
  if (args.list) {
    const out = { base: args.baseRef || null, changedFiles: sel.changedFiles, fallbackAll: !!sel.fallbackAll, selected: sel.files.length, tests: sel.files.map((f) => ({ file: path.basename(f), reasons: sel.reasons[path.basename(f)] || [] })) };
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  const known = loadKnownFailures(args.knownFailures);
  const run = await runTests(repoRoot, sel.files, { jobs: args.jobs, timeoutMs: Math.max(1000, args.timeoutSec * 1000) });
  annotateKnownFailures(run.results, known);
  const results = run.results;
  const passed = results.filter((r) => r.final === 'pass').length;
  const knownFailures = results.filter((r) => r.final === 'known_failure').length;
  const baselineNowPass = results.filter((r) => r.final === 'baseline_now_pass').length;
  const newFailures = results.filter((r) => ['new_failure', 'known_file_changed', 'timeout', 'error'].includes(r.final));
  const failedAll = results.filter((r) => r.status !== 'pass').length;
  if (args.writeKnownFailures) {
    const payload = buildKnownFailurePayload(results, repoRoot);
    fs.mkdirSync(path.dirname(args.writeKnownFailures), { recursive: true });
    fs.writeFileSync(args.writeKnownFailures, JSON.stringify(payload, null, 2) + '\n');
  }
  const summary = {
    ok: newFailures.length === 0,
    baseRef: args.baseRef || (args.changed ? defaultBaseRef(repoRoot) : null),
    changedFiles: sel.changedFiles,
    fallbackAll: !!sel.fallbackAll,
    selected: results.length,
    passed,
    failed: failedAll,
    knownFailures,
    baselineNowPass,
    newFailures: newFailures.length,
    jobs: args.jobs,
    serialLane: run.serialLane,
    timeoutSec: args.timeoutSec,
    durationMs: run.durationMs,
    knownMeta: known.meta,
    newFailureDetails: newFailures.map((r) => ({ file: path.basename(r.file), final: r.final, rc: r.rc, failCount: r.failCount, durationMs: r.durationMs, tail: r.tail })),
    failedDetails: args.quiet ? undefined : results.filter((r) => r.status !== 'pass').map((r) => ({ file: path.basename(r.file), final: r.final, rc: r.rc, failCount: r.failCount, durationMs: r.durationMs, tail: r.tail })),
  };
  if (args.jsonOut) { fs.mkdirSync(path.dirname(args.jsonOut), { recursive: true }); fs.writeFileSync(args.jsonOut, JSON.stringify({ summary, results }, null, 2) + '\n'); }
  console.log(JSON.stringify(summary, null, 2));
  if (args.writeKnownFailures) return;
  if (newFailures.length) process.exitCode = 1;
  else if (args.strict && failedAll) process.exitCode = 1;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => { console.error(`TEST_RUNNER_ERROR ${e.stack || e.message}`); process.exitCode = 2; });
}

module.exports = {
  SERIAL_TEST_PATTERNS, discoverTests, normalizeTestSpec, selectTestsByTokens, selectImpactedTests,
  extractTokens, exportedSymbolsFromSource, parseFailCount, loadKnownFailures, annotateKnownFailures, buildKnownFailurePayload, canonicalizeTail, tailOf,
  runSingleTest, runTests, parseArgs, defaultBaseRef,
};
