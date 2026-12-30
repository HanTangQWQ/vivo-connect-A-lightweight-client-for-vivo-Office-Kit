'use strict';

/**
 * OPPO / OnePlus / realme earbuds OPO v1 RFCOMM protocol codec, model registry,
 * 4-level ANC intensity mapping, and in-memory DemoOppoTransport loopback.
 *
 * Adapted from `vivotwscontrollerforwin11` and community GPL-3.0 projects:
 *   - TIANLI0/EncoDeck (`docs/PROTOCOL_FINDINGS.md`, GPL-3.0)
 *   - Swastik36/OPPO-Earbuds (`docs/PROTOCOL.md`, GPL-3.0)
 *   - Zhaoyi-ya/OppoPodsManager (GPL-3.0)
 */

const { EventEmitter } = require('events');

const OPPO_CONTROL_UUID = '0000079a-d102-11e1-9b23-00025b00a5a5';
const OPPO_LEGACY_UUID = '00001107-d102-11e1-9b23-00025b00a5a5';
const OPPO_SPP_UUID = '00001101-0000-1000-8000-00805f9b34fb';

const OPPO_RFCOMM_ATTEMPTS = Object.freeze([
  { uuid: OPPO_CONTROL_UUID, port: 0 },
  { uuid: OPPO_CONTROL_UUID, port: 15 },
  { uuid: OPPO_LEGACY_UUID, port: 0 },
  { uuid: OPPO_LEGACY_UUID, port: 15 },
  { uuid: OPPO_SPP_UUID, port: 0 },
]);

const OPPO_FRAME_START = 0xaa;

const OPPO_CMD = Object.freeze({
  HANDSHAKE: 0x0100,
  PRODUCT_ID: 0x0103,
  FIRMWARE: 0x0105,
  BATTERY: 0x0106,
  WEAR: 0x0109,
  NOISE_GET: 0x010c,
  SWITCH_GET: 0x010d,
  EQ_GET: 0x010f,
  SPATIAL_GET: 0x012a,

  FIND: 0x0400,
  SWITCH_SET: 0x0403,
  NOISE_SET: 0x0404,
  EQ_SET: 0x0406,
  SPATIAL_SET: 0x0422,

  EVENTS_GET: 0x0200,
  EVENTS_SUB: 0x0205,
  HOST_TIME: 0x8500,

  EVENT_BATTERY: 0x0201,
  EVENT_WEAR: 0x0202,
  EVENT_NOISE: 0x0203,
  EVENT_SWITCH: 0x0503,
  EVENT_EQ: 0x0504,
  PEER_TIME_REQ: 0x0500,
  PEER_CAP_REQ: 0x051c,
});

const OPPO_SUBSCRIBE_EVENTS = Object.freeze([0x01, 0x02, 0x03]);

const OPPO_NOISE_OFF = 0;
const OPPO_NOISE_ANC = 1;
const OPPO_NOISE_TRANSPARENCY = 2;

const OPPO_NOISE_LEVEL_DEEP = 4;
const OPPO_NOISE_LEVEL_MID = 5;
const OPPO_NOISE_LEVEL_LIGHT = 6;
const OPPO_NOISE_LEVEL_SMART = 7;
const OPPO_NOISE_LEVEL_ADAPTIVE = 11;

const OPPO_NOISE_LEVEL_ORDER = Object.freeze([
  { code: OPPO_NOISE_LEVEL_LIGHT, label: '轻度' },
  { code: OPPO_NOISE_LEVEL_MID, label: '中度' },
  { code: OPPO_NOISE_LEVEL_DEEP, label: '深度' },
  { code: OPPO_NOISE_LEVEL_ADAPTIVE, label: '自适应' },
]);

const OPPO_ADAPTIVE_INDEXES = new Set([OPPO_NOISE_LEVEL_SMART, OPPO_NOISE_LEVEL_ADAPTIVE, 12, 13, 14]);
const OPPO_LEVEL_INDEXES = new Set([
  OPPO_NOISE_LEVEL_DEEP,
  OPPO_NOISE_LEVEL_MID,
  OPPO_NOISE_LEVEL_LIGHT,
  ...OPPO_ADAPTIVE_INDEXES,
]);

const OPPO_SWITCH_WEAR_DETECT = 4;
const OPPO_SWITCH_GAME = 6;
const OPPO_SWITCH_DUAL = 17;
const OPPO_SWITCH_SPATIAL_V1 = 27;
const OPPO_SWITCH_HEAD_TRACK = 59;

const OPPO_STATUS_TEXT = Object.freeze({
  0x00: '成功',
  0x09: '耳机忙碌或被其它设备占用',
  0x0e: '需要先戴上耳机',
  0x0f: '耳机忙碌',
  0x10: '耳机电量过低',
});

const OPPO_INDEX_TO_UI = Object.freeze({
  0: 1,
  3: 1,
  1: 0,
  4: 0,
  5: 0,
  6: 0,
  7: 0,
  11: 0,
  12: 0,
  13: 0,
  14: 0,
  2: 2,
  8: 2,
});

const OPPO_UI_TO_INDEX = Object.freeze({
  0: OPPO_NOISE_ANC,
  1: OPPO_NOISE_OFF,
  2: OPPO_NOISE_TRANSPARENCY,
});

const OPPO_EQ_OPTIONS = Object.freeze([
  { code: 0, label: '丹拿原声' },
  { code: 1, label: '清亮高音' },
  { code: 2, label: '纯享人声' },
  { code: 3, label: '澎湃低音' },
  { code: 7, label: '丹拿高解析' },
]);

// 60 canonical models across OPPO Enco / OnePlus Buds / realme Buds
const OPPO_MODELS = Object.freeze([
  'OPPO Enco X4', 'OPPO Enco X3', 'OPPO Enco X2', 'OPPO Enco X',
  'OPPO Enco Free4', 'OPPO Enco Free3', 'OPPO Enco Free2', 'OPPO Enco Free2i', 'OPPO Enco Free',
  'OPPO Enco Air5 Pro', 'OPPO Enco Air5s', 'OPPO Enco Air5',
  'OPPO Enco Air4 Pro', 'OPPO Enco Air4', 'OPPO Enco Air3 Pro', 'OPPO Enco Air3',
  'OPPO Enco Air2 Pro', 'OPPO Enco Air2s', 'OPPO Enco Air2', 'OPPO Enco Air',
  'OPPO Enco Buds3 Pro', 'OPPO Enco Buds3', 'OPPO Enco Buds2', 'OPPO Enco Buds',
  'OPPO Enco R3', 'OPPO Enco R2',
  'OPPO Enco W51', 'OPPO Enco W31',
  'OPPO Enco M32', 'OPPO Enco M31',
  'OnePlus Buds Pro 3', 'OnePlus Buds Pro 2', 'OnePlus Buds Pro',
  'OnePlus Buds 4', 'OnePlus Buds 3', 'OnePlus Buds',
  'OnePlus Nord Buds 3 Pro', 'OnePlus Nord Buds 3', 'OnePlus Nord Buds 2r',
  'OnePlus Nord Buds 2', 'OnePlus Nord Buds', 'OnePlus Buds N',
  'OnePlus Buds Z2', 'OnePlus Buds Z',
  'realme Buds Air 7 Pro', 'realme Buds Air 6 Pro', 'realme Buds Air 6',
  'realme Buds Air 5 Pro', 'realme Buds Air 5', 'realme Buds Air 4 Pro',
  'realme Buds Air 4', 'realme Buds Air 3 Pro', 'realme Buds Air 3',
  'realme Buds Air 2 Pro', 'realme Buds Air 2', 'realme Buds Air',
  'realme Buds T300', 'realme Buds T110', 'realme Buds T100',
  'realme Buds Q2s',
]);

const OPPO_FAMILY_PREFIXES = Object.freeze(['oppo enco', 'oneplus buds', 'oneplus nord buds', 'realme buds']);
const OPPO_VENDOR_PREFIXES = Object.freeze(['oppo ', 'oneplus ', 'realme ']);

const OPPO_MULTI_LEVEL_MODELS = Object.freeze({
  'OPPO Enco X4': [6, 5, 4, 11],
  'OPPO Enco X3': [6, 5, 4, 11],
  'OPPO Enco X2': [6, 5, 4, 11],
  'OPPO Enco X': [6, 4],
  'OPPO Enco Free4': [6, 5, 4, 11],
  'OPPO Enco Air5 Pro': [6, 5, 4, 11],
  'OPPO Enco Air4 Pro': [6, 5, 4, 11],
  'OPPO Enco Air3 Pro': [6, 5, 4, 11],
  'OnePlus Buds Pro 3': [6, 5, 4, 11],
  'realme Buds Air 6 Pro': [6, 5, 4, 11],
});

const OPPO_ADAPTIVE_LEAF_MODELS = Object.freeze({
  'OPPO Enco X4': 11,
  'OPPO Enco Free4': 11,
  'OPPO Enco X3': 7,
  'OPPO Enco X2': 7,
  'OPPO Enco Air5 Pro': 7,
  'OPPO Enco Air4 Pro': 7,
  'OPPO Enco Air3 Pro': 7,
  'OnePlus Buds Pro 3': 7,
  'realme Buds Air 6 Pro': 7,
});

const SUFFIX_RE = /\s*(?:\([^)]*\)|\[[^\]]*\]|（[^）]*）|\b(?:l|r|left|right|le|ble|audio)\b)\s*$/i;
const NORM_TO_CANON = new Map(OPPO_MODELS.map((m) => [m.toLowerCase(), m]));
const BARE_TO_CANON = new Map();
for (const m of OPPO_MODELS) {
  let bare = m.toLowerCase();
  for (const p of OPPO_VENDOR_PREFIXES) {
    if (bare.startsWith(p)) {
      bare = bare.slice(p.length);
      break;
    }
  }
  if (!BARE_TO_CANON.has(bare)) BARE_TO_CANON.set(bare, m);
}

function normalizeOppoName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ');
}

function _stripVendor(n) {
  for (const p of OPPO_VENDOR_PREFIXES) {
    if (n.startsWith(p)) return n.slice(p.length);
  }
  return n;
}

function _stripSuffix(n) {
  let cur = n;
  while (true) {
    const next = cur.replace(SUFFIX_RE, '').trim();
    if (next === cur) return cur;
    cur = next;
  }
}

function findOppoModel(deviceName) {
  const n = normalizeOppoName(deviceName);
  if (!n) return null;
  const bare = _stripVendor(n);
  for (const c of [n, _stripSuffix(n), bare, _stripSuffix(bare)]) {
    const hit = NORM_TO_CANON.get(c);
    if (hit) return hit;
  }
  return null;
}

function _canonicalOppo(deviceName) {
  const exact = findOppoModel(deviceName);
  if (exact) return exact;
  const n = normalizeOppoName(deviceName);
  if (!n) return null;
  return BARE_TO_CANON.get(_stripSuffix(n)) || BARE_TO_CANON.get(n) || null;
}

function isOppoFamilyName(deviceName) {
  const n = normalizeOppoName(deviceName);
  if (!n) return false;
  return OPPO_FAMILY_PREFIXES.some((p) => n.startsWith(p));
}

function displayOppoModelName(deviceName) {
  const exact = findOppoModel(deviceName);
  if (exact) return exact;
  if (isOppoFamilyName(deviceName)) return 'OPPO / 一加 / realme 耳机（家族兼容）';
  return deviceName || '未知设备';
}

function brandOfOppo(deviceName) {
  const n = normalizeOppoName(deviceName);
  if (n.startsWith('oneplus')) return 'OnePlus';
  if (n.startsWith('realme')) return 'realme';
  return 'OPPO';
}

function oppoNoiseLevels(deviceName) {
  const exact = _canonicalOppo(deviceName);
  if (!exact) return [];
  return OPPO_MULTI_LEVEL_MODELS[exact] ? [...OPPO_MULTI_LEVEL_MODELS[exact]] : [];
}

function sortOppoLevels(levels) {
  const set = new Set((levels || []).map((x) => Number(x)));
  return OPPO_NOISE_LEVEL_ORDER.map((x) => x.code).filter((c) => set.has(c));
}

function buildOppoNoiseLevelChoices(levels) {
  const list = Array.isArray(levels) ? levels : [];
  if (!list.length) return [];
  const labelMap = new Map(OPPO_NOISE_LEVEL_ORDER.map((o) => [o.code, o.label]));
  return list.map((code) => ({
    code,
    label: labelMap.get(code) || `0x${code.toString(16)}`,
    children: null,
  }));
}

function oppoLevelLabel(code) {
  const hit = OPPO_NOISE_LEVEL_ORDER.find((o) => o.code === Number(code));
  return hit ? hit.label : '';
}

function oppoAdaptiveLeaf(deviceName) {
  const exact = _canonicalOppo(deviceName);
  return (exact && OPPO_ADAPTIVE_LEAF_MODELS[exact]) || OPPO_NOISE_LEVEL_ADAPTIVE;
}

function oppoHasAdaptiveHint(deviceName) {
  const exact = _canonicalOppo(deviceName);
  return Boolean(exact && Object.prototype.hasOwnProperty.call(OPPO_ADAPTIVE_LEAF_MODELS, exact));
}

function oppoLevelOf(index) {
  const i = Number(index);
  if (!Number.isFinite(i)) return null;
  if (i === OPPO_NOISE_LEVEL_DEEP || i === OPPO_NOISE_LEVEL_MID || i === OPPO_NOISE_LEVEL_LIGHT) {
    return i;
  }
  if (OPPO_ADAPTIVE_INDEXES.has(i)) return OPPO_NOISE_LEVEL_ADAPTIVE;
  return null;
}

function isOppoLevelIndex(index) {
  const i = Number(index);
  return Number.isFinite(i) && OPPO_LEVEL_INDEXES.has(i);
}

// ---------------------------------------------------------------------------
// Frame codec
// ---------------------------------------------------------------------------

function encodeVarint(val) {
  let v = val >>> 0;
  const out = [];
  while (true) {
    const b = v & 0x7f;
    v >>>= 7;
    if (v) out.push(b | 0x80);
    else {
      out.push(b);
      return Buffer.from(out);
    }
  }
}

function decodeVarint(buf, pos) {
  let val = 0;
  let shift = 0;
  let p = pos;
  while (p < buf.length) {
    const b = buf[p++];
    val |= (b & 0x7f) << shift;
    if (!(b & 0x80)) return [val, p];
    shift += 7;
    if (shift > 21) return [null, p];
  }
  return [null, p];
}

function buildOppoFrame(cmd, seq = 0, payload = Buffer.alloc(0)) {
  const pay = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || []);
  const app = Buffer.alloc(5 + pay.length);
  app.writeUInt16LE(cmd & 0xffff, 0);
  app[2] = seq & 0xff;
  app.writeUInt16LE(pay.length, 3);
  pay.copy(app, 5);
  const body = Buffer.concat([Buffer.from([0x00, 0x00]), app]);
  return Buffer.concat([Buffer.from([OPPO_FRAME_START]), encodeVarint(body.length), body]);
}

function parseOppoBody(body) {
  if (!body || body.length < 2) return null;
  const ctrl = body[0];
  if (ctrl & 0x03) return null; // drop fragmented frames
  const app = body.subarray(2);
  if (app.length < 5) return null;
  const cmd = app.readUInt16LE(0);
  const seq = app[2];
  const plen = app.readUInt16LE(3);
  if (5 + plen > app.length) return null;
  const payload = Buffer.from(app.subarray(5, 5 + plen));
  const status = payload.length > 0 ? payload[0] : -1;
  return { cmd, seq, payload, status, fragmented: false };
}

class OppoDecoder {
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
    const out = [];
    while (true) {
      const start = this._buf.indexOf(OPPO_FRAME_START);
      if (start === -1) {
        this._buf = Buffer.alloc(0);
        return out;
      }
      if (start > 0) this._buf = this._buf.subarray(start);
      if (this._buf.length < 2) return out;
      const [length, bodyPos] = decodeVarint(this._buf, 1);
      if (length === null) {
        if (this._buf.length >= 6) {
          this._buf = this._buf.subarray(1);
          continue;
        }
        return out;
      }
      if (length <= 0 || length > 4096) {
        this._buf = this._buf.subarray(1);
        continue;
      }
      if (this._buf.length < bodyPos + length) return out;
      const body = this._buf.subarray(bodyPos, bodyPos + length);
      this._buf = this._buf.subarray(bodyPos + length);
      const fr = parseOppoBody(body);
      if (fr) out.push(fr);
    }
  }
}

// ---------------------------------------------------------------------------
// Encoders
// ---------------------------------------------------------------------------

const oppoCmdHandshake = () => buildOppoFrame(OPPO_CMD.HANDSHAKE, 0x00);
const oppoCmdProductId = () => buildOppoFrame(OPPO_CMD.PRODUCT_ID, 0x01);
const oppoCmdQueryEvents = () => buildOppoFrame(OPPO_CMD.EVENTS_GET, 0x00);
const oppoCmdSubscribe = (events = OPPO_SUBSCRIBE_EVENTS) =>
  buildOppoFrame(OPPO_CMD.EVENTS_SUB, 0x00, Buffer.from([events.length, ...events]));
const oppoCmdFirmware = () => buildOppoFrame(OPPO_CMD.FIRMWARE, 0x02);
const oppoCmdBattery = () => buildOppoFrame(OPPO_CMD.BATTERY, 0xf0);
const oppoCmdWear = () => buildOppoFrame(OPPO_CMD.WEAR, 0x03);
const oppoCmdNoiseGet = () => buildOppoFrame(OPPO_CMD.NOISE_GET, 0x04, Buffer.from([0x01, 0x01]));

function _indexMask(index) {
  const idx = Math.max(0, Number(index) || 0);
  const maskLen = Math.floor(idx / 8) + 1;
  const mask = Buffer.alloc(maskLen, 0);
  mask[Math.floor(idx / 8)] = 1 << (idx % 8);
  return mask;
}

function oppoCmdNoiseSet(uiMode) {
  const idx = OPPO_UI_TO_INDEX[Number(uiMode)] !== undefined ? OPPO_UI_TO_INDEX[Number(uiMode)] : OPPO_NOISE_ANC;
  return buildOppoFrame(OPPO_CMD.NOISE_SET, 0x05, Buffer.concat([Buffer.from([0x01, 0x01]), _indexMask(idx)]));
}

function oppoCmdNoiseSetLevel(index) {
  return buildOppoFrame(OPPO_CMD.NOISE_SET, 0x05, Buffer.concat([Buffer.from([0x01, 0x01]), _indexMask(index)]));
}

const oppoCmdSpatialGet = () => buildOppoFrame(OPPO_CMD.SPATIAL_GET, 0x06);
const oppoCmdSpatialSet = (mode) => buildOppoFrame(OPPO_CMD.SPATIAL_SET, 0x07, Buffer.from([Number(mode) & 0x03]));
const oppoCmdEqGet = () => buildOppoFrame(OPPO_CMD.EQ_GET, 0x08);
const oppoCmdEqSet = (code) => buildOppoFrame(OPPO_CMD.EQ_SET, 0x09, Buffer.from([Number(code) & 0xff]));
const oppoCmdSwitchGet = (ids = [OPPO_SWITCH_WEAR_DETECT, OPPO_SWITCH_GAME, OPPO_SWITCH_DUAL, OPPO_SWITCH_SPATIAL_V1, OPPO_SWITCH_HEAD_TRACK]) =>
  buildOppoFrame(OPPO_CMD.SWITCH_GET, 0x0a, Buffer.from([ids.length, ...ids]));
const oppoCmdSwitchSet = (switchId, on) =>
  buildOppoFrame(OPPO_CMD.SWITCH_SET, 0x0b, Buffer.from([switchId & 0xff, on ? 1 : 0]));
const oppoCmdFind = (start) => buildOppoFrame(OPPO_CMD.FIND, 0x0c, Buffer.from([start ? 1 : 0]));
function oppoCmdHostTime(nowSec = Math.floor(Date.now() / 1000)) {
  const b = Buffer.alloc(5, 0);
  b.writeUInt32LE(nowSec >>> 0, 1);
  return buildOppoFrame(OPPO_CMD.HOST_TIME, 0x00, b);
}

function buildOppoInitialCommands() {
  return [
    oppoCmdHandshake(),
    oppoCmdProductId(),
    oppoCmdQueryEvents(),
    oppoCmdSubscribe(),
    oppoCmdFirmware(),
    oppoCmdBattery(),
    oppoCmdWear(),
    oppoCmdNoiseGet(),
    oppoCmdEqGet(),
    oppoCmdSpatialGet(),
    oppoCmdSwitchGet(),
  ];
}

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

function _scanPairs(payload) {
  if (!payload || !payload.length) return [];
  for (let off = 0; off < Math.min(4, payload.length); off += 1) {
    const n = payload[off];
    if (n <= 0 || n > 8) continue;
    if (off + 1 + 2 * n > payload.length) continue;
    const pairs = [];
    let ok = true;
    for (let k = 0; k < n; k += 1) {
      const a = payload[off + 1 + 2 * k];
      const b = payload[off + 2 + 2 * k];
      if (a !== 1 && a !== 2 && a !== 3) {
        ok = false;
        break;
      }
      pairs.push([a, b]);
    }
    if (ok) return pairs;
  }
  return [];
}

function parseOppoBattery(payload) {
  const pairs = _scanPairs(payload);
  if (!pairs.length) return null;
  const out = {
    left: null,
    right: null,
    case: null,
    leftCharging: false,
    rightCharging: false,
    caseCharging: false,
  };
  for (const [comp, raw] of pairs) {
    const pct = Math.min(100, raw & 0x7f);
    const chg = Boolean(raw & 0x80);
    if (comp === 1) {
      out.left = pct;
      out.leftCharging = chg;
    } else if (comp === 2) {
      out.right = pct;
      out.rightCharging = chg;
    } else if (comp === 3) {
      out.case = pct;
      out.caseCharging = chg;
    }
  }
  return out;
}

function _oppoWearFlags(flags) {
  if (flags & 0x02) return 'worn';
  if (!(flags & 0x01)) return 'in_case';
  return 'removed';
}

function parseOppoWear(payload) {
  if (!payload || !payload.length) return null;
  const body = payload[0] === 0 ? payload.subarray(1) : payload;
  if (!body.length) return null;
  const pairs = _scanPairs(payload);
  const states = {};
  if (pairs.length) {
    for (const [comp, flags] of pairs) {
      states[comp] = _oppoWearFlags(flags);
    }
  } else if (body.length >= 2) {
    states[1] = states[2] = _oppoWearFlags(body[body.length - 1]);
  } else if (body.length === 1) {
    states[1] = states[2] = _oppoWearFlags(body[0]);
  }
  if (!Object.keys(states).length) return null;
  return {
    left: states[1] || 'removed',
    right: states[2] || 'removed',
    flags: body[body.length - 1] || 0,
  };
}

function _leMaskBitIndex(maskBuf) {
  if (!maskBuf || !maskBuf.length) return null;
  let val = 0;
  for (let i = Math.min(4, maskBuf.length) - 1; i >= 0; i -= 1) {
    val = (val << 8) | (maskBuf[i] & 0xff);
  }
  if (val === 0) return null;
  if (val & (1 << OPPO_NOISE_ANC)) return { uiMode: 0, rawIndex: OPPO_NOISE_ANC };
  if (val & (1 << OPPO_NOISE_TRANSPARENCY)) return { uiMode: 2, rawIndex: OPPO_NOISE_TRANSPARENCY };
  const lowestBit = Math.clz32(val & -val) ^ 31;
  return {
    uiMode: OPPO_INDEX_TO_UI[lowestBit] !== undefined ? OPPO_INDEX_TO_UI[lowestBit] : 1,
    rawIndex: lowestBit,
  };
}

function parseOppoNoiseIndex(payload) {
  if (!payload || payload.length < 4 || payload[0] !== 0) return null;
  const maskBuf = payload.subarray(3);
  let val = 0;
  for (let i = Math.min(4, maskBuf.length) - 1; i >= 0; i -= 1) {
    val = (val << 8) | (maskBuf[i] & 0xff);
  }
  if (val === 0) return null;
  return Math.clz32(val & -val) ^ 31;
}

function parseOppoNoise(payload) {
  if (!payload || payload.length < 4 || payload[0] !== 0) return null;
  const parsed = _leMaskBitIndex(payload.subarray(3));
  return parsed ? parsed.uiMode : null;
}

function parseOppoSpatial(payload) {
  if (!payload || payload.length < 2 || payload[0] !== 0) return null;
  return payload[1];
}

function parseOppoEq(payload) {
  if (!payload || payload.length < 2 || payload[0] !== 0) return null;
  return payload[1];
}

function parseOppoSwitchValues(payload) {
  if (!payload || !payload.length) return null;
  const out = {};
  if (payload.length >= 2) {
    const n = payload[1];
    if (n > 0 && n <= 16 && 2 + 2 * n <= payload.length) {
      for (let i = 0; i < n; i += 1) {
        out[payload[2 + 2 * i]] = payload[3 + 2 * i];
      }
      return out;
    }
  }
  const pairs = _scanPairs(payload);
  if (pairs.length) {
    for (const [a, b] of pairs) out[a] = b;
    return out;
  }
  return Object.keys(out).length ? out : null;
}

function parseOppoFirmware(payload) {
  if (!payload || payload.length < 3 || payload[0] !== 0) return null;
  const n = payload[1];
  const raw = n > 0 && n <= payload.length - 2 ? payload.subarray(2, 2 + n) : payload.subarray(2);
  const text = raw.toString('utf8').replace(/[\x00 ]+$/g, '').trim();
  const parts = text.split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const vers = [];
  for (let i = 0; i + 2 < parts.length; i += 3) {
    vers.push(parts[i + 2]);
  }
  if (!vers.length) return text;
  if (new Set(vers).size === 1) return vers[0];
  return vers.join(' / ');
}

function oppoStatusText(code) {
  return OPPO_STATUS_TEXT[code] || `耳机返回状态 0x${Number(code).toString(16).toUpperCase().padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Demo loopback (OPPO Enco X4)
// ---------------------------------------------------------------------------

class DemoOppoTransport extends EventEmitter {
  constructor(name = 'OPPO Enco X4（演示）') {
    super();
    this.deviceName = name;
    this.connected = false;
    this._decoder = new OppoDecoder();
    this._noiseMask = 1 << OPPO_NOISE_OFF;
    this._eq = 0;
    this._spatialMode = 1;
    this._game = false;
    this._wearDetect = true;
    this._finding = false;
  }

  async connect() {
    this.connected = true;
    this.emit('connected');
    this._emitLater(buildOppoFrame(OPPO_CMD.PEER_TIME_REQ, 0x00, Buffer.alloc(0)), 10);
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

  _maskBytes(val) {
    const b = Buffer.alloc(val > 0xff ? 2 : 1, 0);
    b[0] = val & 0xff;
    if (b.length > 1) b[1] = (val >> 8) & 0xff;
    return b;
  }

  _handleFrame(fr) {
    const rcmd = fr.cmd | 0x8000;
    const ok = Buffer.from([0x00]);
    if (fr.cmd === OPPO_CMD.HANDSHAKE) {
      this._emitLater(buildOppoFrame(rcmd, fr.seq, Buffer.from([0x00, 0x0f, 0x03])));
      return;
    }
    if (fr.cmd === OPPO_CMD.PRODUCT_ID || fr.cmd === OPPO_CMD.EVENTS_GET || fr.cmd === OPPO_CMD.EVENTS_SUB) {
      this._emitLater(buildOppoFrame(rcmd, fr.seq, ok));
      return;
    }
    if (fr.cmd === OPPO_CMD.FIRMWARE) {
      const csv = Buffer.from('left,earbud,116,right,earbud,116,case,box,100', 'utf8');
      this._emitLater(buildOppoFrame(rcmd, fr.seq, Buffer.concat([Buffer.from([0x00, csv.length]), csv])));
      return;
    }
    if (fr.cmd === OPPO_CMD.BATTERY) {
      this._emitLater(buildOppoFrame(rcmd, fr.seq, Buffer.from([0x00, 0x03, 0x01, 0x5c, 0x02, 0x59, 0x03, 0x46])));
      return;
    }
    if (fr.cmd === OPPO_CMD.WEAR) {
      this._emitLater(buildOppoFrame(rcmd, fr.seq, Buffer.from([0x00, 0x02, 0x01, 0x03, 0x02, 0x03])));
      return;
    }
    if (fr.cmd === OPPO_CMD.NOISE_GET) {
      this._emitLater(
        buildOppoFrame(rcmd, fr.seq, Buffer.concat([Buffer.from([0x00, 0x01, 0x01]), this._maskBytes(this._noiseMask)]))
      );
      return;
    }
    if (fr.cmd === OPPO_CMD.NOISE_SET && fr.payload.length >= 3) {
      const mb = fr.payload.subarray(2);
      let mask = 0;
      for (let i = Math.min(4, mb.length) - 1; i >= 0; i -= 1) mask = (mask << 8) | mb[i];
      if (mask) this._noiseMask = mask;
      this._emitLater(buildOppoFrame(rcmd, fr.seq, ok));
      return;
    }
    if (fr.cmd === OPPO_CMD.EQ_GET) {
      this._emitLater(buildOppoFrame(rcmd, fr.seq, Buffer.from([0x00, this._eq])));
      return;
    }
    if (fr.cmd === OPPO_CMD.EQ_SET && fr.payload.length >= 1) {
      this._eq = fr.payload[0];
      this._emitLater(buildOppoFrame(rcmd, fr.seq, ok));
      return;
    }
    if (fr.cmd === OPPO_CMD.SPATIAL_GET) {
      this._emitLater(buildOppoFrame(rcmd, fr.seq, Buffer.from([0x00, this._spatialMode])));
      return;
    }
    if (fr.cmd === OPPO_CMD.SPATIAL_SET && fr.payload.length >= 1) {
      this._spatialMode = fr.payload[0];
      this._emitLater(buildOppoFrame(rcmd, fr.seq, ok));
      return;
    }
    if (fr.cmd === OPPO_CMD.SWITCH_GET) {
      this._emitLater(
        buildOppoFrame(
          rcmd,
          fr.seq,
          Buffer.from([
            0x00, 0x04,
            OPPO_SWITCH_WEAR_DETECT, this._wearDetect ? 1 : 0,
            OPPO_SWITCH_GAME, this._game ? 1 : 0,
            OPPO_SWITCH_SPATIAL_V1, this._spatialMode ? 1 : 0,
            OPPO_SWITCH_HEAD_TRACK, 0,
          ])
        )
      );
      return;
    }
    if (fr.cmd === OPPO_CMD.SWITCH_SET && fr.payload.length >= 2) {
      const sid = fr.payload[0];
      const val = Boolean(fr.payload[1]);
      if (sid === OPPO_SWITCH_GAME) this._game = val;
      if (sid === OPPO_SWITCH_SPATIAL_V1) this._spatialMode = val ? 1 : 0;
      if (sid === OPPO_SWITCH_WEAR_DETECT) this._wearDetect = val;
      this._emitLater(buildOppoFrame(rcmd, fr.seq, ok));
      return;
    }
    if (fr.cmd === OPPO_CMD.FIND && fr.payload.length >= 1) {
      this._finding = Boolean(fr.payload[0]);
      this._emitLater(buildOppoFrame(rcmd, fr.seq, ok));
    }
  }
}

module.exports = {
  OPPO_CONTROL_UUID,
  OPPO_LEGACY_UUID,
  OPPO_SPP_UUID,
  OPPO_RFCOMM_ATTEMPTS,
  OPPO_CMD,
  OPPO_NOISE_OFF,
  OPPO_NOISE_ANC,
  OPPO_NOISE_TRANSPARENCY,
  OPPO_NOISE_LEVEL_DEEP,
  OPPO_NOISE_LEVEL_MID,
  OPPO_NOISE_LEVEL_LIGHT,
  OPPO_NOISE_LEVEL_SMART,
  OPPO_NOISE_LEVEL_ADAPTIVE,
  OPPO_NOISE_LEVEL_ORDER,
  OPPO_SWITCH_WEAR_DETECT,
  OPPO_SWITCH_GAME,
  OPPO_SWITCH_DUAL,
  OPPO_SWITCH_SPATIAL_V1,
  OPPO_SWITCH_HEAD_TRACK,
  OPPO_EQ_OPTIONS,
  OPPO_MODELS,
  findOppoModel,
  isOppoFamilyName,
  displayOppoModelName,
  brandOfOppo,
  oppoNoiseLevels,
  sortOppoLevels,
  buildOppoNoiseLevelChoices,
  oppoLevelLabel,
  oppoAdaptiveLeaf,
  oppoHasAdaptiveHint,
  oppoLevelOf,
  isOppoLevelIndex,
  buildOppoFrame,
  OppoDecoder,
  oppoCmdHandshake,
  oppoCmdBattery,
  oppoCmdWear,
  oppoCmdNoiseGet,
  oppoCmdNoiseSet,
  oppoCmdNoiseSetLevel,
  oppoCmdSpatialGet,
  oppoCmdSpatialSet,
  oppoCmdEqGet,
  oppoCmdEqSet,
  oppoCmdSwitchGet,
  oppoCmdSwitchSet,
  oppoCmdFind,
  oppoCmdFirmware,
  oppoCmdHostTime,
  buildOppoInitialCommands,
  parseOppoBattery,
  parseOppoWear,
  parseOppoNoise,
  parseOppoNoiseIndex,
  parseOppoSpatial,
  parseOppoEq,
  parseOppoSwitchValues,
  parseOppoFirmware,
  oppoStatusText,
  DemoOppoTransport,
};
