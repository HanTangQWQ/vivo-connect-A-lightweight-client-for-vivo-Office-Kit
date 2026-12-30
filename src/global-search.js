'use strict';

const path = require('path');

function tokenizeQuery(query) {
  const raw = String(query || '').trim().toLowerCase();
  if (!raw) return [];
  const seen = new Set();
  const out = [];
  for (const part of raw.split(/\s+/)) {
    const token = part.trim();
    if (!token || seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= 8) break;
  }
  return out;
}

function stripTagsQuick(input) {
  return String(input || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreTextMatch(fields, tokens) {
  if (!Array.isArray(tokens) || tokens.length === 0) return 0;
  const normalized = (Array.isArray(fields) ? fields : []).map((f) => ({
    text: String((f && f.text) || '').toLowerCase(),
    weight: Number((f && f.weight) || 1),
  }));
  let totalScore = 0;
  for (const tok of tokens) {
    let bestTokenScore = 0;
    for (const f of normalized) {
      if (!f.text) continue;
      const idx = f.text.indexOf(tok);
      if (idx === -1) continue;
      let sc = 10 * f.weight;
      if (f.text === tok) sc = 100 * f.weight;
      else if (idx === 0) sc = 45 * f.weight;
      else if (idx <= 6) sc = 24 * f.weight;
      if (sc > bestTokenScore) bestTokenScore = sc;
    }
    if (bestTokenScore === 0) return 0; // AND semantics
    totalScore += bestTokenScore;
  }
  return totalScore;
}

function buildMatchSnippet(text, tokens, maxLen = 90) {
  const clean = stripTagsQuick(text);
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  const lower = clean.toLowerCase();
  let firstIdx = -1;
  for (const tok of Array.isArray(tokens) ? tokens : []) {
    const idx = lower.indexOf(tok);
    if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) {
      firstIdx = idx;
    }
  }
  if (firstIdx <= 0) {
    return `${clean.slice(0, maxLen).trim()}…`;
  }
  const half = Math.max(12, Math.floor(maxLen / 2));
  const start = Math.max(0, firstIdx - Math.floor(half * 0.6));
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

function clampLimit(val, fallback = 12) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(50, Math.round(n)));
}

function searchLocalCaches({
  query = '',
  limit = 12,
  notesManager = null,
  calendarManager = null,
  recorderManager = null,
} = {}) {
  const maxItems = clampLimit(limit, 12);
  const tokens = tokenizeQuery(query);

  const notePool = notesManager && Array.isArray(notesManager.notes) ? notesManager.notes : [];
  const docPool = notesManager && Array.isArray(notesManager.documents) ? notesManager.documents : [];
  const calPool = calendarManager && Array.isArray(calendarManager.events) ? calendarManager.events : [];
  const recPool = recorderManager && typeof recorderManager.getList === 'function' ? recorderManager.getList() : [];

  const cachedCounts = {
    notes: notePool.length,
    docs: docPool.length,
    calendar: calPool.length,
    recorder: recPool.length,
  };

  if (tokens.length === 0) {
    return {
      notes: [],
      docs: [],
      calendar: [],
      recorder: [],
      cachedCounts,
    };
  }

  const sortRanked = (arr) => arr
    .sort((a, b) => (b._score - a._score) || (b._time - a._time))
    .slice(0, maxItems)
    .map(({ _score, _time, ...rest }) => rest);

  const notes = [];
  for (const n of notePool) {
    if (!n || !n.guid) continue;
    const title = String(n.titleText || n.title || '').trim() || '无标题笔记';
    const preview = String(n.previewText || '').trim();
    const contentText = stripTagsQuick(n.content || '');
    const score = scoreTextMatch([
      { text: title, weight: 4 },
      { text: preview, weight: 2 },
      { text: contentText, weight: 1 },
    ], tokens);
    if (!score) continue;
    const snippetSource = preview || contentText;
    const ts = Number(n.updateTime || n.contentUpdateTime || n.createTime || 0);
    notes.push({
      guid: String(n.guid),
      title,
      snippet: buildMatchSnippet(snippetSource, tokens, 90),
      notebookGuid: String(n.noteBookGuid || n.notebookGuid || ''),
      updateTime: ts,
      _score: score,
      _time: ts,
    });
  }

  const docs = [];
  for (const d of docPool) {
    if (!d || !d.guid) continue;
    const fileName = String(d.fileName || d.name || '').trim();
    const docType = String(d.docType || 'other');
    const displayExt = String(d.displayExt || '').trim();
    const score = scoreTextMatch([
      { text: fileName, weight: 4 },
      { text: docType, weight: 1.5 },
      { text: displayExt, weight: 1.5 },
    ], tokens);
    if (!score) continue;
    const ts = Number(d.sortTime || d.updateTime || d.createTime || 0);
    docs.push({
      guid: String(d.guid),
      fileName: fileName || '未命名文档',
      docType,
      displayExt,
      documentSize: Number(d.documentSize || 0),
      sortTime: ts,
      _score: score,
      _time: ts,
    });
  }

  const calendar = [];
  for (const ev of calPool) {
    if (!ev || !ev.guid) continue;
    const title = String(ev.title || '(无标题日程)').trim();
    const location = String(ev.location || '').trim();
    const description = String(ev.description || '').trim();
    const friendlyName = String(ev.friendlyName || '').trim();
    const score = scoreTextMatch([
      { text: title, weight: 4 },
      { text: location, weight: 2 },
      { text: description, weight: 1.5 },
      { text: friendlyName, weight: 1 },
    ], tokens);
    if (!score) continue;
    const ts = Number(ev.dtStart || ev.startTime || ev.dtstart || 0);
    calendar.push({
      guid: String(ev.guid),
      title,
      location,
      snippet: buildMatchSnippet(description || location, tokens, 90),
      startTime: ts,
      friendlyName,
      _score: score,
      _time: ts,
    });
  }

  const recorder = [];
  for (const rec of recPool) {
    if (!rec) continue;
    const title = String(rec.title || rec.fileName || '录音').trim();
    const fileName = String(rec.fileName || '').trim();
    const deviceName = String(rec.deviceName || '').trim();
    const category = String(rec.category || 'record').trim();
    const summaryText = String(rec.summaryText || '').trim();
    const transcriptText = String(rec.transcriptText || '').trim();
    const score = scoreTextMatch([
      { text: title, weight: 4 },
      { text: fileName, weight: 3 },
      { text: summaryText, weight: 2 },
      { text: transcriptText, weight: 1.5 },
      { text: deviceName, weight: 1 },
      { text: category, weight: 1 },
    ], tokens);
    if (!score) continue;
    const ts = Number(rec.modifiedAt || 0);
    recorder.push({
      id: String(rec.id || rec.localId || rec.filePath || `${rec.slot || 'cloud'}:${fileName}`),
      title,
      fileName,
      filePath: String(rec.filePath || ''),
      snippet: buildMatchSnippet(summaryText || transcriptText, tokens, 90),
      category,
      source: String(rec.source || 'device'),
      slot: String(rec.slot || ''),
      deviceName,
      fileSize: Number(rec.fileSize || rec.size || 0),
      modifiedAt: ts,
      _score: score,
      _time: ts,
    });
  }

  return {
    notes: sortRanked(notes),
    docs: sortRanked(docs),
    calendar: sortRanked(calendar),
    recorder: sortRanked(recorder),
    cachedCounts,
  };
}

function getParentPosixPath(fullPath, isDir) {
  const clean = String(fullPath || '').trim().replace(/\\/g, '/');
  if (!clean || clean === '/') return '/';
  const noTrail = clean.length > 1 ? clean.replace(/\/+$/, '') : clean;
  if (isDir) return noTrail || '/';
  const dir = path.posix.dirname(noTrail);
  return dir === '.' ? '/' : dir;
}

function withTimeout(promise, timeoutMs, label) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} 搜索超时 (${timeoutMs}ms)`);
      err.code = 'ETIMEDOUT';
      reject(err);
    }, timeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function resolveConnectedEntries(registry) {
  if (!registry) return [];
  if (typeof registry.entries === 'function') {
    const out = [];
    for (const [slot, conn] of registry.entries()) {
      const isDemo = Boolean(conn && (conn.mode === 'demo' || (conn.deviceInfo && conn.deviceInfo.isDemoDevice)));
      if (conn && conn.status === 'connected' && !isDemo) {
        out.push({ slot: String(slot), conn });
      }
    }
    return out;
  }
  return [];
}

async function performGlobalSearch({
  query = '',
  limit = 12,
  includeDevices = true,
  deviceTimeoutMs = 4500,
  notesManager = null,
  calendarManager = null,
  recorderManager = null,
  registry = null,
  fileManager = null,
  adbManager = null,
  resolveSlotAdbSerial = null,
} = {}) {
  const cleanQuery = String(query || '').trim();
  const maxItems = clampLimit(limit, 12);
  const tokens = tokenizeQuery(cleanQuery);

  const local = searchLocalCaches({
    query: cleanQuery,
    limit: maxItems,
    notesManager,
    calendarManager,
    recorderManager,
  });

  const connectedEntries = resolveConnectedEntries(registry);
  const connectedSlots = connectedEntries.map((e) => e.slot);
  const deviceWarnings = [];
  let files = [];

  if (tokens.length > 0 && includeDevices !== false && fileManager && typeof fileManager.searchFiles === 'function' && connectedEntries.length > 0) {
    const perDeviceLimit = Math.min(maxItems * 2, 40);
    const settled = await Promise.allSettled(
      connectedEntries.map(async ({ slot, conn }) => {
        const adbSerial = typeof resolveSlotAdbSerial === 'function'
          ? resolveSlotAdbSerial(slot, conn)
          : String((conn && conn.serial) || '');
        const label = (conn.deviceInfo && (conn.deviceInfo.mobileDeviceName || conn.deviceInfo.product)) || slot;
        const searchRes = await withTimeout(
          fileManager.searchFiles(conn, cleanQuery, perDeviceLimit, { adbManager, adbSerial }),
          deviceTimeoutMs,
          label
        );
        const rawList = (searchRes && Array.isArray(searchRes.items))
          ? searchRes.items
          : (searchRes && Array.isArray(searchRes.files))
            ? searchRes.files
            : (Array.isArray(searchRes) ? searchRes : []);
        return rawList.map((it) => {
          const itemPath = String((it && (it.savePath || it.path || it.filePath)) || '').trim();
          const name = String((it && (it.fileName || it.name)) || path.posix.basename(itemPath.replace(/\\/g, '/')) || '').trim();
          const isDir = Boolean(it && (it.isDirectory || it.isDir || it.fileType === 1 || it.type === 'dir' || it.type === 'directory'));
          const mtime = Number((it && (it.date || it.mtime || it.modifyTime || it.modifiedTime || it.modifiedAt || it.lastModified)) || 0);
          const size = Number((it && (it.fileSize || it.size)) || 0);
          const score = scoreTextMatch([
            { text: name, weight: 4 },
            { text: itemPath, weight: 1 },
          ], tokens) || 1;
          return {
            slot,
            deviceName: String(label),
            name,
            path: itemPath,
            dirPath: getParentPosixPath(itemPath, isDir),
            isDir,
            size,
            mtime,
            _score: score,
            _time: mtime,
          };
        });
      })
    );

    const mergedFiles = [];
    for (let i = 0; i < settled.length; i += 1) {
      const outcome = settled[i];
      const { slot, conn } = connectedEntries[i];
      if (outcome.status === 'fulfilled') {
        mergedFiles.push(...outcome.value);
      } else {
        const label = (conn.deviceInfo && (conn.deviceInfo.mobileDeviceName || conn.deviceInfo.product)) || slot;
        deviceWarnings.push({
          slot,
          deviceName: String(label),
          error: (outcome.reason && outcome.reason.message) || String(outcome.reason || '搜索失败'),
        });
      }
    }
    files = mergedFiles
      .sort((a, b) => (b._score - a._score) || (b._time - a._time))
      .slice(0, maxItems)
      .map(({ _score, _time, ...rest }) => rest);
  }

  const counts = {
    notes: local.notes.length,
    docs: local.docs.length,
    files: files.length,
    calendar: local.calendar.length,
    recorder: local.recorder.length,
  };
  counts.all = counts.notes + counts.docs + counts.files + counts.calendar + counts.recorder;

  return {
    ok: true,
    query: cleanQuery,
    counts,
    results: {
      notes: local.notes,
      docs: local.docs,
      files,
      calendar: local.calendar,
      recorder: local.recorder,
    },
    meta: {
      cachedCounts: local.cachedCounts,
      connectedSlots,
      deviceWarnings,
    },
  };
}

module.exports = {
  tokenizeQuery,
  scoreTextMatch,
  buildMatchSnippet,
  searchLocalCaches,
  performGlobalSearch,
};
