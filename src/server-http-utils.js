'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const {
  sanitizeExportFileName,
  parseVnoteHtmlToBlocks,
  guessImageExtFromMime,
} = require('./note-export');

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

/**
 * Allow top-level Android browser navigation (e.g. `adb shell am start -a VIEW`)
 * to the read-only ADB extended-screen receiver page and its favicon over loopback.
 * Android browsers emit `Sec-Fetch-Site: cross-site` on Intent-launched navigations.
 */
function isAllowedExtClientPageRequest(req, pathname) {
  if (!req || String(req.method || '').toUpperCase() !== 'GET') return false;
  if (
    pathname !== '/ext-client.html'
    && pathname !== '/audio-client.html'
    && pathname !== '/icon.svg'
    && pathname !== '/favicon.ico'
  ) return false;
  const headers = req.headers || {};
  if (!isAllowedLoopbackHost(headers.host)) return false;
  const originRaw = String(headers.origin || '').trim();
  if (originRaw) return false;
  const mode = String(headers['sec-fetch-mode'] || '').trim().toLowerCase();
  if (mode && mode !== 'navigate' && mode !== 'no-cors') return false;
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
  let buffer;
  try {
    buffer = isBase64
      ? Buffer.from(m[3], 'base64')
      : Buffer.from(decodeURIComponent(m[3]), 'utf8');
  } catch (_) {
    return null;
  }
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
    vivoesService: { label: 'vivoesService', required: true, present: svcBundled, path: String(svc.exePath || svc.bundledExePath || svc.serviceBinPath || '').trim() },
    adb: {
      label: 'ADB',
      required: true,
      present: Boolean(adbPath && String(adbPath).trim() !== 'adb' && safeExists(adbPath)),
      path: adbPath && String(adbPath).trim() !== 'adb' ? String(adbPath).trim() : '',
    },
    vivoScreen: { label: 'vivoScreen 投屏', required: true, present: safeExists(screenMirrorExePath), path: String(screenMirrorExePath || '').trim() },
    pcMode: { label: 'PCMode 电脑模式', required: true, present: safeExists(pcModeExePath), path: String(pcModeExePath || '').trim() },
    vivoExtScreen: { label: 'VivoExtScreen 扩展屏', required: true, present: safeExists(extScreenExePath), path: String(extScreenExePath || '').trim() },
    vivorelay: { label: 'vivorelay 键鼠协同', required: true, present: safeExists(keyMouseExePath), path: String(keyMouseExePath || '').trim() },
    vivoCamera: { label: 'vCamera 共享摄像头', required: true, present: Boolean(cam.available), path: String(cam.exePath || cam.vCameraPath || '').trim() },
    vivoControl: { label: 'vivoControl 远控', required: false, present: Boolean(rpc.dependsAvailable), path: String(rpc.serviceExePath || rpc.clientExePath || '').trim() },
    vdfs: { label: 'VDFS 虚拟磁盘', required: false, present: Boolean(vdfs.available), path: String(vdfs.clientExePath || '').trim() },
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

module.exports = {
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
};
