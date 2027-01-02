'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const TEMP_DIR_NAMES = new Set([
  'vivo-connect-logs',
  'vivo-connect-vdfs-logs',
  'vivo-connect-dragout',
  'vivo-connect-open-cache',
]);

const TEMP_ENTRY_PREFIXES = [
  'vivo-pc-music-smtc-',
  'vivo-adb-push-',
  'vivo-drop-',
  'vivo-clip-img-',
];

const IGNORABLE_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOENT']);

function isManagedTempEntry(name) {
  if (!name) return false;
  if (TEMP_DIR_NAMES.has(name)) return true;
  return TEMP_ENTRY_PREFIXES.some((p) => name.startsWith(p));
}

function collectFilesRecursive(dirPath, out, { maxDepth = 6, depth = 0 } = {}) {
  if (!dirPath || depth > maxDepth) return;
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch (_) {
    return;
  }
  for (const ent of entries) {
    const full = path.join(dirPath, ent.name);
    if (ent.isSymbolicLink()) continue;
    if (ent.isDirectory()) {
      collectFilesRecursive(full, out, { maxDepth, depth: depth + 1 });
    } else if (ent.isFile()) {
      try {
        const st = fs.statSync(full);
        out.push({ path: full, size: st.size || 0, mtimeMs: st.mtimeMs || 0 });
      } catch (_) {}
    }
  }
}

function removeEmptySubdirs(dirPath, { keepRoot = true } = {}) {
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch (_) {
    return;
  }
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
    const full = path.join(dirPath, ent.name);
    removeEmptySubdirs(full, { keepRoot: false });
  }
  if (keepRoot) return;
  try {
    const remaining = fs.readdirSync(dirPath);
    if (remaining.length === 0) fs.rmdirSync(dirPath);
  } catch (_) {}
}

function estimateMemoryCacheBytes(cacheObj) {
  if (!cacheObj) return { bytes: 0, files: 0 };
  if (cacheObj instanceof Map) {
    let bytes = 0;
    for (const v of cacheObj.values()) {
      if (v && Buffer.isBuffer(v.buf)) bytes += v.buf.length;
      else if (Buffer.isBuffer(v)) bytes += v.length;
    }
    return { bytes, files: cacheObj.size };
  }
  if (typeof cacheObj.size === 'number') {
    return { bytes: 0, files: cacheObj.size };
  }
  return { bytes: 0, files: 0 };
}

class CacheManager {
  constructor({
    openCacheDir = '',
    dragOutRoot = '',
    tmpDir = os.tmpdir(),
    thumbCache = null,
    onClearElectronCache = null,
    onLog = null,
  } = {}) {
    this.openCacheDir = openCacheDir ? path.resolve(openCacheDir) : '';
    this.dragOutRoot = dragOutRoot ? path.resolve(dragOutRoot) : '';
    this.tmpDir = tmpDir ? path.resolve(tmpDir) : os.tmpdir();
    this.thumbCache = thumbCache || null;
    this.onClearElectronCache = typeof onClearElectronCache === 'function' ? onClearElectronCache : null;
    this.onLog = typeof onLog === 'function' ? onLog : () => {};

    this.lastCleanedAt = 0;
    this.lastCleanSummary = null;
  }

  _collectCategoryFiles(catKey) {
    const files = [];
    if (catKey === 'openCache') {
      if (this.openCacheDir) collectFilesRecursive(this.openCacheDir, files);
      return files;
    }
    if (catKey === 'dragOut') {
      if (this.dragOutRoot) collectFilesRecursive(this.dragOutRoot, files);
      return files;
    }
    if (catKey === 'tempArtifacts') {
      if (!this.tmpDir) return files;
      let entries;
      try {
        entries = fs.readdirSync(this.tmpDir, { withFileTypes: true });
      } catch (_) {
        return files;
      }
      const skipPaths = new Set([this.openCacheDir, this.dragOutRoot].filter(Boolean));
      const activeSmtcPrefix = `vivo-pc-music-smtc-${process.pid}-`;
      for (const ent of entries) {
        if (!isManagedTempEntry(ent.name)) continue;
        if (ent.name.startsWith(activeSmtcPrefix)) continue;
        if (ent.isSymbolicLink()) continue;
        const full = path.resolve(this.tmpDir, ent.name);
        if (skipPaths.has(full)) continue;
        if (ent.isDirectory()) {
          collectFilesRecursive(full, files);
        } else if (ent.isFile()) {
          try {
            const st = fs.statSync(full);
            files.push({ path: full, size: st.size || 0, mtimeMs: st.mtimeMs || 0 });
          } catch (_) {}
        }
      }
      return files;
    }
    return files;
  }

  getStats() {
    const openFiles = this._collectCategoryFiles('openCache');
    const dragFiles = this._collectCategoryFiles('dragOut');
    const tempFiles = this._collectCategoryFiles('tempArtifacts');
    const mem = estimateMemoryCacheBytes(this.thumbCache);

    const sumFiles = (arr) => arr.reduce((acc, f) => acc + (f.size || 0), 0);
    const openBytes = sumFiles(openFiles);
    const dragBytes = sumFiles(dragFiles);
    const tempBytes = sumFiles(tempFiles);

    const totalBytes = openBytes + dragBytes + tempBytes + mem.bytes;
    const totalFiles = openFiles.length + dragFiles.length + tempFiles.length + mem.files;

    return {
      totalBytes,
      totalFiles,
      categories: {
        openCache: {
          label: '双击打开文件临时缓存',
          bytes: openBytes,
          files: openFiles.length,
          path: this.openCacheDir,
        },
        dragOut: {
          label: '跨端拖拽暂存缓存',
          bytes: dragBytes,
          files: dragFiles.length,
          path: this.dragOutRoot,
        },
        tempArtifacts: {
          label: '临时日志、脚本与推送缓存',
          bytes: tempBytes,
          files: tempFiles.length,
          path: this.tmpDir,
        },
        memoryCache: {
          label: '缩略图内存缓存',
          bytes: mem.bytes,
          files: mem.files,
        },
        electronHttpCache: {
          label: '内嵌页面 HTTP 缓存（保留登录态）',
          supported: Boolean(this.onClearElectronCache),
        },
      },
      lastCleanedAt: this.lastCleanedAt,
      lastCleanSummary: this.lastCleanSummary,
    };
  }

  async clear({
    categories = null,
    maxAgeDays = 0,
    maxSizeMb = 0,
    includeElectronCache = true,
  } = {}) {
    const selected = Array.isArray(categories) && categories.length
      ? new Set(categories.map((c) => String(c || '').trim()))
      : new Set(['openCache', 'dragOut', 'tempArtifacts', 'memoryCache', 'electronHttpCache']);

    const ageDays = Math.max(0, Number(maxAgeDays) || 0);
    const sizeLimitBytes = Math.max(0, (Number(maxSizeMb) || 0) * 1024 * 1024);
    const isFullClear = ageDays === 0 && sizeLimitBytes === 0;
    const nowMs = Date.now();
    const cutoffMs = ageDays > 0 ? nowMs - ageDays * 86400 * 1000 : 0;
    const autoCleanRecentGuardMs = !isFullClear ? 5 * 60 * 1000 : 0;

    let freedBytes = 0;
    let deletedFiles = 0;
    let skippedFiles = 0;

    const tryDelete = (item) => {
      try {
        fs.unlinkSync(item.path);
        freedBytes += item.size || 0;
        deletedFiles += 1;
        return true;
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          return false;
        }
        if (err && IGNORABLE_FS_CODES.has(err.code)) {
          skippedFiles += 1;
          return false;
        }
        skippedFiles += 1;
        return false;
      }
    };

    const diskCats = ['openCache', 'dragOut', 'tempArtifacts'].filter((c) => selected.has(c));
    const remaining = [];

    for (const cat of diskCats) {
      const files = this._collectCategoryFiles(cat);
      for (const f of files) {
        const baseName = path.basename(f.path || '');
        const isActiveAdbPush = baseName.startsWith('vivo-adb-push-') && (nowMs - f.mtimeMs < 2 * 60 * 1000);
        if (isActiveAdbPush) {
          skippedFiles += 1;
          continue;
        }
        if (isFullClear || (cutoffMs > 0 && f.mtimeMs < cutoffMs)) {
          tryDelete(f);
        } else {
          remaining.push(f);
        }
      }
    }

    if (!isFullClear && sizeLimitBytes > 0 && remaining.length > 0) {
      let totalRemaining = remaining.reduce((acc, f) => acc + (f.size || 0), 0);
      if (totalRemaining > sizeLimitBytes) {
        remaining.sort((a, b) => a.mtimeMs - b.mtimeMs);
        for (const f of remaining) {
          if (totalRemaining <= sizeLimitBytes) break;
          if (nowMs - f.mtimeMs < autoCleanRecentGuardMs) continue;
          if (tryDelete(f)) {
            totalRemaining -= f.size || 0;
          }
        }
      }
    }

    if (selected.has('openCache') && this.openCacheDir) {
      removeEmptySubdirs(this.openCacheDir, { keepRoot: true });
    }
    if (selected.has('dragOut') && this.dragOutRoot) {
      removeEmptySubdirs(this.dragOutRoot, { keepRoot: true });
    }
    if (selected.has('tempArtifacts') && this.tmpDir) {
      try {
        const skipPaths = new Set([this.openCacheDir, this.dragOutRoot].filter(Boolean));
        for (const ent of fs.readdirSync(this.tmpDir, { withFileTypes: true })) {
          if (!ent.isDirectory() || ent.isSymbolicLink() || !isManagedTempEntry(ent.name)) continue;
          const full = path.resolve(this.tmpDir, ent.name);
          if (skipPaths.has(full)) continue;
          removeEmptySubdirs(full, { keepRoot: false });
        }
      } catch (_) {}
    }

    if (isFullClear && selected.has('memoryCache') && this.thumbCache && typeof this.thumbCache.clear === 'function') {
      const mem = estimateMemoryCacheBytes(this.thumbCache);
      this.thumbCache.clear();
      freedBytes += mem.bytes;
      deletedFiles += mem.files;
    }

    let electronCacheCleared = false;
    if (includeElectronCache && selected.has('electronHttpCache') && this.onClearElectronCache) {
      try {
        await this.onClearElectronCache();
        electronCacheCleared = true;
      } catch (_) {}
    }

    const summary = {
      freedBytes,
      deletedFiles,
      skippedFiles,
      electronCacheCleared,
      mode: isFullClear ? 'manual' : 'auto',
      at: Date.now(),
    };
    if (deletedFiles > 0 || electronCacheCleared || isFullClear) {
      this.lastCleanedAt = summary.at;
      this.lastCleanSummary = summary;
      this.onLog(
        'info',
        `缓存清理完成 (${summary.mode}): 删除 ${deletedFiles} 项，释放 ${(freedBytes / (1024 * 1024)).toFixed(2)} MB`
        + (skippedFiles ? `，跳过占用 ${skippedFiles} 项` : '')
        + (electronCacheCleared ? '，已清理 HTTP 缓存' : '')
      );
    }

    return {
      ok: true,
      ...summary,
      stats: this.getStats(),
    };
  }

  async runAutoClean(prefs = {}) {
    const maxAgeDays = Number(prefs && prefs.autoCleanCacheMaxAgeDays) || 0;
    const maxSizeMb = Number(prefs && prefs.autoCleanCacheMaxSizeMb) || 0;
    if (maxAgeDays <= 0 && maxSizeMb <= 0) {
      return { ok: true, skipped: true, reason: 'disabled' };
    }
    return this.clear({
      maxAgeDays,
      maxSizeMb,
      includeElectronCache: false,
    });
  }
}

module.exports = {
  CacheManager,
  isManagedTempEntry,
};
