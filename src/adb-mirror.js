'use strict';

const { spawn } = require('child_process');

/**
 * Split an Annex-B byte stream into individual NAL units (without start codes).
 * @param {Buffer} annexB
 * @returns {{ nalus: Array<{ type: number, data: Buffer }>, sps: Buffer|null, pps: Buffer|null, hasIdr: boolean }}
 */
function extractH264Nalus(annexB) {
  const nalus = [];
  let sps = null;
  let pps = null;
  let hasIdr = false;
  if (!Buffer.isBuffer(annexB) || annexB.length < 4) {
    return { nalus, sps, pps, hasIdr };
  }

  const positions = [];
  let i = 0;
  while (i <= annexB.length - 3) {
    if (annexB[i] === 0x00 && annexB[i + 1] === 0x00) {
      if (i <= annexB.length - 4 && annexB[i + 2] === 0x00 && annexB[i + 3] === 0x01) {
        positions.push({ start: i, scLen: 4 });
        i += 4;
        continue;
      }
      if (annexB[i + 2] === 0x01) {
        positions.push({ start: i, scLen: 3 });
        i += 3;
        continue;
      }
    }
    i += 1;
  }

  for (let p = 0; p < positions.length; p++) {
    const dataStart = positions[p].start + positions[p].scLen;
    const dataEnd = p + 1 < positions.length ? positions[p + 1].start : annexB.length;
    if (dataEnd <= dataStart) continue;
    const naluData = annexB.subarray(dataStart, dataEnd);
    const naluType = naluData[0] & 0x1f;
    nalus.push({ type: naluType, data: naluData });
    if (naluType === 7) sps = naluData;
    else if (naluType === 8) pps = naluData;
    else if (naluType === 5) hasIdr = true;
  }

  return { nalus, sps, pps, hasIdr };
}

/**
 * Build WebCodecs AVC codec string (e.g. "avc1.64002a") from SPS NALU bytes.
 * @param {Buffer|null} spsNalu
 * @returns {string}
 */
function buildAvcCodecString(spsNalu) {
  if (!Buffer.isBuffer(spsNalu) || spsNalu.length < 4) {
    return 'avc1.42e01f';
  }
  const hex = (n) => (n & 0xff).toString(16).padStart(2, '0');
  return `avc1.${hex(spsNalu[1])}${hex(spsNalu[2])}${hex(spsNalu[3])}`;
}

/**
 * Compute 16-pixel-aligned capture dimensions preserving aspect ratio.
 * @param {number} origW
 * @param {number} origH
 * @param {number} maxDim
 * @returns {{ width: number, height: number }}
 */
function computeAlignedSize(origW, origH, maxDim = 1920) {
  const w0 = Math.max(160, Number(origW) || 1600);
  const h0 = Math.max(160, Number(origH) || 2560);
  const limit = Math.max(160, Number(maxDim) || 1920);
  const scale = Math.min(1, limit / Math.max(w0, h0));
  const align16 = (val) => Math.max(160, Math.floor((val * scale) / 16) * 16);
  return {
    width: align16(w0),
    height: align16(h0),
  };
}

/**
 * Parse oriented Android display resolution from `dumpsys window displays` + `wm size`.
 * `wm size` always returns unrotated panel dimensions, whereas `cur=WxH` / `mCurrentRotation`
 * reflect the actual landscape/portrait orientation.
 * @param {string} dumpsysOut
 * @param {string} wmSizeOut
 * @param {number} [fallbackW]
 * @param {number} [fallbackH]
 * @returns {{ width: number, height: number, rotated: boolean }}
 */
function parseAdbDisplaySize(dumpsysOut, wmSizeOut, fallbackW = 1600, fallbackH = 2560) {
  const ds = String(dumpsysOut || '');
  const wm = String(wmSizeOut || '');

  const curMatch = ds.match(/\bcur=(\d+)x(\d+)/i);
  if (curMatch) {
    const w = Number(curMatch[1]) || fallbackW;
    const h = Number(curMatch[2]) || fallbackH;
    return { width: w, height: h, rotated: w > h };
  }

  const overrideMatch = wm.match(/Override size:\s*(\d+)x(\d+)/i);
  const physicalMatch = wm.match(/Physical size:\s*(\d+)x(\d+)/i);
  const sizeMatch = overrideMatch || physicalMatch;
  let w = sizeMatch ? Number(sizeMatch[1]) || fallbackW : Number(fallbackW) || 1600;
  let h = sizeMatch ? Number(sizeMatch[2]) || fallbackH : Number(fallbackH) || 2560;

  const isRot90or270 =
    /mCurrentRotation=(?:ROTATION_90|ROTATION_270|1|3)\b/i.test(ds) ||
    /SurfaceOrientation:\s*[13]\b/i.test(ds);
  if (isRot90or270 && h > w) {
    const tmp = w;
    w = h;
    h = tmp;
  }
  return { width: w, height: h, rotated: isRot90or270 || w > h };
}

/**
 * Incremental Annex-B H.264 byte-stream splitter for continuous stdout chunks from `adb exec-out screenrecord`.
 */
class AnnexBStreamSplitter {
  /**
   * @param {(frame: { annexB: Buffer, isKey: boolean, nalus: Array, sps: Buffer|null, pps: Buffer|null, codec: string }) => void} onFrame
   */
  constructor(onFrame) {
    this.onFrame = typeof onFrame === 'function' ? onFrame : () => {};
    this._buf = Buffer.alloc(0);
    this.sps = null;
    this.pps = null;
    this.codec = 'avc1.42e01f';
  }

  reset() {
    this._buf = Buffer.alloc(0);
  }

  _findStartCode(buf, from = 0) {
    for (let i = Math.max(0, from); i <= buf.length - 3; i++) {
      if (buf[i] === 0x00 && buf[i + 1] === 0x00) {
        if (i <= buf.length - 4 && buf[i + 2] === 0x00 && buf[i + 3] === 0x01) {
          return { index: i, len: 4 };
        }
        if (buf[i + 2] === 0x01) {
          return { index: i, len: 3 };
        }
      }
    }
    return null;
  }

  _emitNalu(naluData) {
    if (!naluData || naluData.length === 0) return;
    const naluType = naluData[0] & 0x1f;
    if (naluType === 7) {
      this.sps = Buffer.from(naluData);
      this.codec = buildAvcCodecString(this.sps);
      return;
    }
    if (naluType === 8) {
      this.pps = Buffer.from(naluData);
      return;
    }
    if (naluType < 1 || naluType > 5) {
      return;
    }

    const sc = Buffer.from([0x00, 0x00, 0x00, 0x01]);
    const isKey = naluType === 5;
    let annexB;
    const nalus = [];
    if (isKey && this.sps && this.pps) {
      annexB = Buffer.concat([sc, this.sps, sc, this.pps, sc, naluData]);
      nalus.push({ type: 7, data: this.sps }, { type: 8, data: this.pps }, { type: naluType, data: naluData });
    } else {
      annexB = Buffer.concat([sc, naluData]);
      nalus.push({ type: naluType, data: naluData });
    }

    this.onFrame({
      annexB,
      isKey,
      nalus,
      sps: this.sps,
      pps: this.pps,
      codec: this.codec,
    });
  }

  /**
   * Push a raw stdout Buffer chunk from screenrecord.
   * @param {Buffer} chunk
   */
  push(chunk) {
    if (!Buffer.isBuffer(chunk) || chunk.length === 0) return;
    this._buf = this._buf.length > 0 ? Buffer.concat([this._buf, chunk]) : Buffer.from(chunk);

    // Keep trailing 3 bytes in case a 4-byte start code straddles chunk boundaries
    while (this._buf.length >= 6) {
      const first = this._findStartCode(this._buf, 0);
      if (!first) {
        this._buf = this._buf.subarray(Math.max(0, this._buf.length - 3));
        return;
      }
      if (first.index > 0) {
        this._buf = this._buf.subarray(first.index);
        continue;
      }
      const naluStart = first.len;
      let next = null;
      for (let i = naluStart; i <= this._buf.length - 3; i++) {
        if (this._buf[i] === 0x00 && this._buf[i + 1] === 0x00) {
          if (this._buf[i + 2] === 0x00) {
            if (i + 3 >= this._buf.length) return;
            if (this._buf[i + 3] === 0x01) {
              next = { index: i, len: 4 };
              break;
            }
          } else if (this._buf[i + 2] === 0x01) {
            next = { index: i, len: 3 };
            break;
          }
        }
      }
      if (!next) return;

      const naluData = Buffer.from(this._buf.subarray(naluStart, next.index));
      this._buf = this._buf.subarray(next.index);
      this._emitNalu(naluData);
    }
  }
}

function isDisplayPowerOffSupportedOutput(stdout, stderr) {
  const combined = `${stdout || ''}\n${stderr || ''}`;
  return !/Unknown command|SecurityException|Permission denied|Exception|Error:/i.test(combined);
}

/**
 * Zero-APK ADB H.264 screen mirror + input control session (`adb exec-out screenrecord`).
 */
class AdbMirrorSession {
  constructor({
    adbManager,
    serial,
    slot = 'pad',
    deviceName = '',
    adbMaxSize = 1920,
    adbBitRate = 12000000,
    fps = 60,
    initialWidth = 1600,
    initialHeight = 2560,
    screenOff = false,
    onFrame = () => {},
    onMeta = () => {},
    onLog = () => {},
    onExit = () => {},
  }) {
    this.adbManager = adbManager;
    this.serial = serial;
    this.slot = slot;
    this.deviceName = deviceName || serial;
    this.adbMaxSize = Number(adbMaxSize) || 1920;
    this.adbBitRate = Number(adbBitRate) || 12000000;
    this.fps = Number(fps) || 60;
    this.width = Number(initialWidth) || 1600;
    this.height = Number(initialHeight) || 2560;
    this.onFrame = onFrame;
    this.onMeta = onMeta;
    this.onLog = onLog;
    this.onExit = onExit;

    this.running = false;
    this._proc = null;
    this._restartTimer = null;
    this._orientTimer = null;
    this._restarting = false;
    this._skipSizeFlag = false;
    this._rapidFailCount = 0;
    this._initialScreenOff = Boolean(screenOff);
    this.screenOff = false;
    this._screenOffMode = '';
    this._savedDisplayState = null;
    this._downPos = null;
    this._downAt = 0;
    this._ctrlQueue = [];
    this._ctrlBusy = false;
    this._splitter = new AnnexBStreamSplitter((frame) => {
      this._currentProcFrames += 1;
      this.onFrame(frame);
    });
    this._currentProcFrames = 0;
  }

  async _queryDeviceSize() {
    try {
      const [displaysRes, wmRes] = await Promise.all([
        this.adbManager.runAdb(['-s', this.serial, 'shell', 'dumpsys', 'window', 'displays'], 4000).catch(() => ({ stdout: '' })),
        this.adbManager.runAdb(['-s', this.serial, 'shell', 'wm', 'size'], 4000).catch(() => ({ stdout: '' })),
      ]);
      const parsed = parseAdbDisplaySize(displaysRes.stdout, wmRes.stdout, this.width, this.height);
      this.width = parsed.width;
      this.height = parsed.height;
      return parsed;
    } catch (_) {
      return { width: this.width, height: this.height, rotated: this.width > this.height };
    }
  }

  _startOrientationWatch() {
    if (this._orientTimer) return;
    this._orientTimer = setInterval(async () => {
      if (!this.running || this._restarting) return;
      const prevLandscape = this.width > this.height;
      const prevW = this.width;
      const prevH = this.height;
      await this._queryDeviceSize();
      if (!this.running) return;
      const nextLandscape = this.width > this.height;
      if (nextLandscape !== prevLandscape || this.width !== prevW || this.height !== prevH) {
        this.onLog('info', `检测到设备方向/分辨率变化 (${this.slot}): ${prevW}x${prevH} -> ${this.width}x${this.height}，重建推流...`);
        this.onMeta({
          deviceName: this.deviceName,
          width: this.width,
          height: this.height,
          codec: this._splitter.codec,
        });
        this._restartStreamProcess();
      }
    }, 2500);
    if (typeof this._orientTimer.unref === 'function') {
      this._orientTimer.unref();
    }
  }

  async refreshOrientation(forceRestart = true) {
    if (!this.running) return;
    const prevW = this.width;
    const prevH = this.height;
    await this._queryDeviceSize();
    this.onMeta({
      deviceName: this.deviceName,
      width: this.width,
      height: this.height,
      codec: this._splitter.codec,
    });
    if (forceRestart || prevW !== this.width || prevH !== this.height) {
      this.onLog('info', `同步设备方向 (${this.slot}): ${this.width}x${this.height}`);
      this._restartStreamProcess();
    }
  }

  _restartStreamProcess() {
    if (!this.running) return;
    this._restarting = true;
    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }
    const oldProc = this._proc;
    this._proc = null;
    if (oldProc && !oldProc.killed) {
      try {
        oldProc.kill();
      } catch (_) {
        // ignore
      }
    }
    this._restarting = false;
    this._spawnStream();
  }

  _spawnStream() {
    if (!this.running) return;
    this._splitter.reset();
    this._currentProcFrames = 0;
    const startedAt = Date.now();
    const stderrChunks = [];
    let stderrBytes = 0;
    const MAX_STDERR_BYTES = 8192;

    const args = ['-s', this.serial, 'exec-out', 'screenrecord', '--output-format=h264', '--bit-rate', String(this.adbBitRate)];
    let sizeLog = `${this.width}x${this.height}`;
    if (!this._skipSizeFlag) {
      const { width: capW, height: capH } = computeAlignedSize(this.width, this.height, this.adbMaxSize);
      args.push('--size', `${capW}x${capH}`);
      sizeLog = `${capW}x${capH} (显示 ${this.width}x${this.height})`;
    }
    args.push('--time-limit', '180', '-');

    this.onLog('info', `启动 ADB H.264 投屏流 (${this.slot}): ${this.serial} [${sizeLog}]`);
    const proc = spawn(this.adbManager.adbPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this._proc = proc;

    proc.stdout.on('data', (chunk) => {
      if (!this.running || this._proc !== proc) return;
      this._splitter.push(chunk);
    });

    proc.stderr.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      stderrChunks.push(buf);
      stderrBytes += buf.length;
      while (stderrBytes > MAX_STDERR_BYTES && stderrChunks.length > 1) {
        stderrBytes -= stderrChunks.shift().length;
      }
      if (stderrBytes > MAX_STDERR_BYTES && stderrChunks.length === 1) {
        stderrChunks[0] = stderrChunks[0].subarray(stderrChunks[0].length - MAX_STDERR_BYTES);
        stderrBytes = stderrChunks[0].length;
      }
    });

    proc.on('error', (err) => {
      if (this._proc !== proc) return;
      this._proc = null;
      if (this.running) {
        this.running = false;
        this.onExit(`ADB screenrecord 启动失败: ${err.message}`);
      }
    });

    proc.on('close', (code) => {
      if (this._proc !== proc) return;
      this._proc = null;
      if (!this.running) return;

      const elapsed = Date.now() - startedAt;
      const errText = Buffer.concat(stderrChunks).toString('utf8').trim();
      if (elapsed < 2500 && this._currentProcFrames === 0) {
        this._rapidFailCount += 1;
        if (!this._skipSizeFlag && this._rapidFailCount === 1) {
          this._skipSizeFlag = true;
          this.onLog('warn', `ADB screenrecord 未兼容 --size 参数 (${errText || `code=${code}`})，自动改为原生分辨率重试...`);
          this._restartTimer = setTimeout(() => this._spawnStream(), 150);
          return;
        }
        this.running = false;
        if (this.screenOff || this._savedDisplayState) {
          this._restoreDisplayState().catch(() => {});
        }
        this.onExit(errText || `ADB screenrecord 异常退出 (code=${code})`);
        return;
      }

      this._rapidFailCount = 0;
      this._restartTimer = setTimeout(() => this._spawnStream(), 150);
    });
  }

  async start() {
    this.running = true;
    await this._queryDeviceSize();
    this.onMeta({
      deviceName: this.deviceName,
      width: this.width,
      height: this.height,
      codec: this._splitter.codec,
    });
    this._spawnStream();
    this._startOrientationWatch();
    if (this._initialScreenOff) {
      await this.setScreenOff(true);
    }
  }

  async _safeShellGet(args) {
    try {
      const { stdout } = await this.adbManager.runAdb(['-s', this.serial, 'shell', ...args], 3000);
      return String(stdout || '').trim();
    } catch (_) {
      return '';
    }
  }

  async setScreenOff(enabled) {
    if (Boolean(enabled)) {
      if (!this._savedDisplayState) {
        const [brightness, mode, stayon, floatOut] = await Promise.all([
          this._safeShellGet(['settings', 'get', 'system', 'screen_brightness']),
          this._safeShellGet(['settings', 'get', 'system', 'screen_brightness_mode']),
          this._safeShellGet(['settings', 'get', 'global', 'stay_on_while_plugged_in']),
          this._safeShellGet(['cmd', 'display', 'get-brightness']),
        ]);
        const floatMatch = String(floatOut || '').match(/([01](?:\.\d+)?)/);
        this._savedDisplayState = {
          brightness,
          mode,
          stayon,
          floatBrightness: floatMatch ? floatMatch[1] : '',
        };
      }

      // Keep Display 0 in STATE_ON so InputDispatcher continues accepting injected touch/key events,
      // while turning backlight/nits down to 0 and keeping the device awake.
      await this.adbManager.runAdb(['-s', this.serial, 'shell', 'svc', 'power', 'stayon', 'true'], 3000).catch(() => {});
      await this.adbManager.runAdb(['-s', this.serial, 'shell', 'settings', 'put', 'system', 'screen_brightness_mode', '0'], 3000).catch(() => {});

      let nitsOk = false;
      try {
        const { stdout, stderr } = await this.adbManager.runAdb(
          ['-s', this.serial, 'shell', 'cmd', 'display', 'set-brightness', '0', '--unit', 'nits'],
          3000
        );
        nitsOk = isDisplayPowerOffSupportedOutput(stdout, stderr);
      } catch (_) {
        nitsOk = false;
      }

      if (!nitsOk) {
        await this.adbManager.runAdb(['-s', this.serial, 'shell', 'cmd', 'display', 'set-brightness', '0'], 3000).catch(() => {});
      }
      await this.adbManager.runAdb(['-s', this.serial, 'shell', 'settings', 'put', 'system', 'screen_brightness', '0'], 3000).catch(() => {});

      this.screenOff = true;
      this._screenOffMode = nitsOk ? 'zero-nits' : 'min-brightness';
      this.onLog(
        'info',
        `已开启 ADB 息屏保控 (${this.slot}, ${this._screenOffMode}): 已关闭背光/亮度并保持触控可用（关闭投屏自动恢复亮度）`
      );
      return { screenOff: true, mode: this._screenOffMode };
    }

    await this._restoreDisplayState();
    return { screenOff: false, mode: '' };
  }

  async _restoreDisplayState() {
    await this.adbManager.runAdb(['-s', this.serial, 'shell', 'cmd', 'display', 'power-reset', '0'], 3000).catch(() => {});
    await this.adbManager.runAdb(['-s', this.serial, 'shell', 'input', 'keyevent', '224'], 3000).catch(() => {});

    const saved = this._savedDisplayState;
    this._savedDisplayState = null;
    if (saved) {
      if (/^\d+$/.test(saved.mode)) {
        await this.adbManager.runAdb(['-s', this.serial, 'shell', 'settings', 'put', 'system', 'screen_brightness_mode', saved.mode], 3000).catch(() => {});
      }
      if (/^\d+$/.test(saved.brightness)) {
        await this.adbManager.runAdb(['-s', this.serial, 'shell', 'settings', 'put', 'system', 'screen_brightness', saved.brightness], 3000).catch(() => {});
      }
      if (saved.floatBrightness && saved.mode !== '1') {
        const f = Number(saved.floatBrightness);
        if (Number.isFinite(f) && f >= 0 && f <= 1) {
          await this.adbManager.runAdb(['-s', this.serial, 'shell', 'cmd', 'display', 'set-brightness', saved.floatBrightness], 3000).catch(() => {});
        }
      }
      if (/^\d+$/.test(saved.stayon)) {
        await this.adbManager.runAdb(['-s', this.serial, 'shell', 'settings', 'put', 'global', 'stay_on_while_plugged_in', saved.stayon], 3000).catch(() => {});
      } else {
        await this.adbManager.runAdb(['-s', this.serial, 'shell', 'svc', 'power', 'stayon', 'false'], 3000).catch(() => {});
      }
    }
    this.screenOff = false;
    this._screenOffMode = '';
    this.onLog('info', `已恢复设备屏幕显示 (${this.slot})`);
  }

  reconfigure({ adbMaxSize, adbBitRate, fps } = {}) {
    if (adbMaxSize) this.adbMaxSize = Number(adbMaxSize);
    if (adbBitRate) this.adbBitRate = Number(adbBitRate);
    if (fps) this.fps = Number(fps);
    this._skipSizeFlag = false;
    this._rapidFailCount = 0;
    this._restartStreamProcess();
  }

  _enqueueInput(inputArgs) {
    if (!this.running) return false;
    if (this._ctrlQueue.length >= 8) {
      this._ctrlQueue.shift();
    }
    this._ctrlQueue.push(inputArgs);
    this._drainCtrlQueue();
    return true;
  }

  async _drainCtrlQueue() {
    if (this._ctrlBusy || !this.running) return;
    this._ctrlBusy = true;
    try {
      while (this._ctrlQueue.length > 0 && this.running) {
        const inputArgs = this._ctrlQueue.shift();
        await this.adbManager.runAdb(['-s', this.serial, 'shell', 'input', ...inputArgs], 4000).catch(() => {});
      }
    } finally {
      this._ctrlBusy = false;
    }
  }

  sendControl(cmd) {
    if (!cmd || typeof cmd !== 'object' || !this.running) return false;

    if (cmd.type === 'mouse') {
      const action = Number(cmd.action) || 0;
      const x = Math.round(Number(cmd.point_x) || 0);
      const y = Math.round(Number(cmd.point_y) || 0);
      if (action === 0) {
        this._downPos = { x, y };
        this._downAt = Date.now();
        return true;
      }
      if (action === 1 && this._downPos) {
        const dx = x - this._downPos.x;
        const dy = y - this._downPos.y;
        const dist = Math.hypot(dx, dy);
        const start = this._downPos;
        const dt = Date.now() - this._downAt;
        this._downPos = null;
        if (dist < 12) {
          return this._enqueueInput(['tap', String(x), String(y)]);
        }
        const dur = Math.min(Math.max(dt, 80), 600);
        return this._enqueueInput(['swipe', String(start.x), String(start.y), String(x), String(y), String(dur)]);
      }
      return true;
    }

    if (cmd.type === 'scroll') {
      const x = Math.round(Number(cmd.point_x) || this.width / 2);
      const y = Math.round(Number(cmd.point_y) || this.height / 2);
      const vscroll = Number(cmd.vscroll) || 0;
      const dy = vscroll === 0 ? 0 : Math.round(vscroll * 260);
      if (dy !== 0) {
        const targetY = Math.max(0, Math.min(this.height, y + dy));
        return this._enqueueInput(['swipe', String(x), String(y), String(x), String(targetY), '140']);
      }
      return true;
    }

    if (cmd.type === 'keycode') {
      const action = Number(cmd.action) || 0;
      const keycode = Number(cmd.keycode) || 0;
      if (keycode === 26) {
        if (action === 0) {
          this.setScreenOff(!this.screenOff).catch((err) => {
            this.onLog('warn', `切换 ADB 息屏保控失败 (${this.slot}): ${err.message}`);
          });
        }
        return true;
      }
      if (action === 0) {
        return this._enqueueInput(['keyevent', String(keycode)]);
      }
      return true;
    }

    if (cmd.type === 'text') {
      const raw = String(cmd.text || '');
      if (!raw) return false;
      // adb shell input text supports ASCII; escape shell metacharacters & spaces
      const safe = raw.replace(/[\r\n]/g, '').replace(/ /g, '%s').replace(/([\\'"`$&|;<>(){}[\]*?!~])/g, '\\$1');
      if (!safe) return false;
      return this._enqueueInput(['text', safe]);
    }

    return false;
  }

  async takePhoneScreenshot() {
    if (!this.adbManager || !this.serial) {
      throw new Error('ADB 设备未就绪');
    }
    await this.adbManager.runAdb(['-s', this.serial, 'shell', 'input', 'keyevent', '120'], 5000);
    this.onLog('info', `已触发手机原生截屏 (${this.slot}): keyevent 120`);
    return { ok: true };
  }

  stop() {
    this.running = false;
    if (this._orientTimer) {
      clearInterval(this._orientTimer);
      this._orientTimer = null;
    }
    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }
    this._ctrlQueue = [];
    const proc = this._proc;
    this._proc = null;
    if (proc && !proc.killed) {
      try {
        proc.kill();
      } catch (_) {
        // ignore
      }
    }
    if (this.screenOff || this._savedDisplayState) {
      this._restoreDisplayState().catch(() => {});
    }
  }
}

module.exports = {
  extractH264Nalus,
  buildAvcCodecString,
  computeAlignedSize,
  parseAdbDisplaySize,
  isDisplayPowerOffSupportedOutput,
  AnnexBStreamSplitter,
  AdbMirrorSession,
};
