'use strict';

const crypto = require('crypto');
const QRCode = require('qrcode');
const { buildWsServerFrame, parseWsClientFrames } = require('./web-mirror');

class WebExtScreenManager {
  constructor({ onLog = () => {}, onStateChange = () => {} } = {}) {
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this.onStateChange = typeof onStateChange === 'function' ? onStateChange : () => {};
    this.sessions = new Map(); // slot -> session
    this.pendingViewers = new Map(); // slot -> Set<socket>
  }

  _emitState() {
    this.onStateChange(this.getStatus());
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

  async start(
    slot,
    {
      connector = null,
      adbManager = null,
      adbSerial = '',
      serverPort = 18380,
      localIps = [],
      sourceId = '',
      sourceName = '桌面扩展屏',
      width = 1920,
      height = 1080,
      fps = 60,
      bitrate = 8000000,
      allowTouch = false,
      autoOpenBrowserOnDevice = true,
    } = {}
  ) {
    const cleanSlot = String(slot || '').trim() || 'pad';
    this.stop(cleanSlot);

    const portNum = Number(serverPort) || 18380;
    const dInfo = (connector && connector.deviceInfo) || {};
    const deviceName = dInfo.mobileDeviceName || cleanSlot;
    const lanIp = (Array.isArray(localIps) && localIps[0]) || '127.0.0.1';
    const lanUrl = `http://${lanIp}:${portNum}/ext-client.html?slot=${encodeURIComponent(cleanSlot)}`;
    const adbUrl = `http://127.0.0.1:${portNum}/ext-client.html?slot=${encodeURIComponent(cleanSlot)}`;

    let qrDataUrl = '';
    try {
      qrDataUrl = await QRCode.toDataURL(lanUrl, { width: 200, margin: 1 });
    } catch (_) {}

    let adbReversed = false;
    let openedOnDevice = false;
    const effectiveSerial = String(adbSerial || (connector && connector.serial) || '').trim();
    if (adbManager && effectiveSerial) {
      try {
        await adbManager.runAdb(['-s', effectiveSerial, 'reverse', `tcp:${portNum}`, `tcp:${portNum}`], 5000);
        adbReversed = true;
        if (autoOpenBrowserOnDevice) {
          const safeAdbUrl = `'${String(adbUrl).replace(/'/g, "'\\''")}'`;
          await adbManager.runAdb(
            [
              '-s',
              effectiveSerial,
              'shell',
              `am start -a android.intent.action.VIEW -d ${safeAdbUrl}`,
            ],
            6000
          );
          openedOnDevice = true;
        }
      } catch (err) {
        this.onLog('warn', `ADB 自动打开扩展屏接收页提示 (${cleanSlot}): ${err.message}`);
      }
    }

    const session = {
      slot: cleanSlot,
      running: true,
      mode: 'webcodecs',
      deviceName,
      sourceId: String(sourceId || ''),
      sourceName: String(sourceName || '桌面扩展屏'),
      width: Number(width) || 1920,
      height: Number(height) || 1080,
      fps: Number(fps) || 60,
      bitrate: Number(bitrate) || 8000000,
      allowTouch: Boolean(allowTouch),
      adbManager: adbManager || null,
      adbSerial: effectiveSerial,
      adbReversed,
      serverPort: portNum,
      url: adbReversed ? adbUrl : lanUrl,
      lanUrl,
      adbUrl,
      qrDataUrl,
      openedOnDevice,
      codecConfig: null,
      lastKeyFrame: null,
      ingestSocket: null,
      viewers: new Set(),
      startedAt: Date.now(),
    };

    const pending = this.pendingViewers.get(cleanSlot);
    if (pending && pending.size) {
      for (const s of pending) {
        if (!s.destroyed) session.viewers.add(s);
      }
      this.pendingViewers.delete(cleanSlot);
    }

    this.sessions.set(cleanSlot, session);
    this.onLog('info', `已启动通用 WebCodecs 扩展屏 (${cleanSlot}): ${session.sourceName} -> ${session.url}`);
    this._emitState();
    return this.getStatus();
  }

  _upgradeWs(req, socket) {
    const wsKey = req.headers['sec-websocket-key'];
    if (!wsKey) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return false;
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
    return true;
  }

  attachIngest(slot, req, socket, head) {
    const cleanSlot = String(slot || '').trim() || 'pad';
    if (!this._upgradeWs(req, socket)) return;

    const session = this.sessions.get(cleanSlot);
    if (!session || !session.running) {
      socket.end(buildWsServerFrame(0x8, Buffer.alloc(0)));
      return;
    }
    if (session.ingestSocket && !session.ingestSocket.destroyed) {
      try { session.ingestSocket.destroy(); } catch (_) {}
    }
    session.ingestSocket = socket;

    const parseState = { buf: head && head.length ? Buffer.from(head) : Buffer.alloc(0) };
    socket.on('data', (chunk) => {
      if (!session.running) return;
      parseWsClientFrames(parseState, chunk, (opcode, payload) => {
        if (opcode === 0x8) {
          try { socket.end(buildWsServerFrame(0x8, payload.subarray(0, 2))); } catch (_) {}
          return;
        }
        if (opcode === 0x9) {
          try { socket.write(buildWsServerFrame(0xa, payload)); } catch (_) {}
          return;
        }
        if (opcode === 0x1) {
          try {
            const msg = JSON.parse(payload.toString('utf8'));
            if (msg && msg.type === 'config') {
              if (msg.width) session.width = Number(msg.width);
              if (msg.height) session.height = Number(msg.height);
              session.codecConfig = msg;
              this._broadcastJson(session, msg);
            } else if (msg && msg.type === 'meta') {
              if (msg.width) session.width = Number(msg.width);
              if (msg.height) session.height = Number(msg.height);
              this._broadcastJson(session, msg);
            }
          } catch (_) {}
          return;
        }
        if (opcode === 0x2 && Buffer.isBuffer(payload) && payload.length > 1) {
          const pktType = payload[0];
          if (pktType === 1) {
            session.lastKeyFrame = Buffer.from(payload);
          }
          this._broadcastBinary(session, payload);
        }
      });
    });

    const cleanup = () => {
      if (session.ingestSocket === socket) {
        session.ingestSocket = null;
      }
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);
  }

  attachViewer(slot, req, socket, head) {
    const cleanSlot = String(slot || '').trim() || 'pad';
    if (!this._upgradeWs(req, socket)) return;

    const session = this.sessions.get(cleanSlot);
    if (session && session.running) {
      session.viewers.add(socket);
      socket.write(
        buildWsServerFrame(
          0x1,
          Buffer.from(
            JSON.stringify({
              type: 'meta',
              slot: cleanSlot,
              sourceName: session.sourceName,
              width: session.width,
              height: session.height,
              fps: session.fps,
              allowTouch: session.allowTouch,
            }),
            'utf8'
          )
        )
      );
      if (session.codecConfig) {
        socket.write(buildWsServerFrame(0x1, Buffer.from(JSON.stringify(session.codecConfig), 'utf8')));
      }
      if (session.lastKeyFrame) {
        socket.write(buildWsServerFrame(0x2, session.lastKeyFrame));
      }
      this._emitState();
    } else {
      if (!this.pendingViewers.has(cleanSlot)) {
        this.pendingViewers.set(cleanSlot, new Set());
      }
      this.pendingViewers.get(cleanSlot).add(socket);
    }

    const parseState = { buf: head && head.length ? Buffer.from(head) : Buffer.alloc(0) };
    socket.on('data', (chunk) => {
      parseWsClientFrames(parseState, chunk, (opcode, payload) => {
        if (opcode === 0x8) {
          try { socket.end(buildWsServerFrame(0x8, payload.subarray(0, 2))); } catch (_) {}
          return;
        }
        if (opcode === 0x9) {
          try { socket.write(buildWsServerFrame(0xa, payload)); } catch (_) {}
          return;
        }
        if (opcode === 0x1) {
          const s = this.sessions.get(cleanSlot);
          if (s && s.allowTouch && s.ingestSocket && !s.ingestSocket.destroyed && s.ingestSocket.writable) {
            try {
              s.ingestSocket.write(buildWsServerFrame(0x1, payload));
            } catch (_) {}
          }
        }
      });
    });

    const removeViewer = () => {
      const s = this.sessions.get(cleanSlot);
      if (s && s.viewers.delete(socket)) {
        this._emitState();
      }
      const p = this.pendingViewers.get(cleanSlot);
      if (p) p.delete(socket);
    };
    socket.on('close', removeViewer);
    socket.on('error', removeViewer);
  }

  stop(slot = 'all') {
    const targets = slot && slot !== 'all' ? [String(slot)] : Array.from(this.sessions.keys());
    let changed = false;
    for (const key of targets) {
      const sess = this.sessions.get(key);
      if (!sess) continue;
      changed = true;
      sess.running = false;
      this.sessions.delete(key);
      if (sess.ingestSocket && !sess.ingestSocket.destroyed) {
        try { sess.ingestSocket.end(buildWsServerFrame(0x8, Buffer.alloc(0))); } catch (_) {}
      }
      for (const sock of sess.viewers) {
        try {
          if (!sock.destroyed) sock.end(buildWsServerFrame(0x8, Buffer.alloc(0)));
        } catch (_) {}
      }
      sess.viewers.clear();
      if (sess.adbReversed && sess.adbManager && sess.adbSerial) {
        sess.adbManager
          .runAdb(['-s', sess.adbSerial, 'reverse', '--remove', `tcp:${sess.serverPort}`], 2500)
          .catch(() => {});
      }
      this.onLog('info', `已关闭 WebCodecs 扩展屏 (${key})`);
    }
    if (changed) this._emitState();
    return this.getStatus();
  }

  getStatus() {
    const slots = {};
    for (const [k, s] of this.sessions.entries()) {
      slots[k] = {
        running: Boolean(s.running),
        mode: 'webcodecs',
        deviceName: s.deviceName,
        sourceId: s.sourceId,
        sourceName: s.sourceName,
        width: s.width,
        height: s.height,
        fps: s.fps,
        viewers: s.viewers.size,
        url: s.url,
        lanUrl: s.lanUrl,
        adbUrl: s.adbUrl,
        qrDataUrl: s.qrDataUrl,
        adbReversed: s.adbReversed,
        openedOnDevice: s.openedOnDevice,
      };
    }
    return {
      running: Object.values(slots).some((x) => x.running),
      available: true,
      slots,
    };
  }
}

module.exports = { WebExtScreenManager };
