'use strict';

const fs = require('fs');
const path = require('path');

const VALID_CLOSE_BEHAVIORS = new Set(['exit', 'minimize']);
const VALID_ACCENT_SOURCES = new Set(['manual', 'wallpaper']);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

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

function normalizePrefs(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const wallpaperFile = typeof obj.wallpaperFile === 'string' && obj.wallpaperFile.trim()
    ? path.basename(obj.wallpaperFile.trim())
    : '';
  return {
    closeBehavior: VALID_CLOSE_BEHAVIORS.has(obj.closeBehavior) ? obj.closeBehavior : 'exit',
    mirrorAlwaysOnTop: Boolean(obj.mirrorAlwaysOnTop),
    largeFileWarnEnabled: obj.largeFileWarnEnabled !== false,
    wallpaperEnabled: Boolean(obj.wallpaperEnabled && wallpaperFile),
    wallpaperFile,
    wallpaperMime: typeof obj.wallpaperMime === 'string' ? obj.wallpaperMime.trim() : '',
    wallpaperBlur: Math.round(clampNumber(obj.wallpaperBlur, 0, 40, 12)),
    wallpaperBrightness: Math.round(clampNumber(obj.wallpaperBrightness, 20, 140, 75)),
    wallpaperOpacity: Math.round(clampNumber(obj.wallpaperOpacity, 25, 90, 50)),
    accentSource: VALID_ACCENT_SOURCES.has(obj.accentSource) ? obj.accentSource : 'manual',
    wallpaperAccent: normalizeHex(obj.wallpaperAccent, ''),
    wallpaperPalette: normalizePalette(obj.wallpaperPalette),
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
    return { ...this.prefs, wallpaperPalette: [...(this.prefs.wallpaperPalette || [])] };
  }

  update(patch) {
    const src = patch && typeof patch === 'object' ? patch : {};
    const next = { ...this.prefs };
    if (src.closeBehavior !== undefined && VALID_CLOSE_BEHAVIORS.has(src.closeBehavior)) {
      next.closeBehavior = src.closeBehavior;
    }
    if (src.mirrorAlwaysOnTop !== undefined) {
      next.mirrorAlwaysOnTop = Boolean(src.mirrorAlwaysOnTop);
    }
    if (src.largeFileWarnEnabled !== undefined) {
      next.largeFileWarnEnabled = Boolean(src.largeFileWarnEnabled);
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
      next.wallpaperEnabled = Boolean(src.wallpaperEnabled && next.wallpaperFile);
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
    if (src.wallpaperAccent !== undefined) {
      next.wallpaperAccent = normalizeHex(src.wallpaperAccent, '');
    }
    if (src.wallpaperPalette !== undefined) {
      next.wallpaperPalette = normalizePalette(src.wallpaperPalette);
    }
    this.prefs = normalizePrefs(next);
    this._save();
    return this.get();
  }
}

module.exports = {
  AppPrefsStore,
  normalizePrefs,
};
