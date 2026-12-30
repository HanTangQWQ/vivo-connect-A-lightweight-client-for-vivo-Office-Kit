'use strict';

const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { NoteMaodunCipher } = require('./vivo-notes');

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
};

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

function formatIcsDate(ms, allDay = false, timeZone = 'Asia/Shanghai') {
  const pad = (n) => String(n).padStart(2, '0');
  if (allDay) {
    try {
      const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: timeZone || 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
      const parts = fmt.formatToParts(new Date(Number(ms) || Date.now()));
      const out = {};
      for (const p of parts) {
        if (p.type !== 'literal') out[p.type] = Number(p.value);
      }
      if (out.year && out.month && out.day) {
        return `${out.year}${pad(out.month)}${pad(out.day)}`;
      }
    } catch (_) {}
    const d = new Date(Number(ms) || Date.now());
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
  }
  const d = new Date(Number(ms) || Date.now());
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function addIcsDateDays(yyyymmdd, days = 1) {
  const m = String(yyyymmdd || '').match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return yyyymmdd;
  const u = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(days || 0)));
  const pad = (n) => String(n).padStart(2, '0');
  return `${u.getUTCFullYear()}${pad(u.getUTCMonth() + 1)}${pad(u.getUTCDate())}`;
}

function parseIcsDurationMs(durStr, allDay = false) {
  if (!durStr) return allDay ? 86400000 - 1 : 3600000;
  const m = String(durStr).match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
  if (!m) return allDay ? 86400000 - 1 : 3600000;
  const w = Number(m[1] || 0);
  const d = Number(m[2] || 0);
  const h = Number(m[3] || 0);
  const min = Number(m[4] || 0);
  const s = Number(m[5] || 0);
  const total = (((w * 7 + d) * 86400) + (h * 3600) + (min * 60) + s) * 1000;
  return total > 0 ? total : (allDay ? 86400000 - 1 : 3600000);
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
    this.lastSyncAt = null;
  }

  clearAccountState() {
    this.cloudMaxVersion = '0';
    this.rawItems = [];
    this.calendars = [];
    this.events = [];
    this.lastSyncAt = null;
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

      const parsedDtStart = Number(mod.dtStart) || Date.now();
      const parsedAllDay = Boolean(mod.allDay);
      const rawDtEnd = Number(mod.dtEnd) || 0;
      const parsedDtEnd = rawDtEnd > parsedDtStart
        ? rawDtEnd
        : (mod.rule
          ? parsedDtStart + parseIcsDurationMs(mod.duration, parsedAllDay)
          : (rawDtEnd || parsedDtStart));

      events.push({
        ...common,
        title: mod.title || '(无标题日程)',
        description: mod.description || '',
        location: mod.location || '',
        dtStart: parsedDtStart,
        dtEnd: parsedDtEnd,
        allDay: parsedAllDay,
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

  async syncAll() {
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
    const parsed = this._parseRawItems(collected);
    this.calendars = parsed.calendars;
    this.events = parsed.events;
    this.lastSyncAt = new Date().toISOString();

    return {
      calendars: this.calendars,
      events: this.events,
      cloudMaxVersion: this.cloudMaxVersion,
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

  async saveEvent(input = {}) {
    const targetGuid = input.guid !== undefined && input.guid !== null ? String(input.guid).trim() : '';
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
        timezone: (typeof input.timezone === 'string' && input.timezone.trim())
          ? input.timezone.trim()
          : (existingMod.timezone || 'Asia/Shanghai'),
        allDay,
        rule: ruleStr,
        duration: ruleStr
          ? ((input.dtEnd !== undefined || input.dtStart !== undefined || input.allDay !== undefined || !existingMod.duration)
            ? buildDurationString(dtStart, dtEnd, allDay)
            : existingMod.duration)
          : '',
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

  async deleteEvent(guid) {
    const targetGuid = guid !== undefined && guid !== null ? String(guid).trim() : '';
    if (!targetGuid) throw new Error('缺少日程 guid');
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
      const evTz = ev.timezone || 'Asia/Shanghai';
      if (ev.allDay) {
        const startDateStr = formatIcsDate(ev.dtStart, true, evTz);
        const rawEndMs = Number(ev.dtEnd) > Number(ev.dtStart) ? Number(ev.dtEnd) : Number(ev.dtStart);
        let endDateStr = formatIcsDate(rawEndMs, true, evTz);
        // RFC 5545 all-day DTEND is exclusive; advance by 1 day if inclusive same/end day
        endDateStr = endDateStr <= startDateStr ? addIcsDateDays(startDateStr, 1) : addIcsDateDays(endDateStr, 1);
        lines.push(`DTSTART;VALUE=DATE:${startDateStr}`);
        lines.push(`DTEND;VALUE=DATE:${endDateStr}`);
      } else {
        lines.push(`DTSTART:${formatIcsDate(ev.dtStart, false)}`);
        lines.push(`DTEND:${formatIcsDate(ev.dtEnd || ev.dtStart + 3600000, false)}`);
      }
      if (ev.rule) {
        const rruleVal = String(ev.rule).replace(/^RRULE:/i, '').trim();
        if (rruleVal) lines.push(`RRULE:${rruleVal}`);
      }
      lines.push(`SUMMARY:${escapeIcsText(ev.title)}`);
      if (ev.description) lines.push(`DESCRIPTION:${escapeIcsText(ev.description)}`);
      if (ev.location) lines.push(`LOCATION:${escapeIcsText(ev.location)}`);
      if (ev.hasAlarm && Array.isArray(ev.reminderList)) {
        for (const r of ev.reminderList) {
          const mins = Number(r && r.minutes);
          if (Number.isInteger(mins) && mins >= 0 && mins <= 10080) {
            lines.push('BEGIN:VALARM');
            lines.push('ACTION:DISPLAY');
            lines.push(`DESCRIPTION:${escapeIcsText(ev.title || '日程提醒')}`);
            lines.push(`TRIGGER:-PT${mins}M`);
            lines.push('END:VALARM');
          }
        }
      }
      lines.push('END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.join('\r\n');
  }

  getStatus() {
    return {
      loggedIn: Boolean(this.accountManager && this.accountManager.getRawAccount()),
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
};
