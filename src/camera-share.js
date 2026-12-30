'use strict';

const EventEmitter = require('events');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

const SHARE_CAMERA_HASH_ID = 'shareCamera';
const DEFAULT_START_FROM = 'vivo办公套件';
const VCAM_FRIENDLY_NAME = 'vivo办公套件摄像头';
const VCAM_CLSID_REG_KEY =
  'HKLM\\SOFTWARE\\Classes\\CLSID\\{860BB310-5D01-11d0-BD3B-00A0C911CE86}\\Instance\\{8E14549A-DB61-4309-AFA1-3578E927E933}';

const MSG_PREFIX = {
  RPC: 'command:',
  MSG: 'msg:',
  RECEIPT: 'receipt:',
  HEARTBEAT: 'heartbeat:',
  CLOSE: 'close:',
};

const VALID_CAMERA_DIRECTIONS = new Set(['Back', 'Master', 'frontMaster', 'Wide', 'Tele3P5x', 'Tele3P5xExternal']);
const VALID_FPS = new Set([25, 30, 50, 60]);
const VALID_BITRATES = new Set([0, 1, 2]);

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

function normalizeSingleCameraModeConfig(raw = {}, fallback = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const fb = fallback && typeof fallback === 'object' ? fallback : {};
  const rawType = String(src.cameraType || fb.cameraType || 'Back').trim();
  const cameraType = VALID_CAMERA_DIRECTIONS.has(rawType) ? rawType : 'Back';

  const rawStream = src.streamInfo && typeof src.streamInfo === 'object' ? src.streamInfo : {};
  const fbStream = fb.streamInfo && typeof fb.streamInfo === 'object' ? fb.streamInfo : { width: 1920, height: 1080 };
  const width = Number(src.width || rawStream.width || fbStream.width) || 1920;
  const height = Number(src.height || rawStream.height || fbStream.height) || (width === 1280 ? 720 : width === 3840 ? 2160 : 1080);

  const rawFps = Number(src.frameRate ?? fb.frameRate ?? 30);
  const frameRate = VALID_FPS.has(rawFps) ? rawFps : 30;

  const rawBr = src.bitRate !== undefined ? Number(src.bitRate) : fb.bitRate !== undefined ? Number(fb.bitRate) : 1;
  const bitRate = VALID_BITRATES.has(rawBr) ? rawBr : 1;

  const videoMirrored =
    src.videoMirrored !== undefined
      ? Boolean(src.videoMirrored)
      : fb.videoMirrored !== undefined
        ? Boolean(fb.videoMirrored)
        : true;

  const rawOrient = src.videoOrientation !== undefined ? Number(src.videoOrientation) : Number(fb.videoOrientation || 0);
  const videoOrientation = rawOrient === 90 ? 90 : 0;

  const rawZoom = src.zoomRatio !== undefined ? Number(src.zoomRatio) : Number(fb.zoomRatio || 100);
  const zoomRatio = Number.isFinite(rawZoom) && rawZoom >= 100 && rawZoom <= 200 ? Math.round(rawZoom) : 100;

  return {
    cameraType,
    videoOrientation,
    streamInfo: { width, height },
    frameRate,
    bitRate,
    videoMirrored,
    zoomRatio,
  };
}

function buildDefaultConfig() {
  const normalDefault = normalizeSingleCameraModeConfig({
    cameraType: 'Back',
    videoOrientation: 0,
    streamInfo: { width: 1920, height: 1080 },
    frameRate: 30,
    bitRate: 1,
    videoMirrored: true,
    zoomRatio: 100,
  });
  return {
    cameraShareMode: 1,
    isSupportLiveMode: false,
    normalCameraConfig: normalDefault,
    liveCameraConfig: normalizeSingleCameraModeConfig({ ...normalDefault, videoOrientation: 90 }),
  };
}

/**
 * Manages vivo Virtual Camera (`vCamera.exe`), 9199 callback/WS IPC (`/invokeShareCamera`,
 * `/updateShareCameraUsers`, `/shareCamera`), and 10380 WS camera signaling.
 */
class CameraShareManager extends EventEmitter {
  constructor({
    connectors = {},
    callbackServer = null,
    exePath = '',
    configPath = '',
    pcsuiteConfigPath = undefined,
    onLog = () => {},
    onStateChange = () => {},
  } = {}) {
    super();
    this.connectors = connectors;
    this.callbackServer = callbackServer;
    this.exePath = exePath || CameraShareManager.resolveExePath();
    this.configPath = configPath || CameraShareManager.defaultConfigPath();
    const tmpRoot = path.resolve(os.tmpdir()).toLowerCase();
    const isTempConfig = Boolean(configPath) && path.resolve(configPath).toLowerCase().startsWith(tmpRoot + path.sep);
    this.pcsuiteConfigPath =
      pcsuiteConfigPath !== undefined
        ? String(pcsuiteConfigPath || '')
        : (isTempConfig ? '' : CameraShareManager.defaultPcsuiteConfigPath());
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this.onStateChange = typeof onStateChange === 'function' ? onStateChange : () => {};

    this.config = this._loadConfig();
    this.capabilities = { normalCameraCapability: null, liveCameraCapability: null };
    this.slotStates = {}; // slot -> { cameraServerState: boolean|null, mobileDeviceId: string }

    this.activeSlot = '';
    this.running = false;
    this.starting = false;
    this.paused = false;
    this.vcamReady = false;
    this.viewPort = 0;
    this.startFrom = '';
    this.thirdPartyApps = [];
    this.lastAuth = null; // { code, message, at }
    this.lastError = '';
    this.driverCheck = {
      checked: false,
      installed: false,
      driverPathMissing: false,
      stalePath: '',
      friendlyName: VCAM_FRIENDLY_NAME,
      checkedAt: null,
    };

    this._child = null;
    this._wsPeer = null;
    this._pendingAuth = null; // { slot, resolve, reject, timer, startFrom }
    this._pendingInvoke = null; // { slot, startFrom, isFirst, createdAt }
    this._launchToken = 0;

    this._onWsConnect = (peer) => this._handleWsConnect(peer);
    if (this.callbackServer && typeof this.callbackServer.on === 'function') {
      this.callbackServer.on('ws-connect', this._onWsConnect);
    }
  }

  static resolveExePath() {
    if (process.env.VIVO_CAMERA_PATH && fs.existsSync(process.env.VIVO_CAMERA_PATH)) {
      return process.env.VIVO_CAMERA_PATH;
    }
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'vivoCamera', 'vCamera.exe') : '',
      path.resolve(__dirname, '..', 'vendor', 'vivoCamera', 'vCamera.exe'),
      path.resolve(__dirname, '..', '..', 'pcsuite', 'vivoCamera', 'vCamera.exe'),
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return '';
  }

  static resolveFilterDllPaths() {
    const findOne = (archSubdir, pcsuiteSubdir) => {
      const candidates = [
        process.resourcesPath ? path.join(process.resourcesPath, 'drivers', 'camera', archSubdir, 'Filters.dll') : '',
        path.resolve(__dirname, '..', 'vendor', 'drivers', 'camera', archSubdir, 'Filters.dll'),
        path.resolve(__dirname, '..', '..', 'pcsuite', 'drivers', 'plugins', pcsuiteSubdir, 'camera', 'Filters.dll'),
      ].filter(Boolean);
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
      return '';
    };
    return {
      x64: findOne('x64', 'x64'),
      x86: findOne('win32', 'win32'),
    };
  }

  static defaultConfigPath() {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'vivo-connect', 'camera-config.json');
  }

  static defaultPcsuiteConfigPath() {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'pcsuite', 'config.json');
  }

  static buildArgs(snapshot, { moduleName = SHARE_CAMERA_HASH_ID, logDir = '', authTime = Date.now(), winHandle = 0 } = {}) {
    const d = (snapshot && snapshot.deviceInfo) || {};
    const effectiveLogDir = (logDir || path.join(os.tmpdir(), 'vivo-connect-logs', 'vivoCamera')).replace(/\\/g, '/');
    try {
      fs.mkdirSync(effectiveLogDir, { recursive: true });
    } catch (_) {
      // ignore mkdir errors in dry tests
    }

    const connectFlag =
      snapshot.mode === 'usb'
        ? 'USB'
        : snapshot.mode === 'es-ble' || snapshot.mode === 'es-preconnect'
          ? 'BLE'
          : 'WLAN';
    const portNum = (Number(snapshot.port) || 10380) + 1;
    const devId = d.appMobileDeviceId || d.mobileDeviceId || d.phoneBleId || snapshot.connectedDeviceId || '';

    return [
      `ip:${snapshot.ip || ''}`,
      `port:${portNum}`,
      `logpath:${effectiveLogDir}`,
      'appid:com.vivo.pcsuite',
      `deviceName:${d.mobileDeviceName || 'vivo'}`,
      'rect:20,20,1360,800',
      'pixels:2',
      'no_audio:0',
      'top_mirror_window:0',
      'autoHideTitleBar:0',
      'show_touch_spot:0',
      `moudleName:${moduleName || SHARE_CAMERA_HASH_ID}`,
      `deviceId:${devId}`,
      'pc_clipboard_switch:1',
      `deviceType:${d.product || 'phone'}`,
      `widthPixels:${d.widthPixels || 1260}`,
      `heightPixels:${d.heightPixels || 2800}`,
      `naviState:${d.naviState ? 1 : 0}`,
      'isUpdateV3:false',
      'isFirstInstall:false',
      `winHandle:${Number(winHandle) || 0}`,
      `connectFlag:${connectFlag}`,
      'screenPrivacy:0',
      'is_support_pc_mode:true',
      'isCamera:true',
      'GpuAcc:1',
      `authTime:${authTime}`,
      'isAudioValUpdate:false',
      `token:${snapshot.token || ''}`,
    ];
  }

  _log(level, message) {
    this.onLog(level, `[CAMERA] ${message}`);
  }

  _emitState() {
    const snap = this.getStatus();
    this.emit('status', snap);
    this.onStateChange(snap);
  }

  _loadConfig() {
    const base = buildDefaultConfig();
    try {
      if (this.configPath && fs.existsSync(this.configPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          return this._mergeConfig(base, parsed);
        }
      }
    } catch (_) {
      // ignore corrupted config
    }
    return base;
  }

  _saveConfig(cfg) {
    try {
      if (!this.configPath) return;
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify(cfg, null, 2), 'utf8');
    } catch (_) {
      // best-effort persistence
    }
    this._syncPcsuiteCameraConfig(cfg);
  }

  _syncPcsuiteCameraConfig(cfg) {
    if (!this.pcsuiteConfigPath || !cfg || typeof cfg !== 'object') return;
    let doc = {};
    try {
      if (fs.existsSync(this.pcsuiteConfigPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.pcsuiteConfigPath, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          this._log('warn', `pcsuite config.json 结构异常，已跳过同步 SHARE_CAMERA_CONFIG: ${this.pcsuiteConfigPath}`);
          return;
        }
        doc = parsed;
      }
    } catch (err) {
      this._log('warn', `读取 pcsuite config.json 失败，已跳过同步 SHARE_CAMERA_CONFIG: ${err.message}`);
      return;
    }

    const prevCam = doc.SHARE_CAMERA_CONFIG && typeof doc.SHARE_CAMERA_CONFIG === 'object' && !Array.isArray(doc.SHARE_CAMERA_CONFIG)
      ? doc.SHARE_CAMERA_CONFIG
      : {};
    const prevNormal = prevCam.normalCameraConfig && typeof prevCam.normalCameraConfig === 'object' && !Array.isArray(prevCam.normalCameraConfig)
      ? prevCam.normalCameraConfig
      : {};
    const prevLive = prevCam.liveCameraConfig && typeof prevCam.liveCameraConfig === 'object' && !Array.isArray(prevCam.liveCameraConfig)
      ? prevCam.liveCameraConfig
      : {};

    const cloneMode = (src) => {
      if (!src || typeof src !== 'object') return {};
      const out = { ...src };
      if (src.streamInfo && typeof src.streamInfo === 'object') {
        out.streamInfo = { ...src.streamInfo };
      }
      return out;
    };

    doc.SHARE_CAMERA_CONFIG = {
      ...prevCam,
      cameraShareMode: Number(cfg.cameraShareMode) === 2 ? 2 : 1,
      isSupportLiveMode: Boolean(cfg.isSupportLiveMode),
      timestamp: Date.now(),
      normalCameraConfig: {
        ...prevNormal,
        ...cloneMode(cfg.normalCameraConfig),
      },
      liveCameraConfig: {
        ...prevLive,
        ...cloneMode(cfg.liveCameraConfig),
      },
    };

    const payload = JSON.stringify(doc, null, '\t');
    const tmpPath = `${this.pcsuiteConfigPath}.tmp-${process.pid}-${Date.now()}`;
    try {
      fs.mkdirSync(path.dirname(this.pcsuiteConfigPath), { recursive: true });
      fs.writeFileSync(tmpPath, payload, 'utf8');
      fs.renameSync(tmpPath, this.pcsuiteConfigPath);
    } catch (_) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch (_) {}
      try {
        fs.writeFileSync(this.pcsuiteConfigPath, payload, 'utf8');
      } catch (err2) {
        this._log('warn', `同步 SHARE_CAMERA_CONFIG 到 pcsuite config.json 失败: ${err2.message}`);
      }
    }
  }

  _mergeConfig(base, patch) {
    const cur = base || buildDefaultConfig();
    const p = patch && typeof patch === 'object' ? patch : {};
    const mode = p.cameraShareMode !== undefined ? (Number(p.cameraShareMode) === 2 ? 2 : 1) : cur.cameraShareMode || 1;
    const isSupportLiveMode =
      p.isSupportLiveMode !== undefined ? Boolean(p.isSupportLiveMode) : Boolean(cur.isSupportLiveMode);

    let normalPatch = p.normalCameraConfig && typeof p.normalCameraConfig === 'object' ? { ...p.normalCameraConfig } : {};
    let livePatch = p.liveCameraConfig && typeof p.liveCameraConfig === 'object' ? { ...p.liveCameraConfig } : {};

    // Support flat patch fields (cameraType, width, height, frameRate, bitRate, videoMirrored, videoOrientation, zoomRatio)
    const flatKeys = ['cameraType', 'width', 'height', 'streamInfo', 'frameRate', 'bitRate', 'videoMirrored', 'videoOrientation', 'zoomRatio'];
    const flatPatch = {};
    for (const k of flatKeys) {
      if (p[k] !== undefined) flatPatch[k] = p[k];
    }
    if (Object.keys(flatPatch).length > 0) {
      if (mode === 2) livePatch = { ...livePatch, ...flatPatch };
      else normalPatch = { ...normalPatch, ...flatPatch };
    }

    return {
      cameraShareMode: isSupportLiveMode ? mode : 1,
      isSupportLiveMode,
      normalCameraConfig: normalizeSingleCameraModeConfig(normalPatch, cur.normalCameraConfig),
      liveCameraConfig: normalizeSingleCameraModeConfig(livePatch, cur.liveCameraConfig),
    };
  }

  _ensureSlotState(slot) {
    const key = String(slot || '').trim() || 'phone';
    if (!this.slotStates[key]) {
      this.slotStates[key] = {
        cameraServerState: null,
        mobileDeviceId: '',
      };
    }
    return this.slotStates[key];
  }

  _pickPhoneConnector(preferredSlot = '') {
    const entries = Object.entries(this.connectors || {});
    if (preferredSlot && this.connectors[preferredSlot]) {
      const c = this.connectors[preferredSlot];
      if (c && c.status === 'connected' && !isPadDevice(preferredSlot, c)) {
        return { slot: preferredSlot, connector: c };
      }
    }
    for (const [slot, conn] of entries) {
      if (conn && conn.status === 'connected' && !isPadDevice(slot, conn)) {
        return { slot, connector: conn };
      }
    }
    if (preferredSlot && this.connectors[preferredSlot] && this.connectors[preferredSlot].status === 'connected') {
      return { slot: preferredSlot, connector: this.connectors[preferredSlot] };
    }
    return { slot: '', connector: null };
  }

  _getCurrentConnector() {
    if (this.activeSlot && this.connectors[this.activeSlot] && this.connectors[this.activeSlot].status === 'connected') {
      return { slot: this.activeSlot, connector: this.connectors[this.activeSlot] };
    }
    return this._pickPhoneConnector();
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

  _sendPhoneWs(conn, text) {
    if (!conn || conn.status !== 'connected' || typeof conn.sendWsMessage !== 'function') return false;
    try {
      conn.sendWsMessage(text);
      return true;
    } catch (_) {
      return false;
    }
  }

  _currentDeviceIdForIpc() {
    const { connector } = this._getCurrentConnector();
    if (!connector) return '';
    const d = connector.deviceInfo || {};
    return String(d.appMobileDeviceId || d.mobileDeviceId || d.phoneBleId || connector.connectedDeviceId || '');
  }

  async checkVirtualCameraInstalled({ force = false } = {}) {
    if (process.platform !== 'win32') {
      this.driverCheck = {
        checked: true,
        installed: false,
        driverPathMissing: false,
        stalePath: '',
        friendlyName: VCAM_FRIENDLY_NAME,
        checkedAt: Date.now(),
      };
      return this.driverCheck;
    }
    if (this.driverCheck.checked && !force && Date.now() - (this.driverCheck.checkedAt || 0) < 30000) {
      return this.driverCheck;
    }
    const friendlyInstalled = await new Promise((resolve) => {
      execFile('reg', ['query', VCAM_CLSID_REG_KEY, '/v', 'FriendlyName'], { timeout: 3000, windowsHide: true }, (err, stdout) => {
        if (err) {
          resolve(false);
          return;
        }
        resolve(/FriendlyName/i.test(String(stdout || '')));
      });
    });
    let installed = friendlyInstalled;
    let driverPathMissing = false;
    let stalePath = '';
    if (friendlyInstalled) {
      const entries = await this._queryRegisteredFilterDllEntries();
      if (entries.length > 0 && entries.every((e) => !e.exists)) {
        installed = false;
        driverPathMissing = true;
        stalePath = entries[0].path;
      }
    }
    this.driverCheck = {
      checked: true,
      installed,
      driverPathMissing,
      stalePath,
      friendlyName: VCAM_FRIENDLY_NAME,
      checkedAt: Date.now(),
    };
    return this.driverCheck;
  }

  async installVirtualCameraDriver() {
    if (process.platform !== 'win32') {
      throw new Error('仅支持在 Windows 系统注册虚拟摄像头组件');
    }
    const dlls = CameraShareManager.resolveFilterDllPaths();
    const targets = [dlls.x64, dlls.x86].filter(Boolean);
    if (targets.length === 0) {
      throw new Error('未找到虚拟摄像头驱动 Filters.dll');
    }
    await this._runElevatedRegsvr32(targets, { uninstall: false });
    const check = await this.checkVirtualCameraInstalled({ force: true });
    this._emitState();
    return check;
  }

  async _runElevatedRegsvr32(targets, { uninstall = false } = {}) {
    const safeTargets = [];
    for (const raw of Array.isArray(targets) ? targets : []) {
      const s = String(raw || '').trim();
      if (!s || /[\r\n\0]/.test(s) || !path.isAbsolute(s)) continue;
      const resolved = path.resolve(s);
      if (!resolved.toLowerCase().endsWith('.dll') || !fs.existsSync(resolved)) continue;
      safeTargets.push(resolved);
    }
    if (!safeTargets.length) {
      throw new Error(uninstall ? '未找到可取消注册的虚拟摄像头驱动 Filters.dll' : '未找到虚拟摄像头驱动 Filters.dll');
    }
    const payloadB64 = Buffer.from(JSON.stringify(safeTargets), 'utf8').toString('base64');
    const regArgs = uninstall ? "'/u', '/s', $p" : "'/s', $p";
    const innerScript = [
      `$raw = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${payloadB64}'))`,
      '$paths = ConvertFrom-Json $raw',
      `foreach ($p in $paths) { & regsvr32.exe ${regArgs} }`,
    ].join('; ');
    const encodedInner = Buffer.from(innerScript, 'utf16le').toString('base64');
    const psCmd = `Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand','${encodedInner}') -Verb RunAs -Wait`;
    await new Promise((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], { timeout: 30000, windowsHide: true }, (err) => {
        if (err) {
          reject(new Error(`${uninstall ? '取消注册' : '注册'}虚拟摄像头组件失败或被取消: ${err.message}`));
          return;
        }
        resolve();
      });
    });
  }

  async _queryRegisteredFilterDllEntries() {
    if (process.platform !== 'win32') return [];
    const keys = [
      'HKLM\\SOFTWARE\\Classes\\CLSID\\{8E14549A-DB61-4309-AFA1-3578E927E933}\\InprocServer32',
      'HKLM\\SOFTWARE\\Classes\\WOW6432Node\\CLSID\\{8E14549A-DB61-4309-AFA1-3578E927E933}\\InprocServer32',
    ];
    const results = [];
    for (const key of keys) {
      const val = await new Promise((resolve) => {
        execFile('reg', ['query', key, '/ve'], { timeout: 3000, windowsHide: true }, (err, stdout) => {
          if (err) return resolve('');
          const m = String(stdout || '').match(/REG_(?:EXPAND_)?SZ\s+(.+)/i);
          resolve(m && m[1] ? m[1].trim().replace(/^"|"$/g, '') : '');
        });
      });
      if (val) {
        results.push({ key, path: val, exists: fs.existsSync(val) });
      }
    }
    return results;
  }

  async _queryRegisteredFilterDllPaths() {
    const entries = await this._queryRegisteredFilterDllEntries();
    return entries.filter((e) => e.exists).map((e) => e.path);
  }

  async uninstallVirtualCameraDriver() {
    if (process.platform !== 'win32') {
      throw new Error('仅支持在 Windows 系统取消注册虚拟摄像头组件');
    }
    if (this.running || this.starting) {
      this.stop('uninstall-driver');
    }
    const dlls = CameraShareManager.resolveFilterDllPaths();
    const regDlls = await this._queryRegisteredFilterDllPaths();
    const seen = new Set();
    const targets = [];
    for (const p of [dlls.x64, dlls.x86, ...regDlls]) {
      if (!p) continue;
      const norm = path.resolve(p).toLowerCase();
      if (seen.has(norm)) continue;
      seen.add(norm);
      targets.push(p);
    }
    if (targets.length === 0) {
      throw new Error('未找到可取消注册的虚拟摄像头驱动 Filters.dll');
    }
    await this._runElevatedRegsvr32(targets, { uninstall: true });
    const check = await this.checkVirtualCameraInstalled({ force: true });
    this._emitState();
    return check;
  }

  /**
   * Handle incoming 9199 WebSocket connection from `vCamera.exe` (`/shareCamera?hashId=shareCamera`).
   */
  _handleWsConnect(peer) {
    if (!peer) return;
    const isCameraWs = peer.pathname === '/shareCamera' || peer.hashId === SHARE_CAMERA_HASH_ID;
    if (!isCameraWs) return;

    this._wsPeer = peer;
    this._log('info', `vCamera IPC WebSocket 已接入 (${peer.url || '/shareCamera'})`);

    // Push initial camera options & running state=1 as soon as vCamera connects
    const devId = this._currentDeviceIdForIpc();
    this._sendIpcMsg('pc_set_vcam_option', JSON.stringify(this.config), devId);
    this._sendIpcMsg('pc_set_vcam_state', JSON.stringify({ state: this.paused ? 0 : 1 }), devId);

    peer.on('message', (rawText) => this._handleIpcMessage(rawText));
    peer.on('close', (code) => {
      if (this._wsPeer === peer) {
        this._wsPeer = null;
        this._log('info', `vCamera IPC WebSocket 已断开 (code=${code})`);
        this.vcamReady = false;
        this._emitState();
      }
    });
    peer.on('error', (err) => {
      this._log('warn', `vCamera IPC WebSocket 异常: ${err.message}`);
    });
  }

  _handleIpcMessage(rawText) {
    if (typeof rawText !== 'string' || !rawText) return;
    if (rawText.startsWith(MSG_PREFIX.HEARTBEAT)) {
      this._sendRaw(`${MSG_PREFIX.HEARTBEAT}${rawText.slice(MSG_PREFIX.HEARTBEAT.length)}`);
      return;
    }

    let packet = null;
    if (rawText.startsWith(MSG_PREFIX.MSG)) {
      packet = safeParseJson(rawText.slice(MSG_PREFIX.MSG.length));
    } else if (rawText.startsWith(MSG_PREFIX.RPC)) {
      packet = safeParseJson(rawText.slice(MSG_PREFIX.RPC.length));
    }
    if (!packet || !packet.name) return;

    const payload = typeof packet.payload === 'string' ? safeParseJson(packet.payload) || packet.payload : packet.payload;
    if (packet.name === 'pc_vcam_start') {
      this.vcamReady = true;
      this.viewPort = payload && Number(payload.view_port) > 0 ? Number(payload.view_port) : this.viewPort;
      this._log('info', `vCamera 就绪 (view_port=${this.viewPort || 0})`);
      const devId = this._currentDeviceIdForIpc();
      this._sendIpcMsg('pc_set_vcam_option', JSON.stringify(this.config), devId);
      this._emitState();
      return;
    }
    if (packet.name === 'phone_set_vcam_state') {
      const stateVal = payload && payload.state !== undefined ? Number(payload.state) : null;
      this._log('info', `vCamera 回调手机摄像头状态: ${JSON.stringify(payload)}`);
      if (stateVal === 0) this.paused = true;
      else if (stateVal === 1) this.paused = false;
      this._emitState();
      return;
    }
    if (packet.name === 'on_launch_time') {
      this._log('info', `vCamera 启动耗时统计: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}`);
    }
  }

  /**
   * Handle 10380 WS camera messages from phone (`PC_GET_CAMERA_STATUS:`, `PC_RESPONSE_CAMERA_AUTH:`, etc.).
   */
  handleDeviceMessage(slot, conn, rawMsg) {
    if (typeof rawMsg !== 'string' || !rawMsg) return;
    const slotSt = this._ensureSlotState(slot);
    if (conn && conn.deviceInfo && conn.deviceInfo.mobileDeviceId) {
      slotSt.mobileDeviceId = conn.deviceInfo.mobileDeviceId;
    }

    if (rawMsg.startsWith('PC_GET_CAMERA_STATUS:')) {
      const parsed = safeParseJson(rawMsg.slice('PC_GET_CAMERA_STATUS:'.length));
      if (!parsed) return;
      const enabled = Number(parsed.state) === 1;
      const wasDisabled = slotSt.cameraServerState === false;
      slotSt.cameraServerState = enabled;
      this._log('info', `${slot} 手机端摄像头共享权限状态: ${enabled ? '已开启' : '未开启'}`);
      if (enabled && this._pendingInvoke && this._pendingInvoke.slot === slot && wasDisabled) {
        const inv = this._pendingInvoke;
        this._pendingInvoke = null;
        this.start(slot, { from: inv.startFrom }).catch((err) => {
          this.lastError = err.message;
          this._emitState();
        });
      }
      this._emitState();
      return;
    }

    if (rawMsg.startsWith('PC_GET_CAMERA_CONFIG:')) {
      const parsed = safeParseJson(rawMsg.slice('PC_GET_CAMERA_CONFIG:'.length));
      if (!parsed) return;
      this.config = this._mergeConfig(this.config, parsed);
      this._saveConfig(this.config);
      this._log('info', `已同步手机端摄像头默认配置 (${slot}): ${JSON.stringify(this.config.normalCameraConfig)}`);
      if (this._wsPeer && this._wsPeer.open) {
        this._sendIpcMsg('pc_set_vcam_option', JSON.stringify(this.config), this._currentDeviceIdForIpc());
      }
      this._emitState();
      return;
    }

    if (rawMsg.startsWith('PC_GET_CAMERA_CAPABILITY:')) {
      const parsed = safeParseJson(rawMsg.slice('PC_GET_CAMERA_CAPABILITY:'.length));
      if (!parsed) return;
      this.capabilities = {
        normalCameraCapability: parsed.normalCameraCapability || parsed.normal || this.capabilities.normalCameraCapability,
        liveCameraCapability: parsed.liveCameraCapability || parsed.live || this.capabilities.liveCameraCapability,
      };
      this._log('info', `收到手机摄像头硬件能力列表 (${slot})`);
      this._emitState();
      return;
    }

    if (rawMsg.startsWith('PC_RESPONSE_CAMERA_AUTH:')) {
      const parsed = safeParseJson(rawMsg.slice('PC_RESPONSE_CAMERA_AUTH:'.length));
      if (!parsed) return;
      const authCode = Number(parsed.auth);
      const startFrom = String(parsed.start_from || DEFAULT_START_FROM);
      this.lastAuth = {
        code: authCode,
        startFrom,
        at: Date.now(),
        message: this._mapAuthCodeMessage(authCode),
      };
      this._log('info', `收到摄像头鉴权响应 (${slot}): auth=${authCode}, from=${startFrom}`);

      if (authCode === 1) {
        if (this.lastError) this.lastError = '';
        this._launchVCameraProcess(slot, conn, startFrom)
          .then((status) => {
            if (this._pendingAuth && this._pendingAuth.slot === slot) {
              const p = this._pendingAuth;
              this._pendingAuth = null;
              clearTimeout(p.timer);
              p.resolve(status);
            }
          })
          .catch((err) => {
            this.lastError = err.message;
            this.starting = false;
            this._emitState();
            if (this._pendingAuth && this._pendingAuth.slot === slot) {
              const p = this._pendingAuth;
              this._pendingAuth = null;
              clearTimeout(p.timer);
              p.reject(err);
            }
          });
      } else {
        const errMsg = this._mapAuthCodeMessage(authCode);
        this.lastError = errMsg;
        this.starting = false;
        this._emitState();
        if (this._pendingAuth && this._pendingAuth.slot === slot) {
          const p = this._pendingAuth;
          this._pendingAuth = null;
          clearTimeout(p.timer);
          p.reject(new Error(errMsg));
        }
      }
      return;
    }

    if (rawMsg.startsWith('PHONE_TO_PC_CAMERA_RUN_STATE:')) {
      const parsed = safeParseJson(rawMsg.slice('PHONE_TO_PC_CAMERA_RUN_STATE:'.length));
      if (!parsed) return;
      const state = Number(parsed.state);
      if (state === 0) {
        this.paused = true;
        this._log('info', `${slot} 手机端暂停了摄像头画面`);
      } else if (state === 1) {
        this.paused = false;
        this._log('info', `${slot} 手机端已恢复摄像头画面`);
      } else if (state === 2) {
        this._log('info', `${slot} 手机端停止了摄像头共享`);
        this.stop('phone-stop');
        return;
      }
      this._emitState();
    }
  }

  _mapAuthCodeMessage(code) {
    switch (Number(code)) {
      case 1:
        return '已授权摄像头共享';
      case 0:
      case 2:
        return '请在手机端弹窗同意使用摄像头共享，或确认手机端功能开关已开启';
      case 31:
        return '手机端尚未授予相机权限，请在手机「设置/多设备互联」中开启相机权限';
      case 32:
        return '手机处于锁屏状态，请先解锁手机后重试';
      default:
        return `手机端拒绝了摄像头共享请求 (auth=${code})`;
    }
  }

  async _launchVCameraProcess(slot, conn, startFrom = DEFAULT_START_FROM) {
    if (!this.exePath || !fs.existsSync(this.exePath)) {
      throw new Error('未找到摄像头共享组件 vCamera.exe');
    }
    if (!conn || conn.status !== 'connected') {
      throw new Error('手机尚未连接，无法启动摄像头共享');
    }

    if (this._child && !this._child.killed && this.activeSlot === slot && this.running) {
      if (this._wsPeer && this._wsPeer.open) {
        this._sendIpcMsg('pc_set_vcam_state', JSON.stringify({ state: 1 }), this._currentDeviceIdForIpc());
        this.paused = false;
        this._emitState();
      }
      return this.getStatus();
    }

    if (this._child) {
      this._terminateChild();
    }

    this._launchToken += 1;
    const tokenAtLaunch = this._launchToken;
    this._syncPcsuiteCameraConfig(this.config);
    const snap = conn.getSnapshot();
    const args = CameraShareManager.buildArgs(snap, { moduleName: SHARE_CAMERA_HASH_ID });
    this._log('info', `正在启动虚拟摄像头推流进程: ${path.basename(this.exePath)} (${snap.ip}:${(Number(snap.port) || 10380) + 1})`);

    const child = spawn(this.exePath, args, {
      cwd: path.dirname(this.exePath),
      stdio: 'ignore',
      windowsHide: true,
    });
    this._child = child;
    this.activeSlot = slot;
    this.running = true;
    this.starting = false;
    this.paused = false;
    this.startFrom = startFrom || DEFAULT_START_FROM;

    // Also push latest camera config to phone
    this._sendPhoneWs(conn, `PC_UPDATE_CAMERA_PARA:${JSON.stringify(this.config)}`);

    child.on('exit', (code, signal) => {
      if (this._launchToken !== tokenAtLaunch) return;
      this._log('info', `vCamera.exe 已退出 (code=${code}, signal=${signal || 'none'})`);
      this._cleanupRuntimeState();
      this._emitState();
    });
    child.on('error', (err) => {
      if (this._launchToken !== tokenAtLaunch) return;
      this.lastError = `vCamera 启动失败: ${err.message}`;
      this._log('error', this.lastError);
      this._cleanupRuntimeState();
      this._emitState();
    });

    this._emitState();
    return this.getStatus();
  }

  _terminateChild() {
    if (this._wsPeer && this._wsPeer.open) {
      try {
        const devId = this._currentDeviceIdForIpc();
        this._sendIpcMsg('pc_set_vcam_state', JSON.stringify({ state: 0 }), devId);
        this._sendRaw(`${MSG_PREFIX.CLOSE}${JSON.stringify({ deviceId: devId })}`);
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

  _cleanupRuntimeState() {
    this._child = null;
    this.running = false;
    this.starting = false;
    this.paused = false;
    this.vcamReady = false;
    this.viewPort = 0;
    this.activeSlot = '';
  }

  /**
   * Handle 9199 HTTP `/invokeShareCamera` called by Windows DirectShow `Filters.dll`
   * when OBS / Tencent Meeting / WeChat / Chromium opens "vivo办公套件摄像头".
   */
  async handleInvokeShareCamera(body = {}) {
    const startFrom = String((body && body.start_from) || DEFAULT_START_FROM);
    const { slot, connector } = this._pickPhoneConnector(this.activeSlot);
    if (!connector) {
      this._pendingInvoke = { slot: 'phone', startFrom, isFirst: Number(body.isFirst || 0), createdAt: Date.now() };
      return { isPhoneConnected: 2, msg: '未连接手机' };
    }

    if (this.running && this._child && !this._child.killed) {
      if (this._wsPeer && this._wsPeer.open) {
        this._sendIpcMsg('pc_set_vcam_state', JSON.stringify({ state: 1 }), this._currentDeviceIdForIpc());
        this.paused = false;
      }
      this._emitState();
      return { isPhoneConnected: 1, msg: '' };
    }

    this._log('info', `收到第三方软件调用虚拟摄像头 (${startFrom}) -> 请求 ${slot} 授权开启`);
    const slotSt = this._ensureSlotState(slot);
    if (slotSt.cameraServerState === false) {
      this._pendingInvoke = { slot, startFrom, isFirst: 0, createdAt: Date.now() };
      this._sendPhoneWs(connector, 'PC_ENABLE_CAMERA_AUTH:');
    }
    const payload = {
      share_mode: this.config.cameraShareMode || 1,
      start_from: startFrom,
      isFirst: body && body.isFirst !== undefined ? Number(body.isFirst) : 1,
    };
    this.starting = true;
    this.startFrom = startFrom;
    this._sendPhoneWs(connector, `PC_REQUEST_CAMERA_AUTH:${JSON.stringify(payload)}`);
    this._emitState();
    return { isPhoneConnected: 1, msg: '' };
  }

  /**
   * Handle 9199 HTTP `/updateShareCameraUsers` called by `Filters.dll` or `vCamera_core.dll`.
   */
  handleUpdateShareCameraUsers(rawBody = '') {
    let parsed = typeof rawBody === 'string' ? safeParseJson(rawBody) : rawBody;
    if (!parsed || typeof parsed !== 'object') parsed = { app_list: [] };
    const list = Array.isArray(parsed.app_list) ? parsed.app_list.map(String).filter(Boolean) : [];
    this.thirdPartyApps = list;

    const { connector } = this._getCurrentConnector();
    if (list.length === 0) {
      this._pendingInvoke = null;
      if (connector && !this.running) {
        this._sendPhoneWs(connector, 'PC_THIRD_PARTY_APP_EMPTY:');
      }
    } else if (connector) {
      this._sendPhoneWs(connector, `PC_THIRD_PARTY_APP:${JSON.stringify({ app_list: list })}`);
    }
    this._emitState();
    return { app_list: list };
  }

  /**
   * Request camera authorization on phone and launch `vCamera.exe`.
   */
  async start(preferredSlot = '', { from = DEFAULT_START_FROM, timeoutMs = 15000 } = {}) {
    const { slot, connector } = this._pickPhoneConnector(preferredSlot);
    if (!connector) {
      throw new Error('请先连接一台 vivo 手机后再开启摄像头共享');
    }
    if (!this.exePath || !fs.existsSync(this.exePath)) {
      throw new Error('未找到摄像头共享组件 vCamera.exe');
    }

    if (this.running && this._child && !this._child.killed && this.activeSlot === slot) {
      if (this._wsPeer && this._wsPeer.open) {
        this._sendIpcMsg('pc_set_vcam_state', JSON.stringify({ state: 1 }), this._currentDeviceIdForIpc());
        this.paused = false;
        this._emitState();
      }
      return this.getStatus();
    }

    if (this._pendingAuth) {
      clearTimeout(this._pendingAuth.timer);
      this._pendingAuth.reject(new Error('已有新的摄像头开启请求'));
      this._pendingAuth = null;
    }

    this.lastError = '';
    this.starting = true;
    this.activeSlot = slot;
    this.startFrom = from || DEFAULT_START_FROM;
    this._emitState();

    const authReq = {
      share_mode: this.config.cameraShareMode || 1,
      start_from: this.startFrom,
      isFirst: 1,
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this._pendingAuth && this._pendingAuth.slot === slot) {
          this._pendingAuth = null;
          this.starting = false;
          this.lastError = '等待手机端摄像头授权响应超时，请确认手机解锁且「共享摄像头」开关已打开';
          this._emitState();
          reject(new Error(this.lastError));
        }
      }, timeoutMs);

      this._pendingAuth = { slot, resolve, reject, timer, startFrom: this.startFrom };
      const sent = this._sendPhoneWs(connector, `PC_REQUEST_CAMERA_AUTH:${JSON.stringify(authReq)}`);
      if (!sent) {
        clearTimeout(timer);
        this._pendingAuth = null;
        this.starting = false;
        const err = new Error('手机 WebSocket 通道未就绪，无法发起摄像头授权');
        this.lastError = err.message;
        this._emitState();
        reject(err);
      } else {
        this._log('info', `已向 ${slot} 发送 PC_REQUEST_CAMERA_AUTH，等待手机端确认...`);
      }
    });
  }

  requestEnableOnPhone(preferredSlot = '') {
    const { slot, connector } = this._pickPhoneConnector(preferredSlot);
    if (!connector) {
      throw new Error('请先连接手机后再请求开启摄像头共享权限');
    }
    const ok = this._sendPhoneWs(connector, 'PC_ENABLE_CAMERA_AUTH:');
    if (!ok) {
      throw new Error('手机 WebSocket 通道未连接');
    }
    this._log('info', `已通知 ${slot} 打开手机端摄像头共享开关 (PC_ENABLE_CAMERA_AUTH)`);
    return { slot, sent: true };
  }

  setPaused(paused) {
    const nextPaused = Boolean(paused);
    this.paused = nextPaused;
    if (this._wsPeer && this._wsPeer.open) {
      this._sendIpcMsg('pc_set_vcam_state', JSON.stringify({ state: nextPaused ? 0 : 1 }), this._currentDeviceIdForIpc());
    }
    this._log('info', nextPaused ? '已暂停摄像头共享画面' : '已恢复摄像头共享画面');
    this._emitState();
    return this.getStatus();
  }

  stop(reason = 'user') {
    if (this._pendingAuth) {
      clearTimeout(this._pendingAuth.timer);
      this._pendingAuth.reject(new Error('摄像头共享已停止'));
      this._pendingAuth = null;
    }
    this._pendingInvoke = null;

    const { connector } = this._getCurrentConnector();
    if (connector && this.running) {
      this._sendPhoneWs(connector, 'PC_THIRD_PARTY_APP_EMPTY:');
    }

    const hadProcess = Boolean(this._child || this.running || this.starting);
    this._launchToken += 1;
    this._terminateChild();
    this._cleanupRuntimeState();
    if (hadProcess) {
      this._log('info', `摄像头共享已停止 (reason=${reason})`);
    }
    this._emitState();
    return this.getStatus();
  }

  updateConfig(patch = {}) {
    this.config = this._mergeConfig(this.config, patch);
    this._saveConfig(this.config);

    const { connector } = this._getCurrentConnector();
    if (connector) {
      this._sendPhoneWs(connector, `PC_UPDATE_CAMERA_PARA:${JSON.stringify(this.config)}`);
    }
    if (this._wsPeer && this._wsPeer.open) {
      this._sendIpcMsg('pc_set_vcam_option', JSON.stringify(this.config), this._currentDeviceIdForIpc());
    }
    this._log(
      'info',
      `更新摄像头参数: 镜头=${this.config.normalCameraConfig.cameraType}, 分辨率=${this.config.normalCameraConfig.streamInfo.width}x${this.config.normalCameraConfig.streamInfo.height}, 帧率=${this.config.normalCameraConfig.frameRate}fps, 码率档位=${this.config.normalCameraConfig.bitRate}, 镜像=${this.config.normalCameraConfig.videoMirrored}`
    );
    this._emitState();
    return this.getStatus();
  }

  resetEffects(preferredSlot = '') {
    const { connector } = this._pickPhoneConnector(preferredSlot);
    if (!connector) throw new Error('请先连接手机');
    this._sendPhoneWs(connector, 'PC_TO_PHONE_RESET_EFFECT_PARAM:');
    return { ok: true };
  }

  onConnectorDisconnected(slot) {
    if (this.slotStates[slot]) {
      this.slotStates[slot].cameraServerState = null;
    }
    if (this.activeSlot === slot || (this._pendingAuth && this._pendingAuth.slot === slot)) {
      this.stop('device-disconnected');
    } else {
      this._emitState();
    }
  }

  getStatus() {
    const { slot: phoneSlot, connector: phoneConn } = this._pickPhoneConnector(this.activeSlot);
    const phoneState = phoneSlot ? this.slotStates[phoneSlot] || {} : {};
    return {
      available: Boolean(this.exePath && fs.existsSync(this.exePath)),
      exePath: this.exePath || '',
      friendlyName: VCAM_FRIENDLY_NAME,
      driverInstalled: Boolean(this.driverCheck.installed),
      driverChecked: Boolean(this.driverCheck.checked),
      driverPathMissing: Boolean(this.driverCheck.driverPathMissing),
      staleDriverPath: this.driverCheck.stalePath || '',
      running: Boolean(this.running),
      starting: Boolean(this.starting),
      paused: Boolean(this.paused),
      vcamReady: Boolean(this.vcamReady),
      ipcConnected: Boolean(this._wsPeer && this._wsPeer.open),
      viewPort: this.viewPort || 0,
      activeSlot: this.activeSlot || '',
      phoneSlot: phoneSlot || '',
      phoneConnected: Boolean(phoneConn && phoneConn.status === 'connected'),
      cameraServerState: phoneState.cameraServerState !== undefined ? phoneState.cameraServerState : null,
      startFrom: this.startFrom || '',
      thirdPartyApps: [...this.thirdPartyApps],
      lastAuth: this.lastAuth,
      lastError: this.lastError || '',
      config: this.config,
      capabilities: this.capabilities,
    };
  }
}

module.exports = {
  CameraShareManager,
  SHARE_CAMERA_HASH_ID,
  VCAM_FRIENDLY_NAME,
  buildDefaultConfig,
  normalizeSingleCameraModeConfig,
};
