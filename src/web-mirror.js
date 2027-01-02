'use strict';

const crypto = require('crypto');
const { SimpleWebSocket } = require('./ws-client');
const { BufferQueue } = require('./buffer-queue');
const { extractH264Nalus, buildAvcCodecString, AdbMirrorSession } = require('./adb-mirror');
const { isPadModelHint } = require('./adb-manager');
const {
  ScrcpyMirrorSession,
  resolveScrcpyServerPath,
  listScrcpyApps,
  getAdbForegroundApp,
} = require('./scrcpy-mirror');

const MIRROR_QUALITY_PRESETS = {
  0: { quality: 0, label: '流畅 (480P)', imageQuality: 0, maxSize: 1080, adbMaxSize: 960, adbBitRate: 4000000 },
  1: { quality: 1, label: '标清 (720P)', imageQuality: 1, maxSize: 1600, adbMaxSize: 1440, adbBitRate: 8000000 },
  2: { quality: 2, label: '高清 (1080P)', imageQuality: 2, maxSize: 2336, adbMaxSize: 1920, adbBitRate: 12000000 },
  3: { quality: 3, label: '原画 (2K)', imageQuality: 2, maxSize: 3200, adbMaxSize: 2560, adbBitRate: 16000000 },
};

const VALID_MIRROR_FPS = new Set([30, 60, 90, 120]);
const MAX_WEB10381_MIRROR_FPS = 60;

function normalizeMirrorOptions({ quality, fps } = {}) {
  const qNum = Number(quality);
  const q = Number.isFinite(qNum) && MIRROR_QUALITY_PRESETS[qNum] ? qNum : 2;
  const fNum = Number(fps);
  const f = VALID_MIRROR_FPS.has(fNum) ? fNum : 60;
  return {
    quality: q,
    fps: f,
    preset: MIRROR_QUALITY_PRESETS[q],
  };
}

/**
 * Find first H.264 Annex-B start code (00 00 00 01 or 00 00 01) and strip any leading
 * protocol framing (e.g. "FRAME:" + optional 8-byte timestamp or short binary header).
 * @param {Buffer} buf
 * @returns {Buffer|null}
 */
function extractAnnexBPayload(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;

  const is4ByteStartCode = (b, i) =>
    i >= 0 && i + 3 < b.length && b[i] === 0x00 && b[i + 1] === 0x00 && b[i + 2] === 0x00 && b[i + 3] === 0x01;

  const is3ByteStartCode = (b, i) =>
    i >= 0 && i + 2 < b.length && b[i] === 0x00 && b[i + 1] === 0x00 && b[i + 2] === 0x01;

  const isStartCode = (b, i) => is4ByteStartCode(b, i) || is3ByteStartCode(b, i);

  const findStartCode = (b, from = 0, maxOffset = b.length - 3, prefer4Byte = false) => {
    const end = Math.min(b.length - 3, maxOffset);
    for (let i = Math.max(0, from); i <= end; i++) {
      if (is4ByteStartCode(b, i)) return i;
      if (!prefer4Byte && is3ByteStartCode(b, i)) return i;
    }
    if (prefer4Byte) {
      for (let i = Math.max(0, from); i <= end; i++) {
        if (is3ByteStartCode(b, i)) return i;
      }
    }
    return -1;
  };

  if (buf.length >= 6 && buf.subarray(0, 6).toString('latin1') === 'FRAME:') {
    // Wire format: "FRAME:" (6B) + optional timestamp (8B, big-endian ms starting with 00 00 01 in 2026) + meta (2B) + Annex-B
    if (buf.length > 10 && is4ByteStartCode(buf, 6)) return buf.subarray(6);
    if (buf.length > 20 && isStartCode(buf, 16)) return buf.subarray(16);
    if (buf.length > 18 && isStartCode(buf, 14)) return buf.subarray(14);

    const idx4 = findStartCode(buf, 6, buf.length - 4, true);
    if (idx4 >= 0) return buf.subarray(idx4);
    const idx3 = findStartCode(buf, 16, buf.length - 3, false);
    if (idx3 >= 0) return buf.subarray(idx3);
    return buf.length > 16 ? buf.subarray(16) : null;
  }

  const idx4 = findStartCode(buf, 0, 64, true);
  if (idx4 >= 0) return buf.subarray(idx4);
  return null;
}

function isH264StartAt(buf, idx) {
  return (
    (idx >= 0 && idx + 3 < buf.length && buf[idx] === 0x00 && buf[idx + 1] === 0x00 && buf[idx + 2] === 0x00 && buf[idx + 3] === 0x01) ||
    (idx >= 0 && idx + 2 < buf.length && buf[idx] === 0x00 && buf[idx + 1] === 0x00 && buf[idx + 2] === 0x01)
  );
}

function isValidAdtsAt(buf, idx) {
  if (!Buffer.isBuffer(buf) || idx < 0 || idx + 6 >= buf.length) return false;
  if (buf[idx] !== 0xff || (buf[idx + 1] & 0xf6) !== 0xf0) return false;
  const freqIdx = (buf[idx + 2] >> 2) & 0x0f;
  if (freqIdx >= 13) return false;
  const hasCrc = (buf[idx + 1] & 0x01) === 0;
  const headerLen = hasCrc ? 9 : 7;
  const frameLen = ((buf[idx + 3] & 0x03) << 11) | (buf[idx + 4] << 3) | ((buf[idx + 5] & 0xe0) >> 5);
  return frameLen >= headerLen && idx + frameLen <= buf.length;
}

/**
 * Extract AAC-ADTS audio frame bytes from a `:10381` `/mirror/screen` binary packet.
 * Official protocol (VivoCastSDK.dll): `"FRAME:"` (6B) + 8B timestamp + 2B meta (16B header)
 * followed directly by ADTS frames (`0xFF 0xF0..0xF9`). Video packets start with Annex-B `00 00 00 01`.
 * @param {Buffer} buf
 * @returns {Buffer|null}
 */
function extractMirrorAdtsPayload(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 7) return null;

  if (buf.length >= 6 && buf.subarray(0, 6).toString('latin1') === 'FRAME:') {
    if (isValidAdtsAt(buf, 16)) return buf.subarray(16);
    if (isH264StartAt(buf, 16) || isH264StartAt(buf, 6) || isH264StartAt(buf, 14)) return null;
    const limit = Math.min(buf.length - 7, 32);
    for (let i = 6; i <= limit; i++) {
      if (isValidAdtsAt(buf, i)) return buf.subarray(i);
    }
    return null;
  }

  if (!isH264StartAt(buf, 0) && isValidAdtsAt(buf, 0)) return buf;
  return null;
}

/**
 * Build an unmasked RFC 6455 server-to-client WebSocket frame.
 * @param {number} opcode 0x1 text, 0x2 binary, 0x8 close, 0xA pong
 * @param {Buffer} payloadBuf
 * @returns {Buffer}
 */
function buildWsServerFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf || ''), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 65535) {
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
  return Buffer.concat([header, payload]);
}

/**
 * Incrementally parse masked client-to-server RFC 6455 WebSocket frames.
 * @param {{ buf: Buffer, fragOpcode?: number, frags?: Buffer[] }} state
 * @param {Buffer} chunk
 * @param {(opcode: number, payload: Buffer) => void} onFrame
 */
function parseWsClientFrames(state, chunk, onFrame, { maxPayloadBytes = 8 * 1024 * 1024 } = {}) {
  if (!(state.queue instanceof BufferQueue)) {
    state.queue = new BufferQueue();
  }
  if (Buffer.isBuffer(state.buf) && state.buf.length > 0) {
    state.queue.push(state.buf);
    state.buf = Buffer.alloc(0);
  }
  if (chunk && chunk.length > 0) {
    state.queue.push(chunk);
  }
  if (!state.frags) state.frags = [];
  if (state.fragOpcode === undefined) state.fragOpcode = 0;
  if (state.fragBytes === undefined) state.fragBytes = 0;

  const failTooLarge = () => {
    state.queue.clear();
    state.buf = Buffer.alloc(0);
    state.frags = [];
    state.fragOpcode = 0;
    state.fragBytes = 0;
    onFrame(0x8, Buffer.from([0x03, 0xf1]));
  };

  if (state.queue.length > maxPayloadBytes + 14) {
    failTooLarge();
    return;
  }

  while (state.queue.length >= 2) {
    const b0 = state.queue.peekUInt8(0);
    const b1 = state.queue.peekUInt8(1);
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let offset = 2;

    if (payloadLen === 126) {
      if (state.queue.length < 4) return;
      payloadLen = state.queue.readUInt16BE(2);
      offset = 4;
    } else if (payloadLen === 127) {
      if (state.queue.length < 10) return;
      const bigLen = state.queue.readBigUInt64BE(2);
      if (bigLen > BigInt(maxPayloadBytes)) {
        failTooLarge();
        return;
      }
      payloadLen = Number(bigLen);
      offset = 10;
    }

    if (payloadLen > maxPayloadBytes) {
      failTooLarge();
      return;
    }

    const maskLen = masked ? 4 : 0;
    if (state.queue.length < offset + maskLen + payloadLen) return;

    state.queue.skip(offset);
    const maskKey = masked ? state.queue.consume(4) : null;
    const payload = state.queue.consume(payloadLen);

    if (maskKey) {
      for (let i = 0; i < payload.length; i++) {
        payload[i] ^= maskKey[i % 4];
      }
    }

    if (opcode === 0x8 || opcode === 0x9 || opcode === 0xa) {
      onFrame(opcode, payload);
      if (opcode === 0x8) return;
      continue;
    }

    if (opcode === 0x1 || opcode === 0x2) {
      if (fin) {
        onFrame(opcode, payload);
      } else {
        state.fragOpcode = opcode;
        state.frags = [payload];
        state.fragBytes = payload.length;
      }
    } else if (opcode === 0x0 && state.frags.length > 0) {
      state.fragBytes += payload.length;
      if (state.fragBytes > maxPayloadBytes) {
        failTooLarge();
        return;
      }
      state.frags.push(payload);
      if (fin) {
        const full = Buffer.concat(state.frags);
        const origOp = state.fragOpcode;
        state.frags = [];
        state.fragOpcode = 0;
        state.fragBytes = 0;
        onFrame(origOp, full);
      }
    }
  }
}

/**
 * Pure Node/WebCodecs multi-window Screen Mirror proxy on port 10381 (/mirror/screen + /mirror/control).
 * Replaces vivoScreen.exe without any single-instance mutex limit.
 */
class WebMirrorManager {
  constructor() {
    this.sessions = new Map();
    this.pendingViewers = new Map();
    this._startingSlots = new Map();
    this._onStateChange = null;
    this._subSeq = 0;
    this._appsCache = new Map(); // serial -> { fetchedAt, apps }
  }

  _resolveSlot(connector, explicitSlot = '') {
    const clean = String(explicitSlot || '').trim();
    if (clean) return clean;
    const snap = connector ? connector.getSnapshot() : {};
    const d = snap.deviceInfo || {};
    const isPad =
      (d.deviceType || snap.deviceType || '').toLowerCase() === 'pad' ||
      isPadModelHint(d.product || '');
    return isPad ? 'pad' : 'phone';
  }

  _waitForAuthority(connector, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      let done = false;
      const onMsg = (text) => {
        if (!text || !text.startsWith('res_authrity')) return;
        done = true;
        clearTimeout(timer);
        connector.removeListener('ws-message', onMsg);
        const body = text.slice('res_authrity'.length).replace(/^:/, '').trim();
        try {
          const parsed = JSON.parse(body);
          if (parsed && parsed.auth !== undefined) {
            const authCode = Number(parsed.auth);
            if (authCode === 1) {
              resolve(true);
              return;
            }
            if (authCode === 0) {
              reject(new Error('手机端未授权或已取消投屏 (auth=0)'));
              return;
            }
            if (authCode === 2) {
              reject(new Error('手机端投屏授权失败 (auth=2)'));
              return;
            }
            reject(new Error(`手机端当前状态冲突/受限 (auth=${authCode})`));
            return;
          }
        } catch (_) {
          // non-JSON res_authrity still proceeds
        }
        resolve(true);
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        connector.removeListener('ws-message', onMsg);
        resolve(true);
      }, timeoutMs);

      connector.on('ws-message', onMsg);
      try {
        connector.sendWsMessage('req_authrity');
      } catch (err) {
        if (!done) {
          done = true;
          clearTimeout(timer);
          connector.removeListener('ws-message', onMsg);
          reject(err);
        }
      }
    });
  }

  _broadcastJson(session, obj) {
    const frame = buildWsServerFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8'));
    for (const sock of session.viewers) {
      if (!sock.destroyed && sock.writable) {
        try {
          sock.write(frame);
        } catch (_) {
          session.viewers.delete(sock);
        }
      } else {
        session.viewers.delete(sock);
      }
    }
  }

  _broadcastBinary(session, buf) {
    const frame = buildWsServerFrame(0x2, buf);
    const pktType = Buffer.isBuffer(buf) && buf.length > 0 ? buf[0] : -1;
    const isDelta = pktType === 0;
    const isAudio = pktType === 2 || pktType === 3;
    for (const sock of session.viewers) {
      if (!sock.destroyed && sock.writable) {
        if (sock.writableLength > 16 * 1024 * 1024) {
          try { sock.destroy(); } catch (_) {}
          session.viewers.delete(sock);
          continue;
        }
        if ((isDelta && sock.writableLength > 2 * 1024 * 1024) || (isAudio && sock.writableLength > 512 * 1024)) {
          continue;
        }
        try {
          sock.write(frame);
        } catch (_) {
          session.viewers.delete(sock);
        }
      } else {
        session.viewers.delete(sock);
      }
    }
  }

  _connectDeviceWs(url, token) {
    return new Promise((resolve, reject) => {
      const ws = new SimpleWebSocket(url, ['v1.hc.vivo.com.cn'], {
        rejectUnauthorized: false,
        timeout: 8000,
        headers: token ? { token } : {},
      });
      let settled = false;
      ws.once('open', () => {
        settled = true;
        resolve(ws);
      });
      ws.once('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      ws.once('close', ({ code, reason }) => {
        if (!settled) {
          settled = true;
          reject(new Error(`连接关闭 (${code}${reason ? `: ${reason}` : ''})`));
        }
      });
    });
  }

  async _connectDeviceWsWithFallback({ ip, port, path, preferredScheme, token, onLog = () => {} }) {
    const primary = ip === '127.0.0.1' || preferredScheme === 'ws' ? 'ws' : 'wss';
    const alternate = primary === 'ws' ? 'wss' : 'ws';
    const primaryUrl = `${primary}://${ip}:${port}${path}`;
    try {
      const ws = await this._connectDeviceWs(primaryUrl, token);
      return { ws, scheme: primary, url: primaryUrl };
    } catch (err) {
      if (/ECONNREFUSED|10061/i.test(err.message)) {
        throw err;
      }
      const alternateUrl = `${alternate}://${ip}:${port}${path}`;
      onLog('warn', `投屏通道 ${primaryUrl} 握手失败 (${err.message})，自动切换为 ${alternateUrl} 重试`);
      const ws = await this._connectDeviceWs(alternateUrl, token);
      return { ws, scheme: alternate, url: alternateUrl };
    }
  }

  _pushVideoPayload(session, annexB, nalus, sps, pps, hasIdr = false) {
    if (!session.running) return;
    let configChanged = false;
    if (sps) {
      session.sps = Buffer.from(sps);
      const nextCodec = buildAvcCodecString(session.sps);
      if (nextCodec !== session.codec) {
        session.codec = nextCodec;
        configChanged = true;
      }
    }
    if (pps) {
      session.pps = Buffer.from(pps);
    }
    if (configChanged) {
      this._broadcastJson(session, {
        type: 'config',
        codec: session.codec,
        width: session.width,
        height: session.height,
      });
    }

    const hasVcl = nalus.some((n) => n.type >= 1 && n.type <= 5);
    if (!hasVcl && !hasIdr) return;

    const isKey = hasIdr || nalus.some((n) => n.type === 5);
    let chunkToSend = annexB;
    if (isKey && session.sps && session.pps) {
      const hasSpsHere = nalus.some((n) => n.type === 7);
      const hasPpsHere = nalus.some((n) => n.type === 8);
      if (!hasSpsHere || !hasPpsHere) {
        const sc = Buffer.from([0x00, 0x00, 0x00, 0x01]);
        chunkToSend = Buffer.concat([sc, session.sps, sc, session.pps, annexB]);
      }
    }

    const packet = Buffer.allocUnsafe(1 + chunkToSend.length);
    packet[0] = isKey ? 1 : 0;
    chunkToSend.copy(packet, 1);

    if (isKey) {
      session.lastKeyFrame = packet;
      session.gopFrames = [packet];
      session.gopBytes = packet.length;
      session.gopComplete = true;
      if (!session._loggedFirstKeyFrame && typeof session._onLog === 'function') {
        session._loggedFirstKeyFrame = true;
        session._onLog(
          'info',
          `收到首个关键帧 (${session.slot}): len=${packet.length}, nalTypes=[${nalus.map((n) => n.type).join(',')}], codec=${session.codec}, viewers=${session.viewers.size}`
        );
      }
    } else if (session.gopComplete && Array.isArray(session.gopFrames)) {
      if (session.gopFrames.length < 90 && (session.gopBytes || 0) + packet.length <= 6 * 1024 * 1024) {
        session.gopFrames.push(packet);
        session.gopBytes = (session.gopBytes || 0) + packet.length;
      } else {
        session.gopComplete = false;
        session.gopFrames = [];
        session.gopBytes = 0;
      }
    }

    session.frameCount += 1;
    session._fpsCounter += 1;
    const now = Date.now();
    if (now - session._fpsLastAt >= 1000) {
      session.fps = Math.round((session._fpsCounter * 1000) / (now - session._fpsLastAt));
      session._fpsCounter = 0;
      session._fpsLastAt = now;
    }

    this._broadcastBinary(session, packet);
  }

  _pushAudioPayload(session, pcmBuf) {
    if (!session.running || !Buffer.isBuffer(pcmBuf) || pcmBuf.length === 0) return;
    if (session.viewers.size === 0) return;
    const packet = Buffer.allocUnsafe(1 + pcmBuf.length);
    packet[0] = 2;
    pcmBuf.copy(packet, 1);
    this._broadcastBinary(session, packet);
  }

  _pushAdtsAudioPayload(session, adtsBuf) {
    if (!session.running || session.audioOutput !== 'pc' || !Buffer.isBuffer(adtsBuf) || adtsBuf.length < 7) return;
    if (session.viewers.size === 0) return;
    const packet = Buffer.allocUnsafe(1 + adtsBuf.length);
    packet[0] = 3;
    adtsBuf.copy(packet, 1);
    this._broadcastBinary(session, packet);
  }

  _attachPendingViewers(session) {
    const pending = this.pendingViewers.get(session.slot);
    if (pending && pending.size > 0) {
      for (const sock of pending) {
        if (!sock.destroyed) session.viewers.add(sock);
      }
      this.pendingViewers.delete(session.slot);
    }
  }

  async _startAdbSession({
    effectiveSlot,
    connector,
    adbManager,
    matchedAdb,
    quality,
    fps,
    preset,
    screenOff = false,
    audioOutput = 'phone',
    onLog,
    onStateChange,
  }) {
    const snap = connector && connector.status === 'connected' ? connector.getSnapshot() : {};
    const d = snap.deviceInfo || {};
    const normAudioOutput = audioOutput === 'pc' ? 'pc' : 'phone';
    const isPad = /^pad/i.test(String(effectiveSlot)) || String(d.deviceType || matchedAdb.deviceType || '').toLowerCase() === 'pad';
    const isAdbOnly = Boolean(connector && connector.mode === 'adb');
    const brand = String(d.brand || matchedAdb.brand || '').toLowerCase();
    const brandLabel = String(d.brandLabel || matchedAdb.brandLabel || '');
    const sdkVer = Number(d.sdkVer || matchedAdb.sdkVer) || null;
    const session = {
      slot: effectiveSlot,
      running: true,
      source: 'adb',
      isAdbOnly,
      brand,
      brandLabel,
      quality,
      targetFps: fps,
      screenOff: Boolean(screenOff),
      screenOffMode: '',
      screenPrivacy: false,
      audioOutput: normAudioOutput,
      connector: connector || null,
      adbManager,
      adbSerial: matchedAdb.serial,
      deviceName: d.mobileDeviceName || matchedAdb.model || (isPad ? (isAdbOnly ? 'Android 平板' : 'vivo 平板') : (isAdbOnly ? 'Android 手机' : 'vivo 手机')),
      width: Number(d.widthPixels) || (isPad ? 1600 : 1260),
      height: Number(d.heightPixels) || (isPad ? 2560 : 2800),
      codec: 'avc1.42e01f',
      sessionId: 0,
      sps: null,
      pps: null,
      lastKeyFrame: null,
      frameCount: 0,
      fps: 0,
      _fpsCounter: 0,
      _fpsLastAt: Date.now(),
      _loggedFirstKeyFrame: false,
      _onLog: onLog,
      videoWs: null,
      controlWs: null,
      adbSession: null,
      viewers: new Set(),
    };

    this._attachPendingViewers(session);
    this.sessions.set(effectiveSlot, session);

    const commonOpts = {
      adbManager,
      serial: matchedAdb.serial,
      slot: effectiveSlot,
      deviceName: session.deviceName,
      adbMaxSize: preset.adbMaxSize,
      adbBitRate: preset.adbBitRate,
      fps,
      initialWidth: session.width,
      initialHeight: session.height,
      screenOff: Boolean(screenOff),
      audioOutput: normAudioOutput,
      brand,
      sdkVer,
      onNotice: (diag) => {
        if (!session.running || !diag) return;
        this._broadcastJson(session, {
          type: 'notice',
          level: 'warn',
          code: diag.code || '',
          message: diag.message || '',
        });
      },
      onMeta: (meta) => {
        if (!session.running) return;
        if (meta.width) session.width = Number(meta.width);
        if (meta.height) session.height = Number(meta.height);
        if (meta.deviceName) session.deviceName = String(meta.deviceName);
        this._broadcastJson(session, {
          type: 'device_info',
          slot: effectiveSlot,
          source: 'adb',
          isAdbOnly: session.isAdbOnly,
          brand: session.brand,
          brandLabel: session.brandLabel,
          quality: session.quality,
          fps: session.targetFps,
          screenOff: Boolean(session.screenOff),
          screenOffMode: session.screenOffMode || '',
          screenPrivacy: false,
          audioOutput: session.audioOutput || 'phone',
          deviceName: session.deviceName,
          width: session.width,
          height: session.height,
          codec: session.codec,
        });
      },
      onFrame: (frame) => {
        this._pushVideoPayload(session, frame.annexB, frame.nalus, frame.sps, frame.pps, frame.isKey);
      },
      onAudioFrame: (pcmBuf) => {
        this._pushAudioPayload(session, pcmBuf);
      },
      onRequestScreenOn: () => {
        if (!session.running || !session.screenOff) return;
        this.setScreenOff(effectiveSlot, false).catch((err) => {
          onLog('warn', `实体电源键唤醒同步失败 (${effectiveSlot}): ${err.message}`);
        });
      },
      onLog,
      onExit: (reason) => {
        if (!session.running) return;
        session.running = false;
        if (this.sessions.get(effectiveSlot) === session) {
          this.sessions.delete(effectiveSlot);
        }
        for (const sock of session.viewers) {
          try {
            if (!sock.destroyed) sock.end(buildWsServerFrame(0x8, Buffer.alloc(0)));
          } catch (_) {
            // ignore
          }
        }
        session.viewers.clear();
        onLog('warn', `ADB 投屏已结束 (${effectiveSlot}): ${reason}`);
        onStateChange(this.getStatus());
      },
    };

    const scrcpyPath = resolveScrcpyServerPath();
    let startedSession = null;
    try {
      if (scrcpyPath) {
        try {
          const scrcpySess = new ScrcpyMirrorSession({ ...commonOpts, serverPath: scrcpyPath });
          await scrcpySess.start();
          startedSession = scrcpySess;
          session.adbEngine = 'scrcpy';
        } catch (scrcpyErr) {
          onLog('warn', `scrcpy 内核启动失败 (${scrcpyErr.message})，自动降级为 screenrecord 模式...`);
        }
      }
      if (!startedSession) {
        const adbFallback = new AdbMirrorSession(commonOpts);
        await adbFallback.start();
        startedSession = adbFallback;
        session.adbEngine = 'screenrecord';
      }
    } catch (err) {
      session.running = false;
      if (this.sessions.get(effectiveSlot) === session) {
        this.sessions.delete(effectiveSlot);
      }
      for (const sock of session.viewers) {
        try {
          if (!sock.destroyed) sock.end(buildWsServerFrame(0x8, Buffer.alloc(0)));
        } catch (_) {}
      }
      session.viewers.clear();
      throw err;
    }
    session.adbSession = startedSession;
    session.screenOff = Boolean(startedSession.screenOff);
    session.screenOffMode = startedSession._screenOffMode || '';
    onStateChange(this.getStatus());
    return this.getStatus();
  }

  async start(connector, opts = {}) {
    const effectiveSlot = this._resolveSlot(connector, opts.slot);
    if (this._startingSlots.has(effectiveSlot)) {
      return this._startingSlots.get(effectiveSlot);
    }
    const existing = this.sessions.get(effectiveSlot);
    if (existing && existing.running) {
      return this.getStatus();
    }
    const p = this._startInternal(connector, { ...opts, slot: effectiveSlot });
    this._startingSlots.set(effectiveSlot, p);
    try {
      return await p;
    } finally {
      if (this._startingSlots.get(effectiveSlot) === p) {
        this._startingSlots.delete(effectiveSlot);
      }
    }
  }

  async _startInternal(
    connector,
    {
      slot = '',
      quality = 2,
      fps = 60,
      preferAdb = false,
      screenOff = false,
      screenPrivacy = false,
      audioOutput = 'phone',
      adbManager = null,
      adbSerial = '',
      onLog = () => {},
      onStateChange = () => {},
    } = {}
  ) {
    const { quality: normQuality, fps: normFps, preset } = normalizeMirrorOptions({ quality, fps });
    const normAudioOutput = audioOutput === 'pc' ? 'pc' : 'phone';
    const effectiveSlot = this._resolveSlot(connector, slot);

    const existing = this.sessions.get(effectiveSlot);
    if (existing && existing.running) {
      return this.getStatus();
    }

    this._onStateChange = onStateChange;

    const isAdbOnlyConn = Boolean(connector && connector.mode === 'adb');
    if ((preferAdb || isAdbOnlyConn || !connector || connector.status !== 'connected') && adbManager) {
      const devices = await adbManager.listDevices().catch(() => []);
      const snap = connector && connector.status === 'connected' ? connector.getSnapshot() : {};
      const matched = adbManager.findMatchingDevice(devices, {
        slot: effectiveSlot,
        ip: snap.ip || '',
        model: snap.deviceInfo && snap.deviceInfo.mobileDeviceName,
        product: snap.deviceInfo && snap.deviceInfo.product,
        serial: adbSerial || snap.serial || '',
      });
      if (matched) {
        onLog('info', `使用 ADB 投屏通道 (${effectiveSlot}): ${matched.serial} [${preset.label}, ${normFps}FPS]`);
        return this._startAdbSession({
          effectiveSlot,
          connector,
          adbManager,
          matchedAdb: matched,
          quality: normQuality,
          fps: normFps,
          preset,
          screenOff: Boolean(screenOff),
          audioOutput: normAudioOutput,
          onLog,
          onStateChange,
        });
      }
      if (preferAdb || isAdbOnlyConn || !connector || connector.status !== 'connected') {
        throw new Error(
          `请先连接 ADB：未检测到${/^pad/i.test(String(effectiveSlot)) ? '平板' : '手机'} ADB 设备，请前往「连接中心 → USB 有线互联 (ADB)」连接有线或无线 ADB 后再试。`
        );
      }
    }

    if (!connector || connector.status !== 'connected') {
      throw new Error('请先连接手机或平板后再开启投屏');
    }

    const snap = connector.getSnapshot();
    const d = snap.deviceInfo || {};
    const isPad =
      /^pad/i.test(String(effectiveSlot)) ||
      (d.deviceType || snap.deviceType || '').toLowerCase() === 'pad' ||
      isPadModelHint(d.product || '');

    if (!isPad) {
      onLog('info', '正在向手机端请求投屏授权 (req_authrity)...');
      await this._waitForAuthority(connector, 8000);
    } else {
      onLog('info', '正在向平板端发送投屏唤醒探测 (req_authrity)...');
      await this._waitForAuthority(connector, 2000).catch((err) => {
        onLog('warn', `平板端 req_authrity 返回: ${err.message}，继续尝试直连 10381...`);
      });
    }

    if (typeof connector.probeEndpoint === 'function') {
      try {
        const q = await connector.probeEndpoint('/QueryPortStatus?port=10381', 'GET');
        onLog('info', `设备 10381 投屏端口状态: ${JSON.stringify(q && q.data !== undefined ? q.data : q)}`);
      } catch (qErr) {
        onLog('warn', `探测设备 10381 端口状态失败: ${qErr.message}`);
      }
    }

    const wsScheme = snap.wsScheme === 'ws' ? 'ws' : 'wss';
    const mirrorPort = Number(snap.mirrorPort) || 10381;
    const token = snap.token || '';

    const effectiveWebFps = Math.min(normFps, MAX_WEB10381_MIRROR_FPS);
    if (normFps > MAX_WEB10381_MIRROR_FPS) {
      onLog(
        'info',
        `WebCodecs (10381) 协议受手机端限制最高支持 60 FPS，已自动锁定为 60 FPS（如需 ${normFps} FPS 请切换 ADB 低延迟投屏）`
      );
    }

    onLog('info', `正在建立 WebCodecs 投屏通道 (${effectiveSlot}): ${snap.ip}:${mirrorPort}/mirror/screen [${preset.label}, ${effectiveWebFps}FPS]`);
    let videoConn;
    try {
      videoConn = await this._connectDeviceWsWithFallback({
        ip: snap.ip,
        port: mirrorPort,
        path: '/mirror/screen',
        preferredScheme: wsScheme,
        token,
        onLog,
      });
    } catch (err) {
      if (/ECONNREFUSED|10061|timeout/i.test(err.message)) {
        if (adbManager) {
          const devices = await adbManager.listDevices().catch(() => []);
          const matched = adbManager.findMatchingDevice(devices, {
            slot: effectiveSlot,
            ip: snap.ip || '',
            model: d.mobileDeviceName || '',
            product: d.product || '',
            serial: adbSerial,
          });
          if (matched) {
            onLog('info', `10381 端口未开启，自动切换为 ADB 投屏通道 (${matched.serial})`);
            return this._startAdbSession({
              effectiveSlot,
              connector,
              adbManager,
              matchedAdb: matched,
              quality: normQuality,
              fps: normFps,
              preset,
              screenOff: Boolean(screenOff),
              audioOutput: normAudioOutput,
              onLog,
              onStateChange,
            });
          }
        }
        throw new Error(
          isPad
            ? '平板端系统默认关闭了 10381 投屏服务端，请先连接 ADB：前往「连接中心 → USB 有线互联 (ADB)」连接平板有线或无线 ADB 后再试。'
            : `设备未开启 ${mirrorPort} 投屏服务 (${err.message})`
        );
      }
      throw err;
    }
    const videoWs = videoConn.ws;
    onLog('info', `CLIENT_VIDEO 通道已连接 (${effectiveSlot}): ${videoConn.url} (protocol=${videoWs.protocol || 'v1.hc.vivo.com.cn'})`);

    let controlWs = null;
    try {
      const ctrlConn = await this._connectDeviceWsWithFallback({
        ip: snap.ip,
        port: mirrorPort,
        path: '/mirror/control',
        preferredScheme: videoConn.scheme,
        token,
        onLog,
      });
      controlWs = ctrlConn.ws;
      onLog('info', `CLIENT_CONTROL 通道已连接 (${effectiveSlot}): ${ctrlConn.url} (protocol=${controlWs.protocol || 'v1.hc.vivo.com.cn'})`);
    } catch (ctrlErr) {
      onLog('warn', `控制信道 /mirror/control 建立失败 (${ctrlErr.message})，仅视频流模式运行`);
    }

    const session = {
      slot: effectiveSlot,
      running: true,
      source: '10381',
      quality: normQuality,
      targetFps: effectiveWebFps,
      screenOff: Boolean(screenOff),
      screenOffMode: screenOff ? '10381' : '',
      screenPrivacy: Boolean(screenPrivacy),
      audioOutput: normAudioOutput,
      withAudio: null,
      connector,
      adbManager,
      adbSerial,
      deviceName: d.mobileDeviceName || (effectiveSlot === 'pad' ? 'vivo 平板' : 'vivo 手机'),
      width: Number(d.widthPixels) || 1260,
      height: Number(d.heightPixels) || 2800,
      codec: 'avc1.42e01f',
      sessionId: 0,
      sps: null,
      pps: null,
      lastKeyFrame: null,
      frameCount: 0,
      fps: 0,
      _fpsCounter: 0,
      _fpsLastAt: Date.now(),
      _loggedTextCount: 0,
      _loggedFirstBinary: false,
      _loggedFirstParsed: false,
      _loggedFirstKeyFrame: false,
      _loggedFirstAudio: false,
      _onLog: onLog,
      videoWs,
      controlWs,
      adbSession: null,
      viewers: new Set(),
    };

    this._attachPendingViewers(session);
    this.sessions.set(effectiveSlot, session);

    videoWs.on('message', (msg) => {
      if (!session.running) return;
      if (typeof msg === 'string') {
        if (msg.startsWith('DEVICE_INFO:')) {
          try {
            const info = JSON.parse(msg.slice('DEVICE_INFO:'.length).trim());
            if (info.video_width) session.width = Number(info.video_width);
            if (info.video_height) session.height = Number(info.video_height);
            if (info.device_model) session.deviceName = String(info.device_model);
            if (info.sessionId !== undefined) session.sessionId = Number(info.sessionId) || 0;
            if (info.with_audio !== undefined) session.withAudio = Boolean(Number(info.with_audio));
            this._broadcastJson(session, {
              type: 'device_info',
              slot: effectiveSlot,
              source: '10381',
              quality: session.quality,
              fps: session.targetFps,
              screenOff: Boolean(session.screenOff),
              screenOffMode: session.screenOffMode || '',
              screenPrivacy: Boolean(session.screenPrivacy),
              audioOutput: session.audioOutput || 'phone',
              deviceName: session.deviceName,
              width: session.width,
              height: session.height,
              codec: session.codec,
              raw: info,
            });
            onLog('info', `投屏设备信息 (${effectiveSlot}): ${session.deviceName} (${session.width}x${session.height})`);
          } catch (_) {
            // ignore malformed DEVICE_INFO
          }
        } else if (msg && msg.startsWith('BG_CAST:')) {
          this._handleBgCastMessage(session, msg);
        } else if (msg && msg.startsWith('PHONE_SCREENSHOT_NOTIFY:')) {
          this._handleDeviceControlTextMessage(session, msg);
        } else if (msg && session._loggedTextCount < 5) {
          session._loggedTextCount += 1;
          onLog('info', `投屏通道文本消息 (${effectiveSlot}): ${msg.slice(0, 200)}`);
        }
        return;
      }

      const adts = extractMirrorAdtsPayload(msg);
      if (adts) {
        if (!session._loggedFirstAudio) {
          session._loggedFirstAudio = true;
          onLog('info', `收到首帧 10381 音频包 (${effectiveSlot}): len=${adts.length}, head=${adts.subarray(0, 7).toString('hex')}`);
        }
        this._pushAdtsAudioPayload(session, adts);
        return;
      }

      if (!session._loggedFirstBinary && Buffer.isBuffer(msg)) {
        session._loggedFirstBinary = true;
        onLog('info', `收到首帧二进制包 (${effectiveSlot}): len=${msg.length}, head=${msg.subarray(0, 24).toString('hex')}`);
      }

      const annexB = extractAnnexBPayload(msg);
      if (!annexB) {
        if (!session._loggedFirstParsed && Buffer.isBuffer(msg)) {
          session._loggedFirstParsed = true;
          onLog('warn', `首帧未找到 H.264 起始码 (${effectiveSlot}): len=${msg.length}`);
        }
        return;
      }

      const { nalus, sps, pps, hasIdr } = extractH264Nalus(annexB);
      if (!session._loggedFirstParsed && nalus.length > 0) {
        session._loggedFirstParsed = true;
        const nalTypes = nalus.map((n) => n.type).join(',');
        onLog('info', `首帧 H.264 解析 (${effectiveSlot}): nalTypes=[${nalTypes}], hasSps=${Boolean(sps)}, hasPps=${Boolean(pps)}, hasIdr=${hasIdr}, codec=${sps ? buildAvcCodecString(sps) : session.codec}`);
      }

      this._pushVideoPayload(session, annexB, nalus, sps, pps, hasIdr);
    });

    const cleanup = (reasonText = '') => {
      if (!session.running) return;
      session.running = false;
      if (this.sessions.get(effectiveSlot) === session) {
        this.sessions.delete(effectiveSlot);
      }
      if (controlWs && controlWs.readyState < 2) {
        try {
          controlWs.close(1000, 'mirror stopped');
        } catch (_) {
          // ignore
        }
      }
      for (const sock of session.viewers) {
        try {
          if (!sock.destroyed) sock.end(buildWsServerFrame(0x8, Buffer.alloc(0)));
        } catch (_) {
          // ignore
        }
      }
      session.viewers.clear();
      onLog('info', `WebCodecs 投屏已结束 (${effectiveSlot}${reasonText ? `: ${reasonText}` : ''})`);
      onStateChange(this.getStatus());
    };

    videoWs.once('close', ({ code, reason }) => cleanup(`code=${code}${reason ? `, ${reason}` : ''}`));
    videoWs.once('error', (err) => cleanup(err.message));

    if (controlWs) {
      controlWs.on('message', (cMsg) => {
        if (!session.running || typeof cMsg !== 'string') return;
        this._handleDeviceControlTextMessage(session, cMsg);
        if (session.viewers.size > 0) {
          this._broadcastJson(session, { type: 'control_ack', data: cMsg });
        }
      });
      controlWs.on('error', () => {});
    }

    const startPayload = {
      app_package_name: 'mirror',
      device_type: 1,
      first_file_open: true,
      frame_with_time: true,
      hardware_decode_support: { h264MP: false },
      image_quality: preset.imageQuality,
      max_size: preset.maxSize,
      mime_type: 'video/avc',
      mime_type2: ['h264MP', 'h264BP'],
      mirror_type: 0,
      msg_send_key_mode: '0',
      need_open_file: true,
      no_audio: normAudioOutput !== 'pc',
      pc_version: '703',
      refresh_rate: effectiveWebFps,
      screenOffMirroringEnabled: Boolean(screenOff),
      screenPrivacy: Boolean(screenPrivacy),
      show_touch_spot: false,
      split_frame: false,
      support_drag: true,
      video_height: 800,
      video_width: 360,
      winId: effectiveSlot === 'pad' ? '42' : '41',
    };
    videoWs.send(`SCREEN_START:${JSON.stringify(startPayload)}`);
    onStateChange(this.getStatus());
    return this.getStatus();
  }

  /**
   * Restart a running ADB mirror session on another ADB serial of the *same* device,
   * e.g. switching between wireless and wired transports. Quality, FPS, screen-off state
   * and attached viewers are preserved.
   * @param {string} slot
   * @param {string} adbSerial
   * @param {{ onLog?: Function }} [opts]
   * @returns {Promise<boolean|object>}
   */
  async switchAdbTransport(slot, adbSerial, { onLog = null } = {}) {
    const effectiveSlot = String(slot || '').trim() || 'phone';
    const session = this.sessions.get(effectiveSlot);
    if (!session || !session.running || session.source !== 'adb') return false;
    const nextSerial = String(adbSerial || '').trim();
    if (!nextSerial || nextSerial === session.adbSerial) return true;

    const viewersCopy = Array.from(session.viewers);
    session.viewers.clear();
    if (!this.pendingViewers.has(effectiveSlot)) {
      this.pendingViewers.set(effectiveSlot, new Set());
    }
    const pendingSet = this.pendingViewers.get(effectiveSlot);
    for (const sock of viewersCopy) {
      if (!sock.destroyed) pendingSet.add(sock);
    }

    const saved = {
      connector: session.connector,
      adbManager: session.adbManager,
      quality: session.quality,
      fps: session.targetFps,
      screenOff: Boolean(session.screenOff),
      audioOutput: session.audioOutput || 'phone',
      onLog: session._onLog || onLog || (() => {}),
      onStateChange: this._onStateChange || (() => {}),
    };

    session.running = false;
    this.sessions.delete(effectiveSlot);
    try {
      if (session.adbSession) session.adbSession.stop();
    } catch (_) {
      // ignore stop errors
    }

    saved.onLog('info', `ADB 通道切换 (${effectiveSlot}): ${session.adbSerial} → ${nextSerial}`);
    return this.start(saved.connector, {
      slot: effectiveSlot,
      quality: saved.quality,
      fps: saved.fps,
      screenOff: saved.screenOff,
      audioOutput: saved.audioOutput,
      adbManager: saved.adbManager,
      adbSerial: nextSerial,
      preferAdb: true,
      onLog: saved.onLog,
      onStateChange: saved.onStateChange,
    });
  }

  async reconfigure(slot, { quality, fps, audioOutput } = {}) {
    const effectiveSlot = String(slot || '').trim() || 'phone';
    const session = this.sessions.get(effectiveSlot);
    if (!session || !session.running) {
      throw new Error('当前设备未开启投屏');
    }
    const runReconfigure = async () => {
      const curSession = this.sessions.get(effectiveSlot);
      if (!curSession || !curSession.running) {
        throw new Error('当前设备未开启投屏');
      }
      const { quality: nextQuality, fps: nextFps, preset } = normalizeMirrorOptions({
        quality: quality !== undefined ? quality : curSession.quality,
        fps: fps !== undefined ? fps : curSession.targetFps,
      });
      const nextAudioOutput = audioOutput !== undefined
        ? (audioOutput === 'pc' ? 'pc' : 'phone')
        : (curSession.audioOutput || 'phone');

      if (curSession.source === 'adb' && curSession.adbSession) {
        const prevQuality = curSession.quality;
        const prevFps = curSession.targetFps;
        const prevAudioOutput = curSession.audioOutput || 'phone';
        const prevPreset = normalizeMirrorOptions({ quality: prevQuality, fps: prevFps }).preset;

        curSession.quality = nextQuality;
        curSession.targetFps = nextFps;
        curSession.audioOutput = nextAudioOutput;
        curSession.sps = null;
        curSession.pps = null;
        curSession.lastKeyFrame = null;
        curSession.gopFrames = [];
        curSession.gopBytes = 0;
        curSession.gopComplete = false;
        this._broadcastJson(curSession, {
          type: 'stream_reset',
          slot: effectiveSlot,
          source: 'adb',
          quality: curSession.quality,
          fps: curSession.targetFps,
          audioOutput: curSession.audioOutput,
          deviceName: curSession.deviceName,
          width: curSession.width,
          height: curSession.height,
          codec: curSession.codec,
        });
        try {
          await curSession.adbSession.reconfigure({
            adbMaxSize: preset.adbMaxSize,
            adbBitRate: preset.adbBitRate,
            fps: nextFps,
            audioOutput: nextAudioOutput,
          });
        } catch (reconfErr) {
          if (typeof curSession._onLog === 'function') {
            curSession._onLog('warn', `切换投屏参数失败 (${reconfErr.message})，自动恢复原画质/帧率...`);
          }
          curSession.quality = prevQuality;
          curSession.targetFps = prevFps;
          curSession.audioOutput = prevAudioOutput;
          this._broadcastJson(curSession, {
            type: 'stream_reset',
            slot: effectiveSlot,
            source: 'adb',
            quality: curSession.quality,
            fps: curSession.targetFps,
            audioOutput: curSession.audioOutput,
            deviceName: curSession.deviceName,
            width: curSession.width,
            height: curSession.height,
            codec: curSession.codec,
          });
          let rollbackOk = true;
          await curSession.adbSession.reconfigure({
            adbMaxSize: prevPreset.adbMaxSize,
            adbBitRate: prevPreset.adbBitRate,
            fps: prevFps,
            audioOutput: prevAudioOutput,
          }).catch((rbErr) => {
            rollbackOk = false;
            if (typeof curSession._onLog === 'function') {
              curSession._onLog('error', `恢复原投屏参数失败 (${rbErr && rbErr.message ? rbErr.message : rbErr})，请重新开启投屏`);
            }
          });
          if (!rollbackOk) {
            this._broadcastJson(curSession, {
              type: 'notice',
              level: 'error',
              message: '投屏重连失败，请重新开启投屏',
            });
            curSession.running = false;
            this.sessions.delete(effectiveSlot);
            try {
              if (typeof curSession.adbSession.stop === 'function') curSession.adbSession.stop();
            } catch (_) {}
            for (const sock of curSession.viewers) {
              try {
                if (!sock.destroyed) sock.end(buildWsServerFrame(0x8, Buffer.alloc(0)));
              } catch (_) {}
            }
            curSession.viewers.clear();
            if (typeof this._onStateChange === 'function') this._onStateChange(this.getStatus());
            throw reconfErr;
          }
          this._broadcastJson(curSession, {
            type: 'notice',
            level: 'warn',
            message: '当前设备暂不支持所选画质/帧率，已自动恢复原设置',
          });
        }
        this._broadcastJson(curSession, {
          type: 'meta',
          slot: effectiveSlot,
          source: 'adb',
          quality: curSession.quality,
          fps: curSession.targetFps,
          screenOff: Boolean(curSession.screenOff),
          screenOffMode: curSession.screenOffMode || '',
          screenPrivacy: Boolean(curSession.screenPrivacy),
          audioOutput: curSession.audioOutput,
          deviceName: curSession.deviceName,
          width: curSession.width,
          height: curSession.height,
          codec: curSession.codec,
        });
        if (typeof this._onStateChange === 'function') this._onStateChange(this.getStatus());
        return this.getStatus();
      }

      const requestedFps = nextFps;
      const effectiveNextFps = Math.min(nextFps, MAX_WEB10381_MIRROR_FPS);
      const qualityChanged = nextQuality !== curSession.quality;
      const fpsChanged = effectiveNextFps !== curSession.targetFps;
      const audioChanged = nextAudioOutput !== (curSession.audioOutput || 'phone');

      if (requestedFps > MAX_WEB10381_MIRROR_FPS) {
        if (typeof curSession._onLog === 'function') {
          curSession._onLog(
            'warn',
            `WebCodecs (10381) 协议最高仅支持 60 FPS，已忽略 ${requestedFps} FPS 请求（如需 90/120 FPS 请切换 ADB 低延迟投屏）`
          );
        }
        this._broadcastJson(curSession, {
          type: 'notice',
          level: 'warn',
          message: 'WebCodecs (10381) 协议最高仅支持 60 FPS，如需 90/120 FPS 请切换 ADB 低延迟投屏',
        });
        if (!qualityChanged && !fpsChanged && !audioChanged) {
          this._broadcastJson(curSession, {
            type: 'meta',
            slot: effectiveSlot,
            source: curSession.source,
            quality: curSession.quality,
            fps: curSession.targetFps,
            screenOff: Boolean(curSession.screenOff),
            screenOffMode: curSession.screenOffMode || '',
            screenPrivacy: Boolean(curSession.screenPrivacy),
            audioOutput: curSession.audioOutput || 'phone',
            deviceName: curSession.deviceName,
            width: curSession.width,
            height: curSession.height,
            codec: curSession.codec,
          });
          return this.getStatus();
        }
      }

      if (
        !qualityChanged &&
        !fpsChanged &&
        audioChanged &&
        !curSession.isSubWindow &&
        curSession.controlWs &&
        curSession.controlWs.readyState === 1
      ) {
        curSession.audioOutput = nextAudioOutput;
        curSession.controlWs.send(
          `PC_MIRROR_CONFIG:${JSON.stringify({
            sessionId: curSession.sessionId || 0,
            no_audio: nextAudioOutput === 'pc' ? 'false' : 'true',
            update_place: 'no_audio',
          })}`
        );
        if (typeof curSession._onLog === 'function') {
          curSession._onLog('info', `已切换投屏音频输出 (${effectiveSlot}): ${nextAudioOutput === 'pc' ? '电脑播放' : '手机/设备播放'}`);
        }
        this._broadcastJson(curSession, {
          type: 'meta',
          slot: effectiveSlot,
          source: curSession.source,
          quality: curSession.quality,
          fps: curSession.targetFps,
          screenOff: Boolean(curSession.screenOff),
          screenOffMode: curSession.screenOffMode || '',
          screenPrivacy: Boolean(curSession.screenPrivacy),
          audioOutput: curSession.audioOutput || 'phone',
          deviceName: curSession.deviceName,
          width: curSession.width,
          height: curSession.height,
          codec: curSession.codec,
        });
        if (typeof this._onStateChange === 'function') this._onStateChange(this.getStatus());
        return this.getStatus();
      }

      if (
        !fpsChanged &&
        nextQuality !== 3 &&
        curSession.quality !== 3 &&
        curSession.controlWs &&
        curSession.controlWs.readyState === 1
      ) {
        curSession.quality = nextQuality;
        curSession.controlWs.send(
          `RESOLUTION_SETTINGS:${JSON.stringify({ pixels: preset.imageQuality, sessionId: curSession.sessionId || 0 })}`
        );
        if (audioChanged && !curSession.isSubWindow) {
          curSession.audioOutput = nextAudioOutput;
          curSession.controlWs.send(
            `PC_MIRROR_CONFIG:${JSON.stringify({
              sessionId: curSession.sessionId || 0,
              no_audio: nextAudioOutput === 'pc' ? 'false' : 'true',
              update_place: 'no_audio',
            })}`
          );
        }
        if (typeof curSession._onLog === 'function') {
          curSession._onLog('info', `已切换投屏画质 (${effectiveSlot}): ${preset.label}`);
        }
        this._broadcastJson(curSession, {
          type: 'stream_reset',
          slot: effectiveSlot,
          source: curSession.source,
          quality: curSession.quality,
          fps: curSession.targetFps,
          screenPrivacy: Boolean(curSession.screenPrivacy),
          audioOutput: curSession.audioOutput || 'phone',
          deviceName: curSession.deviceName,
          width: curSession.width,
          height: curSession.height,
          codec: curSession.codec,
        });
        this._broadcastJson(curSession, {
          type: 'meta',
          slot: effectiveSlot,
          source: curSession.source,
          quality: curSession.quality,
          fps: curSession.targetFps,
          screenOff: Boolean(curSession.screenOff),
          screenOffMode: curSession.screenOffMode || '',
          screenPrivacy: Boolean(curSession.screenPrivacy),
          audioOutput: curSession.audioOutput || 'phone',
          deviceName: curSession.deviceName,
          width: curSession.width,
          height: curSession.height,
          codec: curSession.codec,
        });
        if (typeof this._onStateChange === 'function') this._onStateChange(this.getStatus());
        return this.getStatus();
      }

      const viewersCopy = Array.from(curSession.viewers);
      this._broadcastJson(curSession, {
        type: 'stream_reset',
        slot: effectiveSlot,
        source: '10381',
        quality: nextQuality,
        fps: effectiveNextFps,
        audioOutput: nextAudioOutput,
        deviceName: curSession.deviceName,
        width: curSession.width,
        height: curSession.height,
        codec: curSession.codec,
      });
      curSession.viewers.clear();
      if (!this.pendingViewers.has(effectiveSlot)) {
        this.pendingViewers.set(effectiveSlot, new Set());
      }
      const pendingSet = this.pendingViewers.get(effectiveSlot);
      for (const sock of viewersCopy) {
        if (!sock.destroyed) pendingSet.add(sock);
      }

      const savedConnector = curSession.connector;
      const savedAdbMgr = curSession.adbManager;
      const savedAdbSerial = curSession.adbSerial;
      const savedScreenOff = Boolean(curSession.screenOff);
      const savedScreenPrivacy = Boolean(curSession.screenPrivacy);
      const savedAudioOutput = nextAudioOutput;
      const savedOnLog = curSession._onLog || (() => {});
      const savedOnStateChange = this._onStateChange || (() => {});

      curSession.running = false;
      this.sessions.delete(effectiveSlot);
      if (curSession.videoWs && curSession.videoWs.readyState < 2) {
        try {
          curSession.videoWs.close(1000, 'reconfigure');
        } catch (_) {}
      }
      if (curSession.controlWs && curSession.controlWs.readyState < 2) {
        try {
          curSession.controlWs.close(1000, 'reconfigure');
        } catch (_) {}
      }

      savedOnLog('info', `正在重配置投屏参数 (${effectiveSlot}): ${preset.label}, ${effectiveNextFps}FPS`);
      return this.start(savedConnector, {
        slot: effectiveSlot,
        quality: nextQuality,
        fps: effectiveNextFps,
        screenOff: savedScreenOff,
        screenPrivacy: savedScreenPrivacy,
        audioOutput: savedAudioOutput,
        adbManager: savedAdbMgr,
        adbSerial: savedAdbSerial,
        onLog: savedOnLog,
        onStateChange: savedOnStateChange,
      });
    };

    const nextChain = (session._reconfChain || Promise.resolve()).catch(() => {}).then(runReconfigure);
    session._reconfChain = nextChain;
    return nextChain;
  }

  async setScreenOff(slot, enabled) {
    const effectiveSlot = String(slot || '').trim() || 'phone';
    const session = this.sessions.get(effectiveSlot);
    if (!session || !session.running) {
      throw new Error('当前设备未开启投屏');
    }
    const next = Boolean(enabled);
    if (session.source === 'adb' && session.adbSession) {
      session._pendingScreenOff = next;
      const seq = (session._screenOffSeq || 0) + 1;
      session._screenOffSeq = seq;
      const runToggle = async () => {
        if (!session.running || !session.adbSession) {
          if (session._screenOffSeq === seq) delete session._pendingScreenOff;
          return this.getStatus();
        }
        try {
          const res = await session.adbSession.setScreenOff(next);
          session.screenOff = Boolean(res.screenOff);
          session.screenOffMode = res.mode || '';
          if (session._screenOffSeq === seq) delete session._pendingScreenOff;
          this._broadcastJson(session, {
            type: 'meta',
            slot: effectiveSlot,
            source: 'adb',
            quality: session.quality,
            fps: session.targetFps,
            screenOff: session.screenOff,
            screenOffMode: session.screenOffMode,
            screenPrivacy: Boolean(session.screenPrivacy),
            audioOutput: session.audioOutput || 'phone',
            deviceName: session.deviceName,
            width: session.width,
            height: session.height,
            codec: session.codec,
          });
          if (typeof this._onStateChange === 'function') this._onStateChange(this.getStatus());
          return this.getStatus();
        } catch (err) {
          if (session._screenOffSeq === seq) delete session._pendingScreenOff;
          throw err;
        }
      };
      const prevChain = session._screenOffChain || Promise.resolve();
      const nextChain = prevChain.catch(() => {}).then(runToggle);
      session._screenOffChain = nextChain;
      return nextChain;
    }

    session.screenOff = next;
    session.screenOffMode = next ? '10381' : '';
    const viewersCopy = Array.from(session.viewers);
    session.viewers.clear();
    if (!this.pendingViewers.has(effectiveSlot)) {
      this.pendingViewers.set(effectiveSlot, new Set());
    }
    const pendingSet = this.pendingViewers.get(effectiveSlot);
    for (const sock of viewersCopy) {
      if (!sock.destroyed) pendingSet.add(sock);
    }

    const savedConnector = session.connector;
    const savedAdbMgr = session.adbManager;
    const savedAdbSerial = session.adbSerial;
    const savedOnLog = session._onLog || (() => {});
    const savedOnStateChange = this._onStateChange || (() => {});

    session.running = false;
    this.sessions.delete(effectiveSlot);
    if (session.videoWs && session.videoWs.readyState < 2) {
      try {
        session.videoWs.close(1000, 'screen_off_toggle');
      } catch (_) {}
    }
    if (session.controlWs && session.controlWs.readyState < 2) {
      try {
        session.controlWs.close(1000, 'screen_off_toggle');
      } catch (_) {}
    }

    return this.start(savedConnector, {
      slot: effectiveSlot,
      quality: session.quality,
      fps: session.targetFps,
      screenOff: next,
      screenPrivacy: Boolean(session.screenPrivacy),
      audioOutput: session.audioOutput || 'phone',
      adbManager: savedAdbMgr,
      adbSerial: savedAdbSerial,
      onLog: savedOnLog,
      onStateChange: savedOnStateChange,
    });
  }

  async setScreenPrivacy(slot, enabled) {
    const effectiveSlot = String(slot || '').trim() || 'phone';
    const session = this.sessions.get(effectiveSlot);
    if (!session || !session.running) {
      throw new Error('当前设备未开启投屏');
    }
    if (session.source === 'adb') {
      throw new Error('当前为 ADB 投屏通道，不显示通知、来电、控制中心和状态栏仅支持 WebCodecs (10381) 投屏引擎');
    }
    if (!session.controlWs || session.controlWs.readyState !== 1) {
      throw new Error('控制通道未就绪，无法切换投屏隐私保护');
    }
    const next = Boolean(enabled);
    const payload = {
      screenPrivacy: next ? 'true' : 'false',
      sessionId: session.sessionId || 0,
    };
    session.controlWs.send(`PC_MIRROR_CONFIG:${JSON.stringify(payload)}`);
    session.screenPrivacy = next;
    if (typeof session._onLog === 'function') {
      session._onLog('info', `已${next ? '开启' : '关闭'}投屏隐私保护（隐藏通知、来电、控制中心与状态栏）(${effectiveSlot})`);
    }
    this._broadcastJson(session, {
      type: 'meta',
      slot: effectiveSlot,
      source: session.source || '10381',
      quality: session.quality,
      fps: session.targetFps,
      screenOff: Boolean(session.screenOff),
      screenOffMode: session.screenOffMode || '',
      screenPrivacy: next,
      audioOutput: session.audioOutput || 'phone',
      deviceName: session.deviceName,
      width: session.width,
      height: session.height,
      codec: session.codec,
    });
    if (typeof this._onStateChange === 'function') this._onStateChange(this.getStatus());
    return this.getStatus();
  }

  async setAudioOutput(slot, audioOutput) {
    const effectiveSlot = String(slot || '').trim() || 'phone';
    const session = this.sessions.get(effectiveSlot);
    if (!session || !session.running) {
      throw new Error('当前设备未开启投屏');
    }
    if (session.isSubWindow) {
      throw new Error('应用子窗口暂不支持单独切换电脑播放音频，请在主投屏窗口中切换');
    }
    const next = audioOutput === 'pc' ? 'pc' : 'phone';
    if (session.source === 'adb') {
      return this.reconfigure(effectiveSlot, { audioOutput: next });
    }
    if (session.controlWs && session.controlWs.readyState === 1) {
      const payload = {
        sessionId: session.sessionId || 0,
        no_audio: next === 'pc' ? 'false' : 'true',
        update_place: 'no_audio',
      };
      session.controlWs.send(`PC_MIRROR_CONFIG:${JSON.stringify(payload)}`);
      session.audioOutput = next;
      if (typeof session._onLog === 'function') {
        session._onLog('info', `已切换投屏音频输出 (${effectiveSlot}): ${next === 'pc' ? '电脑播放' : '手机/设备播放'}`);
      }
      this._broadcastJson(session, {
        type: 'meta',
        slot: effectiveSlot,
        source: session.source || '10381',
        quality: session.quality,
        fps: session.targetFps,
        screenOff: Boolean(session.screenOff),
        screenOffMode: session.screenOffMode || '',
        screenPrivacy: Boolean(session.screenPrivacy),
        audioOutput: next,
        deviceName: session.deviceName,
        width: session.width,
        height: session.height,
        codec: session.codec,
      });
      if (typeof this._onStateChange === 'function') this._onStateChange(this.getStatus());
      return this.getStatus();
    }
    return this.reconfigure(effectiveSlot, { audioOutput: next });
  }

  attachViewer(slot, req, socket, head) {
    const effectiveSlot = String(slot || '').trim() || 'phone';
    const wsKey = req.headers['sec-websocket-key'];
    if (!wsKey) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const acceptKey = crypto
      .createHash('sha1')
      .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');

    if (typeof socket.setNoDelay === 'function') {
      socket.setNoDelay(true);
    }

    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${acceptKey}`,
        '',
        '',
      ].join('\r\n')
    );

    const session = this.sessions.get(effectiveSlot);
    if (session && session.running) {
      session.viewers.add(socket);
      socket.write(
        buildWsServerFrame(
          0x1,
          Buffer.from(
            JSON.stringify({
              type: 'meta',
              slot: effectiveSlot,
              source: session.source || '10381',
              isAdbOnly: Boolean(session.isAdbOnly),
              brand: session.brand || '',
              brandLabel: session.brandLabel || '',
              quality: session.quality,
              fps: session.targetFps,
              screenOff: Boolean(session.screenOff),
              screenOffMode: session.screenOffMode || '',
              screenPrivacy: Boolean(session.screenPrivacy),
              audioOutput: session.audioOutput || 'phone',
              deviceName: session.deviceName,
              width: session.width,
              height: session.height,
              codec: session.codec,
              isSubWindow: Boolean(session.isSubWindow),
              parentSlot: session.parentSlot || '',
              appPackageName: session.appPackageName || '',
              appName: session.appName || '',
            }),
            'utf8'
          )
        )
      );
      if (session.bgCast) {
        socket.write(
          buildWsServerFrame(
            0x1,
            Buffer.from(JSON.stringify({ type: 'bg_cast', ...session.bgCast }), 'utf8')
          )
        );
      }
      if (session.gopComplete && Array.isArray(session.gopFrames) && session.gopFrames.length > 0) {
        for (const pkt of session.gopFrames) {
          socket.write(buildWsServerFrame(0x2, pkt));
        }
      } else if (session.lastKeyFrame) {
        socket.write(buildWsServerFrame(0x2, session.lastKeyFrame));
      }
    } else {
      if (!this.pendingViewers.has(effectiveSlot)) {
        this.pendingViewers.set(effectiveSlot, new Set());
      }
      this.pendingViewers.get(effectiveSlot).add(socket);
    }

    const parseState = { buf: head && head.length ? Buffer.from(head) : Buffer.alloc(0) };
    socket.on('data', (chunk) => {
      parseWsClientFrames(parseState, chunk, (opcode, payload) => {
        if (opcode === 0x8) {
          try {
            socket.end(buildWsServerFrame(0x8, payload.subarray(0, 2)));
          } catch (_) {
            // ignore
          }
          return;
        }
        if (opcode === 0x9) {
          try {
            socket.write(buildWsServerFrame(0xa, payload));
          } catch (_) {
            // ignore
          }
          return;
        }
        if (opcode === 0x1) {
          try {
            const cmd = JSON.parse(payload.toString('utf8'));
            if (cmd && cmd.type === 'client_log') {
              const s = this.sessions.get(effectiveSlot);
              if (s && typeof s._onLog === 'function') {
                const lvl = cmd.level === 'error' ? 'error' : cmd.level === 'warn' ? 'warn' : 'info';
                s._onLog(lvl, `[渲染器-${effectiveSlot}] ${String(cmd.message || '')}`);
              }
              return;
            }
            if (cmd && cmd.type === 'screen_off') {
              this.setScreenOff(effectiveSlot, Boolean(cmd.enabled)).catch((err) => {
                const s = this.sessions.get(effectiveSlot);
                if (s && typeof s._onLog === 'function') {
                  s._onLog('warn', `切换熄屏控制失败 (${effectiveSlot}): ${err.message}`);
                }
              });
              return;
            }
            if (cmd && cmd.type === 'screen_privacy') {
              this.setScreenPrivacy(effectiveSlot, Boolean(cmd.enabled)).catch((err) => {
                const s = this.sessions.get(effectiveSlot);
                if (s && typeof s._onLog === 'function') {
                  s._onLog('warn', `切换投屏隐私保护失败 (${effectiveSlot}): ${err.message}`);
                }
                if (s) {
                  this._broadcastJson(s, {
                    type: 'notice',
                    level: 'warn',
                    message: err.message || '切换投屏隐私保护失败',
                  });
                  this._broadcastJson(s, {
                    type: 'meta',
                    slot: effectiveSlot,
                    source: s.source || '10381',
                    quality: s.quality,
                    fps: s.targetFps,
                    screenOff: Boolean(s.screenOff),
                    screenOffMode: s.screenOffMode || '',
                    screenPrivacy: Boolean(s.screenPrivacy),
                    audioOutput: s.audioOutput || 'phone',
                    deviceName: s.deviceName,
                    width: s.width,
                    height: s.height,
                    codec: s.codec,
                  });
                }
              });
              return;
            }
            if (cmd && cmd.type === 'audio_output') {
              this.setAudioOutput(effectiveSlot, cmd.audioOutput).catch((err) => {
                const s = this.sessions.get(effectiveSlot);
                if (s && typeof s._onLog === 'function') {
                  s._onLog('warn', `切换投屏音频输出失败 (${effectiveSlot}): ${err.message}`);
                }
                if (s) {
                  this._broadcastJson(s, {
                    type: 'notice',
                    level: 'warn',
                    message: err.message || '切换投屏音频输出失败',
                  });
                  this._broadcastJson(s, {
                    type: 'meta',
                    slot: effectiveSlot,
                    source: s.source || '10381',
                    quality: s.quality,
                    fps: s.targetFps,
                    screenOff: Boolean(s.screenOff),
                    screenOffMode: s.screenOffMode || '',
                    screenPrivacy: Boolean(s.screenPrivacy),
                    audioOutput: s.audioOutput || 'phone',
                    deviceName: s.deviceName,
                    width: s.width,
                    height: s.height,
                    codec: s.codec,
                  });
                }
              });
              return;
            }
            if (cmd && cmd.type === 'refresh_orientation') {
              const s = this.sessions.get(effectiveSlot);
              if (s && s.source === 'adb' && s.adbSession) {
                s.adbSession.refreshOrientation(true).catch(() => {});
              }
              return;
            }
            if (cmd && cmd.type === 'request_keyframe') {
              const s = this.sessions.get(effectiveSlot);
              if (s && s.running && !(s.adbSession && s.adbSession._reconfiguring)) {
                const now = Date.now();
                if (now - (s._lastKeyFrameReqAt || 0) >= 2500) {
                  s._lastKeyFrameReqAt = now;
                  if (s.source === 'adb' && s.adbSession && typeof s.adbSession.requestKeyFrame === 'function') {
                    s.adbSession.requestKeyFrame();
                  }
                }
              }
              return;
            }
            if (cmd && cmd.type === 'reconfigure') {
              this.reconfigure(effectiveSlot, {
                quality: cmd.quality,
                fps: cmd.fps,
                audioOutput: cmd.audioOutput,
              }).catch((err) => {
                const s = this.sessions.get(effectiveSlot);
                if (s && typeof s._onLog === 'function') {
                  s._onLog('warn', `切换投屏参数失败 (${effectiveSlot}): ${err.message}`);
                }
                if (s) {
                  this._broadcastJson(s, {
                    type: 'notice',
                    level: 'error',
                    message: `切换投屏参数失败：${err.message}`,
                  });
                }
              });
              return;
            }
            if (cmd && cmd.type === 'phone_screenshot') {
              this.triggerPhoneScreenshot(effectiveSlot).catch((err) => {
                const s = this.sessions.get(effectiveSlot);
                if (s && typeof s._onLog === 'function') {
                  s._onLog('warn', `触发手机截屏失败 (${effectiveSlot}): ${err.message}`);
                }
                if (s) {
                  this._broadcastJson(s, {
                    type: 'screenshot_result',
                    ok: false,
                    target: 'phone',
                    message: err.message || '手机截屏失败',
                  });
                }
              });
              return;
            }
            this.sendControl(effectiveSlot, cmd);
          } catch (_) {
            // ignore malformed JSON
          }
        }
      });
    });

    const removeSock = () => {
      const s = this.sessions.get(effectiveSlot);
      if (s) s.viewers.delete(socket);
      const p = this.pendingViewers.get(effectiveSlot);
      if (p) p.delete(socket);
    };
    socket.on('close', removeSock);
    socket.on('error', removeSock);
  }

  _handleBgCastMessage(session, msg) {
    const text = String(msg || '');
    if (!text.startsWith('BG_CAST:')) return false;
    let info = null;
    try {
      info = JSON.parse(text.slice('BG_CAST:'.length).trim());
    } catch (_) {
      return false;
    }
    if (!info || typeof info !== 'object') return false;
    const appPackageName = String(info.appPackageName || '').trim();
    const appName = String(info.appName || '').trim();
    const isCanShowAppName = Boolean(info.isCanShowAppName);
    const appBgCastType = Number(info.appBgCastType !== undefined ? info.appBgCastType : 0);
    const isEnterPrivacyPage = Boolean(info.isEnterPrivacyPage);
    // AppBgCastType: 0/1 supported, 2 = NOT_SUPPORTED_APP_SCREEN
    const canOpenSubWindow = Boolean(
      appPackageName &&
      appPackageName !== 'mirror' &&
      appBgCastType !== 2 &&
      !isEnterPrivacyPage
    );
    const bgCast = {
      appName,
      appPackageName,
      isCanShowAppName,
      appBgCastType,
      isEnterPrivacyPage,
      sessionId: info.sessionId !== undefined ? Number(info.sessionId) : 0,
      subSessionIds: Array.isArray(info.subSessionIds) ? info.subSessionIds : [],
      subSessionInfoMap: info.subSessionInfoMap && typeof info.subSessionInfoMap === 'object' ? info.subSessionInfoMap : null,
      canOpenSubWindow,
      updatedAt: Date.now(),
    };
    session.bgCast = bgCast;
    this._broadcastJson(session, { type: 'bg_cast', ...bgCast });

    // Update active child sub-window titles if device reports upperAppName changes
    // or auto-close child sub-window if its sessionId disappeared from subSessionIds
    const activeSubIds = new Set((bgCast.subSessionIds || []).map((x) => Number(x)).filter((x) => x > 0));
    for (const [subSlot, sub] of this.sessions.entries()) {
      if (!sub || !sub.running || !sub.isSubWindow || sub.parentSlot !== session.slot) continue;
      if (sub.source === '10381' && sub.sessionId > 0 && bgCast.subSessionIds && !activeSubIds.has(sub.sessionId)) {
        sub.running = false;
        this.sessions.delete(subSlot);
        if (sub.videoWs) {
          try { sub.videoWs.close(); } catch (_) {}
        }
        this._broadcastJson(sub, { type: 'subwindow_closed', slot: subSlot, reason: 'app-closed' });
        for (const sock of sub.viewers) {
          try {
            if (!sock.destroyed) sock.end(buildWsServerFrame(0x8, Buffer.alloc(0)));
          } catch (_) {}
        }
        sub.viewers.clear();
        if (typeof sub._onSubWindowClosed === 'function') {
          try { sub._onSubWindowClosed(subSlot, 'app-closed'); } catch (_) {}
        }
        continue;
      }
      if (!bgCast.subSessionInfoMap) continue;
      const subMeta = bgCast.subSessionInfoMap[String(sub.sessionId)] || bgCast.subSessionInfoMap[sub.winId];
      if (subMeta && typeof subMeta === 'object' && subMeta.upperAppName) {
        const nextName = String(subMeta.upperAppName).trim();
        if (nextName && nextName !== sub.deviceName) {
          sub.deviceName = nextName;
          sub.appName = nextName;
          if (subMeta.upperAppPackageName) sub.appPackageName = String(subMeta.upperAppPackageName);
          this._broadcastJson(sub, {
            type: 'meta',
            slot: sub.slot,
            source: sub.source,
            quality: sub.quality,
            fps: sub.targetFps,
            deviceName: sub.deviceName,
            width: sub.width,
            height: sub.height,
            codec: sub.codec,
            isSubWindow: true,
            parentSlot: sub.parentSlot,
            appPackageName: sub.appPackageName,
            appName: sub.appName,
          });
        }
      }
    }
    return true;
  }

  _handleDeviceControlTextMessage(session, msg) {
    const text = String(msg || '');
    if (text.startsWith('BG_CAST:')) {
      return this._handleBgCastMessage(session, text);
    }
    if (!text.startsWith('PHONE_SCREENSHOT_NOTIFY:')) return false;
    const raw = text.slice('PHONE_SCREENSHOT_NOTIFY:'.length).trim().toLowerCase();
    const ok = raw === 'success' || raw.includes('"success"') || raw.includes('ok');
    if (typeof session._onLog === 'function') {
      session._onLog(ok ? 'info' : 'warn', `手机截屏结果 (${session.slot}): ${raw || (ok ? 'success' : 'fail')}`);
    }
    this._broadcastJson(session, {
      type: 'screenshot_result',
      ok,
      target: 'phone',
      message: ok ? '手机截屏成功，已保存至手机相册' : '手机截屏失败，请检查手机端状态',
    });
    return true;
  }

  async triggerPhoneScreenshot(slot) {
    const effectiveSlot = String(slot || '').trim() || 'phone';
    const session = this.sessions.get(effectiveSlot);
    if (!session || !session.running) {
      throw new Error('当前设备未开启投屏');
    }
    if (session.source === 'adb' && session.adbSession) {
      if (typeof session.adbSession.takePhoneScreenshot !== 'function') {
        throw new Error('当前 ADB 会话不支持触发手机截屏');
      }
      await session.adbSession.takePhoneScreenshot();
      this._broadcastJson(session, {
        type: 'screenshot_result',
        ok: true,
        target: 'phone',
        message: '已触发手机截屏，已保存至手机相册',
      });
      return { ok: true, source: 'adb' };
    }
    if (!session.controlWs || session.controlWs.readyState !== 1) {
      throw new Error('控制通道未就绪，无法触发手机截屏');
    }
    const payload = { sessionId: session.sessionId || 0 };
    session.controlWs.send(`PHONE_SCREENSHOT:${JSON.stringify(payload)}`);
    if (typeof session._onLog === 'function') {
      session._onLog('info', `已发送手机截屏指令 (${effectiveSlot})`);
    }
    return { ok: true, source: '10381' };
  }

  sendControl(slot, cmd) {
    if (!cmd || typeof cmd !== 'object') return false;
    const effectiveSlot = String(slot || '').trim() || 'phone';
    const session = this.sessions.get(effectiveSlot);
    if (!session || !session.running) return false;
    if (cmd.type === 'phone_screenshot') {
      this.triggerPhoneScreenshot(effectiveSlot).catch((err) => {
        if (typeof session._onLog === 'function') {
          session._onLog('warn', `触发手机截屏失败 (${effectiveSlot}): ${err.message}`);
        }
        this._broadcastJson(session, {
          type: 'screenshot_result',
          ok: false,
          target: 'phone',
          message: err.message || '手机截屏失败',
        });
      });
      return true;
    }
    if (session.source === 'adb' && session.adbSession) {
      if (cmd.type === 'keycode' && Number(cmd.keycode) === 26) {
        if ((Number(cmd.action) || 0) === 0) {
          const currentTarget =
            session._pendingScreenOff !== undefined ? session._pendingScreenOff : Boolean(session.screenOff);
          this.setScreenOff(effectiveSlot, !currentTarget).catch((err) => {
            if (typeof session._onLog === 'function') {
              session._onLog('warn', `切换熄屏状态失败 (${effectiveSlot}): ${err.message}`);
            }
          });
        }
        return true;
      }
      return session.adbSession.sendControl(cmd);
    }
    if (!session.controlWs || session.controlWs.readyState !== 1) return false;
    const sid = session.sessionId || 0;

    if (cmd.type === 'mouse') {
      const payload = {
        action: Number(cmd.action) || 0,
        buttons: Number(cmd.buttons !== undefined ? cmd.buttons : 1),
        id: Number(cmd.id) || 0,
        position: {
          point_x: Math.round(Number(cmd.point_x) || 0),
          point_y: Math.round(Number(cmd.point_y) || 0),
          screen_width: Math.round(Number(cmd.screen_width || session.width) || 1260),
          screen_height: Math.round(Number(cmd.screen_height || session.height) || 2800),
        },
        sessionId: sid,
      };
      session.controlWs.send(`MOUSE_EVENT:${JSON.stringify(payload)}`);
      return true;
    }

    if (cmd.type === 'scroll') {
      const payload = {
        hscroll: Number(cmd.hscroll) || 0,
        vscroll: Number(cmd.vscroll) || 0,
        wheel_ratio: Number(cmd.wheel_ratio) || 1,
        position: {
          point_x: Math.round(Number(cmd.point_x) || 0),
          point_y: Math.round(Number(cmd.point_y) || 0),
          screen_width: Math.round(Number(cmd.screen_width || session.width) || 1260),
          screen_height: Math.round(Number(cmd.screen_height || session.height) || 2800),
        },
        sessionId: sid,
      };
      session.controlWs.send(`SCROLL_EVENT:${JSON.stringify(payload)}`);
      return true;
    }

    if (cmd.type === 'keycode') {
      const payload = {
        action: Number(cmd.action) || 0,
        keycode: Number(cmd.keycode) || 0,
        metastate: Number(cmd.metastate) || 0,
        sessionId: sid,
      };
      session.controlWs.send(`KEYCODE_EVENT:${JSON.stringify(payload)}`);
      return true;
    }

    if (cmd.type === 'text') {
      const payload = {
        newCursorPosition: 1,
        textEventType: 0,
        text: String(cmd.text || ''),
        sessionId: sid,
      };
      session.controlWs.send(`TEXT_EVENT:${JSON.stringify(payload)}`);
      return true;
    }

    if (cmd.type === 'resolution') {
      const payload = {
        pixels: Number(cmd.pixels) || 2,
        sessionId: sid,
      };
      session.controlWs.send(`RESOLUTION_SETTINGS:${JSON.stringify(payload)}`);
      return true;
    }

    if (cmd.type === 'screen_privacy') {
      const next = Boolean(cmd.enabled);
      const payload = {
        screenPrivacy: next ? 'true' : 'false',
        sessionId: sid,
      };
      session.controlWs.send(`PC_MIRROR_CONFIG:${JSON.stringify(payload)}`);
      session.screenPrivacy = next;
      return true;
    }

    return false;
  }

  async listLaunchableApps(slot, { adbManager = null } = {}) {
    const effectiveSlot = String(slot || '').trim() || 'phone';
    const session = this.sessions.get(effectiveSlot);
    const parentSlot = session && session.isSubWindow ? session.parentSlot : effectiveSlot;
    const parent = this.sessions.get(parentSlot) || session;
    const source = parent ? parent.source || '10381' : '10381';
    const bgCast = parent && parent.bgCast ? parent.bgCast : null;

    let apps = [];
    let fgPkg = '';
    const effectiveAdbMgr = adbManager || (parent && parent.adbManager) || null;
    let serial = (parent && parent.adbSerial) || '';
    if (!serial && effectiveAdbMgr && typeof effectiveAdbMgr.listDevices === 'function') {
      try {
        const devices = await effectiveAdbMgr.listDevices();
        const snap = parent && parent.connector && typeof parent.connector.getSnapshot === 'function'
          ? parent.connector.getSnapshot()
          : {};
        const matched = effectiveAdbMgr.findMatchingDevice(devices, {
          slot: parentSlot,
          ip: snap.ip || '',
          model: snap.deviceInfo && snap.deviceInfo.mobileDeviceName,
          product: snap.deviceInfo && snap.deviceInfo.product,
        });
        if (matched && matched.serial) serial = matched.serial;
      } catch (_) {}
    }

    if (effectiveAdbMgr && serial) {
      const cached = this._appsCache.get(serial);
      if (cached && Date.now() - cached.fetchedAt < 30000 && cached.apps.length > 0) {
        apps = cached.apps;
      } else {
        try {
          apps = await listScrcpyApps(effectiveAdbMgr, serial);
          if (apps.length > 0) {
            this._appsCache.set(serial, { fetchedAt: Date.now(), apps });
          }
        } catch (_) {}
      }
      fgPkg = await getAdbForegroundApp(effectiveAdbMgr, serial).catch(() => '');
    }

    let foreground = null;
    if (fgPkg) {
      const hit = apps.find((a) => a.packageName === fgPkg);
      foreground = { packageName: fgPkg, name: (hit && hit.name) || fgPkg };
    } else if (bgCast && bgCast.canOpenSubWindow && bgCast.appPackageName) {
      foreground = { packageName: bgCast.appPackageName, name: bgCast.appName || bgCast.appPackageName };
    }

    const openSubWindows = [];
    for (const s of this.sessions.values()) {
      if (s && s.running && s.isSubWindow && s.parentSlot === parentSlot && s.appPackageName) {
        openSubWindows.push({
          slot: s.slot,
          packageName: s.appPackageName,
          appName: s.appName || s.deviceName || s.appPackageName,
        });
      }
    }

    return {
      source,
      slot: parentSlot,
      hasAdb: Boolean(effectiveAdbMgr && serial),
      foreground,
      bgCast,
      apps,
      openSubWindows,
    };
  }

  async openSubWindow(
    parentSlot,
    {
      packageName = '',
      appName = '',
      adbManager = null,
      onLog = () => {},
      onStateChange = () => {},
      onSubWindowClosed = null,
    } = {}
  ) {
    const cleanParent = String(parentSlot || '').trim() || 'phone';
    const parent = this.sessions.get(cleanParent);
    if (!parent || !parent.running) {
      throw new Error('请先开启主投屏窗口后再新建应用窗口');
    }
    this._subSeq += 1;
    const subSlot = `${cleanParent}::app::${this._subSeq}`;
    const winId = String(100 + this._subSeq);
    const preset = MIRROR_QUALITY_PRESETS[parent.quality] || MIRROR_QUALITY_PRESETS[2];
    const logFn = typeof onLog === 'function' ? onLog : (parent._onLog || (() => {}));
    const stateFn = typeof onStateChange === 'function' ? onStateChange : (this._onStateChange || (() => {}));

    // Branch A: ADB low-latency virtual display via scrcpy-server new_display + TYPE_START_APP
    if (parent.source === 'adb') {
      const effectiveAdbMgr = adbManager || parent.adbManager;
      const serial = parent.adbSerial || (parent.adbSession && parent.adbSession.serial) || '';
      if (!effectiveAdbMgr || !serial) {
        throw new Error('ADB 连接未就绪，无法创建应用虚拟屏窗口');
      }
      let targetPkg = String(packageName || '').trim();
      if (!targetPkg) {
        targetPkg = await getAdbForegroundApp(effectiveAdbMgr, serial).catch(() => '');
      }
      if (!targetPkg) {
        throw new Error('未检测到当前前台应用，请在下拉列表中选择要打开的应用');
      }
      for (const s of this.sessions.values()) {
        if (s && s.running && s.isSubWindow && s.parentSlot === cleanParent && s.appPackageName === targetPkg) {
          return {
            ok: true,
            reused: true,
            slot: s.slot,
            parentSlot: cleanParent,
            source: s.source || 'adb',
            packageName: s.appPackageName,
            appName: s.appName || s.deviceName || targetPkg,
            winId: s.winId,
          };
        }
      }
      let targetName = String(appName || '').trim();
      if (!targetName) {
        const cached = this._appsCache.get(serial);
        const hit = cached && cached.apps.find((a) => a.packageName === targetPkg);
        targetName = (hit && hit.name) || targetPkg;
      }

      const subSession = {
        slot: subSlot,
        parentSlot: cleanParent,
        isSubWindow: true,
        appPackageName: targetPkg,
        appName: targetName,
        winId,
        running: true,
        source: 'adb',
        adbEngine: 'scrcpy',
        quality: parent.quality,
        targetFps: parent.targetFps,
        screenOff: false,
        screenOffMode: '',
        audioOutput: 'phone',
        connector: parent.connector,
        adbManager: effectiveAdbMgr,
        adbSerial: serial,
        deviceName: targetName,
        width: 720,
        height: 1600,
        codec: 'avc1.42e01f',
        sessionId: 0,
        sps: null,
        pps: null,
        lastKeyFrame: null,
        gopFrames: [],
        gopBytes: 0,
        gopComplete: false,
        frameCount: 0,
        fps: 0,
        _fpsCounter: 0,
        _fpsLastAt: Date.now(),
        _onLog: logFn,
        _onSubWindowClosed: typeof onSubWindowClosed === 'function' ? onSubWindowClosed : null,
        videoWs: null,
        controlWs: null,
        ownsControlWs: false,
        adbSession: null,
        viewers: new Set(),
      };
      this._attachPendingViewers(subSession);
      this.sessions.set(subSlot, subSession);

      const scrcpyPath = resolveScrcpyServerPath();
      const scrcpySess = new ScrcpyMirrorSession({
        adbManager: effectiveAdbMgr,
        serial,
        slot: subSlot,
        deviceName: targetName,
        adbMaxSize: preset.adbMaxSize,
        adbBitRate: preset.adbBitRate,
        fps: parent.targetFps,
        initialWidth: 720,
        initialHeight: 1600,
        newDisplay: true,
        startAppPackage: targetPkg,
        vdDestroyContent: true,
        vdSystemDecorations: false,
        displayImePolicy: 'local',
        screenOff: false,
        audioOutput: 'phone',
        serverPath: scrcpyPath,
        onMeta: (meta) => {
          if (!subSession.running) return;
          if (meta.width) subSession.width = Number(meta.width);
          if (meta.height) subSession.height = Number(meta.height);
          if (meta.codec) subSession.codec = String(meta.codec);
          this._broadcastJson(subSession, {
            type: 'meta',
            slot: subSlot,
            source: 'adb',
            quality: subSession.quality,
            fps: subSession.targetFps,
            deviceName: subSession.deviceName,
            width: subSession.width,
            height: subSession.height,
            codec: subSession.codec,
            isSubWindow: true,
            parentSlot: cleanParent,
            appPackageName: targetPkg,
            appName: targetName,
          });
        },
        onFrame: (frame) => {
          if (!subSession.running) return;
          const { annexB, nalus, sps, pps, isKey } = frame;
          this._pushVideoPayload(subSession, annexB, nalus, sps, pps, isKey);
        },
        onLog: logFn,
        onExit: (reason) => {
          if (!subSession.running) return;
          subSession.running = false;
          if (this.sessions.get(subSlot) === subSession) {
            this.sessions.delete(subSlot);
          }
          this._broadcastJson(subSession, { type: 'subwindow_closed', slot: subSlot, reason });
          for (const sock of subSession.viewers) {
            try {
              if (!sock.destroyed) sock.end(buildWsServerFrame(0x8, Buffer.alloc(0)));
            } catch (_) {}
          }
          subSession.viewers.clear();
          logFn('info', `应用子窗口已关闭 (${subSlot}): ${reason}`);
          if (typeof subSession._onSubWindowClosed === 'function') {
            try { subSession._onSubWindowClosed(subSlot, reason); } catch (_) {}
          }
          stateFn(this.getStatus());
        },
      });
      try {
        await scrcpySess.start();
      } catch (err) {
        subSession.running = false;
        if (this.sessions.get(subSlot) === subSession) {
          this.sessions.delete(subSlot);
        }
        for (const sock of subSession.viewers) {
          try {
            if (!sock.destroyed) sock.end(buildWsServerFrame(0x8, Buffer.alloc(0)));
          } catch (_) {}
        }
        subSession.viewers.clear();
        throw err;
      }
      subSession.adbSession = scrcpySess;
      stateFn(this.getStatus());
      return { ok: true, slot: subSlot, parentSlot: cleanParent, source: 'adb', packageName: targetPkg, appName: targetName, winId };
    }

    // Branch B: Official WebCodecs 10381 /mirror/app_screens + shared parent controlWs
    const targetPkg = String(packageName || (parent.bgCast && parent.bgCast.appPackageName) || '').trim();
    const targetName = String(appName || (parent.bgCast && parent.bgCast.appName) || targetPkg).trim();
    if (!targetPkg) {
      throw new Error('请先在手机主屏打开要分窗的应用，再点击「新建窗口打开」');
    }
    for (const s of this.sessions.values()) {
      if (s && s.running && s.isSubWindow && s.parentSlot === cleanParent && s.appPackageName === targetPkg) {
        return {
          ok: true,
          reused: true,
          slot: s.slot,
          parentSlot: cleanParent,
          source: s.source || '10381',
          packageName: s.appPackageName,
          appName: s.appName || s.deviceName || targetPkg,
          winId: s.winId,
        };
      }
    }
    if (!parent.connector || parent.connector.status !== 'connected') {
      throw new Error('设备控制连接已断开，无法新建应用窗口');
    }
    const snap = parent.connector.getSnapshot();
    const wsScheme = snap.wsScheme === 'ws' ? 'ws' : 'wss';
    const mirrorPort = Number(snap.mirrorPort) || 10381;
    const token = snap.token || '';

    logFn('info', `正在建立 10381 应用子窗口 (${subSlot}): ${targetName} (${targetPkg}) -> /mirror/app_screens`);
    const appConn = await this._connectDeviceWsWithFallback({
      ip: snap.ip,
      port: mirrorPort,
      path: '/mirror/app_screens',
      preferredScheme: wsScheme,
      token,
      onLog: logFn,
    });
    const subVideoWs = appConn.ws;

    const subSession = {
      slot: subSlot,
      parentSlot: cleanParent,
      isSubWindow: true,
      appPackageName: targetPkg,
      appName: targetName,
      winId,
      running: true,
      source: '10381',
      quality: parent.quality,
      targetFps: parent.targetFps,
      screenOff: false,
      screenOffMode: '',
      audioOutput: 'phone',
      connector: parent.connector,
      adbManager: parent.adbManager,
      adbSerial: parent.adbSerial,
      deviceName: targetName,
      width: 360,
      height: 800,
      codec: 'avc1.42e01f',
      sessionId: 0,
      sps: null,
      pps: null,
      lastKeyFrame: null,
      frameCount: 0,
      fps: 0,
      _fpsCounter: 0,
      _fpsLastAt: Date.now(),
      _onLog: logFn,
      _onSubWindowClosed: typeof onSubWindowClosed === 'function' ? onSubWindowClosed : null,
      videoWs: subVideoWs,
      controlWs: parent.controlWs,
      ownsControlWs: false, // Shared with parent — NEVER close parent controlWs on sub-window close
      adbSession: null,
      viewers: new Set(),
    };
    this._attachPendingViewers(subSession);
    this.sessions.set(subSlot, subSession);

    subVideoWs.on('message', (msg) => {
      if (!subSession.running) return;
      if (typeof msg === 'string') {
        if (msg.startsWith('DEVICE_INFO:')) {
          try {
            const info = JSON.parse(msg.slice('DEVICE_INFO:'.length).trim());
            if (info.video_width) subSession.width = Number(info.video_width);
            if (info.video_height) subSession.height = Number(info.video_height);
            if (info.sessionId !== undefined) subSession.sessionId = Number(info.sessionId) || 0;
            this._broadcastJson(subSession, {
              type: 'device_info',
              slot: subSlot,
              source: '10381',
              quality: subSession.quality,
              fps: subSession.targetFps,
              deviceName: subSession.deviceName,
              width: subSession.width,
              height: subSession.height,
              codec: subSession.codec,
              isSubWindow: true,
              parentSlot: cleanParent,
              appPackageName: targetPkg,
              appName: targetName,
              raw: info,
            });
          } catch (_) {}
        } else if (msg.startsWith('BG_CAST:')) {
          this._handleBgCastMessage(parent, msg);
        } else if (msg.startsWith('PHONE_SCREENSHOT_NOTIFY:')) {
          this._handleDeviceControlTextMessage(subSession, msg);
        }
        return;
      }
      const annexB = extractAnnexBPayload(msg);
      if (!annexB) return;
      const { nalus, sps, pps, hasIdr } = extractH264Nalus(annexB);
      this._pushVideoPayload(subSession, annexB, nalus, sps, pps, hasIdr);
    });

    const cleanupSub = (reasonText = '') => {
      if (!subSession.running) return;
      subSession.running = false;
      if (this.sessions.get(subSlot) === subSession) {
        this.sessions.delete(subSlot);
      }
      this._broadcastJson(subSession, { type: 'subwindow_closed', slot: subSlot, reason: reasonText });
      for (const sock of subSession.viewers) {
        try {
          if (!sock.destroyed) sock.end(buildWsServerFrame(0x8, Buffer.alloc(0)));
        } catch (_) {}
      }
      subSession.viewers.clear();
      logFn('info', `10381 应用子窗口已结束 (${subSlot}${reasonText ? `: ${reasonText}` : ''})`);
      if (typeof subSession._onSubWindowClosed === 'function') {
        try { subSession._onSubWindowClosed(subSlot, reasonText); } catch (_) {}
      }
      stateFn(this.getStatus());
    };
    subVideoWs.once('close', ({ code, reason }) => cleanupSub(`code=${code}${reason ? `, ${reason}` : ''}`));
    subVideoWs.once('error', (err) => cleanupSub(err.message));

    const subPayload = {
      app_package_name: targetPkg,
      device_type: 1,
      first_file_open: true,
      frame_with_time: true,
      hardware_decode_support: { h264MP: false },
      image_quality: preset.imageQuality,
      max_size: preset.maxSize,
      bit_rate: preset.adbBitRate,
      mime_type: 'video/avc',
      mime_type2: ['h264MP', 'h264BP'],
      mirror_type: 0,
      msg_send_key_mode: '0',
      need_open_file: true,
      no_audio: true,
      pc_version: '721',
      refresh_rate: parent.targetFps,
      screenOffMirroringEnabled: false,
      screenPrivacy: Boolean(parent.screenPrivacy),
      show_touch_spot: false,
      split_frame: false,
      support_drag: true,
      video_height: 800,
      video_width: 360,
      winId,
    };
    subVideoWs.send(`SCREEN_START:${JSON.stringify(subPayload)}`);
    stateFn(this.getStatus());
    return { ok: true, slot: subSlot, parentSlot: cleanParent, source: '10381', packageName: targetPkg, appName: targetName, winId };
  }

  stop(slot = null) {
    const baseTargets = slot && slot !== 'all' ? [slot] : Array.from(this.sessions.keys());
    const targetSet = new Set(baseTargets);
    // Cascade-stop any child app sub-windows when closing a parent slot
    if (slot && slot !== 'all') {
      for (const [k, s] of this.sessions.entries()) {
        if (s && s.parentSlot === slot) targetSet.add(k);
      }
    }
    for (const s of targetSet) {
      const sess = this.sessions.get(s);
      if (!sess) continue;
      sess.running = false;
      if (sess.adbSession) {
        try {
          sess.adbSession.stop();
        } catch (_) {
          // ignore
        }
      }
      if (sess.videoWs && sess.videoWs.readyState < 2) {
        try {
          sess.videoWs.close(1000, 'user stop');
        } catch (_) {
          // ignore
        }
      }
      if (sess.ownsControlWs !== false && sess.controlWs && sess.controlWs.readyState < 2) {
        try {
          sess.controlWs.close(1000, 'user stop');
        } catch (_) {
          // ignore
        }
      }
      for (const sock of sess.viewers) {
        try {
          if (!sock.destroyed) sock.end(buildWsServerFrame(0x8, Buffer.alloc(0)));
        } catch (_) {
          // ignore
        }
      }
      sess.viewers.clear();
      this.sessions.delete(s);
    }
    const pendingTargets = slot && slot !== 'all'
      ? Array.from(this.pendingViewers.keys()).filter((k) => targetSet.has(k) || k === slot || k.startsWith(`${slot}_app_`))
      : Array.from(this.pendingViewers.keys());
    for (const pk of pendingTargets) {
      const pending = this.pendingViewers.get(pk);
      if (!pending) continue;
      for (const sock of pending) {
        try {
          if (!sock.destroyed) sock.end(buildWsServerFrame(0x8, Buffer.alloc(0)));
        } catch (_) {}
      }
      pending.clear();
      this.pendingViewers.delete(pk);
    }
    if (typeof this._onStateChange === 'function') {
      this._onStateChange(this.getStatus());
    }
  }

  getStatus() {
    const slotInfo = (s) => {
      const sess = this.sessions.get(s);
      return {
        running: Boolean(sess && sess.running),
        source: sess ? sess.source || '10381' : '10381',
        isAdbOnly: Boolean(sess && sess.isAdbOnly),
        brand: sess ? sess.brand || '' : '',
        brandLabel: sess ? sess.brandLabel || '' : '',
        adbSerial: sess ? sess.adbSerial || '' : '',
        quality: sess ? sess.quality : 2,
        targetFps: sess ? sess.targetFps : 60,
        screenOff: Boolean(sess && sess.screenOff),
        screenOffMode: sess ? sess.screenOffMode || '' : '',
        screenPrivacy: Boolean(sess && sess.screenPrivacy),
        audioOutput: sess ? sess.audioOutput || 'phone' : 'phone',
        deviceName: sess ? sess.deviceName : '',
        width: sess ? sess.width : 0,
        height: sess ? sess.height : 0,
        fps: sess ? sess.fps : 0,
        viewers: sess ? sess.viewers.size : 0,
        isSubWindow: Boolean(sess && sess.isSubWindow),
        parentSlot: sess ? sess.parentSlot || '' : '',
        appPackageName: sess ? sess.appPackageName || '' : '',
        appName: sess ? sess.appName || '' : '',
      };
    };
    const keys = Array.from(new Set(['phone', 'pad', ...this.sessions.keys()]));
    const slots = {};
    for (const k of keys) {
      slots[k] = slotInfo(k);
    }
    return {
      running: Object.values(slots).some((x) => x.running),
      available: true,
      engine: 'web',
      slots,
    };
  }
}

module.exports = {
  WebMirrorManager,
  MAX_WEB10381_MIRROR_FPS,
  MIRROR_QUALITY_PRESETS,
  normalizeMirrorOptions,
  extractAnnexBPayload,
  extractMirrorAdtsPayload,
  extractH264Nalus,
  buildAvcCodecString,
  buildWsServerFrame,
  parseWsClientFrames,
};
