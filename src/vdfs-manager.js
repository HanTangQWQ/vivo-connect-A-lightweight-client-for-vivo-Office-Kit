'use strict';

const EventEmitter = require('events');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { resolveOfficialPcDeviceId, getLocalIpv4s } = require('./vivo-connector');

const VDFS_CLIENT_HASH_ID = 'vdfsClient';
const VDFS_SERVER_HASH_ID = 'vdfsServer';
const DEFAULT_VDFS_CLIENT_PORT = 5678;
const DEFAULT_VDFS_SERVER_PORT = 5679;

const MSG_PREFIX = {
  RPC: 'command:',
  MSG: 'msg:',
  RECEIPT: 'receipt:',
  HEARTBEAT: 'heartbeat:',
};

function createGuid() {
  return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

function createRandomAlphaNum(len = 32) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(Math.max(1, Number(len) || 32));
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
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

function defaultCheckDokanDriver() {
  if (process.platform !== 'win32') {
    return Promise.resolve({
      checked: true,
      installed: false,
      running: false,
      message: 'Dokan2 虚拟磁盘仅支持 Windows',
    });
  }
  return new Promise((resolve) => {
    execFile('sc.exe', ['query', 'dokan2'], { timeout: 3000, windowsHide: true }, (err, stdout, stderr) => {
      const out = `${stdout || ''}\n${stderr || ''}`;
      if (/STATE\s*:\s*\d+\s+RUNNING/i.test(out)) {
        resolve({ checked: true, installed: true, running: true, message: 'Dokan2 驱动运行中' });
        return;
      }
      if (/STATE\s*:\s*\d+\s+(STOPPED|START_PENDING|STOP_PENDING|PAUSED)/i.test(out)) {
        resolve({ checked: true, installed: true, running: false, message: 'Dokan2 驱动已安装但未运行' });
        return;
      }
      if (err && /1060/.test(out)) {
        resolve({ checked: true, installed: false, running: false, message: '未安装 Dokan2 虚拟磁盘驱动' });
        return;
      }
      resolve({
        checked: true,
        installed: false,
        running: false,
        message: err ? `检测 Dokan2 驱动失败: ${err.message}` : '未检测到 Dokan2 驱动',
      });
    });
  });
}

/**
 * Manages vivo VDFS Virtual Disk processes (`vdfs.exe` / `vdfsServer.exe`), Dokan2 driver checks,
 * 9199 WebSocket IPC, `SHADOW_LIKE` readiness coordination, and cloud VDFS forwarding.
 */
class VdfsManager extends EventEmitter {
  constructor({
    connectors = {},
    callbackServer = null,
    cloudManager = null,
    accountManager = null,
    vdfsDir = '',
    desPath = '',
    logDir = '',
    sessionKey = '',
    sessionIv = '',
    checkDriverFn = null,
    spawnFn = null,
    openPathFn = null,
    onLog = () => {},
    onStateChange = () => {},
  } = {}) {
    super();
    this.connectors = connectors;
    this.callbackServer = callbackServer;
    this.cloudManager = cloudManager;
    this.accountManager = accountManager;
    this._sessionKey = sessionKey ? String(sessionKey) : createRandomAlphaNum(32);
    this._sessionIv = sessionIv ? String(sessionIv) : createRandomAlphaNum(16);
    this._vdfsDir = vdfsDir || VdfsManager.resolveVdfsDir();
    this.clientExePath = this._vdfsDir ? path.join(this._vdfsDir, 'vdfs.exe') : '';
    this.serverExePath = this._vdfsDir ? path.join(this._vdfsDir, 'vdfsServer.exe') : '';
    if (this.clientExePath && !fs.existsSync(this.clientExePath) && !spawnFn) this.clientExePath = '';
    if (this.serverExePath && !fs.existsSync(this.serverExePath) && !spawnFn) this.serverExePath = '';

    this.desPath = desPath || VdfsManager.defaultDesPath();
    this.logDir = logDir || path.join(os.tmpdir(), 'vivo-connect-vdfs-logs');
    this._checkDriverFn = typeof checkDriverFn === 'function' ? checkDriverFn : defaultCheckDokanDriver;
    this._spawnFn = typeof spawnFn === 'function' ? spawnFn : spawn;
    this._openPathFn =
      typeof openPathFn === 'function'
        ? openPathFn
        : (target, { isDir = false } = {}) => {
            if (!target || process.platform !== 'win32') return false;
            const child = isDir
              ? spawn('explorer.exe', [target], { detached: true, stdio: 'ignore', windowsHide: false })
              : spawn(
                  'powershell.exe',
                  ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath $env:VIVO_OPEN_TARGET'],
                  {
                    detached: true,
                    stdio: 'ignore',
                    windowsHide: true,
                    env: { ...process.env, VIVO_OPEN_TARGET: String(target) },
                  }
                );
            if (child && typeof child.unref === 'function') child.unref();
            return true;
          };
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this.onStateChange = typeof onStateChange === 'function' ? onStateChange : () => {};

    this._driverStatus = { checked: false, installed: false, running: false, message: '未检测', checkedAt: 0 };
    this._clientPeer = null;
    this._serverPeer = null;
    this._clientProc = null;
    this._serverProc = null;
    this._clientWaiters = [];
    this._pendingRpcs = new Map();
    this._serverStartupParams = null;
    this._registeredModuleName = '';
    this._shadowPayloads = new Map(); // slot -> payload
    this.slots = {}; // slot -> { active, starting, mounted, mobileDeviceId, mountPath, transport, lastError }

    this._onWsConnect = (peer) => this._handleWsConnect(peer);
    if (this.callbackServer) {
      this.attachCallbackServer(this.callbackServer);
    }
  }

  static resolveVdfsDir() {
    if (process.env.VIVO_VDFS_DIR && fs.existsSync(path.join(process.env.VIVO_VDFS_DIR, 'vdfs.exe'))) {
      return process.env.VIVO_VDFS_DIR;
    }
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'vdfs') : '',
      path.resolve(__dirname, '..', 'vendor', 'vdfs'),
      'E:\\vivo\\pcsuite\\vdfs',
      'C:\\Program Files\\vivo\\pcsuite\\vdfs',
      'C:\\Program Files (x86)\\vivo\\pcsuite\\vdfs',
      path.resolve(__dirname, '..', '..', 'pcsuite', 'vdfs'),
    ].filter(Boolean);
    for (const dir of candidates) {
      if (fs.existsSync(path.join(dir, 'vdfs.exe'))) return dir;
    }
    return '';
  }

  static defaultDesPath() {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'pcsuite', 'VDFS');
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

  setCloudManager(cloudManager) {
    this.cloudManager = cloudManager || null;
  }

  _log(level, message) {
    this.onLog(level, message);
  }

  _emitState() {
    const snap = this.getStatus();
    this.emit('state', snap);
    this.onStateChange(snap);
  }

  _ensureSlot(slot) {
    const key = String(slot || 'phone').trim() || 'phone';
    if (!this.slots[key]) {
      this.slots[key] = {
        active: false,
        starting: false,
        mounted: false,
        mobileDeviceId: '',
        mountPath: this.desPath,
        transport: '',
        lastError: '',
      };
    }
    return this.slots[key];
  }

  async checkDriver({ force = false } = {}) {
    if (!force && this._driverStatus.checked && Date.now() - this._driverStatus.checkedAt < 10000) {
      return { ...this._driverStatus };
    }
    const res = await this._checkDriverFn();
    this._driverStatus = {
      checked: true,
      installed: Boolean(res && res.installed),
      running: Boolean(res && res.running),
      message: (res && res.message) || '',
      checkedAt: Date.now(),
    };
    return { ...this._driverStatus };
  }

  getDesPath() {
    try {
      fs.mkdirSync(this.desPath, { recursive: true });
    } catch (_) {
      // best-effort
    }
    return this.desPath;
  }

  _getAccountAuth() {
    const accMgr = this.accountManager || (this.cloudManager && this.cloudManager.accountManager) || null;
    if (!accMgr || typeof accMgr.getRawAccount !== 'function') return null;
    try {
      return accMgr.getRawAccount() || null;
    } catch (_) {
      return null;
    }
  }

  _buildStartupParameters() {
    const auth = this._getAccountAuth();
    const fullPcDeviceId = String(
      (this.cloudManager && this.cloudManager.pcDeviceId) || resolveOfficialPcDeviceId() || ''
    ).trim();
    return {
      pcDeviceId: fullPcDeviceId.slice(0, 6),
      key: this._sessionKey,
      iv: this._sessionIv,
      deviceName: os.hostname() || 'PC',
      nickName: String((auth && auth.nickName) || ''),
      vdfsPath: this.getDesPath(),
      farway: {
        url: 'https://x-trans.vivo.com/',
        openid: String((auth && auth.openId) || ''),
        cloudHttpToken: String((auth && auth.token) || ''),
        cloudDeviceId: fullPcDeviceId,
      },
    };
  }

  _handleWsConnect(peer) {
    if (!peer) return;
    const pathname = String(peer.pathname || '').toLowerCase();
    const hashId = String(peer.hashId || '');
    let role = '';
    if (pathname === '/vdfsclient' || hashId === VDFS_CLIENT_HASH_ID) {
      role = VDFS_CLIENT_HASH_ID;
    } else if (pathname === '/vdfsserver' || hashId === VDFS_SERVER_HASH_ID) {
      role = VDFS_SERVER_HASH_ID;
    } else {
      return;
    }

    const prev = role === VDFS_CLIENT_HASH_ID ? this._clientPeer : this._serverPeer;
    if (prev && prev !== peer) {
      try {
        prev.removeAllListeners();
        prev.close(1000);
      } catch (_) {}
    }

    if (role === VDFS_CLIENT_HASH_ID) this._clientPeer = peer;
    else this._serverPeer = peer;

    this._log('info', `${role} 9199 WebSocket IPC 已建立`);
    peer.on('message', (msg) => this._handleWsMessage(role, peer, msg));
    peer.on('close', () => {
      if (role === VDFS_CLIENT_HASH_ID && this._clientPeer === peer) {
        this._clientPeer = null;
        this._registeredModuleName = '';
        this._rejectRpcsForRole(role, new Error('vdfsClient IPC 已断开'));
        for (const st of Object.values(this.slots)) {
          st.active = false;
          st.mounted = false;
          st.starting = false;
        }
        this._emitState();
      } else if (role === VDFS_SERVER_HASH_ID && this._serverPeer === peer) {
        this._serverPeer = null;
        this._rejectRpcsForRole(role, new Error('vdfsServer IPC 已断开'));
        this._emitState();
      }
    });
    peer.on('error', (err) => {
      this._log('warn', `${role} WebSocket 异常: ${err.message}`);
    });

    this._sendMsg(peer, 'on_startup_paraments', this._buildStartupParameters());

    if (role === VDFS_CLIENT_HASH_ID) {
      while (this._clientWaiters.length > 0) {
        const w = this._clientWaiters.shift();
        w.resolve(peer);
      }
    }
    this._emitState();
  }

  _rejectRpcsForRole(role, err) {
    for (const [msgId, entry] of this._pendingRpcs.entries()) {
      if (entry.role === role) {
        clearTimeout(entry.timer);
        this._pendingRpcs.delete(msgId);
        entry.reject(err);
      }
    }
  }

  _sendRaw(peer, text) {
    if (!peer || !peer.open) return false;
    return peer.sendText(text);
  }

  _sendMsg(peer, name, payload, deviceId = '') {
    const packet = {
      deviceId: deviceId || '',
      name,
      msgId: createGuid(),
      payload: typeof payload === 'string' ? payload : JSON.stringify(payload || {}),
    };
    return this._sendRaw(peer, `${MSG_PREFIX.MSG}${JSON.stringify(packet)}`);
  }

  _sendReceipt(peer, msgId, payloadObj) {
    const wrapped = { error: '', errCode: 0, data: payloadObj };
    const packet = {
      msgId,
      payload: JSON.stringify(wrapped),
    };
    return this._sendRaw(peer, `${MSG_PREFIX.RECEIPT}${JSON.stringify(packet)}`);
  }

  _invokeRpc(role, peer, name, payload, timeoutMs = 4000, deviceId = '') {
    if (!peer || !peer.open) {
      return Promise.reject(new Error(`${role} IPC 未连接`));
    }
    const msgId = createGuid();
    const packet = {
      deviceId: deviceId || '',
      name,
      msgId,
      payload: typeof payload === 'string' ? payload : JSON.stringify(payload || {}),
    };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pendingRpcs.delete(msgId);
        reject(new Error(`${role} RPC ${name} 超时 (${timeoutMs}ms)`));
      }, timeoutMs);
      this._pendingRpcs.set(msgId, { role, timer, resolve, reject });
      const ok = this._sendRaw(peer, `${MSG_PREFIX.RPC}${JSON.stringify(packet)}`);
      if (!ok) {
        clearTimeout(timer);
        this._pendingRpcs.delete(msgId);
        reject(new Error(`${role} RPC ${name} 发送失败`));
      }
    });
  }

  _buildConnectionStateInfo(deviceType, { cloudPeerOverride = null } = {}) {
    const isPad = deviceType === 'pad';
    const matchNear = Object.entries(this.connectors || {}).find(([slot, conn]) => {
      if (!conn || conn.status !== 'connected' || conn.mode === 'adb') return false;
      const d = conn.deviceInfo || {};
      const slotIsPad =
        String(slot).startsWith('pad') ||
        String(d.deviceType || conn.deviceType || '').toLowerCase() === 'pad';
      return slotIsPad === isPad;
    });
    const cloudPeers =
      this.cloudManager && this.cloudManager.peers ? Array.from(this.cloudManager.peers.values()) : [];
    const matchCloud =
      cloudPeerOverride &&
      (String(cloudPeerOverride.deviceType || '').toLowerCase() === 'pad') === isPad
        ? cloudPeerOverride
        : cloudPeers.find((p) => {
            if (!p || p.status !== 'connected') return false;
            return (String(p.deviceType || '').toLowerCase() === 'pad') === isPad;
          });

    if (!matchNear && !matchCloud) return {};

    const nearConn = matchNear ? matchNear[1] : null;
    const dInfo = (nearConn && nearConn.deviceInfo) || {};
    const auth = this._getAccountAuth();
    const mobileDeviceId = String(
      (nearConn && (dInfo.phoneBleId || dInfo.mobileDeviceId || nearConn.connectedDeviceId)) ||
        (matchCloud && (matchCloud.mobileDeviceId || matchCloud.cloudDeviceId)) ||
        ''
    );
    const cloudDeviceId = String(
      (matchCloud && matchCloud.cloudDeviceId) ||
        dInfo.cloudDeviceId ||
        dInfo.phoneBleId ||
        (nearConn && nearConn.connectedDeviceId) ||
        ''
    );
    const isNearConnected = Boolean(nearConn);
    const isCloudConnected = Boolean(matchCloud);
    const connectFlag = isNearConnected
      ? String(nearConn.mode || '').toLowerCase() === 'usb'
        ? 'USB'
        : 'WLAN'
      : isCloudConnected
        ? 'CLOUD'
        : '';
    const candidateExtra =
      (dInfo.extra_data && Array.isArray(dInfo.extra_data.appInfo) && dInfo.extra_data.appInfo.length
        ? dInfo.extra_data
        : null) ||
      (matchCloud &&
      matchCloud.extra_data &&
      Array.isArray(matchCloud.extra_data.appInfo) &&
      matchCloud.extra_data.appInfo.length
        ? matchCloud.extra_data
        : null) || {
        appInfo: [
          {
            appName: 'vdfs',
            isSupported: true,
            port: DEFAULT_VDFS_CLIENT_PORT,
            version: 5,
          },
        ],
      };

    return {
      mobileDeviceId,
      cloudDeviceId,
      openid: String(
        dInfo.openid ||
          (auth && auth.openId) ||
          (this.cloudManager && this.cloudManager.getStatus().openId) ||
          ''
      ),
      connectFlag,
      isCloudConnected,
      isNearConnected,
      extra_data: candidateExtra,
      mobileDeviceName: String(dInfo.mobileDeviceName || (matchCloud && matchCloud.deviceName) || ''),
    };
  }

  notifyConnectionState(deviceType = '', opts = {}) {
    const dt = String(deviceType || '').toLowerCase();
    const payload =
      dt === 'phone' || dt === 'pad'
        ? { [dt]: { info: this._buildConnectionStateInfo(dt, opts) } }
        : {
            phone: { info: this._buildConnectionStateInfo('phone', opts) },
            pad: { info: this._buildConnectionStateInfo('pad', opts) },
          };
    let sent = false;
    if (this._clientPeer && this._clientPeer.open) {
      sent = this._sendMsg(this._clientPeer, 'notifyConnectionState', payload) || sent;
    }
    if (this._serverPeer && this._serverPeer.open) {
      sent = this._sendMsg(this._serverPeer, 'notifyConnectionState', payload) || sent;
    }
    return sent;
  }

  _handleWsMessage(role, peer, rawMsg) {
    if (typeof rawMsg !== 'string') return;
    if (rawMsg.startsWith(MSG_PREFIX.HEARTBEAT)) {
      this._sendRaw(peer, rawMsg);
      return;
    }
    if (rawMsg.startsWith(MSG_PREFIX.RECEIPT)) {
      const pkt = safeJsonParse(rawMsg.slice(MSG_PREFIX.RECEIPT.length));
      if (!pkt || !pkt.msgId) return;
      const entry = this._pendingRpcs.get(pkt.msgId);
      if (entry) {
        clearTimeout(entry.timer);
        this._pendingRpcs.delete(pkt.msgId);
        entry.resolve(safeJsonParse(pkt.payload) !== null ? safeJsonParse(pkt.payload) : pkt.payload);
      }
      return;
    }
    if (rawMsg.startsWith(MSG_PREFIX.RPC)) {
      const pkt = safeJsonParse(rawMsg.slice(MSG_PREFIX.RPC.length));
      if (!pkt || !pkt.msgId) return;
      if (pkt.name === 'queryConnectionState') {
        const res = {
          phone: { info: this._buildConnectionStateInfo('phone') },
          pad: { info: this._buildConnectionStateInfo('pad') },
        };
        this._sendReceipt(peer, pkt.msgId, res);
      } else {
        this._sendReceipt(peer, pkt.msgId, { code: 0 });
      }
      return;
    }
    if (rawMsg.startsWith(MSG_PREFIX.MSG)) {
      const pkt = safeJsonParse(rawMsg.slice(MSG_PREFIX.MSG.length));
      if (!pkt || !pkt.name) return;
      const payload = safeJsonParse(pkt.payload) || {};
      if (pkt.name === 'on_startup_paraments' && role === VDFS_SERVER_HASH_ID) {
        this._serverStartupParams = payload;
      } else if (pkt.name === 'sendCloudForward') {
        const msgHead = safeJsonParse(payload.msgHead) || payload.msgHead || {};
        const msgData = safeJsonParse(payload.msgData) || payload.msgData || {};
        const mobileDeviceId = String(payload.mobileDeviceId || '');
        this.emit('cloud-forward', { role, mobileDeviceId, msgHead, msgData });
        if (this.cloudManager && typeof this.cloudManager.sendVdfsForward === 'function') {
          this.cloudManager.sendVdfsForward(role, mobileDeviceId, msgHead, msgData);
        }
      } else if (pkt.name === 'isBizBusy') {
        if (this.cloudManager && typeof this.cloudManager.setBusy === 'function') {
          this.cloudManager.setBusy('com.vivo.vdfsClient', Boolean(payload.isBizBusy));
        }
      }
    }
  }

  handleCloudForwardRecv(role, payload) {
    const peer = role === VDFS_SERVER_HASH_ID ? this._serverPeer : this._clientPeer;
    if (!peer || !peer.open) return false;
    let data = payload || {};
    if (payload && typeof payload === 'object' && payload.raw && typeof payload.raw === 'object') {
      const raw = payload.raw;
      data = {
        ...raw,
        body: Buffer.isBuffer(raw.body) ? raw.body.toString('utf8') : String(raw.body || ''),
      };
    }
    return this._sendMsg(peer, 'recvCloudForward', data);
  }

  _waitForClientPeer(timeoutMs = 8000) {
    if (this._clientPeer && this._clientPeer.open) return Promise.resolve(this._clientPeer);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this._clientWaiters.indexOf(waiter);
        if (idx >= 0) this._clientWaiters.splice(idx, 1);
        reject(new Error(`等待 vdfs.exe 连接 9199 IPC 超时 (${timeoutMs}ms)`));
      }, timeoutMs);
      const waiter = {
        resolve: (p) => {
          clearTimeout(timer);
          resolve(p);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      this._clientWaiters.push(waiter);
    });
  }

  _spawnProcesses({ startServer = true } = {}) {
    const desPath = this.getDesPath();
    try { fs.mkdirSync(this.logDir, { recursive: true }); } catch (_) {}

    if (!this._clientPeer && !this._clientProc) {
      const args = [
        '--des',
        desPath,
        '--port',
        String(DEFAULT_VDFS_CLIENT_PORT),
        '--log',
        this.logDir,
        '--appID',
        VDFS_CLIENT_HASH_ID,
      ];
      const child = this._spawnFn(this.clientExePath, args, {
        cwd: path.dirname(this.clientExePath),
        windowsHide: true,
        stdio: 'ignore',
      });
      this._clientProc = child;
      if (child && typeof child.once === 'function') {
        child.once('exit', () => {
          if (this._clientProc === child) this._clientProc = null;
          this._emitState();
        });
        child.once('error', (err) => {
          this._log('error', `启动 vdfs.exe 失败: ${err.message}`);
          if (this._clientProc === child) this._clientProc = null;
          this._emitState();
        });
      }
      this._log('info', `已启动 vdfs.exe (--des ${desPath} --port ${DEFAULT_VDFS_CLIENT_PORT})`);
    }

    if (startServer && this.serverExePath && !this._serverPeer && !this._serverProc) {
      const args = [
        '--port',
        String(DEFAULT_VDFS_SERVER_PORT),
        '--log',
        this.logDir,
        '--appID',
        VDFS_SERVER_HASH_ID,
      ];
      try {
        const child = this._spawnFn(this.serverExePath, args, {
          cwd: path.dirname(this.serverExePath),
          windowsHide: true,
          stdio: 'ignore',
        });
        this._serverProc = child;
        if (child && typeof child.once === 'function') {
          child.once('exit', () => {
            if (this._serverProc === child) this._serverProc = null;
            this._emitState();
          });
          child.once('error', (err) => {
            this._log('warn', `启动 vdfsServer.exe 失败: ${err.message}`);
            if (this._serverProc === child) this._serverProc = null;
          });
        }
      } catch (err) {
        this._log('warn', `启动 vdfsServer.exe 异常: ${err.message}`);
      }
    }
  }

  _buildMobileConnectedPayload(slot, conn, cloudPeer = null) {
    const cached = this._shadowPayloads.get(slot);
    const isPad =
      String(slot).startsWith('pad') ||
      String(
        ((conn && conn.deviceInfo && conn.deviceInfo.deviceType) ||
          (conn && conn.deviceType) ||
          (cloudPeer && cloudPeer.deviceType) ||
          '')
      ).toLowerCase() === 'pad';
    const isUsb = Boolean(conn && String(conn.mode || '').toLowerCase() === 'usb');
    const localIp = isUsb ? '127.0.0.1' : getLocalIpv4s()[0] || '127.0.0.1';

    if (cached && !cloudPeer) {
      const info = cached.mobileDeviceInfo ? { ...cached.mobileDeviceInfo } : {};
      if (!info.type) info.type = isPad ? 'pad' : 'phone';
      if (typeof info.key !== 'string' || !info.key) info.key = this._sessionKey;
      if (typeof info.iv !== 'string' || !info.iv) info.iv = this._sessionIv;
      if (!info.ip) info.ip = localIp;
      if (!info.mobileDeviceIp) info.mobileDeviceIp = isUsb ? '127.0.0.1' : (conn && conn.ip) || '127.0.0.1';
      return {
        ...cached,
        mobileDeviceInfo: info,
      };
    }

    const dInfo = (conn && conn.deviceInfo) || {};
    const basePort = Number((conn && conn.port) || 10380);
    const mobileDeviceId = String(
      (conn && (dInfo.phoneBleId || dInfo.mobileDeviceId || conn.connectedDeviceId)) ||
        (cloudPeer && (cloudPeer.mobileDeviceId || cloudPeer.cloudDeviceId)) ||
        ''
    );
    const pcIp = isUsb ? '127.0.0.1' : String(dInfo.pcIp || localIp || '127.0.0.1');
    const mobileDeviceIp = isUsb ? '127.0.0.1' : String((conn && conn.ip) || '127.0.0.1');
    return {
      mobileDeviceInfo: {
        ip: pcIp,
        type: isPad ? 'pad' : 'phone',
        mobileDeviceId,
        mobileDeviceName: String(dInfo.mobileDeviceName || (cloudPeer && cloudPeer.deviceName) || slot),
        key: typeof dInfo.key === 'string' && dInfo.key ? dInfo.key : this._sessionKey,
        iv: typeof dInfo.iv === 'string' && dInfo.iv ? dInfo.iv : this._sessionIv,
        mobileDeviceIp,
      },
      pc_current_biz_info: {
        vivoScreen: { isRunning: false },
      },
      connectedOtherMobileDevice: [],
      appInfo: [
        {
          appName: 'vdfs',
          port: isUsb ? basePort + 2 : DEFAULT_VDFS_CLIENT_PORT,
          isSupported: true,
          version: 5,
        },
      ],
    };
  }

  async start(
    slot = 'phone',
    conn = null,
    { cloudDeviceId = '', startServer = true, timeoutMs = 8000, settleMs = 200 } = {}
  ) {
    const key = String(slot || 'phone').trim() || 'phone';
    const st = this._ensureSlot(key);
    const cloudPeer =
      cloudDeviceId && this.cloudManager && typeof this.cloudManager.resolveCloudPeer === 'function'
        ? this.cloudManager.resolveCloudPeer(cloudDeviceId)
        : null;
    const isNearConnected = Boolean(conn && conn.status === 'connected');
    const isCloudOnly = Boolean(cloudPeer && !isNearConnected);

    if (!cloudPeer && !isNearConnected) {
      throw new Error('请先连接 vivo 设备（局域网 / USB 或云端跨网）后再挂载虚拟磁盘');
    }
    if (!cloudPeer && conn && conn.mode === 'adb') {
      throw new Error('通用 ADB 设备暂不支持 VDFS 虚拟磁盘（需 vivo 官方服务与 Dokan2）');
    }
    if (!this.clientExePath) {
      throw new Error('未找到 VDFS 虚拟磁盘组件 (vdfs.exe)');
    }

    const driver = await this.checkDriver({ force: true });
    if (!driver.running) {
      st.lastError = '未检测到运行中的 Dokan2 虚拟磁盘驱动，请先安装 Dokan2 驱动或官方 vivo 办公套件驱动组件';
      this._emitState();
      throw new Error(st.lastError);
    }

    const deviceType =
      String(key).startsWith('pad') ||
      String(
        ((conn && conn.deviceInfo && conn.deviceInfo.deviceType) ||
          (conn && conn.deviceType) ||
          (cloudPeer && cloudPeer.deviceType) ||
          '')
      ).toLowerCase() === 'pad'
        ? 'pad'
        : 'phone';

    st.starting = true;
    st.lastError = '';
    this._emitState();

    try {
      const hadClientPeer = Boolean(this._clientPeer && this._clientPeer.open);
      const hadServerPeer = Boolean(this._serverPeer && this._serverPeer.open);
      this._spawnProcesses({ startServer: isCloudOnly ? false : startServer });
      const clientPeer = await this._waitForClientPeer(timeoutMs);

      if (hadClientPeer || hadServerPeer) {
        const startupParams = this._buildStartupParameters();
        if (hadClientPeer) {
          this._sendMsg(clientPeer, 'on_startup_paraments', startupParams);
        }
        if (hadServerPeer && this._serverPeer && this._serverPeer.open) {
          this._sendMsg(this._serverPeer, 'on_startup_paraments', startupParams);
        }
      }
      this.notifyConnectionState(deviceType, { cloudPeerOverride: cloudPeer });

      if (isCloudOnly) {
        st.mobileDeviceId = String(cloudPeer.mobileDeviceId || cloudPeer.cloudDeviceId || '');
        const waitMs = Math.max(0, Number(settleMs) || 0);
        if (waitMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, waitMs));
        }
        if (this._clientPeer !== clientPeer || !clientPeer.open) {
          throw new Error('vdfsClient 启动后意外退出，请查看 VDFS 日志');
        }
        await this.registerModule().catch(() => '');
        st.active = true;
        st.starting = false;
        st.mounted = true;
        st.mountPath = this.desPath;
        st.transport = 'cloud';
        this._log('info', `${key} 虚拟磁盘已挂载 (cloud -> ${this.desPath})`);
        this._emitState();
        return this.getStatus();
      }

      const payload = this._buildMobileConnectedPayload(key, conn, null);
      const mobileDeviceId = String((payload.mobileDeviceInfo && payload.mobileDeviceInfo.mobileDeviceId) || '');
      st.mobileDeviceId = mobileDeviceId;

      await this._invokeRpc(
        VDFS_CLIENT_HASH_ID,
        clientPeer,
        'on_mobile_device_connected',
        payload,
        5000,
        mobileDeviceId
      );

      let serverReady = false;
      if (this._serverPeer && this._serverPeer.open) {
        try {
          await this._invokeRpc(
            VDFS_SERVER_HASH_ID,
            this._serverPeer,
            'on_mobile_device_connected',
            payload,
            5000,
            mobileDeviceId
          );
          serverReady = true;
        } catch (err) {
          this._log('warn', `vdfsServer on_mobile_device_connected 返回异常: ${err.message}`);
        }
      }

      if (conn && conn.status === 'connected' && typeof conn.sendWsMessage === 'function') {
        try {
          conn.sendWsMessage(
            `SHADOW_LIKE:${JSON.stringify({
              type: 'ready',
              data: {
                state: {
                  relay: false,
                  vdfsServer: serverReady,
                  vdfsClient: true,
                },
              },
            })}`
          );
        } catch (_) {}
      }

      await this.registerModule().catch(() => '');
      st.active = true;
      st.starting = false;
      st.mounted = true;
      st.mountPath = this.desPath;
      st.transport = String((conn && conn.mode) || '').toLowerCase() === 'usb' ? 'usb' : 'lan';
      this._log('info', `${key} 虚拟磁盘已挂载 (${st.transport} -> ${this.desPath})`);
      this._emitState();
      return this.getStatus();
    } catch (err) {
      st.starting = false;
      st.active = false;
      st.mounted = false;
      st.lastError = err.message;
      this._emitState();
      throw err;
    }
  }

  async ensureProcessesReady({ timeoutMs = 5000 } = {}) {
    if (!this.clientExePath || !fs.existsSync(this.clientExePath)) {
      return { ok: false, reason: 'missing-exe' };
    }
    const driver = await this.checkDriver({ force: false });
    if (!driver || !driver.running) {
      return { ok: false, reason: 'driver-not-running' };
    }
    if (!(this._clientPeer && this._clientPeer.open)) {
      this._spawnProcesses({ startServer: true });
      await this._waitForClientPeer(timeoutMs);
    }
    await this.registerModule().catch(() => '');
    return {
      ok: true,
      clientConnected: Boolean(this._clientPeer && this._clientPeer.open),
      serverConnected: Boolean(this._serverPeer && this._serverPeer.open),
    };
  }

  async onShadowStartup(slot, conn, mobileConnectedPayload) {
    const key = String(slot || 'phone').trim() || 'phone';
    this._shadowPayloads.set(key, mobileConnectedPayload);
    const mobileDeviceId = String(
      (mobileConnectedPayload && mobileConnectedPayload.mobileDeviceInfo && mobileConnectedPayload.mobileDeviceInfo.mobileDeviceId) || ''
    );
    let vdfsClient = false;
    let vdfsServer = false;

    if (this._clientPeer && this._clientPeer.open) {
      try {
        await this._invokeRpc(VDFS_CLIENT_HASH_ID, this._clientPeer, 'on_mobile_device_connected', mobileConnectedPayload, 5000, mobileDeviceId);
        vdfsClient = true;
        const st = this._ensureSlot(key);
        st.active = true;
        st.mounted = true;
        st.mobileDeviceId = mobileDeviceId;
      } catch (err) {
        this._log('warn', `SHADOW_LIKE 同步 vdfsClient 失败: ${err.message}`);
      }
    }
    if (this._serverPeer && this._serverPeer.open) {
      try {
        await this._invokeRpc(VDFS_SERVER_HASH_ID, this._serverPeer, 'on_mobile_device_connected', mobileConnectedPayload, 5000, mobileDeviceId);
        vdfsServer = true;
      } catch (err) {
        this._log('warn', `SHADOW_LIKE 同步 vdfsServer 失败: ${err.message}`);
      }
    }
    if (vdfsClient || vdfsServer) this._emitState();
    return { vdfsClient, vdfsServer };
  }

  _notifyDisconnected(slot) {
    const st = this.slots[slot];
    if (!st) return;
    const isPad = String(slot).startsWith('pad');
    const payload = { mobileDeviceId: st.mobileDeviceId || '', deviceType: isPad ? 'pad' : 'phone' };
    if (this._clientPeer && this._clientPeer.open) {
      this._sendMsg(this._clientPeer, 'on_mobile_device_disconnected', payload, st.mobileDeviceId);
    }
    if (this._serverPeer && this._serverPeer.open) {
      this._sendMsg(this._serverPeer, 'on_mobile_device_disconnected', payload, st.mobileDeviceId);
    }
    st.active = false;
    st.starting = false;
    st.mounted = false;
  }

  onConnectorDisconnected(slot) {
    const key = String(slot || '').trim();
    this._shadowPayloads.delete(key);
    if (this.slots[key]) {
      this._notifyDisconnected(key);
      this._emitState();
    }
  }

  async stop(slot = 'all', { unmount = true } = {}) {
    if (!slot || slot === 'all') {
      return this.stopAll({ unmount });
    }
    const key = String(slot).trim();
    if (this.slots[key]) {
      this._notifyDisconnected(key);
    }
    const anyActive = Object.values(this.slots).some((s) => s && s.active);
    if (!anyActive) {
      await this.stopAll({ unmount });
      return this.getStatus();
    }
    this._emitState();
    return this.getStatus();
  }

  async unmountAll() {
    if (!this.clientExePath || !fs.existsSync(this.clientExePath)) return false;
    return new Promise((resolve) => {
      try {
        const child = this._spawnFn(this.clientExePath, ['--removeDomain', 'all'], {
          cwd: path.dirname(this.clientExePath),
          windowsHide: true,
          stdio: 'ignore',
        });
        const timer = setTimeout(() => resolve(false), 3000);
        if (typeof timer.unref === 'function') timer.unref();
        if (child && typeof child.once === 'function') {
          child.once('exit', () => {
            clearTimeout(timer);
            resolve(true);
          });
          child.once('error', () => {
            clearTimeout(timer);
            resolve(false);
          });
        } else {
          clearTimeout(timer);
          resolve(true);
        }
      } catch (_) {
        resolve(false);
      }
    });
  }

  async stopAll({ unmount = true } = {}) {
    for (const slot of Object.keys(this.slots)) {
      this._notifyDisconnected(slot);
    }
    if (unmount && (this._clientProc || this._clientPeer)) {
      await this.unmountAll();
    }
    for (const [role, proc] of [
      ['client', this._clientProc],
      ['server', this._serverProc],
    ]) {
      if (proc && typeof proc.kill === 'function') {
        try { proc.kill(); } catch (_) {}
      }
      if (role === 'client') this._clientProc = null;
      else this._serverProc = null;
    }
    this._emitState();
    return this.getStatus();
  }

  async registerModule(moduleName = 'com.vivo.pcsuite.globalSearch', functionality = [0]) {
    if (!this._clientPeer || !this._clientPeer.open) return '';
    if (this._registeredModuleName && moduleName === 'com.vivo.pcsuite.globalSearch') {
      return this._registeredModuleName;
    }
    const resp = await this._invokeRpc(
      VDFS_CLIENT_HASH_ID,
      this._clientPeer,
      'globalSearch$-$globalSearch',
      {
        type: 'on_pc_vdfs_module_function_registration',
        moduleName,
        Functionality: Array.isArray(functionality) ? functionality : [0],
      },
      4000
    );
    const body = resp && typeof resp === 'object' && resp.data !== undefined ? resp.data : resp;
    const parsed = typeof body === 'string' ? safeJsonParse(body) : body;
    if (parsed && parsed.registrationSuccessful && Array.isArray(parsed.registeredName) && parsed.registeredName[0]) {
      const regName = String(parsed.registeredName[0]).trim();
      if (moduleName === 'com.vivo.pcsuite.globalSearch') {
        this._registeredModuleName = regName;
      }
      this._log('info', `VDFS 命名空间已注册: ${regName}`);
      this._emitState();
      return regName;
    }
    return '';
  }

  buildVirtualFilePath(slot, remoteFilePath) {
    const key = String(slot || 'phone').trim() || 'phone';
    const st = this.slots[key] || {};
    const regName = String(this._registeredModuleName || 'com.vivo.pcsuite.globalSearch_drag').trim();
    const mobileDeviceId = String(st.mobileDeviceId || '').trim();
    if (!regName || /[\\/]|\.\./.test(regName)) {
      throw new Error('非法 VDFS 模块名');
    }
    if (mobileDeviceId && /[\\/]|\.\./.test(mobileDeviceId)) {
      throw new Error('非法 VDFS 设备 ID');
    }
    const baseRoot = mobileDeviceId
      ? path.resolve(this.desPath, regName, mobileDeviceId)
      : path.resolve(this.desPath, regName);
    const rel = String(remoteFilePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel) return baseRoot;
    const segments = rel.split('/').filter(Boolean);
    if (segments.some((seg) => seg === '..' || seg === '.')) {
      throw new Error('非法 VDFS 路径');
    }
    const full = path.resolve(baseRoot, ...segments);
    const prefix = baseRoot.endsWith(path.sep) ? baseRoot.toLowerCase() : `${baseRoot.toLowerCase()}${path.sep}`;
    if (full.toLowerCase() !== baseRoot.toLowerCase() && !full.toLowerCase().startsWith(prefix)) {
      throw new Error('非法 VDFS 路径');
    }
    return full;
  }

  async openFile(slot, conn, remoteFilePath, { cloudDeviceId = '', autoStart = true, accessTimeoutMs = 3000 } = {}) {
    const key = String(slot || 'phone').trim() || 'phone';
    let st = this._ensureSlot(key);
    if (!st.active && autoStart) {
      await this.start(key, conn, { cloudDeviceId });
      st = this._ensureSlot(key);
    }
    await this.registerModule().catch(() => '');
    const vdfsFullPath = this.buildVirtualFilePath(key, remoteFilePath);
    const timeoutMs = Math.max(200, Number(accessTimeoutMs) || 3000);
    await new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        reject(new Error(`VDFS 虚拟路径访问超时: ${vdfsFullPath}`));
      }, timeoutMs);
      fs.promises
        .access(vdfsFullPath, fs.constants.R_OK)
        .then(() => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        })
        .catch((err) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          reject(err);
        });
    });
    this._openPathFn(vdfsFullPath, { isDir: false });
    return {
      ok: true,
      mode: 'vdfs',
      path: vdfsFullPath,
      saveBackSupported: true,
    };
  }

  openMountFolder(slot = '') {
    const key = String(slot || '').trim();
    if (key && this.slots[key] && this.slots[key].mobileDeviceId && this._registeredModuleName) {
      const candidate = path.join(
        this.desPath,
        this._registeredModuleName,
        this.slots[key].mobileDeviceId,
        'storage',
        'emulated',
        '0'
      );
      try {
        if (fs.existsSync(candidate)) {
          this._openPathFn(candidate, { isDir: true });
          return candidate;
        }
      } catch (_) {}
    }
    const dir = this.getDesPath();
    this._openPathFn(dir, { isDir: true });
    return dir;
  }

  getStatus() {
    const slotsCopy = {};
    for (const [k, v] of Object.entries(this.slots)) {
      slotsCopy[k] = { ...v };
    }
    return {
      available: Boolean(this.clientExePath),
      clientExePath: this.clientExePath,
      serverExePath: this.serverExePath,
      mountPath: this.desPath,
      registeredModuleName: this._registeredModuleName,
      driver: {
        checked: this._driverStatus.checked,
        installed: this._driverStatus.installed,
        running: this._driverStatus.running,
        message: this._driverStatus.message,
      },
      clientConnected: Boolean(this._clientPeer && this._clientPeer.open),
      serverConnected: Boolean(this._serverPeer && this._serverPeer.open),
      running: Boolean(this._clientProc || (this._clientPeer && this._clientPeer.open)),
      serverStartupParams: this._serverStartupParams,
      slots: slotsCopy,
    };
  }
}

module.exports = {
  VdfsManager,
  VDFS_CLIENT_HASH_ID,
  VDFS_SERVER_HASH_ID,
  DEFAULT_VDFS_CLIENT_PORT,
  DEFAULT_VDFS_SERVER_PORT,
};
