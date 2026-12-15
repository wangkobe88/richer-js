'use strict';

/**
 * Ankr WSS 客户端（连接层）——移植并裁剪自 richer-js
 * src/collectors/fourmeme-ankr-ws-collector.js（:307-458 连接/订阅/请求通道/分派，
 * :1338-1416 心跳/退避重连）。只管连接与帧，不含业务。
 *
 * 能力：
 *  - 同连接 JSON-RPC 请求通道 request()（id 发号器 + Promise 表；非 OPEN / 超时 / error 帧 / 断连全表 reject）
 *  - 具名订阅 addSubscription(name, params)：登记后立即发送；**断线重连后自动重订阅**，
 *    每次拿到 ack 都发 'subscribed'（业务层据此重锚状态）
 *  - ping 10s / 心跳 30s（未 OPEN → 重连；OPEN → 退避归零）/ 指数退避 2s→60s
 *
 * 不做的事（业务层负责）：静默/滞后判定、状态重锚、计费统计。
 */
const EventEmitter = require('events');
const WebSocket = require('ws');

const DEFAULTS = {
  pingIntervalMs: 10 * 1000,
  heartbeatMs: 30 * 1000,
  rpcTimeoutMs: 8 * 1000,
  subAckMs: 10 * 1000,
  reconnectMinMs: 2 * 1000,
  reconnectMaxMs: 60 * 1000,
  connectTimeoutMs: 15 * 1000, // 握手超时：超过即拆掉重连
};

class AnkrWsClient extends EventEmitter {
  /**
   * @param {Object} opts
   * @param {string} opts.url - wss://rpc.ankr.com/<chain>/ws/<key>
   * @param {number} [opts.pingIntervalMs] [opts.heartbeatMs] [opts.rpcTimeoutMs] [opts.subAckMs]
   * @param {number} [opts.reconnectMinMs] [opts.reconnectMaxMs]
   */
  constructor(opts) {
    super();
    if (!opts || !opts.url) throw new Error('AnkrWsClient: url 必填');
    this.url = opts.url;
    this._pingMs = opts.pingIntervalMs ?? DEFAULTS.pingIntervalMs;
    this._heartbeatMs = opts.heartbeatMs ?? DEFAULTS.heartbeatMs;
    this._rpcTimeoutMs = opts.rpcTimeoutMs ?? DEFAULTS.rpcTimeoutMs;
    this._subAckMs = opts.subAckMs ?? DEFAULTS.subAckMs;
    this._reconnectMinMs = opts.reconnectMinMs ?? DEFAULTS.reconnectMinMs;
    this._reconnectMaxMs = opts.reconnectMaxMs ?? DEFAULTS.reconnectMaxMs;
    this._connectTimeoutMs = opts.connectTimeoutMs ?? DEFAULTS.connectTimeoutMs;
    // 订阅/退订/通知的 JSON-RPC 方法名与通知 id 类型可参数化（Helius 用 transactionSubscribe / 数字 id）。
    // 缺省 = eth 体系，行为与历史完全一致。
    this._subscribeMethod = opts.subscribeMethod ?? 'eth_subscribe';
    this._unsubscribeMethod = opts.unsubscribeMethod ?? 'eth_unsubscribe';
    this._notificationMethod = opts.notificationMethod ?? 'eth_subscription';
    this._connectingSince = 0;

    this._ws = null;
    this._pingTimer = null;
    this._heartbeatTimer = null;
    this._reconnectTimer = null;
    this._reconnectDelay = this._reconnectMinMs;
    this._nextId = 1;
    this._pending = new Map();   // id → { kind:'rpc'|'sub', resolve?, reject?, timer?, name? }
    this._subs = new Map();      // name → { name, params, subId, requested, waiters:[] }
    this._subById = new Map();   // subId → name
    this._stopped = false;

    this.stats = {
      connects: 0,
      reconnects: 0,
      notifications: 0,
      unknownNotifications: 0,
      rpcRequests: 0,
      rpcErrors: 0,
      subscribeAcks: 0,
      subscribeErrors: 0,
      ackTimeouts: 0,
      serverErrors: 0,
      parseErrors: 0,
      lastMessageAt: 0,
    };
  }

  isOpen() {
    return !!this._ws && this._ws.readyState === WebSocket.OPEN;
  }

  getLastMessageAt() {
    return this.stats.lastMessageAt;
  }

  /** 日志用：key 打码 */
  maskedUrl() {
    return this.url.replace(/\/ws\/[^/?]+/, '/ws/***');
  }

  connect() {
    if (this._stopped) return;
    this._connectingSince = Date.now();
    this._ws = new WebSocket(this.url);
    this._ws.on('open', () => this._onOpen());
    this._ws.on('message', data => {
      try {
        this._onMessage(data);
      } catch (err) {
        this.stats.parseErrors++;
        this.emit('error', err);
      }
    });
    this._ws.on('error', err => this.emit('error', new Error(`WSS 错误: ${err.message}`)));
    this._ws.on('close', (code, reason) => {
      const why = reason && reason.length ? ` ${reason.toString()}` : '';
      this._teardownSocket();
      this.emit('close', `WSS 关闭: code=${code}${why}`);
      this._scheduleReconnect();
    });
  }

  /** 主动停止：不再重连，拒绝全部在途请求 */
  stop() {
    this._stopped = true;
    if (this._reconnectTimer) { clearTimeout(this._reconnectTimer); this._reconnectTimer = null; }
    this._rejectAllPending(new Error('wss_stopped'));
    this._teardownSocket();
  }

  /** 同连接 JSON-RPC 请求（richer-js _rpcRequest :382-400） */
  request(method, params, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (!this.isOpen()) {
        this.stats.rpcErrors++;
        reject(new Error(`wss_not_open: ${method}`));
        return;
      }
      const id = this._nextId++;
      const entry = { kind: 'rpc', resolve, reject, timer: null };
      entry.timer = setTimeout(() => {
        this._pending.delete(id);
        this.stats.rpcErrors++;
        reject(new Error(`wss_rpc_timeout: ${method}`));
      }, timeoutMs ?? this._rpcTimeoutMs);
      this._pending.set(id, entry);
      this.stats.rpcRequests++;
      this._send({ jsonrpc: '2.0', id, method, params });
    });
  }

  /**
   * 登记具名订阅并在连接可用时发送 eth_subscribe；重连后自动重订阅。
   * @returns {Promise<string>} 本次 ack 的 subscription id（ack 超时 / 断连 / 被移除 → reject）
   */
  addSubscription(name, params) {
    let sub = this._subs.get(name);
    if (!sub) {
      sub = { name, params, subId: null, requested: false, waiters: [] };
      this._subs.set(name, sub);
    }
    if (sub.subId) return Promise.resolve(sub.subId);
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        sub.waiters = sub.waiters.filter(w => w !== waiter);
        sub.requested = false;
        this.stats.ackTimeouts++;
        reject(new Error(`subscribe_ack_timeout: ${name}`));
      }, this._subAckMs);
      sub.waiters.push(waiter);
      if (this.isOpen() && !sub.requested) this._sendSubscribe(sub);
    });
  }

  /** 移除订阅；返回是否确实存在过 */
  removeSubscription(name) {
    const sub = this._subs.get(name);
    if (!sub) return false;
    this._subs.delete(name);
    for (const w of sub.waiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(new Error(`subscription_removed: ${name}`));
    }
    if (sub.subId) {
      this._subById.delete(sub.subId);
      // 尽力退订（结果不影响语义：订阅随连接生命周期自然失效）
      this.request(this._unsubscribeMethod, [sub.subId], 3000).catch(() => {});
    }
    return true;
  }

  hasSubscription(name) {
    return this._subs.has(name);
  }

  /** 强制重连（断流守护用）。幂等：已在重连循环中则返回 false */
  forceReconnect() {
    if (this._reconnectTimer || this._stopped) return false;
    this._scheduleReconnect(0);
    return true;
  }

  // ── 内部 ──────────────────────────────────────────────────────

  _onOpen() {
    this.stats.connects++;
    this._reconnectDelay = this._reconnectMinMs;
    if (this._pingTimer) clearInterval(this._pingTimer);
    this._pingTimer = setInterval(() => {
      if (this.isOpen()) this._ws.ping();
    }, this._pingMs);
    this._ensureHeartbeat();
    this.emit('open');
    this._resubscribeAll();
  }

  _ensureHeartbeat() {
    if (this._heartbeatTimer) return;
    this._heartbeatTimer = setInterval(() => {
      if (this._stopped) return;
      if (this.isOpen()) {
        this._reconnectDelay = this._reconnectMinMs; // 连接正常，重置退避
        return;
      }
      // 未 OPEN 的三种情形：已有重连在排队（等它）/ 正在握手（给 connectTimeoutMs，别把正在建立的连接拆掉）
      // / 真断了（重连定时器已触发但连接没建立起来，或 socket 被外部摘除）→ 重新安排重连
      if (this._reconnectTimer) return;
      if (this._ws && this._ws.readyState === WebSocket.CONNECTING && Date.now() - this._connectingSince < this._connectTimeoutMs) return;
      this.emit('heartbeatDown', 'WebSocket 未连接，触发重连');
      this._scheduleReconnect();
    }, this._heartbeatMs);
    if (typeof this._heartbeatTimer.unref === 'function') this._heartbeatTimer.unref();
  }

  _resubscribeAll() {
    for (const sub of this._subs.values()) {
      sub.subId = null;
      sub.requested = false;
      this._sendSubscribe(sub);
    }
  }

  _sendSubscribe(sub) {
    sub.requested = true;
    const id = this._nextId++;
    this._pending.set(id, { kind: 'sub', name: sub.name });
    this._send({ jsonrpc: '2.0', id, method: this._subscribeMethod, params: sub.params });
  }

  _send(payload) {
    if (this.isOpen()) this._ws.send(JSON.stringify(payload));
  }

  _onMessage(data) {
    const msg = JSON.parse(data.toString());
    this.stats.lastMessageAt = Date.now();

    // 请求应答（RPC / 订阅 ack）
    if (msg.id !== undefined && this._pending.has(msg.id)) {
      const entry = this._pending.get(msg.id);
      this._pending.delete(msg.id);
      if (entry.kind === 'sub') {
        this._onSubscribeResponse(entry.name, msg);
      } else {
        clearTimeout(entry.timer);
        if (msg.error) {
          this.stats.rpcErrors++;
          entry.reject(new Error(`wss_rpc_error: ${JSON.stringify(msg.error).slice(0, 300)}`));
        } else {
          entry.resolve(msg.result);
        }
      }
      return;
    }

    // 订阅通知（订阅 id 可为字符串[eth]或数字[Helius]，用 !== undefined 统一判定）
    if (msg.method === this._notificationMethod && msg.params && msg.params.subscription !== undefined) {
      this.stats.notifications++;
      const name = this._subById.get(msg.params.subscription);
      if (name) {
        this.emit('notification', name, msg.params.result);
      } else {
        this.stats.unknownNotifications++;
        this.emit('unknownNotification', msg.params.subscription, msg.params.result);
      }
      return;
    }

    if (msg.error) {
      this.stats.serverErrors++;
      this.emit('error', new Error(`RPC 错误帧: ${JSON.stringify(msg.error).slice(0, 300)}`));
      return;
    }
    this.emit('unknownFrame', msg);
  }

  _onSubscribeResponse(name, msg) {
    const sub = this._subs.get(name);
    if (msg.error) {
      this.stats.subscribeErrors++;
      if (sub) {
        sub.requested = false;
        for (const w of sub.waiters.splice(0)) {
          clearTimeout(w.timer);
          w.reject(new Error(`${this._subscribeMethod} 失败: ${JSON.stringify(msg.error).slice(0, 300)}`));
        }
      }
      this.emit('subscribeError', name, msg.error);
      return;
    }
    this.stats.subscribeAcks++;
    if (!sub) {
      // 登记已在途被移除：退订刚拿到的订阅
      this.request(this._unsubscribeMethod, [msg.result], 3000).catch(() => {});
      return;
    }
    sub.requested = false;
    sub.subId = msg.result;
    this._subById.set(msg.result, name);
    for (const w of sub.waiters.splice(0)) {
      clearTimeout(w.timer);
      w.resolve(msg.result);
    }
    this.emit('subscribed', name, msg.result);
  }

  _teardownSocket() {
    if (this._pingTimer) { clearInterval(this._pingTimer); this._pingTimer = null; }
    for (const sub of this._subs.values()) {
      sub.subId = null;
      sub.requested = false;
    }
    this._subById.clear();
    if (this._ws) {
      const ws = this._ws;
      this._ws = null;
      ws.removeAllListeners();
      // 握手尚未完成（CONNECTING）时 terminate/close，ws 会在异步 'close' 里抛
      // "WebSocket was closed before the connection was established" 的 'error' 事件；
      // 此时监听已摘除 → 未处理的 'error' 会让进程崩溃。这是我们主动拆除连接的预期路径，
      // 留一个 no-op 监听接住它（真正的连接错误在 connect() 里挂的监听仍然生效）。
      ws.on('error', () => {});
      if (ws.readyState === WebSocket.CONNECTING) ws.terminate();
      else ws.close();
    }
  }

  _rejectAllPending(err) {
    for (const entry of this._pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.reject) entry.reject(err);
      if (entry.kind === 'sub') {
        const sub = this._subs.get(entry.name);
        if (sub) {
          sub.requested = false;
          for (const w of sub.waiters.splice(0)) {
            clearTimeout(w.timer);
            w.reject(err);
          }
        }
      }
    }
    this._pending.clear();
  }

  /** 安排重连（指数退避；延迟传 0 = 立即）。幂等。 */
  _scheduleReconnect(delayMs) {
    if (this._reconnectTimer || this._stopped) return;
    this._rejectAllPending(new Error('wss_connection_closed'));
    this.stats.reconnects++;
    this._teardownSocket();
    const delay = delayMs ?? this._reconnectDelay;
    this._reconnectDelay = Math.min(this._reconnectDelay * 2, this._reconnectMaxMs);
    this.emit('reconnectScheduled', { delay, attempt: this.stats.reconnects });
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this.connect();
    }, delay);
  }
}

module.exports = { AnkrWsClient };
