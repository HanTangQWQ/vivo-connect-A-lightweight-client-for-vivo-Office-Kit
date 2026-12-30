'use strict';

const fs = require('fs');
const path = require('path');

const MANAGED_DATA_FILES = Object.freeze([
  'app-prefs.json',
  'account.json',
  'ai-config.json',
  'ai-sessions.json',
  'saved-devices.json',
  'cloud-devices.json',
  'relay-config.json',
  'keymouse-positions.json',
  'camera-config.json',
  'pcmode-config.json',
  'stylus-config.json',
]);

const MANAGED_DATA_DIRS = Object.freeze([
  'wallpapers',
  'fonts',
  'cache',
]);

const POINTER_FILE_NAME = 'storage-location.json';

function normalizePathForCompare(p) {
  if (!p) return '';
  const resolved = path.resolve(String(p));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSamePath(a, b) {
  if (!a || !b) return false;
  return normalizePathForCompare(a) === normalizePathForCompare(b);
}

function isSubPath(parentDir, childDir) {
  const parent = normalizePathForCompare(parentDir);
  const child = normalizePathForCompare(childDir);
  if (!parent || !child || parent === child) return false;
  const rel = path.relative(parent, child);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveDefaultInstallDataDir({
  isPackaged = false,
  execPath = process.execPath,
  appPath = '',
} = {}) {
  if (isPackaged) {
    return path.join(path.dirname(path.resolve(execPath || process.execPath)), 'data');
  }
  return path.join(path.resolve(appPath || path.join(__dirname, '..')), 'data');
}

function ensureWritableDir(dirPath) {
  const trimmed = String(dirPath || '').trim();
  if (!trimmed) {
    return { ok: false, error: '目录路径不能为空' };
  }
  if (/^\\\\|^\/\//.test(trimmed)) {
    return { ok: false, error: '不支持网络 UNC 共享路径，请选择本机磁盘目录' };
  }
  if (!path.isAbsolute(trimmed)) {
    return { ok: false, error: '请输入绝对路径（例如 D:\\vivo-data）' };
  }
  const resolved = path.resolve(trimmed);
  const probeName = `.vivo-write-probe-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const probePath = path.join(resolved, probeName);
  try {
    fs.mkdirSync(resolved, { recursive: true });
    fs.writeFileSync(probePath, 'ok', 'utf8');
    fs.unlinkSync(probePath);
    return { ok: true, dir: resolved };
  } catch (err) {
    try {
      if (fs.existsSync(probePath)) fs.unlinkSync(probePath);
    } catch (_) {}
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

function copyDirRecursiveSafe(src, dst, { overwrite = false, rootDst = '' } = {}, copied = [], errors = []) {
  if (!fs.existsSync(src)) return;
  if (isSamePath(src, dst) || isSubPath(src, dst)) return;
  if (rootDst && isSamePath(src, rootDst)) return;
  let entries;
  try {
    entries = fs.readdirSync(src, { withFileTypes: true });
  } catch (err) {
    errors.push(`${src}: ${err && err.message ? err.message : String(err)}`);
    return;
  }
  try {
    fs.mkdirSync(dst, { recursive: true });
  } catch (err) {
    errors.push(`${dst}: ${err && err.message ? err.message : String(err)}`);
    return;
  }
  for (const ent of entries) {
    const srcItem = path.join(src, ent.name);
    const dstItem = path.join(dst, ent.name);
    if (rootDst && isSamePath(srcItem, rootDst)) continue;
    if (ent.isDirectory()) {
      copyDirRecursiveSafe(srcItem, dstItem, { overwrite, rootDst }, copied, errors);
    } else if (ent.isFile()) {
      try {
        if (!overwrite && fs.existsSync(dstItem)) continue;
        fs.copyFileSync(srcItem, dstItem);
        copied.push(dstItem);
      } catch (err) {
        errors.push(`${srcItem}: ${err && err.message ? err.message : String(err)}`);
      }
    }
  }
}

function copyManagedData(srcDir, dstDir, { overwrite = false } = {}) {
  const copied = [];
  const errors = [];
  const src = String(srcDir || '').trim();
  const dst = String(dstDir || '').trim();
  if (!src || !dst) return { copied, errors };
  const resolvedSrc = path.resolve(src);
  const resolvedDst = path.resolve(dst);
  if (isSamePath(resolvedSrc, resolvedDst)) return { copied, errors };
  if (!fs.existsSync(resolvedSrc)) return { copied, errors };

  try {
    fs.mkdirSync(resolvedDst, { recursive: true });
  } catch (err) {
    errors.push(`${resolvedDst}: ${err && err.message ? err.message : String(err)}`);
    return { copied, errors };
  }

  for (const name of MANAGED_DATA_FILES) {
    const s = path.join(resolvedSrc, name);
    const d = path.join(resolvedDst, name);
    if (!fs.existsSync(s)) continue;
    try {
      const st = fs.statSync(s);
      if (!st.isFile()) continue;
      if (!overwrite && fs.existsSync(d)) continue;
      fs.copyFileSync(s, d);
      copied.push(name);
    } catch (err) {
      errors.push(`${name}: ${err && err.message ? err.message : String(err)}`);
    }
  }

  for (const name of MANAGED_DATA_DIRS) {
    const s = path.join(resolvedSrc, name);
    const d = path.join(resolvedDst, name);
    if (!fs.existsSync(s)) continue;
    let st;
    try {
      st = fs.statSync(s);
    } catch (_) {
      continue;
    }
    if (!st.isDirectory()) continue;
    const before = copied.length;
    copyDirRecursiveSafe(s, d, { overwrite, rootDst: resolvedDst }, copied, errors);
    if (copied.length > before) {
      // Replace individual file paths? Keep a concise top-level dir entry count by adding dir label only if not already tracked.
    }
  }

  return { copied, errors };
}

function hasAnyManagedDataFile(dir) {
  if (!dir || !fs.existsSync(dir)) return false;
  for (const name of MANAGED_DATA_FILES) {
    const p = path.join(dir, name);
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return true;
    } catch (_) {}
  }
  return false;
}

class DataDirManager {
  constructor({ bootstrapDir, defaultInstallDir, fallbackDir = '' } = {}) {
    this.bootstrapDir = path.resolve(bootstrapDir || fallbackDir || defaultInstallDir || process.cwd());
    this.defaultInstallDir = path.resolve(defaultInstallDir || this.bootstrapDir);
    this.fallbackDir = path.resolve(fallbackDir || this.bootstrapDir);
    this.pointerPath = path.join(this.bootstrapDir, POINTER_FILE_NAME);
    this.customDir = '';
    this.activeDir = this.defaultInstallDir;
    this.pendingDir = '';
    this.source = 'install-dir';
    this.fallbackReason = '';
  }

  _readPointer() {
    try {
      if (!fs.existsSync(this.pointerPath)) return '';
      const raw = JSON.parse(fs.readFileSync(this.pointerPath, 'utf8'));
      const val = raw && typeof raw.customDataDir === 'string' ? raw.customDataDir.trim() : '';
      return val && path.isAbsolute(val) ? path.resolve(val) : '';
    } catch (_) {
      return '';
    }
  }

  _writePointer(customDataDir) {
    fs.mkdirSync(path.dirname(this.pointerPath), { recursive: true });
    const payload = {
      customDataDir: customDataDir ? path.resolve(customDataDir) : '',
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(this.pointerPath, JSON.stringify(payload, null, 2), 'utf8');
  }

  resolveAtStartup() {
    const custom = this._readPointer();
    this.customDir = custom;
    this.pendingDir = '';
    this.fallbackReason = '';

    if (custom) {
      const checkCustom = ensureWritableDir(custom);
      if (checkCustom.ok) {
        this.activeDir = checkCustom.dir;
        this.source = 'custom';
        return this.getStatus();
      }
      this.fallbackReason = `自定义目录不可写 (${custom}): ${checkCustom.error}`;
    }

    const checkInstall = ensureWritableDir(this.defaultInstallDir);
    if (checkInstall.ok) {
      this.activeDir = checkInstall.dir;
      this.source = 'install-dir';
      if (
        !isSamePath(this.fallbackDir, this.activeDir) &&
        !hasAnyManagedDataFile(this.activeDir) &&
        hasAnyManagedDataFile(this.fallbackDir)
      ) {
        copyManagedData(this.fallbackDir, this.activeDir, { overwrite: false });
      }
      return this.getStatus();
    }

    const installErr = checkInstall.error;
    ensureWritableDir(this.fallbackDir);
    this.activeDir = this.fallbackDir;
    this.source = 'fallback';
    this.fallbackReason = this.fallbackReason
      ? `${this.fallbackReason}；安装目录不可写 (${this.defaultInstallDir}): ${installErr}`
      : `安装目录不可写 (${this.defaultInstallDir}): ${installErr}`;
    return this.getStatus();
  }

  getPaths(dir = this.activeDir) {
    const dataDir = path.resolve(dir || this.activeDir || this.defaultInstallDir);
    const cacheDir = path.join(dataDir, 'cache');
    return {
      dataDir,
      appPrefsPath: path.join(dataDir, 'app-prefs.json'),
      accountPath: path.join(dataDir, 'account.json'),
      aiConfigPath: path.join(dataDir, 'ai-config.json'),
      savedDevicesPath: path.join(dataDir, 'saved-devices.json'),
      cloudDevicesPath: path.join(dataDir, 'cloud-devices.json'),
      relayConfigPath: path.join(dataDir, 'relay-config.json'),
      keyMouseConfigPath: path.join(dataDir, 'keymouse-positions.json'),
      cameraConfigPath: path.join(dataDir, 'camera-config.json'),
      pcModeConfigPath: path.join(dataDir, 'pcmode-config.json'),
      stylusConfigPath: path.join(dataDir, 'stylus-config.json'),
      wallpaperDir: path.join(dataDir, 'wallpapers'),
      fontDir: path.join(dataDir, 'fonts'),
      cacheDir,
      dragOutRoot: path.join(cacheDir, 'dragout'),
      openCacheDir: path.join(cacheDir, 'open'),
    };
  }

  getStatus() {
    const configuredDir = this.customDir || this.defaultInstallDir;
    const needsRestart = Boolean(this.pendingDir && !isSamePath(this.pendingDir, this.activeDir));
    return {
      activeDir: this.activeDir,
      defaultDir: this.defaultInstallDir,
      customDir: this.customDir,
      configuredDir,
      pendingDir: this.pendingDir,
      source: this.source,
      needsRestart,
      fallbackReason: this.fallbackReason,
    };
  }

  setCustomDir(nextDirRaw, { migrate = true } = {}) {
    const trimmed = String(nextDirRaw || '').trim();
    let nextCustom = '';
    let targetDir = '';

    if (!trimmed) {
      nextCustom = '';
      const checkInstall = ensureWritableDir(this.defaultInstallDir);
      if (checkInstall.ok) {
        targetDir = checkInstall.dir;
      } else {
        const checkFallback = ensureWritableDir(this.fallbackDir);
        if (!checkFallback.ok) {
          return {
            ok: false,
            error: `默认目录不可写 (${this.defaultInstallDir}): ${checkInstall.error}`,
          };
        }
        targetDir = checkFallback.dir;
      }
    } else {
      const check = ensureWritableDir(trimmed);
      if (!check.ok) {
        return { ok: false, error: check.error };
      }
      if (isSamePath(check.dir, this.defaultInstallDir)) {
        nextCustom = '';
        targetDir = this.defaultInstallDir;
      } else {
        nextCustom = check.dir;
        targetDir = check.dir;
      }
    }

    try {
      this._writePointer(nextCustom);
    } catch (err) {
      return {
        ok: false,
        error: `保存存储位置配置失败: ${err && err.message ? err.message : String(err)}`,
      };
    }

    let migration = { copied: [], errors: [] };
    if (migrate && !isSamePath(this.activeDir, targetDir)) {
      migration = copyManagedData(this.activeDir, targetDir, { overwrite: true });
    }

    this.customDir = nextCustom;
    this.pendingDir = targetDir;
    return {
      ok: true,
      ...this.getStatus(),
      migrated: migration.copied,
      migrationErrors: migration.errors,
    };
  }
}

function filterAllowedDragOutFiles(files, allowedRoots) {
  const roots = (Array.isArray(allowedRoots) ? allowedRoots : [allowedRoots])
    .map((r) => String(r || '').trim())
    .filter(Boolean)
    .map((r) => {
      const resolved = path.resolve(r);
      try {
        return fs.realpathSync(resolved);
      } catch (_) {
        return resolved;
      }
    });
  if (!roots.length) return [];
  const rawList = Array.isArray(files) ? files : [files];
  const out = [];
  for (const item of rawList) {
    const p = String(item || '').trim();
    if (!p) continue;
    const resolved = path.resolve(p);
    let realTarget = '';
    try {
      if (!fs.existsSync(resolved)) continue;
      realTarget = fs.realpathSync(resolved);
    } catch (_) {
      continue;
    }
    if (!roots.some((root) => isSubPath(root, realTarget))) continue;
    out.push(realTarget);
  }
  return out;
}

module.exports = {
  MANAGED_DATA_FILES,
  MANAGED_DATA_DIRS,
  POINTER_FILE_NAME,
  isSamePath,
  isSubPath,
  filterAllowedDragOutFiles,
  resolveDefaultInstallDataDir,
  ensureWritableDir,
  copyManagedData,
  DataDirManager,
};
