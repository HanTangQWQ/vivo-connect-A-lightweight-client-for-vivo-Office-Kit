'use strict';

const EventEmitter = require('events');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PC_MODE_HASH_ID = 'PCMode';

const MSG_PREFIX = {
  RPC: 'command:',
  MSG: 'msg:',
  RECEIPT: 'receipt:',
  HEARTBEAT: 'heartbeat:',
  CLOSE: 'close:',
};

const PC_MODE_AUTH_MESSAGES = {
  0: '手机端未授权或取消了电脑模式请求',
  2: '手机端拒绝了电脑模式授权',
  3: '正在与平板互传屏幕，无法同时开启电脑模式',
  4: '手机正在系统投屏中，请先关闭后重试',
  5: '正在协同中，无法同时开启电脑模式',
  6: '手机正在投屏到电视或外部显示器，请先断开后重试',
  7: '扩展屏正在运行，请先关闭扩展屏',
  8: '手机当前处于儿童模式，无法使用电脑模式',
  9: '手机当前处于未成年人模式，无法使用电脑模式',
  10: '手机当前处于分屏模式，请先退出分屏后再开启电脑模式',
  11: '手机当前处于原子工作台模式，请先退出后再开启电脑模式',
  12: '手机电量过低，暂无法开启电脑模式',
  13: '手机当前处于超级省电模式，无法开启电脑模式',
  14: '手机当前正在运行高负载应用，暂不支持开启电脑模式',
  15: '手机当前正在无线投屏中，请先关闭投屏',
  16: '电脑模式已在运行中',
  17: '有线投屏连接中，请先断开有线投屏',
  18: '检测到有线显示设备占用，暂无法开启电脑模式',
  20: '手机投屏正在运行，请先关闭投屏',
  21: '扩展屏占用冲突，请先关闭扩展屏',
  22: '扩展屏与系统投屏冲突，请先关闭后重试',
  23: '扩展屏与投屏冲突，请先关闭后重试',
  24: '电脑模式与键鼠协同冲突，请先关闭键鼠协同',
  25: '键鼠协同与屏幕占用冲突，请先关闭键鼠协同',
  27: '键鼠协同与其他设备屏幕冲突，请先关闭键鼠协同',
};

function mapPcModeAuthError(authCode) {
  const num = Number(authCode);
  return PC_MODE_AUTH_MESSAGES[num] || `手机端拒绝开启电脑模式 (auth=${authCode})`;
}

function createGuid() {
  return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

function safeParseJson(raw) {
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
 * Manages phone PC Mode (`PCMode.exe`) process lifecycle, `pc_mode_authrity:` WS handshake,
 * and 9199 `/PCMode?hashId=PCMode` WebSocket IPC.
 */
class PcModeManager extends EventEmitter {
  constructor({
    connectors = {},
    callbackServer = null,
    exePath = '',
    configPath = '',
    isKeyMouseActive = null,
    stopConflictingSessions = null,
    onLog = () => {},
    onStateChange = () => {},
  } = {}) {
    super();
    this.connectors = connectors;
    this.callbackServer = callbackServer;
    this.exePath = exePath || PcModeManager.resolveExePath();
    this.configPath = configPath || PcModeManager.defaultConfigPath();
    this.isKeyMouseActive = typeof isKeyMouseActive === 'function' ? isKeyMouseActive : () => false;
    this.stopConflictingSessions =
      typeof stopConflictingSessions === 'function' ? stopConflictingSessions : () => {};
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this.onStateChange = typeof onStateChange === 'function' ? onStateChange : () => {};

    this.settings = this._loadSettings();
    this.activeSlot = '';
    this.deviceName = '';
    this.running = false;
    this.starting = false;
    this.firstFrameReady = false;
    this.lastError = '';

    this._child = null;
    this._wsPeer = null;
    this._pendingAuth = null; // { slot, reject, cleanup }
    this._launchToken = 0;

    this._onWsConnect = (peer) => this._handleWsConnect(peer);
    if (this.callbackServer && typeof this.callbackServer.on === 'function') {
      this.callbackServer.on('ws-connect', this._onWsConnect);
    }
  }

  static resolveExePath() {
    if (process.env.VIVO_PCMODE_PATH && fs.existsSync(process.env.VIVO_PCMODE_PATH)) {
      return process.env.VIVO_PCMODE_PATH;
    }
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'vivoScreen', 'PCMode.exe') : '',
      path.resolve(__dirname, '..', 'vendor', 'vivoScreen', 'PCMode.exe'),
      path.resolve(__dirname, '..', '..', 'pcsuite', 'vivoScreen', 'PCMode.exe'),
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return '';
  }

  static defaultConfigPath() {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'vivo-connect', 'pcmode-config.json');
  }

  static buildArgs(
    snapshot,
    {
      moduleName = PC_MODE_HASH_ID,
      logDir = '',
      authTime = Date.now(),
      winHandle = 0,
      quality = 2,
      audioOutputDevice = 0,
      clipboardEnabled = true,
      from = '4',
    } = {}
  ) {
    const d = (snapshot && snapshot.deviceInfo) || {};
    const effectiveLogDir = (logDir || path.join(os.tmpdir(), 'vivo-connect-logs', 'vivoScreen')).replace(/\\/g, '/');
    try {
      fs.mkdirSync(effectiveLogDir, { recursive: true });
    } catch (_) {
      // ignore mkdir failures in dry tests
    }

    const connectFlag =
      snapshot.mode === 'usb'
        ? 'USB'
        : snapshot.mode === 'es-ble' || snapshot.mode === 'es-preconnect'
          ? 'BLE'
          : 'WLAN';
    const portNum = (Number(snapshot.port) || 10380) + 1;
    const devId = d.appMobileDeviceId || d.mobileDeviceId || d.phoneBleId || snapshot.connectedDeviceId || '';
    const pixelsVal = Math.max(0, Math.min(3, Number.isFinite(Number(quality)) ? Number(quality) : 2));
    const noAudioVal = Number(audioOutputDevice) === 1 ? '1' : '0';
    const isPad =
      String(d.deviceType || snapshot.deviceType || '').toLowerCase() === 'pad' ||
      /^(DPD|IPA)/i.test(String(d.product || ''));

    return [
      `ip:${snapshot.ip || ''}`,
      `port:${portNum}`,
      `logpath:${effectiveLogDir}`,
      'appid:com.vivo.pcsuite',
      `deviceName:${d.mobileDeviceName || 'vivo'}`,
      'rect:100,100,1360,800',
      `pixels:${pixelsVal}`,
      'top_mirror_window:0',
      'autoHideTitleBar:0',
      'show_touch_spot:0',
      `moudleName:${moduleName || PC_MODE_HASH_ID}`,
      `deviceId:${devId}`,
      `pc_clipboard_switch:${clipboardEnabled ? 1 : 0}`,
      `deviceType:${d.product || (isPad ? 'pad' : 'phone')}`,
      `widthPixels:${d.widthPixels || 1260}`,
      `heightPixels:${d.heightPixels || 2800}`,
      `naviState:${d.naviState ? 1 : 0}`,
      'isUpdateV3:false',
      'isFirstInstall:false',
      `winHandle:${Number(winHandle) || 0}`,
      `connectFlag:${connectFlag}`,
      'screenPrivacy:0',
      'mirror_type:1',
      'app_package_name:',
      'is_support_pc_mode:true',
      `from:${from || '4'}`,
      `no_audio:${noAudioVal}`,
      'GpuAcc:1',
      `authTime:${authTime}`,
      'isAudioValUpdate:false',
      `token:${snapshot.token || ''}`,
    ];
  }

  _log(level, message) {
    this.onLog(level, `[PCMODE] ${message}`);
  }

  _emitState() {
    const snap = this.getStatus();
    this.emit('status', snap);
    this.onStateChange(snap);
  }

  _loadSettings() {
    const base = { audioOutputDevice: 0, fileOpenMethod: 0, quality: 2 };
    try {
      if (this.configPath && fs.existsSync(this.configPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          return this._normalizeSettings(base, parsed);
        }
      }
    } catch (_) {
      // ignore corrupted config
    }
    return base;
  }

  _saveSettings(settings) {
    try {
      if (!this.configPath) return;
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify(settings, null, 2), 'utf8');
    } catch (_) {
      // best-effort persistence
    }
  }

  _normalizeSettings(cur, patch = {}) {
    const p = patch && typeof patch === 'object' ? patch : {};
    const audioVal =
      p.audioOutputDevice !== undefined ? (Number(p.audioOutputDevice) === 1 ? 1 : 0) : cur.audioOutputDevice;
    const rawFileOpen = p.fileOpenMethod !== undefined ? Number(p.fileOpenMethod) : cur.fileOpenMethod;
    const fileOpenVal = [0, 1, 2].includes(rawFileOpen) ? rawFileOpen : 0;
    const rawQual = p.quality !== undefined ? Number(p.quality) : cur.quality;
    const qualityVal = [0, 1, 2, 3].includes(rawQual) ? rawQual : 2;
    return {
      audioOutputDevice: audioVal,
      fileOpenMethod: fileOpenVal,
      quality: qualityVal,
    };
  }

  _currentDeviceId() {
    const conn = this.activeSlot ? this.connectors[this.activeSlot] : null;
    if (!conn) return '';
    const d = conn.deviceInfo || {};
    return String(d.appMobileDeviceId || d.mobileDeviceId || d.phoneBleId || conn.connectedDeviceId || '');
  }

  _sendRaw(text) {
    if (!this._wsPeer || !this._wsPeer.open) return false;
    return this._wsPeer.sendText(text);
  }

  _sendIpcMsg(name, payload, deviceId = '') {
    const payloadStr = typeof payload === 'string' ? payload : JSON.stringify(payload || {});
    const packet = {
      deviceId: deviceId || '',
      name,
      msgId: createGuid(),
      payload: payloadStr,
    };
    return this._sendRaw(`${MSG_PREFIX.MSG}${JSON.stringify(packet)}`);
  }

  _sendIpcReceipt(msgId, payloadObj) {
    if (!msgId) return false;
    const packet = {
      msgId,
      payload: typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj),
    };
    return this._sendRaw(`${MSG_PREFIX.RECEIPT}${JSON.stringify(packet)}`);
  }

  _handleWsConnect(peer) {
    if (!peer) return;
    const isPcModeWs = peer.pathname === '/PCMode' || peer.hashId === PC_MODE_HASH_ID;
    if (!isPcModeWs) return;

    this._wsPeer = peer;
    this._log('info', `PCMode IPC WebSocket 已接入 (${peer.url || '/PCMode'})`);
    this._emitState();

    peer.on('message', (rawText) => this._handleIpcMessage(rawText));
    peer.on('close', (code) => {
      if (this._wsPeer === peer) {
        this._wsPeer = null;
        this._log('info', `PCMode IPC WebSocket 已断开 (code=${code})`);
        this._emitState();
      }
    });
    peer.on('error', (err) => {
      this._log('warn', `PCMode IPC WebSocket 异常: ${err.message}`);
    });
  }

  _handleIpcMessage(rawText) {
    if (typeof rawText !== 'string' || !rawText) return;
    if (rawText.startsWith(MSG_PREFIX.HEARTBEAT)) {
      this._sendRaw(`${MSG_PREFIX.HEARTBEAT}${rawText.slice(MSG_PREFIX.HEARTBEAT.length)}`);
      return;
    }

    if (rawText.startsWith(MSG_PREFIX.CLOSE)) {
      const closeObj = safeParseJson(rawText.slice(MSG_PREFIX.CLOSE.length)) || {};
      if (closeObj.msgId) {
        this._sendIpcReceipt(closeObj.msgId, {});
      }
      this._log('info', '收到 PCMode 进程关闭通知 (IPC close)');
      this.stop(this.activeSlot || 'all', 'ipc-close');
      return;
    }

    if (rawText.startsWith(MSG_PREFIX.RPC)) {
      const packet = safeParseJson(rawText.slice(MSG_PREFIX.RPC.length));
      if (!packet || !packet.msgId) return;
      const payload = typeof packet.payload === 'string' ? safeParseJson(packet.payload) || {} : packet.payload || {};
      if (packet.name === 'get_app_state') {
        const kmOn = this.activeSlot ? Boolean(this.isKeyMouseActive(this.activeSlot)) : false;
        const appState = payload.appName === 'anywhere_control' ? (kmOn ? 1 : 0) : -1;
        this._sendIpcReceipt(packet.msgId, {
          errCode: 0,
          data: {
            deviceId: payload.deviceId || '',
            appName: payload.appName || '',
            state: appState,
          },
        });
        return;
      }
      if (packet.name === 'close_app_action') {
        this._sendIpcReceipt(packet.msgId, { errCode: 0, data: { code: 0 } });
        return;
      }
      this._sendIpcReceipt(packet.msgId, { errCode: 0, data: {} });
      return;
    }

    if (rawText.startsWith(MSG_PREFIX.MSG)) {
      const packet = safeParseJson(rawText.slice(MSG_PREFIX.MSG.length));
      if (!packet || !packet.name) return;
      const payload = typeof packet.payload === 'string' ? safeParseJson(packet.payload) ?? packet.payload : packet.payload;
      if (packet.name === 'on_first_frame_data_from_mirror') {
        this.firstFrameReady = true;
        this._log('info', '手机端电脑模式首帧画面已就绪');
        this._emitState();
        return;
      }
      if (packet.name === 'exit_and_show_dialog') {
        const t = payload && Number(payload.type);
        const mappedCode = t === 1 ? 8 : t === 2 ? 9 : t === 3 ? 12 : t === 4 ? 13 : 0;
        const errMsg = mappedCode ? mapPcModeAuthError(mappedCode) : '手机端退出了电脑模式';
        this.lastError = errMsg;
        this._log('warn', `PCMode 退出提示: ${errMsg}`);
        this.stop(this.activeSlot || 'all', 'exit-dialog');
        return;
      }
      if (packet.name === 'audio_setting_screen') {
        const nextAudio = Number(payload) === 1 ? 1 : 0;
        this.settings = this._normalizeSettings(this.settings, { audioOutputDevice: nextAudio });
        this._saveSettings(this.settings);
        this._emitState();
        return;
      }
      if (packet.name === 'openFileMethod') {
        const nextMethod = Number(payload);
        if ([0, 1, 2].includes(nextMethod)) {
          this.settings = this._normalizeSettings(this.settings, { fileOpenMethod: nextMethod });
          this._saveSettings(this.settings);
          this._emitState();
        }
        return;
      }
      if (packet.name === 'pixels') {
        const nextQ = Number(payload);
        if ([0, 1, 2, 3].includes(nextQ)) {
          this.settings = this._normalizeSettings(this.settings, { quality: nextQ });
          this._saveSettings(this.settings);
          this._emitState();
        }
      }
    }
  }

  _waitForAuthority(connector, slot, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const onMsg = (text) => {
        if (!text || typeof text !== 'string' || !text.startsWith('pc_mode_authrity')) return;
        const body = text.slice('pc_mode_authrity'.length).replace(/^:/, '').trim();
        this._log('info', `${slot} 收到 pc_mode_authrity 响应: ${body || '(empty)'}`);
        let parsed = null;
        try {
          parsed = body ? JSON.parse(body) : {};
        } catch (_) {
          parsed = {};
        }
        const authCode = parsed && parsed.auth !== undefined ? Number(parsed.auth) : 1;
        cleanup();
        if (authCode === 1) {
          resolve(true);
        } else {
          reject(new Error(mapPcModeAuthError(authCode)));
        }
      };

      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('等待手机端电脑模式授权超时，请确认手机解锁亮屏且支持电脑模式'));
      }, timeoutMs);

      const cleanup = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        connector.removeListener('ws-message', onMsg);
        if (this._pendingAuth && this._pendingAuth.cleanup === cleanup) {
          this._pendingAuth = null;
        }
      };

      this._pendingAuth = {
        slot,
        cleanup,
        reject: (err) => {
          cleanup();
          reject(err);
        },
      };

      connector.on('ws-message', onMsg);
      try {
        connector.sendWsMessage('pc_mode_authrity:{"source":"4"}');
      } catch (err) {
        cleanup();
        reject(err);
      }
    });
  }

  async start(
    connector,
    {
      slot = 'phone',
      quality = undefined,
      audioOutputDevice = undefined,
      fileOpenMethod = undefined,
      clipboardEnabled = true,
      winHandle = 0,
      timeoutMs = 10000,
    } = {}
  ) {
    if (!connector || connector.status !== 'connected') {
      throw new Error('请先连接一台手机后再开启电脑模式');
    }
    if (isPadDevice(slot, connector)) {
      throw new Error('手机端电脑模式仅支持在手机上开启，平板端暂不支持此协议');
    }
    const effectiveSlot = String(slot || 'phone').trim() || 'phone';
    if (!this.exePath || !fs.existsSync(this.exePath)) {
      throw new Error('未找到电脑模式组件 PCMode.exe');
    }

    if (this.running && this._child && !this._child.killed && this.activeSlot === effectiveSlot) {
      return this.getStatus();
    }

    if (this._pendingAuth) {
      this._pendingAuth.reject(new Error('已取消上一次电脑模式启动请求'));
    }
    if (this.running || this._child) {
      this.stop('all', 'restart');
    }

    if (quality !== undefined || audioOutputDevice !== undefined || fileOpenMethod !== undefined) {
      this.settings = this._normalizeSettings(this.settings, { quality, audioOutputDevice, fileOpenMethod });
      this._saveSettings(this.settings);
    }

    // Release 10381 display channels on this slot cleanly before requesting PC mode
    try {
      this.stopConflictingSessions(effectiveSlot);
    } catch (_) {
      // best-effort conflict release
    }

    const d = connector.deviceInfo || {};
    this.lastError = '';
    this.starting = true;
    this.activeSlot = effectiveSlot;
    this.deviceName = d.mobileDeviceName || effectiveSlot;
    this._emitState();

    try {
      this._log('info', `正在向 ${this.deviceName} 请求开启手机端电脑模式 (pc_mode_authrity)...`);
      await this._waitForAuthority(connector, effectiveSlot, timeoutMs);

      const snap = connector.getSnapshot();
      const args = PcModeManager.buildArgs(snap, {
        moduleName: PC_MODE_HASH_ID,
        winHandle,
        quality: this.settings.quality,
        audioOutputDevice: this.settings.audioOutputDevice,
        clipboardEnabled,
        from: '4',
      });

      this._launchToken += 1;
      const launchToken = this._launchToken;
      this._log('info', `手机已授权，正在启动 PCMode.exe (${snap.ip}:${(Number(snap.port) || 10380) + 1})`);

      const child = spawn(this.exePath, args, {
        cwd: path.dirname(this.exePath),
        stdio: 'ignore',
      });

      this._child = child;
      this.running = true;
      this.starting = false;
      this.firstFrameReady = false;

      child.on('exit', (code, signal) => {
        if (this._launchToken !== launchToken) return;
        this._log('info', `PCMode.exe 已退出 (code=${code}, signal=${signal || 'none'})`);
        this._cleanupRuntime();
        this._emitState();
      });
      child.on('error', (err) => {
        if (this._launchToken !== launchToken) return;
        this.lastError = `PCMode 启动失败: ${err.message}`;
        this._log('error', this.lastError);
        this._cleanupRuntime();
        this._emitState();
      });

      this._emitState();
      return this.getStatus();
    } catch (err) {
      this.starting = false;
      this.running = false;
      this.activeSlot = '';
      this.deviceName = '';
      this.lastError = err.message;
      this._emitState();
      throw err;
    }
  }

  updateSettings(patch = {}) {
    this.settings = this._normalizeSettings(this.settings, patch);
    this._saveSettings(this.settings);
    if (this._wsPeer && this._wsPeer.open) {
      const devId = this._currentDeviceId();
      if (patch.audioOutputDevice !== undefined) {
        this._sendIpcMsg('no_audio', String(this.settings.audioOutputDevice), devId);
      }
      if (patch.fileOpenMethod !== undefined) {
        this._sendIpcMsg('openFileMethod', String(this.settings.fileOpenMethod), devId);
      }
    }
    this._log(
      'info',
      `更新电脑模式设置: 声音=${this.settings.audioOutputDevice === 1 ? '手机' : '电脑'}, 文件打开=${this.settings.fileOpenMethod}, 画质=${this.settings.quality}`
    );
    this._emitState();
    return this.getStatus();
  }

  _terminateChild() {
    if (this._wsPeer && this._wsPeer.open) {
      try {
        this._sendRaw(`${MSG_PREFIX.CLOSE}${JSON.stringify({ deviceId: this._currentDeviceId() })}`);
        this._wsPeer.close(1000);
      } catch (_) {
        // ignore IPC close errors
      }
      this._wsPeer = null;
    }
    const child = this._child;
    this._child = null;
    if (child && !child.killed) {
      try {
        child.kill();
      } catch (_) {
        // ignore kill error
      }
    }
  }

  _cleanupRuntime() {
    this._child = null;
    this.running = false;
    this.starting = false;
    this.firstFrameReady = false;
    this.activeSlot = '';
    this.deviceName = '';
  }

  stop(slot = 'all', reason = 'user') {
    const reqSlot = String(slot || 'all').trim();
    if (reqSlot !== 'all' && this.activeSlot && this.activeSlot !== reqSlot && !(this._pendingAuth && this._pendingAuth.slot === reqSlot)) {
      return this.getStatus();
    }

    if (this._pendingAuth && (reqSlot === 'all' || this._pendingAuth.slot === reqSlot)) {
      this._pendingAuth.reject(new Error('电脑模式启动已取消'));
    }

    const hadSession = Boolean(this.running || this.starting || this._child);
    this._launchToken += 1;
    this._terminateChild();
    this._cleanupRuntime();
    if (hadSession) {
      this._log('info', `手机端电脑模式已关闭 (reason=${reason})`);
    }
    this._emitState();
    return this.getStatus();
  }

  onConnectorDisconnected(slot) {
    if (this.activeSlot === slot || (this._pendingAuth && this._pendingAuth.slot === slot)) {
      this.stop(slot, 'device-disconnected');
    }
  }

  getStatus() {
    const slots = {};
    if (this.activeSlot) {
      slots[this.activeSlot] = {
        running: Boolean(this.running),
        starting: Boolean(this.starting),
        firstFrameReady: Boolean(this.firstFrameReady),
        deviceName: this.deviceName || '',
      };
    }
    return {
      available: Boolean(this.exePath && fs.existsSync(this.exePath)),
      exePath: this.exePath || '',
      running: Boolean(this.running),
      starting: Boolean(this.starting),
      firstFrameReady: Boolean(this.firstFrameReady),
      ipcConnected: Boolean(this._wsPeer && this._wsPeer.open),
      activeSlot: this.activeSlot || '',
      deviceName: this.deviceName || '',
      lastError: this.lastError || '',
      audioOutputDevice: this.settings.audioOutputDevice,
      fileOpenMethod: this.settings.fileOpenMethod,
      quality: this.settings.quality,
      slots,
    };
  }
}

module.exports = {
  PcModeManager,
  PC_MODE_HASH_ID,
  mapPcModeAuthError,
};
