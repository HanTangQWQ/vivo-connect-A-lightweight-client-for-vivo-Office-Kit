'use strict';

const crypto = require('crypto');
const EventEmitter = require('events');
const http = require('http');
const https = require('https');
const path = require('path');

/**
 * Exact production RSA+AES key header extracted from official pcsuite (`VNoteServerMaodun`, module 5224 PROD_ENV, keyVersion=1).
 */
const DEFAULT_NOTE_PUB_HEADER =
  'AMwAG0ERY29tLmFuZHJvaWQubm90ZXMAIAABLS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS0KTUlJQklqQU5CZ2txaGtpRzl3MEJBUUVGQUFPQ0FROEFNSUlCQ2dLQ0FRRUF2RElydkxweCsrTUVPNXhlVnk2eVVKcllpNXpLTGRxOU1OTnZiTEd2TGdGN1lMOVZJOWdQV1BKUjJ0NXZJS1ZHaEw4M3MvOE1wNy9aUTgwVG5OekRoYVhmQWtTT202bnBsbWFyMUhGdVpyeUo1Q3JZK2FXNDVzTEpQNzY0aDdpL0NFTU9qMkNweEtnbkdBeFM4SU11cjkwRjJmZmhrUkxyU0NKeG9sclNTMmpGWWkzQjdOZlgvRGlPc2g1cmVmcjZVRmlPMmVtb2d6bXVHMmV5Q2FsMFA1Z21nTFpDWExteGVnOVNJVCtWRzJyMnd3RkhRaml0dEpaRlZsREI0NTA1U2x0Qkd6TnYzYVlJNFY2SktBTHZWcnl4SWdXUzdLV0FpQnd4RU9KVmJFWmdzZXlUNDRrQ1NvcDl3dURXUHF4RWpSRkVOUk9INXpFcHAyeDhpMHNFcVFJREFRQUIKLS0tLS1FTkQgUFVCTElDIEtFWS0tLS0t';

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
 * Strip vivo Atomic Notes custom XML/HTML wrappers to editable plain text or clean preview HTML.
 */
function extractNotePlainText(htmlContent) {
  const s = String(htmlContent || '');
  return s
    .replace(/<vnote-image[^>]*>/gi, '[图片]')
    .replace(/<\/vnote-image>/gi, '')
    .replace(/<vnote-video[^>]*>/gi, '[视频]')
    .replace(/<\/vnote-video>/gi, '')
    .replace(/<vnote-audio[^>]*>/gi, '[语音]')
    .replace(/<\/vnote-audio>/gi, '')
    .replace(/<vnote-doc[^>]*>/gi, '[文档]')
    .replace(/<\/vnote-doc>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Manages Atomic Notes cloud sync (`psuite.vivo.com.cn/vbusiness/note-api/...`)
 * and local phone/tablet continuity (`NOTE_VIEW_DETAIL` relay + `/takeAction` camera/scan/doodle).
 */
class VivoNotesManager extends EventEmitter {
  constructor({ gatewayBaseUrl = 'https://psuite.vivo.com.cn/vbusiness', accountManager = null, requestFn = null } = {}) {
    super();
    this.gatewayBaseUrl = gatewayBaseUrl.replace(/\/+$/, '');
    this.accountManager = accountManager;
    this.cipher = new NoteMaodunCipher();
    this._requestFn = requestFn;
    this.notebooks = [];
    this.notes = [];
    this.lastSyncAt = null;
    this.activeRelay = null; // { slot, deviceName, guid, title, notebookGuid, receivedAt }
    this._pendingActions = new Map(); // slot -> Map<action, { resolve, reject, timer, connector }>
    this._mediaCache = new Map(); // mediaId -> { fileName, mimeType, buffer, createdAt }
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

  async syncNotesAndBooks() {
    const booksRaw = await this._cloudRequest('/noteBook/getList', { beforeUsn: 0, maxEntries: 100000 }, { encrypt: false });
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

    this.notebooks = booksList.filter(isAlive);
    this.notes = dedupedNotes
      .map((n) => {
        const plainContent = extractNotePlainText(n.content || '');
        const digest = String(n.contentDigest || n.summary || '').trim();
        const firstLine = (digest || plainContent).split('\n')[0] || '';
        return {
          ...n,
          titleText: String(n.title || '').trim() || firstLine || '无标题笔记',
          previewText: (digest || plainContent).slice(0, 140),
        };
      })
      .sort((a, b) => Number(b.updateTime || b.contentUpdateTime || 0) - Number(a.updateTime || a.contentUpdateTime || 0));
    this.lastSyncAt = new Date().toISOString();

    return {
      notebooks: this.notebooks,
      notes: this.notes,
      lastSyncAt: this.lastSyncAt,
    };
  }

  async getNoteDetail(guid) {
    if (!guid) throw new Error('缺少笔记 guid');
    const cached = this.notes.find((n) => String(n.guid) === String(guid)) || {};
    const detail = await this._cloudRequest('/note/getContent/v2', { guid: String(guid) }, { encrypt: true });
    const contentStr =
      typeof detail === 'string'
        ? detail
        : detail && typeof detail.content === 'string'
          ? detail.content
          : String(cached.content || '');
    const extraObj = detail && typeof detail === 'object' ? detail : {};
    return {
      ...cached,
      ...extraObj,
      guid: extraObj.guid || String(guid),
      title: extraObj.title !== undefined ? extraObj.title : (cached.title || cached.titleText || ''),
      noteBookGuid: extraObj.noteBookGuid !== undefined ? extraObj.noteBookGuid : (cached.noteBookGuid || '0'),
      content: contentStr,
      plainText: extractNotePlainText(contentStr),
    };
  }

  async createNoteBook(name) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('请输入笔记本名称');
    const now = Date.now();
    const guid = crypto.randomUUID().replace(/-/g, '');
    const res = await this._cloudRequest(
      '/noteBook/create',
      {
        lastUpdateCount: 0,
        syncUp: [
          {
            guid,
            nameNew: cleanName,
            createTime: now,
            updateTime: now,
            order: 0,
            deleted: 1,
          },
        ],
      },
      { encrypt: false }
    );
    await this.syncNotesAndBooks().catch(() => {});
    return res;
  }

  async saveNote({ guid = '', title = '', content = '', noteBookGuid = '0', encryptType = 0 } = {}) {
    const now = Date.now();
    const isNew = !guid;
    const effectiveGuid = guid || crypto.randomUUID().replace(/-/g, '');
    const htmlContent = String(content || '').includes('<')
      ? String(content || '')
      : String(content || '')
          .split(/\r?\n/)
          .map((line) => `<p>${line ? line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : '<br>'}</p>`)
          .join('');
    const digest = extractNotePlainText(htmlContent).slice(0, 140);

    const existing = !isNew ? this.notes.find((n) => String(n.guid) === String(effectiveGuid)) : null;
    const noteItem = {
      ...(existing ? { updateSequenceNum: existing.updateSequenceNum, createTime: existing.createTime } : {}),
      guid: effectiveGuid,
      title: String(title || '').trim(),
      contentDigest: digest,
      content: htmlContent,
      noteBookGuid: String(noteBookGuid || '0'),
      encryptType: Number(encryptType) || 0,
      createTime: (existing && existing.createTime) || now,
      updateTime: now,
      contentUpdateTime: now,
      attrUpdateTime: now,
      deleted: 1,
      type: (existing && existing.type) || 1,
      syncProtocolVersion: 200,
    };

    const payload = {
      type: 0,
      lastUpdateCount: 0,
      noteBooks: [],
      notes: [noteItem],
      tags: [],
      resources: [],
    };

    const endpoint = isNew ? '/sync/createSync/v2' : '/sync/updateSync/v2';
    const res = await this._cloudRequest(endpoint, payload, { encrypt: true });
    await this.syncNotesAndBooks().catch(() => {});
    return { guid: effectiveGuid, note: { ...noteItem, guid: effectiveGuid }, result: res };
  }

  async deleteNotes(guids) {
    const list = (Array.isArray(guids) ? guids : [guids]).map(String).filter(Boolean);
    if (!list.length) throw new Error('请选择要删除的笔记');
    const res = await this._cloudRequest('/note/expunge', { delete: list, remove: [] }, { encrypt: false });
    this.notes = this.notes.filter((n) => !list.includes(String(n.guid)));
    return res;
  }

  /**
   * Attach WS listeners to a connected device connector for 便签接力 & 连续互通.
   */
  attachConnector(slot, connector) {
    if (!connector || this._attachedConnectors.has(connector)) return;
    this._attachedConnectors.add(connector);

    connector.on('ws-message', (rawMsg) => {
      this._handleWsMessage(slot, connector, rawMsg);
    });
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

    const actionNames = ['takePhoto', 'takeDoc', 'takeGraffiti', 'takeAlbum', 'isSupport', 'takePushDoc'];
    const matchedAction = actionNames.find((a) => rawMsg.startsWith(a));
    if (!matchedAction) return;

    const pendingMap = this._pendingActions.get(slot);
    if (!pendingMap) return;
    const entry = pendingMap.get(matchedAction);
    if (!entry) return;

    let msgObj = null;
    try {
      const jsonPart = rawMsg.slice(matchedAction.length).replace(/^:/, '').trim();
      msgObj = JSON.parse(jsonPart || '{}');
    } catch (_) {
      return;
    }

    pendingMap.delete(matchedAction);
    clearTimeout(entry.timer);

    const code = Number(msgObj.resultCode !== undefined ? msgObj.resultCode : msgObj.code);
    if (code === 1) {
      entry.resolve({ action: matchedAction, cancelled: true, media: [], docText: '' });
      return;
    }
    if (code !== 0 && !Number.isNaN(code)) {
      entry.reject(new Error(`手机端连续互通操作失败 (action=${matchedAction}, resultCode=${code})`));
      return;
    }

    this._processActionResult(slot, connector, matchedAction, msgObj.data)
      .then(entry.resolve)
      .catch(entry.reject);
  }

  async _downloadDeviceFile(connector, filePath, cmd) {
    const lib = connector.scheme === 'https' ? https : http;
    const targetPath = `/download/down_files?path=${encodeURIComponent(filePath)}&cmd=${encodeURIComponent(cmd)}&newToken=${encodeURIComponent(connector.token || '')}`;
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
          const ext = path.extname(fn).toLowerCase();
          const ct =
            res.headers['content-type'] ||
            (ext === '.png' ? 'image/png' : ext === '.mp4' ? 'video/mp4' : 'image/jpeg');
          resolve({ buffer: buf, contentType: ct, fileName: fn });
        });
      });
      req.on('timeout', () => req.destroy(new Error('下载设备文件超时')));
      req.on('error', reject);
      req.end();
    });

    const mediaId = crypto.randomUUID().replace(/-/g, '');
    this._mediaCache.set(mediaId, { fileName, mimeType: contentType, buffer, createdAt: Date.now() });
    if (this._mediaCache.size > 60) {
      const oldestKey = this._mediaCache.keys().next().value;
      this._mediaCache.delete(oldestKey);
    }
    return {
      mediaId,
      fileName,
      mimeType: contentType,
      url: `/api/notes/media/${mediaId}`,
    };
  }

  async _processActionResult(slot, connector, action, data) {
    if (action === 'isSupport') {
      const parsed = typeof data === 'string' ? JSON.parse(data) : data || {};
      return { action, support: parsed, media: [], docText: '' };
    }

    if (action === 'takePhoto' || action === 'takeAlbum') {
      const paths = Array.isArray(data) ? data : data ? [data] : [];
      const media = [];
      for (const p of paths) {
        if (typeof p === 'string' && p) {
          media.push(await this._downloadDeviceFile(connector, p, action));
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
          media.push(await this._downloadDeviceFile(connector, p, action));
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
          parsed = { bitmapPath: data };
        }
      }
      const media = [];
      if (parsed && parsed.bitmapPath) {
        media.push(await this._downloadDeviceFile(connector, parsed.bitmapPath, action));
      }
      return { action, media, docText: '' };
    }

    return { action, data, media: [], docText: '' };
  }

  /**
   * Call connected phone/tablet continuity action (`takePhoto`, `takeDoc`, `takeGraffiti`, `takeAlbum`, `isSupport`)
   * over 10380 WS and resolve with downloaded images / OCR text.
   */
  triggerDeviceAction(connector, slot, { action = 'takePhoto', timeoutMs = 120000 } = {}) {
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
    if (pendingMap.has(action)) {
      throw new Error(`设备正在等待「${action}」响应，请在手机/平板端完成操作`);
    }

    return new Promise((resolve, reject) => {
      const requestCode = String(Date.now());
      const timer = setTimeout(() => {
        pendingMap.delete(action);
        reject(new Error(`调用设备「${action}」超时，请确认手机处于解锁亮屏状态`));
      }, timeoutMs);

      pendingMap.set(action, { resolve, reject, timer, connector });

      const wireMsg =
        action === 'isSupport'
          ? 'isSupport'
          : `${action}${JSON.stringify({ type: action, requestCode, isSave: true, isContinue: false })}`;
      try {
        connector.sendWsMessage(wireMsg);
      } catch (err) {
        clearTimeout(timer);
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
      loggedIn: Boolean(this.accountManager && this.accountManager.getRawAccount()),
      notebookCount: this.notebooks.length,
      noteCount: this.notes.length,
      lastSyncAt: this.lastSyncAt,
      activeRelay: this.activeRelay,
    };
  }
}

module.exports = {
  VivoNotesManager,
  NoteMaodunCipher,
  extractNotePlainText,
  DEFAULT_NOTE_PUB_HEADER,
};
