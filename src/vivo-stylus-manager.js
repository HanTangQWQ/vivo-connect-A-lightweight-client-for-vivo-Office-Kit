'use strict';

const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const STYLUS_GESTURES = Object.freeze([
  { id: 'btn1_single', label: '主按键 · 单击', hint: '靠近笔尖' },
  { id: 'btn1_double', label: '主按键 · 双击', hint: '靠近笔尖' },
  { id: 'btn1_long', label: '主按键 · 长按', hint: '靠近笔尖' },
  { id: 'btn2_single', label: '副按键 · 单击', hint: '远离笔尖' },
  { id: 'btn2_double', label: '副按键 · 双击', hint: '远离笔尖' },
  { id: 'btn2_long', label: '副按键 · 长按', hint: '远离笔尖' },
]);

const STYLUS_BUTTON_CODES = Object.freeze({
  // Live-verified iQOO Pencil 2s codes on GATT characteristic 165b0004
  0x20: 'release',
  0x21: 'btn1_single',
  0x22: 'btn2_single',
  0x23: 'btn1_double',
  0x24: 'btn2_double',
  0x25: 'btn1_long',
  0x26: 'btn2_long',
  // Legacy APK aliases (older vivo Pencil models)
  0x11: 'btn1_single',
  0x10: 'btn2_single',
  0x19: 'btn1_long',
  0x18: 'btn2_long',
  0x1a: 'btn2_double',
  0x33: 'btn1_long',
});

const STYLUS_ACTIONS = Object.freeze({
  none: { label: '无动作', winSpec: '', mirrorAction: '' },
  next_page: { label: '下一页 (PageDown)', winSpec: 'KEY:PAGEDOWN', mirrorAction: 'next_page' },
  prev_page: { label: '上一页 (PageUp)', winSpec: 'KEY:PAGEUP', mirrorAction: 'prev_page' },
  arrow_right: { label: '右方向键 (→)', winSpec: 'KEY:RIGHT', mirrorAction: 'right' },
  arrow_left: { label: '左方向键 (←)', winSpec: 'KEY:LEFT', mirrorAction: 'left' },
  arrow_down: { label: '下方向键 (↓)', winSpec: 'KEY:DOWN', mirrorAction: 'down' },
  arrow_up: { label: '上方向键 (↑)', winSpec: 'KEY:UP', mirrorAction: 'up' },
  scroll_down: { label: '向下滚动', winSpec: 'WHEEL:-240', mirrorAction: 'scroll_down' },
  scroll_up: { label: '向上滚动', winSpec: 'WHEEL:240', mirrorAction: 'scroll_up' },
  ppt_start_current: { label: 'PPT 从当前页放映 (Shift+F5)', winSpec: 'KEY:SHIFT+F5', mirrorAction: '' },
  ppt_start: { label: 'PPT 从头放映 (F5)', winSpec: 'KEY:F5', mirrorAction: '' },
  ppt_black: { label: 'PPT 黑屏 (B)', winSpec: 'KEY:B', mirrorAction: '' },
  ppt_white: { label: 'PPT 白屏 (W)', winSpec: 'KEY:W', mirrorAction: '' },
  ppt_laser: { label: 'PPT 激光笔 (Ctrl+L)', winSpec: 'KEY:CTRL+L', mirrorAction: '' },
  esc: { label: '退出 / 返回 (Esc)', winSpec: 'KEY:ESC', mirrorAction: 'back' },
  space: { label: '空格 / 暂停 (Space)', winSpec: 'KEY:SPACE', mirrorAction: 'space' },
  enter: { label: '回车 / 确认 (Enter)', winSpec: 'KEY:ENTER', mirrorAction: 'enter' },
  browser_back: { label: '后退 (Alt+←)', winSpec: 'KEY:ALT+LEFT', mirrorAction: 'back' },
  browser_forward: { label: '前进 (Alt+→)', winSpec: 'KEY:ALT+RIGHT', mirrorAction: '' },
  media_play_pause: { label: '播放 / 暂停', winSpec: 'KEY:MEDIA_PLAY_PAUSE', mirrorAction: 'play_pause' },
  media_next: { label: '下一曲', winSpec: 'KEY:MEDIA_NEXT', mirrorAction: 'media_next' },
  media_prev: { label: '上一曲', winSpec: 'KEY:MEDIA_PREV', mirrorAction: 'media_prev' },
  volume_up: { label: '音量加', winSpec: 'KEY:VOLUME_UP', mirrorAction: 'vol_up' },
  volume_down: { label: '音量减', winSpec: 'KEY:VOLUME_DOWN', mirrorAction: 'vol_down' },
  screenshot: { label: '截屏 (Win+Shift+S)', winSpec: 'KEY:WIN+SHIFT+S', mirrorAction: 'screenshot' },
  mirror_home: { label: '返回桌面 (投屏)', winSpec: '', mirrorAction: 'home' },
  mirror_fullscreen: { label: '投屏全屏切换 (F11)', winSpec: 'KEY:F11', mirrorAction: 'fullscreen' },
  overlay_laser: { label: '开关屏幕激光红点', winSpec: '', mirrorAction: '', internalAction: 'overlay_laser' },
  overlay_spotlight: { label: '开关屏幕聚光灯', winSpec: '', mirrorAction: '', internalAction: 'overlay_spotlight' },
  overlay_timer: { label: '开关演讲计时器', winSpec: '', mirrorAction: '', internalAction: 'overlay_timer' },
  imu_recenter: { label: '隔空指针回中 (IMU)', winSpec: '', mirrorAction: '', internalAction: 'imu_recenter' },
});

const STYLUS_PRESSURE_GESTURES = Object.freeze([
  { id: 'pinch_single', label: '笔杆捏合 · 单击', code: 0x01 },
  { id: 'pinch_double', label: '笔杆捏合 · 双击', code: 0x02 },
  { id: 'pinch_long', label: '笔杆捏合 · 长按', code: 0x40 },
]);

const STYLUS_PRESSURE_CODES = Object.freeze({
  0x01: 'pinch_single',
  0x02: 'pinch_double',
  0x40: 'pinch_long',
});

const DEFAULT_APP_PROFILE_RULES = Object.freeze([
  { process: 'powerpnt', preset: 'ppt', label: 'PowerPoint' },
  { process: 'wpp', preset: 'ppt', label: 'WPS 演示' },
  { process: 'chrome', preset: 'browse', label: 'Chrome' },
  { process: 'msedge', preset: 'browse', label: 'Edge' },
  { process: 'firefox', preset: 'browse', label: 'Firefox' },
  { process: 'sumatrapdf', preset: 'browse', label: 'SumatraPDF' },
  { process: 'acrobat', preset: 'browse', label: 'Adobe Acrobat' },
  { process: 'wps', preset: 'browse', label: 'WPS 文档' },
  { process: 'cloudmusic', preset: 'media', label: '网易云音乐' },
  { process: 'qqmusic', preset: 'media', label: 'QQ 音乐' },
  { process: 'potplayermini64', preset: 'media', label: 'PotPlayer' },
  { process: 'vlc', preset: 'media', label: 'VLC 播放器' },
]);

const DEFAULT_PRESSURE_BINDINGS = Object.freeze({
  pinch_single: 'overlay_laser',
  pinch_double: 'overlay_spotlight',
  pinch_long: 'none',
});

function normalizeProcessName(raw) {
  return String(raw || '').trim().toLowerCase().replace(/\.exe$/i, '').slice(0, 64);
}

function normalizeAppProfileRules(raw) {
  if (!Array.isArray(raw)) return DEFAULT_APP_PROFILE_RULES.map((r) => ({ ...r }));
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const proc = normalizeProcessName(item.process);
    const preset = VALID_PRESETS.has(item.preset) ? item.preset : '';
    if (!proc || !preset || seen.has(proc)) continue;
    seen.add(proc);
    out.push({
      process: proc,
      preset,
      label: String(item.label || proc).trim().slice(0, 40) || proc,
    });
    if (out.length >= 48) break;
  }
  return out;
}

function normalizePressureBindings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const pg of STYLUS_PRESSURE_GESTURES) {
    out[pg.id] = normalizeActionId(src[pg.id] !== undefined ? src[pg.id] : DEFAULT_PRESSURE_BINDINGS[pg.id], 'none');
  }
  return out;
}

function decodeStylusPressureCode(code) {
  const n = Number(code);
  if (!Number.isInteger(n)) return '';
  return Object.prototype.hasOwnProperty.call(STYLUS_PRESSURE_CODES, n) ? STYLUS_PRESSURE_CODES[n] : '';
}

function detectStylusCapabilities({ name = '', model = '', hasPressureChar = false, hasImuService = false } = {}) {
  const tag = `${String(model || '').trim()} ${String(name || '').trim()}`.toLowerCase();
  if (tag.includes('2s') || tag.includes('air') || tag.includes('pencil2 nv')) {
    return { supportsMotor: false, supportsPressure: false, supportsImu: false };
  }
  if (tag.includes('pencil3') || tag.includes('pencil 3')) {
    return { supportsMotor: true, supportsPressure: true, supportsImu: true };
  }
  if (tag.includes('pencil2') || tag.includes('pencil 2') || /\biqoo pencil\b/.test(tag)) {
    return { supportsMotor: true, supportsPressure: Boolean(hasPressureChar), supportsImu: true };
  }
  return {
    supportsMotor: false,
    supportsPressure: Boolean(hasPressureChar),
    supportsImu: Boolean(hasImuService),
  };
}

const STYLUS_PRESETS = Object.freeze({
  ppt: {
    label: 'PPT 演示',
    bindings: Object.freeze({
      btn1_single: 'next_page',
      btn2_single: 'prev_page',
      btn1_double: 'ppt_start_current',
      btn2_double: 'esc',
      btn1_long: 'ppt_black',
      btn2_long: 'ppt_laser',
    }),
  },
  browse: {
    label: '应用翻页',
    bindings: Object.freeze({
      btn1_single: 'next_page',
      btn2_single: 'prev_page',
      btn1_double: 'scroll_down',
      btn2_double: 'scroll_up',
      btn1_long: 'browser_forward',
      btn2_long: 'browser_back',
    }),
  },
  media: {
    label: '影音控制',
    bindings: Object.freeze({
      btn1_single: 'media_play_pause',
      btn2_single: 'media_next',
      btn1_double: 'volume_up',
      btn2_double: 'volume_down',
      btn1_long: 'media_prev',
      btn2_long: 'esc',
    }),
  },
  custom: {
    label: '自定义',
    bindings: null,
  },
});

const VALID_PRESETS = new Set(Object.keys(STYLUS_PRESETS));
const VALID_MIRROR_FLIP_MODES = new Set(['swipe_vertical', 'swipe_horizontal', 'keycode']);
const RECONNECT_BACKOFF_MS = Object.freeze([3000, 5000, 8000, 12000]);

const STYLUS_DEMO_MODELS = Object.freeze({
  vivo_pencil3: Object.freeze({
    id: 'vivo_pencil3',
    label: 'vivo Pencil3（旗舰：马达 + 压感 + IMU）',
    mac: 'DEMO:54:59:00:00:01',
    name: 'vivo Pencil3',
    model: 'vivo Pencil3',
    serial: 'DEMO-VP3-0001',
    firmwareVersion: '2.1.6',
    hardwareVersion: 'HW3.0',
    manufacturer: 'vivo',
    batteryLevel: 88,
    charging: false,
    voltageMv: 4180,
    tempC: 27,
    hasImuService: true,
    hasPressureChar: true,
  }),
  iqoo_pencil3: Object.freeze({
    id: 'iqoo_pencil3',
    label: 'iQOO Pencil3（旗舰：马达 + 压感 + IMU）',
    mac: 'DEMO:54:59:00:00:02',
    name: 'iQOO Pencil3',
    model: 'iQOO Pencil3',
    serial: 'DEMO-IP3-0002',
    firmwareVersion: '2.1.4',
    hardwareVersion: 'HW3.0',
    manufacturer: 'iQOO',
    batteryLevel: 92,
    charging: false,
    voltageMv: 4205,
    tempC: 26,
    hasImuService: true,
    hasPressureChar: true,
  }),
  vivo_pencil2: Object.freeze({
    id: 'vivo_pencil2',
    label: 'vivo Pencil2（马达 + IMU 隔空指针）',
    mac: 'DEMO:54:59:00:00:03',
    name: 'vivo Pencil2',
    model: 'vivo Pencil2',
    serial: 'DEMO-VP2-0003',
    firmwareVersion: '1.5.2',
    hardwareVersion: 'HW2.0',
    manufacturer: 'vivo',
    batteryLevel: 76,
    charging: false,
    voltageMv: 4090,
    tempC: 28,
    hasImuService: true,
    hasPressureChar: false,
  }),
  iqoo_pencil2s: Object.freeze({
    id: 'iqoo_pencil2s',
    label: 'iQOO Pencil 2s（双实体按键）',
    mac: 'DEMO:54:59:00:00:04',
    name: 'iQOO Pencil 2s',
    model: 'iQOO Pencil 2s',
    serial: 'DEMO-IP2S-0004',
    firmwareVersion: '1.0.18',
    hardwareVersion: 'HW1.0',
    manufacturer: 'Maxeye',
    batteryLevel: 99,
    charging: false,
    voltageMv: 4230,
    tempC: 25,
    hasImuService: false,
    hasPressureChar: false,
  }),
  third_party_ble: Object.freeze({
    id: 'third_party_ble',
    label: '第三方 BLE 翻页笔（自助学习演示）',
    mac: 'DEMO:54:59:00:00:05',
    name: 'Generic BLE Pen',
    model: 'BLE-Presenter-Pro',
    serial: 'DEMO-3P-0005',
    firmwareVersion: '1.0.0',
    hardwareVersion: 'REV-A',
    manufacturer: 'Generic BLE',
    batteryLevel: 85,
    charging: false,
    voltageMv: 3980,
    tempC: 26,
    hasImuService: false,
    hasPressureChar: false,
  }),
});

const VIVO_BUTTON_CHAR_UUID = '165b0004-b5a3-f393-e0a9-e50e24dcca9e';
const DEFAULT_VIVO_SUBSCRIBED_CHARS = new Set([
  '165b0002-b5a3-f393-e0a9-e50e24dcca9e',
  '165b0003-b5a3-f393-e0a9-e50e24dcca9e',
  '165b0004-b5a3-f393-e0a9-e50e24dcca9e',
  '165b0006-b5a3-f393-e0a9-e50e24dcca9e',
]);
const DEFAULT_IGNORED_LEARN_CHARS = Object.freeze([
  '165b0006-b5a3-f393-e0a9-e50e24dcca9e',
]);
const DEFAULT_IGNORED_LEARN_PAYLOADS = Object.freeze([
  '165b0004-b5a3-f393-e0a9-e50e24dcca9e:20',
]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeUuid(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return UUID_RE.test(s) ? s : '';
}

function normalizeHexPayload(raw) {
  const cleaned = String(raw || '').trim().replace(/^0x/i, '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (!cleaned || cleaned.length % 2 !== 0 || cleaned.length > 64) return '';
  return cleaned;
}

function normalizeLearnedGesture(raw, idx = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const charUuid = normalizeUuid(raw.charUuid || raw.char);
  const matchHex = normalizeHexPayload(raw.matchHex || raw.hex);
  if (!charUuid || !matchHex) return null;
  const rawId = String(raw.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  const id = rawId && rawId.startsWith('learned_')
    ? rawId.slice(0, 64)
    : `learned_${charUuid.slice(0, 8)}_${matchHex}_${idx}`;
  const label = String(raw.label || '').trim().slice(0, 48) || `自定义按键 (${matchHex})`;
  const releaseHex = normalizeHexPayload(raw.releaseHex || '');
  const action = normalizeActionId(raw.action, 'none');
  return { id, label, charUuid, matchHex, releaseHex, action };
}

function normalizeLearnedGestures(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < rawList.length && out.length < 64; i += 1) {
    const item = normalizeLearnedGesture(rawList[i], i);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function normalizeIgnoredChars(raw) {
  if (!Array.isArray(raw)) return [...DEFAULT_IGNORED_LEARN_CHARS];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const u = normalizeUuid(item);
    if (u && !seen.has(u)) {
      seen.add(u);
      out.push(u);
    }
    if (out.length >= 32) break;
  }
  return out;
}

function normalizeIgnoredPayloads(raw) {
  if (!Array.isArray(raw)) return [...DEFAULT_IGNORED_LEARN_PAYLOADS];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const s = String(item || '').trim();
    const sep = s.lastIndexOf(':');
    if (sep <= 0) continue;
    const u = normalizeUuid(s.slice(0, sep));
    const h = normalizeHexPayload(s.slice(sep + 1));
    if (!u || !h) continue;
    const key = `${u}:${h}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
    if (out.length >= 64) break;
  }
  return out;
}

const HOTKEY_MODIFIERS = Object.freeze(['CTRL', 'SHIFT', 'ALT', 'WIN']);
const HOTKEY_MOD_ORDER = new Map(HOTKEY_MODIFIERS.map((m, i) => [m, i]));
const HOTKEY_TOKEN_ALIASES = Object.freeze({
  CONTROL: 'CTRL',
  META: 'WIN',
  SUPER: 'WIN',
  ESCAPE: 'ESC',
  RETURN: 'ENTER',
  PGUP: 'PAGEUP',
  PRIOR: 'PAGEUP',
  PGDN: 'PAGEDOWN',
  NEXT: 'PAGEDOWN',
  DEL: 'DELETE',
  CAPSLOCK: 'CAPS_LOCK',
  NUMLOCK: 'NUM_LOCK',
  SCROLLLOCK: 'SCROLL_LOCK',
  PRINTSCREEN: 'PRINT_SCREEN',
  SNAPSHOT: 'PRINT_SCREEN',
  CONTEXTMENU: 'APPS',
  SEMICOLON: 'OEM_1',
  EQUAL: 'OEM_PLUS',
  COMMA: 'OEM_COMMA',
  MINUS: 'OEM_MINUS',
  PERIOD: 'OEM_PERIOD',
  SLASH: 'OEM_2',
  BACKQUOTE: 'OEM_3',
  BRACKETLEFT: 'OEM_4',
  BACKSLASH: 'OEM_5',
  BRACKETRIGHT: 'OEM_6',
  QUOTE: 'OEM_7',
});

const HOTKEY_TOKEN_LABELS = Object.freeze({
  CTRL: 'Ctrl',
  SHIFT: 'Shift',
  ALT: 'Alt',
  WIN: 'Win',
  PAGEDOWN: 'PageDown',
  PAGEUP: 'PageUp',
  LEFT: '←',
  RIGHT: '→',
  UP: '↑',
  DOWN: '↓',
  HOME: 'Home',
  END: 'End',
  INSERT: 'Insert',
  DELETE: 'Delete',
  ESC: 'Esc',
  SPACE: 'Space',
  ENTER: 'Enter',
  TAB: 'Tab',
  BACKSPACE: 'Backspace',
  CAPS_LOCK: 'CapsLock',
  NUM_LOCK: 'NumLock',
  SCROLL_LOCK: 'ScrollLock',
  PRINT_SCREEN: 'PrtSc',
  PAUSE: 'Pause',
  APPS: 'Menu',
  MULTIPLY: 'Num *',
  ADD: 'Num +',
  SUBTRACT: 'Num -',
  DECIMAL: 'Num .',
  DIVIDE: 'Num /',
  OEM_1: ';',
  OEM_PLUS: '=',
  OEM_COMMA: ',',
  OEM_MINUS: '-',
  OEM_PERIOD: '.',
  OEM_2: '/',
  OEM_3: '`',
  OEM_4: '[',
  OEM_5: '\\',
  OEM_6: ']',
  OEM_7: "'",
  MEDIA_PLAY_PAUSE: '播放/暂停',
  MEDIA_NEXT: '下一曲',
  MEDIA_PREV: '上一曲',
  MEDIA_STOP: '停止',
  VOLUME_UP: '音量+',
  VOLUME_DOWN: '音量-',
  VOLUME_MUTE: '静音',
});

const SUPPORTED_HOTKEY_TOKENS = new Set([
  ...Object.keys(HOTKEY_TOKEN_LABELS),
  ...Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)),
  ...Array.from({ length: 10 }, (_, i) => String(i)),
  ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
  ...Array.from({ length: 10 }, (_, i) => `NUMPAD${i}`),
]);

const SINGLE_HOTKEY_MIRROR_MAP = Object.freeze({
  PAGEDOWN: 'next_page',
  PAGEUP: 'prev_page',
  LEFT: 'left',
  RIGHT: 'right',
  UP: 'up',
  DOWN: 'down',
  ESC: 'back',
  SPACE: 'space',
  ENTER: 'enter',
  F11: 'fullscreen',
  MEDIA_PLAY_PAUSE: 'play_pause',
  MEDIA_NEXT: 'media_next',
  MEDIA_PREV: 'media_prev',
  VOLUME_UP: 'vol_up',
  VOLUME_DOWN: 'vol_down',
});

function normalizeCustomHotkeyAction(raw) {
  const s = String(raw || '').trim();
  if (!/^hotkey:/i.test(s)) return '';
  const body = s.slice(7).trim();
  if (!body) return '';
  const parts = body.split('+').map((p) => p.trim().toUpperCase()).filter(Boolean);
  if (!parts.length) return '';

  const seen = new Set();
  const mods = [];
  const keys = [];
  for (const rawTok of parts) {
    const tok = HOTKEY_TOKEN_ALIASES[rawTok] || rawTok;
    const isHexVk = /^VK_0X[0-9A-F]{2}$/.test(tok) && tok !== 'VK_0X00' && tok !== 'VK_0XFF';
    if (!SUPPORTED_HOTKEY_TOKENS.has(tok) && !isHexVk) return '';
    if (seen.has(tok)) continue;
    seen.add(tok);
    if (HOTKEY_MOD_ORDER.has(tok)) mods.push(tok);
    else keys.push(tok);
    if (mods.length + keys.length >= 6) break;
  }
  mods.sort((a, b) => HOTKEY_MOD_ORDER.get(a) - HOTKEY_MOD_ORDER.get(b));
  const ordered = [...mods, ...keys];
  if (!ordered.length) return '';
  return `hotkey:${ordered.join('+')}`;
}

function formatHotkeyLabel(actionId) {
  const norm = normalizeCustomHotkeyAction(actionId);
  if (!norm) return '';
  return norm.slice(7).split('+').map((tok) => {
    if (Object.prototype.hasOwnProperty.call(HOTKEY_TOKEN_LABELS, tok)) {
      return HOTKEY_TOKEN_LABELS[tok];
    }
    if (/^NUMPAD(\d)$/.test(tok)) return `Num ${tok.slice(6)}`;
    if (/^VK_0X([0-9A-F]{2})$/.test(tok)) return `0x${tok.slice(5)}`;
    return tok;
  }).join(' + ');
}

function normalizeMac(raw) {
  const hex = String(raw || '').trim().replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (hex.length !== 12) return '';
  return hex.match(/.{2}/g).join(':');
}

function normalizeActionId(raw, fallback = 'none') {
  const id = String(raw || '').trim();
  if (Object.prototype.hasOwnProperty.call(STYLUS_ACTIONS, id)) return id;
  const hotkey = normalizeCustomHotkeyAction(id);
  if (hotkey) return hotkey;
  return fallback;
}

function normalizeBindings(raw, fallbackBindings = STYLUS_PRESETS.ppt.bindings) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const base = fallbackBindings && typeof fallbackBindings === 'object' ? fallbackBindings : STYLUS_PRESETS.ppt.bindings;
  const out = {};
  for (const g of STYLUS_GESTURES) {
    out[g.id] = normalizeActionId(src[g.id] !== undefined ? src[g.id] : base[g.id], 'none');
  }
  return out;
}

function normalizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const preset = VALID_PRESETS.has(src.preset) ? src.preset : 'ppt';
  const mirrorFlipMode = VALID_MIRROR_FLIP_MODES.has(src.mirrorFlipMode) ? src.mirrorFlipMode : 'swipe_vertical';
  const radiusNum = Number(src.overlaySpotlightRadius);
  const imuSensNum = Number(src.imuSensitivity);
  const motorNum = Number(src.motorMode);
  const pressNum = Number(src.pressureLevel);
  const vibNum = Number(src.vibrationIntensity);
  return {
    lastMac: normalizeMac(src.lastMac),
    lastName: String(src.lastName || '').trim().slice(0, 80),
    controlEnabled: src.controlEnabled !== false,
    autoReconnect: src.autoReconnect !== false,
    preset,
    customBindings: normalizeBindings(src.customBindings, STYLUS_PRESETS.ppt.bindings),
    mirrorLinkEnabled: src.mirrorLinkEnabled !== false,
    mirrorFlipMode,
    learnedGestures: normalizeLearnedGestures(src.learnedGestures),
    ignoredLearnChars: normalizeIgnoredChars(src.ignoredLearnChars),
    ignoredLearnPayloads: normalizeIgnoredPayloads(src.ignoredLearnPayloads),
    autoAppSwitchEnabled: Boolean(src.autoAppSwitchEnabled),
    appProfileRules: normalizeAppProfileRules(src.appProfileRules),
    overlaySpotlightRadius: Number.isFinite(radiusNum) ? Math.max(60, Math.min(280, Math.round(radiusNum))) : 120,
    imuPointerEnabled: Boolean(src.imuPointerEnabled),
    imuSensitivity: Number.isFinite(imuSensNum) ? Math.max(1, Math.min(10, Math.round(imuSensNum))) : 5,
    motorMode: Number.isInteger(motorNum) && motorNum >= 0 && motorNum <= 2 ? motorNum : 1,
    pressureLevel: Number.isInteger(pressNum) && pressNum >= 0 && pressNum <= 5 ? pressNum : 3,
    vibrationIntensity: Number.isFinite(vibNum) ? Math.max(0, Math.min(160, Math.round(vibNum))) : 80,
    hapticOnTrigger: Boolean(src.hapticOnTrigger),
    pressureBindings: normalizePressureBindings(src.pressureBindings),
  };
}

function decodeStylusButtonCode(code) {
  const n = Number(code);
  if (!Number.isInteger(n)) return '';
  return Object.prototype.hasOwnProperty.call(STYLUS_BUTTON_CODES, n)
    ? STYLUS_BUTTON_CODES[n]
    : '';
}

function resolveStylusActionSpec(actionId) {
  const id = normalizeActionId(actionId, 'none');
  if (id.startsWith('hotkey:')) {
    const combo = id.slice(7);
    const mirrorAction = (!combo.includes('+') && SINGLE_HOTKEY_MIRROR_MAP[combo]) ? SINGLE_HOTKEY_MIRROR_MAP[combo] : '';
    return {
      id,
      label: `自定义快捷键 (${formatHotkeyLabel(id)})`,
      winSpec: `KEY:${combo}`,
      mirrorAction,
      internalAction: '',
    };
  }
  const meta = STYLUS_ACTIONS[id];
  return {
    id,
    label: meta.label,
    winSpec: meta.winSpec,
    mirrorAction: meta.mirrorAction,
    internalAction: meta.internalAction || '',
  };
}

function resolveStylusHelperPath(explicitPath = '') {
  if (explicitPath) return explicitPath;
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'bt', 'vivo-stylus-helper.exe') : '',
    path.resolve(__dirname, '..', 'vendor', 'bt', 'vivo-stylus-helper.exe'),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[candidates.length - 1] || '';
}

class VivoStylusManager {
  constructor({
    configPath = '',
    helperPath = '',
    spawnFn = spawn,
    execFileFn = execFile,
    onLog = null,
    onStateChange = null,
    onGesture = null,
    onLearnEvent = null,
    onOverlayChange = null,
    onImuDelta = null,
    getFocusedMirrorSlot = null,
    onMirrorStylusAction = null,
    reconnectBackoffMs = RECONNECT_BACKOFF_MS,
  } = {}) {
    this.configPath = configPath || '';
    this.helperPath = resolveStylusHelperPath(helperPath);
    this._spawn = spawnFn;
    this._execFile = execFileFn;
    this._onLog = typeof onLog === 'function' ? onLog : null;
    this._onStateChange = typeof onStateChange === 'function' ? onStateChange : null;
    this._onGesture = typeof onGesture === 'function' ? onGesture : null;
    this._onLearnEvent = typeof onLearnEvent === 'function' ? onLearnEvent : null;
    this._onOverlayChange = typeof onOverlayChange === 'function' ? onOverlayChange : null;
    this._onImuDelta = typeof onImuDelta === 'function' ? onImuDelta : null;
    this._getFocusedMirrorSlot = typeof getFocusedMirrorSlot === 'function' ? getFocusedMirrorSlot : null;
    this._onMirrorStylusAction = typeof onMirrorStylusAction === 'function' ? onMirrorStylusAction : null;
    this._reconnectBackoffMs = Array.isArray(reconnectBackoffMs) && reconnectBackoffMs.length
      ? reconnectBackoffMs
      : RECONNECT_BACKOFF_MS;

    this.config = this._loadConfig();
    this.state = {
      connected: false,
      connecting: false,
      scanning: false,
      isDemo: false,
      demoModel: '',
      mac: this.config.lastMac || '',
      name: this.config.lastName || '',
      model: '',
      serial: '',
      firmwareVersion: '',
      hardwareVersion: '',
      manufacturer: '',
      batteryLevel: null,
      charging: false,
      moving: false,
      voltageMv: null,
      tempC: null,
      hasImuService: false,
      hasPressureChar: false,
      capabilities: detectStylusCapabilities({ name: this.config.lastName }),
      foregroundApp: { process: '', title: '', matchedPreset: '', matchedLabel: '' },
      overlay: {
        mode: 'off',
        timerRunning: false,
        timerStartedAt: 0,
        spotlightRadius: this.config.overlaySpotlightRadius,
        imuActive: false,
      },
      lastError: '',
      lastGesture: null,
      discoveredDevices: [],
      learn: {
        active: false,
        subscribedChars: [],
        events: [],
      },
    };

    this._child = null;
    this._lineBuf = '';
    this._manualDisconnect = false;
    this._stopped = false;
    this._reconnectTimer = null;
    this._reconnectAttempt = 0;
    this._demoImuTimer = null;
  }

  _clearDemoImuTimer() {
    if (this._demoImuTimer) {
      clearInterval(this._demoImuTimer);
      this._demoImuTimer = null;
    }
  }

  _log(level, message) {
    if (this._onLog) this._onLog(level, message);
  }

  _emitState() {
    if (this._onStateChange) this._onStateChange(this.getStatus());
  }

  _loadConfig() {
    if (!this.configPath) return normalizeConfig({});
    try {
      if (!fs.existsSync(this.configPath)) return normalizeConfig({});
      const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      return normalizeConfig(parsed);
    } catch (_) {
      return normalizeConfig({});
    }
  }

  _saveConfig() {
    if (!this.configPath) return;
    try {
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf8');
    } catch (_) {}
  }

  _isAvailable() {
    return Boolean(this.helperPath && fs.existsSync(this.helperPath));
  }

  _getEffectivePreset() {
    if (this.config.autoAppSwitchEnabled && this.state.foregroundApp && this.state.foregroundApp.matchedPreset) {
      if (VALID_PRESETS.has(this.state.foregroundApp.matchedPreset)) {
        return this.state.foregroundApp.matchedPreset;
      }
    }
    return this.config.preset;
  }

  _getEffectiveBindings() {
    const presetObj = STYLUS_PRESETS[this._getEffectivePreset()] || STYLUS_PRESETS.ppt;
    if (presetObj.bindings) return { ...presetObj.bindings };
    return normalizeBindings(this.config.customBindings, STYLUS_PRESETS.ppt.bindings);
  }

  _getOverlaySnapshot(extra = {}) {
    return {
      mode: this.state.overlay.mode,
      timerRunning: Boolean(this.state.overlay.timerRunning),
      timerStartedAt: Number(this.state.overlay.timerStartedAt) || 0,
      spotlightRadius: this.config.overlaySpotlightRadius,
      imuActive: Boolean(this.state.overlay.imuActive),
      ...extra,
    };
  }

  _notifyOverlay(extra = {}) {
    if (this._onOverlayChange) {
      this._onOverlayChange(this._getOverlaySnapshot(extra));
    }
  }

  _matchForegroundApp(procName, title = '') {
    const norm = normalizeProcessName(procName);
    if (!norm || norm === 'vivo-connect' || norm === 'electron') return false;
    const rule = this.config.appProfileRules.find((r) => r.process === norm) || null;
    const next = {
      process: norm,
      title: String(title || '').slice(0, 120),
      matchedPreset: rule ? rule.preset : '',
      matchedLabel: rule ? rule.label : '',
    };
    const prev = this.state.foregroundApp;
    const changed = prev.process !== next.process || prev.matchedPreset !== next.matchedPreset;
    this.state.foregroundApp = next;
    return changed;
  }

  _clearReconnectTimer() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  _scheduleReconnect() {
    this._clearReconnectTimer();
    if (this._stopped || this._manualDisconnect) return;
    if (!this.config.autoReconnect || !this.config.lastMac) return;
    if (this.state.connected || this.state.connecting) return;

    const idx = Math.min(this._reconnectAttempt, this._reconnectBackoffMs.length - 1);
    const delay = this._reconnectBackoffMs[idx];
    this._reconnectAttempt += 1;
    this._log('info', `手写笔 BLE 连接已断开，${Math.round(delay / 1000)}s 后尝试重连 ${this.config.lastMac}`);
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (this._stopped || this._manualDisconnect || !this.config.autoReconnect || !this.config.lastMac) return;
      this.connect({ mac: this.config.lastMac, name: this.config.lastName }).catch(() => {});
    }, delay);
    if (typeof this._reconnectTimer.unref === 'function') this._reconnectTimer.unref();
  }

  getStatus() {
    const actionsList = Object.entries(STYLUS_ACTIONS).map(([id, meta]) => ({
      id,
      label: meta.label,
      hasWinInput: Boolean(meta.winSpec),
      hasMirrorAction: Boolean(meta.mirrorAction),
      hasInternalAction: Boolean(meta.internalAction),
    }));
    const presetsList = Object.entries(STYLUS_PRESETS).map(([id, meta]) => ({
      id,
      label: meta.label,
      bindings: meta.bindings ? { ...meta.bindings } : null,
    }));
    return {
      available: this._isAvailable(),
      helperPath: this.helperPath,
      connected: Boolean(this.state.connected),
      connecting: Boolean(this.state.connecting),
      scanning: Boolean(this.state.scanning),
      isDemo: Boolean(this.state.isDemo),
      demoModel: this.state.demoModel || '',
      demoModels: Object.values(STYLUS_DEMO_MODELS).map((m) => ({
        id: m.id,
        label: m.label,
        name: m.name,
        model: m.model,
      })),
      mac: this.state.mac || this.config.lastMac || '',
      name: this.state.name || this.config.lastName || '',
      model: this.state.model || '',
      serial: this.state.serial || '',
      firmwareVersion: this.state.firmwareVersion || '',
      hardwareVersion: this.state.hardwareVersion || '',
      manufacturer: this.state.manufacturer || '',
      batteryLevel: typeof this.state.batteryLevel === 'number' ? this.state.batteryLevel : null,
      charging: Boolean(this.state.charging),
      moving: Boolean(this.state.moving),
      voltageMv: typeof this.state.voltageMv === 'number' ? this.state.voltageMv : null,
      tempC: typeof this.state.tempC === 'number' ? this.state.tempC : null,
      hasImuService: Boolean(this.state.hasImuService),
      hasPressureChar: Boolean(this.state.hasPressureChar),
      capabilities: { ...this.state.capabilities },
      foregroundApp: { ...this.state.foregroundApp },
      activePreset: this._getEffectivePreset(),
      overlay: this._getOverlaySnapshot(),
      lastError: this.state.lastError || '',
      lastGesture: this.state.lastGesture ? { ...this.state.lastGesture } : null,
      discoveredDevices: Array.isArray(this.state.discoveredDevices)
        ? this.state.discoveredDevices.map((d) => ({ ...d }))
        : [],
      config: {
        ...this.config,
        customBindings: { ...this.config.customBindings },
        learnedGestures: this.config.learnedGestures.map((g) => ({ ...g })),
        ignoredLearnChars: [...this.config.ignoredLearnChars],
        ignoredLearnPayloads: [...this.config.ignoredLearnPayloads],
        appProfileRules: this.config.appProfileRules.map((r) => ({ ...r })),
        pressureBindings: { ...this.config.pressureBindings },
      },
      effectiveBindings: this._getEffectiveBindings(),
      learnedGestures: this.config.learnedGestures.map((g) => ({ ...g })),
      pressureGestures: STYLUS_PRESSURE_GESTURES.map((g) => ({ ...g })),
      learn: {
        active: Boolean(this.state.learn.active),
        subscribedChars: [...this.state.learn.subscribedChars],
        events: this.state.learn.events.map((e) => ({ ...e })),
      },
      gestures: STYLUS_GESTURES.map((g) => ({ ...g })),
      presets: presetsList,
      actions: actionsList,
    };
  }

  updateConfig(patch) {
    const src = patch && typeof patch === 'object' ? patch : {};
    const next = {
      ...this.config,
      customBindings: { ...this.config.customBindings },
    };
    if (src.controlEnabled !== undefined) next.controlEnabled = Boolean(src.controlEnabled);
    if (src.autoReconnect !== undefined) next.autoReconnect = Boolean(src.autoReconnect);
    if (src.preset !== undefined && VALID_PRESETS.has(src.preset)) next.preset = src.preset;
    if (src.customBindings && typeof src.customBindings === 'object') {
      next.customBindings = normalizeBindings({ ...next.customBindings, ...src.customBindings }, next.customBindings);
    }
    if (src.mirrorLinkEnabled !== undefined) next.mirrorLinkEnabled = Boolean(src.mirrorLinkEnabled);
    if (src.mirrorFlipMode !== undefined && VALID_MIRROR_FLIP_MODES.has(src.mirrorFlipMode)) {
      next.mirrorFlipMode = src.mirrorFlipMode;
    }
    if (src.lastMac !== undefined) next.lastMac = normalizeMac(src.lastMac);
    if (src.lastName !== undefined) next.lastName = String(src.lastName || '').trim().slice(0, 80);
    if (src.autoAppSwitchEnabled !== undefined) next.autoAppSwitchEnabled = Boolean(src.autoAppSwitchEnabled);
    if (src.appProfileRules !== undefined) next.appProfileRules = normalizeAppProfileRules(src.appProfileRules);
    if (src.overlaySpotlightRadius !== undefined) next.overlaySpotlightRadius = src.overlaySpotlightRadius;
    if (src.imuPointerEnabled !== undefined) next.imuPointerEnabled = Boolean(src.imuPointerEnabled);
    if (src.imuSensitivity !== undefined) next.imuSensitivity = src.imuSensitivity;
    if (src.motorMode !== undefined) next.motorMode = src.motorMode;
    if (src.pressureLevel !== undefined) next.pressureLevel = src.pressureLevel;
    if (src.vibrationIntensity !== undefined) next.vibrationIntensity = src.vibrationIntensity;
    if (src.hapticOnTrigger !== undefined) next.hapticOnTrigger = Boolean(src.hapticOnTrigger);
    if (src.pressureBindings !== undefined) next.pressureBindings = normalizePressureBindings({ ...next.pressureBindings, ...src.pressureBindings });

    const prevAutoApp = this.config.autoAppSwitchEnabled;
    this.config = normalizeConfig(next);
    this.state.overlay.spotlightRadius = this.config.overlaySpotlightRadius;
    if (this.state.foregroundApp.process) {
      this._matchForegroundApp(this.state.foregroundApp.process, this.state.foregroundApp.title);
    }
    this._saveConfig();
    if (!this.config.autoReconnect) {
      this._clearReconnectTimer();
    }
    if (this.state.connected && prevAutoApp !== this.config.autoAppSwitchEnabled) {
      this._writeHelperLine(this.config.autoAppSwitchEnabled ? 'FG_WATCH ON' : 'FG_WATCH OFF');
    }
    this._emitState();
    return this.getStatus();
  }

  async scan(timeoutMs = 5000, { includeAll = false } = {}) {
    if (!this._isAvailable()) {
      const err = `未找到手写笔蓝牙助手 vivo-stylus-helper.exe (${this.helperPath || 'missing'})`;
      this.state.lastError = err;
      this._emitState();
      return { ok: false, error: err, devices: [] };
    }
    if (this.state.scanning) {
      return { ok: true, devices: this.state.discoveredDevices.map((d) => ({ ...d })), busy: true };
    }
    const ms = Math.max(1000, Math.min(20000, Number(timeoutMs) || 5000));
    this.state.scanning = true;
    this.state.lastError = '';
    this._emitState();
    try {
      const args = ['scan', String(ms)];
      if (includeAll) args.push('--all');
      const stdout = await new Promise((resolve, reject) => {
        this._execFile(
          this.helperPath,
          args,
          { timeout: ms + 6000, windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024 },
          (err, out, stderr) => {
            if (err && !out) {
              reject(new Error((stderr || err.message || 'BLE 扫描失败').trim()));
              return;
            }
            resolve(String(out || ''));
          }
        );
      });
      const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      let devices = [];
      let scanErr = '';
      for (const line of lines) {
        try {
          const msg = JSON.parse(line);
          if (msg.event === 'scan-result' && Array.isArray(msg.devices)) {
            devices = msg.devices.map((d) => ({
              mac: normalizeMac(d.mac) || String(d.mac || ''),
              name: String(d.name || '').trim() || 'vivo/iQOO 手写笔',
              rssi: Number.isFinite(Number(d.rssi)) ? Number(d.rssi) : null,
              mfgId: Number(d.mfgId) || 0,
              mfgHex: String(d.mfgHex || ''),
              isLikelyStylus: Boolean(d.isLikelyStylus),
            })).filter((d) => Boolean(d.mac));
          } else if (msg.event === 'error' && msg.message) {
            scanErr = String(msg.message);
          }
        } catch (_) {}
      }
      if (scanErr && devices.length === 0) {
        this.state.lastError = scanErr;
        return { ok: false, error: scanErr, devices: [] };
      }
      this.state.discoveredDevices = devices;
      this._log('info', `手写笔 BLE 扫描完成，发现 ${devices.length} 个设备`);
      return { ok: true, devices };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      this.state.lastError = msg;
      this._log('warn', `手写笔 BLE 扫描失败: ${msg}`);
      return { ok: false, error: msg, devices: [] };
    } finally {
      this.state.scanning = false;
      this._emitState();
    }
  }

  _writeHelperLine(line) {
    if (!this._child || !this._child.stdin || !this._child.stdin.writable) return false;
    try {
      this._child.stdin.write(`${line}\n`);
      return true;
    } catch (_) {
      return false;
    }
  }

  _cleanupChild() {
    const child = this._child;
    this._child = null;
    this._lineBuf = '';
    if (!child) return;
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

  connect({ mac = '', name = '', demo = false, demoModel = 'vivo_pencil3' } = {}) {
    if (demo) {
      const profile = Object.prototype.hasOwnProperty.call(STYLUS_DEMO_MODELS, demoModel)
        ? STYLUS_DEMO_MODELS[demoModel]
        : STYLUS_DEMO_MODELS.vivo_pencil3;
      this._stopped = false;
      this._manualDisconnect = false;
      this._clearReconnectTimer();
      this._clearDemoImuTimer();
      this._cleanupChild();

      this.state.isDemo = true;
      this.state.demoModel = profile.id;
      this.state.connected = true;
      this.state.connecting = false;
      this.state.mac = profile.mac;
      this.state.name = profile.name;
      this.state.model = profile.model;
      this.state.serial = profile.serial;
      this.state.firmwareVersion = profile.firmwareVersion;
      this.state.hardwareVersion = profile.hardwareVersion;
      this.state.manufacturer = profile.manufacturer;
      this.state.batteryLevel = profile.batteryLevel;
      this.state.charging = profile.charging;
      this.state.moving = false;
      this.state.voltageMv = profile.voltageMv;
      this.state.tempC = profile.tempC;
      this.state.hasImuService = profile.hasImuService;
      this.state.hasPressureChar = profile.hasPressureChar;
      this.state.capabilities = detectStylusCapabilities(profile);
      this.state.lastError = '';
      this.state.learn.active = false;
      this.state.overlay.imuActive = Boolean(this.config.imuPointerEnabled && this.state.capabilities.supportsImu);

      this._log('info', `已进入手写笔演示模式: ${profile.name} (${profile.id})`);
      this._notifyOverlay();
      this._emitState();
      return Promise.resolve(this.getStatus());
    }

    const targetMac = normalizeMac(mac || this.config.lastMac);
    if (!targetMac) {
      return Promise.reject(new Error('请先扫描并选择手写笔设备'));
    }
    if (!this._isAvailable()) {
      const msg = `未找到手写笔蓝牙助手 vivo-stylus-helper.exe (${this.helperPath || 'missing'})`;
      this.state.lastError = msg;
      this._emitState();
      return Promise.reject(new Error(msg));
    }

    this._stopped = false;
    this._manualDisconnect = false;
    this._clearReconnectTimer();
    this._clearDemoImuTimer();
    this._cleanupChild();

    this.state.isDemo = false;
    this.state.demoModel = '';
    this.state.connecting = true;
    this.state.connected = false;
    this.state.mac = targetMac;
    if (name) this.state.name = String(name).trim().slice(0, 80);
    this.state.lastError = '';
    this._emitState();

    return new Promise((resolve, reject) => {
      let settled = false;
      const child = this._spawn(this.helperPath, ['connect', targetMac], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this._child = child;
      this._lineBuf = '';

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.state.connecting = false;
        this.state.lastError = '手写笔 BLE 连接超时';
        this._cleanupChild();
        this._emitState();
        reject(new Error(this.state.lastError));
      }, 20000);
      if (typeof timer.unref === 'function') timer.unref();

      const failOnce = (errMsg) => {
        clearTimeout(timer);
        if (this._child === child) this._child = null;
        this.state.connecting = false;
        this.state.connected = false;
        this.state.lastError = errMsg;
        this._emitState();
        if (!settled) {
          settled = true;
          reject(new Error(errMsg));
        }
      };

      const processLine = (line) => {
        const clean = String(line || '').trim();
        if (!clean) return;
        let msg;
        try {
          msg = JSON.parse(clean);
        } catch (_) {
          return;
        }
        this._handleHelperEvent(msg, {
          onConnected: () => {
            clearTimeout(timer);
            if (!settled) {
              settled = true;
              resolve(this.getStatus());
            }
          },
          onError: (errMsg) => {
            if (!settled) {
              failOnce(errMsg);
            }
          },
        });
      };

      if (child.stdout) {
        child.stdout.on('data', (chunk) => {
          this._lineBuf += chunk.toString('utf8');
          let idx;
          while ((idx = this._lineBuf.indexOf('\n')) !== -1) {
            const line = this._lineBuf.slice(0, idx);
            this._lineBuf = this._lineBuf.slice(idx + 1);
            processLine(line);
          }
        });
      }

      let stderrText = '';
      if (child.stderr) {
        child.stderr.on('data', (chunk) => {
          stderrText += chunk.toString('utf8');
        });
      }

      child.on('error', (err) => {
        failOnce(err && err.message ? err.message : String(err));
      });

      child.on('exit', (code) => {
        clearTimeout(timer);
        const wasCurrent = this._child === child;
        if (wasCurrent) this._child = null;
        const wasConnected = this.state.connected;
        if (wasCurrent) {
          this.state.connecting = false;
          this.state.connected = false;
        }
        if (!settled) {
          settled = true;
          const detail = stderrText.trim() ? `: ${stderrText.trim()}` : '';
          const errMsg = this.state.lastError || `vivo-stylus-helper 退出 (code=${code})${detail}`;
          this.state.lastError = errMsg;
          this._emitState();
          reject(new Error(errMsg));
          return;
        }
        if (wasCurrent) {
          this._emitState();
          if (wasConnected && !this._manualDisconnect && !this._stopped) {
            this._scheduleReconnect();
          }
        }
      });
    });
  }

  _handleHelperEvent(msg, { onConnected = null, onError = null } = {}) {
    if (!msg || typeof msg !== 'object') return;
    const ev = msg.event;
    if (ev === 'connected') {
      this._reconnectAttempt = 0;
      this.state.connected = true;
      this.state.connecting = false;
      this.state.mac = normalizeMac(msg.mac) || this.state.mac;
      this.state.name = String(msg.name || msg.model || this.state.name || 'vivo/iQOO 手写笔').trim();
      this.state.model = String(msg.model || '').trim();
      this.state.serial = String(msg.serial || '').trim();
      this.state.firmwareVersion = String(msg.firmwareVersion || '').trim();
      this.state.hardwareVersion = String(msg.hardwareVersion || '').trim();
      this.state.manufacturer = String(msg.manufacturer || '').trim();
      if (typeof msg.batteryLevel === 'number' && Number.isFinite(msg.batteryLevel)) {
        this.state.batteryLevel = Math.max(0, Math.min(100, Math.round(msg.batteryLevel)));
      }
      if (typeof msg.charging === 'boolean') this.state.charging = msg.charging;
      this.state.hasImuService = Boolean(msg.hasImuService);
      this.state.hasPressureChar = Boolean(msg.hasPressureChar);
      this.state.capabilities = detectStylusCapabilities({
        name: this.state.name,
        model: this.state.model,
        hasPressureChar: this.state.hasPressureChar,
        hasImuService: this.state.hasImuService,
      });
      this.state.lastError = '';

      this.config.lastMac = this.state.mac;
      this.config.lastName = this.state.name;
      this._saveConfig();
      this._log('info', `手写笔 BLE 已连接: ${this.state.name} (${this.state.mac})`);
      this._subscribeLearnedChars();
      if (this.config.autoAppSwitchEnabled) this._writeHelperLine('FG_WATCH ON');
      if (this.config.imuPointerEnabled && this.state.capabilities.supportsImu) {
        this._writeHelperLine('IMU ON');
        this.state.overlay.imuActive = true;
      }
      this._emitState();
      if (onConnected) onConnected();
      return;
    }

    if (ev === 'battery') {
      const lvl = Number(msg.level);
      if (Number.isFinite(lvl)) {
        this.state.batteryLevel = Math.max(0, Math.min(100, Math.round(lvl)));
        this._emitState();
      }
      return;
    }

    if (ev === 'charge') {
      this.state.charging = Boolean(msg.charging || Number(msg.state) > 0);
      this._emitState();
      return;
    }

    if (ev === 'firmware') {
      const fw = String(msg.firmwareVersion || '').trim();
      if (fw) {
        this.state.firmwareVersion = fw;
        this._emitState();
      }
      return;
    }

    if (ev === 'shake') {
      const moving = Boolean(msg.moving);
      if (this.state.moving !== moving) {
        this.state.moving = moving;
        this._emitState();
      }
      return;
    }

    if (ev === 'telemetry') {
      let changed = false;
      const bat = Number(msg.battery);
      const mv = Number(msg.voltageMv);
      const temp = Number(msg.tempC);
      if (Number.isFinite(bat)) {
        const clamped = Math.max(0, Math.min(100, Math.round(bat)));
        if (this.state.batteryLevel !== clamped) {
          this.state.batteryLevel = clamped;
          changed = true;
        }
      }
      if (Number.isFinite(mv)) {
        if (this.state.voltageMv !== Math.round(mv)) {
          this.state.voltageMv = Math.round(mv);
          changed = true;
        }
      }
      if (Number.isFinite(temp)) {
        if (this.state.tempC !== Math.round(temp)) {
          this.state.tempC = Math.round(temp);
          changed = true;
        }
      }
      if (changed) this._emitState();
      return;
    }

    if (ev === 'learn-state') {
      this.state.learn.active = Boolean(msg.active);
      if (Array.isArray(msg.chars)) {
        this.state.learn.subscribedChars = msg.chars.map((c) => normalizeUuid(c)).filter(Boolean);
      }
      this._emitState();
      return;
    }

    if (ev === 'raw-notify') {
      this._handleRawNotify(msg);
      return;
    }

    if (ev === 'fg-app') {
      if (this._matchForegroundApp(msg.process, msg.title)) {
        this._emitState();
      }
      return;
    }

    if (ev === 'imu') {
      if (this.state.overlay.imuActive && this._onImuDelta) {
        this._onImuDelta({
          dx: Number(msg.dx) || 0,
          dy: Number(msg.dy) || 0,
          sensitivity: this.config.imuSensitivity,
        });
      }
      return;
    }

    if (ev === 'pressure') {
      if (this.state.learn.active) return;
      this.handlePressureCode(msg.code);
      return;
    }

    if (ev === 'button') {
      if (this.state.learn.active) return;
      const codeNum = Number(msg.code);
      if (Number.isInteger(codeNum) && codeNum >= 0 && codeNum <= 255) {
        const hex = codeNum.toString(16).toUpperCase().padStart(2, '0');
        const matched = this.config.learnedGestures.find(
          (g) => g.charUuid === VIVO_BUTTON_CHAR_UUID && g.matchHex === hex
        );
        if (matched) {
          this._dispatchGestureAction({
            gestureId: matched.id,
            gestureLabel: matched.label,
            code: codeNum,
            hex,
            actionId: matched.action,
          });
          return;
        }
      }
      this.handleButtonCode(msg.code);
      return;
    }

    if (ev === 'input-err') {
      this._log('warn', `手写笔按键模拟失败 (${msg.spec || ''}): ${msg.message || ''}`);
      return;
    }

    if (ev === 'error') {
      const errMsg = String(msg.message || '手写笔 BLE 错误');
      this.state.lastError = errMsg;
      this._log('warn', errMsg);
      this._emitState();
      if (onError) onError(errMsg);
      return;
    }

    if (ev === 'disconnected') {
      this.state.connected = false;
      this.state.connecting = false;
      this.state.moving = false;
      this.state.learn.active = false;
      this._emitState();
      if (!this._manualDisconnect && !this._stopped) {
        this._scheduleReconnect();
      }
    }
  }

  _subscribeLearnedChars() {
    if (!this.state.connected || !this._child) return;
    const seen = new Set();
    for (const g of this.config.learnedGestures) {
      if (!g || !g.charUuid || DEFAULT_VIVO_SUBSCRIBED_CHARS.has(g.charUuid) || seen.has(g.charUuid)) continue;
      seen.add(g.charUuid);
      this._writeHelperLine(`SUBSCRIBE ${g.charUuid}`);
    }
  }

  _annotateLearnMuted(charUuid, hex) {
    if (this.config.ignoredLearnChars.includes(charUuid)) return true;
    const pairKey = `${charUuid}:${hex}`;
    if (this.config.ignoredLearnPayloads.includes(pairKey)) return true;
    if (this.config.learnedGestures.some((g) => g.charUuid === charUuid && g.releaseHex && g.releaseHex === hex)) {
      return true;
    }
    return false;
  }

  _handleRawNotify(msg) {
    const svcUuid = normalizeUuid(msg && msg.svc);
    const charUuid = normalizeUuid(msg && msg.char);
    const hex = normalizeHexPayload(msg && msg.hex);
    if (!charUuid || !hex) return;

    if (this.state.learn.active) {
      const muted = this._annotateLearnMuted(charUuid, hex);
      const matched = this.config.learnedGestures.find((g) => g.charUuid === charUuid && g.matchHex === hex) || null;
      const now = Date.now();
      const events = this.state.learn.events;
      const existingIdx = events.findIndex((e) => e.charUuid === charUuid && e.hex === hex);
      let entry;
      if (existingIdx >= 0) {
        entry = {
          ...events[existingIdx],
          count: (events[existingIdx].count || 1) + 1,
          lastSeen: now,
          muted,
          matchedGestureId: matched ? matched.id : '',
          matchedGestureLabel: matched ? matched.label : '',
        };
        events.splice(existingIdx, 1);
      } else {
        entry = {
          svcUuid,
          charUuid,
          hex,
          len: Number(msg.len) || Math.floor(hex.length / 2),
          count: 1,
          firstSeen: now,
          lastSeen: now,
          muted,
          matchedGestureId: matched ? matched.id : '',
          matchedGestureLabel: matched ? matched.label : '',
        };
      }
      events.unshift(entry);
      if (events.length > 25) events.length = 25;
      if (this._onLearnEvent) this._onLearnEvent(entry);
      this._emitState();
      return;
    }

    // Outside learn mode: dispatch learned gestures targeting non-default characteristics (e.g., 165b0005 pressure or 3rd-party pens)
    if (DEFAULT_VIVO_SUBSCRIBED_CHARS.has(charUuid)) return;
    const matched = this.config.learnedGestures.find((g) => g.charUuid === charUuid && g.matchHex === hex);
    if (matched) {
      this._dispatchGestureAction({
        gestureId: matched.id,
        gestureLabel: matched.label,
        code: null,
        hex,
        actionId: matched.action,
      });
    }
  }

  _dispatchGestureAction({ gestureId, gestureLabel, code = null, hex = '', actionId = 'none' }) {
    const actionSpec = resolveStylusActionSpec(actionId);
    const record = {
      gesture: gestureId,
      gestureLabel: gestureLabel || gestureId,
      code: code !== null ? Number(code) : null,
      hex: hex || (code !== null ? Number(code).toString(16).toUpperCase().padStart(2, '0') : ''),
      action: actionSpec.id,
      actionLabel: actionSpec.label,
      target: 'none',
      time: Date.now(),
    };

    if (!this.config.controlEnabled) {
      record.target = 'disabled';
    } else if (actionSpec.id === 'none') {
      record.target = 'none';
    } else if (actionSpec.internalAction) {
      this._runInternalStylusAction(actionSpec.internalAction);
      record.target = 'overlay';
    } else {
      const focusedSlot = (this.config.mirrorLinkEnabled && this._getFocusedMirrorSlot)
        ? String(this._getFocusedMirrorSlot() || '').trim()
        : '';
      if (focusedSlot && actionSpec.mirrorAction && this._onMirrorStylusAction) {
        const sent = this._onMirrorStylusAction(focusedSlot, {
          gesture: gestureId,
          action: actionSpec.id,
          mirrorAction: actionSpec.mirrorAction,
          flipMode: this.config.mirrorFlipMode,
          label: actionSpec.label,
        });
        if (sent !== false) {
          record.target = 'mirror';
          record.mirrorSlot = focusedSlot;
        }
      }
      if (record.target !== 'mirror' && actionSpec.winSpec) {
        if (this.state.isDemo) {
          record.target = 'demo';
        } else if (this._writeHelperLine(`SEND_INPUT ${actionSpec.winSpec}`)) {
          record.target = 'pc';
        } else {
          record.target = 'helper-unavailable';
        }
      }
    }

    if ((record.target === 'pc' || record.target === 'mirror' || record.target === 'overlay') &&
        this.config.hapticOnTrigger && this.state.capabilities.supportsMotor && this.state.connected) {
      this._writeHelperLine(`SET_VIBRATION ${Math.max(10, Math.min(160, this.config.vibrationIntensity || 80))}`);
    }

    this.state.lastGesture = record;
    if (this._onGesture) this._onGesture(record);
    this._emitState();
    return {
      handled: record.target === 'pc' || record.target === 'mirror' || record.target === 'overlay' || record.target === 'demo',
      ...record,
    };
  }

  _runInternalStylusAction(internalAction) {
    if (internalAction === 'overlay_laser') {
      this.state.overlay.mode = this.state.overlay.mode === 'laser' ? 'off' : 'laser';
      this._notifyOverlay();
    } else if (internalAction === 'overlay_spotlight') {
      this.state.overlay.mode = this.state.overlay.mode === 'spotlight' ? 'off' : 'spotlight';
      this._notifyOverlay();
    } else if (internalAction === 'overlay_timer') {
      const next = !this.state.overlay.timerRunning;
      this.state.overlay.timerRunning = next;
      this.state.overlay.timerStartedAt = next ? Date.now() : 0;
      this._notifyOverlay();
    } else if (internalAction === 'imu_recenter') {
      this._notifyOverlay({ recenter: true });
    }
  }

  handlePressureCode(code) {
    const gesture = decodeStylusPressureCode(code);
    if (!gesture) return { handled: false, reason: 'unknown-pressure-code' };
    const meta = STYLUS_PRESSURE_GESTURES.find((g) => g.id === gesture);
    const actionId = normalizeActionId(this.config.pressureBindings[gesture], 'none');
    return this._dispatchGestureAction({
      gestureId: gesture,
      gestureLabel: meta ? meta.label : gesture,
      code: Number(code),
      actionId,
    });
  }

  setOverlayState({ mode, timerRunning, spotlightRadius, recenter } = {}) {
    if (mode === 'off' || mode === 'laser' || mode === 'spotlight') {
      this.state.overlay.mode = mode;
    }
    if (typeof timerRunning === 'boolean') {
      this.state.overlay.timerRunning = timerRunning;
      this.state.overlay.timerStartedAt = timerRunning ? Date.now() : 0;
    }
    if (spotlightRadius !== undefined && Number.isFinite(Number(spotlightRadius))) {
      this.config.overlaySpotlightRadius = Math.max(60, Math.min(280, Math.round(Number(spotlightRadius))));
      this.state.overlay.spotlightRadius = this.config.overlaySpotlightRadius;
      this._saveConfig();
    }
    this._notifyOverlay(recenter ? { recenter: true } : {});
    this._emitState();
    return this.getStatus();
  }

  setHardwareOptions({ motorMode, pressureLevel, vibrationIntensity, hapticOnTrigger, imuPointerEnabled, imuSensitivity, pressureBindings } = {}) {
    if (motorMode !== undefined && Number.isInteger(Number(motorMode))) {
      this.config.motorMode = Math.max(0, Math.min(2, Number(motorMode)));
      if (this.state.connected && this.state.capabilities.supportsMotor) {
        this._writeHelperLine(`SET_MOTOR ${this.config.motorMode}`);
      }
    }
    if (pressureLevel !== undefined && Number.isInteger(Number(pressureLevel))) {
      this.config.pressureLevel = Math.max(0, Math.min(5, Number(pressureLevel)));
      if (this.state.connected && this.state.capabilities.supportsPressure) {
        this._writeHelperLine(`SET_PRESSURE_LEVEL ${this.config.pressureLevel}`);
      }
    }
    if (vibrationIntensity !== undefined && Number.isFinite(Number(vibrationIntensity))) {
      this.config.vibrationIntensity = Math.max(0, Math.min(160, Math.round(Number(vibrationIntensity))));
      if (this.state.connected && this.state.capabilities.supportsMotor) {
        this._writeHelperLine(`SET_VIBRATION ${this.config.vibrationIntensity}`);
      }
    }
    if (typeof hapticOnTrigger === 'boolean') {
      this.config.hapticOnTrigger = hapticOnTrigger;
    }
    if (typeof imuPointerEnabled === 'boolean') {
      this.config.imuPointerEnabled = imuPointerEnabled;
      const active = Boolean(imuPointerEnabled && this.state.connected && this.state.capabilities.supportsImu);
      this.state.overlay.imuActive = active;
      if (this.state.connected && this.state.capabilities.supportsImu) {
        this._writeHelperLine(imuPointerEnabled ? 'IMU ON' : 'IMU OFF');
      }
      this._notifyOverlay();
    }
    if (imuSensitivity !== undefined && Number.isFinite(Number(imuSensitivity))) {
      this.config.imuSensitivity = Math.max(1, Math.min(10, Math.round(Number(imuSensitivity))));
    }
    if (pressureBindings && typeof pressureBindings === 'object') {
      this.config.pressureBindings = normalizePressureBindings({ ...this.config.pressureBindings, ...pressureBindings });
    }
    this._saveConfig();
    this._emitState();
    return this.getStatus();
  }

  updateAppProfileRules({ autoAppSwitchEnabled, appProfileRules } = {}) {
    if (typeof autoAppSwitchEnabled === 'boolean') {
      const prev = this.config.autoAppSwitchEnabled;
      this.config.autoAppSwitchEnabled = autoAppSwitchEnabled;
      if (this.state.connected && prev !== autoAppSwitchEnabled) {
        this._writeHelperLine(autoAppSwitchEnabled ? 'FG_WATCH ON' : 'FG_WATCH OFF');
      }
    }
    if (Array.isArray(appProfileRules)) {
      this.config.appProfileRules = normalizeAppProfileRules(appProfileRules);
    }
    if (this.state.foregroundApp.process) {
      this._matchForegroundApp(this.state.foregroundApp.process, this.state.foregroundApp.title);
    }
    this._saveConfig();
    this._emitState();
    return this.getStatus();
  }

  handleButtonCode(code) {
    const gesture = decodeStylusButtonCode(code);
    if (!gesture || gesture === 'release') {
      return { handled: false, gesture: gesture || '', reason: gesture === 'release' ? 'release' : 'unknown-code' };
    }
    const bindings = this._getEffectiveBindings();
    const actionId = normalizeActionId(bindings[gesture], 'none');
    const gestureMeta = STYLUS_GESTURES.find((g) => g.id === gesture);
    return this._dispatchGestureAction({
      gestureId: gesture,
      gestureLabel: gestureMeta ? gestureMeta.label : gesture,
      code: Number(code),
      actionId,
    });
  }

  setLearnMode(active) {
    const next = Boolean(active);
    this.state.learn.active = next;
    if (next) {
      this.state.learn.events = [];
      if (this.state.connected && this._child) {
        this._writeHelperLine('LEARN ON');
      }
      this._log('info', '手写笔按键学习模式已开启');
    } else {
      if (this.state.connected && this._child) {
        this._writeHelperLine('LEARN OFF');
      }
      this._log('info', '手写笔按键学习模式已关闭');
    }
    this._emitState();
    return this.getStatus();
  }

  clearLearnEvents() {
    this.state.learn.events = [];
    this._emitState();
    return this.getStatus();
  }

  updateLearnIgnores({ charUuid = '', hex = '', remove = false, reset = false } = {}) {
    if (reset) {
      this.config.ignoredLearnChars = [...DEFAULT_IGNORED_LEARN_CHARS];
      this.config.ignoredLearnPayloads = [...DEFAULT_IGNORED_LEARN_PAYLOADS];
    } else {
      const cu = normalizeUuid(charUuid);
      const hx = normalizeHexPayload(hex);
      if (cu && hx) {
        const key = `${cu}:${hx}`;
        const set = new Set(this.config.ignoredLearnPayloads);
        if (remove) set.delete(key);
        else set.add(key);
        this.config.ignoredLearnPayloads = Array.from(set).slice(0, 64);
      } else if (cu) {
        const set = new Set(this.config.ignoredLearnChars);
        if (remove) set.delete(cu);
        else set.add(cu);
        this.config.ignoredLearnChars = Array.from(set).slice(0, 32);
      }
    }
    for (const ev of this.state.learn.events) {
      ev.muted = this._annotateLearnMuted(ev.charUuid, ev.hex);
    }
    this._saveConfig();
    this._emitState();
    return this.getStatus();
  }

  upsertLearnedGesture(rawEntry) {
    const normalized = normalizeLearnedGesture(rawEntry, this.config.learnedGestures.length);
    if (!normalized) {
      return { ok: false, error: '无效的特征 UUID 或触发码 Hex' };
    }
    const list = this.config.learnedGestures;
    const byId = list.findIndex((g) => g.id === normalized.id);
    if (byId >= 0) {
      list[byId] = normalized;
    } else {
      const byMatch = list.findIndex((g) => g.charUuid === normalized.charUuid && g.matchHex === normalized.matchHex);
      if (byMatch >= 0) {
        list[byMatch] = { ...normalized, id: list[byMatch].id };
      } else {
        list.push(normalized);
      }
    }
    for (const ev of this.state.learn.events) {
      const m = list.find((g) => g.charUuid === ev.charUuid && g.matchHex === ev.hex);
      ev.matchedGestureId = m ? m.id : '';
      ev.matchedGestureLabel = m ? m.label : '';
      ev.muted = this._annotateLearnMuted(ev.charUuid, ev.hex);
    }
    this._saveConfig();
    if (this.state.connected && !DEFAULT_VIVO_SUBSCRIBED_CHARS.has(normalized.charUuid)) {
      this._writeHelperLine(`SUBSCRIBE ${normalized.charUuid}`);
    }
    this._emitState();
    return { ok: true, gesture: normalized, stylus: this.getStatus() };
  }

  deleteLearnedGesture(id) {
    const targetId = String(id || '').trim();
    const before = this.config.learnedGestures.length;
    this.config.learnedGestures = this.config.learnedGestures.filter((g) => g.id !== targetId);
    if (this.config.learnedGestures.length !== before) {
      for (const ev of this.state.learn.events) {
        const m = this.config.learnedGestures.find((g) => g.charUuid === ev.charUuid && g.matchHex === ev.hex);
        ev.matchedGestureId = m ? m.id : '';
        ev.matchedGestureLabel = m ? m.label : '';
      }
      this._saveConfig();
      this._emitState();
    }
    return { ok: true, stylus: this.getStatus() };
  }

  exportProfile() {
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      deviceName: this.state.name || this.config.lastName || '',
      model: this.state.model || '',
      preset: this.config.preset,
      customBindings: { ...this.config.customBindings },
      mirrorFlipMode: this.config.mirrorFlipMode,
      learnedGestures: this.config.learnedGestures.map((g) => ({ ...g })),
      ignoredLearnChars: [...this.config.ignoredLearnChars],
      ignoredLearnPayloads: [...this.config.ignoredLearnPayloads],
      autoAppSwitchEnabled: Boolean(this.config.autoAppSwitchEnabled),
      appProfileRules: this.config.appProfileRules.map((r) => ({ ...r })),
      overlaySpotlightRadius: this.config.overlaySpotlightRadius,
      imuSensitivity: this.config.imuSensitivity,
      motorMode: this.config.motorMode,
      pressureLevel: this.config.pressureLevel,
      vibrationIntensity: this.config.vibrationIntensity,
      hapticOnTrigger: Boolean(this.config.hapticOnTrigger),
      pressureBindings: { ...this.config.pressureBindings },
    };
  }

  importProfile(rawProfile) {
    const src = rawProfile && typeof rawProfile === 'object' ? rawProfile : null;
    if (!src) return { ok: false, error: '无效的配置文件 JSON' };
    let importedCount = 0;
    if (Array.isArray(src.learnedGestures)) {
      const incoming = normalizeLearnedGestures(src.learnedGestures);
      for (const g of incoming) {
        const idx = this.config.learnedGestures.findIndex((e) => e.charUuid === g.charUuid && e.matchHex === g.matchHex);
        if (idx >= 0) {
          this.config.learnedGestures[idx] = { ...g, id: this.config.learnedGestures[idx].id };
        } else {
          this.config.learnedGestures.push(g);
        }
        importedCount += 1;
      }
      if (this.config.learnedGestures.length > 64) {
        this.config.learnedGestures.length = 64;
      }
    }
    if (src.preset && VALID_PRESETS.has(src.preset)) this.config.preset = src.preset;
    if (src.customBindings && typeof src.customBindings === 'object') {
      this.config.customBindings = normalizeBindings({ ...this.config.customBindings, ...src.customBindings }, this.config.customBindings);
    }
    if (src.mirrorFlipMode && VALID_MIRROR_FLIP_MODES.has(src.mirrorFlipMode)) {
      this.config.mirrorFlipMode = src.mirrorFlipMode;
    }
    if (Array.isArray(src.ignoredLearnChars)) {
      this.config.ignoredLearnChars = normalizeIgnoredChars(src.ignoredLearnChars);
    }
    if (Array.isArray(src.ignoredLearnPayloads)) {
      this.config.ignoredLearnPayloads = normalizeIgnoredPayloads(src.ignoredLearnPayloads);
    }
    if (typeof src.autoAppSwitchEnabled === 'boolean') this.config.autoAppSwitchEnabled = src.autoAppSwitchEnabled;
    if (Array.isArray(src.appProfileRules)) this.config.appProfileRules = normalizeAppProfileRules(src.appProfileRules);
    if (Number.isFinite(Number(src.overlaySpotlightRadius))) {
      this.config.overlaySpotlightRadius = Math.max(60, Math.min(280, Math.round(Number(src.overlaySpotlightRadius))));
      this.state.overlay.spotlightRadius = this.config.overlaySpotlightRadius;
    }
    if (Number.isFinite(Number(src.imuSensitivity))) {
      this.config.imuSensitivity = Math.max(1, Math.min(10, Math.round(Number(src.imuSensitivity))));
    }
    if (Number.isInteger(Number(src.motorMode))) this.config.motorMode = Math.max(0, Math.min(2, Number(src.motorMode)));
    if (Number.isInteger(Number(src.pressureLevel))) this.config.pressureLevel = Math.max(0, Math.min(5, Number(src.pressureLevel)));
    if (Number.isFinite(Number(src.vibrationIntensity))) this.config.vibrationIntensity = Math.max(0, Math.min(160, Math.round(Number(src.vibrationIntensity))));
    if (typeof src.hapticOnTrigger === 'boolean') this.config.hapticOnTrigger = src.hapticOnTrigger;
    if (src.pressureBindings && typeof src.pressureBindings === 'object') {
      this.config.pressureBindings = normalizePressureBindings({ ...this.config.pressureBindings, ...src.pressureBindings });
    }
    this._saveConfig();
    this._subscribeLearnedChars();
    this._emitState();
    return { ok: true, importedCount, stylus: this.getStatus() };
  }

  simulateDemoEvent({ kind = 'button', code = null, process = '', title = '', charUuid = '', hex = '' } = {}) {
    if (!this.state.isDemo || !this.state.connected) {
      return { ok: false, error: '当前未处于手写笔演示模式' };
    }
    const mode = String(kind || 'button').trim();
    if (mode === 'button') {
      const codeNum = code !== null && code !== undefined && Number.isInteger(Number(code))
        ? Number(code)
        : 0x21;
      const codeHex = codeNum.toString(16).toUpperCase().padStart(2, '0');
      const matched = this.config.learnedGestures.find(
        (g) => g.charUuid === VIVO_BUTTON_CHAR_UUID && g.matchHex === codeHex
      );
      if (matched) {
        this._dispatchGestureAction({
          gestureId: matched.id,
          gestureLabel: matched.label,
          code: codeNum,
          hex: codeHex,
          actionId: matched.action,
        });
      } else {
        this.handleButtonCode(codeNum);
      }
      return { ok: true, kind: mode, stylus: this.getStatus() };
    }
    if (mode === 'pressure') {
      const codeNum = code !== null && code !== undefined && Number.isInteger(Number(code))
        ? Number(code)
        : 0x01;
      this.handlePressureCode(codeNum);
      return { ok: true, kind: mode, stylus: this.getStatus() };
    }
    if (mode === 'imu-sweep') {
      if (!this.state.capabilities.supportsImu) {
        return { ok: false, error: '当前演示型号不支持 IMU 隔空指针' };
      }
      this._clearDemoImuTimer();
      if (this.state.overlay.mode === 'off') {
        this.state.overlay.mode = 'laser';
      }
      this.state.overlay.imuActive = true;
      this._notifyOverlay({ recenter: true });
      const steps = 16;
      const emitStep = (idx) => {
        const theta = (idx / steps) * Math.PI * 2;
        const dx = Math.round(Math.cos(theta) * 18);
        const dy = Math.round(Math.sin(theta * 2) * 12);
        if (this._onImuDelta) {
          this._onImuDelta({ dx, dy, sensitivity: this.config.imuSensitivity });
        }
      };
      emitStep(0);
      let step = 1;
      this._demoImuTimer = setInterval(() => {
        if (!this.state.isDemo || !this.state.connected || step >= steps) {
          this._clearDemoImuTimer();
          return;
        }
        emitStep(step);
        step += 1;
      }, 45);
      if (typeof this._demoImuTimer.unref === 'function') this._demoImuTimer.unref();
      this._emitState();
      return { ok: true, kind: mode, stylus: this.getStatus() };
    }
    if (mode === 'learn-packet') {
      if (!this.state.learn.active) {
        this.setLearnMode(true);
      }
      const isThirdParty = this.state.demoModel === 'third_party_ble';
      const defaultSvc = isThirdParty
        ? 'ff010000-0000-1000-8000-00805f9b34fb'
        : '165b0001-b5a3-f393-e0a9-e50e24dcca9e';
      const defaultChar = isThirdParty
        ? 'ff010002-0000-1000-8000-00805f9b34fb'
        : '165b0005-b5a3-f393-e0a9-e50e24dcca9e';
      const defaultHex = isThirdParty ? 'A1' : '40';
      const finalChar = normalizeUuid(charUuid) || defaultChar;
      const finalHex = normalizeHexPayload(hex) || defaultHex;
      this._handleRawNotify({
        svc: defaultSvc,
        char: finalChar,
        hex: finalHex,
        len: Math.floor(finalHex.length / 2),
      });
      return { ok: true, kind: mode, stylus: this.getStatus() };
    }
    if (mode === 'fg-app') {
      if (!this.config.autoAppSwitchEnabled) {
        this.config.autoAppSwitchEnabled = true;
        this._saveConfig();
      }
      this._matchForegroundApp(process || 'powerpnt', title || 'Demo Window');
      this._emitState();
      return { ok: true, kind: mode, stylus: this.getStatus() };
    }
    return { ok: false, error: `未知演示事件类型: ${mode}` };
  }

  refresh() {
    if (this.state.isDemo && this.state.connected) {
      this._emitState();
      return true;
    }
    if (!this.state.connected || !this._child) return false;
    return this._writeHelperLine('REFRESH');
  }

  async testAction(actionId) {
    const spec = resolveStylusActionSpec(actionId);
    if (spec.internalAction) {
      this._runInternalStylusAction(spec.internalAction);
      this._emitState();
      return { ok: true, action: spec.id, label: spec.label, via: 'overlay' };
    }
    if (!spec.winSpec) {
      return { ok: false, error: '该动作仅在投屏窗口焦点下生效或为空动作' };
    }
    if (this.state.connected && this._writeHelperLine(`SEND_INPUT ${spec.winSpec}`)) {
      return { ok: true, action: spec.id, label: spec.label, via: 'active-helper' };
    }
    if (this.state.isDemo && !this._isAvailable()) {
      return { ok: true, action: spec.id, label: spec.label, via: 'demo' };
    }
    if (!this._isAvailable()) {
      return { ok: false, error: `未找到 vivo-stylus-helper.exe (${this.helperPath || 'missing'})` };
    }
    return new Promise((resolve) => {
      this._execFile(
        this.helperPath,
        ['send-input', spec.winSpec],
        { timeout: 4000, windowsHide: true, encoding: 'utf8' },
        (err, stdout, stderr) => {
          if (err) {
            resolve({ ok: false, error: (stderr || stdout || err.message || '发送测试按键失败').trim() });
            return;
          }
          resolve({ ok: true, action: spec.id, label: spec.label, via: 'oneshot' });
        }
      );
    });
  }

  _resetDisconnectedDemoFields() {
    if (!this.state.isDemo) return;
    this.state.isDemo = false;
    this.state.demoModel = '';
    this.state.mac = this.config.lastMac || '';
    this.state.name = this.config.lastName || '';
    this.state.model = '';
    this.state.serial = '';
    this.state.firmwareVersion = '';
    this.state.hardwareVersion = '';
    this.state.manufacturer = '';
    this.state.batteryLevel = null;
    this.state.charging = false;
    this.state.voltageMv = null;
    this.state.tempC = null;
    this.state.hasImuService = false;
    this.state.hasPressureChar = false;
    this.state.capabilities = detectStylusCapabilities({ name: this.config.lastName });
  }

  disconnect() {
    this._manualDisconnect = true;
    this._clearReconnectTimer();
    this._clearDemoImuTimer();
    this._cleanupChild();
    const wasImu = this.state.overlay.imuActive;
    this._resetDisconnectedDemoFields();
    this.state.connected = false;
    this.state.connecting = false;
    this.state.moving = false;
    this.state.learn.active = false;
    this.state.overlay.imuActive = false;
    if (wasImu) this._notifyOverlay();
    this._emitState();
    return this.getStatus();
  }

  stop() {
    this._stopped = true;
    this._manualDisconnect = true;
    this._clearReconnectTimer();
    this._clearDemoImuTimer();
    this._cleanupChild();
    const wasImu = this.state.overlay.imuActive;
    this._resetDisconnectedDemoFields();
    this.state.connected = false;
    this.state.connecting = false;
    this.state.moving = false;
    this.state.learn.active = false;
    this.state.overlay.imuActive = false;
    if (wasImu) this._notifyOverlay();
  }
}

module.exports = {
  STYLUS_GESTURES,
  STYLUS_BUTTON_CODES,
  STYLUS_PRESSURE_GESTURES,
  STYLUS_ACTIONS,
  STYLUS_PRESETS,
  STYLUS_DEMO_MODELS,
  DEFAULT_APP_PROFILE_RULES,
  VALID_MIRROR_FLIP_MODES,
  HOTKEY_MODIFIERS,
  HOTKEY_TOKEN_LABELS,
  VIVO_BUTTON_CHAR_UUID,
  DEFAULT_IGNORED_LEARN_CHARS,
  DEFAULT_IGNORED_LEARN_PAYLOADS,
  normalizeUuid,
  normalizeHexPayload,
  normalizeCustomHotkeyAction,
  formatHotkeyLabel,
  decodeStylusButtonCode,
  decodeStylusPressureCode,
  detectStylusCapabilities,
  resolveStylusActionSpec,
  resolveStylusHelperPath,
  normalizeMac,
  VivoStylusManager,
};
