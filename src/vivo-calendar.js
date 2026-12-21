'use strict';

const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { NoteMaodunCipher } = require('./vivo-notes');
const { parseContentQueryOutput, AdbManager } = require('./adb-manager');

function md5Hex(str) {
  return crypto.createHash('md5').update(String(str || ''), 'utf8').digest('hex');
}

function buildCalendarContentHash(ev) {
  const title = ev.title || null;
  const description = ev.description || null;
  const allDay = ev.allDay ? 1 : 0;
  let dtStart = ev.dtStart ? Math.floor(Number(ev.dtStart) / 1000) * 1000 : 0;
  let dtEnd = ev.dtEnd || 0;
  let rule = ev.rule || null;
  let duration = ev.duration || null;
  const alertType = ev.reminderAlertType !== undefined ? ev.reminderAlertType : 2;
  const hasAlarm = ev.hasAlarm ? 1 : 0;
  const location = ev.location || null;
  const lunar = ev.lunarEvent ? 2 : 0;
  if (rule) {
    dtEnd = null;
    if (allDay && !duration) duration = 'P1D';
  } else {
    rule = null;
    duration = null;
  }
  let remStr = '';
  if (hasAlarm && Array.isArray(ev.reminderList)) {
    const sorted = [...ev.reminderList].sort((a, b) => (a.minutes || 0) - (b.minutes || 0));
    remStr = sorted.map((r) => `${r.minutes}${r.method}`).join('');
  }
  return md5Hex(`${title}${description}${dtStart}${allDay}${dtEnd}${rule}${duration}${alertType}${hasAlarm ? 1 : 0}${location}${lunar ? 2 : 0}${remStr}`);
}

function buildDurationString(dtStart, dtEnd, allDay) {
  if (!dtStart || !dtEnd) return allDay ? 'P1D' : 'P3600S';
  let sec = Math.floor((Number(dtEnd) - Number(dtStart)) / 1000);
  const days = sec / 86400;
  if (allDay && days % 1 === 0) {
    return `P${days < 1 ? 1 : days}D`;
  }
  if (sec <= 0) sec = 3600;
  return `P${sec}S`;
}

function pickIdString(val, fallback = '0') {
  if (val === undefined || val === null || val === '') return fallback;
  return String(val);
}

const COLOR_PALETTE_16 = [
  '#3F92FF', // 1
  '#7979D9', // 2
  '#33C2CC', // 3
  '#5BCC77', // 4
  '#F6CF40', // 5
  '#B0673C', // 6
  '#FF9D58', // 7
  '#F1657C', // 8
  '#F8B2BE', // 9
  '#FFCEAB', // 10
  '#FAE28C', // 11
  '#ADE5BB', // 12
  '#99E1E5', // 13
  '#9FC9FF', // 14
  '#BCBCEC', // 15
  '#D9AE8F', // 16
];

const CALENDAR_LABEL_MAP = {
  'local account': '个人',
  'local calendar': '个人',
  'vivo default': '工作',
  'vivo work': '工作',
  birthday: '生日',
  'vivo anniversary': '纪念日',
  'vivo days matter': '倒数日',
  assistant: 'Jovi 助手',
  bbknotes: '笔记',
  calendar_displayname_xiaomi: '小米日历',
  calendar_displayname_local: '本地日历',
  calendar_displayname_holiday: '节假日',
  local: '本地日历',
};

function parseIsoDurationMs(durStr) {
  const s = String(durStr || '').trim().toUpperCase();
  if (!s) return 0;
  const m = s.match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return 0;
  const weeks = Number(m[1] || 0);
  const days = Number(m[2] || 0);
  const hours = Number(m[3] || 0);
  const mins = Number(m[4] || 0);
  const secs = Number(m[5] || 0);
  const totalSec = weeks * 604800 + days * 86400 + hours * 3600 + mins * 60 + secs;
  return totalSec > 0 ? totalSec * 1000 : 0;
}

function androidColorIntToHex(colorInt) {
  if (typeof colorInt === 'string') {
    const t = colorInt.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(t)) return t.toLowerCase();
    if (/^#[0-9a-fA-F]{3}$/.test(t)) {
      return `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}`.toLowerCase();
    }
    if (!t) return '#4f8cff';
  }
  const num = Number(colorInt);
  if (!Number.isFinite(num)) return '#4f8cff';
  return `#${((num | 0) >>> 0).toString(16).padStart(8, '0').slice(2)}`;
}

const CALENDAR_ORDER = [
  'local account',
  'local calendar',
  'vivo default',
  'vivo work',
  'birthday',
  'vivo anniversary',
  'vivo days matter',
  'bbknotes',
  'assistant',
];

function resolveCalendarColorHex(colorVal, colorIndex) {
  const idx = Number(colorIndex);
  if (Number.isInteger(idx) && idx >= 1 && idx <= COLOR_PALETTE_16.length) {
    return COLOR_PALETTE_16[idx - 1];
  }
  if (typeof colorVal === 'string') {
    const trimmed = colorVal.trim();
    if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
      return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`.toLowerCase();
    }
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
      return trimmed.toLowerCase();
    }
  }
  const num = Number(colorVal);
  if (Number.isFinite(num) && String(colorVal !== undefined && colorVal !== null ? colorVal : '').trim() !== '') {
    return `#${((num | 0) >>> 0).toString(16).padStart(8, '0').slice(2)}`;
  }
  return '#4f8cff';
}

function formatCalendarDisplayName(accountName, displayName) {
  const accKey = String(accountName || '').trim().toLowerCase();
  if (accKey && CALENDAR_LABEL_MAP[accKey]) return CALENDAR_LABEL_MAP[accKey];
  const dispKey = String(displayName || '').trim().toLowerCase();
  if (dispKey && CALENDAR_LABEL_MAP[dispKey]) return CALENDAR_LABEL_MAP[dispKey];
  return String(displayName || accountName || '日历').trim() || '日历';
}

function calendarSortRank(cal) {
  const accKey = String(cal.accountName || '').trim().toLowerCase();
  const dispKey = String(cal.displayName || '').trim().toLowerCase();
  const idxAcc = CALENDAR_ORDER.indexOf(accKey);
  if (idxAcc >= 0) return idxAcc;
  const idxDisp = CALENDAR_ORDER.indexOf(dispKey);
  if (idxDisp >= 0) return idxDisp;
  return CALENDAR_ORDER.length;
}

function formatIcsDate(ms, allDay = false) {
  const d = new Date(Number(ms) || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  if (allDay) {
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
  }
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function escapeIcsText(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

/**
 * vivo Calendar Cloud Sync Manager matching `calendar-api/suite/web/calendar/*` (module 1075 / 3818 / 3836).
 */
class VivoCalendarManager {
  constructor({ gatewayOrigin = 'https://psuite.vivo.com.cn', accountManager = null, requestFn = null } = {}) {
    this.gatewayOrigin = gatewayOrigin.replace(/\/+$/, '');
    this.accountManager = accountManager;
    this._requestFn = requestFn;
    this._cipher = new NoteMaodunCipher();
    this.cloudMaxVersion = '0';
    this.rawItems = [];
    this.calendars = [];
    this.events = [];
    this.activeSources = [];
    this.lastSyncAt = null;
  }

  _hasVivoAuth() {
    const auth = this.accountManager && this.accountManager.getRawAccount();
    return Boolean(auth && auth.openId && auth.token);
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

  async _adbShell(adbManager, serial, cmd, timeoutMs = 15000) {
    const res = await adbManager.runAdb(['-s', serial, 'shell', cmd], timeoutMs);
    const out = `${(res && res.stdout) || ''}`;
    const err = `${(res && res.stderr) || ''}`;
    if (/SecurityException/i.test(out) || /SecurityException/i.test(err)) {
      const e = new Error('设备系统限制了日历权限（SecurityException），请在开发者选项中开启「USB 调试（安全设置）」后重试');
      e.isPermissionError = true;
      throw e;
    }
    return out;
  }

  async syncFromAdb(adbCtx = null) {
    const targets = this._resolveAdbTargets(adbCtx);
    if (!targets.length) return { calendars: [], events: [], errors: [] };
    const { adbManager } = adbCtx;
    const calKeys = ['_id', 'account_name', 'account_type', 'calendar_displayName', 'calendar_color', 'visible', 'calendar_access_level'];
    const evKeys = ['_id', 'calendar_id', 'title', 'dtstart', 'dtend', 'duration', 'allDay', 'eventLocation', 'description', 'rrule', 'eventTimezone', 'deleted'];

    const calendars = [];
    const events = [];
    const errors = [];

    for (const t of targets) {
      try {
        const calCmd = `content query --uri content://com.android.calendar/calendars --projection ${calKeys.join(':')}`;
        const evCmd = `content query --uri content://com.android.calendar/events --projection ${evKeys.join(':')}`;
        const [calOut, evOut] = await Promise.all([
          this._adbShell(adbManager, t.serial, calCmd, 12000),
          this._adbShell(adbManager, t.serial, evCmd, 15000),
        ]);
        const calRows = parseContentQueryOutput(calOut, calKeys);
        const evRows = parseContentQueryOutput(evOut, evKeys);

        const calById = new Map();
        for (const r of calRows) {
          const cid = String(r._id || '').trim();
          if (!cid) continue;
          const calGuid = `adbcal:${t.slot}:${cid}`;
          const displayName = formatCalendarDisplayName(r.account_name, r.calendar_displayName);
          const color = androidColorIntToHex(r.calendar_color);
          const accessLevel = r.calendar_access_level !== null && r.calendar_access_level !== undefined
            ? Number(r.calendar_access_level)
            : 700;
          const calObj = {
            guid: calGuid,
            calendarId: calGuid,
            id: calGuid,
            adbCalendarId: cid,
            displayName,
            rawDisplayName: r.calendar_displayName || '',
            accountName: r.account_name || '',
            accountType: r.account_type || '',
            color,
            colorHex: color,
            visible: String(r.visible) !== '0',
            writable: !Number.isFinite(accessLevel) || accessLevel >= 500,
            source: 'adb',
            slot: t.slot,
            serial: t.serial,
            deviceName: t.deviceName,
            brandLabel: t.brandLabel,
          };
          calendars.push(calObj);
          calById.set(cid, calObj);
        }

        for (const r of evRows) {
          if (String(r.deleted) === '1') continue;
          const eid = String(r._id || '').trim();
          const dtStart = Number(r.dtstart);
          if (!eid || !Number.isFinite(dtStart) || dtStart <= 0) continue;
          const rawCid = String(r.calendar_id || '1').trim();
          const cal = calById.get(rawCid);
          const allDay = String(r.allDay) === '1';
          const rawEnd = Number(r.dtend);
          const durMs = parseIsoDurationMs(r.duration);
          const dtEnd = Number.isFinite(rawEnd) && rawEnd > dtStart
            ? rawEnd
            : durMs > 0
              ? dtStart + durMs
              : allDay
                ? dtStart + 86400000 - 1
                : dtStart + 3600000;
          const calGuid = cal ? cal.guid : `adbcal:${t.slot}:${rawCid}`;
          const color = cal ? cal.color : '#4f8cff';
          events.push({
            guid: `adb:${t.slot}:${eid}`,
            adbEventId: eid,
            adbCalendarId: rawCid,
            calendarId: calGuid,
            calendarGuid: calGuid,
            calendarName: cal ? cal.displayName : '设备日历',
            displayName: cal ? cal.displayName : '设备日历',
            accountName: cal ? cal.accountName : '',
            accountType: cal ? cal.accountType : '',
            title: String(r.title || '').trim() || '无标题日程',
            location: String(r.eventLocation || '').trim(),
            description: String(r.description || '').trim(),
            color,
            colorHex: color,
            allDay,
            dtStart,
            dtEnd,
            rrule: String(r.rrule || '').trim(),
            rule: String(r.rrule || '').trim(),
            duration: String(r.duration || '').trim(),
            timezone: String(r.eventTimezone || 'Asia/Shanghai').trim() || 'Asia/Shanghai',
            lunarEvent: false,
            hasAlarm: false,
            reminderList: [],
            source: 'adb',
            slot: t.slot,
            serial: t.serial,
            deviceName: t.deviceName,
            brandLabel: t.brandLabel,
          });
        }
      } catch (err) {
        errors.push({ slot: t.slot, error: err && err.message ? err.message : String(err) });
      }
    }

    events.sort((a, b) => (a.dtStart || 0) - (b.dtStart || 0));
    return { calendars, events, errors };
  }

  _requireAuth() {
    const auth = this.accountManager && this.accountManager.getRawAccount();
    if (!auth || !auth.openId || !auth.token) {
      throw new Error('请先在右上角或设置中登录 vivo 账号后使用日历云端同步');
    }
    return auth;
  }

  _buildHeaders(auth, payloadLen) {
    const cookie = this.accountManager ? this.accountManager.buildCookieHeader(auth) : '';
    return {
      Accept: 'application/json, text/plain, */*',
      'Content-Type': 'application/json',
      'Content-Length': payloadLen,
      openId: auth.openId || '',
      token: auth.token || '',
      source: '2',
      version: '7.0.0.10',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(auth.csrfToken ? { vivo_yun_csrftoken: auth.csrfToken } : {}),
    };
  }

  async _post(apiPath, bodyObj) {
    const auth = this._requireAuth();
    const fullUrl = `${this.gatewayOrigin}${apiPath.startsWith('/') ? apiPath : `/${apiPath}`}`;
    const bodyStr = JSON.stringify({
      openid: auth.openId,
      token: auth.token,
      ...bodyObj,
    });
    const headers = this._buildHeaders(auth, Buffer.byteLength(bodyStr));

    let raw;
    if (typeof this._requestFn === 'function') {
      raw = await this._requestFn({ url: fullUrl, method: 'POST', headers, body: JSON.parse(bodyStr), rawBody: bodyStr });
    } else {
      raw = await new Promise((resolve, reject) => {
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
                reject(new Error(`日历云接口返回非 JSON (${res.statusCode}): ${text.slice(0, 120)}`));
              }
            });
          }
        );
        req.on('timeout', () => req.destroy(new Error('日历云接口请求超时')));
        req.on('error', reject);
        req.write(bodyStr);
        req.end();
      });
    }

    if (raw && raw.jvq_response) {
      raw = JSON.parse(this._cipher.decrypt(raw.jvq_response));
    }
    if (raw && typeof raw === 'object') {
      if (raw.status !== undefined && Number(raw.status) >= 400 && raw.code === undefined) {
        throw new Error(`日历接口 HTTP ${raw.status}: ${raw.msg || raw.error || raw.message || raw.path || '请求失败'}`);
      }
      const code = raw.code;
      if (code !== undefined && code !== 0 && code !== 200 && code !== '0' && code !== '0000') {
        throw new Error(`日历接口返回异常 (${code}): ${raw.msg || raw.message || '请求失败'}`);
      }
      if (raw.data && typeof raw.data === 'object' && !raw.dataList && !raw.cloudMaxVersion) {
        return raw.data;
      }
    }
    return raw;
  }

  _parseRawItems(items) {
    const calendars = [];
    const rawEventEntries = [];
    for (const item of items || []) {
      if (!item || Number(item.status) === 3) continue;
      let mod = {};
      try {
        mod = typeof item.moduleData === 'string' ? JSON.parse(item.moduleData) : item.moduleData || {};
      } catch (_) {
        mod = {};
      }
      const guidStr = pickIdString(item.guid, '');
      const cloudVerStr = pickIdString(item.cloudVersion, '0');
      const localIdStr = String(item.localId || '');
      const common = {
        ...mod,
        guid: guidStr,
        id: guidStr,
        localId: localIdStr,
        cloudVersion: cloudVerStr,
        localVersion: pickIdString(item.localVersion, '0'),
        dataClass: item.dataClass,
        lastUpdate: item.lastUpdate || 0,
        syncUri: item.syncUri || '',
      };
      if (Number(item.dataClass) === 10 || localIdStr.includes('calendar') || (!item.dataClass && mod.displayName && mod.dtStart === undefined)) {
        const displayName = mod.displayName || mod.accountName || '日历';
        const accountName = mod.accountName || '';
        const rawColor = String(mod.color || '-8476161');
        const colorIndex = mod.colorIndex !== undefined && mod.colorIndex !== null ? Number(mod.colorIndex) : undefined;
        calendars.push({
          ...common,
          displayName,
          friendlyName: formatCalendarDisplayName(accountName, displayName),
          color: rawColor,
          colorIndex,
          colorHex: resolveCalendarColorHex(rawColor, colorIndex),
          visible: mod.visible === '0' || mod.visible === 0 ? 0 : 1,
        });
      } else if (Number(item.dataClass) === 20 || localIdStr.includes('event') || mod.dtStart !== undefined || mod.title !== undefined) {
        if (Number(mod.eventStatus) === 2) continue;
        rawEventEntries.push({ common, mod });
      }
    }

    calendars.sort((a, b) => {
      const ra = calendarSortRank(a);
      const rb = calendarSortRank(b);
      if (ra !== rb) return ra - rb;
      return String(a.friendlyName || a.displayName).localeCompare(String(b.friendlyName || b.displayName), 'zh-CN');
    });

    const events = [];
    for (const { common, mod } of rawEventEntries) {
      const matchedExact = calendars.find((c) => c.displayName === mod.displayName && String(c.color) === String(mod.color));
      const matchedName = matchedExact || calendars.find((c) => c.displayName === mod.displayName);
      const matchedById =
        mod.calendarId !== undefined && mod.calendarId !== null
          ? calendars.find((c) => String(c.guid) === String(mod.calendarId) || String(c.id) === String(mod.calendarId))
          : null;
      const targetCal = matchedExact || matchedName || matchedById || null;
      const resolvedCalId = targetCal
        ? targetCal.guid
        : mod.calendarId !== undefined && mod.calendarId !== null
          ? String(mod.calendarId)
          : calendars[0]
            ? calendars[0].guid
            : '0';
      const displayName = (targetCal && targetCal.displayName) || mod.displayName || 'Local calendar';
      const accountName = (targetCal && targetCal.accountName) || mod.accountName || '';
      const rawColor = String((targetCal && targetCal.color) || mod.color || '-8476161');
      const colorIndex = targetCal && targetCal.colorIndex !== undefined ? targetCal.colorIndex : (mod.colorIndex !== undefined ? Number(mod.colorIndex) : undefined);

      events.push({
        ...common,
        title: mod.title || '(无标题日程)',
        description: mod.description || '',
        location: mod.location || '',
        dtStart: Number(mod.dtStart) || Date.now(),
        dtEnd: Number(mod.dtEnd) || Number(mod.dtStart) || Date.now(),
        allDay: Boolean(mod.allDay),
        calendarId: resolvedCalId,
        displayName,
        friendlyName: (targetCal && targetCal.friendlyName) || formatCalendarDisplayName(accountName, displayName),
        color: rawColor,
        colorIndex,
        colorHex: (targetCal && targetCal.colorHex) || resolveCalendarColorHex(rawColor, colorIndex),
        timezone: mod.timezone || 'Asia/Shanghai',
        rule: mod.rule || '',
        duration: mod.duration || '',
        lunarEvent: Boolean(mod.lunarEvent),
        hasAlarm: Boolean(mod.hasAlarm),
        reminderList: Array.isArray(mod.reminderList) ? mod.reminderList : [],
      });
    }
    events.sort((a, b) => (a.dtStart || 0) - (b.dtStart || 0));
    return { calendars, events };
  }

  async _syncVivoCloud() {
    const mapResp = await this._post('/vcalendar/suite/web/calendar/pullmapping', {
      cloudMaxVersion: 0,
    });
    if (mapResp && mapResp.cloudMaxVersion !== undefined && mapResp.cloudMaxVersion !== null && mapResp.cloudMaxVersion !== '') {
      this.cloudMaxVersion = String(mapResp.cloudMaxVersion);
    }
    const dl = (mapResp && mapResp.dataList) || {};
    const mapped = [...(dl.addList || []), ...(dl.updateList || [])];
    const guids = mapped.map((x) => x && x.guid).filter(Boolean);

    const collected = [];
    for (let i = 0; i < guids.length; i += 500) {
      const batchIds = guids.slice(i, i + 500);
      const dataResp = await this._post('/vcalendar/suite/web/calendar/batch/pulldata', {
        ids: batchIds,
      });
      const bdl = (dataResp && dataResp.dataList) || {};
      collected.push(...(bdl.addList || []), ...(bdl.updateList || []));
    }

    try {
      const schedResp = await this._post('/vcalendar/suite/web/calendar/pulldata', {
        cloudMaxVersion: 0,
        syncUri: 'SDK_CALENDAR_COURSE',
      });
      const sdl = (schedResp && schedResp.dataList) || (schedResp && schedResp.data && schedResp.data.dataList) || {};
      const schedItems = [...(sdl.addList || []), ...(sdl.updateList || [])];
      for (const sItem of schedItems) {
        if (sItem && sItem.guid && !collected.some((x) => String(x.guid) === String(sItem.guid))) {
          collected.push(sItem);
        }
      }
    } catch (_) {
      // Optional schedule course feed may be empty
    }

    this.rawItems = collected;
    return this._parseRawItems(collected);
  }

  async syncAll(adbCtx = null) {
    const hasCloud = this._hasVivoAuth();
    const adbTargets = this._resolveAdbTargets(adbCtx);
    if (!hasCloud && !adbTargets.length) {
      throw new Error('请先连接小米/Android 设备（ADB）或登录 vivo 账号后使用日历同步');
    }

    const activeSources = [];
    let cloudParsed = { calendars: [], events: [] };
    let cloudError = '';
    if (hasCloud) {
      try {
        cloudParsed = await this._syncVivoCloud();
        activeSources.push('cloud');
      } catch (err) {
        cloudError = err && err.message ? err.message : String(err);
        if (!adbTargets.length) throw err;
      }
    } else {
      this.rawItems = [];
    }

    let adbParsed = { calendars: [], events: [], errors: [] };
    if (adbTargets.length) {
      adbParsed = await this.syncFromAdb(adbCtx);
      if (adbParsed.errors.length && adbParsed.calendars.length === 0 && !activeSources.length) {
        throw new Error(adbParsed.errors[0].error || '读取设备日历失败');
      }
      activeSources.push('adb');
    }

    const mergedCalendars = [
      ...cloudParsed.calendars.map((c) => ({ ...c, source: c.source || 'cloud' })),
      ...adbParsed.calendars,
    ];
    const mergedEvents = [
      ...cloudParsed.events.map((e) => ({ ...e, source: e.source || 'cloud' })),
      ...adbParsed.events,
    ].sort((a, b) => (a.dtStart || 0) - (b.dtStart || 0));

    this.calendars = mergedCalendars;
    this.events = mergedEvents;
    this.activeSources = activeSources;
    this.lastSyncAt = new Date().toISOString();

    return {
      calendars: this.calendars,
      events: this.events,
      sources: activeSources,
      cloudMaxVersion: this.cloudMaxVersion,
      cloudError,
      adbErrors: adbParsed.errors,
      lastSyncAt: this.lastSyncAt,
    };
  }

  _resolveTargetCalendar(input, existingMod) {
    if (input.calendarId !== undefined && input.calendarId !== null && input.calendarId !== '') {
      const byId = this.calendars.find(
        (c) => String(c.guid) === String(input.calendarId) || String(c.id) === String(input.calendarId)
      );
      if (byId) return byId;
    }
    if (existingMod && existingMod.displayName) {
      const byNameColor = this.calendars.find(
        (c) => c.displayName === existingMod.displayName && String(c.color) === String(existingMod.color)
      );
      if (byNameColor) return byNameColor;
      const byName = this.calendars.find((c) => c.displayName === existingMod.displayName);
      if (byName) return byName;
    }
    return (
      this.calendars.find((c) => c.displayName === 'Local calendar' || c.accountName === 'Local account') ||
      this.calendars[0] || {
        guid: '0',
        displayName: 'Local calendar',
        accountName: 'Local account',
        accountType: 'LOCAL',
        ownerAccout: 'Local account',
        color: '-8476161',
      }
    );
  }

  async _saveAdbEvent(input = {}, adbCtx = null) {
    const targets = this._resolveAdbTargets(adbCtx);
    if (!targets.length) throw new Error('未检测到已连接的 ADB 设备');
    const targetGuid = input.guid !== undefined && input.guid !== null ? String(input.guid).trim() : '';
    const isUpdate = targetGuid.startsWith('adb:');
    let slot = '';
    let eventId = '';
    let calId = '';

    if (isUpdate) {
      const parts = targetGuid.split(':');
      slot = parts[1] || '';
      eventId = parts.slice(2).join(':');
    }

    const reqCalId = String(input.calendarId || input.calendarGuid || '').trim();
    if (reqCalId.startsWith('adbcal:')) {
      const parts = reqCalId.split(':');
      if (!slot) slot = parts[1] || '';
      calId = parts.slice(2).join(':');
    }

    if (!slot) {
      const existing = isUpdate ? this.events.find((e) => String(e.guid) === targetGuid) : null;
      slot = (existing && existing.slot) || targets[0].slot;
    }
    const target = targets.find((t) => t.slot === slot) || targets[0];
    if (!calId) {
      const existing = isUpdate ? this.events.find((e) => String(e.guid) === targetGuid) : null;
      if (existing && existing.adbCalendarId) {
        calId = String(existing.adbCalendarId);
      } else {
        const writableCal =
          this.calendars.find((c) => c.source === 'adb' && c.slot === target.slot && c.writable !== false) ||
          this.calendars.find((c) => c.source === 'adb' && c.slot === target.slot);
        calId = writableCal ? String(writableCal.adbCalendarId) : '1';
      }
    }

    const now = Date.now();
    const dtStartRaw = Number(input.dtStart) || now;
    const dtStart = Math.floor(dtStartRaw / 1000) * 1000;
    const allDay = Boolean(input.allDay);
    const dtEndRaw = Number(input.dtEnd);
    const dtEnd = Number.isFinite(dtEndRaw) && dtEndRaw > dtStart
      ? Math.floor(dtEndRaw / 1000) * 1000
      : allDay
        ? dtStart + 86400000 - 1
        : dtStart + 3600000;
    const ruleStr = String(input.rule !== undefined ? input.rule : input.rrule || '').trim();
    const title = String(input.title || '').trim() || '新建日程';
    const location = String(input.location || '').trim();
    const description = String(input.description || '').trim();
    const timezone = String(input.timezone || 'Asia/Shanghai').trim() || 'Asia/Shanghai';

    const bindings = [
      `calendar_id:i:${Number(calId) || 1}`,
      `title:s:${title}`,
      `dtstart:l:${dtStart}`,
      `allDay:i:${allDay ? 1 : 0}`,
      `eventTimezone:s:${timezone}`,
      `eventLocation:s:${location}`,
      `description:s:${description}`,
    ];
    if (ruleStr) {
      const durStr = buildDurationString(dtStart, dtEnd, allDay);
      bindings.push(`duration:s:${durStr}`);
      bindings.push(`rrule:s:${ruleStr}`);
    } else {
      bindings.push(`dtend:l:${dtEnd}`);
      bindings.push('rrule:s:');
    }

    const bindArgs = bindings.map((b) => `--bind ${AdbManager._quoteShSingle(b)}`).join(' ');
    const cmd = isUpdate
      ? `content update --uri content://com.android.calendar/events/${encodeURIComponent(eventId)} ${bindArgs}`
      : `content insert --uri content://com.android.calendar/events ${bindArgs}`;
    const out = await this._adbShell(adbCtx.adbManager, target.serial, cmd, 15000);
    await this.syncAll(adbCtx).catch(() => {});
    return { source: 'adb', slot: target.slot, guid: isUpdate ? targetGuid : '', output: out.trim() };
  }

  async _deleteAdbEvent(targetGuid, adbCtx = null) {
    const targets = this._resolveAdbTargets(adbCtx);
    if (!targets.length) throw new Error('未检测到已连接的 ADB 设备');
    const parts = targetGuid.split(':');
    const slot = parts[1] || '';
    const eventId = parts.slice(2).join(':');
    if (!eventId) throw new Error('无效的 ADB 日程 ID');
    const target = targets.find((t) => t.slot === slot) || targets[0];
    const cmd = `content delete --uri content://com.android.calendar/events/${encodeURIComponent(eventId)}`;
    const out = await this._adbShell(adbCtx.adbManager, target.serial, cmd, 15000);
    this.events = this.events.filter((e) => String(e.guid) !== targetGuid);
    return { source: 'adb', slot: target.slot, guid: targetGuid, output: out.trim() };
  }

  async saveEvent(input = {}, adbCtx = null) {
    const targetGuid = input.guid !== undefined && input.guid !== null ? String(input.guid).trim() : '';
    const calRef = String(input.calendarId || input.calendarGuid || '').trim();
    const adbTargets = this._resolveAdbTargets(adbCtx);
    if (
      targetGuid.startsWith('adb:') ||
      calRef.startsWith('adbcal:') ||
      (!this._hasVivoAuth() && adbTargets.length > 0)
    ) {
      return this._saveAdbEvent(input, adbCtx);
    }
    const isUpdate = Boolean(targetGuid && targetGuid !== '0');

    if (
      !this.cloudMaxVersion ||
      String(this.cloudMaxVersion) === '0' ||
      !this.calendars.length ||
      (isUpdate && !this.rawItems.some((x) => String(x.guid) === targetGuid))
    ) {
      await this.syncAll();
    }

    const pushAttempt = async () => {
      const now = Date.now();
      const existingRaw = isUpdate ? this.rawItems.find((x) => String(x.guid) === targetGuid) : null;
      let existingMod = {};
      if (existingRaw && existingRaw.moduleData) {
        try {
          existingMod =
            typeof existingRaw.moduleData === 'string'
              ? JSON.parse(existingRaw.moduleData)
              : { ...existingRaw.moduleData };
        } catch (_) {
          existingMod = {};
        }
      }
      const cal = this._resolveTargetCalendar(input, existingMod);
      const dtStartRaw = Number(input.dtStart) || Number(existingMod.dtStart) || now;
      const dtStart = Math.floor(dtStartRaw / 1000) * 1000;
      const allDay = input.allDay !== undefined ? Boolean(input.allDay) : Boolean(existingMod.allDay);
      const dtEnd =
        Number(input.dtEnd) ||
        (Number(existingMod.dtEnd) > dtStart ? Number(existingMod.dtEnd) : 0) ||
        (allDay ? dtStart + 86400000 - 1 : dtStart + 3600000);
      const ruleStr = input.rule !== undefined ? String(input.rule || '') : String(existingMod.rule || '');
      const hasAlarmVal = input.hasAlarm !== undefined ? (input.hasAlarm ? 1 : 0) : existingMod.hasAlarm ? 1 : 0;
      const reminderListVal = Array.isArray(input.reminderList)
        ? input.reminderList
        : Array.isArray(existingMod.reminderList)
          ? existingMod.reminderList
          : [];

      const mod = {
        ...existingMod,
        calendarId: cal.guid || cal.id || 0,
        title: String(input.title !== undefined ? input.title : existingMod.title || '').trim() || '新建日程',
        displayName: cal.displayName || 'Local calendar',
        accountName: cal.accountName || 'Local account',
        accountType: cal.accountType || 'LOCAL',
        ownerAccout: cal.ownerAccout || cal.accountName || 'Local account',
        color: String(cal.color || '-8476161'),
        visible: '1',
        eventStatus: existingMod.eventStatus !== undefined ? existingMod.eventStatus : 1,
        originalInstanceTime: existingMod.originalInstanceTime || 0,
        dirty: '0',
        location: String(input.location !== undefined ? input.location : existingMod.location || '').trim(),
        description: String(input.description !== undefined ? input.description : existingMod.description || '').trim(),
        lunarEvent: existingMod.lunarEvent !== undefined ? Boolean(existingMod.lunarEvent) : false,
        birthFebAddDays: existingMod.birthFebAddDays || 0,
        birthLeapMonth: existingMod.birthLeapMonth || 0,
        isShowLunar: existingMod.isShowLunar || 0,
        timezone: existingMod.timezone || 'Asia/Shanghai',
        allDay,
        rule: ruleStr,
        duration: ruleStr ? existingMod.duration || buildDurationString(dtStart, dtEnd, allDay) : '',
        originalDtStart: isUpdate && existingMod.originalDtStart ? existingMod.originalDtStart : dtStart,
        dtStart,
        originalDtEnd: isUpdate && existingMod.originalDtEnd ? existingMod.originalDtEnd : dtEnd,
        dtEnd,
        reminderAlertType: existingMod.reminderAlertType !== undefined ? existingMod.reminderAlertType : 2,
        hasAlarm: hasAlarmVal,
        reminderList: reminderListVal,
        sync_data8: existingMod.sync_data8 || '0',
      };
      if (mod.rule) {
        delete mod.dtEnd;
      }
      if (!mod.location) delete mod.location;
      if (!mod.description) delete mod.description;
      if (!mod.originalSyncId) delete mod.originalSyncId;

      const item = {
        guid: isUpdate ? pickIdString(existingRaw ? existingRaw.guid : targetGuid) : 0,
        cloudVersion: isUpdate ? pickIdString(existingRaw ? existingRaw.cloudVersion : this.cloudMaxVersion, '0') : 0,
        localVersion: now,
        localId: isUpdate && existingRaw && existingRaw.localId ? String(existingRaw.localId) : `${now}_web_event`,
        contentHash: buildCalendarContentHash(mod),
        moduleData: JSON.stringify(mod),
        status: isUpdate ? 2 : 1,
        lastUpdate: now,
        dataClass: 20,
      };

      return this._post('/vcalendar/suite/web/calendar/pushdata', {
        cloudMaxVersion: pickIdString(this.cloudMaxVersion, '0'),
        ...(existingRaw && existingRaw.syncUri ? { syncUri: existingRaw.syncUri } : {}),
        dataList: {
          addList: isUpdate ? [] : [item],
          updateList: isUpdate ? [item] : [],
          deleteList: [],
        },
      });
    };

    let resp = await pushAttempt();
    if (resp && Array.isArray(resp.conflicts) && resp.conflicts.length > 0) {
      await this.syncAll().catch(() => {});
      resp = await pushAttempt();
    }
    if (resp && resp.cloudMaxVersion !== undefined && resp.cloudMaxVersion !== null && resp.cloudMaxVersion !== '') {
      this.cloudMaxVersion = String(resp.cloudMaxVersion);
    }
    const respDl = (resp && resp.dataList) || {};
    const returnedItem =
      (Array.isArray(respDl.addList) && respDl.addList[0]) ||
      (Array.isArray(respDl.updateList) && respDl.updateList[0]) ||
      null;
    const savedGuid = returnedItem && returnedItem.guid ? String(returnedItem.guid) : isUpdate ? targetGuid : '';
    await this.syncAll().catch(() => {});
    return { ...(resp && typeof resp === 'object' ? resp : {}), guid: savedGuid };
  }

  async deleteEvent(guid, adbCtx = null) {
    const targetGuid = guid !== undefined && guid !== null ? String(guid).trim() : '';
    if (!targetGuid) throw new Error('缺少日程 guid');
    if (targetGuid.startsWith('adb:')) {
      return this._deleteAdbEvent(targetGuid, adbCtx);
    }
    if (!this.rawItems.some((x) => String(x.guid) === targetGuid)) {
      await this.syncAll().catch(() => {});
    }

    const pushDelete = async () => {
      const existingRaw = this.rawItems.find((x) => String(x.guid) === targetGuid);
      const now = Date.now();
      const deleteItem = existingRaw
        ? {
            guid: pickIdString(existingRaw.guid, targetGuid),
            cloudVersion: pickIdString(existingRaw.cloudVersion, pickIdString(this.cloudMaxVersion, '0')),
            localVersion: now,
            localId: String(existingRaw.localId || `${now}_web_event`),
            contentHash: existingRaw.contentHash || md5Hex(targetGuid),
            moduleData: typeof existingRaw.moduleData === 'string' ? existingRaw.moduleData : JSON.stringify(existingRaw.moduleData || {}),
            status: 3,
            lastUpdate: now,
            dataClass: existingRaw.dataClass || 20,
          }
        : {
            guid: targetGuid,
            cloudVersion: pickIdString(this.cloudMaxVersion, '0'),
            localVersion: now,
            localId: `${now}_web_event`,
            contentHash: md5Hex(targetGuid),
            moduleData: '{}',
            status: 3,
            lastUpdate: now,
            dataClass: 20,
          };

      return {
        existingRaw,
        resp: await this._post('/vcalendar/suite/web/calendar/pushdata', {
          cloudMaxVersion: pickIdString(this.cloudMaxVersion, '0'),
          ...(existingRaw && existingRaw.syncUri ? { syncUri: existingRaw.syncUri } : {}),
          dataList: {
            addList: [],
            updateList: [],
            deleteList: [deleteItem],
          },
        }),
      };
    };

    let { resp } = await pushDelete();
    if (resp && Array.isArray(resp.conflicts) && resp.conflicts.length > 0) {
      await this.syncAll().catch(() => {});
      ({ resp } = await pushDelete());
    }
    if (resp && resp.cloudMaxVersion !== undefined && resp.cloudMaxVersion !== null && resp.cloudMaxVersion !== '') {
      this.cloudMaxVersion = String(resp.cloudMaxVersion);
    }
    this.rawItems = this.rawItems.filter((x) => String(x.guid) !== targetGuid);
    this.events = this.events.filter((e) => String(e.guid) !== targetGuid);
    return resp;
  }

  exportIcs() {
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//vivo-connect-v1//Calendar Sync//ZH',
      'CALSCALE:GREGORIAN',
    ];
    for (const ev of this.events) {
      lines.push('BEGIN:VEVENT');
      lines.push(`UID:${ev.guid || ev.localId || md5Hex(ev.title + ev.dtStart)}@vivo-connect`);
      if (ev.allDay) {
        lines.push(`DTSTART;VALUE=DATE:${formatIcsDate(ev.dtStart, true)}`);
        lines.push(`DTEND;VALUE=DATE:${formatIcsDate(ev.dtEnd || ev.dtStart + 86400000, true)}`);
      } else {
        lines.push(`DTSTART:${formatIcsDate(ev.dtStart, false)}`);
        lines.push(`DTEND:${formatIcsDate(ev.dtEnd || ev.dtStart + 3600000, false)}`);
      }
      lines.push(`SUMMARY:${escapeIcsText(ev.title)}`);
      if (ev.description) lines.push(`DESCRIPTION:${escapeIcsText(ev.description)}`);
      if (ev.location) lines.push(`LOCATION:${escapeIcsText(ev.location)}`);
      lines.push('END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.join('\r\n');
  }

  getStatus() {
    return {
      loggedIn: this._hasVivoAuth(),
      sources: this.activeSources,
      calendarCount: this.calendars.length,
      eventCount: this.events.length,
      cloudMaxVersion: this.cloudMaxVersion,
      lastSyncAt: this.lastSyncAt,
    };
  }
}

module.exports = {
  VivoCalendarManager,
  buildCalendarContentHash,
  resolveCalendarColorHex,
  formatCalendarDisplayName,
  parseIsoDurationMs,
  androidColorIntToHex,
};
