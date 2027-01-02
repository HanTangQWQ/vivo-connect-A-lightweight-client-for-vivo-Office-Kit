'use strict';

const EventEmitter = require('events');
const crypto = require('crypto');
const http = require('http');
const { generateToken, getLocalIpv4s } = require('./vivo-connector');

const RES_CODE = {
  SUCCESS: '000000',
  FAILED: '000001',
  CONNECT_BUSY: '000100',
  NOT_FOUND_IP: '000101',
};

const MAX_WS_BUFFER_BYTES = 8 * 1024 * 1024;
const MAX_WS_FRAME_BYTES = 4 * 1024 * 1024;

function isLoopbackHostHeader(hostHeader) {
  const raw = String(hostHeader || '').trim();
  if (!raw) return true;
  let host = raw.toLowerCase();
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    if (end <= 0) return false;
    host = host.slice(1, end);
  } else {
    host = host.split(':')[0];
  }
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function isAllowedLocalCallbackRequest(req) {
  if (!isLoopbackHostHeader(req && req.headers ? req.headers.host : '')) return false;
  const origin = req && req.headers ? String(req.headers.origin || '').trim() : '';
  if (origin) return false;
  const sfs = req && req.headers ? String(req.headers['sec-fetch-site'] || '').trim().toLowerCase() : '';
  if (sfs === 'cross-site') return false;
  return true;
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1024 * 1024) {
        reject(new Error('Callback body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function safeParseJson(str) {
  if (!str || !String(str).trim()) return {};
  try {
    return JSON.parse(str);
  } catch (_) {
    return {};
  }
}

/**
 * Encode a server-to-client RFC 6455 WebSocket frame (unmasked).
 * @param {number} opcode
 * @param {Buffer|string} payload
 * @returns {Buffer}
 */
function encodeWsServerFrame(opcode, payload = Buffer.alloc(0)) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload || ''), 'utf8');
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
  }
  return Buffer.concat([header, data]);
}

/**
 * Full-duplex RFC 6455 WebSocket peer accepted on PcsuiteCallbackServer (127.0.0.1:9199).
 */
class CallbackWsPeer extends EventEmitter {
  constructor(socket, { url = '/', pathname = '/', query = {}, hashId = '', head = null } = {}) {
    super();
    this.socket = socket;
    this.url = url;
    this.pathname = pathname;
    this.query = query;
    this.hashId = hashId;
    this.open = true;
    this._closedEmitted = false;
    this._buffer = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    this._fragChunks = [];
    this._fragOpcode = 0;

    const safeDrain = () => {
      try {
        this._drainFrames();
      } catch (err) {
        if (this.listenerCount('error') > 0) this.emit('error', err);
        this.close(1002);
      }
    };

    socket.on('data', (chunk) => {
      if (this._buffer.length + chunk.length > MAX_WS_BUFFER_BYTES) {
        this.close(1009, 'Buffer too large');
        return;
      }
      this._buffer = Buffer.concat([this._buffer, chunk]);
      safeDrain();
    });
    socket.on('close', () => this._emitClose(1006, ''));
    socket.on('error', (err) => {
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
      this._emitClose(1006, err ? err.message : '');
    });

    if (this._buffer.length > 0) {
      process.nextTick(safeDrain);
    }
  }

  _emitClose(code = 1000, reason = '') {
    this.open = false;
    if (this._closedEmitted) return;
    this._closedEmitted = true;
    this.emit('close', code, reason);
  }

  _drainFrames() {
    while (this._buffer.length >= 2) {
      const b0 = this._buffer[0];
      const b1 = this._buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this._buffer.length < 4) return;
        payloadLen = this._buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this._buffer.length < 10) return;
        const hi = this._buffer.readUInt32BE(2);
        const lo = this._buffer.readUInt32BE(6);
        payloadLen = hi * 4294967296 + lo;
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (payloadLen > MAX_WS_FRAME_BYTES) {
        this.close(1009, 'Frame too large');
        return;
      }
      if (this._buffer.length < offset + maskLen + payloadLen) return;

      let maskKey = null;
      if (masked) {
        maskKey = this._buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      let payload = Buffer.from(this._buffer.subarray(offset, offset + payloadLen));
      this._buffer = this._buffer.subarray(offset + payloadLen);

      if (masked && maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i & 3];
        }
      }

      if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
        try {
          if (this.socket && !this.socket.destroyed) {
            this.socket.write(encodeWsServerFrame(0x8, payload.subarray(0, Math.min(2, payload.length))));
            this.socket.end();
          }
        } catch (_) {
          // ignore
        }
        this._emitClose(code, reason);
        return;
      }

      if (opcode === 0x9) {
        try {
          if (this.socket && !this.socket.destroyed) {
            this.socket.write(encodeWsServerFrame(0xA, payload));
          }
        } catch (_) {
          // ignore
        }
        continue;
      }

      if (opcode === 0xA) {
        continue;
      }

      if (opcode === 0x0) {
        this._fragChunks.push(payload);
        let totalFrag = 0;
        for (const c of this._fragChunks) totalFrag += c.length;
        if (totalFrag > MAX_WS_BUFFER_BYTES) {
          this._fragChunks = [];
          this.close(1009, 'Fragmented message too large');
          return;
        }
        if (fin) {
          const full = Buffer.concat(this._fragChunks);
          const origOp = this._fragOpcode;
          this._fragChunks = [];
          this._fragOpcode = 0;
          if (origOp === 0x1) this.emit('message', full.toString('utf8'));
          else if (origOp === 0x2) this.emit('binary', full);
        }
      } else if (!fin) {
        this._fragOpcode = opcode;
        this._fragChunks = [payload];
      } else if (opcode === 0x1) {
        this.emit('message', payload.toString('utf8'));
      } else if (opcode === 0x2) {
        this.emit('binary', payload);
      }
    }
  }

  sendText(text) {
    if (!this.open || !this.socket || this.socket.destroyed) return false;
    try {
      this.socket.write(encodeWsServerFrame(0x1, String(text || '')));
      return true;
    } catch (_) {
      return false;
    }
  }

  close(code = 1000) {
    if (!this.open) return;
    this.open = false;
    try {
      if (this.socket && !this.socket.destroyed) {
        const buf = Buffer.alloc(2);
        buf.writeUInt16BE(code, 0);
        this.socket.write(encodeWsServerFrame(0x8, buf));
        this.socket.end();
      }
    } catch (_) {
      if (this.socket && !this.socket.destroyed) this.socket.destroy();
    }
    this._emitClose(code, '');
  }
}

/**
 * Local HTTP callback server on 127.0.0.1:9199 matching Electron RequestHandlers.
 * Receives vivoesService notifications when a phone discovers and initiates connection to the PC.
 */
class PcsuiteCallbackServer extends EventEmitter {
  /**
   * @param {object} opts
   * @param {number} [opts.port]
   * @param {import('./vivo-connector').VivoConnector} opts.connector
   */
  constructor({ port = 9199, connector = null, connectors = null } = {}) {
    super();
    this.port = port;
    this.connector = connector;
    this.connectors = connectors || (connector ? { phone: connector } : {});
    this.server = null;
    this.listening = false;
    this.bindError = '';
    this._wsSockets = new Set();
    this._wsPeers = new Set();
    this._serviceListTimer = null;
  }

  _getPeerModuleKey(peer) {
    if (!peer) return null;
    const pathName = String(peer.pathname || '').replace(/^\/+/, '').trim();
    const rawHash = String(peer.hashId || '').trim();
    const moduleName = pathName || rawHash;
    if (!moduleName) return null;
    const hashId = rawHash || moduleName;
    return {
      moduleName,
      hashId,
      descriptor: `${moduleName.toLowerCase()}$-$${hashId}`,
    };
  }

  _getAllServiceList() {
    const out = [];
    const seen = new Set();
    for (const peer of this._wsPeers) {
      if (!peer || !peer.open) continue;
      const meta = this._getPeerModuleKey(peer);
      if (!meta || seen.has(meta.descriptor)) continue;
      seen.add(meta.descriptor);
      out.push(meta.descriptor);
    }
    return out;
  }

  _broadcastServiceList() {
    const list = this._getAllServiceList();
    const packet = {
      from: 'system$-$system',
      to: [],
      payload: JSON.stringify({ type: 'serviceList', data: list }),
    };
    const raw = `forward:${JSON.stringify(packet)}`;
    for (const peer of this._wsPeers) {
      if (peer && peer.open) {
        try {
          peer.sendText(raw);
        } catch (_) {}
      }
    }
  }

  _scheduleServiceListBroadcast() {
    if (this._serviceListTimer) return;
    this._serviceListTimer = setImmediate(() => {
      this._serviceListTimer = null;
      if (!this.listening) return;
      this._broadcastServiceList();
    });
  }

  _routeForwardMessage(senderPeer, rawText) {
    if (typeof rawText !== 'string' || !rawText.startsWith('forward:')) return false;
    let parsed;
    try {
      parsed = JSON.parse(rawText.slice('forward:'.length));
    } catch (_) {
      return false;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return false;
    }
    const toList = parsed.to;
    if (Array.isArray(toList) && toList.length > 0) {
      const delivered = new Set();
      for (const target of toList) {
        const [modRaw = '', hashRaw = ''] = String(target || '').split('$-$');
        const targetMod = modRaw.trim().toUpperCase();
        const targetHash = hashRaw.trim();
        if (!targetMod) continue;
        for (const peer of this._wsPeers) {
          if (!peer || !peer.open || peer === senderPeer || delivered.has(peer)) continue;
          const meta = this._getPeerModuleKey(peer);
          if (!meta) continue;
          if (meta.moduleName.toUpperCase() !== targetMod) continue;
          if (targetHash && meta.hashId !== targetHash && meta.hashId.toUpperCase() !== targetHash.toUpperCase()) {
            continue;
          }
          delivered.add(peer);
          try {
            peer.sendText(rawText);
          } catch (_) {}
        }
      }
      return true;
    }
    if (toList === undefined || (Array.isArray(toList) && toList.length === 0)) {
      for (const peer of this._wsPeers) {
        if (!peer || !peer.open || peer === senderPeer) continue;
        try {
          peer.sendText(rawText);
        } catch (_) {}
      }
      return true;
    }
    return false;
  }

  _getAllConnectors() {
    const seen = new Set();
    const list = [];
    for (const c of Object.values(this.connectors || {})) {
      if (c && !seen.has(c)) {
        seen.add(c);
        list.push(c);
      }
    }
    if (this.connector && !seen.has(this.connector)) {
      list.push(this.connector);
    }
    return list;
  }

  _getConnectorByType(deviceType = 'phone', { ip = '', bleId = '' } = {}) {
    const all = this._getAllConnectors();
    const ipStr = String(ip || '').trim();
    const bleStr = String(bleId || '').trim();
    if (bleStr) {
      const byId = all.find((c) => {
        const d = c.deviceInfo || {};
        return c.connectedDeviceId === bleStr || d.phoneBleId === bleStr || d.mobileDeviceId === bleStr;
      });
      if (byId) return byId;
    }
    if (ipStr) {
      const byIp = all.find((c) => c.ip === ipStr);
      if (byIp) return byIp;
    }
    const isPad = String(deviceType || '').toLowerCase() === 'pad';
    const baseKey = isPad ? 'pad' : 'phone';
    const sameTypeIdle = Object.entries(this.connectors || {}).find(([slot, c]) => {
      if (!c || c.status === 'connected' || c.status === 'connecting') return false;
      const d = c.deviceInfo || {};
      const slotIsPad = slot === 'pad' || slot.startsWith('pad-') || (d.deviceType || c.deviceType) === 'pad';
      return slotIsPad === isPad;
    });
    if (sameTypeIdle) return sameTypeIdle[1];
    if (this.connectors && this.connectors[baseKey]) return this.connectors[baseKey];
    return this.connector || all[0] || null;
  }

  _log(level, message) {
    this.emit('log', {
      time: new Date().toISOString(),
      level,
      tag: '9199←',
      message,
    });
  }

  getStatus() {
    return {
      port: this.port,
      listening: this.listening,
      error: this.bindError,
    };
  }

  _buildConnectStatusPayload(deviceType = 'phone') {
    const target = this._getConnectorByType(deviceType);
    const snap = target ? target.getSnapshot() : { status: 'disconnected' };
    const isConnected = snap.status === 'connected';
    const isBusy = snap.status === 'connecting' || isConnected;
    return {
      isConnectBusy: isBusy,
      deviceType: (snap.deviceInfo && snap.deviceInfo.deviceType) || deviceType,
      connectStatus: isConnected ? 'connected' : snap.status === 'connecting' ? 'connecting' : '',
      connectType: isConnected ? 'nearby' : '',
    };
  }

  async _handleRequest(req, res) {
    if (!isAllowedLocalCallbackRequest(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ code: RES_CODE.FAILED, data: 'forbidden' }));
      return;
    }
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    const pathname = urlObj.pathname;
    const rawBody = await readRawBody(req);
    const body = safeParseJson(rawBody);

    const quietRoutes = new Set(['/bleQueryAll', '/networkQueryAll', '/RH2RF_PUSH_GATT_CLIENT_LIST']);
    if (!quietRoutes.has(pathname)) {
      this._log('info', `${req.method} ${req.url}${rawBody ? ` | ${rawBody.slice(0, 300)}` : ''}`);
    }

    const reply = (payload, statusCode = 200) => {
      const json = JSON.stringify(payload);
      res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(json, 'utf8'),
      });
      res.end(json);
    };

    if (pathname === '/checkServerStatus') {
      const reqType = urlObj.searchParams.get('deviceType');
      const isConnected = reqType
        ? Boolean(this._getConnectorByType(reqType) && this._getConnectorByType(reqType).status === 'connected')
        : this._getAllConnectors().some((c) => c.status === 'connected');
      reply({ code: RES_CODE.SUCCESS, data: 'ok', connectStatus: isConnected ? 1 : 0 });
      return;
    }

    if (pathname === '/checkAuthStatus') {
      reply({ code: RES_CODE.SUCCESS, data: 'ok' });
      return;
    }

    if (pathname === '/pcDeviceInfo') {
      const firstConn = this._getAllConnectors()[0];
      reply({
        code: RES_CODE.SUCCESS,
        data: {
          deviceId: (firstConn && firstConn.pcDeviceId) || '',
          version: '7.0.6',
        },
      });
      return;
    }

    if (pathname === '/isConnectBusy') {
      const deviceType = urlObj.searchParams.get('deviceType') || body.deviceType || 'phone';
      reply({ code: RES_CODE.SUCCESS, data: this._buildConnectStatusPayload(deviceType) });
      return;
    }

    if (pathname === '/getConnectedDevices') {
      const list = [];
      for (const c of this._getAllConnectors()) {
        const snap = c.getSnapshot();
        if (snap && snap.status === 'connected') {
          const info = snap.deviceInfo || {};
          list.push({
            deviceId: snap.connectedDeviceId || info.mobileDeviceId || '',
            deviceName: info.mobileDeviceName || '',
            deviceType: snap.deviceType || info.deviceType || 'phone',
            ip: snap.ip || '',
          });
        }
      }
      reply({ code: RES_CODE.SUCCESS, data: list });
      return;
    }

    if (pathname === '/getDeviceConnectStatus') {
      const deviceId = String(urlObj.searchParams.get('deviceId') || body.deviceId || '').trim();
      const isConnected = this._getAllConnectors().some((c) => {
        const snap = c.getSnapshot();
        return Boolean(
          snap &&
            snap.status === 'connected' &&
            (!deviceId || snap.connectedDeviceId === deviceId || (snap.deviceInfo && snap.deviceInfo.mobileDeviceId === deviceId))
        );
      });
      reply({ code: RES_CODE.SUCCESS, data: { isConnected } });
      return;
    }

    if (pathname === '/disconnectDevice') {
      const deviceId = String(urlObj.searchParams.get('deviceId') || body.deviceId || '').trim();
      for (const c of this._getAllConnectors()) {
        if (
          c.status === 'connected' &&
          (!deviceId || c.connectedDeviceId === deviceId || (c.deviceInfo && c.deviceInfo.mobileDeviceId === deviceId))
        ) {
          await c.disconnect(false);
        }
      }
      reply({ code: RES_CODE.SUCCESS, data: {} });
      return;
    }

    if (pathname === '/receiveIPToConnect') {
      const phoneIp = String(body.phoneIp || '').trim();
      if (!phoneIp) {
        reply({ code: RES_CODE.NOT_FOUND_IP, data: 'not found phone ip' });
        return;
      }
      const targetConn = this._getConnectorByType(body.deviceType || 'phone', {
        ip: phoneIp,
        bleId: body.bleId || '',
      });
      if (targetConn && targetConn.status === 'connecting') {
        reply({ code: RES_CODE.SUCCESS, data: { connectRes: 1 } });
        return;
      }

      const localIps = getLocalIpv4s();
      const token = generateToken(localIps[0] || '127.0.0.1');
      reply({ code: RES_CODE.SUCCESS, data: { connectRes: 3, token } });

      setTimeout(() => {
        this.emit('incoming-connect', {
          source: 'receiveIPToConnect',
          ip: phoneIp,
          port: Number(body.port) || 10380,
          token,
          deviceName: body.deviceName || '',
          deviceType: body.deviceType || 'phone',
          bleId: body.bleId || '',
          connectionId: body.connectionId || '',
          raw: body,
        });
      }, 250).unref();
      return;
    }

    if (pathname === '/nfcConection') {
      const deviceType = body.deviceType || 'phone';
      const statusPayload = this._buildConnectStatusPayload(deviceType);
      reply({ code: RES_CODE.SUCCESS, data: statusPayload });

      const deviceIp = String(body.deviceIp || '').trim();
      if (deviceIp && !statusPayload.isConnectBusy) {
        setTimeout(() => {
          this.emit('incoming-connect', {
            source: 'nfcConection',
            ip: deviceIp,
            port: 10380,
            token: '',
            deviceName: body.deviceName || '',
            deviceType,
            bleId: body.addr || '',
            raw: body,
          });
        }, 250).unref();
      }
      return;
    }

    if (pathname === '/notifyConnection') {
      const qIp = urlObj.searchParams.get('phoneIp') || body.phoneIp || '';
      const ips = String(qIp).split(';').map((s) => s.trim()).filter(Boolean);
      const remoteAddr = (req.socket && req.socket.remoteAddress) || '';
      const matchV4 = remoteAddr.match(/(\d+\.\d+\.\d+\.\d+)/);
      const phoneIp = ips[0] || (matchV4 ? matchV4[1] : '');
      reply({ code: RES_CODE.SUCCESS, data: 'ok' });

      if (phoneIp) {
        setTimeout(() => {
          this.emit('incoming-connect', {
            source: 'notifyConnection',
            ip: phoneIp,
            port: 10380,
            token: urlObj.searchParams.get('token') || body.token || '',
            deviceName: urlObj.searchParams.get('deviceName') || body.deviceName || '',
            deviceType: urlObj.searchParams.get('deviceType') || body.deviceType || 'phone',
            raw: body,
          });
        }, 150).unref();
      }
      return;
    }

    if (pathname === '/connectDevice') {
      const deviceId = String(body.deviceId || '').trim();
      if (!deviceId) {
        reply({ code: RES_CODE.FAILED, data: 'deviceId is required' });
        return;
      }
      const eventId = String(body.eventId || '');
      const requestSource = String(body.requestSource || '');
      this._log('info', `收到 /connectDevice 请求: deviceId=${deviceId}, source=${requestSource}, eventId=${eventId}`);

      if (this.listenerCount('connect-device-request') === 0) {
        reply({ code: RES_CODE.SUCCESS, data: { code: 0, reason: '' } });
        return;
      }

      const result = await new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve({ code: RES_CODE.FAILED, data: 'timeout' });
          }
        }, 35000);

        const respond = ({ code = 0, reason = '' } = {}) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ code: RES_CODE.SUCCESS, data: { code, reason } });
        };

        this.emit('connect-device-request', {
          deviceId,
          eventId,
          requestSource,
          raw: body,
          respond,
        });
      });

      reply(result);
      return;
    }

    if (pathname === '/invokeShareCamera') {
      if (this.listenerCount('invoke-share-camera') === 0) {
        const hasPhone = this._getAllConnectors().some((c) => c.status === 'connected');
        reply({ code: RES_CODE.SUCCESS, data: { isPhoneConnected: hasPhone ? 1 : 2, msg: '' } });
        return;
      }
      const data = await new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve({ isPhoneConnected: 0, msg: 'invoke share camera timeout' });
          }
        }, 3000);
        this.emit('invoke-share-camera', {
          body,
          rawBody,
          respond: (resObj) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(resObj || { isPhoneConnected: 1, msg: '' });
          },
        });
      });
      reply({ code: RES_CODE.SUCCESS, data });
      return;
    }

    if (pathname === '/updateShareCameraUsers') {
      this.emit('update-share-camera-users', { body, rawBody });
      reply({ code: RES_CODE.SUCCESS, data: 'ok' });
      return;
    }

    if (
      [
        '/RH2RF_PUSH_GATT_CLIENT_LIST',
        '/bleQueryAll',
        '/networkQueryAll',
        '/queryAll',
        '/SSDPQueryAll',
        '/mtpDevicesUpdate',
      ].includes(pathname)
    ) {
      if (pathname === '/RH2RF_PUSH_GATT_CLIENT_LIST' && Array.isArray(body) && body.length > 0) {
        this._log('info', `收到 vivoesService 推送设备列表: ${body.length} 台`);
      }
      this.emit('pushed-devices', { route: pathname, payload: body });
      reply({ code: RES_CODE.SUCCESS, data: 'ok' });
      return;
    }

    reply({ code: RES_CODE.SUCCESS, data: 'ok' });
  }

  /**
   * Bind 127.0.0.1:<port> (9199 by default). Resolves cleanly even on EADDRINUSE so UI can display status.
   */
  start() {
    return new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        this._handleRequest(req, res).catch((err) => {
          this._log('error', `处理 ${req.url} 异常: ${err.message}`);
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ code: RES_CODE.FAILED, data: err.message }));
          }
        });
      });

      this.server = srv;

      srv.on('upgrade', (req, socket, head) => {
        if (!isAllowedLocalCallbackRequest(req)) {
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
          socket.destroy();
          return;
        }
        const wsKey = req.headers['sec-websocket-key'];
        if (!wsKey) {
          socket.destroy();
          return;
        }
        let urlObj;
        try {
          urlObj = new URL(req.url || '/', 'http://127.0.0.1');
        } catch (_) {
          urlObj = new URL('/', 'http://127.0.0.1');
        }
        const pathname = urlObj.pathname || '/';
        const query = Object.fromEntries(urlObj.searchParams.entries());
        const hashId = query.hashId || '';

        // Intentionally reject vivoControl /remoteControl WS IPC so closing vivo-connect
        // never triggers vivocontrol's connected->disconnected->TASKLIST(pcsuite.exe)->hideMainWindow check.
        if (pathname.toLowerCase() === '/remotecontrol' || String(hashId).toLowerCase() === 'remotecontrol') {
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
          socket.destroy();
          return;
        }

        const accept = crypto
          .createHash('sha1')
          .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
          .digest('base64');
        const protoHeader = req.headers['sec-websocket-protocol'];
        const lines = [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
        ];
        if (protoHeader) {
          lines.push(`Sec-WebSocket-Protocol: ${String(protoHeader).split(',')[0].trim()}`);
        }
        lines.push('', '');
        socket.write(lines.join('\r\n'));
        this._wsSockets.add(socket);

        const peer = new CallbackWsPeer(socket, {
          url: req.url || '/',
          pathname,
          query,
          hashId,
          head,
        });
        this._wsPeers.add(peer);
        this._log('info', `WS IPC 已连接: ${req.url || '/'}`);
        peer.on('message', (msg) => {
          if (typeof msg === 'string' && msg.startsWith('forward:')) {
            this._routeForwardMessage(peer, msg);
          }
        });
        const cleanup = () => {
          this._wsSockets.delete(socket);
          this._wsPeers.delete(peer);
          this._scheduleServiceListBroadcast();
        };
        socket.once('close', cleanup);
        socket.once('error', cleanup);
        this.emit('ws-connect', peer);
        this._scheduleServiceListBroadcast();
      });

      srv.once('error', (err) => {
        this.listening = false;
        if (err.code === 'EADDRINUSE') {
          this.bindError = `端口 ${this.port} 已被占用（可能官方 vivo 办公套件仍在后台运行，请先彻底退出托盘进程后重启本程序）`;
        } else {
          this.bindError = `端口 ${this.port} 监听失败: ${err.message}`;
        }
        this._log('warn', this.bindError);
        resolve(this.getStatus());
      });

      srv.listen(this.port, '127.0.0.1', () => {
        this.port = srv.address().port;
        this.listening = true;
        this.bindError = '';
        this._log('info', `本地回调服务已就绪: http://127.0.0.1:${this.port}`);
        resolve(this.getStatus());
      });
    });
  }

  stop() {
    return new Promise((resolve) => {
      this.listening = false;
      if (this._serviceListTimer) {
        clearImmediate(this._serviceListTimer);
        this._serviceListTimer = null;
      }
      for (const peer of this._wsPeers) {
        try {
          peer.close(1000);
        } catch (_) {
          // ignore
        }
      }
      this._wsPeers.clear();
      const openSockets = Array.from(this._wsSockets).filter((sock) => sock && !sock.destroyed);
      const finishStop = () => {
        for (const sock of this._wsSockets) {
          if (sock && !sock.destroyed) sock.destroy();
        }
        this._wsSockets.clear();
        if (!this.server) {
          resolve();
          return;
        }
        if (typeof this.server.closeAllConnections === 'function') {
          this.server.closeAllConnections();
        }
        this.server.close(() => {
          this.server = null;
          resolve();
        });
      };
      if (openSockets.length === 0) {
        finishStop();
        return;
      }
      let remaining = openSockets.length;
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        finishStop();
      }, 80);
      if (typeof timer.unref === 'function') timer.unref();
      const onClose = () => {
        if (done) return;
        remaining -= 1;
        if (remaining <= 0) {
          done = true;
          clearTimeout(timer);
          finishStop();
        }
      };
      for (const sock of openSockets) {
        if (sock.destroyed) {
          onClose();
        } else {
          sock.once('close', onClose);
        }
      }
    });
  }
}

module.exports = { PcsuiteCallbackServer, CallbackWsPeer, RES_CODE };
