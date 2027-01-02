'use strict';

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { extractH264Nalus, buildAvcCodecString } = require('./adb-mirror');
const { BufferQueue } = require('./buffer-queue');
const {
  TOUCH_GUARD_DEVICE_DEX_PATH,
  parseTouchscreenEventPaths,
  buildEvdevGrabDex,
  buildTouchGuardShellScript,
  isPhysicalPowerKeyDownLine,
} = require('./adb-evdev-grab');

const SCRCPY_VERSION = '5.0.1';
const SCRCPY_DEVICE_JAR_PATH = '/data/local/tmp/scrcpy-server.jar';
const PACKET_FLAG_SESSION = 1n << 63n;
const PACKET_FLAG_CONFIG = 1n << 62n;
const PACKET_FLAG_KEY_FRAME = 1n << 61n;

/**
 * Classify scrcpy stdout/stderr lines into user-actionable multi-brand diagnostics.
 * @param {string} output
 * @param {string} [brand]
 * @returns {{ code: string, message: string }|null}
 */
function classifyScrcpyError(output = '', brand = '') {
  const text = String(output || '');
  if (!text) return null;
  const b = String(brand || '').trim().toLowerCase();
  if (/INJECT_EVENTS|SecurityException[^\n]*inject|Permission denial:\s*injectInputEvent/i.test(text)) {
    if (b === 'xiaomi' || b === 'redmi' || b === 'poco') {
      return {
        code: 'INJECT_EVENTS',
        message: '检测到小米/Redmi 触控反控权限受限：请在手机「开发者选项」中开启「USB 调试（安全设置）」后重新投屏',
      };
    }
    if (b === 'oppo' || b === 'oneplus' || b === 'realme') {
      return {
        code: 'INJECT_EVENTS',
        message: '检测到 OPPO/一加/realme 权限受限：请在「开发者选项」中开启「禁止权限监控」后重新投屏',
      };
    }
    return {
      code: 'INJECT_EVENTS',
      message: '设备拒绝触控反控权限 (INJECT_EVENTS)，请在「开发者选项」中开启允许 USB 调试安全控制 / 模拟点击',
    };
  }
  if (/MediaCodec|Encoder[^\n]*(?:error|fail|exception)|createVirtualDisplay/i.test(text)) {
    return {
      code: 'ENCODER',
      message: '设备编码器或虚拟显示初始化异常，可尝试在投屏菜单中降低画质或帧率',
    };
  }
  return null;
}

/**
 * Locate bundled scrcpy-server.jar (env override -> packaged resources/adb -> vendor/adb).
 * @returns {string|null}
 */
function computeEffectiveScrcpyBitRate(baseBitRate, fps = 60) {
  const base = Number(baseBitRate) || 12000000;
  const f = Number(fps) || 60;
  if (f >= 120) return Math.min(24000000, Math.round(base * 1.25));
  if (f >= 90) return Math.min(20000000, Math.round(base * 1.15));
  return base;
}

function buildScrcpyHighFpsCodecOptions(fps = 60) {
  const f = Number(fps) || 60;
  return f > 60 ? `frame-rate:int=${f},operating-rate:int=${f}` : '';
}

function resolveScrcpyServerPath() {
  if (process.env.VIVO_SCRCPY_SERVER_PATH && fs.existsSync(process.env.VIVO_SCRCPY_SERVER_PATH)) {
    return process.env.VIVO_SCRCPY_SERVER_PATH;
  }
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'adb', 'scrcpy-server.jar') : '',
    path.resolve(__dirname, '..', 'vendor', 'adb', 'scrcpy-server.jar'),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function encodeScrcpyKeycode({ action = 0, keycode = 0, repeat = 0, metastate = 0 } = {}) {
  const buf = Buffer.allocUnsafe(14);
  buf.writeUInt8(0, 0);
  buf.writeUInt8(Number(action) & 0xff, 1);
  buf.writeInt32BE(Number(keycode) | 0, 2);
  buf.writeInt32BE(Number(repeat) | 0, 6);
  buf.writeInt32BE(Number(metastate) | 0, 10);
  return buf;
}

function encodeScrcpyText(text) {
  let utf8 = Buffer.from(String(text || ''), 'utf8');
  if (utf8.length > 300) {
    utf8 = utf8.subarray(0, 300);
  }
  const buf = Buffer.allocUnsafe(5 + utf8.length);
  buf.writeUInt8(1, 0);
  buf.writeUInt32BE(utf8.length, 1);
  utf8.copy(buf, 5);
  return buf;
}

function encodeScrcpyTouch({
  action = 0,
  pointerId = -2n,
  x = 0,
  y = 0,
  screenW = 1260,
  screenH = 2800,
  pressure = 0xffff,
  actionButton = 0,
  buttons = 0,
} = {}) {
  const buf = Buffer.allocUnsafe(32);
  buf.writeUInt8(2, 0);
  buf.writeUInt8(Number(action) & 0xff, 1);
  buf.writeBigInt64BE(BigInt(pointerId), 2);
  buf.writeInt32BE(Math.round(Number(x) || 0), 10);
  buf.writeInt32BE(Math.round(Number(y) || 0), 14);
  buf.writeUInt16BE(Math.max(1, Math.min(0xffff, Math.round(Number(screenW) || 1260))), 18);
  buf.writeUInt16BE(Math.max(1, Math.min(0xffff, Math.round(Number(screenH) || 2800))), 20);
  buf.writeUInt16BE(Math.max(0, Math.min(0xffff, Math.round(Number(pressure)))), 22);
  buf.writeUInt32BE((Number(actionButton) || 0) >>> 0, 24);
  buf.writeUInt32BE((Number(buttons) || 0) >>> 0, 28);
  return buf;
}

function toFixedPointI16(val) {
  const norm = Math.max(-1, Math.min(1, (Number(val) || 0) / 16));
  const scaled = Math.round(norm * 32767);
  return Math.max(-32768, Math.min(32767, scaled));
}

function encodeScrcpyScroll({ x = 0, y = 0, screenW = 1260, screenH = 2800, hscroll = 0, vscroll = 0, buttons = 0 } = {}) {
  const buf = Buffer.allocUnsafe(21);
  buf.writeUInt8(3, 0);
  buf.writeInt32BE(Math.round(Number(x) || 0), 1);
  buf.writeInt32BE(Math.round(Number(y) || 0), 5);
  buf.writeUInt16BE(Math.max(1, Math.min(0xffff, Math.round(Number(screenW) || 1260))), 9);
  buf.writeUInt16BE(Math.max(1, Math.min(0xffff, Math.round(Number(screenH) || 2800))), 11);
  buf.writeInt16BE(toFixedPointI16(hscroll), 13);
  buf.writeInt16BE(toFixedPointI16(vscroll), 15);
  buf.writeUInt32BE((Number(buttons) || 0) >>> 0, 17);
  return buf;
}

function encodeScrcpySetDisplayPower(on) {
  return Buffer.from([10, on ? 1 : 0]);
}

function encodeScrcpyStartApp(packageName) {
  const raw = String(packageName || '').trim();
  if (!raw) return null;
  let utf8 = Buffer.from(raw, 'utf8');
  if (utf8.length > 255) {
    utf8 = utf8.subarray(0, 255);
  }
  const buf = Buffer.allocUnsafe(2 + utf8.length);
  buf.writeUInt8(16, 0); // ControlMessage.TYPE_START_APP
  buf.writeUInt8(utf8.length, 1);
  utf8.copy(buf, 2);
  return buf;
}

function parseScrcpyAppList(stdout = '') {
  const lines = String(stdout || '').split(/\r?\n/);
  const seen = new Set();
  const apps = [];
  for (const line of lines) {
    const m = line.match(/^\s*([*-])\s+(.+?)\s{2,}([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\s*$/);
    if (!m) continue;
    const isSystem = m[1] === '-';
    const name = m[2].trim();
    const packageName = m[3].trim();
    if (!packageName || seen.has(packageName)) continue;
    seen.add(packageName);
    apps.push({ name: name || packageName, packageName, isSystem });
  }
  apps.sort((a, b) => {
    if (a.isSystem !== b.isSystem) return a.isSystem ? 1 : -1;
    return String(a.name).localeCompare(String(b.name), 'zh-CN');
  });
  return apps;
}

const SCRCPY_LIST_DEVICE_JAR_PATH = '/data/local/tmp/scrcpy-list-server.jar';

function parseAdbForegroundPackage(dumpsysOut = '') {
  const text = String(dumpsysOut || '');
  if (!text) return '';
  const patterns = [
    /topResumedActivity=ActivityRecord\{[^\n]*?\s([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\//i,
    /mResumedActivity:\s*ActivityRecord\{[^\n]*?\s([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\//i,
    /Resumed:\s*ActivityRecord\{[^\n]*?\s([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\//i,
    /mCurrentFocus=Window\{[^\n]*?\s([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\//i,
    /mFocusedApp=ActivityRecord\{[^\n]*?\s([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\//i,
  ];
  const matchIn = (str) => {
    for (const re of patterns) {
      const m = str.match(re);
      if (m && m[1]) return m[1];
    }
    return '';
  };
  const d0Match = /(?:^|\r?\n)\s*Display #0\b/.exec(text);
  if (d0Match) {
    const after = text.slice(d0Match.index + d0Match[0].length);
    const nextHdr = /\r?\n\s{0,2}(?:Display #\d+\b|Display:\s*mDisplayId=|ResumedActivity:|topDisplayFocusedRootTask=|mLastPausedActivity:|mFocusedApp=|Global configuration:|ACTIVITY MANAGER)/i.exec(after);
    const d0Section = nextHdr ? after.slice(0, nextHdr.index) : after;
    const hit0 = matchIn(d0Section);
    if (hit0) return hit0;
  }
  return matchIn(text);
}

function parseScrcpyVirtualDisplayIdsAll(dumpsysDisplayOut = '') {
  const ids = [];
  const text = String(dumpsysDisplayOut || '');
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/\bmDisplayId=(\d+)\b/);
    if (m) {
      const id = Number(m[1]);
      if (id > 0 && !ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

function parseScrcpyNewDisplayIdFromLog(text = '') {
  const m = String(text || '').match(/New display:[^\r\n]*\(id=(\d+)\)/i);
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isFinite(id) && id > 0 ? id : null;
}

function parseScrcpyVirtualDisplayId(dumpsysDisplayOut = '', prevIds = new Set()) {
  const text = String(dumpsysDisplayOut || '');
  if (!text) return null;
  const isKnown = (id) => Boolean(prevIds && typeof prevIds.has === 'function' && prevIds.has(id));
  // Android 14-17: DisplayInfo{"scrcpy", displayId 16, ...} — MUST skip prevIds so main mirror's display is ignored!
  for (const m of text.matchAll(/DisplayInfo\{"[^"]*scrcpy[^"]*"[^}]*\bdisplayId\s+(\d+)\b/gi)) {
    const id = Number(m[1]);
    if (id > 0 && !isKnown(id)) return id;
  }
  // Logical Display / Display Id=N followed by scrcpy metadata
  for (const m of text.matchAll(/(?:Display Id=|mDisplayId=)(\d+)[\s\S]{0,600}?scrcpy/gi)) {
    const id = Number(m[1]);
    if (id > 0 && !isKnown(id)) return id;
  }
  const blocks = text.split(/(?=DisplayDeviceInfo\{|Display Id=\d+|mDisplayId=\d+)/);
  for (const blk of blocks) {
    if (/scrcpy/i.test(blk)) {
      const m = blk.match(/\bmDisplayId=(\d+)\b/) || blk.match(/\bdisplayId[=\s]+(\d+)\b/i) || blk.match(/Display Id=(\d+)/i);
      if (m) {
        const id = Number(m[1]);
        if (id > 0 && !isKnown(id)) return id;
      }
    }
  }
  const virtualMatches = text.matchAll(/mDisplayId=(\d+)[\s\S]{0,300}?type\s+VIRTUAL/gi);
  for (const m of virtualMatches) {
    const id = Number(m[1]);
    if (id > 0 && !isKnown(id)) return id;
  }
  const allIds = parseScrcpyVirtualDisplayIdsAll(text);
  for (let i = allIds.length - 1; i >= 0; i -= 1) {
    const id = allIds[i];
    if (!isKnown(id)) return id;
  }
  return null;
}

function hasActiveTaskOnDisplay(dumpsysActivitiesOut = '', displayId = 0) {
  const targetId = Number(displayId);
  if (!Number.isFinite(targetId) || targetId <= 0) return false;
  const text = String(dumpsysActivitiesOut || '');
  if (!text) return false;

  const escaped = String(targetId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const startRe = new RegExp(`(?:^|\\r?\\n)\\s*Display #${escaped}\\b`, 'i');
  const startMatch = startRe.exec(text);
  if (!startMatch) return false;

  const after = text.slice(startMatch.index + startMatch[0].length);
  const nextHdr = /\r?\n\s{0,2}(?:Display #\d+\b|Display:\s*mDisplayId=|ResumedActivity:|topDisplayFocusedRootTask=|mLastPausedActivity:|mFocusedApp=|Global configuration:|ACTIVITY MANAGER)/i.exec(after);
  const section = nextHdr ? after.slice(0, nextHdr.index) : after;

  const actLines = section.split(/\r?\n/).filter((l) => /ActivityRecord\{/i.test(l));
  const liveActLines = actLines.filter((l) => !/\bfinishing=true\b/i.test(l));
  if (liveActLines.length === 0) return false;

  const hasResumedMarker = /(?:Resumed:|mResumedActivity:|topResumedActivity=)\s*ActivityRecord\{/i.test(section);
  if (!hasResumedMarker) {
    const taskLines = section.split(/\r?\n/).filter((l) => /\*?\s*Task\{/i.test(l));
    if (
      taskLines.length > 0 &&
      taskLines.every((l) => /\bvisible=false\b/i.test(l) && /\bvisibleRequested=false\b/i.test(l))
    ) {
      return false;
    }
  }
  return true;
}

function hasVisibleWindowOnDisplay(dumpsysOut = '', displayId = 0) {
  const targetId = Number(displayId);
  if (!Number.isFinite(targetId) || targetId <= 0) return null;
  const text = String(dumpsysOut || '');
  if (!text) return null;

  const escaped = String(targetId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const visBlock = text.match(/mVisibleWindowsWithDisplayId:\[([\s\S]*?)\](?:\r?\n|$)/i);
  const scope = visBlock ? visBlock[1] : text;
  const dispMatch = scope.match(new RegExp(`\\bDisplay${escaped}:\\[([^\\]]*)\\]`, 'i'));
  if (!dispMatch) return null;
  return dispMatch[1].trim().length > 0;
}

async function listScrcpyApps(adbManager, serial, { serverPath = null, timeoutMs = 12000 } = {}) {
  if (!adbManager || !serial) return [];
  const jar = serverPath || resolveScrcpyServerPath();
  if (!jar || !fs.existsSync(jar)) return [];
  await adbManager.runAdb(['-s', serial, 'push', jar, SCRCPY_LIST_DEVICE_JAR_PATH], 15000);
  const res = await adbManager.runAdb(
    [
      '-s',
      serial,
      'shell',
      `CLASSPATH=${SCRCPY_LIST_DEVICE_JAR_PATH}`,
      'app_process',
      '/',
      'com.genymobile.scrcpy.Server',
      SCRCPY_VERSION,
      'list_apps=true',
      'cleanup=false',
    ],
    timeoutMs
  );
  return parseScrcpyAppList(`${(res && res.stdout) || ''}\n${(res && res.stderr) || ''}`);
}

async function getAdbForegroundApp(adbManager, serial) {
  if (!adbManager || !serial) return '';
  try {
    const res = await adbManager.runAdb(['-s', serial, 'shell', 'dumpsys', 'activity', 'activities'], 4000);
    const pkg = parseAdbForegroundPackage(res && res.stdout);
    if (pkg) return pkg;
  } catch (_) {}
  try {
    const res2 = await adbManager.runAdb(['-s', serial, 'shell', 'dumpsys', 'window', 'displays'], 4000);
    return parseAdbForegroundPackage(res2 && res2.stdout);
  } catch (_) {
    return '';
  }
}

/**
 * Stateful binary video stream parser for scrcpy v5.0.1 (`send_dummy_byte=true`, `send_stream_meta=true`, `send_frame_meta=true`).
 */
class ScrcpyVideoParser {
  constructor({ expectDummyByte = false, onMeta = () => {}, onFrame = () => {}, onError = () => {} } = {}) {
    this.expectDummyByte = Boolean(expectDummyByte);
    this.onMeta = typeof onMeta === 'function' ? onMeta : () => {};
    this.onFrame = typeof onFrame === 'function' ? onFrame : () => {};
    this.onError = typeof onError === 'function' ? onError : () => {};

    this._buf = new BufferQueue();
    this._gotDummy = !this.expectDummyByte;
    this._gotCodec = false;
    this.codecId = 0;
    this.sps = null;
    this.pps = null;
    this.codec = 'avc1.42e01f';
  }

  push(chunk) {
    if (!Buffer.isBuffer(chunk) || chunk.length === 0) return;
    this._buf.push(chunk);

    if (!this._gotDummy) {
      if (this._buf.length < 1) return;
      this._buf.skip(1);
      this._gotDummy = true;
    }

    if (!this._gotCodec) {
      if (this._buf.length < 4) return;
      this.codecId = this._buf.readUInt32BE(0);
      this._buf.skip(4);
      this._gotCodec = true;
      if (this.codecId === 0 || this.codecId === 1) {
        this._buf.clear();
        this.onError(new Error(`scrcpy 视频流被禁用或初始化失败 (code=${this.codecId})`));
        return;
      }
    }

    while (this._buf.length >= 12) {
      const ptsAndFlags = this._buf.readBigUInt64BE(0);
      const isSession = (ptsAndFlags & PACKET_FLAG_SESSION) !== 0n;
      if (isSession) {
        const width = this._buf.readUInt32BE(4);
        const height = this._buf.readUInt32BE(8);
        this._buf.skip(12);
        if (width > 0 && height > 0) {
          this.onMeta({ width, height });
        }
        continue;
      }

      const packetSize = this._buf.readUInt32BE(8);
      if (packetSize > 32 * 1024 * 1024) {
        this._buf.clear();
        this.onError(new Error(`scrcpy 视频包长度异常: ${packetSize}`));
        return;
      }
      if (this._buf.length < 12 + packetSize) return;

      this._buf.skip(12);
      const payload = this._buf.consume(packetSize);

      const isConfig = (ptsAndFlags & PACKET_FLAG_CONFIG) !== 0n;
      const isKey = (ptsAndFlags & PACKET_FLAG_KEY_FRAME) !== 0n;
      const { nalus, sps, pps, hasIdr } = extractH264Nalus(payload);
      if (sps) {
        this.sps = Buffer.from(sps);
        this.codec = buildAvcCodecString(this.sps);
      }
      if (pps) {
        this.pps = Buffer.from(pps);
      }
      if (isConfig) {
        continue;
      }

      const effectiveKey = isKey || hasIdr;
      let annexB = payload;
      let outNalus = nalus;
      if (effectiveKey && this.sps && this.pps) {
        const hasSpsHere = nalus.some((n) => n.type === 7);
        const hasPpsHere = nalus.some((n) => n.type === 8);
        if (!hasSpsHere || !hasPpsHere) {
          const sc = Buffer.from([0x00, 0x00, 0x00, 0x01]);
          annexB = Buffer.concat([sc, this.sps, sc, this.pps, payload]);
          outNalus = [
            ...(hasSpsHere ? [] : [{ type: 7, data: this.sps }]),
            ...(hasPpsHere ? [] : [{ type: 8, data: this.pps }]),
            ...nalus,
          ];
        }
      }

      this.onFrame({
        annexB,
        isKey: effectiveKey,
        nalus: outNalus,
        sps: this.sps,
        pps: this.pps,
        codec: this.codec,
      });
    }
  }
}

/**
 * Stateful binary audio stream parser for scrcpy v5.0.1 (`audio=true, audio_codec=raw`, `send_stream_meta=true`, `send_frame_meta=true`).
 * Note: DesktopConnection sends the dummy byte ONLY on the first socket (video), so audio starts directly with the 4-byte codecId.
 */
class ScrcpyAudioParser {
  constructor({ expectDummyByte = false, onAudioFrame = () => {}, onDisabled = () => {}, onError = () => {} } = {}) {
    this.expectDummyByte = Boolean(expectDummyByte);
    this.onAudioFrame = typeof onAudioFrame === 'function' ? onAudioFrame : () => {};
    this.onDisabled = typeof onDisabled === 'function' ? onDisabled : () => {};
    this.onError = typeof onError === 'function' ? onError : () => {};

    this._buf = new BufferQueue();
    this._gotDummy = !this.expectDummyByte;
    this._gotCodec = false;
    this._disabled = false;
    this.codecId = 0;
  }

  push(chunk) {
    if (this._disabled || !Buffer.isBuffer(chunk) || chunk.length === 0) return;
    this._buf.push(chunk);

    if (!this._gotDummy) {
      if (this._buf.length < 1) return;
      this._buf.skip(1);
      this._gotDummy = true;
    }

    if (!this._gotCodec) {
      if (this._buf.length < 4) return;
      this.codecId = this._buf.readUInt32BE(0);
      this._buf.skip(4);
      this._gotCodec = true;
      if (this.codecId === 0 || this.codecId === 1) {
        this._disabled = true;
        this._buf.clear();
        this.onDisabled(this.codecId);
        return;
      }
    }

    while (this._buf.length >= 12) {
      const ptsAndFlags = this._buf.readBigUInt64BE(0);
      const isSession = (ptsAndFlags & PACKET_FLAG_SESSION) !== 0n;
      if (isSession) {
        this._buf.skip(12);
        continue;
      }
      const packetSize = this._buf.readUInt32BE(8);
      if (packetSize > 16 * 1024 * 1024) {
        this._disabled = true;
        this._buf.clear();
        this.onError(new Error(`scrcpy 音频包长度异常: ${packetSize}`));
        return;
      }
      if (this._buf.length < 12 + packetSize) return;

      this._buf.skip(12);
      const payload = this._buf.consume(packetSize);

      const isConfig = (ptsAndFlags & PACKET_FLAG_CONFIG) !== 0n;
      if (isConfig || payload.length === 0) continue;

      this.onAudioFrame(payload);
    }
  }
}

function getFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/**
 * High-performance scrcpy-server v5.0.1 ADB mirror & control session (supports true hardware screen-off control).
 */
class ScrcpyMirrorSession {
  constructor({
    adbManager,
    serial,
    slot = 'phone',
    deviceName = '',
    adbMaxSize = 1920,
    adbBitRate = 12000000,
    fps = 60,
    initialWidth = 1260,
    initialHeight = 2800,
    screenOff = false,
    audioOutput = 'phone',
    brand = '',
    sdkVer = null,
    newDisplay = false,
    startAppPackage = '',
    vdDestroyContent = true,
    vdSystemDecorations = false,
    displayImePolicy = 'local',
    serverPath = null,
    onFrame = () => {},
    onAudioFrame = () => {},
    onMeta = () => {},
    onLog = () => {},
    onNotice = () => {},
    onExit = () => {},
    onRequestScreenOn = null,
  }) {
    this.adbManager = adbManager;
    this.serial = serial;
    this.slot = slot;
    this.deviceName = deviceName || serial;
    this.adbMaxSize = Number(adbMaxSize) || 1920;
    this.adbBitRate = Number(adbBitRate) || 12000000;
    this.fps = Number(fps) || 60;
    this.width = Number(initialWidth) || 1260;
    this.height = Number(initialHeight) || 2800;
    this.newDisplay = newDisplay;
    this.startAppPackage = String(startAppPackage || '').trim();
    this.vdDestroyContent = Boolean(vdDestroyContent);
    this.vdSystemDecorations = Boolean(vdSystemDecorations);
    this.displayImePolicy = String(displayImePolicy || 'local');
    this.screenOff = this.newDisplay ? false : Boolean(screenOff);
    this.audioOutput = audioOutput === 'pc' ? 'pc' : 'phone';
    this.brand = String(brand || '').trim().toLowerCase();
    this.sdkVer = Number.isFinite(Number(sdkVer)) && Number(sdkVer) > 0 ? Number(sdkVer) : null;
    this._notifiedCodes = new Set();
    this._skipHighFpsCodecOptions = false;
    this._screenOffMode = this.screenOff ? 'scrcpy-power-off' : '';
    this._savedDisplayState = null;
    this._captureDisplayPromise = null;
    this._touchEventPaths = null;
    this._touchGuardDexPushed = false;
    this._touchMetaPromise = null;
    this._touchGuardProc = null;
    this._touchGuardBuf = '';
    this._physicalWakeTriggered = false;
    this._physicalWakeTimer = null;
    this.serverPath = serverPath || resolveScrcpyServerPath();

    this.onFrame = onFrame;
    this.onAudioFrame = onAudioFrame;
    this.onMeta = onMeta;
    this.onLog = onLog;
    this.onNotice = typeof onNotice === 'function' ? onNotice : () => {};
    this.onExit = onExit;
    this.onRequestScreenOn = typeof onRequestScreenOn === 'function' ? onRequestScreenOn : null;

    this.running = false;
    this._scid = '';
    this._localPort = 0;
    this._proc = null;
    this._videoSocket = null;
    this._audioSocket = null;
    this._controlSocket = null;
    this._parser = null;
    this._audioParser = null;
    this._reconfiguring = false;
    this._prevDisplayIds = new Set();
    this._virtualDisplayId = null;
    this._vdWatchTimer = null;
    this._initKfTimer = null;
    this._framesSinceLaunch = 0;
    this._clipSeq = 1n;
  }

  _connectVideoWithRetry(port, maxAttempts = 50, proc = null) {
    return new Promise((resolve, reject) => {
      let attempt = 0;
      let procExited = false;
      let procExitCode = null;
      let procFinished = false;
      let done = false;

      const onProcClose = (code) => {
        procExited = true;
        procExitCode = code;
      };
      const cleanupProc = () => {
        if (proc && !procFinished && typeof proc.removeListener === 'function') {
          procFinished = true;
          proc.removeListener('close', onProcClose);
        }
      };
      if (proc && typeof proc.once === 'function') {
        if (proc.exitCode !== null || proc.signalCode !== null) {
          procExited = true;
          procExitCode = proc.exitCode;
        } else {
          proc.once('close', onProcClose);
        }
      }

      const failFastIfProcExited = () => {
        if (procExited || (proc && (proc.exitCode !== null || proc.signalCode !== null))) {
          const code = procExitCode !== null ? procExitCode : (proc ? proc.exitCode : null);
          return new Error(`scrcpy-server 已提前退出 (code=${code})`);
        }
        return null;
      };

      const tryOnce = () => {
        if (done) return;
        if (!this.running) {
          done = true;
          cleanupProc();
          reject(new Error('scrcpy 会话已取消'));
          return;
        }
        const exitErr = failFastIfProcExited();
        if (exitErr) {
          done = true;
          cleanupProc();
          reject(exitErr);
          return;
        }
        attempt += 1;
        const sock = net.connect({ host: '127.0.0.1', port });
        let gotDummy = false;
        let settled = false;

        const retryOrFail = (err) => {
          if (settled || done) return;
          settled = true;
          sock.destroy();
          const earlyErr = failFastIfProcExited();
          if (earlyErr) {
            done = true;
            cleanupProc();
            reject(earlyErr);
            return;
          }
          if (attempt >= maxAttempts || !this.running) {
            done = true;
            cleanupProc();
            reject(err || new Error('连接 scrcpy-server 视频通道超时'));
            return;
          }
          setTimeout(tryOnce, 120);
        };

        const timer = setTimeout(() => retryOrFail(new Error('scrcpy 握手超时')), 1200);

        sock.once('data', (firstChunk) => {
          clearTimeout(timer);
          sock.pause();
          gotDummy = true;
          settled = true;
          done = true;
          cleanupProc();
          resolve({ sock, firstChunk });
        });
        sock.once('error', (err) => {
          clearTimeout(timer);
          retryOrFail(err);
        });
        sock.once('close', () => {
          clearTimeout(timer);
          if (!gotDummy) retryOrFail(new Error('scrcpy 视频通道尚未就绪'));
        });
      };
      tryOnce();
    });
  }

  _connectSocket(port, label = '通道') {
    return new Promise((resolve, reject) => {
      const sock = net.connect({ host: '127.0.0.1', port });
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error(`scrcpy ${label}连接超时`));
      }, 3000);
      sock.once('connect', () => {
        clearTimeout(timer);
        resolve(sock);
      });
      sock.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  _connectControlSocket(port) {
    return this._connectSocket(port, '控制通道');
  }

  async _launchServerAndConnect() {
    if (!this.serverPath || !fs.existsSync(this.serverPath)) {
      throw new Error('未找到 scrcpy-server.jar');
    }
    if (this.newDisplay && this.adbManager && this.serial) {
      const dispOut = await this._safeShellGet(['dumpsys', 'display']);
      this._prevDisplayIds = new Set(parseScrcpyVirtualDisplayIdsAll(dispOut));
    }
    await this.adbManager.runAdb(['-s', this.serial, 'push', this.serverPath, SCRCPY_DEVICE_JAR_PATH], 15000);
    if (!this.running) throw new Error('scrcpy 会话已取消');

    const scidNum = crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff;
    this._scid = scidNum.toString(16).padStart(8, '0');
    this._localPort = await getFreeLocalPort();
    if (!this.running) throw new Error('scrcpy 会话已取消');
    await this.adbManager.runAdb(
      ['-s', this.serial, 'forward', `tcp:${this._localPort}`, `localabstract:scrcpy_${this._scid}`],
      5000
    );
    if (!this.running) throw new Error('scrcpy 会话已取消');

    let forwardAudioToPc = this.audioOutput === 'pc';
    this._audioDisabledDuringStart = false;
    if (forwardAudioToPc && this.sdkVer && this.sdkVer < 30) {
      forwardAudioToPc = false;
      this.onLog('warn', `Android ${this.sdkVer <= 29 ? '10 及以下' : '低版本'} (SDK ${this.sdkVer}) 不支持 ADB 音频转发，已自动切换为设备端播放`);
    }
    const effectiveBitRate = computeEffectiveScrcpyBitRate(this.adbBitRate, this.fps);
    const highFpsCodecOpts = !this._skipHighFpsCodecOptions ? buildScrcpyHighFpsCodecOptions(this.fps) : '';
    const serverArgs = [
      '-s',
      this.serial,
      'shell',
      `CLASSPATH=${SCRCPY_DEVICE_JAR_PATH}`,
      'app_process',
      '/',
      'com.genymobile.scrcpy.Server',
      SCRCPY_VERSION,
      `scid=${this._scid}`,
      'log_level=info',
      'video=true',
      ...(forwardAudioToPc
        ? ['audio=true', 'audio_codec=raw', 'audio_source=output', 'audio_dup=false']
        : ['audio=false']),
      'video_codec=h264',
      `max_size=${this.adbMaxSize}`,
      `video_bit_rate=${effectiveBitRate}`,
      `max_fps=${this.fps}`,
      ...(highFpsCodecOpts ? [`video_codec_options=${highFpsCodecOpts}`] : []),
      'tunnel_forward=true',
      'control=true',
      ...(this.newDisplay
        ? [
            `new_display=${typeof this.newDisplay === 'string' ? this.newDisplay : ''}`,
            `vd_destroy_content=${this.vdDestroyContent ? 'true' : 'false'}`,
            `vd_system_decorations=${this.vdSystemDecorations ? 'true' : 'false'}`,
            `display_ime_policy=${this.displayImePolicy}`,
            'stay_awake=false',
            'power_on=false',
          ]
        : ['stay_awake=true', 'power_on=true']),
      'clipboard_autosync=false',
      'cleanup=true',
      'send_dummy_byte=true',
      'send_device_meta=false',
      'send_stream_meta=true',
      'send_frame_meta=true',
    ];

    this.onLog(
      'info',
      `启动 scrcpy v${SCRCPY_VERSION} 内核 (${this.slot}): ${this.serial} [max=${this.adbMaxSize}, ${this.fps}FPS, ${Math.round(effectiveBitRate / 1000000)}Mbps${highFpsCodecOpts ? ', high-fps-codec' : ''}]`
    );
    const stderrChunks = [];
    let stderrBytes = 0;
    const MAX_STDERR_BYTES = 8192;
    const proc = spawn(this.adbManager.adbPath, serverArgs, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this._proc = proc;

    const inspectDiag = (chunk) => {
      const text = chunk ? chunk.toString('utf8') : '';
      if (this.newDisplay && text) {
        const parsedDispId = parseScrcpyNewDisplayIdFromLog(text);
        if (parsedDispId && parsedDispId !== this._virtualDisplayId) {
          this._virtualDisplayId = parsedDispId;
          this.onLog('info', `已绑定应用子窗口虚拟屏 (${this.slot}): display=${parsedDispId}`);
        }
      }
      const diag = classifyScrcpyError(text, this.brand);
      if (diag && !this._notifiedCodes.has(diag.code)) {
        this._notifiedCodes.add(diag.code);
        this.onLog('warn', diag.message);
        this.onNotice(diag);
      }
    };
    if (proc.stdout) proc.stdout.on('data', inspectDiag);
    proc.stderr.on('data', (c) => {
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(String(c));
      stderrChunks.push(buf);
      stderrBytes += buf.length;
      while (stderrBytes > MAX_STDERR_BYTES && stderrChunks.length > 1) {
        stderrBytes -= stderrChunks.shift().length;
      }
      if (stderrBytes > MAX_STDERR_BYTES && stderrChunks.length === 1) {
        stderrChunks[0] = stderrChunks[0].subarray(stderrChunks[0].length - MAX_STDERR_BYTES);
        stderrBytes = stderrChunks[0].length;
      }
      inspectDiag(c);
    });
    proc.on('close', (code) => {
      if (this._proc !== proc || this._reconfiguring) return;
      this._proc = null;
      if (this.running) {
        const errMsg = Buffer.concat(stderrChunks).toString('utf8').trim();
        this.stop();
        this.onExit(errMsg || `scrcpy-server 已退出 (code=${code})`);
      }
    });
    proc.on('error', (err) => {
      if (this._proc !== proc || this._reconfiguring) return;
      this._proc = null;
      if (this.running) {
        this.stop();
        this.onExit(`scrcpy-server 启动失败: ${err.message}`);
      }
    });

    this._framesSinceLaunch = 0;
    if (this._initKfTimer) {
      clearTimeout(this._initKfTimer);
      this._initKfTimer = null;
    }
    const { sock: videoSocket, firstChunk } = await this._connectVideoWithRetry(this._localPort, 50, proc).catch((err) => {
      const stderrTail = Buffer.concat(stderrChunks).toString('utf8').trim().slice(-400);
      throw new Error(stderrTail ? `${err.message} (${stderrTail})` : err.message);
    });
    if (!this.running) {
      try { videoSocket.destroy(); } catch (_) {}
      throw new Error('scrcpy 会话已取消');
    }
    if (typeof videoSocket.setNoDelay === 'function') videoSocket.setNoDelay(true);
    this._videoSocket = videoSocket;
    let audioSocket = null;
    if (forwardAudioToPc) {
      audioSocket = await this._connectSocket(this._localPort, '音频通道').catch((err) => {
        const stderrTail = Buffer.concat(stderrChunks).toString('utf8').trim().slice(-400);
        throw new Error(stderrTail ? `${err.message} (${stderrTail})` : err.message);
      });
      if (!this.running) {
        try { audioSocket.destroy(); } catch (_) {}
        throw new Error('scrcpy 会话已取消');
      }
      if (typeof audioSocket.setNoDelay === 'function') audioSocket.setNoDelay(true);
      this._audioSocket = audioSocket;
      const audioParser = new ScrcpyAudioParser({
        expectDummyByte: false,
        onAudioFrame: (pcmBuf) => {
          if (!this.running || this._audioSocket !== audioSocket) return;
          this.onAudioFrame(pcmBuf);
        },
        onDisabled: (code) => {
          this._audioDisabledDuringStart = true;
          this.onLog('warn', `设备不支持 ADB 音频转发或已禁用 (code=${code})，继续仅视频投屏`);
        },
        onError: (err) => {
          this.onLog('warn', `ADB 音频解析异常 (${this.slot}): ${err.message}`);
          if (this._audioSocket === audioSocket) this._audioSocket = null;
          try { audioSocket.destroy(); } catch (_) {}
        },
      });
      this._audioParser = audioParser;
      audioSocket.on('data', (chunk) => {
        if (!this.running || this._audioSocket !== audioSocket) return;
        audioParser.push(chunk);
      });
      audioSocket.on('error', (err) => {
        if (!this.running || this._audioSocket !== audioSocket || this._reconfiguring) return;
        this.onLog('warn', `ADB 音频通道断开 (${this.slot}): ${err.message}`);
      });
      audioSocket.on('close', () => {
        if (this._audioSocket === audioSocket) this._audioSocket = null;
      });
    }
    const controlSocket = await this._connectControlSocket(this._localPort);
    if (!this.running) {
      try { controlSocket.destroy(); } catch (_) {}
      throw new Error('scrcpy 会话已取消');
    }
    if (typeof controlSocket.setNoDelay === 'function') controlSocket.setNoDelay(true);
    this._controlSocket = controlSocket;
    controlSocket.on('data', () => {});
    controlSocket.on('error', () => {});

    const parser = new ScrcpyVideoParser({
      expectDummyByte: true,
      onMeta: ({ width, height }) => {
        if (!this.running) return;
        this.width = width;
        this.height = height;
        this.onMeta({
          deviceName: this.deviceName,
          width,
          height,
          codec: parser.codec,
        });
      },
      onFrame: (frame) => {
        if (!this.running) return;
        this._framesSinceLaunch += 1;
        this.onFrame(frame);
      },
      onError: (err) => {
        if (!this.running || this._reconfiguring) return;
        this.stop();
        this.onExit(err.message);
      },
    });
    this._parser = parser;
    parser.push(firstChunk);

    videoSocket.on('data', (chunk) => {
      if (!this.running || this._videoSocket !== videoSocket) return;
      parser.push(chunk);
    });
    if (typeof videoSocket.resume === 'function') videoSocket.resume();
    videoSocket.on('close', () => {
      if (this._videoSocket !== videoSocket || this._reconfiguring) return;
      if (this.running) {
        this.stop();
        this.onExit('scrcpy 视频连接已断开');
      }
    });
    videoSocket.on('error', (err) => {
      if (this._videoSocket !== videoSocket || this._reconfiguring) return;
      if (this.running) {
        this.stop();
        this.onExit(err.message);
      }
    });

    if (this.newDisplay) {
      if (this.startAppPackage) {
        this.startApp(this.startAppPackage);
      }
      this._startVirtualDisplayWatch();
      this.onLog('info', `已启动虚拟屏应用窗口 (${this.slot}): ${this.startAppPackage || '空白虚拟屏'}`);
    } else if (this.screenOff) {
      if (!this._savedDisplayState) {
        await this._captureDisplayState();
      }
      this._writeControl(encodeScrcpySetDisplayPower(false));
      this._screenOffMode = 'scrcpy-power-off';
      await this._startTouchGuard().catch(() => {});
      this.onLog('info', `已开启硬件熄屏控制 (${this.slot}): 物理屏幕已关闭，触控与投屏保持实时响应`);
    } else {
      this._captureDisplayState().catch(() => {});
      this._prepareTouchGuardMeta().catch(() => {});
    }

    if (!this.newDisplay) {
      this._initKfTimer = setTimeout(() => {
        this._initKfTimer = null;
        if (this.running && !this._reconfiguring && this._framesSinceLaunch === 0) {
          this.requestKeyFrame();
        }
      }, 2500);
      if (typeof this._initKfTimer.unref === 'function') this._initKfTimer.unref();
    }
  }

  async _safeShellGet(args, timeoutMs = 3000) {
    if (!this.adbManager || !this.serial) return '';
    try {
      const res = await this.adbManager.runAdb(['-s', this.serial, 'shell', ...args], timeoutMs);
      return String(res?.stdout || '').trim();
    } catch (_) {
      return '';
    }
  }

  async _captureDisplayState() {
    if (!this.adbManager || !this.serial) return null;
    if (this._captureDisplayPromise) {
      return this._captureDisplayPromise;
    }
    const p = (async () => {
      const [floatRaw, sysBriRaw, sysModeRaw] = await Promise.all([
        this._safeShellGet(['cmd', 'display', 'get-brightness']),
        this._safeShellGet(['settings', 'get', 'system', 'screen_brightness']),
        this._safeShellGet(['settings', 'get', 'system', 'screen_brightness_mode']),
      ]);
      const floatVal = Number.parseFloat(floatRaw);
      const sysVal = Number.parseInt(sysBriRaw, 10);
      const state = {
        floatBrightness: Number.isFinite(floatVal) && floatVal > 0.001 && floatVal <= 1 ? floatVal : null,
        sysBrightness: Number.isFinite(sysVal) && sysVal > 0 ? sysVal : null,
        sysMode: sysModeRaw === '0' || sysModeRaw === '1' ? sysModeRaw : null,
      };
      this._savedDisplayState = state;
      return state;
    })();
    this._captureDisplayPromise = p;
    try {
      return await p;
    } finally {
      if (this._captureDisplayPromise === p) {
        this._captureDisplayPromise = null;
      }
    }
  }

  async _prepareTouchGuardMeta() {
    if (!this.adbManager || !this.adbManager.adbPath || !this.serial) return;
    if (this._touchMetaPromise) {
      return this._touchMetaPromise;
    }
    const p = (async () => {
      const tasks = [];
      if (!this._touchEventPaths) {
        tasks.push(
          this._safeShellGet(['dumpsys', 'input']).then((out) => {
            this._touchEventPaths = parseTouchscreenEventPaths(out);
          })
        );
      }
      if (!this._touchGuardDexPushed) {
        tasks.push(
          (async () => {
            const tmpPath = path.join(
              os.tmpdir(),
              `vivo-touch-guard-${process.pid}-${crypto.randomBytes(4).toString('hex')}.dex`
            );
            try {
              fs.writeFileSync(tmpPath, buildEvdevGrabDex());
              await this.adbManager.runAdb(['-s', this.serial, 'push', tmpPath, TOUCH_GUARD_DEVICE_DEX_PATH], 5000);
              this._touchGuardDexPushed = true;
            } catch (err) {
              this.onLog('warn', `推送熄屏触控锁组件失败 (${this.slot}): ${err.message}`);
            } finally {
              try {
                fs.rmSync(tmpPath, { force: true });
              } catch (_) {}
            }
          })()
        );
      }
      if (tasks.length > 0) {
        await Promise.all(tasks);
      }
    })();
    this._touchMetaPromise = p;
    try {
      await p;
    } finally {
      if (this._touchMetaPromise === p) {
        this._touchMetaPromise = null;
      }
    }
  }

  _handleTouchGuardLine(line) {
    if (!this.running || !this.screenOff || this._physicalWakeTriggered) return;
    if (!isPhysicalPowerKeyDownLine(line)) return;
    this._physicalWakeTriggered = true;
    this.onLog('info', `检测到设备实体电源键按下 (${this.slot})，正在恢复亮屏与触控...`);
    if (this._physicalWakeTimer) {
      clearTimeout(this._physicalWakeTimer);
    }
    this._physicalWakeTimer = setTimeout(() => {
      this._physicalWakeTimer = null;
      this._triggerPhysicalPowerWake();
    }, 150);
    if (typeof this._physicalWakeTimer.unref === 'function') {
      this._physicalWakeTimer.unref();
    }
  }

  _triggerPhysicalPowerWake() {
    if (!this.running || !this.screenOff) return;
    if (this.onRequestScreenOn) {
      this.onRequestScreenOn();
    } else {
      this.setScreenOff(false).catch((err) => {
        this.onLog('warn', `实体电源键唤醒失败 (${this.slot}): ${err.message}`);
      });
    }
  }

  async _startTouchGuard() {
    if (!this.adbManager || !this.adbManager.adbPath || !this.serial) return;
    await this._stopTouchGuard({ waitMs: 250 });
    if (!this.running || !this.screenOff) return;

    if (!this._touchEventPaths || !this._touchGuardDexPushed) {
      const metaPromise = this._touchMetaPromise || this._prepareTouchGuardMeta();
      await Promise.race([
        metaPromise.catch(() => {}),
        new Promise((r) => setTimeout(r, 800)),
      ]);
    }
    if (!this.running || !this.screenOff) return;

    const eventPaths = this._touchGuardDexPushed && Array.isArray(this._touchEventPaths) ? this._touchEventPaths : [];
    const script = buildTouchGuardShellScript({ eventPaths });
    const proc = spawn(this.adbManager.adbPath, ['-s', this.serial, 'shell', script], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    this._touchGuardProc = proc;
    this._touchGuardBuf = '';
    this._physicalWakeTriggered = false;

    proc.stdout.on('data', (chunk) => {
      if (this._touchGuardProc !== proc) return;
      this._touchGuardBuf += chunk.toString('utf8');
      const parts = this._touchGuardBuf.split(/\r?\n/);
      this._touchGuardBuf = parts.pop() || '';
      for (const line of parts) {
        this._handleTouchGuardLine(line);
      }
    });
    proc.on('error', () => {
      if (this._touchGuardProc === proc) this._touchGuardProc = null;
    });
    proc.on('close', () => {
      if (this._touchGuardProc === proc) this._touchGuardProc = null;
    });
  }

  async _stopTouchGuard({ waitMs = 450 } = {}) {
    if (this._physicalWakeTimer) {
      clearTimeout(this._physicalWakeTimer);
      this._physicalWakeTimer = null;
    }
    const proc = this._touchGuardProc;
    this._touchGuardProc = null;
    this._touchGuardBuf = '';
    this._physicalWakeTriggered = false;
    if (!proc) return;

    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          if (!proc.killed) proc.kill();
        } catch (_) {}
        done();
      }, waitMs);
      if (typeof timer.unref === 'function') timer.unref();
      if (typeof proc.once === 'function') {
        proc.once('close', done);
      }
      try {
        if (proc.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
          proc.stdin.write('w\n');
          proc.stdin.end();
        } else if (!proc.killed && typeof proc.kill === 'function') {
          proc.kill();
          done();
        } else {
          done();
        }
      } catch (_) {
        try {
          if (!proc.killed && typeof proc.kill === 'function') proc.kill();
        } catch (_) {}
        done();
      }
    });
  }

  async _ensurePhysicalDisplayWake(savedState) {
    if (!this.adbManager || !this.serial) return;

    await this.adbManager.runAdb(['-s', this.serial, 'shell', 'cmd', 'display', 'power-off', '0'], 2500).catch(() => {});
    await new Promise((r) => setTimeout(r, 80));
    await this.adbManager.runAdb(['-s', this.serial, 'shell', 'cmd', 'display', 'power-reset', '0'], 2500).catch(() => {});
    await this.adbManager.runAdb(['-s', this.serial, 'shell', 'input', 'keyevent', '224'], 2500).catch(() => {});

    if (savedState && savedState.floatBrightness != null) {
      await this.adbManager
        .runAdb(['-s', this.serial, 'shell', 'cmd', 'display', 'set-brightness', String(savedState.floatBrightness)], 2500)
        .catch(() => {});
    } else if (savedState && savedState.sysBrightness != null) {
      await this.adbManager
        .runAdb(['-s', this.serial, 'shell', 'settings', 'put', 'system', 'screen_brightness', String(savedState.sysBrightness)], 2500)
        .catch(() => {});
    }
    if (savedState && savedState.sysMode != null) {
      await this.adbManager
        .runAdb(['-s', this.serial, 'shell', 'settings', 'put', 'system', 'screen_brightness_mode', savedState.sysMode], 2500)
        .catch(() => {});
    }
    this.onLog('info', `已执行物理屏幕唤醒恢复 (${this.slot})`);
  }

  _writeControl(buf) {
    if (!this._controlSocket || this._controlSocket.destroyed || !this._controlSocket.writable) {
      return false;
    }
    try {
      this._controlSocket.write(buf);
      return true;
    } catch (_) {
      return false;
    }
  }

  async _launchWithCodecFallback() {
    try {
      await this._launchServerAndConnect();
    } catch (err) {
      if (this.running && this.fps > 60 && !this._skipHighFpsCodecOptions) {
        this.onLog(
          'warn',
          `设备编码器不支持 high-fps video_codec_options (${err.message})，自动降级为仅 max_fps=${this.fps} 重试...`
        );
        this._skipHighFpsCodecOptions = true;
        await this._teardownTransportAndWait({ waitExitMs: 500, settleMs: 200 });
        if (!this.running) throw err;
        await this._launchServerAndConnect();
        return;
      }
      throw err;
    }
  }

  async start() {
    this.running = true;
    try {
      await this._launchWithCodecFallback();
    } catch (err) {
      this._teardownTransport();
      this.running = false;
      throw err;
    }
  }

  async setScreenOff(enabled) {
    const next = Boolean(enabled);
    if (next) {
      if (!this._savedDisplayState) {
        if (this._captureDisplayPromise) {
          await Promise.race([
            this._captureDisplayPromise.catch(() => {}),
            new Promise((r) => setTimeout(r, 250)),
          ]);
        } else {
          await this._captureDisplayState();
        }
      }
      if (!this._writeControl(encodeScrcpySetDisplayPower(false))) {
        throw new Error('scrcpy 控制通道未就绪');
      }
      this.screenOff = true;
      this._screenOffMode = 'scrcpy-power-off';
      await this._startTouchGuard().catch(() => {});
    } else {
      await this._stopTouchGuard().catch(() => {});
      if (!this._writeControl(encodeScrcpySetDisplayPower(true))) {
        throw new Error('scrcpy 控制通道未就绪');
      }
      this.screenOff = false;
      this._screenOffMode = '';
      const saved = this._savedDisplayState;
      this._savedDisplayState = null;
      await this._ensurePhysicalDisplayWake(saved);
      if (this.running && !this.screenOff) {
        this._captureDisplayState().catch(() => {});
      }
    }
    this.onLog(
      'info',
      next
        ? `已开启硬件熄屏控制 (${this.slot}): 物理屏幕已关闭，触控与投屏保持实时响应`
        : `已恢复设备物理屏幕亮屏 (${this.slot})`
    );
    return { screenOff: this.screenOff, mode: this._screenOffMode };
  }

  async refreshOrientation() {
    if (!this.running) return;
    this._writeControl(Buffer.from([17])); // TYPE_RESET_VIDEO
  }

  requestKeyFrame() {
    if (!this.running) return false;
    return this._writeControl(Buffer.from([17])); // TYPE_RESET_VIDEO
  }

  async _teardownTransportAndWait({ waitExitMs = 600, settleMs = 260 } = {}) {
    const proc = this._proc;
    this._teardownTransport();
    if (proc && typeof proc.once === 'function' && proc.exitCode === null && proc.signalCode === null) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, waitExitMs);
        if (typeof timer.unref === 'function') timer.unref();
        proc.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    if (settleMs > 0) {
      await new Promise((r) => setTimeout(r, settleMs));
    }
  }

  async reconfigure({ adbMaxSize, adbBitRate, fps, audioOutput } = {}) {
    if (adbMaxSize) this.adbMaxSize = Number(adbMaxSize);
    if (adbBitRate) this.adbBitRate = Number(adbBitRate);
    if (fps) this.fps = Number(fps);
    if (audioOutput !== undefined) this.audioOutput = audioOutput === 'pc' ? 'pc' : 'phone';
    this._skipHighFpsCodecOptions = false;
    if (!this.running) return;
    this._reconfiguring = true;
    await this._teardownTransportAndWait({ waitExitMs: 600, settleMs: 260 });
    if (!this.running) {
      this._reconfiguring = false;
      return;
    }
    try {
      await this._launchWithCodecFallback();
      if (
        this.running &&
        this.audioOutput === 'pc' &&
        (!this.sdkVer || this.sdkVer >= 30) &&
        this._audioDisabledDuringStart
      ) {
        this.onLog('info', `检测到切换参数后音频通道被旧进程占用，正在重试恢复电脑音频 (${this.slot})...`);
        await this._teardownTransportAndWait({ waitExitMs: 600, settleMs: 450 });
        if (this.running) {
          await this._launchWithCodecFallback();
        }
      }
    } finally {
      this._reconfiguring = false;
      if (!this.running) {
        this._teardownTransport();
      }
    }
  }

  sendControl(cmd) {
    if (!cmd || typeof cmd !== 'object' || !this.running) return false;
    const screenW = Math.max(1, Number(cmd.screen_width || this.width) || 1260);
    const screenH = Math.max(1, Number(cmd.screen_height || this.height) || 2800);

    if (cmd.type === 'mouse') {
      const action = Number(cmd.action) || 0;
      return this._writeControl(
        encodeScrcpyTouch({
          action,
          pointerId: -2n,
          x: cmd.point_x,
          y: cmd.point_y,
          screenW,
          screenH,
          pressure: action === 1 ? 0 : 0xffff,
          actionButton: 0,
          buttons: 0,
        })
      );
    }

    if (cmd.type === 'scroll') {
      return this._writeControl(
        encodeScrcpyScroll({
          x: cmd.point_x,
          y: cmd.point_y,
          screenW,
          screenH,
          hscroll: cmd.hscroll || 0,
          vscroll: cmd.vscroll || 0,
          buttons: 0,
        })
      );
    }

    if (cmd.type === 'keycode') {
      const action = Number(cmd.action) || 0;
      const keycode = Number(cmd.keycode) || 0;
      if (keycode === 26) {
        if (action === 0) {
          this.setScreenOff(!this.screenOff).catch((err) => {
            this.onLog('warn', `切换硬件熄屏失败 (${this.slot}): ${err.message}`);
          });
        }
        return true;
      }
      return this._writeControl(
        encodeScrcpyKeycode({
          action,
          keycode,
          repeat: 0,
          metastate: Number(cmd.metastate) || 0,
        })
      );
    }

    if (cmd.type === 'text') {
      if (!cmd.text) return false;
      const textStr = String(cmd.text);
      // scrcpy TYPE_INJECT_TEXT only handles single ASCII characters reliably;
      // use TYPE_SET_CLIPBOARD + paste for non-ASCII (Chinese/punctuation/emoji) and multi-char IME/paste strings.
      if (/[^\x00-\x7f]/.test(textStr) || textStr.length > 1) {
        const { encodeScrcpySetClipboard } = require('./adb-clipboard');
        this._clipSeq += 1n;
        return this._writeControl(encodeScrcpySetClipboard(textStr, { sequence: this._clipSeq, paste: true }));
      }
      return this._writeControl(encodeScrcpyText(textStr));
    }

    return false;
  }

  startApp(packageName) {
    const buf = encodeScrcpyStartApp(packageName);
    if (!buf) return false;
    return this._writeControl(buf);
  }

  async takePhoneScreenshot() {
    if (!this.adbManager || !this.serial) {
      throw new Error('ADB 设备未就绪');
    }
    await this.adbManager.runAdb(['-s', this.serial, 'shell', 'input', 'keyevent', '120'], 5000);
    this.onLog('info', `已触发手机原生截屏 (${this.slot}): keyevent 120`);
    return { ok: true };
  }

  _stopVirtualDisplayWatch() {
    if (this._vdWatchTimer) {
      clearTimeout(this._vdWatchTimer);
      clearInterval(this._vdWatchTimer);
      this._vdWatchTimer = null;
    }
  }

  _startVirtualDisplayWatch() {
    this._stopVirtualDisplayWatch();
    if (!this.newDisplay || !this.adbManager || !this.serial) return;
    let seenActivity = false;
    let loggedResolvedId = false;
    let emptyCount = 0;
    let checking = false;

    const poll = async () => {
      if (!this.running || checking) return;
      checking = true;
      try {
        if (!this._virtualDisplayId) {
          const dispOut = await this._safeShellGet(['dumpsys', 'display'], 4000);
          this._virtualDisplayId = parseScrcpyVirtualDisplayId(dispOut, this._prevDisplayIds);
          if (!this._virtualDisplayId) {
            const winOut = await this._safeShellGet(['dumpsys', 'window', 'displays'], 4000);
            const winIds = parseScrcpyVirtualDisplayIdsAll(winOut);
            for (let i = winIds.length - 1; i >= 0; i -= 1) {
              if (!this._prevDisplayIds.has(winIds[i])) {
                this._virtualDisplayId = winIds[i];
                break;
              }
            }
          }
          if (!this._virtualDisplayId) return;
        }
        if (!loggedResolvedId) {
          loggedResolvedId = true;
          this.onLog('info', `正在监听应用虚拟屏状态 (${this.slot}): display=${this._virtualDisplayId}`);
        }
        const actOut = await this._safeShellGet(['dumpsys', 'activity', 'activities'], 4000);
        if (!actOut) return;
        const hasAct = hasActiveTaskOnDisplay(actOut, this._virtualDisplayId);
        const hasVisWin = hasVisibleWindowOnDisplay(actOut, this._virtualDisplayId);
        const active = hasAct && hasVisWin !== false;
        if (active) {
          if (!seenActivity) {
            seenActivity = true;
            this.onLog('info', `已确认应用子窗口前台活跃 (${this.slot}, display=${this._virtualDisplayId})`);
          }
          emptyCount = 0;
        } else if (seenActivity) {
          emptyCount += 1;
          if (emptyCount >= 2 && this.running) {
            this.onLog('info', `检测到应用子窗口已退出 (${this.slot}, display=${this._virtualDisplayId})，自动关闭窗口`);
            this.stop();
            this.onExit('app-closed');
          }
        }
      } catch (_) {
        // ignore transient adb polling error
      } finally {
        checking = false;
      }
    };

    const initialTimer = setTimeout(() => {
      if (!this.running) return;
      poll();
      this._vdWatchTimer = setInterval(poll, 1000);
      if (typeof this._vdWatchTimer.unref === 'function') this._vdWatchTimer.unref();
    }, 1200);
    if (typeof initialTimer.unref === 'function') initialTimer.unref();
    this._vdWatchTimer = initialTimer;
  }

  _teardownTransport() {
    if (this._initKfTimer) {
      clearTimeout(this._initKfTimer);
      this._initKfTimer = null;
    }
    this._stopVirtualDisplayWatch();
    this._stopTouchGuard({ waitMs: 250 }).catch(() => {});
    if (this.screenOff && !this._reconfiguring) {
      if (this._controlSocket && !this._controlSocket.destroyed && this._controlSocket.writable) {
        try {
          this._controlSocket.write(encodeScrcpySetDisplayPower(true));
        } catch (_) {
          // ignore
        }
      }
      const saved = this._savedDisplayState;
      this._savedDisplayState = null;
      this._ensurePhysicalDisplayWake(saved).catch(() => {});
    }
    if (this._videoSocket) {
      try {
        this._videoSocket.destroy();
      } catch (_) {}
      this._videoSocket = null;
    }
    if (this._audioSocket) {
      try {
        this._audioSocket.destroy();
      } catch (_) {}
      this._audioSocket = null;
    }
    this._audioParser = null;
    if (this._controlSocket) {
      try {
        this._controlSocket.destroy();
      } catch (_) {}
      this._controlSocket = null;
    }
    const proc = this._proc;
    this._proc = null;
    if (proc && !proc.killed) {
      try {
        proc.kill();
      } catch (_) {}
    }
    if (this._localPort && this.adbManager && this.serial) {
      const portToRemove = this._localPort;
      this._localPort = 0;
      this.adbManager.runAdb(['-s', this.serial, 'forward', '--remove', `tcp:${portToRemove}`], 2500).catch(() => {});
    }
  }

  stop() {
    if (!this.running && !this._proc && !this._videoSocket) return;
    this.running = false;
    this._teardownTransport();
    this.screenOff = false;
    this._screenOffMode = '';
  }
}

module.exports = {
  SCRCPY_VERSION,
  resolveScrcpyServerPath,
  computeEffectiveScrcpyBitRate,
  buildScrcpyHighFpsCodecOptions,
  classifyScrcpyError,
  encodeScrcpyKeycode,
  encodeScrcpyText,
  encodeScrcpyTouch,
  encodeScrcpyScroll,
  encodeScrcpySetDisplayPower,
  encodeScrcpyStartApp,
  parseScrcpyAppList,
  parseAdbForegroundPackage,
  parseScrcpyNewDisplayIdFromLog,
  parseScrcpyVirtualDisplayId,
  hasActiveTaskOnDisplay,
  hasVisibleWindowOnDisplay,
  listScrcpyApps,
  getAdbForegroundApp,
  ScrcpyVideoParser,
  ScrcpyAudioParser,
  ScrcpyMirrorSession,
};
