'use strict';

const EventEmitter = require('events');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { SimpleWebSocket } = require('./ws-client');

// PC -> Phone action IDs (ControlEvent.HANDOFF_PC_ACTION_*)
const HANDOFF_PC_ACTION = {
  REJECT: 1,
  ACCEPT: 2,
  DISCOUNT: 3, // hangup / disconnect
  MUTE: 4,
  SWITCH_STATE: 5, // switch audio back to phone
  PING: 6,
  CHECK_CALL_STATE: 7,
};

// Phone -> PC event IDs (TelecomConstant)
const TELECOM_EVENT = {
  MUTE: 1,
  HOLDING_TALKING: 2,
  OTHER_ANSWER: 3,
  FORWARD_VIDEO: 4,
  TWO_CALL_RINGING: 5,
  START_RECORDING: 6,
  CALL_CONNECT_TIME: 12,
  CALL_STATE: 14,
  CHANGE_TO_PHONE: 19,
  MIC_SERVICE_STATE: 24,
  CHECK_CALL_STATE: 27,
  NUMBER_MARK_TYPE_STATE: 29,
};

// Android android.telecom.Call.STATE_*
const CALL_STATE = {
  NEW: 0,
  DIALING: 1,
  RINGING: 2,
  HOLDING: 3,
  ACTIVE: 4,
  DISCONNECTED: 7,
  CONNECTING: 9,
  DISCONNECTING: 10,
};

const VALID_APP_FILTER_MODES = new Set(['off', 'blacklist', 'whitelist']);

const DEFAULT_RELAY_CONFIG = {
  phoneCall: true,
  verifyCode: true,
  verifyCodeAutoCopy: true,
  notify: true,
  picture: true,
  suppressNotifyWhileMirroring: true,
  appFilterMode: 'blacklist',
  appFilterList: [],
  keywordMuteList: [],
  dndEnabled: false,
  dndScheduleEnabled: false,
  dndStart: '23:00',
  dndEnd: '08:00',
  dndAllowCalls: true,
  dndAllowVerifyCode: true,
  deviceEnabled: {},
};

const VERIFY_CODE_VAULT_TTL_MS = 24 * 60 * 60 * 1000;

function normalizeKeywordMuteList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const item = String(raw || '').trim();
    if (!item) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item.slice(0, 40));
    if (out.length >= 50) break;
  }
  return out;
}

function normalizeTimeHHMM(val, fallback = '23:00') {
  const s = String(val || '').trim();
  const m = s.match(/^(\d{1,2}):(\d{1,2})$/);
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return fallback;
  }
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function normalizeAppFilterList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const item = String(raw || '').trim();
    if (!item) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= 100) break;
  }
  return out;
}

function _parseHHMMToMinutes(val) {
  const norm = normalizeTimeHHMM(val, '');
  if (!norm) return -1;
  const [h, m] = norm.split(':').map(Number);
  return h * 60 + m;
}

function isWithinDndSchedule(startHHMM, endHHMM, nowDate = new Date()) {
  const start = _parseHHMMToMinutes(startHHMM);
  const end = _parseHHMMToMinutes(endHHMM);
  if (start < 0 || end < 0) return false;
  if (start === end) return true;
  const d = nowDate instanceof Date ? nowDate : new Date(nowDate);
  const cur = d.getHours() * 60 + d.getMinutes();
  if (start < end) {
    return cur >= start && cur < end;
  }
  return cur >= start || cur < end;
}

function isDndActiveNow(config = {}, nowDate = new Date()) {
  if (!config || !config.dndEnabled) return false;
  if (!config.dndScheduleEnabled) return true;
  return isWithinDndSchedule(config.dndStart || '23:00', config.dndEnd || '08:00', nowDate);
}

function matchesAppFilterRule(rule, { packageName = '', appName = '' } = {}) {
  const r = String(rule || '').trim().toLowerCase();
  if (!r) return false;
  const pkg = String(packageName || '').trim().toLowerCase();
  const app = String(appName || '').trim().toLowerCase();
  if (r.includes('.')) {
    return Boolean(pkg && (pkg === r || pkg.startsWith(`${r}.`)));
  }
  return Boolean((app && (app === r || app.includes(r))) || (pkg && pkg.includes(r)));
}

function evaluateRelaySuppression(config = {}, { type = '', packageName = '', appName = '', title = '', content = '', nowDate = new Date() } = {}) {
  const cfg = { ...DEFAULT_RELAY_CONFIG, ...(config || {}) };
  if (isDndActiveNow(cfg, nowDate)) {
    const allowCall = type === 'call' && cfg.dndAllowCalls !== false;
    const allowVerify = type === 'verify-code' && cfg.dndAllowVerifyCode !== false;
    if (!allowCall && !allowVerify) {
      return { suppressed: true, reason: 'dnd', detail: '当前处于勿扰模式，已拦截接力弹窗' };
    }
  }
  if (type === 'notification') {
    const mode = VALID_APP_FILTER_MODES.has(cfg.appFilterMode) ? cfg.appFilterMode : 'blacklist';
    const list = normalizeAppFilterList(cfg.appFilterList);
    if (mode === 'blacklist' && list.length > 0) {
      if (list.some((rule) => matchesAppFilterRule(rule, { packageName, appName }))) {
        return {
          suppressed: true,
          reason: 'app-filter-blacklist',
          detail: `应用「${appName || packageName}」在黑名单中，已过滤`,
        };
      }
    } else if (mode === 'whitelist') {
      if (list.length === 0) {
        return {
          suppressed: true,
          reason: 'app-filter-whitelist',
          detail: '白名单为空，已拦截非白名单应用通知',
        };
      }
      if (!list.some((rule) => matchesAppFilterRule(rule, { packageName, appName }))) {
        return {
          suppressed: true,
          reason: 'app-filter-whitelist',
          detail: `应用「${appName || packageName}」不在白名单中，已过滤`,
        };
      }
    }
    const muteWords = normalizeKeywordMuteList(cfg.keywordMuteList);
    if (muteWords.length > 0) {
      const hay = `${appName || ''} ${title || ''} ${content || ''}`.toLowerCase();
      const matchedWord = muteWords.find((w) => hay.includes(w.toLowerCase()));
      if (matchedWord) {
        return {
          suppressed: true,
          reason: 'keyword-mute',
          detail: `命中屏蔽关键词「${matchedWord}」，已静默过滤`,
        };
      }
    }
  }
  return { suppressed: false, reason: '', detail: '' };
}

function callStateLabel(state) {
  switch (Number(state)) {
    case CALL_STATE.RINGING:
      return '来电响铃中';
    case CALL_STATE.DIALING:
    case CALL_STATE.CONNECTING:
      return '正在拨号';
    case CALL_STATE.ACTIVE:
      return '通话中';
    case CALL_STATE.HOLDING:
      return '通话保持';
    case CALL_STATE.DISCONNECTING:
      return '正在挂断';
    case CALL_STATE.DISCONNECTED:
      return '已挂断';
    default:
      return '通话状态更新';
  }
}

function isTlsFallbackError(err) {
  if (!err) return false;
  const msg = `${err.code || ''} ${err.message || ''}`;
  return /WRONG_VERSION_NUMBER|EPROTO|ECONNRESET|ERR_SSL|SSL|TLS|socket hang up|packet length too long/i.test(msg);
}

/**
 * Build exact official PC_CONFIG payload expected by Android pcsuite.apk.
 * Note official spelling: `brower`, `note_relay`, `phoneCall`, `verifyCode`, `notifyOn`, `clipboard_switch`.
 */
function buildPcConfigPayload(config = {}, { clipboardEnabled = true } = {}) {
  const cfg = { ...DEFAULT_RELAY_CONFIG, ...config };
  const notifyOn = Boolean(cfg.notify || cfg.verifyCode || cfg.picture || cfg.phoneCall);
  return {
    update_place: 'all',
    call: false,
    notify: Boolean(cfg.notify),
    brower: false,
    picture: Boolean(cfg.picture),
    note_relay: true,
    phoneCall: Boolean(cfg.phoneCall),
    verifyCode: Boolean(cfg.verifyCode),
    notifyOn,
    clipboard_switch: Boolean(clipboardEnabled),
  };
}

/**
 * Extract ADTS AAC frame bytes from an incoming `/telephone_handoff/output` binary payload.
 * Strips optional `"FRAME:"` prefix (and any timestamp/metadata header) by locating ADTS syncword `0xFF 0xF0..0xF9`.
 * @param {Buffer} buf
 * @returns {Buffer|null}
 */
function extractAdtsPayload(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 7) return null;

  let start = 0;
  if (buf.length >= 6 && buf.subarray(0, 6).toString('latin1') === 'FRAME:') {
    start = 6;
  }

  const isAdtsHeader = (b, idx) => {
    if (idx < 0 || idx + 6 >= b.length) return false;
    if (b[idx] !== 0xff || (b[idx + 1] & 0xf6) !== 0xf0) return false;
    const frameLen = ((b[idx + 3] & 0x03) << 11) | (b[idx + 4] << 3) | ((b[idx + 5] & 0xe0) >> 5);
    return frameLen >= 7 && idx + frameLen <= b.length;
  };

  if (isAdtsHeader(buf, start)) {
    return buf.subarray(start);
  }
  const limit = Math.min(buf.length - 7, start + 32);
  for (let i = start; i <= limit; i++) {
    if (isAdtsHeader(buf, i)) {
      return buf.subarray(i);
    }
  }
  if (start > 0 && buf.length > start + 7) {
    return buf.subarray(start);
  }
  return buf;
}

function buildWsServerFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf || ''), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 65535) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function makeUniqueFilePath(dir, fileName) {
  let cleanName = path.basename(String(fileName || `image_${Date.now()}.jpg`)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  if (!cleanName || cleanName === '.' || cleanName === '..') {
    cleanName = `image_${Date.now()}.jpg`;
  }
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i.test(cleanName)) {
    cleanName = `_${cleanName}`;
  }
  const ext = path.extname(cleanName);
  const stem = ext ? cleanName.slice(0, -ext.length) : cleanName;
  let candidate = path.join(dir, cleanName);
  let idx = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem} (${idx})${ext}`);
    idx += 1;
  }
  return candidate;
}

function inferPictureKind(filePath, typeVal) {
  const lower = String(filePath || '').toLowerCase();
  const t = Number(typeVal);
  if (t === 2) return { kind: 'long-screenshot', label: '手机长截图' };
  if (/screenshot|截屏|\/screen\//i.test(lower) || t === 1) {
    return { kind: 'screenshot', label: '手机截屏' };
  }
  return { kind: 'photo', label: '手机拍照' };
}

function isLikelyImageBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  if (buf[0] === 0xff && buf[1] === 0xd8) return true; // JPEG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true; // PNG
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return true; // WebP
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return true; // GIF
  if (buf[0] === 0x42 && buf[1] === 0x4d) return true; // BMP
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') return true; // HEIC / AVIF
  return false;
}

function buildSyntheticPngDataUrl(labelText) {
  // Small valid 1x1 PNG placeholder used only when generating synthetic UI test previews without a device
  return 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAD0lEQVR42mP8z8DwHwMDAwMjAAj8Av9eO2oPAAAAAElFTkSuQmCC';
}

class TaskRelayManager extends EventEmitter {
  constructor({
    connectors = {},
    adbManager = null,
    clipboardSync = null,
    writeText = () => false,
    writeImage = () => false,
    configPath = '',
    isDeviceMirroringOrExt = () => false,
    getReceiveDir = () => process.cwd(),
    pictureThumbDelayMs = 400,
    onLog = () => {},
  } = {}) {
    super();
    this.connectors = connectors || {};
    this.adbManager = adbManager || null;
    this.clipboardSync = clipboardSync || null;
    this.writeText = typeof writeText === 'function' ? writeText : () => false;
    this.writeImage = typeof writeImage === 'function' ? writeImage : () => false;
    this.configPath = configPath || '';
    this.isDeviceMirroringOrExt = typeof isDeviceMirroringOrExt === 'function' ? isDeviceMirroringOrExt : () => false;
    this.getReceiveDir = typeof getReceiveDir === 'function' ? getReceiveDir : () => process.cwd();
    this.pictureThumbDelayMs = Math.max(0, Number(pictureThumbDelayMs) || 0);
    this.onLog = typeof onLog === 'function' ? onLog : () => {};

    this.config = this._loadConfig();
    this.history = [];
    this.verifyCodeVault = [];
    this.activeCalls = new Map(); // slot -> call object
    this._callControls = new Map(); // slot -> { ws, heartbeatTimer, conn }
    this._callAudioBridges = new Map(); // slot -> Set<{ clientSocket, outputWs, inputWs }>
    this._connectConfigTimers = new Map(); // slot -> timeout
    this._iconCache = new Map(); // packageName -> { buffer, contentType, updatedAt }
    this._pictures = new Map(); // id -> { id, slot, conn, path, fileName, kind, kindLabel, width, height, size, isLivePhoto, thumbBuffer, thumbContentType, savedPath, isTest, testBuffer }
    this._notifications = new Map(); // id -> { id, slot, pendingIntentId, appName, packageName, title, content }
    this._recentPicKeys = new Map(); // `${slot}:${path}` -> ts
    this._recentNotifMerges = new Map(); // mergeKey -> { id, ts }
    this._recentSmsMerges = new Map(); // smsCode -> { id, ts }
    this._seenApps = new Map(); // key -> { packageName, appName, lastSeenAt }
    this.lastVerifiedCode = '';
    this.lastVerifiedSign = '';
    this.lastVerifiedAt = 0;
  }

  _loadConfig() {
    const base = {
      ...DEFAULT_RELAY_CONFIG,
      appFilterList: [],
      keywordMuteList: [],
      deviceEnabled: {},
    };
    if (!this.configPath) return base;
    try {
      if (fs.existsSync(this.configPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          for (const k of ['phoneCall', 'verifyCode', 'verifyCodeAutoCopy', 'notify', 'picture', 'suppressNotifyWhileMirroring', 'dndEnabled', 'dndScheduleEnabled', 'dndAllowCalls', 'dndAllowVerifyCode']) {
            if (typeof parsed[k] === 'boolean') base[k] = parsed[k];
          }
          if (typeof parsed.appFilterMode === 'string' && VALID_APP_FILTER_MODES.has(parsed.appFilterMode)) {
            base.appFilterMode = parsed.appFilterMode;
          }
          if (Array.isArray(parsed.appFilterList)) {
            base.appFilterList = normalizeAppFilterList(parsed.appFilterList);
          }
          if (Array.isArray(parsed.keywordMuteList)) {
            base.keywordMuteList = normalizeKeywordMuteList(parsed.keywordMuteList);
          }
          if (parsed.dndStart !== undefined) {
            base.dndStart = normalizeTimeHHMM(parsed.dndStart, DEFAULT_RELAY_CONFIG.dndStart);
          }
          if (parsed.dndEnd !== undefined) {
            base.dndEnd = normalizeTimeHHMM(parsed.dndEnd, DEFAULT_RELAY_CONFIG.dndEnd);
          }
          if (parsed.deviceEnabled && typeof parsed.deviceEnabled === 'object') {
            for (const [slot, val] of Object.entries(parsed.deviceEnabled)) {
              base.deviceEnabled[String(slot)] = Boolean(val);
            }
          }
        }
      }
    } catch (_) {
      // ignore malformed config file and fall back to defaults
    }
    return base;
  }

  _saveConfig() {
    if (!this.configPath) return;
    try {
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf8');
    } catch (err) {
      this.onLog('warn', `保存任务接力配置失败: ${err.message}`);
    }
  }

  _deviceName(slot, conn) {
    return (conn && conn.deviceInfo && conn.deviceInfo.mobileDeviceName) || (String(slot).startsWith('pad') ? '平板' : '手机');
  }

  _getConnector(slot) {
    if (slot && this.connectors[slot]) return this.connectors[slot];
    return Object.values(this.connectors).find((c) => c && c.status === 'connected') || null;
  }

  _getActiveVerifyCodes(nowMs = Date.now()) {
    const cutoff = nowMs - VERIFY_CODE_VAULT_TTL_MS;
    this.verifyCodeVault = (Array.isArray(this.verifyCodeVault) ? this.verifyCodeVault : [])
      .filter((item) => item && new Date(item.time).getTime() >= cutoff)
      .slice(0, 50);
    return this.verifyCodeVault.map((item) => ({ ...item }));
  }

  _addHistory(entry) {
    this.history.unshift(entry);
    if (this.history.length > 200) {
      this.history.length = 200;
    }
    this.emit('history', entry);
  }

  clearHistory() {
    this.history = [];
    this.verifyCodeVault = [];
    this._pictures.clear();
    this._notifications.clear();
    this._recentNotifMerges.clear();
    this._recentSmsMerges.clear();
    this.emit('history-cleared');
    return this.getStatus();
  }

  deleteHistoryItem(id) {
    const targetId = String(id || '').trim();
    if (!targetId) {
      throw new Error('缺少记录 id');
    }
    const idx = this.history.findIndex((h) => h && h.id === targetId);
    if (idx >= 0) {
      this.history.splice(idx, 1);
    }
    this.verifyCodeVault = (this.verifyCodeVault || []).filter((v) => v && v.id !== targetId);
    this._pictures.delete(targetId);
    this._notifications.delete(targetId);
    for (const [k, v] of this._recentNotifMerges.entries()) {
      if (v && v.id === targetId) this._recentNotifMerges.delete(k);
    }
    for (const [k, v] of this._recentSmsMerges.entries()) {
      if (v && v.id === targetId) this._recentSmsMerges.delete(k);
    }
    const status = this.getStatus();
    this.emit('status-updated', status);
    return status;
  }

  _recordSeenApp(packageName = '', appName = '') {
    const pkg = String(packageName || '').trim();
    const app = String(appName || '').trim();
    if (!pkg && !app) return;
    const key = (pkg || app).toLowerCase();
    const now = Date.now();
    const prev = this._seenApps.get(key);
    this._seenApps.delete(key);
    this._seenApps.set(key, {
      packageName: pkg || (prev && prev.packageName) || '',
      appName: app || (prev && prev.appName) || pkg,
      lastSeenAt: now,
    });
    while (this._seenApps.size > 40) {
      const oldest = this._seenApps.keys().next().value;
      if (oldest === undefined) break;
      this._seenApps.delete(oldest);
    }
  }

  getSeenApps() {
    return Array.from(this._seenApps.values()).sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0));
  }

  isDndActive(nowDate = new Date()) {
    return isDndActiveNow(this.config, nowDate);
  }

  getConfig() {
    return {
      ...this.config,
      appFilterList: Array.isArray(this.config.appFilterList) ? [...this.config.appFilterList] : [],
      keywordMuteList: Array.isArray(this.config.keywordMuteList) ? [...this.config.keywordMuteList] : [],
      deviceEnabled: { ...(this.config.deviceEnabled || {}) },
    };
  }

  isDeviceEnabled(slot) {
    const key = String(slot || '').trim();
    if (!key) return true;
    const map = this.config.deviceEnabled || {};
    return map[key] !== false;
  }

  setDeviceEnabled(slot, enabled) {
    const key = String(slot || '').trim();
    if (!key) throw new Error('缺少设备通道 slot');
    const next = Boolean(enabled);
    if (!this.config.deviceEnabled || typeof this.config.deviceEnabled !== 'object') {
      this.config.deviceEnabled = {};
    }
    this.config.deviceEnabled[key] = next;
    this._saveConfig();

    const conn = this.connectors[key];
    if (conn && conn.status === 'connected') {
      this.sendPcConfig(key, conn);
    }
    if (!next) {
      this._cleanupCallSession(key, true);
    }
    this.onLog('info', `${key} 设备任务接力已${next ? '开启' : '关闭'}`);
    this.emit('config', this.getConfig());
    return this.getConfig();
  }

  updateConfig(patch = {}) {
    let changed = false;
    let shouldPushDeviceConfig = false;
    const boolKeys = ['phoneCall', 'verifyCode', 'verifyCodeAutoCopy', 'notify', 'picture', 'suppressNotifyWhileMirroring', 'dndEnabled', 'dndScheduleEnabled', 'dndAllowCalls', 'dndAllowVerifyCode'];
    const pcConfigBoolKeys = new Set(['phoneCall', 'verifyCode', 'notify', 'picture']);

    for (const k of boolKeys) {
      if (Object.prototype.hasOwnProperty.call(patch, k)) {
        const next = Boolean(patch[k]);
        if (this.config[k] !== next) {
          this.config[k] = next;
          changed = true;
          if (pcConfigBoolKeys.has(k)) shouldPushDeviceConfig = true;
        }
      }
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'appFilterMode')) {
      const mode = String(patch.appFilterMode || '').trim();
      if (VALID_APP_FILTER_MODES.has(mode) && this.config.appFilterMode !== mode) {
        this.config.appFilterMode = mode;
        changed = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'appFilterList')) {
      const nextList = normalizeAppFilterList(patch.appFilterList);
      const prevSig = JSON.stringify(this.config.appFilterList || []);
      const nextSig = JSON.stringify(nextList);
      if (prevSig !== nextSig) {
        this.config.appFilterList = nextList;
        changed = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'keywordMuteList')) {
      const nextMute = normalizeKeywordMuteList(patch.keywordMuteList);
      const prevSig = JSON.stringify(this.config.keywordMuteList || []);
      const nextSig = JSON.stringify(nextMute);
      if (prevSig !== nextSig) {
        this.config.keywordMuteList = nextMute;
        changed = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'dndStart')) {
      const nextStart = normalizeTimeHHMM(patch.dndStart, this.config.dndStart || DEFAULT_RELAY_CONFIG.dndStart);
      if (this.config.dndStart !== nextStart) {
        this.config.dndStart = nextStart;
        changed = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'dndEnd')) {
      const nextEnd = normalizeTimeHHMM(patch.dndEnd, this.config.dndEnd || DEFAULT_RELAY_CONFIG.dndEnd);
      if (this.config.dndEnd !== nextEnd) {
        this.config.dndEnd = nextEnd;
        changed = true;
      }
    }
    if (patch.deviceEnabled && typeof patch.deviceEnabled === 'object') {
      if (!this.config.deviceEnabled) this.config.deviceEnabled = {};
      for (const [slot, val] of Object.entries(patch.deviceEnabled)) {
        const next = Boolean(val);
        if (this.config.deviceEnabled[slot] !== next) {
          this.config.deviceEnabled[slot] = next;
          changed = true;
          shouldPushDeviceConfig = true;
          if (!next) this._cleanupCallSession(slot, true);
        }
      }
    }
    if (changed) {
      this._saveConfig();
      if (shouldPushDeviceConfig) {
        for (const [slot, conn] of Object.entries(this.connectors)) {
          if (conn && conn.status === 'connected') {
            this.sendPcConfig(slot, conn);
          }
        }
      }
      this.emit('config', this.getConfig());
    }
    return this.getConfig();
  }

  sendPcConfig(slot, conn) {
    const target = conn || this._getConnector(slot);
    if (!target || target.status !== 'connected' || target.mode === 'adb') return false;
    let clipboardEnabled = true;
    if (this.clipboardSync && typeof this.clipboardSync.getStatus === 'function') {
      const st = this.clipboardSync.getStatus();
      if (st && st.slots && st.slots[slot]) {
        clipboardEnabled = Boolean(st.slots[slot].enabled);
      }
    }
    const devOn = this.isDeviceEnabled(slot);
    const effectiveCfg = devOn
      ? this.config
      : { ...this.config, phoneCall: false, verifyCode: false, notify: false, picture: false };
    const payload = buildPcConfigPayload(effectiveCfg, { clipboardEnabled });
    try {
      target.sendWsMessage(`PC_CONFIG:${JSON.stringify(payload)}`);
      this.onLog('info', `已下发 PC_CONFIG 到 ${this._deviceName(slot, target)}${devOn ? '' : ' (接力已禁用)'}`);
      return true;
    } catch (_) {
      return false;
    }
  }

  onConnectorConnected(slot, conn) {
    if (conn && conn.mode === 'adb') return;
    const prev = this._connectConfigTimers.get(slot);
    if (prev) clearTimeout(prev);
    const connId = conn && conn.connectionId ? conn.connectionId : '';
    const timer = setTimeout(() => {
      this._connectConfigTimers.delete(slot);
      if (!conn || conn.status !== 'connected') return;
      if (connId && conn.connectionId !== connId) return;
      this.sendPcConfig(slot, conn);
    }, 300);
    if (typeof timer.unref === 'function') timer.unref();
    this._connectConfigTimers.set(slot, timer);
  }

  onConnectorDisconnected(slot) {
    const prev = this._connectConfigTimers.get(slot);
    if (prev) {
      clearTimeout(prev);
      this._connectConfigTimers.delete(slot);
    }
    this._cleanupCallSession(slot, true);
  }

  /**
   * Parse and dispatch incoming 10380 WebSocket text messages for all 4 task-relay features.
   * @param {string} slot
   * @param {object} conn
   * @param {string} rawMsg
   * @returns {boolean}
   */
  handleDeviceMessage(slot, conn, rawMsg) {
    if (typeof rawMsg !== 'string') return false;
    if (!this.isDeviceEnabled(slot)) return false;

    if (rawMsg.startsWith('TELECOM_INFO:')) {
      const jsonStr = rawMsg.slice('TELECOM_INFO:'.length).trim();
      let data;
      try {
        data = JSON.parse(jsonStr);
      } catch (_) {
        return false;
      }
      this._handleTelecomInfo(slot, conn, data);
      return true;
    }

    if (rawMsg.startsWith('forward_telecom_message:')) {
      const jsonStr = rawMsg.slice('forward_telecom_message:'.length).trim();
      let data;
      try {
        data = JSON.parse(jsonStr);
      } catch (_) {
        return false;
      }
      this._handleTelecomControlEvent(slot, conn, data);
      return true;
    }

    if (rawMsg.startsWith('NOTIFY_RECEIVED_SMS_CODE:')) {
      const jsonStr = rawMsg.slice('NOTIFY_RECEIVED_SMS_CODE:'.length).trim();
      let data;
      try {
        data = JSON.parse(jsonStr);
      } catch (_) {
        return false;
      }
      this._handleVerifyCode(slot, conn, data);
      return true;
    }

    if (rawMsg.startsWith('NOTIFY_CLIENT_RECEIVED_NOTIFICATION:')) {
      const jsonStr = rawMsg.slice('NOTIFY_CLIENT_RECEIVED_NOTIFICATION:'.length).trim();
      let data;
      try {
        data = JSON.parse(jsonStr);
      } catch (_) {
        return false;
      }
      this._handleNotification(slot, conn, data).catch((err) => {
        this.onLog('warn', `处理通知接力异常: ${err.message}`);
      });
      return true;
    }

    if (rawMsg.startsWith('picture:')) {
      const jsonStr = rawMsg.slice('picture:'.length).trim();
      let data;
      try {
        data = JSON.parse(jsonStr);
      } catch (_) {
        return false;
      }
      this._handlePicture(slot, conn, data).catch((err) => {
        this.onLog('warn', `处理图片接力异常: ${err.message}`);
      });
      return true;
    }

    return false;
  }

  _handleTelecomInfo(slot, conn, data) {
    if (!this.config.phoneCall) return;
    if (!data || typeof data !== 'object') return;

    const existing = this.activeCalls.get(slot);
    const number = String(data.number || data.phoneNumber || (existing && existing.number) || '未知号码').trim();
    const name = String(data.name || data.callerName || (existing && existing.name) || '').trim();
    const rawState = data.callState !== undefined ? Number(data.callState) : (existing ? existing.callState : CALL_STATE.RINGING);
    const simRaw = data.sim !== undefined ? data.sim : data.simIndex;
    const sim = simRaw !== undefined && simRaw !== null && simRaw !== '' ? Number(simRaw) : (existing ? existing.sim : 0);
    const now = Date.now();
    const ended = rawState === CALL_STATE.DISCONNECTED;
    if (!ended) {
      const check = evaluateRelaySuppression(this.config, { type: 'call' });
      if (check.suppressed) {
        this.onLog('info', `已拦截来电接力 (${slot}): ${check.detail}`);
        return;
      }
    }

    const callObj = {
      id: existing && !existing.ended ? existing.id : `call_${slot}_${now}`,
      slot,
      deviceName: this._deviceName(slot, conn),
      number,
      name,
      location: String(data.location || data.SOSLocation || (existing && existing.location) || '').trim(),
      sim,
      callState: rawState,
      statusText: callStateLabel(rawState),
      isMuted: data.isMuted !== undefined ? Boolean(data.isMuted) : Boolean(existing && existing.isMuted),
      isVideoCall: Boolean(data.isVideoCall),
      numberMarkType: data.numberMarkType !== undefined ? Number(data.numberMarkType) : 0,
      keepActiveTime: Number(data.keepActiveTime) || 0,
      startedAt: existing && !existing.ended ? existing.startedAt : now,
      connectedAt: rawState === CALL_STATE.ACTIVE ? (existing && existing.connectedAt ? existing.connectedAt : now) : (existing ? existing.connectedAt : null),
      updatedAt: now,
      ended,
      isTest: Boolean(data.isTest || (existing && existing.isTest)),
    };

    if (ended) {
      this.activeCalls.delete(slot);
      this._cleanupCallSession(slot, false);
      this._addHistory({
        id: `hist_${now}_${Math.random().toString(16).slice(2, 6)}`,
        type: 'call',
        slot,
        deviceName: callObj.deviceName,
        number: callObj.number,
        name: callObj.name,
        location: callObj.location,
        statusText: '通话已结束',
        time: new Date(now).toISOString(),
      });
      this.emit('call', callObj);
      return;
    }

    this.activeCalls.set(slot, callObj);
    if (!existing || existing.ended) {
      this._addHistory({
        id: callObj.id,
        type: 'call',
        slot,
        deviceName: callObj.deviceName,
        number: callObj.number,
        name: callObj.name,
        location: callObj.location,
        statusText: callObj.statusText,
        time: new Date(now).toISOString(),
      });
    }
    this.onLog('info', `电话接力 (${callObj.deviceName}): ${callObj.name || callObj.number} [${callObj.statusText}]`);
    if (conn && conn.status === 'connected' && !callObj.isTest) {
      this._ensureCallControlWs(slot, conn);
    }
    this.emit('call', callObj);
  }

  _handleTelecomControlEvent(slot, conn, evt) {
    if (!evt || typeof evt !== 'object') return;
    const id = Number(evt.id);
    const text = evt.text !== undefined && evt.text !== null ? String(evt.text) : '';

    if (id === TELECOM_EVENT.HOLDING_TALKING && text === String(HANDOFF_PC_ACTION.PING)) {
      return;
    }

    const call = this.activeCalls.get(slot);
    if (!call) {
      if (id === TELECOM_EVENT.CALL_STATE && text && Number(text) !== CALL_STATE.DISCONNECTED) {
        this._handleTelecomInfo(slot, conn, { callState: Number(text) });
      }
      return;
    }

    const now = Date.now();
    if (id === TELECOM_EVENT.CALL_STATE || id === TELECOM_EVENT.CHECK_CALL_STATE) {
      const nextState = Number(text);
      if (Number.isFinite(nextState)) {
        call.callState = nextState;
        call.statusText = callStateLabel(nextState);
        call.updatedAt = now;
        if (nextState === CALL_STATE.ACTIVE && !call.connectedAt) {
          call.connectedAt = now;
        }
        if (nextState === CALL_STATE.DISCONNECTED) {
          call.ended = true;
          this.activeCalls.delete(slot);
          this._cleanupCallSession(slot, false);
        }
        this.emit('call', { ...call });
      }
      return;
    }

    if (id === TELECOM_EVENT.MUTE) {
      call.isMuted = text === 'true' || text === '1';
      call.updatedAt = now;
      this.emit('call', { ...call });
      return;
    }

    if (id === TELECOM_EVENT.OTHER_ANSWER) {
      call.ended = true;
      call.statusText = '已在手机端接听';
      call.updatedAt = now;
      this.activeCalls.delete(slot);
      this._cleanupCallSession(slot, false);
      this.emit('call', { ...call });
      return;
    }

    if (id === TELECOM_EVENT.CHANGE_TO_PHONE) {
      call.ended = true;
      call.statusText = '已切换至手机通话';
      call.updatedAt = now;
      this.activeCalls.delete(slot);
      this._cleanupCallSession(slot, false);
      this.emit('call', { ...call });
      return;
    }

    if (id === TELECOM_EVENT.CALL_CONNECT_TIME) {
      const ms = Number(text);
      if (Number.isFinite(ms) && ms > 0) {
        call.connectedAt = now - ms;
        call.updatedAt = now;
        this.emit('call', { ...call });
      }
    }
  }

  _ensureCallControlWs(slot, conn) {
    const existing = this._callControls.get(slot);
    if (existing && existing.ws && (existing.ws.readyState === 0 || existing.ws.readyState === 1)) {
      return;
    }
    this._closeCallControlOnly(slot);
    if (!conn || !conn.ip) return;

    const controlPort = (Number(conn.port) || 10380) + 1;
    const primaryScheme = conn.wsScheme === 'ws' ? 'ws' : 'wss';

    const connectControl = (wsScheme, allowFallback) => {
      const url = `${wsScheme}://${conn.ip}:${controlPort}/telephone_handoff/control`;
      const ws = new SimpleWebSocket(url, ['v1.hc.vivo.com.cn', conn.token || ''], {
        rejectUnauthorized: false,
        timeout: 6000,
      });

      const entry = { ws, heartbeatTimer: null, conn };
      this._callControls.set(slot, entry);

      ws.once('open', () => {
        if (this._callControls.get(slot) !== entry) {
          ws.close();
          return;
        }
        this.onLog('info', `电话接力控制信道已连接: ${url}`);
        // Send ping and query current call state
        this._sendControlEvent(ws, { id: HANDOFF_PC_ACTION.CHECK_CALL_STATE, action: 'pc_send_action_event', text: '' });
        entry.heartbeatTimer = setInterval(() => {
          if (ws.readyState === 1) {
            this._sendControlEvent(ws, { id: HANDOFF_PC_ACTION.PING, action: 'ping', text: 'ping' });
          }
        }, 5000);
        if (typeof entry.heartbeatTimer.unref === 'function') entry.heartbeatTimer.unref();
      });

      ws.on('message', (msg) => {
        const str = Buffer.isBuffer(msg) ? msg.toString('utf8') : String(msg);
        if (str.startsWith('TELECOM_HANDOFF_EVENT:')) {
          try {
            const payload = JSON.parse(str.slice('TELECOM_HANDOFF_EVENT:'.length).trim());
            this._handleTelecomControlEvent(slot, conn, payload);
          } catch (_) {
            // ignore malformed JSON
          }
        }
      });

      ws.once('error', (err) => {
        if (this._callControls.get(slot) !== entry) return;
        if (allowFallback && wsScheme === 'wss' && isTlsFallbackError(err)) {
          this._closeCallControlOnly(slot);
          connectControl('ws', false);
        }
      });

      ws.once('close', () => {
        if (this._callControls.get(slot) === entry) {
          if (entry.heartbeatTimer) clearInterval(entry.heartbeatTimer);
          this._callControls.delete(slot);
        }
      });
    };

    connectControl(primaryScheme, true);
  }

  _sendControlEvent(ws, evt) {
    if (!ws || ws.readyState !== 1) return false;
    ws.send(`TELECOM_HANDOFF_EVENT:${JSON.stringify(evt)}`);
    return true;
  }

  _closeCallControlOnly(slot) {
    const entry = this._callControls.get(slot);
    if (!entry) return;
    if (entry.heartbeatTimer) clearInterval(entry.heartbeatTimer);
    if (entry.ws && entry.ws.readyState < 2) {
      try {
        entry.ws.close();
      } catch (_) {
        // ignore close errors
      }
    }
    this._callControls.delete(slot);
  }

  _cleanupCallSession(slot, emitEnded = false) {
    this._closeCallControlOnly(slot);
    const bridges = this._callAudioBridges.get(slot);
    if (bridges) {
      for (const b of bridges) {
        this._teardownAudioBridge(slot, b);
      }
      this._callAudioBridges.delete(slot);
    }
    if (emitEnded) {
      const prev = this.activeCalls.get(slot);
      if (prev) {
        this.activeCalls.delete(slot);
        this.emit('call', { ...prev, callState: CALL_STATE.DISCONNECTED, statusText: '设备已断开', ended: true, updatedAt: Date.now() });
      }
    }
  }

  /**
   * Perform a call control action (`answer`, `reject`, `hangup`, `mute`, `switchToPhone`, `queryState`).
   */
  async performCallAction(slot, action, { muted } = {}) {
    const call = this.activeCalls.get(slot);
    const conn = this._getConnector(slot);
    if (!call) {
      throw new Error('当前没有进行中的来电或通话');
    }

    if (call.isTest) {
      const now = Date.now();
      if (action === 'answer') {
        call.callState = CALL_STATE.ACTIVE;
        call.statusText = callStateLabel(CALL_STATE.ACTIVE);
        call.connectedAt = now;
        call.updatedAt = now;
        this.emit('call', { ...call });
        return { ok: true, call: { ...call } };
      }
      if (action === 'mute') {
        call.isMuted = muted !== undefined ? Boolean(muted) : !call.isMuted;
        call.updatedAt = now;
        this.emit('call', { ...call });
        return { ok: true, call: { ...call } };
      }
      if (action === 'reject' || action === 'hangup' || action === 'switchToPhone') {
        call.callState = CALL_STATE.DISCONNECTED;
        call.statusText = action === 'switchToPhone' ? '已切换至手机通话' : '已挂断';
        call.ended = true;
        call.updatedAt = now;
        this.activeCalls.delete(slot);
        this.emit('call', { ...call });
        return { ok: true, call: { ...call } };
      }
    }

    if (!conn || conn.status !== 'connected') {
      throw new Error('设备未连接，无法控制通话');
    }

    this._ensureCallControlWs(slot, conn);

    let eventId = HANDOFF_PC_ACTION.CHECK_CALL_STATE;
    let text = '';
    if (action === 'answer') eventId = HANDOFF_PC_ACTION.ACCEPT;
    else if (action === 'reject') eventId = HANDOFF_PC_ACTION.REJECT;
    else if (action === 'hangup') eventId = HANDOFF_PC_ACTION.DISCOUNT;
    else if (action === 'mute') {
      eventId = HANDOFF_PC_ACTION.MUTE;
      const nextMuted = muted !== undefined ? Boolean(muted) : !call.isMuted;
      text = nextMuted ? 'true' : 'false';
      call.isMuted = nextMuted;
    } else if (action === 'switchToPhone') {
      eventId = HANDOFF_PC_ACTION.SWITCH_STATE;
    } else if (action === 'queryState') {
      eventId = HANDOFF_PC_ACTION.CHECK_CALL_STATE;
    } else {
      throw new Error(`不支持的通话操作: ${action}`);
    }

    if (conn.mode === 'adb') {
      const serial = conn.serial || '';
      if (!this.adbManager || !serial) {
        throw new Error('ADB 设备未就绪，无法执行通话控制');
      }
      if (action === 'answer') {
        await this.adbManager.runAdb(['-s', serial, 'shell', 'input', 'keyevent', '5'], 5000);
        call.callState = CALL_STATE.ACTIVE;
        call.statusText = callStateLabel(CALL_STATE.ACTIVE);
        if (!call.connectedAt) call.connectedAt = Date.now();
      } else if (action === 'reject' || action === 'hangup') {
        await this.adbManager.runAdb(['-s', serial, 'shell', 'input', 'keyevent', '6'], 5000);
        call.callState = CALL_STATE.DISCONNECTED;
        call.statusText = '已挂断';
        call.ended = true;
        this.activeCalls.delete(slot);
      } else if (action === 'mute') {
        await this.adbManager.runAdb(['-s', serial, 'shell', 'input', 'keyevent', '91'], 5000);
        call.muted = Boolean(muted);
      } else if (action === 'switchToPhone') {
        call.callState = CALL_STATE.DISCONNECTED;
        call.statusText = '已切换至手机通话';
        call.ended = true;
        this.activeCalls.delete(slot);
      } else {
        throw new Error(`ADB 模式暂不支持通话操作: ${action}`);
      }
      call.updatedAt = Date.now();
      this.emit('call', { ...call });
      this.onLog('info', `ADB 电话接力操作 (${slot}): ${action}`);
      return { ok: true, call: { ...call } };
    }

    const payload = { id: eventId, action: 'pc_send_action_event', text };
    const ctrl = this._callControls.get(slot);
    if (ctrl && ctrl.ws && ctrl.ws.readyState === 1) {
      this._sendControlEvent(ctrl.ws, payload);
    } else {
      // Wait briefly for control WS to open, fallback to 10380 forward_telecom_message if needed
      const sent = await new Promise((resolve) => {
        const deadline = Date.now() + 2000;
        const poll = () => {
          const cur = this._callControls.get(slot);
          if (cur && cur.ws && cur.ws.readyState === 1) {
            resolve(this._sendControlEvent(cur.ws, payload));
            return;
          }
          if (Date.now() >= deadline) {
            resolve(false);
            return;
          }
          setTimeout(poll, 50);
        };
        poll();
      });
      if (!sent) {
        conn.sendWsMessage(`TELECOM_HANDOFF_EVENT:${JSON.stringify(payload)}`);
      }
    }

    if (action === 'answer') {
      call.callState = CALL_STATE.ACTIVE;
      call.statusText = callStateLabel(CALL_STATE.ACTIVE);
      if (!call.connectedAt) call.connectedAt = Date.now();
      call.updatedAt = Date.now();
      this.emit('call', { ...call });
    } else if (action === 'reject' || action === 'hangup' || action === 'switchToPhone') {
      if (action === 'switchToPhone') {
        try {
          conn.sendWsMessage('PHONE_CALL_FORCE_EXIT');
        } catch (_) {
          // ignore
        }
      }
      call.callState = CALL_STATE.DISCONNECTED;
      call.statusText = action === 'switchToPhone' ? '已切换至手机通话' : '已挂断';
      call.ended = true;
      call.updatedAt = Date.now();
      this.activeCalls.delete(slot);
      this._cleanupCallSession(slot, false);
      this.emit('call', { ...call });
    } else {
      call.updatedAt = Date.now();
      this.emit('call', { ...call });
    }

    this.onLog('info', `电话接力操作 (${slot}): ${action}`);
    return { ok: true, call: { ...call } };
  }

  /**
   * Bridge browser/renderer WebSocket `/api/relay/call/audio?slot=...` to phone port 10381
   * `/telephone_handoff/output` (phone->PC ADTS AAC) and `/telephone_handoff/input` (PC->phone ADTS AAC).
   */
  attachCallAudioClient(slot, req, clientSocket, head) {
    const wsKey = req.headers['sec-websocket-key'];
    const conn = this._getConnector(slot);
    if (!wsKey || !conn || conn.status !== 'connected') {
      clientSocket.destroy();
      return;
    }

    const accept = crypto
      .createHash('sha1')
      .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    clientSocket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n')
    );

    const audioPort = (Number(conn.port) || 10380) + 1;
    const scheme = conn.wsScheme === 'ws' ? 'ws' : 'wss';
    const bridge = { clientSocket, outputWs: null, inputWs: null, closed: false };

    if (!this._callAudioBridges.has(slot)) {
      this._callAudioBridges.set(slot, new Set());
    }
    this._callAudioBridges.get(slot).add(bridge);

    const openUpstream = (endpointPath, wsScheme, allowFallback, onWsReady) => {
      if (bridge.closed) return;
      const url = `${wsScheme}://${conn.ip}:${audioPort}${endpointPath}`;
      const ws = new SimpleWebSocket(url, ['v1.hc.vivo.com.cn', conn.token || ''], {
        rejectUnauthorized: false,
        timeout: 6000,
      });
      onWsReady(ws);

      ws.once('error', (err) => {
        if (bridge.closed) return;
        if (allowFallback && wsScheme === 'wss' && isTlsFallbackError(err)) {
          openUpstream(endpointPath, 'ws', false, onWsReady);
        }
      });
    };

    // Phone audio -> PC client
    openUpstream('/telephone_handoff/output', scheme, true, (ws) => {
      bridge.outputWs = ws;
      ws.on('message', (data) => {
        if (bridge.outputWs !== ws || bridge.closed || clientSocket.destroyed) return;
        if (!Buffer.isBuffer(data)) return;
        const adts = extractAdtsPayload(data);
        if (adts && adts.length >= 7) {
          try {
            clientSocket.write(buildWsServerFrame(0x2, adts));
          } catch (_) {
            this._teardownAudioBridge(slot, bridge);
          }
        }
      });
      ws.once('close', () => {
        if (bridge.outputWs !== ws || bridge.closed) return;
        this._teardownAudioBridge(slot, bridge);
      });
    });

    // PC mic audio -> Phone
    openUpstream('/telephone_handoff/input', scheme, true, (ws) => {
      bridge.inputWs = ws;
    });

    const MAX_AUDIO_WS_BYTES = 1024 * 1024;
    let rxBuf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    clientSocket.on('data', (chunk) => {
      if (bridge.closed) return;
      if (rxBuf.length + chunk.length > MAX_AUDIO_WS_BYTES) {
        this._teardownAudioBridge(slot, bridge);
        return;
      }
      rxBuf = Buffer.concat([rxBuf, chunk]);
      while (rxBuf.length >= 2) {
        const b0 = rxBuf[0];
        const b1 = rxBuf[1];
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;
        if (payloadLen === 126) {
          if (rxBuf.length < 4) return;
          payloadLen = rxBuf.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (rxBuf.length < 10) return;
          const bigLen = rxBuf.readBigUInt64BE(2);
          if (bigLen > BigInt(MAX_AUDIO_WS_BYTES)) {
            this._teardownAudioBridge(slot, bridge);
            return;
          }
          payloadLen = Number(bigLen);
          offset = 10;
        }
        if (payloadLen > MAX_AUDIO_WS_BYTES) {
          this._teardownAudioBridge(slot, bridge);
          return;
        }
        const maskLen = masked ? 4 : 0;
        if (rxBuf.length < offset + maskLen + payloadLen) return;
        let maskKey = null;
        if (masked) {
          maskKey = rxBuf.subarray(offset, offset + 4);
          offset += 4;
        }
        const payload = Buffer.from(rxBuf.subarray(offset, offset + payloadLen));
        rxBuf = rxBuf.subarray(offset + payloadLen);
        if (maskKey) {
          for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i % 4];
        }
        if (opcode === 0x8) {
          this._teardownAudioBridge(slot, bridge);
          return;
        }
        if (opcode === 0x9) {
          try {
            clientSocket.write(buildWsServerFrame(0xa, payload));
          } catch (_) {
            // ignore
          }
          continue;
        }
        if ((opcode === 0x2 || opcode === 0x1) && payload.length > 0) {
          if (bridge.inputWs && bridge.inputWs.readyState === 1) {
            try {
              bridge.inputWs.send(payload);
            } catch (_) {
              // ignore upstream send error
            }
          }
        }
      }
    });

    const cleanup = () => this._teardownAudioBridge(slot, bridge);
    clientSocket.once('close', cleanup);
    clientSocket.once('error', cleanup);
  }

  _teardownAudioBridge(slot, bridge) {
    if (!bridge || bridge.closed) return;
    bridge.closed = true;
    const set = this._callAudioBridges.get(slot);
    if (set) {
      set.delete(bridge);
      if (set.size === 0) this._callAudioBridges.delete(slot);
    }
    if (bridge.outputWs && bridge.outputWs.readyState < 2) {
      try {
        bridge.outputWs.close();
      } catch (_) {
        // ignore
      }
    }
    if (bridge.inputWs && bridge.inputWs.readyState < 2) {
      try {
        bridge.inputWs.close();
      } catch (_) {
        // ignore
      }
    }
    if (bridge.clientSocket && !bridge.clientSocket.destroyed) {
      try {
        bridge.clientSocket.destroy();
      } catch (_) {
        // ignore
      }
    }
  }

  _handleVerifyCode(slot, conn, data) {
    if (!this.config.verifyCode) return;
    if (!data || typeof data !== 'object') return;
    const smsCode = String(data.smsCode || data.code || '').trim();
    const smsSign = String(data.smsSign || data.sign || '').trim();
    if (!smsCode) return;

    const check = evaluateRelaySuppression(this.config, { type: 'verify-code' });
    if (check.suppressed) {
      this.onLog('info', `已拦截验证码接力 (${slot}): ${check.detail}`);
      return;
    }

    const now = Date.now();
    this.lastVerifiedCode = smsCode;
    this.lastVerifiedSign = smsSign;
    this.lastVerifiedAt = now;

    for (const [k, v] of this._recentSmsMerges.entries()) {
      if (!v || now - v.ts > 20000) this._recentSmsMerges.delete(k);
    }

    const devName = this._deviceName(slot, conn);
    const prevMerge = this._recentSmsMerges.get(smsCode);
    if (prevMerge && now - prevMerge.ts <= 15000) {
      const existing = this.history.find((h) => h && h.id === prevMerge.id);
      if (existing) {
        const devices = Array.isArray(existing.devices) ? existing.devices : [{ slot: existing.slot, deviceName: existing.deviceName }];
        if (!devices.some((d) => d.slot === slot)) {
          devices.push({ slot, deviceName: devName });
        }
        existing.devices = devices;
        existing.deviceName = devices.map((d) => d.deviceName).join(' · ');
        existing.deviceCount = devices.length;
        existing.time = new Date(now).toISOString();
        prevMerge.ts = now;
        this.emit('verify-code', { ...existing, merged: true });
        this.emit('history-updated', { ...existing });
        return;
      }
    }

    let copied = false;
    if (this.config.verifyCodeAutoCopy) {
      if (this.clipboardSync && typeof this.clipboardSync.suppressNextEcho === 'function') {
        this.clipboardSync.suppressNextEcho(smsCode);
      }
      try {
        copied = Boolean(this.writeText(smsCode));
      } catch (_) {
        copied = false;
      }
    }

    const item = {
      id: `sms_${now}_${Math.random().toString(16).slice(2, 6)}`,
      type: 'verify-code',
      slot,
      deviceName: devName,
      devices: [{ slot, deviceName: devName }],
      deviceCount: 1,
      smsCode,
      smsSign,
      copied,
      time: new Date(now).toISOString(),
      isTest: Boolean(data.isTest),
    };

    this._recentSmsMerges.set(smsCode, { id: item.id, ts: now });
    this.verifyCodeVault.unshift({
      id: item.id,
      slot,
      deviceName: devName,
      smsCode,
      smsSign,
      content: String(data.content || ''),
      copied,
      time: item.time,
    });
    this._getActiveVerifyCodes(now);
    this._addHistory(item);
    this.onLog('info', `验证码接力 (${item.deviceName}): ${smsCode}${smsSign ? ` 【${smsSign}】` : ''}${copied ? ' (已自动复制)' : ''}`);
    this.emit('verify-code', item);
  }

  _isSameVerifiedCode(data) {
    if (!this.lastVerifiedCode || Date.now() - this.lastVerifiedAt > 15000) {
      return false;
    }
    const content = String((data && data.content) || '');
    const title = String((data && data.title) || '');
    if (content.includes(this.lastVerifiedCode)) return true;
    if (this.lastVerifiedSign && title.includes(this.lastVerifiedSign) && /验证码|动态码|校验码/.test(content)) {
      return true;
    }
    return false;
  }

  _fetchDeviceBinary(conn, reqPath, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      if (!conn || !conn.ip) {
        reject(new Error('设备未连接'));
        return;
      }
      const scheme = conn.scheme === 'http' ? 'http' : 'https';
      const lib = scheme === 'https' ? https : http;
      const reqOpts = {
        hostname: conn.ip,
        port: Number(conn.port) || 10380,
        path: reqPath,
        method: 'GET',
        headers: {
          newToken: conn.token || '',
        },
        timeout: timeoutMs,
      };
      if (scheme === 'https') reqOpts.rejectUnauthorized = false;

      const req = lib.request(reqOpts, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (res.statusCode !== 200 || buf.length === 0) {
            reject(new Error(`HTTP ${res.statusCode} (${reqPath})`));
            return;
          }
          resolve({
            buffer: buf,
            contentType: String(res.headers['content-type'] || 'application/octet-stream'),
          });
        });
      });
      req.on('timeout', () => req.destroy(new Error(`请求超时 (${reqPath})`)));
      req.on('error', reject);
      req.end();
    });
  }

  async _handleNotification(slot, conn, data) {
    if (!this.config.notify) return;
    if (!data || typeof data !== 'object') return;
    if (this._isSameVerifiedCode(data)) return;
    if (this.config.suppressNotifyWhileMirroring && this.isDeviceMirroringOrExt(slot)) return;

    const packageName = String(data.packageName || '').trim();
    const appName = String(data.appName || packageName || '手机通知').trim();
    const title = String(data.title || '').trim();
    const content = String(data.content || '').trim();
    this._recordSeenApp(packageName, appName);
    const check = evaluateRelaySuppression(this.config, { type: 'notification', packageName, appName, title, content });
    if (check.suppressed) {
      this.onLog('info', `已过滤通知接力 (${slot}): ${check.detail}`);
      return;
    }
    const pendingIntentId = String(data.pendingIntentId || '').trim();
    const now = Date.now();
    const devName = this._deviceName(slot, conn);

    for (const [k, v] of this._recentNotifMerges.entries()) {
      if (!v || now - v.ts > 20000) this._recentNotifMerges.delete(k);
    }

    let hasIcon = false;
    if (packageName && this._iconCache.has(packageName)) {
      hasIcon = true;
    } else if (packageName && conn && conn.status === 'connected' && !data.isTest) {
      try {
        const res = await this._fetchDeviceBinary(
          conn,
          `/pc/get_notification_icon?package_name=${encodeURIComponent(packageName)}`,
          4000
        );
        if (this._iconCache.size >= 80) {
          const firstKey = this._iconCache.keys().next().value;
          if (firstKey) this._iconCache.delete(firstKey);
        }
        this._iconCache.set(packageName, {
          buffer: res.buffer,
          contentType: res.contentType.includes('image') ? res.contentType : 'image/png',
          updatedAt: now,
        });
        hasIcon = true;
      } catch (_) {
        // use fallback icon in UI when phone icon fetch fails
      }
    }

    const mergeKey = `${(packageName || appName).toLowerCase()}|${title}|${content}`;
    const prevMerge = this._recentNotifMerges.get(mergeKey);
    if (prevMerge && now - prevMerge.ts <= 15000) {
      const existing = this.history.find((h) => h && h.id === prevMerge.id);
      if (existing) {
        const devices = Array.isArray(existing.devices)
          ? existing.devices
          : [{ slot: existing.slot, deviceName: existing.deviceName, pendingIntentId: existing.pendingIntentId || '' }];
        const devEntry = devices.find((d) => d.slot === slot);
        if (devEntry) {
          devEntry.deviceName = devName;
          if (pendingIntentId) devEntry.pendingIntentId = pendingIntentId;
        } else {
          devices.push({ slot, deviceName: devName, pendingIntentId });
        }
        existing.devices = devices;
        existing.deviceName = devices.map((d) => d.deviceName).join(' · ');
        existing.deviceCount = devices.length;
        // Prefer phone slot when opening notification on device
        const preferred = devices.find((d) => !String(d.slot || '').startsWith('pad') && d.pendingIntentId)
          || devices.find((d) => d.pendingIntentId)
          || devices[0];
        if (preferred) {
          existing.slot = preferred.slot;
          existing.pendingIntentId = preferred.pendingIntentId || existing.pendingIntentId;
        }
        if (!existing.hasIcon && hasIcon) {
          existing.hasIcon = true;
          existing.iconUrl = `/api/relay/icon/${encodeURIComponent(packageName)}`;
        }
        existing.time = new Date(now).toISOString();
        prevMerge.ts = now;

        const rec = this._notifications.get(existing.id);
        if (rec && preferred) {
          rec.slot = preferred.slot;
          if (preferred.pendingIntentId) rec.pendingIntentId = preferred.pendingIntentId;
        }
        this.onLog('info', `通知接力已合并 (${existing.deviceName}): 【${appName}】${title || content}`);
        this.emit('notification', { ...existing, merged: true });
        this.emit('history-updated', { ...existing });
        return;
      }
    }

    const id = `notif_${now}_${Math.random().toString(16).slice(2, 6)}`;
    this._notifications.set(id, {
      id,
      slot,
      pendingIntentId,
      appName,
      packageName,
      title,
      content,
    });
    if (this._notifications.size > 200) {
      const oldest = this._notifications.keys().next().value;
      if (oldest) this._notifications.delete(oldest);
    }

    const item = {
      id,
      type: 'notification',
      slot,
      deviceName: devName,
      devices: [{ slot, deviceName: devName, pendingIntentId }],
      deviceCount: 1,
      appName,
      packageName,
      title,
      content,
      pendingIntentId,
      isCloneApp: Boolean(data.isCloneApp),
      unReadCount: Number(data.unReadCount) || 0,
      hasIcon,
      iconUrl: hasIcon ? `/api/relay/icon/${encodeURIComponent(packageName)}` : '',
      time: new Date(now).toISOString(),
      isTest: Boolean(data.isTest),
    };

    this._recentNotifMerges.set(mergeKey, { id, ts: now });
    this._addHistory(item);
    this.onLog('info', `通知接力 (${item.deviceName}): 【${appName}】${title || content}`);
    this.emit('notification', item);
  }

  getIcon(packageName) {
    return this._iconCache.get(String(packageName || '').trim()) || null;
  }

  getNotificationRecord(id) {
    const targetId = String(id || '').trim();
    if (!targetId) return null;
    const direct = this._notifications.get(targetId);
    if (direct) return { ...direct };
    const hist = this.history.find((h) => h && h.id === targetId && h.type === 'notification');
    if (!hist) return null;
    return {
      id: hist.id,
      slot: hist.slot,
      pendingIntentId: hist.pendingIntentId || '',
      appName: hist.appName || '',
      packageName: hist.packageName || '',
      title: hist.title || '',
      content: hist.content || '',
    };
  }

  clickNotification(id) {
    const rec = this.getNotificationRecord(id);
    if (!rec) {
      throw new Error('通知记录不存在或已过期');
    }
    const conn = this._getConnector(rec.slot);
    if (!conn || conn.status !== 'connected') {
      throw new Error('设备未连接，无法打开通知');
    }
    if (conn.mode === 'adb') {
      const safePkg = String(rec.packageName || '').trim();
      if (safePkg && /^[a-zA-Z0-9._]+$/.test(safePkg) && this.adbManager && conn.serial) {
        this.adbManager
          .runAdb(['-s', conn.serial, 'shell', 'monkey', '-p', safePkg, '-c', 'android.intent.category.LAUNCHER', '1'], 5000)
          .catch(() => {});
        this.onLog('info', `已通过 ADB 拉起通知对应应用 (${rec.slot}): ${safePkg}`);
        return { ok: true, slot: rec.slot, packageName: safePkg, appName: rec.appName || '' };
      }
      return { ok: true, slot: rec.slot, packageName: safePkg, appName: rec.appName || '', skipped: true };
    }
    if (!rec.pendingIntentId) {
      return { ok: true, slot: rec.slot, packageName: rec.packageName || '', appName: rec.appName || '', skipped: true };
    }
    conn.sendWsMessage(`PC_CLICK_NOTIFICATION:${rec.pendingIntentId}`);
    this.onLog('info', `已点击通知接力 (${rec.slot}): pendingIntentId=${rec.pendingIntentId}`);
    return { ok: true, slot: rec.slot, packageName: rec.packageName || '', appName: rec.appName || '', pendingIntentId: rec.pendingIntentId };
  }

  ingestAdbVerifyCode(slot, conn, { code, sign = '', content = '' } = {}) {
    if (!code) return null;
    this._handleVerifyCode(slot, conn, {
      code: String(code),
      sign: String(sign || ''),
      content: String(content || ''),
      time: Date.now(),
    });
    return true;
  }

  ingestAdbNotification(slot, conn, { key = '', packageName = '', appName = '', title = '', content = '', postTime = 0 } = {}) {
    if (!this.config.notify) return null;
    if (!this.isDeviceEnabled(slot)) return null;
    const resolvedPkg = String(packageName || '').trim();
    const resolvedApp = String(appName || resolvedPkg || '通知').trim();
    this._recordSeenApp(resolvedPkg, resolvedApp);
    if (this.config.suppressNotifyWhileMirroring && this.isDeviceMirroringOrExt(slot)) return null;
    const check = evaluateRelaySuppression(this.config, { type: 'notification', packageName: resolvedPkg, appName: resolvedApp, title, content });
    if (check.suppressed) {
      this.onLog('info', `已过滤 ADB 通知接力 (${slot}): ${check.detail}`);
      return null;
    }
    const now = Date.now();
    const id = `adb_notif_${now}_${Math.random().toString(16).slice(2, 6)}`;
    this._notifications.set(id, {
      id,
      slot,
      pendingIntentId: '',
      appName: String(appName || packageName || '通知'),
      packageName: String(packageName || ''),
      title: String(title || ''),
      content: String(content || ''),
    });
    if (this._notifications.size > 200) {
      const oldest = this._notifications.keys().next().value;
      if (oldest) this._notifications.delete(oldest);
    }
    const item = {
      id,
      type: 'notification',
      slot,
      deviceName: this._deviceName(slot, conn),
      appName: String(appName || packageName || '通知'),
      packageName: String(packageName || ''),
      title: String(title || ''),
      content: String(content || ''),
      iconUrl: '',
      pendingIntentId: '',
      aggregateKey: `${packageName}|${title}|${content}`,
      time: new Date(postTime || now).toISOString(),
    };
    this._addHistory(item);
    this.onLog('info', `ADB 通知接力 (${item.deviceName}): [${item.appName}] ${item.title || item.content}`);
    this.emit('notification', item);
    return item;
  }

  ingestAdbPicture(slot, conn, { path: remotePath = '', fileName = '', buffer = null, size = 0 } = {}) {
    if (!this.config.picture) return null;
    if (!this.isDeviceEnabled(slot)) return null;
    const check = evaluateRelaySuppression(this.config, { type: 'picture' });
    if (check.suppressed) {
      this.onLog('info', `已拦截 ADB 图片接力 (${slot}): ${check.detail}`);
      return null;
    }
    if (!remotePath || !Buffer.isBuffer(buffer) || !isLikelyImageBuffer(buffer)) return null;
    const now = Date.now();
    const dedupeKey = `${slot}:${remotePath}`;
    const prevTs = this._recentPicKeys.get(dedupeKey) || 0;
    if (now - prevTs < 15000) return null;
    this._recentPicKeys.set(dedupeKey, now);

    const { kind, label: kindLabel } = inferPictureKind(remotePath, 0);
    const name = fileName || path.basename(remotePath) || `adb_${now}.jpg`;
    const id = `pic_${now}_${Math.random().toString(16).slice(2, 6)}`;
    if (this._pictures.size >= 25) {
      const oldest = this._pictures.keys().next().value;
      if (oldest) this._pictures.delete(oldest);
    }
    const record = {
      id,
      slot,
      source: 'adb',
      deviceName: this._deviceName(slot, conn),
      path: remotePath,
      fileName: name,
      kind,
      kindLabel,
      type: 0,
      size: Number(size) || buffer.length,
      width: 0,
      height: 0,
      isLivePhoto: false,
      thumbBuffer: buffer,
      thumbContentType: name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg',
      savedPath: '',
      isTest: false,
      time: new Date(now).toISOString(),
    };
    this._pictures.set(id, record);
    const publicItem = this._toPublicPicture(record);
    this._addHistory(publicItem);
    this.onLog('info', `ADB 图片接力 (${record.deviceName}): [${kindLabel}] ${name}`);
    this.emit('picture', publicItem);

    if (
      !/\/Pictures\/vivo-connect\//i.test(String(remotePath).replace(/\\/g, '/')) &&
      this.clipboardSync &&
      typeof this.clipboardSync.shouldAutoSyncIncomingImage === 'function' &&
      this.clipboardSync.shouldAutoSyncIncomingImage(slot) &&
      typeof this.clipboardSync.applyIncomingDeviceImage === 'function'
    ) {
      this.clipboardSync.applyIncomingDeviceImage(slot, {
        buffer,
        mimeType: record.thumbContentType || 'image/jpeg',
        fileName: name,
        source: 'adb-picture',
      }).catch((err) => {
        this.onLog('warn', `自动同步 ADB 图片到剪贴板失败 (${name}): ${(err && err.message) || err}`);
      });
    }
    return publicItem;
  }

  ingestAdbCallState(slot, conn, { callState = 0, number = '' } = {}) {
    if (!this.config.phoneCall) return null;
    if (!this.isDeviceEnabled(slot)) return null;
    const now = Date.now();
    const prev = this.activeCalls.get(slot);
    if (callState === 0) {
      if (prev) {
        const ended = {
          ...prev,
          callState: CALL_STATE.DISCONNECTED,
          statusText: '通话已结束',
          ended: true,
          updatedAt: now,
        };
        this.activeCalls.delete(slot);
        this.emit('call', ended);
        return ended;
      }
      return null;
    }
    const check = evaluateRelaySuppression(this.config, { type: 'call' });
    if (check.suppressed) {
      this.onLog('info', `已拦截 ADB 来电接力 (${slot}): ${check.detail}`);
      return null;
    }
    const mappedState = callState === 1 ? CALL_STATE.RINGING : CALL_STATE.ACTIVE;
    const callObj = {
      ...(prev || {}),
      slot,
      source: 'adb',
      deviceName: this._deviceName(slot, conn),
      phoneNumber: number || (prev && prev.phoneNumber) || '未知号码',
      contactName: (prev && prev.contactName) || '',
      callState: mappedState,
      statusText: callState === 1 ? '手机来电（ADB 仅支持接听/挂断，语音仍在手机端）' : '通话中（手机端音频）',
      muted: Boolean(prev && prev.muted),
      ended: false,
      connectedAt: mappedState === CALL_STATE.ACTIVE ? ((prev && prev.connectedAt) || now) : null,
      updatedAt: now,
    };
    this.activeCalls.set(slot, callObj);
    if (!prev || prev.callState !== mappedState) {
      this._addHistory({
        id: `adb_call_${now}_${Math.random().toString(16).slice(2, 6)}`,
        type: 'call',
        slot,
        deviceName: callObj.deviceName,
        phoneNumber: callObj.phoneNumber,
        contactName: callObj.contactName,
        statusText: callObj.statusText,
        time: new Date(now).toISOString(),
      });
    }
    this.emit('call', { ...callObj });
    return callObj;
  }

  async _handlePicture(slot, conn, data) {
    if (!this.config.picture) return;
    if (!data || typeof data !== 'object') return;
    const remotePath = String(data.path || '').trim();
    if (!remotePath) return;
    const check = evaluateRelaySuppression(this.config, { type: 'picture' });
    if (check.suppressed) {
      this.onLog('info', `已拦截图片接力 (${slot}): ${check.detail}`);
      return;
    }

    const now = Date.now();
    const dedupeKey = `${slot}:${remotePath}`;
    const prevTs = this._recentPicKeys.get(dedupeKey) || 0;
    if (now - prevTs < 15000) return;
    this._recentPicKeys.set(dedupeKey, now);
    if (this._recentPicKeys.size > 100) {
      for (const [k, ts] of this._recentPicKeys.entries()) {
        if (now - ts > 30000) this._recentPicKeys.delete(k);
      }
    }

    if (this.pictureThumbDelayMs > 0 && !data.isTest) {
      await new Promise((r) => setTimeout(r, this.pictureThumbDelayMs));
    }

    const width = Number(data.width) || 300;
    const height = Number(data.height) || 666;
    const thumbWidth = 320;
    const thumbHeight = Math.max(120, Math.ceil(thumbWidth / (width / Math.max(1, height))));
    const fileName = path.basename(remotePath) || `vivo_${now}.jpg`;
    const { kind, label: kindLabel } = inferPictureKind(remotePath, data.type);

    let thumbBuffer = null;
    let thumbContentType = 'image/jpeg';

    if (data.isTest) {
      thumbBuffer = Buffer.from(buildSyntheticPngDataUrl(kindLabel), 'base64');
      thumbContentType = 'image/png';
    } else if (conn && conn.status === 'connected') {
      const thumbPath = `/pc_file_manager/thumb?fileUri=${encodeURIComponent(remotePath)}&width=${thumbWidth}&height=${thumbHeight}`;
      const retryDelayMs = this.pictureThumbDelayMs > 0 ? Math.min(Math.max(this.pictureThumbDelayMs, 500), 800) : 0;
      let lastErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await this._fetchDeviceBinary(conn, thumbPath, 10000);
          if (!isLikelyImageBuffer(res.buffer)) {
            throw new Error('缩略图响应不是有效图片数据');
          }
          thumbBuffer = res.buffer;
          thumbContentType = res.contentType.includes('image') ? res.contentType : 'image/jpeg';
          break;
        } catch (err) {
          lastErr = err;
          if (attempt < 2 && retryDelayMs > 0) {
            await new Promise((r) => setTimeout(r, retryDelayMs));
          }
        }
      }
      if (!thumbBuffer) {
        try {
          const full = await this._fetchDeviceBinary(
            conn,
            `/download/down_files?path=${encodeURIComponent(remotePath)}`,
            12000
          );
          if (!isLikelyImageBuffer(full.buffer)) {
            throw new Error('原图响应不是有效图片数据');
          }
          thumbBuffer = full.buffer;
          thumbContentType = full.contentType.includes('image') ? full.contentType : 'image/jpeg';
        } catch (err2) {
          this.onLog('warn', `图片接力下载缩略图失败 (${fileName}): ${err2.message || (lastErr && lastErr.message) || ''}`);
          return;
        }
      }
    } else {
      return;
    }

    const id = `pic_${now}_${Math.random().toString(16).slice(2, 6)}`;
    if (this._pictures.size >= 25) {
      const oldest = this._pictures.keys().next().value;
      if (oldest) this._pictures.delete(oldest);
    }

    const record = {
      id,
      slot,
      deviceName: this._deviceName(slot, conn),
      path: remotePath,
      fileName,
      kind,
      kindLabel,
      type: Number(data.type) || 0,
      size: Number(data.size) || 0,
      width,
      height,
      isLivePhoto: Boolean(data.isLivePhoto),
      thumbBuffer,
      thumbContentType,
      savedPath: '',
      isTest: Boolean(data.isTest),
      time: new Date(now).toISOString(),
    };
    this._pictures.set(id, record);

    const publicItem = this._toPublicPicture(record);
    this._addHistory(publicItem);
    this.onLog('info', `图片接力 (${record.deviceName}): [${kindLabel}] ${fileName}`);
    this.emit('picture', publicItem);

    const normPicPath = String((data && data.path) || '').replace(/\\/g, '/');
    const isFromPcUploadDir = /\/Pictures\/vivo-connect\//i.test(normPicPath);
    if (
      !data.isTest &&
      !isFromPcUploadDir &&
      this.clipboardSync &&
      typeof this.clipboardSync.shouldAutoSyncIncomingImage === 'function' &&
      this.clipboardSync.shouldAutoSyncIncomingImage(slot)
    ) {
      this.downloadPictureFull(id)
        .then(({ buffer, contentType, fileName: fullName }) => this.clipboardSync.applyIncomingDeviceImage(slot, {
          buffer,
          mimeType: contentType || thumbContentType || 'image/jpeg',
          width,
          height,
          fileName: fullName || fileName,
          source: 'picture-relay',
        }))
        .catch((err) => {
          this.onLog('warn', `自动同步接力图片到剪贴板失败 (${fileName}): ${err.message || err}`);
        });
    }
  }

  _toPublicPicture(rec) {
    return {
      id: rec.id,
      type: 'picture',
      slot: rec.slot,
      deviceName: rec.deviceName,
      path: rec.path,
      fileName: rec.fileName,
      kind: rec.kind,
      kindLabel: rec.kindLabel,
      pictureType: rec.type,
      size: rec.size,
      width: rec.width,
      height: rec.height,
      isLivePhoto: rec.isLivePhoto,
      thumbUrl: `/api/relay/picture/${encodeURIComponent(rec.id)}/thumb`,
      savedPath: rec.savedPath || '',
      time: rec.time,
      isTest: rec.isTest,
    };
  }

  getPictureThumb(id) {
    const rec = this._pictures.get(String(id || '').trim());
    if (!rec || !rec.thumbBuffer) return null;
    return { buffer: rec.thumbBuffer, contentType: rec.thumbContentType || 'image/jpeg', fileName: rec.fileName };
  }

  async downloadPictureFull(id) {
    const rec = this._pictures.get(String(id || '').trim());
    if (!rec) {
      throw new Error('图片记录不存在或已过期');
    }
    if (rec.isTest || rec.source === 'adb') {
      return {
        buffer: rec.thumbBuffer,
        contentType: rec.thumbContentType || 'image/jpeg',
        fileName: rec.fileName,
        rec,
      };
    }
    const conn = this._getConnector(rec.slot);
    if (!conn || conn.status !== 'connected') {
      if (rec.thumbBuffer) {
        return { buffer: rec.thumbBuffer, contentType: rec.thumbContentType, fileName: rec.fileName, rec };
      }
      throw new Error('设备未连接，无法下载原图');
    }
    const res = await this._fetchDeviceBinary(
      conn,
      `/download/down_files?path=${encodeURIComponent(rec.path)}`,
      20000
    );
    const rawCt = String(res.contentType || '').split(';')[0].trim().toLowerCase();
    const safeCt = /^image\/(png|jpeg|jpg|webp|gif|bmp)$/.test(rawCt) ? (rawCt === 'image/jpg' ? 'image/jpeg' : rawCt) : 'image/jpeg';
    return {
      buffer: res.buffer,
      contentType: safeCt,
      fileName: rec.fileName,
      rec,
    };
  }

  async copyPicture(id) {
    const { buffer, fileName } = await this.downloadPictureFull(id);
    const ok = Boolean(this.writeImage(buffer));
    if (!ok) {
      throw new Error('写入系统剪贴板图片失败');
    }
    if (this.clipboardSync && typeof this.clipboardSync.suppressNextImageEcho === 'function') {
      this.clipboardSync.suppressNextImageEcho();
    }
    this.onLog('info', `已复制接力图片到剪贴板: ${fileName} (${buffer.length} bytes)`);
    return { ok: true, fileName, size: buffer.length };
  }

  async savePicture(id, { targetPath = '' } = {}) {
    const { buffer, fileName, rec } = await this.downloadPictureFull(id);
    let destPath = String(targetPath || '').trim();
    if (!destPath) {
      const baseDir = this.getReceiveDir() || process.cwd();
      fs.mkdirSync(baseDir, { recursive: true });
      destPath = makeUniqueFilePath(baseDir, fileName);
    } else {
      if (/^\\\\|^\/\//.test(destPath) || destPath.includes('\0')) {
        throw new Error('拒绝保存到网络 UNC 或非法路径');
      }
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
    }
    await fs.promises.writeFile(destPath, buffer);
    rec.savedPath = destPath;
    const histItem = this.history.find((h) => h.id === rec.id);
    if (histItem) histItem.savedPath = destPath;
    this.onLog('info', `已保存接力图片: ${destPath} (${buffer.length} bytes)`);
    this.emit('picture-updated', this._toPublicPicture(rec));
    return { ok: true, savedPath: destPath, fileName: path.basename(destPath), size: buffer.length };
  }

  triggerTestEvent(type) {
    const t = String(type || '').trim();
    const slot = Object.keys(this.connectors).find((s) => this.connectors[s] && this.connectors[s].status === 'connected') || 'phone';
    const conn = this.connectors[slot] || null;
    if (t === 'call') {
      const check = evaluateRelaySuppression(this.config, { type: 'call' });
      if (check.suppressed) return { ok: true, type: 'call', suppressed: true, reason: check.reason, detail: check.detail };
      this._handleTelecomInfo(slot, conn, {
        number: '13800138000',
        name: '测试来电',
        location: '广东深圳',
        sim: 1,
        callState: CALL_STATE.RINGING,
        isMuted: false,
        isTest: true,
      });
      return { ok: true, type: 'call' };
    }
    if (t === 'verify-code') {
      const check = evaluateRelaySuppression(this.config, { type: 'verify-code' });
      if (check.suppressed) return { ok: true, type: 'verify-code', suppressed: true, reason: check.reason, detail: check.detail };
      this._handleVerifyCode(slot, conn, {
        smsCode: String(Math.floor(100000 + Math.random() * 900000)),
        smsSign: 'vivo账号',
        isTest: true,
      });
      return { ok: true, type: 'verify-code' };
    }
    if (t === 'notification') {
      const testTitle = '测试联系人';
      const testContent = '这是一条手机端通知接力测试消息';
      const check = evaluateRelaySuppression(this.config, { type: 'notification', appName: '微信', packageName: 'com.tencent.mm', title: testTitle, content: testContent });
      if (check.suppressed) {
        this._recordSeenApp('com.tencent.mm', '微信');
        return { ok: true, type: 'notification', suppressed: true, reason: check.reason, detail: check.detail };
      }
      this._handleNotification(slot, conn, {
        appName: '微信',
        packageName: 'com.tencent.mm',
        title: testTitle,
        content: testContent,
        pendingIntentId: 'test-intent-1',
        isTest: true,
      });
      return { ok: true, type: 'notification' };
    }
    if (t === 'picture') {
      const check = evaluateRelaySuppression(this.config, { type: 'picture' });
      if (check.suppressed) return { ok: true, type: 'picture', suppressed: true, reason: check.reason, detail: check.detail };
      this._handlePicture(slot, conn, {
        path: `/storage/emulated/0/Pictures/Screenshots/Screenshot_test_${Date.now()}.png`,
        type: 1,
        size: 245760,
        width: 1260,
        height: 2800,
        isLivePhoto: false,
        isTest: true,
      });
      return { ok: true, type: 'picture' };
    }
    throw new Error(`未知测试类型: ${t}`);
  }

  getStatus() {
    const activeCalls = {};
    for (const [slot, call] of this.activeCalls.entries()) {
      activeCalls[slot] = { ...call };
    }
    return {
      config: this.getConfig(),
      activeCalls,
      history: this.history.slice(),
      verifyCodes: this._getActiveVerifyCodes(),
      seenApps: this.getSeenApps(),
      dndActive: this.isDndActive(),
    };
  }

  stop() {
    for (const timer of this._connectConfigTimers.values()) {
      clearTimeout(timer);
    }
    this._connectConfigTimers.clear();
    for (const slot of Array.from(this._callControls.keys())) {
      this._cleanupCallSession(slot, false);
    }
    for (const slot of Array.from(this._callAudioBridges.keys())) {
      this._cleanupCallSession(slot, false);
    }
  }
}

module.exports = {
  TaskRelayManager,
  HANDOFF_PC_ACTION,
  TELECOM_EVENT,
  CALL_STATE,
  DEFAULT_RELAY_CONFIG,
  VALID_APP_FILTER_MODES,
  normalizeTimeHHMM,
  normalizeAppFilterList,
  normalizeKeywordMuteList,
  isWithinDndSchedule,
  isDndActiveNow,
  matchesAppFilterRule,
  evaluateRelaySuppression,
  buildPcConfigPayload,
  extractAdtsPayload,
  isLikelyImageBuffer,
  callStateLabel,
};
