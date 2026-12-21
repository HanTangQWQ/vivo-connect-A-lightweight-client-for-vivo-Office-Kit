'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { AdbManager, isPadModelHint } = require('./adb-manager');
const { SsdpScanner } = require('./ssdp-scanner');
const { VivoEsBridge } = require('./vivoes-bridge');
const { VivoEsAuthServer } = require('./vivoes-auth');
const { PcsuiteCallbackServer } = require('./callback-server');
const { VivoConnector, getLocalIpv4s } = require('./vivo-connector');
const { DeviceRegistry } = require('./device-registry');
const { VivoAccountManager } = require('./vivo-account');
const { QrConnectManager } = require('./qr-connect');
const { ScreenMirrorManager } = require('./screen-mirror');
const { WebMirrorManager } = require('./web-mirror');
const { ExtScreenManager } = require('./ext-screen');
const { WebExtScreenManager } = require('./web-ext-screen');
const { AdbClipboardManager } = require('./adb-clipboard');
const { AdbTaskRelayMonitor } = require('./adb-task-relay');
const { FileManagerClient, resolvePcReceiveDir } = require('./file-manager');
const { ClipboardSyncManager } = require('./clipboard-sync');
const { VivoNotesManager } = require('./vivo-notes');
const { XiaomiCloudNotesClient } = require('./xiaomi-notes');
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
const { VivoRecorderManager } = require('./vivo-recorder');
const { TaskRelayManager } = require('./task-relay');
const { KeyMouseManager } = require('./keymouse-manager');
const { CameraShareManager } = require('./camera-share');
const { PcModeManager } = require('./pc-mode');
const { VivoTwsManager } = require('./vivo-tws-manager');
const { AppPrefsStore } = require('./app-prefs');
const { SavedDevicesStore } = require('./device-history');
const { REPO_URL, AUTHOR_URL, checkForUpdates } = require('./app-updater');

const APP_VERSION = String((require('../package.json') || {}).version || '1.1.5');

const PUBLIC_HTML_PATH = path.resolve(__dirname, '..', 'public', 'index.html');
const MIRROR_HTML_PATH = path.resolve(__dirname, '..', 'public', 'mirror.html');
const MIRROR_TOPBAR_HTML_PATH = path.resolve(__dirname, '..', 'public', 'mirror-topbar.html');
const RELAY_POPUP_HTML_PATH = path.resolve(__dirname, '..', 'public', 'relay-popup.html');
const EXT_CLIENT_HTML_PATH = path.resolve(__dirname, '..', 'public', 'ext-client.html');

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function decodeDataUrlBuffer(dataUrl) {
  const m = String(dataUrl || '').match(/^data:([^;,]+)?(;base64)?,([\s\S]*)$/i);
  if (!m) return null;
  const mimeType = m[1] || 'application/octet-stream';
  const isBase64 = Boolean(m[2]);
  const buffer = isBase64
    ? Buffer.from(m[3], 'base64')
    : Buffer.from(decodeURIComponent(m[3]), 'utf8');
  return { buffer, mimeType };
}

async function resolveSingleNoteAsset(notesManager, { noteGuid = '', guid = '', filename = '', src = '' } = {}) {
  const srcStr = String(src || '').trim();
  if (srcStr.startsWith('data:')) {
    const decoded = decodeDataUrlBuffer(srcStr);
    if (decoded && decoded.buffer.length) return decoded;
  }
  if (srcStr.startsWith('/api/notes/media/')) {
    const mediaId = srcStr.slice('/api/notes/media/'.length).split('?')[0];
    const item = notesManager.getCachedMedia(mediaId);
    if (item && Buffer.isBuffer(item.buffer)) {
      return { buffer: item.buffer, mimeType: item.mimeType || 'application/octet-stream', filename: item.fileName || filename };
    }
  }
  if (srcStr.startsWith('/api/notes/xiaomi-resource') && notesManager && notesManager.xiaomiNotesClient) {
    try {
      const qIdx = srcStr.indexOf('?');
      const params = new URLSearchParams(qIdx >= 0 ? srcStr.slice(qIdx + 1) : '');
      const fileId = params.get('fileId') || params.get('fileid') || '';
      if (fileId) {
        const xmItem = await notesManager.xiaomiNotesClient.fetchResource(fileId);
        if (xmItem && Buffer.isBuffer(xmItem.buffer) && xmItem.buffer.length) {
          return { buffer: xmItem.buffer, mimeType: xmItem.contentType || 'image/jpeg', filename: `${fileId}.jpg` };
        }
      }
    } catch (_) {}
  }
  let resGuid = String(guid || '').trim();
  let resName = String(filename || '').trim();
  let resNoteGuid = String(noteGuid || '').trim();
  if (srcStr.startsWith('/api/notes/cloud-resource')) {
    try {
      const qIdx = srcStr.indexOf('?');
      const params = new URLSearchParams(qIdx >= 0 ? srcStr.slice(qIdx + 1) : '');
      if (!resNoteGuid) resNoteGuid = params.get('noteGuid') || '';
      if (!resGuid) resGuid = params.get('guid') || params.get('resGuid') || '';
      if (!resName) resName = params.get('name') || params.get('filename') || '';
    } catch (_) {}
  }
  if (resGuid || resName) {
    try {
      const item = await notesManager.fetchCloudResource({
        noteGuid: resNoteGuid,
        resGuid,
        filename: resName,
      });
      if (item && Buffer.isBuffer(item.buffer) && item.buffer.length) {
        return { buffer: item.buffer, mimeType: item.contentType || 'application/octet-stream', filename: resName || resGuid };
      }
    } catch (_) {}
  }
  return null;
}

function collectAssetBlocksRecursive(blocks = [], out = [], includeNonImages = false) {
  for (const b of blocks || []) {
    if (!b) continue;
    if (b.type === 'image') out.push(b);
    else if (includeNonImages && b.type === 'attachment' && b.kind !== 'share' && b.kind !== 'hdw') out.push(b);
    else if (b.type === 'blockquote' && Array.isArray(b.blocks)) {
      collectAssetBlocksRecursive(b.blocks, out, includeNonImages);
    }
  }
  return out;
}

async function collectNoteExportAssets(notesManager, { guid = '', html = '', isHandwrite = false, includeNonImages = false } = {}) {
  const blocks = parseVnoteHtmlToBlocks(html);
  const rawAssets = collectAssetBlocksRecursive(blocks, [], includeNonImages);
  const resolved = [];
  const usedNames = new Set();

  const makeUniqueName = (baseName, mimeType, isImage, idx) => {
    const ext = isImage
      ? `.${guessImageExtFromMime(mimeType, baseName)}`
      : (path.extname(String(baseName || '')).slice(0, 10) || '.bin');
    const rawStem = path.basename(String(baseName || ''), path.extname(String(baseName || '')));
    const stem = sanitizeExportFileName(rawStem || `${isImage ? 'image' : 'file'}-${idx}`, `${isImage ? 'image' : 'file'}-${idx}`);
    let candidate = `${stem}${ext}`;
    let seq = 2;
    while (usedNames.has(candidate.toLowerCase())) {
      candidate = `${stem}-${seq}${ext}`;
      seq += 1;
    }
    usedNames.add(candidate.toLowerCase());
    return candidate;
  };

  let idx = 1;
  for (const blk of rawAssets) {
    const asset = await resolveSingleNoteAsset(notesManager, {
      noteGuid: guid,
      guid: blk.guid,
      filename: blk.filename,
      src: blk.src,
    });
    if (!asset) continue;
    const isImage = blk.type === 'image' || String(asset.mimeType || '').startsWith('image/');
    const fileName = makeUniqueName(blk.filename || blk.name || blk.alt || `${isImage ? 'image' : 'attachment'}-${idx}`, asset.mimeType, isImage, idx);
    resolved.push({
      key: `${blk.guid || ''}|${blk.filename || ''}|${blk.src || ''}`,
      guid: blk.guid || '',
      filename: blk.filename || fileName,
      src: blk.src || '',
      alt: blk.alt || blk.name || fileName,
      name: fileName,
      zipPath: `attachments/${fileName}`,
      mimeType: asset.mimeType || 'application/octet-stream',
      buffer: asset.buffer,
      isImage,
    });
    idx += 1;
  }

  if (isHandwrite && guid) {
    try {
      const hdw = await notesManager.getHandwritingPages(guid);
      const pages = Array.isArray(hdw && hdw.pages) ? hdw.pages : [];
      for (let pIdx = 0; pIdx < pages.length; pIdx += 1) {
        const p = pages[pIdx] || {};
        const url = p.backgroundUrl || p.srcUrl || '';
        if (!url) continue;
        const asset = await resolveSingleNoteAsset(notesManager, { noteGuid: guid, src: url });
        if (!asset) continue;
        const fileName = makeUniqueName(`page-${pIdx + 1}`, asset.mimeType, true, idx);
        resolved.push({
          key: `hdw-page-${pIdx + 1}`,
          guid: '',
          filename: fileName,
          src: url,
          alt: `第 ${pIdx + 1} 页`,
          name: fileName,
          zipPath: `attachments/${fileName}`,
          mimeType: asset.mimeType || 'image/png',
          buffer: asset.buffer,
          isImage: true,
        });
        idx += 1;
      }
    } catch (_) {}
  }

  return resolved;
}

function readRawBuffer(req, maxBytes = 200 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Upload payload exceeds limit'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function openDesktopWindow(url) {
  const edgeCandidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  const edgePath = edgeCandidates.find((p) => fs.existsSync(p));
  if (edgePath) {
    const child = spawn(edgePath, [`--app=${url}`, '--window-size=1180,780'], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    return;
  }
  const fallback = spawn('cmd', ['/c', 'start', '', url], {
    detached: true,
    stdio: 'ignore',
  });
  fallback.unref();
}

function createAppServer({
  callbackPort = 9199,
  accountManager = null,
  serviceManager = null,
  qrConnect = null,
  clipboardAdapter = null,
  relayConfigPath = '',
  pictureThumbDelayMs = 400,
  keyMouseOptions = null,
  cameraShareOptions = null,
  pcModeOptions = null,
  twsOptions = null,
  appPrefsPath = '',
  savedDevicesPath = '',
  onAppPrefsChanged = null,
  updateApiBaseUrl = 'https://api.github.com',
  getPrimaryScreenSize = null,
  vivoesBridge: injectedBridge = null,
  vivoesAuthServer: injectedAuthServer = null,
  onOpenLoginWindow = null,
  xiaomiNotesClient = null,
  onOpenXiaomiLoginWindow = null,
  onOpenMirrorWindow = null,
  onCloseMirrorWindow = null,
  onSaveFileDialog = null,
  onShowItemInFolder = null,
  onFocusMainWindow = null,
  onOpenNoteWindow = null,
} = {}) {
  const adbManager = new AdbManager();
  const appPrefs = new AppPrefsStore({ configPath: appPrefsPath });
  const savedDevices = new SavedDevicesStore({ configPath: savedDevicesPath });
  const manualDisconnectedIds = new Set();
  const ssdpScanner = new SsdpScanner();
  const vivoesAuthServer =
    injectedAuthServer ||
    new VivoEsAuthServer({
      onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'ES-AUTH', message }),
    });
  const vivoesBridge = injectedBridge || new VivoEsBridge('http://127.0.0.1:9197/', { authServer: vivoesAuthServer });
  if (injectedBridge && !injectedBridge.authServer) {
    injectedBridge.setAuthServer(vivoesAuthServer);
  }
  let activeSlot = 'phone';
  const activeAccountMgr = accountManager || new VivoAccountManager();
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
  const fileManager = new FileManagerClient();
  const activeXiaomiNotesClient = xiaomiNotesClient || new XiaomiCloudNotesClient();
  const notesManager = new VivoNotesManager({ accountManager: activeAccountMgr, xiaomiNotesClient: activeXiaomiNotesClient });
  const calendarManager = new VivoCalendarManager({ accountManager: activeAccountMgr });
  const recorderManager = new VivoRecorderManager({ accountManager: activeAccountMgr, fileManager });

  const logs = [];
  const sseClients = new Set();
  const transferTasks = [];
  let lastUsbDevices = [];
  const adbPrefs = new Map(); // slot -> 'wireless' manual override; absent means auto (wired first)
  const adbBindings = new Map(); // slot -> { hardwareId, serial, transport, pref, usbSerial, wirelessSerial }
  let adbUsbPresent = new Set();
  let lastAdbStateSig = '';
  let adbPollTimer = null;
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
  }

  const clipReadyId = {};
  const attachedConnectors = new WeakSet();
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
          clipboardSync.onConnectorConnected(slot);
          if (conn.mode === 'adb') {
            const serial = conn.serial || (adbBindings.get(slot)?.serial) || '';
            if (serial) adbTaskRelay.startSlot(slot, conn, serial);
          } else {
            taskRelay.onConnectorConnected(slot, conn);
          }
        }
        refreshAdbDevices().catch(() => {});
        if (conn.mode === 'adb') {
          const hasEnriched = lastUsbDevices.some((d) => d && d.serial === conn.serial && d._enriched && d.hardwareId);
          if (!hasEnriched) {
            refreshAdbDevices({ quick: false }).catch(() => {});
          }
        } else {
          refreshAdbDevices().catch(() => {});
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
      }
      if (snapshot && snapshot.status === 'disconnected') {
        taskRelay.onConnectorDisconnected(slot);
        keyMouse.onConnectorDisconnected(slot);
        cameraShare.onConnectorDisconnected(slot);
        pcMode.onConnectorDisconnected(slot);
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

  const webExtScreen = new WebExtScreenManager({
    onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'WEB-EXT', message }),
    onStateChange: () => broadcastFeatures(),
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

  const keyMouse = new KeyMouseManager({
    connectors,
    callbackServer,
    vivoesBridge,
    clipboardSync,
    accountManager: activeAccountMgr,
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
    },
    ...(twsOptions || {}),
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
    const list = Array.isArray(devices) ? devices : [];
    lastUsbDevices = list;

    const prevUsb = adbUsbPresent;
    adbUsbPresent = new Set(list.filter((d) => d.transport === 'usb' && d.hardwareId).map((d) => d.hardwareId));

    for (const [slot, conn] of registry.entries()) {
      const group = findAdbGroupForSlot(slot, list);
      if (!group) {
        adbBindings.delete(slot);
        if (conn && conn.mode === 'adb' && conn.status === 'connected') {
          const devLabel = (conn.deviceInfo && conn.deviceInfo.mobileDeviceName) || conn.serial || slot;
          pushLog({
            time: new Date().toISOString(),
            level: 'info',
            tag: 'ADB',
            message: `通用 ADB 设备已离线 (${slot}): ${devLabel}`,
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
      adbBindings.set(slot, {
        hardwareId,
        serial: effective ? effective.serial : '',
        transport: effective ? effective.transport : '',
        pref: preferWireless ? 'wireless' : 'auto',
        usbSerial: group.usb ? group.usb.serial : '',
        wirelessSerial: group.wireless ? group.wireless.serial : '',
      });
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
    if (sig !== lastAdbStateSig) {
      lastAdbStateSig = sig;
      broadcastSse('adb-devices', list);
      broadcastConnections();
    }
  }

  /**
   * Re-list ADB devices (cheap quick pass, upgrading to full enrichment when a new serial
   * appears) and refresh transport bindings.
   */
  async function refreshAdbDevices({ quick = true } = {}) {
    if (adbBusy) return lastUsbDevices;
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
    }
  }

  function startAdbPolling() {
    if (adbPollTimer) return;
    adbPollTimer = setInterval(() => {
      const anyConnected = registry.values().some((c) => c && c.status === 'connected');
      const anyAdbSession = Array.from(webMirror.sessions.values()).some((s) => s && s.running && s.source === 'adb');
      if (!anyConnected && !anyAdbSession && !lastUsbDevices.length) return;
      refreshAdbDevices().catch(() => {});
    }, 5000);
    if (typeof adbPollTimer.unref === 'function') adbPollTimer.unref();
  }

  function broadcastConnections() {
    broadcastSse('connections', getConnectionsPayload());
    const active = getActiveConnector();
    if (active) broadcastSse('state', active.getSnapshot());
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

  function broadcastSse(event, data) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(msg);
      } catch (_) {
        sseClients.delete(res);
      }
    }
  }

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
        broadcastConnections();
      }
      broadcastFmChanged(slot, 'storage-update');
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

  activeQrConnect.on('scanned', (evt) => {
    const { slot, connector: targetConn } = resolveSlotAllocation({
      deviceType: evt.deviceType,
      deviceId: evt.bleId,
      ip: evt.ip,
    });
    activeSlot = slot;
    qrStatus = { status: 'scanned', deviceName: evt.deviceName, ip: evt.ip };
    broadcastSse('qr-status', qrStatus);
    pushLog({
      time: new Date().toISOString(),
      level: 'info',
      tag: 'QR',
      message: `设备已扫码 (${slot}): ${evt.deviceName} (${evt.ip})，正在建立 10380 连接...`,
    });
    const auth = getActiveAuth();
    targetConn
      .connect({
        mode: 'passive',
        ip: evt.ip,
        port: 10380,
        token: evt.token || '',
        deviceId: evt.bleId || '',
        deviceType: evt.deviceType || registry.inferBaseType({ slot }),
        openid: auth.openid || evt.openId || '',
        pcLoginAccount: auth.pcLoginAccount || evt.userName || '',
        vivoesBridge,
        preferredScheme: 'auto',
      })
      .catch(async (err) => {
        pushLog({
          time: new Date().toISOString(),
          level: 'error',
          tag: 'QR',
          message: `扫码建链失败: ${err.message}`,
        });
        await releaseFailedSlot(slot, targetConn);
      });
  });

  activeQrConnect.on('expired', (evt) => {
    qrStatus = { status: 'expired', message: (evt && evt.message) || '二维码已过期' };
    broadcastSse('qr-status', qrStatus);
  });

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    try {
      if (req.method === 'GET' && pathname === '/') {
        const html = await fs.promises.readFile(PUBLIC_HTML_PATH, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && pathname === '/mirror.html') {
        const html = await fs.promises.readFile(MIRROR_HTML_PATH, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && pathname === '/mirror-topbar.html') {
        const html = await fs.promises.readFile(MIRROR_TOPBAR_HTML_PATH, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && pathname === '/relay-popup.html') {
        const html = await fs.promises.readFile(RELAY_POPUP_HTML_PATH, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && pathname === '/ext-client.html') {
        const html = await fs.promises.readFile(EXT_CLIENT_HTML_PATH, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        sseClients.add(res);
        res.write(`event: connections\ndata: ${JSON.stringify(getConnectionsPayload())}\n\n`);
        res.write(`event: state\ndata: ${JSON.stringify(getActiveConnector().getSnapshot())}\n\n`);
        res.write(`event: saved-devices\ndata: ${JSON.stringify(savedDevices.list())}\n\n`);
        if (lastUsbDevices.length > 0) {
          res.write(`event: adb-devices\ndata: ${JSON.stringify(lastUsbDevices)}\n\n`);
        }
        res.write(`event: account\ndata: ${JSON.stringify(activeAccountMgr.getPublicAccount())}\n\n`);
        res.write(`event: qr-status\ndata: ${JSON.stringify(qrStatus)}\n\n`);
        res.write(
          `event: features\ndata: ${JSON.stringify({
            screenMirror: getCombinedMirrorStatus(),
            extScreen: getCombinedExtScreenStatus(),
            clipboard: clipboardSync.getStatus(),
            keyMouse: keyMouse.getStatus(),
            cameraShare: cameraShare.getStatus(),
            pcMode: pcMode.getStatus(),
          })}\n\n`
        );
        res.write(`event: keymouse-status\ndata: ${JSON.stringify(keyMouse.getStatus())}\n\n`);
        res.write(`event: camera-status\ndata: ${JSON.stringify(cameraShare.getStatus())}\n\n`);
        res.write(`event: pcmode-status\ndata: ${JSON.stringify(pcMode.getStatus())}\n\n`);
        res.write(`event: tws-status\ndata: ${JSON.stringify(vivoTws.getStatus())}\n\n`);
        if (notesManager.activeRelay) {
          res.write(`event: note-relay\ndata: ${JSON.stringify(notesManager.activeRelay)}\n\n`);
        }
        res.write(`event: relay-status\ndata: ${JSON.stringify(taskRelay.getStatus())}\n\n`);
        if (transferTasks.length) {
          res.write(`event: transfer-list\ndata: ${JSON.stringify(transferTasks)}\n\n`);
        }
        res.write(`event: init-logs\ndata: ${JSON.stringify(logs)}\n\n`);
        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/status') {
        if (activeAccountMgr.account && activeAccountMgr.account.openId && !activeAccountMgr.account.nickName) {
          await Promise.race([
            activeAccountMgr
              .refreshProfile()
              .then((r) => {
                if (r && r.updated) broadcastSse('account', r.account);
              })
              .catch(() => {}),
            new Promise((r) => setTimeout(r, 1500)),
          ]);
        }
        const esStatus = await vivoesBridge.queryAdapter();
        sendJson(res, 200, {
          ok: true,
          appVersion: APP_VERSION,
          appPrefs: appPrefs.get(),
          adbPath: adbManager.adbPath,
          localIps: getLocalIpv4s(),
          es: esStatus,
          service: serviceManager ? serviceManager.getStatus() : { mode: esStatus.available ? 'external' : 'none' },
          account: activeAccountMgr.getPublicAccount(),
          canNativeLogin: Boolean(onOpenLoginWindow),
          xiaomiAccount: activeXiaomiNotesClient.getPublicAccount(),
          canXiaomiNativeLogin: Boolean(onOpenXiaomiLoginWindow),
          qrStatus,
          features: {
            screenMirror: getCombinedMirrorStatus(),
            extScreen: getCombinedExtScreenStatus(),
            clipboard: clipboardSync.getStatus(),
            keyMouse: keyMouse.getStatus(),
            cameraShare: cameraShare.getStatus(),
            pcMode: pcMode.getStatus(),
            tws: vivoTws.getStatus(),
          },
          callbackServer: callbackServer.getStatus(),
          activeSlot,
          connections: getConnectionsPayload(),
          connection: getActiveConnector().getSnapshot(),
          transfers: transferTasks,
          notesStatus: notesManager.getStatus(),
          calendarStatus: calendarManager.getStatus(),
          relay: taskRelay.getStatus(),
          usbDevices: lastUsbDevices,
          lanDevices: lastLanDevices,
          esDevices: lastEsDevices,
          savedDevices: savedDevices.list(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/active-slot') {
        const body = await readJsonBody(req);
        const reqSlot = String(body.slot || '').trim();
        if (!reqSlot || (!registry.has(reqSlot) && reqSlot !== 'phone' && reqSlot !== 'pad')) {
          sendJson(res, 400, { ok: false, error: `未知设备通道: ${reqSlot || '(空)'}` });
          return;
        }
        registry.ensureSlot(reqSlot);
        activeSlot = reqSlot;
        broadcastConnections();
        sendJson(res, 200, { ok: true, activeSlot, connections: getConnectionsPayload() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/app/info') {
        sendJson(res, 200, {
          ok: true,
          name: 'vivo 轻连',
          version: APP_VERSION,
          author: 'HanTangQWQ',
          authorUrl: AUTHOR_URL,
          repoUrl: REPO_URL,
          releasesUrl: `${REPO_URL}/releases`,
          prefs: appPrefs.get(),
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/app/prefs') {
        sendJson(res, 200, { ok: true, prefs: appPrefs.get() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/app/prefs') {
        const body = await readJsonBody(req);
        const next = appPrefs.update(body || {});
        if (typeof onAppPrefsChanged === 'function') {
          try {
            onAppPrefsChanged(next);
          } catch (_) {
            // ignore observer error
          }
        }
        sendJson(res, 200, { ok: true, prefs: next });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/app/check-update') {
        const result = await checkForUpdates({
          currentVersion: APP_VERSION,
          apiBaseUrl: updateApiBaseUrl,
        });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/account') {
        sendJson(res, 200, {
          ok: true,
          account: activeAccountMgr.getPublicAccount(),
          canNativeLogin: Boolean(onOpenLoginWindow),
          xiaomiAccount: activeXiaomiNotesClient.getPublicAccount(),
          canXiaomiNativeLogin: Boolean(onOpenXiaomiLoginWindow),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/account/login') {
        if (!onOpenLoginWindow) {
          sendJson(res, 400, {
            ok: false,
            error: '内置账号登录仅在桌面客户端 (.exe) 中可用，当前浏览器模式下请使用免登录「局域网扫码连接」或「USB 有线」。',
          });
          return;
        }
        await onOpenLoginWindow();
        const pub = activeAccountMgr.getPublicAccount();
        broadcastSse('account', pub);
        pushLog({
          time: new Date().toISOString(),
          level: 'info',
          tag: 'ACCOUNT',
          message: `vivo 账号已登录: ${pub.nickName || pub.phone || pub.openId}`,
        });
        sendJson(res, 200, { ok: true, account: pub });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/account/logout') {
        const pub = await activeAccountMgr.logout({ vivoesBridge });
        broadcastSse('account', pub);
        pushLog({
          time: new Date().toISOString(),
          level: 'info',
          tag: 'ACCOUNT',
          message: '已退出 vivo 账号登录',
        });
        sendJson(res, 200, { ok: true, account: pub });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/qr/create') {
        let mac = '';
        try {
          const adapter = await vivoesBridge.queryAdapter();
          if (adapter && adapter.raw && adapter.raw.data && adapter.raw.data.mac) {
            mac = String(adapter.raw.data.mac);
          }
        } catch (_) {
          // adapter optional for QR code creation
        }
        const rawAcc = activeAccountMgr.getRawAccount();
        const session = await activeQrConnect.createSession({
          pcDeviceId: connectors.phone.pcDeviceId,
          account: (rawAcc && rawAcc.phone) || '',
          mac,
          onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'QR', message }),
        });
        qrStatus = { status: 'waiting', sid: session.sid, loggedIn: session.loggedIn };
        broadcastSse('qr-status', qrStatus);
        sendJson(res, 200, { ok: true, ...session });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/qr/cancel') {
        activeQrConnect.cancel();
        qrStatus = { status: 'idle' };
        broadcastSse('qr-status', qrStatus);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/mirror/start') {
        const body = await readJsonBody(req);
        const requestedSlot = body.slot || '';
        const preferAdb = Boolean(body.preferAdb) || body.engine === 'adb';
        const engine = body.engine === 'auto'
          ? 'auto'
          : preferAdb
            ? 'adb'
            : body.engine === 'native'
              ? 'native'
              : 'web';
        const quality = body.quality !== undefined ? Number(body.quality) : 2;
        const fps = body.fps !== undefined ? Number(body.fps) : 60;
        const screenOff = Boolean(body.screenOff);
        const audioOutput = body.audioOutput === 'pc' ? 'pc' : 'phone';
        const adbSerial = body.adbSerial ? String(body.adbSerial) : '';
        const onLog = (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'MIRROR', message });

        let effectiveTargets;
        if (!requestedSlot && adbSerial) {
          const matchedConnEntry = registry.entries().find(([, c]) => {
            if (!c || c.status !== 'connected') return false;
            return c.serial === adbSerial;
          });
          if (matchedConnEntry) {
            effectiveTargets = [matchedConnEntry[0]];
          } else {
            const devices = await adbManager.listDevices().catch(() => lastUsbDevices);
            const matchedDev = adbManager.findMatchingDevice(devices, { serial: adbSerial });
            const alloc = resolveSlotAllocation({
              deviceType: (matchedDev && matchedDev.deviceType) || '',
              serial: adbSerial,
              deviceId: (matchedDev && matchedDev.hardwareId) || adbSerial,
              hardwareId: (matchedDev && matchedDev.hardwareId) || '',
              product: (matchedDev && matchedDev.model) || '',
            });
            const s = alloc.slot;
            const autoConn = alloc.connector;
            try {
              await autoConn.connect({
                mode: 'adb',
                serial: adbSerial,
                deviceType: (matchedDev && matchedDev.deviceType) || registry.inferBaseType({ slot: s }),
                adbManager,
                deviceHint: matchedDev || null,
              });
              applyAdbDevices(devices);
            } catch (autoErr) {
              await releaseFailedSlot(s, autoConn).catch(() => {});
              onLog('warn', `ADB 自动建槽失败 (${adbSerial}): ${autoErr.message}`);
            }
            effectiveTargets = [s];
          }
        } else if (requestedSlot === 'both' || requestedSlot === 'all') {
          const allSlots = registry.keys();
          if (preferAdb) {
            const devs = await adbManager.listDevices().catch(() => []);
            effectiveTargets = allSlots.filter((s) => {
              const c = registry.get(s);
              return (c && c.status === 'connected') || Boolean(adbManager.findMatchingDevice(devs, { slot: s }));
            });
          } else {
            effectiveTargets = allSlots.filter((s) => {
              const c = registry.get(s);
              return c && c.status === 'connected';
            });
          }
        } else {
          const s = requestedSlot && registry.has(requestedSlot)
            ? requestedSlot
            : (() => {
                const c = getTargetConnector(requestedSlot);
                const found = registry.entries().find(([, conn]) => conn === c);
                return found ? found[0] : (registry.inferBaseType({ slot: requestedSlot }) || 'phone');
              })();
          const targetConn = registry.get(s);
          effectiveTargets = ((targetConn && targetConn.status === 'connected') || preferAdb || adbSerial) ? [s] : [];
        }

        if (!effectiveTargets.length) {
          throw new Error('请先连接至少一台手机或平板后再开启投屏');
        }

        const mirrorUrls = [];
        const engines = {};
        let openInBrowser = false;

        const startWebMirror = (s, targetConn, { preferAdb: useAdb = false, adbSerial: serial = adbSerial } = {}) =>
          webMirror.start(targetConn, {
            slot: s,
            quality,
            fps,
            preferAdb: useAdb,
            screenOff,
            audioOutput,
            adbSerial: serial,
            adbManager,
            onLog,
            onStateChange: broadcastFeatures,
          });

        for (const s of effectiveTargets) {
          pcMode.stop(s, 'switch-display');
          const targetConn = registry.get(s);
          const isAdbOnlySlot = Boolean(targetConn && targetConn.mode === 'adb');
          const slotBinding = adbBindings.get(s);
          const resolvedSerial =
            (effectiveTargets.length === 1 && adbSerial) ||
            (slotBinding && slotBinding.serial) ||
            (targetConn && targetConn.serial) ||
            '';
          let usedEngine = isAdbOnlySlot ? 'adb' : engine;
          if (isAdbOnlySlot) {
            await startWebMirror(s, targetConn, { preferAdb: true, adbSerial: resolvedSerial });
            usedEngine = 'adb';
          } else if (engine === 'auto') {
            try {
              await startWebMirror(s, targetConn, { preferAdb: true, adbSerial: resolvedSerial });
              usedEngine = 'adb';
            } catch (adbErr) {
              webMirror.stop(s);
              onLog('warn', `[${s}] ADB 投屏不可用：${adbErr.message}，改用 WebCodecs 投屏`);
              try {
                await startWebMirror(s, targetConn);
                usedEngine = 'web';
              } catch (webErr) {
                webMirror.stop(s);
                onLog('warn', `[${s}] WebCodecs 投屏不可用：${webErr.message}，改用原生 vivoScreen 投屏`);
                await screenMirror.start(targetConn, { slot: s, onLog, onStateChange: broadcastFeatures });
                usedEngine = 'native';
              }
            }
          } else if (engine === 'native') {
            await screenMirror.start(targetConn, { slot: s, onLog, onStateChange: broadcastFeatures });
          } else {
            await startWebMirror(s, targetConn, { preferAdb, adbSerial: resolvedSerial });
          }

          engines[s] = usedEngine;
          if (usedEngine === 'adb' || usedEngine === 'web') {
            const url = `/mirror.html?slot=${encodeURIComponent(s)}`;
            mirrorUrls.push({ slot: s, url });
            if (onOpenMirrorWindow) {
              const dInfo = (targetConn && targetConn.deviceInfo) || {};
              const wmSess = webMirror.sessions && webMirror.sessions.get(s);
              const winTitleName =
                dInfo.mobileDeviceName ||
                (wmSess && wmSess.deviceName) ||
                (String(s).startsWith('pad') ? '平板' : '手机');
              onOpenMirrorWindow({
                slot: s,
                deviceType: dInfo.deviceType || (targetConn && targetConn.deviceType) || '',
                url,
                title: `${winTitleName} · 投屏`,
              });
            } else {
              openInBrowser = true;
            }
          }
        }
        broadcastFeatures();
        sendJson(res, 200, {
          ok: true,
          engine,
          engines,
          mirrorUrls,
          openInBrowser,
          screenMirror: getCombinedMirrorStatus(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/mirror/reconfigure') {
        const body = await readJsonBody(req);
        const slot = String(body.slot || '').trim() || activeSlot || 'phone';
        const status = await webMirror.reconfigure(slot, {
          quality: body.quality !== undefined ? Number(body.quality) : undefined,
          fps: body.fps !== undefined ? Number(body.fps) : undefined,
          audioOutput: body.audioOutput !== undefined ? (body.audioOutput === 'pc' ? 'pc' : 'phone') : undefined,
        });
        broadcastFeatures();
        sendJson(res, 200, { ok: true, screenMirror: getCombinedMirrorStatus(), webMirror: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/mirror/screen-off') {
        const body = await readJsonBody(req);
        const slot = String(body.slot || '').trim() || activeSlot || 'phone';
        const status = await webMirror.setScreenOff(slot, Boolean(body.enabled));
        broadcastFeatures();
        sendJson(res, 200, { ok: true, screenMirror: getCombinedMirrorStatus(), webMirror: status });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/mirror/apps') {
        const slot = String(urlObj.searchParams.get('slot') || '').trim() || activeSlot || 'phone';
        const result = await webMirror.listLaunchableApps(slot, { adbManager });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/mirror/subwindow/open') {
        const body = await readJsonBody(req);
        const slot = String(body.slot || '').trim() || activeSlot || 'phone';
        const packageName = String(body.packageName || '').trim();
        const appName = String(body.appName || '').trim();
        const onLog = (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'MIRROR', message });
        const sub = await webMirror.openSubWindow(slot, {
          packageName,
          appName,
          adbManager,
          onLog,
          onStateChange: broadcastFeatures,
          onSubWindowClosed: (subSlot) => {
            if (onCloseMirrorWindow) onCloseMirrorWindow(subSlot);
            broadcastFeatures();
          },
        });
        const url = `/mirror.html?slot=${encodeURIComponent(sub.slot)}&sub=1&appName=${encodeURIComponent(sub.appName || '')}`;
        let openInBrowser = false;
        if (onOpenMirrorWindow) {
          onOpenMirrorWindow({
            slot: sub.slot,
            parentSlot: slot,
            isSubWindow: true,
            deviceType: 'phone',
            url,
            title: sub.appName || sub.packageName || '应用窗口',
          });
        } else {
          openInBrowser = true;
        }
        broadcastFeatures();
        sendJson(res, 200, {
          ok: true,
          ...sub,
          url,
          openInBrowser,
          screenMirror: getCombinedMirrorStatus(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/adb/wireless-pair') {
        const body = await readJsonBody(req);
        const result = await adbManager.pairWireless(body.ip, body.port, body.code);
        pushLog({ time: new Date().toISOString(), level: 'info', tag: 'ADB', message: `无线 ADB 配对成功: ${body.ip}:${body.port}` });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/adb/wireless-connect') {
        const body = await readJsonBody(req);
        const result = await adbManager.connectWireless(body.ip, body.port);
        const devices = await adbManager.listDevices().catch(() => lastUsbDevices);
        applyAdbDevices(devices);
        pushLog({ time: new Date().toISOString(), level: 'info', tag: 'ADB', message: `无线 ADB 已连接: ${result.serial}` });
        sendJson(res, 200, { ...result, devices, connections: getConnectionsPayload() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/adb/wireless-disconnect') {
        const body = await readJsonBody(req);
        const slot = String(body.slot || '').trim();
        const binding = slot ? adbBindings.get(slot) : null;
        const target = String(body.serial || '').trim()
          || (body.ip ? `${String(body.ip).trim()}:${Number(body.port) || 5555}` : '')
          || (binding && binding.wirelessSerial)
          || '';
        if (!target) {
          throw new Error('当前设备未连接无线 ADB');
        }
        const result = await adbManager.disconnectWireless(target);
        if (slot && adbPrefs.get(slot)?.mode === 'wireless') {
          adbPrefs.delete(slot);
        }
        const devices = await adbManager.listDevices().catch(() => lastUsbDevices);
        applyAdbDevices(devices);
        pushLog({ time: new Date().toISOString(), level: 'info', tag: 'ADB', message: `无线 ADB 已断开: ${result.serial}` });
        sendJson(res, 200, { ...result, devices, connections: getConnectionsPayload() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/adb/tcpip') {
        const body = await readJsonBody(req);
        const result = await adbManager.enableTcpip(body.serial, body.port || 5555);
        pushLog({ time: new Date().toISOString(), level: 'info', tag: 'ADB', message: `已开启设备 TCP/IP ADB (${body.serial}:${result.port})` });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/adb/transport') {
        const body = await readJsonBody(req);
        const slot = String(body.slot || '').trim() || activeSlot || 'phone';
        const target = registry.get(slot);
        if (!target) {
          sendJson(res, 404, { ok: false, error: `未知设备通道: ${slot}` });
          return;
        }
        const mode = body.transport === 'wireless' ? 'wireless' : 'auto';
        if (mode === 'wireless') {
          let binding = adbBindings.get(slot);
          if (!binding || !binding.wirelessSerial) {
            if (target.ip) {
              try {
                await adbManager.connectWireless(target.ip, 5555);
              } catch (err) {
                pushLog({
                  time: new Date().toISOString(),
                  level: 'warn',
                  tag: 'ADB',
                  message: `${slot} 无线 ADB 自动连接失败: ${err.message}`,
                });
              }
            }
            await refreshAdbDevices({ quick: false });
            binding = adbBindings.get(slot);
          }
          if (!binding || !binding.wirelessSerial) {
            sendJson(res, 409, {
              ok: false,
              error: '未找到该设备可用的无线 ADB 连接，请先在连接中心完成无线调试配对',
            });
            return;
          }
          adbPrefs.set(slot, { mode: 'wireless', hardwareId: (binding && binding.hardwareId) || '' });
        } else {
          adbPrefs.delete(slot);
        }
        // Apply the choice to the current device list immediately, then refresh from adb.
        applyAdbDevices(lastUsbDevices);
        await refreshAdbDevices({ quick: false });
        sendJson(res, 200, {
          ok: true,
          adb: adbBindings.get(slot) || null,
          usbDevices: lastUsbDevices,
          connections: getConnectionsPayload(),
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/clipboard/status') {
        sendJson(res, 200, { ok: true, clipboard: clipboardSync.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/clipboard/toggle') {
        const body = await readJsonBody(req);
        const slot = String(body.slot || '').trim() || activeSlot || 'phone';
        const status = clipboardSync.setSlotEnabled(slot, Boolean(body.enabled));
        sendJson(res, 200, { ok: true, clipboard: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/clipboard/push') {
        const body = await readJsonBody(req);
        const result = clipboardSync.pushNow(body.slot || 'both', body.text || '');
        sendJson(res, 200, { ok: true, ...result, clipboard: clipboardSync.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/mirror/stop') {
        const body = await readJsonBody(req);
        const stopSlot = body.slot || 'all';
        webMirror.stop(stopSlot);
        screenMirror.stop(stopSlot);
        if (onCloseMirrorWindow) onCloseMirrorWindow(stopSlot);
        broadcastFeatures();
        sendJson(res, 200, { ok: true, screenMirror: getCombinedMirrorStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/extscreen/start') {
        const body = await readJsonBody(req);
        const requestedSlot = body.slot || '';
        const direction = body.direction !== undefined ? Number(body.direction) : 90;
        const isClone = Boolean(body.isClone);
        const ipcPort = callbackServer.port || 9199;
        const onLog = (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'EXTSCR', message });
        if (requestedSlot === 'both' || requestedSlot === 'all') {
          const targets = registry
            .entries()
            .filter(([, c]) => c && c.status === 'connected' && c.mode !== 'adb')
            .map(([s]) => s);
          if (!targets.length) throw new Error('请先连接至少一台支持扩展屏的 vivo 平板或手机后再开启屏幕扩展');
          for (const s of targets) {
            pcMode.stop(s, 'switch-display');
            await extScreen.start(registry.get(s), {
              slot: s,
              direction,
              isClone,
              ipcPort,
              vivoesBridge,
              onLog,
              onStateChange: broadcastFeatures,
            });
          }
          broadcastFeatures();
          sendJson(res, 200, { ok: true, extScreen: extScreen.getStatus() });
          return;
        }
        const padConn = registry.get('pad');
        const fallbackSlot = padConn && padConn.status === 'connected' && padConn.mode !== 'adb' ? 'pad' : activeSlot;
        const targetSlot = requestedSlot && registry.has(requestedSlot) ? requestedSlot : fallbackSlot;
        pcMode.stop(targetSlot, 'switch-display');
        const targetConn = getTargetConnector(targetSlot);
        if (targetConn && targetConn.mode === 'adb') {
          throw new Error('通用 ADB 设备暂不支持扩展屏（需 vivo 办公套件 10380 协议）');
        }
        const status = await extScreen.start(targetConn, {
          slot: targetSlot,
          direction,
          isClone,
          ipcPort,
          vivoesBridge,
          onLog,
          onStateChange: broadcastFeatures,
        });
        broadcastFeatures();
        sendJson(res, 200, { ok: true, extScreen: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/extscreen/stop') {
        const body = await readJsonBody(req);
        const stopSlot = body.slot || 'all';
        extScreen.stop(stopSlot);
        webExtScreen.stop(stopSlot);
        broadcastFeatures();
        sendJson(res, 200, { ok: true, extScreen: getCombinedExtScreenStatus() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/extscreen/web/status') {
        sendJson(res, 200, { ok: true, webExtScreen: webExtScreen.getStatus(), extScreen: getCombinedExtScreenStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/extscreen/web/start') {
        const body = await readJsonBody(req);
        const slot = String((body && body.slot) || activeSlot || 'pad').trim();
        const targetConn = getTargetConnector(slot);
        const binding = adbBindings.get(slot);
        const adbSerial = String((body && body.adbSerial) || (binding && binding.serial) || (targetConn && targetConn.serial) || '').trim();
        const addr = server.address();
        const portNum = (addr && typeof addr === 'object' && addr.port) ? addr.port : 18380;
        pcMode.stop(slot, 'switch-display');
        await webExtScreen.start(slot, {
          connector: targetConn,
          adbManager,
          adbSerial,
          serverPort: portNum,
          localIps: getLocalIpv4s(),
          sourceId: (body && body.sourceId) || '',
          sourceName: (body && body.sourceName) || '桌面扩展屏',
          width: Number((body && body.width) || 1920),
          height: Number((body && body.height) || 1080),
          fps: Number((body && body.fps) || 60),
          bitrate: Number((body && body.bitrate) || 8000000),
          allowTouch: Boolean(body && body.allowTouch),
          autoOpenBrowserOnDevice: body && body.autoOpenBrowserOnDevice !== undefined ? Boolean(body.autoOpenBrowserOnDevice) : true,
        });
        broadcastFeatures();
        sendJson(res, 200, { ok: true, webExtScreen: webExtScreen.getStatus(), extScreen: getCombinedExtScreenStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/extscreen/web/stop') {
        const body = await readJsonBody(req);
        webExtScreen.stop((body && body.slot) || 'all');
        broadcastFeatures();
        sendJson(res, 200, { ok: true, webExtScreen: webExtScreen.getStatus(), extScreen: getCombinedExtScreenStatus() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/keymouse/status') {
        sendJson(res, 200, { ok: true, keyMouse: keyMouse.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/keymouse/start') {
        const body = await readJsonBody(req);
        const slot = String((body && body.slot) || activeSlot || 'phone').trim();
        const kmTarget = registry.get(slot);
        if (kmTarget && kmTarget.mode === 'adb') {
          throw new Error('通用 ADB 设备暂不支持键鼠协同（需 vivo 办公套件 10380 协议）');
        }
        const result = await keyMouse.start(slot, { ipcPort: callbackServer.port || 9199 });
        broadcastFeatures();
        sendJson(res, 200, {
          ok: true,
          started: Boolean(result.ok),
          active: Boolean(result.active),
          showWindow: result.showWindow || '',
          dialog: result.dialog || null,
          keyMouse: result.status || keyMouse.getStatus(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/keymouse/stop') {
        const body = await readJsonBody(req);
        const result = await keyMouse.stop((body && body.slot) || 'all');
        broadcastFeatures();
        sendJson(res, 200, { ok: true, keyMouse: result.status || keyMouse.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/keymouse/dialog-select') {
        const body = await readJsonBody(req);
        const slot = String((body && body.slot) || activeSlot || 'phone').trim();
        const result = await keyMouse.respondDialog(slot, {
          dialogName: (body && body.dialogName) || '',
          userSelect: (body && body.userSelect) || '',
        });
        broadcastFeatures();
        sendJson(res, 200, {
          ok: true,
          started: Boolean(result.ok),
          active: Boolean(result.active),
          cancelled: Boolean(result.cancelled),
          showWindow: result.showWindow || '',
          dialog: result.dialog || null,
          keyMouse: result.status || keyMouse.getStatus(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/keymouse/positions') {
        const body = await readJsonBody(req);
        const kmStatus = keyMouse.updatePositions((body && body.order) || []);
        broadcastFeatures();
        sendJson(res, 200, { ok: true, keyMouse: kmStatus });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/camera/status') {
        if (urlObj.searchParams.get('refreshDriver') === '1') {
          await cameraShare.checkVirtualCameraInstalled({ force: true });
        }
        sendJson(res, 200, { ok: true, cameraShare: cameraShare.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/camera/start') {
        const body = await readJsonBody(req);
        const slot = String((body && body.slot) || '').trim();
        const camTarget = slot ? registry.get(slot) : getTargetConnector(slot);
        if (camTarget && camTarget.mode === 'adb') {
          throw new Error('通用 ADB 设备暂不支持共享摄像头（需 vivo 办公套件 10380 协议）');
        }
        const status = await cameraShare.start(slot, {
          from: (body && body.from) || undefined,
          timeoutMs: Number((body && body.timeoutMs) || 15000),
        });
        broadcastFeatures();
        sendJson(res, 200, { ok: true, cameraShare: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/camera/stop') {
        const body = await readJsonBody(req);
        const status = cameraShare.stop((body && body.reason) || 'user');
        broadcastFeatures();
        sendJson(res, 200, { ok: true, cameraShare: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/camera/config') {
        const body = await readJsonBody(req);
        const status = cameraShare.updateConfig(body || {});
        broadcastFeatures();
        sendJson(res, 200, { ok: true, cameraShare: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/camera/state') {
        const body = await readJsonBody(req);
        const stateNum = Number(body && body.state);
        const status = cameraShare.setPaused(stateNum === 0);
        broadcastFeatures();
        sendJson(res, 200, { ok: true, cameraShare: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/camera/enable-phone') {
        const body = await readJsonBody(req);
        const result = cameraShare.requestEnableOnPhone((body && body.slot) || '');
        sendJson(res, 200, { ok: true, ...result, cameraShare: cameraShare.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/camera/install-driver') {
        const check = await cameraShare.installVirtualCameraDriver();
        broadcastFeatures();
        sendJson(res, 200, { ok: true, driver: check, cameraShare: cameraShare.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/camera/uninstall-driver') {
        const check = await cameraShare.uninstallVirtualCameraDriver();
        broadcastFeatures();
        sendJson(res, 200, { ok: true, driver: check, cameraShare: cameraShare.getStatus() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/pcmode/status') {
        sendJson(res, 200, { ok: true, pcMode: pcMode.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/pcmode/start') {
        const body = await readJsonBody(req);
        const slot = String((body && body.slot) || activeSlot || 'phone').trim();
        const targetConn = getTargetConnector(slot);
        if (targetConn && targetConn.mode === 'adb') {
          throw new Error('通用 ADB 设备暂不支持手机端电脑模式（需 vivo 办公套件 10380 协议）');
        }
        const clipSt = clipboardSync.getStatus();
        const clipEnabled =
          clipSt && clipSt.slots && clipSt.slots[slot] ? Boolean(clipSt.slots[slot].enabled) : true;
        const status = await pcMode.start(targetConn, {
          slot,
          quality: body && body.quality !== undefined ? Number(body.quality) : undefined,
          audioOutputDevice: body && body.audioOutputDevice !== undefined ? Number(body.audioOutputDevice) : undefined,
          fileOpenMethod: body && body.fileOpenMethod !== undefined ? Number(body.fileOpenMethod) : undefined,
          clipboardEnabled: clipEnabled,
          timeoutMs: Number((body && body.timeoutMs) || 10000),
        });
        broadcastFeatures();
        sendJson(res, 200, { ok: true, pcMode: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/pcmode/stop') {
        const body = await readJsonBody(req);
        const status = pcMode.stop((body && body.slot) || 'all', (body && body.reason) || 'user');
        broadcastFeatures();
        sendJson(res, 200, { ok: true, pcMode: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/pcmode/settings') {
        const body = await readJsonBody(req);
        const status = pcMode.updateSettings(body || {});
        broadcastFeatures();
        sendJson(res, 200, { ok: true, pcMode: status });
        return;
      }

      // ===== 耳机专区（vivo / iQOO TWS & Headphones GAIA/RFCOMM） =====
      if (req.method === 'GET' && pathname === '/api/tws/status') {
        sendJson(res, 200, { ok: true, tws: vivoTws.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/tws/discover') {
        const result = await vivoTws.discoverDevices();
        sendJson(res, 200, { ...result, tws: vivoTws.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/tws/connect') {
        const body = await readJsonBody(req);
        const status = await vivoTws.connect({
          mac: (body && body.mac) || '',
          name: (body && body.name) || '',
          brand: (body && body.brand) || '',
          demo: Boolean(body && body.demo),
          enableLocalService: Boolean(body && body.enableLocalService),
        });
        sendJson(res, 200, { ok: true, tws: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/tws/disconnect') {
        const status = vivoTws.disconnect();
        sendJson(res, 200, { ok: true, tws: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/tws/refresh') {
        const status = vivoTws.refreshState();
        sendJson(res, 200, { ok: true, tws: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/tws/noise') {
        const body = await readJsonBody(req);
        let status;
        if (body && body.level !== undefined && body.level !== null && body.mode === undefined) {
          status = vivoTws.setNoiseLevel(Number(body.level));
        } else if (body && body.level !== undefined && body.level !== null && Number(body.mode) === 0) {
          status = vivoTws.setNoiseLevel(Number(body.level));
        } else {
          status = vivoTws.setNoiseMode(Number(body && body.mode));
        }
        sendJson(res, 200, { ok: true, tws: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/tws/eq') {
        const body = await readJsonBody(req);
        const status = vivoTws.setEq(Number(body && body.code));
        sendJson(res, 200, { ok: true, tws: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/tws/spatial') {
        const body = await readJsonBody(req);
        const status = vivoTws.setSpatial(Boolean(body && body.enabled));
        sendJson(res, 200, { ok: true, tws: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/tws/game') {
        const body = await readJsonBody(req);
        const status = vivoTws.setGameMode(Boolean(body && body.enabled));
        sendJson(res, 200, { ok: true, tws: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/tws/wear-detection') {
        const body = await readJsonBody(req);
        const status = vivoTws.setWearDetection(Boolean(body && body.enabled));
        sendJson(res, 200, { ok: true, tws: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/tws/find') {
        const body = await readJsonBody(req);
        const status = vivoTws.setFindDevice(Boolean(body && body.start));
        sendJson(res, 200, { ok: true, tws: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/tws/multipoint') {
        const body = await readJsonBody(req);
        const resMc = await vivoTws.setMultiConnectAction({
          mac: (body && body.mac) || '',
          action: (body && body.action) || 'disconnect',
          isLocal: body && body.isLocal !== undefined ? Boolean(body.isLocal) : undefined,
        });
        sendJson(res, 200, { ok: true, result: resMc, tws: vivoTws.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/tws/local-bt') {
        const body = await readJsonBody(req);
        const action = String((body && body.action) || 'connect').toLowerCase();
        const mac = String((body && body.mac) || '');
        const resBt = action === 'disconnect' ? await vivoTws.disconnectLocalBluetooth(mac) : await vivoTws.connectLocalBluetooth(mac);
        sendJson(res, 200, { ok: true, result: resBt, tws: vivoTws.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fm/auth') {
        const body = await readJsonBody(req);
        const authRes = await fileManager.requestPermission(getTargetConnector(body.slot));
        sendJson(res, 200, { ok: true, ...authRes });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fm/list') {
        const body = await readJsonBody(req);
        const targetConn = getTargetConnector(body.slot);
        const targetSlot =
          String(body.slot || '').trim() ||
          (registry.entries().find(([, c]) => c === targetConn) || [])[0] ||
          activeSlot ||
          'phone';
        let binding = adbBindings.get(targetSlot);
        if ((!binding || !binding.serial) && body.forceRefresh && body.type === 'REQUEST_POSTS_FILELIST') {
          await refreshAdbDevices({ quick: true }).catch(() => {});
          binding = adbBindings.get(targetSlot);
        }
        const adbSerial = (binding && binding.serial) || '';
        const listRes = await fileManager.listFiles(targetConn, {
          ...body,
          adbManager,
          adbSerial,
          triggerMediaScan: Boolean(body.forceRefresh),
        });
        if (listRes.adbFallbackError) {
          pushLog({
            time: new Date().toISOString(),
            level: 'warn',
            tag: 'FM',
            message: `ADB 实时目录读取回退至 10380 媒体库: ${listRes.adbFallbackError}`,
          });
        }
        sendJson(res, 200, { ok: true, ...listRes, adbBound: Boolean(adbSerial) });
        return;
      }

      const resolveSlotAdbSerial = (targetSlot, targetConn) => {
        const binding = adbBindings.get(targetSlot);
        return (binding && binding.serial) || (targetConn && targetConn.serial) || '';
      };

      if (req.method === 'GET' && pathname === '/api/fm/search') {
        const key = urlObj.searchParams.get('key') || '';
        const slot = urlObj.searchParams.get('slot') || activeSlot || 'phone';
        const targetConn = getTargetConnector(slot);
        const searchRes = await fileManager.searchFiles(targetConn, key, 100, {
          adbManager,
          adbSerial: resolveSlotAdbSerial(slot, targetConn),
        });
        sendJson(res, 200, { ok: true, ...searchRes });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fm/mkdir') {
        const body = await readJsonBody(req);
        const targetSlot = body.slot || activeSlot;
        const targetConn = getTargetConnector(targetSlot);
        const data = await fileManager.createDirectory(targetConn, body.path || '', {
          adbManager,
          adbSerial: resolveSlotAdbSerial(targetSlot, targetConn),
        });
        broadcastFmChanged(targetSlot, 'mkdir', { targetDir: body.path || '' });
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fm/rename') {
        const body = await readJsonBody(req);
        const targetSlot = body.slot || activeSlot;
        const targetConn = getTargetConnector(targetSlot);
        const data = await fileManager.renameFile(targetConn, body.oldPath || '', body.newName || '', {
          adbManager,
          adbSerial: resolveSlotAdbSerial(targetSlot, targetConn),
        });
        broadcastFmChanged(targetSlot, 'rename', { oldPath: body.oldPath || '', newName: body.newName || '' });
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fm/delete') {
        const body = await readJsonBody(req);
        const targetSlot = body.slot || activeSlot;
        const targetConn = getTargetConnector(targetSlot);
        const delPaths = Array.isArray(body.paths) ? body.paths : [];
        const data = await fileManager.deleteFiles(targetConn, delPaths, {
          adbManager,
          adbSerial: resolveSlotAdbSerial(targetSlot, targetConn),
        });
        broadcastFmChanged(targetSlot, 'delete', { paths: delPaths });
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/fm/download') {
        const filePath = urlObj.searchParams.get('path') || '';
        const slot = urlObj.searchParams.get('slot') || activeSlot || 'phone';
        const inline = urlObj.searchParams.get('inline') === '1';
        if (!filePath) {
          sendJson(res, 400, { ok: false, error: '缺少 path 参数' });
          return;
        }
        const targetConn = getTargetConnector(slot);
        await fileManager.streamDownload(targetConn, filePath, res, {
          inline,
          rangeHeader: req.headers.range || '',
          adbManager,
          adbSerial: resolveSlotAdbSerial(slot, targetConn),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fm/download-batch') {
        const body = await readJsonBody(req);
        const slot = String((body && body.slot) || activeSlot || 'phone');
        const pathsList = Array.isArray(body && body.paths) ? body.paths.map(String).filter(Boolean) : [];
        const targetConn = getTargetConnector(slot);
        const zipBuf = await fileManager.downloadBatchAsZip(targetConn, pathsList, {
          adbManager,
          adbSerial: resolveSlotAdbSerial(slot, targetConn),
        });
        const rawZipName = String((body && body.zipName) || `vivo-files-${Date.now()}.zip`).replace(/[<>:"/\\|?*\r\n]/g, '_');
        const zipName = rawZipName.toLowerCase().endsWith('.zip') ? rawZipName : `${rawZipName}.zip`;
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`,
          'Content-Length': zipBuf.length,
          'Cache-Control': 'no-store',
        });
        res.end(zipBuf);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fm/save-to-pc') {
        const body = await readJsonBody(req);
        const slot = String((body && body.slot) || activeSlot || 'phone');
        const pathsList = Array.isArray(body && body.paths) ? body.paths.map(String).filter(Boolean) : [];
        if (!pathsList.length) {
          sendJson(res, 400, { ok: false, error: '请选择要保存到电脑的文件或文件夹' });
          return;
        }
        const targetConn = getTargetConnector(slot);
        const serial = resolveSlotAdbSerial(slot, targetConn);
        const { saveDir } = resolvePcReceiveDir(customReceiveDir);
        fs.mkdirSync(saveDir, { recursive: true });
        const savedPaths = [];
        for (const p of pathsList) {
          const baseName = path.posix.basename(String(p));
          const dest = path.join(saveDir, baseName.replace(/[<>:"/\\|?*\r\n]/g, '_') || 'download.bin');
          if (targetConn && targetConn.mode === 'adb' && serial) {
            await adbManager.pullPath(serial, p, dest);
            savedPaths.push(dest);
          } else {
            const buf = await fileManager._fetchSingleFileBuffer10380(targetConn, p);
            fs.writeFileSync(dest, buf);
            savedPaths.push(dest);
          }
        }
        sendJson(res, 200, { ok: true, saveDir, savedPaths });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fm/upload') {
        const targetDir = urlObj.searchParams.get('targetDir') || '/';
        const fileName = urlObj.searchParams.get('fileName') || 'upload.bin';
        const slot = urlObj.searchParams.get('slot') || activeSlot;
        const targetConn = getTargetConnector(slot);
        const buf = await readRawBuffer(req);
        const taskId = crypto.randomUUID().replace(/-/g, '');
        const devName = (targetConn && targetConn.deviceInfo && targetConn.deviceInfo.mobileDeviceName) || slot;
        const uploadRes = await fileManager.uploadFilesWithProgress(targetConn, {
          files: [{ fileName, buffer: buf }],
          targetDir,
          taskId,
          adbManager,
          adbSerial: resolveSlotAdbSerial(slot, targetConn),
          onProgress: (p) => upsertTransferProgress({ ...p, slot, deviceName: devName }),
        });
        broadcastFmChanged(slot, 'upload', { targetDir: uploadRes.targetDir || targetDir, fileNames: [fileName] });
        sendJson(res, 200, { ok: true, ...uploadRes });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fm/drop-send') {
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        const taskId = urlObj.searchParams.get('taskId') || crypto.randomUUID().replace(/-/g, '');

        if (ct.includes('application/json')) {
          const body = await readJsonBody(req);
          const slot = String(body.slot || activeSlot || 'phone');
          const targetConn = getTargetConnector(slot);
          const targetDir = String(body.targetDir || '/Download/vivo办公套件');
          const pathsList = Array.isArray(body.paths) ? body.paths.map(String).filter(Boolean) : [];
          if (!pathsList.length) {
            sendJson(res, 400, { ok: false, error: '缺少本地文件路径列表' });
            return;
          }
          const devName = (targetConn && targetConn.deviceInfo && targetConn.deviceInfo.mobileDeviceName) || slot;
          const filesPayload = pathsList.map((p) => ({
            fileName: path.basename(p),
            filePath: p,
          }));
          const uploadRes = await fileManager.uploadFilesWithProgress(targetConn, {
            files: filesPayload,
            targetDir,
            taskId,
            adbManager,
            adbSerial: resolveSlotAdbSerial(slot, targetConn),
            onProgress: (p) => upsertTransferProgress({ ...p, slot, deviceName: devName }),
          });
          pushLog({
            time: new Date().toISOString(),
            level: 'info',
            tag: 'DROP-SEND',
            message: `已发送 ${uploadRes.fileCount} 个文件至 ${devName} (${uploadRes.targetDir})`,
          });
          broadcastFmChanged(slot, 'drop-send', {
            targetDir: uploadRes.targetDir || targetDir,
            fileNames: filesPayload.map((f) => f.fileName),
          });
          sendJson(res, 200, { ok: true, taskId, ...uploadRes });
          return;
        }

        const slot = urlObj.searchParams.get('slot') || activeSlot || 'phone';
        const targetDir = urlObj.searchParams.get('targetDir') || '/Download/vivo办公套件';
        const fileName = urlObj.searchParams.get('fileName') || 'upload.bin';
        const targetConn = getTargetConnector(slot);
        const devName = (targetConn && targetConn.deviceInfo && targetConn.deviceInfo.mobileDeviceName) || slot;
        const buf = await readRawBuffer(req, 512 * 1024 * 1024);
        const uploadRes = await fileManager.uploadFilesWithProgress(targetConn, {
          files: [{ fileName, buffer: buf }],
          targetDir,
          taskId,
          adbManager,
          adbSerial: resolveSlotAdbSerial(slot, targetConn),
          onProgress: (p) => upsertTransferProgress({ ...p, slot, deviceName: devName }),
        });
        pushLog({
          time: new Date().toISOString(),
          level: 'info',
          tag: 'DROP-SEND',
          message: `已发送 ${fileName} 至 ${devName} (${uploadRes.targetDir})`,
        });
        broadcastFmChanged(slot, 'drop-send', { targetDir: uploadRes.targetDir || targetDir, fileNames: [fileName] });
        sendJson(res, 200, { ok: true, taskId, ...uploadRes });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/fm/receive-config') {
        const resolved = resolvePcReceiveDir(customReceiveDir);
        sendJson(res, 200, { ok: true, customDir: customReceiveDir, ...resolved });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fm/receive-config') {
        const body = await readJsonBody(req);
        const nextDir = String((body && body.saveDir) || '').trim();
        customReceiveDir = nextDir;
        const resolved = resolvePcReceiveDir(customReceiveDir);
        try {
          fs.mkdirSync(resolved.saveDir, { recursive: true });
        } catch (_) {}
        sendJson(res, 200, { ok: true, customDir: customReceiveDir, ...resolved });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fm/open-folder') {
        const body = await readJsonBody(req);
        const targetDir = String((body && body.dirPath) || '').trim() || resolvePcReceiveDir(customReceiveDir).saveDir;
        try {
          fs.mkdirSync(targetDir, { recursive: true });
          const child = spawn('explorer.exe', [targetDir], { detached: true, stdio: 'ignore' });
          child.unref();
          sendJson(res, 200, { ok: true, dirPath: targetDir });
        } catch (err) {
          sendJson(res, 500, { ok: false, error: err && err.message ? err.message : String(err) });
        }
        return;
      }

      // ===== 原子笔记连续互通 API =====
      if (req.method === 'GET' && pathname === '/api/notes/status') {
        sendJson(res, 200, { ok: true, ...notesManager.getStatus(), xiaomiAccount: activeXiaomiNotesClient.getPublicAccount() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/notes/xiaomi/status') {
        sendJson(res, 200, {
          ok: true,
          account: activeXiaomiNotesClient.getPublicAccount(),
          canNativeLogin: Boolean(onOpenXiaomiLoginWindow),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/xiaomi/login') {
        if (!onOpenXiaomiLoginWindow) {
          sendJson(res, 400, { ok: false, error: '当前运行模式不支持内置小米云登录窗口，请在桌面端使用或通过 Cookie 导入' });
          return;
        }
        try {
          const account = await onOpenXiaomiLoginWindow();
          broadcastSse('xiaomi-account', account);
          sendJson(res, 200, { ok: true, account });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err && err.message ? err.message : String(err) });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/xiaomi/cookie-login') {
        const body = await readJsonBody(req);
        try {
          activeXiaomiNotesClient.setSession({
            origin: body.origin || '',
            cookieHeader: body.cookie || '',
          });
          const account = await activeXiaomiNotesClient.verifySession();
          broadcastSse('xiaomi-account', account);
          sendJson(res, 200, { ok: true, account });
        } catch (err) {
          activeXiaomiNotesClient.clearSession();
          sendJson(res, 400, { ok: false, error: err && err.message ? err.message : String(err) });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/xiaomi/logout') {
        activeXiaomiNotesClient.clearSession();
        const account = activeXiaomiNotesClient.getPublicAccount();
        broadcastSse('xiaomi-account', account);
        sendJson(res, 200, { ok: true, account });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/notes/xiaomi-resource') {
        const fileId = urlObj.searchParams.get('fileId') || urlObj.searchParams.get('fileid') || '';
        if (!fileId) {
          sendJson(res, 400, { ok: false, error: '缺少 fileId' });
          return;
        }
        try {
          const item = await activeXiaomiNotesClient.fetchResource(fileId);
          res.writeHead(200, {
            'Content-Type': item.contentType || 'image/jpeg',
            'Content-Length': item.buffer.length,
            'Cache-Control': 'private, max-age=300',
          });
          res.end(item.buffer);
        } catch (err) {
          sendJson(res, 502, { ok: false, error: err && err.message ? err.message : String(err) });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/sync') {
        const data = await notesManager.syncNotesAndBooks({ registry, adbManager, adbBindings });
        sendJson(res, 200, { ok: true, ...data });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/notes/detail') {
        const guid = urlObj.searchParams.get('guid') || '';
        const note = await notesManager.getNoteDetail(guid, { registry, adbManager, adbBindings });
        sendJson(res, 200, { ok: true, note });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/notebook/create') {
        const body = await readJsonBody(req);
        const result = await notesManager.createNoteBook(body.name || '', { registry, adbManager, adbBindings });
        broadcastSse('notes-updated', { action: 'notebook-create', guid: '' });
        sendJson(res, 200, { ok: true, result, notebooks: notesManager.notebooks });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/save') {
        const body = await readJsonBody(req);
        const saved = await notesManager.saveNote(body, { registry, adbManager, adbBindings });
        broadcastSse('notes-updated', { action: 'save', guid: saved.guid || '' });
        sendJson(res, 200, { ok: true, ...saved, notes: notesManager.notes });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/delete') {
        const body = await readJsonBody(req);
        const guids = Array.isArray(body.guids) ? body.guids : [];
        const result = await notesManager.deleteNotes(guids, {}, { registry, adbManager, adbBindings });
        broadcastSse('notes-updated', { action: 'delete', guid: String(guids[0] || '') });
        sendJson(res, 200, { ok: true, result, notes: notesManager.notes });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/send-to-device') {
        const body = await readJsonBody(req);
        const slot = String(body.slot || activeSlot || 'phone');
        const targetConn = getTargetConnector(slot);
        const serial = (adbBindings.get(slot)?.serial) || (targetConn && targetConn.serial) || '';
        if (!serial) {
          sendJson(res, 400, { ok: false, error: '当前设备未连接 ADB，请先在连接中心连接小米/Android 设备' });
          return;
        }
        const sent = await notesManager.sendNoteToXiaomiNotes(adbManager, serial, {
          title: body.title || '',
          html: body.content || '',
          plainText: body.plainText || '',
        });
        sendJson(res, 200, { ok: true, ...sent });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/insert-device-image') {
        const body = await readJsonBody(req);
        const slot = String(body.slot || activeSlot || 'phone');
        const targetConn = getTargetConnector(slot);
        const serial = (adbBindings.get(slot)?.serial) || (targetConn && targetConn.serial) || '';
        if (!serial) {
          sendJson(res, 400, { ok: false, error: '当前设备未连接 ADB，无法读取设备相册图片' });
          return;
        }
        const inserted = await notesManager.cacheDeviceImageForNote(adbManager, serial, String(body.path || ''));
        sendJson(res, 200, { ok: true, ...inserted });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/open-window') {
        const body = await readJsonBody(req);
        const guid = String(body.guid || '');
        const title = String(body.title || '');
        if (typeof onOpenNoteWindow === 'function') {
          onOpenNoteWindow({ guid, title });
          sendJson(res, 200, { ok: true, opened: true, native: true, guid });
          return;
        }
        const url = `/?mode=note-window&guid=${encodeURIComponent(guid)}`;
        sendJson(res, 200, { ok: true, opened: false, native: false, guid, url });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/take-action') {
        const body = await readJsonBody(req);
        const slot = String(body.slot || activeSlot || 'phone');
        const targetConn = getTargetConnector(slot);
        const action = String(body.action || 'takePhoto');
        pushLog({
          time: new Date().toISOString(),
          level: 'info',
          tag: 'NOTE-CONT',
          message: `发起笔记连续互通 (${slot}): ${action}，请在手机/平板上完成操作...`,
        });
        const actionRes = await notesManager.triggerDeviceAction(targetConn, slot, {
          action,
          requestCode: body.requestCode !== undefined ? Number(body.requestCode) : undefined,
          isSave: body.isSave !== undefined ? Boolean(body.isSave) : undefined,
          isContinue: body.isContinue !== undefined ? Boolean(body.isContinue) : undefined,
          timeoutMs: Number(body.timeoutMs) || 180000,
          adbManager,
          adbSerial: (adbBindings.get(slot)?.serial) || (targetConn && targetConn.serial) || '',
        });
        sendJson(res, 200, { ok: true, ...actionRes });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/cancel-action') {
        const body = await readJsonBody(req);
        const slot = String(body.slot || activeSlot || 'phone');
        const targetConn = getTargetConnector(slot);
        const result = notesManager.cancelDeviceAction(targetConn, slot, String(body.action || ''));
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/graffiti-save') {
        const body = await readJsonBody(req);
        const slot = String(body.slot || activeSlot || 'phone');
        const targetConn = getTargetConnector(slot);
        const actionRes = await notesManager.finishGraffitiAction(targetConn, slot, {
          isSave: body.isSave !== false,
          timeoutMs: Number(body.timeoutMs) || 15000,
        });
        sendJson(res, 200, { ok: true, ...actionRes });
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/notes/media/')) {
        const mediaId = pathname.slice('/api/notes/media/'.length);
        const item = notesManager.getCachedMedia(mediaId);
        if (!item) {
          sendJson(res, 404, { ok: false, error: '媒体文件不存在或已过期' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': item.mimeType || 'application/octet-stream',
          'Content-Length': item.buffer.length,
          'Cache-Control': 'no-store',
        });
        res.end(item.buffer);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/notes/cloud-resource') {
        const noteGuid = urlObj.searchParams.get('noteGuid') || '';
        const resGuid = urlObj.searchParams.get('guid') || urlObj.searchParams.get('resGuid') || '';
        const filename = urlObj.searchParams.get('name') || urlObj.searchParams.get('filename') || '';
        try {
          const item = await notesManager.fetchCloudResource({ noteGuid, resGuid, filename });
          const total = item.buffer.length;
          const mime = item.contentType || 'application/octet-stream';
          const rangeHdr = String(req.headers.range || '').trim();
          if (rangeHdr && rangeHdr.startsWith('bytes=') && total > 0) {
            const spec = rangeHdr.slice(6).split(',')[0].trim();
            const parts = spec.split('-');
            let start = parts[0] === '' ? Math.max(0, total - Number(parts[1] || 0)) : Number(parts[0]);
            let end = parts[1] === '' ? total - 1 : Number(parts[1]);
            if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
              res.writeHead(416, { 'Content-Range': `bytes */${total}` });
              res.end();
              return;
            }
            end = Math.min(end, total - 1);
            const slice = item.buffer.subarray(start, end + 1);
            res.writeHead(206, {
              'Content-Type': mime,
              'Accept-Ranges': 'bytes',
              'Content-Range': `bytes ${start}-${end}/${total}`,
              'Content-Length': slice.length,
              'Cache-Control': 'private, max-age=300',
            });
            res.end(slice);
            return;
          }
          res.writeHead(200, {
            'Content-Type': mime,
            'Accept-Ranges': 'bytes',
            'Content-Length': total,
            'Cache-Control': 'private, max-age=300',
          });
          res.end(item.buffer);
        } catch (err) {
          sendJson(res, err.statusCode === 404 ? 404 : 500, { ok: false, error: err.message });
        }
        return;
      }

      if (req.method === 'GET' && pathname === '/api/notes/hdw-pages') {
        const guid = urlObj.searchParams.get('guid') || '';
        const hdw = await notesManager.getHandwritingPages(guid);
        sendJson(res, 200, { ok: true, ...hdw });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/markdown/convert') {
        const body = await readJsonBody(req, 10 * 1024 * 1024);
        const direction = String(body.direction || 'md2html').toLowerCase();
        const raw = String(body.content || '');
        if (direction === 'html2md') {
          const converted = vnoteHtmlToMarkdown(raw, {
            title: body.title || '',
            includeTitle: Boolean(body.includeTitle),
          });
          sendJson(res, 200, {
            ok: true,
            markdown: converted.markdown,
            html: raw,
            attachments: converted.attachments,
          });
          return;
        }
        const html = markdownToVnoteHtml(raw);
        sendJson(res, 200, { ok: true, html, markdown: raw });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/export') {
        const body = await readJsonBody(req, 20 * 1024 * 1024);
        const format = String(body.format || '').toLowerCase();
        const guid = String(body.guid || '');
        const title = String(body.title || '').trim() || '无标题笔记';
        const safeBase = sanitizeExportFileName(title, 'note');
        const isHandwrite = Boolean(body.isHandwrite);
        const updatedAt = body.updatedAt ? String(body.updatedAt) : '';
        let html = String(body.content || '');
        if (isHandwrite && !html.trim() && body.plainText && String(body.plainText).trim() && String(body.plainText).trim() !== '[手写笔记]') {
          html = String(body.plainText)
            .split(/\r?\n/)
            .map((line) => `<p style="text-align:left;"><span style="font-size:16px;">${line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</span></p>`)
            .join('');
        }

        if (format === 'txt') {
          const txt = vnoteHtmlToPlainText(html, { title, includeTitle: true });
          const buf = Buffer.from(txt, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Disposition': buildContentDisposition(`${safeBase}.txt`),
            'Content-Length': buf.length,
            'Cache-Control': 'no-store',
          });
          res.end(buf);
          return;
        }

        if (format === 'md') {
          const converted = vnoteHtmlToMarkdown(html, { title, includeTitle: true });
          const buf = Buffer.from(converted.markdown, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/markdown; charset=utf-8',
            'Content-Disposition': buildContentDisposition(`${safeBase}.md`),
            'Content-Length': buf.length,
            'Cache-Control': 'no-store',
          });
          res.end(buf);
          return;
        }

        if (format === 'md-preview') {
          const converted = vnoteHtmlToMarkdown(html, { title, includeTitle: true });
          const renderedHtml = markdownToVnoteHtml(converted.markdown);
          const attachmentCount = (converted.attachments || []).length + (isHandwrite ? 1 : 0);
          sendJson(res, 200, {
            ok: true,
            title,
            fileName: `${safeBase}.md`,
            zipFileName: `${safeBase}.zip`,
            markdown: converted.markdown,
            renderedHtml,
            attachmentCount,
            hasAttachments: attachmentCount > 0,
          });
          return;
        }

        if (format === 'md-zip') {
          const assets = await collectNoteExportAssets(notesManager, {
            guid,
            html,
            isHandwrite,
            includeNonImages: true,
          });
          const assetMap = new Map();
          for (const a of assets) assetMap.set(a.key, a);
          const converted = vnoteHtmlToMarkdown(html, {
            title,
            includeTitle: true,
            resolveAttachment(blk) {
              const key = `${blk.guid || ''}|${blk.filename || ''}|${blk.src || ''}`;
              const hit = assetMap.get(key);
              if (hit) return { mdPath: hit.zipPath, alt: hit.alt, name: hit.name };
              return null;
            },
          });
          let mdText = converted.markdown;
          if (isHandwrite) {
            const pageAssets = assets.filter((a) => String(a.key || '').startsWith('hdw-page-'));
            if (pageAssets.length) {
              mdText += '\n' + pageAssets.map((p) => `![${p.alt}](${p.zipPath})`).join('\n\n') + '\n';
            }
          }
          const zipBuf = buildNoteMarkdownZipBuffer({
            title: safeBase,
            markdown: mdText,
            attachments: assets,
          });
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Disposition': buildContentDisposition(`${safeBase}.zip`),
            'Content-Length': zipBuf.length,
            'Cache-Control': 'no-store',
          });
          res.end(zipBuf);
          return;
        }

        if (format === 'docx') {
          const assets = await collectNoteExportAssets(notesManager, {
            guid,
            html,
            isHandwrite,
            includeNonImages: false,
          });
          const docxBuf = buildNoteDocxBuffer({
            title,
            html,
            updatedAt,
            images: assets.filter((a) => a.isImage),
          });
          res.writeHead(200, {
            'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'Content-Disposition': buildContentDisposition(`${safeBase}.docx`),
            'Content-Length': docxBuf.length,
            'Cache-Control': 'no-store',
          });
          res.end(docxBuf);
          return;
        }

        sendJson(res, 400, { ok: false, error: `不支持的导出格式: ${format}` });
        return;
      }

      // ===== 日历同步 API =====
      if ((req.method === 'GET' || req.method === 'POST') && pathname === '/api/calendar/sync') {
        const data = await calendarManager.syncAll({ registry, adbManager, adbBindings });
        sendJson(res, 200, { ok: true, ...data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/calendar/event/save') {
        const body = await readJsonBody(req);
        const result = await calendarManager.saveEvent(body, { registry, adbManager, adbBindings });
        sendJson(res, 200, {
          ok: true,
          result,
          calendars: calendarManager.calendars,
          events: calendarManager.events,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/calendar/event/delete') {
        const body = await readJsonBody(req);
        const result = await calendarManager.deleteEvent(body.guid || '', { registry, adbManager, adbBindings });
        sendJson(res, 200, { ok: true, result, events: calendarManager.events });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/calendar/export.ics') {
        const ics = calendarManager.exportIcs();
        res.writeHead(200, {
          'Content-Type': 'text/calendar; charset=utf-8',
          'Content-Disposition': `attachment; filename="vivo-calendar-${Date.now()}.ics"`,
          'Content-Length': Buffer.byteLength(ics, 'utf8'),
        });
        res.end(ics);
        return;
      }

      // ===== 录音机同步 API =====
      if (req.method === 'POST' && pathname === '/api/recorder/sync') {
        const result = await recorderManager.syncAll({ registry, adbManager, adbBindings });
        sendJson(res, 200, { ok: true, ...result, items: recorderManager.getList() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/recorder/list') {
        const category = urlObj.searchParams.get('category') || 'all';
        const source = urlObj.searchParams.get('source') || 'all';
        const slot = urlObj.searchParams.get('slot') || '';
        const items = recorderManager.getList({ category, source, slot });
        sendJson(res, 200, {
          ok: true,
          items,
          cloudCount: recorderManager.cloudRecords.length,
          deviceCount: recorderManager.deviceRecords.length,
          lastSyncAt: recorderManager.lastSyncAt,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/recorder/delete') {
        const body = await readJsonBody(req);
        if (body.source === 'cloud') {
          const result = await recorderManager.deleteCloudRecord(body.localId, body.guid);
          sendJson(res, 200, { ok: true, result });
          return;
        }
        const slot = String(body.slot || activeSlot || 'phone');
        const targetConn = getTargetConnector(slot);
        const adbSerial = (adbBindings.get(slot)?.serial) || (targetConn && targetConn.serial) || '';
        const result = await fileManager.deleteFiles(targetConn, [body.filePath], { adbManager, adbSerial });
        recorderManager.deviceRecords = recorderManager.deviceRecords.filter(
          (r) => !(r.slot === slot && r.filePath === body.filePath)
        );
        sendJson(res, 200, { ok: true, result });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/recorder/open-app') {
        const body = await readJsonBody(req);
        const slot = String(body.slot || activeSlot || 'phone');
        const targetConn = getTargetConnector(slot);
        const adbSerial = (adbBindings.get(slot)?.serial) || (targetConn && targetConn.serial) || '';
        if (!adbSerial) {
          sendJson(res, 400, { ok: false, error: '当前设备未连接 ADB，请先连接小米/Android 设备' });
          return;
        }
        const launched = await adbManager.launchPackage(adbSerial, [
          'com.android.soundrecorder',
          'com.miui.soundrecorder',
          'com.android.bbksoundrecorder',
          'com.vivo.soundrecorder',
        ]);
        sendJson(res, 200, { ok: true, ...launched });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/es/status') {
        const esStatus = await vivoesBridge.queryAdapter();
        sendJson(res, 200, { ok: true, es: esStatus });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/es/scan-preconnect') {
        const devices = await vivoesBridge.scanPreconnect((level, message) => {
          pushLog({ time: new Date().toISOString(), level, tag: 'ES-PRE', message });
        });
        lastEsDevices = devices;
        broadcastSse('es-devices', lastEsDevices);
        sendJson(res, 200, { ok: true, devices });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/es/scan-ssdp') {
        const body = await readJsonBody(req);
        const durationMs = Math.min(Math.max(Number(body.durationMs) || 3500, 1000), 10000);
        const devices = await vivoesBridge.scanSsdp(durationMs, (level, message) => {
          pushLog({ time: new Date().toISOString(), level, tag: 'ES-SSDP', message });
        });
        lastEsDevices = devices;
        sendJson(res, 200, { ok: true, devices });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/es/scan-ble') {
        const body = await readJsonBody(req);
        const durationMs = Math.min(Math.max(Number(body.durationMs) || 4500, 1000), 10000);
        const devices = await vivoesBridge.scanBle(durationMs, (level, message) => {
          pushLog({ time: new Date().toISOString(), level, tag: 'ES-BLE', message });
        });
        lastEsDevices = devices;
        sendJson(res, 200, { ok: true, devices });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/es/connect') {
        const body = await readJsonBody(req);
        if (!body.deviceId || !['es-preconnect', 'es-ssdp', 'es-ble'].includes(body.mode)) {
          sendJson(res, 400, { ok: false, error: '缺少参数 mode (es-preconnect/es-ssdp/es-ble) 或 deviceId' });
          return;
        }
        const cached = lastEsDevices.find((d) => d.deviceId === String(body.deviceId));
        const { slot, connector: targetConn } = resolveSlotAllocation({
          slot: body.slot,
          deviceType: body.deviceType || (cached && cached.deviceType) || '',
          deviceId: String(body.deviceId),
        });
        if (targetConn.status === 'connecting') {
          sendJson(res, 409, {
            ok: false,
            error: `${slot} 通道正在建链中，请等待响应完成（或先断开后再试）`,
          });
          return;
        }
        activeSlot = slot;
        const auth = getActiveAuth();
        let snapshot;
        try {
          snapshot = await targetConn.connect({
            mode: body.mode,
            deviceId: String(body.deviceId),
            deviceType: body.deviceType || (cached && cached.deviceType) || registry.inferBaseType({ slot }),
            connectType: body.connectType !== undefined ? String(body.connectType) : ((cached && cached.connectType) || ''),
            isConnected: body.isConnected !== undefined ? Boolean(body.isConnected) : (cached ? cached.isConnected : true),
            openid: auth.openid || (cached && cached.raw && cached.raw.openId) || '',
            pcLoginAccount: auth.pcLoginAccount || (cached && cached.account) || '',
            vivoesBridge,
            preferredScheme: body.scheme || 'auto',
            token: body.token || '',
          });
        } catch (err) {
          await releaseFailedSlot(slot, targetConn);
          throw err;
        }
        sendJson(res, 200, { ok: true, slot, connection: snapshot });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/usb/devices') {
        const devices = await adbManager.listDevices();
        applyAdbDevices(devices);
        pushLog({
          time: new Date().toISOString(),
          level: 'info',
          tag: 'ADB',
          message: `刷新 USB 设备完成，发现 ${devices.length} 台设备`,
        });
        sendJson(res, 200, { ok: true, adbPath: adbManager.adbPath, devices, connections: getConnectionsPayload() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/adb/connect') {
        const body = await readJsonBody(req);
        let serial = String(body.serial || '').trim();
        if (!serial && body.ip) {
          const wlRes = await adbManager.connectWireless(body.ip, body.port || 5555);
          serial = wlRes.serial;
        }
        if (!serial) {
          sendJson(res, 400, { ok: false, error: '缺少参数 serial 或 ip' });
          return;
        }
        let cached = lastUsbDevices.find((d) => d.serial === serial) || null;
        if (!cached) {
          const devices = await adbManager.listDevices().catch(() => []);
          if (devices.length) applyAdbDevices(devices);
          cached = devices.find((d) => d.serial === serial) || null;
        }
        let queriedInfo = null;
        if (typeof adbManager.queryDeviceInfo === 'function') {
          queriedInfo = await adbManager.queryDeviceInfo(serial, cached);
          const idx = lastUsbDevices.findIndex((d) => d.serial === serial);
          if (idx >= 0) {
            lastUsbDevices[idx] = {
              ...lastUsbDevices[idx],
              model: queriedInfo.mobileDeviceName || lastUsbDevices[idx].model,
              rawModel: queriedInfo.product || lastUsbDevices[idx].rawModel,
              brand: queriedInfo.brand || lastUsbDevices[idx].brand,
              brandLabel: queriedInfo.brandLabel || lastUsbDevices[idx].brandLabel,
              deviceType: queriedInfo.deviceType || lastUsbDevices[idx].deviceType,
              hardwareId: queriedInfo.hardwareId || lastUsbDevices[idx].hardwareId,
              androidVersion: queriedInfo.androidVersion || lastUsbDevices[idx].androidVersion,
              sdkVer: queriedInfo.sdkVer || lastUsbDevices[idx].sdkVer,
              _enriched: true,
            };
          }
        }
        const { slot, connector: targetConn } = resolveSlotAllocation({
          slot: body.slot,
          deviceType: body.deviceType || (queriedInfo && queriedInfo.deviceType) || (cached && cached.deviceType) || '',
          serial,
          deviceId: (queriedInfo && queriedInfo.hardwareId) || (cached && cached.hardwareId) || serial,
          hardwareId: (queriedInfo && queriedInfo.hardwareId) || (cached && cached.hardwareId) || '',
          product: (queriedInfo && (queriedInfo.product || queriedInfo.mobileDeviceName)) || (cached && cached.model) || '',
        });
        activeSlot = slot;
        let snapshot;
        try {
          snapshot = await targetConn.connect({
            mode: 'adb',
            serial,
            deviceType: body.deviceType || (queriedInfo && queriedInfo.deviceType) || (cached && cached.deviceType) || registry.inferBaseType({ slot }),
            adbManager,
            deviceHint: cached,
            preQueriedDeviceInfo: queriedInfo,
          });
        } catch (err) {
          await releaseFailedSlot(slot, targetConn);
          throw err;
        }
        if (lastUsbDevices.length) {
          applyAdbDevices(lastUsbDevices);
        }
        sendJson(res, 200, { ok: true, slot, connection: snapshot, connections: getConnectionsPayload() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/usb/connect') {
        const body = await readJsonBody(req);
        if (!body.serial) {
          sendJson(res, 400, { ok: false, error: '缺少参数 serial' });
          return;
        }
        const serialStr = String(body.serial);
        const cached = lastUsbDevices.find((d) => d.serial === serialStr) || null;
        const useGenericAdb =
          body.mode === 'adb' || (cached && cached.pcsuiteInstalled === false && body.mode !== 'usb');
        let queriedInfo = null;
        if (useGenericAdb && typeof adbManager.queryDeviceInfo === 'function') {
          queriedInfo = await adbManager.queryDeviceInfo(serialStr, cached);
          const idx = lastUsbDevices.findIndex((d) => d.serial === serialStr);
          if (idx >= 0) {
            lastUsbDevices[idx] = {
              ...lastUsbDevices[idx],
              model: queriedInfo.mobileDeviceName || lastUsbDevices[idx].model,
              rawModel: queriedInfo.product || lastUsbDevices[idx].rawModel,
              brand: queriedInfo.brand || lastUsbDevices[idx].brand,
              brandLabel: queriedInfo.brandLabel || lastUsbDevices[idx].brandLabel,
              deviceType: queriedInfo.deviceType || lastUsbDevices[idx].deviceType,
              hardwareId: queriedInfo.hardwareId || lastUsbDevices[idx].hardwareId,
              androidVersion: queriedInfo.androidVersion || lastUsbDevices[idx].androidVersion,
              sdkVer: queriedInfo.sdkVer || lastUsbDevices[idx].sdkVer,
              _enriched: true,
            };
          }
        }
        const { slot, connector: targetConn } = resolveSlotAllocation({
          slot: body.slot,
          deviceType: body.deviceType || (queriedInfo && queriedInfo.deviceType) || (cached && cached.deviceType) || '',
          serial: serialStr,
          deviceId: (queriedInfo && queriedInfo.hardwareId) || (cached && cached.hardwareId) || serialStr,
          hardwareId: (queriedInfo && queriedInfo.hardwareId) || (cached && cached.hardwareId) || '',
          product: (queriedInfo && (queriedInfo.product || queriedInfo.mobileDeviceName)) || (cached && cached.model) || '',
        });
        activeSlot = slot;
        const auth = getActiveAuth();
        let snapshot;
        try {
          snapshot = await targetConn.connect(
            useGenericAdb
              ? {
                  mode: 'adb',
                  serial: serialStr,
                  deviceType: body.deviceType || (queriedInfo && queriedInfo.deviceType) || (cached && cached.deviceType) || registry.inferBaseType({ slot }),
                  adbManager,
                  deviceHint: cached,
                  preQueriedDeviceInfo: queriedInfo,
                }
              : {
                  mode: 'usb',
                  serial: serialStr,
                  deviceType: body.deviceType || registry.inferBaseType({ slot }),
                  openid: auth.openid,
                  pcLoginAccount: auth.pcLoginAccount,
                  adbManager,
                  preferredScheme: body.scheme || 'auto',
                  token: body.token || '',
                }
          );
        } catch (err) {
          await releaseFailedSlot(slot, targetConn);
          throw err;
        }
        if (lastUsbDevices.length) {
          applyAdbDevices(lastUsbDevices);
        }
        sendJson(res, 200, { ok: true, slot, connection: snapshot, connections: getConnectionsPayload() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/lan/scan') {
        const body = await readJsonBody(req);
        const durationMs = Math.min(Math.max(Number(body.durationMs) || 3500, 1000), 10000);
        lastLanDevices = [];
        const devices = await ssdpScanner.scan({
          durationMs,
          pcDeviceId: connectors.phone.pcDeviceId,
          onLog: (level, message) => {
            pushLog({
              time: new Date().toISOString(),
              level,
              tag: 'SSDP',
              message: message.replace(/^\[SSDP\]\s*/, ''),
            });
          },
        });
        lastLanDevices = devices;
        sendJson(res, 200, { ok: true, devices, localIps: getLocalIpv4s() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/lan/devices') {
        sendJson(res, 200, { ok: true, devices: lastLanDevices });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/lan/connect') {
        const body = await readJsonBody(req);
        if (!body.ip) {
          sendJson(res, 400, { ok: false, error: '请输入手机/平板 IP 地址' });
          return;
        }
        const { slot, connector: targetConn } = resolveSlotAllocation({
          slot: body.slot,
          deviceType: body.deviceType,
          ip: body.ip,
          port: Number(body.port) || 10380,
        });
        activeSlot = slot;
        const auth = getActiveAuth();
        let snapshot;
        try {
          snapshot = await targetConn.connect({
            mode: 'lan',
            ip: String(body.ip).trim(),
            port: Number(body.port) || 10380,
            deviceType: body.deviceType || registry.inferBaseType({ slot }),
            openid: auth.openid,
            pcLoginAccount: auth.pcLoginAccount,
            token: body.token || '',
            preferredScheme: body.scheme || 'auto',
          });
        } catch (err) {
          await releaseFailedSlot(slot, targetConn);
          throw err;
        }
        sendJson(res, 200, { ok: true, slot, connection: snapshot });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/disconnect') {
        const body = await readJsonBody(req);
        const markManualDisconnect = (connObj) => {
          if (!connObj) return;
          const d = connObj.deviceInfo || {};
          const matched = savedDevices.findMatching({
            hardwareId: connObj.hardwareId || d.hardwareId || '',
            deviceId: connObj.connectedDeviceId || d.phoneBleId || '',
            serial: connObj.serial || '',
            ip: connObj.ip || d.wlanIp || '',
          });
          if (matched && matched.id) manualDisconnectedIds.add(matched.id);
        };
        if (body.slot === 'all') {
          for (const c of registry.values()) {
            if (c && c.status === 'connected') markManualDisconnect(c);
          }
          await Promise.all(registry.values().map((c) => c.disconnect(false)));
          for (const key of registry.keys()) {
            registry.removeExtraSlot(key);
          }
          if (!registry.has(activeSlot)) activeSlot = 'phone';
          broadcastConnections();
          sendJson(res, 200, { ok: true, connections: getConnectionsPayload(), connection: getActiveConnector().getSnapshot() });
          return;
        }
        const targetSlot = body.slot || activeSlot;
        const targetConn = getTargetConnector(targetSlot);
        if (targetConn && targetConn.status === 'connected') markManualDisconnect(targetConn);
        const snapBefore = targetConn ? targetConn.getSnapshot() : { status: 'disconnected' };
        if (targetConn) {
          await targetConn.disconnect(false);
          registry.removeExtraSlot(targetSlot);
        }
        if (!registry.has(activeSlot)) {
          const nextConnected = registry.entries().find(([, c]) => c && c.status === 'connected');
          activeSlot = nextConnected ? nextConnected[0] : 'phone';
        }
        broadcastConnections();
        sendJson(res, 200, {
          ok: true,
          connections: getConnectionsPayload(),
          connection: (targetConn ? targetConn.getSnapshot() : snapBefore),
        });
        return;
      }

      const connectSavedViaAdbSerial = async (serialStr, hintDevice = null, preferredType = '') => {
        const queriedInfo = typeof adbManager.queryDeviceInfo === 'function'
          ? await adbManager.queryDeviceInfo(serialStr, hintDevice)
          : null;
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
      };

      const quickConnectSavedDevice = async (savedId, { fastOnly = false } = {}) => {
        const entry = savedDevices.get(savedId);
        if (!entry) throw new Error('未找到该历史设备记录');
        manualDisconnectedIds.delete(entry.id);

        for (const [s, conn] of registry.entries()) {
          if (!conn || conn.status !== 'connected') continue;
          const d = conn.deviceInfo || {};
          const matchHw = entry.hardwareId && (conn.hardwareId === entry.hardwareId || d.hardwareId === entry.hardwareId);
          const matchId = entry.deviceId && (conn.connectedDeviceId === entry.deviceId || d.phoneBleId === entry.deviceId);
          const matchUsb = entry.usbSerial && conn.serial === entry.usbSerial;
          const matchWl = entry.wirelessSerial && conn.serial === entry.wirelessSerial;
          const matchIp = entry.lanIp && conn.ip === entry.lanIp && conn.mode !== 'adb';
          if (matchHw || matchId || matchUsb || matchWl || matchIp) {
            activeSlot = s;
            broadcastConnections();
            return {
              ok: true,
              alreadyConnected: true,
              slot: s,
              connection: conn.getSnapshot(),
              strategy: 'already-connected',
            };
          }
        }

        const devices = await adbManager.listDevices().catch(() => lastUsbDevices);
        if (Array.isArray(devices) && devices.length) {
          applyAdbDevices(devices);
        }
        const online = (devices || []).filter((d) => d && d.state === 'device');

        // 1. Live wired USB
        const usbDev = online.find(
          (d) => d.transport === 'usb' && ((entry.hardwareId && d.hardwareId === entry.hardwareId) || (entry.usbSerial && d.serial === entry.usbSerial))
        );
        if (usbDev) {
          if (entry.lastMode === 'usb' && entry.pcsuiteInstalled === true) {
            const { slot, connector: targetConn } = resolveSlotAllocation({
              deviceType: entry.deviceType || usbDev.deviceType,
              serial: usbDev.serial,
              deviceId: usbDev.hardwareId || usbDev.serial,
              hardwareId: usbDev.hardwareId || '',
              product: usbDev.model || entry.product || '',
            });
            activeSlot = slot;
            const auth = getActiveAuth();
            try {
              const snap = await targetConn.connect({
                mode: 'usb',
                serial: usbDev.serial,
                deviceType: entry.deviceType || usbDev.deviceType || registry.inferBaseType({ slot }),
                openid: auth.openid,
                pcLoginAccount: auth.pcLoginAccount,
                adbManager,
                preferredScheme: 'auto',
              });
              return { ok: true, slot, connection: snap, strategy: 'usb-10380' };
            } catch (_) {
              await releaseFailedSlot(slot, targetConn);
            }
          }
          const r = await connectSavedViaAdbSerial(usbDev.serial, usbDev, entry.deviceType);
          return { ok: true, ...r, strategy: 'adb-usb' };
        }

        // 2. Live online wireless ADB
        const wlDev = online.find(
          (d) => d.transport === 'wireless' && ((entry.hardwareId && d.hardwareId === entry.hardwareId) || (entry.wirelessSerial && d.serial === entry.wirelessSerial))
        );
        if (wlDev) {
          const r = await connectSavedViaAdbSerial(wlDev.serial, wlDev, entry.deviceType);
          return { ok: true, ...r, strategy: 'adb-wireless-online' };
        }

        // 3. Android 11+ mDNS wireless debugging auto-discovery (handles dynamic ports)
        if (typeof adbManager.listMdnsConnectServices === 'function') {
          const mdnsList = await adbManager.listMdnsConnectServices().catch(() => []);
          const sortedMdns = mdnsList.slice().sort((a, b) => {
            const aMatch = entry.wlanIp && a.ip === entry.wlanIp ? 0 : 1;
            const bMatch = entry.wlanIp && b.ip === entry.wlanIp ? 0 : 1;
            return aMatch - bMatch;
          });
          for (const svc of sortedMdns.slice(0, 4)) {
            try {
              await adbManager.connectWireless(svc.ip, svc.port);
              const qInfo = await adbManager.queryDeviceInfo(svc.serial, { model: entry.name, deviceType: entry.deviceType }).catch(() => null);
              const matched = qInfo && (
                (entry.hardwareId && qInfo.hardwareId && qInfo.hardwareId === entry.hardwareId) ||
                (!entry.hardwareId && entry.wlanIp && svc.ip === entry.wlanIp)
              );
              if (matched) {
                const r = await connectSavedViaAdbSerial(svc.serial, qInfo, entry.deviceType);
                return { ok: true, ...r, strategy: 'adb-mdns' };
              }
              if (qInfo && entry.hardwareId && qInfo.hardwareId && qInfo.hardwareId !== entry.hardwareId) {
                await adbManager.disconnectWireless(svc.serial).catch(() => {});
              }
            } catch (_) {
              // ignore unreachable mDNS endpoint
            }
          }
        }

        // 4. Saved wireless serial or <wlanIp>:5555
        const wlCandidates = [];
        if (entry.wirelessSerial && /:\d+$/.test(entry.wirelessSerial)) wlCandidates.push(entry.wirelessSerial);
        if (entry.wlanIp) {
          const p5555 = `${entry.wlanIp}:5555`;
          if (!wlCandidates.includes(p5555)) wlCandidates.push(p5555);
        }
        for (const cand of wlCandidates) {
          const parts = cand.split(':');
          const cPort = Number(parts.pop()) || 5555;
          const cIp = parts.join(':');
          if (!cIp) continue;
          try {
            const wlRes = await adbManager.connectWireless(cIp, cPort);
            const qInfo = await adbManager.queryDeviceInfo(wlRes.serial, { model: entry.name, deviceType: entry.deviceType }).catch(() => null);
            if (qInfo && entry.hardwareId && qInfo.hardwareId && qInfo.hardwareId !== entry.hardwareId) {
              await adbManager.disconnectWireless(wlRes.serial).catch(() => {});
              continue;
            }
            const r = await connectSavedViaAdbSerial(wlRes.serial, qInfo, entry.deviceType);
            return { ok: true, ...r, strategy: 'adb-wireless' };
          } catch (_) {
            // continue to next candidate
          }
        }

        // 5. vivo ES PreConnect / Direct LAN 10380
        if (!fastOnly && entry.deviceId && vivoesBridge) {
          try {
            const esSt = await vivoesBridge.queryAdapter();
            if (esSt && esSt.available) {
              const { slot, connector: targetConn } = resolveSlotAllocation({
                deviceType: entry.deviceType,
                deviceId: entry.deviceId,
                product: entry.product || entry.name,
              });
              activeSlot = slot;
              const auth = getActiveAuth();
              try {
                const snap = await targetConn.connect({
                  mode: 'es-preconnect',
                  deviceId: entry.deviceId,
                  deviceType: entry.deviceType || registry.inferBaseType({ slot }),
                  openid: auth.openid,
                  pcLoginAccount: auth.pcLoginAccount,
                  vivoesBridge,
                  preferredScheme: 'auto',
                });
                return { ok: true, slot, connection: snap, strategy: 'es-preconnect' };
              } catch (_) {
                await releaseFailedSlot(slot, targetConn);
              }
            }
          } catch (_) {}
        }

        if (!fastOnly && entry.lanIp && ['lan', 'passive', 'es-ssdp', 'es-ble'].includes(entry.lastMode)) {
          const { slot, connector: targetConn } = resolveSlotAllocation({
            deviceType: entry.deviceType,
            deviceId: entry.deviceId,
            ip: entry.lanIp,
            port: entry.lanPort || 10380,
          });
          activeSlot = slot;
          const auth = getActiveAuth();
          try {
            const snap = await targetConn.connect({
              mode: 'lan',
              ip: entry.lanIp,
              port: entry.lanPort || 10380,
              deviceType: entry.deviceType || registry.inferBaseType({ slot }),
              openid: auth.openid,
              pcLoginAccount: auth.pcLoginAccount,
              preferredScheme: 'auto',
            });
            return { ok: true, slot, connection: snap, strategy: 'lan' };
          } catch (_) {
            await releaseFailedSlot(slot, targetConn);
          }
        }

        throw new Error(
          `无法快捷连接「${entry.name}」：设备未插 USB 数据线且无线通道未响应。请插入数据线，或在手机「开发者选项 → 无线调试」打开开关（若手机重启过，5555 端口需插线重开一次）。`
        );
      };

      if (req.method === 'GET' && pathname === '/api/devices/saved') {
        sendJson(res, 200, { ok: true, devices: savedDevices.list() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/devices/saved/update') {
        const body = await readJsonBody(req);
        const updated = savedDevices.update(body && body.id, body || {});
        if (!updated) {
          sendJson(res, 404, { ok: false, error: '未找到该历史设备记录' });
          return;
        }
        const list = savedDevices.list();
        broadcastSse('saved-devices', list);
        sendJson(res, 200, { ok: true, device: updated, devices: list });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/devices/saved/delete') {
        const body = await readJsonBody(req);
        const removed = savedDevices.remove(body && body.id);
        const list = savedDevices.list();
        broadcastSse('saved-devices', list);
        sendJson(res, 200, { ok: true, deleted: removed, devices: list });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/devices/quick-connect') {
        const body = await readJsonBody(req);
        if (body && body.all) {
          const list = savedDevices.list();
          const results = [];
          for (const item of list) {
            try {
              const r = await quickConnectSavedDevice(item.id, { fastOnly: false });
              results.push({ id: item.id, name: item.name, ...r });
            } catch (err) {
              results.push({ id: item.id, name: item.name, ok: false, error: err.message });
            }
          }
          sendJson(res, 200, {
            ok: true,
            results,
            connections: getConnectionsPayload(),
            savedDevices: savedDevices.list(),
          });
          return;
        }
        const id = String((body && body.id) || '').trim();
        if (!id) {
          sendJson(res, 400, { ok: false, error: '缺少设备 id' });
          return;
        }
        const resConn = await quickConnectSavedDevice(id, { fastOnly: false });
        sendJson(res, 200, {
          ...resConn,
          connections: getConnectionsPayload(),
          savedDevices: savedDevices.list(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/devices/auto-reconnect') {
        const list = savedDevices.list().filter((d) => d.autoReconnect !== false && !manualDisconnectedIds.has(d.id));
        const results = [];
        for (const item of list) {
          try {
            const r = await quickConnectSavedDevice(item.id, { fastOnly: true });
            results.push({ id: item.id, name: item.name, ...r });
          } catch (err) {
            results.push({ id: item.id, name: item.name, ok: false, error: err.message });
          }
        }
        sendJson(res, 200, {
          ok: true,
          results,
          connections: getConnectionsPayload(),
          savedDevices: savedDevices.list(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/ws/send') {
        const body = await readJsonBody(req);
        const targetConn = getTargetConnector(body.slot);
        if (body.heartbeat) {
          const hb = targetConn.sendHeartbeatNow();
          sendJson(res, 200, { ok: true, heartbeat: hb });
          return;
        }
        if (!body.message) {
          sendJson(res, 400, { ok: false, error: '缺少 message 内容' });
          return;
        }
        targetConn.sendWsMessage(body.message);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/http/probe') {
        const body = await readJsonBody(req);
        const targetConn = getTargetConnector(body.slot);
        const probeRes = await targetConn.probeEndpoint(body.path || '/test', body.method || 'POST', body.body || {});
        sendJson(res, 200, {
          ok: true,
          statusCode: probeRes.statusCode,
          data: probeRes.data,
          rawText: probeRes.rawText,
        });
        return;
      }

      // ===== 任务接力 API (电话 / 验证码 / 通知 / 图片) =====
      if (req.method === 'GET' && pathname === '/api/relay/status') {
        sendJson(res, 200, { ok: true, ...taskRelay.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/relay/config') {
        const body = await readJsonBody(req);
        const config = taskRelay.updateConfig(body || {});
        sendJson(res, 200, { ok: true, config });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/relay/device-toggle') {
        const body = await readJsonBody(req);
        const config = taskRelay.setDeviceEnabled(body && body.slot, body && body.enabled);
        sendJson(res, 200, { ok: true, config });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/relay/call/action') {
        const body = await readJsonBody(req);
        const slot = String(body.slot || activeSlot || 'phone');
        const resCall = await taskRelay.performCallAction(slot, String(body.action || ''), {
          muted: body.muted,
        });
        sendJson(res, 200, resCall);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/relay/notification/click') {
        const body = await readJsonBody(req);
        const clickRes = taskRelay.clickNotification(body.id);
        if (body.openMirror) {
          const targetSlot = clickRes.slot || activeSlot || 'phone';
          const targetConn = getTargetConnector(targetSlot);
          if (targetConn && targetConn.status === 'connected') {
            try {
              await webMirror.start(targetConn, {
                slot: targetSlot,
                onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'MIRROR', message }),
                onStateChange: broadcastFeatures,
              });
              if (onOpenMirrorWindow) {
                const dInfo = targetConn.deviceInfo || {};
                onOpenMirrorWindow({
                  slot: targetSlot,
                  deviceType: dInfo.deviceType || targetConn.deviceType || '',
                  url: `/mirror.html?slot=${encodeURIComponent(targetSlot)}`,
                  title: `${dInfo.mobileDeviceName || (String(targetSlot).startsWith('pad') ? '平板' : '手机')} · 投屏`,
                });
              }
              broadcastFeatures();
            } catch (_) {
              // ignore mirror start error when clicking notification
            }
          }
        }
        sendJson(res, 200, clickRes);
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/relay/icon/')) {
        const pkg = decodeURIComponent(pathname.slice('/api/relay/icon/'.length));
        const cached = taskRelay.getIcon(pkg);
        if (!cached || !cached.buffer) {
          sendJson(res, 404, { ok: false, error: 'Icon not found' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': cached.contentType || 'image/png',
          'Content-Length': cached.buffer.length,
          'Cache-Control': 'no-store',
        });
        res.end(cached.buffer);
        return;
      }

      if (req.method === 'GET' && /^\/api\/relay\/picture\/[^/]+\/(thumb|full)$/.test(pathname)) {
        const parts = pathname.split('/');
        const picId = decodeURIComponent(parts[4] || '');
        const kind = parts[5];
        if (kind === 'thumb') {
          const thumb = taskRelay.getPictureThumb(picId);
          if (!thumb || !thumb.buffer) {
            sendJson(res, 404, { ok: false, error: 'Picture thumb not found' });
            return;
          }
          res.writeHead(200, {
            'Content-Type': thumb.contentType || 'image/jpeg',
            'Content-Length': thumb.buffer.length,
            'Cache-Control': 'no-store',
          });
          res.end(thumb.buffer);
          return;
        }
        const full = await taskRelay.downloadPictureFull(picId);
        res.writeHead(200, {
          'Content-Type': full.contentType || 'image/jpeg',
          'Content-Length': full.buffer.length,
          'Cache-Control': 'no-store',
        });
        res.end(full.buffer);
        return;
      }

      if (req.method === 'POST' && /^\/api\/relay\/picture\/[^/]+\/copy$/.test(pathname)) {
        const picId = decodeURIComponent(pathname.split('/')[4] || '');
        const copyRes = await taskRelay.copyPicture(picId);
        sendJson(res, 200, copyRes);
        return;
      }

      if (req.method === 'POST' && /^\/api\/relay\/picture\/[^/]+\/save$/.test(pathname)) {
        const picId = decodeURIComponent(pathname.split('/')[4] || '');
        const body = await readJsonBody(req);
        let targetPath = String(body.targetPath || '').trim();
        if (!targetPath && body.choosePath && onSaveFileDialog) {
          const thumb = taskRelay.getPictureThumb(picId);
          const defaultDir = resolvePcReceiveDir(customReceiveDir).saveDir;
          const defaultName = (thumb && thumb.fileName) || `vivo_${Date.now()}.jpg`;
          const chosen = await onSaveFileDialog(path.join(defaultDir, defaultName));
          if (!chosen) {
            sendJson(res, 200, { ok: false, canceled: true });
            return;
          }
          targetPath = chosen;
        }
        const saveRes = await taskRelay.savePicture(picId, { targetPath });
        sendJson(res, 200, saveRes);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/relay/picture/open-location') {
        const body = await readJsonBody(req);
        const filePath = String(body.filePath || '').trim();
        if (!filePath) {
          sendJson(res, 400, { ok: false, error: '缺少 filePath 参数' });
          return;
        }
        if (onShowItemInFolder) {
          onShowItemInFolder(filePath);
        } else {
          const child = spawn('explorer.exe', [`/select,${filePath}`], { detached: true, stdio: 'ignore' });
          child.unref();
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/relay/copy-text') {
        const body = await readJsonBody(req);
        const text = String((body && body.text) || '');
        if (!text) {
          sendJson(res, 400, { ok: false, error: '缺少复制内容' });
          return;
        }
        clipboardSync.suppressNextEcho(text);
        const copied = clipboardAdapter && clipboardAdapter.writeText ? Boolean(clipboardAdapter.writeText(text)) : false;
        sendJson(res, 200, { ok: true, copied });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/relay/history/clear') {
        const st = taskRelay.clearHistory();
        sendJson(res, 200, { ok: true, ...st });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/relay/history/delete') {
        const body = await readJsonBody(req);
        const st = taskRelay.deleteHistoryItem(body && body.id);
        sendJson(res, 200, { ok: true, ...st });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/relay/test') {
        const body = await readJsonBody(req);
        const result = taskRelay.triggerTestEvent(body.type);
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/window/focus') {
        if (onFocusMainWindow) onFocusMainWindow();
        sendJson(res, 200, { ok: true });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not Found' });
    } catch (err) {
      pushLog({
        time: new Date().toISOString(),
        level: 'error',
        tag: 'API',
        message: `${pathname} 失败: ${err.message}`,
      });
      sendJson(res, 500, { ok: false, error: err.message });
    }
  });

  server.on('upgrade', (req, socket, head) => {
    try {
      const urlObj = new URL(req.url, 'http://127.0.0.1');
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

  return {
    server,
    connector: connectors.phone,
    connectors,
    registry,
    adbManager,
    adbBindings,
    savedDevices,
    applyAdbDevices,
    refreshAdbDevices,
    ssdpScanner,
    vivoesBridge,
    vivoesAuthServer,
    callbackServer,
    accountManager: activeAccountMgr,
    qrConnect: activeQrConnect,
    serviceManager,
    screenMirror,
    webMirror,
    extScreen,
    webExtScreen,
    fileManager,
    clipboardSync,
    adbClipboard,
    taskRelay,
    adbTaskRelay,
    keyMouse,
    cameraShare,
    pcMode,
    vivoTws,
    notesManager,
    calendarManager,
    recorderManager,
    appPrefs,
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
  const { server, registry, callbackServer, taskRelay, adbTaskRelay, adbClipboard, webExtScreen, keyMouse, cameraShare, pcMode, vivoTws, vivoesAuthServer, vivoesBridge } = createAppServer({
    savedDevicesPath: path.join(__dirname, '..', 'data', 'saved-devices.json'),
  });
  await vivoesAuthServer.start();
  await vivoesBridge.notifyUpdateAuthStatus().catch(() => {});
  await callbackServer.start();
  const basePort = Number(process.env.PORT) || 18380;
  const port = await listenWithRetry(server, basePort);
  const url = `http://127.0.0.1:${port}`;
  console.log(`[vivo-connect-v1] UI running at ${url}`);

  if (process.argv.includes('--open')) {
    openDesktopWindow(url);
  }

  const shutdown = async () => {
    try {
      if (pcMode) pcMode.stop('all', 'shutdown');
      if (vivoTws) vivoTws.stop();
      if (cameraShare) cameraShare.stop('shutdown');
      if (keyMouse) await keyMouse.stopProcess();
      if (adbTaskRelay) adbTaskRelay.stopAll();
      if (adbClipboard) adbClipboard.stopAll();
      if (webExtScreen) webExtScreen.stop('all');
      if (taskRelay) taskRelay.stop();
      await Promise.all(registry.values().map((c) => c.disconnect(true)));
      await callbackServer.stop();
      if (vivoesAuthServer) await vivoesAuthServer.stop();
    } catch (_) {
      // ignore disconnect errors on exit
    }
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

module.exports = { createAppServer, listenWithRetry };
