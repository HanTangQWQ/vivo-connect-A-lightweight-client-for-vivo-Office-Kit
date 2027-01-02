'use strict';

const EventEmitter = require('events');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { resolveOfficialPcDeviceId, getLocalIpv4s } = require('./vivo-connector');

const HASH_ID = 'keyboardMouseCoordination';
const RELAY_PC_PORT = 8904;
const RELAY_MOBILE_PORT = 8903;

const DEVICE_TYPES = {
  PHONE: 32,
  PC: 64,
  PAD: 256,
};

const DIALOG_TYPES = {
  SWITCH_OFF: 'dailog_mobiled_device_keymousecooperation_switch_off',
  VIVO_SCREEN_CONFLICT: 'dailog_vivo_screen_biz_conflict',
  EXT_SCREEN_CONFLICT: 'dailog_ext_screen_biz_conflict',
  NEED_CLOSE_OTHER: 'dailog_mobile_device_need_close_other_keymousecooperation',
  SYNC_THREE_DEVICES: 'dailog_phone_pad_pc_sync_keymousecooperation',
  CONNECT_SERVER_OFF: 'dialog_mobile_device_connect_device_server_switch_off',
};

const MSG_PREFIX = {
  RPC: 'command:',
  MSG: 'msg:',
  RECEIPT: 'receipt:',
  HEARTBEAT: 'heartbeat:',
  CLOSE: 'close:',
};

const ALNUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function createRandomStr(len = 16) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += ALNUM[bytes[i] % ALNUM.length];
  }
  return out;
}

function createGuid() {
  return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

function maskHostName(name = '') {
  const s = String(name || '');
  if (s.length > 6) {
    return `${s.slice(0, 3)}****${s.slice(-3)}`;
  }
  return s;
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

function isPadDevice(slot, conn) {
  const d = (conn && conn.deviceInfo) || {};
  const dtype = String(d.deviceType || (conn && conn.deviceType) || '').toLowerCase();
  if (dtype === 'pad' || dtype === 'tablet') return true;
  if (/^(DPD|IPA)/i.test(String(d.product || ''))) return true;
  return /^pad/i.test(String(slot || ''));
}

/**
 * Manages vivorelay.exe process lifecycle, 9199 WebSocket IPC, and 10380 SHADOW_LIKE protocol
 * for vivo Keyboard-Mouse Coordination (键鼠协同).
 */
class KeyMouseManager extends EventEmitter {
  constructor({
    connectors = {},
    callbackServer = null,
    vivoesBridge = null,
    clipboardSync = null,
    accountManager = null,
    vdfsManager = null,
    exePath = '',
    configPath = '',
    sessionKey = '',
    sessionIv = '',
    getPrimaryScreenSize = null,
    isMirrorRunning = null,
    stopMirrorForSlot = null,
    stopExtScreenForSlot = null,
    onLog = () => {},
    onStateChange = () => {},
  } = {}) {
    super();
    this.connectors = connectors;
    this.callbackServer = callbackServer;
    this.vivoesBridge = vivoesBridge;
    this.clipboardSync = clipboardSync;
    this.accountManager = accountManager;
    this.vdfsManager = vdfsManager;
    this._sessionKey = sessionKey ? String(sessionKey) : '';
    this._sessionIv = sessionIv ? String(sessionIv) : '';
    this._customExePath = Boolean(exePath);
    this.exePath = exePath || KeyMouseManager.resolveExePath();
    this.configPath = configPath || KeyMouseManager.defaultConfigPath();
    this.getPrimaryScreenSize =
      typeof getPrimaryScreenSize === 'function' ? getPrimaryScreenSize : () => ({ width: 1920, height: 1080 });
    this.isMirrorRunning = typeof isMirrorRunning === 'function' ? isMirrorRunning : () => false;
    this.stopMirrorForSlot = typeof stopMirrorForSlot === 'function' ? stopMirrorForSlot : () => {};
    this.stopExtScreenForSlot = typeof stopExtScreenForSlot === 'function' ? stopExtScreenForSlot : () => {};
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this.onStateChange = typeof onStateChange === 'function' ? onStateChange : () => {};

    this._wsPeer = null;
    this._child = null;
    this._launchedByService = false;
    this._startingPromise = null;
    this._wsWaiters = [];
    this._pendingRpcs = new Map();
    this._shadowWaiters = new Map();
    this._bizWaiters = new Map();
    this._initData = null;
    this._posConfirmTimer = null;

    this.slots = {};
    this.positions = [];
    this._loadPositions();

    this._onWsConnect = (peer) => this._handleWsConnect(peer);
    if (this.callbackServer && typeof this.callbackServer.on === 'function') {
      this.callbackServer.on('ws-connect', this._onWsConnect);
    }
  }

  static resolveExePath() {
    if (process.env.VIVO_RELAY_PATH && fs.existsSync(process.env.VIVO_RELAY_PATH)) {
      return process.env.VIVO_RELAY_PATH;
    }
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'vivorelay', 'vivorelay.exe') : '',
      path.resolve(__dirname, '..', 'vendor', 'vivorelay', 'vivorelay.exe'),
      'E:\\vivo\\pcsuite\\vivorelay\\vivorelay.exe',
      'C:\\Program Files\\vivo\\pcsuite\\vivorelay\\vivorelay.exe',
      'C:\\Program Files (x86)\\vivo\\pcsuite\\vivorelay\\vivorelay.exe',
      path.resolve(__dirname, '..', '..', 'pcsuite', 'vivorelay', 'vivorelay.exe'),
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return '';
  }

  setVdfsManager(vdfsManager) {
    this.vdfsManager = vdfsManager || null;
  }

  static defaultConfigPath() {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'vivo-connect', 'keymouse-positions.json');
  }

  _log(level, message) {
    this.onLog(level, `[KEYMOUSE] ${message}`);
  }

  _emitState() {
    const snap = this.getStatus();
    this.emit('status', snap);
    this.onStateChange(snap);
  }

  _ensureSlotState(slot) {
    const key = String(slot || '').trim() || 'phone';
    if (!this.slots[key]) {
      this.slots[key] = {
        active: false,
        opening: false,
        supported: true,
        superClipboardActive: false,
        superClipboardSupported: true,
        shadowReady: false,
        relayConnected: false,
        bizAppConnected: false,
        appMobileDeviceId: '',
        pendingDialog: null,
      };
    }
    return this.slots[key];
  }

  _getAccountInfo() {
    if (!this.accountManager) return {};
    if (typeof this.accountManager.getPublicAccount === 'function') {
      return this.accountManager.getPublicAccount() || {};
    }
    if (typeof this.accountManager.getPublicState === 'function') {
      return this.accountManager.getPublicState() || {};
    }
    return {};
  }

  _ensureInitData() {
    const acct = this._getAccountInfo();
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const vdfsPath = path.join(appData, 'pcsuite', 'VDFS');
    try {
      fs.mkdirSync(vdfsPath, { recursive: true });
    } catch (_) {
      // best-effort directory creation
    }
    if (!this._initData) {
      this._initData = {
        key: this._sessionKey || createRandomStr(32),
        iv: this._sessionIv || createRandomStr(16),
        pcDeviceId: resolveOfficialPcDeviceId().slice(0, 6),
        deviceName: os.hostname() || 'PC',
        nickName: acct.nickName || '',
        vdfsPath,
      };
    } else {
      if (acct.nickName) this._initData.nickName = acct.nickName;
      if (!this._initData.vdfsPath) this._initData.vdfsPath = vdfsPath;
    }
    return { ...this._initData };
  }

  _loadPositions() {
    try {
      if (this.configPath && fs.existsSync(this.configPath)) {
        const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
        if (Array.isArray(raw)) {
          this.positions = raw;
          return;
        }
      }
    } catch (_) {
      // ignore corrupted config
    }
    this.positions = [];
  }

  _savePositions(list) {
    try {
      if (!this.configPath) return;
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify(list, null, 2), 'utf8');
    } catch (_) {
      // best-effort persistence
    }
  }

  _findSlotByMobileId(mobileDeviceId) {
    const target = String(mobileDeviceId || '').trim();
    if (!target) return '';
    for (const [slot, st] of Object.entries(this.slots)) {
      if (st && st.appMobileDeviceId === target) return slot;
    }
    for (const [slot, conn] of Object.entries(this.connectors || {})) {
      const d = (conn && conn.deviceInfo) || {};
      if (
        (conn && conn.connectedDeviceId === target) ||
        d.phoneBleId === target ||
        d.mobileDeviceId === target
      ) {
        return slot;
      }
    }
    return '';
  }

  _sendRaw(text) {
    if (!this._wsPeer || !this._wsPeer.open) return false;
    return this._wsPeer.sendText(text);
  }

  _sendMsg(name, payload, deviceId = '') {
    const payloadStr = typeof payload === 'string' ? payload : JSON.stringify(payload || {});
    const packet = {
      deviceId: deviceId || '',
      name,
      msgId: createGuid(),
      payload: payloadStr,
    };
    return this._sendRaw(`${MSG_PREFIX.MSG}${JSON.stringify(packet)}`);
  }

  _sendReceipt(msgId, payloadObj) {
    const packet = {
      msgId,
      payload: typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj),
    };
    return this._sendRaw(`${MSG_PREFIX.RECEIPT}${JSON.stringify(packet)}`);
  }

  _invokeRpc(name, payload, timeoutMs = 4000, deviceId = '') {
    if (!this._wsPeer || !this._wsPeer.open) {
      return Promise.reject(new Error('vivorelay IPC 未连接'));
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
        reject(new Error(`vivorelay RPC ${name} 超时 (${timeoutMs}ms)`));
      }, timeoutMs);
      this._pendingRpcs.set(msgId, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      const ok = this._sendRaw(`${MSG_PREFIX.RPC}${JSON.stringify(packet)}`);
      if (!ok) {
        clearTimeout(timer);
        this._pendingRpcs.delete(msgId);
        reject(new Error(`vivorelay RPC ${name} 发送失败`));
      }
    });
  }

  _handleWsConnect(peer) {
    if (!peer) return;
    const pathname = String(peer.pathname || '').toLowerCase();
    const hashId = String(peer.hashId || '');
    if (pathname !== '/keyboardmousecoordination' && hashId !== HASH_ID) {
      return;
    }

    if (this._wsPeer && this._wsPeer !== peer) {
      try {
        this._wsPeer.removeAllListeners();
        this._wsPeer.close(1000);
      } catch (_) {
        // ignore
      }
    }

    this._wsPeer = peer;
    this._log('info', 'vivorelay 9199 WebSocket IPC 已建立');

    peer.on('message', (msg) => this._handleWsMessage(msg));
    peer.on('close', () => {
      if (this._wsPeer !== peer) return;
      this._wsPeer = null;
      this._onRelayDisconnected();
    });
    peer.on('error', (err) => {
      this._log('warn', `vivorelay WebSocket 异常: ${err.message}`);
    });

    this._sendMsg('on_startup_paraments', this._ensureInitData());

    while (this._wsWaiters.length > 0) {
      const waiter = this._wsWaiters.shift();
      if (waiter) waiter.resolve(peer);
    }
    this._emitState();
  }

  _onRelayDisconnected() {
    this._log('info', 'vivorelay IPC 已断开，清理键鼠协同会话状态');
    for (const [, waiter] of this._pendingRpcs.entries()) {
      waiter.reject(new Error('vivorelay IPC 已断开'));
    }
    this._pendingRpcs.clear();
    for (const [, waiter] of this._bizWaiters.entries()) {
      waiter.reject(new Error('vivorelay 已退出'));
    }
    this._bizWaiters.clear();

    for (const [slot, st] of Object.entries(this.slots)) {
      st.active = false;
      st.opening = false;
      st.superClipboardActive = false;
      st.shadowReady = false;
      st.relayConnected = false;
      st.bizAppConnected = false;
      st.pendingDialog = null;
      if (this.clipboardSync && typeof this.clipboardSync.setRelayConnected === 'function') {
        this.clipboardSync.setRelayConnected(slot, false);
      }
    }
    this._emitState();
  }

  _handleWsMessage(rawText) {
    if (typeof rawText !== 'string') return;

    if (rawText.startsWith(MSG_PREFIX.HEARTBEAT)) {
      const data = safeJsonParse(rawText.slice(MSG_PREFIX.HEARTBEAT.length)) || {};
      if (data.msgId) {
        this._sendRaw(`${MSG_PREFIX.RECEIPT}${JSON.stringify({ msgId: data.msgId })}`);
      }
      return;
    }

    if (rawText.startsWith(MSG_PREFIX.CLOSE)) {
      const data = safeJsonParse(rawText.slice(MSG_PREFIX.CLOSE.length)) || {};
      if (data.msgId) {
        this._sendRaw(`${MSG_PREFIX.RECEIPT}${JSON.stringify({ msgId: data.msgId })}`);
      }
      return;
    }

    if (rawText.startsWith(MSG_PREFIX.RECEIPT)) {
      const pkt = safeJsonParse(rawText.slice(MSG_PREFIX.RECEIPT.length)) || {};
      if (!pkt.msgId) return;
      const pending = this._pendingRpcs.get(pkt.msgId);
      if (!pending) return;
      this._pendingRpcs.delete(pkt.msgId);
      const inner = safeJsonParse(pkt.payload);
      if (inner && typeof inner === 'object' && 'errCode' in inner) {
        if (Number(inner.errCode) === 0) {
          pending.resolve(inner.data);
        } else {
          pending.reject(new Error(inner.error || `RPC error ${inner.errCode}`));
        }
      } else {
        pending.resolve(inner !== null ? inner : pkt.payload);
      }
      return;
    }

    if (rawText.startsWith(MSG_PREFIX.RPC)) {
      const pkt = safeJsonParse(rawText.slice(MSG_PREFIX.RPC.length)) || {};
      if (!pkt.msgId || !pkt.name) return;
      this._handleIncomingRpc(pkt);
      return;
    }

    if (rawText.startsWith(MSG_PREFIX.MSG)) {
      const pkt = safeJsonParse(rawText.slice(MSG_PREFIX.MSG.length)) || {};
      if (!pkt.name) return;
      this._handleIncomingEvent(pkt.name, pkt.payload);
    }
  }

  _handleIncomingRpc(pkt) {
    const { msgId, name, payload } = pkt;
    const parsed = safeJsonParse(payload) || {};
    let data = '';

    if (name === 'getPcState') {
      const targetSlot = this._findSlotByMobileId(parsed.mobileDeviceId) || 'phone';
      const conn = this.connectors && this.connectors[targetSlot];
      const pad = isPadDevice(targetSlot, conn);
      const clipStatus = this.clipboardSync && typeof this.clipboardSync.getStatus === 'function'
        ? this.clipboardSync.getStatus()
        : null;
      const clipSlots = (clipStatus && clipStatus.slots) || {};
      const clipEnabled = Boolean(clipSlots[targetSlot] && clipSlots[targetSlot].enabled);
      const initData = this._ensureInitData();
      data = {
        clipboardSwitchEnable: Boolean(clipEnabled),
        pc_current_biz_info: {
          vivoScreen: {
            isRunning: !pad && Boolean(this.isMirrorRunning(targetSlot)),
          },
        },
        pcInfo: {
          ...initData,
        },
      };
    } else if (name === 'on_get_vdfs_function_path') {
      data = this._ensureInitData().vdfsPath || '';
    } else if (name === 'buryPoint' || name === 'fileTransferRecord') {
      data = true;
    }

    this._sendReceipt(msgId, {
      error: '',
      errCode: 0,
      data,
    });
  }

  _handleIncomingEvent(name, rawPayload) {
    const parsed = safeJsonParse(rawPayload);

    if (name === 'bizActionResult') {
      if (!parsed || typeof parsed !== 'object') return;
      const mobileId = String(parsed.mobileDeviceId || '').trim();
      const slot = this._findSlotByMobileId(mobileId);
      const inService = Boolean(parsed.keyMouseCooperationInService);
      if (slot) {
        const st = this._ensureSlotState(slot);
        st.active = inService;
        st.opening = false;
        if (inService) {
          st.pendingDialog = null;
          this._ensureActiveDevicesInPositions();
        }
      }
      const waiterKey = slot || mobileId;
      const waiter = this._bizWaiters.get(waiterKey) || this._bizWaiters.get(mobileId);
      if (waiter) {
        this._bizWaiters.delete(waiterKey);
        this._bizWaiters.delete(mobileId);
        waiter.resolve(parsed);
      }
      this._emitState();
      return;
    }

    if (name === 'on_state_changed') {
      if (!parsed || typeof parsed !== 'object') return;
      const mobileId = String(parsed.mobileDeviceId || '').trim();
      const slot = this._findSlotByMobileId(mobileId);
      const inService = Boolean(parsed.keyMouseCooperation && parsed.keyMouseCooperation.inService);
      if (slot) {
        const st = this._ensureSlotState(slot);
        st.active = inService;
        st.opening = false;
        if (inService) {
          st.pendingDialog = null;
        }
        this._ensureActiveDevicesInPositions({ syncToRelay: true });
        this._log('info', `${slot} 键鼠协同状态变更: ${inService ? '已开启' : '已关闭'}`);
      }
      this._emitState();
      return;
    }

    if (name === 'on_position_info_changed') {
      if (Array.isArray(parsed)) {
        this.positions = parsed;
        this._savePositions(parsed);
        this.emit('positions', parsed);
        this._emitState();
      }
      return;
    }

    if (name === 'on_relay_connect_status') {
      if (!parsed || typeof parsed !== 'object') return;
      const isConnected = Boolean(parsed.isConnected);
      const mobileId = String(parsed.mobileDeviceId || '').trim();
      const slot = this._findSlotByMobileId(mobileId);
      if (slot) {
        const st = this._ensureSlotState(slot);
        st.relayConnected = isConnected;
        if (!isConnected) {
          st.superClipboardActive = false;
          if (!st.active) {
            st.shadowReady = false;
          }
        }
        if (this.clipboardSync && typeof this.clipboardSync.setRelayConnected === 'function') {
          this.clipboardSync.setRelayConnected(slot, isConnected);
        }
        if (isConnected) {
          const conn = this.connectors && this.connectors[slot];
          if (conn && conn.status === 'connected') {
            try {
              conn.sendWsMessage('RELAY_CONNECT_STATUS:1');
            } catch (_) {
              // ignore
            }
          }
          if (st.active) {
            this._broadcastPositionsToRelay();
          }
        }
        this._log('info', `${slot} 键鼠底层数据通道: ${isConnected ? '已连接 (8904)' : '已断开'}`);
      }
      this._emitState();
      return;
    }

    if (name === 'on_clipboard_event') {
      if (!parsed || typeof parsed !== 'object') return;
      if (parsed.type === 'text' && parsed.value) {
        const relaySlots = Object.keys(this.slots).filter((s) => (
          this.clipboardSync && typeof this.clipboardSync.isRelayConnected === 'function'
            ? this.clipboardSync.isRelayConnected(s)
            : Boolean(this.slots[s] && this.slots[s].relayConnected)
        ));
        if (this.clipboardSync && typeof this.clipboardSync.forwardExternalClipboardText === 'function') {
          this.clipboardSync.forwardExternalClipboardText(String(parsed.value), relaySlots);
        }
      }
      return;
    }

    if (name === 'on_phone_biz_app_connected') {
      const mobileId = String((parsed && parsed.mobileDeviceInfo && parsed.mobileDeviceInfo.mobileDeviceId) || '').trim();
      const slot = this._findSlotByMobileId(mobileId);
      if (slot) {
        this._ensureSlotState(slot).bizAppConnected = true;
        this._emitState();
      }
      return;
    }

    if (name === 'on_phone_biz_app_disconnected') {
      const mobileId = String((parsed && parsed.mobileDeviceInfo && parsed.mobileDeviceInfo.mobileDeviceId) || '').trim();
      const slot = this._findSlotByMobileId(mobileId);
      if (slot) {
        this._ensureSlotState(slot).bizAppConnected = false;
        this._emitState();
      }
    }
  }

  async ensureProcessStarted({ ipcPort = 9199 } = {}) {
    if (this._wsPeer && this._wsPeer.open) {
      return this._wsPeer;
    }
    if (this._startingPromise) {
      return this._startingPromise;
    }

    this._startingPromise = (async () => {
      if (this._wsPeer && this._wsPeer.open) return this._wsPeer;

      if (!this.exePath || !fs.existsSync(this.exePath)) {
        throw new Error('未找到键鼠协同组件 vivorelay.exe');
      }

      const logDir = path.join(os.tmpdir(), 'vivo-connect-logs', 'vivorelay').replace(/\\/g, '/');
      fs.mkdirSync(logDir, { recursive: true });

      const urlPath = `/keyboardMouseCoordination?hashId=${HASH_ID}`;
      const args = ['--url', urlPath, '--port', String(ipcPort), '--log', logDir];
      const cmdLine = `"${this.exePath}" --url "${urlPath}" --port ${ipcPort} --log "${logDir}"`;

      const wsReadyPromise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = this._wsWaiters.indexOf(entry);
          if (idx >= 0) this._wsWaiters.splice(idx, 1);
          reject(new Error('等待 vivorelay WebSocket IPC 连接超时 (12s)'));
        }, 12000);
        const entry = {
          resolve: (peer) => {
            clearTimeout(timer);
            resolve(peer);
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          },
        };
        this._wsWaiters.push(entry);
      });

      let startedViaService = false;
      if (!this._customExePath && this.vivoesBridge && typeof this.vivoesBridge.startVivoRelay === 'function') {
        try {
          this._log('info', `正在通过 vivoesService 启动 ${path.basename(this.exePath)} (IPC=${ipcPort})...`);
          await this.vivoesBridge.startVivoRelay(cmdLine, 10000);
          this._launchedByService = true;
          startedViaService = true;
        } catch (err) {
          this._log('warn', `vivoesService 启动 vivorelay 失败 (${err.message})，改用本地进程启动`);
        }
      }

      if (!startedViaService) {
        if (this._child && !this._child.killed) {
          try {
            this._child.kill();
          } catch (_) {
            // ignore
          }
          this._child = null;
        }
        this._log('info', `正在启动键鼠协同进程: ${path.basename(this.exePath)} (IPC=${ipcPort})`);
        const child = spawn(this.exePath, args, {
          cwd: path.dirname(this.exePath),
          stdio: 'ignore',
          windowsHide: true,
        });
        this._child = child;
        this._launchedByService = false;
        child.once('exit', (code) => {
          if (this._child === child) this._child = null;
          this._log('info', `vivorelay 进程已退出 (code=${code})`);
          while (this._wsWaiters.length > 0) {
            const w = this._wsWaiters.shift();
            if (w) w.reject(new Error(`vivorelay 启动后立即退出 (code=${code})`));
          }
          this._emitState();
        });
        child.once('error', (err) => {
          if (this._child === child) this._child = null;
          this._log('error', `vivorelay 进程异常: ${err.message}`);
          while (this._wsWaiters.length > 0) {
            const w = this._wsWaiters.shift();
            if (w) w.reject(err);
          }
          this._emitState();
        });
      }

      return wsReadyPromise;
    })();

    try {
      return await this._startingPromise;
    } finally {
      this._startingPromise = null;
    }
  }

  _resolvePcIpForConnector(conn) {
    if (!conn) return '127.0.0.1';
    if (conn.mode === 'usb' || conn.ip === '127.0.0.1') {
      return '127.0.0.1';
    }
    const rawLocal = conn.ws && conn.ws.socket && conn.ws.socket.localAddress;
    if (rawLocal) {
      const cleaned = String(rawLocal).replace(/^::ffff:/i, '').trim();
      if (cleaned && cleaned !== '::1') return cleaned;
    }
    const candidates = getLocalIpv4s();
    const targetParts = String(conn.ip || '').split('.');
    if (targetParts.length === 4) {
      const same24 = candidates.find((ip) => ip.split('.').slice(0, 3).join('.') === targetParts.slice(0, 3).join('.'));
      if (same24) return same24;
      const same16 = candidates.find((ip) => ip.split('.').slice(0, 2).join('.') === targetParts.slice(0, 2).join('.'));
      if (same16) return same16;
    }
    return candidates[0] || '127.0.0.1';
  }

  _mapConnectType(mode) {
    const m = String(mode || '').toLowerCase();
    if (m === 'usb') return 'USB';
    if (m === 'es-ble' || m === 'es-preconnect') return 'BLE';
    if (m === 'scan' || m === 'qr') return 'SCAN';
    return 'WLAN';
  }

  sendShadowStartup(slot, conn) {
    if (!conn || conn.status !== 'connected') return false;
    const initData = this._ensureInitData();
    const acct = this._getAccountInfo();
    const clipStatus = this.clipboardSync && typeof this.clipboardSync.getStatus === 'function'
      ? this.clipboardSync.getStatus()
      : null;
    const clipSlots = (clipStatus && clipStatus.slots) || {};
    const clipEnabled = slot
      ? Boolean(clipSlots[slot] && clipSlots[slot].enabled)
      : Object.values(clipSlots).some((s) => Boolean(s && s.enabled));

    const payload = {
      type: 'startup',
      data: {
        version: 1,
        pcInfo: {
          ip: this._resolvePcIpForConnector(conn),
          pcDeviceId: initData.pcDeviceId,
          pcDeviceName: maskHostName(initData.deviceName) || 'PC',
          key: initData.key,
          iv: initData.iv,
          accountOpenId: acct.openId || '',
          accountName: acct.nickName || initData.nickName || '',
          connectType: this._mapConnectType(conn.mode),
        },
        appInfo: [
          { appName: 'anywhere_control', port: RELAY_PC_PORT, version: 100 },
          { appName: 'super_clipboard', switchEnable: clipEnabled, port: RELAY_PC_PORT, version: 100 },
          { appName: 'vivo_relay', version: 1 },
        ],
      },
    };
    this._log(
      'info',
      `向 ${slot} 下发 SHADOW_LIKE:startup (pcIp=${payload.data.pcInfo.ip}, account=${payload.data.pcInfo.accountOpenId ? 'ok' : 'empty'})`
    );
    return conn.sendWsMessage(`SHADOW_LIKE:${JSON.stringify(payload)}`);
  }

  _waitShadowReady(slot, timeoutMs = 12000) {
    return new Promise((resolve, reject) => {
      const existing = this._shadowWaiters.get(slot);
      if (existing) {
        existing.reject(new Error('已被新请求取代'));
        this._shadowWaiters.delete(slot);
      }
      const timer = setTimeout(() => {
        if (this._shadowWaiters.get(slot) === waiter) {
          this._shadowWaiters.delete(slot);
        }
        reject(new Error('等待设备 SHADOW_LIKE 握手就绪超时'));
      }, timeoutMs);
      const waiter = {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      this._shadowWaiters.set(slot, waiter);
    });
  }

  _waitBizActionResult(slot, mobileId, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const waiterKey = slot || mobileId;
      const timer = setTimeout(() => {
        this._bizWaiters.delete(waiterKey);
        if (mobileId) this._bizWaiters.delete(mobileId);
        const st = slot ? this.slots[slot] : null;
        if (!st || !st.relayConnected) {
          reject(new Error('等待键鼠协同通道握手超时：设备未连上本机 8904 端口（请确认两端登录同一 vivo 账号、重开设备端键鼠协同，或重启设备清理残留互联会话）'));
          return;
        }
        reject(new Error('等待键鼠协同开关结果超时'));
      }, timeoutMs);
      const waiter = {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      this._bizWaiters.set(waiterKey, waiter);
      if (mobileId) this._bizWaiters.set(mobileId, waiter);
    });
  }

  async handleDeviceMessage(slot, conn, rawMsg) {
    if (typeof rawMsg !== 'string' || !rawMsg.startsWith('SHADOW_LIKE:')) return false;
    const msgObj = safeJsonParse(rawMsg.slice('SHADOW_LIKE:'.length));
    if (!msgObj || msgObj.type !== 'startup') return true;

    const st = this._ensureSlotState(slot);
    const data = msgObj.data || {};
    const enabled = data.shadowLikeEnable === true || data.shadowLikeEnable === 'true';

    if (!enabled) {
      st.supported = false;
      st.shadowReady = false;
      st.active = false;
      this._log('warn', `${slot} 返回 shadowLikeEnable=false，设备未开启多设备协同或暂不支持`);
      const waiter = this._shadowWaiters.get(slot);
      if (waiter) {
        this._shadowWaiters.delete(slot);
        waiter.reject(new Error('设备端未开启或暂不支持键鼠协同 (shadowLikeEnable=false)'));
      }
      this._emitState();
      return true;
    }

    const dInfo = (conn && conn.deviceInfo) || {};
    const mInfo = data.mobileDeviceInfo || {};
    const appMobileDeviceId = String(
      mInfo.mobileDeviceId || dInfo.phoneBleId || dInfo.mobileDeviceId || (conn && conn.connectedDeviceId) || ''
    ).trim();
    st.appMobileDeviceId = appMobileDeviceId;

    const isUsb = String((conn && conn.mode) || '').toLowerCase() === 'usb';
    const basePort = Number((conn && conn.port) || 10380);
    const appInfo = (Array.isArray(data.appInfo) ? data.appInfo : []).map((item) => {
      const copy = { ...item };
      if (copy.appName === 'vdfs') {
        copy.port = isUsb ? basePort + 2 : copy.port;
      } else if (copy.appName === 'anywhere_control') {
        copy.port = isUsb ? basePort + 3 : copy.port;
        if (copy.isSupported === false) {
          st.supported = false;
        } else {
          st.supported = true;
        }
      } else if (copy.appName === 'super_clipboard') {
        copy.port = isUsb ? basePort + 3 : copy.port;
        st.superClipboardSupported = copy.isSupported !== false;
      }
      return copy;
    });

    const connectedOtherMobileDevice = [];
    for (const [otherSlot, otherConn] of Object.entries(this.connectors || {})) {
      if (otherSlot === slot || !otherConn || otherConn.status !== 'connected') continue;
      const otherSt = this.slots[otherSlot];
      const otherId =
        (otherSt && otherSt.appMobileDeviceId) ||
        (otherConn.deviceInfo && (otherConn.deviceInfo.phoneBleId || otherConn.deviceInfo.mobileDeviceId)) ||
        otherConn.connectedDeviceId ||
        '';
      if (!otherId) continue;
      connectedOtherMobileDevice.push({
        type: isPadDevice(otherSlot, otherConn) ? 'pad' : 'phone',
        mobileDeviceId: otherId,
        mobileDeviceName: (otherConn.deviceInfo && otherConn.deviceInfo.mobileDeviceName) || otherSlot,
        ip: this._resolvePcIpForConnector(otherConn),
      });
    }

    const otherSameTypePcIp =
      connectedOtherMobileDevice.length > 0 ? connectedOtherMobileDevice[0].ip : this._resolvePcIpForConnector(conn);
    const pad = isPadDevice(slot, conn);
    const mobileConnectedPayload = {
      mobileDeviceInfo: {
        ...mInfo,
        mobileDeviceId: appMobileDeviceId,
        ip: otherSameTypePcIp || '127.0.0.1',
        mobileDeviceIp: isUsb ? '127.0.0.1' : (conn && conn.ip) || '127.0.0.1',
      },
      pc_current_biz_info: {
        vivoScreen: {
          isRunning: !pad && Boolean(this.isMirrorRunning(slot)),
        },
      },
      connectedOtherMobileDevice,
      appInfo,
    };

    let relayReady = false;
    if (this._wsPeer && this._wsPeer.open) {
      try {
        await this._invokeRpc('on_mobile_device_connected', mobileConnectedPayload, 5000, appMobileDeviceId);
        relayReady = true;
      } catch (err) {
        this._log('warn', `vivorelay on_mobile_device_connected 返回异常: ${err.message}`);
      }
    }

    let vdfsReady = { vdfsClient: false, vdfsServer: false };
    if (this.vdfsManager && typeof this.vdfsManager.onShadowStartup === 'function') {
      try {
        const res = await this.vdfsManager.onShadowStartup(slot, conn, mobileConnectedPayload);
        if (res && typeof res === 'object') {
          vdfsReady = {
            vdfsClient: Boolean(res.vdfsClient),
            vdfsServer: Boolean(res.vdfsServer),
          };
        }
      } catch (err) {
        this._log('warn', `VDFS SHADOW_LIKE 同步异常: ${err.message}`);
      }
    }

    if (conn && conn.status === 'connected') {
      conn.sendWsMessage(
        `SHADOW_LIKE:${JSON.stringify({
          type: 'ready',
          data: {
            state: {
              relay: relayReady,
              vdfsServer: vdfsReady.vdfsServer,
              vdfsClient: vdfsReady.vdfsClient,
            },
          },
        })}`
      );
    }

    st.shadowReady = true;
    const waiter = this._shadowWaiters.get(slot);
    if (waiter) {
      this._shadowWaiters.delete(slot);
      waiter.resolve(true);
    }
    this._emitState();
    return true;
  }

  onConnectorDisconnected(slot) {
    const st = this.slots[slot];
    if (!st) return;
    if (st.appMobileDeviceId && this._wsPeer && this._wsPeer.open) {
      this._sendMsg('on_mobile_device_disconnected', { mobileDeviceId: st.appMobileDeviceId }, st.appMobileDeviceId);
    }
    const waiter = this._shadowWaiters.get(slot);
    if (waiter) {
      this._shadowWaiters.delete(slot);
      waiter.reject(new Error('设备已断开连接'));
    }
    const bizWaiter = this._bizWaiters.get(slot);
    if (bizWaiter) {
      this._bizWaiters.delete(slot);
      bizWaiter.reject(new Error('设备已断开连接'));
    }

    st.active = false;
    st.opening = false;
    st.superClipboardActive = false;
    st.shadowReady = false;
    st.relayConnected = false;
    st.bizAppConnected = false;
    st.appMobileDeviceId = '';
    st.pendingDialog = null;

    if (this.clipboardSync && typeof this.clipboardSync.setRelayConnected === 'function') {
      this.clipboardSync.setRelayConnected(slot, false);
    }
    this._ensureActiveDevicesInPositions({ syncToRelay: true });
    this._emitState();
  }

  _buildDialogMetadata(showWindow, slot, conn) {
    const code = String(showWindow || '').trim();
    const pad = isPadDevice(slot, conn);
    const label = pad ? '平板' : '手机';
    const otherLabel = pad ? '手机' : '平板';

    switch (code) {
      case DIALOG_TYPES.SWITCH_OFF:
        return {
          dialogName: code,
          title: `请在${label}上开启键鼠协同`,
          desc: `请在${label}的「设置 > 更多连接 / 连接中心 > 跨设备使用 > 键鼠协同」中开启开关后再试。`,
          confirmText: '我知道了',
          confirmMsg: 'iknow',
          subBtnText: '',
          subBtnMsg: '',
          cancelText: '',
          cancelMsg: '',
          isInfoOnly: true,
        };
      case DIALOG_TYPES.CONNECT_SERVER_OFF:
        return {
          dialogName: code,
          title: `${label}连接服务未开启`,
          desc: `请在${label}上开启「多设备互联 / 连接中心」服务开关后再试。`,
          confirmText: '我知道了',
          confirmMsg: 'iknow',
          subBtnText: '',
          subBtnMsg: '',
          cancelText: '',
          cancelMsg: '',
          isInfoOnly: true,
        };
      case DIALOG_TYPES.VIVO_SCREEN_CONFLICT:
        return {
          dialogName: code,
          title: '开启键鼠协同',
          desc: `开启键鼠协同将会关闭当前${label}的投屏，是否继续？`,
          confirmText: '开启键鼠协同',
          confirmMsg: 'startupKeymouseCooperation',
          subBtnText: '',
          subBtnMsg: '',
          cancelText: '取消',
          cancelMsg: 'cancel',
          isInfoOnly: false,
        };
      case DIALOG_TYPES.EXT_SCREEN_CONFLICT:
        return {
          dialogName: code,
          title: '开启键鼠协同',
          desc: `开启键鼠协同将会关闭当前${label}的屏幕扩展，是否继续？`,
          confirmText: '开启键鼠协同',
          confirmMsg: 'startupKeymouseCooperation',
          subBtnText: '',
          subBtnMsg: '',
          cancelText: '取消',
          cancelMsg: 'cancel',
          isInfoOnly: false,
        };
      case DIALOG_TYPES.NEED_CLOSE_OTHER:
        return {
          dialogName: code,
          title: '开启键鼠协同',
          desc: `开启键鼠协同将会断开该${label}与其他设备的键鼠协同，是否继续？`,
          confirmText: '开启键鼠协同',
          confirmMsg: 'startupKeymouseCooperation',
          subBtnText: '',
          subBtnMsg: '',
          cancelText: '取消',
          cancelMsg: 'cancel',
          isInfoOnly: false,
        };
      case DIALOG_TYPES.SYNC_THREE_DEVICES:
        return {
          dialogName: code,
          title: '三端键鼠协同提示',
          desc: `该${label}已与${otherLabel}建立键鼠协同，是否同步连接${otherLabel}进行三端键鼠协同？`,
          confirmText: `连接${otherLabel}`,
          confirmMsg: 'connect_third_device',
          subBtnText: `仅与${label}协同`,
          subBtnMsg: 'only_current_device',
          cancelText: '取消',
          cancelMsg: 'cancel',
          isInfoOnly: false,
        };
      default:
        return {
          dialogName: code || 'unknown',
          title: '无法开启键鼠协同',
          desc: code ? `设备返回协同提示 (${code})，请检查设备端多设备互联与键鼠协同开关。` : '设备未开启键鼠协同，请重试。',
          confirmText: '我知道了',
          confirmMsg: 'iknow',
          subBtnText: '',
          subBtnMsg: '',
          cancelText: '',
          cancelMsg: '',
          isInfoOnly: true,
        };
    }
  }

  _resolveNodeDescriptor(key) {
    const clean = String(key || '').trim();
    const initData = this._ensureInitData();
    const screenSize = this.getPrimaryScreenSize() || { width: 1920, height: 1080 };
    if (clean === 'pc' || clean === initData.pcDeviceId || clean === String(DEVICE_TYPES.PC)) {
      return {
        key: 'pc',
        deviceId: initData.pcDeviceId,
        deviceName: initData.deviceName || 'PC',
        deviceType: DEVICE_TYPES.PC,
        screenWidth: Number(screenSize.width) || 1920,
        screenHeight: Number(screenSize.height) || 1080,
      };
    }

    // Match by slot first, then by appMobileDeviceId
    let matchedSlot = this.connectors && this.connectors[clean] ? clean : this._findSlotByMobileId(clean);
    if (!matchedSlot && (clean === 'phone' || clean === 'pad')) {
      matchedSlot = clean;
    }
    const conn = (matchedSlot && this.connectors && this.connectors[matchedSlot]) || null;
    const st = (matchedSlot && this.slots[matchedSlot]) || null;
    const d = (conn && conn.deviceInfo) || {};
    const pad = isPadDevice(matchedSlot || clean, conn);
    const devId =
      (st && st.appMobileDeviceId) ||
      d.phoneBleId ||
      d.mobileDeviceId ||
      (conn && conn.connectedDeviceId) ||
      clean;
    return {
      key: matchedSlot || clean,
      deviceId: devId,
      deviceName: d.mobileDeviceName || (pad ? '平板' : '手机'),
      deviceType: pad ? DEVICE_TYPES.PAD : DEVICE_TYPES.PHONE,
      screenWidth: Number(d.screenWidth) || Number(screenSize.width) || 1920,
      screenHeight: Number(d.screenHeight) || Number(screenSize.height) || 1080,
    };
  }

  _broadcastPositionsToRelay() {
    if (!this._wsPeer || !this._wsPeer.open) return false;
    if (!Array.isArray(this.positions) || this.positions.length === 0) return false;
    const now = Date.now();
    this.positions = this.positions.map((item) => ({
      ...item,
      locationSetTime: now,
    }));
    const ok = this._sendMsg('on_position_info_changed', this.positions);
    if (ok) {
      this._log('info', `已向 vivorelay 同步屏幕排列: ${this.positions.map((n) => n.deviceName).join(' -> ')}`);
    }
    return ok;
  }

  _schedulePositionConfirmBroadcast() {
    if (this._posConfirmTimer) {
      clearTimeout(this._posConfirmTimer);
      this._posConfirmTimer = null;
    }
    this._posConfirmTimer = setTimeout(() => {
      this._posConfirmTimer = null;
      const hasActive = Object.entries(this.slots).some(
        ([s, st]) => Boolean(st && st.active && this.connectors[s] && this.connectors[s].status === 'connected')
      );
      if (hasActive && this._wsPeer && this._wsPeer.open) {
        this._broadcastPositionsToRelay();
      }
    }, 500);
    if (typeof this._posConfirmTimer.unref === 'function') {
      this._posConfirmTimer.unref();
    }
  }

  _ensureActiveDevicesInPositions({ syncToRelay = true } = {}) {
    const activeSlots = Object.entries(this.slots)
      .filter(([s, st]) => Boolean(st && st.active && this.connectors[s] && this.connectors[s].status === 'connected'))
      .map(([s]) => s);

    const existingOrder = [];
    for (const item of this.positions) {
      if (item.deviceType === DEVICE_TYPES.PC) {
        existingOrder.push('pc');
      } else {
        const s = this._findSlotByMobileId(item.deviceId);
        if (s && activeSlots.includes(s)) existingOrder.push(s);
      }
    }
    if (!existingOrder.includes('pc')) existingOrder.unshift('pc');
    for (const s of activeSlots) {
      if (!existingOrder.includes(s)) existingOrder.push(s);
    }

    const now = Date.now();
    this.positions = existingOrder.map((key, idx) => {
      const desc = this._resolveNodeDescriptor(key);
      return {
        deviceId: desc.deviceId,
        deviceName: desc.deviceName,
        deviceType: desc.deviceType,
        screenWidth: desc.screenWidth,
        screenHeight: desc.screenHeight,
        x: idx,
        y: 0,
        typePosition: idx,
        isAwcEnable: true,
        isCursorFocus: false,
        isHorizontalScreen: false,
        isScreenOn: true,
        isUserSetLocation: true,
        locationSetTime: now,
      };
    });
    this._savePositions(this.positions);
    if (syncToRelay) {
      this._broadcastPositionsToRelay();
    }
  }

  updatePositions(orderedKeys = []) {
    if (!Array.isArray(orderedKeys) || orderedKeys.length === 0) {
      throw new Error('屏幕排列顺序不能为空');
    }
    const deduped = [];
    for (const k of orderedKeys) {
      const clean = String(k || '').trim();
      if (clean && !deduped.includes(clean)) deduped.push(clean);
    }
    if (!deduped.some((k) => this._resolveNodeDescriptor(k).deviceType === DEVICE_TYPES.PC)) {
      deduped.unshift('pc');
    }

    const now = Date.now();
    const list = deduped.map((k, idx) => {
      const desc = this._resolveNodeDescriptor(k);
      return {
        deviceId: desc.deviceId,
        deviceName: desc.deviceName,
        deviceType: desc.deviceType,
        screenWidth: desc.screenWidth,
        screenHeight: desc.screenHeight,
        x: idx,
        y: 0,
        typePosition: idx,
        isAwcEnable: true,
        isCursorFocus: false,
        isHorizontalScreen: false,
        isScreenOn: true,
        isUserSetLocation: true,
        locationSetTime: now,
      };
    });

    if (this._posConfirmTimer) {
      clearTimeout(this._posConfirmTimer);
      this._posConfirmTimer = null;
    }

    this.positions = list;
    this._savePositions(list);

    if (this._wsPeer && this._wsPeer.open) {
      this._sendMsg('on_position_info_changed', list);
    }
    this._log('info', `已更新键鼠协同屏幕排列: ${list.map((n) => n.deviceName).join(' -> ')}`);
    this._emitState();
    return this.getStatus();
  }

  async start(slot = 'phone', { ipcPort = 9199 } = {}) {
    const targetSlot = String(slot || '').trim() || 'phone';
    const conn = this.connectors && this.connectors[targetSlot];
    if (!conn || conn.status !== 'connected') {
      throw new Error('请先连接手机或平板后再开启键鼠协同');
    }

    const st = this._ensureSlotState(targetSlot);
    st.opening = true;
    st.pendingDialog = null;
    this._emitState();

    try {
      await this.ensureProcessStarted({ ipcPort });

      const shadowPromise = this._waitShadowReady(targetSlot, 12000);
      this.sendShadowStartup(targetSlot, conn);
      await shadowPromise;

      const mobileId = st.appMobileDeviceId;
      if (!mobileId) {
        throw new Error('设备未返回 appMobileDeviceId，无法开启键鼠协同');
      }

      const resultPromise = this._waitBizActionResult(targetSlot, mobileId, 15000);
      this._sendMsg('bizAction', { mobileDeviceId: mobileId, keyMouseCooperation: { action: 'open' } }, mobileId);
      const res = await resultPromise;

      const inService = Boolean(res && res.keyMouseCooperationInService);
      st.opening = false;
      st.active = inService;

      if (inService) {
        st.pendingDialog = null;
        this._ensureActiveDevicesInPositions({ syncToRelay: true });
        this._schedulePositionConfirmBroadcast();
        this._log('info', `${targetSlot} 键鼠协同已开启`);
        this._emitState();
        return { ok: true, active: true, status: this.getStatus() };
      }

      const dialog = this._buildDialogMetadata(res && res.showWindow, targetSlot, conn);
      st.pendingDialog = dialog;
      this._log('warn', `${targetSlot} 键鼠协同需要用户确认: ${dialog.dialogName}`);
      this._emitState();
      return {
        ok: false,
        active: false,
        showWindow: dialog.dialogName,
        dialog,
        status: this.getStatus(),
      };
    } catch (err) {
      st.opening = false;
      this._emitState();
      throw err;
    }
  }

  async setSuperClipboardEnabled(slot = 'phone', enabled = true, { ipcPort = 9199, forceHandshake = false } = {}) {
    const targetSlot = String(slot || '').trim() || 'phone';
    const next = Boolean(enabled);
    const conn = this.connectors && this.connectors[targetSlot];
    if (!conn || conn.status !== 'connected') {
      throw new Error('请先连接手机或平板后再切换超级剪贴板');
    }
    if (conn.mode === 'adb' || conn.mode === 'demo' || (conn.deviceInfo && conn.deviceInfo.isDemoDevice)) {
      throw new Error('当前连接模式不支持官方超级剪贴板 (8904)，将使用通用图文通道');
    }

    const st = this._ensureSlotState(targetSlot);
    if (!this._superClipOpSeq) this._superClipOpSeq = {};
    const opSeq = (this._superClipOpSeq[targetSlot] || 0) + 1;
    this._superClipOpSeq[targetSlot] = opSeq;
    const isStale = () => this._superClipOpSeq[targetSlot] !== opSeq;
    if (next) {
      if (st.superClipboardSupported === false) {
        throw new Error('该设备不支持官方超级剪贴板 (8904)，将使用通用图文通道');
      }
      if ((!this.exePath || !fs.existsSync(this.exePath)) && !(this._wsPeer && this._wsPeer.open)) {
        throw new Error('未检测到 vivorelay.exe 组件，将使用通用图文剪贴板通道');
      }
      await this.ensureProcessStarted({ ipcPort });
      if (isStale()) return { ok: false, stale: true, active: Boolean(st.superClipboardActive), relayConnected: Boolean(st.relayConnected), status: this.getStatus() };
      if (this.vdfsManager && typeof this.vdfsManager.ensureProcessesReady === 'function') {
        await this.vdfsManager.ensureProcessesReady({ timeoutMs: 5000 }).catch((err) => {
          this._log('info', `超级剪贴板按需拉起 VDFS 失败，继续仅使用基础剪贴板: ${err.message || err}`);
        });
        if (isStale()) return { ok: false, stale: true, active: Boolean(st.superClipboardActive), relayConnected: Boolean(st.relayConnected), status: this.getStatus() };
      }
      if (!st.shadowReady || forceHandshake) {
        st.shadowReady = false;
        const shadowPromise = this._waitShadowReady(targetSlot, 12000);
        this.sendShadowStartup(targetSlot, conn);
        await shadowPromise;
        if (isStale()) return { ok: false, stale: true, active: Boolean(st.superClipboardActive), relayConnected: Boolean(st.relayConnected), status: this.getStatus() };
      }
      const curConn = this.connectors && this.connectors[targetSlot];
      if (!curConn || curConn.status !== 'connected') {
        throw new Error('设备已断开，已取消开启超级剪贴板');
      }
      if (st.superClipboardSupported === false) {
        throw new Error('该设备不支持官方超级剪贴板 (8904)，已回退通用图文通道');
      }
      const clipStCheck = this.clipboardSync && typeof this.clipboardSync.getStatus === 'function'
        ? this.clipboardSync.getStatus()
        : null;
      if (clipStCheck && clipStCheck.slots && clipStCheck.slots[targetSlot] && clipStCheck.slots[targetSlot].enabled === false) {
        throw new Error('剪贴板同步已关闭，已取消开启超级剪贴板');
      }
      const mobileId = st.appMobileDeviceId;
      if (!mobileId) {
        throw new Error('设备未返回 appMobileDeviceId，无法开启超级剪贴板');
      }
      this._sendMsg('bizAction', { mobileDeviceId: mobileId, clipboard: { action: 'open' } }, mobileId);
      st.superClipboardActive = true;
      if (st.bizAppConnected) {
        st.relayConnected = true;
        if (this.clipboardSync && typeof this.clipboardSync.setRelayConnected === 'function') {
          this.clipboardSync.setRelayConnected(targetSlot, true);
        }
        try {
          curConn.sendWsMessage('RELAY_CONNECT_STATUS:1');
        } catch (_) {}
      }
      this._log('info', `${targetSlot} 已请求开启官方超级剪贴板 (8904)`);
      this._emitState();
      return {
        ok: true,
        active: true,
        relayConnected: Boolean(st.relayConnected),
        status: this.getStatus(),
      };
    }

    const mobileId = st.appMobileDeviceId;
    st.superClipboardActive = false;
    const clipSt = this.clipboardSync && typeof this.clipboardSync.getStatus === 'function'
      ? this.clipboardSync.getStatus()
      : null;
    const clipSlots = (clipSt && clipSt.slots) || {};
    const otherNeedsGlobalListener = Object.entries(this.slots).some(([otherSlot, otherSt]) => {
      if (otherSlot === targetSlot || !otherSt) return false;
      const otherConn = this.connectors && this.connectors[otherSlot];
      if (!otherConn || otherConn.status !== 'connected') return false;
      if (otherSt.superClipboardActive) return true;
      return Boolean(otherSt.relayConnected && clipSlots[otherSlot] && clipSlots[otherSlot].enabled);
    });
    if (mobileId && this._wsPeer && this._wsPeer.open && !otherNeedsGlobalListener) {
      this._sendMsg('bizAction', { mobileDeviceId: mobileId, clipboard: { action: 'close' } }, mobileId);
    }
    if (!st.active) {
      st.relayConnected = false;
    }
    if (this.clipboardSync && typeof this.clipboardSync.setRelayConnected === 'function') {
      this.clipboardSync.setRelayConnected(targetSlot, false);
    }
    this._log(
      'info',
      otherNeedsGlobalListener
        ? `${targetSlot} 已关闭超级剪贴板 (保留全局监听供其他在线设备使用)`
        : `${targetSlot} 已关闭官方超级剪贴板 (8904)`
    );
    this._emitState();
    return {
      ok: true,
      active: false,
      relayConnected: Boolean(st.relayConnected),
      status: this.getStatus(),
    };
  }

  async stop(slot = 'all') {
    const target = String(slot || '').trim() || 'all';
    const targetSlots =
      target === 'all'
        ? Object.keys(this.slots).filter((s) => this.slots[s] && (this.slots[s].active || this.slots[s].opening))
        : [target];

    if (this._posConfirmTimer) {
      clearTimeout(this._posConfirmTimer);
      this._posConfirmTimer = null;
    }

    for (const s of targetSlots) {
      const st = this.slots[s];
      if (!st) continue;
      const mobileId = st.appMobileDeviceId;
      if (mobileId && this._wsPeer && this._wsPeer.open) {
        const waiterPromise = this._waitBizActionResult(s, mobileId, 5000).catch(() => null);
        this._sendMsg('bizAction', { mobileDeviceId: mobileId, keyMouseCooperation: { action: 'close' } }, mobileId);
        await waiterPromise;
      }
      st.active = false;
      st.opening = false;
      st.pendingDialog = null;
      if (!st.superClipboardActive) {
        st.relayConnected = false;
        if (this.clipboardSync && typeof this.clipboardSync.setRelayConnected === 'function') {
          this.clipboardSync.setRelayConnected(s, false);
        }
      }
      this._log('info', `${s} 键鼠协同已关闭`);
    }

    this._ensureActiveDevicesInPositions({ syncToRelay: true });
    this._emitState();
    return { ok: true, status: this.getStatus() };
  }

  async respondDialog(slot, { dialogName = '', userSelect = '' } = {}) {
    const targetSlot = String(slot || '').trim() || 'phone';
    const conn = this.connectors && this.connectors[targetSlot];
    const st = this._ensureSlotState(targetSlot);
    const mobileId = st.appMobileDeviceId;

    if (dialogName === DIALOG_TYPES.VIVO_SCREEN_CONFLICT && userSelect === 'startupKeymouseCooperation') {
      await Promise.resolve(this.stopMirrorForSlot(targetSlot));
    } else if (dialogName === DIALOG_TYPES.EXT_SCREEN_CONFLICT && userSelect === 'startupKeymouseCooperation') {
      await Promise.resolve(this.stopExtScreenForSlot(targetSlot));
    }

    st.pendingDialog = null;

    if (this._wsPeer && this._wsPeer.open && mobileId) {
      if (userSelect === 'cancel' || userSelect === 'iknow') {
        this._sendMsg(
          'on_dailog_show_and_select',
          { mobileDeviceId: mobileId, dailogName: dialogName, userSelect },
          mobileId
        );
        st.opening = false;
        this._emitState();
        return { ok: true, cancelled: true, active: st.active, status: this.getStatus() };
      }

      const resultPromise = this._waitBizActionResult(targetSlot, mobileId, 10000);
      this._sendMsg(
        'on_dailog_show_and_select',
        { mobileDeviceId: mobileId, dailogName: dialogName, userSelect },
        mobileId
      );
      const res = await resultPromise;
      const inService = Boolean(res && res.keyMouseCooperationInService);
      st.active = inService;
      st.opening = false;
      if (inService) {
        this._ensureActiveDevicesInPositions({ syncToRelay: true });
        this._schedulePositionConfirmBroadcast();
        this._emitState();
        return { ok: true, active: true, status: this.getStatus() };
      }
      const nextDialog = res && res.showWindow ? this._buildDialogMetadata(res.showWindow, targetSlot, conn) : null;
      st.pendingDialog = nextDialog;
      this._emitState();
      return { ok: false, active: false, showWindow: res && res.showWindow, dialog: nextDialog, status: this.getStatus() };
    }

    st.opening = false;
    this._emitState();
    return { ok: true, cancelled: true, active: false, status: this.getStatus() };
  }

  getStatus() {
    const slots = {};
    const allSlotNames = new Set([...Object.keys(this.connectors || {}), ...Object.keys(this.slots)]);
    for (const s of allSlotNames) {
      const cur = this.slots[s] || {};
      slots[s] = {
        active: Boolean(cur.active),
        opening: Boolean(cur.opening),
        supported: cur.supported !== false,
        superClipboardActive: Boolean(cur.superClipboardActive),
        superClipboardSupported: cur.superClipboardSupported !== false,
        shadowReady: Boolean(cur.shadowReady),
        relayConnected: Boolean(cur.relayConnected),
        bizAppConnected: Boolean(cur.bizAppConnected),
        appMobileDeviceId: cur.appMobileDeviceId || '',
        pendingDialog: cur.pendingDialog || null,
      };
    }

    const mappedPositions = (this.positions || []).map((p) => {
      const isPc = p.deviceType === DEVICE_TYPES.PC;
      const slot = isPc ? 'pc' : this._findSlotByMobileId(p.deviceId) || (p.deviceType === DEVICE_TYPES.PAD ? 'pad' : 'phone');
      return {
        ...p,
        slot,
      };
    });

    return {
      available: Boolean(this.exePath && fs.existsSync(this.exePath)),
      processRunning: Boolean((this._child && !this._child.killed) || this._launchedByService || (this._wsPeer && this._wsPeer.open)),
      wsConnected: Boolean(this._wsPeer && this._wsPeer.open),
      slots,
      positions: mappedPositions,
    };
  }

  async stopProcess() {
    if (this._posConfirmTimer) {
      clearTimeout(this._posConfirmTimer);
      this._posConfirmTimer = null;
    }
    try {
      await this.stop('all');
    } catch (_) {
      // best-effort stop before terminating
    }

    if (this._wsPeer && this._wsPeer.open) {
      try {
        this._sendRaw(`${MSG_PREFIX.CLOSE}${JSON.stringify({ msgId: createGuid() })}`);
      } catch (_) {
        // ignore
      }
      try {
        this._wsPeer.close(1000);
      } catch (_) {
        // ignore
      }
      this._wsPeer = null;
    }

    if (this._child && !this._child.killed) {
      try {
        this._child.kill();
      } catch (_) {
        // ignore
      }
      this._child = null;
    }

    if (this._launchedByService && this.vivoesBridge && typeof this.vivoesBridge.stopVivoRelay === 'function') {
      await this.vivoesBridge.stopVivoRelay(HASH_ID);
      this._launchedByService = false;
    }
  }
}

module.exports = { KeyMouseManager, DEVICE_TYPES, DIALOG_TYPES, maskHostName };
