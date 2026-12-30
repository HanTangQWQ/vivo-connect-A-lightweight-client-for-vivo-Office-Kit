'use strict';

const EventEmitter = require('events');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const http = require('http');
const https = require('https');
const os = require('os');
const { SimpleWebSocket } = require('./ws-client');
const { inferAdbDeviceType, inferDeviceFormFactor, isPadModelHint } = require('./adb-manager');

const ERROR_CODE_MAP = {
  '0000': '成功',
  '0004': '手机端拒绝了本次连接请求',
  '0007': '手机当前处于锁屏状态，请先解锁手机后重试',
  '0009': '手机正在忙或已连接其他电脑，请先断开后重试',
  '0010': '手机端未同意隐私协议或授权弹窗被拒绝',
  '0016': '手机端确认授权超时，请在手机屏幕上点击允许',
  '0020': '手机传输通道正被占用',
};

function randomAlnum(len = 4) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

/**
 * Generate vivo pcsuite connectToken: SHA256(localIp + randomStr(4)).
 * @param {string} [localIp]
 * @returns {string}
 */
function generateToken(localIp) {
  return crypto
    .createHash('sha256')
    .update(`${localIp || '127.0.0.1'}${randomAlnum(4)}`)
    .digest('hex');
}

function getLocalIpv4s() {
  const result = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254.')) {
        result.push(item.address);
      }
    }
  }
  result.sort((a, b) => (a.startsWith('198.18.') ? 1 : 0) - (b.startsWith('198.18.') ? 1 : 0));
  return result;
}

function isTlsFallbackError(err) {
  if (!err) return false;
  const msg = `${err.code || ''} ${err.message || ''}`;
  return /WRONG_VERSION_NUMBER|EPROTO|ECONNRESET|ERR_SSL|SSL|TLS|socket hang up|packet length too long/i.test(msg);
}

let _cachedPcDeviceId = '';

/**
 * Resolve the official pcsuite newDeviceId on Windows:
 * SHA256(lowercase HKLM MachineGuid) + Win32_ComputerSystemProduct.UUID.
 * @returns {string}
 */
function resolveOfficialPcDeviceId() {
  if (_cachedPcDeviceId) return _cachedPcDeviceId;
  if (process.platform === 'win32') {
    try {
      const regOut = execFileSync(
        'REG.exe',
        ['QUERY', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
        { encoding: 'utf8', timeout: 2500, windowsHide: true }
      );
      const regMatch = regOut.match(/REG_SZ\s+([^\r\n]+)/i);
      if (regMatch && regMatch[1]) {
        const machineGuid = regMatch[1].trim().toLowerCase();
        const hashHex = crypto.createHash('sha256').update(machineGuid).digest('hex');
        const uuidPattern = /[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}/i;
        let uuid = '';
        try {
          const hwOut = execFileSync(
            'REG.exe',
            ['QUERY', 'HKEY_LOCAL_MACHINE\\SYSTEM\\HardwareConfig', '/v', 'LastConfig'],
            { encoding: 'utf8', timeout: 2500, windowsHide: true }
          );
          const m = hwOut.match(uuidPattern);
          if (m) uuid = m[0].trim().toUpperCase();
        } catch (_) {
          // fallback to wmic below
        }
        if (!uuid) {
          try {
            const wmicOut = execFileSync('wmic', ['csproduct', 'get', 'UUID'], {
              encoding: 'utf8',
              timeout: 3500,
              windowsHide: true,
            });
            const m = wmicOut.match(uuidPattern);
            if (m) uuid = m[0].trim().toUpperCase();
          } catch (_) {
            // ignore wmic failure
          }
        }
        if (uuid) {
          _cachedPcDeviceId = `${hashHex}${uuid}`;
          return _cachedPcDeviceId;
        }
      }
    } catch (_) {
      // fallback below
    }
  }
  _cachedPcDeviceId = crypto
    .createHash('sha256')
    .update(`${os.hostname()}-${os.platform()}-${os.arch()}`)
    .digest('hex')
    .slice(0, 16);
  return _cachedPcDeviceId;
}

/**
 * Implements the unified port 10380 handshake (/version -> /base-info -> /ws/heart-beat).
 */
function parseStorageSizeToBytes(raw) {
  if (raw === null || raw === undefined || raw === '') return 0;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 1024 * 1024 * 1024) : 0;
  }
  const s = String(raw).trim();
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(tb|t|gb|g|mb|m|kb|k|b)?$/i);
  if (!m) return 0;
  const val = parseFloat(m[1]);
  if (!Number.isFinite(val) || val <= 0) return 0;
  const unit = (m[2] || 'gb').toLowerCase();
  let mult = 1024 * 1024 * 1024;
  if (unit === 'tb' || unit === 't') mult = 1024 * 1024 * 1024 * 1024;
  else if (unit === 'mb' || unit === 'm') mult = 1024 * 1024;
  else if (unit === 'kb' || unit === 'k') mult = 1024;
  else if (unit === 'b') mult = 1;
  return Math.round(val * mult);
}

function normalizeDeviceStorageInfo(deviceInfo) {
  if (!deviceInfo || typeof deviceInfo !== 'object') return deviceInfo;
  if (!(Number(deviceInfo.totalByte) > 0)) {
    const rawTotal =
      deviceInfo.totalStorage ?? deviceInfo.romTotal ?? deviceInfo.storageTotal ?? deviceInfo.totalSpace;
    const totalBytes = parseStorageSizeToBytes(rawTotal);
    if (totalBytes > 0) deviceInfo.totalByte = totalBytes;
  }
  if (!(Number(deviceInfo.availableByte) > 0)) {
    const rawAvail =
      deviceInfo.availableStorage ?? deviceInfo.availStorage ?? deviceInfo.freeSpace;
    const availBytes = parseStorageSizeToBytes(rawAvail);
    if (availBytes > 0) deviceInfo.availableByte = availBytes;
  }
  return deviceInfo;
}

class VivoConnector extends EventEmitter {
  constructor() {
    super();
    this.pcDeviceId = resolveOfficialPcDeviceId();
    this._connectSeq = 0;
    this.resetState();
  }

  resetState() {
    if (this._pendingWs) {
      const pws = this._pendingWs;
      this._pendingWs = null;
      try {
        pws.close(1000, 'reset');
      } catch (_) {}
    }
    this.status = 'disconnected'; // disconnected | connecting | connected | error
    this.mode = '';
    this.serial = '';
    this.ip = '';
    this.port = 10380;
    this.scheme = 'https';
    this.wsScheme = 'wss';
    this.token = '';
    this.connectionId = '';
    this.connectedAt = null;
    this.connectDurationMs = null;
    this.heartbeatCount = 0;
    this.lastHeartbeatAt = null;
    this.lastError = '';
    this.versionInfo = null;
    this.deviceInfo = null;
    this.deviceType = '';
    this.connectedDeviceId = '';
    this.hardwareId = '';
    this.isAdbOnly = false;
    this.capabilities = null;
    this.steps = this._createInitialSteps();
    this.ws = null;
    this._pendingWs = null;
    this._heartbeatTimer = null;
    this._adbManager = null;
    this._vivoesBridge = null;
    this._deviceId = '';
    this._pingedIp = '';
  }

  _createInitialSteps() {
    return [
      { id: 'prepare', label: '1. 通道准备', status: 'idle', detail: '' },
      { id: 'version', label: '2. 版本校验 /version', status: 'idle', detail: '' },
      { id: 'baseinfo', label: '3. 设备握手 /base-info', status: 'idle', detail: '' },
      { id: 'websocket', label: '4. 控制信道 /ws/heart-beat', status: 'idle', detail: '' },
      { id: 'heartbeat', label: '5. 心跳在线保活', status: 'idle', detail: '' },
    ];
  }

  _log(level, tag, message) {
    const entry = {
      time: new Date().toISOString(),
      level,
      tag,
      message,
    };
    this.emit('log', entry);
  }

  _setStep(stepId, status, detail = '') {
    const step = this.steps.find((s) => s.id === stepId);
    if (step) {
      step.status = status;
      step.detail = detail;
    }
    this.emit('step', { stepId, status, detail, steps: this.steps });
  }

  _emitState() {
    this.emit('state', this.getSnapshot());
  }

  getSnapshot() {
    return {
      status: this.status,
      mode: this.mode,
      serial: this.serial,
      ip: this.ip,
      port: this.port,
      scheme: this.scheme,
      wsScheme: this.wsScheme,
      token: this.token,
      connectionId: this.connectionId,
      connectedDeviceId: this.connectedDeviceId,
      hardwareId: this.hardwareId,
      isAdbOnly: this.isAdbOnly,
      capabilities: this.capabilities,
      pcDeviceId: this.pcDeviceId,
      connectedAt: this.connectedAt,
      connectDurationMs: this.connectDurationMs,
      heartbeatCount: this.heartbeatCount,
      lastHeartbeatAt: this.lastHeartbeatAt,
      lastError: this.lastError,
      versionInfo: this.versionInfo,
      deviceInfo: this.deviceInfo,
      deviceType: this.deviceType,
      steps: this.steps,
    };
  }

  /**
   * Perform HTTP or HTTPS JSON request (self-signed certs accepted).
   */
  requestJson({ scheme, ip, port, path, method = 'POST', headers = {}, body = null, timeout = 5000 }) {
    return new Promise((resolve, reject) => {
      const payload = body !== null && body !== undefined
        ? (typeof body === 'string' ? body : JSON.stringify(body))
        : '';

      const reqHeaders = Object.assign(
        {
          Accept: 'application/json, text/plain, */*',
        },
        headers
      );
      if (payload && !reqHeaders['Content-Type']) {
        reqHeaders['Content-Type'] = 'application/json';
      }
      if (payload) {
        reqHeaders['Content-Length'] = Buffer.byteLength(payload);
      }

      const lib = scheme === 'https' ? https : http;
      const reqOpts = {
        hostname: ip,
        port,
        path,
        method,
        headers: reqHeaders,
        timeout,
      };
      if (scheme === 'https') {
        reqOpts.rejectUnauthorized = false;
      }

      const req = lib.request(reqOpts, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const rawText = Buffer.concat(chunks).toString('utf8');
          let data = rawText;
          try {
            data = rawText ? JSON.parse(rawText) : {};
          } catch (_) {
            // keep raw string if response is plain text
          }
          resolve({ statusCode: res.statusCode, headers: res.headers, data, rawText });
        });
      });

      req.on('timeout', () => {
        req.destroy(new Error(`HTTP 请求超时 (${timeout}ms)`));
      });
      req.on('error', reject);

      if (payload) req.write(payload);
      req.end();
    });
  }

  /**
   * Send request with automatic HTTPS -> HTTP fallback when preferredScheme === 'auto'.
   */
  async requestWithTlsFallback(opts, preferredScheme = 'auto') {
    if (preferredScheme === 'http' || preferredScheme === 'https') {
      const res = await this.requestJson(Object.assign({}, opts, { scheme: preferredScheme }));
      return { res, usedScheme: preferredScheme };
    }

    try {
      const res = await this.requestJson(Object.assign({}, opts, { scheme: 'https' }));
      return { res, usedScheme: 'https' };
    } catch (err) {
      if (!isTlsFallbackError(err)) throw err;
      this._log('warn', 'TLS', `HTTPS 请求 ${opts.path} 失败 (${err.message})，自动降级为 HTTP 重试`);
      const res = await this.requestJson(Object.assign({}, opts, { scheme: 'http' }));
      return { res, usedScheme: 'http' };
    }
  }

  _mapBusinessError(respData, actionName) {
    const code = respData && respData.code ? String(respData.code) : '';
    const hint = ERROR_CODE_MAP[code] || (respData && (respData.msg || respData.message)) || '未知业务错误';
    return new Error(`${actionName} 失败 [code=${code || 'unknown'}]: ${hint}`);
  }

  /**
   * Execute full connection flow (USB or LAN/Direct IP) -> 10380 handshake -> WSS heartbeat.
   * @param {object} params
   */
  async connect({
    mode,
    ip,
    port = 10380,
    token,
    serial = '',
    deviceId = '',
    deviceType = '',
    connectType = '',
    isConnected = true,
    pcBleId = '',
    openid = '',
    pcLoginAccount = '',
    eventId = '',
    adbManager = null,
    deviceHint = null,
    preQueriedDeviceInfo = null,
    vivoesBridge = null,
    preferredScheme = 'auto',
    maxAttempts: requestedMaxAttempts = 0,
  }) {
    await this.disconnect(true);

    const seq = ++this._connectSeq;
    const startedAt = Date.now();
    const localIps = getLocalIpv4s();
    const effectiveToken = (token && String(token).trim()) || generateToken(localIps[0] || '127.0.0.1');
    const connectionId = `${randomAlnum(4)}_${startedAt}`;

    this.status = 'connecting';
    this.mode = mode;
    this.serial = serial || '';
    this.ip = String(ip || '').split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean)[0] || '';
    this.port = Number(port) || 10380;
    this.token = effectiveToken;
    this.connectionId = connectionId;
    this.connectedDeviceId = deviceId || '';
    this.hardwareId = (deviceHint && deviceHint.hardwareId) || '';
    this.isAdbOnly = mode === 'adb';
    this.capabilities = null;
    this.lastError = '';
    this.steps = this._createInitialSteps();
    this._adbManager = adbManager || null;
    this._vivoesBridge = vivoesBridge || null;
    this._deviceId = deviceId || '';
    this._emitState();

    const ensureActive = () => {
      if (seq !== this._connectSeq) {
        throw new Error('连接已被取消或被新连接替换');
      }
    };

    try {
      if (mode === 'adb') {
        if (!adbManager || !serial) throw new Error('通用 ADB 连接缺少设备序列号');
        this._setStep('prepare', 'running', `读取通用 ADB 设备信息 (${serial})`);
        const info = preQueriedDeviceInfo && typeof preQueriedDeviceInfo === 'object'
          ? preQueriedDeviceInfo
          : typeof adbManager.queryDeviceInfo === 'function'
            ? await adbManager.queryDeviceInfo(serial, deviceHint)
            : {
              mobileDeviceName: (deviceHint && deviceHint.model) || serial,
              mobileBrand: (deviceHint && deviceHint.brandLabel) || (deviceHint && deviceHint.brand) || 'Android',
              brand: (deviceHint && deviceHint.brand) || '',
              brandLabel: (deviceHint && deviceHint.brandLabel) || '',
              product: (deviceHint && deviceHint.rawModel) || (deviceHint && deviceHint.model) || '',
              androidVersion: (deviceHint && deviceHint.androidVersion) || '',
              sdkVer: (deviceHint && deviceHint.sdkVer) || null,
              deviceType: (deviceHint && deviceHint.deviceType) || deviceType || 'phone',
              widthPixels: 0,
              heightPixels: 0,
              totalByte: 0,
              availableByte: 0,
              innerRoot: '/storage/emulated/0',
              mobileDeviceId: (deviceHint && deviceHint.hardwareId) || serial,
              serial,
              hardwareId: (deviceHint && deviceHint.hardwareId) || '',
              wlanIp: '',
              isGenericAdb: true,
              isVivoBrand: false,
            };
        ensureActive();

        this.isAdbOnly = true;
        this.scheme = 'adb';
        this.wsScheme = 'adb';
        this.port = 0;
        this.ip = info.wlanIp || '';
        this.hardwareId = info.hardwareId || '';
        this.connectedDeviceId = info.hardwareId || serial;
        this.deviceInfo = info;
        const resolvedType = String(info.deviceType || deviceType || '').toLowerCase();
        this.deviceType = resolvedType === 'pad' || resolvedType === 'tablet' ? 'pad' : 'phone';
        if (!this.deviceInfo.formFactor) {
          const formInfo = inferDeviceFormFactor({
            vivoDeviceType: resolvedType,
            marketName: this.deviceInfo.mobileDeviceName || '',
            model: this.deviceInfo.product || '',
            product: this.deviceInfo.product || '',
            widthPixels: this.deviceInfo.widthPixels || 0,
            heightPixels: this.deviceInfo.heightPixels || 0,
          });
          this.deviceInfo.formFactor = formInfo.formFactor;
          this.deviceInfo.foldState = formInfo.foldState;
        }
        this.capabilities = {
          protocol: 'adb',
          adb: true,
          mirrorAdb: true,
          mirror10381: false,
          extScreen: false,
          pcMode: false,
          keyMouse: false,
          cameraShare: false,
          fileManager10380: false,
          clipboard10380: false,
          taskRelay: false,
        };

        this._setStep('prepare', 'ok', `ADB 通道就绪 (${serial})`);
        this._setStep('version', 'ok', '通用 ADB 模式 (跳过 10380 握手)');
        this._setStep(
          'baseinfo',
          'ok',
          `${info.mobileDeviceName || serial} (${info.mobileBrand || 'Android'} / Android ${info.androidVersion || '?'})`
        );
        this._setStep('websocket', 'ok', '无需 10380 长连接');
        this._setStep('heartbeat', 'ok', '由 ADB 设备状态轮询保活');

        this.connectedAt = Date.now();
        this.connectDurationMs = this.connectedAt - startedAt;
        this.status = 'connected';
        this._log('info', 'ADB', `通用 ADB 设备已连接: ${info.mobileDeviceName} (${info.mobileBrand || 'Android'}, ${serial})`);
        this._emitState();
        this.emit('connected', this.getSnapshot());
        return this.getSnapshot();
      }

      // Step 1: Prepare transport channel
      const stepLabel = mode === 'usb'
        ? `准备 ADB 通道 (${serial})`
        : mode === 'es-preconnect'
          ? `通过 vivoesService PreConnect 唤醒设备 (${deviceId})...`
          : mode === 'es-ssdp'
            ? `通过 vivoesService 唤醒局域网设备 (${deviceId})...`
            : mode === 'es-ble'
              ? `通过 vivoesService 蓝牙/P2P 唤醒设备 (${deviceId})...`
              : mode === 'passive'
                ? `手机主动建链 (${ip}:${this.port})`
                : `目标 ${ip}:${this.port}`;
      this._setStep('prepare', 'running', stepLabel);

      if (mode === 'usb') {
        if (!adbManager || !serial) throw new Error('USB 连接缺少 ADB 设备序列号');
        const prep = await adbManager.prepareUsbConnection(serial, {
          token: effectiveToken,
          pcName: os.hostname(),
          connectionId,
          onLog: (lvl, msg) => this._log(lvl, 'ADB', msg.replace(/^\[ADB\]\s*/, '')),
        });
        ensureActive();
        this.ip = '127.0.0.1';
        this.port = prep.localPort;
        this._setStep('prepare', 'ok', `127.0.0.1:${this.port} (ADB 转发就绪)`);
      } else if (mode === 'es-preconnect') {
        if (!vivoesBridge || !deviceId) throw new Error('PreConnect 唤醒缺少 vivoesBridge 或 deviceId');
        this._log('info', 'ES-PRE', `向 vivoesService 发送 preconnect_connect (${deviceId})，等待返回手机 IP...`);
        const wake = await vivoesBridge.connectPreconnect({
          deviceId,
          connectType,
          isConnected,
          connectionId,
          token: effectiveToken,
          onLog: (lvl, msg) => this._log(lvl, 'ES-PRE', msg),
        });
        ensureActive();
        this.ip = wake.ip;
        this.port = 10380;
        this._log('info', 'ES-PRE', `PreConnect 建链就绪，获取到设备 IP: ${this.ip}`);
        this._setStep('prepare', 'ok', `${this.ip}:${this.port} (PreConnect 已唤醒)`);
      } else if (mode === 'es-ssdp') {
        if (!vivoesBridge || !deviceId) throw new Error('SSDP 唤醒缺少 vivoesBridge 或 deviceId');
        this._log('info', 'ES', `向 vivoesService 发送 connectSSDP，等待手机端同意并拉起 10380 服务...`);
        const wake = await vivoesBridge.connectSsdp(deviceId, effectiveToken, 45000, (lvl, msg) => {
          this._log(lvl, 'ES-SSDP', msg);
        });
        ensureActive();
        this.ip = wake.ip;
        this.port = 10380;
        this._log('info', 'ES', `手机已响应唤醒，获取到局域网 IP: ${this.ip}`);
        this._setStep('prepare', 'ok', `${this.ip}:${this.port} (SSDP 已唤醒)`);
      } else if (mode === 'es-ble') {
        if (!vivoesBridge || !deviceId) throw new Error('BLE 唤醒缺少 vivoesBridge 或 deviceId');
        this._log('info', 'ES', `向 vivoesService 发送蓝牙 connect，等待手机端建链并返回 IP...`);
        const wake = await vivoesBridge.connectBle(deviceId, connectionId, effectiveToken);
        ensureActive();
        this.ip = wake.ip;
        this.port = 10380;
        this._log('info', 'ES', `蓝牙/P2P 建链成功，获取到设备 IP: ${this.ip}`);
        this._setStep('prepare', 'ok', `${this.ip}:${this.port} (BLE/P2P 已唤醒)`);
      } else if (mode === 'passive') {
        if (!this.ip) throw new Error('手机回调缺少 IP 地址');
        this._log('info', 'CONN', `收到手机主动发起的连接请求 (${this.ip}:${this.port})，开始握手...`);
        this._setStep('prepare', 'ok', `${this.ip}:${this.port} (手机主动连接)`);
      } else {
        if (!this.ip) throw new Error('请输入手机/平板局域网 IP 地址');
        this._setStep('prepare', 'ok', `${this.ip}:${this.port}`);
      }

      // Step 2: POST /version (with retry while phone service finishes booting)
      this._setStep('version', 'running', `请求 ${this.ip}:${this.port}/version`);
      const versionBody = {
        version: '7.0.6',
        connBaseVersionCode: 1155,
        pcSuiteVersionCode: 70007,
        timestamp: Date.now(),
        connectionId,
        pcDeviceId: this.pcDeviceId,
        isAutoConnect: false,
        token: effectiveToken,
        isOversea: false,
        pcOsType: os.platform(),
        pcOsVersion: os.release(),
      };
      const commonHeaders = {
        version: '7.0.6',
        newToken: effectiveToken,
        'X-ES-HTTP-VERSION': '1',
        Connection: 'keep-alive',
      };

      let versionOut = null;
      let lastVersionErr = null;
      const isEsMode = ['es-preconnect', 'es-ssdp', 'es-ble'].includes(mode);
      const sameSubnetPassive = mode === 'passive' && localIps.some((loc) => {
        if (!/^\d+\.\d+\.\d+\.\d+$/.test(loc) || !/^\d+\.\d+\.\d+\.\d+$/.test(this.ip)) return false;
        const a = loc.split('.');
        const b = this.ip.split('.');
        return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
      });
      const maxAttempts = requestedMaxAttempts > 0
        ? requestedMaxAttempts
        : (isEsMode ? 1 : mode === 'passive' ? (sameSubnetPassive ? 3 : 2) : 3);
      const retryDelayMs = isEsMode || mode === 'passive' ? 1000 : 1200;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        ensureActive();
        try {
          versionOut = await this.requestWithTlsFallback(
            {
              ip: this.ip,
              port: this.port,
              path: '/version',
              method: 'POST',
              headers: commonHeaders,
              body: versionBody,
              timeout: 5000,
            },
            preferredScheme
          );
          break;
        } catch (err) {
          lastVersionErr = err;
          this._log('warn', 'HTTP', `/version 第 ${attempt}/${maxAttempts} 次尝试失败: ${err.message}`);
          if (attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, retryDelayMs));
          }
        }
      }

      ensureActive();
      if (!versionOut) {
        if (lastVersionErr && lastVersionErr.code === 'ECONNREFUSED' && mode === 'lan') {
          throw new Error(
            `连接被拒绝 (ECONNREFUSED ${this.ip}:${this.port})：手机端 10380 服务平时处于休眠状态，请优先使用上方「近场无线发现与唤醒 (vivoesService)」或「USB ADB」拉起手机服务后再连接。`
          );
        }
        if (isEsMode) {
          const detail = (lastVersionErr && lastVersionErr.message) || '设备未响应 10380 端口';
          const err = new Error(`请先解锁手机屏幕后重试（/version 未通过：${detail}）`);
          if (lastVersionErr && lastVersionErr.code) err.code = lastVersionErr.code;
          throw err;
        }
        if (mode === 'passive') {
          const detail = (lastVersionErr && lastVersionErr.message) || '设备未响应 10380 端口';
          const subnetHint = sameSubnetPassive
            ? '可能存在路由器 AP 隔离或手机防火墙拦截'
            : `手机地址 ${this.ip} 与本机 (${localIps.join(', ') || '无局域网 IP'}) 不在同一网段`;
          const err = new Error(`局域网 ${this.ip}:${this.port} 握手失败（${subnetHint}；原始原因：${detail}）`);
          if (lastVersionErr && lastVersionErr.code) err.code = lastVersionErr.code;
          throw err;
        }
        throw lastVersionErr || new Error('/version 请求失败');
      }

      this.scheme = versionOut.usedScheme;
      this.wsScheme = this.scheme === 'https' ? 'wss' : 'ws';
      const vData = versionOut.res.data;
      this._log('info', 'HTTP', `/version (${this.scheme}) 响应 [${versionOut.res.statusCode}]: ${JSON.stringify(vData)}`);

      if (versionOut.res.statusCode !== 200) {
        throw new Error(`/version HTTP 状态异常: ${versionOut.res.statusCode}`);
      }
      if (!vData || String(vData.code) !== '0000') {
        throw this._mapBusinessError(vData, '/version');
      }

      this.versionInfo = vData.data || {};
      this._setStep(
        'version',
        'ok',
        `${this.scheme.toUpperCase()} · 手机套件 v${this.versionInfo.pcSuiteVersionCode || '?'}`
      );

      // Step 3: POST /base-info
      this._setStep('baseinfo', 'running', `交换设备基础信息`);
      let effectivePcBleId = pcBleId || '';
      if (!effectivePcBleId && vivoesBridge) {
        try {
          const adapter = await vivoesBridge.queryAdapter();
          if (adapter && adapter.available && adapter.pcDeviceId) {
            effectivePcBleId = adapter.pcDeviceId;
          }
        } catch (_) {
          // ignore adapter lookup error
        }
      }
      const effectiveOpenId = openid || '';
      const baseInfoBody = {
        pc_name: os.hostname(),
        pcDeviceId: this.pcDeviceId,
        isLogin: Boolean(effectiveOpenId),
        openid: effectiveOpenId,
        pcLoginAccount: pcLoginAccount || '',
        isAutoConnect: false,
        pcSystemType: process.platform === 'darwin' ? '2' : '1',
        isSupVdfs: false,
        token: effectiveToken,
        isPcOsSupportExtScreen: true,
        pcBleId: effectivePcBleId || this.pcDeviceId,
        deviceAvatarUri: '',
      };
      this._log(
        'info',
        'HTTP',
        `/base-info 参数: pcDeviceId=${this.pcDeviceId.slice(0, 8)}...${this.pcDeviceId.slice(-8)} (len=${this.pcDeviceId.length}), pcBleId=${baseInfoBody.pcBleId}, isLogin=${baseInfoBody.isLogin}, openid=${effectiveOpenId || '(empty)'}`
      );

      const baseRes = await this.requestJson({
        scheme: this.scheme,
        ip: this.ip,
        port: this.port,
        path: '/base-info',
        method: 'POST',
        headers: {
          newToken: effectiveToken,
          'X-ES-HTTP-VERSION': '1',
          Connection: 'keep-alive',
        },
        body: baseInfoBody,
        timeout: 8000,
      });

      ensureActive();
      const bData = baseRes.data;
      this._log('info', 'HTTP', `/base-info 响应 [${baseRes.statusCode}]: ${JSON.stringify(bData)}`);

      if (baseRes.statusCode !== 200) {
        throw new Error(`/base-info HTTP 状态异常: ${baseRes.statusCode}`);
      }
      if (!bData || String(bData.code) !== '0000') {
        throw this._mapBusinessError(bData, '/base-info');
      }

      this.deviceInfo = normalizeDeviceStorageInfo(bData.data || {});
      this._setStep(
        'baseinfo',
        'ok',
        `${this.deviceInfo.mobileDeviceName || 'vivo 设备'} (Android ${this.deviceInfo.androidVersion || '?'})`
      );

      // Step 4: Connect WebSocket /ws/heart-beat with subprotocol ['v1.hc.vivo.com.cn', token]
      this._setStep('websocket', 'running', `连接 ${this.wsScheme}://${this.ip}:${this.port}/ws/heart-beat`);
      await this._connectWsWithFallback(preferredScheme, effectiveToken, seq);
      ensureActive();

      // Step 5: Start 5s heartbeat loop
      this.connectedAt = Date.now();
      this.connectDurationMs = this.connectedAt - startedAt;
      this.isAdbOnly = false;
      this.status = 'connected';
      this._setStep('websocket', 'ok', `${this.wsScheme.toUpperCase()} 已握手 (${this.ws.protocol || 'v1.hc.vivo.com.cn'})`);
      this._startHeartbeatLoop(seq);
      this._setStep('heartbeat', 'ok', '每 5s 发送 {"state":"normal"}');
      if (mode !== 'usb' && vivoesBridge && this.ip) {
        this._pingedIp = this.ip;
        vivoesBridge.startPingIp(this.ip);
      }
      const resolvedDeviceType = String(deviceType || (this.deviceInfo && this.deviceInfo.deviceType) || '').toLowerCase();
      const productCode = String((this.deviceInfo && this.deviceInfo.product) || '');
      const isPadDevice =
        resolvedDeviceType === 'pad' ||
        resolvedDeviceType === 'tablet' ||
        (resolvedDeviceType !== 'phone' &&
          (isPadModelHint(productCode) ||
            inferAdbDeviceType({
              marketName: (this.deviceInfo && this.deviceInfo.mobileDeviceName) || '',
              model: productCode,
              product: productCode,
              widthPixels: (this.deviceInfo && this.deviceInfo.widthPixels) || 0,
              heightPixels: (this.deviceInfo && this.deviceInfo.heightPixels) || 0,
            }) === 'pad'));
      this.deviceType = isPadDevice ? 'pad' : 'phone';
      if (this.deviceInfo && !this.deviceInfo.formFactor) {
        const formInfo = inferDeviceFormFactor({
          vivoDeviceType: resolvedDeviceType,
          marketName: this.deviceInfo.mobileDeviceName || '',
          model: productCode,
          product: productCode,
          widthPixels: this.deviceInfo.widthPixels || 0,
          heightPixels: this.deviceInfo.heightPixels || 0,
        });
        this.deviceInfo.formFactor = formInfo.formFactor;
        this.deviceInfo.foldState = formInfo.foldState;
      }
      if (this.ws && this.ws.readyState === 1 && !isPadDevice) {
        try {
          this.ws.send('PC_GET_CAMERA_CONFIG:');
          this._log('info', 'WS→', 'PC_GET_CAMERA_CONFIG:');
        } catch (_) {
          // ignore initial camera config query errors
        }
      }
      if (vivoesBridge && eventId) {
        vivoesBridge.reportConnectCenterEvent(eventId, 0, '').then((rep) => {
          if (rep && !rep.skipped) {
            this._log('info', 'ES-PRE', `connectCenterEventReport(成功) 响应: ${JSON.stringify(rep)}`);
          }
        });
      }
      this._emitState();
      this.emit('connected', this.getSnapshot());
      return this.getSnapshot();
    } catch (err) {
      if (seq === this._connectSeq) {
        this.status = 'error';
        this.lastError = err.message;
        const activeStep = this.steps.find((s) => s.status === 'running');
        if (activeStep) {
          this._setStep(activeStep.id, 'error', err.message);
        }
        this._log('error', 'CONN', err.message);
        this._emitState();
      }
      throw err;
    }
  }

  async _connectWsWithFallback(preferredScheme, token, seq) {
    const tryScheme = (wsScheme) =>
      new Promise((resolve, reject) => {
        const wsUrl = `${wsScheme}://${this.ip}:${this.port}/ws/heart-beat`;
        this._log('info', 'WS', `尝试建立长连接: ${wsUrl} (subprotocol: v1.hc.vivo.com.cn)`);
        const ws = new SimpleWebSocket(wsUrl, ['v1.hc.vivo.com.cn', token], {
          rejectUnauthorized: false,
          timeout: 8000,
        });

        let settled = false;
        this._pendingWs = ws;
        const clearPending = () => {
          if (this._pendingWs === ws) this._pendingWs = null;
        };

        ws.once('open', ({ protocol }) => {
          clearPending();
          if (seq !== this._connectSeq) {
            settled = true;
            try { ws.close(1000, 'stale connect'); } catch (_) {}
            reject(new Error('连接已取消'));
            return;
          }
          settled = true;
          this.ws = ws;
          this.wsScheme = wsScheme;
          this._bindWsEvents(ws, seq);
          this._log('info', 'WS', `WebSocket 已连接 (${wsScheme}), 协商子协议: ${protocol || '(none)'}`);
          resolve(ws);
        });

        ws.once('error', (err) => {
          clearPending();
          if (!settled) {
            settled = true;
            reject(err);
          }
        });

        ws.once('close', ({ code, reason } = {}) => {
          clearPending();
          if (!settled) {
            settled = true;
            reject(new Error(`WebSocket 连接关闭 (${code || 1006}${reason ? `: ${reason}` : ''})`));
          }
        });
      });

    if (preferredScheme === 'http') {
      return tryScheme('ws');
    }
    if (preferredScheme === 'https') {
      return tryScheme('wss');
    }

    try {
      return await tryScheme(this.wsScheme);
    } catch (err) {
      if (this.wsScheme === 'wss' && isTlsFallbackError(err)) {
        this._log('warn', 'WS', `WSS 握手失败 (${err.message})，尝试降级为 WS`);
        return tryScheme('ws');
      }
      throw err;
    }
  }

  _bindWsEvents(ws, seq) {
    ws.on('message', (msg) => {
      if (seq !== this._connectSeq) return;
      const text = Buffer.isBuffer(msg) ? msg.toString('utf8') : String(msg);
      this._log('info', 'WS←', text);
      this.emit('ws-message', text);
      if (text.trim() === 'close') {
        this._log('warn', 'WS', '收到手机端主动断开指令 (close)，立即清理连接状态');
        this.disconnect(true).catch(() => {});
      }
    });

    ws.on('error', (err) => {
      if (seq !== this._connectSeq) return;
      this._log('error', 'WS', `WebSocket 异常: ${err.message}`);
    });

    ws.on('close', ({ code, reason }) => {
      if (seq !== this._connectSeq) return;
      this._stopHeartbeat();
      this.ws = null;
      if (this._vivoesBridge && this._pingedIp) {
        const ipToStop = this._pingedIp;
        this._pingedIp = '';
        this._vivoesBridge.stopPingIp(ipToStop);
      }
      if (this.status === 'connected') {
        this.status = 'disconnected';
        this.lastError = `WebSocket 已断开 (code=${code}${reason ? `, reason=${reason}` : ''})`;
        this._log('warn', 'WS', this.lastError);
        this._emitState();
      }
    });
  }

  _startHeartbeatLoop(seq) {
    this._stopHeartbeat();
    const sendBeat = () => {
      if (seq !== this._connectSeq || !this.ws || this.ws.readyState !== 1) return;
      try {
        const payload = JSON.stringify({ state: 'normal' });
        this.ws.send(payload);
        this.heartbeatCount += 1;
        this.lastHeartbeatAt = Date.now();
        this._setStep('heartbeat', 'ok', `已发送 #${this.heartbeatCount} (${new Date(this.lastHeartbeatAt).toLocaleTimeString()})`);
        this._emitState();
      } catch (err) {
        this._log('error', 'HB', `心跳发送失败: ${err.message}`);
      }
    };
    sendBeat();
    this._heartbeatTimer = setInterval(sendBeat, 5000);
  }

  _stopHeartbeat() {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
  }

  sendHeartbeatNow() {
    if (!this.ws || this.ws.readyState !== 1) {
      throw new Error('当前未建立 WebSocket 连接');
    }
    const payload = JSON.stringify({ state: 'normal' });
    this.ws.send(payload);
    this.heartbeatCount += 1;
    this.lastHeartbeatAt = Date.now();
    this._log('info', 'WS→', payload);
    this._setStep('heartbeat', 'ok', `已发送 #${this.heartbeatCount} (手动)`);
    this._emitState();
    return { heartbeatCount: this.heartbeatCount, lastHeartbeatAt: this.lastHeartbeatAt };
  }

  sendWsMessage(text) {
    if (!this.ws || this.ws.readyState !== 1) {
      throw new Error('当前未建立 WebSocket 连接');
    }
    const msg = typeof text === 'string' ? text : JSON.stringify(text);
    this.ws.send(msg);
    this._log('info', 'WS→', msg);
  }

  async probeEndpoint(reqPath, method = 'POST', body = {}, opts = {}) {
    if (this.status !== 'connected' && !this.ip) {
      throw new Error('请先连接手机或平板');
    }
    const safePath = reqPath.startsWith('/') ? reqPath : `/${reqPath}`;
    const timeout = Number(opts && opts.timeout) || 5000;
    const res = await this.requestJson({
      scheme: this.scheme,
      ip: this.ip,
      port: this.port,
      path: safePath,
      method,
      headers: {
        newToken: this.token,
        'X-ES-HTTP-VERSION': '1',
        Connection: 'keep-alive',
      },
      body: method.toUpperCase() === 'GET' ? null : body,
      timeout,
    });
    this._log('info', 'PROBE', `${method.toUpperCase()} ${safePath} -> [${res.statusCode}] ${JSON.stringify(res.data)}`);
    if (safePath === '/base-info' && res.data && res.data.code === '0000' && res.data.data) {
      this.deviceInfo = normalizeDeviceStorageInfo(res.data.data);
      this._emitState();
    }
    return res;
  }

  async disconnect(silent = false) {
    this._connectSeq += 1;
    this._stopHeartbeat();

    const prevStatus = this.status;
    const prevMode = this.mode;
    const prevSerial = this.serial;
    const prevPort = this.port;
    const prevDeviceId = this._deviceId;
    const prevPingedIp = this._pingedIp;
    const prevAdb = this._adbManager;
    const prevEs = this._vivoesBridge;

    if (this._pendingWs) {
      const pendingWs = this._pendingWs;
      this._pendingWs = null;
      try {
        pendingWs.close(1000, 'user disconnect');
      } catch (_) {
        // ignore close errors
      }
    }
    if (this.ws) {
      try {
        this.ws.close(1000, 'user disconnect');
      } catch (_) {
        // ignore close errors
      }
      this.ws = null;
    }

    if (prevEs && prevPingedIp) {
      await prevEs.stopPingIp(prevPingedIp);
    }

    if (prevMode === 'usb' && prevAdb && prevSerial) {
      await prevAdb.removeForwards(prevSerial, prevPort);
    } else if (prevMode === 'adb') {
      // generic ADB mode does not hold 10380 forward ports
    } else if (prevEs && (prevMode === 'es-preconnect' || prevMode === 'es-ble' || prevMode === 'es-ssdp')) {
      if (prevStatus === 'connecting') {
        if (prevMode === 'es-preconnect') await prevEs.cancelPreconnect();
        if (prevMode === 'es-ssdp') await prevEs.cancelSsdpConnect();
        if (prevMode === 'es-ble') await prevEs.cancelBleConnect();
      }
      if (prevMode === 'es-preconnect' || prevMode === 'es-ble') {
        await prevEs.stopNetworkShare(prevDeviceId ? [prevDeviceId] : []);
      }
    }

    const wasActive = this.status === 'connected' || this.status === 'connecting';
    this.capabilities = null;
    this.isAdbOnly = false;
    this.resetState();
    if (!silent && wasActive) {
      this._log('info', 'CONN', '连接已断开');
    }
    this._emitState();
  }
}

module.exports = {
  VivoConnector,
  resolveOfficialPcDeviceId,
  generateToken,
  getLocalIpv4s,
  parseStorageSizeToBytes,
  normalizeDeviceStorageInfo,
  ERROR_CODE_MAP,
};
