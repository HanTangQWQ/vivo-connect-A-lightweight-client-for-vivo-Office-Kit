'use strict';

const fs = require('fs');
const path = require('path');

const VALID_CLOSE_BEHAVIORS = new Set(['exit', 'minimize']);
const MAX_WIRELESS_ADB_NOT_FOUND_HINTS = 2;
const VALID_FESTIVAL_THEMES = new Set([
  'auto',
  'spring',
  'lantern',
  'newyear',
  'dragonboat',
  'valentine',
  'midautumn',
  'national',
  'halloween',
  'christmas',
]);

function normalizeFestivalThemeOverride(val, fallback = 'auto') {
  if (val === undefined || val === null) return fallback;
  const cleaned = String(val).trim().toLowerCase();
  return VALID_FESTIVAL_THEMES.has(cleaned) ? cleaned : fallback;
}

function normalizeWirelessAdbNotFoundHintCount(val, fallback = 0) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.floor(n)));
}

function normalizeClipboardImageSyncSlots(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || '').trim();
    if (!key || !/^[A-Za-z0-9_-]{1,32}$/.test(key)) continue;
    if (typeof v !== 'boolean') continue;
    out[key] = v;
    count += 1;
    if (count >= 16) break;
  }
  return out;
}
const VALID_ACCENT_SOURCES = new Set(['manual', 'wallpaper', 'music', 'windows']);
const VALID_MUSIC_ACCENT_MODES = new Set(['cover', 'app']);
const VALID_MUSIC_PILL_TEXT_MODES = new Set(['lyric', 'title']);
const VALID_MUSIC_PILL_STYLES = new Set(['detailed', 'compact']);
const DEFAULT_FONT_SIZE = 14;
const MIN_FONT_SIZE = 12;
const MAX_FONT_SIZE = 20;
const DEFAULT_NOTE_FONT_SIZE = 15;
const MIN_NOTE_FONT_SIZE = 12;
const MAX_NOTE_FONT_SIZE = 28;
const VALID_NOTE_SORT_BY = new Set(['update', 'create']);
const VALID_NOTE_SORT_ORDERS = new Set(['desc', 'asc']);
const DEFAULT_CALENDAR_TIMEZONE = 'auto';
const DEFAULT_CALENDAR_NOTIFY_LEAD_MINUTES = 15;
const VALID_CALENDAR_NOTIFY_LEAD_MINUTES = new Set([0, 5, 10, 15, 30, 60]);

function normalizeCalendarTimezone(val, fallback = DEFAULT_CALENDAR_TIMEZONE) {
  if (val === undefined || val === null) return fallback;
  const cleaned = String(val).trim();
  if (!cleaned || cleaned === 'auto') return 'auto';
  if (cleaned.length > 64) return fallback;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: cleaned });
    return cleaned;
  } catch (_) {
    return fallback;
  }
}

function normalizeCalendarNotifyLeadMinutes(val, fallback = DEFAULT_CALENDAR_NOTIFY_LEAD_MINUTES) {
  const n = Number(val);
  if (!Number.isInteger(n) || !VALID_CALENDAR_NOTIFY_LEAD_MINUTES.has(n)) return fallback;
  return n;
}
const VALID_MIRROR_ENGINES = new Set(['web', 'adb', 'native']);
const VALID_MIRROR_QUALITIES = new Set([0, 1, 2, 3]);
const DEFAULT_MIRROR_ENGINE = 'web';
const DEFAULT_MIRROR_QUALITY = 2;

function normalizeMirrorQuality(val, fallback = DEFAULT_MIRROR_QUALITY) {
  const n = Number(val);
  if (!Number.isInteger(n) || !VALID_MIRROR_QUALITIES.has(n)) return fallback;
  return n;
}
const DEFAULT_MUSIC_PILL_WIDTH = 240;
const MIN_MUSIC_PILL_WIDTH = 160;
const MAX_MUSIC_PILL_WIDTH = 380;
const DEFAULT_MUSIC_PANEL_SCALE = 100;
const MIN_MUSIC_PANEL_SCALE = 80;
const MAX_MUSIC_PANEL_SCALE = 135;
const DEFAULT_MUSIC_STAGE_LYRICS_SCALE = 100;
const MIN_MUSIC_STAGE_LYRICS_SCALE = 70;
const MAX_MUSIC_STAGE_LYRICS_SCALE = 160;
const DEFAULT_MUSIC_STAGE_LYRICS_INSET = 0;
const MIN_MUSIC_STAGE_LYRICS_INSET = 0;
const MAX_MUSIC_STAGE_LYRICS_INSET = 100;
const DEFAULT_MUSIC_STAGE_LYRICS_V_INSET = 0;
const MIN_MUSIC_STAGE_LYRICS_V_INSET = 0;
const MAX_MUSIC_STAGE_LYRICS_V_INSET = 100;
const VALID_MUSIC_STAGE_LYRICS_WRAPS = new Set(['wrap', 'nowrap']);
const VALID_MUSIC_LYRICS_STYLES = new Set(['style1', 'style2']);
const VALID_MUSIC_LYRICS_PROVIDERS = new Set(['auto', 'netease', 'kugou', 'qq', 'lrclib']);
const VALID_MUSIC_RNP_KARAOKE_ANIMS = new Set(['off', 'float', 'slide']);
const DEFAULT_MUSIC_RNP_CURVATURE = 30;
const MIN_MUSIC_RNP_CURVATURE = 10;
const MAX_MUSIC_RNP_CURVATURE = 80;
const DEFAULT_MUSIC_RNP_FONT_SIZE = 51;
const MIN_MUSIC_RNP_FONT_SIZE = 16;
const MAX_MUSIC_RNP_FONT_SIZE = 84;
const DEFAULT_MUSIC_RNP_GAP = 208;
const MIN_MUSIC_RNP_GAP = 0;
const MAX_MUSIC_RNP_GAP = 360;
const DEFAULT_MUSIC_BACKDROP_DIM = 50;
const MIN_MUSIC_BACKDROP_DIM = 0;
const MAX_MUSIC_BACKDROP_DIM = 100;
const DEFAULT_MUSIC_LYRICS_OFFSET_MS = 0;
const MIN_MUSIC_LYRICS_OFFSET_MS = -5000;
const MAX_MUSIC_LYRICS_OFFSET_MS = 5000;

function normalizeMusicLyricsOffsetMs(val, fallback = DEFAULT_MUSIC_LYRICS_OFFSET_MS) {
  const n = clampNumber(val, MIN_MUSIC_LYRICS_OFFSET_MS, MAX_MUSIC_LYRICS_OFFSET_MS, fallback);
  const snapped = Math.round(n / 100) * 100;
  return snapped === 0 ? 0 : snapped;
}
const MIN_MAIN_WINDOW_WIDTH = 1000;
const MAX_MAIN_WINDOW_WIDTH = 7680;
const MIN_MAIN_WINDOW_HEIGHT = 680;
const MAX_MAIN_WINDOW_HEIGHT = 4320;
const DEFAULT_TITLEBAR_SEARCH_WIDTH = 380;
const MIN_TITLEBAR_SEARCH_WIDTH = 220;
const MAX_TITLEBAR_SEARCH_WIDTH = 540;

function normalizeMainWindowDim(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(clampNumber(n, min, max, 0));
}

const VALID_WALLPAPER_MIMES = new Set(['', 'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif']);
const VALID_FONT_MIMES = new Set(['', 'font/ttf', 'font/otf', 'font/woff', 'font/woff2', 'application/font-woff', 'application/font-woff2']);

function normalizeSafeMime(raw, allowedSet) {
  const clean = String(raw || '').split(';')[0].trim().toLowerCase();
  if (clean === 'image/jpg' && allowedSet.has('image/jpeg')) return 'image/jpeg';
  return allowedSet.has(clean) ? clean : '';
}

function normalizeFontFamily(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[{};<>\\"\r\n]/g, '').trim().slice(0, 120);
  return cleaned;
}

function normalizeFontDisplayName(raw) {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 80);
}
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const DEFAULT_CACHE_MAX_AGE_DAYS = 7;
const VALID_CACHE_MAX_AGE_DAYS = new Set([0, 1, 3, 7, 14, 30]);
const DEFAULT_CACHE_MAX_SIZE_MB = 500;
const VALID_CACHE_MAX_SIZE_MB = new Set([0, 200, 500, 1024, 2048]);

function normalizeCacheMaxAgeDays(val, fallback = DEFAULT_CACHE_MAX_AGE_DAYS) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return fallback;
  const n = Number(val);
  if (!Number.isInteger(n) || !VALID_CACHE_MAX_AGE_DAYS.has(n)) return fallback;
  return n;
}

function normalizeCacheMaxSizeMb(val, fallback = DEFAULT_CACHE_MAX_SIZE_MB) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return fallback;
  const n = Number(val);
  if (!Number.isInteger(n) || !VALID_CACHE_MAX_SIZE_MB.has(n)) return fallback;
  return n;
}

const DEFAULT_SIDEBAR_VISIBLE = Object.freeze({
  devices: true,
  notes: true,
  docs: true,
  album: true,
  calendar: true,
  recorder: true,
  connect: true,
  relay: true,
  camera: true,
  earbuds: true,
  stylus: true,
  logs: false,
  clouddisk: true,
  findphone: true,
  remotepc: true,
  extras: true,
});

const SIDEBAR_ORDER_VERSION = 2;

const DEFAULT_SIDEBAR_ORDER = Object.freeze({
  groups: Object.freeze(['devices', 'apps', 'tools', 'cloud', 'other']),
  items: Object.freeze({
    devices: Object.freeze(['devices']),
    apps: Object.freeze(['notes', 'docs', 'album', 'calendar', 'recorder']),
    tools: Object.freeze(['connect', 'relay', 'camera', 'earbuds', 'stylus', 'logs']),
    cloud: Object.freeze(['clouddisk', 'findphone', 'remotepc']),
    other: Object.freeze(['extras']),
  }),
});

function placeStylusWithEarbuds(toolsList) {
  const withoutStylus = toolsList.filter((k) => k !== 'stylus');
  const earbudsIdx = withoutStylus.indexOf('earbuds');
  if (earbudsIdx >= 0) {
    withoutStylus.splice(earbudsIdx + 1, 0, 'stylus');
    return withoutStylus;
  }
  const logsIdx = withoutStylus.indexOf('logs');
  if (logsIdx >= 0) {
    withoutStylus.splice(logsIdx, 0, 'stylus');
    return withoutStylus;
  }
  withoutStylus.push('stylus');
  return withoutStylus;
}

function normalizeOrderedList(input, defaults) {
  const valid = new Set(defaults);
  const out = [];
  if (Array.isArray(input)) {
    for (const k of input) {
      if (typeof k === 'string' && valid.has(k) && !out.includes(k)) {
        out.push(k);
      }
    }
  }
  for (const k of defaults) {
    if (!out.includes(k)) out.push(k);
  }
  return out;
}

function normalizeSidebarOrder(raw, { migrateLegacyStylus = false } = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const srcItems = src.items && typeof src.items === 'object' ? src.items : {};
  const groups = normalizeOrderedList(src.groups, DEFAULT_SIDEBAR_ORDER.groups);
  const items = {};
  for (const g of DEFAULT_SIDEBAR_ORDER.groups) {
    if (g === 'tools') {
      const hadExplicitStylus = Array.isArray(srcItems.tools) && srcItems.tools.includes('stylus');
      let tools = normalizeOrderedList(srcItems.tools, DEFAULT_SIDEBAR_ORDER.items.tools);
      if (
        !hadExplicitStylus
        || (migrateLegacyStylus && tools.length >= 2 && tools[tools.length - 1] === 'stylus' && tools[tools.length - 2] === 'logs')
      ) {
        tools = placeStylusWithEarbuds(tools);
      }
      items.tools = tools;
    } else {
      items[g] = normalizeOrderedList(srcItems[g], DEFAULT_SIDEBAR_ORDER.items[g]);
    }
  }
  return { groups, items };
}

function cloneSidebarOrder(order) {
  const norm = normalizeSidebarOrder(order);
  const items = {};
  for (const g of DEFAULT_SIDEBAR_ORDER.groups) {
    items[g] = [...norm.items[g]];
  }
  return { groups: [...norm.groups], items };
}

function normalizeSidebarVisible(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const [k, defVal] of Object.entries(DEFAULT_SIDEBAR_VISIBLE)) {
    out[k] = src[k] !== undefined ? Boolean(src[k]) : defVal;
  }
  return out;
}

function clampNumber(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeHex(val, fallback = '') {
  const s = String(val || '').trim();
  if (!HEX_COLOR_RE.test(s)) return fallback;
  return s.toLowerCase();
}

function normalizePalette(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    const h = normalizeHex(item, '');
    if (h && !out.includes(h)) out.push(h);
    if (out.length >= 5) break;
  }
  return out;
}

function normalizeWallpaperPreset(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const file = typeof raw.file === 'string' && raw.file.trim()
    ? path.basename(raw.file.trim())
    : '';
  if (!file) return null;
  return {
    file,
    mime: typeof raw.mime === 'string' ? raw.mime.trim() : '',
    blur: Math.round(clampNumber(raw.blur, 0, 40, 12)),
    brightness: Math.round(clampNumber(raw.brightness, 20, 140, 75)),
    opacity: Math.round(clampNumber(raw.opacity, 25, 90, 50)),
    accent: normalizeHex(raw.accent, ''),
    palette: normalizePalette(raw.palette),
    useWallpaperAccent: Boolean(raw.useWallpaperAccent),
  };
}

function cloneWallpaperPreset(preset) {
  const norm = normalizeWallpaperPreset(preset);
  if (!norm) return null;
  return {
    ...norm,
    palette: [...norm.palette],
  };
}

function normalizePrefs(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const wallpaperFile = typeof obj.wallpaperFile === 'string' && obj.wallpaperFile.trim()
    ? path.basename(obj.wallpaperFile.trim())
    : '';
  const customFontFile = typeof obj.customFontFile === 'string' && obj.customFontFile.trim()
    ? path.basename(obj.customFontFile.trim())
    : '';
  let fontFamily = normalizeFontFamily(obj.fontFamily);
  if (fontFamily === 'custom' && !customFontFile) fontFamily = '';
  const hasSavedOrder = Boolean(obj.sidebarOrder && typeof obj.sidebarOrder === 'object');
  const rawOrderVer = Number(obj.sidebarOrderVersion);
  const incomingOrderVer = Number.isFinite(rawOrderVer) && rawOrderVer >= 1
    ? Math.floor(rawOrderVer)
    : (hasSavedOrder ? 1 : SIDEBAR_ORDER_VERSION);
  const sidebarOrder = normalizeSidebarOrder(obj.sidebarOrder, {
    migrateLegacyStylus: incomingOrderVer < SIDEBAR_ORDER_VERSION,
  });
  return {
    closeBehavior: VALID_CLOSE_BEHAVIORS.has(obj.closeBehavior) ? obj.closeBehavior : 'exit',
    mirrorAlwaysOnTop: Boolean(obj.mirrorAlwaysOnTop),
    mirrorScreenPrivacy: Boolean(obj.mirrorScreenPrivacy),
    autoMirrorOnConnect: Boolean(obj.autoMirrorOnConnect),
    defaultMirrorEngine: VALID_MIRROR_ENGINES.has(obj.defaultMirrorEngine) ? obj.defaultMirrorEngine : DEFAULT_MIRROR_ENGINE,
    defaultMirrorQuality: normalizeMirrorQuality(obj.defaultMirrorQuality, DEFAULT_MIRROR_QUALITY),
    cameraAutoPreviewOnStart: obj.cameraAutoPreviewOnStart !== false,
    largeFileWarnEnabled: obj.largeFileWarnEnabled !== false,
    autoCleanCacheOnExit: Boolean(obj.autoCleanCacheOnExit),
    autoCleanCacheMaxAgeDays: normalizeCacheMaxAgeDays(obj.autoCleanCacheMaxAgeDays, DEFAULT_CACHE_MAX_AGE_DAYS),
    autoCleanCacheMaxSizeMb: normalizeCacheMaxSizeMb(obj.autoCleanCacheMaxSizeMb, DEFAULT_CACHE_MAX_SIZE_MB),
    autoCheckUpdate: obj.autoCheckUpdate !== false,
    onboardingCompleted: Boolean(obj.onboardingCompleted),
    autoLaunch: Boolean(obj.autoLaunch),
    autoLaunchMinimized: Boolean(obj.autoLaunchMinimized),
    autoWirelessAdb: obj.autoWirelessAdb !== false,
    wirelessAdbNotFoundHintCount: normalizeWirelessAdbNotFoundHintCount(obj.wirelessAdbNotFoundHintCount, 0),
    autoClipboardSync: obj.autoClipboardSync !== false,
    clipboardImageSync: obj.clipboardImageSync !== false,
    clipboardImageSyncSlots: normalizeClipboardImageSyncSlots(obj.clipboardImageSyncSlots),
    demoMode: Boolean(obj.demoMode),
    animationsEnabled: obj.animationsEnabled !== false,
    touchGlowEnabled: obj.touchGlowEnabled !== false,
    gpuAccelerationDisabled: Boolean(obj.gpuAccelerationDisabled),
    festivalThemeEnabled: obj.festivalThemeEnabled !== false,
    festivalThemeOverride: normalizeFestivalThemeOverride(obj.festivalThemeOverride, 'auto'),
    musicAccentMode: VALID_MUSIC_ACCENT_MODES.has(obj.musicAccentMode) ? obj.musicAccentMode : 'cover',
    musicPillTextMode: VALID_MUSIC_PILL_TEXT_MODES.has(obj.musicPillTextMode) ? obj.musicPillTextMode : 'lyric',
    musicPillStyle: VALID_MUSIC_PILL_STYLES.has(obj.musicPillStyle) ? obj.musicPillStyle : 'detailed',
    musicStageLyricsEnabled: obj.musicStageLyricsEnabled !== false,
    musicWordLyricsEnabled: obj.musicWordLyricsEnabled !== false,
    musicRealtimeVisualizer: obj.musicRealtimeVisualizer !== false,
    musicPillWidth: Math.round(clampNumber(obj.musicPillWidth, MIN_MUSIC_PILL_WIDTH, MAX_MUSIC_PILL_WIDTH, DEFAULT_MUSIC_PILL_WIDTH)),
    musicPanelScale: Math.round(clampNumber(obj.musicPanelScale, MIN_MUSIC_PANEL_SCALE, MAX_MUSIC_PANEL_SCALE, DEFAULT_MUSIC_PANEL_SCALE)),
    musicStageLyricsScale: Math.round(clampNumber(obj.musicStageLyricsScale, MIN_MUSIC_STAGE_LYRICS_SCALE, MAX_MUSIC_STAGE_LYRICS_SCALE, DEFAULT_MUSIC_STAGE_LYRICS_SCALE)),
    musicStageLyricsInset: Math.round(clampNumber(obj.musicStageLyricsInset, MIN_MUSIC_STAGE_LYRICS_INSET, MAX_MUSIC_STAGE_LYRICS_INSET, DEFAULT_MUSIC_STAGE_LYRICS_INSET)),
    musicStageLyricsVInset: Math.round(clampNumber(obj.musicStageLyricsVInset, MIN_MUSIC_STAGE_LYRICS_V_INSET, MAX_MUSIC_STAGE_LYRICS_V_INSET, DEFAULT_MUSIC_STAGE_LYRICS_V_INSET)),
    musicStageLyricsWrap: VALID_MUSIC_STAGE_LYRICS_WRAPS.has(obj.musicStageLyricsWrap) ? obj.musicStageLyricsWrap : 'wrap',
    musicLyricsStyle: VALID_MUSIC_LYRICS_STYLES.has(obj.musicLyricsStyle) ? obj.musicLyricsStyle : 'style1',
    musicRnpZoom: obj.musicRnpZoom !== false,
    musicRnpRotate: obj.musicRnpRotate !== false,
    musicRnpCurvature: Math.round(clampNumber(obj.musicRnpCurvature, MIN_MUSIC_RNP_CURVATURE, MAX_MUSIC_RNP_CURVATURE, DEFAULT_MUSIC_RNP_CURVATURE)),
    musicRnpKaraokeAnim: VALID_MUSIC_RNP_KARAOKE_ANIMS.has(obj.musicRnpKaraokeAnim) ? obj.musicRnpKaraokeAnim : 'float',
    musicRnpStagger: obj.musicRnpStagger !== false,
    musicRnpFontSize: Math.round(clampNumber(obj.musicRnpFontSize, MIN_MUSIC_RNP_FONT_SIZE, MAX_MUSIC_RNP_FONT_SIZE, DEFAULT_MUSIC_RNP_FONT_SIZE)),
    musicRnpGap: Math.round(clampNumber(obj.musicRnpGap, MIN_MUSIC_RNP_GAP, MAX_MUSIC_RNP_GAP, DEFAULT_MUSIC_RNP_GAP)),
    musicBackdropDim: Math.round(clampNumber(obj.musicBackdropDim, MIN_MUSIC_BACKDROP_DIM, MAX_MUSIC_BACKDROP_DIM, DEFAULT_MUSIC_BACKDROP_DIM)),
    musicLyricsOffsetMs: normalizeMusicLyricsOffsetMs(obj.musicLyricsOffsetMs, DEFAULT_MUSIC_LYRICS_OFFSET_MS),
    musicLyricsProvider: VALID_MUSIC_LYRICS_PROVIDERS.has(obj.musicLyricsProvider) ? obj.musicLyricsProvider : 'auto',
    mainWindowWidth: normalizeMainWindowDim(obj.mainWindowWidth, MIN_MAIN_WINDOW_WIDTH, MAX_MAIN_WINDOW_WIDTH),
    mainWindowHeight: normalizeMainWindowDim(obj.mainWindowHeight, MIN_MAIN_WINDOW_HEIGHT, MAX_MAIN_WINDOW_HEIGHT),
    mainWindowMaximized: Boolean(obj.mainWindowMaximized),
    mainWindowAlwaysOnTop: Boolean(obj.mainWindowAlwaysOnTop),
    titlebarSearchVisible: obj.titlebarSearchVisible !== false,
    titlebarSearchWidth: Math.round(clampNumber(obj.titlebarSearchWidth, MIN_TITLEBAR_SEARCH_WIDTH, MAX_TITLEBAR_SEARCH_WIDTH, DEFAULT_TITLEBAR_SEARCH_WIDTH)),
    titlebarAiVisible: obj.titlebarAiVisible !== false,
    titlebarMusicVisible: obj.titlebarMusicVisible !== false,
    sidebarVisible: normalizeSidebarVisible(obj.sidebarVisible),
    sidebarOrder,
    sidebarOrderVersion: SIDEBAR_ORDER_VERSION,
    wallpaperEnabled: Boolean(obj.wallpaperEnabled && wallpaperFile),
    wallpaperFile,
    wallpaperMime: typeof obj.wallpaperMime === 'string' ? obj.wallpaperMime.trim() : '',
    wallpaperBlur: Math.round(clampNumber(obj.wallpaperBlur, 0, 40, 12)),
    wallpaperBrightness: Math.round(clampNumber(obj.wallpaperBrightness, 20, 140, 75)),
    wallpaperOpacity: Math.round(clampNumber(obj.wallpaperOpacity, 25, 90, 50)),
    accentSource: VALID_ACCENT_SOURCES.has(obj.accentSource) ? obj.accentSource : 'manual',
    manualAccent: normalizeHex(obj.manualAccent, ''),
    wallpaperAccent: normalizeHex(obj.wallpaperAccent, ''),
    wallpaperPalette: normalizePalette(obj.wallpaperPalette),
    wallpaperPreset: normalizeWallpaperPreset(obj.wallpaperPreset),
    fontFamily,
    fontSize: Math.round(clampNumber(obj.fontSize, MIN_FONT_SIZE, MAX_FONT_SIZE, DEFAULT_FONT_SIZE)),
    noteFontSize: Math.round(clampNumber(obj.noteFontSize, MIN_NOTE_FONT_SIZE, MAX_NOTE_FONT_SIZE, DEFAULT_NOTE_FONT_SIZE)),
    noteSortBy: VALID_NOTE_SORT_BY.has(obj.noteSortBy) ? obj.noteSortBy : 'update',
    noteSortOrder: VALID_NOTE_SORT_ORDERS.has(obj.noteSortOrder) ? obj.noteSortOrder : 'desc',
    calendarTimezone: normalizeCalendarTimezone(obj.calendarTimezone, DEFAULT_CALENDAR_TIMEZONE),
    calendarNotifyEnabled: obj.calendarNotifyEnabled !== false,
    calendarNotifyLeadMinutes: normalizeCalendarNotifyLeadMinutes(obj.calendarNotifyLeadMinutes, DEFAULT_CALENDAR_NOTIFY_LEAD_MINUTES),
    customFontFile,
    customFontName: normalizeFontDisplayName(obj.customFontName),
    customFontMime: typeof obj.customFontMime === 'string' ? obj.customFontMime.trim() : '',
  };
}

/**
 * Persistent store for desktop preferences shared between Electron main and renderer.
 */
class AppPrefsStore {
  constructor({ configPath = '' } = {}) {
    this.configPath = configPath || '';
    this.prefs = this._load();
  }

  _load() {
    if (!this.configPath) return normalizePrefs({});
    try {
      if (!fs.existsSync(this.configPath)) return normalizePrefs({});
      const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      const migrated = normalizePrefs(parsed);
      const rawVer = Number(parsed && parsed.sidebarOrderVersion) || 0;
      const oldTools = parsed && parsed.sidebarOrder && parsed.sidebarOrder.items && Array.isArray(parsed.sidebarOrder.items.tools)
        ? parsed.sidebarOrder.items.tools
        : null;
      const newTools = migrated.sidebarOrder && migrated.sidebarOrder.items ? migrated.sidebarOrder.items.tools : null;
      const toolsChanged = Boolean(
        oldTools && newTools
        && (oldTools.length !== newTools.length || oldTools.some((k, i) => k !== newTools[i]))
      );
      if (rawVer < SIDEBAR_ORDER_VERSION && toolsChanged) {
        try {
          this.prefs = migrated;
          this._save();
        } catch (_) {}
      }
      return migrated;
    } catch (_) {
      return normalizePrefs({});
    }
  }

  _save() {
    if (!this.configPath) return;
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(this.configPath, JSON.stringify(this.prefs, null, 2), 'utf8');
  }

  get() {
    return {
      ...this.prefs,
      wallpaperPalette: [...(this.prefs.wallpaperPalette || [])],
      wallpaperPreset: cloneWallpaperPreset(this.prefs.wallpaperPreset),
      sidebarVisible: { ...(this.prefs.sidebarVisible || DEFAULT_SIDEBAR_VISIBLE) },
      sidebarOrder: cloneSidebarOrder(this.prefs.sidebarOrder),
      clipboardImageSyncSlots: { ...(this.prefs.clipboardImageSyncSlots || {}) },
    };
  }

  update(patch) {
    const src = patch && typeof patch === 'object' ? patch : {};
    const prev = this.prefs;
    const wasEnabled = Boolean(prev.wallpaperEnabled && prev.wallpaperFile);
    const clearingWallpaper = src.wallpaperFile === '' || src.wallpaperPreset === null;
    const next = {
      ...prev,
      wallpaperPalette: [...(prev.wallpaperPalette || [])],
      wallpaperPreset: cloneWallpaperPreset(prev.wallpaperPreset),
    };
    if (src.closeBehavior !== undefined && VALID_CLOSE_BEHAVIORS.has(src.closeBehavior)) {
      next.closeBehavior = src.closeBehavior;
    }
    if (src.mirrorAlwaysOnTop !== undefined) {
      next.mirrorAlwaysOnTop = Boolean(src.mirrorAlwaysOnTop);
    }
    if (src.mirrorScreenPrivacy !== undefined) {
      next.mirrorScreenPrivacy = Boolean(src.mirrorScreenPrivacy);
    }
    if (src.autoMirrorOnConnect !== undefined) {
      next.autoMirrorOnConnect = Boolean(src.autoMirrorOnConnect);
    }
    if (src.defaultMirrorEngine !== undefined && VALID_MIRROR_ENGINES.has(src.defaultMirrorEngine)) {
      next.defaultMirrorEngine = src.defaultMirrorEngine;
    }
    if (src.defaultMirrorQuality !== undefined) {
      next.defaultMirrorQuality = normalizeMirrorQuality(src.defaultMirrorQuality, next.defaultMirrorQuality);
    }
    if (src.cameraAutoPreviewOnStart !== undefined) {
      next.cameraAutoPreviewOnStart = Boolean(src.cameraAutoPreviewOnStart);
    }
    if (src.largeFileWarnEnabled !== undefined) {
      next.largeFileWarnEnabled = Boolean(src.largeFileWarnEnabled);
    }
    if (src.autoCleanCacheOnExit !== undefined) {
      next.autoCleanCacheOnExit = Boolean(src.autoCleanCacheOnExit);
    }
    if (src.autoCleanCacheMaxAgeDays !== undefined) {
      next.autoCleanCacheMaxAgeDays = normalizeCacheMaxAgeDays(src.autoCleanCacheMaxAgeDays, next.autoCleanCacheMaxAgeDays);
    }
    if (src.autoCleanCacheMaxSizeMb !== undefined) {
      next.autoCleanCacheMaxSizeMb = normalizeCacheMaxSizeMb(src.autoCleanCacheMaxSizeMb, next.autoCleanCacheMaxSizeMb);
    }
    if (src.autoCheckUpdate !== undefined) {
      next.autoCheckUpdate = Boolean(src.autoCheckUpdate);
    }
    if (src.onboardingCompleted !== undefined) {
      next.onboardingCompleted = Boolean(src.onboardingCompleted);
    }
    if (src.autoLaunch !== undefined) {
      next.autoLaunch = Boolean(src.autoLaunch);
    }
    if (src.autoLaunchMinimized !== undefined) {
      next.autoLaunchMinimized = Boolean(src.autoLaunchMinimized);
    }
    if (src.autoWirelessAdb !== undefined) {
      next.autoWirelessAdb = Boolean(src.autoWirelessAdb);
    }
    if (src.wirelessAdbNotFoundHintCount !== undefined) {
      next.wirelessAdbNotFoundHintCount = normalizeWirelessAdbNotFoundHintCount(src.wirelessAdbNotFoundHintCount, next.wirelessAdbNotFoundHintCount);
    }
    if (src.autoClipboardSync !== undefined) {
      next.autoClipboardSync = Boolean(src.autoClipboardSync);
    }
    if (src.clipboardImageSync !== undefined) {
      next.clipboardImageSync = Boolean(src.clipboardImageSync);
    }
    if (src.clipboardImageSyncSlots !== undefined) {
      const normalizedSlots = normalizeClipboardImageSyncSlots(src.clipboardImageSyncSlots);
      const isExplicitGlobalReset = src.clipboardImageSync !== undefined && Object.keys(normalizedSlots).length === 0;
      next.clipboardImageSyncSlots = isExplicitGlobalReset
        ? {}
        : { ...(prev.clipboardImageSyncSlots || {}), ...normalizedSlots };
    }
    if (src.demoMode !== undefined) {
      next.demoMode = Boolean(src.demoMode);
    }
    if (src.animationsEnabled !== undefined) {
      next.animationsEnabled = Boolean(src.animationsEnabled);
    }
    if (src.touchGlowEnabled !== undefined) {
      next.touchGlowEnabled = Boolean(src.touchGlowEnabled);
    }
    if (src.gpuAccelerationDisabled !== undefined) {
      next.gpuAccelerationDisabled = Boolean(src.gpuAccelerationDisabled);
    }
    if (src.festivalThemeEnabled !== undefined) {
      next.festivalThemeEnabled = Boolean(src.festivalThemeEnabled);
    }
    if (src.festivalThemeOverride !== undefined) {
      next.festivalThemeOverride = normalizeFestivalThemeOverride(src.festivalThemeOverride, next.festivalThemeOverride);
    }
    if (src.musicAccentMode !== undefined && VALID_MUSIC_ACCENT_MODES.has(src.musicAccentMode)) {
      next.musicAccentMode = src.musicAccentMode;
    }
    if (src.musicPillTextMode !== undefined && VALID_MUSIC_PILL_TEXT_MODES.has(src.musicPillTextMode)) {
      next.musicPillTextMode = src.musicPillTextMode;
    }
    if (src.musicPillStyle !== undefined && VALID_MUSIC_PILL_STYLES.has(src.musicPillStyle)) {
      next.musicPillStyle = src.musicPillStyle;
    }
    if (src.musicStageLyricsEnabled !== undefined) {
      next.musicStageLyricsEnabled = Boolean(src.musicStageLyricsEnabled);
    }
    if (src.musicWordLyricsEnabled !== undefined) {
      next.musicWordLyricsEnabled = Boolean(src.musicWordLyricsEnabled);
    }
    if (src.musicLyricsProvider !== undefined && VALID_MUSIC_LYRICS_PROVIDERS.has(src.musicLyricsProvider)) {
      next.musicLyricsProvider = src.musicLyricsProvider;
    }
    if (src.musicRealtimeVisualizer !== undefined) {
      next.musicRealtimeVisualizer = Boolean(src.musicRealtimeVisualizer);
    }
    if (src.sidebarVisible && typeof src.sidebarVisible === 'object') {
      next.sidebarVisible = normalizeSidebarVisible({
        ...(prev.sidebarVisible || DEFAULT_SIDEBAR_VISIBLE),
        ...src.sidebarVisible,
      });
    }
    if (src.sidebarOrder && typeof src.sidebarOrder === 'object') {
      const curOrder = cloneSidebarOrder(prev.sidebarOrder);
      const mergedItems = { ...curOrder.items };
      if (src.sidebarOrder.items && typeof src.sidebarOrder.items === 'object') {
        for (const g of DEFAULT_SIDEBAR_ORDER.groups) {
          if (src.sidebarOrder.items[g] !== undefined) {
            mergedItems[g] = src.sidebarOrder.items[g];
          }
        }
      }
      next.sidebarOrder = normalizeSidebarOrder({
        groups: src.sidebarOrder.groups !== undefined ? src.sidebarOrder.groups : curOrder.groups,
        items: mergedItems,
      });
      next.sidebarOrderVersion = SIDEBAR_ORDER_VERSION;
    }
    if (next.sidebarOrderVersion !== SIDEBAR_ORDER_VERSION) {
      next.sidebarOrderVersion = SIDEBAR_ORDER_VERSION;
    }
    if (src.wallpaperPreset !== undefined) {
      next.wallpaperPreset = src.wallpaperPreset === null ? null : normalizeWallpaperPreset(src.wallpaperPreset);
    }
    if (src.wallpaperFile !== undefined) {
      next.wallpaperFile = typeof src.wallpaperFile === 'string' && src.wallpaperFile.trim()
        ? path.basename(src.wallpaperFile.trim())
        : '';
    }
    if (src.wallpaperMime !== undefined) {
      next.wallpaperMime = normalizeSafeMime(src.wallpaperMime, VALID_WALLPAPER_MIMES);
    }
    if (src.wallpaperEnabled !== undefined) {
      next.wallpaperEnabled = Boolean(src.wallpaperEnabled);
    }
    if (src.wallpaperBlur !== undefined) {
      next.wallpaperBlur = Math.round(clampNumber(src.wallpaperBlur, 0, 40, next.wallpaperBlur));
    }
    if (src.wallpaperBrightness !== undefined) {
      next.wallpaperBrightness = Math.round(clampNumber(src.wallpaperBrightness, 20, 140, next.wallpaperBrightness));
    }
    if (src.wallpaperOpacity !== undefined) {
      next.wallpaperOpacity = Math.round(clampNumber(src.wallpaperOpacity, 25, 90, next.wallpaperOpacity));
    }
    if (src.accentSource !== undefined && VALID_ACCENT_SOURCES.has(src.accentSource)) {
      next.accentSource = src.accentSource;
    }
    if (src.manualAccent !== undefined) {
      next.manualAccent = normalizeHex(src.manualAccent, '');
    }
    if (src.wallpaperAccent !== undefined) {
      next.wallpaperAccent = normalizeHex(src.wallpaperAccent, '');
    }
    if (src.wallpaperPalette !== undefined) {
      next.wallpaperPalette = normalizePalette(src.wallpaperPalette);
    }
    if (src.customFontFile !== undefined) {
      next.customFontFile = typeof src.customFontFile === 'string' && src.customFontFile.trim()
        ? path.basename(src.customFontFile.trim())
        : '';
      if (next.customFontFile === '') {
        next.customFontName = '';
        next.customFontMime = '';
        if (next.fontFamily === 'custom') next.fontFamily = '';
      }
    }
    if (src.customFontName !== undefined && next.customFontFile !== '') {
      next.customFontName = normalizeFontDisplayName(src.customFontName);
    }
    if (src.customFontMime !== undefined && next.customFontFile !== '') {
      next.customFontMime = normalizeSafeMime(src.customFontMime, VALID_FONT_MIMES);
    }
    if (src.fontFamily !== undefined) {
      next.fontFamily = normalizeFontFamily(src.fontFamily);
      if (next.fontFamily === 'custom' && !next.customFontFile) next.fontFamily = '';
    }
    if (src.fontSize !== undefined) {
      next.fontSize = Math.round(clampNumber(src.fontSize, MIN_FONT_SIZE, MAX_FONT_SIZE, next.fontSize));
    }
    if (src.noteFontSize !== undefined) {
      next.noteFontSize = Math.round(clampNumber(src.noteFontSize, MIN_NOTE_FONT_SIZE, MAX_NOTE_FONT_SIZE, next.noteFontSize));
    }
    if (src.noteSortBy !== undefined && VALID_NOTE_SORT_BY.has(src.noteSortBy)) {
      next.noteSortBy = src.noteSortBy;
    }
    if (src.noteSortOrder !== undefined && VALID_NOTE_SORT_ORDERS.has(src.noteSortOrder)) {
      next.noteSortOrder = src.noteSortOrder;
    }
    if (src.calendarTimezone !== undefined) {
      next.calendarTimezone = normalizeCalendarTimezone(src.calendarTimezone, next.calendarTimezone);
    }
    if (src.calendarNotifyEnabled !== undefined) {
      next.calendarNotifyEnabled = Boolean(src.calendarNotifyEnabled);
    }
    if (src.calendarNotifyLeadMinutes !== undefined) {
      next.calendarNotifyLeadMinutes = normalizeCalendarNotifyLeadMinutes(src.calendarNotifyLeadMinutes, next.calendarNotifyLeadMinutes);
    }
    if (src.musicPillWidth !== undefined) {
      next.musicPillWidth = Math.round(clampNumber(src.musicPillWidth, MIN_MUSIC_PILL_WIDTH, MAX_MUSIC_PILL_WIDTH, next.musicPillWidth));
    }
    if (src.musicPanelScale !== undefined) {
      next.musicPanelScale = Math.round(clampNumber(src.musicPanelScale, MIN_MUSIC_PANEL_SCALE, MAX_MUSIC_PANEL_SCALE, next.musicPanelScale));
    }
    if (src.musicStageLyricsScale !== undefined) {
      next.musicStageLyricsScale = Math.round(clampNumber(src.musicStageLyricsScale, MIN_MUSIC_STAGE_LYRICS_SCALE, MAX_MUSIC_STAGE_LYRICS_SCALE, next.musicStageLyricsScale));
    }
    if (src.musicStageLyricsInset !== undefined) {
      next.musicStageLyricsInset = Math.round(clampNumber(src.musicStageLyricsInset, MIN_MUSIC_STAGE_LYRICS_INSET, MAX_MUSIC_STAGE_LYRICS_INSET, next.musicStageLyricsInset));
    }
    if (src.musicStageLyricsVInset !== undefined) {
      next.musicStageLyricsVInset = Math.round(clampNumber(src.musicStageLyricsVInset, MIN_MUSIC_STAGE_LYRICS_V_INSET, MAX_MUSIC_STAGE_LYRICS_V_INSET, next.musicStageLyricsVInset));
    }
    if (src.musicStageLyricsWrap !== undefined && VALID_MUSIC_STAGE_LYRICS_WRAPS.has(src.musicStageLyricsWrap)) {
      next.musicStageLyricsWrap = src.musicStageLyricsWrap;
    }
    if (src.musicLyricsStyle !== undefined && VALID_MUSIC_LYRICS_STYLES.has(src.musicLyricsStyle)) {
      next.musicLyricsStyle = src.musicLyricsStyle;
    }
    if (src.musicRnpZoom !== undefined) {
      next.musicRnpZoom = Boolean(src.musicRnpZoom);
    }
    if (src.musicRnpRotate !== undefined) {
      next.musicRnpRotate = Boolean(src.musicRnpRotate);
    }
    if (src.musicRnpCurvature !== undefined) {
      next.musicRnpCurvature = Math.round(clampNumber(src.musicRnpCurvature, MIN_MUSIC_RNP_CURVATURE, MAX_MUSIC_RNP_CURVATURE, next.musicRnpCurvature));
    }
    if (src.musicRnpKaraokeAnim !== undefined && VALID_MUSIC_RNP_KARAOKE_ANIMS.has(src.musicRnpKaraokeAnim)) {
      next.musicRnpKaraokeAnim = src.musicRnpKaraokeAnim;
    }
    if (src.musicRnpStagger !== undefined) {
      next.musicRnpStagger = Boolean(src.musicRnpStagger);
    }
    if (src.musicRnpFontSize !== undefined) {
      next.musicRnpFontSize = Math.round(clampNumber(src.musicRnpFontSize, MIN_MUSIC_RNP_FONT_SIZE, MAX_MUSIC_RNP_FONT_SIZE, next.musicRnpFontSize));
    }
    if (src.musicRnpGap !== undefined) {
      next.musicRnpGap = Math.round(clampNumber(src.musicRnpGap, MIN_MUSIC_RNP_GAP, MAX_MUSIC_RNP_GAP, next.musicRnpGap));
    }
    if (src.musicBackdropDim !== undefined) {
      next.musicBackdropDim = Math.round(clampNumber(src.musicBackdropDim, MIN_MUSIC_BACKDROP_DIM, MAX_MUSIC_BACKDROP_DIM, next.musicBackdropDim));
    }
    if (src.musicLyricsOffsetMs !== undefined) {
      next.musicLyricsOffsetMs = normalizeMusicLyricsOffsetMs(src.musicLyricsOffsetMs, next.musicLyricsOffsetMs);
    }
    if (src.mainWindowWidth !== undefined) {
      next.mainWindowWidth = normalizeMainWindowDim(src.mainWindowWidth, MIN_MAIN_WINDOW_WIDTH, MAX_MAIN_WINDOW_WIDTH);
    }
    if (src.mainWindowHeight !== undefined) {
      next.mainWindowHeight = normalizeMainWindowDim(src.mainWindowHeight, MIN_MAIN_WINDOW_HEIGHT, MAX_MAIN_WINDOW_HEIGHT);
    }
    if (src.mainWindowMaximized !== undefined) {
      next.mainWindowMaximized = Boolean(src.mainWindowMaximized);
    }
    if (src.mainWindowAlwaysOnTop !== undefined) {
      next.mainWindowAlwaysOnTop = Boolean(src.mainWindowAlwaysOnTop);
    }
    if (src.titlebarSearchVisible !== undefined) {
      next.titlebarSearchVisible = Boolean(src.titlebarSearchVisible);
    }
    if (src.titlebarSearchWidth !== undefined) {
      next.titlebarSearchWidth = Math.round(clampNumber(src.titlebarSearchWidth, MIN_TITLEBAR_SEARCH_WIDTH, MAX_TITLEBAR_SEARCH_WIDTH, next.titlebarSearchWidth));
    }
    if (src.titlebarAiVisible !== undefined) {
      next.titlebarAiVisible = Boolean(src.titlebarAiVisible);
    }
    if (src.titlebarMusicVisible !== undefined) {
      next.titlebarMusicVisible = Boolean(src.titlebarMusicVisible);
    }

    if (wasEnabled && src.wallpaperEnabled === false && !clearingWallpaper) {
      next.wallpaperPreset = normalizeWallpaperPreset({
        file: prev.wallpaperFile,
        mime: prev.wallpaperMime,
        blur: prev.wallpaperBlur,
        brightness: prev.wallpaperBrightness,
        opacity: prev.wallpaperOpacity,
        accent: prev.wallpaperAccent,
        palette: prev.wallpaperPalette,
        useWallpaperAccent: prev.accentSource === 'wallpaper',
      });
      if (prev.accentSource === 'wallpaper' && src.accentSource === undefined) {
        next.accentSource = 'manual';
      }
    } else if (!wasEnabled && src.wallpaperEnabled === true && src.wallpaperFile === undefined && next.wallpaperPreset) {
      const preset = next.wallpaperPreset;
      next.wallpaperFile = preset.file;
      if (src.wallpaperMime === undefined) next.wallpaperMime = preset.mime;
      if (src.wallpaperBlur === undefined) next.wallpaperBlur = preset.blur;
      if (src.wallpaperBrightness === undefined) next.wallpaperBrightness = preset.brightness;
      if (src.wallpaperOpacity === undefined) next.wallpaperOpacity = preset.opacity;
      if (src.wallpaperAccent === undefined) next.wallpaperAccent = preset.accent;
      if (src.wallpaperPalette === undefined) next.wallpaperPalette = [...preset.palette];
      if (preset.useWallpaperAccent && src.accentSource === undefined) {
        next.accentSource = 'wallpaper';
      }
      next.wallpaperEnabled = Boolean(next.wallpaperFile);
    }

    if (next.wallpaperFile === '') {
      next.wallpaperEnabled = false;
      next.wallpaperPreset = null;
    } else if (next.wallpaperEnabled && next.wallpaperFile && src.wallpaperPreset !== null) {
      next.wallpaperPreset = normalizeWallpaperPreset({
        file: next.wallpaperFile,
        mime: next.wallpaperMime,
        blur: next.wallpaperBlur,
        brightness: next.wallpaperBrightness,
        opacity: next.wallpaperOpacity,
        accent: next.wallpaperAccent,
        palette: next.wallpaperPalette,
        useWallpaperAccent: next.accentSource === 'wallpaper',
      });
    } else if (!next.wallpaperEnabled && next.wallpaperPreset && src.wallpaperPreset !== null) {
      if (src.wallpaperBlur !== undefined || src.wallpaperBrightness !== undefined || src.wallpaperOpacity !== undefined) {
        next.wallpaperPreset = normalizeWallpaperPreset({
          ...next.wallpaperPreset,
          blur: next.wallpaperBlur,
          brightness: next.wallpaperBrightness,
          opacity: next.wallpaperOpacity,
        });
      }
    }

    this.prefs = normalizePrefs(next);
    this._save();
    return this.get();
  }

  reset() {
    this.prefs = normalizePrefs({});
    this._save();
    return this.get();
  }
}

function readStartupGpuDisabled(configPath) {
  if (!configPath) return false;
  try {
    if (!fs.existsSync(configPath)) return false;
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return Boolean(normalizePrefs(parsed).gpuAccelerationDisabled);
  } catch (_) {
    return false;
  }
}

module.exports = {
  AppPrefsStore,
  MAX_WIRELESS_ADB_NOT_FOUND_HINTS,
  normalizeWirelessAdbNotFoundHintCount,
  VALID_FESTIVAL_THEMES,
  normalizeFestivalThemeOverride,
  DEFAULT_SIDEBAR_VISIBLE,
  DEFAULT_SIDEBAR_ORDER,
  SIDEBAR_ORDER_VERSION,
  DEFAULT_FONT_SIZE,
  MIN_FONT_SIZE,
  MAX_FONT_SIZE,
  DEFAULT_NOTE_FONT_SIZE,
  MIN_NOTE_FONT_SIZE,
  MAX_NOTE_FONT_SIZE,
  VALID_NOTE_SORT_BY,
  VALID_NOTE_SORT_ORDERS,
  DEFAULT_CALENDAR_TIMEZONE,
  DEFAULT_CALENDAR_NOTIFY_LEAD_MINUTES,
  VALID_CALENDAR_NOTIFY_LEAD_MINUTES,
  DEFAULT_CACHE_MAX_AGE_DAYS,
  VALID_CACHE_MAX_AGE_DAYS,
  DEFAULT_CACHE_MAX_SIZE_MB,
  VALID_CACHE_MAX_SIZE_MB,
  normalizeCacheMaxAgeDays,
  normalizeCacheMaxSizeMb,
  normalizeCalendarTimezone,
  VALID_MIRROR_ENGINES,
  VALID_MIRROR_QUALITIES,
  DEFAULT_MIRROR_ENGINE,
  DEFAULT_MIRROR_QUALITY,
  normalizeFontFamily,
  normalizeSidebarVisible,
  normalizeSidebarOrder,
  normalizeWallpaperPreset,
  normalizePrefs,
  readStartupGpuDisabled,
};
