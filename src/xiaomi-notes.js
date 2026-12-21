'use strict';

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');

const DEFAULT_XIAOMI_CLOUD_ORIGIN = 'https://i.mi.com';
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function unescapeHtml(str) {
  return String(str ?? '')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function inferBinaryMime(contentType = '', buf = null) {
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (ct && ct !== 'application/octet-stream') return ct;
  if (Buffer.isBuffer(buf) && buf.length >= 12) {
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  }
  return 'image/jpeg';
}

function parseCookieString(cookieStr = '') {
  const map = {};
  for (const part of String(cookieStr || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) map[k] = v;
  }
  return map;
}

function formatInlineXiaomiXml(segment = '') {
  let s = String(segment || '');
  // Preserve safe inline tags while escaping stray text
  const tokens = [];
  const stash = (html) => {
    const id = `\u0000XMTOK${tokens.length}\u0000`;
    tokens.push(html);
    return id;
  };
  s = s.replace(/<background\s+color="([^"]+)"[^>]*>([\s\S]*?)<\/background>/gi, (_, color, inner) => {
    return stash(`<mark style="background:${escapeHtml(color)}; padding:0 2px; border-radius:3px;">${formatInlineXiaomiXml(inner)}</mark>`);
  });
  s = s.replace(/<(b|i|u|del|s)>([\s\S]*?)<\/\1>/gi, (_, tag, inner) => {
    const t = tag.toLowerCase();
    const htmlTag = t === 'del' ? 's' : t;
    return stash(`<${htmlTag}>${formatInlineXiaomiXml(inner)}</${htmlTag}>`);
  });
  s = escapeHtml(unescapeHtml(s));
  s = s.replace(/\u0000XMTOK(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] || '');
  return s;
}

/**
 * Convert Xiaomi Cloud Notes XML/plain content into editor-compatible VNote HTML.
 * @param {string} xmlContent
 * @param {{ resourceUrlPrefix?: string, settingData?: Array<object> }} [opts]
 * @returns {string}
 */
function xiaomiXmlToVnoteHtml(
  xmlContent,
  { resourceUrlPrefix = '/api/notes/xiaomi-resource?fileId=', settingData = [] } = {}
) {
  const raw = String(xmlContent || '');
  if (!raw.trim()) return '<p style="text-align:left;"><br></p>';

  const imgMarkerRe = /☺\s*([A-Za-z0-9._-]+)(?:<[^>\r\n]*\/>)*/g;
  const referencedIds = new Set();
  const lines = raw.split(/\r?\n/);
  const blocks = [];

  for (const rawLine of lines) {
    let line = rawLine;
    // Check image markers on this line
    const lineImgIds = [];
    line = line.replace(imgMarkerRe, (_, fid) => {
      const cleanId = String(fid || '').trim();
      if (cleanId) {
        referencedIds.add(cleanId);
        lineImgIds.push(cleanId);
      }
      return '';
    });

    // Unwrap <text indent="N">...</text>
    const textMatch = line.match(/^\s*<text(?:\s+[^>]*)?>([\s\S]*)<\/text>\s*$/i);
    if (textMatch) line = textMatch[1];

    // Checkbox / todo item
    const todoMatch = line.match(/^\s*<input\s+[^>]*type="checkbox"[^>]*\/?>\s*([\s\S]*)$/i);
    if (todoMatch) {
      const done = /checked="(?:true|1)"/i.test(line);
      const bodyHtml = formatInlineXiaomiXml(todoMatch[1]);
      blocks.push(`<vnote-todo><todo-item done="${done ? 'true' : 'false'}">${bodyHtml}</todo-item></vnote-todo>`);
    } else if (/^\s*<bullet(?:\s+[^>]*)?\/>\s*/i.test(line)) {
      const stripped = line.replace(/^\s*<bullet(?:\s+[^>]*)?\/>\s*/i, '');
      blocks.push(`<p style="text-align:left;">• ${formatInlineXiaomiXml(stripped)}</p>`);
    } else if (line.trim() !== '') {
      blocks.push(`<p style="text-align:left;">${formatInlineXiaomiXml(line)}</p>`);
    } else if (!lineImgIds.length) {
      blocks.push('<p style="text-align:left;"><br></p>');
    }

    for (const fid of lineImgIds) {
      const src = `${resourceUrlPrefix}${encodeURIComponent(fid)}`;
      blocks.push(`<p style="text-align:left;"><img src="${escapeHtml(src)}" data-xiaomi-fileid="${escapeHtml(fid)}" style="max-width:100%; border-radius:8px;" /></p>`);
    }
  }

  // Append any images declared in setting.data that weren't embedded via ☺ fileId
  if (Array.isArray(settingData)) {
    for (const item of settingData) {
      if (!item || typeof item !== 'object') continue;
      const fid = String(item.fileId || '').trim();
      const mime = String(item.mimeType || '').toLowerCase();
      if (!fid || referencedIds.has(fid)) continue;
      if (mime && !mime.startsWith('image/')) continue;
      referencedIds.add(fid);
      const src = `${resourceUrlPrefix}${encodeURIComponent(fid)}`;
      blocks.push(`<p style="text-align:left;"><img src="${escapeHtml(src)}" data-xiaomi-fileid="${escapeHtml(fid)}" style="max-width:100%; border-radius:8px;" /></p>`);
    }
  }

  return blocks.join('\n');
}

function htmlInlineToXiaomiXml(html = '') {
  let s = String(html || '');
  s = s.replace(/<strong\b[^>]*>([\s\S]*?)<\/strong>/gi, '<b>$1</b>');
  s = s.replace(/<em\b[^>]*>([\s\S]*?)<\/em>/gi, '<i>$1</i>');
  s = s.replace(/<strike\b[^>]*>([\s\S]*?)<\/strike>/gi, '<del>$1</del>');
  s = s.replace(/<s\b[^>]*>([\s\S]*?)<\/s>/gi, '<del>$1</del>');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  // Keep b/i/u/del, strip other inline wrappers
  s = s.replace(/<(?!\/?(?:b|i|u|del)\b)[^>]+>/gi, '');
  return unescapeHtml(s).trim();
}

/**
 * Convert editor HTML back into Xiaomi Cloud Notes XML format.
 * @param {string} htmlContent
 * @returns {string}
 */
function vnoteHtmlToXiaomiXml(htmlContent) {
  const raw = String(htmlContent || '').trim();
  if (!raw) return '';
  if (!/</.test(raw)) {
    return raw
      .split(/\r?\n/)
      .map((line) => `<text indent="1">${line}</text>`)
      .join('\n');
  }

  const outLines = [];
  const blockRe = /<todo-item([^>]*)>([\s\S]*?)<\/todo-item>|<li\b[^>]*>([\s\S]*?)<\/li>|<img\b([^>]*)\/?>|<p\b[^>]*>([\s\S]*?)<\/p>|<div\b[^>]*>([\s\S]*?)<\/div>|<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi;
  let lastIndex = 0;
  let match;
  while ((match = blockRe.exec(raw)) !== null) {
    if (match[1] !== undefined || match[2] !== undefined) {
      const done = /\bdone="true"/i.test(match[1] || '');
      const text = htmlInlineToXiaomiXml(match[2] || '');
      outLines.push(`<text indent="1"><input type="checkbox" checked="${done ? 'true' : 'false'}"/>${text}</text>`);
    } else if (match[3] !== undefined) {
      const text = htmlInlineToXiaomiXml(match[3]);
      outLines.push(`<text indent="1"><bullet indent="1"/>${text}</text>`);
    } else if (match[4] !== undefined) {
      const fidMatch = match[4].match(/data-xiaomi-fileid="([^"]+)"/i) || match[4].match(/fileId=([^&"'\s]+)/i);
      if (fidMatch && fidMatch[1]) {
        const fid = decodeURIComponent(fidMatch[1]);
        outLines.push(`☺ ${fid}<0/><img/>`);
      }
    } else {
      const inner = match[5] !== undefined ? match[5] : match[6] !== undefined ? match[6] : match[7] || '';
      const imgInBlock = inner.match(/<img\b[^>]*>/i);
      if (imgInBlock) {
        const fidMatch =
          imgInBlock[0].match(/data-xiaomi-fileid="([^"]+)"/i) ||
          imgInBlock[0].match(/fileId=([^&"'\s]+)/i);
        const stripped = htmlInlineToXiaomiXml(inner.replace(/<img\b[^>]*>/gi, ''));
        if (stripped) outLines.push(`<text indent="1">${stripped}</text>`);
        if (fidMatch && fidMatch[1]) {
          outLines.push(`☺ ${decodeURIComponent(fidMatch[1])}<0/><img/>`);
        }
      } else {
        const text = htmlInlineToXiaomiXml(inner);
        outLines.push(text ? `<text indent="1">${text}</text>` : '');
      }
    }
    lastIndex = blockRe.lastIndex;
  }

  if (!outLines.length) {
    const plain = htmlInlineToXiaomiXml(raw);
    return plain
      .split(/\r?\n/)
      .map((line) => (line ? `<text indent="1">${line}</text>` : ''))
      .join('\n');
  }

  if (lastIndex < raw.length) {
    const tail = htmlInlineToXiaomiXml(raw.slice(lastIndex));
    if (tail) outLines.push(`<text indent="1">${tail}</text>`);
  }

  return outLines.join('\n');
}

function parseEntryTitle(entry = {}) {
  let extra = {};
  if (typeof entry.extraInfo === 'string' && entry.extraInfo.trim()) {
    try {
      extra = JSON.parse(entry.extraInfo);
    } catch (_) {
      extra = {};
    }
  } else if (entry.extraInfo && typeof entry.extraInfo === 'object') {
    extra = entry.extraInfo;
  }
  const explicit = String(extra.title || entry.subject || entry.title || '').trim();
  if (explicit) return explicit;
  const snippet = String(entry.snippet || entry.content || '').replace(/<[^>]+>/g, '').replace(/☺\s*[A-Za-z0-9._-]+/g, '').trim();
  const firstLine = snippet.split(/\r?\n/)[0] || '';
  return firstLine.slice(0, 48) || '无标题笔记';
}

function parseEntrySetting(entry = {}) {
  if (!entry || !entry.setting) return {};
  if (typeof entry.setting === 'object') return entry.setting;
  try {
    return JSON.parse(String(entry.setting));
  } catch (_) {
    return {};
  }
}

/**
 * Unofficial Xiaomi Cloud Notes client (`i.mi.com/note/*`) authenticated via browser/Electron cookies.
 */
class XiaomiCloudNotesClient {
  constructor({ storePath = '', origin = DEFAULT_XIAOMI_CLOUD_ORIGIN, requestFn = null } = {}) {
    this.storePath = storePath ? String(storePath) : '';
    this.defaultOrigin = origin.replace(/\/+$/, '');
    this._requestFn = requestFn;
    this.session = null;
    this._entryMetaById = new Map(); // noteId -> { tag, folderId, extraInfo, setting, type, colorId }
    this._resourceCache = new Map(); // fileId -> { buffer, contentType }
    if (this.storePath) this._loadSession();
  }

  _loadSession() {
    try {
      if (!fs.existsSync(this.storePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      if (parsed && parsed.serviceToken && (parsed.userId || parsed.cUserId)) {
        this.session = parsed;
      }
    } catch (_) {
      this.session = null;
    }
  }

  _saveSession() {
    if (!this.storePath) return;
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      fs.writeFileSync(this.storePath, JSON.stringify(this.session || {}, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch (_) {
      // ignore persistence errors
    }
  }

  isLoggedIn() {
    return Boolean(this.session && this.session.serviceToken && (this.session.userId || this.session.cUserId));
  }

  getPublicAccount() {
    if (!this.isLoggedIn()) {
      return { loggedIn: false, origin: this.defaultOrigin };
    }
    return {
      loggedIn: true,
      userId: String(this.session.userId || this.session.cUserId || ''),
      origin: String(this.session.origin || this.defaultOrigin),
      savedAt: this.session.savedAt || '',
    };
  }

  setSession({ origin = '', cookieHeader = '', cookies = null, serviceToken = '', userId = '', cUserId = '', ph = '' } = {}) {
    const cookieMap = { ...parseCookieString(cookieHeader) };
    if (Array.isArray(cookies)) {
      for (const c of cookies) {
        if (c && c.name && c.value !== undefined) cookieMap[String(c.name)] = String(c.value);
      }
    } else if (cookies && typeof cookies === 'object') {
      for (const [k, v] of Object.entries(cookies)) {
        if (k && v !== undefined) cookieMap[k] = String(v);
      }
    }
    const finalToken = String(serviceToken || cookieMap.serviceToken || '').trim();
    const finalUserId = String(userId || cookieMap.userId || '').trim();
    const finalCUserId = String(cUserId || cookieMap.cUserId || '').trim();
    const finalPh = String(ph || cookieMap['i.mi.com_ph'] || cookieMap.ph || '').trim();
    if (!finalToken || (!finalUserId && !finalCUserId)) {
      throw new Error('缺少有效的 Xiaomi Cloud Cookie (需要 serviceToken 与 userId)');
    }
    cookieMap.serviceToken = finalToken;
    if (finalUserId) cookieMap.userId = finalUserId;
    if (finalCUserId) cookieMap.cUserId = finalCUserId;
    if (finalPh && !cookieMap['i.mi.com_ph']) cookieMap['i.mi.com_ph'] = finalPh;

    const cleanOrigin = String(origin || this.defaultOrigin).trim().replace(/\/+$/, '') || this.defaultOrigin;
    const normalizedCookieHeader = Object.entries(cookieMap)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');

    this.session = {
      origin: cleanOrigin,
      userId: finalUserId || finalCUserId,
      cUserId: finalCUserId,
      serviceToken: finalToken,
      ph: finalPh,
      cookies: cookieMap,
      cookieHeader: normalizedCookieHeader,
      savedAt: new Date().toISOString(),
    };
    this._saveSession();
    return this.getPublicAccount();
  }

  clearSession() {
    this.session = null;
    this._entryMetaById.clear();
    this._resourceCache.clear();
    if (this.storePath) {
      try { fs.rmSync(this.storePath, { force: true }); } catch (_) {}
    }
  }

  _requireSession() {
    if (!this.isLoggedIn()) {
      throw new Error('请先点击「登录小米云笔记」登录小米账号 (i.mi.com)');
    }
    return this.session;
  }

  buildHeaders({ isPost = false, contentLength = 0 } = {}) {
    const ses = this._requireSession();
    const origin = ses.origin || this.defaultOrigin;
    const headers = {
      Accept: 'application/json, text/plain, */*',
      'User-Agent': DEFAULT_UA,
      Referer: `${origin}/note/h5`,
      Origin: origin,
      Cookie: ses.cookieHeader || '',
    };
    if (isPost) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      headers['Content-Length'] = contentLength;
      if (ses.ph) headers['X-XSRF-TOKEN'] = ses.ph;
    }
    return headers;
  }

  _mergeSetCookies(setCookieHeaders, host) {
    if (!this.session || !Array.isArray(setCookieHeaders) || !setCookieHeaders.length) return;
    if (!/(^|\.)i\.mi\.com$/i.test(String(host || ''))) return;
    const map = { ...(this.session.cookies || {}) };
    let changed = false;
    for (const raw of setCookieHeaders) {
      const first = String(raw || '').split(';')[0];
      const eq = first.indexOf('=');
      if (eq <= 0) continue;
      const k = first.slice(0, eq).trim();
      const v = first.slice(eq + 1).trim();
      if (!k || !v) continue;
      map[k] = v;
      if (k === 'i.mi.com_ph') this.session.ph = v;
      if (k === 'serviceToken') this.session.serviceToken = v;
      changed = true;
    }
    if (changed) {
      this.session.cookies = map;
      this.session.cookieHeader = Object.entries(map).map(([k, v]) => `${k}=${v}`).join('; ');
      this._saveSession();
    }
  }

  async _request(urlPath, { method = 'GET', formBody = null, binary = false, maxRedirects = 5 } = {}) {
    const ses = this._requireSession();
    const baseOrigin = ses.origin || this.defaultOrigin;
    let targetUrl = /^https?:\/\//i.test(urlPath) ? urlPath : `${baseOrigin}${urlPath.startsWith('/') ? urlPath : `/${urlPath}`}`;
    const isPost = method.toUpperCase() === 'POST';
    const bodyStr = isPost && formBody !== null
      ? (typeof formBody === 'string' ? formBody : new URLSearchParams(formBody).toString())
      : '';

    if (typeof this._requestFn === 'function') {
      const resp = await this._requestFn({
        url: targetUrl,
        method: method.toUpperCase(),
        headers: this.buildHeaders({ isPost, contentLength: Buffer.byteLength(bodyStr) }),
        body: bodyStr,
        formBody,
        binary,
      });
      if (resp && resp.redirectTo && maxRedirects > 0) {
        const nextUrl = new URL(resp.redirectTo, targetUrl);
        if (/account\.xiaomi\.com/i.test(nextUrl.hostname)) {
          throw new Error('小米云笔记登录态已过期，请点击「登录小米云笔记」重新登录');
        }
        if (/(^|\.)i\.mi\.com$/i.test(nextUrl.hostname) && nextUrl.origin !== this.session.origin) {
          this.session.origin = nextUrl.origin;
          this._saveSession();
        }
        return this._request(nextUrl.toString(), { method, formBody, binary, maxRedirects: maxRedirects - 1 });
      }
      if (resp && (resp.statusCode === 401 || resp.statusCode === 403)) {
        throw new Error('小米云笔记登录态已过期，请点击「登录小米云笔记」重新登录');
      }
      if (binary) return resp;
      const dataObj = resp && resp.statusCode !== undefined && resp.data !== undefined ? resp.data : resp;
      if (dataObj && typeof dataObj === 'object' && dataObj.code !== undefined) {
        const code = Number(dataObj.code);
        if (code === 401 || code === 40001 || code === 403) {
          throw new Error('小米云笔记登录态已过期，请点击「登录小米云笔记」重新登录');
        }
        if (code !== 0) {
          throw new Error(`小米云笔记接口异常 (${dataObj.code}): ${dataObj.description || dataObj.message || '请求失败'}`);
        }
      }
      return dataObj;
    }

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const parsed = new URL(targetUrl);
      const lib = parsed.protocol === 'http:' ? http : https;
      const isMiHost = /(^|\.)i\.mi\.com$/i.test(parsed.hostname);
      const headers = isMiHost
        ? this.buildHeaders({ isPost: isPost && hop === 0, contentLength: Buffer.byteLength(bodyStr) })
        : { Accept: '*/*', 'User-Agent': DEFAULT_UA };

      const resp = await new Promise((resolve, reject) => {
        const req = lib.request(
          {
            hostname: parsed.hostname,
            port: parsed.port || (parsed.protocol === 'http:' ? 80 : 443),
            path: parsed.pathname + parsed.search,
            method: hop > 0 && !isMiHost ? 'GET' : method.toUpperCase(),
            headers,
            timeout: 20000,
          },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              resolve({
                statusCode: res.statusCode || 0,
                headers: res.headers || {},
                buffer: Buffer.concat(chunks),
              });
            });
          }
        );
        req.on('timeout', () => req.destroy(new Error('小米云笔记请求超时')));
        req.on('error', reject);
        if (isPost && hop === 0 && bodyStr) req.write(bodyStr);
        req.end();
      });

      this._mergeSetCookies(resp.headers['set-cookie'], parsed.hostname);

      if ([301, 302, 303, 307, 308].includes(resp.statusCode) && resp.headers.location) {
        const nextUrl = new URL(resp.headers.location, targetUrl);
        if (/account\.xiaomi\.com/i.test(nextUrl.hostname)) {
          throw new Error('小米云笔记登录态已过期，请点击「登录小米云笔记」重新登录');
        }
        if (/(^|\.)i\.mi\.com$/i.test(nextUrl.hostname) && nextUrl.origin !== this.session.origin) {
          this.session.origin = nextUrl.origin;
          this._saveSession();
        }
        targetUrl = nextUrl.toString();
        continue;
      }

      if (resp.statusCode === 401 || resp.statusCode === 403) {
        throw new Error('小米云笔记登录态已过期，请点击「登录小米云笔记」重新登录');
      }

      if (binary) {
        if (resp.statusCode >= 400) {
          throw new Error(`下载小米云笔记图片失败 (HTTP ${resp.statusCode})`);
        }
        return {
          statusCode: resp.statusCode,
          buffer: resp.buffer,
          contentType: inferBinaryMime(resp.headers['content-type'], resp.buffer),
        };
      }

      const text = resp.buffer.toString('utf8');
      let json;
      try {
        json = JSON.parse(text);
      } catch (_) {
        throw new Error(`小米云笔记返回非 JSON (${resp.statusCode}): ${text.slice(0, 120)}`);
      }
      if (json && typeof json === 'object' && json.code !== undefined) {
        const code = Number(json.code);
        if (code === 401 || code === 40001 || code === 403) {
          throw new Error('小米云笔记登录态已过期，请点击「登录小米云笔记」重新登录');
        }
        if (code !== 0) {
          throw new Error(`小米云笔记接口异常 (${json.code}): ${json.description || json.message || '请求失败'}`);
        }
      }
      return json;
    }

    throw new Error('小米云笔记重定向次数过多');
  }

  async verifySession() {
    await this._request(`/note/full/page/?ts=${Date.now()}&limit=1`, { method: 'GET' });
    return this.getPublicAccount();
  }

  async syncAll() {
    this._requireSession();
    const rawEntries = [];
    const folderMap = new Map();
    let syncTag = '';
    const seenTags = new Set();

    for (let page = 0; page < 10; page += 1) {
      const qs = new URLSearchParams({ ts: String(Date.now()), limit: '200' });
      if (syncTag) qs.set('syncTag', syncTag);
      const resp = await this._request(`/note/full/page/?${qs.toString()}`, { method: 'GET' });
      const data = (resp && resp.data) || {};
      const folders = Array.isArray(data.folders) ? data.folders : [];
      for (const f of folders) {
        if (!f || f.id === undefined || f.id === null) continue;
        if (String(f.status || '').toLowerCase() === 'deleted') continue;
        folderMap.set(String(f.id), f);
      }
      const entries = Array.isArray(data.entries) ? data.entries : [];
      rawEntries.push(...entries);

      const nextTag = data.syncTag !== undefined && data.syncTag !== null ? String(data.syncTag) : '';
      const lastPage = Boolean(data.lastPage);
      if (lastPage || !nextTag || nextTag === syncTag || seenTags.has(nextTag) || entries.length === 0) {
        break;
      }
      seenTags.add(nextTag);
      syncTag = nextTag;
    }

    const notes = [];
    const seenIds = new Set();
    const bookCounts = new Map();
    for (const e of rawEntries) {
      if (!e || e.id === undefined || e.id === null) continue;
      if (String(e.status || '').toLowerCase() === 'deleted') continue;
      const id = String(e.id);
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const folderId = e.folderId !== undefined && e.folderId !== null ? String(e.folderId) : '0';
      const noteBookGuid = folderId && folderId !== '0' ? `xmbook:${folderId}` : '0';
      if (noteBookGuid !== '0') bookCounts.set(noteBookGuid, (bookCounts.get(noteBookGuid) || 0) + 1);

      this._entryMetaById.set(id, {
        id,
        tag: String(e.tag || ''),
        folderId,
        extraInfo: e.extraInfo || '',
        setting: parseEntrySetting(e),
        type: e.type || 'note',
        colorId: e.colorId !== undefined ? e.colorId : 0,
      });

      const title = parseEntryTitle(e);
      const preview = String(e.snippet || '').replace(/<[^>]+>/g, '').replace(/☺\s*[A-Za-z0-9._-]+/g, '[图片]').trim().slice(0, 140);
      const modifyDate = Number(e.modifyDate || e.createDate || 0);
      const createDate = Number(e.createDate || modifyDate || 0);
      notes.push({
        guid: `xmnote:${id}`,
        xiaomiNoteId: id,
        xiaomiTag: String(e.tag || ''),
        noteBookGuid,
        title,
        titleText: title,
        previewText: preview,
        createTime: createDate,
        updateTime: modifyDate,
        contentUpdateTime: modifyDate,
        type: 1,
        encryptType: 0,
        isHandwrite: false,
        isLocked: false,
        isPinned: false,
        readOnly: false,
        source: 'xiaomi-cloud',
      });
    }

    const notebooks = [];
    for (const [fid, f] of folderMap.entries()) {
      const name = String(f.subject || f.name || '未命名文件夹').trim() || '未命名文件夹';
      const g = `xmbook:${fid}`;
      notebooks.push({
        guid: g,
        xiaomiFolderId: fid,
        name,
        nameNew: name,
        count: bookCounts.get(g) || 0,
        createTime: Number(f.createDate || 0),
        updateTime: Number(f.modifyDate || f.createDate || 0),
        sort: 0,
        source: 'xiaomi-cloud',
      });
    }

    notes.sort((a, b) => Number(b.updateTime || 0) - Number(a.updateTime || 0));
    return { notebooks, notes };
  }

  async getNoteDetail(noteId) {
    const id = String(noteId || '').trim();
    if (!id) throw new Error('缺少小米云笔记 ID');
    const resp = await this._request(`/note/note/${encodeURIComponent(id)}/?ts=${Date.now()}`, { method: 'GET' });
    const entry = (resp && resp.data && resp.data.entry) || (resp && resp.data) || {};
    const setting = parseEntrySetting(entry);
    const folderId = entry.folderId !== undefined && entry.folderId !== null ? String(entry.folderId) : '0';
    this._entryMetaById.set(id, {
      id,
      tag: String(entry.tag || ''),
      folderId,
      extraInfo: entry.extraInfo || '',
      setting,
      type: entry.type || 'note',
      colorId: entry.colorId !== undefined ? entry.colorId : 0,
    });
    const title = parseEntryTitle(entry);
    const html = xiaomiXmlToVnoteHtml(entry.content || '', {
      resourceUrlPrefix: '/api/notes/xiaomi-resource?fileId=',
      settingData: Array.isArray(setting.data) ? setting.data : [],
    });
    return {
      guid: `xmnote:${id}`,
      xiaomiNoteId: id,
      xiaomiTag: String(entry.tag || ''),
      noteBookGuid: folderId && folderId !== '0' ? `xmbook:${folderId}` : '0',
      title,
      titleText: title,
      content: html,
      plainText: String(entry.snippet || entry.content || '').replace(/<[^>]+>/g, '').trim(),
      createTime: Number(entry.createDate || 0),
      updateTime: Number(entry.modifyDate || entry.createDate || 0),
      type: 1,
      encryptType: 0,
      isHandwrite: false,
      isLocked: false,
      readOnly: false,
      source: 'xiaomi-cloud',
    };
  }

  async fetchResource(fileId) {
    const cleanId = String(fileId || '').trim();
    if (!cleanId) throw new Error('缺少小米云笔记图片 fileId');
    if (this._resourceCache.has(cleanId)) {
      return this._resourceCache.get(cleanId);
    }
    const resp = await this._request(`/file/full?type=note_img&fileid=${encodeURIComponent(cleanId)}`, {
      method: 'GET',
      binary: true,
    });
    const out = {
      buffer: resp.buffer,
      contentType: resp.contentType || 'image/jpeg',
    };
    this._resourceCache.set(cleanId, out);
    while (this._resourceCache.size > 80) {
      const oldestKey = this._resourceCache.keys().next().value;
      this._resourceCache.delete(oldestKey);
    }
    return out;
  }

  async createFolder(name) {
    const ses = this._requireSession();
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('请输入文件夹名称');
    const resp = await this._request('/note/folder', {
      method: 'POST',
      formBody: {
        entry: JSON.stringify({ subject: cleanName }),
        serviceToken: ses.serviceToken,
      },
    });
    const entry = (resp && resp.data && resp.data.entry) || {};
    const fid = entry.id !== undefined ? String(entry.id) : '';
    return {
      source: 'xiaomi-cloud',
      guid: fid ? `xmbook:${fid}` : '',
      folder: entry,
    };
  }

  async saveNote({ noteId = '', title = '', html = '', folderId = '0' } = {}) {
    const ses = this._requireSession();
    const id = String(noteId || '').trim();
    const xmlContent = vnoteHtmlToXiaomiXml(html);
    const cleanTitle = String(title || '').trim();
    const targetFolderId = folderId && String(folderId) !== '0' ? String(folderId) : '0';

    if (id) {
      let meta = this._entryMetaById.get(id);
      if (!meta || !meta.tag) {
        await this.getNoteDetail(id);
        meta = this._entryMetaById.get(id) || { tag: '', folderId: targetFolderId, extraInfo: '', setting: {}, colorId: 0 };
      }
      let extraObj = {};
      if (typeof meta.extraInfo === 'string' && meta.extraInfo.trim()) {
        try { extraObj = JSON.parse(meta.extraInfo); } catch (_) { extraObj = {}; }
      }
      extraObj.title = cleanTitle;
      const payloadEntry = {
        id,
        tag: meta.tag,
        folderId: targetFolderId !== '0' ? targetFolderId : (meta.folderId || '0'),
        content: xmlContent,
        extraInfo: JSON.stringify(extraObj),
        colorId: meta.colorId !== undefined ? meta.colorId : 0,
      };
      if (meta.setting && Object.keys(meta.setting).length > 0) {
        payloadEntry.setting = meta.setting;
      }
      const resp = await this._request(`/note/note/${encodeURIComponent(id)}`, {
        method: 'POST',
        formBody: {
          entry: JSON.stringify(payloadEntry),
          serviceToken: ses.serviceToken,
        },
      });
      const updated = (resp && resp.data && resp.data.entry) || {};
      this._entryMetaById.set(id, {
        ...meta,
        tag: String(updated.tag || meta.tag || ''),
        folderId: String(updated.folderId || payloadEntry.folderId || '0'),
        extraInfo: payloadEntry.extraInfo,
      });
      return {
        guid: `xmnote:${id}`,
        xiaomiNoteId: id,
        source: 'xiaomi-cloud',
        entry: updated,
      };
    }

    const createEntry = {
      content: xmlContent,
      folderId: targetFolderId,
      extraInfo: JSON.stringify({ title: cleanTitle }),
      colorId: 0,
    };
    const resp = await this._request('/note/note', {
      method: 'POST',
      formBody: {
        entry: JSON.stringify(createEntry),
        serviceToken: ses.serviceToken,
      },
    });
    const created = (resp && resp.data && resp.data.entry) || {};
    const newId = created.id !== undefined ? String(created.id) : '';
    if (newId) {
      this._entryMetaById.set(newId, {
        id: newId,
        tag: String(created.tag || ''),
        folderId: String(created.folderId || targetFolderId),
        extraInfo: createEntry.extraInfo,
        setting: parseEntrySetting(created),
        colorId: 0,
      });
    }
    return {
      guid: newId ? `xmnote:${newId}` : '',
      xiaomiNoteId: newId,
      source: 'xiaomi-cloud',
      entry: created,
    };
  }

  async deleteNote(noteId, { purge = false } = {}) {
    const ses = this._requireSession();
    const id = String(noteId || '').trim();
    if (!id) throw new Error('缺少小米云笔记 ID');
    let meta = this._entryMetaById.get(id);
    if (!meta || !meta.tag) {
      await this.getNoteDetail(id);
      meta = this._entryMetaById.get(id) || { tag: '' };
    }
    const resp = await this._request(`/note/full/${encodeURIComponent(id)}/delete`, {
      method: 'POST',
      formBody: {
        tag: String(meta.tag || ''),
        purge: purge ? 'true' : 'false',
        serviceToken: ses.serviceToken,
      },
    });
    this._entryMetaById.delete(id);
    return { source: 'xiaomi-cloud', id, result: resp };
  }
}

module.exports = {
  XiaomiCloudNotesClient,
  xiaomiXmlToVnoteHtml,
  vnoteHtmlToXiaomiXml,
  DEFAULT_XIAOMI_CLOUD_ORIGIN,
};
