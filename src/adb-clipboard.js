'use strict';

const fs = require('fs');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { SCRCPY_VERSION, resolveScrcpyServerPath } = require('./scrcpy-mirror');

const SCRCPY_CLIPBOARD_DEVICE_JAR_PATH = '/data/local/tmp/scrcpy-clip-server.jar';
const MAX_CLIPBOARD_BYTES = 256 * 1024;

function encodeScrcpyGetClipboard(copyKey = 0) {
  return Buffer.from([8, Number(copyKey) & 0xff]);
}

function encodeScrcpySetClipboard(text, { sequence = 0n, paste = false } = {}) {
  let utf8 = Buffer.from(String(text || ''), 'utf8');
  if (utf8.length > MAX_CLIPBOARD_BYTES) {
    utf8 = utf8.subarray(0, MAX_CLIPBOARD_BYTES);
  }
  const buf = Buffer.allocUnsafe(14 + utf8.length);
  buf.writeUInt8(9, 0); // ControlMessage.TYPE_SET_CLIPBOARD
  buf.writeBigUInt64BE(BigInt(sequence || 0), 1);
  buf.writeUInt8(paste ? 1 : 0, 9);
  buf.writeUInt32BE(utf8.length, 10);
  utf8.copy(buf, 14);
  return buf;
}

/**
 * Incremental parser for scrcpy DeviceMessage stream on the control socket:
 * - TYPE_CLIPBOARD (0): 1B type + 4B uint32BE len + utf8 text
 * - TYPE_ACK_CLIPBOARD (1): 1B type + 8B uint64BE sequence
 * - TYPE_UHID_OUTPUT (2): 1B type + 2B uint16BE id + 2B uint16BE size + data
 */
class ScrcpyDeviceMessageParser {
  constructor({ expectDummyByte = false, onClipboard = () => {}, onAckClipboard = () => {}, onError = () => {} } = {}) {
    this.expectDummyByte = Boolean(expectDummyByte);
    this.onClipboard = typeof onClipboard === 'function' ? onClipboard : () => {};
    this.onAckClipboard = typeof onAckClipboard === 'function' ? onAckClipboard : () => {};
    this.onError = typeof onError === 'function' ? onError : () => {};
    this._buf = Buffer.alloc(0);
    this._gotDummy = !this.expectDummyByte;
  }

  push(chunk) {
    if (!Buffer.isBuffer(chunk) || chunk.length === 0) return;
    this._buf = this._buf.length > 0 ? Buffer.concat([this._buf, chunk]) : Buffer.from(chunk);

    if (!this._gotDummy) {
      if (this._buf.length < 1) return;
      this._buf = this._buf.subarray(1);
      this._gotDummy = true;
    }

    while (this._buf.length >= 1) {
      const msgType = this._buf[0];
      if (msgType === 0) {
        if (this._buf.length < 5) return;
        const len = this._buf.readUInt32BE(1);
        if (len > 4 * 1024 * 1024) {
          this.onError(new Error(`scrcpy 剪贴板消息长度异常: ${len}`));
          this._buf = Buffer.alloc(0);
          return;
        }
        if (this._buf.length < 5 + len) return;
        const text = this._buf.subarray(5, 5 + len).toString('utf8');
        this._buf = this._buf.subarray(5 + len);
        this.onClipboard(text);
        continue;
      }

      if (msgType === 1) {
        if (this._buf.length < 9) return;
        const seq = this._buf.readBigUInt64BE(1);
        this._buf = this._buf.subarray(9);
        this.onAckClipboard(seq);
        continue;
      }

      if (msgType === 2) {
        if (this._buf.length < 5) return;
        const size = this._buf.readUInt16BE(3);
        if (this._buf.length < 5 + size) return;
        this._buf = this._buf.subarray(5 + size);
        continue;
      }

      this.onError(new Error(`未知 scrcpy DeviceMessage 类型: ${msgType}`));
      this._buf = Buffer.alloc(0);
      return;
    }
  }
}

function getFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

class AdbClipboardSession {
  constructor({
    adbManager,
    serial,
    slot,
    serverPath = null,
    onClipboard = () => {},
    onLog = () => {},
    onExit = () => {},
  }) {
    this.adbManager = adbManager;
    this.serial = serial;
    this.slot = slot;
    this.serverPath = serverPath || resolveScrcpyServerPath();
    this.onClipboard = typeof onClipboard === 'function' ? onClipboard : () => {};
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this.onExit = typeof onExit === 'function' ? onExit : () => {};

    this.running = false;
    this._scid = '';
    this._localPort = 0;
    this._proc = null;
    this._sock = null;
    this._parser = null;
    this._seq = 1n;
  }

  _connectWithRetry(port, maxAttempts = 40) {
    return new Promise((resolve, reject) => {
      let attempt = 0;
      const tryOnce = () => {
        if (!this.running) {
          reject(new Error('ADB 剪贴板会话已停止'));
          return;
        }
        attempt += 1;
        const sock = net.connect({ host: '127.0.0.1', port });
        let settled = false;
        let gotFirst = false;

        const retryOrFail = (err) => {
          if (settled) return;
          settled = true;
          sock.destroy();
          if (attempt >= maxAttempts || !this.running) {
            reject(err || new Error('连接 ADB 剪贴板控制通道超时'));
            return;
          }
          setTimeout(tryOnce, 120);
        };

        const timer = setTimeout(() => retryOrFail(new Error('ADB 剪贴板握手超时')), 1200);
        sock.once('data', (firstChunk) => {
          clearTimeout(timer);
          gotFirst = true;
          settled = true;
          resolve({ sock, firstChunk });
        });
        sock.once('error', (err) => {
          clearTimeout(timer);
          retryOrFail(err);
        });
        sock.once('close', () => {
          clearTimeout(timer);
          if (!gotFirst) retryOrFail(new Error('ADB 剪贴板通道尚未就绪'));
        });
      };
      tryOnce();
    });
  }

  async start() {
    if (this.running) return;
    if (!this.adbManager || !this.serial) throw new Error('缺少 ADB 设备参数');
    if (!this.serverPath || !fs.existsSync(this.serverPath)) {
      throw new Error('未找到 scrcpy-server.jar');
    }

    this.running = true;
    try {
      await this.adbManager.runAdb(['-s', this.serial, 'push', this.serverPath, SCRCPY_CLIPBOARD_DEVICE_JAR_PATH], 15000);
      const scidNum = crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff;
      this._scid = scidNum.toString(16).padStart(8, '0');
      this._localPort = await getFreeLocalPort();
      await this.adbManager.runAdb(
        ['-s', this.serial, 'forward', `tcp:${this._localPort}`, `localabstract:scrcpy_${this._scid}`],
        5000
      );

      const serverArgs = [
        '-s',
        this.serial,
        'shell',
        `CLASSPATH=${SCRCPY_CLIPBOARD_DEVICE_JAR_PATH}`,
        'app_process',
        '/',
        'com.genymobile.scrcpy.Server',
        SCRCPY_VERSION,
        `scid=${this._scid}`,
        'log_level=warn',
        'video=false',
        'audio=false',
        'control=true',
        'tunnel_forward=true',
        'stay_awake=false',
        'power_on=false',
        'clipboard_autosync=true',
        'cleanup=false',
        'send_dummy_byte=true',
        'send_device_meta=false',
        'send_stream_meta=false',
        'send_frame_meta=false',
      ];

      const proc = spawn(this.adbManager.adbPath, serverArgs, {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      this._proc = proc;
      proc.on('close', (code) => {
        if (this._proc !== proc) return;
        this._proc = null;
        if (this.running) {
          this.stop();
          this.onExit(`process-exit-${code}`);
        }
      });
      proc.on('error', () => {
        if (this._proc !== proc) return;
        this._proc = null;
        if (this.running) {
          this.stop();
          this.onExit('process-error');
        }
      });

      const { sock, firstChunk } = await this._connectWithRetry(this._localPort);
      if (!this.running) {
        sock.destroy();
        return;
      }
      this._sock = sock;
      this._parser = new ScrcpyDeviceMessageParser({
        expectDummyByte: true,
        onClipboard: (text) => {
          if (this.running && text) this.onClipboard(text);
        },
        onError: (err) => {
          this.onLog('warn', `ADB 剪贴板消息解析异常 (${this.slot}): ${err.message}`);
        },
      });
      this._parser.push(firstChunk);

      sock.on('data', (chunk) => {
        if (this.running && this._sock === sock && this._parser) {
          this._parser.push(chunk);
        }
      });
      sock.on('close', () => {
        if (this._sock !== sock) return;
        this._sock = null;
        if (this.running) {
          this.stop();
          this.onExit('socket-closed');
        }
      });
      sock.on('error', () => {
        if (this._sock !== sock) return;
        this._sock = null;
        if (this.running) {
          this.stop();
          this.onExit('socket-error');
        }
      });
      this.onLog('info', `已启动通用 ADB 常驻双向剪贴板通道 (${this.slot}, ${this.serial})`);
    } catch (err) {
      this.stop();
      throw err;
    }
  }

  pushText(text, { paste = false } = {}) {
    if (!this.running || !this._sock || this._sock.destroyed || !this._sock.writable) {
      return false;
    }
    try {
      this._seq += 1n;
      const frame = encodeScrcpySetClipboard(text, { sequence: this._seq, paste });
      this._sock.write(frame);
      return true;
    } catch (_) {
      return false;
    }
  }

  stop() {
    if (!this.running && !this._proc && !this._sock) return;
    this.running = false;
    if (this._sock) {
      try { this._sock.destroy(); } catch (_) {}
      this._sock = null;
    }
    const proc = this._proc;
    this._proc = null;
    if (proc && !proc.killed) {
      try { proc.kill(); } catch (_) {}
    }
    if (this._localPort && this.adbManager && this.serial) {
      const p = this._localPort;
      this._localPort = 0;
      this.adbManager.runAdb(['-s', this.serial, 'forward', '--remove', `tcp:${p}`], 2500).catch(() => {});
    }
  }
}

class AdbClipboardManager {
  constructor({ adbManager, onDeviceClipboard = () => {}, onLog = () => {} } = {}) {
    this.adbManager = adbManager;
    this.onDeviceClipboard = typeof onDeviceClipboard === 'function' ? onDeviceClipboard : () => {};
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this.sessions = new Map();
    this._starting = new Map();
    this._gen = 0;
  }

  async ensureStarted(slot, serial) {
    const key = String(slot || '').trim();
    const cleanSerial = String(serial || '').trim();
    if (!key || !cleanSerial) return false;

    const existing = this.sessions.get(key);
    if (existing && existing.running && existing.serial === cleanSerial) {
      return true;
    }
    if (existing) {
      existing.stop();
      this.sessions.delete(key);
    }
    if (this._starting.has(key)) {
      return this._starting.get(key);
    }

    const myGen = this._gen;
    const p = (async () => {
      const sess = new AdbClipboardSession({
        adbManager: this.adbManager,
        serial: cleanSerial,
        slot: key,
        onClipboard: (text) => this.onDeviceClipboard(key, text),
        onLog: this.onLog,
        onExit: () => {
          if (this.sessions.get(key) === sess) {
            this.sessions.delete(key);
          }
        },
      });
      await sess.start();
      if (this._gen !== myGen) {
        try { sess.stop(); } catch (_) {}
        return false;
      }
      this.sessions.set(key, sess);
      return true;
    })();
    this._starting.set(key, p);
    try {
      return await p;
    } finally {
      if (this._starting.get(key) === p) {
        this._starting.delete(key);
      }
    }
  }

  pushText(slot, text, opts = {}) {
    const key = String(slot || '').trim();
    const sess = this.sessions.get(key);
    if (!sess || !sess.running) return false;
    return sess.pushText(text, opts);
  }

  stopSlot(slot) {
    const key = String(slot || '').trim();
    const sess = this.sessions.get(key);
    if (sess) {
      sess.stop();
      this.sessions.delete(key);
    }
  }

  stopAll() {
    this._gen += 1;
    for (const sess of this.sessions.values()) {
      try { sess.stop(); } catch (_) {}
    }
    this.sessions.clear();
  }
}

module.exports = {
  encodeScrcpyGetClipboard,
  encodeScrcpySetClipboard,
  ScrcpyDeviceMessageParser,
  AdbClipboardSession,
  AdbClipboardManager,
};
