'use strict';

const DOW_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function resolveEffectiveTimeZone(tzPref) {
  const raw = String(tzPref || '').trim();
  if (raw && raw !== 'auto') {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: raw });
      return raw;
    } catch (_) {
      // fall through to system timezone
    }
  }
  try {
    const sys = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (sys) return sys;
  } catch (_) {}
  return 'Asia/Shanghai';
}

function getDatePartsInTimeZone(ts, timeZone) {
  const d = new Date(Number(ts) || 0);
  const tz = resolveEffectiveTimeZone(timeZone);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(d);
  const out = {};
  for (const p of parts) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return {
    year: out.year,
    month: out.month, // 1..12
    day: out.day,
    hour: out.hour === 24 ? 0 : out.hour,
    minute: out.minute,
    second: out.second,
  };
}

function zonedLocalToUtcMs(year, month1, day, hour, minute, second, timeZone) {
  const tz = resolveEffectiveTimeZone(timeZone);
  const targetAsUtc = Date.UTC(year, month1 - 1, day, hour, minute, second || 0);
  let guess = targetAsUtc;
  for (let i = 0; i < 3; i += 1) {
    const actual = getDatePartsInTimeZone(guess, tz);
    const actualAsUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second || 0);
    const diff = targetAsUtc - actualAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

function formatTimeInTimeZone(ts, timeZone) {
  const tz = resolveEffectiveTimeZone(timeZone);
  try {
    const fmt = new Intl.DateTimeFormat('zh-CN', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    return fmt.format(new Date(Number(ts) || 0));
  } catch (_) {
    const d = new Date(Number(ts) || 0);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
}

function parseIcsUntil(str) {
  const m = String(str || '').match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return 0;
  if (m[7] === 'Z') {
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 23), Number(m[5] || 59), Number(m[6] || 59));
  }
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 23), Number(m[5] || 59), Number(m[6] || 59)).getTime();
}

function parseIsoDurationMs(durStr, allDay) {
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

function parseRrule(ruleStr) {
  if (!ruleStr || typeof ruleStr !== 'string') return null;
  const map = {};
  for (const part of ruleStr.replace(/^RRULE:/i, '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    map[part.slice(0, idx).trim().toUpperCase()] = part.slice(idx + 1).trim();
  }
  const freq = (map.FREQ || '').toUpperCase();
  if (!freq) return null;
  const interval = Math.max(1, Number(map.INTERVAL) || 1);
  const count = map.COUNT ? Math.max(1, Number(map.COUNT) || 0) : 0;
  const untilMs = map.UNTIL ? parseIcsUntil(map.UNTIL) : 0;
  const byDay = map.BYDAY ? map.BYDAY.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean) : [];
  const byMonthDay = map.BYMONTHDAY ? map.BYMONTHDAY.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n !== 0) : [];
  return { freq, interval, count, untilMs, byDay, byMonthDay };
}

function expandUpcomingOccurrences(ev, windowStartMs, windowEndMs, opts = {}) {
  const out = [];
  if (!ev) return out;
  const baseStart = Number(ev.dtStart) || 0;
  if (!baseStart) return out;
  const tz = resolveEffectiveTimeZone((opts && opts.timeZone) || ev.timezone || 'Asia/Shanghai');
  const durMs = ev.duration
    ? parseIsoDurationMs(ev.duration, ev.allDay)
    : (Number(ev.dtEnd) > baseStart ? Number(ev.dtEnd) - baseStart : (ev.allDay ? 86400000 - 1 : 3600000));

  const rule = ev.rule ? parseRrule(ev.rule) : null;
  if (!rule) {
    const endMs = baseStart + durMs;
    if (endMs >= windowStartMs && baseStart <= windowEndMs) {
      out.push({ startMs: baseStart, endMs });
    }
    return out;
  }

  const limitEnd = rule.untilMs ? Math.min(windowEndMs, rule.untilMs) : windowEndMs;
  if (baseStart > limitEnd) return out;

  const baseParts = getDatePartsInTimeZone(baseStart, tz);
  const h = baseParts.hour;
  const m = baseParts.minute;
  const sec = baseParts.second;
  const baseDow = new Date(Date.UTC(baseParts.year, baseParts.month - 1, baseParts.day)).getUTCDay();
  const makeLocalTs = (y, mon1, d) => {
    const u = new Date(Date.UTC(y, mon1 - 1, d));
    return zonedLocalToUtcMs(u.getUTCFullYear(), u.getUTCMonth() + 1, u.getUTCDate(), h, m, sec, tz);
  };
  let emitted = 0;
  const maxSteps = 500;

  const pushIfInWindow = (t) => {
    const endMs = t + durMs;
    if (endMs >= windowStartMs && t <= windowEndMs) {
      out.push({ startMs: t, endMs });
    }
  };

  if (rule.freq === 'DAILY') {
    let step = 0;
    if (baseStart < windowStartMs) {
      const stepMs = rule.interval * 86400000;
      step = Math.max(0, Math.floor((windowStartMs - baseStart - durMs) / stepMs));
      if (rule.count && step >= rule.count) return out;
      emitted = step;
    }
    let iter = 0;
    while (iter < maxSteps) {
      iter += 1;
      const t = makeLocalTs(baseParts.year, baseParts.month, baseParts.day + step * rule.interval);
      if (t > limitEnd) break;
      emitted += 1;
      if (rule.count && emitted > rule.count) break;
      pushIfInWindow(t);
      step += 1;
    }
  } else if (rule.freq === 'WEEKLY') {
    const daySet = new Set(rule.byDay.length ? rule.byDay : [DOW_CODES[baseDow]]);
    let weekIdx = 0;
    if (baseStart < windowStartMs && !rule.count) {
      const weekMs = rule.interval * 7 * 86400000;
      weekIdx = Math.max(0, Math.floor((windowStartMs - baseStart - durMs) / weekMs));
    }
    let iter = 0;
    while (iter < maxSteps) {
      iter += 1;
      const weekStartDay = baseParts.day - baseDow + weekIdx * rule.interval * 7;
      const wStartTs = makeLocalTs(baseParts.year, baseParts.month, weekStartDay);
      if (wStartTs > limitEnd) break;
      for (let dOff = 0; dOff < 7; dOff += 1) {
        const u = new Date(Date.UTC(baseParts.year, baseParts.month - 1, weekStartDay + dOff));
        const dow = u.getUTCDay();
        if (!daySet.has(DOW_CODES[dow])) continue;
        const t = zonedLocalToUtcMs(u.getUTCFullYear(), u.getUTCMonth() + 1, u.getUTCDate(), h, m, sec, tz);
        if (t < baseStart) continue;
        if (t > limitEnd) return out;
        emitted += 1;
        if (rule.count && emitted > rule.count) return out;
        pushIfInWindow(t);
      }
      weekIdx += 1;
    }
  } else if (rule.freq === 'MONTHLY') {
    const targetDay = rule.byMonthDay.length ? rule.byMonthDay[0] : baseParts.day;
    const startYm = baseParts.year * 12 + (baseParts.month - 1);
    const wStartParts = getDatePartsInTimeZone(windowStartMs, tz);
    const rangeYm = wStartParts.year * 12 + (wStartParts.month - 1);
    let mStep = 0;
    if (rangeYm > startYm && !rule.count) {
      mStep = Math.max(0, Math.floor((rangeYm - startYm) / rule.interval) - 1);
      emitted = mStep;
    }
    let iter = 0;
    while (iter < maxSteps) {
      iter += 1;
      const targetMonthIdx = (baseParts.month - 1) + mStep * rule.interval;
      const ty = baseParts.year + Math.floor(targetMonthIdx / 12);
      const tm0 = ((targetMonthIdx % 12) + 12) % 12;
      const daysInTarget = new Date(Date.UTC(ty, tm0 + 1, 0)).getUTCDate();
      const dNum = targetDay > 0 ? Math.min(targetDay, daysInTarget) : Math.max(1, daysInTarget + targetDay + 1);
      const t = zonedLocalToUtcMs(ty, tm0 + 1, dNum, h, m, sec, tz);
      if (t > limitEnd) break;
      if (t >= baseStart) {
        emitted += 1;
        if (rule.count && emitted > rule.count) break;
        pushIfInWindow(t);
      }
      mStep += 1;
    }
  } else if (rule.freq === 'YEARLY') {
    const startY = baseParts.year;
    const wStartY = getDatePartsInTimeZone(windowStartMs, tz).year;
    let yStep = 0;
    if (wStartY > startY && !rule.count) {
      yStep = Math.max(0, Math.floor((wStartY - startY) / rule.interval) - 1);
      emitted = yStep;
    }
    let iter = 0;
    while (iter < maxSteps) {
      iter += 1;
      const t = zonedLocalToUtcMs(startY + yStep * rule.interval, baseParts.month, baseParts.day, h, m, sec, tz);
      if (t > limitEnd) break;
      if (t >= baseStart) {
        emitted += 1;
        if (rule.count && emitted > rule.count) break;
        pushIfInWindow(t);
      }
      yStep += 1;
    }
  }
  return out;
}

class CalendarReminderScheduler {
  constructor({ fireGraceWindowMs = 90000 } = {}) {
    this.fireGraceWindowMs = Math.max(15000, Number(fireGraceWindowMs) || 90000);
    this.notifiedKeys = new Map(); // key -> firedAtMs
  }

  _prune(nowMs) {
    const ttlMs = 48 * 3600000;
    for (const [k, firedAt] of this.notifiedKeys.entries()) {
      if (nowMs - firedAt > ttlMs) {
        this.notifiedKeys.delete(k);
      }
    }
  }

  checkNow({
    events = [],
    nowMs = Date.now(),
    enabled = true,
    defaultLeadMinutes = 15,
    timezone = 'auto',
    demoMode = false,
  } = {}) {
    this._prune(nowMs);
    if (!enabled || demoMode || !Array.isArray(events) || !events.length) {
      return [];
    }
    const tz = resolveEffectiveTimeZone(timezone);
    const windowStartMs = nowMs - 2 * 60000;
    const windowEndMs = nowMs + 24 * 3600000;
    const fallbackLead = Number.isInteger(Number(defaultLeadMinutes)) && Number(defaultLeadMinutes) >= 0
      ? Math.min(1440, Number(defaultLeadMinutes))
      : 15;

    const alerts = [];
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      const occurrences = expandUpcomingOccurrences(ev, windowStartMs, windowEndMs, { timeZone: tz });
      if (!occurrences.length) continue;

      const hasExplicitAlarms = Boolean(ev.hasAlarm && Array.isArray(ev.reminderList) && ev.reminderList.length > 0);
      const leadList = [];
      if (hasExplicitAlarms) {
        const seen = new Set();
        for (const r of ev.reminderList) {
          const mins = Number(r && r.minutes);
          if (Number.isInteger(mins) && mins >= 0 && mins <= 1440 && !seen.has(mins)) {
            seen.add(mins);
            leadList.push(mins);
          }
        }
      }
      if (!leadList.length) {
        leadList.push(fallbackLead);
      }

      for (const occ of occurrences) {
        for (const leadMin of leadList) {
          let triggerMs;
          let useAllDayAnchor = false;
          if (ev.allDay && !hasExplicitAlarms) {
            const p = getDatePartsInTimeZone(occ.startMs, tz);
            triggerMs = zonedLocalToUtcMs(p.year, p.month, p.day, 9, 0, 0, tz);
            useAllDayAnchor = true;
          } else {
            triggerMs = occ.startMs - leadMin * 60000;
          }
          if (triggerMs > nowMs || (nowMs - triggerMs) > this.fireGraceWindowMs) {
            continue;
          }
          const evId = String(ev.guid || ev.id || ev.title || 'event');
          const key = `${evId}:${occ.startMs}:${useAllDayAnchor ? 'allday' : leadMin}`;
          if (this.notifiedKeys.has(key)) continue;
          this.notifiedKeys.set(key, nowMs);

          const timeRange = ev.allDay
            ? '全天'
            : `${formatTimeInTimeZone(occ.startMs, tz)}–${formatTimeInTimeZone(occ.endMs, tz)}`;
          const leadLabel = useAllDayAnchor
            ? '全天日程'
            : (leadMin === 0 ? '现在开始' : `${leadMin} 分钟后开始`);
          const locSuffix = ev.location ? ` · 📍 ${ev.location}` : '';
          alerts.push({
            kind: 'calendar-reminder',
            guid: String(ev.guid || ev.id || ''),
            title: `日程提醒：${ev.title || '(无标题日程)'}`,
            body: `${leadLabel} · ${timeRange}${locSuffix}`,
            startTime: occ.startMs,
            leadMinutes: useAllDayAnchor ? 0 : leadMin,
            timezone: tz,
          });
        }
      }
    }
    return alerts;
  }

  clearHistory() {
    this.notifiedKeys.clear();
  }
}

module.exports = {
  CalendarReminderScheduler,
  resolveEffectiveTimeZone,
  getDatePartsInTimeZone,
  zonedLocalToUtcMs,
  formatTimeInTimeZone,
  expandUpcomingOccurrences,
};
