'use strict';

const EventEmitter = require('events');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { resolvePhysicalDir, normalizeFileItems, normalizeListPath } = require('./file-manager');
const { CLOUD_MODULES } = require('./cloud-connect');

const DEFAULT_DRIVE_LETTERS = ['V:', 'W:', 'X:', 'Y:', 'Z:', 'U:', 'T:', 'S:'];
const LOCK_TTL_MS = 30 * 60 * 1000;
const WINDOWS_SHELL_NOISE = new Set([
  'desktop.ini',
  'autorun.inf',
  'thumbs.db',
  'folder.jpg',
  'folder.gif',
  '$recycle.bin',
  'system volume information',
]);

function isWindowsShellNoisePath(subPath) {
  const clean = String(subPath || '').replace(/\\/g, '/').trim();
  if (!clean || clean === '/') return false;
  const segs = clean.split('/').filter(Boolean).map((s) => s.toLowerCase());
  if (!segs.length) return false;
  return WINDOWS_SHELL_NOISE.has(segs[0]) || WINDOWS_SHELL_NOISE.has(segs[segs.length - 1]);
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function encodeUrlPathSegments(posixPath) {
  const clean = String(posixPath || '/').replace(/\\/g, '/');
  const parts = clean.split('/').filter(Boolean);
  if (!parts.length) return '/';
  return `/${parts.map((seg) => encodeURIComponent(seg)).join('/')}`;
}

function guessContentType(fileName) {
  const ext = path.posix.extname(String(fileName || '')).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.bmp') return 'image/bmp';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.mp4' || ext === '.m4v') return 'video/mp4';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mkv') return 'video/x-matroska';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.m4a') return 'audio/mp4';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.flac') return 'audio/flac';
  if (ext === '.txt' || ext === '.log' || ext === '.md') return 'text/plain; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.zip') return 'application/zip';
  if (ext === '.doc' || ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (ext === '.xls' || ext === '.xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (ext === '.ppt' || ext === '.pptx') return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  return 'application/octet-stream';
}

function defaultExecCmd(cmd, args = [], timeout = 8000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err && typeof err.code === 'number' ? err.code : err ? 1 : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        message: err ? String(err.message || err) : '',
      });
    });
  });
}

function isAllowedLoopbackDavRequest(req) {
  const hostRaw = String((req && req.headers && req.headers.host) || '').trim();
  if (hostRaw) {
    let host = hostRaw.toLowerCase();
    if (host.startsWith('[')) {
      const end = host.indexOf(']');
      if (end <= 0) return false;
      host = host.slice(1, end);
    } else {
      host = host.split(':')[0];
    }
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') return false;
  }
  const origin = String((req && req.headers && req.headers.origin) || '').trim();
  if (origin) return false;
  const sfs = String((req && req.headers && req.headers['sec-fetch-site']) || '').trim().toLowerCase();
  if (sfs === 'cross-site') return false;
  return true;
}

function defaultOpenPath(target, { isDir = false } = {}) {
  if (!target) return false;
  if (process.platform === 'win32') {
    const child = isDir
      ? spawn('explorer.exe', [target], { detached: true, stdio: 'ignore', windowsHide: false })
      : spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath $env:VIVO_OPEN_TARGET'],
          {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
            env: { ...process.env, VIVO_OPEN_TARGET: String(target) },
          }
        );
    if (child && typeof child.unref === 'function') child.unref();
    return true;
  }
  return false;
}

function drainRequestBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      if (size < maxBytes) {
        chunks.push(c);
        size += c.length;
      }
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(''));
  });
}

function normalizeDriveLetter(raw) {
  const s = String(raw || '').trim().toUpperCase();
  const m = s.match(/^([A-Z]):?\\?$/);
  return m ? `${m[1]}:` : '';
}

function sanitizeDriveLabel(raw, fallback = 'vivo 设备') {
  // eslint-disable-next-line no-control-regex
  const cleaned = String(raw || '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/[\\/:*?"<>|'\u2018\u2019\u201A\u201B]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  return cleaned || String(fallback || 'vivo 设备');
}

function buildMountPoints2Key(port, slot) {
  const p = Number(port) || 0;
  const s = String(slot || 'phone').trim().replace(/[^A-Za-z0-9_-]/g, '_') || 'phone';
  return `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\MountPoints2\\##127.0.0.1@${p}#DavWWWRoot#${s}`;
}

function extractLockToken(rawHeader) {
  const m = String(rawHeader || '').match(/opaquelocktoken:[^\s>)]+/i);
  return m ? m[0] : '';
}

function buildPropResponseXml(href, entry) {
  const isDir = Boolean(entry.isDir);
  const mtimeMs = Number(entry.mtimeMs) || Date.now();
  const d = new Date(mtimeMs);
  const lastModified = d.toUTCString();
  const creationDate = d.toISOString();
  const size = isDir ? 0 : Math.max(0, Math.floor(Number(entry.size) || 0));
  const displayName = entry.name || '';
  const etag = `"${crypto.createHash('md5').update(`${href}:${size}:${mtimeMs}`).digest('hex').slice(0, 16)}"`;
  const resType = isDir ? '<D:collection/>' : '';
  const contentType = isDir ? 'httpd/unix-directory' : guessContentType(displayName);
  return [
    '<D:response>',
    `<D:href>${escapeXml(href)}</D:href>`,
    '<D:propstat>',
    '<D:prop>',
    `<D:displayname>${escapeXml(displayName)}</D:displayname>`,
    `<D:resourcetype>${resType}</D:resourcetype>`,
    `<D:getcontentlength>${size}</D:getcontentlength>`,
    `<D:getlastmodified>${escapeXml(lastModified)}</D:getlastmodified>`,
    `<D:creationdate>${escapeXml(creationDate)}</D:creationdate>`,
    `<D:getetag>${escapeXml(etag)}</D:getetag>`,
    `<D:getcontenttype>${escapeXml(contentType)}</D:getcontenttype>`,
    '<D:supportedlock><D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry></D:supportedlock>',
    '</D:prop>',
    '<D:status>HTTP/1.1 200 OK</D:status>',
    '</D:propstat>',
    '</D:response>',
  ].join('');
}

/**
 * Zero-dependency loopback RFC 4918 WebDAV server + Windows `net use` virtual drive manager.
 * Mounts any connected Near device (vivo LAN/USB or generic Android ADB) as a browsable Windows drive letter.
 */
class WebDavDriveManager extends EventEmitter {
  constructor({
    connectors = {},
    fileManager = null,
    adbManager = null,
    cloudManager = null,
    getAdbSerialForSlot = null,
    execCmdFn = null,
    openPathFn = null,
    driveLetters = DEFAULT_DRIVE_LETTERS,
    cacheTtlMs = 2000,
    onLog = () => {},
    onStateChange = () => {},
  } = {}) {
    super();
    this.connectors = connectors;
    this.fileManager = fileManager;
    this.adbManager = adbManager;
    this.cloudManager = cloudManager;
    this.getAdbSerialForSlot = typeof getAdbSerialForSlot === 'function' ? getAdbSerialForSlot : () => '';
    this._execCmdFn = typeof execCmdFn === 'function' ? execCmdFn : defaultExecCmd;
    this._openPathFn = typeof openPathFn === 'function' ? openPathFn : defaultOpenPath;
    this.driveLetters = Array.isArray(driveLetters) && driveLetters.length ? driveLetters.map(normalizeDriveLetter).filter(Boolean) : DEFAULT_DRIVE_LETTERS;
    this.cacheTtlMs = Math.max(0, Number(cacheTtlMs) >= 0 && cacheTtlMs !== undefined ? Number(cacheTtlMs) : 2000);
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this.onStateChange = typeof onStateChange === 'function' ? onStateChange : () => {};

    this.server = null;
    this.port = 0;
    this._serverStartPromise = null;
    this._dirCache = new Map(); // `${slot}::${remoteDir}` -> { at, entries }
    this._dirInflight = new Map(); // `${slot}::${remoteDir}` -> Promise<entries>
    this._locks = new Map(); // token -> { slot, remotePath, expiresAt }
    this.slots = {}; // slot -> state
  }

  _log(level, message) {
    this.onLog(level, message);
  }

  _emitState() {
    const snap = this.getStatus();
    this.emit('state', snap);
    this.onStateChange(snap);
  }

  _ensureSlot(slot) {
    const key = String(slot || 'phone').trim() || 'phone';
    if (!this.slots[key]) {
      this.slots[key] = {
        mounted: false,
        mounting: false,
        serverReady: false,
        driveLetter: '',
        driveLabel: '',
        mountPath: '',
        webdavUrl: '',
        uncPath: '',
        transport: '',
        cloudDeviceId: '',
        needsWebClientElevation: false,
        lastError: '',
        _mountLabelRegKey: '',
      };
    }
    return this.slots[key];
  }

  _getConnector(slot) {
    return (this.connectors && this.connectors[slot]) || null;
  }

  _findCloudPeerForSlot(slot, cloudDeviceId = '') {
    if (!this.cloudManager || !this.cloudManager.peers) return null;
    const explicitId = String(cloudDeviceId || '').trim();
    if (explicitId && typeof this.cloudManager.resolveCloudPeer === 'function') {
      const hit = this.cloudManager.resolveCloudPeer(explicitId);
      if (hit && hit.status === 'connected') return hit;
    }
    const targetSlot = String(slot || '').trim();
    const peers = Array.from(this.cloudManager.peers.values()).filter((p) => p && p.status === 'connected');
    if (!peers.length) return null;
    const connEntries = Object.entries(this.connectors || {});
    const nearAliveIds = new Set();
    const nearAliveBySlot = new Set();
    for (const [s, c] of connEntries) {
      if (!c || (c.status !== 'connected' && c.status !== 'connecting')) continue;
      nearAliveBySlot.add(s);
      const id = String((c.deviceInfo && (c.deviceInfo.mobileDeviceId || c.deviceInfo.deviceId)) || '').trim();
      if (id) nearAliveIds.add(id);
    }
    const unmapped = peers.filter((p) => {
      const pid = String(p.mobileDeviceId || '').trim();
      return !pid || !nearAliveIds.has(pid);
    });
    const candidateSlots = ['phone', 'pad'];
    for (const [s] of connEntries) {
      if (s && !candidateSlots.includes(s)) candidateSlots.push(s);
    }
    if (targetSlot && !candidateSlots.includes(targetSlot)) candidateSlots.push(targetSlot);
    const usedSlots = new Set(nearAliveBySlot);
    for (const p of unmapped) {
      const dt = String(p.deviceType || '').trim().toLowerCase();
      const wantPad = dt === 'pad' || dt === '2';
      const freeSlot = candidateSlots.find(
        (s) => !usedSlots.has(s) && String(s).toLowerCase().startsWith('pad') === wantPad
      );
      if (freeSlot) {
        if (freeSlot === targetSlot) return p;
        usedSlots.add(freeSlot);
      }
    }
    return null;
  }

  _resolveTarget(slot, cloudDeviceId = '') {
    const conn = this._getConnector(slot);
    if (conn && conn.status === 'connected') {
      return { mode: 'near', conn, cloudPeer: null };
    }
    const st = this.slots[slot];
    const cloudPeer = this._findCloudPeerForSlot(slot, cloudDeviceId || (st && st.cloudDeviceId) || '');
    if (cloudPeer) {
      return { mode: 'cloud', conn: null, cloudPeer };
    }
    return null;
  }

  _resolveDeviceLabel(slot, target) {
    const key = String(slot || 'phone').trim() || 'phone';
    const fallback = /^pad/i.test(key) ? 'vivo 平板' : 'vivo 手机';
    if (!target) return fallback;
    if (target.mode === 'near' && target.conn) {
      const conn = target.conn;
      const d = conn.deviceInfo || {};
      const candidate = d.mobileDeviceName || conn.deviceName || d.model || d.product || '';
      return sanitizeDriveLabel(candidate, fallback);
    }
    if (target.mode === 'cloud' && target.cloudPeer) {
      const peer = target.cloudPeer;
      const candidate = peer.deviceName || peer.mobileDeviceId || peer.cloudDeviceId || '';
      return sanitizeDriveLabel(candidate, fallback);
    }
    return fallback;
  }

  async _applyDriveLabel({ letter, port, slot, label }) {
    if (process.platform !== 'win32') return '';
    const cleanLetter = normalizeDriveLetter(letter);
    const cleanLabel = sanitizeDriveLabel(label, '');
    if (!cleanLetter || !port || !cleanLabel) return '';
    const regKey = buildMountPoints2Key(port, slot);
    await this._execCmdFn('reg.exe', ['add', regKey, '/v', '_LabelFromReg', '/t', 'REG_SZ', '/d', cleanLabel, '/f'], 4000).catch(() => {});
    const psCmd = "$n=(New-Object -ComObject Shell.Application).NameSpace($env:VIVO_DRV_LETTER + '\\'); if($n){ $n.Self.Name = $env:VIVO_DRV_LABEL }";
    await new Promise((resolve) => {
      try {
        execFile(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', psCmd],
          {
            timeout: 3500,
            windowsHide: true,
            env: { ...process.env, VIVO_DRV_LETTER: cleanLetter, VIVO_DRV_LABEL: cleanLabel },
          },
          () => resolve()
        );
      } catch (_) {
        resolve();
      }
    });
    return regKey;
  }

  _getInnerRoot(connOrTarget) {
    const conn = connOrTarget && connOrTarget.conn !== undefined ? connOrTarget.conn : connOrTarget;
    if (conn && conn.deviceInfo && conn.deviceInfo.innerRoot) {
      return String(conn.deviceInfo.innerRoot).replace(/\/+$/, '') || '/storage/emulated/0';
    }
    return '/storage/emulated/0';
  }

  _invalidateCache(slot, remoteDir = '') {
    const prefix = `${slot}::`;
    if (!remoteDir) {
      for (const k of this._dirCache.keys()) {
        if (k.startsWith(prefix)) this._dirCache.delete(k);
      }
      return;
    }
    const cleanDir = String(remoteDir).replace(/\/+$/, '') || '/';
    this._dirCache.delete(`${slot}::${cleanDir}`);
  }

  _parseDavUrl(rawUrl) {
    let urlPath = '/';
    try {
      const u = new URL(String(rawUrl || '/'), 'http://127.0.0.1');
      urlPath = u.pathname || '/';
    } catch (_) {
      return { error: 'bad-url' };
    }
    const rawSegs = urlPath.split('/').filter(Boolean);
    if (!rawSegs.length) {
      return { isRootList: true, slot: '', subPath: '/', urlBasePath: '/' };
    }
    let decodedSegs;
    try {
      decodedSegs = rawSegs.map((s) => decodeURIComponent(s));
    } catch (_) {
      return { error: 'bad-encoding' };
    }
    for (const seg of decodedSegs) {
      if (seg === '..' || seg.includes('\0') || seg.includes('\\') || seg.includes('/')) {
        return { error: 'traversal' };
      }
    }
    const slot = decodedSegs[0];
    const relSegs = decodedSegs.slice(1).filter((s) => s !== '.');
    const subPath = relSegs.length ? `/${relSegs.join('/')}` : '/';
    return {
      isRootList: false,
      slot,
      subPath,
      relSegs,
      urlBasePath: `/${encodeURIComponent(slot)}`,
    };
  }

  _resolveRemotePath(conn, subPath) {
    const innerRoot = this._getInnerRoot(conn);
    if (!subPath || subPath === '/') return innerRoot;
    return resolvePhysicalDir(subPath, innerRoot);
  }

  async _listDir(slot, target, remoteDir) {
    const isTargetObj = target && (target.mode === 'near' || target.mode === 'cloud');
    const mode = isTargetObj ? target.mode : 'near';
    const conn = isTargetObj ? target.conn : target;
    const cloudPeer = isTargetObj ? target.cloudPeer : null;
    const innerRoot = this._getInnerRoot(conn);
    const cleanDir = String(remoteDir || '').replace(/\/+$/, '') || innerRoot;
    const cacheKey = `${slot}::${cleanDir}`;
    if (this.cacheTtlMs > 0) {
      const cached = this._dirCache.get(cacheKey);
      if (cached && Date.now() - cached.at < this.cacheTtlMs) {
        return cached.entries;
      }
    }

    if (this._dirInflight.has(cacheKey)) {
      return this._dirInflight.get(cacheKey);
    }

    const fetchPromise = (async () => {
      let rawItems = [];
      if (mode === 'cloud' && cloudPeer && this.cloudManager) {
        const channelPayload = {
          category: '',
          data: normalizeListPath(cleanDir, innerRoot),
          fileCount: 0,
          sortCondition: 0,
          groupBy: 0,
          type: 'REQUEST_POSTS_FILELIST',
          pageIndex: 0,
          pageNumber: 100,
          firstFlag: false,
        };
        const reqOpts = {
          sourceModule: CLOUD_MODULES.FM_PC,
          targetModule: CLOUD_MODULES.CONNECT_MOBILE,
          timeoutMs: 8000,
        };
        let resp;
        try {
          resp = await this.cloudManager.request(
            cloudPeer.cloudDeviceId,
            '/pc_file_manager/channel',
            channelPayload,
            reqOpts
          );
        } catch (err) {
          if (/超时/.test(String((err && err.message) || err || ''))) {
            resp = await this.cloudManager.request(
              cloudPeer.cloudDeviceId,
              '/pc_file_manager/channel',
              channelPayload,
              reqOpts
            );
          } else {
            throw err;
          }
        }
        rawItems = normalizeFileItems(resp && resp.data);
      } else {
        const adbSerial = this.getAdbSerialForSlot(slot, conn);
        const res = await this.fileManager.listFiles(conn, {
          type: 'REQUEST_POSTS_FILELIST',
          path: cleanDir,
          adbManager: this.adbManager,
          adbSerial,
        });
        rawItems = Array.isArray(res && res.items) ? res.items : [];
      }

      const seen = new Set();
      const entries = [];
      for (const item of rawItems) {
        if (!item || typeof item !== 'object') continue;
        const isDir = Boolean(item.isDirectory || item.isDir || item.fileType === 1 || item.type === 'dir');
        const rawName =
          item.fileName ||
          item.name ||
          (item.savePath ? path.posix.basename(String(item.savePath).replace(/\\/g, '/')) : '') ||
          (item.path ? path.posix.basename(String(item.path).replace(/\\/g, '/')) : '');
        const name = String(rawName || '').trim();
        if (!name || name === '.' || name === '..' || seen.has(name)) continue;
        seen.add(name);
        const fullPath = String(item.savePath || item.path || path.posix.join(cleanDir, name)).replace(/\\/g, '/');
        const size = isDir ? 0 : Math.max(0, Number(item.fileSize || item.size || 0) || 0);
        const rawTime = item.date || item.modifyTime || item.modifiedTime || item.mtimeMs;
        const mtimeMs = Number(rawTime) || (rawTime ? Date.parse(rawTime) : 0) || Date.now();
        entries.push({ name, isDir, size, mtimeMs, fullPath });
      }
      if (this.cacheTtlMs > 0) {
        this._dirCache.set(cacheKey, { at: Date.now(), entries });
      }
      return entries;
    })().finally(() => {
      if (this._dirInflight.get(cacheKey) === fetchPromise) {
        this._dirInflight.delete(cacheKey);
      }
    });

    this._dirInflight.set(cacheKey, fetchPromise);
    return fetchPromise;
  }

  async _statPath(slot, target, remotePath) {
    const isTargetObj = target && (target.mode === 'near' || target.mode === 'cloud');
    const mode = isTargetObj ? target.mode : 'near';
    const conn = isTargetObj ? target.conn : target;
    const innerRoot = this._getInnerRoot(conn);
    const clean = String(remotePath || innerRoot).replace(/\/+$/, '') || '/';
    if (clean === innerRoot || clean === '/') {
      return { exists: true, isDir: true, name: '', size: 0, mtimeMs: Date.now(), fullPath: innerRoot };
    }
    const baseName = path.posix.basename(clean);
    const parentDir = path.posix.dirname(clean);

    if (mode === 'near') {
      const adbSerial = this.getAdbSerialForSlot(slot, conn);
      if (
        this.adbManager &&
        adbSerial &&
        typeof this.adbManager.statPath === 'function' &&
        this.fileManager &&
        typeof this.fileManager._isAdbMode === 'function' &&
        this.fileManager._isAdbMode(conn, this.adbManager, adbSerial)
      ) {
        try {
          const st = await this.adbManager.statPath(adbSerial, clean);
          if (!st || !st.exists) return { exists: false };
          return {
            exists: true,
            isDir: Boolean(st.isDirectory),
            name: baseName,
            size: st.isDirectory ? 0 : Math.max(0, Number(st.size) || 0),
            mtimeMs: Number(st.mtimeMs) || Date.now(),
            fullPath: clean,
          };
        } catch (_) {
          // fall through to parent listing
        }
      }
    }

    const siblings = await this._listDir(slot, isTargetObj ? target : { mode: 'near', conn, cloudPeer: null }, parentDir);
    const hit = siblings.find((e) => e.name === baseName);
    if (!hit) return { exists: false };
    return { exists: true, ...hit };
  }

  _pruneExpiredLocks() {
    const now = Date.now();
    for (const [token, info] of this._locks.entries()) {
      if (!info || info.expiresAt <= now) this._locks.delete(token);
    }
  }

  async _handleHttpRequest(req, res) {
    if (!isAllowedLoopbackDavRequest(req)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    const method = String(req.method || 'GET').toUpperCase();
    const parsed = this._parseDavUrl(req.url);
    if (parsed.error) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (method === 'OPTIONS') {
      res.writeHead(200, {
        Allow: 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, MOVE, COPY, LOCK, UNLOCK',
        DAV: '1, 2',
        'MS-Author-Via': 'DAV',
        'Content-Length': '0',
      });
      res.end();
      return;
    }

    if (parsed.isRootList) {
      if (method === 'PROPFIND') {
        await drainRequestBody(req);
        const depth = String(req.headers.depth || '1').trim().toLowerCase();
        const responses = [buildPropResponseXml('/', { isDir: true, name: '', size: 0, mtimeMs: Date.now() })];
        if (depth !== '0') {
          const seenSlots = new Set();
          for (const [slotName, conn] of Object.entries(this.connectors || {})) {
            if (conn && conn.status === 'connected') {
              seenSlots.add(slotName);
              responses.push(
                buildPropResponseXml(`/${encodeURIComponent(slotName)}/`, {
                  isDir: true,
                  name: slotName,
                  size: 0,
                  mtimeMs: Date.now(),
                })
              );
            }
          }
          for (const [slotName, st] of Object.entries(this.slots || {})) {
            if (st && st.transport === 'cloud' && !seenSlots.has(slotName)) {
              responses.push(
                buildPropResponseXml(`/${encodeURIComponent(slotName)}/`, {
                  isDir: true,
                  name: slotName,
                  size: 0,
                  mtimeMs: Date.now(),
                })
              );
            }
          }
        }
        const xml = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${responses.join('')}</D:multistatus>`;
        res.writeHead(207, {
          'Content-Type': 'application/xml; charset=utf-8',
          'Content-Length': Buffer.byteLength(xml),
        });
        res.end(xml);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><meta charset="utf-8"><title>vivo-connect WebDAV</title><body>vivo-connect WebDAV root</body>');
      return;
    }

    const { slot, subPath, urlBasePath } = parsed;
    if ((method === 'PROPFIND' || method === 'HEAD' || method === 'GET') && isWindowsShellNoisePath(subPath)) {
      await drainRequestBody(req);
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const target = this._resolveTarget(slot);
    if (!target) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Device slot not connected: ${slot}`);
      return;
    }
    const conn = target.conn;
    const cloudPeer = target.cloudPeer;
    const isCloud = target.mode === 'cloud';
    if (!isCloud && !this.fileManager) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('FileManager unavailable');
      return;
    }

    const innerRoot = this._getInnerRoot(conn);
    const remotePath = this._resolveRemotePath(conn, subPath);
    const adbSerial = isCloud ? '' : this.getAdbSerialForSlot(slot, conn);

    try {
      if (method === 'PROPFIND') {
        await drainRequestBody(req);
        const depth = String(req.headers.depth || '1').trim().toLowerCase();
        const st = await this._statPath(slot, target, remotePath);
        if (!st.exists) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        const selfHref = `${urlBasePath}${encodeUrlPathSegments(subPath)}${st.isDir && subPath !== '/' ? '/' : ''}`;
        const normalizedSelfHref = st.isDir && !selfHref.endsWith('/') ? `${selfHref}/` : selfHref;
        const responses = [
          buildPropResponseXml(normalizedSelfHref, {
            isDir: st.isDir,
            name: subPath === '/' ? slot : st.name,
            size: st.size,
            mtimeMs: st.mtimeMs,
          }),
        ];
        if (st.isDir && depth !== '0') {
          const children = await this._listDir(slot, target, remotePath);
          const baseHref = normalizedSelfHref.endsWith('/') ? normalizedSelfHref : `${normalizedSelfHref}/`;
          for (const child of children) {
            const childHref = `${baseHref}${encodeURIComponent(child.name)}${child.isDir ? '/' : ''}`;
            responses.push(buildPropResponseXml(childHref, child));
          }
        }
        const xml = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${responses.join('')}</D:multistatus>`;
        res.writeHead(207, {
          'Content-Type': 'application/xml; charset=utf-8',
          'Content-Length': Buffer.byteLength(xml),
        });
        res.end(xml);
        return;
      }

      if (method === 'PROPPATCH') {
        await drainRequestBody(req);
        const href = `${urlBasePath}${encodeUrlPathSegments(subPath)}`;
        const xml = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>${escapeXml(href)}</D:href><D:propstat><D:prop/><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`;
        res.writeHead(207, {
          'Content-Type': 'application/xml; charset=utf-8',
          'Content-Length': Buffer.byteLength(xml),
        });
        res.end(xml);
        return;
      }

      if (method === 'LOCK') {
        this._pruneExpiredLocks();
        await drainRequestBody(req);
        const existingToken = extractLockToken(req.headers.if);
        const token = existingToken || `opaquelocktoken:${crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex')}`;
        this._locks.set(token, { slot, remotePath, expiresAt: Date.now() + LOCK_TTL_MS });
        const href = `${urlBasePath}${encodeUrlPathSegments(subPath)}`;
        const xml = [
          '<?xml version="1.0" encoding="utf-8"?>',
          '<D:prop xmlns:D="DAV:"><D:lockdiscovery><D:activelock>',
          '<D:locktype><D:write/></D:locktype>',
          '<D:lockscope><D:exclusive/></D:lockscope>',
          '<D:depth>0</D:depth>',
          '<D:timeout>Second-1800</D:timeout>',
          `<D:locktoken><D:href>${escapeXml(token)}</D:href></D:locktoken>`,
          `<D:lockroot><D:href>${escapeXml(href)}</D:href></D:lockroot>`,
          '</D:activelock></D:lockdiscovery></D:prop>',
        ].join('');
        res.writeHead(200, {
          'Content-Type': 'application/xml; charset=utf-8',
          'Lock-Token': `<${token}>`,
          'Content-Length': Buffer.byteLength(xml),
        });
        res.end(xml);
        return;
      }

      if (method === 'UNLOCK') {
        const token = extractLockToken(req.headers['lock-token']);
        if (token) this._locks.delete(token);
        res.writeHead(204);
        res.end();
        return;
      }

      if (method === 'HEAD') {
        const st = await this._statPath(slot, target, remotePath);
        if (!st.exists) {
          res.writeHead(404);
          res.end();
          return;
        }
        const headers = {
          'Content-Type': st.isDir ? 'text/html; charset=utf-8' : guessContentType(st.name),
          'Last-Modified': new Date(Number(st.mtimeMs) || Date.now()).toUTCString(),
          'Accept-Ranges': 'bytes',
        };
        if (!st.isDir) headers['Content-Length'] = String(Math.max(0, Math.floor(Number(st.size) || 0)));
        res.writeHead(200, headers);
        res.end();
        return;
      }

      if (method === 'GET') {
        const st = await this._statPath(slot, target, remotePath);
        if (!st.exists) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        if (st.isDir) {
          const children = await this._listDir(slot, target, remotePath);
          const links = children
            .map((c) => {
              const nameEsc = escapeXml(c.name);
              const href = `${urlBasePath}${encodeUrlPathSegments(subPath === '/' ? `/${c.name}` : `${subPath}/${c.name}`)}${c.isDir ? '/' : ''}`;
              return `<li><a href="${escapeXml(href)}">${nameEsc}${c.isDir ? '/' : ''}</a> (${c.isDir ? 'DIR' : c.size})</li>`;
            })
            .join('');
          const html = `<!doctype html><meta charset="utf-8"><title>${escapeXml(subPath)}</title><ul>${links}</ul>`;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html) });
          res.end(html);
          return;
        }
        if (isCloud && cloudPeer && this.cloudManager && typeof this.cloudManager.streamForwardFile === 'function') {
          await this.cloudManager.streamForwardFile(cloudPeer.cloudDeviceId, remotePath, res, {
            inline: true,
            rangeHeader: req.headers.range || '',
          });
          return;
        }
        await this.fileManager.streamDownload(conn, remotePath, res, {
          inline: true,
          rangeHeader: req.headers.range || '',
          adbManager: this.adbManager,
          adbSerial,
        });
        return;
      }

      if (method === 'PUT') {
        if (isCloud) {
          await drainRequestBody(req);
          res.writeHead(501, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Cloud WebDAV PUT is not supported yet');
          return;
        }
        if (subPath === '/' || remotePath === innerRoot) {
          await drainRequestBody(req);
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Cannot PUT root directory');
          return;
        }
        const parentDir = path.posix.dirname(remotePath);
        const fileName = path.posix.basename(remotePath);
        const existing = await this._statPath(slot, target, remotePath).catch(() => ({ exists: false }));
        const tmpFile = path.join(os.tmpdir(), `vivo-dav-put-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
        try {
          await new Promise((resolve, reject) => {
            const ws = fs.createWriteStream(tmpFile);
            req.on('error', (err) => {
              ws.destroy();
              reject(err);
            });
            ws.on('error', reject);
            ws.on('finish', resolve);
            req.pipe(ws);
          });
          await this.fileManager.uploadFilesWithProgress(conn, {
            files: [{ fileName, filePath: tmpFile }],
            targetDir: parentDir,
            adbManager: this.adbManager,
            adbSerial,
          });
          this._invalidateCache(slot, parentDir);
          res.writeHead(existing.exists ? 204 : 201);
          res.end();
        } finally {
          try { fs.rmSync(tmpFile, { force: true }); } catch (_) {}
        }
        return;
      }

      if (method === 'MKCOL') {
        await drainRequestBody(req);
        if (subPath === '/' || remotePath === innerRoot) {
          res.writeHead(405);
          res.end();
          return;
        }
        if (isCloud && cloudPeer && this.cloudManager) {
          await this.cloudManager.request(
            cloudPeer.cloudDeviceId,
            '/pc_file_manager/create_directory',
            { path: remotePath },
            { sourceModule: CLOUD_MODULES.FM_PC, targetModule: CLOUD_MODULES.CONNECT_MOBILE }
          );
        } else {
          await this.fileManager.createDirectory(conn, remotePath, {
            adbManager: this.adbManager,
            adbSerial,
          });
        }
        this._invalidateCache(slot, path.posix.dirname(remotePath));
        res.writeHead(201);
        res.end();
        return;
      }

      if (method === 'DELETE') {
        await drainRequestBody(req);
        if (subPath === '/' || remotePath === innerRoot) {
          res.writeHead(405);
          res.end();
          return;
        }
        if (isCloud && cloudPeer && this.cloudManager) {
          await this.cloudManager.request(
            cloudPeer.cloudDeviceId,
            '/pc_file_manager/delete_info',
            { list: [remotePath], bucketId: [] },
            { sourceModule: CLOUD_MODULES.FM_PC, targetModule: CLOUD_MODULES.CONNECT_MOBILE }
          );
        } else {
          await this.fileManager.deleteFiles(conn, [remotePath], {
            adbManager: this.adbManager,
            adbSerial,
          });
        }
        this._invalidateCache(slot, path.posix.dirname(remotePath));
        this._invalidateCache(slot, remotePath);
        res.writeHead(204);
        res.end();
        return;
      }

      if (method === 'MOVE') {
        await drainRequestBody(req);
        const destHeader = req.headers.destination || '';
        const dstParsed = this._parseDavUrl(destHeader);
        if (dstParsed.error || dstParsed.isRootList || dstParsed.slot !== slot) {
          res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Invalid Destination header');
          return;
        }
        const dstRemotePath = this._resolveRemotePath(conn, dstParsed.subPath);
        const srcParent = path.posix.dirname(remotePath);
        const dstParent = path.posix.dirname(dstRemotePath);
        const dstBaseName = path.posix.basename(dstRemotePath);
        const dstExisting = await this._statPath(slot, target, dstRemotePath).catch(() => ({ exists: false }));

        if (srcParent === dstParent) {
          if (isCloud && cloudPeer && this.cloudManager) {
            await this.cloudManager.request(
              cloudPeer.cloudDeviceId,
              '/pc_file_manager/file_rename',
              { srcPath: remotePath, newPath: dstRemotePath, newName: dstBaseName },
              { sourceModule: CLOUD_MODULES.FM_PC, targetModule: CLOUD_MODULES.CONNECT_MOBILE }
            );
          } else {
            await this.fileManager.renameFile(conn, remotePath, dstBaseName, {
              adbManager: this.adbManager,
              adbSerial,
            });
          }
        } else if (
          !isCloud &&
          this.adbManager &&
          adbSerial &&
          typeof this.adbManager.renamePath === 'function' &&
          this.fileManager &&
          typeof this.fileManager._isAdbMode === 'function' &&
          this.fileManager._isAdbMode(conn, this.adbManager, adbSerial)
        ) {
          await this.adbManager.renamePath(adbSerial, remotePath, dstRemotePath);
        } else {
          res.writeHead(501, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Cross-directory MOVE requires ADB mode');
          return;
        }
        this._invalidateCache(slot, srcParent);
        this._invalidateCache(slot, dstParent);
        res.writeHead(dstExisting.exists ? 204 : 201);
        res.end();
        return;
      }

      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
    } catch (err) {
      this._log('warn', `WebDAV ${method} ${subPath} 失败: ${err.message}`);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(err.message || 'Internal Error');
      } else {
        res.end();
      }
    }
  }

  async ensureServer() {
    if (this.server && this.port > 0) return this.port;
    if (this._serverStartPromise) return this._serverStartPromise;
    this._serverStartPromise = new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        this._handleHttpRequest(req, res).catch((err) => {
          if (!res.headersSent) {
            res.writeHead(500);
            res.end(err.message || 'Error');
          } else {
            res.end();
          }
        });
      });
      srv.once('error', (err) => {
        this._serverStartPromise = null;
        reject(err);
      });
      srv.listen(0, '127.0.0.1', () => {
        this.server = srv;
        this.port = srv.address().port;
        this._serverStartPromise = null;
        this._log('info', `本地 WebDAV 虚拟盘服务已启动: http://127.0.0.1:${this.port}`);
        resolve(this.port);
      });
    });
    return this._serverStartPromise;
  }

  async checkWebClientService() {
    if (process.platform !== 'win32') {
      return { installed: false, running: false, statusText: '仅 Windows 支持 WebClient 盘符映射' };
    }
    const res = await this._execCmdFn('sc.exe', ['query', 'WebClient'], 3000);
    const out = `${res.stdout || ''}\n${res.stderr || ''}`;
    if (/STATE\s*:\s*\d+\s+RUNNING/i.test(out)) {
      return { installed: true, running: true, statusText: 'WebClient 运行中' };
    }
    if (/STATE\s*:\s*\d+\s+(STOPPED|START_PENDING|STOP_PENDING|PAUSED)/i.test(out)) {
      return { installed: true, running: false, statusText: 'WebClient 已安装但未运行' };
    }
    if (/1060/.test(out)) {
      return { installed: false, running: false, statusText: '系统未安装 WebClient 服务' };
    }
    return { installed: false, running: false, statusText: res.message || '无法查询 WebClient 状态' };
  }

  async _startWebClientElevated() {
    const psCmd =
      "Start-Process -FilePath 'cmd.exe' -ArgumentList '/c sc config WebClient start= auto & sc start WebClient' -Verb RunAs -Wait";
    const res = await this._execCmdFn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psCmd],
      30000
    );
    if (!res.ok) {
      const msg = `${res.stderr || ''}\n${res.message || ''}`;
      const canceled = /cancel|1223|取消/i.test(msg);
      return {
        ok: false,
        canceled,
        error: canceled ? '已取消管理员授权' : `启动 WebClient 服务失败: ${msg.trim() || '未知错误'}`,
      };
    }
    return { ok: true, canceled: false };
  }

  _pickDriveLetter(preferred = '') {
    const used = new Set(
      Object.values(this.slots)
        .filter((s) => s && s.driveLetter)
        .map((s) => normalizeDriveLetter(s.driveLetter))
        .filter(Boolean)
    );
    const pref = normalizeDriveLetter(preferred);
    if (pref && !used.has(pref)) return pref;
    for (const letter of this.driveLetters) {
      if (used.has(letter)) continue;
      try {
        if (!fs.existsSync(`${letter}\\`)) return letter;
      } catch (_) {
        return letter;
      }
    }
    return pref || this.driveLetters[0] || 'V:';
  }

  async mount(slot = 'phone', { driveLetter = '', allowElevation = false, cloudDeviceId = '' } = {}) {
    const key = String(slot || 'phone').trim() || 'phone';
    const target = this._resolveTarget(key, cloudDeviceId);
    if (!target) {
      throw new Error('请先连接设备后再挂载浏览虚拟盘');
    }
    const st = this._ensureSlot(key);
    st.mounting = true;
    st.transport = target.mode;
    st.cloudDeviceId = target.cloudPeer ? target.cloudPeer.cloudDeviceId : '';
    st.lastError = '';
    this._emitState();

    try {
      const port = await this.ensureServer();
      const webdavUrl = `http://127.0.0.1:${port}/${encodeURIComponent(key)}`;
      const uncPath = `\\\\127.0.0.1@${port}\\DavWWWRoot\\${key}`;
      st.serverReady = true;
      st.webdavUrl = webdavUrl;
      st.uncPath = uncPath;

      if (process.platform === 'win32') {
        const letter = this._pickDriveLetter(driveLetter || st.driveLetter);
        let netRes = await this._execCmdFn('net', ['use', letter, webdavUrl, '/persistent:no'], 10000);
        if (!netRes.ok) {
          const wc = await this.checkWebClientService();
          if (!wc.running) {
            if (!allowElevation) {
              st.mounted = false;
              st.mounting = false;
              st.needsWebClientElevation = true;
              st.lastError = 'Windows WebClient 服务未启动，需要管理员授权启动后才能映射本地盘符';
              this._emitState();
              return this.getStatus();
            }
            const elev = await this._startWebClientElevated();
            if (!elev.ok) {
              st.mounted = false;
              st.mounting = false;
              st.needsWebClientElevation = true;
              st.lastError = elev.error || '未能启动 WebClient 服务';
              this._emitState();
              return this.getStatus();
            }
            let wcRunning = false;
            const deadline = Date.now() + 5000;
            while (Date.now() < deadline) {
              const probe = await this.checkWebClientService();
              if (probe.running) {
                wcRunning = true;
                break;
              }
              await new Promise((r) => setTimeout(r, 400));
            }
            if (wcRunning) {
              netRes = await this._execCmdFn('net', ['use', letter, webdavUrl, '/persistent:no'], 10000);
            }
          }
        }
        if (!netRes.ok) {
          const errDetail = `${netRes.stderr || netRes.stdout || netRes.message}`.trim();
          st.mounted = false;
          st.mounting = false;
          st.lastError = `映射盘符 ${letter} 失败: ${errDetail || '未知错误'}`;
          this._emitState();
          throw new Error(st.lastError);
        }
        const label = this._resolveDeviceLabel(key, target);
        const regKey = buildMountPoints2Key(port, key);
        st.mounted = true;
        st.driveLetter = letter;
        st.driveLabel = label;
        st._mountLabelRegKey = regKey;
        st.mountPath = `${letter}\\`;
        st.needsWebClientElevation = false;
        st.lastError = '';
        await this._applyDriveLabel({ letter, port, slot: key, label });
        this._log('info', `${key} (${label}) 已映射为可浏览虚拟盘 ${letter}\\ (${webdavUrl})`);
      }

      st.mounting = false;
      this._emitState();
      return this.getStatus();
    } catch (err) {
      st.mounting = false;
      st.lastError = err.message;
      this._emitState();
      throw err;
    }
  }

  async unmount(slot = 'all') {
    if (!slot || slot === 'all') {
      const keys = Object.keys(this.slots);
      for (const k of keys) {
        await this.unmount(k);
      }
      return this.getStatus();
    }
    const key = String(slot || '').trim();
    const st = this.slots[key];
    if (!st) return this.getStatus();

    const letter = normalizeDriveLetter(st.driveLetter);
    if (letter && process.platform === 'win32') {
      await this._execCmdFn('net', ['use', letter, '/delete', '/y'], 6000);
      this._log('info', `${key} 虚拟盘 ${letter}\\ 已卸载`);
    }
    const labelRegKey = st._mountLabelRegKey;
    if (labelRegKey && process.platform === 'win32') {
      await this._execCmdFn('reg.exe', ['delete', labelRegKey, '/f'], 3000).catch(() => {});
    }
    this._invalidateCache(key);
    st.mounted = false;
    st.mounting = false;
    st.driveLetter = '';
    st.driveLabel = '';
    st._mountLabelRegKey = '';
    st.mountPath = '';
    st.transport = '';
    st.cloudDeviceId = '';
    st.needsWebClientElevation = false;
    st.lastError = '';
    this._emitState();
    return this.getStatus();
  }

  onCloudDisconnected(cloudDeviceId) {
    const cid = String(cloudDeviceId || '').trim();
    if (!cid) return;
    for (const [slot, st] of Object.entries(this.slots)) {
      if (st && st.cloudDeviceId === cid && (st.mounted || st.driveLetter)) {
        this.unmount(slot).catch(() => {});
      }
    }
  }

  onConnectorDisconnected(slot) {
    const key = String(slot || '').trim();
    const st = this.slots[key];
    if (st && (st.mounted || st.driveLetter)) {
      this.unmount(key).catch(() => {});
    } else {
      this._invalidateCache(key);
    }
  }

  mapRemotePathToDrivePath(slot, remotePath) {
    const key = String(slot || '').trim();
    const st = this.slots[key];
    if (!st || !st.mounted || !st.driveLetter) return '';
    const conn = this._getConnector(key);
    const innerRoot = this._getInnerRoot(conn);
    const raw = String(remotePath || '').replace(/\\/g, '/').trim();
    if (!raw) return `${st.driveLetter}\\`;
    let rel = raw;
    if (rel === innerRoot) {
      rel = '';
    } else if (rel.startsWith(`${innerRoot}/`)) {
      rel = rel.slice(innerRoot.length + 1);
    } else {
      rel = rel.replace(/^\/+/, '');
    }
    if (!rel) return `${st.driveLetter}\\`;
    const parts = rel.split('/').filter(Boolean);
    if (parts.some((seg) => seg === '..' || seg === '.')) {
      throw new Error('非法虚拟盘路径');
    }
    const rootWin = `${st.driveLetter}\\`;
    const fullWin = path.win32.resolve(rootWin, parts.join('\\'));
    if (!fullWin.toLowerCase().startsWith(rootWin.toLowerCase())) {
      throw new Error('非法虚拟盘路径');
    }
    return fullWin;
  }

  openDrive(slot = 'phone') {
    const key = String(slot || 'phone').trim() || 'phone';
    const st = this.slots[key];
    const letter = st && st.mounted ? normalizeDriveLetter(st.driveLetter) : '';
    const winRoot = process.platform === 'win32' && letter ? `${letter}\\` : '';
    const target = winRoot || (st && (st.mountPath || st.uncPath)) || '';
    if (!target) {
      throw new Error('当前设备尚未挂载浏览虚拟盘');
    }
    this._openPathFn(target, { isDir: true });
    return target;
  }

  openFile(localOrDrivePath) {
    if (!localOrDrivePath) throw new Error('缺少文件路径');
    this._openPathFn(localOrDrivePath, { isDir: false });
    return localOrDrivePath;
  }

  async stopAll() {
    await this.unmount('all');
    this._dirCache.clear();
    this._locks.clear();
    if (this.server) {
      const srv = this.server;
      this.server = null;
      this.port = 0;
      if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
      await new Promise((resolve) => srv.close(() => resolve()));
    }
    return this.getStatus();
  }

  getStatus() {
    const slotsCopy = {};
    for (const [k, v] of Object.entries(this.slots)) {
      const { _mountLabelRegKey, ...pub } = v;
      void _mountLabelRegKey;
      slotsCopy[k] = { ...pub };
    }
    return {
      running: Boolean(this.server && this.port > 0),
      port: this.port,
      slots: slotsCopy,
    };
  }
}

module.exports = {
  WebDavDriveManager,
  DEFAULT_DRIVE_LETTERS,
  normalizeDriveLetter,
  sanitizeDriveLabel,
  buildMountPoints2Key,
};
