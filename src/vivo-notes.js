'use strict';

const crypto = require('crypto');
const EventEmitter = require('events');
const http = require('http');
const https = require('https');
const path = require('path');
const zlib = require('zlib');
const { parseContentQueryOutput, AdbManager } = require('./adb-manager');
const {
  vnoteHtmlToMarkdown,
  markdownToVnoteHtml,
  vnoteHtmlToPlainText,
  sanitizeExportFileName,
} = require('./note-export');

const ADB_NOTES_ROOT = '/storage/emulated/0/Documents/XiaomiNotes';
const ADB_NOTES_INDEX = `${ADB_NOTES_ROOT}/.index.json`;
const ADB_NOTES_STORE = `${ADB_NOTES_ROOT}/.store`;
const ADB_MICREATION_ENTS = '/storage/emulated/0/Android/data/com.miui.creation/files/ents';

function parseMiCreationRecognizeJson(rawJson) {
  let parsed;
  try {
    parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  } catch (_) {
    return '';
  }
  const list = parsed && Array.isArray(parsed.list) ? parsed.list : [];
  if (!list.length) return '';
  const byPage = new Map();
  for (const item of list) {
    if (!item || item.label === undefined || item.label === null) continue;
    const pIdx = Number(item.pageIndex || 0);
    if (!byPage.has(pIdx)) byPage.set(pIdx, []);
    byPage.get(pIdx).push(item);
  }
  const pageNumbers = Array.from(byPage.keys()).sort((a, b) => a - b);
  const pageTexts = [];
  for (const pIdx of pageNumbers) {
    const words = byPage.get(pIdx).sort((a, b) => {
      const idDiff = Number(a.id || 0) - Number(b.id || 0);
      if (idDiff !== 0) return idDiff;
      const wDiff = Number(a.wordIndex || 0) - Number(b.wordIndex || 0);
      if (wDiff !== 0) return wDiff;
      const yDiff = Number(a.y || 0) - Number(b.y || 0);
      if (Math.abs(yDiff) > 25) return yDiff;
      return Number(a.x || 0) - Number(b.x || 0);
    });
    const text = words.map((w) => String(w.label || '')).join('').trim();
    if (text) {
      pageTexts.push(pageNumbers.length > 1 ? `【第 ${pIdx + 1} 页】\n${text}` : text);
    }
  }
  return pageTexts.join('\n\n').trim();
}

/**
 * Exact production RSA+AES key header extracted from official pcsuite (`VNoteServerMaodun`, module 5224 PROD_ENV, keyVersion=1).
 */
const DEFAULT_NOTE_PUB_HEADER =
  'AMwAG0ERY29tLmFuZHJvaWQubm90ZXMAIAABLS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS0KTUlJQklqQU5CZ2txaGtpRzl3MEJBUUVGQUFPQ0FROEFNSUlCQ2dLQ0FRRUF2RElydkxweCsrTUVPNXhlVnk2eVVKcllpNXpLTGRxOU1OTnZiTEd2TGdGN1lMOVZJOWdQV1BKUjJ0NXZJS1ZHaEw4M3MvOE1wNy9aUTgwVG5OekRoYVhmQWtTT202bnBsbWFyMUhGdVpyeUo1Q3JZK2FXNDVzTEpQNzY0aDdpL0NFTU9qMkNweEtnbkdBeFM4SU11cjkwRjJmZmhrUkxyU0NKeG9sclNTMmpGWWkzQjdOZlgvRGlPc2g1cmVmcjZVRmlPMmVtb2d6bXVHMmV5Q2FsMFA1Z21nTFpDWExteGVnOVNJVCtWRzJyMnd3RkhRaml0dEpaRlZsREI0NTA1U2x0Qkd6TnYzYVlJNFY2SktBTHZWcnl4SWdXUzdLV0FpQnd4RU9KVmJFWmdzZXlUNDRrQ1NvcDl3dURXUHF4RWpSRkVOUk9INXpFcHAyeDhpMHNFcVFJREFRQUIKLS0tLS1FTkQgUFVCTElDIEtFWS0tLS0t';

const NOTE_ACTION_CODE = {
  CANCEL: 0,
  FIRE: 1,
  ISSAVE: 2,
  RESUME: 3,
};

const NOTE_WS_CODE = {
  SUCCESS: 0,
  CANCEL_SUCC: 1,
  PROCESS_KILLED: 2,
  LOCK_SCREEN: 3,
  CALL_SUCCESS: 4,
  CALL_FAILED: 5,
};

const NOTE_ACTION_NAMES = ['takePhoto', 'takeDoc', 'takeGraffiti', 'takeAlbum', 'isSupport', 'takePushDoc'];

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[i] = c;
  }
  return table;
})();

function crc32Unsigned(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function int64BeBytes(val) {
  const out = Buffer.alloc(8, 0);
  out.writeUInt32BE(val >>> 0, 4);
  return out;
}

function toUrlSafeBase64(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromUrlSafeBase64(str) {
  let b64 = String(str || '').replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '');
  while (b64.length % 4 !== 0) b64 += '=';
  return Buffer.from(b64, 'base64');
}

function randomAlnum(len = 16) {
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[crypto.randomInt(0, chars.length)];
  }
  return out;
}

/**
 * Pure Node.js implementation of vivo `MaodunCipher` (`jvq_param` / `jvq_response`)
 * matching module 5224 of official `app-modules-note.js`.
 */
class NoteMaodunCipher {
  constructor({ pubHeaderB64 = DEFAULT_NOTE_PUB_HEADER, aesKey = '', aesIv = '' } = {}) {
    this.aesKey = aesKey || randomAlnum(16);
    this.aesIv = aesIv || randomAlnum(16);
    const hdr = Buffer.from(pubHeaderB64, 'base64');
    const magic = hdr.readUInt16BE(0);
    if (magic !== 204) {
      throw new Error(`Unexpected Maodun header magic: ${magic}`);
    }
    this.encryptionType = hdr.subarray(4, 5);
    const tokLen = hdr.readUInt8(5);
    this.keyTokenLenBuf = hdr.subarray(5, 6);
    this.keyTokenM = hdr.subarray(6, 6 + tokLen);
    this.protocolType = hdr.subarray(6 + tokLen, 8 + tokLen);
    this.keyVersion = hdr.subarray(8 + tokLen, 10 + tokLen);
    this.publicKeyPem = hdr.subarray(10 + tokLen).toString('utf8');

    const rsaCipher = crypto.publicEncrypt(
      { key: this.publicKeyPem, padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(this.aesKey, 'utf8')
    );
    this.rsaCipher = rsaCipher;
    this.rsaLenBuf = Buffer.alloc(2);
    this.rsaLenBuf.writeUInt16BE(rsaCipher.length, 0);
    this.aesIvAscii = Buffer.from(this.aesIv, 'utf8'); // Int16Array->Int8Array keeps low ASCII bytes
    this.magic203 = Buffer.from([0x00, 0xcb]); // 203
  }

  encrypt(plaintext) {
    const cipher = crypto.createCipheriv(
      'aes-128-cbc',
      Buffer.from(this.aesKey, 'utf8'),
      Buffer.from(this.aesIv, 'utf8')
    );
    const aesOut = Buffer.concat([cipher.update(String(plaintext ?? ''), 'utf8'), cipher.final()]);

    const inner = Buffer.concat([
      this.protocolType,
      this.magic203,
      this.keyVersion,
      this.encryptionType,
      this.keyTokenLenBuf,
      this.keyTokenM,
      this.aesIvAscii,
      this.rsaLenBuf,
      this.rsaCipher,
    ]);
    const crc = crc32Unsigned(inner);
    const body = Buffer.concat([int64BeBytes(crc), inner]);
    const totalLenBuf = Buffer.alloc(2);
    totalLenBuf.writeUInt16BE(body.length + 2, 0);
    const fullPacket = Buffer.concat([totalLenBuf, body, aesOut]);
    return toUrlSafeBase64(fullPacket);
  }

  decrypt(encoded) {
    const packet = fromUrlSafeBase64(encoded);
    if (packet.length < 53) {
      throw new Error('Maodun packet too short');
    }
    const magic = packet.readUInt16BE(12);
    if (magic !== 203) {
      throw new Error(`Invalid Maodun response magic: ${magic}`);
    }
    const tokLen = packet.readUInt8(17);
    const rsaLenOffset = tokLen + 34;
    if (packet.length < rsaLenOffset + 2) {
      throw new Error('Truncated Maodun header');
    }
    const rsaLen = packet.readUInt16BE(rsaLenOffset);
    const payload = packet.subarray(rsaLenOffset + 2 + rsaLen);
    const decipher = crypto.createDecipheriv(
      'aes-128-cbc',
      Buffer.from(this.aesKey, 'utf8'),
      Buffer.from(this.aesIv, 'utf8')
    );
    const plain = Buffer.concat([decipher.update(payload), decipher.final()]);
    return plain.toString('utf8');
  }
}

/**
 * Pure-Node ZIP reader supporting Stored (0) and Deflate (8) entries.
 * Used for unpacking vivo `.hdw` handwriting note packages.
 * @param {Buffer} buf
 * @returns {Map<string, Buffer>}
 */
function parseZipEntries(buf) {
  const entries = new Map();
  if (!Buffer.isBuffer(buf) || buf.length < 22) return entries;

  let eocdOffset = -1;
  const minOff = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOff; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return entries;

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  let pos = cdOffset;

  for (let i = 0; i < totalEntries && pos + 46 <= buf.length; i += 1) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (!name || name.endsWith('/')) continue;
    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      continue;
    }
    const lfNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lfExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfNameLen + lfExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataStart < 0 || dataEnd > buf.length) continue;

    const compressed = buf.subarray(dataStart, dataEnd);
    try {
      if (method === 0) {
        entries.set(name, Buffer.from(compressed));
      } else if (method === 8) {
        entries.set(name, zlib.inflateRawSync(compressed));
      }
    } catch (_) {
      // Ignore corrupt/unsupported entry while preserving other entries
    }
  }
  return entries;
}

function inferImageContentType(headerCt, buf, fileName = '') {
  const cleanHeader = String(headerCt || '').split(';')[0].trim().toLowerCase();
  // Prefer magic bytes over CDN headers (vivo CDN sometimes labels FLAC payloads as audio/x-mpeg or images with ;charset=UTF-8)
  if (Buffer.isBuffer(buf) && buf.length >= 4) {
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.length >= 12) {
      const sub = buf.subarray(8, 12).toString('ascii');
      if (sub === 'WEBP') return 'image/webp';
      if (sub === 'WAVE') return 'audio/wav';
    }
    if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
    if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return 'application/zip';
    if (buf.subarray(0, 4).toString('ascii') === 'fLaC') return 'audio/flac';
    if (buf.subarray(0, 4).toString('ascii') === 'OggS') return 'audio/ogg';
    if (buf.subarray(0, 3).toString('ascii') === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) {
      return 'audio/mpeg';
    }
    if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
      const extHint = path.extname(String(fileName || '')).toLowerCase();
      return extHint === '.mp4' ? 'video/mp4' : 'audio/mp4';
    }
  }
  if (cleanHeader && cleanHeader !== 'application/octet-stream' && !cleanHeader.startsWith('text/')) {
    return cleanHeader;
  }
  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.flac') return 'audio/flac';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.ogg') return 'audio/ogg';
  if (ext === '.m4a' || ext === '.aac') return 'audio/mp4';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.hdw' || ext === '.zip') return 'application/zip';
  return cleanHeader || 'application/octet-stream';
}

/**
 * Strip vivo Atomic Notes custom XML/HTML wrappers to editable plain text or clean preview HTML.
 */
function extractNotePlainText(htmlContent) {
  const s = String(htmlContent || '');
  return s
    .replace(/<layout_height[^>]*>[\s\S]*?<\/layout_height>/gi, '')
    .replace(/<vnote-font[^>]*>[\s\S]*?<\/vnote-font>/gi, '')
    .replace(/<todo-item[^>]*done="true"[^>]*>/gi, '☑ ')
    .replace(/<todo-item[^>]*>/gi, '☐ ')
    .replace(/<\/todo-item>/gi, '\n')
    .replace(/<\/?vnote-todo[^>]*>/gi, '')
    .replace(/<vnote-symbol[^>]*>[\s\S]*?<\/vnote-symbol>/gi, '')
    .replace(/<vnote-divider[^>]*>[\s\S]*?<\/vnote-divider>/gi, '\n---\n')
    .replace(/<vnote-hdw[^>]*>([\s\S]*?)<\/vnote-hdw>/gi, (_, inner) => {
      const cleaned = String(inner || '').replace(/<[^>]+>/g, '').trim();
      return cleaned || '[手写笔记]';
    })
    .replace(/<vnote-audio2([^>]*)>[\s\S]*?<\/vnote-audio2>/gi, (_, attrs) => {
      const m = String(attrs || '').match(/\bname="([^"]*)"/i);
      const label = m && m[1] ? `: ${m[1]}` : '';
      return `[音频${label}]`;
    })
    .replace(/<vnote-image[^>]*>/gi, '[图片]')
    .replace(/<\/vnote-image>/gi, '')
    .replace(/<vnote-video[^>]*>/gi, '[视频]')
    .replace(/<\/vnote-video>/gi, '')
    .replace(/<vnote-audio[^>]*>/gi, '[语音]')
    .replace(/<\/vnote-audio>/gi, '')
    .replace(/<vnote-doc[^>]*>/gi, '[文档]')
    .replace(/<\/vnote-doc>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|layout-title|layout-subtitle|layout-date|layout-desc|layout-paragraph\d*)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Manages Atomic Notes cloud sync (`psuite.vivo.com.cn/vbusiness/...`)
 * and local phone/tablet continuity (`NOTE_VIEW_DETAIL` relay + `/takeAction` camera/scan/doodle).
 */
function compareNotesForDisplay(a, b) {
  const aPinned = Boolean(a && (a.isPinned || Number(a.stickTop) === 1 || a.stickTop === true));
  const bPinned = Boolean(b && (b.isPinned || Number(b.stickTop) === 1 || b.stickTop === true));
  if (aPinned !== bPinned) return bPinned ? 1 : -1;
  if (aPinned && bPinned) {
    const pinTimeDiff = Number(b.stickTopTime || 0) - Number(a.stickTopTime || 0);
    if (pinTimeDiff !== 0) return pinTimeDiff;
  }
  return Number(b.updateTime || b.contentUpdateTime || b.createTime || 0)
    - Number(a.updateTime || a.contentUpdateTime || a.createTime || 0);
}

class VivoNotesManager extends EventEmitter {
  constructor({ gatewayBaseUrl = 'https://psuite.vivo.com.cn/vbusiness', accountManager = null, xiaomiNotesClient = null, requestFn = null, binaryFetchFn = null } = {}) {
    super();
    this.gatewayBaseUrl = gatewayBaseUrl.replace(/\/+$/, '');
    this.accountManager = accountManager;
    this.xiaomiNotesClient = xiaomiNotesClient;
    this.cipher = new NoteMaodunCipher();
    this._requestFn = requestFn;
    this._binaryFetchFn = binaryFetchFn;
    this.notebooks = [];
    this.notes = [];
    this.stats = { totalNotes: 0, uncategorizedNotes: 0, encryptedNotes: 0, byBook: {} };
    this.lastUpdateCount = 0;
    this.lastSyncAt = null;
    this.activeSources = [];
    this.activeRelay = null; // { slot, deviceName, guid, title, notebookGuid, receivedAt }
    this._pendingActions = new Map(); // slot -> Map<action, { resolve, reject, timer, connector }>
    this._mediaCache = new Map(); // mediaId -> { fileName, mimeType, buffer, createdAt }
    this._stsCache = { token: '', expiresAt: 0 };
    this._resourceMetaCache = new Map(); // key (resGuid / filename) -> resource metadata
    this._cloudBlobCache = new Map(); // resourceKey -> { buffer, contentType, fileName }
    this._hdwPagesCache = new Map(); // noteGuid -> { orientation, isUnbounded, pages, cachedAt }
    this._attachedConnectors = new WeakSet();
  }

  _requireAuth() {
    const auth = this.accountManager && this.accountManager.getRawAccount();
    if (!auth || !auth.openId || !auth.token) {
      throw new Error('请先在右上角或设置中登录 vivo 账号后使用原子笔记云端同步');
    }
    return auth;
  }

  _buildHeaders(auth, extra = {}) {
    const cookie = this.accountManager ? this.accountManager.buildCookieHeader(auth) : '';
    return {
      Accept: 'application/json, text/plain, */*',
      'Content-Type': 'application/json',
      openId: auth.openId || '',
      token: auth.token || '',
      source: '2',
      version: '7.0.0.10',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(auth.csrfToken ? { vivo_yun_csrftoken: auth.csrfToken } : {}),
      ...extra,
    };
  }

  async _cloudRequest(apiPath, data = {}, { encrypt = false, method = 'POST' } = {}) {
    const auth = this._requireAuth();
    let cleanPath = String(apiPath || '').trim();
    if (cleanPath.startsWith('/note-api/')) cleanPath = cleanPath.slice('/note-api'.length);
    else if (cleanPath.startsWith('/note-api')) cleanPath = cleanPath.slice('/note-api'.length);
    if (!cleanPath.startsWith('/')) cleanPath = `/${cleanPath}`;
    const fullUrl = `${this.gatewayBaseUrl}${cleanPath}`;
    const bodyObj = encrypt ? { jvq_param: this.cipher.encrypt(JSON.stringify(data || {})) } : (data || {});
    const bodyStr = method === 'GET' ? '' : JSON.stringify(bodyObj);
    const headers = this._buildHeaders(auth, method === 'GET' ? {} : { 'Content-Length': Buffer.byteLength(bodyStr) });

    if (typeof this._requestFn === 'function') {
      const resp = await this._requestFn({ url: fullUrl, method, headers, body: bodyObj, rawBody: bodyStr });
      return this._unwrapCloudResponse(resp);
    }

    const raw = await new Promise((resolve, reject) => {
      const target = new URL(fullUrl);
      const lib = target.protocol === 'http:' ? http : https;
      const req = lib.request(
        {
          hostname: target.hostname,
          port: target.port || (target.protocol === 'http:' ? 80 : 443),
          path: target.pathname + target.search,
          method,
          headers,
          timeout: 15000,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            if (res.statusCode === 401) {
              reject(new Error('vivo 账号登录态已过期 (401)，请重新登录'));
              return;
            }
            try {
              resolve(JSON.parse(text));
            } catch (_) {
              reject(new Error(`笔记云接口返回非 JSON (${res.statusCode}): ${text.slice(0, 120)}`));
            }
          });
        }
      );
      req.on('timeout', () => req.destroy(new Error('笔记云接口请求超时')));
      req.on('error', reject);
      if (method !== 'GET' && bodyStr) req.write(bodyStr);
      req.end();
    });

    return this._unwrapCloudResponse(raw);
  }

  _unwrapCloudResponse(raw) {
    let payload = raw;
    if (payload && typeof payload === 'object' && payload.jvq_response) {
      const decText = this.cipher.decrypt(payload.jvq_response);
      payload = JSON.parse(decText);
    }
    if (payload && typeof payload === 'object') {
      if (payload.retcode !== undefined && Number(payload.retcode) !== 0) {
        throw new Error(`笔记加密网关返回异常 (${payload.retcode}): ${payload.message || payload.msg || '密钥校验失败'}`);
      }
      if (payload.status !== undefined && Number(payload.status) >= 400 && payload.code === undefined) {
        throw new Error(`笔记接口 HTTP ${payload.status}: ${payload.error || payload.message || payload.path || '请求失败'}`);
      }
      const code = payload.code;
      if (code !== undefined && code !== 0 && code !== 200 && code !== '0' && code !== '0000') {
        const msg = payload.msg || payload.message || `错误码 ${code}`;
        throw new Error(`笔记接口返回异常 (${code}): ${msg}`);
      }
      if (payload.data !== undefined && payload.notes === undefined && !Array.isArray(payload)) {
        return payload.data;
      }
    }
    return payload;
  }

  _normalizeNoteBookGuid(noteBookGuid) {
    const raw = noteBookGuid === null || noteBookGuid === undefined ? '' : String(noteBookGuid).trim();
    if (!raw || raw === '-1' || raw === '-2' || raw === '__all__') return '0';
    return raw;
  }

  _isSyncConflictError(err) {
    const msg = String((err && err.message) || err || '');
    return /(?:\(50000\)|服务器同步存在冲突)/.test(msg);
  }

  async fetchSyncState(type = 0) {
    const res = await this._cloudRequest('/sync/getSyncState', { type }, { encrypt: false });
    if (res && typeof res === 'object' && res.updateCount !== undefined) {
      const n = Number(res.updateCount);
      if (Number.isFinite(n)) this.lastUpdateCount = n;
    }
    return {
      updateCount: this.lastUpdateCount,
      raw: res,
    };
  }

  _hasVivoAuth() {
    const auth = this.accountManager && this.accountManager.getRawAccount();
    return Boolean(auth && auth.openId && auth.token);
  }

  _hasXiaomiAuth() {
    return Boolean(this.xiaomiNotesClient && typeof this.xiaomiNotesClient.isLoggedIn === 'function' && this.xiaomiNotesClient.isLoggedIn());
  }

  _resolveAdbTargets(adbCtx = null) {
    if (!adbCtx || !adbCtx.registry || !adbCtx.adbManager) return [];
    const { registry, adbBindings } = adbCtx;
    const targets = [];
    for (const [slot, conn] of registry.entries()) {
      if (!conn || conn.status !== 'connected' || conn.mode !== 'adb') continue;
      const serial = (adbBindings && adbBindings.get(slot)?.serial) || conn.serial || '';
      if (!serial) continue;
      const info = conn.deviceInfo || {};
      targets.push({
        slot,
        serial,
        deviceName: info.mobileDeviceName || slot,
        brandLabel: info.brandLabel || info.mobileBrand || '',
      });
    }
    return targets;
  }

  async _readAdbNotesIndex(adbManager, serial) {
    try {
      const raw = await adbManager.readTextFile(serial, ADB_NOTES_INDEX, 10000);
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return {
          version: 1,
          notebooks: Array.isArray(parsed.notebooks) ? parsed.notebooks : [],
          notes: Array.isArray(parsed.notes) ? parsed.notes : [],
        };
      }
    } catch (_) {
      // Index may not exist yet
    }
    return { version: 1, notebooks: [], notes: [] };
  }

  async _writeAdbNotesIndex(adbManager, serial, indexObj) {
    await adbManager.writeTextFile(serial, ADB_NOTES_INDEX, JSON.stringify(indexObj, null, 2), 12000);
  }

  async _probeMiuiNativeNotes(adbManager, serial, slot, deviceName) {
    const notebooks = [];
    const notes = [];
    try {
      const folderKeys = ['_id', 'subject', 'modified_date'];
      const noteKeys = ['_id', 'folder_id', 'subject', 'snippet', 'modified_date', 'created_date'];
      const [fRes, nRes] = await Promise.all([
        adbManager.runAdb(['-s', serial, 'shell', `content query --uri content://notes/folder --projection ${folderKeys.join(':')}`], 6000).catch(() => ({ stdout: '' })),
        adbManager.runAdb(['-s', serial, 'shell', `content query --uri content://notes/note --projection ${noteKeys.join(':')}`], 6000).catch(() => ({ stdout: '' })),
      ]);
      const noteRows = parseContentQueryOutput((nRes && nRes.stdout) || '', noteKeys);
      if (!noteRows.length) return { notebooks, notes };
      const folderRows = parseContentQueryOutput((fRes && fRes.stdout) || '', folderKeys);
      const folderNames = new Map();
      for (const fr of folderRows) {
        if (fr._id) folderNames.set(String(fr._id), String(fr.subject || '').trim());
      }
      const miuiBookGuid = `adbbook:${slot}:miui-readonly`;
      notebooks.push({
        guid: miuiBookGuid,
        name: '小米笔记 (系统只读)',
        nameNew: '小米笔记 (系统只读)',
        source: 'adb-miui',
        slot,
        serial,
        deviceName,
        readOnly: true,
        count: noteRows.length,
        sort: -1,
        updateTime: Date.now(),
      });
      for (const r of noteRows) {
        const nid = String(r._id || '').trim();
        if (!nid) continue;
        const rawText = String(r.snippet || '').trim();
        const folderLabel = r.folder_id ? folderNames.get(String(r.folder_id)) || '' : '';
        const title = String(r.subject || '').trim() || rawText.split(/\r?\n/)[0] || `小米笔记 ${nid}`;
        const mtime = Number(r.modified_date || r.created_date || 0);
        const ctime = Number(r.created_date || mtime || 0);
        notes.push({
          guid: `adbmiui:${slot}:${nid}`,
          noteBookGuid: miuiBookGuid,
          title,
          titleText: title,
          content: markdownToVnoteHtml(rawText),
          plainText: rawText,
          previewText: `${folderLabel ? `[${folderLabel}] ` : ''}${rawText}`.slice(0, 140),
          createTime: ctime,
          updateTime: mtime,
          contentUpdateTime: mtime,
          type: 1,
          encryptType: 0,
          isHandwrite: false,
          isLocked: false,
          isPinned: false,
          readOnly: true,
          source: 'adb-miui',
          slot,
          serial,
          deviceName,
        });
      }
    } catch (_) {
      // MIUI NotesProvider may be empty or restricted on this ROM
    }
    return { notebooks, notes };
  }

  async _scanMiCreationNotes(adbManager, serial, slot, deviceName, brandLabel = '') {
    const notebooks = [];
    const notes = [];
    if (!adbManager || typeof adbManager.listDirectory !== 'function') return { notebooks, notes };
    let entDirs = [];
    try {
      entDirs = await adbManager.listDirectory(serial, ADB_MICREATION_ENTS, { timeoutMs: 8000, showHidden: false });
    } catch (_) {
      return { notebooks, notes };
    }
    const validDirs = entDirs.filter((d) => d && d.isDirectory && d.savePath);
    if (!validDirs.length) return { notebooks, notes };

    const bookGuid = `adbbook:${slot}:mi-creation`;
    for (const dir of validDirs) {
      let ocrText = '';
      try {
        const rawOcr = await adbManager.readTextFile(serial, `${dir.savePath}/miuiRecognize.json`, 8000);
        ocrText = parseMiCreationRecognizeJson(rawOcr);
      } catch (_) {
        // Optional OCR JSON
      }
      const thumbFiles = await adbManager
        .listDirectory(serial, `${dir.savePath}/thumbnail`, { timeoutMs: 6000, showHidden: false })
        .catch(() => []);
      const subFiles = await adbManager
        .listDirectory(serial, dir.savePath, { timeoutMs: 6000, showHidden: false })
        .catch(() => []);

      const pagePaths = thumbFiles
        .filter((f) => f && !f.isDirectory && f.savePath)
        .sort((a, b) => String(a.fileName || '').localeCompare(String(b.fileName || '')))
        .map((f) => f.savePath);
      const imagePaths = subFiles
        .filter((f) => f && !f.isDirectory && /\.(png|jpe?g|webp)$/i.test(f.fileName || ''))
        .map((f) => f.savePath);

      const mtime = Number(dir.date || 0);
      const dateLabel = mtime ? new Date(mtime).toLocaleDateString('zh-CN') : dir.fileName.slice(-6);
      const ocrSnippet = ocrText.replace(/\s+/g, ' ').trim();
      const title = ocrSnippet ? `手写 · ${ocrSnippet.slice(0, 18)}` : `小米创作手写 (${dateLabel})`;
      const preview = ocrSnippet
        ? `${pagePaths.length ? `[${pagePaths.length} 页] ` : ''}${ocrSnippet}`.slice(0, 140)
        : `共 ${pagePaths.length || imagePaths.length || 0} 张手写页面/图片（只读预览）`;

      const htmlParts = [];
      htmlParts.push('<p style="text-align:left; color:#64748b; font-size:12px;">来源：小米创作 (com.miui.creation) · 平板本地手写直读</p>');
      if (ocrText) {
        const safeOcr = ocrText
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        htmlParts.push(`<blockquote style="border-left:3px solid #6366f1; padding:8px 12px; margin:8px 0; white-space:pre-wrap;">${safeOcr}</blockquote>`);
      }
      for (let i = 0; i < pagePaths.length; i += 1) {
        const p = pagePaths[i];
        const url = `/api/fm/download?slot=${encodeURIComponent(slot)}&path=${encodeURIComponent(p)}&inline=1`;
        htmlParts.push(`<p style="text-align:left; font-size:12px; color:#64748b;">第 ${i + 1} 页预览</p>`);
        htmlParts.push(`<p style="text-align:left;"><img src="${url}" style="max-width:100%; border-radius:8px; background:#fff;" /></p>`);
      }
      for (const p of imagePaths) {
        const url = `/api/fm/download?slot=${encodeURIComponent(slot)}&path=${encodeURIComponent(p)}&inline=1`;
        htmlParts.push(`<p style="text-align:left;"><img src="${url}" style="max-width:100%; border-radius:8px;" /></p>`);
      }

      notes.push({
        guid: `adbcreation:${slot}:${dir.fileName}`,
        noteBookGuid: bookGuid,
        title,
        titleText: title,
        content: htmlParts.join('\n'),
        plainText: ocrText,
        previewText: preview,
        pagePaths,
        imagePaths,
        createTime: mtime,
        updateTime: mtime,
        contentUpdateTime: mtime,
        type: 1,
        encryptType: 0,
        isHandwrite: false,
        isCreation: true,
        isLocked: false,
        isPinned: false,
        readOnly: true,
        source: 'adb-creation',
        slot,
        serial,
        deviceName,
        brandLabel,
      });
    }

    if (notes.length > 0) {
      notebooks.push({
        guid: bookGuid,
        name: '小米创作 · 平板手写',
        nameNew: '小米创作 · 平板手写',
        source: 'adb-creation',
        slot,
        serial,
        deviceName,
        readOnly: true,
        count: notes.length,
        sort: -1,
        updateTime: Date.now(),
      });
    }
    return { notebooks, notes };
  }

  async syncAdbNotes(adbCtx = null) {
    const targets = this._resolveAdbTargets(adbCtx);
    if (!targets.length) return { notebooks: [], notes: [] };
    const { adbManager } = adbCtx;
    const notebooks = [];
    const notes = [];

    for (const t of targets) {
      const idx = await this._readAdbNotesIndex(adbManager, t.serial);
      const bookCounts = new Map();
      const knownMdPaths = new Set();

      const seenNoteIds = new Set();
      for (const n of idx.notes) {
        if (!n || !n.id) continue;
        seenNoteIds.add(String(n.id));
        if (n.mdPath) knownMdPaths.add(String(n.mdPath));
        const bookGuid = n.bookId && String(n.bookId) !== '0' ? `adbbook:${t.slot}:${n.bookId}` : '0';
        if (bookGuid !== '0') bookCounts.set(bookGuid, (bookCounts.get(bookGuid) || 0) + 1);
        const title = String(n.title || '').trim() || '无标题笔记';
        const preview = String(n.previewText || '').slice(0, 140);
        const ts = Number(n.updateTime || n.createTime || 0);
        notes.push({
          guid: `adbnote:${t.slot}:${n.id}`,
          adbNoteId: String(n.id),
          noteBookGuid: bookGuid,
          title,
          titleText: title,
          previewText: preview,
          mdPath: n.mdPath || '',
          storePath: n.storePath || `${ADB_NOTES_STORE}/${n.id}.json`,
          createTime: Number(n.createTime || ts),
          updateTime: ts,
          contentUpdateTime: ts,
          type: 1,
          encryptType: 0,
          isHandwrite: false,
          isLocked: false,
          isPinned: Boolean(n.isPinned),
          stickTop: n.isPinned ? 1 : 0,
          readOnly: false,
          source: 'adb',
          slot: t.slot,
          serial: t.serial,
          deviceName: t.deviceName,
          brandLabel: t.brandLabel,
        });
      }

      // Discover user-placed .md / .txt files in /Documents/XiaomiNotes (read-only/editable import)
      try {
        if (typeof adbManager.listDirectory === 'function') {
          const entries = await adbManager.listDirectory(t.serial, ADB_NOTES_ROOT, { timeoutMs: 8000, showHidden: false });
          for (const f of entries) {
            if (!f || f.isDirectory || !f.fileName || !/\.(md|markdown|txt)$/i.test(f.fileName)) continue;
            if (knownMdPaths.has(f.savePath)) continue;
            const extId = `ext_${crypto.createHash('md5').update(f.savePath).digest('hex').slice(0, 12)}`;
            if (seenNoteIds.has(extId)) continue;
            const title = f.fileName.replace(/\.[^.]+$/, '') || f.fileName;
            const ts = Number(f.date || 0);
            notes.push({
              guid: `adbnote:${t.slot}:${extId}`,
              adbNoteId: extId,
              noteBookGuid: '0',
              title,
              titleText: title,
              previewText: `设备文件: ${f.fileName}`,
              mdPath: f.savePath,
              storePath: `${ADB_NOTES_STORE}/${extId}.json`,
              externalFile: true,
              createTime: ts,
              updateTime: ts,
              contentUpdateTime: ts,
              type: 1,
              encryptType: 0,
              isHandwrite: false,
              isLocked: false,
              isPinned: false,
              stickTop: 0,
              readOnly: false,
              source: 'adb',
              slot: t.slot,
              serial: t.serial,
              deviceName: t.deviceName,
              brandLabel: t.brandLabel,
            });
          }
        }
      } catch (_) {
        // Folder doesn't exist yet — completely normal
      }

      for (const b of idx.notebooks) {
        if (!b || !b.id) continue;
        const g = `adbbook:${t.slot}:${b.id}`;
        notebooks.push({
          guid: g,
          adbBookId: String(b.id),
          name: String(b.name || '未命名笔记本'),
          nameNew: String(b.name || '未命名笔记本'),
          count: bookCounts.get(g) || 0,
          createTime: Number(b.createTime || 0),
          updateTime: Number(b.updateTime || b.createTime || 0),
          sort: Number(b.sort || 0),
          source: 'adb',
          slot: t.slot,
          serial: t.serial,
          deviceName: t.deviceName,
        });
      }

      const miuiRes = await this._probeMiuiNativeNotes(adbManager, t.serial, t.slot, t.deviceName);
      notebooks.push(...miuiRes.notebooks);
      notes.push(...miuiRes.notes);

      const creationRes = await this._scanMiCreationNotes(adbManager, t.serial, t.slot, t.deviceName, t.brandLabel);
      notebooks.push(...creationRes.notebooks);
      notes.push(...creationRes.notes);
    }

    return { notebooks, notes };
  }

  async _syncVivoCloudNotesAndBooks() {
    await this.fetchSyncState(0).catch(() => {});
    const [booksRaw, statsRaw] = await Promise.all([
      this._cloudRequest('/noteBook/getList', { maxEntries: 100000 }, { encrypt: false }),
      this._cloudRequest('/statistics/note', { type: 0, encryptType: null }, { encrypt: false }).catch(() => null),
    ]);
    const allRawNotes = [];
    let beforeTimeMs;
    for (let pageNum = 1; pageNum <= 5; pageNum += 1) {
      const reqBody = {
        maxEntries: 200,
        pageNum,
        sortField: 0,
        syncProtocolVersion: 200,
        ...(beforeTimeMs !== undefined ? { beforeTimeMs } : {}),
      };
      const notesRaw = await this._cloudRequest('/note/getAllNote/v2', reqBody, { encrypt: true });
      const batch = Array.isArray(notesRaw)
        ? notesRaw
        : Array.isArray(notesRaw && notesRaw.notes)
          ? notesRaw.notes
          : Array.isArray(notesRaw && notesRaw.list)
            ? notesRaw.list
            : [];
      allRawNotes.push(...batch);
      const lowTime = notesRaw && notesRaw.chunkLowTime;
      if (!lowTime || batch.length < 200 || lowTime === beforeTimeMs) {
        break;
      }
      beforeTimeMs = lowTime;
    }

    const booksList = Array.isArray(booksRaw)
      ? booksRaw
      : Array.isArray(booksRaw && booksRaw.noteBooks)
        ? booksRaw.noteBooks
        : Array.isArray(booksRaw && booksRaw.list)
          ? booksRaw.list
          : [];

    // In vivo Notes schema: deleted === 1 means active/alive, 0 = recycle bin, -1 = expunged.
    const isAlive = (x) => x && Number(x.deleted) !== 0 && Number(x.deleted) !== -1 && x.deleted !== false;

    const seenGuids = new Set();
    const dedupedNotes = [];
    for (const n of allRawNotes) {
      if (!isAlive(n) || !n.guid || seenGuids.has(n.guid)) continue;
      seenGuids.add(n.guid);
      dedupedNotes.push(n);
    }

    const cloudNotes = dedupedNotes
      .map((n) => {
        const plainContent = extractNotePlainText(n.content || '');
        const digest = String(n.contentDigest || n.summary || '').trim();
        const isHandwrite = Number(n.type) === 100;
        const isLocked = Number(n.encryptType) === 1;
        const isPinned = Number(n.stickTop) === 1 || n.stickTop === true;
        const firstLine = (digest || plainContent).split('\n')[0] || '';
        return {
          ...n,
          noteBookGuid: n.noteBookGuid !== undefined && n.noteBookGuid !== null ? String(n.noteBookGuid) : '0',
          isHandwrite,
          isLocked,
          isPinned,
          source: 'cloud',
          titleText: String(n.title || '').trim() || firstLine || (isHandwrite ? '手写笔记' : '无标题笔记'),
          previewText: (digest || plainContent).slice(0, 140),
        };
      })
      .sort(compareNotesForDisplay);

    const localByBook = {};
    let localUncat = 0;
    let localEncrypted = 0;
    for (const n of cloudNotes) {
      if (n.isLocked) {
        localEncrypted += 1;
        continue;
      }
      const bg = String(n.noteBookGuid || '0');
      if (bg === '0') localUncat += 1;
      else localByBook[bg] = (localByBook[bg] || 0) + 1;
    }

    const remoteOther = (statsRaw && statsRaw.otherNotes && typeof statsRaw.otherNotes === 'object') ? statsRaw.otherNotes : {};
    const mergedByBook = { ...remoteOther, ...localByBook };
    const cloudBooks = booksList
      .filter(isAlive)
      .map((b) => {
        const g = String(b.guid || '');
        const cnt = localByBook[g] !== undefined ? localByBook[g] : Number(remoteOther[g] || 0);
        return { ...b, count: cnt, source: 'cloud' };
      })
      .sort((a, b) => Number(b.sort || 0) - Number(a.sort || 0) || Number(b.updateTime || 0) - Number(a.updateTime || 0));

    return {
      notebooks: cloudBooks,
      notes: cloudNotes,
      encryptedNotes: localEncrypted || Number((statsRaw && statsRaw.encryptedNotes) || 0),
      uncategorizedNotes: localUncat || Number(remoteOther['0'] || 0),
      byBook: mergedByBook,
    };
  }

  async syncNotesAndBooks(adbCtx = null) {
    const hasCloud = this._hasVivoAuth();
    const hasXiaomi = this._hasXiaomiAuth();
    const adbTargets = this._resolveAdbTargets(adbCtx);
    if (!hasCloud && !hasXiaomi && !adbTargets.length) {
      throw new Error('请先连接小米/Android 设备（ADB）、登录小米云笔记或登录 vivo 账号');
    }

    const activeSources = [];
    let cloudData = { notebooks: [], notes: [], encryptedNotes: 0, uncategorizedNotes: 0, byBook: {} };
    let cloudError = '';
    if (hasCloud) {
      try {
        cloudData = await this._syncVivoCloudNotesAndBooks();
        activeSources.push('cloud');
      } catch (err) {
        cloudError = err && err.message ? err.message : String(err);
        if (!hasXiaomi && !adbTargets.length) throw err;
      }
    }

    let xiaomiData = { notebooks: [], notes: [] };
    let xiaomiError = '';
    if (hasXiaomi) {
      try {
        xiaomiData = await this.xiaomiNotesClient.syncAll();
        activeSources.push('xiaomi-cloud');
      } catch (err) {
        xiaomiError = err && err.message ? err.message : String(err);
        if (!hasCloud && !adbTargets.length) throw err;
      }
    }

    let adbData = { notebooks: [], notes: [] };
    if (adbTargets.length) {
      adbData = await this.syncAdbNotes(adbCtx);
      activeSources.push('adb');
    }

    this.notes = [...cloudData.notes, ...xiaomiData.notes, ...adbData.notes].sort(compareNotesForDisplay);
    this.notebooks = [...cloudData.notebooks, ...xiaomiData.notebooks, ...adbData.notebooks];
    this.activeSources = activeSources;

    const mergedByBook = { ...(cloudData.byBook || {}) };
    let uncat = 0;
    let encrypted = 0;
    for (const n of this.notes) {
      if (n.isLocked) {
        encrypted += 1;
        continue;
      }
      const bg = String(n.noteBookGuid || '0');
      if (bg === '0') uncat += 1;
      else if (mergedByBook[bg] === undefined) {
        mergedByBook[bg] = this.notes.filter((x) => !x.isLocked && String(x.noteBookGuid) === bg).length;
      }
    }
    this.stats = {
      totalNotes: this.notes.length,
      uncategorizedNotes: uncat,
      encryptedNotes: Math.max(encrypted, cloudData.encryptedNotes || 0),
      byBook: mergedByBook,
    };
    this.lastSyncAt = new Date().toISOString();

    return {
      notebooks: this.notebooks,
      notes: this.notes,
      stats: this.stats,
      sources: activeSources,
      cloudError,
      xiaomiError,
      xiaomiAccount: this.xiaomiNotesClient ? this.xiaomiNotesClient.getPublicAccount() : { loggedIn: false },
      lastSyncAt: this.lastSyncAt,
    };
  }

  _indexResources(list = []) {
    if (!Array.isArray(list)) return;
    for (const r of list) {
      if (!r || typeof r !== 'object') continue;
      const g = r.guid ? String(r.guid) : '';
      const name = r.name ? String(r.name) : '';
      if (g) this._resourceMetaCache.set(`guid:${g}`, r);
      if (name) {
        this._resourceMetaCache.set(`name:${name}`, r);
        const m = name.match(/guid\(([^)]+)\)/i);
        if (m && m[1]) this._resourceMetaCache.set(`guid:${m[1]}`, r);
      }
    }
    while (this._resourceMetaCache.size > 400) {
      const oldestKey = this._resourceMetaCache.keys().next().value;
      this._resourceMetaCache.delete(oldestKey);
    }
  }

  _findResourceMeta({ resGuid = '', filename = '' } = {}) {
    const cleanGuid = String(resGuid || '').trim();
    const cleanName = String(filename || '').trim();
    if (cleanGuid && this._resourceMetaCache.has(`guid:${cleanGuid}`)) {
      return this._resourceMetaCache.get(`guid:${cleanGuid}`);
    }
    if (cleanName) {
      if (this._resourceMetaCache.has(`name:${cleanName}`)) {
        return this._resourceMetaCache.get(`name:${cleanName}`);
      }
      const m = cleanName.match(/guid\(([^)]+)\)/i);
      if (m && m[1] && this._resourceMetaCache.has(`guid:${m[1]}`)) {
        return this._resourceMetaCache.get(`guid:${m[1]}`);
      }
    }
    return null;
  }

  _extractResourcesFromIncludeResp(inc) {
    if (!inc) return { item: {}, resources: [] };
    const item = Array.isArray(inc) ? (inc[0] || {}) : (inc.note && typeof inc.note === 'object' ? { ...inc.note, resources: inc.resources || inc.note.resources } : inc);
    const resources = Array.isArray(item && item.resources) ? item.resources : [];
    this._indexResources(resources);
    return { item: item || {}, resources };
  }

  async getNoteDetail(guid, adbCtx = null) {
    if (!guid) throw new Error('缺少笔记 guid');
    const strGuid = String(guid);
    if (strGuid.startsWith('xmnote:')) {
      if (!this.xiaomiNotesClient) throw new Error('未初始化小米云笔记客户端');
      const noteId = strGuid.slice('xmnote:'.length);
      return this.xiaomiNotesClient.getNoteDetail(noteId);
    }
    if (strGuid.startsWith('adbmiui:') || strGuid.startsWith('adbcreation:')) {
      const hit = this.notes.find((n) => String(n.guid) === strGuid);
      if (!hit) throw new Error(strGuid.startsWith('adbcreation:') ? '未找到对应的小米创作笔记' : '未找到对应的小米系统笔记');
      return { ...hit };
    }
    if (strGuid.startsWith('adbnote:')) {
      const parts = strGuid.split(':');
      const slot = parts[1] || '';
      const noteId = parts.slice(2).join(':');
      const cached = this.notes.find((n) => String(n.guid) === strGuid) || {};
      const targets = this._resolveAdbTargets(adbCtx);
      const target = targets.find((t) => t.slot === slot) || targets[0];
      if (!target || !adbCtx || !adbCtx.adbManager) {
        return { ...cached, content: cached.content || '', plainText: cached.plainText || cached.previewText || '' };
      }
      const storePath = cached.storePath || `${ADB_NOTES_STORE}/${noteId}.json`;
      try {
        const rawJson = await adbCtx.adbManager.readTextFile(target.serial, storePath, 10000);
        const stored = JSON.parse(rawJson);
        const contentStr = String(stored.content || '');
        return {
          ...cached,
          ...stored,
          guid: strGuid,
          noteBookGuid: cached.noteBookGuid || '0',
          content: contentStr,
          plainText: extractNotePlainText(contentStr),
          source: 'adb',
          slot: target.slot,
        };
      } catch (_) {
        if (cached.mdPath) {
          try {
            const mdText = await adbCtx.adbManager.readTextFile(target.serial, cached.mdPath, 10000);
            const html = markdownToVnoteHtml(mdText);
            return {
              ...cached,
              guid: strGuid,
              content: html,
              plainText: mdText,
              source: 'adb',
              slot: target.slot,
            };
          } catch (_) {}
        }
        return { ...cached, guid: strGuid, content: cached.content || '', plainText: cached.previewText || '' };
      }
    }
    const cached = this.notes.find((n) => String(n.guid) === strGuid) || {};
    const [detail, includeRaw] = await Promise.all([
      this._cloudRequest('/note/getContent/v2', { guid: String(guid) }, { encrypt: true }),
      this._cloudRequest('/note/getIncludeItem/v2', { guid: String(guid), syncProtocolVersion: 200 }, { encrypt: true }).catch(() => null),
    ]);
    const contentStr =
      typeof detail === 'string'
        ? detail
        : detail && typeof detail.content === 'string'
          ? detail.content
          : String(cached.content || '');
    const extraObj = detail && typeof detail === 'object' ? detail : {};
    const { item: incItem, resources } = this._extractResourcesFromIncludeResp(includeRaw);
    const noteType = extraObj.type !== undefined ? extraObj.type : (incItem.type !== undefined ? incItem.type : cached.type);
    const encType = extraObj.encryptType !== undefined ? extraObj.encryptType : (incItem.encryptType !== undefined ? incItem.encryptType : cached.encryptType);
    const nbGuid =
      extraObj.noteBookGuid !== undefined
        ? extraObj.noteBookGuid
        : incItem.noteBookGuid !== undefined
          ? incItem.noteBookGuid
          : cached.noteBookGuid;
    return {
      ...cached,
      ...incItem,
      ...extraObj,
      guid: extraObj.guid || String(guid),
      title: extraObj.title !== undefined ? extraObj.title : (cached.title || cached.titleText || ''),
      noteBookGuid: nbGuid !== undefined && nbGuid !== null ? String(nbGuid) : '0',
      type: Number(noteType) || 1,
      encryptType: Number(encType) || 0,
      isHandwrite: Number(noteType) === 100,
      isLocked: Number(encType) === 1,
      resources,
      content: contentStr,
      plainText: extractNotePlainText(contentStr),
    };
  }

  _gatewayOrigin() {
    try {
      return new URL(this.gatewayBaseUrl).origin;
    } catch (_) {
      return 'https://psuite.vivo.com.cn';
    }
  }

  async _postCloudDiskJson(fullUrl, bodyObj = {}) {
    const auth = this._requireAuth();
    const bodyStr = JSON.stringify(bodyObj || {});
    // CloudDisk STS endpoints reject cookie headers when cloudChecksum is "null" — send openId + token headers only.
    const headers = {
      Accept: 'application/json, text/plain, */*',
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(bodyStr),
      openId: auth.openId || '',
      token: auth.token || '',
    };
    if (typeof this._requestFn === 'function') {
      const resp = await this._requestFn({ url: fullUrl, method: 'POST', headers, body: bodyObj, rawBody: bodyStr });
      return resp;
    }
    return new Promise((resolve, reject) => {
      const target = new URL(fullUrl);
      const lib = target.protocol === 'http:' ? http : https;
      const req = lib.request(
        {
          hostname: target.hostname,
          port: target.port || (target.protocol === 'http:' ? 80 : 443),
          path: target.pathname + target.search,
          method: 'POST',
          headers,
          timeout: 15000,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            if (res.statusCode === 401) {
              reject(new Error('vivo 账号登录态已过期 (401)，请重新登录'));
              return;
            }
            try {
              resolve(JSON.parse(text));
            } catch (_) {
              reject(new Error(`云盘接口返回非 JSON (${res.statusCode}): ${text.slice(0, 120)}`));
            }
          });
        }
      );
      req.on('timeout', () => req.destroy(new Error('云盘接口请求超时')));
      req.on('error', reject);
      req.write(bodyStr);
      req.end();
    });
  }

  async getCloudDiskStsToken({ forceRefresh = false } = {}) {
    if (!forceRefresh && this._stsCache.token && Date.now() < this._stsCache.expiresAt) {
      return this._stsCache.token;
    }
    const url = `${this._gatewayOrigin()}/vclouddisk/api/suite/web/meta/getStsToken.do`;
    const res = await this._postCloudDiskJson(url, { tokenType: 1 });
    if (!res || Number(res.code) !== 0 || !res.data || !res.data.stsToken) {
      throw new Error(`获取云盘 STS 凭据失败: ${(res && (res.msg || res.message)) || '未知错误'}`);
    }
    const stsToken = String(res.data.stsToken);
    const remaining = Number(res.data.stsRemaining) || 600000;
    this._stsCache = {
      token: stsToken,
      expiresAt: Date.now() + Math.max(60000, remaining - 60000),
    };
    return stsToken;
  }

  async _fetchBinaryUrl(fullUrl) {
    if (typeof this._binaryFetchFn === 'function') {
      return this._binaryFetchFn(fullUrl);
    }
    return new Promise((resolve, reject) => {
      const target = new URL(fullUrl);
      const lib = target.protocol === 'http:' ? http : https;
      const req = lib.request(
        {
          hostname: target.hostname,
          port: target.port || (target.protocol === 'http:' ? 80 : 443),
          path: target.pathname + target.search,
          method: 'GET',
          timeout: 30000,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const buf = Buffer.concat(chunks);
            resolve({ statusCode: res.statusCode, headers: res.headers, buffer: buf });
          });
        }
      );
      req.on('timeout', () => req.destroy(new Error('下载云端笔记资源超时')));
      req.on('error', reject);
      req.end();
    });
  }

  async fetchCloudResource({ noteGuid = '', resGuid = '', filename = '' } = {}) {
    let meta = this._findResourceMeta({ resGuid, filename });
    if (!meta && noteGuid) {
      const inc = await this._cloudRequest('/note/getIncludeItem/v2', { guid: String(noteGuid), syncProtocolVersion: 200 }, { encrypt: true }).catch(() => null);
      this._extractResourcesFromIncludeResp(inc);
      meta = this._findResourceMeta({ resGuid, filename });
    }
    if (!meta || !meta.resourceKey) {
      const err = new Error('未找到对应的云端笔记资源');
      err.statusCode = 404;
      throw err;
    }

    let domainAddr = String(meta.domainAddr || '').trim().replace(/\/+$/, '');
    if (!domainAddr) {
      try {
        const fdUrl = `${this._gatewayOrigin()}/vclouddisk/api/suite/web/meta/fileDomain.do`;
        const fd = await this._postCloudDiskJson(fdUrl, { metaIds: [meta.resourceKey] });
        const first = fd && fd.data && Array.isArray(fd.data.fileDomain) ? fd.data.fileDomain[0] : null;
        if (first && first.domain) domainAddr = String(first.domain).trim().replace(/\/+$/, '');
      } catch (_) {}
    }
    if (!domainAddr) {
      const err = new Error('云端资源缺少域名信息');
      err.statusCode = 404;
      throw err;
    }

    const cacheKey = String(meta.resourceKey);
    if (this._cloudBlobCache.has(cacheKey)) {
      return this._cloudBlobCache.get(cacheKey);
    }

    const downloadOnce = async (forceRefresh) => {
      const stsToken = await this.getCloudDiskStsToken({ forceRefresh });
      const srcUrl = `${domainAddr}/api/file/webdisk/source/${encodeURIComponent(cacheKey)}?stsToken=${encodeURIComponent(stsToken)}`;
      return this._fetchBinaryUrl(srcUrl);
    };

    let res = await downloadOnce(false);
    if (res && (res.statusCode === 401 || res.statusCode === 403)) {
      res = await downloadOnce(true);
    }
    if (!res || res.statusCode >= 400 || !Buffer.isBuffer(res.buffer) || res.buffer.length === 0) {
      const err = new Error(`下载云端笔记资源失败 (HTTP ${(res && res.statusCode) || 502})`);
      err.statusCode = (res && res.statusCode) || 502;
      throw err;
    }

    const fileName = String(meta.name || filename || meta.guid || 'resource');
    const contentType = inferImageContentType(res.headers && res.headers['content-type'], res.buffer, fileName);
    const out = { buffer: res.buffer, contentType, fileName };
    this._cloudBlobCache.set(cacheKey, out);
    while (this._cloudBlobCache.size > 80) {
      const oldestKey = this._cloudBlobCache.keys().next().value;
      this._cloudBlobCache.delete(oldestKey);
    }
    return out;
  }

  _cacheMediaBuffer(buffer, fileName, mimeType) {
    const mediaId = crypto.randomUUID().replace(/-/g, '');
    this._mediaCache.set(mediaId, { fileName, mimeType, buffer, createdAt: Date.now() });
    while (this._mediaCache.size > 200) {
      const oldestKey = this._mediaCache.keys().next().value;
      this._mediaCache.delete(oldestKey);
    }
    return `/api/notes/media/${mediaId}`;
  }

  async getHandwritingPages(guid) {
    const noteGuid = String(guid || '').trim();
    if (!noteGuid) throw new Error('缺少笔记 guid');
    const cached = this._hdwPagesCache.get(noteGuid);
    if (cached && Date.now() - cached.cachedAt < 5 * 60 * 1000) {
      const stillValid = cached.pages.every((p) => {
        const urls = [p.backgroundUrl, p.srcUrl, ...(p.layerUrls || [])].filter((u) => typeof u === 'string' && u.startsWith('/api/notes/media/'));
        return urls.every((u) => this._mediaCache.has(u.slice('/api/notes/media/'.length)));
      });
      if (stillValid) {
        return { orientation: cached.orientation, isUnbounded: cached.isUnbounded, pages: cached.pages };
      }
    }

    const inc = await this._cloudRequest('/note/getIncludeItem/v2', { guid: noteGuid, syncProtocolVersion: 200 }, { encrypt: true });
    const { resources } = this._extractResourcesFromIncludeResp(inc);
    const hdwRes = resources.find((r) => String(r.mime || '').toLowerCase() === 'hdw');
    const hdwPicRes = resources.find((r) => String(r.mime || '').toLowerCase() === 'hdwpic');

    if (hdwRes) {
      try {
        const zipBlob = await this.fetchCloudResource({ noteGuid, resGuid: hdwRes.guid, filename: hdwRes.name });
        const entries = parseZipEntries(zipBlob.buffer);
        const infoBuf = entries.get('info.json');
        const info = infoBuf ? JSON.parse(infoBuf.toString('utf8')) : {};
        const pageList = Array.isArray(info.pages) ? info.pages : [];
        const limit = Number(info.pdfPrepareReadyPagesCnt) || pageList.length;
        const pages = [];

        if (!info.isUnbounded && Array.isArray(info.multilayerStates) && info.multilayerStates.length) {
          const orderedLayers = [...info.multilayerStates].reverse();
          const visMap = {};
          for (const st of orderedLayers) {
            if (!st || !st.visible) continue;
            if (Array.isArray(st.pageListState)) {
              visMap[st.multiLayerId] = {};
              for (const ps of st.pageListState) {
                if (ps && ps.pageGuid) visMap[st.multiLayerId][ps.pageGuid] = !ps.isRemove;
              }
            } else {
              visMap[st.multiLayerId] = { show: true };
            }
          }
          for (let i = 0; i < Math.min(limit, pageList.length); i += 1) {
            const pageId = pageList[i];
            const bgBuf = entries.get(`thumbnails/background_${pageId}.webp`) || entries.get(`thumbnails/${pageId}.webp`);
            const backgroundUrl = bgBuf ? this._cacheMediaBuffer(bgBuf, `${pageId}_bg.webp`, 'image/webp') : '';
            const layerUrls = [];
            for (const st of orderedLayers) {
              const lid = st && st.multiLayerId;
              if (!lid || !visMap[lid]) continue;
              if (visMap[lid].show || visMap[lid][pageId]) {
                const lBuf =
                  entries.get(`thumbnails/multilayer_${pageId}_${lid}_tape.webp`) ||
                  entries.get(`thumbnails/multilayer_${pageId}_${lid}.webp`);
                if (lBuf) {
                  layerUrls.push(this._cacheMediaBuffer(lBuf, `${pageId}_${lid}.webp`, 'image/webp'));
                }
              }
            }
            if (backgroundUrl || layerUrls.length) {
              pages.push({ pageId, backgroundUrl, layerUrls, srcUrl: backgroundUrl || layerUrls[0] || '' });
            }
          }
        } else {
          for (let i = 0; i < Math.min(limit, pageList.length); i += 1) {
            const pageId = pageList[i];
            const imgBuf = entries.get(`thumbnails/${pageId}.webp`) || entries.get(`thumbnails/background_${pageId}.webp`);
            if (imgBuf) {
              const srcUrl = this._cacheMediaBuffer(imgBuf, `${pageId}.webp`, 'image/webp');
              pages.push({ pageId, backgroundUrl: '', layerUrls: [], srcUrl });
            }
          }
        }

        if (pages.length > 0) {
          const result = {
            orientation: info.orientation || 0,
            isUnbounded: Boolean(info.isUnbounded),
            pages,
          };
          this._hdwPagesCache.set(noteGuid, { ...result, cachedAt: Date.now() });
          while (this._hdwPagesCache.size > 20) {
            const oldestKey = this._hdwPagesCache.keys().next().value;
            this._hdwPagesCache.delete(oldestKey);
          }
          return result;
        }
      } catch (_) {
        // Fall through to hdwPic cover preview if .hdw ZIP extraction failed
      }
    }

    if (hdwPicRes) {
      const qs = new URLSearchParams({ noteGuid, guid: String(hdwPicRes.guid || ''), name: String(hdwPicRes.name || '') }).toString();
      return {
        orientation: 0,
        isUnbounded: false,
        pages: [{ pageId: 'cover', backgroundUrl: '', layerUrls: [], srcUrl: `/api/notes/cloud-resource?${qs}` }],
      };
    }

    throw new Error('该手写笔记缺少云端画布资源');
  }

  async createNoteBook(name, adbCtx = null) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('请输入笔记本名称');
    if (!this._hasVivoAuth() && this._hasXiaomiAuth()) {
      const res = await this.xiaomiNotesClient.createFolder(cleanName);
      await this.syncNotesAndBooks(adbCtx).catch(() => {});
      return res;
    }
    const adbTargets = this._resolveAdbTargets(adbCtx);
    if (!this._hasVivoAuth() && adbTargets.length > 0) {
      const target = adbTargets[0];
      const idx = await this._readAdbNotesIndex(adbCtx.adbManager, target.serial);
      const now = Date.now();
      const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      const book = { id, name: cleanName, createTime: now, updateTime: now, sort: 0 };
      idx.notebooks.push(book);
      await this._writeAdbNotesIndex(adbCtx.adbManager, target.serial, idx);
      await this.syncNotesAndBooks(adbCtx).catch(() => {});
      return { source: 'adb', slot: target.slot, guid: `adbbook:${target.slot}:${id}`, notebook: book };
    }
    const now = Date.now();
    const guid = crypto.randomUUID().replace(/-/g, '');
    const attemptCreate = async () => {
      await this.fetchSyncState(0).catch(() => {});
      return this._cloudRequest(
        '/noteBook/create',
        {
          lastUpdateCount: this.lastUpdateCount || 0,
          syncUp: [
            {
              guid,
              name: cleanName,
              nameNew: cleanName,
              iconColor: 'yellow',
              createTime: now,
              updateTime: now,
              sort: 0,
              order: 0,
              deleted: 1,
              parentGuid: null,
            },
          ],
        },
        { encrypt: false }
      );
    };
    let res;
    try {
      res = await attemptCreate();
    } catch (err) {
      if (!this._isSyncConflictError(err)) throw err;
      res = await attemptCreate();
    }
    if (res && typeof res === 'object' && res.updateCount !== undefined) {
      const n = Number(res.updateCount);
      if (Number.isFinite(n)) this.lastUpdateCount = n;
    }
    await this.syncNotesAndBooks().catch(() => {});
    return res;
  }

  async _saveAdbNote({ guid = '', title = '', content = '', noteBookGuid = '0' } = {}, adbCtx = null) {
    const targets = this._resolveAdbTargets(adbCtx);
    if (!targets.length) throw new Error('未检测到已连接的 ADB 设备');
    const rawGuid = String(guid || '').trim();
    if (rawGuid.startsWith('adbmiui:')) {
      throw new Error('小米系统只读笔记不可直接覆盖，请新建笔记或使用「发送到小米笔记」');
    }

    const isExisting = rawGuid.startsWith('adbnote:');
    let slot = '';
    let noteId = '';
    if (isExisting) {
      const parts = rawGuid.split(':');
      slot = parts[1] || '';
      noteId = parts.slice(2).join(':');
    }
    let bookId = '0';
    const rawBook = String(noteBookGuid || '').trim();
    if (rawBook.startsWith('adbbook:')) {
      const parts = rawBook.split(':');
      if (!slot) slot = parts[1] || '';
      const candidate = parts.slice(2).join(':');
      bookId = candidate === 'miui-readonly' ? '0' : candidate;
    }

    const target = targets.find((t) => t.slot === slot) || targets[0];
    if (!noteId) noteId = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    const fullGuid = `adbnote:${target.slot}:${noteId}`;
    const fullBookGuid = bookId && bookId !== '0' ? `adbbook:${target.slot}:${bookId}` : '0';

    const htmlContent = String(content || '').includes('<')
      ? String(content || '')
      : String(content || '')
          .split(/\r?\n/)
          .map((line) => `<p>${line ? line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : '<br>'}</p>`)
          .join('');
    const cleanTitle = String(title || '').trim() || extractNotePlainText(htmlContent).split('\n')[0]?.slice(0, 32) || '无标题笔记';
    const previewText = extractNotePlainText(htmlContent).slice(0, 140);
    const now = Date.now();

    const idx = await this._readAdbNotesIndex(adbCtx.adbManager, target.serial);
    const prevIdx = idx.notes.findIndex((x) => x && String(x.id) === noteId);
    const prev = prevIdx >= 0 ? idx.notes[prevIdx] : null;
    const shortId = noteId.slice(0, 6);
    const safeTitle = sanitizeExportFileName(cleanTitle, 'note').slice(0, 48);
    const mdPath = (prev && prev.mdPath) || `${ADB_NOTES_ROOT}/${safeTitle}_${shortId}.md`;
    const storePath = (prev && prev.storePath) || `${ADB_NOTES_STORE}/${noteId}.json`;

    const converted = vnoteHtmlToMarkdown(htmlContent, { title: cleanTitle, includeTitle: true });
    const record = {
      id: noteId,
      bookId,
      title: cleanTitle,
      previewText,
      mdPath,
      storePath,
      createTime: (prev && prev.createTime) || now,
      updateTime: now,
      isPinned: Boolean(prev && prev.isPinned),
    };
    const storeObj = {
      ...record,
      content: htmlContent,
      plainText: extractNotePlainText(htmlContent),
    };

    await adbCtx.adbManager.writeTextFile(target.serial, storePath, JSON.stringify(storeObj), 12000);
    await adbCtx.adbManager.writeTextFile(target.serial, mdPath, converted.markdown, 12000);

    if (prevIdx >= 0) idx.notes[prevIdx] = record;
    else idx.notes.unshift(record);
    await this._writeAdbNotesIndex(adbCtx.adbManager, target.serial, idx);

    await this.syncNotesAndBooks(adbCtx).catch(() => {});
    const savedNote = {
      guid: fullGuid,
      noteBookGuid: fullBookGuid,
      title: cleanTitle,
      titleText: cleanTitle,
      content: htmlContent,
      plainText: storeObj.plainText,
      previewText,
      mdPath,
      storePath,
      createTime: record.createTime,
      updateTime: now,
      contentUpdateTime: now,
      type: 1,
      encryptType: 0,
      isHandwrite: false,
      isLocked: false,
      isPinned: record.isPinned,
      source: 'adb',
      slot: target.slot,
      deviceName: target.deviceName,
    };
    return { guid: fullGuid, note: savedNote, source: 'adb', result: { ok: true, mdPath } };
  }

  async saveNote({ guid = '', title = '', content = '', noteBookGuid = '0', encryptType = 0 } = {}, adbCtx = null) {
    const rawGuid = String(guid || '').trim();
    const rawBook = String(noteBookGuid || '').trim();
    if (rawGuid.startsWith('adbcreation:') || rawGuid.startsWith('adbmiui:')) {
      throw new Error('该笔记为只读本地快照，不可直接覆盖，请新建笔记或使用「发送到小米笔记」');
    }
    if (
      rawGuid.startsWith('xmnote:') ||
      rawBook.startsWith('xmbook:') ||
      (!this._hasVivoAuth() && this._hasXiaomiAuth() && !rawGuid.startsWith('adbnote:') && !rawBook.startsWith('adbbook:'))
    ) {
      const noteId = rawGuid.startsWith('xmnote:') ? rawGuid.slice('xmnote:'.length) : '';
      const folderId = rawBook.startsWith('xmbook:') ? rawBook.slice('xmbook:'.length) : '0';
      const xmRes = await this.xiaomiNotesClient.saveNote({ noteId, title, html: content, folderId });
      await this.syncNotesAndBooks(adbCtx).catch(() => {});
      const saved = this.notes.find((n) => String(n.guid) === String(xmRes.guid)) || {
        guid: xmRes.guid,
        title,
        titleText: title,
        content,
        noteBookGuid: folderId && folderId !== '0' ? `xmbook:${folderId}` : '0',
        source: 'xiaomi-cloud',
      };
      return { guid: xmRes.guid, note: saved, source: 'xiaomi-cloud', result: xmRes };
    }
    const adbTargets = this._resolveAdbTargets(adbCtx);
    if (
      rawGuid.startsWith('adbnote:') ||
      rawGuid.startsWith('adbmiui:') ||
      rawBook.startsWith('adbbook:') ||
      (!this._hasVivoAuth() && adbTargets.length > 0)
    ) {
      return this._saveAdbNote({ guid: rawGuid, title, content, noteBookGuid: rawBook }, adbCtx);
    }
    const now = Date.now();
    const isNew = !guid;
    const effectiveGuid = guid ? String(guid) : crypto.randomUUID().replace(/-/g, '');
    const effectiveBookGuid = this._normalizeNoteBookGuid(noteBookGuid);
    const htmlContent = String(content || '').includes('<')
      ? String(content || '')
      : String(content || '')
          .split(/\r?\n/)
          .map((line) => `<p>${line ? line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : '<br>'}</p>`)
          .join('');
    const digest = extractNotePlainText(htmlContent).slice(0, 140);

    let lastBuiltNoteItem = null;
    const attemptSave = async (isRetry) => {
      await this.fetchSyncState(0).catch(() => {});

      let existing = !isNew ? this.notes.find((n) => String(n.guid) === String(effectiveGuid)) : null;
      if (!isNew && (!existing || existing.updateSequenceNum === undefined || isRetry)) {
        await this.syncNotesAndBooks().catch(() => {});
        existing = this.notes.find((n) => String(n.guid) === String(effectiveGuid)) || existing;
        if (!existing || existing.updateSequenceNum === undefined) {
          try {
            const inc = await this._cloudRequest(
              '/note/getIncludeItem/v2',
              { guid: effectiveGuid, syncProtocolVersion: 200 },
              { encrypt: true }
            );
            const item = inc && (inc.note || (Array.isArray(inc.notes) ? inc.notes[0] : inc));
            if (item && item.guid) {
              existing = { ...(existing || {}), ...item };
            }
          } catch (_) {
            // Fallback gracefully if getIncludeItem is unavailable
          }
        }
      }

      const noteItem = {
        ...(existing && existing.updateSequenceNum !== undefined ? { updateSequenceNum: existing.updateSequenceNum } : {}),
        guid: effectiveGuid,
        title: String(title || '').trim(),
        contentDigest: digest,
        content: htmlContent,
        noteBookGuid: effectiveBookGuid,
        encryptType: Number(encryptType) || (existing && Number(existing.encryptType)) || 0,
        createTime: (existing && existing.createTime) || now,
        updateTime: now,
        contentUpdateTime: now,
        attrUpdateTime: now,
        deleted: 1,
        type: (existing && existing.type !== undefined ? existing.type : 1),
        bgColor: (existing && existing.bgColor !== undefined ? existing.bgColor : '101'),
        paperTexture: (existing && existing.paperTexture !== undefined ? existing.paperTexture : '0'),
        ...(existing && existing.pageMargins !== undefined ? { pageMargins: existing.pageMargins } : {}),
        symbolCnf: (existing && existing.symbolCnf !== undefined ? existing.symbolCnf : ''),
        stickTop: (existing && existing.stickTop !== undefined ? existing.stickTop : 0),
        stickTopTime: (existing && existing.stickTopTime !== undefined ? existing.stickTopTime : 0),
        importantLevel: (existing && existing.importantLevel !== undefined ? existing.importantLevel : 0),
        alarmTime: (existing && existing.alarmTime !== undefined ? existing.alarmTime : -1),
        pictureMode: (existing && existing.pictureMode !== undefined ? existing.pictureMode : 0),
        conflictTime: (existing && existing.conflictTime !== undefined ? existing.conflictTime : 0),
        syncLock: (existing && existing.syncLock !== undefined ? existing.syncLock : 0),
        isAiNote: (existing && existing.isAiNote !== undefined ? existing.isAiNote : 0),
        syncProtocolVersion: (existing && existing.syncProtocolVersion !== undefined ? existing.syncProtocolVersion : 0),
      };
      lastBuiltNoteItem = noteItem;

      const payload = {
        type: 0,
        lastUpdateCount: this.lastUpdateCount || 0,
        noteBooks: [],
        notes: [noteItem],
        tags: [],
        resources: [],
      };

      const endpoint = isNew ? '/sync/createSync/v2' : '/sync/updateSync/v2';
      const res = await this._cloudRequest(endpoint, payload, { encrypt: true });
      if (res && typeof res === 'object') {
        if (res.updateCount !== undefined) {
          const n = Number(res.updateCount);
          if (Number.isFinite(n)) this.lastUpdateCount = n;
        }
        if (Array.isArray(res.notes)) {
          const matched = res.notes.find((n) => n && String(n.guid) === effectiveGuid);
          if (matched && matched.updateSequenceNum !== undefined) {
            noteItem.updateSequenceNum = matched.updateSequenceNum;
          }
        }
      }
      return res;
    };

    let res;
    try {
      res = await attemptSave(false);
    } catch (err) {
      if (!this._isSyncConflictError(err)) throw err;
      res = await attemptSave(true);
    }

    await this.syncNotesAndBooks().catch(() => {});
    return { guid: effectiveGuid, note: { ...lastBuiltNoteItem, guid: effectiveGuid }, result: res };
  }

  async deleteNotes(guids, { permanent = false } = {}, adbCtx = null) {
    const list = (Array.isArray(guids) ? guids : [guids]).map(String).filter(Boolean);
    if (!list.length) throw new Error('请选择要删除的笔记');
    if (list.some((g) => g.startsWith('adbmiui:') || g.startsWith('adbcreation:'))) {
      throw new Error('小米系统/小米创作只读笔记不可通过 ADB 删除，请在平板对应应用中操作');
    }

    const xmGuids = list.filter((g) => g.startsWith('xmnote:'));
    const adbGuids = list.filter((g) => g.startsWith('adbnote:'));
    const cloudGuids = list.filter((g) => !g.startsWith('adbnote:') && !g.startsWith('xmnote:'));
    const adbResult = { deleted: [] };
    const xmResult = { deleted: [] };

    if (xmGuids.length) {
      if (!this.xiaomiNotesClient) throw new Error('未初始化小米云笔记客户端');
      for (const g of xmGuids) {
        const id = g.slice('xmnote:'.length);
        await this.xiaomiNotesClient.deleteNote(id, { purge: permanent });
        xmResult.deleted.push(g);
      }
      this.notes = this.notes.filter((n) => !xmGuids.includes(String(n.guid)));
    }

    if (adbGuids.length) {
      const targets = this._resolveAdbTargets(adbCtx);
      if (!targets.length) throw new Error('未检测到已连接的 ADB 设备');
      const bySlot = new Map();
      for (const g of adbGuids) {
        const parts = g.split(':');
        const slot = parts[1] || targets[0].slot;
        const id = parts.slice(2).join(':');
        if (!bySlot.has(slot)) bySlot.set(slot, []);
        bySlot.get(slot).push({ guid: g, id });
      }
      for (const [slot, items] of bySlot.entries()) {
        const target = targets.find((t) => t.slot === slot) || targets[0];
        const idx = await this._readAdbNotesIndex(adbCtx.adbManager, target.serial);
        const delPaths = [];
        const delIds = new Set(items.map((x) => x.id));
        for (const it of items) {
          const hitIdx = idx.notes.find((x) => x && String(x.id) === it.id);
          const cached = this.notes.find((x) => String(x.guid) === it.guid);
          const mdPath = (hitIdx && hitIdx.mdPath) || (cached && cached.mdPath) || '';
          const storePath = (hitIdx && hitIdx.storePath) || (cached && cached.storePath) || `${ADB_NOTES_STORE}/${it.id}.json`;
          if (mdPath) delPaths.push(mdPath);
          if (storePath) delPaths.push(storePath);
          adbResult.deleted.push(it.guid);
        }
        idx.notes = idx.notes.filter((x) => !x || !delIds.has(String(x.id)));
        await this._writeAdbNotesIndex(adbCtx.adbManager, target.serial, idx).catch(() => {});
        if (delPaths.length && typeof adbCtx.adbManager.deletePaths === 'function') {
          await adbCtx.adbManager.deletePaths(target.serial, delPaths).catch(() => {});
        }
      }
      this.notes = this.notes.filter((n) => !adbGuids.includes(String(n.guid)));
    }

    if (!cloudGuids.length) {
      return xmGuids.length ? { source: 'xiaomi-cloud', xiaomi: xmResult, adb: adbResult } : { source: 'adb', ...adbResult };
    }

    const attemptDelete = async () => {
      await this.fetchSyncState(0).catch(() => {});
      return this._cloudRequest(
        '/note/expunge',
        {
          lastUpdateCount: this.lastUpdateCount || 0,
          delete: permanent ? cloudGuids : [],
          remove: permanent ? [] : cloudGuids,
        },
        { encrypt: false }
      );
    };
    let res;
    try {
      res = await attemptDelete();
    } catch (err) {
      if (!this._isSyncConflictError(err)) throw err;
      res = await attemptDelete();
    }
    if (res && typeof res === 'object') {
      if (res.updateCount !== undefined) {
        const n = Number(res.updateCount);
        if (Number.isFinite(n)) this.lastUpdateCount = n;
      } else if (Array.isArray(res) && res.length) {
        const usns = res.map((x) => Number(x && x.updateSequenceNum)).filter(Number.isFinite);
        if (usns.length) this.lastUpdateCount = Math.max(this.lastUpdateCount || 0, ...usns);
      }
    }
    this.notes = this.notes.filter((n) => !cloudGuids.includes(String(n.guid)));
    return adbGuids.length ? { cloud: res, adb: adbResult } : res;
  }

  /**
   * Attach WS & lifecycle listeners to a connected device connector for 便签接力 & 连续互通.
   */
  attachConnector(slot, connector) {
    if (!connector || this._attachedConnectors.has(connector)) return;
    this._attachedConnectors.add(connector);

    connector.on('ws-message', (rawMsg) => {
      this._handleWsMessage(slot, connector, rawMsg);
    });
    const clearSlotPending = () => {
      const pendingMap = this._pendingActions.get(slot);
      if (!pendingMap || pendingMap.size === 0) return;
      for (const [act, entry] of pendingMap.entries()) {
        clearTimeout(entry.timer);
        if (entry.connector === connector || !entry.connector) {
          pendingMap.delete(act);
          entry.reject(new Error('设备已断开连接，连续互通已中断'));
        }
      }
    };
    connector.on('disconnected', clearSlotPending);
    connector.on('state', (snap) => {
      if (snap && snap.status === 'disconnected') clearSlotPending();
    });
  }

  _parseNoteActionMessage(rawMsg) {
    if (typeof rawMsg !== 'string') return null;
    const trimmed = rawMsg.trim();
    if (!trimmed) return null;

    // 1. Official JSON envelope format: {"cmd":"takePhoto","resultCode":0,"data":[...]}
    if (trimmed.startsWith('{') && (trimmed.includes('"cmd":') || trimmed.includes('"cmd" :'))) {
      try {
        const obj = JSON.parse(trimmed);
        if (obj && typeof obj.cmd === 'string' && NOTE_ACTION_NAMES.includes(obj.cmd)) {
          return { action: obj.cmd, msgObj: obj };
        }
      } catch (_) {
        // fall through to prefix check
      }
    }

    // 2. Prefix format fallback: takePhoto:{...} or takePhoto{...}
    const matchedAction = NOTE_ACTION_NAMES.find((a) => trimmed.startsWith(a));
    if (!matchedAction) return null;
    const jsonPart = trimmed.slice(matchedAction.length).replace(/^:/, '').trim();
    try {
      const msgObj = jsonPart ? JSON.parse(jsonPart) : {};
      return { action: matchedAction, msgObj };
    } catch (_) {
      return null;
    }
  }

  _handleWsMessage(slot, connector, rawMsg) {
    if (typeof rawMsg !== 'string') return;
    const d = (connector && connector.deviceInfo) || {};
    const deviceName = d.mobileDeviceName || (String(slot).startsWith('pad') ? '平板' : '手机');

    if (rawMsg.startsWith('NOTE_VIEW_DETAIL:')) {
      const bodyStr = rawMsg.slice('NOTE_VIEW_DETAIL:'.length).trim();
      let payload = {};
      try {
        payload = bodyStr ? JSON.parse(bodyStr) : {};
      } catch (_) {
        payload = { title: bodyStr };
      }
      this.activeRelay = {
        slot,
        deviceName,
        active: true,
        guid: String(payload.guid || payload.noteGuid || ''),
        title: String(payload.title || payload.noteTitle || '未命名笔记'),
        notebookGuid: String(payload.notebookGuid || payload.noteBookGuid || '0'),
        receivedAt: new Date().toISOString(),
        raw: payload,
      };
      this.emit('relay', this.activeRelay);
      return;
    }

    if (rawMsg.startsWith('NOTE_LEAVE_DETAIL:')) {
      if (this.activeRelay && this.activeRelay.slot === slot) {
        this.activeRelay = { ...this.activeRelay, active: false, leftAt: new Date().toISOString() };
        this.emit('relay', this.activeRelay);
      }
      return;
    }

    if (rawMsg.startsWith('NOTE_SYNC_COMPLETE:')) {
      this.emit('sync-complete', { slot, deviceName, raw: rawMsg });
      return;
    }

    const parsedAction = this._parseNoteActionMessage(rawMsg);
    if (!parsedAction) return;
    const { action: matchedAction, msgObj } = parsedAction;

    const pendingMap = this._pendingActions.get(slot);
    if (!pendingMap) return;
    const entry = pendingMap.get(matchedAction);
    if (!entry) return;

    const rawCode = msgObj.resultCode !== undefined ? msgObj.resultCode : msgObj.code;
    const code = rawCode === undefined || rawCode === null ? 0 : Number(rawCode);

    // Intermediate non-terminal states: keep waiting on pending action
    if (code === NOTE_WS_CODE.CALL_SUCCESS) {
      if (typeof entry.refreshTimer === 'function') entry.refreshTimer();
      this.emit('action-status', {
        slot,
        deviceName,
        action: matchedAction,
        code,
        status: 'calling',
        message: '设备端已启动，请在手机/平板上完成操作...',
      });
      return;
    }
    if (code === NOTE_WS_CODE.LOCK_SCREEN) {
      if (typeof entry.refreshTimer === 'function') entry.refreshTimer();
      this.emit('action-status', {
        slot,
        deviceName,
        action: matchedAction,
        code,
        status: 'locked',
        message: '设备处于锁屏状态，请先解锁手机/平板屏幕',
      });
      return;
    }

    pendingMap.delete(matchedAction);
    clearTimeout(entry.timer);

    if (code === NOTE_WS_CODE.CANCEL_SUCC) {
      entry.resolve({ action: matchedAction, cancelled: true, media: [], docText: '' });
      return;
    }
    if (code !== NOTE_WS_CODE.SUCCESS && !Number.isNaN(code)) {
      const reasonHint =
        code === NOTE_WS_CODE.PROCESS_KILLED
          ? '设备端原子笔记已退出'
          : code === NOTE_WS_CODE.CALL_FAILED
            ? '设备端拉起功能失败'
            : `resultCode=${code}`;
      entry.reject(new Error(`手机端连续互通操作失败 (action=${matchedAction}, ${reasonHint})`));
      return;
    }

    this._processActionResult(slot, connector, matchedAction, msgObj.data)
      .then(entry.resolve)
      .catch(entry.reject);
  }

  async _downloadDeviceFile(connector, filePath, cmdOrOpts = '') {
    const lib = connector.scheme === 'https' ? https : http;
    const optsArg = typeof cmdOrOpts === 'string' ? { cmd: cmdOrOpts } : cmdOrOpts || {};
    const cmd = String(optsArg.cmd || '');
    const srctype = String(optsArg.srctype || '');
    const queryParts = [`path=${encodeURIComponent(filePath)}`];
    if (srctype) {
      queryParts.push(`srctype=${encodeURIComponent(srctype)}`);
    } else if (cmd) {
      queryParts.push(`cmd=${encodeURIComponent(cmd)}`);
    }
    queryParts.push(`newToken=${encodeURIComponent(connector.token || '')}`);
    const targetPath = `/download/down_files?${queryParts.join('&')}`;
    const opts = {
      hostname: connector.ip,
      port: connector.port,
      path: targetPath,
      method: 'GET',
      headers: {
        newToken: connector.token || '',
        'X-ES-HTTP-VERSION': '1',
      },
      timeout: 30000,
    };
    if (connector.scheme === 'https') opts.rejectUnauthorized = false;

    const { buffer, contentType, fileName } = await new Promise((resolve, reject) => {
      const req = lib.request(opts, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (res.statusCode >= 400) {
            reject(new Error(`下载设备采集文件失败 (HTTP ${res.statusCode})`));
            return;
          }
          const disp = String(res.headers['content-disposition'] || '');
          const m = disp.match(/filename\*?=(?:UTF-8'')?([^;]+)/i);
          const fn = m ? decodeURIComponent(m[1].replace(/["']/g, '').trim()) : path.basename(filePath);
          const ct = inferImageContentType(srctype || res.headers['content-type'], buf, fn);
          resolve({ buffer: buf, contentType: ct, fileName: fn });
        });
      });
      req.on('timeout', () => req.destroy(new Error('下载设备文件超时')));
      req.on('error', reject);
      req.end();
    });

    const mediaUrl = this._cacheMediaBuffer(buffer, fileName, contentType);
    const mediaId = mediaUrl.slice('/api/notes/media/'.length);
    return {
      mediaId,
      fileName,
      mimeType: contentType,
      url: mediaUrl,
    };
  }

  async _processActionResult(slot, connector, action, data) {
    if (action === 'isSupport') {
      const parsed = typeof data === 'string' ? JSON.parse(data) : data || {};
      return { action, support: parsed, media: [], docText: '' };
    }

    if (action === 'takePhoto') {
      let rawList = data;
      if (typeof data === 'string') {
        try {
          rawList = JSON.parse(data);
        } catch (_) {
          rawList = data ? [data] : [];
        }
      }
      const paths = Array.isArray(rawList) ? rawList : rawList ? [rawList] : [];
      const media = [];
      for (const item of paths) {
        const filePath = typeof item === 'string' ? item : item && (item.filePath || item.path || '');
        if (filePath) {
          media.push(await this._downloadDeviceFile(connector, filePath, { cmd: action }));
        }
      }
      return { action, media, docText: '' };
    }

    if (action === 'takeAlbum') {
      let rawList = data;
      if (typeof data === 'string') {
        try {
          rawList = JSON.parse(data);
        } catch (_) {
          rawList = data ? [data] : [];
        }
      }
      const items = Array.isArray(rawList) ? rawList : rawList ? [rawList] : [];
      const media = [];
      for (const item of items) {
        if (typeof item === 'string' && item) {
          media.push(await this._downloadDeviceFile(connector, item, { cmd: action }));
        } else if (item && typeof item === 'object') {
          const filePath = item.filePath || item.path || '';
          const mimeType = item.mimeType || item.srcType || '';
          if (filePath) {
            media.push(await this._downloadDeviceFile(connector, filePath, { cmd: action, srctype: mimeType }));
          }
        }
      }
      return { action, media, docText: '' };
    }

    if (action === 'takeDoc') {
      let parsed = data;
      if (typeof data === 'string') {
        try {
          parsed = JSON.parse(data);
        } catch (_) {
          return { action, media: [], docText: data };
        }
      }
      const docText = parsed && typeof parsed.docText === 'string' ? parsed.docText : '';
      const picPaths = parsed && Array.isArray(parsed.picturePaths) ? parsed.picturePaths : [];
      const media = [];
      for (const p of picPaths) {
        if (typeof p === 'string' && p) {
          media.push(await this._downloadDeviceFile(connector, p, { cmd: action }));
        }
      }
      return { action, media, docText };
    }

    if (action === 'takeGraffiti') {
      let parsed = data;
      if (typeof data === 'string') {
        try {
          parsed = JSON.parse(data);
        } catch (_) {
          parsed = { savePath: data };
        }
      }
      const media = [];
      const mainPath = parsed && (parsed.savePath || parsed.bitmapPath || '');
      if (mainPath) {
        media.push(await this._downloadDeviceFile(connector, mainPath, { cmd: action }));
      }
      const sourcePath = parsed && parsed.sourcePath ? String(parsed.sourcePath) : '';
      return { action, media, docText: '', sourcePath };
    }

    return { action, data, media: [], docText: '' };
  }

  /**
   * Cancel a pending continuity action (or all pending actions on a slot).
   */
  cancelDeviceAction(connector, slot, action = '') {
    const pendingMap = this._pendingActions.get(slot);
    const targets = action
      ? [action]
      : pendingMap
        ? Array.from(pendingMap.keys())
        : [];
    const results = [];
    for (const act of targets) {
      const entry = pendingMap ? pendingMap.get(act) : null;
      if (entry) {
        pendingMap.delete(act);
        clearTimeout(entry.timer);
        entry.resolve({ action: act, cancelled: true, media: [], docText: '' });
      }
      const targetConn = connector || (entry && entry.connector);
      if (targetConn && targetConn.status === 'connected' && act !== 'isSupport') {
        try {
          const payload = { type: act, requestCode: NOTE_ACTION_CODE.CANCEL };
          targetConn.sendWsMessage(`${act}${JSON.stringify(payload)}`);
        } catch (_) {
          // ignore send errors during cancel
        }
      }
      results.push(act);
    }
    return { cancelled: results };
  }

  /**
   * Finish active phone graffiti drawing and retrieve image from PC side (`ISSAVE = 2`).
   */
  finishGraffitiAction(connector, slot, { isSave = true, timeoutMs = 15000 } = {}) {
    return this.triggerDeviceAction(connector, slot, {
      action: 'takeGraffiti',
      requestCode: NOTE_ACTION_CODE.ISSAVE,
      isSave: Boolean(isSave),
      timeoutMs,
    });
  }

  /**
   * Call connected phone/tablet continuity action (`takePhoto`, `takeDoc`, `takeGraffiti`, `takeAlbum`, `isSupport`)
   * over 10380 WS and resolve with downloaded images / OCR text.
   */
  async captureAdbNoteScreenshot(adbManager, serial) {
    if (!adbManager || !serial) throw new Error('未检测到已连接的 ADB 设备');
    const buf = await adbManager.captureScreenshotPng(serial, 15000);
    const fileName = `screenshot_${Date.now()}.png`;
    const mediaUrl = this._cacheMediaBuffer(buf, fileName, 'image/png');
    const mediaId = mediaUrl.slice('/api/notes/media/'.length);
    return {
      action: 'takePhoto',
      source: 'adb',
      media: [{ mediaId, fileName, mimeType: 'image/png', url: mediaUrl }],
      docText: '',
    };
  }

  async cacheDeviceImageForNote(adbManager, serial, remotePath) {
    if (!adbManager || !serial || !remotePath) throw new Error('缺少设备或图片路径');
    const buf = await new Promise((resolve, reject) => {
      const child = adbManager.spawnFileReadStream(serial, remotePath);
      const chunks = [];
      const errChunks = [];
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { child.kill(); } catch (_) {}
        reject(new Error('读取设备图片超时'));
      }, 25000);
      child.stdout.on('data', (c) => chunks.push(c));
      child.stderr.on('data', (c) => errChunks.push(c));
      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const data = Buffer.concat(chunks);
        if (code !== 0 || !data.length) {
          reject(new Error(Buffer.concat(errChunks).toString('utf8').trim() || `读取设备图片失败 (${code})`));
          return;
        }
        resolve(data);
      });
    });
    const fileName = path.posix.basename(String(remotePath)) || `device_${Date.now()}.jpg`;
    const mimeType = inferImageContentType('', buf, fileName);
    const mediaUrl = this._cacheMediaBuffer(buf, fileName, mimeType);
    const mediaId = mediaUrl.slice('/api/notes/media/'.length);
    return {
      action: 'takeAlbum',
      source: 'adb',
      media: [{ mediaId, fileName, mimeType, url: mediaUrl }],
      docText: '',
    };
  }

  async sendNoteToXiaomiNotes(adbManager, serial, { title = '', html = '', plainText = '' } = {}) {
    if (!adbManager || !serial) throw new Error('未检测到已连接的 ADB 设备');
    const text = String(plainText || '').trim() || vnoteHtmlToPlainText(String(html || ''), { title, includeTitle: false }).trim();
    const cleanTitle = String(title || '').trim();
    if (!text && !cleanTitle) throw new Error('当前笔记内容为空');
    return adbManager.shareTextToApp(serial, {
      packageName: 'com.miui.notes',
      title: cleanTitle,
      text: text || cleanTitle,
    });
  }

  triggerDeviceAction(
    connector,
    slot,
    { action = 'takePhoto', requestCode = NOTE_ACTION_CODE.FIRE, isSave = undefined, isContinue = undefined, timeoutMs = 180000, adbManager = null, adbSerial = '' } = {}
  ) {
    if (!connector || connector.status !== 'connected') {
      throw new Error('请先连接支持原子笔记的手机或平板');
    }
    if (connector.mode === 'adb') {
      const serial = String(adbSerial || connector.serial || '').trim();
      if (action === 'takePhoto') {
        return this.captureAdbNoteScreenshot(adbManager, serial);
      }
      if (action === 'takeAlbum') {
        return Promise.reject(new Error('请在页面弹窗中直接选择设备相册图片'));
      }
      return Promise.reject(new Error(`ADB 通用模式暂不支持「${action}」，可使用「截屏插入」或「设备相册」`));
    }
    const valid = new Set(['takePhoto', 'takeDoc', 'takeGraffiti', 'takeAlbum', 'isSupport']);
    if (!valid.has(action)) {
      throw new Error(`不支持的连续互通动作: ${action}`);
    }

    this.attachConnector(slot, connector);
    if (!this._pendingActions.has(slot)) {
      this._pendingActions.set(slot, new Map());
    }
    const pendingMap = this._pendingActions.get(slot);
    if (pendingMap.has(action) && requestCode !== NOTE_ACTION_CODE.ISSAVE) {
      this.cancelDeviceAction(connector, slot, action);
    } else if (pendingMap.has(action)) {
      const old = pendingMap.get(action);
      pendingMap.delete(action);
      clearTimeout(old.timer);
      old.resolve({ action, cancelled: true, media: [], docText: '' });
    }

    return new Promise((resolve, reject) => {
      const effectiveTimeout = Number(timeoutMs) > 0 ? Number(timeoutMs) : 180000;
      const startTimer = () =>
        setTimeout(() => {
          pendingMap.delete(action);
          reject(new Error(`调用设备「${action}」超时，请确认手机处于解锁亮屏状态`));
        }, effectiveTimeout);

      const entry = {
        resolve,
        reject,
        timer: startTimer(),
        connector,
        refreshTimer: () => {
          clearTimeout(entry.timer);
          entry.timer = startTimer();
        },
      };

      pendingMap.set(action, entry);

      let wireMsg;
      if (action === 'isSupport') {
        wireMsg = 'isSupport';
      } else {
        const numericCode = Number.isFinite(Number(requestCode)) ? Number(requestCode) : NOTE_ACTION_CODE.FIRE;
        const payload = {
          type: action,
          requestCode: numericCode,
        };
        if (isSave !== undefined) payload.isSave = Boolean(isSave);
        if (isContinue !== undefined) payload.isContinue = Boolean(isContinue);
        wireMsg = `${action}${JSON.stringify(payload)}`;
      }
      try {
        connector.sendWsMessage(wireMsg);
      } catch (err) {
        clearTimeout(entry.timer);
        pendingMap.delete(action);
        reject(err);
      }
    });
  }

  getCachedMedia(mediaId) {
    return this._mediaCache.get(String(mediaId || '')) || null;
  }

  getStatus() {
    return {
      loggedIn: this._hasVivoAuth(),
      xiaomiLoggedIn: this._hasXiaomiAuth(),
      sources: this.activeSources,
      notebookCount: this.notebooks.length,
      noteCount: this.notes.length,
      lastUpdateCount: this.lastUpdateCount,
      lastSyncAt: this.lastSyncAt,
      activeRelay: this.activeRelay,
    };
  }
}

module.exports = {
  VivoNotesManager,
  NoteMaodunCipher,
  extractNotePlainText,
  parseZipEntries,
  compareNotesForDisplay,
  parseMiCreationRecognizeJson,
  DEFAULT_NOTE_PUB_HEADER,
  NOTE_ACTION_CODE,
  NOTE_WS_CODE,
  ADB_NOTES_ROOT,
  ADB_MICREATION_ENTS,
};
