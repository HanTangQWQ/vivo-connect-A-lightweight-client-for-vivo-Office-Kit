'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { isPadModelHint } = require('./adb-manager');

/**
 * Manages VivoExtScreen.exe process lifecycle and WS extscreen handshake.
 */
class ExtScreenManager {
  constructor(exePath = '') {
    this.exePath = exePath || ExtScreenManager.resolveExePath();
    this.sessions = new Map();
    this.direction = 90;
    this.isClone = false;
    this._onStateChange = null;
  }

  static resolveExePath() {
    if (process.env.VIVO_EXTSCREEN_PATH && fs.existsSync(process.env.VIVO_EXTSCREEN_PATH)) {
      return process.env.VIVO_EXTSCREEN_PATH;
    }
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'vivoExtScreen', 'VivoExtScreen.exe') : '',
      path.resolve(__dirname, '..', 'vendor', 'vivoExtScreen', 'VivoExtScreen.exe'),
      path.resolve(__dirname, '..', '..', 'pcsuite', 'vivoExtScreen', 'VivoExtScreen.exe'),
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return '';
  }

  buildArgs(snapshot, { hashId = 'extendedScreen', ipcPort = 9199, logDir = '', direction = 90, isClone = false } = {}) {
    const d = snapshot.deviceInfo || {};
    const effectiveHash = String(hashId || 'extendedScreen').replace(/[^A-Za-z0-9._-]/g, '_') || 'extendedScreen';
    const effectiveLogDir = (logDir || path.join(os.tmpdir(), 'vivo-connect-logs', 'vivoExtScreen')).replace(/\\/g, '/').replace(/["\r\n\0]/g, '');
    const safeIp = String(snapshot.ip || '').replace(/[^A-Za-z0-9.:%[\]-]/g, '');
    const safeDeviceId = String(d.phoneBleId || d.mobileDeviceId || snapshot.connectedDeviceId || '').replace(/[^A-Za-z0-9._:-]/g, '');
    const safeToken = String(snapshot.token || '').replace(/[^A-Za-z0-9._:-]/g, '');
    const safeName = String(d.mobileDeviceName || 'vivo Pad')
      .replace(/[\r\n\0]/g, '')
      .replace(/["&|<>^% ]/g, (ch) => (ch === ' ' ? '%20' : encodeURIComponent(ch)));
    fs.mkdirSync(effectiveLogDir, { recursive: true });

    return [
      '--ipcUrl',
      `/extendedScreen?hashId=${effectiveHash}`,
      '--ipcPort',
      String(Number(ipcPort) || 9199),
      '--phoneIp',
      safeIp,
      '--phonePort',
      String(Number(snapshot.port) || 10380),
      '--sidebarHor',
      '1',
      '--sidebarVer',
      '1',
      '--logPath',
      effectiveLogDir,
      '--appMobileDeviceId',
      safeDeviceId,
      '--token',
      safeToken,
      '--deviceName',
      safeName,
      '--direction',
      String(Number(direction) || 0),
      '--isClone',
      isClone ? '1' : '0',
    ];
  }

  _generateExtendId() {
    let out = '';
    for (let i = 0; i < 20; i++) {
      out += String(Math.floor(Math.random() * 9) + 1);
    }
    return out;
  }

  _waitForExtStart(connector, direction, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      let done = false;
      const extendId = this._generateExtendId();
      const onMsg = (text) => {
        if (!text || !text.startsWith('res_start_extscreen')) return;
        done = true;
        clearTimeout(timer);
        connector.removeListener('ws-message', onMsg);
        const body = text.slice('res_start_extscreen'.length).replace(/^:/, '').trim();
        try {
          const parsed = JSON.parse(body);
          const errCode = parsed && parsed.nameValuePairs ? Number(parsed.nameValuePairs.error_code || 0) : 0;
          if (errCode !== 0) {
            reject(new Error(`平板扩展屏启动失败 (error_code=${errCode})`));
            return;
          }
        } catch (_) {
          // non-JSON fallback proceeds
        }
        resolve(true);
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        connector.removeListener('ws-message', onMsg);
        resolve(true);
      }, timeoutMs);

      connector.on('ws-message', onMsg);
      const payload = JSON.stringify({
        direction: Number(direction) || 0,
        sidebar_location: 2,
        extend_id: extendId,
      });
      connector.sendWsMessage(`req_start_extscreen:${payload}`);
    });
  }

  buildCommandLine(snapshot, opts = {}) {
    const args = this.buildArgs(snapshot, opts);
    const quotedArgs = args.map((a) => {
      const s = String(a).replace(/["\r\n\0]/g, '');
      return /\s/.test(s) ? `"${s}"` : s;
    });
    return `"${String(this.exePath || '').replace(/["\r\n\0]/g, '')}" ${quotedArgs.join(' ')}`;
  }

  async start(connector, { slot = '', direction = 90, isClone = false, ipcPort = 9199, vivoesBridge = null, onLog = () => {}, onStateChange = () => {} } = {}) {
    if (!connector || connector.status !== 'connected') {
      throw new Error('请先连接平板或手机后再开启屏幕扩展');
    }
    if (!this.exePath || !fs.existsSync(this.exePath)) {
      throw new Error('未找到屏幕扩展组件 VivoExtScreen.exe');
    }

    const snap = connector.getSnapshot();
    const d = snap.deviceInfo || {};
    const isPad = (d.deviceType || snap.deviceType || '').toLowerCase() === 'pad' || isPadModelHint(d.product || '') || /^pad/i.test(String(slot || ''));
    const effectiveSlot = String(slot || '').trim() || (isPad ? 'pad' : 'phone');
    const existing = this.sessions.get(effectiveSlot);
    if (existing && ((existing.child && !existing.child.killed) || existing.launchedByService)) {
      return this.getStatus();
    }

    // Windows virtual display driver (SWD\vvd\vvd) only supports one active display at a time.
    // Cleanly stop any other active slot before starting the new slot.
    for (const otherSlot of Array.from(this.sessions.keys())) {
      if (otherSlot !== effectiveSlot) {
        onLog('info', '检测到另一台设备正在使用虚拟扩展屏 (SWD\\vvd\\vvd 单实例限制)，已自动切换');
        this.stop(otherSlot);
      }
    }

    this.direction = Number(direction) || 0;
    this.isClone = Boolean(isClone);
    this._onStateChange = onStateChange;

    const slotLabel = isPad ? '平板' : '手机';
    onLog('info', `正在向${slotLabel}请求开启${this.isClone ? '镜像屏' : '扩展屏'} (direction=${this.direction})...`);
    await this._waitForExtStart(connector, this.direction, 8000);

    const hashId = effectiveSlot === 'pad' ? 'extendedScreen' : `extendedScreen_${effectiveSlot}`;
    const args = this.buildArgs(snap, {
      hashId,
      ipcPort,
      direction: this.direction,
      isClone: this.isClone,
    });
    const cmdLine = this.buildCommandLine(snap, {
      hashId,
      ipcPort,
      direction: this.direction,
      isClone: this.isClone,
    });

    if (vivoesBridge && typeof vivoesBridge.startExtendedScreen === 'function') {
      onLog('info', `正在通过 vivoesService 拉起${slotLabel}扩展屏进程: ${path.basename(this.exePath)}`);
      try {
        await vivoesBridge.startExtendedScreen(cmdLine);
        this.sessions.set(effectiveSlot, {
          child: null,
          pid: null,
          hashId,
          launchedByService: true,
          vivoesBridge,
          activeConnector: connector,
          direction: this.direction,
          isClone: this.isClone,
          deviceName: d.mobileDeviceName || slotLabel,
        });
        onLog('info', `${slotLabel}扩展屏进程已通过 vivoesService 启动`);
        onStateChange(this.getStatus());
        return this.getStatus();
      } catch (firstErr) {
        onLog('warn', `vivoesService 启动${slotLabel}扩展屏首次失败 (${firstErr.message})，正在重试...`);
        await vivoesBridge.stopExtendedScreen(hashId);
        await new Promise((r) => setTimeout(r, 500));
        try {
          await vivoesBridge.startExtendedScreen(cmdLine);
          this.sessions.set(effectiveSlot, {
            child: null,
            pid: null,
            hashId,
            launchedByService: true,
            vivoesBridge,
            activeConnector: connector,
            direction: this.direction,
            isClone: this.isClone,
            deviceName: d.mobileDeviceName || slotLabel,
          });
          onLog('info', `${slotLabel}扩展屏进程已通过 vivoesService 重试启动成功`);
          onStateChange(this.getStatus());
          return this.getStatus();
        } catch (secondErr) {
          onLog('warn', `vivoesService 方式启动失败 (${secondErr.message})，降级为 UAC 提权启动...`);
        }
      }
    }

    onLog('info', `正在以管理员权限启动${slotLabel}扩展屏进程: ${path.basename(this.exePath)}`);
    const launchPayloadB64 = Buffer.from(JSON.stringify({
      exe: this.exePath,
      cwd: path.dirname(this.exePath),
      args,
    }), 'utf8').toString('base64');
    const launcherScript = [
      `$cfg = ConvertFrom-Json ([System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${launchPayloadB64}')))`,
      'Start-Process -FilePath $cfg.exe -ArgumentList $cfg.args -WorkingDirectory $cfg.cwd -Verb RunAs',
    ].join('; ');
    const encodedLauncher = Buffer.from(launcherScript, 'utf16le').toString('base64');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedLauncher], {
      cwd: path.dirname(this.exePath),
      stdio: 'ignore',
      windowsHide: true,
    });
    this.sessions.set(effectiveSlot, {
      child,
      pid: child.pid,
      hashId,
      launchedByService: false,
      vivoesBridge: null,
      activeConnector: connector,
      direction: this.direction,
      isClone: this.isClone,
      deviceName: d.mobileDeviceName || slotLabel,
    });
    onStateChange(this.getStatus());
    child.on('exit', (code) => {
      onLog('info', `${slotLabel}扩展屏提权启动器已退出 (code=${code})`);
      const cur = this.sessions.get(effectiveSlot);
      if (cur && cur.child === child) this.sessions.delete(effectiveSlot);
      onStateChange(this.getStatus());
    });
    child.on('error', (err) => {
      onLog('error', `${slotLabel}扩展屏进程异常: ${err.message}`);
      const cur = this.sessions.get(effectiveSlot);
      if (cur && cur.child === child) this.sessions.delete(effectiveSlot);
      onStateChange(this.getStatus());
    });

    return this.getStatus();
  }

  stop(slot = null) {
    const targets = slot && slot !== 'all' ? [slot] : Array.from(this.sessions.keys());
    for (const s of targets) {
      const sess = this.sessions.get(s);
      if (!sess) continue;
      if (sess.activeConnector && sess.activeConnector.status === 'connected') {
        try {
          sess.activeConnector.sendWsMessage('req_close_extscreen:');
        } catch (_) {
          // ignore close notification errors
        }
      }
      if (sess.launchedByService && sess.vivoesBridge && sess.hashId) {
        Promise.resolve(sess.vivoesBridge.stopExtendedScreen(sess.hashId)).catch(() => {});
      }
      if (sess.child && !sess.child.killed) {
        try {
          sess.child.kill();
        } catch (_) {
          // ignore kill error
        }
      }
      this.sessions.delete(s);
    }
    if (typeof this._onStateChange === 'function') {
      this._onStateChange(this.getStatus());
    }
  }

  getStatus() {
    const slotInfo = (s) => {
      const sess = this.sessions.get(s);
      const running = Boolean(sess && ((sess.child && !sess.child.killed) || sess.launchedByService));
      return {
        running,
        pid: sess && sess.child ? sess.pid : null,
        direction: sess ? sess.direction : this.direction,
        isClone: sess ? sess.isClone : this.isClone,
        deviceName: sess ? sess.deviceName : '',
      };
    };
    const keys = Array.from(new Set(['phone', 'pad', ...this.sessions.keys()]));
    const slots = {};
    for (const k of keys) slots[k] = slotInfo(k);
    const firstActive = Object.values(slots).find((x) => x.running);
    return {
      running: Boolean(firstActive),
      pid: firstActive ? firstActive.pid : null,
      available: Boolean(this.exePath && fs.existsSync(this.exePath)),
      direction: this.direction,
      isClone: this.isClone,
      slots,
    };
  }
}

module.exports = { ExtScreenManager };
