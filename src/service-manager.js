'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

/**
 * Manages bundled vivoesService_x64.exe lifecycle:
 * reuses an existing system vivoesService if already online,
 * spawns the lightweight bundled binary, or attempts to start the Windows service when needed.
 */
class VivoEsServiceManager {
  constructor(exePath = '') {
    this.exePath = exePath || VivoEsServiceManager.resolveBundledExePath();
    this.mode = 'none'; // none | external | bundled
    this.child = null;
    this.lastError = '';
    this.startupStatus = 'idle'; // idle | starting | running | failed
    this.needsElevation = false;
    this.serviceInstalled = false;
  }

  static resolveBundledExePath() {
    if (process.env.VIVOES_SERVICE_PATH && fs.existsSync(process.env.VIVOES_SERVICE_PATH)) {
      return process.env.VIVOES_SERVICE_PATH;
    }
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'vivoesService', 'vivoesService_x64.exe') : '',
      path.resolve(__dirname, '..', 'vendor', 'vivoesService', 'vivoesService_x64.exe'),
      path.resolve(__dirname, '..', '..', 'pcsuite', 'vivoesService', 'x64', 'vivoesService_x64.exe'),
      'E:\\vivo\\pcsuite\\vivoesService\\x64\\vivoesService_x64.exe',
      'C:\\Program Files (x86)\\vivo\\pcsuite\\vivoesService\\x64\\vivoesService_x64.exe',
      'C:\\Program Files\\vivo\\pcsuite\\vivoesService\\x64\\vivoesService_x64.exe',
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return '';
  }

  _execSc(args, timeoutMs = 3000) {
    return new Promise((resolve) => {
      execFile('sc.exe', args, { windowsHide: true, timeout: timeoutMs }, (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err && typeof err.code === 'number' ? err.code : (err ? 1 : 0),
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          message: err ? err.message : '',
        });
      });
    });
  }

  async _queryWindowsService() {
    if (process.platform !== 'win32') {
      return { installed: false, running: false, raw: '' };
    }
    const q = await this._execSc(['query', 'vivoesService'], 2500);
    const raw = `${q.stdout}\n${q.stderr}`;
    const installed = Boolean(q.ok || /SERVICE_NAME\s*:\s*vivoesService/i.test(q.stdout));
    const running = installed && /\b(RUNNING|START_PENDING)\b/i.test(q.stdout);
    return { installed, running, raw };
  }

  async _tryStartWindowsService({ onLog = () => {} } = {}) {
    if (process.platform !== 'win32') {
      return { attempted: false, ok: false, accessDenied: false, error: '' };
    }
    const q = await this._queryWindowsService();
    if (!q.installed) {
      return { attempted: false, ok: false, accessDenied: false, error: '' };
    }
    if (q.running) {
      return { attempted: true, ok: true, accessDenied: false };
    }
    onLog('info', '检测到系统服务 vivoesService 未运行，正在尝试启动...');
    const startRes = await this._execSc(['start', 'vivoesService'], 4000);
    const combined = `${startRes.stdout}\n${startRes.stderr}\n${startRes.message}`;
    if (startRes.ok || /\b(RUNNING|START_PENDING|1056)\b/i.test(combined)) {
      return { attempted: true, ok: true, accessDenied: false };
    }
    const accessDenied = /\b5\b|Access is denied|拒绝访问|FAILED\s+5/i.test(combined);
    const errMsg = accessDenied
      ? '系统服务 vivoesService 当前为手动启动且未运行，需要管理员授权启动'
      : '系统服务 vivoesService 启动失败';
    onLog('warn', `${errMsg}: ${startRes.stderr || startRes.message || startRes.stdout}`.trim());
    return { attempted: true, ok: false, accessDenied, error: errMsg };
  }

  _startElevated({ useWindowsService = false, setAutoStart = true, onLog = () => {} } = {}) {
    if (process.platform !== 'win32') {
      return Promise.resolve({ ok: false, canceled: false, error: '当前平台不支持 Windows UAC 提权' });
    }
    const escPs = (s) => String(s || '').replace(/'/g, "''");
    let psCmd = '';
    if (useWindowsService) {
      const cmdInner = setAutoStart
        ? 'sc config vivoesService start= auto & sc start vivoesService'
        : 'sc start vivoesService';
      psCmd = `Start-Process -FilePath 'cmd.exe' -ArgumentList '/c','${escPs(cmdInner)}' -Verb RunAs -WindowStyle Hidden -Wait`;
      onLog('info', '正在请求管理员授权启动系统服务 vivoesService...');
    } else if (this.exePath) {
      if (setAutoStart) {
        const exeQuoted = this.exePath.replace(/"/g, '');
        const cmdInner =
          `sc create vivoesService binPath= "${exeQuoted}" type= own start= auto displayname= vivoesService` +
          ' & sc failure vivoesService reset= 86400 actions= restart/1000/restart/1000/restart/1000' +
          ' & sc start vivoesService';
        psCmd = `Start-Process -FilePath 'cmd.exe' -ArgumentList '/c','${escPs(cmdInner)}' -Verb RunAs -WindowStyle Hidden -Wait`;
        onLog('info', '正在请求管理员授权注册并启动 vivoesService 系统服务...');
      } else {
        psCmd = `Start-Process -FilePath '${escPs(this.exePath)}' -WorkingDirectory '${escPs(path.dirname(this.exePath))}' -Verb RunAs -WindowStyle Hidden`;
        onLog('info', '正在请求管理员授权启动 vivoesService_x64.exe...');
      }
    } else {
      return Promise.resolve({ ok: false, canceled: false, error: '未找到 vivoesService_x64.exe' });
    }

    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psCmd],
        { windowsHide: true, timeout: 30000 },
        (err, stdout, stderr) => {
          if (!err) {
            resolve({ ok: true, canceled: false });
            return;
          }
          const combined = `${stdout || ''}\n${stderr || ''}\n${err.message || ''}`;
          const canceled = /\b1223\b|canceled by the user|cancelled by the user|操作已被用户取消/i.test(combined);
          if (canceled) {
            resolve({
              ok: false,
              canceled: true,
              error: '已取消管理员授权，点击「管理员授权启动」可再次尝试',
            });
            return;
          }
          resolve({
            ok: false,
            canceled: false,
            error: `管理员授权启动失败: ${String(stderr || err.message || '未知错误').trim()}`,
          });
        }
      );
    });
  }

  async _pollBridgeReady(bridge, timeoutMs = 4500, intervalMs = 350) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      let check = null;
      try {
        check = await bridge.queryAdapter();
      } catch (_) {
        check = null;
      }
      if (check && check.available) {
        return check;
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    return null;
  }

  async _syncBridgeAccount(bridge, { appDataDir = '', account = null, sendAppData = false } = {}) {
    if (sendAppData && appDataDir && typeof bridge.sendAppData === 'function') {
      try {
        await bridge.sendAppData(appDataDir);
      } catch (_) {
        // best-effort
      }
    }
    if (account && account.openId && account.token && typeof bridge.sendAccountChange === 'function') {
      try {
        await bridge.sendAccountChange({
          openId: account.openId,
          token: account.token,
          phone: account.phone || '',
          storageDir: appDataDir,
        });
      } catch (_) {
        // best-effort
      }
    }
  }

  /**
   * Ensure vivoesService is reachable via bridge; reuses external service, attempts non-elevated start,
   * and supports sanctioned Windows UAC elevation (+ optional auto-start) when requested.
   * Never throws; returns structured failure reason so UI can display a helpful prompt.
   * @param {import('./vivoes-bridge').VivoEsBridge} bridge
   * @param {{ appDataDir?: string, account?: object|null, onLog?: Function, tryWindowsService?: boolean, allowElevation?: boolean, setAutoStart?: boolean }} [opts]
   */
  async ensureRunning(
    bridge,
    { appDataDir = '', account = null, onLog = () => {}, tryWindowsService = true, allowElevation = false, setAutoStart = true } = {}
  ) {
    let adapter = null;
    try {
      adapter = await bridge.queryAdapter();
    } catch (err) {
      adapter = { available: false, serviceReachable: false, error: err && err.message ? err.message : String(err) };
    }

    if (adapter && adapter.available) {
      if (this.mode !== 'bundled') {
        this.mode = 'external';
        onLog('info', '检测到系统已有 vivoesService 在运行，直接复用');
      }
      this.lastError = '';
      this.needsElevation = false;
      this.startupStatus = 'running';
      await this._syncBridgeAccount(bridge, { appDataDir, account });
      return { running: true, mode: this.mode, adapter };
    }
    if (adapter && adapter.serviceReachable && !adapter.available) {
      if (this.mode !== 'bundled') {
        this.mode = 'external';
      }
      const authErr = adapter.authError || adapter.error || '鉴权未通过';
      this.lastError = authErr;
      this.needsElevation = false;
      this.startupStatus = 'failed';
      onLog('warn', `检测到外部 vivoesService 在线但鉴权未通过 (${authErr})，跳过内置服务拉起`);
      return { running: true, mode: this.mode, adapter, error: authErr };
    }

    this.startupStatus = 'starting';
    const errors = [];
    let sawElevationNeeded = false;
    const baseUrlStr = String((bridge && bridge.baseUrl) || '');
    const isOfficialPort = baseUrlStr.includes(':9197');
    const canCheckWinSvc = tryWindowsService !== false && process.platform === 'win32' && isOfficialPort;

    if (canCheckWinSvc) {
      const q = await this._queryWindowsService();
      this.serviceInstalled = q.installed;
    } else {
      this.serviceInstalled = false;
    }

    // Step A: if Windows system service vivoesService is installed, try starting it first (non-elevated)
    if (canCheckWinSvc && this.serviceInstalled) {
      const svcRes = await this._tryStartWindowsService({ onLog });
      if (svcRes.ok) {
        const readyAdapter = await this._pollBridgeReady(bridge, 4500, 350);
        if (readyAdapter) {
          this.mode = 'external';
          this.lastError = '';
          this.needsElevation = false;
          this.startupStatus = 'running';
          await this._syncBridgeAccount(bridge, { appDataDir, account });
          onLog('info', '系统服务 vivoesService 已自动启动就绪');
          return { running: true, mode: 'external', adapter: readyAdapter };
        }
        errors.push('已尝试启动系统服务 vivoesService，但等待就绪超时 (4500ms)');
      } else if (svcRes.accessDenied) {
        sawElevationNeeded = true;
      } else if (svcRes.attempted && svcRes.error) {
        errors.push(svcRes.error);
      }
    }

    // Step B: try spawning bundled/local vivoesService_x64.exe when no system service is installed
    if (!this.serviceInstalled) {
      if (this.exePath && fs.existsSync(this.exePath)) {
        onLog('info', `正在启动精简内置服务: ${this.exePath}`);
        let spawnError = '';
        let earlyExited = false;
        try {
          const child = spawn(this.exePath, [], {
            cwd: path.dirname(this.exePath),
            windowsHide: true,
            stdio: 'ignore',
          });
          this.child = child;
          child.on('error', (err) => {
            spawnError = err && err.message ? err.message : String(err);
            if (this.child === child) this.child = null;
            if (this.mode === 'bundled') this.mode = 'none';
            onLog('warn', `内置 vivoesService 启动异常: ${spawnError}`);
          });
          child.on('exit', () => {
            earlyExited = true;
            if (this.child === child) this.child = null;
            if (this.mode === 'bundled') this.mode = 'none';
          });
        } catch (err) {
          spawnError = err && err.message ? err.message : String(err);
          this.mode = 'none';
          this.child = null;
        }

        if (spawnError) {
          if (/EACCES|740|elevation/i.test(spawnError)) {
            sawElevationNeeded = true;
          } else {
            errors.push(`启动内置 vivoesService 失败: ${spawnError}`);
          }
        } else {
          const deadline = Date.now() + 4500;
          while (Date.now() < deadline && !spawnError && !earlyExited) {
            let check = null;
            try {
              check = await bridge.queryAdapter();
            } catch (_) {
              check = null;
            }
            if (check && check.available) {
              this.mode = 'bundled';
              this.lastError = '';
              this.needsElevation = false;
              this.startupStatus = 'running';
              await this._syncBridgeAccount(bridge, { appDataDir, account, sendAppData: true });
              onLog('info', `精简内置服务已启动就绪 (PID ${this.child ? this.child.pid : '?'})`);
              return { running: true, mode: 'bundled', adapter: check };
            }
            await new Promise((r) => setTimeout(r, 350));
          }
          if (spawnError) {
            if (/EACCES|740|elevation/i.test(spawnError)) {
              sawElevationNeeded = true;
            } else {
              errors.push(`启动内置 vivoesService 失败: ${spawnError}`);
            }
          } else if (earlyExited) {
            errors.push('内置 vivoesService 启动后立即退出');
          } else {
            errors.push('等待内置 vivoesService 就绪超时 (4500ms)');
          }
        }
      } else {
        errors.push('未找到内置或官方 vivoesService_x64.exe');
      }
    }

    // Step C: sanctioned Windows UAC elevation fallback (+ optional auto-start so future launches never need UAC)
    if (sawElevationNeeded && allowElevation && process.platform === 'win32' && isOfficialPort) {
      const elevRes = await this._startElevated({
        useWindowsService: this.serviceInstalled,
        setAutoStart: Boolean(setAutoStart),
        onLog,
      });
      if (elevRes.ok) {
        const readyAdapter = await this._pollBridgeReady(bridge, 6000, 300);
        if (readyAdapter) {
          this.mode = this.serviceInstalled || setAutoStart ? 'external' : 'bundled';
          this.lastError = '';
          this.needsElevation = false;
          this.startupStatus = 'running';
          await this._syncBridgeAccount(bridge, { appDataDir, account, sendAppData: !this.serviceInstalled });
          onLog(
            'info',
            setAutoStart
              ? 'vivoesService 已通过管理员授权启动并设为开机自启'
              : 'vivoesService 已通过管理员授权启动就绪'
          );
          return { running: true, mode: this.mode, adapter: readyAdapter, elevated: true };
        }
        this.mode = 'none';
        this.needsElevation = true;
        this.startupStatus = 'failed';
        this.lastError = '管理员授权已执行，但等待 vivoesService 就绪超时，请稍后重试';
        return { running: false, mode: 'none', needsElevation: true, error: this.lastError };
      }
      this.mode = 'none';
      this.needsElevation = true;
      this.startupStatus = 'failed';
      this.lastError = elevRes.error || '管理员授权启动未完成';
      onLog('warn', this.lastError);
      return {
        running: false,
        mode: 'none',
        needsElevation: true,
        canceled: Boolean(elevRes.canceled),
        error: this.lastError,
      };
    }

    this.mode = 'none';
    this.startupStatus = 'failed';
    this.needsElevation = sawElevationNeeded;
    if (sawElevationNeeded) {
      this.lastError = this.serviceInstalled
        ? '系统服务 vivoesService 当前为手动启动且未运行，需要管理员授权启动（授权一次后将自动设为开机自启，无需先打开官方套件）'
        : 'vivoesService_x64.exe 需要管理员权限启动（授权一次后可设为开机自启，无需先打开官方套件）';
    } else {
      this.lastError = errors.filter(Boolean).join('；') || 'vivo 后台服务未能启动';
    }
    onLog('warn', this.lastError);
    return { running: false, mode: 'none', needsElevation: this.needsElevation, error: this.lastError };
  }

  getStatus() {
    return {
      mode: this.mode,
      running: this.mode === 'bundled' || this.mode === 'external',
      bundledAvailable: Boolean(this.exePath && fs.existsSync(this.exePath)),
      serviceInstalled: Boolean(this.serviceInstalled),
      needsElevation: Boolean(this.needsElevation),
      pid: this.child ? this.child.pid : null,
      lastError: this.lastError || '',
      startupStatus: this.startupStatus || 'idle',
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
