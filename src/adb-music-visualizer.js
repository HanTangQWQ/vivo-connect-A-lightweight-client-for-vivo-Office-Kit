'use strict';

const EventEmitter = require('events');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const {
  SCRCPY_VERSION,
  resolveScrcpyServerPath,
  ScrcpyAudioParser,
} = require('./scrcpy-mirror');

const SCRCPY_DEVICE_JAR_PATH = '/data/local/tmp/scrcpy-server.jar';
const DEFAULT_SAMPLE_RATE = 48000;
const DEFAULT_BAND_COUNT = 12;
const ANALYSIS_WINDOW = 256;
const SILENCE_THRESHOLD = 0.002;
const SILENCE_FALLBACK_MS = 2200;
const EMIT_INTERVAL_MS = 45;
const RETRY_COOLDOWN_MS = 8000;

function _buildBandFrequencies(count = DEFAULT_BAND_COUNT, minHz = 65, maxHz = 8500) {
  const n = Math.max(4, Math.min(32, Math.floor(count) || DEFAULT_BAND_COUNT));
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const t = n === 1 ? 0 : i / (n - 1);
    out.push(minHz * Math.pow(maxHz / minHz, t));
  }
  return out;
}

const DEFAULT_BAND_FREQS = _buildBandFrequencies(DEFAULT_BAND_COUNT);

/**
 * Compute lightweight normalized RMS and log-spaced Goertzel band energies from 16-bit LE stereo PCM.
 * @param {Buffer} pcmBuffer
 * @param {number} [bandCount]
 * @param {number} [sampleRate]
 * @returns {{ rms: number, bands: number[] }}
 */
function analyzePcmSpectrum(pcmBuffer, bandCount = DEFAULT_BAND_COUNT, sampleRate = DEFAULT_SAMPLE_RATE) {
  const nBands = Math.max(4, Math.min(32, Math.floor(bandCount) || DEFAULT_BAND_COUNT));
  const zeroBands = new Array(nBands).fill(0);
  if (!Buffer.isBuffer(pcmBuffer) || pcmBuffer.length < 4) {
    return { rms: 0, bands: zeroBands };
  }

  // 16-bit LE stereo -> 4 bytes per frame
  const totalFrames = Math.floor(pcmBuffer.length / 4);
  if (totalFrames <= 0) return { rms: 0, bands: zeroBands };

  const winLen = Math.min(ANALYSIS_WINDOW, totalFrames);
  const startFrame = totalFrames - winLen;
  const mono = new Float32Array(winLen);

  let sumSq = 0;
  for (let i = 0; i < winLen; i += 1) {
    const off = (startFrame + i) * 4;
    const l = pcmBuffer.readInt16LE(off) / 32768;
    const r = pcmBuffer.readInt16LE(off + 2) / 32768;
    const s = 0.5 * (l + r);
    sumSq += s * s;
    // Hann window
    const w = winLen > 1 ? 0.5 * (1 - Math.cos((2 * Math.PI * i) / (winLen - 1))) : 1;
    mono[i] = s * w;
  }

  const rmsRaw = Math.sqrt(sumSq / winLen);
  const rms = Math.max(0, Math.min(1, rmsRaw * 3.2));
  if (rmsRaw < 1e-6) {
    return { rms: 0, bands: zeroBands };
  }

  const freqs = nBands === DEFAULT_BAND_COUNT ? DEFAULT_BAND_FREQS : _buildBandFrequencies(nBands);
  const bands = new Array(nBands);
  const sr = sampleRate > 0 ? sampleRate : DEFAULT_SAMPLE_RATE;

  for (let b = 0; b < nBands; b += 1) {
    const omega = (2 * Math.PI * freqs[b]) / sr;
    const coeff = 2 * Math.cos(omega);
    let q0 = 0;
    let q1 = 0;
    let q2 = 0;
    for (let i = 0; i < winLen; i += 1) {
      q0 = coeff * q1 - q2 + mono[i];
      q2 = q1;
      q1 = q0;
    }
    const power = Math.max(0, q1 * q1 + q2 * q2 - q1 * q2 * coeff);
    const mag = Math.sqrt(power) / (winLen * 0.35);
    // Gentle high-frequency tilt compensation & soft compression
    const tilt = 1 + (b / Math.max(1, nBands - 1)) * 0.9;
    const norm = Math.pow(Math.min(1, mag * tilt * 2.4), 0.72);
    bands[b] = Number(Math.max(0, Math.min(1, norm)).toFixed(4));
  }

  return { rms: Number(rms.toFixed(4)), bands };
}

function _getFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function _waitConnect(port, retries = 20, delayMs = 100) {
  return new Promise((resolve, reject) => {
    let left = retries;
    const attempt = () => {
      const sock = net.createConnection({ host: '127.0.0.1', port });
      const onFail = (err) => {
        sock.destroy();
        if (left <= 0) {
          reject(err || new Error('连接 scrcpy 音频端口超时'));
          return;
        }
        left -= 1;
        const t = setTimeout(attempt, delayMs);
        if (typeof t.unref === 'function') t.unref();
      };
      sock.once('error', onFail);
      sock.once('connect', () => {
        sock.removeListener('error', onFail);
        resolve(sock);
      });
    };
    attempt();
  });
}

function _zeroPayload(mode = 'ambient', reason = '') {
  const out = {
    mode,
    rms: 0,
    bands: new Array(DEFAULT_BAND_COUNT).fill(0),
    ts: Date.now(),
  };
  if (reason) out.reason = reason;
  return out;
}

class AdbMusicVisualizer extends EventEmitter {
  constructor({
    adbManager = null,
    getMusicState = () => null,
    isEnabled = () => true,
    isConflict = () => false,
    onLog = null,
    serverPath = '',
    spawnImpl = null,
  } = {}) {
    super();
    this.adbManager = adbManager;
    this.getMusicState = getMusicState;
    this.isEnabled = isEnabled;
    this.isConflict = isConflict;
    this.onLog = typeof onLog === 'function' ? onLog : null;
    this.serverPath = serverPath || '';
    this.spawnImpl = typeof spawnImpl === 'function' ? spawnImpl : spawn;

    this._clients = new Set();
    this._running = false;
    this._starting = false;
    this._serial = '';
    this._localPort = 0;
    this._proc = null;
    this._audioSocket = null;
    this._audioParser = null;
    this._emitTimer = null;
    this._retryTimer = null;
    this._disabledReason = '';

    this._lastEmitAt = 0;
    this._lastAudibleAt = 0;
    this._mode = 'ambient';
    this._latest = _zeroPayload('ambient', 'idle');
    this._lastRetryBySerial = new Map();
  }

  _log(level, message) {
    if (this.onLog) this.onLog(level, message);
  }

  _sendTo(res, payload) {
    if (!res || res.writableEnded || res.destroyed) return;
    try {
      res.write(`event: spectrum\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch (_) {
      this._clients.delete(res);
    }
  }

  _broadcast(payload) {
    this._latest = payload;
    this.emit('spectrum', payload);
    for (const res of Array.from(this._clients)) {
      this._sendTo(res, payload);
    }
  }

  _emitAmbient(reason = '') {
    this._mode = 'ambient';
    this._broadcast(_zeroPayload('ambient', reason));
  }

  attachClient(res) {
    if (!res) return;
    this._clients.add(res);
    this._sendTo(res, this._latest || _zeroPayload('ambient', 'idle'));
    this.syncState();
  }

  detachClient(res) {
    if (!res) return;
    this._clients.delete(res);
    if (this._clients.size === 0) {
      this._stopSession('no-clients');
    }
  }

  _desiredSerial() {
    if (this._clients.size === 0) return { serial: '', reason: 'no-clients' };
    try {
      if (!this.isEnabled()) return { serial: '', reason: 'disabled' };
    } catch (_) {
      return { serial: '', reason: 'disabled' };
    }
    let st = null;
    try {
      st = this.getMusicState();
    } catch (_) {
      st = null;
    }
    if (!st || st.demoMode) return { serial: '', reason: 'demo' };
    if (!st.hasTrack || !st.isPlaying || !st.serial) return { serial: '', reason: 'paused' };
    if (String(st.serial).trim() === 'pc:local') return { serial: '', reason: 'pc-local' };
    try {
      if (this.isConflict(st.serial)) return { serial: '', reason: 'mirror-conflict' };
    } catch (_) {}
    return { serial: String(st.serial).trim(), reason: '' };
  }

  syncState() {
    const { serial, reason } = this._desiredSerial();
    if (!serial) {
      this._stopSession(reason);
      if (this._clients.size > 0) {
        this._emitAmbient(reason);
      }
      return;
    }
    if ((this._running || this._starting) && this._serial === serial) {
      return;
    }
    if (this._running || this._starting) {
      this._stopSession('switch-device');
    }
    const lastTry = this._lastRetryBySerial.get(serial) || 0;
    if (lastTry && Date.now() - lastTry < RETRY_COOLDOWN_MS) {
      this._emitAmbient('cooldown');
      if (!this._retryTimer) {
        const wait = Math.max(500, RETRY_COOLDOWN_MS - (Date.now() - lastTry));
        this._retryTimer = setTimeout(() => {
          this._retryTimer = null;
          this.syncState();
        }, wait);
        if (typeof this._retryTimer.unref === 'function') this._retryTimer.unref();
      }
      return;
    }
    this._startSession(serial).catch((err) => {
      this._log('warn', `音乐显示音频频谱启动失败 (${serial}): ${err && err.message ? err.message : err}`);
      this._stopSession('start-failed');
      if (this._clients.size > 0) this._emitAmbient('start-failed');
    });
  }

  async _startSession(serial) {
    if (!this.adbManager || typeof this.adbManager.runAdb !== 'function') {
      this._emitAmbient('no-adb');
      return;
    }
    const jarPath = this.serverPath || resolveScrcpyServerPath();
    if (!jarPath) {
      this._emitAmbient('no-scrcpy');
      return;
    }

    this._starting = true;
    this._serial = serial;
    this._lastRetryBySerial.set(serial, Date.now());
    this._lastAudibleAt = Date.now();
    this._mode = 'ambient';

    let localPort = 0;
    try {
      await this.adbManager.runAdb(['-s', serial, 'push', jarPath, SCRCPY_DEVICE_JAR_PATH], 12000);
      if (!this._starting || this._serial !== serial || this._clients.size === 0) return;

      const scid = (crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, '0');
      localPort = await _getFreeLocalPort();
      this._localPort = localPort;
      await this.adbManager.runAdb(
        ['-s', serial, 'forward', `tcp:${localPort}`, `localabstract:scrcpy_${scid}`],
        5000
      );
      if (!this._starting || this._serial !== serial || this._clients.size === 0) {
        this._cleanupForward(serial, localPort);
        return;
      }

      const args = [
        '-s',
        serial,
        'shell',
        `CLASSPATH=${SCRCPY_DEVICE_JAR_PATH}`,
        'app_process',
        '/',
        'com.genymobile.scrcpy.Server',
        SCRCPY_VERSION,
        `scid=${scid}`,
        'log_level=error',
        'video=false',
        'audio=true',
        'audio_codec=raw',
        'audio_source=playback',
        'audio_dup=true',
        'control=false',
        'tunnel_forward=true',
        'send_dummy_byte=true',
        'send_device_meta=false',
        'send_stream_meta=true',
        'send_frame_meta=true',
        'cleanup=true',
      ];
      const proc = this.spawnImpl(this.adbManager.adbPath || 'adb', args, {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      this._proc = proc;
      proc.on('close', () => {
        if (this._proc === proc) {
          this._proc = null;
          if (this._running || this._starting) {
            this._stopSession('proc-exit');
            if (this._clients.size > 0) this._emitAmbient('proc-exit');
          }
        }
      });
      proc.on('error', () => {
        if (this._proc === proc) {
          this._proc = null;
          this._stopSession('proc-error');
          if (this._clients.size > 0) this._emitAmbient('proc-error');
        }
      });

      const sock = await _waitConnect(localPort, 20, 100);
      if (!this._starting || this._serial !== serial || this._clients.size === 0) {
        sock.destroy();
        this._stopSession('aborted');
        return;
      }

      this._audioSocket = sock;
      this._audioParser = new ScrcpyAudioParser({
        expectDummyByte: true,
        onAudioFrame: (pcm) => this._handleAudioFrame(pcm),
        onDisabled: () => {
          this._log('info', `设备 ${serial} 音频旁路不可用，自动降级为柔和波浪`);
          this._stopSession('audio-disabled');
          if (this._clients.size > 0) this._emitAmbient('audio-disabled');
        },
        onError: () => {
          this._stopSession('audio-error');
          if (this._clients.size > 0) this._emitAmbient('audio-error');
        },
      });
      sock.on('data', (chunk) => {
        if (this._audioParser) this._audioParser.push(chunk);
      });
      sock.on('close', () => {
        if (this._audioSocket === sock) {
          this._audioSocket = null;
          if (this._running) {
            this._stopSession('socket-close');
            if (this._clients.size > 0) this._emitAmbient('socket-close');
          }
        }
      });
      sock.on('error', () => {
        if (this._audioSocket === sock) {
          this._stopSession('socket-error');
          if (this._clients.size > 0) this._emitAmbient('socket-error');
        }
      });

      this._starting = false;
      this._running = true;
      this._lastAudibleAt = Date.now();
      this._lastEmitAt = 0;
      this._startSilenceWatch();
      this._log('info', `已启用音乐显示实时音频频谱 (${serial})`);
    } catch (err) {
      this._starting = false;
      if (localPort) this._cleanupForward(serial, localPort);
      throw err;
    }
  }

  _startSilenceWatch() {
    if (this._emitTimer) clearInterval(this._emitTimer);
    this._emitTimer = setInterval(() => {
      if (!this._running || this._clients.size === 0) return;
      if (Date.now() - this._lastAudibleAt > SILENCE_FALLBACK_MS && this._mode !== 'ambient') {
        this._emitAmbient('silence');
      }
    }, 500);
    if (typeof this._emitTimer.unref === 'function') this._emitTimer.unref();
  }

  _handleAudioFrame(pcm) {
    if (!this._running || this._clients.size === 0) return;
    const now = Date.now();
    if (now - this._lastEmitAt < EMIT_INTERVAL_MS) return;
    this._lastEmitAt = now;

    const { rms, bands } = analyzePcmSpectrum(pcm, DEFAULT_BAND_COUNT, DEFAULT_SAMPLE_RATE);
    if (rms >= SILENCE_THRESHOLD) {
      this._lastAudibleAt = now;
      this._mode = 'live';
      this._broadcast({ mode: 'live', rms, bands, ts: now });
    } else if (now - this._lastAudibleAt > SILENCE_FALLBACK_MS) {
      if (this._mode !== 'ambient') {
        this._emitAmbient('silence');
      }
    } else if (this._mode === 'live') {
      this._broadcast({ mode: 'live', rms, bands, ts: now });
    }
  }

  _cleanupForward(serial, port) {
    if (!serial || !port || !this.adbManager || typeof this.adbManager.runAdb !== 'function') return;
    this.adbManager.runAdb(['-s', serial, 'forward', '--remove', `tcp:${port}`], 2500).catch(() => {});
  }

  _stopSession(reason = '') {
    this._disabledReason = reason || '';
    this._starting = false;
    this._running = false;
    if (this._retryTimer) {
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
    if (this._emitTimer) {
      clearInterval(this._emitTimer);
      this._emitTimer = null;
    }
    const sock = this._audioSocket;
    this._audioSocket = null;
    this._audioParser = null;
    if (sock) {
      try { sock.destroy(); } catch (_) {}
    }
    const proc = this._proc;
    this._proc = null;
    if (proc && !proc.killed) {
      try { proc.kill(); } catch (_) {}
    }
    const port = this._localPort;
    const serial = this._serial;
    this._localPort = 0;
    this._serial = '';
    if (port && serial) {
      this._cleanupForward(serial, port);
    }
  }

  stop() {
    this._stopSession('stop');
    for (const res of Array.from(this._clients)) {
      try { res.end(); } catch (_) {}
    }
    this._clients.clear();
  }
}

module.exports = {
  DEFAULT_BAND_COUNT,
  DEFAULT_SAMPLE_RATE,
  analyzePcmSpectrum,
  AdbMusicVisualizer,
};
