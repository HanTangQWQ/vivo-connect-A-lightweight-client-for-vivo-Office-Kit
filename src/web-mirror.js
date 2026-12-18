'use strict';

const crypto = require('crypto');
const { SimpleWebSocket } = require('./ws-client');
const { extractH264Nalus, buildAvcCodecString, AdbMirrorSession } = require('./adb-mirror');
const { ScrcpyMirrorSession, resolveScrcpyServerPath } = require('./scrcpy-mirror');

const MIRROR_QUALITY_PRESETS = {
  0: { quality: 0, label: '流畅 (480P)', imageQuality: 0, maxSize: 1080, adbMaxSize: 960, adbBitRate: 4000000 },
  1: { quality: 1, label: '标清 (720P)', imageQuality: 1, maxSize: 1600, adbMaxSize: 1440, adbBitRate: 8000000 },
  2: { quality: 2, label: '高清 (1080P)', imageQuality: 2, maxSize: 2336, adbMaxSize: 1920, adbBitRate: 12000000 },
  3: { quality: 3, label: '原画 (2K)', imageQuality: 2, maxSize: 3200, adbMaxSize: 2560, adbBitRate: 16000000 },
};

const VALID_MIRROR_FPS = new Set([30, 60, 90, 120]);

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
function parseWsClientFrames(state, chunk, onFrame) {
  if (chunk && chunk.length > 0) {
    state.buf = state.buf && state.buf.length > 0 ? Buffer.concat([state.buf, chunk]) : Buffer.from(chunk);
  }
  if (!state.frags) state.frags = [];
  if (state.fragOpcode === undefined) state.fragOpcode = 0;

  while (state.buf && state.buf.length >= 2) {
    const b0 = state.buf[0];
    const b1 = state.buf[1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let offset = 2;

    if (payloadLen === 126) {
      if (state.buf.length < 4) return;
      payloadLen = state.buf.readUInt16BE(2);
      offset = 4;
    } else if (payloadLen === 127) {
      if (state.buf.length < 10) return;
      const bigLen = state.buf.readBigUInt64BE(2);
      payloadLen = Number(bigLen);
      offset = 10;
    }

    const maskLen = masked ? 4 : 0;
    if (state.buf.length < offset + maskLen + payloadLen) return;

    let maskKey = null;
    if (masked) {
      maskKey = state.buf.subarray(offset, offset + 4);
      offset += 4;
    }

    const payload = Buffer.from(state.buf.subarray(offset, offset + payloadLen));
    state.buf = state.buf.subarray(offset + payloadLen);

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
      }
    } else if (opcode === 0x0 && state.frags.length > 0) {
      state.frags.push(payload);
      if (fin) {
        const full = Buffer.concat(state.frags);
        const origOp = state.fragOpcode;
        state.frags = [];
        state.fragOpcode = 0;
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
    this._onStateChange = null;
  }

  _resolveSlot(connector, explicitSlot = '') {
    const clean = String(explicitSlot || '').trim();
    if (clean) return clean;
    const snap = connector ? connector.getSnapshot() : {};
    const d = snap.deviceInfo || {};
    const isPad =
      (d.deviceType || snap.deviceType || '').toLowerCase() === 'pad' ||
      /^(DPD|IPA)/i.test(String(d.product || ''));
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
      connector.sendWsMessage('req_authrity');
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
      if (!session._loggedFirstKeyFrame && typeof session._onLog === 'function') {
        session._loggedFirstKeyFrame = true;
        session._onLog(
          'info',
          `收到首个关键帧 (${session.slot}): len=${packet.length}, nalTypes=[${nalus.map((n) => n.type).join(',')}], codec=${session.codec}, viewers=${session.viewers.size}`
        );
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
    const session = {
      slot: effectiveSlot,
      running: true,
      source: 'adb',
      quality,
      targetFps: fps,
      screenOff: Boolean(screenOff),
      screenOffMode: '',
      audioOutput: normAudioOutput,
      connector: connector || null,
      adbManager,
      adbSerial: matchedAdb.serial,
      deviceName: d.mobileDeviceName || matchedAdb.model || (effectiveSlot === 'pad' ? 'vivo 平板' : 'vivo 手机'),
      width: Number(d.widthPixels) || (effectiveSlot === 'pad' ? 1600 : 1260),
      height: Number(d.heightPixels) || (effectiveSlot === 'pad' ? 2560 : 2800),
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
      onMeta: (meta) => {
        if (!session.running) return;
        if (meta.width) session.width = Number(meta.width);
        if (meta.height) session.height = Number(meta.height);
        if (meta.deviceName) session.deviceName = String(meta.deviceName);
        this._broadcastJson(session, {
          type: 'device_info',
          slot: effectiveSlot,
          source: 'adb',
          quality: session.quality,
          fps: session.targetFps,
          screenOff: Boolean(session.screenOff),
          screenOffMode: session.screenOffMode || '',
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
      onLog,
      onExit: (reason) => {
        if (!session.running) return;
        session.running = false;
        this.sessions.delete(effectiveSlot);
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
    session.adbSession = startedSession;
    session.screenOff = Boolean(startedSession.screenOff);
    session.screenOffMode = startedSession._screenOffMode || '';
    onStateChange(this.getStatus());
    return this.getStatus();
  }

  async start(
    connector,
    {
      slot = '',
      quality = 2,
      fps = 60,
      preferAdb = false,
      screenOff = false,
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

    if ((preferAdb || !connector || connector.status !== 'connected') && adbManager) {
      const devices = await adbManager.listDevices().catch(() => []);
      const snap = connector && connector.status === 'connected' ? connector.getSnapshot() : {};
      const matched = adbManager.findMatchingDevice(devices, {
        slot: effectiveSlot,
        ip: snap.ip || '',
        model: snap.deviceInfo && snap.deviceInfo.mobileDeviceName,
        product: snap.deviceInfo && snap.deviceInfo.product,
        serial: adbSerial,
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
      if (preferAdb || !connector || connector.status !== 'connected') {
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
      /^(DPD|IPA)/i.test(String(d.product || ''));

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

    onLog('info', `正在建立 WebCodecs 投屏通道 (${effectiveSlot}): ${snap.ip}:${mirrorPort}/mirror/screen [${preset.label}, ${normFps}FPS]`);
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
      targetFps: normFps,
      screenOff: Boolean(screenOff),
      screenOffMode: screenOff ? '10381' : '',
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
            this._broadcastJson(session, {
              type: 'device_info',
              slot: effectiveSlot,
              source: '10381',
              quality: session.quality,
              fps: session.targetFps,
              screenOff: Boolean(session.screenOff),
              screenOffMode: session.screenOffMode || '',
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
        } else if (msg && session._loggedTextCount < 5) {
          session._loggedTextCount += 1;
          onLog('info', `投屏通道文本消息 (${effectiveSlot}): ${msg.slice(0, 200)}`);
        }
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
      this.sessions.delete(effectiveSlot);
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
        if (typeof cMsg === 'string' && session.viewers.size > 0) {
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
      no_audio: true,
      pc_version: '703',
      refresh_rate: normFps,
      screenOffMirroringEnabled: Boolean(screenOff),
      screenPrivacy: false,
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
    const { quality: nextQuality, fps: nextFps, preset } = normalizeMirrorOptions({
      quality: quality !== undefined ? quality : session.quality,
      fps: fps !== undefined ? fps : session.targetFps,
    });
    const nextAudioOutput = audioOutput !== undefined
      ? (audioOutput === 'pc' ? 'pc' : 'phone')
      : (session.audioOutput || 'phone');

    if (session.source === 'adb' && session.adbSession) {
      session.quality = nextQuality;
      session.targetFps = nextFps;
      session.audioOutput = nextAudioOutput;
      await session.adbSession.reconfigure({
        adbMaxSize: preset.adbMaxSize,
        adbBitRate: preset.adbBitRate,
        fps: nextFps,
        audioOutput: nextAudioOutput,
      });
      this._broadcastJson(session, {
        type: 'meta',
        slot: effectiveSlot,
        source: 'adb',
        quality: session.quality,
        fps: session.targetFps,
        audioOutput: session.audioOutput,
        deviceName: session.deviceName,
        width: session.width,
        height: session.height,
        codec: session.codec,
      });
      if (typeof this._onStateChange === 'function') this._onStateChange(this.getStatus());
      return this.getStatus();
    }

    if (
      nextFps === session.targetFps &&
      nextQuality !== 3 &&
      session.quality !== 3 &&
      session.controlWs &&
      session.controlWs.readyState === 1
    ) {
      session.quality = nextQuality;
      session.controlWs.send(
        `RESOLUTION_SETTINGS:${JSON.stringify({ pixels: preset.imageQuality, sessionId: session.sessionId || 0 })}`
      );
      if (typeof session._onLog === 'function') {
        session._onLog('info', `已切换投屏画质 (${effectiveSlot}): ${preset.label}`);
      }
      this._broadcastJson(session, {
        type: 'meta',
        slot: effectiveSlot,
        source: session.source,
        quality: session.quality,
        fps: session.targetFps,
        deviceName: session.deviceName,
        width: session.width,
        height: session.height,
        codec: session.codec,
      });
      if (typeof this._onStateChange === 'function') this._onStateChange(this.getStatus());
      return this.getStatus();
    }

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
    const savedScreenOff = Boolean(session.screenOff);
    const savedOnLog = session._onLog || (() => {});
    const savedOnStateChange = this._onStateChange || (() => {});

    session.running = false;
    this.sessions.delete(effectiveSlot);
    if (session.videoWs && session.videoWs.readyState < 2) {
      try {
        session.videoWs.close(1000, 'reconfigure');
      } catch (_) {}
    }
    if (session.controlWs && session.controlWs.readyState < 2) {
      try {
        session.controlWs.close(1000, 'reconfigure');
      } catch (_) {}
    }

    savedOnLog('info', `正在重配置投屏参数 (${effectiveSlot}): ${preset.label}, ${nextFps}FPS`);
    return this.start(savedConnector, {
      slot: effectiveSlot,
      quality: nextQuality,
      fps: nextFps,
      screenOff: savedScreenOff,
      adbManager: savedAdbMgr,
      adbSerial: savedAdbSerial,
      onLog: savedOnLog,
      onStateChange: savedOnStateChange,
    });
  }

  async setScreenOff(slot, enabled) {
    const effectiveSlot = String(slot || '').trim() || 'phone';
    const session = this.sessions.get(effectiveSlot);
    if (!session || !session.running) {
      throw new Error('当前设备未开启投屏');
    }
    const next = Boolean(enabled);
    if (session.source === 'adb' && session.adbSession) {
      const res = await session.adbSession.setScreenOff(next);
      session.screenOff = Boolean(res.screenOff);
      session.screenOffMode = res.mode || '';
      this._broadcastJson(session, {
        type: 'meta',
        slot: effectiveSlot,
        source: 'adb',
        quality: session.quality,
        fps: session.targetFps,
        screenOff: session.screenOff,
        screenOffMode: session.screenOffMode,
        deviceName: session.deviceName,
        width: session.width,
        height: session.height,
        codec: session.codec,
      });
      if (typeof this._onStateChange === 'function') this._onStateChange(this.getStatus());
      return this.getStatus();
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
      adbManager: savedAdbMgr,
      adbSerial: savedAdbSerial,
      onLog: savedOnLog,
      onStateChange: savedOnStateChange,
    });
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
              quality: session.quality,
              fps: session.targetFps,
              screenOff: Boolean(session.screenOff),
              screenOffMode: session.screenOffMode || '',
              audioOutput: session.audioOutput || 'phone',
              deviceName: session.deviceName,
              width: session.width,
              height: session.height,
              codec: session.codec,
            }),
            'utf8'
          )
        )
      );
      if (session.lastKeyFrame) {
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
            if (cmd && cmd.type === 'refresh_orientation') {
              const s = this.sessions.get(effectiveSlot);
              if (s && s.source === 'adb' && s.adbSession) {
                s.adbSession.refreshOrientation(true).catch(() => {});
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

  sendControl(slot, cmd) {
    if (!cmd || typeof cmd !== 'object') return false;
    const effectiveSlot = String(slot || '').trim() || 'phone';
    const session = this.sessions.get(effectiveSlot);
    if (!session || !session.running) return false;
    if (session.source === 'adb' && session.adbSession) {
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

    return false;
  }

  stop(slot = null) {
    const targets = slot && slot !== 'all' ? [slot] : Array.from(this.sessions.keys());
    for (const s of targets) {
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
      if (sess.controlWs && sess.controlWs.readyState < 2) {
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
        quality: sess ? sess.quality : 2,
        targetFps: sess ? sess.targetFps : 60,
        screenOff: Boolean(sess && sess.screenOff),
        screenOffMode: sess ? sess.screenOffMode || '' : '',
        audioOutput: sess ? sess.audioOutput || 'phone' : 'phone',
        deviceName: sess ? sess.deviceName : '',
        width: sess ? sess.width : 0,
        height: sess ? sess.height : 0,
        fps: sess ? sess.fps : 0,
        viewers: sess ? sess.viewers.size : 0,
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
  MIRROR_QUALITY_PRESETS,
  normalizeMirrorOptions,
  extractAnnexBPayload,
  extractH264Nalus,
  buildAvcCodecString,
  buildWsServerFrame,
  parseWsClientFrames,
};
