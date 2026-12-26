'use strict';

const fs = require('fs');
const path = require('path');

const VALID_CLOSE_BEHAVIORS = new Set(['exit', 'minimize']);
const VALID_ACCENT_SOURCES = new Set(['manual', 'wallpaper']);
const DEFAULT_FONT_SIZE = 14;
const MIN_FONT_SIZE = 12;
const MAX_FONT_SIZE = 20;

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
  logs: false,
  clouddisk: true,
  findphone: true,
  remotepc: true,
});

const DEFAULT_SIDEBAR_ORDER = Object.freeze({
  groups: Object.freeze(['devices', 'apps', 'tools', 'cloud']),
  items: Object.freeze({
    devices: Object.freeze(['devices']),
    apps: Object.freeze(['notes', 'docs', 'album', 'calendar', 'recorder']),
    tools: Object.freeze(['connect', 'relay', 'camera', 'earbuds', 'logs']),
    cloud: Object.freeze(['clouddisk', 'findphone', 'remotepc']),
  }),
});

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

function normalizeSidebarOrder(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const srcItems = src.items && typeof src.items === 'object' ? src.items : {};
  const groups = normalizeOrderedList(src.groups, DEFAULT_SIDEBAR_ORDER.groups);
  const items = {};
  for (const g of DEFAULT_SIDEBAR_ORDER.groups) {
    items[g] = normalizeOrderedList(srcItems[g], DEFAULT_SIDEBAR_ORDER.items[g]);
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
  return {
    closeBehavior: VALID_CLOSE_BEHAVIORS.has(obj.closeBehavior) ? obj.closeBehavior : 'exit',
    mirrorAlwaysOnTop: Boolean(obj.mirrorAlwaysOnTop),
    largeFileWarnEnabled: obj.largeFileWarnEnabled !== false,
    autoCheckUpdate: obj.autoCheckUpdate !== false,
    autoLaunch: Boolean(obj.autoLaunch),
    autoLaunchMinimized: Boolean(obj.autoLaunchMinimized),
    autoWirelessAdb: obj.autoWirelessAdb !== false,
    demoMode: Boolean(obj.demoMode),
    animationsEnabled: obj.animationsEnabled !== false,
    touchGlowEnabled: obj.touchGlowEnabled !== false,
    gpuAccelerationDisabled: Boolean(obj.gpuAccelerationDisabled),
    sidebarVisible: normalizeSidebarVisible(obj.sidebarVisible),
    sidebarOrder: normalizeSidebarOrder(obj.sidebarOrder),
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
      return normalizePrefs(parsed);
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
    if (src.largeFileWarnEnabled !== undefined) {
      next.largeFileWarnEnabled = Boolean(src.largeFileWarnEnabled);
    }
    if (src.autoCheckUpdate !== undefined) {
      next.autoCheckUpdate = Boolean(src.autoCheckUpdate);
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
      next.wallpaperMime = typeof src.wallpaperMime === 'string' ? src.wallpaperMime.trim() : '';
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
      next.customFontMime = typeof src.customFontMime === 'string' ? src.customFontMime.trim() : '';
    }
    if (src.fontFamily !== undefined) {
      next.fontFamily = normalizeFontFamily(src.fontFamily);
      if (next.fontFamily === 'custom' && !next.customFontFile) next.fontFamily = '';
    }
    if (src.fontSize !== undefined) {
      next.fontSize = Math.round(clampNumber(src.fontSize, MIN_FONT_SIZE, MAX_FONT_SIZE, next.fontSize));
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
  DEFAULT_SIDEBAR_VISIBLE,
  DEFAULT_SIDEBAR_ORDER,
  DEFAULT_FONT_SIZE,
  MIN_FONT_SIZE,
  MAX_FONT_SIZE,
  normalizeFontFamily,
  normalizeSidebarVisible,
  normalizeSidebarOrder,
  normalizeWallpaperPreset,
  normalizePrefs,
  readStartupGpuDisabled,
};
