'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const NOISE_NOTIFICATION_PACKAGES = new Set([
  'android',
  'com.android.systemui',
  'com.android.providers.downloads',
  'com.genymobile.scrcpy',
]);

function parseDumpsysNotifications(stdout = '') {
  const text = String(stdout || '');
  if (!text) return [];
  const blocks = text.split(/(?=\s*NotificationRecord\()/);
  const results = [];
  const seenKeys = new Set();

  for (const blk of blocks) {
    if (!blk.includes('NotificationRecord(')) continue;
    const pkgMatch = blk.match(/\bpkg=([^\s]+)/);
    const keyMatch = blk.match(/\bkey=([^\s]+)/);
    const pkg = pkgMatch ? pkgMatch[1].trim() : '';
    const key = keyMatch ? keyMatch[1].trim() : '';
    if (!pkg || !key || seenKeys.has(key)) continue;
    if (NOISE_NOTIFICATION_PACKAGES.has(pkg)) continue;

    // Skip ongoing foreground service notifications unless they look like SMS/messaging
    const isOngoing = /\bflags=[^\n]*\bONGOING_EVENT\b|\bisOngoing=true/i.test(blk);
    if (isOngoing && !/(mms|sms|messaging|telecom|incallui)/i.test(pkg)) continue;

    const titleMatch =
      blk.match(/android\.title=String\s*\(([^)\r\n]+)\)/) ||
      blk.match(/android\.title=([^\r\n]+)/);
    const textMatch =
      blk.match(/android\.bigText=String\s*\(([^)\r\n]+)\)/) ||
      blk.match(/android\.text=String\s*\(([^)\r\n]+)\)/) ||
      blk.match(/android\.text=([^\r\n]+)/);

    const cleanVal = (m) => {
      if (!m || !m[1]) return '';
      const s = m[1].trim();
      if (s === 'null' || s === '""') return '';
      return s;
    };

    const title = cleanVal(titleMatch);
    const content = cleanVal(textMatch);
    if (!title && !content) continue;
    if (/^\s*$/.test(`${title}${content}`)) continue;

    const postMatch = blk.match(/\bpostTime=(\d+)/);
    const postTime = postMatch ? Number(postMatch[1]) || 0 : 0;

    seenKeys.add(key);
    results.push({
      key,
      packageName: pkg,
      appName: pkg.split('.').pop() || pkg,
      title,
      content,
      postTime,
    });
  }
  return results;
}

function extractAdbVerifyCode(title = '', content = '') {
  const combined = `${title || ''} ${content || ''}`.trim();
  if (!combined) return null;
  if (!/(验证码|校验码|动态码|动态密码|确认码|安全码|verification\s*code|otp|one[-\s]?time|passcode|\bcode\b)/i.test(combined)) {
    return null;
  }
  const codeMatch =
    combined.match(/(?:验证码|校验码|动态码|动态密码|确认码|code|otp|passcode)[^0-9A-Za-z]{0,12}(\d{4,8})\b/i) ||
    combined.match(/\b(\d{4,8})\b/);
  if (!codeMatch || !codeMatch[1]) return null;
  const signMatch = combined.match(/【([^】]{1,24})】/) || combined.match(/\[([^\]]{1,24})\]/);
  return {
    code: codeMatch[1],
    sign: signMatch ? signMatch[1].trim() : '',
    content: combined,
  };
}

function parseDumpsysTelephony(stdout = '') {
  const text = String(stdout || '');
  const stateMatch = text.match(/\bmCallState=(\d+)/);
  const numMatch = text.match(/\bmCallIncomingNumber=([^\r\n]*)/);
  const callState = stateMatch ? Number(stateMatch[1]) : 0;
  let number = numMatch ? numMatch[1].trim() : '';
  if (number === 'null' || number === '""') number = '';
  return { callState, number };
}

function parseRecentMediaOutput(stdout = '') {
  const items = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const size = Math.max(0, Number(parts[0]) || 0);
    const mtimeMs = Math.max(0, Number(parts[1]) || 0) * 1000;
    const filePath = parts.slice(2).join('\t').trim();
    if (!filePath || !filePath.startsWith('/')) continue;
    if (!/\.(jpe?g|png|webp|heic)$/i.test(filePath)) continue;
    items.push({
      path: filePath,
      fileName: path.posix.basename(filePath),
      size,
      mtimeMs,
    });
  }
  return items.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

class AdbTaskRelayMonitor {
  constructor({ adbManager, taskRelay, pollIntervalMs = 4500, isMirroring = null, onLog = () => {} } = {}) {
    this.adbManager = adbManager;
    this.taskRelay = taskRelay;
    this.pollIntervalMs = Math.max(800, Number(pollIntervalMs) || 4500);
    this.isMirroring = typeof isMirroring === 'function' ? isMirroring : () => false;
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this._slots = new Map(); // slot -> { conn, serial, timer, initTimer, busy, initialized, knownKeys, lastMediaTs, lastCallState, lastPollAt }
  }

  startSlot(slot, conn, serial) {
    const key = String(slot || '').trim();
    const cleanSerial = String(serial || '').trim();
    if (!key || !cleanSerial || !this.adbManager || !this.taskRelay) return;

    this.stopSlot(key);
    const entry = {
      slot: key,
      conn,
      serial: cleanSerial,
      timer: null,
      initTimer: null,
      busy: false,
      initialized: false,
      knownKeys: new Set(),
      lastMediaTs: 0,
      lastCallState: 0,
      lastPollAt: 0,
    };
    this._slots.set(key, entry);

    const tick = () => {
      this._pollSlot(entry).catch(() => {});
    };
    entry.initTimer = setTimeout(() => {
      entry.initTimer = null;
      if (this._slots.get(key) === entry) tick();
    }, 1500);
    if (typeof entry.initTimer.unref === 'function') entry.initTimer.unref();
    entry.timer = setInterval(tick, this.pollIntervalMs);
    if (typeof entry.timer.unref === 'function') entry.timer.unref();
    this.onLog('info', `已启动通用 ADB 免装任务接力监听 (${key}, ${cleanSerial})`);
  }

  stopSlot(slot) {
    const key = String(slot || '').trim();
    const entry = this._slots.get(key);
    if (!entry) return;
    if (entry.initTimer) {
      clearTimeout(entry.initTimer);
      entry.initTimer = null;
    }
    if (entry.timer) {
      clearInterval(entry.timer);
      entry.timer = null;
    }
    this._slots.delete(key);
  }

  stopAll() {
    for (const key of Array.from(this._slots.keys())) {
      this.stopSlot(key);
    }
  }

  async _readRemoteBytes(serial, remotePath) {
    if (typeof this.adbManager.pullPath !== 'function') return null;
    const tmpFile = path.join(os.tmpdir(), `vivo-adb-pic-${Date.now()}-${crypto.randomBytes(3).toString('hex')}${path.extname(remotePath) || '.jpg'}`);
    try {
      await this.adbManager.pullPath(serial, remotePath, tmpFile, 15000);
      return fs.readFileSync(tmpFile);
    } catch (_) {
      return null;
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  }

  async _pollSlot(entry) {
    if (entry.busy) return;
    if (!entry.conn || entry.conn.status !== 'connected' || entry.conn.mode !== 'adb') {
      this.stopSlot(entry.slot);
      return;
    }
    if (typeof this.taskRelay.isDeviceEnabled === 'function' && !this.taskRelay.isDeviceEnabled(entry.slot)) {
      return;
    }
    const now = Date.now();
    if (entry.initialized && this.isMirroring(entry.slot) && now - (entry.lastPollAt || 0) < 10000) {
      return;
    }

    entry.busy = true;
    entry.lastPollAt = now;
    try {
      const serial = entry.conn.serial || entry.serial;
      const mediaCmd =
        'for d in /storage/emulated/0/Pictures/Screenshots /storage/emulated/0/DCIM/Screenshots /storage/emulated/0/DCIM/Camera; do ' +
        '[ -d "$d" ] && ls -1t "$d" 2>/dev/null | head -n 4 | while IFS= read -r f; do stat -L -c "%s\t%Y\t%n" -- "$d/$f" 2>/dev/null; done; ' +
        'done';

      const [notifOut, telOut, mediaOut] = await Promise.all([
        this.adbManager._safeShell(serial, ['dumpsys', 'notification', '--noredact']),
        this.adbManager._safeShell(serial, ['dumpsys', 'telephony.registry']),
        this.adbManager._safeShell(serial, [mediaCmd]),
      ]);

      const notifs = parseDumpsysNotifications(notifOut);
      const tel = parseDumpsysTelephony(telOut);
      const mediaList = parseRecentMediaOutput(mediaOut);

      if (!entry.initialized) {
        entry.initialized = true;
        for (const n of notifs) entry.knownKeys.add(n.key);
        entry.lastMediaTs = mediaList.length ? mediaList[0].mtimeMs : Date.now();
        entry.lastCallState = tel.callState;
        return;
      }

      // 1. Notifications & verification codes
      const currentKeys = new Set(notifs.map((n) => n.key));
      for (const n of notifs) {
        if (entry.knownKeys.has(n.key)) continue;
        entry.knownKeys.add(n.key);
        const vc = extractAdbVerifyCode(n.title, n.content);
        if (vc && typeof this.taskRelay.ingestAdbVerifyCode === 'function') {
          this.taskRelay.ingestAdbVerifyCode(entry.slot, entry.conn, {
            code: vc.code,
            sign: vc.sign || n.appName,
            content: vc.content,
          });
        } else if (typeof this.taskRelay.ingestAdbNotification === 'function') {
          this.taskRelay.ingestAdbNotification(entry.slot, entry.conn, n);
        }
      }
      if (entry.knownKeys.size > 200) {
        entry.knownKeys = currentKeys;
      }

      // 2. Telephony call state
      if (tel.callState !== entry.lastCallState) {
        entry.lastCallState = tel.callState;
        if (typeof this.taskRelay.ingestAdbCallState === 'function') {
          this.taskRelay.ingestAdbCallState(entry.slot, entry.conn, tel);
        }
      }

      // 3. Screenshots / Camera photos
      const newest = mediaList.find((m) => m.mtimeMs > entry.lastMediaTs && m.size > 0 && m.size <= 20 * 1024 * 1024);
      if (newest) {
        entry.lastMediaTs = Math.max(entry.lastMediaTs, newest.mtimeMs);
        const buf = await this._readRemoteBytes(serial, newest.path);
        if (buf && typeof this.taskRelay.ingestAdbPicture === 'function') {
          this.taskRelay.ingestAdbPicture(entry.slot, entry.conn, {
            path: newest.path,
            fileName: newest.fileName,
            buffer: buf,
            size: newest.size || buf.length,
          });
        }
      }
    } finally {
      entry.busy = false;
    }
  }
}

module.exports = {
  parseDumpsysNotifications,
  extractAdbVerifyCode,
  parseDumpsysTelephony,
  parseRecentMediaOutput,
  AdbTaskRelayMonitor,
};
