'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const CACHE_TTL_MS = 30 * 1000;
const REMOTE_EXE_CANDIDATES = ['vivocontrol.exe', 'vivoRemotePC.exe', 'vivo远控PC.exe', 'vcontrol.exe'];
const REMOTE_NAME_RE = /vivo.*远控|远控\s*PC|vivocontrol|vivoremote|vcontrol/i;
const PCSUITE_NAME_RE = /vivo办公套件|pcsuite/i;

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

module.exports = {
  VivoRemotePcDetector,
  stripQuotesAndIconIndex,
  parseRegQueryUninstallOutput,
  launchDetachedWindowsExe,
};
