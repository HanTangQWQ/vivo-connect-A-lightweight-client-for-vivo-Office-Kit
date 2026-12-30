'use strict';

const crypto = require('crypto');
const EventEmitter = require('events');
const http = require('http');
const https = require('https');
const path = require('path');
const zlib = require('zlib');

function assertAllowedVivoCloudDomain(rawDomain, gatewayOrigin = 'https://psuite.vivo.com.cn') {
  const input = String(rawDomain || '').trim();
  if (!input) {
    const err = new Error('云端资源缺少域名信息');
    err.statusCode = 404;
    throw err;
  }
  let parsed;
  try {
    parsed = new URL(input);
  } catch (_) {
    throw new Error('云端资源域名格式无效');
  }
  let gwLoopback = false;
  try {
    const gw = new URL(String(gatewayOrigin || 'https://psuite.vivo.com.cn'));
    const gh = gw.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    gwLoopback = gh === '127.0.0.1' || gh === 'localhost' || gh === '::1';
  } catch (_) {}
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (parsed.protocol === 'http:' && !(isLoopback && gwLoopback)) {
    throw new Error('云端资源域名仅允许使用 HTTPS 协议');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('不支持的云端资源协议');
  }
  const allowed =
    (isLoopback && gwLoopback) ||
    ['.vivo.com.cn', '.vivo.com', '.vivoglobal.com'].some((sfx) => host === sfx.slice(1) || host.endsWith(sfx));
  if (!allowed) {
    throw new Error(`云端资源域名不在白名单内: ${host}`);
  }
  return `${parsed.protocol}//${parsed.host}`;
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

const DOC_WORD_EXTS = new Set(['doc', 'docx', 'dot', 'wps', 'dotx', 'docm', 'dotm', 'rtf']);
const DOC_EXCEL_EXTS = new Set(['xls', 'xlsx', 'csv', 'et', 'ett', 'xlt', 'xltx', 'xlsm']);
const DOC_PPT_EXTS = new Set(['ppt', 'pptx', 'pot', 'potx', 'pps', 'ppsx', 'dps', 'dpt', 'pptm', 'potm', 'ppsm']);
const DOC_PDF_EXTS = new Set(['pdf']);
const DOC_TXT_EXTS = new Set(['txt']);

function classifyDocType(mimeOrExt) {
  const clean = String(mimeOrExt || '').trim().toLowerCase().replace(/^\./, '');
  if (DOC_PDF_EXTS.has(clean)) return 'pdf';
  if (DOC_WORD_EXTS.has(clean)) return 'word';
  if (DOC_EXCEL_EXTS.has(clean)) return 'excel';
  if (DOC_PPT_EXTS.has(clean)) return 'ppt';
  if (DOC_TXT_EXTS.has(clean)) return 'txt';
  return 'other';
}

function inferDocContentType(ext) {
  const clean = String(ext || '').trim().toLowerCase().replace(/^\./, '');
  const map = {
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    dot: 'application/msword',
    dotx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.template',
    rtf: 'application/rtf',
    wps: 'application/vnd.ms-works',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
    csv: 'text/csv; charset=utf-8',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    txt: 'text/plain; charset=utf-8',
  };
  return map[clean] || 'application/octet-stream';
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
function compareNotesForDisplay(a, b, { sortBy = 'update', sortOrder = 'desc' } = {}) {
  const aPinned = Boolean(a && (a.isPinned || Number(a.stickTop) === 1 || a.stickTop === true));
  const bPinned = Boolean(b && (b.isPinned || Number(b.stickTop) === 1 || b.stickTop === true));
  if (aPinned !== bPinned) return bPinned ? 1 : -1;
  if (aPinned && bPinned) {
    const pinTimeDiff = Number(b.stickTopTime || 0) - Number(a.stickTopTime || 0);
    if (pinTimeDiff !== 0) return pinTimeDiff;
  }
  const byCreate = sortBy === 'create';
  const dir = sortOrder === 'asc' ? 1 : -1;
  const getPrimaryTs = (n) => {
    if (!n) return 0;
    return byCreate
      ? Number(n.createTime || n.updateTime || n.contentUpdateTime || 0)
      : Number(n.updateTime || n.contentUpdateTime || n.createTime || 0);
  };
  const getSecondaryTs = (n) => {
    if (!n) return 0;
    return byCreate
      ? Number(n.updateTime || n.contentUpdateTime || n.createTime || 0)
      : Number(n.createTime || n.updateTime || n.contentUpdateTime || 0);
  };
  const primaryDiff = getPrimaryTs(a) - getPrimaryTs(b);
  if (primaryDiff !== 0) return primaryDiff * dir;
  const secondaryDiff = getSecondaryTs(a) - getSecondaryTs(b);
  if (secondaryDiff !== 0) return secondaryDiff * dir;
  return String((a && a.guid) || '').localeCompare(String((b && b.guid) || ''));
}

class VivoNotesManager extends EventEmitter {
  constructor({ gatewayBaseUrl = 'https://psuite.vivo.com.cn/vbusiness', accountManager = null, requestFn = null, binaryFetchFn = null } = {}) {
    super();
    this.gatewayBaseUrl = gatewayBaseUrl.replace(/\/+$/, '');
    this.accountManager = accountManager;
    this.cipher = new NoteMaodunCipher();
    this._requestFn = requestFn;
    this._binaryFetchFn = binaryFetchFn;
    this.notebooks = [];
    this.notes = [];
    this.stats = { totalNotes: 0, uncategorizedNotes: 0, encryptedNotes: 0, byBook: {} };
    this.lastUpdateCount = 0;
    this.lastSyncAt = null;
    this.activeRelay = null; // { slot, deviceName, guid, title, notebookGuid, receivedAt }
    this._pendingActions = new Map(); // slot -> Map<action, { resolve, reject, timer, connector }>
    this._mediaCache = new Map(); // mediaId -> { fileName, mimeType, buffer, createdAt }
    this._stsCache = { token: '', expiresAt: 0 };
    this._resourceMetaCache = new Map(); // key (resGuid / filename) -> resource metadata
    this._cloudBlobCache = new Map(); // resourceKey -> { buffer, contentType, fileName }
    this._hdwPagesCache = new Map(); // noteGuid -> { orientation, isUnbounded, pages, cachedAt }
    this.documents = [];
    this.docLastUpdateCount = 0;
    this.docLastSyncAt = null;
    this._docBlobCache = new Map(); // documentKey -> { buffer, contentType, fileName }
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

  async syncNotesAndBooks() {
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

    this.notes = dedupedNotes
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
          titleText: String(n.title || '').trim() || firstLine || (isHandwrite ? '手写笔记' : '无标题笔记'),
          previewText: (digest || plainContent).slice(0, 140),
        };
      })
      .sort(compareNotesForDisplay);

    const localByBook = {};
    let localUncat = 0;
    let localEncrypted = 0;
    for (const n of this.notes) {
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
    this.notebooks = booksList
      .filter(isAlive)
      .map((b) => {
        const g = String(b.guid || '');
        const cnt = localByBook[g] !== undefined ? localByBook[g] : Number(remoteOther[g] || 0);
        return { ...b, count: cnt };
      })
      .sort((a, b) => Number(b.sort || 0) - Number(a.sort || 0) || Number(b.updateTime || 0) - Number(a.updateTime || 0));

    this.stats = {
      totalNotes: this.notes.length || Number((statsRaw && statsRaw.totalNotes) || 0),
      uncategorizedNotes: localUncat || Number(remoteOther['0'] || 0),
      encryptedNotes: localEncrypted || Number((statsRaw && statsRaw.encryptedNotes) || 0),
      byBook: mergedByBook,
    };

    this.lastSyncAt = new Date().toISOString();

    return {
      notebooks: this.notebooks,
      notes: this.notes,
      stats: this.stats,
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

  async getNoteDetail(guid) {
    if (!guid) throw new Error('缺少笔记 guid');
    const cached = this.notes.find((n) => String(n.guid) === String(guid)) || {};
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

  clearAccountState() {
    this.notes = [];
    this.notebooks = [];
    if (this.noteDetailCache && typeof this.noteDetailCache.clear === 'function') this.noteDetailCache.clear();
    if (this._resourceMetaMap && typeof this._resourceMetaMap.clear === 'function') this._resourceMetaMap.clear();
    if (this._cloudBlobCache && typeof this._cloudBlobCache.clear === 'function') this._cloudBlobCache.clear();
    this._stsCache = { openId: '', token: '', expiresAt: 0 };
    this.lastSyncAt = null;
    this.lastUpdateCount = 0;
    this.clearDocumentsState();
  }

  async getCloudDiskStsToken({ forceRefresh = false } = {}) {
    const auth = this._requireAuth();
    const curOpenId = String((auth && auth.openId) || '');
    if (!forceRefresh && this._stsCache.token && this._stsCache.openId === curOpenId && Date.now() < this._stsCache.expiresAt) {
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
      openId: curOpenId,
      token: stsToken,
      expiresAt: Date.now() + Math.max(60000, remaining - 60000),
    };
    return stsToken;
  }

  async _fetchBinaryUrl(fullUrl, extraHeaders = {}) {
    if (typeof this._binaryFetchFn === 'function') {
      return this._binaryFetchFn(fullUrl, extraHeaders);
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
          headers: extraHeaders && typeof extraHeaders === 'object' ? extraHeaders : {},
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
    domainAddr = assertAllowedVivoCloudDomain(domainAddr, this._gatewayOrigin());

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

  async createNoteBook(name) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('请输入笔记本名称');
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

  async saveNote({ guid = '', title = '', content = '', noteBookGuid = '0', encryptType = 0 } = {}) {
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

  async deleteNotes(guids, { permanent = false } = {}) {
    const list = (Array.isArray(guids) ? guids : [guids]).map(String).filter(Boolean);
    if (!list.length) throw new Error('请选择要删除的笔记');
    const attemptDelete = async () => {
      await this.fetchSyncState(0).catch(() => {});
      return this._cloudRequest(
        '/note/expunge',
        {
          lastUpdateCount: this.lastUpdateCount || 0,
          delete: permanent ? list : [],
          remove: permanent ? [] : list,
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
    this.notes = this.notes.filter((n) => !list.includes(String(n.guid)));
    return res;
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
          let fn = path.basename(filePath);
          if (m && m[1]) {
            const rawFn = m[1].replace(/["']/g, '').trim();
            try {
              fn = decodeURIComponent(rawFn) || fn;
            } catch (_) {
              fn = rawFn || fn;
            }
          }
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
  triggerDeviceAction(
    connector,
    slot,
    { action = 'takePhoto', requestCode = NOTE_ACTION_CODE.FIRE, isSave = undefined, isContinue = undefined, timeoutMs = 180000 } = {}
  ) {
    if (!connector || connector.status !== 'connected') {
      throw new Error('请先连接支持原子笔记的手机或平板');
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

  /* ===== Cloud Documents (官方 /document/* & /officeOnlineInner/getEditUrl) ===== */

  _normalizeDocItem(d) {
    const rawName = String((d && d.name) || '').trim() || '未命名文档';
    const rawMime = String((d && d.mime) || '').trim().replace(/^\./, '').toLowerCase();
    const extFromName = path.extname(rawName).replace(/^\./, '').toLowerCase();
    const ext = rawMime || extFromName;
    const docType = classifyDocType(ext);
    const lowerName = rawName.toLowerCase();
    const fileName = ext && !lowerName.endsWith(`.${ext}`) ? `${rawName}.${ext}` : rawName;
    const createTime = Number(d && d.createTime) || 0;
    const updateTime = Number(d && d.updateTime) || 0;
    return {
      guid: String((d && d.guid) || ''),
      name: rawName,
      fileName,
      mime: ext,
      displayExt: ext.toUpperCase(),
      docType,
      documentSize: Number(d && d.documentSize) || 0,
      documentKey: String((d && d.documentKey) || ''),
      domainAddr: String((d && d.domainAddr) || '').trim().replace(/\/+$/, ''),
      createTime,
      updateTime,
      sortTime: updateTime || createTime,
      updateSequenceNum: d ? d.updateSequenceNum : undefined,
      status: d ? d.status : undefined,
      ex1: String((d && d.ex1) || ''),
    };
  }

  _computeDocCounts(list = this.documents) {
    const counts = { all: 0, pdf: 0, word: 0, excel: 0, ppt: 0, txt: 0 };
    for (const d of Array.isArray(list) ? list : []) {
      counts.all += 1;
      if (d && counts[d.docType] !== undefined) counts[d.docType] += 1;
    }
    return counts;
  }

  getDocumentsState() {
    return {
      documents: [...this.documents],
      counts: this._computeDocCounts(this.documents),
      lastSyncAt: this.docLastSyncAt,
      lastUpdateCount: this.docLastUpdateCount,
    };
  }

  clearDocumentsState() {
    this.documents = [];
    this.docLastUpdateCount = 0;
    this.docLastSyncAt = null;
    this._docBlobCache.clear();
  }

  async syncDocuments() {
    const [stateRes, totalNumRaw] = await Promise.all([
      this._cloudRequest('/sync/getSyncState', { type: 2 }, { encrypt: false }).catch(() => null),
      this._cloudRequest('/document/getTotalNum', {}, { encrypt: false }).catch(() => 0),
    ]);
    if (stateRes && typeof stateRes === 'object' && stateRes.updateCount !== undefined) {
      const n = Number(stateRes.updateCount);
      if (Number.isFinite(n)) this.docLastUpdateCount = n;
    }
    const totalNum = typeof totalNumRaw === 'number'
      ? totalNumRaw
      : Number((totalNumRaw && (totalNumRaw.totalNum ?? totalNumRaw.total ?? totalNumRaw.count)) || 0);
    const maxEntries = Math.max(Number.isFinite(totalNum) ? totalNum : 0, 10000);
    const rawList = await this._cloudRequest('/document/getList', { maxEntries }, { encrypt: false });
    const batch = Array.isArray(rawList)
      ? rawList
      : Array.isArray(rawList && rawList.documents)
        ? rawList.documents
        : Array.isArray(rawList && rawList.list)
          ? rawList.list
          : [];
    const isAlive = (x) => x && Number(x.deleted) !== 0 && Number(x.deleted) !== -1 && x.deleted !== false;
    const seen = new Set();
    const next = [];
    for (const item of batch) {
      if (!isAlive(item) || !item.guid) continue;
      const g = String(item.guid);
      if (seen.has(g)) continue;
      seen.add(g);
      next.push(this._normalizeDocItem(item));
    }
    next.sort((a, b) => b.sortTime - a.sortTime || a.fileName.localeCompare(b.fileName));
    this.documents = next;
    this.docLastSyncAt = new Date().toISOString();
    return this.getDocumentsState();
  }

  async getDocumentDetail(guid) {
    const cleanGuid = String(guid || '').trim();
    if (!cleanGuid) {
      const err = new Error('缺少文档 guid');
      err.statusCode = 400;
      throw err;
    }
    let doc = this.documents.find((d) => d.guid === cleanGuid) || null;
    if (!doc || !doc.documentKey) {
      const remote = await this._cloudRequest('/document/get', { guid: cleanGuid }, { encrypt: false }).catch(() => null);
      if (remote && typeof remote === 'object' && (remote.guid || remote.documentKey)) {
        doc = this._normalizeDocItem({ ...(doc || {}), ...remote, guid: remote.guid || cleanGuid });
      }
    }
    if (!doc) {
      const err = new Error('未找到对应的云端文档');
      err.statusCode = 404;
      throw err;
    }
    return doc;
  }

  async getDocumentEditUrl(guid) {
    const doc = await this.getDocumentDetail(guid);
    const typeMap = { excel: 's', word: 'w', txt: 'w', ppt: 'p', pdf: 'f' };
    const res = await this._cloudRequest(
      '/officeOnlineInner/getEditUrl',
      {
        guid: doc.guid,
        type: typeMap[doc.docType] || 'f',
        fileId: doc.documentKey,
      },
      { encrypt: false }
    );
    const url = typeof res === 'string'
      ? res
      : String((res && (res.url || res.editUrl || res.previewUrl || res.link)) || '');
    return { url, docType: doc.docType, doc };
  }

  async _resolveDocDomain(doc) {
    let domainAddr = String((doc && doc.domainAddr) || '').trim().replace(/\/+$/, '');
    if (!domainAddr && doc && doc.documentKey) {
      try {
        const fdUrl = `${this._gatewayOrigin()}/vclouddisk/api/suite/web/meta/fileDomain.do`;
        const fd = await this._postCloudDiskJson(fdUrl, { metaIds: [doc.documentKey] });
        const first = fd && fd.data && Array.isArray(fd.data.fileDomain) ? fd.data.fileDomain[0] : null;
        if (first && first.domain) domainAddr = String(first.domain).trim().replace(/\/+$/, '');
      } catch (_) {}
    }
    if (!domainAddr) {
      const err = new Error('云端文档缺少下载域名信息');
      err.statusCode = 404;
      throw err;
    }
    return assertAllowedVivoCloudDomain(domainAddr, this._gatewayOrigin());
  }

  async downloadCloudDocument(guid) {
    const auth = this._requireAuth();
    const doc = await this.getDocumentDetail(guid);
    if (!doc.documentKey) {
      const err = new Error('云端文档缺少 documentKey');
      err.statusCode = 404;
      throw err;
    }
    if (this._docBlobCache.has(doc.documentKey)) {
      const cached = this._docBlobCache.get(doc.documentKey);
      return { ...cached, doc };
    }
    const domainAddr = await this._resolveDocDomain(doc);
    const tryDownload = async (forceRefresh) => {
      const stsToken = await this.getCloudDiskStsToken({ forceRefresh });
      const dlUrl = `${domainAddr}/api/file/webdisk/download.do?_t=${Date.now()}`;
      let resp = await this._fetchBinaryUrl(dlUrl, {
        'x-yun-ststoken': stsToken,
        'x-yun-openid': auth.openId || '',
        'x-yun-metaid': doc.documentKey,
      }).catch(() => null);
      if (!resp || resp.statusCode === 404 || resp.statusCode === 405 || !Buffer.isBuffer(resp.buffer) || resp.buffer.length === 0) {
        const srcUrl = `${domainAddr}/api/file/webdisk/source/${encodeURIComponent(doc.documentKey)}?stsToken=${encodeURIComponent(stsToken)}`;
        resp = await this._fetchBinaryUrl(srcUrl);
      }
      return resp;
    };

    let res = await tryDownload(false);
    if (res && (res.statusCode === 401 || res.statusCode === 403)) {
      res = await tryDownload(true);
    }
    if (!res || res.statusCode >= 400 || !Buffer.isBuffer(res.buffer) || res.buffer.length === 0) {
      const err = new Error(`下载云端文档失败 (HTTP ${(res && res.statusCode) || 502})`);
      err.statusCode = (res && res.statusCode) || 502;
      throw err;
    }

    const out = {
      buffer: res.buffer,
      contentType: inferDocContentType(doc.mime),
      fileName: doc.fileName,
    };
    if (res.buffer.length <= 20 * 1024 * 1024) {
      this._docBlobCache.set(doc.documentKey, out);
      while (this._docBlobCache.size > 20) {
        const oldestKey = this._docBlobCache.keys().next().value;
        this._docBlobCache.delete(oldestKey);
      }
    }
    return { ...out, doc };
  }

  async _uploadMultipartToCloudDisk(fullUrl, { fileName, buffer, contentType, headers }) {
    const boundary = `----VivoConnectDoc${crypto.randomBytes(12).toString('hex')}`;
    const safeName = String(fileName || 'document').replace(/["\r\n]/g, '_');
    const head = Buffer.from(
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${safeName}"\r\n` +
      `Content-Type: ${contentType || 'application/octet-stream'}\r\n\r\n`,
      'utf8'
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    const payload = Buffer.concat([head, buffer, tail]);
    const reqHeaders = {
      Accept: 'application/json, text/plain, */*',
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': payload.length,
      ...headers,
    };

    if (typeof this._requestFn === 'function') {
      return this._requestFn({
        url: fullUrl,
        method: 'POST',
        headers: reqHeaders,
        body: null,
        rawBody: payload,
        fileName: safeName,
        fileSize: buffer.length,
      });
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
          headers: reqHeaders,
          timeout: 120000,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            if (res.statusCode >= 400) {
              reject(new Error(`上传文档二进制失败 (HTTP ${res.statusCode}): ${text.slice(0, 120)}`));
              return;
            }
            try {
              resolve(text ? JSON.parse(text) : { code: 0 });
            } catch (_) {
              resolve({ code: 0, raw: text });
            }
          });
        }
      );
      req.on('timeout', () => req.destroy(new Error('上传云端文档超时')));
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
  }

  async uploadCloudDocument({ fileName, buffer, lastModified = Date.now() } = {}) {
    const auth = this._requireAuth();
    const cleanName = path.basename(String(fileName || '').trim());
    if (!cleanName) throw new Error('缺少上传文件名');
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('上传文档内容为空');
    const ext = path.extname(cleanName).replace(/^\./, '').toLowerCase();
    const checkSum = crypto.createHash('md5').update(buffer).digest('hex');

    const preUrl = `${this._gatewayOrigin()}/vclouddisk/api/suite/web/meta/preUpload.do`;
    const preRes = await this._postCloudDiskJson(preUrl, {
      name: cleanName,
      fileSize: buffer.length,
      checkSum,
      clientCreateTime: Number(lastModified) || Date.now(),
      width: 0,
      height: 0,
      metaType: 99,
      mimeType: ext,
      rotate: 0,
      source: 'SKETCH',
      category: 'NOTES',
      requestFrom: 'SKETCH_NOTES',
      relateFlag: 1,
      checkSumVersion: '2',
    });
    if (!preRes || Number(preRes.code) !== 0 || !preRes.data || !preRes.data.uploadUrl) {
      throw new Error(`文档预上传失败: ${(preRes && (preRes.msg || preRes.message)) || '未知错误'}`);
    }
    const uploadBase = assertAllowedVivoCloudDomain(String(preRes.data.uploadUrl).trim().replace(/\/+$/, ''), this._gatewayOrigin());
    const metaId = String(preRes.data.metaId || preRes.data.documentKey || '');
    const domainAddr = String(preRes.data.domain || uploadBase).trim().replace(/\/+$/, '');
    if (!metaId) throw new Error('文档预上传未返回 metaId');

    const stsToken = await this.getCloudDiskStsToken();
    const uploadRes = await this._uploadMultipartToCloudDisk(`${uploadBase}/api/file/webdisk/upload.do`, {
      fileName: cleanName,
      buffer,
      contentType: inferDocContentType(ext),
      headers: {
        'x-yun-ststoken': stsToken,
        'x-yun-openid': auth.openId || '',
        'x-yun-metaid': metaId,
        'x-yun-checksum': checkSum,
        'x-yun-checksumVersion': '2',
      },
    });
    if (uploadRes && typeof uploadRes === 'object' && uploadRes.code !== undefined && Number(uploadRes.code) !== 0) {
      throw new Error(`文档分片上传失败: ${uploadRes.msg || uploadRes.message || `code=${uploadRes.code}`}`);
    }

    const confirmUrl = `${this._gatewayOrigin()}/vclouddisk/api/suite/web/meta/confirmUpload.do`;
    const confirmRes = await this._postCloudDiskJson(confirmUrl, {
      metaId,
      checkSum,
      checkSumVersion: 2,
      mode: 1,
    });
    if (confirmRes && typeof confirmRes === 'object' && confirmRes.code !== undefined && Number(confirmRes.code) !== 0) {
      throw new Error(`文档上传确认失败: ${confirmRes.msg || confirmRes.message || `code=${confirmRes.code}`}`);
    }

    const stateRes = await this._cloudRequest('/sync/getSyncState', { type: 2 }, { encrypt: false }).catch(() => null);
    if (stateRes && typeof stateRes === 'object' && stateRes.updateCount !== undefined) {
      const n = Number(stateRes.updateCount);
      if (Number.isFinite(n)) this.docLastUpdateCount = n;
    }

    const now = Date.now();
    const guid = crypto.randomUUID().replace(/-/g, '');
    await this._cloudRequest(
      '/document/create',
      {
        lastUpdateCount: this.docLastUpdateCount || 0,
        syncUp: [
          {
            guid,
            createTime: now,
            updateTime: now,
            name: cleanName,
            mime: ext,
            documentKey: metaId,
            domainAddr,
            documentSize: buffer.length,
          },
        ],
      },
      { encrypt: false }
    );

    await this.syncDocuments().catch(() => {});
    return {
      ok: true,
      guid,
      metaId,
      ...this.getDocumentsState(),
    };
  }

  async renameCloudDocument(guid, newName) {
    const doc = await this.getDocumentDetail(guid);
    const trimmed = String(newName || '').trim();
    if (!trimmed) throw new Error('请输入新文档名称');
    const finalName = doc.mime && !trimmed.toLowerCase().endsWith(`.${doc.mime}`) ? `${trimmed}.${doc.mime}` : trimmed;
    const stateRes = await this._cloudRequest('/sync/getSyncState', { type: 2 }, { encrypt: false }).catch(() => null);
    if (stateRes && typeof stateRes === 'object' && stateRes.updateCount !== undefined) {
      const n = Number(stateRes.updateCount);
      if (Number.isFinite(n)) this.docLastUpdateCount = n;
    }
    const now = Date.now();
    await this._cloudRequest(
      '/document/update',
      {
        lastUpdateCount: this.docLastUpdateCount || 0,
        syncUp: [
          {
            guid: doc.guid,
            name: finalName,
            mime: doc.mime,
            documentKey: doc.documentKey,
            domainAddr: doc.domainAddr,
            documentSize: doc.documentSize,
            createTime: doc.createTime || now,
            updateTime: now,
            deleted: 1,
          },
        ],
      },
      { encrypt: false }
    );
    await this.syncDocuments().catch(() => {});
    return { ok: true, guid: doc.guid, name: finalName, ...this.getDocumentsState() };
  }

  async deleteCloudDocument(guid) {
    const cleanGuid = String(guid || '').trim();
    if (!cleanGuid) throw new Error('缺少文档 guid');
    const stateRes = await this._cloudRequest('/sync/getSyncState', { type: 2 }, { encrypt: false }).catch(() => null);
    if (stateRes && typeof stateRes === 'object' && stateRes.updateCount !== undefined) {
      const n = Number(stateRes.updateCount);
      if (Number.isFinite(n)) this.docLastUpdateCount = n;
    }
    await this._cloudRequest(
      '/document/expunge',
      {
        lastUpdateCount: this.docLastUpdateCount || 0,
        remove: [cleanGuid],
        delete: [],
        updateTime: Date.now(),
      },
      { encrypt: false }
    );
    const prevDoc = this.documents.find((d) => d.guid === cleanGuid);
    if (prevDoc && prevDoc.documentKey) this._docBlobCache.delete(prevDoc.documentKey);
    this.documents = this.documents.filter((d) => d.guid !== cleanGuid);
    await this.syncDocuments().catch(() => {});
    return { ok: true, guid: cleanGuid, ...this.getDocumentsState() };
  }

  getCachedMedia(mediaId) {
    return this._mediaCache.get(String(mediaId || '')) || null;
  }

  getStatus() {
    return {
      loggedIn: Boolean(this.accountManager && this.accountManager.getRawAccount()),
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
  classifyDocType,
  inferDocContentType,
  DEFAULT_NOTE_PUB_HEADER,
  NOTE_ACTION_CODE,
  NOTE_WS_CODE,
};
