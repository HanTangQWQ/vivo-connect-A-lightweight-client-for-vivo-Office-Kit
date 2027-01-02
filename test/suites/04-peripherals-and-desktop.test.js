'use strict';

const {
  ROOT_DIR,
  readFrontendBundle,
  APP_FUNCTION_PKG,
  AdbManager,
  AdbMirrorSession,
  AdbMusicMonitor,
  AdbMusicVisualizer,
  AnnexBStreamSplitter,
  CALL_STATE,
  CameraShareManager,
  ClipboardSyncManager,
  DEVICE_TYPES,
  DIALOG_TYPES,
  DeviceRegistry,
  ES_ERROR_MAP,
  EventEmitter,
  ExtScreenManager,
  FileManagerClient,
  HANDOFF_PC_ACTION,
  MEDIA_CONTROL_PREFIX,
  NOTE_ACTION_CODE,
  NOTE_WS_CODE,
  NoteMaodunCipher,
  PC_MODE_HASH_ID,
  PcModeManager,
  PcsuiteCallbackServer,
  QrConnectManager,
  SavedDevicesStore,
  ScrcpyAudioParser,
  ScrcpyMirrorSession,
  ScrcpyVideoParser,
  ScreenMirrorManager,
  SimpleWebSocket,
  TELECOM_EVENT,
  TaskRelayManager,
  VCAM_FRIENDLY_NAME,
  VivoAccountManager,
  VivoCalendarManager,
  VivoConnector,
  VivoEsAuthServer,
  VivoEsBridge,
  VivoEsServiceManager,
  VivoNotesManager,
  VivoRecorderManager,
  WebMirrorManager,
  analyzePcmSpectrum,
  assert,
  buildAvcCodecString,
  buildCalendarContentHash,
  buildEvdevGrabDex,
  buildNoteDocxBuffer,
  buildNoteMarkdownZipBuffer,
  buildPcConfigPayload,
  buildTouchGuardShellScript,
  buildTrackKey,
  buildWsServerFrame,
  classifyRecordCategory,
  classifyScrcpyError,
  compareNotesForDisplay,
  computeAlignedSize,
  createAppServer,
  createSingleFileTar,
  createZipBuffer,
  crypto,
  decodeEsFrame,
  decodeMaskedClientFrame,
  decodeStepTrace,
  encodeEsFrame,
  encodeScrcpyKeycode,
  encodeScrcpyScroll,
  encodeScrcpySetDisplayPower,
  encodeScrcpyStartApp,
  encodeScrcpyText,
  encodeScrcpyTouch,
  extractAdtsPayload,
  extractAnnexBPayload,
  extractH264Nalus,
  extractNotePlainText,
  extractTarResponseStream,
  formatBrandLabel,
  formatCalendarDisplayName,
  fs,
  generateToken,
  getActiveLanInterfaces,
  hasActiveTaskOnDisplay,
  hasVisibleWindowOnDisplay,
  http,
  inferAdbDeviceType,
  isCloudEventUuid,
  isDisplayPowerOffSupportedOutput,
  isLikelyImageBuffer,
  isPadModelHint,
  isPhysicalPowerKeyDownLine,
  isVivoFamilyBrand,
  listenWithRetry,
  mapPcModeAuthError,
  markdownToVnoteHtml,
  maskHostName,
  mergeLrcWithTranslation,
  net,
  normalizeFileItems,
  normalizeListPath,
  os,
  parseAdbDisplaySize,
  parseAdbForegroundPackage,
  parseAdbMdnsServices,
  parseAppFunctionOutput,
  parseCandidateIps,
  parseDeviceLyricsPayload,
  parseDfStorageOutput,
  parseDumpsysMediaSession,
  parseIncomingClipboardPayload,
  parseLrcLyrics,
  parsePlaybackStateData,
  parseScrcpyAppList,
  parseScrcpyNewDisplayIdFromLog,
  parseScrcpyVirtualDisplayId,
  parseSsdpPacket,
  parseTouchscreenEventPaths,
  parseWlanIpOutput,
  parseWmDensityOutput,
  parseWmSizeOutput,
  parseWsClientFrames,
  parseZipEntries,
  path,
  pickBestApkIconEntry,
  readImageDimensions,
  resolveAppDisplayName,
  resolveCalendarColorHex,
  resolveMarketName,
  resolveNextLoopModeAfterSwitch,
  resolveOfficialPcDeviceId,
  resolvePcReceiveDir,
  resolvePhysicalDir,
  rsaEncryptPid,
  sanitizeExportFileName,
  sendWsTextFrame,
  vnoteHtmlToMarkdown,
  vnoteHtmlToPlainText,
  zlib,
} = require('../helpers/test-utils');

async function testCloudProtoAndCloudConnectEndToEnd() {
  const crypto = require('crypto');
  const proto = require('../../src/cloud-proto');
  const { CloudConnectManager, CLOUD_MODULES } = require('../../src/cloud-connect');
  const { SimpleWebSocket } = require('../../src/ws-client');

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
  const html = readFrontendBundle();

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
  const { AppPrefsStore } = require('../../src/app-prefs');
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
    const html = readFrontendBundle();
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
  const html = readFrontendBundle();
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
  } = require('../../src/cloud-connect');
  const { parseProxyUrl } = require('../../src/ws-client');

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
  const { WebDavDriveManager } = require('../../src/webdav-drive');
  const { VdfsManager } = require('../../src/vdfs-manager');
  const { CLOUD_MODULES } = require('../../src/cloud-connect');
  const { SimpleWebSocket } = require('../../src/ws-client');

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
      const html = readFrontendBundle();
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
  const { VivoAccountManager, CLOUD_SERVICE_PAGES } = require('../../src/vivo-account');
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

    const rootDir = path.join(__dirname, '..', '..');
    const preloadPath = path.join(rootDir, 'electron', 'cloud-webview-preload.js');
    assert.ok(fs.existsSync(preloadPath), 'cloud-webview-preload.js must exist');
    const preloadSrc = fs.readFileSync(preloadPath, 'utf8');
    const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
    const mainPreload = fs.readFileSync(path.join(rootDir, 'electron', 'main-preload.js'), 'utf8');
    const indexHtml = readFrontendBundle();

    assert.ok(preloadSrc.includes('CloudSuiteServer'));
    assert.ok(preloadSrc.includes('cloud-download'));
    assert.ok(preloadSrc.includes('cloud-open-external'));
    assert.ok(mainJs.includes('webviewTag: true'));
    assert.ok(mainJs.includes('persist:vivo-cloud'));
    assert.ok(mainJs.includes("ipcMain.handle('cloud-webview-preload-url'"));
    assert.ok(mainJs.includes("ipcMain.handle('cloud-webview-download'"));
    assert.ok(mainPreload.includes('vivoCloudWebview'));
    for (const marker of [
      'data-sidebar-group="cloud">云服务<',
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
  const { AppPrefsStore, DEFAULT_SIDEBAR_VISIBLE } = require('../../src/app-prefs');
  const { parseStorageSizeToBytes, normalizeDeviceStorageInfo } = require('../../src/vivo-connector');
  const { VivoRemotePcDetector } = require('../../src/remote-pc');
  const { VivoNotesManager, classifyDocType } = require('../../src/vivo-notes');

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
    const indexHtml = readFrontendBundle();
    const idxNotesNav = indexHtml.indexOf('data-sidebar-key="notes"');
    const idxDocsNav = indexHtml.indexOf('data-sidebar-key="docs"');
    const idxToolsLabel = indexHtml.indexOf('data-sidebar-group="tools"');
    const idxCloudLabel = indexHtml.indexOf('data-sidebar-group="cloud"');
    assert.ok(idxNotesNav > 0 && idxDocsNav > idxNotesNav, 'docs nav must appear directly below notes');
    assert.ok(idxToolsLabel > 0 && idxCloudLabel > idxToolsLabel, '云服务 must appear below 工具');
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
    const { parseRegQueryUninstallOutput } = require('../../src/remote-pc');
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

    const rootDir = path.join(__dirname, '..', '..');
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
    const { normalizeSidebarOrder, DEFAULT_SIDEBAR_ORDER, SIDEBAR_ORDER_VERSION } = require('../../src/app-prefs');
    assert.deepStrictEqual(DEFAULT_SIDEBAR_ORDER.items.tools, ['connect', 'relay', 'camera', 'earbuds', 'stylus', 'logs']);
    assert.strictEqual(SIDEBAR_ORDER_VERSION, 2);
    const customOrder = normalizeSidebarOrder({
      groups: ['cloud', 'tools', 'apps', 'devices'],
      items: {
        apps: ['docs', 'connect', 'notes', 'recorder'],
      },
    });
    assert.deepStrictEqual(customOrder.groups, ['cloud', 'tools', 'apps', 'devices', 'other']);
    assert.deepStrictEqual(customOrder.items.other, ['extras']);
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
    assert.deepStrictEqual(reloadedOrder.groups, ['cloud', 'tools', 'apps', 'devices', 'other']);
    assert.deepStrictEqual(reloadedOrder.items.other, ['extras']);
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
    const { launchDetachedWindowsExe } = require('../../src/remote-pc');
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
    const { PcsuiteCallbackServer } = require('../../src/callback-server');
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
  } = require('../../src/global-search');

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
  const html = readFrontendBundle();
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
  const { AppPrefsStore } = require('../../src/app-prefs');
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
    const html = readFrontendBundle();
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
    const mainJs = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
    const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'mirror.html'), 'utf8');
    const relayHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'relay-popup.html'), 'utf8');
    assert.ok(mainJs.includes('currentAppPrefs.demoMode'));
    assert.ok(mirrorHtml.includes('/api/app/prefs') && mirrorHtml.includes('applyMirrorDeviceTitle'));
    assert.ok(relayHtml.includes('/api/app/prefs') && relayHtml.includes('maskRelayDeviceName'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testAiAssistantConfirmationAndTools() {
  const { AiConfigStore, AiAssistantService, normalizeChatCompletionsUrl, OFFICIAL_UPLOAD_DIR } = require('../../src/ai-assistant');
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
    const indexHtml = readFrontendBundle();
    const aiHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'ai-assistant.html'), 'utf8');
    const mainJs = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');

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
  const { AppPrefsStore } = require('../../src/app-prefs');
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
    const mainJs = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
    assert.ok(mainJs.includes('function applyAutoLaunchSettings('));
    assert.ok(mainJs.includes('app.setLoginItemSettings('));
    assert.ok(mainJs.includes('--autostart-minimized'));
    assert.ok(mainJs.includes('onApplyAutoLaunch: (nextPrefs) => applyAutoLaunchSettings(nextPrefs)'));

    const indexHtml = readFrontendBundle();
    assert.ok(indexHtml.includes('id="autoLaunchCheck"') && indexHtml.includes('id="autoLaunchMinimizedCheck"'));
    assert.ok(indexHtml.includes('async function setAutoLaunch(') && indexHtml.includes('async function setAutoLaunchMinimized('));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testTrayBatteryAlertsRelayAnimAndCloudTranscript() {
  const { BatteryAlertTracker, buildTrayBatterySummary, TRAY_TOOLTIP_MAX } = require('../../src/battery-monitor');
  const { formatCloudTranscriptData, VivoRecorderManager } = require('../../src/vivo-recorder');
  const { AdbManager } = require('../../src/adb-manager');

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
  assert.deepStrictEqual(bat, { batteryLevel: 64, batteryCharging: true, batteryChargingWatts: null });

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
  const rootDir = path.join(__dirname, '..', '..');
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  assert.ok(mainJs.includes('onBatteryStateChange: (summary) => updateTraySummary(summary)'));
  assert.ok(mainJs.includes('onDesktopNotify: (alert) => showDesktopNotification(alert)'));
  assert.ok(mainJs.includes('ensureAppTray();'));
  assert.ok(mainJs.includes('new Notification('));

  const relayHtml = fs.readFileSync(path.join(rootDir, 'public', 'relay-popup.html'), 'utf8');
  assert.ok(relayHtml.includes('@keyframes popOut'));
  assert.ok(relayHtml.includes('.card.leaving'));
  assert.ok(relayHtml.includes('dismissCallCard('));

  const indexHtml = readFrontendBundle();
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
  const { AdbManager } = require('../../src/adb-manager');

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
  assert.deepStrictEqual(sysfsBat, { batteryLevel: 58, batteryCharging: true, batteryChargingWatts: null });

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
  const { AppPrefsStore } = require('../../src/app-prefs');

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
    const indexHtml = readFrontendBundle();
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
  } = require('../../src/adb-manager');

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
  const mainJs = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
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
  } = require('../../src/task-relay');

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
    const indexHtml = readFrontendBundle();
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
  const { AiAssistantService } = require('../../src/ai-assistant');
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
    const indexHtml = readFrontendBundle();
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

    const aiHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'ai-assistant.html'), 'utf8');
    for (const marker of ['/api/ai/chat/stream', '/api/ai/chat/abort', '/api/ai/sessions', 'AI_WORKFLOWS', 'abortGeneration', 'sessionDrawer']) {
      assert.ok(aiHtml.includes(marker), `ai-assistant.html missing expected feature marker: ${marker}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testTypographySettingsFontImportAndAiTitlebarGuards() {
  const { AppPrefsStore, DEFAULT_FONT_SIZE, MIN_FONT_SIZE, MAX_FONT_SIZE } = require('../../src/app-prefs');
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
    const indexHtml = readFrontendBundle();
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

    const aiHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'ai-assistant.html'), 'utf8');
    assert.ok(aiHtml.includes('white-space: nowrap;') && aiHtml.includes('flex-shrink: 0;'));
    assert.ok(aiHtml.includes('@media (max-width: 500px)'));
    assert.ok(aiHtml.includes('syncTypography') && aiHtml.includes('vivoCustomFontStyle'));
    assert.ok(
      aiHtml.includes('Consolas, ui-monospace, var(--app-font-family), monospace'),
      'ai-assistant monospace stacks must fall back to --app-font-family for CJK text'
    );

    const mainJs = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
    const aiWinSlice = mainJs.slice(mainJs.indexOf('function computeAiAssistantWindowBounds('), mainJs.indexOf('function closeMirrorWindow('));
    assert.ok((aiWinSlice.includes('preferredWidth = 440') || aiWinSlice.includes('width: 440')) && aiWinSlice.includes('minWidth: 360'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testSlashCommandsAndAiWindowRightPlacement() {
  const { AppPrefsStore } = require('../../src/app-prefs');
  const { SavedDevicesStore } = require('../../src/device-history');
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
    const { inferDeviceFormFactor } = require('../../src/adb-manager');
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

    const heroIdxHtml = readFrontendBundle();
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
    const mainJs = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
    for (const marker of ['computeAiAssistantWindowBounds', 'shiftMainX', 'onRestartApp', 'onRestartDependencies', 'onFactoryReset', 'app.relaunch(']) {
      assert.ok(mainJs.includes(marker), `main.js missing ${marker}`);
    }
    const indexHtml = readFrontendBundle();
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
  const publicDir = path.join(__dirname, '..', '..', 'public');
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
    const html = name === 'index.html' ? readFrontendBundle() : fs.readFileSync(path.join(publicDir, name), 'utf8');
    for (const marker of commonMarkers) {
      assert.ok(html.includes(marker), `${name} missing touch-glow marker: ${marker}`);
    }
    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
    assert.ok(scripts.length > 0, `${name} should contain inline script`);
    scripts.forEach((code, idx) => {
      new vm.Script(code, { filename: `${name}#${idx}` });
    });
  }

  const indexHtml = readFrontendBundle();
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
  const { AppPrefsStore, readStartupGpuDisabled } = require('../../src/app-prefs');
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
  const mainJs = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  const readGpuIdx = mainJs.indexOf('readStartupGpuDisabled(startupAppPrefsPath)');
  const disableGpuIdx = mainJs.indexOf('app.disableHardwareAcceleration()');
  const whenReadyIdx = mainJs.indexOf('app.whenReady()');
  assert.ok(readGpuIdx > 0 && disableGpuIdx > readGpuIdx && whenReadyIdx > disableGpuIdx,
    'main.js must call app.disableHardwareAcceleration() synchronously before app.whenReady()');
  assert.ok(mainJs.includes('gpuDisabledAtLaunch'), 'main.js must pass gpuDisabledAtLaunch to createAppServer');
  assert.ok(mainJs.includes('canToggleGpuAcceleration: true'), 'main.js must pass canToggleGpuAcceleration: true to createAppServer');

  // 4. UI guards and script syntax across all 3 windows
  const publicDir = path.join(__dirname, '..', '..', 'public');
  const indexHtml = readFrontendBundle();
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
    const html = name === 'index.html' ? readFrontendBundle() : fs.readFileSync(path.join(publicDir, name), 'utf8');
    assert.ok(html.includes('data-reduce-motion'), `${name} missing data-reduce-motion`);
    assert.ok(html.includes('data-touch-glow-off'), `${name} missing data-touch-glow-off`);
    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
    scripts.forEach((code, idx) => new vm.Script(code, { filename: `${name}#${idx}` }));
  }
}

async function testRelayPopupPerCardExpiryAndHoverRecovery() {
  const vm = require('vm');
  const publicDir = path.join(__dirname, '..', '..', 'public');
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
  const indexHtml = readFrontendBundle();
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
  const indexHtml = readFrontendBundle();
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
  const vizSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'adb-music-visualizer.js'), 'utf8');
  assert.ok(!vizSrc.includes('灵动岛'), 'adb-music-visualizer.js must not contain 灵动岛');

  const { parseWindowsDwmAccentColor } = require('../../src/server');
  assert.strictEqual(parseWindowsDwmAccentColor('    AccentColor    REG_DWORD    0xff5cabb9', 'abgr'), '#b9ab5c');
  assert.strictEqual(parseWindowsDwmAccentColor('    ColorizationColor    REG_DWORD    0xc4b9ab5c', 'argb'), '#b9ab5c');
  assert.strictEqual(parseWindowsDwmAccentColor('ERROR: The system was unable to find the specified registry key', 'abgr'), '');

  const preloadSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main-preload.js'), 'utf8');
  assert.ok(preloadSrc.includes('getWindowsAccentColor'), 'main-preload.js must expose getWindowsAccentColor');
  assert.ok(preloadSrc.includes('onWindowsAccentColorChange'), 'main-preload.js must expose onWindowsAccentColorChange');
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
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
  const { PC_LOCAL_SERIAL, resolvePcAppDisplayName, parsePcMusicResponseLine } = require('../../src/pc-music');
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

  const pcMusicSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'pc-music.js'), 'utf8');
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
    indexHtml.includes('displayLines[curDispIdx - 1]') ||
    (indexHtml.includes('for (let i = curDispIdx - 1; i >= 0; i -= 1)') && indexHtml.includes('prevEntry = displayLines[i]')),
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
  const mainJsSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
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
  const rootDir = path.join(__dirname, '..', '..');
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

  const { generateInnoScript } = require('../../scripts/pack-installer');
  const issWithIcon = generateInnoScript({
    appVersion: '1.3.7',
    tag: 'v1.3.7',
    sourceDir: 'C:\\src',
    outputDir: 'C:\\out',
    outputBaseName: 'setup',
    setupIconFile: 'C:\\src\\assets\\icon.ico',
  });
  assert.ok(issWithIcon.includes('SetupIconFile=C:\\src\\assets\\icon.ico'), 'generateInnoScript must emit SetupIconFile when provided');

  // Verify index.html & companion HTMLs use the new icon and choreographed startup splash
  const indexHtml = readFrontendBundle();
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

const tests = [
  ['testCloudProtoAndCloudConnectEndToEnd', testCloudProtoAndCloudConnectEndToEnd],
  ['testSidebarUnifiedTipsAndErrorToastGuards', testSidebarUnifiedTipsAndErrorToastGuards],
  ['testCustomWallpaperAndWallpaperAccentExtraction', testCustomWallpaperAndWallpaperAccentExtraction],
  ['testServiceManagerElevationAndAutoStartFlow', testServiceManagerElevationAndAutoStartFlow],
  ['testCloudWsProxyConnectAndTlsRetry', testCloudWsProxyConnectAndTlsRetry],
  ['testWebDavDriveAndVdfsNativeOpenEndToEnd', testWebDavDriveAndVdfsNativeOpenEndToEnd],
  ['testCloudServicesWebviewAndSsoFlow', testCloudServicesWebviewAndSsoFlow],
  ['testDocsRemotePcSidebarUpdateAndStorage', testDocsRemotePcSidebarUpdateAndStorage],
  ['testGlobalSearchEndToEnd', testGlobalSearchEndToEnd],
  ['testDemoModeAndSidebarNavClippingFix', testDemoModeAndSidebarNavClippingFix],
  ['testAiAssistantConfirmationAndTools', testAiAssistantConfirmationAndTools],
  ['testAutoLaunchSettingAndElectronGuard', testAutoLaunchSettingAndElectronGuard],
  ['testTrayBatteryAlertsRelayAnimAndCloudTranscript', testTrayBatteryAlertsRelayAnimAndCloudTranscript],
  ['testWirelessAdbBatteryReadingAndCleanup', testWirelessAdbBatteryReadingAndCleanup],
  ['testPreconnectIpAutoFillMdnsAndAutoWirelessAdb', testPreconnectIpAutoFillMdnsAndAutoWirelessAdb],
  ['testUdpMdnsFallbackAndTrayCloseBehaviorConsistency', testUdpMdnsFallbackAndTrayCloseBehaviorConsistency],
  ['testTaskRelayAppFilterAndDndSchedule', testTaskRelayAppFilterAndDndSchedule],
  ['testAiStreamingAbortSessionsAndWorkflows', testAiStreamingAbortSessionsAndWorkflows],
  ['testTypographySettingsFontImportAndAiTitlebarGuards', testTypographySettingsFontImportAndAiTitlebarGuards],
  ['testSlashCommandsAndAiWindowRightPlacement', testSlashCommandsAndAiWindowRightPlacement],
  ['testTouchGlowThemeEffects', testTouchGlowThemeEffects],
  ['testPerformanceSettingsAndGpuAcceleration', testPerformanceSettingsAndGpuAcceleration],
  ['testRelayPopupPerCardExpiryAndHoverRecovery', testRelayPopupPerCardExpiryAndHoverRecovery],
  ['testAdbMusicAppFunctionsAndDynamicIsland', testAdbMusicAppFunctionsAndDynamicIsland],
  ['testAppIconAssetsSplashAndPackaging', testAppIconAssetsSplashAndPackaging],
];

module.exports = { tests };

if (require.main === module) {
  (async () => {
    for (const [name, fn] of tests) {
      await fn();
      console.log('[PASS] ' + name);
    }
    console.log('SUITE PASSED (' + tests.length + '/' + tests.length + ')');
  })().catch((err) => {
    console.error('SUITE FAILED:', err);
    process.exit(1);
  });
}
