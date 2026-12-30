'use strict';

const http = require('http');

const ES_ERROR_MAP = {
  '-10000': '蓝牙协商接收超时（请保持手机亮屏并在电脑附近，关闭电脑移动热点后重试）',
  '-10001': '设备正连接其他电脑，请先断开后重试',
  '-10004': '手机端拒绝了连接请求',
  '-10005': '连接已取消',
  '-10007': '扫描超时或电脑蓝牙/WLAN 未开启',
  '-10013': '正在取消上次连接，请稍后重试',
  '-10014': '该电脑正在连接手机，请稍后重新连接',
  '-10015': '该电脑正在连接平板，请稍后重新连接',
  '-10034': '电脑已开启「移动热点」且有设备接入，与 Wi-Fi Direct 冲突；请先关闭 Windows 设置 -> 网络和 Internet -> 移动热点 后重试',
  '-10035': '版本校验不兼容，需升级套件版本',
  '-10036': '无线网卡驱动不支持 Wi-Fi Direct，建议更新无线网卡驱动',
  '-10037': '连接状态切换中，正在重试',
};

const STEP_NAME_MAP = {
  PFD: '查找设备',
  BCW: '创建 Wi-Fi Direct P2P',
  BSW: '蓝牙下发 P2P 信息到手机',
  BRR: '等待手机蓝牙回执',
  BPR: '解析手机回执',
  BGW: '获取手机 P2P IP',
};

const STEP_CODE_MAP = {
  '0': '成功',
  '-1': '失败/超时',
  '-2': '手机占线',
  '-3': '手机拒绝',
  '-4': '手机连 P2P 失败',
  '-5': '手机热点开启冲突',
  '-6': '手机 P2P 冲突',
  '-10': '预连接未就绪或异常',
  '-20': '打开 Wi-Fi 开关失败',
  '-21': '电脑移动热点占用冲突',
  '-90': '连接被取消',
};

/**
 * Decode vivoesService connection_steps string (e.g. "_PFD:0_BCW:-21") into readable Chinese trace.
 * @param {string} stepsStr
 * @returns {string}
 */
function decodeStepTrace(stepsStr) {
  if (!stepsStr || typeof stepsStr !== 'string') return '';
  const parts = stepsStr.split('_').filter(Boolean);
  return parts
    .map((part) => {
      const idx = part.indexOf(':');
      if (idx <= 0) return part;
      const key = part.slice(0, idx);
      const code = part.slice(idx + 1);
      const label = STEP_NAME_MAP[key] || key;
      const desc = STEP_CODE_MAP[code] || code;
      return `${label}(${key}:${code}=${desc})`;
    })
    .join(' -> ');
}

/**
 * Encode request payload into vivoesService framing: "<utf8_byte_length>#<json>".
 * @param {object} obj
 * @returns {string}
 */
function encodeEsFrame(obj) {
  const json = JSON.stringify(obj);
  return `${Buffer.byteLength(json, 'utf8')}#${json}`;
}

/**
 * Decode vivoesService response stripping optional "<digits>#" length prefix.
 * @param {string} rawStr
 * @returns {any}
 */
function decodeEsFrame(rawStr) {
  if (typeof rawStr !== 'string') return rawStr;
  let text = rawStr.trim();
  if (!text) return {};
  const match = text.match(/^\d+#([\s\S]*)$/);
  if (match) {
    text = match[1].trim();
  }
  return JSON.parse(text);
}

/**
 * Bridge to local vivoesService HTTP RPC on 127.0.0.1:9197 for SSDP/BLE discovery & phone 10380 wake-up.
 */
class VivoEsBridge {
  constructor(baseUrl = 'http://127.0.0.1:9197/', { authServer = null, getCredential = null } = {}) {
    this.baseUrl = baseUrl;
    this.authServer = authServer || null;
    this._customGetCredential = typeof getCredential === 'function' ? getCredential : null;
  }

  setAuthServer(authServer) {
    this.authServer = authServer || null;
  }

  _hasCredentialProvider() {
    return Boolean(this._customGetCredential || (this.authServer && typeof this.authServer.generateCredential === 'function'));
  }

  _getCredential() {
    if (this._customGetCredential) {
      return this._customGetCredential() || '';
    }
    if (this.authServer && typeof this.authServer.generateCredential === 'function') {
      return this.authServer.generateCredential() || '';
    }
    return '';
  }

  /**
   * Send a single HTTP RPC request to vivoesService.
   * @param {string} event
   * @param {Array<any>} [args]
   * @param {number} [timeoutMs]
   * @param {{ includeAuth?: boolean }} [opts]
   * @returns {Promise<any>}
   */
  _sendRawEvent(event, args = [], timeoutMs = 8000, { includeAuth = true } = {}) {
    return new Promise((resolve, reject) => {
      const parsed = new URL(this.baseUrl);
      const bodyStr = encodeEsFrame({ event, app: 'pcsuite', args });
      const headers = {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': Buffer.byteLength(bodyStr, 'utf8'),
      };
      if (includeAuth) {
        const cred = this._getCredential();
        if (cred) {
          headers.Authorization = `Bearer ${cred}`;
        }
      }

      const req = http.request(
        {
          hostname: parsed.hostname,
          port: Number(parsed.port) || 9197,
          path: parsed.pathname || '/',
          method: 'POST',
          headers,
          timeout: timeoutMs,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const rawText = Buffer.concat(chunks).toString('utf8');
            if (!rawText.trim()) {
              resolve({});
              return;
            }
            try {
              resolve(decodeEsFrame(rawText));
            } catch (err) {
              reject(new Error(`vivoesService 响应解析失败 (${event}): ${err.message} | raw=${rawText.slice(0, 160)}`));
            }
          });
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error(`vivoesService 请求 ${event} 超时 (${timeoutMs}ms)`));
      });
      req.on('error', reject);
      req.write(bodyStr, 'utf8');
      req.end();
    });
  }

  /**
   * Notify vivoesService to reload auth state / refresh masterKey from \\.\pipe\vivo_auth_server.
   * @param {number} [timeoutMs]
   * @returns {Promise<void>}
   */
  async notifyUpdateAuthStatus(timeoutMs = 3000) {
    try {
      await this._sendRawEvent('updateAuthStatus', [], timeoutMs, { includeAuth: false });
    } catch (_) {
      // ignore if external vivoesService is older (<7.2.1) or not running yet
    }
  }

  /**
   * Post one RPC event to vivoesService (auto-attaches Bearer HMAC credential and refreshes once on 401).
   * @param {string} event
   * @param {Array<any>} [args]
   * @param {number} [timeoutMs]
   * @param {{ includeAuth?: boolean, _retried?: boolean }} [opts]
   * @returns {Promise<any>}
   */
  async postEvent(event, args = [], timeoutMs = 8000, opts = {}) {
    const includeAuth = opts.includeAuth !== false;
    const res = await this._sendRawEvent(event, args, timeoutMs, { includeAuth });
    if (
      res &&
      Number(res.code) === 401 &&
      !opts._retried &&
      event !== 'updateAuthStatus' &&
      this._hasCredentialProvider()
    ) {
      await this._sendRawEvent('updateAuthStatus', [], 3000, { includeAuth: false }).catch(() => {});
      await new Promise((r) => setTimeout(r, 150));
      return this._sendRawEvent(event, args, timeoutMs, { includeAuth: true });
    }
    return res;
  }

  /**
   * Check whether vivoesService is online and inspect WLAN/BLE adapter state.
   * @returns {Promise<object>}
   */
  async queryAdapter() {
    try {
      const res = await this.postEvent('queryAdapter', [], 3000);
      if (res && Number(res.code) === 401) {
        const authError = String(res.error || 'unauthorized');
        return {
          available: false,
          serviceReachable: true,
          authError,
          error: `vivoesService 鉴权失败 (${authError})`,
          raw: res,
        };
      }
      const d = (res && res.data) || {};
      return {
        available: true,
        serviceReachable: true,
        raw: res,
        wlan: Boolean(d.wlan),
        wlanEnable: Boolean(d.wlan_enable),
        ble: Boolean(d.ble),
        bleEnable: Boolean(d.ble_enable),
        wiredNet: Boolean(d.wiredNet),
        wiredNetEnable: Boolean(d.wiredNet_enable),
        pcIp: Array.isArray(d.pc_ip) ? d.pc_ip : d.pc_ip ? [d.pc_ip] : [],
        pcDeviceId: d.pc_device_id || '',
      };
    } catch (err) {
      return {
        available: false,
        serviceReachable: false,
        error: err.message,
      };
    }
  }

  _normalizeDevice(raw, source) {
    const typeVal = String(raw.deviceType || '').toLowerCase();
    const isPad = raw.deviceType === 2 || typeVal === 'pad' || typeVal === 'tablet';
    return {
      deviceId: String(raw.deviceId || raw.id || ''),
      deviceName: String(raw.deviceName || raw.name || 'vivo 设备'),
      account: String(raw.account || ''),
      deviceType: isPad ? 'pad' : 'phone',
      connectType: String(raw.connectType || ''),
      isConnected: Boolean(raw.isConnected),
      source,
      raw,
    };
  }

  /**
   * Scan preconnect / same-account nearby devices via vivoesService (preconnect_startScan).
   * @param {Function} [onLog]
   * @returns {Promise<Array<object>>}
   */
  async scanPreconnect(onLog = () => {}) {
    const res = await this.postEvent('preconnect_startScan', [true], 6000);
    onLog('info', `preconnect_startScan 响应: ${JSON.stringify(res)}`);
    if (res && res.error !== undefined && res.error !== 0) {
      const msg = ES_ERROR_MAP[String(res.error)] || res.error_message || `error=${res.error}`;
      throw new Error(`preconnect_startScan 失败: ${msg}`);
    }
    const list = Array.isArray(res && res.data) ? res.data : [];
    return list
      .map((item) => this._normalizeDevice(item, 'es-preconnect'))
      .filter((d) => Boolean(d.deviceId));
  }

  /**
   * Wake & connect preconnect device via preconnect_connect / preconnect_preconnect-connect.
   * @param {object} opts
   * @returns {Promise<{ ip: string, raw: any }>}
   */
  async connectPreconnect({
    deviceId,
    connectType = '',
    isConnected = true,
    connectionId,
    token,
    onLog = () => {},
  }) {
    if (!deviceId) throw new Error('缺少预连接 deviceId');

    let res = null;
    if (isConnected || connectType) {
      res = await this.postEvent(
        'preconnect_connect',
        [deviceId, connectType || '', '0', connectionId, token, false],
        35000
      );
      if (res && res.error === -10037) {
        onLog('warn', 'preconnect_connect 返回 -10037，自动重试一次...');
        res = await this.postEvent(
          'preconnect_connect',
          [deviceId, connectType || '', '0', connectionId, token, false],
          35000
        );
      }
      if (res && res.error !== 0 && !connectType) {
        onLog('warn', `preconnect_connect 未成功 (${JSON.stringify(res)})，尝试 preconnect_preconnect-connect...`);
        res = await this.postEvent('preconnect_preconnect-connect', [deviceId, connectionId, token, false], 60000);
      }
    } else {
      res = await this.postEvent('preconnect_preconnect-connect', [deviceId, connectionId, token, false], 60000);
    }

    onLog('info', `preconnect 响应: ${JSON.stringify(res)}`);
    if (res && res.connection_steps) {
      const trace = decodeStepTrace(res.connection_steps);
      if (trace) onLog('info', `建链阶段解析: ${trace}`);
    }
    if (res && res.error === 0 && res.data) {
      return { ip: String(res.data).trim(), raw: res };
    }
    await this.stopNetworkShare([deviceId]);
    const errCode = res && res.error !== undefined ? String(res.error) : '';
    const msg = ES_ERROR_MAP[errCode] || (res && res.error_message) || `preconnect 失败 (${errCode || 'unknown'})`;
    throw new Error(`${msg}${errCode ? ` [${errCode}]` : ''}`);
  }

  async stopNetworkShare(deviceIds = []) {
    try {
      const args = Array.isArray(deviceIds) ? deviceIds : [];
      await this.postEvent('stopNetworkShare', args, 3000);
    } catch (_) {
      // best-effort cleanup
    }
  }

  async startPingIp(ip) {
    if (!ip) return;
    try {
      await this.postEvent('startPingCmd', [String(ip)], 3000);
    } catch (_) {
      // best-effort ping start
    }
  }

  async stopPingIp(ip) {
    if (!ip) return;
    try {
      await this.postEvent('stopPingCmd', [String(ip)], 3000);
    } catch (_) {
      // best-effort ping stop
    }
  }

  /**
   * Tell vivoesService where pcsuite appData folder lives (required when launched standalone).
   * @param {string} appDataDir
   * @returns {Promise<void>}
   */
  async sendAppData(appDataDir) {
    if (!appDataDir) return;
    try {
      await this.postEvent('sendAppData', [String(appDataDir)], 5000);
    } catch (_) {
      // best-effort appData sync
    }
  }

  /**
   * Sync logged-in vivo account credentials to vivoesService for ConnectCenter & cloud discovery.
   * @param {{ openId?: string, token?: string, phone?: string, storageDir?: string }} [account]
   * @returns {Promise<any>}
   */
  async sendAccountChange({ openId = '', token = '', phone = '', storageDir = '' } = {}) {
    try {
      return await this.postEvent(
        'accountChange',
        [String(openId || ''), String(token || ''), String(phone || ''), String(storageDir || '')],
        5000
      );
    } catch (_) {
      return {};
    }
  }

  /**
   * Report connection center status back to vivoesService (raw JSON body without length prefix).
   * Only cloud UUID eventIds exist on vivo's /event/report backend; numeric preconnect timestamps are skipped.
   * @param {string} eventId
   * @param {number} [retCode]
   * @param {string} [retMsg]
   * @param {object} [ext]
   * @returns {Promise<any>}
   */
  reportConnectCenterEvent(eventId, retCode = 0, retMsg = '', ext = {}) {
    if (!isCloudEventUuid(eventId)) return Promise.resolve({ skipped: true });
    return new Promise((resolve) => {
      const parsed = new URL(this.baseUrl);
      const bodyStr = JSON.stringify({
        id: String(eventId),
        cmd: 'connectCenterEventReport',
        param: {
          userId: '',
          ext: ext || {},
          eventId: String(eventId),
          status: retCode === 0 ? 1 : 2,
          retCode,
          retMsg: retMsg || '',
        },
      });

      const cred = this._getCredential();
      const reqHeaders = {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': Buffer.byteLength(bodyStr, 'utf8'),
      };
      if (cred) {
        reqHeaders.Authorization = `Bearer ${cred}`;
      }
      const req = http.request(
        {
          hostname: parsed.hostname,
          port: Number(parsed.port) || 9197,
          path: parsed.pathname || '/',
          method: 'POST',
          headers: reqHeaders,
          timeout: 3000,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const rawText = Buffer.concat(chunks).toString('utf8');
            try {
              resolve(rawText.trim() ? decodeEsFrame(rawText) : {});
            } catch (_) {
              resolve({ rawText });
            }
          });
        }
      );

      req.on('timeout', () => req.destroy());
      req.on('error', () => resolve({}));
      req.write(bodyStr, 'utf8');
      req.end();
    });
  }

  async cancelPreconnect() {
    try {
      await this.postEvent('preconnect_cancel', [], 3000);
    } catch (_) {
      // ignore cancel errors
    }
  }

  /**
   * Scan LAN devices via vivoesService SSDP (startSSDPScan + SSDPQueryAll polling).
   * @param {number} [durationMs]
   * @param {Function} [onLog]
   * @returns {Promise<Array<object>>}
   */
  async scanSsdp(durationMs = 3500, onLog = () => {}) {
    const adapter = await this.queryAdapter();
    if (!adapter.available) {
      throw new Error(`vivoesService 未运行或不可达: ${adapter.error}`);
    }
    if (!adapter.wlanEnable && !adapter.wiredNetEnable) {
      throw new Error('电脑 WLAN 和有线网卡均未启用，无法执行 SSDP 扫描');
    }

    const startRes = await this.postEvent('startSSDPScan', [], 4000);
    if (startRes && startRes.error !== undefined && startRes.error !== 0) {
      const msg = ES_ERROR_MAP[String(startRes.error)] || startRes.error_message || `error=${startRes.error}`;
      throw new Error(`startSSDPScan 失败: ${msg}`);
    }
    onLog('info', 'vivoesService 已启动 SSDP 扫描，正在轮询发现设备...');

    const map = new Map();
    const deadline = Date.now() + durationMs;
    while (Date.now() < deadline) {
      const qRes = await this.postEvent('SSDPQueryAll', [], 3000);
      if (qRes && qRes.error === 0 && Array.isArray(qRes.data)) {
        for (const item of qRes.data) {
          const dev = this._normalizeDevice(item, 'es-ssdp');
          if (dev.deviceId && !map.has(dev.deviceId)) {
            onLog('info', `发现 SSDP 设备: ${dev.deviceName} (${dev.deviceId})`);
          }
          if (dev.deviceId) map.set(dev.deviceId, dev);
        }
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await new Promise((r) => setTimeout(r, Math.min(700, remaining)));
    }

    return Array.from(map.values());
  }

  /**
   * Poll SSDP discovery without stopping cache until target deviceId appears or timeout expires.
   * @param {string} deviceId
   * @param {number} [timeoutMs]
   * @param {Function} [onLog]
   * @returns {Promise<boolean>}
   */
  async waitForSsdpDevice(deviceId, timeoutMs = 4500, onLog = () => {}) {
    const startRes = await this.postEvent('startSSDPScan', [], 4000);
    if (startRes && startRes.error !== undefined && startRes.error !== 0) {
      return false;
    }
    const targetId = String(deviceId);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const qRes = await this.postEvent('SSDPQueryAll', [], 3000);
      if (qRes && qRes.error === 0 && Array.isArray(qRes.data)) {
        const hit = qRes.data.find((item) => String(item.deviceId || item.id) === targetId);
        if (hit) {
          onLog('info', `已重新发现 SSDP 设备 (${targetId})，继续建链...`);
          return true;
        }
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await new Promise((r) => setTimeout(r, Math.min(400, remaining)));
    }
    return false;
  }

  /**
   * Wake phone/tablet via vivoesService connectSSDP and obtain reachable IP.
   * @param {string} deviceId
   * @param {string} token
   * @param {number} [timeoutMs]
   * @param {Function} [onLog]
   * @returns {Promise<{ ip: string, raw: any }>}
   */
  async connectSsdp(deviceId, token, timeoutMs = 45000, onLog = () => {}) {
    if (!deviceId) throw new Error('缺少 SSDP deviceId');
    let res = await this.postEvent('connectSSDP', [deviceId, token], timeoutMs);
    const firstMsg = (res && res.error_message) || '';
    if ((!res || res.error !== 0 || !res.data) && /findSSDPDevice|not find/i.test(firstMsg)) {
      onLog('warn', `SSDP 缓存未命中 (${deviceId})，正在自动刷新发现并重试连接...`);
      await this.waitForSsdpDevice(deviceId, 4500, onLog);
      res = await this.postEvent('connectSSDP', [deviceId, token], timeoutMs);
    }
    if (res && res.error === 0 && res.data) {
      return { ip: String(res.data).trim(), raw: res };
    }
    const errCode = res && res.error !== undefined ? String(res.error) : '';
    const rawMsg = (res && res.error_message) || '';
    const msg = /findSSDPDevice|not find/i.test(rawMsg)
      ? '未在局域网 SSDP 缓存中找到该设备，请确认手机/平板与电脑在同一 Wi-Fi 且未熄屏后重试'
      : ES_ERROR_MAP[errCode] || rawMsg || `connectSSDP 失败 (${errCode || 'unknown'})`;
    throw new Error(msg);
  }

  async cancelSsdpConnect() {
    try {
      await this.postEvent('cancelSSDPConnect', [], 3000);
    } catch (_) {
      // ignore cancel errors
    }
  }

  /**
   * Scan nearby BLE devices via vivoesService (startScanPCsuite + queryAll polling).
   * @param {number} [durationMs]
   * @param {Function} [onLog]
   * @returns {Promise<Array<object>>}
   */
  async scanBle(durationMs = 4500, onLog = () => {}) {
    const adapter = await this.queryAdapter();
    if (!adapter.available) {
      throw new Error(`vivoesService 未运行或不可达: ${adapter.error}`);
    }
    if (!adapter.bleEnable || !adapter.wlanEnable) {
      throw new Error('请确认电脑蓝牙与 WLAN 开关均已开启');
    }

    const startRes = await this.postEvent('startScanPCsuite', [], 4000);
    if (startRes && startRes.error !== undefined && startRes.error !== 0) {
      const msg = ES_ERROR_MAP[String(startRes.error)] || startRes.error_message || `error=${startRes.error}`;
      throw new Error(`startScanPCsuite 失败: ${msg}`);
    }
    onLog('info', 'vivoesService 已启动 BLE 扫描，正在轮询附近设备...');

    const map = new Map();
    const deadline = Date.now() + durationMs;
    try {
      while (Date.now() < deadline) {
        const qRes = await this.postEvent('queryAll', [], 3000);
        if (qRes && qRes.error === 0 && Array.isArray(qRes.data)) {
          for (const item of qRes.data) {
            const dev = this._normalizeDevice(item, 'es-ble');
            if (dev.deviceId && !map.has(dev.deviceId)) {
              onLog('info', `发现 BLE 设备: ${dev.deviceName} (${dev.deviceId})`);
            }
            if (dev.deviceId) map.set(dev.deviceId, dev);
          }
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await new Promise((r) => setTimeout(r, Math.min(700, remaining)));
      }
    } finally {
      try {
        await this.postEvent('stopScan', [], 2000);
      } catch (_) {
        // best-effort stop
      }
    }

    return Array.from(map.values());
  }

  /**
   * Wake phone/tablet via vivoesService BLE/Wi-Fi P2P connect and obtain IP.
   * @param {string} deviceId
   * @param {string} connectionId
   * @param {string} token
   * @param {number} [timeoutMs]
   * @returns {Promise<{ ip: string, raw: any }>}
   */
  async connectBle(deviceId, connectionId, token, timeoutMs = 60000) {
    if (!deviceId) throw new Error('缺少 BLE deviceId');
    const res = await this.postEvent('connect', [deviceId, connectionId, token], timeoutMs);
    if (res && res.error === 0 && res.data) {
      return { ip: String(res.data).trim(), raw: res };
    }
    const errCode = res && res.error !== undefined ? String(res.error) : '';
    const msg = ES_ERROR_MAP[errCode] || (res && res.error_message) || `BLE connect 失败 (${errCode || 'unknown'})`;
    throw new Error(msg);
  }

  async cancelBleConnect() {
    try {
      await this.postEvent('cancelConnect', [], 3000);
    } catch (_) {
      // ignore cancel errors
    }
    try {
      await this.postEvent('disconnect', [], 3000);
    } catch (_) {
      // ignore disconnect errors
    }
  }

  /**
   * Launch VivoExtScreen.exe via vivoesService (which runs as SYSTEM and avoids UAC EACCES).
   * @param {string} cmdLine
   * @param {number} [timeoutMs]
   * @returns {Promise<any>}
   */
  async startExtendedScreen(cmdLine, timeoutMs = 10000) {
    const res = await this.postEvent('startExtendedScreen', [String(cmdLine || '')], timeoutMs);
    if (!res || Number(res.error) !== 0) {
      throw new Error(`startExtendedScreen 失败 (error=${res ? res.error : 'empty'})`);
    }
    return res;
  }

  /**
   * Stop VivoExtScreen.exe launched via vivoesService.
   * @param {string} hashId
   * @param {number} [timeoutMs]
   */
  async stopExtendedScreen(hashId, timeoutMs = 5000) {
    try {
      await this.postEvent('stopExtendedScreen', [String(hashId || '')], timeoutMs);
    } catch (_) {
      // best-effort cleanup
    }
  }

  /**
   * Launch vivorelay.exe via vivoesService.
   * @param {string} cmdLine
   * @param {number} [timeoutMs]
   * @returns {Promise<any>}
   */
  async startVivoRelay(cmdLine, timeoutMs = 10000) {
    const res = await this.postEvent('startVivoRelay', [String(cmdLine || '')], timeoutMs);
    if (!res || Number(res.error) !== 0) {
      throw new Error(`startVivoRelay 失败 (error=${res ? res.error : 'empty'})`);
    }
    return res;
  }

  /**
   * Stop vivorelay.exe launched via vivoesService.
   * @param {string} [hashId]
   * @param {number} [timeoutMs]
   */
  async stopVivoRelay(hashId = 'keyboardMouseCoordination', timeoutMs = 5000) {
    try {
      await this.postEvent('stopVivoRelay', [String(hashId || 'keyboardMouseCoordination')], timeoutMs);
    } catch (_) {
      // best-effort cleanup
    }
  }
}

function isCloudEventUuid(eventId) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(eventId || '').trim());
}

module.exports = { VivoEsBridge, encodeEsFrame, decodeEsFrame, decodeStepTrace, isCloudEventUuid, ES_ERROR_MAP };
