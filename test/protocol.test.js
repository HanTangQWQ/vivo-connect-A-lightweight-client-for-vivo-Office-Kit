'use strict';

const assert = require('assert');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const {
  AdbManager,
  formatBrandLabel,
  isVivoFamilyBrand,
  resolveMarketName,
  isPadModelHint,
  inferAdbDeviceType,
  parseWmSizeOutput,
  parseWmDensityOutput,
  parseDfStorageOutput,
  parseWlanIpOutput,
  parseAdbMdnsServices,
} = require('../src/adb-manager');
const { SavedDevicesStore } = require('../src/device-history');
const {
  APP_FUNCTION_PKG,
  MEDIA_CONTROL_PREFIX,
  resolveNextLoopModeAfterSwitch,
  resolveAppDisplayName,
  buildTrackKey,
  parseAppFunctionOutput,
  parsePlaybackStateData,
  parseDeviceLyricsPayload,
  parseLrcLyrics,
  mergeLrcWithTranslation,
  parseDumpsysMediaSession,
  pickBestApkIconEntry,
  AdbMusicMonitor,
} = require('../src/adb-music');
const { analyzePcmSpectrum, AdbMusicVisualizer } = require('../src/adb-music-visualizer');
const { parseSsdpPacket, getActiveLanInterfaces } = require('../src/ssdp-scanner');
const { VivoEsBridge, encodeEsFrame, decodeEsFrame, decodeStepTrace, isCloudEventUuid, ES_ERROR_MAP } = require('../src/vivoes-bridge');
const { VivoEsAuthServer } = require('../src/vivoes-auth');
const { PcsuiteCallbackServer } = require('../src/callback-server');
const { VivoConnector, resolveOfficialPcDeviceId, generateToken } = require('../src/vivo-connector');
const { DEVICE_TYPES, DIALOG_TYPES } = require('../src/keymouse-manager');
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
  encodeScrcpyStartApp,
  parseScrcpyAppList,
  parseAdbForegroundPackage,
  parseScrcpyNewDisplayIdFromLog,
  parseScrcpyVirtualDisplayId,
  hasActiveTaskOnDisplay,
  hasVisibleWindowOnDisplay,
  classifyScrcpyError,
  ScrcpyVideoParser,
  ScrcpyAudioParser,
  ScrcpyMirrorSession,
} = require('../src/scrcpy-mirror');
const {
  parseTouchscreenEventPaths,
  buildEvdevGrabDex,
  buildTouchGuardShellScript,
  isPhysicalPowerKeyDownLine,
} = require('../src/adb-evdev-grab');
const { ClipboardSyncManager, parseIncomingClipboardPayload } = require('../src/clipboard-sync');
const { TaskRelayManager, HANDOFF_PC_ACTION, TELECOM_EVENT, CALL_STATE, buildPcConfigPayload, extractAdtsPayload, isLikelyImageBuffer } = require('../src/task-relay');
const { DeviceRegistry } = require('../src/device-registry');
const { VivoNotesManager, NoteMaodunCipher, extractNotePlainText, parseZipEntries, compareNotesForDisplay, NOTE_ACTION_CODE, NOTE_WS_CODE } = require('../src/vivo-notes');
const {
  sanitizeExportFileName,
  createZipBuffer,
  readImageDimensions,
  vnoteHtmlToMarkdown,
  markdownToVnoteHtml,
  vnoteHtmlToPlainText,
  buildNoteDocxBuffer,
  buildNoteMarkdownZipBuffer,
} = require('../src/note-export');
const { CameraShareManager, VCAM_FRIENDLY_NAME } = require('../src/camera-share');
const { PcModeManager, PC_MODE_HASH_ID, mapPcModeAuthError } = require('../src/pc-mode');
const {
  VivoCalendarManager,
  buildCalendarContentHash,
  resolveCalendarColorHex,
  formatCalendarDisplayName,
} = require('../src/vivo-calendar');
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
  const vendorAdb = path.resolve(__dirname, '..', 'vendor', 'adb', 'adb.exe');
  const pcsuiteAdb = path.resolve(__dirname, '..', '..', 'pcsuite', 'adb_41', 'adb.exe');
  const expected = fs.existsSync(vendorAdb) ? vendorAdb : (fs.existsSync(pcsuiteAdb) ? pcsuiteAdb : 'adb');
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
    async probeEndpoint(url, method, body, opts) {
      unitCalls.push({ url, method, body, opts });
      if (url === '/pc_file_manager/channel' && body.data === '/storage/emulated/0/PagedDir') {
        if (body.pageIndex === 0) {
          const p0 = Array.from({ length: 50 }, (_, idx) => ({ fileName: `f${idx}.txt`, isDirectory: false }));
          return { data: { code: '0000', data: { dataList: p0, totalCount: 0 } } };
        }
        return { data: { code: '0000', data: { dataList: [{ fileName: 'f50.txt', isDirectory: false }], totalCount: 0 } } };
      }
      if (url === '/pc_file_manager/channel' && body.data === '/storage/emulated/0/DeniedDir') {
        return { data: { code: '0004', msg: '目录权限不足', dataList: [] } };
      }
      return { data: { dataList: [] } };
    },
  };
  const unitFm = new FileManagerClient();
  const rootList = await unitFm.listFiles(unitMockConn, { path: '/storage/emulated/0' });
  assert.strictEqual(unitCalls[0].body.data, '/');
  assert.strictEqual(unitCalls[0].opts.timeout, 15000);
  assert.strictEqual(rootList.resolvedPath, '/');
  const subList = await unitFm.listFiles(unitMockConn, { path: '/storage/emulated/0/DCIM/', sortCondition: 5 });
  assert.strictEqual(unitCalls[1].body.data, '/storage/emulated/0/DCIM');
  assert.strictEqual(unitCalls[1].body.sortCondition, 5);
  assert.strictEqual(subList.resolvedPath, '/storage/emulated/0/DCIM');
  const pagedList = await unitFm.listFiles(unitMockConn, { path: '/PagedDir', pageNumber: 50 });
  assert.strictEqual(pagedList.items.length, 51);
  assert.strictEqual(pagedList.items[50].fileName, 'f50.txt');
  await assert.rejects(
    () => unitFm.listFiles(unitMockConn, { path: '/DeniedDir' }),
    /目录权限不足/
  );
  await unitFm.createDirectory(unitMockConn, '/TestDir');
  assert.strictEqual(unitCalls[unitCalls.length - 1].url, '/pc_file_manager/create_directory?path=%2Fstorage%2Femulated%2F0%2FTestDir');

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
  let rstWs = null;
  try {
    ws = new SimpleWebSocket(`ws://127.0.0.1:${cbServer.port}/extendedScreen?hashId=test`, ['ipc']);
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    assert.strictEqual(ws.readyState, 1);

    // Regression: abrupt TCP RST (ECONNRESET) on an extendedScreen peer with no 'error' listener must not throw uncaught
    let serverPeer = null;
    const peerPromise = new Promise((resolve) => cbServer.once('ws-connect', (p) => { serverPeer = p; resolve(p); }));
    rstWs = new SimpleWebSocket(`ws://127.0.0.1:${cbServer.port}/extendedScreen?hashId=extendedScreen`, ['ipc']);
    await Promise.all([
      new Promise((resolve, reject) => {
        rstWs.once('open', resolve);
        rstWs.once('error', reject);
      }),
      peerPromise,
    ]);
    assert.ok(serverPeer && serverPeer.listenerCount('error') === 0);
    if (rstWs.socket && typeof rstWs.socket.resetAndDestroy === 'function') {
      rstWs.socket.resetAndDestroy();
    } else if (rstWs.socket) {
      rstWs.socket.destroy();
    }
    await new Promise((r) => setTimeout(r, 80));
    // Also simulate direct ECONNRESET on peer socket if peer remained open until next event
    if (serverPeer && serverPeer.socket && !serverPeer.socket.destroyed) {
      serverPeer.socket.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));
      serverPeer.socket.destroy();
    }
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(cbServer._wsPeers.size, 1);
  } finally {
    if (rstWs) rstWs.close();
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

  // OLED phone (slot: 'phone') on OriginOS 7 / Android 17 also requires DisplayManagerService wake reset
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
  const pOffIdx = phoneCalls.indexOf('cmd display power-off 0');
  const pResetIdx = phoneCalls.indexOf('cmd display power-reset 0');
  const pKeyIdx = phoneCalls.indexOf('input keyevent 224');
  const pBriIdx = phoneCalls.indexOf('cmd display set-brightness 0.45');
  const pModeIdx = phoneCalls.indexOf('settings put system screen_brightness_mode 1');
  assert.ok(pOffIdx !== -1 && pResetIdx > pOffIdx && pKeyIdx > pResetIdx && pBriIdx > pKeyIdx && pModeIdx > pBriIdx);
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

  // Test pure-Node ZIP parser (Stored + Deflate) and rich extractNotePlainText
  function createMockZip(entryMap) {
    const localParts = [];
    const cdParts = [];
    let offset = 0;
    for (const [name, obj] of Object.entries(entryMap)) {
      const nameBuf = Buffer.from(name, 'utf8');
      const rawBuf = Buffer.isBuffer(obj.data) ? obj.data : Buffer.from(String(obj.data), 'utf8');
      const method = obj.deflate ? 8 : 0;
      const compBuf = obj.deflate ? zlib.deflateRawSync(rawBuf) : rawBuf;

      const lfh = Buffer.alloc(30);
      lfh.writeUInt32LE(0x04034b50, 0);
      lfh.writeUInt16LE(20, 4);
      lfh.writeUInt16LE(method, 8);
      lfh.writeUInt32LE(compBuf.length, 18);
      lfh.writeUInt32LE(rawBuf.length, 22);
      lfh.writeUInt16LE(nameBuf.length, 26);
      localParts.push(lfh, nameBuf, compBuf);

      const cdfh = Buffer.alloc(46);
      cdfh.writeUInt32LE(0x02014b50, 0);
      cdfh.writeUInt16LE(20, 4);
      cdfh.writeUInt16LE(20, 6);
      cdfh.writeUInt16LE(method, 10);
      cdfh.writeUInt32LE(compBuf.length, 20);
      cdfh.writeUInt32LE(rawBuf.length, 24);
      cdfh.writeUInt16LE(nameBuf.length, 28);
      cdfh.writeUInt32LE(offset, 42);
      cdParts.push(cdfh, nameBuf);

      offset += 30 + nameBuf.length + compBuf.length;
    }
    const cdBuf = Buffer.concat(cdParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(Object.keys(entryMap).length, 8);
    eocd.writeUInt16LE(Object.keys(entryMap).length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...localParts, cdBuf, eocd]);
  }

  const fakeBgWebp = Buffer.from('52494646100000005745425056503820', 'hex');
  const fakeLayerWebp = Buffer.from('52494646120000005745425056503820aabb', 'hex');
  const mockHdwInfo = {
    isUnbounded: false,
    orientation: 1,
    pages: ['p1'],
    multilayerStates: [{ multiLayerId: 'L1', visible: true }],
  };
  const testZipBuf = createMockZip({
    'info.json': { data: JSON.stringify(mockHdwInfo), deflate: false },
    'thumbnails/background_p1.webp': { data: fakeBgWebp, deflate: true },
    'thumbnails/multilayer_p1_L1.webp': { data: fakeLayerWebp, deflate: true },
  });
  const parsedZip = parseZipEntries(testZipBuf);
  assert.strictEqual(JSON.parse(parsedZip.get('info.json').toString('utf8')).pages[0], 'p1');
  assert.deepStrictEqual(parsedZip.get('thumbnails/background_p1.webp'), fakeBgWebp);
  assert.deepStrictEqual(parsedZip.get('thumbnails/multilayer_p1_L1.webp'), fakeLayerWebp);

  const richPlain = extractNotePlainText(
    '<p><vnote-font position="0" type="border" vcolor="red"></vnote-font><vnote-symbol type="solid" vcolor="red"></vnote-symbol><vnote-mark vcolor="yellow">Hi</vnote-mark><vnote-font position="1" type="border" vcolor="red"></vnote-font></p>' +
    '<vnote-layout type="quote" vcolor="red"><layout_height>1345</layout_height><layout-title>Tpl</layout-title><layout-date>Dec, 2026</layout-date></vnote-layout>' +
    '<vnote-audio2 name="Track.mp3"></vnote-audio2>' +
    '<vnote-divider type="line"></vnote-divider>' +
    '<vnote-todo><todo-item done="true">DoneTask</todo-item><todo-item done="false">OpenTask</todo-item></vnote-todo>' +
    '<vnote-hdw page="p1">OCR Line</vnote-hdw>'
  );
  assert.ok(richPlain.includes('Hi'));
  assert.ok(!richPlain.includes('1345'));
  assert.ok(richPlain.includes('Tpl'));
  assert.ok(richPlain.includes('[音频: Track.mp3]'));
  assert.ok(richPlain.includes('---'));
  assert.ok(richPlain.includes('☑ DoneTask'));
  assert.ok(richPlain.includes('☐ OpenTask'));
  assert.ok(richPlain.includes('OCR Line'));

  const mockAcc = {
    getRawAccount: () => ({ openId: 'oid_test', token: 'tok_test', userId: 'uid_test', nickName: 'Tester', loggedIn: true }),
    buildCookieHeader: () => 'cookie=1',
  };
  let serverUpdateCount = 21641;
  let forceConflictOnce = false;
  let savedBooks = [{ guid: 'b1', nameNew: 'Work', deleted: 1, sort: 2 }];
  let savedNotes = [
    {
      guid: 'n1',
      title: 'Meeting Notes',
      content: '<p>Item A</p><vnote-image filename="IMG_1_guid(res_img_1)_gallery.jpg"/>',
      noteBookGuid: 'b1',
      deleted: 1,
      type: 1,
      encryptType: 0,
      updateTime: 1000,
      updateSequenceNum: 21640,
      bgColor: '101',
      paperTexture: '0',
      symbolCnf: '',
      syncProtocolVersion: 0,
    },
    {
      guid: 'n_hdw',
      title: 'Math Sketch',
      content: '<vnote-hdw page="p1" filename="p1.gft">Formula</vnote-hdw>',
      noteBookGuid: '0',
      deleted: 1,
      type: 100,
      encryptType: 0,
      updateTime: 950,
      updateSequenceNum: 21639,
    },
    {
      guid: 'n_locked',
      title: 'Secret',
      content: '<p>Secret</p>',
      noteBookGuid: '0',
      deleted: 1,
      type: 1,
      encryptType: 1,
      updateTime: 920,
      updateSequenceNum: 21638,
    },
    { guid: 'n_trash', title: 'Trashed Note', content: '<p>Trash</p>', noteBookGuid: 'b1', deleted: 0, updateTime: 900, updateSequenceNum: 900 },
    { guid: 'n_exp', title: 'Expunged Note', content: '<p>Expunged</p>', noteBookGuid: 'b1', deleted: -1, updateTime: 800, updateSequenceNum: 800 },
  ];
  const fakeJpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const noteReqUrls = [];
  const expungePayloads = [];
  const updatePayloads = [];
  let getListSawBeforeUsn = false;
  let stsSawCookie = false;
  const notesMgr = new VivoNotesManager({
    accountManager: mockAcc,
    requestFn: async ({ url, headers, body }) => {
      noteReqUrls.push(url);
      if (url.endsWith('/vbusiness/sync/getSyncState')) {
        if (forceConflictOnce) {
          // Simulates another client updating between getSyncState and updateSync/createSync
          return { retcode: 0, data: { updateCount: serverUpdateCount - 1, hisSyncType: 1 } };
        }
        return { retcode: 0, data: { updateCount: serverUpdateCount, hisSyncType: 1 } };
      }
      if (url.endsWith('/vbusiness/noteBook/getList')) {
        if (body && body.beforeUsn !== undefined) getListSawBeforeUsn = true;
        return { retcode: 0, data: savedBooks };
      }
      if (url.endsWith('/vbusiness/statistics/note')) {
        return { retcode: 0, data: { totalNotes: 3, encryptedNotes: 1, otherNotes: { 0: 1, b1: 1 } } };
      }
      if (url.endsWith('/vbusiness/noteBook/create')) {
        if (Number(body.lastUpdateCount) !== serverUpdateCount) {
          return { code: 50000, msg: '服务器同步存在冲突' };
        }
        serverUpdateCount += 1;
        savedBooks.push(...(body.syncUp || []));
        return { code: 0, data: { updateCount: serverUpdateCount } };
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
      if (url.endsWith('/vbusiness/note/getIncludeItem/v2')) {
        const { plain, aesKey, iv } = decryptClientPacket(body.jvq_param);
        const enc = new NoteMaodunCipher({ pubHeaderB64: testHeader, aesKey: aesKey.toString('utf8'), aesIv: iv.toString('utf8') });
        let resources = [];
        if (plain.guid === 'n1') {
          resources = [{ guid: 'res_img_1', mime: 'jpg', domainAddr: 'https://cd.vivo.com.cn', resourceKey: 'rk_img_1', name: 'IMG_1_guid(res_img_1)_gallery.jpg' }];
        } else if (plain.guid === 'n_hdw') {
          resources = [{ guid: 'res_hdw_1', mime: 'hdw', domainAddr: 'https://cd.vivo.com.cn', resourceKey: 'rk_hdw_1', name: 'sketch.zip' }];
        }
        return { jvq_response: enc.encrypt(JSON.stringify({ retcode: 0, data: [{ guid: plain.guid, resources }] })) };
      }
      if (url.endsWith('/vclouddisk/api/suite/web/meta/getStsToken.do')) {
        if (headers && (headers.Cookie || headers.cookie)) stsSawCookie = true;
        return { code: 0, data: { stsToken: 'sts_test_tok', stsRemaining: 600000 } };
      }
      if (url.endsWith('/vbusiness/sync/createSync/v2') || url.endsWith('/vbusiness/sync/updateSync/v2')) {
        const { plain, aesKey, iv } = decryptClientPacket(body.jvq_param);
        const enc = new NoteMaodunCipher({ pubHeaderB64: testHeader, aesKey: aesKey.toString('utf8'), aesIv: iv.toString('utf8') });
        if (forceConflictOnce) {
          forceConflictOnce = false;
          return { jvq_response: enc.encrypt(JSON.stringify({ code: 50000, msg: '服务器同步存在冲突' })) };
        }
        if (Number(plain.lastUpdateCount) !== serverUpdateCount) {
          return { jvq_response: enc.encrypt(JSON.stringify({ code: 50000, msg: '服务器同步存在冲突' })) };
        }
        serverUpdateCount += 1;
        const up = (plain.notes || plain.syncUp || [])[0];
        if (up) {
          const savedItem = { ...up, updateSequenceNum: serverUpdateCount };
          const idx = savedNotes.findIndex((n) => n.guid === savedItem.guid);
          if (idx >= 0) savedNotes[idx] = savedItem;
          else savedNotes.push(savedItem);
          if (url.endsWith('/vbusiness/sync/updateSync/v2')) updatePayloads.push(plain);
          return { jvq_response: enc.encrypt(JSON.stringify({ retcode: 0, data: { updateCount: serverUpdateCount, notes: [savedItem] } })) };
        }
        return { jvq_response: enc.encrypt(JSON.stringify({ retcode: 0, data: { updateCount: serverUpdateCount } })) };
      }
      if (url.endsWith('/vbusiness/note/expunge')) {
        expungePayloads.push(body);
        if (Number(body.lastUpdateCount) !== serverUpdateCount) {
          return { code: 50000, msg: '服务器同步存在冲突' };
        }
        serverUpdateCount += 1;
        const targets = new Set([...(body.delete || []), ...(body.remove || [])]);
        savedNotes = savedNotes.filter((n) => !targets.has(n.guid));
        return { code: 0, data: { updateCount: serverUpdateCount } };
      }
      return { retcode: 0, data: {} };
    },
    binaryFetchFn: async (url) => {
      assert.ok(url.includes('stsToken=sts_test_tok'));
      if (url.includes('/rk_img_1')) {
        return { statusCode: 200, headers: { 'content-type': 'image/jpeg;charset=UTF-8' }, buffer: fakeJpgBytes };
      }
      if (url.includes('/rk_hdw_1')) {
        return { statusCode: 200, headers: { 'content-type': 'application/zip' }, buffer: testZipBuf };
      }
      return { statusCode: 404, headers: {}, buffer: Buffer.alloc(0) };
    },
  });
  notesMgr.cipher = new NoteMaodunCipher({ pubHeaderB64: testHeader });

  const syncRes = await notesMgr.syncNotesAndBooks();
  assert.ok(noteReqUrls.some((u) => u.includes('/vbusiness/noteBook/getList') && !u.includes('/note-api')));
  assert.strictEqual(getListSawBeforeUsn, false);
  assert.ok(noteReqUrls.some((u) => u.includes('/vbusiness/sync/getSyncState')));
  assert.strictEqual(notesMgr.lastUpdateCount, 21641);
  assert.strictEqual(syncRes.notebooks.length, 1);
  assert.strictEqual(syncRes.notebooks[0].count, 1);
  assert.strictEqual(syncRes.stats.totalNotes, 3);
  assert.strictEqual(syncRes.stats.uncategorizedNotes, 1);
  assert.strictEqual(syncRes.stats.encryptedNotes, 1);
  assert.strictEqual(syncRes.notes.length, 3);
  assert.strictEqual(syncRes.notes[0].guid, 'n1');
  assert.strictEqual(syncRes.notes.find((n) => n.guid === 'n_hdw').isHandwrite, true);
  assert.strictEqual(syncRes.notes.find((n) => n.guid === 'n_locked').isLocked, true);
  assert.strictEqual(extractNotePlainText(syncRes.notes[0].content), 'Item A\n[图片]');

  const detail = await notesMgr.getNoteDetail('n1');
  assert.strictEqual(detail.title, 'Meeting Notes');
  assert.strictEqual(detail.resources.length, 1);

  const imgRes = await notesMgr.fetchCloudResource({ noteGuid: 'n1', filename: 'IMG_1_guid(res_img_1)_gallery.jpg' });
  assert.strictEqual(stsSawCookie, false);
  assert.strictEqual(imgRes.contentType, 'image/jpeg');
  assert.deepStrictEqual(imgRes.buffer, fakeJpgBytes);

  const hdwPages = await notesMgr.getHandwritingPages('n_hdw');
  assert.strictEqual(hdwPages.orientation, 1);
  assert.strictEqual(hdwPages.pages.length, 1);
  assert.ok(hdwPages.pages[0].backgroundUrl.startsWith('/api/notes/media/'));
  assert.strictEqual(hdwPages.pages[0].layerUrls.length, 1);
  const bgMediaId = hdwPages.pages[0].backgroundUrl.slice('/api/notes/media/'.length);
  assert.deepStrictEqual(notesMgr.getCachedMedia(bgMediaId).buffer, fakeBgWebp);

  const createdRes = await notesMgr.saveNote({ title: 'Created Note', content: '<p>New</p>', noteBookGuid: '__all__' });
  assert.strictEqual(createdRes.note.deleted, 1);
  assert.strictEqual(createdRes.note.noteBookGuid, '0');
  assert.strictEqual(createdRes.note.syncProtocolVersion, 0);

  // Update existing note with simulated 50000 conflict auto-retry
  forceConflictOnce = true;
  const updatedRes = await notesMgr.saveNote({ guid: 'n1', title: 'Meeting Notes v2', content: '<p>Updated A</p>', noteBookGuid: 'b1' });
  assert.strictEqual(updatedRes.guid, 'n1');
  assert.strictEqual(updatePayloads.length, 1);
  assert.strictEqual(updatePayloads[0].notes[0].updateSequenceNum, 21640);
  assert.strictEqual(updatePayloads[0].notes[0].syncProtocolVersion, 0);

  // Notebook create and expunge (both soft remove & permanent delete)
  await notesMgr.createNoteBook('Projects');
  assert.strictEqual(notesMgr.notebooks.length, 2);
  await notesMgr.deleteNotes([createdRes.guid]);
  assert.strictEqual(expungePayloads[0].remove[0], createdRes.guid);
  assert.strictEqual(expungePayloads[0].delete.length, 0);
  await notesMgr.deleteNotes(['n1'], { permanent: true });
  assert.strictEqual(expungePayloads[1].delete[0], 'n1');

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
    for (let i = 0; i < 30 && relayEvents.length < 1; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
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

    // Verify /api/notes/cloud-resource & /api/notes/hdw-pages HTTP routes
    app.notesManager.fetchCloudResource = notesMgr.fetchCloudResource.bind(notesMgr);
    app.notesManager.getHandwritingPages = notesMgr.getHandwritingPages.bind(notesMgr);
    app.notesManager.getCachedMedia = notesMgr.getCachedMedia.bind(notesMgr);

    const cloudResResp = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${appPort}/api/notes/cloud-resource?noteGuid=n1&guid=res_img_1`, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, ct: res.headers['content-type'], buf: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
    assert.strictEqual(cloudResResp.status, 200);
    assert.strictEqual(cloudResResp.ct, 'image/jpeg');
    assert.deepStrictEqual(cloudResResp.buf, fakeJpgBytes);

    const cloudRangeResp = await new Promise((resolve, reject) => {
      const req = http.request(
        `http://127.0.0.1:${appPort}/api/notes/cloud-resource?noteGuid=n1&guid=res_img_1`,
        { headers: { Range: 'bytes=0-3' } },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, range: res.headers['content-range'], buf: Buffer.concat(chunks) }));
        }
      );
      req.on('error', reject);
      req.end();
    });
    assert.strictEqual(cloudRangeResp.status, 206);
    assert.strictEqual(cloudRangeResp.range, `bytes 0-3/${fakeJpgBytes.length}`);
    assert.deepStrictEqual(cloudRangeResp.buf, fakeJpgBytes.subarray(0, 4));

    const openWinFallback = await new Promise((resolve, reject) => {
      const s = JSON.stringify({ guid: 'n1', title: 'Meeting Notes' });
      const r = http.request(
        { hostname: '127.0.0.1', port: appPort, path: '/api/notes/open-window', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) } },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
        }
      );
      r.on('error', reject);
      r.end(s);
    });
    assert.strictEqual(openWinFallback.status, 200);
    assert.strictEqual(openWinFallback.body.native, false);
    assert.strictEqual(openWinFallback.body.url, '/?mode=note-window&guid=n1');

    const openedWindows = [];
    const nativeApp = createAppServer({ callbackPort: 0, onOpenNoteWindow: (opts) => openedWindows.push(opts) });
    const nativePort = await listenWithRetry(nativeApp.server, 0);
    try {
      const openWinNative = await new Promise((resolve, reject) => {
        const s = JSON.stringify({ guid: 'n1', title: 'Meeting Notes' });
        const r = http.request(
          { hostname: '127.0.0.1', port: nativePort, path: '/api/notes/open-window', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) } },
          (res) => {
            let raw = '';
            res.on('data', (c) => (raw += c));
            res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
          }
        );
        r.on('error', reject);
        r.end(s);
      });
      assert.strictEqual(openWinNative.status, 200);
      assert.strictEqual(openWinNative.body.native, true);
      assert.strictEqual(openedWindows.length, 1);
      assert.strictEqual(openedWindows[0].guid, 'n1');
    } finally {
      if (typeof nativeApp.server.closeAllConnections === 'function') nativeApp.server.closeAllConnections();
      await new Promise((r) => nativeApp.server.close(r));
    }

    const hdwHttpResp = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${appPort}/api/notes/hdw-pages?guid=n_hdw`, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
      }).on('error', reject);
    });
    assert.strictEqual(hdwHttpResp.status, 200);
    assert.strictEqual(hdwHttpResp.body.ok, true);
    assert.strictEqual(hdwHttpResp.body.pages.length, 1);

    const hdwBgHttpStatus = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${appPort}${hdwHttpResp.body.pages[0].backgroundUrl}`, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      }).on('error', reject);
    });
    assert.strictEqual(hdwBgHttpStatus, 200);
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
  assert.strictEqual(resolveCalendarColorHex('-12610817'), '#3f92ff');
  assert.strictEqual(resolveCalendarColorHex('-8476161', 2), '#7979D9');
  assert.strictEqual(resolveCalendarColorHex('#ABC'), '#aabbcc');
  assert.strictEqual(formatCalendarDisplayName('Local account', 'Local calendar'), '个人');
  assert.strictEqual(formatCalendarDisplayName('Vivo Days Matter', 'Vivo Days Matter'), '倒数日');
  assert.strictEqual(formatCalendarDisplayName('', 'Custom Team'), 'Custom Team');

  const mockAcc = {
    getRawAccount: () => ({ openId: 'oid_cal', token: 'tok_cal', userId: 'uid_cal', loggedIn: true }),
    buildCookieHeader: () => '',
  };
  const calGuid = '857743208422052290';
  const evGuid1 = '876755975690785345'; // 18-digit Snowflake (> MAX_SAFE_INTEGER)
  const evVer1 = '876755975690785344';
  const createdGuid = '1055570099999999999';
  let cloudMaxVersion = '1055570056945079872';
  const cloudStore = [
    {
      guid: calGuid,
      cloudVersion: '857743208422052289',
      localId: '1_calendar',
      dataClass: 10,
      status: 1,
      moduleData: JSON.stringify({
        displayName: 'Local calendar',
        accountName: 'Local account',
        accountType: 'LOCAL',
        ownerAccout: 'Local account',
        color: '-8476161',
        visible: '1',
      }),
    },
    {
      guid: evGuid1,
      cloudVersion: evVer1,
      localId: '65_event',
      dataClass: 20,
      status: 1,
      moduleData: JSON.stringify({
        calendarId: 1,
        displayName: 'Local calendar',
        accountName: 'Local account',
        color: '-8476161',
        title: '产品评审',
        dtStart: 1765332000000,
        dtEnd: 1765335600000,
        location: '会议室A',
        vivo_insert: 'preserve_me',
      }),
    },
  ];
  let pushedAddCount = 0;
  let pushedUpdateCount = 0;
  let pushedDeleteCount = 0;
  const calReqUrls = [];
  const calMgr = new VivoCalendarManager({
    accountManager: mockAcc,
    requestFn: async ({ url, body }) => {
      calReqUrls.push(url);
      if (url.endsWith('/pullmapping')) {
        return {
          code: 0,
          data: {
            cloudMaxVersion,
            dataList: {
              addList: cloudStore.map((x) => ({ guid: x.guid, dataClass: x.dataClass })),
            },
          },
        };
      }
      if (url.endsWith('/batch/pulldata')) {
        return {
          code: 0,
          data: {
            cloudMaxVersion,
            dataList: {
              addList: cloudStore.map((x) => ({ ...x })),
            },
          },
        };
      }
      if (url.endsWith('/pushdata')) {
        const dl = body.dataList || {};
        const addList = dl.addList || [];
        const updateList = dl.updateList || [];
        const deleteList = dl.deleteList || [];

        const outAdd = [];
        for (const a of addList) {
          pushedAddCount += 1;
          cloudMaxVersion = '1055570056945079900';
          const newItem = { ...a, guid: createdGuid, cloudVersion: cloudMaxVersion };
          cloudStore.push(newItem);
          outAdd.push(newItem);
        }
        const outUpdate = [];
        for (const u of updateList) {
          const idx = cloudStore.findIndex((x) => x.guid === u.guid);
          if (idx < 0 || typeof u.guid !== 'string') {
            return { status: 404, msg: '云端找不到对应数据' };
          }
          pushedUpdateCount += 1;
          cloudMaxVersion = '1055570056945079901';
          cloudStore[idx] = { ...cloudStore[idx], ...u, cloudVersion: cloudMaxVersion };
          outUpdate.push(cloudStore[idx]);
        }
        const outDelete = [];
        for (const d of deleteList) {
          const idx = cloudStore.findIndex((x) => x.guid === d.guid);
          if (idx < 0 || typeof d.guid !== 'string') {
            return { status: 404, msg: '云端找不到对应数据' };
          }
          pushedDeleteCount += 1;
          cloudStore.splice(idx, 1);
          outDelete.push(d);
        }
        return {
          code: 0,
          data: {
            cloudMaxVersion,
            needCloudUpdateLocal: false,
            dataList: { addList: outAdd, updateList: outUpdate, deleteList: outDelete },
          },
        };
      }
      return { code: 0, data: {} };
    },
  });

  // Auto-sync before first save even when caller didn't call syncAll() first
  const createdCalRes = await calMgr.saveEvent({ title: '新会议', dtStart: 1765340000123, dtEnd: 1765343600000, calendarId: calGuid });
  assert.ok(calReqUrls.some((u) => u.includes('/vcalendar/suite/web/calendar/')));
  assert.strictEqual(pushedAddCount, 1);
  assert.strictEqual(createdCalRes.guid, createdGuid);
  assert.strictEqual(calMgr.calendars.length, 1);
  assert.strictEqual(calMgr.calendars[0].friendlyName, '个人');
  assert.strictEqual(calMgr.calendars[0].colorHex, '#7ea9ff');
  const loadedEv1 = calMgr.events.find((e) => e.guid === evGuid1);
  assert.ok(loadedEv1);
  assert.strictEqual(loadedEv1.calendarId, calGuid);
  assert.strictEqual(loadedEv1.friendlyName, '个人');
  assert.strictEqual(loadedEv1.colorHex, '#7ea9ff');
  assert.strictEqual(loadedEv1.title, '产品评审');

  // Update existing 18-digit Snowflake event (exact string guid, preserved moduleData fields)
  await calMgr.saveEvent({ guid: evGuid1, title: '产品评审（已更新）', dtStart: 1765332000456, dtEnd: 1765335600000 });
  assert.strictEqual(pushedUpdateCount, 1);
  const rawAfterUpdate = cloudStore.find((x) => x.guid === evGuid1);
  const modAfterUpdate = JSON.parse(rawAfterUpdate.moduleData);
  assert.strictEqual(modAfterUpdate.vivo_insert, 'preserve_me');
  assert.strictEqual(modAfterUpdate.title, '产品评审（已更新）');

  // Delete 18-digit Snowflake event (must pass exact string guid, not Number())
  await calMgr.deleteEvent(createdGuid);
  assert.strictEqual(pushedDeleteCount, 1);

  const ics = calMgr.exportIcs();
  assert.ok(ics.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.includes('SUMMARY:产品评审（已更新）'));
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

    // Verify UPDATE_STORAGE WS notification updates deviceInfo and broadcasts SSE fm-changed
    let sseBuf = '';
    const sseReq = http.get(`http://127.0.0.1:${appPort}/api/events`, (sseRes) => {
      sseRes.on('data', (chunk) => {
        sseBuf += chunk.toString('utf8');
      });
    });
    await new Promise((r) => setTimeout(r, 60));
    sendWsTextFrame(wsClientSocket, `UPDATE_STORAGE:${JSON.stringify({ availableStorage: '42 GB', availableByte: 45097156608 })}`);
    await new Promise((r) => setTimeout(r, 100));
    sseReq.destroy();
    assert.strictEqual(app.connectors.phone.deviceInfo.availableByte, 45097156608);
    assert.strictEqual(app.connectors.phone.deviceInfo.availableStorage, '42 GB');
    assert.ok(sseBuf.includes('event: fm-changed'));
    assert.ok(sseBuf.includes('"reason":"storage-update"'));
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

async function testTaskRelayEndToEnd() {
  // 1. Unit checks for PC_CONFIG & ADTS framing extraction
  const cfgObj = buildPcConfigPayload({ phoneCall: true, verifyCode: false, notify: true, picture: true }, { clipboardEnabled: true });
  assert.strictEqual(cfgObj.update_place, 'all');
  assert.strictEqual(cfgObj.phoneCall, true);
  assert.strictEqual(cfgObj.verifyCode, false);
  assert.strictEqual(cfgObj.notify, true);
  assert.strictEqual(cfgObj.picture, true);
  assert.strictEqual(cfgObj.clipboard_switch, true);
  assert.strictEqual(cfgObj.brower, false);

  const adtsFrame = Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x01, 0x7f, 0xfc, 0x21, 0x10]); // 11 bytes? length=11
  adtsFrame[3] = 0x80;
  adtsFrame[4] = 0x01; // (1<<3) | 3 = 11 bytes? Let's encode exact 9-byte ADTS frame length: 9 = 0b0000_0001_001 -> b4=0x01, b5=(1<<5)|0x1f=0x3f
  adtsFrame[4] = 0x01;
  adtsFrame[5] = 0x3f;
  const wrappedAdts = Buffer.concat([Buffer.from('FRAME:'), Buffer.from([0x00, 0x00, 0x01, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0x00, 0x01]), adtsFrame]);
  const extracted = extractAdtsPayload(wrappedAdts);
  assert.ok(extracted);
  assert.strictEqual(extracted[0], 0xff);
  assert.strictEqual(extracted[1], 0xf1);
  assert.strictEqual(extracted.length, adtsFrame.length);
  assert.strictEqual(isLikelyImageBuffer(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2, 3, 4, 5, 6, 7])), true);
  assert.strictEqual(isLikelyImageBuffer(Buffer.from('{"code":"9999","msg":"not ready"}')), false);

  // 2. Full mock phone server (10380 HTTP + WS + 10381 telephone_handoff WS)
  const sent10380Msgs = [];
  const sentControlEvents = [];
  const receivedPhoneInputAudio = [];
  const sockets10380 = [];
  const sockets10381 = [];
  let phoneWsSocket = null;
  let phoneAudioOutSocket = null;

  const fakeThumbPng = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const fakeFullPng = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from('fullimage', 'utf8')]);
  const fakeIconPng = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from('icon', 'utf8')]);
  let iconFetchCount = 0;

  // Allocate port pair N and N+1 so conn.port + 1 routes to mockPort10381
  let mock10380Server = null;
  let mock10381Server = null;
  let port10380 = 0;
  let port10381 = 0;

  for (let p = 39100; p < 39500; p += 2) {
    const s1 = http.createServer((req, res) => {
      if (req.url === '/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: '0000', data: { pcSuiteVersionCode: 70007 } }));
        return;
      }
      if (req.url === '/base-info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: '0000',
          data: { mobileDeviceName: 'vivo X300 Pro', deviceType: 'phone', mobileDeviceId: 'dev_relay_1' },
        }));
        return;
      }
      if (req.url.startsWith('/pc/get_notification_icon')) {
        iconFetchCount += 1;
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(fakeIconPng);
        return;
      }
      if (req.url.startsWith('/pc_file_manager/thumb')) {
        if (req.url.includes('IMG_20261214_CAM.jpg')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: '9999', msg: 'thumb not ready' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(fakeThumbPng);
        return;
      }
      if (req.url.startsWith('/download/down_files')) {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(fakeFullPng);
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    const s2 = http.createServer((req, res) => {
      res.writeHead(200);
      res.end('ok');
    });

    try {
      await new Promise((resolve, reject) => {
        s1.once('error', reject);
        s1.listen(p, '127.0.0.1', resolve);
      });
      await new Promise((resolve, reject) => {
        s2.once('error', reject);
        s2.listen(p + 1, '127.0.0.1', resolve);
      });
      mock10380Server = s1;
      mock10381Server = s2;
      port10380 = p;
      port10381 = p + 1;
      break;
    } catch (_) {
      try { s1.close(); } catch (__) {}
      try { s2.close(); } catch (__) {}
    }
  }
  assert.ok(mock10380Server && mock10381Server && port10381 === port10380 + 1);

  mock10380Server.on('upgrade', (req, socket) => {
    sockets10380.push(socket);
    const accept = crypto
      .createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: v1.hc.vivo.com.cn\r\n\r\n`
    );
    phoneWsSocket = socket;
    const pState = { buf: Buffer.alloc(0) };
    socket.on('data', (chunk) => {
      parseWsClientFrames(pState, chunk, (opcode, payload) => {
        if (opcode === 0x1) sent10380Msgs.push(payload.toString('utf8'));
      });
    });
  });

  mock10381Server.on('upgrade', (req, socket) => {
    sockets10381.push(socket);
    const accept = crypto
      .createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: v1.hc.vivo.com.cn\r\n\r\n`
    );
    if (req.url === '/telephone_handoff/output') {
      phoneAudioOutSocket = socket;
    }
    const pState = { buf: Buffer.alloc(0) };
    socket.on('data', (chunk) => {
      parseWsClientFrames(pState, chunk, (opcode, payload) => {
        if (req.url === '/telephone_handoff/control' && opcode === 0x1) {
          const text = payload.toString('utf8');
          sentControlEvents.push(text);
          if (text.startsWith('TELECOM_HANDOFF_EVENT:')) {
            const evt = JSON.parse(text.slice('TELECOM_HANDOFF_EVENT:'.length));
            if (evt.id === HANDOFF_PC_ACTION.CHECK_CALL_STATE) {
              sendWsTextFrame(socket, `TELECOM_HANDOFF_EVENT:${JSON.stringify({ id: TELECOM_EVENT.CHECK_CALL_STATE, action: 'phone_to_pc_data_event', text: '2' })}`);
            }
          }
        } else if (req.url === '/telephone_handoff/input' && opcode === 0x2) {
          receivedPhoneInputAudio.push(Buffer.from(payload));
        }
      });
    });
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-relay-test-'));
  let clipboardText = '';
  let clipboardImageBuf = null;
  const app = createAppServer({
    callbackPort: 0,
    relayConfigPath: path.join(tmpDir, 'relay-config.json'),
    pictureThumbDelayMs: 10,
    clipboardAdapter: {
      readText: () => clipboardText,
      writeText: (t) => { clipboardText = String(t); return true; },
      writeImage: (buf) => { clipboardImageBuf = Buffer.from(buf); return true; },
    },
  });
  // Point default receive directory inside tmpDir by calling /api/fm/receive-config below
  await app.callbackServer.start();
  const appPort = await listenWithRetry(app.server, 0);

  const reqJson = (method, reqPath, body = null) => new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : '';
    const r = http.request({
      hostname: '127.0.0.1',
      port: appPort,
      path: reqPath,
      method,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        let data = raw;
        if (String(res.headers['content-type'] || '').includes('application/json')) {
          data = JSON.parse(raw.toString('utf8'));
        }
        resolve({ statusCode: res.statusCode, headers: res.headers, data });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });

  let clientAudioWs = null;
  try {
    await reqJson('POST', '/api/fm/receive-config', { saveDir: path.join(tmpDir, 'recv') });

    // Connect phone to mock 10380 server -> PC_CONFIG should be pushed within ~300ms
    const conn = app.registry.get('phone');
    await conn.connect({ mode: 'lan', ip: '127.0.0.1', port: port10380, preferredScheme: 'http' });
    await new Promise((r) => setTimeout(r, 420));
    const pcCfgMsg = sent10380Msgs.find((m) => m.startsWith('PC_CONFIG:'));
    assert.ok(pcCfgMsg, 'expected PC_CONFIG: after connect');
    const parsedCfg = JSON.parse(pcCfgMsg.slice('PC_CONFIG:'.length));
    assert.strictEqual(parsedCfg.phoneCall, true);
    assert.strictEqual(parsedCfg.verifyCode, true);
    assert.strictEqual(parsedCfg.notify, true);
    assert.strictEqual(parsedCfg.picture, true);
    assert.strictEqual(parsedCfg.clipboard_switch, true, 'expected PC_CONFIG clipboard_switch to be true after backend auto-enable');
    assert.strictEqual(app.clipboardSync.getStatus().slots.phone.enabled, true, 'expected clipboard sync auto-enabled on connect');
    assert.ok(sent10380Msgs.includes('RELAY_CONNECT_STATUS:0'), 'expected RELAY_CONNECT_STATUS:0 sent on backend auto-enable');

    // 3. Test Verification Code Relay + auto-copy + echo suppression + SMS notification dedupe
    app.clipboardSync.setSlotEnabled('phone', true);
    sent10380Msgs.length = 0;
    sendWsTextFrame(phoneWsSocket, 'NOTIFY_RECEIVED_SMS_CODE:{"smsCode":"648291","smsSign":"招商银行"}');
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(clipboardText, '648291');
    // Wait > pollInterval (600ms) and ensure 648291 was NOT echoed back as CLIPBOARD_TEXT:
    await new Promise((r) => setTimeout(r, 700));
    assert.ok(!sent10380Msgs.some((m) => m === 'CLIPBOARD_TEXT:648291'), 'auto-copied SMS code must not echo to phone');

    // Duplicate SMS notification carrying the same code should be suppressed
    sendWsTextFrame(phoneWsSocket, 'NOTIFY_CLIENT_RECEIVED_NOTIFICATION:{"appName":"短信","packageName":"com.android.mms","title":"招商银行","content":"验证码648291，请勿泄露","pendingIntentId":"sms-dup"}');
    await new Promise((r) => setTimeout(r, 60));
    let stRes = await reqJson('GET', '/api/relay/status');
    assert.strictEqual(stRes.data.history.filter((h) => h.type === 'notification').length, 0);

    // 4. Test Notification Relay + icon caching + click feedback
    sendWsTextFrame(phoneWsSocket, 'NOTIFY_CLIENT_RECEIVED_NOTIFICATION:{"appName":"微信","packageName":"com.tencent.mm","title":"张三","content":"晚上一起吃饭吗","pendingIntentId":"wx_intent_99"}');
    await new Promise((r) => setTimeout(r, 80));
    stRes = await reqJson('GET', '/api/relay/status');
    const notifItem = stRes.data.history.find((h) => h.type === 'notification');
    assert.ok(notifItem && notifItem.hasIcon);
    assert.strictEqual(iconFetchCount, 1);

    const iconRes = await reqJson('GET', '/api/relay/icon/com.tencent.mm');
    assert.strictEqual(iconRes.statusCode, 200);
    assert.ok(Buffer.isBuffer(iconRes.data) && iconRes.data.equals(fakeIconPng));

    const clickRes = await reqJson('POST', '/api/relay/notification/click', { id: notifItem.id });
    assert.strictEqual(clickRes.statusCode, 200);
    assert.ok(sent10380Msgs.includes('PC_CLICK_NOTIFICATION:wx_intent_99'));

    // 4b. Duplicate notification from pad merges into the existing phone notification
    const padConn = app.registry.get('pad');
    padConn.status = 'connected';
    padConn.deviceInfo = { mobileDeviceName: 'iQOO Pad5 Pro', deviceType: 'pad' };
    const padSentMsgs = [];
    padConn.sendWsMessage = (m) => padSentMsgs.push(m);

    await app.taskRelay.handleDeviceMessage(
      'pad',
      padConn,
      'NOTIFY_CLIENT_RECEIVED_NOTIFICATION:{"appName":"微信","packageName":"com.tencent.mm","title":"张三","content":"晚上一起吃饭吗","pendingIntentId":"wx_pad_99"}'
    );
    await new Promise((r) => setTimeout(r, 80));
    stRes = await reqJson('GET', '/api/relay/status');
    const allNotifs = stRes.data.history.filter((h) => h.type === 'notification');
    assert.strictEqual(allNotifs.length, 1, 'identical phone + pad notifications must merge into one item');
    assert.strictEqual(allNotifs[0].id, notifItem.id);
    assert.strictEqual(allNotifs[0].deviceCount, 2);
    assert.ok(allNotifs[0].deviceName.includes('vivo X300 Pro') && allNotifs[0].deviceName.includes('iQOO Pad5 Pro'));

    // 4c. Per-device toggle disables pad relay and pushes PC_CONFIG with notify:false
    const togRes = await reqJson('POST', '/api/relay/device-toggle', { slot: 'pad', enabled: false });
    assert.strictEqual(togRes.statusCode, 200);
    assert.strictEqual(togRes.data.config.deviceEnabled.pad, false);
    assert.ok(padSentMsgs.some((m) => m.startsWith('PC_CONFIG:') && m.includes('"notify":false')));
    const ignoredPad = app.taskRelay.handleDeviceMessage(
      'pad',
      padConn,
      'NOTIFY_CLIENT_RECEIVED_NOTIFICATION:{"appName":"微信","packageName":"com.tencent.mm","title":"李四","content":"不应该弹出","pendingIntentId":"wx_pad_ignored"}'
    );
    assert.strictEqual(ignoredPad, false);
    padConn.status = 'disconnected';
    padConn.deviceInfo = null;

    // 5. Test Picture Relay + thumbnail + copy + save
    sendWsTextFrame(phoneWsSocket, 'picture:{"path":"/storage/emulated/0/Pictures/Screenshots/Screenshot_20261214.png","type":1,"size":102400,"width":1260,"height":2800,"isLivePhoto":false}');
    await new Promise((r) => setTimeout(r, 120));
    stRes = await reqJson('GET', '/api/relay/status');
    const picItem = stRes.data.history.find((h) => h.type === 'picture');
    assert.ok(picItem);
    assert.strictEqual(picItem.kindLabel, '手机截屏');

    const thumbRes = await reqJson('GET', `/api/relay/picture/${encodeURIComponent(picItem.id)}/thumb`);
    assert.strictEqual(thumbRes.statusCode, 200);
    assert.ok(thumbRes.data.equals(fakeThumbPng));

    const copyPicRes = await reqJson('POST', `/api/relay/picture/${encodeURIComponent(picItem.id)}/copy`, {});
    assert.strictEqual(copyPicRes.statusCode, 200);
    assert.ok(clipboardImageBuf && clipboardImageBuf.equals(fakeFullPng));

    const savePicRes = await reqJson('POST', `/api/relay/picture/${encodeURIComponent(picItem.id)}/save`, {});
    assert.strictEqual(savePicRes.statusCode, 200);
    assert.ok(fs.existsSync(savePicRes.data.savedPath));
    assert.ok(fs.readFileSync(savePicRes.data.savedPath).equals(fakeFullPng));

    // 5b. Camera photo whose /thumb returns HTTP 200 JSON error falls back cleanly to /download/down_files
    sendWsTextFrame(phoneWsSocket, 'picture:{"path":"/storage/emulated/0/DCIM/Camera/IMG_20261214_CAM.jpg","type":0,"size":204800,"width":3000,"height":4000,"isLivePhoto":false}');
    await new Promise((r) => setTimeout(r, 1300));
    stRes = await reqJson('GET', '/api/relay/status');
    const camItem = stRes.data.history.find((h) => h.type === 'picture' && h.fileName === 'IMG_20261214_CAM.jpg');
    assert.ok(camItem);
    assert.strictEqual(camItem.kindLabel, '手机拍照');
    const camThumbRes = await reqJson('GET', `/api/relay/picture/${encodeURIComponent(camItem.id)}/thumb`);
    assert.strictEqual(camThumbRes.statusCode, 200);
    assert.ok(camThumbRes.data.equals(fakeFullPng));

    // 6. Test Phone Call Relay (TELECOM_INFO -> control channel -> answer/mute/audio bridge -> hangup)
    sendWsTextFrame(phoneWsSocket, 'TELECOM_INFO:{"number":"13800138000","name":"测试来电","location":"北京","sim":1,"callState":2,"isMuted":false}');
    await new Promise((r) => setTimeout(r, 120));
    stRes = await reqJson('GET', '/api/relay/status');
    assert.ok(stRes.data.activeCalls.phone && stRes.data.activeCalls.phone.callState === CALL_STATE.RINGING);

    // Answer call
    const ansRes = await reqJson('POST', '/api/relay/call/action', { slot: 'phone', action: 'answer' });
    assert.strictEqual(ansRes.statusCode, 200);
    assert.strictEqual(ansRes.data.call.callState, CALL_STATE.ACTIVE);
    assert.ok(sentControlEvents.some((e) => e.includes(`"id":${HANDOFF_PC_ACTION.ACCEPT}`)));

    // Mute call
    const muteRes = await reqJson('POST', '/api/relay/call/action', { slot: 'phone', action: 'mute', muted: true });
    assert.strictEqual(muteRes.statusCode, 200);
    assert.ok(sentControlEvents.some((e) => e.includes(`"id":${HANDOFF_PC_ACTION.MUTE}`) && e.includes('"text":"true"')));

    // Audio WS bridge (/api/relay/call/audio -> 10381 /telephone_handoff/output & /input)
    clientAudioWs = new SimpleWebSocket(`ws://127.0.0.1:${appPort}/api/relay/call/audio?slot=phone`, [], { timeout: 4000 });
    await new Promise((resolve, reject) => {
      clientAudioWs.once('open', resolve);
      clientAudioWs.once('error', reject);
    });
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(phoneAudioOutSocket, 'expected upstream /telephone_handoff/output connection');

    const audioOutPromise = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout waiting for ADTS frame')), 3000);
      clientAudioWs.once('message', (msg) => {
        clearTimeout(t);
        resolve(msg);
      });
    });
    // Send binary WS frame from phone output socket wrapped with FRAME:
    const payloadOut = wrappedAdts;
    const outHdr = Buffer.from([0x82, payloadOut.length]);
    phoneAudioOutSocket.write(Buffer.concat([outHdr, payloadOut]));
    const clientReceivedAdts = await audioOutPromise;
    assert.ok(Buffer.isBuffer(clientReceivedAdts) && clientReceivedAdts.equals(adtsFrame));

    // Send mic ADTS frame from client -> phone input socket
    clientAudioWs.send(adtsFrame);
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(receivedPhoneInputAudio.some((b) => b.equals(adtsFrame)));

    // Hangup call
    const hangRes = await reqJson('POST', '/api/relay/call/action', { slot: 'phone', action: 'hangup' });
    assert.strictEqual(hangRes.statusCode, 200);
    assert.strictEqual(hangRes.data.call.ended, true);
    assert.ok(sentControlEvents.some((e) => e.includes(`"id":${HANDOFF_PC_ACTION.DISCOUNT}`)));

    // 7. Update relay config via POST /api/relay/config
    sent10380Msgs.length = 0;
    const cfgRes = await reqJson('POST', '/api/relay/config', { notify: false });
    assert.strictEqual(cfgRes.statusCode, 200);
    assert.strictEqual(cfgRes.data.config.notify, false);
    assert.ok(sent10380Msgs.some((m) => m.startsWith('PC_CONFIG:') && m.includes('"notify":false')));

    // 8. Delete single history item & clear all history
    const beforeDelCount = (await reqJson('GET', '/api/relay/status')).data.history.length;
    assert.ok(beforeDelCount >= 2);
    const delRes = await reqJson('POST', '/api/relay/history/delete', { id: notifItem.id });
    assert.strictEqual(delRes.statusCode, 200);
    assert.strictEqual(delRes.data.history.length, beforeDelCount - 1);
    assert.ok(!delRes.data.history.some((h) => h.id === notifItem.id));

    const clrRes = await reqJson('POST', '/api/relay/history/clear', {});
    assert.strictEqual(clrRes.statusCode, 200);
    assert.strictEqual(clrRes.data.history.length, 0);

    // 9. Verify autoClipboardSync preference controls backend auto-enable on connect & retroactive enable
    const prefOff = await reqJson('POST', '/api/app/prefs', { autoClipboardSync: false });
    assert.strictEqual(prefOff.statusCode, 200);
    assert.strictEqual(prefOff.data.prefs.autoClipboardSync, false);
    await conn.disconnect(true);
    app.clipboardSync.setSlotEnabled('phone', false);
    assert.strictEqual(app.clipboardSync.getStatus().slots.phone.enabled, false);
    await conn.connect({ mode: 'lan', ip: '127.0.0.1', port: port10380, preferredScheme: 'http' });
    assert.strictEqual(app.clipboardSync.getStatus().slots.phone.enabled, false, 'clipboard sync must stay off when autoClipboardSync is false');
    const prefOn = await reqJson('POST', '/api/app/prefs', { autoClipboardSync: true });
    assert.strictEqual(prefOn.statusCode, 200);
    assert.strictEqual(prefOn.data.prefs.autoClipboardSync, true);
    assert.strictEqual(app.clipboardSync.getStatus().slots.phone.enabled, true, 'enabling autoClipboardSync must activate already-connected devices');
  } finally {
    if (clientAudioWs) clientAudioWs.close();
    app.taskRelay.stop();
    app.clipboardSync.stop();
    await app.registry.get('phone').disconnect(true).catch(() => {});
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    for (const s of [...sockets10380, ...sockets10381]) if (!s.destroyed) s.destroy();
    if (mock10380Server) {
      if (typeof mock10380Server.closeAllConnections === 'function') mock10380Server.closeAllConnections();
      await new Promise((r) => mock10380Server.close(r));
    }
    if (mock10381Server) {
      if (typeof mock10381Server.closeAllConnections === 'function') mock10381Server.closeAllConnections();
      await new Promise((r) => mock10381Server.close(r));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testKeyMouseCoordinationEndToEnd() {
  const sent10380Msgs = [];
  let phoneWsSocket = null;
  const sockets10380 = [];

  const mock10380Server = http.createServer((req, res) => {
    if (req.url === '/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: '0000', data: { pcSuiteVersionCode: 70007 } }));
      return;
    }
    if (req.url === '/base-info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        code: '0000',
        data: { mobileDeviceName: 'vivo X300 Pro', deviceType: 'phone', mobileDeviceId: 'dev_km_1', screenWidth: 1260, screenHeight: 2800 },
      }));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolve) => mock10380Server.listen(0, '127.0.0.1', resolve));
  const port10380 = mock10380Server.address().port;

  let nextBizResponse = { keyMouseCooperationInService: true, showWindow: '' };
  mock10380Server.on('upgrade', (req, socket) => {
    sockets10380.push(socket);
    const accept = crypto
      .createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: v1.hc.vivo.com.cn\r\n\r\n`
    );
    phoneWsSocket = socket;
    const pState = { buf: Buffer.alloc(0) };
    socket.on('data', (chunk) => {
      parseWsClientFrames(pState, chunk, (opcode, payload) => {
        if (opcode !== 0x1) return;
        const text = payload.toString('utf8');
        sent10380Msgs.push(text);
        if (text.startsWith('SHADOW_LIKE:')) {
          const parsed = JSON.parse(text.slice('SHADOW_LIKE:'.length));
          if (parsed.type === 'startup') {
            sendWsTextFrame(
              socket,
              `SHADOW_LIKE:${JSON.stringify({
                type: 'startup',
                data: {
                  shadowLikeEnable: true,
                  mobileDeviceInfo: {
                    mobileDeviceId: 'km_phone_1',
                    mobileDeviceName: 'vivo X300 Pro',
                    deviceType: 'phone',
                  },
                  appInfo: [
                    { appName: 'anywhere_control', port: 8903, isSupported: true },
                    { appName: 'super_clipboard', port: 8903, isSupported: true },
                  ],
                },
              })}`
            );
          }
        }
      });
    });
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-km-test-'));
  const app = createAppServer({
    callbackPort: 0,
    relayConfigPath: path.join(tmpDir, 'relay-config.json'),
    keyMouseOptions: {
      exePath: process.execPath,
      configPath: path.join(tmpDir, 'keymouse-positions.json'),
      getPrimaryScreenSize: () => ({ width: 2560, height: 1440 }),
      accountManager: {
        getPublicAccount: () => ({ loggedIn: true, openId: 'open_km_test_1', nickName: '测试账号' }),
      },
    },
    clipboardAdapter: {
      readText: () => '',
      writeText: () => true,
      writeImage: () => true,
    },
  });

  const cbStatus = await app.callbackServer.start();
  const appPort = await listenWithRetry(app.server, 0);

  const reqJson = (method, reqPath, body = null) => new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : '';
    const r = http.request({
      hostname: '127.0.0.1',
      port: appPort,
      path: reqPath,
      method,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        resolve({ statusCode: res.statusCode, data: JSON.parse(raw.toString('utf8')) });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });

  let mockRelayWs = null;
  const relayRecv = [];
  try {
    // 1. Connect mock vivorelay to 9199 callback server WS IPC
    mockRelayWs = new SimpleWebSocket(
      `ws://127.0.0.1:${cbStatus.port}/keyboardMouseCoordination?hashId=keyboardMouseCoordination`
    );

    mockRelayWs.on('message', (txt) => {
      relayRecv.push(txt);
      if (txt.startsWith('command:')) {
        const pkt = JSON.parse(txt.slice('command:'.length));
        if (pkt.name === 'on_mobile_device_connected') {
          mockRelayWs.send(`receipt:${JSON.stringify({ msgId: pkt.msgId, payload: JSON.stringify({ error: '', errCode: 0, data: true }) })}`);
        }
      } else if (txt.startsWith('msg:')) {
        const pkt = JSON.parse(txt.slice('msg:'.length));
        if (pkt.name === 'bizAction') {
          const p = JSON.parse(pkt.payload);
          const action = p.keyMouseCooperation && p.keyMouseCooperation.action;
          const resp = action === 'close'
            ? { mobileDeviceId: p.mobileDeviceId, keyMouseCooperationInService: false, showWindow: '' }
            : { mobileDeviceId: p.mobileDeviceId, ...nextBizResponse };
          mockRelayWs.send(`msg:${JSON.stringify({
            deviceId: p.mobileDeviceId,
            name: 'bizActionResult',
            msgId: `res-${Date.now()}`,
            payload: JSON.stringify(resp),
          })}`);
        } else if (pkt.name === 'on_dailog_show_and_select') {
          const p = JSON.parse(pkt.payload);
          if (p.userSelect === 'startupKeymouseCooperation') {
            mockRelayWs.send(`msg:${JSON.stringify({
              deviceId: p.mobileDeviceId,
              name: 'bizActionResult',
              msgId: `dlg-res-${Date.now()}`,
              payload: JSON.stringify({ mobileDeviceId: p.mobileDeviceId, keyMouseCooperationInService: true, showWindow: '' }),
            })}`);
          }
        }
      }
    });

    await new Promise((resolve, reject) => {
      mockRelayWs.once('open', resolve);
      mockRelayWs.once('error', reject);
    });

    // 2. Verify on_startup_paraments received
    await new Promise((r) => setTimeout(r, 80));
    const startupMsg = relayRecv.find((m) => m.startsWith('msg:') && m.includes('on_startup_paraments'));
    assert.ok(startupMsg, 'expected on_startup_paraments');
    const startupPayload = JSON.parse(JSON.parse(startupMsg.slice('msg:'.length)).payload);
    assert.strictEqual(startupPayload.key.length, 32);
    assert.strictEqual(startupPayload.iv.length, 16);
    assert.ok(startupPayload.pcDeviceId);
    assert.ok(startupPayload.vdfsPath && startupPayload.vdfsPath.includes('VDFS'));
    assert.strictEqual(startupPayload.nickName, '测试账号');

    // 3. Verify heartbeat -> receipt
    mockRelayWs.send('heartbeat:{"msgId":"hb-1"}');
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(relayRecv.includes('receipt:{"msgId":"hb-1"}'), 'expected heartbeat receipt');

    // 4. Verify command: getPcState RPC
    mockRelayWs.send(`command:${JSON.stringify({ deviceId: '', name: 'getPcState', msgId: 'rpc-pc-1', payload: '{}' })}`);
    await new Promise((r) => setTimeout(r, 50));
    const rpcReceipt = relayRecv.find((m) => m.startsWith('receipt:') && m.includes('rpc-pc-1'));
    assert.ok(rpcReceipt, 'expected getPcState receipt');
    const rpcInner = JSON.parse(JSON.parse(rpcReceipt.slice('receipt:'.length)).payload);
    assert.strictEqual(rpcInner.errCode, 0);
    assert.strictEqual(rpcInner.data.pcInfo.key, startupPayload.key);
    assert.strictEqual(rpcInner.data.pcInfo.nickName, '测试账号');

    // 5. Connect mock 10380 phone and start KeyMouse coordination
    const conn = app.registry.get('phone');
    await conn.connect({ mode: 'lan', ip: '127.0.0.1', port: port10380, preferredScheme: 'http' });
    app.clipboardSync.setSlotEnabled('phone', true);

    relayRecv.length = 0;
    const startRes = await reqJson('POST', '/api/keymouse/start', { slot: 'phone' });
    assert.strictEqual(startRes.statusCode, 200);
    assert.strictEqual(startRes.data.ok, true);
    assert.strictEqual(startRes.data.started, true);
    assert.strictEqual(startRes.data.active, true);
    assert.ok(sent10380Msgs.some((m) => m.startsWith('SHADOW_LIKE:') && m.includes('"type":"ready"') && m.includes('"relay":true')));
    const startupShadowMsg = sent10380Msgs.find((m) => m.startsWith('SHADOW_LIKE:') && m.includes('"type":"startup"'));
    assert.ok(startupShadowMsg, 'expected SHADOW_LIKE:startup sent to device');
    const startupShadowData = JSON.parse(startupShadowMsg.slice('SHADOW_LIKE:'.length));
    assert.strictEqual(startupShadowData.data.pcInfo.accountOpenId, 'open_km_test_1');
    assert.strictEqual(startupShadowData.data.pcInfo.accountName, '测试账号');
    const autoPosMsg = relayRecv.find((m) => m.startsWith('msg:') && m.includes('on_position_info_changed'));
    assert.ok(autoPosMsg, 'expected automatic on_position_info_changed immediately after start()');
    const autoPosArr = JSON.parse(JSON.parse(autoPosMsg.slice('msg:'.length)).payload);
    assert.strictEqual(autoPosArr.length, 2);
    assert.strictEqual(autoPosArr[0].deviceType, DEVICE_TYPES.PC);
    assert.strictEqual(autoPosArr[1].deviceType, DEVICE_TYPES.PHONE);
    assert.strictEqual(autoPosArr[1].isAwcEnable, true);

    // 6. Verify on_relay_connect_status -> RELAY_CONNECT_STATUS:1 + clipboard suppression
    sent10380Msgs.length = 0;
    mockRelayWs.send(`msg:${JSON.stringify({
      deviceId: 'km_phone_1',
      name: 'on_relay_connect_status',
      msgId: 'rcs-1',
      payload: JSON.stringify({ isConnected: true, mobileDeviceId: 'km_phone_1' }),
    })}`);
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(sent10380Msgs.includes('RELAY_CONNECT_STATUS:1'), 'expected RELAY_CONNECT_STATUS:1');
    assert.strictEqual(app.clipboardSync.isRelayConnected('phone'), true);

    // 7. Verify POST /api/keymouse/positions updates layout and sends on_position_info_changed
    relayRecv.length = 0;
    const posRes = await reqJson('POST', '/api/keymouse/positions', { order: ['phone', 'pc'] });
    assert.strictEqual(posRes.statusCode, 200);
    const posEvt = relayRecv.find((m) => m.startsWith('msg:') && m.includes('on_position_info_changed'));
    assert.ok(posEvt, 'expected on_position_info_changed');
    const posArr = JSON.parse(JSON.parse(posEvt.slice('msg:'.length)).payload);
    assert.strictEqual(posArr[0].deviceType, DEVICE_TYPES.PHONE);
    assert.strictEqual(posArr[0].x, 0);
    assert.strictEqual(posArr[1].deviceType, DEVICE_TYPES.PC);
    assert.strictEqual(posArr[1].x, 1);

    // 8. Stop (verify position update) and test conflict dialog flow (ok:true prevents HTTP 200 error in UI)
    relayRecv.length = 0;
    await reqJson('POST', '/api/keymouse/stop', { slot: 'phone' });
    const stopPosMsg = [...relayRecv].reverse().find((m) => m.startsWith('msg:') && m.includes('on_position_info_changed'));
    assert.ok(stopPosMsg, 'expected on_position_info_changed on stop()');
    const stopPosArr = JSON.parse(JSON.parse(stopPosMsg.slice('msg:'.length)).payload);
    assert.strictEqual(stopPosArr.length, 1);
    assert.strictEqual(stopPosArr[0].deviceType, DEVICE_TYPES.PC);

    nextBizResponse = { keyMouseCooperationInService: false, showWindow: DIALOG_TYPES.NEED_CLOSE_OTHER };
    const conflictRes = await reqJson('POST', '/api/keymouse/start', { slot: 'phone' });
    assert.strictEqual(conflictRes.statusCode, 200);
    assert.strictEqual(conflictRes.data.ok, true);
    assert.strictEqual(conflictRes.data.started, false);
    assert.strictEqual(conflictRes.data.active, false);
    assert.strictEqual(conflictRes.data.showWindow, DIALOG_TYPES.NEED_CLOSE_OTHER);
    assert.ok(conflictRes.data.dialog && conflictRes.data.dialog.confirmMsg === 'startupKeymouseCooperation');

    const dlgRes = await reqJson('POST', '/api/keymouse/dialog-select', {
      slot: 'phone',
      dialogName: DIALOG_TYPES.NEED_CLOSE_OTHER,
      userSelect: 'startupKeymouseCooperation',
    });
    assert.strictEqual(dlgRes.statusCode, 200);
    assert.strictEqual(dlgRes.data.ok, true);
    assert.strictEqual(dlgRes.data.started, true);
    assert.strictEqual(dlgRes.data.active, true);

    // 9. Verify on_state_changed updates active state
    mockRelayWs.send(`msg:${JSON.stringify({
      deviceId: 'km_phone_1',
      name: 'on_state_changed',
      msgId: 'st-off',
      payload: JSON.stringify({ mobileDeviceId: 'km_phone_1', keyMouseCooperation: { inService: false } }),
    })}`);
    await new Promise((r) => setTimeout(r, 60));
    const statusAfter = await reqJson('GET', '/api/keymouse/status');
    assert.strictEqual(statusAfter.data.keyMouse.slots.phone.active, false);

    // 10. Disconnect phone -> on_mobile_device_disconnected + clipboard relay cleared
    relayRecv.length = 0;
    await conn.disconnect(true);
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(relayRecv.some((m) => m.startsWith('msg:') && m.includes('on_mobile_device_disconnected')));
    assert.strictEqual(app.clipboardSync.isRelayConnected('phone'), false);

    // 11. Verify _waitBizActionResult timeout diagnostics distinguish missing 8904 relay handshake
    app.keyMouse.slots.phone = { ...(app.keyMouse.slots.phone || {}), relayConnected: false };
    await assert.rejects(
      () => app.keyMouse._waitBizActionResult('phone', 'km_phone_1', 40),
      /8904/
    );
    app.keyMouse.slots.phone.relayConnected = true;
    await assert.rejects(
      () => app.keyMouse._waitBizActionResult('phone', 'km_phone_1', 40),
      /等待键鼠协同开关结果超时/
    );
    app.keyMouse.slots.phone.relayConnected = false;
  } finally {
    if (mockRelayWs) mockRelayWs.close();
    await app.keyMouse.stopProcess().catch(() => {});
    app.taskRelay.stop();
    app.clipboardSync.stop();
    await app.registry.get('phone').disconnect(true).catch(() => {});
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    for (const s of sockets10380) if (!s.destroyed) s.destroy();
    if (typeof mock10380Server.closeAllConnections === 'function') mock10380Server.closeAllConnections();
    await new Promise((r) => mock10380Server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testVivoEsAuthServerAndSignedRpc() {
  const pipeName =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\vivo_auth_server_test_${process.pid}_${Date.now()}`
      : path.join(os.tmpdir(), `vivo_auth_server_test_${process.pid}_${Date.now()}.sock`);
  const authServer = new VivoEsAuthServer({ pipeName, port: 0, appVersion: '7.2.1' });

  let mockEs = null;
  let pipeSock = null;
  const fetchJson = (url, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(url, { method: 'GET', headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
          });
        });
      });
      req.on('error', reject);
      req.end();
    });

  try {
    const info = await authServer.start();
    assert.ok(info.port > 0);
    assert.strictEqual(info.pipeReady, true);
    const masterKey = authServer.getMasterKey();
    assert.strictEqual(masterKey.length, 64);

    // 1. Named pipe handshake & ping ack
    const pipeResult = await new Promise((resolve, reject) => {
      const sock = net.connect(pipeName);
      pipeSock = sock;
      let acc = '';
      let sentPing = false;
      const timer = setTimeout(() => reject(new Error('pipe test timeout')), 4000);
      sock.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      sock.on('data', (chunk) => {
        acc += chunk.toString('utf8');
        if (!sentPing && acc.includes(':===ack===')) {
          sentPing = true;
          const banner = acc.slice(0, acc.indexOf(':===ack==='));
          sock.write('ping');
          acc = acc.slice(acc.indexOf(':===ack===') + ':===ack==='.length);
          sock._banner = banner;
        } else if (sentPing && acc.includes('data:ping:===ack===')) {
          clearTimeout(timer);
          resolve({ banner: sock._banner, echo: acc });
        }
      });
    });
    assert.strictEqual(pipeResult.banner, `1.1.0:trusted:${masterKey}:${info.port}`);
    if (pipeSock) {
      pipeSock.destroy();
      pipeSock = null;
    }

    // 2. /health check
    const health = await fetchJson(`http://127.0.0.1:${info.port}/health`);
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.body.status, 'ok');
    assert.strictEqual(health.body.version, '1.1.0');
    assert.strictEqual(health.body.port, info.port);
    assert.strictEqual(health.body.masterKeyHash, authServer.getMasterKeyHash());

    // 3. /token/create auth & legacy port suffix compat
    const badTok = await fetchJson(`http://127.0.0.1:${info.port}/token/create`, {
      Authorization: 'Bearer wrong-key',
    });
    assert.strictEqual(badTok.status, 401);

    const goodTok = await fetchJson(`http://127.0.0.1:${info.port}/token/create`, {
      Authorization: `Bearer ${masterKey}`,
    });
    assert.strictEqual(goodTok.status, 200);
    assert.strictEqual(goodTok.body.code, 0);
    assert.strictEqual(String(goodTok.body.data.token).length, 64);

    const legacyTok = await fetchJson(`http://127.0.0.1:${info.port}/token/create`, {
      Authorization: `Bearer ${masterKey}:${info.port}`,
    });
    assert.strictEqual(legacyTok.status, 200);
    assert.strictEqual(legacyTok.body.code, 0);

    // 4. VivoEsBridge attaches HMAC credential & auto-refreshes via updateAuthStatus on 401
    const seenEvents = [];
    let scanCount = 0;
    mockEs = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const frame = decodeEsFrame(Buffer.concat(chunks).toString('utf8'));
        seenEvents.push({ event: frame.event, auth: req.headers.authorization || '' });

        if (frame.event === 'updateAuthStatus') {
          const out = encodeEsFrame({ error: 0 });
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(out);
          return;
        }

        const check = authServer.verifyCredential(req.headers.authorization || '');
        if (!check.ok) {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(encodeEsFrame({ code: 401, error: check.error }));
          return;
        }

        if (frame.event === 'preconnect_startScan') {
          scanCount += 1;
          if (scanCount === 1) {
            // Force one 401 invalid-hmac to exercise updateAuthStatus + retry
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end(encodeEsFrame({ code: 401, error: 'invalid-hmac' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(
            encodeEsFrame({
              error: 0,
              data: [{ deviceId: 'dev_9197_auth', deviceName: 'X300 Pro', deviceType: 1, connectType: 'BLE' }],
            })
          );
          return;
        }

        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(encodeEsFrame({ error: 0, data: { wlan: true, wlan_enable: true, ble: true, ble_enable: true } }));
      });
    });
    await new Promise((r) => mockEs.listen(0, '127.0.0.1', r));
    const esPort = mockEs.address().port;

    const bridge = new VivoEsBridge(`http://127.0.0.1:${esPort}/`, { authServer });
    const adapter = await bridge.queryAdapter();
    assert.strictEqual(adapter.available, true);
    assert.strictEqual(adapter.serviceReachable, true);

    const devices = await bridge.scanPreconnect();
    assert.strictEqual(devices.length, 1);
    assert.strictEqual(devices[0].deviceId, 'dev_9197_auth');
    assert.ok(seenEvents.some((e) => e.event === 'updateAuthStatus'));

    // 5. ServiceManager treats 401 serviceReachable as external without spawning bundled exe
    const bridgeNoAuth = new VivoEsBridge(`http://127.0.0.1:${esPort}/`);
    const qa401 = await bridgeNoAuth.queryAdapter();
    assert.strictEqual(qa401.available, false);
    assert.strictEqual(qa401.serviceReachable, true);
    assert.strictEqual(qa401.authError, 'no-credential');

    const tmpFakeExe = path.join(os.tmpdir(), `fake-vivoes-${Date.now()}.exe`);
    fs.writeFileSync(tmpFakeExe, '');
    try {
      const svcMgr = new VivoEsServiceManager(tmpFakeExe);
      const ens = await svcMgr.ensureRunning(bridgeNoAuth);
      assert.strictEqual(ens.running, true);
      assert.strictEqual(ens.mode, 'external');
    } finally {
      try {
        fs.unlinkSync(tmpFakeExe);
      } catch (_) {}
    }
  } finally {
    if (pipeSock) {
      try {
        pipeSock.destroy();
      } catch (_) {}
    }
    if (mockEs) {
      await new Promise((r) => mockEs.close(r));
    }
    await authServer.stop();
  }
}

async function testNoteContinuityProtocol() {
  const sentWs = [];
  const requestedDownloads = [];
  const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const mockServer = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/download/down_files') {
      const p = u.searchParams.get('path') || '';
      const cmd = u.searchParams.get('cmd') || '';
      const srctype = u.searchParams.get('srctype') || '';
      requestedDownloads.push({ path: p, cmd, srctype, token: req.headers.newtoken || '' });
      const body = p.endsWith('.png') ? pngBytes : jpegBytes;
      res.writeHead(200, {
        'Content-Type': p.endsWith('.png') ? 'image/png' : 'image/jpeg',
        'Content-Disposition': `attachment; filename="${path.basename(p)}"`,
      });
      res.end(body);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => mockServer.listen(0, '127.0.0.1', r));
  const port = mockServer.address().port;

  class MockConn extends EventEmitter {
    constructor() {
      super();
      this.status = 'connected';
      this.scheme = 'http';
      this.ip = '127.0.0.1';
      this.port = port;
      this.token = 'tok-note-test';
      this.deviceInfo = { mobileDeviceName: 'vivo X300 Pro' };
    }
    sendWsMessage(msg) {
      sentWs.push(msg);
    }
  }

  try {
    const conn = new MockConn();
    const notesMgr = new VivoNotesManager();
    notesMgr.attachConnector('phone', conn);
    const statusEvents = [];
    notesMgr.on('action-status', (evt) => statusEvents.push(evt));

    // 1. takePhoto: integer requestCode: 1 (no isSave/isContinue), handles CALL_SUCCESS(4) & LOCK_SCREEN(3) before SUCCESS(0)
    const photoPromise = notesMgr.triggerDeviceAction(conn, 'phone', { action: 'takePhoto', timeoutMs: 5000 });
    assert.strictEqual(sentWs[0], `takePhoto${JSON.stringify({ type: 'takePhoto', requestCode: NOTE_ACTION_CODE.FIRE })}`);
    conn.emit('ws-message', JSON.stringify({ cmd: 'takePhoto', resultCode: NOTE_WS_CODE.LOCK_SCREEN, data: '' }));
    conn.emit('ws-message', JSON.stringify({ cmd: 'takePhoto', resultCode: NOTE_WS_CODE.CALL_SUCCESS, data: '' }));
    assert.strictEqual(statusEvents.length, 2);
    assert.strictEqual(statusEvents[0].status, 'locked');
    assert.strictEqual(statusEvents[1].status, 'calling');
    conn.emit('ws-message', JSON.stringify({ cmd: 'takePhoto', resultCode: NOTE_WS_CODE.SUCCESS, data: ['/sdcard/DCIM/Camera/IMG_1.jpg'] }));
    const photoRes = await photoPromise;
    assert.strictEqual(photoRes.media.length, 1);
    assert.strictEqual(photoRes.media[0].fileName, 'IMG_1.jpg');
    assert.strictEqual(photoRes.media[0].mimeType, 'image/jpeg');
    assert.strictEqual(requestedDownloads[0].cmd, 'takePhoto');

    // 2. takeAlbum: array of { filePath, mimeType } downloaded with srctype
    const albumPromise = notesMgr.triggerDeviceAction(conn, 'phone', { action: 'takeAlbum', timeoutMs: 5000 });
    assert.strictEqual(sentWs[1], `takeAlbum${JSON.stringify({ type: 'takeAlbum', requestCode: NOTE_ACTION_CODE.FIRE })}`);
    conn.emit(
      'ws-message',
      JSON.stringify({
        cmd: 'takeAlbum',
        resultCode: NOTE_WS_CODE.SUCCESS,
        data: [{ filePath: '/sdcard/Pictures/pic1.png', mimeType: 'image/png' }],
      })
    );
    const albumRes = await albumPromise;
    assert.strictEqual(albumRes.media.length, 1);
    assert.strictEqual(albumRes.media[0].mimeType, 'image/png');
    assert.strictEqual(requestedDownloads[1].srctype, 'image/png');

    // 3. takeGraffiti: data.savePath downloaded cleanly + finishGraffitiAction sends ISSAVE=2
    const grafPromise = notesMgr.triggerDeviceAction(conn, 'phone', { action: 'takeGraffiti', timeoutMs: 5000 });
    conn.emit(
      'ws-message',
      JSON.stringify({
        cmd: 'takeGraffiti',
        resultCode: NOTE_WS_CODE.SUCCESS,
        data: { savePath: '/sdcard/Notes/doodle.png', sourcePath: '/sdcard/Notes/doodle_src.png' },
      })
    );
    const grafRes = await grafPromise;
    assert.strictEqual(grafRes.media.length, 1);
    assert.strictEqual(grafRes.media[0].fileName, 'doodle.png');

    const saveGrafPromise = notesMgr.finishGraffitiAction(conn, 'phone', { isSave: true, timeoutMs: 5000 });
    assert.strictEqual(sentWs[3], `takeGraffiti${JSON.stringify({ type: 'takeGraffiti', requestCode: NOTE_ACTION_CODE.ISSAVE, isSave: true })}`);
    conn.emit('ws-message', JSON.stringify({ cmd: 'takeGraffiti', resultCode: NOTE_WS_CODE.SUCCESS, data: { savePath: '/sdcard/Notes/doodle2.png' } }));
    const saveGrafRes = await saveGrafPromise;
    assert.strictEqual(saveGrafRes.media[0].fileName, 'doodle2.png');

    // 4. takeDoc: parses docText & picturePaths; CANCEL_SUCC returns cancelled=true; cancelDeviceAction sends requestCode=0
    const docPromise = notesMgr.triggerDeviceAction(conn, 'phone', { action: 'takeDoc', timeoutMs: 5000 });
    conn.emit(
      'ws-message',
      JSON.stringify({
        cmd: 'takeDoc',
        resultCode: NOTE_WS_CODE.CANCEL_SUCC,
      })
    );
    const docCancelled = await docPromise;
    assert.strictEqual(docCancelled.cancelled, true);

    const pendingCancel = notesMgr.triggerDeviceAction(conn, 'phone', { action: 'takeDoc', timeoutMs: 5000 });
    notesMgr.cancelDeviceAction(conn, 'phone', 'takeDoc');
    const cancelledByPc = await pendingCancel;
    assert.strictEqual(cancelledByPc.cancelled, true);
    assert.ok(sentWs.some((m) => m === `takeDoc${JSON.stringify({ type: 'takeDoc', requestCode: NOTE_ACTION_CODE.CANCEL })}`));
  } finally {
    await new Promise((r) => mockServer.close(r));
  }
}

async function testCameraShareProtocolAndCallback() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-cam-test-'));
  const fakeExe = path.join(tmpDir, 'vCamera.exe');
  fs.writeFileSync(fakeExe, '');
  const configPath = path.join(tmpDir, 'camera-config.json');

  const phoneSentWs = [];
  class MockPhoneConn extends EventEmitter {
    constructor() {
      super();
      this.status = 'connected';
      this.mode = 'es-preconnect';
      this.ip = '192.168.10.88';
      this.port = 10380;
      this.token = 'cam-tok-123';
      this.deviceType = 'phone';
      this.connectedDeviceId = 'BLECAM01';
      this.deviceInfo = {
        mobileDeviceName: 'vivo X300 Pro',
        mobileDeviceId: 'dev_cam_1',
        appMobileDeviceId: 'app_cam_1',
        product: 'PD2405',
        widthPixels: 1260,
        heightPixels: 2800,
        naviState: 0,
      };
    }
    sendWsMessage(msg) {
      phoneSentWs.push(msg);
    }
    getSnapshot() {
      return {
        status: this.status,
        mode: this.mode,
        ip: this.ip,
        port: this.port,
        token: this.token,
        connectedDeviceId: this.connectedDeviceId,
        deviceInfo: this.deviceInfo,
        deviceType: this.deviceType,
      };
    }
  }

  // 1. Verify buildArgs output matches ShareCameraProcessMain expectations
  const mockPhone = new MockPhoneConn();
  const builtArgs = CameraShareManager.buildArgs(mockPhone.getSnapshot(), { logDir: tmpDir, authTime: 123456 });
  assert.ok(builtArgs.includes('ip:192.168.10.88'));
  assert.ok(builtArgs.includes('port:10381'));
  assert.ok(builtArgs.includes('moudleName:shareCamera'));
  assert.ok(builtArgs.includes('deviceId:app_cam_1'));
  assert.ok(builtArgs.includes('isCamera:true'));
  assert.ok(builtArgs.includes('token:cam-tok-123'));

  const connectors = { phone: mockPhone };
  const callbackServer = new PcsuiteCallbackServer({ port: 0, connector: mockPhone, connectors });
  const cameraMgr = new CameraShareManager({
    connectors,
    callbackServer,
    exePath: fakeExe,
    configPath,
  });

  callbackServer.on('invoke-share-camera', async ({ body, respond }) => {
    respond(await cameraMgr.handleInvokeShareCamera(body));
  });
  callbackServer.on('update-share-camera-users', ({ body, rawBody }) => {
    cameraMgr.handleUpdateShareCameraUsers(rawBody || body);
  });

  await callbackServer.start();
  const cbPort = callbackServer.port;
  let ipcWs = null;

  try {
    assert.strictEqual(cameraMgr.getStatus().friendlyName, VCAM_FRIENDLY_NAME);

    // 2. Test /invokeShareCamera HTTP callback from Filters.dll
    const invokeResp = await new Promise((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port: cbPort, path: '/invokeShareCamera', method: 'POST', headers: { 'Content-Type': 'application/json' } },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
        }
      );
      req.on('error', reject);
      req.end(JSON.stringify({ start_from: 'obs64.exe', isFirst: 1 }));
    });
    assert.strictEqual(invokeResp.code, '000000');
    assert.strictEqual(invokeResp.data.isPhoneConnected, 1);
    const authSent = phoneSentWs.find((m) => m.startsWith('PC_REQUEST_CAMERA_AUTH:'));
    assert.ok(authSent, 'PC_REQUEST_CAMERA_AUTH should be sent to phone');
    assert.strictEqual(JSON.parse(authSent.slice('PC_REQUEST_CAMERA_AUTH:'.length)).start_from, 'obs64.exe');

    // 3. Test /updateShareCameraUsers HTTP callback
    const usersResp = await new Promise((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port: cbPort, path: '/updateShareCameraUsers', method: 'POST', headers: { 'Content-Type': 'application/json' } },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
        }
      );
      req.on('error', reject);
      req.end(JSON.stringify({ app_list: ['TencentMeeting', 'obs64.exe'] }));
    });
    assert.strictEqual(usersResp.code, '000000');
    assert.deepStrictEqual(cameraMgr.getStatus().thirdPartyApps, ['TencentMeeting', 'obs64.exe']);
    const appMsg = phoneSentWs.find((m) => m.startsWith('PC_THIRD_PARTY_APP:'));
    assert.ok(appMsg && appMsg.includes('TencentMeeting'));

    // 4. Test 10380 WS camera status/capability/auth=31 failure
    cameraMgr.handleDeviceMessage('phone', mockPhone, `PC_GET_CAMERA_CAPABILITY:${JSON.stringify({
      normalCameraCapability: {
        cameraInfos: ['frontMaster', 'Master', 'Wide'],
        streamInfo: [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }],
        fpsRange: [30, 60],
      },
    })}`);
    assert.deepStrictEqual(cameraMgr.getStatus().capabilities.normalCameraCapability.cameraInfos, ['frontMaster', 'Master', 'Wide']);

    cameraMgr.handleDeviceMessage('phone', mockPhone, `PC_GET_CAMERA_STATUS:${JSON.stringify({ state: 1 })}`);
    assert.strictEqual(cameraMgr.getStatus().cameraServerState, true);

    const failStart = cameraMgr.start('phone', { timeoutMs: 3000 });
    cameraMgr.handleDeviceMessage('phone', mockPhone, `PC_RESPONSE_CAMERA_AUTH:${JSON.stringify({ auth: 31 })}`);
    await assert.rejects(failStart, /相机权限/);

    // 5. Connect 9199 /shareCamera WS peer & test updateConfig (front/back, 1080p/720p, 60/30fps, 3 bitrates, mirror)
    const wsKey = crypto.randomBytes(16).toString('base64');
    const ipcInbox = [];
    ipcWs = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: cbPort,
        path: '/shareCamera?hashId=shareCamera',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Key': wsKey,
          'Sec-WebSocket-Version': '13',
        },
      });
      req.on('upgrade', (_res, socket, head) => {
        if (head && head.length) socket.unshift(head);
        socket.on('data', (buf) => {
          // Server-to-client unmasked text frames
          let off = 0;
          while (off + 2 <= buf.length) {
            const b1 = buf[off + 1];
            let len = b1 & 0x7f;
            let hdr = 2;
            if (len === 126 && off + 4 <= buf.length) {
              len = buf.readUInt16BE(off + 2);
              hdr = 4;
            }
            if (off + hdr + len > buf.length) break;
            const opcode = buf[off] & 0x0f;
            const payload = buf.subarray(off + hdr, off + hdr + len).toString('utf8');
            if (opcode === 0x1) ipcInbox.push(payload);
            off += hdr + len;
          }
        });
        resolve(socket);
      });
      req.on('error', reject);
      req.end();
    });

    await new Promise((r) => setTimeout(r, 80));
    cameraMgr.updateConfig({
      cameraType: 'frontMaster',
      width: 1280,
      height: 720,
      frameRate: 60,
      bitRate: 2,
      videoMirrored: false,
    });
    await new Promise((r) => setTimeout(r, 80));

    const persisted = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.strictEqual(persisted.normalCameraConfig.cameraType, 'frontMaster');
    assert.strictEqual(persisted.normalCameraConfig.streamInfo.width, 1280);
    assert.strictEqual(persisted.normalCameraConfig.streamInfo.height, 720);
    assert.strictEqual(persisted.normalCameraConfig.frameRate, 60);
    assert.strictEqual(persisted.normalCameraConfig.bitRate, 2);
    assert.strictEqual(persisted.normalCameraConfig.videoMirrored, false);

    assert.ok(phoneSentWs.some((m) => m.startsWith('PC_UPDATE_CAMERA_PARA:') && m.includes('"frameRate":60') && m.includes('"bitRate":2')));
    assert.ok(ipcInbox.some((m) => m.includes('pc_set_vcam_option') && m.includes('frontMaster') && m.includes('720')));
  } finally {
    cameraMgr.stop('test-end');
    if (ipcWs && !ipcWs.destroyed) ipcWs.destroy();
    await callbackServer.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testPcModeAuthorityArgsAndIpc() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-pcmode-test-'));
  const fakeExe = path.join(tmpDir, 'PCMode.exe');
  fs.writeFileSync(fakeExe, '');
  const configPath = path.join(tmpDir, 'pcmode-config.json');

  const phoneSentWs = [];
  class MockPhoneConn extends EventEmitter {
    constructor() {
      super();
      this.status = 'connected';
      this.mode = 'lan';
      this.ip = '192.168.10.66';
      this.port = 10380;
      this.token = 'pcmode-tok-999';
      this.deviceType = 'phone';
      this.connectedDeviceId = 'BLEPC01';
      this.deviceInfo = {
        mobileDeviceName: 'vivo X300 Pro',
        mobileDeviceId: 'dev_pc_1',
        appMobileDeviceId: 'app_pc_1',
        product: 'PD2502',
        widthPixels: 1260,
        heightPixels: 2800,
        naviState: 0,
      };
    }
    sendWsMessage(msg) {
      phoneSentWs.push(msg);
    }
    getSnapshot() {
      return {
        status: this.status,
        mode: this.mode,
        ip: this.ip,
        port: this.port,
        token: this.token,
        connectedDeviceId: this.connectedDeviceId,
        deviceInfo: this.deviceInfo,
        deviceType: this.deviceType,
      };
    }
  }

  const mockPhone = new MockPhoneConn();
  const args = PcModeManager.buildArgs(mockPhone.getSnapshot(), {
    logDir: tmpDir,
    quality: 3,
    audioOutputDevice: 1,
    clipboardEnabled: true,
    authTime: 888999,
  });
  assert.ok(args.includes(`moudleName:${PC_MODE_HASH_ID}`));
  assert.ok(args.includes('mirror_type:1'));
  assert.ok(args.includes('port:10381'));
  assert.ok(args.includes('pixels:3'));
  assert.ok(args.includes('no_audio:1'));
  assert.ok(args.includes('is_support_pc_mode:true'));
  assert.ok(args.includes('from:4'));
  assert.ok(args.includes('token:pcmode-tok-999'));

  assert.ok(mapPcModeAuthError(12).includes('电量过低'));
  assert.ok(mapPcModeAuthError(8).includes('儿童模式'));

  const connectors = { phone: mockPhone };
  const callbackServer = new PcsuiteCallbackServer({ port: 0, connector: mockPhone, connectors });
  const pcMode = new PcModeManager({
    connectors,
    callbackServer,
    exePath: fakeExe,
    configPath,
    isKeyMouseActive: () => false,
  });
  await callbackServer.start();
  let wsClient = null;

  try {
    // 1. Reject auth=12 (low battery) & ensure clean rejection
    const rejPromise = pcMode.start(mockPhone, { slot: 'phone', timeoutMs: 3000 });
    assert.strictEqual(phoneSentWs[0], 'pc_mode_authrity:{"source":"4"}');
    mockPhone.emit('ws-message', 'pc_mode_authrity:{"auth":12}');
    await assert.rejects(rejPromise, /电量过低/);
    assert.strictEqual(pcMode.getStatus().running, false);

    // 2. Reject Pad slot without sending pc_mode_authrity
    const mockPad = new MockPhoneConn();
    mockPad.deviceType = 'pad';
    mockPad.deviceInfo = { ...mockPhone.deviceInfo, deviceType: 'pad', product: 'DPD2429' };
    await assert.rejects(
      () => pcMode.start(mockPad, { slot: 'pad', timeoutMs: 3000 }),
      /仅支持在手机上开启|暂不支持/
    );
    assert.strictEqual(phoneSentWs.length, 1);

    // 3. Connect 9199 /PCMode?hashId=PCMode WS peer and verify heartbeat, get_app_state RPC, first frame & settings IPC
    wsClient = new SimpleWebSocket(`ws://127.0.0.1:${callbackServer.port}/PCMode?hashId=PCMode`, ['ipc']);
    const inbox = [];
    wsClient.on('message', (txt) => inbox.push(txt));
    await new Promise((resolve, reject) => {
      wsClient.once('open', resolve);
      wsClient.once('error', reject);
    });

    wsClient.send('heartbeat:ping123');
    wsClient.send(
      `command:${JSON.stringify({
        deviceId: 'app_pc_1',
        name: 'get_app_state',
        msgId: 'rpc-1',
        payload: JSON.stringify({ deviceId: 'app_pc_1', appName: 'anywhere_control' }),
      })}`
    );
    wsClient.send(
      `msg:${JSON.stringify({
        deviceId: 'app_pc_1',
        name: 'on_first_frame_data_from_mirror',
        msgId: 'msg-1',
        payload: JSON.stringify({ type: 1 }),
      })}`
    );

    await new Promise((r) => setTimeout(r, 80));
    assert.ok(inbox.includes('heartbeat:ping123'));
    const rpcReply = inbox.find((m) => m.startsWith('receipt:') && m.includes('rpc-1'));
    assert.ok(rpcReply, 'should reply to get_app_state RPC');
    assert.strictEqual(pcMode.getStatus().firstFrameReady, true);

    pcMode.updateSettings({ audioOutputDevice: 1, fileOpenMethod: 2, quality: 3 });
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(inbox.some((m) => m.startsWith('msg:') && m.includes('"name":"no_audio"') && m.includes('"1"')));
    assert.ok(inbox.some((m) => m.startsWith('msg:') && m.includes('"name":"openFileMethod"') && m.includes('"2"')));

    const persisted = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.strictEqual(persisted.audioOutputDevice, 1);
    assert.strictEqual(persisted.fileOpenMethod, 2);
    assert.strictEqual(persisted.quality, 3);
  } finally {
    pcMode.stop('all', 'test-end');
    if (wsClient) wsClient.close();
    await callbackServer.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testMirrorUiAndAdbRequiredGuards() {
  const indexHtml = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.ok(!indexHtml.includes('btnPhoneAdbMirror'), 'Connection center should remove btnPhoneAdbMirror');
  assert.ok(!indexHtml.includes('btnPadAdbMirror'), 'Connection center should remove btnPadAdbMirror');
  assert.ok(!indexHtml.includes('ADB 直投手机'), 'Connection center should remove ADB 直投手机 button');
  assert.ok(!indexHtml.includes('ADB 直投平板'), 'Connection center should remove ADB 直投平板 button');
  assert.ok(!indexHtml.includes('openCameraPageForSlot'), 'Should remove unused openCameraPageForSlot helper');

  const fnStart = indexHtml.indexOf('function renderFeatureButtons()');
  const fnEnd = indexHtml.indexOf('function renderClipboardSection', fnStart);
  assert.ok(fnStart >= 0 && fnEnd > fnStart, 'renderFeatureButtons function body should be locatable');
  const featureBody = indexHtml.slice(fnStart, fnEnd);
  assert.ok(!featureBody.includes('发文件'), 'Multi-device mirror card should remove 发文件 button');
  assert.ok(!featureBody.includes('摄像头共享'), 'Multi-device mirror card should remove 摄像头共享 button');
  assert.ok(featureBody.includes('data-adb-mirror-btn='), 'ADB直投 button should retain data-adb-mirror-btn attribute');
  assert.ok(!featureBody.includes('${!adbMatch || mRun ? \'disabled\' : \'\'}'), 'ADB直投 should stay clickable when ADB is disconnected to show prompt');

  assert.ok(indexHtml.includes('<option value="web">WebCodecs (10381)</option>'));
  assert.ok(indexHtml.includes('<option value="adb">ADB 低延迟</option>'));
  assert.ok(indexHtml.includes('<option value="native">原生 vivoScreen</option>'));
  assert.ok(indexHtml.includes('id="adbRequiredModal"') && indexHtml.includes('请先连接 ADB'));

  const app = createAppServer({ callbackPort: 0 });
  app.adbManager.listDevices = async () => [];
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

  try {
    const res1 = await postJson('/api/mirror/start', { slot: 'phone', engine: 'adb' });
    assert.strictEqual(res1.statusCode, 500);
    assert.match(res1.data.error, /请先连接 ADB/);

    const res2 = await postJson('/api/mirror/start', { slot: 'phone', engine: 'native', preferAdb: true });
    assert.strictEqual(res2.statusCode, 500);
    assert.match(res2.data.error, /请先连接 ADB/);
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
}

async function testWirelessAdbDisconnectAndNoteSsePinning() {
  // 1. AdbManager.disconnectWireless()
  const adb = new AdbManager('adb');
  const calls = [];
  adb.runAdb = async (args) => {
    calls.push(args);
    return { stdout: `disconnected ${args[1]}`, stderr: '' };
  };
  const d1 = await adb.disconnectWireless('192.168.1.50', 5556);
  assert.strictEqual(d1.serial, '192.168.1.50:5556');
  const d2 = await adb.disconnectWireless('192.168.1.51:5555');
  assert.strictEqual(d2.serial, '192.168.1.51:5555');
  assert.deepStrictEqual(calls, [
    ['disconnect', '192.168.1.50:5556'],
    ['disconnect', '192.168.1.51:5555'],
  ]);

  // 2. compareNotesForDisplay & syncNotesAndBooks pinned sorting
  const sorted = [
    { guid: 'n-new', stickTop: 0, updateTime: 5000 },
    { guid: 'n-pin-old', stickTop: 1, stickTopTime: 100, updateTime: 1000 },
    { guid: 'n-pin-new', stickTop: 1, stickTopTime: 300, updateTime: 2000 },
  ].sort(compareNotesForDisplay);
  assert.deepStrictEqual(sorted.map((x) => x.guid), ['n-pin-new', 'n-pin-old', 'n-new']);

  // 3. /api/adb/wireless-disconnect + /api/notes/save|delete|notebook/create SSE (no sendSse ReferenceError)
  const app = createAppServer({ callbackPort: 0 });
  const adbCalls = [];
  app.adbManager.runAdb = async (args) => {
    adbCalls.push(args);
    return { stdout: 'disconnected', stderr: '' };
  };
  app.adbManager.listDevices = async () => [];
  app.notesManager.createNoteBook = async (name) => ({ guid: 'bk-1', name });
  app.notesManager.saveNote = async (body) => ({ guid: body.guid || 'n-saved', note: { guid: body.guid || 'n-saved', title: body.title || '' } });
  app.notesManager.deleteNotes = async () => ({ ok: true });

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

  const sseChunks = [];
  let sseReq = null;
  try {
    await new Promise((resolve) => {
      sseReq = http.get(`http://127.0.0.1:${port}/api/events`, (res) => {
        res.on('data', (c) => sseChunks.push(c.toString('utf8')));
        resolve();
      });
    });

    const wRes = await postJson('/api/adb/wireless-disconnect', { ip: '192.168.1.88', port: 5555 });
    assert.strictEqual(wRes.statusCode, 200);
    assert.strictEqual(wRes.data.serial, '192.168.1.88:5555');
    assert.ok(adbCalls.some((a) => a[0] === 'disconnect' && a[1] === '192.168.1.88:5555'));

    const nbRes = await postJson('/api/notes/notebook/create', { name: 'TestBook' });
    assert.strictEqual(nbRes.statusCode, 200);
    const saveRes = await postJson('/api/notes/save', { title: 'Hello', content: '<p>World</p>' });
    assert.strictEqual(saveRes.statusCode, 200);
    const delRes = await postJson('/api/notes/delete', { guids: ['n-saved'] });
    assert.strictEqual(delRes.statusCode, 200);

    await new Promise((r) => setTimeout(r, 60));
    const sseText = sseChunks.join('');
    assert.ok(sseText.includes('event: notes-updated'), 'expected notes-updated SSE event');
    assert.ok(sseText.includes('"action":"save"'));
    assert.ok(sseText.includes('"action":"delete"'));
    assert.ok(sseText.includes('"action":"notebook-create"'));
  } finally {
    if (sseReq) sseReq.destroy();
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
}

async function testScrcpyAudioParserAndNotesUiGuards() {
  // 1. ScrcpyAudioParser parses raw PCM stream (no dummy byte on secondary audio socket)
  const frames = [];
  const parser = new ScrcpyAudioParser({
    expectDummyByte: false,
    onAudioFrame: (buf) => frames.push(buf),
  });
  const codecHdr = Buffer.from([0x00, 0x72, 0x61, 0x77]); // 'raw'
  const cfgHdr = Buffer.alloc(12);
  cfgHdr.writeBigUInt64BE(1n << 62n, 0);
  cfgHdr.writeUInt32BE(2, 8);
  const cfgBody = Buffer.from([0x01, 0x02]);
  const pcmPayload = Buffer.from([0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80]);
  const pcmHdr = Buffer.alloc(12);
  pcmHdr.writeBigUInt64BE(1234n, 0);
  pcmHdr.writeUInt32BE(pcmPayload.length, 8);

  const combined = Buffer.concat([codecHdr, cfgHdr, cfgBody, pcmHdr, pcmPayload]);
  parser.push(combined.subarray(0, 10));
  parser.push(combined.subarray(10));
  assert.strictEqual(parser.codecId, 0x00726177);
  assert.strictEqual(frames.length, 1);
  assert.deepStrictEqual(frames[0], pcmPayload);

  // Disabled audio stream codecId=0
  let disabledCode = null;
  const disParser = new ScrcpyAudioParser({
    onDisabled: (code) => { disabledCode = code; },
  });
  disParser.push(Buffer.from([0, 0, 0, 0]));
  assert.strictEqual(disabledCode, 0);

  // 2. UI guards in index.html & mirror.html
  const indexHtml = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="btnDisconnectWirelessAdb"'));
  assert.ok(indexHtml.includes('vivo_adb_wireless_history'));
  assert.ok(indexHtml.includes('同步云端笔记到电脑'));
  assert.ok(indexHtml.includes('id="noteUnsavedModal"'));
  assert.ok(indexHtml.includes('id="noteMediaLightbox"'));
  assert.ok(indexHtml.includes('openHdwPageLightbox'));
  assert.ok(indexHtml.includes('downloadHandwritingPages'));
  assert.ok(indexHtml.includes("document.body.classList.contains('note-standalone') ? 500 : 250"));
  assert.ok(!indexHtml.includes('id="mirrorAudioSelect"'), 'Audio output selector should live in mirror.html, not Home page');

  const mirrorHtml = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'mirror.html'), 'utf8');
  assert.ok(mirrorHtml.includes('id="btnMoreMenu"'));
  assert.ok(mirrorHtml.includes('id="moreMenu"'));
  assert.ok(mirrorHtml.includes('id="audioOutputSelect"'));
  assert.ok(mirrorHtml.includes('id="qualitySelect"'));
  assert.ok(mirrorHtml.includes('id="fpsSelect"'));
  assert.ok(mirrorHtml.includes('takePcScreenshot()') && mirrorHtml.includes('takePhoneScreenshot()'));
  assert.ok(mirrorHtml.includes('tapKey(24)') && mirrorHtml.includes('tapKey(25)') && mirrorHtml.includes('tapKey(26)'));
  assert.ok(!mirrorHtml.includes('btnScreenOff') && !mirrorHtml.includes('熄屏控制'));
  assert.ok(mirrorHtml.includes('playPcmAudioChunk'));
}

async function testAdbStatDirectoryParsing() {
  const sampleOut = [
    'regular file\t0\t1795846800\tempty.txt',
    'directory\t3452\t1795846810\tapks',
    'regular file\t66183305\t1795846812\tGboard_18.6.3 (测试).apks',
    'regular file\t128\t1795846820\t.nomedia',
    'regular file\t64\t1795846825\ta\tb.txt',
    'directory\t4096\t1795846830\t.',
    'directory\t4096\t1795846831\t..',
    'regular file\t12\t1795846832\tbad/slash.txt',
    'malformed-line-without-tabs',
    'regular file\t10\tonly3parts',
  ].join('\n');

  const hiddenOff = AdbManager.parseStatDirOutput(sampleOut, '/storage/emulated/0/MT2/');
  assert.strictEqual(hiddenOff.length, 4);
  assert.deepStrictEqual(hiddenOff[0], {
    fileName: 'empty.txt',
    savePath: '/storage/emulated/0/MT2/empty.txt',
    fileSize: 0,
    date: 1795846800 * 1000,
    isDirectory: false,
    isLivePhoto: false,
    source: 'adb',
  });
  assert.deepStrictEqual(hiddenOff[1], {
    fileName: 'apks',
    savePath: '/storage/emulated/0/MT2/apks',
    fileSize: 0,
    date: 1795846810 * 1000,
    isDirectory: true,
    isLivePhoto: false,
    source: 'adb',
  });
  assert.strictEqual(hiddenOff[2].fileName, 'Gboard_18.6.3 (测试).apks');
  assert.strictEqual(hiddenOff[2].fileSize, 66183305);
  assert.strictEqual(hiddenOff[3].fileName, 'a\tb.txt');
  assert.strictEqual(hiddenOff[3].savePath, '/storage/emulated/0/MT2/a\tb.txt');

  const hiddenOn = AdbManager.parseStatDirOutput(sampleOut, '/', { showHidden: true });
  assert.strictEqual(hiddenOn.length, 5);
  assert.ok(hiddenOn.some((it) => it.fileName === '.nomedia' && it.savePath === '/.nomedia'));

  // Quote escaping helper check
  assert.strictEqual(AdbManager._quoteShSingle("/storage/emulated/0/it's test"), "'/storage/emulated/0/it'\\''s test'");
}

async function testFileManagerAdbRealtimeListingAndFallback() {
  const fm = new FileManagerClient();
  let channelCalls = 0;
  let lastChannelBody = null;
  const mockConnector = {
    status: 'connected',
    deviceInfo: { innerRoot: '/storage/emulated/0' },
    async probeEndpoint(url, method, body) {
      channelCalls += 1;
      lastChannelBody = { url, method, body };
      return {
        statusCode: 200,
        data: {
          code: '0000',
          dataList: [{ fileName: 'from-mediastore.jpg', savePath: '/storage/emulated/0/MT2/apks/from-mediastore.jpg', fileSize: 123, date: 1000, isDirectory: false }],
          totalCount: 1,
        },
      };
    },
  };

  let scanCalls = [];
  let listCalls = [];
  const mockAdb = {
    async listDirectory(serial, dir) {
      listCalls.push({ serial, dir });
      return [
        { fileName: 'new.apks', savePath: `${dir}/new.apks`, fileSize: 555, date: 2000000, isDirectory: false, isLivePhoto: false, source: 'adb' },
      ];
    },
    async scanMediaPath(serial, dir) {
      scanCalls.push({ serial, dir });
      return { ok: true };
    },
  };

  // 1. REQUEST_POSTS_FILELIST with adbSerial uses ADB real-time listing & triggers scan when triggerMediaScan=true
  const resAdb = await fm.listFiles(mockConnector, {
    type: 'REQUEST_POSTS_FILELIST',
    path: '/storage/emulated/0/MT2/apks',
    adbManager: mockAdb,
    adbSerial: '192.168.6.240:5555',
    triggerMediaScan: true,
  });
  assert.strictEqual(resAdb.listSource, 'adb');
  assert.strictEqual(resAdb.items.length, 1);
  assert.strictEqual(resAdb.items[0].fileName, 'new.apks');
  assert.strictEqual(channelCalls, 0);
  assert.deepStrictEqual(listCalls, [{ serial: '192.168.6.240:5555', dir: '/storage/emulated/0/MT2/apks' }]);
  assert.deepStrictEqual(scanCalls, [{ serial: '192.168.6.240:5555', dir: '/storage/emulated/0/MT2/apks' }]);

  // Root '/' maps to innerRoot when invoking ADB listDirectory
  await fm.listFiles(mockConnector, {
    type: 'REQUEST_POSTS_FILELIST',
    path: '/',
    adbManager: mockAdb,
    adbSerial: 'SER1',
    triggerMediaScan: false,
  });
  assert.strictEqual(listCalls[1].dir, '/storage/emulated/0');
  assert.strictEqual(scanCalls.length, 1);

  // 2. If ADB listDirectory throws, fall back gracefully to 10380 MediaStore
  const failingAdb = {
    async listDirectory() {
      throw new Error('device offline');
    },
    async scanMediaPath() {
      return { ok: false };
    },
  };
  const resFallback = await fm.listFiles(mockConnector, {
    type: 'REQUEST_POSTS_FILELIST',
    path: '/storage/emulated/0/MT2/apks',
    adbManager: failingAdb,
    adbSerial: '192.168.6.240:5555',
  });
  assert.strictEqual(resFallback.listSource, 'mediastore');
  assert.strictEqual(resFallback.adbFallbackError, 'device offline');
  assert.strictEqual(resFallback.items[0].fileName, 'from-mediastore.jpg');
  assert.strictEqual(channelCalls, 1);

  // 3. Category tabs bypass ADB even when adbSerial is present
  const resImg = await fm.listFiles(mockConnector, {
    type: 'REQUEST_POSTS_IMAGELIST',
    adbManager: mockAdb,
    adbSerial: '192.168.6.240:5555',
  });
  assert.strictEqual(resImg.listSource, 'mediastore');
  assert.strictEqual(channelCalls, 2);
  assert.strictEqual(lastChannelBody.body.type, 'REQUEST_POSTS_IMAGELIST');
  assert.strictEqual(listCalls.length, 2);

  // 4. Without adbSerial, REQUEST_POSTS_FILELIST uses 10380 directly
  const resNoAdb = await fm.listFiles(mockConnector, {
    type: 'REQUEST_POSTS_FILELIST',
    path: '/storage/emulated/0/MT2/apks',
  });
  assert.strictEqual(resNoAdb.listSource, 'mediastore');
  assert.strictEqual(resNoAdb.adbFallbackError, undefined);
  assert.strictEqual(channelCalls, 3);
}

async function testVivoTwsProtocolCodecAndModels() {
  const twsProto = require('../src/vivo-tws-protocol');

  // 1. Model table completeness & family detection (41 canonical models + aliases)
  assert.strictEqual(Object.keys(twsProto.MODELS).length, 41);
  assert.strictEqual(twsProto.findModel('vivo TWS 5（演示）'), 'vivo TWS 5');
  assert.strictEqual(twsProto.findModel('vivo Headphones'), 'vivo 耳机');
  assert.strictEqual(twsProto.findModel('iQOO Headphones'), 'iQOO 耳机');
  assert.strictEqual(twsProto.isFamilyName('vivo TWS CustomX'), true);
  assert.strictEqual(twsProto.isFamilyName('寒糖生霜的iQOO Pad5 Pro'), false);
  assert.strictEqual(twsProto.isHeadphones('vivo Headphones'), true);
  assert.strictEqual(twsProto.selectProfile('vivo TWS 3e').id, 'TWS_3E_V3');
  assert.strictEqual(twsProto.selectProfile('vivo TWS Air3 Pro').id, 'AIR3_PRO_CAPTURED');
  assert.strictEqual(twsProto.selectProfile('vivo TWS 5').id, 'FAMILY_DEFAULT_V4');
  assert.strictEqual(twsProto.selectProfile('vivo Headphones').id, 'HEADPHONES_V4');

  // 2. Feature resolution (including TWS 3e forced dual-connect & experimental badges)
  const f3e = twsProto.resolveFeatures('vivo TWS 3e');
  assert.strictEqual(f3e.visible('noise'), true);
  assert.strictEqual(f3e.visible('wear'), true);
  assert.strictEqual(f3e.has('dual'), true);
  assert.strictEqual(f3e.visible('dual'), false);
  const f5 = twsProto.resolveFeatures('vivo TWS 5');
  assert.strictEqual(f5.visible('spatial'), true);
  assert.strictEqual(f5.isExperimental('spatial'), true);
  assert.strictEqual(f5.isExperimental('game'), true);
  assert.strictEqual(twsProto.resolveFeatures('vivo TWS 1').visible('noise'), false);

  // 3. GAIA frame build & streaming GaiaDecoder (sticky + noise + XOR checksum)
  const f1 = twsProto.encodeSetNoise(twsProto.NoiseMode.ANC, twsProto.FAMILY_DEFAULT_V4, 5);
  assert.strictEqual(f1[0], 0xff);
  const f2 = twsProto.buildFrame(4, twsProto.VIVO_VENDOR, twsProto.CMD.REPORT_BATTERY, Buffer.from([0, 90, 85, 100, 0x05]), twsProto.FLAG_CHECKSUM);
  const dec = new twsProto.GaiaDecoder();
  const noisy = Buffer.concat([Buffer.from([0x12, 0x34]), f1, f2.subarray(0, 4)]);
  const firstBatch = dec.offer(noisy);
  assert.strictEqual(firstBatch.length, 1);
  assert.strictEqual(firstBatch[0].command, twsProto.CMD.SET_NOISE_MODE);
  assert.deepStrictEqual(twsProto.parseNoiseState({ vendor: twsProto.VIVO_VENDOR, command: twsProto.CMD.REPORT_NOISE_MODE, payload: Buffer.from([0, 0, 5, 1]) }), {
    mode: 0,
    level: 5,
  });

  const secondBatch = dec.offer(f2.subarray(4));
  assert.strictEqual(secondBatch.length, 1);
  const bat = twsProto.parseBattery(secondBatch[0]);
  assert.deepStrictEqual(bat, {
    left: 90,
    right: 85,
    case: 100,
    leftCharging: true,
    rightCharging: false,
    caseCharging: true,
  });

  // 4. BatteryCache 0xFF handling keeps stale previous reading
  const bc = new twsProto.BatteryCache();
  bc.update({ left: 80, right: 75, case: 90, leftCharging: false, rightCharging: true, caseCharging: false });
  bc.update({ left: null, right: 74, case: null, leftCharging: false, rightCharging: false, caseCharging: false });
  assert.strictEqual(bc.left.level, 80);
  assert.strictEqual(bc.left.isStale, true);
  assert.strictEqual(bc.right.level, 74);
  assert.strictEqual(bc.right.isStale, false);

  // 5. Wear bitmask & multipoint codec roundtrip
  const wear = twsProto.parseWear({
    vendor: twsProto.VIVO_VENDOR,
    command: twsProto.CMD.REPORT_WEAR_STATE,
    payload: Buffer.from([0, twsProto.WEAR_LEFT_WORN | twsProto.WEAR_RIGHT_IN_CASE]),
  });
  assert.deepStrictEqual(wear, { left: 'worn', right: 'in_case', flags: 0x06 });

  const mcPayload = Buffer.concat([
    Buffer.from([0, 1, 0xaa, 0xbb, 0xcc, 0x11, 0x22, 0x33, 0, 0, 0, 2, 4]),
    Buffer.from('vivo', 'utf8'),
  ]);
  const mcParsed = twsProto.parseMultiConnect({
    vendor: twsProto.VIVO_VENDOR,
    command: twsProto.CMD.REPORT_MULTI_CONNECT,
    payload: mcPayload,
  });
  assert.strictEqual(mcParsed.devices.length, 1);
  assert.strictEqual(mcParsed.devices[0].mac, 'AA:BB:CC:11:22:33');
  assert.strictEqual(mcParsed.devices[0].active, true);
  assert.strictEqual(mcParsed.devices[0].name, 'vivo');

  // 6. Two-level noise choices
  const choices = twsProto.buildNoiseLevelChoices(twsProto.presetNoiseLevels('vivo TWS 5'));
  assert.strictEqual(choices.length, 4);
  assert.strictEqual(choices[3].code, 2);
  assert.strictEqual(choices[3].children.length, 4);
}

async function testVivoTwsManagerDemoAndApiEndToEnd() {
  const localBtCalls = [];
  const app = createAppServer({
    callbackPort: 0,
    twsOptions: {
      helperRunner: async (args) => {
        if (args[0] === 'list') {
          return {
            ok: true,
            radios: [{ name: 'Realtek Bluetooth', mac: '11:22:33:44:55:66' }],
            devices: [
              { name: 'vivo TWS 5', mac: 'AA:BB:CC:DD:EE:01', connected: true, remembered: true, authenticated: true },
              { name: '寒糖生霜的iQOO Pad5 Pro', mac: '5F:6B:2E:B3:19:78', connected: false, remembered: true, authenticated: true },
            ],
          };
        }
        if (args[0] === 'service') {
          localBtCalls.push(args);
          return { ok: true, detail: `service ${args[2]} ok` };
        }
        return { ok: false };
      },
    },
  });
  const port = await listenWithRetry(app.server, 0);
  const reqJson = (method, p, body) =>
    new Promise((resolve, reject) => {
      const data = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: p,
          method,
          headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            try {
              resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
            } catch (err) {
              reject(err);
            }
          });
        }
      );
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });

  try {
    // 1. Discover filters vivo/iQOO earbuds into devices while keeping allPairedDevices
    const discRes = await reqJson('POST', '/api/tws/discover', {});
    assert.strictEqual(discRes.status, 200);
    assert.strictEqual(discRes.data.devices.length, 1);
    assert.strictEqual(discRes.data.devices[0].name, 'vivo TWS 5');
    assert.strictEqual(discRes.data.allPairedDevices.length, 2);

    // 2. Connect DemoTwsTransport & wait for initial GAIA query burst to populate state
    const connRes = await reqJson('POST', '/api/tws/connect', { demo: true, name: 'vivo TWS 5（演示）' });
    assert.strictEqual(connRes.status, 200);
    assert.strictEqual(connRes.data.tws.connected, true);

    let settled = null;
    for (let i = 0; i < 30; i += 1) {
      await new Promise((r) => setTimeout(r, 80));
      const st = (await reqJson('GET', '/api/tws/status')).data.tws;
      if (st.battery && st.battery.left.level !== null && st.firmware && st.multipoint && st.multipoint.length >= 2) {
        settled = st;
        break;
      }
    }
    assert.ok(settled, 'Demo TWS initial queries should populate battery, firmware and multipoint');
    assert.strictEqual(settled.firmware, '2.5.9');
    assert.deepStrictEqual(settled.wear, { left: 'worn', right: 'worn', flags: 12 });

    // 3. Controls roundtrip: ANC mode + level + EQ + spatial + game + find
    await reqJson('POST', '/api/tws/noise', { mode: 0, level: 5 });
    await reqJson('POST', '/api/tws/eq', { code: 2 });
    await reqJson('POST', '/api/tws/spatial', { enabled: true });
    await reqJson('POST', '/api/tws/game', { enabled: true });
    await reqJson('POST', '/api/tws/find', { start: true });
    await new Promise((r) => setTimeout(r, 60));

    const afterCtrl = (await reqJson('GET', '/api/tws/status')).data.tws;
    assert.strictEqual(afterCtrl.noiseMode, 0);
    assert.strictEqual(afterCtrl.noiseLevel, 5);
    assert.strictEqual(afterCtrl.noiseLevelLabel, '飞机');
    assert.strictEqual(afterCtrl.eqMode, 2);
    assert.strictEqual(afterCtrl.spatial, true);
    assert.strictEqual(afterCtrl.gameMode, true);
    assert.strictEqual(afterCtrl.finding, true);

    // 4. Local multipoint action delegates to Windows BT helper
    const localMcRes = await reqJson('POST', '/api/tws/multipoint', {
      mac: '11:22:33:44:55:66',
      action: 'disconnect',
      isLocal: true,
    });
    assert.strictEqual(localMcRes.status, 200);
    assert.ok(localBtCalls.some((c) => c[1] === '11:22:33:44:55:66' && c[2] === 'disable'));

    // 5. Disconnect cleanly
    const disRes = await reqJson('POST', '/api/tws/disconnect', {});
    assert.strictEqual(disRes.data.tws.connected, false);

    // 6. Verify Material You page markers exist in index.html
    const indexHtml = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(indexHtml.includes('id="page-earbuds"'));
    assert.ok(indexHtml.includes('data-page="earbuds"'));
    assert.ok(indexHtml.includes('耳机专区'));
  } finally {
    app.vivoTws.stop();
    await new Promise((r) => app.server.close(r));
  }
}

async function testOppoAndHuaweiEarbudProtocolsAndDemos() {
  const oppoProto = require('../src/oppo-tws-protocol');
  const hwProto = require('../src/huawei-tws-protocol');

  // 1. OPPO OPO v1 model table & adaptive leaf differences
  assert.strictEqual(oppoProto.OPPO_MODELS.length, 60);
  assert.strictEqual(oppoProto.findOppoModel('OPPO Enco X4 (L)'), 'OPPO Enco X4');
  assert.strictEqual(oppoProto.oppoAdaptiveLeaf('OPPO Enco Air4 Pro'), 7);
  assert.strictEqual(oppoProto.oppoAdaptiveLeaf('OPPO Enco X4'), 11);
  assert.strictEqual(oppoProto.isOppoFamilyName('OPPO Find X8'), false);
  assert.strictEqual(oppoProto.isOppoFamilyName('OnePlus Buds Pro 3'), true);

  // OPPO varint frame roundtrip & payload parsers
  const opDec = new oppoProto.OppoDecoder();
  const opBatFrame = oppoProto.buildOppoFrame(
    oppoProto.OPPO_CMD.BATTERY,
    1,
    Buffer.from([0x00, 0x03, 0x01, 0x5A, 0x02, 0xD0, 0x03, 0x4B])
  );
  const opBatFrames = opDec.offer(opBatFrame);
  assert.strictEqual(opBatFrames.length, 1);
  assert.strictEqual(opBatFrames[0].cmd, oppoProto.OPPO_CMD.BATTERY);
  const opBat = oppoProto.parseOppoBattery(opBatFrames[0].payload);
  assert.strictEqual(opBat.left, 90);
  assert.strictEqual(opBat.right, 80);
  assert.strictEqual(opBat.rightCharging, true);
  assert.strictEqual(opBat.case, 75);

  const opNoisePayload = Buffer.from([0x00, 0x00, 0x00, 0x40]);
  assert.strictEqual(oppoProto.parseOppoNoise(opNoisePayload), 0);
  assert.strictEqual(oppoProto.parseOppoNoiseIndex(opNoisePayload), 6);
  assert.deepStrictEqual(oppoProto.parseOppoWear(Buffer.from([0x00, 0x01, 0x01, 0x02, 0x00])), {
    left: 'worn',
    right: 'removed',
    flags: 0,
  });
  const fwText = Buffer.from('L,1,1.2.3,R,2,1.2.3');
  assert.strictEqual(
    oppoProto.parseOppoFirmware(Buffer.concat([Buffer.from([0x00, fwText.length]), fwText])),
    '1.2.3'
  );

  // 2. Huawei / HONOR SPP 0x5A model table & CRC16-XMODEM codec
  assert.strictEqual(Object.keys(hwProto.HUAWEI_MODELS).length, 21);
  assert.strictEqual(hwProto.isHuaweiFamilyName('HUAWEI MateBook'), false);
  assert.strictEqual(hwProto.isHuaweiFamilyName('HUAWEI FreeClip 2'), true);
  const fc2Feat = hwProto.resolveHuaweiFeatures('HUAWEI FreeClip 2');
  assert.strictEqual(fc2Feat.has('noise'), false);
  assert.strictEqual(fc2Feat.has('eq'), true);
  assert.strictEqual(fc2Feat.has('wear'), true);
  assert.strictEqual(fc2Feat.has('dual'), true);
  assert.strictEqual(fc2Feat.has('game'), true);
  assert.strictEqual(hwProto.huaweiPresetId('HUAWEI FreeBuds Pro 5', 0), 5);
  assert.strictEqual(hwProto.huaweiPresetId('HUAWEI FreeClip 2', 0), 1);

  const hwDec = new hwProto.HuaweiDecoder();
  const hwAncPkt = hwProto.buildHuaweiPackage(hwProto.HUAWEI_CMD.ANC_READ, [
    [1, Buffer.from([0x02, 0x01])],
  ]);
  const hwPkts = hwDec.offer(hwAncPkt);
  assert.strictEqual(hwPkts.length, 1);
  assert.strictEqual(hwPkts[0].cmd, hwProto.HUAWEI_CMD.ANC_READ);
  const hwAnc = hwProto.parseHuaweiAnc(hwPkts[0]);
  assert.strictEqual(hwAnc.mode, 0);
  assert.strictEqual(hwAnc.level, 2);

  const hwWearPkg = hwDec.offer(
    hwProto.buildHuaweiPackage(hwProto.HUAWEI_CMD.WEAR_2B25, [
      [1, 1],
      [2, 0],
    ])
  )[0];
  assert.deepStrictEqual(hwProto.parseHuaweiWear(hwWearPkg), {
    left: 'worn',
    right: 'removed',
    flags: 4,
  });

  const hwDualPkg = hwDec.offer(
    hwProto.buildHuaweiPackage(hwProto.HUAWEI_CMD.DUAL_ENUMERATE, [
      [2, 2],
      [3, 0],
      [4, Buffer.from([0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF])],
      [5, 1],
      [9, Buffer.from('vivo', 'utf8')],
    ])
  )[0];
  const hwDual = hwProto.parseHuaweiDualConnectRow(hwDualPkg);
  assert.strictEqual(hwDual.mac, 'AA:BB:CC:DD:EE:FF');
  assert.strictEqual(hwDual.connected, true);
  assert.strictEqual(hwDual.name, 'vivo');

  // 3. Discovery filtering & Demo OPPO + Huawei end-to-end API flows
  const app = createAppServer({
    callbackPort: 0,
    twsOptions: {
      helperRunner: async (args) => {
        if (args[0] === 'list') {
          return {
            ok: true,
            radios: [{ name: 'Realtek Bluetooth', mac: '11:22:33:44:55:66' }],
            devices: [
              { name: 'vivo TWS 5', mac: 'AA:BB:CC:DD:EE:01', connected: true, remembered: true, authenticated: true },
              { name: 'OPPO Enco X4', mac: 'AA:BB:CC:DD:EE:02', connected: false, remembered: true, authenticated: true },
              { name: 'HUAWEI FreeBuds Pro 5', mac: 'AA:BB:CC:DD:EE:03', connected: false, remembered: true, authenticated: true },
              { name: 'vivo X300 Pro', mac: 'AA:BB:CC:DD:EE:04', connected: true, remembered: true, authenticated: true },
            ],
          };
        }
        return { ok: false };
      },
    },
  });
  const port = await listenWithRetry(app.server, 0);
  const reqJson = (method, p, body) =>
    new Promise((resolve, reject) => {
      const data = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: p,
          method,
          headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            try {
              resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
            } catch (err) {
              reject(err);
            }
          });
        }
      );
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });

  try {
    const discRes = await reqJson('POST', '/api/tws/discover', {});
    assert.strictEqual(discRes.status, 200);
    assert.strictEqual(discRes.data.devices.length, 3);
    assert.deepStrictEqual(
      discRes.data.devices.map((d) => d.brand),
      ['vivo', 'oppo', 'huawei']
    );
    assert.strictEqual(discRes.data.allPairedDevices.length, 4);

    // OPPO Demo flow
    const opConn = await reqJson('POST', '/api/tws/connect', {
      demo: true,
      brand: 'oppo',
      name: 'OPPO Enco X4',
    });
    assert.strictEqual(opConn.status, 200);
    assert.strictEqual(opConn.data.tws.brand, 'oppo');
    let opSettled = null;
    for (let i = 0; i < 30; i += 1) {
      await new Promise((r) => setTimeout(r, 60));
      const st = (await reqJson('GET', '/api/tws/status')).data.tws;
      if (st.battery && st.battery.left.level !== null && st.firmware) {
        opSettled = st;
        break;
      }
    }
    assert.ok(opSettled, 'OPPO Demo should populate battery and firmware');
    await reqJson('POST', '/api/tws/noise', { mode: 0, level: 4 });
    await reqJson('POST', '/api/tws/eq', { code: 2 });
    await new Promise((r) => setTimeout(r, 50));
    const opAfter = (await reqJson('GET', '/api/tws/status')).data.tws;
    assert.strictEqual(opAfter.noiseMode, 0);
    assert.strictEqual(opAfter.eqMode, 2);
    await reqJson('POST', '/api/tws/disconnect', {});

    // Huawei Demo flow
    const hwConn = await reqJson('POST', '/api/tws/connect', {
      demo: true,
      brand: 'huawei',
      name: 'HUAWEI FreeBuds Pro 5',
    });
    assert.strictEqual(hwConn.status, 200);
    assert.strictEqual(hwConn.data.tws.brand, 'huawei');
    let hwSettled = null;
    for (let i = 0; i < 30; i += 1) {
      await new Promise((r) => setTimeout(r, 60));
      const st = (await reqJson('GET', '/api/tws/status')).data.tws;
      if (st.battery && st.battery.left.level !== null && st.multipoint && st.multipoint.length >= 2) {
        hwSettled = st;
        break;
      }
    }
    assert.ok(hwSettled, 'Huawei Demo should populate battery and multipoint');
    await reqJson('POST', '/api/tws/noise', { mode: 0, level: 3 });
    await reqJson('POST', '/api/tws/game', { enabled: true });
    await new Promise((r) => setTimeout(r, 50));
    const hwAfter = (await reqJson('GET', '/api/tws/status')).data.tws;
    assert.strictEqual(hwAfter.noiseMode, 0);
    assert.strictEqual(hwAfter.gameMode, true);
    await reqJson('POST', '/api/tws/disconnect', {});
  } finally {
    app.vivoTws.stop();
    await new Promise((r) => app.server.close(r));
  }
}

async function testAccountProfileNicknameHeadersAndUiOrderGuards() {
  let receivedHeaders = null;
  const mockGateway = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/vbusiness/account/getUserInfo') {
      receivedHeaders = req.headers;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          code: 0,
          msg: '成功',
          data: {
            userId: '42',
            nickName: '测试昵称',
            smallAvatar: 'https://example.com/avatar.png',
            phone: '138****0000',
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const gwPort = await listenWithRetry(mockGateway, 0);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-acct-test-'));
  const storePath = path.join(tmpDir, 'account.json');
  fs.writeFileSync(
    storePath,
    JSON.stringify({
      openId: 'c576208c6e0c5495',
      token: 'tok-xyz-123',
      nickName: '',
      cookies: { vivo_account_v_openId: 'c576208c6e0c5495' },
    }),
    'utf8'
  );

  try {
    const acctMgr = new VivoAccountManager({
      storePath,
      gatewayBaseUrl: `http://127.0.0.1:${gwPort}/vbusiness`,
    });
    const refreshed = await acctMgr.refreshProfile({ force: true });
    assert.ok(receivedHeaders, 'getUserInfo should be requested');
    assert.strictEqual(receivedHeaders.openid, 'c576208c6e0c5495');
    assert.strictEqual(receivedHeaders.token, 'tok-xyz-123');
    assert.strictEqual(refreshed.updated, true);
    assert.strictEqual(refreshed.account.nickName, '测试昵称');
    assert.strictEqual(acctMgr.getPublicAccount().nickName, '测试昵称');
    assert.strictEqual(acctMgr.getPublicAccount().avatar, 'https://example.com/avatar.png');

    // Persisted on disk
    const persisted = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    assert.strictEqual(persisted.nickName, '测试昵称');

    // Device info backfill ignores mismatched openId and accepts matching openId
    acctMgr.updateProfileFromDeviceInfo({ openid: 'other-open-id', nickName: '错误昵称' });
    assert.strictEqual(acctMgr.getPublicAccount().nickName, '测试昵称');
    acctMgr.updateProfileFromDeviceInfo({ openid: 'c576208c6e0c5495', nickName: '更新昵称' });
    assert.strictEqual(acctMgr.getPublicAccount().nickName, '更新昵称');

    // UI guards: sidebar label cleanup, connected earbud container, tool order, multi-brand controls
    const indexHtml = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(!indexHtml.includes('设备（可拖拽文件发送）'));
    assert.ok(/<div class="nav-label"(?:\s+[^>]*)?>设备<\/div>/.test(indexHtml));
    assert.ok(indexHtml.includes('id="navEarbudList"'));
    assert.ok(indexHtml.includes('id="twsDemoSelect"'));
    assert.ok(indexHtml.includes('id="twsOtherBrandSelect"'));

    const iConnect = indexHtml.indexOf('data-page="connect"');
    const iRelay = indexHtml.indexOf('data-page="relay"');
    const iCamera = indexHtml.indexOf('data-page="camera"');
    const iEarbuds = indexHtml.indexOf('data-page="earbuds"');
    const iLogs = indexHtml.indexOf('data-page="logs"');
    assert.ok(iConnect > 0 && iConnect < iRelay && iRelay < iCamera && iCamera < iEarbuds && iEarbuds < iLogs);
  } finally {
    await new Promise((r) => mockGateway.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testAppUpdaterAndPrefsEndpoints() {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
  assert.strictEqual(pkg.version, '1.3.6');

  const updater = require('../src/app-updater');
  assert.strictEqual(updater.compareSemver('1.3.6', '1.3.0'), 1);
  assert.strictEqual(updater.compareSemver('v1.1.0', '1.1.0'), 0);
  assert.strictEqual(updater.compareSemver('1.1.0', '1.1.0-beta.1'), 1);
  assert.strictEqual(updater.compareSemver('1.0.9', '1.1.0'), -1);

  let mode = 'newer';
  const mockGh = http.createServer((req, res) => {
    if (req.url.endsWith('/releases/latest')) {
      if (mode === '404-tags' || mode === '404-empty') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Not Found' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          tag_name: mode === 'same' ? 'v1.3.6' : 'v1.4.0',
          name: mode === 'same' ? 'v1.3.6' : 'v1.4.0 Release',
          html_url: `${updater.REPO_URL}/releases/tag/${mode === 'same' ? 'v1.3.6' : 'v1.4.0'}`,
          published_at: '2026-12-18T12:00:00Z',
          body: 'Fix & polish',
        })
      );
      return;
    }
    if (req.url.includes('/tags')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(mode === '404-empty' ? [] : [{ name: 'v1.3.7' }, { name: 'v1.0.0' }]));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const ghPort = await listenWithRetry(mockGh, 0);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-prefs-test-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');
  const prefsChanges = [];
  const app = createAppServer({
    callbackPort: 0,
    appPrefsPath: prefsPath,
    updateApiBaseUrl: `http://127.0.0.1:${ghPort}`,
    onAppPrefsChanged: (p) => prefsChanges.push(p),
  });
  const port = await listenWithRetry(app.server, 0);
  const reqJson = (method, p, body) =>
    new Promise((resolve, reject) => {
      const data = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: p,
          method,
          headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
        }
      );
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });

  try {
    // 1. /api/app/info + /api/status version & links
    const infoRes = await reqJson('GET', '/api/app/info');
    assert.strictEqual(infoRes.status, 200);
    assert.strictEqual(infoRes.data.version, '1.3.6');
    assert.strictEqual(infoRes.data.repoUrl, 'https://github.com/HanTangQWQ/vivo-connect-A-lightweight-client-for-vivo-Office-Kit');
    assert.strictEqual(infoRes.data.authorUrl, 'https://github.com/HanTangQWQ');

    // 2. /api/app/prefs persistence & invalid normalization
    const { DEFAULT_SIDEBAR_VISIBLE, normalizeSidebarOrder, SIDEBAR_ORDER_VERSION } = require('../src/app-prefs');
    const wpDefaults = {
      autoCheckUpdate: true,
      autoLaunch: false,
      autoLaunchMinimized: false,
      autoWirelessAdb: true,
      autoClipboardSync: true,
      demoMode: false,
      animationsEnabled: true,
      touchGlowEnabled: true,
      gpuAccelerationDisabled: false,
      cameraAutoPreviewOnStart: true,
      sidebarVisible: { ...DEFAULT_SIDEBAR_VISIBLE },
      sidebarOrder: normalizeSidebarOrder(),
      sidebarOrderVersion: SIDEBAR_ORDER_VERSION,
      wallpaperEnabled: false,
      wallpaperFile: '',
      wallpaperMime: '',
      wallpaperBlur: 12,
      wallpaperBrightness: 75,
      wallpaperOpacity: 50,
      accentSource: 'manual',
      manualAccent: '',
      wallpaperAccent: '',
      wallpaperPalette: [],
      wallpaperPreset: null,
      fontFamily: '',
      fontSize: 14,
      customFontFile: '',
      customFontName: '',
      customFontMime: '',
      musicAccentMode: 'cover',
      musicPillTextMode: 'lyric',
      musicPillStyle: 'detailed',
      musicStageLyricsEnabled: true,
      musicRealtimeVisualizer: true,
      musicPillWidth: 240,
      musicPanelScale: 100,
      musicStageLyricsScale: 100,
      musicStageLyricsInset: 0,
      musicStageLyricsVInset: 0,
      musicStageLyricsWrap: 'wrap',
      musicLyricsOffsetMs: 0,
      mainWindowWidth: 0,
      mainWindowHeight: 0,
      mainWindowMaximized: false,
      mainWindowAlwaysOnTop: false,
      titlebarSearchVisible: true,
      titlebarSearchWidth: 380,
      titlebarAiVisible: true,
      titlebarMusicVisible: true,
      mirrorScreenPrivacy: false,
      autoMirrorOnConnect: false,
      defaultMirrorEngine: 'web',
      defaultMirrorQuality: 2,
      noteFontSize: 15,
      noteSortBy: 'update',
      noteSortOrder: 'desc',
      calendarTimezone: 'auto',
      calendarNotifyEnabled: true,
      calendarNotifyLeadMinutes: 15,
      onboardingCompleted: false,
    };
    const p0 = await reqJson('GET', '/api/app/prefs');
    assert.deepStrictEqual(p0.data.prefs, { closeBehavior: 'exit', mirrorAlwaysOnTop: false, largeFileWarnEnabled: true, ...wpDefaults });

    const p1 = await reqJson('POST', '/api/app/prefs', {
      closeBehavior: 'minimize',
      mirrorAlwaysOnTop: true,
      largeFileWarnEnabled: false,
    });
    assert.deepStrictEqual(p1.data.prefs, { closeBehavior: 'minimize', mirrorAlwaysOnTop: true, largeFileWarnEnabled: false, ...wpDefaults });
    assert.strictEqual(prefsChanges.length, 1);
    const saved = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    assert.deepStrictEqual(saved, { closeBehavior: 'minimize', mirrorAlwaysOnTop: true, largeFileWarnEnabled: false, ...wpDefaults });

    const pInvalid = await reqJson('POST', '/api/app/prefs', { closeBehavior: 'bogus' });
    assert.strictEqual(pInvalid.data.prefs.closeBehavior, 'minimize');

    // 3. /api/app/check-update scenarios: newer release, same version, 404 tag fallback, empty tags
    const uNew = await reqJson('GET', '/api/app/check-update');
    assert.strictEqual(uNew.data.ok, true);
    assert.strictEqual(uNew.data.hasUpdate, true);
    assert.strictEqual(uNew.data.latestVersion, '1.4.0');

    mode = 'same';
    const uSame = await reqJson('GET', '/api/app/check-update');
    assert.strictEqual(uSame.data.ok, true);
    assert.strictEqual(uSame.data.hasUpdate, false);

    mode = '404-tags';
    const uTag = await reqJson('GET', '/api/app/check-update');
    assert.strictEqual(uTag.data.ok, true);
    assert.strictEqual(uTag.data.source, 'tag');
    assert.strictEqual(uTag.data.latestVersion, '1.3.7');
    assert.strictEqual(uTag.data.hasUpdate, true);

    mode = '404-empty';
    const uEmpty = await reqJson('GET', '/api/app/check-update');
    assert.strictEqual(uEmpty.data.ok, true);
    assert.strictEqual(uEmpty.data.source, 'none');
    assert.strictEqual(uEmpty.data.hasUpdate, false);
  } finally {
    app.vivoTws.stop();
    await new Promise((r) => app.server.close(r));
    await new Promise((r) => mockGh.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testV110UiAndElectronGuards() {
  const rootDir = path.resolve(__dirname, '..');
  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  const mirrorHtml = fs.readFileSync(path.join(rootDir, 'public', 'mirror.html'), 'utf8');
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  const mainPreload = fs.readFileSync(path.join(rootDir, 'electron', 'main-preload.js'), 'utf8');
  const mirrorPreloadPath = path.join(rootDir, 'electron', 'mirror-preload.js');
  assert.ok(fs.existsSync(mirrorPreloadPath), 'mirror-preload.js must exist');
  const mirrorPreload = fs.readFileSync(mirrorPreloadPath, 'utf8');

  // Settings converted from modal to right-pane page
  assert.ok(!indexHtml.includes('id="settingsModal"'));
  assert.ok(indexHtml.includes('id="page-settings"'));
  assert.ok(indexHtml.includes('data-page="settings"'));
  assert.ok(indexHtml.includes('class="settings-cat-title"'));

  // Logs hidden by default + 显示日志 setting toggle
  assert.ok(indexHtml.includes('id="navLogsBtn"'));
  assert.ok(indexHtml.includes('id="navLogsBtn" class="nav" data-page="logs" onclick="navTo(\'logs\')" style="display:none;"'));
  assert.ok(indexHtml.includes('id="showLogsCheck"'));
  assert.ok(indexHtml.includes('>显示日志<'));
  assert.ok(!indexHtml.includes('>记录日志<'));

  // Theme accent color, close behavior, mirror always-on-top default, calendar year view, about links
  assert.ok(indexHtml.includes('id="accentColorPicker"'));
  assert.ok(indexHtml.includes('id="closeBehaviorMinimize"'));
  assert.ok(indexHtml.includes('id="closeBehaviorExit"'));
  assert.ok(indexHtml.includes('id="mirrorAlwaysOnTopCheck"'));
  assert.ok(indexHtml.includes('id="calViewBtnYear"'));
  assert.ok(indexHtml.includes('id="calYearView"'));
  assert.ok(indexHtml.includes('id="btnCheckUpdate"'));
  assert.ok(indexHtml.includes('https://github.com/HanTangQWQ/vivo-connect-A-lightweight-client-for-vivo-Office-Kit'));
  assert.ok(indexHtml.includes('https://github.com/HanTangQWQ'));
  assert.ok(indexHtml.includes('v1.3.6'));

  // Earbud noise card symmetry & hover tooltip cleanup
  assert.ok(indexHtml.includes('.tws-grid > .card { margin: 0 !important; display: flex; flex-direction: column; }'));
  assert.ok(!indexHtml.includes('点击进入文件管理'));
  assert.ok(!indexHtml.includes('点击打开耳机专区控制'));
  assert.ok(indexHtml.includes('data-full-name='));

  // Mirror always-on-top + Electron IPC + taller default window
  assert.ok(mirrorHtml.includes('id="btnAlwaysOnTop"'));
  assert.ok(mirrorHtml.includes('toggleAlwaysOnTop'));
  assert.ok(mirrorPreload.includes('mirror-set-always-on-top'));
  assert.ok(mainPreload.includes("ipcRenderer.send('win-ctl', 'quit')"));
  assert.ok(mainJs.includes('mirror-preload.js'));
  assert.ok(mainJs.includes('mirror-set-always-on-top'));
  assert.ok(mainJs.includes("currentAppPrefs.closeBehavior === 'minimize'"));
  assert.ok(mainJs.includes('960'));
  assert.ok(mainJs.includes('ready-to-show'));

  // CSS brace balance & settings card placement + motion keyframes guards
  const cssMatch = indexHtml.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(cssMatch, 'index.html must contain style block');
  let cssDepth = 0;
  for (const ch of cssMatch[1]) {
    if (ch === '{') cssDepth += 1;
    else if (ch === '}') {
      cssDepth -= 1;
      assert.ok(cssDepth >= 0, 'CSS in index.html must not contain unmatched closing brace');
    }
  }
  assert.strictEqual(cssDepth, 0, 'CSS braces in index.html must be balanced');

  const idxSettingsPage = indexHtml.indexOf('id="page-settings"');
  const idxAutoConn = indexHtml.indexOf('id="autoConnectCheck"');
  const idxMirrorScreenOff = indexHtml.indexOf('id="mirrorScreenOffCheck"');
  assert.ok(idxSettingsPage > 0 && idxAutoConn > idxSettingsPage && idxMirrorScreenOff > idxSettingsPage, 'autoConnectCheck and mirrorScreenOffCheck should be moved into #page-settings');
  assert.ok(!indexHtml.includes('剪贴板与选项'));

  for (const kf of ['@keyframes appShellEnter', '@keyframes cardSpringUp', '@keyframes cardFadeIn', '@keyframes modalSpringUp', '@keyframes topbarFadeUp', '@keyframes calViewEnter', '@keyframes navSlideIn', '@keyframes navConnectPulse']) {
    assert.ok(indexHtml.includes(kf), `index.html should define ${kf}`);
  }
  assert.ok(indexHtml.includes('.spring-card-in'));
  assert.ok(indexHtml.includes('linear(0, 0.0653 4.2%'), 'spring-card-in should use physics-based linear() spring easing');
  assert.ok(indexHtml.includes('button.nav:hover:not(:disabled)'), 'sidebar nav buttons should define hover-lift styles');
  assert.ok(indexHtml.includes('transform: translateY(-3px);'), 'sidebar nav hover-lift should translate upward');
  assert.ok(indexHtml.includes('.notes-col, .player-bar'), 'animatePageCards should cover notes columns and recorder player bar');
  assert.ok(indexHtml.includes("ev.animationName !== 'cardSpringUp'"), 'spring cleanup should wait for cardSpringUp rather than cardFadeIn');
  assert.ok(indexHtml.includes('.ui-select-menu'), 'index.html should style animated select dropdown menu');
  assert.ok(indexHtml.includes('interpolate-size: allow-keywords;'), 'index.html should enable intrinsic size interpolation for collapse transitions');
  assert.ok(indexHtml.includes('details::details-content'), 'index.html should animate details disclosures');
  assert.ok(mirrorHtml.includes('.ui-select-menu'), 'mirror.html should style animated select dropdown menu');
  assert.ok(mirrorHtml.includes('grid-template-rows: 0fr;'), 'mirror.html dropdowns should support collapse animation');
  assert.ok(indexHtml.includes('请前往连接中心手动连接'));
  assert.ok(indexHtml.includes("'前往连接中心'"));

  // Execute inline scripts in minimal DOM VM to catch top-level TDZ / ReferenceError regressions
  const vm = require('vm');
  const runInlineVm = (html, fileLabel) => {
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.ok(scripts.length > 0, `${fileLabel} must contain inline script`);
    const mkEl = () => ({
      style: { setProperty() {}, removeProperty() {} },
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      setAttribute() {},
      getAttribute() { return ''; },
      addEventListener() {},
      removeEventListener() {},
      appendChild() {},
      querySelector() { return mkEl(); },
      querySelectorAll() { return []; },
      closest() { return null; },
      children: [],
      parentElement: null,
      getContext() { return { clearRect() {}, drawImage() {} }; },
      getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
      options: [],
      value: '',
      checked: false,
      textContent: '',
      innerHTML: '',
      width: 720,
      height: 1600,
    });
    const doc = {
      documentElement: mkEl(),
      body: mkEl(),
      title: '',
      getElementById() { return mkEl(); },
      querySelector() { return mkEl(); },
      querySelectorAll() { return []; },
      addEventListener() {},
      createElement() { return mkEl(); },
      visibilityState: 'visible',
    };
    const ctx = {
      window: null,
      document: doc,
      addEventListener() {},
      removeEventListener() {},
      localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
      navigator: { clipboard: {} },
      location: { search: '', host: '127.0.0.1:18380', protocol: 'http:' },
      URLSearchParams,
      fetch: () => new Promise(() => {}),
      EventSource: function () { this.addEventListener = () => {}; },
      WebSocket: function () {},
      setTimeout,
      setInterval: () => 0,
      clearTimeout,
      clearInterval: () => {},
      console,
      Date,
      Math,
      JSON,
      Object,
      Array,
      Map,
      Set,
      Promise,
      Number,
      String,
      Boolean,
      RegExp,
      Error,
      parseInt,
      parseFloat,
      isNaN,
      encodeURIComponent,
      decodeURIComponent,
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    for (let i = 0; i < scripts.length; i += 1) {
      vm.runInContext(scripts[i], ctx, { filename: `${fileLabel}#${i}` });
    }
    return ctx;
  };

  const idxCtx = runInlineVm(indexHtml, 'public/index.html');
  for (const fnName of ['navTo', 'openSettings', 'openAppPage', 'setAccentColor', 'setShowLogs', 'renderCalendarYear', 'checkAppUpdate', 'animateSpringElements', 'animatePageCards', 'initAnimatedSelects', 'initTouchGlow', 'setAnimationsEnabled', 'setTouchGlowEnabled', 'setGpuAccelerationDisabled', 'isMotionReduced', 'autoConnectPreconnectDevice', 'autoConnectPreconnectDevices']) {
    assert.strictEqual(typeof idxCtx[fnName], 'function', `${fnName} must be defined after top-level execution`);
  }

  // Verify 3-attempt per-device auto-preconnect retry + success-on-retry logic
  let failCalls = 0;
  idxCtx.connectEs = async () => {
    failCalls += 1;
    return { ok: false, error: 'timeout' };
  };
  const failRes = await idxCtx.autoConnectPreconnectDevice(
    { deviceId: 'dev-fail', deviceName: 'Test Phone', deviceType: 'phone', source: 'es-preconnect' },
    { maxAttempts: 3, retryDelayMs: 1 }
  );
  assert.strictEqual(failCalls, 3);
  assert.strictEqual(failRes.ok, false);
  assert.strictEqual(failRes.attempts, 3);

  let retryCalls = 0;
  idxCtx.connectEs = async () => {
    retryCalls += 1;
    return retryCalls === 2 ? { ok: true, connection: { status: 'connected' } } : { ok: false, error: 'busy' };
  };
  const okRes = await idxCtx.autoConnectPreconnectDevice(
    { deviceId: 'dev-ok', deviceName: 'Test Pad', deviceType: 'pad', source: 'es-preconnect' },
    { maxAttempts: 3, retryDelayMs: 1 }
  );
  assert.strictEqual(retryCalls, 2);
  assert.strictEqual(okRes.ok, true);
  assert.strictEqual(okRes.attempts, 2);

  // Verify round-robin 3-round auto-preconnect across multiple devices
  const rrCalls = [];
  const rrCounts = { 'dev-a': 0, 'dev-b': 0, 'dev-c': 0 };
  vm.runInContext('state.autoConnectSuspended = false;', idxCtx);
  idxCtx.connectEs = async (_source, deviceId) => {
    rrCalls.push(deviceId);
    rrCounts[deviceId] = (rrCounts[deviceId] || 0) + 1;
    if (deviceId === 'dev-c' && rrCounts[deviceId] === 1) return { ok: true, connection: { status: 'connected' } };
    if (deviceId === 'dev-b' && rrCounts[deviceId] === 2) return { ok: true, connection: { status: 'connected' } };
    return { ok: false, error: 'step2 timeout' };
  };
  const rrRes = await idxCtx.autoConnectPreconnectDevices(
    [
      { deviceId: 'dev-a', deviceName: 'Phone A', deviceType: 'phone', source: 'es-preconnect' },
      { deviceId: 'dev-b', deviceName: 'Pad B', deviceType: 'pad', source: 'es-preconnect' },
      { deviceId: 'dev-c', deviceName: 'Phone C', deviceType: 'phone', source: 'es-preconnect' },
    ],
    { maxRounds: 3, retryDelayMs: 1 }
  );
  assert.deepStrictEqual(rrCalls, ['dev-a', 'dev-b', 'dev-c', 'dev-a', 'dev-b', 'dev-a']);
  assert.strictEqual(rrRes.ok, false);
  assert.strictEqual(rrRes.roundsRun, 3);
  assert.deepStrictEqual(Array.from(rrRes.failedNames), ['Phone A']);

  // Verify suspended auto-connect stops immediately without reporting failedNames
  vm.runInContext('state.autoConnectSuspended = true;', idxCtx);
  const suspCalls = [];
  idxCtx.connectEs = async (_s, id) => { suspCalls.push(id); return { ok: false, error: 'should not run' }; };
  const suspRes = await idxCtx.autoConnectPreconnectDevices(
    [{ deviceId: 'dev-x', deviceName: 'Phone X', deviceType: 'phone', source: 'es-preconnect' }],
    { maxRounds: 3, retryDelayMs: 1 }
  );
  assert.strictEqual(suspCalls.length, 0);
  assert.strictEqual(suspRes.suspended, true);
  assert.deepStrictEqual(Array.from(suspRes.failedNames), []);
  vm.runInContext('state.autoConnectSuspended = false;', idxCtx);
  const mirCtx = runInlineVm(mirrorHtml, 'public/mirror.html');
  assert.strictEqual(typeof mirCtx.toggleAlwaysOnTop, 'function');
}

async function testAdbPowerButtonScreenOffControl() {
  const flush = () => new Promise((r) => setTimeout(r, 15));

  // 1. ScrcpyMirrorSession: keycode 26 toggles hardware display power without injecting KEYCODE_POWER
  const scrcpyCalls = [];
  const scrcpyWrites = [];
  const scrcpySess = new ScrcpyMirrorSession({
    adbManager: {
      async runAdb(args) {
        const cmdLine = args.slice(3).join(' ');
        scrcpyCalls.push(cmdLine);
        if (cmdLine === 'cmd display get-brightness') return { stdout: '0.42' };
        if (cmdLine === 'settings get system screen_brightness') return { stdout: '108' };
        if (cmdLine === 'settings get system screen_brightness_mode') return { stdout: '1' };
        return { stdout: '' };
      },
    },
    serial: 'PHONE-SCRCPY',
    slot: 'phone',
  });
  scrcpySess.running = true;
  scrcpySess._controlSocket = {
    destroyed: false,
    writable: true,
    write(buf) {
      scrcpyWrites.push(Buffer.from(buf));
    },
  };
  // Pre-cache display state like startup pre-capture does
  await scrcpySess._captureDisplayState();
  scrcpyCalls.length = 0;

  // setScreenOff(true) with cached state must write [0x0a, 0x00] synchronously with 0 ADB calls
  const syncPromise = scrcpySess.setScreenOff(true);
  assert.strictEqual(scrcpyWrites.length, 1);
  assert.ok(scrcpyWrites[0].equals(Buffer.from([0x0a, 0x00])));
  assert.strictEqual(scrcpyCalls.length, 0);
  await syncPromise;
  assert.strictEqual(scrcpySess.screenOff, true);

  // Restore via power button tap (action 0 then action 1)
  assert.strictEqual(scrcpySess.sendControl({ type: 'keycode', action: 0, keycode: 26 }), true);
  assert.strictEqual(scrcpySess.sendControl({ type: 'keycode', action: 1, keycode: 26 }), true);
  await flush();
  assert.strictEqual(scrcpySess.screenOff, false);
  assert.strictEqual(scrcpyWrites.length, 2);
  assert.ok(scrcpyWrites[1].equals(Buffer.from([0x0a, 0x01])));
  assert.ok(!scrcpyWrites.some((b) => b[0] === 0x00), 'Must never emit TYPE_INJECT_KEYCODE for keycode 26');

  // Tap again (action 0 then action 1) -> turns screen off once, key-up ignored
  assert.strictEqual(scrcpySess.sendControl({ type: 'keycode', action: 0, keycode: 26 }), true);
  assert.strictEqual(scrcpySess.sendControl({ type: 'keycode', action: 1, keycode: 26 }), true);
  await flush();
  assert.strictEqual(scrcpySess.screenOff, true);
  assert.strictEqual(scrcpyWrites.length, 3);
  assert.ok(scrcpyWrites[2].equals(Buffer.from([0x0a, 0x00])));
  assert.ok(!scrcpyWrites.some((b) => b[0] === 0x00), 'Must never emit TYPE_INJECT_KEYCODE for keycode 26');

  // 2. AdbMirrorSession fallback: keycode 26 toggles screen-off保控 without input keyevent 26
  const adbCalls = [];
  const adbSess = new AdbMirrorSession({
    adbManager: {
      async runAdb(args) {
        const cmdLine = args.slice(3).join(' ');
        adbCalls.push(cmdLine);
        if (cmdLine === 'settings get system screen_brightness') return { stdout: '120' };
        if (cmdLine === 'settings get system screen_brightness_mode') return { stdout: '0' };
        if (cmdLine === 'settings get global stay_on_while_plugged_in') return { stdout: '0' };
        if (cmdLine === 'cmd display get-brightness') return { stdout: '0.5' };
        return { stdout: '' };
      },
    },
    serial: 'PHONE-ADB',
    slot: 'phone',
  });
  adbSess.running = true;

  assert.strictEqual(adbSess.sendControl({ type: 'keycode', action: 0, keycode: 26 }), true);
  assert.strictEqual(adbSess.sendControl({ type: 'keycode', action: 1, keycode: 26 }), true);
  await flush();
  assert.strictEqual(adbSess.screenOff, true);
  assert.ok(!adbCalls.includes('input keyevent 26'), 'Must never run input keyevent 26');

  assert.strictEqual(adbSess.sendControl({ type: 'keycode', action: 0, keycode: 26 }), true);
  assert.strictEqual(adbSess.sendControl({ type: 'keycode', action: 1, keycode: 26 }), true);
  await flush();
  assert.strictEqual(adbSess.screenOff, false);
  assert.ok(!adbCalls.includes('input keyevent 26'), 'Must never run input keyevent 26');

  // 3. WebMirrorManager: ADB session serializes keycode 26 toggles and broadcasts meta; 10381 forwards KEYCODE_EVENT
  const mgr = new WebMirrorManager();
  const toggleOrder = [];
  let releaseFirst;
  const firstGate = new Promise((r) => { releaseFirst = r; });
  let adbScreenOffState = false;
  let adbSendControlCalls = 0;

  const broadcasted = [];
  const fakeAdbSession = {
    source: 'adb',
    running: true,
    quality: 2,
    targetFps: 60,
    screenOff: false,
    screenOffMode: '',
    audioOutput: 'phone',
    deviceName: 'Test Phone',
    width: 1260,
    height: 2800,
    codec: 'avc1.64002a',
    viewers: new Set(),
    adbSession: {
      sendControl() {
        adbSendControlCalls += 1;
        return true;
      },
      async setScreenOff(enabled) {
        toggleOrder.push(Boolean(enabled));
        if (toggleOrder.length === 1) {
          await firstGate;
        }
        adbScreenOffState = Boolean(enabled);
        return { screenOff: adbScreenOffState, mode: adbScreenOffState ? 'scrcpy-power-off' : '' };
      },
    },
  };
  mgr.sessions.set('phone', fakeAdbSession);
  mgr._broadcastJson = (_sess, payload) => broadcasted.push(payload);

  // Rapid double-tap on power button: down -> up (first), down -> up (second)
  assert.strictEqual(mgr.sendControl('phone', { type: 'keycode', action: 0, keycode: 26 }), true);
  assert.strictEqual(mgr.sendControl('phone', { type: 'keycode', action: 1, keycode: 26 }), true);
  assert.strictEqual(mgr.sendControl('phone', { type: 'keycode', action: 0, keycode: 26 }), true);
  assert.strictEqual(mgr.sendControl('phone', { type: 'keycode', action: 1, keycode: 26 }), true);
  await flush();
  assert.deepStrictEqual(toggleOrder, [true], 'Second toggle must wait until first toggle finishes');
  releaseFirst();
  await fakeAdbSession._screenOffChain;
  assert.deepStrictEqual(toggleOrder, [true, false]);
  assert.strictEqual(adbSendControlCalls, 0, 'WebMirrorManager must intercept keycode 26 before adbSession.sendControl');
  assert.strictEqual(fakeAdbSession.screenOff, false);
  assert.strictEqual(fakeAdbSession._pendingScreenOff, undefined);
  assert.strictEqual(broadcasted.length, 2);
  assert.strictEqual(broadcasted[0].type, 'meta');
  assert.strictEqual(broadcasted[0].screenOff, true);
  assert.strictEqual(broadcasted[1].type, 'meta');
  assert.strictEqual(broadcasted[1].screenOff, false);

  // 10381 session still forwards KEYCODE_EVENT(26) unchanged
  const sent10381 = [];
  mgr.sessions.set('pad', {
    source: '10381',
    running: true,
    sessionId: 7,
    controlWs: {
      readyState: 1,
      send(msg) {
        sent10381.push(msg);
      },
    },
  });
  assert.strictEqual(mgr.sendControl('pad', { type: 'keycode', action: 0, keycode: 26 }), true);
  assert.strictEqual(mgr.sendControl('pad', { type: 'keycode', action: 1, keycode: 26 }), true);
  assert.strictEqual(sent10381.length, 2);
  assert.ok(sent10381[0].startsWith('KEYCODE_EVENT:') && sent10381[0].includes('"keycode":26'));
  assert.ok(sent10381[1].startsWith('KEYCODE_EVENT:') && sent10381[1].includes('"keycode":26'));

  // 4. adb-evdev-grab helpers: parseTouchscreenEventPaths, buildEvdevGrabDex, buildTouchGuardShellScript, isPhysicalPowerKeyDownLine
  const sampleDumpsysInput = [
    'Event Hub State:',
    '  BuiltInKeyboardId: -2',
    '  Devices:',
    '    1: Xiaomi Smart Band 10 7483',
    '      Classes: KEYBOARD | BATTERY | EXTERNAL',
    '      Path: /dev/input/event8',
    '    2: vivo_ts',
    '      Classes: KEYBOARD | TOUCH | TOUCH_MT | BATTERY',
    '      Path: /dev/input/event6',
    '    3: vivo_ts_fp',
    '      Classes: KEYBOARD | TOUCH | TOUCH_MT | BATTERY',
    '      Path: /dev/input/event5',
    '    4: virtual_touch',
    '      Classes: TOUCH | TOUCH_MT | VIRTUAL',
    '      Path: /dev/input/event9',
    '    5: gpio-keys',
    '      Classes: KEYBOARD',
    '      Path: /dev/input/event0',
    'Input Reader State:',
    '  Device 7: vivo_ts',
  ].join('\n');
  assert.deepStrictEqual(parseTouchscreenEventPaths(sampleDumpsysInput), [
    '/dev/input/event6',
    '/dev/input/event5',
  ]);

  const dexBuf = buildEvdevGrabDex();
  assert.strictEqual(dexBuf.subarray(0, 8).toString('latin1'), 'dex\n035\0');
  assert.strictEqual(dexBuf.readUInt32LE(32), dexBuf.length);
  const expectedSha1 = crypto.createHash('sha1').update(dexBuf.subarray(32)).digest();
  assert.ok(dexBuf.subarray(12, 32).equals(expectedSha1), 'DEX SHA-1 signature must match');
  let a = 1;
  let b = 0;
  for (let i = 12; i < dexBuf.length; i += 1) {
    a = (a + dexBuf[i]) % 65521;
    b = (b + a) % 65521;
  }
  const expectedAdler = ((b << 16) | a) >>> 0;
  assert.strictEqual(dexBuf.readUInt32LE(8), expectedAdler, 'DEX Adler-32 checksum must match');
  assert.ok(dexBuf.includes(Buffer.from('LEvdevGrab;')));
  assert.ok(dexBuf.includes(Buffer.from('Landroid/system/Os;')));

  const fullScript = buildTouchGuardShellScript({
    eventPaths: ['/dev/input/event6', '/dev/input/event5', '/dev/input/event6; rm -rf /'],
  });
  assert.ok(fullScript.includes('app_process / EvdevGrab /dev/input/event6 /dev/input/event5'));
  assert.ok(!fullScript.includes('rm -rf'));
  assert.ok(fullScript.includes('getevent -l'));
  assert.ok(fullScript.includes('cmd display power-reset 0'));
  assert.ok(fullScript.includes('input keyevent 224'));

  const fallbackScript = buildTouchGuardShellScript({ eventPaths: [] });
  assert.ok(fallbackScript.includes('__VIVO_TOUCH_GUARD_READY__:0'));
  assert.ok(!fallbackScript.includes('app_process / EvdevGrab'));

  assert.strictEqual(isPhysicalPowerKeyDownLine('/dev/input/event1: EV_KEY       KEY_POWER            DOWN'), true);
  assert.strictEqual(isPhysicalPowerKeyDownLine('/dev/input/event1: EV_KEY       KEY_POWER            UP'), false);
  assert.strictEqual(isPhysicalPowerKeyDownLine('/dev/input/event1: EV_KEY       KEY_VOLUMEUP         DOWN'), false);

  // 5. ScrcpyMirrorSession physical KEY_POWER DOWN watcher triggers onRequestScreenOn once and _stopTouchGuard writes 'w\n'
  let wakeCount = 0;
  const wakeSess = new ScrcpyMirrorSession({
    adbManager: { async runAdb() { return { stdout: '' }; } },
    serial: 'PHONE-WAKE',
    slot: 'phone',
    onRequestScreenOn: () => { wakeCount += 1; },
  });
  wakeSess.running = true;
  wakeSess.screenOff = true;
  wakeSess._handleTouchGuardLine('/dev/input/event1: EV_KEY       KEY_POWER            DOWN');
  wakeSess._handleTouchGuardLine('/dev/input/event1: EV_KEY       KEY_POWER            DOWN');
  await new Promise((r) => setTimeout(r, 220));
  assert.strictEqual(wakeCount, 1);

  const writtenChunks = [];
  let stdinEnded = false;
  let fakeClosed = false;
  wakeSess._touchGuardProc = {
    killed: false,
    stdin: {
      destroyed: false,
      writable: true,
      write(data) { writtenChunks.push(data); },
      end() { stdinEnded = true; },
    },
    once(ev, cb) {
      if (ev === 'close') {
        fakeClosed = true;
        setImmediate(cb);
      }
    },
    kill() {},
  };
  await wakeSess._stopTouchGuard({ waitMs: 200 });
  assert.deepStrictEqual(writtenChunks, ['w\n']);
  assert.strictEqual(stdinEnded, true);
  assert.strictEqual(fakeClosed, true);
  assert.strictEqual(wakeSess._touchGuardProc, null);
}

async function testNoteMarkdownAndExportWorkflow() {
  // 1. Filename sanitization
  assert.strictEqual(sanitizeExportFileName('会议纪要: Q4/计划*?.md', 'note'), '会议纪要 Q4 计划 .md');
  assert.strictEqual(sanitizeExportFileName('   ', 'fallback'), 'fallback');

  // 2. Minimal 1x1 PNG fixture
  const png1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  assert.deepStrictEqual(readImageDimensions(png1x1, 'image/png'), { width: 1, height: 1 });

  // 3. Markdown -> OriginOS HTML (including XSS sanitization)
  const mdInput = [
    '# 周会纪要',
    '',
    '这里有 **加粗**、*斜体*、~~删除~~、==重点高亮==、`code()`、[安全链接](https://example.com) 和 [恶意](javascript:alert(1))。',
    '',
    '<script>alert(1)</script>',
    '',
    '- [x] 完成接口设计',
    '- [ ] 联调测试',
    '',
    '- 列表 A',
    '- 列表 B',
    '',
    '> 引用说明',
    '',
    '```js',
    'console.log("hi");',
    '```',
    '',
    '| 列1 | 列2 |',
    '| --- | --- |',
    '| 值1 | 值2 |',
    '',
    '---',
  ].join('\n');

  const vnoteHtml = markdownToVnoteHtml(mdInput);
  assert.ok(vnoteHtml.includes('<h1>周会纪要</h1>'));
  assert.ok(vnoteHtml.includes('<strong>加粗</strong>'));
  assert.ok(vnoteHtml.includes('<em>斜体</em>'));
  assert.ok(vnoteHtml.includes('<del>删除</del>'));
  assert.ok(vnoteHtml.includes('<vnote-mark type="1" vcolor="yellow">重点高亮</vnote-mark>'));
  assert.ok(vnoteHtml.includes('<code>code()</code>'));
  assert.ok(vnoteHtml.includes('href="https://example.com"'));
  assert.ok(!vnoteHtml.includes('javascript:alert'));
  assert.ok(!vnoteHtml.includes('<script>'));
  assert.ok(vnoteHtml.includes('<todo-item done="true">'));
  assert.ok(vnoteHtml.includes('<todo-item done="false">'));
  assert.ok(vnoteHtml.includes('<vnote-divider'));
  assert.ok(vnoteHtml.includes('<table><thead><tr><th>列1</th><th>列2</th></tr></thead>'));
  assert.ok(vnoteHtml.includes('<blockquote>'));
  assert.ok(vnoteHtml.includes('data-lang="js"'));

  // 4. OriginOS HTML (including vnote-table / vnote-image / vnote-mark) -> Markdown & Plain Text
  const originHtml = [
    vnoteHtml,
    '<vnote-table><table-tr><table-td>原子表头</table-td><table-td>备注</table-td></table-tr><table-tr><table-td>A</table-td><table-td>B</table-td></table-tr></vnote-table>',
    '<vnote-image guid="img123" filename="photo.png"></vnote-image>',
    '<vnote-audio2 guid="aud456" filename="voice.m4a" name="录音片段"></vnote-audio2>',
  ].join('');

  const mdOut = vnoteHtmlToMarkdown(originHtml, { title: '导出测试', includeTitle: true });
  assert.ok(mdOut.markdown.startsWith('# 导出测试'));
  assert.ok(mdOut.markdown.includes('==重点高亮=='));
  assert.ok(mdOut.markdown.includes('- [x] 完成接口设计'));
  assert.ok(mdOut.markdown.includes('- [ ] 联调测试'));
  assert.ok(mdOut.markdown.includes('| 原子表头 | 备注 |'));
  assert.ok(mdOut.markdown.includes('![photo.png](photo.png)'));
  assert.ok(mdOut.markdown.includes('🎵 录音片段'));
  assert.strictEqual(mdOut.attachments.length, 2);

  const plainOut = vnoteHtmlToPlainText(originHtml, { title: '导出测试', includeTitle: true });
  assert.ok(plainOut.includes('导出测试'));
  assert.ok(plainOut.includes('[x] 完成接口设计'));
  assert.ok(plainOut.includes('[图片: photo.png]'));
  assert.ok(!plainOut.includes('<vnote-mark'));

  // 5. Word .docx build & ZIP inspection
  const docxBuf = buildNoteDocxBuffer({
    title: 'Word测试笔记',
    html: originHtml,
    updatedAt: '2026-12-19 12:00',
    images: [{ guid: 'img123', filename: 'photo.png', buffer: png1x1, mimeType: 'image/png' }],
  });
  const docxEntries = parseZipEntries(docxBuf);
  assert.ok(docxEntries.has('[Content_Types].xml'));
  assert.ok(docxEntries.has('_rels/.rels'));
  assert.ok(docxEntries.has('word/styles.xml'));
  assert.ok(docxEntries.has('word/_rels/document.xml.rels'));
  assert.ok(docxEntries.has('word/document.xml'));
  assert.ok(docxEntries.has('word/media/image1.png'));
  assert.ok(docxEntries.get('word/media/image1.png').equals(png1x1));
  const docXml = docxEntries.get('word/document.xml').toString('utf8');
  assert.ok(docXml.includes('Word测试笔记'));
  assert.ok(docXml.includes('w:val="Heading1"'));
  assert.ok(docXml.includes('<w:tbl>'));
  assert.ok(docXml.includes('<w:drawing>'));
  assert.ok(docXml.includes('FFF3A8')); // highlight shading
  assert.ok(docXml.includes('☑ '));

  // 6. Markdown .zip bundle build & ZIP inspection
  const mdZipBuf = buildNoteMarkdownZipBuffer({
    title: '打包笔记',
    markdown: '# 打包笔记\n\n![photo.png](attachments/photo.png)\n',
    attachments: [{ zipPath: 'attachments/photo.png', buffer: png1x1 }],
  });
  const mdZipEntries = parseZipEntries(mdZipBuf);
  assert.ok(mdZipEntries.has('打包笔记.md'));
  assert.ok(mdZipEntries.has('attachments/photo.png'));
  assert.ok(mdZipEntries.get('attachments/photo.png').equals(png1x1));

  // 7. Generic ZIP sanity check
  const genericZip = createZipBuffer([{ name: 'hello.txt', data: '你好世界' }]);
  assert.strictEqual(parseZipEntries(genericZip).get('hello.txt').toString('utf8'), '你好世界');

  // 8. HTTP end-to-end tests against createAppServer
  const fakeApp = createAppServer({ callbackPort: 0 });
  const fakePort = await listenWithRetry(fakeApp.server, 0);
  const reqPost = (urlPath, payload) => new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const r = http.request({
      hostname: '127.0.0.1',
      port: fakePort,
      path: urlPath,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    r.write(body);
    r.end();
  });

  try {
    const conv1 = await reqPost('/api/notes/markdown/convert', {
      direction: 'md2html',
      content: '## 标题\n\n==重点==',
    });
    assert.strictEqual(conv1.status, 200);
    const conv1Json = JSON.parse(conv1.body.toString('utf8'));
    assert.strictEqual(conv1Json.ok, true);
    assert.ok(conv1Json.html.includes('<h2>标题</h2>'));
    assert.ok(conv1Json.html.includes('<vnote-mark'));

    const conv2 = await reqPost('/api/notes/markdown/convert', {
      direction: 'html2md',
      content: conv1Json.html,
      title: '示例',
      includeTitle: true,
    });
    assert.strictEqual(conv2.status, 200);
    const conv2Json = JSON.parse(conv2.body.toString('utf8'));
    assert.ok(conv2Json.markdown.includes('# 示例'));
    assert.ok(conv2Json.markdown.includes('## 标题'));
    assert.ok(conv2Json.markdown.includes('==重点=='));

    const dataImgHtml = `<p>正文</p><img src="data:image/png;base64,${png1x1.toString('base64')}" alt="inline.png" />`;

    const expTxt = await reqPost('/api/notes/export', { format: 'txt', title: '测试导出', content: dataImgHtml });
    assert.strictEqual(expTxt.status, 200);
    assert.ok(String(expTxt.headers['content-type']).includes('text/plain'));
    assert.ok(String(expTxt.headers['content-disposition']).includes('.txt'));
    assert.ok(expTxt.body.toString('utf8').includes('测试导出'));

    const expMd = await reqPost('/api/notes/export', { format: 'md', title: '测试导出', content: conv1Json.html });
    assert.strictEqual(expMd.status, 200);
    assert.ok(String(expMd.headers['content-type']).includes('text/markdown'));
    assert.ok(expMd.body.toString('utf8').includes('==重点=='));

    const expPreview = await reqPost('/api/notes/export', { format: 'md-preview', title: '测试导出', content: dataImgHtml });
    assert.strictEqual(expPreview.status, 200);
    const previewJson = JSON.parse(expPreview.body.toString('utf8'));
    assert.strictEqual(previewJson.hasAttachments, true);
    assert.strictEqual(previewJson.attachmentCount, 1);

    const expZip = await reqPost('/api/notes/export', { format: 'md-zip', title: '测试导出', content: dataImgHtml });
    assert.strictEqual(expZip.status, 200);
    assert.ok(String(expZip.headers['content-type']).includes('application/zip'));
    const zipParsed = parseZipEntries(expZip.body);
    assert.ok(zipParsed.has('测试导出.md'));
    assert.ok(Array.from(zipParsed.keys()).some((k) => k.startsWith('attachments/')));

    const expDocx = await reqPost('/api/notes/export', { format: 'docx', title: '测试导出', content: dataImgHtml });
    assert.strictEqual(expDocx.status, 200);
    assert.ok(String(expDocx.headers['content-type']).includes('wordprocessingml.document'));
    const docxParsed = parseZipEntries(expDocx.body);
    assert.ok(docxParsed.has('word/document.xml'));
    assert.ok(docxParsed.has('word/media/image1.png'));

    const expBad = await reqPost('/api/notes/export', { format: 'pdf', title: '测试' });
    assert.strictEqual(expBad.status, 400);
  } finally {
    if (typeof fakeApp.server.closeAllConnections === 'function') fakeApp.server.closeAllConnections();
    await new Promise((r) => fakeApp.server.close(r));
  }

  // 9. UI guard checks
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  for (const token of [
    'id="btnNoteExport"',
    'id="noteExportMenu"',
    'id="noteMarkdownPane"',
    'id="noteMarkdownInput"',
    'id="noteMarkdownPreview"',
    'id="noteMdExportModal"',
    'id="noteMdFileInput"',
    'function setNoteEditorMode(',
    'function exportCurrentNote(',
    'function triggerImportMarkdownFile(',
    'function exportRichNoteAsImage(',
  ]) {
    assert.ok(indexHtml.includes(token), `public/index.html missing expected notes Markdown/export token: ${token}`);
  }
}

async function testMirrorEnhancementsAndCameraUninstall() {
  const vm = require('vm');
  const rootDir = path.resolve(__dirname, '..');
  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  const mirrorHtml = fs.readFileSync(path.join(rootDir, 'public', 'mirror.html'), 'utf8');
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  const mirrorPreload = fs.readFileSync(path.join(rootDir, 'electron', 'mirror-preload.js'), 'utf8');

  // 1. Notes export animated dropdown & Share Camera unregister UI guards
  assert.ok(indexHtml.includes('.note-export-menu-inner'), 'index.html should wrap #noteExportMenu with collapse inner container');
  assert.ok(indexHtml.includes('grid-template-rows: 0fr;'), 'index.html should animate #noteExportMenu collapse');
  assert.ok(indexHtml.includes('.note-export-menu, .note-export-menu.open'), 'index.html reduced-motion should include .note-export-menu');
  assert.ok(indexHtml.includes('id="camUninstallDriverBtn"'));
  assert.ok(indexHtml.includes('async function uninstallCameraDriver()'));

  // 2. Frameless mirror window + IPC guards
  assert.ok(mainJs.includes('frame: false'), 'mirror window must be frameless');
  assert.ok(mainJs.includes("ipcMain.handle('mirror-adapt-orientation'"));
  assert.ok(mainJs.includes("ipcMain.handle('mirror-sync-aspect'"));
  assert.ok(mainJs.includes("ipcMain.on('mirror-set-auto-hide-watch'"));
  assert.ok(mainJs.includes('mirror-hover-zone'));
  assert.ok(mainJs.includes('setAspectRatio'));
  assert.ok(mainJs.includes('getCursorScreenPoint'));
  assert.ok(mainJs.includes("win.on('resized'"));
  for (const token of ['minimize:', 'toggleMaximize:', 'close:', 'adaptOrientation:', 'syncAspectRatio:', 'setAutoHideWatch:', 'onHoverZone:']) {
    assert.ok(mirrorPreload.includes(token), `mirror-preload.js missing ${token}`);
  }

  // 3. mirror.html UI & orientation coordinate math verification
  for (const token of [
    'id="orientationSelect"',
    'value="default"',
    'value="left"',
    'value="right"',
    'id="autoHideTopbarCheck"',
    'id="autoHideNavbarCheck"',
    'body.auto-hide-topbar .topbar',
    'body.auto-hide-navbar .navbar',
    'id="btnPcScreenshot"',
    'id="btnPhoneScreenshot"',
    'id="mirrorWinCtls"',
    'id="mirrorToast"',
    '-webkit-app-region: drag',
    '-webkit-app-region: no-drag',
    'layoutCanvasToStage',
    'syncMirrorWindowAspect',
    'applyHoverZoneReveal',
    'getMirrorChromeHeight',
    'padding: 0;',
  ]) {
    assert.ok(mirrorHtml.includes(token), `mirror.html missing ${token}`);
  }
  assert.ok(!mirrorHtml.includes('id="mirrorSideRail"'), 'mirrorSideRail should be removed');
  const topbarBlock = mirrorHtml.slice(mirrorHtml.indexOf('<header class="topbar">'), mirrorHtml.indexOf('</header>'));
  const moreMenuBlock = mirrorHtml.slice(mirrorHtml.indexOf('id="moreMenu"'), mirrorHtml.indexOf('id="mirrorWinCtls"'));
  const navbarBlock = mirrorHtml.slice(mirrorHtml.indexOf('<footer class="navbar">'), mirrorHtml.indexOf('</footer>'));
  assert.ok(topbarBlock.indexOf('id="btnPower"') < topbarBlock.indexOf('id="moreMenu"'), 'btnPower should be in topbar before moreMenu');
  assert.ok(moreMenuBlock.includes('id="btnAlwaysOnTop"'), 'btnAlwaysOnTop should live inside #moreMenu');
  const volDownIdx = navbarBlock.indexOf('tapKey(25)');
  const backIdx = navbarBlock.indexOf('tapKey(4)');
  const homeIdx = navbarBlock.indexOf('tapKey(3)');
  const recentsIdx = navbarBlock.indexOf('tapKey(187)');
  const volUpIdx = navbarBlock.indexOf('tapKey(24)');
  assert.ok(
    volDownIdx >= 0 && backIdx > volDownIdx && homeIdx > backIdx && recentsIdx > homeIdx && volUpIdx > recentsIdx,
    'navbar button order must be: vol-, back, home, recents, vol+'
  );
  assert.ok(!mirrorHtml.includes('btnScreenOff'), 'mirror.html must not add btnScreenOff');
  assert.ok(!mirrorHtml.includes('熄屏控制'), 'mirror.html must not add 熄屏控制');

  // Verify mapNormalizedOrientationCoords math in isolation
  const fnMatch = mirrorHtml.match(/function mapNormalizedOrientationCoords\([\s\S]*?\n    \}/);
  assert.ok(fnMatch, 'mirror.html must define mapNormalizedOrientationCoords');
  const mathCtx = { orientationMode: 'default', Math, Number };
  vm.createContext(mathCtx);
  vm.runInContext(fnMatch[0], mathCtx);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(mathCtx.mapNormalizedOrientationCoords(0.25, 0.75, 'default'))), { u: 0.25, v: 0.75 });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(mathCtx.mapNormalizedOrientationCoords(0, 0, 'left'))), { u: 1, v: 0 });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(mathCtx.mapNormalizedOrientationCoords(0, 1, 'left'))), { u: 0, v: 0 });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(mathCtx.mapNormalizedOrientationCoords(1, 0, 'right'))), { u: 0, v: 0 });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(mathCtx.mapNormalizedOrientationCoords(0, 0, 'right'))), { u: 0, v: 1 });

  // 4. WebMirrorManager phone screenshot (10381 PHONE_SCREENSHOT + PHONE_SCREENSHOT_NOTIFY, and ADB keyevent 120)
  const wm = new WebMirrorManager();
  const sent10381 = [];
  const broadcasts10381 = [];
  wm.sessions.set('phone', {
    slot: 'phone',
    running: true,
    source: '10381',
    sessionId: 7,
    controlWs: { readyState: 1, send(msg) { sent10381.push(msg); } },
    viewers: new Set(),
    _onLog() {},
  });
  wm._broadcastJson = (sess, obj) => broadcasts10381.push({ slot: sess.slot, obj });
  const r10381 = await wm.triggerPhoneScreenshot('phone');
  assert.strictEqual(r10381.ok, true);
  assert.strictEqual(r10381.source, '10381');
  assert.deepStrictEqual(sent10381, ['PHONE_SCREENSHOT:{"sessionId":7}']);
  wm._handleDeviceControlTextMessage(wm.sessions.get('phone'), 'PHONE_SCREENSHOT_NOTIFY:success');
  assert.strictEqual(broadcasts10381.length, 1);
  assert.strictEqual(broadcasts10381[0].obj.type, 'screenshot_result');
  assert.strictEqual(broadcasts10381[0].obj.ok, true);
  wm._handleDeviceControlTextMessage(wm.sessions.get('phone'), 'PHONE_SCREENSHOT_NOTIFY:fail');
  assert.strictEqual(broadcasts10381[1].obj.ok, false);

  const adbCmds = [];
  const adbSess = new ScrcpyMirrorSession({
    adbManager: { async runAdb(args) { adbCmds.push(args); return { stdout: '' }; } },
    serial: 'PHONE-SCR',
    slot: 'phone',
  });
  const broadcastsAdb = [];
  wm.sessions.set('phone', {
    slot: 'phone',
    running: true,
    source: 'adb',
    adbSession: adbSess,
    viewers: new Set(),
    _onLog() {},
  });
  wm._broadcastJson = (sess, obj) => broadcastsAdb.push({ slot: sess.slot, obj });
  const rAdb = await wm.triggerPhoneScreenshot('phone');
  assert.strictEqual(rAdb.ok, true);
  assert.strictEqual(rAdb.source, 'adb');
  assert.deepStrictEqual(adbCmds, [['-s', 'PHONE-SCR', 'shell', 'input', 'keyevent', '120']]);
  assert.strictEqual(broadcastsAdb.length, 1);
  assert.strictEqual(broadcastsAdb[0].obj.type, 'screenshot_result');
  assert.strictEqual(broadcastsAdb[0].obj.ok, true);

  // Also verify AdbMirrorSession.takePhoneScreenshot
  const adbLegacyCmds = [];
  const legacySess = new AdbMirrorSession({
    adbManager: { async runAdb(args) { adbLegacyCmds.push(args); return { stdout: '' }; } },
    serial: 'PAD-SCR',
    slot: 'pad',
  });
  await legacySess.takePhoneScreenshot();
  assert.deepStrictEqual(adbLegacyCmds, [['-s', 'PAD-SCR', 'shell', 'input', 'keyevent', '120']]);

  // 5. POST /api/camera/uninstall-driver route
  const app = createAppServer({ callbackPort: 0 });
  let stopCalledReason = '';
  const origStop = app.cameraShare.stop.bind(app.cameraShare);
  app.cameraShare.stop = (reason) => {
    stopCalledReason = reason;
    return origStop(reason);
  };
  let uninstallCalls = 0;
  app.cameraShare.uninstallVirtualCameraDriver = async () => {
    uninstallCalls += 1;
    app.cameraShare.stop('uninstall-driver');
    app.cameraShare.driverCheck = { checked: true, installed: false, friendlyName: VCAM_FRIENDLY_NAME, checkedAt: Date.now() };
    return app.cameraShare.driverCheck;
  };
  const port = await listenWithRetry(app.server, 0);
  try {
    const res = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/api/camera/uninstall-driver',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': 2 },
      }, (r) => {
        let raw = '';
        r.on('data', (c) => (raw += c));
        r.on('end', () => resolve({ statusCode: r.statusCode, data: JSON.parse(raw) }));
      });
      req.on('error', reject);
      req.end('{}');
    });
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.data.ok, true);
    assert.strictEqual(res.data.driver.installed, false);
    assert.strictEqual(uninstallCalls, 1);
    assert.strictEqual(stopCalledReason, 'uninstall-driver');
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
}

async function testMultiAppSubWindowBothEngines() {
  // 1. scrcpy TYPE_START_APP wire encoding
  const startPkgBuf = encodeScrcpyStartApp('tv.danmaku.bili');
  assert.ok(startPkgBuf);
  assert.strictEqual(startPkgBuf[0], 16);
  assert.strictEqual(startPkgBuf[1], Buffer.byteLength('tv.danmaku.bili', 'utf8'));
  assert.strictEqual(startPkgBuf.subarray(2).toString('utf8'), 'tv.danmaku.bili');
  assert.strictEqual(encodeScrcpyStartApp('   '), null);

  // 2. parseScrcpyAppList (dedupe + user apps first) & parseAdbForegroundPackage
  const parsedApps = parseScrcpyAppList([
    'List of apps:',
    ' - 系统设置                          com.android.settings',
    ' * 微信                              com.tencent.mm',
    ' * 哔哩哔哩                          tv.danmaku.bili',
    ' * 微信                              com.tencent.mm',
  ].join('\n'));
  assert.strictEqual(parsedApps.length, 3);
  assert.strictEqual(parsedApps[0].isSystem, false);
  assert.strictEqual(parsedApps[1].isSystem, false);
  assert.strictEqual(parsedApps[2].packageName, 'com.android.settings');
  assert.strictEqual(parsedApps[2].isSystem, true);

  assert.strictEqual(
    parseAdbForegroundPackage('  topResumedActivity=ActivityRecord{abc u0 tv.danmaku.bili/.MainActivityV2 t123}'),
    'tv.danmaku.bili'
  );
  assert.strictEqual(
    parseAdbForegroundPackage('  mCurrentFocus=Window{123 u0 com.tencent.mm/com.tencent.mm.ui.LauncherUI}'),
    'com.tencent.mm'
  );

  // 3. WebMirrorManager 10381 BG_CAST + /mirror/app_screens sub-window sharing parent controlWs
  const wm = new WebMirrorManager();
  const parentCtrlSent = [];
  let parentCtrlClosed = false;
  const parentBroadcasts = [];
  const parentSess = {
    slot: 'phone',
    running: true,
    source: '10381',
    quality: 2,
    targetFps: 60,
    sessionId: 0,
    connector: {
      status: 'connected',
      getSnapshot: () => ({ ip: '127.0.0.1', mirrorPort: 10381, wsScheme: 'ws', token: 'tok' }),
    },
    controlWs: {
      readyState: 1,
      send(msg) { parentCtrlSent.push(msg); },
      close() { parentCtrlClosed = true; },
    },
    ownsControlWs: true,
    viewers: new Set(),
    _onLog() {},
  };
  wm.sessions.set('phone', parentSess);
  wm._broadcastJson = (sess, obj) => {
    if (sess.slot === 'phone') parentBroadcasts.push(obj);
  };

  wm._handleBgCastMessage(
    parentSess,
    'BG_CAST:{"appName":"哔哩哔哩","appPackageName":"tv.danmaku.bili","isCanShowAppName":true,"appBgCastType":0,"isEnterPrivacyPage":false}'
  );
  assert.strictEqual(parentSess.bgCast.canOpenSubWindow, true);
  assert.strictEqual(parentBroadcasts[0].type, 'bg_cast');
  assert.strictEqual(parentBroadcasts[0].appName, '哔哩哔哩');

  // Mock /mirror/app_screens WebSocket
  const subWsSent = [];
  const fakeSubWs = new EventEmitter();
  fakeSubWs.readyState = 1;
  fakeSubWs.send = (m) => subWsSent.push(m);
  fakeSubWs.close = () => { fakeSubWs.readyState = 3; };
  let connectedPath = '';
  wm._connectDeviceWsWithFallback = async ({ path: wsPath }) => {
    connectedPath = wsPath;
    return { ws: fakeSubWs, scheme: 'ws', url: `ws://127.0.0.1:10381${wsPath}` };
  };

  const subRes = await wm.openSubWindow('phone', {});
  assert.strictEqual(subRes.ok, true);
  assert.strictEqual(subRes.source, '10381');
  assert.strictEqual(subRes.packageName, 'tv.danmaku.bili');
  assert.strictEqual(connectedPath, '/mirror/app_screens');
  assert.ok(subWsSent[0].startsWith('SCREEN_START:'));
  const startJson = JSON.parse(subWsSent[0].slice('SCREEN_START:'.length));
  assert.strictEqual(startJson.app_package_name, 'tv.danmaku.bili');
  assert.strictEqual(startJson.winId, subRes.winId);

  // Device assigns sessionId=5 to sub-window; control events must route through shared parent controlWs with sessionId=5
  fakeSubWs.emit('message', 'DEVICE_INFO:{"sessionId":5,"video_width":360,"video_height":800}');
  assert.strictEqual(wm.sessions.get(subRes.slot).sessionId, 5);
  assert.strictEqual(wm.sendControl(subRes.slot, { type: 'keycode', action: 0, keycode: 4 }), true);
  assert.ok(parentCtrlSent[0].includes('"sessionId":5'));

  // Closing sub-window MUST NOT close parent controlWs
  wm.stop(subRes.slot);
  assert.strictEqual(parentCtrlClosed, false);
  assert.strictEqual(wm.sessions.has(subRes.slot), false);
  assert.strictEqual(wm.sessions.has('phone'), true);

  // 4. Closing parent cascades to child sub-windows
  const fakeSubWs2 = new EventEmitter();
  fakeSubWs2.readyState = 1;
  fakeSubWs2.send = () => {};
  fakeSubWs2.close = () => { fakeSubWs2.readyState = 3; };
  wm._connectDeviceWsWithFallback = async () => ({ ws: fakeSubWs2, scheme: 'ws', url: 'ws://127.0.0.1:10381/mirror/app_screens' });
  const subRes2 = await wm.openSubWindow('phone', { packageName: 'com.tencent.mm', appName: '微信' });
  assert.ok(wm.sessions.has(subRes2.slot));
  wm.stop('phone');
  assert.strictEqual(wm.sessions.has(subRes2.slot), false);
  assert.strictEqual(parentCtrlClosed, true);

  // 5. Server HTTP endpoints: GET /api/mirror/apps & POST /api/mirror/subwindow/open
  const app = createAppServer({ callbackPort: 0 });
  app.webMirror.listLaunchableApps = async (slot) => ({
    source: 'adb',
    slot,
    hasAdb: true,
    foreground: { packageName: 'tv.danmaku.bili', name: '哔哩哔哩' },
    bgCast: null,
    apps: [{ name: '哔哩哔哩', packageName: 'tv.danmaku.bili', isSystem: false }],
  });
  app.webMirror.openSubWindow = async (slot, opts) => ({
    ok: true,
    slot: `${slot}::app::1`,
    parentSlot: slot,
    source: 'adb',
    packageName: opts.packageName || 'tv.danmaku.bili',
    appName: opts.appName || '哔哩哔哩',
    winId: '101',
  });
  const port = await listenWithRetry(app.server, 0);
  try {
    const appsRes = await new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port, path: '/api/mirror/apps?slot=phone' }, (r) => {
        let raw = ''; r.on('data', (c) => (raw += c));
        r.on('end', () => resolve({ statusCode: r.statusCode, data: JSON.parse(raw) }));
      }).on('error', reject);
    });
    assert.strictEqual(appsRes.statusCode, 200);
    assert.strictEqual(appsRes.data.ok, true);
    assert.strictEqual(appsRes.data.apps[0].packageName, 'tv.danmaku.bili');

    const openRes = await new Promise((resolve, reject) => {
      const payload = JSON.stringify({ slot: 'phone', packageName: 'tv.danmaku.bili', appName: '哔哩哔哩' });
      const req = http.request({
        hostname: '127.0.0.1', port, path: '/api/mirror/subwindow/open', method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      }, (r) => {
        let raw = ''; r.on('data', (c) => (raw += c));
        r.on('end', () => resolve({ statusCode: r.statusCode, data: JSON.parse(raw) }));
      });
      req.on('error', reject);
      req.end(payload);
    });
    assert.strictEqual(openRes.statusCode, 200);
    assert.strictEqual(openRes.data.ok, true);
    assert.ok(openRes.data.url.includes('sub=1'));
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }

  // 6. UI guards in public/mirror.html
  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'mirror.html'), 'utf8');
  const topbar = mirrorHtml.slice(mirrorHtml.indexOf('<header class="topbar">'), mirrorHtml.indexOf('</header>'));
  assert.ok(topbar.includes('id="btnNewAppWindow"'));
  assert.ok(topbar.indexOf('id="btnNewAppWindow"') < topbar.indexOf('id="btnPower"'), 'btnNewAppWindow must appear left of btnPower');
  assert.ok(mirrorHtml.includes('id="appWindowMenu"'));
  assert.ok(mirrorHtml.includes('title="新建窗口打开"'));
  assert.ok(mirrorHtml.includes('function onNewAppWindowClick('));
  assert.ok(mirrorHtml.includes('function openSubWindowForApp('));
  const btnBlock = topbar.slice(topbar.indexOf('id="btnNewAppWindow"'), topbar.indexOf('</button>', topbar.indexOf('id="btnNewAppWindow"')));
  assert.ok(btnBlock.includes('<svg') && !btnBlock.includes('新建窗口打开<'), 'btnNewAppWindow should be icon-only with no visible text');
}

async function testInnoInstallerAndLocalePruning() {
  const { pruneUnusedLocales } = require('../scripts/build-exe');
  const { generateInnoScript, toNumericVersion } = require('../scripts/pack-installer');
  const { buildSetupComponentsScript } = require('../scripts/pack-release');

  // 1. Verify locale pruning keeps only zh-CN.pak and en-US.pak
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-locale-prune-'));
  try {
    const localesDir = path.join(tmpDir, 'locales');
    fs.mkdirSync(localesDir, { recursive: true });
    fs.writeFileSync(path.join(localesDir, 'zh-CN.pak'), Buffer.alloc(10));
    fs.writeFileSync(path.join(localesDir, 'en-US.pak'), Buffer.alloc(12));
    fs.writeFileSync(path.join(localesDir, 'fr.pak'), Buffer.alloc(20));
    fs.writeFileSync(path.join(localesDir, 'de.pak'), Buffer.alloc(30));
    fs.writeFileSync(path.join(localesDir, 'ja.pak'), Buffer.alloc(40));

    const stats = pruneUnusedLocales(tmpDir);
    assert.strictEqual(stats.removedCount, 3);
    assert.strictEqual(stats.savedBytes, 90);
    assert.deepStrictEqual(stats.kept, ['en-US.pak', 'zh-CN.pak']);
    assert.deepStrictEqual(fs.readdirSync(localesDir).sort(), ['en-US.pak', 'zh-CN.pak']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2. Verify Inno Setup script generation for public (nobin) and full installers
  assert.strictEqual(toNumericVersion('v1.3.6'), '1.3.6.0');
  const nobinIss = generateInnoScript({
    appVersion: '1.3.6',
    tag: 'v1.3.6',
    sourceDir: 'C:\\stage\\nobin',
    outputDir: 'C:\\release',
    outputBaseName: 'vivo-connect-v1.3.6-win32-x64-setup-nobin',
    licenseFile: 'C:\\repo\\LICENSE',
    isFull: false,
  });
  assert.ok(nobinIss.includes('AppId={{B7D5A3F8-4C92-4E6A-9D12-8F3C6E21B904}}'));
  assert.ok(nobinIss.includes('Compression=lzma2/ultra64'));
  assert.ok(nobinIss.includes('SolidCompression=yes'));
  assert.ok(nobinIss.includes('PrivilegesRequired=lowest'));
  assert.ok(nobinIss.includes('VersionInfoVersion=1.3.6.0'));
  assert.ok(nobinIss.includes('Name: "syncpcsuite"'));
  assert.ok(nobinIss.includes('setup-components.ps1'));
  assert.ok(nobinIss.includes('-FromInstaller'));
  assert.ok(nobinIss.includes('StopRunningAppProcesses'));
  assert.ok(nobinIss.includes('[Messages]'));

  const fullIss = generateInnoScript({
    appVersion: '1.3.6',
    tag: 'v1.3.6',
    sourceDir: 'C:\\dist\\full',
    outputDir: 'C:\\release',
    outputBaseName: 'vivo-connect-v1.3.6-win32-x64-setup-full',
    isFull: true,
    chineseIslPath: 'C:\\Inno\\Languages\\ChineseSimplified.isl',
  });
  assert.ok(fullIss.includes('SolidCompression=yes'));
  assert.ok(fullIss.includes('VersionInfoVersion=1.3.6.0'));
  assert.ok(fullIss.includes('ChineseSimplified.isl'));
  assert.ok(!fullIss.includes('syncpcsuite'));
  assert.ok(!fullIss.includes('setup-components.ps1'));

  // 3. Verify setup-components.ps1 supports -FromInstaller gracefully
  const setupScript = buildSetupComponentsScript();
  assert.ok(setupScript.includes('[switch]$FromInstaller'));
  assert.ok(setupScript.includes('if ($FromInstaller)'));

  // 4. Verify package.json scripts
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.strictEqual(pkg.scripts['pack:installer'], 'node scripts/pack-installer.js');
  assert.strictEqual(pkg.scripts['pack:installer:full'], 'node scripts/pack-installer.js --full');
}

async function testGenericBrandAdbConnectAndMirror() {
  // 1. Multi-brand helpers & parsers
  assert.strictEqual(formatBrandLabel('xiaomi'), '小米');
  assert.strictEqual(formatBrandLabel('oneplus'), '一加');
  assert.strictEqual(formatBrandLabel('samsung'), '三星');
  assert.strictEqual(formatBrandLabel('custombrand'), 'Custombrand');
  assert.strictEqual(isVivoFamilyBrand('vivo'), true);
  assert.strictEqual(isVivoFamilyBrand('iQOO'), true);
  assert.strictEqual(isVivoFamilyBrand('xiaomi'), false);

  assert.strictEqual(
    resolveMarketName({
      vivoMarket: '',
      productMarket: 'Xiaomi 14',
      modelProp: '23127PN0CC',
      serial: 'MI14SERIAL',
    }),
    'Xiaomi 14'
  );
  assert.strictEqual(
    resolveMarketName({
      oplusMarket: 'OnePlus 13',
      modelProp: 'PJZ110',
      serial: 'OP13SERIAL',
    }),
    'OnePlus 13'
  );

  assert.strictEqual(inferAdbDeviceType({ model: 'SM-X910', characteristics: 'tablet' }), 'pad');
  assert.strictEqual(inferAdbDeviceType({ marketName: 'Xiaomi Pad 6 Pro' }), 'pad');
  assert.strictEqual(inferAdbDeviceType({ marketName: 'Xiaomi 14', model: '23127PN0CC' }), 'phone');
  assert.deepStrictEqual(parseWmSizeOutput('Physical size: 1200x2670\nOverride size: 1080x2400'), {
    widthPixels: 1080,
    heightPixels: 2400,
  });
  assert.deepStrictEqual(parseDfStorageOutput('Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/fuse 245760000 100000000 145760000 41% /storage/emulated'), {
    totalByte: 245760000 * 1024,
    availableByte: 145760000 * 1024,
  });
  assert.strictEqual(parseWlanIpOutput('192.168.31.0/24 dev wlan0 proto kernel scope link src 192.168.31.88'), '192.168.31.88');

  // 2. scrcpy multi-brand diagnostics
  const miDiag = classifyScrcpyError('java.lang.SecurityException: Injecting input events requires INJECT_EVENTS permission', 'xiaomi');
  assert.ok(miDiag && miDiag.code === 'INJECT_EVENTS' && miDiag.message.includes('USB 调试（安全设置）'));
  const oppoDiag = classifyScrcpyError('Permission denial: injectInputEvent', 'oppo');
  assert.ok(oppoDiag && oppoDiag.code === 'INJECT_EVENTS' && oppoDiag.message.includes('禁止权限监控'));

  // 3. AdbManager.listDevices() & queryDeviceInfo() with multi-brand mocks
  const adb = new AdbManager('adb');
  const propsBySerial = {
    MI14SERIAL: {
      'ro.product.marketname': 'Xiaomi 14',
      'ro.product.model': '23127PN0CC',
      'ro.product.brand': 'Xiaomi',
      'ro.product.manufacturer': 'Xiaomi',
      'ro.build.version.sdk': '34',
      'ro.build.version.release': '14',
      'ro.serialno': 'HW-MI14',
    },
    '192.168.31.88:5555': {
      'ro.product.marketname': 'Xiaomi 14',
      'ro.product.model': '23127PN0CC',
      'ro.product.brand': 'Xiaomi',
      'ro.product.manufacturer': 'Xiaomi',
      'ro.build.version.sdk': '34',
      'ro.build.version.release': '14',
      'ro.serialno': 'HW-MI14',
    },
    SAMTAB1: {
      'ro.product.model': 'SM-X910',
      'ro.product.brand': 'samsung',
      'ro.product.manufacturer': 'samsung',
      'ro.build.characteristics': 'tablet',
      'ro.build.version.sdk': '34',
      'ro.build.version.release': '14',
      'ro.serialno': 'HW-SAMTAB',
    },
  };
  adb.runAdb = async (args) => {
    if (args[0] === 'devices') {
      return {
        stdout:
          'List of devices attached\n' +
          'MI14SERIAL device usb:1-2 product:houji model:23127PN0CC\n' +
          'SAMTAB1 device usb:1-3 product:gts9uxx model:SM-X910\n',
        stderr: '',
      };
    }
    if (args[0] === '-s' && args[2] === 'get-state') {
      return { stdout: 'device\n', stderr: '' };
    }
    if (args[0] === '-s' && args[2] === 'shell') {
      const serial = args[1];
      const pMap = propsBySerial[serial] || {};
      const cmd = args.slice(3).join(' ');
      if (args[3] === 'getprop') {
        return { stdout: pMap[args[4]] ? `${pMap[args[4]]}\n` : '\n', stderr: '' };
      }
      if (cmd.startsWith('wm size')) return { stdout: 'Physical size: 1200x2670\n', stderr: '' };
      if (cmd.startsWith('df -k')) return { stdout: '/dev/fuse 102400 20480 81920 20% /storage/emulated\n', stderr: '' };
      if (cmd.startsWith('ip route')) return { stdout: '192.168.31.0/24 dev wlan0 src 192.168.31.88\n', stderr: '' };
      if (cmd.startsWith('pm path com.vivo.pcsuite')) return { stdout: '\n', stderr: '' };
      return { stdout: '', stderr: '' };
    }
    return { stdout: '', stderr: '' };
  };

  const listed = await adb.listDevices();
  assert.strictEqual(listed.length, 2);
  const miListed = listed.find((d) => d.serial === 'MI14SERIAL');
  const samListed = listed.find((d) => d.serial === 'SAMTAB1');
  assert.strictEqual(miListed.model, 'Xiaomi 14');
  assert.strictEqual(miListed.brandLabel, '小米');
  assert.strictEqual(miListed.isVivoBrand, false);
  assert.strictEqual(miListed.pcsuiteInstalled, false);
  assert.strictEqual(miListed.deviceType, 'phone');
  assert.strictEqual(samListed.brandLabel, '三星');
  assert.strictEqual(samListed.deviceType, 'pad');

  // 4. End-to-end server API: /api/adb/connect, /api/mirror/start, vivo-only guards, auto disconnect
  const openedMirrorCalls = [];
  const app = createAppServer({
    callbackPort: 0,
    onOpenMirrorWindow: (opts) => openedMirrorCalls.push(opts),
  });
  app.adbManager.runAdb = adb.runAdb;
  const mockMirrorStarts = [];
  app.webMirror.start = async (connector, opts) => {
    mockMirrorStarts.push({ connector, opts });
    app.webMirror.sessions.set(opts.slot, {
      slot: opts.slot,
      running: true,
      source: 'adb',
      isAdbOnly: Boolean(connector && connector.mode === 'adb'),
      brand: (connector && connector.deviceInfo && connector.deviceInfo.brand) || '',
      brandLabel: (connector && connector.deviceInfo && connector.deviceInfo.brandLabel) || '',
      adbSerial: opts.adbSerial || (connector && connector.serial) || '',
      quality: opts.quality || 2,
      targetFps: opts.fps || 60,
      screenOff: false,
      screenOffMode: '',
      audioOutput: opts.audioOutput || 'phone',
      deviceName: (connector && connector.deviceInfo && connector.deviceInfo.mobileDeviceName) || opts.adbSerial || opts.slot,
      width: 1200,
      height: 2670,
      fps: 60,
      viewers: new Set(),
    });
    return app.webMirror.getStatus();
  };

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

  try {
    // Occupy primary phone slot with a vivo device
    const vivoPhone = app.registry.get('phone');
    vivoPhone.status = 'connected';
    vivoPhone.mode = 'lan';
    vivoPhone.ip = '192.168.31.10';

    // Connect Xiaomi 14 via /api/adb/connect -> allocates phone-2
    const connRes = await postJson('/api/adb/connect', { serial: 'MI14SERIAL' });
    assert.strictEqual(connRes.statusCode, 200);
    assert.strictEqual(connRes.data.slot, 'phone-2');
    assert.strictEqual(connRes.data.connection.mode, 'adb');
    assert.strictEqual(connRes.data.connection.isAdbOnly, true);
    assert.strictEqual(connRes.data.connection.deviceInfo.mobileDeviceName, 'Xiaomi 14');
    assert.strictEqual(connRes.data.connection.deviceInfo.brandLabel, '小米');

    // Mirror start on phone-2 even with engine='web' must force ADB route
    const mirRes = await postJson('/api/mirror/start', { slot: 'phone-2', engine: 'web' });
    assert.strictEqual(mirRes.statusCode, 200);
    assert.strictEqual(mirRes.data.engines['phone-2'], 'adb');
    assert.strictEqual(mockMirrorStarts[0].opts.preferAdb, true);
    assert.strictEqual(mockMirrorStarts[0].opts.adbSerial, 'MI14SERIAL');
    assert.ok(openedMirrorCalls.some((c) => c.slot === 'phone-2' && c.title.includes('Xiaomi 14')));

    // Direct mirror start by adbSerial without pre-connect allocates pad slot for SM-X910
    const directRes = await postJson('/api/mirror/start', { adbSerial: 'SAMTAB1', engine: 'adb' });
    assert.strictEqual(directRes.statusCode, 200);
    assert.strictEqual(directRes.data.engines.pad, 'adb');
    assert.strictEqual(app.registry.get('pad').mode, 'adb');
    assert.strictEqual(app.registry.get('pad').deviceInfo.brandLabel, '三星');

    // vivo-only endpoints return clear unsupported errors on generic ADB slots
    const extRes = await postJson('/api/extscreen/start', { slot: 'phone-2' });
    assert.strictEqual(extRes.statusCode, 500);
    assert.match(extRes.data.error, /通用 ADB 设备暂不支持扩展屏/);
    const pcRes = await postJson('/api/pcmode/start', { slot: 'phone-2' });
    assert.strictEqual(pcRes.statusCode, 500);
    assert.match(pcRes.data.error, /通用 ADB 设备暂不支持手机端电脑模式/);
    const kmRes = await postJson('/api/keymouse/start', { slot: 'phone-2' });
    assert.strictEqual(kmRes.statusCode, 500);
    assert.match(kmRes.data.error, /通用 ADB 设备暂不支持键鼠协同/);

    // Device offline -> applyAdbDevices([]) auto-disconnects & removes extra slot phone-2
    app.applyAdbDevices([]);
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(app.registry.has('phone-2'), false);
    assert.strictEqual(app.registry.get('pad').status, 'disconnected');

    // UI markers check (index.html & mirror.html)
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'mirror.html'), 'utf8');
    assert.ok(indexHtml.includes('function isAdbOnlyConn('));
    assert.ok(indexHtml.includes('function connectAdbDevice('));
    assert.ok(indexHtml.includes('通用 Android (ADB)'));
    assert.ok(mirrorHtml.includes("msg.type === 'notice'"));
  } finally {
    await app.registry.get('phone').disconnect(true).catch(() => {});
    await app.registry.get('pad').disconnect(true).catch(() => {});
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
}

const {
  encodeScrcpyGetClipboard,
  encodeScrcpySetClipboard,
  ScrcpyDeviceMessageParser,
} = require('../src/adb-clipboard');
const {
  parseDumpsysNotifications,
  extractAdbVerifyCode,
  parseDumpsysTelephony,
  parseRecentMediaOutput,
} = require('../src/adb-task-relay');
const { WebExtScreenManager } = require('../src/web-ext-screen');

async function testSubWindowAutoCloseBothEngines() {
  const dispOut = [
    'DisplayDeviceInfo{"Built-in Screen": uniqueId="local:0", mDisplayId=0}',
    'DisplayDeviceInfo{"scrcpy": uniqueId="virtual:com.genymobile.scrcpy:1", 720 x 1600, type VIRTUAL, mDisplayId=7}',
  ].join('\n');
  assert.strictEqual(parseScrcpyVirtualDisplayId(dispOut, new Set([0])), 7);

  const actActive = 'Display #7 (activities from top to bottom):\n  * Task{123}\n    * ActivityRecord{abc u0 com.tencent.mm/.ui.LauncherUI t12}\n';
  const actEmpty = 'Display #7 (activities from top to bottom):\n  (no activities)\nDisplay #0 (activities from top to bottom):\n  * ActivityRecord{xyz}\n';
  assert.strictEqual(hasActiveTaskOnDisplay(actActive, 7), true);
  assert.strictEqual(hasActiveTaskOnDisplay(actEmpty, 7), false);

  const wm = new WebMirrorManager();
  const closedEvents = [];
  const fakeParentConn = new EventEmitter();
  fakeParentConn.status = 'connected';
  fakeParentConn.getSnapshot = () => ({ ip: '127.0.0.1', port: 10380, wsScheme: 'ws', token: 't', deviceInfo: {} });

  wm.sessions.set('phone', {
    slot: 'phone',
    running: true,
    source: '10381',
    quality: 2,
    targetFps: 60,
    connector: fakeParentConn,
    controlWs: { readyState: 1, send: () => {}, close: () => {} },
    viewers: new Set(),
  });

  const subSlot = 'phone::app::1';
  const receivedFrames = [];
  const mockSock = new EventEmitter();
  mockSock.destroyed = false;
  mockSock.writable = true;
  mockSock.write = (buf) => receivedFrames.push(buf);
  mockSock.end = (buf) => { if (buf) receivedFrames.push(buf); mockSock.destroyed = true; };

  wm.sessions.set(subSlot, {
    slot: subSlot,
    parentSlot: 'phone',
    isSubWindow: true,
    sessionId: 88,
    winId: '101',
    running: true,
    source: '10381',
    viewers: new Set([mockSock]),
    _onSubWindowClosed: (s, r) => closedEvents.push({ s, r }),
  });

  wm._handleBgCastMessage(
    wm.sessions.get('phone'),
    'BG_CAST:{"appPackageName":"com.miui.home","appName":"桌面","subSessionIds":[]}'
  );
  assert.strictEqual(wm.sessions.has(subSlot), false);
  assert.strictEqual(closedEvents.length, 1);
  assert.strictEqual(closedEvents[0].s, subSlot);
  assert.ok(receivedFrames.some((f) => Buffer.isBuffer(f) && f.toString('utf8').includes('subwindow_closed')));

  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'mirror.html'), 'utf8');
  assert.ok(mirrorHtml.includes("msg.type === 'subwindow_closed'"));
}

async function testAdbClipboardProtocolAndCrossBrandSync() {
  const getBuf = encodeScrcpyGetClipboard(1);
  assert.deepStrictEqual(getBuf, Buffer.from([8, 1]));

  const text = '你好 Xiaomi 14 🚀';
  const setBuf = encodeScrcpySetClipboard(text, { sequence: 42n, paste: true });
  assert.strictEqual(setBuf.readUInt8(0), 9);
  assert.strictEqual(setBuf.readBigUInt64BE(1), 42n);
  assert.strictEqual(setBuf.readUInt8(9), 1);
  const utf8Len = setBuf.readUInt32BE(10);
  assert.strictEqual(setBuf.subarray(14, 14 + utf8Len).toString('utf8'), text);

  const gotClip = [];
  const gotAck = [];
  const parser = new ScrcpyDeviceMessageParser({
    expectDummyByte: true,
    onClipboard: (t) => gotClip.push(t),
    onAckClipboard: (s) => gotAck.push(s),
  });
  const clipPayload = Buffer.from('来自小米剪贴板', 'utf8');
  const msg0 = Buffer.allocUnsafe(5 + clipPayload.length);
  msg0.writeUInt8(0, 0);
  msg0.writeUInt32BE(clipPayload.length, 1);
  clipPayload.copy(msg0, 5);
  const msg1 = Buffer.allocUnsafe(9);
  msg1.writeUInt8(1, 0);
  msg1.writeBigUInt64BE(7n, 1);
  const msg2 = Buffer.from([2, 0, 1, 0, 2, 0xaa, 0xbb]); // UHID_OUTPUT skipped
  const stream = Buffer.concat([Buffer.from([0]), msg2, msg0, msg1]);
  parser.push(stream.subarray(0, 10));
  parser.push(stream.subarray(10));
  assert.deepStrictEqual(gotClip, ['来自小米剪贴板']);
  assert.deepStrictEqual(gotAck, [7n]);

  // Cross-brand clipboard relay: vivo (10380) <-> Xiaomi (adb)
  let pcClip = '';
  const vivoSent = [];
  const adbPushed = [];
  const vivoConn = new EventEmitter();
  vivoConn.status = 'connected';
  vivoConn.mode = 'lan';
  vivoConn.deviceInfo = { mobileDeviceName: 'vivo X200' };
  vivoConn.sendWsMessage = (m) => vivoSent.push(m);

  const miConn = new EventEmitter();
  miConn.status = 'connected';
  miConn.mode = 'adb';
  miConn.serial = 'MI14';
  miConn.deviceInfo = { mobileDeviceName: 'Xiaomi 14' };

  const adbClipboardMock = {
    ensureStarted: async () => true,
    stopSlot: () => {},
    stopAll: () => {},
    pushText: (slot, txt) => { adbPushed.push({ slot, txt }); return true; },
  };
  const clipMgr = new ClipboardSyncManager({
    connectors: { phone: vivoConn, 'phone-2': miConn },
    adbClipboard: adbClipboardMock,
    readText: () => pcClip,
    writeText: (t) => { pcClip = t; return true; },
    pollIntervalMs: 5000,
  });
  clipMgr.setSlotEnabled('phone', true);
  clipMgr.setSlotEnabled('phone-2', true);

  assert.strictEqual(clipMgr.handleAdbClipboardText('phone-2', '跨品牌文本'), true);
  assert.strictEqual(pcClip, '跨品牌文本');
  assert.ok(vivoSent.includes('CLIPBOARD_TEXT:跨品牌文本'));

  assert.strictEqual(clipMgr.handleDeviceMessage('phone', 'CLIPBOARD_TEXT:来自vivo'), true);
  assert.strictEqual(pcClip, '来自vivo');
  assert.deepStrictEqual(adbPushed.pop(), { slot: 'phone-2', txt: '来自vivo' });
  clipMgr.stop();
}

async function testAdbFileManagerFullCrudAndBatchZipDownload() {
  const app = createAppServer({ callbackPort: 0 });
  const miConn = app.registry.ensureSlot('phone-2').connector;
  miConn.status = 'connected';
  miConn.mode = 'adb';
  miConn.serial = 'MI14';
  miConn.deviceInfo = { mobileDeviceName: 'Xiaomi 14', innerRoot: '/storage/emulated/0' };

  const adbCalls = [];
  app.adbManager.listDirectory = async (_serial, dir) => [
    { fileName: 'hello.txt', savePath: `${dir}/hello.txt`, fileSize: 5, date: 1700000000000, isDirectory: false, source: 'adb' },
  ];
  app.adbManager.mkdir = async (_serial, dir) => { adbCalls.push(['mkdir', dir]); return { ok: true, path: dir }; };
  app.adbManager.renamePath = async (_serial, oldP, newP) => { adbCalls.push(['rename', oldP, newP]); return { ok: true }; };
  app.adbManager.deletePaths = async (_serial, paths) => { adbCalls.push(['delete', paths]); return { ok: true }; };
  app.adbManager.statPath = async () => ({ exists: true, isDirectory: false, size: 5, mtimeMs: 1700000000000 });
  app.adbManager.spawnFileReadStream = () => {
    const { Readable } = require('stream');
    const st = new EventEmitter();
    st.killed = false;
    st.kill = () => { st.killed = true; };
    st.stdout = Readable.from([Buffer.from('hello')]);
    return st;
  };
  app.adbManager.pullPath = async (_serial, remotePath, localTarget) => {
    if (remotePath.endsWith('/docs')) {
      fs.mkdirSync(localTarget, { recursive: true });
      fs.writeFileSync(path.join(localTarget, 'a.txt'), 'AAA');
    } else {
      fs.writeFileSync(localTarget, 'HELLO');
    }
    return { ok: true };
  };

  const port = await listenWithRetry(app.server, 0);
  const reqRaw = (p, method = 'POST', body = null) =>
    new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : '';
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: p,
          method,
          headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
        }
      );
      req.on('error', reject);
      if (data) req.end(data);
      else req.end();
    });

  try {
    const listRes = await reqRaw('/api/fm/list', 'POST', { slot: 'phone-2', path: '/Download' });
    assert.strictEqual(listRes.statusCode, 200);
    assert.strictEqual(JSON.parse(listRes.buf.toString('utf8')).items[0].fileName, 'hello.txt');

    await reqRaw('/api/fm/mkdir', 'POST', { slot: 'phone-2', path: '/storage/emulated/0/TestDir' });
    await reqRaw('/api/fm/rename', 'POST', { slot: 'phone-2', oldPath: '/storage/emulated/0/a.txt', newName: 'b.txt' });
    await reqRaw('/api/fm/delete', 'POST', { slot: 'phone-2', paths: ['/storage/emulated/0/b.txt'] });
    assert.ok(adbCalls.some((c) => c[0] === 'mkdir' && c[1] === '/storage/emulated/0/TestDir'));
    assert.ok(adbCalls.some((c) => c[0] === 'rename' && c[2] === '/storage/emulated/0/b.txt'));
    assert.ok(adbCalls.some((c) => c[0] === 'delete'));

    const dlRes = await reqRaw('/api/fm/download?slot=phone-2&path=%2Fstorage%2Femulated%2F0%2Fhello.txt', 'GET');
    assert.strictEqual(dlRes.statusCode, 200);
    assert.strictEqual(dlRes.buf.toString('utf8'), 'hello');

    const zipRes = await reqRaw('/api/fm/download-batch', 'POST', {
      slot: 'phone-2',
      paths: ['/storage/emulated/0/hello.txt', '/storage/emulated/0/docs'],
      zipName: 'batch.zip',
    });
    assert.strictEqual(zipRes.statusCode, 200);
    assert.strictEqual(zipRes.headers['content-type'], 'application/zip');
    const entries = parseZipEntries(zipRes.buf);
    assert.strictEqual(entries.get('hello.txt').toString('utf8'), 'HELLO');
    assert.strictEqual(entries.get('docs/a.txt').toString('utf8'), 'AAA');
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
}

async function testAdbTaskRelayAndWebCodecsExtScreen() {
  const notifSample = [
    '  NotificationRecord(0x1: pkg=com.android.mms user=UserHandle{0} id=1 tag=null key=0|com.android.mms|1|null|1000: Notification(pri=0))',
    '    postTime=1700000100000',
    '    extras={',
    '      android.title=String (短信)',
    '      android.text=String (【小米商城】您的验证码是 582914，请勿泄露。)',
    '    }',
    '  NotificationRecord(0x2: pkg=com.tencent.mm user=UserHandle{0} id=2 tag=null key=0|com.tencent.mm|2|null|1000: Notification(pri=0))',
    '    postTime=1700000102000',
    '    extras={',
    '      android.title=String (张三)',
    '      android.text=String (晚上一起吃饭吗)',
    '    }',
  ].join('\n');
  const parsedNotifs = parseDumpsysNotifications(notifSample);
  assert.strictEqual(parsedNotifs.length, 2);
  const vc = extractAdbVerifyCode(parsedNotifs[0].title, parsedNotifs[0].content);
  assert.strictEqual(vc.code, '582914');
  assert.strictEqual(vc.sign, '小米商城');

  const tel = parseDumpsysTelephony('  mCallState=1\n  mCallIncomingNumber=13800138000\n');
  assert.strictEqual(tel.callState, 1);
  assert.strictEqual(tel.number, '13800138000');

  const media = parseRecentMediaOutput('10240\t1700000200\t/storage/emulated/0/Pictures/Screenshots/shot1.png\n');
  assert.strictEqual(media[0].fileName, 'shot1.png');

  // WebCodecs ExtScreen server + WS ingest -> viewer frame relay
  const app = createAppServer({ callbackPort: 0 });
  app.adbManager.runAdb = async () => ({ stdout: '', stderr: '' });
  const padConn = app.registry.get('pad');
  padConn.status = 'connected';
  padConn.mode = 'adb';
  padConn.serial = 'MI_PAD';
  padConn.deviceInfo = { mobileDeviceName: 'Xiaomi Pad 6' };

  const port = await listenWithRetry(app.server, 0);
  try {
    const htmlRes = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/ext-client.html`, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => resolve({ statusCode: res.statusCode, body: raw }));
      }).on('error', reject);
    });
    assert.strictEqual(htmlRes.statusCode, 200);
    assert.ok(htmlRes.body.includes('VideoDecoder'));

    const startRes = await new Promise((resolve, reject) => {
      const data = JSON.stringify({ slot: 'pad', sourceId: 'screen:0:0', sourceName: '显示器 1', width: 1280, height: 720, fps: 60 });
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/api/extscreen/web/start', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(raw) }));
        }
      );
      req.on('error', reject);
      req.end(data);
    });
    assert.strictEqual(startRes.statusCode, 200);
    assert.strictEqual(startRes.data.extScreen.slots.pad.running, true);
    assert.strictEqual(startRes.data.extScreen.slots.pad.mode, 'webcodecs');

    const { SimpleWebSocket } = require('../src/ws-client');
    const viewer = new SimpleWebSocket(`ws://127.0.0.1:${port}/api/extscreen/view?slot=pad`);
    const ingest = new SimpleWebSocket(`ws://127.0.0.1:${port}/api/extscreen/ingest?slot=pad`);
    const viewerMsgs = [];
    await Promise.all([
      new Promise((r) => viewer.once('open', r)),
      new Promise((r) => ingest.once('open', r)),
    ]);
    viewer.on('message', (m) => viewerMsgs.push(m));
    ingest.send(JSON.stringify({ type: 'config', codec: 'avc1.42002a', width: 1280, height: 720 }));
    ingest.send(Buffer.from([1, 0x00, 0x00, 0x00, 0x01, 0x65, 0x88]));
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(viewerMsgs.some((m) => Buffer.isBuffer(m) && m[0] === 1));
    viewer.close();
    ingest.close();

    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(indexHtml.includes('id="webExtScreenModal"'));
    assert.ok(indexHtml.includes('id="chkWebExtAllowTouch"'));
    assert.ok(indexHtml.includes('id="webExtBitrateSelect"'));
    assert.ok(indexHtml.includes('id="webExtSourceThumb"'));
    assert.ok(indexHtml.includes('ADB扩展'));
    assert.ok(indexHtml.includes('startBackgroundCapture'));
    assert.ok(indexHtml.includes('id="btnFmBatchZip"'));
    assert.ok(htmlRes.body.includes('wakeLock'));
    assert.ok(htmlRes.body.includes('btnTouch'));
    assert.ok(htmlRes.body.includes('btnRightClick'));

    // ext-capture.html served properly
    const capRes = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/ext-capture.html`, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => resolve({ statusCode: res.statusCode, body: raw }));
      }).on('error', reject);
    });
    assert.strictEqual(capRes.statusCode, 200);
    assert.ok(capRes.body.includes('VideoEncoder'));

    // /api/extscreen/web/reopen endpoint
    const reopenRes = await new Promise((resolve, reject) => {
      const data = JSON.stringify({ slot: 'pad' });
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/api/extscreen/web/reopen', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(raw) }));
        }
      );
      req.on('error', reject);
      req.end(data);
    });
    assert.strictEqual(reopenRes.statusCode, 200);
    assert.strictEqual(reopenRes.data.ok, true);
    assert.strictEqual(reopenRes.data.openedOnDevice, true);

    // ext-touch-input unit tests: HWND parse, coordinate mapping (incl. negative secondary monitor offset), mock bridge
    const { parseWindowHwndFromSourceId, mapNormalizedToTargetPx, ExtTouchInputBridge } = require('../src/ext-touch-input');
    assert.strictEqual(parseWindowHwndFromSourceId('window:123456:0'), 123456);
    assert.strictEqual(parseWindowHwndFromSourceId('screen:0:0'), 0);
    assert.deepStrictEqual(mapNormalizedToTargetPx(0.5, 0.5, { x: -1920, y: 0, width: 1920, height: 1080 }), { x: -960, y: 540 });
    assert.deepStrictEqual(mapNormalizedToTargetPx(-0.5, 2, { x: 100, y: 200, width: 1000, height: 500 }), { x: 100, y: 699 });
    assert.strictEqual(mapNormalizedToTargetPx(0.5, 0.5, { x: 0, y: 0, width: 0, height: 1080 }), null);

    const { EventEmitter: EE } = require('events');
    const { Writable: Wr } = require('stream');
    const tmpTouchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-ext-touch-'));
    try {
      const fakeTouchHelper = path.join(tmpTouchDir, 'fake.exe');
      fs.writeFileSync(fakeTouchHelper, 'stub');
      const sentCmds = [];
      let mockChild = null;
      const bridge = new ExtTouchInputBridge({
        helperPath: fakeTouchHelper,
        spawnFn: () => {
          const c = new EE();
          c.stdout = new EE();
          c.stderr = new EE();
          c.killed = false;
          c.kill = () => { c.killed = true; };
          c.stdin = new Wr({
            write(chunk, _enc, cb) {
              const line = chunk.toString('utf8').trim();
              sentCmds.push(line);
              if (line.startsWith('WINRECT ')) {
                const hwnd = Number(line.split(' ')[1]);
                setImmediate(() => {
                  c.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'winrect', hwnd, ok: true, x: 200, y: 100, w: 800, h: 600 }) + '\n'));
                });
              }
              cb();
            },
          });
          c.stdin.writable = true;
          mockChild = c;
          return c;
        },
      });
      await bridge.handleTouchEvent('pad', { allowTouch: true, sourceId: 'screen:0:0', targetBounds: { x: 0, y: 0, width: 1920, height: 1080 } }, { action: 'down', x: 0.5, y: 0.5, button: 'left' });
      await bridge.handleTouchEvent('pad', { allowTouch: true, sourceId: 'screen:0:0', targetBounds: { x: 0, y: 0, width: 1920, height: 1080 } }, { action: 'wheel', x: 0.5, y: 0.5, delta: -120 });
      await bridge.handleTouchEvent('pad', { allowTouch: true, sourceId: 'window:777:0', windowHwnd: 777, targetBounds: null }, { action: 'rightclick', x: 0.5, y: 0.5 });
      assert.ok(sentCmds.includes('DOWN 960 540 left'));
      assert.ok(sentCmds.includes('WHEEL 960 540 -120'));
      assert.ok(sentCmds.includes('WINRECT 777'));
      assert.ok(sentCmds.includes('DOWN 600 400 right'));
      assert.ok(sentCmds.includes('UP 600 400 right'));
      bridge.stop();
      assert.ok(mockChild);
    } finally {
      fs.rmSync(tmpTouchDir, { recursive: true, force: true });
    }
  } finally {
    app.webExtScreen.stop('all');
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
}

async function testDeviceTypeDetectionCachingGopReplayAndSmoothness() {
  // 1. Multi-brand tablet / phone / foldable / false-positive / screen-geometry detection
  assert.strictEqual(isPadModelHint('vivo Pad3 Pro'), true);
  assert.strictEqual(isPadModelHint('iQOO Pad2'), true);
  assert.strictEqual(isPadModelHint('OPPO Pad 3'), true);
  assert.strictEqual(isPadModelHint('HUAWEI MatePad Pro'), true);
  assert.strictEqual(isPadModelHint('Lenovo Xiaoxin Pad'), true);
  assert.strictEqual(isPadModelHint('Galaxy Tab S9'), true);
  assert.strictEqual(isPadModelHint('OPD2404'), true);
  assert.strictEqual(isPadModelHint('PA2373'), true);
  assert.strictEqual(isPadModelHint('pipa'), true);
  assert.strictEqual(isPadModelHint('HEY-W09'), true);
  assert.strictEqual(isPadModelHint('gamepad'), false);
  assert.strictEqual(isPadModelHint('notepad'), false);
  assert.strictEqual(isPadModelHint('table'), false);

  assert.strictEqual(parseWmDensityOutput('Physical density: 320\nOverride density: 280\n'), 280);
  assert.strictEqual(parseWmDensityOutput('Physical density: 440\n'), 440);

  assert.strictEqual(inferAdbDeviceType({ vivoDeviceType: 'tablet', marketName: 'vivo Pad3' }), 'pad');
  assert.strictEqual(inferAdbDeviceType({ vivoDeviceType: 'phone', marketName: 'vivo X Fold3' }), 'phone');
  assert.strictEqual(inferAdbDeviceType({ miuiTablet: '1', model: '23043RP34C' }), 'pad');
  assert.strictEqual(inferAdbDeviceType({ oplusTablet: '1', model: 'OPD2401' }), 'pad');
  assert.strictEqual(inferAdbDeviceType({ marketName: 'Xiaomi MIX Fold 4', widthPixels: 2488, heightPixels: 2224, density: 420 }), 'phone');
  assert.strictEqual(inferAdbDeviceType({ marketName: 'Generic Device', model: 'G99', widthPixels: 1800, heightPixels: 2880, density: 320 }), 'pad');
  assert.strictEqual(inferAdbDeviceType({ marketName: 'Generic Phone', model: 'P10', widthPixels: 1080, heightPixels: 2400, density: 440 }), 'phone');

  // 2. Batched single-shell enrichment + listDevices({ quick: true }) cache preservation
  const adb = new AdbManager('adb');
  adb.runAdb = async (args) => {
    if (args[0] === 'devices') {
      return {
        stdout: 'List of devices attached\nPAD_SER device usb:1-4 product:pipa model:23043RP34C\n',
        stderr: '',
      };
    }
    if (args[0] === '-s' && args[2] === 'shell' && String(args[3] || '').includes('__VC_BATCH_OK__')) {
      return {
        stdout: [
          '__VC_BATCH_OK__',
          'productMarket=Xiaomi Pad 6',
          'modelProp=23043RP34C',
          'brandProp=Xiaomi',
          'manufacturerProp=Xiaomi',
          'deviceProp=pipa',
          'miuiTablet=1',
          'sdkProp=34',
          'releaseProp=14',
          'serialno=HW-MIPAD6',
          'wmSize=Physical size: 1800x2880|',
          'wmDensity=Physical density: 360|',
        ].join('\n'),
        stderr: '',
      };
    }
    return { stdout: '', stderr: '' };
  };
  const enriched = await adb.listDevices();
  assert.strictEqual(enriched.length, 1);
  assert.strictEqual(enriched[0].model, 'Xiaomi Pad 6');
  assert.strictEqual(enriched[0].brandLabel, '小米');
  assert.strictEqual(enriched[0].deviceType, 'pad');
  assert.strictEqual(enriched[0]._enriched, true);

  const quick = await adb.listDevices({ quick: true });
  assert.strictEqual(quick[0].model, 'Xiaomi Pad 6');
  assert.strictEqual(quick[0].brandLabel, '小米');
  assert.strictEqual(quick[0].deviceType, 'pad');
  assert.strictEqual(quick[0]._enriched, true);

  // 3. /api/adb/connect pre-queries uncached tablet serial and allocates `pad` slot
  const app = createAppServer({ callbackPort: 0 });
  app.adbManager.listDevices = async () => [];
  app.adbManager.queryDeviceInfo = async (serial) => ({
    mobileDeviceName: 'OPPO Pad 3',
    mobileBrand: 'OPPO',
    brand: 'oppo',
    brandLabel: 'OPPO',
    manufacturer: 'oppo',
    product: 'OPD2404',
    androidVersion: '15',
    sdkVer: 35,
    deviceType: 'pad',
    widthPixels: 2120,
    heightPixels: 3000,
    totalByte: 256 * 1024 * 1024 * 1024,
    availableByte: 200 * 1024 * 1024 * 1024,
    batteryLevel: 88,
    batteryCharging: false,
    innerRoot: '/storage/emulated/0',
    mobileDeviceId: 'HW-OPAD3',
    serial,
    hardwareId: 'HW-OPAD3',
    wlanIp: '192.168.1.66',
    isGenericAdb: true,
    isVivoBrand: false,
    pcsuiteInstalled: false,
  });
  const port = await listenWithRetry(app.server, 0);
  try {
    const connRes = await new Promise((resolve, reject) => {
      const data = JSON.stringify({ serial: 'OPAD3SER' });
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/api/adb/connect', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(raw) }));
        }
      );
      req.on('error', reject);
      req.end(data);
    });
    assert.strictEqual(connRes.statusCode, 200);
    assert.strictEqual(connRes.data.slot, 'pad');
    assert.strictEqual(connRes.data.connection.deviceType, 'pad');
    assert.strictEqual(connRes.data.connection.deviceInfo.mobileDeviceName, 'OPPO Pad 3');
  } finally {
    app.adbTaskRelay.stopAll();
    app.adbClipboard.stopAll();
    await app.registry.get('pad').disconnect(true).catch(() => {});
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }

  // 4. WebMirrorManager GOP replay buffer delivers [IDR, P1, P2] in order to a newly attached viewer
  const wm = new WebMirrorManager();
  const sess = {
    slot: 'phone',
    running: true,
    source: 'adb',
    quality: 2,
    targetFps: 60,
    deviceName: 'Test Phone',
    width: 1080,
    height: 2400,
    codec: 'avc1.42e01f',
    sps: Buffer.from([0x67, 0x42, 0xe0, 0x1f]),
    pps: Buffer.from([0x68, 0xce, 0x3c, 0x80]),
    lastKeyFrame: null,
    gopFrames: [],
    gopBytes: 0,
    gopComplete: false,
    frameCount: 0,
    fps: 0,
    _fpsCounter: 0,
    _fpsLastAt: Date.now(),
    viewers: new Set(),
  };
  wm._pushVideoPayload(sess, Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65, 0xaa]), [{ type: 5 }], null, null, true);
  wm._pushVideoPayload(sess, Buffer.from([0x00, 0x00, 0x00, 0x01, 0x41, 0xbb]), [{ type: 1 }], null, null, false);
  wm._pushVideoPayload(sess, Buffer.from([0x00, 0x00, 0x00, 0x01, 0x41, 0xcc]), [{ type: 1 }], null, null, false);
  assert.strictEqual(sess.gopFrames.length, 3);
  assert.strictEqual(sess.gopComplete, true);

  wm.sessions.set('phone', sess);
  const mirrorSrv = http.createServer();
  mirrorSrv.on('upgrade', (req, socket, head) => wm.attachViewer('phone', req, socket, head));
  const mPort = await listenWithRetry(mirrorSrv, 0);
  try {
    const { SimpleWebSocket } = require('../src/ws-client');
    const viewer = new SimpleWebSocket(`ws://127.0.0.1:${mPort}/api/mirror/stream?slot=phone`);
    const binMsgs = [];
    viewer.on('message', (m) => {
      if (Buffer.isBuffer(m)) binMsgs.push(m);
    });
    await new Promise((r) => viewer.once('open', r));
    for (let i = 0; i < 20 && binMsgs.length < 3; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.strictEqual(binMsgs.length, 3);
    assert.strictEqual(binMsgs[0][0], 1);
    assert.strictEqual(binMsgs[1][0], 0);
    assert.strictEqual(binMsgs[2][0], 0);
    viewer.close();
  } finally {
    if (typeof mirrorSrv.closeAllConnections === 'function') mirrorSrv.closeAllConnections();
    await new Promise((r) => mirrorSrv.close(r));
  }

  // 5. mirror.html smoothness & initial-render guards
  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'mirror.html'), 'utf8');
  assert.ok(mirrorHtml.includes('desynchronized: true'));
  assert.ok(mirrorHtml.includes('requestAnimationFrame(flushPendingFrame)'));
  assert.ok(mirrorHtml.includes('canvas.width = deviceWidth;'));
}

async function testSavedDevicesQuickConnectMdnsAndAutoReconnect() {
  // 1. SavedDevicesStore persistence, USB+wireless merge by hardwareId, pin, autoReconnect, delete
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-saved-dev-'));
  const cfgPath = path.join(tmpDir, 'saved-devices.json');
  try {
    const store1 = new SavedDevicesStore({ configPath: cfgPath });
    const rec1 = store1.recordConnected({
      status: 'connected',
      mode: 'adb',
      serial: 'MI_PAD_USB',
      hardwareId: 'HW-MIPAD',
      deviceType: 'pad',
      deviceInfo: {
        mobileDeviceName: 'Xiaomi Pad 6',
        brand: 'xiaomi',
        brandLabel: '小米',
        deviceType: 'pad',
        hardwareId: 'HW-MIPAD',
        wlanIp: '192.168.1.50',
      },
    });
    assert.ok(rec1 && rec1.id === 'hw:HW-MIPAD');
    // Same device connecting wirelessly merges into the same entry
    const rec2 = store1.recordConnected({
      status: 'connected',
      mode: 'adb',
      serial: '192.168.1.50:38421',
      hardwareId: 'HW-MIPAD',
      deviceType: 'pad',
      deviceInfo: {
        mobileDeviceName: 'Xiaomi Pad 6',
        brand: 'xiaomi',
        brandLabel: '小米',
        deviceType: 'pad',
        hardwareId: 'HW-MIPAD',
        wlanIp: '192.168.1.50',
      },
    });
    assert.strictEqual(store1.list().length, 1);
    assert.strictEqual(rec2.usbSerial, 'MI_PAD_USB');
    assert.strictEqual(rec2.wirelessSerial, '192.168.1.50:38421');
    assert.strictEqual(rec2.connectCount, 2);

    store1.update(rec2.id, { pinned: true, autoReconnect: false });
    const store2 = new SavedDevicesStore({ configPath: cfgPath });
    assert.strictEqual(store2.list().length, 1);
    assert.strictEqual(store2.get(rec2.id).pinned, true);
    assert.strictEqual(store2.get(rec2.id).autoReconnect, false);
    assert.strictEqual(store2.remove(rec2.id), true);
    assert.strictEqual(store2.list().length, 0);

    // 2. parseAdbMdnsServices
    const mdns = parseAdbMdnsServices([
      'List of discovered mdns services',
      'adb-HW-MIPAD-abc\t_adb-tls-connect._tcp\t192.168.1.50:41992',
      'adb-other\t_adb-tls-pairing._tcp\t192.168.1.50:37777',
    ].join('\n'));
    assert.strictEqual(mdns.length, 1);
    assert.strictEqual(mdns[0].serial, '192.168.1.50:41992');

    // 3. /api/devices/quick-connect via mDNS dynamic port, fallback :5555, and /api/devices/auto-reconnect
    const app = createAppServer({ callbackPort: 0, savedDevicesPath: cfgPath, enableMdnsWatcher: false });
    app.savedDevices.recordConnected({
      status: 'connected',
      mode: 'adb',
      serial: '192.168.1.50:38421',
      hardwareId: 'HW-MIPAD',
      deviceType: 'pad',
      deviceInfo: {
        mobileDeviceName: 'Xiaomi Pad 6',
        brand: 'xiaomi',
        brandLabel: '小米',
        deviceType: 'pad',
        hardwareId: 'HW-MIPAD',
        wlanIp: '192.168.1.50',
      },
    });
    const savedId = 'hw:HW-MIPAD';

    let mode = 'mdns';
    const liveWireless = new Set();
    app.adbManager.listDevices = async () => Array.from(liveWireless).map((s) => ({
      serial: s,
      state: 'device',
      transport: 'wireless',
      hardwareId: 'HW-MIPAD',
      model: 'Xiaomi Pad 6',
      brand: 'xiaomi',
      brandLabel: '小米',
      deviceType: 'pad',
      pcsuiteInstalled: false,
      _enriched: true,
    }));
    app.adbManager.listMdnsConnectServices = async () =>
      mode === 'mdns' ? [{ name: 'adb-mi', serviceType: '_adb-tls-connect._tcp', ip: '192.168.1.50', port: 41992, serial: '192.168.1.50:41992' }] : [];
    app.adbManager.connectWireless = async (ip, p) => {
      if (mode === 'offline') throw new Error('connection refused');
      const s = `${ip}:${p}`;
      liveWireless.add(s);
      return { ok: true, serial: s };
    };
    app.adbManager.disconnectWireless = async (s) => {
      liveWireless.delete(s);
      return { ok: true, serial: s };
    };
    app.adbManager.queryDeviceInfo = async (serial) => ({
      mobileDeviceName: 'Xiaomi Pad 6',
      mobileBrand: '小米',
      brand: 'xiaomi',
      brandLabel: '小米',
      manufacturer: 'xiaomi',
      product: 'pipa',
      androidVersion: '14',
      sdkVer: 34,
      deviceType: 'pad',
      widthPixels: 1800,
      heightPixels: 2880,
      totalByte: 0,
      availableByte: 0,
      batteryLevel: 90,
      batteryCharging: false,
      innerRoot: '/storage/emulated/0',
      mobileDeviceId: 'HW-MIPAD',
      serial,
      hardwareId: 'HW-MIPAD',
      wlanIp: '192.168.1.50',
      isGenericAdb: true,
      isVivoBrand: false,
      pcsuiteInstalled: false,
    });

    const port = await listenWithRetry(app.server, 0);
    const postJson = (p, body) =>
      new Promise((resolve, reject) => {
        const data = JSON.stringify(body || {});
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

    try {
      const qcMdns = await postJson('/api/devices/quick-connect', { id: savedId });
      assert.strictEqual(qcMdns.statusCode, 200);
      assert.strictEqual(qcMdns.data.slot, 'pad');
      assert.strictEqual(qcMdns.data.strategy, 'adb-mdns');
      assert.strictEqual(qcMdns.data.connection.serial, '192.168.1.50:41992');

      await postJson('/api/disconnect', { slot: 'pad' });
      liveWireless.clear();
      mode = 'wireless5555';
      const qcWl = await postJson('/api/devices/quick-connect', { id: savedId });
      assert.strictEqual(qcWl.statusCode, 200);
      assert.strictEqual(qcWl.data.strategy, 'adb-wireless');

      await postJson('/api/disconnect', { slot: 'pad' });
      liveWireless.clear();
      mode = 'offline';
      const qcFail = await postJson('/api/devices/quick-connect', { id: savedId });
      assert.strictEqual(qcFail.statusCode, 500);
      assert.ok(qcFail.data.error.includes('无法快捷连接'));

      // Auto-reconnect reconnects reachable saved device when not manually disconnected
      liveWireless.clear();
      mode = 'mdns';
      const ar = await postJson('/api/devices/auto-reconnect', {});
      assert.strictEqual(ar.statusCode, 200);
      assert.strictEqual(ar.data.results.length, 1);
      assert.strictEqual(ar.data.results[0].ok, true);
      assert.strictEqual(ar.data.results[0].strategy, 'adb-mdns');

      // After manual disconnect, auto-reconnect skips the manually disconnected device
      await postJson('/api/disconnect', { slot: 'pad' });
      const ar2 = await postJson('/api/devices/auto-reconnect', {});
      assert.strictEqual(ar2.statusCode, 200);
      assert.strictEqual(ar2.data.results.length, 0);

      const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
      assert.ok(!indexHtml.includes('id="savedDevicesCard"'), 'savedDevicesCard must not exist');
      assert.ok(!indexHtml.includes('常用设备 · 快捷连接'), '常用设备 · 快捷连接 must not exist');
      assert.ok(indexHtml.includes('id="esList"'));
      assert.ok(indexHtml.includes('function isVivoSavedDevice('));
      assert.ok(!indexHtml.includes('id="heroQuickReconnectBtn"'));
      assert.ok(indexHtml.includes('quickConnectSavedDevice'));
    } finally {
      app.adbTaskRelay.stopAll();
      app.adbClipboard.stopAll();
      await app.registry.get('pad').disconnect(true).catch(() => {});
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testMirrorReconfigureAudioFreezeRecoveryAndImeInput() {
  // 1. ScrcpyMirrorSession.requestKeyFrame() & IME/Chinese/multi-char text control
  const written = [];
  const sess = new ScrcpyMirrorSession({ adbManager: {}, serial: 'TESTSER' });
  sess.running = true;
  sess._controlSocket = {
    destroyed: false,
    writable: true,
    write: (b) => { written.push(Buffer.from(b)); return true; },
  };
  assert.strictEqual(sess.requestKeyFrame(), true);
  assert.deepStrictEqual(written.shift(), Buffer.from([17]));

  assert.strictEqual(sess.sendControl({ type: 'text', text: 'a' }), true);
  const singleAscii = written.shift();
  assert.strictEqual(singleAscii.readUInt8(0), 1); // TYPE_INJECT_TEXT

  assert.strictEqual(sess.sendControl({ type: 'text', text: '中文输入测试' }), true);
  const zhClip = written.shift();
  assert.strictEqual(zhClip.readUInt8(0), 9); // TYPE_SET_CLIPBOARD
  assert.strictEqual(zhClip.readUInt8(9), 1); // paste = true

  assert.strictEqual(sess.sendControl({ type: 'text', text: 'hello' }), true);
  const multiAscii = written.shift();
  assert.strictEqual(multiAscii.readUInt8(0), 9); // TYPE_SET_CLIPBOARD for multi-char IME/paste
  assert.strictEqual(multiAscii.readUInt8(9), 1);

  // 2. WebMirrorManager.reconfigure preserves audioOutput='pc', clears GOP cache, broadcasts stream_reset + meta
  const wm = new WebMirrorManager();
  const broadcasts = [];
  let reconfArgs = null;
  let kfRequested = 0;
  const mockAdbSess = {
    reconfigure: async (opts) => { reconfArgs = opts; },
    requestKeyFrame: () => { kfRequested += 1; return true; },
  };
  const mirrorSess = {
    slot: 'pad',
    running: true,
    source: 'adb',
    quality: 2,
    targetFps: 60,
    audioOutput: 'pc',
    deviceName: 'Xiaomi Pad 6',
    width: 1800,
    height: 2880,
    codec: 'avc1.42e01f',
    lastKeyFrame: Buffer.from([1, 2, 3]),
    gopFrames: [Buffer.from([1, 2, 3])],
    gopBytes: 3,
    gopComplete: true,
    adbSession: mockAdbSess,
    viewers: new Set(),
  };
  wm.sessions.set('pad', mirrorSess);
  wm._broadcastJson = (_s, obj) => broadcasts.push(obj);
  await wm.reconfigure('pad', { quality: 1, fps: 90 });
  assert.strictEqual(reconfArgs.audioOutput, 'pc');
  assert.strictEqual(reconfArgs.fps, 90);
  assert.strictEqual(mirrorSess.audioOutput, 'pc');
  assert.strictEqual(mirrorSess.gopFrames.length, 0);
  assert.strictEqual(mirrorSess.gopComplete, false);
  assert.ok(broadcasts.some((b) => b.type === 'stream_reset' && b.audioOutput === 'pc' && b.fps === 90));
  assert.ok(broadcasts.some((b) => b.type === 'meta' && b.audioOutput === 'pc' && b.quality === 1));

  // 3. WebMirrorManager handles request_keyframe over WS
  const srv = http.createServer();
  srv.on('upgrade', (req, socket, head) => wm.attachViewer('pad', req, socket, head));
  const mPort = await listenWithRetry(srv, 0);
  try {
    const { SimpleWebSocket } = require('../src/ws-client');
    const viewer = new SimpleWebSocket(`ws://127.0.0.1:${mPort}/api/mirror/stream?slot=pad`);
    await new Promise((r) => viewer.once('open', r));
    viewer.send(JSON.stringify({ type: 'request_keyframe' }));
    for (let i = 0; i < 20 && kfRequested < 1; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.strictEqual(kfRequested, 1);
    viewer.close();
  } finally {
    if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
  }

  // 4. mirror.html IME & freeze recovery guards + index.html savedDevicesCard placement
  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'mirror.html'), 'utf8');
  assert.ok(mirrorHtml.includes('id="imeInput"'));
  assert.ok(mirrorHtml.includes('compositionend'));
  assert.ok(mirrorHtml.includes('request_keyframe'));
  assert.ok(mirrorHtml.includes('stream_reset'));
  assert.ok(!mirrorHtml.includes('decodeQueueSize > 12'));

  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const homeSec = indexHtml.slice(indexHtml.indexOf('id="page-home"'), indexHtml.indexOf('id="page-files"'));
  const connectSec = indexHtml.slice(indexHtml.indexOf('id="page-connect"'), indexHtml.indexOf('id="page-notes"'));
  assert.ok(!homeSec.includes('id="savedDevicesCard"'), 'savedDevicesCard must be removed from page-home');
  assert.ok(!connectSec.includes('id="savedDevicesCard"'), 'savedDevicesCard must not be added to page-connect');
  assert.ok(!connectSec.includes('常用设备 · 快捷连接'), 'separate saved devices section must not be added');
  assert.ok(connectSec.includes('id="esList"'), 'esList must exist in page-connect');
  assert.ok(indexHtml.includes('isVivoSavedDevice'), 'other-brand saved devices must integrate into esList');
}

async function testScrcpyParserNoDupSpsPpsAndReconfigureRollback() {
  // 1. ScrcpyVideoParser must not duplicate SPS/PPS when feeding WebMirrorManager._pushVideoPayload
  const spsNalu = Buffer.from([0x67, 0x42, 0xe0, 0x1f, 0xda, 0x01]);
  const ppsNalu = Buffer.from([0x68, 0xce, 0x3c, 0x80]);
  const idrNalu = Buffer.from([0x65, 0x88, 0x84, 0x21]);
  const sc = Buffer.from([0x00, 0x00, 0x00, 0x01]);

  const makePacket = (flags, body) => {
    const hdr = Buffer.allocUnsafe(12);
    hdr.writeBigUInt64BE(flags, 0);
    hdr.writeUInt32BE(body.length, 8);
    return Buffer.concat([hdr, body]);
  };

  const wm = new WebMirrorManager();
  const sentPackets = [];
  const sess = {
    slot: 'pad',
    running: true,
    width: 1800,
    height: 2880,
    codec: 'avc1.42e01f',
    sps: null,
    pps: null,
    lastKeyFrame: null,
    gopFrames: [],
    gopBytes: 0,
    gopComplete: false,
    frameCount: 0,
    fps: 0,
    _fpsCounter: 0,
    _fpsLastAt: Date.now(),
    viewers: new Set(),
  };
  wm._broadcastBinary = (_s, pkt) => sentPackets.push(pkt);

  const parser = new ScrcpyVideoParser({
    expectDummyByte: false,
    onFrame: (f) => wm._pushVideoPayload(sess, f.annexB, f.nalus, f.sps, f.pps, f.isKey),
  });
  const codecHdr = Buffer.from([0x68, 0x32, 0x36, 0x34]); // "h264"
  const cfgPkt = makePacket(1n << 62n, Buffer.concat([sc, spsNalu, sc, ppsNalu]));
  const idrPkt = makePacket(1n << 61n, Buffer.concat([sc, idrNalu]));
  parser.push(Buffer.concat([codecHdr, cfgPkt, idrPkt]));

  assert.strictEqual(sentPackets.length, 1);
  const outHex = sentPackets[0].toString('hex');
  const spsMarker = '0000000167';
  const countSps = outHex.split(spsMarker).length - 1;
  assert.strictEqual(countSps, 1, 'SPS must appear exactly once in output packet');

  // 2. WebMirrorManager.reconfigure clears stale sps/pps, serializes, and rolls back on device rejection
  sess.sps = Buffer.from([0x67, 0x42]);
  sess.pps = Buffer.from([0x68, 0xce]);
  sess.quality = 2;
  sess.targetFps = 60;
  sess.audioOutput = 'pc';
  sess.source = 'adb';

  const reconfCalls = [];
  const notices = [];
  const metas = [];
  sess.adbSession = {
    reconfigure: async (opts) => {
      reconfCalls.push(opts);
      if (opts.fps === 120) {
        throw new Error('MediaCodec unsupported 120fps');
      }
    },
  };
  wm.sessions.set('pad', sess);
  wm._broadcastJson = (_s, obj) => {
    if (obj.type === 'notice') notices.push(obj);
    if (obj.type === 'meta') metas.push(obj);
  };

  await wm.reconfigure('pad', { quality: 3, fps: 120 });
  assert.strictEqual(sess.sps, null);
  assert.strictEqual(sess.pps, null);
  assert.strictEqual(reconfCalls.length, 2);
  assert.strictEqual(reconfCalls[0].fps, 120);
  assert.strictEqual(reconfCalls[1].fps, 60);
  assert.strictEqual(reconfCalls[1].audioOutput, 'pc');
  assert.strictEqual(sess.quality, 2);
  assert.strictEqual(sess.targetFps, 60);
  assert.strictEqual(sess.audioOutput, 'pc');
  assert.ok(notices.some((n) => n.message.includes('自动恢复原设置')));
  assert.ok(metas.some((m) => m.fps === 60 && m.quality === 2 && m.audioOutput === 'pc'));

  // 3. scrcpy-mirror.js attaches data listener before resume() & mirror.html has watchdog
  const scrcpySrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'scrcpy-mirror.js'), 'utf8');
  const onDataIdx = scrcpySrc.indexOf("videoSocket.on('data'");
  const resumeIdx = scrcpySrc.indexOf('videoSocket.resume()');
  assert.ok(onDataIdx > 0 && resumeIdx > onDataIdx, "videoSocket.on('data') must be attached before videoSocket.resume()");

  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'mirror.html'), 'utf8');
  assert.ok(mirrorHtml.includes('检测到硬件解码器停滞'));
  assert.ok(mirrorHtml.includes('lastDecodedOutputAt'));
}

async function testScrcpyAlwaysPushJarNoResetLoopAndImeFocus() {
  // 1. Source guards: no _scrcpyJarPushed cache, clipboard uses separate jar & cleanup=false
  const scrcpySrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'scrcpy-mirror.js'), 'utf8');
  assert.ok(!scrcpySrc.includes('_scrcpyJarPushed'), 'scrcpy-mirror.js must not cache/skip jar push');
  const adbMgrSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'adb-manager.js'), 'utf8');
  assert.ok(!adbMgrSrc.includes('_scrcpyJarPushed'), 'adb-manager.js must not keep unused _scrcpyJarPushed');
  const clipSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'adb-clipboard.js'), 'utf8');
  assert.ok(clipSrc.includes('/data/local/tmp/scrcpy-clip-server.jar'), 'adb-clipboard.js must use its own remote jar path');
  assert.ok(clipSrc.includes("'cleanup=false'"), 'adb-clipboard.js must run with cleanup=false');

  // 2. ScrcpyMirrorSession ALWAYS pushes scrcpy-server.jar on both start and reconfigure, and fails fast if proc exits
  const pushCalls = [];
  const fakeAdbMgr = {
    adbPath: process.execPath,
    _scrcpyJarPushed: new Map([['TESTSER', path.join(__dirname, '..', 'vendor', 'adb', 'scrcpy-server.jar')]]),
    runAdb: async (args) => {
      if (args.includes('push')) pushCalls.push(args);
      return { stdout: '', stderr: '' };
    },
  };
  const jarPath = path.join(__dirname, '..', 'vendor', 'adb', 'scrcpy-server.jar');
  const s = new ScrcpyMirrorSession({
    adbManager: fakeAdbMgr,
    serial: 'TESTSER',
    slot: 'pad',
    serverPath: jarPath,
  });
  s.running = true;
  // Stub video/control connect & teardown so _launchServerAndConnect() runs twice end-to-end without real ADB
  s._connectVideoWithRetry = async () => ({
    sock: { setNoDelay() {}, on() {}, resume() {}, destroy() {} },
    firstChunk: Buffer.alloc(0),
  });
  s._connectSocket = async () => ({ setNoDelay() {}, on() {}, destroy() {} });
  s._connectControlSocket = async () => ({ setNoDelay() {}, on() {}, destroy() {} });
  s._captureDisplayState = async () => null;
  s._prepareTouchGuardMeta = async () => {};
  s._teardownTransportAndWait = async () => {};
  await s._launchServerAndConnect();
  await s.reconfigure({ adbMaxSize: 1440, fps: 90 });
  s.stop();
  assert.strictEqual(pushCalls.length, 2, `expected push on both launch & reconfigure, got ${pushCalls.length}`);

  // Also directly test _connectVideoWithRetry fails fast when proc already exited
  const EventEmitter = require('events');
  const deadProc = new EventEmitter();
  deadProc.exitCode = 134;
  deadProc.signalCode = null;
  const s2 = new ScrcpyMirrorSession({ adbManager: fakeAdbMgr, serial: 'TESTSER', serverPath: jarPath });
  s2.running = true;
  const t0 = Date.now();
  let failFastErr = null;
  try {
    await s2._connectVideoWithRetry(65530, 50, deadProc);
  } catch (err) {
    failFastErr = err;
  }
  assert.ok(failFastErr && /提前退出/.test(failFastErr.message), `expected fail-fast exit error, got: ${failFastErr && failFastErr.message}`);
  assert.ok(Date.now() - t0 < 500, 'fail-fast connect should reject immediately');

  // 3. WebMirrorManager ignores request_keyframe while _reconfiguring, and cleans up session if rollback fails
  const wm = new WebMirrorManager();
  let kfCount = 0;
  const notices = [];
  const deadSess = {
    slot: 'pad',
    running: true,
    source: 'adb',
    quality: 2,
    targetFps: 60,
    audioOutput: 'pc',
    deviceName: 'Test Pad',
    width: 1800,
    height: 2880,
    codec: 'avc1.42e01f',
    viewers: new Set(),
    adbSession: {
      _reconfiguring: true,
      requestKeyFrame: () => { kfCount += 1; return true; },
      reconfigure: async () => { throw new Error('ClassNotFoundException'); },
      stop: () => { deadSess._stopped = true; },
    },
  };
  wm.sessions.set('pad', deadSess);
  wm._broadcastJson = (_s, obj) => notices.push(obj);

  const srv = http.createServer();
  srv.on('upgrade', (req, socket, head) => wm.attachViewer('pad', req, socket, head));
  const port = await listenWithRetry(srv, 0);
  try {
    const { SimpleWebSocket } = require('../src/ws-client');
    const viewer = new SimpleWebSocket(`ws://127.0.0.1:${port}/api/mirror/stream?slot=pad`);
    await new Promise((r) => viewer.once('open', r));
    viewer.send(JSON.stringify({ type: 'request_keyframe' }));
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(kfCount, 0, 'request_keyframe must be ignored during reconfigure');
    viewer.close();
  } finally {
    if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
  }

  let reconfFailed = false;
  try {
    await wm.reconfigure('pad', { quality: 1, fps: 90 });
  } catch (_) {
    reconfFailed = true;
  }
  assert.strictEqual(reconfFailed, true, 'reconfigure must reject when both switch and rollback fail');
  assert.strictEqual(deadSess.running, false, 'dead session must not stay running after rollback failure');
  assert.strictEqual(wm.sessions.has('pad'), false, 'dead session must be removed from sessions map');
  assert.strictEqual(deadSess._stopped, true, 'adbSession.stop() must be called when rollback fails');
  assert.ok(notices.some((n) => n.type === 'notice' && n.level === 'error' && n.message.includes('投屏重连失败')));

  // 4. mirror.html IME focus & reset-loop guards
  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'mirror.html'), 'utf8');
  assert.ok(mirrorHtml.includes('<canvas id="screenCanvas" width="720" height="1600"></canvas>'), 'screenCanvas must not have tabindex="0"');
  assert.ok(!/<canvas[^>]*id="screenCanvas"[^>]*tabindex=/i.test(mirrorHtml), 'screenCanvas must remain non-focusable');
  assert.ok(mirrorHtml.includes("canvas.addEventListener('mousedown'"), 'canvas must prevent mousedown focus theft');
  assert.ok(mirrorHtml.includes('focusMirrorIme({ force: true, clientX: ev.clientX, clientY: ev.clientY })'));
  assert.ok(mirrorHtml.includes('imeInput.style.left ='));
  assert.ok(mirrorHtml.includes('kfResetAttempts < 2'), 'watchdog must cap auto keyframe resets');
  assert.ok(mirrorHtml.includes('reconfiguringUntil'));
  assert.ok(/output\(frame\)\s*\{\s*lastDecodedOutputAt\s*=\s*Date\.now\(\);/.test(mirrorHtml), 'lastDecodedOutputAt must update inside output(frame)');
}

async function testMirrorOutwardExpandingAutoHideBars() {
  const rootDir = path.join(__dirname, '..');
  const mirrorPreload = fs.readFileSync(path.join(rootDir, 'electron', 'mirror-preload.js'), 'utf8');
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  const mirrorHtml = fs.readFileSync(path.join(rootDir, 'public', 'mirror.html'), 'utf8');

  // 1. Source guards across preload, main process, and mirror UI
  assert.ok(mirrorPreload.includes('setAutoHideExpand:'), 'mirror-preload.js must expose setAutoHideExpand');
  assert.ok(mirrorPreload.includes("ipcRenderer.invoke('mirror-set-auto-hide-expand'"));
  assert.ok(mainJs.includes("ipcMain.handle('mirror-set-auto-hide-expand'"));
  assert.ok(mainJs.includes('function computeMirrorOutwardBounds('));
  assert.ok(mainJs.includes('function applyMirrorOutwardExpand('));
  assert.ok(mainJs.includes("win.on('moved'"));
  assert.ok(mainJs.includes('keepTopExpanded'));
  assert.ok(mirrorHtml.includes('@keyframes topbarExpandUp'));
  assert.ok(mirrorHtml.includes('@keyframes navbarExpandDown'));
  assert.ok(mirrorHtml.includes('outward-overlay-fallback'));
  assert.ok(mirrorHtml.includes('function setBarRevealed('));
  assert.ok(mirrorHtml.includes('setAutoHideExpand'));
  assert.ok(mirrorHtml.includes('collapsing-topbar'));
  assert.ok(mirrorHtml.includes('collapsing-navbar'));
  // Ensure revealed topbar keeps overflow: visible so dropdown menus are not clipped
  const revealTopbarMatch = mirrorHtml.match(/body\.auto-hide-topbar\.reveal-topbar\s+\.topbar\s*\{([\s\S]*?)\}/);
  assert.ok(revealTopbarMatch && revealTopbarMatch[1].includes('overflow: visible;'), 'revealed topbar must keep overflow: visible');

  // 2. Verify computeMirrorOutwardBounds geometry in isolation
  const vm = require('vm');
  const fnMatch = mainJs.match(/function computeMirrorOutwardBounds\([\s\S]*?nextSavedStageH:[^\n]+\r?\n\s*\};\r?\n\}/);
  assert.ok(fnMatch, 'main.js must define computeMirrorOutwardBounds');
  const ctx = { Math };
  vm.createContext(ctx);
  vm.runInContext(fnMatch[0], ctx);
  const plain = (v) => JSON.parse(JSON.stringify(v));

  const workArea = { x: 0, y: 0, width: 1920, height: 1040 };

  // Topbar expands upward by 40px and collapses back exactly
  const topOpen = plain(ctx.computeMirrorOutwardBounds({
    currentBounds: { x: 200, y: 200, width: 780, height: 520 },
    workArea,
    nextTopPx: 40,
    nextBottomPx: 0,
  }));
  assert.deepStrictEqual(topOpen.bounds, { x: 200, y: 160, width: 780, height: 560 });
  assert.strictEqual(topOpen.topClampShiftPx, 0);
  assert.strictEqual(topOpen.nextSavedStageH, 520);
  const topClose = plain(ctx.computeMirrorOutwardBounds({
    currentBounds: topOpen.bounds,
    workArea,
    prevTopPx: 40,
    prevTopClampShiftPx: topOpen.topClampShiftPx,
    savedStageH: topOpen.nextSavedStageH,
    nextTopPx: 0,
    nextBottomPx: 0,
  }));
  assert.deepStrictEqual(topClose.bounds, { x: 200, y: 200, width: 780, height: 520 });

  // Navbar expands downward by 42px (y unchanged) and collapses back exactly
  const botOpen = plain(ctx.computeMirrorOutwardBounds({
    currentBounds: { x: 200, y: 200, width: 780, height: 520 },
    workArea,
    nextTopPx: 0,
    nextBottomPx: 42,
  }));
  assert.deepStrictEqual(botOpen.bounds, { x: 200, y: 200, width: 780, height: 562 });
  assert.strictEqual(botOpen.bottomClampShiftPx, 0);
  const botClose = plain(ctx.computeMirrorOutwardBounds({
    currentBounds: botOpen.bounds,
    workArea,
    prevBottomPx: 42,
    prevBottomClampShiftPx: botOpen.bottomClampShiftPx,
    savedStageH: botOpen.nextSavedStageH,
    nextTopPx: 0,
    nextBottomPx: 0,
  }));
  assert.deepStrictEqual(botClose.bounds, { x: 200, y: 200, width: 780, height: 520 });

  // Near top monitor edge: clamps y=0, records topClampShiftPx=30, restores y=10
  const nearTopOpen = plain(ctx.computeMirrorOutwardBounds({
    currentBounds: { x: 100, y: 10, width: 780, height: 520 },
    workArea,
    nextTopPx: 40,
    nextBottomPx: 0,
  }));
  assert.deepStrictEqual(nearTopOpen.bounds, { x: 100, y: 0, width: 780, height: 560 });
  assert.strictEqual(nearTopOpen.topClampShiftPx, 30);
  const nearTopClose = plain(ctx.computeMirrorOutwardBounds({
    currentBounds: nearTopOpen.bounds,
    workArea,
    prevTopPx: 40,
    prevTopClampShiftPx: nearTopOpen.topClampShiftPx,
    savedStageH: nearTopOpen.nextSavedStageH,
    nextTopPx: 0,
    nextBottomPx: 0,
  }));
  assert.deepStrictEqual(nearTopClose.bounds, { x: 100, y: 10, width: 780, height: 520 });

  // Near bottom monitor edge: shifts up by 32px so navbar stays above taskbar, restores y=510
  const nearBotOpen = plain(ctx.computeMirrorOutwardBounds({
    currentBounds: { x: 100, y: 510, width: 780, height: 520 },
    workArea,
    nextTopPx: 0,
    nextBottomPx: 42,
  }));
  assert.deepStrictEqual(nearBotOpen.bounds, { x: 100, y: 478, width: 780, height: 562 });
  assert.strictEqual(nearBotOpen.bottomClampShiftPx, 32);
  assert.strictEqual(nearBotOpen.bounds.y + nearBotOpen.bounds.height, workArea.height);
  const nearBotClose = plain(ctx.computeMirrorOutwardBounds({
    currentBounds: nearBotOpen.bounds,
    workArea,
    prevBottomPx: 42,
    prevBottomClampShiftPx: nearBotOpen.bottomClampShiftPx,
    savedStageH: nearBotOpen.nextSavedStageH,
    nextTopPx: 0,
    nextBottomPx: 0,
  }));
  assert.deepStrictEqual(nearBotClose.bounds, { x: 100, y: 510, width: 780, height: 520 });
}

async function testOutwardJitterFixSubWindowDefaultsReuseAndTaskbarAutoClose() {
  const rootDir = path.join(__dirname, '..');
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  const mirrorHtml = fs.readFileSync(path.join(rootDir, 'public', 'mirror.html'), 'utf8');
  const webMirrorSrc = fs.readFileSync(path.join(rootDir, 'src', 'web-mirror.js'), 'utf8');
  const scrcpySrc = fs.readFileSync(path.join(rootDir, 'src', 'scrcpy-mirror.js'), 'utf8');

  // 1. Outward jitter-fix guards in main.js and mirror.html
  assert.ok(mainJs.includes('nextTopPx === 0 && nextBottomPx === 0 && typeof win.setAspectRatio'), 'main.js must only restore aspect ratio when both outward bars collapse');
  assert.ok(mirrorHtml.includes('body.outward-anchor-bottom .stage { align-items: flex-end; }'));
  assert.ok(mirrorHtml.includes('body.outward-anchor-top .stage { align-items: flex-start; }'));
  assert.ok(mirrorHtml.includes('outwardLayoutLockCount'));
  assert.ok(mirrorHtml.includes('syncOutwardExpandToMain(barRevealState.top, barRevealState.bottom).then('));

  // 2. Sub-window defaults to auto-hide OFF (visible titlebar & navbar) and does not overwrite main window localStorage
  assert.ok(/if\s*\(isSubWindow\)\s*\{\s*autoHideTopbar\s*=\s*false;\s*autoHideNavbar\s*=\s*false;/.test(mirrorHtml));
  assert.ok(mirrorHtml.includes("if (!isSubWindow) {\n        try {\n          localStorage.setItem('vivo_mirror_auto_hide_topbar'"));
  assert.ok(mirrorHtml.includes('cachedOpenSubWindows'));
  assert.ok(mirrorHtml.includes("已分窗"));
  assert.ok(mirrorHtml.includes('data.reused'));
  assert.ok(mirrorHtml.includes('app-picker-item.is-open'));

  // 3. scrcpy listScrcpyApps uses separate jar + cleanup=false; ADB sub-window uses frame.isKey + GOP init
  assert.ok(scrcpySrc.includes('/data/local/tmp/scrcpy-list-server.jar'));
  assert.ok(scrcpySrc.includes("'cleanup=false'"));
  assert.ok(webMirrorSrc.includes('const { annexB, nalus, sps, pps, isKey } = frame;'));
  assert.ok(!webMirrorSrc.includes('const { annexB, nalus, sps, pps, hasIdr } = frame;'));

  // 4. WebMirrorManager.openSubWindow reuses existing running sub-window & listLaunchableApps returns openSubWindows
  const wm = new WebMirrorManager();
  const parentSess = {
    slot: 'pad',
    running: true,
    source: 'adb',
    quality: 2,
    targetFps: 60,
    adbSerial: 'SER123',
    adbManager: null,
    connector: null,
    viewers: new Set(),
    _onLog() {},
  };
  wm.sessions.set('pad', parentSess);
  const existingSub = {
    slot: 'pad::app::1',
    parentSlot: 'pad',
    isSubWindow: true,
    appPackageName: 'tv.danmaku.bili',
    appName: '哔哩哔哩',
    deviceName: '哔哩哔哩',
    winId: '101',
    running: true,
    source: 'adb',
    viewers: new Set(),
  };
  wm.sessions.set(existingSub.slot, existingSub);
  const appsInfo = await wm.listLaunchableApps('pad');
  assert.strictEqual(appsInfo.openSubWindows.length, 1);
  assert.strictEqual(appsInfo.openSubWindows[0].packageName, 'tv.danmaku.bili');
  const reused = await wm.openSubWindow('pad', {
    packageName: 'tv.danmaku.bili',
    appName: '哔哩哔哩',
    adbManager: { listDevices: async () => [] },
  });
  assert.strictEqual(reused.ok, true);
  assert.strictEqual(reused.reused, true);
  assert.strictEqual(reused.slot, 'pad::app::1');
  assert.strictEqual(wm.sessions.size, 2, 'must not create duplicate sub-window session');

  // 5. Android 17 virtual display parsing, bounded Display #N header, invisible task, and mVisibleWindowsWithDisplayId
  const a17DisplayDump = [
    'Logical Displays: size=2',
    '  DisplayInfo{"内置屏幕", displayId 0, type INTERNAL}',
    '  DisplayInfo{"scrcpy", displayId 16, type VIRTUAL, uniqueId="virtual:com.genymobile.scrcpy:1"}',
  ].join('\n');
  assert.strictEqual(parseScrcpyVirtualDisplayId(a17DisplayDump, new Set([0])), 16);

  const a17ClosedAsLastDisplay = [
    'Display #0 (activities from top to bottom):',
    '  * Task{d567fb9 #834 type=home visible=true visibleRequested=true}',
    '    * ActivityRecord{41068337 u0 com.miui.home/.launcher.Launcher t835}',
    'Display #16 (activities from top to bottom):',
    '  (nothing)',
    '  ResumedActivity: ActivityRecord{41068337 u0 com.miui.home/.launcher.Launcher t835}',
    '  Display: mDisplayId=0 (organized)',
    '    * ActivityRecord{999 u0 com.tencent.mm/.ui.LauncherUI t1}',
  ].join('\n');
  assert.strictEqual(hasActiveTaskOnDisplay(a17ClosedAsLastDisplay, 16), false, 'empty last Display #16 must NOT match trailing Display #0 records');

  const a17HiddenTask = [
    'Display #16 (activities from top to bottom):',
    '  * Task{111 #910 type=standard visible=false visibleRequested=false}',
    '    * ActivityRecord{222 u0 tv.danmaku.bili/.MainActivityV2 t910}',
    '  ResumedActivity: ActivityRecord{41068337 u0 com.miui.home/.launcher.Launcher t835}',
  ].join('\n');
  assert.strictEqual(hasActiveTaskOnDisplay(a17HiddenTask, 16), false, 'hidden task (visible=false, visibleRequested=false) must count as inactive');

  const a17FinishingOnly = [
    'Display #16 (activities from top to bottom):',
    '  * Task{111 #910 type=standard visible=true visibleRequested=false}',
    '    * ActivityRecord{222 u0 tv.danmaku.bili/.MainActivityV2 t910 finishing=true}',
  ].join('\n');
  assert.strictEqual(hasActiveTaskOnDisplay(a17FinishingOnly, 16), false, 'finishing=true only must count as inactive');

  assert.strictEqual(hasVisibleWindowOnDisplay('mVisibleWindowsWithDisplayId:[ Display0:[com.miui.home~10118:5 ] Display16:[]]', 16), false);
  assert.strictEqual(hasVisibleWindowOnDisplay('mVisibleWindowsWithDisplayId:[ Display0:[com.miui.home~10118:5 ] Display16:[tv.danmaku.bili~10233:2 ]]', 16), true);
  assert.strictEqual(hasVisibleWindowOnDisplay('no visible window section here', 16), null);

  // parseAdbForegroundPackage prioritizes Display #0 over Display #16
  const fgDump = [
    'Display #16 (activities from top to bottom):',
    '  Resumed: ActivityRecord{1 u0 tv.danmaku.bili/.MainActivityV2 t910}',
    'Display #0 (activities from top to bottom):',
    '  Resumed: ActivityRecord{2 u0 com.tencent.mobileqq/.activity.SplashActivity t907}',
    '  ResumedActivity: ActivityRecord{1 u0 tv.danmaku.bili/.MainActivityV2 t910}',
  ].join('\n');
  assert.strictEqual(parseAdbForegroundPackage(fgDump), 'com.tencent.mobileqq');
}

async function testDetachedTopbarZeroJitterAndExactSubWindowDisplayWatch() {
  const rootDir = path.join(__dirname, '..');

  // 1. Sub-window virtual display ID must skip prevIds (main mirror display) and parse scrcpy log line
  assert.strictEqual(
    parseScrcpyNewDisplayIdFromLog('[server] INFO: New display: 2136x3200/400 (id=86)\n'),
    86
  );
  assert.strictEqual(parseScrcpyNewDisplayIdFromLog('unrelated log line'), null);

  const twoScrcpyDump = [
    'Logical Displays: size=3',
    '  DisplayInfo{"内置屏幕", displayId 0, type INTERNAL}',
    '  DisplayInfo{"scrcpy", displayId 85, type VIRTUAL, uniqueId="virtual:com.android.shell,2000,scrcpy,83"}',
    '  DisplayInfo{"scrcpy", displayId 86, type VIRTUAL, uniqueId="virtual:com.android.shell,2000,scrcpy,84"}',
  ].join('\n');
  assert.strictEqual(parseScrcpyVirtualDisplayId(twoScrcpyDump, new Set([0, 85])), 86);
  assert.strictEqual(
    parseScrcpyVirtualDisplayId(
      'DisplayInfo{"scrcpy", displayId 85, type VIRTUAL}',
      new Set([0, 85])
    ),
    null,
    'must NOT return main mirror displayId 85 when it is in prevIds'
  );

  // 2. _startVirtualDisplayWatch must NOT auto-close purely on elapsed time without ever seeing activity
  const scrcpySrc = fs.readFileSync(path.join(rootDir, 'src', 'scrcpy-mirror.js'), 'utf8');
  assert.ok(!scrcpySrc.includes('Date.now() - startedAt > 8000'), 'must not blindly kill sub-window after 8s');
  assert.ok(scrcpySrc.includes('parseScrcpyNewDisplayIdFromLog(text)'));

  // 3. Detached companion topbar files & IPC wiring guards
  const topbarHtmlPath = path.join(rootDir, 'public', 'mirror-topbar.html');
  const topbarPreloadPath = path.join(rootDir, 'electron', 'mirror-topbar-preload.js');
  assert.ok(fs.existsSync(topbarHtmlPath), 'public/mirror-topbar.html must exist');
  assert.ok(fs.existsSync(topbarPreloadPath), 'electron/mirror-topbar-preload.js must exist');
  const topbarHtml = fs.readFileSync(topbarHtmlPath, 'utf8');
  const topbarPreload = fs.readFileSync(topbarPreloadPath, 'utf8');
  const mirrorPreload = fs.readFileSync(path.join(rootDir, 'electron', 'mirror-preload.js'), 'utf8');
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  const serverJs = fs.readFileSync(path.join(rootDir, 'src', 'server.js'), 'utf8');
  const mirrorHtml = fs.readFileSync(path.join(rootDir, 'public', 'mirror.html'), 'utf8');

  assert.ok(topbarHtml.includes('vivoMirrorTopbar.action'));
  assert.ok(topbarHtml.includes('vivoMirrorTopbar.dragDelta'));
  assert.ok(topbarPreload.includes('mirror-topbar-action'));
  assert.ok(topbarPreload.includes('mirror-topbar-drag'));
  assert.ok(mirrorPreload.includes('syncTopbarState:'));
  assert.ok(mirrorPreload.includes('onTopbarAction:'));
  assert.ok(serverJs.includes("pathname === '/mirror-topbar.html'"));
  assert.ok(mainJs.includes('function ensureMirrorTopbarWindow('));
  assert.ok(mainJs.includes("ipcMain.on('mirror-topbar-sync'"));
  assert.ok(mainJs.includes("ipcMain.on('mirror-topbar-action'"));
  assert.ok(mainJs.includes("ipcMain.on('mirror-topbar-drag'"));
  assert.ok(mainJs.includes('destroyMirrorTopbarWindow(mState)'));
  assert.ok(mirrorHtml.includes('body.topbar-detached'));
  assert.ok(mirrorHtml.includes('function syncDetachedTopbarState()'));
  assert.ok(mirrorHtml.includes('onTopbarAction'));
  // Ensure mirrorWin never moves its y for topbar in detached mode
  assert.ok(mainJs.includes('const nextTopPx = 0;'));

  // 4. Detached companion navbar, drag-zone touch fix, mouse-through hide & positive hover hysteresis
  const navbarHtmlPath = path.join(rootDir, 'public', 'mirror-navbar.html');
  const navbarPreloadPath = path.join(rootDir, 'electron', 'mirror-navbar-preload.js');
  assert.ok(fs.existsSync(navbarHtmlPath), 'public/mirror-navbar.html must exist');
  assert.ok(fs.existsSync(navbarPreloadPath), 'electron/mirror-navbar-preload.js must exist');
  const navbarHtml = fs.readFileSync(navbarHtmlPath, 'utf8');
  const navbarPreload = fs.readFileSync(navbarPreloadPath, 'utf8');
  assert.ok(navbarHtml.includes('160ms cubic-bezier(0.16, 1, 0.3, 1)'));
  assert.ok(navbarHtml.includes('120ms ease'));
  assert.ok(navbarHtml.includes('vivoMirrorNavbar.action'));
  assert.ok(navbarPreload.includes('mirror-navbar-action'));
  assert.ok(mirrorPreload.includes('onNavbarAction:'));
  assert.ok(serverJs.includes("pathname === '/mirror-navbar.html'"));
  assert.ok(mainJs.includes('function ensureMirrorNavbarWindow('));
  assert.ok(mainJs.includes('function setMirrorNavbarVisible('));
  assert.ok(mainJs.includes("ipcMain.on('mirror-navbar-action'"));
  assert.ok(mainJs.includes('setIgnoreMouseEvents(true)'));
  assert.ok(mainJs.includes('topKeepDepth'));
  assert.ok(mainJs.includes('botKeepDepth'));
  assert.ok(mirrorHtml.includes('body.topbar-detached.auto-hide-topbar .topbar .topbar-drag-zone'));
  assert.ok(mirrorHtml.includes('-webkit-app-region: no-drag !important;'));
  assert.ok(mirrorHtml.includes('body.navbar-detached.auto-hide-navbar .navbar'));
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
  await testTaskRelayEndToEnd();
  console.log('[PASS] testTaskRelayEndToEnd');
  await testKeyMouseCoordinationEndToEnd();
  console.log('[PASS] testKeyMouseCoordinationEndToEnd');
  await testVivoEsAuthServerAndSignedRpc();
  console.log('[PASS] testVivoEsAuthServerAndSignedRpc');
  await testNoteContinuityProtocol();
  console.log('[PASS] testNoteContinuityProtocol');
  await testCameraShareProtocolAndCallback();
  console.log('[PASS] testCameraShareProtocolAndCallback');
  await testPcModeAuthorityArgsAndIpc();
  console.log('[PASS] testPcModeAuthorityArgsAndIpc');
  await testMirrorUiAndAdbRequiredGuards();
  console.log('[PASS] testMirrorUiAndAdbRequiredGuards');
  await testWirelessAdbDisconnectAndNoteSsePinning();
  console.log('[PASS] testWirelessAdbDisconnectAndNoteSsePinning');
  await testScrcpyAudioParserAndNotesUiGuards();
  console.log('[PASS] testScrcpyAudioParserAndNotesUiGuards');
  await testAdbStatDirectoryParsing();
  console.log('[PASS] testAdbStatDirectoryParsing');
  await testFileManagerAdbRealtimeListingAndFallback();
  console.log('[PASS] testFileManagerAdbRealtimeListingAndFallback');
  await testVivoTwsProtocolCodecAndModels();
  console.log('[PASS] testVivoTwsProtocolCodecAndModels');
  await testVivoTwsManagerDemoAndApiEndToEnd();
  console.log('[PASS] testVivoTwsManagerDemoAndApiEndToEnd');
  await testOppoAndHuaweiEarbudProtocolsAndDemos();
  console.log('[PASS] testOppoAndHuaweiEarbudProtocolsAndDemos');
  await testAccountProfileNicknameHeadersAndUiOrderGuards();
  console.log('[PASS] testAccountProfileNicknameHeadersAndUiOrderGuards');
  await testAppUpdaterAndPrefsEndpoints();
  console.log('[PASS] testAppUpdaterAndPrefsEndpoints');
  await testV110UiAndElectronGuards();
  console.log('[PASS] testV110UiAndElectronGuards');
  await testAdbPowerButtonScreenOffControl();
  console.log('[PASS] testAdbPowerButtonScreenOffControl');
  await testNoteMarkdownAndExportWorkflow();
  console.log('[PASS] testNoteMarkdownAndExportWorkflow');
  await testMirrorEnhancementsAndCameraUninstall();
  console.log('[PASS] testMirrorEnhancementsAndCameraUninstall');
  await testMultiAppSubWindowBothEngines();
  console.log('[PASS] testMultiAppSubWindowBothEngines');
  await testInnoInstallerAndLocalePruning();
  console.log('[PASS] testInnoInstallerAndLocalePruning');
  await testGenericBrandAdbConnectAndMirror();
  console.log('[PASS] testGenericBrandAdbConnectAndMirror');
  await testSubWindowAutoCloseBothEngines();
  console.log('[PASS] testSubWindowAutoCloseBothEngines');
  await testAdbClipboardProtocolAndCrossBrandSync();
  console.log('[PASS] testAdbClipboardProtocolAndCrossBrandSync');
  await testAdbFileManagerFullCrudAndBatchZipDownload();
  console.log('[PASS] testAdbFileManagerFullCrudAndBatchZipDownload');
  await testAdbTaskRelayAndWebCodecsExtScreen();
  console.log('[PASS] testAdbTaskRelayAndWebCodecsExtScreen');
  await testDeviceTypeDetectionCachingGopReplayAndSmoothness();
  console.log('[PASS] testDeviceTypeDetectionCachingGopReplayAndSmoothness');
  await testSavedDevicesQuickConnectMdnsAndAutoReconnect();
  console.log('[PASS] testSavedDevicesQuickConnectMdnsAndAutoReconnect');
  await testMirrorReconfigureAudioFreezeRecoveryAndImeInput();
  console.log('[PASS] testMirrorReconfigureAudioFreezeRecoveryAndImeInput');
  await testScrcpyParserNoDupSpsPpsAndReconfigureRollback();
  console.log('[PASS] testScrcpyParserNoDupSpsPpsAndReconfigureRollback');
  await testScrcpyAlwaysPushJarNoResetLoopAndImeFocus();
  console.log('[PASS] testScrcpyAlwaysPushJarNoResetLoopAndImeFocus');
  await testMirrorOutwardExpandingAutoHideBars();
  console.log('[PASS] testMirrorOutwardExpandingAutoHideBars');
  await testOutwardJitterFixSubWindowDefaultsReuseAndTaskbarAutoClose();
  console.log('[PASS] testOutwardJitterFixSubWindowDefaultsReuseAndTaskbarAutoClose');
  await testDetachedTopbarZeroJitterAndExactSubWindowDisplayWatch();
  console.log('[PASS] testDetachedTopbarZeroJitterAndExactSubWindowDisplayWatch');
  await testMirrorResizeMoveTopbarCanvasConflictGuards();
  console.log('[PASS] testMirrorResizeMoveTopbarCanvasConflictGuards');
  await testReviewHardeningFixes();
  console.log('[PASS] testReviewHardeningFixes');
  await testServiceStartupGracefulTrayAndStandaloneAlbum();
  console.log('[PASS] testServiceStartupGracefulTrayAndStandaloneAlbum');
  await testAlbumFoldersThumbnailsDragOutAndMirrorHover();
  console.log('[PASS] testAlbumFoldersThumbnailsDragOutAndMirrorHover');
  await testDedupAutoReconnectUsbButtonsAlbumMotionAndVideoCovers();
  console.log('[PASS] testDedupAutoReconnectUsbButtonsAlbumMotionAndVideoCovers');
  await testUnlimitedFileTransferAndLargeFileWarn();
  console.log('[PASS] testUnlimitedFileTransferAndLargeFileWarn');
  await testVivoTws5HiFiAndMasterAudioEffect();
  console.log('[PASS] testVivoTws5HiFiAndMasterAudioEffect');
  await testOfflineWirelessAdbAutoCleanupAndAutoDisconnect();
  console.log('[PASS] testOfflineWirelessAdbAutoCleanupAndAutoDisconnect');
  await testVdfsManagerIpcLifecycleAndHomepageButton();
  console.log('[PASS] testVdfsManagerIpcLifecycleAndHomepageButton');
  await testCloudProtoAndCloudConnectEndToEnd();
  console.log('[PASS] testCloudProtoAndCloudConnectEndToEnd');
  await testSidebarUnifiedTipsAndErrorToastGuards();
  console.log('[PASS] testSidebarUnifiedTipsAndErrorToastGuards');
  await testCustomWallpaperAndWallpaperAccentExtraction();
  console.log('[PASS] testCustomWallpaperAndWallpaperAccentExtraction');
  await testServiceManagerElevationAndAutoStartFlow();
  console.log('[PASS] testServiceManagerElevationAndAutoStartFlow');
  await testCloudWsProxyConnectAndTlsRetry();
  console.log('[PASS] testCloudWsProxyConnectAndTlsRetry');
  await testWebDavDriveAndVdfsNativeOpenEndToEnd();
  console.log('[PASS] testWebDavDriveAndVdfsNativeOpenEndToEnd');
  await testCloudServicesWebviewAndSsoFlow();
  console.log('[PASS] testCloudServicesWebviewAndSsoFlow');
  await testDocsRemotePcSidebarUpdateAndStorage();
  console.log('[PASS] testDocsRemotePcSidebarUpdateAndStorage');
  await testGlobalSearchEndToEnd();
  console.log('[PASS] testGlobalSearchEndToEnd');
  await testDemoModeAndSidebarNavClippingFix();
  console.log('[PASS] testDemoModeAndSidebarNavClippingFix');
  await testAiAssistantConfirmationAndTools();
  console.log('[PASS] testAiAssistantConfirmationAndTools');
  await testAutoLaunchSettingAndElectronGuard();
  console.log('[PASS] testAutoLaunchSettingAndElectronGuard');
  await testTrayBatteryAlertsRelayAnimAndCloudTranscript();
  console.log('[PASS] testTrayBatteryAlertsRelayAnimAndCloudTranscript');
  await testWirelessAdbBatteryReadingAndCleanup();
  console.log('[PASS] testWirelessAdbBatteryReadingAndCleanup');
  await testPreconnectIpAutoFillMdnsAndAutoWirelessAdb();
  console.log('[PASS] testPreconnectIpAutoFillMdnsAndAutoWirelessAdb');
  await testUdpMdnsFallbackAndTrayCloseBehaviorConsistency();
  console.log('[PASS] testUdpMdnsFallbackAndTrayCloseBehaviorConsistency');
  await testTaskRelayAppFilterAndDndSchedule();
  console.log('[PASS] testTaskRelayAppFilterAndDndSchedule');
  await testAiStreamingAbortSessionsAndWorkflows();
  console.log('[PASS] testAiStreamingAbortSessionsAndWorkflows');
  await testTypographySettingsFontImportAndAiTitlebarGuards();
  console.log('[PASS] testTypographySettingsFontImportAndAiTitlebarGuards');
  await testSlashCommandsAndAiWindowRightPlacement();
  console.log('[PASS] testSlashCommandsAndAiWindowRightPlacement');
  await testTouchGlowThemeEffects();
  console.log('[PASS] testTouchGlowThemeEffects');
  await testPerformanceSettingsAndGpuAcceleration();
  console.log('[PASS] testPerformanceSettingsAndGpuAcceleration');
  await testRelayPopupPerCardExpiryAndHoverRecovery();
  console.log('[PASS] testRelayPopupPerCardExpiryAndHoverRecovery');
  await testAdbMusicAppFunctionsAndDynamicIsland();
  console.log('[PASS] testAdbMusicAppFunctionsAndDynamicIsland');
  await testAppIconAssetsSplashAndPackaging();
  console.log('[PASS] testAppIconAssetsSplashAndPackaging');
  await testFmTableActionAndCheckboxColumns();
  console.log('[PASS] testFmTableActionAndCheckboxColumns');
  await testRenameModalAndOfficialProtocol();
  console.log('[PASS] testRenameModalAndOfficialProtocol');
  await testFullAlbumPaginationAndCloudAlbum();
  console.log('[PASS] testFullAlbumPaginationAndCloudAlbum');
  await testPeriodicRerenderPreservesTouchGlowNodes();
  console.log('[PASS] testPeriodicRerenderPreservesTouchGlowNodes');
  await testCameraPreviewWindowAndAutoPreviewPref();
  console.log('[PASS] testCameraPreviewWindowAndAutoPreviewPref');
  await testNotesFindReplaceSortWordCountAndFontSize();
  console.log('[PASS] testNotesFindReplaceSortWordCountAndFontSize');
  await testMirrorScreenPrivacyProtocolAndMenu();
  console.log('[PASS] testMirrorScreenPrivacyProtocolAndMenu');
  await testVirtualDriveLabelCloudTrafficAndCloudRecorderAudio();
  console.log('[PASS] testVirtualDriveLabelCloudTrafficAndCloudRecorderAudio');
  await testMirrorSettingsShortcutsAndDataDirStorage();
  console.log('[PASS] testMirrorSettingsShortcutsAndDataDirStorage');
  await testCalendarTimezoneRemindersAiClearAndHomeCleanup();
  console.log('[PASS] testCalendarTimezoneRemindersAiClearAndHomeCleanup');
  await testFastFiveRoundConnectOnboardingAndDragOutFix();
  console.log('[PASS] testFastFiveRoundConnectOnboardingAndDragOutFix');
  await testStylusAdbParsingMonitorAndUiGuards();
  console.log('[PASS] testStylusAdbParsingMonitorAndUiGuards');
  await testStylusBleManagerRoutesAndMirrorLinkage();
  console.log('[PASS] testStylusBleManagerRoutesAndMirrorLinkage');
  await testRemotePcOption2ServiceIpcAndApi();
  console.log('[PASS] testRemotePcOption2ServiceIpcAndApi');
  await testServiceEarlyExitAndQrCloudFallback();
  console.log('[PASS] testServiceEarlyExitAndQrCloudFallback');
  await testOfficialPcsuiteUninstallAndNobinDiagnostics();
  console.log('[PASS] testOfficialPcsuiteUninstallAndNobinDiagnostics');
  await testMdnsRebootAutoReconnectAndHardwareIdMatch();
  console.log('[PASS] testMdnsRebootAutoReconnectAndHardwareIdMatch');
  await testCodeReviewBatch1Fixes();
  console.log('[PASS] testCodeReviewBatch1Fixes');
  await testCodeReviewBatch2SecurityFixes();
  console.log('[PASS] testCodeReviewBatch2SecurityFixes');
  await testCodeReviewBatch3StabilityAndLeaks();
  console.log('[PASS] testCodeReviewBatch3StabilityAndLeaks');
  await testCodeReviewBatch4PolishFixes();
  console.log('[PASS] testCodeReviewBatch4PolishFixes');
  await testCodeReviewBatch5P3PerfAndWorklet();
  console.log('[PASS] testCodeReviewBatch5P3PerfAndWorklet');
  await testRemotePcOfficialSettingsParity();
  console.log('[PASS] testRemotePcOfficialSettingsParity');
  console.log('ALL TESTS PASSED (122/122)');
}

async function testMirrorResizeMoveTopbarCanvasConflictGuards() {
  const rootDir = path.join(__dirname, '..');
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  const mirrorPreload = fs.readFileSync(path.join(rootDir, 'electron', 'mirror-preload.js'), 'utf8');
  const topbarPreload = fs.readFileSync(path.join(rootDir, 'electron', 'mirror-topbar-preload.js'), 'utf8');
  const topbarHtml = fs.readFileSync(path.join(rootDir, 'public', 'mirror-topbar.html'), 'utf8');
  const mirrorHtml = fs.readFileSync(path.join(rootDir, 'public', 'mirror.html'), 'utf8');

  // 1. Preload bridges
  assert.ok(mirrorPreload.includes('setCanvasDragging:'));
  assert.ok(mirrorPreload.includes('onWindowInteracting:'));
  assert.ok(mirrorPreload.includes('onWindowMaximized:'));
  assert.ok(topbarPreload.includes('dragStart:'));
  assert.ok(topbarPreload.includes('dragEnd:'));

  // 2. Main-process locks, cursor-anchored drag, corner & top-resize guards
  assert.ok(mainJs.includes("win.on('will-resize', markResizing)"));
  assert.ok(mainJs.includes("win.on('resize', markResizing)"));
  assert.ok(mainJs.includes("win.on('will-move', markMoving)"));
  assert.ok(mainJs.includes("win.on('move', markMoving)"));
  assert.ok(mainJs.includes('if (state.isResizing || state.isMoving || state.isTopbarDragging)'));
  assert.ok(mainJs.includes('else if (state.isResizing || state.isMoving || state.isCanvasDragging)'));
  assert.ok(mainJs.includes('const CORNER_GUARD_PX = 20;'));
  assert.ok(mainJs.includes('const TOP_RESIZE_INSET_PX = 4;'));
  assert.ok(mainJs.includes("ipcMain.on('mirror-canvas-dragging'"));
  assert.ok(mainJs.includes("ipcMain.on('mirror-topbar-drag-start'"));
  assert.ok(mainJs.includes("ipcMain.on('mirror-topbar-drag-end'"));
  assert.ok(mainJs.includes("tbWin.on('blur'"));

  // 3. Detached topbar uses main-process cursor-anchored drag + blur cleanup + retains dragDelta fallback
  assert.ok(topbarHtml.includes('vivoMirrorTopbar.dragStart'));
  assert.ok(topbarHtml.includes('vivoMirrorTopbar.dragEnd'));
  assert.ok(topbarHtml.includes('vivoMirrorTopbar.dragDelta'));
  assert.ok(topbarHtml.includes("window.addEventListener('blur', endDrag)"));

  // 4. Normal topbar reserves top 5px for Windows HTTOP resize & canvas guards/cancels touches
  assert.ok(mirrorHtml.includes('class="topbar-drag-zone"'));
  assert.ok(mirrorHtml.includes('top: 5px;'));
  assert.ok(mirrorHtml.includes('function isInWindowResizeEdge(ev)'));
  assert.ok(mirrorHtml.includes('function cancelActivePointer()'));
  assert.ok(mirrorHtml.includes('setCanvasDraggingFlag(true)'));
  assert.ok(mirrorHtml.includes('onWindowInteracting'));
  assert.ok(mirrorHtml.includes('if (ev.button !== 0) return;'));
  assert.ok(mirrorHtml.includes("window.addEventListener('blur', cancelActivePointer)"));
  assert.ok(mirrorHtml.includes("window.addEventListener('resize', cancelActivePointer)"));
  assert.ok(mirrorHtml.includes('}, 180);'));
}

async function testReviewHardeningFixes() {
  // 1. VivoConnector resets capabilities when disconnecting / leaving adb mode
  const conn = new VivoConnector();
  conn.capabilities = { protocol: 'adb', mirror10381: false };
  conn.isAdbOnly = true;
  await conn.disconnect(true);
  assert.strictEqual(conn.capabilities, null);
  assert.strictEqual(conn.isAdbOnly, false);

  // 2. AdbManager.deletePaths rejects storage roots
  const adb = new AdbManager('adb');
  await assert.rejects(() => adb.deletePaths('SER1', ['/storage/emulated/0']), /根目录/);
  await assert.rejects(() => adb.deletePaths('SER1', ['/sdcard']), /根目录/);

  // 3. WebExtScreenManager blocks viewer touch forwarding when allowTouch === false
  const { WebExtScreenManager } = require('../src/web-ext-screen');
  const ext = new WebExtScreenManager();
  await ext.start('pad', { allowTouch: false, autoOpenBrowserOnDevice: false });
  const ingestChunks = [];
  const srv = http.createServer();
  srv.on('upgrade', (req, socket, head) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/ingest') ext.attachIngest('pad', req, socket, head);
    else if (u.pathname === '/view') ext.attachViewer('pad', req, socket, head);
  });
  const port = await listenWithRetry(srv, 0);
  const { SimpleWebSocket } = require('../src/ws-client');
  const ingest = new SimpleWebSocket(`ws://127.0.0.1:${port}/ingest`);
  const viewer = new SimpleWebSocket(`ws://127.0.0.1:${port}/view`);
  try {
    ingest.on('message', (m) => ingestChunks.push(m));
    await Promise.all([
      new Promise((r) => ingest.once('open', r)),
      new Promise((r) => viewer.once('open', r)),
    ]);
    viewer.send(JSON.stringify({ type: 'touch', action: 'down', x: 0.5, y: 0.5 }));
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(ingestChunks.length, 0, 'touch must not be forwarded when allowTouch=false');
  } finally {
    try { ingest.close(); } catch (_) {}
    try { viewer.close(); } catch (_) {}
    try { if (ingest.socket) ingest.socket.destroy(); } catch (_) {}
    try { if (viewer.socket) viewer.socket.destroy(); } catch (_) {}
    ext.stop('all');
    if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
  }

  // 4. WebMirrorManager 10381 reconfigure emits stream_reset to active viewers and handleViewerUpgrade replays lastKeyFrame
  const wm = new WebMirrorManager();
  const sentToViewer = [];
  const fakeViewer = {
    destroyed: false,
    writable: true,
    write: (buf) => { sentToViewer.push(buf); return true; },
    end: () => {},
  };
  wm.sessions.set('phone', {
    slot: 'phone',
    running: true,
    source: '10381',
    quality: 1,
    targetFps: 60,
    audioOutput: 'phone',
    deviceName: 'vivo X200',
    width: 1080,
    height: 2400,
    codec: 'avc1.42e01f',
    gopComplete: false,
    gopFrames: [],
    lastKeyFrame: Buffer.from([1, 0, 0, 0, 1, 0x65]),
    viewers: new Set([fakeViewer]),
    connector: {},
    adbManager: null,
    adbSerial: '',
    videoWs: null,
    controlWs: null,
  });
  wm.start = async () => wm.getStatus();
  await wm.reconfigure('phone', { fps: 90 });
  const joined = Buffer.concat(sentToViewer).toString('utf8');
  assert.ok(joined.includes('"stream_reset"'), '10381 reconfigure must send stream_reset before clearing viewers');

  // Verify handleViewerUpgrade replays lastKeyFrame when gopFrames is empty array & gopComplete=false
  const wm2 = new WebMirrorManager();
  wm2.sessions.set('phone', {
    slot: 'phone',
    running: true,
    source: '10381',
    quality: 1,
    targetFps: 60,
    deviceName: 'vivo X200',
    width: 1080,
    height: 2400,
    codec: 'avc1.42e01f',
    gopComplete: false,
    gopFrames: [],
    lastKeyFrame: Buffer.from([1, 0, 0, 0, 1, 0x65]),
    viewers: new Set(),
  });
  const srv2 = http.createServer();
  srv2.on('upgrade', (req, socket, head) => wm2.attachViewer('phone', req, socket, head));
  const p2 = await listenWithRetry(srv2, 0);
  const ws = new SimpleWebSocket(`ws://127.0.0.1:${p2}/api/mirror/stream?slot=phone`);
  try {
    let gotBin = false;
    ws.on('message', (data) => {
      if (Buffer.isBuffer(data) && data[0] === 1) gotBin = true;
    });
    for (let i = 0; i < 30 && !gotBin; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(gotBin, 'viewer must receive lastKeyFrame even when gopFrames is [] and gopComplete=false');
  } finally {
    try { ws.close(); } catch (_) {}
    try { if (ws.socket) ws.socket.destroy(); } catch (_) {}
    if (typeof srv2.closeAllConnections === 'function') srv2.closeAllConnections();
    await new Promise((r) => srv2.close(r));
  }
}

async function testServiceStartupGracefulTrayAndStandaloneAlbum() {
  const rootDir = path.join(__dirname, '..');

  // 1. VivoEsServiceManager graceful failure without throwing + POST /api/es/start-service
  const unreachableBridge = new VivoEsBridge('http://127.0.0.1:1/');
  const missingMgr = new VivoEsServiceManager('C:\\non-existent-dir\\vivoesService_x64.exe');
  const failRes = await missingMgr.ensureRunning(unreachableBridge, { tryWindowsService: false });
  assert.strictEqual(failRes.running, false);
  assert.strictEqual(failRes.mode, 'none');
  assert.ok(failRes.error && failRes.error.length > 0);
  const st = missingMgr.getStatus();
  assert.strictEqual(st.running, false);
  assert.strictEqual(st.startupStatus, 'failed');
  assert.ok(st.lastError && st.lastError.length > 0);

  const app = createAppServer({
    callbackPort: 0,
    serviceManager: missingMgr,
    vivoesBridge: unreachableBridge,
  });
  const port = await listenWithRetry(app.server, 0);
  try {
    const startRes = await new Promise((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/api/es/start-service', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 2 } },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(raw) }));
        }
      );
      req.on('error', reject);
      req.end('{}');
    });
    assert.strictEqual(startRes.statusCode, 200);
    assert.strictEqual(startRes.data.ok, true);
    assert.strictEqual(startRes.data.result.running, false);
    assert.strictEqual(startRes.data.service.running, false);
    assert.ok(startRes.data.service.lastError);
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }

  // 2. Electron tray & startup error guards
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  assert.ok(mainJs.includes('Tray'));
  assert.ok(mainJs.includes('Menu'));
  assert.ok(mainJs.includes('function createTrayIconPngBuffer()'));
  assert.ok(mainJs.includes('function ensureAppTray()'));
  assert.ok(mainJs.includes('function showMainWindowFromTray()'));
  assert.ok(mainJs.includes('function hideMainWindowToTray('));
  assert.ok(mainJs.includes("mainWindow.on('close'") || mainJs.includes("win.on('close'"));
  assert.ok(mainJs.includes('appTray.destroy()'));
  assert.ok(mainJs.includes('vivoesAuthServer start failed'));
  assert.ok(mainJs.includes('serviceManager.ensureRunning failed'));

  // 3. ADB MediaStore parseContentQueryOutput & listCategoryFiles fast-path
  const { parseContentQueryOutput } = require('../src/adb-manager');
  const sampleOut = [
    'Row: 0 _id=12, _display_name=IMG,1=test.jpg, bucket_display_name=Camera, _data=/storage/emulated/0/DCIM/Camera/IMG,1=test.jpg, _size=204800, date_modified=1700000000, width=4000, height=3000, mime_type=image/jpeg',
    'Row: 1 _id=13, _display_name=NULL, bucket_display_name=Screenshots, _data=/storage/emulated/0/Pictures/Screenshots/s1.png, _size=51200, date_modified=1700000100, width=1080, height=2400, mime_type=image/png',
  ].join('\n');
  const rows = parseContentQueryOutput(sampleOut, ['_id', '_display_name', 'bucket_display_name', '_data', '_size', 'date_modified', 'width', 'height', 'mime_type']);
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0]._display_name, 'IMG,1=test.jpg');
  assert.strictEqual(rows[0].bucket_display_name, 'Camera');
  assert.strictEqual(rows[1]._display_name, null);

  const mockAdb = new AdbManager('adb');
  mockAdb.runAdb = async (args) => {
    const cmd = args.join(' ');
    if (cmd.includes('content://media/external/images/media')) {
      return { stdout: sampleOut, stderr: '' };
    }
    return { stdout: '', stderr: '' };
  };
  const imgs = await mockAdb.listCategoryFiles('SER_MS', 'REQUEST_POSTS_IMAGELIST');
  assert.strictEqual(imgs.length, 2);
  assert.strictEqual(imgs[0].source, 'adb-mediastore');
  assert.strictEqual(imgs[0].bucketName, 'Camera');
  assert.strictEqual(imgs[0].width, 4000);
  assert.strictEqual(imgs[1].mediaType, 'image');

  // 4. file-manager 10380 inline MIME support
  const fmSrc = fs.readFileSync(path.join(rootDir, 'src', 'file-manager.js'), 'utf8');
  assert.ok(fmSrc.includes('guessInlineMimeType(filePath)'));

  // 5. UI checks: service warning banner, tray wording, standalone album page (not redirecting to files)
  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="serviceWarnBanner"'));
  assert.ok(indexHtml.includes('function retryStartVivoService()'));
  assert.ok(indexHtml.includes('最小化到托盘'));
  assert.ok(indexHtml.includes('id="page-album"'));
  assert.ok(indexHtml.includes('data-page="album"'));
  assert.ok(indexHtml.includes('id="albumGrid"'));
  assert.ok(!indexHtml.includes('id="albumBucketChips"'));
  assert.ok(indexHtml.includes('id="albumMediaLightbox"'));
  const openAlbumMatch = indexHtml.match(/function openAlbumPage\(\)\s*\{[\s\S]*?\}/);
  assert.ok(openAlbumMatch && openAlbumMatch[0].includes("openAppPage('album')") && !openAlbumMatch[0].includes("navTo('files'"));
}

async function testAlbumFoldersThumbnailsDragOutAndMirrorHover() {
  const rootDir = path.join(__dirname, '..');

  // 1. Mirror hover zones cover original outer topbar/navbar bands & comfortable inner strip while preserving resize guards
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  const mainPreload = fs.readFileSync(path.join(rootDir, 'electron', 'main-preload.js'), 'utf8');
  assert.ok(mainJs.includes('inOuterTopBarZone'));
  assert.ok(mainJs.includes('inOuterBottomBarZone'));
  assert.ok(mainJs.includes('topInnerDepth'));
  assert.ok(mainJs.includes('botInnerDepth'));
  assert.ok(mainJs.includes('const CORNER_GUARD_PX = 20;'));
  assert.ok(mainJs.includes('const TOP_RESIZE_INSET_PX = 4;'));
  assert.ok(mainJs.includes("ipcMain.handle('fm-start-drag-out'"));
  assert.ok(mainJs.includes('startDrag('));
  assert.ok(mainPreload.includes('startDragOut:'));

  // 2. GET /api/fm/thumb caches resized JPEG thumbnails & returns 204 for videos; POST /api/fm/prepare-drag stages & caches
  let fetchCount = 0;
  let stageCount = 0;
  const app = createAppServer({
    callbackPort: 0,
    createThumbnailBuffer: (buf, { maxSize }) => Buffer.from(`THUMB:${maxSize}:${buf.toString('utf8')}`),
  });
  const phoneConn = app.registry.get('phone');
  phoneConn.status = 'connected';
  phoneConn.mode = 'adb';
  phoneConn.serial = 'SER_ALBUM';
  phoneConn.deviceInfo = { mobileDeviceName: 'Test Phone', innerRoot: '/storage/emulated/0' };
  app.fileManager.fetchImageBuffer = async () => {
    fetchCount += 1;
    return Buffer.from('RAW_IMG_DATA');
  };
  app.fileManager.streamDownloadToFile = async (_conn, _remotePath, localDest) => {
    stageCount += 1;
    fs.mkdirSync(path.dirname(localDest), { recursive: true });
    fs.writeFileSync(localDest, 'DRAG_FILE_PAYLOAD');
    return localDest;
  };
  const port = await listenWithRetry(app.server, 0);
  const stagedToClean = [];
  try {
    const httpGetBuf = (urlPath) => new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}${urlPath}`, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
    const postJson = (urlPath, payload) => new Promise((resolve, reject) => {
      const data = JSON.stringify(payload);
      const req = http.request(
        { hostname: '127.0.0.1', port, path: urlPath, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(raw) }));
        }
      );
      req.on('error', reject);
      req.end(data);
    });

    // Video returns 204 without downloading video bytes
    const vidThumb = await httpGetBuf('/api/fm/thumb?slot=phone&path=/storage/emulated/0/DCIM/Camera/clip.mp4&w=320');
    assert.strictEqual(vidThumb.statusCode, 204);
    assert.strictEqual(fetchCount, 0);

    // Image returns resized thumbnail and hits LRU cache on second request
    const t1 = await httpGetBuf('/api/fm/thumb?slot=phone&path=/storage/emulated/0/DCIM/Camera/p1.jpg&w=320');
    assert.strictEqual(t1.statusCode, 200);
    assert.strictEqual(t1.headers['content-type'], 'image/jpeg');
    assert.strictEqual(t1.body.toString('utf8'), 'THUMB:320:RAW_IMG_DATA');
    const t2 = await httpGetBuf('/api/fm/thumb?slot=phone&path=/storage/emulated/0/DCIM/Camera/p1.jpg&w=320');
    assert.strictEqual(t2.statusCode, 200);
    assert.strictEqual(t2.body.toString('utf8'), 'THUMB:320:RAW_IMG_DATA');
    assert.strictEqual(fetchCount, 1);

    // Prepare drag stages under os.tmpdir()/vivo-connect-dragout and caches on second call
    const d1 = await postJson('/api/fm/prepare-drag', {
      slot: 'phone',
      items: [{ path: '/storage/emulated/0/DCIM/Camera/p1.jpg', name: 'p1.jpg', size: 17, mtime: 100 }],
    });
    assert.strictEqual(d1.statusCode, 200);
    assert.strictEqual(d1.data.ok, true);
    assert.strictEqual(d1.data.cached, false);
    assert.strictEqual(d1.data.files.length, 1);
    assert.ok(d1.data.files[0].includes('vivo-connect-dragout'));
    assert.ok(d1.data.files[0].endsWith('p1.jpg'));
    assert.strictEqual(fs.readFileSync(d1.data.files[0], 'utf8'), 'DRAG_FILE_PAYLOAD');
    stagedToClean.push(path.dirname(d1.data.files[0]));

    const d2 = await postJson('/api/fm/prepare-drag', {
      slot: 'phone',
      items: [{ path: '/storage/emulated/0/DCIM/Camera/p1.jpg', name: 'p1.jpg', size: 17, mtime: 100 }],
    });
    assert.strictEqual(d2.statusCode, 200);
    assert.strictEqual(d2.data.cached, true);
    assert.strictEqual(stageCount, 1);
  } finally {
    for (const dir of stagedToClean) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }

  // 3. UI checks: two-level album folder picker, thumbnails, pagination, and drag-out wiring
  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="albumFoldersView"'));
  assert.ok(indexHtml.includes('id="albumFoldersGrid"'));
  assert.ok(indexHtml.includes('id="albumDetailView"'));
  assert.ok(indexHtml.includes('function openAlbumFolder('));
  assert.ok(indexHtml.includes('function backToAlbumFolders()'));
  assert.ok(indexHtml.includes('function loadMoreAlbumItems()'));
  assert.ok(indexHtml.includes('/api/fm/thumb?slot='));
  assert.ok(indexHtml.includes('function handleExternalDragStart('));
  assert.ok(indexHtml.includes('function onFmRowDragStart('));
  assert.ok(indexHtml.includes('function onAlbumItemDragStart('));
  assert.ok(indexHtml.includes('const ALBUM_PAGE_SIZE = 36;'));
}

async function testDedupAutoReconnectUsbButtonsAlbumMotionAndVideoCovers() {
  const rootDir = path.join(__dirname, '..');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-dedup-test-'));
  const cfgPath = path.join(tmpDir, 'saved-devices.json');
  const app = createAppServer({ callbackPort: 0, savedDevicesPath: cfgPath });
  const port = await listenWithRetry(app.server, 0);
  const postJson = (p, body) =>
    new Promise((resolve, reject) => {
      const data = JSON.stringify(body || {});
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: p,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(raw) }));
        }
      );
      req.on('error', reject);
      req.end(data);
    });

  try {
    // Seed a vivo PreConnect tablet AND a generic Xiaomi tablet
    app.savedDevices.recordConnected({
      status: 'connected',
      mode: 'es-preconnect',
      connectedDeviceId: '66386637',
      hardwareId: 'HW-VIVO-PAD',
      ip: '192.168.6.240',
      serial: '192.168.6.240:5555',
      deviceType: 'pad',
      deviceInfo: {
        mobileDeviceName: 'iQOO Pad5 Pro',
        brand: 'vivo',
        brandLabel: 'vivo',
        deviceType: 'pad',
        hardwareId: 'HW-VIVO-PAD',
        wlanIp: '192.168.6.240',
        pcsuiteInstalled: true,
      },
    });
    app.savedDevices.recordConnected({
      status: 'connected',
      mode: 'adb',
      hardwareId: 'HW-XIAOMI-PAD',
      serial: '192.168.6.250:5555',
      deviceType: 'pad',
      deviceInfo: {
        mobileDeviceName: 'Xiaomi Pad 6',
        brand: 'xiaomi',
        brandLabel: '小米',
        deviceType: 'pad',
        hardwareId: 'HW-XIAOMI-PAD',
        wlanIp: '192.168.6.250',
        pcsuiteInstalled: false,
      },
    });

    const liveAdb = [
      {
        serial: '192.168.6.240:5555',
        state: 'device',
        transport: 'wireless',
        hardwareId: 'HW-VIVO-PAD',
        model: 'iQOO Pad5 Pro',
        brand: 'vivo',
        brandLabel: 'vivo',
        deviceType: 'pad',
        pcsuiteInstalled: true,
        _enriched: true,
      },
      {
        serial: '192.168.6.250:5555',
        state: 'device',
        transport: 'wireless',
        hardwareId: 'HW-XIAOMI-PAD',
        model: 'Xiaomi Pad 6',
        brand: 'xiaomi',
        brandLabel: '小米',
        deviceType: 'pad',
        pcsuiteInstalled: false,
        _enriched: true,
      },
    ];
    app.adbManager.listDevices = async () => liveAdb;
    app.adbManager.listMdnsConnectServices = async () => [];
    app.adbManager.queryDeviceInfo = async (serial) => {
      if (serial === '192.168.6.240:5555') {
        return {
          mobileDeviceName: 'iQOO Pad5 Pro',
          brand: 'vivo',
          brandLabel: 'vivo',
          deviceType: 'pad',
          hardwareId: 'HW-VIVO-PAD',
          wlanIp: '192.168.6.240',
          isGenericAdb: true,
          isVivoBrand: true,
          pcsuiteInstalled: true,
        };
      }
      return {
        mobileDeviceName: 'Xiaomi Pad 6',
        brand: 'xiaomi',
        brandLabel: '小米',
        deviceType: 'pad',
        hardwareId: 'HW-XIAOMI-PAD',
        wlanIp: '192.168.6.250',
        isGenericAdb: true,
        isVivoBrand: false,
        pcsuiteInstalled: false,
      };
    };

    // 1. /api/devices/auto-reconnect skips vivo (pcsuiteInstalled: true) and only reconnects non-vivo
    const ar = await postJson('/api/devices/auto-reconnect', {});
    assert.strictEqual(ar.statusCode, 200);
    assert.strictEqual(ar.data.ok, true);
    assert.strictEqual(ar.data.results.length, 1);
    assert.strictEqual(ar.data.results[0].id, 'hw:HW-XIAOMI-PAD');
    assert.strictEqual(ar.data.results[0].ok, true);

    // 2. When vivo pad is already connected via es-preconnect on slot 'pad' with adbBinding,
    // neither /api/devices/quick-connect nor /api/adb/connect creates a duplicate 'pad-2'
    const padConn = app.registry.get('pad');
    padConn.status = 'connected';
    padConn.mode = 'es-preconnect';
    padConn.ip = '192.168.6.240';
    padConn.connectedDeviceId = '66386637';
    padConn.deviceInfo = {
      mobileDeviceName: 'iQOO Pad5 Pro',
      deviceType: 'pad',
      wlanIp: '192.168.6.240',
      phoneBleId: '66386637',
    };
    app.adbBindings.set('pad', {
      serial: '192.168.6.240:5555',
      wirelessSerial: '192.168.6.240:5555',
      hardwareId: 'HW-VIVO-PAD',
    });

    const qc = await postJson('/api/devices/quick-connect', { id: 'hw:HW-VIVO-PAD' });
    assert.strictEqual(qc.statusCode, 200);
    assert.strictEqual(qc.data.alreadyConnected, true);
    assert.strictEqual(qc.data.slot, 'pad');

    const adbC = await postJson('/api/adb/connect', { serial: '192.168.6.240:5555', deviceType: 'pad' });
    assert.strictEqual(adbC.statusCode, 200);
    assert.strictEqual(adbC.data.alreadyConnected, true);
    assert.strictEqual(adbC.data.slot, 'pad');
    assert.ok(!app.registry.has('pad-2'), 'should not create duplicate pad-2 slot');
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }

  // 3. UI contracts: simplified USB/ADB row buttons, no albumBucketChips, album animations & video poster queue
  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  const renderUsbMatch = indexHtml.match(/function renderUsbDevices\([\s\S]*?\n    \}\n\n    function renderLanDevices/);
  assert.ok(renderUsbMatch, 'renderUsbDevices function should exist');
  const renderUsbSrc = renderUsbMatch[0];
  assert.ok(renderUsbSrc.includes('断开无线'));
  assert.ok(renderUsbSrc.includes('USB 连接'));
  assert.ok(renderUsbSrc.includes('ADB 连接'));
  assert.ok(renderUsbSrc.includes('dev.pcsuiteInstalled === true'));
  assert.ok(!renderUsbSrc.includes('一键投屏'));
  assert.ok(!renderUsbSrc.includes('connectAndMirrorAdb('));

  assert.ok(!indexHtml.includes('id="albumBucketChips"'));
  assert.ok(indexHtml.includes('id="albumMediaTypeTabs"'));
  assert.ok(indexHtml.includes('@keyframes albumViewForward'));
  assert.ok(indexHtml.includes('@keyframes albumViewBack'));
  assert.ok(indexHtml.includes('@keyframes albumItemEnter'));
  assert.ok(indexHtml.includes('@keyframes albumLightboxIn'));
  assert.ok(indexHtml.includes('.album-anim-forward'));
  assert.ok(indexHtml.includes('.album-folder-card.album-enter'));
  assert.ok(indexHtml.includes('function extractVideoPosterDataUrl('));
  assert.ok(indexHtml.includes('function enqueueAlbumVideoPoster('));
  assert.ok(indexHtml.includes('_albumVideoPosterCache'));

  // 4. ADB fast byte-range streaming contract
  const adbMgrSrc = fs.readFileSync(path.join(rootDir, 'src', 'adb-manager.js'), 'utf8');
  const fmSrc = fs.readFileSync(path.join(rootDir, 'src', 'file-manager.js'), 'utf8');
  assert.ok(adbMgrSrc.includes('spawnFileRangeStream('));
  assert.ok(fmSrc.includes('adbManager.spawnFileRangeStream('));
}

async function testUnlimitedFileTransferAndLargeFileWarn() {
  const rootDir = path.join(__dirname, '..');
  const { buildTarHeader } = require('../src/file-manager');

  // 1. GNU base-256 TAR header encoding for > 8 GiB files (e.g. 10 GiB)
  const tenGiB = 10 * 1024 * 1024 * 1024;
  const hdr = buildTarHeader('huge.mkv', tenGiB);
  assert.strictEqual(hdr[124], 0x80, 'should encode >8GiB TAR size using GNU base-256');
  let decoded = 0n;
  for (let i = 125; i < 136; i += 1) {
    decoded = (decoded << 8n) | BigInt(hdr[i]);
  }
  assert.strictEqual(Number(decoded), tenGiB);

  // 2. Backend caps removed & streaming verified
  const adbMgrSrc = fs.readFileSync(path.join(rootDir, 'src', 'adb-manager.js'), 'utf8');
  const fmSrc = fs.readFileSync(path.join(rootDir, 'src', 'file-manager.js'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(rootDir, 'src', 'server.js'), 'utf8');
  assert.ok(adbMgrSrc.includes('async pushFile(serial, localPath, remotePath, timeoutMs = 0)'));
  assert.ok(adbMgrSrc.includes('async pullPath(serial, remotePath, localPath, timeoutMs = 0)'));
  assert.ok(fmSrc.includes('maxBytes = 0, timeoutMs = 0'));
  assert.ok(!fmSrc.includes('MAX_ZIP_BYTES'));
  assert.ok(serverSrc.includes('function streamReqToTempFile('));
  assert.ok(serverSrc.includes('const LARGE_FILE_WARN_BYTES = 5 * 1024 * 1024 * 1024;'));
  assert.ok(!serverSrc.includes('readRawBuffer(req, 512 * 1024 * 1024)'));
  assert.ok(!serverSrc.includes('const buf = await readRawBuffer(req);'));

  // 3. Incoming > 5 GB push parks until /api/fm/incoming-decision when largeFileWarnEnabled=true,
  //    and auto-starts immediately when largeFileWarnEnabled=false
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-large-warn-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');
  const app = createAppServer({ callbackPort: 0, appPrefsPath: prefsPath });
  const port = await listenWithRetry(app.server, 0);
  const sseEvents = [];
  const sseReq = http.get({ hostname: '127.0.0.1', port, path: '/api/events' }, (res) => {
    let raw = '';
    res.on('data', (chunk) => {
      raw += chunk.toString('utf8');
      const blocks = raw.split('\n\n');
      raw = blocks.pop() || '';
      for (const blk of blocks) {
        const evM = blk.match(/^event:\s*(.+)$/m);
        const dataM = blk.match(/^data:\s*(.+)$/m);
        if (evM && dataM) {
          try { sseEvents.push({ event: evM[1].trim(), data: JSON.parse(dataM[1]) }); } catch (_) {}
        }
      }
    });
  });
  const postJson = (p, body) =>
    new Promise((resolve, reject) => {
      const data = JSON.stringify(body || {});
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

  try {
    await new Promise((r) => setTimeout(r, 80));
    const receivedCalls = [];
    const origReceive = app.fileManager.receiveFilesFromPhone.bind(app.fileManager);
    app.fileManager.receiveFilesFromPhone = async (_conn, items, opts) => {
      receivedCalls.push({ items, opts });
      return { id: 'mock', saveDir: opts.saveDir, savedPaths: [], totalBytes: 0 };
    };
    const phoneConn = app.registry.get('phone');
    phoneConn.status = 'connected';
    phoneConn.deviceInfo = { mobileDeviceName: 'Test Phone' };
    const wsSent = [];
    phoneConn.sendWsMessage = (m) => wsSent.push(m);

    // 6 GB push while warning enabled -> should park & emit SSE large-incoming-transfer
    const sixGiB = 6 * 1024 * 1024 * 1024;
    phoneConn.emit('ws-message', `FILE_TRANS_TAG:${JSON.stringify([{ fileName: 'movie.mkv', filePath: '/sdcard/movie.mkv', fileSize: sixGiB, fileId: 'f1' }])}`);
    await new Promise((r) => setTimeout(r, 60));
    assert.strictEqual(receivedCalls.length, 0, 'should wait for confirmation when >5GB and warning enabled');
    const warnEv = sseEvents.find((e) => e.event === 'large-incoming-transfer');
    assert.ok(warnEv && warnEv.data.transferId, 'should emit large-incoming-transfer SSE event');
    assert.strictEqual(warnEv.data.totalBytes, sixGiB);

    // Accept via /api/fm/incoming-decision -> starts transfer
    const accRes = await postJson('/api/fm/incoming-decision', { transferId: warnEv.data.transferId, accept: true });
    assert.strictEqual(accRes.statusCode, 200);
    assert.strictEqual(accRes.data.accepted, true);
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(receivedCalls.length, 1);

    // Reject a second 6 GB push -> sends TRANS_FILE_FAIL without calling receiveFilesFromPhone
    sseEvents.length = 0;
    phoneConn.emit('ws-message', `FILE_TRANS_TAG:${JSON.stringify([{ fileName: 'movie2.mkv', filePath: '/sdcard/movie2.mkv', fileSize: sixGiB, fileId: 'f2' }])}`);
    await new Promise((r) => setTimeout(r, 60));
    const warnEv2 = sseEvents.find((e) => e.event === 'large-incoming-transfer');
    assert.ok(warnEv2 && warnEv2.data.transferId);
    const rejRes = await postJson('/api/fm/incoming-decision', { transferId: warnEv2.data.transferId, accept: false });
    assert.strictEqual(rejRes.statusCode, 200);
    assert.strictEqual(rejRes.data.accepted, false);
    assert.strictEqual(receivedCalls.length, 1);
    assert.ok(wsSent.some((m) => m.startsWith('TRANS_FILE_FAIL:')));

    // Disable warning via prefs -> auto-starts immediately without prompting
    await postJson('/api/app/prefs', { largeFileWarnEnabled: false });
    sseEvents.length = 0;
    phoneConn.emit('ws-message', `FILE_TRANS_TAG:${JSON.stringify([{ fileName: 'movie3.mkv', filePath: '/sdcard/movie3.mkv', fileSize: sixGiB, fileId: 'f3' }])}`);
    await new Promise((r) => setTimeout(r, 60));
    assert.strictEqual(receivedCalls.length, 2, 'should auto-start when largeFileWarnEnabled is false');
    assert.ok(!sseEvents.some((e) => e.event === 'large-incoming-transfer'));
    app.fileManager.receiveFilesFromPhone = origReceive;
  } finally {
    sseReq.destroy();
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }

  // 4. UI checks: settings toggle, confirmation modal, SSE handler, zero arrayBuffer upload buffering
  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="largeFileWarnCheck"'));
  assert.ok(indexHtml.includes('id="largeFileConfirmModal"'));
  assert.ok(indexHtml.includes('const LARGE_FILE_WARN_BYTES = 5 * 1024 * 1024 * 1024;'));
  assert.ok(indexHtml.includes('function confirmLargeFileTransfer('));
  assert.ok(indexHtml.includes('async function setLargeFileWarnEnabled('));
  assert.ok(indexHtml.includes("es.addEventListener('large-incoming-transfer'"));
  const fmUpMatch = indexHtml.match(/async function handleFmFileSelected\([\s\S]*?\n    \}\n\n    async function boot/);
  assert.ok(fmUpMatch && !fmUpMatch[0].includes('arrayBuffer()'));
  const albumUpMatch = indexHtml.match(/async function handleAlbumFileSelected\([\s\S]*?\n    \}\n\n    function openAlbumLightbox/);
  assert.ok(albumUpMatch && !albumUpMatch[0].includes('arrayBuffer()'));
}

async function testVivoTws5HiFiAndMasterAudioEffect() {
  const { EventEmitter } = require('events');
  const twsProto = require('../src/vivo-tws-protocol');
  const { VivoTwsManager } = require('../src/vivo-tws-manager');

  // 1. Alias & project recognition
  assert.strictEqual(twsProto.findModel('vivo TWS 5 Hi-Fi'), 'vivo TWS 5 Hi-Fi');
  assert.strictEqual(twsProto.findModel('vivo TWS 5 HiFi'), 'vivo TWS 5 Hi-Fi');
  assert.strictEqual(twsProto.findModel('vivo TWS 5 Hi-Fi版'), 'vivo TWS 5 Hi-Fi');
  assert.strictEqual(twsProto.findModel('DPD2523AB'), 'vivo TWS 5 Hi-Fi');
  assert.strictEqual(twsProto.findModelByProject('DPD2523AB'), 'vivo TWS 5 Hi-Fi');
  assert.strictEqual(twsProto.findModelByProject('DPD2524A'), 'vivo TWS 5 Pro');
  assert.strictEqual(twsProto.findModelByProject('DPD2523A'), 'vivo TWS 5');

  // 2. Per-model EQ options (至臻大师 0x0B exclusive to mask bit 16)
  const eqHiFi = twsProto.buildVivoEqOptions('vivo TWS 5 Hi-Fi');
  assert.deepStrictEqual(eqHiFi.map((x) => x.code), [0, 1, 2, 3, 5, 11]);
  assert.strictEqual(eqHiFi[5].label, '至臻大师');
  assert.strictEqual(eqHiFi[5].exclusive, true);
  assert.strictEqual(twsProto.buildVivoEqOptions('vivo TWS 5').some((x) => x.code === 11), false);
  assert.strictEqual(twsProto.buildVivoEqOptions('iQOO TWS 5').some((x) => x.code === 4 && x.label === '电竞声效'), true);

  // 3. 0x821B platform/project & 0x821D feature bitmask parsers
  const platBuf = Buffer.from('BES2700', 'utf8');
  const projBuf = Buffer.from('DPD2523AB', 'utf8');
  const parsedPlat = twsProto.parsePlatformInfo({
    vendor: twsProto.VIVO_VENDOR,
    command: twsProto.CMD.REPORT_MODEL,
    payload: Buffer.concat([Buffer.from([0, platBuf.length]), platBuf, Buffer.from([projBuf.length]), projBuf]),
  });
  assert.deepStrictEqual(parsedPlat, { platform: 'BES2700', project: 'DPD2523AB', canonicalModel: 'vivo TWS 5 Hi-Fi' });

  const parsedSf2 = twsProto.parseSupportFeaturesV2({
    vendor: twsProto.VIVO_VENDOR,
    command: twsProto.CMD.REPORT_SUPPORT_FEATURES_V2,
    payload: Buffer.from([0, 3, 28, 15, 1]),
  });
  assert.strictEqual(parsedSf2.audioEffectMask, 28);
  assert.strictEqual(parsedSf2.hifi, true);

  // 4. End-to-end VivoTwsManager upgrades plain "vivo TWS 5" BT name via 0x821B + 0x821D
  const sentFrames = [];
  let mockTransport = null;
  class MockRfcomm extends EventEmitter {
    async connect() {
      mockTransport = this;
      this.emit('connected');
    }
    send(buf) {
      const dec = new twsProto.GaiaDecoder();
      for (const fr of dec.offer(buf)) sentFrames.push(fr);
    }
    close() {
      this.emit('close', { reason: 'local' });
    }
  }
  const mgr = new VivoTwsManager({ rfcommFactory: () => new MockRfcomm() });
  await mgr.connect({ mac: 'AA:BB:CC:DD:EE:99', name: 'vivo TWS 5', brand: 'vivo' });
  assert.strictEqual(mgr.getStatus().eqOptions.some((x) => x.code === 11), false);

  mockTransport.emit(
    'data',
    twsProto.buildFrame(
      4,
      twsProto.VIVO_VENDOR,
      twsProto.CMD.REPORT_MODEL,
      Buffer.concat([Buffer.from([0, platBuf.length]), platBuf, Buffer.from([projBuf.length]), projBuf])
    )
  );
  mockTransport.emit(
    'data',
    twsProto.buildFrame(4, twsProto.VIVO_VENDOR, twsProto.CMD.REPORT_SUPPORT_FEATURES_V2, Buffer.from([0, 3, 28, 15, 1]))
  );
  const stUp = mgr.getStatus();
  assert.strictEqual(stUp.device.canonicalModel, 'vivo TWS 5 Hi-Fi');
  assert.strictEqual(stUp.isHiFi, true);
  assert.strictEqual(stUp.hardwareProject, 'DPD2523AB');
  assert.strictEqual(stUp.audioEffectMask, 28);
  assert.ok(stUp.eqOptions.some((x) => x.code === 11 && x.label === '至臻大师'));

  mgr.setEq(0x0b);
  const eqCmd = sentFrames.find((f) => f.command === twsProto.CMD.SET_AUDIO_EFFECT);
  assert.ok(eqCmd && eqCmd.payload.length === 1 && eqCmd.payload[0] === 0x0b);
  mockTransport.emit('data', twsProto.buildFrame(4, twsProto.VIVO_VENDOR, twsProto.CMD.ACK_AUDIO_EFFECT, Buffer.from([0, 0x0b])));
  assert.strictEqual(mgr.getStatus().eqMode, 11);
  mgr.stop();

  // 5. Demo API round-trip for vivo TWS 5 Hi-Fi（演示）
  const app = createAppServer({ callbackPort: 0 });
  const port = await listenWithRetry(app.server, 0);
  const postJson = (p, body) =>
    new Promise((resolve, reject) => {
      const data = JSON.stringify(body || {});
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
  try {
    const conn = await postJson('/api/tws/connect', { demo: true, name: 'vivo TWS 5 Hi-Fi（演示）' });
    assert.strictEqual(conn.statusCode, 200);
    assert.strictEqual(conn.data.tws.isHiFi, true);
    assert.ok(conn.data.tws.eqOptions.some((x) => x.code === 11 && x.label === '至臻大师'));
    const eqRes = await postJson('/api/tws/eq', { code: 11 });
    assert.strictEqual(eqRes.statusCode, 200);
    let stRes = null;
    for (let i = 0; i < 20; i += 1) {
      await new Promise((r) => setTimeout(r, 80));
      stRes = await new Promise((resolve, reject) => {
        http.get({ hostname: '127.0.0.1', port, path: '/api/tws/status' }, (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve(JSON.parse(raw)));
        }).on('error', reject);
      });
      if (stRes.tws.hardwareProject === 'DPD2523AB' && stRes.tws.eqMode === 11) break;
    }
    assert.strictEqual(stRes.tws.eqMode, 11);
    assert.strictEqual(stRes.tws.hardwareProject, 'DPD2523AB');
  } finally {
    app.vivoTws.stop();
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
}

async function testOfflineWirelessAdbAutoCleanupAndAutoDisconnect() {
  const { AdbManager } = require('../src/adb-manager');
  const adb = new AdbManager('mock-adb');
  const calls = [];
  const cleaned = [];
  adb.on('offline-wireless-cleaned', (s) => cleaned.push(s));

  adb.runAdb = async (args) => {
    calls.push(args);
    if (args[0] === 'devices') {
      return {
        stdout: [
          'List of devices attached',
          '192.168.1.50:5555\toffline\tproduct:PD2400 model:V2400 device:PD2400',
          '192.168.1.60:5555\tdevice\tproduct:PD2401 model:V2401 device:PD2401',
          'USB123456\toffline\tproduct:PD2402 model:V2402 device:PD2402',
        ].join('\n'),
      };
    }
    if (args[0] === 'disconnect') {
      return { stdout: `disconnected ${args[1]}\n` };
    }
    return { stdout: '' };
  };

  const list = await adb.listDevices({ quick: true });
  assert.deepStrictEqual(cleaned, ['192.168.1.50:5555']);
  assert.ok(calls.some((c) => c[0] === 'disconnect' && c[1] === '192.168.1.50:5555'));
  assert.ok(!calls.some((c) => c[0] === 'disconnect' && c[1] === 'USB123456'));
  assert.strictEqual(list.some((d) => d.serial === '192.168.1.50:5555'), false);
  assert.strictEqual(list.some((d) => d.serial === '192.168.1.60:5555' && d.state === 'device'), true);
  assert.strictEqual(list.some((d) => d.serial === 'USB123456' && d.state === 'offline'), true);

  // Server auto-disconnects a dropped wireless ADB slot when it goes offline
  const app = createAppServer({ callbackPort: 0 });
  const port = await listenWithRetry(app.server, 0);
  try {
    const serverCalls = [];
    app.adbManager.runAdb = async (args) => {
      serverCalls.push(args);
      if (args[0] === 'devices') {
        return {
          stdout: [
            'List of devices attached',
            '192.168.1.60:5555\toffline\tproduct:PD2401 model:V2401 device:PD2401',
          ].join('\n'),
        };
      }
      return { stdout: `disconnected ${args[1] || ''}\n` };
    };
    const slot = 'phone';
    const conn = app.registry.get(slot);
    conn.status = 'connected';
    conn.mode = 'adb';
    conn.serial = '192.168.1.60:5555';
    conn.hardwareId = 'HW-WL-60';
    conn.deviceInfo = { mobileDeviceName: 'WirelessPhone', hardwareId: 'HW-WL-60' };
    let disconnectedCount = 0;
    conn.disconnect = async () => {
      disconnectedCount += 1;
      conn.status = 'disconnected';
      conn.serial = '';
    };

    const res = await new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port, path: '/api/usb/devices' }, (r) => {
        let raw = '';
        r.on('data', (c) => (raw += c));
        r.on('end', () => resolve({ statusCode: r.statusCode, data: JSON.parse(raw) }));
      }).on('error', reject);
    });
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.data.devices.length, 0);
    assert.ok(serverCalls.some((c) => c[0] === 'disconnect' && c[1] === '192.168.1.60:5555'));
    assert.strictEqual(disconnectedCount, 1);
    assert.strictEqual(conn.status, 'disconnected');

    // Auto disconnect all wireless ADB on app exit (leaves USB devices untouched)
    const exitCalls = [];
    const exitMgr = new AdbManager();
    exitMgr.runAdb = async (args) => {
      exitCalls.push(args);
      if (args[0] === 'devices') {
        return {
          stdout: [
            'List of devices attached',
            '192.168.1.88:5555\tdevice',
            'adb-xyz-123._adb-tls-connect._tcp\tdevice',
            'VIVOUSB123\tdevice',
            '',
          ].join('\n'),
          stderr: '',
        };
      }
      return { stdout: `disconnected ${args[1]}`, stderr: '' };
    };
    const exitRes = await exitMgr.disconnectAllWireless({
      serials: ['192.168.1.88:5555', 'VIVOUSB999', '192.168.1.99:41234'],
      includeLiveDevices: true,
    });
    assert.strictEqual(exitRes.ok, true);
    assert.deepStrictEqual(
      exitRes.disconnected.sort(),
      ['192.168.1.88:5555', '192.168.1.99:41234', 'adb-xyz-123._adb-tls-connect._tcp'].sort()
    );
    assert.deepStrictEqual(exitRes.failed, []);
    const discArgs = exitCalls.filter((a) => a[0] === 'disconnect').map((a) => a[1]).sort();
    assert.deepStrictEqual(discArgs, ['192.168.1.88:5555', '192.168.1.99:41234', 'adb-xyz-123._adb-tls-connect._tcp'].sort());

    const serverExitCalls = [];
    app.adbManager.runAdb = async (args) => {
      serverExitCalls.push(args);
      if (args[0] === 'devices') return { stdout: 'List of devices attached\nVIVOUSB123\tdevice\n', stderr: '' };
      return { stdout: `disconnected ${args[1]}`, stderr: '' };
    };
    app.adbBindings.set('phone', { serial: '192.168.1.77:5555', hardwareId: 'HW-77' });
    app.adbBindings.set('pad', { serial: 'VIVOUSB123', hardwareId: 'HW-USB' });
    const appExitRes = await app.disconnectWirelessAdbOnExit({ timeoutMs: 2000 });
    assert.deepStrictEqual(appExitRes.disconnected, ['192.168.1.77:5555']);
    assert.strictEqual(app.adbBindings.size, 0);
    assert.ok(!serverExitCalls.some((a) => a[0] === 'disconnect' && a[1] === 'VIVOUSB123'));

    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
    const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
    assert.ok(mainSrc.includes('runtime.disconnectWirelessAdbOnExit'), 'electron/main.js before-quit must call disconnectWirelessAdbOnExit');
    assert.ok(serverSrc.includes('await disconnectWirelessAdbOnExit('), 'src/server.js shutdown must call disconnectWirelessAdbOnExit');
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
}

async function testVdfsManagerIpcLifecycleAndHomepageButton() {
  const { PcsuiteCallbackServer } = require('../src/callback-server');
  const { VdfsManager } = require('../src/vdfs-manager');
  const { KeyMouseManager } = require('../src/keymouse-manager');
  const { SimpleWebSocket } = require('../src/ws-client');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-vdfs-test-'));
  let cbPort = 0;
  const sentWsToDevice = [];
  const mockConn = {
    status: 'connected',
    mode: 'usb',
    ip: '127.0.0.1',
    port: 10380,
    connectedDeviceId: 'BLE-PHONE-1',
    deviceInfo: {
      mobileDeviceId: 'BLE-PHONE-1',
      phoneBleId: 'BLE-PHONE-1',
      cloudDeviceId: 'CLOUD-PHONE-1',
      mobileDeviceName: 'Test vivo X300',
      deviceType: 'phone',
    },
    sendWsMessage: (msg) => sentWsToDevice.push(msg),
  };

  let fakeClientWs = null;
  let spawnedClientArgs = null;
  let receivedConnectedRpc = null;
  let receivedConnectedRpcCount = 0;
  let receivedStartupParams = null;
  let receivedNotifyConnState = null;
  let receivedDisconnectedMsg = null;
  let queryConnStateReceipt = null;
  let recvCloudForwardMsg = null;
  let recvCloudForwardName = '';

  const vdfs = new VdfsManager({
    connectors: { phone: mockConn },
    accountManager: { getRawAccount: () => ({ openId: 'oid-test', token: 'tok-secret', nickName: 'tester' }) },
    vdfsDir: tmpDir,
    desPath: path.join(tmpDir, 'mount'),
    checkDriverFn: async () => ({ checked: true, installed: true, running: true, message: 'Dokan2 驱动运行中' }),
    spawnFn: (exe, args) => {
      const ee = new (require('events'))();
      ee.kill = () => {
        if (fakeClientWs) fakeClientWs.close(1000);
        ee.emit('exit', 0);
      };
      if (args.includes('--removeDomain')) {
        process.nextTick(() => ee.emit('exit', 0));
        return ee;
      }
      if (exe.endsWith('vdfs.exe')) {
        spawnedClientArgs = [...args];
        process.nextTick(() => {
          fakeClientWs = new SimpleWebSocket(`ws://127.0.0.1:${cbPort}/vdfsClient?hashId=vdfsClient`);
          fakeClientWs.on('message', (txt) => {
            if (typeof txt !== 'string') return;
            if (txt.startsWith('command:')) {
              const pkt = JSON.parse(txt.slice('command:'.length));
              if (pkt.name === 'on_mobile_device_connected') {
                receivedConnectedRpcCount += 1;
                receivedConnectedRpc = JSON.parse(pkt.payload);
                fakeClientWs.send(`receipt:${JSON.stringify({ msgId: pkt.msgId, payload: JSON.stringify({ code: 0 }) })}`);
              }
            } else if (txt.startsWith('receipt:')) {
              const pkt = JSON.parse(txt.slice('receipt:'.length));
              if (pkt.msgId === 'qcs-1') queryConnStateReceipt = JSON.parse(pkt.payload);
            } else if (txt.startsWith('msg:')) {
              const pkt = JSON.parse(txt.slice('msg:'.length));
              if (pkt.name === 'on_startup_paraments') {
                receivedStartupParams = JSON.parse(pkt.payload);
              } else if (pkt.name === 'notifyConnectionState') {
                receivedNotifyConnState = JSON.parse(pkt.payload);
              } else if (pkt.name === 'on_mobile_device_disconnected') {
                receivedDisconnectedMsg = JSON.parse(pkt.payload);
              } else if (pkt.name === 'recvCloudForward') {
                recvCloudForwardName = pkt.name;
                recvCloudForwardMsg = JSON.parse(pkt.payload);
              }
            }
          });
        });
      }
      return ee;
    },
  });
  vdfs.clientExePath = path.join(tmpDir, 'vdfs.exe');

  const km = new KeyMouseManager({ connectors: { phone: mockConn }, vdfsManager: vdfs });

  const app = createAppServer({ callbackPort: 0, vdfsManager: vdfs });
  await app.callbackServer.start();
  cbPort = app.callbackServer.port;
  const httpPort = await listenWithRetry(app.server, 0);
  const reqJson = (method, p, body) =>
    new Promise((resolve, reject) => {
      const payload = body ? JSON.stringify(body) : '';
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: httpPort,
          path: p,
          method,
          headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(raw) }));
        }
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });

  try {
    app.registry.connectors.phone.status = 'connected';
    app.registry.connectors.phone.mode = 'usb';
    app.registry.connectors.phone.port = 10380;
    app.registry.connectors.phone.deviceInfo = mockConn.deviceInfo;

    const st0 = await reqJson('GET', '/api/vdfs/status?refresh=1');
    assert.strictEqual(st0.statusCode, 200);
    assert.strictEqual(st0.data.vdfs.driver.running, true);

    const startRes = await reqJson('POST', '/api/vdfs/start', { slot: 'phone' });
    assert.strictEqual(startRes.statusCode, 200);
    assert.strictEqual(startRes.data.vdfs.slots.phone.active, true);

    // Verify official --appID vdfsClient & on_startup_paraments
    const appIdIdx = spawnedClientArgs.indexOf('--appID');
    assert.ok(appIdIdx >= 0 && spawnedClientArgs[appIdIdx + 1] === 'vdfsClient');
    assert.ok(receivedStartupParams, 'on_startup_paraments must be sent');
    assert.strictEqual(receivedStartupParams.pcDeviceId.length, 6);
    assert.strictEqual(receivedStartupParams.key.length, 32);
    assert.strictEqual(receivedStartupParams.iv.length, 16);
    assert.strictEqual(receivedStartupParams.vdfsPath, path.join(tmpDir, 'mount'));
    assert.strictEqual(receivedStartupParams.farway.url, 'https://x-trans.vivo.com/');
    assert.strictEqual(receivedStartupParams.farway.openid, 'oid-test');
    assert.strictEqual(receivedStartupParams.farway.cloudHttpToken, 'tok-secret');
    assert.ok(receivedStartupParams.farway.cloudDeviceId.length > 0);

    // Verify official Near on_mobile_device_connected schema
    assert.ok(receivedConnectedRpc);
    assert.strictEqual(receivedConnectedRpc.mobileDeviceInfo.type, 'phone');
    assert.strictEqual(receivedConnectedRpc.mobileDeviceInfo.key.length, 32);
    assert.strictEqual(receivedConnectedRpc.mobileDeviceInfo.iv.length, 16);
    assert.strictEqual(receivedConnectedRpc.mobileDeviceInfo.mobileDeviceIp, '127.0.0.1');
    assert.strictEqual(receivedConnectedRpc.appInfo[0].port, 10382);
    assert.strictEqual(receivedConnectedRpc.appInfo[0].version, 5);

    // queryConnectionState RPC from vdfs.exe (connectFlag must be string 'USB' inside { error, errCode, data } envelope)
    fakeClientWs.send(`command:${JSON.stringify({ name: 'queryConnectionState', msgId: 'qcs-1', payload: '{}' })}`);
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(queryConnStateReceipt && queryConnStateReceipt.errCode === 0 && queryConnStateReceipt.error === '');
    assert.ok(queryConnStateReceipt.data && queryConnStateReceipt.data.phone && queryConnStateReceipt.data.phone.info);
    assert.strictEqual(queryConnStateReceipt.data.phone.info.mobileDeviceId, 'BLE-PHONE-1');
    assert.strictEqual(queryConnStateReceipt.data.phone.info.isNearConnected, true);
    assert.strictEqual(queryConnStateReceipt.data.phone.info.connectFlag, 'USB');

    // SHADOW_LIKE coordination with KeyMouseManager
    await km.handleDeviceMessage(
      'phone',
      mockConn,
      `SHADOW_LIKE:${JSON.stringify({
        type: 'startup',
        data: {
          shadowLikeEnable: true,
          mobileDeviceInfo: { mobileDeviceId: 'BLE-PHONE-1' },
          appInfo: [{ appName: 'vdfs', port: 5678, isSupported: true }],
        },
      })}`
    );
    const readyMsg = sentWsToDevice.find((m) => m.includes('"type":"ready"'));
    assert.ok(readyMsg && JSON.parse(readyMsg.slice('SHADOW_LIKE:'.length)).data.state.vdfsClient === true);

    // recvCloudForward delivery with decoded ForwardMessage { raw }
    assert.strictEqual(
      vdfs.handleCloudForwardRecv('vdfsClient', {
        raw: {
          msgName: 'vdfs_forward',
          id: 'm1',
          sourceDeviceID: 'CLOUD-PHONE-1',
          body: Buffer.from(JSON.stringify({ hello: 'cloud' }), 'utf8'),
        },
      }),
      true
    );
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(recvCloudForwardName, 'recvCloudForward');
    assert.strictEqual(recvCloudForwardMsg.msgName, 'vdfs_forward');
    assert.strictEqual(recvCloudForwardMsg.body, JSON.stringify({ hello: 'cloud' }));

    const stopRes = await reqJson('POST', '/api/vdfs/stop', { slot: 'phone' });
    assert.strictEqual(stopRes.statusCode, 200);
    assert.strictEqual(stopRes.data.vdfs.slots.phone.active, false);
    assert.ok(receivedDisconnectedMsg && receivedDisconnectedMsg.mobileDeviceId === 'BLE-PHONE-1');

    // Cloud-only VDFS start: must NOT invoke command:on_mobile_device_connected
    app.registry.connectors.phone.status = 'disconnected';
    mockConn.status = 'disconnected';
    receivedConnectedRpcCount = 0;
    receivedNotifyConnState = null;
    app.cloudManager.peers.set('CLOUD-PHONE-1', {
      cloudDeviceId: 'CLOUD-PHONE-1',
      mobileDeviceId: '31636231',
      deviceName: 'Cloud vivo X300',
      deviceType: 'phone',
      status: 'connected',
      extra_data: { appInfo: [{ appName: 'vdfs', isSupported: true, port: 5678, version: 5 }] },
    });
    const cloudStartRes = await vdfs.start('phone', null, { cloudDeviceId: 'CLOUD-PHONE-1', settleMs: 20 });
    assert.strictEqual(cloudStartRes.slots.phone.active, true);
    assert.strictEqual(cloudStartRes.slots.phone.transport, 'cloud');
    assert.strictEqual(receivedConnectedRpcCount, 0, 'cloud-only VDFS must not send on_mobile_device_connected');
    assert.ok(receivedNotifyConnState && receivedNotifyConnState.phone && receivedNotifyConnState.phone.info);
    assert.strictEqual(receivedNotifyConnState.phone.info.connectFlag, 'CLOUD');
    assert.strictEqual(receivedNotifyConnState.phone.info.isCloudConnected, true);
    assert.strictEqual(receivedNotifyConnState.phone.info.isNearConnected, false);
    await vdfs.stop('phone');

    // Verify Homepage hero button placement next to PC Mode and KeyMouse
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const heroActionsMatch = html.match(/<div class="hero-actions">([\s\S]*?)<\/div>/);
    assert.ok(heroActionsMatch, 'hero-actions block must exist');
    const ha = heroActionsMatch[1];
    assert.ok(ha.includes('id="heroPcModeBtn"'));
    assert.ok(ha.includes('id="heroKeyMouseBtn"'));
    assert.ok(ha.includes('id="heroVdfsBtn"'));
    assert.ok(ha.includes('虚拟磁盘'));
  } finally {
    if (fakeClientWs) fakeClientWs.close(1000);
    await vdfs.stopAll({ unmount: false });
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testCloudProtoAndCloudConnectEndToEnd() {
  const crypto = require('crypto');
  const proto = require('../src/cloud-proto');
  const { CloudConnectManager, CLOUD_MODULES } = require('../src/cloud-connect');
  const { SimpleWebSocket } = require('../src/ws-client');

  // 1. Round-trip every protobuf message type including >32-bit uint64 traffic values
  const regReq = proto.decodeRegisterRequest(proto.encodeRegisterRequest({ token: 'tok', userID: 'uid', deviceID: 'pc1' }));
  assert.deepStrictEqual(regReq, { token: 'tok', userID: 'uid', deviceID: 'pc1' });

  const regRes = proto.decodeRegisterResponse(proto.encodeRegisterResponse({ code: proto.ResultCode.Ok, message: 'ok' }));
  assert.deepStrictEqual(regRes, { code: 200, message: 'ok' });

  const devReq = proto.decodeDevConnectRequest(
    proto.encodeDevConnectRequest({
      fromDeviceID: 'pc1',
      toDeviceID: 'phone-cloud-1',
      timeout: 15,
      sessionID: 'sess-1',
      transtype: proto.TransferType.WebSocket,
      fromDeviceType: proto.DeviceType.PC,
    })
  );
  assert.strictEqual(devReq.toDeviceID, 'phone-cloud-1');
  assert.strictEqual(devReq.fromDeviceType, proto.DeviceType.PC);

  const devRes = proto.decodeDevConnectResponse(
    proto.encodeDevConnectResponse({
      code: proto.ResultCode.Ok,
      message: 'ready',
      fromDeviceID: 'pc1',
      toDeviceID: 'phone-cloud-1',
      sessionID: 'sess-1',
      supportTranstypes: [proto.TransferType.WebSocket, proto.TransferType.DataChannel],
    })
  );
  assert.deepStrictEqual(devRes.supportTranstypes, [0, 1]);

  const dcReq = proto.decodeDevDisconnectRequest(proto.encodeDevDisconnectRequest({ code: 1, fromDeviceID: 'pc1', toDeviceID: 'p1' }));
  assert.strictEqual(dcReq.code, 1);

  const dcRes = proto.decodeDevDisconnectResponse(proto.encodeDevDisconnectResponse({ code: 200, message: 'bye', fromDeviceID: 'pc1', toDeviceID: 'p1' }));
  assert.strictEqual(dcRes.code, 200);

  const qcReq = proto.decodeQueryCDeviceRequest(proto.encodeQueryCDeviceRequest({ deviceID: 'pc1' }));
  assert.strictEqual(qcReq.deviceID, 'pc1');

  const qcRes = proto.decodeQueryCDeviceResponse(proto.encodeQueryCDeviceResponse({ code: 200, deviceID: 'pc1', deviceIDs: ['p1', 'pad1'] }));
  assert.deepStrictEqual(qcRes.deviceIDs, ['p1', 'pad1']);

  const bigUsed = 10737418240; // 10 GiB (>32-bit)
  const bigTotal = 53687091200; // 50 GiB
  const tfReq = proto.decodeQueryTrafficRequest(proto.encodeQueryTrafficRequest({ userID: 'uid', module: 'vdfs' }));
  assert.deepStrictEqual(tfReq, { userID: 'uid', module: 'vdfs' });
  const tfRes = proto.decodeQueryTrafficResponse(
    proto.encodeQueryTrafficResponse({ code: 200, module: 'vdfs', used: bigUsed, total: bigTotal, fileTotal: 5368709120 })
  );
  assert.strictEqual(tfRes.used, bigUsed);
  assert.strictEqual(tfRes.total, bigTotal);
  assert.strictEqual(tfRes.fileTotal, 5368709120);

  const notif = proto.decodeNotification(proto.encodeNotification({ code: 1011, message: 'drop', fromDeviceID: 'pc1', toDeviceID: 'p1', disconnectCode: 9 }));
  assert.strictEqual(notif.disconnectCode, 9);

  const tNotif = proto.decodeTrafficNotification(proto.encodeTrafficNotification({ code: 1031, message: 'low', module: 'vdfs', used: bigUsed, total: bigTotal, fileTotal: 1024 }));
  assert.strictEqual(tNotif.code, 1031);

  const fwd = proto.decodeForwardMessage(
    proto.encodeForwardMessage({
      version: '1',
      id: 'id-1',
      sourceDeviceID: 'pc1',
      targetDeviceID: 'p1',
      trafficControl: 1,
      msgName: 'HandShake_Request',
      msgType: 'byte',
      sessionID: 's1',
      sourceModule: CLOUD_MODULES.CONNECT_PC,
      targetModule: CLOUD_MODULES.CONNECT_MOBILE,
      priorityLevel: 2,
      injectData: 'inj',
      params: '{"msgId":"m1"}',
      body: Buffer.from('hello-proto', 'utf8'),
    })
  );
  assert.strictEqual(fwd.body.toString('utf8'), 'hello-proto');
  assert.strictEqual(fwd.trafficControl, 1);

  // 2. End-to-end mock binary WebSocket gateway speaking official MessageBase protobuf
  function sendServerBinFrame(socket, payloadBuf) {
    const len = payloadBuf.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x82, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x82;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x82;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    socket.write(Buffer.concat([header, payloadBuf]));
  }

  let gotVdfsForward = null;
  let gotHandshake = false;
  const mockSrv = http.createServer();
  mockSrv.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(
      ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${accept}`, '', ''].join('\r\n')
    );
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        const maskLen = masked ? 4 : 0;
        if (buf.length < off + maskLen + len) return;
        const mask = masked ? buf.subarray(off, off + 4) : null;
        off += maskLen;
        const payload = Buffer.from(buf.subarray(off, off + len));
        buf = buf.subarray(off + len);
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        if (opcode === 0x8) { socket.end(); return; }
        if (opcode !== 0x2) continue;

        const msg = proto.unwrapMessage(payload);
        if (msg.type === proto.MessageType.REGISTER_REQUEST) {
          sendServerBinFrame(socket, proto.wrapMessage(proto.MessageType.REGISTER_RESPONSE, proto.encodeRegisterResponse({ code: 200, message: 'ok' })));
        } else if (msg.type === proto.MessageType.PING) {
          sendServerBinFrame(socket, proto.wrapMessage(proto.MessageType.PONG));
        } else if (msg.type === proto.MessageType.QCDEVICES_REQUEST) {
          sendServerBinFrame(socket, proto.wrapMessage(proto.MessageType.QCDEVICES_RESPONSE, proto.encodeQueryCDeviceResponse({ code: 200, deviceID: 'pc1', deviceIDs: ['cloud-phone-9'] })));
        } else if (msg.type === proto.MessageType.QUERY_TRAFFIC_REQUEST) {
          sendServerBinFrame(socket, proto.wrapMessage(proto.MessageType.QUERY_TRAFFIC_RESPONSE, proto.encodeQueryTrafficResponse({ code: 200, module: 'vdfs', used: bigUsed, total: bigTotal, fileTotal: 5368709120 })));
        } else if (msg.type === proto.MessageType.DEVCONNECT_REQUEST) {
          const r = proto.decodeDevConnectRequest(msg.data);
          // Simulate VPush wake intermediate response followed by Ok
          sendServerBinFrame(socket, proto.wrapMessage(proto.MessageType.DEVCONNECT_RESPONSE, proto.encodeDevConnectResponse({ code: proto.ResultCode.WaitPeerOnline, message: 'waking', fromDeviceID: r.fromDeviceID, toDeviceID: r.toDeviceID, sessionID: r.sessionID })));
          setTimeout(() => {
            sendServerBinFrame(socket, proto.wrapMessage(proto.MessageType.DEVCONNECT_RESPONSE, proto.encodeDevConnectResponse({ code: proto.ResultCode.Ok, message: 'connected', fromDeviceID: r.fromDeviceID, toDeviceID: r.toDeviceID, sessionID: r.sessionID, supportTranstypes: [0] })));
          }, 30);
        } else if (msg.type === proto.MessageType.DEVDISCONNECT_REQUEST) {
          const r = proto.decodeDevDisconnectRequest(msg.data);
          sendServerBinFrame(socket, proto.wrapMessage(proto.MessageType.DEVDISCONNECT_RESPONSE, proto.encodeDevDisconnectResponse({ code: 200, message: 'ok', fromDeviceID: r.fromDeviceID, toDeviceID: r.toDeviceID })));
        } else if (msg.type === proto.MessageType.FORWARD_MESSAGE) {
          const f = proto.decodeForwardMessage(msg.data);
          const p = JSON.parse(f.params || '{}');
          if (f.msgName === 'HandShake_Request') {
            gotHandshake = true;
            sendServerBinFrame(
              socket,
              proto.wrapMessage(
                proto.MessageType.FORWARD_MESSAGE,
                proto.encodeForwardMessage({
                  sourceDeviceID: f.targetDeviceID,
                  targetDeviceID: f.sourceDeviceID,
                  msgName: 'HandShake_Response',
                  msgType: 'byte',
                  sourceModule: CLOUD_MODULES.HANDSHAKE_MOBILE,
                  targetModule: CLOUD_MODULES.CONNECT_PC,
                  params: JSON.stringify({ msgId: p.msgId, code: 200 }),
                  body: Buffer.from(JSON.stringify({ mobileDeviceName: 'Cloud X300', mobileDeviceId: 'MOB-9', deviceType: 'phone' }), 'utf8'),
                })
              )
            );
          } else if (f.msgName === '/version') {
            sendServerBinFrame(
              socket,
              proto.wrapMessage(
                proto.MessageType.FORWARD_MESSAGE,
                proto.encodeForwardMessage({
                  sourceDeviceID: f.targetDeviceID,
                  targetDeviceID: f.sourceDeviceID,
                  msgName: '/version',
                  sourceModule: CLOUD_MODULES.CONNECT_MOBILE,
                  targetModule: CLOUD_MODULES.CONNECT_PC,
                  params: JSON.stringify({ msgId: p.msgId, code: 200 }),
                  body: Buffer.from(JSON.stringify({ pcSuiteVersionCode: 72002 }), 'utf8'),
                })
              )
            );
          } else if (f.msgName === '/base-info' || f.msgName === '/baseinfo') {
            sendServerBinFrame(
              socket,
              proto.wrapMessage(
                proto.MessageType.FORWARD_MESSAGE,
                proto.encodeForwardMessage({
                  sourceDeviceID: f.targetDeviceID,
                  targetDeviceID: f.sourceDeviceID,
                  msgName: f.msgName,
                  sourceModule: CLOUD_MODULES.CONNECT_MOBILE,
                  targetModule: CLOUD_MODULES.CONNECT_PC,
                  params: JSON.stringify({ msgId: p.msgId, code: 200 }),
                  body: Buffer.from(JSON.stringify({
                    ok: true,
                    model: 'X300',
                    availableByte: 274889056256,
                    totalStorage: '512',
                    mobileBrand: 'vivo',
                    androidVersion: '17',
                  }), 'utf8'),
                })
              )
            );
          } else if (f.targetModule === CLOUD_MODULES.VDFS_CLIENT_MOBILE) {
            gotVdfsForward = f;
            sendServerBinFrame(
              socket,
              proto.wrapMessage(
                proto.MessageType.FORWARD_MESSAGE,
                proto.encodeForwardMessage({
                  sourceDeviceID: f.targetDeviceID,
                  targetDeviceID: f.sourceDeviceID,
                  msgName: 'vdfs_reply',
                  sourceModule: CLOUD_MODULES.VDFS_CLIENT_MOBILE,
                  targetModule: CLOUD_MODULES.VDFS_CLIENT_PC,
                  params: JSON.stringify({ cmd: 'pong' }),
                  body: Buffer.from(JSON.stringify({ vdfsOk: true }), 'utf8'),
                })
              )
            );
          }
        }
      }
    });
  });

  await new Promise((r) => mockSrv.listen(0, '127.0.0.1', r));
  const wsPort = mockSrv.address().port;
  const tmpStore = path.join(os.tmpdir(), `vivo-cloud-test-${Date.now()}.json`);
  const mockAcct = {
    getRawAccount: () => ({ openId: 'OPEN-1', token: 'TOK-1', phone: '138****0000' }),
    getPublicAccount: () => ({ loggedIn: true, openId: 'OPEN-1', phone: '138****0000' }),
  };

  const cloud = new CloudConnectManager({
    accountManager: mockAcct,
    pcDeviceId: 'PC-TEST-1',
    wsUrl: `ws://127.0.0.1:${wsPort}/trans/v2/ws`,
    pingIntervalMs: 500,
    storePath: tmpStore,
    wsFactory: (u, opts) => new SimpleWebSocket(u, [], { rejectUnauthorized: false, ...opts }),
  });

  const app = createAppServer({ callbackPort: 0, accountManager: mockAcct, cloudManager: cloud });
  const httpPort = await listenWithRetry(app.server, 0);
  const callApi = (method, p, body) =>
    new Promise((resolve, reject) => {
      const payload = body ? JSON.stringify(body) : '';
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: httpPort,
          path: p,
          method,
          headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(raw) }));
        }
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });

  try {
    const connWs = await callApi('POST', '/api/cloud/connect-ws', {});
    assert.strictEqual(connWs.statusCode, 200);
    assert.strictEqual(connWs.data.cloud.wsConnected, true);

    const tf = await callApi('GET', '/api/cloud/traffic?module=vdfs');
    assert.strictEqual(tf.statusCode, 200);
    assert.strictEqual(tf.data.traffic.used, bigUsed);

    const devs = await callApi('GET', '/api/cloud/devices');
    assert.strictEqual(devs.statusCode, 200);
    assert.deepStrictEqual(devs.data.remoteDeviceIds, ['cloud-phone-9']);

    const peerRes = await callApi('POST', '/api/cloud/connect-device', { cloudDeviceId: 'cloud-phone-9' });
    assert.strictEqual(peerRes.statusCode, 200);
    assert.strictEqual(gotHandshake, true);
    assert.strictEqual(peerRes.data.peer.deviceName, 'Cloud X300');
    assert.strictEqual(peerRes.data.peer.mobileDeviceId, 'MOB-9');
    assert.strictEqual(peerRes.data.peer.deviceInfo.totalByte, 512 * 1024 * 1024 * 1024);

    const probe = await callApi('POST', '/api/cloud/probe', { cloudDeviceId: 'cloud-phone-9', router: '/baseinfo' });
    assert.strictEqual(probe.statusCode, 200);
    assert.deepStrictEqual(probe.data.result.data, {
      ok: true,
      model: 'X300',
      availableByte: 274889056256,
      totalStorage: '512',
      mobileBrand: 'vivo',
      androidVersion: '17',
    });

    // VdfsClientCloudMC forwarding bridge round-trip
    let receivedBridge = null;
    cloud.once('vdfs-forward', (evt) => { receivedBridge = evt; });
    assert.strictEqual(cloud.sendVdfsForward('vdfsClient', 'MOB-9', { msgName: 'vdfs_ping' }, { seq: 7 }), true);
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(gotVdfsForward && gotVdfsForward.targetModule === CLOUD_MODULES.VDFS_CLIENT_MOBILE);
    assert.ok(receivedBridge && receivedBridge.role === 'vdfsClient' && receivedBridge.msgData.vdfsOk === true);

    // Wait for at least 1 PING -> PONG heartbeat
    await new Promise((r) => setTimeout(r, 600));
    assert.ok(cloud.getStatus().pingCount >= 1);

    const dcDev = await callApi('POST', '/api/cloud/disconnect-device', { cloudDeviceId: 'cloud-phone-9' });
    assert.strictEqual(dcDev.statusCode, 200);
    assert.strictEqual(dcDev.data.cloud.peers.length, 0);

    const dcWs = await callApi('POST', '/api/cloud/disconnect-ws', {});
    assert.strictEqual(dcWs.statusCode, 200);
    assert.strictEqual(dcWs.data.cloud.wsConnected, false);

    // Verify LAN/BLE short IDs (6-char hex / short numeric) are rejected and legacy duplicates are auto-pruned on load
    const realCid = '5e1769a0784cae14610eba793562911d9901f2c3563015bcfb65f70cea342194';
    assert.strictEqual(cloud.rememberDevice({ cloudDeviceId: '1cb13e', deviceName: 'vivo X300 Pro', deviceType: 'phone' }), null);
    assert.strictEqual(cloud.rememberDevice({ cloudDeviceId: 'f8f744', deviceName: 'iQOO Pad5 Pro', deviceType: 'pad' }), null);
    assert.strictEqual(cloud.rememberDevice({ cloudDeviceId: '31636231', deviceName: 'vivo X300 Pro', deviceType: 'phone' }), null);
    const dedupStore = path.join(os.tmpdir(), `vivo-cloud-dedup-${Date.now()}.json`);
    try {
      fs.writeFileSync(dedupStore, JSON.stringify([
        { cloudDeviceId: '1cb13e', deviceName: 'vivo X300 Pro', deviceType: 'phone' },
        { cloudDeviceId: 'f8f744', deviceName: 'iQOO Pad5 Pro', deviceType: 'pad' },
        { cloudDeviceId: '31636231', deviceName: 'vivo X300 Pro', deviceType: 'phone' },
        { cloudDeviceId: realCid, deviceName: 'vivo X300 Pro', deviceType: 'phone' },
      ]), 'utf8');
      const dedupCloud = new CloudConnectManager({ accountManager: mockAcct, storePath: dedupStore });
      assert.strictEqual(dedupCloud.knownDevices.has('1cb13e'), false);
      assert.strictEqual(dedupCloud.knownDevices.has('f8f744'), false);
      assert.strictEqual(dedupCloud.knownDevices.has('31636231'), false);
      assert.strictEqual(dedupCloud.knownDevices.has(realCid), true);
      const persisted = JSON.parse(fs.readFileSync(dedupStore, 'utf8'));
      assert.strictEqual(persisted.length, 1);
      assert.strictEqual(persisted[0].cloudDeviceId, realCid);
    } finally {
      try { fs.unlinkSync(dedupStore); } catch (_) {}
    }

    // Also verify useLegacyRegister: true still completes REGISTER_REQUEST -> REGISTER_RESPONSE
    const legacyCloud = new CloudConnectManager({
      accountManager: mockAcct,
      pcDeviceId: 'PC-TEST-LEGACY',
      wsUrl: `ws://127.0.0.1:${wsPort}/trans/v2/ws`,
      useLegacyRegister: true,
      storePath: tmpStore,
      wsFactory: (u, opts) => new SimpleWebSocket(u, [], { rejectUnauthorized: false, ...opts }),
    });
    const legacySt = await legacyCloud.connectWs();
    assert.strictEqual(legacySt.wsConnected, true);
    legacyCloud.disconnectWs();
  } finally {
    cloud.disconnectWs();
    if (typeof mockSrv.closeAllConnections === 'function') mockSrv.closeAllConnections();
    await new Promise((r) => mockSrv.close(r));
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    if (fs.existsSync(tmpStore)) fs.rmSync(tmpStore, { force: true });
  }
}

async function testSidebarUnifiedTipsAndErrorToastGuards() {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

  // 1. All static sidebar .nav buttons use unified data-tip and NO native title=""
  const drawerMatch = html.match(/<aside class="drawer">([\s\S]*?)<\/aside>/);
  assert.ok(drawerMatch, 'sidebar drawer must exist');
  const navTags = drawerMatch[1].match(/<button[^>]*class="nav[^"]*"[^>]*>/g) || [];
  assert.ok(navTags.length >= 12, `expected >= 12 sidebar nav buttons, got ${navTags.length}`);
  for (const tag of navTags) {
    assert.strictEqual(/\btitle=/.test(tag), false, `sidebar nav button must not use native title: ${tag}`);
    assert.ok(/\bdata-tip="[^"]+"/.test(tag), `sidebar nav button must have data-tip: ${tag}`);
  }
  assert.ok(html.includes('data-full-name="${escapeHtml(name)}" data-tip="${escapeHtml(navTip)}"'));
  assert.ok(html.includes('data-full-name="${escapeHtml(label)}" data-tip="${escapeHtml(ebTip)}"'));

  // 2. Unified .tip CSS & initTips targeting .drawer .nav + floating capsule sidebar
  assert.ok(html.includes('.tip.show'));
  assert.ok(html.includes('.tip.tip-right'));
  assert.ok(html.includes("closest('.drawer .nav')"));
  assert.ok(html.includes('function promoteNativeTitle('));
  assert.ok(html.includes('MutationObserver'));
  assert.ok(html.includes("closest('[data-tip]')"));
  assert.ok(html.includes('z-index: 1500'));
  assert.ok(html.includes('class="drawer-card"'));
  assert.ok(html.includes('border-radius: 36px;'));
  assert.ok(html.includes('drawer-settings-pill'));
  assert.ok(html.includes('border-radius: 999px;'));

  // 3. Error / warn toast styling, SVG icons, showErrorToast, auto-infer variant, and live SSE error toast
  assert.ok(html.includes('<symbol id="i-error"'));
  assert.ok(html.includes('<symbol id="i-warn"'));
  assert.ok(html.includes('.toast.error'));
  assert.ok(html.includes('.toast.warn'));
  assert.ok(html.includes('function showErrorToast('));
  assert.ok(html.includes("resolvedVariant = 'error';"));
  assert.ok(html.includes("entry.level === 'error' && entry.tag !== 'API'"));

  // 4. Key feature catch blocks invoke showErrorToast
  for (const expectedMsg of [
    '刷新 ADB 设备失败',
    '近场扫描失败',
    '近场连接失败',
    '局域网连接失败',
    '断开连接失败',
    '关闭键鼠协同失败',
    '无线 ADB 配对失败',
    '切换剪贴板同步失败',
    '开启投屏失败',
    '关闭投屏失败',
    '删除文件失败',
    '文件上传失败',
    '关闭电脑模式失败',
  ]) {
    assert.ok(html.includes(`showErrorToast('${expectedMsg}'`), `missing showErrorToast for: ${expectedMsg}`);
  }
}

async function testCustomWallpaperAndWallpaperAccentExtraction() {
  const { AppPrefsStore } = require('../src/app-prefs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-wp-test-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');

  // 1. AppPrefsStore clamping & persistence
  const store = new AppPrefsStore({ configPath: prefsPath });
  const def = store.get();
  assert.strictEqual(def.wallpaperEnabled, false);
  assert.strictEqual(def.wallpaperBlur, 12);
  assert.strictEqual(def.wallpaperBrightness, 75);
  assert.strictEqual(def.wallpaperOpacity, 50);
  assert.strictEqual(def.accentSource, 'manual');
  assert.deepStrictEqual(def.wallpaperPalette, []);

  const updated = store.update({
    wallpaperFile: 'bg.png',
    wallpaperMime: 'image/png',
    wallpaperEnabled: true,
    wallpaperBlur: 99,
    wallpaperBrightness: 5,
    wallpaperOpacity: 10,
    accentSource: 'wallpaper',
    wallpaperAccent: '#1A2B3C',
    wallpaperPalette: ['#1A2B3C', 'bad', '#ff00aa', '#1a2b3c', '#00ff00', '#112233', '#445566', '#778899'],
  });
  assert.strictEqual(updated.wallpaperEnabled, true);
  assert.strictEqual(updated.wallpaperBlur, 40);
  assert.strictEqual(updated.wallpaperBrightness, 20);
  assert.strictEqual(updated.wallpaperOpacity, 25);
  assert.strictEqual(updated.accentSource, 'wallpaper');
  assert.strictEqual(updated.wallpaperAccent, '#1a2b3c');
  assert.deepStrictEqual(updated.wallpaperPalette, ['#1a2b3c', '#ff00aa', '#00ff00', '#112233', '#445566']);

  // 2. REST endpoints: POST (raw binary + JSON dataUrl), GET, prefs update, DELETE
  const app = createAppServer({ callbackPort: 0, appPrefsPath: prefsPath });
  const port = await listenWithRetry(app.server, 0);
  const rawReq = (method, p, { headers = {}, body = null } = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: p, method, headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
      });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });

  // Valid 1x1 PNG
  const pngBuf = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  try {
    // Raw binary upload
    const up1 = await rawReq('POST', '/api/app/wallpaper', {
      headers: { 'Content-Type': 'image/png', 'Content-Length': pngBuf.length },
      body: pngBuf,
    });
    assert.strictEqual(up1.status, 200);
    const up1Data = JSON.parse(up1.buf.toString('utf8'));
    assert.strictEqual(up1Data.ok, true);
    assert.strictEqual(up1Data.prefs.wallpaperEnabled, true);
    assert.strictEqual(up1Data.prefs.wallpaperMime, 'image/png');
    assert.ok(up1Data.url.startsWith('/api/app/wallpaper?v='));

    const get1 = await rawReq('GET', '/api/app/wallpaper');
    assert.strictEqual(get1.status, 200);
    assert.strictEqual(get1.headers['content-type'], 'image/png');
    assert.ok(get1.buf.equals(pngBuf));

    // JSON dataUrl upload replaces file
    const firstFile = up1Data.prefs.wallpaperFile;
    const jsonPayload = Buffer.from(
      JSON.stringify({ dataUrl: `data:image/png;base64,${pngBuf.toString('base64')}`, fileName: 'custom.png' }),
      'utf8'
    );
    const up2 = await rawReq('POST', '/api/app/wallpaper', {
      headers: { 'Content-Type': 'application/json', 'Content-Length': jsonPayload.length },
      body: jsonPayload,
    });
    assert.strictEqual(up2.status, 200);
    const up2Data = JSON.parse(up2.buf.toString('utf8'));
    assert.ok(up2Data.prefs.wallpaperFile);

    // Update blur, brightness, opacity, wallpaper accent & manual accent
    const prefsBody = Buffer.from(JSON.stringify({
      wallpaperBlur: 24,
      wallpaperBrightness: 110,
      wallpaperOpacity: 42,
      manualAccent: '#ec4899',
      wallpaperAccent: '#e5c158',
      wallpaperPalette: ['#e5c158', '#4f8cff'],
      accentSource: 'wallpaper',
    }), 'utf8');
    const prefsRes = await rawReq('POST', '/api/app/prefs', {
      headers: { 'Content-Type': 'application/json', 'Content-Length': prefsBody.length },
      body: prefsBody,
    });
    assert.strictEqual(prefsRes.status, 200);
    const prefsData = JSON.parse(prefsRes.buf.toString('utf8'));
    assert.strictEqual(prefsData.prefs.wallpaperBlur, 24);
    assert.strictEqual(prefsData.prefs.wallpaperBrightness, 110);
    assert.strictEqual(prefsData.prefs.wallpaperOpacity, 42);
    assert.strictEqual(prefsData.prefs.accentSource, 'wallpaper');
    assert.ok(prefsData.prefs.wallpaperPreset);
    assert.strictEqual(prefsData.prefs.wallpaperPreset.useWallpaperAccent, true);

    // Disable wallpaper -> preserves file, snapshot preset & switches accentSource back to manual
    const activeFile = up2Data.prefs.wallpaperFile;
    const offBody = Buffer.from(JSON.stringify({ wallpaperEnabled: false }), 'utf8');
    const offRes = await rawReq('POST', '/api/app/prefs', {
      headers: { 'Content-Type': 'application/json', 'Content-Length': offBody.length },
      body: offBody,
    });
    assert.strictEqual(offRes.status, 200);
    const offData = JSON.parse(offRes.buf.toString('utf8'));
    assert.strictEqual(offData.prefs.wallpaperEnabled, false);
    assert.strictEqual(offData.prefs.wallpaperFile, activeFile);
    assert.strictEqual(offData.prefs.accentSource, 'manual');
    assert.strictEqual(offData.prefs.wallpaperPreset.file, activeFile);
    assert.strictEqual(offData.prefs.wallpaperPreset.blur, 24);
    assert.strictEqual(offData.prefs.wallpaperPreset.brightness, 110);
    assert.strictEqual(offData.prefs.wallpaperPreset.opacity, 42);
    assert.strictEqual(offData.prefs.wallpaperPreset.accent, '#e5c158');
    assert.strictEqual(offData.prefs.wallpaperPreset.useWallpaperAccent, true);

    const getWhileOff = await rawReq('GET', '/api/app/wallpaper');
    assert.strictEqual(getWhileOff.status, 200);

    // Change manual accent while wallpaper is off -> must not clobber wallpaperPreset
    const manualBody = Buffer.from(JSON.stringify({ manualAccent: '#22c55e', accentSource: 'manual' }), 'utf8');
    const manualRes = await rawReq('POST', '/api/app/prefs', {
      headers: { 'Content-Type': 'application/json', 'Content-Length': manualBody.length },
      body: manualBody,
    });
    assert.strictEqual(manualRes.status, 200);
    const manualData = JSON.parse(manualRes.buf.toString('utf8'));
    assert.strictEqual(manualData.prefs.wallpaperPreset.file, activeFile);
    assert.strictEqual(manualData.prefs.wallpaperPreset.useWallpaperAccent, true);

    // Simulate restart by reloading AppPrefsStore from disk, then re-enable wallpaper -> restores full preset
    const reloadedStore = new AppPrefsStore({ configPath: prefsPath });
    const restored = reloadedStore.update({ wallpaperEnabled: true });
    assert.strictEqual(restored.wallpaperEnabled, true);
    assert.strictEqual(restored.wallpaperFile, activeFile);
    assert.strictEqual(restored.wallpaperBlur, 24);
    assert.strictEqual(restored.wallpaperBrightness, 110);
    assert.strictEqual(restored.wallpaperOpacity, 42);
    assert.strictEqual(restored.wallpaperAccent, '#e5c158');
    assert.deepStrictEqual(restored.wallpaperPalette, ['#e5c158', '#4f8cff']);
    assert.strictEqual(restored.accentSource, 'wallpaper');

    // Delete removes file and resets prefs including wallpaperPreset
    const delRes = await rawReq('DELETE', '/api/app/wallpaper');
    assert.strictEqual(delRes.status, 200);
    const delData = JSON.parse(delRes.buf.toString('utf8'));
    assert.strictEqual(delData.prefs.wallpaperEnabled, false);
    assert.strictEqual(delData.prefs.wallpaperFile, '');
    assert.strictEqual(delData.prefs.wallpaperPreset, null);
    assert.strictEqual(delData.prefs.accentSource, 'manual');

    // Deleting wallpaper must preserve non-wallpaper accent sources (music / windows)
    await rawReq('POST', '/api/app/prefs', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accentSource: 'music' }),
    });
    const delKeepMusic = await rawReq('DELETE', '/api/app/wallpaper');
    assert.strictEqual(delKeepMusic.status, 200);
    assert.strictEqual(JSON.parse(delKeepMusic.buf.toString('utf8')).prefs.accentSource, 'music');
    await rawReq('POST', '/api/app/prefs', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accentSource: 'windows' }),
    });
    const sysAccRes = await rawReq('GET', '/api/system/accent-color');
    assert.strictEqual(sysAccRes.status, 200);
    const sysAccData = JSON.parse(sysAccRes.buf.toString('utf8'));
    assert.strictEqual(sysAccData.ok, true);
    assert.strictEqual(typeof sysAccData.supported, 'boolean');
    if (sysAccData.supported) {
      assert.match(sysAccData.color, /^#[0-9a-f]{6}$/);
    }

    const getAfterDel = await rawReq('GET', '/api/app/wallpaper');
    assert.strictEqual(getAfterDel.status, 404);
    assert.ok(firstFile);

    // 3. UI guards in public/index.html
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    for (const marker of [
      'id="appBgLayer"',
      'id="appBgImg"',
      'id="btnAccentFromWallpaper"',
      'id="wallpaperFileInput"',
      'id="wallpaperEnabledCheck"',
      'id="wallpaperBlurRange"',
      'id="wallpaperBrightnessRange"',
      'id="wallpaperOpacityRange"',
      '--wp-card-alpha',
      ':root[data-has-wallpaper="1"] .info-cell',
      ':root[data-has-wallpaper="1"] .feature-row',
      ':root[data-has-wallpaper="1"] .relay-cfg-card',
      ':root[data-has-wallpaper="1"] .relay-dev-pill',
      ':root[data-has-wallpaper="1"] .tws-dev-row',
      ':root[data-has-wallpaper="1"] .tws-mc-row',
      ':root[data-has-wallpaper="1"] .tws-hero-card',
      ':root[data-has-wallpaper="1"] .notes-col',
      ':root[data-has-wallpaper="1"] .note-card',
      '.relay-cfg-card .switch-row',
      ':root:not([data-theme="light"])[data-has-wallpaper="1"] .note-book-btn:not(.active):hover',
      ':root:not([data-theme="light"])[data-has-wallpaper="1"] .drawer button.nav',
      'id="wpExtractedPaletteRow"',
      'function extractWallpaperPalette(',
      'function useWallpaperAccent(',
      'vivo_manual_accent',
      ':root[data-has-wallpaper="1"]',
      '以自定义背景取色',
      '背景模糊度',
      '背景亮度',
    ]) {
      assert.ok(html.includes(marker), `missing wallpaper UI marker: ${marker}`);
    }
    assert.ok(!html.includes('applyWallpaperUi(next'), 'setWallpaperEnabled must unwrap res.prefs before calling applyWallpaperUi');
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testServiceManagerElevationAndAutoStartFlow() {
  const mgr = new VivoEsServiceManager('C:\\mock\\vivoesService_x64.exe');
  let online = false;
  const bridge = {
    baseUrl: 'http://127.0.0.1:9197/',
    setAuthServer: () => {},
    queryAdapter: async () =>
      online
        ? { available: true, serviceReachable: true, wlanEnable: true, bleEnable: true }
        : { available: false, serviceReachable: false, error: 'connect ECONNREFUSED' },
    sendAccountChange: async () => {},
  };

  mgr._execSc = async (args) => {
    if (args[0] === 'query') {
      return { ok: true, code: 0, stdout: 'SERVICE_NAME: vivoesService\nSTATE: 1 STOPPED\n', stderr: '', message: '' };
    }
    if (args[0] === 'start') {
      return { ok: false, code: 5, stdout: '', stderr: '[SC] StartService: OpenService FAILED 5:\nAccess is denied.\n', message: 'Access is denied' };
    }
    return { ok: false, code: 1, stdout: '', stderr: '', message: '' };
  };

  // 1. Non-elevated boot check sets needsElevation with clean Chinese explanation (no raw EACCES)
  const res1 = await mgr.ensureRunning(bridge, { allowElevation: false });
  assert.strictEqual(res1.running, false);
  assert.strictEqual(res1.needsElevation, true);
  assert.strictEqual(mgr.getStatus().serviceInstalled, true);
  assert.strictEqual(mgr.getStatus().needsElevation, true);
  assert.ok(res1.error.includes('管理员授权'));
  assert.strictEqual(res1.error.includes('EACCES'), false);

  // 2. UAC canceled returns canceled: true gracefully
  mgr._startElevated = async () => ({
    ok: false,
    canceled: true,
    error: '已取消管理员授权，点击「管理员授权启动」可再次尝试',
  });
  const resCancel = await mgr.ensureRunning(bridge, { allowElevation: true, setAutoStart: true });
  assert.strictEqual(resCancel.running, false);
  assert.strictEqual(resCancel.canceled, true);
  assert.strictEqual(resCancel.needsElevation, true);

  // 3. Elevated auto-start succeeds and flips service to running
  let capturedElevOpts = null;
  mgr._startElevated = async (opts) => {
    capturedElevOpts = opts;
    online = true;
    return { ok: true, canceled: false };
  };
  const resOk = await mgr.ensureRunning(bridge, { allowElevation: true, setAutoStart: true });
  assert.strictEqual(resOk.running, true);
  assert.strictEqual(resOk.elevated, true);
  assert.strictEqual(resOk.mode, 'external');
  assert.strictEqual(capturedElevOpts.useWindowsService, true);
  assert.strictEqual(capturedElevOpts.setAutoStart, true);
  assert.strictEqual(mgr.getStatus().needsElevation, false);

  // 4. POST /api/es/start-service forwards allowElevation & setAutoStart
  let forwardedOpts = null;
  const mockSvc = {
    ensureRunning: async (_b, opts) => {
      forwardedOpts = opts;
      return { running: true, mode: 'external', elevated: true };
    },
    getStatus: () => ({ mode: 'external', running: true, needsElevation: false, serviceInstalled: true, lastError: '' }),
  };
  const app = createAppServer({ callbackPort: 0, serviceManager: mockSvc, vivoesBridge: bridge });
  const port = await listenWithRetry(app.server, 0);
  try {
    const apiRes = await new Promise((resolve, reject) => {
      const payload = JSON.stringify({ allowElevation: false, setAutoStart: false });
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/es/start-service',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
        },
        (r) => {
          let raw = '';
          r.on('data', (c) => (raw += c));
          r.on('end', () => resolve({ statusCode: r.statusCode, data: JSON.parse(raw) }));
        }
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
    assert.strictEqual(apiRes.statusCode, 200);
    assert.strictEqual(forwardedOpts.allowElevation, false);
    assert.strictEqual(forwardedOpts.setAutoStart, false);
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }

  // 5. Frontend UI markers
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.ok(html.includes('needsElevation'));
  assert.ok(html.includes('管理员授权启动（设为自启）'));
  assert.ok(html.includes('vivo_svc_auto_elev_tried'));
}

async function testCloudWsProxyConnectAndTlsRetry() {
  const {
    CloudConnectManager,
    resolveSystemHttpProxy,
    parseWinInetProxyServer,
    isTransientWsConnectError,
  } = require('../src/cloud-connect');
  const { parseProxyUrl } = require('../src/ws-client');

  // 1. Proxy URL parser & WinINet resolution helpers
  assert.deepStrictEqual(parseProxyUrl('127.0.0.1:7897'), { host: '127.0.0.1', port: 7897, authHeader: '' });
  assert.strictEqual(parseProxyUrl('socks5://127.0.0.1:1080'), null);
  assert.strictEqual(
    parseProxyUrl('http://user:p%40ss@127.0.0.1:8080').authHeader,
    `Basic ${Buffer.from('user:p@ss', 'utf8').toString('base64')}`
  );
  assert.strictEqual(parseWinInetProxyServer('127.0.0.1:7897'), 'http://127.0.0.1:7897');
  assert.strictEqual(
    parseWinInetProxyServer('http=127.0.0.1:8080;https=127.0.0.1:7897'),
    'http://127.0.0.1:7897'
  );
  assert.strictEqual(parseWinInetProxyServer('socks=127.0.0.1:1080'), '');

  assert.strictEqual(
    resolveSystemHttpProxy('wss://x-trans.vivo.com/trans/v2/ws', {
      env: {},
      readWinInet: () => ({ enabled: true, proxyServer: '127.0.0.1:7897', proxyOverride: 'localhost;127.*;<local>' }),
    }),
    'http://127.0.0.1:7897'
  );
  assert.strictEqual(
    resolveSystemHttpProxy('wss://x-trans.vivo.com/trans/v2/ws', {
      env: {},
      readWinInet: () => ({ enabled: true, proxyServer: '127.0.0.1:7897', proxyOverride: '*.vivo.com;<local>' }),
    }),
    ''
  );
  assert.strictEqual(
    resolveSystemHttpProxy('wss://192.168.1.5:10380/ws', {
      env: { HTTPS_PROXY: 'http://127.0.0.1:7897' },
      readWinInet: () => ({ enabled: true, proxyServer: '127.0.0.1:7897', proxyOverride: '' }),
    }),
    ''
  );
  assert.strictEqual(
    resolveSystemHttpProxy('wss://x-trans.vivo.com/trans/v2/ws', {
      env: { HTTPS_PROXY: 'http://127.0.0.1:8888', NO_PROXY: 'localhost,*.vivo.com' },
      readWinInet: () => ({ enabled: true, proxyServer: '127.0.0.1:7897', proxyOverride: '' }),
    }),
    ''
  );

  // 2. Transient error classification
  assert.strictEqual(
    isTransientWsConnectError(new Error('Client network socket disconnected before secure TLS connection was established')),
    true
  );
  assert.strictEqual(isTransientWsConnectError(new Error('HTTP/1.1 401 Unauthorized')), false);
  assert.strictEqual(isTransientWsConnectError(new Error('HTTP/1.1 403 Forbidden')), false);

  // 3. Real HTTP CONNECT proxy tunnel -> local WS echo server (text + binary round-trip)
  const wsServer = http.createServer();
  const serverSockets = new Set();
  wsServer.on('upgrade', (req, socket) => {
    serverSockets.add(socket);
    socket.on('close', () => serverSockets.delete(socket));
    const accept = crypto
      .createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    let acc = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      acc = Buffer.concat([acc, chunk]);
      while (acc.length >= 6) {
        const b0 = acc[0];
        const b1 = acc[1];
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let off = 2;
        if (len === 126) {
          if (acc.length < 4) return;
          len = acc.readUInt16BE(2);
          off = 4;
        }
        const maskLen = masked ? 4 : 0;
        if (acc.length < off + maskLen + len) return;
        const mask = masked ? acc.subarray(off, off + 4) : null;
        off += maskLen;
        const payload = Buffer.from(acc.subarray(off, off + len));
        acc = acc.subarray(off + len);
        if (mask) {
          for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        }
        if (opcode === 0x8) {
          socket.end();
          return;
        }
        const hdr =
          payload.length < 126
            ? Buffer.from([0x80 | opcode, payload.length])
            : Buffer.from([0x80 | opcode, 126, (payload.length >> 8) & 0xff, payload.length & 0xff]);
        socket.write(Buffer.concat([hdr, payload]));
      }
    });
  });
  await new Promise((r) => wsServer.listen(0, '127.0.0.1', r));
  const wsPort = wsServer.address().port;

  let connectTargetSeen = '';
  const proxyServer = http.createServer();
  proxyServer.on('connect', (req, clientSock, head) => {
    connectTargetSeen = req.url;
    const [targetHost, targetPortStr] = String(req.url).split(':');
    const upstream = net.connect(Number(targetPortStr), targetHost, () => {
      clientSock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) upstream.write(head);
      upstream.pipe(clientSock);
      clientSock.pipe(upstream);
    });
    upstream.on('error', () => clientSock.destroy());
    clientSock.on('error', () => upstream.destroy());
  });
  await new Promise((r) => proxyServer.listen(0, '127.0.0.1', r));
  const proxyPort = proxyServer.address().port;

  const rejectProxy = http.createServer();
  rejectProxy.on('connect', (_req, clientSock) => {
    clientSock.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
    clientSock.end();
  });
  await new Promise((r) => rejectProxy.listen(0, '127.0.0.1', r));
  const rejectProxyPort = rejectProxy.address().port;

  try {
    const ws = new SimpleWebSocket(`ws://127.0.0.1:${wsPort}/echo`, [], {
      proxyUrl: `http://127.0.0.1:${proxyPort}`,
      timeout: 3000,
    });
    const received = [];
    await new Promise((resolve, reject) => {
      ws.on('open', () => {
        ws.send('hello-proxy');
        ws.send(Buffer.from([0x01, 0x02, 0x03, 0x04]));
      });
      ws.on('message', (msg) => {
        received.push(msg);
        if (received.length === 2) resolve();
      });
      ws.on('error', reject);
    });
    assert.strictEqual(connectTargetSeen, `127.0.0.1:${wsPort}`);
    assert.strictEqual(received[0], 'hello-proxy');
    assert.ok(Buffer.isBuffer(received[1]) && received[1].equals(Buffer.from([0x01, 0x02, 0x03, 0x04])));
    ws.close(1000, 'done');

    const failErr = await new Promise((resolve) => {
      const badWs = new SimpleWebSocket(`ws://127.0.0.1:${wsPort}/echo`, [], {
        proxyUrl: `http://127.0.0.1:${rejectProxyPort}`,
        timeout: 3000,
      });
      badWs.on('error', (err) => resolve(err));
    });
    assert.ok(failErr.message.includes('Proxy CONNECT failed'), `unexpected proxy error: ${failErr.message}`);

    // 4. CloudConnectManager fallback: system-proxy TLS reset -> direct succeeds
    const calls = [];
    const mockAuth = { getRawAccount: () => ({ openId: 'u1', token: 't1' }) };
    const cmFallback = new CloudConnectManager({
      accountManager: mockAuth,
      pcDeviceId: 'pc-test-1',
      proxyResolver: () => 'http://127.0.0.1:7897',
      retryDelayMs: 10,
      storePath: '',
      wsFactory: (_url, opts) => {
        calls.push({ ...opts });
        const fake = new EventEmitter();
        fake.readyState = 0;
        fake.send = () => true;
        fake.close = () => {
          fake.readyState = 3;
          setImmediate(() => fake.emit('close', { code: 1000, reason: '' }));
        };
        setImmediate(() => {
          if (calls.length === 1) {
            fake.readyState = 3;
            fake.emit('error', new Error('Client network socket disconnected before secure TLS connection was established'));
            fake.emit('close', { code: 1006, reason: '' });
          } else {
            fake.readyState = 1;
            fake.emit('open', {});
          }
        });
        return fake;
      },
    });
    const status = await cmFallback.connectWs();
    assert.strictEqual(status.wsConnected, true);
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[0].proxyUrl, 'http://127.0.0.1:7897');
    assert.strictEqual(calls[1].proxyUrl, undefined);
    assert.deepStrictEqual(calls[0].alpnProtocols, ['http/1.1']);
    cmFallback.disconnectWs();

    // 5. Non-transient 401 error fails immediately without retry
    let authCalls = 0;
    const cmAuthFail = new CloudConnectManager({
      accountManager: mockAuth,
      pcDeviceId: 'pc-test-2',
      proxyResolver: () => 'http://127.0.0.1:7897',
      retryDelayMs: 10,
      storePath: '',
      wsFactory: () => {
        authCalls += 1;
        const fake = new EventEmitter();
        fake.readyState = 0;
        fake.send = () => true;
        fake.close = () => {
          fake.readyState = 3;
        };
        setImmediate(() => {
          fake.readyState = 3;
          fake.emit('error', new Error('WebSocket upgrade failed: HTTP/1.1 401 Unauthorized'));
          fake.emit('close', { code: 1006, reason: '' });
        });
        return fake;
      },
    });
    await assert.rejects(() => cmAuthFail.connectWs(), /鉴权失败/);
    assert.strictEqual(authCalls, 1);
  } finally {
    for (const s of serverSockets) s.destroy();
    await new Promise((r) => wsServer.close(r));
    await new Promise((r) => proxyServer.close(r));
    await new Promise((r) => rejectProxy.close(r));
  }
}

async function testWebDavDriveAndVdfsNativeOpenEndToEnd() {
  const { WebDavDriveManager } = require('../src/webdav-drive');
  const { VdfsManager } = require('../src/vdfs-manager');
  const { CLOUD_MODULES } = require('../src/cloud-connect');
  const { SimpleWebSocket } = require('../src/ws-client');

  assert.strictEqual(CLOUD_MODULES.HANDSHAKE_MOBILE, 'com.vivo.vdfs');
  assert.strictEqual(CLOUD_MODULES.CONNECT_MOBILE, 'com.vivo.pcsuite');
  assert.strictEqual(CLOUD_MODULES.FM_PC, 'com.vivo.pcsuite.fileManager');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-dav-test-'));
  const openedTargets = [];
  const execCalls = [];
  let webClientRunning = false;

  // In-memory mock device filesystem backing FileManagerClient
  const dirs = new Map([
    ['/storage/emulated/0', new Set(['DCIM', 'hello.txt'])],
    ['/storage/emulated/0/DCIM', new Set(['pic & 1.jpg'])],
  ]);
  const files = new Map([
    ['/storage/emulated/0/hello.txt', Buffer.from('hello-webdav', 'utf8')],
    ['/storage/emulated/0/DCIM/pic & 1.jpg', Buffer.from('JPEGDATA', 'utf8')],
  ]);

  const mockConn = {
    status: 'connected',
    mode: 'lan',
    ip: '127.0.0.1',
    port: 10380,
    deviceInfo: { innerRoot: '/storage/emulated/0', mobileDeviceName: 'Mock vivo' },
    sendWsMessage: () => {},
  };

  let listFilesCalls = 0;
  const mockFm = {
    _isAdbMode: () => false,
    listFiles: async (_conn, opts) => {
      listFilesCalls += 1;
      const clean = String((opts && (opts.path || opts.data)) || '/storage/emulated/0').replace(/\/+$/, '') || '/storage/emulated/0';
      const names = dirs.get(clean);
      if (!names) return { items: [] };
      const items = [];
      for (const name of names) {
        const full = path.posix.join(clean, name);
        const isDir = dirs.has(full);
        const buf = files.get(full);
        items.push({
          fileName: name,
          savePath: full,
          isDirectory: isDir,
          fileSize: isDir ? 0 : (buf ? buf.length : 0),
          date: 1700000000000,
        });
      }
      return { items };
    },
    streamDownload: async (_conn, filePath, res) => {
      const buf = files.get(filePath);
      if (!buf) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': buf.length });
      res.end(buf);
    },
    streamDownloadToFile: async (_conn, filePath, destPath) => {
      const buf = files.get(filePath) || Buffer.from('TEMP_DATA', 'utf8');
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, buf);
      return destPath;
    },
    uploadFilesWithProgress: async (_conn, { files: upFiles, targetDir }) => {
      const dir = String(targetDir).replace(/\/+$/, '');
      if (!dirs.has(dir)) dirs.set(dir, new Set());
      for (const f of upFiles) {
        const content = fs.readFileSync(f.filePath);
        const full = path.posix.join(dir, f.fileName);
        files.set(full, content);
        dirs.get(dir).add(f.fileName);
      }
      return { statusCode: 200 };
    },
    createDirectory: async (_conn, dirPath) => {
      const clean = String(dirPath).replace(/\/+$/, '');
      dirs.set(clean, new Set());
      const parent = path.posix.dirname(clean);
      if (!dirs.has(parent)) dirs.set(parent, new Set());
      dirs.get(parent).add(path.posix.basename(clean));
      return { ok: true };
    },
    renameFile: async (_conn, oldPath, newName) => {
      const parent = path.posix.dirname(oldPath);
      const oldBase = path.posix.basename(oldPath);
      const newFull = path.posix.join(parent, newName);
      if (files.has(oldPath)) {
        files.set(newFull, files.get(oldPath));
        files.delete(oldPath);
      }
      if (dirs.has(parent)) {
        dirs.get(parent).delete(oldBase);
        dirs.get(parent).add(newName);
      }
      return { ok: true };
    },
    deleteFiles: async (_conn, paths) => {
      for (const p of paths) {
        const parent = path.posix.dirname(p);
        const base = path.posix.basename(p);
        files.delete(p);
        dirs.delete(p);
        if (dirs.has(parent)) dirs.get(parent).delete(base);
      }
      return { ok: true };
    },
  };

  const dav = new WebDavDriveManager({
    connectors: { phone: mockConn },
    fileManager: mockFm,
    cacheTtlMs: 0,
    execCmdFn: async (cmd, args) => {
      execCalls.push([cmd, ...args]);
      if (cmd === 'sc.exe' && args[0] === 'query') {
        return {
          ok: true,
          code: 0,
          stdout: webClientRunning ? 'STATE : 4 RUNNING\n' : 'STATE : 1 STOPPED\n',
          stderr: '',
        };
      }
      if (cmd === 'powershell.exe') {
        webClientRunning = true;
        return { ok: true, code: 0, stdout: '', stderr: '' };
      }
      if (cmd === 'net' && args[0] === 'use' && args[2] !== '/delete') {
        if (!webClientRunning) return { ok: false, code: 2, stdout: '', stderr: 'System error 67' };
        return { ok: true, code: 0, stdout: 'The command completed successfully.', stderr: '' };
      }
      if (cmd === 'net' && args[0] === 'use' && args[2] === '/delete') {
        return { ok: true, code: 0, stdout: '', stderr: '' };
      }
      return { ok: true, code: 0, stdout: '', stderr: '' };
    },
    openPathFn: (target, opts) => {
      openedTargets.push({ target, opts });
      return true;
    },
  });

  const davReq = (port, method, urlPath, headers = {}, body = '') =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          method,
          path: urlPath,
          headers: body
            ? { ...headers, 'Content-Length': Buffer.byteLength(body) }
            : headers,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
        }
      );
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });

  // Setup mock VDFS client IPC
  let cbPort = 0;
  let fakeVdfsWs = null;
  const vdfsOpened = [];
  const vdfs = new VdfsManager({
    connectors: { phone: mockConn },
    vdfsDir: tmpDir,
    desPath: path.join(tmpDir, 'vdfs-mount'),
    checkDriverFn: async () => ({ checked: true, installed: true, running: true, message: 'Dokan2 驱动运行中' }),
    openPathFn: (target, opts) => {
      vdfsOpened.push({ target, opts });
      return true;
    },
    spawnFn: (exe, args) => {
      const ee = new EventEmitter();
      ee.kill = () => {
        if (fakeVdfsWs) fakeVdfsWs.close(1000);
        ee.emit('exit', 0);
      };
      if (args.includes('--removeDomain')) {
        process.nextTick(() => ee.emit('exit', 0));
        return ee;
      }
      if (exe.endsWith('vdfs.exe')) {
        process.nextTick(() => {
          fakeVdfsWs = new SimpleWebSocket(`ws://127.0.0.1:${cbPort}/vdfsClient?hashId=vdfsClient`);
          fakeVdfsWs.on('message', (txt) => {
            if (typeof txt !== 'string' || !txt.startsWith('command:')) return;
            const pkt = JSON.parse(txt.slice('command:'.length));
            if (pkt.name === 'on_mobile_device_connected') {
              fakeVdfsWs.send(`receipt:${JSON.stringify({ msgId: pkt.msgId, payload: JSON.stringify({ error: '', errCode: 0, data: { code: 0 } }) })}`);
            } else if (pkt.name === 'globalSearch$-$globalSearch') {
              fakeVdfsWs.send(
                `receipt:${JSON.stringify({
                  msgId: pkt.msgId,
                  payload: JSON.stringify({
                    error: '',
                    errCode: 0,
                    data: JSON.stringify({
                      registrationSuccessful: true,
                      registeredName: ['com.vivo.pcsuite.globalSearch_drag'],
                      type: 'on_pc_vdfs_module_function_registration',
                    }),
                  }),
                })}`
              );
            }
          });
        });
      }
      return ee;
    },
  });
  vdfs.clientExePath = path.join(tmpDir, 'vdfs.exe');

  try {
    // 1. Mount fails gracefully when WebClient is stopped (no elevation)
    const m1 = await dav.mount('phone', { allowElevation: false });
    if (process.platform === 'win32') {
      assert.strictEqual(m1.slots.phone.mounted, false);
      assert.strictEqual(m1.slots.phone.needsWebClientElevation, true);
    }

    // 2. Elevated mount starts WebClient and maps drive letter
    const m2 = await dav.mount('phone', { allowElevation: true, driveLetter: 'V:' });
    assert.strictEqual(m2.running, true);
    if (process.platform === 'win32') {
      assert.strictEqual(m2.slots.phone.mounted, true);
      assert.strictEqual(m2.slots.phone.driveLetter, 'V:');
      assert.strictEqual(dav.mapRemotePathToDrivePath('phone', '/storage/emulated/0/DCIM/a.jpg'), 'V:\\DCIM\\a.jpg');
    }

    // 3. Full WebDAV RFC 4918 round-trip
    const port = dav.port;
    const optRes = await davReq(port, 'OPTIONS', '/phone/');
    assert.strictEqual(optRes.status, 200);
    assert.ok(String(optRes.headers.dav || '').includes('1'));
    assert.ok(String(optRes.headers.allow || '').includes('PROPFIND'));

    const pf1 = await davReq(port, 'PROPFIND', '/phone/', { Depth: '1' });
    assert.strictEqual(pf1.status, 207);
    assert.ok(pf1.body.includes('/phone/DCIM/'));
    assert.ok(pf1.body.includes('/phone/hello.txt'));

    const pfDcim = await davReq(port, 'PROPFIND', '/phone/DCIM/', { Depth: '1' });
    assert.strictEqual(pfDcim.status, 207);
    assert.ok(pfDcim.body.includes('pic &amp; 1.jpg'), 'XML special characters must be escaped');

    const pf0 = await davReq(port, 'PROPFIND', '/phone/hello.txt', { Depth: '0' });
    assert.strictEqual(pf0.status, 207);
    assert.ok(pf0.body.includes('<D:getcontentlength>12</D:getcontentlength>'));

    const pf404 = await davReq(port, 'PROPFIND', '/phone/missing.txt', { Depth: '0' });
    assert.strictEqual(pf404.status, 404);

    // Windows Explorer shell probe files short-circuit to 404 without hitting device
    const callsBeforeNoise = listFilesCalls;
    const pfDesktopIni = await davReq(port, 'PROPFIND', '/phone/Desktop.ini', { Depth: '0' });
    assert.strictEqual(pfDesktopIni.status, 404);
    assert.strictEqual(listFilesCalls, callsBeforeNoise, 'Desktop.ini probe must not query device');

    const ppRes = await davReq(port, 'PROPPATCH', '/phone/hello.txt', {}, '<D:propertyupdate/>');
    assert.strictEqual(ppRes.status, 207);

    const lockRes = await davReq(port, 'LOCK', '/phone/hello.txt', {}, '<D:lockinfo/>');
    assert.strictEqual(lockRes.status, 200);
    const lockToken = lockRes.headers['lock-token'];
    assert.ok(lockToken && lockToken.includes('opaquelocktoken:'));
    const unlockRes = await davReq(port, 'UNLOCK', '/phone/hello.txt', { 'Lock-Token': lockToken });
    assert.strictEqual(unlockRes.status, 204);

    const headRes = await davReq(port, 'HEAD', '/phone/hello.txt');
    assert.strictEqual(headRes.status, 200);
    assert.strictEqual(headRes.headers['content-length'], '12');

    const getRes = await davReq(port, 'GET', '/phone/hello.txt');
    assert.strictEqual(getRes.status, 200);
    assert.strictEqual(getRes.body, 'hello-webdav');

    const putNew = await davReq(port, 'PUT', '/phone/new.txt', {}, 'new-body');
    assert.strictEqual(putNew.status, 201);
    const putOverwrite = await davReq(port, 'PUT', '/phone/new.txt', {}, 'updated-body');
    assert.strictEqual(putOverwrite.status, 204);
    assert.strictEqual(files.get('/storage/emulated/0/new.txt').toString('utf8'), 'updated-body');

    const mkRes = await davReq(port, 'MKCOL', '/phone/Docs');
    assert.strictEqual(mkRes.status, 201);
    assert.ok(dirs.has('/storage/emulated/0/Docs'));

    const moveRes = await davReq(port, 'MOVE', '/phone/new.txt', {
      Destination: `http://127.0.0.1:${port}/phone/renamed.txt`,
    });
    assert.strictEqual(moveRes.status, 201);
    assert.ok(files.has('/storage/emulated/0/renamed.txt'));

    const delRes = await davReq(port, 'DELETE', '/phone/renamed.txt');
    assert.strictEqual(delRes.status, 204);
    assert.strictEqual(files.has('/storage/emulated/0/renamed.txt'), false);

    // 4. VDFS module registration & buildVirtualFilePath & server 3-tier /api/fm/open-native
    const app = createAppServer({ callbackPort: 0, vdfsManager: vdfs, webdavDrive: dav });
    await app.callbackServer.start();
    cbPort = app.callbackServer.port;
    const httpPort = await listenWithRetry(app.server, 0);
    const appConn = app.registry.connectors.phone;
    appConn.status = 'connected';
    appConn.mode = 'lan';
    appConn.deviceInfo = { innerRoot: '/storage/emulated/0', mobileDeviceName: 'Mock vivo', phoneBleId: '1cb13e' };

    try {
      const stVdfs = await vdfs.start('phone', appConn, { settleMs: 10 });
      assert.strictEqual(stVdfs.registeredModuleName, 'com.vivo.pcsuite.globalSearch_drag');
      const vPath = vdfs.buildVirtualFilePath('phone', '/storage/emulated/0/hello.txt');
      assert.ok(vPath.includes('com.vivo.pcsuite.globalSearch_drag'));
      assert.ok(vPath.includes('1cb13e'));
      assert.ok(vPath.endsWith(path.join('storage', 'emulated', '0', 'hello.txt')));

      // Tier 1: create real dummy file at vdfs virtual path -> open-native returns mode=vdfs
      fs.mkdirSync(path.dirname(vPath), { recursive: true });
      fs.writeFileSync(vPath, 'vdfs-demo');
      const openVdfs = await davReq(
        httpPort,
        'POST',
        '/api/fm/open-native',
        { 'Content-Type': 'application/json' },
        JSON.stringify({ slot: 'phone', path: '/storage/emulated/0/hello.txt' })
      );
      assert.strictEqual(openVdfs.status, 200);
      assert.strictEqual(JSON.parse(openVdfs.body).mode, 'vdfs');
      assert.strictEqual(vdfsOpened.length, 1);

      // Tier 2: switch to ADB mode with drive mounted -> open-native returns mode=webdav
      if (process.platform === 'win32') {
        appConn.mode = 'adb';
        const openDav = await davReq(
          httpPort,
          'POST',
          '/api/fm/open-native',
          { 'Content-Type': 'application/json' },
          JSON.stringify({ slot: 'phone', path: '/storage/emulated/0/hello.txt' })
        );
        assert.strictEqual(openDav.status, 200);
        const openDavJson = JSON.parse(openDav.body);
        assert.strictEqual(openDavJson.mode, 'webdav');
        assert.strictEqual(openDavJson.saveBackSupported, true);
        assert.strictEqual(openDavJson.path, 'V:\\hello.txt');
      }

      // Unmount cleans up drive letter
      await dav.unmount('phone');
      if (process.platform === 'win32') {
        assert.ok(execCalls.some((c) => c[0] === 'net' && c[1] === 'use' && c[2] === 'V:' && c[3] === '/delete'));
      }
      assert.strictEqual(dav.mapRemotePathToDrivePath('phone', '/storage/emulated/0/hello.txt'), '');

      // Tier 3: no VDFS, no mounted drive -> temp fallback
      const origStreamToFile = app.fileManager.streamDownloadToFile.bind(app.fileManager);
      app.fileManager.streamDownloadToFile = async (_c, _p, dest) => {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, 'fallback');
        return dest;
      };
      try {
        const openTemp = await davReq(
          httpPort,
          'POST',
          '/api/fm/open-native',
          { 'Content-Type': 'application/json' },
          JSON.stringify({ slot: 'phone', path: '/storage/emulated/0/hello.txt' })
        );
        assert.strictEqual(openTemp.status, 200);
        const openTempJson = JSON.parse(openTemp.body);
        assert.strictEqual(openTempJson.mode, 'temp');
        assert.strictEqual(openTempJson.saveBackSupported, false);
      } finally {
        app.fileManager.streamDownloadToFile = origStreamToFile;
      }

      // 4b. Cloud-only WebDAV mount & PROPFIND
      const origConnectorsPhoneStatus = app.registry.connectors.phone.status;
      const origMockConnStatus = mockConn.status;
      app.registry.connectors.phone.status = 'disconnected';
      mockConn.status = 'disconnected';
      let cloudListParams = null;
      let cloudListCalls = 0;
      dav.cloudManager = {
        peers: new Map([
          [
            'CLOUD-PHONE-9',
            {
              cloudDeviceId: 'CLOUD-PHONE-9',
              mobileDeviceId: '31636231',
              deviceName: 'Cloud X300',
              deviceType: 'phone',
              status: 'connected',
            },
          ],
        ]),
        resolveCloudPeer(id) {
          return this.peers.get(id) || null;
        },
        request: async (_cid, router, params) => {
          if (router === '/pc_file_manager/channel') {
            cloudListCalls += 1;
            cloudListParams = params;
            return {
              data: {
                dataList: [
                  { fileName: 'CloudDocs', savePath: `/storage/emulated/0/CloudDocs`, isDirectory: true, date: 1700000000000 },
                ],
              },
            };
          }
          return { data: {} };
        },
      };
      const cm = await dav.mount('phone', { allowElevation: true, driveLetter: 'W:', cloudDeviceId: 'CLOUD-PHONE-9' });
      assert.strictEqual(cm.slots.phone.transport, 'cloud');
      const pfCloudNoise = await davReq(dav.port, 'PROPFIND', '/phone/Desktop.ini', { Depth: '0' });
      assert.strictEqual(pfCloudNoise.status, 404);
      assert.strictEqual(cloudListCalls, 0, 'Desktop.ini probe must not hit cloud channel');
      const pfCloud = await davReq(dav.port, 'PROPFIND', '/phone/', { Depth: '1' });
      assert.strictEqual(pfCloud.status, 207);
      assert.ok(pfCloud.body.includes('/phone/CloudDocs/'));
      assert.strictEqual(cloudListParams.category, '');
      assert.strictEqual(cloudListParams.fileCount, 0);
      assert.strictEqual(cloudListParams.data, '/');
      assert.strictEqual(cloudListParams.pageIndex, 0);
      await dav.unmount('phone');
      dav.cloudManager = null;
      app.registry.connectors.phone.status = origConnectorsPhoneStatus;
      mockConn.status = origMockConnStatus;

      // 5. UI markers
      const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
      for (const marker of [
        'drive-status',
        '/api/drive/mount',
        '/api/drive/unmount',
        '/api/drive/open',
        '/api/fm/open-native',
        'fmOpenNativeByIdx',
        'albumOpenNativeByIdx',
        'openCurrentAlbumLightboxNative',
        'getCloudPeerForSlot',
        '云端跨网 · x-trans',
      ]) {
        assert.ok(html.includes(marker), `missing UI marker: ${marker}`);
      }
    } finally {
      await vdfs.stopAll({ unmount: false });
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
  } finally {
    await dav.stopAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testCloudServicesWebviewAndSsoFlow() {
  const { VivoAccountManager, CLOUD_SERVICE_PAGES } = require('../src/vivo-account');
  assert.ok(CLOUD_SERVICE_PAGES.clouddisk && CLOUD_SERVICE_PAGES.clouddisk.url === 'https://yun.vivo.com.cn/clouddisk/all');
  assert.ok(CLOUD_SERVICE_PAGES.findphone && CLOUD_SERVICE_PAGES.findphone.url === 'https://yun.vivo.com.cn/findphone/bound');

  let gatewayMode = 'ok';
  let lastAuthHeaders = null;
  const mockGateway = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/vbusiness/account/getTokenByVivoTokenAndOpenid') {
      lastAuthHeaders = req.headers;
      if (gatewayMode === 'fail') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 500, msg: 'boom' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 0, data: { token: 'XFER-TOK-123' } }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const gwPort = await listenWithRetry(mockGateway, 0);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-cloud-svc-test-'));
  const acctPath = path.join(tmpDir, 'account.json');
  const acctMgr = new VivoAccountManager({
    storePath: acctPath,
    gatewayBaseUrl: `http://127.0.0.1:${gwPort}/vbusiness`,
  });
  acctMgr.account = {
    openId: 'OPENID_SSO_TEST',
    token: 'TOK_SSO_TEST',
    nickName: 'SSO用户',
    loggedInAt: Date.now(),
  };

  assert.strictEqual(acctMgr.buildCloudServiceUrl('unknown-page', { transferToken: 'T', openId: 'O' }), null);
  assert.strictEqual(acctMgr.buildCloudServiceUrl('clouddisk'), CLOUD_SERVICE_PAGES.clouddisk.url);
  const sampleSso = acctMgr.buildCloudServiceUrl('findphone', { transferToken: 'XFER-1', openId: 'OID-1' });
  assert.ok(sampleSso.startsWith('https://passport.vivo.com.cn/thirdpart/productivity/transfer?'));
  assert.ok(sampleSso.includes('clientId=130'));
  assert.ok(sampleSso.includes('token=XFER-1'));
  assert.ok(sampleSso.includes('openid=OID-1'));
  assert.ok(sampleSso.includes(`redirectUri=${encodeURIComponent(CLOUD_SERVICE_PAGES.findphone.url)}`));

  let logoutHookCalled = 0;
  const app = createAppServer({
    callbackPort: 0,
    accountManager: acctMgr,
    onAccountLogout: () => { logoutHookCalled += 1; },
  });
  const port = await listenWithRetry(app.server, 0);
  const callApi = (method, p, body) => new Promise((resolve, reject) => {
    const data = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: p,
      method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });

  try {
    const bad = await callApi('POST', '/api/account/cloud-sso-url', { service: 'hack' });
    assert.strictEqual(bad.statusCode, 400);
    assert.strictEqual(bad.data.ok, false);

    const disk = await callApi('POST', '/api/account/cloud-sso-url', { service: 'clouddisk' });
    assert.strictEqual(disk.statusCode, 200);
    assert.strictEqual(disk.data.ok, true);
    assert.strictEqual(disk.data.loggedIn, true);
    assert.strictEqual(disk.data.sso, true);
    assert.strictEqual(lastAuthHeaders.openid, 'OPENID_SSO_TEST');
    assert.strictEqual(lastAuthHeaders.token, 'TOK_SSO_TEST');
    assert.ok(disk.data.url.includes('token=XFER-TOK-123'));
    assert.ok(disk.data.url.includes('clientId=130'));
    assert.ok(disk.data.url.includes(encodeURIComponent('https://yun.vivo.com.cn/clouddisk/all')));

    const find = await callApi('POST', '/api/account/cloud-sso-url', { service: 'findphone' });
    assert.strictEqual(find.statusCode, 200);
    assert.strictEqual(find.data.sso, true);
    assert.ok(find.data.url.includes(encodeURIComponent('https://yun.vivo.com.cn/findphone/bound')));

    gatewayMode = 'fail';
    const fallback = await callApi('POST', '/api/account/cloud-sso-url', { service: 'clouddisk' });
    assert.strictEqual(fallback.statusCode, 200);
    assert.strictEqual(fallback.data.ok, true);
    assert.strictEqual(fallback.data.sso, false);
    assert.strictEqual(fallback.data.url, CLOUD_SERVICE_PAGES.clouddisk.url);

    await callApi('POST', '/api/account/logout', {});
    assert.strictEqual(logoutHookCalled, 1);

    const loggedOut = await callApi('POST', '/api/account/cloud-sso-url', { service: 'findphone' });
    assert.strictEqual(loggedOut.statusCode, 200);
    assert.strictEqual(loggedOut.data.loggedIn, false);
    assert.strictEqual(loggedOut.data.sso, false);
    assert.strictEqual(loggedOut.data.url, CLOUD_SERVICE_PAGES.findphone.url);

    const rootDir = path.join(__dirname, '..');
    const preloadPath = path.join(rootDir, 'electron', 'cloud-webview-preload.js');
    assert.ok(fs.existsSync(preloadPath), 'cloud-webview-preload.js must exist');
    const preloadSrc = fs.readFileSync(preloadPath, 'utf8');
    const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
    const mainPreload = fs.readFileSync(path.join(rootDir, 'electron', 'main-preload.js'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');

    assert.ok(preloadSrc.includes('CloudSuiteServer'));
    assert.ok(preloadSrc.includes('cloud-download'));
    assert.ok(preloadSrc.includes('cloud-open-external'));
    assert.ok(mainJs.includes('webviewTag: true'));
    assert.ok(mainJs.includes('persist:vivo-cloud'));
    assert.ok(mainJs.includes("ipcMain.handle('cloud-webview-preload-url'"));
    assert.ok(mainJs.includes("ipcMain.handle('cloud-webview-download'"));
    assert.ok(mainPreload.includes('vivoCloudWebview'));
    for (const marker of [
      '更多云服务',
      'data-cloud-service="clouddisk"',
      'data-cloud-service="findphone"',
      'id="page-cloud-service"',
      'function openCloudServicePage(',
    ]) {
      assert.ok(indexHtml.includes(marker), `missing cloud service UI marker: ${marker}`);
    }
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    await new Promise((r) => mockGateway.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testDocsRemotePcSidebarUpdateAndStorage() {
  const { AppPrefsStore, DEFAULT_SIDEBAR_VISIBLE } = require('../src/app-prefs');
  const { parseStorageSizeToBytes, normalizeDeviceStorageInfo } = require('../src/vivo-connector');
  const { VivoRemotePcDetector } = require('../src/remote-pc');
  const { VivoNotesManager, classifyDocType } = require('../src/vivo-notes');

  // 1. Storage normalization
  assert.strictEqual(parseStorageSizeToBytes('512'), 512 * 1024 * 1024 * 1024);
  assert.strictEqual(parseStorageSizeToBytes('256 GB'), 256 * 1024 * 1024 * 1024);
  assert.strictEqual(parseStorageSizeToBytes('1 TB'), 1024 * 1024 * 1024 * 1024);
  assert.strictEqual(parseStorageSizeToBytes('512 MB'), 512 * 1024 * 1024);
  assert.strictEqual(parseStorageSizeToBytes(''), 0);
  const devInfo = normalizeDeviceStorageInfo({ availableByte: 274555000000, totalStorage: '512' });
  assert.strictEqual(devInfo.totalByte, 512 * 1024 * 1024 * 1024);
  assert.strictEqual(devInfo.availableByte, 274555000000);

  // 2. AppPrefsStore autoCheckUpdate & sidebarVisible
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-docs-rpc-'));
  try {
    const prefsPath = path.join(tmpDir, 'prefs.json');
    const store = new AppPrefsStore({ configPath: prefsPath });
    assert.strictEqual(store.get().autoCheckUpdate, true);
    assert.strictEqual(store.get().sidebarVisible.logs, false);
    assert.strictEqual(store.get().sidebarVisible.docs, true);
    store.update({ autoCheckUpdate: false, sidebarVisible: { logs: true, docs: false } });
    const reloaded = new AppPrefsStore({ configPath: prefsPath }).get();
    assert.strictEqual(reloaded.autoCheckUpdate, false);
    assert.strictEqual(reloaded.sidebarVisible.logs, true);
    assert.strictEqual(reloaded.sidebarVisible.docs, false);
    assert.strictEqual(reloaded.sidebarVisible.notes, DEFAULT_SIDEBAR_VISIBLE.notes);

    // 3. VivoRemotePcDetector (not found vs registry/env found + launch)
    const missingDet = new VivoRemotePcDetector({
      env: {},
      platform: 'win32',
      existsSync: () => false,
      queryRegistryFn: async () => [],
    });
    const stMiss = await missingDet.detect({ force: true });
    assert.strictEqual(stMiss.installed, false);

    const spawnedCalls = [];
    const fakeExe = 'C:\\Fake\\vivoControl\\vivocontrol.exe';
    const foundDet = new VivoRemotePcDetector({
      env: { VIVO_REMOTE_PC_PATH: fakeExe },
      platform: 'win32',
      existsSync: (p) => p === fakeExe,
      queryRegistryFn: async () => [],
      spawnFn: (exe, args, opts) => {
        spawnedCalls.push({ exe, args, opts });
        return { pid: 4321, unref() {} };
      },
    });
    const stFound = await foundDet.detect({ force: true });
    assert.strictEqual(stFound.installed, true);
    assert.strictEqual(stFound.exePath, fakeExe);
    const launchRes = await foundDet.launch({ theme: 'light' });
    assert.strictEqual(launchRes.ok, true);
    assert.strictEqual(launchRes.pid, 4321);
    assert.strictEqual(spawnedCalls[0].exe, fakeExe);
    assert.deepStrictEqual(spawnedCalls[0].args, ['themeColor=light']);

    // 3b. VivoRemotePcDetector shell.openPath (handles requireAdministrator UAC cleanly) & EventEmitter EACCES safety
    const openedPaths = [];
    const shellOpenDet = new VivoRemotePcDetector({
      env: { VIVO_REMOTE_PC_PATH: fakeExe },
      platform: 'win32',
      existsSync: (p) => p === fakeExe,
      openPathFn: async (p) => {
        openedPaths.push(p);
        return '';
      },
    });
    const shellLaunchRes = await shellOpenDet.launch({ theme: 'dark' });
    assert.strictEqual(shellLaunchRes.ok, true);
    assert.strictEqual(shellLaunchRes.method, 'shell-open');
    assert.deepStrictEqual(openedPaths, [fakeExe]);

    const shellFailDet = new VivoRemotePcDetector({
      env: { VIVO_REMOTE_PC_PATH: fakeExe },
      platform: 'win32',
      existsSync: (p) => p === fakeExe,
      openPathFn: async () => 'Access is denied',
    });
    let shellFailMsg = '';
    try {
      await shellFailDet.launch({ theme: 'dark' });
    } catch (err) {
      shellFailMsg = err.message;
    }
    assert.strictEqual(shellFailMsg, 'Access is denied');

    const eaccesDet = new VivoRemotePcDetector({
      env: { VIVO_REMOTE_PC_PATH: fakeExe },
      platform: 'win32',
      existsSync: (p) => p === fakeExe,
      spawnFn: () => {
        const em = new EventEmitter();
        em.pid = 0;
        em.unref = () => {};
        setImmediate(() => {
          const e = new Error('spawn EACCES');
          e.code = 'EACCES';
          em.emit('error', e);
        });
        return em;
      },
    });
    let caughtCode = '';
    try {
      await eaccesDet.launch({ theme: 'dark' });
    } catch (err) {
      caughtCode = err.code || '';
    }
    assert.strictEqual(caughtCode, 'EACCES');

    // 3c. Launching always delegates directly (second-instance handles focusing) instead of relying on /remoteControl IPC
    const mockCb = new EventEmitter();
    const ipcOpenCalls = [];
    const ipcDet = new VivoRemotePcDetector({
      env: { VIVO_REMOTE_PC_PATH: fakeExe },
      platform: 'win32',
      existsSync: (p) => p === fakeExe,
      callbackServer: mockCb,
      openPathFn: async (p) => {
        ipcOpenCalls.push(p);
        return '';
      },
    });
    const mockPeer = new EventEmitter();
    mockPeer.pathname = '/remoteControl';
    mockPeer.hashId = 'remoteControl';
    mockPeer.open = true;
    mockPeer.sent = [];
    mockPeer.sendText = (t) => { mockPeer.sent.push(t); return true; };
    mockCb.emit('ws-connect', mockPeer);

    const directLaunchRes = await ipcDet.launch({ theme: 'light' });
    assert.strictEqual(directLaunchRes.ok, true);
    assert.strictEqual(directLaunchRes.method, 'shell-open');
    assert.deepStrictEqual(ipcOpenCalls, [fakeExe]);
    assert.ok(!mockPeer.sent.some((s) => s.startsWith('close:')), 'must not send close: frame to vivocontrol');

    mockPeer.open = false;
    mockPeer.emit('close');
    assert.strictEqual((await ipcDet.detect({ force: true })).ipcConnected, false);

    // 4. classifyDocType
    assert.strictEqual(classifyDocType('pdf'), 'pdf');
    assert.strictEqual(classifyDocType('.DOCX'), 'word');
    assert.strictEqual(classifyDocType('xlsx'), 'excel');
    assert.strictEqual(classifyDocType('pptx'), 'ppt');
    assert.strictEqual(classifyDocType('txt'), 'txt');
    assert.strictEqual(classifyDocType('bin'), 'other');

    // 5. VivoNotesManager Cloud Documents + HTTP routes
    const docListData = [
      { guid: 'd-pdf', name: 'cet4.pdf', mime: 'pdf', documentSize: 102400, documentKey: 'mk-1', domainAddr: 'https://yun-cdn.vivo.com.cn', createTime: 1000, updateTime: 5000, deleted: 1 },
      { guid: 'd-word', name: 'report.docx', mime: 'docx', documentSize: 20480, documentKey: 'mk-2', domainAddr: 'https://yun-cdn.vivo.com.cn', createTime: 1000, updateTime: 4000, deleted: 1 },
      { guid: 'd-xls', name: 'budget.xlsx', mime: 'xlsx', documentSize: 8192, documentKey: 'mk-3', domainAddr: 'https://yun-cdn.vivo.com.cn', createTime: 1000, updateTime: 3000, deleted: 1 },
      { guid: 'd-ppt', name: 'deck.pptx', mime: 'pptx', documentSize: 40960, documentKey: 'mk-4', domainAddr: 'https://yun-cdn.vivo.com.cn', createTime: 1000, updateTime: 2000, deleted: 1 },
      { guid: 'd-txt', name: 'memo.txt', mime: 'txt', documentSize: 512, documentKey: 'mk-5', domainAddr: 'https://yun-cdn.vivo.com.cn', createTime: 1000, updateTime: 1000, deleted: 1 },
      { guid: 'd-del', name: 'gone.pdf', mime: 'pdf', documentSize: 100, documentKey: 'mk-0', domainAddr: 'https://yun-cdn.vivo.com.cn', createTime: 1000, updateTime: 900, deleted: 0 },
    ];
    const reqLog = [];
    const mockNotes = new VivoNotesManager({
      accountManager: {
        getRawAccount: () => ({ openId: 'oid-doc', token: 'tok-doc' }),
        buildCookieHeader: () => '',
      },
      requestFn: async ({ url, body }) => {
        reqLog.push({ url, body });
        if (url.endsWith('/sync/getSyncState')) return { code: 0, data: { updateCount: 77 } };
        if (url.endsWith('/document/getTotalNum')) return { code: 0, data: 5 };
        if (url.endsWith('/document/getList')) return { code: 0, data: docListData };
        if (url.endsWith('/officeOnlineInner/getEditUrl')) return { code: 0, data: { url: 'https://office.vivo.com/edit/d-word' } };
        if (url.endsWith('/vclouddisk/api/suite/web/meta/getStsToken.do')) return { code: 0, data: { stsToken: 'STS-DOC', stsRemaining: 600000 } };
        if (url.endsWith('/vclouddisk/api/suite/web/meta/preUpload.do')) return { code: 0, data: { uploadUrl: 'https://yun-cdn.vivo.com.cn', metaId: 'mk-new', domain: 'https://yun-cdn.vivo.com.cn' } };
        if (url.endsWith('/api/file/webdisk/upload.do')) return { code: 0 };
        if (url.endsWith('/vclouddisk/api/suite/web/meta/confirmUpload.do')) return { code: 0 };
        if (url.endsWith('/document/create')) {
          docListData.push({ ...body.syncUp[0], deleted: 1 });
          return { code: 0, data: [{ guid: body.syncUp[0].guid }] };
        }
        if (url.endsWith('/document/update')) {
          const u = body.syncUp[0];
          const found = docListData.find((x) => x.guid === u.guid);
          if (found) found.name = u.name;
          return { code: 0, data: [{ guid: u.guid }] };
        }
        if (url.endsWith('/document/expunge')) {
          const rm = new Set(body.remove || []);
          for (let i = docListData.length - 1; i >= 0; i -= 1) {
            if (rm.has(docListData[i].guid)) docListData.splice(i, 1);
          }
          return { code: 0, data: body.remove };
        }
        return { code: 0, data: {} };
      },
      binaryFetchFn: async (fullUrl, hdrs) => {
        if (fullUrl.includes('download.do') && hdrs && hdrs['x-yun-metaid'] === 'mk-1') {
          return { statusCode: 200, headers: { 'content-type': 'application/pdf' }, buffer: Buffer.from('%PDF-1.4 mock') };
        }
        return { statusCode: 404, headers: {}, buffer: Buffer.alloc(0) };
      },
    });

    const synced = await mockNotes.syncDocuments();
    assert.strictEqual(synced.counts.all, 5);
    assert.strictEqual(synced.counts.pdf, 1);
    assert.strictEqual(synced.counts.word, 1);
    assert.strictEqual(synced.counts.excel, 1);
    assert.strictEqual(synced.counts.ppt, 1);
    assert.strictEqual(synced.counts.txt, 1);
    assert.strictEqual(synced.documents[0].guid, 'd-pdf');

    const editInfo = await mockNotes.getDocumentEditUrl('d-word');
    assert.strictEqual(editInfo.url, 'https://office.vivo.com/edit/d-word');
    const editReq = reqLog.find((r) => r.url.endsWith('/officeOnlineInner/getEditUrl'));
    assert.strictEqual(editReq.body.type, 'w');
    assert.strictEqual(editReq.body.fileId, 'mk-2');

    const dl = await mockNotes.downloadCloudDocument('d-pdf');
    assert.strictEqual(dl.contentType, 'application/pdf');
    assert.strictEqual(dl.buffer.toString('utf8'), '%PDF-1.4 mock');

    const up = await mockNotes.uploadCloudDocument({ fileName: 'hello.txt', buffer: Buffer.from('hello world') });
    assert.strictEqual(up.ok, true);
    assert.strictEqual(up.counts.txt, 2);

    const ren = await mockNotes.renameCloudDocument('d-txt', 'memo-renamed');
    assert.strictEqual(ren.name, 'memo-renamed.txt');

    const del = await mockNotes.deleteCloudDocument('d-txt');
    assert.strictEqual(del.ok, true);
    assert.ok(!del.documents.some((d) => d.guid === 'd-txt'));

    // 6. Server routes integration
    const app = createAppServer({
      port: 0,
      appPrefsPath: path.join(tmpDir, 'srv-prefs.json'),
      savedDevicesPath: path.join(tmpDir, 'srv-devices.json'),
      remotePcOptions: {
        env: { VIVO_REMOTE_PC_PATH: fakeExe },
        platform: 'win32',
        existsSync: (p) => p === fakeExe,
        queryRegistryFn: async () => [],
        spawnFn: (exe, args, opts) => {
          spawnedCalls.push({ exe, args, opts });
          return { pid: 9999, unref() {} };
        },
      },
    });
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    const port = app.server.address().port;
    const callApi = (method, p, body) =>
      new Promise((resolve, reject) => {
        const payload = body ? JSON.stringify(body) : '';
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: p,
            method,
            headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
          },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              const txt = Buffer.concat(chunks).toString('utf8');
              resolve({ statusCode: res.statusCode, data: JSON.parse(txt) });
            });
          }
        );
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
      });

    try {
      const stRes = await callApi('GET', '/api/status');
      assert.strictEqual(stRes.statusCode, 200);
      assert.strictEqual(stRes.data.remotePc.installed, true);
      assert.strictEqual(stRes.data.appPrefs.autoCheckUpdate, true);
      const launchApi = await callApi('POST', '/api/remote-pc/launch', { theme: 'dark' });
      assert.strictEqual(launchApi.statusCode, 200);
      assert.strictEqual(launchApi.data.pid, 9999);
      const docsSt = await callApi('GET', '/api/docs/status');
      assert.strictEqual(docsSt.statusCode, 200);
      assert.strictEqual(Array.isArray(docsSt.data.documents), true);
    } finally {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }

    // 7. public/index.html layout & interaction guards
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const idxNotesNav = indexHtml.indexOf('data-sidebar-key="notes"');
    const idxDocsNav = indexHtml.indexOf('data-sidebar-key="docs"');
    const idxToolsLabel = indexHtml.indexOf('data-sidebar-group="tools"');
    const idxCloudLabel = indexHtml.indexOf('data-sidebar-group="cloud"');
    assert.ok(idxNotesNav > 0 && idxDocsNav > idxNotesNav, 'docs nav must appear directly below notes');
    assert.ok(idxToolsLabel > 0 && idxCloudLabel > idxToolsLabel, '更多云服务 must appear below 工具');
    assert.ok(indexHtml.includes('id="navRemotePcBtn"') && indexHtml.includes('onclick="launchVivoRemotePc()"'));
    assert.ok(indexHtml.includes('id="page-docs"'));
    assert.ok(indexHtml.includes('cloud-svc-active'));
    assert.ok(indexHtml.includes('function fitCloudWebviewZoom('));
    assert.ok(indexHtml.includes('id="autoCheckUpdateCheck"'));
    assert.ok(indexHtml.includes('id="appUpdateModal"'));
    assert.ok(indexHtml.includes('id="sidebarCustomizeModal"'));
    assert.ok(indexHtml.includes('id="showLogsCheck" data-sidebar-toggle="logs"') || (indexHtml.includes('id="sidebarCustomizeModal"') && indexHtml.indexOf('id="showLogsCheck"') > indexHtml.indexOf('id="sidebarCustomizeModal"')));
    assert.ok(indexHtml.includes('id="sidebarProfileBtn"') && indexHtml.includes('handleSidebarProfileClick()'));
    assert.ok(indexHtml.includes('id="logoutConfirmModal"'));
    const homeSlice = indexHtml.slice(indexHtml.indexOf('id="page-home"'), indexHtml.indexOf('id="serviceWarnBanner"'));
    assert.ok(!homeSlice.includes('id="loginBtn"') && !homeSlice.includes('id="logoutBtn"') && !homeSlice.includes('id="accountBadge"'));
    assert.ok(indexHtml.includes('function formatDeviceStorageText('));

    // 8. Regression checks: no startup PowerShell, no -WindowStyle Hidden, modal .open class, STUN guard & cloud permissions
    const { parseRegQueryUninstallOutput } = require('../src/remote-pc');
    const regSample = [
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\pcsuite',
      '    DisplayName    REG_SZ    vivo办公套件',
      '    UninstallString    REG_SZ    E:\\vivo\\pcsuite\\uninst.exe',
      '    DisplayIcon    REG_SZ    E:\\vivo\\pcsuite\\pcsuite.exe',
      '',
      'End of search: 1 match(es) found.',
    ].join('\r\n');
    const parsedReg = parseRegQueryUninstallOutput(regSample);
    assert.strictEqual(parsedReg.length, 1);
    assert.strictEqual(parsedReg[0].DisplayName, 'vivo办公套件');
    assert.strictEqual(parsedReg[0].DisplayIcon, 'E:\\vivo\\pcsuite\\pcsuite.exe');

    const rootDir = path.join(__dirname, '..');
    for (const rel of ['src/remote-pc.js', 'src/vivo-connector.js']) {
      const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
      assert.ok(!/powershell/i.test(src), `${rel} must not invoke powershell`);
    }
    for (const rel of ['src/service-manager.js', 'src/webdav-drive.js', 'src/ext-screen.js', 'src/camera-share.js']) {
      const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
      assert.ok(!/-WindowStyle['"\s,]+Hidden/i.test(src), `${rel} must not pass -WindowStyle Hidden`);
    }

    const extractFn = (name) => {
      const start = indexHtml.indexOf(`function ${name}(`);
      assert.ok(start > 0, `missing function ${name}`);
      return indexHtml.slice(start, start + 1050);
    };
    assert.ok(extractFn('openModalEl').includes(".classList.add('open')"));
    assert.ok(extractFn('closeModalEl').includes(".classList.remove('open')") && extractFn('closeModalEl').includes(".classList.add('closing')"));
    assert.ok(extractFn('openSidebarCustomizeModal').includes('openModalEl('));
    assert.ok(extractFn('closeSidebarCustomizeModal').includes('closeModalEl('));
    assert.ok(extractFn('openLogoutConfirmModal').includes('openModalEl('));
    assert.ok(extractFn('closeLogoutConfirmModal').includes('closeModalEl('));
    assert.ok(extractFn('openAppUpdateModal').includes('openModalEl('));
    assert.ok(extractFn('closeAppUpdateModal').includes('closeModalEl('));
    assert.ok(extractFn('closeDocPreviewModal').includes('closeModalEl('));
    assert.ok(indexHtml.includes('@keyframes cardFadeOutDown') && indexHtml.includes('@keyframes topbarFadeOutDown'));
    assert.ok(indexHtml.includes('@keyframes modalFadeOut') && indexHtml.includes('.modal-back.closing'));
    assert.ok(indexHtml.includes('function animatePageExit('));

    const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
    assert.ok(mainJs.includes('cloudSession.setPermissionRequestHandler('));
    assert.ok(mainJs.includes("setWebRTCIPHandlingPolicy('disable_non_proxied_udp')"));
    assert.ok(mainJs.includes('remotePcOptions:') && mainJs.includes('shell.openPath('));
    const cloudPreloadSrc = fs.readFileSync(path.join(rootDir, 'electron', 'cloud-webview-preload.js'), 'utf8');
    assert.ok(cloudPreloadSrc.includes('webFrame.executeJavaScript') && cloudPreloadSrc.includes('__vivoStunGuard') && cloudPreloadSrc.includes('mozilla1.com'));
    assert.ok(indexHtml.includes('__vivoStunGuard') && indexHtml.includes('mozilla1.com'));

    // 9. Sidebar order normalization (no cross-group leakage), tools stylus/earbuds adjacency & logs-last migration, modal-head layout, device info 4-cell cleanup & DnD guards
    const { normalizeSidebarOrder, DEFAULT_SIDEBAR_ORDER, SIDEBAR_ORDER_VERSION } = require('../src/app-prefs');
    assert.deepStrictEqual(DEFAULT_SIDEBAR_ORDER.items.tools, ['connect', 'relay', 'camera', 'earbuds', 'stylus', 'logs']);
    assert.strictEqual(SIDEBAR_ORDER_VERSION, 2);
    const customOrder = normalizeSidebarOrder({
      groups: ['cloud', 'tools', 'apps', 'devices'],
      items: {
        apps: ['docs', 'connect', 'notes', 'recorder'],
      },
    });
    assert.deepStrictEqual(customOrder.groups, ['cloud', 'tools', 'apps', 'devices']);
    assert.deepStrictEqual(customOrder.items.apps, ['docs', 'notes', 'recorder', 'album', 'calendar']);
    assert.ok(!customOrder.items.apps.includes('connect'), 'cross-group item must be stripped');
    // Pre-stylus saved tools order places stylus right after earbuds and keeps logs last
    assert.deepStrictEqual(
      normalizeSidebarOrder({ items: { tools: ['connect', 'relay', 'camera', 'earbuds', 'logs'] } }).items.tools,
      ['connect', 'relay', 'camera', 'earbuds', 'stylus', 'logs']
    );
    assert.deepStrictEqual(
      normalizeSidebarOrder({ items: { tools: ['earbuds', 'connect', 'relay', 'camera', 'logs'] } }).items.tools,
      ['earbuds', 'stylus', 'connect', 'relay', 'camera', 'logs']
    );
    store.update({ sidebarOrder: customOrder });
    const reloadedOrder = new AppPrefsStore({ configPath: prefsPath }).get().sidebarOrder;
    assert.deepStrictEqual(reloadedOrder.groups, ['cloud', 'tools', 'apps', 'devices']);
    assert.deepStrictEqual(reloadedOrder.items.apps, ['docs', 'notes', 'recorder', 'album', 'calendar']);

    // v1 persisted prefs with legacy-bugged [..., 'logs', 'stylus'] migrates to [..., 'earbuds', 'stylus', 'logs'] and persists v2
    const legacyPrefsPath = path.join(tmpDir, 'legacy-app-prefs.json');
    fs.writeFileSync(legacyPrefsPath, JSON.stringify({
      sidebarOrder: {
        groups: ['devices', 'apps', 'tools', 'cloud'],
        items: {
          tools: ['connect', 'relay', 'camera', 'earbuds', 'logs', 'stylus'],
        },
      },
    }), 'utf8');
    const migratedStore = new AppPrefsStore({ configPath: legacyPrefsPath });
    assert.deepStrictEqual(migratedStore.get().sidebarOrder.items.tools, ['connect', 'relay', 'camera', 'earbuds', 'stylus', 'logs']);
    const migratedOnDisk = JSON.parse(fs.readFileSync(legacyPrefsPath, 'utf8'));
    assert.strictEqual(migratedOnDisk.sidebarOrderVersion, 2);
    assert.deepStrictEqual(migratedOnDisk.sidebarOrder.items.tools, ['connect', 'relay', 'camera', 'earbuds', 'stylus', 'logs']);

    // Deliberate v2 user reorder placing logs above stylus must be preserved across reload
    migratedStore.update({ sidebarOrder: { items: { tools: ['connect', 'relay', 'camera', 'earbuds', 'logs', 'stylus'] } } });
    const reloadedV2 = new AppPrefsStore({ configPath: legacyPrefsPath }).get();
    assert.strictEqual(reloadedV2.sidebarOrderVersion, 2);
    assert.deepStrictEqual(reloadedV2.sidebarOrder.items.tools, ['connect', 'relay', 'camera', 'earbuds', 'logs', 'stylus']);

    assert.ok(indexHtml.includes('.modal-head {') && indexHtml.includes('justify-content: space-between;'));
    assert.ok(indexHtml.includes('function buildDeviceInfoCells('));
    assert.ok(indexHtml.includes('品牌 / 代号 / 系统'));
    assert.ok(indexHtml.includes('软件版本号'));
    assert.ok(!indexHtml.includes('最近心跳:'));
    assert.ok(!indexHtml.includes('Wi-Fi / P2P 频段'));
    assert.ok(indexHtml.includes('function applySidebarOrder('));
    assert.ok(indexHtml.includes('function _syncChildOrder('));
    assert.ok(indexHtml.includes('function scheduleNavAnimCleanup('));
    assert.ok(indexHtml.includes('scheduleNavAnimCleanup(navList)'));
    assert.ok(indexHtml.includes('scheduleNavAnimCleanup(navEarbudList)'));
    assert.ok(indexHtml.includes('function persistSidebarOrder('));
    assert.ok(indexHtml.includes('function initSidebarCustomizeDnD('));
    assert.ok(indexHtml.includes('data-sidebar-group-wrap="apps"'));
    assert.ok(indexHtml.includes('data-cust-group="apps"'));
    assert.ok(indexHtml.includes('data-cust-item="docs"'));
    for (const grp of ['devices', 'apps', 'tools', 'cloud']) {
      assert.ok(indexHtml.includes(`data-sidebar-group-toggle="${grp}"`), `missing sidebar group toggle for ${grp}`);
    }
    assert.ok(indexHtml.includes('function toggleSidebarGroup('));
    assert.ok(indexHtml.includes(':root[data-theme="light"] .art-phone i'));
    assert.ok(!indexHtml.includes('#8b909c'));

    // 10. Fast ES /version failover (2 attempts, unlock prompt) & file manager hint outside scroll table
    const vcSrc = fs.readFileSync(path.join(rootDir, 'src', 'vivo-connector.js'), 'utf8');
    assert.ok(vcSrc.includes('isEsMode ? 1'));
    assert.ok(vcSrc.includes('请先解锁手机屏幕后重试'));
    const fmHintIdx = indexHtml.indexOf('class="hint fm-usage-hint"');
    const fmWrapIdx = indexHtml.indexOf('id="fmDropWrap"');
    assert.ok(fmHintIdx > 0 && fmWrapIdx > fmHintIdx, 'fm-usage-hint must appear outside and above fmDropWrap');
    assert.ok(indexHtml.includes('autoConnectPreconnectDevices(targets, { maxRounds: 5, retryDelayMs: 0 })'));

    // 11. Card spring transform-origin, docs table rounded glass style & cloud sub-service transition
    const springOutBlock = indexHtml.slice(indexHtml.indexOf('.spring-card-out {'), indexHtml.indexOf('.topbar-fade-out {'));
    const springInBlock = indexHtml.slice(indexHtml.indexOf('.spring-card-in {'), indexHtml.indexOf('.cal-anim-enter {'));
    assert.ok(springOutBlock.includes('transform-origin: center top;'), '.spring-card-out must use transform-origin: center top');
    assert.ok(springInBlock.includes('transform-origin: center top;'), '.spring-card-in must use transform-origin: center top');
    assert.ok(indexHtml.includes('.docs-table-wrap {') && indexHtml.includes('border-radius: 18px;'));
    assert.ok(indexHtml.includes('.docs-table-head {') && indexHtml.includes('.docs-table-scroll {'));
    assert.ok(indexHtml.includes('.fm-table-head {') && indexHtml.includes('.fm-table-scroll {'));
    assert.ok(indexHtml.includes('scrollbar-gutter: stable;'));
    assert.ok(indexHtml.includes('table-layout: fixed;') && indexHtml.includes('border-collapse: separate;'));
    assert.ok(indexHtml.includes(':root[data-has-wallpaper="1"] .docs-table-wrap,'));
    assert.ok(indexHtml.includes(':root[data-has-wallpaper="1"] .docs-table-head {'));
    assert.ok(indexHtml.includes(':root[data-theme="light"][data-has-wallpaper="1"] .docs-table-wrap,'));
    assert.ok(indexHtml.includes('id="docsTableWrap" class="docs-table-wrap"'));
    const drawerTopIdx = indexHtml.indexOf('class="drawer-top"');
    const drawerCardIdx = indexHtml.indexOf('class="drawer-card"');
    assert.ok(drawerTopIdx > 0 && drawerCardIdx > drawerTopIdx && indexHtml.includes('drawer-profile-pill'), 'drawer-profile-pill must live in .drawer-top above .drawer-card');
    assert.ok(indexHtml.includes('id="drawerScrollHintUp"') && indexHtml.includes('id="drawerScrollHintDown"'));
    assert.ok(indexHtml.includes('@keyframes drawerHintBobUp') && indexHtml.includes('@keyframes drawerHintBobDown'));
    assert.ok(indexHtml.includes('function updateDrawerScrollHints('));
    assert.ok(indexHtml.includes('function navTo(page, { force = false, onProceed = null, immediate = false, forceTransition = false, onCommit = null } = {})'));
    assert.ok(indexHtml.includes('forceTransition: isSubServiceSwitch,'));

    // 12. Decoupled remoteControl lifecycle: CallbackServer rejects /remoteControl WS (403) so closing vivo-connect
    // never triggers vivocontrol TASKLIST(pcsuite.exe)->hideMainWindow, and launchDetachedWindowsExe detaches stdio.
    const { launchDetachedWindowsExe } = require('../src/remote-pc');
    const rcMockCb = new EventEmitter();
    const rcDetector = new VivoRemotePcDetector({ callbackServer: rcMockCb });
    const rcMockPeer = new EventEmitter();
    rcMockPeer.pathname = '/remoteControl';
    rcMockPeer.hashId = 'remoteControl';
    rcMockPeer.open = true;
    const rcSentFrames = [];
    const rcCloseCodes = [];
    rcMockPeer.sendText = (txt) => {
      rcSentFrames.push(txt);
      return true;
    };
    rcMockPeer.close = (code) => {
      rcCloseCodes.push(code);
      rcMockPeer.open = false;
      rcMockPeer.emit('close', code, '');
    };
    rcMockCb.emit('ws-connect', rcMockPeer);
    const rcCloseResult = await rcDetector.close();
    assert.strictEqual(rcCloseResult.ok, true);
    assert.strictEqual(rcCloseResult.closed, false);
    assert.strictEqual(rcCloseResult.detached, true);
    assert.strictEqual(rcSentFrames.length, 0, 'close() must NOT send close: shutdown frame to vivocontrol');
    assert.strictEqual(rcCloseCodes.length, 0);

    // Real PcsuiteCallbackServer upgrade behavior: /remoteControl -> 403, /vdfs -> 101
    const { PcsuiteCallbackServer } = require('../src/callback-server');
    const realCb = new PcsuiteCallbackServer({ port: 0, getAllConnectors: () => [] });
    await realCb.start();
    const cbPort = realCb.port;
    let vdfsConnected = false;
    let rcConnected = false;
    realCb.on('ws-connect', (p) => {
      if (String(p.pathname || '').toLowerCase() === '/remotecontrol') rcConnected = true;
      if (String(p.pathname || '').toLowerCase() === '/vdfs') vdfsConnected = true;
    });
    const probeWsUpgrade = (reqPath) => new Promise((resolve) => {
      const sock = require('net').connect(cbPort, '127.0.0.1', () => {
        sock.write(`GET ${reqPath} HTTP/1.1\r\nHost: 127.0.0.1:${cbPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      let head = '';
      const finish = () => { sock.destroy(); resolve(head); };
      sock.once('data', (chunk) => { head += chunk.toString('utf8'); finish(); });
      sock.once('close', finish);
      sock.once('error', finish);
      setTimeout(finish, 800);
    });
    try {
      const rcResp = await probeWsUpgrade('/remoteControl?hashId=remoteControl');
      assert.ok(rcResp.startsWith('HTTP/1.1 403 Forbidden'), `expected 403 for /remoteControl, got: ${rcResp}`);
      assert.strictEqual(rcConnected, false);
      const vdfsResp = await probeWsUpgrade('/vdfs?hashId=vdfs');
      assert.ok(vdfsResp.startsWith('HTTP/1.1 101 Switching Protocols'), `expected 101 for /vdfs, got: ${vdfsResp}`);
      assert.strictEqual(vdfsConnected, true);
    } finally {
      await realCb.stop();
    }

    // Detached Windows launch options
    let capturedSpawn = null;
    await launchDetachedWindowsExe('E:\\vivo\\pcsuite\\vivoControl\\vivocontrol.exe', (cmd, args, opts) => {
      capturedSpawn = { cmd, args, opts };
      const em = new EventEmitter();
      em.pid = 7777;
      em.unref = () => {};
      setImmediate(() => em.emit('spawn'));
      return em;
    });
    assert.strictEqual(capturedSpawn.cmd, 'cmd.exe');
    assert.deepStrictEqual(capturedSpawn.args, ['/d', '/c', 'start', '""', '"E:\\vivo\\pcsuite\\vivoControl\\vivocontrol.exe"']);
    assert.strictEqual(capturedSpawn.opts.detached, true);
    assert.strictEqual(capturedSpawn.opts.stdio, 'ignore');
    assert.strictEqual(capturedSpawn.opts.windowsHide, true);
    assert.strictEqual(capturedSpawn.opts.windowsVerbatimArguments, true);

    const serverJsSrc = fs.readFileSync(path.join(rootDir, 'src', 'server.js'), 'utf8');
    assert.ok(serverJsSrc.includes('remotePcDetector,') && serverJsSrc.includes('await remotePcDetector.close().catch(() => {});'));
    assert.ok(mainJs.includes('launchDetachedWindowsExe') && mainJs.includes('shell.openPath('));
    assert.ok(
      mainJs.includes('await runtime.remotePcDetector.close().catch(() => {});') &&
      mainJs.indexOf('runtime.remotePcDetector.close()') < mainJs.indexOf('runtime.callbackServer.stop()'),
      'main.js must call remotePcDetector.close() before callbackServer.stop()'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testGlobalSearchEndToEnd() {
  const {
    tokenizeQuery,
    buildMatchSnippet,
    searchLocalCaches,
    performGlobalSearch,
  } = require('../src/global-search');

  // 1. Tokenize & snippet helpers
  assert.deepStrictEqual(tokenizeQuery('  Alpha   alpha  Beta  '), ['alpha', 'beta']);
  const snippet = buildMatchSnippet('前缀说明内容'.repeat(6) + ' 目标关键词在这里出现 ' + '尾部内容'.repeat(6), ['目标关键词'], 40);
  assert.ok(snippet.includes('目标关键词'));

  // 2. Local cache search (notes / docs / calendar / recorder)
  const mockNotes = {
    notes: [
      { guid: 'n1', titleText: '周会纪要', previewText: '讨论了 vivo 轻连搜索方案', notebookGuid: 'nb1', updateTime: 1000 },
      { guid: 'n2', titleText: '购物清单', previewText: '牛奶 面包', notebookGuid: 'nb1', updateTime: 900 },
    ],
    documents: [
      { guid: 'd1', fileName: '季度报告.pdf', docType: 'pdf', displayExt: 'PDF', documentSize: 2048, sortTime: 2000 },
      { guid: 'd2', fileName: '方案草稿.docx', docType: 'word', displayExt: 'DOCX', documentSize: 1024, sortTime: 1500 },
    ],
  };
  const mockCal = {
    events: [
      { guid: 'c1', title: '产品方案评审', location: '3F 会议室', description: '评审全局搜索', startTime: 3000, friendlyName: '工作日历' },
    ],
  };
  const mockRec = {
    getList: () => [
      { id: 'r1', title: '搜索方案录音', fileName: 'search_plan.m4a', filePath: '/Recordings/search_plan.m4a', category: 'record', source: 'device', slot: 'phone', deviceName: 'vivo X300', fileSize: 4096, modifiedAt: 4000 },
    ],
  };

  const emptyLocal = searchLocalCaches({ query: '', notesManager: mockNotes, calendarManager: mockCal, recorderManager: mockRec });
  assert.strictEqual(emptyLocal.notes.length, 0);
  assert.strictEqual(emptyLocal.cachedCounts.notes, 2);
  assert.strictEqual(emptyLocal.cachedCounts.docs, 2);

  const hitLocal = searchLocalCaches({ query: '方案', notesManager: mockNotes, calendarManager: mockCal, recorderManager: mockRec });
  assert.strictEqual(hitLocal.notes.length, 1);
  assert.strictEqual(hitLocal.docs.length, 1);
  assert.strictEqual(hitLocal.calendar.length, 1);
  assert.strictEqual(hitLocal.recorder.length, 1);

  // 3. Concurrent device file search + single device timeout/error resilience
  const mockRegistry = new Map([
    ['phone', { status: 'connected', serial: 's-phone', deviceInfo: { mobileDeviceName: 'vivo X300' } }],
    ['pad', { status: 'connected', serial: 's-pad', deviceInfo: { mobileDeviceName: 'vivo Pad' } }],
  ]);
  const mockFileManager = {
    searchFiles: async (conn) => {
      if (conn.serial === 's-pad') {
        await new Promise((r) => setTimeout(r, 120));
        return { items: [{ name: 'late.txt', path: '/Download/late.txt', isDir: false, size: 10 }] };
      }
      return { items: [{ name: '方案汇总.pdf', path: '/Documents/方案汇总.pdf', isDir: false, size: 512, mtime: 5000 }] };
    },
  };
  const gsRes = await performGlobalSearch({
    query: '方案',
    limit: 10,
    deviceTimeoutMs: 40,
    notesManager: mockNotes,
    calendarManager: mockCal,
    recorderManager: mockRec,
    registry: mockRegistry,
    fileManager: mockFileManager,
  });
  assert.strictEqual(gsRes.ok, true);
  assert.strictEqual(gsRes.results.files.length, 1);
  assert.strictEqual(gsRes.results.files[0].slot, 'phone');
  assert.strictEqual(gsRes.results.files[0].dirPath, '/Documents');
  assert.strictEqual(gsRes.meta.deviceWarnings.length, 1);
  assert.strictEqual(gsRes.meta.deviceWarnings[0].slot, 'pad');
  assert.strictEqual(gsRes.counts.all, 5);

  // 3b. Real vivo device field shape (savePath / fileName / fileType / fileSize / date)
  const realShapeRes = await performGlobalSearch({
    query: '四级',
    limit: 10,
    notesManager: { notes: [], documents: [] },
    calendarManager: { events: [] },
    recorderManager: { getList: () => [] },
    registry: new Map([['phone', { status: 'connected', deviceInfo: { mobileDeviceName: 'vivo X300 Pro' } }]]),
    fileManager: {
      searchFiles: async () => ({
        items: [
          { fileName: '四级资料', savePath: '/storage/emulated/0/Download/四级资料', fileType: 1, date: 6000 },
          { fileName: '四级真题.zip', savePath: '/storage/emulated/0/Download/四级资料/四级真题.zip', fileType: 0, fileSize: 12345, date: 7000 },
        ],
      }),
    },
  });
  assert.strictEqual(realShapeRes.results.files.length, 2);
  const realDir = realShapeRes.results.files.find((f) => f.name === '四级资料');
  const realFile = realShapeRes.results.files.find((f) => f.name === '四级真题.zip');
  assert.ok(realDir && realDir.isDir === true && realDir.path === '/storage/emulated/0/Download/四级资料' && realDir.dirPath === '/storage/emulated/0/Download/四级资料');
  assert.ok(realFile && realFile.isDir === false && realFile.size === 12345 && realFile.mtime === 7000 && realFile.dirPath === '/storage/emulated/0/Download/四级资料');

  // 4. HTTP endpoint GET /api/search/global
  const app = createAppServer({ callbackPort: 0 });
  const port = await listenWithRetry(app.server, 0);
  try {
    const res = await new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port, path: '/api/search/global?q=test&includeDevices=0' }, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      }).on('error', reject);
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.ok, true);
    assert.strictEqual(res.data.query, 'test');
    assert.strictEqual(res.data.counts.all, 0);
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }

  // 5. UI guards in public/index.html
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const tbStart = html.indexOf('<div class="titlebar">');
  const tbEnd = html.indexOf('<div class="tb-ctl" id="tbCtl">');
  const gsInputIdx = html.indexOf('id="globalSearchInput"');
  assert.ok(tbStart > 0 && gsInputIdx > tbStart && gsInputIdx < tbEnd, '#globalSearchInput must sit centered inside .titlebar');
  const wrapCss = html.slice(html.indexOf('.tb-search-wrap {'), html.indexOf('.tb-search-box {'));
  assert.ok(wrapCss.includes('-webkit-app-region: no-drag;'), '.tb-search-wrap must be no-drag');
  assert.ok(html.includes('id="globalSearchPanel"') && html.includes('id="globalSearchTabs"'));
  assert.ok(html.includes('function openGlobalSearch(') && html.includes('function runGlobalSearch('));
  assert.ok(html.includes('Ctrl K'));
  const quickBtnCss = html.slice(html.indexOf('.gs-quick-btn {'), html.indexOf('.gs-quick-btn:hover'));
  assert.ok(quickBtnCss.includes('display: inline-flex;') && quickBtnCss.includes('align-items: center;'));
  assert.ok(html.includes('>跳转到</button>'));
  assert.ok(html.includes('async function switchActiveSlot(slot, { skipFmLoad = false } = {})'));
}

async function testDemoModeAndSidebarNavClippingFix() {
  const { AppPrefsStore } = require('../src/app-prefs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-demo-mode-test-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');
  try {
    // 1. AppPrefsStore defaults & persistence for demoMode
    const store = new AppPrefsStore({ configPath: prefsPath });
    assert.strictEqual(store.get().demoMode, false, 'demoMode should default to false');
    store.update({ demoMode: true });
    assert.strictEqual(new AppPrefsStore({ configPath: prefsPath }).get().demoMode, true, 'demoMode should persist true');
    store.update({ demoMode: false });
    assert.strictEqual(new AppPrefsStore({ configPath: prefsPath }).get().demoMode, false, 'demoMode should persist false');

    // 2. REST API /api/app/prefs and /api/status expose demoMode
    const app = createAppServer({ callbackPort: 0, appPrefsPath: prefsPath });
    const port = await listenWithRetry(app.server, 0);
    const reqJson = (method, reqPath, body = null) => new Promise((resolve, reject) => {
      const data = body ? Buffer.from(JSON.stringify(body)) : null;
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
      }, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
    try {
      const g0 = await reqJson('GET', '/api/app/prefs');
      assert.strictEqual(g0.status, 200);
      assert.strictEqual(g0.data.prefs.demoMode, false);
      const p1 = await reqJson('POST', '/api/app/prefs', { demoMode: true });
      assert.strictEqual(p1.status, 200);
      assert.strictEqual(p1.data.prefs.demoMode, true);
      const st = await reqJson('GET', '/api/status');
      assert.strictEqual(st.status, 200);
      assert.strictEqual(st.data.appPrefs.demoMode, true);
    } finally {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }

    // 3. Settings UI placement & sidebar top-clipping CSS fix in public/index.html
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const aboutIdx = html.indexOf('关于与更新');
    const demoCheckIdx = html.indexOf('id="demoModeCheck"');
    const aboutLinksIdx = html.indexOf('class="about-links"', aboutIdx);
    assert.ok(aboutIdx > 0 && demoCheckIdx > aboutIdx && demoCheckIdx < aboutLinksIdx, 'demoModeCheck must sit inside 关于与更新 card');
    assert.ok(html.includes('onchange="setDemoMode(this.checked)"'));

    const drawerScrollCss = html.slice(html.indexOf('.drawer-scroll {'), html.indexOf('.drawer-scroll::-webkit-scrollbar'));
    assert.ok(drawerScrollCss.includes('padding: 8px 6px;'), '.drawer-scroll must reserve top/bottom padding for focus ring and hover lift');

    // 4. Privacy masking & demo earbud exception
    assert.ok(html.includes('function isDemoMode()'));
    assert.ok(html.includes('function maskDeviceName('));
    assert.ok(html.includes('if (!isDemoMode() || isDemo)'));
    assert.ok(html.includes('const isDemoEarbud = Boolean(dev.isDemo);'));
    assert.ok(html.includes('const maskThisEarbud = demoMode && !isDemoEarbud;'));
    assert.ok(html.includes('本机蓝牙已就绪（演示模式已隐藏适配器信息）'));
    assert.ok(html.includes('const itemIsDemo = Boolean(d && d.isDemo);'));

    // 5. Simulated UI datasets for notes, docs, album, calendar, recorder
    for (const fn of [
      'function buildDemoNotesDataset()',
      'function buildDemoDocsDataset()',
      'function buildDemoAlbumDataset()',
      'function buildDemoCalendarDataset()',
      'function buildDemoRecorderDataset()',
      'function enterDemoAppMocks()',
      'function exitDemoAppMocks()',
      'function syncDemoModeState(',
    ]) {
      assert.ok(html.includes(fn), `missing ${fn}`);
    }

    // 6. Secondary windows respect demoMode
    const mainJs = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
    const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'mirror.html'), 'utf8');
    const relayHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'relay-popup.html'), 'utf8');
    assert.ok(mainJs.includes('currentAppPrefs.demoMode'));
    assert.ok(mirrorHtml.includes('/api/app/prefs') && mirrorHtml.includes('applyMirrorDeviceTitle'));
    assert.ok(relayHtml.includes('/api/app/prefs') && relayHtml.includes('maskRelayDeviceName'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testAiAssistantConfirmationAndTools() {
  const { AiConfigStore, AiAssistantService, normalizeChatCompletionsUrl, OFFICIAL_UPLOAD_DIR } = require('../src/ai-assistant');
  assert.strictEqual(OFFICIAL_UPLOAD_DIR, '/Download/vivo办公套件');
  assert.strictEqual(normalizeChatCompletionsUrl('https://api.deepseek.com'), 'https://api.deepseek.com/v1/chat/completions');
  assert.strictEqual(normalizeChatCompletionsUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1/chat/completions');
  assert.strictEqual(normalizeChatCompletionsUrl('http://127.0.0.1:11434/v1/chat/completions'), 'http://127.0.0.1:11434/v1/chat/completions');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-ai-test-'));
  const siblingDir = `${tmpDir}2`;
  fs.mkdirSync(siblingDir, { recursive: true });
  const cfgPath = path.join(tmpDir, 'ai-config.json');
  const prefsPath = path.join(tmpDir, 'app-prefs.json');
  const sampleFile = path.join(tmpDir, 'secret-note.txt');
  const sampleImg = path.join(tmpDir, 'photo.jpg');
  fs.writeFileSync(sampleFile, 'hello ai', 'utf8');
  fs.writeFileSync(sampleImg, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));

  try {
    // 1. AiConfigStore persistence, masking, and demo redaction
    const cfgStore = new AiConfigStore({ configPath: cfgPath });
    cfgStore.update({ baseUrl: 'https://api.deepseek.com', apiKey: 'sk-1234567890abcdef', model: 'deepseek-chat', allowedPcDirs: [tmpDir] });
    const pub = cfgStore.getPublic({ demoMode: false, defaultPcDirs: [tmpDir] });
    assert.strictEqual(pub.hasApiKey, true);
    assert.ok(!pub.apiKeyMasked.includes('567890'), 'raw API key must never leak');
    assert.strictEqual(pub.apiKeyMasked, 'sk-1••••cdef');
    const pubDemo = cfgStore.getPublic({ demoMode: true, defaultPcDirs: [tmpDir] });
    assert.strictEqual(pubDemo.baseUrl, '');
    assert.strictEqual(pubDemo.apiKeyMasked, '••••••••');
    assert.deepStrictEqual(pubDemo.allowedPcDirs, []);

    // 2. Sandbox containment & denylist
    const aiDirect = new AiAssistantService({
      configPath: cfgPath,
      getReceiveDir: () => tmpDir,
    });
    assert.strictEqual(aiDirect.resolveAllowedPcPath(sampleFile, { mustExist: true }), path.resolve(sampleFile));
    assert.throws(() => aiDirect.resolveAllowedPcPath(path.join(siblingDir, 'escape.txt')), /不在允许访问/);
    assert.throws(() => aiDirect.resolveAllowedPcPath(cfgPath), /敏感配置文件/);
    if (process.platform === 'win32') {
      assert.throws(() => aiDirect.resolveAllowedPcPath('C:\\Windows\\System32\\cmd.exe'), /系统目录/);
    }

    // 3. Mocked LLM server-side action confirmation end-to-end
    const llmQueue = [];
    const mockFetch = async () => {
      const next = llmQueue.shift() || { role: 'assistant', content: '已完成处理。' };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ choices: [{ message: next }] }),
      };
    };

    const app = createAppServer({
      callbackPort: 0,
      appPrefsPath: prefsPath,
      aiConfigPath: cfgPath,
      aiFetchImpl: mockFetch,
    });
    // Inject connected mock phone for album_upload / phone checks
    app.aiAssistant.getTargetConnector = (slot) => (slot === 'phone' ? {
      slot: 'phone',
      status: 'connected',
      deviceType: 'phone',
      deviceInfo: { mobileDeviceName: 'Test Phone' },
    } : null);
    app.aiAssistant.notesManager = {
      notes: [],
      notebooks: [],
      async getNoteDetail(guid) {
        if (guid === 'hw') return { guid: 'hw', title: '手写', type: 100, isHandwrite: true, content: '' };
        if (guid === 'lk') return { guid: 'lk', title: '加密', encryptType: 1, isLocked: true, content: '' };
        if (guid === 'att') return { guid: 'att', title: '带图', type: 0, content: '<p>text</p><img src="/api/notes/media/1" />' };
        return { guid, title: '普通', type: 0, content: '<p>old</p>' };
      },
      async saveNote(payload) {
        return { guid: payload.guid || 'n-new', saved: payload };
      },
    };
    const port = await listenWithRetry(app.server, 0);
    const reqJson = (method, reqPath, body = null) => new Promise((resolve, reject) => {
      const data = body ? Buffer.from(JSON.stringify(body)) : null;
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
      }, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });

    try {
      // 3a. Read-only tool executes automatically; pc_delete pauses for confirmation
      llmQueue.push(
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'tc-r1', type: 'function', function: { name: 'list_pc_files', arguments: JSON.stringify({ dirPath: tmpDir }) } }],
        },
        {
          role: 'assistant',
          content: '我准备删除该文件，请确认。',
          tool_calls: [{ id: 'tc-d1', type: 'function', function: { name: 'pc_delete', arguments: JSON.stringify({ targetPath: sampleFile }) } }],
        }
      );
      const chat1 = await reqJson('POST', '/api/ai/chat', { sessionId: 's1', message: '删掉 secret-note.txt' });
      assert.strictEqual(chat1.status, 200);
      assert.strictEqual(chat1.data.awaitingConfirmation, true);
      assert.strictEqual(chat1.data.pendingActions.length, 1);
      assert.strictEqual(chat1.data.pendingActions[0].risk, 'high');
      assert.ok(fs.existsSync(sampleFile), 'file MUST NOT be deleted before user approval');

      // 3b. Rejecting leaves file untouched
      llmQueue.push({ role: 'assistant', content: '已按你的要求取消删除。' });
      const rej = await reqJson('POST', '/api/ai/action/decide', {
        sessionId: 's1',
        actionId: chat1.data.pendingActions[0].actionId,
        decision: 'reject',
      });
      assert.strictEqual(rej.status, 200);
      assert.strictEqual(rej.data.action.status, 'rejected');
      assert.ok(fs.existsSync(sampleFile), 'file MUST remain after rejection');

      // 3c. Approving deletes ONCE, replay is rejected with 409
      llmQueue.push({ role: 'assistant', content: '确认删除该文件。', tool_calls: [{ id: 'tc-d2', type: 'function', function: { name: 'pc_delete', arguments: JSON.stringify({ targetPath: sampleFile }) } }] });
      const chat2 = await reqJson('POST', '/api/ai/chat', { sessionId: 's1', message: '现在确认删除' });
      assert.strictEqual(chat2.data.pendingActions.length, 1);
      const actId2 = chat2.data.pendingActions[0].actionId;
      llmQueue.push({ role: 'assistant', content: '已删除文件。' });
      const appRes = await reqJson('POST', '/api/ai/action/decide', { sessionId: 's1', actionId: actId2, decision: 'approve' });
      assert.strictEqual(appRes.status, 200);
      assert.strictEqual(appRes.data.action.status, 'executed');
      assert.strictEqual(fs.existsSync(sampleFile), false, 'file should be deleted after approval');
      const replay = await reqJson('POST', '/api/ai/action/decide', { sessionId: 's1', actionId: actId2, decision: 'approve' });
      assert.strictEqual(replay.status, 409, 'duplicate approval replay must be rejected');

      // 3d. album_upload validates media extension & defaults targetDir to /Download/vivo办公套件
      const badExt = path.join(tmpDir, 'bad.exe');
      fs.writeFileSync(badExt, 'x');
      await assert.rejects(
        () => app.aiAssistant._findTool('album_upload').prepare({ slot: 'phone', paths: [badExt] }),
        /仅支持图片\/视频/
      );
      const okAlb = await app.aiAssistant._findTool('album_upload').prepare({ slot: 'phone', paths: [sampleImg] });
      assert.strictEqual(okAlb.normalizedArgs.targetDir, '/Download/vivo办公套件');

      // 3e. edit_note blocks handwrite, locked, and replace-with-attachments, allows append
      const editTool = app.aiAssistant._findTool('edit_note');
      await assert.rejects(() => editTool.prepare({ guid: 'hw', mode: 'append', markdown: 'hi' }), /手写笔记/);
      await assert.rejects(() => editTool.prepare({ guid: 'lk', mode: 'append', markdown: 'hi' }), /加锁/);
      await assert.rejects(() => editTool.prepare({ guid: 'att', mode: 'replace', markdown: 'hi' }), /包含图片或附件/);
      const okAppend = await editTool.prepare({ guid: 'att', mode: 'append', markdown: '补充内容' });
      assert.strictEqual(okAppend.risk, 'medium');

      // 3f. demoMode blocks real action tools (except turning off demo_mode)
      app.appPrefs.update({ demoMode: true });
      await assert.rejects(() => app.aiAssistant._findTool('pc_mkdir').prepare({ dirPath: path.join(tmpDir, 'd') }), /演示模式/);
      await assert.rejects(() => app.aiAssistant._findTool('toggle_feature').prepare({ feature: 'clipboard', enabled: true }), /演示模式/);
      const okTurnOffDemo = await app.aiAssistant._findTool('toggle_feature').prepare({ feature: 'demo_mode', enabled: false });
      assert.strictEqual(okTurnOffDemo.normalizedArgs.feature, 'demo_mode');
    } finally {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }

    // 4. UI & Electron guards
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const aiHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'ai-assistant.html'), 'utf8');
    const mainJs = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');

    const searchWrapStart = indexHtml.indexOf('id="globalSearchWrap"');
    const searchWrapEnd = indexHtml.indexOf('<div class="tb-ctl" id="tbCtl">');
    const aiBtnIdx = indexHtml.indexOf('id="btnOpenAiAssistant"');
    assert.ok(aiBtnIdx > searchWrapStart && aiBtnIdx < searchWrapEnd, 'AI button must sit next to global search box, not in sidebar');
    const aiBtnEndIdx = indexHtml.indexOf('</button>', aiBtnIdx);
    const aiBtnMarkup = indexHtml.slice(indexHtml.lastIndexOf('<button', aiBtnIdx), aiBtnEndIdx + 9);
    assert.ok(!/\stitle=/.test(aiBtnMarkup), 'AI button must not have a hover title tooltip');
    assert.ok(aiBtnMarkup.includes('<span class="tb-ai-label">AI 助手</span>'), 'AI button must contain expanding AI 助手 label');
    assert.ok(!indexHtml.includes('.tb-search-wrap.has-island {'), '.tb-search-wrap must not resize when music pill appears');
    const miPillCss = indexHtml.slice(indexHtml.indexOf('.mi-pill {'), indexHtml.indexOf(':root[data-theme="light"] .mi-pill {'));
    assert.ok(miPillCss.includes('right: calc(100% + 8px);'), '.mi-pill must anchor left of search wrap to expand leftward');
    const aiBtnCss = indexHtml.slice(indexHtml.indexOf('button.tb-ai-btn {'), indexHtml.indexOf('button.tb-ai-btn svg {'));
    assert.ok(aiBtnCss.includes('left: calc(100% + 8px);'), 'button.tb-ai-btn must anchor right of search wrap to expand rightward');
    const drawerStart = indexHtml.indexOf('<aside class="drawer">');
    const drawerEnd = indexHtml.indexOf('</aside>', drawerStart);
    assert.ok(!indexHtml.slice(drawerStart, drawerEnd).includes('btnOpenAiAssistant'), 'AI button must NOT be in sidebar');
    assert.ok(indexHtml.includes("targetDir: '/Download/vivo办公套件'"), 'album upload must default to /Download/vivo办公套件');
    assert.ok(!indexHtml.includes('/Pictures/vivo轻连'), 'old /Pictures/vivo轻连 upload dir should be replaced');
    assert.ok(indexHtml.includes("es.addEventListener('calendar-updated'"));

    assert.ok(aiHtml.includes('id="settingsPanel"') && aiHtml.includes('id="aiBaseUrl"') && aiHtml.includes('id="aiApiKey"') && aiHtml.includes('id="aiModel"'));
    assert.ok(aiHtml.includes('确认执行') && aiHtml.includes('拒绝取消'));
    assert.ok(mainJs.includes('function openAiAssistantWindow()') && mainJs.includes('onOpenAiWindow: () => openAiAssistantWindow()'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(siblingDir, { recursive: true, force: true });
  }
}

async function testAutoLaunchSettingAndElectronGuard() {
  const { AppPrefsStore } = require('../src/app-prefs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-autolaunch-test-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');
  try {
    // 1. Defaults & persistence
    const store = new AppPrefsStore({ configPath: prefsPath });
    assert.strictEqual(store.get().autoLaunch, false);
    assert.strictEqual(store.get().autoLaunchMinimized, false);
    store.update({ autoLaunch: true, autoLaunchMinimized: true });
    const reloaded = new AppPrefsStore({ configPath: prefsPath }).get();
    assert.strictEqual(reloaded.autoLaunch, true);
    assert.strictEqual(reloaded.autoLaunchMinimized, true);

    // 2. REST API /api/app/prefs & /api/status + rollback on failure
    const appliedCalls = [];
    let shouldFail = false;
    const app = createAppServer({
      callbackPort: 0,
      appPrefsPath: prefsPath,
      onApplyAutoLaunch: async (prefs) => {
        appliedCalls.push({ autoLaunch: prefs.autoLaunch, autoLaunchMinimized: prefs.autoLaunchMinimized });
        if (shouldFail) return { ok: false, error: '系统拒绝写入启动项' };
        return { ok: true, supported: true };
      },
    });
    const port = await listenWithRetry(app.server, 0);
    const reqJson = (method, reqPath, body = null) => new Promise((resolve, reject) => {
      const data = body ? Buffer.from(JSON.stringify(body)) : null;
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
      }, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
    try {
      const st = await reqJson('GET', '/api/status');
      assert.strictEqual(st.status, 200);
      assert.strictEqual(st.data.canAutoLaunch, true);

      const g0 = await reqJson('GET', '/api/app/prefs');
      assert.strictEqual(g0.status, 200);
      assert.strictEqual(g0.data.canAutoLaunch, true);

      const okRes = await reqJson('POST', '/api/app/prefs', { autoLaunch: false, autoLaunchMinimized: false });
      assert.strictEqual(okRes.status, 200);
      assert.strictEqual(okRes.data.prefs.autoLaunch, false);
      assert.strictEqual(appliedCalls.length, 1);

      shouldFail = true;
      const failRes = await reqJson('POST', '/api/app/prefs', { autoLaunch: true });
      assert.strictEqual(failRes.status, 500);
      assert.strictEqual(failRes.data.ok, false);
      assert.ok(failRes.data.error.includes('系统拒绝'));
      assert.strictEqual(failRes.data.prefs.autoLaunch, false, 'failed autoLaunch update must roll back persisted pref');
      assert.strictEqual(app.appPrefs.get().autoLaunch, false);
    } finally {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }

    // 3. Electron main.js & UI guards
    const mainJs = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
    assert.ok(mainJs.includes('function applyAutoLaunchSettings('));
    assert.ok(mainJs.includes('app.setLoginItemSettings('));
    assert.ok(mainJs.includes('--autostart-minimized'));
    assert.ok(mainJs.includes('onApplyAutoLaunch: (nextPrefs) => applyAutoLaunchSettings(nextPrefs)'));

    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(indexHtml.includes('id="autoLaunchCheck"') && indexHtml.includes('id="autoLaunchMinimizedCheck"'));
    assert.ok(indexHtml.includes('async function setAutoLaunch(') && indexHtml.includes('async function setAutoLaunchMinimized('));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testTrayBatteryAlertsRelayAnimAndCloudTranscript() {
  const { BatteryAlertTracker, buildTrayBatterySummary, TRAY_TOOLTIP_MAX } = require('../src/battery-monitor');
  const { formatCloudTranscriptData, VivoRecorderManager } = require('../src/vivo-recorder');
  const { AdbManager } = require('../src/adb-manager');

  // 1. BatteryAlertTracker: device numeric + non-ADB flag + hysteresis + demo masking
  const tracker = new BatteryAlertTracker();
  let alerts = tracker.evaluateDevices([
    { slot: 'phone', connected: true, deviceType: 'phone', deviceName: 'X200 Pro', deviceInfo: { batteryLevel: 20, batteryCharging: false } },
  ], { demoMode: false });
  assert.strictEqual(alerts.length, 1);
  assert.strictEqual(alerts[0].kind, 'device-low-battery');
  assert.ok(alerts[0].title.includes('X200 Pro'));

  // Duplicate at 18% should not re-alert
  alerts = tracker.evaluateDevices([
    { slot: 'phone', connected: true, deviceType: 'phone', deviceName: 'X200 Pro', deviceInfo: { batteryLevel: 18, batteryCharging: false } },
  ], { demoMode: false });
  assert.strictEqual(alerts.length, 0);

  // Charging or rising to 25% resets hysteresis
  alerts = tracker.evaluateDevices([
    { slot: 'phone', connected: true, deviceType: 'phone', deviceName: 'X200 Pro', deviceInfo: { batteryLevel: 26, batteryCharging: false } },
  ], { demoMode: false });
  assert.strictEqual(alerts.length, 0);
  alerts = tracker.evaluateDevices([
    { slot: 'phone', connected: true, deviceType: 'phone', deviceName: 'X200 Pro', deviceInfo: { batteryLevel: 19, batteryCharging: false } },
  ], { demoMode: true });
  assert.strictEqual(alerts.length, 1);
  assert.ok(alerts[0].title.includes('演示手机'));
  assert.ok(!alerts[0].title.includes('X200 Pro'));

  // Non-ADB isLowBattery rising edge on tablet
  alerts = tracker.evaluateDevices([
    { slot: 'pad', connected: true, deviceType: 'pad', deviceName: 'vivo Pad3', deviceInfo: { isLowBattery: true } },
  ], { demoMode: false });
  assert.strictEqual(alerts.length, 1);
  assert.ok(alerts[0].title.includes('vivo Pad3'));
  assert.strictEqual(
    tracker.evaluateDevices([
      { slot: 'pad', connected: true, deviceType: 'pad', deviceName: 'vivo Pad3', deviceInfo: { isLowBattery: true } },
    ]).length,
    0
  );

  // 2. Earbud low battery & full charge (skipping stale & demo earbuds)
  assert.strictEqual(
    tracker.evaluateEarbuds({ connected: true, isDemo: true, left: { level: 10, charging: false } }).length,
    0
  );
  alerts = tracker.evaluateEarbuds({
    connected: true,
    deviceName: 'TWS 4',
    left: { level: 15, charging: false, isStale: false },
    right: { level: 10, charging: false, isStale: true },
    case: { level: 92, charging: true, isStale: false },
  }, { demoMode: false });
  assert.strictEqual(alerts.length, 1);
  assert.strictEqual(alerts[0].kind, 'earbud-low-battery');
  assert.strictEqual(alerts[0].part, 'left');

  // Reaches 100% after seen charging below full -> full alert fires once
  alerts = tracker.evaluateEarbuds({
    connected: true,
    deviceName: 'TWS 4',
    left: { level: 100, charging: true, isStale: false },
    case: { level: 100, charging: false, isStale: false },
  }, { demoMode: true });
  assert.strictEqual(alerts.length, 2);
  assert.ok(alerts.every((a) => a.kind === 'earbud-full-battery'));
  assert.ok(alerts.every((a) => a.title.includes('蓝牙耳机') && !a.title.includes('TWS 4')));
  assert.strictEqual(
    tracker.evaluateEarbuds({
      connected: true,
      deviceName: 'TWS 4',
      left: { level: 100, charging: true, isStale: false },
      case: { level: 100, charging: false, isStale: false },
    }).length,
    0
  );

  // 3. buildTrayBatterySummary formatting & 127-char tooltip cap
  const summary = buildTrayBatterySummary({
    devices: [
      { slot: 'phone', connected: true, deviceType: 'phone', deviceName: 'X200', deviceInfo: { batteryLevel: 82, batteryCharging: true } },
      { slot: 'pad', connected: true, deviceType: 'pad', deviceName: 'Pad', deviceInfo: { isLowBattery: true } },
      { slot: 'phone-2', connected: true, deviceType: 'phone', deviceName: 'Other', deviceInfo: {} },
    ],
    earbuds: { connected: true, deviceName: 'TWS 4', left: { level: 90, charging: false }, right: { level: 85, charging: false }, case: { level: 100, charging: true } },
    demoMode: false,
  });
  assert.ok(summary.tooltip.includes('X200: 82% ⚡'));
  assert.ok(summary.tooltip.includes('Pad: 低电量'));
  assert.ok(summary.tooltip.includes('Other: ?'));
  assert.ok(summary.tooltip.includes('TWS 4: 左90% 右85% 盒100%⚡'));
  const longSummary = buildTrayBatterySummary({
    devices: Array.from({ length: 10 }, (_, i) => ({
      slot: `phone-${i}`,
      connected: true,
      deviceType: 'phone',
      deviceName: `VeryLongDeviceNameModel_${i}_Pro_Ultra_Edition`,
      deviceInfo: { batteryLevel: 50 + i },
    })),
  });
  assert.ok(longSummary.tooltip.length <= TRAY_TOOLTIP_MAX);

  // 4. AdbManager.getBatteryStatus parses dumpsys battery
  const adb = new AdbManager();
  adb._safeShell = async (_s, args) => {
    assert.deepStrictEqual(args, ['dumpsys', 'battery']);
    return 'Current Battery Service state:\n  AC powered: false\n  USB powered: true\n  level: 64\n  scale: 100\n  status: 2\n';
  };
  const bat = await adb.getBatteryStatus('SER123');
  assert.deepStrictEqual(bat, { batteryLevel: 64, batteryCharging: true });

  // 5. Cloud recording transcript formatting
  const formatted = formatCloudTranscriptData(
    [
      { speaker: '张三', startTime: 65000, content: '第一条转写' },
      { content: '第二条转写' },
    ],
    [{ summary: '核心结论一' }, '核心结论二']
  );
  assert.strictEqual(formatted.hasSummary, true);
  assert.strictEqual(formatted.hasTranscript, true);
  assert.strictEqual(formatted.summaryText, '核心结论一\n核心结论二');
  assert.ok(formatted.transcriptText.includes('[01:05 张三] 第一条转写'));
  assert.strictEqual(formatted.segments.length, 2);

  const recMgr = new VivoRecorderManager();
  const normalized = recMgr._normalizeCloudItem({
    localId: 'L1',
    guid: 'G1',
    title: '云端会议录音',
    moduleData: JSON.stringify({
      mRecognizeItemInfoBean: { recognizeResultList: [{ speaker: '主持人', time: 12000, content: '开场白' }] },
      mTextArrangementItemInfoBean: { summaryText: 'AI 摘要内容' },
    }),
  });
  assert.strictEqual(normalized.hasSummary, true);
  assert.strictEqual(normalized.hasTranscript, true);
  assert.strictEqual(normalized.summaryText, 'AI 摘要内容');
  assert.ok(normalized.transcriptText.includes('开场白'));

  // 6. Electron main.js / relay-popup.html / index.html structural guards
  const rootDir = path.join(__dirname, '..');
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  assert.ok(mainJs.includes('onBatteryStateChange: (summary) => updateTraySummary(summary)'));
  assert.ok(mainJs.includes('onDesktopNotify: (alert) => showDesktopNotification(alert)'));
  assert.ok(mainJs.includes('ensureAppTray();'));
  assert.ok(mainJs.includes('new Notification('));

  const relayHtml = fs.readFileSync(path.join(rootDir, 'public', 'relay-popup.html'), 'utf8');
  assert.ok(relayHtml.includes('@keyframes popOut'));
  assert.ok(relayHtml.includes('.card.leaving'));
  assert.ok(relayHtml.includes('dismissCallCard('));

  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('function renderHomeBatteryBadge('));
  assert.ok(indexHtml.includes('仅 ADB 连接时可读取'));
  assert.ok(!indexHtml.includes('>心跳: 0<'));
  assert.ok(indexHtml.includes('openCloudRecorderTranscript('));
  assert.ok(indexHtml.includes('exportCurrentRecorderTranscriptToNote('));
  assert.ok(indexHtml.includes('copyCurrentRecorderTranscript('));
  assert.ok(indexHtml.includes('rec-summary-panel'));

  // 7. Server PHONE_UPLOAD_POWER_STATUS & battery callbacks integration check
  const serverJs = fs.readFileSync(path.join(rootDir, 'src', 'server.js'), 'utf8');
  assert.ok(serverJs.includes("PHONE_UPLOAD_POWER_STATUS:"));
  assert.ok(serverJs.includes('adbBatteryPollTimer'));
}

async function testWirelessAdbBatteryReadingAndCleanup() {
  const { AdbManager } = require('../src/adb-manager');

  // 1. classifyTransport handles both ip:port and mDNS wireless serials
  assert.strictEqual(AdbManager.classifyTransport('adb-1234._adb-tls-connect._tcp'), 'wireless');
  assert.strictEqual(AdbManager.classifyTransport('192.168.1.10:37891'), 'wireless');
  assert.strictEqual(AdbManager.classifyTransport('ABCDEF123456'), 'usb');

  // 2. getBatteryStatus falls back to sysfs when dumpsys battery is empty
  const adb = new AdbManager();
  adb._safeShell = async (_s, args) => {
    const cmd = args.join(' ');
    if (cmd === 'dumpsys battery') return '';
    if (cmd === 'cat /sys/class/power_supply/battery/capacity') return '58';
    if (cmd === 'cat /sys/class/power_supply/battery/status') return 'Charging';
    return '';
  };
  const sysfsBat = await adb.getBatteryStatus('192.168.1.10:5555');
  assert.deepStrictEqual(sysfsBat, { batteryLevel: 58, batteryCharging: true });

  // 3. queryDeviceInfo falls back to getBatteryStatus when batched batteryBlock is empty
  const adb2 = new AdbManager();
  adb2.runAdb = async (args) => {
    if (args.includes('get-state')) return { stdout: 'device\n', stderr: '' };
    return { stdout: '', stderr: '' };
  };
  adb2._queryBatchedDeviceProps = async () => ({
    vivoMarket: 'vivo X200',
    brandProp: 'vivo',
    manufacturerProp: 'vivo',
    modelProp: 'V2405A',
    serialno: 'HW-WL-01',
    batteryBlock: '',
  });
  let batFallbackCalls = 0;
  adb2.getBatteryStatus = async (serial) => {
    assert.strictEqual(serial, '192.168.1.20:5555');
    batFallbackCalls += 1;
    return { batteryLevel: 43, batteryCharging: false };
  };
  const info = await adb2.queryDeviceInfo('192.168.1.20:5555');
  assert.strictEqual(batFallbackCalls, 1);
  assert.strictEqual(info.batteryLevel, 43);
  assert.strictEqual(info.batteryCharging, false);

  // 4. End-to-end with createAppServer: wireless-connect immediately reads battery,
  // disconnect clears ADB-sourced battery, and alreadyConnected /api/adb/connect merges battery
  const traySummaries = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-wl-bat-'));
  const app = createAppServer({
    callbackPort: 0,
    appPrefsPath: path.join(tmpDir, 'app-prefs.json'),
    savedDevicesPath: path.join(tmpDir, 'saved-devices.json'),
    onBatteryStateChange: (summary) => traySummaries.push(summary),
  });
  const port = await listenWithRetry(app.server, 0);
  const reqJson = (method, urlPath, body = null) => new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
    }, (resp) => {
      const chunks = [];
      resp.on('data', (c) => chunks.push(c));
      resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });

  try {
    // Simulate a connected LAN :10380 vivo phone without batteryLevel
    const phoneConn = app.registry.get('phone');
    phoneConn.status = 'connected';
    phoneConn.mode = 'lan';
    phoneConn.ip = '192.168.1.30';
    phoneConn.hardwareId = 'HW-WL-30';
    phoneConn.deviceInfo = {
      mobileDeviceName: 'X200 Pro',
      deviceType: 'phone',
      batteryLevel: null,
      batteryCharging: false,
    };

    const wlSerial = '192.168.1.30:37891';
    const wlDevice = {
      serial: wlSerial,
      state: 'device',
      transport: 'wireless',
      hardwareId: 'HW-WL-30',
      model: 'X200 Pro',
      rawModel: 'V2405A',
      brand: 'vivo',
      brandLabel: 'vivo',
      isVivoBrand: true,
      deviceType: 'phone',
      pcsuiteInstalled: true,
      _enriched: true,
    };
    app.adbManager.connectWireless = async () => ({ ok: true, serial: wlSerial, message: `connected to ${wlSerial}` });
    app.adbManager.listDevices = async () => [wlDevice];
    app.adbManager.getBatteryStatus = async (s) => {
      assert.strictEqual(s, wlSerial);
      return { batteryLevel: 77, batteryCharging: true };
    };

    const wlRes = await reqJson('POST', '/api/adb/wireless-connect', { ip: '192.168.1.30', port: 37891 });
    assert.strictEqual(wlRes.status, 200);
    assert.strictEqual(wlRes.data.connections.phone.deviceInfo.batteryLevel, 77);
    assert.strictEqual(wlRes.data.connections.phone.deviceInfo.batteryCharging, true);
    assert.ok(traySummaries.some((s) => s.tooltip.includes('77% ⚡')));

    // Disconnecting wireless ADB while LAN stays connected clears ADB-sourced battery
    app.applyAdbDevices([]);
    assert.strictEqual(phoneConn.deviceInfo.batteryLevel, null);
    assert.strictEqual(phoneConn.deviceInfo.batteryCharging, false);
    assert.ok(traySummaries[traySummaries.length - 1].tooltip.includes('X200 Pro: ?'));

    // alreadyConnected /api/adb/connect merges queriedInfo battery into existing LAN connector
    app.adbManager.queryDeviceInfo = async () => ({
      mobileDeviceName: 'X200 Pro',
      deviceType: 'phone',
      hardwareId: 'HW-WL-30',
      wlanIp: '192.168.1.30',
      isVivoBrand: true,
      batteryLevel: 63,
      batteryCharging: false,
    });
    app.adbManager.getBatteryStatus = async () => ({ batteryLevel: 63, batteryCharging: false });
    const mergeRes = await reqJson('POST', '/api/adb/connect', { serial: wlSerial });
    assert.strictEqual(mergeRes.status, 200);
    assert.strictEqual(mergeRes.data.alreadyConnected, true);
    assert.strictEqual(phoneConn.deviceInfo.batteryLevel, 63);
    assert.strictEqual(phoneConn.deviceInfo.batteryCharging, false);
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testPreconnectIpAutoFillMdnsAndAutoWirelessAdb() {
  const { AppPrefsStore } = require('../src/app-prefs');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-mdns-auto-'));
  try {
    // 1. AppPrefsStore defaults & persistence for autoWirelessAdb
    const cfgPath = path.join(tmpDir, 'app-prefs.json');
    const store = new AppPrefsStore({ configPath: cfgPath });
    assert.strictEqual(store.get().autoWirelessAdb, true);
    store.update({ autoWirelessAdb: false });
    const reloaded = new AppPrefsStore({ configPath: cfgPath });
    assert.strictEqual(reloaded.get().autoWirelessAdb, false);
    reloaded.update({ autoWirelessAdb: true });
    assert.strictEqual(new AppPrefsStore({ configPath: cfgPath }).get().autoWirelessAdb, true);

    // 2. End-to-end server test: /api/adb/mdns, /api/adb/wireless-auto, and auto-connect on state=connected
    const app = createAppServer({
      callbackPort: 0,
      appPrefsPath: path.join(tmpDir, 'server-prefs.json'),
      savedDevicesPath: path.join(tmpDir, 'saved-devices.json'),
    });
    const port = await listenWithRetry(app.server, 0);
    const reqJson = (method, urlPath, body = null) => new Promise((resolve, reject) => {
      const data = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
      }, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });

    try {
      const targetIp = '192.168.1.40';
      const dynPort = 41289;
      const wlSerial = `${targetIp}:${dynPort}`;
      const connectAttempts = [];
      let wlOnline = false;
      const wlDevice = {
        serial: wlSerial,
        state: 'device',
        transport: 'wireless',
        hardwareId: 'HW-PAD-40',
        model: 'vivo Pad3',
        brand: 'vivo',
        brandLabel: 'vivo',
        isVivoBrand: true,
        deviceType: 'pad',
        pcsuiteInstalled: true,
        _enriched: true,
      };

      app.adbManager.listMdnsConnectServices = async () => [
        { name: 'adb-pad-01', serviceType: '_adb-tls-connect._tcp', ip: targetIp, port: dynPort, serial: wlSerial },
      ];
      app.adbManager.connectWireless = async (ip, p) => {
        connectAttempts.push(`${ip}:${p}`);
        if (Number(p) !== dynPort) throw new Error('connection refused');
        wlOnline = true;
        return { ok: true, serial: `${ip}:${p}`, message: `connected to ${ip}:${p}` };
      };
      app.adbManager.listDevices = async () => (wlOnline ? [wlDevice] : []);
      app.adbManager.getBatteryStatus = async (s) => {
        assert.strictEqual(s, wlSerial);
        return { batteryLevel: 88, batteryCharging: false };
      };

      // GET /api/adb/mdns returns discovered dynamic port
      const mdnsRes = await reqJson('GET', '/api/adb/mdns');
      assert.strictEqual(mdnsRes.status, 200);
      assert.strictEqual(mdnsRes.data.services.length, 1);
      assert.strictEqual(mdnsRes.data.services[0].serial, wlSerial);

      // Simulate connected preconnect pad
      const padConn = app.registry.get('pad');
      padConn.status = 'connected';
      padConn.mode = 'es-preconnect';
      padConn.ip = targetIp;
      padConn.hardwareId = 'HW-PAD-40';
      padConn.deviceInfo = { mobileDeviceName: 'vivo Pad3', deviceType: 'pad', batteryLevel: null, batteryCharging: false };

      // POST /api/adb/wireless-auto chooses mDNS dynamic port over 5555 and reads battery
      const autoRes = await reqJson('POST', '/api/adb/wireless-auto', { slot: 'pad' });
      assert.strictEqual(autoRes.status, 200);
      assert.strictEqual(autoRes.data.serial, wlSerial);
      assert.strictEqual(autoRes.data.source, 'mdns');
      assert.strictEqual(autoRes.data.connections.pad.deviceInfo.batteryLevel, 88);
      assert.strictEqual(connectAttempts[0], wlSerial);

      // Verify state=connected respects autoWirelessAdb=false
      wlOnline = false;
      app.applyAdbDevices([]);
      connectAttempts.length = 0;
      padConn.deviceInfo.batteryLevel = null;
      app.appPrefs.update({ autoWirelessAdb: false });
      padConn.emit('state', { ...padConn.getSnapshot(), status: 'connected', connectionId: 'cid-off-1' });
      await new Promise((r) => setTimeout(r, 80));
      assert.strictEqual(connectAttempts.length, 0, 'must not auto-connect wireless ADB when disabled');

      // Verify state=connected auto-connects when autoWirelessAdb=true
      app.appPrefs.update({ autoWirelessAdb: true });
      padConn.emit('state', { ...padConn.getSnapshot(), status: 'connected', connectionId: 'cid-on-1' });
      await new Promise((r) => setTimeout(r, 150));
      assert.ok(connectAttempts.includes(wlSerial), 'must auto-connect wireless ADB via mDNS when enabled');
      assert.strictEqual(padConn.deviceInfo.batteryLevel, 88, 'must read battery after auto wireless ADB connect');
    } finally {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }

    // 3. UI structural guards
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(indexHtml.includes('function getConnectedSlotLanIp('));
    assert.ok(indexHtml.includes('function recordConnectedDeviceWirelessIps('));
    assert.ok(indexHtml.includes("es.addEventListener('adb-mdns'"));
    assert.ok(indexHtml.includes('id="autoWirelessAdbCheck"'));
    assert.ok(indexHtml.includes('function discoverWirelessAdbPorts('));
    assert.ok(indexHtml.includes('/api/adb/wireless-auto'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testUdpMdnsFallbackAndTrayCloseBehaviorConsistency() {
  const {
    AdbManager,
    parseMdnsResponsePacket,
    extractMdnsConnectServices,
  } = require('../src/adb-manager');

  // Helper to encode DNS label sequence
  const enc = (name) => Buffer.concat([
    ...name.split('.').map((p) => Buffer.concat([Buffer.from([p.length]), Buffer.from(p, 'utf8')])),
    Buffer.from([0]),
  ]);

  // 1. Build a real mDNS DNS response packet with compressed PTR, SRV, and A records
  const serviceName = '_adb-tls-connect._tcp.local';
  const instanceName = 'adb-TEST-1._adb-tls-connect._tcp.local';
  const hostName = 'Android_TEST.local';

  const hdr = Buffer.alloc(12);
  hdr.writeUInt16BE(0x8400, 2); // QR=1, AA=1
  hdr.writeUInt16BE(3, 6); // ANCOUNT=3

  const ptrNameOff = 12;
  const ptrOwner = enc(serviceName);
  const ptrRdata = enc(instanceName);
  const ptrHdr = Buffer.alloc(10);
  ptrHdr.writeUInt16BE(12, 0); // PTR
  ptrHdr.writeUInt16BE(1, 2); // IN
  ptrHdr.writeUInt32BE(120, 4); // TTL = 120s
  ptrHdr.writeUInt16BE(ptrRdata.length, 8);
  const ptrRdataStart = ptrNameOff + ptrOwner.length + ptrHdr.length;

  // SRV record uses compression pointer to instanceName inside PTR rdata
  const srvOwner = Buffer.from([0xc0, ptrRdataStart]);
  const srvTarget = enc(hostName);
  const srvRdataPrefix = Buffer.alloc(6);
  srvRdataPrefix.writeUInt16BE(38125, 4); // port = 38125
  const srvRdata = Buffer.concat([srvRdataPrefix, srvTarget]);
  const srvHdr = Buffer.alloc(10);
  srvHdr.writeUInt16BE(33, 0); // SRV
  srvHdr.writeUInt16BE(1, 2);
  srvHdr.writeUInt32BE(120, 4); // TTL = 120s
  srvHdr.writeUInt16BE(srvRdata.length, 8);
  const srvTargetOff = ptrRdataStart + ptrRdata.length + srvOwner.length + srvHdr.length + srvRdataPrefix.length;

  // A record uses compression pointer to hostName inside SRV rdata
  const aOwner = Buffer.from([0xc0, srvTargetOff]);
  const aRdata = Buffer.from([192, 168, 6, 240]);
  const aHdr = Buffer.alloc(10);
  aHdr.writeUInt16BE(1, 0); // A
  aHdr.writeUInt16BE(1, 2);
  aHdr.writeUInt32BE(120, 4); // TTL = 120s
  aHdr.writeUInt16BE(4, 8);

  const pkt = Buffer.concat([hdr, ptrOwner, ptrHdr, ptrRdata, srvOwner, srvHdr, srvRdata, aOwner, aHdr, aRdata]);
  const recs = parseMdnsResponsePacket(pkt);
  assert.strictEqual(recs.length, 3);
  const svcs = extractMdnsConnectServices(recs);
  assert.deepStrictEqual(svcs, [
    {
      name: 'adb-TEST-1',
      serviceType: '_adb-tls-connect._tcp',
      ip: '192.168.6.240',
      port: 38125,
      serial: '192.168.6.240:38125',
      hardwareId: '',
    },
  ]);

  // 2. Fallback to rinfo.address when A record is absent
  const withoutA = recs.filter((r) => r.type !== 'A');
  const svcsFallbackIp = extractMdnsConnectServices(withoutA, '192.168.6.241');
  assert.strictEqual(svcsFallbackIp.length, 1);
  assert.strictEqual(svcsFallbackIp[0].serial, '192.168.6.241:38125');

  // 3. AdbManager.listMdnsConnectServices falls back to UDP mDNS when adb mdns fails
  const adb = new AdbManager();
  adb.runAdb = async () => {
    throw new Error('adb mdns failed (no Bonjour)');
  };
  let udpCalled = 0;
  adb._discoverMdnsUdp = async () => {
    udpCalled += 1;
    return [{ name: 'adb-PAD', serviceType: '_adb-tls-connect._tcp', ip: '192.168.6.240', port: 38125, serial: '192.168.6.240:38125' }];
  };
  const discovered = await adb.listMdnsConnectServices();
  assert.strictEqual(udpCalled, 1);
  assert.strictEqual(discovered.length, 1);
  assert.strictEqual(discovered[0].serial, '192.168.6.240:38125');

  // 4. electron/main.js tray reopen & closeBehavior consistency guards
  const mainJs = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.ok(mainJs.includes('function createMainWindow('));
  assert.ok(mainJs.includes('if (!isQuitting) {\n      app.quit();\n    }') || mainJs.includes('if (!isQuitting) app.quit();'));
  assert.ok(mainJs.includes("currentAppPrefs.closeBehavior === 'minimize' &&\n    mainWindow"));
  assert.ok(mainJs.includes('mainWindow.moveTop()'));
  assert.ok(mainJs.includes('createMainWindow(serverPort, { showImmediately: true });'));
}

async function testTaskRelayAppFilterAndDndSchedule() {
  const {
    TaskRelayManager,
    normalizeTimeHHMM,
    normalizeAppFilterList,
    isWithinDndSchedule,
    evaluateRelaySuppression,
  } = require('../src/task-relay');

  // 1. Pure helpers: time normalization, list normalization, same-day & overnight schedules
  assert.strictEqual(normalizeTimeHHMM('8:5', '23:00'), '08:05');
  assert.strictEqual(normalizeTimeHHMM('25:00', '23:00'), '23:00');
  assert.deepStrictEqual(normalizeAppFilterList([' 微信 ', 'wechat', 'WECHAT', '', 'com.tencent.mm']), ['微信', 'wechat', 'com.tencent.mm']);

  const at = (h, m) => new Date(2026, 11, 25, h, m, 0);
  // Same-day 12:00-14:00
  assert.strictEqual(isWithinDndSchedule('12:00', '14:00', at(11, 59)), false);
  assert.strictEqual(isWithinDndSchedule('12:00', '14:00', at(12, 0)), true);
  assert.strictEqual(isWithinDndSchedule('12:00', '14:00', at(13, 59)), true);
  assert.strictEqual(isWithinDndSchedule('12:00', '14:00', at(14, 0)), false);
  // Overnight 23:00-08:00
  assert.strictEqual(isWithinDndSchedule('23:00', '08:00', at(22, 59)), false);
  assert.strictEqual(isWithinDndSchedule('23:00', '08:00', at(23, 0)), true);
  assert.strictEqual(isWithinDndSchedule('23:00', '08:00', at(2, 30)), true);
  assert.strictEqual(isWithinDndSchedule('23:00', '08:00', at(7, 59)), true);
  assert.strictEqual(isWithinDndSchedule('23:00', '08:00', at(8, 0)), false);

  // evaluateRelaySuppression
  const blCfg = { dndEnabled: false, appFilterMode: 'blacklist', appFilterList: ['抖音', 'com.tencent.mm'] };
  assert.strictEqual(evaluateRelaySuppression(blCfg, { type: 'notification', appName: '抖音', packageName: 'com.ss.android.ugc.aweme' }).suppressed, true);
  assert.strictEqual(evaluateRelaySuppression(blCfg, { type: 'notification', appName: '微信', packageName: 'com.tencent.mm' }).suppressed, true);
  assert.strictEqual(evaluateRelaySuppression(blCfg, { type: 'notification', appName: '支付宝', packageName: 'com.eg.android.AlipayGphone' }).suppressed, false);

  const wlCfg = { dndEnabled: false, appFilterMode: 'whitelist', appFilterList: ['微信'] };
  assert.strictEqual(evaluateRelaySuppression(wlCfg, { type: 'notification', appName: '微信', packageName: 'com.tencent.mm' }).suppressed, false);
  assert.strictEqual(evaluateRelaySuppression(wlCfg, { type: 'notification', appName: '微博', packageName: 'com.sina.weibo' }).suppressed, true);
  assert.strictEqual(evaluateRelaySuppression({ appFilterMode: 'whitelist', appFilterList: [] }, { type: 'notification', appName: '微信' }).suppressed, true);

  const dndCfg = { dndEnabled: true, dndScheduleEnabled: false, dndAllowCalls: true, dndAllowVerifyCode: false };
  assert.strictEqual(evaluateRelaySuppression(dndCfg, { type: 'notification', appName: '微信' }).suppressed, true);
  assert.strictEqual(evaluateRelaySuppression(dndCfg, { type: 'picture' }).suppressed, true);
  assert.strictEqual(evaluateRelaySuppression(dndCfg, { type: 'verify-code' }).suppressed, true);
  assert.strictEqual(evaluateRelaySuppression(dndCfg, { type: 'call' }).suppressed, false);

  // 2. TaskRelayManager persistence, :10380 + ADB filtering, seenApps, and call teardown during DND
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-relay-rules-'));
  try {
    const cfgPath = path.join(tmpDir, 'relay-config.json');
    const mockConn = { status: 'connected', mode: 'lan', deviceInfo: { mobileDeviceName: 'X200' }, sendWsMessage: () => {} };
    const mgr = new TaskRelayManager({ connectors: { phone: mockConn }, configPath: cfgPath });
    mgr.updateConfig({
      appFilterMode: 'blacklist',
      appFilterList: ['抖音', 'com.sina.weibo'],
      dndEnabled: false,
      dndScheduleEnabled: true,
      dndStart: '22:30',
      dndEnd: '07:30',
      dndAllowCalls: true,
      dndAllowVerifyCode: true,
    });
    const reloaded = new TaskRelayManager({ configPath: cfgPath });
    assert.strictEqual(reloaded.getConfig().appFilterMode, 'blacklist');
    assert.deepStrictEqual(reloaded.getConfig().appFilterList, ['抖音', 'com.sina.weibo']);
    assert.strictEqual(reloaded.getConfig().dndScheduleEnabled, true);
    assert.strictEqual(reloaded.getConfig().dndStart, '22:30');
    assert.strictEqual(reloaded.getConfig().dndEnd, '07:30');

    const emittedNotifs = [];
    mgr.on('notification', (n) => emittedNotifs.push(n));
    // Blacklisted :10380 notification is blocked but still recorded in seenApps
    mgr.handleDeviceMessage('phone', mockConn, `NOTIFY_CLIENT_RECEIVED_NOTIFICATION:${JSON.stringify({ appName: '微博', packageName: 'com.sina.weibo', title: '热搜', content: '测试' })}`);
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(emittedNotifs.length, 0);
    assert.ok(mgr.getSeenApps().some((a) => a.packageName === 'com.sina.weibo'));

    // Blacklisted ADB notification is blocked
    const adbBlocked = mgr.ingestAdbNotification('phone', mockConn, { packageName: 'com.ss.android.ugc.aweme', appName: '抖音', title: '推荐', content: '视频' });
    assert.strictEqual(adbBlocked, null);

    // Allowed notification passes
    const adbAllowed = mgr.ingestAdbNotification('phone', mockConn, { packageName: 'com.eg.android.AlipayGphone', appName: '支付宝', title: '提醒', content: '账单' });
    assert.ok(adbAllowed);
    assert.strictEqual(emittedNotifs.length, 1);

    // DND suppresses notifications/pictures/calls(when disabled) but allows call end teardown
    const emittedCalls = [];
    mgr.on('call', (c) => emittedCalls.push(c));
    mgr.handleDeviceMessage('phone', mockConn, `TELECOM_INFO:${JSON.stringify({ number: '13800001111', callState: 2 })}`);
    assert.strictEqual(emittedCalls.length, 1);
    mgr.updateConfig({ dndEnabled: true, dndScheduleEnabled: false, dndAllowCalls: false, dndAllowVerifyCode: false });
    mgr.handleDeviceMessage('phone', mockConn, `TELECOM_INFO:${JSON.stringify({ number: '13800001111', callState: 7 })}`);
    assert.strictEqual(mgr.activeCalls.size, 0, 'ended call must still tear down during DND');
    assert.strictEqual(mgr.triggerTestEvent('notification').suppressed, true);
    assert.strictEqual(mgr.triggerTestEvent('call').suppressed, true);
    assert.strictEqual(mgr.triggerTestEvent('verify-code').suppressed, true);
    assert.strictEqual(mgr.triggerTestEvent('picture').suppressed, true);

    // 3. HTTP API check (/api/relay/status, /api/relay/config, /api/relay/test)
    const app = createAppServer({
      callbackPort: 0,
      relayConfigPath: path.join(tmpDir, 'srv-relay.json'),
      appPrefsPath: path.join(tmpDir, 'srv-prefs.json'),
      savedDevicesPath: path.join(tmpDir, 'srv-saved.json'),
    });
    const port = await listenWithRetry(app.server, 0);
    const reqJson = (method, urlPath, body = null) => new Promise((resolve, reject) => {
      const data = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
      }, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
    try {
      const upd = await reqJson('POST', '/api/relay/config', {
        appFilterMode: 'blacklist',
        appFilterList: ['微信'],
        dndEnabled: true,
        dndScheduleEnabled: false,
      });
      assert.strictEqual(upd.status, 200);
      assert.deepStrictEqual(upd.data.config.appFilterList, ['微信']);

      const st = await reqJson('GET', '/api/relay/status');
      assert.strictEqual(st.status, 200);
      assert.strictEqual(st.data.dndActive, true);
      assert.ok(Array.isArray(st.data.seenApps));

      const tNotif = await reqJson('POST', '/api/relay/test', { type: 'notification' });
      assert.strictEqual(tNotif.status, 200);
      assert.strictEqual(tNotif.data.suppressed, true);
    } finally {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }

    // 4. UI structural guards
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const relaySectionMatch = indexHtml.match(/<section class="page" id="page-relay">([\s\S]*?)<\/section>/);
    assert.ok(relaySectionMatch, '#page-relay must exist');
    const topbarMatch = relaySectionMatch[1].match(/<div class="topbar">([\s\S]*?)<\/div>\s*<div id="relayActiveCallsBox">/);
    assert.ok(topbarMatch, '#page-relay topbar must exist');
    assert.ok(topbarMatch[1].includes('openRelayRulesModal()'), 'topbar must open relay rules modal');
    assert.ok(!topbarMatch[1].includes('clearRelayHistory()'), 'topbar must no longer contain clearRelayHistory()');
    assert.ok(relaySectionMatch[1].includes('clearRelayHistory()'), 'history card must keep clearRelayHistory()');
    assert.ok(indexHtml.includes('id="relayRulesModal"'));
    assert.ok(indexHtml.includes("openModalEl('relayRulesModal')"));
    assert.ok(indexHtml.includes("closeModalEl('relayRulesModal'"));
    assert.ok(indexHtml.includes('color-scheme: dark;'));
    assert.ok(indexHtml.includes('color-scheme: light;'));
    assert.ok(indexHtml.includes('scrollbar-gutter: stable;'));
    assert.ok(indexHtml.includes('::-webkit-scrollbar-corner'));
    assert.ok(indexHtml.includes('id="relayDndEnabled"') && indexHtml.includes('id="relayDndStart"') && indexHtml.includes('id="relayDndEnd"'));
    assert.ok(indexHtml.includes('id="relayAppFilterModeSeg"') && indexHtml.includes('id="relayAppFilterChips"'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testAiStreamingAbortSessionsAndWorkflows() {
  const { AiAssistantService } = require('../src/ai-assistant');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-ai-stream-test-'));
  const cfgPath = path.join(tmpDir, 'ai-config.json');
  const sessionsPath = path.join(tmpDir, 'ai-sessions.json');

  const makeSseStream = (chunks, { holdAfter = null, signal = null } = {}) => {
    const encoder = new TextEncoder();
    return new ReadableStream({
      async start(controller) {
        try {
          for (let i = 0; i < chunks.length; i += 1) {
            if (signal && signal.aborted) break;
            controller.enqueue(encoder.encode(`data: ${chunks[i]}\n\n`));
            if (holdAfter !== null && i === holdAfter) {
              await new Promise((resolve) => {
                if (!signal || signal.aborted) return resolve();
                signal.addEventListener('abort', resolve, { once: true });
              });
              break;
            }
          }
          if (!(signal && signal.aborted)) {
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          }
        } finally {
          try { controller.close(); } catch (_) {}
        }
      },
    });
  };

  try {
    // 1. SSE streaming with incremental delta.reasoning_content, delta.content & delta.tool_calls
    let stepIdx = 0;
    const streamSvc = new AiAssistantService({
      configPath: cfgPath,
      sessionsPath,
      getAppStatus: () => ({ deviceCount: 2, theme: 'dark' }),
      fetchImpl: async () => {
        stepIdx += 1;
        if (stepIdx === 1) {
          return {
            ok: true,
            status: 200,
            headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
            body: makeSseStream([
              JSON.stringify({ choices: [{ delta: { reasoning_content: '先查一下' } }] }),
              JSON.stringify({ choices: [{ delta: { reasoning_content: '设备状态' } }] }),
              JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'tc-s1', type: 'function', function: { name: 'get_app_', arguments: '{' } }] } }] }),
              JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'status', arguments: '}' } }] } }] }),
            ]),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
          body: makeSseStream([
            JSON.stringify({ choices: [{ delta: { content: '当前已连接 ' } }] }),
            JSON.stringify({ choices: [{ delta: { content: '2 台设备。' } }] }),
          ]),
        };
      },
    });
    streamSvc.updateConfig({ baseUrl: 'https://example.invalid', apiKey: 'sk-test', model: 'demo-stream' });

    const seenEvents = [];
    const sRes = await streamSvc.chatStream({
      sessionId: 'stream-1',
      message: '查看设备状态',
      onEvent: (ev, data) => seenEvents.push({ ev, data }),
    });
    assert.strictEqual(sRes.reply, '当前已连接 2 台设备。');
    assert.ok(seenEvents.some((e) => e.ev === 'reasoning' && e.data.fullReasoning === '先查一下设备状态'));
    assert.ok(seenEvents.some((e) => e.ev === 'tool-start' && e.data.toolName === 'get_app_status'));
    assert.ok(seenEvents.some((e) => e.ev === 'tool-log' && e.data.toolName === 'get_app_status' && e.data.ok === true));
    assert.ok(seenEvents.some((e) => e.ev === 'text' && e.data.fullText === '当前已连接 2 台设备。'));

    // 2. JSON fallback when provider ignores stream:true
    const fallbackSvc = new AiAssistantService({
      configPath: path.join(tmpDir, 'fb-cfg.json'),
      sessionsPath: path.join(tmpDir, 'fb-sess.json'),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'application/json' : null) },
        text: async () => JSON.stringify({ choices: [{ message: { role: 'assistant', content: '非流式回退成功' } }] }),
      }),
    });
    fallbackSvc.updateConfig({ baseUrl: 'https://example.invalid', apiKey: 'sk-fb', model: 'demo-fb' });
    const fbDeltas = [];
    const fbRes = await fallbackSvc.chatStream({
      sessionId: 'fb-1',
      message: '你好',
      onEvent: (ev, data) => { if (ev === 'text') fbDeltas.push(data.fullText); },
    });
    assert.strictEqual(fbRes.reply, '非流式回退成功');
    assert.deepStrictEqual(fbDeltas, ['非流式回退成功']);

    // 3. Blocked ai-sessions.json path check
    assert.throws(() => streamSvc.resolveAllowedPcPath(sessionsPath), /敏感/);

    // 4. Real HTTP server: /api/ai/chat/stream + mid-stream /api/ai/chat/abort + sessions CRUD & persistence
    const serverCfgPath = path.join(tmpDir, 'srv-ai-config.json');
    const serverSessionsPath = path.join(tmpDir, 'srv-ai-sessions.json');
    let serverCallNum = 0;
    const app = createAppServer({
      callbackPort: 0,
      aiConfigPath: serverCfgPath,
      appPrefsPath: path.join(tmpDir, 'srv-prefs.json'),
      savedDevicesPath: path.join(tmpDir, 'srv-saved.json'),
      aiFetchImpl: async (_url, init) => {
        serverCallNum += 1;
        if (serverCallNum === 1) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'text/event-stream' },
            body: makeSseStream([
              JSON.stringify({ choices: [{ delta: { content: '第一段内容' } }] }),
              JSON.stringify({ choices: [{ delta: { content: '，第二段' } }] }),
              JSON.stringify({ choices: [{ delta: { content: '永远不会发出' } }] }),
            ], { holdAfter: 1, signal: init.signal }),
          };
        }
        if (serverCallNum === 2) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'text/event-stream' },
            body: makeSseStream([
              JSON.stringify({ choices: [{ delta: { content: '恢复后正常回复' } }] }),
            ]),
          };
        }
        // Third call queues a pending action to verify reload marks pending actions expired
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'text/event-stream' },
          body: makeSseStream([
            JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'tc-act-reload', type: 'function', function: { name: 'pc_mkdir', arguments: JSON.stringify({ dirPath: path.join(tmpDir, 'newdir') }) } }] } }] }),
          ]),
        };
      },
    });
    app.aiAssistant.updateConfig({ baseUrl: 'https://example.invalid', apiKey: 'sk-srv', model: 'demo-srv', allowedPcDirs: [tmpDir] });
    const port = await listenWithRetry(app.server, 0);

    const reqJson = (method, urlPath, body = null) => new Promise((resolve, reject) => {
      const data = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
      }, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });

    const reqSse = (urlPath, body, onEvent) => new Promise((resolve, reject) => {
      const data = Buffer.from(JSON.stringify(body), 'utf8');
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': data.length },
      }, (resp) => {
        let buf = '';
        let curEv = 'message';
        let dataLines = [];
        const events = [];
        const flush = () => {
          if (!dataLines.length) { curEv = 'message'; return; }
          const parsed = JSON.parse(dataLines.join('\n'));
          const entry = { ev: curEv, data: parsed };
          events.push(entry);
          if (typeof onEvent === 'function') onEvent(entry);
          dataLines = [];
          curEv = 'message';
        };
        resp.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() || '';
          for (const ln of lines) {
            if (ln === '') flush();
            else if (ln.startsWith('event:')) curEv = ln.slice(6).trim();
            else if (ln.startsWith('data:')) dataLines.push(ln.slice(5).trimStart());
          }
        });
        resp.on('end', () => { flush(); resolve({ status: resp.statusCode, events }); });
      });
      req.on('error', reject);
      req.write(data);
      req.end();
    });

    try {
      // Create two sessions
      const c1 = await reqJson('POST', '/api/ai/sessions', {});
      const c2 = await reqJson('POST', '/api/ai/sessions', { title: '临时会话' });
      assert.strictEqual(c1.status, 200);
      assert.strictEqual(c2.status, 200);
      const s1 = c1.data.sessionId;
      const s2 = c2.data.sessionId;

      // Stream & abort mid-stream on s1
      let abortedTriggered = false;
      const abortRes = await reqSse('/api/ai/chat/stream', { sessionId: s1, message: '帮我写一篇很长的设备报告' }, (entry) => {
        if (!abortedTriggered && entry.ev === 'text' && entry.data.fullText.includes('第二段')) {
          abortedTriggered = true;
          reqJson('POST', '/api/ai/chat/abort', { sessionId: s1 }).catch(() => {});
        }
      });
      assert.ok(abortedTriggered, 'must observe partial chunk before aborting');
      assert.ok(abortRes.events.some((e) => e.ev === 'aborted'));
      const doneEvt = abortRes.events.find((e) => e.ev === 'done');
      assert.ok(doneEvt && doneEvt.data.aborted === true);
      const lastItem = doneEvt.data.displayItems[doneEvt.data.displayItems.length - 1];
      assert.ok(lastItem.content.includes('第一段内容，第二段') && lastItem.content.includes('已中断生成'));
      // Verify auto-title applied from first message
      assert.ok(doneEvt.data.sessions.find((s) => s.id === s1).title.includes('帮我写一篇'));

      // Next turn succeeds cleanly immediately after abort
      const nextTurn = await reqSse('/api/ai/chat/stream', { sessionId: s1, message: '继续' });
      const nextDone = nextTurn.events.find((e) => e.ev === 'done');
      assert.strictEqual(nextDone.data.reply, '恢复后正常回复');

      // Rename s2
      const ren = await reqJson('PATCH', `/api/ai/sessions/${encodeURIComponent(s2)}`, { title: '重命名测试会话' });
      assert.strictEqual(ren.status, 200);
      assert.strictEqual(ren.data.session.title, '重命名测试会话');

      // Queue pending action on s1 (to verify restart marks it expired & drops orphan tool_calls)
      const actTurn = await reqSse('/api/ai/chat/stream', { sessionId: s1, message: '新建目录' });
      const actDone = actTurn.events.find((e) => e.ev === 'done');
      assert.strictEqual(actDone.data.awaitingConfirmation, true);
      assert.strictEqual(actDone.data.pendingActions.length, 1);

      // Verify persisted file exists and reload into a fresh AiAssistantService
      const actualSessionsPath = path.join(path.dirname(serverCfgPath), 'ai-sessions.json');
      assert.ok(fs.existsSync(actualSessionsPath), 'ai-sessions.json must be persisted to disk');
      const reloaded = new AiAssistantService({ configPath: serverCfgPath, sessionsPath: actualSessionsPath });
      const reloadedList = reloaded.listSessions();
      assert.ok(reloadedList.some((s) => s.id === s1));
      assert.ok(reloadedList.some((s) => s.id === s2 && s.title === '重命名测试会话'));
      const rState = reloaded.getSessionState(s1);
      assert.strictEqual(rState.pendingActions.length, 0, 'pending actions must be expired on reload');
      assert.ok(rState.actions.some((a) => a.status === 'expired'));
      const lastMsg = reloaded._getOrCreateSession(s1).messages.slice(-1)[0];
      assert.ok(!lastMsg || !lastMsg.tool_calls, 'reloaded messages must not have dangling tool_calls');

      // Delete s2
      const del = await reqJson('DELETE', `/api/ai/sessions/${encodeURIComponent(s2)}`);
      assert.strictEqual(del.status, 200);
      assert.strictEqual(del.data.deleted, true);
      assert.ok(!del.data.sessions.some((s) => s.id === s2));
    } finally {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }

    // 5. UI copy removals & AI assistant UI guards
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const removedStrings = [
      '可将文件直接拖拽到此行发送到 /Download/vivo办公套件',
      '也可直接拖拽文件到设备行发送到 /Download/vivo办公套件',
      '· 缩略图按需加载',
      '更改后立即通过 PC_CONFIG 下发至已连接设备',
      '；也可选择右上角品牌体验「演示模式」',
    ];
    for (const s of removedStrings) {
      assert.ok(!indexHtml.includes(s), `index.html should no longer contain: ${s}`);
    }

    const aiHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'ai-assistant.html'), 'utf8');
    for (const marker of ['/api/ai/chat/stream', '/api/ai/chat/abort', '/api/ai/sessions', 'AI_WORKFLOWS', 'abortGeneration', 'sessionDrawer']) {
      assert.ok(aiHtml.includes(marker), `ai-assistant.html missing expected feature marker: ${marker}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testTypographySettingsFontImportAndAiTitlebarGuards() {
  const { AppPrefsStore, DEFAULT_FONT_SIZE, MIN_FONT_SIZE, MAX_FONT_SIZE } = require('../src/app-prefs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-font-test-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');
  try {
    // 1. AppPrefsStore unit checks
    const store = new AppPrefsStore({ configPath: prefsPath });
    assert.strictEqual(store.get().fontFamily, '');
    assert.strictEqual(store.get().fontSize, DEFAULT_FONT_SIZE);
    assert.strictEqual(store.get().customFontFile, '');

    // Clamping & sanitization & orphan custom reset
    store.update({ fontSize: 99, fontFamily: 'custom' });
    assert.strictEqual(store.get().fontSize, MAX_FONT_SIZE);
    assert.strictEqual(store.get().fontFamily, '', 'custom without customFontFile must fall back to empty');

    store.update({ fontSize: 4, fontFamily: 'PingFang SC;color:red\n{}' });
    assert.strictEqual(store.get().fontSize, MIN_FONT_SIZE);
    assert.ok(!/[{};\n]/.test(store.get().fontFamily));

    const reloaded = new AppPrefsStore({ configPath: prefsPath }).get();
    assert.strictEqual(reloaded.fontSize, MIN_FONT_SIZE);
    assert.strictEqual(reloaded.fontFamily, store.get().fontFamily);

    // 2. HTTP API /api/app/font + /api/app/prefs end-to-end
    const app = createAppServer({
      callbackPort: 0,
      appPrefsPath: prefsPath,
      savedDevicesPath: path.join(tmpDir, 'saved.json'),
    });
    const port = await listenWithRetry(app.server, 0);
    const reqRaw = (method, reqPath, body = null, headers = {}) => new Promise((resolve, reject) => {
      const data = body === null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(body));
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          ...(data ? { 'Content-Length': data.length } : {}),
          ...headers,
        },
      }, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => resolve({
          status: resp.statusCode,
          headers: resp.headers,
          buffer: Buffer.concat(chunks),
        }));
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });

    try {
      // Reject non-font payload
      const bad = await reqRaw('POST', '/api/app/font', 'hello world', {
        'Content-Type': 'text/plain',
        'X-Font-Name': encodeURIComponent('fake.txt'),
      });
      assert.strictEqual(bad.status, 400);

      // Upload minimal valid TTF header
      const ttfBuf = Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0x0c, 0x00, 0x80, 0x00, 0x03, 0x00, 0x40, 0x47, 0x44, 0x45, 0x46]);
      const up = await reqRaw('POST', '/api/app/font', ttfBuf, {
        'Content-Type': 'application/octet-stream',
        'X-Font-Name': encodeURIComponent('霞鹜文楷.ttf'),
      });
      assert.strictEqual(up.status, 200);
      const upJson = JSON.parse(up.buffer.toString('utf8'));
      assert.strictEqual(upJson.ok, true);
      assert.strictEqual(upJson.prefs.fontFamily, 'custom');
      assert.strictEqual(upJson.prefs.customFontName, '霞鹜文楷');
      assert.strictEqual(upJson.prefs.customFontMime, 'font/ttf');
      assert.ok(upJson.prefs.customFontFile.endsWith('.ttf'));

      // Fetch uploaded font bytes back
      const getFont = await reqRaw('GET', '/api/app/font');
      assert.strictEqual(getFont.status, 200);
      assert.strictEqual(getFont.headers['content-type'], 'font/ttf');
      assert.ok(getFont.buffer.equals(ttfBuf));

      // Change fontSize & system preset
      const upd = await reqRaw('POST', '/api/app/prefs', JSON.stringify({ fontSize: 17, fontFamily: 'PingFang SC' }), {
        'Content-Type': 'application/json',
      });
      assert.strictEqual(upd.status, 200);
      const updJson = JSON.parse(upd.buffer.toString('utf8'));
      assert.strictEqual(updJson.prefs.fontSize, 17);
      assert.strictEqual(updJson.prefs.fontFamily, 'PingFang SC');

      // Reset typography returns defaults while leaving imported font removable
      const rst = await reqRaw('POST', '/api/app/prefs', JSON.stringify({ fontFamily: '', fontSize: 14 }), {
        'Content-Type': 'application/json',
      });
      assert.strictEqual(rst.status, 200);
      const rstJson = JSON.parse(rst.buffer.toString('utf8'));
      assert.strictEqual(rstJson.prefs.fontFamily, '');
      assert.strictEqual(rstJson.prefs.fontSize, 14);
      assert.ok(rstJson.prefs.customFontFile);

      // Delete imported font
      const del = await reqRaw('DELETE', '/api/app/font');
      assert.strictEqual(del.status, 200);
      const delJson = JSON.parse(del.buffer.toString('utf8'));
      assert.strictEqual(delJson.prefs.customFontFile, '');
      const getAfter = await reqRaw('GET', '/api/app/font');
      assert.strictEqual(getAfter.status, 404);
    } finally {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }

    // 3. UI & Electron window sizing guards
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const detailStart = indexHtml.indexOf('id="settingsDetailView"');
    const detailHtml = detailStart > 0 ? indexHtml.slice(detailStart) : indexHtml;
    const wpIdx = detailHtml.indexOf('自定义背景壁纸');
    const fontIdx = detailHtml.indexOf('字体与字号');
    const winCatIdx = detailHtml.indexOf('通用与窗口行为');
    assert.ok(wpIdx > 0 && fontIdx > wpIdx && winCatIdx > fontIdx, '字体与字号 must be placed right below 自定义背景壁纸');
    for (const marker of ['id="fontFamilySelect"', 'id="fontSizeRange"', 'id="fontFileInput"', 'resetTypography()', 'handleFontSelected(', 'applyTypographyUi(']) {
      assert.ok(indexHtml.includes(marker), `index.html missing ${marker}`);
    }
    assert.ok(
      indexHtml.includes('button, input, select, textarea, code, kbd { font-family: var(--app-font-family); }'),
      'inline code and kbd elements must use --app-font-family so custom fonts apply'
    );
    assert.ok(
      indexHtml.includes('ui-monospace, SFMono-Regular, Menlo, Consolas, var(--app-font-family), monospace'),
      'note monospace stacks must fall back to --app-font-family for CJK text'
    );

    const aiHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'ai-assistant.html'), 'utf8');
    assert.ok(aiHtml.includes('white-space: nowrap;') && aiHtml.includes('flex-shrink: 0;'));
    assert.ok(aiHtml.includes('@media (max-width: 500px)'));
    assert.ok(aiHtml.includes('syncTypography') && aiHtml.includes('vivoCustomFontStyle'));
    assert.ok(
      aiHtml.includes('Consolas, ui-monospace, var(--app-font-family), monospace'),
      'ai-assistant monospace stacks must fall back to --app-font-family for CJK text'
    );

    const mainJs = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
    const aiWinSlice = mainJs.slice(mainJs.indexOf('function computeAiAssistantWindowBounds('), mainJs.indexOf('function closeMirrorWindow('));
    assert.ok((aiWinSlice.includes('preferredWidth = 440') || aiWinSlice.includes('width: 440')) && aiWinSlice.includes('minWidth: 360'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testSlashCommandsAndAiWindowRightPlacement() {
  const { AppPrefsStore } = require('../src/app-prefs');
  const { SavedDevicesStore } = require('../src/device-history');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-slash-cmd-test-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');
  const savedPath = path.join(tmpDir, 'saved-devices.json');
  const aiConfigPath = path.join(tmpDir, 'ai-config.json');
  const relayConfigPath = path.join(tmpDir, 'relay-config.json');
  const transferDir = path.join(tmpDir, 'transferred-files');
  fs.mkdirSync(transferDir, { recursive: true });
  const transferredFile = path.join(transferDir, 'important-photo.jpg');
  fs.writeFileSync(transferredFile, Buffer.from('user-transferred-content'));

  const wpDir = path.join(tmpDir, 'wallpapers');
  const fontDir = path.join(tmpDir, 'fonts');
  fs.mkdirSync(wpDir, { recursive: true });
  fs.mkdirSync(fontDir, { recursive: true });
  fs.writeFileSync(path.join(wpDir, 'wp.png'), Buffer.from('wp'));
  fs.writeFileSync(path.join(fontDir, 'f.ttf'), Buffer.from('font'));
  fs.writeFileSync(relayConfigPath, JSON.stringify({ dndEnabled: true }), 'utf8');

  let restartCalls = [];
  let depRestarts = 0;
  let factoryResetCalls = 0;
  const app = createAppServer({
    callbackPort: 0,
    appPrefsPath: prefsPath,
    savedDevicesPath: savedPath,
    aiConfigPath,
    relayConfigPath,
    onRestartApp: (info) => restartCalls.push(info),
    onRestartDependencies: async () => { depRestarts += 1; },
    onFactoryReset: async () => { factoryResetCalls += 1; },
  });
  // Populate custom prefs, saved device, and AI config + session
  app.appPrefs.update({ fontSize: 18, fontFamily: 'PingFang SC', demoMode: true });
  app.aiAssistant.updateConfig({ baseUrl: 'https://example.invalid', apiKey: 'sk-reset', model: 'm' });
  app.aiAssistant.createSession({ title: '待重置会话' });
  const preSaved = app.savedDevices || new SavedDevicesStore({ configPath: savedPath });
  preSaved.recordConnected({
    deviceType: 'phone',
    name: '测试手机',
    hardwareId: 'HW-RESET-1',
    ip: '192.168.1.50',
  });

  const port = await listenWithRetry(app.server, 0);
  const reqJson = (method, reqPath, body = null) => new Promise((resolve, reject) => {
    const data = body === null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
    }, (resp) => {
      const chunks = [];
      resp.on('data', (c) => chunks.push(c));
      resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });

  try {
    // 1. /disconnect suspends auto-reconnect
    const disc = await reqJson('POST', '/api/app/command/disconnect-all', {});
    assert.strictEqual(disc.status, 200);
    assert.strictEqual(disc.data.ok, true);
    assert.strictEqual(disc.data.autoConnectSuspended, true);

    const autoRec = await reqJson('POST', '/api/devices/auto-reconnect', {});
    assert.strictEqual(autoRec.status, 200);
    assert.strictEqual(autoRec.data.suspended, true);
    assert.deepStrictEqual(autoRec.data.results, []);

    const st = await reqJson('GET', '/api/status');
    assert.strictEqual(st.data.autoConnectSuspended, true);

    // 2. /restart and /restart all
    const rApp = await reqJson('POST', '/api/app/command/restart', { mode: 'app' });
    assert.strictEqual(rApp.status, 200);
    assert.strictEqual(rApp.data.restarting, true);
    assert.strictEqual(restartCalls.length, 1);
    assert.strictEqual(restartCalls[0].mode, 'app');

    const rAll = await reqJson('POST', '/api/app/command/restart', { mode: 'all' });
    assert.strictEqual(rAll.status, 200);
    assert.strictEqual(rAll.data.restarting, true);
    assert.strictEqual(depRestarts, 1);
    assert.strictEqual(restartCalls.length, 2);
    assert.strictEqual(restartCalls[1].mode, 'all');
    assert.ok(Array.isArray(rAll.data.steps) && rAll.data.steps.length >= 2);

    const stAfter = await reqJson('GET', '/api/status');
    assert.strictEqual(stAfter.data.autoConnectSuspended, false, 'restart must clear autoConnectSuspended');

    // 3. /factory reset requires explicit confirm:true
    const denied = await reqJson('POST', '/api/app/command/factory-reset', {});
    assert.strictEqual(denied.status, 400);
    assert.strictEqual(denied.data.ok, false);
    assert.strictEqual(factoryResetCalls, 0);

    // Set receive dir to temp transfer dir to verify files are NEVER deleted
    await reqJson('POST', '/api/fm/receive-config', { saveDir: transferDir });
    const resetRes = await reqJson('POST', '/api/app/command/factory-reset', { confirm: true });
    assert.strictEqual(resetRes.status, 200);
    assert.strictEqual(resetRes.data.ok, true);
    assert.strictEqual(factoryResetCalls, 1);
    assert.strictEqual(resetRes.data.prefs.fontSize, 14);
    assert.strictEqual(resetRes.data.prefs.fontFamily, '');
    assert.strictEqual(resetRes.data.prefs.demoMode, false);
    assert.ok(!fs.existsSync(wpDir), 'wallpaper dir should be cleared');

    // 4. inferDeviceFormFactor + /api/app/command/demo-device + Hero UI / slash command guards
    const { inferDeviceFormFactor } = require('../src/adb-manager');
    assert.deepStrictEqual(inferDeviceFormFactor({ marketName: 'vivo X200 Pro', widthPixels: 1260, heightPixels: 2800 }), { formFactor: 'phone', foldState: '' });
    assert.deepStrictEqual(inferDeviceFormFactor({ marketName: 'iQOO Pad5 Pro', widthPixels: 3096, heightPixels: 2064 }), { formFactor: 'pad', foldState: '' });
    assert.deepStrictEqual(inferDeviceFormFactor({ marketName: 'vivo X Fold5', widthPixels: 2200, heightPixels: 2480 }), { formFactor: 'fold', foldState: 'open' });
    assert.deepStrictEqual(inferDeviceFormFactor({ marketName: 'vivo X Fold5', widthPixels: 1172, heightPixels: 2748 }), { formFactor: 'fold', foldState: 'closed' });
    assert.deepStrictEqual(inferDeviceFormFactor({ marketName: 'vivo X Flip', widthPixels: 1080, heightPixels: 2520 }), { formFactor: 'flip', foldState: 'open' });
    assert.deepStrictEqual(inferDeviceFormFactor({ marketName: 'vivo X Fold5', foldState: 'off', widthPixels: 2200, heightPixels: 2480 }), { formFactor: 'fold', foldState: 'closed' });

    const dPhone = await reqJson('POST', '/api/app/command/demo-device', { action: 'add', kind: 'phone' });
    assert.strictEqual(dPhone.status, 200);
    assert.strictEqual(dPhone.data.device.formFactor, 'phone');
    const demoFmList = await reqJson('POST', '/api/fm/list', { slot: dPhone.data.slot, type: 'REQUEST_POSTS_FILELIST', path: '/' });
    assert.strictEqual(demoFmList.status, 200);
    assert.strictEqual(demoFmList.data.ok, true);
    assert.strictEqual(demoFmList.data.demo, true);
    assert.deepStrictEqual(demoFmList.data.items, []);
    const demoFmSearch = await reqJson('GET', `/api/fm/search?slot=${encodeURIComponent(dPhone.data.slot)}&key=test`);
    assert.strictEqual(demoFmSearch.status, 200);
    assert.strictEqual(demoFmSearch.data.ok, true);
    assert.strictEqual(demoFmSearch.data.demo, true);
    assert.deepStrictEqual(demoFmSearch.data.items, []);
    const dPad = await reqJson('POST', '/api/app/command/demo-device', { action: 'add', kind: 'pad' });
    assert.strictEqual(dPad.status, 200);
    assert.strictEqual(dPad.data.device.formFactor, 'pad');
    const dFoldOn = await reqJson('POST', '/api/app/command/demo-device', { action: 'add', kind: 'fold', foldState: 'open' });
    assert.strictEqual(dFoldOn.status, 200);
    assert.strictEqual(dFoldOn.data.device.formFactor, 'fold');
    assert.strictEqual(dFoldOn.data.device.foldState, 'open');
    const dFoldOff = await reqJson('POST', '/api/app/command/demo-device', { action: 'add', kind: 'fold', foldState: 'closed' });
    assert.strictEqual(dFoldOff.status, 200);
    assert.strictEqual(dFoldOff.data.device.formFactor, 'fold');
    assert.strictEqual(dFoldOff.data.device.foldState, 'closed');
    assert.notStrictEqual(dFoldOn.data.slot, dFoldOff.data.slot);

    const dRm = await reqJson('POST', '/api/app/command/demo-device', { action: 'remove', target: 'all' });
    assert.strictEqual(dRm.status, 200);
    assert.ok(dRm.data.removedSlots.length >= 4);

    const heroIdxHtml = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'index.html'), 'utf8');
    for (const needle of [
      'function computeHeroArtGeometry(',
      'function parseDeviceSlashCommand(',
      'art-crease',
      'fold-open',
      'fold-closed',
      '/device add fold "fold on"',
      '/device add fold "fold off"',
      '/device remove all',
      '/api/app/command/demo-device',
    ]) {
      assert.ok(heroIdxHtml.includes(needle), `index.html missing ${needle}`);
    }
    assert.ok(!fs.existsSync(fontDir), 'font dir should be cleared');
    assert.ok(!fs.existsSync(relayConfigPath), 'relay config should be cleared');
    assert.ok(!fs.existsSync(aiConfigPath), 'ai config should be cleared');
    assert.strictEqual(new AppPrefsStore({ configPath: prefsPath }).get().fontSize, 14);
    assert.strictEqual(new SavedDevicesStore({ configPath: savedPath }).list().length, 0);
    assert.strictEqual(app.aiAssistant.listSessions().length, 0);

    // Transferred file MUST remain intact!
    assert.ok(fs.existsSync(transferredFile), 'transferred file must NOT be deleted on factory reset');
    assert.strictEqual(fs.readFileSync(transferredFile, 'utf8'), 'user-transferred-content');

    // 4. UI & Electron guards
    const mainJs = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
    for (const marker of ['computeAiAssistantWindowBounds', 'shiftMainX', 'onRestartApp', 'onRestartDependencies', 'onFactoryReset', 'app.relaunch(']) {
      assert.ok(mainJs.includes(marker), `main.js missing ${marker}`);
    }
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    for (const marker of [
      'GLOBAL_SLASH_COMMANDS',
      'isSlashCommandQuery',
      'executeSlashCommand',
      'id="factoryResetModal"',
      'confirmFactoryReset',
      '/debug on',
      '/debug off',
      '/restart',
      '/restart all',
      '/disconnect',
      '/factory reset',
      '/update',
    ]) {
      assert.ok(indexHtml.includes(marker), `index.html missing ${marker}`);
    }
    const actionsMatch = indexHtml.match(/const GLOBAL_SEARCH_ACTIONS = \[([\s\S]*?)\];/);
    assert.ok(actionsMatch && !actionsMatch[1].includes('/debug') && !actionsMatch[1].includes('/factory'), 'slash commands must not leak into normal GLOBAL_SEARCH_ACTIONS');
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testTouchGlowThemeEffects() {
  const vm = require('vm');
  const publicDir = path.join(__dirname, '..', 'public');
  const files = ['index.html', 'ai-assistant.html', 'relay-popup.html'];
  const commonMarkers = [
    '--tg-hairline',
    '--tg-spot',
    'color-mix(in srgb, var(--md-primary)',
    'var(--glow-x, 50%) var(--glow-y, 50%)',
    '@media (hover: hover)',
    '@media (prefers-reduced-motion: reduce)',
    'function initTouchGlow()',
    'initTouchGlow();',
  ];

  for (const name of files) {
    const html = fs.readFileSync(path.join(publicDir, name), 'utf8');
    for (const marker of commonMarkers) {
      assert.ok(html.includes(marker), `${name} missing touch-glow marker: ${marker}`);
    }
    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
    assert.ok(scripts.length > 0, `${name} should contain inline script`);
    scripts.forEach((code, idx) => {
      new vm.Script(code, { filename: `${name}#${idx}` });
    });
  }

  const indexHtml = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  const indexGlowBlock = indexHtml.slice(indexHtml.indexOf('/* ===== Touch Glow (Theme-Colored Pointer Light) ===== */'));
  const relRuleIdx = indexGlowBlock.indexOf('position: relative;');
  const fixedRuleSlice = indexGlowBlock.slice(0, relRuleIdx);
  for (const fixedSel of ['.gs-panel', '.transfer-dock', '.ui-select-menu', '.note-export-menu']) {
    assert.ok(!fixedRuleSlice.includes(fixedSel), `index.html touch-glow must not set position: relative on fixed/absolute ${fixedSel}`);
  }
  assert.ok(indexGlowBlock.includes('.relay-cfg-card .switch-row::before'), 'index.html must suppress nested .relay-cfg-card .switch-row glow');
  assert.ok(indexGlowBlock.includes('.card:has(.help-wrap:hover)'), 'index.html must lift cards with open help popovers');
  assert.ok(indexGlowBlock.includes('.notes-col:has(.note-export-menu.open)'), 'index.html must lift notes col with open export menu');
  assert.ok(indexGlowBlock.includes('--tg-accent: #4f8cff;'), 'index.html must define vivid dark-mode --tg-accent');
  assert.ok(indexGlowBlock.includes(':root:not([data-theme="light"])[data-has-wallpaper="1"]'), 'index.html must scope dark-wallpaper touch-glow boost explicitly');
  assert.ok(indexGlowBlock.includes('color-mix(in srgb, var(--tg-accent, var(--md-primary))'), 'index.html touch-glow must derive from --tg-accent');
  assert.ok(indexHtml.includes("root.style.setProperty('--tg-accent'"), 'applyAccentColor must update --tg-accent');
  assert.ok(indexHtml.includes('_manualAccentLockUntil'), 'index.html must guard manual accent selection against stale wallpaper SSE');

  const aiHtml = fs.readFileSync(path.join(publicDir, 'ai-assistant.html'), 'utf8');
  const aiGlowBlock = aiHtml.slice(aiHtml.indexOf('/* ===== Touch Glow (Theme-Colored Pointer Light) ===== */'));
  const aiRelRuleIdx = aiGlowBlock.indexOf('position: relative;');
  assert.ok(!aiGlowBlock.slice(0, aiRelRuleIdx).includes('.session-drawer'), 'ai-assistant.html must not set position: relative on .session-drawer');
  assert.ok(aiHtml.includes("removeProperty('--md-primary')"), 'ai-assistant.html must restore default --md-primary when accent resets');

  const relayHtml = fs.readFileSync(path.join(publicDir, 'relay-popup.html'), 'utf8');
  assert.ok(relayHtml.includes("localStorage.getItem('vivo_accent_color')"), 'relay-popup.html must sync vivo_accent_color');
  assert.ok(relayHtml.includes("removeProperty('--md-primary')"), 'relay-popup.html must restore default --md-primary when accent resets');
}

async function testPerformanceSettingsAndGpuAcceleration() {
  const vm = require('vm');
  const { AppPrefsStore, readStartupGpuDisabled } = require('../src/app-prefs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-perf-prefs-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');

  // 1. Store defaults, updates, reset, and readStartupGpuDisabled helper
  assert.strictEqual(readStartupGpuDisabled(path.join(tmpDir, 'missing.json')), false);
  fs.writeFileSync(prefsPath, '{invalid-json', 'utf8');
  assert.strictEqual(readStartupGpuDisabled(prefsPath), false);

  const store = new AppPrefsStore({ configPath: prefsPath });
  assert.strictEqual(store.get().animationsEnabled, true);
  assert.strictEqual(store.get().touchGlowEnabled, true);
  assert.strictEqual(store.get().gpuAccelerationDisabled, false);
  assert.strictEqual(readStartupGpuDisabled(prefsPath), false);

  const updated = store.update({
    animationsEnabled: false,
    touchGlowEnabled: false,
    gpuAccelerationDisabled: true,
  });
  assert.strictEqual(updated.animationsEnabled, false);
  assert.strictEqual(updated.touchGlowEnabled, false);
  assert.strictEqual(updated.gpuAccelerationDisabled, true);
  assert.strictEqual(readStartupGpuDisabled(prefsPath), true);

  const afterReset = store.reset();
  assert.strictEqual(afterReset.animationsEnabled, true);
  assert.strictEqual(afterReset.touchGlowEnabled, true);
  assert.strictEqual(afterReset.gpuAccelerationDisabled, false);
  assert.strictEqual(readStartupGpuDisabled(prefsPath), false);

  // 2. HTTP endpoints expose gpuDisabledAtLaunch / canToggleGpuAcceleration and persist flags
  const app = createAppServer({
    callbackPort: 0,
    appPrefsPath: prefsPath,
    gpuDisabledAtLaunch: true,
    canToggleGpuAcceleration: true,
  });
  await app.callbackServer.start();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  const reqJson = (method, reqPath, body = null) => new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });

  try {
    const st = await reqJson('GET', '/api/status');
    assert.strictEqual(st.data.gpuDisabledAtLaunch, true);
    assert.strictEqual(st.data.canToggleGpuAcceleration, true);

    const g0 = await reqJson('GET', '/api/app/prefs');
    assert.strictEqual(g0.data.gpuDisabledAtLaunch, true);
    assert.strictEqual(g0.data.canToggleGpuAcceleration, true);

    const p1 = await reqJson('POST', '/api/app/prefs', {
      animationsEnabled: false,
      touchGlowEnabled: false,
      gpuAccelerationDisabled: true,
    });
    assert.strictEqual(p1.status, 200);
    assert.strictEqual(p1.data.gpuDisabledAtLaunch, true);
    assert.strictEqual(p1.data.canToggleGpuAcceleration, true);
    assert.strictEqual(p1.data.prefs.animationsEnabled, false);
    assert.strictEqual(p1.data.prefs.touchGlowEnabled, false);
    assert.strictEqual(p1.data.prefs.gpuAccelerationDisabled, true);
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3. Electron main.js calls disableHardwareAcceleration strictly before app.whenReady()
  const mainJs = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const readGpuIdx = mainJs.indexOf('readStartupGpuDisabled(startupAppPrefsPath)');
  const disableGpuIdx = mainJs.indexOf('app.disableHardwareAcceleration()');
  const whenReadyIdx = mainJs.indexOf('app.whenReady()');
  assert.ok(readGpuIdx > 0 && disableGpuIdx > readGpuIdx && whenReadyIdx > disableGpuIdx,
    'main.js must call app.disableHardwareAcceleration() synchronously before app.whenReady()');
  assert.ok(mainJs.includes('gpuDisabledAtLaunch'), 'main.js must pass gpuDisabledAtLaunch to createAppServer');
  assert.ok(mainJs.includes('canToggleGpuAcceleration: true'), 'main.js must pass canToggleGpuAcceleration: true to createAppServer');

  // 4. UI guards and script syntax across all 3 windows
  const publicDir = path.join(__dirname, '..', 'public');
  const indexHtml = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  for (const marker of [
    'id="settingsPerfCard"',
    'id="animationsEnabledCheck"',
    'id="touchGlowEnabledCheck"',
    'id="gpuAccelerationDisabledCheck"',
    'id="btnRestartForGpu"',
    'data-reduce-motion',
    'data-touch-glow-off',
    'restartAppForGpuSetting',
  ]) {
    assert.ok(indexHtml.includes(marker), `index.html missing performance marker: ${marker}`);
  }
  for (const name of ['index.html', 'ai-assistant.html', 'relay-popup.html']) {
    const html = fs.readFileSync(path.join(publicDir, name), 'utf8');
    assert.ok(html.includes('data-reduce-motion'), `${name} missing data-reduce-motion`);
    assert.ok(html.includes('data-touch-glow-off'), `${name} missing data-touch-glow-off`);
    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
    scripts.forEach((code, idx) => new vm.Script(code, { filename: `${name}#${idx}` }));
  }
}

async function testRelayPopupPerCardExpiryAndHoverRecovery() {
  const vm = require('vm');
  const publicDir = path.join(__dirname, '..', 'public');
  const relayHtml = fs.readFileSync(path.join(publicDir, 'relay-popup.html'), 'utf8');

  for (const marker of ['_expiresAt', 'sweepExpiredCards', 'resumeAutoHide', 'ensureExpirySweep', 'entering']) {
    assert.ok(relayHtml.includes(marker), `relay-popup.html missing marker: ${marker}`);
  }
  assert.ok(!relayHtml.includes('onmouseenter="pauseAutoHide'), 'relay-popup.html must not use fragile inline onmouseenter handlers');

  const scripts = [...relayHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  assert.strictEqual(scripts.length, 1);

  let fakeNow = 100000;
  let nextTimerId = 1;
  const timers = new Map();
  let hideCalls = 0;
  const mockHovered = { id: null };

  const fakeDate = function () { return new Date(fakeNow); };
  fakeDate.now = () => fakeNow;

  const setTimer = (fn, ms, repeat) => {
    const id = nextTimerId++;
    const delay = Math.max(0, Number(ms) || 0);
    timers.set(id, { id, fn, at: fakeNow + delay, delay, repeat });
    return id;
  };
  const clearTimer = (id) => { timers.delete(id); };
  const advanceBy = (ms) => {
    const target = fakeNow + ms;
    let guard = 0;
    while (guard < 5000) {
      guard += 1;
      let next = null;
      for (const t of timers.values()) {
        if (t.at <= target && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) {
          next = t;
        }
      }
      if (!next) break;
      fakeNow = next.at;
      if (next.repeat) {
        next.at = fakeNow + Math.max(1, next.delay);
      } else {
        timers.delete(next.id);
      }
      next.fn();
    }
    fakeNow = target;
  };

  const makeCardEl = (cardId) => ({
    classList: { add() {}, remove() {}, contains() { return false; } },
    getAttribute(name) { return name === 'data-card-id' ? cardId : ''; },
    style: { setProperty() {}, removeProperty() {} },
  });

  const stackEl = {
    innerHTML: '',
    scrollHeight: 160,
    getBoundingClientRect() { return { left: 0, top: 0, width: 392, height: 160 }; },
    addEventListener() {},
    querySelector(sel) {
      if (sel === '.card[data-card-id]:hover') {
        return mockHovered.id ? makeCardEl(mockHovered.id) : null;
      }
      const m = sel.match(/data-card-id="([^"]+)"/);
      if (m) return makeCardEl(m[1]);
      return null;
    },
  };

  const rootEl = {
    setAttribute() {},
    removeAttribute() {},
    getAttribute() { return null; },
    addEventListener() {},
    style: { setProperty() {}, removeProperty() {} },
  };
  const store = new Map();
  const ctx = {
    document: {
      documentElement: rootEl,
      getElementById(id) { return id === 'stack' ? stackEl : null; },
      addEventListener() {},
    },
    localStorage: {
      getItem(k) { return store.has(k) ? store.get(k) : null; },
      setItem(k, v) { store.set(k, String(v)); },
      removeItem(k) { store.delete(k); },
    },
    relayWin: {
      show() {},
      resize() {},
      hide() { hideCalls += 1; },
      showInFolder() {},
    },
    fetch: async () => ({ json: async () => ({ prefs: {} }) }),
    EventSource: function () { this.addEventListener = () => {}; },
    Element: function () {},
    CSS: { escape: (v) => String(v) },
    Date: fakeDate,
    setTimeout: (fn, ms) => setTimer(fn, ms, false),
    clearTimeout: clearTimer,
    setInterval: (fn, ms) => setTimer(fn, ms, true),
    clearInterval: clearTimer,
    requestAnimationFrame: (fn) => setTimer(fn, 16, false),
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    console,
    Math,
    JSON,
    Object,
    Array,
    Map,
    Set,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    encodeURIComponent,
    decodeURIComponent,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(scripts[0], ctx, { filename: 'relay-popup.html#0' });
  const getState = () => vm.runInContext('state', ctx);

  // Scenario 1: Burst of 4 notifications at staggered times -> distinct deadlines, all 4 disappear
  ctx.upsertTransientCard({ id: 'n1', type: 'notification', appName: 'App', title: '1', content: 'm1' }, 8000);
  advanceBy(100);
  ctx.upsertTransientCard({ id: 'n2', type: 'notification', appName: 'App', title: '2', content: 'm2' }, 8000);
  advanceBy(100);
  ctx.upsertTransientCard({ id: 'n3', type: 'notification', appName: 'App', title: '3', content: 'm3' }, 8000);
  advanceBy(100);
  ctx.upsertTransientCard({ id: 'n4', type: 'notification', appName: 'App', title: '4', content: 'm4' }, 8000);

  const deadlines = getState().cards.map((c) => c._expiresAt);
  assert.strictEqual(deadlines.length, 4);
  assert.ok(deadlines[0] < deadlines[1] && deadlines[1] < deadlines[2] && deadlines[2] < deadlines[3], 'each card must have its own expiry deadline');

  advanceBy(8500);
  assert.strictEqual(getState().cards.length, 0, 'all 4 burst cards must disappear');
  assert.strictEqual(getState().timers.size, 0, 'all auto-hide timers must be cleared');
  assert.strictEqual(getState().expirySweepTimer, null, 'sweep timer must stop when stack is empty');
  assert.ok(hideCalls >= 1, 'relayWin.hide() must be called when all cards disappear');

  // Scenario 2: Upper card hovered then mouseleave dropped -> sweep resumes & expires it
  ctx.upsertTransientCard({ id: 'a', type: 'notification', appName: 'App', title: 'A', content: 'a' }, 8000);
  ctx.upsertTransientCard({ id: 'b', type: 'notification', appName: 'App', title: 'B', content: 'b' }, 8000);
  ctx.upsertTransientCard({ id: 'c', type: 'notification', appName: 'App', title: 'C', content: 'c' }, 8000);
  ctx.pauseAutoHide('b');
  mockHovered.id = null; // missed mouseleave after DOM rebuild
  advanceBy(12000);
  assert.strictEqual(getState().cards.length, 0, 'paused upper card with dropped mouseleave must still expire via sweep');

  // Scenario 3: Cap at 4 drops oldest cleanly without leaked timers, remaining 4 expire
  for (let i = 1; i <= 5; i += 1) {
    ctx.upsertTransientCard({ id: `cap_${i}`, type: 'notification', appName: 'App', title: String(i), content: 'c' }, 5000);
  }
  assert.strictEqual(getState().cards.length, 4);
  assert.ok(!getState().cards.some((c) => c.id === 'cap_1'), 'oldest card should be dropped over cap 4');
  assert.ok(!getState().timers.has('cap_1'), 'dropped card timer must be cleared');
  advanceBy(6000);
  assert.strictEqual(getState().cards.length, 0, 'all 4 remaining cards must expire');

  // Scenario 4: Browser fallback dock tracks/clears per-card timers
  const indexHtml = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('browserCardTimers'), 'index.html pushBrowserRelayCard must track per-card timers');
}

async function testAdbMusicAppFunctionsAndDynamicIsland() {
  const vm = require('vm');
  assert.strictEqual(APP_FUNCTION_PKG, 'com.vivo.musicwidgetmix');
  assert.strictEqual(resolveAppDisplayName('com.netease.cloudmusic'), '网易云音乐');
  assert.strictEqual(resolveAppDisplayName('com.tencent.qqmusic'), 'QQ 音乐');

  // 1. parseAppFunctionOutput across JSON, GenericDocument.toString(), Kotlin toString, and errors
  const jsonPayload = JSON.stringify({
    isPlaying: true,
    trackName: '晴天',
    artistName: '周杰伦',
    position: 42000,
    duration: 269000,
    packageName: 'com.netease.cloudmusic',
    isFavorite: true,
  });
  const rJson = parseAppFunctionOutput(JSON.stringify({
    'android.app.appfunctions.returnValue': {
      properties: {
        code: [0],
        message: ['ok'],
        data: [jsonPayload],
      },
    },
  }));
  assert.strictEqual(rJson.ok, true);
  assert.strictEqual(rJson.code, 0);
  const psJson = parsePlaybackStateData(rJson.data);
  assert.strictEqual(psJson.hasTrack, true);
  assert.strictEqual(psJson.isPlaying, true);
  assert.strictEqual(psJson.trackName, '晴天');
  assert.strictEqual(psJson.artistName, '周杰伦');
  assert.strictEqual(psJson.positionMs, 42000);
  assert.strictEqual(psJson.durationMs, 269000);
  assert.strictEqual(psJson.isFavorite, true);

  const gdText = [
    'Result: GenericDocument{',
    '  properties: {',
    '    "android.app.appfunctions.returnValue": {',
    '      properties: {',
    '        "code": [0],',
    '        "message": ["success"],',
    '        "data": ["[00:01.50]故事的小黄花\\n[00:05.00]从出生那年就飘着"]',
    '      }',
    '    }',
    '  }',
    '}',
  ].join('\n');
  const rGd = parseAppFunctionOutput(gdText);
  assert.strictEqual(rGd.ok, true);
  assert.ok(String(rGd.data).includes('故事的小黄花'));

  const ktState = parsePlaybackStateData(
    'MediaPlaybackState(isPlaying=false, trackName="七里香", artistName="周杰伦", position=12345, duration=299000, packageName="com.tencent.qqmusic", isFavorite=false)'
  );
  assert.strictEqual(ktState.trackName, '七里香');
  assert.strictEqual(ktState.isPlaying, false);
  assert.strictEqual(ktState.positionMs, 12345);
  assert.strictEqual(ktState.packageName, 'com.tencent.qqmusic');

  const rUnknown = parseAppFunctionOutput('Unknown command: app_function');
  assert.strictEqual(rUnknown.ok, false);
  assert.strictEqual(rUnknown.unsupported, true);

  const rExc = parseAppFunctionOutput('java.lang.SecurityException: Permission denied');
  assert.strictEqual(rExc.ok, false);
  assert.strictEqual(rExc.unsupported, true);

  // 1b. Real Android 17 (SDK 37) androidAppfunctionsReturnValue JSON + unquoted parenthesized trackName
  const android17Raw = JSON.stringify({
    androidAppfunctionsReturnValue: [
      {
        code: [0],
        data: [
          'MediaPlaybackState(isPlaying=false, trackName=さくら、Reincarnation (樱花、轮回), artistName=佐咲紗花, position=58452, duration=299000, packageName=com.hihonor.cloudmusic, isFavorite=false)',
        ],
        message: ['Execution successful'],
      },
    ],
  });
  const rA17 = parseAppFunctionOutput(android17Raw);
  assert.strictEqual(rA17.ok, true);
  assert.strictEqual(rA17.code, 0);
  const psA17 = parsePlaybackStateData(rA17.data);
  assert.strictEqual(psA17.hasTrack, true);
  assert.strictEqual(psA17.isPlaying, false);
  assert.strictEqual(psA17.trackName, 'さくら、Reincarnation (樱花、轮回)');
  assert.strictEqual(psA17.artistName, '佐咲紗花');
  assert.strictEqual(psA17.positionMs, 58452);
  assert.strictEqual(psA17.durationMs, 299000);
  assert.strictEqual(psA17.packageName, 'com.hihonor.cloudmusic');
  assert.strictEqual(resolveAppDisplayName('com.hihonor.cloudmusic'), '网易云音乐');

  // 1c. Idle Android 17 payload with position=-1/duration=-1
  const idleA17 = parsePlaybackStateData(
    'MediaPlaybackState(isPlaying=false, trackName=, artistName=, position=-1, duration=-1, packageName=, isFavorite=false)'
  );
  assert.strictEqual(idleA17.hasTrack, false);
  assert.strictEqual(idleA17.positionMs, 0);
  assert.strictEqual(idleA17.durationMs, 0);

  // 2. parseLrcLyrics & mergeLrcWithTranslation: offset, multi-timestamp, bilingual merge, metadata filter
  const lrc = [
    '[ti:测试曲目]',
    '[ar:测试歌手]',
    '[offset:500]',
    '[00:01.00][00:20.00]副歌重复',
    '[00:05.25]Hello World',
    '[00:05.25]你好世界',
  ].join('\n');
  const lines = parseLrcLyrics(lrc);
  assert.strictEqual(lines.length, 3);
  assert.strictEqual(lines[0].timeMs, 1500);
  assert.strictEqual(lines[0].text, '副歌重复');
  assert.strictEqual(lines[1].timeMs, 5750);
  assert.strictEqual(lines[1].text, 'Hello World');
  assert.strictEqual(lines[1].translation, '你好世界');
  assert.strictEqual(lines[2].timeMs, 20500);

  const biMerged = mergeLrcWithTranslation(
    '[00:24.369]そう確かなこと思い出して\n[00:30.865]小さな手のひらに',
    '[by:译者]\n[00:24.400]是的 曾经深信之事 再度回想了起来\n[00:30.900]握在小小手心中的花瓣'
  );
  assert.strictEqual(biMerged.length, 2);
  assert.strictEqual(biMerged[0].translation, '是的 曾经深信之事 再度回想了起来');
  assert.strictEqual(biMerged[1].translation, '握在小小手心中的花瓣');

  // 2b. Prefixed JSON lyricLines format returned by vivo MusicWidgetMix / NetEase
  const prefixedJsonLyr =
    'com.netease.cloudmusic{"id":1367158071,"lyricLines":[{"content":" ","duration":4999,"endTime":4999,"startTime":0},{"content":"纯音乐，请欣赏","duration":2147478647,"endTime":2147478647,"startTime":5000}],"rawLyric":"纯音乐，请欣赏\\n","songId":"1367158071"}';
  const parsedPrefixed = parseDeviceLyricsPayload(prefixedJsonLyr);
  assert.strictEqual(parsedPrefixed.isJson, true);
  assert.strictEqual(parsedPrefixed.sourcePkg, 'com.netease.cloudmusic');
  assert.strictEqual(parsedPrefixed.songId, '1367158071');
  assert.deepStrictEqual(parsedPrefixed.lines, [{ timeMs: 5000, text: '纯音乐，请欣赏', translation: '' }]);
  assert.deepStrictEqual(parseLrcLyrics(prefixedJsonLyr), parsedPrefixed.lines);

  const emptyJsonLyr = 'com.netease.cloudmusic{"id":999,"lyricLines":[],"rawLyric":"","songId":"999"}';
  assert.deepStrictEqual(parseLrcLyrics(emptyJsonLyr), [], 'empty JSON lyrics must never render raw JSON text');

  // 2c. Direct songId lookup from getLyrics bypasses search for NetEase cover detail
  const songIdFetchUrls = [];
  const songIdMon = new AdbMusicMonitor({
    adbManager: {
      adbPath: 'adb',
      runAdb: async (args) => {
        const cmd = String(args[3] || '');
        if (cmd.includes('getPlaybackState')) {
          return {
            stdout: JSON.stringify({
              androidAppfunctionsReturnValue: [
                {
                  code: [0],
                  data: ['MediaPlaybackState(isPlaying=false, trackName=纯音乐曲目, artistName=作曲家, position=5000, duration=180000, packageName=com.netease.cloudmusic, isFavorite=false)'],
                  message: ['ok'],
                },
              ],
            }),
            stderr: '',
          };
        }
        if (cmd.includes('getLyrics')) {
          return {
            stdout: JSON.stringify({
              androidAppfunctionsReturnValue: [{ code: [0], data: [prefixedJsonLyr], message: ['ok'] }],
            }),
            stderr: '',
          };
        }
        return { stdout: '', stderr: '' };
      },
    },
    getTargetSerial: () => 'VIVO_LYR',
    fetchImpl: async (url) => {
      const u = String(url);
      songIdFetchUrls.push(u);
      if (u.includes('song/detail/?ids=[1367158071]')) {
        return {
          ok: true,
          json: async () => ({ songs: [{ id: 1367158071, duration: 180000, album: { name: 'OST', picUrl: 'https://p1.music.126.net/exact.jpg' } }] }),
        };
      }
      if (u.includes('p1.music.126.net/exact.jpg')) {
        return {
          ok: true,
          headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'image/jpeg' : '') },
          arrayBuffer: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
        };
      }
      return { ok: false };
    },
  });
  const sIdState = await songIdMon.pollOnce();
  assert.deepStrictEqual(sIdState.lyrics, [{ timeMs: 5000, text: '纯音乐，请欣赏', translation: '' }]);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(songIdFetchUrls.some((u) => u.includes('song/detail/?ids=[1367158071]')), 'should fetch cover directly by NetEase songId');
  assert.ok(!songIdFetchUrls.some((u) => u.includes('api/search/get/web')), 'should skip search when NetEase songId is available');
  assert.strictEqual(songIdMon.getState().hasCover, true);
  songIdMon.stop();

  // 3. parseDumpsysMediaSession priority & metadata extraction
  const dumpsysSample = [
    '  com.android.chrome MediaSession (userId=0)',
    '    active=false',
    '    state=PlaybackState {state=2, position=1000, speed=0.0}',
    '    metadata: size=2, description=Old Video, Channel, null',
    '  com.netease.cloudmusic MediaSession (userId=0)',
    '    active=true',
    '    state=PlaybackState {state=3, position=65400, updated=100, speed=1.0}',
    '    metadata: size=5, description=夜曲, 周杰伦, 十一月的萧邦',
    '    android.media.metadata.DURATION=226000',
    '    android.media.metadata.ALBUM_ART_URI=https://example.com/art.jpg',
  ].join('\n');
  const msParsed = parseDumpsysMediaSession(dumpsysSample);
  assert.ok(msParsed);
  assert.strictEqual(msParsed.packageName, 'com.netease.cloudmusic');
  assert.strictEqual(msParsed.isPlaying, true);
  assert.strictEqual(msParsed.trackName, '夜曲');
  assert.strictEqual(msParsed.artistName, '周杰伦');
  assert.strictEqual(msParsed.albumName, '十一月的萧邦');
  assert.strictEqual(msParsed.positionMs, 65400);
  assert.strictEqual(msParsed.durationMs, 226000);
  assert.strictEqual(msParsed.artUri, 'https://example.com/art.jpg');

  // 3b. Android 17 dumpsys format state=PLAYING(3) / state=PAUSED(2) + __VC_UPTIME__ live position extrapolation
  const a17PlayingDump = [
    '  Sessions Stack - have 1 sessions:',
    '    MediaSession com.hihonor.cloudmusic/MediaSession/3034 (userId=0)',
    '      package=com.hihonor.cloudmusic',
    '      active=true',
    '      state=PlaybackState {state=PLAYING(3), position=50000, buffered position=0, speed=1.0, updated=1282600000, actions=822}',
    '      metadata: size=11, description=さくら、Reincarnation (樱花、轮回), 佐咲紗花, null',
    '__VC_UPTIME__',
    '1282610.50 4721952.45',
  ].join('\n');
  const a17PlayingParsed = parseDumpsysMediaSession(a17PlayingDump);
  assert.ok(a17PlayingParsed);
  assert.strictEqual(a17PlayingParsed.isPlaying, true);
  assert.strictEqual(a17PlayingParsed.trackName, 'さくら、Reincarnation (樱花、轮回)');
  assert.strictEqual(a17PlayingParsed.positionMs, 60500, 'should extrapolate live playing position from /proc/uptime');

  const a17PausedDump = a17PlayingDump.replace('state=PLAYING(3)', 'state=PAUSED(2)');
  const a17PausedParsed = parseDumpsysMediaSession(a17PausedDump);
  assert.strictEqual(a17PausedParsed.isPlaying, false);
  assert.strictEqual(a17PausedParsed.positionMs, 50000, 'paused state must not advance position');

  // 4. AdbMusicMonitor primary AppFunctions path + lyrics cache + cover fetch cache
  const calls = [];
  let lyricsHits = 0;
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const mon = new AdbMusicMonitor({
    adbManager: {
      adbPath: 'adb',
      runAdb: async (args) => {
        calls.push(args.join(' '));
        const cmd = String(args[3] || '');
        if (cmd.includes(`${MEDIA_CONTROL_PREFIX}getPlaybackState`)) {
          return { stdout: JSON.stringify({ code: 0, message: 'ok', data: jsonPayload }), stderr: '' };
        }
        if (cmd.includes(`${MEDIA_CONTROL_PREFIX}getLyrics`)) {
          lyricsHits += 1;
          return { stdout: JSON.stringify({ code: 0, message: 'ok', data: '[00:10.00]第一句歌词\n[00:40.00]第二句歌词' }), stderr: '' };
        }
        if (cmd.includes('dumpsys media_session')) {
          return { stdout: '  com.netease.cloudmusic MediaSession (userId=0)\n    active=true\n    state=PlaybackState {state=3, position=42000}\n    metadata: size=2, description=晴天, 周杰伦, 叶惠美\n', stderr: '' };
        }
        return { stdout: JSON.stringify({ code: 0, message: 'ok', data: 1 }), stderr: '' };
      },
    },
    getTargetSerial: () => 'VIVO_X300',
    fetchImpl: async (url) => {
      if (String(url).includes('itunes.apple.com')) {
        return {
          ok: true,
          json: async () => ({
            results: [{ trackName: '晴天', artistName: '周杰伦', collectionName: '叶惠美', artworkUrl100: 'https://img.example/100x100bb.jpg' }],
          }),
        };
      }
      return {
        ok: true,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'image/png' : '') },
        arrayBuffer: async () => fakePng,
      };
    },
  });

  const st1 = await mon.pollOnce();
  assert.strictEqual(st1.source, 'appfunctions');
  assert.strictEqual(st1.trackName, '晴天');
  assert.strictEqual(st1.capabilities.favorite, true);
  assert.strictEqual(st1.capabilities.lyrics, true);
  assert.strictEqual(st1.lyrics.length, 2);
  assert.strictEqual(lyricsHits, 1);

  // Wait briefly for async cover resolution
  await new Promise((r) => setTimeout(r, 40));
  const tKey = buildTrackKey('晴天', '周杰伦', 'com.netease.cloudmusic');
  assert.ok(mon.getCover(tKey));
  assert.strictEqual(mon.getState().hasCover, true);

  // Second poll on same track reuses cached lyrics
  await mon.pollOnce();
  assert.strictEqual(lyricsHits, 1, 'lyrics should be cached per trackKey');

  // Controls quote arguments safely and pass exact positionMs for seekTo
  const favRes = await mon.control('toggleFavorite');
  assert.strictEqual(favRes.ok, true);
  assert.strictEqual(favRes.state.isFavorite, false);
  const seekRes = await mon.control('seekTo', { positionMs: 30000 });
  assert.strictEqual(seekRes.ok, true);
  assert.strictEqual(seekRes.state.positionMs, 30000);
  await mon.control('next');
  assert.ok(calls.some((c) => c.includes(`--function '${MEDIA_CONTROL_PREFIX}toggleFavorite'`)));
  assert.ok(calls.some((c) => c.includes(`--parameters '{"positionMs":30000}'`)));
  assert.ok(calls.some((c) => c.includes(`--function '${MEDIA_CONTROL_PREFIX}next'`)));
  mon.stop();

  // 4b. Loop mode: MusicWidgetMix returns OLD mode (v3.t) before applying w1(v3), cycling 1->2->3->1
  assert.strictEqual(resolveNextLoopModeAfterSwitch(1, null), 2);
  assert.strictEqual(resolveNextLoopModeAfterSwitch(2, null), 3);
  assert.strictEqual(resolveNextLoopModeAfterSwitch(3, null), 1);
  assert.strictEqual(resolveNextLoopModeAfterSwitch(0, 2), 3);
  assert.strictEqual(resolveNextLoopModeAfterSwitch(null, null), 1);

  let loopSeq = 0;
  const loopMon = new AdbMusicMonitor({
    adbManager: {
      adbPath: 'adb',
      runAdb: async (args) => {
        const cmd = String(args[3] || '');
        if (cmd.includes(`${MEDIA_CONTROL_PREFIX}getPlaybackState`)) {
          return { stdout: JSON.stringify({ code: 0, message: 'ok', data: jsonPayload }), stderr: '' };
        }
        if (cmd.includes(`${MEDIA_CONTROL_PREFIX}switchLoopMode`)) {
          loopSeq += 1;
          return { stdout: JSON.stringify({ code: 0, message: 'ok', data: loopSeq }), stderr: '' };
        }
        return { stdout: JSON.stringify({ code: 0, message: 'ok', data: '' }), stderr: '' };
      },
    },
    getTargetSerial: () => 'VIVO_LOOP',
    fetchImpl: async () => ({ ok: false }),
  });
  await loopMon.pollOnce();
  // returned old mode 1 -> new mode 2 (单曲循环)
  const lm1 = await loopMon.control('switchLoopMode');
  assert.strictEqual(lm1.state.loopMode, 2);
  assert.strictEqual(lm1.state.loopModeLabel, '单曲循环');
  // returned old mode 2 -> new mode 3 (随机播放)
  const lm2 = await loopMon.control('switchLoopMode');
  assert.strictEqual(lm2.state.loopMode, 3);
  assert.strictEqual(lm2.state.loopModeLabel, '随机播放');
  const afterPoll = await loopMon.pollOnce();
  assert.strictEqual(afterPoll.loopMode, 3, 'pollOnce must preserve loopMode when getPlaybackState omits it');
  assert.strictEqual(afterPoll.loopModeLabel, '随机播放');
  // returned old mode 3 -> new mode 1 (列表循环)
  const lm3 = await loopMon.control('switchLoopMode');
  assert.strictEqual(lm3.state.loopMode, 1);
  assert.strictEqual(lm3.state.loopModeLabel, '列表循环');
  loopMon.stop();

  // 5. Fallback path when AppFunctions is unsupported + NetEase enrichment (cover + missing duration + bilingual lyrics) + toggle pause
  const fbCalls = [];
  const fbMon = new AdbMusicMonitor({
    adbManager: {
      adbPath: 'adb',
      runAdb: async (args) => {
        const cmd = String(args[3] || '');
        fbCalls.push(cmd);
        if (cmd.includes('cmd app_function')) {
          return { stdout: 'Unknown command: app_function', stderr: '' };
        }
        if (cmd.includes('dumpsys media_session')) {
          return { stdout: a17PlayingDump, stderr: '' };
        }
        return { stdout: '', stderr: '' };
      },
    },
    getTargetSerial: () => 'LEGACY_DEV',
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('music.163.com/api/search/get/web')) {
        return {
          ok: true,
          json: async () => ({
            result: {
              songs: [
                {
                  id: 1367158055,
                  name: 'さくら、Reincarnation',
                  duration: 299000,
                  artists: [{ name: '佐咲紗花' }],
                  album: { name: 'さくら、もゆ。' },
                },
              ],
            },
          }),
        };
      }
      if (u.includes('music.163.com/api/song/detail')) {
        return {
          ok: true,
          json: async () => ({
            songs: [{ id: 1367158055, duration: 299000, album: { name: 'さくら、もゆ。', picUrl: 'https://p1.music.126.net/test.jpg' } }],
          }),
        };
      }
      if (u.includes('music.163.com/api/song/lyric')) {
        return {
          ok: true,
          json: async () => ({
            lrc: { lyric: '[00:24.369]そう確かなこと思い出して' },
            tlyric: { lyric: '[00:24.369]是的 曾经深信之事 再度回想了起来' },
          }),
        };
      }
      if (u.includes('p1.music.126.net/test.jpg')) {
        return {
          ok: true,
          headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'image/jpeg' : '') },
          arrayBuffer: async () => fakePng,
        };
      }
      return { ok: false };
    },
  });
  const fbState = await fbMon.pollOnce();
  assert.strictEqual(fbState.source, 'media_session');
  assert.strictEqual(fbState.isPlaying, true);
  assert.strictEqual(fbState.trackName, 'さくら、Reincarnation (樱花、轮回)');
  assert.strictEqual(fbState.capabilities.favorite, false);
  assert.strictEqual(fbState.capabilities.playPause, true);
  await new Promise((r) => setTimeout(r, 60));
  const fbEnriched = fbMon.getState();
  assert.strictEqual(fbEnriched.hasCover, true, 'fallback mode must enrich cover via NetEase');
  assert.strictEqual(fbEnriched.durationMs, 299000, 'fallback mode must enrich missing durationMs');
  assert.strictEqual(fbEnriched.hasLyrics, true, 'fallback mode must enrich bilingual lyrics');
  assert.strictEqual(fbEnriched.lyrics[0].translation, '是的 曾经深信之事 再度回想了起来');
  assert.strictEqual(fbEnriched.capabilities.lyrics, true);
  const fbFav = await fbMon.control('toggleFavorite');
  assert.strictEqual(fbFav.ok, false);
  assert.strictEqual(fbFav.unsupported, true);
  const fbPause = await fbMon.control('toggle');
  assert.strictEqual(fbPause.ok, true);
  assert.strictEqual(fbPause.state.isPlaying, false, 'toggle while playing must pause');
  assert.ok(fbCalls.some((c) => c.includes('cmd media_session dispatch pause')));
  assert.ok(fbCalls.some((c) => c.includes('input keyevent 85')), 'empty media_session output must fall back to keyevent 85 (PLAY_PAUSE)');
  const fbNext = await fbMon.control('next');
  assert.strictEqual(fbNext.ok, true);
  assert.ok(fbCalls.some((c) => c.includes('cmd media_session dispatch next')));
  assert.ok(fbCalls.some((c) => c.includes('input keyevent 87')), 'unconfirmed media_session next must fall back to keyevent 87 (NEXT)');
  fbMon.stop();

  // 5a-2. Permission Denial from media_session dispatch also falls back to input keyevent
  const permCalls = [];
  const permMon = new AdbMusicMonitor({
    adbManager: {
      adbPath: 'adb',
      runAdb: async (args) => {
        const cmd = String(args[3] || '');
        permCalls.push(cmd);
        if (cmd.includes('cmd app_function')) return { stdout: 'Unknown command: app_function', stderr: '' };
        if (cmd.includes('dumpsys media_session')) return { stdout: a17PlayingDump, stderr: '' };
        if (cmd.includes('cmd media_session dispatch')) return { stdout: 'SecurityException: Permission Denial', stderr: '' };
        return { stdout: '', stderr: '' };
      },
    },
    getTargetSerial: () => 'PERM_DEV',
    fetchImpl: async () => ({ ok: false }),
  });
  await permMon.pollOnce();
  const permToggle = await permMon.control('toggle');
  assert.strictEqual(permToggle.ok, true);
  assert.strictEqual(permToggle.source, 'keyevent');
  assert.ok(permCalls.some((c) => c.includes('input keyevent 85')));
  permMon.stop();

  // 5a-3. Fake-success from cmd media_session dispatch (says Dispatching key yet stays PLAYING) falls back to keyevent and caches preference
  const fakeOkCalls = [];
  const fakeOkMon = new AdbMusicMonitor({
    adbManager: {
      adbPath: 'adb',
      runAdb: async (args) => {
        const cmd = String(args[3] || '');
        fakeOkCalls.push(cmd);
        if (cmd.includes('cmd app_function')) return { stdout: 'Unknown command: app_function', stderr: '' };
        if (cmd.includes('dumpsys media_session')) return { stdout: a17PlayingDump, stderr: '' };
        if (cmd.includes('cmd media_session dispatch')) return { stdout: 'Dispatching key: KeyEvent { action=ACTION_DOWN }', stderr: '' };
        return { stdout: '', stderr: '' };
      },
    },
    getTargetSerial: () => 'FAKE_OK_DEV',
    fetchImpl: async () => ({ ok: false }),
  });
  await fakeOkMon.pollOnce();
  const fakeToggle = await fakeOkMon.control('toggle');
  assert.strictEqual(fakeToggle.ok, true);
  assert.strictEqual(fakeToggle.source, 'keyevent', 'fake-success media_session must fall back to keyevent');
  assert.ok(fakeOkCalls.some((c) => c.includes('input keyevent 85')));
  const dispatchCountAfterFirst = fakeOkCalls.filter((c) => c.includes('cmd media_session dispatch')).length;
  const fakeNext = await fakeOkMon.control('next');
  assert.strictEqual(fakeNext.ok, true);
  assert.strictEqual(fakeNext.source, 'keyevent');
  assert.strictEqual(
    fakeOkCalls.filter((c) => c.includes('cmd media_session dispatch')).length,
    dispatchCountAfterFirst,
    'after fake-success, subsequent commands should go straight to input keyevent'
  );
  assert.ok(fakeOkCalls.some((c) => c.includes('input keyevent 87')));
  fakeOkMon.stop();

  // 5b. Multi-device fallback: first device (pad) idle, second device (phone) playing
  const mdMon = new AdbMusicMonitor({
    adbManager: {
      adbPath: 'adb',
      runAdb: async (args) => {
        const ser = args[1];
        const cmd = String(args[3] || '');
        if (cmd.includes('getPlaybackState')) {
          if (ser === 'PAD_IDLE') {
            return {
              stdout: JSON.stringify({
                androidAppfunctionsReturnValue: [{ code: [0], data: ['MediaPlaybackState(isPlaying=false, trackName=, artistName=, position=-1, duration=-1, packageName=, isFavorite=false)'], message: ['ok'] }],
              }),
              stderr: '',
            };
          }
          return { stdout: android17Raw, stderr: '' };
        }
        return { stdout: '', stderr: '' };
      },
    },
    getTargetSerials: () => ['PAD_IDLE', 'PHONE_MUSIC'],
    fetchImpl: async () => ({ ok: false }),
  });
  const mdState = await mdMon.pollOnce();
  assert.strictEqual(mdState.serial, 'PHONE_MUSIC');
  assert.strictEqual(mdState.hasTrack, true);
  assert.strictEqual(mdState.source, 'appfunctions');
  mdMon.stop();

  // 5c. Smart select prefers PLAYING device over paused device; setSelectedSerial locks/unlocks device
  const padPausedRaw = JSON.stringify({
    androidAppfunctionsReturnValue: [
      {
        code: [0],
        data: ['MediaPlaybackState(isPlaying=false, trackName=暂停课程, artistName=老师, position=1000, duration=60000, packageName=tv.danmaku.bili, isFavorite=false)'],
        message: ['ok'],
      },
    ],
  });
  const phonePlayingRaw = JSON.stringify({
    androidAppfunctionsReturnValue: [
      {
        code: [0],
        data: ['MediaPlaybackState(isPlaying=true, trackName=正在播放歌曲, artistName=歌手A, position=5000, duration=180000, packageName=com.netease.cloudmusic, isFavorite=false)'],
        message: ['ok'],
      },
    ],
  });
  const smartMon = new AdbMusicMonitor({
    adbManager: {
      adbPath: 'adb',
      runAdb: async (args) => {
        const ser = args[1];
        const cmd = String(args[3] || '');
        if (cmd.includes('getPlaybackState')) {
          return { stdout: ser === 'PAD_DEV' ? padPausedRaw : phonePlayingRaw, stderr: '' };
        }
        return { stdout: '', stderr: '' };
      },
    },
    getTargetSerials: () => ['PAD_DEV', 'PHONE_DEV'],
    getDeviceOptions: () => [
      { serial: 'PAD_DEV', label: 'iQOO Pad5 Pro', deviceType: 'pad' },
      { serial: 'PHONE_DEV', label: 'vivo X300 Pro', deviceType: 'phone' },
    ],
    fetchImpl: async () => ({ ok: false }),
  });
  const smartAuto = await smartMon.pollOnce();
  assert.strictEqual(smartAuto.serial, 'PHONE_DEV', 'smart select must prefer actively playing device');
  assert.strictEqual(smartAuto.selectedSerial, 'auto');
  assert.strictEqual(smartAuto.deviceName, 'vivo X300 Pro');
  const smartLocked = await smartMon.setSelectedSerial('PAD_DEV');
  assert.strictEqual(smartLocked.serial, 'PAD_DEV', 'manual selection must lock target device');
  assert.strictEqual(smartLocked.selectedSerial, 'PAD_DEV');
  assert.strictEqual(smartLocked.deviceName, 'iQOO Pad5 Pro');
  const smartBackAuto = await smartMon.setSelectedSerial('auto');
  assert.strictEqual(smartBackAuto.serial, 'PHONE_DEV', 'switching back to auto restores playing device');
  smartMon.stop();

  // 5d. APK app icon selection & async extraction via ADB exec-out unzip -p
  const zipListSample = [
    'res/drawable-mdpi-v4/ic_launcher.png',
    'res/mipmap-xxxhdpi-v4/ic_launcher_background.png',
    'res/mipmap-xxxhdpi-v4/ic_launcher_foreground.png',
    'res/mipmap-xxhdpi-v4/ic_launcher.png',
    'res/mipmap-xxxhdpi-v4/ic_launcher.png',
  ].join('\n');
  assert.strictEqual(pickBestApkIconEntry(zipListSample), 'res/mipmap-xxxhdpi-v4/ic_launcher.png');

  const iconMon = new AdbMusicMonitor({
    adbManager: {
      adbPath: 'adb',
      runAdb: async (args) => {
        const cmd = String(args[3] || '');
        if (cmd.includes('getPlaybackState')) return { stdout: android17Raw, stderr: '' };
        if (cmd.startsWith('pm path ')) return { stdout: 'package:/data/app/base.apk\n', stderr: '' };
        if (cmd.includes('zipinfo -1')) return { stdout: zipListSample, stderr: '' };
        return { stdout: '', stderr: '' };
      },
    },
    execFileImpl: (_bin, args, _opts, cb) => {
      assert.ok(args.includes('unzip') && args.includes('-p') && args.includes('res/mipmap-xxxhdpi-v4/ic_launcher.png'));
      cb(null, fakePng);
    },
    getTargetSerial: () => 'VIVO_ICON',
    fetchImpl: async () => ({ ok: false }),
  });
  await iconMon.pollOnce();
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(iconMon.getState().appIconUrl.includes('/api/adb/music/app-icon?pkg=com.hihonor.cloudmusic'));
  assert.strictEqual(iconMon.getAppIcon('com.hihonor.cloudmusic').contentType, 'image/png');
  iconMon.stop();

  // 6. Demo mode & HTTP endpoints via createAppServer
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-music-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');
  const app = createAppServer({ callbackPort: 0, appPrefsPath: prefsPath });
  const port = await listenWithRetry(app.server, 0);
  const httpJson = (p, method = 'GET', body = null) =>
    new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : '';
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: p,
          method,
          headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
        }
      );
      req.on('error', reject);
      if (data) req.end(data);
      else req.end();
    });
  try {
    await httpJson('/api/app/prefs', 'POST', { demoMode: true });
    const statusRes = await httpJson('/api/status');
    assert.strictEqual(statusRes.statusCode, 200);
    const statusData = JSON.parse(statusRes.buf.toString('utf8'));
    assert.ok(statusData.music && statusData.music.source === 'demo');
    assert.strictEqual(statusData.music.hasTrack, true);
    assert.ok(statusData.music.lyrics.length > 0);

    const coverRes = await httpJson(statusData.music.coverUrl);
    assert.strictEqual(coverRes.statusCode, 200);
    assert.ok(String(coverRes.headers['content-type']).includes('image/svg+xml'));

    const favCtl = await httpJson('/api/adb/music/control', 'POST', { action: 'toggleFavorite' });
    assert.strictEqual(favCtl.statusCode, 200);
    const favData = JSON.parse(favCtl.buf.toString('utf8'));
    assert.strictEqual(favData.music.isFavorite, !statusData.music.isFavorite);

    const seekCtl = await httpJson('/api/adb/music/control', 'POST', { action: 'seekTo', positionMs: 25000 });
    assert.strictEqual(seekCtl.statusCode, 200);
    assert.ok(Math.abs(JSON.parse(seekCtl.buf.toString('utf8')).music.positionMs - 25000) < 1000);

    const nextCtl = await httpJson('/api/adb/music/control', 'POST', { action: 'next' });
    assert.strictEqual(nextCtl.statusCode, 200);
    assert.notStrictEqual(JSON.parse(nextCtl.buf.toString('utf8')).music.trackKey, statusData.music.trackKey);

    const devCtl = await httpJson('/api/adb/music/device', 'POST', { serial: 'demo-phone' });
    assert.strictEqual(devCtl.statusCode, 200);
    assert.strictEqual(JSON.parse(devCtl.buf.toString('utf8')).music.selectedSerial, 'demo-phone');
    const devAuto = await httpJson('/api/adb/music/device', 'POST', { serial: 'auto' });
    assert.strictEqual(devAuto.statusCode, 200);
    assert.strictEqual(JSON.parse(devAuto.buf.toString('utf8')).music.selectedSerial, 'auto');

    const appIconRes = await httpJson(statusData.music.appIconUrl);
    assert.strictEqual(appIconRes.statusCode, 200);
    assert.ok(String(appIconRes.headers['content-type']).includes('image/svg+xml'));

    // Test AppPrefsStore musicAccentMode & musicRealtimeVisualizer persistence
    const p1 = await httpJson('/api/app/prefs', 'POST', { musicAccentMode: 'app', musicRealtimeVisualizer: false });
    assert.strictEqual(p1.statusCode, 200);
    const p1Data = JSON.parse(p1.buf.toString('utf8')).prefs;
    assert.strictEqual(p1Data.musicAccentMode, 'app');
    assert.strictEqual(p1Data.musicRealtimeVisualizer, false);
    const p2 = await httpJson('/api/app/prefs', 'POST', { musicAccentMode: 'invalid', musicRealtimeVisualizer: true });
    assert.strictEqual(p2.statusCode, 200);
    const p2Data = JSON.parse(p2.buf.toString('utf8')).prefs;
    assert.strictEqual(p2Data.musicAccentMode, 'app', 'invalid musicAccentMode must be ignored');
    assert.strictEqual(p2Data.musicRealtimeVisualizer, true);

    const pSize1 = await httpJson('/api/app/prefs', 'POST', { musicPillWidth: 320, musicPanelScale: 120 });
    assert.strictEqual(pSize1.statusCode, 200);
    const pSize1Data = JSON.parse(pSize1.buf.toString('utf8')).prefs;
    assert.strictEqual(pSize1Data.musicPillWidth, 320);
    assert.strictEqual(pSize1Data.musicPanelScale, 120);
    const pSizeClampHi = await httpJson('/api/app/prefs', 'POST', { musicPillWidth: 999, musicPanelScale: 300 });
    const pSizeHi = JSON.parse(pSizeClampHi.buf.toString('utf8')).prefs;
    assert.strictEqual(pSizeHi.musicPillWidth, 380);
    assert.strictEqual(pSizeHi.musicPanelScale, 135);
    const pSizeClampLo = await httpJson('/api/app/prefs', 'POST', { musicPillWidth: 50, musicPanelScale: 20 });
    const pSizeLo = JSON.parse(pSizeClampLo.buf.toString('utf8')).prefs;
    assert.strictEqual(pSizeLo.musicPillWidth, 160);
    assert.strictEqual(pSizeLo.musicPanelScale, 80);

    const pStageScale1 = await httpJson('/api/app/prefs', 'POST', { musicStageLyricsScale: 135 });
    assert.strictEqual(pStageScale1.statusCode, 200);
    assert.strictEqual(JSON.parse(pStageScale1.buf.toString('utf8')).prefs.musicStageLyricsScale, 135);
    const pStageScaleHi = await httpJson('/api/app/prefs', 'POST', { musicStageLyricsScale: 300 });
    assert.strictEqual(JSON.parse(pStageScaleHi.buf.toString('utf8')).prefs.musicStageLyricsScale, 160);
    const pStageScaleLo = await httpJson('/api/app/prefs', 'POST', { musicStageLyricsScale: 20 });
    assert.strictEqual(JSON.parse(pStageScaleLo.buf.toString('utf8')).prefs.musicStageLyricsScale, 70);

    const pInset1 = await httpJson('/api/app/prefs', 'POST', { musicStageLyricsInset: 45 });
    assert.strictEqual(pInset1.statusCode, 200);
    assert.strictEqual(JSON.parse(pInset1.buf.toString('utf8')).prefs.musicStageLyricsInset, 45);
    const pInsetHi = await httpJson('/api/app/prefs', 'POST', { musicStageLyricsInset: 200 });
    assert.strictEqual(JSON.parse(pInsetHi.buf.toString('utf8')).prefs.musicStageLyricsInset, 100);
    const pInsetLo = await httpJson('/api/app/prefs', 'POST', { musicStageLyricsInset: -10 });
    assert.strictEqual(JSON.parse(pInsetLo.buf.toString('utf8')).prefs.musicStageLyricsInset, 0);

    const pVInset1 = await httpJson('/api/app/prefs', 'POST', { musicStageLyricsVInset: 55 });
    assert.strictEqual(pVInset1.statusCode, 200);
    assert.strictEqual(JSON.parse(pVInset1.buf.toString('utf8')).prefs.musicStageLyricsVInset, 55);
    const pVInsetHi = await httpJson('/api/app/prefs', 'POST', { musicStageLyricsVInset: 150 });
    assert.strictEqual(JSON.parse(pVInsetHi.buf.toString('utf8')).prefs.musicStageLyricsVInset, 100);
    const pVInsetLo = await httpJson('/api/app/prefs', 'POST', { musicStageLyricsVInset: -5 });
    assert.strictEqual(JSON.parse(pVInsetLo.buf.toString('utf8')).prefs.musicStageLyricsVInset, 0);

    const pWin1 = await httpJson('/api/app/prefs', 'POST', { mainWindowWidth: 1240, mainWindowHeight: 820, mainWindowMaximized: true });
    assert.strictEqual(pWin1.statusCode, 200);
    const pWin1Data = JSON.parse(pWin1.buf.toString('utf8')).prefs;
    assert.strictEqual(pWin1Data.mainWindowWidth, 1240);
    assert.strictEqual(pWin1Data.mainWindowHeight, 820);
    assert.strictEqual(pWin1Data.mainWindowMaximized, true);
    const pWinMin = await httpJson('/api/app/prefs', 'POST', { mainWindowWidth: 600, mainWindowHeight: 400 });
    const pWinMinData = JSON.parse(pWinMin.buf.toString('utf8')).prefs;
    assert.strictEqual(pWinMinData.mainWindowWidth, 1000);
    assert.strictEqual(pWinMinData.mainWindowHeight, 680);
    const pWinReset = await httpJson('/api/app/prefs', 'POST', { mainWindowWidth: 0, mainWindowHeight: 0, mainWindowMaximized: false });
    const pWinResetData = JSON.parse(pWinReset.buf.toString('utf8')).prefs;
    assert.strictEqual(pWinResetData.mainWindowWidth, 0);
    assert.strictEqual(pWinResetData.mainWindowHeight, 0);
    assert.strictEqual(pWinResetData.mainWindowMaximized, false);

    const pTb1 = await httpJson('/api/app/prefs', 'POST', {
      titlebarSearchVisible: false,
      titlebarSearchWidth: 460,
      titlebarAiVisible: false,
      titlebarMusicVisible: false,
    });
    assert.strictEqual(pTb1.statusCode, 200);
    const pTb1Data = JSON.parse(pTb1.buf.toString('utf8')).prefs;
    assert.strictEqual(pTb1Data.titlebarSearchVisible, false);
    assert.strictEqual(pTb1Data.titlebarSearchWidth, 460);
    assert.strictEqual(pTb1Data.titlebarAiVisible, false);
    assert.strictEqual(pTb1Data.titlebarMusicVisible, false);
    const pTbHi = await httpJson('/api/app/prefs', 'POST', { titlebarSearchWidth: 900 });
    assert.strictEqual(JSON.parse(pTbHi.buf.toString('utf8')).prefs.titlebarSearchWidth, 540);
    const pTbLo = await httpJson('/api/app/prefs', 'POST', { titlebarSearchWidth: 100 });
    assert.strictEqual(JSON.parse(pTbLo.buf.toString('utf8')).prefs.titlebarSearchWidth, 220);
    await httpJson('/api/app/prefs', 'POST', {
      titlebarSearchVisible: true,
      titlebarSearchWidth: 380,
      titlebarAiVisible: true,
      titlebarMusicVisible: true,
    });

    const pWrap1 = await httpJson('/api/app/prefs', 'POST', { musicStageLyricsWrap: 'nowrap' });
    assert.strictEqual(pWrap1.statusCode, 200);
    assert.strictEqual(JSON.parse(pWrap1.buf.toString('utf8')).prefs.musicStageLyricsWrap, 'nowrap');
    const pWrapBad = await httpJson('/api/app/prefs', 'POST', { musicStageLyricsWrap: 'bogus' });
    assert.strictEqual(JSON.parse(pWrapBad.buf.toString('utf8')).prefs.musicStageLyricsWrap, 'nowrap', 'invalid musicStageLyricsWrap must be ignored');
    const pWrapReset = await httpJson('/api/app/prefs', 'POST', { musicStageLyricsWrap: 'wrap' });
    assert.strictEqual(JSON.parse(pWrapReset.buf.toString('utf8')).prefs.musicStageLyricsWrap, 'wrap');

    const pOffset1 = await httpJson('/api/app/prefs', 'POST', { musicLyricsOffsetMs: 340 });
    assert.strictEqual(JSON.parse(pOffset1.buf.toString('utf8')).prefs.musicLyricsOffsetMs, 300, 'offset must snap to 100ms step');
    const pOffsetNeg = await httpJson('/api/app/prefs', 'POST', { musicLyricsOffsetMs: -1260 });
    assert.strictEqual(JSON.parse(pOffsetNeg.buf.toString('utf8')).prefs.musicLyricsOffsetMs, -1300);
    const pOffsetHi = await httpJson('/api/app/prefs', 'POST', { musicLyricsOffsetMs: 9000 });
    assert.strictEqual(JSON.parse(pOffsetHi.buf.toString('utf8')).prefs.musicLyricsOffsetMs, 5000);
    const pOffsetLo = await httpJson('/api/app/prefs', 'POST', { musicLyricsOffsetMs: -9000 });
    assert.strictEqual(JSON.parse(pOffsetLo.buf.toString('utf8')).prefs.musicLyricsOffsetMs, -5000);
    const pOffsetZero = await httpJson('/api/app/prefs', 'POST', { musicLyricsOffsetMs: -20 });
    assert.strictEqual(Object.is(JSON.parse(pOffsetZero.buf.toString('utf8')).prefs.musicLyricsOffsetMs, 0), true, 'zero offset must normalize to +0');

    const pPinOn = await httpJson('/api/app/prefs', 'POST', { mainWindowAlwaysOnTop: true });
    assert.strictEqual(JSON.parse(pPinOn.buf.toString('utf8')).prefs.mainWindowAlwaysOnTop, true);
    const pPinOff = await httpJson('/api/app/prefs', 'POST', { mainWindowAlwaysOnTop: false });
    assert.strictEqual(JSON.parse(pPinOff.buf.toString('utf8')).prefs.mainWindowAlwaysOnTop, false);

    const pText1 = await httpJson('/api/app/prefs', 'POST', { musicPillTextMode: 'title' });
    assert.strictEqual(pText1.statusCode, 200);
    assert.strictEqual(JSON.parse(pText1.buf.toString('utf8')).prefs.musicPillTextMode, 'title');
    const pTextInvalid = await httpJson('/api/app/prefs', 'POST', { musicPillTextMode: 'bogus' });
    assert.strictEqual(pTextInvalid.statusCode, 200);
    assert.strictEqual(JSON.parse(pTextInvalid.buf.toString('utf8')).prefs.musicPillTextMode, 'title', 'invalid musicPillTextMode must be ignored');
    const pTextReset = await httpJson('/api/app/prefs', 'POST', { musicPillTextMode: 'lyric' });
    assert.strictEqual(JSON.parse(pTextReset.buf.toString('utf8')).prefs.musicPillTextMode, 'lyric');

    const pStyle1 = await httpJson('/api/app/prefs', 'POST', { musicPillStyle: 'compact' });
    assert.strictEqual(pStyle1.statusCode, 200);
    assert.strictEqual(JSON.parse(pStyle1.buf.toString('utf8')).prefs.musicPillStyle, 'compact');
    const pStyleBad = await httpJson('/api/app/prefs', 'POST', { musicPillStyle: 'bogus' });
    assert.strictEqual(JSON.parse(pStyleBad.buf.toString('utf8')).prefs.musicPillStyle, 'compact', 'invalid musicPillStyle must be ignored');
    const pStyleReset = await httpJson('/api/app/prefs', 'POST', { musicPillStyle: 'detailed' });
    assert.strictEqual(JSON.parse(pStyleReset.buf.toString('utf8')).prefs.musicPillStyle, 'detailed');

    const pStageOff = await httpJson('/api/app/prefs', 'POST', { musicStageLyricsEnabled: false });
    assert.strictEqual(pStageOff.statusCode, 200);
    assert.strictEqual(JSON.parse(pStageOff.buf.toString('utf8')).prefs.musicStageLyricsEnabled, false);
    const pStageOn = await httpJson('/api/app/prefs', 'POST', { musicStageLyricsEnabled: true });
    assert.strictEqual(JSON.parse(pStageOn.buf.toString('utf8')).prefs.musicStageLyricsEnabled, true);

    // Test GET /api/adb/music/spectrum SSE stream
    const specHeaders = await new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: '/api/adb/music/spectrum', method: 'GET' }, (res) => {
        res.once('data', (chunk) => {
          resolve({ statusCode: res.statusCode, contentType: res.headers['content-type'], firstChunk: chunk.toString('utf8') });
          req.destroy();
        });
      });
      req.on('error', reject);
      req.end();
    });
    assert.strictEqual(specHeaders.statusCode, 200);
    assert.ok(String(specHeaders.contentType).includes('text/event-stream'));
    assert.ok(specHeaders.firstChunk.includes('event: spectrum'));
  } finally {
    app.adbMusic.stop();
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 7. index.html Dynamic Island DOM, CSS, SSE & script syntax verification
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  for (const needle of [
    'id="musicIslandPill"',
    'id="musicIslandPanel"',
    'id="musicIslandBackdrop"',
    'id="miCover"',
    'id="miTitle"',
    'id="miArtist"',
    'id="miLyricsWrap"',
    'id="miProgressBar"',
    'id="miFavBtn"',
    'id="miPrevBtn"',
    'id="miPlayBtn"',
    'id="miNextBtn"',
    'id="miLoopBtn"',
    "es.addEventListener('adb-music'",
    'initMusicIsland();',
    '.tb-search-wrap.has-island.search-focused .mi-pill',
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing Dynamic Island hook: ${needle}`);
  }
  const lightPillMatch = indexHtml.match(/:root\[data-theme="light"\]\s+\.mi-pill\s*\{([^}]*)\}/);
  assert.ok(lightPillMatch, 'index.html must define light theme .mi-pill style');
  assert.ok(!lightPillMatch[1].includes('rgba(24, 26, 33'), 'light theme .mi-pill must not use dark black background');
  assert.ok(indexHtml.includes(':root[data-theme="light"] .mi-lyric-line.active'), 'light mode active lyric must beat :root[data-theme="light"] .mi-lyric-line specificity');
  assert.ok(indexHtml.includes(':root[data-theme="light"] .mi-ctl-btn.mi-play-main:hover:not(:disabled)'), 'light mode play button hover must beat :root[data-theme="light"] .mi-ctl-btn:hover specificity');
  assert.ok(indexHtml.includes('id="miLyricsWrap" class="mi-lyrics" style="display:none;"'), 'empty lyrics box should default hidden');
  assert.ok(indexHtml.includes("wrap.style.display = 'none';") && indexHtml.includes("toggleBtn.style.display = 'none'"), 'lyrics box and toggle button must hide when no lyrics');
  assert.ok(indexHtml.includes('lm === 2 ? MI_SVG_LOOP_ONE : lm === 3 ? MI_SVG_SHUFFLE : MI_SVG_LOOP_ALL'), 'loop icon mapping must use 1=list, 2=single, 3=random');
  for (const needle of ['id="miDeviceBtn"', 'id="miDeviceMenu"', 'id="miAlbum"', 'id="miTitleText"', 'miTitleMarquee', 'id="miLyricsList"', 'id="miAppIcon"']) {
    assert.ok(indexHtml.includes(needle), `index.html missing upgraded Dynamic Island hook: ${needle}`);
  }
  assert.ok(!indexHtml.includes('class="mi-topbar"'), 'redundant .mi-topbar row should be removed');
  assert.ok(indexHtml.includes('.mi-lyrics.expanded::-webkit-scrollbar-button'), 'lyrics scrollbar must hide arrow buttons');
  assert.ok(!/\.mi-lyrics\.expanded\s*\{[^}]*scrollbar-width\s*:\s*thin/.test(indexHtml), 'must not set scrollbar-width: thin which breaks custom webkit scrollbar');
  assert.ok(!indexHtml.includes('id="miRefreshBtn"'), 'refresh button should be removed from Dynamic Island');
  for (const needle of [
    'lastMarqueeSig',
    'miPillLyricIn',
    'syncSlidingIndicator',
    'gs-slide-right',
    'gs-slide-left',
    'gs-slide-out-left',
    'gs-slide-out-right',
    'gsSlideOutLeft',
    'gsSlideOutRight',
    'gs-results-stage',
    'gs-results-ghost',
    'id="calViewSeg"',
    'id="drawerNavIndicator"',
    'id="noteBookIndicator"',
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing motion/indicator hook: ${needle}`);
  }
  const posLyrCode = indexHtml.slice(indexHtml.indexOf('function positionMusicLyrics('), indexHtml.indexOf('function renderMusicLyrics('));
  assert.ok(posLyrCode.includes('wrap.scrollTop = 0'), 'positionMusicLyrics must reset wrap.scrollTop = 0 when collapsed to prevent lyrics disappearing');

  // 8. Spectrum DSP & visualizer fallback + UI hooks for wave canvas, cover accent, and nav-label z-index
  const silencePcm = Buffer.alloc(256 * 4);
  const silSpec = analyzePcmSpectrum(silencePcm, 12, 48000);
  assert.strictEqual(silSpec.rms, 0);
  assert.strictEqual(silSpec.bands.length, 12);
  assert.ok(silSpec.bands.every((v) => v === 0));

  const sinePcm = Buffer.alloc(256 * 4);
  for (let i = 0; i < 256; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 18000);
    sinePcm.writeInt16LE(sample, i * 4);
    sinePcm.writeInt16LE(sample, i * 4 + 2);
  }
  const sineSpec = analyzePcmSpectrum(sinePcm, 12, 48000);
  assert.ok(sineSpec.rms > 0.2, 'sine wave PCM should report significant RMS');
  assert.ok(sineSpec.bands.some((v) => v > 0.2), 'sine wave PCM should light up spectrum bands');

  const vizEvents = [];
  const mockVizRes = { writableEnded: false, destroyed: false, write: (s) => vizEvents.push(s), end: () => {} };
  const viz = new AdbMusicVisualizer({
    getMusicState: () => ({ hasTrack: true, isPlaying: true, serial: '', demoMode: false }),
    isEnabled: () => true,
  });
  viz.attachClient(mockVizRes);
  assert.ok(vizEvents.some((s) => s.includes('"mode":"ambient"')), 'visualizer must fall back to ambient mode when no serial');
  viz.detachClient(mockVizRes);
  viz.stop();

  for (const needle of [
    'id="miWaveCanvas"',
    'id="musicAccentModeSelect"',
    'id="musicRealtimeVisualizerCheck"',
    'id="btnAccentFromMusic"',
    'id="btnAccentFromWindows"',
    'useMusicCoverAccent',
    'useWindowsAccent',
    'syncGlobalAccentFromMusicCover',
    'extractCoverAccentColor',
    'MATERIAL_YOU_MUSIC',
    'materialYouMusicTint',
    '--mi-accent',
    '--mi-on-accent',
    '--mi-accent-text',
    '--mi-glow-accent',
    '.drawer-scroll .nav-label',
    '#noteBookList .note-book-section',
    '音乐显示',
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing visualizer/accent/z-index hook: ${needle}`);
  }
  assert.ok(!indexHtml.includes('灵动岛'), 'index.html must not contain 灵动岛 (renamed to 音乐显示)');
  const vizSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'adb-music-visualizer.js'), 'utf8');
  assert.ok(!vizSrc.includes('灵动岛'), 'adb-music-visualizer.js must not contain 灵动岛');

  const { parseWindowsDwmAccentColor } = require('../src/server');
  assert.strictEqual(parseWindowsDwmAccentColor('    AccentColor    REG_DWORD    0xff5cabb9', 'abgr'), '#b9ab5c');
  assert.strictEqual(parseWindowsDwmAccentColor('    ColorizationColor    REG_DWORD    0xc4b9ab5c', 'argb'), '#b9ab5c');
  assert.strictEqual(parseWindowsDwmAccentColor('ERROR: The system was unable to find the specified registry key', 'abgr'), '');

  const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main-preload.js'), 'utf8');
  assert.ok(preloadSrc.includes('getWindowsAccentColor'), 'main-preload.js must expose getWindowsAccentColor');
  assert.ok(preloadSrc.includes('onWindowsAccentColorChange'), 'main-preload.js must expose onWindowsAccentColorChange');
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.ok(mainSrc.includes('win-get-accent-color'), 'electron/main.js must handle win-get-accent-color');
  assert.ok(mainSrc.includes('accent-color-changed'), 'electron/main.js must listen for accent-color-changed');

  const injPortServer = createAppServer({
    appPrefsPath: path.join(os.tmpdir(), `vivo-sys-acc-test-${Date.now()}.json`),
    enablePcMusic: false,
    getSystemAccentColor: () => 'b9ab5cff',
  });
  await new Promise((resolve) => injPortServer.server.listen(0, '127.0.0.1', resolve));
  try {
    const injAddr = injPortServer.server.address();
    const injResp = await new Promise((resolve, reject) => {
      const r = http.get(`http://127.0.0.1:${injAddr.port}/api/system/accent-color`, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
      });
      r.on('error', reject);
    });
    assert.strictEqual(injResp.status, 200);
    assert.strictEqual(injResp.body.ok, true);
    assert.strictEqual(injResp.body.supported, true);
    assert.strictEqual(injResp.body.color, '#b9ab5c');
    assert.strictEqual(injResp.body.source, 'electron');
  } finally {
    await new Promise((resolve) => injPortServer.server.close(resolve));
    if (typeof injPortServer.close === 'function') await injPortServer.close().catch(() => {});
  }

  // Windows PC local music (SMTC) integration & smart-select tests
  const { PC_LOCAL_SERIAL, resolvePcAppDisplayName, parsePcMusicResponseLine } = require('../src/pc-music');
  assert.strictEqual(resolvePcAppDisplayName('cloudmusic.exe'), '网易云音乐');
  assert.strictEqual(resolvePcAppDisplayName('SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify'), 'Spotify');
  assert.strictEqual(resolvePcAppDisplayName('Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic'), 'Windows 媒体播放器');
  assert.strictEqual(resolvePcAppDisplayName('MyPlayer_abc1234567890!App.exe'), 'App');
  assert.strictEqual(parsePcMusicResponseLine('not json'), null);
  assert.deepStrictEqual(parsePcMusicResponseLine('{"id":1,"ok":true}'), { id: 1, ok: true });

  const tinyPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const pcControls = [];
  let pcPlaying = true;
  const mockPcProvider = {
    isSupported: () => true,
    poll: async () => ({
      ok: true,
      hasTrack: true,
      sourceAppId: 'cloudmusic.exe',
      isPlaying: pcPlaying,
      trackName: 'PC 歌曲',
      artistName: 'PC 歌手',
      albumName: 'PC 专辑',
      positionMs: 12000,
      durationMs: 180000,
      canPlay: true,
      canPause: true,
      canNext: false,
      canPrevious: false,
      canSeek: true,
      thumbnailBase64: tinyPngB64,
    }),
    control: async (action, payload) => {
      pcControls.push({ action, payload });
      if (action === 'pause') pcPlaying = false;
      if (action === 'play') pcPlaying = true;
      return { ok: true };
    },
    stop: () => {},
  };
  const pcMon = new AdbMusicMonitor({
    adbManager: {
      runAdb: async () => ({
        stdout: 'Sessions:\n  mCurrentController=true\n  active=true\n  package=com.tencent.qqmusic\n  state=PlaybackState {state=PAUSED(2), position=5000, updated=1000}\n  metadata: size=2, description=手机歌, 手机歌手, 手机专辑\n__VC_UPTIME__\n100.0 0.0\n',
        stderr: '',
      }),
    },
    getTargetSerials: () => ['DEV_PHONE'],
    getDeviceOptions: () => [{ serial: 'DEV_PHONE', label: '测试手机', deviceType: 'phone' }],
    pcMusicProvider: mockPcProvider,
    isDemoMode: () => false,
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}), arrayBuffer: async () => Buffer.alloc(0) }),
  });
  const pcState = await pcMon.pollOnce({ force: true });
  assert.strictEqual(pcState.serial, PC_LOCAL_SERIAL, 'smart select should prefer actively playing PC session over paused phone');
  assert.strictEqual(pcState.source, 'windows_smtc');
  assert.strictEqual(pcState.appName, '网易云音乐');
  assert.strictEqual(pcState.hasCover, true, 'SMTC thumbnailBase64 must populate cover cache');
  assert.strictEqual(pcState.capabilities.playPause, true, 'PC playPause must remain enabled via SMTC/media-key fallback');
  assert.strictEqual(pcState.capabilities.skip, true, 'PC skip must remain enabled even when SMTC reports canNext/canPrevious=false');
  assert.ok(pcState.devices.some((d) => d.serial === PC_LOCAL_SERIAL && d.deviceType === 'pc'));
  const favPc = await pcMon.control('toggleFavorite');
  assert.strictEqual(favPc.ok, false);
  assert.strictEqual(favPc.unsupported, true);
  const pausePc = await pcMon.control('pause');
  assert.strictEqual(pausePc.ok, true);
  assert.strictEqual(pausePc.source, 'windows_smtc');
  const seekPc = await pcMon.control('seekTo', { positionMs: 45000 });
  assert.strictEqual(seekPc.ok, true);
  assert.deepStrictEqual(pcControls.map((c) => c.action), ['pause', 'seekTo']);
  assert.strictEqual(pcControls[0].payload.sourceAppId, 'cloudmusic.exe', 'PC control must forward sourceAppId for targeted session selection');
  pcMon.stop();

  const pcMusicSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'pc-music.js'), 'utf8');
  assert.ok(pcMusicSrc.includes('TryTogglePlayPauseAsync'), 'pc-music.js should fall back to TryTogglePlayPauseAsync');
  assert.ok(pcMusicSrc.includes('SendMediaKey') && pcMusicSrc.includes('keybd_event'), 'pc-music.js should include Win32 media key fallback');
  assert.ok(pcMusicSrc.includes('mediaKeyOnlyApps') && pcMusicSrc.includes('WaitForPlaybackState') && pcMusicSrc.includes('WaitForTrackOrPosChange'), 'pc-music.js must detect fake-success SMTC responses and cache media-key fallback');
  assert.ok(pcMusicSrc.includes("'-File'") && !pcMusicSrc.includes("'-EncodedCommand'"), 'pc-music.js must launch worker via temp -File to avoid Windows ENAMETOOLONG');
  assert.ok(indexHtml.includes('position: fixed; top: 48px; left: 50%; z-index: 260;'), '.toast must sit above music island panel/backdrop');
  assert.ok(indexHtml.includes('.mi-ctl-btn svg { width: calc(20px * var(--mi-panel-scale, 1)); height: calc(20px * var(--mi-panel-scale, 1)); fill: currentColor; pointer-events: none; }'), '.mi-ctl-btn svg must set pointer-events: none');
  assert.ok(indexHtml.includes("getAttribute('data-icon-key')"), 'renderMusicIsland must guard button innerHTML writes with data-icon-key');
  assert.ok(indexHtml.includes('serial: (extra && extra.serial) || (state.music && state.music.serial) || \'\''), 'musicControl must forward displayed track serial');

  const pcVizEvents = [];
  const mockPcVizRes = { writableEnded: false, destroyed: false, write: (s) => pcVizEvents.push(s), end: () => {} };
  const pcViz = new AdbMusicVisualizer({
    getMusicState: () => ({ hasTrack: true, isPlaying: true, serial: PC_LOCAL_SERIAL, demoMode: false }),
    isEnabled: () => true,
  });
  pcViz.attachClient(mockPcVizRes);
  assert.ok(pcVizEvents.some((s) => s.includes('"mode":"ambient"') && s.includes('"reason":"pc-local"')), 'visualizer must stay ambient for pc:local');
  pcViz.detachClient(mockPcVizRes);
  pcViz.stop();

  // Verify NetEase v3 per-song cover is preferred over v1 shared EP/album cover
  const v3FetchUrls = [];
  const v3Mon = new AdbMusicMonitor({
    adbManager: { runAdb: async () => ({ stdout: '', stderr: '' }) },
    getTargetSerials: () => [],
    isDemoMode: () => false,
    fetchImpl: async (url) => {
      v3FetchUrls.push(String(url));
      if (String(url).includes('/api/v3/song/detail')) {
        return {
          ok: true,
          json: async () => ({
            songs: [{
              id: 2631333977,
              name: '经过',
              dt: 215493,
              al: {
                name: '原神-「经过 Passing memories」四周年主题曲EP专辑',
                picUrl: 'https://p2.music.126.net/track-specific-cover.jpg',
              },
            }],
          }),
        };
      }
      if (String(url).includes('/api/song/detail/')) {
        return {
          ok: true,
          json: async () => ({
            songs: [{
              id: 2631333977,
              album: { picUrl: 'https://p2.music.126.net/shared-ep-album-cover.jpg' },
            }],
          }),
        };
      }
      if (String(url).includes('track-specific-cover.jpg')) {
        const png = Buffer.from(tinyPngB64, 'base64');
        return {
          ok: true,
          headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : '') },
          arrayBuffer: async () => png,
        };
      }
      return { ok: false, status: 404, json: async () => ({}), arrayBuffer: async () => Buffer.alloc(0) };
    },
  });
  const epKey = buildTrackKey('经过', '张杰/HOYO-MiX', 'com.netease.cloudmusic');
  v3Mon._state.trackKey = epKey;
  await v3Mon._resolveOnlineEnrichment(
    'DEV_PHONE',
    epKey,
    '经过',
    '张杰/HOYO-MiX',
    '',
    215493,
    false,
    '2631333977',
    'com.netease.cloudmusic'
  );
  assert.ok(v3FetchUrls.some((u) => u.includes('track-specific-cover.jpg?param=300y300')), 'must fetch per-song cover from v3 song/detail');
  assert.ok(!v3FetchUrls.some((u) => u.includes('shared-ep-album-cover.jpg')), 'must not use v1 shared album cover when v3 cover is available');
  assert.strictEqual(v3Mon._coverCache.has(epKey), true);
  v3Mon.stop();

  // Crisp music display typography checks
  assert.ok(!indexHtml.includes('filter: blur(0.45px)'), 'blurry lyric filter must be removed');
  assert.ok(!/\.mi-lyric-line\.active\s*\{[^}]*scale\(1\.07\)/s.test(indexHtml), 'active lyric must not use transform scale(1.07) blur');
  assert.ok(/\.mi-panel\.open\s*\{[^}]*transform\s*:\s*none/s.test(indexHtml), '.mi-panel.open must settle at transform: none');

  // Smooth global color transition checks
  assert.ok(indexHtml.includes('@property --md-primary'), 'missing @property --md-primary');
  assert.ok(indexHtml.includes('@property --tg-accent'), 'missing @property --tg-accent');
  assert.ok(!indexHtml.includes('@property --mi-accent'), '--mi-accent must NOT be @property registered (preserves fallback)');
  assert.ok(indexHtml.includes('data-color-anim'), 'missing data-color-anim activation');

  // Settings drill-down checks
  for (const sNeedle of [
    'id="settingsHomeView"',
    'id="settingsDetailView"',
    'openSettingsCategory',
    'closeSettingsCategory',
    'settingsSlideInForward',
    'settingsSlideInBack',
    'data-settings-cat="appearance"',
    'data-settings-cat="performance"',
    'data-settings-cat="general"',
    'data-settings-cat="calendar"',
    'data-settings-cat="pcmode"',
    'data-settings-cat="storage"',
    'data-settings-cat="about"',
    'musicTint',
    'id="appAmbientOrbs"',
    'app-ambient-orb',
    ':root[data-has-wallpaper="1"] .app-ambient-orbs',
    'ambientOrbDrift1',
    'musicLastCoverPalette',
    'scheduleMusicAccentFallback',
    'id="miPillTextInner"',
    'syncMusicPillMarquee',
    '@keyframes miPillMarquee',
    'accent-settings-panel',
    'accent-source-col',
    'id="accentCurrentSwatch"',
    'id="accentCurrentHex"',
    'id="btnAccentManual"',
    'setDefaultAccentColor',
    'useManualAccent',
    'id="musicPillWidthRange"',
    'id="musicPanelScaleRange"',
    'id="musicPillTextModeSelect"',
    'setMusicPillTextMode',
    'musicPillTextMode',
    'id="musicStageLyrics"',
    'id="miStageSlotTL"',
    'id="miStageSlotBR"',
    'id="musicStageLyricsCheck"',
    'setMusicStageLyricsEnabled',
    'syncMusicStageLayout',
    'syncMusicStageLyrics',
    'setStageSlotLine',
    'mi-stage-scale',
    '@keyframes miStageFadeIn',
    '@keyframes miStageFadeOut',
    '@keyframes miStageGrow',
    '--mi-pill-width',
    '--mi-panel-scale',
  ]) {
    assert.ok(indexHtml.includes(sNeedle), `index.html missing settings/orb/tint hook: ${sNeedle}`);
  }
  const ambientOrbsCss = indexHtml.match(/\.app-ambient-orbs\s*\{([^}]*)\}/);
  assert.ok(
    ambientOrbsCss && ambientOrbsCss[1].includes('inset: 0;'),
    '.app-ambient-orbs must cover full viewport including titlebar'
  );
  const noWpTitlebarCss = indexHtml.match(/:root:not\(\[data-has-wallpaper="1"\]\)\s+\.titlebar\s*\{([^}]*)\}/);
  assert.ok(
    noWpTitlebarCss && noWpTitlebarCss[1].includes('background: transparent;'),
    'no-wallpaper .titlebar must be transparent so ambient orbs extend seamlessly into titlebar'
  );
  assert.ok(
    indexHtml.includes('.tb-ctl button:focus:not(:focus-visible) { outline: none; }'),
    'window control buttons must suppress default mouse-click focus outline'
  );
  const lightStageLineMatch = indexHtml.match(/:root\[data-theme="light"\]\s+\.mi-stage-line\s*\{([^}]*)\}/);
  assert.ok(
    lightStageLineMatch &&
    lightStageLineMatch[1].includes('color-mix(in srgb, var(--mi-accent') &&
    lightStageLineMatch[1].includes('#ffffff') &&
    lightStageLineMatch[1].includes('0 0 10px color-mix(in srgb, var(--mi-accent') &&
    !lightStageLineMatch[1].includes('#141720') &&
    !lightStageLineMatch[1].includes('rgba(255, 255, 255'),
    'light mode stage lyrics must use brightened --mi-accent mixed with white and layered theme bloom without white shadow box'
  );
  assert.ok(
    indexHtml.includes('displayLines[curDispIdx - 1]'),
    'stage lyrics must keep previous line and show newly playing line on alternating slot'
  );
  assert.ok(indexHtml.includes('.mi-stage-meteor'), 'active stage lyric must render shooting meteor element');
  assert.ok(indexHtml.includes('.mi-stage-meteor-trail'), 'meteor trail wrapper must exist');
  assert.ok(indexHtml.includes('.mi-stage-meteor-head'), 'meteor star head sibling must exist');
  assert.ok(indexHtml.includes('.mi-stage-line.is-current .mi-stage-meteor-trail i'), 'active stage lyric meteor trail must animate on current line');
  assert.ok(indexHtml.includes('.mi-stage-line.is-previous'), 'previous stage lyric must define dimmed style');
  assert.ok(indexHtml.includes('@keyframes miStageMeteorTrail'), 'active stage lyric meteor trail must define keyframes');
  assert.ok(indexHtml.includes('@keyframes miStageMeteorHead'), 'active stage lyric meteor head must define keyframes');
  assert.ok(indexHtml.includes('1 forwards;') && indexHtml.includes('miStageMeteorTrail var(--mi-meteor-dur'), 'meteor animation must run once with duration scaled per lyric line');
  assert.ok(indexHtml.includes('--mi-meteor-dur') && indexHtml.includes('--mi-meteor-delay') && indexHtml.includes('calcLineTiming'), 'meteor speed and delay must be calculated from line timing');
  assert.ok(indexHtml.includes('.mi-stage-lyrics.is-paused .mi-stage-meteor-trail i'), 'meteor trail must pause with playback');
  const meteorTrailCss = indexHtml.match(/\.mi-stage-meteor-trail\s*\{([^}]*)\}/);
  assert.ok(meteorTrailCss && meteorTrailCss[1].includes('overflow: hidden;') && meteorTrailCss[1].includes('mask-image:'), 'meteor trail must clip behind launch point so trail only appears along flown path');
  const meteorTrailICss = indexHtml.match(/\.mi-stage-meteor-trail\s+i\s*\{([^}]*)\}/);
  assert.ok(meteorTrailICss && meteorTrailICss[1].includes('drop-shadow(') && !meteorTrailICss[1].includes('box-shadow:'), 'meteor trail must use alpha-aware drop-shadow instead of box-shadow to avoid hollow dark tail');
  assert.ok(indexHtml.includes('id="musicStageLyricsScaleRange"'), 'settings must expose bottom stage lyrics scale slider');
  assert.ok(indexHtml.includes('id="musicStageLyricsInsetRange"'), 'settings must expose bottom stage lyrics Y-axis inset slider');
  assert.ok(indexHtml.includes('靠近 Y 轴程度'), 'horizontal inset slider must be labeled 靠近 Y 轴程度');
  assert.ok(indexHtml.includes('靠近 X 轴程度'), 'vertical inset slider must be labeled 靠近 X 轴程度');
  assert.ok(indexHtml.includes('id="musicStageLyricsVInsetRange"'), 'settings must expose bottom stage lyrics X-axis inset slider');
  assert.ok(indexHtml.includes('--mi-stage-vpad') && indexHtml.includes('--mi-stage-row-gap'), 'stage lyrics must expose vertical inset CSS variables');
  const mainJsSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.ok(mainJsSrc.includes('function resolveInitialMainWindowBounds('), 'electron main must restore saved main window bounds');
  assert.ok(mainJsSrc.includes('function persistMainWindowSize('), 'electron main must persist main window bounds');
  assert.ok(
    mainJsSrc.includes('if (mainWindow && !mainWindow.isDestroyed()) persistMainWindowSize(mainWindow);') &&
    mainJsSrc.includes("win.on('close', (event) => {\n    persistMainWindowSize(win);"),
    'electron main must save window size on close and before-quit'
  );
  assert.ok(mainJsSrc.includes("app.setAppUserModelId('vivo 轻连')"), 'electron main must set Windows AppUserModelId to vivo 轻连 for notifications');
  assert.ok(!mainJsSrc.includes("app.setName('vivo 轻连')"), 'electron main must not override app.setName so userData path stays intact');
  for (const tbNeedle of [
    'id="titlebarSearchVisibleCheck"',
    'id="titlebarSearchWidthRange"',
    'id="titlebarAiVisibleCheck"',
    'id="titlebarMusicVisibleCheck"',
    '--tb-search-width',
    '.tb-search-wrap.hide-search',
    'applyTitlebarDisplayUi',
    'setTitlebarVisibility',
    'resetTitlebarDisplay',
  ]) {
    assert.ok(indexHtml.includes(tbNeedle), `index.html missing titlebar display control: ${tbNeedle}`);
  }
  const appearanceStart = indexHtml.indexOf('data-settings-cat="appearance"');
  const generalStart = indexHtml.indexOf('data-settings-cat="general"');
  const searchWidthPos = indexHtml.indexOf('id="titlebarSearchWidthRange"');
  const tbTitlePos = indexHtml.indexOf('自定义标题栏功能');
  const sbTitlePos = indexHtml.indexOf('自定义侧边栏功能');
  assert.ok(searchWidthPos > appearanceStart && searchWidthPos < generalStart, 'search width slider must stay in appearance settings');
  assert.ok(tbTitlePos > generalStart && tbTitlePos < sbTitlePos, '自定义标题栏功能 must sit directly above 自定义侧边栏功能 in general settings');
  assert.ok(indexHtml.includes('resetTitlebarSearchWidth'), 'search width row must have its own reset handler');
  const focusedPillCss = indexHtml.match(/\.tb-search-wrap\.has-island\.search-focused\s+\.mi-pill[\s\S]*?\{([^}]*)\}/);
  assert.ok(focusedPillCss && !focusedPillCss[1].includes('max-width:'), 'focused .mi-pill must not set max-width so width animates smoothly');
  const focusedPillTextCss = indexHtml.match(/\.tb-search-wrap\.has-island\.search-focused\s+\.mi-pill-text[\s\S]*?\{([^}]*)\}/);
  assert.ok(focusedPillTextCss && focusedPillTextCss[1].includes('opacity: 0;') && !focusedPillTextCss[1].includes('display: none'), 'focused .mi-pill-text must fade smoothly instead of display: none');
  for (const stNeedle of [
    '音乐显示方式',
    'id="musicPillStyleDetailed"',
    'id="musicPillStyleCompact"',
    'setMusicPillStyle',
    'applyMusicPillStyleUi',
    '.tb-search-wrap.has-island.mi-pill-compact .mi-pill',
  ]) {
    assert.ok(indexHtml.includes(stNeedle), `index.html missing music pill style hook: ${stNeedle}`);
  }
  assert.ok(indexHtml.includes('id="musicStageLyricsWrapSelect"'), 'settings must expose bottom stage lyrics wrap mode selector');
  assert.ok(indexHtml.includes('setMusicStageLyricsWrap'), 'wrap mode selector handler must exist');
  assert.ok(indexHtml.includes('.mi-stage-lyrics.is-nowrap'), 'nowrap CSS rules must exist');
  const nowrapSlotMatch = indexHtml.match(/\.mi-stage-lyrics\.is-nowrap\s+\.mi-stage-slot\s*\{([^}]*)\}/);
  assert.ok(nowrapSlotMatch && nowrapSlotMatch[1].includes('width: 100%;') && !nowrapSlotMatch[1].includes('width: auto;'), 'nowrap slot must keep width: 100% so meteor track does not collapse');
  assert.ok(indexHtml.includes('clamp(72px, 52%, 280px)'), 'meteor tail length must scale with lyric width');
  assert.ok(indexHtml.includes('fitStageLinesNowrap'), 'nowrap auto-fit helper must exist');
  assert.ok(indexHtml.includes('stageHeight * 0.1235'), 'default stage lyrics base size must be scaled 1.3x');
  assert.ok(
    indexHtml.includes('STAGE_PREV_VANISH_SCALE') &&
    indexHtml.includes('checkPreviousStageLyricAutoFade') &&
    indexHtml.includes('readElementVisualScale') &&
    indexHtml.includes('tlDismissedKey'),
    'previous stage lyric must auto-fade once magnification reaches threshold without remounting'
  );
  assert.ok(indexHtml.includes('musicStageLyricsScale'), 'stage lyrics layout must apply musicStageLyricsScale');
  assert.ok(indexHtml.includes('STAGE_CUR_MAX_SCALE = 1.04'), 'currently playing stage lyric must cap magnification scale');
  assert.ok(indexHtml.includes('.mi-stage-line.is-current .mi-stage-scale.is-scale-capped'), 'CSS must pause growth once current stage lyric hits scale cap');
  assert.ok(indexHtml.includes("curScaleEl.classList.add('is-scale-capped')") && indexHtml.includes("scaleEl.classList.remove('is-scale-capped')"), 'scale cap class must be applied for current line and cleared when demoted to previous');
  assert.ok(indexHtml.includes('STAGE_PREV_MAX_TOTAL_MS = 3500'), 'previous stage lyric must enforce 3.5s hard vanish ceiling');
  assert.ok(indexHtml.includes('STAGE_PREV_FADE_OUT_MS = 460'), 'previous stage lyric fade-out duration constant must exist');
  assert.ok(indexHtml.includes('function calcPrevFadeStartMs('), 'adaptive previous lyric fade timing helper must exist');
  assert.ok(/@keyframes miStageGrow\s*\{[\s\S]*?scale\(1\.10\)/.test(indexHtml), 'miStageGrow max scale must be tightened to 1.10');
  assert.ok(indexHtml.includes('setInterval(updateMusicProgressUi, 50)'), 'music progress ticker must run at 50ms for 0.1s lyric offset precision');
  assert.ok(indexHtml.includes('id="musicLyricsOffsetRange"'), 'settings must expose lyric offset slider');
  assert.ok(indexHtml.includes('stepMusicLyricsOffset'), 'settings must expose ±0.1s offset step buttons');
  assert.ok(indexHtml.includes('function getLyricSyncedPosMs('), 'lyric offset sync helper must exist');
  const fadeFnMatch = indexHtml.match(/function calcPrevFadeStartMs\(nextLineDurMs\)\s*\{[\s\S]*?\n    \}/);
  assert.ok(fadeFnMatch, 'calcPrevFadeStartMs definition must exist');
  const fadeCtx = vm.createContext({ STAGE_PREV_MAX_FADE_START_MS: 3040 });
  vm.runInContext(`${fadeFnMatch[0]}; this.fast = calcPrevFadeStartMs(1000); this.mid = calcPrevFadeStartMs(3000); this.slow = calcPrevFadeStartMs(9000);`, fadeCtx);
  assert.strictEqual(fadeCtx.fast, 1200, 'fast line must clamp previous lyric fade start to 1200ms');
  assert.strictEqual(fadeCtx.mid, 1650, 'medium line must scale fade start proportionally (55%)');
  assert.strictEqual(fadeCtx.slow, 2200, 'slow line must cap adaptive fade start at 2200ms');
  assert.ok(fadeCtx.slow + 460 <= 3500, 'fade start plus fade-out must always finish within 3.5s');
  assert.ok(indexHtml.includes('.mi-pill, .mi-panel {'), '.mi-pill must share music-accent touch glow tokens with .mi-panel');
  assert.ok(indexHtml.includes("'.mi-pill', '.tb-search-box'"), '.mi-pill must be registered in TOUCH_GLOW_SELECTOR');
  assert.ok(indexHtml.includes("'.fm-tabs button', '.docs-tab', '.seg'"), 'filter/tab/seg buttons must be registered in TOUCH_GLOW_SELECTOR');
  assert.ok(indexHtml.includes('.fm-tabs button:hover:not(:disabled)'), '.fm-tabs buttons must define smooth hover styling');
  for (const headCls of ['.fm-table-head', '.docs-table-head', '.cal-week-head']) {
    const headMatch = indexHtml.match(new RegExp(`\\${headCls}\\s*\\{([^}]*)\\}`));
    assert.ok(
      headMatch && headMatch[1].includes('transparent') && !headMatch[1].includes('var(--md-surface-low)') && !headMatch[1].includes('var(--md-surface-container)'),
      `${headCls} must use translucent background so parent z-index: -1 top glow border shows through without hazing text`
    );
  }
  assert.ok(
    indexHtml.includes('/* Shared inner glow layer (above panel background, below content) */\n    :where('),
    'shared Touch Glow base rule must use :where(...) so compound selectors cannot inflate its specificity'
  );
  assert.ok(
    !/:is\([^)]*#webExtActivePanel[^)]*\)/.test(indexHtml),
    '#webExtActivePanel must not be placed inside :is(...) or its ID specificity overrides class-level ::before rules'
  );
  const stageMainMatch = indexHtml.match(/\.mi-stage-main\s*\{([^}]*)\}/);
  assert.ok(stageMainMatch && !stageMainMatch[1].includes('overflow: hidden'), '.mi-stage-main must not clip with overflow: hidden');
  const miBackdropCss = indexHtml.slice(indexHtml.indexOf('.mi-backdrop {'), indexHtml.indexOf('.mi-backdrop.open {'));
  assert.ok(miBackdropCss.includes('inset: 0;'), '.mi-backdrop must cover the full window including titlebar');
  assert.ok(miBackdropCss.includes('radial-gradient('), '.mi-backdrop must use radial vignette gradient');
  assert.ok(miBackdropCss.includes('-webkit-app-region: no-drag;'), '.mi-backdrop must disable window drag over titlebar');
  assert.ok(indexHtml.includes(':root[data-theme="light"] .mi-backdrop'), '.mi-backdrop must define light theme vignette');
  const hslFnMatch = indexHtml.match(/function _hslToRgb\(h, s, l\)\s*\{[\s\S]*?\n    \}/);
  assert.ok(hslFnMatch, '_hslToRgb function must exist');
  const hslCtx = vm.createContext({});
  vm.runInContext(`${hslFnMatch[0]}; this.out = _hslToRgb(270, 100, 50);`, hslCtx);
  assert.deepStrictEqual(Array.from(hslCtx.out), [128, 0, 255], '_hslToRgb(270, 100, 50) must return purple, not pink');
  assert.ok(
    /\.mi-panel\s*\{[^}]*--tg-hairline\s*:[^;]*--mi-glow-accent[^}]*--tg-spot\s*:[^;]*--mi-glow-accent/s.test(indexHtml),
    '.mi-panel must scope --tg-hairline and --tg-spot to --mi-glow-accent / --mi-accent'
  );
  assert.ok(
    /\.drawer-scroll\s+\.nav-label\s*\{[^}]*z-index\s*:\s*2/.test(indexHtml),
    'sidebar category labels must sit above sliding indicator (z-index: 2)'
  );
  assert.ok(
    /#noteBookList\s+\.note-book-section\s*\{[^}]*z-index\s*:\s*2/.test(indexHtml),
    'notebook category labels must sit above sliding indicator (z-index: 2)'
  );
  const renderLyrStart = indexHtml.indexOf('function renderMusicLyrics(');
  const renderLyrEnd = indexHtml.indexOf('function renderMusicDeviceMenu(');
  assert.ok(renderLyrStart > 0 && renderLyrEnd > renderLyrStart);
  const renderLyrCode = indexHtml.slice(renderLyrStart, renderLyrEnd);
  assert.ok(!renderLyrCode.includes('scrollIntoView'), 'renderMusicLyrics must never call scrollIntoView (prevents header clipping)');
  const scriptMatches = [...indexHtml.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
  assert.ok(scriptMatches.length > 0);
  scriptMatches.forEach((m, idx) => {
    const code = m[1];
    if (code && code.trim()) {
      new vm.Script(code, { filename: `index.html#script${idx}` });
    }
  });
}

async function testAppIconAssetsSplashAndPackaging() {
  const rootDir = path.join(__dirname, '..');
  const svgPath = path.join(rootDir, 'public', 'icon.svg');
  const pngPath = path.join(rootDir, 'public', 'icon.png');
  const icoPath = path.join(rootDir, 'assets', 'icon.ico');

  assert.ok(fs.existsSync(svgPath), 'public/icon.svg must exist');
  assert.ok(fs.existsSync(pngPath), 'public/icon.png must exist');
  assert.ok(fs.existsSync(icoPath), 'assets/icon.ico must exist');

  const svgText = fs.readFileSync(svgPath, 'utf8');
  assert.ok(svgText.includes('<svg') && svgText.includes('#64A6FF') && svgText.includes('#AC8BFF'), 'icon.svg must define Concept A lighter pastel gradient');

  const pngBuf = fs.readFileSync(pngPath);
  assert.ok(pngBuf.length > 1000 && pngBuf.slice(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), 'public/icon.png must be a valid PNG');

  const icoBuf = fs.readFileSync(icoPath);
  assert.ok(icoBuf.length > 1000, 'assets/icon.ico must be non-empty');
  assert.strictEqual(icoBuf.readUInt16LE(0), 0, 'ICO reserved header must be 0');
  assert.strictEqual(icoBuf.readUInt16LE(2), 1, 'ICO image type must be 1');
  assert.ok(icoBuf.readUInt16LE(4) >= 5, 'ICO must contain multiple icon sizes');

  // Verify server serves /icon.svg, /icon.png, and /favicon.ico with correct Content-Type
  const app = createAppServer({ callbackPort: 0 });
  const port = await listenWithRetry(app.server, 0);
  const fetchAsset = (reqPath) => new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: reqPath }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, contentType: String(res.headers['content-type'] || ''), body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
  try {
    const rSvg = await fetchAsset('/icon.svg');
    assert.strictEqual(rSvg.status, 200);
    assert.ok(rSvg.contentType.includes('image/svg+xml'));
    assert.ok(rSvg.body.length > 100);

    const rPng = await fetchAsset('/icon.png');
    assert.strictEqual(rPng.status, 200);
    assert.ok(rPng.contentType.includes('image/png'));
    assert.strictEqual(rPng.body.length, pngBuf.length);

    const rIco = await fetchAsset('/favicon.ico');
    assert.strictEqual(rIco.status, 200);
    assert.ok(rIco.contentType.includes('image/x-icon'));
    assert.strictEqual(rIco.body.length, icoBuf.length);
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }

  // Verify Electron main & packaging scripts wire the new icon
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  assert.ok(mainJs.includes('function createTrayIconPngBuffer()'), 'fallback tray PNG builder must remain');
  assert.ok(mainJs.includes('function resolveAppIconPath()'), 'main.js must expose resolveAppIconPath');
  assert.ok((mainJs.match(/icon:\s*(?:app|mirror|note|ai|login)Icon/g) || []).length >= 5, 'BrowserWindow instances must receive app icon');

  const buildExeJs = fs.readFileSync(path.join(rootDir, 'scripts', 'build-exe.js'), 'utf8');
  assert.ok(buildExeJs.includes("assets', 'icon.ico'") && buildExeJs.includes('resedit'), 'build-exe.js must embed assets/icon.ico via resedit');

  const { generateInnoScript } = require('../scripts/pack-installer');
  const issWithIcon = generateInnoScript({
    appVersion: '1.3.6',
    tag: 'v1.3.6',
    sourceDir: 'C:\\src',
    outputDir: 'C:\\out',
    outputBaseName: 'setup',
    setupIconFile: 'C:\\src\\assets\\icon.ico',
  });
  assert.ok(issWithIcon.includes('SetupIconFile=C:\\src\\assets\\icon.ico'), 'generateInnoScript must emit SetupIconFile when provided');

  // Verify index.html & companion HTMLs use the new icon and choreographed startup splash
  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  for (const needle of [
    '<link rel="icon" type="image/svg+xml" href="/icon.svg" />',
    '<link rel="icon" type="image/png" href="/icon.png" />',
    '<img class="tb-logo-img" src="/icon.svg"',
    '<img class="about-logo-img" src="/icon.svg"',
    'id="appSplash"',
    'id="appSplashLogoSvg"',
    'function finishStartupSplash(',
    ':root[data-reduce-motion="1"] .app-splash',
    "localStorage.getItem('vivo_animations_enabled') === '0'",
    "sp.get('mode') === 'note-window'",
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing icon/splash hook: ${needle}`);
  }
  for (const subHtmlName of ['ai-assistant.html', 'mirror.html', 'ext-client.html']) {
    const subHtml = fs.readFileSync(path.join(rootDir, 'public', subHtmlName), 'utf8');
    assert.ok(subHtml.includes('href="/icon.svg"'), `${subHtmlName} must link /icon.svg favicon`);
  }
}

async function testFmTableActionAndCheckboxColumns() {
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

  assert.ok(
    /\.fm-table td button\s*\{[^}]*white-space:\s*nowrap;[^}]*flex-shrink:\s*0;/.test(indexHtml),
    '.fm-table td button must prevent wrapping and shrinking'
  );
  for (const needle of [
    '.fm-table th.fm-check-col,',
    '.fm-table td.fm-check-col {',
    '.fm-table th.fm-actions-col,',
    '.fm-table td.fm-actions-col {',
    '.fm-table td.fm-actions-col .fm-actions-row {',
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing .fm-table column rule: ${needle}`);
  }

  for (const widthExpr of [
    'clamp(272px, calc(280px * var(--app-font-scale, 1)), 360px)',
    'clamp(238px, calc(246px * var(--app-font-scale, 1)), 316px)',
    'clamp(262px, calc(270px * var(--app-font-scale, 1)), 348px)',
  ]) {
    const matches = indexHtml.split(widthExpr).length - 1;
    assert.strictEqual(matches, 2, `both header and body <colgroup> must use ${widthExpr}`);
  }

  assert.ok(
    indexHtml.includes('<th class="fm-check-col"><input type="checkbox" id="fmSelectAll"') &&
    indexHtml.includes('<td class="fm-check-col"><input type="checkbox" class="fm-row-check"'),
    'File Manager checkbox column must use fm-check-col'
  );
  assert.ok(
    indexHtml.includes('<th class="fm-check-col"></th><th>名称</th><th>相册</th>') &&
    indexHtml.includes('<td class="fm-check-col"><input type="checkbox" ${checked ?'),
    'Album List checkbox column must use fm-check-col'
  );
  assert.strictEqual(
    (indexHtml.match(/<td class="fm-actions-col"><div class="row fm-actions-row">/g) || []).length,
    3,
    'File Manager, Album List, and Recorder row renderers must use fm-actions-col and fm-actions-row'
  );
  assert.strictEqual(
    (indexHtml.match(/<th class="fm-actions-col">操作<\/th>/g) || []).length,
    3,
    'File Manager, Album List, and Recorder headers must use fm-actions-col'
  );
}

async function testRenameModalAndOfficialProtocol() {
  const rootDir = path.join(__dirname, '..');
  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  assert.ok(!/\bprompt\s*\(/.test(indexHtml), 'index.html must not use Electron-unsupported window.prompt()');
  for (const needle of [
    'id="appInputModal"',
    'id="appInputModalField"',
    'function showInputModal(',
    'function resolveAppInputModal(',
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing reusable input modal hook: ${needle}`);
  }
  for (const fnName of ['fmRenameByIdx', 'fmMkdir', 'renameCloudDoc', 'createNewNoteBook']) {
    const start = indexHtml.indexOf(`async function ${fnName}(`);
    assert.ok(start > 0, `missing ${fnName}`);
    const body = indexHtml.slice(start, start + 900);
    assert.ok(body.includes('await showInputModal('), `${fnName} must use await showInputModal(...)`);
  }

  // Verify FileManagerClient.renameFile sends official { srcPath, newPath, newName }
  const fm = new FileManagerClient();
  const calls = [];
  const mockConn = {
    status: 'connected',
    connectMode: 'WLAN',
    deviceInfo: { innerRoot: '/storage/emulated/0' },
    probeEndpoint: async (endpoint, method, body) => {
      calls.push({ endpoint, method, body });
      if (body.newName === 'exists.txt') {
        return { data: { code: '0014', data: false, msg: 'exists' } };
      }
      if (body.newName === 'fallback.txt') {
        return { data: { code: '0015', data: false, msg: 'missing' } };
      }
      return { data: { code: '0000', data: true } };
    },
  };
  await fm.renameFile(mockConn, '/storage/emulated/0/Download/a.txt', 'b.txt');
  assert.strictEqual(calls[0].endpoint, '/pc_file_manager/file_rename');
  assert.deepStrictEqual(calls[0].body, {
    srcPath: '/storage/emulated/0/Download/a.txt',
    newPath: '/storage/emulated/0/Download/b.txt',
    newName: 'b.txt',
  });

  // Rejects 0014 without invoking ADB mv fallback
  let adbRenamed = false;
  const mockAdb = {
    renamePath: async (_ser, oldP, newP) => {
      adbRenamed = true;
      return { ok: true, oldPath: oldP, newPath: newP };
    },
    scanMediaPath: async () => {},
  };
  await assert.rejects(
    () => fm.renameFile(mockConn, '/storage/emulated/0/Download/a.txt', 'exists.txt', { adbManager: mockAdb, adbSerial: 'SER1' }),
    /已存在/
  );
  assert.strictEqual(adbRenamed, false, '0014 conflict must not fall back to ADB mv');

  // Falls back to ADB renamePath on non-0014 failure when ADB is bound
  const fbRes = await fm.renameFile(mockConn, '/storage/emulated/0/Download/a.txt', 'fallback.txt', { adbManager: mockAdb, adbSerial: 'SER1' });
  assert.strictEqual(adbRenamed, true, 'non-0014 failure should fall back to ADB renamePath');
  assert.strictEqual(fbRes.newPath, '/storage/emulated/0/Download/fallback.txt');

  // Rejects leading dot filename
  await assert.rejects(
    () => fm.renameFile(mockConn, '/storage/emulated/0/Download/a.txt', '.hidden'),
    /不能以/
  );

  // Verify webdav-drive cloud MOVE uses official payload
  const webdavSrc = fs.readFileSync(path.join(rootDir, 'src', 'webdav-drive.js'), 'utf8');
  assert.ok(
    webdavSrc.includes('{ srcPath: remotePath, newPath: dstRemotePath, newName: dstBaseName }'),
    'webdav-drive.js cloud MOVE must send { srcPath, newPath, newName }'
  );
}

async function testFullAlbumPaginationAndCloudAlbum() {
  const { PassThrough } = require('stream');
  const { VivoAlbumManager, assertAllowedAlbumDomain } = require('../src/vivo-album');
  const rootDir = path.join(__dirname, '..');
  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');

  // 1. UI hooks for full album loading & cloud source
  assert.ok(indexHtml.includes('value="__cloud__"'), 'albumSlotSelect must include __cloud__ option');
  assert.ok(indexHtml.includes("fetchAll: true"), 'loadAlbumMedia must request fetchAll: true');
  assert.ok(indexHtml.includes("api('/api/album/cloud/list', 'GET')"), 'loadAlbumMedia must fetch /api/album/cloud/list for cloud slot');

  // 2. FileManager.listFiles with fetchAll paginates beyond 4 pages and stops on repeated page
  const fm = new FileManagerClient();
  const pagedPages = [];
  const pagedConn = {
    status: 'connected',
    connectMode: 'WLAN',
    deviceInfo: { innerRoot: '/storage/emulated/0' },
    probeEndpoint: async (_ep, _m, body) => {
      pagedPages.push(body.pageIndex);
      const totalPages = 6;
      const count = body.pageIndex < totalPages ? body.pageNumber : 12;
      const list = Array.from({ length: count }, (_, i) => ({
        fileName: `img_${body.pageIndex}_${i}.jpg`,
        savePath: `/storage/emulated/0/DCIM/Camera/img_${body.pageIndex}_${i}.jpg`,
        fileSize: 1000,
        date: 1700000000000 + body.pageIndex * 1000 + i,
      }));
      return { data: { code: '0000', data: { fileList: list, totalCount: totalPages * body.pageNumber + 12 } } };
    },
  };
  const allRes = await fm.listFiles(pagedConn, { type: 'REQUEST_POSTS_IMAGELIST', pageIndex: 0, pageNumber: 50, fetchAll: true });
  assert.strictEqual(pagedPages.length, 7, 'fetchAll must paginate past the old 4-page cap');
  assert.strictEqual(allRes.items.length, 6 * 50 + 12);

  // Stop early if device ignores pageIndex and repeats items
  const dupPages = [];
  const dupConn = {
    status: 'connected',
    connectMode: 'WLAN',
    deviceInfo: { innerRoot: '/storage/emulated/0' },
    probeEndpoint: async (_ep, _m, body) => {
      dupPages.push(body.pageIndex);
      const list = Array.from({ length: 50 }, (_, i) => ({
        fileName: `dup_${i}.jpg`,
        savePath: `/storage/emulated/0/DCIM/Camera/dup_${i}.jpg`,
        fileSize: 500,
        date: 1700000000000 + i,
      }));
      return { data: { code: '0000', data: { fileList: list, totalCount: 999 } } };
    },
  };
  const dupRes = await fm.listFiles(dupConn, { type: 'REQUEST_POSTS_IMAGELIST', pageIndex: 0, pageNumber: 50, fetchAll: true });
  assert.strictEqual(dupPages.length, 2, 'must stop immediately when next page yields zero new items');
  assert.strictEqual(dupRes.items.length, 50);

  // 2b. Live vivo 10380 bug: isGroup header rows + totalCount === currentPageCount must NOT stop at page 0
  const groupConn = {
    status: 'connected',
    connectMode: 'WLAN',
    deviceInfo: { innerRoot: '/storage/emulated/0' },
    probeEndpoint: async (_ep, _m, body) => {
      const count = body.pageIndex < 2 ? body.pageNumber : 15;
      const rows = [
        { groupCount: count, groupName: '12月26日', isGroup: true, date: -1, fileName: '', savePath: '' },
        ...Array.from({ length: count }, (_, i) => ({
          fileName: `p${body.pageIndex}_${i}.jpg`,
          savePath: `/storage/emulated/0/DCIM/Camera/p${body.pageIndex}_${i}.jpg`,
          fileSize: 100,
          date: 1700000000000 + body.pageIndex * 100 + i,
        })),
      ];
      return { data: { dataList: rows, totalCount: count } };
    },
  };
  const mockFsAdb = {
    scanAlbumFilesystemDirs: async () => [
      { fileName: 'p0_0.jpg', savePath: '/sdcard/dcim/camera/p0_0.jpg', fileSize: 100, date: 1700000000000, mediaType: 'image', source: 'adb-fs' },
      { fileName: 'unindexed.png', savePath: '/storage/emulated/0/Pictures/SubDir/unindexed.png', fileSize: 222, date: 1700000099999, mediaType: 'image', source: 'adb-fs' },
    ],
  };
  const groupRes = await fm.listFiles(groupConn, {
    type: 'REQUEST_POSTS_IMAGELIST',
    pageIndex: 0,
    pageNumber: 50,
    fetchAll: true,
    adbManager: mockFsAdb,
    adbSerial: 'SER_FS',
  });
  assert.strictEqual(groupRes.items.length, 50 + 50 + 15 + 1, 'must strip isGroup headers, paginate past totalCount===perPage, merge unindexed fs items, and dedup /sdcard vs /storage/emulated/0');
  assert.ok(!groupRes.items.some((x) => x.isGroup), 'isGroup rows must be excluded');
  assert.ok(groupRes.items.some((x) => x.fileName === 'unindexed.png'), 'unindexed DCIM/Pictures files must be merged');
  for (const needle of [
    'id="albumFolderPathBadge"',
    'function getAlbumItemDirPath(',
    'function getAlbumFolderKey(',
    'function openCurrentAlbumPathInFm(',
    'userSelectedCloud',
    'function switchToCloudAlbum(',
    'id="tbPinBtn"',
    'id="mainWindowAlwaysOnTopCheck"',
    'function toggleMainWindowAlwaysOnTop(',
    'async function setMainWindowAlwaysOnTop(',
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing album/pin hook: ${needle}`);
  }
  const mainJsSrc = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  const preloadJsSrc = fs.readFileSync(path.join(rootDir, 'electron', 'main-preload.js'), 'utf8');
  assert.ok(mainJsSrc.includes('function applyMainWindowAlwaysOnTop(') && mainJsSrc.includes("'win-set-always-on-top'") && mainJsSrc.includes("'win-get-always-on-top'"), 'main.js must wire main window always-on-top IPC');
  assert.ok(preloadJsSrc.includes("ipcRenderer.invoke('win-set-always-on-top'") && preloadJsSrc.includes("ipcRenderer.invoke('win-get-always-on-top'"), 'main-preload.js must expose always-on-top bridge');

  // 3. AdbManager.listCategoryFiles supports limit > 800
  const adb = new AdbManager();
  let seenCmd = '';
  let seenBuf = 0;
  adb.runAdb = async (args, _t, maxBuf) => {
    seenCmd = args[args.length - 1];
    seenBuf = maxBuf;
    return {
      stdout: 'Row: 0 _id=1, _display_name=a.jpg, bucket_display_name=vivo互传, _data=/storage/emulated/0/Pictures/vivo互传/a.jpg, _size=123, date_modified=1700000000, width=100, height=100, mime_type=image/jpeg\n',
      stderr: '',
    };
  };
  const adbItems = await adb.listCategoryFiles('SER1', 'REQUEST_POSTS_IMAGELIST', '/storage/emulated/0', 20000);
  assert.strictEqual(adbItems.length, 1);
  assert.strictEqual(adbItems[0].bucketName, 'vivo互传');
  assert.ok(seenCmd.includes('head -n 20020'), `expected expanded limit in command, got: ${seenCmd}`);
  assert.ok(seenBuf >= 16 * 1024 * 1024, `expected larger maxBuffer, got: ${seenBuf}`);

  // 4. SSRF domain allowlist check
  assert.strictEqual(assertAllowedAlbumDomain('https://album-cdn.vivo.com.cn/foo'), 'https://album-cdn.vivo.com.cn');
  assert.throws(() => assertAllowedAlbumDomain('https://evil.example.com'), /白名单/);

  // 5. VivoAlbumManager + HTTP routes end-to-end with mocked requestFn
  let stsCalls = 0;
  const deletedBodies = [];
  const fakeAccountMgr = {
    getRawAccount: () => ({ openId: 'oid-test', token: 'tok-test' }),
    getPublicAccount: () => ({ loggedIn: true, openId: 'oid-test', nickName: 'Tester' }),
    refreshProfile: async () => ({ updated: false }),
  };
  const albumMgr = new VivoAlbumManager({
    accountManager: fakeAccountMgr,
    requestFn: async (opts) => {
      if (opts.stream) {
        const s = new PassThrough();
        s.statusCode = 200;
        s.headers = { 'content-type': 'image/jpeg' };
        process.nextTick(() => {
          s.end(opts.url.includes('/thumb/') ? Buffer.from('THUMB_BYTES') : Buffer.from('ORIG_BYTES'));
        });
        return s;
      }
      if (opts.url.endsWith('/folder/folderList.do')) {
        return { statusCode: 200, json: { code: 0, data: { folderList: [{ folderId: 'f1', folderName: '旧手机相册', count: 2 }] } } };
      }
      if (opts.url.endsWith('/storage/storageDetailNew.do')) {
        return { statusCode: 200, json: { code: 0, data: { usedSize: 999, totalSize: 5000, available: 4001, usedDetails: [{ key: '01', usedSize: 456 }] } } };
      }
      if (opts.url.endsWith('/meta/getStsToken.do')) {
        stsCalls += 1;
        return { statusCode: 200, json: { code: 0, data: { stsToken: `sts-${stsCalls}`, stsRemaining: 1800000 } } };
      }
      if (opts.url.endsWith('/meta/list.do')) {
        if (!opts.body.preMetaId) {
          return {
            statusCode: 200,
            json: {
              code: 0,
              data: {
                count: 2,
                hasMore: true,
                preMetaId: 'm1',
                preCreateTime: 1700000001000,
                fileList: [{ metaId: 'm1', fileName: 'old1.jpg', mediaType: 1, folderId: 'f1', size: 100, width: 10, height: 10, createTime: 1700000001000, version: 3, domain: 'https://cdn.vivo.com.cn' }],
              },
            },
          };
        }
        return {
          statusCode: 200,
          json: {
            code: 0,
            data: {
              count: 2,
              hasMore: false,
              fileList: [{ metaId: 'm2', fileName: 'clip.mp4', mediaType: 3, folderId: 'f1', size: 500, duration: 4000, createTime: 1700000002000, version: 4, domain: 'https://cdn.vivo.com.cn' }],
            },
          },
        };
      }
      if (opts.url.endsWith('/meta/removeMetas.do')) {
        deletedBodies.push(opts.body);
        return { statusCode: 200, json: { code: 0, data: { taskId: 't1' } } };
      }
      throw new Error(`Unexpected URL: ${opts.url}`);
    },
  });

  const app = createAppServer({ callbackPort: 0, accountManager: fakeAccountMgr, albumManager: albumMgr });
  const port = await listenWithRetry(app.server, 0);
  const reqRaw = (reqPath, method = 'GET', bodyObj = null) =>
    new Promise((resolve, reject) => {
      const data = bodyObj ? JSON.stringify(bodyObj) : null;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: reqPath,
          method,
          headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
        }
      );
      req.on('error', reject);
      if (data) req.end(data);
      else req.end();
    });

  try {
    const listRes = await reqRaw('/api/album/cloud/list');
    assert.strictEqual(listRes.statusCode, 200);
    const listJson = JSON.parse(listRes.buf.toString('utf8'));
    assert.strictEqual(listJson.loggedIn, true);
    assert.strictEqual(listJson.items.length, 2);
    assert.strictEqual(listJson.items[0].bucketName, '旧手机相册');
    assert.strictEqual(listJson.items[1].mediaType, 'video');
    assert.strictEqual(listJson.storage.albumUsedSize, 456);

    const thumbRes = await reqRaw('/api/album/cloud/thumb?metaId=m1&w=320');
    assert.strictEqual(thumbRes.statusCode, 200);
    assert.strictEqual(thumbRes.buf.toString('utf8'), 'THUMB_BYTES');

    const fileRes = await reqRaw('/api/album/cloud/file?metaId=m1&inline=1');
    assert.strictEqual(fileRes.statusCode, 200);
    assert.strictEqual(fileRes.buf.toString('utf8'), 'ORIG_BYTES');
    assert.strictEqual(stsCalls, 1, 'STS token must be cached across thumb and file requests');

    const delRes = await reqRaw('/api/album/cloud/delete', 'POST', { items: [{ metaId: 'm1', version: 3 }] });
    assert.strictEqual(delRes.statusCode, 200);
    assert.deepStrictEqual(deletedBodies[0], { metaIds: [{ metaId: 'm1', version: 3 }], forever: 0 });
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
}

async function testPeriodicRerenderPreservesTouchGlowNodes() {
  const vm = require('vm');
  const indexHtml = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'index.html'), 'utf8');

  // Verify source wiring across periodically-refreshed Touch Glow containers
  assert.ok(indexHtml.includes('function setHtmlIfChanged(el, html)'), 'setHtmlIfChanged helper must exist');
  assert.ok(indexHtml.includes('function renderDeviceInfoGrid(cells)'), 'renderDeviceInfoGrid helper must exist');
  assert.ok(indexHtml.includes('function renderConnectionSteps(steps)'), 'renderConnectionSteps helper must exist');
  assert.ok(indexHtml.includes('data-clip-slot='), 'clipboard rows must be keyed by data-clip-slot');
  assert.ok(indexHtml.includes('if (heroSeg) setHtmlIfChanged(heroSeg, segHtml);'), 'heroSlotSeg must use setHtmlIfChanged');
  assert.ok(indexHtml.includes('if (fmSeg) setHtmlIfChanged(fmSeg, segHtml);'), 'fmSlotSeg must use setHtmlIfChanged');

  const esFn = indexHtml.slice(indexHtml.indexOf('function renderEsDevices('), indexHtml.indexOf('function dismissServiceWarnBanner('));
  assert.ok(esFn.includes('setHtmlIfChanged(box,'), 'renderEsDevices must use setHtmlIfChanged(box, ...)');
  const lanFn = indexHtml.slice(indexHtml.indexOf('function renderLanDevices('), indexHtml.indexOf('let hbLines ='));
  assert.ok(lanFn.includes('setHtmlIfChanged(box,'), 'renderLanDevices must use setHtmlIfChanged(box, ...)');
  const relayFn = indexHtml.slice(indexHtml.indexOf('function renderRelayDeviceSwitches('), indexHtml.indexOf('async function relayCallAction('));
  assert.ok(relayFn.includes('setHtmlIfChanged(box,'), 'renderRelayDeviceSwitches must use setHtmlIfChanged(box, ...)');

  const extractFn = (name) => {
    const start = indexHtml.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `Could not find function ${name}`);
    const open = indexHtml.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < indexHtml.length; i += 1) {
      const ch = indexHtml[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) return indexHtml.slice(start, i + 1);
      }
    }
    throw new Error(`Unclosed function ${name}`);
  };

  function makeMockEl(tag = 'div', cls = '', attrs = {}) {
    const classSet = new Set(String(cls || '').split(/\s+/).filter(Boolean));
    const attrMap = { ...attrs };
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      children,
      __innerHtmlWrites: 0,
      textContent: '',
      checked: false,
      disabled: false,
      get className() {
        return Array.from(classSet).join(' ');
      },
      set className(val) {
        classSet.clear();
        for (const c of String(val || '').split(/\s+/).filter(Boolean)) classSet.add(c);
      },
      classList: {
        contains: (c) => classSet.has(c),
        add: (c) => classSet.add(c),
        remove: (c) => classSet.delete(c),
        toggle: (c, force) => (force === undefined ? (classSet.has(c) ? (classSet.delete(c), false) : (classSet.add(c), true)) : (force ? classSet.add(c) : classSet.delete(c), Boolean(force))),
      },
      getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrMap, k) ? attrMap[k] : null),
      setAttribute: (k, v) => { attrMap[k] = String(v); },
      _subMap: {},
      querySelector(sel) {
        return this._subMap[sel] || null;
      },
      _html: '',
      get innerHTML() {
        return this._html;
      },
      set innerHTML(val) {
        this.__innerHtmlWrites += 1;
        this._html = String(val == null ? '' : val);
        if (this._onInnerHtml) this._onInnerHtml(this._html, children);
      },
    };
    return el;
  }

  const infoGridEl = makeMockEl('div', 'info-grid');
  infoGridEl._onInnerHtml = (html, kids) => {
    kids.length = 0;
    const re = /<div class="info-cell">[\s\S]*?<div class="info-k">([\s\S]*?)<\/div>[\s\S]*?<div class="info-v">([\s\S]*?)<\/div>[\s\S]*?<\/div>/g;
    let m;
    while ((m = re.exec(html))) {
      const cell = makeMockEl('div', 'info-cell');
      const kEl = makeMockEl('div', 'info-k');
      kEl.textContent = m[1];
      const vEl = makeMockEl('div', 'info-v');
      vEl.textContent = m[2];
      cell._subMap = { '.info-k': kEl, '.info-v': vEl };
      kids.push(cell);
    }
  };

  const stepsBoxEl = makeMockEl('div', 'steps');
  stepsBoxEl._onInnerHtml = (html, kids) => {
    kids.length = 0;
    const re = /<div class="step ([^"]*)">[\s\S]*?<div class="step-title">([\s\S]*?)<\/div>[\s\S]*?<div class="step-detail">([\s\S]*?)<\/div>[\s\S]*?<\/div>/g;
    let m;
    while ((m = re.exec(html))) {
      const step = makeMockEl('div', `step ${m[1]}`);
      const tEl = makeMockEl('div', 'step-title');
      tEl.textContent = m[2];
      const dEl = makeMockEl('div', 'step-detail');
      dEl.textContent = m[3];
      step._subMap = { '.step-title': tEl, '.step-detail': dEl };
      kids.push(step);
    }
  };

  const clipBoxEl = makeMockEl('div');
  clipBoxEl._onInnerHtml = (html, kids) => {
    kids.length = 0;
    const re = /<div class="switch-row" data-clip-slot="([^"]*)">([\s\S]*?)<\/div>\s*(?=<div class="switch-row"|$)/g;
    let m;
    while ((m = re.exec(html))) {
      const body = m[2];
      const row = makeMockEl('div', 'switch-row', { 'data-clip-slot': m[1] });
      const chk = makeMockEl('input');
      chk.checked = /<input type="checkbox"\s+checked/.test(body);
      const tEl = makeMockEl('span', 'clip-slot-title');
      const tm = body.match(/<span class="clip-slot-title">([\s\S]*?)<\/span>/);
      tEl.textContent = tm ? tm[1] : '';
      const sEl = makeMockEl('div', 'sw-sub');
      const sm = body.match(/<div class="sw-sub">([\s\S]*?)<\/div>/);
      sEl.textContent = sm ? sm[1] : '';
      const btn = makeMockEl('button', 'sm');
      btn.disabled = /<button class="sm"[^>]*disabled/.test(body);
      row._subMap = {
        'input[type="checkbox"]': chk,
        '.clip-slot-title': tEl,
        '.sw-sub': sEl,
        'button.sm': btn,
      };
      kids.push(row);
    }
  };

  const featureRowsEl = makeMockEl('div');
  featureRowsEl._onInnerHtml = (html, kids) => {
    kids.length = 0;
    const re = /<div class="feature-row" data-drop-slot="([^"]*)">/g;
    let m;
    while ((m = re.exec(html))) {
      kids.push(makeMockEl('div', 'feature-row', { 'data-drop-slot': m[1] }));
    }
  };

  const els = {
    deviceInfoGrid: infoGridEl,
    stepsBox: stepsBoxEl,
    clipboardDeviceRows: clipBoxEl,
    featureDeviceRows: featureRowsEl,
    btnPushClipboardAll: makeMockEl('button'),
    mirrorEngineSelect: { value: 'web' },
    adbTargetSlotSelect: null,
    phoneAdbStatusTag: null,
    padAdbStatusTag: null,
    btnDualMirror: null,
    btnComboMirrorExt: null,
    btnComboPadMirrorPhoneExt: null,
    btnStopAllFeatures: null,
    featureStateHint: null,
  };

  const sandbox = {
    console,
    state: {
      connections: { activeSlot: 'phone' },
      features: {
        clipboard: { slots: { phone: { enabled: true, syncCount: 1 }, pad: { enabled: false, syncCount: 0 } } },
        screenMirror: { slots: {} },
        extScreen: { slots: {} },
        keyMouse: { slots: {} },
        pcMode: { slots: {} },
      },
    },
    document: { getElementById: (id) => els[id] || null },
    escapeHtml: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    slotName: (s) => (s === 'pad' ? '平板' : '手机'),
    isPadSlot: (s) => s === 'pad',
    isAdbOnlyConn: () => false,
    isDemoMode: () => false,
    maskDeviceName: (n) => n,
    findAdbForSlot: () => null,
    adbTransportLabel: () => '无线',
    getVisibleDeviceSlots: () => [
      { slot: 'phone', status: 'connected', deviceInfo: { mobileDeviceName: 'vivo X300' } },
      { slot: 'pad', status: 'connected', deviceInfo: { mobileDeviceName: 'iQOO Pad5' } },
    ],
    fillWirelessAdbInputsForSlot: () => {},
    updateWirelessAdbActionButtons: () => {},
    renderEsDevices: () => {},
    updateAdbTransportControls: () => {},
    renderKeyMousePositionBar: () => {},
  };

  vm.createContext(sandbox);
  vm.runInContext(
    [
      extractFn('setHtmlIfChanged'),
      extractFn('renderDeviceInfoGrid'),
      extractFn('renderConnectionSteps'),
      extractFn('renderClipboardSection'),
      extractFn('renderFeatureButtons'),
    ].join('\n'),
    sandbox
  );

  // 1. deviceInfoGrid reuses .info-cell nodes across unchanged & changed renders
  sandbox.renderDeviceInfoGrid([
    ['设备名称', 'vivo X300'],
    ['可用 / 总存储', '100 GB / 512 GB'],
  ]);
  const cell0 = infoGridEl.children[0];
  const cell1 = infoGridEl.children[1];
  const infoWritesAfterFirst = infoGridEl.__innerHtmlWrites;
  sandbox.renderDeviceInfoGrid([
    ['设备名称', 'vivo X300'],
    ['可用 / 总存储', '100 GB / 512 GB'],
  ]);
  sandbox.renderDeviceInfoGrid([
    ['设备名称', 'vivo X300'],
    ['可用 / 总存储', '99 GB / 512 GB'],
  ]);
  assert.strictEqual(infoGridEl.__innerHtmlWrites, infoWritesAfterFirst, 'deviceInfoGrid must not rewrite innerHTML on updates');
  assert.strictEqual(infoGridEl.children[0], cell0, 'first .info-cell node identity must be preserved');
  assert.strictEqual(infoGridEl.children[1], cell1, 'second .info-cell node identity must be preserved');
  assert.strictEqual(cell1.querySelector('.info-v').textContent, '99 GB / 512 GB', 'storage value must update in place');

  // 2. stepsBox reuses .step nodes across heartbeat updates
  sandbox.renderConnectionSteps([{ label: '心跳', status: 'ok', detail: '已发送 #1' }]);
  const step0 = stepsBoxEl.children[0];
  const stepWritesAfterFirst = stepsBoxEl.__innerHtmlWrites;
  sandbox.renderConnectionSteps([{ label: '心跳', status: 'ok', detail: '已发送 #2' }]);
  assert.strictEqual(stepsBoxEl.__innerHtmlWrites, stepWritesAfterFirst, 'stepsBox must not rewrite innerHTML on heartbeat update');
  assert.strictEqual(stepsBoxEl.children[0], step0, '.step node identity must be preserved');
  assert.strictEqual(step0.querySelector('.step-detail').textContent, '已发送 #2', 'heartbeat detail must update in place');

  // 3. clipboardDeviceRows reuses .switch-row nodes across unchanged & changed renders
  const devEntries = sandbox.getVisibleDeviceSlots();
  sandbox.renderClipboardSection(devEntries);
  const clip0 = clipBoxEl.children[0];
  const clip1 = clipBoxEl.children[1];
  const clipWritesAfterFirst = clipBoxEl.__innerHtmlWrites;
  sandbox.state.features.clipboard.slots.phone.syncCount = 5;
  sandbox.state.features.clipboard.slots.pad.enabled = true;
  sandbox.renderClipboardSection(devEntries);
  assert.strictEqual(clipBoxEl.__innerHtmlWrites, clipWritesAfterFirst, 'clipboardDeviceRows must not rewrite innerHTML on state updates');
  assert.strictEqual(clipBoxEl.children[0], clip0, 'phone .switch-row node identity must be preserved');
  assert.strictEqual(clipBoxEl.children[1], clip1, 'pad .switch-row node identity must be preserved');
  assert.strictEqual(clip0.querySelector('.sw-sub').textContent, '已开启 (同步) · 同步 5 次');
  assert.strictEqual(clip1.querySelector('input[type="checkbox"]').checked, true);

  // 4. featureDeviceRows reuses .feature-row nodes and performs zero writes on unchanged state
  sandbox.renderFeatureButtons();
  assert.strictEqual(featureRowsEl.children.length, 2);
  const fRow0 = featureRowsEl.children[0];
  const fRow1 = featureRowsEl.children[1];
  const fWritesAfterFirst = featureRowsEl.__innerHtmlWrites;
  const r0WritesAfterFirst = fRow0.__innerHtmlWrites;
  const r1WritesAfterFirst = fRow1.__innerHtmlWrites;
  sandbox.renderFeatureButtons();
  assert.strictEqual(featureRowsEl.__innerHtmlWrites, fWritesAfterFirst, 'featureDeviceRows container must not rewrite innerHTML');
  assert.strictEqual(featureRowsEl.children[0], fRow0, 'phone .feature-row identity must be preserved');
  assert.strictEqual(featureRowsEl.children[1], fRow1, 'pad .feature-row identity must be preserved');
  assert.strictEqual(fRow0.__innerHtmlWrites, r0WritesAfterFirst, 'unchanged phone .feature-row must perform zero innerHTML writes');
  assert.strictEqual(fRow1.__innerHtmlWrites, r1WritesAfterFirst, 'unchanged pad .feature-row must perform zero innerHTML writes');
}

async function testCameraPreviewWindowAndAutoPreviewPref() {
  const rootDir = path.join(__dirname, '..');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-cam-preview-test-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');
  let openedCount = 0;

  const appNative = createAppServer({
    callbackPort: 0,
    appPrefsPath: prefsPath,
    onOpenCameraPreviewWindow: () => {
      openedCount += 1;
    },
  });
  const portNative = await listenWithRetry(appNative.server, 0);

  const req = (port, reqPath, method = 'GET', bodyObj = null) =>
    new Promise((resolve, reject) => {
      const data = bodyObj !== null ? JSON.stringify(bodyObj) : null;
      const r = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: reqPath,
          method,
          headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
        }
      );
      r.on('error', reject);
      if (data) r.end(data);
      else r.end();
    });

  let appFallback = null;
  try {
    // 1. cameraAutoPreviewOnStart defaults to true and persists false/true
    const p0 = await req(portNative, '/api/app/prefs');
    assert.strictEqual(p0.statusCode, 200);
    assert.strictEqual(JSON.parse(p0.text).prefs.cameraAutoPreviewOnStart, true);

    const pOff = await req(portNative, '/api/app/prefs', 'POST', { cameraAutoPreviewOnStart: false });
    assert.strictEqual(pOff.statusCode, 200);
    assert.strictEqual(JSON.parse(pOff.text).prefs.cameraAutoPreviewOnStart, false);
    assert.strictEqual(JSON.parse(fs.readFileSync(prefsPath, 'utf8')).cameraAutoPreviewOnStart, false);

    const pOn = await req(portNative, '/api/app/prefs', 'POST', { cameraAutoPreviewOnStart: true });
    assert.strictEqual(pOn.statusCode, 200);
    assert.strictEqual(JSON.parse(pOn.text).prefs.cameraAutoPreviewOnStart, true);

    // 2. GET /camera-preview.html serves standalone preview page with required hooks
    const htmlRes = await req(portNative, '/camera-preview.html');
    assert.strictEqual(htmlRes.statusCode, 200);
    assert.ok(String(htmlRes.headers['content-type'] || '').includes('text/html'));
    for (const needle of [
      'id="cameraPreviewVideo"',
      'id="camUsersList"',
      'id="camSpecSummary"',
      'id="camRunBadge"',
      'id="btnCamWinPin"',
      'id="btnCamWinPreview"',
      '/api/events',
    ]) {
      assert.ok(htmlRes.text.includes(needle), `camera-preview.html missing: ${needle}`);
    }

    // 3. POST /api/camera/open-preview-window invokes Electron callback when available
    const openNative = await req(portNative, '/api/camera/open-preview-window', 'POST', {});
    assert.strictEqual(openNative.statusCode, 200);
    assert.deepStrictEqual(JSON.parse(openNative.text), { ok: true, native: true, url: '/camera-preview.html' });
    assert.strictEqual(openedCount, 1);

    // 4. Fallback mode when no Electron callback is wired
    appFallback = createAppServer({ callbackPort: 0 });
    const portFallback = await listenWithRetry(appFallback.server, 0);
    const openFallback = await req(portFallback, '/api/camera/open-preview-window', 'POST', {});
    assert.strictEqual(openFallback.statusCode, 200);
    assert.deepStrictEqual(JSON.parse(openFallback.text), { ok: true, native: false, url: '/camera-preview.html' });

    // 5. Static wiring guards across main.js and index.html
    const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
    assert.ok(mainJs.includes('function openCameraPreviewWindow()'), 'main.js must define openCameraPreviewWindow');
    assert.ok(mainJs.includes('onOpenCameraPreviewWindow: () => openCameraPreviewWindow()'), 'main.js must pass onOpenCameraPreviewWindow');
    assert.ok(mainJs.includes('cameraPreviewWindow.destroy()'), 'main.js must destroy cameraPreviewWindow on cleanup');

    const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
    for (const needle of [
      'id="btnCameraPreviewWindow"',
      'async function openCameraPreviewWindow()',
      'id="cameraAutoPreviewCheck"',
      'async function setCameraAutoPreviewOnStart(',
      'async function startCameraPreview(',
      'getCameraPreviewTargetSpec',
      'buildCameraPreviewConstraints',
      'scheduleCameraPreviewReopen',
      'aspectRatio: { ideal:',
    ]) {
      assert.ok(indexHtml.includes(needle), `index.html missing camera preview hook: ${needle}`);
    }
    for (const needle of [
      'getCameraPreviewTargetSpec',
      'buildCameraPreviewConstraints',
      'scheduleCameraPreviewReopen',
      'aspectRatio: { ideal:',
    ]) {
      assert.ok(htmlRes.text.includes(needle), `camera-preview.html missing orientation hook: ${needle}`);
    }

    // 6. Orientation-aware camera constraint calculation (landscape 0 vs portrait 90)
    const vm = require('vm');
    const extractFn = (src, name) => {
      const start = src.indexOf(`function ${name}(`);
      assert.ok(start >= 0, `Could not find ${name}`);
      const sigEnd = src.indexOf(') {', start);
      const open = sigEnd >= 0 ? sigEnd + 2 : src.indexOf('{', start);
      let depth = 0;
      for (let i = open; i < src.length; i += 1) {
        if (src[i] === '{') depth += 1;
        else if (src[i] === '}') {
          depth -= 1;
          if (depth === 0) return src.slice(start, i + 1);
        }
      }
      throw new Error(`Unclosed ${name}`);
    };
    const camCtx = vm.createContext({});
    vm.runInContext(
      [
        extractFn(htmlRes.text, 'getActiveCameraConfig'),
        extractFn(htmlRes.text, 'getCameraPreviewTargetSpec'),
        extractFn(htmlRes.text, 'buildCameraPreviewConstraints'),
      ].join('\n'),
      camCtx
    );
    const landSpec = camCtx.getCameraPreviewTargetSpec({
      config: { cameraShareMode: 1, normalCameraConfig: { streamInfo: { width: 1280, height: 720 }, frameRate: 30, videoOrientation: 0 } },
    });
    assert.strictEqual(landSpec.width, 1280);
    assert.strictEqual(landSpec.height, 720);
    assert.strictEqual(landSpec.formatSig, '0|1280x720@30');
    const landConstraints = camCtx.buildCameraPreviewConstraints('dev-1', landSpec);
    assert.strictEqual(landConstraints.video.aspectRatio.ideal, 1280 / 720);

    const portSpec = camCtx.getCameraPreviewTargetSpec({
      config: { cameraShareMode: 1, normalCameraConfig: { streamInfo: { width: 1280, height: 720 }, frameRate: 30, videoOrientation: 90 } },
    });
    assert.strictEqual(portSpec.width, 720);
    assert.strictEqual(portSpec.height, 1280);
    assert.strictEqual(portSpec.formatSig, '90|720x1280@30');
    const portConstraints = camCtx.buildCameraPreviewConstraints('dev-1', portSpec);
    assert.strictEqual(portConstraints.video.aspectRatio.ideal, 720 / 1280);
    assert.notStrictEqual(portSpec.formatSig, landSpec.formatSig);

    // 7. CameraShareManager syncs SHARE_CAMERA_CONFIG into pcsuite config.json additively & safely
    const isolatedMgr = new CameraShareManager({ configPath: path.join(tmpDir, 'isolated.json') });
    assert.strictEqual(isolatedMgr.pcsuiteConfigPath, '', 'temp configPath must isolate tests from real pcsuite config.json');
    const prodLikeMgr = new CameraShareManager({ configPath: path.join(rootDir, 'fake-userData', 'camera-config.json') });
    assert.strictEqual(
      prodLikeMgr.pcsuiteConfigPath,
      CameraShareManager.defaultPcsuiteConfigPath(),
      'non-temp custom configPath must still default to syncing pcsuite config.json'
    );
    assert.ok(mainJs.includes("pcsuiteConfigPath: path.join(app.getPath('appData'), 'pcsuite', 'config.json')"), 'main.js must pass pcsuiteConfigPath in cameraShareOptions');

    const fakePcsuiteCfgPath = path.join(tmpDir, 'pcsuite', 'config.json');
    fs.mkdirSync(path.dirname(fakePcsuiteCfgPath), { recursive: true });
    fs.writeFileSync(
      fakePcsuiteCfgPath,
      JSON.stringify({
        deviceId: 'keep-me',
        receiveFilesPath: 'D:\\Recv',
        SHARE_CAMERA_CONFIG: {
          version: 1,
          normalCameraConfig: {
            videoOrientation: 90,
            hdrType: 2,
            streamInfo: { width: 1920, height: 1080 },
          },
        },
      }),
      'utf8'
    );
    const syncMgr = new CameraShareManager({
      configPath: path.join(tmpDir, 'sync-camera-config.json'),
      pcsuiteConfigPath: fakePcsuiteCfgPath,
    });
    syncMgr.updateConfig({ videoOrientation: 0, width: 1280, height: 720, frameRate: 60 });
    const synced1 = JSON.parse(fs.readFileSync(fakePcsuiteCfgPath, 'utf8'));
    assert.strictEqual(synced1.deviceId, 'keep-me');
    assert.strictEqual(synced1.receiveFilesPath, 'D:\\Recv');
    assert.strictEqual(synced1.SHARE_CAMERA_CONFIG.version, 1);
    assert.strictEqual(synced1.SHARE_CAMERA_CONFIG.normalCameraConfig.hdrType, 2);
    assert.strictEqual(synced1.SHARE_CAMERA_CONFIG.normalCameraConfig.videoOrientation, 0);
    assert.deepStrictEqual(synced1.SHARE_CAMERA_CONFIG.normalCameraConfig.streamInfo, { width: 1280, height: 720 });
    assert.strictEqual(synced1.SHARE_CAMERA_CONFIG.normalCameraConfig.frameRate, 60);

    syncMgr.updateConfig({ videoOrientation: 90 });
    const synced2 = JSON.parse(fs.readFileSync(fakePcsuiteCfgPath, 'utf8'));
    assert.strictEqual(synced2.SHARE_CAMERA_CONFIG.normalCameraConfig.videoOrientation, 90);

    // Missing pcsuite config.json should be created cleanly
    const missingPcsuiteCfgPath = path.join(tmpDir, 'pcsuite-missing', 'config.json');
    const missingMgr = new CameraShareManager({
      configPath: path.join(tmpDir, 'missing-cam.json'),
      pcsuiteConfigPath: missingPcsuiteCfgPath,
    });
    missingMgr.updateConfig({ videoOrientation: 0, width: 1920, height: 1080 });
    const createdDoc = JSON.parse(fs.readFileSync(missingPcsuiteCfgPath, 'utf8'));
    assert.strictEqual(createdDoc.SHARE_CAMERA_CONFIG.normalCameraConfig.videoOrientation, 0);

    // Corrupted pcsuite config.json must NOT be overwritten
    const corruptPcsuiteCfgPath = path.join(tmpDir, 'pcsuite-corrupt', 'config.json');
    fs.mkdirSync(path.dirname(corruptPcsuiteCfgPath), { recursive: true });
    fs.writeFileSync(corruptPcsuiteCfgPath, '{bad json', 'utf8');
    const corruptMgr = new CameraShareManager({
      configPath: path.join(tmpDir, 'corrupt-cam.json'),
      pcsuiteConfigPath: corruptPcsuiteCfgPath,
    });
    corruptMgr.updateConfig({ videoOrientation: 0 });
    assert.strictEqual(fs.readFileSync(corruptPcsuiteCfgPath, 'utf8'), '{bad json');

    // 8. Preview aspect ratio controls & pure layout math
    for (const needle of [
      'id="camAspectSeg"',
      'id="camAspectFitSeg"',
      'id="camAspectScaleRange"',
      'function setCameraPreviewAspect(',
      'function computeCameraPreviewBoxLayout(',
    ]) {
      assert.ok(indexHtml.includes(needle), `index.html missing aspect ratio hook: ${needle}`);
    }
    for (const needle of [
      'id="btnCamWinAspect"',
      'id="camAspectPopover"',
      'function setCameraPreviewAspect(',
      'function computeCameraPreviewBoxLayout(',
    ]) {
      assert.ok(htmlRes.text.includes(needle), `camera-preview.html missing aspect ratio hook: ${needle}`);
    }
    const aspectCtx = vm.createContext({});
    vm.runInContext(
      [
        extractFn(htmlRes.text, 'normalizeCameraPreviewAspect'),
        extractFn(htmlRes.text, 'computeCameraPreviewBoxLayout'),
      ].join('\n'),
      aspectCtx
    );
    assert.deepStrictEqual(
      { ...aspectCtx.computeCameraPreviewBoxLayout({ boxW: 800, boxH: 600, aspect: 'auto', fit: 'cover', ratioScale: 100 }) },
      { width: '100%', height: '100%', objectFit: 'contain', transform: '' }
    );
    assert.deepStrictEqual(
      { ...aspectCtx.computeCameraPreviewBoxLayout({ boxW: 800, boxH: 600, aspect: '16:9', fit: 'fill', ratioScale: 120 }) },
      { width: '800px', height: '450px', objectFit: 'fill', transform: 'scaleX(1.20)' }
    );
    assert.deepStrictEqual(
      { ...aspectCtx.computeCameraPreviewBoxLayout({ boxW: 800, boxH: 450, aspect: '4:3', fit: 'cover', ratioScale: 100 }) },
      { width: '600px', height: '450px', objectFit: 'cover', transform: '' }
    );
    assert.deepStrictEqual(
      { ...aspectCtx.computeCameraPreviewBoxLayout({ boxW: 800, boxH: 450, aspect: 'fill-box', fit: 'cover', ratioScale: 100 }) },
      { width: '100%', height: '100%', objectFit: 'cover', transform: '' }
    );
    assert.deepStrictEqual(
      { ...aspectCtx.normalizeCameraPreviewAspect({ aspect: 'bad', fit: 'weird', ratioScale: 999 }) },
      { aspect: 'auto', fit: 'cover', ratioScale: 160 }
    );
  } finally {
    await appNative.callbackServer.stop();
    if (typeof appNative.server.closeAllConnections === 'function') appNative.server.closeAllConnections();
    await new Promise((r) => appNative.server.close(r));
    if (appFallback) {
      await appFallback.callbackServer.stop();
      if (typeof appFallback.server.closeAllConnections === 'function') appFallback.server.closeAllConnections();
      await new Promise((r) => appFallback.server.close(r));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testNotesFindReplaceSortWordCountAndFontSize() {
  const {
    AppPrefsStore,
    DEFAULT_NOTE_FONT_SIZE,
    MIN_NOTE_FONT_SIZE,
    MAX_NOTE_FONT_SIZE,
  } = require('../src/app-prefs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-note-feats-test-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');

  // 1. AppPrefsStore defaults, clamping, validation, persistence & reset
  const store = new AppPrefsStore({ configPath: prefsPath });
  assert.strictEqual(store.get().noteFontSize, DEFAULT_NOTE_FONT_SIZE);
  assert.strictEqual(store.get().noteFontSize, 15);
  assert.strictEqual(store.get().noteSortBy, 'update');
  assert.strictEqual(store.get().noteSortOrder, 'desc');

  store.update({ noteFontSize: 4, noteSortBy: 'create', noteSortOrder: 'asc' });
  assert.strictEqual(store.get().noteFontSize, MIN_NOTE_FONT_SIZE);
  assert.strictEqual(store.get().noteSortBy, 'create');
  assert.strictEqual(store.get().noteSortOrder, 'asc');

  store.update({ noteFontSize: 99, noteSortBy: 'invalid', noteSortOrder: 'random' });
  assert.strictEqual(store.get().noteFontSize, MAX_NOTE_FONT_SIZE);
  assert.strictEqual(store.get().noteSortBy, 'create', 'invalid noteSortBy must keep previous valid value');
  assert.strictEqual(store.get().noteSortOrder, 'asc', 'invalid noteSortOrder must keep previous valid value');

  const reloaded = new AppPrefsStore({ configPath: prefsPath }).get();
  assert.strictEqual(reloaded.noteFontSize, MAX_NOTE_FONT_SIZE);
  assert.strictEqual(reloaded.noteSortBy, 'create');
  assert.strictEqual(reloaded.noteSortOrder, 'asc');

  store.reset();
  assert.strictEqual(store.get().noteFontSize, 15);
  assert.strictEqual(store.get().noteSortBy, 'update');
  assert.strictEqual(store.get().noteSortOrder, 'desc');

  // 2. compareNotesForDisplay across update/create & desc/asc with pinned notes
  const sampleNotes = [
    { guid: 'n-old-upd-new-cre', createTime: 300, updateTime: 100, isPinned: false },
    { guid: 'n-new-upd-old-cre', createTime: 100, updateTime: 300, isPinned: false },
    { guid: 'n-mid', createTime: 200, updateTime: 200, isPinned: false },
    { guid: 'n-pin', createTime: 50, updateTime: 50, isPinned: true, stickTop: 1, stickTopTime: 999 },
    { guid: 'n-pin-2', createTime: 60, updateTime: 60, isPinned: true, stickTop: 1, stickTopTime: 1000 },
  ];
  const sortIds = (opts) => [...sampleNotes].sort((a, b) => compareNotesForDisplay(a, b, opts)).map((n) => n.guid);
  assert.deepStrictEqual(sortIds({ sortBy: 'update', sortOrder: 'desc' }), [
    'n-pin-2', 'n-pin', 'n-new-upd-old-cre', 'n-mid', 'n-old-upd-new-cre',
  ]);
  assert.deepStrictEqual(sortIds({ sortBy: 'update', sortOrder: 'asc' }), [
    'n-pin-2', 'n-pin', 'n-old-upd-new-cre', 'n-mid', 'n-new-upd-old-cre',
  ]);
  assert.deepStrictEqual(sortIds({ sortBy: 'create', sortOrder: 'desc' }), [
    'n-pin-2', 'n-pin', 'n-old-upd-new-cre', 'n-mid', 'n-new-upd-old-cre',
  ]);
  assert.deepStrictEqual(sortIds({ sortBy: 'create', sortOrder: 'asc' }), [
    'n-pin-2', 'n-pin', 'n-new-upd-old-cre', 'n-mid', 'n-old-upd-new-cre',
  ]);

  // 3. HTTP /api/app/prefs end-to-end persistence
  const app = createAppServer({
    callbackPort: 0,
    appPrefsPath: prefsPath,
    savedDevicesPath: path.join(tmpDir, 'saved.json'),
  });
  const port = await listenWithRetry(app.server, 0);
  const reqJson = (method, reqPath, bodyObj = null) => new Promise((resolve, reject) => {
    const body = bodyObj !== null ? JSON.stringify(bodyObj) : null;
    const r = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    r.on('error', reject);
    if (body) r.end(body);
    else r.end();
  });

  try {
    const upd = await reqJson('POST', '/api/app/prefs', { noteFontSize: 20, noteSortBy: 'create', noteSortOrder: 'asc' });
    assert.strictEqual(upd.statusCode, 200);
    assert.strictEqual(upd.data.prefs.noteFontSize, 20);
    assert.strictEqual(upd.data.prefs.noteSortBy, 'create');
    assert.strictEqual(upd.data.prefs.noteSortOrder, 'asc');

    const getRes = await reqJson('GET', '/api/app/prefs');
    assert.strictEqual(getRes.statusCode, 200);
    assert.strictEqual(getRes.data.prefs.noteFontSize, 20);
    assert.strictEqual(getRes.data.prefs.noteSortBy, 'create');
    assert.strictEqual(getRes.data.prefs.noteSortOrder, 'asc');

    const clamped = await reqJson('POST', '/api/app/prefs', { noteFontSize: 100 });
    assert.strictEqual(clamped.data.prefs.noteFontSize, 28);
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 4. public/index.html structure, serialization guards & pure helper behavior
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  for (const needle of [
    '--note-font-size: 15px;',
    'id="noteSortSelect"',
    'id="btnNoteSortOrder"',
    'id="btnNoteFindReplace"',
    'id="noteFindBar"',
    'id="noteFindInput"',
    'id="noteFindCount"',
    'id="btnNoteFindCase"',
    'id="noteReplaceInput"',
    'id="btnNoteReplaceOne"',
    'id="btnNoteReplaceAll"',
    'id="noteStatusBar"',
    'id="noteWordCountTotal"',
    'id="noteWordCountDetail"',
    'id="btnNoteFontSizeHint"',
    'data-settings-open="notes"',
    'data-settings-cat="notes"',
    'id="noteFontSizeRange"',
    'id="noteFontSizePreview"',
    'id="settingsNoteSortBySelect"',
    'id="settingsNoteSortDesc"',
    'id="settingsNoteSortAsc"',
    'mark[data-vnote-find="1"]',
    '[data-vnote-orig-fs]',
    'scaleInlineFontSize: false',
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing required marker: ${needle}`);
  }

  // Pure function extraction via vm
  const vm = require('vm');
  const extractFn = (src, name) => {
    const start = src.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `Could not find ${name}`);
    const sigEnd = src.indexOf(') {', start);
    const open = sigEnd >= 0 ? sigEnd + 2 : src.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') {
        depth -= 1;
        if (depth === 0) return src.slice(start, i + 1);
      }
    }
    throw new Error(`Unclosed ${name}`);
  };
  const ctx = vm.createContext({});
  vm.runInContext(
    [
      extractFn(indexHtml, 'countNoteTextStats'),
      extractFn(indexHtml, 'findLiteralRanges'),
    ].join('\n'),
    ctx
  );

  // Word count checks (CJK + English + whitespace + zero-width chars + empty)
  assert.deepStrictEqual({ ...ctx.countNoteTextStats('') }, { chars: 0, charsWithSpaces: 0 });
  assert.deepStrictEqual({ ...ctx.countNoteTextStats('   \n\t\u200B\uFEFF ') }, { chars: 0, charsWithSpaces: 5 });
  assert.deepStrictEqual({ ...ctx.countNoteTextStats('你好\u200B世界 Hello 123') }, { chars: 12, charsWithSpaces: 14 });

  // Literal find ranges (case-insensitive / sensitive / empty / overlapping / special regex chars)
  const normRanges = (arr) => Array.from(arr, (r) => ({ start: r.start, end: r.end }));
  assert.deepStrictEqual(normRanges(ctx.findLiteralRanges('Hello hello HELLO', 'hello', false)), [
    { start: 0, end: 5 },
    { start: 6, end: 11 },
    { start: 12, end: 17 },
  ]);
  assert.deepStrictEqual(normRanges(ctx.findLiteralRanges('Hello hello HELLO', 'hello', true)), [
    { start: 6, end: 11 },
  ]);
  assert.deepStrictEqual(normRanges(ctx.findLiteralRanges('a.b*c a.b*c', 'a.b*c', true)), [
    { start: 0, end: 5 },
    { start: 6, end: 11 },
  ]);
  assert.deepStrictEqual(normRanges(ctx.findLiteralRanges('aaaa', 'aa', false)), [
    { start: 0, end: 2 },
    { start: 2, end: 4 },
  ]);
  assert.deepStrictEqual(normRanges(ctx.findLiteralRanges('abc', '', false)), []);
}

async function testMirrorScreenPrivacyProtocolAndMenu() {
  const { AppPrefsStore } = require('../src/app-prefs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-mirror-privacy-test-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');

  // 1. AppPrefsStore default, toggle, persistence & reset
  const store = new AppPrefsStore({ configPath: prefsPath });
  assert.strictEqual(store.get().mirrorScreenPrivacy, false);
  store.update({ mirrorScreenPrivacy: true });
  assert.strictEqual(new AppPrefsStore({ configPath: prefsPath }).get().mirrorScreenPrivacy, true);
  store.update({ mirrorScreenPrivacy: false });
  assert.strictEqual(new AppPrefsStore({ configPath: prefsPath }).get().mirrorScreenPrivacy, false);
  store.update({ mirrorScreenPrivacy: true });
  store.reset();
  assert.strictEqual(store.get().mirrorScreenPrivacy, false);

  // 2. ScreenMirrorManager.buildArgs screenPrivacy arg
  const nativeMirror = new ScreenMirrorManager();
  const snap = { ip: '192.168.1.2', mirrorPort: 10381, mode: 'wifi', deviceInfo: { deviceType: 'phone', mobileDeviceName: 'vivo X' } };
  const argsOff = nativeMirror.buildArgs(snap, { slot: 'phone' });
  const argsOn = nativeMirror.buildArgs(snap, { slot: 'phone', screenPrivacy: true });
  assert.ok(argsOff.includes('screenPrivacy:0'), 'default native mirror args must include screenPrivacy:0');
  assert.ok(argsOn.includes('screenPrivacy:1'), 'enabled native mirror args must include screenPrivacy:1');

  // 3. WebMirrorManager 10381 SCREEN_START + PC_MIRROR_CONFIG + reconfigure + subwindow + ADB guard
  const wm = new WebMirrorManager();
  const sentVideo = [];
  const sentCtrl = [];
  const viewerFrames = [];
  const makeFakeWs = (sentArr) => {
    const { EventEmitter } = require('events');
    const em = new EventEmitter();
    em.readyState = 1;
    em.protocol = 'v1.hc.vivo.com.cn';
    em.send = (msg) => sentArr.push(String(msg));
    em.close = () => {
      em.readyState = 3;
      em.emit('close', { code: 1000, reason: 'closed' });
    };
    return em;
  };
  wm._waitForAuthority = async () => true;
  wm._connectDeviceWsWithFallback = async ({ path: wsPath }) => {
    if (wsPath === '/mirror/screen' || wsPath === '/mirror/app_screens') {
      return { ws: makeFakeWs(sentVideo), scheme: 'ws', url: `ws://mock${wsPath}` };
    }
    return { ws: makeFakeWs(sentCtrl), scheme: 'ws', url: 'ws://mock/mirror/control' };
  };
  const fakeConnector = {
    status: 'connected',
    mode: 'wifi',
    getSnapshot: () => ({ ip: '192.168.1.2', mirrorPort: 10381, token: 'tok', deviceInfo: { deviceType: 'phone', mobileDeviceName: 'vivo X', widthPixels: 1260, heightPixels: 2800 } }),
  };

  await wm.start(fakeConnector, { slot: 'phone', quality: 2, fps: 60, screenPrivacy: true });
  assert.ok(sentVideo.length >= 1 && sentVideo[0].startsWith('SCREEN_START:'));
  const startJson = JSON.parse(sentVideo[0].slice('SCREEN_START:'.length));
  assert.strictEqual(startJson.screenPrivacy, true, 'SCREEN_START must encode screenPrivacy as boolean true');
  assert.strictEqual(wm.getStatus().slots.phone.screenPrivacy, true);

  const sess = wm.sessions.get('phone');
  sess.sessionId = 42;
  sess.viewers.add({
    destroyed: false,
    writable: true,
    write: (buf) => viewerFrames.push(buf),
    end: () => {},
  });

  // Toggle off via setScreenPrivacy -> sends exact PC_MIRROR_CONFIG string boolean
  await wm.setScreenPrivacy('phone', false);
  assert.strictEqual(sentCtrl[0], 'PC_MIRROR_CONFIG:{"screenPrivacy":"false","sessionId":42}');
  assert.strictEqual(wm.getStatus().slots.phone.screenPrivacy, false);
  assert.ok(viewerFrames.some((b) => b.toString('utf8').includes('"screenPrivacy":false')));

  // Toggle on via setScreenPrivacy
  await wm.setScreenPrivacy('phone', true);
  assert.strictEqual(sentCtrl[1], 'PC_MIRROR_CONFIG:{"screenPrivacy":"true","sessionId":42}');
  assert.strictEqual(wm.getStatus().slots.phone.screenPrivacy, true);

  // sendControl direct protocol check
  assert.strictEqual(wm.sendControl('phone', { type: 'screen_privacy', enabled: false }), true);
  assert.strictEqual(sentCtrl[2], 'PC_MIRROR_CONFIG:{"screenPrivacy":"false","sessionId":42}');
  assert.strictEqual(wm.sessions.get('phone').screenPrivacy, false);

  // Reconfigure preserves screenPrivacy state on 10381 reconnect
  await wm.setScreenPrivacy('phone', true);
  sentVideo.length = 0;
  await wm.reconfigure('phone', { quality: 3, fps: 60 });
  const reconJson = JSON.parse(sentVideo[0].slice('SCREEN_START:'.length));
  assert.strictEqual(reconJson.screenPrivacy, true, 'reconfigure must preserve screenPrivacy');

  // openSubWindow inherits parent screenPrivacy
  sentVideo.length = 0;
  await wm.openSubWindow('phone', { packageName: 'com.example.app', appName: '示例' });
  const subJson = JSON.parse(sentVideo[0].slice('SCREEN_START:'.length));
  assert.strictEqual(subJson.screenPrivacy, true, '10381 subwindow must inherit parent screenPrivacy');
  wm.stop('all');

  // ADB session rejects setScreenPrivacy with clear Chinese error
  wm.sessions.set('phone', { slot: 'phone', running: true, source: 'adb', screenPrivacy: false, viewers: new Set() });
  await assert.rejects(
    () => wm.setScreenPrivacy('phone', true),
    /ADB 投屏通道.*WebCodecs \(10381\)/
  );
  wm.sessions.delete('phone');

  // 4. HTTP /api/mirror/screen-privacy & /api/app/prefs end-to-end
  const app = createAppServer({
    callbackPort: 0,
    appPrefsPath: prefsPath,
    savedDevicesPath: path.join(tmpDir, 'saved.json'),
  });
  const port = await listenWithRetry(app.server, 0);
  const reqJson = (method, reqPath, bodyObj = null) => new Promise((resolve, reject) => {
    const body = bodyObj !== null ? JSON.stringify(bodyObj) : null;
    const r = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    r.on('error', reject);
    if (body) r.end(body);
    else r.end();
  });

  try {
    const ctrlSent = [];
    app.webMirror.sessions.set('phone', {
      slot: 'phone',
      running: true,
      source: '10381',
      quality: 2,
      targetFps: 60,
      sessionId: 7,
      screenOff: false,
      screenOffMode: '',
      screenPrivacy: false,
      audioOutput: 'phone',
      deviceName: 'vivo X',
      width: 1260,
      height: 2800,
      codec: 'avc1.42e01f',
      controlWs: makeFakeWs(ctrlSent),
      viewers: new Set(),
    });
    const resOn = await reqJson('POST', '/api/mirror/screen-privacy', { slot: 'phone', enabled: true });
    assert.strictEqual(resOn.statusCode, 200);
    assert.strictEqual(resOn.data.ok, true);
    assert.strictEqual(resOn.data.screenPrivacy, true);
    assert.strictEqual(ctrlSent[0], 'PC_MIRROR_CONFIG:{"screenPrivacy":"true","sessionId":7}');
    assert.strictEqual(new AppPrefsStore({ configPath: prefsPath }).get().mirrorScreenPrivacy, true);

    const resOff = await reqJson('POST', '/api/mirror/screen-privacy', { slot: 'phone', enabled: false });
    assert.strictEqual(resOff.statusCode, 200);
    assert.strictEqual(resOff.data.screenPrivacy, false);
    assert.strictEqual(ctrlSent[1], 'PC_MIRROR_CONFIG:{"screenPrivacy":"false","sessionId":7}');
    assert.strictEqual(new AppPrefsStore({ configPath: prefsPath }).get().mirrorScreenPrivacy, false);
    app.webMirror.sessions.delete('phone');
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. public/mirror.html & public/index.html structure guards
  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'mirror.html'), 'utf8');
  const menuStart = mirrorHtml.indexOf('id="moreMenu"');
  const menuEnd = mirrorHtml.indexOf('id="mirrorWinCtls"');
  assert.ok(menuStart > 0 && menuEnd > menuStart, 'moreMenu block must exist in mirror.html');
  const menuHtml = mirrorHtml.slice(menuStart, menuEnd);
  for (const needle of [
    'id="screenPrivacyRow"',
    'id="screenPrivacyCheck"',
    'id="screenPrivacyHint"',
    'onScreenPrivacyChange()',
    '隐藏通知/来电/状态栏',
  ]) {
    assert.ok(menuHtml.includes(needle), `mirror.html #moreMenu missing ${needle}`);
  }
  assert.ok(mirrorHtml.includes('/api/mirror/screen-privacy'));
  assert.ok(mirrorHtml.includes('function syncScreenPrivacyUi()'));

  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('mirrorScreenPrivacy'));
  assert.ok(indexHtml.includes('vivo_mirror_screen_privacy'));
}

async function testVirtualDriveLabelCloudTrafficAndCloudRecorderAudio() {
  const { WebDavDriveManager, sanitizeDriveLabel, buildMountPoints2Key } = require('../src/webdav-drive');
  const { CloudConnectManager } = require('../src/cloud-connect');
  const { VivoRecorderManager, inferRecorderAudioMime, assertAllowedRecorderDomain } = require('../src/vivo-recorder');
  const { VivoAccountManager } = require('../src/vivo-account');
  const proto = require('../src/cloud-proto');

  // 1. Virtual drive label sanitization, MountPoints2 reg write & cleanup on unmount
  assert.strictEqual(sanitizeDriveLabel('vivo X200: Pro/Test*?', 'fallback'), 'vivo X200 Pro Test');
  assert.strictEqual(sanitizeDriveLabel('   /\\:*?   ', 'vivo 手机'), 'vivo 手机');
  assert.strictEqual(
    buildMountPoints2Key(51234, 'phone'),
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\MountPoints2\\##127.0.0.1@51234#DavWWWRoot#phone'
  );

  const labelExecs = [];
  const labelDav = new WebDavDriveManager({
    connectors: {
      phone: {
        status: 'connected',
        mode: 'lan',
        deviceInfo: { innerRoot: '/storage/emulated/0', mobileDeviceName: 'vivo X300 Pro' },
      },
    },
    cloudManager: {
      peers: new Map([
        ['CLOUD-PAD-1', { cloudDeviceId: 'CLOUD-PAD-1', deviceName: 'iQOO Pad5 Pro', deviceType: 'pad', status: 'connected' }],
      ]),
      resolveCloudPeer(id) { return this.peers.get(id) || null; },
    },
    execCmdFn: async (cmd, args) => {
      labelExecs.push({ cmd, args });
      return { ok: true, code: 0, stdout: 'The command completed successfully.', stderr: '' };
    },
  });
  try {
    const mPhone = await labelDav.mount('phone', { driveLetter: 'V:', allowElevation: true });
    assert.strictEqual(mPhone.slots.phone.driveLabel, 'vivo X300 Pro');
    assert.strictEqual(mPhone.slots.phone._mountLabelRegKey, undefined, 'internal reg key must not leak in getStatus()');
    const regAddPhone = labelExecs.find((e) => e.cmd === 'reg.exe' && e.args[0] === 'add');
    if (process.platform === 'win32') {
      assert.ok(regAddPhone, 'win32 mount must write _LabelFromReg via reg.exe add');
      assert.strictEqual(regAddPhone.args[1], buildMountPoints2Key(labelDav.port, 'phone'));
      assert.strictEqual(regAddPhone.args[3], '_LabelFromReg');
      assert.strictEqual(regAddPhone.args[7], 'vivo X300 Pro');
    }

    const mPad = await labelDav.mount('pad', { driveLetter: 'W:', cloudDeviceId: 'CLOUD-PAD-1', allowElevation: true });
    assert.strictEqual(mPad.slots.pad.driveLabel, 'iQOO Pad5 Pro');

    await labelDav.unmount('phone');
    assert.strictEqual(labelDav.getStatus().slots.phone.driveLabel, '');
    if (process.platform === 'win32') {
      const regDelPhone = labelExecs.find((e) => e.cmd === 'reg.exe' && e.args[0] === 'delete' && e.args[1] === buildMountPoints2Key(labelDav.port, 'phone'));
      assert.ok(regDelPhone, 'win32 unmount must delete temporary MountPoints2 key');
    }
  } finally {
    await labelDav.stopAll();
  }

  // 2. Cloud cross-network transfer completion reports used & remaining traffic quota
  const filePayload = Buffer.from('CROSS_NETWORK_PAYLOAD_1234567890', 'utf8');
  const mockForwardSrv = http.createServer((req, res) => {
    if (req.url && req.url.startsWith('/forward?')) {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': filePayload.length,
      });
      res.end(filePayload);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const fwPort = await listenWithRetry(mockForwardSrv, 0);
  const cloudMgr = new CloudConnectManager({
    wsUrl: `ws://127.0.0.1:${fwPort}/trans/v2/ws`,
    accountManager: {
      getRawAccount: () => ({ openId: 'OID_TF', token: 'TOK_TF', loggedIn: true }),
    },
    pcDeviceId: 'PC-TF-1',
    proxyResolver: () => '',
  });
  cloudMgr.peers.set('DEV-TF-1', {
    cloudDeviceId: 'DEV-TF-1',
    deviceName: 'vivo X200 Ultra',
    deviceType: 'phone',
    status: 'connected',
  });
  cloudMgr._wsState = 'connected';
  let queryTrafficCalls = 0;
  cloudMgr._ws = {
    readyState: 1,
    send: (frame) => {
      const base = proto.decodeMessageBase(frame);
      if (base.type === proto.MessageType.QUERY_TRAFFIC_REQUEST) {
        queryTrafficCalls += 1;
        setImmediate(() => {
          const w = cloudMgr._trafficWaiters.shift();
          if (w) {
            clearTimeout(w.timer);
            cloudMgr.traffic = {
              module: 'vdfs',
              used: 2048,
              total: 10240,
              fileTotal: 5120,
              updatedAt: Date.now(),
            };
            w.resolve(cloudMgr.traffic);
          }
        });
      }
    },
  };
  let localRecvSrv = null;
  try {
    const transferDonePromise = new Promise((resolve) => {
      cloudMgr.once('transfer-complete', resolve);
    });
    localRecvSrv = http.createServer((_req, res) => {
      cloudMgr.streamForwardFile('DEV-TF-1', '/storage/emulated/0/Docs/report.pdf', res, { inline: false });
    });
    const lrPort = await listenWithRetry(localRecvSrv, 0);
    const dlBuf = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${lrPort}/dl`, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => resolve(Buffer.concat(chunks)));
      }).on('error', reject);
    });
    assert.ok(dlBuf.equals(filePayload));
    const evt = await transferDonePromise;
    assert.strictEqual(queryTrafficCalls, 1, 'streamForwardFile must refresh traffic quota after transfer finishes');
    assert.strictEqual(evt.fileName, 'report.pdf');
    assert.strictEqual(evt.bytes, filePayload.length);
    assert.strictEqual(evt.used, 2048);
    assert.strictEqual(evt.total, 10240);
    assert.strictEqual(evt.remaining, 8192);
    assert.strictEqual(evt.hasTraffic, true);
    assert.strictEqual(cloudMgr.getStatus().traffic.remaining, 8192);
    assert.strictEqual(cloudMgr.getStatus().lastTransfer.fileName, 'report.pdf');
    assert.strictEqual(cloudMgr.getStatus().lastTransfer.remaining, 8192);
  } finally {
    if (localRecvSrv) {
      if (typeof localRecvSrv.closeAllConnections === 'function') localRecvSrv.closeAllConnections();
      await new Promise((r) => localRecvSrv.close(r));
    }
    if (typeof mockForwardSrv.closeAllConnections === 'function') mockForwardSrv.closeAllConnections();
    await new Promise((r) => mockForwardSrv.close(r));
  }

  // 3. Cloud Recorder audio playback & download (fileDomain.do + getStsToken tokenType=2 + Range + 401 refresh)
  assert.strictEqual(inferRecorderAudioMime('meeting.flac', 'application/octet-stream'), 'audio/flac');
  assert.strictEqual(inferRecorderAudioMime('call.mp3', ''), 'audio/mpeg');
  assert.throws(() => assertAllowedRecorderDomain('https://evil.example.com', 'https://psuite.vivo.com.cn'), /不支持/);
  assert.strictEqual(assertAllowedRecorderDomain('https://yun-cdn.vivo.com.cn/foo', 'https://psuite.vivo.com.cn'), 'https://yun-cdn.vivo.com.cn');

  const audioBytes = Buffer.from('0123456789ABCDEF_AUDIO_CONTENT_END', 'utf8');
  let stsIssued = 0;
  let stsSawCookie = false;
  let domainCalls = 0;
  const seenAudioTokens = [];
  const mockRecSrv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'POST' && u.pathname === '/vclouddisk/api/suite/web/meta/fileDomain.do') {
      domainCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        code: 0,
        data: { fileDomain: [{ metaId: 'META_REC_1', domain: `http://127.0.0.1:${mockRecPort}` }] },
      }));
      return;
    }
    if (req.method === 'POST' && u.pathname === '/vclouddisk/api/suite/web/meta/getStsToken.do') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        assert.strictEqual(body.tokenType, 2, 'cloud recorder STS request must pass tokenType: 2');
        if (req.headers.cookie) stsSawCookie = true;
        stsIssued += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          data: { stsToken: `STS_REC_${stsIssued}`, stsRemaining: 600000 },
        }));
      });
      return;
    }
    if (req.method === 'GET' && u.pathname === '/api/file/webdisk/download.do') {
      assert.strictEqual(u.searchParams.get('asMedia'), 'true');
      const tok = String(req.headers['x-yun-ststoken'] || '');
      seenAudioTokens.push(tok);
      assert.strictEqual(req.headers['x-yun-openid'], 'OID_REC_PLAY');
      assert.strictEqual(req.headers['x-yun-metaid'], 'META_REC_1');
      if (tok === 'STS_REC_1') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 401 }));
        return;
      }
      const range = String(req.headers.range || '');
      if (range === 'bytes=0-9') {
        const slice = audioBytes.subarray(0, 10);
        res.writeHead(206, {
          'Content-Type': 'application/octet-stream',
          'Content-Range': `bytes 0-9/${audioBytes.length}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': slice.length,
        });
        res.end(slice);
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Content-Length': audioBytes.length,
      });
      res.end(audioBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const mockRecPort = await listenWithRetry(mockRecSrv, 0);

  const tmpRecDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-rec-audio-test-'));
  const recAcc = new VivoAccountManager({ storePath: path.join(tmpRecDir, 'acct.json') });
  recAcc.account = { openId: 'OID_REC_PLAY', token: 'TOK_REC_PLAY', userId: 'UID_REC_PLAY', loggedIn: true };
  recAcc.buildCookieHeader = () => 'cloudChecksum=null';

  const recMgr = new VivoRecorderManager({
    gatewayOrigin: `http://127.0.0.1:${mockRecPort}`,
    accountManager: recAcc,
  });
  const norm = recMgr._normalizeCloudItem({
    guid: 'g1',
    localId: 'l1',
    metaList: [{ metaId: 'META_REC_1', file_name: '会议录音.m4a' }],
    moduleData: JSON.stringify({ mAudioBean: { mTitle: '会议录音', mSize: audioBytes.length, mDateModified: 1765340000 } }),
  });
  assert.strictEqual(norm.metaId, 'META_REC_1');
  assert.ok(norm.streamUrl.includes('/api/recorder/cloud-audio?') && norm.streamUrl.includes('inline=1'));
  assert.ok(norm.downloadUrl.includes('/api/recorder/cloud-audio?') && norm.downloadUrl.includes('inline=0'));

  const app = createAppServer({
    callbackPort: 0,
    accountManager: recAcc,
    recorderManager: recMgr,
  });
  const appPort = await listenWithRetry(app.server, 0);
  const httpGetRaw = (urlPath, headers = {}) => new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port: appPort, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });

  try {
    // Inline playback with Range triggers 401 refresh & returns 206 partial audio
    const rPlay = await httpGetRaw(norm.streamUrl, { Range: 'bytes=0-9' });
    assert.strictEqual(rPlay.status, 206);
    assert.strictEqual(rPlay.headers['content-type'], 'audio/mp4');
    assert.strictEqual(rPlay.headers['content-range'], `bytes 0-9/${audioBytes.length}`);
    assert.strictEqual(rPlay.headers['content-disposition'], undefined);
    assert.ok(rPlay.body.equals(audioBytes.subarray(0, 10)));
    assert.strictEqual(stsSawCookie, false, 'getStsToken must not send Cookie header');
    assert.strictEqual(domainCalls, 1);
    assert.deepStrictEqual(seenAudioTokens, ['STS_REC_1', 'STS_REC_2']);

    // Attachment download reuses cached domain & refreshed STS token
    const rDl = await httpGetRaw(norm.downloadUrl);
    assert.strictEqual(rDl.status, 200);
    assert.ok(String(rDl.headers['content-disposition'] || '').startsWith('attachment;'));
    assert.ok(rDl.body.equals(audioBytes));
    assert.strictEqual(domainCalls, 1, 'domain should be cached after first resolve');

    // UI markers check
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(indexHtml.includes("es.addEventListener('cloud-transfer-complete'"));
    assert.ok(indexHtml.includes('driveSlot.driveLabel'));
    assert.ok(indexHtml.includes('正在下载云端录音：'));
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    if (typeof mockRecSrv.closeAllConnections === 'function') mockRecSrv.closeAllConnections();
    await new Promise((r) => mockRecSrv.close(r));
    fs.rmSync(tmpRecDir, { recursive: true, force: true });
  }
}

async function testMirrorSettingsShortcutsAndDataDirStorage() {
  const { AppPrefsStore } = require('../src/app-prefs');
  const {
    DataDirManager,
    resolveDefaultInstallDataDir,
    POINTER_FILE_NAME,
  } = require('../src/data-dir');

  // 1. AppPrefsStore defaults, valid updates, and invalid value rejection
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-mirror-datadir-test-'));
  const bootstrapDir = path.join(tmpDir, 'bootstrap');
  const installDir = path.join(tmpDir, 'install-data');
  const customDir = path.join(tmpDir, 'custom-data');
  fs.mkdirSync(bootstrapDir, { recursive: true });
  // Seed legacy data in bootstrapDir to verify first-run non-destructive migration to installDir
  fs.writeFileSync(path.join(bootstrapDir, 'app-prefs.json'), JSON.stringify({ closeBehavior: 'minimize' }), 'utf8');
  fs.writeFileSync(path.join(bootstrapDir, 'account.json'), JSON.stringify({ openId: 'OID_MIG' }), 'utf8');
  fs.mkdirSync(path.join(bootstrapDir, 'wallpapers'), { recursive: true });
  fs.writeFileSync(path.join(bootstrapDir, 'wallpapers', 'bg.png'), 'IMG_BYTES', 'utf8');

  let app = null;
  try {
    const prefsStore = new AppPrefsStore({ configPath: path.join(tmpDir, 'prefs-unit.json') });
    const d0 = prefsStore.get();
    assert.strictEqual(d0.autoMirrorOnConnect, false);
    assert.strictEqual(d0.defaultMirrorEngine, 'web');
    assert.strictEqual(d0.defaultMirrorQuality, 2);

    const d1 = prefsStore.update({
      autoMirrorOnConnect: true,
      defaultMirrorEngine: 'adb',
      defaultMirrorQuality: 3,
    });
    assert.strictEqual(d1.autoMirrorOnConnect, true);
    assert.strictEqual(d1.defaultMirrorEngine, 'adb');
    assert.strictEqual(d1.defaultMirrorQuality, 3);

    const dBad = prefsStore.update({
      defaultMirrorEngine: 'invalid-engine',
      defaultMirrorQuality: 99,
    });
    assert.strictEqual(dBad.defaultMirrorEngine, 'adb');
    assert.strictEqual(dBad.defaultMirrorQuality, 3);

    // 2. DataDirManager default resolution & migration
    assert.strictEqual(
      resolveDefaultInstallDataDir({ isPackaged: true, execPath: 'C:\\Apps\\vivo\\vivo-connect.exe' }),
      path.join('C:\\Apps\\vivo', 'data'),
    );
    const mgr = new DataDirManager({
      bootstrapDir,
      defaultInstallDir: installDir,
      fallbackDir: bootstrapDir,
    });
    const st0 = mgr.resolveAtStartup();
    assert.strictEqual(st0.source, 'install-dir');
    assert.strictEqual(path.resolve(st0.activeDir), path.resolve(installDir));
    assert.strictEqual(st0.needsRestart, false);
    // Legacy data migrated non-destructively into installDir
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(installDir, 'app-prefs.json'), 'utf8')).closeBehavior, 'minimize');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(installDir, 'account.json'), 'utf8')).openId, 'OID_MIG');
    assert.strictEqual(fs.readFileSync(path.join(installDir, 'wallpapers', 'bg.png'), 'utf8'), 'IMG_BYTES');

    // Create cache files under activeDir before migrating to customDir
    const paths0 = mgr.getPaths();
    fs.mkdirSync(paths0.openCacheDir, { recursive: true });
    fs.writeFileSync(path.join(paths0.openCacheDir, 'sample.txt'), 'CACHE_OK', 'utf8');
    fs.mkdirSync(paths0.dragOutRoot, { recursive: true });
    fs.writeFileSync(path.join(paths0.dragOutRoot, 'drag.txt'), 'DRAG_OK', 'utf8');

    // 3. HTTP API for /api/app/data-dir
    app = createAppServer({
      callbackPort: 0,
      dataDirManager: mgr,
      appPrefsPath: paths0.appPrefsPath,
      dragOutRoot: paths0.dragOutRoot,
      openCacheDir: paths0.openCacheDir,
      savedDevicesPath: paths0.savedDevicesPath,
    });
    const port = await listenWithRetry(app.server, 0);
    const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        });
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });

    const g0 = await reqJson('GET', '/api/app/data-dir');
    assert.strictEqual(g0.status, 200);
    assert.strictEqual(g0.data.source, 'install-dir');
    assert.strictEqual(path.resolve(g0.data.activeDir), path.resolve(installDir));

    // Reject relative path without changing pointer
    const badRes = await reqJson('POST', '/api/app/data-dir', { dirPath: 'relative/path' });
    assert.strictEqual(badRes.status, 400);
    assert.strictEqual(badRes.data.ok, false);
    assert.strictEqual(fs.existsSync(path.join(bootstrapDir, POINTER_FILE_NAME)), false);

    // Move to customDir with migration
    const setRes = await reqJson('POST', '/api/app/data-dir', { dirPath: customDir, migrate: true });
    assert.strictEqual(setRes.status, 200);
    assert.strictEqual(setRes.data.ok, true);
    assert.strictEqual(setRes.data.needsRestart, true);
    assert.strictEqual(path.resolve(setRes.data.customDir), path.resolve(customDir));
    assert.strictEqual(path.resolve(setRes.data.pendingDir), path.resolve(customDir));
    assert.strictEqual(fs.readFileSync(path.join(customDir, 'cache', 'open', 'sample.txt'), 'utf8'), 'CACHE_OK');
    assert.strictEqual(fs.readFileSync(path.join(customDir, 'cache', 'dragout', 'drag.txt'), 'utf8'), 'DRAG_OK');
    assert.strictEqual(fs.readFileSync(path.join(customDir, 'wallpapers', 'bg.png'), 'utf8'), 'IMG_BYTES');

    // Re-instantiating DataDirManager resolves customDir directly
    const mgr2 = new DataDirManager({
      bootstrapDir,
      defaultInstallDir: installDir,
      fallbackDir: bootstrapDir,
    });
    const st2 = mgr2.resolveAtStartup();
    assert.strictEqual(st2.source, 'custom');
    assert.strictEqual(path.resolve(st2.activeDir), path.resolve(customDir));
    assert.strictEqual(st2.needsRestart, false);

    // Reset to default install dir
    const resetRes = mgr2.setCustomDir('', { migrate: true });
    assert.strictEqual(resetRes.ok, true);
    assert.strictEqual(resetRes.customDir, '');
    assert.strictEqual(path.resolve(resetRes.pendingDir), path.resolve(installDir));
    assert.strictEqual(resetRes.needsRestart, true);

    // 4. Electron IPC & shortcut guards
    const rootDir = path.resolve(__dirname, '..');
    const mirrorHtml = fs.readFileSync(path.join(rootDir, 'public', 'mirror.html'), 'utf8');
    const mirrorPreload = fs.readFileSync(path.join(rootDir, 'electron', 'mirror-preload.js'), 'utf8');
    const mainPreload = fs.readFileSync(path.join(rootDir, 'electron', 'main-preload.js'), 'utf8');
    const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');

    assert.ok(mirrorPreload.includes("toggleFullscreen: () => ipcRenderer.send('win-ctl', 'toggle-fullscreen')"));
    assert.ok(mainPreload.includes("selectDirectory: (opts) => ipcRenderer.invoke('win-select-directory'"));
    assert.ok(mainJs.includes("action === 'toggle-fullscreen'"));
    assert.ok(mainJs.includes("win.setFullScreen(!win.isFullScreen())"));
    assert.ok(mainJs.includes("ipcMain.handle('win-select-directory'"));
    assert.ok(mainJs.includes('win.removeMenu()'));
    assert.ok(mainJs.includes('DataDirManager'));

    // Mirror shortcuts behavioral checks
    assert.ok(mirrorHtml.includes("key === 'F11'"));
    assert.ok(mirrorHtml.includes('toggleMirrorFullscreen()'));
    assert.ok(mirrorHtml.includes("key === 'F4'"));
    assert.ok(mirrorHtml.includes('closeMirrorWindowShortcut()'));
    assert.ok(mirrorHtml.includes("lk === 'h'") && mirrorHtml.includes('tapKey(3)'));
    assert.ok(mirrorHtml.includes("lk === 'm'") && mirrorHtml.includes('tapKey(187)'));
    assert.ok(mirrorHtml.includes("key === 'Escape'") && mirrorHtml.includes('tapKey(4)'));
    assert.ok(mirrorHtml.includes("lk === 's'") && mirrorHtml.includes('takePhoneScreenshot()'));
    assert.ok(mirrorHtml.includes("lk === 'a'") && mirrorHtml.includes('takePcScreenshot()'));
    assert.ok(mirrorHtml.includes("key === 'ArrowUp'") && mirrorHtml.includes('tapKey(24)'));
    assert.ok(mirrorHtml.includes("key === 'ArrowDown'") && mirrorHtml.includes('tapKey(25)'));
    assert.ok(mirrorHtml.includes('a: 29, c: 31, x: 52, z: 54'));
    assert.ok(mirrorHtml.includes('sendCtrlComboKey(50)'));

    // Settings UI & auto-mirror guards
    assert.ok(indexHtml.includes('id="autoMirrorOnConnectCheck"'));
    assert.ok(indexHtml.includes('id="defaultMirrorEngineSelect"'));
    assert.ok(indexHtml.includes('id="defaultMirrorQualitySelect"'));
    assert.ok(indexHtml.includes('id="mirrorShortcutsInfo"'));
    assert.ok(indexHtml.includes('function maybeAutoMirrorOnConnect('));
    assert.ok(indexHtml.includes('id="dataDirInput"'));
    assert.ok(indexHtml.includes('async function saveDataDir()'));
    assert.ok(indexHtml.includes('async function resetDataDir()'));
    assert.ok(!indexHtml.includes('id="mirrorAudioSelect"'));
  } finally {
    if (app) {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testCalendarTimezoneRemindersAiClearAndHomeCleanup() {
  const { AppPrefsStore } = require('../src/app-prefs');
  const { CalendarReminderScheduler, formatTimeInTimeZone } = require('../src/calendar-reminder');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-cal-tz-ai-clear-test-'));
  let app = null;
  try {
    // 1. AppPrefsStore calendar timezone & reminder prefs validation
    const store = new AppPrefsStore({ configPath: path.join(tmpDir, 'prefs.json') });
    const d0 = store.get();
    assert.strictEqual(d0.calendarTimezone, 'auto');
    assert.strictEqual(d0.calendarNotifyEnabled, true);
    assert.strictEqual(d0.calendarNotifyLeadMinutes, 15);

    const d1 = store.update({
      calendarTimezone: 'Asia/Tokyo',
      calendarNotifyEnabled: false,
      calendarNotifyLeadMinutes: 30,
    });
    assert.strictEqual(d1.calendarTimezone, 'Asia/Tokyo');
    assert.strictEqual(d1.calendarNotifyEnabled, false);
    assert.strictEqual(d1.calendarNotifyLeadMinutes, 30);

    const dBad = store.update({
      calendarTimezone: 'Mars/Olympus',
      calendarNotifyLeadMinutes: 17,
    });
    assert.strictEqual(dBad.calendarTimezone, 'Asia/Tokyo');
    assert.strictEqual(dBad.calendarNotifyLeadMinutes, 30);

    // 2. CalendarReminderScheduler behavior
    const sched = new CalendarReminderScheduler({ fireGraceWindowMs: 90000 });
    const baseMs = Date.UTC(2026, 11, 28, 10, 0, 0); // 10:00 UTC = 19:00 Asia/Tokyo
    const events = [
      {
        guid: 'ev-1',
        title: '产品评审会',
        location: '302 会议室',
        dtStart: baseMs + 15 * 60000, // 10:15 UTC = 19:15 Tokyo
        dtEnd: baseMs + 75 * 60000,
        allDay: false,
        hasAlarm: false,
        reminderList: [],
      },
      {
        guid: 'ev-2',
        title: '自定义提前提醒',
        dtStart: baseMs + 10 * 60000,
        dtEnd: baseMs + 40 * 60000,
        allDay: false,
        hasAlarm: true,
        reminderList: [{ minutes: 10, method: 1 }],
      },
      {
        guid: 'ev-daily',
        title: '每日站会',
        dtStart: baseMs - 2 * 86400000 + 15 * 60000,
        dtEnd: baseMs - 2 * 86400000 + 45 * 60000,
        allDay: false,
        rule: 'FREQ=DAILY;INTERVAL=1',
      },
    ];
    // Suppressed when disabled or demoMode
    assert.strictEqual(sched.checkNow({ events, nowMs: baseMs, enabled: false, timezone: 'Asia/Tokyo' }).length, 0);
    assert.strictEqual(sched.checkNow({ events, nowMs: baseMs, demoMode: true, timezone: 'Asia/Tokyo' }).length, 0);

    const alerts = sched.checkNow({ events, nowMs: baseMs, enabled: true, defaultLeadMinutes: 15, timezone: 'Asia/Tokyo' });
    assert.strictEqual(alerts.length, 3);
    const ev1Alert = alerts.find((a) => a.guid === 'ev-1');
    assert.ok(ev1Alert);
    assert.strictEqual(ev1Alert.kind, 'calendar-reminder');
    assert.ok(ev1Alert.title.includes('产品评审会'));
    assert.ok(ev1Alert.body.includes('19:15–20:15'));
    assert.ok(ev1Alert.body.includes('302 会议室'));
    assert.strictEqual(formatTimeInTimeZone(baseMs + 15 * 60000, 'Asia/Tokyo'), '19:15');
    // Deduplication
    assert.strictEqual(sched.checkNow({ events, nowMs: baseMs + 1000, enabled: true, defaultLeadMinutes: 15, timezone: 'Asia/Tokyo' }).length, 0);

    // 3. Server APIs: DELETE /api/ai/sessions & POST /api/calendar/reminder/test
    const notified = [];
    app = createAppServer({
      callbackPort: 0,
      appPrefsPath: path.join(tmpDir, 'srv-prefs.json'),
      aiConfigPath: path.join(tmpDir, 'ai-config.json'),
      onDesktopNotify: (alert) => notified.push(alert),
    });
    app.appPrefs.update({ calendarTimezone: 'Asia/Tokyo' });
    app.aiAssistant.updateConfig({ baseUrl: 'https://example.invalid/v1', apiKey: 'sk-keep-me', model: 'gpt-test' });
    app.aiAssistant.createSession({ title: '旧会话 A' });
    app.aiAssistant.createSession({ title: '旧会话 B' });
    assert.ok(app.aiAssistant.listSessions().length >= 2);

    const port = await listenWithRetry(app.server, 0);
    const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });

    const clearRes = await reqJson('DELETE', '/api/ai/sessions');
    assert.strictEqual(clearRes.status, 200);
    assert.strictEqual(clearRes.data.ok, true);
    assert.ok(clearRes.data.clearedCount >= 2);
    assert.strictEqual(app.aiAssistant.listSessions().length, 1);
    assert.strictEqual(clearRes.data.displayItems.length, 0);
    // API config must be preserved!
    assert.strictEqual(app.aiAssistant.configStore.getRaw().apiKey, 'sk-keep-me');
    assert.strictEqual(app.aiAssistant.configStore.getRaw().model, 'gpt-test');

    const testNotifyRes = await reqJson('POST', '/api/calendar/reminder/test', {});
    assert.strictEqual(testNotifyRes.status, 200);
    assert.strictEqual(testNotifyRes.data.ok, true);
    assert.strictEqual(testNotifyRes.data.nativeNotified, true);
    assert.strictEqual(notified.length, 1);
    assert.strictEqual(notified[0].kind, 'calendar-reminder');
    assert.strictEqual(notified[0].timezone, 'Asia/Tokyo');

    // 4. UI & Electron guards
    const rootDir = path.resolve(__dirname, '..');
    const aiHtml = fs.readFileSync(path.join(rootDir, 'public', 'ai-assistant.html'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
    const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
    const mainPreload = fs.readFileSync(path.join(rootDir, 'electron', 'main-preload.js'), 'utf8');

    assert.ok(aiHtml.includes('id="btnClearAllChats"') && aiHtml.includes('async function clearAllChats()'));
    assert.ok(aiHtml.includes("api('/api/ai/sessions', 'DELETE')"));
    assert.ok(aiHtml.includes('@media (max-width: 460px)'));
    assert.ok(indexHtml.includes('id="calTimezoneSelect"'));
    assert.ok(indexHtml.includes('id="calNotifyEnabledCheck"'));
    assert.ok(indexHtml.includes('id="calNotifyLeadMinutesSelect"'));
    assert.ok(indexHtml.includes('id="btnTestCalNotify"'));
    assert.ok(indexHtml.includes("es.addEventListener('calendar-reminder'"));
    assert.ok(mainJs.includes("alert.kind === 'calendar-reminder'") && mainJs.includes("'app-navigate', 'calendar'"));
    assert.ok(mainPreload.includes("onNavigate: (cb) => ipcRenderer.on('app-navigate'"));
    assert.ok(indexHtml.includes('if (badge)') && indexHtml.includes('if (loginBtn)') && indexHtml.includes('if (logoutBtn)'));
  } finally {
    if (app) {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testFastFiveRoundConnectOnboardingAndDragOutFix() {
  const vm = require('vm');
  const { AppPrefsStore } = require('../src/app-prefs');
  const { filterAllowedDragOutFiles } = require('../src/data-dir');
  const { SavedDevicesStore } = require('../src/device-history');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-5round-ob-drag-test-'));
  let app = null;
  try {
    // 1. Drag-out path allowlist across custom dataDir/cache/dragout + ADB dirs + traversal guard
    const customDragRoot = path.join(tmpDir, 'custom-data', 'cache', 'dragout');
    const legacyDragRoot = path.join(tmpDir, 'legacy-dragout');
    const siblingRoot = path.join(tmpDir, 'custom-data', 'cache', 'dragout2');
    const validFile = path.join(customDragRoot, 'batch1', 'photo.jpg');
    const validDir = path.join(customDragRoot, 'batch2', 'MyFolder');
    const legacyFile = path.join(legacyDragRoot, 'b', 'doc.pdf');
    const siblingFile = path.join(siblingRoot, 'evil.txt');
    const missingFile = path.join(customDragRoot, 'batch1', 'missing.jpg');

    fs.mkdirSync(path.dirname(validFile), { recursive: true });
    fs.writeFileSync(validFile, 'img');
    fs.mkdirSync(validDir, { recursive: true });
    fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
    fs.writeFileSync(legacyFile, 'pdf');
    fs.mkdirSync(path.dirname(siblingFile), { recursive: true });
    fs.writeFileSync(siblingFile, 'evil');

    const testCandidates = [
      validFile,
      validDir,
      legacyFile,
      siblingFile,
      path.join(customDragRoot, '..', 'dragout2', 'evil.txt'),
      missingFile,
    ];
    if (process.platform === 'win32') {
      testCandidates.push(validFile.toLowerCase());
    }
    const allowed = filterAllowedDragOutFiles(testCandidates, [customDragRoot, legacyDragRoot]);
    assert.ok(allowed.includes(path.resolve(validFile)));
    assert.ok(allowed.includes(path.resolve(validDir)));
    assert.ok(allowed.includes(path.resolve(legacyFile)));
    assert.ok(!allowed.includes(path.resolve(siblingFile)));
    assert.ok(!allowed.includes(path.resolve(missingFile)));

    // 2. Onboarding preference default & update
    const prefStore = new AppPrefsStore({ configPath: path.join(tmpDir, 'prefs.json') });
    assert.strictEqual(prefStore.get().onboardingCompleted, false);
    assert.strictEqual(prefStore.update({ onboardingCompleted: true }).onboardingCompleted, true);

    // 3. 5-round zero-delay round-robin in index.html
    const rootDir = path.resolve(__dirname, '..');
    const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
    const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
    const vcSrc = fs.readFileSync(path.join(rootDir, 'src', 'vivo-connector.js'), 'utf8');

    assert.ok(mainJs.includes('filterAllowedDragOutFiles(') && mainJs.includes('runtime && runtime.dragOutRoot'));
    assert.ok(vcSrc.includes('isEsMode ? 1'));

    const fnStart = indexHtml.indexOf('async function tryConnectPreconnectTargetOnce(');
    const fnEnd = indexHtml.indexOf('async function scanLanDevices(');
    assert.ok(fnStart > 0 && fnEnd > fnStart);
    const idxCtx = {
      state: { autoConnectSuspended: false },
      isPreconnectTargetConnected: () => false,
      appendLog: () => {},
      connectEs: async () => ({ ok: false, error: 'busy' }),
      Date,
      Set,
      Array,
      Promise,
      setTimeout,
    };
    vm.createContext(idxCtx);
    vm.runInContext(indexHtml.slice(fnStart, fnEnd), idxCtx);
    const rrSeq = [];
    const rrHits = {};
    idxCtx.connectEs = async (_src, id) => {
      rrSeq.push(id);
      rrHits[id] = (rrHits[id] || 0) + 1;
      if (id === 'p-b' && rrHits[id] === 3) return { ok: true, connection: { status: 'connected' } };
      return { ok: false, error: 'busy' };
    };
    const t0 = Date.now();
    const res5 = await idxCtx.autoConnectPreconnectDevices([
      { deviceId: 'p-a', deviceName: 'Phone A', deviceType: 'phone', source: 'es-preconnect' },
      { deviceId: 'p-b', deviceName: 'Phone B', deviceType: 'phone', source: 'es-preconnect' },
    ]);
    const elapsed = Date.now() - t0;
    assert.deepStrictEqual(rrSeq, ['p-a', 'p-b', 'p-a', 'p-b', 'p-a', 'p-b', 'p-a', 'p-a']);
    assert.strictEqual(res5.roundsRun, 5);
    assert.deepStrictEqual(Array.from(res5.failedNames), ['Phone A']);
    assert.ok(elapsed < 500, `5-round zero-delay loop should finish immediately, took ${elapsed}ms`);

    // 4. Server POST /api/devices/auto-reconnect round-robin 5 rounds
    const savedPath = path.join(tmpDir, 'saved-devices.json');
    const savedStore = new SavedDevicesStore({ configPath: savedPath });
    savedStore.recordConnected({ status: 'connected', mode: 'adb', ip: '192.168.1.21', deviceType: 'phone', serial: '192.168.1.21:5555', deviceInfo: { mobileDeviceName: 'Dev1', hardwareId: 'HW-1', brand: 'xiaomi', pcsuiteInstalled: false } });
    savedStore.recordConnected({ status: 'connected', mode: 'adb', ip: '192.168.1.22', deviceType: 'pad', serial: '192.168.1.22:5555', deviceInfo: { mobileDeviceName: 'Dev2', hardwareId: 'HW-2', brand: 'oppo', pcsuiteInstalled: false } });

    const calls = [];
    app = createAppServer({
      callbackPort: 0,
      savedDevicesPath: savedPath,
      appPrefsPath: path.join(tmpDir, 'srv-prefs.json'),
    });
    app.adbManager.listDevices = async () => [];
    app.adbManager.findMdnsWirelessEndpoints = async () => {
      calls.push('scan');
      throw new Error('offline');
    };
    const port = await listenWithRetry(app.server, 0);
    const arRes = await new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: '/api/devices/auto-reconnect', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 2 } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      req.on('error', reject);
      req.write('{}');
      req.end();
    });
    assert.strictEqual(arRes.status, 200);
    assert.strictEqual(arRes.data.roundsRun, 5);
    assert.strictEqual(arRes.data.results.length, 2);

    // 5. Onboarding UI & About test button guards
    assert.ok(indexHtml.includes('id="onboardingModal"'));
    assert.ok(indexHtml.includes('id="btnTestOnboarding"'));
    assert.ok(indexHtml.includes('id="btnOnboardingSkip"'));
    assert.ok(indexHtml.includes('id="obThemeDark"') && indexHtml.includes('id="obThemeLight"'));
    assert.ok(indexHtml.includes('id="obAutoLaunchCheck"') && indexHtml.includes('id="obAutoLaunchMinCheck"'));
    assert.ok(indexHtml.includes('id="obCloseExit"') && indexHtml.includes('id="obCloseMinimize"'));
    assert.ok(indexHtml.includes('游客模式 · 点击登录'));
    assert.ok(indexHtml.includes('data-ob-dot="4"') && indexHtml.includes('data-ob-pane="4"'));
    assert.ok(indexHtml.includes('id="btnOnboardingLogin"') && indexHtml.includes('function triggerOnboardingAccountLogin('));
    assert.ok(indexHtml.includes('无线调试') && indexHtml.includes('连接中心'));
    assert.ok(indexHtml.includes('function openOnboardingTutorial('));
    assert.ok(indexHtml.includes('button.ob-choice-card, .ob-choice-card'));
    const obChoiceBlockMatch = indexHtml.match(/button\.ob-choice-card,\s*\.ob-choice-card\s*\{([\s\S]*?)\}/);
    assert.ok(obChoiceBlockMatch, 'expected .ob-choice-card override block');
    assert.ok(obChoiceBlockMatch[1].includes('height: auto;'), '.ob-choice-card must override global button height');
    assert.ok(obChoiceBlockMatch[1].includes('white-space: normal;'), '.ob-choice-card must allow wrapping');
  } finally {
    if (app) {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testStylusAdbParsingMonitorAndUiGuards() {
  const { parseStylusOutput } = require('../src/adb-manager');
  const { BatteryAlertTracker, buildTrayBatterySummary } = require('../src/battery-monitor');
  const { createAppServer } = require('../src/server');
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

  // 1. parseStylusOutput: real iQOO Pencil 2s sample
  const parsed = parseStylusOutput([
    'name=iQOO Pencil 2s',
    'addr=47:9B',
    'state=5',
    'has=1',
    'typeId=4113',
    'fw=v1.0.18',
    'minBat=94',
    'bat=94',
    'batInfo=',
    'txEn=0',
  ].join('\n'));
  assert.ok(parsed);
  assert.strictEqual(parsed.name, 'iQOO Pencil 2s');
  assert.strictEqual(parsed.address, '47:9B');
  assert.strictEqual(parsed.connected, true);
  assert.strictEqual(parsed.active, false);
  assert.strictEqual(parsed.attached, true);
  assert.strictEqual(parsed.charging, false);
  assert.strictEqual(parsed.batteryLevel, 94);
  assert.strictEqual(parsed.dailyMinBattery, 94);
  assert.strictEqual(parsed.firmwareVersion, 'v1.0.18');
  assert.strictEqual(parsed.typeId, '4113');

  // 2. Charging state via txEn=1
  const chg = parseStylusOutput('name=vivo Pencil3\nstate=5\nbat=45\ntxEn=1\n');
  assert.ok(chg);
  assert.strictEqual(chg.charging, true);
  assert.strictEqual(chg.batteryLevel, 45);

  // 3. Offline paired stylus
  const off = parseStylusOutput('name=vivo Pencil2\naddr=AA:BB\nstate=0\nhas=0\nbat=null\n');
  assert.ok(off);
  assert.strictEqual(off.connected, false);
  assert.strictEqual(off.attached, false);
  assert.strictEqual(off.batteryLevel, null);

  // 4. Empty / no stylus device returns null
  assert.strictEqual(parseStylusOutput('name=null\naddr=null\nstate=null\nhas=null\nbat=\n'), null);

  // 5. BatteryAlertTracker & buildTrayBatterySummary
  const tracker = new BatteryAlertTracker();
  const lowAlerts = tracker.evaluateDevices([{
    slot: 'pad',
    connected: true,
    deviceType: 'pad',
    deviceName: 'iQOO Pad5 Pro',
    deviceInfo: {
      batteryLevel: 80,
      batteryCharging: false,
      stylus: { name: 'iQOO Pencil 2s', connected: true, batteryLevel: 15, charging: false },
    },
  }], { demoMode: false });
  assert.strictEqual(lowAlerts.length, 1);
  assert.strictEqual(lowAlerts[0].kind, 'stylus-low-battery');
  assert.ok(lowAlerts[0].title.includes('iQOO Pencil 2s'));
  // Hysteresis: still low => no duplicate
  const dupAlerts = tracker.evaluateDevices([{
    slot: 'pad',
    connected: true,
    deviceType: 'pad',
    deviceName: 'iQOO Pad5 Pro',
    deviceInfo: {
      batteryLevel: 80,
      batteryCharging: false,
      stylus: { name: 'iQOO Pencil 2s', connected: true, batteryLevel: 18, charging: false },
    },
  }], { demoMode: false });
  assert.strictEqual(dupAlerts.length, 0);
  // Demo mode tray masking
  const summary = buildTrayBatterySummary({
    devices: [{
      slot: 'pad',
      connected: true,
      deviceType: 'pad',
      deviceName: 'iQOO Pad5 Pro',
      deviceInfo: {
        batteryLevel: 60,
        batteryCharging: false,
        stylus: { name: 'iQOO Pencil 2s', connected: true, batteryLevel: 94, charging: true },
      },
    }],
    demoMode: true,
  });
  assert.ok(summary.lines.includes('演示平板: 60%'));
  assert.ok(summary.lines.includes('手写笔: 94% ⚡'));

  // 6. Server polling fills deviceInfo.stylus, POST /api/adb/stylus/refresh works, and ADB drop clears it
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-stylus-'));
  let app = null;
  try {
    app = createAppServer({
      callbackPort: 0,
      savedDevicesPath: path.join(tmpDir, 'saved-devices.json'),
      appPrefsPath: path.join(tmpDir, 'srv-prefs.json'),
    });
    const padConn = app.registry.get('pad');
    padConn.status = 'connected';
    padConn.mode = 'lan';
    padConn.ip = '192.168.6.240';
    padConn.deviceInfo = { mobileDeviceName: 'iQOO Pad5 Pro', deviceType: 'pad' };

    let adbList = [{
      serial: '192.168.6.240:43423',
      state: 'device',
      transport: 'wireless',
      hardwareId: 'HW_PAD_1',
      deviceType: 'pad',
      model: 'iPA2575',
      marketName: 'iQOO Pad5 Pro',
      brandLabel: 'iQOO',
      ip: '192.168.6.240',
    }];
    let currentStylus = { ...parsed };
    app.adbManager.getBatteryStatus = async () => ({ batteryLevel: 58, batteryCharging: false });
    app.adbManager.getStylusStatus = async () => currentStylus;
    app.applyAdbDevices(adbList);
    await new Promise((r) => setTimeout(r, 80));

    assert.ok(padConn.deviceInfo.stylus);
    assert.strictEqual(padConn.deviceInfo.stylus.name, 'iQOO Pencil 2s');
    assert.strictEqual(padConn.deviceInfo.stylus.batteryLevel, 94);
    assert.strictEqual(padConn.deviceInfo._stylusSource, 'adb');

    // Refresh endpoint picks up updated level
    currentStylus = { ...parsed, batteryLevel: 92, charging: true, txEnabled: true };
    const port = await listenWithRetry(app.server, 0);
    const res = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/api/adb/stylus/refresh',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      }, (resp) => {
        let raw = '';
        resp.on('data', (c) => { raw += c; });
        resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(raw) }));
      });
      req.on('error', reject);
      req.write(JSON.stringify({ slot: 'pad' }));
      req.end();
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.ok, true);
    assert.strictEqual(res.data.connections.pad.deviceInfo.stylus.batteryLevel, 92);
    assert.strictEqual(res.data.connections.pad.deviceInfo.stylus.charging, true);

    // ADB drop clears stylus
    app.applyAdbDevices([]);
    assert.strictEqual(padConn.deviceInfo.stylus, undefined);
    assert.strictEqual(padConn.deviceInfo._stylusSource, undefined);
  } finally {
    if (app) {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 7. UI guards (shown directly inside existing device list, no separate nav section)
  assert.ok(indexHtml.includes('id="navStylusList"'));
  assert.ok(indexHtml.includes('id="i-stylus"'));
  assert.ok(indexHtml.includes('id="stylusDetailModal"'));
  assert.ok(indexHtml.includes('function openStylusDetailModal('));
  assert.ok(indexHtml.includes('function renderNavStylusList('));

  // 8. Touch Glow node preservation: in-place DOM patching for stylus modal grid & sidebar list
  const vm = require('vm');
  const extractFn = (name) => {
    const start = indexHtml.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `Could not find function ${name}`);
    const open = indexHtml.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < indexHtml.length; i += 1) {
      if (indexHtml[i] === '{') depth += 1;
      else if (indexHtml[i] === '}') {
        depth -= 1;
        if (depth === 0) return indexHtml.slice(start, i + 1);
      }
    }
    throw new Error(`Unclosed function ${name}`);
  };
  function makeMockNode(cls = '', attrs = {}) {
    const attrMap = { ...attrs };
    const subMap = {};
    const node = {
      className: cls,
      textContent: '',
      style: {},
      children: [],
      __html: '',
      __innerHtmlWrites: 0,
      classList: {
        contains: (c) => String(node.className || '').split(/\s+/).includes(c),
      },
      getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrMap, k) ? attrMap[k] : null),
      setAttribute: (k, v) => { attrMap[k] = String(v); },
      querySelector: (sel) => subMap[sel] || null,
      _subMap: subMap,
      get innerHTML() { return this.__html; },
      set innerHTML(val) {
        this.__innerHtmlWrites += 1;
        this.__html = String(val);
      },
    };
    return node;
  }
  const elements = {
    navStylusList: makeMockNode(),
    stylusModalName: makeMockNode(),
    stylusModalBadge: makeMockNode('tag'),
    stylusModalPct: makeMockNode(),
    stylusModalSub: makeMockNode(),
    stylusModalBar: makeMockNode(),
    stylusModalGrid: makeMockNode(),
  };
  let mockItems = [{
    slot: 'pad',
    status: 'connected',
    deviceInfo: {
      mobileDeviceName: 'iQOO Pad5 Pro',
      stylus: { ...parsed },
    },
  }];
  const ctx = {
    document: { getElementById: (id) => elements[id] || null },
    isDemoMode: () => false,
    getAllDeviceEntries: () => mockItems,
    escapeHtml: (s) => String(s ?? ''),
    scheduleNavAnimCleanup: () => {},
    prevNavStylusSig: '',
    _stylusModalSlot: 'pad',
    _lastStylusModalSig: '',
  };
  vm.createContext(ctx);
  vm.runInContext(
    `${extractFn('setHtmlIfChanged')}\n${extractFn('getBleStylusState')}\n${extractFn('getConnectedStylusItems')}\n${extractFn('renderNavStylusList')}\n${extractFn('renderStylusDetailModal')}`,
    ctx,
  );
  // First render creates innerHTML once for sidebar and modal grid
  ctx.renderNavStylusList();
  assert.strictEqual(elements.navStylusList.__innerHtmlWrites, 1);
  assert.strictEqual(elements.stylusModalGrid.__innerHtmlWrites, 1);

  // Populate mock child nodes to simulate mounted DOM for in-place patching
  const navBtn = makeMockNode('nav', { 'data-stylus-slot': 'pad', 'data-full-name': 'iQOO Pencil 2s', 'data-tip': '' });
  navBtn._subMap['.grow'] = makeMockNode('grow');
  navBtn._subMap['.nav-meta-pill'] = makeMockNode('nav-meta-pill');
  navBtn._subMap['.nav-dot'] = makeMockNode('nav-dot on');
  elements.navStylusList.children.push(navBtn);

  const infoCells = Array.from({ length: 6 }, () => {
    const cell = makeMockNode('info-cell');
    cell._subMap['.info-k'] = makeMockNode('info-k');
    cell._subMap['.info-v'] = makeMockNode('info-v');
    return cell;
  });
  elements.stylusModalGrid.children.push(...infoCells);

  // Repeat identical render => zero innerHTML writes
  ctx.renderNavStylusList();
  assert.strictEqual(elements.navStylusList.__innerHtmlWrites, 1);
  assert.strictEqual(elements.stylusModalGrid.__innerHtmlWrites, 1);

  // Battery changes 94 -> 93 => still zero extra innerHTML writes, nodes patched in place
  mockItems[0].deviceInfo.stylus = { ...parsed, batteryLevel: 93, dailyMinBattery: 93 };
  ctx.renderNavStylusList();
  assert.strictEqual(elements.navStylusList.__innerHtmlWrites, 1, 'navStylusList must patch in place without rewriting innerHTML');
  assert.strictEqual(elements.stylusModalGrid.__innerHtmlWrites, 1, 'stylusModalGrid must patch in place without rewriting innerHTML');
  assert.strictEqual(elements.navStylusList.children[0], navBtn);
  assert.strictEqual(navBtn._subMap['.nav-meta-pill'].textContent, '93%');
  assert.ok(navBtn.getAttribute('data-tip').includes('93%'));
  assert.strictEqual(elements.stylusModalGrid.children[1], infoCells[1]);
  assert.strictEqual(infoCells[1]._subMap['.info-v'].textContent, '93%');

  // Disconnected BLE stylus with saved lastMac must NOT appear in sidebar device list
  mockItems = [];
  ctx.state = { features: { stylus: { connected: false, connecting: false, mac: '1C:11:2F:9B:47:9B', config: { lastMac: '1C:11:2F:9B:47:9B' } } } };
  assert.strictEqual(ctx.getConnectedStylusItems().length, 0);
  ctx.renderNavStylusList();
  assert.strictEqual(elements.navStylusList.innerHTML, '');

  // Disconnected ADB stylus (hasConnected=true, connected=false, attached=false) must NOT appear in sidebar device list
  ctx.state = {};
  mockItems = [{
    slot: 'pad',
    status: 'connected',
    deviceInfo: {
      mobileDeviceName: 'iQOO Pad5 Pro',
      stylus: { ...parsed, connected: false, attached: false, hasConnected: true },
    },
  }];
  assert.strictEqual(ctx.getConnectedStylusItems().length, 0);
  ctx.renderNavStylusList();
  assert.strictEqual(elements.navStylusList.innerHTML, '');
}

async function testStylusBleManagerRoutesAndMirrorLinkage() {
  const { EventEmitter } = require('events');
  const { Writable } = require('stream');
  const {
    VivoStylusManager,
    decodeStylusButtonCode,
    resolveStylusActionSpec,
    normalizeCustomHotkeyAction,
    formatHotkeyLabel,
    detectStylusCapabilities,
    STYLUS_PRESETS,
  } = require('../src/vivo-stylus-manager');
  const { BatteryAlertTracker, buildTrayBatterySummary } = require('../src/battery-monitor');
  const { createAppServer } = require('../src/server');
  const rootDir = path.join(__dirname, '..');
  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  const mirrorHtml = fs.readFileSync(path.join(rootDir, 'public', 'mirror.html'), 'utf8');
  const mirrorPreload = fs.readFileSync(path.join(rootDir, 'electron', 'mirror-preload.js'), 'utf8');
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');

  // 1. Live-verified button codes + legacy aliases
  assert.strictEqual(decodeStylusButtonCode(0x20), 'release');
  assert.strictEqual(decodeStylusButtonCode(0x21), 'btn1_single');
  assert.strictEqual(decodeStylusButtonCode(0x22), 'btn2_single');
  assert.strictEqual(decodeStylusButtonCode(0x23), 'btn1_double');
  assert.strictEqual(decodeStylusButtonCode(0x24), 'btn2_double');
  assert.strictEqual(decodeStylusButtonCode(0x25), 'btn1_long');
  assert.strictEqual(decodeStylusButtonCode(0x26), 'btn2_long');
  assert.strictEqual(decodeStylusButtonCode(0x11), 'btn1_single');
  assert.strictEqual(decodeStylusButtonCode(0x10), 'btn2_single');
  assert.strictEqual(decodeStylusButtonCode(0x19), 'btn1_long');
  assert.strictEqual(decodeStylusButtonCode(0x18), 'btn2_long');
  assert.strictEqual(decodeStylusButtonCode(0x1a), 'btn2_double');
  assert.strictEqual(decodeStylusButtonCode(0x99), '');

  const np = resolveStylusActionSpec('next_page');
  assert.strictEqual(np.winSpec, 'KEY:PAGEDOWN');
  assert.strictEqual(np.mirrorAction, 'next_page');

  // Custom single-key & multi-key hotkey normalization, formatting, and resolution
  assert.strictEqual(normalizeCustomHotkeyAction('hotkey:f8'), 'hotkey:F8');
  assert.strictEqual(normalizeCustomHotkeyAction('hotkey:p+shift+control'), 'hotkey:CTRL+SHIFT+P');
  assert.strictEqual(normalizeCustomHotkeyAction('hotkey:a+s'), 'hotkey:A+S');
  assert.strictEqual(normalizeCustomHotkeyAction('hotkey:ctrl+oem_4'), 'hotkey:CTRL+OEM_4');
  assert.strictEqual(normalizeCustomHotkeyAction('hotkey:meta+d'), 'hotkey:WIN+D');
  assert.strictEqual(normalizeCustomHotkeyAction('hotkey:'), '');
  assert.strictEqual(normalizeCustomHotkeyAction('hotkey:BADKEY'), '');
  assert.strictEqual(formatHotkeyLabel('hotkey:CTRL+SHIFT+P'), 'Ctrl + Shift + P');
  assert.strictEqual(formatHotkeyLabel('hotkey:CTRL+OEM_4'), 'Ctrl + [');
  const hkSpec = resolveStylusActionSpec('hotkey:CTRL+SHIFT+P');
  assert.strictEqual(hkSpec.winSpec, 'KEY:CTRL+SHIFT+P');
  assert.ok(hkSpec.label.includes('Ctrl + Shift + P'));
  const hkMirror = resolveStylusActionSpec('hotkey:pagedown');
  assert.strictEqual(hkMirror.mirrorAction, 'next_page');

  // Capability detection across vivo / iQOO models
  assert.deepStrictEqual(
    detectStylusCapabilities({ name: 'iQOO Pencil 2s', hasImuService: true, hasPressureChar: false }),
    { supportsMotor: false, supportsPressure: false, supportsImu: false },
  );
  assert.deepStrictEqual(
    detectStylusCapabilities({ name: 'vivo Pencil3', hasImuService: true, hasPressureChar: true }),
    { supportsMotor: true, supportsPressure: true, supportsImu: true },
  );
  assert.deepStrictEqual(
    detectStylusCapabilities({ name: 'vivo Pencil2', hasImuService: true, hasPressureChar: false }),
    { supportsMotor: true, supportsPressure: false, supportsImu: true },
  );

  // 2. VivoStylusManager mock helper lifecycle: connect, telemetry, PC SendInput, focused mirror routing, config persistence, stop
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-stylus-ble-'));
  const cfgPath = path.join(tmpDir, 'stylus-config.json');
  const fakeHelper = path.join(tmpDir, 'vivo-stylus-helper.exe');
  fs.writeFileSync(fakeHelper, 'stub');

  const writtenLines = [];
  let lastChild = null;
  let focusedMirror = '';
  const mirrorEvents = [];

  const mockSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = false;
    child.kill = () => { child.killed = true; };
    child.stdin = new Writable({
      write(chunk, _enc, cb) {
        writtenLines.push(chunk.toString('utf8').trim());
        cb();
      },
    });
    child.stdin.writable = true;
    lastChild = child;
    setImmediate(() => {
      child.stdout.emit('data', Buffer.from(JSON.stringify({
        event: 'connected',
        mac: '1C:11:2F:9B:47:9B',
        name: 'iQOO Pencil 2s',
        model: 'iQOO Pencil 2s',
        serial: '1E1ECZ028C00815',
        firmwareVersion: '1.0.18',
        manufacturer: 'Maxeye',
        batteryLevel: 99,
        charging: false,
        hasImuService: true,
      }) + '\n'));
    });
    return child;
  };

  try {
    const mgr = new VivoStylusManager({
      configPath: cfgPath,
      helperPath: fakeHelper,
      spawnFn: mockSpawn,
      execFileFn: (_exe, args, _opts, cb) => {
        if (args[0] === 'scan') {
          cb(null, JSON.stringify({
            event: 'scan-result',
            devices: [{ mac: '1C:11:2F:9B:47:9B', name: 'iQOO Pencil 2s', rssi: -58, mfgId: 0x0837, mfgHex: '03000001', isLikelyStylus: true }],
          }) + '\n', '');
        } else if (args[0] === 'send-input') {
          cb(null, JSON.stringify({ event: 'input-ok', spec: args[1] }) + '\n', '');
        }
      },
      getFocusedMirrorSlot: () => focusedMirror,
      onMirrorStylusAction: (slot, payload) => {
        mirrorEvents.push({ slot, payload });
        return true;
      },
      reconnectBackoffMs: [30],
    });

    const scanRes = await mgr.scan(1500);
    assert.strictEqual(scanRes.ok, true);
    assert.strictEqual(scanRes.devices.length, 1);
    assert.strictEqual(scanRes.devices[0].isLikelyStylus, true);

    const st = await mgr.connect({ mac: '1C:11:2F:9B:47:9B' });
    assert.strictEqual(st.connected, true);
    assert.strictEqual(st.batteryLevel, 99);
    assert.strictEqual(st.firmwareVersion, '1.0.18');
    assert.strictEqual(st.hasImuService, true);

    // Telemetry + battery update
    lastChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'telemetry', battery: 98, voltageMv: 4240, tempC: 29 }) + '\n'));
    assert.strictEqual(mgr.getStatus().batteryLevel, 98);
    assert.strictEqual(mgr.getStatus().voltageMv, 4240);
    assert.strictEqual(mgr.getStatus().tempC, 29);

    // Default preset is PPT: btn1_single -> next_page (KEY:PAGEDOWN) when no mirror focused
    const g1 = mgr.handleButtonCode(0x21);
    assert.strictEqual(g1.handled, true);
    assert.strictEqual(g1.target, 'pc');
    assert.ok(writtenLines.includes('SEND_INPUT KEY:PAGEDOWN'));

    // Release event is ignored
    const gRel = mgr.handleButtonCode(0x20);
    assert.strictEqual(gRel.handled, false);

    // Focused mirror routes to mirror window instead of Win32 SendInput
    focusedMirror = 'pad';
    const countBefore = writtenLines.length;
    const gMirror = mgr.handleButtonCode(0x22);
    assert.strictEqual(gMirror.handled, true);
    assert.strictEqual(gMirror.target, 'mirror');
    assert.strictEqual(writtenLines.length, countBefore);
    assert.strictEqual(mirrorEvents.length, 1);
    assert.strictEqual(mirrorEvents[0].slot, 'pad');
    assert.strictEqual(mirrorEvents[0].payload.mirrorAction, 'prev_page');

    // Preset switch & custom bindings (including arbitrary multi-key hotkeys) persist across reload
    mgr.updateConfig({ preset: 'browse' });
    assert.strictEqual(mgr.getStatus().effectiveBindings.btn1_double, STYLUS_PRESETS.browse.bindings.btn1_double);
    mgr.updateConfig({
      preset: 'custom',
      customBindings: { btn1_single: 'hotkey:p+shift+ctrl', btn2_single: 'hotkey:win+d' },
      mirrorFlipMode: 'swipe_horizontal',
    });
    const reloaded = new VivoStylusManager({ configPath: cfgPath, helperPath: fakeHelper });
    assert.strictEqual(reloaded.getStatus().config.preset, 'custom');
    assert.strictEqual(reloaded.getStatus().effectiveBindings.btn1_single, 'hotkey:CTRL+SHIFT+P');
    assert.strictEqual(reloaded.getStatus().effectiveBindings.btn2_single, 'hotkey:WIN+D');
    assert.strictEqual(reloaded.getStatus().config.mirrorFlipMode, 'swipe_horizontal');

    // Triggering button 0x21 with custom multi-key hotkey sends KEY:CTRL+SHIFT+P
    focusedMirror = '';
    const gHk = mgr.handleButtonCode(0x21);
    assert.strictEqual(gHk.handled, true);
    assert.strictEqual(gHk.target, 'pc');
    assert.ok(writtenLines.includes('SEND_INPUT KEY:CTRL+SHIFT+P'));
    const tHk = await mgr.testAction('hotkey:CTRL+SHIFT+P');
    assert.strictEqual(tHk.ok, true);
    assert.strictEqual(tHk.via, 'active-helper');

    // Manual disconnect does not trigger reconnect
    mgr.disconnect();
    assert.strictEqual(mgr.getStatus().connected, false);

    // 2b. Self-service button learning mode, noise ignores, dynamic learned gestures & profile export/import
    await mgr.connect({ mac: '1C:11:2F:9B:47:9B' });
    const countBeforeLearn = writtenLines.length;
    mgr.setLearnMode(true);
    assert.ok(writtenLines.includes('LEARN ON'));
    assert.strictEqual(mgr.getStatus().learn.active, true);

    // Raw notify events are captured with mute flags, and button actions are suppressed during learn mode
    const sentBeforeRaw = writtenLines.length;
    lastChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'raw-notify', svc: '165b0001-b5a3-f393-e0a9-e50e24dcca9e', char: '165b0006-b5a3-f393-e0a9-e50e24dcca9e', hex: '21', len: 1 }) + '\n'));
    lastChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'raw-notify', svc: '165b0001-b5a3-f393-e0a9-e50e24dcca9e', char: '165b0004-b5a3-f393-e0a9-e50e24dcca9e', hex: '20', len: 1 }) + '\n'));
    lastChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'raw-notify', svc: '165b0001-b5a3-f393-e0a9-e50e24dcca9e', char: '165b0005-b5a3-f393-e0a9-e50e24dcca9e', hex: '40', len: 1 }) + '\n'));
    lastChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'button', code: 0x21, hex: '21' }) + '\n'));
    assert.strictEqual(writtenLines.length, sentBeforeRaw, 'must not emit SEND_INPUT during learn mode');
    const learnEvs = mgr.getStatus().learn.events;
    assert.strictEqual(learnEvs.length, 3);
    assert.strictEqual(learnEvs.find((e) => e.charUuid.startsWith('165b0006')).muted, true);
    assert.strictEqual(learnEvs.find((e) => e.charUuid.startsWith('165b0004') && e.hex === '20').muted, true);
    assert.strictEqual(learnEvs.find((e) => e.charUuid.startsWith('165b0005') && e.hex === '40').muted, false);

    // Save learned gesture on non-default char 165b0005 -> sends SUBSCRIBE + persists
    const savedLearn = mgr.upsertLearnedGesture({
      label: '笔杆长捏',
      charUuid: '165b0005-b5a3-f393-e0a9-e50e24dcca9e',
      matchHex: '40',
      action: 'hotkey:CTRL+SHIFT+K',
    });
    assert.strictEqual(savedLearn.ok, true);
    assert.ok(writtenLines.includes('SUBSCRIBE 165b0005-b5a3-f393-e0a9-e50e24dcca9e'));

    // Exit learn mode: raw-notify on 165b0005 dispatches custom hotkey
    mgr.setLearnMode(false);
    assert.ok(writtenLines.includes('LEARN OFF'));
    lastChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'raw-notify', svc: '165b0001-b5a3-f393-e0a9-e50e24dcca9e', char: '165b0005-b5a3-f393-e0a9-e50e24dcca9e', hex: '40', len: 1 }) + '\n'));
    assert.ok(writtenLines.includes('SEND_INPUT KEY:CTRL+SHIFT+K'));

    // Learned gesture on default button char 165b0004 overrides built-in mapping
    mgr.upsertLearnedGesture({
      label: '覆盖主键单击',
      charUuid: '165b0004-b5a3-f393-e0a9-e50e24dcca9e',
      matchHex: '21',
      action: 'hotkey:F9',
    });
    lastChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'button', code: 0x21, hex: '21' }) + '\n'));
    assert.ok(writtenLines.includes('SEND_INPUT KEY:F9'));

    // Export / import profile round-trip & delete
    const exported = mgr.exportProfile();
    assert.strictEqual(exported.version, 1);
    assert.strictEqual(exported.learnedGestures.length, 2);
    const otherMgr = new VivoStylusManager({ configPath: path.join(tmpDir, 'other-stylus.json'), helperPath: fakeHelper });
    const imp = otherMgr.importProfile(exported);
    assert.strictEqual(imp.ok, true);
    assert.strictEqual(imp.importedCount, 2);
    assert.strictEqual(otherMgr.getStatus().learnedGestures.length, 2);
    otherMgr.deleteLearnedGesture(savedLearn.gesture.id);
    assert.strictEqual(otherMgr.getStatus().learnedGestures.length, 1);
    assert.ok(countBeforeLearn >= 0);

    // 2c. App-aware auto switch, overlay/IMU/timer, and motor/pressure capabilities
    const overlayUpdates = [];
    const imuDeltas = [];
    const proMgr = new VivoStylusManager({
      configPath: path.join(tmpDir, 'pro-stylus.json'),
      helperPath: fakeHelper,
      spawnFn: () => {
        const c = new EventEmitter();
        c.stdout = new EventEmitter();
        c.stderr = new EventEmitter();
        c.killed = false;
        c.kill = () => { c.killed = true; };
        c.stdin = new Writable({ write(chunk, _enc, cb) { writtenLines.push(chunk.toString('utf8').trim()); cb(); } });
        c.stdin.writable = true;
        setImmediate(() => {
          c.stdout.emit('data', Buffer.from(JSON.stringify({
            event: 'connected',
            mac: 'AA:BB:CC:DD:EE:FF',
            name: 'vivo Pencil3',
            model: 'vivo Pencil3',
            hasImuService: true,
            hasPressureChar: true,
          }) + '\n'));
        });
        c._emit = (obj) => c.stdout.emit('data', Buffer.from(JSON.stringify(obj) + '\n'));
        proMgr._testChild = c;
        return c;
      },
      onOverlayChange: (st) => overlayUpdates.push(st),
      onImuDelta: (d) => imuDeltas.push(d),
    });
    await proMgr.connect({ mac: 'AA:BB:CC:DD:EE:FF' });
    assert.strictEqual(proMgr.getStatus().capabilities.supportsMotor, true);
    assert.strictEqual(proMgr.getStatus().capabilities.supportsPressure, true);
    assert.strictEqual(proMgr.getStatus().capabilities.supportsImu, true);

    proMgr.updateAppProfileRules({ autoAppSwitchEnabled: true });
    assert.ok(writtenLines.includes('FG_WATCH ON'));
    proMgr._testChild._emit({ event: 'fg-app', process: 'POWERPNT', title: 'Deck.pptx' });
    assert.strictEqual(proMgr.getStatus().activePreset, 'ppt');
    proMgr._testChild._emit({ event: 'fg-app', process: 'chrome', title: 'Docs' });
    assert.strictEqual(proMgr.getStatus().activePreset, 'browse');
    proMgr._testChild._emit({ event: 'fg-app', process: 'vivo-connect', title: 'Settings' });
    assert.strictEqual(proMgr.getStatus().activePreset, 'browse', 'must ignore self window focus');
    proMgr._testChild._emit({ event: 'fg-app', process: 'cloudmusic', title: 'Song' });
    assert.strictEqual(proMgr.getStatus().activePreset, 'media');

    // Overlay, timer, recenter & IMU stream
    proMgr.setOverlayState({ mode: 'laser', timerRunning: true, spotlightRadius: 150 });
    assert.strictEqual(proMgr.getStatus().overlay.mode, 'laser');
    assert.strictEqual(proMgr.getStatus().overlay.timerRunning, true);
    assert.strictEqual(proMgr.getStatus().overlay.spotlightRadius, 150);
    assert.ok(overlayUpdates.length >= 1);

    proMgr.setHardwareOptions({ motorMode: 2, pressureLevel: 4, vibrationIntensity: 100, imuPointerEnabled: true, pressureBindings: { pinch_long: 'overlay_spotlight' } });
    assert.ok(writtenLines.includes('SET_MOTOR 2'));
    assert.ok(writtenLines.includes('SET_PRESSURE_LEVEL 4'));
    assert.ok(writtenLines.includes('SET_VIBRATION 100'));
    assert.ok(writtenLines.includes('IMU ON'));
    proMgr._testChild._emit({ event: 'imu', dx: 6, dy: -4 });
    assert.strictEqual(imuDeltas.length, 1);
    assert.strictEqual(imuDeltas[0].dx, 6);
    assert.strictEqual(imuDeltas[0].dy, -4);
    proMgr._testChild._emit({ event: 'pressure', code: 0x40, hex: '40' });
    assert.strictEqual(proMgr.getStatus().overlay.mode, 'spotlight');

    const proExp = proMgr.exportProfile();
    assert.strictEqual(proExp.autoAppSwitchEnabled, true);
    assert.strictEqual(proExp.pressureBindings.pinch_long, 'overlay_spotlight');
    proMgr.stop();

    // 2d. Stylus Demo Mode: models, no helper needed, does not pollute lastMac, simulateDemoEvent, clean disconnect
    const demoImuDeltas = [];
    const demoOverlayUpdates = [];
    const demoMgr = new VivoStylusManager({
      configPath: path.join(tmpDir, 'demo-stylus.json'),
      helperPath: path.join(tmpDir, 'nonexistent-helper.exe'),
      onOverlayChange: (st) => demoOverlayUpdates.push(st),
      onImuDelta: (d) => demoImuDeltas.push(d),
    });
    demoMgr.updateConfig({ lastMac: '11:22:33:44:55:66', lastName: 'Real Stylus' });
    const vp3 = await demoMgr.connect({ demo: true, demoModel: 'vivo_pencil3' });
    assert.strictEqual(vp3.isDemo, true);
    assert.strictEqual(vp3.demoModel, 'vivo_pencil3');
    assert.strictEqual(vp3.connected, true);
    assert.strictEqual(vp3.capabilities.supportsMotor, true);
    assert.strictEqual(vp3.capabilities.supportsPressure, true);
    assert.strictEqual(vp3.capabilities.supportsImu, true);
    assert.strictEqual(vp3.config.lastMac, '11:22:33:44:55:66', 'demo mode must not overwrite saved lastMac');
    assert.strictEqual(vp3.config.lastName, 'Real Stylus', 'demo mode must not overwrite saved lastName');
    assert.ok(Array.isArray(vp3.demoModels) && vp3.demoModels.length === 5);

    const demoBtnRes = demoMgr.simulateDemoEvent({ kind: 'button', code: 0x21 });
    assert.strictEqual(demoBtnRes.ok, true);
    assert.strictEqual(demoBtnRes.stylus.lastGesture.target, 'demo');

    const demoPinchRes = demoMgr.simulateDemoEvent({ kind: 'pressure', code: 0x01 });
    assert.strictEqual(demoPinchRes.ok, true);
    assert.strictEqual(demoPinchRes.stylus.overlay.mode, 'laser');

    const demoImuRes = demoMgr.simulateDemoEvent({ kind: 'imu-sweep' });
    assert.strictEqual(demoImuRes.ok, true);
    assert.ok(demoImuDeltas.length >= 1);
    assert.ok(demoOverlayUpdates.length >= 1);

    const demoFgPpt = demoMgr.simulateDemoEvent({ kind: 'fg-app', process: 'powerpnt' });
    assert.strictEqual(demoFgPpt.ok, true);
    assert.strictEqual(demoFgPpt.stylus.activePreset, 'ppt');
    const demoFgChrome = demoMgr.simulateDemoEvent({ kind: 'fg-app', process: 'chrome' });
    assert.strictEqual(demoFgChrome.ok, true);
    assert.strictEqual(demoFgChrome.stylus.activePreset, 'browse');

    const demoTestRes = await demoMgr.testAction('next_page');
    assert.strictEqual(demoTestRes.ok, true);
    assert.strictEqual(demoTestRes.via, 'demo');

    const vp2 = await demoMgr.connect({ demo: true, demoModel: 'vivo_pencil2' });
    assert.strictEqual(vp2.capabilities.supportsMotor, true);
    assert.strictEqual(vp2.capabilities.supportsPressure, false);
    assert.strictEqual(vp2.capabilities.supportsImu, true);

    const tp = await demoMgr.connect({ demo: true, demoModel: 'third_party_ble' });
    assert.strictEqual(tp.capabilities.supportsMotor, false);
    assert.strictEqual(tp.capabilities.supportsPressure, false);
    assert.strictEqual(tp.capabilities.supportsImu, false);
    const tpImuBlocked = demoMgr.simulateDemoEvent({ kind: 'imu-sweep' });
    assert.strictEqual(tpImuBlocked.ok, false);
    const tpLearn = demoMgr.simulateDemoEvent({ kind: 'learn-packet' });
    assert.strictEqual(tpLearn.ok, true);
    assert.strictEqual(tpLearn.stylus.learn.active, true);
    assert.ok(tpLearn.stylus.learn.events.length >= 1);
    assert.strictEqual(tpLearn.stylus.learn.events[0].hex, 'A1');

    const demoExited = demoMgr.disconnect();
    assert.strictEqual(demoExited.isDemo, false);
    assert.strictEqual(demoExited.connected, false);
    assert.strictEqual(demoExited.mac, '11:22:33:44:55:66');
    assert.strictEqual(demoExited.capabilities.supportsMotor, false);
    assert.strictEqual(demoMgr.simulateDemoEvent({ kind: 'button', code: 0x21 }).ok, false);
    demoMgr.stop();

    mgr.disconnect();
    mgr.stop();

    // 3. BatteryAlertTracker.evaluateBleStylus + buildTrayBatterySummary deduplication
    const bt = new BatteryAlertTracker();
    assert.strictEqual(bt.evaluateBleStylus({ connected: true, isDemo: true, name: 'vivo Pencil3', batteryLevel: 10, charging: false }).length, 0);
    const lowBle = bt.evaluateBleStylus({ connected: true, name: 'iQOO Pencil 2s', batteryLevel: 12, charging: false });
    assert.strictEqual(lowBle.length, 1);
    assert.strictEqual(lowBle[0].slot, '__ble__');
    assert.strictEqual(bt.evaluateBleStylus({ connected: true, name: 'iQOO Pencil 2s', batteryLevel: 14, charging: false }).length, 0);
    assert.strictEqual(bt.evaluateBleStylus({ connected: true, name: 'iQOO Pencil 2s', batteryLevel: 30, charging: false }).length, 0);
    assert.strictEqual(bt.evaluateBleStylus({ connected: true, name: 'iQOO Pencil 2s', batteryLevel: 15, charging: false }).length, 1);

    const dedupTray = buildTrayBatterySummary({
      devices: [{
        slot: 'pad',
        connected: true,
        deviceType: 'pad',
        deviceName: 'iQOO Pad5 Pro',
        deviceInfo: { batteryLevel: 60, stylus: { name: 'iQOO Pencil 2s', address: '47:9B', connected: true, batteryLevel: 94 } },
      }],
      bleStylus: { connected: true, mac: '1C:11:2F:9B:47:9B', name: 'iQOO Pencil 2s', batteryLevel: 98 },
    });
    assert.strictEqual(dedupTray.lines.filter((l) => l.includes('iQOO Pencil 2s')).length, 1);

    const bleOnlyTray = buildTrayBatterySummary({
      devices: [],
      bleStylus: { connected: true, mac: '1C:11:2F:9B:47:9B', name: 'iQOO Pencil 2s', batteryLevel: 98 },
    });
    assert.ok(bleOnlyTray.lines.includes('iQOO Pencil 2s: 98%'));

    // 4. Server routes: /api/stylus/status, /api/stylus/config, /api/stylus/connect, /api/stylus/disconnect
    const app = createAppServer({
      callbackPort: 0,
      savedDevicesPath: path.join(tmpDir, 'saved-devices.json'),
      appPrefsPath: path.join(tmpDir, 'srv-prefs.json'),
      stylusOptions: { configPath: path.join(tmpDir, 'srv-stylus.json'), helperPath: fakeHelper, spawnFn: mockSpawn },
    });
    try {
      const port = await listenWithRetry(app.server, 0);
      const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port,
          path: urlPath,
          method,
          headers: body ? { 'Content-Type': 'application/json' } : {},
        }, (resp) => {
          let raw = '';
          resp.on('data', (c) => { raw += c; });
          resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(raw) }));
        });
        req.on('error', reject);
        if (body) req.write(JSON.stringify(body));
        req.end();
      });

      const s0 = await reqJson('GET', '/api/stylus/status');
      assert.strictEqual(s0.status, 200);
      assert.strictEqual(s0.data.ok, true);
      assert.strictEqual(s0.data.stylus.config.preset, 'ppt');

      const sc = await reqJson('POST', '/api/stylus/config', { preset: 'media', mirrorFlipMode: 'keycode' });
      assert.strictEqual(sc.status, 200);
      assert.strictEqual(sc.data.stylus.config.preset, 'media');
      assert.strictEqual(sc.data.stylus.config.mirrorFlipMode, 'keycode');

      const scon = await reqJson('POST', '/api/stylus/connect', { mac: '1C:11:2F:9B:47:9B' });
      assert.strictEqual(scon.status, 200);
      assert.strictEqual(scon.data.stylus.connected, true);

      const sdis = await reqJson('POST', '/api/stylus/disconnect');
      assert.strictEqual(sdis.status, 200);
      assert.strictEqual(sdis.data.stylus.connected, false);

      // Learn / ignore / learned CRUD / export / import routes
      const sln = await reqJson('POST', '/api/stylus/learn', { active: true });
      assert.strictEqual(sln.status, 200);
      assert.strictEqual(sln.data.stylus.learn.active, true);

      const sig = await reqJson('POST', '/api/stylus/learn/ignore', { charUuid: '165b0003-b5a3-f393-e0a9-e50e24dcca9e', hex: '01' });
      assert.strictEqual(sig.status, 200);
      assert.ok(sig.data.stylus.config.ignoredLearnPayloads.includes('165b0003-b5a3-f393-e0a9-e50e24dcca9e:01'));

      const lsave = await reqJson('POST', '/api/stylus/learned/save', {
        label: '新笔侧键',
        charUuid: '165b0005-b5a3-f393-e0a9-e50e24dcca9e',
        matchHex: '40',
        action: 'hotkey:CTRL+B',
      });
      assert.strictEqual(lsave.status, 200);
      assert.strictEqual(lsave.data.ok, true);
      assert.strictEqual(lsave.data.gesture.action, 'hotkey:CTRL+B');

      const lexp = await reqJson('GET', '/api/stylus/profile/export');
      assert.strictEqual(lexp.status, 200);
      assert.strictEqual(lexp.data.profile.learnedGestures.length, 1);

      const limp = await reqJson('POST', '/api/stylus/profile/import', { profile: lexp.data.profile });
      assert.strictEqual(limp.status, 200);
      assert.strictEqual(limp.data.importedCount, 1);

      const ldel = await reqJson('POST', '/api/stylus/learned/delete', { id: lsave.data.gesture.id });
      assert.strictEqual(ldel.status, 200);
      assert.strictEqual(ldel.data.stylus.learnedGestures.length, 0);

      // Extended overlay, hardware, app-rules endpoints & static overlay HTML
      const sov = await reqJson('POST', '/api/stylus/overlay', { mode: 'spotlight', timerRunning: true, spotlightRadius: 160 });
      assert.strictEqual(sov.status, 200);
      assert.strictEqual(sov.data.stylus.overlay.mode, 'spotlight');
      assert.strictEqual(sov.data.stylus.overlay.spotlightRadius, 160);

      const shw = await reqJson('POST', '/api/stylus/hardware', { motorMode: 2, pressureLevel: 4, imuSensitivity: 7 });
      assert.strictEqual(shw.status, 200);
      assert.strictEqual(shw.data.stylus.config.motorMode, 2);
      assert.strictEqual(shw.data.stylus.config.imuSensitivity, 7);

      const sar = await reqJson('POST', '/api/stylus/app-rules', {
        autoAppSwitchEnabled: true,
        appProfileRules: [{ process: 'powerpnt', preset: 'ppt', label: 'PPT' }],
      });
      assert.strictEqual(sar.status, 200);
      assert.strictEqual(sar.data.stylus.config.autoAppSwitchEnabled, true);
      assert.strictEqual(sar.data.stylus.config.appProfileRules.length, 1);

      const ovHtml = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/stylus-overlay.html`, (resp) => {
          let raw = '';
          resp.on('data', (c) => { raw += c; });
          resp.on('end', () => resolve({ status: resp.statusCode, raw }));
        }).on('error', reject);
      });
      assert.strictEqual(ovHtml.status, 200);
      assert.ok(ovHtml.raw.includes('laserDot') && ovHtml.raw.includes('spotlightMask') && ovHtml.raw.includes('timerPill'));

      // Demo mode HTTP endpoints
      const sdemo = await reqJson('POST', '/api/stylus/connect', { demo: true, demoModel: 'vivo_pencil3' });
      assert.strictEqual(sdemo.status, 200);
      assert.strictEqual(sdemo.data.stylus.isDemo, true);
      assert.strictEqual(sdemo.data.stylus.capabilities.supportsPressure, true);

      const ssim = await reqJson('POST', '/api/stylus/demo-simulate', { kind: 'pressure', code: 0x01 });
      assert.strictEqual(ssim.status, 200);
      assert.strictEqual(ssim.data.ok, true);
      assert.strictEqual(ssim.data.stylus.overlay.mode, 'laser');

      const sdemoExit = await reqJson('POST', '/api/stylus/disconnect');
      assert.strictEqual(sdemoExit.status, 200);
      assert.strictEqual(sdemoExit.data.stylus.isDemo, false);
    } finally {
      if (app.vivoStylus) app.vivoStylus.stop();
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. UI / Electron / Mirror preload wiring guards (dedicated 手写笔专区 page + fixed api() calls)
  const { DEFAULT_SIDEBAR_VISIBLE, DEFAULT_SIDEBAR_ORDER } = require('../src/app-prefs');
  assert.strictEqual(DEFAULT_SIDEBAR_VISIBLE.stylus, true);
  assert.ok(DEFAULT_SIDEBAR_ORDER.items.tools.includes('stylus'));
  assert.ok(indexHtml.includes('id="page-stylus"'));
  assert.ok(indexHtml.includes('data-page="stylus"'));
  assert.ok(indexHtml.includes('data-sidebar-key="stylus"'));
  assert.ok(indexHtml.includes('data-sidebar-toggle="stylus"'));
  assert.ok(indexHtml.includes('id="navStylusPageDot"'));
  assert.ok(indexHtml.includes('function renderStylusPage('));
  assert.ok(indexHtml.includes('function loadStylusStatus('));
  assert.ok(indexHtml.includes('id="stylusBleSection"'));
  assert.ok(indexHtml.includes('id="stylusControlSection"'));
  assert.ok(indexHtml.includes('id="stylusHotkeyCaptureBar"'));
  assert.ok(indexHtml.includes('id="btnStylusRec_btn1_single"'));
  assert.ok(indexHtml.includes('id="btnStylusRec_pinch_single"'));
  assert.ok(indexHtml.includes('id="btnStylusCapConfirm"'));
  assert.ok(indexHtml.includes('id="btnStylusCapUndo"'));
  assert.ok(indexHtml.includes('id="btnStylusCapClear"'));
  assert.ok(indexHtml.includes('label.lead { display: inline-flex; align-items: center;'));
  assert.ok(indexHtml.includes('function toggleStylusHotkeyCapture('));
  assert.ok(indexHtml.includes('function confirmStylusCapturedHotkey('));
  assert.ok(indexHtml.includes('function undoStylusCaptureLastKey('));
  assert.ok(indexHtml.includes('function mapKeyboardEventToStylusToken('));
  assert.ok(indexHtml.includes('id="stylusLearnCard"'));
  assert.ok(indexHtml.includes('id="btnStylusLearnToggle"'));
  assert.ok(indexHtml.includes('id="stylusLearnedList"'));
  assert.ok(indexHtml.includes('id="chkStylusScanAll"'));
  assert.ok(indexHtml.includes('id="stylusAppSwitchCard"'));
  assert.ok(indexHtml.includes('id="stylusOverlayCard"'));
  assert.ok(indexHtml.includes('id="stylusHardwareCard"'));
  assert.ok(indexHtml.includes('id="stylusConnectedPanel"'));
  assert.ok(indexHtml.includes('id="stylusAlertBanner"'));
  assert.ok(indexHtml.includes('id="stylusDiscoveryTitle"'));
  assert.ok(indexHtml.includes('id="stylusOtherDevicesDetails"'));
  assert.ok(indexHtml.includes('id="stylusDemoSelect"'));
  assert.ok(indexHtml.includes('id="btnStylusDemo"'));
  assert.ok(indexHtml.includes('id="stylusDemoSimBar"'));
  assert.ok(indexHtml.includes('function connectStylusDemo('));
  assert.ok(indexHtml.includes('function simulateStylusDemo('));
  assert.ok(indexHtml.includes('/api/stylus/demo-simulate'));
  assert.ok(indexHtml.includes("es.addEventListener('stylus-learn'"));
  assert.ok(indexHtml.includes('id="stylusMirrorSection"'));
  assert.ok(indexHtml.includes("es.addEventListener('stylus-status'"));
  assert.ok(indexHtml.includes("es.addEventListener('stylus-gesture'"));
  assert.ok(!/api\(\s*['"]\/api\/stylus\/[^'"]+['"]\s*,\s*\{/.test(indexHtml), 'stylus api() calls must pass method string, not fetch options object');
  assert.ok(!/api\(\s*['"]\/api\/adb\/stylus\/refresh['"]\s*,\s*\{/.test(indexHtml), 'adb stylus refresh api() call must pass method string, not fetch options object');
  assert.ok(mirrorPreload.includes('onStylusAction:'));
  assert.ok(mirrorHtml.includes('handleMirrorStylusAction'));
  assert.ok(mirrorHtml.includes('performStylusSwipe'));
  assert.ok(mainJs.includes('getFocusedMirrorSlot'));
  assert.ok(mainJs.includes('dispatchMirrorStylusAction'));
  assert.ok(mainJs.includes('thickFrame: false'));
  assert.ok(mainJs.includes("type: 'toolbar'"));
  assert.ok(mainJs.includes('showInactive'));
  assert.ok(mainJs.includes('stylusOverlayBoundsMode'));
  assert.ok(indexHtml.includes('hideStylusDemo'));
  assert.ok(indexHtml.includes('hideTwsDemo'));
  assert.ok(indexHtml.includes('id="stylusAdbOnlyBanner"'));
  assert.ok(indexHtml.includes('id="stylusPcOnlyControls"'));
  assert.ok(indexHtml.includes('stylus-pc-locked'));
  assert.ok(indexHtml.includes('isAdbOnlyStylus'));
  assert.ok(indexHtml.includes('function syncStylusBleSectionPlacement('));
  assert.ok(indexHtml.includes('_lastStylusBlePlacement'));
  const twsDiscoveryCardIdx = indexHtml.indexOf('id="twsDiscoveryCard"');
  const twsDiscoveryTitleIdx = indexHtml.indexOf('id="twsDiscoveryTitle"');
  const twsDiscoverBtnIdx = indexHtml.indexOf('id="btnTwsDiscover"');
  assert.ok(twsDiscoveryCardIdx > 0 && twsDiscoveryTitleIdx > twsDiscoveryCardIdx && twsDiscoverBtnIdx > twsDiscoveryTitleIdx, 'btnTwsDiscover should sit inside twsDiscoveryCard header right of twsDiscoveryTitle');
  assert.ok(twsDiscoverBtnIdx < indexHtml.indexOf('id="twsDeviceList"'), 'btnTwsDiscover should be inside twsDiscoveryCard .card-head');
  const stylusBleSectionIdx = indexHtml.indexOf('id="stylusBleSection"');
  const stylusDiscoveryTitleIdx = indexHtml.indexOf('id="stylusDiscoveryTitle"');
  const stylusBleScanBtnIdx = indexHtml.indexOf('id="btnStylusBleScan"');
  assert.ok(stylusBleSectionIdx > 0 && stylusDiscoveryTitleIdx > stylusBleSectionIdx && stylusBleScanBtnIdx > stylusDiscoveryTitleIdx, 'btnStylusBleScan should sit inside stylusBleSection header right of stylusDiscoveryTitle');
  assert.ok(stylusBleScanBtnIdx < indexHtml.indexOf('id="stylusBleDiscList"'), 'btnStylusBleScan should be inside stylusBleSection .card-head');
  assert.ok(indexHtml.includes('autoClipboardSync'), 'frontend must sync autoClipboardSync pref');
  assert.ok(indexHtml.includes('id="autoClipCheck" type="checkbox" checked'), '#autoClipCheck should default to checked');
  assert.ok(!indexHtml.includes('wrapAutoClip'), 'legacy frontend wrapAutoClip wrapper should be removed');
}

async function testRemotePcOption2ServiceIpcAndApi() {
  const net = require('net');
  const { EventEmitter } = require('events');
  const {
    RemotePcMaodunCipher,
    aesEncryptRemoteInfo,
    aesDecryptRemoteInfo,
    formatDeviceNo,
    NodeIpcPipeServer,
    VivoRemotePcService,
    VivoRemotePcDetector,
  } = require('../src/remote-pc');
  const { PROPRIETARY_RESOURCE_DIRS } = require('../scripts/pack-release');

  // 1. Crypto & formatting helpers
  const cipher = new RemotePcMaodunCipher();
  const encSample = cipher.encrypt('hello-remote-pc');
  assert.ok(typeof encSample === 'string' && encSample.length > 40);
  assert.strictEqual(cipher.decrypt(encSample), 'hello-remote-pc');

  const aesEnc = aesEncryptRemoteInfo('A1B2C3');
  assert.ok(/^[0-9a-f]+$/.test(aesEnc) && aesEnc.length >= 32);
  assert.strictEqual(aesDecryptRemoteInfo(aesEnc), 'A1B2C3');
  assert.strictEqual(formatDeviceNo('123456789'), '123 456 789');

  // 2. NodeIpcPipeServer \f-delimited framing round-trip on isolated pipe
  const uniquePipe = NodeIpcPipeServer.resolvePipePath({
    serverId: `vivoRemoteIpcTest_${process.pid}_${Date.now()}`,
  });
  const pipeSrv = new NodeIpcPipeServer({ pipePath: uniquePipe });
  await pipeSrv.start();
  try {
    const srvReceived = [];
    const srvConnected = new Promise((r) => pipeSrv.once('service-connect', r));
    pipeSrv.on('service-message', (data) => srvReceived.push(data));

    const cli = net.connect(uniquePipe);
    await new Promise((r, j) => {
      cli.once('connect', r);
      cli.once('error', j);
    });
    await srvConnected;

    const cliReceived = [];
    let cliBuf = '';
    cli.setEncoding('utf8');
    cli.on('data', (chunk) => {
      cliBuf += chunk;
      let i;
      while ((i = cliBuf.indexOf('\f')) !== -1) {
        cliReceived.push(JSON.parse(cliBuf.slice(0, i)));
        cliBuf = cliBuf.slice(i + 1);
      }
    });

    cli.write(`${JSON.stringify({ type: 'vivoRemoteService.message', data: { id: 'checkServiceAck', value: 'ok' } })}\f`);
    pipeSrv.sendToService('setAduioState', 1);
    await new Promise((r) => setTimeout(r, 80));

    assert.strictEqual(srvReceived.length, 1);
    assert.strictEqual(srvReceived[0].id, 'checkServiceAck');
    assert.strictEqual(cliReceived.length, 1);
    assert.strictEqual(cliReceived[0].type, 'vivoRemoteIpcServer.message');
    assert.strictEqual(cliReceived[0].data.id, 'setAduioState');
    assert.strictEqual(cliReceived[0].data.value, 1);
    cli.destroy();
  } finally {
    await pipeSrv.stop();
  }

  // 3. Full VivoRemotePcService lifecycle + 1002 token refresh retry + REST API routes
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-rc-opt2-'));
  const fakeDepends = path.join(tmpDir, 'depends');
  fs.mkdirSync(path.join(fakeDepends, 'x64'), { recursive: true });
  fs.writeFileSync(path.join(fakeDepends, 'vivo_remote_service.exe'), 'fake-exe');
  fs.writeFileSync(path.join(fakeDepends, 'x64', 'vivo_rtc.dll'), 'fake-rtc');
  fs.writeFileSync(path.join(fakeDepends, 'eXosip.dll'), 'fake-sip');

  let registCalls = 0;
  let refreshCalls = 0;
  let svcCipherRef = cipher;
  const mockHttp = async (urlStr) => {
    if (urlStr.includes('/remote-desk/v1/device/maodun/regist')) {
      registCalls += 1;
      return {
        statusCode: 200,
        json: {
          code: 0,
          data: {
            deviceNo: '987654321',
            deviceToken: `tok-${registCalls}`,
            priDeviceToken: `pri-${registCalls}`,
            tempPassword: svcCipherRef.encrypt(registCalls === 1 ? '111222' : '333444'),
          },
        },
      };
    }
    if (urlStr.includes('/remote-desk/v1/device/maodun/refreshTempPassword')) {
      refreshCalls += 1;
      if (refreshCalls === 1) {
        return { statusCode: 200, json: { code: 1002, msg: 'token expired' } };
      }
      return { statusCode: 200, json: { code: 0, data: { tempPassword: svcCipherRef.encrypt('555666') } } };
    }
    if (urlStr.includes('/remote-desk/v1/device/safety/setting')) {
      return { statusCode: 200, json: { code: 0, data: true } };
    }
    return { statusCode: 404, json: { code: -1, msg: 'not found' } };
  };

  class MockPipeServer extends EventEmitter {
    constructor() {
      super();
      this.sent = [];
      this.listening = false;
    }
    async start() {
      this.listening = true;
      return '\\\\.\\pipe\\mock-rc';
    }
    sendToService(id, value) {
      this.sent.push({ id, value });
      if (id === 'destroyApp') {
        setTimeout(() => this.emit('service-message', { id: 'destroyAppAck' }), 15);
      }
      return true;
    }
    async stop() {
      this.listening = false;
    }
  }

  let activePipe = null;
  let activeChild = null;
  const testDetector = new VivoRemotePcDetector({
    platform: 'win32',
    existsSync: () => false,
    queryRegistryFn: async () => [],
  });
  const svc = new VivoRemotePcService({
    detector: testDetector,
    dataDir: tmpDir,
    env: { VIVO_REMOTE_PC_DEPENDS_DIR: fakeDepends },
    httpRequestFn: mockHttp,
    pipeServerFactory: () => {
      activePipe = new MockPipeServer();
      return activePipe;
    },
    spawnFn: (exe, args) => {
      assert.strictEqual(exe, path.join(fakeDepends, 'vivo_remote_service.exe'));
      assert.ok(args[0].startsWith(`${fakeDepends}|`));
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.kill = () => {
        child.killed = true;
        child.exitCode = 0;
        child.emit('exit', 0, null);
      };
      activeChild = child;
      setTimeout(() => {
        activePipe.emit('service-connect');
        activePipe.emit('service-message', { id: 'checkServiceAck', value: svc.dataBasePath });
        activePipe.emit('service-message', { id: 'deviceReadyState', value: { type: 'updateState', value: 'success' } });
      }, 20);
      return child;
    },
  });
  svcCipherRef = svc._cipher;

  try {
    const startSt = await svc.start();
    assert.strictEqual(startSt.running, true);
    assert.strictEqual(startSt.dependsAvailable, true);
    assert.strictEqual(startSt.deviceNo, '987654321');
    assert.strictEqual(startSt.deviceNoFormatted, '987 654 321');
    assert.strictEqual(startSt.tempPassword, '111222');
    assert.strictEqual(registCalls, 1);
    assert.ok(fs.existsSync(path.join(svc.dataBasePath, 'vivocontrol', 'init.json')));
    assert.ok(fs.existsSync(path.join(svc.dataBasePath, 'init.json')));
    assert.ok(fs.existsSync(svc.configJsonPath));

    await new Promise((r) => setTimeout(r, 80));
    let st = await svc.getStatus();
    assert.strictEqual(st.ipcConnected, true);
    assert.strictEqual(st.ipcReady, true);
    assert.strictEqual(st.readyState, 'ready');
    assert.ok(activePipe.sent.some((m) => m.id === 'checkService'));
    assert.ok(!activePipe.sent.some((m) => m.id === 'setAduioState'), 'must not send setAduioState while idle');
    assert.ok(activePipe.sent.some((m) => m.id === 'deviceReadyStateAck'));

    // Simulate incoming remote control & live audio toggle while controlled
    activePipe.emit('service-message', {
      id: 'deviceReadyState',
      value: { type: 'controlled', value: JSON.stringify({ targetDeviceName: 'iQOO 13', targetDeviceNo: '100200300' }), connectionType: 1 },
    });
    st = await svc.getStatus();
    assert.strictEqual(st.readyState, 'controlled');
    assert.strictEqual(st.controlledBy.targetDeviceName, 'iQOO 13');

    // Update live config while controlled (exact setAduioState typo + integer vivoav_control codes 1/4)
    st = svc.updateConfig({ audioEnabled: false, autoLockScreen: true, verificationType: 3, customPassword: 'MySecret99' });
    assert.strictEqual(st.audioEnabled, false);
    assert.strictEqual(st.autoLockScreen, true);
    assert.strictEqual(st.verificationType, 3);
    assert.strictEqual(st.hasCustomPassword, true);
    assert.ok(activePipe.sent.some((m) => m.id === 'setAduioState' && m.value === 1));
    svc.updateConfig({ audioEnabled: true });
    assert.ok(activePipe.sent.some((m) => m.id === 'setAduioState' && m.value === 4));

    const disc = svc.disconnectSession();
    assert.strictEqual(disc.ok, true);
    assert.ok(activePipe.sent.some((m) => m.id === 'cancelRemoteControl'));

    activePipe.emit('service-message', { id: 'deviceReadyState', value: { type: 'stopControl', value: 'success' } });
    st = await svc.getStatus();
    assert.strictEqual(st.readyState, 'ready');
    assert.strictEqual(st.controlledBy, null);

    // Refresh password triggers 1002 re-registration retry
    const refSt = await svc.refreshTempPassword();
    assert.strictEqual(registCalls, 2);
    assert.strictEqual(refreshCalls, 2);
    assert.strictEqual(refSt.tempPassword, '555666');

    // Graceful stop sends destroyApp
    const stopSt = await svc.stop();
    assert.strictEqual(stopSt.running, false);
    assert.strictEqual(stopSt.readyState, 'stopped');
    assert.ok(activePipe.sent.some((m) => m.id === 'destroyApp'));
    assert.ok(activeChild);
  } finally {
    await svc.stop().catch(() => {});
  }

  // 4. REST API routes via createAppServer
  const app = createAppServer({
    remotePcOptions: {
      platform: 'win32',
      existsSync: () => false,
      queryRegistryFn: async () => [],
    },
    remotePcServiceOptions: {
      dataDir: tmpDir,
      env: { VIVO_REMOTE_PC_DEPENDS_DIR: fakeDepends },
      httpRequestFn: mockHttp,
      pipeServerFactory: () => new MockPipeServer(),
      spawnFn: () => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.killed = false;
        child.exitCode = null;
        child.kill = () => { child.killed = true; child.exitCode = 0; child.emit('exit', 0, null); };
        return child;
      },
    },
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  svcCipherRef = app.remotePcService._cipher;
  const port = app.server.address().port;
  const callApi = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  };
  try {
    const st1 = await callApi('GET', '/api/remote-pc/status');
    assert.strictEqual(st1.status, 200);
    assert.strictEqual(st1.data.dependsAvailable, true);
    const start1 = await callApi('POST', '/api/remote-pc/start', {});
    assert.strictEqual(start1.status, 200);
    assert.strictEqual(start1.data.running, true);
    const cfg1 = await callApi('POST', '/api/remote-pc/config', { audioEnabled: false, verificationType: 2 });
    assert.strictEqual(cfg1.status, 200);
    assert.strictEqual(cfg1.data.audioEnabled, false);
    assert.strictEqual(cfg1.data.verificationType, 2);
    const stop1 = await callApi('POST', '/api/remote-pc/stop', {});
    assert.strictEqual(stop1.status, 200);
    assert.strictEqual(stop1.data.running, false);
  } finally {
    await app.remotePcService.stop().catch(() => {});
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. UI & packaging guards
  assert.ok(PROPRIETARY_RESOURCE_DIRS.includes('vivoControl'), 'pack-release must exclude vivoControl in nobin builds');
  const { generateInnoScript } = require('../scripts/pack-installer');
  const issOut = generateInnoScript({
    appVersion: '1.3.6',
    tag: 'v1.3.6',
    sourceDir: 'C:\\tmp\\app',
    outputDir: 'C:\\tmp\\out',
    outputBaseName: 'test-setup',
    isFull: true,
  });
  assert.ok(issOut.includes("'vivo_remote_service'") || issOut.includes("''vivo_remote_service''"), 'installer script must stop vivo_remote_service');
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.ok(!indexHtml.includes('复用官方无头远控内核'), 'should not expose internal headless wording in UI');
  assert.ok(!indexHtml.includes('内置无头远控内核'), 'should not expose internal headless wording in sidebar tip');
  assert.ok(indexHtml.includes('.seg-label') && indexHtml.includes("truncSel = '.hero-name, .feature-label, .info-v, .device-name, .seg-label'"), 'segmented switcher should support ellipsis and overflow tooltip');
  assert.ok(!indexHtml.includes('nm.slice(0, 10)'), 'hero/files device switcher must not hard-truncate names at 10 chars');
  for (const needle of [
    'id="page-remote-pc"',
    'id="rcDeviceNo"',
    'id="rcTempPassword"',
    'id="rcToggleServiceBtn"',
    'id="rcLaunchLegacyBtn"',
    'id="navRemotePcDot"',
    'function refreshRemotePcPassword(',
    'function toggleRemotePcService(',
    'function disconnectRemotePcSession(',
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing Remote PC UI hook: ${needle}`);
  }
}

async function testServiceEarlyExitAndQrCloudFallback() {
  const { parseCandidateIps, isSameSubnet } = require('../src/qr-connect');
  const { EventEmitter } = require('events');

  // 1. parseCandidateIps prioritizes PC's /24 subnet over cellular/unrelated IPv4
  assert.strictEqual(isSameSubnet('192.168.6.215', '192.168.6.100', 3), true);
  assert.strictEqual(isSameSubnet('10.23.199.165', '192.168.6.100', 3), false);
  assert.deepStrictEqual(
    parseCandidateIps('10.23.199.165,192.168.6.215,fe80::1', ['192.168.6.100']),
    ['192.168.6.215', '10.23.199.165', 'fe80::1']
  );

  // 2. Unregistered vivoesService_x64.exe exiting immediately -> needsElevation + SCM register hint
  const tmpSvcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-svc-exit-'));
  const fakeExe = path.join(tmpSvcDir, 'vivoesService_x64.exe');
  // A minimal node script isn't executable on Win32, so test with node.exe exiting immediately via stubbed exePath
  fs.writeFileSync(fakeExe, 'stub');
  try {
    let online = false;
    const bridge = {
      baseUrl: 'http://127.0.0.1:9197/',
      queryAdapter: async () => (online ? { available: true, serviceReachable: true } : { available: false, serviceReachable: false, error: 'refused' }),
      sendAccountChange: async () => {},
    };
    const mgr = new VivoEsServiceManager(fakeExe);
    mgr._execSc = async () => ({ ok: false, code: 1060, stdout: '', stderr: 'The specified service does not exist', message: '' });

    // 2a. Stale binPath repair when service IS installed
    const mgrRepair = new VivoEsServiceManager(fakeExe);
    mgrRepair._execSc = async (args) => {
      if (args[0] === 'query') return { ok: true, code: 0, stdout: 'SERVICE_NAME: vivoesService\nSTATE: 1 STOPPED\n', stderr: '', message: '' };
      if (args[0] === 'qc') return { ok: true, code: 0, stdout: 'BINARY_PATH_NAME : "Z:\\nonexistent_old_pcsuite\\vivoesService_x64.exe"\n', stderr: '', message: '' };
      return { ok: false, code: 2, stdout: '', stderr: 'cannot find file', message: '' };
    };
    const repNoElev = await mgrRepair.ensureRunning(bridge, { allowElevation: false });
    assert.strictEqual(repNoElev.running, false);
    assert.strictEqual(repNoElev.needsElevation, true);
    assert.strictEqual(mgrRepair.serviceBinPathMissing, true);
    assert.ok(repNoElev.error.includes('已失效'));

    let capturedRepairOpts = null;
    mgrRepair._startElevated = async (opts) => {
      capturedRepairOpts = opts;
      online = true;
      return { ok: true, canceled: false };
    };
    const repOk = await mgrRepair.ensureRunning(bridge, { allowElevation: true, setAutoStart: true });
    assert.strictEqual(repOk.running, true);
    assert.strictEqual(capturedRepairOpts.useWindowsService, true);
    assert.strictEqual(capturedRepairOpts.repairBinPath, true);

    // 2b. Unregistered service where spawned vivoesService_x64.exe exits immediately -> needsElevation: true + SCM register hint
    online = false;
    const mgrExit = new VivoEsServiceManager(fakeExe, {
      spawnFn: () => {
        const fakeChild = new EventEmitter();
        fakeChild.pid = 4321;
        fakeChild.killed = false;
        fakeChild.kill = () => { fakeChild.killed = true; };
        setTimeout(() => fakeChild.emit('exit', 0, null), 10);
        return fakeChild;
      },
    });
    mgrExit._execSc = async () => ({ ok: false, code: 1060, stdout: '', stderr: '1060', message: '' });
    const resExit = await mgrExit.ensureRunning(bridge, { allowElevation: false });
    assert.strictEqual(resExit.running, false);
    assert.strictEqual(resExit.needsElevation, true);
    assert.ok(resExit.error.includes('Windows 系统服务') && resExit.error.includes('管理员授权启动'));

    let capturedCreateOpts = null;
    mgrExit._startElevated = async (opts) => {
      capturedCreateOpts = opts;
      online = true;
      return { ok: true, canceled: false };
    };
    const resCreateOk = await mgrExit.ensureRunning(bridge, { allowElevation: true, setAutoStart: true });
    assert.strictEqual(resCreateOk.running, true);
    assert.strictEqual(capturedCreateOpts.useWindowsService, false);
    assert.strictEqual(capturedCreateOpts.setAutoStart, true);
  } finally {
    fs.rmSync(tmpSvcDir, { recursive: true, force: true });
  }

  // 3. QR scan in logged-in mode falls back to cloudManager when 10380 direct LAN fails
  const mockQr = new EventEmitter();
  mockQr.cancel = () => {};
  mockQr.status = 'idle';
  const mockAcct = {
    account: { openId: 'oid-qr-1', token: 'tok-qr-1', nickName: 'TestUser' },
    getRawAccount: () => ({ openId: 'oid-qr-1', token: 'tok-qr-1' }),
    getPublicAccount: () => ({ loggedIn: true, openId: 'oid-qr-1', nickName: 'TestUser' }),
    refreshProfile: async () => ({ updated: false }),
  };
  let cloudConnectedCid = '';
  const mockCloud = new EventEmitter();
  mockCloud.wsConnected = true;
  mockCloud.remoteDeviceIds = ['cloud-dev-x300'];
  mockCloud.knownDevices = new Map([
    ['cloud-dev-x300', { cloudDeviceId: 'cloud-dev-x300', mobileDeviceId: 'ble-x300', deviceName: 'vivo X300 Pro', deviceType: 'phone' }],
  ]);
  mockCloud.peers = new Map();
  mockCloud.connectWs = async () => {};
  mockCloud.queryConnectedDevices = async () => ['cloud-dev-x300'];
  mockCloud.connectDevice = async (cid, opts) => {
    cloudConnectedCid = cid;
    return { cloudDeviceId: cid, deviceName: opts.deviceName, deviceType: opts.deviceType };
  };
  mockCloud.getStatus = () => ({ wsConnected: true, peers: [], knownDevices: [] });
  mockCloud.disconnectWs = () => {};

  const app = createAppServer({
    qrConnect: mockQr,
    accountManager: mockAcct,
    cloudManager: mockCloud,
  });
  try {
    // Force passive connector failure immediately
    const phoneConn = app.registry.get('phone');
    if (phoneConn) {
      phoneConn.connect = async () => { throw new Error('socket hang up'); };
    }
    mockQr.emit('scanned', {
      sid: 'sid-test',
      ip: '10.23.199.165',
      ips: ['10.23.199.165'],
      deviceName: 'vivo X300 Pro',
      deviceType: 'phone',
      bleId: 'ble-x300',
      token: 'tok-1',
    });
    await new Promise((r) => setTimeout(r, 120));
    assert.strictEqual(cloudConnectedCid, 'cloud-dev-x300', 'QR scan must fall back to cloudManager when LAN 10380 fails in logged-in mode');
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }

  // 4. Single-line expandable logs & log export endpoints + Settings About button
  const tmpLogDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-log-exp-'));
  let dialogReturnPath = path.join(tmpLogDir, 'exported-test.log');
  const logApp = createAppServer({
    onSaveFileDialog: async () => dialogReturnPath,
  });
  await new Promise((r) => logApp.server.listen(0, '127.0.0.1', r));
  const logPort = logApp.server.address().port;
  try {
    const getRes = await fetch(`http://127.0.0.1:${logPort}/api/logs/export`);
    assert.strictEqual(getRes.status, 200);
    assert.ok((getRes.headers.get('content-type') || '').includes('text/plain'));
    assert.ok((getRes.headers.get('content-disposition') || '').includes('attachment;'));
    const txt = await getRes.text();
    assert.ok(txt.includes('vivo 轻连 运行诊断日志'));
    assert.ok(txt.includes('vivoesService:'));

    const postSave = await fetch(`http://127.0.0.1:${logPort}/api/logs/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ choosePath: true }),
    });
    const saveJson = await postSave.json();
    assert.strictEqual(postSave.status, 200);
    assert.strictEqual(saveJson.ok, true);
    assert.strictEqual(saveJson.filePath, dialogReturnPath);
    assert.ok(fs.existsSync(dialogReturnPath));
    assert.ok(fs.readFileSync(dialogReturnPath, 'utf8').includes('vivo 轻连 运行诊断日志'));

    dialogReturnPath = '';
    const postCancel = await fetch(`http://127.0.0.1:${logPort}/api/logs/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ choosePath: true }),
    });
    const cancelJson = await postCancel.json();
    assert.strictEqual(cancelJson.ok, false);
    assert.strictEqual(cancelJson.canceled, true);
  } finally {
    await logApp.callbackServer.stop();
    if (typeof logApp.server.closeAllConnections === 'function') logApp.server.closeAllConnections();
    await new Promise((r) => logApp.server.close(r));
    fs.rmSync(tmpLogDir, { recursive: true, force: true });
  }

  const idxHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.ok(idxHtml.includes('.log-line.expanded'));
  assert.ok(idxHtml.includes('id="btnExportLogsAbout"'));
  assert.ok(idxHtml.includes('id="btnExportLogsPage"'));
  assert.ok(idxHtml.includes('async function exportAppLogs('));
  assert.ok(/\.seg::before\s*\{[^}]*z-index:\s*2/.test(idxHtml), '.seg::before must sit above active button fill for uniform border/glow');
  const aboutStart = idxHtml.indexOf('data-settings-cat="about"');
  assert.ok(aboutStart > 0 && idxHtml.indexOf('id="btnExportLogsAbout"', aboutStart) > aboutStart);
}

async function testOfficialPcsuiteUninstallAndNobinDiagnostics() {
  const { buildComponentHealthSummary } = require('../src/server');
  const { CameraShareManager } = require('../src/camera-share');
  const { buildSetupComponentsScript, buildReleaseReadmeText } = require('../scripts/pack-release');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-nobin-diag-'));
  try {
    const fakeExe = path.join(tmpDir, 'vivoesService_x64.exe');
    const missingExe = path.join(tmpDir, 'missing', 'vivoesService_x64.exe');
    const mockBridge = {
      baseUrl: 'http://127.0.0.1:9197',
      queryAdapter: async () => ({ available: false, serviceReachable: false, error: 'down' }),
    };

    // 1. serviceInstalled && serviceBinPathMissing && !bundledAvailable => no UAC loop
    const svcMissing = new VivoEsServiceManager(missingExe);
    svcMissing._queryWindowsService = async () => ({
      installed: true,
      running: false,
      raw: '',
      binPath: 'C:\\deleted\\pcsuite\\vivoesService_x64.exe',
      binPathMissing: true,
    });
    svcMissing._tryStartWindowsService = async () => ({
      attempted: true,
      ok: false,
      accessDenied: true,
      binPathMissing: true,
      error: '系统服务 vivoesService 指向的原路径已失效',
    });
    const r1 = await svcMissing.ensureRunning(mockBridge, { allowElevation: false });
    assert.strictEqual(r1.running, false);
    assert.strictEqual(r1.needsElevation, false, 'Must not trigger UAC loop when local vivoesService_x64.exe is missing');
    assert.strictEqual(svcMissing.getStatus().serviceBinPathMissing, true);
    assert.strictEqual(svcMissing.getStatus().serviceBinPath, 'C:\\deleted\\pcsuite\\vivoesService_x64.exe');
    assert.ok(r1.error.includes('setup-components.ps1'), 'Error message must guide user to setup-components.ps1');

    // 2. serviceInstalled && serviceBinPathMissing && bundledAvailable => offer UAC repair
    fs.writeFileSync(fakeExe, 'MZ');
    const svcRepairable = new VivoEsServiceManager(fakeExe);
    svcRepairable._queryWindowsService = async () => ({
      installed: true,
      running: false,
      raw: '',
      binPath: 'C:\\deleted\\pcsuite\\vivoesService_x64.exe',
      binPathMissing: true,
    });
    svcRepairable._tryStartWindowsService = async () => ({
      attempted: true,
      ok: false,
      accessDenied: true,
      binPathMissing: true,
      error: '系统服务 vivoesService 指向的原路径已失效',
    });
    const r2 = await svcRepairable.ensureRunning(mockBridge, { allowElevation: false });
    assert.strictEqual(r2.running, false);
    assert.strictEqual(r2.needsElevation, true, 'Must offer UAC repair when local vivoesService_x64.exe exists');
    assert.strictEqual(svcRepairable.getStatus().serviceBinPathMissing, true);
    assert.ok(r2.error.includes('自动修复'));

    // 3. CameraShareManager detects stale InprocServer32 registration when DLL deleted
    const cam = new CameraShareManager({ exePath: fakeExe, configPath: path.join(tmpDir, 'cam.json'), pcsuiteConfigPath: '' });
    const origExecFile = require('child_process').execFile;
    if (process.platform === 'win32') {
      cam._queryRegisteredFilterDllEntries = async () => [
        { key: 'HKLM\\SOFTWARE\\Classes\\CLSID\\...\\InprocServer32', path: path.join(tmpDir, 'deleted-Filters.dll'), exists: false },
      ];
      // Stub reg query via temporary child_process.execFile patch
      const cp = require('child_process');
      cp.execFile = (file, args, opts, cb) => {
        if (file === 'reg' && Array.isArray(args) && args.includes('FriendlyName')) {
          cb(null, '    FriendlyName    REG_SZ    vivo办公套件摄像头\r\n', '');
          return;
        }
        return origExecFile(file, args, opts, cb);
      };
      try {
        const camCheck = await cam.checkVirtualCameraInstalled({ force: true });
        assert.strictEqual(camCheck.installed, false);
        assert.strictEqual(camCheck.driverPathMissing, true);
        assert.strictEqual(cam.getStatus().driverPathMissing, true);
        assert.ok(cam.getStatus().staleDriverPath.includes('deleted-Filters.dll'));
      } finally {
        cp.execFile = origExecFile;
      }
    }

    // 4. buildComponentHealthSummary covers all 5 states
    const allPresent = {
      serviceStatus: { bundledAvailable: true, running: true, serviceBinPathMissing: false },
      esStatus: { available: true },
      adbPath: 'C:\\ok\\adb.exe',
      screenMirrorExePath: 'C:\\ok\\vivoScreen.exe',
      extScreenExePath: 'C:\\ok\\VivoExtScreen.exe',
      keyMouseExePath: 'C:\\ok\\vivorelay.exe',
      pcModeExePath: 'C:\\ok\\PCMode.exe',
      cameraShareStatus: { available: true, driverPathMissing: false },
      remotePcStatus: { dependsAvailable: true },
      vdfsStatus: { available: true },
      existsSyncFn: (p) => String(p).startsWith('C:\\ok\\'),
    };
    assert.strictEqual(buildComponentHealthSummary(allPresent).state, 'ok');

    const staleCam = buildComponentHealthSummary({
      ...allPresent,
      cameraShareStatus: { available: true, driverPathMissing: true },
    });
    assert.strictEqual(staleCam.state, 'stale_camera_driver');
    assert.strictEqual(staleCam.severity, 'info');

    const staleSvc = buildComponentHealthSummary({
      ...allPresent,
      serviceStatus: { bundledAvailable: true, running: false, serviceBinPathMissing: true },
      esStatus: { available: false },
    });
    assert.strictEqual(staleSvc.state, 'stale_service_repairable');
    assert.strictEqual(staleSvc.severity, 'warn');

    const unsyncedNobin = buildComponentHealthSummary({
      ...allPresent,
      isNobinPackage: true,
      serviceStatus: { bundledAvailable: false, running: true, serviceBinPathMissing: false },
      esStatus: { available: true },
      screenMirrorExePath: '',
    });
    assert.strictEqual(unsyncedNobin.state, 'unsynced_nobin_relying_on_official');
    assert.strictEqual(unsyncedNobin.severity, 'warn');
    assert.ok(unsyncedNobin.missingCore.some((x) => x.key === 'vivoesService'));
    assert.ok(unsyncedNobin.missingCore.some((x) => x.key === 'vivoScreen'));

    const missingAfterUninstall = buildComponentHealthSummary({
      ...allPresent,
      isNobinPackage: true,
      serviceStatus: { bundledAvailable: false, running: false, serviceBinPathMissing: true },
      esStatus: { available: false },
      adbPath: 'adb',
      screenMirrorExePath: '',
    });
    assert.strictEqual(missingAfterUninstall.state, 'missing_after_uninstall');
    assert.strictEqual(missingAfterUninstall.severity, 'error');
    assert.ok(missingAfterUninstall.solutions.length >= 2);

    // 5. Release script and README contain uninstall official pcsuite guidance
    const setupScript = buildSetupComponentsScript();
    const readmeText = buildReleaseReadmeText('v1.3.6');
    assert.ok(setupScript.includes('卸载官方 vivo 办公套件注意事项'));
    assert.ok(setupScript.includes('管理员授权启动（设为自启）'));
    assert.ok(readmeText.includes('卸载官方套件注意事项'));
    assert.ok(readmeText.includes('setup-components.ps1'));
    assert.ok(readmeText.includes('WebDAV'));

    // 6. UI contains componentWarnBanner, renderComponentHealth, and aboutComponentHealthText
    const idxHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(idxHtml.includes('id="componentWarnBanner"'));
    assert.ok(idxHtml.includes('function renderComponentHealth('));
    assert.ok(idxHtml.includes('id="aboutComponentHealthText"'));
    assert.ok(idxHtml.includes('/api/app/reveal-setup-script'));

    // 7. Recorder source badge keeps rounded corners and ellipsis truncation
    assert.ok(/\.tag\.rec-src-tag\s*\{[^}]*display:\s*inline-block[^}]*max-width:\s*100%[^}]*border-radius:\s*999px[^}]*text-overflow:\s*ellipsis/s.test(idxHtml));
    assert.ok(idxHtml.includes('class="tag rec-src-tag"'));
    assert.ok(!idxHtml.includes('max-width:136px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; display:inline-flex;'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testMdnsRebootAutoReconnectAndHardwareIdMatch() {
  const {
    extractHardwareIdFromMdnsName,
    getMdnsIpv4Interfaces,
    MdnsAdbWatcher,
    extractMdnsConnectServices,
  } = require('../src/adb-manager');

  const filteredIfaces = getMdnsIpv4Interfaces({
    Meta: [{ family: 'IPv4', internal: false, address: '198.18.0.1' }],
    Apipa: [{ family: 'IPv4', internal: false, address: '169.254.1.2' }],
    Loopback: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    Ethernet: [{ family: 'IPv4', internal: false, address: '192.168.6.219' }],
    WLAN: [{ family: 'IPv4', internal: false, address: '10.23.221.61' }],
  });
  assert.deepStrictEqual(filteredIfaces, ['192.168.6.219', '10.23.221.61']);

  const encodeDnsName = (name) => {
    const parts = String(name).replace(/\.$/, '').split('.');
    const bufs = [];
    for (const p of parts) {
      const b = Buffer.from(p, 'utf8');
      bufs.push(Buffer.from([b.length]), b);
    }
    bufs.push(Buffer.from([0]));
    return Buffer.concat(bufs);
  };
  const buildMdnsPacket = ({ instance, host, ip, port }) => {
    const header = Buffer.alloc(12);
    header.writeUInt16BE(0x8400, 2); // response
    header.writeUInt16BE(3, 6); // 3 answer records
    const svcType = encodeDnsName('_adb-tls-connect._tcp.local');
    const instName = encodeDnsName(`${instance}._adb-tls-connect._tcp.local`);
    const hostName = encodeDnsName(host);
    const rrHeader = (nameBuf, type, rdlen) => {
      const h = Buffer.alloc(10);
      h.writeUInt16BE(type, 0);
      h.writeUInt16BE(1, 2);
      h.writeUInt32BE(120, 4);
      h.writeUInt16BE(rdlen, 8);
      return Buffer.concat([nameBuf, h]);
    };
    const ptrRr = Buffer.concat([rrHeader(svcType, 12, instName.length), instName]);
    const srvData = Buffer.alloc(6);
    srvData.writeUInt16BE(port, 4);
    const srvRr = Buffer.concat([rrHeader(instName, 33, srvData.length + hostName.length), srvData, hostName]);
    const ipBytes = Buffer.from(ip.split('.').map((n) => Number(n)));
    const aRr = Buffer.concat([rrHeader(hostName, 1, 4), ipBytes]);
    return Buffer.concat([header, ptrRr, srvRr, aRr]);
  };

  // 1. Hardware ID extraction across helpers
  assert.strictEqual(extractHardwareIdFromMdnsName('adb-10AD99123456-ab12CD'), '10AD99123456');
  assert.strictEqual(extractHardwareIdFromMdnsName('adb-10AD99123456-ab12CD._adb-tls-connect._tcp.local'), '10AD99123456');
  assert.strictEqual(extractHardwareIdFromMdnsName('adb-SN-998877-xyz123'), 'SN-998877');
  assert.strictEqual(extractHardwareIdFromMdnsName('custom-device'), '');

  const parsedLines = parseAdbMdnsServices(
    'List of discovered mdns services\nadb-10AD99123456-ab12CD\t_adb-tls-connect._tcp.\t192.168.1.99:41234\n'
  );
  assert.strictEqual(parsedLines.length, 1);
  assert.strictEqual(parsedLines[0].hardwareId, '10AD99123456');

  const extracted = extractMdnsConnectServices([
    { type: 'PTR', name: '_adb-tls-connect._tcp.local', ptr: 'adb-HW998877-zz1122._adb-tls-connect._tcp.local' },
    { type: 'SRV', name: 'adb-HW998877-zz1122._adb-tls-connect._tcp.local', port: 43210, target: 'phone.local' },
    { type: 'A', name: 'phone.local', ip: '192.168.2.55' },
  ]);
  assert.strictEqual(extracted.length, 1);
  assert.strictEqual(extracted[0].hardwareId, 'HW998877');
  assert.strictEqual(extracted[0].serial, '192.168.2.55:43210');

  // 2. MdnsAdbWatcher._handleMessage binary packet parsing & cooldown dedup
  const watcher = new MdnsAdbWatcher({ emitCooldownMs: 60000 });
  const emitted = [];
  watcher.on('service', (s) => emitted.push(s));
  const pkt = buildMdnsPacket({
    instance: 'adb-HWREBOOT01-k9m2',
    host: 'vivo-x300.local',
    ip: '192.168.10.222',
    port: 39876,
  });
  const e1 = watcher._handleMessage(pkt, { address: '192.168.10.222' });
  const e2 = watcher._handleMessage(pkt, { address: '192.168.10.222' });
  assert.strictEqual(e1.length, 1);
  assert.strictEqual(e2.length, 0, 'Duplicate packet inside cooldown must not re-emit');
  assert.strictEqual(emitted.length, 1);
  assert.strictEqual(emitted[0].serial, '192.168.10.222:39876');
  assert.strictEqual(emitted[0].hardwareId, 'HWREBOOT01');
  watcher.stop();

  // 3. Server integration: saved device rebooted with new IP & port, slot rebind, guards & hint SSE
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-mdns-reboot-'));
  const prefsPath = path.join(tmpDir, 'prefs.json');
  const savedPath = path.join(tmpDir, 'saved.json');
  const connectedSerials = [];
  const disconnectedSerials = [];
  let liveDevices = [];

  const mockWatcher = new EventEmitter();
  mockWatcher.getKnownServices = () => [];
  mockWatcher.sendQuery = () => true;
  mockWatcher.stop = () => {};

  const app = createAppServer({
    callbackPort: 0,
    appPrefsPath: prefsPath,
    savedDevicesPath: savedPath,
    mdnsWatcher: mockWatcher,
    enableMdnsWatcher: false,
  });

  // Stub adbManager methods cleanly
  app.adbManager.listMdnsConnectServices = async () => [];
  app.adbManager.connectWireless = async (ip, port) => {
    const serial = `${ip}:${port}`;
    connectedSerials.push(serial);
    liveDevices = [
      {
        serial,
        state: 'device',
        transport: 'wireless',
        hardwareId: 'HWREBOOT01',
        deviceType: 'phone',
        model: 'vivo X300 Pro',
        brand: 'vivo',
        brandLabel: 'vivo',
        isVivoBrand: true,
        pcsuiteInstalled: true,
        wlanIp: ip,
      },
    ];
    return { serial };
  };
  app.adbManager.disconnectWireless = async (serial) => {
    disconnectedSerials.push(serial);
    liveDevices = liveDevices.filter((d) => d.serial !== serial);
    return { ok: true };
  };
  app.adbManager.listDevices = async () => liveDevices;
  app.adbManager.queryDeviceInfo = async (serial) => ({
    serial,
    hardwareId: 'HWREBOOT01',
    deviceType: 'phone',
    mobileDeviceName: 'vivo X300 Pro',
    wlanIp: serial.split(':')[0],
    batteryLevel: 88,
    batteryCharging: false,
  });

  const phoneConn = app.connectors.phone;
  const origConnect = phoneConn.connect.bind(phoneConn);
  phoneConn.connect = async (opts) => {
    if (opts && opts.mode === 'adb') {
      phoneConn.status = 'connected';
      phoneConn.mode = 'adb';
      phoneConn.serial = opts.serial;
      phoneConn.hardwareId = 'HWREBOOT01';
      phoneConn.ip = opts.serial.split(':')[0];
      phoneConn.deviceType = 'phone';
      phoneConn.deviceInfo = {
        mobileDeviceName: 'vivo X300 Pro',
        hardwareId: 'HWREBOOT01',
        deviceType: 'phone',
        wlanIp: phoneConn.ip,
      };
      return phoneConn.getSnapshot();
    }
    return origConnect(opts);
  };

  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  // Capture SSE wireless-adb-hint
  let sseRaw = '';
  const sseReq = http.get(`http://127.0.0.1:${port}/api/events`, (res) => {
    res.on('data', (chunk) => { sseRaw += chunk.toString('utf8'); });
  });
  await new Promise((r) => setTimeout(r, 80));

  try {
    // Seed saved device with OLD IP and OLD port
    app.savedDevices.recordConnected(
      {
        status: 'connected',
        mode: 'adb',
        serial: '192.168.10.101:31111',
        hardwareId: 'HWREBOOT01',
        ip: '192.168.10.101',
        deviceType: 'phone',
        deviceInfo: {
          mobileDeviceName: 'vivo X300 Pro',
          hardwareId: 'HWREBOOT01',
          deviceType: 'phone',
          wlanIp: '192.168.10.101',
        },
      },
      { adbBinding: { hardwareId: 'HWREBOOT01', serial: '192.168.10.101:31111', wirelessSerial: '192.168.10.101:31111', transport: 'wireless' } }
    );

    // 3a. Guard: autoWirelessAdb=false must skip auto-reconnect
    await new Promise((resolve) => {
      const data = Buffer.from(JSON.stringify({ autoWirelessAdb: false }));
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/api/app/prefs', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } },
        (res) => { res.resume(); res.on('end', resolve); }
      );
      req.write(data);
      req.end();
    });
    const skippedDisabled = await app.handleDiscoveredMdnsService({
      name: 'adb-HWREBOOT01-r1',
      ip: '192.168.10.222',
      port: 44444,
      serial: '192.168.10.222:44444',
      hardwareId: 'HWREBOOT01',
    });
    assert.strictEqual(skippedDisabled.reason, 'disabled');
    assert.strictEqual(connectedSerials.length, 0);

    // Re-enable autoWirelessAdb
    await new Promise((resolve) => {
      const data = Buffer.from(JSON.stringify({ autoWirelessAdb: true }));
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/api/app/prefs', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } },
        (res) => { res.resume(); res.on('end', resolve); }
      );
      req.write(data);
      req.end();
    });

    // 3b. Saved device offline after reboot (NEW IP & NEW port) -> auto reconnect + stale cleanup + saved update
    const rSaved = await app.handleDiscoveredMdnsService({
      name: 'adb-HWREBOOT01-r2',
      ip: '192.168.10.222',
      port: 44444,
      serial: '192.168.10.222:44444',
      hardwareId: 'HWREBOOT01',
    });
    assert.strictEqual(rSaved.ok, true);
    assert.strictEqual(rSaved.path, 'saved-reconnect');
    assert.strictEqual(rSaved.serial, '192.168.10.222:44444');
    assert.ok(disconnectedSerials.includes('192.168.10.101:31111'), 'Old wireless serial must be cleaned up');
    const updatedSaved = app.savedDevices.list().find((d) => d.hardwareId === 'HWREBOOT01');
    assert.strictEqual(updatedSaved.wlanIp, '192.168.10.222');
    assert.strictEqual(updatedSaved.wirelessSerial, '192.168.10.222:44444');

    // 3c. Already-connected 10380 slot rebinds onto new IP/port without duplicate slot
    liveDevices = [];
    app.adbBindings.delete('phone');
    phoneConn.status = 'connected';
    phoneConn.mode = 'lan';
    phoneConn.ip = '192.168.10.233';
    phoneConn.hardwareId = 'HWREBOOT01';
    phoneConn.deviceInfo = { mobileDeviceName: 'vivo X300 Pro', hardwareId: 'HWREBOOT01', deviceType: 'phone', wlanIp: '192.168.10.233' };
    const rRebind = await app.handleDiscoveredMdnsService({
      name: 'adb-HWREBOOT01-r3',
      ip: '192.168.10.233',
      port: 45555,
      serial: '192.168.10.233:45555',
      hardwareId: 'HWREBOOT01',
    });
    assert.strictEqual(rRebind.ok, true);
    assert.strictEqual(rRebind.path, 'slot-rebind');
    assert.strictEqual(rRebind.slot, 'phone');
    assert.strictEqual(app.adbBindings.get('phone').wirelessSerial, '192.168.10.233:45555');

    // 3d. 10380 connected with NO mDNS broadcast emits wireless-adb-hint once (kind: not-found)
    liveDevices = [];
    app.adbBindings.delete('phone');
    app.adbManager.connectWireless = async () => { throw new Error('ECONNREFUSED'); };
    await app.autoConnectWirelessAdbForSlot('phone', phoneConn, { force: false, bypassThrottle: true });
    await app.autoConnectWirelessAdbForSlot('phone', phoneConn, { force: false, bypassThrottle: true });
    await new Promise((r) => setTimeout(r, 80));
    const hintCount = (sseRaw.match(/event:\s*wireless-adb-hint/g) || []).length;
    assert.strictEqual(hintCount, 1, 'wireless-adb-hint must be emitted once per connection session');

    // 3d-2. When mDNS DOES discover a port but connectWireless fails (TLS unpaired), emit unpaired hint
    sseRaw = '';
    app.adbManager.listMdnsConnectServices = async () => [
      {
        name: 'adb-HWREBOOT01-r9',
        serviceType: '_adb-tls-connect._tcp',
        ip: '192.168.10.233',
        port: 49999,
        serial: '192.168.10.233:49999',
        hardwareId: 'HWREBOOT01',
      },
    ];
    await app.autoConnectWirelessAdbForSlot('phone', phoneConn, { force: false, bypassThrottle: true });
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(sseRaw.includes('"kind":"unpaired"'), 'Must emit unpaired hint when mDNS port exists but TLS handshake fails');
    assert.ok(sseRaw.includes('配对码'), 'Unpaired hint must instruct user to pair with pairing code');
    assert.ok(!sseRaw.includes('未发现无线调试端口'), 'Must NOT falsely say not found when mDNS discovered a port');

    // 3e. Guard: autoConnectSuspended blocks passive mDNS reconnect
    await new Promise((resolve) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: '/api/app/command/disconnect-all', method: 'POST' }, (res) => {
        res.resume();
        res.on('end', resolve);
      });
      req.end();
    });
    const skippedSusp = await app.handleDiscoveredMdnsService({
      name: 'adb-HWREBOOT01-r4',
      ip: '192.168.10.244',
      port: 46666,
      serial: '192.168.10.244:46666',
      hardwareId: 'HWREBOOT01',
    });
    assert.strictEqual(skippedSusp.reason, 'auto-connect-suspended');

    // 3f. UI SSE listener exists and does not duplicate backend pushLog
    const idxHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const hintIdx = idxHtml.indexOf("es.addEventListener('wireless-adb-hint'");
    assert.ok(hintIdx > 0);
    const hintBlock = idxHtml.slice(hintIdx, hintIdx + 420);
    assert.ok(hintBlock.includes('showToast('));
    assert.ok(!hintBlock.includes('appendLog('), 'wireless-adb-hint listener must not duplicate backend pushLog');
    assert.ok(!idxHtml.includes('存储：已用 ${formatBytes(used)}'), 'heroStorage must not duplicate storage/battery text');
  } finally {
    sseReq.destroy();
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testCodeReviewBatch1Fixes() {
  const rootDir = path.join(__dirname, '..');
  const { AiAssistantService } = require('../src/ai-assistant');
  const { searchLocalCaches } = require('../src/global-search');
  const { buildContentDisposition } = require('../src/note-export');

  // 1. public/index.html: zero broken toast() calls and safe webview attributes
  const idxHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  assert.strictEqual((idxHtml.match(/\btoast\(/g) || []).length, 0, 'Stylus must not call undefined toast()');
  assert.ok(idxHtml.includes('function showStylusToast('));
  assert.ok(!idxHtml.includes("setAttribute('nodeintegration', 'false')"), 'Must not use boolean nodeintegration attribute');
  assert.ok(idxHtml.includes("setAttribute('webpreferences', 'contextIsolation=yes,nodeIntegration=no,sandbox=yes')"));

  // 2. electron/main.js: will-attach-webview guard
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  assert.ok(mainJs.includes("contents.on('will-attach-webview'"));
  assert.ok(mainJs.includes('webPreferences.sandbox = true'));
  assert.ok(mainJs.includes('webPreferences.nodeIntegration = false'));

  // 3. VivoBtHelper.cs: x64-safe WSADATA buffer and WSACleanup
  const btCs = fs.readFileSync(path.join(rootDir, 'scripts', 'bt-helper', 'VivoBtHelper.cs'), 'utf8');
  assert.ok(btCs.includes('new byte[512]'), 'WSADATA buffer must be >= 408 bytes on x64');
  assert.ok(!btCs.includes('new byte[400]'));
  assert.ok(btCs.includes('WSACleanup()'));

  // 4. scripts/build-exe.js: packager fallback ignores sensitive dirs
  const buildExeJs = fs.readFileSync(path.join(rootDir, 'scripts', 'build-exe.js'), 'utf8');
  assert.ok(/dist\|test\|scripts\|vendor\|data\|release/.test(buildExeJs), 'packager fallback must ignore data and release');

  // 5. src/server.js: main() destructures extTouchInput
  const serverJs = fs.readFileSync(path.join(rootDir, 'src', 'server.js'), 'utf8');
  const mainIdx = serverJs.indexOf('async function main()');
  assert.ok(mainIdx > 0);
  const mainTail = serverJs.slice(mainIdx, mainIdx + 1200);
  assert.ok(mainTail.includes('extTouchInput'), 'main() must destructure extTouchInput for shutdown()');

  // 6. VivoAccountManager.getStatus()
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-batch1-'));
  try {
    const acct = new VivoAccountManager({ storePath: path.join(tmpDir, 'account.json') });
    const loggedOut = acct.getStatus();
    assert.strictEqual(loggedOut.loggedIn, false);
    assert.strictEqual(loggedOut.userId, '');
    acct.account = { openId: 'oid-1', userId: 'uid-1', phone: '13800000000', nickName: 'tester', token: 'secret' };
    const loggedIn = acct.getStatus();
    assert.strictEqual(loggedIn.loggedIn, true);
    assert.strictEqual(loggedIn.openId, 'oid-1');
    assert.strictEqual(loggedIn.token, undefined);

    // 7. buildContentDisposition inline vs attachment & escaping
    assert.ok(buildContentDisposition('demo.pdf', 'inline').startsWith('inline;'));
    assert.ok(buildContentDisposition('demo.pdf', 'attachment').startsWith('attachment;'));
    assert.ok(buildContentDisposition('demo.pdf', 'evil').startsWith('attachment;'));
    const trickyDisp = buildContentDisposition('a\\b;c.pdf', 'inline');
    assert.ok(!/filename="[^"]*\\[^"]*"/.test(trickyDisp), 'asciiFallback must escape backslashes');
    assert.ok(!/filename="[^"]*;[^"]*"/.test(trickyDisp), 'asciiFallback must escape semicolons');

    // 8. searchLocalCaches: ev.dtStart, n.noteBookGuid, recorder transcriptText/summaryText
    const searchRes = await searchLocalCaches({
      query: '会议',
      notesManager: {
        notes: [{ guid: 'n1', title: '会议纪要', content: '内容', noteBookGuid: 'nb-99', updateTime: 2000 }],
        documents: [],
      },
      calendarManager: {
        events: [{ guid: 'e1', title: '会议提醒', dtStart: 1735550000000 }],
      },
      recorderManager: {
        getList: () => [{ id: 'r1', title: '录音1', fileName: 'rec.m4a', transcriptText: '今天的会议安排', summaryText: '总结' }],
      },
    });
    assert.strictEqual(searchRes.notes[0].notebookGuid, 'nb-99');
    assert.strictEqual(searchRes.calendar[0].startTime, 1735550000000);
    assert.strictEqual(searchRes.recorder.length, 1);
    assert.ok(searchRes.recorder[0].snippet.includes('总结'));

    // 9. AiAssistantService: OriginOS attachment guard + apiKey exfiltration + SSRF guard
    let seenAuthHeader = null;
    const aiSvc = new AiAssistantService({
      configPath: path.join(tmpDir, 'ai-config.json'),
      fetchImpl: async (_url, opts) => {
        seenAuthHeader = (opts && opts.headers && opts.headers.Authorization) || null;
        return {
          ok: true,
          headers: { get: () => 'application/json' },
          text: async () => JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }),
        };
      },
      notesManager: {
        getNoteDetail: async (guid) => {
          if (guid === 'with-img') return { guid, title: 'T', content: '<vnote-image id="1"></vnote-image>', noteBookGuid: '0' };
          if (guid === 'with-res') return { guid, title: 'T', content: '<p>hi</p>', resources: [{ id: 'r1' }], noteBookGuid: '0' };
          return { guid, title: 'T', content: '<p>plain</p>', noteBookGuid: '0' };
        },
        saveNote: async (p) => p,
      },
    });
    aiSvc.updateConfig({ baseUrl: 'https://primary.invalid/v1', apiKey: 'sk-saved-secret', model: 'm1' });
    // Different origin without explicit apiKey MUST NOT leak saved apiKey
    seenAuthHeader = 'sentinel';
    await aiSvc.testConnection({ baseUrl: 'https://other.invalid/v1' });
    assert.strictEqual(seenAuthHeader, null, 'Must not send saved apiKey to a different origin');
    // Same origin without explicit apiKey keeps saved apiKey
    seenAuthHeader = null;
    await aiSvc.testConnection({ baseUrl: 'https://primary.invalid/v2' });
    assert.strictEqual(seenAuthHeader, 'Bearer sk-saved-secret');
    // Metadata IP rejected
    await assert.rejects(() => aiSvc.testConnection({ baseUrl: 'http://169.254.169.254/latest/meta-data' }), /HTTPS|链路本地/);
    await assert.rejects(() => aiSvc.testConnection({ baseUrl: 'https://169.254.169.254' }), /链路本地/);
    // Changing config baseUrl origin clears stored apiKey unless explicitly provided
    aiSvc.updateConfig({ baseUrl: 'https://moved.invalid/v1' });
    assert.strictEqual(aiSvc.configStore.getRaw().apiKey, '');
    // OriginOS attachment guard
    const readImg = await aiSvc.tools.find((t) => t.name === 'read_note').execute({ guid: 'with-img' });
    assert.strictEqual(readImg.hasAttachments, true);
    const editTool = aiSvc.tools.find((t) => t.name === 'edit_note');
    await assert.rejects(() => editTool.prepare({ guid: 'with-img', mode: 'replace', markdown: 'new' }), /附件/);
    await assert.rejects(() => editTool.prepare({ guid: 'with-res', mode: 'replace', markdown: 'new' }), /附件/);

    // 10. DeviceRegistry.ensureSlot sets conn.slot + createAppServer wiring + malformed URL
    const pcModeStartCalls = [];
    const app = createAppServer({
      callbackPort: 0,
      appPrefsPath: path.join(tmpDir, 'prefs.json'),
      aiConfigPath: path.join(tmpDir, 'srv-ai.json'),
      savedDevicesPath: path.join(tmpDir, 'saved.json'),
      relayConfigPath: path.join(tmpDir, 'relay.json'),
      cloudOptions: { storePath: path.join(tmpDir, 'cloud.json') },
      keyMouseOptions: { configPath: path.join(tmpDir, 'km.json') },
      cameraShareOptions: { configPath: path.join(tmpDir, 'cam.json') },
      pcModeOptions: { configPath: path.join(tmpDir, 'pm.json') },
      stylusOptions: { configPath: path.join(tmpDir, 'stylus.json') },
      enableMdnsWatcher: false,
    });
    app.pcMode.start = async (conn, opts) => {
      pcModeStartCalls.push({ conn, opts });
      return { running: true, slots: {} };
    };
    const dyn = app.registry.ensureSlot('phone-2');
    assert.strictEqual(dyn.connector.slot, 'phone-2');
    const st = app.aiAssistant.getAppStatus();
    const entry2 = st.devices.find((d) => d.slot === 'phone-2');
    assert.ok(entry2, 'aiAssistant.getAppStatus must expose real slot names');
    await app.aiAssistant.featureActions.toggleFeature({ feature: 'pcmode', enabled: true, slot: 'phone' });
    assert.strictEqual(pcModeStartCalls.length, 1);
    assert.strictEqual(pcModeStartCalls[0].conn, app.connectors.phone, 'toggleFeature(pcmode) must pass VivoConnector');

    const port = await listenWithRetry(app.server, 0);
    try {
      const logRes = await new Promise((resolve, reject) => {
        http.get({ hostname: '127.0.0.1', port, path: '/api/logs/export' }, (res) => {
          let buf = '';
          res.on('data', (c) => { buf += c; });
          res.on('end', () => resolve({ status: res.statusCode, content: buf }));
        }).on('error', reject);
      });
      assert.strictEqual(logRes.status, 200);
      assert.ok(logRes.content.includes('phone-2:'), 'exported logs must include real slot name');
      assert.ok(!logRes.content.includes('设备槽位: ?:'), 'exported logs must not emit ?: slot');

      // Malformed request URL returns 400 instead of unhandled rejection
      const badUrlResp = await new Promise((resolve, reject) => {
        const s = net.connect(port, '127.0.0.1', () => {
          s.write('GET http://[invalid/path HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
        });
        let raw = '';
        s.on('data', (c) => { raw += c.toString('utf8'); });
        s.on('end', () => resolve(raw));
        s.on('error', reject);
      });
      assert.ok(badUrlResp.includes('400 Bad Request'), `Expected 400 for malformed URL, got: ${badUrlResp.slice(0, 80)}`);
    } finally {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testCodeReviewBatch2SecurityFixes() {
  const rootDir = path.join(__dirname, '..');
  const { isAllowedLoopbackHost, isAllowedSameOriginRequest } = require('../src/server');
  const { AppPrefsStore } = require('../src/app-prefs');
  const { ensureWritableDir, filterAllowedDragOutFiles } = require('../src/data-dir');
  const { WebDavDriveManager, sanitizeDriveLabel, buildMountPoints2Key } = require('../src/webdav-drive');
  const { VdfsManager } = require('../src/vdfs-manager');
  const { sanitizeFileName } = require('../src/file-manager');
  const { createZipBuffer, sanitizeExportFileName } = require('../src/note-export');
  const { AiAssistantService } = require('../src/ai-assistant');
  const { VivoAlbumManager, assertAllowedAlbumDomain } = require('../src/vivo-album');
  const { VivoRecorderManager } = require('../src/vivo-recorder');
  const { VivoCalendarManager } = require('../src/vivo-calendar');
  const { VivoNotesManager } = require('../src/vivo-notes');
  const { VivoEsServiceManager } = require('../src/service-manager');
  const { generateInnoScript } = require('../scripts/pack-installer');
  const { buildSetupComponentsScript } = require('../scripts/pack-release');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-batch2-'));
  try {
    // 1. Host / Origin / Same-Origin checks
    assert.strictEqual(isAllowedLoopbackHost('127.0.0.1:18380'), true);
    assert.strictEqual(isAllowedLoopbackHost('localhost:18380'), true);
    assert.strictEqual(isAllowedLoopbackHost('[::1]:18380'), true);
    assert.strictEqual(isAllowedLoopbackHost('evil.example:18380'), false);
    assert.strictEqual(isAllowedSameOriginRequest({ headers: { host: '127.0.0.1:18380', origin: 'https://evil.example' } }), false);
    assert.strictEqual(isAllowedSameOriginRequest({ headers: { host: '127.0.0.1:18380', 'sec-fetch-site': 'cross-site' } }), false);
    assert.strictEqual(isAllowedSameOriginRequest({ headers: { host: '127.0.0.1:18380', origin: 'http://127.0.0.1:18380' } }), true);
    assert.strictEqual(isAllowedSameOriginRequest({ headers: { host: '127.0.0.1:18380', origin: 'http://127.0.0.1:9999' } }), false);

    // 2. Server enforces Host/Origin/WS-Origin & requireApiAuth & open-native blocklist
    const app = createAppServer({
      callbackPort: 0,
      appPrefsPath: path.join(tmpDir, 'prefs.json'),
      aiConfigPath: path.join(tmpDir, 'ai.json'),
      savedDevicesPath: path.join(tmpDir, 'saved.json'),
      relayConfigPath: path.join(tmpDir, 'relay.json'),
      cloudOptions: { storePath: path.join(tmpDir, 'cloud.json') },
      keyMouseOptions: { configPath: path.join(tmpDir, 'km.json') },
      cameraShareOptions: { configPath: path.join(tmpDir, 'cam.json') },
      pcModeOptions: { configPath: path.join(tmpDir, 'pm.json') },
      stylusOptions: { configPath: path.join(tmpDir, 'stylus.json') },
      enableMdnsWatcher: false,
      requireApiAuth: true,
    });
    const port = await listenWithRetry(app.server, 0);
    try {
      const sendRawHttp = (rawReq) => new Promise((resolve, reject) => {
        const s = net.connect(port, '127.0.0.1', () => s.write(rawReq));
        let out = '';
        s.on('data', (c) => { out += c.toString('utf8'); });
        s.on('end', () => resolve(out));
        s.on('error', reject);
      });
      const evilHost = await sendRawHttp(`GET /api/status HTTP/1.1\r\nHost: evil.example:${port}\r\nConnection: close\r\n\r\n`);
      assert.ok(evilHost.startsWith('HTTP/1.1 403'), `Expected 403 for evil Host, got: ${evilHost.slice(0, 40)}`);
      const evilOrigin = await sendRawHttp(`POST /api/status HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: https://evil.example\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      assert.ok(evilOrigin.startsWith('HTTP/1.1 403'), `Expected 403 for evil Origin, got: ${evilOrigin.slice(0, 40)}`);
      const evilWs = await sendRawHttp(`GET /api/mirror/stream?slot=phone HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: https://evil.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      assert.ok(evilWs.startsWith('HTTP/1.1 403'), `Expected 403 for evil WS Origin, got: ${evilWs.slice(0, 40)}`);
      const unauth = await sendRawHttp(`GET /api/status HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
      assert.ok(unauth.startsWith('HTTP/1.1 401'), `Expected 401 without token, got: ${unauth.slice(0, 40)}`);
      const authed = await sendRawHttp(`GET /api/status HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Vivo-Token: ${app.apiToken}\r\nConnection: close\r\n\r\n`);
      assert.ok(authed.startsWith('HTTP/1.1 200'), `Expected 200 with valid token, got: ${authed.slice(0, 40)}`);
      const exeBody = JSON.stringify({ slot: 'phone', path: '/storage/emulated/0/Download/evil.bat' });
      const exeOpen = await sendRawHttp(`POST /api/fm/open-native HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Vivo-Token: ${app.apiToken}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(exeBody)}\r\nConnection: close\r\n\r\n${exeBody}`);
      assert.ok(exeOpen.startsWith('HTTP/1.1 400'), `Expected 400 for .bat open-native, got: ${exeOpen.slice(0, 40)}`);
      const uncLogBody = JSON.stringify({ targetPath: '\\\\evil.example\\share\\x.log', choosePath: false });
      const uncLog = await sendRawHttp(`POST /api/logs/export HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Vivo-Token: ${app.apiToken}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(uncLogBody)}\r\nConnection: close\r\n\r\n${uncLogBody}`);
      assert.ok(uncLog.startsWith('HTTP/1.1 400'), `Expected 400 for UNC log export, got: ${uncLog.slice(0, 40)}`);

      // Callback server rejects browser Origin
      await app.callbackServer.start();
      const cbPort = app.callbackServer.port;
      if (app.callbackServer.listening && cbPort) {
        const cbEvil = await new Promise((resolve, reject) => {
          const s = net.connect(cbPort, '127.0.0.1', () => {
            s.write(`POST /disconnectDevice HTTP/1.1\r\nHost: 127.0.0.1:${cbPort}\r\nOrigin: https://evil.example\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
          });
          let out = '';
          s.on('data', (c) => { out += c.toString('utf8'); });
          s.on('end', () => resolve(out));
          s.on('error', reject);
        });
        assert.ok(cbEvil.startsWith('HTTP/1.1 403'), `Callback server must reject Origin, got: ${cbEvil.slice(0, 40)}`);
      }
    } finally {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }

    // 3. AppPrefs MIME allowlist + UNC data dir rejection + dragout check
    const prefs = new AppPrefsStore({ filePath: path.join(tmpDir, 'prefs-mime.json') });
    const updatedPrefs = prefs.update({ wallpaperMime: 'text/html', customFontFile: 'a.ttf', customFontMime: 'text/html' });
    assert.strictEqual(updatedPrefs.wallpaperMime, '');
    assert.strictEqual(updatedPrefs.customFontMime, '');
    assert.strictEqual(ensureWritableDir('\\\\attacker\\share\\dir').ok, false);
    const allowedDir = path.join(tmpDir, 'allowed-drag');
    fs.mkdirSync(allowedDir, { recursive: true });
    const okDrag = path.join(allowedDir, 'ok.txt');
    fs.writeFileSync(okDrag, 'hi', 'utf8');
    assert.strictEqual(filterAllowedDragOutFiles([okDrag, path.join(tmpDir, 'outside.txt')], [allowedDir]).length, 1);

    // 4. WebDAV & VDFS traversal & smart-quote sanitization
    assert.ok(!sanitizeDriveLabel("Alice’s Phone").includes('’'));
    assert.ok(!buildMountPoints2Key(1234, 'a\\b\\c').includes('\\c'));
    const davSrc = fs.readFileSync(path.join(rootDir, 'src', 'webdav-drive.js'), 'utf8');
    assert.ok(!davSrc.includes("spawn('cmd.exe', ['/c', 'start'"), 'webdav-drive must not use cmd.exe /c start');
    assert.ok(davSrc.includes('VIVO_DRV_LABEL'), 'webdav-drive must pass drive label via env var');
    const dav = new WebDavDriveManager({ port: 0 });
    dav.slots.phone = { mounted: true, driveLetter: 'V:' };
    assert.throws(() => dav.mapRemotePathToDrivePath('phone', '/storage/emulated/0/../../Windows/win.ini'), /非法虚拟盘路径/);
    const vdfs = new VdfsManager({ desPath: path.join(tmpDir, 'vdfs') });
    assert.throws(() => vdfs.buildVirtualFilePath('phone', '../../etc/passwd'), /非法 VDFS 路径/);

    // 5. ADB storage guard & adb-music shell metachar rejection
    const adb = new AdbManager();
    await assert.rejects(() => adb.deletePaths('FAKE', ['/storage/']), /安全保护/);
    await assert.rejects(() => adb.deletePaths('FAKE', ['/storage/emulated/']), /安全保护/);

    // 6. FileManager sanitizeFileName & Zip Slip
    assert.notStrictEqual(sanitizeFileName('..'), '..');
    assert.ok(/^_CON/i.test(sanitizeFileName('CON.txt')));
    assert.ok(/^_NUL/i.test(sanitizeExportFileName('NUL.md')));
    assert.throws(() => createZipBuffer([{ name: '../evil.txt', data: Buffer.from('x') }]), /穿越/);

    // 7. AI blocked patterns (.env / *.pem) + Demo mode execute guard
    const aiSvc = new AiAssistantService({
      configPath: path.join(tmpDir, 'ai-sec.json'),
      appPrefs: { get: () => ({ demoMode: false }) },
    });
    const aiDir = path.join(tmpDir, 'ai-root');
    fs.mkdirSync(aiDir, { recursive: true });
    aiSvc.updateConfig({ allowedPcDirs: [aiDir] });
    assert.throws(() => aiSvc.resolveAllowedPcPath(path.join(aiDir, '.env')), /敏感/);
    assert.throws(() => aiSvc.resolveAllowedPcPath(path.join(aiDir, 'cert.pem')), /敏感/);
    let demoFlag = false;
    let execRan = false;
    const aiDemo = new AiAssistantService({
      configPath: path.join(tmpDir, 'ai-demo.json'),
      appPrefs: { get: () => ({ demoMode: demoFlag }) },
    });
    aiDemo.pendingActions.set('act-1', {
      actionId: 'act-1',
      sessionId: 'default',
      toolCallId: 'tc-1',
      toolName: 'pc_delete',
      args: { path: 'x' },
      status: 'pending',
      expiresAt: Date.now() + 60000,
    });
    aiDemo.tools = [{ name: 'pc_delete', execute: async () => { execRan = true; return { ok: true }; } }];
    aiDemo._runToolLoop = async () => ({});
    demoFlag = true;
    await aiDemo._executeDecision({ sessionId: 'default', actionId: 'act-1', decision: 'approve' });
    assert.strictEqual(execRan, false, 'Demo mode must block pre-queued action execution');
    assert.strictEqual(aiDemo.pendingActions.get('act-1').status, 'failed');

    // 8. Cloud account isolation & domain allowlist
    assert.throws(() => assertAllowedAlbumDomain('http://album-cdn.vivo.com.cn/foo'), /HTTPS/);
    const notesMgr = new VivoNotesManager({ gatewayOrigin: 'https://psuite.vivo.com.cn' });
    notesMgr.notes = [{ guid: 'n1' }];
    notesMgr._stsCache = { openId: 'o1', token: 't1', expiresAt: Date.now() + 60000 };
    notesMgr.clearAccountState();
    assert.strictEqual(notesMgr.notes.length, 0);
    assert.strictEqual(notesMgr._stsCache.token, '');
    const albumMgr = new VivoAlbumManager({ gatewayOrigin: 'https://psuite.vivo.com.cn' });
    albumMgr._stsToken = 'tok';
    albumMgr._itemMap.set('m1', { metaId: 'm1' });
    albumMgr.clearAccountState();
    assert.strictEqual(albumMgr._stsToken, '');
    assert.strictEqual(albumMgr._itemMap.size, 0);
    const recMgr = new VivoRecorderManager({ gatewayOrigin: 'https://psuite.vivo.com.cn' });
    await assert.rejects(() => recMgr.resolveAudioDomain('rec1', 'https://evil.example'), /不支持的云端录音域名/);
    assert.strictEqual(recMgr._domainCache.has('rec1'), false, 'Rejected domain must not poison _domainCache');
    recMgr.cloudRecords = [{ id: '1' }];
    recMgr.clearAccountState();
    assert.strictEqual(recMgr.cloudRecords.length, 0);
    const calMgr = new VivoCalendarManager({ gatewayOrigin: 'https://psuite.vivo.com.cn' });
    calMgr.events = [{ guid: 'e1' }];
    calMgr.clearAccountState();
    assert.strictEqual(calMgr.events.length, 0);

    // 9. ServiceManager, packaging scripts, and frontend XSS hardening checks
    const svcSrc = fs.readFileSync(path.join(rootDir, 'src', 'service-manager.js'), 'utf8');
    assert.ok(!svcSrc.includes('E:\\\\vivo\\\\pcsuite'), 'Must remove hardcoded E:\\vivo\\pcsuite fallback');
    assert.ok(svcSrc.includes('-EncodedCommand'));
    const setupPs = buildSetupComponentsScript();
    assert.ok(setupPs.includes('-LiteralPath $src'));
    assert.ok(setupPs.includes('winmemorycleaner.exe'));
    const iss = generateInnoScript({
      appVersion: '1.3.6\r\nEvilDirective=1',
      tag: 'v1.3.6',
      sourceDir: tmpDir,
      outputDir: tmpDir,
      outputBaseName: 'test',
    });
    assert.ok(!/^\s*EvilDirective=/m.test(iss), 'Newlines must be stripped so EvilDirective cannot become its own INI directive');

    const mainSrc = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
    assert.ok(mainSrc.includes("contents.on('will-navigate'"));
    const mirrorHtml = fs.readFileSync(path.join(rootDir, 'public', 'mirror.html'), 'utf8');
    assert.ok(!mirrorHtml.includes('overlayMsg.innerHTML = `<div>解码器重置中'));
    const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
    assert.ok(indexHtml.includes('function sanitizeNoteDomTree('));
    assert.ok(indexHtml.includes("new DOMParser().parseFromString(raw, 'text/html')"));
    assert.ok(!indexHtml.includes("onclick=\"relayCopyCode("));
    assert.ok(!indexHtml.includes("onclick=\"connectStylusBle("));
    assert.ok(!indexHtml.includes("onclick=\"connectTwsDevice("));
    const relayHtml = fs.readFileSync(path.join(rootDir, 'public', 'relay-popup.html'), 'utf8');
    assert.ok(!relayHtml.includes("onclick=\"copyCode("));
    const aiHtml = fs.readFileSync(path.join(rootDir, 'public', 'ai-assistant.html'), 'utf8');
    assert.ok(!aiHtml.includes("onclick=\"decideAction("));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testCodeReviewBatch3StabilityAndLeaks() {
  const rootDir = path.join(__dirname, '..');
  const { EventEmitter } = require('events');
  const { Readable } = require('stream');
  const net = require('net');
  const { VivoConnector } = require('../src/vivo-connector');
  const { SimpleWebSocket } = require('../src/ws-client');
  const { WebMirrorManager, parseWsClientFrames, buildWsServerFrame } = require('../src/web-mirror');
  const { WebExtScreenManager } = require('../src/web-ext-screen');
  const { ScrcpyAudioParser } = require('../src/scrcpy-mirror');
  const { ExtTouchInputBridge } = require('../src/ext-touch-input');
  const { VivoRemotePcService } = require('../src/remote-pc');
  const { parseMdnsResponsePacket, extractMdnsConnectServices } = require('../src/adb-manager');
  const { extractTarResponseStream } = require('../src/file-manager');
  const { TaskRelayManager } = require('../src/task-relay');
  const { expandUpcomingOccurrences, zonedLocalToUtcMs } = require('../src/calendar-reminder');
  const { VivoCalendarManager } = require('../src/vivo-calendar');
  const { AiAssistantService } = require('../src/ai-assistant');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-batch3-'));
  try {
    // 1. VivoConnector: resetState() must NOT reset _connectSeq
    const conn = new VivoConnector();
    conn._connectSeq = 5;
    conn.resetState();
    assert.strictEqual(conn._connectSeq, 5, 'resetState() must preserve monotonic _connectSeq');

    // 2. SimpleWebSocket: pre-handshake close() destroys socket without WS close frame;
    //    piggybacked frame in 101 packet delivered via microtask after open listener
    await new Promise((resolve, reject) => {
      const srv = net.createServer((sock) => {
        sock.once('data', (reqBuf) => {
          const m = /Sec-WebSocket-Key:\s*(\S+)/i.exec(reqBuf.toString('utf8'));
          if (!m) return sock.destroy();
          const accept = crypto.createHash('sha1').update(`${m[1]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
          const httpResp = Buffer.from(
            `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
            'utf8'
          );
          const firstFrame = buildWsServerFrame(0x1, Buffer.from('piggyback-ok', 'utf8'));
          sock.write(Buffer.concat([httpResp, firstFrame]));
        });
      });
      srv.listen(0, '127.0.0.1', () => {
        const port = srv.address().port;
        const ws = new SimpleWebSocket(`ws://127.0.0.1:${port}/`);
        let gotMsg = '';
        ws.once('open', () => {
          // Attach message listener inside open (simulates async caller)
          ws.on('message', (msg) => {
            gotMsg = String(msg);
            ws.close();
            srv.close(() => {
              if (gotMsg === 'piggyback-ok') resolve();
              else reject(new Error(`Unexpected piggyback msg: ${gotMsg}`));
            });
          });
        });
        ws.once('error', (err) => srv.close(() => reject(err)));
      });
    });

    await new Promise((resolve, reject) => {
      let received = Buffer.alloc(0);
      const srv = net.createServer((sock) => {
        sock.on('data', (d) => { received = Buffer.concat([received, d]); });
        sock.on('close', () => {
          srv.close(() => {
            // Must NOT contain a masked RFC 6455 close frame (0x88 0x82 ...)
            const hasCloseFrame = received.includes(Buffer.from([0x88, 0x82]));
            if (hasCloseFrame) reject(new Error('Pre-handshake close() sent WS close frame over HTTP'));
            else resolve();
          });
        });
      });
      srv.listen(0, '127.0.0.1', () => {
        const port = srv.address().port;
        const ws = new SimpleWebSocket(`ws://127.0.0.1:${port}/`);
        setTimeout(() => ws.close(1000, 'cancel'), 20);
      });
    });

    // 3. parseWsClientFrames rejects oversized payload with 1009 (0x03, 0xf1)
    {
      const state = { buf: Buffer.alloc(0) };
      const oversizedHdr = Buffer.alloc(10);
      oversizedHdr[0] = 0x82;
      oversizedHdr[1] = 0xff; // masked + 64-bit length
      oversizedHdr.writeBigUInt64BE(BigInt(9 * 1024 * 1024), 2);
      const frames = [];
      parseWsClientFrames(state, oversizedHdr, (op, payload) => frames.push({ op, payload }));
      assert.strictEqual(frames.length, 1);
      assert.strictEqual(frames[0].op, 0x8);
      assert.strictEqual(frames[0].payload.readUInt16BE(0), 1009);
    }

    // 4. WebMirrorManager & WebExtScreenManager backpressure & pendingViewers cleanup
    {
      const wm = new WebMirrorManager();
      const slowSock = { destroyed: false, writable: true, writableLength: 3 * 1024 * 1024, wrote: 0, write() { this.wrote++; }, destroy() { this.destroyed = true; }, end() { this.destroyed = true; } };
      const stalledSock = { destroyed: false, writable: true, writableLength: 17 * 1024 * 1024, wrote: 0, write() { this.wrote++; }, destroy() { this.destroyed = true; }, end() { this.destroyed = true; } };
      const fakeSess = { viewers: new Set([slowSock, stalledSock]) };
      wm._broadcastBinary(fakeSess, Buffer.from([0, 1, 2, 3])); // delta frame
      assert.strictEqual(slowSock.wrote, 0, 'Delta frame must be dropped when writableLength > 2MB');
      assert.strictEqual(stalledSock.destroyed, true, 'Stalled viewer > 16MB must be destroyed');
      assert.strictEqual(fakeSess.viewers.has(stalledSock), false);
      wm._broadcastBinary(fakeSess, Buffer.from([2, 1, 2, 3])); // audio frame
      assert.strictEqual(slowSock.wrote, 0, 'Audio frame must be dropped when writableLength > 512KB');
      const pendSock = { destroyed: false, ended: false, end() { this.ended = true; this.destroyed = true; } };
      wm.pendingViewers.set('phone', new Set([pendSock]));
      wm.stop('phone');
      assert.strictEqual(pendSock.ended, true, 'WebMirrorManager.stop must close pendingViewers');

      const wext = new WebExtScreenManager();
      const extSlow = { destroyed: false, writable: true, writableLength: 3 * 1024 * 1024, wrote: 0, write() { this.wrote++; }, destroy() { this.destroyed = true; } };
      const extSess = { viewers: new Set([extSlow]) };
      wext._broadcastBinary(extSess, Buffer.from([0, 9, 9]));
      assert.strictEqual(extSlow.wrote, 0, 'WebExtScreenManager must drop delta > 2MB');
      const extPend = { destroyed: false, ended: false, end() { this.ended = true; this.destroyed = true; } };
      wext.pendingViewers.set('pad', new Set([extPend]));
      wext.stop('pad');
      assert.strictEqual(extPend.ended, true, 'WebExtScreenManager.stop must close pendingViewers');
    }

    // 5. ScrcpyAudioParser disables & clears buffer on oversized packet
    {
      let errSeen = null;
      const parser = new ScrcpyAudioParser({ onError: (e) => { errSeen = e; } });
      const hdr = Buffer.alloc(16);
      hdr.writeUInt32BE(0x6f707573, 0); // codecId
      hdr.writeBigUInt64BE(0n, 4); // ptsAndFlags
      hdr.writeUInt32BE(20 * 1024 * 1024, 12); // oversized packetSize
      parser.push(hdr);
      assert.ok(errSeen, 'Oversized audio packet must trigger onError');
      assert.strictEqual(parser._disabled, true);
      assert.strictEqual(parser._buf.length, 0);
    }

    // 6. ExtTouchInputBridge serializes down before up even when down awaits rect query
    {
      const writes = [];
      const bridge = new ExtTouchInputBridge({ helperPath: 'nonexistent.exe' });
      bridge._ensureChild = () => true;
      bridge._child = { stdin: { writable: true, write: (line) => writes.push(line.trim()) } };
      bridge._queryWinRect = async () => {
        await new Promise((r) => setTimeout(r, 30));
        return { x: 0, y: 0, width: 1000, height: 1000 };
      };
      bridge._winRectCache.set(42, { rect: { x: 0, y: 0, width: 1000, height: 1000 }, ts: Date.now() });
      const sess = { allowTouch: true, windowHwnd: 42, targetBounds: { x: 0, y: 0, width: 1000, height: 1000 } };
      await Promise.all([
        bridge.handleTouchEvent('pad', sess, { action: 'down', x: 0.5, y: 0.5 }),
        bridge.handleTouchEvent('pad', sess, { action: 'up', x: 0.5, y: 0.5 }),
      ]);
      assert.ok(writes[0].startsWith('DOWN '), `Expected DOWN first, got: ${JSON.stringify(writes)}`);
      assert.ok(writes[1].startsWith('UP '), `Expected UP second, got: ${JSON.stringify(writes)}`);
    }

    // 7. VivoRemotePcService: stop() mid-start cancels spawn; old child exit does not kill new pipe
    {
      let spawnedCount = 0;
      const svc = new VivoRemotePcService({
        dataDir: tmpDir,
        spawnFn: () => {
          spawnedCount += 1;
          const c = new EventEmitter();
          c.kill = () => {};
          c.killed = false;
          c.exitCode = null;
          return c;
        },
      });
      svc.detectDepends = async () => {
        await new Promise((r) => setTimeout(r, 40));
        return { dependsAvailable: true, dependsDir: tmpDir, serviceExePath: path.join(tmpDir, 'svc.exe') };
      };
      svc.registerDevice = async () => ({ deviceNo: '123' });
      const startP = svc.start();
      await new Promise((r) => setTimeout(r, 10));
      await svc.stop();
      await startP;
      assert.strictEqual(spawnedCount, 0, 'stop() during start() must prevent spawning child');
    }

    // 8. mDNS parser TTL & SRV rdlen > 6; extractMdnsConnectServices filters strict ttl===0
    {
      const encName = (name) => {
        const parts = [];
        for (const lbl of name.split('.')) {
          const b = Buffer.from(lbl, 'utf8');
          parts.push(Buffer.from([b.length]), b);
        }
        parts.push(Buffer.from([0]));
        return Buffer.concat(parts);
      };
      const hdr = Buffer.alloc(12);
      hdr.writeUInt16BE(2, 6); // anCount = 2
      const ptrName = encName('_adb-tls-connect._tcp.local');
      const ptrTarget = encName('dev1._adb-tls-connect._tcp.local');
      const ptrRr = Buffer.concat([ptrName, Buffer.from([0, 12, 0, 1, 0, 0, 0, 0]), (() => { const l = Buffer.alloc(2); l.writeUInt16BE(ptrTarget.length); return l; })(), ptrTarget]);
      const srvRr = Buffer.concat([ptrTarget, Buffer.from([0, 33, 0, 1, 0, 0, 0, 120, 0, 6, 0, 0, 0, 0, 0x99, 0x99])]); // rdlen === 6 (invalid)
      const recs = parseMdnsResponsePacket(Buffer.concat([hdr, ptrRr, srvRr]));
      assert.strictEqual(recs.length, 1, 'SRV with rdlen===6 must be skipped');
      assert.strictEqual(recs[0].ttl, 0, 'PTR TTL must be parsed as 0');

      const filtered = extractMdnsConnectServices([
        { type: 'PTR', name: '_adb-tls-connect._tcp.local', ptr: 'a._adb-tls-connect._tcp.local', ttl: 0 },
        { type: 'SRV', name: 'a._adb-tls-connect._tcp.local', port: 5555, target: 'a.local', ttl: 0 },
        { type: 'A', name: 'a.local', ip: '192.168.1.10', ttl: 0 },
        { type: 'PTR', name: '_adb-tls-connect._tcp.local', ptr: 'b._adb-tls-connect._tcp.local' }, // undefined TTL stays live
        { type: 'SRV', name: 'b._adb-tls-connect._tcp.local', port: 5556, target: 'b.local' },
        { type: 'A', name: 'b.local', ip: '192.168.1.11' },
      ]);
      assert.strictEqual(filtered.length, 1);
      assert.strictEqual(filtered[0].ip, '192.168.1.11');
    }

    // 9. TAR parser rejects negative/invalid octal size
    {
      const badHdr = Buffer.alloc(512);
      Buffer.from('evil.txt').copy(badHdr, 0);
      Buffer.from('ustar\x0000').copy(badHdr, 257);
      Buffer.from('-1').copy(badHdr, 124);
      let cksum = 0;
      badHdr.fill(0x20, 148, 156);
      for (let i = 0; i < 512; i++) cksum += badHdr[i];
      Buffer.from(cksum.toString(8).padStart(6, '0') + '\0 ').copy(badHdr, 148);
      await assert.rejects(
        () => extractTarResponseStream(Readable.from([badHdr]), { saveDir: tmpDir }),
        /TAR/
      );
    }

    // 10. TaskRelayManager audio bridge: stale wss close does not tear down fallback ws
    {
      const trSrc = fs.readFileSync(path.join(rootDir, 'src', 'task-relay.js'), 'utf8');
      assert.ok(trSrc.includes('if (bridge.outputWs !== ws || bridge.closed) return;'));
      assert.ok(trSrc.includes('MAX_AUDIO_WS_BYTES'));
    }

    // 11. Calendar WEEKLY;COUNT=2 + Asia/Shanghai all-day ICS export
    {
      const startMs = zonedLocalToUtcMs(2026, 5, 4, 10, 0, 0, 'Asia/Shanghai'); // Mon
      const ev = { dtStart: startMs, dtEnd: startMs + 3600000, rule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=2', timezone: 'Asia/Shanghai' };
      const occ = expandUpcomingOccurrences(ev, startMs, startMs + 60 * 86400000, { timeZone: 'Asia/Shanghai' });
      assert.strictEqual(occ.length, 2, `WEEKLY;COUNT=2 must emit exactly 2 occurrences, got ${occ.length}`);
      const occAfter = expandUpcomingOccurrences(ev, startMs + 30 * 86400000, startMs + 60 * 86400000, { timeZone: 'Asia/Shanghai' });
      assert.strictEqual(occAfter.length, 0, 'WEEKLY;COUNT=2 must NOT fire after count exhausted');

      const calMgr = new VivoCalendarManager({ gatewayOrigin: 'https://psuite.vivo.com.cn' });
      const shMidnight = zonedLocalToUtcMs(2026, 5, 10, 0, 0, 0, 'Asia/Shanghai'); // 2026-05-09T16:00:00Z
      calMgr.events = [{
        guid: 'ev-ics-1',
        title: '测试全天',
        dtStart: shMidnight,
        dtEnd: shMidnight + 86400000 - 1,
        allDay: true,
        timezone: 'Asia/Shanghai',
        rule: 'FREQ=DAILY',
        hasAlarm: true,
        reminderList: [{ minutes: 15 }],
      }];
      const ics = calMgr.exportIcs();
      assert.ok(ics.includes('DTSTART;VALUE=DATE:20260510'), `ICS all-day date must use event TZ, got: ${ics}`);
      assert.ok(ics.includes('DTEND;VALUE=DATE:20260511'), `ICS all-day DTEND must be exclusive +1 day, got: ${ics}`);
      assert.ok(ics.includes('RRULE:FREQ=DAILY'));
      assert.ok(ics.includes('TRIGGER:-PT15M'));
    }

    // 12. AI Assistant: expired pending action answered before new turn; concurrent chat throws 409 without mutating history
    {
      const ai = new AiAssistantService({
        configPath: path.join(tmpDir, 'ai-b3.json'),
        appPrefs: { get: () => ({ demoMode: false }) },
      });
      const sess = ai._getOrCreateSession('s-exp');
      sess.messages.push({ role: 'assistant', content: '', tool_calls: [{ id: 'tc-exp', type: 'function', function: { name: 'create_note', arguments: '{}' } }] });
      ai.pendingActions.set('act-exp', {
        actionId: 'act-exp',
        sessionId: 's-exp',
        toolCallId: 'tc-exp',
        toolName: 'create_note',
        status: 'pending',
        expiresAt: Date.now() - 1000,
      });
      sess.activeTurnActionIds = ['act-exp'];
      ai._prepareChatTurn('s-exp', '继续新话题');
      assert.ok(sess.messages.some((m) => m.role === 'tool' && m.tool_call_id === 'tc-exp'), 'Expired action must be answered with tool message');
      assert.strictEqual(sess.activeTurnActionIds.length, 0);

      // Concurrent run must throw 409 without appending user message
      const run = ai._registerRun('s-busy');
      const busySess = ai._getOrCreateSession('s-busy');
      const beforeLen = busySess.messages.length;
      await assert.rejects(() => ai.chat({ sessionId: 's-busy', message: 'should-not-append' }), (err) => err && err.statusCode === 409);
      assert.strictEqual(busySess.messages.length, beforeLen, '409 busy error must not mutate session history');
      run.cleanup();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testCodeReviewBatch4PolishFixes() {
  const rootDir = path.join(__dirname, '..');
  const http = require('http');
  const { buildComponentHealthSummary } = require('../src/server');
  const { ClipboardSyncManager, parseIncomingClipboardPayload } = require('../src/clipboard-sync');
  const { parseHuaweiPackage } = require('../src/huawei-tws-protocol');
  const { OppoDecoder } = require('../src/oppo-tws-protocol');
  const { GaiaDecoder, buildFrame, CONTROL_VERSION, FLAG_CHECKSUM } = require('../src/vivo-tws-protocol');
  const { BatteryAlertTracker } = require('../src/battery-monitor');
  const { AiAssistantService } = require('../src/ai-assistant');
  const { vnoteHtmlToMarkdown, buildNoteDocxBuffer } = require('../src/note-export');
  const { checkForUpdates, fetchJson } = require('../src/app-updater');
  const { VivoEsBridge } = require('../src/vivoes-bridge');
  const { FileManagerClient } = require('../src/file-manager');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-batch4-'));
  try {
    // 1. buildComponentHealthSummary reports partial_missing when vivoesService bundled but adb/vivoScreen missing
    const partial = buildComponentHealthSummary({
      serviceStatus: { bundledAvailable: true, running: true },
      adbPath: '',
      screenMirrorExePath: '',
      existsSyncFn: () => false,
    });
    assert.strictEqual(partial.state, 'partial_missing');
    assert.strictEqual(partial.severity, 'warn');
    assert.ok(partial.missingCore.length > 0);

    // 2. Clipboard: arbitrary JSON preserved, CRLF echo suppressed, failed writeText rolls back _lastPcText
    assert.strictEqual(parseIncomingClipboardPayload('CLIPBOARD_TEXT:{"id":1}'), '{"id":1}');
    assert.strictEqual(parseIncomingClipboardPayload('CLIPBOARD_TEXT:{"text":"hello"}'), 'hello');
    {
      let pcText = 'line1\r\nline2';
      let writeOk = false;
      const mgr = new ClipboardSyncManager({
        connectors: { phone: { status: 'connected', mode: 'wifi', sendWsMessage() {} } },
        readText: () => pcText,
        writeText: () => writeOk,
      });
      mgr.setSlotEnabled('phone', true);
      assert.strictEqual(mgr.handleDeviceMessage('phone', 'CLIPBOARD_TEXT:line1\nline2'), false, 'CRLF equivalent must not echo');
      assert.strictEqual(mgr.handleDeviceMessage('phone', 'CLIPBOARD_TEXT:new-from-phone'), false, 'Failed writeText must return false');
      assert.strictEqual(mgr._lastPcText, 'line1\r\nline2', 'Failed writeText must preserve previous _lastPcText');
      writeOk = true;
      assert.strictEqual(mgr.handleDeviceMessage('phone', 'CLIPBOARD_TEXT:new-from-phone'), true);
    }

    // 3. TWS protocol bounds & 1-byte checksum resync
    assert.strictEqual(parseHuaweiPackage(Buffer.from([0x5a, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]), false), null);
    {
      const oDec = new OppoDecoder();
      // Start byte 0xaa, body len 7, ctrl 0x00 0x00, cmd 0x0001, seq 0, plen 0x00ff (exceeds app length!)
      const badOppo = Buffer.from([0xaa, 0x07, 0x00, 0x00, 0x01, 0x00, 0x00, 0xff, 0x00]);
      assert.strictEqual(oDec.offer(badOppo).length, 0);
    }
    {
      const valid = buildFrame(CONTROL_VERSION, 0x001d, 0x0001, Buffer.from([0x42]), FLAG_CHECKSUM);
      // Craft a false 0xFF header whose declared frame spans into `valid`; 1-byte resync on checksum mismatch recovers `valid`
      const fake = Buffer.concat([
        Buffer.from([0xff, 0x01, FLAG_CHECKSUM, valid.length - 4, 0x00, 0x00, 0x00, 0x00]),
        valid,
      ]);
      const dec = new GaiaDecoder();
      const got = dec.offer(fake);
      assert.strictEqual(got.length, 1, 'GaiaDecoder must resync by 1 byte to recover following valid frame');
      assert.strictEqual(got[0].command, 0x0001);
    }

    // 4. BatteryAlertTracker: stale preserves dedup; fresh 100% charging does not falsely fire full
    {
      const tr = new BatteryAlertTracker();
      assert.strictEqual(tr.evaluateEarbuds({ connected: true, left: { level: 100, charging: true, isStale: false } }).length, 0);
      assert.strictEqual(tr.evaluateEarbuds({ connected: true, left: { level: 15, charging: false, isStale: false } }).length, 1);
      // Briefly stale -> still connected, dedup kept
      assert.strictEqual(tr.evaluateEarbuds({ connected: true, left: { level: 15, charging: false, isStale: true } }).length, 0);
      assert.strictEqual(tr.evaluateEarbuds({ connected: true, left: { level: 15, charging: false, isStale: false } }).length, 0);
      // Now reaches 100% after being seen below full -> fires full once
      const fullAlerts = tr.evaluateEarbuds({ connected: true, left: { level: 100, charging: true, isStale: false } });
      assert.strictEqual(fullAlerts.length, 1);
      assert.strictEqual(fullAlerts[0].kind, 'earbud-full-battery');
    }

    // 5. AiAssistant list_recordings reads transcriptText
    {
      const ai = new AiAssistantService({
        configPath: path.join(tmpDir, 'ai-b4.json'),
        recorderManager: {
          getList: () => [{ title: '会议', fileName: 'a.m4a', transcriptText: '关键纪要内容', summaryText: '总结' }],
        },
        appPrefs: { get: () => ({ demoMode: false }) },
      });
      const listTool = ai.tools.find((t) => t.name === 'list_recordings');
      const res = await listTool.execute({ keyword: '关键纪要' });
      assert.strictEqual(res.items.length, 1);
      assert.strictEqual(res.items[0].transcriptPreview, '关键纪要内容');
    }

    // 6. note-export: justify -> w:jc w:val="both", image with parens wrapped in <...>
    {
      const mdRes = vnoteHtmlToMarkdown('<img src="https://example.com/a (1).png" alt="pic" />');
      assert.ok(mdRes.markdown.includes('(<https://example.com/a (1).png>)'), `Expected angle-bracketed URL, got: ${mdRes.markdown}`);
      const docxBuf = buildNoteDocxBuffer({
        title: '测试',
        html: '<p style="text-align:justify;">正文</p>',
      });
      assert.ok(Buffer.isBuffer(docxBuf) && docxBuf.length > 0);
      assert.ok(fs.readFileSync(path.join(rootDir, 'src', 'note-export.js'), 'utf8').includes("block.align === 'justify' ? 'both' : block.align"));
    }

    // 7. file-manager: suffix Range bytes=-100 returns 206 bytes 900-999/1000
    {
      const fm = new FileManagerClient();
      let headCode = 0;
      let headHeaders = null;
      const fakeRes = {
        headersSent: false,
        writeHead(c, h) { headCode = c; headHeaders = h; this.headersSent = true; },
        write() { return true; },
        end() {},
        on() {},
        removeListener() {},
      };
      const fakeAdb = {
        statPath: async () => ({ exists: true, isDirectory: false, size: 1000 }),
        spawnFileRangeStream: () => {
          const { EventEmitter } = require('events');
          const child = new EventEmitter();
          child.stdout = new EventEmitter();
          child.kill = () => {};
          process.nextTick(() => {
            child.stdout.emit('data', Buffer.alloc(100, 0x41));
            child.emit('close', 0);
          });
          return { child, offsetInFirst: 0 };
        },
      };
      const fakeConn = { status: 'connected', mode: 'adb', serial: 'TEST', deviceInfo: {} };
      await fm.streamDownload(fakeConn, '/storage/emulated/0/Download/test.bin', fakeRes, {
        rangeHeader: 'bytes=-100',
        adbManager: fakeAdb,
        adbSerial: 'TEST',
      });
      assert.strictEqual(headCode, 206);
      assert.strictEqual(headHeaders['Content-Range'], 'bytes 900-999/1000');
    }

    // 8. app-updater: non-GitHub releaseUrl rejected; fetchJson rejects oversized/downgrade
    {
      const updSrc = fs.readFileSync(path.join(rootDir, 'src', 'app-updater.js'), 'utf8');
      assert.ok(updSrc.includes('Refusing insecure redirect downgrade'));
      assert.ok(updSrc.includes('isAllowedGithubReleaseUrl'));
      assert.strictEqual(typeof fetchJson, 'function');
      assert.strictEqual(typeof checkForUpdates, 'function');
    }

    // 9. cloud-webview-preload origin hardening & version from package.json
    {
      const preloadSrc = fs.readFileSync(path.join(rootDir, 'electron', 'cloud-webview-preload.js'), 'utf8');
      assert.ok(preloadSrc.includes("require('../package.json')"));
      assert.ok(preloadSrc.includes('function isAllowedCloudPostMessageOrigin('));
      assert.ok(!preloadSrc.includes("origin.includes('yun.vivo.com')"));
    }

    // 10. vivoes-bridge reportConnectCenterEvent sends Authorization Bearer
    {
      let gotAuth = '';
      const srv = http.createServer((req, res) => {
        gotAuth = String(req.headers.authorization || '');
        req.resume();
        req.on('end', () => { res.writeHead(200); res.end(''); });
      });
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      try {
        const port = srv.address().port;
        const br = new VivoEsBridge(`http://127.0.0.1:${port}/`, { getCredential: () => 'test-cred-123' });
        await br.reportConnectCenterEvent('12345678-1234-4234-8234-1234567890ab', 0, 'ok');
        assert.strictEqual(gotAuth, 'Bearer test-cred-123');
      } finally {
        await new Promise((r) => srv.close(r));
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testCodeReviewBatch5P3PerfAndWorklet() {
  const rootDir = path.join(__dirname, '..');
  const { BufferQueue } = require('../src/buffer-queue');
  const { ScrcpyVideoParser, ScrcpyAudioParser } = require('../src/scrcpy-mirror');
  const { AnnexBStreamSplitter } = require('../src/adb-mirror');
  const { parseWsClientFrames } = require('../src/web-mirror');

  // 1. BufferQueue cross-chunk reads, indexOf, skip, unpinned consume & slab release
  {
    const q = new BufferQueue();
    const srcA = Buffer.from([0x12, 0x34, 0x56]);
    const srcB = Buffer.from([0x78, 0x9a, 0xbc, 0xde, 0xf0]);
    const srcC = Buffer.from([0x01, 0x02, 0x0d, 0x0a]);
    const srcD = Buffer.from([0x0d, 0x0a, 0xff]);
    q.push(srcA);
    q.push(srcB);
    q.push(srcC);
    q.push(srcD);
    assert.strictEqual(q.length, 15);
    assert.strictEqual(q.peekUInt8(0), 0x12);
    assert.strictEqual(q.peekUInt8(3), 0x78);
    assert.strictEqual(q.readUInt16BE(2), 0x5678);
    assert.strictEqual(q.readUInt32BE(1), 0x3456789a);
    assert.strictEqual(q.readBigUInt64BE(0), 0x123456789abcdef0n);
    assert.strictEqual(q.indexOf('\r\n\r\n'), 10);
    assert.strictEqual(q.indexOf('\r\n\r\n', 11), -1);

    const first4 = q.consume(4);
    assert.deepStrictEqual(first4, Buffer.from([0x12, 0x34, 0x56, 0x78]));
    srcA[0] = 0xee; // mutating original chunk must not mutate consumed Buffer
    assert.strictEqual(first4[0], 0x12);
    assert.strictEqual(q.length, 11);

    q.skip(6);
    assert.strictEqual(q.length, 5);
    assert.strictEqual(q.indexOf('\r\n\r\n'), 0);
    const rest = q.consume(5);
    assert.deepStrictEqual(rest, Buffer.from([0x0d, 0x0a, 0x0d, 0x0a, 0xff]));
    assert.strictEqual(q.length, 0);
    assert.strictEqual(q._chunks.length, 0);
    assert.strictEqual(q._headOffset, 0);
  }

  // 2. ScrcpyVideoParser & ScrcpyAudioParser with fragmented chunks
  {
    const metas = [];
    const frames = [];
    const vParser = new ScrcpyVideoParser({
      expectDummyByte: true,
      onMeta: (m) => metas.push(m),
      onFrame: (f) => frames.push(f),
      onError: (e) => { throw e; },
    });
    const sessionHdr = Buffer.alloc(12);
    sessionHdr.writeBigUInt64BE(1n << 63n, 0);
    sessionHdr.writeUInt32BE(1080, 4);
    sessionHdr.writeUInt32BE(2400, 8);
    const spsPps = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0xe0, 0x1f, 0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x38, 0x80]);
    const cfgHdr = Buffer.alloc(12);
    cfgHdr.writeBigUInt64BE(1n << 62n, 0);
    cfgHdr.writeUInt32BE(spsPps.length, 8);
    const idrPayload = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x00]);
    const idrHdr = Buffer.alloc(12);
    idrHdr.writeBigUInt64BE(1n << 61n, 0);
    idrHdr.writeUInt32BE(idrPayload.length, 8);

    const stream = Buffer.concat([Buffer.from([0x00]), Buffer.from('h264'), sessionHdr, cfgHdr, spsPps, idrHdr, idrPayload]);
    for (let i = 0; i < stream.length; i += 3) {
      vParser.push(stream.subarray(i, Math.min(stream.length, i + 3)));
    }
    assert.deepStrictEqual(metas, [{ width: 1080, height: 2400 }]);
    assert.strictEqual(frames.length, 1);
    assert.strictEqual(frames[0].isKey, true);
    assert.strictEqual(vParser._buf.length, 0);
    assert.strictEqual(vParser._buf._chunks.length, 0);

    const audioFrames = [];
    const aParser = new ScrcpyAudioParser({
      expectDummyByte: false,
      onAudioFrame: (p) => audioFrames.push(p),
      onError: (e) => { throw e; },
    });
    const pcm = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
    const aHdr = Buffer.alloc(12);
    aHdr.writeBigUInt64BE(123n, 0);
    aHdr.writeUInt32BE(pcm.length, 8);
    const aStream = Buffer.concat([Buffer.from('raw\x00'), aHdr, pcm]);
    for (let i = 0; i < aStream.length; i += 2) {
      aParser.push(aStream.subarray(i, Math.min(aStream.length, i + 2)));
    }
    assert.strictEqual(audioFrames.length, 1);
    assert.deepStrictEqual(audioFrames[0], pcm);
    assert.strictEqual(aParser._buf.length, 0);
  }

  // 3. AnnexBStreamSplitter with start codes split across chunk boundaries
  {
    const emitted = [];
    const splitter = new AnnexBStreamSplitter((f) => emitted.push(f));
    const parts = [
      Buffer.from([0x00, 0x00]),
      Buffer.from([0x00, 0x01, 0x67, 0x42, 0xe0, 0x1f, 0x00, 0x00]),
      Buffer.from([0x00, 0x01, 0x68, 0xce, 0x38, 0x80, 0x00, 0x00]),
      Buffer.from([0x01, 0x65, 0xaa, 0xbb, 0xcc, 0x00, 0x00]),
      Buffer.from([0x00, 0x01, 0x41, 0x01, 0x02]),
    ];
    for (const p of parts) splitter.push(p);
    assert.strictEqual(emitted.length, 1);
    assert.strictEqual(emitted[0].isKey, true);
    assert.ok(Buffer.isBuffer(emitted[0].sps) && emitted[0].sps[0] === 0x67);
    assert.ok(Buffer.isBuffer(emitted[0].pps) && emitted[0].pps[0] === 0x68);
  }

  // 4. parseWsClientFrames with legacy initial state.buf & oversized frame close (1009)
  {
    const msg = Buffer.from('hello-buffer-queue', 'utf8');
    const mask = Buffer.from([0x37, 0xfa, 0x21, 0x3d]);
    const masked = Buffer.alloc(msg.length);
    for (let i = 0; i < msg.length; i += 1) masked[i] = msg[i] ^ mask[i % 4];
    const frame = Buffer.concat([Buffer.from([0x81, 0x80 | msg.length]), mask, masked]);

    const got = [];
    const state = { buf: frame.subarray(0, 3) };
    parseWsClientFrames(state, frame.subarray(3, 9), (op, p) => got.push({ op, p }));
    assert.strictEqual(got.length, 0);
    parseWsClientFrames(state, frame.subarray(9), (op, p) => got.push({ op, p }));
    assert.strictEqual(got.length, 1);
    assert.strictEqual(got[0].op, 0x1);
    assert.strictEqual(got[0].p.toString('utf8'), 'hello-buffer-queue');
    assert.strictEqual(state.queue.length, 0);

    const closed = [];
    const badHdr = Buffer.alloc(10);
    badHdr[0] = 0x82;
    badHdr[1] = 0x80 | 127;
    badHdr.writeBigUInt64BE(BigInt(9 * 1024 * 1024), 2);
    parseWsClientFrames(state, badHdr, (op, p) => closed.push({ op, p }));
    assert.strictEqual(closed.length, 1);
    assert.strictEqual(closed[0].op, 0x8);
    assert.deepStrictEqual(closed[0].p, Buffer.from([0x03, 0xf1]));
    assert.strictEqual(state.queue.length, 0);
  }

  // 5. relay-popup.html AudioWorkletNode upgrade with fallback and proper teardown
  {
    const relayHtml = fs.readFileSync(path.join(rootDir, 'public', 'relay-popup.html'), 'utf8');
    assert.ok(relayHtml.includes('AudioWorkletNode'));
    assert.ok(relayHtml.includes('audioWorklet.addModule'));
    assert.ok(relayHtml.includes('vivo-call-mic-processor'));
    assert.ok(relayHtml.includes('URL.revokeObjectURL'));
    assert.ok(relayHtml.includes('createScriptProcessor'));
  }

  // 6. createAppServer exports idempotent dispose()
  {
    const app = createAppServer({ callbackPort: 0 });
    assert.strictEqual(typeof app.dispose, 'function');
    app.adbManager.disconnectAllWireless = async () => ({ ok: true, disconnected: [], failed: [] });
    await app.dispose({ stopServiceManager: false });
    await app.dispose({ stopServiceManager: false }); // idempotent second call
  }
}

async function testRemotePcOfficialSettingsParity() {
  const { EventEmitter } = require('events');
  const rootDir = path.join(__dirname, '..');
  const {
    validateCustomRemotePassword,
    VivoRemotePcService,
    VivoRemotePcDetector,
  } = require('../src/remote-pc');

  // 1. No powershell substring anywhere in src/remote-pc.js
  const remotePcSrc = fs.readFileSync(path.join(rootDir, 'src', 'remote-pc.js'), 'utf8');
  assert.ok(!/powershell/i.test(remotePcSrc), 'src/remote-pc.js must not contain powershell');

  // 2. Password validator rules matching official vivoControl
  assert.strictEqual(validateCustomRemotePassword('').ok, false);
  assert.strictEqual(validateCustomRemotePassword('Abc123').ok, false); // < 8
  assert.strictEqual(validateCustomRemotePassword('Abcd123456789012').ok, false); // > 15
  assert.strictEqual(validateCustomRemotePassword('12345678').ok, false); // digits only
  assert.strictEqual(validateCustomRemotePassword('abcdefgh').ok, false); // letters only
  assert.strictEqual(validateCustomRemotePassword('Abcd123!').ok, false); // symbol
  assert.strictEqual(validateCustomRemotePassword('Abcd1234').ok, true);

  // 3. Full VivoRemotePcService cloud safety APIs, IPC preventSleep & auto-refresh on stopControl
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-rc-settings-'));
  const fakeDepends = path.join(tmpDir, 'depends');
  fs.mkdirSync(path.join(fakeDepends, 'x64'), { recursive: true });
  fs.writeFileSync(path.join(fakeDepends, 'vivo_remote_service.exe'), 'fake-exe');
  fs.writeFileSync(path.join(fakeDepends, 'x64', 'vivo_rtc.dll'), 'fake-rtc');
  fs.writeFileSync(path.join(fakeDepends, 'eXosip.dll'), 'fake-sip');

  const apiCalls = [];
  let refreshPwdCalls = 0;
  let svcRef = null;
  const mockHttp = async (urlStr, opts = {}) => {
    apiCalls.push({ urlStr, method: opts.method || 'GET', body: opts.body });
    if (urlStr.includes('/remote-desk/v1/device/maodun/regist')) {
      return {
        statusCode: 200,
        json: {
          code: 0,
          data: {
            deviceNo: '112233445',
            deviceToken: 'tok-init',
            priDeviceToken: 'pri-init',
            tempPassword: svcRef._cipher.encrypt('Aa1234'),
          },
        },
      };
    }
    if (urlStr.includes('/remote-desk/v1/device/maodun/config')) {
      return { statusCode: 200, json: { code: 0, data: { verificationType: 1, updateFrequency: 1, password: null } } };
    }
    if (urlStr.includes('/remote-desk/v1/device/maodun/refreshTempPassword')) {
      refreshPwdCalls += 1;
      return { statusCode: 200, json: { code: 0, data: { tempPassword: svcRef._cipher.encrypt(`New${refreshPwdCalls}23`) } } };
    }
    if (
      urlStr.includes('/remote-desk/v1/device/maodun/passwordV2') ||
      urlStr.includes('/remote-desk/v1/device/safety/setting') ||
      urlStr.includes('/remote-desk/v1/device/tempPassword/frequency')
    ) {
      return { statusCode: 200, json: { code: 0, data: true } };
    }
    return { statusCode: 404, json: { code: -1, msg: 'not found' } };
  };

  class MockPipe extends EventEmitter {
    constructor() {
      super();
      this.sent = [];
    }
    async start() { return '\\\\.\\pipe\\mock-rc-settings'; }
    sendToService(id, value) {
      this.sent.push({ id, value });
      if (id === 'destroyApp') setTimeout(() => this.emit('service-message', { id: 'destroyAppAck' }), 10);
      return true;
    }
    async stop() {}
  }

  let activePipe = null;
  const svc = new VivoRemotePcService({
    detector: new VivoRemotePcDetector({ platform: 'win32', existsSync: () => false, queryRegistryFn: async () => [] }),
    dataDir: tmpDir,
    env: { VIVO_REMOTE_PC_DEPENDS_DIR: fakeDepends },
    httpRequestFn: mockHttp,
    pipeServerFactory: () => { activePipe = new MockPipe(); return activePipe; },
    spawnFn: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.kill = () => { child.killed = true; child.exitCode = 0; child.emit('exit', 0, null); };
      setTimeout(() => {
        activePipe.emit('service-connect');
        activePipe.emit('service-message', { id: 'checkServiceAck', value: 'ok' });
        activePipe.emit('service-message', { id: 'deviceReadyState', value: { type: 'updateState', value: 'success' } });
      }, 15);
      return child;
    },
  });
  svcRef = svc;

  try {
    await svc.start();
    await new Promise((r) => setTimeout(r, 60));

    // Reject verificationType=2 without custom password
    let rejected = false;
    try {
      await svc.updateConfigAsync({ verificationType: 2 });
    } catch (err) {
      rejected = err.statusCode === 400;
    }
    assert.strictEqual(rejected, true, 'should reject safety-only mode without custom password');

    // Full settings update hits all 3 official cloud endpoints + IPC changePowerBatterySetting
    const st = await svc.updateConfigAsync({
      customPassword: 'Abcd1234',
      verificationType: 3,
      updateFrequency: 3,
      autoStart: true,
      preventSleep: true,
      autoLockScreen: true,
    });
    assert.strictEqual(st.autoStart, true);
    assert.strictEqual(st.preventSleep, true);
    assert.strictEqual(st.verificationType, 3);
    assert.strictEqual(st.updateFrequency, 3);
    assert.strictEqual(st.autoLockScreen, true);
    assert.strictEqual(st.hasCustomPassword, true);
    assert.strictEqual(svc.isAutoStartEnabled(), true);

    const pwdCall = apiCalls.find((c) => c.urlStr.includes('/remote-desk/v1/device/maodun/passwordV2'));
    assert.ok(pwdCall && pwdCall.method === 'PUT' && pwdCall.body && pwdCall.body.cipherText && pwdCall.body.password);
    assert.strictEqual(svc._cipher.decrypt(pwdCall.body.password), 'Abcd1234');
    const safeCall = apiCalls.find((c) => c.urlStr.includes('/remote-desk/v1/device/safety/setting'));
    assert.ok(safeCall && safeCall.method === 'PUT' && safeCall.body.safetyType === 3);
    const freqCall = apiCalls.find((c) => c.urlStr.includes('/remote-desk/v1/device/tempPassword/frequency'));
    assert.ok(freqCall && freqCall.method === 'PUT' && freqCall.body.frequency === 3);
    assert.ok(activePipe.sent.some((m) => m.id === 'changePowerBatterySetting' && m.value === true));

    // checkServiceAck checks power battery setting; false ack sets warning; failed result rolls back
    activePipe.sent.length = 0;
    activePipe.emit('service-message', { id: 'checkServiceAck', value: 'ok' });
    assert.ok(activePipe.sent.some((m) => m.id === 'checkPowerBatterySetting'));
    activePipe.emit('service-message', { id: 'checkPowerBatterySettingAck', value: false });
    assert.strictEqual((await svc.getStatus()).powerBatteryModifiedWarning, true);
    activePipe.emit('service-message', { id: 'checkPowerBatterySettingAck', value: true });
    assert.strictEqual((await svc.getStatus()).powerBatteryModifiedWarning, false);

    activePipe.emit('service-message', { id: 'setAllPowerBatterySettingsResult', value: { type: 'setting', result: 0 } });
    assert.strictEqual((await svc.getStatus()).preventSleep, false);

    // stopControl refreshes temp password when updateFrequency===3 and verificationType!==2
    const beforeRef = refreshPwdCalls;
    activePipe.emit('service-message', { id: 'deviceReadyState', value: { type: 'stopControl', value: 'success' } });
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(refreshPwdCalls, beforeRef + 1);

    // verificationType===2 (safety password only) must NOT auto-refresh temp password on stopControl
    await svc.updateConfigAsync({ verificationType: 2 });
    const beforeRef2 = refreshPwdCalls;
    activePipe.emit('service-message', { id: 'deviceReadyState', value: { type: 'stopControl', value: 'success' } });
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(refreshPwdCalls, beforeRef2);
    await svc.stop();

    // 4. REST route POST /api/remote-pc/config returns 400 for invalid password and 200 for valid settings
    const app = createAppServer({ callbackPort: 0, remotePcServiceOptions: { dataDir: path.join(tmpDir, 'srv') } });
    const port = await listenWithRetry(app.server, 0);
    const postJson = (p, body) =>
      new Promise((resolve, reject) => {
        const data = JSON.stringify(body || {});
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
    try {
      const bad = await postJson('/api/remote-pc/config', { customPassword: '123' });
      assert.strictEqual(bad.statusCode, 400);
      const ok = await postJson('/api/remote-pc/config', {
        autoStart: true,
        preventSleep: true,
        updateFrequency: 2,
        autoLockScreen: true,
      });
      assert.strictEqual(ok.statusCode, 200);
      assert.strictEqual(ok.data.autoStart, true);
      assert.strictEqual(ok.data.preventSleep, true);
      assert.strictEqual(ok.data.updateFrequency, 2);
      assert.strictEqual(ok.data.autoLockScreen, true);
    } finally {
      app.adbManager.disconnectAllWireless = async () => ({ ok: true, disconnected: [], failed: [] });
      await app.dispose({ stopServiceManager: false });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. UI & Electron auto-start checks
  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  for (const needle of [
    'id="rcAutoStartToggle"',
    'id="rcPreventSleepToggle"',
    'name="rcVerifyType"',
    'name="rcUpdateFreq"',
    'id="rcAutoLockToggle"',
    '开机自动启动远控PC',
    '插入电源时，电脑将不会休眠，以便可随时控制电脑',
    '仅使用临时密码',
    '仅使用安全密码',
    '临时密码和安全密码都可以使用',
    '每日（每日凌晨自动更新）',
    '每次远控后',
    '自动锁定屏幕',
  ]) {
    assert.ok(indexHtml.includes(needle), `public/index.html missing Remote PC setting: ${needle}`);
  }
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  assert.ok(mainJs.includes('runtime.remotePcService.isAutoStartEnabled()'));
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
