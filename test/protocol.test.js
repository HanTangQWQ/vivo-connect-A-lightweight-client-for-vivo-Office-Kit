'use strict';

const assert = require('assert');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { AdbManager } = require('../src/adb-manager');
const { parseSsdpPacket, getActiveLanInterfaces } = require('../src/ssdp-scanner');
const { VivoEsBridge, encodeEsFrame, decodeEsFrame, decodeStepTrace, isCloudEventUuid, ES_ERROR_MAP } = require('../src/vivoes-bridge');
const { PcsuiteCallbackServer } = require('../src/callback-server');
const { VivoConnector, resolveOfficialPcDeviceId, generateToken } = require('../src/vivo-connector');
const { VivoAccountManager } = require('../src/vivo-account');
const { QrConnectManager, rsaEncryptPid, maskHostName, parseCandidateIps } = require('../src/qr-connect');
const { VivoEsServiceManager } = require('../src/service-manager');
const { ScreenMirrorManager } = require('../src/screen-mirror');
const {
  WebMirrorManager,
  extractAnnexBPayload,
  extractH264Nalus,
  buildAvcCodecString,
  buildWsServerFrame,
  parseWsClientFrames,
} = require('../src/web-mirror');
const { ExtScreenManager } = require('../src/ext-screen');
const {
  FileManagerClient,
  createSingleFileTar,
  extractTarResponseStream,
  resolvePcReceiveDir,
  normalizeFileItems,
  normalizeListPath,
  resolvePhysicalDir,
} = require('../src/file-manager');
const { AnnexBStreamSplitter, computeAlignedSize, parseAdbDisplaySize, AdbMirrorSession, isDisplayPowerOffSupportedOutput } = require('../src/adb-mirror');
const {
  encodeScrcpyKeycode,
  encodeScrcpyText,
  encodeScrcpyTouch,
  encodeScrcpyScroll,
  encodeScrcpySetDisplayPower,
  ScrcpyVideoParser,
  ScrcpyMirrorSession,
} = require('../src/scrcpy-mirror');
const { ClipboardSyncManager, parseIncomingClipboardPayload } = require('../src/clipboard-sync');
const { DeviceRegistry } = require('../src/device-registry');
const { VivoNotesManager, NoteMaodunCipher, extractNotePlainText } = require('../src/vivo-notes');
const { VivoCalendarManager, buildCalendarContentHash } = require('../src/vivo-calendar');
const { VivoRecorderManager, classifyRecordCategory } = require('../src/vivo-recorder');
const { SimpleWebSocket } = require('../src/ws-client');
const { createAppServer, listenWithRetry } = require('../src/server');

function sendWsTextFrame(socket, text) {
  const payload = Buffer.from(text, 'utf8');
  const header = payload.length < 126
    ? Buffer.from([0x81, payload.length])
    : Buffer.from([0x81, 126, (payload.length >> 8) & 0xff, payload.length & 0xff]);
  socket.write(Buffer.concat([header, payload]));
}

function decodeMaskedClientFrame(buf) {
  if (buf.length < 6) return null;
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    len = buf.readUInt16BE(2);
    offset = 4;
  }
  const mask = masked ? buf.subarray(offset, offset + 4) : null;
  if (masked) offset += 4;
  if (buf.length < offset + len) return null;
  const data = Buffer.from(buf.subarray(offset, offset + len));
  if (mask) {
    for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
  }
  return { opcode, text: data.toString('utf8'), totalBytes: offset + len };
}

async function testMockPhoneHandshakeAndFallback() {
  let receivedSubprotocol = '';
  let receivedHeartbeat = null;
  let wsSocket = null;

  const mockPhone = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const body = bodyStr ? JSON.parse(bodyStr) : {};
      res.writeHead(200, { 'Content-Type': 'application/json' });

      if (req.url === '/version') {
        assert.ok(req.headers.newtoken, '/version should include newToken header');
        res.end(JSON.stringify({
          code: '0000',
          data: { pcSuiteVersionCode: 70007, connBaseVersionCode: 2100, enpVer: 1 },
        }));
        return;
      }

      if (req.url === '/base-info') {
        assert.strictEqual(req.headers['x-es-http-version'], '1');
        assert.ok(body.pcDeviceId, '/base-info should include pcDeviceId');
        res.end(JSON.stringify({
          code: '0000',
          data: {
            mobileDeviceName: 'vivo X200 Pro (Mock)',
            mobileBrand: 'vivo',
            androidVersion: '15',
            widthPixels: 1260,
            heightPixels: 2800,
            availableByte: 120 * 1024 * 1024 * 1024,
            totalByte: 256 * 1024 * 1024 * 1024,
            phoneBleId: 'AABBCCDDEEFF',
            netWorkFrequency: 5180,
            p2Pfrequency: 5745,
          },
        }));
        return;
      }

      if (req.url === '/test') {
        res.end(JSON.stringify({ code: '0000', msg: 'pong' }));
        return;
      }

      res.end(JSON.stringify({ code: '0000' }));
    });
  });

  mockPhone.on('upgrade', (req, socket) => {
    assert.strictEqual(req.url, '/ws/heart-beat');
    receivedSubprotocol = req.headers['sec-websocket-protocol'] || '';
    const key = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');

    const selectedProto = receivedSubprotocol.split(',')[0].trim();
    const headers = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      `Sec-WebSocket-Protocol: ${selectedProto}`,
      '',
      '',
    ].join('\r\n');

    socket.write(headers);
    wsSocket = socket;

    let rx = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      while (true) {
        const frame = decodeMaskedClientFrame(rx);
        if (!frame) break;
        rx = rx.subarray(frame.totalBytes);
        if (frame.opcode === 0x1) {
          if (frame.text.includes('"state":"normal"') && !receivedHeartbeat) {
            receivedHeartbeat = frame.text;
          }
          try {
            const parsed = JSON.parse(frame.text);
            sendWsTextFrame(socket, JSON.stringify({ echo: parsed }));
          } catch (_) {
            sendWsTextFrame(socket, JSON.stringify({ raw: frame.text }));
          }
        }
      }
    });
  });

  await new Promise((r) => mockPhone.listen(0, '127.0.0.1', r));
  const port = mockPhone.address().port;

  const connector = new VivoConnector();
  const wsMessages = [];
  connector.on('ws-message', (m) => wsMessages.push(m));

  try {
    const token = generateToken('127.0.0.1');
    const snap = await connector.connect({
      mode: 'lan',
      ip: '127.0.0.1',
      port,
      token,
      preferredScheme: 'auto',
    });

    assert.strictEqual(snap.status, 'connected');
    assert.strictEqual(snap.scheme, 'http', 'auto should fall back from https to http on plain HTTP server');
    assert.strictEqual(snap.wsScheme, 'ws', 'auto should fall back from wss to ws');
    assert.strictEqual(snap.deviceInfo.mobileDeviceName, 'vivo X200 Pro (Mock)');
    assert.ok(receivedSubprotocol.includes('v1.hc.vivo.com.cn'));
    assert.ok(receivedSubprotocol.includes(token));

    await new Promise((r) => setTimeout(r, 120));
    assert.strictEqual(receivedHeartbeat, JSON.stringify({ state: 'normal' }));
    assert.ok(wsMessages.some((m) => m.includes('"state":"normal"')));

    const probeRes = await connector.probeEndpoint('/test', 'POST', {});
    assert.strictEqual(probeRes.data.msg, 'pong');

    connector.sendWsMessage(JSON.stringify({ ping: 'hello' }));
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(wsMessages.some((m) => m.includes('"ping":"hello"')));

    await connector.disconnect();
    assert.strictEqual(connector.status, 'disconnected');
  } finally {
    if (wsSocket && !wsSocket.destroyed) wsSocket.destroy();
    if (typeof mockPhone.closeAllConnections === 'function') mockPhone.closeAllConnections();
    await new Promise((r) => mockPhone.close(r));
  }
}

function testSsdpParser() {
  const sampleNotify = [
    'NOTIFY * HTTP/1.1',
    'Host:239.255.255.250:2200',
    'Cache-Control:3600',
    'Location:"http:www.vivo.com"',
    'NT:vivo_connect',
    'NTS:"ssdp:alive"',
    'USN:00000837-0000-1000-8000-00805F9B34FB',
    'deviceId:DEV123456',
    'compatGsonStr:{"deviceId":"DEV123456","deviceName":"vivo Pad3 Pro","deviceType":2}',
    '',
  ].join('\r\n');

  const parsed = parseSsdpPacket(sampleNotify, { address: '192.168.1.88', port: 2200 });
  assert.ok(parsed);
  assert.strictEqual(parsed.ip, '192.168.1.88');
  assert.strictEqual(parsed.port, 10380);
  assert.strictEqual(parsed.deviceId, 'DEV123456');
  assert.strictEqual(parsed.deviceName, 'vivo Pad3 Pro');
  assert.strictEqual(parsed.deviceType, 'pad');

  const selfProbe = 'M-SEARCH * HTTP/1.1\r\nST:vivo_connect\r\n\r\n';
  assert.strictEqual(parseSsdpPacket(selfProbe, { address: '127.0.0.1', port: 2200 }), null);
}

async function testAdbManager() {
  const adb = new AdbManager();
  const expected = path.resolve(__dirname, '..', '..', 'pcsuite', 'adb_41', 'adb.exe');
  assert.strictEqual(path.normalize(adb.adbPath), path.normalize(expected));
  const devices = await adb.listDevices();
  assert.ok(Array.isArray(devices));
}

async function testServerEndpoints() {
  const { server, connector } = createAppServer({ callbackPort: 0 });
  const port = await listenWithRetry(server, 18480);
  try {
    const htmlRes = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/`, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ statusCode: res.statusCode, body }));
      }).on('error', reject);
    });
    assert.strictEqual(htmlRes.statusCode, 200);
    assert.ok(htmlRes.body.includes('vivo 轻连'));

    const statusRes = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/api/status`, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(body) }));
      }).on('error', reject);
    });
    assert.strictEqual(statusRes.statusCode, 200);
    assert.strictEqual(statusRes.data.ok, true);
    assert.strictEqual(statusRes.data.connection.status, 'disconnected');
  } finally {
    await connector.disconnect(true);
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}

async function testVivoEsBridgeAndWakeConnect() {
  const ifaces = getActiveLanInterfaces({
    WLAN: [{ family: 'IPv4', internal: false, address: '10.23.101.143' }],
    Meta: [{ family: 'IPv4', internal: false, address: '198.18.0.1' }],
    Link: [{ family: 'IPv4', internal: false, address: '169.254.1.2' }],
  });
  assert.strictEqual(ifaces[0].address, '10.23.101.143');
  assert.strictEqual(ifaces[1].isTun, true);
  assert.strictEqual(ifaces[2].isLinkLocal, true);

  let phonePort = 0;
  let capturedWakeToken = '';
  let capturedPhoneToken = '';
  let stopSsdpCount = 0;
  let connectSsdpAttempts = 0;

  const mockPhone = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/version') {
        capturedPhoneToken = req.headers.newtoken || '';
        res.end(JSON.stringify({ code: '0000', data: { pcSuiteVersionCode: 70007 } }));
        return;
      }
      if (req.url === '/base-info') {
        res.end(JSON.stringify({
          code: '0000',
          data: { mobileDeviceName: 'vivo X200 Ultra (WakeMock)', androidVersion: '15' },
        }));
        return;
      }
      res.end(JSON.stringify({ code: '0000' }));
    });
  });

  let wsSocket = null;
  mockPhone.on('upgrade', (req, socket) => {
    wsSocket = socket;
    const key = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    const selectedProto = (req.headers['sec-websocket-protocol'] || '').split(',')[0].trim();
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      `Sec-WebSocket-Protocol: ${selectedProto}`,
      '',
      '',
    ].join('\r\n'));
  });

  const mockEs = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const parsed = decodeEsFrame(raw);
      let resp = { error: 0 };
      if (parsed.event === 'queryAdapter') {
        resp = { error: 0, data: { wlan: true, wlan_enable: true, ble: true, ble_enable: true } };
      } else if (parsed.event === 'SSDPQueryAll') {
        resp = {
          error: 0,
          data: [{ deviceId: 'DEV_WAKE_1', deviceName: 'vivo X200 Ultra', deviceType: 'mobile' }],
        };
      } else if (parsed.event === 'stopSSDPScan') {
        stopSsdpCount += 1;
      } else if (parsed.event === 'connectSSDP') {
        connectSsdpAttempts += 1;
        capturedWakeToken = parsed.args[1];
        if (connectSsdpAttempts === 1) {
          resp = { error: -1, error_message: '[Api.cpp: 149]: address_ DEV_WAKE_1 findSSDPDevice error not find' };
        } else {
          resp = { error: 0, data: '127.0.0.1' };
        }
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(encodeEsFrame(resp));
    });
  });

  await new Promise((r) => mockPhone.listen(0, '127.0.0.1', r));
  phonePort = mockPhone.address().port;
  await new Promise((r) => mockEs.listen(0, '127.0.0.1', r));
  const esPort = mockEs.address().port;

  const bridge = new VivoEsBridge(`http://127.0.0.1:${esPort}/`);
  const connector = new VivoConnector();
  // Override connectSsdp port to point to mockPhone port (real devices use 10380)
  const origConnect = bridge.connectSsdp.bind(bridge);
  bridge.connectSsdp = async (deviceId, token) => origConnect(deviceId, token);

  try {
    const devices = await bridge.scanSsdp(800);
    assert.strictEqual(devices.length, 1);
    assert.strictEqual(devices[0].deviceId, 'DEV_WAKE_1');
    assert.strictEqual(stopSsdpCount, 0, 'scanSsdp should not call stopSSDPScan and wipe cache');

    // Patch connector.port assignment after prepare by calling connect directly with mockPhone port
    // and verifying es-ssdp wake path via bridge.connectSsdp + token consistency + not-find auto-retry
    const wake = await bridge.connectSsdp('DEV_WAKE_1', 'test_tok_123');
    assert.strictEqual(wake.ip, '127.0.0.1');
    assert.strictEqual(connectSsdpAttempts, 2, 'connectSsdp should auto-refresh SSDP and retry once on cache miss');
    assert.strictEqual(capturedWakeToken, 'test_tok_123');

    const snap = await connector.connect({
      mode: 'lan',
      ip: wake.ip,
      port: phonePort,
      token: 'test_tok_123',
      preferredScheme: 'auto',
    });
    assert.strictEqual(snap.status, 'connected');
    assert.strictEqual(capturedPhoneToken, 'test_tok_123');
    await connector.disconnect();
  } finally {
    if (wsSocket && !wsSocket.destroyed) wsSocket.destroy();
    if (typeof mockPhone.closeAllConnections === 'function') mockPhone.closeAllConnections();
    if (typeof mockEs.closeAllConnections === 'function') mockEs.closeAllConnections();
    await new Promise((r) => mockPhone.close(r));
    await new Promise((r) => mockEs.close(r));
  }
}

async function testCallbackServerPassiveConnect() {
  const connector = new VivoConnector();
  const cbServer = new PcsuiteCallbackServer({ port: 0, connector });
  const status = await cbServer.start();
  assert.strictEqual(status.listening, true);

  let wsSocket = null;
  let receivedPhoneToken = '';
  const mockPhone = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/version') {
        receivedPhoneToken = req.headers.newtoken || '';
        res.end(JSON.stringify({ code: '0000', data: { pcSuiteVersionCode: 70007 } }));
        return;
      }
      if (req.url === '/base-info') {
        res.end(JSON.stringify({
          code: '0000',
          data: { mobileDeviceName: 'vivo S20 Pro (PassiveMock)', androidVersion: '15' },
        }));
        return;
      }
      res.end(JSON.stringify({ code: '0000' }));
    });
  });

  mockPhone.on('upgrade', (req, socket) => {
    wsSocket = socket;
    const key = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    const selectedProto = (req.headers['sec-websocket-protocol'] || '').split(',')[0].trim();
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      `Sec-WebSocket-Protocol: ${selectedProto}`,
      '',
      '',
    ].join('\r\n'));
  });

  await new Promise((r) => mockPhone.listen(0, '127.0.0.1', r));
  const phonePort = mockPhone.address().port;

  try {
    const checkStatus = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${cbServer.port}/checkServerStatus?deviceType=phone`, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => resolve(JSON.parse(raw)));
      }).on('error', reject);
    });
    assert.strictEqual(checkStatus.code, '000000');
    assert.strictEqual(checkStatus.connectStatus, 0);

    const incomingPromise = new Promise((resolve) => cbServer.once('incoming-connect', resolve));
    const recvResp = await new Promise((resolve, reject) => {
      const payload = JSON.stringify({
        phoneIp: '127.0.0.1',
        port: phonePort,
        deviceName: 'vivo S20 Pro',
        deviceType: 'phone',
      });
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: cbServer.port,
          path: '/receiveIPToConnect',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve(JSON.parse(raw)));
        }
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });

    assert.strictEqual(recvResp.code, '000000');
    assert.strictEqual(recvResp.data.connectRes, 3);
    assert.ok(recvResp.data.token);

    const incoming = await incomingPromise;
    assert.strictEqual(incoming.token, recvResp.data.token);

    const snap = await connector.connect({
      mode: 'passive',
      ip: incoming.ip,
      port: incoming.port,
      token: incoming.token,
      preferredScheme: 'auto',
    });
    assert.strictEqual(snap.status, 'connected');
    assert.strictEqual(receivedPhoneToken, recvResp.data.token);
    await connector.disconnect();
  } finally {
    if (wsSocket && !wsSocket.destroyed) wsSocket.destroy();
    if (typeof mockPhone.closeAllConnections === 'function') mockPhone.closeAllConnections();
    await new Promise((r) => mockPhone.close(r));
    await cbServer.stop();
  }
}

async function testPreconnectAndConnectDeviceCallback() {
  const trace = decodeStepTrace('_PFD:0_BCW:-21');
  assert.ok(trace.includes('移动热点'));
  assert.ok(ES_ERROR_MAP['-10034'].includes('移动热点'));

  let wsSocket = null;
  let capturedPreconnectDevice = '';
  let capturedPreconnectToken = '';
  let capturedPhoneToken = '';
  let capturedBaseInfo = null;
  let capturedEventReport = null;
  const capturedPingCmds = [];

  const mockPhone = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const body = bodyStr ? JSON.parse(bodyStr) : {};
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/version') {
        capturedPhoneToken = req.headers.newtoken || '';
        res.end(JSON.stringify({ code: '0000', data: { pcSuiteVersionCode: 70007 } }));
        return;
      }
      if (req.url === '/base-info') {
        capturedBaseInfo = body;
        res.end(JSON.stringify({
          code: '0000',
          data: { mobileDeviceName: 'vivo PreConnect Mock', androidVersion: '15' },
        }));
        return;
      }
      res.end(JSON.stringify({ code: '0000' }));
    });
  });

  mockPhone.on('upgrade', (req, socket) => {
    wsSocket = socket;
    const key = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    const selectedProto = (req.headers['sec-websocket-protocol'] || '').split(',')[0].trim();
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      `Sec-WebSocket-Protocol: ${selectedProto}`,
      '',
      '',
    ].join('\r\n'));
  });

  const mockEs = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const parsed = decodeEsFrame(raw);
      if (parsed.cmd === 'connectCenterEventReport') {
        capturedEventReport = parsed;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 0 }));
        return;
      }
      let resp = { error: 0 };
      if (parsed.event === 'queryAdapter') {
        resp = {
          error: 0,
          data: { wlan: true, wlan_enable: true, ble: true, ble_enable: true, pc_device_id: 'dc:56:7b:8a:31:2a' },
        };
      } else if (parsed.event === 'preconnect_startScan') {
        resp = {
          error: 0,
          data: [{
            id: '31636231',
            deviceName: 'vivo X200',
            deviceType: 'mobile',
            connectType: 'BLE',
            isConnected: true,
            openId: 'c576208c6e0c5495',
            account: '134****006',
          }],
        };
      } else if (parsed.event === 'preconnect_connect') {
        capturedPreconnectDevice = parsed.args[0];
        capturedPreconnectToken = parsed.args[4];
        resp = { error: 0, data: '127.0.0.1' };
      } else if (parsed.event === 'startPingCmd' || parsed.event === 'stopPingCmd') {
        capturedPingCmds.push({ event: parsed.event, ip: parsed.args[0] });
        resp = { error: 0 };
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(encodeEsFrame(resp));
    });
  });

  await new Promise((r) => mockPhone.listen(0, '127.0.0.1', r));
  const phonePort = mockPhone.address().port;
  await new Promise((r) => mockEs.listen(0, '127.0.0.1', r));
  const esPort = mockEs.address().port;

  const bridge = new VivoEsBridge(`http://127.0.0.1:${esPort}/`);
  const connector = new VivoConnector();
  const cbServer = new PcsuiteCallbackServer({ port: 0, connector });
  await cbServer.start();

  cbServer.on('connect-device-request', async ({ deviceId, eventId, respond }) => {
    try {
      const devs = await bridge.scanPreconnect();
      const dev = devs.find((d) => d.deviceId === deviceId);
      const wake = await bridge.connectPreconnect({
        deviceId,
        connectType: dev.connectType,
        isConnected: dev.isConnected,
        connectionId: 'conn_1',
        token: 'pre_tok_999',
      });
      await connector.connect({
        mode: 'passive',
        ip: wake.ip,
        port: phonePort,
        token: 'pre_tok_999',
        deviceId,
        openid: dev.raw.openId,
        pcLoginAccount: dev.account,
        eventId,
        vivoesBridge: bridge,
        preferredScheme: 'auto',
      });
      respond({ code: 0, reason: '' });
    } catch (err) {
      respond({ code: 1000, reason: err.message });
    }
  });

  try {
    const resp = await new Promise((resolve, reject) => {
      const payload = JSON.stringify({ deviceId: '31636231', eventId: '1796816548488', requestSource: 'preconnect' });
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: cbServer.port,
          path: '/connectDevice',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve(JSON.parse(raw)));
        }
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });

    assert.strictEqual(resp.code, '000000');
    assert.strictEqual(resp.data.code, 0);
    assert.strictEqual(resp.data.reason, '');
    assert.strictEqual(capturedPreconnectDevice, '31636231');
    assert.strictEqual(capturedPreconnectToken, 'pre_tok_999');
    assert.strictEqual(capturedPhoneToken, 'pre_tok_999');
    assert.strictEqual(capturedBaseInfo.pcBleId, 'dc:56:7b:8a:31:2a');
    assert.strictEqual(capturedBaseInfo.pcDeviceId, resolveOfficialPcDeviceId());
    if (process.platform === 'win32') {
      assert.ok(capturedBaseInfo.pcDeviceId.length > 64, 'Windows pcDeviceId should match official MachineGuid+UUID format');
    }
    assert.strictEqual(capturedBaseInfo.openid, 'c576208c6e0c5495');
    assert.strictEqual(capturedBaseInfo.isLogin, true);
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(capturedEventReport, null, 'numeric preconnect eventId should not trigger cloud event report');
    assert.strictEqual(isCloudEventUuid('1796816548488'), false);
    assert.strictEqual(isCloudEventUuid('11111111-2222-3333-4444-555555555555'), true);
    assert.ok(capturedPingCmds.some((c) => c.event === 'startPingCmd' && c.ip === '127.0.0.1'));

    await bridge.reportConnectCenterEvent('11111111-2222-3333-4444-555555555555', 0, '');
    assert.ok(capturedEventReport && capturedEventReport.cmd === 'connectCenterEventReport');
    assert.strictEqual(capturedEventReport.param.status, 1);
    assert.strictEqual(capturedEventReport.param.retCode, 0);
    await connector.disconnect();
    assert.ok(capturedPingCmds.some((c) => c.event === 'stopPingCmd' && c.ip === '127.0.0.1'));
  } finally {
    if (wsSocket && !wsSocket.destroyed) wsSocket.destroy();
    if (typeof mockPhone.closeAllConnections === 'function') mockPhone.closeAllConnections();
    if (typeof mockEs.closeAllConnections === 'function') mockEs.closeAllConnections();
    await new Promise((r) => mockPhone.close(r));
    await new Promise((r) => mockEs.close(r));
    await cbServer.stop();
  }
}

async function testWsActiveCloseAndControlCenterEndpoints() {
  let wsSocket = null;
  const mockPhone = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/version') {
        res.end(JSON.stringify({ code: '0000', data: { pcSuiteVersionCode: 70010 } }));
        return;
      }
      if (req.url === '/base-info') {
        res.end(JSON.stringify({
          code: '0000',
          data: { mobileDeviceName: 'vivo CloseMock', mobileDeviceId: 'DEV_CLOSE_1', androidVersion: '17' },
        }));
        return;
      }
      res.end(JSON.stringify({ code: '0000' }));
    });
  });

  mockPhone.on('upgrade', (req, socket) => {
    wsSocket = socket;
    const key = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    const selectedProto = (req.headers['sec-websocket-protocol'] || '').split(',')[0].trim();
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      `Sec-WebSocket-Protocol: ${selectedProto}`,
      '',
      '',
    ].join('\r\n'));
  });

  await new Promise((r) => mockPhone.listen(0, '127.0.0.1', r));
  const phonePort = mockPhone.address().port;

  const connector = new VivoConnector();
  const cbServer = new PcsuiteCallbackServer({ port: 0, connector });
  await cbServer.start();

  const getJson = (reqPath) =>
    new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${cbServer.port}${reqPath}`, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => resolve(JSON.parse(raw)));
      }).on('error', reject);
    });

  try {
    await connector.connect({
      mode: 'lan',
      ip: '127.0.0.1',
      port: phonePort,
      deviceId: '31636231',
      preferredScheme: 'http',
    });
    assert.strictEqual(connector.status, 'connected');

    const pcInfo = await getJson('/pcDeviceInfo');
    assert.strictEqual(pcInfo.code, '000000');
    assert.strictEqual(pcInfo.data.deviceId, resolveOfficialPcDeviceId());

    const connList = await getJson('/getConnectedDevices');
    assert.strictEqual(connList.code, '000000');
    assert.strictEqual(connList.data.length, 1);
    assert.strictEqual(connList.data[0].deviceId, '31636231');

    sendWsTextFrame(wsSocket, 'close');
    await new Promise((r) => setTimeout(r, 120));
    assert.strictEqual(connector.status, 'disconnected');

    const afterCloseList = await getJson('/getConnectedDevices');
    assert.strictEqual(afterCloseList.code, '000000');
    assert.strictEqual(afterCloseList.data.length, 0);
  } finally {
    await connector.disconnect(true);
    if (wsSocket && !wsSocket.destroyed) wsSocket.destroy();
    if (typeof mockPhone.closeAllConnections === 'function') mockPhone.closeAllConnections();
    await new Promise((r) => mockPhone.close(r));
    await cbServer.stop();
  }
}

async function testAccountManagerAndAccountChangeRpc() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-acc-test-'));
  const storePath = path.join(tmpDir, 'account.json');
  const accountChanges = [];

  const mockGateway = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url === '/vbusiness/account/getUserInfo') {
      assert.ok((req.headers.cookie || '').includes('vivo_account_cookie_iqoo_openid=oid_123'));
      res.end(JSON.stringify({
        code: 0,
        data: { nickName: '测试用户', phone: '134****006', smallAvatar: 'https://example.com/a.png' },
      }));
      return;
    }
    res.end('{}');
  });

  const mockEs = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const parsed = decodeEsFrame(Buffer.concat(chunks).toString('utf8'));
      if (parsed.event === 'accountChange') {
        accountChanges.push(parsed.args);
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(encodeEsFrame({ error: 0 }));
    });
  });

  await new Promise((r) => mockGateway.listen(0, '127.0.0.1', r));
  await new Promise((r) => mockEs.listen(0, '127.0.0.1', r));

  try {
    const bridge = new VivoEsBridge(`http://127.0.0.1:${mockEs.address().port}/`);
    const mgr = new VivoAccountManager({
      storePath,
      gatewayBaseUrl: `http://127.0.0.1:${mockGateway.address().port}/vbusiness`,
    });

    const loginUrl = mgr.buildLoginUrl('dark');
    assert.ok(loginUrl.includes('passport.vivo.com.cn/#/login'));
    assert.ok(loginUrl.includes('client_id=130'));
    assert.ok(loginUrl.includes(encodeURIComponent('/vbusiness/account/cookie/getHtml')));

    const parsedCb = mgr.parseCookieCallbackValue('oid_123&tok_secret_abc&dev_1&CN&chk_1&coid_1&csrf_1');
    assert.strictEqual(parsedCb.openId, 'oid_123');
    assert.strictEqual(parsedCb.token, 'tok_secret_abc');

    const pub = await mgr.completeLogin('oid_123&tok_secret_abc&dev_1&CN&chk_1&coid_1&csrf_1', {
      vivoesBridge: bridge,
      storageDir: tmpDir,
    });
    assert.strictEqual(pub.loggedIn, true);
    assert.strictEqual(pub.nickName, '测试用户');
    assert.strictEqual(pub.phone, '134****006');
    assert.strictEqual(pub.token, undefined, 'getPublicAccount must not leak token');

    assert.strictEqual(accountChanges.length, 1);
    assert.deepStrictEqual(accountChanges[0], ['oid_123', 'tok_secret_abc', '134****006', tmpDir]);

    // Reload from disk verifies persistence
    const mgrReloaded = new VivoAccountManager({ storePath });
    assert.strictEqual(mgrReloaded.getPublicAccount().loggedIn, true);
    assert.strictEqual(mgrReloaded.getRawAccount().token, 'tok_secret_abc');

    const afterLogout = await mgr.logout({ vivoesBridge: bridge });
    assert.strictEqual(afterLogout.loggedIn, false);
    assert.strictEqual(fs.existsSync(storePath), false);
    assert.strictEqual(accountChanges.length, 2);
    assert.deepStrictEqual(accountChanges[1], ['', '', '', '']);
  } finally {
    if (typeof mockGateway.closeAllConnections === 'function') mockGateway.closeAllConnections();
    if (typeof mockEs.closeAllConnections === 'function') mockEs.closeAllConnections();
    await new Promise((r) => mockGateway.close(r));
    await new Promise((r) => mockEs.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testQrConnectSessionAndLongPoll() {
  const pidEnc = rsaEncryptPid('0d6f7c16330d');
  assert.ok(pidEnc.length > 100 && /^[A-Za-z0-9+/=]+$/.test(pidEnc));
  assert.strictEqual(maskHostName('HanTang-TX6Pro'), 'Han****Pro');
  assert.deepStrictEqual(parseCandidateIps('192.168.6.215, 192.168.49.1,'), ['192.168.6.215', '192.168.49.1']);

  let getPhoneCalls = 0;
  let capturedPidHeader = '';
  const mockGateway = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/vbusiness/scan/sid') {
        capturedPidHeader = req.headers.pid || '';
        res.end(JSON.stringify({ code: 0, msg: 'ok', data: { sid: 'SID_GUEST_001', timeout: 60000 } }));
        return;
      }
      if (req.url === '/vbusiness/scan/getPhone') {
        getPhoneCalls += 1;
        if (getPhoneCalls === 1) {
          res.end(JSON.stringify({ code: 10003, msg: 'waiting' }));
          return;
        }
        res.end(JSON.stringify({
          code: 0,
          msg: 'ok',
          data: JSON.stringify({
            ip: '192.168.6.215,',
            deviceName: 'vivo X300 Pro',
            userName: '',
            deviceType: 1,
            connectionId: 'qr_conn_1',
            bleId: '31636231',
            openId: '',
          }),
        }));
        return;
      }
      res.end('{}');
    });
  });

  await new Promise((r) => mockGateway.listen(0, '127.0.0.1', r));
  const qr = new QrConnectManager({
    baseUrl: `http://127.0.0.1:${mockGateway.address().port}/vbusiness`,
  });

  try {
    const scannedPromise = new Promise((resolve) => qr.once('scanned', resolve));
    const session = await qr.createSession({
      pcDeviceId: 'test_pc_id_1234',
      account: '',
      mac: 'dc567b8a312a',
      token: 'qr_tok_guest',
      hostName: 'HanTang-TX6Pro',
    });

    assert.strictEqual(session.sid, 'SID_GUEST_001');
    assert.strictEqual(session.loggedIn, false);
    assert.ok(session.qrDataUrl.startsWith('data:image/png;base64,'));
    assert.ok(session.qrUrl.includes('s=SID_GUEST_001&f=pc&t=qr_tok_guest&u=&d=Han****Pro'));
    assert.strictEqual(capturedPidHeader.length > 100, true);

    const scanned = await scannedPromise;
    assert.strictEqual(getPhoneCalls, 2);
    assert.strictEqual(scanned.ip, '192.168.6.215');
    assert.strictEqual(scanned.deviceName, 'vivo X300 Pro');
    assert.strictEqual(scanned.token, 'qr_tok_guest');
  } finally {
    qr.cancel();
    if (typeof mockGateway.closeAllConnections === 'function') mockGateway.closeAllConnections();
    await new Promise((r) => mockGateway.close(r));
  }
}

async function testServiceManagerExternalDetection() {
  const mockEs = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const parsed = decodeEsFrame(Buffer.concat(chunks).toString('utf8'));
      const resp = parsed.event === 'queryAdapter'
        ? { error: 0, data: { wlan: true, wlan_enable: true, ble: true, ble_enable: true } }
        : { error: 0 };
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(encodeEsFrame(resp));
    });
  });

  await new Promise((r) => mockEs.listen(0, '127.0.0.1', r));
  try {
    const bridge = new VivoEsBridge(`http://127.0.0.1:${mockEs.address().port}/`);
    const mgr = new VivoEsServiceManager('C:\\non-existent\\vivoesService_x64.exe');
    const result = await mgr.ensureRunning(bridge);
    assert.strictEqual(result.running, true);
    assert.strictEqual(result.mode, 'external');
    assert.strictEqual(mgr.getStatus().mode, 'external');
    mgr.stop();
    // stop() must not mark external service as stopped or fail
    const checkAfterStop = await bridge.queryAdapter();
    assert.strictEqual(checkAfterStop.available, true);
  } finally {
    if (typeof mockEs.closeAllConnections === 'function') mockEs.closeAllConnections();
    await new Promise((r) => mockEs.close(r));
  }
}

async function testFileManagerApisAndTarPack() {
  const flatItems = normalizeFileItems({
    dataList: [
      { fileName: 'DCIM', isDirectory: true, savePath: '/storage/emulated/0/DCIM', fileSize: 0 },
      { fileName: 'abe_power.xml', isDirectory: false, savePath: '/storage/emulated/0/abe_power.xml', fileSize: 431771 },
    ],
    totalCount: 2,
  });
  assert.strictEqual(flatItems.length, 2);
  assert.strictEqual(flatItems[0].fileName, 'DCIM');

  const groupedItems = normalizeFileItems({
    dataList: [
      {
        time: '今天',
        dataList: {
          '相机 | 图片': [{ fileName: 'IMG_001.jpg', isDirectory: false, savePath: '/storage/emulated/0/DCIM/IMG_001.jpg' }],
          '截屏 | 图片': [{ fileName: 'SCR_001.png', isDirectory: false, savePath: '/storage/emulated/0/Pictures/SCR_001.png' }],
        },
      },
    ],
  });
  assert.strictEqual(groupedItems.length, 2);
  assert.strictEqual(groupedItems[0]._group, '相机 | 图片');
  assert.strictEqual(groupedItems[0]._timeGroup, '今天');
  assert.strictEqual(groupedItems[1].fileName, 'SCR_001.png');

  const tarBuf = createSingleFileTar('hello.txt', Buffer.from('vivo-tar-test', 'utf8'));
  assert.strictEqual(tarBuf.length % 512, 0);
  assert.ok(tarBuf.subarray(0, 9).toString('utf8').startsWith('hello.txt'));
  assert.strictEqual(tarBuf.subarray(257, 262).toString('utf8'), 'ustar');
  assert.ok(tarBuf.includes(Buffer.from('vivo-tar-test', 'utf8')));

  assert.strictEqual(normalizeListPath(''), '/');
  assert.strictEqual(normalizeListPath('/'), '/');
  assert.strictEqual(normalizeListPath('/storage/emulated/0'), '/');
  assert.strictEqual(normalizeListPath('/storage/emulated/0/'), '/');
  assert.strictEqual(normalizeListPath('/storage/emulated'), '/');
  assert.strictEqual(normalizeListPath('/storage'), '/');
  assert.strictEqual(normalizeListPath('/storage/emulated/0/DCIM/'), '/storage/emulated/0/DCIM');
  assert.strictEqual(normalizeListPath('/Download/vivo办公套件'), '/storage/emulated/0/Download/vivo办公套件');
  assert.strictEqual(normalizeListPath('/storage/emulated/999/App'), '/storage/emulated/999/App');

  // Verify TAR extraction roundtrip and resolvePcReceiveDir fallback/custom override
  const { Readable } = require('stream');
  const sampleTar = Buffer.concat([
    createSingleFileTar('recv-test.txt', Buffer.from('hello-from-phone', 'utf8')),
    Buffer.alloc(1024, 0),
  ]);
  const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-tar-recv-'));
  try {
    const extRes = await extractTarResponseStream(Readable.from([sampleTar]), { saveDir: extractDir });
    assert.strictEqual(extRes.savedFiles.length, 1);
    assert.strictEqual(fs.readFileSync(extRes.savedFiles[0], 'utf8'), 'hello-from-phone');
    const customResolved = resolvePcReceiveDir(extractDir);
    assert.strictEqual(customResolved.saveDir, extractDir);
    assert.strictEqual(customResolved.source, 'custom');
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true });
  }

  assert.strictEqual(resolvePhysicalDir('/'), '/storage/emulated/0');
  assert.strictEqual(resolvePhysicalDir(''), '/storage/emulated/0');
  assert.strictEqual(resolvePhysicalDir('/storage/emulated/0/Download/'), '/storage/emulated/0/Download');

  const unitCalls = [];
  const unitMockConn = {
    status: 'connected',
    deviceInfo: { innerRoot: '/storage/emulated/0' },
    async probeEndpoint(url, method, body) {
      unitCalls.push({ url, method, body });
      return { data: { dataList: [] } };
    },
  };
  const unitFm = new FileManagerClient();
  const rootList = await unitFm.listFiles(unitMockConn, { path: '/storage/emulated/0' });
  assert.strictEqual(unitCalls[0].body.data, '/');
  assert.strictEqual(rootList.resolvedPath, '/');
  const subList = await unitFm.listFiles(unitMockConn, { path: '/storage/emulated/0/DCIM/' });
  assert.strictEqual(unitCalls[1].body.data, '/storage/emulated/0/DCIM');
  assert.strictEqual(subList.resolvedPath, '/storage/emulated/0/DCIM');
  await unitFm.createDirectory(unitMockConn, '/TestDir');
  assert.strictEqual(unitCalls[2].url, '/pc_file_manager/create_directory?path=%2Fstorage%2Femulated%2F0%2FTestDir');

  let wsSocket = null;
  let capturedChannelBody = null;
  let capturedDropInfo = null;
  let capturedTarUpload = null;

  const mockPhone = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBuf = Buffer.concat(chunks);
      if (req.url === '/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: '0000', data: { pcSuiteVersionCode: 70010 } }));
        return;
      }
      if (req.url === '/base-info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: '0000', data: { mobileDeviceName: 'FM Mock', androidVersion: '17' } }));
        return;
      }
      if (req.url === '/pc_file_manager/channel') {
        capturedChannelBody = JSON.parse(rawBuf.toString('utf8'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: '0000',
          data: { list: [{ fileName: 'DCIM', isDirectory: true, savePath: '/DCIM' }] },
        }));
        return;
      }
      if (req.url.startsWith('/pc_file_manager/drop_files_info')) {
        capturedDropInfo = JSON.parse(rawBuf.toString('utf8'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: '0000', data: {} }));
        return;
      }
      if (req.url.startsWith('/upload/drop_file_to_phone')) {
        capturedTarUpload = rawBuf;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: '0000', data: { dropFileItems: [] } }));
        return;
      }
      if (req.url.startsWith('/download/down_files')) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end('DOWNLOAD_BYTES_OK');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: '0000' }));
    });
  });

  mockPhone.on('upgrade', (req, socket) => {
    wsSocket = socket;
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    const selectedProto = (req.headers['sec-websocket-protocol'] || '').split(',')[0].trim();
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      `Sec-WebSocket-Protocol: ${selectedProto}`,
      '',
      '',
    ].join('\r\n'));
  });

  await new Promise((r) => mockPhone.listen(0, '127.0.0.1', r));
  const connector = new VivoConnector();
  const fm = new FileManagerClient();
  try {
    await connector.connect({ mode: 'lan', ip: '127.0.0.1', port: mockPhone.address().port, preferredScheme: 'http' });
    const listRes = await fm.listFiles(connector, { path: '/' });
    assert.strictEqual(capturedChannelBody.type, 'REQUEST_POSTS_FILELIST');
    assert.strictEqual(listRes.items.length, 1);
    assert.strictEqual(listRes.items[0].fileName, 'DCIM');

    const upRes = await fm.uploadFile(connector, {
      fileName: 'note.txt',
      buffer: Buffer.from('abc123', 'utf8'),
      targetDir: '/',
    });
    assert.strictEqual(upRes.statusCode, 200);
    assert.strictEqual(capturedDropInfo.dropFileItems[0].fileName, 'note.txt');
    assert.strictEqual(capturedDropInfo.dropFileItems[0].savePath, '/storage/emulated/0');
    assert.strictEqual(capturedDropInfo.savePath, '/storage/emulated/0');
    assert.ok(capturedTarUpload.includes(Buffer.from('abc123', 'utf8')));

    // Verify streamDownload
    const dlBuf = await new Promise((resolve) => {
      const chunks = [];
      const mockRes = {
        headersSent: false,
        writeHead() { this.headersSent = true; },
        write(c) { chunks.push(Buffer.from(c)); },
        end(c) { if (c) chunks.push(Buffer.from(c)); resolve(Buffer.concat(chunks)); },
        on() {},
        once() {},
        emit() {},
      };
      fm.streamDownload(connector, '/Download/note.txt', mockRes);
    });
    assert.strictEqual(dlBuf.toString('utf8'), 'DOWNLOAD_BYTES_OK');
    await connector.disconnect(true);
  } finally {
    if (wsSocket && !wsSocket.destroyed) wsSocket.destroy();
    if (typeof mockPhone.closeAllConnections === 'function') mockPhone.closeAllConnections();
    await new Promise((r) => mockPhone.close(r));
  }
}

function testScreenMirrorAndExtScreenArgs() {
  const mirror = new ScreenMirrorManager();
  const ext = new ExtScreenManager();
  const snap = {
    ip: '192.168.6.215',
    port: 10380,
    mode: 'es-ssdp',
    token: 'tok_xyz',
    connectedDeviceId: '31636231',
    deviceInfo: {
      mobileDeviceName: 'vivo X300 Pro',
      mobileDeviceId: 'DEV_ID_1',
      phoneBleId: '1cb13e',
      product: 'PD2502',
      deviceType: 'phone',
      widthPixels: 1260,
      heightPixels: 2800,
      naviState: true,
      isSupportPcMode: false,
    },
  };
  const mArgs = mirror.buildArgs(snap, { authTime: 12345 });
  assert.ok(mArgs.includes('ip:192.168.6.215'));
  assert.ok(mArgs.includes('port:10381'));
  assert.ok(mArgs.includes('naviState:1'));
  assert.ok(mArgs.includes('deviceId:1cb13e'));
  assert.ok(mArgs.includes('deviceType:PD2502'));
  assert.ok(mArgs.includes('token:tok_xyz'));
  assert.ok(mArgs.includes('authTime:12345'));

  const eArgs = ext.buildArgs(snap, { hashId: 'h1', ipcPort: 9199, direction: 90, isClone: false });
  assert.ok(eArgs.includes('--ipcUrl') && eArgs.includes('/extendedScreen?hashId=h1'));
  assert.ok(eArgs.includes('--phoneIp') && eArgs.includes('192.168.6.215'));
  assert.ok(eArgs.includes('--sidebarHor') && eArgs.includes('1'));
  assert.ok(eArgs.includes('--appMobileDeviceId') && eArgs.includes('1cb13e'));
  assert.ok(eArgs.includes('--direction') && eArgs.includes('90'));
  assert.ok(eArgs.includes('--isClone') && eArgs.includes('0'));
}

async function testScreenMirrorAuthorityAndExtScreenServiceLaunch() {
  const mirror = new ScreenMirrorManager();
  const makeMockConnector = (replyText) => {
    const c = new EventEmitter();
    c.status = 'connected';
    c.sendWsMessage = (msg) => {
      if (msg === 'req_authrity') {
        setTimeout(() => c.emit('ws-message', replyText), 10);
      } else if (msg.startsWith('req_start_extscreen:')) {
        setTimeout(() => c.emit('ws-message', 'res_start_extscreen:{"nameValuePairs":{"error_code":0}}'), 10);
      }
    };
    c.getSnapshot = () => ({
      ip: '192.168.6.240',
      port: 10380,
      mode: 'es-ssdp',
      token: 'tok',
      connectedDeviceId: '66386637',
      deviceInfo: { mobileDeviceName: 'iQOO Pad5 Pro', mobileDeviceId: 'PAD_1', deviceType: 'pad' },
    });
    return c;
  };

  // auth === 1 is AUTHORIZED
  const okRes = await mirror._waitForAuthority(makeMockConnector('res_authrity{"auth":1,"source":0,"start_from":"","state":0}'), 1000);
  assert.strictEqual(okRes, true);

  // auth === 0 or 2 must reject
  await assert.rejects(
    () => mirror._waitForAuthority(makeMockConnector('res_authrity{"auth":0}'), 1000),
    /未授权|取消/
  );
  await assert.rejects(
    () => mirror._waitForAuthority(makeMockConnector('res_authrity{"auth":2}'), 1000),
    /授权失败/
  );

  // ExtScreenManager uses vivoesBridge.startExtendedScreen when available
  const tmpExe = path.join(os.tmpdir(), `mock-ext-${Date.now()}.exe`);
  fs.writeFileSync(tmpExe, '');
  let startedCmd = '';
  let stoppedHash = '';
  const mockBridge = {
    async startExtendedScreen(cmdLine) {
      startedCmd = cmdLine;
      return { error: 0 };
    },
    async stopExtendedScreen(hashId) {
      stoppedHash = hashId;
    },
  };
  try {
    const ext = new ExtScreenManager(tmpExe);
    const padConn = makeMockConnector('');
    const st = await ext.start(padConn, { direction: 90, isClone: false, ipcPort: 9199, vivoesBridge: mockBridge });
    assert.strictEqual(st.running, true);
    assert.ok(startedCmd.includes(`"${tmpExe}"`) && startedCmd.includes('--phoneIp 192.168.6.240'));
    ext.stop();
    assert.strictEqual(ext.getStatus().running, false);
    assert.ok(stoppedHash.length > 0);
  } finally {
    fs.rmSync(tmpExe, { force: true });
  }
}

async function testCallbackServerWsUpgrade() {
  const connector = new VivoConnector();
  const cbServer = new PcsuiteCallbackServer({ port: 0, connector });
  await cbServer.start();
  let ws = null;
  try {
    ws = new SimpleWebSocket(`ws://127.0.0.1:${cbServer.port}/extendedScreen?hashId=test`, ['ipc']);
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    assert.strictEqual(ws.readyState, 1);
  } finally {
    if (ws) ws.close();
    await cbServer.stop();
  }
}

async function testDualDeviceConcurrentMirrorAndExtScreen() {
  // 1. ScreenMirrorManager distinct args & slots for phone vs pad
  const mirror = new ScreenMirrorManager();
  const phoneArgs = mirror.buildArgs({
    ip: '192.168.137.247',
    deviceInfo: { deviceType: 'phone', product: 'PD2502', phoneBleId: '1cb13e', naviState: true },
  });
  const padArgs = mirror.buildArgs({
    ip: '192.168.6.240',
    deviceInfo: { deviceType: 'pad', product: 'DPD2438', phoneBleId: 'f8f744', naviState: true },
  });
  assert.ok(phoneArgs.includes('moudleName:vivoScreen') && phoneArgs.includes('rect:100,100,1240,840'));
  assert.ok(padArgs.includes('moudleName:vivoScreen') && padArgs.includes('rect:180,140,1240,840'));

  // 2. ExtScreenManager independent phone + pad sessions via mock vivoesBridge
  const tmpExe = path.join(os.tmpdir(), `mock-dual-ext-${Date.now()}.exe`);
  fs.writeFileSync(tmpExe, '');
  const startedHashes = [];
  const stoppedHashes = [];
  const mockBridge = {
    async startExtendedScreen(cmdLine) {
      const m = cmdLine.match(/hashId=([^\s]+)/);
      startedHashes.push(m ? m[1] : '');
      return { error: 0 };
    },
    async stopExtendedScreen(hashId) {
      stoppedHashes.push(hashId);
    },
  };
  const makeFakeConn = (slot, ip) => {
    const c = new EventEmitter();
    c.status = 'connected';
    c.sendWsMessage = (msg) => {
      if (msg.startsWith('req_start_extscreen:')) {
        setTimeout(() => c.emit('ws-message', 'res_start_extscreen:{"nameValuePairs":{"error_code":0}}'), 10);
      }
    };
    c.getSnapshot = () => ({
      ip,
      port: 10380,
      mode: 'es-ssdp',
      token: 't',
      deviceType: slot,
      deviceInfo: { deviceType: slot, mobileDeviceName: slot, phoneBleId: slot },
    });
    return c;
  };
  try {
    const ext = new ExtScreenManager(tmpExe);
    await ext.start(makeFakeConn('phone', '192.168.137.247'), { slot: 'phone', vivoesBridge: mockBridge });
    assert.strictEqual(ext.getStatus().slots.phone.running, true);
    // Starting pad auto-stops phone due to SWD\vvd\vvd single virtual display driver limit
    await ext.start(makeFakeConn('pad', '192.168.6.240'), { slot: 'pad', vivoesBridge: mockBridge });
    const st = ext.getStatus();
    assert.strictEqual(st.slots.phone.running, false);
    assert.strictEqual(st.slots.pad.running, true);
    assert.deepStrictEqual(startedHashes, ['extendedScreen_phone', 'extendedScreen']);
    assert.ok(stoppedHashes.includes('extendedScreen_phone'));
    ext.stop('all');
    assert.strictEqual(ext.getStatus().running, false);
    assert.ok(stoppedHashes.includes('extendedScreen'));
  } finally {
    fs.rmSync(tmpExe, { force: true });
  }

  // 3. createAppServer dual-device concurrent connection + PcsuiteCallbackServer isolation
  const startMockDevice = (name, deviceType) => {
    const sockets = [];
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/version') return res.end(JSON.stringify({ code: '0000', data: { pcSuiteVersionCode: 70010 } }));
      if (req.url === '/base-info') {
        return res.end(JSON.stringify({
          code: '0000',
          data: { mobileDeviceName: name, deviceType, product: deviceType === 'pad' ? 'DPD2438' : 'PD2502' },
        }));
      }
      res.end(JSON.stringify({ code: '0000' }));
    });
    srv.on('upgrade', (req, socket) => {
      sockets.push(socket);
      const accept = crypto
        .createHash('sha1')
        .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      const proto = (req.headers['sec-websocket-protocol'] || '').split(',')[0].trim();
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${proto}\r\n\r\n`);
    });
    return { srv, sockets };
  };

  const mockPhone = startMockDevice('Mock X300', 'phone');
  const mockPad = startMockDevice('Mock Pad5', 'pad');
  await new Promise((r) => mockPhone.srv.listen(0, '127.0.0.1', r));
  await new Promise((r) => mockPad.srv.listen(0, '127.0.0.1', r));

  const app = createAppServer({ callbackPort: 0 });
  await app.callbackServer.start();
  const appPort = await listenWithRetry(app.server, 0);

  const postJson = (p, body) =>
    new Promise((resolve, reject) => {
      const data = JSON.stringify(body);
      const req = http.request(
        { hostname: '127.0.0.1', port: appPort, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve(JSON.parse(raw)));
        }
      );
      req.on('error', reject);
      req.end(data);
    });
  const getJson = (port, p) =>
    new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}${p}`, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => resolve(JSON.parse(raw)));
      }).on('error', reject);
    });

  try {
    const rPhone = await postJson('/api/lan/connect', { ip: '127.0.0.1', port: mockPhone.srv.address().port, deviceType: 'phone', scheme: 'http' });
    assert.strictEqual(rPhone.slot, 'phone');
    assert.strictEqual(rPhone.connection.status, 'connected');

    // Before pad connects, /isConnectBusy?deviceType=pad must NOT be blocked by phone!
    const padBusy = await getJson(app.callbackServer.port, '/isConnectBusy?deviceType=pad');
    assert.strictEqual(padBusy.data.isConnectBusy, false);

    const rPad = await postJson('/api/lan/connect', { ip: '127.0.0.1', port: mockPad.srv.address().port, deviceType: 'pad', scheme: 'http' });
    assert.strictEqual(rPad.slot, 'pad');
    assert.strictEqual(rPad.connection.status, 'connected');

    const status = await getJson(appPort, '/api/status');
    assert.strictEqual(status.connections.phone.status, 'connected');
    assert.strictEqual(status.connections.pad.status, 'connected');

    const connectedList = await getJson(app.callbackServer.port, '/getConnectedDevices');
    assert.strictEqual(connectedList.data.length, 2);
  } finally {
    await app.connectors.phone.disconnect(true);
    await app.connectors.pad.disconnect(true);
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    for (const s of [...mockPhone.sockets, ...mockPad.sockets]) if (!s.destroyed) s.destroy();
    if (typeof mockPhone.srv.closeAllConnections === 'function') mockPhone.srv.closeAllConnections();
    if (typeof mockPad.srv.closeAllConnections === 'function') mockPad.srv.closeAllConnections();
    await new Promise((r) => mockPhone.srv.close(r));
    await new Promise((r) => mockPad.srv.close(r));
  }
}

async function testWebMirrorProtocolAndDualStreamProxy() {
  const sps = Buffer.from([0x67, 0x64, 0x00, 0x2a, 0xac]);
  const pps = Buffer.from([0x68, 0xee, 0x3c, 0x80]);
  const idr = Buffer.from([0x65, 0x88, 0x84, 0x21]);
  const sc = Buffer.from([0x00, 0x00, 0x00, 0x01]);
  const rawWithFramePrefix = Buffer.concat([
    Buffer.from('FRAME:', 'latin1'),
    Buffer.alloc(8, 0x11),
    sc,
    sps,
    sc,
    pps,
    sc,
    idr,
  ]);
  const annexB = extractAnnexBPayload(rawWithFramePrefix);
  assert.ok(annexB && annexB.subarray(0, 4).equals(sc));
  const parsedNalus = extractH264Nalus(annexB);
  assert.strictEqual(parsedNalus.hasIdr, true);
  assert.ok(parsedNalus.sps && parsedNalus.sps.equals(sps));
  assert.ok(parsedNalus.pps && parsedNalus.pps.equals(pps));
  assert.strictEqual(buildAvcCodecString(parsedNalus.sps), 'avc1.64002a');

  // Regression test for real-device 16-byte FRAME: header where 2026 ms timestamp starts with 00 00 01
  const realFrame16 = Buffer.concat([
    Buffer.from('4652414d453a000001a25b12a172001800000001674d0033', 'hex'),
    sc,
    pps,
  ]);
  const realAnnexB = extractAnnexBPayload(realFrame16);
  assert.ok(realAnnexB && realAnnexB.subarray(0, 5).equals(Buffer.from('0000000167', 'hex')));
  const realNalus = extractH264Nalus(realAnnexB);
  assert.deepStrictEqual(
    realNalus.nalus.map((n) => n.type),
    [7, 8]
  );
  assert.strictEqual(realNalus.hasIdr, false);
  assert.strictEqual(buildAvcCodecString(realNalus.sps), 'avc1.4d0033');

  // Regression test for 6-byte FRAME: header (frame_with_time=false)
  const frame6 = Buffer.concat([Buffer.from('FRAME:', 'latin1'), sc, sps, sc, pps, sc, idr]);
  const annexB6 = extractAnnexBPayload(frame6);
  assert.ok(annexB6 && annexB6.subarray(0, 4).equals(sc));
  assert.strictEqual(extractH264Nalus(annexB6).hasIdr, true);

  let capturedScreenStart = '';
  const capturedControls = [];
  const capturedUpgradeHeaders = [];
  const serverSockets = [];

  const mockMirrorServer = http.createServer((req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  mockMirrorServer.on('upgrade', (req, socket) => {
    serverSockets.push(socket);
    capturedUpgradeHeaders.push({
      url: req.url,
      protocol: req.headers['sec-websocket-protocol'] || '',
      token: req.headers['token'] || '',
    });
    const accept = crypto
      .createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: v1.hc.vivo.com.cn\r\n\r\n`
    );

    const pState = { buf: Buffer.alloc(0) };
    socket.on('data', (chunk) => {
      parseWsClientFrames(pState, chunk, (opcode, payload) => {
        if (opcode !== 0x1) return;
        const text = payload.toString('utf8');
        if (req.url === '/mirror/screen' && text.startsWith('SCREEN_START:')) {
          capturedScreenStart = text;
          socket.write(
            buildWsServerFrame(
              0x1,
              Buffer.from(
                `DEVICE_INFO:${JSON.stringify({ device_model: 'Mock X300', video_width: 1260, video_height: 2800, sessionId: 77 })}`,
                'utf8'
              )
            )
          );
          setTimeout(() => {
            if (!socket.destroyed) socket.write(buildWsServerFrame(0x2, rawWithFramePrefix));
          }, 25);
        } else if (req.url === '/mirror/control') {
          capturedControls.push(text);
        }
      });
    });
  });

  await new Promise((r) => mockMirrorServer.listen(0, '127.0.0.1', r));
  const mirrorPort = mockMirrorServer.address().port;

  const app = createAppServer({ callbackPort: 0 });
  const appPort = await listenWithRetry(app.server, 0);

  const makeFakeConnected = (slot, wsScheme = 'ws') => {
    const c = new EventEmitter();
    c.status = 'connected';
    c.sendWsMessage = (msg) => {
      if (msg === 'req_authrity') setTimeout(() => c.emit('ws-message', 'res_authrity{"auth":1}'), 10);
    };
    c.getSnapshot = () => ({
      ip: '127.0.0.1',
      port: 10380,
      mirrorPort,
      wsScheme,
      mode: 'es-ssdp',
      token: 'tok',
      deviceType: slot,
      deviceInfo: { deviceType: slot, mobileDeviceName: `Mock ${slot}`, widthPixels: 1260, heightPixels: 2800 },
    });
    return c;
  };

  let viewerWs = null;
  try {
    await app.webMirror.start(makeFakeConnected('phone', 'ws'), { slot: 'phone' });
    // Pass wsScheme='wss' on pad slot to verify automatic wss -> ws fallback against plain HTTP mock server
    await app.webMirror.start(makeFakeConnected('pad', 'wss'), { slot: 'pad' });
    const st = app.webMirror.getStatus();
    assert.strictEqual(st.slots.phone.running, true);
    assert.strictEqual(st.slots.pad.running, true);
    assert.ok(capturedScreenStart.startsWith('SCREEN_START:'));
    assert.strictEqual(capturedUpgradeHeaders.length, 4);
    for (const h of capturedUpgradeHeaders) {
      assert.strictEqual(h.protocol, 'v1.hc.vivo.com.cn');
      assert.strictEqual(h.token, 'tok');
    }

    viewerWs = new SimpleWebSocket(`ws://127.0.0.1:${appPort}/api/mirror/stream?slot=phone`);
    const gotBinary = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for binary H264 frame')), 4000);
      viewerWs.on('message', (m) => {
        if (Buffer.isBuffer(m) && m[0] === 1 && m.includes(idr)) {
          clearTimeout(timer);
          resolve(m);
        }
      });
      viewerWs.once('error', reject);
    });
    assert.strictEqual(gotBinary[0], 1);

    viewerWs.send(JSON.stringify({ type: 'mouse', action: 0, point_x: 100, point_y: 200, screen_width: 1260, screen_height: 2800 }));
    viewerWs.send(JSON.stringify({ type: 'keycode', action: 0, keycode: 4 }));
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(capturedControls.some((c) => c.startsWith('MOUSE_EVENT:') && c.includes('"point_x":100')));
    assert.ok(capturedControls.some((c) => c.startsWith('KEYCODE_EVENT:') && c.includes('"keycode":4')));

    app.webMirror.stop('all');
    assert.strictEqual(app.webMirror.getStatus().running, false);
  } finally {
    if (viewerWs) viewerWs.close();
    app.clipboardSync.stop();
    app.webMirror.stop('all');
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    for (const s of serverSockets) if (!s.destroyed) s.destroy();
    if (typeof mockMirrorServer.closeAllConnections === 'function') mockMirrorServer.closeAllConnections();
    await new Promise((r) => mockMirrorServer.close(r));
  }
}

async function testMirrorQualityFpsAndAdbStreamSplitter() {
  const landscape = parseAdbDisplaySize(
    'Display: mDisplayId=0 init=2064x3096 420dpi cur=3096x2064 app=3096x2064',
    'Physical size: 2064x3096'
  );
  assert.strictEqual(landscape.width, 3096);
  assert.strictEqual(landscape.height, 2064);
  const alignedPad = computeAlignedSize(landscape.width, landscape.height, 1920);
  assert.strictEqual(alignedPad.width, 1920);
  assert.strictEqual(alignedPad.height, 1280);

  const rotFallback = parseAdbDisplaySize('mCurrentRotation=ROTATION_90', 'Physical size: 1260x2800');
  assert.strictEqual(rotFallback.width, 2800);
  assert.strictEqual(rotFallback.height, 1260);

  const portrait = parseAdbDisplaySize('cur=1260x2800', 'Physical size: 1260x2800');
  assert.strictEqual(portrait.width, 1260);
  assert.strictEqual(portrait.height, 2800);

  const aligned = computeAlignedSize(3096, 2064, 1440);
  assert.strictEqual(aligned.width % 16, 0);
  assert.strictEqual(aligned.height % 16, 0);
  assert.strictEqual(aligned.width, 1440);
  assert.strictEqual(aligned.height, 960);

  const sc4 = Buffer.from([0x00, 0x00, 0x00, 0x01]);
  const sps = Buffer.from([0x67, 0x64, 0x00, 0x2a, 0xac]);
  const pps = Buffer.from([0x68, 0xee, 0x3c, 0x80]);
  const idr = Buffer.from([0x65, 0x88, 0x84, 0x21]);
  const pFrame = Buffer.from([0x41, 0x9a, 0x22, 0x11]);
  const fullStream = Buffer.concat([sc4, sps, sc4, pps, sc4, idr, sc4, pFrame, sc4]);

  const frames = [];
  const splitter = new AnnexBStreamSplitter((frame) => frames.push(frame));
  // Feed fragmented chunks splitting mid-start-code and mid-NAL
  splitter.push(fullStream.subarray(0, 2));
  splitter.push(fullStream.subarray(2, 11));
  splitter.push(fullStream.subarray(11, 21));
  splitter.push(fullStream.subarray(21));

  assert.strictEqual(frames.length, 2);
  assert.strictEqual(frames[0].isKey, true);
  assert.strictEqual(frames[0].codec, 'avc1.64002a');
  assert.ok(frames[0].annexB.includes(sps));
  assert.ok(frames[0].annexB.includes(pps));
  assert.ok(frames[0].annexB.includes(idr));
  assert.strictEqual(frames[1].isKey, false);
  assert.ok(frames[1].annexB.includes(pFrame));

  let capturedScreenStart = '';
  const capturedControls = [];
  const serverSockets = [];
  const mockMirrorServer = http.createServer((req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  mockMirrorServer.on('upgrade', (req, socket) => {
    serverSockets.push(socket);
    const accept = crypto
      .createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: v1.hc.vivo.com.cn\r\n\r\n`
    );
    const pState = { buf: Buffer.alloc(0) };
    socket.on('data', (chunk) => {
      parseWsClientFrames(pState, chunk, (opcode, payload) => {
        if (opcode !== 0x1) return;
        const text = payload.toString('utf8');
        if (req.url === '/mirror/screen' && text.startsWith('SCREEN_START:')) {
          capturedScreenStart = text;
        } else if (req.url === '/mirror/control') {
          capturedControls.push(text);
        }
      });
    });
  });

  await new Promise((r) => mockMirrorServer.listen(0, '127.0.0.1', r));
  const mirrorPort = mockMirrorServer.address().port;
  const mgr = new WebMirrorManager();
  const fakeConn = new EventEmitter();
  fakeConn.status = 'connected';
  fakeConn.sendWsMessage = (m) => {
    if (m === 'req_authrity') setTimeout(() => fakeConn.emit('ws-message', 'res_authrity{"auth":1}'), 10);
  };
  fakeConn.getSnapshot = () => ({
    ip: '127.0.0.1',
    port: 10380,
    mirrorPort,
    wsScheme: 'ws',
    token: 'tok',
    deviceType: 'phone',
    deviceInfo: { deviceType: 'phone', mobileDeviceName: 'Mock Phone', widthPixels: 1260, heightPixels: 2800 },
  });

  try {
    await mgr.start(fakeConn, { slot: 'phone', quality: 1, fps: 90 });
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(capturedScreenStart.includes('"image_quality":1'));
    assert.ok(capturedScreenStart.includes('"max_size":1600'));
    assert.ok(capturedScreenStart.includes('"refresh_rate":90'));

    await mgr.reconfigure('phone', { quality: 0, fps: 90 });
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(capturedControls.some((c) => c.startsWith('RESOLUTION_SETTINGS:') && c.includes('"pixels":0')));
  } finally {
    mgr.stop('all');
    for (const s of serverSockets) if (!s.destroyed) s.destroy();
    if (typeof mockMirrorServer.closeAllConnections === 'function') mockMirrorServer.closeAllConnections();
    await new Promise((r) => mockMirrorServer.close(r));
  }
}

async function testClipboardSyncDualIndependentAndEchoSuppression() {
  assert.strictEqual(parseIncomingClipboardPayload('CLIPBOARD_TEXT:hello'), 'hello');
  assert.strictEqual(parseIncomingClipboardPayload('CLIPBOARD_TEXT:{"text":"hi-json"}'), 'hi-json');
  assert.strictEqual(parseIncomingClipboardPayload('OTHER:abc'), null);

  let pcClip = 'initial-pc';
  const sentPhone = [];
  const sentPad = [];
  const makeMockConn = (arr) => ({
    status: 'connected',
    sendWsMessage: (m) => arr.push(m),
  });

  const mgr = new ClipboardSyncManager({
    connectors: {
      phone: makeMockConn(sentPhone),
      pad: makeMockConn(sentPad),
    },
    readText: () => pcClip,
    writeText: (val) => {
      pcClip = val;
      return true;
    },
    pollIntervalMs: 5000,
  });

  try {
    mgr.setSlotEnabled('phone', true);
    assert.deepStrictEqual(sentPhone, ['RELAY_CONNECT_STATUS:0']);
    assert.deepStrictEqual(sentPad, []);

    pcClip = 'from-pc-1';
    mgr._pollPcClipboard();
    assert.deepStrictEqual(sentPhone, ['RELAY_CONNECT_STATUS:0', 'CLIPBOARD_TEXT:from-pc-1']);
    assert.deepStrictEqual(sentPad, []);

    // Incoming from disabled pad is ignored
    assert.strictEqual(mgr.handleDeviceMessage('pad', 'CLIPBOARD_TEXT:pad-ignored'), false);
    assert.strictEqual(pcClip, 'from-pc-1');

    // Incoming from enabled phone writes to PC and suppresses echo back to phone
    assert.strictEqual(mgr.handleDeviceMessage('phone', 'CLIPBOARD_TEXT:from-phone-1'), true);
    assert.strictEqual(pcClip, 'from-phone-1');
    mgr._pollPcClipboard();
    assert.strictEqual(sentPhone.length, 2);

    // Enable pad too -> phone incoming relays to pad without echoing back to phone
    mgr.setSlotEnabled('pad', true);
    assert.strictEqual(mgr.handleDeviceMessage('phone', 'CLIPBOARD_TEXT:shared-msg'), true);
    assert.strictEqual(pcClip, 'shared-msg');
    assert.ok(sentPad.includes('CLIPBOARD_TEXT:shared-msg'));
    assert.strictEqual(sentPhone.length, 2);

    // Manual push via server endpoint
    const app = createAppServer({
      callbackPort: 0,
      clipboardAdapter: {
        readText: () => pcClip,
        writeText: (v) => {
          pcClip = v;
          return true;
        },
      },
    });
    app.connectors.phone.status = 'connected';
    app.connectors.phone.sendWsMessage = (m) => sentPhone.push(m);
    const appPort = await listenWithRetry(app.server, 0);
    try {
      const toggleRes = await new Promise((resolve, reject) => {
        const body = JSON.stringify({ slot: 'phone', enabled: true });
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: appPort,
            path: '/api/clipboard/toggle',
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
          },
          (res) => {
            let raw = '';
            res.on('data', (c) => (raw += c));
            res.on('end', () => resolve(JSON.parse(raw)));
          }
        );
        req.on('error', reject);
        req.write(body);
        req.end();
      });
      assert.strictEqual(toggleRes.ok, true);
      assert.strictEqual(toggleRes.clipboard.slots.phone.enabled, true);
      assert.strictEqual(toggleRes.clipboard.slots.pad.enabled, false);
    } finally {
      app.clipboardSync.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
  } finally {
    mgr.stop();
  }
}

async function testAdbMirrorScreenOffPowerOffAndFallbackRestore() {
  assert.strictEqual(isDisplayPowerOffSupportedOutput('', ''), true);
  assert.strictEqual(isDisplayPowerOffSupportedOutput('', 'SecurityException: permission denied'), false);

  const calls1 = [];
  const fakeAdbMgr1 = {
    adbPath: 'adb',
    async runAdb(args) {
      calls1.push(args.join(' '));
      const cmdStr = args.join(' ');
      if (cmdStr.includes('settings get system screen_brightness_mode')) return { stdout: '1\n', stderr: '' };
      if (cmdStr.includes('settings get system screen_brightness')) return { stdout: '41\n', stderr: '' };
      if (cmdStr.includes('settings get global stay_on_while_plugged_in')) return { stdout: '0\n', stderr: '' };
      if (cmdStr.includes('cmd display get-brightness')) return { stdout: '0.35\n', stderr: '' };
      return { stdout: '', stderr: '' };
    },
  };

  const s1 = new AdbMirrorSession({
    adbManager: fakeAdbMgr1,
    serial: '192.168.6.240:5555',
    slot: 'pad',
  });
  const res1 = await s1.setScreenOff(true);
  assert.strictEqual(res1.screenOff, true);
  assert.strictEqual(res1.mode, 'zero-nits');
  assert.ok(!calls1.some((c) => c.includes('cmd display power-off 0')));
  assert.ok(calls1.some((c) => c.includes('svc power stayon true')));
  assert.ok(calls1.some((c) => c.includes('settings put system screen_brightness_mode 0')));
  assert.ok(calls1.some((c) => c.includes('cmd display set-brightness 0 --unit nits')));
  assert.ok(calls1.some((c) => c.includes('settings put system screen_brightness 0')));

  s1.stop();
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(calls1.some((c) => c.includes('cmd display power-reset 0')));
  assert.ok(calls1.some((c) => c.includes('input keyevent 224')));
  assert.ok(calls1.some((c) => c.includes('settings put system screen_brightness_mode 1')));
  assert.ok(calls1.some((c) => c.includes('settings put system screen_brightness 41')));
  assert.ok(calls1.some((c) => c.includes('settings put global stay_on_while_plugged_in 0')));

  // Fallback path when --unit nits returns Error: invalid
  const calls2 = [];
  const fakeAdbMgr2 = {
    adbPath: 'adb',
    async runAdb(args) {
      calls2.push(args.join(' '));
      const cmdStr = args.join(' ');
      if (cmdStr.includes('settings get system screen_brightness_mode')) return { stdout: '1\n', stderr: '' };
      if (cmdStr.includes('settings get system screen_brightness')) return { stdout: '41\n', stderr: '' };
      if (cmdStr.includes('settings get global stay_on_while_plugged_in')) return { stdout: '0\n', stderr: '' };
      if (cmdStr.includes('cmd display get-brightness')) return { stdout: '0.35\n', stderr: '' };
      if (cmdStr.includes('cmd display set-brightness 0 --unit nits')) {
        return { stdout: '', stderr: 'Error: invalid unit' };
      }
      return { stdout: '', stderr: '' };
    },
  };

  const s2 = new AdbMirrorSession({
    adbManager: fakeAdbMgr2,
    serial: '192.168.6.215:39412',
    slot: 'phone',
  });
  const res2 = await s2.setScreenOff(true);
  assert.strictEqual(res2.screenOff, true);
  assert.strictEqual(res2.mode, 'min-brightness');
  assert.ok(calls2.some((c) => c.includes('cmd display set-brightness 0') && !c.includes('--unit nits')));

  const offRes2 = await s2.setScreenOff(false);
  assert.strictEqual(offRes2.screenOff, false);
  assert.ok(calls2.some((c) => c.includes('settings put system screen_brightness_mode 1')));
  assert.ok(calls2.some((c) => c.includes('settings put system screen_brightness 41')));
}

async function testScrcpyV5VideoParserAndControlEncoders() {
  const touchDown = encodeScrcpyTouch({
    action: 0,
    pointerId: -2n,
    x: 500,
    y: 900,
    screenW: 3096,
    screenH: 2064,
    pressure: 0xffff,
  });
  assert.strictEqual(touchDown.length, 32);
  assert.strictEqual(touchDown.readUInt8(0), 2);
  assert.strictEqual(touchDown.readUInt8(1), 0);
  assert.strictEqual(touchDown.readBigInt64BE(2), -2n);
  assert.strictEqual(touchDown.readInt32BE(10), 500);
  assert.strictEqual(touchDown.readInt32BE(14), 900);
  assert.strictEqual(touchDown.readUInt16BE(18), 3096);
  assert.strictEqual(touchDown.readUInt16BE(20), 2064);
  assert.strictEqual(touchDown.readUInt16BE(22), 0xffff);

  const touchUp = encodeScrcpyTouch({ action: 1, x: 500, y: 900, screenW: 3096, screenH: 2064, pressure: 0 });
  assert.strictEqual(touchUp.readUInt16BE(22), 0);

  const scrollBuf = encodeScrcpyScroll({ x: 100, y: 200, screenW: 1260, screenH: 2800, hscroll: 0, vscroll: -1 });
  assert.strictEqual(scrollBuf.length, 21);
  assert.strictEqual(scrollBuf.readUInt8(0), 3);

  const keyBuf = encodeScrcpyKeycode({ action: 0, keycode: 4 });
  assert.strictEqual(keyBuf.length, 14);
  assert.strictEqual(keyBuf.readUInt8(0), 0);
  assert.strictEqual(keyBuf.readInt32BE(2), 4);

  const txtBuf = encodeScrcpyText('abc');
  assert.strictEqual(txtBuf.length, 8);
  assert.strictEqual(txtBuf.readUInt8(0), 1);
  assert.strictEqual(txtBuf.readUInt32BE(1), 3);

  assert.ok(encodeScrcpySetDisplayPower(false).equals(Buffer.from([0x0a, 0x00])));
  assert.ok(encodeScrcpySetDisplayPower(true).equals(Buffer.from([0x0a, 0x01])));

  // Video parser test: dummy(1B) + codec('h264') + session(3096x2064) + config(SPS/PPS) + IDR + P-frame + session(2064x3096)
  const sc4 = Buffer.from([0x00, 0x00, 0x00, 0x01]);
  const sps = Buffer.from([0x67, 0x64, 0x00, 0x2a, 0xac]);
  const pps = Buffer.from([0x68, 0xee, 0x3c, 0x80]);
  const cfgPayload = Buffer.concat([sc4, sps, sc4, pps]);
  const idrPayload = Buffer.concat([sc4, Buffer.from([0x65, 0x88, 0x84, 0x21])]);
  const pPayload = Buffer.concat([sc4, Buffer.from([0x41, 0x9a, 0x22, 0x11])]);

  const makeSessionPacket = (w, h) => {
    const b = Buffer.alloc(12);
    b.writeBigUInt64BE(1n << 63n, 0);
    b.writeUInt32BE(w, 4);
    b.writeUInt32BE(h, 8);
    return b;
  };
  const makeFramePacket = (flagsBig, payload) => {
    const h = Buffer.alloc(12);
    h.writeBigUInt64BE(flagsBig, 0);
    h.writeUInt32BE(payload.length, 8);
    return Buffer.concat([h, payload]);
  };

  const wire = Buffer.concat([
    Buffer.from([0x00]),
    Buffer.from('h264', 'ascii'),
    makeSessionPacket(3096, 2064),
    makeFramePacket(1n << 62n, cfgPayload),
    makeFramePacket((1n << 61n) | 1000n, idrPayload),
    makeFramePacket(2000n, pPayload),
    makeSessionPacket(2064, 3096),
  ]);

  const metas = [];
  const frames = [];
  const parser = new ScrcpyVideoParser({
    expectDummyByte: true,
    onMeta: (m) => metas.push(m),
    onFrame: (f) => frames.push(f),
  });
  parser.push(wire.subarray(0, 7));
  parser.push(wire.subarray(7, 25));
  parser.push(wire.subarray(25));

  assert.strictEqual(metas.length, 2);
  assert.deepStrictEqual(metas[0], { width: 3096, height: 2064 });
  assert.deepStrictEqual(metas[1], { width: 2064, height: 3096 });
  assert.strictEqual(frames.length, 2);
  assert.strictEqual(frames[0].isKey, true);
  assert.strictEqual(frames[0].codec, 'avc1.64002a');
  assert.ok(frames[0].annexB.includes(sps));
  assert.ok(frames[0].annexB.includes(pps));
  assert.strictEqual(frames[1].isKey, false);

  // LCD tablet (slot: 'pad') wake recovery: cmd display power-off 0 -> power-reset 0 -> keyevent 224 -> restore brightness & mode
  const padCalls = [];
  let padBrightness = '0.35';
  const padSess = new ScrcpyMirrorSession({
    adbManager: {
      async runAdb(args) {
        const cmdLine = args.slice(3).join(' ');
        padCalls.push(cmdLine);
        if (cmdLine === 'cmd display get-brightness') return { stdout: padBrightness };
        if (cmdLine === 'settings get system screen_brightness') return { stdout: '90' };
        if (cmdLine === 'settings get system screen_brightness_mode') return { stdout: '1' };
        return { stdout: '' };
      },
    },
    serial: 'PAD123',
    slot: 'pad',
  });
  const padWrites = [];
  padSess._controlSocket = {
    destroyed: false,
    writable: true,
    write(buf) {
      padWrites.push(Buffer.from(buf));
    },
  };
  await padSess.setScreenOff(true);
  padBrightness = '0.0';
  await padSess.setScreenOff(false);
  assert.strictEqual(padWrites.length, 2);
  assert.ok(padWrites[0].equals(Buffer.from([0x0a, 0x00])));
  assert.ok(padWrites[1].equals(Buffer.from([0x0a, 0x01])));
  const offIdx = padCalls.indexOf('cmd display power-off 0');
  const resetIdx = padCalls.indexOf('cmd display power-reset 0');
  const keyIdx = padCalls.indexOf('input keyevent 224');
  const briIdx = padCalls.indexOf('cmd display set-brightness 0.35');
  const modeIdx = padCalls.indexOf('settings put system screen_brightness_mode 1');
  assert.ok(offIdx !== -1 && resetIdx > offIdx && keyIdx > resetIdx && briIdx > keyIdx && modeIdx > briIdx);

  // OLED phone (slot: 'phone') with non-zero brightness skips power-off 0 kick to avoid flicker
  const phoneCalls = [];
  const phoneSess = new ScrcpyMirrorSession({
    adbManager: {
      async runAdb(args) {
        const cmdLine = args.slice(3).join(' ');
        phoneCalls.push(cmdLine);
        if (cmdLine === 'cmd display get-brightness') return { stdout: '0.45' };
        if (cmdLine === 'settings get system screen_brightness') return { stdout: '110' };
        if (cmdLine === 'settings get system screen_brightness_mode') return { stdout: '1' };
        return { stdout: '' };
      },
    },
    serial: 'PHONE123',
    slot: 'phone',
  });
  const phoneWrites = [];
  phoneSess._controlSocket = {
    destroyed: false,
    writable: true,
    write(buf) {
      phoneWrites.push(Buffer.from(buf));
    },
  };
  await phoneSess.setScreenOff(true);
  await phoneSess.setScreenOff(false);
  assert.strictEqual(phoneWrites.length, 2);
  assert.ok(phoneWrites[0].equals(Buffer.from([0x0a, 0x00])));
  assert.ok(phoneWrites[1].equals(Buffer.from([0x0a, 0x01])));
  assert.strictEqual(phoneCalls.includes('cmd display power-off 0'), false);
}

async function testMultiDeviceRegistryAndDynamicClipboardRelay() {
  const registry = new DeviceRegistry();
  assert.ok(registry.has('phone'));
  assert.ok(registry.has('pad'));

  const s1 = registry.allocateSlot({ deviceType: 'phone', ip: '10.0.0.10', port: 10380 });
  assert.strictEqual(s1.slot, 'phone');
  s1.connector.status = 'connected';
  s1.connector.ip = '10.0.0.10';
  s1.connector.port = 10380;

  // Second phone allocates dynamic slot `phone-2`
  const s2 = registry.allocateSlot({ deviceType: 'phone', ip: '10.0.0.11', port: 10380 });
  assert.strictEqual(s2.slot, 'phone-2');
  s2.connector.status = 'connected';
  s2.connector.ip = '10.0.0.11';
  s2.connector.port = 10380;

  // Same identity reuses existing slot
  const s2Reuse = registry.allocateSlot({ deviceType: 'phone', ip: '10.0.0.11', port: 10380 });
  assert.strictEqual(s2Reuse.slot, 'phone-2');

  // Pad on same IP with different port does not collide with phone
  const p1 = registry.allocateSlot({ deviceType: 'pad', ip: '10.0.0.10', port: 10381 });
  assert.strictEqual(p1.slot, 'pad');
  p1.connector.status = 'connected';

  // Second pad via product code IPA2575 allocates `pad-2`
  const p2 = registry.allocateSlot({ product: 'IPA2575', ip: '10.0.0.12', port: 10380 });
  assert.strictEqual(p2.slot, 'pad-2');
  p2.connector.status = 'connected';

  // Cannot remove connected extra slot; can remove after disconnect
  assert.strictEqual(registry.removeExtraSlot('phone-2'), false);
  s2.connector.status = 'disconnected';
  assert.strictEqual(registry.removeExtraSlot('phone-2'), true);
  assert.strictEqual(registry.removeExtraSlot('phone'), false);

  // Dynamic 3-device ClipboardSyncManager relay
  const fakeConns = {};
  const sent = { phone: [], 'phone-2': [], pad: [] };
  for (const sl of ['phone', 'phone-2', 'pad']) {
    fakeConns[sl] = new EventEmitter();
    fakeConns[sl].status = 'connected';
    fakeConns[sl].deviceInfo = { mobileDeviceName: `dev-${sl}` };
    fakeConns[sl].sendWsMessage = (m) => sent[sl].push(m);
  }
  let pcClipboard = '';
  const clipMgr = new ClipboardSyncManager({
    connectors: fakeConns,
    readText: () => pcClipboard,
    writeText: (txt) => {
      pcClipboard = txt;
      return true;
    },
  });
  clipMgr.setSlotEnabled('phone', true);
  clipMgr.setSlotEnabled('phone-2', true);
  clipMgr.setSlotEnabled('pad', true);

  clipMgr.handleDeviceMessage('phone-2', `CLIPBOARD_TEXT:${JSON.stringify({ text: 'hello-multi-3' })}`);
  assert.strictEqual(pcClipboard, 'hello-multi-3');
  assert.strictEqual(sent.phone.some((m) => m.includes('hello-multi-3')), true);
  assert.strictEqual(sent.pad.some((m) => m.includes('hello-multi-3')), true);
  assert.strictEqual(sent['phone-2'].some((m) => m.includes('hello-multi-3')), false);
  clipMgr.stop();
}

async function testDropUploadPathAndProgressStreaming() {
  assert.strictEqual(resolvePhysicalDir('/Download/vivo办公套件', '/storage/emulated/0'), '/storage/emulated/0/Download/vivo办公套件');
  assert.strictEqual(resolvePhysicalDir('/Download/vivo办公套件', '/sdcard/'), '/sdcard/Download/vivo办公套件');
  assert.strictEqual(resolvePhysicalDir('/storage/emulated/0/Download/vivo办公套件', '/storage/emulated/0'), '/storage/emulated/0/Download/vivo办公套件');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-drop-'));
  const fileA = path.join(tmpDir, 'report.txt');
  const fileB = path.join(tmpDir, 'photo.jpg');
  fs.writeFileSync(fileA, 'vivo-office-suite-drop-test');
  fs.writeFileSync(fileB, Buffer.alloc(1200, 0xab));

  const received = { dropInfos: [], uploads: [] };
  const upgradeSockets = [];
  const phoneSrv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const buf = Buffer.concat(chunks);
      if (u.pathname === '/version') {
        res.end(JSON.stringify({ code: '0000', data: { pcSuiteVersionCode: 70010, version: '7.0.0.10' } }));
        return;
      }
      if (u.pathname === '/base-info') {
        res.end(JSON.stringify({ code: '0000', data: { mobileDeviceName: 'Test Phone', innerRoot: '/storage/emulated/0' } }));
        return;
      }
      if (u.pathname === '/pc_file_manager/drop_files_info') {
        received.dropInfos.push({ query: Object.fromEntries(u.searchParams), body: JSON.parse(buf.toString('utf8')) });
        res.end(JSON.stringify({ code: 200, msg: 'ok' }));
        return;
      }
      if (u.pathname === '/upload/drop_file_to_phone') {
        received.uploads.push({ query: Object.fromEntries(u.searchParams), size: buf.length, tarText: buf.slice(0, 200).toString('utf8') });
        res.end(JSON.stringify({ code: 200, msg: 'ok' }));
        return;
      }
      if (u.pathname === '/pc_file_manager/channel') {
        res.end(JSON.stringify({ code: 200, msg: 'ok', data: { items: [] } }));
        return;
      }
      res.end(JSON.stringify({ code: '0000', data: {} }));
    });
  });
  phoneSrv.on('upgrade', (req, socket) => {
    upgradeSockets.push(socket);
    const accept = crypto
      .createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    const proto = (req.headers['sec-websocket-protocol'] || '').split(',')[0].trim();
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${proto}\r\n\r\n`);
  });

  await new Promise((r) => phoneSrv.listen(0, '127.0.0.1', r));
  const app = createAppServer({ callbackPort: 0 });
  const appPort = await listenWithRetry(app.server, 0);

  try {
    const postJson = (p, body) =>
      new Promise((resolve, reject) => {
        const s = JSON.stringify(body);
        const r = http.request({ hostname: '127.0.0.1', port: appPort, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) } }, (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve(JSON.parse(raw)));
        });
        r.on('error', reject);
        r.end(s);
      });

    await postJson('/api/lan/connect', { ip: '127.0.0.1', port: phoneSrv.address().port, deviceType: 'phone', scheme: 'http' });
    const dropRes = await postJson('/api/fm/drop-send', {
      slot: 'phone',
      targetDir: '/Download/vivo办公套件',
      paths: [fileA, fileB],
    });
    assert.strictEqual(dropRes.ok, true);
    assert.strictEqual(dropRes.targetDir, '/storage/emulated/0/Download/vivo办公套件');
    assert.strictEqual(dropRes.fileCount, 2);
    assert.strictEqual(received.dropInfos.length, 1);
    assert.strictEqual(received.dropInfos[0].body.dropFileItems.length, 2);
    assert.ok(received.uploads.length >= 1);
    assert.strictEqual(received.uploads[0].query.type, 'tar');

    const status = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${appPort}/api/status`, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => resolve(JSON.parse(raw)));
      }).on('error', reject);
    });
    assert.strictEqual(status.transfers.length, 1);
    assert.strictEqual(status.transfers[0].status, 'completed');
    assert.strictEqual(status.transfers[0].percent, 100);
  } finally {
    await app.connectors.phone.disconnect(true);
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    for (const s of upgradeSockets) if (!s.destroyed) s.destroy();
    if (typeof phoneSrv.closeAllConnections === 'function') phoneSrv.closeAllConnections();
    await new Promise((r) => phoneSrv.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testNotesMaodunCipherCloudSyncAndContinuityRelay() {
  // 1) Production default header packet layout verification
  const prodCipher = new NoteMaodunCipher();
  const prodB64 = prodCipher.encrypt(JSON.stringify({ ping: 'ok' }));
  const prodBuf = Buffer.from(prodB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  assert.strictEqual(prodBuf.readUInt16BE(12), 203);
  assert.strictEqual(prodBuf.readUInt8(17), 17);
  assert.strictEqual(prodBuf.readUInt16BE(51), 256);

  // 2) End-to-end RSA+AES test keypair roundtrip through VivoNotesManager + AppServer
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 1024,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  const testTok = Buffer.from('com.android.notes', 'utf8');
  const testHeader = Buffer.concat([
    Buffer.from([0x00, 0xcc, 0x00, 0x1b, 0x01, testTok.length]),
    testTok,
    Buffer.from([0x00, 0x02, 0x00, 0xe7]),
    Buffer.from(publicKey, 'utf8'),
  ]).toString('base64');

  const decryptClientPacket = (encoded) => {
    let b64 = String(encoded).replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) b64 += '=';
    const pkt = Buffer.from(b64, 'base64');
    const tokLen = pkt.readUInt8(17);
    const iv = pkt.subarray(18 + tokLen, 34 + tokLen);
    const rsaLen = pkt.readUInt16BE(tokLen + 34);
    const rsaEnc = pkt.subarray(tokLen + 36, tokLen + 36 + rsaLen);
    const aesKey = crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING }, rsaEnc);
    const payload = pkt.subarray(tokLen + 36 + rsaLen);
    const dec = crypto.createDecipheriv('aes-128-cbc', aesKey, iv);
    const plain = Buffer.concat([dec.update(payload), dec.final()]).toString('utf8');
    return { plain: JSON.parse(plain), aesKey, iv };
  };

  const mockAcc = {
    getRawAccount: () => ({ openId: 'oid_test', token: 'tok_test', userId: 'uid_test', nickName: 'Tester', loggedIn: true }),
    buildCookieHeader: () => 'cookie=1',
  };
  let savedNotes = [
    { guid: 'n1', title: 'Meeting Notes', content: '<p>Item A</p><vnote-image/>', noteBookGuid: 'b1', deleted: 1, updateTime: 1000 },
    { guid: 'n_trash', title: 'Trashed Note', content: '<p>Trash</p>', noteBookGuid: 'b1', deleted: 0, updateTime: 900 },
    { guid: 'n_exp', title: 'Expunged Note', content: '<p>Expunged</p>', noteBookGuid: 'b1', deleted: -1, updateTime: 800 },
  ];
  const noteReqUrls = [];
  const notesMgr = new VivoNotesManager({
    accountManager: mockAcc,
    requestFn: async ({ url, body }) => {
      noteReqUrls.push(url);
      if (url.endsWith('/vbusiness/noteBook/getList')) {
        return { retcode: 0, data: [{ guid: 'b1', nameNew: 'Work', deleted: 1 }] };
      }
      if (url.endsWith('/vbusiness/note/getAllNote/v2')) {
        const { aesKey, iv } = decryptClientPacket(body.jvq_param);
        const enc = new NoteMaodunCipher({ pubHeaderB64: testHeader, aesKey: aesKey.toString('utf8'), aesIv: iv.toString('utf8') });
        return { jvq_response: enc.encrypt(JSON.stringify({ retcode: 0, data: savedNotes })) };
      }
      if (url.endsWith('/vbusiness/note/getContent/v2')) {
        const { plain, aesKey, iv } = decryptClientPacket(body.jvq_param);
        const found = savedNotes.find((n) => n.guid === plain.guid);
        const enc = new NoteMaodunCipher({ pubHeaderB64: testHeader, aesKey: aesKey.toString('utf8'), aesIv: iv.toString('utf8') });
        return { jvq_response: enc.encrypt(JSON.stringify({ retcode: 0, data: found ? found.content : '' })) };
      }
      if (url.endsWith('/vbusiness/sync/createSync/v2') || url.endsWith('/vbusiness/sync/updateSync/v2')) {
        const { plain, aesKey, iv } = decryptClientPacket(body.jvq_param);
        const up = (plain.notes || plain.syncUp || [])[0];
        if (up) savedNotes.push(up);
        const enc = new NoteMaodunCipher({ pubHeaderB64: testHeader, aesKey: aesKey.toString('utf8'), aesIv: iv.toString('utf8') });
        return { jvq_response: enc.encrypt(JSON.stringify({ retcode: 0, data: { ok: true } })) };
      }
      return { retcode: 0, data: {} };
    },
  });
  notesMgr.cipher = new NoteMaodunCipher({ pubHeaderB64: testHeader });

  const syncRes = await notesMgr.syncNotesAndBooks();
  assert.ok(noteReqUrls.some((u) => u.includes('/vbusiness/noteBook/getList') && !u.includes('/note-api')));
  assert.strictEqual(syncRes.notebooks.length, 1);
  assert.strictEqual(syncRes.notes.length, 1);
  assert.strictEqual(syncRes.notes[0].guid, 'n1');
  assert.strictEqual(extractNotePlainText(syncRes.notes[0].content), 'Item A\n[图片]');

  const detail = await notesMgr.getNoteDetail('n1');
  assert.strictEqual(detail.title, 'Meeting Notes');
  assert.strictEqual(detail.content, '<p>Item A</p><vnote-image/>');
  const createdRes = await notesMgr.saveNote({ title: 'Created Note', content: '<p>New</p>' });
  assert.strictEqual(createdRes.note.deleted, 1);

  // Continuity relay + takePhoto trigger via mock phone HTTP/WS
  let wsClientSocket = null;
  const recvWs = [];
  const phoneSrv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/version') {
      res.end(JSON.stringify({ code: '0000', data: { pcSuiteVersionCode: 70010, version: '7.0.0.10' } }));
    } else if (u.pathname === '/base-info') {
      res.end(JSON.stringify({ code: '0000', data: { mobileDeviceName: 'X300 Pro', innerRoot: '/storage/emulated/0' } }));
    } else if (u.pathname === '/download/down_files') {
      const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': fakePng.length });
      res.end(fakePng);
    } else {
      res.end(JSON.stringify({ code: '0000', data: {} }));
    }
  });
  phoneSrv.on('upgrade', (req, socket) => {
    wsClientSocket = socket;
    const accept = crypto
      .createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    const proto = (req.headers['sec-websocket-protocol'] || '').split(',')[0].trim();
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${proto}\r\n\r\n`);
    let acc = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      acc = Buffer.concat([acc, chunk]);
      while (acc.length >= 6) {
        const dec = decodeMaskedClientFrame(acc);
        if (!dec) break;
        acc = acc.subarray(dec.totalBytes);
        if (dec.text.startsWith('takePhoto')) {
          recvWs.push(dec.text);
          sendWsTextFrame(socket, `takePhoto${JSON.stringify({ code: 0, msg: 'ok', data: '/sdcard/DCIM/snap.png' })}`);
        }
      }
    });
  });

  await new Promise((r) => phoneSrv.listen(0, '127.0.0.1', r));
  const app = createAppServer({ callbackPort: 0 });
  const appPort = await listenWithRetry(app.server, 0);
  const relayEvents = [];
  app.notesManager.on('relay', (r) => relayEvents.push(r));

  try {
    await new Promise((resolve, reject) => {
      const s = JSON.stringify({ ip: '127.0.0.1', port: phoneSrv.address().port, deviceType: 'phone', scheme: 'http' });
      const r = http.request({ hostname: '127.0.0.1', port: appPort, path: '/api/lan/connect', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) } }, (res) => {
        res.resume();
        res.on('end', resolve);
      });
      r.on('error', reject);
      r.end(s);
    });

    sendWsTextFrame(wsClientSocket, `NOTE_VIEW_DETAIL:${JSON.stringify({ guid: 'n1', title: 'Meeting Notes', open: true })}`);
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(relayEvents.length, 1);
    assert.strictEqual(relayEvents[0].guid, 'n1');
    assert.strictEqual(relayEvents[0].active, true);

    const takeRes = await new Promise((resolve, reject) => {
      const s = JSON.stringify({ slot: 'phone', action: 'takePhoto', timeoutMs: 5000 });
      const r = http.request({ hostname: '127.0.0.1', port: appPort, path: '/api/notes/take-action', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) } }, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => resolve(JSON.parse(raw)));
      });
      r.on('error', reject);
      r.end(s);
    });
    assert.strictEqual(takeRes.ok, true);
    assert.strictEqual(takeRes.media.length, 1);
    assert.ok(takeRes.media[0].url.startsWith('/api/notes/media/'));
    assert.strictEqual(recvWs.length, 1);

    // Fetch cached media over HTTP
    const mediaStatus = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${appPort}${takeRes.media[0].url}`, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      }).on('error', reject);
    });
    assert.strictEqual(mediaStatus, 200);
  } finally {
    await app.connectors.phone.disconnect(true);
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    if (wsClientSocket && !wsClientSocket.destroyed) wsClientSocket.destroy();
    if (typeof phoneSrv.closeAllConnections === 'function') phoneSrv.closeAllConnections();
    await new Promise((r) => phoneSrv.close(r));
  }
}

async function testCalendarCloudSyncAndIcsExport() {
  const hash1 = buildCalendarContentHash({ title: 'Standup', dtStart: 1700000000000, dtEnd: 1700003600000, allDay: false, hasAlarm: false });
  assert.strictEqual(hash1.length, 32);

  const mockAcc = {
    getRawAccount: () => ({ openId: 'oid_cal', token: 'tok_cal', userId: 'uid_cal', loggedIn: true }),
    buildCookieHeader: () => '',
  };
  let pushedCount = 0;
  const calReqUrls = [];
  const calMgr = new VivoCalendarManager({
    accountManager: mockAcc,
    requestFn: async ({ url, body }) => {
      calReqUrls.push(url);
      if (url.endsWith('/pullmapping')) {
        return {
          code: 0,
          data: {
            cloudMaxVersion: 12,
            dataList: {
              addList: [
                { guid: 'c1', dataClass: 10 },
                { guid: 'e1', dataClass: 20 },
              ],
            },
          },
        };
      }
      if (url.endsWith('/batch/pulldata')) {
        return {
          code: 0,
          data: {
            cloudMaxVersion: 12,
            dataList: {
              addList: [
                { guid: 'c1', dataClass: 10, moduleData: JSON.stringify({ displayName: '默认日历', color: '#4285f4' }) },
                { guid: 'e1', dataClass: 20, moduleData: JSON.stringify({ calendarId: 'c1', title: '产品评审', dtStart: 1765332000000, dtEnd: 1765335600000, location: '会议室A' }) },
              ],
            },
          },
        };
      }
      if (url.endsWith('/pushdata')) {
        pushedCount += (body.dataList.addList || []).length;
        return { code: 0, cloudMaxVersion: 13 };
      }
      return { code: 0, data: {} };
    },
  });

  const syncRes = await calMgr.syncAll();
  assert.ok(calReqUrls.some((u) => u.includes('/vcalendar/suite/web/calendar/')));
  assert.strictEqual(syncRes.calendars.length, 1);
  assert.strictEqual(syncRes.events.length, 1);
  assert.strictEqual(syncRes.events[0].title, '产品评审');

  await calMgr.saveEvent({ title: '新会议', dtStart: 1765340000000, dtEnd: 1765343600000, calendarId: 'c1' });
  assert.strictEqual(pushedCount, 1);

  const ics = calMgr.exportIcs();
  assert.ok(ics.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.includes('SUMMARY:产品评审'));
  assert.ok(ics.includes('LOCATION:会议室A'));
  assert.ok(ics.includes('END:VCALENDAR'));
}

async function testRecorderDualSourceSyncAndInlinePlayback() {
  assert.strictEqual(classifyRecordCategory('/storage/emulated/0/Recordings/Record/Voice1.m4a'), 'record');
  assert.strictEqual(classifyRecordCategory('/storage/emulated/0/Recordings/Record/Call/10086.amr'), 'call');
  assert.strictEqual(classifyRecordCategory('/storage/emulated/0/Recordings/Record/App/wx.m4a'), 'app');
  assert.strictEqual(classifyRecordCategory('/other.m4a', 3), 'call');

  const mockAcc = {
    getRawAccount: () => ({ openId: 'oid_rec', token: 'tok_rec', userId: 'uid_rec', loggedIn: true }),
    buildCookieHeader: () => '',
  };
  const trashed = [];
  const recMgr = new VivoRecorderManager({
    accountManager: mockAcc,
    fileManager: {
      async listFiles(_conn, { path: p }) {
        if (p.endsWith('/Recordings/Record')) {
          return {
            items: [{ fileName: 'Meeting.m4a', savePath: '/storage/emulated/0/Recordings/Record/Meeting.m4a', fileSize: 20480, date: 1765330000000 }],
          };
        }
        return { items: [] };
      },
    },
    requestFn: async ({ url, body }) => {
      if (url.endsWith('/pullmapping')) {
        return { code: 0, data: { cloudMaxVersion: 5, dataList: { addList: [{ guid: 'rc1' }] } } };
      }
      if (url.endsWith('/pulldata')) {
        return {
          code: 0,
          data: {
            dataList: {
              addList: [
                {
                  guid: 'rc1',
                  localId: 'lrc1',
                  moduleData: JSON.stringify({
                    mAudioBean: {
                      mTitle: '云端纪要',
                      mPath: '/storage/emulated/0/Recordings/Record/CloudNote.m4a',
                      mSize: 4096,
                      mDateModified: 1765340000,
                    },
                    mRecognizeItemInfoBean: [{ content: '转写第一段' }],
                  }),
                },
              ],
            },
          },
        };
      }
      if (url.endsWith('/totrash')) {
        trashed.push(body.opList);
        return { code: 0 };
      }
      return { code: 0, data: {} };
    },
  });

  const fakeReg = {
    entries: () => [['phone', { status: 'connected', deviceInfo: { innerRoot: '/storage/emulated/0', mobileDeviceName: 'X300 Pro' } }]],
  };
  const syncRes = await recMgr.syncAll({ registry: fakeReg });
  assert.strictEqual(syncRes.cloudRecords.length, 1);
  assert.strictEqual(syncRes.deviceRecords.length, 1);
  assert.strictEqual(recMgr.getList({ source: 'device' })[0].streamUrl.includes('inline=1'), true);
  const cloudRec = recMgr.getList({ source: 'cloud' })[0];
  assert.strictEqual(cloudRec.title, '云端纪要');
  assert.strictEqual(cloudRec.size, 4096);
  assert.strictEqual(cloudRec.recognizes[0].content, '转写第一段');

  await recMgr.deleteCloudRecord('lrc1', 'rc1');
  assert.strictEqual(trashed.length, 1);
  assert.strictEqual(recMgr.cloudRecords.length, 0);
}

async function testPhoneToPcFileTransReceiveEndToEnd() {
  const recvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-pc-recv-'));
  let wsClientSocket = null;
  let capturedDownloadInfo = null;
  let downloadInfoCalls = 0;
  let downloadInfoId = '';
  const wsFromPc = [];
  const tarPayload = Buffer.concat([
    createSingleFileTar('原子笔记_5.7.5.133.apk', Buffer.from('APK_BINARY_DEMO', 'utf8')),
    Buffer.alloc(1024, 0),
  ]);

  const phoneSrv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyRaw = Buffer.concat(chunks).toString('utf8');
      if (u.pathname === '/version') {
        res.end(JSON.stringify({ code: '0000', data: { pcSuiteVersionCode: 70010 } }));
        return;
      }
      if (u.pathname === '/base-info') {
        res.end(JSON.stringify({ code: '0000', data: { mobileDeviceName: 'X300 Pro', innerRoot: '/storage/emulated/0' } }));
        return;
      }
      if (u.pathname === '/pc_file_manager/download_info') {
        downloadInfoCalls += 1;
        downloadInfoId = u.searchParams.get('id') || '';
        capturedDownloadInfo = JSON.parse(bodyRaw || '{}');
        res.end(JSON.stringify({ code: '0000', data: {} }));
        return;
      }
      if (u.pathname === '/pc_file_manager/download') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': tarPayload.length });
        res.end(tarPayload);
        return;
      }
      res.end(JSON.stringify({ code: '0000', data: {} }));
    });
  });

  phoneSrv.on('upgrade', (req, socket) => {
    wsClientSocket = socket;
    const accept = crypto
      .createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    const proto = (req.headers['sec-websocket-protocol'] || '').split(',')[0].trim();
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${proto}\r\n\r\n`);
    let acc = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      acc = Buffer.concat([acc, chunk]);
      while (acc.length >= 6) {
        const dec = decodeMaskedClientFrame(acc);
        if (!dec) break;
        acc = acc.subarray(dec.totalBytes);
        wsFromPc.push(dec.text);
      }
    });
  });

  await new Promise((r) => phoneSrv.listen(0, '127.0.0.1', r));
  const app = createAppServer({ callbackPort: 0 });
  const appPort = await listenWithRetry(app.server, 0);

  try {
    // Configure custom receive dir via /api/fm/receive-config
    await new Promise((resolve, reject) => {
      const s = JSON.stringify({ saveDir: recvDir });
      const r = http.request(
        {
          hostname: '127.0.0.1',
          port: appPort,
          path: '/api/fm/receive-config',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) },
        },
        (res) => {
          res.resume();
          res.on('end', resolve);
        }
      );
      r.on('error', reject);
      r.end(s);
    });

    await new Promise((resolve, reject) => {
      const s = JSON.stringify({ ip: '127.0.0.1', port: phoneSrv.address().port, deviceType: 'phone', scheme: 'http' });
      const r = http.request(
        {
          hostname: '127.0.0.1',
          port: appPort,
          path: '/api/lan/connect',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) },
        },
        (res) => {
          res.resume();
          res.on('end', resolve);
        }
      );
      r.on('error', reject);
      r.end(s);
    });

    const items = [
      {
        fileId: 'fid-1',
        fileName: '原子笔记_5.7.5.133.apk',
        filePath: '/storage/emulated/0/Download/vivo办公套件/原子笔记_5.7.5.133.apk',
        fileSize: 15,
        isDirectory: false,
      },
    ];
    sendWsTextFrame(wsClientSocket, `FILE_TRANS_TAG:${JSON.stringify(items)}`);
    await new Promise((r) => setTimeout(r, 250));

    assert.ok(capturedDownloadInfo);
    assert.strictEqual(downloadInfoCalls, 1);
    assert.strictEqual(capturedDownloadInfo.type, 'FROM_PC_FILE_MANAGER');
    assert.strictEqual(capturedDownloadInfo.downloadList.length, 1);
    const savedPath = path.join(recvDir, '原子笔记_5.7.5.133.apk');
    assert.ok(fs.existsSync(savedPath));
    assert.strictEqual(fs.readFileSync(savedPath, 'utf8'), 'APK_BINARY_DEMO');
    const ackMsg = wsFromPc.find((m) => m.startsWith('TRANS_FILE_SUCCESS:'));
    assert.ok(ackMsg);
    const ackJson = JSON.parse(ackMsg.slice('TRANS_FILE_SUCCESS:'.length));
    assert.strictEqual(ackJson.successCount, 1);
    assert.strictEqual(ackJson.id, downloadInfoId);
  } finally {
    await app.connectors.phone.disconnect(true);
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    if (wsClientSocket && !wsClientSocket.destroyed) wsClientSocket.destroy();
    if (typeof phoneSrv.closeAllConnections === 'function') phoneSrv.closeAllConnections();
    await new Promise((r) => phoneSrv.close(r));
    fs.rmSync(recvDir, { recursive: true, force: true });
  }
}

async function testFailedConnectReleasesSlot() {
  const { VivoConnector } = require('../src/vivo-connector');
  const originalConnect = VivoConnector.prototype.connect;
  const app = createAppServer({ callbackPort: 0 });
  await app.callbackServer.start();
  const port = await listenWithRetry(app.server, 0);
  const postJson = (p, body) =>
    new Promise((resolve, reject) => {
      const data = JSON.stringify(body);
      const req = http.request(
        { hostname: '127.0.0.1', port, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(raw) }));
        }
      );
      req.on('error', reject);
      req.end(data);
    });
  const getJson = (p) =>
    new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}${p}`, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => resolve(JSON.parse(raw)));
      }).on('error', reject);
    });

  try {
    // Occupy both primary slots so the failed USB attempt has to allocate a dynamic slot.
    app.registry.get('phone').status = 'connected';
    app.registry.get('pad').status = 'connected';
    VivoConnector.prototype.connect = async () => {
      throw new Error('mock connect failure');
    };

    const res = await postJson('/api/usb/connect', { serial: 'MOCK-FAIL-SERIAL', deviceType: 'pad' });
    assert.strictEqual(res.statusCode, 500);
    assert.ok(/mock connect failure/.test(res.data.error));

    // The dynamic slot must be cleaned up and the primary slots keep their placeholders only.
    assert.deepStrictEqual(app.registry.keys(), ['phone', 'pad']);
    const status = await getJson('/api/status');
    assert.strictEqual(status.connections.devices.length, 2);
    assert.deepStrictEqual(
      status.connections.devices.map((d) => d.slot).sort(),
      ['pad', 'phone']
    );
    assert.strictEqual(status.activeSlot, 'phone');
  } finally {
    VivoConnector.prototype.connect = originalConnect;
    await app.registry.get('phone').disconnect(true).catch(() => {});
    await app.registry.get('pad').disconnect(true).catch(() => {});
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
}

async function testAdbTransportDetectionAndSelection() {
  assert.strictEqual(AdbManager.classifyTransport('ABC123'), 'usb');
  assert.strictEqual(AdbManager.classifyTransport('192.168.6.240:5555'), 'wireless');

  const adb = new AdbManager('adb');
  // listDevices(quick) must not run shell commands, but still label the transport.
  adb.runAdb = async (args) => {
    assert.deepStrictEqual(args, ['devices', '-l']);
    return {
      stdout:
        'List of devices attached\n' +
        'ABC123 device usb:1-1 product:PD2301 model:vivo_X300\n' +
        '192.168.6.240:5555 device product:PD2301 model:vivo_X300\n',
      stderr: '',
    };
  };
  const quick = await adb.listDevices({ quick: true });
  assert.deepStrictEqual(quick.map((d) => d.transport), ['usb', 'wireless']);

  const devices = [
    { serial: 'ABC123', state: 'device', transport: 'usb', hardwareId: 'HW1', deviceType: 'phone', model: 'vivo X300' },
    { serial: '192.168.6.240:5555', state: 'device', transport: 'wireless', hardwareId: 'HW1', deviceType: 'phone', model: 'vivo X300' },
    { serial: '192.168.6.99:5555', state: 'device', transport: 'wireless', hardwareId: 'HW2', deviceType: 'phone', model: 'vivo X300 Pro' },
  ];
  // Same device: wired wins by default.
  assert.strictEqual(adb.findMatchingDevice(devices, { ip: '192.168.6.240' }).serial, 'ABC123');
  // Explicit serial (manual wireless switch) is honored.
  assert.strictEqual(adb.findMatchingDevice(devices, { serial: '192.168.6.240:5555' }).serial, '192.168.6.240:5555');
  assert.strictEqual(adb.findMatchingDevice(devices, { ip: '192.168.6.240', preferTransport: 'wireless' }).serial, '192.168.6.240:5555');
  // A different device without a USB transport keeps its wireless connection.
  assert.strictEqual(adb.findMatchingDevice(devices, { ip: '192.168.6.99' }).serial, '192.168.6.99:5555');
}

async function testAdbTransportBindingSameDeviceOnly() {
  const app = createAppServer({ callbackPort: 0 });
  const devices = [];
  app.adbManager.listDevices = async () => devices.map((d) => ({ ...d }));
  const port = await listenWithRetry(app.server, 0);
  const postJson = (p, body) =>
    new Promise((resolve, reject) => {
      const data = JSON.stringify(body);
      const req = http.request(
        { hostname: '127.0.0.1', port, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(raw) }));
        }
      );
      req.on('error', reject);
      req.end(data);
    });

  const usbPhone = { serial: 'ABC123', state: 'device', transport: 'usb', hardwareId: 'HW1', deviceType: 'phone', model: 'vivo X300' };
  const wlPhone = { serial: '192.168.6.240:5555', state: 'device', transport: 'wireless', hardwareId: 'HW1', deviceType: 'phone', model: 'vivo X300' };
  const wlPad = { serial: '192.168.6.99:5555', state: 'device', transport: 'wireless', hardwareId: 'HW2', deviceType: 'pad', model: 'vivo Pad5' };

  try {
    const phone = app.registry.get('phone');
    phone.status = 'connected';
    phone.ip = '192.168.6.240';
    const pad = app.registry.get('pad');
    pad.status = 'connected';
    pad.ip = '192.168.6.99';

    devices.push(usbPhone, wlPhone, wlPad);
    app.applyAdbDevices(devices);
    // Same device exposes USB + wireless: wired is used automatically.
    assert.strictEqual(app.adbBindings.get('phone').transport, 'usb');
    assert.strictEqual(app.adbBindings.get('pad').transport, 'wireless');

    // Manual switch to wireless for the phone.
    const res = await postJson('/api/adb/transport', { slot: 'phone', transport: 'wireless' });
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.data.adb.transport, 'wireless');
    assert.strictEqual(app.adbBindings.get('phone').serial, '192.168.6.240:5555');

    // The tablet's wireless channel (different hardware) is untouched.
    assert.strictEqual(app.adbBindings.get('pad').transport, 'wireless');
    assert.strictEqual(app.adbBindings.get('pad').serial, '192.168.6.99:5555');

    // Unplug the phone cable: phone stays wireless.
    devices.length = 0;
    devices.push(wlPhone, wlPad);
    app.applyAdbDevices(devices);
    assert.strictEqual(app.adbBindings.get('phone').transport, 'wireless');

    // Plug the same phone back in: it returns to wired, the tablet stays wireless.
    devices.push(usbPhone);
    app.applyAdbDevices(devices);
    assert.strictEqual(app.adbBindings.get('phone').transport, 'usb');
    assert.strictEqual(app.adbBindings.get('phone').serial, 'ABC123');
    assert.strictEqual(app.adbBindings.get('pad').transport, 'wireless');
    assert.strictEqual(app.adbBindings.get('pad').serial, '192.168.6.99:5555');
  } finally {
    await app.registry.get('phone').disconnect(true).catch(() => {});
    await app.registry.get('pad').disconnect(true).catch(() => {});
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
}

async function run() {
  await testMockPhoneHandshakeAndFallback();
  console.log('[PASS] testMockPhoneHandshakeAndFallback');
  testSsdpParser();
  console.log('[PASS] testSsdpParser');
  await testAdbManager();
  console.log('[PASS] testAdbManager');
  await testServerEndpoints();
  console.log('[PASS] testServerEndpoints');
  await testVivoEsBridgeAndWakeConnect();
  console.log('[PASS] testVivoEsBridgeAndWakeConnect');
  await testCallbackServerPassiveConnect();
  console.log('[PASS] testCallbackServerPassiveConnect');
  await testPreconnectAndConnectDeviceCallback();
  console.log('[PASS] testPreconnectAndConnectDeviceCallback');
  await testWsActiveCloseAndControlCenterEndpoints();
  console.log('[PASS] testWsActiveCloseAndControlCenterEndpoints');
  await testAccountManagerAndAccountChangeRpc();
  console.log('[PASS] testAccountManagerAndAccountChangeRpc');
  await testQrConnectSessionAndLongPoll();
  console.log('[PASS] testQrConnectSessionAndLongPoll');
  await testServiceManagerExternalDetection();
  console.log('[PASS] testServiceManagerExternalDetection');
  await testFileManagerApisAndTarPack();
  console.log('[PASS] testFileManagerApisAndTarPack');
  testScreenMirrorAndExtScreenArgs();
  console.log('[PASS] testScreenMirrorAndExtScreenArgs');
  await testScreenMirrorAuthorityAndExtScreenServiceLaunch();
  console.log('[PASS] testScreenMirrorAuthorityAndExtScreenServiceLaunch');
  await testCallbackServerWsUpgrade();
  console.log('[PASS] testCallbackServerWsUpgrade');
  await testDualDeviceConcurrentMirrorAndExtScreen();
  console.log('[PASS] testDualDeviceConcurrentMirrorAndExtScreen');
  await testWebMirrorProtocolAndDualStreamProxy();
  console.log('[PASS] testWebMirrorProtocolAndDualStreamProxy');
  await testMirrorQualityFpsAndAdbStreamSplitter();
  console.log('[PASS] testMirrorQualityFpsAndAdbStreamSplitter');
  await testClipboardSyncDualIndependentAndEchoSuppression();
  console.log('[PASS] testClipboardSyncDualIndependentAndEchoSuppression');
  await testAdbMirrorScreenOffPowerOffAndFallbackRestore();
  console.log('[PASS] testAdbMirrorScreenOffPowerOffAndFallbackRestore');
  await testScrcpyV5VideoParserAndControlEncoders();
  console.log('[PASS] testScrcpyV5VideoParserAndControlEncoders');
  await testMultiDeviceRegistryAndDynamicClipboardRelay();
  console.log('[PASS] testMultiDeviceRegistryAndDynamicClipboardRelay');
  await testDropUploadPathAndProgressStreaming();
  console.log('[PASS] testDropUploadPathAndProgressStreaming');
  await testNotesMaodunCipherCloudSyncAndContinuityRelay();
  console.log('[PASS] testNotesMaodunCipherCloudSyncAndContinuityRelay');
  await testCalendarCloudSyncAndIcsExport();
  console.log('[PASS] testCalendarCloudSyncAndIcsExport');
  await testRecorderDualSourceSyncAndInlinePlayback();
  console.log('[PASS] testRecorderDualSourceSyncAndInlinePlayback');
  await testPhoneToPcFileTransReceiveEndToEnd();
  console.log('[PASS] testPhoneToPcFileTransReceiveEndToEnd');
  await testFailedConnectReleasesSlot();
  console.log('[PASS] testFailedConnectReleasesSlot');
  await testAdbTransportDetectionAndSelection();
  console.log('[PASS] testAdbTransportDetectionAndSelection');
  await testAdbTransportBindingSameDeviceOnly();
  console.log('[PASS] testAdbTransportBindingSameDeviceOnly');
  console.log('ALL TESTS PASSED (30/30)');
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
