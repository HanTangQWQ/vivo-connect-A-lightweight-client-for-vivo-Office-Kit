'use strict';

const crypto = require('crypto');

const MAX_CLIPBOARD_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_CLIPBOARD_IMAGE_HISTORY = 10;
const MAX_CLIPBOARD_HISTORY_TEXT_CHARS = 16384;

const MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
};

function detectImageMimeFromBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return '';
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return 'image/png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF'
    && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  if (buf.length >= 6) {
    const hdr = buf.subarray(0, 6).toString('ascii');
    if (hdr === 'GIF87a' || hdr === 'GIF89a') return 'image/gif';
  }
  if (buf[0] === 0x42 && buf[1] === 0x4d) {
    return 'image/bmp';
  }
  return '';
}

function normalizeAllowedImageMime(mimeType = '') {
  const clean = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (clean === 'image/jpg') return 'image/jpeg';
  return Object.prototype.hasOwnProperty.call(MIME_TO_EXT, clean) ? clean : '';
}

function computeImageHash(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return '';
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function buildClipboardImageFileName(mimeType = 'image/png', now = new Date()) {
  const cleanMime = normalizeAllowedImageMime(mimeType) || 'image/png';
  const ext = MIME_TO_EXT[cleanMime] || 'png';
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const rnd = crypto.randomBytes(2).toString('hex');
  return `clip_${stamp}_${rnd}.${ext}`;
}

function sanitizeImageFileName(fileName, mimeType = 'image/png') {
  const raw = String(fileName || '').replace(/[\\/]/g, '_').replace(/[^\w.\-\u4e00-\u9fa5]/g, '_').trim();
  const cleanMime = normalizeAllowedImageMime(mimeType) || 'image/png';
  const fallbackExt = MIME_TO_EXT[cleanMime] || 'png';
  if (!raw) return buildClipboardImageFileName(cleanMime);
  const extMatch = raw.match(/\.(png|jpe?g|webp|gif|bmp)$/i);
  if (extMatch) {
    const ext = extMatch[0];
    const maxStem = Math.max(1, 96 - ext.length);
    const stem = raw.slice(0, raw.length - ext.length).slice(0, maxStem);
    return `${stem}${ext}`;
  }
  return `${raw.slice(0, Math.max(1, 95 - fallbackExt.length))}.${fallbackExt}`;
}

/**
 * Parse incoming `CLIPBOARD_TEXT:...` payload from 10380 WebSocket.
 * @param {string} rawMsg
 * @returns {string|null}
 */
function normalizeClipboardText(t) {
  return String(t || '').replace(/\r\n/g, '\n');
}

function parseIncomingClipboardPayload(rawMsg) {
  if (typeof rawMsg !== 'string' || !rawMsg.startsWith('CLIPBOARD_TEXT:')) {
    return null;
  }
  const body = rawMsg.slice('CLIPBOARD_TEXT:'.length);
  if (!body) return null;
  const trimmed = body.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        const hasWrapperKey =
          typeof obj.text === 'string' ||
          typeof obj.value === 'string' ||
          typeof obj.content === 'string';
        if (hasWrapperKey) {
          const extracted = obj.text ?? obj.value ?? obj.content;
          return extracted ? String(extracted) : null;
        }
      }
    } catch (_) {
      // plain text happens to look like JSON; preserve original body
    }
  }
  return body;
}

/**
 * Independent dual-device (phone / pad) clipboard sync over 10380 WS (`RELAY_CONNECT_STATUS:0` + `CLIPBOARD_TEXT:`)
 * with image sync support (PC <-> device via file transfer / picture relay, plus vivorelay 8904 coordination).
 */
class ClipboardSyncManager {
  constructor({
    connectors,
    adbClipboard = null,
    readText = () => '',
    writeText = () => false,
    readImage = () => null,
    writeImage = () => false,
    pushImageToSlot = null,
    imageSyncEnabled = true,
    slotImageEnabled = {},
    maxImageBytes = MAX_CLIPBOARD_IMAGE_BYTES,
    pollIntervalMs = 600,
    onLog = () => {},
    onStateChange = () => {},
  }) {
    this.connectors = connectors || {};
    this.adbClipboard = adbClipboard || null;
    this.readText = typeof readText === 'function' ? readText : () => '';
    this.writeText = typeof writeText === 'function' ? writeText : () => false;
    this.readImage = typeof readImage === 'function' ? readImage : () => null;
    this.writeImage = typeof writeImage === 'function' ? writeImage : () => false;
    this.pushImageToSlot = typeof pushImageToSlot === 'function' ? pushImageToSlot : null;
    this.imageSyncEnabled = Boolean(imageSyncEnabled);
    this._slotImagePrefs = {};
    if (slotImageEnabled && typeof slotImageEnabled === 'object' && !Array.isArray(slotImageEnabled)) {
      for (const [k, v] of Object.entries(slotImageEnabled)) {
        const key = String(k || '').trim();
        if (key && typeof v === 'boolean') this._slotImagePrefs[key] = v;
      }
    }
    this.maxImageBytes = Math.max(1024, Number(maxImageBytes) || MAX_CLIPBOARD_IMAGE_BYTES);
    this.pollIntervalMs = Math.max(250, Number(pollIntervalMs) || 600);
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this.onStateChange = typeof onStateChange === 'function' ? onStateChange : () => {};

    this.slots = {
      phone: {
        enabled: false,
        imageEnabled: typeof this._slotImagePrefs.phone === 'boolean' ? this._slotImagePrefs.phone : this.imageSyncEnabled,
        lastSyncAt: null,
        lastDirection: '',
        lastPreview: '',
        syncCount: 0,
      },
      pad: {
        enabled: false,
        imageEnabled: typeof this._slotImagePrefs.pad === 'boolean' ? this._slotImagePrefs.pad : this.imageSyncEnabled,
        lastSyncAt: null,
        lastDirection: '',
        lastPreview: '',
        syncCount: 0,
      },
    };
    this.history = [];
    this._lastPcText = '';
    this._lastPcImageHash = '';
    this._recentFileHashes = new Map();
    this._recentPushedFileNames = new Map();
    this._pushingImage = false;
    this._imageStore = new Map();
    this._pollTimer = null;
    this._relayConnectedSlots = new Set();
  }

  _safeReadText() {
    try {
      return String(this.readText() || '');
    } catch (_) {
      return '';
    }
  }

  _safeWriteText(text) {
    try {
      return Boolean(this.writeText(text));
    } catch (_) {
      return false;
    }
  }

  _safeReadImage(lastHash = '', opts = undefined) {
    try {
      const res = this.readImage(lastHash, opts);
      if (!res || typeof res !== 'object') return null;
      if (res.unchanged) {
        return {
          unchanged: true,
          hash: String(res.hash || lastHash || ''),
          width: Number(res.width) || 0,
          height: Number(res.height) || 0,
        };
      }
      if (opts && opts.hashOnly) {
        return res.hash ? { hash: String(res.hash), width: Number(res.width) || 0, height: Number(res.height) || 0 } : null;
      }
      if (!Buffer.isBuffer(res.buffer) || res.buffer.length === 0) return null;
      const mimeType = detectImageMimeFromBuffer(res.buffer) || normalizeAllowedImageMime(res.mimeType) || 'image/png';
      const hash = String(res.hash || computeImageHash(res.buffer));
      return {
        unchanged: false,
        buffer: res.buffer,
        mimeType,
        width: Number(res.width) || 0,
        height: Number(res.height) || 0,
        hash,
        fileName: res.fileName ? sanitizeImageFileName(res.fileName, mimeType) : '',
      };
    } catch (_) {
      return null;
    }
  }

  _safeReadImageHash() {
    const img = this._safeReadImage('', { hashOnly: true });
    return img && img.hash ? img.hash : '';
  }

  _rememberFileHash(hash) {
    if (!hash) return;
    this._recentFileHashes.set(String(hash), Date.now());
    while (this._recentFileHashes.size > 16) {
      const oldest = this._recentFileHashes.keys().next().value;
      if (!oldest) break;
      this._recentFileHashes.delete(oldest);
    }
  }

  _rememberPushedFileName(name) {
    if (!name) return;
    this._recentPushedFileNames.set(String(name).toLowerCase(), Date.now());
    while (this._recentPushedFileNames.size > 24) {
      const oldest = this._recentPushedFileNames.keys().next().value;
      if (!oldest) break;
      this._recentPushedFileNames.delete(oldest);
    }
  }

  _hasRecentFileHash(hash, maxAgeMs = 30000) {
    if (!hash) return false;
    const ts = this._recentFileHashes.get(String(hash));
    return Boolean(ts && Date.now() - ts < maxAgeMs);
  }

  _hasRecentPushedFileName(fileName, maxAgeMs = 60000) {
    if (!fileName) return false;
    const ts = this._recentPushedFileNames.get(String(fileName).toLowerCase());
    return Boolean(ts && Date.now() - ts < maxAgeMs);
  }

  _safeWriteImage(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;
    try {
      return Boolean(this.writeImage(buffer));
    } catch (_) {
      return false;
    }
  }

  _storeImage({ buffer, mimeType = 'image/png', width = 0, height = 0, hash = '', fileName = '', slot = '', direction = '', time = '' }) {
    const id = `cimg_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const safeMime = detectImageMimeFromBuffer(buffer) || normalizeAllowedImageMime(mimeType) || 'image/png';
    const safeName = sanitizeImageFileName(fileName, safeMime);
    const entry = {
      id,
      buffer,
      mimeType: safeMime,
      width: Number(width) || 0,
      height: Number(height) || 0,
      size: buffer.length,
      hash: hash || computeImageHash(buffer),
      fileName: safeName,
      slot: String(slot || ''),
      direction: String(direction || ''),
      time: time || new Date().toISOString(),
    };
    this._imageStore.set(id, entry);
    while (this._imageStore.size > MAX_CLIPBOARD_IMAGE_HISTORY) {
      const oldestKey = this._imageStore.keys().next().value;
      if (!oldestKey) break;
      this._imageStore.delete(oldestKey);
    }
    return entry;
  }

  /**
   * Suppress echoing a PC clipboard change back to connected devices (e.g. auto-copied SMS code).
   * @param {string} text
   */
  suppressNextEcho(text) {
    this._lastPcText = String(text || '');
  }

  /**
   * Suppress echoing a PC clipboard image written externally (e.g. picture relay copy button).
   * @param {string} [hash]
   */
  suppressNextImageEcho(hash = '') {
    if (hash) {
      this._lastPcImageHash = String(hash);
      return;
    }
    const currentHash = this._safeReadImageHash();
    if (currentHash) {
      this._lastPcImageHash = currentHash;
    }
  }

  setImageSyncEnabled(enabled) {
    const next = Boolean(enabled);
    this.imageSyncEnabled = next;
    this._slotImagePrefs = {};
    for (const key of Object.keys(this.slots)) {
      if (this.slots[key]) this.slots[key].imageEnabled = next;
    }
    if (next) {
      const h = this._safeReadImageHash();
      if (h) this._lastPcImageHash = h;
      this.onLog('info', '已开启剪贴板图片同步');
    } else {
      this.onLog('info', '已关闭剪贴板图片同步');
    }
    this.onStateChange(this.getStatus());
    return this.getStatus();
  }

  isSlotImageEnabled(slot) {
    const key = String(slot || '').trim();
    const st = this.slots[key];
    if (st && typeof st.imageEnabled === 'boolean') return st.imageEnabled;
    if (typeof this._slotImagePrefs[key] === 'boolean') return this._slotImagePrefs[key];
    return this.imageSyncEnabled;
  }

  setSlotImageEnabled(slot, enabled) {
    const { key: target, st } = this._ensureSlotState(slot);
    const next = Boolean(enabled);
    st.imageEnabled = next;
    this._slotImagePrefs[target] = next;
    if (next) {
      const h = this._safeReadImageHash();
      if (h) this._lastPcImageHash = h;
      this.onLog('info', `已开启${this._slotLabel(target)}剪贴板图片同步`);
    } else {
      this.onLog('info', `已关闭${this._slotLabel(target)}剪贴板图片同步`);
    }
    this.onStateChange(this.getStatus());
    return this.getStatus();
  }

  /**
   * Whether incoming device pictures (e.g. NOTIFY_PICTURE) should auto-sync to PC clipboard.
   * @param {string} slot
   * @returns {boolean}
   */
  shouldAutoSyncIncomingImage(slot) {
    const key = String(slot || '').trim();
    const st = this.slots[key];
    return Boolean(this.isSlotImageEnabled(key) && st && st.enabled && !this.isRelayConnected(key));
  }

  /**
   * Mark whether vivorelay (port 8904 super clipboard) owns clipboard sync for this slot.
   * @param {string} slot
   * @param {boolean} connected
   */
  setRelayConnected(slot, connected) {
    const key = String(slot || '').trim();
    if (!key) return;
    if (connected) {
      this._relayConnectedSlots.add(key);
    } else {
      const wasRelay = this._relayConnectedSlots.delete(key);
      const st = this.slots[key];
      if (wasRelay && st && st.enabled) {
        this._sendRelayReady(key);
      }
    }
  }

  /**
   * @param {string} slot
   * @returns {boolean}
   */
  isRelayConnected(slot) {
    return this._relayConnectedSlots.has(String(slot || '').trim());
  }

  /**
   * Forward clipboard text captured by vivorelay to any connected non-relay devices.
   * @param {string} text
   * @param {string[]|Set<string>} [excludeSlots]
   * @returns {number}
   */
  forwardExternalClipboardText(text, excludeSlots = []) {
    const cleanText = String(text || '');
    if (!cleanText || normalizeClipboardText(cleanText) === normalizeClipboardText(this._lastPcText)) return 0;
    this._lastPcText = cleanText;

    const excludeSet = excludeSlots instanceof Set
      ? excludeSlots
      : new Set(Array.isArray(excludeSlots) ? excludeSlots.map((s) => String(s || '').trim()) : []);

    let sentCount = 0;
    const relaySyncedSlots = [];
    const forwardedSlots = [];
    const allSlots = Array.from(new Set([...Object.keys(this.slots), ...Object.keys(this.connectors || {})]));
    for (const s of allSlots) {
      const conn = this.connectors[s];
      if (!conn || conn.status !== 'connected') continue;
      const { st } = this._ensureSlotState(s);
      if (!st || !st.enabled) continue;
      if (excludeSet.has(s) || this.isRelayConnected(s)) {
        relaySyncedSlots.push(s);
        continue;
      }
      if (this._sendClipboardToSlot(s, cleanText)) {
        forwardedSlots.push(s);
        this.onLog('info', `已转发电脑剪贴板到${this._slotLabel(s)} (${cleanText.length} 字符)`);
        sentCount += 1;
      }
    }
    const allSynced = [...relaySyncedSlots, ...forwardedSlots];
    if (allSynced.length > 0) {
      this._recordTextSyncBatch(allSynced, 'pc->device', cleanText);
      if (relaySyncedSlots.length > 0) {
        this.onLog('info', `超级剪贴板已同步电脑文本 (${cleanText.length} 字符) 至: ${relaySyncedSlots.map((s) => this._slotLabel(s)).join('、')}`);
      }
      this.onStateChange(this.getStatus());
    }
    return sentCount;
  }

  _ensureSlotState(slot) {
    const key = String(slot || '').trim() || 'phone';
    if (!this.slots[key]) {
      this.slots[key] = {
        enabled: false,
        imageEnabled: typeof this._slotImagePrefs[key] === 'boolean' ? this._slotImagePrefs[key] : this.imageSyncEnabled,
        lastSyncAt: null,
        lastDirection: '',
        lastPreview: '',
        syncCount: 0,
      };
    }
    return { key, st: this.slots[key] };
  }

  _slotLabel(slot) {
    const conn = this.connectors && this.connectors[slot];
    const name = conn && conn.deviceInfo && conn.deviceInfo.mobileDeviceName;
    if (name) return name;
    return String(slot || '').toLowerCase().startsWith('pad') ? '平板' : '手机';
  }

  _bumpSlotSync(slot, direction, preview, now) {
    const { st } = this._ensureSlotState(slot);
    if (st) {
      st.lastSyncAt = now;
      st.lastDirection = direction;
      st.lastPreview = preview;
      st.syncCount += 1;
    }
  }

  _recordTextSyncBatch(slots, direction, text) {
    const slotList = Array.from(new Set((Array.isArray(slots) ? slots : [slots]).map((s) => String(s || '').trim()).filter(Boolean)));
    if (!slotList.length) return;
    const preview = text.length > 60 ? `${text.slice(0, 60)}...` : text;
    const now = new Date().toISOString();
    for (const s of slotList) {
      this._bumpSlotSync(s, direction, preview, now);
    }
    const storedText = text.length > MAX_CLIPBOARD_HISTORY_TEXT_CHARS
      ? text.slice(0, MAX_CLIPBOARD_HISTORY_TEXT_CHARS)
      : text;
    this.history.unshift({
      time: now,
      slot: slotList[0],
      ...(slotList.length > 1 ? { slots: slotList } : {}),
      direction,
      kind: 'text',
      length: text.length,
      preview,
      text: storedText,
    });
    if (this.history.length > 10) this.history.length = 10;
  }

  _recordSync(slot, direction, text) {
    this._recordTextSyncBatch([slot], direction, text);
  }

  _recordImageSyncBatch(slots, direction, imageEntry, { savedPath = '', source = '' } = {}) {
    const slotList = Array.from(new Set((Array.isArray(slots) ? slots : [slots]).map((s) => String(s || '').trim()).filter(Boolean)));
    if (!slotList.length) return;
    const now = imageEntry.time || new Date().toISOString();
    const sizeKb = Math.max(1, Math.round((imageEntry.size || 0) / 1024));
    const dim = imageEntry.width && imageEntry.height ? `${imageEntry.width}×${imageEntry.height}` : '';
    const preview = `[图片] ${imageEntry.fileName}${dim ? ` (${dim})` : ''}`;
    for (const s of slotList) {
      this._bumpSlotSync(s, direction, preview, now);
    }
    this.history.unshift({
      time: now,
      slot: slotList[0],
      ...(slotList.length > 1 ? { slots: slotList } : {}),
      direction,
      kind: 'image',
      imageId: imageEntry.id,
      mimeType: imageEntry.mimeType,
      width: imageEntry.width,
      height: imageEntry.height,
      size: imageEntry.size,
      sizeKb,
      fileName: imageEntry.fileName,
      savedPath: String(savedPath || ''),
      source: String(source || ''),
      length: imageEntry.size,
      preview,
    });
    if (this.history.length > 10) this.history.length = 10;
  }

  _recordImageSync(slot, direction, imageEntry, opts = {}) {
    this._recordImageSyncBatch([slot], direction, imageEntry, opts);
  }

  _sendRelayReady(slot) {
    const conn = this.connectors[slot];
    if (!conn || conn.status !== 'connected') return false;
    if (conn.mode === 'adb') return true;
    try {
      conn.sendWsMessage('RELAY_CONNECT_STATUS:0');
      this.onLog('info', `已向${this._slotLabel(slot)}发送剪贴板通道就绪信号 (RELAY_CONNECT_STATUS:0)`);
      return true;
    } catch (_) {
      return false;
    }
  }

  _sendClipboardToSlot(slot, text, { allowWhenRelayConnected = false } = {}) {
    if (!allowWhenRelayConnected && this.isRelayConnected(slot)) return false;
    const conn = this.connectors[slot];
    if (!conn || conn.status !== 'connected') return false;
    if (conn.mode === 'adb') {
      return Boolean(this.adbClipboard && this.adbClipboard.pushText(slot, text));
    }
    try {
      conn.sendWsMessage(`CLIPBOARD_TEXT:${text}`);
      return true;
    } catch (_) {
      return false;
    }
  }

  async _pushImageToSingleSlot(slot, imgObj, { allowWhenRelayConnected = false } = {}) {
    if (!allowWhenRelayConnected && this.isRelayConnected(slot)) return { ok: false, skipped: 'relay' };
    if (typeof this.pushImageToSlot !== 'function') return { ok: false, skipped: 'no-handler' };
    const conn = this.connectors[slot];
    if (!conn || conn.status !== 'connected') return { ok: false, skipped: 'disconnected' };
    try {
      const res = await this.pushImageToSlot(slot, conn, imgObj);
      if (!res) return { ok: false };
      const outName = (typeof res === 'object' && res.fileName) ? res.fileName : imgObj.fileName;
      if (outName) this._rememberPushedFileName(outName);
      if (Buffer.isBuffer(imgObj.buffer)) this._rememberFileHash(computeImageHash(imgObj.buffer));
      if (typeof res === 'object') {
        return {
          ok: res.ok !== false,
          fileName: outName,
          savedPath: res.savedPath || '',
          error: res.error || '',
        };
      }
      return { ok: true, fileName: outName, savedPath: '' };
    } catch (err) {
      this.onLog('warn', `推送剪贴板图片到${this._slotLabel(slot)}失败: ${err.message || err}`);
      return { ok: false, error: err.message || String(err) };
    }
  }

  _ensurePolling() {
    const anyEnabled = Object.values(this.slots).some((s) => Boolean(s && s.enabled));
    if (anyEnabled && !this._pollTimer) {
      this._pollTimer = setInterval(() => this._pollPcClipboard(), this.pollIntervalMs);
      if (typeof this._pollTimer.unref === 'function') {
        this._pollTimer.unref();
      }
    } else if (!anyEnabled && this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
  }

  setSlotEnabled(slot, enabled) {
    const { key: target, st } = this._ensureSlotState(slot);
    const next = Boolean(enabled);
    st.enabled = next;
    const conn = this.connectors && this.connectors[target];
    if (next) {
      this._lastPcText = this._safeReadText();
      if (this.isSlotImageEnabled(target)) {
        const h = this._safeReadImageHash();
        if (h) this._lastPcImageHash = h;
      }
      if (conn && conn.status === 'connected' && conn.mode === 'adb' && this.adbClipboard && conn.serial) {
        this.adbClipboard.ensureStarted(target, conn.serial).catch((err) => {
          this.onLog('warn', `ADB 剪贴板通道启动失败 (${target}): ${err.message}`);
        });
      } else if (!this.isRelayConnected(target)) {
        this._sendRelayReady(target);
      }
      this.onLog('info', `已开启${this._slotLabel(target)}剪贴板同步`);
    } else {
      if (this.adbClipboard) this.adbClipboard.stopSlot(target);
      this.onLog('info', `已关闭${this._slotLabel(target)}剪贴板同步`);
    }
    this._ensurePolling();
    this.onStateChange(this.getStatus());
    return this.getStatus();
  }

  onConnectorConnected(slot) {
    const { key: target, st } = this._ensureSlotState(slot);
    const conn = this.connectors && this.connectors[target];
    if (st && st.enabled && !this.isRelayConnected(target)) {
      if (conn && conn.mode === 'adb' && this.adbClipboard && conn.serial) {
        this.adbClipboard.ensureStarted(target, conn.serial).catch((err) => {
          this.onLog('warn', `ADB 剪贴板通道启动失败 (${target}): ${err.message}`);
        });
      } else {
        this._sendRelayReady(target);
      }
    }
    this.onStateChange(this.getStatus());
  }

  _applyIncomingDeviceClipboard(target, text) {
    const { st } = this._ensureSlotState(target);
    if (!st || !st.enabled || !text) {
      return false;
    }
    if (normalizeClipboardText(text) === normalizeClipboardText(this._lastPcText)) {
      return false;
    }
    const prevPcText = this._lastPcText;
    // Update _lastPcText before writeText to prevent echoing back on synchronous side effects;
    // roll back if writeText fails so the next poll won't push stale PC text back to the phone.
    this._lastPcText = text;
    const wrote = this._safeWriteText(text);
    if (!wrote) {
      this._lastPcText = prevPcText;
      this.onLog('warn', `写入电脑剪贴板失败 (${text.length} 字符)，已保留原同步基准`);
      return false;
    }
    this._recordSync(target, 'device->pc', text);
    this.onLog('info', `收到${this._slotLabel(target)}剪贴板 (${text.length} 字符)，已写入电脑`);

    for (const otherSlot of Object.keys(this.slots)) {
      if (otherSlot === target || this.isRelayConnected(otherSlot)) continue;
      if (this.slots[otherSlot] && this.slots[otherSlot].enabled) {
        if (this._sendClipboardToSlot(otherSlot, text)) {
          this._recordSync(otherSlot, 'relay', text);
          this.onLog('info', `已跨端转发剪贴板到${this._slotLabel(otherSlot)} (${text.length} 字符)`);
        }
      }
    }

    this.onStateChange(this.getStatus());
    return true;
  }

  async applyIncomingDeviceImage(slot, { buffer, mimeType = 'image/png', width = 0, height = 0, fileName = '', source = '' } = {}) {
    const target = String(slot || '').trim();
    if (!this.shouldAutoSyncIncomingImage(target)) return false;
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;
    if (buffer.length > this.maxImageBytes) {
      this.onLog('warn', `收到${this._slotLabel(target)}图片过大 (${(buffer.length / 1024 / 1024).toFixed(1)} MB)，已跳过自动写入剪贴板`);
      return false;
    }
    const detectedMime = detectImageMimeFromBuffer(buffer);
    if (!detectedMime) {
      this.onLog('warn', `收到${this._slotLabel(target)}非支持图片格式 (${fileName || mimeType})，已跳过`);
      return false;
    }
    const fileHash = computeImageHash(buffer);
    if (!fileHash || this._hasRecentFileHash(fileHash) || this._hasRecentPushedFileName(fileName) || fileHash === this._lastPcImageHash) {
      return false;
    }

    const prevHash = this._lastPcImageHash;
    this._lastPcImageHash = fileHash;
    this._lastPcText = '';
    const wrote = this._safeWriteImage(buffer);
    if (!wrote) {
      this._lastPcImageHash = prevHash;
      this.onLog('warn', `写入电脑剪贴板图片失败 (${Math.max(1, Math.round(buffer.length / 1024))} KB)`);
      return false;
    }
    this._rememberFileHash(fileHash);
    // Re-read clipboard hash after write because OS may convert PNG/JPEG to DIB bitmap.
    const postHash = this._safeReadImageHash();
    if (postHash) {
      this._lastPcImageHash = postHash;
    }

    const safeMime = detectedMime;
    const safeName = sanitizeImageFileName(fileName, safeMime);
    const imgEntry = this._storeImage({
      buffer,
      mimeType: safeMime,
      width,
      height,
      hash: this._lastPcImageHash,
      fileName: safeName,
      slot: target,
      direction: 'device->pc',
    });
    this._recordImageSync(target, 'device->pc', imgEntry, { source });
    this.onLog('info', `收到${this._slotLabel(target)}图片 (${Math.max(1, Math.round(buffer.length / 1024))} KB)，已写入电脑剪贴板`);

    // Relay to other enabled non-relay devices if pushImageToSlot is configured.
    if (typeof this.pushImageToSlot === 'function') {
      for (const otherSlot of Object.keys(this.slots)) {
        if (otherSlot === target || this.isRelayConnected(otherSlot)) continue;
        if (this.slots[otherSlot] && this.slots[otherSlot].enabled && this.isSlotImageEnabled(otherSlot)) {
          const r = await this._pushImageToSingleSlot(otherSlot, imgEntry);
          if (r.ok) {
            this._recordImageSync(otherSlot, 'relay', imgEntry, { savedPath: r.savedPath, source: 'relay' });
            this.onLog('info', `已跨端转发剪贴板图片到${this._slotLabel(otherSlot)} (${imgEntry.fileName})`);
          }
        }
      }
    }

    this.onStateChange(this.getStatus());
    return true;
  }

  handleAdbClipboardText(slot, text) {
    const key = String(slot || '').trim();
    if (!key || !text) return false;
    return this._applyIncomingDeviceClipboard(key, String(text));
  }

  handleDeviceMessage(slot, rawMsg) {
    const text = parseIncomingClipboardPayload(rawMsg);
    if (!text) return false;
    const { key: target } = this._ensureSlotState(slot);
    return this._applyIncomingDeviceClipboard(target, text);
  }

  _pollPcClipboard() {
    const allEnabledSlots = Object.keys(this.slots).filter(
      (s) => this.slots[s] && this.slots[s].enabled
    );
    if (!allEnabledSlots.length) return;
    const nonRelaySlots = allEnabledSlots.filter(
      (s) => !this.isRelayConnected(s) && this.connectors[s] && this.connectors[s].status === 'connected'
    );
    const relayConnectedSlots = allEnabledSlots.filter(
      (s) => this.isRelayConnected(s) && this.connectors[s] && this.connectors[s].status === 'connected'
    );
    if (!nonRelaySlots.length && !relayConnectedSlots.length) return;
    const current = this._safeReadText();
    if (current) {
      if (normalizeClipboardText(current) === normalizeClipboardText(this._lastPcText)) return;
      this._lastPcText = current;
      this._lastPcImageHash = '';

      const pushedNonRelay = [];
      for (const s of nonRelaySlots) {
        if (this._sendClipboardToSlot(s, current)) {
          pushedNonRelay.push(s);
          this.onLog('info', `电脑剪贴板变化 (${current.length} 字符)，已同步至${this._slotLabel(s)}`);
        }
      }
      if (pushedNonRelay.length > 0) {
        this._recordTextSyncBatch([...pushedNonRelay, ...relayConnectedSlots], 'pc->device', current);
        this.onStateChange(this.getStatus());
      } else if (relayConnectedSlots.length > 0) {
        this._recordTextSyncBatch(relayConnectedSlots, 'super', current);
        this.onLog('info', `超级剪贴板同步文本 (${current.length} 字符): ${relayConnectedSlots.map((s) => this._slotLabel(s)).join('、')}`);
        this.onStateChange(this.getStatus());
      }
      return;
    }

    // No plain text in clipboard: check image sync (avoids pushing rich-text bitmaps from Office/browsers).
    const imageEnabledNonRelay = nonRelaySlots.filter((s) => this.isSlotImageEnabled(s));
    const imageEnabledRelay = relayConnectedSlots.filter((s) => this.isSlotImageEnabled(s));
    const canUploadNonRelay = imageEnabledNonRelay.length > 0 && typeof this.pushImageToSlot === 'function';
    if ((!canUploadNonRelay && !imageEnabledRelay.length) || this._pushingImage) {
      return;
    }
    const img = this._safeReadImage(this._lastPcImageHash);
    if (!img || img.unchanged || !img.hash || img.hash === this._lastPcImageHash) return;
    if (!Buffer.isBuffer(img.buffer) || img.buffer.length === 0) return;

    this._lastPcImageHash = img.hash;
    this._lastPcText = '';
    if (img.buffer.length > this.maxImageBytes) {
      this.onLog('warn', `电脑剪贴板图片过大 (${(img.buffer.length / 1024 / 1024).toFixed(1)} MB)，已跳过自动同步（上限 ${(this.maxImageBytes / 1024 / 1024).toFixed(0)} MB）`);
      return;
    }

    const safeName = img.fileName || buildClipboardImageFileName(img.mimeType);
    const kb = Math.max(1, Math.round(img.buffer.length / 1024));
    if (!canUploadNonRelay) {
      const entry = this._storeImage({
        buffer: img.buffer,
        mimeType: img.mimeType,
        width: img.width,
        height: img.height,
        hash: img.hash,
        fileName: safeName,
        slot: imageEnabledRelay[0],
        direction: 'super',
      });
      this._recordImageSyncBatch(imageEnabledRelay, 'super', entry);
      this.onLog('info', `超级剪贴板同步图片 (${kb} KB): ${imageEnabledRelay.map((s) => this._slotLabel(s)).join('、')}`);
      this.onStateChange(this.getStatus());
      return;
    }

    this._pushingImage = true;
    const imgPayload = { ...img, fileName: safeName };
    Promise.resolve()
      .then(async () => {
        const pushedSlots = [];
        let lastSavedPath = '';
        for (const s of imageEnabledNonRelay) {
          const r = await this._pushImageToSingleSlot(s, imgPayload);
          if (r.ok) {
            pushedSlots.push({ slot: s, savedPath: r.savedPath || '', fileName: r.fileName || safeName });
            lastSavedPath = r.savedPath || lastSavedPath;
          }
        }
        if (pushedSlots.length > 0 || imageEnabledRelay.length > 0) {
          const allImgSlots = [...pushedSlots.map((x) => x.slot), ...imageEnabledRelay];
          const entry = this._storeImage({
            buffer: img.buffer,
            mimeType: img.mimeType,
            width: img.width,
            height: img.height,
            hash: img.hash,
            fileName: safeName,
            slot: allImgSlots[0],
            direction: 'pc->device',
          });
          this._recordImageSyncBatch(allImgSlots, 'pc->device', entry, { savedPath: lastSavedPath });
          this.onLog('info', `电脑剪贴板图片变化 (${kb} KB)，已同步至: ${allImgSlots.map((s) => this._slotLabel(s)).join('、')}`);
          this.onStateChange(this.getStatus());
        }
      })
      .catch((err) => {
        this.onLog('warn', `自动同步剪贴板图片异常: ${(err && err.message) || err}`);
      })
      .finally(() => {
        this._pushingImage = false;
      });
  }

  async _pushImageTargets(slot, imgObj) {
    if (!imgObj || !Buffer.isBuffer(imgObj.buffer) || imgObj.buffer.length === 0) {
      throw new Error('图片数据为空');
    }
    if (imgObj.buffer.length > this.maxImageBytes) {
      throw new Error(`图片过大（上限 ${(this.maxImageBytes / 1024 / 1024).toFixed(0)} MB）`);
    }
    if (typeof this.pushImageToSlot !== 'function') {
      throw new Error('当前环境未配置剪贴板图片推送通道');
    }
    const allSlots = Array.from(new Set([...Object.keys(this.slots), ...Object.keys(this.connectors || {})]));
    const targets = slot && slot !== 'both' && slot !== 'all' ? [slot] : allSlots;
    const safeName = sanitizeImageFileName(imgObj.fileName, imgObj.mimeType);
    const hash = imgObj.hash || computeImageHash(imgObj.buffer);
    const payload = {
      buffer: imgObj.buffer,
      mimeType: imgObj.mimeType || 'image/png',
      width: Number(imgObj.width) || 0,
      height: Number(imgObj.height) || 0,
      hash,
      fileName: safeName,
    };

    const pushedResults = [];
    let lastError = '';
    for (const s of targets) {
      const conn = this.connectors[s];
      if (!conn || conn.status !== 'connected') continue;
      this._ensureSlotState(s);
      const r = await this._pushImageToSingleSlot(s, payload, { allowWhenRelayConnected: true });
      if (r.ok) {
        pushedResults.push({ slot: s, savedPath: r.savedPath || '', fileName: r.fileName || safeName });
      } else if (r.error) {
        lastError = String(r.error);
      }
    }
    if (!pushedResults.length) {
      throw new Error(lastError ? `图片推送失败: ${lastError}` : '目标设备未连接');
    }

    const entry = this._storeImage({
      buffer: payload.buffer,
      mimeType: payload.mimeType,
      width: payload.width,
      height: payload.height,
      hash: payload.hash,
      fileName: safeName,
      slot: pushedResults[0].slot,
      direction: 'pc->device',
    });
    const pushedSlots = pushedResults.map((x) => x.slot);
    this._recordImageSyncBatch(pushedSlots, 'pc->device', entry, { savedPath: pushedResults[0].savedPath || '' });
    this.onLog('info', `已推送剪贴板图片 (${Math.max(1, Math.round(payload.buffer.length / 1024))} KB) 至: ${pushedSlots.join(', ')}`);
    this.onStateChange(this.getStatus());
    return {
      kind: 'image',
      pushedSlots,
      size: payload.buffer.length,
      width: payload.width,
      height: payload.height,
      fileName: safeName,
      imageId: entry.id,
      savedPath: pushedResults[0].savedPath || '',
    };
  }

  async pushNow(slot = 'both', explicitText = '', opts = {}) {
    const cleanText = explicitText ? String(explicitText) : '';
    const hasExplicitImg = Boolean(opts && Buffer.isBuffer(opts.imageBuffer) && opts.imageBuffer.length > 0);

    if (!cleanText && hasExplicitImg) {
      return this._pushImageTargets(slot, {
        buffer: opts.imageBuffer,
        mimeType: opts.mimeType || 'image/png',
        width: Number(opts.width) || 0,
        height: Number(opts.height) || 0,
        fileName: opts.fileName || '',
      });
    }

    let text = cleanText;
    if (!text) {
      const preferImage = Boolean(opts && opts.preferImage);
      const curText = this._safeReadText();
      if (preferImage) {
        const img = this._safeReadImage('');
        if (img && Buffer.isBuffer(img.buffer) && img.buffer.length > 0) {
          if (img.hash) this._lastPcImageHash = img.hash;
          return this._pushImageTargets(slot, img);
        }
        if (!curText) {
          throw new Error('当前电脑剪贴板中没有图片');
        }
        text = curText;
      } else if (curText) {
        text = curText;
      } else {
        const img = this._safeReadImage('');
        if (img && Buffer.isBuffer(img.buffer) && img.buffer.length > 0) {
          if (img.hash) this._lastPcImageHash = img.hash;
          return this._pushImageTargets(slot, img);
        }
        throw new Error('当前电脑剪贴板为空（支持文本与图片同步）');
      }
    }

    const allSlots = Array.from(new Set([...Object.keys(this.slots), ...Object.keys(this.connectors || {})]));
    const targets = slot && slot !== 'both' && slot !== 'all' ? [slot] : allSlots;
    const pushedSlots = [];
    this._lastPcText = text;
    for (const s of targets) {
      const conn = this.connectors[s];
      if (!conn || conn.status !== 'connected') continue;
      this._ensureSlotState(s);
      if (!this.isRelayConnected(s)) {
        this._sendRelayReady(s);
      }
      if (this._sendClipboardToSlot(s, text, { allowWhenRelayConnected: true })) {
        pushedSlots.push(s);
      }
    }
    if (!pushedSlots.length) {
      throw new Error('目标设备未连接');
    }
    this._recordTextSyncBatch(pushedSlots, 'pc->device', text);
    this.onLog('info', `已手动推送剪贴板 (${text.length} 字符) 至: ${pushedSlots.join(', ')}`);
    this.onStateChange(this.getStatus());
    return { kind: 'text', pushedSlots, length: text.length };
  }

  getImage(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    return this._imageStore.get(cleanId) || null;
  }

  copyHistoryImageToPc(id) {
    const entry = this.getImage(id);
    if (!entry || !Buffer.isBuffer(entry.buffer) || entry.buffer.length === 0) {
      throw new Error('剪贴板图片记录不存在或已过期');
    }
    const prevHash = this._lastPcImageHash;
    this._lastPcImageHash = entry.hash || computeImageHash(entry.buffer);
    const ok = this._safeWriteImage(entry.buffer);
    if (!ok) {
      this._lastPcImageHash = prevHash;
      throw new Error('写入电脑剪贴板图片失败');
    }
    const postHash = this._safeReadImageHash();
    if (postHash) {
      this._lastPcImageHash = postHash;
    }
    this.onLog('info', `已将历史剪贴板图片重新复制到电脑: ${entry.fileName}`);
    return {
      ok: true,
      id: entry.id,
      fileName: entry.fileName,
      size: entry.size,
      width: entry.width,
      height: entry.height,
    };
  }

  getStatus() {
    const slots = {};
    for (const key of Object.keys(this.slots)) {
      slots[key] = {
        ...this.slots[key],
        imageEnabled: this.isSlotImageEnabled(key),
        relayConnected: this.isRelayConnected(key),
      };
    }
    return {
      imageSyncEnabled: this.imageSyncEnabled,
      slots,
      history: this.history.slice(),
    };
  }

  copyHistoryTextToPc(text) {
    const cleanText = String(text || '');
    if (!cleanText) {
      throw new Error('文本内容为空');
    }
    const prev = this._lastPcText;
    this._lastPcText = cleanText;
    const ok = this._safeWriteText(cleanText);
    if (!ok) {
      this._lastPcText = prev;
      throw new Error('写入电脑剪贴板文本失败');
    }
    return { ok: true, length: cleanText.length };
  }

  stop() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
    this._imageStore.clear();
    this._recentFileHashes.clear();
    this._recentPushedFileNames.clear();
    if (this.adbClipboard) {
      this.adbClipboard.stopAll();
    }
  }
}

module.exports = {
  ClipboardSyncManager,
  parseIncomingClipboardPayload,
  computeImageHash,
  buildClipboardImageFileName,
  detectImageMimeFromBuffer,
  sanitizeImageFileName,
  MAX_CLIPBOARD_IMAGE_BYTES,
};
