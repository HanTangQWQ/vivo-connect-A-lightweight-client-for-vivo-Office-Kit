'use strict';

const http = require('http');
const https = require('https');
const path = require('path');

const ALLOWED_HOST_SUFFIXES = ['.vivo.com.cn', '.vivo.com'];

/**
 * Check whether an upstream CDN URL points to an allowlisted vivo HTTPS domain.
 * Prevents SSRF if a malformed domain is ever returned.
 * @param {string} rawDomain
 * @returns {string} normalized origin (no trailing slash)
 */
function assertAllowedAlbumDomain(rawDomain, gatewayOrigin = 'https://psuite.vivo.com.cn') {
  const input = String(rawDomain || '').trim();
  if (!input) throw new Error('云相册资源缺少域名');
  let parsed;
  try {
    parsed = new URL(input);
  } catch (_) {
    throw new Error('云相册资源域名格式无效');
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
    throw new Error('云相册资源仅允许使用 HTTPS 协议');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('不支持的云相册资源协议');
  }
  const allowed =
    (isLoopback && gwLoopback) ||
    ALLOWED_HOST_SUFFIXES.some((sfx) => host === sfx.slice(1) || host.endsWith(sfx));
  if (!allowed) {
    throw new Error(`云相册资源域名不在白名单内: ${host}`);
  }
  return `${parsed.protocol}//${parsed.host}`;
}

function isVideoMediaRecord(raw, fileName) {
  if (!raw) return false;
  const mt = raw.mediaType;
  if (mt === 3 || mt === 2 || mt === 'video' || mt === 'VIDEO') return true;
  if (typeof raw.mimeType === 'string' && /^video\//i.test(raw.mimeType)) return true;
  return /\.(mp4|mkv|mov|avi|webm|3gp|flv|m4v)$/i.test(String(fileName || ''));
}

/**
 * vivo Cloud Album Manager (`https://psuite.vivo.com.cn/valbum/api/suite/web/*`).
 * Uses `openId` + `token` headers directly (no Cookie header containing `cloudChecksum=null`).
 */
class VivoAlbumManager {
  constructor({ gatewayOrigin = 'https://psuite.vivo.com.cn', accountManager = null, requestFn = null } = {}) {
    this.gatewayOrigin = String(gatewayOrigin || 'https://psuite.vivo.com.cn').replace(/\/+$/, '');
    this.accountManager = accountManager;
    this._requestFn = requestFn;
    this._stsToken = '';
    this._stsOpenId = '';
    this._stsExpiresAt = 0;
    this._itemMap = new Map(); // metaId -> { metaId, domain, fileName, mediaType, version, size }
  }

  clearAccountState() {
    this._stsToken = '';
    this._stsOpenId = '';
    this._stsExpiresAt = 0;
    this._itemMap.clear();
  }

  _getAuth() {
    const auth = this.accountManager && typeof this.accountManager.getRawAccount === 'function'
      ? this.accountManager.getRawAccount()
      : null;
    if (!auth || !auth.openId || !auth.token) return null;
    return auth;
  }

  async _valbumPost(apiPath, bodyObj = {}) {
    const auth = this._getAuth();
    if (!auth) {
      throw new Error('请先登录 vivo 账号后查看云相册');
    }
    const cleanPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
    const fullUrl = `${this.gatewayOrigin}/valbum${cleanPath}`;
    const bodyStr = JSON.stringify(bodyObj || {});
    const headers = {
      Accept: 'application/json, text/plain, */*',
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(bodyStr),
      openId: String(auth.openId),
      token: String(auth.token),
    };

    if (typeof this._requestFn === 'function') {
      const resp = await this._requestFn({
        url: fullUrl,
        method: 'POST',
        headers,
        body: bodyObj,
        rawBody: bodyStr,
      });
      return this._unwrapResponse(resp, cleanPath);
    }

    const resp = await new Promise((resolve, reject) => {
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
            let json = null;
            try {
              json = JSON.parse(text);
            } catch (_) {
              // handled in _unwrapResponse
            }
            resolve({ statusCode: res.statusCode, headers: res.headers, json, text });
          });
        }
      );
      req.on('timeout', () => {
        req.destroy(new Error(`云相册请求超时: ${cleanPath}`));
      });
      req.on('error', reject);
      req.write(bodyStr);
      req.end();
    });

    return this._unwrapResponse(resp, cleanPath);
  }

  _unwrapResponse(resp, apiPath) {
    const statusCode = Number(resp && (resp.statusCode ?? resp.status)) || 200;
    if (statusCode === 401) {
      throw new Error('vivo 账号登录态已过期 (401)，请重新登录');
    }
    const parsed = resp && resp.json !== undefined
      ? resp.json
      : (resp && typeof resp === 'object' && !('statusCode' in resp) && !('text' in resp) ? resp : null);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error(`云相册接口返回异常 (${apiPath}, HTTP ${statusCode})`);
    }
    if (statusCode >= 400) {
      throw new Error(String(parsed.msg || parsed.message || `云相册请求失败 (HTTP ${statusCode})`));
    }
    const code = parsed.code !== undefined ? parsed.code : parsed.status;
    if (code !== undefined && code !== null) {
      const codeNum = Number(code);
      if (codeNum !== 0 && codeNum !== 200) {
        if (codeNum === 401 || codeNum === 20005) {
          throw new Error('vivo 账号登录态已过期，请重新登录');
        }
        throw new Error(String(parsed.msg || parsed.message || `云相册接口错误 (${code})`));
      }
    }
    return parsed.data !== undefined ? parsed.data : parsed;
  }

  async getStsToken({ forceRefresh = false } = {}) {
    const now = Date.now();
    const auth = this._getAuth();
    const curOpenId = String((auth && auth.openId) || '');
    if (!forceRefresh && this._stsToken && this._stsOpenId === curOpenId && this._stsExpiresAt - now > 60 * 1000) {
      return {
        stsToken: this._stsToken,
        stsRemaining: Math.max(0, this._stsExpiresAt - now),
      };
    }
    const data = await this._valbumPost('/api/suite/web/meta/getStsToken.do', {});
    const token = String((data && data.stsToken) || '').trim();
    const remaining = Math.max(60 * 1000, Number(data && data.stsRemaining) || 1800 * 1000);
    if (!token) {
      throw new Error('获取云相册 STS 凭证失败');
    }
    this._stsToken = token;
    this._stsOpenId = curOpenId;
    this._stsExpiresAt = Date.now() + remaining;
    return { stsToken: token, stsRemaining: remaining };
  }

  async getStorageDetail() {
    const data = await this._valbumPost('/api/suite/web/storage/storageDetailNew.do', {});
    const details = Array.isArray(data && data.usedDetails) ? data.usedDetails : [];
    const albumEntry = details.find((x) => x && String(x.key) === '01');
    return {
      albumUsedSize: Math.max(0, Number(albumEntry && albumEntry.usedSize) || 0),
      totalUsedSize: Math.max(0, Number(data && data.usedSize) || 0),
      totalSize: Math.max(0, Number(data && data.totalSize) || 0),
      available: Math.max(0, Number(data && data.available) || 0),
      isInit: Boolean(data && data.isInit),
    };
  }

  async listFolders() {
    const data = await this._valbumPost('/api/suite/web/folder/folderList.do', {
      navigation: true,
      limit: 500,
      multiClient: true,
    });
    const rawList = Array.isArray(data && data.folderList)
      ? data.folderList
      : (Array.isArray(data) ? data : []);
    return rawList
      .filter((f) => f && typeof f === 'object')
      .map((f) => {
        const clientPath = String(f.clientPath || '').trim();
        const fallbackName = clientPath ? path.posix.basename(clientPath.replace(/\/+$/, '')) : '';
        return {
          folderId: f.folderId !== undefined && f.folderId !== null ? String(f.folderId) : '',
          name: String(f.folderName || f.clientBucketDisplayName || fallbackName || '云相册').trim() || '云相册',
          clientPath,
          count: Math.max(0, Number(f.count || f.fileCount || f.picCount) || 0),
          orderLevel: Number(f.orderLevel) || 0,
          clientBucketId: f.clientBucketId !== undefined && f.clientBucketId !== null ? String(f.clientBucketId) : '',
        };
      });
  }

  async listMedia({ maxPages = 30, pageSize = 200, mediaType = '' } = {}) {
    if (!this._getAuth()) {
      return {
        loggedIn: false,
        items: [],
        folders: [],
        storage: null,
        totalCount: 0,
        hasMore: false,
      };
    }

    const [folders, storage] = await Promise.all([
      this.listFolders().catch(() => []),
      this.getStorageDetail().catch(() => null),
    ]);

    const folderNameById = new Map();
    for (const f of folders) {
      if (f.folderId) folderNameById.set(f.folderId, f.name);
    }

    const safePageSize = Math.max(20, Math.min(500, Number(pageSize) || 200));
    const safeMaxPages = Math.max(1, Math.min(60, Number(maxPages) || 30));
    const items = [];
    const seenIds = new Set();
    const seenCursors = new Set();
    let preCreateTime = '';
    let preMetaId = '';
    let hasMore = false;
    let totalCount = 0;

    for (let pageNum = 1; pageNum <= safeMaxPages; pageNum += 1) {
      const payload = { pageNum, pageSize: safePageSize, navType: 1 };
      if (mediaType !== '' && mediaType !== undefined && mediaType !== null) {
        payload.mediaType = mediaType;
      }
      if (preCreateTime) payload.preCreateTime = preCreateTime;
      if (preMetaId) payload.preMetaId = preMetaId;

      const data = await this._valbumPost('/api/suite/web/meta/list.do', payload);
      const batch = Array.isArray(data && data.fileList) ? data.fileList : [];
      if (pageNum === 1 && data && data.count !== undefined) {
        totalCount = Math.max(0, Number(data.count) || 0);
      }

      let added = 0;
      for (const raw of batch) {
        if (!raw || typeof raw !== 'object') continue;
        const metaId = String(raw.metaId || raw.id || '').trim();
        if (!metaId || seenIds.has(metaId)) continue;
        seenIds.add(metaId);
        const fileName = String(raw.fileName || raw.name || metaId).trim();
        const isVideo = isVideoMediaRecord(raw, fileName);
        const fId = raw.folderId !== undefined && raw.folderId !== null ? String(raw.folderId) : '';
        const clientPath = String(raw.clientPath || '').trim();
        const pathBucket = clientPath ? path.posix.basename(clientPath.replace(/\/+$/, '')) : '';
        const bucketName = folderNameById.get(fId) || String(raw.clientBucketDisplayName || '').trim() || pathBucket || '云相册';
        const domain = String(raw.domain || raw.repeatDomain || '').replace(/\/+$/, '');
        const size = Math.max(0, Number(raw.size || raw.fileSize) || 0);
        const dateVal = Number(raw.shotTime || raw.createTime || raw.modifyTime) || 0;
        const record = {
          metaId,
          id: metaId,
          savePath: `cloud://${metaId}`,
          source: 'cloud',
          fileName,
          fileSize: size,
          date: dateVal > 0 && dateVal < 1e12 ? dateVal * 1000 : dateVal,
          width: Math.max(0, Number(raw.width) || 0),
          height: Math.max(0, Number(raw.height) || 0),
          duration: isVideo ? Math.max(0, Number(raw.duration) || 0) : 0,
          mediaType: isVideo ? 'video' : 'image',
          bucketName,
          folderId: fId,
          clientPath,
          version: raw.version,
          domain,
        };
        this._itemMap.set(metaId, {
          metaId,
          domain,
          fileName,
          mediaType: record.mediaType,
          version: raw.version,
          size,
        });
        items.push(record);
        added += 1;
      }

      hasMore = Boolean(data && data.hasMore);
      if (!hasMore || batch.length === 0 || added === 0) break;

      const nextMetaId = String((data && data.preMetaId) || (batch[batch.length - 1] && (batch[batch.length - 1].metaId || batch[batch.length - 1].id)) || '').trim();
      const nextCreateTime = (data && data.preCreateTime !== undefined && data.preCreateTime !== null)
        ? data.preCreateTime
        : (batch[batch.length - 1] && batch[batch.length - 1].createTime) || '';
      const cursorKey = `${nextMetaId}|${nextCreateTime}`;
      if (!nextMetaId || seenCursors.has(cursorKey)) break;
      seenCursors.add(cursorKey);
      preMetaId = nextMetaId;
      preCreateTime = nextCreateTime;
    }

    return {
      loggedIn: true,
      items,
      folders,
      storage,
      totalCount: Math.max(totalCount, items.length),
      hasMore,
    };
  }

  getItemMeta(metaId) {
    return this._itemMap.get(String(metaId || '').trim()) || null;
  }

  async _fetchUrlStream(targetUrl, { rangeHeader = '' } = {}) {
    if (typeof this._requestFn === 'function') {
      return this._requestFn({
        url: targetUrl,
        method: 'GET',
        headers: rangeHeader ? { Range: rangeHeader } : {},
        stream: true,
      });
    }
    return new Promise((resolve, reject) => {
      const parsed = new URL(targetUrl);
      const lib = parsed.protocol === 'http:' ? http : https;
      const reqHeaders = {};
      if (rangeHeader) reqHeaders.Range = rangeHeader;
      const req = lib.request(
        {
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'http:' ? 80 : 443),
          path: parsed.pathname + parsed.search,
          method: 'GET',
          headers: reqHeaders,
          timeout: 30000,
        },
        (res) => resolve(res)
      );
      req.on('timeout', () => req.destroy(new Error('云相册资源读取超时')));
      req.on('error', reject);
      req.end();
    });
  }

  async fetchMediaStream(metaId, { thumb = false, width = 480, rangeHeader = '' } = {}) {
    const id = String(metaId || '').trim();
    const meta = this._itemMap.get(id);
    if (!meta) {
      const err = new Error('未找到对应的云相册文件，请先刷新云相册');
      err.statusCode = 404;
      throw err;
    }
    const safeOrigin = assertAllowedAlbumDomain(meta.domain, this.gatewayOrigin);
    const w = Math.max(64, Math.min(1600, Math.round(Number(width) || 480)));
    const buildUrl = (tok) => (
      thumb
        ? `${safeOrigin}/api/file/thumb/${encodeURIComponent(id)}/w${w}h${w}?stsToken=${encodeURIComponent(tok)}`
        : `${safeOrigin}/api/file/source/${encodeURIComponent(id)}?stsToken=${encodeURIComponent(tok)}`
    );

    let { stsToken } = await this.getStsToken();
    let upstream = await this._fetchUrlStream(buildUrl(stsToken), { rangeHeader });
    const status = Number(upstream && upstream.statusCode) || 200;
    if (status === 401 || status === 403) {
      if (upstream && typeof upstream.resume === 'function') upstream.resume();
      ({ stsToken } = await this.getStsToken({ forceRefresh: true }));
      upstream = await this._fetchUrlStream(buildUrl(stsToken), { rangeHeader });
    }
    return { upstream, meta };
  }

  async removeMetas(metaInputs, { forever = false } = {}) {
    const rawList = Array.isArray(metaInputs) ? metaInputs : [];
    const payloadList = [];
    for (const entry of rawList) {
      if (typeof entry === 'string') {
        const id = entry.trim();
        if (!id) continue;
        const cached = this._itemMap.get(id);
        payloadList.push({ metaId: id, version: cached && cached.version !== undefined ? cached.version : 0 });
      } else if (entry && typeof entry === 'object') {
        const id = String(entry.metaId || entry.id || '').trim();
        if (!id) continue;
        const cached = this._itemMap.get(id);
        payloadList.push({
          metaId: id,
          version: entry.version !== undefined ? entry.version : (cached && cached.version !== undefined ? cached.version : 0),
        });
      }
    }
    if (!payloadList.length) {
      throw new Error('请选择要删除的云相册文件');
    }
    const data = await this._valbumPost('/api/suite/web/meta/removeMetas.do', {
      metaIds: payloadList,
      forever: forever ? 1 : 0,
    });
    for (const item of payloadList) {
      this._itemMap.delete(item.metaId);
    }
    return { deletedCount: payloadList.length, data };
  }
}

module.exports = { VivoAlbumManager, assertAllowedAlbumDomain };
