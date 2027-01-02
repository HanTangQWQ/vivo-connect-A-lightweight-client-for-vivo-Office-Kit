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
const {
  encodeScrcpyGetClipboard,
  encodeScrcpySetClipboard,
  ScrcpyDeviceMessageParser,
} = require('../../src/adb-clipboard');
const {
  parseDumpsysNotifications,
  extractAdbVerifyCode,
  parseDumpsysTelephony,
  parseRecentMediaOutput,
} = require('../../src/adb-task-relay');
const { WebExtScreenManager } = require('../../src/web-ext-screen');

async function testMirrorEnhancementsAndCameraUninstall() {
  const vm = require('vm');
  const rootDir = path.resolve(__dirname, '..', '..');
  const indexHtml = readFrontendBundle();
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
  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'mirror.html'), 'utf8');
  const topbar = mirrorHtml.slice(mirrorHtml.indexOf('<header class="topbar">'), mirrorHtml.indexOf('</header>'));
  assert.ok(topbar.includes('id="btnNewAppWindow"'));
  assert.ok(topbar.indexOf('id="btnNewAppWindow"') < topbar.indexOf('id="btnPower"'), 'btnNewAppWindow must appear left of btnPower');
  assert.ok(mirrorHtml.includes('id="appWindowMenu"'));
  assert.ok(mirrorHtml.includes('title="新建窗口打开"'));
  assert.ok(mirrorHtml.includes('function onNewAppWindowClick('));
  assert.ok(mirrorHtml.includes('function openAppWindowMenu('));
  assert.ok(mirrorHtml.includes('APP_MENU_HOVER_OPEN_MS'));
  assert.ok(mirrorHtml.includes('scheduleAppMenuHoverOpen'));
  assert.ok(mirrorHtml.includes("action === 'open-app-win-menu'"));
  assert.ok(mirrorHtml.includes("await openSubWindowForApp('', '');"));
  assert.ok(mirrorHtml.includes('function openSubWindowForApp('));
  const mirrorTopbarHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'mirror-topbar.html'), 'utf8');
  assert.ok(mirrorTopbarHtml.includes("sendAction('open-app-win-menu')"));
  assert.ok(mirrorTopbarHtml.includes('clearAppMenuHoverTimer'));
  const mainJs = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.ok(mainJs.includes("act === 'open-app-win-menu'"));
  const btnBlock = topbar.slice(topbar.indexOf('id="btnNewAppWindow"'), topbar.indexOf('</button>', topbar.indexOf('id="btnNewAppWindow"')));
  assert.ok(btnBlock.includes('<svg') && !btnBlock.includes('新建窗口打开<'), 'btnNewAppWindow should be icon-only with no visible text');
}

async function testInnoInstallerAndLocalePruning() {
  const { pruneUnusedLocales } = require('../../scripts/build-exe');
  const { generateInnoScript, toNumericVersion } = require('../../scripts/pack-installer');
  const { buildSetupComponentsScript } = require('../../scripts/pack-release');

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
  assert.strictEqual(toNumericVersion('v1.3.7'), '1.3.7.0');
  const nobinIss = generateInnoScript({
    appVersion: '1.3.7',
    tag: 'v1.3.7',
    sourceDir: 'C:\\stage\\nobin',
    outputDir: 'C:\\release',
    outputBaseName: 'vivo-connect-v1.3.7-win32-x64-setup-nobin',
    licenseFile: 'C:\\repo\\LICENSE',
    isFull: false,
  });
  assert.ok(nobinIss.includes('AppId={{B7D5A3F8-4C92-4E6A-9D12-8F3C6E21B904}}'));
  assert.ok(nobinIss.includes('Compression=lzma2/ultra64'));
  assert.ok(nobinIss.includes('SolidCompression=yes'));
  assert.ok(nobinIss.includes('PrivilegesRequired=lowest'));
  assert.ok(nobinIss.includes('VersionInfoVersion=1.3.7.0'));
  assert.ok(nobinIss.includes('Name: "syncpcsuite"'));
  assert.ok(nobinIss.includes('setup-components.ps1'));
  assert.ok(nobinIss.includes('-FromInstaller'));
  assert.ok(nobinIss.includes('StopRunningAppProcesses'));
  assert.ok(nobinIss.includes('[Messages]'));

  const fullIss = generateInnoScript({
    appVersion: '1.3.7',
    tag: 'v1.3.7',
    sourceDir: 'C:\\dist\\full',
    outputDir: 'C:\\release',
    outputBaseName: 'vivo-connect-v1.3.7-win32-x64-setup-full',
    isFull: true,
    chineseIslPath: 'C:\\Inno\\Languages\\ChineseSimplified.isl',
  });
  assert.ok(fullIss.includes('SolidCompression=yes'));
  assert.ok(fullIss.includes('VersionInfoVersion=1.3.7.0'));
  assert.ok(fullIss.includes('ChineseSimplified.isl'));
  assert.ok(!fullIss.includes('syncpcsuite'));
  assert.ok(!fullIss.includes('setup-components.ps1'));

  // 3. Verify setup-components.ps1 supports -FromInstaller gracefully
  const setupScript = buildSetupComponentsScript();
  assert.ok(setupScript.includes('[switch]$FromInstaller'));
  assert.ok(setupScript.includes('if ($FromInstaller)'));

  // 4. Verify package.json scripts
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'));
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
    const indexHtml = readFrontendBundle();
    const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'mirror.html'), 'utf8');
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

  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'mirror.html'), 'utf8');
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

    const { SimpleWebSocket } = require('../../src/ws-client');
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

    const indexHtml = readFrontendBundle();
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
    const { parseWindowHwndFromSourceId, mapNormalizedToTargetPx, ExtTouchInputBridge } = require('../../src/ext-touch-input');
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
    const { SimpleWebSocket } = require('../../src/ws-client');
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
  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'mirror.html'), 'utf8');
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

      const indexHtml = readFrontendBundle();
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
    const { SimpleWebSocket } = require('../../src/ws-client');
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
  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'mirror.html'), 'utf8');
  assert.ok(mirrorHtml.includes('id="imeInput"'));
  assert.ok(mirrorHtml.includes('compositionend'));
  assert.ok(mirrorHtml.includes('request_keyframe'));
  assert.ok(mirrorHtml.includes('stream_reset'));
  assert.ok(!mirrorHtml.includes('decodeQueueSize > 12'));

  const indexHtml = readFrontendBundle();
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
  const scrcpySrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'scrcpy-mirror.js'), 'utf8');
  const onDataIdx = scrcpySrc.indexOf("videoSocket.on('data'");
  const resumeIdx = scrcpySrc.indexOf('videoSocket.resume()');
  assert.ok(onDataIdx > 0 && resumeIdx > onDataIdx, "videoSocket.on('data') must be attached before videoSocket.resume()");

  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'mirror.html'), 'utf8');
  assert.ok(mirrorHtml.includes('检测到硬件解码器停滞'));
  assert.ok(mirrorHtml.includes('lastDecodedOutputAt'));
}

async function testScrcpyAlwaysPushJarNoResetLoopAndImeFocus() {
  // 1. Source guards: no _scrcpyJarPushed cache, clipboard uses separate jar & cleanup=false
  const scrcpySrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'scrcpy-mirror.js'), 'utf8');
  assert.ok(!scrcpySrc.includes('_scrcpyJarPushed'), 'scrcpy-mirror.js must not cache/skip jar push');
  const adbMgrSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'adb-manager.js'), 'utf8');
  assert.ok(!adbMgrSrc.includes('_scrcpyJarPushed'), 'adb-manager.js must not keep unused _scrcpyJarPushed');
  const clipSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'adb-clipboard.js'), 'utf8');
  assert.ok(clipSrc.includes('/data/local/tmp/scrcpy-clip-server.jar'), 'adb-clipboard.js must use its own remote jar path');
  assert.ok(clipSrc.includes("'cleanup=false'"), 'adb-clipboard.js must run with cleanup=false');

  // 2. ScrcpyMirrorSession ALWAYS pushes scrcpy-server.jar on both start and reconfigure, and fails fast if proc exits
  const pushCalls = [];
  const fakeAdbMgr = {
    adbPath: process.execPath,
    _scrcpyJarPushed: new Map([['TESTSER', path.join(__dirname, '..', '..', 'vendor', 'adb', 'scrcpy-server.jar')]]),
    runAdb: async (args) => {
      if (args.includes('push')) pushCalls.push(args);
      return { stdout: '', stderr: '' };
    },
  };
  const jarPath = path.join(__dirname, '..', '..', 'vendor', 'adb', 'scrcpy-server.jar');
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
    const { SimpleWebSocket } = require('../../src/ws-client');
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
  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'mirror.html'), 'utf8');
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
  const rootDir = path.join(__dirname, '..', '..');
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
  const rootDir = path.join(__dirname, '..', '..');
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
  const rootDir = path.join(__dirname, '..', '..');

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

async function testMirrorResizeMoveTopbarCanvasConflictGuards() {
  const rootDir = path.join(__dirname, '..', '..');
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
  const { WebExtScreenManager } = require('../../src/web-ext-screen');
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
  const { SimpleWebSocket } = require('../../src/ws-client');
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
  await wm.reconfigure('phone', { fps: 30 });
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
  const rootDir = path.join(__dirname, '..', '..');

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
  const { parseContentQueryOutput } = require('../../src/adb-manager');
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
  const indexHtml = readFrontendBundle();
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
  const rootDir = path.join(__dirname, '..', '..');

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
  const indexHtml = readFrontendBundle();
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
  const rootDir = path.join(__dirname, '..', '..');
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
  const indexHtml = readFrontendBundle();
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
  const rootDir = path.join(__dirname, '..', '..');
  const { buildTarHeader } = require('../../src/file-manager');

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
  const indexHtml = readFrontendBundle();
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
  const twsProto = require('../../src/vivo-tws-protocol');
  const { VivoTwsManager } = require('../../src/vivo-tws-manager');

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
  const { AdbManager } = require('../../src/adb-manager');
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

    const mainSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
    const serverSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'server.js'), 'utf8');
    assert.ok(mainSrc.includes('runtime.disconnectWirelessAdbOnExit'), 'electron/main.js before-quit must call disconnectWirelessAdbOnExit');
    assert.ok(serverSrc.includes('await disconnectWirelessAdbOnExit('), 'src/server.js shutdown must call disconnectWirelessAdbOnExit');
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
}

async function testVdfsManagerIpcLifecycleAndHomepageButton() {
  const { PcsuiteCallbackServer } = require('../../src/callback-server');
  const { VdfsManager } = require('../../src/vdfs-manager');
  const { KeyMouseManager } = require('../../src/keymouse-manager');
  const { SimpleWebSocket } = require('../../src/ws-client');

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
    const html = readFrontendBundle();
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

const tests = [
  ['testMirrorEnhancementsAndCameraUninstall', testMirrorEnhancementsAndCameraUninstall],
  ['testMultiAppSubWindowBothEngines', testMultiAppSubWindowBothEngines],
  ['testInnoInstallerAndLocalePruning', testInnoInstallerAndLocalePruning],
  ['testGenericBrandAdbConnectAndMirror', testGenericBrandAdbConnectAndMirror],
  ['testSubWindowAutoCloseBothEngines', testSubWindowAutoCloseBothEngines],
  ['testAdbClipboardProtocolAndCrossBrandSync', testAdbClipboardProtocolAndCrossBrandSync],
  ['testAdbFileManagerFullCrudAndBatchZipDownload', testAdbFileManagerFullCrudAndBatchZipDownload],
  ['testAdbTaskRelayAndWebCodecsExtScreen', testAdbTaskRelayAndWebCodecsExtScreen],
  ['testDeviceTypeDetectionCachingGopReplayAndSmoothness', testDeviceTypeDetectionCachingGopReplayAndSmoothness],
  ['testSavedDevicesQuickConnectMdnsAndAutoReconnect', testSavedDevicesQuickConnectMdnsAndAutoReconnect],
  ['testMirrorReconfigureAudioFreezeRecoveryAndImeInput', testMirrorReconfigureAudioFreezeRecoveryAndImeInput],
  ['testScrcpyParserNoDupSpsPpsAndReconfigureRollback', testScrcpyParserNoDupSpsPpsAndReconfigureRollback],
  ['testScrcpyAlwaysPushJarNoResetLoopAndImeFocus', testScrcpyAlwaysPushJarNoResetLoopAndImeFocus],
  ['testMirrorOutwardExpandingAutoHideBars', testMirrorOutwardExpandingAutoHideBars],
  ['testOutwardJitterFixSubWindowDefaultsReuseAndTaskbarAutoClose', testOutwardJitterFixSubWindowDefaultsReuseAndTaskbarAutoClose],
  ['testDetachedTopbarZeroJitterAndExactSubWindowDisplayWatch', testDetachedTopbarZeroJitterAndExactSubWindowDisplayWatch],
  ['testMirrorResizeMoveTopbarCanvasConflictGuards', testMirrorResizeMoveTopbarCanvasConflictGuards],
  ['testReviewHardeningFixes', testReviewHardeningFixes],
  ['testServiceStartupGracefulTrayAndStandaloneAlbum', testServiceStartupGracefulTrayAndStandaloneAlbum],
  ['testAlbumFoldersThumbnailsDragOutAndMirrorHover', testAlbumFoldersThumbnailsDragOutAndMirrorHover],
  ['testDedupAutoReconnectUsbButtonsAlbumMotionAndVideoCovers', testDedupAutoReconnectUsbButtonsAlbumMotionAndVideoCovers],
  ['testUnlimitedFileTransferAndLargeFileWarn', testUnlimitedFileTransferAndLargeFileWarn],
  ['testVivoTws5HiFiAndMasterAudioEffect', testVivoTws5HiFiAndMasterAudioEffect],
  ['testOfflineWirelessAdbAutoCleanupAndAutoDisconnect', testOfflineWirelessAdbAutoCleanupAndAutoDisconnect],
  ['testVdfsManagerIpcLifecycleAndHomepageButton', testVdfsManagerIpcLifecycleAndHomepageButton],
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
