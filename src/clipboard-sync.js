'use strict';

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
 * Independent dual-device (phone / pad) clipboard sync over 10380 WS (`RELAY_CONNECT_STATUS:0` + `CLIPBOARD_TEXT:`).
 */
class ClipboardSyncManager {
  constructor({
    connectors,
    adbClipboard = null,
    readText = () => '',
    writeText = () => false,
    pollIntervalMs = 600,
    onLog = () => {},
    onStateChange = () => {},
  }) {
    this.connectors = connectors || {};
    this.adbClipboard = adbClipboard || null;
    this.readText = typeof readText === 'function' ? readText : () => '';
    this.writeText = typeof writeText === 'function' ? writeText : () => false;
    this.pollIntervalMs = Math.max(250, Number(pollIntervalMs) || 600);
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this.onStateChange = typeof onStateChange === 'function' ? onStateChange : () => {};

    this.slots = {
      phone: { enabled: false, lastSyncAt: null, lastDirection: '', lastPreview: '', syncCount: 0 },
      pad: { enabled: false, lastSyncAt: null, lastDirection: '', lastPreview: '', syncCount: 0 },
    };
    this.history = [];
    this._lastPcText = '';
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

  /**
   * Suppress echoing a PC clipboard change back to connected devices (e.g. auto-copied SMS code).
   * @param {string} text
   */
  suppressNextEcho(text) {
    this._lastPcText = String(text || '');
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
    if (!cleanText || cleanText === this._lastPcText) return 0;
    this._lastPcText = cleanText;

    const excludeSet = excludeSlots instanceof Set
      ? excludeSlots
      : new Set(Array.isArray(excludeSlots) ? excludeSlots.map((s) => String(s || '').trim()) : []);

    let sentCount = 0;
    const allSlots = Array.from(new Set([...Object.keys(this.slots), ...Object.keys(this.connectors || {})]));
    for (const s of allSlots) {
      if (excludeSet.has(s) || this.isRelayConnected(s)) continue;
      const conn = this.connectors[s];
      if (!conn || conn.status !== 'connected') continue;
      this._ensureSlotState(s);
      if (this._sendClipboardToSlot(s, cleanText)) {
        this._recordSync(s, 'pc->device', cleanText);
        this.onLog('info', `已转发电脑剪贴板到${this._slotLabel(s)} (${cleanText.length} 字符)`);
        sentCount += 1;
      }
    }
    if (sentCount > 0) {
      this.onStateChange(this.getStatus());
    }
    return sentCount;
  }

  _ensureSlotState(slot) {
    const key = String(slot || '').trim() || 'phone';
    if (!this.slots[key]) {
      this.slots[key] = { enabled: false, lastSyncAt: null, lastDirection: '', lastPreview: '', syncCount: 0 };
    }
    return { key, st: this.slots[key] };
  }

  _slotLabel(slot) {
    const conn = this.connectors && this.connectors[slot];
    const name = conn && conn.deviceInfo && conn.deviceInfo.mobileDeviceName;
    if (name) return name;
    return String(slot || '').toLowerCase().startsWith('pad') ? '平板' : '手机';
  }

  _recordSync(slot, direction, text) {
    const preview = text.length > 60 ? `${text.slice(0, 60)}...` : text;
    const now = new Date().toISOString();
    const { st } = this._ensureSlotState(slot);
    if (st) {
      st.lastSyncAt = now;
      st.lastDirection = direction;
      st.lastPreview = preview;
      st.syncCount += 1;
    }
    this.history.unshift({
      time: now,
      slot,
      direction,
      length: text.length,
      preview,
    });
    if (this.history.length > 10) this.history.length = 10;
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

  _sendClipboardToSlot(slot, text) {
    if (this.isRelayConnected(slot)) return false;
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
      if (conn && conn.status === 'connected' && conn.mode === 'adb' && this.adbClipboard && conn.serial) {
        this.adbClipboard.ensureStarted(target, conn.serial).catch((err) => {
          this.onLog('warn', `ADB 剪贴板通道启动失败 (${target}): ${err.message}`);
        });
      } else {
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
    const enabledSlots = Object.keys(this.slots).filter(
      (s) => this.slots[s] && this.slots[s].enabled && !this.isRelayConnected(s)
    );
    if (!enabledSlots.length) return;
    const current = this._safeReadText();
    if (!current || normalizeClipboardText(current) === normalizeClipboardText(this._lastPcText)) return;
    this._lastPcText = current;

    let pushed = false;
    for (const s of enabledSlots) {
      if (this._sendClipboardToSlot(s, current)) {
        this._recordSync(s, 'pc->device', current);
        this.onLog('info', `电脑剪贴板变化 (${current.length} 字符)，已同步至${this._slotLabel(s)}`);
        pushed = true;
      }
    }
    if (pushed) {
      this.onStateChange(this.getStatus());
    }
  }

  pushNow(slot = 'both', explicitText = '') {
    const text = explicitText ? String(explicitText) : this._safeReadText();
    if (!text) {
      throw new Error('当前电脑剪贴板为空（仅支持文本同步）');
    }
    const allSlots = Array.from(new Set([...Object.keys(this.slots), ...Object.keys(this.connectors || {})]));
    const targets = slot && slot !== 'both' && slot !== 'all' ? [slot] : allSlots;
    const pushedSlots = [];
    this._lastPcText = text;
    for (const s of targets) {
      const conn = this.connectors[s];
      if (!conn || conn.status !== 'connected') continue;
      this._ensureSlotState(s);
      this._sendRelayReady(s);
      if (this._sendClipboardToSlot(s, text)) {
        this._recordSync(s, 'pc->device', text);
        pushedSlots.push(s);
      }
    }
    if (!pushedSlots.length) {
      throw new Error('目标设备未连接');
    }
    this.onLog('info', `已手动推送剪贴板 (${text.length} 字符) 至: ${pushedSlots.join(', ')}`);
    this.onStateChange(this.getStatus());
    return { pushedSlots, length: text.length };
  }

  getStatus() {
    const slots = {};
    for (const key of Object.keys(this.slots)) {
      slots[key] = { ...this.slots[key] };
    }
    return {
      slots,
      history: this.history.slice(),
    };
  }

  stop() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
    if (this.adbClipboard) {
      this.adbClipboard.stopAll();
    }
  }
}

module.exports = {
  ClipboardSyncManager,
  parseIncomingClipboardPayload,
};
