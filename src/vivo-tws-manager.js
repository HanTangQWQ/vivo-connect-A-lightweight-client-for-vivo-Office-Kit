'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { execFile, spawn } = require('child_process');

const vivoProto = require('./vivo-tws-protocol');
const oppoProto = require('./oppo-tws-protocol');
const huaweiProto = require('./huawei-tws-protocol');

const BRAND_LABELS = Object.freeze({
  vivo: 'vivo / iQOO',
  oppo: 'OPPO / 一加 / realme',
  huawei: '华为 / HONOR',
});

class RfcommProcessTransport extends EventEmitter {
  constructor({ helperPath, mac, uuid = vivoProto.VIVO_GAIA_UUID, port = 0, connectTimeoutMs = 15000 } = {}) {
    super();
    this.helperPath = helperPath;
    this.mac = mac;
    this.uuid = uuid || '-';
    this.port = Number(port) || 0;
    this.connectTimeoutMs = connectTimeoutMs;
    this.connected = false;
    this._child = null;
    this._lineBuf = '';
    this._closed = false;
  }

  connect() {
    if (!this.helperPath || !fs.existsSync(this.helperPath)) {
      return Promise.reject(new Error(`未找到蓝牙桥接工具 vivo-bt-helper.exe (${this.helperPath || 'missing'})`));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const args = ['rfcomm', this.mac, this.uuid, String(this.port)];
      const child = spawn(this.helperPath, args, {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this._child = child;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.close();
        reject(new Error('RFCOMM 蓝牙连接超时'));
      }, this.connectTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      const failOnce = (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      };

      const handleLine = (line) => {
        const clean = String(line || '').trim();
        if (!clean) return;
        let msg;
        try {
          msg = JSON.parse(clean);
        } catch (_) {
          return;
        }
        if (msg.event === 'connected') {
          clearTimeout(timer);
          this.connected = true;
          this.emit('connected');
          if (!settled) {
            settled = true;
            resolve();
          }
          return;
        }
        if (msg.event === 'rx' && msg.hex) {
          this.emit('data', Buffer.from(msg.hex, 'hex'));
          return;
        }
        if (msg.event === 'error') {
          const errMsg = msg.message || `RFCOMM 错误 (${msg.code || 'unknown'})`;
          if (!settled) {
            failOnce(new Error(errMsg));
          } else {
            this.emit('error', new Error(errMsg));
          }
          return;
        }
        if (msg.event === 'closed') {
          const wasConnected = this.connected;
          this.connected = false;
          if (!settled) {
            failOnce(new Error(msg.message || `蓝牙通道已关闭 (${msg.reason || 'closed'})`));
          } else if (wasConnected && !this._closed) {
            this.emit('close', { reason: msg.reason || 'remote', code: msg.code });
          }
        }
      };

      child.stdout.on('data', (chunk) => {
        this._lineBuf += chunk.toString('utf8');
        let idx;
        while ((idx = this._lineBuf.indexOf('\n')) !== -1) {
          const line = this._lineBuf.slice(0, idx);
          this._lineBuf = this._lineBuf.slice(idx + 1);
          handleLine(line);
        }
      });

      let stderrText = '';
      child.stderr.on('data', (chunk) => {
        stderrText += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        this.connected = false;
        failOnce(err);
      });

      child.on('exit', (code) => {
        clearTimeout(timer);
        const wasConnected = this.connected;
        this.connected = false;
        this._child = null;
        if (!settled) {
          const detail = stderrText.trim() ? `: ${stderrText.trim()}` : '';
          failOnce(new Error(`vivo-bt-helper 退出 (code=${code})${detail}`));
        } else if (wasConnected && !this._closed) {
          this.emit('close', { reason: 'exit', code });
        }
      });
    });
  }

  send(data) {
    if (!this._child || !this._child.stdin || !this._child.stdin.writable || !this.connected) {
      throw new Error('蓝牙通道未连接');
    }
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data || []);
    if (!buf.length) return;
    this._child.stdin.write(`TX ${buf.toString('hex').toUpperCase()}\n`);
  }

  close() {
    this._closed = true;
    const wasConnected = this.connected;
    this.connected = false;
    const child = this._child;
    this._child = null;
    if (child) {
      try {
        if (child.stdin && child.stdin.writable) {
          child.stdin.end('CLOSE\n');
        }
      } catch (_) {}
      const killTimer = setTimeout(() => {
        try {
          if (!child.killed) child.kill();
        } catch (_) {}
      }, 600);
      if (typeof killTimer.unref === 'function') killTimer.unref();
    }
    if (wasConnected) {
      this.emit('close', { reason: 'local' });
    }
  }
}

function detectEarbudBrand(name, explicitBrand = '') {
  const b = String(explicitBrand || '').trim().toLowerCase();
  if (b === 'vivo' || b === 'oppo' || b === 'huawei') return b;
  const n = String(name || '').trim();
  if (!n) return '';
  if (vivoProto.findModel(n) || vivoProto.isFamilyName(n)) return 'vivo';
  if (oppoProto.findOppoModel(n) || oppoProto.isOppoFamilyName(n)) return 'oppo';
  if (huaweiProto.findHuaweiModel(n) || huaweiProto.isHuaweiFamilyName(n)) return 'huawei';
  return '';
}

function classifyPairedDevice(raw) {
  const name = String((raw && raw.name) || (raw && raw.mac) || '');
  const mac = String((raw && raw.mac) || '').toUpperCase();
  const brand = detectEarbudBrand(name);
  let canonicalModel = '';
  let displayName = name;
  let isHeadphones = false;
  let isSupportedEarbud = false;

  if (brand === 'vivo') {
    canonicalModel = vivoProto.findModel(name) || '';
    displayName = vivoProto.displayModelName(name);
    isHeadphones = vivoProto.isHeadphones(name);
    isSupportedEarbud = Boolean(canonicalModel || vivoProto.isFamilyName(name));
  } else if (brand === 'oppo') {
    canonicalModel = oppoProto.findOppoModel(name) || '';
    displayName = oppoProto.displayOppoModelName(name);
    isSupportedEarbud = Boolean(canonicalModel || oppoProto.isOppoFamilyName(name));
  } else if (brand === 'huawei') {
    canonicalModel = huaweiProto.findHuaweiModel(name) || '';
    displayName = huaweiProto.displayHuaweiModelName(name);
    isHeadphones = huaweiProto.isHuaweiHeadphones(name);
    // Huawei drivers rely on known registered models; unlisted models stay in the fallback list
    isSupportedEarbud = Boolean(canonicalModel);
  }

  return {
    name,
    mac,
    connected: Boolean(raw && raw.connected),
    remembered: Boolean(raw && raw.remembered),
    authenticated: Boolean(raw && raw.authenticated),
    brand,
    brandLabel: BRAND_LABELS[brand] || '',
    canonicalModel,
    displayName,
    isHeadphones,
    isSupportedEarbud,
    isVivoFamily: isSupportedEarbud,
  };
}

class VivoTwsManager extends EventEmitter {
  constructor({
    helperPath = '',
    helperRunner = null,
    rfcommFactory = null,
    onLog = null,
    onStateChange = null,
  } = {}) {
    super();
    this._explicitHelperPath = helperPath;
    this._helperRunner = typeof helperRunner === 'function' ? helperRunner : null;
    this._rfcommFactory = typeof rfcommFactory === 'function' ? rfcommFactory : null;
    this._onLog = typeof onLog === 'function' ? onLog : () => {};
    this._onStateChange = typeof onStateChange === 'function' ? onStateChange : () => {};

    this._decoder = new vivoProto.GaiaDecoder();
    this._battery = new vivoProto.BatteryCache();
    this._transport = null;
    this._pollTimer = null;
    this._initTimers = [];
    this._mcRecheckTimer = null;
    this._auxTimers = [];
    this._connectSeq = 0;

    this._brand = '';
    this._statusText = '未连接';
    this._connecting = false;
    this._connected = false;
    this._device = null;
    this._profile = vivoProto.FAMILY_DEFAULT_V4;
    this._features = vivoProto.resolveFeatures('');
    this._confirmedCaps = new Set();

    this._noiseMode = null;
    this._noiseLevel = null;
    this._noiseLevels = [];
    this._spatial = null;
    this._gameMode = null;
    this._eqMode = null;
    this._wearDetection = null;
    this._wear = null;
    this._finding = false;
    this._firmware = '';
    this._hwModel = '';
    this._hwProject = '';
    this._hwPlatform = '';
    this._audioEffectMask = null;
    this._isHiFiHardware = false;
    this._mcRawDevices = [];
    this._multipoint = [];
    this._lastError = '';

    // OPPO specific adaptive / spatial negotiation state
    this._oppoSpatialSeen = false;
    this._oppoSpatialV2 = true;
    this._oppoWantSpatial = false;
    this._oppoAdaptiveLeaf = oppoProto.OPPO_NOISE_LEVEL_ADAPTIVE;
    this._oppoAdaptiveFixed = false;
    this._oppoPendingAdaptive = null;

    // Huawei specific negotiation state
    this._hwVendorAncMode = 0;
    this._hwPendingDual = new Map();

    this._discovered = [];
    this._allPaired = [];
    this._localRadios = [];
    this._lastDiscoverAt = 0;
  }

  _log(level, msg) {
    this._onLog(level, msg);
  }

  _emitState() {
    const snap = this.getStatus();
    this._onStateChange(snap);
    this.emit('state', snap);
  }

  resolveHelperPath({ autoCompile = false } = {}) {
    if (this._explicitHelperPath) return this._explicitHelperPath;
    if (process.env.VIVO_BT_HELPER_PATH && fs.existsSync(process.env.VIVO_BT_HELPER_PATH)) {
      return process.env.VIVO_BT_HELPER_PATH;
    }
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'bt', 'vivo-bt-helper.exe') : '',
      path.resolve(__dirname, '..', 'vendor', 'bt', 'vivo-bt-helper.exe'),
    ].filter(Boolean);
    for (const p of candidates) {
      if (fs.existsSync(p)) return p;
    }
    if (autoCompile && process.platform === 'win32') {
      try {
        const { compileBtHelper } = require('../scripts/build-bt-helper');
        const built = compileBtHelper({ quiet: true });
        if (built && fs.existsSync(built)) return built;
      } catch (_) {}
    }
    return candidates[candidates.length - 1] || '';
  }

  async _runHelperJson(args, timeoutMs = 10000) {
    if (this._helperRunner) {
      return this._helperRunner(args, timeoutMs);
    }
    if (process.platform !== 'win32') {
      return { ok: false, error: '当前系统不支持 Windows 蓝牙控制接口', radios: [], devices: [] };
    }
    const helperPath = this.resolveHelperPath({ autoCompile: true });
    if (!helperPath || !fs.existsSync(helperPath)) {
      throw new Error('未找到 vivo-bt-helper.exe（请确认已安装 .NET Framework 4.x 或重新打包）');
    }
    return new Promise((resolve, reject) => {
      execFile(
        helperPath,
        args,
        { timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const text = String(stdout || '').trim();
          if (text) {
            try {
              const parsed = JSON.parse(text.split(/\r?\n/).pop());
              resolve(parsed);
              return;
            } catch (_) {}
          }
          if (err) {
            reject(new Error((stderr || err.message || 'vivo-bt-helper failed').trim()));
            return;
          }
          reject(new Error('vivo-bt-helper 返回空数据'));
        }
      );
    });
  }

  async discoverDevices() {
    this._lastError = '';
    try {
      const data = await this._runHelperJson(['list'], 10000);
      const radios = Array.isArray(data && data.radios) ? data.radios : [];
      const raw = Array.isArray(data && data.devices) ? data.devices : [];
      this._localRadios = radios;
      this._allPaired = raw.map(classifyPairedDevice);
      this._discovered = this._allPaired.filter((d) => d.isSupportedEarbud);
      this._lastDiscoverAt = Date.now();
      this._emitState();
      return {
        ok: true,
        radios: this._localRadios,
        devices: this._discovered,
        allPairedDevices: this._allPaired,
      };
    } catch (err) {
      this._lastError = err && err.message ? err.message : String(err);
      this._log('warn', `枚举蓝牙设备失败: ${this._lastError}`);
      this._emitState();
      throw err;
    }
  }

  async connectLocalBluetooth(mac) {
    const cleanMac = String(mac || '').trim();
    if (!cleanMac) throw new Error('缺少设备 MAC 地址');
    const res = await this._runHelperJson(['service', cleanMac, 'enable'], 12000);
    this._log(res && res.ok ? 'info' : 'warn', (res && res.detail) || `本机连接 ${cleanMac}`);
    await this.discoverDevices().catch(() => {});
    if (!res || !res.ok) {
      throw new Error((res && res.detail) || '本机蓝牙连接失败');
    }
    return res;
  }

  async disconnectLocalBluetooth(mac) {
    const cleanMac = String(mac || '').trim();
    if (!cleanMac) throw new Error('缺少设备 MAC 地址');
    const res = await this._runHelperJson(['service', cleanMac, 'disable'], 12000);
    this._log(res && res.ok ? 'info' : 'warn', (res && res.detail) || `本机断开 ${cleanMac}`);
    if (this._connected && this._device && this._device.mac && this._device.mac.toUpperCase() === cleanMac.toUpperCase()) {
      this.disconnect();
    }
    await this.discoverDevices().catch(() => {});
    if (!res || !res.ok) {
      throw new Error((res && res.detail) || '本机蓝牙断开失败');
    }
    return res;
  }

  _clearTimers() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
    if (this._mcRecheckTimer) {
      clearTimeout(this._mcRecheckTimer);
      this._mcRecheckTimer = null;
    }
    for (const t of this._initTimers) clearTimeout(t);
    this._initTimers = [];
    for (const t of this._auxTimers) clearTimeout(t);
    this._auxTimers = [];
  }

  wantsDual() {
    return Boolean(this._features.has(vivoProto.FEAT.DUAL) && !this._features.forced.has(vivoProto.FEAT.DUAL));
  }

  isLocalDevice(name, mac = '') {
    const cleanMac = String(mac || '').replace(/-/g, ':').toUpperCase();
    if (cleanMac && this._localRadios.some((r) => String(r.mac || '').toUpperCase() === cleanMac)) {
      return true;
    }
    const lower = String(name || '').trim().toLowerCase();
    if (!lower) return false;
    if (lower.includes('这台电脑') || lower.includes('本机')) return true;
    try {
      const host = String(os.hostname() || '').trim().toLowerCase();
      if (host && lower.includes(host)) return true;
    } catch (_) {}
    return false;
  }

  _initBrandState(brand, name) {
    this._brand = brand;
    this._confirmedCaps = new Set();
    this._hwModel = '';
    this._hwProject = '';
    this._hwPlatform = '';
    this._audioEffectMask = null;
    this._isHiFiHardware = false;
    this._oppoSpatialSeen = false;
    this._oppoSpatialV2 = true;
    this._oppoWantSpatial = false;
    this._oppoAdaptiveLeaf = oppoProto.OPPO_NOISE_LEVEL_ADAPTIVE;
    this._oppoAdaptiveFixed = false;
    this._oppoPendingAdaptive = null;
    this._hwVendorAncMode = 0;
    this._hwPendingDual = new Map();

    if (brand === 'oppo') {
      this._decoder = new oppoProto.OppoDecoder();
      this._profile = { id: 'OPPO_OPO_V1', label: 'OPO v1 RFCOMM', gaiaVersion: 1 };
      // Dynamic capability discovery: baseline has EQ, wear, find; ANC/spatial/game unlock from packets
      this._features = {
        supported: new Set(['eq', 'wear', 'find']),
        forced: new Set(),
        has: (f) => this._features.supported.has(f),
        visible: (f) => this._features.supported.has(f),
        isExperimental: (f) => f === 'find' || f === 'spatial' || f === 'game',
        toJSON: () => {
          const out = {};
          for (const f of ['noise', 'find', 'spatial', 'dual', 'game', 'wear', 'eq']) {
            const sup = this._features.supported.has(f);
            out[f] = { supported: sup, visible: sup, forced: false, experimental: sup && (f === 'spatial' || f === 'game') };
          }
          return out;
        },
      };
      this._noiseLevels = oppoProto.sortOppoLevels(oppoProto.oppoNoiseLevels(name));
      this._oppoAdaptiveLeaf = oppoProto.oppoAdaptiveLeaf(name);
      this._oppoAdaptiveFixed = oppoProto.oppoHasAdaptiveHint(name);
    } else if (brand === 'huawei') {
      this._decoder = new huaweiProto.HuaweiDecoder();
      this._profile = { id: 'HUAWEI_SPP', label: '华为 SPP (0x5A)', gaiaVersion: 1 };
      this._features = huaweiProto.resolveHuaweiFeatures(name);
      this._noiseLevels = huaweiProto.huaweiNoiseLevelChoices(name).map((c) => c.code);
    } else {
      this._decoder = new vivoProto.GaiaDecoder();
      this._profile = vivoProto.selectProfile(name);
      this._features = vivoProto.resolveFeatures(name);
      this._noiseLevels = vivoProto.presetNoiseLevels(name);
    }
  }

  _grantOppoCap(...caps) {
    for (const c of caps) {
      if (!this._features.supported.has(c)) {
        this._features.supported.add(c);
        this._log('info', `[OPPO] 能力发现: +${c}`);
      }
    }
  }

  async _openRealTransport({ mac, name, brand, mySeq }) {
    const helperPath = this.resolveHelperPath({ autoCompile: true });
    let attempts;
    if (brand === 'oppo') {
      attempts = oppoProto.OPPO_RFCOMM_ATTEMPTS.map((a) => ({ uuid: a.uuid, port: a.port }));
    } else if (brand === 'huawei') {
      attempts = [
        { uuid: '-', port: huaweiProto.HUAWEI_SPP_CHANNEL },
        { uuid: huaweiProto.HUAWEI_SPP_UUID, port: 0 },
      ];
    } else {
      attempts = [{ uuid: vivoProto.VIVO_GAIA_UUID, port: 0 }];
    }

    const errors = [];
    for (const attempt of attempts) {
      if (mySeq !== this._connectSeq) throw new Error('连接已取消');
      const transport = this._rfcommFactory
        ? this._rfcommFactory({ mac, name, brand, profile: this._profile, uuid: attempt.uuid, port: attempt.port })
        : new RfcommProcessTransport({ helperPath, mac, uuid: attempt.uuid, port: attempt.port });
      try {
        await transport.connect();
        return transport;
      } catch (err) {
        try {
          transport.close();
        } catch (_) {}
        errors.push(`${attempt.uuid === '-' ? `ch${attempt.port}` : `${attempt.uuid.slice(0, 8)}/${attempt.port || 'SDP'}`}: ${err.message}`);
      }
    }
    throw new Error(errors.length === 1 ? errors[0] : `蓝牙控制通道连接失败：${errors.slice(-2).join('；')}`);
  }

  async connect({ mac = '', name = '', brand: explicitBrand = '', demo = false, enableLocalService = false } = {}) {
    const mySeq = ++this._connectSeq;
    this._teardownTransportOnly({ resetBattery: true });

    let resolvedBrand = detectEarbudBrand(name, explicitBrand);
    if (!resolvedBrand && demo) resolvedBrand = 'vivo';
    if (!resolvedBrand) resolvedBrand = 'vivo';

    const demoDefaults = {
      vivo: 'vivo TWS 5（演示）',
      oppo: 'OPPO Enco X4（演示）',
      huawei: 'HUAWEI FreeBuds Pro 5（演示）',
    };

    const devInfo = demo
      ? {
          mac: `DEMO:00:00:00:00:${resolvedBrand === 'oppo' ? '02' : resolvedBrand === 'huawei' ? '03' : '01'}`,
          name: name || demoDefaults[resolvedBrand] || demoDefaults.vivo,
          brand: resolvedBrand,
          isDemo: true,
        }
      : {
          mac: String(mac || '').trim().toUpperCase(),
          name: String(name || mac || 'TWS 耳机').trim(),
          brand: resolvedBrand,
          isDemo: false,
        };

    if (!devInfo.isDemo && !devInfo.mac) {
      throw new Error('请选择要连接的耳机 MAC 地址');
    }

    this._device = devInfo;
    this._initBrandState(resolvedBrand, devInfo.name);
    this._noiseMode = null;
    this._noiseLevel = null;
    this._spatial = null;
    this._gameMode = null;
    this._eqMode = null;
    this._wearDetection = null;
    this._wear = null;
    this._finding = false;
    this._firmware = '';
    this._hwModel = '';
    this._hwProject = '';
    this._hwPlatform = '';
    this._audioEffectMask = null;
    this._isHiFiHardware = false;
    this._mcRawDevices = [];
    this._multipoint = [];
    this._lastError = '';
    this._connecting = true;
    this._connected = false;
    this._statusText = '连接中…';
    this._emitState();

    try {
      if (!devInfo.isDemo && enableLocalService) {
        const known = this._allPaired.find((d) => d.mac === devInfo.mac);
        if (!known || !known.connected) {
          this._log('info', `正在通过 Windows 蓝牙接口连接 ${devInfo.name} (${devInfo.mac})...`);
          await this.connectLocalBluetooth(devInfo.mac).catch((err) => {
            this._log('warn', `系统蓝牙预连接提示: ${err.message}`);
          });
          if (mySeq !== this._connectSeq) return this.getStatus();
          await new Promise((r) => setTimeout(r, 1200));
          if (mySeq !== this._connectSeq) return this.getStatus();
        }
      }

      let transport;
      if (devInfo.isDemo) {
        if (resolvedBrand === 'oppo') transport = new oppoProto.DemoOppoTransport(devInfo.name);
        else if (resolvedBrand === 'huawei') transport = new huaweiProto.DemoHuaweiTransport(devInfo.name);
        else transport = new vivoProto.DemoTwsTransport(devInfo.name);
        await transport.connect();
      } else {
        transport = await this._openRealTransport({ mac: devInfo.mac, name: devInfo.name, brand: resolvedBrand, mySeq });
      }

      if (mySeq !== this._connectSeq) {
        transport.close();
        return this.getStatus();
      }

      this._transport = transport;
      transport.on('data', (chunk) => {
        if (this._transport !== transport) return;
        for (const frameObj of this._decoder.offer(chunk)) {
          this._onFrame(frameObj);
        }
      });
      transport.on('error', (err) => {
        if (this._transport !== transport) return;
        this._lastError = err && err.message ? err.message : String(err);
        this._log('error', this._lastError);
        this._emitState();
      });
      transport.on('close', (info) => {
        if (this._transport !== transport) return;
        this._clearTimers();
        this._transport = null;
        this._connecting = false;
        this._connected = false;
        this._battery.markAllStale();
        this._statusText = '已断开';
        if (info && info.reason && info.reason !== 'local') {
          this._log('info', `耳机连接已断开 (${info.reason})`);
        }
        this._emitState();
      });

      this._connecting = false;
      this._connected = true;
      const disp = this._displayName(devInfo.name);
      this._statusText = `已连接 · ${disp}`;
      this._log('info', `已连接耳机 ${devInfo.name} (${devInfo.mac}) [${BRAND_LABELS[resolvedBrand] || resolvedBrand} · ${this._profile.label}]`);
      this._emitState();

      this._runInitialQueries();
      return this.getStatus();
    } catch (err) {
      if (mySeq === this._connectSeq) {
        this._clearTimers();
        if (this._transport) {
          try {
            this._transport.close();
          } catch (_) {}
          this._transport = null;
        }
        this._connecting = false;
        this._connected = false;
        this._statusText = '连接失败';
        this._lastError = err && err.message ? err.message : String(err);
        this._log('error', `耳机连接失败: ${this._lastError}`);
        this._emitState();
      }
      throw err;
    }
  }

  _displayName(name) {
    if (this._brand === 'oppo') return oppoProto.displayOppoModelName(name);
    if (this._brand === 'huawei') return huaweiProto.displayHuaweiModelName(name);
    return vivoProto.displayModelName(this._hwModel || name);
  }

  _canonicalModel(name) {
    if (this._brand === 'oppo') return oppoProto.findOppoModel(name) || '';
    if (this._brand === 'huawei') return huaweiProto.findHuaweiModel(name) || '';
    return this._hwModel || vivoProto.findModel(name) || '';
  }

  _runInitialQueries() {
    this._clearTimers();
    let cmds = [];
    if (this._brand === 'oppo') {
      cmds = oppoProto.buildOppoInitialCommands();
    } else if (this._brand === 'huawei') {
      cmds = huaweiProto.buildHuaweiInitialCommands(this._device ? this._device.name : '');
    } else {
      cmds = vivoProto.buildInitialCommands(this._profile, {
        spatial: this._features.has(vivoProto.FEAT.SPATIAL),
        game: this._features.has(vivoProto.FEAT.GAME),
      });
      if (this.wantsDual()) {
        cmds.push(vivoProto.encodeQueryMultiConnect(this._profile));
      }
    }

    cmds.forEach((cmdBuf, idx) => {
      const t = setTimeout(() => {
        if (!this._connected) return;
        try { this._sendRaw(cmdBuf); } catch (_) {}
      }, idx * 140);
      if (typeof t.unref === 'function') t.unref();
      this._initTimers.push(t);
    });

    if (this._brand === 'oppo') {
      const fallbackDelay = cmds.length * 140 + 800;
      const tFallback = setTimeout(() => {
        if (!this._connected || this._oppoSpatialSeen) return;
        this._oppoSpatialV2 = false;
        try {
          this._sendRaw(oppoProto.oppoCmdSwitchGet([oppoProto.OPPO_SWITCH_SPATIAL_V1, oppoProto.OPPO_SWITCH_HEAD_TRACK]));
        } catch (_) {}
      }, fallbackDelay);
      if (typeof tFallback.unref === 'function') tFallback.unref();
      this._auxTimers.push(tFallback);
    }

    this._pollTimer = setInterval(() => {
      if (!this._connected) return;
      try {
        if (this._brand === 'oppo') {
          this._sendRaw(oppoProto.oppoCmdBattery());
          this._sendRaw(oppoProto.oppoCmdNoiseGet());
          this._sendRaw(oppoProto.oppoCmdSpatialGet());
        } else if (this._brand === 'huawei') {
          this._sendRaw(huaweiProto.hwCmdBattery());
          if (this._features.has('noise')) this._sendRaw(huaweiProto.hwCmdAncGet());
          if (this._features.has('dual')) {
            if (this._hwPendingDual && typeof this._hwPendingDual.clear === 'function') {
              this._hwPendingDual.clear();
            }
            this._sendRaw(huaweiProto.hwCmdDualEnumerate());
          }
        } else {
          this._sendRaw(vivoProto.encodeQueryBattery());
          if (this.wantsDual()) this._sendRaw(vivoProto.encodeQueryMultiConnect(this._profile));
        }
      } catch (_) {}
    }, 30000);
    if (typeof this._pollTimer.unref === 'function') this._pollTimer.unref();
  }

  _teardownTransportOnly({ resetBattery = false } = {}) {
    this._clearTimers();
    const t = this._transport;
    this._transport = null;
    if (t) {
      try {
        t.close();
      } catch (_) {}
    }
    this._connecting = false;
    this._connected = false;
    if (resetBattery) {
      this._battery.reset();
    } else {
      this._battery.markAllStale();
    }
  }

  disconnect() {
    this._connectSeq += 1;
    this._teardownTransportOnly({ resetBattery: false });
    this._spatial = null;
    this._gameMode = null;
    this._noiseLevel = null;
    this._finding = false;
    this._mcRawDevices = [];
    this._multipoint = [];
    this._statusText = '已断开';
    this._emitState();
    return this.getStatus();
  }

  stop() {
    this._connectSeq += 1;
    this._teardownTransportOnly({ resetBattery: false });
    this._statusText = '已断开';
  }

  _sendRaw(buf) {
    if (!this._transport || !this._connected) {
      throw new Error('耳机未连接');
    }
    this._transport.send(buf);
  }

  _onFrame(fr) {
    if (this._brand === 'oppo') {
      this._onOppoFrame(fr);
    } else if (this._brand === 'huawei') {
      this._onHuaweiFrame(fr);
    } else {
      this._onVivoFrame(fr);
    }
  }

  // ---- vivo GAIA frame dispatch ----
  _considerVivoNoiseLevel(level) {
    if (level === null || level === undefined || !vivoProto.isKnownNoiseLevel(level)) return;
    if (this._noiseLevels.length === 0) {
      if (!vivoProto.NOISE_SCENE_LEVELS.includes(level)) return;
      this._noiseLevels = [...vivoProto.NOISE_LEVEL_ORDER];
      this._log('info', `回包出现场景降噪档位 0x${level.toString(16).toUpperCase().padStart(2, '0')}，已启用分档降噪`);
    } else if (!this._noiseLevels.includes(level)) {
      this._noiseLevels = vivoProto.orderNoiseLevels([...this._noiseLevels, level]);
    }
    if (this._noiseLevel !== level) {
      this._noiseLevel = level;
      this._log('info', `当前降噪档位: ${vivoProto.noiseLevelLabel(level) || level}`);
    }
  }

  _onVivoFrame(fr) {
    try {
      if (fr.vendor === vivoProto.GAIA_VENDOR && fr.command === vivoProto.CMD.HANDSHAKE_RESPONSE) {
        this._log('info', 'GAIA 握手成功');
        return;
      }
      if (vivoProto.isPeerTimeRequest(fr)) {
        if (this._transport && this._connected) {
          this._sendRaw(vivoProto.encodeHostTime(new Date(), this._profile.gaiaVersion));
        }
        return;
      }
      const b = vivoProto.parseBattery(fr);
      if (b) {
        this._battery.update(b);
        this._emitState();
        return;
      }
      const ns = vivoProto.parseNoiseState(fr);
      if (ns) {
        this._confirmedCaps.add('noise');
        this._noiseMode = ns.mode;
        this._considerVivoNoiseLevel(ns.level);
        this._emitState();
        return;
      }
      const sp = vivoProto.parseSpatial(fr);
      if (sp !== null) {
        this._spatial = sp;
        this._emitState();
        return;
      }
      const gm = vivoProto.parseLowLatency(fr);
      if (gm !== null) {
        this._gameMode = gm;
        this._emitState();
        return;
      }
      const wd = vivoProto.parseWearDetection(fr);
      if (wd !== null) {
        this._wearDetection = wd;
        this._emitState();
        return;
      }
      const eq = vivoProto.parseEq(fr);
      if (eq !== null) {
        this._eqMode = eq;
        this._emitState();
        return;
      }
      const fd = vivoProto.parseFind(fr);
      if (fd !== null) {
        this._finding = fd;
        this._emitState();
        return;
      }
      const w = vivoProto.parseWear(fr);
      if (w) {
        this._wear = w;
        this._emitState();
        return;
      }
      const fw = vivoProto.parseFirmware(fr);
      if (fw) {
        this._firmware = fw;
        this._emitState();
        return;
      }
      const plat = vivoProto.parsePlatformInfo(fr);
      if (plat) {
        this._hwPlatform = plat.platform || '';
        this._hwProject = plat.project || '';
        if (plat.canonicalModel) {
          this._hwModel = plat.canonicalModel;
          this._features = vivoProto.resolveFeatures(plat.canonicalModel);
          if (this._noiseLevels.length === 0) {
            this._noiseLevels = vivoProto.presetNoiseLevels(plat.canonicalModel);
          }
          if (plat.canonicalModel.includes('Hi-Fi')) {
            this._isHiFiHardware = true;
          }
          this._statusText = `已连接 · ${plat.canonicalModel}`;
          this._log('info', `[vivo] 硬件识别: project=${plat.project} -> ${plat.canonicalModel}`);
        }
        this._emitState();
        return;
      }
      const sf2 = vivoProto.parseSupportFeaturesV2(fr);
      if (sf2) {
        if (sf2.audioEffectMask !== null) {
          this._audioEffectMask = sf2.audioEffectMask;
        }
        if (sf2.hifi) {
          this._isHiFiHardware = true;
        }
        this._log('info', `[vivo] 硬件能力表 (0x821D): audioEffectMask=${sf2.audioEffectMask}, hifi=${sf2.hifi}`);
        this._emitState();
        return;
      }
      const mc = vivoProto.parseMultiConnect(fr);
      if (mc) {
        this._mcRawDevices = mc.devices;
        this._multipoint = mc.devices.map((d) => ({
          name: d.name || d.mac,
          mac: d.mac,
          status: d.status,
          active: d.active,
          isLocal: this.isLocalDevice(d.name, d.mac),
        }));
        this._emitState();
      }
    } catch (err) {
      this._log('warn', `耳机帧解析异常: ${err.message}`);
    }
  }

  // ---- OPPO OPO v1 frame dispatch ----
  _handleOppoNoise(payload) {
    const raw = oppoProto.parseOppoNoiseIndex(payload);
    const mode = oppoProto.parseOppoNoise(payload);
    if (raw !== null && raw !== 0 && raw !== 3) {
      this._grantOppoCap('noise');
    }
    if (mode !== null) {
      this._noiseMode = mode;
      // Adaptive self-healing (Air4 Pro without leaf 11 falls back to transparency=2)
      if (this._oppoPendingAdaptive) {
        const { deadline, leaf } = this._oppoPendingAdaptive;
        if (Date.now() > deadline) {
          this._oppoPendingAdaptive = null;
        } else if (mode === 2 && leaf === oppoProto.OPPO_NOISE_LEVEL_ADAPTIVE) {
          this._oppoPendingAdaptive = null;
          this._oppoAdaptiveLeaf = oppoProto.OPPO_NOISE_LEVEL_SMART;
          this._log('info', '[OPPO] 自适应被回读成通透，改用 index 7 重试');
          this._sendRaw(oppoProto.oppoCmdNoiseSetLevel(oppoProto.OPPO_NOISE_LEVEL_SMART));
          this._sendRaw(oppoProto.oppoCmdNoiseGet());
        } else if (mode === 0 && raw === oppoProto.OPPO_NOISE_LEVEL_ADAPTIVE) {
          this._oppoPendingAdaptive = null;
        }
      }
    }
    if (!this._oppoAdaptiveFixed && (raw === oppoProto.OPPO_NOISE_LEVEL_SMART || raw === oppoProto.OPPO_NOISE_LEVEL_ADAPTIVE) && raw !== this._oppoAdaptiveLeaf) {
      this._oppoAdaptiveLeaf = raw;
      this._log('info', `[OPPO] 自适应叶子按回包修正为 index ${raw}`);
    }
    const level = oppoProto.oppoLevelOf(raw);
    if (level !== null) {
      if (this._noiseLevels.length === 0) {
        this._noiseLevels = oppoProto.OPPO_NOISE_LEVEL_ORDER.map((o) => o.code);
      } else if (!this._noiseLevels.includes(level)) {
        this._noiseLevels = oppoProto.sortOppoLevels([...this._noiseLevels, level]);
      }
      this._noiseLevel = level;
    } else if (raw !== null) {
      this._noiseLevel = null;
    }
    this._emitState();
  }

  _onOppoFrame(fr) {
    try {
      const cmd = fr.cmd;
      const p = fr.payload;
      if (cmd === oppoProto.OPPO_CMD.PEER_TIME_REQ) {
        if (this._transport && this._connected) {
          this._sendRaw(oppoProto.oppoCmdHostTime());
        }
        return;
      }
      if (cmd === oppoProto.OPPO_CMD.PEER_CAP_REQ) return;
      if (cmd === 0x8100) {
        this._log('info', `[OPPO] 握手成功`);
        return;
      }
      if (cmd === 0x8106 || cmd === oppoProto.OPPO_CMD.EVENT_BATTERY) {
        const body = cmd === oppoProto.OPPO_CMD.EVENT_BATTERY ? p.subarray(1) : p;
        const b = oppoProto.parseOppoBattery(body);
        if (b) {
          this._battery.update(b);
          this._emitState();
        }
        return;
      }
      if (cmd === 0x8109 || cmd === oppoProto.OPPO_CMD.EVENT_WEAR) {
        const body = cmd === oppoProto.OPPO_CMD.EVENT_WEAR ? p.subarray(1) : p;
        const w = oppoProto.parseOppoWear(body);
        if (w) {
          this._wear = w;
          this._emitState();
        }
        return;
      }
      if (cmd === 0x810c || cmd === oppoProto.OPPO_CMD.EVENT_NOISE) {
        const body = cmd === oppoProto.OPPO_CMD.EVENT_NOISE ? p.subarray(1) : p;
        this._handleOppoNoise(body);
        return;
      }
      if (cmd === 0x812a) {
        this._oppoSpatialSeen = true;
        this._oppoSpatialV2 = true;
        const mode = oppoProto.parseOppoSpatial(p);
        if (mode !== null) {
          this._grantOppoCap('spatial');
          this._spatial = Boolean(mode);
          this._emitState();
        }
        return;
      }
      if (cmd === 0x8422) {
        if (fr.status === 0x00) {
          this._oppoSpatialSeen = true;
          this._oppoSpatialV2 = true;
        } else {
          this._oppoSpatialV2 = false;
          this._log('info', `[OPPO] 0x0422 写入被拒 (${oppoProto.oppoStatusText(fr.status)})，改用功能开关 27`);
          this._sendRaw(oppoProto.oppoCmdSwitchSet(oppoProto.OPPO_SWITCH_SPATIAL_V1, this._oppoWantSpatial));
        }
        return;
      }
      if (cmd === 0x810d || cmd === oppoProto.OPPO_CMD.EVENT_SWITCH) {
        const body = cmd === 0x810d ? p : (p.length && p[0] === 0 ? p.subarray(1) : p);
        const vals = oppoProto.parseOppoSwitchValues(body);
        if (vals) {
          if (vals[oppoProto.OPPO_SWITCH_GAME] !== undefined) {
            this._grantOppoCap('game');
            this._gameMode = Boolean(vals[oppoProto.OPPO_SWITCH_GAME]);
          }
          if (vals[oppoProto.OPPO_SWITCH_WEAR_DETECT] !== undefined) {
            this._wearDetection = Boolean(vals[oppoProto.OPPO_SWITCH_WEAR_DETECT]);
          }
          if (vals[oppoProto.OPPO_SWITCH_SPATIAL_V1] !== undefined) {
            this._grantOppoCap('spatial');
            if (!this._oppoSpatialSeen) this._spatial = Boolean(vals[oppoProto.OPPO_SWITCH_SPATIAL_V1]);
          }
          if (vals[oppoProto.OPPO_SWITCH_HEAD_TRACK]) {
            this._grantOppoCap('spatial');
          }
          this._emitState();
        }
        return;
      }
      if (cmd === 0x810f || cmd === oppoProto.OPPO_CMD.EVENT_EQ) {
        const preset = cmd === 0x810f ? oppoProto.parseOppoEq(p) : (p.length ? p[0] : null);
        if (preset !== null) {
          this._eqMode = preset;
          this._emitState();
        }
        return;
      }
      if (cmd === 0x8105) {
        const fw = oppoProto.parseOppoFirmware(p);
        if (fw) {
          this._firmware = fw;
          this._emitState();
        }
      }
    } catch (err) {
      this._log('warn', `[OPPO] 帧解析异常: ${err.message}`);
    }
  }

  // ---- Huawei SPP (0x5A) frame dispatch ----
  _onHuaweiFrame(pkg) {
    try {
      const info = huaweiProto.parseHuaweiInfo(pkg);
      if (info && info.firmware) {
        this._firmware = info.firmware;
        this._emitState();
        return;
      }
      const bat = huaweiProto.parseHuaweiBattery(pkg);
      if (bat) {
        this._battery.update(bat);
        this._emitState();
        return;
      }
      const anc = huaweiProto.parseHuaweiAnc(pkg);
      if (anc) {
        this._hwVendorAncMode = anc.vendorMode;
        this._noiseMode = anc.mode;
        if (anc.level !== null) this._noiseLevel = anc.level;
        this._emitState();
        return;
      }
      const eq = huaweiProto.parseHuaweiEq(pkg, this._device ? this._device.name : '');
      if (eq !== null) {
        this._eqMode = eq;
        this._emitState();
        return;
      }
      const w = huaweiProto.parseHuaweiWear(pkg);
      if (w) {
        this._wear = w;
        this._emitState();
        return;
      }
      const ll = huaweiProto.parseHuaweiLowLatency(pkg);
      if (ll !== null) {
        this._gameMode = ll;
        this._emitState();
        return;
      }
      if (pkg.cmd === huaweiProto.HUAWEI_CMD.DUAL_CHANGE_EVENT) {
        this._hwPendingDual = new Map();
        if (this._connected) this._sendRaw(huaweiProto.hwCmdDualEnumerate());
        return;
      }
      const dcRow = huaweiProto.parseHuaweiDualConnectRow(pkg);
      if (dcRow) {
        this._hwPendingDual.set(dcRow.index, dcRow);
        if (this._hwPendingDual.size >= dcRow.totalCount) {
          const ordered = Array.from(this._hwPendingDual.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([, row]) => ({
              name: row.name || row.mac,
              mac: row.mac,
              status: row.status,
              active: row.active,
              isLocal: this.isLocalDevice(row.name, row.mac),
            }));
          this._hwPendingDual.clear();
          this._multipoint = ordered;
          this._emitState();
        }
      }
    } catch (err) {
      this._log('warn', `[华为] 帧解析异常: ${err.message}`);
    }
  }

  refreshState() {
    if (!this._connected) throw new Error('耳机未连接');
    if (this._brand === 'oppo') {
      for (const c of [oppoProto.oppoCmdBattery(), oppoProto.oppoCmdNoiseGet(), oppoProto.oppoCmdEqGet(), oppoProto.oppoCmdSpatialGet()]) {
        this._sendRaw(c);
      }
    } else if (this._brand === 'huawei') {
      this._sendRaw(huaweiProto.hwCmdBattery());
      if (this._features.has('noise')) this._sendRaw(huaweiProto.hwCmdAncGet());
      if (this._features.has('eq')) this._sendRaw(huaweiProto.hwCmdEqGet());
      if (this._features.has('dual')) {
        this._hwPendingDual.clear();
        this._sendRaw(huaweiProto.hwCmdDualEnumerate());
      }
    } else {
      this._sendRaw(vivoProto.encodeQueryBattery());
      this._sendRaw(vivoProto.encodeQueryNoise(this._profile));
      if (this.wantsDual()) this._sendRaw(vivoProto.encodeQueryMultiConnect(this._profile));
    }
    return this.getStatus();
  }

  setNoiseMode(mode) {
    const modeNum = Number(mode);
    if (![0, 1, 2].includes(modeNum)) throw new Error(`无效降噪模式: ${mode}`);
    if (this._brand === 'oppo') {
      this._oppoPendingAdaptive = null;
      this._sendRaw(oppoProto.oppoCmdNoiseSet(modeNum));
      this._sendRaw(oppoProto.oppoCmdNoiseGet());
    } else if (this._brand === 'huawei') {
      this._sendRaw(huaweiProto.hwCmdAncSet(modeNum));
      this._sendRaw(huaweiProto.hwCmdAncGet());
    } else {
      const level = this._noiseLevels.length > 0 && this._noiseLevel !== null ? this._noiseLevel : null;
      this._sendRaw(vivoProto.encodeSetNoise(modeNum, this._profile, level));
    }
    return this.getStatus();
  }

  setNoiseLevel(level) {
    const lvlNum = Number(level);
    if (this._brand === 'oppo') {
      const leaf = lvlNum === oppoProto.OPPO_NOISE_LEVEL_ADAPTIVE ? this._oppoAdaptiveLeaf : lvlNum;
      if (this._noiseMode !== 0) this._sendRaw(oppoProto.oppoCmdNoiseSet(0));
      this._sendRaw(oppoProto.oppoCmdNoiseSetLevel(leaf));
      if (lvlNum === oppoProto.OPPO_NOISE_LEVEL_ADAPTIVE && leaf === oppoProto.OPPO_NOISE_LEVEL_ADAPTIVE && !this._oppoAdaptiveFixed) {
        this._oppoPendingAdaptive = { deadline: Date.now() + 2000, leaf };
      } else {
        this._oppoPendingAdaptive = null;
      }
      this._sendRaw(oppoProto.oppoCmdNoiseGet());
    } else if (this._brand === 'huawei') {
      this._sendRaw(huaweiProto.hwCmdAncSetLevel(lvlNum, 1));
      this._sendRaw(huaweiProto.hwCmdAncGet());
    } else {
      if (!vivoProto.isKnownNoiseLevel(lvlNum)) throw new Error(`未知降噪档位: ${level}`);
      this._sendRaw(vivoProto.encodeSetNoise(0, this._profile, lvlNum));
    }
    return this.getStatus();
  }

  setSpatial(enabled) {
    const on = Boolean(enabled);
    if (this._brand === 'oppo') {
      this._oppoWantSpatial = on;
      if (this._oppoSpatialV2) {
        this._sendRaw(oppoProto.oppoCmdSpatialSet(on ? 1 : 0));
        this._sendRaw(oppoProto.oppoCmdSpatialGet());
      } else {
        this._sendRaw(oppoProto.oppoCmdSwitchSet(oppoProto.OPPO_SWITCH_SPATIAL_V1, on));
        this._sendRaw(oppoProto.oppoCmdSwitchGet([oppoProto.OPPO_SWITCH_SPATIAL_V1]));
      }
    } else if (this._brand === 'huawei') {
      throw new Error('华为耳机暂不支持空间音频开关');
    } else {
      this._sendRaw(vivoProto.encodeSetSpatial(on, this._profile));
    }
    return this.getStatus();
  }

  setGameMode(enabled) {
    const on = Boolean(enabled);
    if (this._brand === 'oppo') {
      this._sendRaw(oppoProto.oppoCmdSwitchSet(oppoProto.OPPO_SWITCH_GAME, on));
      this._sendRaw(oppoProto.oppoCmdSwitchGet([oppoProto.OPPO_SWITCH_GAME]));
    } else if (this._brand === 'huawei') {
      this._sendRaw(huaweiProto.hwCmdLowLatencySet(on));
      this._sendRaw(huaweiProto.hwCmdLowLatencyGet());
    } else {
      this._sendRaw(vivoProto.encodeSetLowLatency(on, this._profile));
    }
    return this.getStatus();
  }

  setEq(code) {
    const c = Number(code);
    if (this._brand === 'oppo') {
      this._sendRaw(oppoProto.oppoCmdEqSet(c));
      this._sendRaw(oppoProto.oppoCmdEqGet());
    } else if (this._brand === 'huawei') {
      const pid = huaweiProto.huaweiPresetId(this._device ? this._device.name : '', c);
      if (pid === null) throw new Error(`该华为耳机不支持预设 ${c}`);
      this._sendRaw(huaweiProto.hwCmdEqSet(pid));
      this._sendRaw(huaweiProto.hwCmdEqGet());
    } else {
      this._sendRaw(vivoProto.encodeSetEq(c, this._profile));
    }
    return this.getStatus();
  }

  setWearDetection(enabled) {
    const on = Boolean(enabled);
    if (this._brand === 'oppo') {
      this._sendRaw(oppoProto.oppoCmdSwitchSet(oppoProto.OPPO_SWITCH_WEAR_DETECT, on));
      this._sendRaw(oppoProto.oppoCmdSwitchGet([oppoProto.OPPO_SWITCH_WEAR_DETECT]));
    } else if (this._brand === 'huawei') {
      throw new Error('当前华为驱动暂不支持切换佩戴检测开关');
    } else {
      this._sendRaw(vivoProto.encodeSetWearDetection(on, this._profile));
    }
    return this.getStatus();
  }

  setFindDevice(start) {
    const flag = Boolean(start);
    this._finding = flag;
    if (this._brand === 'oppo') {
      this._sendRaw(oppoProto.oppoCmdFind(flag));
    } else if (this._brand === 'huawei') {
      throw new Error('华为协议暂不支持查找耳机响铃');
    } else {
      this._sendRaw(vivoProto.encodeFindDevice(flag, this._profile));
    }
    this._emitState();
    return this.getStatus();
  }

  async setMultiConnectAction({ mac, action, isLocal = undefined } = {}) {
    const targetMac = String(mac || '').trim().toUpperCase();
    if (!targetMac) throw new Error('缺少目标设备 MAC');
    const act = String(action || '').toLowerCase();
    const shouldConnect = act === 'connect' || act === 'enable' || act === '1';

    const matchRow = this._multipoint.find((d) => d.mac === targetMac);
    const local = isLocal !== undefined ? Boolean(isLocal) : Boolean(matchRow ? matchRow.isLocal : this.isLocalDevice('', targetMac));

    if (local) {
      if (shouldConnect) return this.connectLocalBluetooth(targetMac);
      return this.disconnectLocalBluetooth(targetMac);
    }

    if (!this._connected) throw new Error('耳机未连接');

    if (this._brand === 'huawei') {
      const cmdId = shouldConnect ? huaweiProto.HUAWEI_DC_CMD.CONNECT : huaweiProto.HUAWEI_DC_CMD.DISCONNECT;
      this._sendRaw(huaweiProto.hwCmdDualExecute(cmdId, targetMac));
      if (this._mcRecheckTimer) clearTimeout(this._mcRecheckTimer);
      this._mcRecheckTimer = setTimeout(() => {
        this._mcRecheckTimer = null;
        if (this._connected) {
          try {
            this._hwPendingDual.clear();
            this._sendRaw(huaweiProto.hwCmdDualEnumerate());
          } catch (_) {}
        }
      }, 1500);
      if (typeof this._mcRecheckTimer.unref === 'function') this._mcRecheckTimer.unref();
      return { ok: true, mac: targetMac, action: shouldConnect ? 'connect' : 'disconnect' };
    }

    if (this._brand === 'oppo') {
      throw new Error('OPPO 耳机暂不支持多设备列表远端切换');
    }

    if (!this._mcRawDevices.length) throw new Error('暂无双连设备列表');
    const newStatus = shouldConnect ? vivoProto.MC_CONNECTED_INACTIVE : vivoProto.MC_DISCONNECTED;
    let matched = false;
    const updated = this._mcRawDevices.map((d) => {
      if (d.mac.toUpperCase() === targetMac) {
        matched = true;
        return { ...d, status: newStatus };
      }
      return d;
    });
    if (!matched) throw new Error(`双连列表中找不到设备 ${targetMac}`);
    this._sendRaw(vivoProto.encodeSetMultiConnect(updated, this._profile));
    this._log('info', `[实验] 已下发 0x014A 全量双连列表 (${shouldConnect ? '连接' : '断开'} ${targetMac})，2 秒后回查`);

    if (this._mcRecheckTimer) clearTimeout(this._mcRecheckTimer);
    this._mcRecheckTimer = setTimeout(() => {
      this._mcRecheckTimer = null;
      if (this._connected) {
        try {
          this._sendRaw(vivoProto.encodeQueryMultiConnect(this._profile));
        } catch (_) {}
      }
    }, 2000);
    if (typeof this._mcRecheckTimer.unref === 'function') this._mcRecheckTimer.unref();

    return { ok: true, experimental: true, mac: targetMac, action: shouldConnect ? 'connect' : 'disconnect' };
  }

  getStatus() {
    const featJson = this._features.toJSON();
    if (this._brand === 'vivo' && this._confirmedCaps.has('noise') && featJson.noise) {
      featJson.noise.supported = true;
      featJson.noise.visible = true;
    }

    let noiseLevelLabel = '';
    let noiseLevelChoices = [];
    let eqOptions = vivoProto.EQ_OPTIONS;
    const devName = this._device ? this._device.name : '';

    if (this._brand === 'oppo') {
      noiseLevelLabel = this._noiseLevel !== null ? oppoProto.oppoLevelLabel(this._noiseLevel) : '';
      noiseLevelChoices = oppoProto.buildOppoNoiseLevelChoices(this._noiseLevels);
      eqOptions = oppoProto.OPPO_EQ_OPTIONS;
    } else if (this._brand === 'huawei') {
      noiseLevelLabel = this._noiseLevel !== null ? huaweiProto.huaweiNoiseLevelLabel(this._noiseLevel) : '';
      noiseLevelChoices = huaweiProto.huaweiNoiseLevelChoices(devName);
      eqOptions = huaweiProto.huaweiEqOptions(devName);
    } else {
      noiseLevelLabel = this._noiseLevel !== null ? vivoProto.noiseLevelLabel(this._noiseLevel) : '';
      noiseLevelChoices = vivoProto.buildNoiseLevelChoices(this._noiseLevels);
      eqOptions = vivoProto.buildVivoEqOptions(this._hwModel || devName, {
        audioEffectMask: this._audioEffectMask,
        currentEq: this._eqMode,
      });
    }
    const resolvedModelName = this._hwModel || devName;
    const isHiFi = Boolean(
      this._isHiFiHardware || /hi-?fi/i.test(resolvedModelName)
    );

    return {
      platformSupported: process.platform === 'win32' || Boolean(this._helperRunner),
      helperReady: process.platform !== 'win32' ? Boolean(this._helperRunner) : fs.existsSync(this.resolveHelperPath()),
      connecting: this._connecting,
      connected: this._connected,
      brand: this._brand,
      brandLabel: BRAND_LABELS[this._brand] || '',
      statusText: this._statusText,
      lastError: this._lastError,
      isHiFi,
      hardwareProject: this._hwProject,
      audioEffectMask: this._audioEffectMask,
      device: this._device
        ? {
            ...this._device,
            brand: this._brand,
            brandLabel: BRAND_LABELS[this._brand] || '',
            displayName: this._displayName(this._device.name),
            canonicalModel: this._canonicalModel(this._device.name),
            hardwareProject: this._hwProject,
            isHeadphones: this._brand === 'huawei' ? huaweiProto.isHuaweiHeadphones(this._device.name) : this._brand === 'vivo' ? vivoProto.isHeadphones(this._device.name) : false,
          }
        : null,
      profile: {
        id: this._profile.id,
        label: this._profile.label,
        gaiaVersion: this._profile.gaiaVersion,
      },
      features: featJson,
      battery: this._battery.toJSON(),
      noiseMode: this._noiseMode,
      noiseLevel: this._noiseLevel,
      noiseLevelLabel,
      noiseLevelChoices,
      spatial: this._spatial,
      gameMode: this._gameMode,
      eqMode: this._eqMode,
      eqOptions,
      wearDetection: this._wearDetection,
      wear: this._wear,
      finding: this._finding,
      firmware: this._firmware,
      multipoint: this._multipoint,
      localRadios: this._localRadios,
      devices: this._discovered,
      allPairedDevices: this._allPaired,
      lastDiscoverAt: this._lastDiscoverAt,
    };
  }
}

module.exports = {
  VivoTwsManager,
  RfcommProcessTransport,
  detectEarbudBrand,
  classifyPairedDevice,
  BRAND_LABELS,
};
