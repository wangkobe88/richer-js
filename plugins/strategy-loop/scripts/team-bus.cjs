#!/usr/bin/env node
'use strict';
/**
 * strategy-loop Agent Team 文件消息总线（零 DB 零网络，v0.2.13）。
 *
 * 目的：让 loop-lead / loop-ab-executor / loop-backtest-runner / analyst / skeptic
 * 在同一 <RUN_DIR> 内进行可审计的异步交互（任务指派、提案就绪、A/B 请求与结果、
 * 审查请求与裁决、阻塞升级、最终结论），不依赖主会话逐条转发。
 *
 * 目录结构（RUN_DIR = strategy-loop-runs/<runId>）：
 *   team/messages/<msgId>.json   一条消息一个文件（原子写，避免并发 append 交错）
 *   team/acks/<agent>.json       { [msgId]: ackTs }（每个 agent 独立，避免跨 agent 竞争）
 *
 * CLI：
 *   node team-bus.cjs init --run-dir <RUN_DIR>
 *   node team-bus.cjs send --run-dir <RUN_DIR> --from <agent> --to <agent|all> --type <type> \
 *        [--priority high|normal|low] [--subject "<短标题>"] [--body "<正文>"] [--body-file <path>] \
 *        [--payload-file <json>] [--thread <threadId>] [--reply-to <msgId>] [--id <msgId>] [--now <ISO>]
 *   node team-bus.cjs inbox --run-dir <RUN_DIR> --agent <name> [--all] [--limit N] [--json]
 *   node team-bus.cjs ack --run-dir <RUN_DIR> --agent <name> --msg-id <id>
 *   node team-bus.cjs ack-all --run-dir <RUN_DIR> --agent <name>
 *   node team-bus.cjs wait --run-dir <RUN_DIR> --agent <name> [--timeout-sec 60] [--poll-ms 500] [--all]
 *   node team-bus.cjs thread --run-dir <RUN_DIR> --thread <threadId>
 *   node team-bus.cjs status --run-dir <RUN_DIR>
 *
 * wait 退出码：0=收到未读消息；2=超时（stdout {timedOut:true, messages:[]}）；1=参数/运行错误。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHEMA_VERSION = 1;
const MESSAGE_TYPES = Object.freeze([
  'task_assign', 'status', 'proposal_ready', 'proposal_update', 'review_request', 'review_result',
  'ab_request', 'ab_result', 'implement_request', 'implement_result', 'rework_request',
  'question', 'answer', 'blocker', 'escalation', 'decision', 'final_conclusion', 'converge', 'note',
  'loss_case_alert',
]);
const PRIORITIES = Object.freeze(['high', 'normal', 'low']);
const AGENT_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const ID_RE = /^[A-Za-z0-9_.-]{1,120}$/;

function teamDir(runDir) { return path.join(runDir, 'team'); }
function messagesDir(runDir) { return path.join(teamDir(runDir), 'messages'); }
function acksDir(runDir) { return path.join(teamDir(runDir), 'acks'); }

function safeAgent(name) {
  if (typeof name !== 'string' || !AGENT_RE.test(name)) throw new Error(`非法 agent 名: ${name}`);
  return name;
}
function safeId(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error(`非法消息 id: ${id}`);
  return id;
}
function ensureDirs(runDir) {
  if (!runDir || typeof runDir !== 'string') throw new Error('runDir 必填');
  fs.mkdirSync(messagesDir(runDir), { recursive: true });
  fs.mkdirSync(acksDir(runDir), { recursive: true });
  return runDir;
}
function atomicWriteJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  fs.renameSync(tmp, file);
}
function newId(nowMs) {
  const ts = new Date(nowMs).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `msg-${ts}-${crypto.randomBytes(4).toString('hex')}`;
}

function init(runDir) {
  ensureDirs(runDir);
  const info = { schemaVersion: SCHEMA_VERSION, runDir: path.resolve(runDir), kinds: MESSAGE_TYPES, createdAt: new Date().toISOString() };
  atomicWriteJson(path.join(teamDir(runDir), 'bus.json'), info);
  return info;
}

function loadMessages(runDir) {
  const dir = messagesDir(runDir);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (m && m.id) out.push(m);
    } catch (_) { /* 损坏消息不阻塞：忽略并继续 */ }
  }
  out.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id).localeCompare(String(b.id)));
  return out;
}

function loadAcks(runDir, agent) {
  const file = path.join(acksDir(runDir), `${safeAgent(agent)}.json`);
  if (!fs.existsSync(file)) return {};
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (_) { return {}; }
}

function sendMessage(runDir, input = {}, opts = {}) {
  ensureDirs(runDir);
  const from = safeAgent(input.from);
  const to = input.to === 'all' ? 'all' : safeAgent(input.to);
  const type = input.type;
  if (!MESSAGE_TYPES.includes(type)) throw new Error(`非法消息类型: ${type}（允许 ${MESSAGE_TYPES.join('|')}）`);
  const priority = input.priority == null ? 'normal' : input.priority;
  if (!PRIORITIES.includes(priority)) throw new Error(`非法 priority: ${priority}`);
  const nowMs = opts.nowMs != null ? opts.nowMs : Date.now();
  const createdAt = input.now || new Date(nowMs).toISOString();
  const id = safeId(input.id || newId(nowMs));
  const dir = messagesDir(runDir);
  if (fs.existsSync(path.join(dir, `${id}.json`))) throw new Error(`消息 id 已存在: ${id}`);

  let body = input.body == null ? '' : String(input.body);
  if (input.bodyFile) body = fs.readFileSync(input.bodyFile, 'utf8');
  let payload = input.payload == null ? null : input.payload;
  if (input.payloadFile) payload = JSON.parse(fs.readFileSync(input.payloadFile, 'utf8'));

  let threadId = input.threadId || null;
  if (!threadId && input.replyTo) {
    const parentFile = path.join(dir, `${safeId(input.replyTo)}.json`);
    if (fs.existsSync(parentFile)) {
      try { threadId = JSON.parse(fs.readFileSync(parentFile, 'utf8')).threadId || input.replyTo; } catch (_) { /* ignore */ }
    }
  }
  if (!threadId) threadId = `th-${id.replace(/^msg-/, '')}`;

  const msg = {
    schemaVersion: SCHEMA_VERSION,
    id,
    runId: input.runId || null,
    createdAt,
    from,
    to,
    type,
    priority,
    subject: input.subject ? String(input.subject) : '',
    body,
    payload,
    threadId,
    replyTo: input.replyTo || null,
  };
  atomicWriteJson(path.join(dir, `${id}.json`), msg);
  return msg;
}

function readInbox(runDir, agent, opts = {}) {
  safeAgent(agent);
  const acks = loadAcks(runDir, agent);
  const all = loadMessages(runDir);
  const includeAll = !!opts.all;
  const includeSelf = !!opts.includeSelf;
  let list = all.filter((m) => (m.to === agent || m.to === 'all') && (includeSelf || m.from !== agent));
  if (!includeAll) list = list.filter((m) => !acks[m.id]);
  if (opts.limit && opts.limit > 0) list = list.slice(0, opts.limit);
  return { agent, count: list.length, unreadCount: list.filter((m) => !acks[m.id]).length, messages: list };
}

function ackMessage(runDir, agent, msgId) {
  safeAgent(agent); safeId(msgId);
  ensureDirs(runDir);
  const file = path.join(acksDir(runDir), `${agent}.json`);
  const acks = loadAcks(runDir, agent);
  if (!acks[msgId]) acks[msgId] = new Date().toISOString();
  atomicWriteJson(file, acks);
  return { ok: true, agent, msgId, ackedAt: acks[msgId] };
}

function ackAll(runDir, agent) {
  const inbox = readInbox(runDir, agent, { all: false });
  const acks = loadAcks(runDir, agent);
  const ts = new Date().toISOString();
  for (const m of inbox.messages) acks[m.id] = ts;
  ensureDirs(runDir);
  atomicWriteJson(path.join(acksDir(runDir), `${agent}.json`), acks);
  return { ok: true, agent, acked: inbox.messages.length };
}

function readThread(runDir, threadId) {
  return loadMessages(runDir).filter((m) => m.threadId === threadId);
}

function sleepMs(ms) {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, Math.max(0, ms));
}

function waitForMessages(runDir, agent, opts = {}) {
  const timeoutMs = opts.timeoutMs != null ? opts.timeoutMs : 60000;
  const pollMs = Math.max(50, opts.pollMs || 500);
  const start = Date.now();
  while (true) {
    const inbox = readInbox(runDir, agent, { all: !!opts.all });
    if (inbox.count > 0) return { timedOut: false, ...inbox };
    if (Date.now() - start >= timeoutMs) return { timedOut: true, agent, count: 0, messages: [] };
    sleepMs(Math.min(pollMs, Math.max(50, timeoutMs - (Date.now() - start))));
  }
}

function busStatus(runDir) {
  const messages = loadMessages(runDir);
  const participants = new Set();
  for (const m of messages) { participants.add(m.from); if (m.to !== 'all') participants.add(m.to); }
  const byTo = {};
  for (const m of messages) {
    if (m.to === 'all') continue;
    byTo[m.to] = byTo[m.to] || { total: 0, unread: 0 };
    byTo[m.to].total++;
    const acks = loadAcks(runDir, m.to);
    if (!acks[m.id]) byTo[m.to].unread++;
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    runDir: path.resolve(runDir),
    totalMessages: messages.length,
    participants: Array.from(participants).sort(),
    byRecipient: byTo,
    lastMessageAt: messages.length ? messages[messages.length - 1].createdAt : null,
  };
}

// ── CLI ──
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[key] = true;
      else { out[key] = next; i++; }
    } else out._.push(a);
  }
  return out;
}
function req(args, key) {
  if (args[key] == null || args[key] === true) throw new Error(`缺少参数 --${key}`);
  return args[key];
}
function print(obj, asText) {
  if (asText) {
    if (Array.isArray(obj.messages)) {
      for (const m of obj.messages) {
        console.log(`[${m.createdAt}] ${m.id} ${m.from}→${m.to} <${m.type}/${m.priority}> ${m.subject || ''}`);
        if (m.body) console.log(m.body);
      }
      if (!obj.messages.length) console.log('(no messages)');
    } else console.log(JSON.stringify(obj, null, 2));
  } else console.log(JSON.stringify(obj, null, 2));
}

function main(argv) {
  const cmd = argv[0];
  const args = parseArgs(argv.slice(1));
  if (cmd === 'init') {
    print(init(req(args, 'run-dir')));
  } else if (cmd === 'send') {
    const payload = args['payload-file'] ? null : (args.payload ? JSON.parse(args.payload) : undefined);
    const msg = sendMessage(req(args, 'run-dir'), {
      from: req(args, 'from'), to: req(args, 'to'), type: req(args, 'type'),
      priority: args.priority, subject: args.subject, body: args.body, bodyFile: args['body-file'],
      payload, payloadFile: args['payload-file'], threadId: args.thread, replyTo: args['reply-to'],
      id: args.id, now: args.now, runId: args['run-id'],
    });
    print(msg);
  } else if (cmd === 'inbox') {
    const res = readInbox(req(args, 'run-dir'), req(args, 'agent'), { all: !!args.all, limit: args.limit ? Number(args.limit) : 0 });
    print(res, !args.json);
  } else if (cmd === 'ack') {
    print(ackMessage(req(args, 'run-dir'), req(args, 'agent'), req(args, 'msg-id')));
  } else if (cmd === 'ack-all') {
    print(ackAll(req(args, 'run-dir'), req(args, 'agent')));
  } else if (cmd === 'wait') {
    const res = waitForMessages(req(args, 'run-dir'), req(args, 'agent'), {
      timeoutMs: args['timeout-sec'] != null ? Number(args['timeout-sec']) * 1000 : 60000,
      pollMs: args['poll-ms'] != null ? Number(args['poll-ms']) : 500,
      all: !!args.all,
    });
    print(res, !args.json);
    if (res.timedOut) process.exitCode = 2;
  } else if (cmd === 'thread') {
    const list = readThread(req(args, 'run-dir'), req(args, 'thread'));
    print({ threadId: args.thread, count: list.length, messages: list }, !args.json);
  } else if (cmd === 'status') {
    print(busStatus(req(args, 'run-dir')));
  } else {
    console.error('用法: team-bus.cjs <init|send|inbox|ack|ack-all|wait|thread|status> --run-dir <RUN_DIR> ...');
    process.exitCode = 1;
  }
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(`TEAM_BUS_ERROR ${e.message}`); process.exitCode = 1; }
}

module.exports = {
  SCHEMA_VERSION, MESSAGE_TYPES, PRIORITIES,
  init, sendMessage, readInbox, ackMessage, ackAll, readThread, waitForMessages, busStatus,
  loadMessages, parseArgs,
};
