'use strict';

const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const http = require('http');
const path = require('path');
const QRCode = require('qrcode');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_LISTENER_BACKPRESSURE_BYTES = 256 * 1024;
const MAX_WS_PAYLOAD_BYTES = 4 * 1024 * 1024;
const VALID_SAMPLE_RATES = new Set([24000, 44100, 48000]);
const VALID_CHANNELS = new Set([1, 2]);
const VALID_SOURCES = new Set(['wasapi-system', 'wasapi-process', 'loopback', 'mic', 'tone']);

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function timingSafeTokenMatch(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || !sb) return false;
  const ba = Buffer.from(sa, 'utf8');
  const bb = Buffer.from(sb, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function buildWsFrame(opcode, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '');
  const len = buf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, buf]);
}

function buildWsTextFrame(text) {
  return buildWsFrame(0x01, Buffer.from(String(text || ''), 'utf8'));
}

function buildWsBinaryFrame(buf) {
  return buildWsFrame(0x02, buf);
}

function buildWsPongFrame(payload) {
  return buildWsFrame(0x0a, payload || Buffer.alloc(0));
}

function parseWsFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      const bigLen = buffer.readBigUInt64BE(cursor);
      if (bigLen > BigInt(MAX_WS_PAYLOAD_BYTES)) {
        return { frames, rest: Buffer.alloc(0), error: 'WebSocket frame too large' };
      }
      payloadLen = Number(bigLen);
      cursor += 8;
    }

    if (payloadLen > MAX_WS_PAYLOAD_BYTES) {
      return { frames, rest: Buffer.alloc(0), error: 'WebSocket frame too large' };
    }

    let maskKey = null;
    if (masked) {
      if (cursor + 4 > buffer.length) break;
      maskKey = buffer.subarray(cursor, cursor + 4);
      cursor += 4;
    }
    if (cursor + payloadLen > buffer.length) break;

    const payload = Buffer.from(buffer.subarray(cursor, cursor + payloadLen));
    if (maskKey) {
      for (let i = 0; i < payload.length; i += 1) {
        payload[i] ^= maskKey[i & 3];
      }
    }
    frames.push({ fin, opcode, payload });
    offset = cursor + payloadLen;
  }
  return {
    frames,
    rest: offset < buffer.length ? buffer.subarray(offset) : Buffer.alloc(0),
    error: '',
  };
}

function acceptWsUpgrade(req, socket) {
  const key = String((req && req.headers && req.headers['sec-websocket-key']) || '').trim();
  if (!key) {
    try {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    } catch (_) {}
    try { socket.destroy(); } catch (_) {}
    return false;
  }
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n'
    + 'Upgrade: websocket\r\n'
    + 'Connection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  if (typeof socket.setNoDelay === 'function') {
    try { socket.setNoDelay(true); } catch (_) {}
  }
  return true;
}

function rejectWsUpgrade(socket, status = 403, text = 'Forbidden') {
  try {
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch (_) {}
  try { socket.destroy(); } catch (_) {}
}

function pickPreferredLanIp(localIps) {
  const list = Array.isArray(localIps)
    ? localIps.map((x) => (typeof x === 'string' ? x : (x && x.address) || '')).filter(Boolean)
    : [];
  const clean = list.filter((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip) && !ip.startsWith('127.') && !ip.startsWith('169.254.'));
  const score = (ip) => {
    if (ip.startsWith('192.168.')) return 3;
    if (ip.startsWith('10.')) return 2;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
    return 1;
  };
  clean.sort((a, b) => score(b) - score(a));
  return clean[0] || '';
}

class ReverseAudioManager extends EventEmitter {
  constructor({ htmlPath = '', helperPath = '', spawnImpl = spawn, onLog = null } = {}) {
    super();
    this.htmlPath = htmlPath || path.resolve(__dirname, '..', 'public', 'audio-client.html');
    this._customHelperPath = helperPath || '';
    this._spawnImpl = spawnImpl || spawn;
    this.onLog = typeof onLog === 'function' ? onLog : () => {};

    this.running = false;
    this.token = '';
    this.sampleRate = 48000;
    this.channels = 2;
    this.bufferMs = 80;
    this.clientVolume = 100;
    this.clientMuted = false;
    this.source = 'wasapi-system';
    this.targetPid = 0;
    this.targetProcessName = '';
    this.nativeCapture = false;
    this._captureError = '';
    this._captureProc = null;
    this.mainPort = 0;
    this.lanPort = 0;
    this.lanIp = '';
    this.lanUrl = '';
    this.adbUrl = '';
    this.qrDataUrl = '';

    this.adbReversedSerials = new Set();
    this._ingestSocket = null;
    this._listeners = new Set();
    this._lanServer = null;
    this._lanSockets = new Set();

    this._startedAt = 0;
    this._bytesSent = 0;
    this._framesSent = 0;
    this._droppedFrames = 0;
    this._windowBytes = 0;
    this._windowStartAt = 0;
    this._bps = 0;
    this._statsTimer = null;
  }

  _log(level, msg) {
    try {
      this.onLog(level, msg);
    } catch (_) {}
  }

  _emitChange() {
    this.emit('change', this.getStatus());
  }

  _startStatsTimer() {
    this._stopStatsTimer();
    this._windowBytes = 0;
    this._windowStartAt = Date.now();
    this._statsTimer = setInterval(() => {
      if (!this.running) return;
      const now = Date.now();
      const elapsedSec = Math.max(0.25, (now - this._windowStartAt) / 1000);
      this._bps = Math.round((this._windowBytes * 8) / elapsedSec);
      this._windowBytes = 0;
      this._windowStartAt = now;
      this._emitChange();
    }, 1500);
    if (typeof this._statsTimer.unref === 'function') this._statsTimer.unref();
  }

  _stopStatsTimer() {
    if (this._statsTimer) {
      clearInterval(this._statsTimer);
      this._statsTimer = null;
    }
    this._bps = 0;
  }

  static resolveHelperPath({ allowBuild = true } = {}) {
    if (process.platform !== 'win32') return '';
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'audio', 'vivo-audio-loopback-helper.exe') : '',
      path.resolve(__dirname, '..', 'vendor', 'audio', 'vivo-audio-loopback-helper.exe'),
    ].filter(Boolean);
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    if (allowBuild) {
      try {
        const { compileAudioHelper } = require('../scripts/build-audio-helper');
        const built = compileAudioHelper({ quiet: true });
        if (built && fs.existsSync(built)) return built;
      } catch (_) {}
    }
    return '';
  }

  _getHelperPath() {
    if (this._customHelperPath) return this._customHelperPath;
    return ReverseAudioManager.resolveHelperPath({ allowBuild: true });
  }

  listAudioSessions() {
    const helper = this._getHelperPath();
    if (!helper || (!this._customHelperPath && !fs.existsSync(helper))) {
      return Promise.resolve({
        ok: false,
        processLoopbackSupported: false,
        osBuild: 0,
        sessions: [],
        error: '当前平台或安装包缺少原生音频采集组件 (vivo-audio-loopback-helper.exe)',
      });
    }
    return new Promise((resolve) => {
      execFile(
        helper,
        ['--list-sessions'],
        { timeout: 4000, windowsHide: true, encoding: 'utf8', maxBuffer: 512 * 1024 },
        (err, stdout) => {
          const text = String(stdout || '').trim();
          if (text) {
            try {
              const parsed = JSON.parse(text);
              if (parsed && typeof parsed === 'object') {
                resolve({
                  ok: Boolean(parsed.ok),
                  processLoopbackSupported: Boolean(parsed.processLoopbackSupported),
                  osBuild: Number(parsed.osBuild) || 0,
                  sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
                  error: parsed.error || '',
                });
                return;
              }
            } catch (_) {}
          }
          resolve({
            ok: false,
            processLoopbackSupported: false,
            osBuild: 0,
            sessions: [],
            error: (err && err.message) || '枚举音频会话失败',
          });
        }
      );
    });
  }

  _stopNativeCapture() {
    const proc = this._captureProc;
    this._captureProc = null;
    this.nativeCapture = false;
    if (!proc) return;
    try {
      if (proc.stdin && !proc.stdin.destroyed) {
        proc.stdin.write('stop\n');
        proc.stdin.end();
      }
    } catch (_) {}
    const killTimer = setTimeout(() => {
      try {
        if (!proc.killed) proc.kill();
      } catch (_) {}
    }, 300);
    if (typeof killTimer.unref === 'function') killTimer.unref();
    try {
      proc.once('exit', () => clearTimeout(killTimer));
    } catch (_) {}
  }

  async _startNativeCapture({ mode, targetPid }) {
    const helper = this._getHelperPath();
    if (!helper || !fs.existsSync(helper)) {
      throw new Error('未找到原生音频采集组件 (vivo-audio-loopback-helper.exe)');
    }
    if (mode === 'process' && (!Number.isInteger(targetPid) || targetPid <= 0)) {
      throw new Error('请选择要单独捕获声音的目标软件进程');
    }

    const args = [
      '--capture',
      `--mode=${mode}`,
      ...(mode === 'process' ? [`--pid=${targetPid}`] : []),
      `--rate=${this.sampleRate}`,
      `--channels=${this.channels}`,
    ];
    const proc = this._spawnImpl(helper, args, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this._captureProc = proc;
    this._captureError = '';
    this.nativeCapture = false;

    const chunkBytes = Math.max(256, Math.round(this.sampleRate * 0.02)) * this.channels * 2;
    let pcmAcc = Buffer.alloc(0);
    let errBuf = '';
    let settled = false;

    const readyPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('原生 WASAPI 音频采集启动超时'));
      }, 3500);
      if (typeof timer.unref === 'function') timer.unref();

      const finishOk = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const finishErr = (msg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(msg || '原生 WASAPI 音频采集启动失败'));
      };

      if (proc.stdout) {
        proc.stdout.on('data', (chunk) => {
          if (this._captureProc !== proc || !this.running) return;
          pcmAcc = pcmAcc.length ? Buffer.concat([pcmAcc, chunk]) : chunk;
          while (pcmAcc.length >= chunkBytes) {
            const frame = pcmAcc.subarray(0, chunkBytes);
            pcmAcc = pcmAcc.subarray(chunkBytes);
            this.broadcastPcm(frame);
          }
        });
      }

      if (proc.stderr) {
        proc.stderr.on('data', (chunk) => {
          if (this._captureProc !== proc) return;
          errBuf += chunk.toString('utf8');
          let nl = errBuf.indexOf('\n');
          while (nl >= 0) {
            const line = errBuf.slice(0, nl).trim();
            errBuf = errBuf.slice(nl + 1);
            if (line && line[0] === '{') {
              try {
                const msg = JSON.parse(line);
                if (msg.type === 'ready') {
                  if (VALID_SAMPLE_RATES.has(Number(msg.sampleRate))) this.sampleRate = Number(msg.sampleRate);
                  if (VALID_CHANNELS.has(Number(msg.channels))) this.channels = Number(msg.channels);
                  this.nativeCapture = true;
                  this._broadcastText(this._configPayloadJson());
                  this._emitChange();
                  finishOk();
                } else if (msg.type === 'vu') {
                  this.emit('vu', { peak: Math.max(0, Math.min(1, Number(msg.peak) || 0)) });
                } else if (msg.type === 'error') {
                  this._captureError = String(msg.error || '采集出错');
                  this._log('warn', `原生反向音频采集错误: ${this._captureError}`);
                  this._emitChange();
                  finishErr(this._captureError);
                }
              } catch (_) {}
            }
            nl = errBuf.indexOf('\n');
          }
        });
      }

      proc.on('error', (err) => {
        const msg = err && err.message ? err.message : String(err);
        this._captureError = msg;
        finishErr(msg);
      });

      proc.on('exit', (code) => {
        const wasCurrent = this._captureProc === proc;
        if (wasCurrent) {
          this._captureProc = null;
          this.nativeCapture = false;
          this._emitChange();
        }
        if (!settled) {
          finishErr(this._captureError || `原生采集进程已退出 (code=${code})`);
        }
      });
    });

    try {
      await readyPromise;
    } catch (err) {
      if (this._captureProc === proc) this._stopNativeCapture();
      throw err;
    }
  }

  getStatus() {
    const clients = [];
    for (const c of this._listeners) {
      clients.push({
        transport: c.transport,
        remoteAddr: c.remoteAddr,
        connectedAt: c.connectedAt,
      });
    }
    const helperPath = this._customHelperPath || ReverseAudioManager.resolveHelperPath({ allowBuild: false });
    return {
      running: this.running,
      token: this.running ? this.token : '',
      sampleRate: this.sampleRate,
      channels: this.channels,
      bufferMs: this.bufferMs,
      clientVolume: this.clientVolume,
      clientMuted: this.clientMuted,
      source: this.source,
      targetPid: this.targetPid,
      targetProcessName: this.targetProcessName,
      nativeCapture: this.nativeCapture,
      captureError: this._captureError,
      nativeHelperAvailable: Boolean(helperPath && fs.existsSync(helperPath)),
      mainPort: this.mainPort,
      lanPort: this.lanPort,
      lanIp: this.lanIp,
      lanUrl: this.lanUrl,
      adbUrl: this.adbUrl,
      qrDataUrl: this.qrDataUrl,
      ingestConnected: Boolean(this._ingestSocket && !this._ingestSocket.destroyed),
      clientCount: this._listeners.size,
      clients,
      adbReversedSerials: Array.from(this.adbReversedSerials),
      stats: {
        startedAt: this._startedAt,
        bytesSent: this._bytesSent,
        framesSent: this._framesSent,
        droppedFrames: this._droppedFrames,
        bps: this._bps,
        clientCount: this._listeners.size,
      },
    };
  }

  _configPayloadJson() {
    return JSON.stringify({
      type: 'config',
      sampleRate: this.sampleRate,
      channels: this.channels,
      bufferMs: this.bufferMs,
      volume: this.clientVolume,
      muted: this.clientMuted,
      format: 'pcm_s16le',
    });
  }

  updateConfig({ bufferMs, volume, muted } = {}) {
    let changed = false;
    if (bufferMs !== undefined && bufferMs !== null && Number.isFinite(Number(bufferMs))) {
      const nextBuf = clampInt(bufferMs, 20, 500, this.bufferMs);
      if (nextBuf !== this.bufferMs) {
        this.bufferMs = nextBuf;
        changed = true;
      }
    }
    if (volume !== undefined && volume !== null && Number.isFinite(Number(volume))) {
      const nextVol = clampInt(volume, 0, 150, this.clientVolume);
      if (nextVol !== this.clientVolume) {
        this.clientVolume = nextVol;
        changed = true;
      }
    }
    if (muted !== undefined && muted !== null) {
      const nextMuted = Boolean(muted);
      if (nextMuted !== this.clientMuted) {
        this.clientMuted = nextMuted;
        changed = true;
      }
    }
    if (changed) {
      if (this.running) {
        this._broadcastText(this._configPayloadJson());
      }
      this._emitChange();
    }
    return this.getStatus();
  }

  async _startLanServer() {
    await this._stopLanServer();
    const server = http.createServer(async (req, res) => {
      try {
        const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
        if (req.method !== 'GET') {
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Method Not Allowed');
          return;
        }
        if (urlObj.pathname === '/audio-client.html' || urlObj.pathname === '/') {
          const tok = String(urlObj.searchParams.get('token') || '').trim();
          if (!this.running || !timingSafeTokenMatch(tok, this.token)) {
            res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end('Forbidden: invalid or expired reverse audio token');
            return;
          }
          const html = await fs.promises.readFile(this.htmlPath, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(html);
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
      } catch (_) {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        }
        res.end('Internal Server Error');
      }
    });

    server.on('connection', (sock) => {
      this._lanSockets.add(sock);
      sock.on('close', () => this._lanSockets.delete(sock));
    });

    server.on('upgrade', (req, socket, head) => {
      try {
        const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
        if (urlObj.pathname !== '/api/reverse-audio/listen') {
          rejectWsUpgrade(socket, 404, 'Not Found');
          return;
        }
        this.handleListenUpgrade(req, socket, head, { transport: 'lan' });
      } catch (_) {
        rejectWsUpgrade(socket, 400, 'Bad Request');
      }
    });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '0.0.0.0', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });

    this._lanServer = server;
    const addr = server.address();
    this.lanPort = addr && typeof addr === 'object' ? Number(addr.port) || 0 : 0;
    return this.lanPort;
  }

  async _stopLanServer() {
    const srv = this._lanServer;
    this._lanServer = null;
    this.lanPort = 0;
    for (const sock of this._lanSockets) {
      try { sock.destroy(); } catch (_) {}
    }
    this._lanSockets.clear();
    if (!srv) return;
    if (typeof srv.closeAllConnections === 'function') {
      try { srv.closeAllConnections(); } catch (_) {}
    }
    await new Promise((resolve) => {
      try {
        srv.close(() => resolve());
      } catch (_) {
        resolve();
      }
    });
  }

  async start({
    mainPort = 0,
    localIps = [],
    adbManager = null,
    adbSerials = [],
    sampleRate = 48000,
    channels = 2,
    bufferMs = 80,
    volume = undefined,
    muted = undefined,
    source = 'wasapi-system',
    targetPid = 0,
    targetProcessName = '',
    enableLan = true,
  } = {}) {
    await this.stop();

    const srNum = Number(sampleRate);
    const chNum = Number(channels);
    const bufNum = Number(bufferMs);
    this.sampleRate = VALID_SAMPLE_RATES.has(srNum) ? srNum : 48000;
    this.channels = VALID_CHANNELS.has(chNum) ? chNum : 2;
    this.bufferMs = Number.isFinite(bufNum) ? Math.max(20, Math.min(500, Math.round(bufNum))) : 80;
    if (volume !== undefined && volume !== null) {
      this.clientVolume = clampInt(volume, 0, 150, this.clientVolume);
    }
    if (muted !== undefined && muted !== null) {
      this.clientMuted = Boolean(muted);
    }
    const cleanSource = String(source || '').trim();
    this.source = VALID_SOURCES.has(cleanSource) ? cleanSource : 'loopback';
    this.targetPid = this.source === 'wasapi-process' ? Math.max(0, Math.floor(Number(targetPid) || 0)) : 0;
    this.targetProcessName = this.source === 'wasapi-process' ? String(targetProcessName || '').trim().slice(0, 120) : '';
    this._captureError = '';

    this.token = crypto.randomBytes(16).toString('hex');
    this.mainPort = Number(mainPort) || 0;
    this._startedAt = Date.now();
    this._bytesSent = 0;
    this._framesSent = 0;
    this._droppedFrames = 0;
    this.running = true;

    if (this.source === 'wasapi-system' || this.source === 'wasapi-process') {
      try {
        await this._startNativeCapture({
          mode: this.source === 'wasapi-process' ? 'process' : 'system',
          targetPid: this.targetPid,
        });
      } catch (err) {
        this.running = false;
        this.token = '';
        this.targetPid = 0;
        this.targetProcessName = '';
        throw err;
      }
    }

    if (enableLan) {
      try {
        await this._startLanServer();
      } catch (err) {
        this._log('warn', `反向音频局域网临时服务启动失败: ${err.message}`);
      }
    }

    this.lanIp = pickPreferredLanIp(localIps);
    this.lanUrl = this.lanPort && this.lanIp
      ? `http://${this.lanIp}:${this.lanPort}/audio-client.html?token=${encodeURIComponent(this.token)}`
      : '';
    this.adbUrl = this.mainPort
      ? `http://127.0.0.1:${this.mainPort}/audio-client.html?token=${encodeURIComponent(this.token)}`
      : '';

    this.qrDataUrl = '';
    if (this.lanUrl) {
      try {
        this.qrDataUrl = await QRCode.toDataURL(this.lanUrl, { width: 220, margin: 1 });
      } catch (_) {}
    }

    if (adbManager && this.mainPort && Array.isArray(adbSerials) && adbSerials.length) {
      // Run sequentially with short timeout so adb_41 is never flooded by concurrent reverse calls
      for (const raw of adbSerials) {
        const serial = String(raw || '').trim();
        if (!serial) continue;
        try {
          await adbManager.runAdb(['-s', serial, 'reverse', `tcp:${this.mainPort}`, `tcp:${this.mainPort}`], 3500);
          this.adbReversedSerials.add(serial);
        } catch (err) {
          this._log('warn', `反向音频 ADB 端口映射失败 (${serial}): ${err.message}`);
        }
      }
    }

    this._startStatsTimer();
    this._log('info', `反向音频流已开启 (${this.sampleRate}Hz / ${this.channels}ch / ${this.bufferMs}ms, LAN=${this.lanPort || 'off'})`);
    this._emitChange();
    return this.getStatus();
  }

  async openOnDevice(serial, { adbManager = null } = {}) {
    const ser = String(serial || '').trim();
    if (!this.running || !this.adbUrl) {
      throw new Error('反向音频流未开启');
    }
    if (!ser) throw new Error('未指定 ADB 设备');
    if (!adbManager) throw new Error('ADB 管理器不可用');
    await adbManager.runAdb(['-s', ser, 'reverse', `tcp:${this.mainPort}`, `tcp:${this.mainPort}`], 4000);
    this.adbReversedSerials.add(ser);
    // Single-quote URL for Android /system/bin/sh so '?' in query string is never globbed
    const quotedUrl = `'${String(this.adbUrl).replace(/'/g, "'\\''")}'`;
    await adbManager.runAdb([
      '-s',
      ser,
      'shell',
      'am',
      'start',
      '-a',
      'android.intent.action.VIEW',
      '-d',
      quotedUrl,
    ], 5000);
    this._emitChange();
    return { ok: true, serial: ser, url: this.adbUrl };
  }

  handleIngestUpgrade(req, socket, head) {
    if (!this.running) {
      rejectWsUpgrade(socket, 409, 'Conflict');
      return;
    }
    let urlObj;
    try {
      urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    } catch (_) {
      rejectWsUpgrade(socket, 400, 'Bad Request');
      return;
    }
    const tok = String(urlObj.searchParams.get('token') || '').trim();
    if (!timingSafeTokenMatch(tok, this.token)) {
      rejectWsUpgrade(socket, 403, 'Forbidden');
      return;
    }
    if (!acceptWsUpgrade(req, socket)) return;

    if (this._ingestSocket && this._ingestSocket !== socket) {
      try { this._ingestSocket.destroy(); } catch (_) {}
    }
    this._ingestSocket = socket;

    let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (this._ingestSocket === socket) {
        this._ingestSocket = null;
        this._emitChange();
      }
    };

    const processBuffer = () => {
      const parsed = parseWsFrames(buf);
      if (parsed.error) {
        try { socket.destroy(); } catch (_) {}
        return;
      }
      buf = parsed.rest;
      for (const frame of parsed.frames) {
        if (frame.opcode === 0x08) {
          try { socket.end(); } catch (_) {}
          cleanup();
          return;
        }
        if (frame.opcode === 0x09) {
          try { socket.write(buildWsPongFrame(frame.payload)); } catch (_) {}
          continue;
        }
        if (frame.opcode === 0x02 && frame.payload.length > 0) {
          this.broadcastPcm(frame.payload);
        } else if (frame.opcode === 0x01 && frame.payload.length > 0) {
          try {
            const msg = JSON.parse(frame.payload.toString('utf8'));
            if (msg && msg.type === 'config') {
              if (VALID_SAMPLE_RATES.has(Number(msg.sampleRate))) this.sampleRate = Number(msg.sampleRate);
              if (VALID_CHANNELS.has(Number(msg.channels))) this.channels = Number(msg.channels);
              this._broadcastText(this._configPayloadJson());
              this._emitChange();
            }
          } catch (_) {}
        }
      }
    };

    if (buf.length) processBuffer();
    socket.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      processBuffer();
    });
    socket.on('close', cleanup);
    socket.on('error', cleanup);
    this._emitChange();
  }

  handleListenUpgrade(req, socket, head, { transport = 'adb' } = {}) {
    if (!this.running) {
      rejectWsUpgrade(socket, 409, 'Conflict');
      return;
    }
    let urlObj;
    try {
      urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    } catch (_) {
      rejectWsUpgrade(socket, 400, 'Bad Request');
      return;
    }
    const tok = String(urlObj.searchParams.get('token') || '').trim();
    if (!timingSafeTokenMatch(tok, this.token)) {
      rejectWsUpgrade(socket, 403, 'Forbidden');
      return;
    }
    if (!acceptWsUpgrade(req, socket)) return;

    const entry = {
      socket,
      transport: transport === 'lan' ? 'lan' : 'adb',
      remoteAddr: String((socket && socket.remoteAddress) || '').replace(/^::ffff:/, ''),
      connectedAt: Date.now(),
    };
    this._listeners.add(entry);

    try {
      socket.write(buildWsTextFrame(this._configPayloadJson()));
    } catch (_) {}

    let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (this._listeners.delete(entry)) {
        this._emitChange();
      }
    };

    const processClient = () => {
      const parsed = parseWsFrames(buf);
      if (parsed.error) {
        try { socket.destroy(); } catch (_) {}
        return;
      }
      buf = parsed.rest;
      for (const frame of parsed.frames) {
        if (frame.opcode === 0x08) {
          try { socket.end(); } catch (_) {}
          cleanup();
          return;
        }
        if (frame.opcode === 0x09) {
          try { socket.write(buildWsPongFrame(frame.payload)); } catch (_) {}
          continue;
        }
        if (frame.opcode === 0x01 && frame.payload.length > 0) {
          try {
            const msg = JSON.parse(frame.payload.toString('utf8'));
            if (msg && msg.type === 'control') {
              this.updateConfig({
                bufferMs: msg.bufferMs,
                volume: msg.volume,
                muted: msg.muted,
              });
            }
          } catch (_) {}
        }
      }
    };

    if (buf.length) processClient();
    socket.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      processClient();
    });
    socket.on('close', cleanup);
    socket.on('error', cleanup);
    this._emitChange();
  }

  _broadcastText(text) {
    if (!this._listeners.size) return;
    const wire = buildWsTextFrame(text);
    for (const entry of this._listeners) {
      if (!entry.socket || entry.socket.destroyed) continue;
      try {
        entry.socket.write(wire);
      } catch (_) {}
    }
  }

  broadcastPcm(pcmBuf) {
    if (!this.running || !pcmBuf || !pcmBuf.length) return;
    this._framesSent += 1;
    this._bytesSent += pcmBuf.length;
    this._windowBytes += pcmBuf.length;
    if (!this._listeners.size) return;

    const wire = buildWsBinaryFrame(pcmBuf);
    for (const entry of this._listeners) {
      const sock = entry.socket;
      if (!sock || sock.destroyed) continue;
      if (sock.writableLength > MAX_LISTENER_BACKPRESSURE_BYTES) {
        this._droppedFrames += 1;
        continue;
      }
      try {
        sock.write(wire);
      } catch (_) {
        this._droppedFrames += 1;
      }
    }
  }

  async stop() {
    const wasRunning = this.running || Boolean(this._lanServer) || Boolean(this._captureProc);
    this.running = false;
    this.token = '';
    this._stopStatsTimer();
    this._stopNativeCapture();
    this.targetPid = 0;
    this.targetProcessName = '';
    this._captureError = '';

    if (this._ingestSocket) {
      try { this._ingestSocket.destroy(); } catch (_) {}
      this._ingestSocket = null;
    }
    for (const entry of this._listeners) {
      try { entry.socket.destroy(); } catch (_) {}
    }
    this._listeners.clear();
    await this._stopLanServer();

    this.adbReversedSerials.clear();
    this.lanUrl = '';
    this.adbUrl = '';
    this.qrDataUrl = '';
    this._startedAt = 0;

    if (wasRunning) {
      this._log('info', '反向音频流已停止');
      this._emitChange();
    }
    return this.getStatus();
  }
}

module.exports = {
  ReverseAudioManager,
  buildWsTextFrame,
  buildWsBinaryFrame,
  parseWsFrames,
  pickPreferredLanIp,
};
