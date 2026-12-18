'use strict';

const fs = require('fs');
const path = require('path');

const VALID_CLOSE_BEHAVIORS = new Set(['exit', 'minimize']);

function normalizePrefs(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  return {
    closeBehavior: VALID_CLOSE_BEHAVIORS.has(obj.closeBehavior) ? obj.closeBehavior : 'exit',
    mirrorAlwaysOnTop: Boolean(obj.mirrorAlwaysOnTop),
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
    return { ...this.prefs };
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
    this.prefs = next;
    this._save();
    return this.get();
  }
}

module.exports = {
  AppPrefsStore,
  normalizePrefs,
};
