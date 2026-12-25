'use strict';

const http = require('http');
const https = require('https');
const path = require('path');

function classifyRecordCategory(filePath = '', explicitCategory = null) {
  if (explicitCategory !== null && explicitCategory !== undefined) {
    const n = Number(explicitCategory);
    if (n === 2) return 'record';
    if (n === 3) return 'call';
    if (n === 4) return 'app';
  }
  const p = String(filePath || '');
  if (p.includes('/Recordings/Record/Call') || p.includes('/Recordings/Record/SmartAnswer')) return 'call';
  if (p.includes('/Recordings/Record/App')) return 'app';
  return 'record';
}

function _formatSegmentTime(rawTime) {
  if (rawTime === undefined || rawTime === null || rawTime === '') return '';
  const n = Number(rawTime);
  if (Number.isFinite(n) && n >= 0) {
    const totalSec = n >= 1000 ? Math.floor(n / 1000) : Math.floor(n);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return String(rawTime).trim();
}

function _extractCloudText(entry) {
  if (!entry) return '';
  if (typeof entry === 'string') return entry.trim();
  if (typeof entry === 'object') {
    const raw = entry.content ?? entry.text ?? entry.summary ?? entry.result ?? entry.title ?? entry.value ?? '';
    return typeof raw === 'string' ? raw.trim() : '';
  }
  return String(entry).trim();
}

function formatCloudTranscriptData(recognizes = [], organizes = []) {
  const orgList = Array.isArray(organizes) ? organizes : (organizes ? [organizes] : []);
  const recList = Array.isArray(recognizes) ? recognizes : (recognizes ? [recognizes] : []);

  const summaryParts = [];
  for (const item of orgList) {
    const txt = _extractCloudText(item);
    if (txt) summaryParts.push(txt);
  }
  const summaryText = summaryParts.join('\n').trim();

  const segments = [];
  const transcriptParts = [];
  for (const item of recList) {
    const txt = _extractCloudText(item);
    if (!txt) continue;
    let speaker = '';
    let time = '';
    if (item && typeof item === 'object') {
      speaker = String(item.speaker || item.speakerName || item.roleName || item.role || '').trim();
      time = _formatSegmentTime(item.startTime ?? item.beginTime ?? item.time ?? item.offsetMs ?? '');
    }
    if (speaker || time) {
      segments.push({ speaker, time, text: txt });
      const prefix = [time, speaker].filter(Boolean).join(' ');
      transcriptParts.push(`[${prefix}] ${txt}`);
    } else {
      segments.push({ speaker: '', time: '', text: txt });
      transcriptParts.push(txt);
    }
  }
  const transcriptText = transcriptParts.join('\n').trim();

  return {
    summaryText,
    transcriptText,
    segments,
    hasSummary: Boolean(summaryText),
    hasTranscript: Boolean(transcriptText),
  };
}

/**
 * Dual-source vivo Recorder Sync Manager:
 * 1) Cloud Sync (`https://psuite.vivo.com.cn/recorder-api/suite/web/record/*` from module 338)
 *    with transcripts/AI summaries when logged in;
 * 2) Direct connected-device local scan (`/storage/emulated/0/Recordings/Record{,/Call,/App}`)
 *    via 10380 `/pc_file_manager/channel` + inline audio playback.
 */
class VivoRecorderManager {
  constructor({
    gatewayOrigin = 'https://psuite.vivo.com.cn',
    accountManager = null,
    fileManager = null,
    requestFn = null,
  } = {}) {
    this.gatewayOrigin = gatewayOrigin.replace(/\/+$/, '');
    this.accountManager = accountManager;
    this.fileManager = fileManager;
    this._requestFn = requestFn;
    this.cloudMaxVersion = 0;
    this.cloudRecords = [];
    this.deviceRecords = [];
    this.lastSyncAt = null;
  }

  async _resolveAuthWithUid() {
    const auth = this.accountManager && this.accountManager.getRawAccount();
    if (!auth || !auth.openId || !auth.token) {
      return null;
    }
    if (!auth.userId && typeof this.accountManager.fetchUserProfile === 'function') {
      const profile = await this.accountManager.fetchUserProfile(auth).catch(() => ({}));
      if (profile && profile.userId) {
        auth.userId = profile.userId;
      }
    }
    return auth;
  }

  async _cloudPost(apiPath, extraBody = {}) {
    const auth = await this._resolveAuthWithUid();
    if (!auth) {
      throw new Error('请先登录 vivo 账号后同步云端录音');
    }
    const uid = auth.userId || auth.openId;
    const bodyObj = {
      accountregion: auth.regionCode || 'CN',
      countrycode: auth.regionCode || 'CN',
      syncUri: 'SDK_RECORD',
      openid: auth.openId,
      token: auth.token,
      uid,
      ...extraBody,
    };
    const bodyStr = JSON.stringify(bodyObj);
    const cookie = this.accountManager ? this.accountManager.buildCookieHeader(auth) : '';
    const fullUrl = `${this.gatewayOrigin}${apiPath.startsWith('/') ? apiPath : `/${apiPath}`}`;
    const headers = {
      Accept: 'application/json, text/plain, */*',
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(bodyStr),
      openId: auth.openId,
      token: auth.token,
      source: '2',
      version: '7.0.0.10',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(auth.csrfToken ? { vivo_yun_csrftoken: auth.csrfToken } : {}),
    };

    if (typeof this._requestFn === 'function') {
      return this._requestFn({ url: fullUrl, method: 'POST', headers, body: bodyObj, rawBody: bodyStr });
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
              const parsed = JSON.parse(text);
              if (parsed && parsed.code !== undefined && parsed.code !== 0 && parsed.code !== 200 && parsed.code !== '0000') {
                reject(new Error(`录音云接口返回异常 (${parsed.code}): ${parsed.msg || parsed.message || '请求失败'}`));
                return;
              }
              resolve(parsed);
            } catch (_) {
              reject(new Error(`录音云接口返回非 JSON (${res.statusCode}): ${text.slice(0, 120)}`));
            }
          });
        }
      );
      req.on('timeout', () => req.destroy(new Error('录音云接口请求超时')));
      req.on('error', reject);
      req.write(bodyStr);
      req.end();
    });
  }

  _normalizeCloudItem(item) {
    if (!item || typeof item !== 'object') return null;
    let mod = {};
    if (typeof item.moduleData === 'string') {
      try {
        mod = JSON.parse(item.moduleData);
      } catch (_) {
        mod = {};
      }
    } else if (item.moduleData && typeof item.moduleData === 'object') {
      mod = item.moduleData;
    }
    const audioBean = mod && mod.mAudioBean && typeof mod.mAudioBean === 'object' ? mod.mAudioBean : {};
    const recBean = mod && mod.mRecognizeItemInfoBean && typeof mod.mRecognizeItemInfoBean === 'object' ? mod.mRecognizeItemInfoBean : {};
    const arrBean = mod && mod.mTextArrangementItemInfoBean && typeof mod.mTextArrangementItemInfoBean === 'object' ? mod.mTextArrangementItemInfoBean : {};
    const merged = { ...mod, ...audioBean, ...item };
    if (Number(merged.status) === 3 || Number(merged.deleted) === 1) return null;
    const recPath = merged.mPath || merged.mMediaFileOriginalPath || '';
    const title = merged.title || merged.mTitle || merged.mOriginTitle || merged.mDisplayName || path.basename(recPath) || '录音文件';
    const rawTs = Number(merged.mDateModified || merged.mCreateTime || merged.createTime || merged.lastUpdate || 0);
    const modifiedAt = rawTs > 0 && rawTs < 1e12 ? rawTs * 1000 : rawTs;
    const recognizes = Array.isArray(merged.recognizes)
      ? merged.recognizes
      : Array.isArray(mod && mod.mRecognizeItemInfoBean)
        ? mod.mRecognizeItemInfoBean
        : Array.isArray(recBean.recognizeResultList)
          ? recBean.recognizeResultList
          : typeof recBean.recognizeText === 'string' && recBean.recognizeText
            ? [recBean.recognizeText]
            : [];
    const organizes = Array.isArray(merged.organizes)
      ? merged.organizes
      : Array.isArray(mod && mod.mTextArrangementItemInfoBean)
        ? mod.mTextArrangementItemInfoBean
        : typeof arrBean.summaryText === 'string' && arrBean.summaryText
          ? [arrBean.summaryText]
          : [];
    const formatted = formatCloudTranscriptData(recognizes, organizes);
    return {
      id: `cloud_${merged.localId || merged.guid || title}`,
      source: 'cloud',
      guid: merged.guid || '',
      localId: merged.localId || '',
      title,
      fileName: merged.mDisplayName || path.basename(recPath) || title,
      filePath: recPath,
      size: Number(merged.mSize || merged.fileSize || 0),
      durationMs: Number(merged.mDuration || merged.duration || 0),
      modifiedAt,
      category: classifyRecordCategory(recPath, merged.category),
      inRecycle: Number(merged.inRecycle) === 1,
      recognizes,
      organizes,
      summaryText: formatted.summaryText,
      transcriptText: formatted.transcriptText,
      segments: formatted.segments,
      hasSummary: formatted.hasSummary,
      hasTranscript: formatted.hasTranscript,
      cloudVersion: merged.cloudVersion || 0,
    };
  }

  async syncCloud() {
    const mapResp = await this._cloudPost('/recorder-api/suite/web/record/pullmapping', {
      cloudMaxVersion: 0,
    });
    const d = (mapResp && mapResp.data) || mapResp || {};
    if (d.cloudMaxVersion !== undefined) {
      this.cloudMaxVersion = d.cloudMaxVersion;
    }
    const dl = d.dataList || {};
    let items = [...(dl.addList || []), ...(dl.updateList || [])];

    const missingData = items.some((x) => !x.moduleData && x.title === undefined && x.mDisplayName === undefined);
    if (missingData) {
      const fullItems = [];
      for (let i = 0; i < items.length; i += 30) {
        const ids = items.slice(i, i + 30).map((x) => x.guid).filter(Boolean);
        if (!ids.length) continue;
        const dataResp = await this._cloudPost('/recorder-api/suite/web/record/pulldata', {
          cloudMaxVersion: String(this.cloudMaxVersion || 0),
          ids,
        });
        const dd = (dataResp && dataResp.data) || dataResp || {};
        const ddl = dd.dataList || {};
        fullItems.push(...(ddl.addList || []), ...(ddl.updateList || []));
      }
      if (fullItems.length) items = fullItems;
    }

    this.cloudRecords = items
      .map((item) => this._normalizeCloudItem(item))
      .filter(Boolean)
      .filter((r) => !r.inRecycle)
      .sort((a, b) => (b.modifiedAt || 0) - (a.modifiedAt || 0));
    return this.cloudRecords;
  }

  async scanDevice(connector, slot, deviceName = '') {
    if (!connector || connector.status !== 'connected' || !this.fileManager) {
      return [];
    }
    const innerRoot =
      (connector.deviceInfo && connector.deviceInfo.innerRoot
        ? String(connector.deviceInfo.innerRoot).trim().replace(/\/+$/, '')
        : '') || '/storage/emulated/0';

    const dirs = [
      { dir: `${innerRoot}/Recordings/Record`, category: 'record' },
      { dir: `${innerRoot}/Recordings/Record/Call`, category: 'call' },
      { dir: `${innerRoot}/Recordings/Record/App`, category: 'app' },
    ];
    const results = [];
    const seenPaths = new Set();

    for (const entry of dirs) {
      try {
        const res = await this.fileManager.listFiles(connector, {
          path: entry.dir,
          type: 'REQUEST_POSTS_FILELIST',
          pageIndex: 0,
          pageNumber: 200,
          sortCondition: 5,
        });
        for (const item of res.items || []) {
          const isDir = Boolean(item.isDirectory || item.isDir || item.fileType === 1 || item.type === 'dir');
          if (isDir) continue;
          const fileName = item.fileName || item.name || (item.savePath ? path.basename(item.savePath) : '');
          const savePath = item.savePath || item.path || `${entry.dir}/${fileName}`;
          if (!fileName || fileName.startsWith('.') || seenPaths.has(savePath)) continue;
          seenPaths.add(savePath);
          results.push({
            id: `dev_${slot}_${savePath}`,
            source: 'device',
            slot,
            deviceName: deviceName || (connector.deviceInfo && connector.deviceInfo.mobileDeviceName) || slot,
            title: fileName.replace(/\.[^.]+$/, ''),
            fileName,
            filePath: savePath,
            size: Number(item.fileSize || item.size || 0),
            durationMs: Number(item.duration || 0),
            modifiedAt: Number(item.date || item.modifyTime || item.modifiedTime || 0),
            category: classifyRecordCategory(savePath),
            streamUrl: `/api/fm/download?slot=${encodeURIComponent(slot)}&path=${encodeURIComponent(savePath)}&inline=1`,
            downloadUrl: `/api/fm/download?slot=${encodeURIComponent(slot)}&path=${encodeURIComponent(savePath)}`,
          });
        }
      } catch (_) {
        // Optional subfolder may not exist on this device
      }
    }
    return results.sort((a, b) => (b.modifiedAt || 0) - (a.modifiedAt || 0));
  }

  async syncAll({ registry = null } = {}) {
    let cloudError = '';
    const auth = await this._resolveAuthWithUid();
    if (auth) {
      try {
        await this.syncCloud();
      } catch (err) {
        cloudError = err.message;
      }
    } else {
      this.cloudRecords = [];
    }

    const devList = [];
    if (registry) {
      for (const [slot, conn] of registry.entries()) {
        if (!conn || conn.status !== 'connected') continue;
        const devName = (conn.deviceInfo && conn.deviceInfo.mobileDeviceName) || slot;
        const items = await this.scanDevice(conn, slot, devName);
        devList.push(...items);
      }
    }
    this.deviceRecords = devList;
    this.lastSyncAt = new Date().toISOString();

    return {
      cloudRecords: this.cloudRecords,
      deviceRecords: this.deviceRecords,
      cloudError,
      lastSyncAt: this.lastSyncAt,
    };
  }

  async deleteCloudRecord(localId, guid) {
    if (!localId) throw new Error('缺少录音 localId');
    const resp = await this._cloudPost('/recorder-api/suite/web/record/totrash', {
      opList: [{ localId, guid: guid || undefined }],
      opAll: false,
    });
    this.cloudRecords = this.cloudRecords.filter((r) => r.localId !== localId);
    return resp;
  }

  getList({ category = 'all', source = 'all', slot = '' } = {}) {
    const devFiltered = this.deviceRecords.filter((r) => (!slot || r.slot === slot));
    const list = [];
    if (source === 'all' || source === 'device') {
      list.push(...devFiltered);
    }
    if (source === 'all' || source === 'cloud') {
      list.push(...this.cloudRecords);
    }
    const filtered =
      category && category !== 'all' ? list.filter((r) => r.category === category) : list;
    return filtered.sort((a, b) => (b.modifiedAt || 0) - (a.modifiedAt || 0));
  }
}

module.exports = { VivoRecorderManager, classifyRecordCategory, formatCloudTranscriptData };
