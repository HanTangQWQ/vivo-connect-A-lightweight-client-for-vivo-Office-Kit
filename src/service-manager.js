'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

/**
 * Manages bundled vivoesService_x64.exe lifecycle:
 * reuses an existing system vivoesService if already online,
 * or spawns the lightweight bundled binary when running standalone.
 */
class VivoEsServiceManager {
  constructor(exePath = '') {
    this.exePath = exePath || VivoEsServiceManager.resolveBundledExePath();
    this.mode = 'none'; // none | external | bundled
    this.child = null;
  }

  static resolveBundledExePath() {
    if (process.env.VIVOES_SERVICE_PATH && fs.existsSync(process.env.VIVOES_SERVICE_PATH)) {
      return process.env.VIVOES_SERVICE_PATH;
    }
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'vivoesService', 'vivoesService_x64.exe') : '',
      path.resolve(__dirname, '..', 'vendor', 'vivoesService', 'vivoesService_x64.exe'),
      path.resolve(__dirname, '..', '..', 'pcsuite', 'vivoesService', 'x64', 'vivoesService_x64.exe'),
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return '';
  }

  /**
   * Ensure vivoesService is reachable via bridge; spawn bundled exe if needed.
   * @param {import('./vivoes-bridge').VivoEsBridge} bridge
   * @param {{ appDataDir?: string, account?: object|null, onLog?: Function }} [opts]
   * @returns {Promise<{ running: boolean, mode: string, adapter?: object, error?: string }>}
   */
  async ensureRunning(bridge, { appDataDir = '', account = null, onLog = () => {} } = {}) {
    const adapter = await bridge.queryAdapter();
    if (adapter && adapter.available) {
      if (this.mode !== 'bundled') {
        this.mode = 'external';
        onLog('info', '检测到系统已有 vivoesService 在运行，直接复用');
      }
      if (account && account.openId && account.token) {
        await bridge.sendAccountChange({
          openId: account.openId,
          token: account.token,
          phone: account.phone || '',
          storageDir: appDataDir,
        });
      }
      return { running: true, mode: this.mode, adapter };
    }
    if (adapter && adapter.serviceReachable && !adapter.available) {
      if (this.mode !== 'bundled') {
        this.mode = 'external';
      }
      onLog(
        'warn',
        `检测到外部 vivoesService 在线但鉴权未通过 (${adapter.authError || adapter.error || '401'})，跳过内置服务拉起`
      );
      return { running: true, mode: this.mode, adapter, error: adapter.error };
    }

    if (!this.exePath || !fs.existsSync(this.exePath)) {
      this.mode = 'none';
      const error = '未找到内置 vivoesService_x64.exe';
      onLog('warn', error);
      return { running: false, mode: 'none', error };
    }

    onLog('info', `正在启动精简内置服务: ${this.exePath}`);
    try {
      this.child = spawn(this.exePath, [], {
        cwd: path.dirname(this.exePath),
        windowsHide: true,
        stdio: 'ignore',
      });
      this.child.on('exit', () => {
        this.child = null;
        if (this.mode === 'bundled') {
          this.mode = 'none';
        }
      });
    } catch (err) {
      this.mode = 'none';
      this.child = null;
      return { running: false, mode: 'none', error: `启动内置 vivoesService 失败: ${err.message}` };
    }

    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      const check = await bridge.queryAdapter();
      if (check && check.available) {
        this.mode = 'bundled';
        if (appDataDir) {
          await bridge.sendAppData(appDataDir);
        }
        if (account && account.openId && account.token) {
          await bridge.sendAccountChange({
            openId: account.openId,
            token: account.token,
            phone: account.phone || '',
            storageDir: appDataDir,
          });
        }
        onLog('info', `精简内置服务已启动就绪 (PID ${this.child ? this.child.pid : '?'})`);
        return { running: true, mode: 'bundled', adapter: check };
      }
      await new Promise((r) => setTimeout(r, 350));
    }

    return { running: false, mode: 'none', error: '等待内置 vivoesService 就绪超时 (6000ms)' };
  }

  getStatus() {
    return {
      mode: this.mode,
      bundledAvailable: Boolean(this.exePath && fs.existsSync(this.exePath)),
      pid: this.child ? this.child.pid : null,
    };
  }

  /**
   * Stop only if we spawned the bundled process; never terminate an external system service.
   */
  stop() {
    if (this.mode === 'bundled' && this.child && !this.child.killed) {
      try {
        this.child.kill();
      } catch (_) {
        // ignore kill error
      }
      this.child = null;
      this.mode = 'none';
    }
  }
}

module.exports = { VivoEsServiceManager };
