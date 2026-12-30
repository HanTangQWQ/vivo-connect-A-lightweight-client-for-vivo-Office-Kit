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
const { AppPrefsStore } = require('./app-prefs');
const { SavedDevicesStore } = require('./device-history');
const { REPO_URL, AUTHOR_URL, checkForUpdates } = require('./app-updater');
const { VivoRemotePcDetector, VivoRemotePcService } = require('./remote-pc');
const { performGlobalSearch } = require('./global-search');
const { AiAssistantService } = require('./ai-assistant');
const { BatteryAlertTracker, buildTrayBatterySummary } = require('./battery-monitor');

const APP_VERSION = String((require('../package.json') || {}).version || '1.3.6');

const PUBLIC_HTML_PATH = path.resolve(__dirname, '..', 'public', 'index.html');
const MIRROR_HTML_PATH = path.resolve(__dirname, '..', 'public', 'mirror.html');
const MIRROR_TOPBAR_HTML_PATH = path.resolve(__dirname, '..', 'public', 'mirror-topbar.html');
const MIRROR_NAVBAR_HTML_PATH = path.resolve(__dirname, '..', 'public', 'mirror-navbar.html');
const RELAY_POPUP_HTML_PATH = path.resolve(__dirname, '..', 'public', 'relay-popup.html');
const STYLUS_OVERLAY_HTML_PATH = path.resolve(__dirname, '..', 'public', 'stylus-overlay.html');
const EXT_CLIENT_HTML_PATH = path.resolve(__dirname, '..', 'public', 'ext-client.html');
const EXT_CAPTURE_HTML_PATH = path.resolve(__dirname, '..', 'public', 'ext-capture.html');
const AI_ASSISTANT_HTML_PATH = path.resolve(__dirname, '..', 'public', 'ai-assistant.html');
const CAMERA_PREVIEW_HTML_PATH = path.resolve(__dirname, '..', 'public', 'camera-preview.html');
const PUBLIC_ICON_SVG_PATH = path.resolve(__dirname, '..', 'public', 'icon.svg');
const PUBLIC_ICON_PNG_PATH = path.resolve(__dirname, '..', 'public', 'icon.png');
const ASSETS_ICON_ICO_PATH = path.resolve(__dirname, '..', 'assets', 'icon.ico');

function readBinaryBody(req, maxBytes = 30 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error(`壁纸文件过大（最大支持 ${Math.round(maxBytes / 1024 / 1024)} MB）`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const WALLPAPER_MIME_EXT = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
});

const FONT_EXT_MIME = Object.freeze({
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
});

const FONT_MIME_EXT = Object.freeze({
  'font/ttf': 'ttf',
  'application/x-font-ttf': 'ttf',
  'application/font-sfnt': 'ttf',
  'font/sfnt': 'ttf',
  'font/otf': 'otf',
  'application/x-font-opentype': 'otf',
  'font/woff': 'woff',
  'application/font-woff': 'woff',
  'font/woff2': 'woff2',
  'application/font-woff2': 'woff2',
});

function detectFontFormat(buffer, fileName = '', contentType = '') {
  if (!buffer || buffer.length < 4) return null;
  const b0 = buffer[0];
  const b1 = buffer[1];
  const b2 = buffer[2];
  const b3 = buffer[3];
  const sig = buffer.subarray(0, 4).toString('ascii');
  let ext = '';
  if (sig === 'wOF2') ext = 'woff2';
  else if (sig === 'wOFF') ext = 'woff';
  else if (sig === 'OTTO') ext = 'otf';
  else if ((b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00) || sig === 'true') ext = 'ttf';
  else if (sig === 'ttcf') ext = 'ttf';

  if (!ext) {
    const fileExt = path.extname(String(fileName || '')).replace(/^\./, '').toLowerCase();
    if (FONT_EXT_MIME[fileExt]) {
      // Require non-text binary header or matching mime when magic bytes weren't recognized
      const mimeExt = FONT_MIME_EXT[String(contentType || '').toLowerCase()];
      if (mimeExt === fileExt) ext = fileExt;
    }
  }
  if (!ext || !FONT_EXT_MIME[ext]) return null;
  return { ext, mime: FONT_EXT_MIME[ext] };
}

function isAllowedLoopbackHost(hostHeader) {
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

function parseHostPort(hostHeader) {
  const raw = String(hostHeader || '').trim();
  if (!raw) return '';
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    const rest = end > 0 ? raw.slice(end + 1) : '';
    return rest.startsWith(':') ? rest.slice(1) : '';
  }
  const idx = raw.indexOf(':');
  return idx >= 0 ? raw.slice(idx + 1) : '';
}

function isAllowedSameOriginRequest(req) {
  const headers = (req && req.headers) || {};
  if (!isAllowedLoopbackHost(headers.host)) return false;
  const sfs = String(headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (sfs === 'cross-site') return false;
  const originRaw = String(headers.origin || '').trim();
  if (originRaw) {
    if (originRaw.toLowerCase() === 'null') return false;
    let originUrl;
    try {
      originUrl = new URL(originRaw);
    } catch (_) {
      return false;
    }
    if (originUrl.protocol !== 'http:') return false;
    const oh = originUrl.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (oh !== '127.0.0.1' && oh !== 'localhost' && oh !== '::1') return false;
    const hostPort = parseHostPort(headers.host);
    const originPort = originUrl.port || '80';
    if (hostPort && originPort !== hostPort) return false;
  }
  return true;
}

function parseCookieHeader(rawCookie) {
  const map = new Map();
  const s = String(rawCookie || '');
  if (!s) return map;
  for (const part of s.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) map.set(k, v);
  }
  return map;
}

function timingSafeEqualString(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length === 0 || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

const DANGEROUS_OPEN_EXT_RE = /\.(exe|bat|cmd|com|msi|msp|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|scr|pif|lnk|reg|cpl|msc|jar|inf|scf|url)$/i;

function isUncPath(rawPath) {
  const s = String(rawPath || '').trim();
  return /^\\\\|^\/\//.test(s);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  const method = String((req && req.method) || '').toUpperCase();
  const headers = (req && req.headers) || {};
  const isBrowserLike = Boolean(headers.origin || headers['sec-fetch-mode']);
  if (isBrowserLike && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const ct = String(headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (ct === 'text/plain' || ct === 'application/x-www-form-urlencoded' || ct === 'multipart/form-data') {
      return Promise.reject(new Error('拒绝非 JSON 的跨站表单请求'));
    }
  }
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

function parseWindowsDwmAccentColor(regOutput, mode = 'abgr') {
  const text = String(regOutput || '');
  const m = text.match(/REG_DWORD\s+0x([0-9a-fA-F]{1,8})/i);
  if (!m) return '';
  const hex8 = m[1].padStart(8, '0').toLowerCase();
  if (mode === 'argb') {
    return `#${hex8.slice(2, 8)}`;
  }
  // Windows DWM AccentColor DWORD is little-endian ABGR (0xAABBGGRR)
  const bb = hex8.slice(2, 4);
  const gg = hex8.slice(4, 6);
  const rr = hex8.slice(6, 8);
  return `#${rr}${gg}${bb}`;
}

function readWindowsRegistryAccentColor() {
  if (process.platform !== 'win32') return Promise.resolve('');
  const query = (valueName, mode) => new Promise((resolve) => {
    execFile(
      'reg.exe',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\DWM', '/v', valueName],
      { windowsHide: true, timeout: 2500 },
      (err, stdout) => {
        if (err) {
          resolve('');
          return;
        }
        resolve(parseWindowsDwmAccentColor(stdout, mode));
      }
    );
  });
  return query('AccentColor', 'abgr').then((hex) => hex || query('ColorizationColor', 'argb'));
}

function buildComponentHealthSummary({
  isNobinPackage = false,
  setupScriptPath = '',
  serviceStatus = null,
  esStatus = null,
  adbPath = '',
  screenMirrorExePath = '',
  extScreenExePath = '',
  keyMouseExePath = '',
  pcModeExePath = '',
  cameraShareStatus = null,
  remotePcStatus = null,
  vdfsStatus = null,
  existsSyncFn = fs.existsSync,
} = {}) {
  const safeExists = (p) => {
    const s = String(p || '').trim();
    if (!s) return false;
    try {
      return Boolean(existsSyncFn(s));
    } catch (_) {
      return false;
    }
  };
  const svc = serviceStatus && typeof serviceStatus === 'object' ? serviceStatus : {};
  const es = esStatus && typeof esStatus === 'object' ? esStatus : {};
  const cam = cameraShareStatus && typeof cameraShareStatus === 'object' ? cameraShareStatus : {};
  const rpc = remotePcStatus && typeof remotePcStatus === 'object' ? remotePcStatus : {};
  const vdfs = vdfsStatus && typeof vdfsStatus === 'object' ? vdfsStatus : {};

  const svcBundled = Boolean(svc.bundledAvailable);
  const svcRunning = Boolean(svc.running || es.available);
  const serviceBinPathMissing = Boolean(svc.serviceBinPathMissing);
  const cameraDriverPathMissing = Boolean(cam.driverPathMissing);

  const components = {
    vivoesService: { label: 'vivoesService', required: true, present: svcBundled },
    adb: {
      label: 'ADB',
      required: true,
      present: Boolean(adbPath && String(adbPath).trim() !== 'adb' && safeExists(adbPath)),
    },
    vivoScreen: { label: 'vivoScreen 投屏', required: true, present: safeExists(screenMirrorExePath) },
    pcMode: { label: 'PCMode 电脑模式', required: true, present: safeExists(pcModeExePath) },
    vivoExtScreen: { label: 'VivoExtScreen 扩展屏', required: true, present: safeExists(extScreenExePath) },
    vivorelay: { label: 'vivorelay 键鼠协同', required: true, present: safeExists(keyMouseExePath) },
    vivoCamera: { label: 'vCamera 共享摄像头', required: true, present: Boolean(cam.available) },
    vivoControl: { label: 'vivoControl 远控', required: false, present: Boolean(rpc.dependsAvailable) },
    vdfs: { label: 'VDFS 虚拟磁盘', required: false, present: Boolean(vdfs.available) },
  };

  const missingCore = Object.entries(components)
    .filter(([, v]) => v.required && !v.present)
    .map(([key, v]) => ({ key, label: v.label }));
  const missingOptional = Object.entries(components)
    .filter(([, v]) => !v.required && !v.present)
    .map(([key, v]) => ({ key, label: v.label }));

  const missingCoreLabels = missingCore.map((x) => x.label).join('、');
  let state = 'ok';
  let severity = 'ok';
  let title = '核心官方组件完整';
  let message = '当前程序目录已包含全部核心官方组件，可独立于官方 vivo 办公套件运行。';
  let solutions = [];

  if (missingCore.length > 0 && !svcBundled && (!svcRunning || serviceBinPathMissing)) {
    state = 'missing_after_uninstall';
    severity = 'error';
    title = '检测到缺少核心官方组件（可能已卸载官方套件）';
    message = `缺少 ${missingCore.length} 项核心组件：${missingCoreLabels}。若您使用的是无组件版（nobin）且在卸载官方 vivo 办公套件前未运行 setup-components.ps1 同步组件，卸载后将无法启动 vivoesService、官方投屏、键鼠协同等功能。`;
    solutions = [
      '方案一：重新安装官方 vivo 办公套件，然后运行程序目录中的 setup-components.ps1 同步组件到本地 resources 目录（完成后再按需卸载官方套件）。',
      '方案二：直接下载并使用包含官方组件的完整版（full），无需依赖本机官方套件。',
    ];
  } else if (missingCore.length > 0 && (Boolean(isNobinPackage) || (!svcBundled && svcRunning))) {
    state = 'unsynced_nobin_relying_on_official';
    severity = 'warn';
    title = '当前为未同步官方组件的 nobin 环境';
    message = `缺少 ${missingCore.length} 项本地核心组件：${missingCoreLabels}。软件目前可能正依赖本机已安装的官方 vivo 办公套件运行；请务必先运行 setup-components.ps1 同步组件后再卸载官方套件。`;
    solutions = [
      '在卸载官方 vivo 办公套件之前，先运行 setup-components.ps1 将组件同步到本地 resources 目录。',
      '或者改用包含官方组件的完整版（full）。',
    ];
  } else if (missingCore.length > 0) {
    state = 'partial_missing';
    severity = 'warn';
    title = `缺少 ${missingCore.length} 项核心官方组件`;
    message = `虽然本地已存在部分组件（如 vivoesService），但仍缺少：${missingCoreLabels}。相关功能可能无法正常运行。`;
    solutions = [
      '运行 setup-components.ps1 从官方 vivo 办公套件补齐缺失组件，或改用包含官方组件的完整版（full）。',
    ];
  } else if (svcBundled && serviceBinPathMissing && !svcRunning) {
    state = 'stale_service_repairable';
    severity = 'warn';
    title = 'vivoesService 原官方路径已失效（可直接修复）';
    message = '本地核心组件完整，但系统服务 vivoesService 仍指向已卸载的官方套件目录。点击上方「管理员授权启动（设为自启）」即可自动修复服务路径并启动。';
    solutions = [
      '点击「管理员授权启动（设为自启）」自动将 vivoesService 指向当前 resources 目录并启动。',
    ];
  } else if (missingCore.length === 0 && cameraDriverPathMissing) {
    state = 'stale_camera_driver';
    severity = 'info';
    title = '共享摄像头驱动注册路径已失效';
    message = '虚拟摄像头 COM 注册仍指向已删除的官方套件 Filters.dll 路径，不影响其他功能，但第三方软件可能无法调用虚拟摄像头。';
    solutions = [
      '前往「共享摄像头」页面重新点击「注册驱动」，即可将注册表指向当前本地 Filters.dll。',
    ];
  }

  return {
    state,
    severity,
    isNobinPackage: Boolean(isNobinPackage),
    setupScriptPath: setupScriptPath || '',
    missingCore,
    missingOptional,
    serviceBinPathMissing,
    cameraDriverPathMissing,
    title,
    message,
    solutions,
    components,
  };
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
    if (s.startsWith('127.') || s === '0.0.0.0') return false;
    return s.split('.').every((part) => {
      const n = Number(part);
      return Number.isInteger(n) && n >= 0 && n <= 255;
    });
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
        const prev = bySerial.get(serial);
        if (!prev) {
          bySerial.set(serial, {
            name: String(raw.name || '').trim(),
            serviceType: String(raw.serviceType || '_adb-tls-connect._tcp').trim(),
            ip: String(raw.ip || '').trim(),
            port: Number(raw.port) || 0,
            serial,
            hardwareId: hw,
          });
        } else if (!prev.hardwareId && hw) {
          prev.hardwareId = hw;
          if (!prev.name && raw.name) prev.name = String(raw.name).trim();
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

  async function refreshMdnsServices() {
    const watched =
      activeMdnsWatcher && typeof activeMdnsWatcher.getKnownServices === 'function'
        ? activeMdnsWatcher.getKnownServices()
        : [];
    let live = [];
    if (typeof adbManager.listMdnsConnectServices === 'function') {
      try {
        const raw = await adbManager.listMdnsConnectServices();
        live = Array.isArray(raw) ? raw : [];
      } catch (_) {
        live = [];
      }
    }
    const services = mergeMdnsServiceLists(live, watched);
    lastMdnsServices = services;
    const sig = JSON.stringify(services.map((s) => `${s.serial}|${s.name || ''}|${s.hardwareId || ''}`));
    if (sig !== lastMdnsSig) {
      lastMdnsSig = sig;
      broadcastSse('adb-mdns', services);
    }
    return services;
  }

  async function findWirelessPortCandidatesForIp(ip, _slot = '', { hardwareId = '' } = {}) {
    const cleanIp = String(ip || '').trim();
    const targetHw = String(hardwareId || '').trim();
    const watched =
      activeMdnsWatcher && typeof activeMdnsWatcher.getKnownServices === 'function'
        ? activeMdnsWatcher.getKnownServices()
        : [];
    const liveServices = await refreshMdnsServices().catch(() => lastMdnsServices);
    const mdnsServices = mergeMdnsServiceLists(liveServices, watched);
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

  function emitWirelessAdbHintOnce(slot, conn, ip, { kind = 'not-found', discoveredSerial = '' } = {}) {
    if (!conn || conn.mode === 'adb') return;
    const hintKey = `${slot}:${kind}`;
    if (wirelessAdbHintSent.has(hintKey)) return;
    wirelessAdbHintSent.set(hintKey, Date.now());
    const dInfo = conn.deviceInfo || {};
    const deviceName = String(dInfo.mobileDeviceName || slot);
    const message =
      kind === 'unpaired'
        ? `已通过 mDNS 发现无线调试端口 (${discoveredSerial || ip})，但 TLS 握手被拒（可能尚未与本机完成无线调试配对）。请前往「连接中心 → 配对」使用手机配对码配对一次，后续重启变 IP/端口即可自动重连。`
        : '设备已连接，但未发现无线调试端口（设备重启后 Android 会默认关闭无线调试）。下拉手机通知栏点击「无线调试」开关，电脑将在 1-3 秒内自动重连无线 ADB。';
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
    const prevLvl = conn.deviceInfo.batteryLevel;
    const prevChg = Boolean(conn.deviceInfo.batteryCharging);
    conn.deviceInfo._batterySource = 'adb';
    if (prevLvl !== nextLvl || prevChg !== nextChg) {
      conn.deviceInfo.batteryLevel = nextLvl;
      conn.deviceInfo.batteryCharging = nextChg;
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
          const status = clipboardSync.setSlotEnabled(effSlot, Boolean(enabled));
          broadcastFeatures();
          return { feature, slot: effSlot, enabled: Boolean(enabled), clipboard: status };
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

  const server = http.createServer(async (req, res) => {
    let urlObj;
    let pathname = '';

    try {
      if (!isAllowedSameOriginRequest(req)) {
        sendJson(res, 403, { ok: false, error: '拒绝跨站或非法 Host 请求' });
        return;
      }
      try {
        urlObj = new URL(req.url, 'http://127.0.0.1');
      } catch (_) {
        sendJson(res, 400, { ok: false, error: '非法请求 URL' });
        return;
      }
      pathname = urlObj.pathname;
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

      // ===== AI 助手 API（独立窗口 + 强制操作确认） =====
      if (req.method === 'POST' && pathname === '/api/ai/open-window') {
        if (typeof onOpenAiWindow === 'function') {
          onOpenAiWindow();
          sendJson(res, 200, { ok: true, native: true, url: '/ai-assistant.html' });
          return;
        }
        sendJson(res, 200, { ok: true, native: false, url: '/ai-assistant.html' });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/ai/config') {
        sendJson(res, 200, { ok: true, config: aiAssistant.getPublicConfig() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/ai/config') {
        const body = await readJsonBody(req);
        const config = aiAssistant.updateConfig(body || {});
        sendJson(res, 200, { ok: true, config });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/ai/test') {
        const body = await readJsonBody(req);
        const override = body && typeof body === 'object' && (body.baseUrl || body.model || body.apiKey)
          ? {
            ...(body.baseUrl !== undefined ? { baseUrl: String(body.baseUrl).trim() } : {}),
            ...(body.model !== undefined ? { model: String(body.model).trim() } : {}),
            ...(body.apiKey !== undefined && String(body.apiKey).trim() !== '' ? { apiKey: String(body.apiKey).trim() } : {}),
          }
          : null;
        const result = await aiAssistant.testConnection(override);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/ai/session') {
        const sessionId = urlObj.searchParams.get('sessionId') || 'default';
        sendJson(res, 200, { ok: true, ...aiAssistant.getSessionState(sessionId) });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/ai/sessions') {
        sendJson(res, 200, { ok: true, sessions: aiAssistant.listSessions() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/ai/sessions') {
        const body = await readJsonBody(req);
        sendJson(res, 200, { ok: true, ...aiAssistant.createSession(body || {}) });
        return;
      }

      if (req.method === 'PATCH' && pathname.startsWith('/api/ai/sessions/')) {
        const sid = decodeURIComponent(pathname.slice('/api/ai/sessions/'.length));
        const body = await readJsonBody(req);
        try {
          const session = aiAssistant.renameSession(sid, body && body.title);
          sendJson(res, 200, { ok: true, session, sessions: aiAssistant.listSessions() });
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
        }
        return;
      }

      if (req.method === 'DELETE' && pathname === '/api/ai/sessions') {
        const result = aiAssistant.clearAllSessions();
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === 'DELETE' && pathname.startsWith('/api/ai/sessions/')) {
        const sid = decodeURIComponent(pathname.slice('/api/ai/sessions/'.length));
        try {
          const result = aiAssistant.deleteSession(sid);
          sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/ai/chat/abort') {
        const body = await readJsonBody(req);
        sendJson(res, 200, aiAssistant.abortSession((body && body.sessionId) || 'default'));
        return;
      }

      if (req.method === 'POST' && pathname === '/api/ai/chat') {
        const body = await readJsonBody(req);
        try {
          const result = await aiAssistant.chat({
            sessionId: (body && body.sessionId) || 'default',
            message: (body && body.message) || '',
          });
          sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/ai/chat/stream') {
        const body = await readJsonBody(req);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        if (typeof res.flushHeaders === 'function') res.flushHeaders();
        const reqAbort = new AbortController();
        res.on('close', () => {
          if (!res.writableEnded) {
            try { reqAbort.abort(new Error('CLIENT_DISCONNECTED')); } catch (_) {}
          }
        });
        const sendEvent = (ev, data) => {
          if (res.writableEnded || res.destroyed) return;
          try {
            res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
          } catch (_) {}
        };
        try {
          const result = await aiAssistant.chatStream({
            sessionId: (body && body.sessionId) || 'default',
            message: (body && body.message) || '',
            signal: reqAbort.signal,
            onEvent: (ev, data) => sendEvent(ev, data),
          });
          sendEvent('done', { ok: true, ...result, sessions: aiAssistant.listSessions() });
        } catch (err) {
          sendEvent('error', { ok: false, error: err.message || String(err) });
        } finally {
          if (!res.writableEnded) res.end();
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/ai/action/decide') {
        const body = await readJsonBody(req);
        try {
          const result = await aiAssistant.decideAction({
            sessionId: (body && body.sessionId) || 'default',
            actionId: (body && body.actionId) || '',
            decision: (body && body.decision) || '',
          });
          sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/ai/action/decide/stream') {
        const body = await readJsonBody(req);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        if (typeof res.flushHeaders === 'function') res.flushHeaders();
        const reqAbort = new AbortController();
        res.on('close', () => {
          if (!res.writableEnded) {
            try { reqAbort.abort(new Error('CLIENT_DISCONNECTED')); } catch (_) {}
          }
        });
        const sendEvent = (ev, data) => {
          if (res.writableEnded || res.destroyed) return;
          try {
            res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
          } catch (_) {}
        };
        try {
          const result = await aiAssistant.decideActionStream({
            sessionId: (body && body.sessionId) || 'default',
            actionId: (body && body.actionId) || '',
            decision: (body && body.decision) || '',
            signal: reqAbort.signal,
            onEvent: (ev, data) => sendEvent(ev, data),
          });
          sendEvent('done', { ok: true, ...result, sessions: aiAssistant.listSessions() });
        } catch (err) {
          sendEvent('error', { ok: false, error: err.message || String(err) });
        } finally {
          if (!res.writableEnded) res.end();
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/ai/session/clear') {
        const body = await readJsonBody(req);
        sendJson(res, 200, { ok: true, ...aiAssistant.clearSession((body && body.sessionId) || 'default') });
        return;
      }

      if (req.method === 'GET' && pathname === '/ext-client.html') {
        const html = await fs.promises.readFile(EXT_CLIENT_HTML_PATH, 'utf8');
        sendHtmlWithSession(res, html);
        return;
      }

      if (req.method === 'GET' && pathname === '/ext-capture.html') {
        const html = await fs.promises.readFile(EXT_CAPTURE_HTML_PATH, 'utf8');
        sendHtmlWithSession(res, html);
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
        if (lastMdnsServices.length > 0) {
          res.write(`event: adb-mdns\ndata: ${JSON.stringify(lastMdnsServices)}\n\n`);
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
            tws: vivoTws.getStatus(),
            stylus: vivoStylus.getStatus(),
            vdfs: vdfsManager.getStatus(),
            drive: webdavDrive.getStatus(),
            cloud: cloudManager.getStatus(),
          })}\n\n`
        );
        res.write(`event: keymouse-status\ndata: ${JSON.stringify(keyMouse.getStatus())}\n\n`);
        res.write(`event: camera-status\ndata: ${JSON.stringify(cameraShare.getStatus())}\n\n`);
        res.write(`event: pcmode-status\ndata: ${JSON.stringify(pcMode.getStatus())}\n\n`);
        res.write(`event: tws-status\ndata: ${JSON.stringify(vivoTws.getStatus())}\n\n`);
        res.write(`event: stylus-status\ndata: ${JSON.stringify(vivoStylus.getStatus())}\n\n`);
        res.write(`event: vdfs-status\ndata: ${JSON.stringify(vdfsManager.getStatus())}\n\n`);
        res.write(`event: drive-status\ndata: ${JSON.stringify(webdavDrive.getStatus())}\n\n`);
        res.write(`event: cloud-status\ndata: ${JSON.stringify(cloudManager.getStatus())}\n\n`);
        if (notesManager.activeRelay) {
          res.write(`event: note-relay\ndata: ${JSON.stringify(notesManager.activeRelay)}\n\n`);
        }
        res.write(`event: relay-status\ndata: ${JSON.stringify(taskRelay.getStatus())}\n\n`);
        if (transferTasks.length) {
          res.write(`event: transfer-list\ndata: ${JSON.stringify(transferTasks)}\n\n`);
        }
        res.write(`event: adb-music\ndata: ${JSON.stringify(adbMusic.getState())}\n\n`);
        res.write(`event: init-logs\ndata: ${JSON.stringify(logs)}\n\n`);
        const removeSseClient = () => {
          sseClients.delete(res);
        };
        req.on('close', removeSseClient);
        res.on('close', removeSseClient);
        res.on('error', removeSseClient);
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
        const remotePcStatus = await remotePcService.getStatus().catch(() => ({ installed: false, dependsAvailable: false, exePath: '', source: 'error', running: false, readyState: 'stopped' }));
        lastRemotePcStatus = remotePcStatus;
        const componentHealth = getComponentHealthSnapshot({ esStatus, remotePcStatus });
        sendJson(res, 200, {
          ok: true,
          appVersion: APP_VERSION,
          appPrefs: appPrefs.get(),
          autoConnectSuspended,
          canAutoLaunch: typeof onApplyAutoLaunch === 'function',
          gpuDisabledAtLaunch: Boolean(gpuDisabledAtLaunch),
          canToggleGpuAcceleration: Boolean(canToggleGpuAcceleration),
          remotePc: remotePcStatus,
          componentHealth,
          adbPath: adbManager.adbPath,
          localIps: getLocalIpv4s(),
          es: esStatus,
          service: activeServiceManager
            ? activeServiceManager.getStatus()
            : {
              mode: esStatus.available ? 'external' : 'none',
              running: Boolean(esStatus.available),
              lastError: esStatus.available ? '' : (esStatus.error || ''),
            },
          account: activeAccountMgr.getPublicAccount(),
          canNativeLogin: Boolean(onOpenLoginWindow),
          qrStatus,
          features: {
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
          },
          vdfs: vdfsManager.getStatus(),
          drive: webdavDrive.getStatus(),
          cloud: cloudManager.getStatus(),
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
          music: adbMusic.getState(),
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
        if (adbMusic) adbMusic.notifyDevicesChanged();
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
        sendJson(res, 200, {
          ok: true,
          prefs: appPrefs.get(),
          canAutoLaunch: typeof onApplyAutoLaunch === 'function',
          gpuDisabledAtLaunch: Boolean(gpuDisabledAtLaunch),
          canToggleGpuAcceleration: Boolean(canToggleGpuAcceleration),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/app/prefs') {
        const body = await readJsonBody(req);
        const prev = appPrefs.get();
        const next = appPrefs.update(body || {});
        const touchesAutoLaunch = Boolean(body && (body.autoLaunch !== undefined || body.autoLaunchMinimized !== undefined));
        let autoLaunchResult = null;
        if (touchesAutoLaunch && typeof onApplyAutoLaunch === 'function') {
          try {
            autoLaunchResult = await onApplyAutoLaunch(next);
            if (autoLaunchResult && autoLaunchResult.ok === false) {
              throw new Error(autoLaunchResult.error || '设置开机自启动失败');
            }
          } catch (err) {
            appPrefs.update({
              autoLaunch: prev.autoLaunch,
              autoLaunchMinimized: prev.autoLaunchMinimized,
            });
            sendJson(res, 500, {
              ok: false,
              error: err && err.message ? err.message : '设置开机自启动失败',
              prefs: appPrefs.get(),
              canAutoLaunch: true,
              gpuDisabledAtLaunch: Boolean(gpuDisabledAtLaunch),
              canToggleGpuAcceleration: Boolean(canToggleGpuAcceleration),
            });
            return;
          }
        }
        if (typeof onAppPrefsChanged === 'function') {
          try {
            onAppPrefsChanged(next);
          } catch (_) {
            // ignore observer error
          }
        }
        broadcastSse('app-prefs', next);
        if (Boolean(next.demoMode) !== Boolean(prev.demoMode)) {
          evaluateBatteryAndTray();
          if (adbMusic) adbMusic.setDemoMode(Boolean(next.demoMode));
        }
        if (adbMusicVisualizer) adbMusicVisualizer.syncState();
        if (next.autoWirelessAdb && !prev.autoWirelessAdb) {
          for (const [s, c] of registry.entries()) {
            if (c && c.status === 'connected' && c.mode !== 'adb' && !(adbBindings.get(s)?.wirelessSerial)) {
              autoConnectWirelessAdbForSlot(s, c, { force: false }).catch(() => {});
            }
          }
        }
        if (next.autoClipboardSync && !prev.autoClipboardSync) {
          const clipSt = clipboardSync.getStatus();
          for (const [s, c] of registry.entries()) {
            const isDemoConn = c && (c.mode === 'demo' || Boolean(c.deviceInfo && c.deviceInfo.isDemoDevice));
            const enabled = Boolean(clipSt && clipSt.slots && clipSt.slots[s] && clipSt.slots[s].enabled);
            if (c && c.status === 'connected' && !isDemoConn && !enabled) {
              clipboardSync.setSlotEnabled(s, true);
            }
          }
        }
        sendJson(res, 200, {
          ok: true,
          prefs: next,
          canAutoLaunch: typeof onApplyAutoLaunch === 'function',
          gpuDisabledAtLaunch: Boolean(gpuDisabledAtLaunch),
          canToggleGpuAcceleration: Boolean(canToggleGpuAcceleration),
          ...(autoLaunchResult ? { autoLaunchResult } : {}),
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/system/accent-color') {
        let color = '';
        let source = '';
        if (typeof getSystemAccentColor === 'function') {
          try {
            const raw = String(await getSystemAccentColor() || '').trim();
            const m = raw.match(/^#?([0-9a-f]{6})/i);
            if (m) {
              color = `#${m[1].toLowerCase()}`;
              source = 'electron';
            }
          } catch (_) {}
        }
        if (!color && process.platform === 'win32') {
          color = await readWindowsRegistryAccentColor();
          if (color) source = 'registry';
        }
        sendJson(res, 200, { ok: true, supported: Boolean(color), color: color || '', source });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/app/wallpaper') {
        const prefs = appPrefs.get();
        if (!prefs.wallpaperFile) {
          sendJson(res, 404, { ok: false, error: '未设置自定义壁纸' });
          return;
        }
        const targetPath = path.join(wallpaperDir, path.basename(prefs.wallpaperFile));
        if (!fs.existsSync(targetPath)) {
          sendJson(res, 404, { ok: false, error: '壁纸文件不存在' });
          return;
        }
        const buf = await fs.promises.readFile(targetPath);
        const safeMime = WALLPAPER_MIME_EXT[String(prefs.wallpaperMime || '').toLowerCase()]
          ? String(prefs.wallpaperMime).toLowerCase()
          : 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type': safeMime,
          'Content-Length': buf.length,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        });
        res.end(buf);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/app/wallpaper') {
        const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        let buffer = null;
        let mime = '';
        if (contentType === 'application/json') {
          const body = await readJsonBody(req, 42 * 1024 * 1024);
          const decoded = decodeDataUrlBuffer(body && body.dataUrl);
          if (!decoded || !decoded.buffer || !decoded.buffer.length) {
            sendJson(res, 400, { ok: false, error: '无效的壁纸图片数据' });
            return;
          }
          buffer = decoded.buffer;
          mime = String(decoded.mimeType || '').toLowerCase();
        } else {
          mime = contentType;
          buffer = await readBinaryBody(req, 30 * 1024 * 1024);
        }
        if (mime === 'image/jpg') mime = 'image/jpeg';
        const ext = WALLPAPER_MIME_EXT[mime];
        if (!ext || !buffer || !buffer.length) {
          sendJson(res, 400, { ok: false, error: '仅支持 PNG / JPG / WebP / GIF / BMP / AVIF 图片格式' });
          return;
        }
        fs.mkdirSync(wallpaperDir, { recursive: true });
        const prevFile = appPrefs.get().wallpaperFile;
        const fileName = `wallpaper-${Date.now()}.${ext}`;
        const destPath = path.join(wallpaperDir, fileName);
        await fs.promises.writeFile(destPath, buffer);
        if (prevFile && prevFile !== fileName) {
          const oldPath = path.join(wallpaperDir, path.basename(prevFile));
          fs.promises.unlink(oldPath).catch(() => {});
        }
        const prefs = appPrefs.update({
          wallpaperEnabled: true,
          wallpaperFile: fileName,
          wallpaperMime: mime,
        });
        sendJson(res, 200, { ok: true, url: `/api/app/wallpaper?v=${encodeURIComponent(fileName)}`, prefs });
        return;
      }

      if (req.method === 'DELETE' && pathname === '/api/app/wallpaper') {
        const prevFile = appPrefs.get().wallpaperFile;
        if (prevFile) {
          const oldPath = path.join(wallpaperDir, path.basename(prevFile));
          await fs.promises.unlink(oldPath).catch(() => {});
        }
        const curPrefs = appPrefs.get();
        const delPatch = {
          wallpaperEnabled: false,
          wallpaperFile: '',
          wallpaperMime: '',
          wallpaperAccent: '',
          wallpaperPalette: [],
          wallpaperPreset: null,
        };
        if (curPrefs.accentSource === 'wallpaper') {
          delPatch.accentSource = 'manual';
        }
        const prefs = appPrefs.update(delPatch);
        sendJson(res, 200, { ok: true, prefs });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/app/font') {
        const prefs = appPrefs.get();
        if (!prefs.customFontFile) {
          sendJson(res, 404, { ok: false, error: '未导入自定义字体' });
          return;
        }
        const targetPath = path.join(fontDir, path.basename(prefs.customFontFile));
        if (!fs.existsSync(targetPath)) {
          sendJson(res, 404, { ok: false, error: '字体文件不存在' });
          return;
        }
        const buf = await fs.promises.readFile(targetPath);
        const allowedFontMimes = new Set(['font/ttf', 'font/otf', 'font/woff', 'font/woff2', 'application/font-woff', 'application/font-woff2']);
        const rawFontMime = String(prefs.customFontMime || '').toLowerCase();
        const safeFontMime = allowedFontMimes.has(rawFontMime) ? rawFontMime : 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type': safeFontMime,
          'Content-Length': buf.length,
          'Cache-Control': 'public, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(buf);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/app/font') {
        const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        let buffer = null;
        let mime = '';
        let rawName = '';
        if (contentType === 'application/json') {
          const body = await readJsonBody(req, 48 * 1024 * 1024);
          const decoded = decodeDataUrlBuffer(body && body.dataUrl);
          if (!decoded || !decoded.buffer || !decoded.buffer.length) {
            sendJson(res, 400, { ok: false, error: '无效的字体文件数据' });
            return;
          }
          buffer = decoded.buffer;
          mime = String(decoded.mimeType || '').toLowerCase();
          rawName = String((body && body.fileName) || '').trim();
        } else {
          mime = contentType;
          const hdrName = String(req.headers['x-font-name'] || '').trim();
          try { rawName = hdrName ? decodeURIComponent(hdrName) : ''; } catch (_) { rawName = hdrName; }
          buffer = await readBinaryBody(req, 35 * 1024 * 1024);
        }
        const detected = detectFontFormat(buffer, rawName, mime);
        if (!detected || !buffer || !buffer.length) {
          sendJson(res, 400, { ok: false, error: '仅支持 TTF / OTF / WOFF / WOFF2 字体文件' });
          return;
        }
        fs.mkdirSync(fontDir, { recursive: true });
        const prevFile = appPrefs.get().customFontFile;
        const fileName = `custom-font-${Date.now()}.${detected.ext}`;
        const destPath = path.join(fontDir, fileName);
        await fs.promises.writeFile(destPath, buffer);
        if (prevFile && prevFile !== fileName) {
          const oldPath = path.join(fontDir, path.basename(prevFile));
          fs.promises.unlink(oldPath).catch(() => {});
        }
        const baseName = rawName ? path.basename(rawName, path.extname(rawName)).trim() : '';
        const displayName = baseName || '自定义字体';
        const prefs = appPrefs.update({
          fontFamily: 'custom',
          customFontFile: fileName,
          customFontName: displayName,
          customFontMime: detected.mime,
        });
        broadcastSse('app-prefs', prefs);
        sendJson(res, 200, { ok: true, url: `/api/app/font?v=${encodeURIComponent(fileName)}`, prefs });
        return;
      }

      if (req.method === 'DELETE' && pathname === '/api/app/font') {
        const prev = appPrefs.get();
        if (prev.customFontFile) {
          const oldPath = path.join(fontDir, path.basename(prev.customFontFile));
          await fs.promises.unlink(oldPath).catch(() => {});
        }
        const prefs = appPrefs.update({
          customFontFile: '',
          customFontName: '',
          customFontMime: '',
          ...(prev.fontFamily === 'custom' ? { fontFamily: '' } : {}),
        });
        broadcastSse('app-prefs', prefs);
        sendJson(res, 200, { ok: true, prefs });
        return;
      }

      const disconnectAllAndStopFeatures = async ({ markManual = true } = {}) => {
        const disconnectedSlots = [];
        const disconnectedWireless = [];
        const wirelessSerials = new Set();

        for (const [s, binding] of adbBindings.entries()) {
          if (binding && binding.wirelessSerial) wirelessSerials.add(String(binding.wirelessSerial));
        }
        for (const d of lastUsbDevices) {
          if (d && d.serial && (/:\d+$/.test(String(d.serial)) || d.transport === 'wireless')) {
            wirelessSerials.add(String(d.serial));
          }
        }
        for (const [s, c] of registry.entries()) {
          if (c && c.status === 'connected') {
            disconnectedSlots.push(s);
            if (c.serial && /:\d+$/.test(String(c.serial))) wirelessSerials.add(String(c.serial));
            if (markManual) {
              const di = c.deviceInfo || {};
              const matched = savedDevices.findMatching({
                hardwareId: c.hardwareId || di.hardwareId || '',
                deviceId: c.connectedDeviceId || di.phoneBleId || '',
                serial: c.serial || '',
                ip: c.ip || di.wlanIp || '',
              });
              if (matched && matched.id) manualDisconnectedIds.add(matched.id);
            }
          }
        }
        if (markManual) {
          for (const d of savedDevices.list()) {
            if (d && d.id) manualDisconnectedIds.add(d.id);
          }
        }

        try { if (pcMode && typeof pcMode.stop === 'function') pcMode.stop('all', 'disconnect-all'); } catch (_) {}
        try { if (cameraShare && typeof cameraShare.stop === 'function') cameraShare.stop('disconnect-all'); } catch (_) {}
        try { if (keyMouse && typeof keyMouse.stopProcess === 'function') await keyMouse.stopProcess(); } catch (_) {}
        try { if (webMirror && typeof webMirror.stop === 'function') webMirror.stop('all'); } catch (_) {}
        try { if (screenMirror && typeof screenMirror.stop === 'function') screenMirror.stop('all'); } catch (_) {}
        try { if (extScreen && typeof extScreen.stop === 'function') extScreen.stop('all'); } catch (_) {}
        try { if (webExtScreen && typeof webExtScreen.stop === 'function') webExtScreen.stop('all'); } catch (_) {}
        try { if (extTouchInput && typeof extTouchInput.stop === 'function') extTouchInput.stop(); } catch (_) {}
        try { if (activeQrConnect && typeof activeQrConnect.cancel === 'function') activeQrConnect.cancel(); } catch (_) {}
        try { if (vivoTws && typeof vivoTws.disconnect === 'function') await vivoTws.disconnect(); } catch (_) {}

        await Promise.all(registry.values().map((c) => c.disconnect(false).catch(() => {})));
        for (const key of registry.keys()) {
          registry.removeExtraSlot(key);
        }
        activeSlot = 'phone';

        for (const ser of wirelessSerials) {
          try {
            if (typeof adbManager.disconnectWireless === 'function') {
              await adbManager.disconnectWireless(ser);
            }
            disconnectedWireless.push(ser);
          } catch (_) {}
        }
        adbBindings.clear();

        if (cloudManager && typeof cloudManager.disconnectAll === 'function') {
          await cloudManager.disconnectAll().catch(() => {});
        }
        broadcastConnections();
        broadcastSse('saved-devices', savedDevices.list());
        return { disconnectedSlots, disconnectedWireless };
      };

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

      if (req.method === 'POST' && pathname === '/api/app/command/demo-device') {
        const body = await readJsonBody(req);
        const action = String((body && body.action) || 'add').trim().toLowerCase();
        if (action === 'remove') {
          const removedSlots = [];
          for (const [slotKey, c] of registry.entries()) {
            if (resetDemoConnector(slotKey, c)) removedSlots.push(slotKey);
          }
          if (!registry.has(activeSlot) || removedSlots.includes(activeSlot)) {
            const nextConnected = registry.entries().find(([, c]) => c && c.status === 'connected');
            activeSlot = nextConnected ? nextConnected[0] : 'phone';
          }
          broadcastConnections();
          sendJson(res, 200, {
            ok: true,
            action: 'remove',
            removedSlots,
            activeSlot,
            connections: getConnectionsPayload(),
          });
          return;
        }

        const rawKind = String((body && body.kind) || 'phone').trim().toLowerCase();
        const kind = (rawKind === 'pad' || rawKind === 'fold' || rawKind === 'flip') ? rawKind : 'phone';
        const rawFs = String((body && body.foldState) || '').trim().toLowerCase();
        const foldState = kind === 'fold'
          ? (rawFs === 'closed' || rawFs === 'close' || rawFs === 'off' || rawFs === 'folded' ? 'closed' : 'open')
          : (kind === 'flip' ? (rawFs === 'closed' || rawFs === 'close' || rawFs === 'off' ? 'closed' : 'open') : '');

        const GB = 1024 * 1024 * 1024;
        const presets = {
          phone: {
            mobileDeviceName: 'vivo X200 Pro（演示）',
            mobileBrand: 'vivo',
            brand: 'vivo',
            brandLabel: 'vivo',
            product: 'V2405A',
            androidVersion: '15',
            deviceType: 'phone',
            formFactor: 'phone',
            foldState: '',
            widthPixels: 1260,
            heightPixels: 2800,
            batteryLevel: 86,
            batteryCharging: false,
            totalByte: 512 * GB,
            availableByte: 298 * GB,
          },
          pad: {
            mobileDeviceName: 'iQOO Pad5 Pro（演示）',
            mobileBrand: 'iQOO',
            brand: 'iQOO',
            brandLabel: 'iQOO',
            product: 'iPA2575',
            androidVersion: '15',
            deviceType: 'pad',
            formFactor: 'pad',
            foldState: '',
            widthPixels: 3096,
            heightPixels: 2064,
            batteryLevel: 78,
            batteryCharging: false,
            totalByte: 256 * GB,
            availableByte: 164 * GB,
          },
          fold_open: {
            mobileDeviceName: 'vivo X Fold5（展开 · 演示）',
            mobileBrand: 'vivo',
            brand: 'vivo',
            brandLabel: 'vivo',
            product: 'V2436A',
            androidVersion: '15',
            deviceType: 'phone',
            formFactor: 'fold',
            foldState: 'open',
            widthPixels: 2200,
            heightPixels: 2480,
            batteryLevel: 91,
            batteryCharging: false,
            totalByte: 512 * GB,
            availableByte: 340 * GB,
          },
          fold_closed: {
            mobileDeviceName: 'vivo X Fold5（折叠 · 演示）',
            mobileBrand: 'vivo',
            brand: 'vivo',
            brandLabel: 'vivo',
            product: 'V2436A',
            androidVersion: '15',
            deviceType: 'phone',
            formFactor: 'fold',
            foldState: 'closed',
            widthPixels: 1172,
            heightPixels: 2748,
            batteryLevel: 91,
            batteryCharging: false,
            totalByte: 512 * GB,
            availableByte: 340 * GB,
          },
          flip: {
            mobileDeviceName: 'vivo X Flip（演示）',
            mobileBrand: 'vivo',
            brand: 'vivo',
            brandLabel: 'vivo',
            product: 'V2256A',
            androidVersion: '15',
            deviceType: 'phone',
            formFactor: 'flip',
            foldState: 'open',
            widthPixels: 1080,
            heightPixels: 2520,
            batteryLevel: 82,
            batteryCharging: false,
            totalByte: 256 * GB,
            availableByte: 148 * GB,
          },
        };
        const presetKey = kind === 'fold' ? (foldState === 'closed' ? 'fold_closed' : 'fold_open') : kind;
        const info = { ...presets[presetKey], isDemoDevice: true };

        const ratioRaw = String((body && body.ratio) || '').trim();
        const rm = ratioRaw.match(/^(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)$/i);
        if (rm) {
          const a = Number(rm[1]);
          const b = Number(rm[2]);
          if (a > 0 && b > 0) {
            const minR = Math.min(a, b);
            const maxR = Math.max(a, b);
            const aspect = Math.max(1.0, Math.min(2.6, maxR / minR));
            if (kind === 'pad') {
              info.heightPixels = 2000;
              info.widthPixels = Math.round(2000 * aspect);
            } else {
              info.widthPixels = 1080;
              info.heightPixels = Math.round(1080 * aspect);
            }
          }
        }

        const { slot, connector: demoConn } = registry.allocateSlot({ deviceType: info.deviceType });
        demoConn.status = 'connected';
        demoConn.mode = 'demo';
        demoConn.scheme = 'demo';
        demoConn.wsScheme = 'demo';
        demoConn.isAdbOnly = false;
        demoConn.deviceType = info.deviceType;
        demoConn.ip = '127.0.0.1';
        demoConn.port = 0;
        demoConn.serial = '';
        demoConn.hardwareId = '';
        demoConn.connectedAt = Date.now();
        demoConn.connectedDeviceId = `demo_${slot}_${Date.now()}`;
        demoConn.deviceInfo = info;
        activeSlot = slot;
        broadcastConnections();
        sendJson(res, 200, {
          ok: true,
          action: 'add',
          slot,
          activeSlot,
          device: info,
          connections: getConnectionsPayload(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/app/command/disconnect-all') {
        autoConnectSuspended = true;
        const { disconnectedSlots, disconnectedWireless } = await disconnectAllAndStopFeatures({ markManual: true });
        pushLog({
          time: new Date().toISOString(),
          level: 'info',
          tag: 'CMD',
          message: `已执行 /disconnect：断开 ${disconnectedSlots.length} 个设备通道，${disconnectedWireless.length} 个无线 ADB，已暂停自动连接`,
        });
        sendJson(res, 200, {
          ok: true,
          autoConnectSuspended: true,
          disconnectedSlots,
          disconnectedWireless,
          connections: getConnectionsPayload(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/app/command/restart') {
        const body = await readJsonBody(req);
        const mode = body && body.mode === 'all' ? 'all' : 'app';
        autoConnectSuspended = false;
        const steps = [];

        if (mode === 'all') {
          await disconnectAllAndStopFeatures({ markManual: false });
          steps.push('已断开所有设备并停止投屏/协同组件');
          try {
            if (typeof adbManager.runAdb === 'function') {
              await adbManager.runAdb(['kill-server'], 6000);
              await adbManager.runAdb(['start-server'], 8000);
              steps.push('已重启 ADB 服务');
            }
          } catch (err) {
            steps.push(`ADB 重启跳过/失败: ${err.message}`);
          }
          if (typeof onRestartDependencies === 'function') {
            try {
              await onRestartDependencies();
              steps.push('已重启本地服务与鉴权桥接');
            } catch (err) {
              steps.push(`依赖重启异常: ${err.message}`);
            }
          } else {
            try {
              if (activeServiceManager && typeof activeServiceManager.stop === 'function') activeServiceManager.stop();
              if (vivoesAuthServer && typeof vivoesAuthServer.stop === 'function') {
                await vivoesAuthServer.stop().catch(() => {});
                if (typeof vivoesAuthServer.start === 'function') await vivoesAuthServer.start();
              }
              steps.push('已重启内置依赖');
            } catch (err) {
              steps.push(`内置依赖重启异常: ${err.message}`);
            }
          }
          thumbCache.clear();
          autoWirelessAttempted.clear();
          manualDisconnectedIds.clear();
          steps.push('已清理运行时缓存');
          if (typeof onRestartApp !== 'function' && callbackServer) {
            try {
              await callbackServer.stop().catch(() => {});
              await callbackServer.start();
              steps.push('已重启回调服务');
            } catch (err) {
              steps.push(`回调服务重启异常: ${err.message}`);
            }
          }
        }

        pushLog({
          time: new Date().toISOString(),
          level: 'info',
          tag: 'CMD',
          message: `已执行 /restart${mode === 'all' ? ' all' : ''}（${steps.join('；') || '准备重启主程序'}）`,
        });
        const restarting = typeof onRestartApp === 'function';
        if (restarting) onRestartApp({ mode });
        sendJson(res, 200, { ok: true, mode, steps, restarting });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/app/data-dir') {
        sendJson(res, 200, { ok: true, ...getDataDirStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/app/data-dir') {
        const body = await readJsonBody(req);
        if (!dataDirManager || typeof dataDirManager.setCustomDir !== 'function') {
          sendJson(res, 501, { ok: false, error: '当前运行模式不支持修改存储目录' });
          return;
        }
        const dirPath = String((body && body.dirPath) || '').trim();
        const migrate = body && body.migrate === false ? false : true;
        const result = dataDirManager.setCustomDir(dirPath, { migrate });
        if (!result.ok) {
          sendJson(res, 400, result);
          return;
        }
        pushLog({
          time: new Date().toISOString(),
          level: 'info',
          tag: 'STORAGE',
          message: result.customDir
            ? `已设置同步数据与缓存目录为: ${result.customDir}（重启后生效）`
            : `已恢复同步数据与缓存目录为默认安装目录: ${result.defaultDir}（重启后生效）`,
        });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/app/data-dir/open') {
        const body = await readJsonBody(req);
        const targetDir = String((body && body.dirPath) || '').trim() || getDataDirStatus().activeDir;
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

      if (req.method === 'POST' && pathname === '/api/app/command/factory-reset') {
        const body = await readJsonBody(req);
        if (!body || body.confirm !== true) {
          sendJson(res, 400, { ok: false, error: '必须明确确认后才能恢复出厂默认' });
          return;
        }
        const preservedTransferDir = resolvePcReceiveDir(customReceiveDir).saveDir;
        const cleared = [];

        await disconnectAllAndStopFeatures({ markManual: false });
        try { if (vivoTws && typeof vivoTws.stop === 'function') vivoTws.stop(); } catch (_) {}
        try { if (vivoStylus && typeof vivoStylus.stop === 'function') vivoStylus.stop(); } catch (_) {}

        // Reset preferences, wallpapers, and imported fonts (NEVER touch transferred files!)
        appPrefs.reset();
        if (adbMusic) adbMusic.setDemoMode(false);
        if (adbMusicVisualizer) adbMusicVisualizer.syncState();
        cleared.push('app-prefs');
        const removeDirSafe = (dir) => {
          try {
            if (dir && fs.existsSync(dir)) {
              fs.rmSync(dir, { recursive: true, force: true });
              return true;
            }
          } catch (_) {}
          return false;
        };
        if (removeDirSafe(wallpaperDir)) cleared.push('wallpapers');
        if (removeDirSafe(fontDir)) cleared.push('fonts');
        if (removeDirSafe(dragOutRoot)) cleared.push('dragout-temp');
        if (removeDirSafe(openCacheDir)) cleared.push('open-cache');

        // Clear saved devices & caches
        savedDevices.clear();
        cleared.push('saved-devices');
        manualDisconnectedIds.clear();
        autoWirelessAttempted.clear();
        thumbCache.clear();
        autoConnectSuspended = false;
        customReceiveDir = '';

        // Reset AI assistant config & persisted sessions
        if (aiAssistant && typeof aiAssistant.resetAll === 'function') {
          aiAssistant.resetAll();
          cleared.push('ai-assistant');
        }

        // Logout & delete local account credentials
        if (activeAccountMgr && typeof activeAccountMgr.logout === 'function') {
          await activeAccountMgr.logout({ vivoesBridge }).catch(() => {});
          cleared.push('account');
        }
        if (notesManager && typeof notesManager.clearAccountState === 'function') notesManager.clearAccountState();
        if (calendarManager && typeof calendarManager.clearAccountState === 'function') calendarManager.clearAccountState();
        if (albumManager && typeof albumManager.clearAccountState === 'function') albumManager.clearAccountState();
        if (recorderManager && typeof recorderManager.clearAccountState === 'function') recorderManager.clearAccountState();

        // Reset task relay in-memory config BEFORE deleting config files so updateConfig does not recreate relay-config.json
        if (taskRelay && typeof taskRelay.updateConfig === 'function') {
          try { taskRelay.updateConfig({ ...DEFAULT_RELAY_CONFIG }); } catch (_) {}
        }
        const unlinkSafe = (p, label) => {
          try {
            if (p && fs.existsSync(p)) {
              fs.unlinkSync(p);
              cleared.push(label);
            }
          } catch (_) {}
        };
        unlinkSafe(relayConfigPath, 'relay-config');
        unlinkSafe(cloudOptions && cloudOptions.storePath, 'cloud-devices');
        unlinkSafe(keyMouseOptions && keyMouseOptions.configPath, 'keymouse-config');
        unlinkSafe(cameraShareOptions && cameraShareOptions.configPath, 'camera-config');
        unlinkSafe(pcModeOptions && pcModeOptions.configPath, 'pcmode-config');

        if (typeof onFactoryReset === 'function') {
          await onFactoryReset().catch(() => {});
          cleared.push('electron-caches');
        }

        const freshPrefs = appPrefs.get();
        broadcastSse('app-prefs', freshPrefs);
        broadcastConnections();
        broadcastSse('saved-devices', savedDevices.list());

        const restarting = typeof onRestartApp === 'function';
        if (restarting) onRestartApp({ mode: 'factory-reset' });
        sendJson(res, 200, {
          ok: true,
          preservedTransferDir,
          cleared,
          prefs: freshPrefs,
          restarting,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/app/reveal-setup-script') {
        const scriptPath = resolveSetupScriptPath();
        if (!scriptPath) {
          sendJson(res, 404, { ok: false, error: '当前目录未找到 setup-components.ps1' });
          return;
        }
        if (onShowItemInFolder) {
          try {
            onShowItemInFolder(scriptPath);
          } catch (_) {
            // best-effort reveal
          }
        }
        sendJson(res, 200, { ok: true, path: scriptPath, revealed: Boolean(onShowItemInFolder) });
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

      if (req.method === 'GET' && pathname === '/api/logs/export') {
        const defaultName = buildDefaultLogFileName();
        const content = formatLogsExportText();
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="${defaultName}"`,
          'Cache-Control': 'no-store',
        });
        res.end(content, 'utf8');
        return;
      }

      if (req.method === 'POST' && pathname === '/api/logs/export') {
        const body = await readJsonBody(req).catch(() => ({}));
        const choosePath = body.choosePath !== false;
        let targetPath = String(body.targetPath || '').trim();
        const defaultName = buildDefaultLogFileName();
        const content = formatLogsExportText();
        if (!targetPath && choosePath && onSaveFileDialog) {
          const defaultDir = resolvePcReceiveDir(customReceiveDir).saveDir;
          const chosen = await onSaveFileDialog(path.join(defaultDir, defaultName));
          if (!chosen) {
            sendJson(res, 200, { ok: false, canceled: true });
            return;
          }
          targetPath = chosen;
        }
        if (targetPath) {
          if (isUncPath(targetPath) || targetPath.includes('\0')) {
            sendJson(res, 400, { ok: false, error: '拒绝写入网络 UNC 或非法路径' });
            return;
          }
          fs.mkdirSync(path.dirname(targetPath), { recursive: true });
          fs.writeFileSync(targetPath, content, 'utf8');
          sendJson(res, 200, {
            ok: true,
            filePath: targetPath,
            filename: path.basename(targetPath),
            count: logs.length,
          });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          downloadUrl: '/api/logs/export',
          filename: defaultName,
          count: logs.length,
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/remote-pc/status') {
        const force = urlObj.searchParams.get('refresh') === '1';
        const status = await remotePcService.getStatus({ force });
        sendJson(res, 200, { ok: true, ...status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/remote-pc/start') {
        try {
          const status = await remotePcService.start();
          sendJson(res, 200, { ok: true, ...status });
        } catch (err) {
          sendJson(res, err.statusCode === 404 ? 404 : 500, { ok: false, error: err.message });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/remote-pc/stop') {
        try {
          const status = await remotePcService.stop();
          sendJson(res, 200, { ok: true, ...status });
        } catch (err) {
          sendJson(res, 500, { ok: false, error: err.message });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/remote-pc/refresh-password') {
        try {
          const status = await remotePcService.refreshTempPassword();
          sendJson(res, 200, { ok: true, ...status });
        } catch (err) {
          sendJson(res, 500, { ok: false, error: err.message });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/remote-pc/disconnect-session') {
        const result = remotePcService.disconnectSession();
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/remote-pc/config') {
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const status = await remotePcService.updateConfigAsync({
            audioEnabled: body.audioEnabled,
            autoLockScreen: body.autoLockScreen,
            verificationType: body.verificationType,
            updateFrequency: body.updateFrequency,
            customPassword: body.customPassword,
            receiveFilesPath: body.receiveFilesPath,
            autoStart: body.autoStart,
            preventSleep: body.preventSleep,
          });
          sendJson(res, 200, { ok: true, ...status });
        } catch (err) {
          sendJson(res, err.statusCode === 400 ? 400 : 500, { ok: false, error: err.message });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/remote-pc/launch') {
        const body = await readJsonBody(req).catch(() => ({}));
        try {
          const result = await remotePcDetector.launch({ theme: body.theme || 'dark' });
          pushLog({
            time: new Date().toISOString(),
            level: 'info',
            tag: 'REMOTE-PC',
            message: `已启动 vivo 远控 PC: ${result.exePath}`,
          });
          sendJson(res, 200, result);
        } catch (err) {
          sendJson(res, err.statusCode === 404 ? 404 : 500, { ok: false, error: err.message });
        }
        return;
      }

      if (req.method === 'GET' && pathname === '/api/account') {
        sendJson(res, 200, {
          ok: true,
          account: activeAccountMgr.getPublicAccount(),
          canNativeLogin: Boolean(onOpenLoginWindow),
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
        remotePcService.syncAccount(activeAccountMgr.account);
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
        remotePcService.syncAccount(null);
        if (notesManager && typeof notesManager.clearAccountState === 'function') notesManager.clearAccountState();
        else notesManager.clearDocumentsState();
        if (calendarManager && typeof calendarManager.clearAccountState === 'function') calendarManager.clearAccountState();
        if (albumManager && typeof albumManager.clearAccountState === 'function') albumManager.clearAccountState();
        if (recorderManager && typeof recorderManager.clearAccountState === 'function') recorderManager.clearAccountState();
        if (typeof onAccountLogout === 'function') {
          try {
            Promise.resolve(onAccountLogout()).catch(() => {});
          } catch (_) {}
        }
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

      if (req.method === 'POST' && pathname === '/api/account/cloud-sso-url') {
        const body = await readJsonBody(req);
        const serviceKey = String((body && body.service) || '').trim();
        const page = CLOUD_SERVICE_PAGES[serviceKey];
        if (!page) {
          sendJson(res, 400, { ok: false, error: '不支持的云服务页面' });
          return;
        }
        const raw = activeAccountMgr.getRawAccount();
        const loggedIn = Boolean(raw && raw.openId && raw.token);
        let transferToken = '';
        if (loggedIn) {
          const tokRes = await activeAccountMgr.fetchCloudTransferToken(raw);
          if (tokRes && tokRes.ok && tokRes.token) {
            transferToken = tokRes.token;
          } else if (tokRes && tokRes.error) {
            pushLog({
              time: new Date().toISOString(),
              level: 'warn',
              tag: 'CLOUD-SVC',
              message: `获取 ${page.title} SSO 票据失败，回退直开网页: ${tokRes.error}`,
            });
          }
        }
        const url = activeAccountMgr.buildCloudServiceUrl(page.key, {
          transferToken,
          openId: loggedIn ? raw.openId : '',
        });
        sendJson(res, 200, {
          ok: true,
          service: page.key,
          title: page.title,
          subtitle: page.subtitle,
          loggedIn,
          sso: Boolean(transferToken),
          url,
          targetUrl: page.url,
        });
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
        const screenPrivacy = body.screenPrivacy !== undefined
          ? Boolean(body.screenPrivacy)
          : Boolean(appPrefs.get().mirrorScreenPrivacy);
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
            screenPrivacy,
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
                await screenMirror.start(targetConn, { slot: s, screenPrivacy, onLog, onStateChange: broadcastFeatures });
                usedEngine = 'native';
              }
            }
          } else if (engine === 'native') {
            await screenMirror.start(targetConn, { slot: s, screenPrivacy, onLog, onStateChange: broadcastFeatures });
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

      if (req.method === 'POST' && pathname === '/api/mirror/screen-privacy') {
        const body = await readJsonBody(req);
        const slot = String(body.slot || '').trim() || activeSlot || 'phone';
        const enabled = Boolean(body.enabled);
        const status = await webMirror.setScreenPrivacy(slot, enabled);
        const nextPrefs = appPrefs.update({ mirrorScreenPrivacy: enabled });
        broadcastSse('app-prefs', nextPrefs);
        broadcastFeatures();
        sendJson(res, 200, { ok: true, screenPrivacy: enabled, screenMirror: getCombinedMirrorStatus(), webMirror: status });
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

      if (req.method === 'GET' && pathname === '/api/adb/mdns') {
        const services = await refreshMdnsServices();
        sendJson(res, 200, { ok: true, services });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/adb/music/state') {
        sendJson(res, 200, { ok: true, music: adbMusic.getState() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/adb/music/refresh') {
        const music = await adbMusic.refresh();
        sendJson(res, 200, { ok: true, music });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/adb/music/device') {
        const body = await readJsonBody(req);
        const serial = String((body && body.serial) || 'auto').trim() || 'auto';
        const music = await adbMusic.setSelectedSerial(serial);
        sendJson(res, 200, { ok: true, music });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/adb/music/control') {
        const body = await readJsonBody(req);
        const result = await adbMusic.control(body && body.action, body || {});
        const statusCode = result.ok ? 200 : result.unsupported ? 501 : 400;
        sendJson(res, statusCode, { ...result, music: adbMusic.getState() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/adb/music/cover') {
        const key = String(urlObj.searchParams.get('key') || '').trim();
        const cover = adbMusic.getCover(key);
        if (!cover) {
          sendJson(res, 404, { ok: false, error: '封面未缓存' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': cover.contentType || 'image/jpeg',
          'Content-Length': cover.buffer.length,
          'Cache-Control': 'public, max-age=300',
        });
        res.end(cover.buffer);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/adb/music/app-icon') {
        const pkg = String(urlObj.searchParams.get('pkg') || '').trim();
        const icon = adbMusic.getAppIcon(pkg);
        if (!icon) {
          sendJson(res, 404, { ok: false, error: '应用图标未缓存' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': icon.contentType || 'image/png',
          'Content-Length': icon.buffer.length,
          'Cache-Control': 'public, max-age=600',
        });
        res.end(icon.buffer);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/adb/music/spectrum') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        adbMusicVisualizer.attachClient(res);
        req.on('close', () => {
          adbMusicVisualizer.detachClient(res);
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/adb/wireless-auto') {
        autoConnectSuspended = false;
        const body = await readJsonBody(req);
        const slot = String((body && body.slot) || '').trim();
        const rawIp = String((body && body.ip) || '').trim();
        const targetConn = slot && registry.has(slot) ? registry.get(slot) : null;
        if (targetConn && targetConn.status === 'connected' && targetConn.mode !== 'adb') {
          const autoRes = await autoConnectWirelessAdbForSlot(slot, targetConn, { force: true, fallback5555: true });
          sendJson(res, autoRes.ok ? 200 : 409, autoRes);
          return;
        }
        const effectiveIp = isLanIpv4(rawIp) ? rawIp : resolveSlotLanIp(targetConn);
        if (!effectiveIp) {
          sendJson(res, 400, { ok: false, error: '缺少有效的设备局域网 IP 地址', mdnsServices: lastMdnsServices });
          return;
        }
        const { mdnsServices, candidates } = await findWirelessPortCandidatesForIp(effectiveIp, slot);
        for (const cand of candidates) {
          try {
            await adbManager.connectWireless(cand.ip, cand.port);
            const devices = await adbManager.listDevices().catch(() => lastUsbDevices);
            applyAdbDevices(devices);
            await pollAdbBatteryLevels({ force: true }).catch(() => {});
            pushLog({
              time: new Date().toISOString(),
              level: 'info',
              tag: 'ADB',
              message: `自动连接无线 ADB 成功: ${cand.serial} (${cand.source})`,
            });
            sendJson(res, 200, {
              ok: true,
              serial: cand.serial,
              ip: cand.ip,
              port: cand.port,
              source: cand.source,
              mdnsServices,
              devices,
              connections: getConnectionsPayload(),
            });
            return;
          } catch (_) {
            // continue to next candidate
          }
        }
        sendJson(res, 409, {
          ok: false,
          ip: effectiveIp,
          mdnsServices,
          error: '未发现可用的无线调试端口（请确认设备已开启无线调试并完成过一次配对）',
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
        autoConnectSuspended = false;
        const body = await readJsonBody(req);
        let result;
        try {
          result = await adbManager.connectWireless(body.ip, body.port);
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          const cleanIp = String(body.ip || '').trim();
          const cleanPort = Number(body.port) || 5555;
          const targetSer = `${cleanIp}:${cleanPort}`;
          const isMdnsDiscovered =
            cleanPort !== 5555 &&
            Array.isArray(lastMdnsServices) &&
            lastMdnsServices.some((s) => s && s.serial === targetSer);
          if (/failed to connect/i.test(msg) && isMdnsDiscovered) {
            throw new Error(`${msg}（该动态端口已通过 mDNS 发现但被设备拒绝，请先在「配对」中用手机配对码配对一次）`);
          }
          throw err;
        }
        const devices = await adbManager.listDevices().catch(() => lastUsbDevices);
        applyAdbDevices(devices);
        await pollAdbBatteryLevels({ force: true }).catch(() => {});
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

      if (req.method === 'POST' && pathname === '/api/adb/stylus/refresh') {
        const body = await readJsonBody(req).catch(() => ({}));
        const slot = String((body && body.slot) || '').trim();
        await pollAdbBatteryLevels({ force: true, slots: slot ? [slot] : null });
        sendJson(res, 200, { ok: true, connections: getConnectionsPayload() });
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
            await autoConnectWirelessAdbForSlot(slot, target, { force: true, fallback5555: true }).catch((err) => {
              pushLog({
                time: new Date().toISOString(),
                level: 'warn',
                tag: 'ADB',
                message: `${slot} 无线 ADB 自动连接失败: ${err.message}`,
              });
            });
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
        await pollAdbBatteryLevels({ force: true }).catch(() => {});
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
        if (webExtScreen.sessions.size === 0) extTouchInput.stop();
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
          sourceKind: (body && body.sourceKind) || '',
          targetBounds: (body && body.targetBounds) || null,
          windowHwnd: Number((body && body.windowHwnd) || 0),
          width: Number((body && body.width) || 1920),
          height: Number((body && body.height) || 1080),
          fps: Number((body && body.fps) || 60),
          bitrate: Number((body && body.bitrate) || 8000000),
          allowTouch: body && body.allowTouch !== undefined ? Boolean(body.allowTouch) : true,
          autoOpenBrowserOnDevice: body && body.autoOpenBrowserOnDevice !== undefined ? Boolean(body.autoOpenBrowserOnDevice) : true,
        });
        broadcastFeatures();
        sendJson(res, 200, { ok: true, webExtScreen: webExtScreen.getStatus(), extScreen: getCombinedExtScreenStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/extscreen/web/reopen') {
        const body = await readJsonBody(req);
        const slot = String((body && body.slot) || activeSlot || 'pad').trim();
        const result = await webExtScreen.reopenOnDevice(slot);
        broadcastFeatures();
        sendJson(res, result.ok ? 200 : 400, { ...result, webExtScreen: webExtScreen.getStatus(), extScreen: getCombinedExtScreenStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/extscreen/web/stop') {
        const body = await readJsonBody(req);
        webExtScreen.stop((body && body.slot) || 'all');
        if (webExtScreen.sessions.size === 0) extTouchInput.stop();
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

      if (req.method === 'POST' && pathname === '/api/camera/open-preview-window') {
        if (typeof onOpenCameraPreviewWindow === 'function') {
          onOpenCameraPreviewWindow();
          sendJson(res, 200, { ok: true, native: true, url: '/camera-preview.html' });
          return;
        }
        sendJson(res, 200, { ok: true, native: false, url: '/camera-preview.html' });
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

      // ===== VDFS 虚拟磁盘 =====
      if (req.method === 'GET' && pathname === '/api/vdfs/status') {
        if (urlObj.searchParams.get('refresh') === '1') {
          await vdfsManager.checkDriver({ force: true });
        }
        sendJson(res, 200, { ok: true, vdfs: vdfsManager.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/vdfs/start') {
        const body = await readJsonBody(req);
        const slot = String((body && body.slot) || activeSlot || 'phone').trim();
        const cloudDeviceId = String((body && body.cloudDeviceId) || '').trim();
        const targetConn = cloudDeviceId ? null : getTargetConnector(slot);
        const vdfs = await vdfsManager.start(slot, targetConn, { cloudDeviceId });
        broadcastSse('vdfs-status', vdfs);
        broadcastFeatures();
        sendJson(res, 200, { ok: true, vdfs });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/vdfs/stop') {
        const body = await readJsonBody(req);
        const slot = body && body.all ? 'all' : String((body && body.slot) || 'all').trim();
        const vdfs = await vdfsManager.stop(slot);
        broadcastSse('vdfs-status', vdfs);
        broadcastFeatures();
        sendJson(res, 200, { ok: true, vdfs });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/vdfs/open-folder') {
        const body = await readJsonBody(req).catch(() => ({}));
        const mountPath = vdfsManager.openMountFolder(String((body && body.slot) || activeSlot || '').trim());
        sendJson(res, 200, { ok: true, path: mountPath });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/vdfs/open-file') {
        const body = await readJsonBody(req);
        const slot = String((body && body.slot) || activeSlot || 'phone').trim();
        const filePath = String((body && body.path) || '').trim();
        const cloudDeviceId = String((body && body.cloudDeviceId) || '').trim();
        if (!filePath) {
          sendJson(res, 400, { ok: false, error: '缺少 path 参数' });
          return;
        }
        if (DANGEROUS_OPEN_EXT_RE.test(path.basename(filePath))) {
          sendJson(res, 400, { ok: false, error: '出于安全原因，禁止直接打开可执行文件或脚本，请先下载到电脑' });
          return;
        }
        const targetConn = cloudDeviceId ? null : getTargetConnector(slot);
        const opened = await vdfsManager.openFile(slot, targetConn, filePath, { cloudDeviceId });
        sendJson(res, 200, opened);
        return;
      }

      // ===== 可浏览虚拟盘 (WebDAV) =====
      if (req.method === 'GET' && pathname === '/api/drive/status') {
        sendJson(res, 200, { ok: true, drive: webdavDrive.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/drive/mount') {
        const body = await readJsonBody(req);
        const slot = String((body && body.slot) || activeSlot || 'phone').trim();
        const driveLetter = String((body && body.driveLetter) || '').trim();
        const cloudDeviceId = String((body && body.cloudDeviceId) || '').trim();
        const allowElevation = Boolean(body && body.allowElevation);
        const drive = await webdavDrive.mount(slot, { driveLetter, allowElevation, cloudDeviceId });
        broadcastSse('drive-status', drive);
        broadcastFeatures();
        sendJson(res, 200, { ok: true, drive });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/drive/unmount') {
        const body = await readJsonBody(req);
        const slot = body && body.all ? 'all' : String((body && body.slot) || 'all').trim();
        const drive = await webdavDrive.unmount(slot);
        broadcastSse('drive-status', drive);
        broadcastFeatures();
        sendJson(res, 200, { ok: true, drive });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/drive/open') {
        const body = await readJsonBody(req).catch(() => ({}));
        const slot = String((body && body.slot) || activeSlot || 'phone').trim();
        const mountPath = webdavDrive.openDrive(slot);
        sendJson(res, 200, { ok: true, path: mountPath });
        return;
      }

      // ===== 云端跨网远程互联 (x-trans) =====
      if (req.method === 'GET' && pathname === '/api/cloud/status') {
        sendJson(res, 200, { ok: true, cloud: cloudManager.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/cloud/connect-ws') {
        const cloud = await cloudManager.connectWs();
        broadcastSse('cloud-status', cloud);
        broadcastFeatures();
        sendJson(res, 200, { ok: true, cloud });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/cloud/disconnect-ws') {
        const cloud = cloudManager.disconnectWs();
        broadcastSse('cloud-status', cloud);
        broadcastFeatures();
        sendJson(res, 200, { ok: true, cloud });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/cloud/connect-device') {
        const body = await readJsonBody(req);
        const cloudDeviceId = String((body && body.cloudDeviceId) || '').trim();
        const peer = await cloudManager.connectDevice(cloudDeviceId, {
          deviceName: String((body && body.deviceName) || '').trim(),
          deviceType: String((body && body.deviceType) || 'phone').trim(),
          timeout: Number((body && body.timeout) || 15),
          skipHandshake: Boolean(body && body.skipHandshake),
        });
        const cloud = cloudManager.getStatus();
        broadcastSse('cloud-status', cloud);
        broadcastFeatures();
        sendJson(res, 200, { ok: true, peer, cloud });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/cloud/disconnect-device') {
        const body = await readJsonBody(req);
        const cloudDeviceId = String((body && body.cloudDeviceId) || '').trim();
        const cloud = await cloudManager.disconnectDevice(cloudDeviceId);
        broadcastSse('cloud-status', cloud);
        broadcastFeatures();
        sendJson(res, 200, { ok: true, cloud });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/cloud/traffic') {
        const mod = urlObj.searchParams.get('module') || 'vdfs';
        const traffic = await cloudManager.queryTraffic(mod);
        sendJson(res, 200, { ok: true, traffic, cloud: cloudManager.getStatus() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/cloud/devices') {
        const remoteDeviceIds = cloudManager.wsConnected
          ? await cloudManager.queryConnectedDevices()
          : cloudManager.remoteDeviceIds;
        const cloud = cloudManager.getStatus();
        sendJson(res, 200, {
          ok: true,
          remoteDeviceIds,
          knownDevices: cloud.knownDevices,
          peers: cloud.peers,
          cloud,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/cloud/probe') {
        const body = await readJsonBody(req);
        const cloudDeviceId = String((body && body.cloudDeviceId) || '').trim();
        const router = String((body && body.router) || '/baseinfo').trim();
        const params = (body && body.params) || {};
        const result = await cloudManager.request(cloudDeviceId, router, params);
        sendJson(res, 200, { ok: true, result });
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

      // ===== 手写笔直连与按键遥控（Windows WinRT BLE GATT + SendInput） =====
      if (req.method === 'GET' && pathname === '/api/stylus/status') {
        sendJson(res, 200, { ok: true, stylus: vivoStylus.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/stylus/scan') {
        const body = await readJsonBody(req);
        const result = await vivoStylus.scan(
          body && body.timeoutMs ? Number(body.timeoutMs) : 5000,
          { includeAll: Boolean(body && body.includeAll) }
        );
        sendJson(res, 200, { ...result, stylus: vivoStylus.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/stylus/connect') {
        const body = await readJsonBody(req);
        const status = await vivoStylus.connect({
          mac: (body && body.mac) || '',
          name: (body && body.name) || '',
          demo: Boolean(body && body.demo),
          demoModel: (body && body.demoModel) ? String(body.demoModel) : '',
        });
        sendJson(res, 200, { ok: true, stylus: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/stylus/demo-simulate') {
        const body = await readJsonBody(req);
        const result = vivoStylus.simulateDemoEvent(body || {});
        sendJson(res, result.ok ? 200 : 400, result.ok ? result : { ...result, stylus: vivoStylus.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/stylus/disconnect') {
        const status = vivoStylus.disconnect();
        sendJson(res, 200, { ok: true, stylus: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/stylus/refresh') {
        const triggered = vivoStylus.refresh();
        sendJson(res, 200, { ok: true, triggered, stylus: vivoStylus.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/stylus/config') {
        const body = await readJsonBody(req);
        const status = vivoStylus.updateConfig(body || {});
        sendJson(res, 200, { ok: true, stylus: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/stylus/test-action') {
        const body = await readJsonBody(req);
        const result = await vivoStylus.testAction(body && body.action ? String(body.action) : '');
        sendJson(res, result.ok ? 200 : 400, { ...result, stylus: vivoStylus.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/stylus/learn') {
        const body = await readJsonBody(req);
        const status = body && body.clear
          ? vivoStylus.clearLearnEvents()
          : vivoStylus.setLearnMode(Boolean(body && body.active));
        sendJson(res, 200, { ok: true, stylus: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/stylus/learn/ignore') {
        const body = await readJsonBody(req);
        const status = vivoStylus.updateLearnIgnores({
          charUuid: body && body.charUuid ? String(body.charUuid) : '',
          hex: body && body.hex ? String(body.hex) : '',
          remove: Boolean(body && body.remove),
          reset: Boolean(body && body.reset),
        });
        sendJson(res, 200, { ok: true, stylus: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/stylus/learned/save') {
        const body = await readJsonBody(req);
        const result = vivoStylus.upsertLearnedGesture(body || {});
        sendJson(res, result.ok ? 200 : 400, result.ok ? result : { ...result, stylus: vivoStylus.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/stylus/learned/delete') {
        const body = await readJsonBody(req);
        const result = vivoStylus.deleteLearnedGesture(body && body.id ? String(body.id) : '');
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/stylus/profile/export') {
        sendJson(res, 200, { ok: true, profile: vivoStylus.exportProfile() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/stylus/profile/import') {
        const body = await readJsonBody(req);
        const payload = body && body.profile && typeof body.profile === 'object' ? body.profile : body;
        const result = vivoStylus.importProfile(payload);
        sendJson(res, result.ok ? 200 : 400, result.ok ? result : { ...result, stylus: vivoStylus.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/stylus/overlay') {
        const body = await readJsonBody(req);
        const status = vivoStylus.setOverlayState(body || {});
        sendJson(res, 200, { ok: true, stylus: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/stylus/hardware') {
        const body = await readJsonBody(req);
        const status = vivoStylus.setHardwareOptions(body || {});
        sendJson(res, 200, { ok: true, stylus: status });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/stylus/app-rules') {
        const body = await readJsonBody(req);
        const status = vivoStylus.updateAppProfileRules(body || {});
        sendJson(res, 200, { ok: true, stylus: status });
        return;
      }

      const isDemoConnector = (conn) => Boolean(conn && (conn.mode === 'demo' || (conn.deviceInfo && conn.deviceInfo.isDemoDevice)));

      if (req.method === 'POST' && pathname === '/api/fm/auth') {
        const body = await readJsonBody(req);
        const targetConn = getTargetConnector(body.slot);
        if (isDemoConnector(targetConn)) {
          sendJson(res, 200, { ok: true, granted: true, demo: true });
          return;
        }
        const authRes = await fileManager.requestPermission(targetConn);
        sendJson(res, 200, { ok: true, ...authRes });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fm/list') {
        const body = await readJsonBody(req);
        const targetConn = getTargetConnector(body.slot);
        if (isDemoConnector(targetConn)) {
          sendJson(res, 200, {
            ok: true,
            items: [],
            raw: null,
            listSource: 'demo',
            resolvedPath: String(body.path || body.data || '/'),
            innerRoot: '/storage/emulated/0',
            adbBound: false,
            demo: true,
          });
          return;
        }
        const targetSlot =
          String(body.slot || '').trim() ||
          (registry.entries().find(([, c]) => c === targetConn) || [])[0] ||
          activeSlot ||
          'phone';
        if (!targetConn || targetConn.status !== 'connected') {
          const isPad = String(targetSlot).toLowerCase().startsWith('pad');
          const cPeers = Array.from((cloudManager && cloudManager.peers ? cloudManager.peers.values() : [])).filter(
            (p) => p && p.status === 'connected'
          );
          const cPeer = cPeers.find((p) => (String(p.deviceType || '').toLowerCase() === 'pad') === isPad);
          if (cPeer) {
            const reqType = body.type || 'REQUEST_POSTS_FILELIST';
            const reqData =
              reqType === 'REQUEST_POSTS_FILELIST'
                ? normalizeListPath(body.path || body.data || '/', '/storage/emulated/0')
                : (body.path || body.data || '');
            const resp = await cloudManager.request(
              cPeer.cloudDeviceId,
              '/pc_file_manager/channel',
              {
                category: body.category || '',
                type: reqType,
                data: reqData,
                fileCount: Number(body.fileCount) || 0,
                pageIndex: Number(body.pageIndex) || 0,
                pageNumber: Number(body.pageNumber) || 100,
                sortCondition: body.sortCondition !== undefined ? Number(body.sortCondition) : 0,
                groupBy: body.groupBy !== undefined ? Number(body.groupBy) : 0,
                firstFlag: Boolean(body.firstFlag),
              },
              {
                sourceModule: CLOUD_MODULES.FM_PC,
                targetModule: CLOUD_MODULES.CONNECT_MOBILE,
                timeoutMs: 12000,
              }
            );
            sendJson(res, 200, {
              ok: true,
              raw: resp && resp.data,
              items: normalizeFileItems(resp && resp.data),
              listSource: 'cloud',
              innerRoot: '/storage/emulated/0',
              adbBound: false,
            });
            return;
          }
        }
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

      if (req.method === 'GET' && pathname === '/api/fm/search') {
        const key = urlObj.searchParams.get('key') || '';
        const slot = urlObj.searchParams.get('slot') || activeSlot || 'phone';
        const targetConn = getTargetConnector(slot);
        if (isDemoConnector(targetConn)) {
          sendJson(res, 200, { ok: true, items: [], raw: null, demo: true });
          return;
        }
        const searchRes = await fileManager.searchFiles(targetConn, key, 100, {
          adbManager,
          adbSerial: resolveSlotAdbSerial(slot, targetConn),
        });
        sendJson(res, 200, { ok: true, ...searchRes });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/search/global') {
        const q = urlObj.searchParams.get('q') || '';
        const rawLimit = Number(urlObj.searchParams.get('limit'));
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.round(rawLimit)) : 12;
        const includeDevices = urlObj.searchParams.get('includeDevices') !== '0';
        const searchRes = await performGlobalSearch({
          query: q,
          limit,
          includeDevices,
          notesManager,
          calendarManager,
          recorderManager,
          registry,
          fileManager,
          adbManager,
          resolveSlotAdbSerial,
        });
        sendJson(res, 200, searchRes);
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

      if (req.method === 'POST' && pathname === '/api/fm/open-native') {
        const body = await readJsonBody(req);
        const slot = String((body && body.slot) || activeSlot || 'phone').trim();
        const filePath = String((body && body.path) || '').trim();
        if (!filePath) {
          sendJson(res, 400, { ok: false, error: '缺少 path 参数' });
          return;
        }
        if (DANGEROUS_OPEN_EXT_RE.test(path.basename(filePath))) {
          sendJson(res, 400, { ok: false, error: '出于安全原因，禁止直接打开可执行文件或脚本，请先下载到电脑' });
          return;
        }
        const targetConn = getTargetConnector(slot);
        if (!targetConn || targetConn.status !== 'connected') {
          sendJson(res, 400, { ok: false, error: '设备未连接' });
          return;
        }
        const isAdb = String(targetConn.mode || '').toLowerCase() === 'adb';
        const vdfsSt = vdfsManager.getStatus();
        const vdfsSlotActive = Boolean(vdfsSt.slots && vdfsSt.slots[slot] && vdfsSt.slots[slot].active);
        const vdfsDriverReady = Boolean(vdfsSt.driver && vdfsSt.driver.running);

        // Tier 1: Official VDFS direct-open (vivo Near + vdfs.exe + Dokan2)
        if (!isAdb && vdfsSt.available && (vdfsSlotActive || vdfsDriverReady)) {
          try {
            const vdfsRes = await vdfsManager.openFile(slot, targetConn, filePath, { autoStart: true });
            sendJson(res, 200, vdfsRes);
            return;
          } catch (err) {
            pushLog({
              time: new Date().toISOString(),
              level: 'warn',
              tag: 'VDFS',
              message: `VDFS 直开失败，自动降级: ${err.message}`,
            });
          }
        }

        // Tier 2: Mounted WebDAV virtual drive (all Near devices, supports save-back)
        const drivePath = webdavDrive.mapRemotePathToDrivePath(slot, filePath);
        if (drivePath) {
          const dSt = webdavDrive.getStatus();
          const dSlot = (dSt.slots && dSt.slots[slot]) || {};
          webdavDrive.openFile(drivePath);
          sendJson(res, 200, {
            ok: true,
            mode: 'webdav',
            path: drivePath,
            driveLetter: dSlot.driveLetter || '',
            saveBackSupported: true,
          });
          return;
        }

        // Tier 3: Temporary local cache download & open with default app
        const cacheDir = openCacheDir;
        fs.mkdirSync(cacheDir, { recursive: true });
        const safeBase = path.basename(filePath).replace(/[<>:"/\\|?*\x00-\x1f&^%;!]/g, '_') || 'file.bin';
        const hashPrefix = crypto.createHash('md5').update(`${slot}:${filePath}`).digest('hex').slice(0, 8);
        const tempDest = path.join(cacheDir, `${hashPrefix}_${safeBase}`);
        await fileManager.streamDownloadToFile(targetConn, filePath, tempDest, {
          adbManager,
          adbSerial: resolveSlotAdbSerial(slot, targetConn),
        });
        webdavDrive.openFile(tempDest);
        sendJson(res, 200, {
          ok: true,
          mode: 'temp',
          path: tempDest,
          saveBackSupported: false,
        });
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
        if (DANGEROUS_OPEN_EXT_RE.test(path.basename(filePath))) {
          sendJson(res, 400, { ok: false, error: '出于安全原因，禁止直接打开可执行文件或脚本，请先下载到电脑' });
          return;
        }
        const targetConn = getTargetConnector(slot);
        if (!targetConn || targetConn.status !== 'connected') {
          const isPad = String(slot).toLowerCase().startsWith('pad');
          const cPeers = Array.from((cloudManager && cloudManager.peers ? cloudManager.peers.values() : [])).filter(
            (p) => p && p.status === 'connected'
          );
          const cPeer = cPeers.find((p) => (String(p.deviceType || '').toLowerCase() === 'pad') === isPad);
          if (cPeer) {
            await cloudManager.streamForwardFile(cPeer.cloudDeviceId, filePath, res, {
              inline,
              rangeHeader: req.headers.range || '',
            });
            return;
          }
        }
        await fileManager.streamDownload(targetConn, filePath, res, {
          inline,
          rangeHeader: req.headers.range || '',
          adbManager,
          adbSerial: resolveSlotAdbSerial(slot, targetConn),
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/fm/thumb') {
        const filePath = urlObj.searchParams.get('path') || '';
        const slot = urlObj.searchParams.get('slot') || activeSlot || 'phone';
        const rawW = Number(urlObj.searchParams.get('w')) || 320;
        const maxW = Math.max(80, Math.min(640, Math.round(rawW)));
        if (!filePath) {
          sendJson(res, 400, { ok: false, error: '缺少 path 参数' });
          return;
        }
        if (DANGEROUS_OPEN_EXT_RE.test(path.basename(filePath))) {
          sendJson(res, 400, { ok: false, error: '出于安全原因，禁止直接打开可执行文件或脚本，请先下载到电脑' });
          return;
        }
        if (/\.(mp4|mkv|mov|avi|webm|3gp|flv|m4v)$/i.test(filePath)) {
          res.writeHead(204, { 'Cache-Control': 'private, max-age=600' });
          res.end();
          return;
        }
        const cacheKey = `${slot}|${maxW}|${filePath}`;
        if (thumbCache.has(cacheKey)) {
          const hit = thumbCache.get(cacheKey);
          thumbCache.delete(cacheKey);
          thumbCache.set(cacheKey, hit);
          res.writeHead(200, {
            'Content-Type': hit.contentType,
            'Content-Length': hit.buf.length,
            'Cache-Control': 'private, max-age=600',
          });
          res.end(hit.buf);
          return;
        }
        let pending = thumbInFlight.get(cacheKey);
        if (!pending) {
          const targetConn = getTargetConnector(slot);
          const adbSerial = resolveSlotAdbSerial(slot, targetConn);
          pending = runWithThumbSlot(async () => {
            const rawBuf = await fileManager.fetchImageBuffer(targetConn, filePath, { adbManager, adbSerial });
            let outBuf = rawBuf;
            let contentType = guessInlineMimeType(filePath);
            if (typeof createThumbnailBuffer === 'function') {
              try {
                const resized = createThumbnailBuffer(rawBuf, { maxSize: maxW, quality: 72 });
                if (Buffer.isBuffer(resized) && resized.length > 0) {
                  outBuf = resized;
                  contentType = 'image/jpeg';
                }
              } catch (_) {}
            }
            const entry = { buf: outBuf, contentType };
            thumbCache.set(cacheKey, entry);
            while (thumbCache.size > THUMB_CACHE_MAX) {
              const oldestKey = thumbCache.keys().next().value;
              thumbCache.delete(oldestKey);
            }
            return entry;
          }).finally(() => {
            thumbInFlight.delete(cacheKey);
          });
          thumbInFlight.set(cacheKey, pending);
        }
        try {
          const entry = await pending;
          res.writeHead(200, {
            'Content-Type': entry.contentType,
            'Content-Length': entry.buf.length,
            'Cache-Control': 'private, max-age=600',
          });
          res.end(entry.buf);
        } catch (err) {
          sendJson(res, 404, { ok: false, error: err && err.message ? err.message : '生成缩略图失败' });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fm/prepare-drag') {
        const body = await readJsonBody(req);
        const slot = String((body && body.slot) || activeSlot || 'phone');
        const rawItems = Array.isArray(body && body.items) ? body.items : [];
        if (!rawItems.length) {
          sendJson(res, 400, { ok: false, error: '缺少要拖出的文件列表' });
          return;
        }
        if (rawItems.length > 30) {
          sendJson(res, 400, { ok: false, error: '单次最多同时拖出 30 项' });
          return;
        }
        const targetConn = getTargetConnector(slot);
        const adbSerial = resolveSlotAdbSerial(slot, targetConn);
        pruneOldDragStaging();
        fs.mkdirSync(dragOutRoot, { recursive: true });
        const stagedFiles = [];
        let allCached = true;
        for (const raw of rawItems) {
          const itemPath = String((raw && (raw.path || raw.savePath)) || '').trim();
          if (!itemPath) continue;
          const isDir = Boolean(raw && raw.isDirectory);
          const rawName = String((raw && raw.name) || path.posix.basename(itemPath) || 'file.bin');
          const safeName = rawName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').trim() || 'file.bin';
          const size = Number(raw && raw.size) || 0;
          const mtime = Number(raw && raw.mtime) || 0;
          const hashKey = crypto.createHash('sha1').update(`${slot}|${itemPath}|${size}|${mtime}`).digest('hex').slice(0, 16);
          const subDir = path.join(dragOutRoot, hashKey);
          const targetName = isDir && targetConn.mode !== 'adb' && !safeName.toLowerCase().endsWith('.zip') ? `${safeName}.zip` : safeName;
          const destPath = path.join(subDir, targetName);
          if (fs.existsSync(destPath)) {
            try {
              const st = fs.statSync(destPath);
              if (st.isDirectory() || st.size > 0) {
                stagedFiles.push(destPath);
                continue;
              }
            } catch (_) {}
          }
          allCached = false;
          let inflight = dragPrepareInFlight.get(destPath);
          if (!inflight) {
            inflight = (async () => {
              fs.mkdirSync(subDir, { recursive: true });
              if (isDir && targetConn.mode !== 'adb') {
                const zipBuf = await fileManager.downloadBatchAsZip(targetConn, [itemPath], { adbManager, adbSerial });
                fs.writeFileSync(destPath, zipBuf);
              } else {
                await fileManager.streamDownloadToFile(targetConn, itemPath, destPath, {
                  adbManager,
                  adbSerial,
                  maxBytes: 0,
                  timeoutMs: 0,
                });
              }
              return destPath;
            })().finally(() => {
              dragPrepareInFlight.delete(destPath);
            });
            dragPrepareInFlight.set(destPath, inflight);
          }
          stagedFiles.push(await inflight);
        }
        sendJson(res, 200, { ok: true, files: stagedFiles, cached: allCached });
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
          await fileManager.streamDownloadToFile(targetConn, p, dest, {
            adbManager,
            adbSerial: serial,
            maxBytes: 0,
            timeoutMs: 0,
          });
          savedPaths.push(dest);
        }
        sendJson(res, 200, { ok: true, saveDir, savedPaths });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fm/incoming-decision') {
        const body = await readJsonBody(req);
        const transferId = String((body && body.transferId) || '').trim();
        const accept = Boolean(body && body.accept);
        const disableFutureWarn = Boolean(body && body.disableFutureWarn);
        const entry = transferId ? pendingIncomingTransfers.get(transferId) : null;
        if (!entry) {
          sendJson(res, 404, { ok: false, error: '未找到待确认的传输请求或已过期' });
          return;
        }
        pendingIncomingTransfers.delete(transferId);
        let prefs = null;
        if (disableFutureWarn) {
          prefs = appPrefs.update({ largeFileWarnEnabled: false });
          if (typeof onAppPrefsChanged === 'function') onAppPrefsChanged(prefs);
        }
        if (accept) {
          entry.startIncomingTransfer();
          sendJson(res, 200, { ok: true, accepted: true, ...(prefs ? { prefs } : {}) });
          return;
        }
        if (entry.conn && typeof entry.conn.sendWsMessage === 'function') {
          try {
            entry.conn.sendWsMessage(`TRANS_FILE_FAIL:${JSON.stringify({ failCount: entry.items.length, successCount: 0, failCode: 0 })}`);
          } catch (_) {}
        }
        sendJson(res, 200, { ok: true, accepted: false, ...(prefs ? { prefs } : {}) });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fm/upload') {
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        if (ct.includes('application/json')) {
          const body = await readJsonBody(req);
          const slot = String((body && body.slot) || activeSlot || 'phone');
          const targetDir = String((body && body.targetDir) || '/');
          const pathsList = Array.isArray(body && body.paths) ? body.paths.map(String).filter(Boolean) : [];
          if (!pathsList.length) {
            sendJson(res, 400, { ok: false, error: '缺少本地文件路径列表' });
            return;
          }
          const targetConn = getTargetConnector(slot);
          const taskId = crypto.randomUUID().replace(/-/g, '');
          const devName = (targetConn && targetConn.deviceInfo && targetConn.deviceInfo.mobileDeviceName) || slot;
          const filesPayload = pathsList.map((p) => ({ fileName: path.basename(p), filePath: p }));
          const uploadRes = await fileManager.uploadFilesWithProgress(targetConn, {
            files: filesPayload,
            targetDir,
            taskId,
            adbManager,
            adbSerial: resolveSlotAdbSerial(slot, targetConn),
            onProgress: (p) => upsertTransferProgress({ ...p, slot, deviceName: devName }),
          });
          broadcastFmChanged(slot, 'upload', { targetDir: uploadRes.targetDir || targetDir, fileNames: filesPayload.map((f) => f.fileName) });
          sendJson(res, 200, { ok: true, ...uploadRes });
          return;
        }
        const targetDir = urlObj.searchParams.get('targetDir') || '/';
        const fileName = urlObj.searchParams.get('fileName') || 'upload.bin';
        const slot = urlObj.searchParams.get('slot') || activeSlot;
        const targetConn = getTargetConnector(slot);
        const staged = await streamReqToTempFile(req, fileName);
        const taskId = crypto.randomUUID().replace(/-/g, '');
        const devName = (targetConn && targetConn.deviceInfo && targetConn.deviceInfo.mobileDeviceName) || slot;
        try {
          const uploadRes = await fileManager.uploadFilesWithProgress(targetConn, {
            files: [{ fileName, filePath: staged.filePath }],
            targetDir,
            taskId,
            adbManager,
            adbSerial: resolveSlotAdbSerial(slot, targetConn),
            onProgress: (p) => upsertTransferProgress({ ...p, slot, deviceName: devName }),
          });
          broadcastFmChanged(slot, 'upload', { targetDir: uploadRes.targetDir || targetDir, fileNames: [fileName] });
          sendJson(res, 200, { ok: true, ...uploadRes });
        } finally {
          try { fs.rmSync(staged.filePath, { force: true }); } catch (_) {}
        }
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
        const staged = await streamReqToTempFile(req, fileName);
        try {
          const uploadRes = await fileManager.uploadFilesWithProgress(targetConn, {
            files: [{ fileName, filePath: staged.filePath }],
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
        } finally {
          try { fs.rmSync(staged.filePath, { force: true }); } catch (_) {}
        }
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
        sendJson(res, 200, { ok: true, ...notesManager.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/sync') {
        const data = await notesManager.syncNotesAndBooks();
        sendJson(res, 200, { ok: true, ...data });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/notes/detail') {
        const guid = urlObj.searchParams.get('guid') || '';
        const note = await notesManager.getNoteDetail(guid);
        sendJson(res, 200, { ok: true, note });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/notebook/create') {
        const body = await readJsonBody(req);
        const result = await notesManager.createNoteBook(body.name || '');
        broadcastSse('notes-updated', { action: 'notebook-create', guid: '' });
        sendJson(res, 200, { ok: true, result, notebooks: notesManager.notebooks });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/save') {
        const body = await readJsonBody(req);
        const saved = await notesManager.saveNote(body);
        broadcastSse('notes-updated', { action: 'save', guid: saved.guid || '' });
        sendJson(res, 200, { ok: true, ...saved, notes: notesManager.notes });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/notes/delete') {
        const body = await readJsonBody(req);
        const guids = Array.isArray(body.guids) ? body.guids : [];
        const result = await notesManager.deleteNotes(guids);
        broadcastSse('notes-updated', { action: 'delete', guid: String(guids[0] || '') });
        sendJson(res, 200, { ok: true, result, notes: notesManager.notes });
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
              'X-Content-Type-Options': 'nosniff',
              'Content-Security-Policy': "default-src 'none'; sandbox",
            });
            res.end(slice);
            return;
          }
          res.writeHead(200, {
            'Content-Type': mime,
            'Accept-Ranges': 'bytes',
            'Content-Length': total,
            'Cache-Control': 'private, max-age=300',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox",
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

      /* ===== Cloud Documents API (原子笔记云端文档) ===== */
      if (req.method === 'GET' && pathname === '/api/docs/status') {
        sendJson(res, 200, {
          ok: true,
          loggedIn: Boolean(activeAccountMgr.getRawAccount()),
          ...notesManager.getDocumentsState(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/docs/sync') {
        const data = await notesManager.syncDocuments();
        sendJson(res, 200, { ok: true, ...data });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/docs/download') {
        const guid = urlObj.searchParams.get('guid') || '';
        const disposition = urlObj.searchParams.get('disposition') === 'inline' ? 'inline' : 'attachment';
        try {
          const item = await notesManager.downloadCloudDocument(guid);
          const safeName = sanitizeExportFileName(item.fileName, 'document');
          const docMime = String(item.contentType || 'application/octet-stream');
          const docHeaders = {
            'Content-Type': docMime,
            'Content-Length': item.buffer.length,
            'Content-Disposition': buildContentDisposition(safeName, disposition),
            'Cache-Control': 'private, max-age=120',
            'X-Content-Type-Options': 'nosniff',
          };
          if (/svg|html|xhtml|xml/i.test(docMime)) {
            docHeaders['Content-Security-Policy'] = "default-src 'none'; sandbox";
          }
          res.writeHead(200, docHeaders);
          res.end(item.buffer);
        } catch (err) {
          sendJson(res, err.statusCode === 404 ? 404 : err.statusCode === 400 ? 400 : 500, {
            ok: false,
            error: err.message,
          });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/docs/open-url') {
        const body = await readJsonBody(req);
        const guid = String(body.guid || '').trim();
        if (!guid) {
          sendJson(res, 400, { ok: false, error: '缺少文档 guid' });
          return;
        }
        let editUrl = '';
        let doc = null;
        let docType = 'other';
        try {
          const resUrl = await notesManager.getDocumentEditUrl(guid);
          editUrl = resUrl.url || '';
          doc = resUrl.doc || null;
          docType = resUrl.docType || 'other';
        } catch (_) {
          doc = await notesManager.getDocumentDetail(guid).catch(() => null);
          docType = (doc && doc.docType) || 'other';
        }
        if (!doc) {
          sendJson(res, 404, { ok: false, error: '未找到对应的云端文档' });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          editUrl,
          downloadUrl: `/api/docs/download?guid=${encodeURIComponent(guid)}&disposition=inline`,
          docType,
          doc,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/docs/upload') {
        const rawFileName = req.headers['x-file-name'] || urlObj.searchParams.get('name') || '';
        let fileName = '';
        try {
          fileName = decodeURIComponent(String(rawFileName));
        } catch (_) {
          fileName = String(rawFileName);
        }
        const lastModified = Number(req.headers['x-last-modified']) || Date.now();
        const buffer = await readBinaryBody(req, 100 * 1024 * 1024);
        const result = await notesManager.uploadCloudDocument({ fileName, buffer, lastModified });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/docs/rename') {
        const body = await readJsonBody(req);
        const result = await notesManager.renameCloudDocument(body.guid, body.name);
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/docs/delete') {
        const body = await readJsonBody(req);
        const result = await notesManager.deleteCloudDocument(body.guid);
        sendJson(res, 200, result);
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
        const data = await calendarManager.syncAll();
        try { evaluateCalendarReminders(); } catch (_) {}
        sendJson(res, 200, { ok: true, ...data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/calendar/event/save') {
        const body = await readJsonBody(req);
        const result = await calendarManager.saveEvent(body);
        try { evaluateCalendarReminders(); } catch (_) {}
        broadcastSse('calendar-updated', { action: 'save', guid: String((body && body.guid) || (result && result.guid) || '') });
        sendJson(res, 200, {
          ok: true,
          result,
          calendars: calendarManager.calendars,
          events: calendarManager.events,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/calendar/reminder/test') {
        const prefs = appPrefs.get();
        const tz = resolveEffectiveTimeZone(prefs.calendarTimezone);
        const nowMs = Date.now();
        const alert = {
          kind: 'calendar-reminder',
          guid: '',
          title: '日程提醒测试 · vivo 轻连',
          body: `当前时间 ${formatTimeInTimeZone(nowMs, tz)}（${tz}）· Windows 日程通知工作正常`,
          startTime: nowMs,
          leadMinutes: 0,
          timezone: tz,
        };
        if (typeof onDesktopNotify === 'function') {
          try { onDesktopNotify(alert); } catch (_) {}
        }
        broadcastSse('calendar-reminder', alert);
        sendJson(res, 200, {
          ok: true,
          alert,
          nativeNotified: typeof onDesktopNotify === 'function',
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/calendar/event/delete') {
        const body = await readJsonBody(req);
        const result = await calendarManager.deleteEvent(body.guid || '');
        broadcastSse('calendar-updated', { action: 'delete', guid: String((body && body.guid) || '') });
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
        const result = await recorderManager.syncAll({ registry });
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

      if (req.method === 'GET' && pathname === '/api/recorder/cloud-audio') {
        const metaId = String(urlObj.searchParams.get('metaId') || '').trim();
        const name = String(urlObj.searchParams.get('name') || '').trim();
        const domain = String(urlObj.searchParams.get('domain') || '').trim();
        const inline = urlObj.searchParams.get('inline') !== '0';
        if (!metaId) {
          sendJson(res, 400, { ok: false, error: '缺少 metaId 参数' });
          return;
        }
        try {
          const { upstream, fileName, contentType } = await recorderManager.fetchCloudAudioStream(metaId, {
            domain,
            fileName: name,
            rangeHeader: String(req.headers.range || ''),
            asMedia: true,
          });
          const status = Number(upstream && upstream.statusCode) || 200;
          const upHeaders = (upstream && upstream.headers) || {};
          const safeName = String(fileName || `${metaId}.m4a`).replace(/[<>:"/\\|?*\r\n]/g, '_') || `${metaId}.m4a`;
          const outHeaders = {
            'Content-Type': contentType || guessInlineMimeType(safeName),
            'Accept-Ranges': upHeaders['accept-ranges'] || 'bytes',
          };
          if (upHeaders['content-length']) outHeaders['Content-Length'] = upHeaders['content-length'];
          if (upHeaders['content-range']) outHeaders['Content-Range'] = upHeaders['content-range'];
          if (!inline) {
            outHeaders['Content-Disposition'] = buildContentDisposition(safeName);
          }
          res.writeHead(status, outHeaders);
          if (upstream && typeof upstream.pipe === 'function') {
            upstream.on('error', () => {
              if (!res.writableEnded) res.end();
            });
            res.on('close', () => {
              if (upstream && !upstream.destroyed && typeof upstream.destroy === 'function') {
                upstream.destroy();
              }
            });
            upstream.pipe(res);
          } else {
            res.end();
          }
        } catch (err) {
          const sc = err && err.statusCode ? Number(err.statusCode) : 502;
          sendJson(res, sc, { ok: false, error: err && err.message ? err.message : String(err) });
        }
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
        const result = await fileManager.deleteFiles(targetConn, [body.filePath]);
        recorderManager.deviceRecords = recorderManager.deviceRecords.filter(
          (r) => !(r.slot === slot && r.filePath === body.filePath)
        );
        sendJson(res, 200, { ok: true, result });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/album/cloud/list') {
        const mediaType = urlObj.searchParams.get('mediaType') || '';
        const rawMaxPages = Number(urlObj.searchParams.get('maxPages'));
        const maxPages = Number.isFinite(rawMaxPages) && rawMaxPages > 0 ? Math.min(60, Math.round(rawMaxPages)) : 30;
        const result = await albumManager.listMedia({ maxPages, pageSize: 200, mediaType });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === 'GET' && (pathname === '/api/album/cloud/thumb' || pathname === '/api/album/cloud/file')) {
        const isThumb = pathname === '/api/album/cloud/thumb';
        const metaId = String(urlObj.searchParams.get('metaId') || '').trim();
        if (!metaId) {
          sendJson(res, 400, { ok: false, error: '缺少 metaId' });
          return;
        }
        const rawW = Number(urlObj.searchParams.get('w'));
        const width = Number.isFinite(rawW) && rawW > 0 ? Math.min(1600, Math.round(rawW)) : 360;
        const inline = urlObj.searchParams.get('inline') === '1';
        const rangeHeader = !isThumb ? String(req.headers.range || '') : '';
        try {
          const { upstream, meta } = await albumManager.fetchMediaStream(metaId, { thumb: isThumb, width, rangeHeader });
          const status = Number(upstream && upstream.statusCode) || 200;
          const upHeaders = (upstream && upstream.headers) || {};
          const reqName = String(urlObj.searchParams.get('name') || (meta && meta.fileName) || `${metaId}.bin`).trim();
          const safeName = reqName.replace(/[<>:"/\\|?*\r\n]/g, '_') || `${metaId}.bin`;
          const outHeaders = {
            'Content-Type': upHeaders['content-type'] || guessInlineMimeType(safeName),
          };
          if (upHeaders['content-length']) outHeaders['Content-Length'] = upHeaders['content-length'];
          if (upHeaders['content-range']) outHeaders['Content-Range'] = upHeaders['content-range'];
          if (upHeaders['accept-ranges']) outHeaders['Accept-Ranges'] = upHeaders['accept-ranges'];
          if (isThumb) {
            outHeaders['Cache-Control'] = 'private, max-age=600';
          } else if (!inline) {
            outHeaders['Content-Disposition'] = buildContentDisposition(safeName);
          }
          res.writeHead(status, outHeaders);
          if (upstream && typeof upstream.pipe === 'function') {
            upstream.on('error', () => {
              if (!res.writableEnded) res.end();
            });
            res.on('close', () => {
              if (upstream && !upstream.destroyed && typeof upstream.destroy === 'function') {
                upstream.destroy();
              }
            });
            upstream.pipe(res);
          } else {
            res.end();
          }
        } catch (err) {
          const sc = err && err.statusCode ? Number(err.statusCode) : 502;
          sendJson(res, sc, { ok: false, error: err && err.message ? err.message : String(err) });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/album/cloud/delete') {
        const body = await readJsonBody(req);
        const list = Array.isArray(body && body.items)
          ? body.items
          : (Array.isArray(body && body.metaIds) ? body.metaIds : []);
        const forever = Boolean(body && body.forever);
        const result = await albumManager.removeMetas(list, { forever });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/album/cloud/save-to-pc') {
        const body = await readJsonBody(req);
        const metaIds = Array.isArray(body && body.metaIds) ? body.metaIds.map(String).filter(Boolean) : [];
        if (!metaIds.length) {
          sendJson(res, 400, { ok: false, error: '请选择要保存到电脑的云相册文件' });
          return;
        }
        const { saveDir } = resolvePcReceiveDir(customReceiveDir);
        fs.mkdirSync(saveDir, { recursive: true });
        const savedPaths = [];
        for (const metaId of metaIds) {
          const { upstream, meta } = await albumManager.fetchMediaStream(metaId, { thumb: false });
          const status = Number(upstream && upstream.statusCode) || 200;
          if (status >= 400) {
            if (upstream && typeof upstream.resume === 'function') upstream.resume();
            throw new Error(`下载云相册文件失败 (HTTP ${status})`);
          }
          const rawName = String((meta && meta.fileName) || `${metaId}.bin`);
          const safeBase = rawName.replace(/[<>:"/\\|?*\r\n]/g, '_').replace(/^\.+/, '') || `${metaId}.bin`;
          const ext = path.extname(safeBase);
          const stem = ext ? safeBase.slice(0, -ext.length) : safeBase;
          let dest = path.join(saveDir, safeBase);
          let seq = 1;
          while (fs.existsSync(dest)) {
            dest = path.join(saveDir, `${stem} (${seq})${ext}`);
            seq += 1;
          }
          await new Promise((resolve, reject) => {
            const ws = fs.createWriteStream(dest);
            ws.on('finish', resolve);
            ws.on('error', reject);
            upstream.on('error', reject);
            upstream.pipe(ws);
          });
          savedPaths.push(dest);
        }
        sendJson(res, 200, { ok: true, saveDir, targetDir: saveDir, savedPaths });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/es/status') {
        const esStatus = await vivoesBridge.queryAdapter();
        sendJson(res, 200, {
          ok: true,
          es: esStatus,
          service: activeServiceManager
            ? activeServiceManager.getStatus()
            : {
              mode: esStatus.available ? 'external' : 'none',
              running: Boolean(esStatus.available),
              lastError: esStatus.available ? '' : (esStatus.error || ''),
            },
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/es/start-service') {
        const body = await readJsonBody(req);
        if (!activeServiceManager) {
          activeServiceManager = new VivoEsServiceManager();
        }
        const allowElevation = body && body.allowElevation !== undefined ? Boolean(body.allowElevation) : true;
        const setAutoStart = body && body.setAutoStart !== undefined ? Boolean(body.setAutoStart) : true;
        const result = await activeServiceManager.ensureRunning(vivoesBridge, {
          account: activeAccountMgr.getRawAccount(),
          allowElevation,
          setAutoStart,
          onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'ES-SVC', message }),
        });
        const esStatus = await vivoesBridge.queryAdapter();
        sendJson(res, 200, {
          ok: true,
          result,
          es: esStatus,
          service: activeServiceManager.getStatus(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/es/scan-preconnect') {
        const devices = await vivoesBridge.scanPreconnect((level, message) => {
          pushLog({ time: new Date().toISOString(), level, tag: 'ES-PRE', message });
        });
        lastEsDevices = devices;
        for (const dev of devices || []) {
          const cid = String((dev && dev.raw && dev.raw.cloudDeviceId) || '').trim();
          if (cid) {
            cloudManager.rememberDevice({
              cloudDeviceId: cid,
              mobileDeviceId: String((dev && dev.deviceId) || ''),
              deviceName: String((dev && dev.deviceName) || 'vivo 设备'),
              deviceType: String((dev && dev.deviceType) || 'phone'),
            });
          }
        }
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
        autoConnectSuspended = false;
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
        const mdnsServices = await refreshMdnsServices().catch(() => lastMdnsServices);
        pushLog({
          time: new Date().toISOString(),
          level: 'info',
          tag: 'ADB',
          message: `刷新 USB 设备完成，发现 ${devices.length} 台设备`,
        });
        sendJson(res, 200, { ok: true, adbPath: adbManager.adbPath, devices, mdnsServices, connections: getConnectionsPayload() });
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
        if (!body.slot) {
          const hw = (queriedInfo && queriedInfo.hardwareId) || (cached && cached.hardwareId) || '';
          const matched = findConnectedSlotForIdentity({
            hardwareId: hw,
            serial,
            wirelessSerial: /:\d+$/.test(serial) ? serial : '',
            usbSerial: !/:\d+$/.test(serial) ? serial : '',
            ip: (queriedInfo && queriedInfo.wlanIp) || '',
          });
          if (matched && matched.connector.mode !== 'adb' && queriedInfo && queriedInfo.isVivoBrand) {
            activeSlot = matched.slot;
            if (typeof queriedInfo.batteryLevel === 'number') {
              applyAdbBatteryToConnector(matched.connector, queriedInfo);
            }
            if (lastUsbDevices.length) applyAdbDevices(lastUsbDevices);
            broadcastConnections();
            sendJson(res, 200, {
              ok: true,
              alreadyConnected: true,
              slot: matched.slot,
              connection: matched.connector.getSnapshot(),
              connections: getConnectionsPayload(),
            });
            return;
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
        autoConnectSuspended = false;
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
          for (const [k, c] of registry.entries()) {
            if (c && c.status === 'connected') markManualDisconnect(c);
            resetDemoConnector(k, c);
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
        if (targetConn && !resetDemoConnector(targetSlot, targetConn)) {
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

      const quickConnectSavedDevice = async (savedId, { fastOnly = false } = {}) => {
        const entry = savedDevices.get(savedId);
        if (!entry) throw new Error('未找到该历史设备记录');
        manualDisconnectedIds.delete(entry.id);

        const matchedConnected = findConnectedSlotForIdentity({
          hardwareId: entry.hardwareId,
          deviceId: entry.deviceId,
          usbSerial: entry.usbSerial,
          wirelessSerial: entry.wirelessSerial,
          ip: entry.lanIp || entry.wlanIp,
        });
        if (matchedConnected) {
          activeSlot = matchedConnected.slot;
          broadcastConnections();
          return {
            ok: true,
            alreadyConnected: true,
            slot: matchedConnected.slot,
            connection: matchedConnected.connector.getSnapshot(),
            strategy: 'already-connected',
          };
        }
        if (fastOnly && isVivoSavedEntry(entry)) {
          return {
            ok: false,
            skipped: true,
            reason: 'vivo-managed-by-preconnect',
          };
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

        // 3. Android 11+ mDNS wireless debugging auto-discovery (handles dynamic IP & ports)
        if (typeof adbManager.listMdnsConnectServices === 'function' || activeMdnsWatcher) {
          const watched =
            activeMdnsWatcher && typeof activeMdnsWatcher.getKnownServices === 'function'
              ? activeMdnsWatcher.getKnownServices()
              : [];
          const liveMdns =
            typeof adbManager.listMdnsConnectServices === 'function'
              ? await adbManager.listMdnsConnectServices().catch(() => [])
              : [];
          const mdnsList = mergeMdnsServiceLists(liveMdns, watched);
          const rankMdns = (svc) => {
            if (entry.hardwareId && svc.hardwareId && svc.hardwareId === entry.hardwareId) return 0;
            if (entry.wlanIp && svc.ip === entry.wlanIp) return 1;
            return 2;
          };
          const sortedMdns = mdnsList.slice().sort((a, b) => rankMdns(a) - rankMdns(b));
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
        autoConnectSuspended = false;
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
        const body = await readJsonBody(req);
        const maxRounds = Math.max(1, Math.min(10, Number(body && body.maxRounds) || 5));
        if (autoConnectSuspended) {
          sendJson(res, 200, {
            ok: true,
            suspended: true,
            roundsRun: 0,
            results: [],
            connections: getConnectionsPayload(),
            savedDevices: savedDevices.list(),
          });
          return;
        }
        let pending = savedDevices
          .list()
          .filter((d) => d.autoReconnect !== false && !manualDisconnectedIds.has(d.id) && !isVivoSavedEntry(d));
        const finalResults = new Map();
        let roundsRun = 0;
        let suspended = false;
        for (let round = 1; round <= maxRounds && pending.length > 0; round += 1) {
          if (autoConnectSuspended) {
            suspended = true;
            break;
          }
          roundsRun = round;
          const nextPending = [];
          for (const item of pending) {
            if (autoConnectSuspended) {
              suspended = true;
              break;
            }
            try {
              const r = await quickConnectSavedDevice(item.id, { fastOnly: true });
              const entry = { id: item.id, name: item.name, ...r, rounds: round };
              finalResults.set(item.id, entry);
              if (!r || !r.ok) {
                nextPending.push(item);
              }
            } catch (err) {
              finalResults.set(item.id, { id: item.id, name: item.name, ok: false, error: err.message, rounds: round });
              nextPending.push(item);
            }
          }
          if (suspended) break;
          pending = nextPending;
        }
        const results = Array.from(finalResults.values());
        sendJson(res, 200, {
          ok: true,
          suspended,
          roundsRun,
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
        if (targetPath && (isUncPath(targetPath) || targetPath.includes('\0'))) {
          sendJson(res, 400, { ok: false, error: '拒绝写入网络 UNC 或非法路径' });
          return;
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
      if (!isAllowedSameOriginRequest(req)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }
      const urlObj = new URL(req.url, 'http://127.0.0.1');
      if (requireApiAuth && !hasValidApiToken(req, urlObj)) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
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
    await safeStop(() => { if (adbClipboard && typeof adbClipboard.stopAll === 'function') adbClipboard.stopAll(); });
    await safeStop(() => { if (adbMusicVisualizer && typeof adbMusicVisualizer.stop === 'function') adbMusicVisualizer.stop(); });
    await safeStop(() => { if (adbMusic && typeof adbMusic.stop === 'function') adbMusic.stop(); });
    await safeStop(() => { if (webExtScreen && typeof webExtScreen.stop === 'function') webExtScreen.stop('all'); });
    await safeStop(() => { if (extTouchInput && typeof extTouchInput.stop === 'function') extTouchInput.stop(); });
    await safeStop(() => { if (taskRelay && typeof taskRelay.stop === 'function') taskRelay.stop(); });
    await safeStop(() => { if (screenMirror && typeof screenMirror.stop === 'function') screenMirror.stop('all'); });
    await safeStop(() => { if (webMirror && typeof webMirror.stop === 'function') webMirror.stop('all'); });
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
  const { server, registry, callbackServer, taskRelay, adbTaskRelay, adbClipboard, adbMusic, adbMusicVisualizer, webExtScreen, extTouchInput, keyMouse, cameraShare, pcMode, vivoTws, vivoStylus, remotePcDetector, remotePcService, vdfsManager, webdavDrive, cloudManager, vivoesAuthServer, vivoesBridge, accountManager, disconnectWirelessAdbOnExit } = createAppServer({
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
    await safeStop(() => { if (adbClipboard) adbClipboard.stopAll(); });
    await safeStop(() => { if (adbMusicVisualizer) adbMusicVisualizer.stop(); });
    await safeStop(() => { if (adbMusic) adbMusic.stop(); });
    await safeStop(() => { if (webExtScreen) webExtScreen.stop('all'); });
    await safeStop(() => { if (extTouchInput) extTouchInput.stop(); });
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
};
