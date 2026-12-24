'use strict';

/**
 * Zero-dependency Protobuf 3 codec for vivo cross-network interconnect (`wss://x-trans.vivo.com/trans/v2/ws`),
 * matching official `dist/electron/static/protobuf/message.proto` (`package pb`).
 */

const MessageType = Object.freeze({
  UNKNOWN_TYPE: 0,
  PING: 1,
  PONG: 2,
  TRAFFIC_NOTIFICATION: 9,
  NOTIFICATION: 10,
  REGISTER_REQUEST: 11,
  REGISTER_RESPONSE: 12,
  DEVCONNECT_REQUEST: 13,
  DEVCONNECT_RESPONSE: 14,
  DEVDISCONNECT_REQUEST: 15,
  DEVDISCONNECT_RESPONSE: 16,
  QCDEVICES_REQUEST: 17,
  QCDEVICES_RESPONSE: 18,
  QUERY_TRAFFIC_REQUEST: 19,
  QUERY_TRAFFIC_RESPONSE: 20,
  FORWARD_MESSAGE: 100,
});

const ResultCode = Object.freeze({
  UnknownCode: 0,
  Ok: 200,
  BadRequest: 400,
  ServerInternalError: 500,
  WaitPeerOnline: 1001,
  WaitPeerOnlineTimeout: 1002,
  WaitPeerResponeTimeout: 1003,
  VPushSendError: 1004,
  VPushNotArrived: 1005,
  ConnectionPreempted: 1008,
  ConnectionTimeout: 1009,
  PeerDisconnected: 1011,
  PeerUnregister: 1012,
  PeerUserLogout: 1013,
  PeerRefused: 1014,
  PeerAlreadyConnected: 1015,
  PeerNotSupportVPush: 1016,
  PeerOffline: 1020,
  DataUsageExhausted: 1030,
  DataTrafficLess10: 1031,
  DataTrafficRefresh: 1039,
  InvalidAccount: 1040,
  InvalidDevice: 1041,
  DeviceAlreadyExists: 1042,
  DeviceNotExists: 1043,
  UnknownDeviceType: 1044,
});

const RESULT_CODE_TEXT = Object.freeze({
  [ResultCode.UnknownCode]: '未知状态',
  [ResultCode.Ok]: '成功',
  [ResultCode.BadRequest]: '请求参数错误 (400)',
  [ResultCode.ServerInternalError]: '云端服务器内部错误 (500)',
  [ResultCode.WaitPeerOnline]: '正在通过 VPush 唤醒对端设备...',
  [ResultCode.WaitPeerOnlineTimeout]: '等待对端上线超时',
  [ResultCode.WaitPeerResponeTimeout]: '等待对端响应超时',
  [ResultCode.VPushSendError]: 'VPush 唤醒推送发送失败',
  [ResultCode.VPushNotArrived]: 'VPush 唤醒推送未到达',
  [ResultCode.ConnectionPreempted]: '连接被其他终端抢占',
  [ResultCode.ConnectionTimeout]: '云端连接超时',
  [ResultCode.PeerDisconnected]: '对端异常断开连接',
  [ResultCode.PeerUnregister]: '对端已注销断开',
  [ResultCode.PeerUserLogout]: '对端账号已退出登录',
  [ResultCode.PeerRefused]: '对端拒绝连接',
  [ResultCode.PeerAlreadyConnected]: '对端已连接其他设备',
  [ResultCode.PeerNotSupportVPush]: '对端不支持 VPush 唤醒',
  [ResultCode.PeerOffline]: '对端不在线',
  [ResultCode.DataUsageExhausted]: '云端中转流量已耗尽',
  [ResultCode.DataTrafficLess10]: '云端中转剩余流量不足 10%',
  [ResultCode.DataTrafficRefresh]: '云端中转流量已刷新',
  [ResultCode.InvalidAccount]: '账号无效或登录已过期',
  [ResultCode.InvalidDevice]: '设备 ID 无效',
  [ResultCode.DeviceAlreadyExists]: '设备已注册在线',
  [ResultCode.DeviceNotExists]: '目标设备不存在',
  [ResultCode.UnknownDeviceType]: '未知的设备类型',
});

const TransferType = Object.freeze({
  WebSocket: 0,
  DataChannel: 1,
});

const DeviceType = Object.freeze({
  UnknownDevice: 0,
  Phone: 1,
  Pad: 2,
  PC: 3,
  Watch: 4,
  Headphone: 5,
  TV: 6,
  CarPlay: 7,
});

function formatResultCode(code, message = '') {
  const text = RESULT_CODE_TEXT[code] || `错误码 ${code}`;
  return message ? `${text}: ${message}` : text;
}

// ===== Low-level Proto3 wire helpers =====

function encodeVarintBigInt(value) {
  let v = typeof value === 'bigint' ? BigInt.asUintN(64, value) : BigInt.asUintN(64, BigInt(Math.trunc(Number(value) || 0)));
  const bytes = [];
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function encodeTag(fieldNumber, wireType) {
  return encodeVarintBigInt((fieldNumber << 3) | wireType);
}

function writeVarint(chunks, fieldNumber, value, { allowZero = false } = {}) {
  const bi = typeof value === 'bigint' ? BigInt.asUintN(64, value) : BigInt.asUintN(64, BigInt(Math.trunc(Number(value) || 0)));
  if (!allowZero && bi === 0n) return;
  chunks.push(encodeTag(fieldNumber, 0), encodeVarintBigInt(bi));
}

function writeBytes(chunks, fieldNumber, value) {
  if (value === undefined || value === null) return;
  const buf = Buffer.isBuffer(value)
    ? value
    : value instanceof Uint8Array
      ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      : Buffer.from(String(value), 'utf8');
  if (buf.length === 0) return;
  chunks.push(encodeTag(fieldNumber, 2), encodeVarintBigInt(buf.length), buf);
}

function writeString(chunks, fieldNumber, value) {
  if (value === undefined || value === null) return;
  const s = String(value);
  if (!s.length) return;
  const buf = Buffer.from(s, 'utf8');
  chunks.push(encodeTag(fieldNumber, 2), encodeVarintBigInt(buf.length), buf);
}

function readVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result, offset: pos };
    }
    shift += 7n;
    if (shift > 64n) {
      throw new Error('Protobuf varint overflow');
    }
  }
  throw new Error('Protobuf truncated varint');
}

function toInt32(bi) {
  return Number(BigInt.asIntN(32, bi));
}

function toUint64Number(bi) {
  const u = BigInt.asUintN(64, bi);
  return u <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(u) : Number(u);
}

function forEachField(input, handler) {
  const buf = Buffer.isBuffer(input)
    ? input
    : input instanceof Uint8Array
      ? Buffer.from(input.buffer, input.byteOffset, input.byteLength)
      : Buffer.alloc(0);
  let offset = 0;
  while (offset < buf.length) {
    const tag = readVarint(buf, offset);
    offset = tag.offset;
    const fieldNumber = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    if (fieldNumber <= 0) {
      throw new Error(`Invalid protobuf field number: ${fieldNumber}`);
    }
    if (wireType === 0) {
      const val = readVarint(buf, offset);
      offset = val.offset;
      handler(fieldNumber, wireType, val.value);
    } else if (wireType === 2) {
      const len = readVarint(buf, offset);
      offset = len.offset;
      const byteLen = Number(len.value);
      if (offset + byteLen > buf.length) {
        throw new Error(`Protobuf truncated length-delimited field ${fieldNumber}`);
      }
      const slice = Buffer.from(buf.subarray(offset, offset + byteLen));
      offset += byteLen;
      handler(fieldNumber, wireType, slice);
    } else if (wireType === 5) {
      if (offset + 4 > buf.length) throw new Error(`Protobuf truncated 32-bit field ${fieldNumber}`);
      offset += 4;
    } else if (wireType === 1) {
      if (offset + 8 > buf.length) throw new Error(`Protobuf truncated 64-bit field ${fieldNumber}`);
      offset += 8;
    } else {
      throw new Error(`Unsupported protobuf wire type: ${wireType}`);
    }
  }
}

// ===== MessageBase =====

function encodeMessageBase({ type = 0, data = Buffer.alloc(0) } = {}) {
  const chunks = [];
  writeVarint(chunks, 1, type);
  writeBytes(chunks, 2, data);
  return Buffer.concat(chunks);
}

function decodeMessageBase(buf) {
  const out = { type: 0, data: Buffer.alloc(0) };
  forEachField(buf, (field, wt, val) => {
    if (field === 1 && wt === 0) out.type = Number(val);
    else if (field === 2 && wt === 2) out.data = val;
  });
  return out;
}

// ===== Notification =====

function encodeNotification({ code = 0, message = '', fromDeviceID = '', toDeviceID = '', disconnectCode = 0 } = {}) {
  const chunks = [];
  writeVarint(chunks, 1, code);
  writeString(chunks, 2, message);
  writeString(chunks, 3, fromDeviceID);
  writeString(chunks, 4, toDeviceID);
  writeVarint(chunks, 5, disconnectCode);
  return Buffer.concat(chunks);
}

function decodeNotification(buf) {
  const out = { code: 0, message: '', fromDeviceID: '', toDeviceID: '', disconnectCode: 0 };
  forEachField(buf, (field, wt, val) => {
    if (field === 1 && wt === 0) out.code = toInt32(val);
    else if (field === 2 && wt === 2) out.message = val.toString('utf8');
    else if (field === 3 && wt === 2) out.fromDeviceID = val.toString('utf8');
    else if (field === 4 && wt === 2) out.toDeviceID = val.toString('utf8');
    else if (field === 5 && wt === 0) out.disconnectCode = toInt32(val);
  });
  return out;
}

// ===== TrafficNotification =====

function encodeTrafficNotification({ code = 0, message = '', module = '', used = 0, total = 0, fileTotal = 0 } = {}) {
  const chunks = [];
  writeVarint(chunks, 1, code);
  writeString(chunks, 2, message);
  writeString(chunks, 3, module);
  writeVarint(chunks, 4, used);
  writeVarint(chunks, 5, total);
  writeVarint(chunks, 6, fileTotal);
  return Buffer.concat(chunks);
}

function decodeTrafficNotification(buf) {
  const out = { code: 0, message: '', module: '', used: 0, total: 0, fileTotal: 0 };
  forEachField(buf, (field, wt, val) => {
    if (field === 1 && wt === 0) out.code = toInt32(val);
    else if (field === 2 && wt === 2) out.message = val.toString('utf8');
    else if (field === 3 && wt === 2) out.module = val.toString('utf8');
    else if (field === 4 && wt === 0) out.used = toUint64Number(val);
    else if (field === 5 && wt === 0) out.total = toUint64Number(val);
    else if (field === 6 && wt === 0) out.fileTotal = toUint64Number(val);
  });
  return out;
}

// ===== Register =====

function encodeRegisterRequest({ token = '', userID = '', deviceID = '' } = {}) {
  const chunks = [];
  writeString(chunks, 1, token);
  writeString(chunks, 2, userID);
  writeString(chunks, 3, deviceID);
  return Buffer.concat(chunks);
}

function decodeRegisterRequest(buf) {
  const out = { token: '', userID: '', deviceID: '' };
  forEachField(buf, (field, wt, val) => {
    if (field === 1 && wt === 2) out.token = val.toString('utf8');
    else if (field === 2 && wt === 2) out.userID = val.toString('utf8');
    else if (field === 3 && wt === 2) out.deviceID = val.toString('utf8');
  });
  return out;
}

function encodeRegisterResponse({ code = 0, message = '' } = {}) {
  const chunks = [];
  writeVarint(chunks, 1, code);
  writeString(chunks, 2, message);
  return Buffer.concat(chunks);
}

function decodeRegisterResponse(buf) {
  const out = { code: 0, message: '' };
  forEachField(buf, (field, wt, val) => {
    if (field === 1 && wt === 0) out.code = toInt32(val);
    else if (field === 2 && wt === 2) out.message = val.toString('utf8');
  });
  return out;
}

// ===== DevConnect =====

function encodeDevConnectRequest({
  fromDeviceID = '',
  toDeviceID = '',
  timeout = 10,
  sessionID = '',
  transtype = TransferType.WebSocket,
  fromDeviceType = DeviceType.PC,
} = {}) {
  const chunks = [];
  writeString(chunks, 1, fromDeviceID);
  writeString(chunks, 2, toDeviceID);
  writeVarint(chunks, 3, timeout);
  writeString(chunks, 4, sessionID);
  writeVarint(chunks, 5, transtype);
  writeVarint(chunks, 6, fromDeviceType);
  return Buffer.concat(chunks);
}

function decodeDevConnectRequest(buf) {
  const out = {
    fromDeviceID: '',
    toDeviceID: '',
    timeout: 0,
    sessionID: '',
    transtype: TransferType.WebSocket,
    fromDeviceType: DeviceType.UnknownDevice,
  };
  forEachField(buf, (field, wt, val) => {
    if (field === 1 && wt === 2) out.fromDeviceID = val.toString('utf8');
    else if (field === 2 && wt === 2) out.toDeviceID = val.toString('utf8');
    else if (field === 3 && wt === 0) out.timeout = toInt32(val);
    else if (field === 4 && wt === 2) out.sessionID = val.toString('utf8');
    else if (field === 5 && wt === 0) out.transtype = toInt32(val);
    else if (field === 6 && wt === 0) out.fromDeviceType = toInt32(val);
  });
  return out;
}

function encodeDevConnectResponse({
  code = 0,
  message = '',
  fromDeviceID = '',
  toDeviceID = '',
  sessionID = '',
  supportTranstypes = [],
} = {}) {
  const chunks = [];
  writeVarint(chunks, 1, code);
  writeString(chunks, 2, message);
  writeString(chunks, 3, fromDeviceID);
  writeString(chunks, 4, toDeviceID);
  writeString(chunks, 5, sessionID);
  if (Array.isArray(supportTranstypes) && supportTranstypes.length > 0) {
    const packed = Buffer.concat(supportTranstypes.map((v) => encodeVarintBigInt(v)));
    chunks.push(encodeTag(6, 2), encodeVarintBigInt(packed.length), packed);
  }
  return Buffer.concat(chunks);
}

function decodeDevConnectResponse(buf) {
  const out = {
    code: 0,
    message: '',
    fromDeviceID: '',
    toDeviceID: '',
    sessionID: '',
    supportTranstypes: [],
  };
  forEachField(buf, (field, wt, val) => {
    if (field === 1 && wt === 0) out.code = toInt32(val);
    else if (field === 2 && wt === 2) out.message = val.toString('utf8');
    else if (field === 3 && wt === 2) out.fromDeviceID = val.toString('utf8');
    else if (field === 4 && wt === 2) out.toDeviceID = val.toString('utf8');
    else if (field === 5 && wt === 2) out.sessionID = val.toString('utf8');
    else if (field === 6 && wt === 0) out.supportTranstypes.push(toInt32(val));
    else if (field === 6 && wt === 2) {
      let off = 0;
      while (off < val.length) {
        const item = readVarint(val, off);
        off = item.offset;
        out.supportTranstypes.push(toInt32(item.value));
      }
    }
  });
  return out;
}

// ===== DevDisconnect =====

function encodeDevDisconnectRequest({ code = 0, fromDeviceID = '', toDeviceID = '' } = {}) {
  const chunks = [];
  writeVarint(chunks, 1, code);
  writeString(chunks, 2, fromDeviceID);
  writeString(chunks, 3, toDeviceID);
  return Buffer.concat(chunks);
}

function decodeDevDisconnectRequest(buf) {
  const out = { code: 0, fromDeviceID: '', toDeviceID: '' };
  forEachField(buf, (field, wt, val) => {
    if (field === 1 && wt === 0) out.code = toInt32(val);
    else if (field === 2 && wt === 2) out.fromDeviceID = val.toString('utf8');
    else if (field === 3 && wt === 2) out.toDeviceID = val.toString('utf8');
  });
  return out;
}

function encodeDevDisconnectResponse({ code = 0, message = '', fromDeviceID = '', toDeviceID = '' } = {}) {
  const chunks = [];
  writeVarint(chunks, 1, code);
  writeString(chunks, 2, message);
  writeString(chunks, 3, fromDeviceID);
  writeString(chunks, 4, toDeviceID);
  return Buffer.concat(chunks);
}

function decodeDevDisconnectResponse(buf) {
  const out = { code: 0, message: '', fromDeviceID: '', toDeviceID: '' };
  forEachField(buf, (field, wt, val) => {
    if (field === 1 && wt === 0) out.code = toInt32(val);
    else if (field === 2 && wt === 2) out.message = val.toString('utf8');
    else if (field === 3 && wt === 2) out.fromDeviceID = val.toString('utf8');
    else if (field === 4 && wt === 2) out.toDeviceID = val.toString('utf8');
  });
  return out;
}

// ===== QueryCDevice =====

function encodeQueryCDeviceRequest({ deviceID = '' } = {}) {
  const chunks = [];
  writeString(chunks, 1, deviceID);
  return Buffer.concat(chunks);
}

function decodeQueryCDeviceRequest(buf) {
  const out = { deviceID: '' };
  forEachField(buf, (field, wt, val) => {
    if (field === 1 && wt === 2) out.deviceID = val.toString('utf8');
  });
  return out;
}

function encodeQueryCDeviceResponse({ code = 0, deviceID = '', deviceIDs = [] } = {}) {
  const chunks = [];
  writeVarint(chunks, 1, code);
  writeString(chunks, 2, deviceID);
  if (Array.isArray(deviceIDs)) {
    for (const id of deviceIDs) {
      writeString(chunks, 3, id);
    }
  }
  return Buffer.concat(chunks);
}

function decodeQueryCDeviceResponse(buf) {
  const out = { code: 0, deviceID: '', deviceIDs: [] };
  forEachField(buf, (field, wt, val) => {
    if (field === 1 && wt === 0) out.code = toInt32(val);
    else if (field === 2 && wt === 2) out.deviceID = val.toString('utf8');
    else if (field === 3 && wt === 2) out.deviceIDs.push(val.toString('utf8'));
  });
  return out;
}

// ===== QueryTraffic =====

function encodeQueryTrafficRequest({ userID = '', module = '' } = {}) {
  const chunks = [];
  writeString(chunks, 1, userID);
  writeString(chunks, 2, module);
  return Buffer.concat(chunks);
}

function decodeQueryTrafficRequest(buf) {
  const out = { userID: '', module: '' };
  forEachField(buf, (field, wt, val) => {
    if (field === 1 && wt === 2) out.userID = val.toString('utf8');
    else if (field === 2 && wt === 2) out.module = val.toString('utf8');
  });
  return out;
}

function encodeQueryTrafficResponse({ code = 0, module = '', used = 0, total = 0, fileTotal = 0 } = {}) {
  const chunks = [];
  writeVarint(chunks, 1, code);
  writeString(chunks, 2, module);
  writeVarint(chunks, 3, used);
  writeVarint(chunks, 4, total);
  writeVarint(chunks, 5, fileTotal);
  return Buffer.concat(chunks);
}

function decodeQueryTrafficResponse(buf) {
  const out = { code: 0, module: '', used: 0, total: 0, fileTotal: 0 };
  forEachField(buf, (field, wt, val) => {
    if (field === 1 && wt === 0) out.code = toInt32(val);
    else if (field === 2 && wt === 2) out.module = val.toString('utf8');
    else if (field === 3 && wt === 0) out.used = toUint64Number(val);
    else if (field === 4 && wt === 0) out.total = toUint64Number(val);
    else if (field === 5 && wt === 0) out.fileTotal = toUint64Number(val);
  });
  return out;
}

// ===== ForwardMessage =====

function encodeForwardMessage({
  version = '',
  id = '',
  sourceDeviceID = '',
  targetDeviceID = '',
  trafficControl = 0,
  msgName = '',
  msgType = '',
  sessionID = '',
  sourceModule = '',
  targetModule = '',
  priorityLevel = 0,
  injectData = '',
  params = '',
  body = Buffer.alloc(0),
} = {}) {
  const chunks = [];
  writeString(chunks, 1, version);
  writeString(chunks, 2, id);
  writeString(chunks, 3, sourceDeviceID);
  writeString(chunks, 4, targetDeviceID);
  writeVarint(chunks, 5, trafficControl);
  writeString(chunks, 6, msgName);
  writeString(chunks, 7, msgType);
  writeString(chunks, 8, sessionID);
  writeString(chunks, 9, sourceModule);
  writeString(chunks, 10, targetModule);
  writeVarint(chunks, 11, priorityLevel);
  writeString(chunks, 12, injectData);
  writeString(chunks, 13, params);
  writeBytes(chunks, 14, body);
  return Buffer.concat(chunks);
}

function decodeForwardMessage(buf) {
  const out = {
    version: '',
    id: '',
    sourceDeviceID: '',
    targetDeviceID: '',
    trafficControl: 0,
    msgName: '',
    msgType: '',
    sessionID: '',
    sourceModule: '',
    targetModule: '',
    priorityLevel: 0,
    injectData: '',
    params: '',
    body: Buffer.alloc(0),
  };
  forEachField(buf, (field, wt, val) => {
    if (field === 1 && wt === 2) out.version = val.toString('utf8');
    else if (field === 2 && wt === 2) out.id = val.toString('utf8');
    else if (field === 3 && wt === 2) out.sourceDeviceID = val.toString('utf8');
    else if (field === 4 && wt === 2) out.targetDeviceID = val.toString('utf8');
    else if (field === 5 && wt === 0) out.trafficControl = toInt32(val);
    else if (field === 6 && wt === 2) out.msgName = val.toString('utf8');
    else if (field === 7 && wt === 2) out.msgType = val.toString('utf8');
    else if (field === 8 && wt === 2) out.sessionID = val.toString('utf8');
    else if (field === 9 && wt === 2) out.sourceModule = val.toString('utf8');
    else if (field === 10 && wt === 2) out.targetModule = val.toString('utf8');
    else if (field === 11 && wt === 0) out.priorityLevel = toInt32(val);
    else if (field === 12 && wt === 2) out.injectData = val.toString('utf8');
    else if (field === 13 && wt === 2) out.params = val.toString('utf8');
    else if (field === 14 && wt === 2) out.body = val;
  });
  return out;
}

function wrapMessage(type, payloadBuf = Buffer.alloc(0)) {
  return encodeMessageBase({ type, data: payloadBuf });
}

function unwrapMessage(buf) {
  return decodeMessageBase(buf);
}

module.exports = {
  MessageType,
  ResultCode,
  RESULT_CODE_TEXT,
  TransferType,
  DeviceType,
  formatResultCode,
  encodeMessageBase,
  decodeMessageBase,
  encodeNotification,
  decodeNotification,
  encodeTrafficNotification,
  decodeTrafficNotification,
  encodeRegisterRequest,
  decodeRegisterRequest,
  encodeRegisterResponse,
  decodeRegisterResponse,
  encodeDevConnectRequest,
  decodeDevConnectRequest,
  encodeDevConnectResponse,
  decodeDevConnectResponse,
  encodeDevDisconnectRequest,
  decodeDevDisconnectRequest,
  encodeDevDisconnectResponse,
  decodeDevDisconnectResponse,
  encodeQueryCDeviceRequest,
  decodeQueryCDeviceRequest,
  encodeQueryCDeviceResponse,
  decodeQueryCDeviceResponse,
  encodeQueryTrafficRequest,
  decodeQueryTrafficRequest,
  encodeQueryTrafficResponse,
  decodeQueryTrafficResponse,
  encodeForwardMessage,
  decodeForwardMessage,
  wrapMessage,
  unwrapMessage,
};
