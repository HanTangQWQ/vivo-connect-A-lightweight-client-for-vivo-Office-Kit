'use strict';

/**
 * vivo / iQOO TWS private GAIA RFCOMM protocol codec, 41-model capability matrix,
 * 7-level ANC mapping, and in-memory DemoTwsTransport loopback.
 *
 * Adapted from `vivotwscontrollerforwin11` (Zhaoyi-ya/TWS-Pods-PC, HyperEars,
 * and FLuoXue/VivoPodsManager, published under GPL-3.0-only).
 */

const { EventEmitter } = require('events');

// Frame constants
const PREAMBLE = 0xff;
const FLAG_CHECKSUM = 0x01;
const FLAG_LENGTH_EXTENSION = 0x02;
const COMMAND_BYTES = 4;
const MAX_FRAME_BYTES = 65544;

const VIVO_VENDOR = 0x001b;
const GAIA_VENDOR = 0x000a;

const HANDSHAKE_VERSION = 4;
const CONTROL_VERSION = 3;

const VIVO_GAIA_UUID = '00000837-d102-11e1-9b23-00025b00a5a5';

const NoiseMode = Object.freeze({
  ANC: 0,
  OFF: 1,
  TRANSPARENCY: 2,
});

const CMD = Object.freeze({
  HANDSHAKE: 0x0300,
  HANDSHAKE_RESPONSE: 0x8300,
  REGISTER_CHAIN: Object.freeze([0x0202, 0x0203, 0x0204, 0x0205, 0x0206]),
  QUERY_BATTERY: 0x0207,
  REPORT_BATTERY: 0x8207,

  SET_NOISE_MODE: 0x0130,
  QUERY_NOISE_MODE: 0x0230,
  ACK_NOISE_MODE: 0x8130,
  REPORT_NOISE_MODE: 0x8230,

  SET_SPATIAL_AUDIO: 0x0139,
  QUERY_SPATIAL_AUDIO: 0x0239,
  ACK_SPATIAL_AUDIO: 0x8139,
  REPORT_SPATIAL_AUDIO: 0x8239,

  SET_LOW_LATENCY: 0x0151,
  QUERY_LOW_LATENCY: 0x0251,
  ACK_LOW_LATENCY: 0x8151,
  REPORT_LOW_LATENCY: 0x8251,

  SET_AUDIO_EFFECT: 0x0118,
  QUERY_AUDIO_EFFECT: 0x0218,
  ACK_AUDIO_EFFECT: 0x8118,
  REPORT_AUDIO_EFFECT: 0x8218,

  SET_FIND_DEVICE: 0x0120,
  ACK_FIND_DEVICE: 0x8120,

  SET_WEAR_DETECTION: 0x0103,
  ACK_WEAR_DETECTION: 0x8103,
  REPORT_WEAR_DETECTION: 0x8203,
  QUERY_WEAR_STATE: 0x020d,
  REPORT_WEAR_STATE: 0x820d,

  QUERY_FIRMWARE: 0x021c,
  REPORT_FIRMWARE: 0x821c,
  QUERY_MODEL: 0x021b,
  REPORT_MODEL: 0x821b,
  QUERY_SUPPORT_FEATURES_V2: 0x021d,
  REPORT_SUPPORT_FEATURES_V2: 0x821d,
  QUERY_SERIAL: 0x0215,
  REPORT_SERIAL: 0x8215,

  QUERY_MULTI_CONNECT: 0x0249,
  REPORT_MULTI_CONNECT: 0x8249,
  SET_MULTI_CONNECT: 0x014a,
  ENABLE_MULTI_CONNECT: 0x014c,
  REMOVE_MULTI_CONNECT: 0x014d,

  PEER_TIME_REQUEST: 0x8509,
  HOST_TIME_RESPONSE: 0x0509,
  TELEMETRY_REPORT: 0x8224,
});

const WEAR_LEFT_IN_CASE = 0x01;
const WEAR_RIGHT_IN_CASE = 0x02;
const WEAR_LEFT_WORN = 0x04;
const WEAR_RIGHT_WORN = 0x08;

const MC_DISCONNECTED = 0x00;
const MC_CONNECTED_INACTIVE = 0x01;
const MC_CONNECTED_ACTIVE = 0x02;

const EARBUD_FEATURE_ID = Object.freeze({
  JOVI_VOICE: 1,
  NOISE_REDUCTION: 2,
  AUDIO_EFFECT: 3,
  EARPHONE_MONITOR: 4,
  TOUCH_OPERATION: 5,
  FIND_EARPHONE: 9,
  EAR_CUSTOM_EFFECT: 11,
  SPATIAL_AUDIO_3D: 12,
  HIFI: 15,
  DUAL_CONNECTION: 17,
  LOW_LATENCY_GAMING: 19,
  LDAC: 20,
  LHDC: 26,
});

const AUDIO_EFFECT_BIT = Object.freeze({
  MONSTER: 1,
  MOVIE: 2,
  LISTEN_BOOK: 4,
  CUSTOMIZED_SOUND: 8,
  MASTER_SOUND: 16,
});

const AUDIO_EFFECT_CODES = Object.freeze({
  0x00: '标准',
  0x01: '清澈人声',
  0x02: '超重低音',
  0x03: '清亮高音',
  0x04: '电竞声效',
  0x05: '悠扬听书',
  0x0b: '至臻大师',
});

const AUDIO_EFFECT_DESCRIPTIONS = Object.freeze({
  0x0b: '上音大师联合调音，经典再现',
});

const MODEL_AUDIO_EFFECT_MASK = Object.freeze({
  'vivo TWS 5 Hi-Fi': 28,
  'vivo TWS 5 Pro': 28,
  'vivo TWS 5': 12,
  'vivo TWS 5e': 12,
  'vivo TWS Air3 Pro': 12,
  'vivo 耳机': 12,
  'iQOO TWS 5': 13,
  'iQOO TWS Air3 Pro': 13,
  'iQOO 耳机': 13,
  'iQOO TWS 5e': 5,
  'iQOO TWS 5i': 5,
  'iQOO TWS 2': 5,
  'iQOO TWS 1e': 5,
  'iQOO TWS 1i': 5,
  'iQOO TWS Air2': 5,
  'iQOO TWS Air3': 5,
  'vivo TWS A2': 6,
  'vivo TWS A3': 6,
  'vivo TWS A4': 6,
  'vivo TWS A5': 6,
  'vivo TWS 4': 4,
  'vivo TWS 4 Hi-Fi': 4,
  'vivo TWS 5i': 4,
  'vivo TWS 3e': 4,
  'vivo TWS 3i': 4,
  'vivo TWS Air2': 4,
  'vivo TWS Air3': 4,
  'iQOO TWS 1': 2,
  'iQOO TWS Air': 2,
  'iQOO TWS Air Pro': 2,
  'vivo TWS A1': 3,
  'vivo TWS A1 Pro': 3,
  'vivo TWS X1': 3,
  'vivo TWS 2': 1,
  'vivo TWS 2e': 1,
  'vivo TWS 3': 1,
  'vivo TWS 3 Pro': 1,
  'vivo TWS Air': 1,
  'vivo TWS Air Pro': 1,
  'vivo TWS Neo': 1,
});

const EQ_OPTIONS = Object.freeze(
  [0x00, 0x01, 0x02, 0x03, 0x05].map((code) => ({
    code,
    label: AUDIO_EFFECT_CODES[code],
  }))
);

// Wire profiles across generations
const AIR3_PRO_CAPTURED = Object.freeze({
  id: 'AIR3_PRO_CAPTURED',
  label: 'vivo TWS Air3 Pro（实测 v3）',
  gaiaVersion: 3,
  noiseQueryPayload: Buffer.alloc(0),
  noiseSetSuffix: Buffer.from([4, 0]),
  registerNotifications: true,
});

const TWS_3E_V3 = Object.freeze({
  id: 'TWS_3E_V3',
  label: 'vivo TWS 3e（实测 v3）',
  gaiaVersion: 3,
  noiseQueryPayload: Buffer.alloc(0),
  noiseSetSuffix: Buffer.from([3]),
  registerNotifications: true,
});

const FAMILY_DEFAULT_V4 = Object.freeze({
  id: 'FAMILY_DEFAULT_V4',
  label: 'vivo 家族默认 v4（TWS 5 等）',
  gaiaVersion: 4,
  noiseQueryPayload: Buffer.from([0]),
  noiseSetSuffix: Buffer.from([3, 1]),
  registerNotifications: false,
});

const HEADPHONES_V4 = Object.freeze({
  id: 'HEADPHONES_V4',
  label: 'vivo Headphones 头戴（实验 v4）',
  gaiaVersion: 4,
  noiseQueryPayload: Buffer.from([0]),
  noiseSetSuffix: Buffer.from([3, 1]),
  registerNotifications: false,
});

// Feature capability table (all 41 official tws_config models + 3 upstream extras)
const FEAT = Object.freeze({
  NOISE: 'noise',
  FIND: 'find',
  SPATIAL: 'spatial',
  DUAL: 'dual',
  GAME: 'game',
  WEAR: 'wear',
  EQ: 'eq',
});

const N = FEAT.NOISE;
const F = FEAT.FIND;
const S = FEAT.SPATIAL;
const D = FEAT.DUAL;
const G = FEAT.GAME;
const W = FEAT.WEAR;

const MODELS = Object.freeze({
  'vivo 耳机': [N, F, S, D, G],
  'vivo TWS 1': [],
  'vivo TWS 2': [N, F],
  'vivo TWS 2e': [F],
  'vivo TWS 3': [N, F],
  'vivo TWS 3e': [N, F, W, D],
  'vivo TWS 3i': [F],
  'vivo TWS 3 Pro': [N, F, S],
  'vivo TWS 4': [N, F, G, S],
  'vivo TWS 4 Hi-Fi': [N, F, G, S],
  'vivo TWS 5': [N, F, S, D, G],
  'vivo TWS 5e': [N, F, S, D, G],
  'vivo TWS 5 Hi-Fi': [N, F, S, D, G],
  'vivo TWS 5i': [F, D, G],
  'vivo TWS 5 Pro': [N, F, S, D, G],
  'vivo TWS A1': [F],
  'vivo TWS A1 Pro': [N, F],
  'vivo TWS A2': [F],
  'vivo TWS A3': [F],
  'vivo TWS A4': [F, G],
  'vivo TWS A5': [F, D, G],
  'vivo TWS Air': [F],
  'vivo TWS Air2': [F],
  'vivo TWS Air3': [F, G],
  'vivo TWS Air3 Pro': [N, F, G],
  'vivo TWS Air Pro': [N, F],
  'vivo TWS Neo': [F],
  'vivo TWS X1': [N, F],
  'iQOO 耳机': [N, F, S, D, G],
  'iQOO TWS 1': [N, F],
  'iQOO TWS 1e': [N, F],
  'iQOO TWS 1i': [F],
  'iQOO TWS 2': [N, F, G],
  'iQOO TWS 5': [N, F, S, D, G],
  'iQOO TWS 5e': [N, F, S, D, G],
  'iQOO TWS 5i': [F, D, G],
  'iQOO TWS Air': [F],
  'iQOO TWS Air2': [F],
  'iQOO TWS Air3': [F, G],
  'iQOO TWS Air3 Pro': [N, F, G],
  'iQOO TWS Air Pro': [N, F],
});

const NOISE_LEVEL_TEXT = Object.freeze({
  3: '自动调节',
  1: '轻度',
  0: '常规',
  2: '深度降噪',
  5: '飞机',
  6: '地铁',
  7: '公交',
});

const NOISE_DEEP_LEVEL = 2;
const NOISE_DEEP_TEXT = '通用深度';
const NOISE_LEVEL_ORDER = Object.freeze([3, 1, 0, 2, 5, 6, 7]);
const NOISE_SCENE_LEVELS = Object.freeze([5, 6, 7]);

const MULTI_LEVEL_MODELS = new Set([
  'vivo TWS 5',
  'vivo TWS 5 Pro',
  'vivo TWS 5 Hi-Fi',
  'vivo TWS 5e',
  'vivo TWS 4',
  'vivo TWS 4 Hi-Fi',
  'iQOO TWS 5',
  'iQOO TWS 5e',
]);

const EXPERIMENTAL_FEATURES = new Set([FEAT.SPATIAL, FEAT.GAME]);
const UNKNOWN_MODEL_FEATURES = new Set([FEAT.NOISE, FEAT.FIND, FEAT.SPATIAL, FEAT.DUAL, FEAT.GAME, FEAT.WEAR, FEAT.EQ]);

function normalizeModelName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

const DEMO_SUFFIX_RE = /[（(]\s*(?:演示|demo)\s*[)）]/gi;

function stripDemoSuffix(name) {
  return String(name || '').replace(DEMO_SUFFIX_RE, '').trim();
}

const ALIASES = new Map();
function addAliases(target, ...names) {
  for (const alias of names) {
    ALIASES.set(normalizeModelName(alias), target);
  }
}

addAliases(
  'vivo 耳机',
  'vivo Headphones',
  'vivo Headphone',
  'vivo 头戴降噪耳机',
  'vivo 头戴式降噪耳机',
  'vivo Headphones XE W42'
);
addAliases(
  'iQOO 耳机',
  'iQOO Headphones',
  'iQOO Headphone',
  'iQOO 头戴电竞耳机',
  'iQOO 头戴式电竞耳机'
);
addAliases(
  'vivo TWS 5 Hi-Fi',
  'vivo TWS 5 HiFi',
  'vivo TWS 5 Hi-Fi版',
  'vivo TWS 5 HiFi版',
  'vivo TWS 5 HIFI版',
  'vivo TWS 5 Hi-Fi 版',
  'vivo TWS5 Hi-Fi',
  'vivo TWS5 HiFi',
  'DPD2523AB'
);
addAliases(
  'vivo TWS 4 Hi-Fi',
  'vivo TWS 4 HiFi',
  'vivo TWS 4 Hi-Fi版',
  'vivo TWS 4 HiFi版',
  'DPD2328A'
);
addAliases('vivo TWS 5 Pro', 'vivo TWS5 Pro', 'DPD2524A');
addAliases('vivo TWS 5', 'vivo TWS5', 'DPD2523A');

const PROJECT_TO_MODEL = Object.freeze({
  DPD2523AB: 'vivo TWS 5 Hi-Fi',
  DPD2523A: 'vivo TWS 5',
  DPD2524A: 'vivo TWS 5 Pro',
  DPD2523B: 'iQOO TWS 5',
  DPD2543A: 'vivo TWS 5i',
  DPD2543B: 'iQOO TWS 5i',
  DPD2546A: 'vivo TWS 5e',
  DPD2545B: 'iQOO TWS 5e',
  DPD2328A: 'vivo TWS 4 Hi-Fi',
  DPD2327A: 'vivo TWS 4',
  DPD2431A: 'vivo TWS Air3 Pro',
  DPD2431AC: 'vivo TWS Air3 Pro',
  DPD2431B: 'iQOO TWS Air3 Pro',
  DPD2206A: 'vivo TWS 3 Pro',
});

function findModelByProject(projectName) {
  const key = String(projectName || '').replace(/\0.*$/, '').trim().toUpperCase();
  if (!key) return null;
  return PROJECT_TO_MODEL[key] || null;
}

function buildVivoEqOptions(deviceName, { audioEffectMask = null, currentEq = null } = {}) {
  const canonical = findModel(deviceName);
  let mask = null;
  if (audioEffectMask !== null && audioEffectMask !== undefined && Number.isFinite(Number(audioEffectMask))) {
    mask = Number(audioEffectMask);
  } else if (canonical && Object.prototype.hasOwnProperty.call(MODEL_AUDIO_EFFECT_MASK, canonical)) {
    mask = MODEL_AUDIO_EFFECT_MASK[canonical];
  }
  const opts = [0x00, 0x01, 0x02, 0x03].map((code) => ({
    code,
    label: AUDIO_EFFECT_CODES[code],
  }));
  if (mask !== null && (mask & AUDIO_EFFECT_BIT.MONSTER)) {
    opts.push({ code: 0x04, label: '电竞声效' });
  } else if (mask !== null && (mask & AUDIO_EFFECT_BIT.MOVIE)) {
    opts.push({ code: 0x04, label: '沉浸影音' });
  }
  if (mask === null || (mask & AUDIO_EFFECT_BIT.LISTEN_BOOK)) {
    opts.push({ code: 0x05, label: AUDIO_EFFECT_CODES[0x05] });
  }
  if ((mask !== null && (mask & AUDIO_EFFECT_BIT.MASTER_SOUND)) || Number(currentEq) === 0x0b) {
    opts.push({
      code: 0x0b,
      label: AUDIO_EFFECT_CODES[0x0b],
      description: AUDIO_EFFECT_DESCRIPTIONS[0x0b],
      exclusive: true,
    });
  }
  return opts;
}

const KNOWN_NORMALIZED_MODELS = new Map();
for (const [canonical, caps] of Object.entries(MODELS)) {
  KNOWN_NORMALIZED_MODELS.set(normalizeModelName(canonical), { canonical, caps: new Set(caps) });
}

const FORCED_FEATURES = new Map([
  [normalizeModelName('vivo TWS 3e'), new Set([FEAT.DUAL])],
]);

const MODEL_PROFILES = new Map([
  ['vivo TWS Air3 Pro', AIR3_PRO_CAPTURED],
  ['vivo TWS 3e', TWS_3E_V3],
  ['vivo 耳机', HEADPHONES_V4],
  ['iQOO 耳机', HEADPHONES_V4],
]);

function isFamilyName(deviceName) {
  if (!deviceName) return false;
  const n = normalizeModelName(stripDemoSuffix(deviceName));
  return (
    n.startsWith('vivotws') ||
    n.startsWith('iqootws') ||
    n.startsWith('vivoheadphones') ||
    n.startsWith('iqooheadphones') ||
    ALIASES.has(n)
  );
}

function findModel(deviceName) {
  if (!deviceName) return null;
  for (const candidate of [deviceName, stripDemoSuffix(deviceName)]) {
    const n = normalizeModelName(candidate);
    if (!n) continue;
    const hitKnown = KNOWN_NORMALIZED_MODELS.get(n);
    if (hitKnown) return hitKnown.canonical;
    const hitAlias = ALIASES.get(n);
    if (hitAlias) return hitAlias;
  }
  return null;
}

function selectProfile(deviceName) {
  const canonical = findModel(deviceName);
  return (canonical && MODEL_PROFILES.get(canonical)) || FAMILY_DEFAULT_V4;
}

function isHeadphones(deviceName) {
  const m = findModel(deviceName);
  return m === 'vivo 耳机' || m === 'iQOO 耳机';
}

function displayModelName(deviceName) {
  const exact = findModel(deviceName);
  if (exact === 'vivo 耳机') return 'vivo Headphones（头戴）';
  if (exact === 'iQOO 耳机') return 'iQOO Headphones（头戴）';
  if (exact) return exact;
  const n = normalizeModelName(deviceName);
  if (n.startsWith('vivoheadphones') || n.startsWith('iqooheadphones')) {
    return 'vivo / iQOO 头戴（实验）';
  }
  if (isFamilyName(deviceName)) {
    return 'vivo / iQOO TWS（家族兼容）';
  }
  return deviceName || '未知设备';
}

function resolveFeatures(deviceName) {
  const canonical = findModel(deviceName);
  const key = normalizeModelName(canonical || stripDemoSuffix(deviceName));
  const known = KNOWN_NORMALIZED_MODELS.get(key);
  const supported = known ? new Set(known.caps) : new Set(UNKNOWN_MODEL_FEATURES);
  const forced = new Set(FORCED_FEATURES.get(key) || []);
  return {
    supported,
    forced,
    has(f) {
      return supported.has(f);
    },
    visible(f) {
      return supported.has(f) && !forced.has(f);
    },
    isExperimental(f) {
      return supported.has(f) && EXPERIMENTAL_FEATURES.has(f);
    },
    toJSON() {
      const result = {};
      for (const f of Object.values(FEAT)) {
        result[f] = {
          supported: supported.has(f) || f === FEAT.EQ,
          visible: (supported.has(f) && !forced.has(f)) || f === FEAT.EQ,
          forced: forced.has(f),
          experimental: supported.has(f) && EXPERIMENTAL_FEATURES.has(f),
        };
      }
      return result;
    },
  };
}

function isKnownNoiseLevel(level) {
  return Object.prototype.hasOwnProperty.call(NOISE_LEVEL_TEXT, Number(level));
}

function noiseLevelLabel(level) {
  return NOISE_LEVEL_TEXT[Number(level)] || '';
}

function presetNoiseLevels(deviceName) {
  const canonical = findModel(deviceName);
  if (canonical && MULTI_LEVEL_MODELS.has(canonical)) {
    return [...NOISE_LEVEL_ORDER];
  }
  return [];
}

function orderNoiseLevels(levels) {
  const seen = new Set((levels || []).map((x) => Number(x)).filter(Number.isFinite));
  const head = NOISE_LEVEL_ORDER.filter((x) => seen.has(x));
  const tail = Array.from(seen)
    .filter((x) => !NOISE_LEVEL_ORDER.includes(x))
    .sort((a, b) => a - b);
  return [...head, ...tail];
}

function buildNoiseLevelChoices(levels) {
  const list = Array.isArray(levels) ? levels : [];
  if (!list.length) return [];
  const scenes = NOISE_SCENE_LEVELS.filter((x) => list.includes(x));
  const out = [];
  for (const code of list) {
    if (NOISE_SCENE_LEVELS.includes(code) || code === NOISE_DEEP_LEVEL) continue;
    out.push({
      code,
      label: NOISE_LEVEL_TEXT[code] || `0x${code.toString(16).toUpperCase().padStart(2, '0')}`,
      children: null,
    });
  }
  if (list.includes(NOISE_DEEP_LEVEL)) {
    const kids = [
      { code: NOISE_DEEP_LEVEL, label: NOISE_DEEP_TEXT },
      ...scenes.map((c) => ({
        code: c,
        label: NOISE_LEVEL_TEXT[c] || `0x${c.toString(16).toUpperCase().padStart(2, '0')}`,
      })),
    ];
    out.push({
      code: NOISE_DEEP_LEVEL,
      label: NOISE_LEVEL_TEXT[NOISE_DEEP_LEVEL],
      children: kids.length > 1 ? kids : null,
    });
  } else {
    for (const c of scenes) {
      out.push({
        code: c,
        label: NOISE_LEVEL_TEXT[c] || `0x${c.toString(16).toUpperCase().padStart(2, '0')}`,
        children: null,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Frame codec
// ---------------------------------------------------------------------------

function xorChecksum(buf, count) {
  let val = 0;
  for (let i = 0; i < count; i += 1) {
    val ^= buf[i] & 0xff;
  }
  return val & 0xff;
}

function buildFrame(version, vendor, command, payload = Buffer.alloc(0), flags = 0) {
  const pay = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || []);
  const extended = Boolean(flags & FLAG_LENGTH_EXTENSION);
  if (!extended && pay.length > 254) {
    throw new Error('Compact GAIA payload is limited to 254 bytes');
  }
  const headerSize = extended ? 5 : 4;
  const checksumBytes = flags & FLAG_CHECKSUM ? 1 : 0;
  const out = Buffer.alloc(headerSize + COMMAND_BYTES + pay.length + checksumBytes);

  out[0] = PREAMBLE;
  out[1] = version & 0xff;
  out[2] = flags & 0xff;
  if (extended) {
    out[3] = (pay.length >> 8) & 0xff;
    out[4] = pay.length & 0xff;
  } else {
    out[3] = pay.length & 0xff;
  }

  const off = headerSize;
  out[off] = (vendor >> 8) & 0xff;
  out[off + 1] = vendor & 0xff;
  out[off + 2] = (command >> 8) & 0xff;
  out[off + 3] = command & 0xff;
  pay.copy(out, off + COMMAND_BYTES);

  if (checksumBytes) {
    out[out.length - 1] = xorChecksum(out, out.length - 1);
  }
  return out;
}

class GaiaDecoder {
  constructor() {
    this._buf = Buffer.alloc(0);
  }

  reset() {
    this._buf = Buffer.alloc(0);
  }

  offer(chunk) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk || []);
    if (data.length) {
      this._buf = this._buf.length ? Buffer.concat([this._buf, data]) : data;
    }
    const frames = [];
    while (true) {
      const idx = this._buf.indexOf(PREAMBLE);
      if (idx === -1) {
        this._buf = Buffer.alloc(0);
        return frames;
      }
      if (idx > 0) {
        this._buf = this._buf.subarray(idx);
      }
      if (this._buf.length < 4) {
        return frames;
      }
      const flags = this._buf[2] & 0xff;
      const extended = Boolean(flags & FLAG_LENGTH_EXTENSION);
      const headerSize = extended ? 5 : 4;
      if (this._buf.length < headerSize) {
        return frames;
      }
      const payloadLen = extended
        ? ((this._buf[3] & 0xff) << 8) | (this._buf[4] & 0xff)
        : this._buf[3] & 0xff;
      const checksumBytes = flags & FLAG_CHECKSUM ? 1 : 0;
      const total = headerSize + COMMAND_BYTES + payloadLen + checksumBytes;
      if (total > MAX_FRAME_BYTES) {
        this._buf = this._buf.subarray(1);
        continue;
      }
      if (this._buf.length < total) {
        return frames;
      }
      const raw = Buffer.from(this._buf.subarray(0, total));
      if (checksumBytes === 1 && xorChecksum(raw, raw.length - 1) !== raw[raw.length - 1]) {
        // Resync by 1 byte so a false preamble inside noise doesn't swallow the next valid frame
        this._buf = this._buf.subarray(1);
        continue;
      }
      this._buf = this._buf.subarray(total);
      const off = headerSize;
      frames.push({
        version: raw[1],
        flags: raw[2],
        vendor: (raw[off] << 8) | raw[off + 1],
        command: (raw[off + 2] << 8) | raw[off + 3],
        payload: Buffer.from(raw.subarray(off + COMMAND_BYTES, off + COMMAND_BYTES + payloadLen)),
        raw,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// State cache
// ---------------------------------------------------------------------------

class BatteryCache {
  constructor() {
    this.reset();
  }

  reset() {
    this.left = { level: null, charging: false, isStale: true };
    this.right = { level: null, charging: false, isStale: true };
    this.case = { level: null, charging: false, isStale: true };
  }

  markAllStale() {
    this.left.isStale = true;
    this.right.isStale = true;
    this.case.isStale = true;
  }

  update(state) {
    for (const [comp, pct, chg] of [
      [this.left, state.left, state.leftCharging],
      [this.right, state.right, state.rightCharging],
      [this.case, state.case, state.caseCharging],
    ]) {
      if (pct === null || pct === undefined) {
        comp.isStale = true;
      } else {
        comp.level = pct;
        comp.charging = Boolean(chg);
        comp.isStale = false;
      }
    }
  }

  toJSON() {
    return {
      left: { ...this.left },
      right: { ...this.right },
      case: { ...this.case },
    };
  }
}

// ---------------------------------------------------------------------------
// Command encoders
// ---------------------------------------------------------------------------

function _cmd(version, command, payload = Buffer.alloc(0)) {
  return buildFrame(version, VIVO_VENDOR, command, payload);
}

function encodeHandshake() {
  return buildFrame(HANDSHAKE_VERSION, GAIA_VENDOR, CMD.HANDSHAKE);
}

function encodeRegisterNotifications() {
  return CMD.REGISTER_CHAIN.map((c) => buildFrame(HANDSHAKE_VERSION, VIVO_VENDOR, c));
}

function encodeQueryBattery() {
  return buildFrame(HANDSHAKE_VERSION, VIVO_VENDOR, CMD.QUERY_BATTERY);
}

function encodeQueryNoise(profile = FAMILY_DEFAULT_V4) {
  return buildFrame(profile.gaiaVersion, VIVO_VENDOR, CMD.QUERY_NOISE_MODE, profile.noiseQueryPayload);
}

function encodeSetNoise(mode, profile = FAMILY_DEFAULT_V4, level = null) {
  let payload;
  if (level !== null && level !== undefined) {
    payload = Buffer.concat([Buffer.from([Number(mode) & 0xff, Number(level) & 0xff]), profile.noiseSetSuffix.subarray(1)]);
  } else {
    payload = Buffer.concat([Buffer.from([Number(mode) & 0xff]), profile.noiseSetSuffix]);
  }
  return buildFrame(profile.gaiaVersion, VIVO_VENDOR, CMD.SET_NOISE_MODE, payload);
}

function encodeQuerySpatial(profile = FAMILY_DEFAULT_V4) {
  return _cmd(profile.gaiaVersion, CMD.QUERY_SPATIAL_AUDIO);
}

function encodeSetSpatial(enabled, profile = FAMILY_DEFAULT_V4) {
  return _cmd(profile.gaiaVersion, CMD.SET_SPATIAL_AUDIO, Buffer.from([enabled ? 1 : 0]));
}

function encodeQueryLowLatency(profile = FAMILY_DEFAULT_V4) {
  return _cmd(profile.gaiaVersion, CMD.QUERY_LOW_LATENCY);
}

function encodeSetLowLatency(enabled, profile = FAMILY_DEFAULT_V4) {
  return _cmd(profile.gaiaVersion, CMD.SET_LOW_LATENCY, Buffer.from([enabled ? 1 : 0]));
}

function encodeQueryEq(profile = FAMILY_DEFAULT_V4) {
  return _cmd(profile.gaiaVersion, CMD.QUERY_AUDIO_EFFECT);
}

function encodeSetEq(code, profile = FAMILY_DEFAULT_V4) {
  return _cmd(profile.gaiaVersion, CMD.SET_AUDIO_EFFECT, Buffer.from([Number(code) & 0xff]));
}

function encodeFindDevice(start, profile = FAMILY_DEFAULT_V4) {
  return _cmd(profile.gaiaVersion, CMD.SET_FIND_DEVICE, Buffer.from([start ? 1 : 0]));
}

function encodeQueryWear(profile = FAMILY_DEFAULT_V4) {
  return _cmd(profile.gaiaVersion, CMD.QUERY_WEAR_STATE);
}

function encodeSetWearDetection(enabled, profile = FAMILY_DEFAULT_V4) {
  return _cmd(profile.gaiaVersion, CMD.SET_WEAR_DETECTION, Buffer.from([enabled ? 1 : 0]));
}

function encodeQueryFirmware(profile = FAMILY_DEFAULT_V4) {
  return _cmd(profile.gaiaVersion, CMD.QUERY_FIRMWARE);
}

function encodeQueryModel(profile = FAMILY_DEFAULT_V4) {
  return _cmd(profile.gaiaVersion, CMD.QUERY_MODEL);
}

function encodeQuerySupportFeaturesV2(profile = FAMILY_DEFAULT_V4) {
  return _cmd(profile.gaiaVersion, CMD.QUERY_SUPPORT_FEATURES_V2);
}

function encodeQueryMultiConnect(profile = FAMILY_DEFAULT_V4) {
  return _cmd(profile.gaiaVersion, CMD.QUERY_MULTI_CONNECT);
}

function parseMacBytes(mac) {
  if (Buffer.isBuffer(mac) && mac.length >= 6) return mac.subarray(0, 6);
  const hex = String(mac || '')
    .replace(/[:-]/g, '')
    .trim();
  if (hex.length !== 12) return Buffer.alloc(6);
  return Buffer.from(hex, 'hex');
}

function encodeSetMultiConnect(devices, profile = FAMILY_DEFAULT_V4) {
  const parts = [];
  for (const d of devices || []) {
    parts.push(parseMacBytes(d.macBytes || d.mac), Buffer.from([Number(d.status) & 0xff]));
  }
  return _cmd(profile.gaiaVersion, CMD.SET_MULTI_CONNECT, Buffer.concat(parts));
}

function encodeHostTime(dt = new Date(), version = CONTROL_VERSION) {
  const y = dt.getFullYear();
  const payload = Buffer.from([
    Math.floor(y / 100) & 0xff,
    y % 100,
    dt.getMonth() + 1,
    dt.getDate(),
    dt.getHours(),
    dt.getMinutes(),
    dt.getSeconds(),
  ]);
  return _cmd(version, CMD.HOST_TIME_RESPONSE, payload);
}

function buildInitialCommands(profile = FAMILY_DEFAULT_V4, { spatial = false, game = false } = {}) {
  const cmds = [encodeHandshake()];
  if (profile.registerNotifications) {
    cmds.push(...encodeRegisterNotifications());
  }
  cmds.push(
    encodeQueryBattery(),
    encodeQueryNoise(profile),
    encodeQueryFirmware(profile),
    encodeQueryModel(profile),
    encodeQuerySupportFeaturesV2(profile),
    encodeQueryWear(profile),
    encodeQueryEq(profile)
  );
  if (spatial) cmds.push(encodeQuerySpatial(profile));
  if (game) cmds.push(encodeQueryLowLatency(profile));
  return cmds;
}

// ---------------------------------------------------------------------------
// Response parsers
// ---------------------------------------------------------------------------

function _pct(b) {
  const v = b & 0xff;
  return v >= 0 && v <= 100 ? v : null;
}

function parseBattery(fr) {
  if (!fr || fr.vendor !== VIVO_VENDOR || fr.command !== CMD.REPORT_BATTERY) return null;
  const p = fr.payload;
  if (!p || p.length < 5 || p[0] !== 0) return null;
  return {
    left: _pct(p[1]),
    right: _pct(p[2]),
    case: _pct(p[3]),
    leftCharging: Boolean(p[4] & 0x01),
    rightCharging: Boolean(p[4] & 0x02),
    caseCharging: Boolean(p[4] & 0x04),
  };
}

function parseNoiseState(fr) {
  if (!fr || fr.vendor !== VIVO_VENDOR || (fr.command !== CMD.ACK_NOISE_MODE && fr.command !== CMD.REPORT_NOISE_MODE)) {
    return null;
  }
  const p = fr.payload;
  if (!p || p.length < 2 || p[0] !== 0) return null;
  const mode = p[1];
  if (mode !== NoiseMode.ANC && mode !== NoiseMode.OFF && mode !== NoiseMode.TRANSPARENCY) {
    return null;
  }
  const level = p.length >= 4 ? p[2] : null;
  return { mode, level };
}

function _parseBoolSwitch(fr, ackCmd, reportCmd) {
  if (!fr || fr.vendor !== VIVO_VENDOR || (fr.command !== ackCmd && fr.command !== reportCmd)) {
    return null;
  }
  const p = fr.payload;
  if (p && p.length >= 2 && p[0] === 0 && (p[1] === 0 || p[1] === 1)) {
    return Boolean(p[1]);
  }
  return null;
}

function parseSpatial(fr) {
  return _parseBoolSwitch(fr, CMD.ACK_SPATIAL_AUDIO, CMD.REPORT_SPATIAL_AUDIO);
}

function parseLowLatency(fr) {
  return _parseBoolSwitch(fr, CMD.ACK_LOW_LATENCY, CMD.REPORT_LOW_LATENCY);
}

function parseWearDetection(fr) {
  return _parseBoolSwitch(fr, CMD.ACK_WEAR_DETECTION, CMD.REPORT_WEAR_DETECTION);
}

function parseEq(fr) {
  if (!fr || fr.vendor !== VIVO_VENDOR || (fr.command !== CMD.ACK_AUDIO_EFFECT && fr.command !== CMD.REPORT_AUDIO_EFFECT)) {
    return null;
  }
  const p = fr.payload;
  if (p && p.length >= 2 && p[0] === 0) return p[1];
  return null;
}

function parseFind(fr) {
  if (!fr || fr.vendor !== VIVO_VENDOR || fr.command !== CMD.ACK_FIND_DEVICE) return null;
  const p = fr.payload;
  if (p && p.length >= 2 && p[0] === 0 && (p[1] === 0 || p[1] === 1)) {
    return Boolean(p[1]);
  }
  return null;
}

function parseWear(fr) {
  if (!fr || fr.vendor !== VIVO_VENDOR || fr.command !== CMD.REPORT_WEAR_STATE) return null;
  const p = fr.payload;
  if (!p || p.length === 0) return null;
  const flags = p.length >= 2 ? p[1] : p[0];
  const ear = (inCaseBit, wornBit) => {
    if (flags & wornBit) return 'worn';
    if (flags & inCaseBit) return 'in_case';
    return 'removed';
  };
  return {
    left: ear(WEAR_LEFT_IN_CASE, WEAR_LEFT_WORN),
    right: ear(WEAR_RIGHT_IN_CASE, WEAR_RIGHT_WORN),
    flags,
  };
}

function parseFirmware(fr) {
  if (!fr || fr.vendor !== VIVO_VENDOR || fr.command !== CMD.REPORT_FIRMWARE) return null;
  const p = fr.payload;
  if (p && p.length >= 7 && p[0] === 0 && p[2] <= 99 && p[5] <= 99 && p[6] <= 99) {
    return `${p[2]}.${p[5]}.${p[6]}`;
  }
  return null;
}

function parsePlatformInfo(fr) {
  if (!fr || fr.vendor !== VIVO_VENDOR || fr.command !== CMD.REPORT_MODEL) return null;
  const p = fr.payload;
  if (!p || p.length < 4 || p[0] !== 0) return null;
  const platformLen = p[1] & 0xff;
  const platStart = 2;
  const platEnd = platStart + platformLen;
  if (platEnd >= p.length) return null;
  const platform = p.subarray(platStart, platEnd).toString('utf8').replace(/\0.*$/, '').trim();
  const projectLen = p[platEnd] & 0xff;
  const projStart = platEnd + 1;
  const projEnd = projStart + projectLen;
  if (projEnd > p.length) return null;
  const project = p.subarray(projStart, projEnd).toString('utf8').replace(/\0.*$/, '').trim();
  return {
    platform,
    project,
    canonicalModel: findModelByProject(project),
  };
}

function parseSupportFeaturesV2(fr) {
  if (!fr || fr.vendor !== VIVO_VENDOR || fr.command !== CMD.REPORT_SUPPORT_FEATURES_V2) return null;
  const p = fr.payload;
  if (!p || p.length < 3 || p[0] !== 0) return null;
  const features = {};
  for (let i = 1; i + 1 < p.length; i += 2) {
    features[p[i] & 0xff] = p[i + 1] & 0xff;
  }
  const hasAe = Object.prototype.hasOwnProperty.call(features, EARBUD_FEATURE_ID.AUDIO_EFFECT);
  const hasNr = Object.prototype.hasOwnProperty.call(features, EARBUD_FEATURE_ID.NOISE_REDUCTION);
  return {
    features,
    audioEffectMask: hasAe ? features[EARBUD_FEATURE_ID.AUDIO_EFFECT] : null,
    hifi: Boolean(features[EARBUD_FEATURE_ID.HIFI] > 0),
    noiseReductionVersion: hasNr ? features[EARBUD_FEATURE_ID.NOISE_REDUCTION] : null,
  };
}

function formatMacBytes(macBuf) {
  return Array.from(macBuf.subarray(0, 6))
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join(':');
}

function parseMultiConnect(fr) {
  if (!fr || fr.vendor !== VIVO_VENDOR || fr.command !== CMD.REPORT_MULTI_CONNECT) return null;
  const p = fr.payload;
  if (!p || p.length < 2 || p[0] !== 0) return null;
  const count = p[1];
  let off = 2;
  const devices = [];
  for (let i = 0; i < count; i += 1) {
    if (off + 11 > p.length) return null;
    const macBytes = Buffer.from(p.subarray(off, off + 6));
    const raw3 = Buffer.from(p.subarray(off + 6, off + 9));
    const status = p[off + 9];
    const nameLen = p[off + 10];
    if (off + 11 + nameLen > p.length) return null;
    const name = p.subarray(off + 11, off + 11 + nameLen).toString('utf8');
    devices.push({
      mac: formatMacBytes(macBytes),
      macBytes,
      raw3,
      status,
      active: status === MC_CONNECTED_ACTIVE,
      name,
    });
    off += 11 + nameLen;
  }
  return { status: p[0], devices };
}

function isPeerTimeRequest(fr) {
  return Boolean(fr && fr.vendor === VIVO_VENDOR && fr.command === CMD.PEER_TIME_REQUEST);
}

// ---------------------------------------------------------------------------
// Demo loopback transport (models vivo TWS 5 with full capabilities)
// ---------------------------------------------------------------------------

class DemoTwsTransport extends EventEmitter {
  constructor(name = 'vivo TWS 5（演示）') {
    super();
    this.deviceName = name;
    this.connected = false;
    this._decoder = new GaiaDecoder();
    this._profile = selectProfile(name);
    this._noiseMode = NoiseMode.OFF;
    this._noiseLevel = 3; // 自动调节
    this._spatial = false;
    this._game = false;
    this._eq = 0;
    this._finding = false;
    this._wearDetection = true;
    this._left = 88;
    this._right = 85;
    this._case = 92;
    this._mcDevices = [
      { macBytes: Buffer.from([0xaa, 0xbb, 0xcc, 0x11, 0x22, 0x33]), name: 'vivo X300 Pro', status: MC_CONNECTED_INACTIVE },
      { macBytes: Buffer.from([0x11, 0x22, 0x33, 0x44, 0x55, 0x66]), name: '这台电脑', status: MC_CONNECTED_ACTIVE },
    ];
  }

  async connect() {
    this.connected = true;
    this.emit('connected');
    this._emitLater(buildFrame(CONTROL_VERSION, VIVO_VENDOR, CMD.PEER_TIME_REQUEST, Buffer.from([0x00])), 10);
  }

  send(data) {
    if (!this.connected) return;
    for (const fr of this._decoder.offer(data)) {
      this._handleFrame(fr);
    }
  }

  close() {
    if (!this.connected) return;
    this.connected = false;
    this.emit('close', { reason: 'local' });
  }

  _emitLater(frameBuf, delayMs = 8) {
    const t = setTimeout(() => {
      if (this.connected) this.emit('data', frameBuf);
    }, delayMs);
    if (typeof t.unref === 'function') t.unref();
  }

  _mcPayload() {
    const parts = [Buffer.from([0, this._mcDevices.length])];
    for (const d of this._mcDevices) {
      const nb = Buffer.from(d.name, 'utf8');
      parts.push(d.macBytes, Buffer.from([0, 0, 0, d.status, nb.length]), nb);
    }
    return Buffer.concat(parts);
  }

  _handleFrame(fr) {
    const v = this._profile.gaiaVersion;
    if (fr.vendor === GAIA_VENDOR && fr.command === CMD.HANDSHAKE) {
      this._emitLater(buildFrame(HANDSHAKE_VERSION, GAIA_VENDOR, CMD.HANDSHAKE_RESPONSE, Buffer.from([0x00])));
      return;
    }
    if (CMD.REGISTER_CHAIN.includes(fr.command)) {
      this._emitLater(buildFrame(HANDSHAKE_VERSION, VIVO_VENDOR, fr.command | 0x8000, Buffer.from([0x00])));
      return;
    }
    if (fr.command === CMD.QUERY_BATTERY) {
      this._emitLater(
        buildFrame(HANDSHAKE_VERSION, VIVO_VENDOR, CMD.REPORT_BATTERY, Buffer.from([0, this._left, this._right, this._case, 0x04]))
      );
      return;
    }
    if (fr.command === CMD.QUERY_NOISE_MODE) {
      this._emitLater(
        buildFrame(v, VIVO_VENDOR, CMD.REPORT_NOISE_MODE, Buffer.from([0, this._noiseMode, this._noiseLevel, 0x01]))
      );
      return;
    }
    if (fr.command === CMD.SET_NOISE_MODE && fr.payload.length >= 1) {
      this._noiseMode = fr.payload[0];
      if (fr.payload.length >= 2) {
        this._noiseLevel = fr.payload[1];
      }
      const body = Buffer.from([0, this._noiseMode, this._noiseLevel, 0x01]);
      this._emitLater(buildFrame(v, VIVO_VENDOR, CMD.ACK_NOISE_MODE, body));
      this._emitLater(buildFrame(v, VIVO_VENDOR, CMD.REPORT_NOISE_MODE, body), 15);
      return;
    }
    if (fr.command === CMD.QUERY_SPATIAL_AUDIO) {
      this._emitLater(buildFrame(v, VIVO_VENDOR, CMD.REPORT_SPATIAL_AUDIO, Buffer.from([0, this._spatial ? 1 : 0])));
      return;
    }
    if (fr.command === CMD.SET_SPATIAL_AUDIO && fr.payload.length >= 1) {
      this._spatial = Boolean(fr.payload[0]);
      this._emitLater(buildFrame(v, VIVO_VENDOR, CMD.ACK_SPATIAL_AUDIO, Buffer.from([0, this._spatial ? 1 : 0])));
      return;
    }
    if (fr.command === CMD.QUERY_LOW_LATENCY) {
      this._emitLater(buildFrame(v, VIVO_VENDOR, CMD.REPORT_LOW_LATENCY, Buffer.from([0, this._game ? 1 : 0])));
      return;
    }
    if (fr.command === CMD.SET_LOW_LATENCY && fr.payload.length >= 1) {
      this._game = Boolean(fr.payload[0]);
      this._emitLater(buildFrame(v, VIVO_VENDOR, CMD.ACK_LOW_LATENCY, Buffer.from([0, this._game ? 1 : 0])));
      return;
    }
    if (fr.command === CMD.QUERY_AUDIO_EFFECT) {
      this._emitLater(buildFrame(v, VIVO_VENDOR, CMD.REPORT_AUDIO_EFFECT, Buffer.from([0, this._eq])));
      return;
    }
    if (fr.command === CMD.SET_AUDIO_EFFECT && fr.payload.length >= 1) {
      this._eq = fr.payload[0];
      this._emitLater(buildFrame(v, VIVO_VENDOR, CMD.ACK_AUDIO_EFFECT, Buffer.from([0, this._eq])));
      return;
    }
    if (fr.command === CMD.SET_FIND_DEVICE && fr.payload.length >= 1) {
      this._finding = Boolean(fr.payload[0]);
      this._emitLater(buildFrame(v, VIVO_VENDOR, CMD.ACK_FIND_DEVICE, Buffer.from([0, this._finding ? 1 : 0])));
      return;
    }
    if (fr.command === CMD.QUERY_WEAR_STATE) {
      this._emitLater(
        buildFrame(v, VIVO_VENDOR, CMD.REPORT_WEAR_STATE, Buffer.from([0, WEAR_LEFT_WORN | WEAR_RIGHT_WORN]))
      );
      return;
    }
    if (fr.command === CMD.SET_WEAR_DETECTION && fr.payload.length >= 1) {
      this._wearDetection = Boolean(fr.payload[0]);
      this._emitLater(buildFrame(v, VIVO_VENDOR, CMD.ACK_WEAR_DETECTION, Buffer.from([0, this._wearDetection ? 1 : 0])));
      return;
    }
    if (fr.command === CMD.QUERY_FIRMWARE) {
      this._emitLater(buildFrame(v, VIVO_VENDOR, CMD.REPORT_FIRMWARE, Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x09, 0x0c])));
      return;
    }
    if (fr.command === CMD.QUERY_MODEL) {
      const canonical = findModel(this.deviceName);
      const project =
        canonical === 'vivo TWS 5 Hi-Fi'
          ? 'DPD2523AB'
          : canonical === 'vivo TWS 5 Pro'
            ? 'DPD2524A'
            : canonical === 'iQOO TWS 5'
              ? 'DPD2523B'
              : 'DPD2523A';
      const platBuf = Buffer.from('BES2700', 'utf8');
      const projBuf = Buffer.from(project, 'utf8');
      this._emitLater(
        buildFrame(
          v,
          VIVO_VENDOR,
          CMD.REPORT_MODEL,
          Buffer.concat([Buffer.from([0, platBuf.length]), platBuf, Buffer.from([projBuf.length]), projBuf])
        )
      );
      return;
    }
    if (fr.command === CMD.QUERY_SUPPORT_FEATURES_V2) {
      const canonical = findModel(this.deviceName);
      const mask = (canonical && MODEL_AUDIO_EFFECT_MASK[canonical]) || 12;
      const isHiFi = Boolean(canonical && canonical.includes('Hi-Fi'));
      this._emitLater(
        buildFrame(
          v,
          VIVO_VENDOR,
          CMD.REPORT_SUPPORT_FEATURES_V2,
          Buffer.from([0, EARBUD_FEATURE_ID.AUDIO_EFFECT, mask, EARBUD_FEATURE_ID.HIFI, isHiFi ? 1 : 0])
        )
      );
      return;
    }
    if (fr.command === CMD.QUERY_MULTI_CONNECT) {
      this._emitLater(buildFrame(v, VIVO_VENDOR, CMD.REPORT_MULTI_CONNECT, this._mcPayload()));
      return;
    }
    if (fr.command === CMD.SET_MULTI_CONNECT && fr.payload.length >= 2) {
      const count = fr.payload[1];
      let off = 2;
      const updates = new Map();
      for (let i = 0; i < count; i += 1) {
        if (off + 7 > fr.payload.length) break;
        const macHex = formatMacBytes(fr.payload.subarray(off, off + 6));
        const st = fr.payload[off + 6];
        updates.set(macHex, st);
        off += 7;
      }
      this._mcDevices = this._mcDevices.map((d) => {
        const key = formatMacBytes(d.macBytes);
        return updates.has(key) ? { ...d, status: updates.get(key) } : d;
      });
    }
  }
}

module.exports = {
  PREAMBLE,
  FLAG_CHECKSUM,
  FLAG_LENGTH_EXTENSION,
  VIVO_VENDOR,
  GAIA_VENDOR,
  HANDSHAKE_VERSION,
  CONTROL_VERSION,
  VIVO_GAIA_UUID,
  NoiseMode,
  CMD,
  FEAT,
  WEAR_LEFT_IN_CASE,
  WEAR_RIGHT_IN_CASE,
  WEAR_LEFT_WORN,
  WEAR_RIGHT_WORN,
  MC_DISCONNECTED,
  MC_CONNECTED_INACTIVE,
  MC_CONNECTED_ACTIVE,
  AUDIO_EFFECT_CODES,
  AUDIO_EFFECT_BIT,
  AUDIO_EFFECT_DESCRIPTIONS,
  MODEL_AUDIO_EFFECT_MASK,
  EARBUD_FEATURE_ID,
  PROJECT_TO_MODEL,
  EQ_OPTIONS,
  AIR3_PRO_CAPTURED,
  TWS_3E_V3,
  FAMILY_DEFAULT_V4,
  HEADPHONES_V4,
  MODELS,
  NOISE_LEVEL_TEXT,
  NOISE_DEEP_LEVEL,
  NOISE_DEEP_TEXT,
  NOISE_LEVEL_ORDER,
  NOISE_SCENE_LEVELS,
  MULTI_LEVEL_MODELS,
  normalizeModelName,
  stripDemoSuffix,
  isFamilyName,
  findModel,
  findModelByProject,
  selectProfile,
  isHeadphones,
  displayModelName,
  resolveFeatures,
  buildVivoEqOptions,
  isKnownNoiseLevel,
  noiseLevelLabel,
  presetNoiseLevels,
  orderNoiseLevels,
  buildNoiseLevelChoices,
  buildFrame,
  GaiaDecoder,
  BatteryCache,
  encodeHandshake,
  encodeRegisterNotifications,
  encodeQueryBattery,
  encodeQueryNoise,
  encodeSetNoise,
  encodeQuerySpatial,
  encodeSetSpatial,
  encodeQueryLowLatency,
  encodeSetLowLatency,
  encodeQueryEq,
  encodeSetEq,
  encodeFindDevice,
  encodeQueryWear,
  encodeSetWearDetection,
  encodeQueryFirmware,
  encodeQueryModel,
  encodeQuerySupportFeaturesV2,
  encodeQueryMultiConnect,
  encodeSetMultiConnect,
  encodeHostTime,
  buildInitialCommands,
  parseBattery,
  parseNoiseState,
  parseSpatial,
  parseLowLatency,
  parseWearDetection,
  parseEq,
  parseFind,
  parseWear,
  parseFirmware,
  parsePlatformInfo,
  parseSupportFeaturesV2,
  parseMultiConnect,
  isPeerTimeRequest,
  DemoTwsTransport,
};
