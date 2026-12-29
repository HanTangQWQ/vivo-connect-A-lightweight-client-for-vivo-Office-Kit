'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

/**
 * Manages vivoScreen.exe process lifecycle and WS authority handshake (req_authrity / res_authrity).
 */
class ScreenMirrorManager {
  constructor(exePath = '') {
    this.exePath = exePath || ScreenMirrorManager.resolveExePath();
    this.sessions = new Map();
    this._onStateChange = null;
  }

  static resolveExePath() {
    if (process.env.VIVO_SCREEN_PATH && fs.existsSync(process.env.VIVO_SCREEN_PATH)) {
      return process.env.VIVO_SCREEN_PATH;
    }
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'vivoScreen', 'vivoScreen.exe') : '',
      path.resolve(__dirname, '..', 'vendor', 'vivoScreen', 'vivoScreen.exe'),
      path.resolve(__dirname, '..', '..', 'pcsuite', 'vivoScreen', 'vivoScreen.exe'),
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return '';
  }

  buildArgs(snapshot, { slot = '', logDir = '', authTime = Date.now(), winHandle = 0, screenPrivacy = false } = {}) {
    const d = snapshot.deviceInfo || {};
    const isPad = (d.deviceType || snapshot.deviceType || '').toLowerCase() === 'pad' || /^(DPD|IPA)/i.test(String(d.product || '')) || /^pad/i.test(String(slot || ''));
    const effectiveSlot = String(slot || '').trim() || (isPad ? 'pad' : 'phone');
    const deviceType = d.product || (isPad ? 'pad' : 'phone');
    const connectFlag = snapshot.mode === 'usb' ? 'USB' : snapshot.mode === 'es-ble' || snapshot.mode === 'es-preconnect' ? 'BLE' : 'WLAN';
    const effectiveLogDir = (logDir || path.join(os.tmpdir(), 'vivo-connect-logs', 'vivoScreen')).replace(/\\/g, '/');
    fs.mkdirSync(effectiveLogDir, { recursive: true });

    const args = [
      `ip:${snapshot.ip}`,
      `port:${snapshot.mirrorPort || 10381}`,
      `logpath:${effectiveLogDir}`,
      'appid:com.vivo.pcsuite',
      `deviceName:${d.mobileDeviceName || 'vivo'}`,
      `rect:${effectiveSlot === 'pad' ? '180,140,1240,840' : '100,100,1240,840'}`,
      'pixels:2',
      'no_audio:0',
      'top_mirror_window:0',
      'autoHideTitleBar:0',
      'show_touch_spot:0',
      'moudleName:vivoScreen',
      `deviceId:${d.phoneBleId || d.mobileDeviceId || snapshot.connectedDeviceId || ''}`,
      'pc_clipboard_switch:1',
      `deviceType:${deviceType}`,
      `widthPixels:${d.widthPixels || 1260}`,
      `heightPixels:${d.heightPixels || 2800}`,
      `naviState:${d.naviState ? 1 : 0}`,
      'isUpdateV3:false',
      'isFirstInstall:false',
      `winHandle:${Number(winHandle) || 0}`,
      `connectFlag:${connectFlag}`,
      `screenPrivacy:${screenPrivacy ? 1 : 0}`,
      `is_support_pc_mode:${Boolean(d.isSupportPcMode)}`,
      'GpuAcc:1',
      `authTime:${authTime}`,
      'isAudioValUpdate:false',
      `token:${snapshot.token || ''}`,
    ];
    return args;
  }

  _waitForAuthority(connector, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      let done = false;
      const onMsg = (text) => {
        if (!text || !text.startsWith('res_authrity')) return;
        done = true;
        clearTimeout(timer);
        connector.removeListener('ws-message', onMsg);
        const body = text.slice('res_authrity'.length).replace(/^:/, '').trim();
        try {
          const parsed = JSON.parse(body);
          if (parsed && parsed.auth !== undefined) {
            const authCode = Number(parsed.auth);
            if (authCode === 1) {
              resolve(true);
              return;
            }
            if (authCode === 0) {
              reject(new Error('手机端未授权或已取消投屏 (auth=0)'));
              return;
            }
            if (authCode === 2) {
              reject(new Error('手机端投屏授权失败 (auth=2)'));
              return;
            }
            reject(new Error(`手机端当前状态冲突/受限 (auth=${authCode})`));
            return;
          }
        } catch (_) {
          // non-JSON res_authrity still proceeds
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
      connector.sendWsMessage('req_authrity');
    });
  }

  async start(connector, { slot = '', screenPrivacy = false, onLog = () => {}, onStateChange = () => {} } = {}) {
    if (!connector || connector.status !== 'connected') {
      throw new Error('请先连接手机或平板后再开启投屏');
    }
    if (!this.exePath || !fs.existsSync(this.exePath)) {
      throw new Error('未找到投屏组件 vivoScreen.exe');
    }

    this._onStateChange = onStateChange;
    const snap = connector.getSnapshot();
    const d = snap.deviceInfo || {};
    const isPad = (d.deviceType || snap.deviceType || '').toLowerCase() === 'pad' || /^(DPD|IPA)/i.test(String(d.product || '')) || /^pad/i.test(String(slot || ''));
    const effectiveSlot = String(slot || '').trim() || (isPad ? 'pad' : 'phone');
    const existing = this.sessions.get(effectiveSlot);
    if (existing && existing.child && !existing.child.killed) {
      return this.getStatus();
    }

    if (!isPad) {
      onLog('info', '正在向手机端请求投屏授权 (req_authrity)...');
      await this._waitForAuthority(connector, 8000);
    } else {
      onLog('info', '正在向平板端发送投屏唤醒探测 (req_authrity)...');
      await this._waitForAuthority(connector, 2000).catch((err) => {
        onLog('warn', `平板端 req_authrity 返回: ${err.message}，继续尝试直连 10381...`);
      });
    }

    if (typeof connector.probeEndpoint === 'function') {
      try {
        const q = await connector.probeEndpoint('/QueryPortStatus?port=10381', 'GET');
        onLog('info', `设备 10381 投屏端口状态: ${JSON.stringify(q && q.data !== undefined ? q.data : q)}`);
      } catch (qErr) {
        onLog('warn', `探测设备 10381 端口状态失败: ${qErr.message}`);
      }
    }

    const authTime = Date.now();
    const args = this.buildArgs(snap, { slot: effectiveSlot, authTime, screenPrivacy });
    onLog('info', `正在启动${effectiveSlot === 'pad' ? '平板' : '手机'}投屏窗口: ${path.basename(this.exePath)}`);
    const child = spawn(this.exePath, args, {
      cwd: path.dirname(this.exePath),
      stdio: 'ignore',
    });
    this.sessions.set(effectiveSlot, {
      child,
      pid: child.pid,
      deviceName: d.mobileDeviceName || effectiveSlot,
      ip: snap.ip || '',
    });
    onStateChange(this.getStatus());

    child.on('exit', (code) => {
      if (code === 4294967196 || code === -100) {
        onLog(
          'error',
          '官方 vivoScreen.exe 触发单实例互斥限制 (APP_IS_ALREADY_EXIST / vivoScreenAPP)，无法同时开启两个原生投屏窗口；请先关闭另一设备的投屏窗口后再单独测试平板投屏'
        );
      } else {
        onLog('info', `${effectiveSlot === 'pad' ? '平板' : '手机'}投屏窗口已关闭 (code=${code})`);
      }
      const cur = this.sessions.get(effectiveSlot);
      if (cur && cur.child === child) this.sessions.delete(effectiveSlot);
      onStateChange(this.getStatus());
    });
    child.on('error', (err) => {
      onLog('error', `${effectiveSlot === 'pad' ? '平板' : '手机'}投屏进程异常: ${err.message}`);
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
      if (sess && sess.child && !sess.child.killed) {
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
      const running = Boolean(sess && sess.child && !sess.child.killed);
      return {
        running,
        pid: running ? sess.pid : null,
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
      slots,
    };
  }
}

module.exports = { ScreenMirrorManager };
