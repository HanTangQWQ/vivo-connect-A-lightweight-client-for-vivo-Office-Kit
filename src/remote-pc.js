'use strict';

const crypto = require('crypto');
const EventEmitter = require('events');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { NoteMaodunCipher } = require('./vivo-notes');

const CACHE_TTL_MS = 30 * 1000;
const REMOTE_EXE_CANDIDATES = ['vivocontrol.exe', 'vivoRemotePC.exe', 'vivo远控PC.exe', 'vcontrol.exe'];
const REMOTE_NAME_RE = /vivo.*远控|远控\s*PC|vivocontrol|vivoremote|vcontrol/i;
const PCSUITE_NAME_RE = /vivo办公套件|pcsuite/i;

/**
 * Exact production RSA+AES key header extracted from official vivoControl (`com.vivo.remotecontrol`, magic 204).
 */
const REMOTE_PC_MAODUN_PUB_HEADER =
  'AMwAIEEWY29tLnZpdm8ucmVtb3RlY29udHJvbAAgAAEtLS0tLUJFR0lOIFBVQkxJQyBLRVktLS0tLQpNSUlCSWpBTkJna3Foa2lHOXcwQkFRRUZBQU9DQVE4QU1JSUJDZ0tDQVFFQXprSUtid05JcGpvRDdmTTRZYUo1QjRUTWhmeHFlY2pWaDZSeHZtR1pJcy9pMTc5UXF2bUdCeXlvWnRXK2VuMnMwQ0RyT3Yvdi9SK1Fkamo5QjhpelVnM0FQanVKMmk3Y09xdDZHSGlLb1o5eVJxSmlJdzFYNStZOWNpNWk3L0RzQlQ5RURqYThURnk0ZXhCWGcyR3B1MkVpOHFQQVhLM0duV1pYcnZaREttNmFveEZ0ODVQSzQ4L3FFblZVN2RvY0lsbHJsdzFLVUhMM1dPeFgxaDZUQzN6ZzM3N3BmcGkxZE9ZSmNDNCtWbWk3cnBpZ0pYNEUxaW1aZkNReHRkcFZOYmZlbDRJRS9QMWhGd3NLTUViZm00SFBRbldzZEpwM3ZHd3ZXR1dPTHRsZW04dkQrTDhtQWo1eDYrS0VQRW5TQ2JSVWFvcjJoYjZWemxlL2ErTFFUUUlEQVFBQgotLS0tLUVORCBQVUJMSUMgS0VZLS0tLS0=';

const REMOTE_PC_AES_KEY = crypto.scryptSync('vivo--remote-control', 'salt', 8).toString('hex');
const REMOTE_PC_AES_IV = Buffer.alloc(8, 'vivo--remote-control').toString('hex');

const DEFAULT_API_BASE_URL = 'https://remote-desktop-backend-prd.vivo.com.cn';
const DEFAULT_WSS_BASE_URL = 'wss://cooperation-prd.vivo.com.cn';
const DEFAULT_PCRC_BASE_URL = 'https://av-stat-upload-prd.vivo.com.cn';
const DEFAULT_REMOTE_APP_VERSION = '3.0.6';

// Exact integer control codes for vivo_rtc.dll `vivoav_control(int type)` via IPC `setAduioState`
const VIVO_AV_CTRL = Object.freeze({
  PAUSE_AUDIO: 1,
  PAUSE_VIDEO: 2,
  RESUME_AUDIO: 4,
  RESUME_VIDEO: 8,
  PRIVACY_ON: 16,
  PRIVACY_OFF: 32,
});

/**
 * Pure Node.js Maodun 204/203 cipher for vivo Remote PC `/remote-desk/v1/*` endpoints.
 */
class RemotePcMaodunCipher extends NoteMaodunCipher {
  constructor(opts = {}) {
    super({ pubHeaderB64: REMOTE_PC_MAODUN_PUB_HEADER, ...opts });
  }
}

function aesEncryptRemoteInfo(text) {
  if (!text) return '';
  const cipher = crypto.createCipheriv('aes-128-cbc', REMOTE_PC_AES_KEY, REMOTE_PC_AES_IV);
  return cipher.update(String(text), 'utf8', 'hex') + cipher.final('hex');
}

function aesDecryptRemoteInfo(hexText) {
  if (!hexText) return '';
  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', REMOTE_PC_AES_KEY, REMOTE_PC_AES_IV);
    return decipher.update(String(hexText), 'hex', 'utf8') + decipher.final('utf8');
  } catch (_) {
    return String(hexText);
  }
}

function formatDeviceNo(raw) {
  const digits = String(raw || '').replace(/\s+/g, '');
  if (!digits) return '';
  if (/^\d{9}$/.test(digits)) {
    return `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6, 9)}`;
  }
  return digits.replace(/(.{3})(?=.)/g, '$1 ').trim();
}

function defaultRemotePcDataDir() {
  const base = process.env.APPDATA || os.homedir();
  return path.join(base, 'vivo-connect');
}

function stripQuotesAndIconIndex(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('"')) {
    const endIdx = s.indexOf('"', 1);
    if (endIdx > 1) s = s.slice(1, endIdx);
    else s = s.replace(/^"+|"+$/g, '');
  } else {
    s = s.replace(/,\s*-?\d+\s*$/, '').trim();
    const exeMatch = s.match(/^(.+?\.exe)(?:\s|$)/i);
    if (exeMatch) s = exeMatch[1];
  }
  return s.trim();
}

function parseRegQueryUninstallOutput(stdout) {
  const entries = [];
  let current = null;
  const lines = String(stdout || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (/^HKEY_/i.test(line)) {
      if (current && current.keyPath) entries.push(current);
      current = {
        keyPath: line.trim(),
        DisplayName: '',
        InstallLocation: '',
        DisplayIcon: '',
        UninstallString: '',
      };
      continue;
    }
    if (!current) continue;
    const m = line.match(/^\s+(\S+)\s+REG_(?:SZ|EXPAND_SZ)\s+(.+)$/i);
    if (!m) continue;
    const name = m[1];
    const val = m[2].trim();
    if (name === 'DisplayName' || name === 'InstallLocation' || name === 'DisplayIcon' || name === 'UninstallString') {
      current[name] = val;
    }
  }
  if (current && current.keyPath) entries.push(current);
  return entries;
}

function launchDetachedWindowsExe(exePath, spawnFn = spawn) {
  const target = String(exePath || '').trim();
  if (!target || /["\r\n]/.test(target)) {
    return Promise.reject(new Error('远控 PC 可执行文件路径无效'));
  }
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnFn('cmd.exe', ['/d', '/c', 'start', '""', `"${target}"`], {
        cwd: path.dirname(target),
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
    } catch (err) {
      reject(err);
      return;
    }
    if (!child || typeof child.once !== 'function') {
      if (child && typeof child.unref === 'function') child.unref();
      resolve({ ok: true, pid: (child && child.pid) || 0 });
      return;
    }
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    const timer = setTimeout(() => {
      if (typeof child.unref === 'function') child.unref();
      done(resolve, { ok: true, pid: child.pid || 0 });
    }, 1500);
    child.once('error', (err) => done(reject, err));
    child.once('spawn', () => {
      if (typeof child.on === 'function') child.on('error', () => {});
      if (typeof child.unref === 'function') child.unref();
      done(resolve, { ok: true, pid: child.pid || 0 });
    });
  });
}

function execRegQuery(args, timeoutMs = 3500) {
  return new Promise((resolve) => {
    execFile(
      'reg.exe',
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          resolve('');
          return;
        }
        resolve(String(stdout || ''));
      }
    );
  });
}

async function defaultQueryWindowsRegistry() {
  if (process.platform !== 'win32') return [];
  const roots = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  const results = [];
  for (const root of roots) {
    const out = await execRegQuery(['query', root, '/s', '/f', 'vivo', '/d']);
    if (!out) continue;
    const parsed = parseRegQueryUninstallOutput(out);
    for (const entry of parsed) {
      const hasName = Boolean(entry.DisplayName);
      const hasExe = /\.(?:exe)(?:["\s,]|$)/i.test(`${entry.DisplayIcon} ${entry.UninstallString}`);
      if ((!hasName || !hasExe) && entry.keyPath) {
        const subOut = await execRegQuery(['query', entry.keyPath], 2500);
        const subParsed = parseRegQueryUninstallOutput(subOut);
        if (subParsed.length > 0) {
          results.push({ ...entry, ...subParsed[0] });
          continue;
        }
      }
      results.push(entry);
    }
  }
  return results;
}

function extractCandidateDirsFromRegEntry(entry) {
  const dirs = [];
  const addDir = (d) => {
    const clean = String(d || '').trim().replace(/^"+|"+$/g, '');
    if (clean && !dirs.includes(clean)) dirs.push(clean);
  };
  if (entry.InstallLocation) addDir(entry.InstallLocation);
  for (const field of [entry.DisplayIcon, entry.UninstallString]) {
    const p = stripQuotesAndIconIndex(field);
    if (p && /\.exe$/i.test(p)) addDir(path.dirname(p));
    else if (p) addDir(p);
  }
  return dirs;
}

/**
 * Detects whether standalone vivo Remote PC (`vivocontrol.exe`) is installed
 * and launches it directly without embedding or bundling any proprietary binary.
 */
class VivoRemotePcDetector {
  constructor({
    env = process.env,
    platform = process.platform,
    existsSync = fs.existsSync,
    queryRegistryFn = null,
    spawnFn = null,
    openPathFn = null,
    callbackServer = null,
    onLog = () => {},
    cacheTtlMs = CACHE_TTL_MS,
  } = {}) {
    this.env = env;
    this.platform = platform;
    this.existsSync = existsSync;
    this.queryRegistryFn = queryRegistryFn;
    this._customSpawn = typeof spawnFn === 'function';
    this.spawnFn = this._customSpawn ? spawnFn : spawn;
    this.openPathFn = typeof openPathFn === 'function' ? openPathFn : null;
    this.callbackServer = null;
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this._peer = null;
    this._pendingReceipts = new Map();
    this._onWsConnect = (peer) => this._handleWsConnect(peer);
    this.cacheTtlMs = cacheTtlMs;
    this._cache = null;
    if (callbackServer) {
      this.attachCallbackServer(callbackServer);
    }
  }

  attachCallbackServer(callbackServer) {
    if (this.callbackServer && typeof this.callbackServer.off === 'function') {
      this.callbackServer.off('ws-connect', this._onWsConnect);
    }
    this.callbackServer = callbackServer || null;
    if (this.callbackServer && typeof this.callbackServer.on === 'function') {
      this.callbackServer.on('ws-connect', this._onWsConnect);
    }
  }

  _isPeerOpen(peer = this._peer) {
    return Boolean(peer && peer.open !== false && typeof peer.sendText === 'function');
  }

  _clearPendingReceipts() {
    if (!this._pendingReceipts || this._pendingReceipts.size === 0) return;
    for (const [, pending] of this._pendingReceipts) {
      if (pending && pending.timer) clearTimeout(pending.timer);
      if (pending && typeof pending.resolve === 'function') pending.resolve(false);
    }
    this._pendingReceipts.clear();
  }

  _sendAppWsMsg(peer, name, payload = '') {
    if (!this._isPeerOpen(peer)) return false;
    const msgId = crypto.randomUUID().replace(/-/g, '');
    const payloadStr = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return peer.sendText(`msg:${JSON.stringify({ name, msgId, payload: payloadStr })}`);
  }

  _handleWsConnect(peer) {
    if (!peer) return;
    const pathname = String(peer.pathname || '').toLowerCase();
    const hashId = String(peer.hashId || '').toLowerCase();
    if (pathname !== '/remotecontrol' && hashId !== 'remotecontrol') return;

    const prev = this._peer;
    if (prev && prev !== peer) {
      try {
        if (typeof prev.removeAllListeners === 'function') prev.removeAllListeners();
        if (typeof prev.close === 'function') prev.close(1000);
      } catch (_) {}
    }

    this._peer = peer;
    this.onLog('info', 'vivo 远控 PC 9199 WebSocket IPC 已建立 (/remoteControl)');
    peer.on('message', (raw) => this._handleWsMessage(peer, raw));
    peer.on('close', () => {
      if (this._peer === peer) {
        this._peer = null;
        this._clearPendingReceipts();
        this.onLog('info', 'vivo 远控 PC 9199 WebSocket IPC 已断开');
      }
    });
    peer.on('error', (err) => {
      this.onLog('warn', `vivo 远控 PC WebSocket 异常: ${(err && err.message) || err}`);
    });
  }

  _handleWsMessage(peer, raw) {
    const text = String(raw || '');
    const sendReceipt = (msgId, payload = '') => {
      if (!msgId || !this._isPeerOpen(peer)) return;
      peer.sendText(`receipt:${JSON.stringify({ msgId, payload })}`);
    };
    const parseAfterPrefix = (prefix) => {
      try {
        return JSON.parse(text.slice(prefix.length)) || {};
      } catch (_) {
        return null;
      }
    };
    if (text.startsWith('receipt:')) {
      const obj = parseAfterPrefix('receipt:');
      if (obj && obj.msgId && this._pendingReceipts.has(obj.msgId)) {
        const pending = this._pendingReceipts.get(obj.msgId);
        this._pendingReceipts.delete(obj.msgId);
        if (pending && pending.timer) clearTimeout(pending.timer);
        if (pending && typeof pending.resolve === 'function') pending.resolve(true);
      }
      return;
    }
    if (text.startsWith('heartbeat:')) {
      const obj = parseAfterPrefix('heartbeat:');
      if (obj && obj.msgId) sendReceipt(obj.msgId, '');
      return;
    }
    if (text.startsWith('close:')) {
      const obj = parseAfterPrefix('close:');
      if (obj && obj.msgId) sendReceipt(obj.msgId, '');
      return;
    }
    if (text.startsWith('command:')) {
      const obj = parseAfterPrefix('command:');
      if (obj && obj.msgId) {
        sendReceipt(obj.msgId, JSON.stringify({ error: '', errCode: 0, data: '' }));
      }
      return;
    }
    if (text.startsWith('msg:')) {
      const obj = parseAfterPrefix('msg:');
      if (obj && obj.name) {
        this.onLog('info', `vivo 远控 PC IPC 消息: ${obj.name}`);
      }
    }
  }

  async close() {
    const peer = this._peer;
    if (peer) {
      this._peer = null;
      try {
        if (typeof peer.removeAllListeners === 'function') peer.removeAllListeners();
      } catch (_) {
        // ignore listener cleanup errors
      }
    }
    // Intentionally do NOT send `close:` shutdown message to vivocontrol.exe:
    // keeping remote PC decoupled ensures closing vivo-connect never hides or exits it.
    this._clearPendingReceipts();
    return { ok: true, closed: false, detached: Boolean(peer) };
  }

  _buildStandardCandidates(env) {
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const localApp = env.LOCALAPPDATA || '';
    const list = [
      path.join(pf86, 'vivo', 'vivoControl', 'vivocontrol.exe'),
      path.join(pf, 'vivo', 'vivoControl', 'vivocontrol.exe'),
      path.join(pf86, 'vivo', 'vivoRemotePC', 'vivocontrol.exe'),
      path.join(pf, 'vivo', 'vivoRemotePC', 'vivocontrol.exe'),
      path.join(pf86, 'vivo', 'vivoRemotePC', 'vivoRemotePC.exe'),
      path.join(pf, 'vivo', 'vivoRemotePC', 'vivoRemotePC.exe'),
    ];
    if (localApp) {
      list.push(path.join(localApp, 'Programs', 'vivocontrol', 'vivocontrol.exe'));
      list.push(path.join(localApp, 'vivoControl', 'vivocontrol.exe'));
    }
    for (const drive of ['C:', 'D:', 'E:', 'F:']) {
      list.push(path.join(`${drive}\\`, 'vivo', 'pcsuite', 'vivoControl', 'vivocontrol.exe'));
      list.push(path.join(`${drive}\\`, 'Program Files (x86)', 'vivo', 'pcsuite', 'vivoControl', 'vivocontrol.exe'));
      list.push(path.join(`${drive}\\`, 'Program Files', 'vivo', 'pcsuite', 'vivoControl', 'vivocontrol.exe'));
    }
    return list;
  }

  async detect({ force = false } = {}) {
    const ipcConnected = this._isPeerOpen();
    const now = Date.now();
    if (!force && this._cache && now - this._cache.checkedAt < this.cacheTtlMs) {
      return { ...this._cache, ipcConnected };
    }

    const envPath = String((this.env && this.env.VIVO_REMOTE_PC_PATH) || '').trim();
    if (envPath && this.existsSync(envPath)) {
      this._cache = { installed: true, exePath: envPath, source: 'env', checkedAt: now };
      return { ...this._cache, ipcConnected };
    }

    if (this.platform !== 'win32' && !this.queryRegistryFn) {
      this._cache = { installed: false, exePath: '', source: 'unsupported', checkedAt: now };
      return { ...this._cache, ipcConnected };
    }

    if (this.platform === 'win32' && !this.queryRegistryFn) {
      for (const cand of this._buildStandardCandidates(this.env || {})) {
        try {
          if (cand && this.existsSync(cand)) {
            this._cache = { installed: true, exePath: cand, source: 'standard-path', checkedAt: now };
            return { ...this._cache, ipcConnected };
          }
        } catch (_) {}
      }
    }

    try {
      const regFn = this.queryRegistryFn || defaultQueryWindowsRegistry;
      const entries = await regFn();
      for (const entry of Array.isArray(entries) ? entries : []) {
        if (!entry || typeof entry !== 'object') continue;
        const name = String(entry.DisplayName || '');
        if (REMOTE_NAME_RE.test(name)) {
          const directIcon = stripQuotesAndIconIndex(entry.DisplayIcon);
          if (directIcon && /\.exe$/i.test(directIcon) && this.existsSync(directIcon)) {
            this._cache = { installed: true, exePath: directIcon, source: 'registry', checkedAt: now };
            return { ...this._cache, ipcConnected };
          }
          for (const dir of extractCandidateDirsFromRegEntry(entry)) {
            for (const exe of REMOTE_EXE_CANDIDATES) {
              const cand = path.join(dir, exe);
              if (this.existsSync(cand)) {
                this._cache = { installed: true, exePath: cand, source: 'registry', checkedAt: now };
                return { ...this._cache, ipcConnected };
              }
            }
          }
        } else if (PCSUITE_NAME_RE.test(name)) {
          for (const dir of extractCandidateDirsFromRegEntry(entry)) {
            const cand = path.join(dir, 'vivoControl', 'vivocontrol.exe');
            if (this.existsSync(cand)) {
              this._cache = { installed: true, exePath: cand, source: 'pcsuite-registry', checkedAt: now };
              return { ...this._cache, ipcConnected };
            }
          }
        }
      }
    } catch (_) {
      // Fall through to standard install path probing
    }

    if (this.platform === 'win32' && this.queryRegistryFn) {
      for (const cand of this._buildStandardCandidates(this.env || {})) {
        try {
          if (cand && this.existsSync(cand)) {
            this._cache = { installed: true, exePath: cand, source: 'standard-path', checkedAt: now };
            return { ...this._cache, ipcConnected };
          }
        } catch (_) {}
      }
    }

    this._cache = { installed: false, exePath: '', source: 'not-found', checkedAt: now };
    return { ...this._cache, ipcConnected };
  }

  _spawnSafe(cmd, args, opts) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = this.spawnFn(cmd, args, opts);
      } catch (err) {
        reject(err);
        return;
      }
      if (!child || typeof child.once !== 'function') {
        if (child && typeof child.unref === 'function') child.unref();
        resolve({ ok: true, pid: (child && child.pid) || 0 });
        return;
      }
      let settled = false;
      const done = (fn, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(val);
      };
      const timer = setTimeout(() => {
        if (typeof child.unref === 'function') child.unref();
        done(resolve, { ok: true, pid: child.pid || 0 });
      }, 1500);
      child.once('error', (err) => {
        done(reject, err);
      });
      child.once('spawn', () => {
        if (typeof child.on === 'function') child.on('error', () => {});
        if (typeof child.unref === 'function') child.unref();
        done(resolve, { ok: true, pid: child.pid || 0 });
      });
    });
  }

  async launch({ theme = 'dark' } = {}) {
    const status = await this.detect({ force: true });
    if (!status.installed || !status.exePath) {
      const err = new Error('未检测到已安装的 vivo 远控 PC 应用');
      err.statusCode = 404;
      throw err;
    }
    const mode = theme === 'light' ? 'light' : 'dark';
    // Launch directly (never rely on /remoteControl WS IPC) so vivocontrol's built-in
    // Electron second-instance handler brings an existing window to the foreground cleanly.
    if (this.openPathFn) {
      const errMsg = await this.openPathFn(status.exePath);
      if (errMsg && typeof errMsg === 'string' && errMsg.trim()) {
        throw new Error(errMsg.trim());
      }
      return {
        ok: true,
        exePath: status.exePath,
        pid: 0,
        method: 'shell-open',
      };
    }
    try {
      const res = await this._spawnSafe(status.exePath, [`themeColor=${mode}`], {
        cwd: path.dirname(status.exePath),
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      return {
        ok: true,
        exePath: status.exePath,
        pid: res.pid || 0,
        method: 'spawn',
      };
    } catch (err) {
      if (err && err.code === 'EACCES' && this.platform === 'win32' && !this._customSpawn) {
        const fallback = await this._spawnSafe(
          'cmd.exe',
          ['/c', 'start', '', status.exePath],
          {
            cwd: path.dirname(status.exePath),
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          }
        );
        return {
          ok: true,
          exePath: status.exePath,
          pid: fallback.pid || 0,
          method: 'cmd-start',
        };
      }
      throw err;
    }
  }
}

/**
 * Pure Node.js named-pipe / unix-socket server compatible with `node-ipc` v9 `\f`-delimited JSON framing.
 */
class NodeIpcPipeServer extends EventEmitter {
  constructor({
    serverId = 'vivoRemoteIpcServer',
    appspace = 'app.',
    socketRoot = '/tmp/',
    delimiter = '\f',
    platform = process.platform,
    pipePath = '',
  } = {}) {
    super();
    this.serverId = serverId;
    this.appspace = appspace;
    this.socketRoot = socketRoot;
    this.delimiter = delimiter;
    this.platform = platform;
    this.pipePath = pipePath || NodeIpcPipeServer.resolvePipePath({ serverId, appspace, socketRoot, platform });
    this._server = null;
    this._sockets = new Set();
    this._serviceSocket = null;
    this._listening = false;
  }

  static resolvePipePath({
    serverId = 'vivoRemoteIpcServer',
    appspace = 'app.',
    socketRoot = '/tmp/',
    platform = process.platform,
  } = {}) {
    const raw = `${socketRoot}${appspace}${serverId}`;
    if (platform === 'win32') {
      if (raw.startsWith('\\\\.\\pipe\\')) return raw;
      const cleaned = raw.replace(/^\//, '').replace(/\//g, '-');
      return `\\\\.\\pipe\\${cleaned}`;
    }
    return raw;
  }

  isListening() {
    return this._listening;
  }

  isServiceConnected() {
    return Boolean(this._serviceSocket && !this._serviceSocket.destroyed);
  }

  start() {
    if (this._listening && this._server) {
      return Promise.resolve(this.pipePath);
    }
    return new Promise((resolve, reject) => {
      if (this.platform !== 'win32') {
        try {
          if (fs.existsSync(this.pipePath)) fs.unlinkSync(this.pipePath);
        } catch (_) {}
      }
      const server = net.createServer((socket) => this._handleConnection(socket));
      this._server = server;
      const onError = (err) => {
        if (!this._listening) {
          this._server = null;
          reject(err);
        } else {
          this.emit('error', err);
        }
      };
      server.once('error', onError);
      server.listen(this.pipePath, () => {
        server.removeListener('error', onError);
        if (this.platform !== 'win32') {
          try { fs.chmodSync(this.pipePath, 0o600); } catch (_) {}
        }
        server.on('error', (err) => this.emit('error', err));
        this._listening = true;
        resolve(this.pipePath);
      });
    });
  }

  _handleConnection(socket) {
    if (this._serviceSocket && !this._serviceSocket.destroyed && this._serviceSocket !== socket) {
      socket.destroy();
      return;
    }
    this._sockets.add(socket);
    let buffer = '';
    const MAX_PIPE_BUFFER_BYTES = 1024 * 1024;
    let connectEmitted = false;
    const emitConnectOnce = () => {
      if (connectEmitted) return;
      connectEmitted = true;
      this._serviceSocket = socket;
      this.emit('service-connect', socket);
    };

    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      if (buffer.length + chunk.length > MAX_PIPE_BUFFER_BYTES) {
        buffer = '';
        socket.destroy();
        return;
      }
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf(this.delimiter)) !== -1) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + this.delimiter.length);
        if (!frame) continue;
        let parsed = null;
        try {
          parsed = JSON.parse(frame);
        } catch (_) {
          continue;
        }
        if (!parsed || typeof parsed !== 'object') continue;
        if (parsed.type === 'vivoRemoteService.message') {
          emitConnectOnce();
          this._serviceSocket = socket;
          this.emit('service-message', parsed.data || {}, socket);
        } else {
          if (!this._serviceSocket) {
            this._serviceSocket = socket;
          }
          this.emit('message', parsed, socket);
        }
      }
    });

    const cleanupSocket = () => {
      this._sockets.delete(socket);
      if (this._serviceSocket === socket) {
        this._serviceSocket = null;
        this.emit('service-disconnect', socket);
      }
    };
    socket.on('close', cleanupSocket);
    socket.on('error', () => {
      // handled alongside close
    });

    // If a node-ipc client connects silently and waits for server events before emitting,
    // promote it right after connect so server-initiated `checkService` still reaches it.
    emitConnectOnce();
  }

  sendToService(id, value) {
    const sock = this._serviceSocket;
    if (!sock || sock.destroyed) return false;
    const data = {
      source: 'vivoRemoteElectron',
      target: 'vivoRemoteService',
      id,
    };
    if (value !== undefined) data.value = value;
    const payload = `${JSON.stringify({ type: 'vivoRemoteIpcServer.message', data })}${this.delimiter}`;
    try {
      sock.write(payload);
      return true;
    } catch (_) {
      return false;
    }
  }

  stop() {
    const server = this._server;
    this._server = null;
    this._listening = false;
    this._serviceSocket = null;
    for (const sock of this._sockets) {
      try {
        sock.destroy();
      } catch (_) {}
    }
    this._sockets.clear();
    if (!server) return Promise.resolve();
    return new Promise((resolve) => {
      try {
        server.close(() => {
          if (this.platform !== 'win32') {
            try {
              if (fs.existsSync(this.pipePath)) fs.unlinkSync(this.pipePath);
            } catch (_) {}
          }
          resolve();
        });
      } catch (_) {
        resolve();
      }
    });
  }
}

function defaultHttpRequestJson(urlStr, { method = 'GET', headers = {}, body = null, timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(urlStr);
    } catch (err) {
      reject(err);
      return;
    }
    const lib = target.protocol === 'http:' ? http : https;
    const bodyBuf = body != null ? Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8') : null;
    const reqHeaders = {
      Accept: 'application/json, text/plain, */*',
      ...headers,
    };
    if (bodyBuf) {
      if (!reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json;charset=UTF-8';
      reqHeaders['Content-Length'] = bodyBuf.length;
    }
    const req = lib.request(
      {
        hostname: target.hostname,
        port: target.port || (target.protocol === 'http:' ? 80 : 443),
        path: `${target.pathname}${target.search}`,
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (_) {}
          resolve({ statusCode: res.statusCode || 0, text, json });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`请求超时: ${target.pathname}`));
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function readJsonFileSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

function writeJsonFileAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

/**
 * Manages headless `vivo_remote_service.exe` (Option 2) with a pure Node.js
 * `node-ipc` named-pipe server, Maodun device registration, and live configuration.
 */
class VivoRemotePcService extends EventEmitter {
  constructor({
    detector = null,
    dataDir = '',
    apiBaseUrl = DEFAULT_API_BASE_URL,
    wssBaseUrl = DEFAULT_WSS_BASE_URL,
    pcrcBaseUrl = DEFAULT_PCRC_BASE_URL,
    env = process.env,
    platform = process.platform,
    existsSync = fs.existsSync,
    spawnFn = spawn,
    httpRequestFn = null,
    pipeServerFactory = null,
    onLog = () => {},
    getAccount = () => null,
    resourcesPath = process.resourcesPath || '',
    gracefulStopTimeoutMs = 1500,
  } = {}) {
    super();
    this.detector = detector || new VivoRemotePcDetector({ env, platform, existsSync, onLog });
    const baseRoot = dataDir || defaultRemotePcDataDir();
    this.dataBasePath = path.join(baseRoot, 'remote-pc');
    // Match `vivo_remote_service.exe` index.js path rules exactly:
    // if dataBasePath contains 'pcsuite' -> <dataBasePath>/vivocontrol/config.json, else <dataBasePath>/config.json
    this.configJsonPath = this.dataBasePath.includes('pcsuite')
      ? path.join(this.dataBasePath, 'vivocontrol', 'config.json')
      : path.join(this.dataBasePath, 'config.json');
    this.initJsonPaths = [
      path.join(this.dataBasePath, 'vivocontrol', 'init.json'),
      path.join(this.dataBasePath, 'init.json'),
    ];
    this.apiBaseUrl = String(apiBaseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
    this.wssBaseUrl = String(wssBaseUrl || DEFAULT_WSS_BASE_URL).replace(/\/+$/, '');
    this.pcrcBaseUrl = String(pcrcBaseUrl || DEFAULT_PCRC_BASE_URL).replace(/\/+$/, '');
    this.env = env;
    this.platform = platform;
    this.existsSync = existsSync;
    this.spawnFn = spawnFn;
    this.httpRequestFn = typeof httpRequestFn === 'function' ? httpRequestFn : defaultHttpRequestJson;
    this.pipeServerFactory = typeof pipeServerFactory === 'function'
      ? pipeServerFactory
      : (opts) => new NodeIpcPipeServer(opts);
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this.getAccount = typeof getAccount === 'function' ? getAccount : () => null;
    this.resourcesPath = resourcesPath;
    this.gracefulStopTimeoutMs = gracefulStopTimeoutMs;

    this._cipher = new RemotePcMaodunCipher();
    this._config = this._loadConfig();
    this._pipeServer = null;
    this._child = null;
    this._running = false;
    this._starting = false;
    this._stopping = false;
    this._ipcConnected = false;
    this._ipcReady = false;
    this._readyState = 'stopped';
    this._controlledBy = null;
    this._rtcStats = null;
    this._lastError = '';
    this._destroyAckResolver = null;
    this._dependsCache = null;
    this._lifecycleSeq = 0;
    this._startPromise = null;
  }

  _defaultConfig() {
    return {
      currentEnv: 'prd',
      countryCode: 'CN-ZH',
      appVersion: DEFAULT_REMOTE_APP_VERSION,
      deviceNoIdentity: '',
      priDeviceToken: '',
      deviceInfo: {
        deviceNo: '',
        deviceToken: '',
        tempPassword: '',
        deviceType: 1,
        timestamp: 0,
      },
      appSafetyConfig: {
        deviceId: null,
        deviceType: 1,
        password: null,
        updateFrequency: 3,
        verificationType: 1,
      },
      userInfo: {
        vivo_account_cookie_iqoo_openid: '',
        vivo_account_cookie_iqoo_vivotoken: '',
      },
      langData: {
        lang: 'vzh_rCN',
        isRtl: false,
        language: 'zh_CN',
        isRtlSysEnv: false,
      },
      autoLockScreenStatus: false,
      audioEnabled: true,
      receiveFilesPath: path.join(os.homedir(), 'Downloads'),
      powerBatterySetting: false,
      autoRunState: false,
    };
  }

  _loadConfig() {
    const def = this._defaultConfig();
    const loaded = readJsonFileSafe(this.configJsonPath);
    if (!loaded) return def;
    return {
      ...def,
      ...loaded,
      deviceInfo: { ...def.deviceInfo, ...(loaded.deviceInfo || {}) },
      appSafetyConfig: { ...def.appSafetyConfig, ...(loaded.appSafetyConfig || {}) },
      userInfo: { ...def.userInfo, ...(loaded.userInfo || {}) },
      langData: { ...def.langData, ...(loaded.langData || {}) },
    };
  }

  _saveConfig() {
    try {
      writeJsonFileAtomic(this.configJsonPath, this._config);
    } catch (err) {
      this.onLog('warn', `写入远控 PC 配置失败: ${(err && err.message) || err}`);
    }
  }

  _writeInitJson(dependsDir) {
    const payload = {
      appDataPath: this.configJsonPath,
      exePath: dependsDir || '',
      liangziConfig: null,
      launch_platform: 'standalone',
      WSS_BASE_API: this.wssBaseUrl,
      BASE_API: this.apiBaseUrl,
      PCRC_API: this.pcrcBaseUrl,
      initJsonUpdateTimeStamp: Date.now(),
    };
    for (const targetPath of this.initJsonPaths) {
      try {
        writeJsonFileAtomic(targetPath, payload);
      } catch (err) {
        this.onLog('warn', `写入远控 PC init.json 失败 (${targetPath}): ${(err && err.message) || err}`);
      }
    }
  }

  _ensureIdentity() {
    if (!this._config.deviceNoIdentity) {
      this._config.deviceNoIdentity = crypto.randomUUID().replace(/-/g, '');
      this._saveConfig();
    }
    return this._config.deviceNoIdentity;
  }

  _decryptRemoteTempPassword(raw) {
    const text = String(raw || '').trim();
    if (!text) return '';
    if (/^[A-Za-z0-9]{4,12}$/.test(text)) return text;
    try {
      const dec = this._cipher.decrypt(text);
      if (dec) {
        const clean = String(dec).trim();
        if (/^[\x21-\x7E]{1,32}$/.test(clean)) return clean;
      }
    } catch (_) {}
    return '';
  }

  _getPlainTempPassword() {
    const enc = this._config.deviceInfo && this._config.deviceInfo.tempPassword;
    if (!enc) return '';
    return aesDecryptRemoteInfo(enc);
  }

  _isDependsDirValid(dir) {
    if (!dir) return null;
    try {
      const serviceExe = path.join(dir, 'vivo_remote_service.exe');
      const rtcDll = path.join(dir, 'x64', 'vivo_rtc.dll');
      const sipDll = path.join(dir, 'eXosip.dll');
      if (this.existsSync(serviceExe) && this.existsSync(rtcDll) && this.existsSync(sipDll)) {
        return {
          dependsDir: dir,
          serviceExePath: serviceExe,
          hasRtcDll: true,
          hasSipDll: true,
        };
      }
    } catch (_) {}
    return null;
  }

  async detectDepends({ force = false } = {}) {
    const now = Date.now();
    if (!force && this._dependsCache && now - this._dependsCache.checkedAt < CACHE_TTL_MS) {
      return { ...this._dependsCache };
    }

    const legacy = await this.detector.detect({ force }).catch(() => ({
      installed: false,
      exePath: '',
      source: 'not-found',
    }));

    const candidates = [];
    const envDir = String((this.env && this.env.VIVO_REMOTE_PC_DEPENDS_DIR) || '').trim();
    if (envDir) candidates.push({ dir: envDir, source: 'env' });
    if (this.resourcesPath) {
      candidates.push({ dir: path.join(this.resourcesPath, 'vivoControl', 'depends'), source: 'bundled' });
    }
    candidates.push({ dir: path.resolve(__dirname, '..', '..', 'pcsuite', 'vivoControl', 'depends'), source: 'workspace' });
    if (legacy && legacy.exePath) {
      candidates.push({ dir: path.join(path.dirname(legacy.exePath), 'depends'), source: `legacy-${legacy.source || 'detected'}` });
    }
    if (this.platform === 'win32') {
      const pf86 = (this.env && this.env['ProgramFiles(x86)']) || 'C:\\Program Files (x86)';
      const pf = (this.env && this.env.ProgramFiles) || 'C:\\Program Files';
      candidates.push({ dir: path.join(pf86, 'vivo', 'pcsuite', 'vivoControl', 'depends'), source: 'standard-path' });
      candidates.push({ dir: path.join(pf, 'vivo', 'pcsuite', 'vivoControl', 'depends'), source: 'standard-path' });
      candidates.push({ dir: path.join(pf86, 'vivo', 'vivoControl', 'depends'), source: 'standard-path' });
      candidates.push({ dir: path.join(pf, 'vivo', 'vivoControl', 'depends'), source: 'standard-path' });
      for (const drive of ['C:', 'D:', 'E:', 'F:']) {
        candidates.push({ dir: path.join(`${drive}\\`, 'vivo', 'pcsuite', 'vivoControl', 'depends'), source: 'standard-path' });
      }
    }

    let found = null;
    let foundSource = 'not-found';
    for (const c of candidates) {
      const hit = this._isDependsDirValid(c.dir);
      if (hit) {
        found = hit;
        foundSource = c.source;
        break;
      }
    }

    const result = {
      dependsAvailable: Boolean(found),
      dependsDir: found ? found.dependsDir : '',
      serviceExePath: found ? found.serviceExePath : '',
      hasRtcDll: found ? found.hasRtcDll : false,
      hasSipDll: found ? found.hasSipDll : false,
      dependsSource: foundSource,
      legacyExeInstalled: Boolean(legacy && legacy.installed),
      legacyExePath: (legacy && legacy.exePath) || '',
      legacySource: (legacy && legacy.source) || 'not-found',
      checkedAt: now,
    };
    this._dependsCache = result;
    return { ...result };
  }

  _buildCloudHeaders() {
    const devToken = (this._config.deviceInfo && this._config.deviceInfo.deviceToken) || '';
    const authToken = (this._config.userInfo && this._config.userInfo.vivo_account_cookie_iqoo_vivotoken) || '';
    const headers = {
      countryCode: this._config.countryCode || 'CN-ZH',
    };
    if (devToken) headers.deviceToken = devToken;
    if (authToken) headers.authToken = authToken;
    return headers;
  }

  syncAccount(account) {
    const openId = account && account.openId ? String(account.openId) : '';
    const token = account && account.token ? String(account.token) : '';
    const prevOpenId = (this._config.userInfo && this._config.userInfo.vivo_account_cookie_iqoo_openid) || '';
    const prevToken = (this._config.userInfo && this._config.userInfo.vivo_account_cookie_iqoo_vivotoken) || '';
    this._config.userInfo = {
      vivo_account_cookie_iqoo_openid: openId,
      vivo_account_cookie_iqoo_vivotoken: token,
    };
    if (openId !== prevOpenId || token !== prevToken) {
      this._saveConfig();
      this._emitChange();
    }
    return this._config.userInfo;
  }

  async registerDevice({ force = false } = {}) {
    const info = this._config.deviceInfo || {};
    if (!force && info.deviceNo && info.deviceToken && this._getPlainTempPassword()) {
      return {
        deviceNo: info.deviceNo,
        deviceToken: info.deviceToken,
        tempPassword: this._getPlainTempPassword(),
      };
    }

    const identity = this._ensureIdentity();
    const body = {
      deviceType: 1,
      identity,
      deviceDefaultName: os.hostname() || 'Windows-PC',
      version: this._config.appVersion || DEFAULT_REMOTE_APP_VERSION,
      deviceToken: info.deviceToken || '',
      pcDeviceId: '',
      priDeviceToken: this._config.priDeviceToken || '',
      countryCode: this._config.countryCode || 'CN-ZH',
      cipherText: this._cipher.encrypt('ok'),
    };
    const resp = await this.httpRequestFn(`${this.apiBaseUrl}/remote-desk/v1/device/maodun/regist`, {
      method: 'POST',
      headers: this._buildCloudHeaders(),
      body,
    });
    const parsed = resp && resp.json ? resp.json : null;
    if (!parsed || Number(parsed.code) !== 0 || !parsed.data) {
      const msg = (parsed && (parsed.msg || parsed.message)) || `设备注册失败 (HTTP ${resp ? resp.statusCode : 0})`;
      const err = new Error(msg);
      err.code = parsed ? parsed.code : -1;
      throw err;
    }

    const data = parsed.data;
    const plainPwd = this._decryptRemoteTempPassword(data.tempPassword);
    const encPwd = plainPwd ? aesEncryptRemoteInfo(plainPwd) : (info.tempPassword || '');
    const deviceToken = String(data.deviceToken || info.deviceToken || '');
    const priDeviceToken = String(data.priDeviceToken || this._config.priDeviceToken || deviceToken || '');
    this._config.priDeviceToken = priDeviceToken;
    this._config.deviceInfo = {
      ...this._config.deviceInfo,
      ...data,
      deviceNo: String(data.deviceNo || info.deviceNo || ''),
      deviceToken,
      tempPassword: encPwd,
      deviceType: 1,
      timestamp: Date.now(),
    };
    this._saveConfig();
    this.onLog('info', `远控 PC 设备已注册: ${this._config.deviceInfo.deviceNo}`);
    this._emitChange();
    return {
      deviceNo: this._config.deviceInfo.deviceNo,
      deviceToken: this._config.deviceInfo.deviceToken,
      tempPassword: plainPwd,
    };
  }

  async refreshTempPassword(_retried = false) {
    if (!this._config.deviceInfo || !this._config.deviceInfo.deviceNo || !this._config.deviceInfo.deviceToken) {
      await this.registerDevice({ force: true });
      return this.getStatus();
    }
    const deviceNo = this._config.deviceInfo.deviceNo;
    const cipherText = this._cipher.encrypt('ok');
    const qs = `deviceNo=${encodeURIComponent(deviceNo)}&cipherText=${encodeURIComponent(cipherText)}`;
    const resp = await this.httpRequestFn(`${this.apiBaseUrl}/remote-desk/v1/device/maodun/refreshTempPassword?${qs}`, {
      method: 'GET',
      headers: this._buildCloudHeaders(),
    });
    const parsed = resp && resp.json ? resp.json : null;
    if (parsed && Number(parsed.code) === 1002 && !_retried) {
      this.onLog('info', '远控 PC deviceToken 已过期，正在自动重新注册设备...');
      await this.registerDevice({ force: true });
      return this.refreshTempPassword(true);
    }
    if (!parsed || Number(parsed.code) !== 0) {
      const msg = (parsed && (parsed.msg || parsed.message)) || `刷新临时密码失败 (HTTP ${resp ? resp.statusCode : 0})`;
      throw new Error(msg);
    }
    const rawPwd = typeof parsed.data === 'string'
      ? parsed.data
      : (parsed.data && parsed.data.tempPassword ? parsed.data.tempPassword : '');
    const plainPwd = this._decryptRemoteTempPassword(rawPwd);
    if (!plainPwd) {
      throw new Error('临时密码解密失败，返回格式异常');
    }
    this._config.deviceInfo = {
      ...this._config.deviceInfo,
      tempPassword: aesEncryptRemoteInfo(plainPwd),
      timestamp: Date.now(),
    };
    this._saveConfig();
    this.onLog('info', '远控 PC 临时密码已刷新');
    this._emitChange();
    return this.getStatus();
  }

  _buildStatusSnapshot(dep) {
    const info = this._config.deviceInfo || {};
    const safety = this._config.appSafetyConfig || {};
    const userInfo = this._config.userInfo || {};
    const deviceNo = String(info.deviceNo || '');
    const dependsAvailable = Boolean(dep && dep.dependsAvailable);
    const legacyExeInstalled = Boolean(dep && dep.legacyExeInstalled);
    const legacyExePath = (dep && dep.legacyExePath) || '';
    const installed = dependsAvailable || legacyExeInstalled;
    return {
      installed,
      exePath: dependsAvailable ? (dep.serviceExePath || '') : legacyExePath,
      source: dependsAvailable ? (dep.dependsSource || 'depends') : ((dep && dep.legacySource) || 'not-found'),
      dependsAvailable,
      dependsDir: (dep && dep.dependsDir) || '',
      dependsSource: (dep && dep.dependsSource) || 'not-found',
      legacyExeInstalled,
      legacyExePath,
      deviceNo,
      deviceNoFormatted: formatDeviceNo(deviceNo),
      tempPassword: this._getPlainTempPassword(),
      hasCustomPassword: Boolean(safety.password),
      verificationType: Number(safety.verificationType || 1),
      audioEnabled: this._config.audioEnabled !== false,
      autoLockScreen: Boolean(this._config.autoLockScreenStatus),
      receiveFilesPath: String(this._config.receiveFilesPath || ''),
      accountBound: Boolean(userInfo.vivo_account_cookie_iqoo_openid),
      running: this._running,
      starting: this._starting,
      ipcConnected: this._ipcConnected,
      ipcReady: this._ipcReady,
      readyState: this._readyState,
      controlledBy: this._controlledBy ? { ...this._controlledBy } : null,
      rtcStats: this._rtcStats || null,
      lastError: this._lastError || '',
    };
  }

  async getStatus({ force = false, forceDetect = false } = {}) {
    const dep = await this.detectDepends({ force: Boolean(force || forceDetect) });
    return this._buildStatusSnapshot(dep);
  }

  _emitChange() {
    const dep = this._dependsCache || {
      dependsAvailable: false,
      dependsDir: '',
      serviceExePath: '',
      dependsSource: 'not-found',
      legacyExeInstalled: false,
      legacyExePath: '',
      legacySource: 'not-found',
    };
    this.emit('change', this._buildStatusSnapshot(dep));
  }

  _handleIpcConnect() {
    if (this._ipcConnected) return;
    this._ipcConnected = true;
    this.onLog('info', '远控 PC 后台服务命名管道已连接');
    if (this._pipeServer) {
      // Only send checkService on connect; vivo_rtc.dll creates its session handle
      // when an incoming call starts, so setAduioState/recivifilePath must wait until controlled.
      this._pipeServer.sendToService('checkService');
    }
    this._emitChange();
  }

  _handleIpcMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    const { id, value } = msg;
    if (id === 'deviceReadyState') {
      if (this._pipeServer) this._pipeServer.sendToService('deviceReadyStateAck');
      this._applyDeviceReadyState(value);
      return;
    }
    if (id === 'checkServiceAck') {
      this._ipcReady = true;
      this.onLog('info', '远控 PC 后台服务握手确认 (checkServiceAck)');
      this._emitChange();
      return;
    }
    if (id === 'rtcStatsChange') {
      this._rtcStats = value || null;
      this._emitChange();
      return;
    }
    if (id === 'errorMessage') {
      const errText = (value && (value.errorMsg || value.msg || value.message)) || (typeof value === 'string' ? value : '远控服务报告异常');
      this._lastError = String(errText);
      this.onLog('warn', `远控 PC 服务提示: ${this._lastError}`);
      this._emitChange();
      return;
    }
    if (id === 'destroyAppAck') {
      if (this._destroyAckResolver) {
        const resolve = this._destroyAckResolver;
        this._destroyAckResolver = null;
        resolve(true);
      }
    }
  }

  _applyDeviceReadyState(payload) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const type = String(p.type || '');
    const stateVal = String(p.value || '');
    if (type === 'controlled') {
      this._readyState = 'controlled';
      this._lastError = '';
      let info = {};
      if (typeof p.value === 'string' && p.value.trim().startsWith('{')) {
        try {
          info = JSON.parse(p.value) || {};
        } catch (_) {}
      } else if (p.value && typeof p.value === 'object') {
        info = p.value;
      }
      this._controlledBy = {
        targetDeviceName: String(info.targetDeviceName || info.deviceName || ''),
        targetDeviceNo: String(info.targetDeviceNo || ''),
        connectionId: String(info.connectionId || ''),
        connectionType: Number(p.connectionType || info.connectionType || 0),
        connectedAt: Date.now(),
      };
      this.onLog('info', `远控 PC 正在被控制: ${this._controlledBy.targetDeviceName || this._controlledBy.targetDeviceNo || '未知设备'}`);
      if (this._pipeServer && this._ipcConnected) {
        if (this._config.audioEnabled === false) {
          this._pipeServer.sendToService('setAduioState', VIVO_AV_CTRL.PAUSE_AUDIO);
        }
        if (this._config.receiveFilesPath) {
          this._pipeServer.sendToService('recivifilePath', this._config.receiveFilesPath);
        }
      }
    } else if (type === 'stopControl') {
      this._controlledBy = null;
      this._readyState = stateVal === 'success' ? 'ready' : 'connecting';
      this.onLog('info', '远控 PC 会话已结束');
    } else if (stateVal === 'success') {
      this._readyState = 'ready';
      this._lastError = '';
    } else if (stateVal === 'loading' || stateVal === 'connecting' || stateVal === '') {
      this._readyState = 'connecting';
    } else if (stateVal === 'offline') {
      this._readyState = 'offline';
    } else {
      this._readyState = 'error';
      if (stateVal && stateVal !== 'error' && stateVal !== 'fail') {
        this._lastError = stateVal;
      }
    }
    this._emitChange();
  }

  async _cleanupRuntimeState() {
    this._running = false;
    this._starting = false;
    this._ipcConnected = false;
    this._ipcReady = false;
    this._readyState = 'stopped';
    this._controlledBy = null;
    this._rtcStats = null;
    this._child = null;
    const pipe = this._pipeServer;
    this._pipeServer = null;
    if (pipe) {
      await pipe.stop().catch(() => {});
    }
  }

  async start() {
    if (this._running) {
      return this.getStatus();
    }
    if (this._startPromise) {
      await this._startPromise.catch(() => {});
      return this.getStatus();
    }
    const seq = ++this._lifecycleSeq;
    const runStart = async () => {
      this._starting = true;
      this._lastError = '';
      this._readyState = 'connecting';
      this._emitChange();

      let pipe = null;
      const isCancelled = () => seq !== this._lifecycleSeq || this._stopping;
      try {
        const dep = await this.detectDepends({ force: true });
        if (isCancelled()) {
          await this._cleanupRuntimeState();
          return this.getStatus();
        }
        if (!dep.dependsAvailable || !dep.serviceExePath) {
          const err = new Error('未检测到远控核心组件 (vivoControl\\depends)，请先安装官方 vivo 办公套件或补齐组件');
          err.statusCode = 404;
          throw err;
        }

        const acct = this.getAccount();
        if (acct) this.syncAccount(acct);

        await this.registerDevice({ force: false });
        if (isCancelled()) {
          await this._cleanupRuntimeState();
          return this.getStatus();
        }
        this._writeInitJson(dep.dependsDir);
        this._saveConfig();
        fs.mkdirSync(path.join(this.dataBasePath, 'log', 'vivocontrol'), { recursive: true });

        pipe = this.pipeServerFactory({ serverId: 'vivoRemoteIpcServer', platform: this.platform });
        this._pipeServer = pipe;
        pipe.on('service-connect', () => this._handleIpcConnect());
        pipe.on('service-message', (data) => this._handleIpcMessage(data));
        pipe.on('service-disconnect', () => {
          this._ipcConnected = false;
          this._ipcReady = false;
          if (this._running && !this._stopping) {
            this._readyState = 'connecting';
            this._emitChange();
          }
        });
        pipe.on('error', (err) => {
          this.onLog('warn', `远控 PC 管道异常: ${(err && err.message) || err}`);
        });

        try {
          await pipe.start();
        } catch (err) {
          if (err && err.code === 'EADDRINUSE') {
            throw new Error('检测到官方 vivo 远控 PC 正在运行并占用了通道，请先退出官方远控 PC 后重试');
          }
          throw err;
        }

        if (isCancelled()) {
          await pipe.stop().catch(() => {});
          if (this._pipeServer === pipe) this._pipeServer = null;
          await this._cleanupRuntimeState();
          return this.getStatus();
        }

        const argStr = `${dep.dependsDir}|${this.dataBasePath}|domestic`;
        let child;
        try {
          child = this.spawnFn(dep.serviceExePath, [argStr], {
            cwd: dep.dependsDir,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
        } catch (err) {
          await this._cleanupRuntimeState();
          throw err;
        }

        this._child = child;
        this._running = true;
        this._starting = false;
        this.onLog('info', `已启动无头远控服务: ${dep.serviceExePath}`);

        if (child && child.stdout && typeof child.stdout.on === 'function') {
          child.stdout.on('data', () => {});
        }
        if (child && child.stderr && typeof child.stderr.on === 'function') {
          child.stderr.on('data', (chunk) => {
            const line = String(chunk || '').trim();
            if (line) this.onLog('warn', `[svc] ${line.slice(0, 240)}`);
          });
        }

        const onChildStop = async (reason) => {
          if (this._child !== child) return;
          const wasStopping = this._stopping;
          await this._cleanupRuntimeState();
          if (!wasStopping && reason) {
            this._lastError = reason;
          }
          if (this._destroyAckResolver) {
            const resolve = this._destroyAckResolver;
            this._destroyAckResolver = null;
            resolve(false);
          }
          this._emitChange();
        };

        if (child && typeof child.on === 'function') {
          child.on('error', (err) => {
            onChildStop(`远控服务启动失败: ${(err && err.message) || err}`);
          });
          child.on('exit', (code, signal) => {
            this.onLog('info', `远控 PC 服务已退出 (code=${code}, signal=${signal || 'none'})`);
            const msg = !this._stopping && code && code !== 0 ? `远控服务异常退出 (code=${code})` : '';
            onChildStop(msg);
          });
        }

        this._emitChange();
        return this.getStatus();
      } catch (err) {
        if (pipe && this._pipeServer === pipe) {
          await pipe.stop().catch(() => {});
          this._pipeServer = null;
        }
        await this._cleanupRuntimeState();
        this._lastError = (err && err.message) || String(err);
        this._readyState = 'error';
        this._emitChange();
        throw err;
      }
    };

    const p = runStart();
    this._startPromise = p;
    try {
      return await p;
    } finally {
      if (this._startPromise === p) this._startPromise = null;
    }
  }

  disconnectSession() {
    if (!this._pipeServer || !this._ipcConnected) {
      return { ok: false, error: '远控服务未连接' };
    }
    const sent = this._pipeServer.sendToService('cancelRemoteControl');
    if (sent) {
      this._controlledBy = null;
      if (this._readyState === 'controlled') this._readyState = 'ready';
      this._emitChange();
    }
    return { ok: sent };
  }

  updateConfig({
    audioEnabled,
    autoLockScreen,
    verificationType,
    customPassword,
    receiveFilesPath,
  } = {}) {
    if (typeof audioEnabled === 'boolean') {
      this._config.audioEnabled = audioEnabled;
      if (this._pipeServer && this._ipcConnected && this._readyState === 'controlled') {
        // Exact IPC command name ("setAduioState") & int codes for vivoav_control(int)
        this._pipeServer.sendToService(
          'setAduioState',
          audioEnabled ? VIVO_AV_CTRL.RESUME_AUDIO : VIVO_AV_CTRL.PAUSE_AUDIO
        );
      }
    }
    if (typeof autoLockScreen === 'boolean') {
      this._config.autoLockScreenStatus = autoLockScreen;
    }
    if (verificationType !== undefined) {
      const vt = Number(verificationType);
      if (vt === 1 || vt === 2 || vt === 3) {
        this._config.appSafetyConfig.verificationType = vt;
      }
    }
    if (typeof customPassword === 'string') {
      const trimmed = customPassword.trim();
      this._config.appSafetyConfig.password = trimmed ? aesEncryptRemoteInfo(trimmed) : null;
    }
    if (typeof receiveFilesPath === 'string' && receiveFilesPath.trim()) {
      this._config.receiveFilesPath = receiveFilesPath.trim();
      if (this._pipeServer && this._ipcConnected && this._readyState === 'controlled') {
        // Exact IPC command name expected by official vivo_remote_service.exe ("recivifilePath")
        this._pipeServer.sendToService('recivifilePath', this._config.receiveFilesPath);
      }
    }
    this._saveConfig();
    this._emitChange();
    return this._buildStatusSnapshot(this._dependsCache || {});
  }

  async stop() {
    this._lifecycleSeq += 1;
    if (this._stopping) return this.getStatus();
    this._stopping = true;
    const child = this._child;
    const pipe = this._pipeServer;

    try {
      if (pipe && this._ipcConnected && child) {
        const ackPromise = new Promise((resolve) => {
          this._destroyAckResolver = resolve;
        });
        pipe.sendToService('destroyApp');
        let ackTimer = null;
        await Promise.race([
          ackPromise,
          new Promise((r) => {
            ackTimer = setTimeout(() => r(false), this.gracefulStopTimeoutMs);
            if (typeof ackTimer.unref === 'function') ackTimer.unref();
          }),
        ]);
        if (ackTimer) clearTimeout(ackTimer);
        this._destroyAckResolver = null;
      }
      if (child && !child.killed && child.exitCode === null) {
        await new Promise((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(finish, 600);
          if (typeof timer.unref === 'function') timer.unref();
          if (typeof child.once === 'function') child.once('exit', finish);
          try {
            child.kill();
          } catch (_) {
            finish();
          }
        });
      }
    } finally {
      await this._cleanupRuntimeState();
      this._stopping = false;
      this._emitChange();
    }
    return this.getStatus();
  }
}

module.exports = {
  REMOTE_PC_MAODUN_PUB_HEADER,
  VIVO_AV_CTRL,
  RemotePcMaodunCipher,
  aesEncryptRemoteInfo,
  aesDecryptRemoteInfo,
  formatDeviceNo,
  NodeIpcPipeServer,
  VivoRemotePcDetector,
  VivoRemotePcService,
  stripQuotesAndIconIndex,
  parseRegQueryUninstallOutput,
  launchDetachedWindowsExe,
};
