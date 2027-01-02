'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const {
  AdbManager,
  isPadModelHint,
  parseDfStorageOutput,
  extractHardwareIdFromMdnsName,
  MdnsAdbWatcher,
  getMdnsIpv4InterfaceDetails,
  classifyTargetSubnet,
  probeTcpPort,
  probeKnownAdbPorts,
  detectTcpFirewallMode,
  discoverWirelessAdbPortsByTcpScan,
} = require('./adb-manager');
const { SsdpScanner } = require('./ssdp-scanner');
const { VivoEsBridge } = require('./vivoes-bridge');
const { VivoEsAuthServer } = require('./vivoes-auth');
const { VivoEsServiceManager } = require('./service-manager');
const { PcsuiteCallbackServer } = require('./callback-server');
const { VivoConnector, getLocalIpv4s, normalizeDeviceStorageInfo } = require('./vivo-connector');
const { DeviceRegistry } = require('./device-registry');
const { VivoAccountManager, CLOUD_SERVICE_PAGES } = require('./vivo-account');
const { QrConnectManager } = require('./qr-connect');
const { ScreenMirrorManager } = require('./screen-mirror');
const { WebMirrorManager } = require('./web-mirror');
const { ExtScreenManager } = require('./ext-screen');
const { WebExtScreenManager } = require('./web-ext-screen');
const { ExtTouchInputBridge } = require('./ext-touch-input');
const { AdbClipboardManager } = require('./adb-clipboard');
const { AdbTaskRelayMonitor } = require('./adb-task-relay');
const { AdbMusicMonitor } = require('./adb-music');
const { AdbMusicVisualizer } = require('./adb-music-visualizer');
const { FileManagerClient, resolvePcReceiveDir, guessInlineMimeType } = require('./file-manager');
const LARGE_FILE_WARN_BYTES = 5 * 1024 * 1024 * 1024;
const { ClipboardSyncManager } = require('./clipboard-sync');
const { VivoNotesManager } = require('./vivo-notes');
const {
  sanitizeExportFileName,
  buildContentDisposition,
  vnoteHtmlToMarkdown,
  markdownToVnoteHtml,
  vnoteHtmlToPlainText,
  buildNoteDocxBuffer,
  buildNoteMarkdownZipBuffer,
  parseVnoteHtmlToBlocks,
  guessImageExtFromMime,
} = require('./note-export');
const { VivoCalendarManager } = require('./vivo-calendar');
const { CalendarReminderScheduler, formatTimeInTimeZone, resolveEffectiveTimeZone } = require('./calendar-reminder');
const { VivoRecorderManager } = require('./vivo-recorder');
const { VivoAlbumManager } = require('./vivo-album');
const { TaskRelayManager, DEFAULT_RELAY_CONFIG } = require('./task-relay');
const { KeyMouseManager } = require('./keymouse-manager');
const { CameraShareManager } = require('./camera-share');
const { PcModeManager } = require('./pc-mode');
const { VdfsManager } = require('./vdfs-manager');
const { WebDavDriveManager } = require('./webdav-drive');
const { CloudConnectManager, CLOUD_MODULES } = require('./cloud-connect');
const { DataDirManager } = require('./data-dir');
const { normalizeFileItems, normalizeListPath } = require('./file-manager');
const { VivoTwsManager } = require('./vivo-tws-manager');
const { VivoStylusManager } = require('./vivo-stylus-manager');
const { AppPrefsStore, MAX_WIRELESS_ADB_NOT_FOUND_HINTS } = require('./app-prefs');
const { SavedDevicesStore } = require('./device-history');
const { REPO_URL, AUTHOR_URL, checkForUpdates } = require('./app-updater');
const { VivoRemotePcDetector, VivoRemotePcService } = require('./remote-pc');
const { performGlobalSearch } = require('./global-search');
const { AiAssistantService } = require('./ai-assistant');
const { BatteryAlertTracker, buildTrayBatterySummary } = require('./battery-monitor');
const { ReverseAudioManager } = require('./reverse-audio');
const { CacheManager } = require('./cache-manager');

const APP_VERSION = String((require('../package.json') || {}).version || '1.3.7');

const PUBLIC_HTML_PATH = path.resolve(__dirname, '..', 'public', 'index.html');
const MIRROR_HTML_PATH = path.resolve(__dirname, '..', 'public', 'mirror.html');
const MIRROR_TOPBAR_HTML_PATH = path.resolve(__dirname, '..', 'public', 'mirror-topbar.html');
const MIRROR_NAVBAR_HTML_PATH = path.resolve(__dirname, '..', 'public', 'mirror-navbar.html');
const RELAY_POPUP_HTML_PATH = path.resolve(__dirname, '..', 'public', 'relay-popup.html');
const STYLUS_OVERLAY_HTML_PATH = path.resolve(__dirname, '..', 'public', 'stylus-overlay.html');
const EXT_CLIENT_HTML_PATH = path.resolve(__dirname, '..', 'public', 'ext-client.html');
const AUDIO_CLIENT_HTML_PATH = path.resolve(__dirname, '..', 'public', 'audio-client.html');
const EXT_CAPTURE_HTML_PATH = path.resolve(__dirname, '..', 'public', 'ext-capture.html');
const AI_ASSISTANT_HTML_PATH = path.resolve(__dirname, '..', 'public', 'ai-assistant.html');
const CAMERA_PREVIEW_HTML_PATH = path.resolve(__dirname, '..', 'public', 'camera-preview.html');
const PUBLIC_ICON_SVG_PATH = path.resolve(__dirname, '..', 'public', 'icon.svg');
const PUBLIC_ICON_PNG_PATH = path.resolve(__dirname, '..', 'public', 'icon.png');
const ASSETS_ICON_ICO_PATH = path.resolve(__dirname, '..', 'assets', 'icon.ico');


const {
  WALLPAPER_MIME_EXT,
  DANGEROUS_OPEN_EXT_RE,
  readBinaryBody,
  detectFontFormat,
  isAllowedLoopbackHost,
  parseHostPort,
  isAllowedSameOriginRequest,
  isAllowedExtClientPageRequest,
  parseCookieHeader,
  timingSafeEqualString,
  isUncPath,
  readJsonBody,
  decodeDataUrlBuffer,
  resolveSingleNoteAsset,
  collectAssetBlocksRecursive,
  collectNoteExportAssets,
  readRawBuffer,
  sendJson,
  openDesktopWindow,
  parseWindowsDwmAccentColor,
  readWindowsRegistryAccentColor,
  buildComponentHealthSummary,
} = require('./server-http-utils');
const { handleAiAndAppRoutes } = require('./routes/ai-and-app-routes');
const { handleMediaAndMirrorRoutes } = require('./routes/media-and-mirror-routes');
const { handlePeripheralsRoutes } = require('./routes/peripherals-routes');
const { handleFilesAndCloudAppsRoutes } = require('./routes/files-and-cloud-apps-routes');
const { handleConnectionAndRelayRoutes } = require('./routes/connection-and-relay-routes');
const ROUTE_HANDLERS = [
  handleAiAndAppRoutes,
  handleMediaAndMirrorRoutes,
  handlePeripheralsRoutes,
  handleFilesAndCloudAppsRoutes,
  handleConnectionAndRelayRoutes,
];

function streamReqToTempFile(req, fileName = 'upload.bin') {
  const safeName = path.basename(String(fileName || 'upload.bin')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'upload.bin';
  const tmpPath = path.join(os.tmpdir(), `vivo-upload-${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${safeName}`);
  return new Promise((resolve, reject) => {
    let settled = false;
    let size = 0;
    const ws = fs.createWriteStream(tmpPath);
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { ws.destroy(); } catch (_) {}
      try { fs.rmSync(tmpPath, { force: true }); } catch (_) {}
      reject(err);
    };
    req.on('data', (chunk) => {
      size += chunk.length;
    });
    req.on('error', fail);
    req.on('aborted', () => fail(new Error('上传连接已中断')));
    ws.on('error', fail);
    ws.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve({ filePath: tmpPath, size });
    });
    req.pipe(ws);
  });
}


function createAppServer({
  callbackPort = 9199,
  accountManager = null,
  serviceManager = null,
  qrConnect = null,
  clipboardAdapter = null,
  enableAutoSuperClipboard = false,
  relayConfigPath = '',
  pictureThumbDelayMs = 400,
  keyMouseOptions = null,
  cameraShareOptions = null,
  pcModeOptions = null,
  twsOptions = null,
  stylusOptions = null,
  getFocusedMirrorSlot = null,
  onMirrorStylusAction = null,
  onStylusOverlayChange = null,
  onStylusImuDelta = null,
  cloudManager: injectedCloudManager = null,
  vdfsManager: injectedVdfsManager = null,
  webdavDrive: injectedWebdavDrive = null,
  cloudOptions = null,
  vdfsOptions = null,
  webdavOptions = null,
  appPrefsPath = '',
  dataDirManager = null,
  dragOutRoot: customDragOutRoot = '',
  openCacheDir: customOpenCacheDir = '',
  gpuDisabledAtLaunch = false,
  canToggleGpuAcceleration = false,
  aiConfigPath = '',
  aiFetchImpl = null,
  savedDevicesPath = '',
  createThumbnailBuffer = null,
  onAppPrefsChanged = null,
  onApplyAutoLaunch = null,
  onBatteryStateChange = null,
  onDesktopNotify = null,
  updateApiBaseUrl = 'https://api.github.com',
  getPrimaryScreenSize = null,
  getSystemAccentColor = null,
  vivoesBridge: injectedBridge = null,
  vivoesAuthServer: injectedAuthServer = null,
  onOpenLoginWindow = null,
  onAccountLogout = null,
  onOpenMirrorWindow = null,
  onCloseMirrorWindow = null,
  onSaveFileDialog = null,
  onShowItemInFolder = null,
  onFocusMainWindow = null,
  onOpenNoteWindow = null,
  onOpenAiWindow = null,
  onOpenCameraPreviewWindow = null,
  onRestartApp = null,
  onRestartDependencies = null,
  onFactoryReset = null,
  onClearElectronCache = null,
  disableAutoCacheClean = false,
  remotePcOptions = null,
  remotePcServiceOptions = null,
  adbMusicOptions = null,
  adbMusicVisualizerOptions = null,
  albumManager: injectedAlbumManager = null,
  mdnsWatcher = null,
  enableMdnsWatcher = true,
  requireApiAuth = false,
  recorderManager: injectedRecorderManager = null,
} = {}) {
  const apiToken = crypto.randomBytes(24).toString('hex');
  const hasValidApiToken = (req, urlObj) => {
    const hdr = String((req && req.headers && req.headers['x-vivo-token']) || '').trim();
    if (hdr && timingSafeEqualString(hdr, apiToken)) return true;
    const qTok = urlObj && urlObj.searchParams ? String(urlObj.searchParams.get('token') || '').trim() : '';
    if (qTok && timingSafeEqualString(qTok, apiToken)) return true;
    const cookies = parseCookieHeader(req && req.headers ? req.headers.cookie : '');
    const cTok = cookies.get('vivo_session') || '';
    if (cTok && timingSafeEqualString(cTok, apiToken)) return true;
    return false;
  };
  const sendHtmlWithSession = (res, html) => {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Set-Cookie': `vivo_session=${apiToken}; HttpOnly; SameSite=Strict; Path=/`,
    });
    res.end(html);
  };
  const adbManager = new AdbManager();
  const remotePcDetector = new VivoRemotePcDetector({
    ...(remotePcOptions || {}),
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'REMOTE-PC', message }),
  });
  adbManager.on('offline-wireless-cleaned', (serial) => {
    pushLog({
      time: new Date().toISOString(),
      level: 'info',
      tag: 'ADB',
      message: `检测到离线无线 ADB 设备，已自动断开并移除: ${serial}`,
    });
  });
  adbManager.on('daemon-restarted', () => {
    pushLog({
      time: new Date().toISOString(),
      level: 'warn',
      tag: 'ADB',
      message: '检测到 ADB 后台服务假死或异常，已自动重启 ADB 服务',
    });
  });
  const appPrefs = new AppPrefsStore({ configPath: appPrefsPath });
  const wallpaperDir = appPrefsPath
    ? path.join(path.dirname(appPrefsPath), 'wallpapers')
    : path.join(process.env.APPDATA || os.homedir(), 'vivo-connect', 'wallpapers');
  const fontDir = appPrefsPath
    ? path.join(path.dirname(appPrefsPath), 'fonts')
    : path.join(process.env.APPDATA || os.homedir(), 'vivo-connect', 'fonts');
  const savedDevices = new SavedDevicesStore({ configPath: savedDevicesPath });
  const manualDisconnectedIds = new Set();
  let autoConnectSuspended = false;
  const pendingIncomingTransfers = new Map();
  const dragOutRoot = customDragOutRoot || path.join(os.tmpdir(), 'vivo-connect-dragout');
  const openCacheDir = customOpenCacheDir || path.join(os.tmpdir(), 'vivo-connect-open-cache');
  const getDataDirStatus = () => {
    if (dataDirManager && typeof dataDirManager.getStatus === 'function') {
      return dataDirManager.getStatus();
    }
    const fallbackActive = appPrefsPath
      ? path.dirname(path.resolve(appPrefsPath))
      : path.join(__dirname, '..', 'data');
    return {
      activeDir: fallbackActive,
      defaultDir: path.join(__dirname, '..', 'data'),
      customDir: '',
      configuredDir: fallbackActive,
      pendingDir: '',
      source: 'default',
      needsRestart: false,
      fallbackReason: '',
    };
  };
  const dragPrepareInFlight = new Map();
  const thumbCache = new Map(); // key -> { buf, contentType }
  const thumbInFlight = new Map(); // key -> Promise<{ buf, contentType }>
  const THUMB_CACHE_MAX = 250;
  let thumbActive = 0;
  const thumbQueue = [];
  const runWithThumbSlot = (fn) => new Promise((resolve, reject) => {
    const start = () => {
      thumbActive += 1;
      Promise.resolve()
        .then(fn)
        .then(resolve, reject)
        .finally(() => {
          thumbActive -= 1;
          const next = thumbQueue.shift();
          if (next) next();
        });
    };
    if (thumbActive < 3) start();
    else thumbQueue.push(start);
  });
  const pruneOldDragStaging = () => {
    try {
      if (!fs.existsSync(dragOutRoot)) return;
      const cutoff = Date.now() - 30 * 60 * 1000;
      for (const ent of fs.readdirSync(dragOutRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const full = path.join(dragOutRoot, ent.name);
        try {
          if (fs.statSync(full).mtimeMs < cutoff) {
            fs.rmSync(full, { recursive: true, force: true });
          }
        } catch (_) {}
      }
    } catch (_) {}
  };
  const ssdpScanner = new SsdpScanner();
  const vivoesAuthServer =
    injectedAuthServer ||
    new VivoEsAuthServer({
      onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'ES-AUTH', message }),
    });
  const vivoesBridge = injectedBridge || new VivoEsBridge('http://127.0.0.1:9197/', { authServer: vivoesAuthServer });
  let activeServiceManager = serviceManager || null;
  if (injectedBridge && !injectedBridge.authServer) {
    injectedBridge.setAuthServer(vivoesAuthServer);
  }
  let activeSlot = 'phone';
  const activeAccountMgr = accountManager || new VivoAccountManager();
  const remotePcDataDir = (remotePcServiceOptions && remotePcServiceOptions.dataDir)
    || (dataDirManager && typeof dataDirManager.getPaths === 'function' ? dataDirManager.getPaths().dataDir : '')
    || (appPrefsPath ? path.dirname(appPrefsPath) : '');
  const remotePcService = new VivoRemotePcService({
    detector: remotePcDetector,
    dataDir: remotePcDataDir,
    getAccount: () => activeAccountMgr.account,
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'REMOTE-PC', message }),
    ...(remotePcServiceOptions || {}),
  });
  remotePcService.syncAccount(activeAccountMgr.account);
  remotePcService.on('change', (st) => {
    broadcastSse('remote-pc', st);
  });
  if (activeAccountMgr.account && activeAccountMgr.account.openId && !activeAccountMgr.account.nickName) {
    activeAccountMgr
      .refreshProfile()
      .then((res) => {
        if (res && res.updated) broadcastSse('account', res.account);
      })
      .catch(() => {});
  }
  const activeQrConnect = qrConnect || new QrConnectManager();
  const screenMirror = new ScreenMirrorManager();
  const webMirror = new WebMirrorManager();
  const extScreen = new ExtScreenManager();
  const reverseAudio = new ReverseAudioManager({
    htmlPath: AUDIO_CLIENT_HTML_PATH,
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'REV-AUDIO', message }),
  });
  reverseAudio.on('change', (st) => {
    broadcastSse('reverse-audio', st);
  });
  reverseAudio.on('vu', (vu) => {
    broadcastSse('reverse-audio-vu', vu);
  });
  const cacheManager = new CacheManager({
    openCacheDir,
    dragOutRoot,
    thumbCache,
    onClearElectronCache,
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'CACHE', message }),
  });
  let cacheAutoCleanInitTimer = null;
  let cacheAutoCleanIntervalTimer = null;
  if (!disableAutoCacheClean) {
    const runScheduledCacheClean = () => {
      try {
        cacheManager.runAutoClean(appPrefs.get()).catch(() => {});
      } catch (_) {}
    };
    cacheAutoCleanInitTimer = setTimeout(runScheduledCacheClean, 45 * 1000);
    if (typeof cacheAutoCleanInitTimer.unref === 'function') cacheAutoCleanInitTimer.unref();
    cacheAutoCleanIntervalTimer = setInterval(runScheduledCacheClean, 6 * 60 * 60 * 1000);
    if (typeof cacheAutoCleanIntervalTimer.unref === 'function') cacheAutoCleanIntervalTimer.unref();
  }
  const fileManager = new FileManagerClient();
  const notesManager = new VivoNotesManager({ accountManager: activeAccountMgr });
  const calendarManager = new VivoCalendarManager({ accountManager: activeAccountMgr });
  const calendarReminder = new CalendarReminderScheduler();
  function evaluateCalendarReminders(nowMs = Date.now()) {
    const prefs = appPrefs.get();
    const alerts = calendarReminder.checkNow({
      events: calendarManager.events,
      nowMs,
      enabled: prefs.calendarNotifyEnabled !== false,
      defaultLeadMinutes: prefs.calendarNotifyLeadMinutes,
      timezone: prefs.calendarTimezone,
      demoMode: Boolean(prefs.demoMode),
    });
    for (const alert of alerts) {
      if (typeof onDesktopNotify === 'function') {
        try { onDesktopNotify(alert); } catch (_) {}
      }
      broadcastSse('calendar-reminder', alert);
    }
    return alerts;
  }
  const calReminderTimer = setInterval(() => {
    try { evaluateCalendarReminders(); } catch (_) {}
  }, 30000);
  if (typeof calReminderTimer.unref === 'function') calReminderTimer.unref();
  let calBgSyncInFlight = false;
  const runBgCalendarSync = () => {
    if (calBgSyncInFlight) return;
    const prefs = appPrefs.get();
    if (prefs.calendarNotifyEnabled === false || prefs.demoMode) return;
    const acct = activeAccountMgr && typeof activeAccountMgr.getStatus === 'function' ? activeAccountMgr.getStatus() : null;
    if (!acct || !acct.loggedIn) return;
    calBgSyncInFlight = true;
    calendarManager.syncAll()
      .then(() => {
        try { evaluateCalendarReminders(); } catch (_) {}
      })
      .catch(() => {})
      .finally(() => { calBgSyncInFlight = false; });
  };
  const calBgInitTimer = setTimeout(runBgCalendarSync, 8000);
  if (typeof calBgInitTimer.unref === 'function') calBgInitTimer.unref();
  const calBgSyncTimer = setInterval(runBgCalendarSync, 15 * 60 * 1000);
  if (typeof calBgSyncTimer.unref === 'function') calBgSyncTimer.unref();
  const recorderManager = injectedRecorderManager || new VivoRecorderManager({ accountManager: activeAccountMgr, fileManager });
  const albumManager = injectedAlbumManager || new VivoAlbumManager({ accountManager: activeAccountMgr });

  const logs = [];
  const sseClients = new Set();
  const transferTasks = [];
  let lastUsbDevices = [];
  const adbPrefs = new Map(); // slot -> 'wireless' manual override; absent means auto (wired first)
  const adbBindings = new Map(); // slot -> { hardwareId, serial, transport, pref, usbSerial, wirelessSerial }
  let adbUsbPresent = new Set();
  let lastAdbStateSig = '';
  let lastMdnsServices = [];
  let lastMdnsSig = '';
  const autoWirelessInFlight = new Map();
  const autoWirelessAttempted = new Map();
  const wirelessAdbHintSent = new Map();
  const mdnsAutoConnectInFlight = new Set();
  const mdnsAutoConnectCooldown = new Map();
  const activeMdnsWatcher =
    mdnsWatcher ||
    (enableMdnsWatcher
      ? new MdnsAdbWatcher({
        onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'mDNS', message }),
      })
      : null);
  let adbPollTimer = null;
  let adbBatteryPollTimer = null;
  let lastTraySummarySig = '';
  const batteryTracker = new BatteryAlertTracker();
  let adbBusy = false;
  let lastLanDevices = [];
  let lastEsDevices = [];
  let qrStatus = { status: 'idle' };
  let customReceiveDir = '';
  const recentPhoneTransKeys = new Map();

  function handlePhoneFileTransMessage(slot, conn, msg) {
    const str = String(msg || '');
    let prefix = '';
    let sourceType = 'FROM_PC_FILE_MANAGER';
    if (str.startsWith('FILE_TRANS_TAG:')) {
      prefix = 'FILE_TRANS_TAG:';
    } else if (str.startsWith('SHARE_TRANS_FILE:')) {
      prefix = 'SHARE_TRANS_FILE:';
      sourceType = 'FROM_VIVO_SHARE_FILE';
    } else {
      return;
    }

    let items = null;
    try {
      items = JSON.parse(str.slice(prefix.length).trim());
    } catch (_) {
      return;
    }
    if (!Array.isArray(items) || items.length === 0) return;

    const first = items[0] || {};
    const dedupeKey = `${slot}:${first.fileId || first.filePath || first.path || first.fileName || str.slice(0, 80)}`;
    const now = Date.now();
    const prevTs = recentPhoneTransKeys.get(dedupeKey) || 0;
    if (now - prevTs < 2500) return;
    recentPhoneTransKeys.set(dedupeKey, now);
    if (recentPhoneTransKeys.size > 100) {
      for (const [k, ts] of recentPhoneTransKeys.entries()) {
        if (now - ts > 15000) recentPhoneTransKeys.delete(k);
      }
    }

    const devName = (conn && conn.deviceInfo && conn.deviceInfo.mobileDeviceName) || slot;
    const { saveDir } = resolvePcReceiveDir(customReceiveDir);
    const totalBytes = items.reduce((sum, x) => sum + (Number(x.fileSize || x.size) || 0), 0);
    const maxItemBytes = items.reduce((mx, x) => Math.max(mx, Number(x.fileSize || x.size) || 0), 0);

    const startIncomingTransfer = () => {
      pushLog({
        time: new Date().toISOString(),
        level: 'info',
        tag: 'FILE-RECV',
        message: `收到设备推送 (${devName}) ${items.length} 个文件，正在自动下载至: ${saveDir}`,
      });
      fileManager
        .receiveFilesFromPhone(conn, items, {
          saveDir,
          sourceType,
          onProgress: (p) => upsertTransferProgress({ ...p, slot, deviceName: devName }),
        })
        .then((res) => {
          const names = (res.savedPaths || []).map((p) => path.basename(p)).join(', ');
          pushLog({
            time: new Date().toISOString(),
            level: 'info',
            tag: 'FILE-RECV',
            message: `已接收来自 ${devName} 的文件 -> ${res.saveDir}${names ? ` (${names})` : ''}`,
          });
        })
        .catch((err) => {
          pushLog({
            time: new Date().toISOString(),
            level: 'error',
            tag: 'FILE-RECV',
            message: `接收设备文件失败 (${devName}): ${err && err.message ? err.message : String(err)}`,
          });
        });
    };

    const cutoff = now - 10 * 60 * 1000;
    for (const [k, ent] of pendingIncomingTransfers.entries()) {
      if (!ent || ent.createdAt < cutoff) pendingIncomingTransfers.delete(k);
    }

    if (Math.max(totalBytes, maxItemBytes) > LARGE_FILE_WARN_BYTES && appPrefs.get().largeFileWarnEnabled !== false) {
      const transferId = crypto.randomUUID().replace(/-/g, '');
      const summaryItems = items.map((x) => ({
        name: x.fileName || path.basename(x.path || x.filePath || x.savePath || 'file'),
        size: Number(x.fileSize || x.size) || 0,
      }));
      pendingIncomingTransfers.set(transferId, {
        transferId,
        slot,
        conn,
        items,
        sourceType,
        devName,
        saveDir,
        totalBytes,
        createdAt: now,
        startIncomingTransfer,
      });
      pushLog({
        time: new Date().toISOString(),
        level: 'warn',
        tag: 'FILE-RECV',
        message: `收到来自 ${devName} 的大文件传输请求 (${items.length} 项)，等待用户确认`,
      });
      broadcastSse('large-incoming-transfer', {
        transferId,
        slot,
        devName,
        saveDir,
        totalBytes,
        items: summaryItems,
      });
      return;
    }

    startIncomingTransfer();
  }

  const clipReadyId = {};
  const attachedConnectors = new WeakSet();
  async function backfillStorageFromAdb(slot, conn) {
    try {
      if (!conn || conn.status !== 'connected') return;
      if (!conn.deviceInfo || typeof conn.deviceInfo !== 'object') return;
      normalizeDeviceStorageInfo(conn.deviceInfo);
      if (Number(conn.deviceInfo.totalByte) > 0) return;
      const binding = adbBindings.get(slot);
      const serial = String(
        conn.serial ||
        (binding && binding.serial) ||
        ''
      ).trim();
      let targetSerial = serial;
      if (!targetSerial) {
        const matched = adbManager.findMatchingDevice(lastUsbDevices, {
          slot,
          hardwareId: conn.hardwareId || (conn.deviceInfo && conn.deviceInfo.mobileDeviceId) || '',
        });
        targetSerial = matched && matched.state === 'device' ? String(matched.serial || '') : '';
      }
      if (!targetSerial) return;
      const dfOut = await adbManager.shell(targetSerial, 'df -k /data 2>/dev/null || df -k /storage/emulated/0 2>/dev/null');
      const parsed = parseDfStorageOutput(dfOut);
      if (parsed && parsed.totalByte > 0) {
        conn.deviceInfo.totalByte = parsed.totalByte;
        if (!(Number(conn.deviceInfo.availableByte) > 0) && parsed.availableByte > 0) {
          conn.deviceInfo.availableByte = parsed.availableByte;
        }
        broadcastConnections();
      }
    } catch (_) {
      // best-effort storage backfill
    }
  }

  function attachConnectorListeners(slot, conn) {
    if (!conn || attachedConnectors.has(conn)) return;
    attachedConnectors.add(conn);
    notesManager.attachConnector(slot, conn);
    conn.on('log', (entry) => pushLog({ ...entry, slot }));
    conn.on('step', (payload) => {
      if (slot === activeSlot) broadcastSse('step', payload);
      broadcastConnections();
    });
    conn.on('state', (snapshot) => {
      if (snapshot && snapshot.status === 'disconnected') {
        clipReadyId[slot] = '';
        webMirror.stop(slot);
        screenMirror.stop(slot);
        extScreen.stop(slot);
        webExtScreen.stop(slot);
        adbClipboard.stopSlot(slot);
        adbTaskRelay.stopSlot(slot);
        if (onCloseMirrorWindow) onCloseMirrorWindow(slot);
        broadcastFeatures();
      } else if (snapshot && snapshot.status === 'connected') {
        const curActive = registry.get(activeSlot);
        if (!curActive || curActive.status !== 'connected') {
          activeSlot = slot;
        }
        if (clipReadyId[slot] !== snapshot.connectionId) {
          clipReadyId[slot] = snapshot.connectionId;
          const isDemoConn = conn.mode === 'demo' || Boolean(conn.deviceInfo && conn.deviceInfo.isDemoDevice);
          const clipSt = clipboardSync.getStatus();
          const clipAlreadyEnabled = Boolean(clipSt && clipSt.slots && clipSt.slots[slot] && clipSt.slots[slot].enabled);
          if (!isDemoConn && appPrefs.get().autoClipboardSync !== false && !clipAlreadyEnabled) {
            clipboardSync.setSlotEnabled(slot, true);
          } else {
            clipboardSync.onConnectorConnected(slot);
          }
          if (
            enableAutoSuperClipboard &&
            !isDemoConn &&
            conn.mode !== 'adb' &&
            clipboardSync.isSlotImageEnabled(slot) &&
            clipboardSync.getStatus().slots[slot]?.enabled &&
            keyMouse &&
            keyMouse.getStatus().available &&
            !(conn.ip && isLanIpv4(conn.ip) && classifyTargetSubnet(conn.ip).crossSubnet)
          ) {
            keyMouse.setSuperClipboardEnabled(slot, true, { ipcPort: callbackServer.port || 9199 }).catch((err) => {
              pushLog({
                time: new Date().toISOString(),
                level: 'info',
                tag: 'CLIPBOARD',
                message: `未自动开启官方超级剪贴板 (${slot})，已使用通用图文通道: ${err.message || err}`,
              });
            });
          }
          if (conn.mode === 'adb') {
            const serial = conn.serial || (adbBindings.get(slot)?.serial) || '';
            if (serial) adbTaskRelay.startSlot(slot, conn, serial);
          } else {
            taskRelay.onConnectorConnected(slot, conn);
          }
        }
        if (conn.mode === 'adb') {
          const hasEnriched = lastUsbDevices.some((d) => d && d.serial === conn.serial && d._enriched && d.hardwareId);
          refreshAdbDevices({ quick: hasEnriched }).catch(() => {});
        } else {
          refreshAdbDevices({ quick: true }).catch(() => {});
        }
        if (conn.mode !== 'adb' && activeAccountMgr.updateProfileFromDeviceInfo(snapshot.deviceInfo || conn.deviceInfo)) {
          broadcastSse('account', activeAccountMgr.getPublicAccount());
        }
        try {
          const usbDev = lastUsbDevices.find((d) => d && (d.serial === conn.serial || (conn.hardwareId && d.hardwareId === conn.hardwareId))) || null;
          const savedRec = savedDevices.recordConnected(snapshot, {
            adbBinding: adbBindings.get(slot) || null,
            usbDevice: usbDev,
          });
          if (savedRec && savedRec.id) {
            manualDisconnectedIds.delete(savedRec.id);
            broadcastSse('saved-devices', savedDevices.list());
          }
        } catch (_) {}
        if (conn.mode !== 'adb') {
          const dInfo = snapshot.deviceInfo || conn.deviceInfo || {};
          const cid = String(dInfo.cloudDeviceId || '').trim();
          if (cid) {
            cloudManager.rememberDevice({
              cloudDeviceId: cid,
              mobileDeviceId: String(dInfo.mobileDeviceId || dInfo.phoneBleId || conn.connectedDeviceId || ''),
              deviceName: String(dInfo.mobileDeviceName || slot),
              deviceType: String(dInfo.deviceType || conn.deviceType || (String(slot).startsWith('pad') ? 'pad' : 'phone')),
            });
          }
          if (resolveSlotLanIp(conn)) {
            for (const k of Array.from(autoWirelessAttempted.keys())) {
              if (k.startsWith(`${slot}|`)) autoWirelessAttempted.delete(k);
            }
            clearWirelessAdbHintsForSlot(slot);
            if (activeMdnsWatcher && typeof activeMdnsWatcher.sendQuery === 'function') {
              activeMdnsWatcher.sendQuery();
            }
            refreshMdnsServices().catch(() => {});
            if (appPrefs.get().autoWirelessAdb) {
              autoConnectWirelessAdbForSlot(slot, conn, { force: false, bypassThrottle: true }).catch(() => {});
            }
          }
        }
        if (conn.deviceInfo) {
          normalizeDeviceStorageInfo(conn.deviceInfo);
          if (!(Number(conn.deviceInfo.totalByte) > 0)) {
            backfillStorageFromAdb(slot, conn).catch(() => {});
          }
        }
      }
      if (snapshot && snapshot.status === 'disconnected') {
        for (const k of Array.from(autoWirelessAttempted.keys())) {
          if (k.startsWith(`${slot}|`)) autoWirelessAttempted.delete(k);
        }
        clearWirelessAdbHintsForSlot(slot);
        taskRelay.onConnectorDisconnected(slot);
        keyMouse.onConnectorDisconnected(slot);
        cameraShare.onConnectorDisconnected(slot);
        pcMode.onConnectorDisconnected(slot);
        vdfsManager.onConnectorDisconnected(slot);
        if (typeof webdavDrive !== 'undefined' && webdavDrive) webdavDrive.onConnectorDisconnected(slot);
      }
      broadcastConnections();
    });
    conn.on('ws-message', (msg) => {
      broadcastSse('ws-message', { time: Date.now(), slot, msg });
      clipboardSync.handleDeviceMessage(slot, msg);
      taskRelay.handleDeviceMessage(slot, conn, msg);
      keyMouse.handleDeviceMessage(slot, conn, msg);
      cameraShare.handleDeviceMessage(slot, conn, msg);
      handlePhoneFileTransMessage(slot, conn, msg);
      handleStorageOrMediaWsMessage(slot, conn, msg);
      handleConnectCenterMsg(slot, conn, msg);
    });
  }

  const registry = new DeviceRegistry({
    onRegister: (slot, conn) => attachConnectorListeners(slot, conn),
  });
  const connectors = registry.connectors;
  for (const [slot, conn] of registry.entries()) {
    attachConnectorListeners(slot, conn);
  }

  const callbackServer = new PcsuiteCallbackServer({
    port: callbackPort,
    connector: connectors.phone,
    connectors,
  });
  const adbClipboard = new AdbClipboardManager({
    adbManager,
    onDeviceClipboard: (slot, text) => clipboardSync.handleAdbClipboardText(slot, text),
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'ADB-CLIP', message }),
  });
  const clipboardSync = new ClipboardSyncManager({
    connectors,
    adbClipboard,
    readText: clipboardAdapter && clipboardAdapter.readText ? clipboardAdapter.readText : () => '',
    writeText: clipboardAdapter && clipboardAdapter.writeText ? clipboardAdapter.writeText : () => false,
    readImage: clipboardAdapter && clipboardAdapter.readImage ? clipboardAdapter.readImage : () => null,
    writeImage: clipboardAdapter && clipboardAdapter.writeImage ? clipboardAdapter.writeImage : () => false,
    imageSyncEnabled: appPrefs.get().clipboardImageSync !== false,
    slotImageEnabled: appPrefs.get().clipboardImageSyncSlots || {},
    pushImageToSlot: async (slot, conn, imgObj) => {
      if (!conn || conn.status !== 'connected') return { ok: false };
      const adbSerial = conn.serial || (adbBindings.get(slot)?.serial) || '';
      const targetDir = '/Pictures/vivo-connect';
      const fileName = imgObj.fileName || `clip_${Date.now()}.png`;
      await fileManager.uploadFilesWithProgress(conn, {
        files: [{ fileName, buffer: imgObj.buffer }],
        targetDir,
        adbManager,
        adbSerial,
      });
      return { ok: true, fileName, savedPath: `${targetDir}/${fileName}` };
    },
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'CLIPBOARD', message }),
    onStateChange: () => {
      broadcastFeatures();
      if (typeof taskRelay !== 'undefined') {
        for (const [slot, conn] of Object.entries(connectors)) {
          if (conn && conn.status === 'connected') taskRelay.sendPcConfig(slot, conn);
        }
      }
    },
  });

  const taskRelay = new TaskRelayManager({
    connectors,
    adbManager,
    clipboardSync,
    writeText: clipboardAdapter && clipboardAdapter.writeText ? clipboardAdapter.writeText : () => false,
    writeImage: clipboardAdapter && clipboardAdapter.writeImage ? clipboardAdapter.writeImage : () => false,
    configPath: relayConfigPath,
    pictureThumbDelayMs,
    isDeviceMirroringOrExt: (slot) => {
      const m = getCombinedMirrorStatus();
      const e = getCombinedExtScreenStatus();
      return Boolean((m && m.slots && m.slots[slot] && m.slots[slot].running) || (e && e.slots && e.slots[slot] && e.slots[slot].running));
    },
    getReceiveDir: () => resolvePcReceiveDir(customReceiveDir).saveDir,
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'RELAY', message }),
  });

  const adbTaskRelay = new AdbTaskRelayMonitor({
    adbManager,
    taskRelay,
    isMirroring: (s) => {
      const m = getCombinedMirrorStatus();
      return Boolean(m && m.slots && m.slots[s] && m.slots[s].running);
    },
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'ADB-RELAY', message }),
  });

  const extTouchInput = new ExtTouchInputBridge({
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'EXT-TOUCH', message }),
  });
  const webExtScreen = new WebExtScreenManager({
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'WEB-EXT', message }),
    onStateChange: () => broadcastFeatures(),
    onTouchEvent: (slot, session, evt) => extTouchInput.handleTouchEvent(slot, session, evt),
  });

  taskRelay.on('config', (cfg) => broadcastSse('relay-config', cfg));
  taskRelay.on('call', (callObj) => broadcastSse('relay-call', callObj));
  taskRelay.on('verify-code', (item) => broadcastSse('relay-verify-code', item));
  taskRelay.on('notification', (item) => broadcastSse('relay-notification', item));
  taskRelay.on('picture', (item) => broadcastSse('relay-picture', item));
  taskRelay.on('picture-updated', (item) => broadcastSse('relay-picture-updated', item));
  taskRelay.on('history', (entry) => broadcastSse('relay-history', entry));
  taskRelay.on('history-updated', (entry) => broadcastSse('relay-history-updated', entry));
  taskRelay.on('status-updated', (st) => broadcastSse('relay-status', st));
  taskRelay.on('history-cleared', () => broadcastSse('relay-status', taskRelay.getStatus()));

  const genAlphaNum = (len) => {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const bytes = crypto.randomBytes(len);
    let out = '';
    for (let i = 0; i < len; i += 1) out += chars[bytes[i] % chars.length];
    return out;
  };
  const sharedShadowKey = genAlphaNum(32);
  const sharedShadowIv = genAlphaNum(16);

  const keyMouse = new KeyMouseManager({
    connectors,
    callbackServer,
    vivoesBridge,
    clipboardSync,
    accountManager: activeAccountMgr,
    sessionKey: sharedShadowKey,
    sessionIv: sharedShadowIv,
    getPrimaryScreenSize:
      getPrimaryScreenSize ||
      (keyMouseOptions && keyMouseOptions.getPrimaryScreenSize) ||
      (() => ({ width: 1920, height: 1080 })),
    isMirrorRunning: (slot) => {
      const m = getCombinedMirrorStatus();
      return Boolean(m && m.slots && m.slots[slot] && m.slots[slot].running);
    },
    stopMirrorForSlot: (slot) => {
      webMirror.stop(slot);
      screenMirror.stop(slot);
      if (onCloseMirrorWindow) onCloseMirrorWindow(slot);
      broadcastFeatures();
    },
    stopExtScreenForSlot: (slot) => {
      extScreen.stop(slot);
      broadcastFeatures();
    },
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'KEYMOUSE', message }),
    onStateChange: (st) => {
      broadcastSse('keymouse-status', st);
      broadcastFeatures();
    },
    ...(keyMouseOptions || {}),
  });

  const cameraShare = new CameraShareManager({
    connectors,
    callbackServer,
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'CAMERA', message }),
    onStateChange: (st) => {
      broadcastSse('camera-status', st);
      broadcastFeatures();
    },
    ...(cameraShareOptions || {}),
  });
  cameraShare.checkVirtualCameraInstalled().then(() => broadcastFeatures()).catch(() => {});

  const pcMode = new PcModeManager({
    connectors,
    callbackServer,
    isKeyMouseActive: (slot) => {
      const kmSt = keyMouse.getStatus();
      return Boolean(kmSt && kmSt.slots && kmSt.slots[slot] && kmSt.slots[slot].active);
    },
    stopConflictingSessions: (slot) => {
      webMirror.stop(slot);
      screenMirror.stop(slot);
      extScreen.stop(slot);
      if (onCloseMirrorWindow) onCloseMirrorWindow(slot);
      broadcastFeatures();
    },
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'PCMODE', message }),
    onStateChange: (st) => {
      broadcastSse('pcmode-status', st);
      broadcastFeatures();
    },
    ...(pcModeOptions || {}),
  });

  const vivoTws = new VivoTwsManager({
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'TWS', message }),
    onStateChange: (st) => {
      broadcastSse('tws-status', st);
      broadcastFeatures();
      if (typeof evaluateBatteryAndTray === 'function') evaluateBatteryAndTray();
    },
    ...(twsOptions || {}),
  });

  const defaultStylusConfigPath = appPrefsPath
    ? path.join(path.dirname(appPrefsPath), 'stylus-config.json')
    : '';
  const vivoStylus = new VivoStylusManager({
    configPath: defaultStylusConfigPath,
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'STYLUS', message }),
    onStateChange: (st) => {
      broadcastSse('stylus-status', st);
      broadcastFeatures();
      if (typeof evaluateBatteryAndTray === 'function') evaluateBatteryAndTray();
    },
    onGesture: (rec) => {
      broadcastSse('stylus-gesture', rec);
    },
    onLearnEvent: (ev) => {
      broadcastSse('stylus-learn', ev);
    },
    onOverlayChange: onStylusOverlayChange,
    onImuDelta: onStylusImuDelta,
    getFocusedMirrorSlot,
    onMirrorStylusAction,
    ...(stylusOptions || {}),
  });

  function resolveMusicAdbSerials() {
    const isOnlineSerial = (serial) => {
      if (!serial) return false;
      if (!Array.isArray(lastUsbDevices) || lastUsbDevices.length === 0) return true;
      const hit = lastUsbDevices.find((d) => d && d.serial === serial);
      return hit ? hit.state === 'device' : false;
    };
    const ordered = [];
    const pushUnique = (serial) => {
      const s = String(serial || '').trim();
      if (s && isOnlineSerial(s) && !ordered.includes(s)) ordered.push(s);
    };
    const activeBinding = adbBindings.get(activeSlot);
    if (activeBinding && activeBinding.serial) {
      pushUnique(activeBinding.serial);
    }
    const boundEntries = Array.from(adbBindings.entries());
    boundEntries.sort((a, b) => {
      const aPhone = a[0] === 'phone' || !isPadModelHint(a[0]) ? 0 : 1;
      const bPhone = b[0] === 'phone' || !isPadModelHint(b[0]) ? 0 : 1;
      return aPhone - bPhone;
    });
    for (const [, binding] of boundEntries) {
      if (binding && binding.serial) pushUnique(binding.serial);
    }
    const online = (Array.isArray(lastUsbDevices) ? lastUsbDevices : []).filter((d) => d && d.state === 'device' && d.serial);
    online.sort((a, b) => {
      const score = (d) => {
        const brand = String(d.brand || d.brandLabel || '').toLowerCase();
        const isVivo = brand.includes('vivo') || brand.includes('iqoo');
        const isPhone = d.deviceType !== 'pad';
        return (isVivo ? 2 : 0) + (isPhone ? 1 : 0);
      };
      return score(b) - score(a);
    });
    for (const d of online) pushUnique(d.serial);
    return ordered;
  }

  function getMusicDeviceOptions() {
    if (Boolean(appPrefs.get().demoMode)) {
      return [{ serial: 'demo-phone', label: '演示手机', deviceType: 'phone' }];
    }
    const serials = resolveMusicAdbSerials();
    return serials.map((serial) => {
      let label = '';
      let deviceType = 'phone';
      for (const [slot, binding] of adbBindings.entries()) {
        if (binding && binding.serial === serial) {
          const conn = registry.get(slot);
          const di = conn && conn.deviceInfo;
          label = (di && (di.mobileDeviceName || di.deviceName || di.model)) || '';
          deviceType = (conn && conn.deviceType) || (isPadModelHint(slot) ? 'pad' : 'phone');
          break;
        }
      }
      if (!label && Array.isArray(lastUsbDevices)) {
        const hit = lastUsbDevices.find((d) => d && d.serial === serial);
        if (hit) {
          label = hit.marketName || hit.model || hit.product || '';
          deviceType = hit.deviceType || deviceType;
        }
      }
      return { serial, label: String(label || serial).trim(), deviceType };
    });
  }

  const adbMusic = new AdbMusicMonitor({
    adbManager,
    getTargetSerial: () => resolveMusicAdbSerials()[0] || '',
    getTargetSerials: resolveMusicAdbSerials,
    getDeviceOptions: getMusicDeviceOptions,
    isDemoMode: () => Boolean(appPrefs.get().demoMode),
    preferPcMusic: () => Boolean(reverseAudio && reverseAudio.running),
    getLyricsProvider: () => appPrefs.get().musicLyricsProvider || 'auto',
    enablePcMusic: process.platform === 'win32' && process.env.VIVO_DISABLE_PC_MUSIC !== '1',
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'MUSIC', message }),
    ...(adbMusicOptions || {}),
  });
  const adbMusicVisualizer = new AdbMusicVisualizer({
    adbManager,
    getMusicState: () => adbMusic.getState(),
    isEnabled: () => {
      const p = appPrefs.get();
      return Boolean(p.musicRealtimeVisualizer !== false && !p.demoMode);
    },
    isConflict: (serial) => {
      if (!serial || !webMirror || !webMirror.sessions) return false;
      for (const sess of webMirror.sessions.values()) {
        if (sess && sess.running && sess.source === 'adb' && sess.audioOutput === 'pc') {
          if (sess.serial === serial || (sess.adbSession && sess.adbSession.serial === serial)) {
            return true;
          }
        }
      }
      return false;
    },
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'MUSIC-VIZ', message }),
    ...(adbMusicVisualizerOptions || {}),
  });
  adbMusic.on('update', (st) => {
    broadcastSse('adb-music', st);
    adbMusicVisualizer.syncState();
  });

  const cloudManager =
    injectedCloudManager ||
    new CloudConnectManager({
      accountManager: activeAccountMgr,
      onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'CLOUD', message }),
      ...(cloudOptions || {}),
    });

  const vdfsManager =
    injectedVdfsManager ||
    new VdfsManager({
      connectors,
      callbackServer,
      cloudManager,
      accountManager,
      sessionKey: sharedShadowKey,
      sessionIv: sharedShadowIv,
      onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'VDFS', message }),
      onStateChange: (st) => {
        broadcastSse('vdfs-status', st);
        broadcastFeatures();
      },
      ...(vdfsOptions || {}),
    });

  vdfsManager.attachCallbackServer(callbackServer);
  remotePcDetector.attachCallbackServer(callbackServer);
  vdfsManager.setCloudManager(cloudManager);
  keyMouse.setVdfsManager(vdfsManager);
  cloudManager.on('vdfs-forward', ({ role, msgData, raw }) => {
    vdfsManager.handleCloudForwardRecv(role, raw ? { raw } : msgData);
  });
  cloudManager.on('device-connected', (peer) => {
    vdfsManager.notifyConnectionState(peer && peer.deviceType);
  });
  cloudManager.on('device-disconnected', (evt) => {
    vdfsManager.notifyConnectionState(evt && evt.deviceType);
    if (typeof webdavDrive !== 'undefined' && webdavDrive) {
      webdavDrive.onCloudDisconnected(evt && evt.cloudDeviceId);
    }
  });
  cloudManager.on('status', (st) => {
    broadcastSse('cloud-status', st);
    broadcastFeatures();
  });
  cloudManager.on('transfer-complete', (info) => {
    broadcastSse('cloud-transfer-complete', info);
  });
  vdfsManager.on('state', (st) => {
    broadcastSse('vdfs-status', st);
    broadcastFeatures();
  });
  vdfsManager.checkDriver().then(() => broadcastFeatures()).catch(() => {});

  const webdavDrive =
    injectedWebdavDrive ||
    new WebDavDriveManager({
      connectors,
      fileManager,
      adbManager,
      cloudManager,
      getAdbSerialForSlot: (slot, conn) => {
        const binding = adbBindings.get(slot);
        return (binding && binding.serial) || (conn && conn.serial) || '';
      },
      onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'DRIVE', message }),
      onStateChange: (st) => {
        broadcastSse('drive-status', st);
        broadcastFeatures();
      },
      ...(webdavOptions || {}),
    });
  webdavDrive.on('state', (st) => {
    broadcastSse('drive-status', st);
    broadcastFeatures();
  });

  notesManager.on('relay', (relay) => {
    pushLog({
      time: new Date().toISOString(),
      level: 'info',
      tag: 'NOTE-RELAY',
      message: relay.active
        ? `便签接力 (${relay.deviceName}): 正在查看「${relay.title}」`
        : `便签接力 (${relay.deviceName}): 已离开笔记详情`,
    });
    broadcastSse('note-relay', relay);
  });
  notesManager.on('sync-complete', (evt) => {
    broadcastSse('note-sync-complete', evt);
  });
  notesManager.on('action-status', (evt) => {
    pushLog({
      time: new Date().toISOString(),
      level: evt.status === 'locked' ? 'warn' : 'info',
      tag: 'NOTE-CONT',
      message: `笔记连续互通 (${evt.slot}/${evt.action}): ${evt.message}`,
    });
    broadcastSse('note-action-status', evt);
  });

  function upsertTransferProgress(task) {
    const idx = transferTasks.findIndex((t) => t.id === task.id);
    if (idx >= 0) {
      transferTasks[idx] = { ...transferTasks[idx], ...task, updatedAt: Date.now() };
    } else {
      transferTasks.unshift({ ...task, updatedAt: Date.now() });
      if (transferTasks.length > 20) transferTasks.length = 20;
    }
    broadcastSse('transfer-progress', transferTasks[idx >= 0 ? idx : 0]);
  }

  function resolveSlotAllocation({ slot = '', deviceType = '', deviceId = '', hardwareId = '', product = '', ip = '', port = 0, serial = '' } = {}) {
    let inferredType = deviceType;
    if (!inferredType && product && isPadModelHint(product)) {
      inferredType = 'pad';
    }
    if (!inferredType && deviceId) {
      const idStr = String(deviceId);
      const cached =
        lastEsDevices.find((d) => d.deviceId === idStr) ||
        lastLanDevices.find((d) => d.deviceId === idStr) ||
        lastUsbDevices.find((d) => d.serial === idStr || d.hardwareId === idStr);
      if (cached && String(cached.deviceType || '').toLowerCase() === 'pad') inferredType = 'pad';
    }
    if (!inferredType && ip) {
      const lan = lastLanDevices.find((d) => d.ip === String(ip).trim());
      if (lan && String(lan.deviceType || '').toLowerCase() === 'pad') inferredType = 'pad';
    }
    return registry.allocateSlot({
      slot,
      deviceType: inferredType,
      deviceId,
      serial,
      hardwareId,
      ip,
      port,
      product,
    });
  }

  function isVivoSavedEntry(entry) {
    if (!entry) return false;
    if (entry.pcsuiteInstalled === true) return true;
    const b = String(entry.brand || '').trim().toLowerCase();
    if (b === 'vivo' || b === 'iqoo') return true;
    const mode = String(entry.lastMode || '').trim().toLowerCase();
    return (
      mode === 'es-preconnect' ||
      mode === 'es-ble' ||
      mode === 'es-ssdp' ||
      mode === 'lan' ||
      mode === 'usb' ||
      mode === 'passive'
    );
  }

  function findConnectedSlotForIdentity({
    hardwareId = '',
    deviceId = '',
    usbSerial = '',
    wirelessSerial = '',
    serial = '',
    ip = '',
  } = {}) {
    const hw = String(hardwareId || '').trim();
    const did = String(deviceId || '').trim();
    const serialSet = new Set(
      [usbSerial, wirelessSerial, serial].map((v) => String(v || '').trim()).filter(Boolean)
    );
    const extractIp = (v) => {
      const s = String(v || '').trim();
      if (!s) return '';
      if (s.includes(':')) {
        const host = s.split(':')[0].trim();
        return host && host !== '127.0.0.1' ? host : '';
      }
      return s !== '127.0.0.1' ? s : '';
    };
    const targetIp = extractIp(ip) || extractIp(wirelessSerial) || extractIp(serial);

    for (const [s, conn] of registry.entries()) {
      if (!conn || conn.status !== 'connected') continue;
      const d = conn.deviceInfo || {};
      const binding = adbBindings.get(s) || null;
      const matchHw =
        hw &&
        (conn.hardwareId === hw ||
          d.hardwareId === hw ||
          (binding && binding.hardwareId === hw));
      const matchId = did && (conn.connectedDeviceId === did || d.phoneBleId === did);
      let matchSerial = false;
      if (serialSet.size > 0) {
        for (const cand of serialSet) {
          if (
            conn.serial === cand ||
            (binding &&
              (binding.serial === cand ||
                binding.usbSerial === cand ||
                binding.wirelessSerial === cand))
          ) {
            matchSerial = true;
            break;
          }
        }
      }
      const connIp = conn.ip && conn.ip !== '127.0.0.1' ? String(conn.ip).trim() : '';
      const matchIp =
        Boolean(targetIp) &&
        ((connIp && connIp === targetIp) ||
          (d.wlanIp && String(d.wlanIp).trim() === targetIp) ||
          (binding &&
            binding.wirelessSerial &&
            String(binding.wirelessSerial).startsWith(`${targetIp}:`)));
      if (matchHw || matchId || matchSerial || matchIp) {
        return { slot: s, connector: conn };
      }
    }
    return null;
  }

  /**
   * Drop a slot whose connect attempt failed: reset its connector and remove dynamic
   * `phone-N` / `pad-N` slots, so a failed attempt never leaves a ghost device behind.
   */
  async function releaseFailedSlot(slot, connector) {
    const target = connector || registry.get(slot);
    if (target) {
      try {
        await target.disconnect(true);
      } catch (_) {
        // ignore cleanup errors
      }
    }
    registry.removeExtraSlot(slot);
    adbPrefs.delete(slot);
    adbBindings.delete(slot);
    const failed = registry.get(slot);
    if (activeSlot === slot && (!failed || failed.status !== 'connected')) {
      const nextConnected = registry.entries().find(([, c]) => c && c.status === 'connected');
      activeSlot = nextConnected ? nextConnected[0] : 'phone';
    }
    broadcastConnections();
  }

  function getActiveConnector() {
    return registry.get(activeSlot) || registry.get('phone') || registry.values()[0];
  }

  function getTargetConnector(slot = '') {
    const s = String(slot || '').trim();
    if (s && registry.has(s)) return registry.get(s);
    const act = registry.get(activeSlot);
    if (act && act.status === 'connected') return act;
    const anyConnected = registry.values().find((c) => c && c.status === 'connected');
    if (anyConnected) return anyConnected;
    return act || registry.get('phone');
  }

  function getConnectionsPayload() {
    const map = registry.getSnapshotsMap();
    return {
      activeSlot,
      autoConnectSuspended,
      ...map,
      devices: registry.getDeviceList().map((d) => ({ ...d, adb: adbBindings.get(d.slot) || null })),
    };
  }

  /**
   * Resolve the ADB transport group (USB + wireless) belonging to one slot's device.
   * Correlation uses the shared hardware identity (`ro.serialno`), so two different
   * devices are never mixed together.
   */
  function findAdbGroupForSlot(slot, devices) {
    const conn = registry.get(slot);
    if (!conn) return null;
    const online = (devices || []).filter((d) => d && d.state === 'device');
    if (!online.length) return null;

    const claimedSerials = new Set();
    const claimedHwIds = new Set();
    for (const [otherSlot, otherConn] of registry.entries()) {
      if (otherSlot === slot || !otherConn || otherConn.status !== 'connected') continue;
      if (otherConn.serial) claimedSerials.add(otherConn.serial);
      const oHw = otherConn.hardwareId || (otherConn.deviceInfo && otherConn.deviceInfo.hardwareId);
      if (oHw) claimedHwIds.add(oHw);
      const oBind = adbBindings.get(otherSlot);
      if (oBind && oBind.serial) claimedSerials.add(oBind.serial);
      if (oBind && oBind.hardwareId) claimedHwIds.add(oBind.hardwareId);
    }

    let anchor = null;
    if (conn.serial) anchor = online.find((d) => d.serial === conn.serial) || null;
    if (!anchor && conn.hardwareId) {
      anchor = online.find((d) => d.hardwareId && d.hardwareId === conn.hardwareId) || null;
    }
    if (!anchor && conn.ip) {
      anchor =
        online.find((d) => d.transport === 'wireless' && String(d.serial || '').startsWith(`${conn.ip}:`)) || null;
    }
    if (!anchor) {
      const unclaimed = online.filter((d) => {
        if (claimedSerials.has(d.serial)) return false;
        if (d.hardwareId && claimedHwIds.has(d.hardwareId)) return false;
        return true;
      });
      const dInfo = conn.deviceInfo || {};
      const baseType = registry.inferBaseType({
        slot,
        deviceType: dInfo.deviceType || conn.deviceType,
        product: dInfo.product,
      });
      const isVivoConn = conn.status === 'connected' && conn.mode !== 'adb';
      const sameType = unclaimed.filter((d) => {
        if (d.deviceType !== baseType) return false;
        if (isVivoConn && d.isVivoBrand === false) return false;
        return true;
      });
      const name = String(dInfo.mobileDeviceName || '').toLowerCase();
      if (name) {
        anchor =
          sameType.find((d) => {
            const model = String(d.model || '').toLowerCase();
            return model && (name.includes(model) || model.includes(name));
          }) || null;
      }
      if (!anchor && sameType.length === 1) anchor = sameType[0];
    }
    if (!anchor) return null;

    const hardwareId = String(anchor.hardwareId || '');
    if (!hardwareId) {
      return {
        hardwareId: '',
        usb: anchor.transport === 'usb' ? anchor : null,
        wireless: anchor.transport === 'wireless' ? anchor : null,
      };
    }
    const group = online.filter((d) => String(d.hardwareId || '') === hardwareId);
    return {
      hardwareId,
      usb: group.find((d) => d.transport === 'usb') || null,
      wireless: group.find((d) => d.transport === 'wireless') || null,
    };
  }

  /**
   * Store the freshly listed ADB devices, refresh per-slot bindings, broadcast UI updates and
   * move running ADB mirror sessions to the preferred transport of the *same* device only.
   */
  function applyAdbDevices(devices) {
    const rawList = Array.isArray(devices) ? devices : [];
    const list = rawList.filter(
      (d) => !(d && (d.transport === 'wireless' || AdbManager.classifyTransport(d.serial) === 'wireless') && d.state === 'offline')
    );
    lastUsbDevices = list;

    const prevUsb = adbUsbPresent;
    adbUsbPresent = new Set(list.filter((d) => d.transport === 'usb' && d.hardwareId).map((d) => d.hardwareId));
    const prevBindingSerials = new Map();
    for (const [s, b] of adbBindings.entries()) {
      prevBindingSerials.set(s, (b && b.serial) || '');
    }
    let batteryCleared = false;
    const batteryRefreshSlots = [];
    let forceBatteryRefresh = false;

    for (const [slot, conn] of registry.entries()) {
      const group = findAdbGroupForSlot(slot, list);
      if (!group) {
        adbBindings.delete(slot);
        adbBatteryAttemptMap.delete(slot);
        const prefEntry = adbPrefs.get(slot);
        if (prefEntry && prefEntry.mode === 'wireless') {
          adbPrefs.delete(slot);
        }
        if (
          conn &&
          conn.mode !== 'adb' &&
          conn.status === 'connected' &&
          conn.deviceInfo &&
          conn.deviceInfo._batterySource === 'adb'
        ) {
          conn.deviceInfo.batteryLevel = null;
          conn.deviceInfo.batteryCharging = false;
          conn.deviceInfo.batteryChargingWatts = null;
          delete conn.deviceInfo._batterySource;
          batteryCleared = true;
        }
        if (
          conn &&
          conn.mode !== 'adb' &&
          conn.status === 'connected' &&
          conn.deviceInfo &&
          conn.deviceInfo._stylusSource === 'adb'
        ) {
          delete conn.deviceInfo.stylus;
          delete conn.deviceInfo._stylusSource;
          batteryCleared = true;
        }
        if (conn && conn.mode === 'adb' && conn.status === 'connected') {
          const isWirelessDrop = AdbManager.classifyTransport(conn.serial) === 'wireless';
          const devLabel = (conn.deviceInfo && conn.deviceInfo.mobileDeviceName) || conn.serial || slot;
          pushLog({
            time: new Date().toISOString(),
            level: 'info',
            tag: 'ADB',
            message: isWirelessDrop
              ? `无线 ADB 设备已掉线，自动断开连接 (${slot}): ${devLabel}`
              : `通用 ADB 设备已离线 (${slot}): ${devLabel}`,
          });
          conn.disconnect(true).then(() => {
            registry.removeExtraSlot(slot);
            if (!registry.has(activeSlot)) {
              const nextConnected = registry.entries().find(([, c]) => c && c.status === 'connected');
              activeSlot = nextConnected ? nextConnected[0] : 'phone';
            }
            broadcastConnections();
          }).catch(() => {});
        }
        continue;
      }
      const hardwareId = String(group.hardwareId || '');
      let prefEntry = adbPrefs.get(slot);
      // A manual wireless choice only applies to the device it was made for.
      if (prefEntry && prefEntry.hardwareId && hardwareId && prefEntry.hardwareId !== hardwareId) {
        adbPrefs.delete(slot);
        prefEntry = null;
      }
      // Wireless transport vanished while USB is still available: drop stale wireless preference.
      if (prefEntry && prefEntry.mode === 'wireless' && !group.wireless && group.usb) {
        adbPrefs.delete(slot);
        prefEntry = null;
      }
      // The same device just showed up over USB while being used wirelessly: switch to wired.
      if (group.usb && hardwareId && !prevUsb.has(hardwareId) && prefEntry) {
        adbPrefs.delete(slot);
        prefEntry = null;
        pushLog({
          time: new Date().toISOString(),
          level: 'info',
          tag: 'ADB',
          message: `${slot} 已接入有线 ADB，自动切换为有线连接`,
        });
      }
      const preferWireless = Boolean(prefEntry && prefEntry.mode === 'wireless');
      const effective = preferWireless ? group.wireless || group.usb : group.usb || group.wireless;
      if (conn && conn.mode === 'adb' && effective && effective.serial && conn.serial !== effective.serial) {
        conn.serial = effective.serial;
      }
      const nextSerial = effective ? effective.serial : '';
      const prevSerial = prevBindingSerials.get(slot) || '';
      adbBindings.set(slot, {
        hardwareId,
        serial: nextSerial,
        transport: effective ? effective.transport : '',
        pref: preferWireless ? 'wireless' : 'auto',
        usbSerial: group.usb ? group.usb.serial : '',
        wirelessSerial: group.wireless ? group.wireless.serial : '',
      });
      if (conn && conn.status === 'connected' && nextSerial) {
        const serialChanged = nextSerial !== prevSerial;
        const missingBattery = !(conn.deviceInfo && typeof conn.deviceInfo.batteryLevel === 'number' && Number.isFinite(conn.deviceInfo.batteryLevel));
        if (serialChanged || missingBattery) {
          batteryRefreshSlots.push(slot);
          if (serialChanged) forceBatteryRefresh = true;
        }
      }
    }

    // Follow transport switches for running ADB mirror sessions, but only for the same device.
    for (const [slot, binding] of adbBindings.entries()) {
      const session = webMirror.sessions && webMirror.sessions.get(slot);
      if (!session || !session.running || session.source !== 'adb' || !binding.serial) continue;
      if (!session.adbSerial || session.adbSerial === binding.serial) continue;
      const currentHw = adbManager.getIdentity(session.adbSerial);
      if (!currentHw || currentHw !== binding.hardwareId) continue;
      webMirror.switchAdbTransport(slot, binding.serial).catch((err) => {
        pushLog({
          time: new Date().toISOString(),
          level: 'warn',
          tag: 'ADB',
          message: `ADB 通道切换失败 (${slot}): ${err.message}`,
        });
      });
    }

    const sig = JSON.stringify({
      devices: list.map((d) => `${d.serial}|${d.state}|${d.transport}|${d.hardwareId || ''}|${d.deviceType || ''}|${d.model || ''}|${d.brandLabel || ''}|${d.pcsuiteInstalled}`),
      bindings: Array.from(adbBindings.entries()),
    });
    if (sig !== lastAdbStateSig || batteryCleared) {
      lastAdbStateSig = sig;
      broadcastSse('adb-devices', list);
      broadcastConnections();
      if (adbMusic) adbMusic.notifyDevicesChanged();
    }
    if (batteryRefreshSlots.length > 0) {
      pollAdbBatteryLevels({ force: forceBatteryRefresh, slots: batteryRefreshSlots }).catch(() => {});
    }
  }

  /**
   * Re-list ADB devices (cheap quick pass, upgrading to full enrichment when a new serial
   * appears) and refresh transport bindings.
   */
  let adbFullRefreshQueued = false;
  async function refreshAdbDevices({ quick = true } = {}) {
    if (adbBusy) {
      if (!quick) adbFullRefreshQueued = true;
      return lastUsbDevices;
    }
    adbBusy = true;
    try {
      let devices;
      try {
        devices = await adbManager.listDevices({ quick });
      } catch (_) {
        return lastUsbDevices;
      }
      if (quick && devices.some((d) => d.state === 'device' && (!d.hardwareId || !d._enriched))) {
        try {
          devices = await adbManager.listDevices();
        } catch (_) {
          // keep the quick list when enrichment fails
        }
      }
      applyAdbDevices(devices);
      return devices;
    } finally {
      adbBusy = false;
      if (adbFullRefreshQueued) {
        adbFullRefreshQueued = false;
        refreshAdbDevices({ quick: false }).catch(() => {});
      }
    }
  }

  function startAdbPolling() {
    if (!adbPollTimer) {
      adbPollTimer = setInterval(() => {
        const anyConnected = registry.values().some((c) => c && c.status === 'connected');
        const anyAdbSession = Array.from(webMirror.sessions.values()).some((s) => s && s.running && s.source === 'adb');
        if (!anyConnected && !anyAdbSession && !lastUsbDevices.length) return;
        refreshAdbDevices().catch(() => {});
      }, 5000);
      if (typeof adbPollTimer.unref === 'function') adbPollTimer.unref();
    }
    if (!adbBatteryPollTimer) {
      adbBatteryPollTimer = setInterval(() => {
        pollAdbBatteryLevels().catch(() => {});
      }, 60000);
      if (typeof adbBatteryPollTimer.unref === 'function') adbBatteryPollTimer.unref();
    }
    if (adbMusic) adbMusic.start();
    if (activeMdnsWatcher && !mdnsWatcher && typeof activeMdnsWatcher.start === 'function') {
      activeMdnsWatcher.start();
    }
  }

  function isLanIpv4(ip) {
    const s = String(ip || '').trim();
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s)) return false;
    const parts = s.split('.').map(Number);
    if (!parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) return false;
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  function resolveSlotLanIp(conn) {
    if (!conn) return '';
    if (isLanIpv4(conn.ip)) return String(conn.ip).trim();
    const info = conn.deviceInfo && typeof conn.deviceInfo === 'object' ? conn.deviceInfo : null;
    if (info && isLanIpv4(info.wlanIp)) return String(info.wlanIp).trim();
    return '';
  }

  function mergeMdnsServiceLists(...lists) {
    const bySerial = new Map();
    for (const list of lists) {
      if (!Array.isArray(list)) continue;
      for (const raw of list) {
        if (!raw || !raw.serial) continue;
        const serial = String(raw.serial).trim();
        const hw = String(raw.hardwareId || extractHardwareIdFromMdnsName(raw.name) || '').trim();
        const source = String(raw.source || '').trim();
        const protocol = String(raw.protocol || '').trim();
        const prev = bySerial.get(serial);
        if (!prev) {
          const item = {
            name: String(raw.name || '').trim(),
            serviceType: String(raw.serviceType || '_adb-tls-connect._tcp').trim(),
            ip: String(raw.ip || '').trim(),
            port: Number(raw.port) || 0,
            serial,
            hardwareId: hw,
          };
          if (source) item.source = source;
          if (protocol) item.protocol = protocol;
          bySerial.set(serial, item);
        } else {
          if (!prev.hardwareId && hw) {
            prev.hardwareId = hw;
            if (!prev.name && raw.name) prev.name = String(raw.name).trim();
          }
          if (!prev.source && source) prev.source = source;
          if (!prev.protocol && protocol) prev.protocol = protocol;
        }
      }
    }
    return Array.from(bySerial.values());
  }

  async function cleanupStaleWirelessSerials(hardwareId, activeSerial, extraCandidates = []) {
    if (typeof adbManager.disconnectWireless !== 'function') return [];
    const targetHw = String(hardwareId || '').trim();
    const keepSerial = String(activeSerial || '').trim();
    const stale = new Set();
    const consider = (ser) => {
      const s = String(ser || '').trim();
      if (!s || s === keepSerial) return;
      if (AdbManager.classifyTransport(s) !== 'wireless') return;
      stale.add(s);
    };
    if (targetHw) {
      if (Array.isArray(lastUsbDevices)) {
        for (const d of lastUsbDevices) {
          if (d && d.hardwareId === targetHw && d.transport === 'wireless') consider(d.serial);
        }
      }
      for (const binding of adbBindings.values()) {
        if (binding && binding.hardwareId === targetHw && binding.wirelessSerial) {
          consider(binding.wirelessSerial);
        }
      }
      const savedList = typeof savedDevices.list === 'function' ? savedDevices.list() : [];
      for (const entry of savedList) {
        if (entry && entry.hardwareId === targetHw && entry.wirelessSerial) {
          consider(entry.wirelessSerial);
        }
      }
    }
    for (const extra of Array.isArray(extraCandidates) ? extraCandidates : []) {
      consider(extra);
    }
    const disconnected = [];
    for (const oldSer of stale) {
      try {
        await adbManager.disconnectWireless(oldSer);
        disconnected.push(oldSer);
      } catch (_) {}
    }
    return disconnected;
  }

  function collectKnownTargetIps(extraIps = []) {
    const out = [];
    const seen = new Set();
    const pushIp = (raw) => {
      const ip = String(raw || '').trim();
      if (!isLanIpv4(ip) || seen.has(ip)) return;
      seen.add(ip);
      out.push(ip);
    };
    for (const ip of Array.isArray(extraIps) ? extraIps : []) pushIp(ip);
    for (const c of registry.values()) {
      if (c && c.status === 'connected') pushIp(resolveSlotLanIp(c));
    }
    if (Array.isArray(lastUsbDevices)) {
      for (const d of lastUsbDevices) {
        if (!d || d.state !== 'device' || d.transport !== 'wireless') continue;
        const idx = String(d.serial || '').lastIndexOf(':');
        if (idx > 0) pushIp(String(d.serial).slice(0, idx));
      }
    }
    const savedList = typeof savedDevices.list === 'function' ? savedDevices.list() : [];
    for (const entry of savedList) {
      if (!entry) continue;
      pushIp(entry.lanIp);
      pushIp(entry.wlanIp);
    }
    return out;
  }

  function collectOnlineWirelessServices() {
    const out = [];
    if (!Array.isArray(lastUsbDevices)) return out;
    for (const d of lastUsbDevices) {
      if (!d || d.state !== 'device' || d.transport !== 'wireless') continue;
      const serial = String(d.serial || '').trim();
      const idx = serial.lastIndexOf(':');
      if (idx <= 0) continue;
      const ip = serial.slice(0, idx).trim();
      const port = Number(serial.slice(idx + 1));
      if (!ip || !Number.isInteger(port) || port <= 0 || port > 65535) continue;
      out.push({
        name: String(d.model || d.rawModel || serial).trim(),
        serviceType: '_adb-tls-connect._tcp',
        ip,
        port,
        serial,
        hardwareId: String(d.hardwareId || '').trim(),
        source: 'online',
      });
    }
    return out;
  }

  function collectSavedCandidatePortsForIp(ip) {
    const cleanIp = String(ip || '').trim();
    const ports = [];
    const seen = new Set();
    const pushPort = (p) => {
      const n = Number(p);
      if (!Number.isInteger(n) || n <= 0 || n > 65535 || seen.has(n)) return;
      seen.add(n);
      ports.push(n);
    };
    const savedList = typeof savedDevices.list === 'function' ? savedDevices.list() : [];
    for (const entry of savedList) {
      if (!entry) continue;
      if (entry.lanIp !== cleanIp && entry.wlanIp !== cleanIp) continue;
      const wl = String(entry.wirelessSerial || '').trim();
      if (wl.startsWith(`${cleanIp}:`)) {
        pushPort(wl.slice(cleanIp.length + 1));
      }
    }
    pushPort(5555);
    return ports;
  }

  async function refreshMdnsServices({ targetIps = [], probeKnown = false, includeOnline = true } = {}) {
    const watched =
      activeMdnsWatcher && typeof activeMdnsWatcher.getKnownServices === 'function'
        ? activeMdnsWatcher.getKnownServices()
        : [];
    const allTargetIps = collectKnownTargetIps(targetIps);
    if (activeMdnsWatcher && typeof activeMdnsWatcher.sendQuery === 'function' && allTargetIps.length > 0) {
      try { activeMdnsWatcher.sendQuery(allTargetIps); } catch (_) {}
    }
    let live = [];
    if (typeof adbManager.listMdnsConnectServices === 'function') {
      try {
        const raw = await adbManager.listMdnsConnectServices({ targetIps: allTargetIps });
        live = Array.isArray(raw) ? raw : [];
      } catch (_) {
        live = [];
      }
    }
    const onlineWireless = includeOnline ? collectOnlineWirelessServices() : [];
    const probed = [];
    let services = mergeMdnsServiceLists(
      live.map((s) => (s && !s.source ? { ...s, source: 'mdns' } : s)),
      watched.map((s) => (s && !s.source ? { ...s, source: 'mdns' } : s)),
      onlineWireless
    );
    if (probeKnown) {
      const probeTargets = [];
      const seenProbe = new Set();
      const pushProbe = (raw) => {
        const ip = String(raw || '').trim();
        if (!isLanIpv4(ip) || seenProbe.has(ip)) return;
        seenProbe.add(ip);
        probeTargets.push(ip);
      };
      for (const ip of Array.isArray(targetIps) ? targetIps : []) pushProbe(ip);
      if (!probeTargets.length) {
        for (const c of registry.values()) {
          if (c && c.status === 'connected') pushProbe(resolveSlotLanIp(c));
        }
      }
      const probeJobs = probeTargets
        .filter((ip) => !services.some((s) => s && s.ip === ip && Number(s.port) > 0))
        .map(async (ip) => {
          const ports = collectSavedCandidatePortsForIp(ip);
          if (!ports.length) return [];
          const sub = classifyTargetSubnet(ip);
          const hits = await probeKnownAdbPorts(ip, ports, { localAddress: sub.preferredLocalIp }).catch(() => []);
          return hits.map((h) => ({
            name: `adb-${h.ip}:${h.port}`,
            serviceType: '_adb-tls-connect._tcp',
            ip: h.ip,
            port: h.port,
            serial: h.serial,
            hardwareId: '',
            source: 'tcp-probe',
            protocol: h.protocol || '',
          }));
        });
      if (probeJobs.length > 0) {
        const jobResults = await Promise.all(probeJobs);
        for (const list of jobResults) {
          for (const item of list) probed.push(item);
        }
      }
      if (probed.length > 0) {
        services = mergeMdnsServiceLists(services, probed);
      }
    }
    lastMdnsServices = services;
    const sig = JSON.stringify(services.map((s) => `${s.serial}|${s.name || ''}|${s.hardwareId || ''}|${s.source || ''}`));
    if (sig !== lastMdnsSig) {
      lastMdnsSig = sig;
      broadcastSse('adb-mdns', services);
    }
    return services;
  }

  const inFlightDeepScans = new Map();
  async function discoverWirelessAdbWithDiagnostics({ targetIp = '', deepScan = false, scanOptions = null } = {}) {
    let cleanIp = String(targetIp || '').trim();
    if (!cleanIp) {
      for (const c of registry.values()) {
        if (c && c.status === 'connected' && c.mode !== 'adb') {
          const lanIp = resolveSlotLanIp(c);
          if (lanIp) {
            cleanIp = lanIp;
            break;
          }
        }
      }
    }
    if (deepScan && cleanIp && !scanOptions && inFlightDeepScans.has(cleanIp)) {
      return inFlightDeepScans.get(cleanIp);
    }
    const runTask = async () => {
    const subnetInfo = cleanIp ? classifyTargetSubnet(cleanIp) : null;
    let services = await refreshMdnsServices({
      targetIps: cleanIp ? [cleanIp] : [],
      probeKnown: true,
    });
    let matchedCount = cleanIp
      ? services.filter((s) => s && s.ip === cleanIp && Number(s.port) > 0).length
      : 0;
    let scanned = null;
    let firewallMode = '';
    let canDeepScan = false;
    const isScanEligible = Boolean(
      cleanIp && (isLanIpv4(cleanIp) || (cleanIp.startsWith('127.') && scanOptions))
    );

    if (matchedCount === 0 && isScanEligible) {
      const localAddress = subnetInfo ? subnetInfo.preferredLocalIp : '';
      const priorityPorts = collectSavedCandidatePortsForIp(cleanIp);
      if (deepScan) {
        scanned = await discoverWirelessAdbPortsByTcpScan(cleanIp, {
          localAddress,
          priorityPorts,
          ...(scanOptions && typeof scanOptions === 'object' ? scanOptions : {}),
        });
        firewallMode = scanned.firewallMode || '';
      } else {
        const fw = await detectTcpFirewallMode(cleanIp, {
          localAddress,
          ...(scanOptions && scanOptions.canaryPorts ? { canaryPorts: scanOptions.canaryPorts } : {}),
        }).catch(() => ({ mode: 'drop' }));
        firewallMode = fw.mode || 'drop';
        if (firewallMode === 'fast-rst') {
          scanned = await discoverWirelessAdbPortsByTcpScan(cleanIp, {
            localAddress,
            priorityPorts,
            ...(scanOptions && typeof scanOptions === 'object' ? scanOptions : {}),
          });
        } else if (firewallMode === 'drop') {
          canDeepScan = true;
        }
      }
      if (scanned && Array.isArray(scanned.ports) && scanned.ports.length > 0) {
        const scanEntries = scanned.ports.map((p) => ({
          name: `adb-${p.ip}:${p.port}`,
          serviceType: '_adb-tls-connect._tcp',
          ip: p.ip,
          port: p.port,
          serial: p.serial,
          hardwareId: '',
          source: 'tcp-scan',
          protocol: p.protocol || '',
        }));
        services = mergeMdnsServiceLists(services, scanEntries);
        lastMdnsServices = services;
        const sig = JSON.stringify(services.map((s) => `${s.serial}|${s.name || ''}|${s.hardwareId || ''}|${s.source || ''}`));
        if (sig !== lastMdnsSig) {
          lastMdnsSig = sig;
          broadcastSse('adb-mdns', services);
        }
      }
      matchedCount = services.filter((s) => s && s.ip === cleanIp && Number(s.port) > 0).length;
      if (matchedCount === 0 && firewallMode === 'drop' && !deepScan) {
        canDeepScan = true;
      }
    }

    return {
      services,
      scanned,
      diagnostic: {
        targetIp: cleanIp,
        crossSubnet: Boolean(subnetInfo && subnetInfo.crossSubnet),
        sameSubnet: Boolean(subnetInfo && subnetInfo.sameSubnet),
        localIps: (subnetInfo && subnetInfo.localIps) || [],
        preferredLocalIp: (subnetInfo && subnetInfo.preferredLocalIp) || '',
        firewallMode,
        canDeepScan,
        matchedCount,
      },
    };
    };
    if (deepScan && cleanIp && !scanOptions) {
      const p = runTask().finally(() => {
        if (inFlightDeepScans.get(cleanIp) === p) inFlightDeepScans.delete(cleanIp);
      });
      inFlightDeepScans.set(cleanIp, p);
      return p;
    }
    return runTask();
  }

  async function findWirelessPortCandidatesForIp(ip, _slot = '', { hardwareId = '' } = {}) {
    const cleanIp = String(ip || '').trim();
    const targetHw = String(hardwareId || '').trim();
    const watched =
      activeMdnsWatcher && typeof activeMdnsWatcher.getKnownServices === 'function'
        ? activeMdnsWatcher.getKnownServices()
        : [];
    const liveServices = await refreshMdnsServices({
      targetIps: isLanIpv4(cleanIp) ? [cleanIp] : [],
      includeOnline: false,
    }).catch(() => lastMdnsServices);
    const mdnsServices = mergeMdnsServiceLists(liveServices, watched).filter(
      (s) => s && (!s.source || s.source === 'mdns')
    );
    if (!isLanIpv4(cleanIp) && !targetHw) {
      return { mdnsServices, mdnsMatches: [], candidates: [] };
    }
    const candidates = [];
    const seen = new Set();
    const pushCand = (cand) => {
      if (!cand || !cand.ip || !(Number(cand.port) > 0)) return;
      const serial = `${cand.ip}:${cand.port}`;
      if (seen.has(serial)) return;
      seen.add(serial);
      candidates.push({ ...cand, serial });
    };

    const mdnsHwMatches = targetHw
      ? mdnsServices.filter((s) => s && s.hardwareId && s.hardwareId === targetHw && Number(s.port) > 0)
      : [];
    for (const svc of mdnsHwMatches) {
      pushCand({ ip: svc.ip, port: Number(svc.port), source: 'mdns-hw', name: svc.name || '', hardwareId: svc.hardwareId || '' });
    }

    const mdnsIpMatches = isLanIpv4(cleanIp)
      ? mdnsServices.filter((s) => s && s.ip === cleanIp && Number(s.port) > 0)
      : [];
    for (const svc of mdnsIpMatches) {
      pushCand({ ip: svc.ip, port: Number(svc.port), source: 'mdns', name: svc.name || '', hardwareId: svc.hardwareId || '' });
    }

    if (isLanIpv4(cleanIp)) {
      const savedList = typeof savedDevices.list === 'function' ? savedDevices.list() : [];
      for (const entry of savedList) {
        if (!entry) continue;
        if (entry.lanIp !== cleanIp && entry.wlanIp !== cleanIp) continue;
        const wl = String(entry.wirelessSerial || '').trim();
        if (wl.startsWith(`${cleanIp}:`)) {
          const port = Number(wl.slice(cleanIp.length + 1));
          if (port > 0 && port <= 65535) {
            pushCand({ ip: cleanIp, port, source: 'saved' });
          }
        }
      }
      pushCand({ ip: cleanIp, port: 5555, source: 'tcpip5555' });
    }
    const mdnsMatches = mergeMdnsServiceLists(mdnsHwMatches, mdnsIpMatches);
    return { mdnsServices, mdnsMatches, candidates };
  }

  function resolveTargetHardwareIdForSlot(slot, conn) {
    if (conn && conn.hardwareId) return String(conn.hardwareId).trim();
    const binding = adbBindings.get(slot);
    if (binding && binding.hardwareId) return String(binding.hardwareId).trim();
    const dInfo = (conn && conn.deviceInfo) || {};
    const ip = resolveSlotLanIp(conn);
    const devId = String((conn && conn.connectedDeviceId) || dInfo.phoneBleId || '').trim();
    const name = String(dInfo.mobileDeviceName || '').trim().toLowerCase();
    const savedList = typeof savedDevices.list === 'function' ? savedDevices.list() : [];
    const byId = devId ? savedList.find((e) => e && e.hardwareId && e.deviceId === devId) : null;
    if (byId) return String(byId.hardwareId).trim();
    const byIp = ip ? savedList.find((e) => e && e.hardwareId && (e.lanIp === ip || e.wlanIp === ip)) : null;
    if (byIp) return String(byIp.hardwareId).trim();
    const byName = name
      ? savedList.find((e) => e && e.hardwareId && String(e.name || '').trim().toLowerCase() === name)
      : null;
    return byName ? String(byName.hardwareId).trim() : '';
  }

  function clearWirelessAdbHintsForSlot(slot) {
    const prefix = `${slot}:`;
    for (const k of Array.from(wirelessAdbHintSent.keys())) {
      if (k === slot || k.startsWith(prefix)) wirelessAdbHintSent.delete(k);
    }
  }

  function resetWirelessAdbNotFoundHintCount() {
    if ((Number(appPrefs.get().wirelessAdbNotFoundHintCount) || 0) > 0) {
      const nextPrefs = appPrefs.update({ wirelessAdbNotFoundHintCount: 0 });
      broadcastSse('app-prefs', nextPrefs);
    }
  }

  function emitWirelessAdbHintOnce(slot, conn, ip, { kind = 'not-found', discoveredSerial = '' } = {}) {
    if (!conn || conn.mode === 'adb') return;
    const hintKey = `${slot}:${kind}`;
    if (wirelessAdbHintSent.has(hintKey)) return;
    wirelessAdbHintSent.set(hintKey, Date.now());
    const dInfo = conn.deviceInfo || {};
    const deviceName = String(dInfo.mobileDeviceName || slot);
    if (kind === 'not-found') {
      const shownCount = Number(appPrefs.get().wirelessAdbNotFoundHintCount) || 0;
      if (shownCount >= MAX_WIRELESS_ADB_NOT_FOUND_HINTS) {
        pushLog({
          time: new Date().toISOString(),
          level: 'info',
          tag: 'ADB',
          slot,
          message: `${deviceName}: 未发现无线调试端口（弹窗提示已达上限 ${MAX_WIRELESS_ADB_NOT_FOUND_HINTS} 次，已静音；可在连接中心或设置中管理无线 ADB）`,
        });
        return;
      }
      const nextCount = shownCount + 1;
      const nextPrefs = appPrefs.update({ wirelessAdbNotFoundHintCount: nextCount });
      broadcastSse('app-prefs', nextPrefs);
      const sub = ip ? classifyTargetSubnet(ip) : null;
      const isCrossSubnet = Boolean(sub && sub.crossSubnet);
      const message = isCrossSubnet
        ? `设备已连接 (${ip})，但与本机 (${sub.preferredLocalIp}) 不在同一网段，mDNS 组播无法跨网段发现动态端口。可前往「连接中心」点击「发现端口 / 深度扫描」或手动输入无线调试端口。`
        : '设备已连接，但未发现无线调试端口（设备重启后 Android 会默认关闭无线调试）。下拉手机通知栏点击「无线调试」开关，电脑将在 1-3 秒内自动重连无线 ADB。';
      pushLog({
        time: new Date().toISOString(),
        level: 'info',
        tag: 'ADB',
        slot,
        message: `${deviceName}: ${message}`,
      });
      broadcastSse('wireless-adb-hint', {
        slot,
        kind,
        discoveredSerial,
        deviceName,
        ip,
        crossSubnet: isCrossSubnet,
        localIp: isCrossSubnet ? sub.preferredLocalIp : '',
        message,
        shownCount: nextCount,
        maxCount: MAX_WIRELESS_ADB_NOT_FOUND_HINTS,
      });
      return;
    }
    const message =
      `已通过 mDNS 发现无线调试端口 (${discoveredSerial || ip})，但 TLS 握手被拒（可能尚未与本机完成无线调试配对）。请前往「连接中心 → 配对」使用手机配对码配对一次，后续重启变 IP/端口即可自动重连。`;
    pushLog({
      time: new Date().toISOString(),
      level: 'info',
      tag: 'ADB',
      slot,
      message: `${deviceName}: ${message}`,
    });
    broadcastSse('wireless-adb-hint', { slot, kind, discoveredSerial, deviceName, ip, message });
  }

  async function autoConnectWirelessAdbForSlot(slot, conn, { force = false, fallback5555 = true, bypassThrottle = false } = {}) {
    if (!conn || conn.status !== 'connected' || conn.mode === 'adb') {
      return { ok: false, skipped: true, reason: 'not-eligible' };
    }
    if (!force && autoConnectSuspended) {
      return { ok: false, skipped: true, reason: 'auto-connect-suspended' };
    }
    if (!force && !appPrefs.get().autoWirelessAdb) {
      return { ok: false, skipped: true, reason: 'disabled' };
    }
    const existingBinding = adbBindings.get(slot);
    if (existingBinding && existingBinding.wirelessSerial) {
      const missingBat = !(conn.deviceInfo && typeof conn.deviceInfo.batteryLevel === 'number' && Number.isFinite(conn.deviceInfo.batteryLevel));
      if (missingBat) {
        await pollAdbBatteryLevels({ force: true, slots: [slot] }).catch(() => {});
      }
      return { ok: true, alreadyConnected: true, serial: existingBinding.wirelessSerial };
    }
    const ip = resolveSlotLanIp(conn);
    const targetHardwareId = resolveTargetHardwareIdForSlot(slot, conn);
    if (!ip && !targetHardwareId) {
      return { ok: false, skipped: true, reason: 'no-lan-ip' };
    }
    if (autoWirelessInFlight.has(slot)) {
      return autoWirelessInFlight.get(slot);
    }
    if (ip && Array.from(mdnsAutoConnectInFlight).some((ser) => ser.startsWith(`${ip}:`))) {
      return { ok: false, skipped: true, reason: 'mdns-in-flight', ip };
    }
    const attemptKey = `${slot}|${ip || targetHardwareId}`;
    const lastTryAt = autoWirelessAttempted.get(attemptKey) || 0;
    if (!force && !bypassThrottle && Date.now() - lastTryAt < 30000) {
      return { ok: false, skipped: true, reason: 'throttled', ip };
    }
    autoWirelessAttempted.set(attemptKey, Date.now());

    const task = (async () => {
      const { mdnsServices, mdnsMatches, candidates } = await findWirelessPortCandidatesForIp(ip, slot, {
        hardwareId: targetHardwareId,
      });
      const effectiveCandidates = fallback5555
        ? candidates
        : candidates.filter((c) => c.source !== 'tcpip5555');
      for (const cand of effectiveCandidates) {
        try {
          await adbManager.connectWireless(cand.ip, cand.port);
          autoWirelessAttempted.delete(attemptKey);
          clearWirelessAdbHintsForSlot(slot);
          resetWirelessAdbNotFoundHintCount();
          const effectiveHw = cand.hardwareId || targetHardwareId;
          await cleanupStaleWirelessSerials(effectiveHw, cand.serial);
          const devices = await adbManager.listDevices().catch(() => lastUsbDevices);
          applyAdbDevices(devices);
          try {
            const snap = conn.getSnapshot();
            if (snap && snap.status === 'connected') {
              const b = adbBindings.get(slot) || {
                hardwareId: effectiveHw,
                serial: cand.serial,
                transport: 'wireless',
                wirelessSerial: cand.serial,
              };
              savedDevices.recordConnected(
                { ...snap, ip: cand.ip, hardwareId: effectiveHw || snap.hardwareId },
                { adbBinding: b }
              );
              broadcastSse('saved-devices', savedDevices.list());
            }
          } catch (_) {}
          await pollAdbBatteryLevels({ force: true }).catch(() => {});
          pushLog({
            time: new Date().toISOString(),
            level: 'info',
            tag: 'ADB',
            message: `自动连接无线 ADB 成功 (${slot}): ${cand.serial} (${cand.source})`,
          });
          return {
            ok: true,
            serial: cand.serial,
            ip: cand.ip,
            port: cand.port,
            source: cand.source,
            mdnsServices,
            devices,
            connections: getConnectionsPayload(),
          };
        } catch (_) {
          // continue to next candidate
        }
      }
      if (mdnsMatches && mdnsMatches.length > 0) {
        emitWirelessAdbHintOnce(slot, conn, ip, {
          kind: 'unpaired',
          discoveredSerial: mdnsMatches[0].serial,
        });
      } else {
        emitWirelessAdbHintOnce(slot, conn, ip, { kind: 'not-found' });
      }
      return {
        ok: false,
        ip,
        mdnsServices,
        error: '未发现可用的无线调试端口（请确认设备已开启无线调试并完成过一次配对）',
      };
    })();

    autoWirelessInFlight.set(slot, task);
    try {
      return await task;
    } finally {
      if (autoWirelessInFlight.get(slot) === task) {
        autoWirelessInFlight.delete(slot);
      }
    }
  }

  async function connectSavedViaAdbSerial(serialStr, hintDevice = null, preferredType = '') {
    const queriedInfo = typeof adbManager.queryDeviceInfo === 'function'
      ? await adbManager.queryDeviceInfo(serialStr, hintDevice)
      : null;
    const existing = findConnectedSlotForIdentity({
      hardwareId: (queriedInfo && queriedInfo.hardwareId) || (hintDevice && hintDevice.hardwareId) || '',
      serial: serialStr,
      wirelessSerial: /:\d+$/.test(serialStr) ? serialStr : '',
      usbSerial: !/:\d+$/.test(serialStr) ? serialStr : '',
      ip: (queriedInfo && queriedInfo.wlanIp) || '',
    });
    if (existing) {
      activeSlot = existing.slot;
      if (queriedInfo && typeof queriedInfo.batteryLevel === 'number') {
        applyAdbBatteryToConnector(existing.connector, queriedInfo);
      }
      if (lastUsbDevices.length) applyAdbDevices(lastUsbDevices);
      broadcastConnections();
      return {
        slot: existing.slot,
        connection: existing.connector.getSnapshot(),
        alreadyConnected: true,
      };
    }
    const { slot, connector: targetConn } = resolveSlotAllocation({
      deviceType: preferredType || (queriedInfo && queriedInfo.deviceType) || (hintDevice && hintDevice.deviceType) || '',
      serial: serialStr,
      deviceId: (queriedInfo && queriedInfo.hardwareId) || (hintDevice && hintDevice.hardwareId) || serialStr,
      hardwareId: (queriedInfo && queriedInfo.hardwareId) || (hintDevice && hintDevice.hardwareId) || '',
      product: (queriedInfo && (queriedInfo.product || queriedInfo.mobileDeviceName)) || (hintDevice && hintDevice.model) || '',
    });
    activeSlot = slot;
    try {
      const snapshot = await targetConn.connect({
        mode: 'adb',
        serial: serialStr,
        deviceType: preferredType || (queriedInfo && queriedInfo.deviceType) || (hintDevice && hintDevice.deviceType) || registry.inferBaseType({ slot }),
        adbManager,
        deviceHint: hintDevice,
        preQueriedDeviceInfo: queriedInfo,
      });
      if (lastUsbDevices.length) applyAdbDevices(lastUsbDevices);
      return { slot, connection: snapshot };
    } catch (err) {
      await releaseFailedSlot(slot, targetConn);
      throw err;
    }
  }

  async function handleDiscoveredMdnsService(rawSvc) {
    if (!rawSvc || !rawSvc.ip || !(Number(rawSvc.port) > 0)) return { ok: false, skipped: true, reason: 'invalid' };
    const svc = {
      name: String(rawSvc.name || '').trim(),
      serviceType: String(rawSvc.serviceType || '_adb-tls-connect._tcp').trim(),
      ip: String(rawSvc.ip).trim(),
      port: Number(rawSvc.port),
      serial: `${String(rawSvc.ip).trim()}:${Number(rawSvc.port)}`,
      hardwareId: String(rawSvc.hardwareId || extractHardwareIdFromMdnsName(rawSvc.name) || '').trim(),
    };

    const merged = mergeMdnsServiceLists(lastMdnsServices, [svc]);
    const sig = JSON.stringify(merged.map((s) => `${s.serial}|${s.name || ''}|${s.hardwareId || ''}`));
    lastMdnsServices = merged;
    if (sig !== lastMdnsSig) {
      lastMdnsSig = sig;
      broadcastSse('adb-mdns', merged);
    }

    if (autoConnectSuspended) return { ok: false, skipped: true, reason: 'auto-connect-suspended' };
    if (!appPrefs.get().autoWirelessAdb) return { ok: false, skipped: true, reason: 'disabled' };
    if (lastUsbDevices.some((d) => d && d.serial === svc.serial && d.state === 'device')) {
      return { ok: false, skipped: true, reason: 'already-online' };
    }
    if (mdnsAutoConnectInFlight.has(svc.serial)) {
      return { ok: false, skipped: true, reason: 'in-flight' };
    }
    for (const [sKey, sConn] of registry.entries()) {
      if (sConn && sConn.status === 'connected' && autoWirelessInFlight.has(sKey)) {
        const sIp = resolveSlotLanIp(sConn);
        const sHw = resolveTargetHardwareIdForSlot(sKey, sConn);
        if ((sIp && sIp === svc.ip) || (svc.hardwareId && sHw && svc.hardwareId === sHw)) {
          return { ok: false, skipped: true, reason: 'auto-wireless-in-flight' };
        }
      }
    }
    const lastFailAt = mdnsAutoConnectCooldown.get(svc.serial) || 0;
    if (Date.now() - lastFailAt < 15000) {
      return { ok: false, skipped: true, reason: 'cooldown' };
    }

    mdnsAutoConnectInFlight.add(svc.serial);
    try {
      // Path 1: already-connected non-ADB (10380) slot missing wireless ADB or with stale wireless serial
      let matchedSlot = '';
      let matchedConn = null;
      let matchedHw = '';
      for (const [slot, conn] of registry.entries()) {
        if (!conn || conn.status !== 'connected' || conn.mode === 'adb') continue;
        const binding = adbBindings.get(slot);
        if (binding && binding.wirelessSerial === svc.serial) continue;
        const slotHw = resolveTargetHardwareIdForSlot(slot, conn);
        const slotIp = resolveSlotLanIp(conn);
        if (svc.hardwareId && slotHw && svc.hardwareId === slotHw) {
          matchedSlot = slot;
          matchedConn = conn;
          matchedHw = slotHw;
          break;
        }
        if (!matchedSlot && slotIp && slotIp === svc.ip) {
          matchedSlot = slot;
          matchedConn = conn;
          matchedHw = slotHw;
        }
      }

      if (matchedSlot && matchedConn) {
        try {
          await adbManager.connectWireless(svc.ip, svc.port);
          let qInfo = null;
          if (!svc.hardwareId && typeof adbManager.queryDeviceInfo === 'function') {
            qInfo = await adbManager.queryDeviceInfo(svc.serial, null).catch(() => null);
            if (matchedHw && qInfo && qInfo.hardwareId && qInfo.hardwareId !== matchedHw) {
              await adbManager.disconnectWireless(svc.serial).catch(() => {});
              mdnsAutoConnectCooldown.set(svc.serial, Date.now());
              return { ok: false, skipped: true, reason: 'hardware-mismatch' };
            }
          }
          const effectiveHw = svc.hardwareId || (qInfo && qInfo.hardwareId) || matchedHw;
          await cleanupStaleWirelessSerials(effectiveHw, svc.serial);
          const devices = await adbManager.listDevices().catch(() => lastUsbDevices);
          applyAdbDevices(devices);
          clearWirelessAdbHintsForSlot(matchedSlot);
          resetWirelessAdbNotFoundHintCount();
          try {
            const snap = matchedConn.getSnapshot();
            if (snap && snap.status === 'connected') {
              const b = adbBindings.get(matchedSlot) || {
                hardwareId: effectiveHw,
                serial: svc.serial,
                transport: 'wireless',
                wirelessSerial: svc.serial,
              };
              savedDevices.recordConnected(
                { ...snap, ip: svc.ip, hardwareId: effectiveHw || snap.hardwareId },
                { adbBinding: b }
              );
              broadcastSse('saved-devices', savedDevices.list());
            }
          } catch (_) {}
          pushLog({
            time: new Date().toISOString(),
            level: 'info',
            tag: 'ADB',
            slot: matchedSlot,
            message: `检测到无线调试上线 (mDNS)，已自动绑定 (${matchedSlot}): ${svc.serial}`,
          });
          return { ok: true, path: 'slot-rebind', slot: matchedSlot, serial: svc.serial };
        } catch (err) {
          mdnsAutoConnectCooldown.set(svc.serial, Date.now());
          emitWirelessAdbHintOnce(matchedSlot, matchedConn, svc.ip, {
            kind: 'unpaired',
            discoveredSerial: svc.serial,
          });
          return { ok: false, error: err && err.message ? err.message : String(err) };
        }
      }

      // Path 2: saved device offline after reboot (IP and port both may have changed)
      const savedList = typeof savedDevices.list === 'function' ? savedDevices.list() : [];
      const candidateEntry =
        (svc.hardwareId
          ? savedList.find(
            (e) =>
              e &&
              e.autoReconnect !== false &&
              !manualDisconnectedIds.has(e.id) &&
              e.hardwareId &&
              e.hardwareId === svc.hardwareId
          )
          : null) ||
        (!svc.hardwareId
          ? savedList.find(
            (e) =>
              e &&
              e.autoReconnect !== false &&
              !manualDisconnectedIds.has(e.id) &&
              ((e.wlanIp && e.wlanIp === svc.ip) || (e.lanIp && e.lanIp === svc.ip))
          )
          : null);

      if (!candidateEntry) {
        return { ok: false, skipped: true, reason: 'no-matching-device' };
      }

      const alreadyConnected = findConnectedSlotForIdentity({
        hardwareId: candidateEntry.hardwareId,
        deviceId: candidateEntry.deviceId,
        usbSerial: candidateEntry.usbSerial,
        wirelessSerial: candidateEntry.wirelessSerial,
        ip: candidateEntry.lanIp || candidateEntry.wlanIp,
      });
      if (alreadyConnected && adbBindings.get(alreadyConnected.slot)?.serial) {
        return { ok: false, skipped: true, reason: 'already-bound' };
      }

      try {
        await adbManager.connectWireless(svc.ip, svc.port);
        const qInfo =
          typeof adbManager.queryDeviceInfo === 'function'
            ? await adbManager.queryDeviceInfo(svc.serial, { model: candidateEntry.name, deviceType: candidateEntry.deviceType }).catch(() => null)
            : null;
        if (candidateEntry.hardwareId && qInfo && qInfo.hardwareId && qInfo.hardwareId !== candidateEntry.hardwareId) {
          await adbManager.disconnectWireless(svc.serial).catch(() => {});
          mdnsAutoConnectCooldown.set(svc.serial, Date.now());
          return { ok: false, skipped: true, reason: 'hardware-mismatch' };
        }
        const effectiveHw = candidateEntry.hardwareId || (qInfo && qInfo.hardwareId) || svc.hardwareId;
        await cleanupStaleWirelessSerials(effectiveHw, svc.serial, [candidateEntry.wirelessSerial]);
        const devices = await adbManager.listDevices().catch(() => lastUsbDevices);
        applyAdbDevices(devices);
        const r = await connectSavedViaAdbSerial(svc.serial, qInfo, candidateEntry.deviceType);
        resetWirelessAdbNotFoundHintCount();
        try {
          if (r && r.connection && r.connection.status === 'connected') {
            savedDevices.recordConnected(
              { ...r.connection, ip: svc.ip, hardwareId: effectiveHw || r.connection.hardwareId },
              {
                adbBinding: adbBindings.get(r.slot) || {
                  hardwareId: effectiveHw,
                  serial: svc.serial,
                  transport: 'wireless',
                  wirelessSerial: svc.serial,
                },
              }
            );
            broadcastSse('saved-devices', savedDevices.list());
          }
        } catch (_) {}
        pushLog({
          time: new Date().toISOString(),
          level: 'info',
          tag: 'ADB',
          slot: r.slot,
          message: `检测到已保存设备无线调试上线 (mDNS)，已自动重连: ${candidateEntry.name || r.slot} (${svc.serial})`,
        });
        return { ok: true, path: 'saved-reconnect', slot: r.slot, serial: svc.serial };
      } catch (err) {
        mdnsAutoConnectCooldown.set(svc.serial, Date.now());
        return { ok: false, error: err && err.message ? err.message : String(err) };
      }
    } finally {
      mdnsAutoConnectInFlight.delete(svc.serial);
    }
  }

  if (activeMdnsWatcher && typeof activeMdnsWatcher.on === 'function') {
    activeMdnsWatcher.on('service', (svc) => {
      handleDiscoveredMdnsService(svc).catch(() => {});
    });
  }

  let adbBatteryBusy = false;
  let adbBatteryPending = null;
  let adbBatteryPromise = null;
  const adbBatteryAttemptMap = new Map(); // slot -> { serial, at }

  function applyAdbBatteryToConnector(conn, st) {
    if (!conn || !st || typeof st.batteryLevel !== 'number' || !Number.isFinite(st.batteryLevel)) {
      return false;
    }
    if (!conn.deviceInfo || typeof conn.deviceInfo !== 'object') conn.deviceInfo = {};
    const nextLvl = Math.max(0, Math.min(100, Math.round(st.batteryLevel)));
    const nextChg = Boolean(st.batteryCharging);
    const nextWatts = nextChg && typeof st.batteryChargingWatts === 'number' && Number.isFinite(st.batteryChargingWatts) && st.batteryChargingWatts > 0
      ? Math.round(st.batteryChargingWatts * 10) / 10
      : null;
    const prevLvl = conn.deviceInfo.batteryLevel;
    const prevChg = Boolean(conn.deviceInfo.batteryCharging);
    const prevWatts = conn.deviceInfo.batteryChargingWatts ?? null;
    conn.deviceInfo._batterySource = 'adb';
    if (prevLvl !== nextLvl || prevChg !== nextChg || prevWatts !== nextWatts) {
      conn.deviceInfo.batteryLevel = nextLvl;
      conn.deviceInfo.batteryCharging = nextChg;
      conn.deviceInfo.batteryChargingWatts = nextWatts;
      return true;
    }
    return false;
  }

  function stylusSig(st) {
    if (!st || typeof st !== 'object') return '';
    return [
      st.name || '',
      st.address || '',
      st.connected ? '1' : '0',
      st.attached ? '1' : '0',
      st.charging ? '1' : '0',
      st.connectState == null ? '' : st.connectState,
      st.batteryLevel == null ? '' : st.batteryLevel,
      st.dailyMinBattery == null ? '' : st.dailyMinBattery,
      st.firmwareVersion || '',
      st.typeId || '',
      st.txEnabled ? '1' : '0',
    ].join('|');
  }

  function applyAdbStylusToConnector(conn, stylus) {
    if (!conn) return false;
    if (!conn.deviceInfo || typeof conn.deviceInfo !== 'object') conn.deviceInfo = {};
    const prev = conn.deviceInfo.stylus || null;
    if (!stylus || typeof stylus !== 'object') {
      if (prev && conn.deviceInfo._stylusSource === 'adb') {
        delete conn.deviceInfo.stylus;
        delete conn.deviceInfo._stylusSource;
        return true;
      }
      return false;
    }
    const changed = stylusSig(prev) !== stylusSig(stylus);
    conn.deviceInfo.stylus = stylus;
    conn.deviceInfo._stylusSource = 'adb';
    return changed;
  }

  async function _runAdbBatteryPass({ force = false, slots = null } = {}) {
    if (typeof adbManager.getBatteryStatus !== 'function') return;
    const slotFilter = Array.isArray(slots) && slots.length > 0 ? new Set(slots) : null;
    const now = Date.now();
    let changed = false;
    for (const [slot, conn] of registry.entries()) {
      if (slotFilter && !slotFilter.has(slot)) continue;
      if (!conn || conn.status !== 'connected') continue;
      const serial = resolveSlotAdbSerial(slot, conn);
      if (!serial) continue;
      const prevAttempt = adbBatteryAttemptMap.get(slot);
      if (
        !force &&
        prevAttempt &&
        prevAttempt.serial === serial &&
        now - prevAttempt.at < 15000
      ) {
        continue;
      }
      adbBatteryAttemptMap.set(slot, { serial, at: now });
      const st = await adbManager.getBatteryStatus(serial).catch(() => null);
      if (applyAdbBatteryToConnector(conn, st)) {
        changed = true;
      }
      if (typeof adbManager.getStylusStatus === 'function') {
        const stylus = await adbManager.getStylusStatus(serial).catch(() => null);
        if (applyAdbStylusToConnector(conn, stylus)) {
          changed = true;
        }
      }
    }
    if (changed) broadcastConnections();
  }

  async function pollAdbBatteryLevels({ force = false, slots = null } = {}) {
    if (adbBatteryBusy) {
      if (!adbBatteryPending) {
        adbBatteryPending = {
          force: Boolean(force),
          slots: Array.isArray(slots) && slots.length > 0 ? Array.from(new Set(slots)) : null,
        };
      } else {
        adbBatteryPending.force = Boolean(adbBatteryPending.force || force);
        if (!Array.isArray(slots) || slots.length === 0 || adbBatteryPending.slots === null) {
          adbBatteryPending.slots = null;
        } else {
          adbBatteryPending.slots = Array.from(new Set([...adbBatteryPending.slots, ...slots]));
        }
      }
      if (adbBatteryPromise) await adbBatteryPromise;
      return;
    }
    adbBatteryBusy = true;
    adbBatteryPromise = (async () => {
      try {
        await _runAdbBatteryPass({ force, slots });
        while (adbBatteryPending) {
          const next = adbBatteryPending;
          adbBatteryPending = null;
          await _runAdbBatteryPass(next);
        }
      } finally {
        adbBatteryBusy = false;
        adbBatteryPromise = null;
        adbBatteryPending = null;
      }
    })();
    await adbBatteryPromise;
  }

  function evaluateBatteryAndTray() {
    const demoMode = Boolean(appPrefs.get().demoMode);
    const devices = registry.entries().map(([slot, conn]) => {
      const info = (conn && conn.deviceInfo) || {};
      const effSlot = slot || (conn && conn.slot) || '';
      return {
        slot: effSlot,
        connected: Boolean(conn && conn.status === 'connected'),
        deviceType: info.deviceType || conn.deviceType || '',
        deviceName: info.mobileDeviceName || conn.ip || effSlot || '',
        deviceInfo: info,
      };
    });
    const earbuds = vivoTws ? vivoTws.getStatus() : null;
    const bleStylus = vivoStylus ? vivoStylus.getStatus() : null;
    const deviceAlerts = batteryTracker.evaluateDevices(devices, { demoMode });
    const bleStylusAlerts = batteryTracker.evaluateBleStylus(bleStylus, { demoMode });
    const earbudAlerts = batteryTracker.evaluateEarbuds(earbuds, { demoMode });
    const alerts = [...deviceAlerts, ...bleStylusAlerts, ...earbudAlerts];
    if (typeof onDesktopNotify === 'function') {
      for (const alert of alerts) {
        try {
          onDesktopNotify(alert);
        } catch (_) {
          // ignore notification adapter errors
        }
      }
    }
    const summary = buildTrayBatterySummary({ devices, earbuds, bleStylus, demoMode });
    const sig = JSON.stringify(summary);
    if (sig !== lastTraySummarySig) {
      lastTraySummarySig = sig;
      if (typeof onBatteryStateChange === 'function') {
        try {
          onBatteryStateChange(summary);
        } catch (_) {
          // ignore tray adapter errors
        }
      }
    }
    return { summary, alerts };
  }

  function broadcastConnections() {
    broadcastSse('connections', getConnectionsPayload());
    const active = getActiveConnector();
    if (active) broadcastSse('state', active.getSnapshot());
    evaluateBatteryAndTray();
  }

  function getActiveAuth() {
    const raw = activeAccountMgr.getRawAccount();
    if (raw && raw.openId) {
      return { openid: raw.openId, pcLoginAccount: raw.phone || '' };
    }
    return { openid: '', pcLoginAccount: '' };
  }

  function pushLog(entry) {
    logs.push(entry);
    if (logs.length > 300) logs.shift();
    broadcastSse('log', entry);
  }

  function buildDefaultLogFileName(now = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    return `vivo-connect-logs-${stamp}.log`;
  }

  let lastRemotePcStatus = null;

  function resolveSetupScriptPath() {
    const candidates = [
      process.resourcesPath ? path.join(path.dirname(process.resourcesPath), 'setup-components.ps1') : '',
      process.execPath ? path.join(path.dirname(process.execPath), 'setup-components.ps1') : '',
    ].filter(Boolean);
    for (const p of candidates) {
      try {
        if (fs.existsSync(p)) return p;
      } catch (_) {
        // ignore fs error
      }
    }
    return '';
  }

  function getComponentHealthSnapshot({ esStatus = null, remotePcStatus = null } = {}) {
    const setupScriptPath = resolveSetupScriptPath();
    const svcStatus = activeServiceManager
      ? activeServiceManager.getStatus()
      : {
        mode: esStatus && esStatus.available ? 'external' : 'none',
        running: Boolean(esStatus && esStatus.available),
        bundledAvailable: false,
        serviceBinPathMissing: false,
        lastError: esStatus && !esStatus.available ? (esStatus.error || '') : '',
      };
    return buildComponentHealthSummary({
      isNobinPackage: Boolean(setupScriptPath),
      setupScriptPath,
      serviceStatus: svcStatus,
      esStatus,
      adbPath: adbManager && adbManager.adbPath ? adbManager.adbPath : '',
      screenMirrorExePath: screenMirror && screenMirror.exePath ? screenMirror.exePath : '',
      extScreenExePath: extScreen && extScreen.exePath ? extScreen.exePath : '',
      keyMouseExePath: keyMouse && keyMouse.exePath ? keyMouse.exePath : '',
      pcModeExePath: pcMode && pcMode.exePath ? pcMode.exePath : '',
      cameraShareStatus: cameraShare ? cameraShare.getStatus() : null,
      remotePcStatus: remotePcStatus || lastRemotePcStatus,
      vdfsStatus: vdfsManager ? vdfsManager.getStatus() : null,
    });
  }

  function formatLogsExportText() {
    const now = new Date();
    const svc = activeServiceManager ? activeServiceManager.getStatus() : { mode: 'none', running: false, lastError: '' };
    const ch = getComponentHealthSnapshot();
    const connSummaries = registry.entries().map(([slotKey, c]) => {
      const slot = slotKey || (c && c.slot) || '?';
      const name = (c.deviceInfo && c.deviceInfo.mobileDeviceName) || '';
      return `${slot}: ${c.status || 'disconnected'}${c.mode ? ` (${c.mode})` : ''}${name ? ` ${name}` : ''}`;
    });
    const headerLines = [
      '=== vivo 轻连 运行诊断日志 ===',
      `应用版本: v${APP_VERSION}`,
      `导出时间: ${now.toISOString()}`,
      `系统环境: ${os.platform()} ${os.release()} (${os.arch()})`,
      `vivoesService: mode=${svc.mode || 'none'}, running=${Boolean(svc.running)}, serviceInstalled=${Boolean(svc.serviceInstalled)}, needsElevation=${Boolean(svc.needsElevation)}${svc.lastError ? `, lastError=${svc.lastError}` : ''}`,
      `componentHealth: state=${ch.state}, isNobin=${ch.isNobinPackage}, missingCore=${ch.missingCore.map((x) => x.key).join(',') || 'none'}, serviceBinPathMissing=${ch.serviceBinPathMissing}, cameraDriverPathMissing=${ch.cameraDriverPathMissing}`,
      `设备槽位: ${connSummaries.length ? connSummaries.join(' | ') : '无'}`,
      `日志条数: ${logs.length}`,
      '================================',
      '',
    ];
    const bodyLines = logs.map((e) => {
      const time = e && e.time ? e.time : '';
      const lvl = String((e && e.level) || 'info').toUpperCase();
      const tag = String((e && e.tag) || 'SYS');
      const slotPart = e && e.slot ? `(${e.slot})` : '';
      const msg = String((e && e.message) ?? '');
      return `[${time}] [${lvl}] [${tag}${slotPart}] ${msg}`;
    });
    return [...headerLines, ...bodyLines].join('\r\n') + '\r\n';
  }

  function broadcastSse(event, data) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      if (!res || res.destroyed || res.writableEnded || res.writableLength > 4 * 1024 * 1024) {
        sseClients.delete(res);
        try { if (res && !res.destroyed) res.destroy(); } catch (_) {}
        continue;
      }
      try {
        res.write(msg);
      } catch (_) {
        sseClients.delete(res);
      }
    }
  }

  const sseHeartbeatTimer = setInterval(() => {
    for (const res of sseClients) {
      if (!res || res.destroyed || res.writableEnded || res.writableLength > 4 * 1024 * 1024) {
        sseClients.delete(res);
        try { if (res && !res.destroyed) res.destroy(); } catch (_) {}
        continue;
      }
      try {
        res.write(': keepalive\n\n');
      } catch (_) {
        sseClients.delete(res);
      }
    }
  }, 30000);
  if (typeof sseHeartbeatTimer.unref === 'function') sseHeartbeatTimer.unref();

  function getCombinedMirrorStatus() {
    const w = webMirror.getStatus();
    const n = screenMirror.getStatus();
    const keys = Array.from(
      new Set([
        'phone',
        'pad',
        ...registry.keys(),
        ...Object.keys((w && w.slots) || {}),
        ...Object.keys((n && n.slots) || {}),
      ])
    );
    const mergeSlot = (s) => {
      const ws = (w && w.slots && w.slots[s]) || {};
      const ns = (n && n.slots && n.slots[s]) || {};
      return {
        running: Boolean(ws.running || ns.running),
        engine: ws.running ? 'web' : ns.running ? 'native' : 'web',
        deviceName: ws.deviceName || ns.deviceName || '',
        width: ws.width || 0,
        height: ws.height || 0,
        fps: ws.fps || 0,
        screenOff: Boolean(ws.screenOff),
        screenOffMode: ws.screenOffMode || '',
        pid: ns.pid || null,
      };
    };
    const slots = {};
    for (const k of keys) {
      slots[k] = mergeSlot(k);
    }
    return {
      running: Object.values(slots).some((x) => x.running),
      available: true,
      nativeAvailable: n.available,
      slots,
    };
  }

  function broadcastFmChanged(slot, reason, extra = {}) {
    broadcastSse('fm-changed', {
      slot: slot || activeSlot || 'phone',
      reason: String(reason || 'update'),
      time: Date.now(),
      ...extra,
    });
  }

  const resolveSlotAdbSerial = (targetSlot, targetConn) => {
    const binding = adbBindings.get(targetSlot);
    return (binding && binding.serial) || (targetConn && targetConn.serial) || '';
  };

  const aiAssistant = new AiAssistantService({
    configPath: aiConfigPath || (appPrefsPath ? path.join(path.dirname(appPrefsPath), 'ai-config.json') : ''),
    appPrefs,
    fetchImpl: aiFetchImpl || null,
    getAppStatus: () => ({
      activeSlot,
      account: activeAccountMgr ? activeAccountMgr.getPublicAccount() : { loggedIn: false },
      devices: registry.entries().map(([slotKey, c]) => {
        const d = c.deviceInfo || {};
        const slot = slotKey || c.slot || '';
        return {
          slot,
          type: c.deviceType || (String(slot).startsWith('pad') ? 'pad' : 'phone'),
          status: c.status,
          name: d.mobileDeviceName || c.ip || slot,
          batteryLevel: d.batteryLevel,
          storage: {
            available: d.availableStorage || '',
            total: d.totalStorage || '',
          },
        };
      }),
      mirror: getCombinedMirrorStatus(),
      clipboard: clipboardSync.getStatus(),
      keyMouse: keyMouse.getStatus(),
      pcMode: pcMode.getStatus(),
      cameraShare: cameraShare.getStatus(),
      drive: webdavDrive ? webdavDrive.getStatus() : {},
      earbuds: vivoTws ? vivoTws.getStatus() : {},
      receiveDir: resolvePcReceiveDir(customReceiveDir).saveDir,
    }),
    performGlobalSearch: ({ query, limit }) => performGlobalSearch({
      query,
      limit,
      notesManager,
      calendarManager,
      recorderManager,
      registry,
      fileManager,
      adbManager,
      resolveSlotAdbSerial,
    }),
    notesManager,
    calendarManager,
    recorderManager,
    albumManager,
    fileManager,
    adbManager,
    getTargetConnector,
    resolveSlotAdbSerial,
    getReceiveDir: () => resolvePcReceiveDir(customReceiveDir).saveDir,
    broadcastSse,
    upsertTransferProgress,
    broadcastFmChanged,
    vnoteHtmlToMarkdown,
    markdownToVnoteHtml,
    featureActions: {
      toggleFeature: async ({ feature, enabled, slot = 'phone' }) => {
        const effSlot = String(slot || activeSlot || 'phone').trim() || 'phone';
        if (feature === 'demo_mode') {
          const prefs = appPrefs.update({ demoMode: Boolean(enabled) });
          if (typeof onAppPrefsChanged === 'function') onAppPrefsChanged(prefs);
          broadcastSse('app-prefs', prefs);
          if (adbMusic) adbMusic.setDemoMode(Boolean(prefs.demoMode));
          return { feature, enabled: prefs.demoMode, prefs };
        }
        if (feature === 'mirror_always_on_top') {
          const prefs = appPrefs.update({ mirrorAlwaysOnTop: Boolean(enabled) });
          if (typeof onAppPrefsChanged === 'function') onAppPrefsChanged(prefs);
          broadcastSse('app-prefs', prefs);
          return { feature, enabled: prefs.mirrorAlwaysOnTop, prefs };
        }
        if (feature === 'clipboard') {
          const nextOn = Boolean(enabled);
          const status = clipboardSync.setSlotEnabled(effSlot, nextOn);
          if (!nextOn && keyMouse) {
            const kmSt = keyMouse.getStatus();
            const slotSt = kmSt && kmSt.slots && kmSt.slots[effSlot];
            if (slotSt && (slotSt.superClipboardActive || slotSt.relayConnected)) {
              keyMouse.setSuperClipboardEnabled(effSlot, false).catch(() => {});
            }
          }
          broadcastFeatures();
          return { feature, slot: effSlot, enabled: nextOn, clipboard: status };
        }
        if (feature === 'mirror') {
          if (!enabled) {
            webMirror.stop(effSlot);
            screenMirror.stop(effSlot);
            if (onCloseMirrorWindow) onCloseMirrorWindow(effSlot);
            broadcastFeatures();
            return { feature, slot: effSlot, enabled: false };
          }
          const addr = server.address();
          if (!addr || !addr.port) throw new Error('本地服务未监听，无法启动投屏');
          const r = await globalThis.fetch(`http://127.0.0.1:${addr.port}/api/mirror/start`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ slot: effSlot }),
          });
          const data = await r.json();
          if (!r.ok || data.ok === false) throw new Error(data.error || '启动投屏失败');
          return { feature, slot: effSlot, enabled: true, result: data };
        }
        if (feature === 'keymouse') {
          if (enabled) {
            await keyMouse.start(effSlot, { ipcPort: callbackServer.port || 9199 });
          } else {
            await keyMouse.stop(effSlot);
          }
          broadcastFeatures();
          return { feature, slot: effSlot, enabled: Boolean(enabled) };
        }
        if (feature === 'pcmode') {
          if (enabled) {
            const targetConn = getTargetConnector(effSlot);
            if (targetConn && targetConn.mode === 'adb') {
              throw new Error('通用 ADB 设备暂不支持手机端电脑模式（需 vivo 办公套件 10380 协议）');
            }
            const clipSt = clipboardSync.getStatus();
            const clipEnabled =
              clipSt && clipSt.slots && clipSt.slots[effSlot] ? Boolean(clipSt.slots[effSlot].enabled) : true;
            await pcMode.start(targetConn, {
              slot: effSlot,
              clipboardEnabled: clipEnabled,
              timeoutMs: 10000,
            });
          } else {
            pcMode.stop(effSlot, 'ai-assistant');
          }
          broadcastFeatures();
          return { feature, slot: effSlot, enabled: Boolean(enabled) };
        }
        if (feature === 'camera') {
          if (enabled) {
            await cameraShare.start(effSlot, { timeoutMs: 15000 });
          } else {
            cameraShare.stop('ai-assistant');
          }
          broadcastFeatures();
          return { feature, slot: effSlot, enabled: Boolean(enabled) };
        }
        if (feature === 'drive') {
          const drive = enabled
            ? await webdavDrive.mount(effSlot, {})
            : await webdavDrive.unmount(effSlot);
          broadcastSse('drive-status', drive);
          broadcastFeatures();
          return { feature, slot: effSlot, enabled: Boolean(enabled), drive };
        }
        throw new Error(`不支持的功能：${feature}`);
      },
      controlEarbuds: async ({ action, value, noiseLevel }) => {
        if (!vivoTws) throw new Error('耳机控制模块未启用');
        let tws;
        if (action === 'noise') {
          tws = noiseLevel !== undefined && noiseLevel !== null
            ? vivoTws.setNoiseLevel(Number(noiseLevel))
            : vivoTws.setNoiseMode(Number(value));
        } else if (action === 'eq') {
          tws = vivoTws.setEq(Number(value));
        } else if (action === 'spatial') {
          tws = vivoTws.setSpatial(Boolean(value));
        } else if (action === 'game') {
          tws = vivoTws.setGameMode(Boolean(value));
        } else if (action === 'wear_detection') {
          tws = vivoTws.setWearDetection(Boolean(value));
        } else if (action === 'find') {
          tws = vivoTws.setFindDevice(Boolean(value));
        } else {
          throw new Error(`不支持的耳机操作：${action}`);
        }
        return { action, tws };
      },
    },
  });

  function handleStorageOrMediaWsMessage(slot, targetConn, msg) {
    if (typeof msg !== 'string') return;
    if (msg.startsWith('UPDATE_STORAGE:')) {
      const raw = msg.slice('UPDATE_STORAGE:'.length).trim();
      let payload = null;
      if (raw) {
        try {
          payload = JSON.parse(raw);
        } catch (_) {
          payload = null;
        }
      }
      if (payload && typeof payload === 'object' && targetConn) {
        if (!targetConn.deviceInfo || typeof targetConn.deviceInfo !== 'object') {
          targetConn.deviceInfo = {};
        }
        for (const k of ['availableStorage', 'totalStorage', 'availableByte', 'totalByte']) {
          if (payload[k] !== undefined && payload[k] !== null && payload[k] !== '') {
            targetConn.deviceInfo[k] = payload[k];
          }
        }
        normalizeDeviceStorageInfo(targetConn.deviceInfo);
        broadcastConnections();
      }
      broadcastFmChanged(slot, 'storage-update');
      return;
    }
    if (msg.startsWith('PHONE_UPLOAD_POWER_STATUS:')) {
      const raw = msg.slice('PHONE_UPLOAD_POWER_STATUS:'.length).trim();
      let payload = null;
      if (raw) {
        try {
          payload = JSON.parse(raw);
        } catch (_) {
          payload = null;
        }
      }
      if (payload && typeof payload === 'object' && targetConn) {
        if (!targetConn.deviceInfo || typeof targetConn.deviceInfo !== 'object') {
          targetConn.deviceInfo = {};
        }
        if (payload.isLowBattery !== undefined && payload.isLowBattery !== null) {
          targetConn.deviceInfo.isLowBattery = Boolean(Number(payload.isLowBattery) || payload.isLowBattery === true);
        }
        const rawLevel = payload.batteryLevel ?? payload.level ?? payload.power;
        if (rawLevel !== undefined && rawLevel !== null && rawLevel !== '') {
          const n = Number(rawLevel);
          if (Number.isFinite(n) && n >= 0 && n <= 100) {
            targetConn.deviceInfo.batteryLevel = Math.round(n);
          }
        }
        broadcastConnections();
      }
      return;
    }
    if (msg.startsWith('NOTIFY_SCREEN_SHOT_SYNC:')) {
      broadcastFmChanged(slot, 'media-capture');
    }
  }

  function getCombinedExtScreenStatus() {
    const n = extScreen.getStatus();
    const w = webExtScreen.getStatus();
    const keys = Array.from(
      new Set([
        'phone',
        'pad',
        ...registry.keys(),
        ...Object.keys((n && n.slots) || {}),
        ...Object.keys((w && w.slots) || {}),
      ])
    );
    const slots = {};
    for (const k of keys) {
      const ns = (n && n.slots && n.slots[k]) || {};
      const ws = (w && w.slots && w.slots[k]) || {};
      const running = Boolean(ns.running || ws.running);
      slots[k] = ws.running
        ? { ...ws, nativeRunning: Boolean(ns.running) }
        : { ...ns, mode: ns.running ? 'native' : 'none', running };
    }
    return {
      running: Object.values(slots).some((x) => x.running),
      available: Boolean(n.available || w.available),
      nativeAvailable: Boolean(n.available),
      webAvailable: Boolean(w.available),
      slots,
    };
  }

  function broadcastFeatures() {
    broadcastSse('features', {
      screenMirror: getCombinedMirrorStatus(),
      extScreen: getCombinedExtScreenStatus(),
      clipboard: clipboardSync.getStatus(),
      keyMouse: keyMouse.getStatus(),
      cameraShare: cameraShare.getStatus(),
      pcMode: pcMode.getStatus(),
      tws: vivoTws.getStatus(),
      stylus: vivoStylus.getStatus(),
      vdfs: vdfsManager.getStatus(),
      drive: webdavDrive.getStatus(),
      cloud: cloudManager.getStatus(),
    });
  }

  function handleConnectCenterMsg(slot, targetConn, msg) {
    if (typeof msg !== 'string' || !msg.startsWith('connectCenterMsg:')) return;
    let payload;
    try {
      payload = JSON.parse(msg.slice('connectCenterMsg:'.length).trim());
    } catch (_) {
      return;
    }
    const { name, msgId } = payload || {};
    if (!name || !msgId) return;

    const reply = (code, reason = '') => {
      if (targetConn.status === 'connected') {
        try {
          targetConn.sendWsMessage(`connectCenterResult:${JSON.stringify({ name, msgId, data: { code, reason } })}`);
        } catch (_) {
          // ignore send errors
        }
      }
    };

    if (name === 'openVivoScreen') {
      webMirror
        .start(targetConn, {
          slot,
          onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'MIRROR', message }),
          onStateChange: broadcastFeatures,
        })
        .then(() => {
          if (onOpenMirrorWindow) {
            const dInfo = targetConn.deviceInfo || {};
            onOpenMirrorWindow({
              slot,
              deviceType: dInfo.deviceType || targetConn.deviceType || '',
              url: `/mirror.html?slot=${encodeURIComponent(slot)}`,
              title: `${dInfo.mobileDeviceName || (String(slot).startsWith('pad') ? '平板' : '手机')} · 投屏`,
            });
          }
          broadcastFeatures();
          reply(0, '');
        })
        .catch((err) => {
          pushLog({ time: new Date().toISOString(), level: 'error', tag: 'MIRROR', message: `控制中心拉起投屏失败: ${err.message}` });
          reply(1, err.message);
        });
    } else if (name === 'closeVivoScreen') {
      webMirror.stop(slot);
      screenMirror.stop(slot);
      if (onCloseMirrorWindow) onCloseMirrorWindow(slot);
      broadcastFeatures();
      reply(0, '');
    } else if (name === 'openExtScreen') {
      extScreen
        .start(targetConn, {
          slot,
          direction: 90,
          isClone: false,
          ipcPort: callbackServer.port || 9199,
          vivoesBridge,
          onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'EXTSCR', message }),
          onStateChange: broadcastFeatures,
        })
        .then(() => {
          broadcastFeatures();
          reply(0, '');
        })
        .catch((err) => {
          pushLog({ time: new Date().toISOString(), level: 'error', tag: 'EXTSCR', message: `控制中心拉起扩展屏失败: ${err.message}` });
          reply(1, err.message);
        });
    } else if (name === 'closeExtScreen') {
      extScreen.stop(slot);
      broadcastFeatures();
      reply(0, '');
    }
  }

  callbackServer.on('log', (entry) => pushLog(entry));
  callbackServer.on('incoming-connect', (reqInfo) => {
    const { slot, connector: targetConn } = resolveSlotAllocation({
      deviceType: reqInfo.deviceType,
      deviceId: reqInfo.bleId,
      ip: reqInfo.ip,
      port: reqInfo.port || 10380,
    });
    pushLog({
      time: new Date().toISOString(),
      level: 'info',
      tag: '9199',
      message: `设备主动连接 (${reqInfo.source}/${slot}): ${reqInfo.deviceName || 'vivo'} -> ${reqInfo.ip}:${reqInfo.port}`,
    });
    targetConn
      .connect({
        mode: 'passive',
        ip: reqInfo.ip,
        port: reqInfo.port || 10380,
        token: reqInfo.token || '',
        deviceId: reqInfo.bleId || '',
        deviceType: reqInfo.deviceType || registry.inferBaseType({ slot }),
        preferredScheme: 'auto',
      })
      .catch(async (err) => {
        pushLog({
          time: new Date().toISOString(),
          level: 'error',
          tag: 'PASSIVE',
          message: `被动建链失败: ${err.message}`,
        });
        await releaseFailedSlot(slot, targetConn);
      });
  });
  callbackServer.on('connect-device-request', async ({ deviceId, eventId, requestSource, respond }) => {
    const existingConnected = registry.values().find(
      (c) => c.status === 'connected' && c.connectedDeviceId === deviceId && c.ws && c.ws.readyState === 1
    );
    if (existingConnected) {
      pushLog({
        time: new Date().toISOString(),
        level: 'info',
        tag: '9199',
        message: `设备 (${deviceId}) 已处于连接状态，直接回报成功`,
      });
      await vivoesBridge.reportConnectCenterEvent(eventId, 0, '');
      respond({ code: 0, reason: '' });
      return;
    }

    let dev = lastEsDevices.find((d) => d.deviceId === deviceId);
    const { slot, connector: targetConn } = resolveSlotAllocation({
      deviceType: dev && dev.deviceType,
      deviceId,
    });

    if (targetConn.status === 'connecting') {
      pushLog({
        time: new Date().toISOString(),
        level: 'warn',
        tag: '9199',
        message: `忽略重复 /connectDevice (${deviceId}, eventId=${eventId})：${slot} 通道正在建链中`,
      });
      respond({ code: 1001, reason: 'already connecting' });
      return;
    }

    let finalSlot = slot;
    let finalConn = targetConn;

    try {
      if (!dev) {
        try {
          const scanned = await vivoesBridge.scanPreconnect((level, message) => {
            pushLog({ time: new Date().toISOString(), level, tag: 'ES-PRE', message });
          });
          if (scanned.length > 0) {
            lastEsDevices = scanned;
            broadcastSse('es-devices', lastEsDevices);
            dev = scanned.find((d) => d.deviceId === deviceId);
          }
        } catch (scanErr) {
          pushLog({
            time: new Date().toISOString(),
            level: 'warn',
            tag: 'ES-PRE',
            message: `补充扫描预连接设备失败: ${scanErr.message}`,
          });
        }
      }

      const finalAlloc = resolveSlotAllocation({
        deviceType: dev && dev.deviceType,
        deviceId,
      });
      finalSlot = finalAlloc.slot;
      finalConn = finalAlloc.connector;
      if (slot !== finalSlot) registry.removeExtraSlot(slot);
      const auth = getActiveAuth();
      await finalConn.connect({
        mode: 'es-preconnect',
        deviceId,
        deviceType: (dev && dev.deviceType) || registry.inferBaseType({ slot: finalSlot }),
        connectType: (dev && dev.connectType) || '',
        isConnected: dev ? dev.isConnected : true,
        openid: auth.openid || (dev && dev.raw && dev.raw.openId) || '',
        pcLoginAccount: auth.pcLoginAccount || (dev && dev.account) || '',
        eventId,
        vivoesBridge,
        preferredScheme: 'auto',
      });
      respond({ code: 0, reason: '' });
    } catch (err) {
      pushLog({
        time: new Date().toISOString(),
        level: 'error',
        tag: '9199',
        message: `/connectDevice 建链失败 (${deviceId}): ${err.message}`,
      });
      await releaseFailedSlot(finalSlot, finalConn);
      await vivoesBridge.reportConnectCenterEvent(eventId, 1000, err.message);
      respond({ code: 1000, reason: err.message });
    }
  });
  callbackServer.on('invoke-share-camera', async ({ body, respond }) => {
    try {
      const data = await cameraShare.handleInvokeShareCamera(body);
      respond(data);
    } catch (err) {
      respond({ isPhoneConnected: 0, msg: err && err.message ? err.message : String(err) });
    }
  });
  callbackServer.on('update-share-camera-users', ({ body, rawBody }) => {
    cameraShare.handleUpdateShareCameraUsers(rawBody || body);
  });
  callbackServer.on('pushed-devices', ({ route, payload }) => {
    const items = Array.isArray(payload) ? payload : Array.isArray(payload && payload.data) ? payload.data : [];
    if (!items.length) return;
    const source = route === '/RH2RF_PUSH_GATT_CLIENT_LIST'
      ? 'es-preconnect'
      : /ble/i.test(route)
        ? 'es-ble'
        : 'es-ssdp';
    let changed = false;
    for (const raw of items) {
      const id = String((raw && (raw.deviceId || raw.id)) || '');
      if (!id) continue;
      const typeVal = String((raw && raw.deviceType) || '').toLowerCase();
      const dev = {
        deviceId: id,
        deviceName: String((raw && (raw.deviceName || raw.name)) || 'vivo 设备'),
        account: String((raw && raw.account) || ''),
        deviceType: raw.deviceType === 2 || typeVal === 'pad' || typeVal === 'tablet' ? 'pad' : 'phone',
        connectType: String((raw && raw.connectType) || ''),
        isConnected: Boolean(raw && raw.isConnected),
        source,
        raw,
      };
      const idx = lastEsDevices.findIndex((d) => d.deviceId === id);
      if (idx >= 0) lastEsDevices[idx] = dev;
      else lastEsDevices.push(dev);
      const cid = String((raw && raw.cloudDeviceId) || '').trim();
      if (cid) {
        cloudManager.rememberDevice({
          cloudDeviceId: cid,
          mobileDeviceId: id,
          deviceName: dev.deviceName,
          deviceType: dev.deviceType,
        });
      }
      changed = true;
    }
    if (changed) {
      broadcastSse('es-devices', lastEsDevices);
    }
  });
  ssdpScanner.on('device', (device) => {
    const idx = lastLanDevices.findIndex((d) => d.ip === device.ip && d.deviceId === device.deviceId);
    if (idx >= 0) lastLanDevices[idx] = device;
    else lastLanDevices.push(device);
    broadcastSse('lan-device', device);
  });

  async function tryCloudFallbackForQrScan(evt, slot) {
    const rawAcct = activeAccountMgr && typeof activeAccountMgr.getRawAccount === 'function'
      ? activeAccountMgr.getRawAccount()
      : null;
    if (!rawAcct || !rawAcct.openId || !rawAcct.token || !cloudManager) {
      return { ok: false, reason: 'not-logged-in' };
    }
    pushLog({
      time: new Date().toISOString(),
      level: 'info',
      tag: 'QR',
      message: '局域网 10380 直连不可达，正在尝试云端跨网远程互联 (x-trans)...',
    });
    try {
      if (!cloudManager.wsConnected) {
        await cloudManager.connectWs();
      }
      const remoteIds = await cloudManager.queryConnectedDevices({ timeoutMs: 5000 }).catch(() => cloudManager.remoteDeviceIds || []);
      const onlineSet = new Set(Array.isArray(remoteIds) ? remoteIds.filter(Boolean) : []);
      const targetName = String(evt.deviceName || '').trim().toLowerCase();
      const targetType = String(evt.deviceType || 'phone').toLowerCase() === 'pad' ? 'pad' : 'phone';
      const targetBle = String(evt.bleId || '').trim().toLowerCase();
      let matchedId = '';

      if (cloudManager.knownDevices && typeof cloudManager.knownDevices.values === 'function') {
        const known = Array.from(cloudManager.knownDevices.values());
        const findMatch = (list) => {
          if (targetBle) {
            const byBle = list.find((d) => String(d.mobileDeviceId || '').trim().toLowerCase() === targetBle);
            if (byBle) return byBle.cloudDeviceId;
          }
          if (targetName) {
            const byName = list.find((d) => String(d.deviceName || '').trim().toLowerCase() === targetName);
            if (byName) return byName.cloudDeviceId;
          }
          return '';
        };
        const onlineKnown = known.filter((d) => onlineSet.size === 0 || onlineSet.has(d.cloudDeviceId));
        matchedId = findMatch(onlineKnown) || findMatch(known);
        if (!matchedId && onlineKnown.length === 1) {
          matchedId = onlineKnown[0].cloudDeviceId;
        }
        if (!matchedId) {
          const byType = onlineKnown.filter((d) => (String(d.deviceType || '').toLowerCase() === 'pad' ? 'pad' : 'phone') === targetType);
          if (byType.length === 1) matchedId = byType[0].cloudDeviceId;
        }
      }
      if (!matchedId && onlineSet.size === 1) {
        matchedId = Array.from(onlineSet)[0];
      }
      if (!matchedId) {
        return { ok: false, reason: 'no-online-cloud-device' };
      }
      const peer = await cloudManager.connectDevice(matchedId, {
        deviceName: evt.deviceName || '',
        deviceType: targetType,
        timeout: 12,
      });
      qrStatus = {
        status: 'cloud-connected',
        deviceName: (peer && peer.deviceName) || evt.deviceName,
        cloudDeviceId: matchedId,
        slot,
      };
      broadcastSse('qr-status', qrStatus);
      pushLog({
        time: new Date().toISOString(),
        level: 'info',
        tag: 'QR',
        message: `已自动切换为云端跨网远程互联: ${(peer && peer.deviceName) || evt.deviceName} (${matchedId})`,
      });
      return { ok: true, peer, cloudDeviceId: matchedId };
    } catch (err) {
      pushLog({
        time: new Date().toISOString(),
        level: 'warn',
        tag: 'QR',
        message: `云端跨网回退连接失败: ${err.message}`,
      });
      return { ok: false, reason: err.message };
    }
  }

  activeQrConnect.on('scanned', async (evt) => {
    const { slot, connector: targetConn } = resolveSlotAllocation({
      deviceType: evt.deviceType,
      deviceId: evt.bleId,
      ip: evt.ip,
    });
    activeSlot = slot;
    qrStatus = { status: 'scanned', deviceName: evt.deviceName, ip: evt.ip };
    broadcastSse('qr-status', qrStatus);
    const candidateIps = Array.from(
      new Set((Array.isArray(evt.ips) && evt.ips.length ? evt.ips : [evt.ip]).map((s) => String(s || '').trim()).filter(Boolean))
    );
    pushLog({
      time: new Date().toISOString(),
      level: 'info',
      tag: 'QR',
      message: `设备已扫码 (${slot}): ${evt.deviceName} (${candidateIps.join(', ')})，正在建立 10380 连接...`,
    });
    // Abort any overlapping in-flight handshake so repeated QR scans never interleave retries
    if (targetConn && targetConn.status === 'connecting') {
      await targetConn.disconnect(false).catch(() => {});
    }
    const auth = getActiveAuth();
    let lastErr = null;
    for (let i = 0; i < candidateIps.length; i += 1) {
      const candIp = candidateIps[i];
      try {
        await targetConn.connect({
          mode: 'passive',
          ip: candIp,
          port: 10380,
          token: evt.token || '',
          deviceId: evt.bleId || '',
          deviceType: evt.deviceType || registry.inferBaseType({ slot }),
          openid: auth.openid || evt.openId || '',
          pcLoginAccount: auth.pcLoginAccount || evt.userName || '',
          vivoesBridge,
          preferredScheme: 'auto',
          ...(i > 0 ? { maxAttempts: 1 } : {}),
        });
        return;
      } catch (err) {
        lastErr = err;
      }
    }

    const cloudRes = await tryCloudFallbackForQrScan(evt, slot);
    if (cloudRes && cloudRes.ok) {
      await releaseFailedSlot(slot, targetConn);
      return;
    }

    const localIps = getLocalIpv4s();
    const hintSuffix = cloudRes && cloudRes.reason === 'not-logged-in'
      ? '（跨网或不同 Wi-Fi 请先登录 vivo 账号后使用「连接中心 → 云端跨网远程互联」）'
      : '（若手机处于蜂窝网络或不同 Wi-Fi，请确认两端同属同一局域网，或前往「连接中心 → 云端跨网远程互联」）';
    const finalMsg = `${(lastErr && lastErr.message) || `无法连接 ${evt.ip}:10380`} ${hintSuffix}`;
    qrStatus = { status: 'failed', message: finalMsg, deviceName: evt.deviceName, ip: evt.ip, localIps };
    broadcastSse('qr-status', qrStatus);
    pushLog({
      time: new Date().toISOString(),
      level: 'error',
      tag: 'QR',
      message: `扫码建链失败: ${finalMsg}`,
    });
    await releaseFailedSlot(slot, targetConn);
  });

  activeQrConnect.on('expired', (evt) => {
    qrStatus = { status: 'expired', message: (evt && evt.message) || '二维码已过期' };
    broadcastSse('qr-status', qrStatus);
  });

  const resetDemoConnector = (slotKey, c) => {
    if (!c) return false;
    const isDemo = c.mode === 'demo' || Boolean(c.deviceInfo && c.deviceInfo.isDemoDevice);
    if (!isDemo) return false;
    c.status = 'idle';
    c.mode = '';
    c.scheme = '';
    c.wsScheme = '';
    c.isAdbOnly = false;
    c.ip = '';
    c.port = 0;
    c.serial = '';
    c.hardwareId = '';
    c.connectedDeviceId = '';
    c.connectedAt = 0;
    c.deviceInfo = null;
    c.deviceType = registry.inferBaseType({ slot: slotKey });
    registry.removeExtraSlot(slotKey);
    return true;
  };

  async function runConnectionDiagnostics({ targetIp = '', slot = '' } = {}) {
    const checkedAt = new Date().toISOString();
    const checks = [];
    let canRestartVivoes = false;
    let canAdbWakeDirect = false;

    // 1. Network & Proxy TUN check
    const lanDetails = getMdnsIpv4InterfaceDetails();
    const tunIps = [];
    try {
      const ifaces = os.networkInterfaces();
      for (const list of Object.values(ifaces || {})) {
        for (const a of list || []) {
          if (!a || a.family !== 'IPv4' || a.internal || !a.address) continue;
          const addr = String(a.address).trim();
          if (addr.startsWith('198.18.') || addr.startsWith('198.19.')) {
            if (!tunIps.includes(addr)) tunIps.push(addr);
          }
        }
      }
    } catch (_) {}
    if (!lanDetails.length) {
      checks.push({
        id: 'network',
        label: '本机网络与代理 TUN',
        level: 'error',
        summary: '未检测到可用的物理局域网 IPv4 网卡',
        detail: '请检查网线或 Wi-Fi 是否已正常连接。',
      });
    } else if (tunIps.length > 0) {
      checks.push({
        id: 'network',
        label: '本机网络与代理 TUN',
        level: 'warn',
        summary: `检测到代理 TUN 网卡 (${tunIps.join(', ')})`,
        detail: `本机物理网卡：${lanDetails.map((d) => d.address).join(', ')}。若局域网唤醒/SSDP 异常，请在代理客户端将 192.168.0.0/16 设为绕过 TUN。`,
      });
    } else {
      checks.push({
        id: 'network',
        label: '本机网络与代理 TUN',
        level: 'ok',
        summary: `物理局域网正常 (${lanDetails.map((d) => d.address).join(', ')})`,
        detail: '未检测到冲突的代理 TUN 虚拟网卡。',
      });
    }

    // 2. vivoesService status & auth check
    let esInfo = null;
    try {
      esInfo = await vivoesBridge.queryAdapter();
    } catch (err) {
      esInfo = { available: false, serviceReachable: false, error: err && err.message ? err.message : String(err) };
    }
    if (esInfo && esInfo.available) {
      const noFallback = !esInfo.wlanEnable && !esInfo.bleEnable;
      checks.push({
        id: 'vivoes',
        label: 'vivoesService 服务与鉴权',
        level: noFallback ? 'warn' : 'ok',
        summary: noFallback ? '服务在线，但电脑未启用 WLAN/蓝牙兜底' : '服务在线且鉴权正常',
        detail: noFallback
          ? '若 10191 局域网预连接不通，电脑无法自动回退蓝牙 + Wi-Fi Direct P2P 唤醒。'
          : `WLAN=${esInfo.wlanEnable ? '开' : '关'} · 蓝牙=${esInfo.bleEnable ? '开' : '关'} · 有线=${esInfo.wiredNetEnable ? '开' : '关'}`,
      });
    } else if (esInfo && esInfo.serviceReachable) {
      canRestartVivoes = true;
      checks.push({
        id: 'vivoes',
        label: 'vivoesService 服务与鉴权',
        level: 'error',
        summary: `鉴权未通过 (${esInfo.authError || '401 invalid-hmac'})`,
        detail: 'vivoesService 缓存了旧密钥，导致 preconnect_connect / accountChange 被拒绝。点击下方「重启/同步依赖服务」即可恢复。',
      });
    } else {
      canRestartVivoes = true;
      checks.push({
        id: 'vivoes',
        label: 'vivoesService 服务与鉴权',
        level: 'error',
        summary: 'vivoesService 未运行或不可达',
        detail: (esInfo && esInfo.error) || '近场 SSDP/BLE/10191 唤醒依赖该服务。',
      });
    }

    // 3. ADB assist & real device IP check
    let onlineAdb = [];
    try {
      const rawAdb = typeof adbManager.listDevices === 'function'
        ? await adbManager.listDevices({ quick: true })
        : lastUsbDevices;
      onlineAdb = (Array.isArray(rawAdb) ? rawAdb : []).filter((d) => d && d.state === 'device');
    } catch (_) {
      onlineAdb = (Array.isArray(lastUsbDevices) ? lastUsbDevices : []).filter((d) => d && d.state === 'device');
    }

    const cleanInputIp = String(targetIp || '').trim();
    const cleanSlot = String(slot || '').trim();
    let bestAdb = null;
    if (onlineAdb.length > 0) {
      if (cleanSlot) {
        const boundSer = resolveSlotAdbSerial(cleanSlot, registry.has(cleanSlot) ? registry.get(cleanSlot) : null);
        if (boundSer) bestAdb = onlineAdb.find((d) => d.serial === boundSer) || null;
      }
      if (!bestAdb && cleanInputIp) {
        bestAdb = onlineAdb.find((d) => String(d.serial || '').startsWith(`${cleanInputIp}:`)) || null;
      }
      if (!bestAdb) {
        bestAdb = onlineAdb.find((d) => d.isVivoBrand !== false && d.pcsuiteInstalled !== false) || onlineAdb[0];
      }
    }

    let adbAssist = {
      available: Boolean(bestAdb),
      serial: bestAdb ? bestAdb.serial : '',
      transport: bestAdb ? bestAdb.transport : '',
      model: bestAdb ? (bestAdb.model || bestAdb.serial) : '',
      realWlanIp: '',
      ipMismatch: false,
      pcsuiteInstalled: bestAdb ? bestAdb.pcsuiteInstalled : null,
    };

    if (bestAdb) {
      if (typeof adbManager.getWlanIp === 'function') {
        adbAssist.realWlanIp = await adbManager.getWlanIp(bestAdb.serial).catch(() => '');
      } else if (bestAdb.transport === 'wireless') {
        adbAssist.realWlanIp = String(bestAdb.serial).split(':')[0] || '';
      }
      adbAssist.ipMismatch = Boolean(
        cleanInputIp && adbAssist.realWlanIp && cleanInputIp !== adbAssist.realWlanIp
      );
      canAdbWakeDirect = bestAdb.pcsuiteInstalled !== false;
      checks.push({
        id: 'adbAssist',
        label: 'ADB 辅助直连与真实 IP',
        level: adbAssist.ipMismatch ? 'warn' : 'ok',
        summary: adbAssist.ipMismatch
          ? `检测到 IP 不一致：输入/缓存 ${cleanInputIp} ≠ 设备实际 ${adbAssist.realWlanIp}`
          : `ADB 在线 (${bestAdb.serial}${bestAdb.transport === 'usb' ? ' · USB' : ' · 无线'})`,
        detail: adbAssist.ipMismatch
          ? '云端 /device/list 可能仍缓存了旧 IP，导致 vivoesService 报 -10002。可直接使用「通过 ADB 唤醒并直连 10380」绕过。'
          : canAdbWakeDirect
            ? '可直接通过 ADB 唤醒手机 AdbPortalService 并转发 10380 建链，绕过云端旧 IP、AP 隔离和代理 TUN。'
            : '该 ADB 设备未检测到 vivo 办公套件组件 (com.vivo.pcsuite)，仅可使用通用 ADB 功能。',
      });
    } else {
      checks.push({
        id: 'adbAssist',
        label: 'ADB 辅助直连与真实 IP',
        level: 'info',
        summary: '当前无在线 ADB 设备',
        detail: '连接 USB 或开启无线 ADB 后，可在同 Wi-Fi 异常时通过 ADB 直接唤醒并直连 10380。',
      });
    }

    // 4. Target device 10191 / 10380 direct physical-NIC reachability
    let effectiveIp = cleanInputIp;
    if (!effectiveIp && cleanSlot && registry.has(cleanSlot)) {
      effectiveIp = resolveSlotLanIp(registry.get(cleanSlot));
    }
    if (!effectiveIp && adbAssist.realWlanIp && isLanIpv4(adbAssist.realWlanIp)) {
      effectiveIp = adbAssist.realWlanIp;
    }
    if (!effectiveIp) {
      const savedList = typeof savedDevices.list === 'function' ? savedDevices.list() : [];
      const firstSaved = savedList.find((e) => e && (isLanIpv4(e.lanIp) || isLanIpv4(e.wlanIp)));
      if (firstSaved) effectiveIp = isLanIpv4(firstSaved.lanIp) ? firstSaved.lanIp : firstSaved.wlanIp;
    }

    if (effectiveIp && isLanIpv4(effectiveIp)) {
      const sub = classifyTargetSubnet(effectiveIp);
      const localAddress = sub.preferredLocalIp || '';
      const [p10191, p10380] = await Promise.all([
        probeTcpPort(effectiveIp, 10191, { localAddress, timeoutMs: 800 }),
        probeTcpPort(effectiveIp, 10380, { localAddress, timeoutMs: 800 }),
      ]);
      const portNotes = [
        `10191=${p10191.open ? '通' : p10191.state === 'refused' ? '拒绝' : '超时'}`,
        `10380=${p10380.open ? '通' : p10380.state === 'refused' ? '休眠' : '超时'}`,
      ].join(' · ');
      if (p10380.open) {
        checks.push({
          id: 'target',
          label: '目标设备端口连通性',
          level: 'ok',
          summary: `${effectiveIp} 的 10380 服务已就绪 (${portNotes})`,
          detail: sub.crossSubnet
            ? `跨网段 (${localAddress} ↔ ${effectiveIp})，但 L3 TCP 可直连。`
            : `同网段直连正常 (${localAddress || '默认网卡'})。`,
        });
      } else if (p10191.open) {
        checks.push({
          id: 'target',
          label: '目标设备端口连通性',
          level: 'ok',
          summary: `${effectiveIp} 预连接唤醒通道正常 (${portNotes})`,
          detail: '10380 当前处于正常休眠状态，发起连接时将通过 10191 自动唤醒。',
        });
      } else {
        checks.push({
          id: 'target',
          label: '目标设备端口连通性',
          level: 'warn',
          summary: `${effectiveIp} 的 10191/10380 均不可达 (${portNotes})`,
          detail: sub.crossSubnet
            ? `本机 (${localAddress}) 与设备 (${effectiveIp}) 不在同一网段，路由器可能拦截了 10191 端口；可点击「通过 ADB 唤醒并直连 10380」绕过。`
            : '可能存在路由器 AP/有线无线隔离、手机切了 Wi-Fi 但 IP 缓存未刷新，或防火墙拦截。',
        });
      }
    } else {
      checks.push({
        id: 'target',
        label: '目标设备端口连通性',
        level: 'info',
        summary: '未指定目标局域网 IP',
        detail: '在下方「无线 ADB」或输入设备 IP 后可检测 10191/10380 连通性。',
      });
    }

    const summaryLevel = checks.some((c) => c.level === 'error')
      ? 'error'
      : checks.some((c) => c.level === 'warn')
        ? 'warn'
        : 'ok';

    return {
      ok: true,
      checkedAt,
      summaryLevel,
      targetIp: effectiveIp,
      checks,
      adbAssist,
      actions: {
        canRestartVivoes,
        canAdbWakeDirect,
      },
    };
  }

  const routeCtx = {
    APP_VERSION,
    AUTHOR_URL,
    CLOUD_MODULES,
    CLOUD_SERVICE_PAGES,
    DANGEROUS_OPEN_EXT_RE,
    EXT_CAPTURE_HTML_PATH,
    EXT_CLIENT_HTML_PATH,
    REPO_URL,
    THUMB_CACHE_MAX,
    VivoEsServiceManager,
    WALLPAPER_MIME_EXT,
    activeAccountMgr,
    activeMdnsWatcher,
    activeQrConnect,
    adbBindings,
    adbManager,
    adbMusic,
    adbMusicVisualizer,
    adbPrefs,
    aiAssistant,
    albumManager,
    appPrefs,
    applyAdbBatteryToConnector,
    applyAdbDevices,
    autoConnectWirelessAdbForSlot,
    autoWirelessAttempted,
    broadcastConnections,
    broadcastFeatures,
    broadcastFmChanged,
    broadcastSse,
    buildContentDisposition,
    buildDefaultLogFileName,
    buildNoteDocxBuffer,
    buildNoteMarkdownZipBuffer,
    calendarManager,
    callbackServer,
    cameraShare,
    cameraShareOptions,
    cacheManager,
    canToggleGpuAcceleration,
    checkForUpdates,
    clipboardAdapter,
    clipboardSync,
    cloudManager,
    cloudOptions,
    collectNoteExportAssets,
    connectSavedViaAdbSerial,
    connectors,
    createThumbnailBuffer,
    crypto,
    dataDirManager,
    decodeDataUrlBuffer,
    detectFontFormat,
    enableAutoSuperClipboard,
    dragOutRoot,
    dragPrepareInFlight,
    evaluateBatteryAndTray,
    evaluateCalendarReminders,
    extScreen,
    extTouchInput,
    fileManager,
    classifyTargetSubnet,
    discoverWirelessAdbWithDiagnostics,
    findConnectedSlotForIdentity,
    findWirelessPortCandidatesForIp,
    fontDir,
    formatLogsExportText,
    formatTimeInTimeZone,
    fs,
    getActiveAuth,
    getActiveConnector,
    getCombinedExtScreenStatus,
    getCombinedMirrorStatus,
    getComponentHealthSnapshot,
    getConnectionsPayload,
    getDataDirStatus,
    getLocalIpv4s,
    getSystemAccentColor,
    getTargetConnector,
    gpuDisabledAtLaunch,
    guessInlineMimeType,
    isLanIpv4,
    isUncPath,
    isVivoSavedEntry,
    keyMouse,
    keyMouseOptions,
    logs,
    manualDisconnectedIds,
    markdownToVnoteHtml,
    mergeMdnsServiceLists,
    normalizeFileItems,
    normalizeListPath,
    notesManager,
    onAccountLogout,
    onAppPrefsChanged,
    onApplyAutoLaunch,
    onCloseMirrorWindow,
    onDesktopNotify,
    onFactoryReset,
    onFocusMainWindow,
    onOpenAiWindow,
    onOpenCameraPreviewWindow,
    onOpenLoginWindow,
    onOpenMirrorWindow,
    onOpenNoteWindow,
    onRestartApp,
    onRestartDependencies,
    onSaveFileDialog,
    onShowItemInFolder,
    openCacheDir,
    path,
    pcMode,
    pcModeOptions,
    pendingIncomingTransfers,
    performGlobalSearch,
    pollAdbBatteryLevels,
    pruneOldDragStaging,
    pushLog,
    readBinaryBody,
    readJsonBody,
    readWindowsRegistryAccentColor,
    recorderManager,
    refreshAdbDevices,
    refreshMdnsServices,
    registry,
    relayConfigPath,
    releaseFailedSlot,
    remotePcDetector,
    remotePcService,
    resetDemoConnector,
    resolveEffectiveTimeZone,
    resolvePcReceiveDir,
    resolveSetupScriptPath,
    resolveSlotAdbSerial,
    resolveSlotAllocation,
    resolveSlotLanIp,
    reverseAudio,
    runConnectionDiagnostics,
    runWithThumbSlot,
    sanitizeExportFileName,
    savedDevices,
    screenMirror,
    sendHtmlWithSession,
    sendJson,
    spawn,
    ssdpScanner,
    sseClients,
    streamReqToTempFile,
    taskRelay,
    thumbCache,
    thumbInFlight,
    transferTasks,
    updateApiBaseUrl,
    upsertTransferProgress,
    vdfsManager,
    vivoStylus,
    vivoTws,
    vivoesAuthServer,
    vivoesBridge,
    vnoteHtmlToMarkdown,
    vnoteHtmlToPlainText,
    wallpaperDir,
    webExtScreen,
    webMirror,
    webdavDrive,
    get activeServiceManager() { return activeServiceManager; },
    set activeServiceManager(v) { activeServiceManager = v; },
    get activeSlot() { return activeSlot; },
    set activeSlot(v) { activeSlot = v; },
    get autoConnectSuspended() { return autoConnectSuspended; },
    set autoConnectSuspended(v) { autoConnectSuspended = v; },
    get customReceiveDir() { return customReceiveDir; },
    set customReceiveDir(v) { customReceiveDir = v; },
    get lastEsDevices() { return lastEsDevices; },
    set lastEsDevices(v) { lastEsDevices = v; },
    get lastLanDevices() { return lastLanDevices; },
    set lastLanDevices(v) { lastLanDevices = v; },
    get lastMdnsServices() { return lastMdnsServices; },
    set lastMdnsServices(v) { lastMdnsServices = v; },
    get lastRemotePcStatus() { return lastRemotePcStatus; },
    set lastRemotePcStatus(v) { lastRemotePcStatus = v; },
    get lastUsbDevices() { return lastUsbDevices; },
    set lastUsbDevices(v) { lastUsbDevices = v; },
    get qrStatus() { return qrStatus; },
    set qrStatus(v) { qrStatus = v; },
    get server() { return server; },
    get thumbActive() { return thumbActive; },
    set thumbActive(v) { thumbActive = v; },
  };
  const server = http.createServer(async (req, res) => {
    let urlObj;
    let pathname = '';

    try {
      try {
        urlObj = new URL(req.url, 'http://127.0.0.1');
      } catch (_) {
        sendJson(res, 400, { ok: false, error: '非法请求 URL' });
        return;
      }
      pathname = urlObj.pathname;
      if (!isAllowedSameOriginRequest(req) && !isAllowedExtClientPageRequest(req, pathname)) {
        sendJson(res, 403, { ok: false, error: '拒绝跨站或非法 Host 请求' });
        return;
      }
      if (requireApiAuth && pathname.startsWith('/api/') && !hasValidApiToken(req, urlObj)) {
        sendJson(res, 401, { ok: false, error: '未授权访问本地 API' });
        return;
      }
      if (req.method === 'GET' && (pathname === '/icon.svg' || pathname === '/icon.png' || pathname === '/favicon.ico')) {
        const assetMap = {
          '/icon.svg': { filePath: PUBLIC_ICON_SVG_PATH, contentType: 'image/svg+xml; charset=utf-8' },
          '/icon.png': { filePath: PUBLIC_ICON_PNG_PATH, contentType: 'image/png' },
          '/favicon.ico': { filePath: ASSETS_ICON_ICO_PATH, contentType: 'image/x-icon' },
        };
        const asset = assetMap[pathname];
        try {
          const buf = await fs.promises.readFile(asset.filePath);
          res.writeHead(200, {
            'Content-Type': asset.contentType,
            'Content-Length': buf.length,
            'Cache-Control': 'public, max-age=86400',
          });
          res.end(buf);
        } catch (_) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
        }
        return;
      }

      if (req.method === 'GET' && pathname === '/') {
        const html = await fs.promises.readFile(PUBLIC_HTML_PATH, 'utf8');
        sendHtmlWithSession(res, html);
        return;
      }

      if (req.method === 'GET' && pathname === '/mirror.html') {
        const html = await fs.promises.readFile(MIRROR_HTML_PATH, 'utf8');
        sendHtmlWithSession(res, html);
        return;
      }

      if (req.method === 'GET' && pathname === '/mirror-topbar.html') {
        const html = await fs.promises.readFile(MIRROR_TOPBAR_HTML_PATH, 'utf8');
        sendHtmlWithSession(res, html);
        return;
      }

      if (req.method === 'GET' && pathname === '/mirror-navbar.html') {
        const html = await fs.promises.readFile(MIRROR_NAVBAR_HTML_PATH, 'utf8');
        sendHtmlWithSession(res, html);
        return;
      }

      if (req.method === 'GET' && pathname === '/relay-popup.html') {
        const html = await fs.promises.readFile(RELAY_POPUP_HTML_PATH, 'utf8');
        sendHtmlWithSession(res, html);
        return;
      }

      if (req.method === 'GET' && pathname === '/stylus-overlay.html') {
        const html = await fs.promises.readFile(STYLUS_OVERLAY_HTML_PATH, 'utf8');
        sendHtmlWithSession(res, html);
        return;
      }

      if (req.method === 'GET' && pathname === '/ai-assistant.html') {
        const html = await fs.promises.readFile(AI_ASSISTANT_HTML_PATH, 'utf8');
        sendHtmlWithSession(res, html);
        return;
      }

      if (req.method === 'GET' && pathname === '/camera-preview.html') {
        const html = await fs.promises.readFile(CAMERA_PREVIEW_HTML_PATH, 'utf8');
        sendHtmlWithSession(res, html);
        return;
      }

      if (req.method === 'GET' && pathname === '/audio-client.html') {
        const html = await fs.promises.readFile(AUDIO_CLIENT_HTML_PATH, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }


      if (req.method === 'GET' && (pathname.startsWith('/css/') || pathname.startsWith('/js/'))) {
        const match = pathname.match(/^\/(css|js)\/([a-zA-Z0-9._-]+\.(css|js))$/);
        const okExt = match && match[1] === match[3];
        if (!okExt) {
          sendJson(res, 404, { ok: false, error: 'Not Found' });
          return;
        }
        const kindDir = path.resolve(__dirname, '..', 'public', match[1]);
        const filePath = path.resolve(kindDir, match[2]);
        if (!filePath.startsWith(kindDir + path.sep)) {
          sendJson(res, 403, { ok: false, error: 'Forbidden' });
          return;
        }
        try {
          const buf = await fs.promises.readFile(filePath);
          res.writeHead(200, {
            'Content-Type': match[1] === 'css' ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8',
            'Content-Length': buf.length,
            'Cache-Control': 'no-cache',
          });
          res.end(buf);
        } catch (_) {
          sendJson(res, 404, { ok: false, error: 'Not Found' });
        }
        return;
      }

      for (const handleRouteGroup of ROUTE_HANDLERS) {
        if (await handleRouteGroup(req, res, urlObj, pathname, routeCtx)) return;
      }

      sendJson(res, 404, { ok: false, error: 'Not Found' });
    } catch (err) {
      pushLog({
        time: new Date().toISOString(),
        level: 'error',
        tag: 'API',
        message: `${pathname || req.url || 'request'} 失败: ${err.message}`,
      });
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: err.message });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  server.on('upgrade', (req, socket, head) => {
    try {
      const urlObj = new URL(req.url, 'http://127.0.0.1');
      if (urlObj.pathname === '/api/reverse-audio/listen') {
        // Token-gated inside ReverseAudioManager so Android browsers over adb reverse can connect.
        reverseAudio.handleListenUpgrade(req, socket, head, { transport: 'adb' });
        return;
      }
      if (!isAllowedSameOriginRequest(req)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }
      if (requireApiAuth && !hasValidApiToken(req, urlObj)) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }
      if (urlObj.pathname === '/api/reverse-audio/ingest') {
        reverseAudio.handleIngestUpgrade(req, socket, head);
        return;
      }
      if (urlObj.pathname === '/api/mirror/stream') {
        const slot = String(urlObj.searchParams.get('slot') || '').trim() || 'phone';
        webMirror.attachViewer(slot, req, socket, head);
        return;
      }
      if (urlObj.pathname === '/api/relay/call/audio') {
        const slot = String(urlObj.searchParams.get('slot') || '').trim() || 'phone';
        taskRelay.attachCallAudioClient(slot, req, socket, head);
        return;
      }
      if (urlObj.pathname === '/api/extscreen/ingest') {
        const slot = String(urlObj.searchParams.get('slot') || '').trim() || 'pad';
        webExtScreen.attachIngest(slot, req, socket, head);
        return;
      }
      if (urlObj.pathname === '/api/extscreen/view') {
        const slot = String(urlObj.searchParams.get('slot') || '').trim() || 'pad';
        webExtScreen.attachViewer(slot, req, socket, head);
        return;
      }
    } catch (_) {
      // ignore invalid URL
    }
    socket.destroy();
  });

  startAdbPolling();
  evaluateBatteryAndTray();
  server.on('close', () => {
    clearInterval(sseHeartbeatTimer);
    for (const res of sseClients) {
      try { if (res && !res.writableEnded) res.end(); } catch (_) {}
    }
    sseClients.clear();
    clearInterval(calReminderTimer);
    clearTimeout(calBgInitTimer);
    clearInterval(calBgSyncTimer);
    if (cacheAutoCleanInitTimer) {
      clearTimeout(cacheAutoCleanInitTimer);
      cacheAutoCleanInitTimer = null;
    }
    if (cacheAutoCleanIntervalTimer) {
      clearInterval(cacheAutoCleanIntervalTimer);
      cacheAutoCleanIntervalTimer = null;
    }
    reverseAudio.stop().catch(() => {});
    if (adbPollTimer) {
      clearInterval(adbPollTimer);
      adbPollTimer = null;
    }
    if (adbBatteryPollTimer) {
      clearInterval(adbBatteryPollTimer);
      adbBatteryPollTimer = null;
    }
    if (activeMdnsWatcher && typeof activeMdnsWatcher.stop === 'function') {
      activeMdnsWatcher.stop();
    }
    if (adbMusic) adbMusic.stop();
    if (adbMusicVisualizer) adbMusicVisualizer.stop();
  });

  async function disconnectWirelessAdbOnExit({ timeoutMs = 3000 } = {}) {
    if (adbPollTimer) {
      clearInterval(adbPollTimer);
      adbPollTimer = null;
    }
    if (adbBatteryPollTimer) {
      clearInterval(adbBatteryPollTimer);
      adbBatteryPollTimer = null;
    }
    if (activeMdnsWatcher && typeof activeMdnsWatcher.stop === 'function') {
      activeMdnsWatcher.stop();
    }
    try { if (adbMusicVisualizer) adbMusicVisualizer.stop(); } catch (_) {}
    try { if (adbMusic) adbMusic.stop(); } catch (_) {}
    try { if (adbTaskRelay) adbTaskRelay.stopAll(); } catch (_) {}
    try { if (adbClipboard) adbClipboard.stopAll(); } catch (_) {}

    const wirelessSerials = new Set();
    const collectIfWireless = (raw) => {
      const ser = String(raw || '').trim();
      if (ser && AdbManager.classifyTransport(ser) === 'wireless') {
        wirelessSerials.add(ser);
      }
    };
    for (const binding of adbBindings.values()) {
      if (binding && binding.serial) collectIfWireless(binding.serial);
      if (binding && binding.wirelessSerial) collectIfWireless(binding.wirelessSerial);
    }
    if (Array.isArray(lastUsbDevices)) {
      for (const d of lastUsbDevices) {
        if (d && d.serial) collectIfWireless(d.serial);
      }
    }
    for (const conn of registry.values()) {
      if (conn && conn.serial) collectIfWireless(conn.serial);
      if (conn && conn.adbSerial) collectIfWireless(conn.adbSerial);
      if (conn && conn.deviceInfo && conn.deviceInfo.adbSerial) collectIfWireless(conn.deviceInfo.adbSerial);
    }

    let summary = { ok: true, disconnected: [], failed: [] };
    if (typeof adbManager.disconnectAllWireless === 'function') {
      summary = await adbManager.disconnectAllWireless({
        serials: [...wirelessSerials],
        timeoutMs,
        includeLiveDevices: true,
      }).catch(() => summary);
    } else if (typeof adbManager.disconnectWireless === 'function') {
      const list = [...wirelessSerials];
      const results = await Promise.allSettled(list.map((ser) => adbManager.disconnectWireless(ser)));
      results.forEach((res, idx) => {
        if (res.status === 'fulfilled') summary.disconnected.push(list[idx]);
        else summary.failed.push(list[idx]);
      });
    }
    adbBindings.clear();
    return summary;
  }

  let disposed = false;
  async function dispose({ disconnectWirelessTimeoutMs = 3000, closeServer = true, stopServiceManager = true } = {}) {
    if (disposed) return;
    disposed = true;
    const safeStop = async (fn) => {
      try {
        await fn();
      } catch (_) {
        // ignore individual shutdown errors during dispose
      }
    };
    clearInterval(calReminderTimer);
    clearInterval(calBgSyncTimer);
    clearInterval(sseHeartbeatTimer);
    if (cacheAutoCleanInitTimer) {
      clearTimeout(cacheAutoCleanInitTimer);
      cacheAutoCleanInitTimer = null;
    }
    if (cacheAutoCleanIntervalTimer) {
      clearInterval(cacheAutoCleanIntervalTimer);
      cacheAutoCleanIntervalTimer = null;
    }
    if (adbPollTimer) {
      clearInterval(adbPollTimer);
      adbPollTimer = null;
    }
    if (adbBatteryPollTimer) {
      clearInterval(adbBatteryPollTimer);
      adbBatteryPollTimer = null;
    }
    for (const res of sseClients) {
      try { if (res && !res.destroyed) res.destroy(); } catch (_) {}
    }
    sseClients.clear();
    await safeStop(() => { if (pcMode && typeof pcMode.stop === 'function') pcMode.stop('all', 'shutdown'); });
    await safeStop(() => { if (vivoTws && typeof vivoTws.stop === 'function') vivoTws.stop(); });
    await safeStop(() => { if (vivoStylus && typeof vivoStylus.stop === 'function') vivoStylus.stop(); });
    await safeStop(() => { if (vdfsManager && typeof vdfsManager.stopAll === 'function') return vdfsManager.stopAll({ unmount: false }); });
    await safeStop(() => { if (webdavDrive && typeof webdavDrive.stopAll === 'function') return webdavDrive.stopAll(); });
    await safeStop(() => { if (cloudManager && typeof cloudManager.disconnectWs === 'function') cloudManager.disconnectWs(); });
    await safeStop(() => { if (cameraShare && typeof cameraShare.stop === 'function') cameraShare.stop('shutdown'); });
    await safeStop(() => { if (keyMouse && typeof keyMouse.stopProcess === 'function') return keyMouse.stopProcess(); });
    await safeStop(() => { if (adbTaskRelay && typeof adbTaskRelay.stopAll === 'function') adbTaskRelay.stopAll(); });
    await safeStop(() => { if (clipboardSync && typeof clipboardSync.stop === 'function') clipboardSync.stop(); });
    await safeStop(() => { if (adbClipboard && typeof adbClipboard.stopAll === 'function') adbClipboard.stopAll(); });
    await safeStop(() => { if (adbMusicVisualizer && typeof adbMusicVisualizer.stop === 'function') adbMusicVisualizer.stop(); });
    await safeStop(() => { if (adbMusic && typeof adbMusic.stop === 'function') adbMusic.stop(); });
    await safeStop(() => { if (webExtScreen && typeof webExtScreen.stop === 'function') webExtScreen.stop('all'); });
    await safeStop(() => { if (extTouchInput && typeof extTouchInput.stop === 'function') extTouchInput.stop(); });
    await safeStop(() => { if (taskRelay && typeof taskRelay.stop === 'function') taskRelay.stop(); });
    await safeStop(() => { if (screenMirror && typeof screenMirror.stop === 'function') screenMirror.stop('all'); });
    await safeStop(() => { if (webMirror && typeof webMirror.stop === 'function') webMirror.stop('all'); });
    await safeStop(() => { if (reverseAudio && typeof reverseAudio.stop === 'function') return reverseAudio.stop(); });
    await safeStop(() => {
      if (activeMdnsWatcher) {
        if (typeof activeMdnsWatcher.stop === 'function') activeMdnsWatcher.stop();
        else if (typeof activeMdnsWatcher.close === 'function') activeMdnsWatcher.close();
      }
    });
    await safeStop(() => Promise.allSettled(registry.values().map((c) => c.disconnect(true))));
    await safeStop(() => disconnectWirelessAdbOnExit({ timeoutMs: disconnectWirelessTimeoutMs }));
    await safeStop(() => { if (remotePcService && typeof remotePcService.stop === 'function') return remotePcService.stop(); });
    await safeStop(() => { if (remotePcDetector && typeof remotePcDetector.close === 'function') return remotePcDetector.close(); });
    await safeStop(() => { if (callbackServer && typeof callbackServer.stop === 'function') return callbackServer.stop(); });
    await safeStop(() => { if (vivoesAuthServer && typeof vivoesAuthServer.stop === 'function') return vivoesAuthServer.stop(); });
    if (stopServiceManager) {
      await safeStop(() => { if (activeServiceManager && typeof activeServiceManager.stop === 'function') return activeServiceManager.stop(); });
    }
    if (closeServer && server) {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      if (server.listening) {
        await new Promise((resolve) => server.close(() => resolve()));
      }
    }
  }

  return {
    server,
    dispose,
    connector: connectors.phone,
    connectors,
    registry,
    adbManager,
    adbMusic,
    adbMusicVisualizer,
    adbBindings,
    disconnectWirelessAdbOnExit,
    savedDevices,
    applyAdbDevices,
    refreshAdbDevices,
    refreshMdnsServices,
    discoverWirelessAdbWithDiagnostics,
    runConnectionDiagnostics,
    mdnsWatcher: activeMdnsWatcher,
    handleDiscoveredMdnsService,
    autoConnectWirelessAdbForSlot,
    pollAdbBatteryLevels,
    ssdpScanner,
    vivoesBridge,
    vivoesAuthServer,
    callbackServer,
    accountManager: activeAccountMgr,
    qrConnect: activeQrConnect,
    serviceManager: activeServiceManager,
    screenMirror,
    webMirror,
    extScreen,
    webExtScreen,
    extTouchInput,
    reverseAudio,
    cacheManager,
    fileManager,
    clipboardSync,
    adbClipboard,
    taskRelay,
    adbTaskRelay,
    keyMouse,
    cameraShare,
    pcMode,
    vivoTws,
    vivoStylus,
    remotePcDetector,
    remotePcService,
    vdfsManager,
    webdavDrive,
    cloudManager,
    notesManager,
    calendarManager,
    calendarReminder,
    evaluateCalendarReminders,
    recorderManager,
    albumManager,
    appPrefs,
    aiAssistant,
    apiToken,
    dragOutRoot,
  };
}

function listenWithRetry(server, startPort = 18380, maxRetries = 20) {
  return new Promise((resolve, reject) => {
    let port = startPort;
    const tryListen = () => {
      const onErr = (err) => {
        if (err.code === 'EADDRINUSE' && port - startPort < maxRetries) {
          port += 1;
          server.once('error', onErr);
          server.listen(port, '127.0.0.1');
        } else {
          reject(err);
        }
      };
      server.once('error', onErr);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', onErr);
        resolve(server.address().port);
      });
    };
    tryListen();
  });
}

async function main() {
  const serviceManager = new VivoEsServiceManager();
  const installDataDir = path.join(__dirname, '..', 'data');
  const dataDirManager = new DataDirManager({
    bootstrapDir: path.join(process.env.APPDATA || os.homedir(), 'vivo-connect'),
    defaultInstallDir: installDataDir,
    fallbackDir: path.join(process.env.APPDATA || os.homedir(), 'vivo-connect'),
  });
  dataDirManager.resolveAtStartup();
  const dataPaths = dataDirManager.getPaths();
  const { server, registry, callbackServer, taskRelay, adbTaskRelay, adbClipboard, adbMusic, adbMusicVisualizer, webExtScreen, extTouchInput, reverseAudio, cacheManager, keyMouse, cameraShare, pcMode, vivoTws, vivoStylus, remotePcDetector, remotePcService, vdfsManager, webdavDrive, cloudManager, vivoesAuthServer, vivoesBridge, accountManager, appPrefs, disconnectWirelessAdbOnExit } = createAppServer({
    serviceManager,
    dataDirManager,
    appPrefsPath: dataPaths.appPrefsPath,
    aiConfigPath: dataPaths.aiConfigPath,
    savedDevicesPath: dataPaths.savedDevicesPath,
    relayConfigPath: dataPaths.relayConfigPath,
    cloudOptions: { storePath: dataPaths.cloudDevicesPath },
    keyMouseOptions: { configPath: dataPaths.keyMouseConfigPath },
    cameraShareOptions: { configPath: dataPaths.cameraConfigPath },
    pcModeOptions: { configPath: dataPaths.pcModeConfigPath },
    stylusOptions: { configPath: dataPaths.stylusConfigPath },
    dragOutRoot: dataPaths.dragOutRoot,
    openCacheDir: dataPaths.openCacheDir,
    enableAutoSuperClipboard: true,
  });
  await vivoesAuthServer.start().catch(() => {});
  await vivoesBridge.notifyUpdateAuthStatus().catch(() => {});
  await serviceManager.ensureRunning(vivoesBridge, {
    account: accountManager ? accountManager.getRawAccount() : null,
  }).catch(() => {});
  await callbackServer.start().catch(() => {});
  if (remotePcService && typeof remotePcService.isAutoStartEnabled === 'function' && remotePcService.isAutoStartEnabled()) {
    remotePcService.start().catch(() => {});
  }
  const basePort = Number(process.env.PORT) || 18380;
  const port = await listenWithRetry(server, basePort);
  const url = `http://127.0.0.1:${port}`;
  console.log(`[vivo-connect-v1] UI running at ${url}`);

  if (process.argv.includes('--open')) {
    openDesktopWindow(url);
  }

  const shutdown = async () => {
    const safeStop = async (fn) => {
      try {
        await fn();
      } catch (_) {
        // ignore individual shutdown errors on exit
      }
    };
    await safeStop(() => { if (pcMode) pcMode.stop('all', 'shutdown'); });
    await safeStop(() => { if (vivoTws) vivoTws.stop(); });
    await safeStop(() => { if (vivoStylus) vivoStylus.stop(); });
    await safeStop(() => { if (vdfsManager) return vdfsManager.stopAll({ unmount: false }); });
    await safeStop(() => { if (webdavDrive) return webdavDrive.stopAll(); });
    await safeStop(() => { if (cloudManager) cloudManager.disconnectWs(); });
    await safeStop(() => { if (cameraShare) cameraShare.stop('shutdown'); });
    await safeStop(() => { if (keyMouse) return keyMouse.stopProcess(); });
    await safeStop(() => { if (adbTaskRelay) adbTaskRelay.stopAll(); });
    await safeStop(() => { if (clipboardSync && typeof clipboardSync.stop === 'function') clipboardSync.stop(); });
    await safeStop(() => { if (adbClipboard) adbClipboard.stopAll(); });
    await safeStop(() => { if (adbMusicVisualizer) adbMusicVisualizer.stop(); });
    await safeStop(() => { if (adbMusic) adbMusic.stop(); });
    await safeStop(() => { if (webExtScreen) webExtScreen.stop('all'); });
    await safeStop(() => { if (extTouchInput) extTouchInput.stop(); });
    await safeStop(() => { if (reverseAudio) return reverseAudio.stop(); });
    await safeStop(() => {
      if (cacheManager && appPrefs && appPrefs.get().autoCleanCacheOnExit) {
        return cacheManager.clear({ includeElectronCache: false });
      }
    });
    await safeStop(() => { if (taskRelay) taskRelay.stop(); });
    await safeStop(() => Promise.allSettled(registry.values().map((c) => c.disconnect(true))));
    await safeStop(async () => {
      if (typeof disconnectWirelessAdbOnExit === 'function') {
        await disconnectWirelessAdbOnExit({ timeoutMs: 3000 });
      }
    });
    await safeStop(async () => { if (remotePcService) await remotePcService.stop().catch(() => {}); });
    await safeStop(async () => { if (remotePcDetector) await remotePcDetector.close().catch(() => {}); });
    await safeStop(() => callbackServer.stop());
    await safeStop(() => { if (vivoesAuthServer) return vivoesAuthServer.stop(); });
    await safeStop(() => serviceManager.stop());
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[vivo-connect-v1] Fatal startup error:', err);
    process.exit(1);
  });
}

module.exports = {
  createAppServer,
  listenWithRetry,
  parseWindowsDwmAccentColor,
  buildComponentHealthSummary,
  isAllowedLoopbackHost,
  isAllowedSameOriginRequest,
  isAllowedExtClientPageRequest,
};
