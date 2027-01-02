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
  const { VivoConnector } = require('../../src/vivo-connector');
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
  const indexHtml = readFrontendBundle();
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
  assert.ok(indexHtml.includes('<option value="adb">ADB Scrcpy</option>'));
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
  const indexHtml = readFrontendBundle();
  assert.ok(indexHtml.includes('id="btnDisconnectWirelessAdb"'));
  assert.ok(indexHtml.includes('vivo_adb_wireless_history'));
  assert.ok(indexHtml.includes('同步云端笔记到电脑'));
  assert.ok(indexHtml.includes('id="noteUnsavedModal"'));
  assert.ok(indexHtml.includes('id="noteMediaLightbox"'));
  assert.ok(indexHtml.includes('openHdwPageLightbox'));
  assert.ok(indexHtml.includes('downloadHandwritingPages'));
  assert.ok(indexHtml.includes("document.body.classList.contains('note-standalone') ? 500 : 250"));
  assert.ok(!indexHtml.includes('id="mirrorAudioSelect"'), 'Audio output selector should live in mirror.html, not Home page');

  const mirrorHtml = fs.readFileSync(path.resolve(__dirname, '..', '..', 'public', 'mirror.html'), 'utf8');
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
  const twsProto = require('../../src/vivo-tws-protocol');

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
    const indexHtml = readFrontendBundle();
    assert.ok(indexHtml.includes('id="page-earbuds"'));
    assert.ok(indexHtml.includes('data-page="earbuds"'));
    assert.ok(indexHtml.includes('耳机专区'));
  } finally {
    app.vivoTws.stop();
    await new Promise((r) => app.server.close(r));
  }
}

async function testOppoAndHuaweiEarbudProtocolsAndDemos() {
  const oppoProto = require('../../src/oppo-tws-protocol');
  const hwProto = require('../../src/huawei-tws-protocol');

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
    const indexHtml = readFrontendBundle();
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
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8'));
  assert.strictEqual(pkg.version, '1.3.7');

  const updater = require('../../src/app-updater');
  assert.strictEqual(updater.compareSemver('1.3.7', '1.3.0'), 1);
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
          tag_name: mode === 'same' ? 'v1.3.7' : 'v1.4.0',
          name: mode === 'same' ? 'v1.3.7' : 'v1.4.0 Release',
          html_url: `${updater.REPO_URL}/releases/tag/${mode === 'same' ? 'v1.3.7' : 'v1.4.0'}`,
          published_at: '2026-12-18T12:00:00Z',
          body: 'Fix & polish',
        })
      );
      return;
    }
    if (req.url.includes('/tags')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(mode === '404-empty' ? [] : [{ name: 'v1.3.8' }, { name: 'v1.0.0' }]));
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
    assert.strictEqual(infoRes.data.version, '1.3.7');
    assert.strictEqual(infoRes.data.repoUrl, 'https://github.com/HanTangQWQ/vivo-connect-A-lightweight-client-for-vivo-Office-Kit');
    assert.strictEqual(infoRes.data.authorUrl, 'https://github.com/HanTangQWQ');

    // 2. /api/app/prefs persistence & invalid normalization
    const { DEFAULT_SIDEBAR_VISIBLE, normalizeSidebarOrder, SIDEBAR_ORDER_VERSION } = require('../../src/app-prefs');
    const wpDefaults = {
      autoCheckUpdate: true,
      autoLaunch: false,
      autoLaunchMinimized: false,
      autoWirelessAdb: true,
      wirelessAdbNotFoundHintCount: 0,
      autoClipboardSync: true,
      clipboardImageSync: true,
      clipboardImageSyncSlots: {},
      demoMode: false,
      animationsEnabled: true,
      touchGlowEnabled: true,
      gpuAccelerationDisabled: false,
      festivalThemeEnabled: true,
      festivalThemeOverride: 'auto',
      cameraAutoPreviewOnStart: true,
      autoCleanCacheOnExit: false,
      autoCleanCacheMaxAgeDays: 7,
      autoCleanCacheMaxSizeMb: 500,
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
      musicWordLyricsEnabled: true,
      musicRealtimeVisualizer: true,
      musicPillWidth: 240,
      musicPanelScale: 100,
      musicStageLyricsScale: 100,
      musicStageLyricsInset: 0,
      musicStageLyricsVInset: 0,
      musicStageLyricsWrap: 'wrap',
      musicLyricsStyle: 'style1',
      musicRnpZoom: true,
      musicRnpRotate: true,
      musicRnpCurvature: 30,
      musicRnpKaraokeAnim: 'float',
      musicRnpStagger: true,
      musicRnpFontSize: 51,
      musicRnpGap: 208,
      musicBackdropDim: 50,
      musicLyricsOffsetMs: 0,
      musicLyricsProvider: 'auto',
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
    assert.strictEqual(uTag.data.latestVersion, '1.3.8');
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
  const rootDir = path.resolve(__dirname, '..', '..');
  const indexHtml = readFrontendBundle();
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
  assert.ok(indexHtml.includes('v1.3.7'));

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
  const indexHtml = readFrontendBundle();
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

const tests = [
  ['testCalendarCloudSyncAndIcsExport', testCalendarCloudSyncAndIcsExport],
  ['testRecorderDualSourceSyncAndInlinePlayback', testRecorderDualSourceSyncAndInlinePlayback],
  ['testPhoneToPcFileTransReceiveEndToEnd', testPhoneToPcFileTransReceiveEndToEnd],
  ['testFailedConnectReleasesSlot', testFailedConnectReleasesSlot],
  ['testAdbTransportDetectionAndSelection', testAdbTransportDetectionAndSelection],
  ['testAdbTransportBindingSameDeviceOnly', testAdbTransportBindingSameDeviceOnly],
  ['testTaskRelayEndToEnd', testTaskRelayEndToEnd],
  ['testKeyMouseCoordinationEndToEnd', testKeyMouseCoordinationEndToEnd],
  ['testVivoEsAuthServerAndSignedRpc', testVivoEsAuthServerAndSignedRpc],
  ['testNoteContinuityProtocol', testNoteContinuityProtocol],
  ['testCameraShareProtocolAndCallback', testCameraShareProtocolAndCallback],
  ['testPcModeAuthorityArgsAndIpc', testPcModeAuthorityArgsAndIpc],
  ['testMirrorUiAndAdbRequiredGuards', testMirrorUiAndAdbRequiredGuards],
  ['testWirelessAdbDisconnectAndNoteSsePinning', testWirelessAdbDisconnectAndNoteSsePinning],
  ['testScrcpyAudioParserAndNotesUiGuards', testScrcpyAudioParserAndNotesUiGuards],
  ['testAdbStatDirectoryParsing', testAdbStatDirectoryParsing],
  ['testFileManagerAdbRealtimeListingAndFallback', testFileManagerAdbRealtimeListingAndFallback],
  ['testVivoTwsProtocolCodecAndModels', testVivoTwsProtocolCodecAndModels],
  ['testVivoTwsManagerDemoAndApiEndToEnd', testVivoTwsManagerDemoAndApiEndToEnd],
  ['testOppoAndHuaweiEarbudProtocolsAndDemos', testOppoAndHuaweiEarbudProtocolsAndDemos],
  ['testAccountProfileNicknameHeadersAndUiOrderGuards', testAccountProfileNicknameHeadersAndUiOrderGuards],
  ['testAppUpdaterAndPrefsEndpoints', testAppUpdaterAndPrefsEndpoints],
  ['testV110UiAndElectronGuards', testV110UiAndElectronGuards],
  ['testAdbPowerButtonScreenOffControl', testAdbPowerButtonScreenOffControl],
  ['testNoteMarkdownAndExportWorkflow', testNoteMarkdownAndExportWorkflow],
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
