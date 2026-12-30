'use strict';

const EventEmitter = require('events');
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');
const tls = require('tls');
const { SimpleWebSocket, parseProxyUrl } = require('./ws-client');
const { resolveOfficialPcDeviceId, normalizeDeviceStorageInfo } = require('./vivo-connector');
const proto = require('./cloud-proto');

const DEFAULT_CLOUD_WS_URL = 'wss://x-trans.vivo.com/trans/v2/ws';
const DEFAULT_CLIENT_VERSION = '7.0.6';

const CLOUD_MODULES = Object.freeze({
  CONNECT_PC: 'com.vivo.pcsuite.connect',
  HANDSHAKE_MOBILE: 'com.vivo.vdfs',
  CONNECT_MOBILE: 'com.vivo.pcsuite',
  VDFS_CLIENT_PC: 'com.vivo.vdfsClient',
  VDFS_CLIENT_MOBILE: 'vdfsfile',
  VDFS_SERVER_PC: 'com.vivo.vdfsServer',
  VDFS_SERVER_MOBILE: 'vdfs',
  FM_PC: 'com.vivo.pcsuite.fileManager',
});

function createUuid() {
  return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

function safeJsonParse(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch (_) {
    return null;
  }
}

const WININET_REG_PATH = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const WININET_CACHE_TTL_MS = 15000;
let _winInetCache = { at: 0, value: null };

function isPrivateOrLoopbackHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host === '::1' || host.endsWith('.local')) return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function matchesProxyBypass(hostname, bypassList) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const raw = String(bypassList || '').trim();
  if (!host || !raw) return false;
  const tokens = raw.split(/[;,]/).map((t) => t.trim().toLowerCase()).filter(Boolean);
  for (const token of tokens) {
    if (token === '*') return true;
    if (token === '<local>') {
      if (!host.includes('.')) return true;
      continue;
    }
    const clean = token.replace(/:\d+$/, '');
    if (clean === host) return true;
    if (clean.startsWith('*.') && host.endsWith(clean.slice(1))) return true;
    if (clean.startsWith('.') && host.endsWith(clean)) return true;
    if (clean.includes('*')) {
      const escaped = clean.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
      if (new RegExp(`^${escaped}$`, 'i').test(host)) return true;
    }
  }
  return false;
}

function normalizeHttpProxyUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^socks/i.test(s)) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) return '';
  return `http://${s}`;
}

function parseWinInetProxyServer(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (!s.includes('=') && !s.includes(';')) {
    return normalizeHttpProxyUrl(s);
  }
  const map = {};
  for (const part of s.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (key && val) map[key] = val;
  }
  if (map.https) return normalizeHttpProxyUrl(map.https);
  if (map.http) return normalizeHttpProxyUrl(map.http);
  return '';
}

function readWindowsSystemProxy() {
  if (process.platform !== 'win32') {
    return { enabled: false, proxyServer: '', proxyOverride: '' };
  }
  const now = Date.now();
  if (_winInetCache.value && now - _winInetCache.at < WININET_CACHE_TTL_MS) {
    return _winInetCache.value;
  }
  let result = { enabled: false, proxyServer: '', proxyOverride: '' };
  try {
    const out = execFileSync('reg.exe', ['query', WININET_REG_PATH], {
      encoding: 'utf8',
      timeout: 1500,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const enableMatch = out.match(/^\s*ProxyEnable\s+REG_DWORD\s+(0x[0-9a-fA-F]+|\d+)/m);
    const serverMatch = out.match(/^\s*ProxyServer\s+REG_SZ\s+(.+)$/m);
    const overrideMatch = out.match(/^\s*ProxyOverride\s+REG_SZ\s+(.+)$/m);
    const enabled = enableMatch ? parseInt(enableMatch[1], enableMatch[1].startsWith('0x') ? 16 : 10) === 1 : false;
    result = {
      enabled,
      proxyServer: serverMatch ? serverMatch[1].trim() : '',
      proxyOverride: overrideMatch ? overrideMatch[1].trim() : '',
    };
  } catch (_) {
    // ignore registry read errors
  }
  _winInetCache = { at: now, value: result };
  return result;
}

function resolveSystemHttpProxy(targetUrl, { env = process.env, readWinInet = readWindowsSystemProxy } = {}) {
  let parsed;
  try {
    parsed = new URL(String(targetUrl || ''));
  } catch (_) {
    return '';
  }
  const host = parsed.hostname;
  if (isPrivateOrLoopbackHost(host)) return '';

  const envNoProxy = (env && (env.NO_PROXY || env.no_proxy)) || '';
  const envProxy =
    (env && (env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy)) || '';
  if (envProxy) {
    if (matchesProxyBypass(host, envNoProxy)) return '';
    return normalizeHttpProxyUrl(envProxy);
  }

  const winInet = typeof readWinInet === 'function' ? readWinInet() : null;
  if (!winInet || !winInet.enabled || !winInet.proxyServer) return '';
  if (matchesProxyBypass(host, winInet.proxyOverride)) return '';
  return parseWinInetProxyServer(winInet.proxyServer);
}

function isTransientWsConnectError(err) {
  const msg = String((err && err.message) || err || '');
  const code = String((err && err.code) || '');
  if (/HTTP\/1\.1\s+(400|401|403)/i.test(msg)) return false;
  if (/主动断开|已取消/.test(msg)) return false;
  if (
    [
      'ECONNRESET',
      'EPIPE',
      'ETIMEDOUT',
      'ECONNABORTED',
      'ECONNREFUSED',
      'EAI_AGAIN',
      'EPROXYCONNECT',
    ].includes(code)
  ) {
    return true;
  }
  return /before secure TLS connection was established|ECONNRESET|EPIPE|ETIMEDOUT|ECONNABORTED|ECONNREFUSED|EAI_AGAIN|socket hang up|WebSocket handshake timeout|Proxy CONNECT failed|云端网关连接超时|云端网关已断开/i.test(
    msg
  );
}

function formatFinalConnectError(err) {
  const raw = String((err && err.message) || err || '未知错误');
  if (/before secure TLS connection was established/i.test(raw)) {
    return `云端网关 TLS 握手中断（如开启了系统代理/TUN，请检查代理状态或将 x-trans.vivo.com 加入直连规则后重试）: ${raw}`;
  }
  return raw;
}

function delayMs(ms) {
  const wait = Math.max(0, Number(ms) || 0);
  if (!wait) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, wait));
}

/**
 * Manages vivo cross-network cloud interconnect (`wss://x-trans.vivo.com/trans/v2/ws`)
 * using Protobuf 3 `MessageBase` / `ForwardMessage` frames.
 */
class CloudConnectManager extends EventEmitter {
  constructor({
    accountManager = null,
    pcDeviceId = '',
    wsUrl = DEFAULT_CLOUD_WS_URL,
    clientVersion = DEFAULT_CLIENT_VERSION,
    wsFactory = null,
    proxyResolver = null,
    retryDelayMs = 350,
    useLegacyRegister = false,
    pingIntervalMs = 5000,
    storePath = '',
    onLog = () => {},
  } = {}) {
    super();
    this.accountManager = accountManager;
    this.pcDeviceId = String(pcDeviceId || '').trim() || resolveOfficialPcDeviceId();
    this.wsUrl = wsUrl || DEFAULT_CLOUD_WS_URL;
    this.clientVersion = clientVersion || DEFAULT_CLIENT_VERSION;
    this.useLegacyRegister = Boolean(useLegacyRegister);
    this.retryDelayMs = Math.max(0, Number(retryDelayMs) >= 0 && retryDelayMs !== undefined ? Number(retryDelayMs) : 350);
    this.proxyResolver =
      typeof proxyResolver === 'function'
        ? proxyResolver
        : typeof wsFactory === 'function'
          ? () => ''
          : resolveSystemHttpProxy;
    this.wsFactory =
      typeof wsFactory === 'function'
        ? wsFactory
        : (url, opts = {}) =>
            new SimpleWebSocket(url, [], {
              rejectUnauthorized: true,
              timeout: 10000,
              ...opts,
            });
    this.pingIntervalMs = Math.max(500, Number(pingIntervalMs) || 5000);
    this.storePath = storePath || CloudConnectManager.defaultStorePath();
    this.onLog = typeof onLog === 'function' ? onLog : () => {};

    this._ws = null;
    this._wsState = 'disconnected'; // disconnected | connecting | connected
    this._connectWsPromise = null;
    this._pingTimer = null;
    this._pingCount = 0;
    this._lastPongAt = 0;
    this._lastError = '';

    this._registerWaiter = null;
    this._connectWaiters = new Map(); // toDeviceID -> { resolve, reject, timer }
    this._disconnectWaiters = new Map(); // toDeviceID -> { resolve, reject, timer }
    this._qcDevicesWaiters = [];
    this._trafficWaiters = [];
    this._forwardWaiters = new Map(); // msgId -> { resolve, reject, timer }

    this.remoteDeviceIds = [];
    this.traffic = null; // { module, used, total, fileTotal, updatedAt }
    this.lastTransfer = null; // { cloudDeviceId, deviceName, fileName, remotePath, bytes, direction, used, total, remaining, fileTotal, hasTraffic, completedAt }
    this.peers = new Map(); // cloudDeviceId -> peer state
    this.busyModules = new Map(); // moduleName -> boolean
    this._prunedOnLoad = false;
    this.knownDevices = this._loadKnownDevices();
    if (this._prunedOnLoad) {
      this._prunedOnLoad = false;
      this._saveKnownDevices();
    }
  }

  static defaultStorePath() {
    const base = process.env.APPDATA || os.homedir();
    return path.join(base, 'vivo-connect', 'cloud-devices.json');
  }

  _log(level, message) {
    this.onLog(level, `[CLOUD] ${message}`);
  }

  _emitStatus() {
    this.emit('status', this.getStatus());
  }

  _isInvalidShortCloudDeviceId(id) {
    const s = String(id || '').trim();
    if (!s) return true;
    // Reject 6-char hex LAN/BLE short IDs (e.g. 1cb13e, f8f744) and short numeric PreConnect IDs (e.g. 31636231)
    if (/^[0-9a-f]{6}$/i.test(s)) return true;
    if (/^\d{6,10}$/.test(s)) return true;
    return false;
  }

  _normalizeDevKey(deviceName, deviceType) {
    const t = String(deviceType || 'phone').toLowerCase() === 'pad' ? 'pad' : 'phone';
    const n = String(deviceName || '').trim().toLowerCase().replace(/\s+/g, ' ');
    return n ? `${t}:${n}` : '';
  }

  _loadKnownDevices() {
    try {
      if (!this.storePath || !fs.existsSync(this.storePath)) return new Map();
      const raw = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      const map = new Map();
      const longKeys = new Set();
      let pruned = false;
      if (Array.isArray(raw)) {
        for (const item of raw) {
          const id = String((item && item.cloudDeviceId) || '').trim();
          if (!id || this._isInvalidShortCloudDeviceId(id)) {
            pruned = true;
            continue;
          }
          map.set(id, item);
          if (id.length >= 32) {
            const dk = this._normalizeDevKey(item.deviceName, item.deviceType);
            if (dk) longKeys.add(dk);
          }
        }
        if (longKeys.size > 0) {
          for (const [id, item] of Array.from(map.entries())) {
            if (id.length < 16) {
              const dk = this._normalizeDevKey(item.deviceName, item.deviceType);
              if (dk && longKeys.has(dk)) {
                map.delete(id);
                pruned = true;
              }
            }
          }
        }
      }
      if (pruned) this._prunedOnLoad = true;
      return map;
    } catch (_) {
      return new Map();
    }
  }

  _saveKnownDevices() {
    try {
      if (!this.storePath) return;
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      fs.writeFileSync(this.storePath, JSON.stringify(Array.from(this.knownDevices.values()), null, 2), 'utf8');
    } catch (_) {
      // best-effort persistence
    }
  }

  _getAuth() {
    const raw =
      this.accountManager && typeof this.accountManager.getRawAccount === 'function'
        ? this.accountManager.getRawAccount()
        : null;
    return raw && raw.openId && raw.token ? raw : null;
  }

  get wsConnected() {
    return this._wsState === 'connected' && Boolean(this._ws && this._ws.readyState === 1);
  }

  rememberDevice({ cloudDeviceId = '', mobileDeviceId = '', deviceName = '', deviceType = 'phone' } = {}) {
    const cid = String(cloudDeviceId || '').trim();
    if (!cid || this._isInvalidShortCloudDeviceId(cid)) return null;
    const existing = this.knownDevices.get(cid) || {};
    const next = {
      cloudDeviceId: cid,
      mobileDeviceId: String(mobileDeviceId || existing.mobileDeviceId || '').trim(),
      deviceName: String(deviceName || existing.deviceName || 'vivo 设备').trim(),
      deviceType: String(deviceType || existing.deviceType || 'phone').toLowerCase() === 'pad' ? 'pad' : 'phone',
      lastConnectedAt: existing.lastConnectedAt || Date.now(),
    };
    let changed =
      existing.mobileDeviceId !== next.mobileDeviceId ||
      existing.deviceName !== next.deviceName ||
      existing.deviceType !== next.deviceType ||
      !this.knownDevices.has(cid);
    this.knownDevices.set(cid, next);
    if (cid.length >= 32) {
      const dk = this._normalizeDevKey(next.deviceName, next.deviceType);
      if (dk) {
        for (const [id, item] of Array.from(this.knownDevices.entries())) {
          if (id !== cid && id.length < 16 && this._normalizeDevKey(item.deviceName, item.deviceType) === dk) {
            this.knownDevices.delete(id);
            changed = true;
          }
        }
      }
    }
    if (changed) {
      this._saveKnownDevices();
      this._emitStatus();
    }
    return next;
  }

  setBusy(moduleName, isBusy) {
    const key = String(moduleName || '').trim();
    if (!key) return;
    this.busyModules.set(key, Boolean(isBusy));
    this._emitStatus();
  }

  _sendProto(type, payloadBuf = Buffer.alloc(0)) {
    if (!this._ws || this._ws.readyState !== 1) {
      throw new Error('云端网关 WebSocket 未连接');
    }
    const frame = proto.wrapMessage(type, payloadBuf);
    return this._ws.send(frame);
  }

  _startPingLoop() {
    this._stopPingLoop();
    this._pingTimer = setInterval(() => {
      if (!this._ws || this._ws.readyState !== 1) return;
      try {
        this._sendProto(proto.MessageType.PING, Buffer.alloc(0));
      } catch (_) {
        // ignore send errors during teardown
      }
    }, this.pingIntervalMs);
    if (typeof this._pingTimer.unref === 'function') this._pingTimer.unref();
  }

  _stopPingLoop() {
    if (this._pingTimer) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
  }

  _rejectAllWaiters(err) {
    if (this._registerWaiter) {
      const w = this._registerWaiter;
      this._registerWaiter = null;
      clearTimeout(w.timer);
      w.reject(err);
    }
    for (const [, w] of this._connectWaiters.entries()) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    this._connectWaiters.clear();
    for (const [, w] of this._disconnectWaiters.entries()) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    this._disconnectWaiters.clear();
    for (const w of this._qcDevicesWaiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    for (const w of this._trafficWaiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    for (const [, w] of this._forwardWaiters.entries()) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    this._forwardWaiters.clear();
  }

  connectWs() {
    if (this.wsConnected) return Promise.resolve(this.getStatus());
    if (this._connectWsPromise) return this._connectWsPromise;

    const auth = this._getAuth();
    if (!auth) {
      const err = new Error('跨网云端互联需要先登录 vivo 账号');
      this._lastError = err.message;
      this._emitStatus();
      return Promise.reject(err);
    }

    this._wsState = 'connecting';
    this._lastError = '';
    this._emitStatus();

    const params = new URLSearchParams({
      userid: auth.openId,
      deviceid: this.pcDeviceId,
      token: auth.token,
      client_version: this.clientVersion,
      client_type: 'windows',
      client_sys_version: os.release(),
    });
    const fullUrl = `${this.wsUrl}?${params.toString()}`;

    let proxyUrl = '';
    try {
      proxyUrl = String(this.proxyResolver(this.wsUrl) || '').trim();
    } catch (_) {
      proxyUrl = '';
    }

    const attempts = proxyUrl
      ? [
          {
            label: 'system-proxy',
            delayMs: 0,
            wsOpts: { timeout: 10000, proxyUrl, alpnProtocols: ['http/1.1'] },
          },
          {
            label: 'direct',
            delayMs: 0,
            wsOpts: { timeout: 10000, alpnProtocols: ['http/1.1'] },
          },
          {
            label: 'direct-retry',
            delayMs: this.retryDelayMs,
            wsOpts: { timeout: 10000, alpnProtocols: ['http/1.1'] },
          },
        ]
      : [
          {
            label: 'direct',
            delayMs: 0,
            wsOpts: { timeout: 10000, alpnProtocols: ['http/1.1'] },
          },
          {
            label: 'direct-retry',
            delayMs: this.retryDelayMs,
            wsOpts: { timeout: 10000, alpnProtocols: ['http/1.1'] },
          },
        ];

    const generation = (this._connectGeneration = (this._connectGeneration || 0) + 1);

    const run = async () => {
      let lastErr = null;
      for (let i = 0; i < attempts.length; i++) {
        if (this._connectGeneration !== generation) {
          throw new Error('已主动断开云端网关');
        }
        const attempt = attempts[i];
        if (attempt.delayMs > 0) {
          await delayMs(attempt.delayMs);
          if (this._connectGeneration !== generation) {
            throw new Error('已主动断开云端网关');
          }
        }
        try {
          if (i > 0) {
            this._log('info', `正在切换云端网关连接通道重试 (${attempt.label})`);
          }
          return await this._connectWsAttempt(fullUrl, auth, attempt.wsOpts, generation);
        } catch (err) {
          lastErr = err;
          const abortedByUser = this._connectGeneration !== generation;
          const canRetry = !abortedByUser && i < attempts.length - 1 && isTransientWsConnectError(err);
          if (!canRetry) {
            break;
          }
          this._log('warn', `云端网关连接通道 (${attempt.label}) 失败，准备重试: ${err && err.message ? err.message : String(err)}`);
        }
      }

      const finalMsg = formatFinalConnectError(lastErr);
      this._wsState = 'disconnected';
      this._lastError = finalMsg;
      this._emitStatus();
      throw new Error(finalMsg);
    };

    const promise = run().finally(() => {
      if (this._connectWsPromise === promise) {
        this._connectWsPromise = null;
      }
    });
    this._connectWsPromise = promise;
    return promise;
  }

  _connectWsAttempt(fullUrl, auth, wsOpts, generation) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let ws = null;
      let regTimer = null;

      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        if (regTimer) {
          clearTimeout(regTimer);
          regTimer = null;
        }
        fn(arg);
      };

      try {
        ws = this.wsFactory(fullUrl, wsOpts);
      } catch (err) {
        done(reject, err);
        return;
      }
      this._ws = ws;

      regTimer = setTimeout(() => {
        const err = new Error(this.useLegacyRegister ? '云端网关注册超时' : '云端网关连接超时');
        this._lastError = err.message;
        if (this._ws === ws) this._ws = null;
        if (this._registerWaiter && this._registerWaiter.ws === ws) {
          this._registerWaiter = null;
        }
        try { ws.close(1000, 'connect timeout'); } catch (_) {}
        done(reject, err);
      }, 10000);

      const markConnected = (logMsg) => {
        if (this._connectGeneration !== generation || this._ws !== ws) {
          try { ws.close(1000, 'stale attempt'); } catch (_) {}
          done(reject, new Error('已主动断开云端网关'));
          return;
        }
        clearTimeout(regTimer);
        regTimer = null;
        this._registerWaiter = null;
        this._wsState = 'connected';
        this._lastError = '';
        this._startPingLoop();
        try { this._sendProto(proto.MessageType.PING, Buffer.alloc(0)); } catch (_) {}
        this._log('info', logMsg);
        this._emitStatus();
        // Best-effort initial sync of connected devices and VDFS traffic quota.
        this.queryConnectedDevices({ timeoutMs: 4000 }).catch(() => {});
        this.queryTraffic('vdfs', { timeoutMs: 4000 }).catch(() => {});
        done(resolve, this.getStatus());
      };

      this._registerWaiter = {
        ws,
        timer: regTimer,
        resolve: (regRes) => markConnected(`云端跨网网关已注册在线 (${this.pcDeviceId}, code=${regRes.code})`),
        reject: (err) => {
          if (this._ws === ws) this._ws = null;
          if (this._registerWaiter && this._registerWaiter.ws === ws) {
            this._registerWaiter = null;
          }
          clearTimeout(regTimer);
          regTimer = null;
          this._lastError = err.message;
          try { ws.close(1000, 'register failed'); } catch (_) {}
          done(reject, err);
        },
      };

      ws.on('open', () => {
        if (!this.useLegacyRegister) {
          markConnected(`云端跨网网关已连接在线 (${this.pcDeviceId})`);
          return;
        }
        try {
          const payload = proto.encodeRegisterRequest({
            token: auth.token,
            userID: auth.openId,
            deviceID: this.pcDeviceId,
          });
          this._sendProto(proto.MessageType.REGISTER_REQUEST, payload);
        } catch (err) {
          if (this._registerWaiter && this._registerWaiter.ws === ws) {
            const w = this._registerWaiter;
            this._registerWaiter = null;
            w.reject(err);
          }
        }
      });

      ws.on('message', (data) => {
        if (this._ws !== ws) return;
        if (!Buffer.isBuffer(data) && !(data instanceof Uint8Array)) return;
        this._handleBinaryFrame(Buffer.isBuffer(data) ? data : Buffer.from(data));
      });

      ws.on('error', (err) => {
        const rawErr = err && err.message ? err.message : String(err);
        const friendlyErr = /HTTP\/1\.1\s+(400|401|403)/i.test(rawErr)
          ? `云端网关鉴权失败，请重新登录 vivo 账号后重试 (${rawErr})`
          : rawErr;
        if (this._ws === ws) {
          this._lastError = friendlyErr;
        }
        if (this._ws === ws) {
          this._log('warn', `云端网关 WebSocket 异常: ${friendlyErr}`);
        }
        if (!settled) {
          if (this._ws === ws) this._ws = null;
          const outErr = new Error(`云端网关连接失败: ${friendlyErr}`);
          if (err && err.code) outErr.code = err.code;
          if (this._registerWaiter && this._registerWaiter.ws === ws) {
            const w = this._registerWaiter;
            this._registerWaiter = null;
            w.reject(outErr);
          } else {
            done(reject, outErr);
          }
        }
      });

      ws.on('close', (evt) => {
        if (this._ws !== ws) {
          if (!settled) {
            const reason = (evt && evt.reason) || '';
            done(reject, new Error(reason ? `云端网关已断开: ${reason}` : '云端网关已断开'));
          }
          return;
        }
        this._ws = null;
        if (this._registerWaiter && this._registerWaiter.ws === ws) {
          this._registerWaiter = null;
        }
        const reason = (evt && evt.reason) || '';
        const err = new Error(reason ? `云端网关已断开: ${reason}` : '云端网关已断开');
        if (!settled) {
          this._stopPingLoop();
          done(reject, err);
          return;
        }
        this._wsState = 'disconnected';
        this._stopPingLoop();
        this._rejectAllWaiters(err);
        if (this.peers.size > 0) {
          for (const [cid] of this.peers.entries()) {
            this.emit('device-disconnected', { cloudDeviceId: cid, reason: 'ws-closed' });
          }
          this.peers.clear();
        }
        this._emitStatus();
      });
    });
  }

  disconnectWs() {
    this._connectGeneration = (this._connectGeneration || 0) + 1;
    this._stopPingLoop();
    const err = new Error('已主动断开云端网关');
    this._rejectAllWaiters(err);
    if (this._ws) {
      const ws = this._ws;
      this._ws = null;
      try {
        ws.close(1000, 'user disconnect');
      } catch (_) {
        // ignore
      }
    }
    this._wsState = 'disconnected';
    if (this.peers.size > 0) {
      for (const [cid] of this.peers.entries()) {
        this.emit('device-disconnected', { cloudDeviceId: cid, reason: 'user-disconnect' });
      }
      this.peers.clear();
    }
    this._emitStatus();
    return this.getStatus();
  }

  _handleBinaryFrame(buf) {
    let base;
    try {
      base = proto.unwrapMessage(buf);
    } catch (err) {
      this._log('warn', `云端 Protobuf 解码失败: ${err.message}`);
      return;
    }

    switch (base.type) {
      case proto.MessageType.PING:
        try { this._sendProto(proto.MessageType.PONG, Buffer.alloc(0)); } catch (_) {}
        return;

      case proto.MessageType.PONG:
        this._pingCount += 1;
        this._lastPongAt = Date.now();
        return;

      case proto.MessageType.REGISTER_RESPONSE: {
        const res = proto.decodeRegisterResponse(base.data);
        if (!this._registerWaiter) return;
        const w = this._registerWaiter;
        this._registerWaiter = null;
        if (res.code === proto.ResultCode.Ok || res.code === proto.ResultCode.DeviceAlreadyExists) {
          w.resolve(res);
        } else {
          w.reject(new Error(proto.formatResultCode(res.code, res.message)));
        }
        return;
      }

      case proto.MessageType.DEVCONNECT_RESPONSE: {
        const res = proto.decodeDevConnectResponse(base.data);
        const peerKey = res.toDeviceID === this.pcDeviceId ? res.fromDeviceID : (res.toDeviceID || res.fromDeviceID);
        const w =
          (res.sessionID && this._connectWaiters.get(res.sessionID)) ||
          this._connectWaiters.get(peerKey) ||
          (this._connectWaiters.size === 1 ? this._connectWaiters.values().next().value : null);
        if (res.code === proto.ResultCode.WaitPeerOnline) {
          this._log('info', `目标设备 ${peerKey} 离线，正在通过 VPush 唤醒...`);
          const peer = this.peers.get(peerKey);
          if (peer) peer.status = 'waking';
          this._emitStatus();
          return;
        }
        if (w) {
          this._connectWaiters.delete(w.key);
          if (w.sessionID) this._connectWaiters.delete(w.sessionID);
          clearTimeout(w.timer);
          if (res.code === proto.ResultCode.Ok) {
            w.resolve(res);
          } else {
            w.reject(new Error(proto.formatResultCode(res.code, res.message)));
          }
        }
        return;
      }

      case proto.MessageType.DEVDISCONNECT_REQUEST: {
        const reqMsg = proto.decodeDevDisconnectRequest(base.data);
        const peerId = reqMsg.fromDeviceID === this.pcDeviceId ? reqMsg.toDeviceID : reqMsg.fromDeviceID;
        try {
          this._sendProto(
            proto.MessageType.DEVDISCONNECT_RESPONSE,
            proto.encodeDevDisconnectResponse({
              code: reqMsg.code || proto.ResultCode.Ok,
              message: '',
              fromDeviceID: reqMsg.fromDeviceID,
              toDeviceID: reqMsg.toDeviceID,
            })
          );
        } catch (_) {}
        if (peerId && this.peers.has(peerId)) {
          this.peers.delete(peerId);
          this.emit('device-disconnected', { cloudDeviceId: peerId, code: reqMsg.code, reason: 'peer-disconnect' });
          this._emitStatus();
        }
        return;
      }

      case proto.MessageType.DEVDISCONNECT_RESPONSE: {
        const res = proto.decodeDevDisconnectResponse(base.data);
        const key = res.toDeviceID || res.fromDeviceID;
        const w = this._disconnectWaiters.get(key);
        if (w) {
          this._disconnectWaiters.delete(key);
          clearTimeout(w.timer);
          w.resolve(res);
        }
        return;
      }

      case proto.MessageType.QCDEVICES_RESPONSE: {
        const res = proto.decodeQueryCDeviceResponse(base.data);
        if (res.code === proto.ResultCode.Ok) {
          this.remoteDeviceIds = Array.isArray(res.deviceIDs) ? res.deviceIDs : [];
          this._emitStatus();
        }
        const w = this._qcDevicesWaiters.shift();
        if (w) {
          clearTimeout(w.timer);
          if (res.code === proto.ResultCode.Ok) w.resolve(this.remoteDeviceIds);
          else w.reject(new Error(proto.formatResultCode(res.code)));
        }
        return;
      }

      case proto.MessageType.QUERY_TRAFFIC_RESPONSE: {
        const res = proto.decodeQueryTrafficResponse(base.data);
        if (res.code === proto.ResultCode.Ok) {
          this.traffic = {
            module: res.module || 'vdfs',
            used: Number(res.used) || 0,
            total: Number(res.total) || 0,
            fileTotal: Number(res.fileTotal) || 0,
            updatedAt: Date.now(),
          };
          this._emitStatus();
        }
        const w = this._trafficWaiters.shift();
        if (w) {
          clearTimeout(w.timer);
          if (res.code === proto.ResultCode.Ok) w.resolve(this.traffic);
          else w.reject(new Error(proto.formatResultCode(res.code)));
        }
        return;
      }

      case proto.MessageType.TRAFFIC_NOTIFICATION: {
        const n = proto.decodeTrafficNotification(base.data);
        this.traffic = {
          module: n.module || 'vdfs',
          used: Number(n.used) || 0,
          total: Number(n.total) || 0,
          fileTotal: Number(n.fileTotal) || 0,
          code: n.code,
          message: n.message,
          updatedAt: Date.now(),
        };
        this._log('info', proto.formatResultCode(n.code, n.message));
        this._emitStatus();
        return;
      }

      case proto.MessageType.NOTIFICATION: {
        const n = proto.decodeNotification(base.data);
        const peerId = n.toDeviceID || n.fromDeviceID;
        this._log('warn', `云端通知 (${peerId || '-'}): ${proto.formatResultCode(n.code, n.message)}`);
        if (
          peerId &&
          [
            proto.ResultCode.PeerDisconnected,
            proto.ResultCode.PeerUnregister,
            proto.ResultCode.PeerUserLogout,
            proto.ResultCode.PeerOffline,
            proto.ResultCode.ConnectionPreempted,
          ].includes(n.code)
        ) {
          const cw = this._connectWaiters.get(peerId);
          if (cw) {
            this._connectWaiters.delete(peerId);
            clearTimeout(cw.timer);
            cw.reject(new Error(proto.formatResultCode(n.code, n.message)));
          }
          if (this.peers.has(peerId)) {
            this.peers.delete(peerId);
            this.emit('device-disconnected', { cloudDeviceId: peerId, code: n.code, reason: n.message });
            this._emitStatus();
          }
        }
        return;
      }

      case proto.MessageType.FORWARD_MESSAGE: {
        const msg = proto.decodeForwardMessage(base.data);
        this._handleForwardMessage(msg);
        return;
      }

      default:
        break;
    }
  }

  _handleForwardMessage(msg) {
    const paramsObj = safeJsonParse(msg.params) || {};
    const msgId = String(paramsObj.msgId || msg.id || '').trim();

    if (
      msg.targetModule === CLOUD_MODULES.VDFS_CLIENT_PC ||
      msg.sourceModule === CLOUD_MODULES.VDFS_CLIENT_MOBILE
    ) {
      const bodyStr = msg.body ? msg.body.toString('utf8') : '';
      const msgData = safeJsonParse(bodyStr) || { raw: bodyStr };
      this.emit('vdfs-forward', {
        role: 'vdfsClient',
        cloudDeviceId: msg.sourceDeviceID,
        msgHead: paramsObj,
        msgData,
        raw: msg,
      });
    } else if (
      msg.targetModule === CLOUD_MODULES.VDFS_SERVER_PC ||
      msg.sourceModule === CLOUD_MODULES.VDFS_SERVER_MOBILE
    ) {
      const bodyStr = msg.body ? msg.body.toString('utf8') : '';
      const msgData = safeJsonParse(bodyStr) || { raw: bodyStr };
      this.emit('vdfs-forward', {
        role: 'vdfsServer',
        cloudDeviceId: msg.sourceDeviceID,
        msgHead: paramsObj,
        msgData,
        raw: msg,
      });
    }

    if (msgId && this._forwardWaiters.has(msgId)) {
      const w = this._forwardWaiters.get(msgId);
      this._forwardWaiters.delete(msgId);
      clearTimeout(w.timer);
      w.resolve(msg);
      return;
    }

    if (msg.msgName === 'HandShake_Response') {
      for (const [key, w] of this._forwardWaiters.entries()) {
        if (w.expectMsgName === 'HandShake_Response') {
          this._forwardWaiters.delete(key);
          clearTimeout(w.timer);
          w.resolve(msg);
          return;
        }
      }
    }

    this.emit('forward-message', msg);
  }

  sendForward(forwardMsg) {
    const payload = proto.encodeForwardMessage({
      version: forwardMsg.version || '',
      id: forwardMsg.id || createUuid(),
      sourceDeviceID: forwardMsg.sourceDeviceID || this.pcDeviceId,
      targetDeviceID: forwardMsg.targetDeviceID || '',
      trafficControl: Number(forwardMsg.trafficControl) || 0,
      msgName: forwardMsg.msgName || '',
      msgType: forwardMsg.msgType || 'byte',
      sessionID: forwardMsg.sessionID || createUuid(),
      sourceModule: forwardMsg.sourceModule || CLOUD_MODULES.CONNECT_PC,
      targetModule: forwardMsg.targetModule || CLOUD_MODULES.CONNECT_MOBILE,
      priorityLevel: Number(forwardMsg.priorityLevel) || 0,
      injectData: forwardMsg.injectData || '',
      params: typeof forwardMsg.params === 'string' ? forwardMsg.params : JSON.stringify(forwardMsg.params || {}),
      body: Buffer.isBuffer(forwardMsg.body)
        ? forwardMsg.body
        : forwardMsg.body
          ? Buffer.from(typeof forwardMsg.body === 'string' ? forwardMsg.body : JSON.stringify(forwardMsg.body), 'utf8')
          : Buffer.alloc(0),
    });
    return this._sendProto(proto.MessageType.FORWARD_MESSAGE, payload);
  }

  _sendAndWaitForward(forwardMsg, msgId, { timeoutMs = 10000, expectMsgName = '' } = {}) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._forwardWaiters.delete(msgId);
        reject(new Error(`云端 ForwardMessage (${forwardMsg.msgName}) 超时`));
      }, timeoutMs);
      this._forwardWaiters.set(msgId, { resolve, reject, timer, expectMsgName });
      try {
        this.sendForward(forwardMsg);
      } catch (err) {
        clearTimeout(timer);
        this._forwardWaiters.delete(msgId);
        reject(err);
      }
    });
  }

  async connectDevice(cloudDeviceId, { timeout = 15, deviceName = '', deviceType = 'phone', skipHandshake = false } = {}) {
    const targetId = String(cloudDeviceId || '').trim();
    if (!targetId) throw new Error('缺少目标设备 cloudDeviceId');
    if (!this.wsConnected) {
      await this.connectWs();
    }
    const auth = this._getAuth();
    if (!auth) throw new Error('跨网云端互联需要先登录 vivo 账号');

    const sessionID = createUuid();
    const pendingPeer = {
      cloudDeviceId: targetId,
      mobileDeviceId: (this.knownDevices.get(targetId) || {}).mobileDeviceId || '',
      deviceName: deviceName || (this.knownDevices.get(targetId) || {}).deviceName || targetId,
      deviceType: String(deviceType || (this.knownDevices.get(targetId) || {}).deviceType || 'phone').toLowerCase() === 'pad' ? 'pad' : 'phone',
      status: 'connecting',
      sessionID,
      connectedAt: 0,
      lastError: '',
      deviceInfo: {},
    };
    this.peers.set(targetId, pendingPeer);
    this._emitStatus();

    try {
      const waitMs = Math.max(5, Number(timeout) || 15) * 1000 + 2000;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this._connectWaiters.delete(targetId);
          this._connectWaiters.delete(sessionID);
          reject(new Error(`连接云端设备 ${targetId} 超时`));
        }, waitMs);
        const waiter = { key: targetId, sessionID, resolve, reject, timer };
        this._connectWaiters.set(targetId, waiter);
        this._connectWaiters.set(sessionID, waiter);
        try {
          const payload = proto.encodeDevConnectRequest({
            fromDeviceID: this.pcDeviceId,
            toDeviceID: targetId,
            timeout: Math.max(5, Number(timeout) || 15),
            sessionID,
            transtype: proto.TransferType.WebSocket,
            fromDeviceType: proto.DeviceType.PC,
          });
          this._sendProto(proto.MessageType.DEVCONNECT_REQUEST, payload);
        } catch (err) {
          clearTimeout(timer);
          this._connectWaiters.delete(targetId);
          this._connectWaiters.delete(sessionID);
          reject(err);
        }
      });

      if (!skipHandshake) {
        const msgId = createUuid();
        const hsBody = {
          versionCode: 3100,
          deviceId: this.pcDeviceId,
          deviceName: os.hostname() || 'PC',
          openId: auth.openId,
          loginAccount: auth.phone || '',
          screenWidth: 1920,
          screenHeight: 1080,
          bluetooth: this.pcDeviceId.slice(0, 6),
          deviceType: 'pc',
          minPcsuiteVesion: this.clientVersion,
          switchStatus: JSON.stringify({ vdfs: true, anywhere_control: true }),
        };
        const resp = await this._sendAndWaitForward(
          {
            id: createUuid(),
            sourceDeviceID: this.pcDeviceId,
            targetDeviceID: targetId,
            trafficControl: 0,
            msgName: 'HandShake_Request',
            msgType: 'byte',
            sessionID,
            sourceModule: CLOUD_MODULES.CONNECT_PC,
            targetModule: CLOUD_MODULES.HANDSHAKE_MOBILE,
            priorityLevel: 5,
            params: JSON.stringify({ msgId }),
            body: Buffer.from(JSON.stringify(hsBody), 'utf8'),
          },
          msgId,
          { timeoutMs: 10000, expectMsgName: 'HandShake_Response' }
        );
        const hsData = safeJsonParse(resp.body ? resp.body.toString('utf8') : '') || {};
        pendingPeer.deviceInfo = hsData;
        pendingPeer.extra_data =
          (typeof hsData.extra_data === 'string' ? safeJsonParse(hsData.extra_data) : hsData.extra_data) || {};
        const hsDeviceName = String(hsData.mobileDeviceName || hsData.deviceName || '').trim();
        if (hsDeviceName) {
          pendingPeer.deviceName = hsDeviceName;
        }
        if (hsData.mobileDeviceId) {
          pendingPeer.mobileDeviceId = String(hsData.mobileDeviceId);
        }
        if (
          hsData.deviceType === 2 ||
          (hsData.deviceType && String(hsData.deviceType).toLowerCase() === 'pad')
        ) {
          pendingPeer.deviceType = 'pad';
        }

        // Wait for phone's com.vivo.pcsuite module to finish starting (matches official tryCheckVersion)
        const launchedByPush = Boolean(hsData.isLaunchByPush);
        const maxVerAttempts = launchedByPush ? 6 : 1;
        if (launchedByPush) {
          this._log('info', '正在等待手机端办公套件服务唤醒就绪 (/version)...');
        }
        for (let attempt = 1; attempt <= maxVerAttempts; attempt += 1) {
          try {
            await this.request(
              targetId,
              '/version',
              {
                version: this.clientVersion,
                connBaseVersionCode: 2021,
                pcSuiteVersionCode: 30004,
                timestamp: Date.now(),
                pcDeviceId: this.pcDeviceId,
                connectionId: sessionID,
                isAutoConnect: false,
                pcOsType: process.platform,
                pcOsVersion: os.release(),
              },
              {
                timeoutMs: 2500,
                sourceModule: CLOUD_MODULES.CONNECT_PC,
                targetModule: CLOUD_MODULES.CONNECT_MOBILE,
              }
            );
            break;
          } catch (_) {
            // retry if woken by VPush
          }
        }

        // Best-effort /base-info query so UI can show storage, resolution, model, etc.
        try {
          const biResp = await this.request(
            targetId,
            '/base-info',
            {
              pc_name: os.hostname() || 'PC',
              pcDeviceId: this.pcDeviceId,
              isLogin: true,
              openid: auth.openId,
              pcLoginAccount: auth.phone || '',
              isAutoConnect: false,
              pcSystemType: '1',
              isPcOsSupportExtScreen: true,
              pcBleId: this.pcDeviceId.slice(0, 6),
            },
            {
              timeoutMs: 4000,
              sourceModule: CLOUD_MODULES.CONNECT_PC,
              targetModule: CLOUD_MODULES.CONNECT_MOBILE,
            }
          );
          const rawBi =
            biResp && biResp.data && typeof biResp.data === 'object'
              ? (biResp.data.data && typeof biResp.data.data === 'object' ? biResp.data.data : biResp.data)
              : null;
          if (rawBi) {
            pendingPeer.deviceInfo = normalizeDeviceStorageInfo({ ...pendingPeer.deviceInfo, ...rawBi });
            const biName = String(rawBi.mobileDeviceName || rawBi.deviceName || '').trim();
            if (biName && (!hsDeviceName || biName.length >= hsDeviceName.length)) {
              pendingPeer.deviceName = biName;
            }
            if (rawBi.mobileDeviceId || rawBi.phoneBleId) {
              pendingPeer.mobileDeviceId = String(rawBi.mobileDeviceId || rawBi.phoneBleId);
            }
          }
        } catch (_) {
          // best-effort enrichment
        }
      }

      pendingPeer.status = 'connected';
      pendingPeer.connectedAt = Date.now();
      this.knownDevices.set(targetId, {
        cloudDeviceId: targetId,
        mobileDeviceId: pendingPeer.mobileDeviceId,
        deviceName: pendingPeer.deviceName,
        deviceType: pendingPeer.deviceType,
        lastConnectedAt: pendingPeer.connectedAt,
      });
      this._saveKnownDevices();
      this._log('info', `跨网设备已连接: ${pendingPeer.deviceName} (${targetId})`);
      this.emit('device-connected', { ...pendingPeer });
      this._emitStatus();
      return { ...pendingPeer };
    } catch (err) {
      this.peers.delete(targetId);
      this._lastError = err.message;
      this._log('error', `跨网连接 ${targetId} 失败: ${err.message}`);
      this._emitStatus();
      throw err;
    }
  }

  async disconnectDevice(cloudDeviceId, code = 0) {
    const targetId = String(cloudDeviceId || '').trim();
    if (!targetId) return this.getStatus();
    if (this._ws && this._ws.readyState === 1) {
      try {
        const payload = proto.encodeDevDisconnectRequest({
          code: Number(code) || 0,
          fromDeviceID: this.pcDeviceId,
          toDeviceID: targetId,
        });
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            this._disconnectWaiters.delete(targetId);
            resolve();
          }, 2500);
          this._disconnectWaiters.set(targetId, { resolve, reject: resolve, timer });
          try {
            this._sendProto(proto.MessageType.DEVDISCONNECT_REQUEST, payload);
          } catch (_) {
            clearTimeout(timer);
            this._disconnectWaiters.delete(targetId);
            resolve();
          }
        });
      } catch (_) {
        // ignore disconnect errors
      }
    }
    this.peers.delete(targetId);
    this.emit('device-disconnected', { cloudDeviceId: targetId, reason: 'user-disconnect' });
    this._emitStatus();
    return this.getStatus();
  }

  queryConnectedDevices({ timeoutMs = 8000 } = {}) {
    if (!this.wsConnected) return Promise.reject(new Error('云端网关未连接'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this._qcDevicesWaiters.indexOf(waiter);
        if (idx >= 0) this._qcDevicesWaiters.splice(idx, 1);
        reject(new Error('查询已连接云端设备超时'));
      }, timeoutMs);
      const waiter = { resolve, reject, timer };
      this._qcDevicesWaiters.push(waiter);
      try {
        this._sendProto(
          proto.MessageType.QCDEVICES_REQUEST,
          proto.encodeQueryCDeviceRequest({ deviceID: this.pcDeviceId })
        );
      } catch (err) {
        clearTimeout(timer);
        const idx = this._qcDevicesWaiters.indexOf(waiter);
        if (idx >= 0) this._qcDevicesWaiters.splice(idx, 1);
        reject(err);
      }
    });
  }

  queryTraffic(moduleName = 'vdfs', { timeoutMs = 8000 } = {}) {
    const auth = this._getAuth();
    if (!auth) return Promise.reject(new Error('请先登录 vivo 账号'));
    if (!this.wsConnected) return Promise.reject(new Error('云端网关未连接'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this._trafficWaiters.indexOf(waiter);
        if (idx >= 0) this._trafficWaiters.splice(idx, 1);
        reject(new Error('查询云端中转流量超时'));
      }, timeoutMs);
      const waiter = { resolve, reject, timer };
      this._trafficWaiters.push(waiter);
      try {
        this._sendProto(
          proto.MessageType.QUERY_TRAFFIC_REQUEST,
          proto.encodeQueryTrafficRequest({ userID: auth.openId, module: moduleName || 'vdfs' })
        );
      } catch (err) {
        clearTimeout(timer);
        const idx = this._trafficWaiters.indexOf(waiter);
        if (idx >= 0) this._trafficWaiters.splice(idx, 1);
        reject(err);
      }
    });
  }

  async request(
    cloudDeviceId,
    router,
    paramsObj = {},
    {
      timeoutMs = 10000,
      sourceModule = CLOUD_MODULES.CONNECT_PC,
      targetModule = CLOUD_MODULES.CONNECT_MOBILE,
    } = {}
  ) {
    const targetId = String(cloudDeviceId || '').trim();
    if (!targetId) throw new Error('缺少目标设备 cloudDeviceId');
    if (!this.wsConnected) throw new Error('云端网关未连接');
    const msgId = createUuid();
    const resp = await this._sendAndWaitForward(
      {
        id: createUuid(),
        sourceDeviceID: this.pcDeviceId,
        targetDeviceID: targetId,
        trafficControl: 0,
        msgName: String(router || '/baseinfo'),
        msgType: 'byte',
        sessionID: createUuid(),
        sourceModule,
        targetModule,
        priorityLevel: 3,
        params: JSON.stringify({
          msgId,
          params: JSON.stringify(paramsObj || {}),
        }),
      },
      msgId,
      { timeoutMs }
    );
    const bodyStr = resp.body ? resp.body.toString('utf8') : '';
    const parsed = safeJsonParse(bodyStr);
    const respParams = safeJsonParse(resp.params) || {};
    return {
      msgName: resp.msgName,
      params: respParams,
      data: parsed !== null ? parsed : bodyStr,
    };
  }

  _getHttpOrigin() {
    try {
      const u = new URL(this.wsUrl || DEFAULT_CLOUD_WS_URL);
      const protoHttp = u.protocol === 'ws:' ? 'http:' : 'https:';
      return `${protoHttp}//${u.host}`;
    } catch (_) {
      return 'https://x-trans.vivo.com';
    }
  }

  buildForwardFileUrl(cloudDeviceId, remotePath, msgName = 'http_request_single_download') {
    const auth = this._getAuth();
    if (!auth) return '';
    const targetId = String(cloudDeviceId || '').trim();
    if (!targetId || !remotePath) return '';
    const origin = this._getHttpOrigin();
    const qs = [
      `path=${encodeURIComponent(String(remotePath))}`,
      `id=${encodeURIComponent(createUuid())}`,
      `userid=${encodeURIComponent(auth.openId)}`,
      `token=${encodeURIComponent(auth.token)}`,
      `source_device=${encodeURIComponent(this.pcDeviceId)}`,
      `target_device=${encodeURIComponent(targetId)}`,
      `source_module=${encodeURIComponent(CLOUD_MODULES.FM_PC)}`,
      `target_module=${encodeURIComponent(CLOUD_MODULES.CONNECT_MOBILE)}`,
      `msg_name=${encodeURIComponent(msgName)}`,
    ].join('&');
    return `${origin}/forward?${qs}`;
  }

  async _notifyTransferCompleted({ cloudDeviceId = '', fileName = '', remotePath = '', bytes = 0, direction = 'download' } = {}) {
    const sizeBytes = Math.max(0, Number(bytes) || 0);
    if (!sizeBytes) return null;
    if (this.wsConnected) {
      await this.queryTraffic('vdfs', { timeoutMs: 3500 }).catch(() => null);
    }
    const tf = this.traffic || null;
    const used = tf ? Number(tf.used) || 0 : 0;
    const total = tf ? Number(tf.total) || 0 : 0;
    const remaining = total > 0 ? Math.max(0, total - used) : 0;
    const hasTraffic = total > 0;
    const peer = this.resolveCloudPeer(cloudDeviceId);
    const info = {
      cloudDeviceId: String(cloudDeviceId || ''),
      deviceName: (peer && peer.deviceName) || '',
      fileName: String(fileName || path.posix.basename(String(remotePath || 'download.bin').replace(/\\/g, '/'))),
      remotePath: String(remotePath || ''),
      bytes: sizeBytes,
      direction: String(direction || 'download'),
      used,
      total,
      remaining,
      fileTotal: tf ? Number(tf.fileTotal) || 0 : 0,
      hasTraffic,
      completedAt: Date.now(),
    };
    this.lastTransfer = info;
    this._log(
      'info',
      hasTraffic
        ? `跨网传输完成: ${info.fileName} (${sizeBytes} B) · 已用 ${used} / 剩余 ${remaining} / 总额 ${total}`
        : `跨网传输完成: ${info.fileName} (${sizeBytes} B)`
    );
    this.emit('transfer-complete', { ...info });
    this._emitStatus();
    return info;
  }

  async streamForwardFile(cloudDeviceId, remotePath, res, { inline = true, rangeHeader = '', timeoutMs = 30000 } = {}) {
    const urlStr = this.buildForwardFileUrl(cloudDeviceId, remotePath);
    if (!urlStr) {
      if (!res.headersSent) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: '跨网文件转发需要先登录 vivo 账号' }));
      }
      return;
    }
    const parsed = new URL(urlStr);
    const isHttp = parsed.protocol === 'http:';
    const reqPath = `${parsed.pathname}${parsed.search}`;
    const headers = { Host: parsed.host };
    if (rangeHeader) headers.Range = rangeHeader;

    let proxyUrl = '';
    if (!isHttp) {
      try {
        proxyUrl = String(this.proxyResolver(urlStr) || '').trim();
      } catch (_) {
        proxyUrl = '';
      }
    }

    const doPipe = (upstreamRes) => {
      const fileName = path.posix.basename(String(remotePath || 'download.bin').replace(/\\/g, '/'));
      const statusCode = upstreamRes.statusCode || 200;
      const respHeaders = {
        'Content-Type': upstreamRes.headers['content-type'] || 'application/octet-stream',
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      };
      if (upstreamRes.headers['content-length']) respHeaders['Content-Length'] = upstreamRes.headers['content-length'];
      if (upstreamRes.headers['content-range']) respHeaders['Content-Range'] = upstreamRes.headers['content-range'];
      if (upstreamRes.headers['accept-ranges']) respHeaders['Accept-Ranges'] = upstreamRes.headers['accept-ranges'];
      let transferredBytes = 0;
      upstreamRes.on('data', (chunk) => {
        transferredBytes += chunk ? chunk.length : 0;
      });
      res.once('finish', () => {
        if (statusCode < 400 && transferredBytes > 0) {
          this._notifyTransferCompleted({
            cloudDeviceId,
            fileName,
            remotePath,
            bytes: transferredBytes,
            direction: 'download',
          }).catch(() => {});
        }
      });
      res.writeHead(statusCode, respHeaders);
      res.on('close', () => {
        if (!res.writableEnded) {
          try { if (upstreamReqRef) upstreamReqRef.destroy(); } catch (_) {}
          try { if (upstreamRes && !upstreamRes.destroyed) upstreamRes.destroy(); } catch (_) {}
        }
      });
      upstreamRes.pipe(res);
    };

    let upstreamReqRef = null;

    const fail = (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err ? err.message : '云端文件转发失败' }));
      } else {
        res.end();
      }
    };

    const openUpstreamReq = (socketOverride = null) => {
      const lib = isHttp ? http : https;
      const reqOpts = {
        hostname: parsed.hostname,
        port: Number(parsed.port) || (isHttp ? 80 : 443),
        path: reqPath,
        method: 'GET',
        headers,
        timeout: timeoutMs,
        ...(isHttp ? {} : { ALPNProtocols: ['http/1.1'] }),
      };
      if (socketOverride && !isHttp) {
        reqOpts.createConnection = () =>
          tls.connect({
            socket: socketOverride,
            servername: parsed.hostname,
            ALPNProtocols: ['http/1.1'],
          });
      }
      const upstreamReq = lib.request(reqOpts, doPipe);
      upstreamReqRef = upstreamReq;
      upstreamReq.on('timeout', () => upstreamReq.destroy(new Error('云端文件读取超时')));
      upstreamReq.on('error', fail);
      upstreamReq.end();
    };

    const proxy = !isHttp && proxyUrl ? parseProxyUrl(proxyUrl) : null;
    if (proxy) {
      const rawSock = net.connect({ host: proxy.host, port: proxy.port });
      let buf = Buffer.alloc(0);
      const targetPort = Number(parsed.port) || 443;
      const timer = setTimeout(() => rawSock.destroy(new Error('云端代理连接超时')), 8000);
      rawSock.once('connect', () => {
        const lines = [
          `CONNECT ${parsed.hostname}:${targetPort} HTTP/1.1`,
          `Host: ${parsed.hostname}:${targetPort}`,
          'Proxy-Connection: Keep-Alive',
        ];
        if (proxy.authHeader) lines.push(`Proxy-Authorization: ${proxy.authHeader}`);
        lines.push('', '');
        rawSock.write(lines.join('\r\n'));
      });
      const onData = (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const end = buf.indexOf('\r\n\r\n');
        if (end === -1) return;
        clearTimeout(timer);
        rawSock.removeListener('data', onData);
        rawSock.removeListener('error', onErr);
        const statusLine = buf.subarray(0, end).toString('utf8').split('\r\n')[0] || '';
        if (/^HTTP\/\S+\s+200/i.test(statusLine)) {
          openUpstreamReq(rawSock);
        } else {
          rawSock.destroy();
          openUpstreamReq(null);
        }
      };
      const onErr = () => {
        clearTimeout(timer);
        rawSock.removeListener('data', onData);
        rawSock.destroy();
        openUpstreamReq(null);
      };
      rawSock.on('data', onData);
      rawSock.on('error', onErr);
      return;
    }

    openUpstreamReq(null);
  }

  resolveCloudPeer(identifier = '') {
    const id = String(identifier || '').trim();
    if (id && this.peers.has(id)) return this.peers.get(id);
    if (id) {
      for (const peer of this.peers.values()) {
        if (peer.mobileDeviceId === id || peer.cloudDeviceId === id) return peer;
      }
    }
    return null;
  }

  sendVdfsForward(role, mobileDeviceId, msgHead = {}, msgData = {}) {
    if (!this.wsConnected) return false;
    const peer = this.resolveCloudPeer(mobileDeviceId);
    const targetId = (peer && peer.cloudDeviceId) || String(mobileDeviceId || '').trim();
    if (!targetId) return false;
    const isServer = role === 'vdfsServer';
    const sourceModule = isServer ? CLOUD_MODULES.VDFS_SERVER_PC : CLOUD_MODULES.VDFS_CLIENT_PC;
    const targetModule = isServer ? CLOUD_MODULES.VDFS_SERVER_MOBILE : CLOUD_MODULES.VDFS_CLIENT_MOBILE;
    const headObj = typeof msgHead === 'string' ? safeJsonParse(msgHead) || {} : msgHead || {};
    const bodyBuf = Buffer.isBuffer(msgData)
      ? msgData
      : Buffer.from(typeof msgData === 'string' ? msgData : JSON.stringify(msgData || {}), 'utf8');
    return this.sendForward({
      id: createUuid(),
      sourceDeviceID: this.pcDeviceId,
      targetDeviceID: targetId,
      trafficControl: 1,
      msgName: headObj.msgName || 'vdfs_forward',
      msgType: 'byte',
      sessionID: headObj.sessionID || createUuid(),
      sourceModule,
      targetModule,
      priorityLevel: 1,
      params: JSON.stringify(headObj),
      body: bodyBuf,
    });
  }

  getStatus() {
    const auth = this._getAuth();
    return {
      wsState: this._wsState,
      wsConnected: this.wsConnected,
      wsUrl: this.wsUrl,
      pcDeviceId: this.pcDeviceId,
      loggedIn: Boolean(auth),
      openId: auth ? auth.openId : '',
      pingCount: this._pingCount,
      lastPongAt: this._lastPongAt,
      lastError: this._lastError,
      traffic: this.traffic
        ? {
            ...this.traffic,
            remaining: Math.max(0, (Number(this.traffic.total) || 0) - (Number(this.traffic.used) || 0)),
          }
        : null,
      lastTransfer: this.lastTransfer ? { ...this.lastTransfer } : null,
      remoteDeviceIds: [...this.remoteDeviceIds],
      peers: Array.from(this.peers.values()).map((p) => ({ ...p })),
      knownDevices: Array.from(this.knownDevices.values()).sort(
        (a, b) => (Number(b.lastConnectedAt) || 0) - (Number(a.lastConnectedAt) || 0)
      ),
      busyModules: Array.from(this.busyModules.entries())
        .filter(([, busy]) => Boolean(busy))
        .map(([name]) => name),
    };
  }
}

module.exports = {
  CloudConnectManager,
  CLOUD_MODULES,
  DEFAULT_CLOUD_WS_URL,
  resolveSystemHttpProxy,
  parseWinInetProxyServer,
  isTransientWsConnectError,
};
