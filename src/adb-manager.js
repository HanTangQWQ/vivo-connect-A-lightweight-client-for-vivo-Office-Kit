'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

/**
 * Manages USB Android device discovery, port forwarding, and AdbPortalService startup via bundled adb.exe.
 */
class AdbManager {
  constructor(adbPath) {
    this.adbPath = adbPath || AdbManager.resolveAdbPath();
    // serial -> hardware identity (ro.serialno), used to correlate USB and wireless transports
    this._identityCache = new Map();
  }

  /**
   * Classify an ADB serial as a wired (USB) or wireless (tcp/ip) transport.
   * @param {string} serial
   * @returns {'usb'|'wireless'}
   */
  static classifyTransport(serial) {
    return /:\d+$/.test(String(serial || '')) ? 'wireless' : 'usb';
  }

  /**
   * Cached hardware identity for an ADB serial (empty when unknown).
   * @param {string} serial
   * @returns {string}
   */
  getIdentity(serial) {
    return this._identityCache.get(String(serial || '')) || '';
  }

  /**
   * Query and cache the hardware identity (`ro.serialno`) of one ADB serial.
   * @param {string} serial
   * @returns {Promise<string>}
   */
  async resolveIdentity(serial) {
    const key = String(serial || '').trim();
    if (!key) return '';
    if (this._identityCache.has(key)) return this._identityCache.get(key);
    let value = (await this._safeShell(key, ['getprop', 'ro.serialno'])).trim();
    if (!value) value = (await this._safeShell(key, ['getprop', 'ro.boot.serialno'])).trim();
    if (value) this._identityCache.set(key, value);
    return value;
  }

  /**
   * Locate bundled adb.exe in pcsuite/adb_41 or pcsuite/adb, with env/PATH fallback.
   * @returns {string}
   */
  static resolveAdbPath() {
    if (process.env.VIVO_ADB_PATH && fs.existsSync(process.env.VIVO_ADB_PATH)) {
      return process.env.VIVO_ADB_PATH;
    }
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'adb', 'adb.exe') : '',
      path.resolve(__dirname, '..', 'vendor', 'adb', 'adb.exe'),
      path.resolve(__dirname, '..', '..', 'pcsuite', 'adb_41', 'adb.exe'),
      path.resolve(__dirname, '..', '..', 'pcsuite', 'adb', 'adb.exe'),
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return 'adb';
  }

  /**
   * Execute adb.exe with argument array (no shell interpolation).
   * @param {string[]} args
   * @param {number} [timeoutMs]
   * @returns {Promise<{stdout: string, stderr: string}>}
   */
  runAdb(args, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      execFile(
        this.adbPath,
        args,
        { timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) {
            err.stdout = stdout || '';
            err.stderr = stderr || '';
            reject(err);
            return;
          }
          resolve({ stdout: stdout || '', stderr: stderr || '' });
        }
      );
    });
  }

  /**
   * Safely query a single adb shell output string; returns empty string on error.
   * @param {string} serial
   * @param {string[]} shellArgs
   * @returns {Promise<string>}
   */
  async _safeShell(serial, shellArgs) {
    try {
      const { stdout } = await this.runAdb(['-s', serial, 'shell', ...shellArgs], 5000);
      return stdout.trim();
    } catch (_) {
      return '';
    }
  }

  /**
   * List connected ADB devices with transport (`usb` / `wireless`), model, type, connbase_id,
   * lock state and pcsuite package check. `quick` skips the shell enrichment and only uses
   * the cached hardware identity, which keeps polling cheap.
   * @param {{ quick?: boolean }} [opts]
   * @returns {Promise<Array<object>>}
   */
  async listDevices({ quick = false } = {}) {
    const { stdout } = await this.runAdb(['devices', '-l'], 8000);
    const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const rawDevices = [];

    for (const line of lines) {
      if (line.startsWith('List of devices') || line.startsWith('*')) continue;
      const parts = line.split(/\s+/);
      if (parts.length < 2) continue;
      const serial = parts[0];
      const state = parts[1];
      const meta = {};
      for (const token of parts.slice(2)) {
        const idx = token.indexOf(':');
        if (idx > 0) meta[token.slice(0, idx)] = token.slice(idx + 1);
      }
      rawDevices.push({ serial, state, meta });
    }

    const baseDevice = ({ serial, state, meta }) => {
      const modelName = meta.model || serial;
      return {
        serial,
        state,
        transport: AdbManager.classifyTransport(serial),
        hardwareId: this.getIdentity(serial),
        model: modelName,
        brand: '',
        deviceType: /\bpad\b|^IPA|^DPD/i.test(modelName) ? 'pad' : 'phone',
        sdkVer: null,
        androidVersion: '',
        connbaseId: '',
        pcsuiteInstalled: null,
        screenLocked: null,
        usbOfficeSuite: '',
      };
    };

    if (quick) {
      return rawDevices.map(baseDevice);
    }

    const enriched = await Promise.all(
      rawDevices.map(async ({ serial, state, meta }) => {
        const base = baseDevice({ serial, state, meta });
        if (state !== 'device') return base;

        const [
          marketName,
          modelProp,
          brandProp,
          devTypeProp,
          sdkProp,
          releaseProp,
          suiteProp,
          connbaseRaw,
          pmPath,
          policyOut,
          hardwareId,
        ] = await Promise.all([
          this._safeShell(serial, ['getprop', 'ro.vivo.market.name']),
          this._safeShell(serial, ['getprop', 'ro.product.model']),
          this._safeShell(serial, ['getprop', 'ro.product.brand']),
          this._safeShell(serial, ['getprop', 'ro.vivo.device.type']),
          this._safeShell(serial, ['getprop', 'ro.build.version.sdk']),
          this._safeShell(serial, ['getprop', 'ro.build.version.release']),
          this._safeShell(serial, ['getprop', 'sys.usb.office.suite']),
          this._safeShell(serial, ['settings', 'get', 'secure', 'connbase_id']),
          this._safeShell(serial, ['pm', 'path', 'com.vivo.pcsuite']),
          this._safeShell(serial, ['dumpsys', 'window', 'policy']),
          this.resolveIdentity(serial),
        ]);

        const connbaseVal = connbaseRaw && connbaseRaw !== 'null' ? connbaseRaw : '';
        return {
          ...base,
          model: marketName || modelProp || meta.model || serial,
          brand: (brandProp || '').toLowerCase(),
          deviceType:
            devTypeProp === 'tablet' || /\bpad\b|^IPA|^DPD/i.test(`${marketName} ${modelProp}`) ? 'pad' : 'phone',
          sdkVer: sdkProp ? parseInt(sdkProp, 10) : null,
          androidVersion: releaseProp || '',
          connbaseId: connbaseVal,
          pcsuiteInstalled: pmPath.includes('package:'),
          screenLocked: policyOut ? policyOut.includes('mIsShowing=true') : null,
          usbOfficeSuite: suiteProp || '',
          // hardware identity shared by USB and wireless transports of the same device
          hardwareId: hardwareId || base.hardwareId || connbaseVal,
        };
      })
    );

    return enriched;
  }

  /**
   * Prepare USB ADB channel: start vivo pcsuite activity/AdbPortalService, setup forward/reverse ports.
   * @param {string} serial
   * @param {{ token: string, pcName: string, connectionId: string, onLog?: Function }} opts
   * @returns {Promise<{ localPort: number, mappedPorts: Array<{local: number, remote: number}> }>}
   */
  async prepareUsbConnection(serial, { token, pcName, connectionId, onLog }) {
    const log = onLog || (() => {});
    const safePcName = String(pcName || 'PC').replace(/[^\w.-]/g, '-').slice(0, 32) || 'PC';

    const pmPath = await this._safeShell(serial, ['pm', 'path', 'com.vivo.pcsuite']);
    if (!pmPath.includes('package:')) {
      throw new Error('手机未安装 vivo 办公套件组件 (com.vivo.pcsuite)');
    }

    log('info', `[ADB] 拉起手机端活动 vivo.intent.action.PCSUITE_INTENT`);
    try {
      await this.runAdb(
        [
          '-s',
          serial,
          'shell',
          'am',
          'start',
          '-a',
          'vivo.intent.action.PCSUITE_INTENT',
          '-f',
          '268435456',
          '--ei',
          'intent_from',
          '1104',
        ],
        8000
      );
    } catch (err) {
      log('warn', `[ADB] 拉起主界面提示: ${err.message}，继续尝试启动 AdbPortalService`);
    }

    const baseServiceArgs = [
      '-n',
      'com.vivo.pcsuite/.service.AdbPortalService',
      '--es',
      'from',
      'pc',
      '--es',
      'pc_name',
      safePcName,
      '--es',
      'token',
      token,
      '--es',
      'user_name',
      '',
      '--es',
      'connectionId',
      connectionId,
      '--ei',
      'isTransferConnect',
      '0',
    ];

    log('info', `[ADB] 启动 com.vivo.pcsuite/.service.AdbPortalService`);
    let serviceStarted = false;
    try {
      const res = await this.runAdb(
        ['-s', serial, 'shell', 'am', 'startservice', ...baseServiceArgs, '--ei', 'foreground', '0'],
        8000
      );
      const combined = `${res.stdout}\n${res.stderr}`;
      if (!/Error:|IllegalStateException|Not allowed/i.test(combined)) {
        serviceStarted = true;
      } else {
        log('warn', `[ADB] startservice 返回受限提示，改用前台服务重试: ${combined.trim()}`);
      }
    } catch (err) {
      log('warn', `[ADB] startservice 失败 (${err.message})，尝试前台服务启动`);
    }

    if (!serviceStarted) {
      const resFg = await this.runAdb(
        ['-s', serial, 'shell', 'am', 'start-foreground-service', ...baseServiceArgs, '--ei', 'foreground', '1'],
        8000
      );
      const combinedFg = `${resFg.stdout}\n${resFg.stderr}`;
      if (/Error:/i.test(combinedFg)) {
        throw new Error(`启动 AdbPortalService 失败: ${combinedFg.trim()}`);
      }
    }

    let localPort = 10380;
    let forwarded = false;
    for (let attempt = 0; attempt <= 5; attempt++) {
      try {
        await this.runAdb(['-s', serial, 'forward', `tcp:${localPort}`, 'tcp:10380'], 5000);
        forwarded = true;
        break;
      } catch (err) {
        log('warn', `[ADB] forward tcp:${localPort}->tcp:10380 失败: ${err.message}`);
        localPort += 500;
      }
    }
    if (!forwarded) {
      throw new Error('ADB forward 10380 端口映射失败');
    }

    const mappedPorts = [{ local: localPort, remote: 10380 }];
    const extraForwards = [
      { local: localPort + 1, remote: 10381 },
      { local: localPort + 2, remote: 5678 },
      { local: localPort + 3, remote: 8903 },
    ];
    for (const pair of extraForwards) {
      try {
        await this.runAdb(['-s', serial, 'forward', `tcp:${pair.local}`, `tcp:${pair.remote}`], 4000);
        mappedPorts.push(pair);
      } catch (_) {
        // best-effort auxiliary ports
      }
    }

    for (const rPort of [5679, 8904]) {
      try {
        await this.runAdb(['-s', serial, 'reverse', `tcp:${rPort}`, `tcp:${rPort}`], 4000);
      } catch (_) {
        // best-effort reverse ports
      }
    }

    log('info', `[ADB] 端口映射完成: ${mappedPorts.map((m) => `${m.local}->${m.remote}`).join(', ')}`);
    await new Promise((r) => setTimeout(r, 1200));
    return { localPort, mappedPorts };
  }

  /**
   * Best-effort cleanup of forwarded local TCP ports.
   * @param {string} serial
   * @param {number} [basePort]
   */
  async removeForwards(serial, basePort = 10380) {
    if (!serial) return;
    for (let offset = 0; offset <= 3; offset++) {
      try {
        await this.runAdb(['-s', serial, 'forward', '--remove', `tcp:${basePort + offset}`], 3000);
      } catch (_) {
        // ignore missing forward rules
      }
    }
  }

  /**
   * Pair a wireless ADB device (Android 11+ Developer Options -> Wireless debugging).
   * @param {string} ip
   * @param {number|string} port
   * @param {string} code
   */
  async pairWireless(ip, port, code) {
    const cleanIp = String(ip || '').trim();
    const cleanPort = Number(port);
    const cleanCode = String(code || '').trim();
    if (!cleanIp || !cleanPort || !cleanCode) {
      throw new Error('请填写无线调试 IP、配对端口与 6 位配对码');
    }
    const { stdout, stderr } = await this.runAdb(['pair', `${cleanIp}:${cleanPort}`, cleanCode], 15000);
    const out = `${stdout}\n${stderr}`.trim();
    if (!/successfully paired/i.test(out)) {
      throw new Error(out || '无线 ADB 配对失败');
    }
    return { ok: true, message: out };
  }

  /**
   * Connect to a wireless ADB endpoint (`ip:port`).
   * @param {string} ip
   * @param {number|string} port
   */
  async connectWireless(ip, port) {
    const cleanIp = String(ip || '').trim();
    const cleanPort = Number(port) || 5555;
    if (!cleanIp) {
      throw new Error('请填写无线调试 IP 地址');
    }
    const target = `${cleanIp}:${cleanPort}`;
    const { stdout, stderr } = await this.runAdb(['connect', target], 10000);
    const out = `${stdout}\n${stderr}`.trim();
    if (!/connected to|already connected/i.test(out)) {
      throw new Error(out || `无线 ADB 连接 ${target} 失败`);
    }
    return { ok: true, serial: target, message: out };
  }

  /**
   * Disconnect a wireless ADB endpoint (`ip:port`).
   * @param {string} targetOrIp
   * @param {number|string} [port]
   */
  async disconnectWireless(targetOrIp, port = 5555) {
    const raw = String(targetOrIp || '').trim();
    const target = raw.includes(':') ? raw : (raw ? `${raw}:${Number(port) || 5555}` : '');
    if (!target) {
      throw new Error('请提供要断开的无线 ADB 地址');
    }
    const { stdout, stderr } = await this.runAdb(['disconnect', target], 8000);
    const out = `${stdout}\n${stderr}`.trim();
    return { ok: true, serial: target, message: out || `disconnected ${target}` };
  }

  /**
   * Switch a USB-connected ADB device into TCP/IP mode on the specified port.
   * @param {string} serial
   * @param {number} [port]
   */
  async enableTcpip(serial, port = 5555) {
    if (!serial) throw new Error('缺少 ADB 设备序列号');
    const cleanPort = Number(port) || 5555;
    const { stdout, stderr } = await this.runAdb(['-s', serial, 'tcpip', String(cleanPort)], 8000);
    return { ok: true, port: cleanPort, message: `${stdout}\n${stderr}`.trim() };
  }

  /**
   * Escape a string for safe embedding inside POSIX single quotes in `adb shell`.
   * @param {string} value
   * @returns {string}
   */
  static _quoteShSingle(value) {
    return `'${String(value).replace(/'/g, "'\\''")}'`;
  }

  /**
   * Parse `stat -L -c '%F\t%s\t%Y\t%n'` directory listing output into file-manager item objects.
   * @param {string} stdout
   * @param {string} physicalDir
   * @param {{ showHidden?: boolean }} [opts]
   * @returns {Array<object>}
   */
  static parseStatDirOutput(stdout, physicalDir, { showHidden = false } = {}) {
    const cleanDir = String(physicalDir || '').trim().replace(/\/+$/, '') || '/';
    const items = [];
    for (const rawLine of String(stdout || '').split(/\r?\n/)) {
      if (!rawLine) continue;
      const parts = rawLine.split('\t');
      if (parts.length < 4) continue;
      const fileType = parts[0].trim().toLowerCase();
      const sizeStr = parts[1];
      const mtimeSecStr = parts[2];
      const fileName = parts.slice(3).join('\t');
      if (!fileName || fileName === '.' || fileName === '..' || fileName.includes('/')) continue;
      if (!showHidden && fileName.startsWith('.')) continue;
      const isDirectory = fileType === 'directory';
      const fileSize = isDirectory ? 0 : Math.max(0, Number(sizeStr) || 0);
      const date = Math.max(0, Number(mtimeSecStr) || 0) * 1000;
      const savePath = cleanDir === '/' ? `/${fileName}` : `${cleanDir}/${fileName}`;
      items.push({
        fileName,
        savePath,
        fileSize,
        date,
        isDirectory,
        isLivePhoto: false,
        source: 'adb',
      });
    }
    return items;
  }

  /**
   * List a directory directly on the device filesystem via ADB (`stat -L`), bypassing Android MediaStore lag.
   * @param {string} serial
   * @param {string} physicalDir
   * @param {{ timeoutMs?: number, showHidden?: boolean }} [opts]
   * @returns {Promise<Array<object>>}
   */
  async listDirectory(serial, physicalDir, { timeoutMs = 10000, showHidden = false } = {}) {
    const targetSerial = String(serial || '').trim();
    if (!targetSerial) throw new Error('缺少 ADB 设备序列号');
    const cleanDir = String(physicalDir || '').trim();
    if (!cleanDir.startsWith('/') || /[\0\r\n]/.test(cleanDir)) {
      throw new Error(`非法目录路径: ${physicalDir}`);
    }
    const esc = AdbManager._quoteShSingle(cleanDir);
    const cmd = showHidden
      ? `cd ${esc} 2>/dev/null || exit 2; set -- .[!.]* ..?* *; stat -L -c '%F\t%s\t%Y\t%n' -- "$@" 2>/dev/null || true`
      : `cd ${esc} 2>/dev/null || exit 2; set -- *; [ "$1" = "*" ] && [ ! -e "$1" ] && exit 0; stat -L -c '%F\t%s\t%Y\t%n' -- "$@" 2>/dev/null || true`;
    const { stdout } = await this.runAdb(['-s', targetSerial, 'shell', cmd], timeoutMs);
    return AdbManager.parseStatDirOutput(stdout, cleanDir, { showHidden });
  }

  /**
   * Trigger Android MediaProvider scan on a physical path via ADB (best-effort, never throws).
   * @param {string} serial
   * @param {string} physicalDir
   * @param {{ timeoutMs?: number }} [opts]
   * @returns {Promise<{ ok: boolean, stdout?: string, error?: string }>}
   */
  async scanMediaPath(serial, physicalDir, { timeoutMs = 8000 } = {}) {
    const targetSerial = String(serial || '').trim();
    const cleanDir = String(physicalDir || '').trim();
    if (!targetSerial || !cleanDir.startsWith('/') || /[\0\r\n]/.test(cleanDir)) {
      return { ok: false, error: '无效的设备或路径参数' };
    }
    try {
      const { stdout } = await this.runAdb(
        ['-s', targetSerial, 'shell', `content call --uri content://media --method scan_file --arg ${AdbManager._quoteShSingle(cleanDir)}`],
        timeoutMs
      );
      return { ok: true, stdout: stdout.trim() };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  /**
   * Find best matching online ADB device for a slot/IP/model.
   * When one physical device exposes both USB and wireless transports, the wired transport is
   * preferred unless `preferTransport === 'wireless'`; an explicit `serial` is honored as-is.
   * @param {Array<object>} devices
   * @param {{ slot?: string, ip?: string, model?: string, product?: string, serial?: string, preferTransport?: string }} criteria
   */
  findMatchingDevice(
    devices,
    { slot = '', ip = '', model = '', product = '', serial = '', preferTransport = '' } = {}
  ) {
    const online = (devices || []).filter((d) => d && d.state === 'device');
    if (!online.length) return null;
    if (serial) {
      const exact = online.find((d) => d.serial === serial);
      if (exact) return exact;
    }
    let anchor = null;
    if (ip) {
      anchor = online.find((d) => String(d.serial || '').startsWith(`${ip}:`)) || null;
    }
    if (!anchor && slot) {
      const sLower = String(slot).toLowerCase();
      const baseType = sLower === 'pad' || sLower.startsWith('pad-') || sLower.startsWith('pad_') ? 'pad' : 'phone';
      anchor = online.find((d) => d.deviceType === slot || d.deviceType === baseType) || null;
    }
    if (!anchor && (model || product)) {
      const targetModel = String(model || product).toLowerCase();
      anchor = online.find((d) => String(d.model || '').toLowerCase().includes(targetModel)) || null;
    }
    if (!anchor) return null;

    // Prefer the wired transport of the same physical device (shared hardwareId).
    const hardwareId = String(anchor.hardwareId || '');
    if (!hardwareId) return anchor;
    const group = online.filter((d) => String(d.hardwareId || '') === hardwareId);
    if (preferTransport === 'wireless') {
      return group.find((d) => d.transport === 'wireless') || group.find((d) => d.transport === 'usb') || anchor;
    }
    return group.find((d) => d.transport === 'usb') || group.find((d) => d.transport === 'wireless') || anchor;
  }
}

module.exports = { AdbManager };
