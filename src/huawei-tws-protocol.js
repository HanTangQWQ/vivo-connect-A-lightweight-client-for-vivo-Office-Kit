'use strict';

/**
 * Huawei / HONOR earbuds SPP (0x5A) RFCOMM protocol codec, per-model capability matrix,
 * EQ preset ID mapping, FreeClip 2 0x2B25 wear handling, and DemoHuaweiTransport loopback.
 *
 * Adapted from `vivotwscontrollerforwin11` and OpenFreebuds (`melianmiko/OpenFreebuds`, GPL-3.0).
 */

const { EventEmitter } = require('events');

const HUAWEI_SPP_CHANNEL = 1;
const HUAWEI_SPP_UUID = '00001101-0000-1000-8000-00805f9b34fb';

const HUAWEI_CMD = Object.freeze({
  DEVICE_INFO: 0x0107,
  BATTERY_READ: 0x0108,
  BATTERY_NOTIFY: 0x0127,
  WEAR_2B03: 0x2b03,
  WEAR_2B25: 0x2b25,
  ANC_WRITE: 0x2b04,
  ANC_READ: 0x2b2a,
  EQ_WRITE: 0x2b49,
  EQ_READ: 0x2b4a,
  LOW_LATENCY: 0x2b6c,
  DUAL_ENABLED_WRITE: 0x2b2e,
  DUAL_ENABLED_READ: 0x2b2f,
  DUAL_ENUMERATE: 0x2b31,
  DUAL_PREFERRED_WRITE: 0x2b32,
  DUAL_EXECUTE: 0x2b33,
  DUAL_CHANGE_EVENT: 0x2b36,
});

const HUAWEI_DC_CMD = Object.freeze({
  CONNECT: 1,
  DISCONNECT: 2,
  UNPAIR: 3,
  ENABLE_AUTO: 4,
  DISABLE_AUTO: 5,
});

const HUAWEI_NOISE_TO_VENDOR = Object.freeze({
  0: 1, // ANC -> cancellation
  1: 0, // OFF -> normal
  2: 2, // TRANSPARENCY -> awareness
});

const HUAWEI_VENDOR_TO_NOISE = Object.freeze({
  1: 0, // cancellation -> ANC
  0: 1, // normal -> OFF
  2: 2, // awareness -> TRANSPARENCY
});

const HUAWEI_ANC_LEVEL_ORDER = Object.freeze([
  { code: 1, label: '轻度' },
  { code: 0, label: '均衡' },
  { code: 2, label: '深度' },
  { code: 3, label: '智慧动态' },
]);

const HUAWEI_EQ_LABELS = Object.freeze({
  0: '默认',
  1: '超重低音',
  2: '清亮高音',
  3: '清澈人声',
});

// UI eq code -> physical preset id
const EQ_PRESETS_STANDARD = Object.freeze({ 0: 1, 1: 2, 2: 3, 3: 9 });
const EQ_PRESETS_NO_VOICE = Object.freeze({ 0: 1, 1: 2, 2: 3 });
const EQ_PRESETS_PRO3 = Object.freeze({ 0: 5, 1: 1, 2: 2, 3: 9 });

// Exact per-model matrix derived from OpenFreebuds DEVICE_TO_DRIVER_MAP & per_model drivers
const HUAWEI_MODELS = Object.freeze({
  'HONOR Earbuds 2': { noise: true, ancLevel: false, ancDynamic: false, eq: false, dual: false, game: false, wear: true, eqPresets: null },
  'HONOR Earbuds 2 SE': { noise: true, ancLevel: false, ancDynamic: false, eq: false, dual: false, game: false, wear: true, eqPresets: null },
  'HONOR Earbuds 2 Lite': { noise: true, ancLevel: false, ancDynamic: false, eq: false, dual: false, game: false, wear: true, eqPresets: null },
  'HUAWEI FreeBuds 3': { noise: false, ancLevel: false, ancDynamic: false, eq: false, dual: false, game: false, wear: true, eqPresets: null },
  'FreeBuds 3': { noise: false, ancLevel: false, ancDynamic: false, eq: false, dual: false, game: false, wear: true, eqPresets: null },
  'HUAWEI FreeBuds 4i': { noise: true, ancLevel: false, ancDynamic: false, eq: false, dual: false, game: false, wear: true, eqPresets: null },
  'HUAWEI FreeBuds 5i': { noise: true, ancLevel: true, ancDynamic: true, eq: true, dual: true, game: true, wear: true, eqPresets: EQ_PRESETS_STANDARD },
  'HUAWEI FreeBuds 6i': { noise: true, ancLevel: true, ancDynamic: true, eq: true, dual: true, game: true, wear: true, eqPresets: EQ_PRESETS_STANDARD },
  'HUAWEI FreeBuds Pro': { noise: true, ancLevel: true, ancDynamic: true, eq: false, dual: true, game: false, wear: true, eqPresets: null },
  'HUAWEI FreeBuds Pro 2': { noise: true, ancLevel: true, ancDynamic: false, eq: true, dual: true, game: false, wear: true, eqPresets: EQ_PRESETS_NO_VOICE },
  'HUAWEI FreeBuds Pro 3': { noise: true, ancLevel: true, ancDynamic: true, eq: true, dual: true, game: true, wear: true, eqPresets: EQ_PRESETS_PRO3 },
  'HUAWEI FreeBuds Pro 4': { noise: true, ancLevel: true, ancDynamic: true, eq: true, dual: true, game: true, wear: true, eqPresets: EQ_PRESETS_PRO3 },
  'HUAWEI FreeBuds Pro 5': { noise: true, ancLevel: true, ancDynamic: true, eq: true, dual: true, game: true, wear: true, eqPresets: EQ_PRESETS_PRO3 },
  'HUAWEI FreeClip': { noise: false, ancLevel: false, ancDynamic: false, eq: true, dual: true, game: true, wear: true, eqPresets: EQ_PRESETS_STANDARD },
  'HUAWEI FreeClip 2': { noise: false, ancLevel: false, ancDynamic: false, eq: true, dual: true, game: true, wear: true, wear2b25: true, eqPresets: EQ_PRESETS_STANDARD },
  'HUAWEI FreeBuds SE': { noise: false, ancLevel: false, ancDynamic: false, eq: false, dual: false, game: false, wear: false, eqPresets: null },
  'HUAWEI FreeBuds SE 2': { noise: false, ancLevel: false, ancDynamic: false, eq: true, dual: false, game: true, wear: false, eqPresets: EQ_PRESETS_STANDARD },
  'HUAWEI FreeBuds SE 4 ANC': { noise: true, ancLevel: true, ancDynamic: true, eq: true, dual: false, game: true, wear: false, eqPresets: EQ_PRESETS_STANDARD },
  'HUAWEI FreeBuds Studio': { noise: true, ancLevel: true, ancDynamic: true, eq: true, dual: false, game: false, wear: false, eqPresets: EQ_PRESETS_NO_VOICE },
  'HUAWEI FreeLace Pro': { noise: true, ancLevel: true, ancDynamic: false, eq: false, dual: false, game: false, wear: false, eqPresets: null },
  'HUAWEI FreeLace Pro 2': { noise: true, ancLevel: true, ancDynamic: true, eq: true, dual: true, game: false, wear: false, eqPresets: EQ_PRESETS_STANDARD },
});

function normalizeHuaweiName(val) {
  return String(val || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

const DEMO_SUFFIX_RE = /[（(]\s*(?:演示|demo)\s*[)）]/gi;

function _stripHuaweiVendor(norm) {
  for (const p of ['huawei', 'honor']) {
    if (norm.startsWith(p)) return norm.slice(p.length);
  }
  return norm;
}

const HW_EXACT = new Map();
const HW_BARE = new Map();
for (const key of Object.keys(HUAWEI_MODELS)) {
  const n = normalizeHuaweiName(key);
  if (!HW_EXACT.has(n)) HW_EXACT.set(n, key);
  const b = _stripHuaweiVendor(n);
  if (!HW_BARE.has(b)) HW_BARE.set(b, key);
}

function findHuaweiModel(deviceName) {
  if (!deviceName) return null;
  const clean = String(deviceName).replace(DEMO_SUFFIX_RE, '').trim();
  const n = normalizeHuaweiName(clean);
  if (!n) return null;
  if (HW_EXACT.has(n)) return HW_EXACT.get(n);
  const bare = _stripHuaweiVendor(n);
  if (HW_BARE.has(bare)) return HW_BARE.get(bare);
  return null;
}

function isHuaweiFamilyName(deviceName) {
  if (!deviceName) return false;
  if (findHuaweiModel(deviceName)) return true;
  const n = normalizeHuaweiName(String(deviceName).replace(DEMO_SUFFIX_RE, '').trim());
  return ['freebuds', 'freeclip', 'freelace', 'earbuds'].some((k) => n.includes(k));
}

function displayHuaweiModelName(deviceName) {
  const exact = findHuaweiModel(deviceName);
  if (exact) return exact;
  if (isHuaweiFamilyName(deviceName)) return '华为 / HONOR 耳机（家族兼容）';
  return deviceName || '未知设备';
}

function isHuaweiHeadphones(deviceName) {
  return findHuaweiModel(deviceName) === 'HUAWEI FreeBuds Studio';
}

function resolveHuaweiFeatures(deviceName) {
  const model = findHuaweiModel(deviceName);
  const spec = (model && HUAWEI_MODELS[model]) || null;
  const caps = new Set();
  if (spec) {
    if (spec.noise) caps.add('noise');
    if (spec.eq) caps.add('eq');
    if (spec.wear) caps.add('wear');
    if (spec.dual) caps.add('dual');
    if (spec.game) caps.add('game');
  }
  const experimental = new Set(['game']);
  return {
    supported: caps,
    forced: new Set(),
    has: (f) => caps.has(f),
    visible: (f) => caps.has(f),
    isExperimental: (f) => caps.has(f) && experimental.has(f),
    toJSON() {
      const result = {};
      for (const f of ['noise', 'find', 'spatial', 'dual', 'game', 'wear', 'eq']) {
        result[f] = {
          supported: caps.has(f),
          visible: caps.has(f),
          forced: false,
          experimental: caps.has(f) && experimental.has(f),
        };
      }
      return result;
    },
  };
}

function huaweiNoiseLevelChoices(deviceName) {
  const model = findHuaweiModel(deviceName);
  const spec = model ? HUAWEI_MODELS[model] : null;
  if (!spec || !spec.noise || !spec.ancLevel) return [];
  return HUAWEI_ANC_LEVEL_ORDER.filter((o) => o.code !== 3 || spec.ancDynamic).map((o) => ({
    code: o.code,
    label: o.label,
    children: null,
  }));
}

function huaweiNoiseLevelLabel(code) {
  const hit = HUAWEI_ANC_LEVEL_ORDER.find((o) => o.code === Number(code));
  return hit ? hit.label : '';
}

function _eqTableForModel(deviceName) {
  const model = findHuaweiModel(deviceName);
  const spec = model ? HUAWEI_MODELS[model] : null;
  if (spec && spec.eqPresets) return spec.eqPresets;
  return EQ_PRESETS_STANDARD;
}

function huaweiEqOptions(deviceName) {
  const model = findHuaweiModel(deviceName);
  const spec = model ? HUAWEI_MODELS[model] : null;
  if (spec && !spec.eq) return [];
  const table = _eqTableForModel(deviceName);
  return Object.keys(table)
    .map((k) => Number(k))
    .sort((a, b) => a - b)
    .map((code) => ({ code, label: HUAWEI_EQ_LABELS[code] || `音效 ${code}` }));
}

function huaweiPresetId(deviceName, uiCode) {
  const table = _eqTableForModel(deviceName);
  return table[Number(uiCode)] !== undefined ? table[Number(uiCode)] : null;
}

function huaweiUiCodeFromPresetId(deviceName, physicalId) {
  const table = _eqTableForModel(deviceName);
  for (const [uiCodeStr, pid] of Object.entries(table)) {
    if (pid === Number(physicalId)) return Number(uiCodeStr);
  }
  return null;
}

// ---------------------------------------------------------------------------
// CRC16-XMODEM & SPP 0x5A codec
// ---------------------------------------------------------------------------

const CRC16_TAB = [
  0, 4129, 8258, 12387, 16516, 20645, 24774, 28903, -32504, -28375, -24246, -20117, -15988, -11859, -7730, -3601,
  4657, 528, 12915, 8786, 21173, 17044, 29431, 25302, -27847, -31976, -19589, -23718, -11331, -15460, -3073, -7202,
  9314, 13379, 1056, 5121, 25830, 29895, 17572, 21637, -23190, -19125, -31448, -27383, -6674, -2609, -14932, -10867,
  13907, 9842, 5649, 1584, 30423, 26358, 22165, 18100, -18597, -22662, -26855, -30920, -2081, -6146, -10339, -14404,
  18628, 22757, 26758, 30887, 2112, 6241, 10242, 14371, -13876, -9747, -5746, -1617, -30392, -26263, -22262, -18133,
  23285, 19156, 31415, 27286, 6769, 2640, 14899, 10770, -9219, -13348, -1089, -5218, -25735, -29864, -17605, -21734,
  27814, 31879, 19684, 23749, 11298, 15363, 3168, 7233, -4690, -625, -12820, -8755, -21206, -17141, -29336, -25271,
  32407, 28342, 24277, 20212, 15891, 11826, 7761, 3696, -97, -4162, -8227, -12292, -16613, -20678, -24743, -28808,
  -28280, -32343, -20022, -24085, -12020, -16083, -3762, -7825, 4224, 161, 12482, 8419, 20484, 16421, 28742, 24679,
  -31815, -27752, -23557, -19494, -15555, -11492, -7297, -3234, 689, 4752, 8947, 13010, 16949, 21012, 25207, 29270,
  -18966, -23093, -27224, -31351, -2706, -6833, -10964, -15091, 13538, 9411, 5280, 1153, 29798, 25671, 21540, 17413,
  -22565, -18438, -30823, -26696, -6305, -2178, -14563, -10436, 9939, 14066, 1681, 5808, 26199, 30326, 17941, 22068,
  -9908, -13971, -1778, -5841, -26168, -30231, -18038, -22101, 22596, 18533, 30726, 26663, 6336, 2273, 14466, 10403,
  -13443, -9380, -5313, -1250, -29703, -25640, -21573, -17510, 19061, 23124, 27191, 31254, 2801, 6864, 10931, 14994,
  -722, -4849, -8852, -12979, -16982, -21109, -25112, -29239, 31782, 27655, 23652, 19525, 15522, 11395, 7392, 3265,
  -4321, -194, -12451, -8324, -20581, -16454, -28711, -24584, 28183, 32310, 20053, 24180, 11923, 16050, 3793, 7920,
];

function crc16Xmodem(data) {
  let s = 0;
  for (let i = 0; i < data.length; i += 1) {
    s = (CRC16_TAB[((s >> 8) ^ data[i]) & 255] ^ (s << 8)) & 0xffff;
  }
  const out = Buffer.alloc(2);
  out.writeUInt16BE(s, 0);
  return out;
}

function buildHuaweiPackage(cmd, parameters = []) {
  const parts = [Buffer.from([(cmd >> 8) & 0xff, cmd & 0xff])];
  for (const [pType, rawVal] of parameters) {
    let valBuf;
    if (Buffer.isBuffer(rawVal)) valBuf = rawVal;
    else if (typeof rawVal === 'number') valBuf = Buffer.from([rawVal & 0xff]);
    else valBuf = Buffer.from(rawVal || []);
    parts.push(Buffer.from([pType & 0xff, valBuf.length & 0xff]), valBuf);
  }
  const body = Buffer.concat(parts);
  const hdr = Buffer.alloc(4);
  hdr[0] = 0x5a;
  hdr.writeUInt16BE(body.length + 1, 1);
  hdr[3] = 0x00;
  const withoutCrc = Buffer.concat([hdr, body]);
  return Buffer.concat([withoutCrc, crc16Xmodem(withoutCrc)]);
}

function parseHuaweiPackage(raw, validateChecksum = true) {
  if (!raw || raw.length < 8 || raw[0] !== 0x5a || raw[3] !== 0x00) return null;
  const length = raw.readUInt16BE(1);
  if (length < 3) return null;
  const expectedTotal = 3 + length + 2;
  if (raw.length < expectedTotal) return null;
  const frame = raw.subarray(0, expectedTotal);
  if (validateChecksum) {
    const calc = crc16Xmodem(frame.subarray(0, frame.length - 2));
    const got = frame.subarray(frame.length - 2);
    if (!calc.equals(got)) return null;
  }
  const cmd = frame.readUInt16BE(4);
  const params = new Map();
  let pos = 6;
  const limit = 3 + length;
  while (pos + 2 <= limit) {
    const pType = frame[pos];
    const pLen = frame[pos + 1];
    if (pos + 2 + pLen > limit) break;
    params.set(pType, Buffer.from(frame.subarray(pos + 2, pos + 2 + pLen)));
    pos += 2 + pLen;
  }
  return { cmd, params, raw: Buffer.from(frame) };
}

class HuaweiDecoder {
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
      const start = this._buf.indexOf(0x5a);
      if (start === -1) {
        this._buf = Buffer.alloc(0);
        return out;
      }
      if (start > 0) this._buf = this._buf.subarray(start);
      if (this._buf.length < 4) return out;
      if (this._buf[3] !== 0x00) {
        this._buf = this._buf.subarray(1);
        continue;
      }
      const len = this._buf.readUInt16BE(1);
      if (len < 3 || len > 4096) {
        this._buf = this._buf.subarray(1);
        continue;
      }
      const total = 3 + len + 2;
      if (this._buf.length < total) return out;
      const candidate = this._buf.subarray(0, total);
      const parsed = parseHuaweiPackage(candidate, true);
      if (!parsed) {
        this._buf = this._buf.subarray(1);
        continue;
      }
      this._buf = this._buf.subarray(total);
      out.push(parsed);
    }
  }
}

// ---------------------------------------------------------------------------
// Command builders & parsers
// ---------------------------------------------------------------------------

function hwCmdRead(cmd, paramIds) {
  return buildHuaweiPackage(
    cmd,
    paramIds.map((id) => [id, Buffer.alloc(0)])
  );
}

const hwCmdInfo = () => hwCmdRead(HUAWEI_CMD.DEVICE_INFO, Array.from({ length: 20 }, (_, i) => i));
const hwCmdBattery = () => hwCmdRead(HUAWEI_CMD.BATTERY_READ, [1, 2, 3]);
const hwCmdAncGet = () => hwCmdRead(HUAWEI_CMD.ANC_READ, [1, 2]);
const hwCmdAncSet = (uiMode, levelByte = null) => {
  const vendorMode = HUAWEI_NOISE_TO_VENDOR[Number(uiMode)] !== undefined ? HUAWEI_NOISE_TO_VENDOR[Number(uiMode)] : 0;
  const lvl = levelByte !== null && levelByte !== undefined ? Number(levelByte) & 0xff : vendorMode === 0 ? 0x00 : 0xff;
  return buildHuaweiPackage(HUAWEI_CMD.ANC_WRITE, [[1, Buffer.from([vendorMode, lvl])]]);
};
const hwCmdAncSetLevel = (levelCode, activeVendorMode = 1) =>
  buildHuaweiPackage(HUAWEI_CMD.ANC_WRITE, [[1, Buffer.from([activeVendorMode & 0xff, Number(levelCode) & 0xff])]]);
const hwCmdEqGet = () => hwCmdRead(HUAWEI_CMD.EQ_READ, [1, 2, 3, 4, 5, 6, 7, 8]);
const hwCmdEqSet = (physicalPresetId) => buildHuaweiPackage(HUAWEI_CMD.EQ_WRITE, [[1, Buffer.from([physicalPresetId & 0xff])]]);
const hwCmdLowLatencyGet = () => hwCmdRead(HUAWEI_CMD.LOW_LATENCY, [2]);
const hwCmdLowLatencySet = (on) => buildHuaweiPackage(HUAWEI_CMD.LOW_LATENCY, [[1, Buffer.from([on ? 1 : 0])]]);
const hwCmdWear2b25Get = () => hwCmdRead(HUAWEI_CMD.WEAR_2B25, [1, 2]);
const hwCmdDualEnabledGet = () => hwCmdRead(HUAWEI_CMD.DUAL_ENABLED_READ, [1]);
const hwCmdDualEnumerate = () => buildHuaweiPackage(HUAWEI_CMD.DUAL_ENUMERATE, [[1, Buffer.alloc(0)]]);
const hwCmdDualExecute = (cmdId, macStr) => {
  const hex = String(macStr || '').replace(/[:-]/g, '').trim();
  if (hex.length !== 12) throw new Error(`非法 MAC 地址: ${macStr}`);
  return buildHuaweiPackage(HUAWEI_CMD.DUAL_EXECUTE, [[cmdId, Buffer.from(hex, 'hex')]]);
};

function buildHuaweiInitialCommands(deviceName) {
  const feats = resolveHuaweiFeatures(deviceName);
  const model = findHuaweiModel(deviceName);
  const cmds = [hwCmdInfo(), hwCmdBattery()];
  if (feats.has('noise')) cmds.push(hwCmdAncGet());
  if (feats.has('eq')) cmds.push(hwCmdEqGet());
  if (feats.has('wear') && model === 'HUAWEI FreeClip 2') cmds.push(hwCmdWear2b25Get());
  if (feats.has('game')) cmds.push(hwCmdLowLatencyGet());
  if (feats.has('dual')) cmds.push(hwCmdDualEnabledGet(), hwCmdDualEnumerate());
  return cmds;
}

function _hwPct(val) {
  return val >= 0 && val <= 100 ? val : null;
}

function parseHuaweiBattery(pkg) {
  if (!pkg || (pkg.cmd !== HUAWEI_CMD.BATTERY_READ && pkg.cmd !== HUAWEI_CMD.BATTERY_NOTIFY)) return null;
  const p1 = pkg.params.get(1);
  const p2 = pkg.params.get(2);
  const p3 = pkg.params.get(3);
  const globalPct = p1 && p1.length === 1 ? _hwPct(p1[0]) : null;
  const left = p2 && p2.length === 3 ? _hwPct(p2[0]) : globalPct;
  const right = p2 && p2.length === 3 ? _hwPct(p2[1]) : null;
  const box = p2 && p2.length === 3 ? _hwPct(p2[2]) : null;
  let leftChg = false;
  let rightChg = false;
  let boxChg = false;
  if (p3 && p3.length >= 3) {
    leftChg = p3[0] === 1;
    rightChg = p3[1] === 1;
    boxChg = p3[2] === 1;
  } else if (p3 && p3.length > 0) {
    const any = p3.includes(1);
    leftChg = rightChg = any;
  }
  return {
    left,
    right,
    case: box,
    leftCharging: leftChg,
    rightCharging: rightChg,
    caseCharging: boxChg,
  };
}

function parseHuaweiAnc(pkg) {
  if (!pkg || pkg.cmd !== HUAWEI_CMD.ANC_READ) return null;
  const data = pkg.params.get(1);
  if (!data || data.length < 2) return null;
  const levelByte = data[0];
  const vendorMode = data[1];
  const uiMode = HUAWEI_VENDOR_TO_NOISE[vendorMode];
  if (uiMode === undefined) return null;
  return {
    mode: uiMode,
    vendorMode,
    level: vendorMode === 1 ? levelByte : null,
  };
}

function parseHuaweiEq(pkg, deviceName) {
  if (!pkg || pkg.cmd !== HUAWEI_CMD.EQ_READ) return null;
  const cur = pkg.params.get(2);
  if (!cur || cur.length !== 1) return null;
  const pid = cur.readInt8(0);
  const ui = huaweiUiCodeFromPresetId(deviceName, pid);
  return ui !== null ? ui : pid;
}

function parseHuaweiLowLatency(pkg) {
  if (!pkg || pkg.cmd !== HUAWEI_CMD.LOW_LATENCY) return null;
  const v = pkg.params.get(2);
  if (!v || v.length < 1) return null;
  return v[0] === 1;
}

function parseHuaweiInfo(pkg) {
  if (!pkg || pkg.cmd !== HUAWEI_CMD.DEVICE_INFO) return null;
  const ver = pkg.params.get(7);
  if (!ver || !ver.length) return null;
  return { firmware: ver.toString('utf8').replace(/\0+$/, '').trim() };
}

function parseHuaweiWear(pkg) {
  if (!pkg) return null;
  if (pkg.cmd === HUAWEI_CMD.WEAR_2B25) {
    let f = pkg.params.get(1);
    let s = pkg.params.get(2);
    if (!(f && f.length === 1 && s && s.length === 1)) {
      f = pkg.params.get(8);
      s = pkg.params.get(9);
    }
    if (f && f.length === 1 && s && s.length === 1) {
      return {
        left: f[0] === 1 ? 'worn' : 'removed',
        right: s[0] === 1 ? 'worn' : 'removed',
        flags: (f[0] === 1 ? 0x04 : 0) | (s[0] === 1 ? 0x08 : 0),
      };
    }
    return null;
  }
  if (pkg.cmd === HUAWEI_CMD.WEAR_2B03) {
    const p8 = pkg.params.get(8);
    if (p8 && p8.length === 1) {
      const state = p8[0] === 1 ? 'worn' : 'removed';
      return { left: state, right: state, flags: p8[0] };
    }
  }
  return null;
}

function _formatMacHex(hex12) {
  const clean = String(hex12 || '').toUpperCase().replace(/[^0-9A-F]/g, '');
  if (clean.length !== 12) return clean;
  return clean.match(/.{2}/g).join(':');
}

function parseHuaweiDualConnectRow(pkg) {
  if (!pkg || pkg.cmd !== HUAWEI_CMD.DUAL_ENUMERATE) return null;
  const macBuf = pkg.params.get(4);
  if (!macBuf || macBuf.length < 6) return null;
  const idxBuf = pkg.params.get(3);
  const cntBuf = pkg.params.get(2);
  const stBuf = pkg.params.get(5);
  const nameBuf = pkg.params.get(9);
  const connState = stBuf && stBuf.length ? stBuf[0] : 0;
  const status = connState === 9 ? 2 : connState > 0 ? 1 : 0;
  return {
    index: idxBuf && idxBuf.length ? idxBuf.readInt8(0) : 0,
    totalCount: cntBuf && cntBuf.length ? cntBuf.readInt8(0) : 1,
    mac: _formatMacHex(macBuf.subarray(0, 6).toString('hex')),
    name: nameBuf ? nameBuf.toString('utf8').replace(/\0+$/, '') : '',
    connected: connState > 0,
    playing: connState === 9,
    status,
    active: status === 2,
  };
}

// ---------------------------------------------------------------------------
// Demo loopback (HUAWEI FreeBuds Pro 5 / FreeClip 2)
// ---------------------------------------------------------------------------

class DemoHuaweiTransport extends EventEmitter {
  constructor(name = 'HUAWEI FreeBuds Pro 5（演示）') {
    super();
    this.deviceName = name;
    this.connected = false;
    this._decoder = new HuaweiDecoder();
    this._model = findHuaweiModel(name) || 'HUAWEI FreeBuds Pro 5';
    this._vendorAncMode = 0; // 0 normal / 1 cancellation / 2 awareness
    this._ancLevel = 3; // dynamic
    this._eqPid = huaweiPresetId(this._model, 0) || 5;
    this._lowLatency = false;
    this._mc = [
      { macHex: 'AABBCC112233', name: 'HUAWEI Pura 80', state: 9 },
      { macHex: '112233445566', name: '这台电脑', state: 1 },
    ];
  }

  async connect() {
    this.connected = true;
    this.emit('connected');
  }

  send(data) {
    if (!this.connected) return;
    for (const pkg of this._decoder.offer(data)) {
      this._handlePkg(pkg);
    }
  }

  close() {
    if (!this.connected) return;
    this.connected = false;
    this.emit('close', { reason: 'local' });
  }

  _emitLater(buf, delayMs = 8) {
    const t = setTimeout(() => {
      if (this.connected) this.emit('data', buf);
    }, delayMs);
    if (typeof t.unref === 'function') t.unref();
  }

  _handlePkg(pkg) {
    if (pkg.cmd === HUAWEI_CMD.DEVICE_INFO) {
      this._emitLater(buildHuaweiPackage(HUAWEI_CMD.DEVICE_INFO, [[7, Buffer.from('5.0.0.186', 'utf8')]]));
      return;
    }
    if (pkg.cmd === HUAWEI_CMD.BATTERY_READ) {
      this._emitLater(
        buildHuaweiPackage(HUAWEI_CMD.BATTERY_READ, [
          [1, Buffer.from([86])],
          [2, Buffer.from([86, 84, 95])],
          [3, Buffer.from([0, 0, 1])],
        ])
      );
      return;
    }
    if (pkg.cmd === HUAWEI_CMD.ANC_READ) {
      this._emitLater(buildHuaweiPackage(HUAWEI_CMD.ANC_READ, [[1, Buffer.from([this._ancLevel, this._vendorAncMode])]]));
      return;
    }
    if (pkg.cmd === HUAWEI_CMD.ANC_WRITE) {
      const p = pkg.params.get(1);
      if (p && p.length >= 2) {
        this._vendorAncMode = p[0];
        if (p[0] === 1 && p[1] !== 0xff) this._ancLevel = p[1];
      }
      this._emitLater(buildHuaweiPackage(HUAWEI_CMD.ANC_READ, [[1, Buffer.from([this._ancLevel, this._vendorAncMode])]]));
      return;
    }
    if (pkg.cmd === HUAWEI_CMD.EQ_READ) {
      this._emitLater(buildHuaweiPackage(HUAWEI_CMD.EQ_READ, [[2, Buffer.from([this._eqPid & 0xff])]]));
      return;
    }
    if (pkg.cmd === HUAWEI_CMD.EQ_WRITE) {
      const p = pkg.params.get(1);
      if (p && p.length >= 1) this._eqPid = p[0];
      this._emitLater(buildHuaweiPackage(HUAWEI_CMD.EQ_READ, [[2, Buffer.from([this._eqPid & 0xff])]]));
      return;
    }
    if (pkg.cmd === HUAWEI_CMD.WEAR_2B25) {
      this._emitLater(buildHuaweiPackage(HUAWEI_CMD.WEAR_2B25, [[1, Buffer.from([1])], [2, Buffer.from([1])]]));
      return;
    }
    if (pkg.cmd === HUAWEI_CMD.LOW_LATENCY) {
      const w = pkg.params.get(1);
      if (w && w.length >= 1) this._lowLatency = w[0] === 1;
      this._emitLater(buildHuaweiPackage(HUAWEI_CMD.LOW_LATENCY, [[2, Buffer.from([this._lowLatency ? 1 : 0])]]));
      return;
    }
    if (pkg.cmd === HUAWEI_CMD.DUAL_ENABLED_READ) {
      this._emitLater(buildHuaweiPackage(HUAWEI_CMD.DUAL_ENABLED_READ, [[1, Buffer.from([1])]]));
      return;
    }
    if (pkg.cmd === HUAWEI_CMD.DUAL_ENUMERATE) {
      const total = this._mc.length;
      this._mc.forEach((d, idx) => {
        this._emitLater(
          buildHuaweiPackage(HUAWEI_CMD.DUAL_ENUMERATE, [
            [2, Buffer.from([total])],
            [3, Buffer.from([idx])],
            [4, Buffer.from(d.macHex, 'hex')],
            [5, Buffer.from([d.state])],
            [7, Buffer.from([idx === 0 ? 1 : 0])],
            [9, Buffer.from(d.name, 'utf8')],
          ]),
          10 + idx * 8
        );
      });
      return;
    }
    if (pkg.cmd === HUAWEI_CMD.DUAL_EXECUTE) {
      const connBuf = pkg.params.get(HUAWEI_DC_CMD.CONNECT);
      const discBuf = pkg.params.get(HUAWEI_DC_CMD.DISCONNECT);
      if (connBuf && connBuf.length === 6) {
        const hx = connBuf.toString('hex').toUpperCase();
        this._mc = this._mc.map((d) => (d.macHex === hx ? { ...d, state: 1 } : d));
      } else if (discBuf && discBuf.length === 6) {
        const hx = discBuf.toString('hex').toUpperCase();
        this._mc = this._mc.map((d) => (d.macHex === hx ? { ...d, state: 0 } : d));
      }
      this._emitLater(buildHuaweiPackage(HUAWEI_CMD.DUAL_CHANGE_EVENT, []), 15);
    }
  }
}

module.exports = {
  HUAWEI_SPP_CHANNEL,
  HUAWEI_SPP_UUID,
  HUAWEI_CMD,
  HUAWEI_DC_CMD,
  HUAWEI_NOISE_TO_VENDOR,
  HUAWEI_VENDOR_TO_NOISE,
  HUAWEI_ANC_LEVEL_ORDER,
  HUAWEI_EQ_LABELS,
  HUAWEI_MODELS,
  findHuaweiModel,
  isHuaweiFamilyName,
  displayHuaweiModelName,
  isHuaweiHeadphones,
  resolveHuaweiFeatures,
  huaweiNoiseLevelChoices,
  huaweiNoiseLevelLabel,
  huaweiEqOptions,
  huaweiPresetId,
  huaweiUiCodeFromPresetId,
  crc16Xmodem,
  buildHuaweiPackage,
  parseHuaweiPackage,
  HuaweiDecoder,
  hwCmdBattery,
  hwCmdAncGet,
  hwCmdAncSet,
  hwCmdAncSetLevel,
  hwCmdEqGet,
  hwCmdEqSet,
  hwCmdLowLatencyGet,
  hwCmdLowLatencySet,
  hwCmdWear2b25Get,
  hwCmdDualEnumerate,
  hwCmdDualExecute,
  buildHuaweiInitialCommands,
  parseHuaweiBattery,
  parseHuaweiAnc,
  parseHuaweiEq,
  parseHuaweiLowLatency,
  parseHuaweiInfo,
  parseHuaweiWear,
  parseHuaweiDualConnectRow,
  DemoHuaweiTransport,
};
