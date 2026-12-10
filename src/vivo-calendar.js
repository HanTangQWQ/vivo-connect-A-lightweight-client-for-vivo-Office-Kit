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
  let dtStart = ev.dtStart || 0;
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
    this.cloudMaxVersion = 0;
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
    const events = [];
    for (const item of items || []) {
      if (!item || item.status === 3) continue;
      let mod = {};
      try {
        mod = typeof item.moduleData === 'string' ? JSON.parse(item.moduleData) : item.moduleData || {};
      } catch (_) {
        mod = {};
      }
      const common = {
        guid: item.guid,
        id: item.guid,
        localId: item.localId || '',
        cloudVersion: item.cloudVersion || 0,
        localVersion: item.localVersion || 0,
        dataClass: item.dataClass,
        lastUpdate: item.lastUpdate || 0,
        ...mod,
      };
      if (Number(item.dataClass) === 10 || (!item.dataClass && mod.displayName && mod.dtStart === undefined)) {
        calendars.push({
          ...common,
          displayName: mod.displayName || mod.accountName || '日历',
          color: String(mod.color || '#4F8CFF'),
          visible: mod.visible === '0' || mod.visible === 0 ? 0 : 1,
        });
      } else if (Number(item.dataClass) === 20 || mod.dtStart !== undefined || mod.title !== undefined) {
        if (Number(mod.eventStatus) === 2) continue;
        events.push({
          ...common,
          title: mod.title || '(无标题日程)',
          description: mod.description || '',
          location: mod.location || '',
          dtStart: Number(mod.dtStart) || Date.now(),
          dtEnd: Number(mod.dtEnd) || Number(mod.dtStart) || Date.now(),
          allDay: Boolean(mod.allDay),
          calendarId: mod.calendarId || 0,
          displayName: mod.displayName || '本地日历',
          color: String(mod.color || '#4F8CFF'),
          timezone: mod.timezone || 'Asia/Shanghai',
          rule: mod.rule || '',
          hasAlarm: Boolean(mod.hasAlarm),
          reminderList: Array.isArray(mod.reminderList) ? mod.reminderList : [],
        });
      }
    }
    events.sort((a, b) => (a.dtStart || 0) - (b.dtStart || 0));
    return { calendars, events };
  }

  async syncAll() {
    const mapResp = await this._post('/vcalendar/suite/web/calendar/pullmapping', {
      cloudMaxVersion: 0,
    });
    if (mapResp && mapResp.cloudMaxVersion !== undefined) {
      this.cloudMaxVersion = mapResp.cloudMaxVersion;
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

  async saveEvent(input = {}) {
    const now = Date.now();
    const isUpdate = Boolean(input.guid);
    const existingRaw = isUpdate ? this.rawItems.find((x) => String(x.guid) === String(input.guid)) : null;
    const cal =
      this.calendars.find((c) => String(c.guid) === String(input.calendarId) || String(c.id) === String(input.calendarId)) ||
      this.calendars[0] || {
        guid: 0,
        displayName: 'Local calendar',
        accountName: 'Local account',
        ownerAccout: 'Local account',
        color: '#4F8CFF',
      };

    const dtStart = Number(input.dtStart) || now;
    const allDay = Boolean(input.allDay);
    const dtEnd = Number(input.dtEnd) || (allDay ? dtStart + 86400000 - 1 : dtStart + 3600000);
    const mod = {
      calendarId: cal.guid || cal.id || 0,
      title: String(input.title || '').trim() || '新建日程',
      displayName: cal.displayName || 'Local calendar',
      accountName: cal.accountName || 'Local account',
      accountType: 'LOCAL',
      ownerAccout: cal.ownerAccout || cal.accountName || 'Local account',
      color: String(cal.color || '#4F8CFF'),
      visible: '1',
      eventStatus: 1,
      originalInstanceTime: 0,
      dirty: '0',
      location: String(input.location || '').trim(),
      description: String(input.description || '').trim(),
      lunarEvent: false,
      birthFebAddDays: 0,
      birthLeapMonth: 0,
      isShowLunar: 0,
      timezone: 'Asia/Shanghai',
      allDay,
      rule: String(input.rule || ''),
      duration: '',
      originalDtStart: dtStart,
      dtStart,
      originalDtEnd: dtEnd,
      dtEnd,
      reminderAlertType: 2,
      hasAlarm: input.hasAlarm ? 1 : 0,
      reminderList: Array.isArray(input.reminderList) ? input.reminderList : [],
      sync_data8: '0',
    };
    if (!mod.location) delete mod.location;
    if (!mod.description) delete mod.description;

    const item = {
      guid: isUpdate ? Number(existingRaw ? existingRaw.guid : input.guid) || input.guid : 0,
      cloudVersion: existingRaw ? existingRaw.cloudVersion || 0 : 0,
      localVersion: now,
      localId: isUpdate && existingRaw ? existingRaw.localId : `${now}_web_event`,
      contentHash: buildCalendarContentHash(mod),
      moduleData: JSON.stringify(mod),
      status: isUpdate ? 2 : 1,
      lastUpdate: now,
      dataClass: 20,
    };

    const resp = await this._post('/vcalendar/suite/web/calendar/pushdata', {
      cloudMaxVersion: this.cloudMaxVersion || 0,
      dataList: {
        addList: isUpdate ? [] : [item],
        updateList: isUpdate ? [item] : [],
        deleteList: [],
      },
    });
    if (resp && resp.cloudMaxVersion !== undefined) {
      this.cloudMaxVersion = resp.cloudMaxVersion;
    }
    await this.syncAll().catch(() => {});
    return resp;
  }

  async deleteEvent(guid) {
    if (!guid) throw new Error('缺少日程 guid');
    const existingRaw = this.rawItems.find((x) => String(x.guid) === String(guid));
    const now = Date.now();
    const deleteItem = existingRaw
      ? {
          ...existingRaw,
          localVersion: now,
          lastUpdate: now,
          status: 3,
        }
      : {
          guid: Number(guid) || guid,
          cloudVersion: this.cloudMaxVersion || 0,
          localVersion: now,
          localId: `${now}_web_event`,
          contentHash: md5Hex(String(guid)),
          moduleData: '{}',
          status: 3,
          lastUpdate: now,
          dataClass: 20,
        };

    const resp = await this._post('/vcalendar/suite/web/calendar/pushdata', {
      cloudMaxVersion: this.cloudMaxVersion || 0,
      dataList: {
        addList: [],
        updateList: [],
        deleteList: [deleteItem],
      },
    });
    this.events = this.events.filter((e) => String(e.guid) !== String(guid));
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
      loggedIn: Boolean(this.accountManager && this.accountManager.getRawAccount()),
      calendarCount: this.calendars.length,
      eventCount: this.events.length,
      cloudMaxVersion: this.cloudMaxVersion,
      lastSyncAt: this.lastSyncAt,
    };
  }
}

module.exports = { VivoCalendarManager, buildCalendarContentHash };
