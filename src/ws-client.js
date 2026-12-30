'use strict';

const EventEmitter = require('events');
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');
const { BufferQueue } = require('./buffer-queue');

/**
 * Parse an HTTP proxy URL (supports `http://host:port`, `host:port`, optional `user:pass@`).
 * @param {string} proxyUrl
 * @returns {{ host: string, port: number, authHeader: string } | null}
 */
function parseProxyUrl(proxyUrl) {
  const raw = String(proxyUrl || '').trim();
  if (!raw) return null;
  let normalized = raw;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(normalized)) {
    normalized = `http://${normalized}`;
  }
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch (_) {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (!parsed.hostname) return null;
  const port = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  let authHeader = '';
  if (parsed.username || parsed.password) {
    const user = decodeURIComponent(parsed.username || '');
    const pass = decodeURIComponent(parsed.password || '');
    authHeader = `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
  }
  return {
    host: parsed.hostname.replace(/^\[|\]$/g, ''),
    port,
    authHeader,
  };
}

/**
 * Minimal RFC 6455 WebSocket client supporting ws:// and wss:// (self-signed TLS allowed by default)
 * with Sec-WebSocket-Protocol subprotocol negotiation and optional HTTP CONNECT proxy tunneling.
 */
class SimpleWebSocket extends EventEmitter {
  /**
   * @param {string} urlStr
   * @param {string[]|string} [protocols]
   * @param {object} [options]
   */
  constructor(urlStr, protocols = [], options = {}) {
    super();
    this.urlStr = urlStr;
    this.protocols = Array.isArray(protocols)
      ? protocols.filter(Boolean)
      : protocols
        ? [String(protocols)]
        : [];
    this.options = options;
    this.readyState = 0; // 0: CONNECTING, 1: OPEN, 2: CLOSING, 3: CLOSED
    this.protocol = '';
    this.socket = null;
    this._handshakeDone = false;
    this._buffer = new BufferQueue();
    this._fragments = [];
    this._fragmentOpcode = 0;
    this._closeEmitted = false;
    this._failed = false;
    this._closed = false;
    this._handshakeTimer = null;
    this._connect();
  }

  _connect() {
    let parsed;
    try {
      parsed = new URL(this.urlStr);
    } catch (err) {
      process.nextTick(() => this._fail(err));
      return;
    }

    const isSecure = parsed.protocol === 'wss:';
    const host = parsed.hostname;
    const cleanHost = host.replace(/^\[|\]$/g, '');
    const port = Number(parsed.port) || (isSecure ? 443 : 80);
    const pathWithQuery = (parsed.pathname || '/') + (parsed.search || '');
    const wsKey = crypto.randomBytes(16).toString('base64');
    const timeoutMs = Number(this.options.timeout) || 8000;
    const rejectUnauthorized =
      this.options.rejectUnauthorized !== undefined ? this.options.rejectUnauthorized : false;
    const isIpHost = net.isIP(cleanHost) !== 0;

    let alpnProtocols = null;
    if (isSecure) {
      if (Array.isArray(this.options.alpnProtocols) && this.options.alpnProtocols.length > 0) {
        alpnProtocols = this.options.alpnProtocols;
      } else if (this.options.alpnProtocols !== false && !isIpHost) {
        alpnProtocols = ['http/1.1'];
      }
    }

    const handshakeTimer = setTimeout(() => {
      if (!this._handshakeDone) {
        const err = new Error(`WebSocket handshake timeout (${timeoutMs}ms)`);
        err.code = 'ETIMEDOUT';
        this._fail(err);
      }
    }, timeoutMs);
    this._handshakeTimer = handshakeTimer;

    const buildUpgradeRequest = () => {
      const lines = [
        `GET ${pathWithQuery} HTTP/1.1`,
        `Host: ${parsed.host}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
      ];
      if (this.protocols.length > 0) {
        lines.push(`Sec-WebSocket-Protocol: ${this.protocols.join(', ')}`);
      }
      if (this.options.headers) {
        for (const [k, v] of Object.entries(this.options.headers)) {
          lines.push(`${k}: ${v}`);
        }
      }
      lines.push('', '');
      return lines.join('\r\n');
    };

    const attachWsSocket = (socket, sendUpgradeImmediately) => {
      this.socket = socket;

      const onConnect = () => {
        if (this._failed || this.readyState !== 0 || socket.destroyed) return;
        socket.write(buildUpgradeRequest());
      };

      if (sendUpgradeImmediately) {
        onConnect();
      } else {
        socket.once(isSecure ? 'secureConnect' : 'connect', onConnect);
      }

      socket.on('data', (chunk) => {
        if (this._failed) return;
        this._buffer.push(chunk);
        if (!this._handshakeDone) {
          const headerEnd = this._buffer.indexOf('\r\n\r\n');
          if (headerEnd === -1) {
            if (this._buffer.length > 65536) {
              clearTimeout(handshakeTimer);
              this._handshakeTimer = null;
              this._fail(new Error('WebSocket handshake headers too large'));
            }
            return;
          }

          clearTimeout(handshakeTimer);
          this._handshakeTimer = null;
          const rawHeaders = this._buffer.consume(headerEnd).toString('utf8');
          this._buffer.skip(4);

          const lines = rawHeaders.split('\r\n');
          const statusLine = lines[0] || '';
          const statusMatch = statusLine.match(/^HTTP\/\S+\s+(\d+)/i);
          const statusCode = statusMatch ? Number(statusMatch[1]) : 0;

          if (statusCode !== 101) {
            this._fail(new Error(`WebSocket upgrade failed: ${statusLine || 'invalid response'}`));
            return;
          }

          const headers = {};
          for (let i = 1; i < lines.length; i++) {
            const idx = lines[i].indexOf(':');
            if (idx > 0) {
              const k = lines[i].slice(0, idx).trim().toLowerCase();
              const v = lines[i].slice(idx + 1).trim();
              headers[k] = v;
            }
          }

          this._handshakeDone = true;
          this.readyState = 1;
          this.protocol = headers['sec-websocket-protocol'] || '';
          this.emit('open', { protocol: this.protocol, headers });

          if (this._buffer.length > 0) {
            queueMicrotask(() => {
              if (!this._closed && !this._failed && this.readyState === 1 && this._buffer.length > 0) {
                this._drainFrames();
              }
            });
          }
        } else {
          this._drainFrames();
        }
      });

      socket.on('error', (err) => {
        clearTimeout(handshakeTimer);
        this._fail(err);
      });

      socket.on('close', () => {
        clearTimeout(handshakeTimer);
        this._emitClose(1006, '');
      });

      if (!sendUpgradeImmediately && this._buffer.length > 0 && !isSecure) {
        this._drainFrames();
      }
    };

    const proxyUrl = String(this.options.proxyUrl || '').trim();
    if (proxyUrl) {
      const proxy = parseProxyUrl(proxyUrl);
      if (!proxy) {
        clearTimeout(handshakeTimer);
        process.nextTick(() => this._fail(new Error(`Invalid proxy URL: ${proxyUrl}`)));
        return;
      }

      const connectHost = cleanHost.includes(':') ? `[${cleanHost}]` : cleanHost;
      const connectTarget = `${connectHost}:${port}`;
      const rawSocket = net.connect({ host: proxy.host, port: proxy.port });
      this.socket = rawSocket;

      let proxyBuf = Buffer.alloc(0);

      const detachProxyListeners = () => {
        rawSocket.removeListener('connect', onProxyConnect);
        rawSocket.removeListener('data', onProxyData);
        rawSocket.removeListener('error', onProxyError);
        rawSocket.removeListener('close', onProxyClose);
      };

      const onProxyConnect = () => {
        if (this._failed || this.readyState !== 0 || rawSocket.destroyed) return;
        const lines = [
          `CONNECT ${connectTarget} HTTP/1.1`,
          `Host: ${connectTarget}`,
          'Proxy-Connection: Keep-Alive',
        ];
        if (proxy.authHeader) {
          lines.push(`Proxy-Authorization: ${proxy.authHeader}`);
        }
        lines.push('', '');
        rawSocket.write(lines.join('\r\n'));
      };

      const onProxyData = (chunk) => {
        if (this._failed) return;
        proxyBuf = Buffer.concat([proxyBuf, chunk]);
        const headerEnd = proxyBuf.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;

        const rawHeaders = proxyBuf.subarray(0, headerEnd).toString('utf8');
        const remainder = proxyBuf.subarray(headerEnd + 4);
        const statusLine = rawHeaders.split('\r\n')[0] || '';
        const statusMatch = statusLine.match(/^HTTP\/\S+\s+(\d+)/i);
        const statusCode = statusMatch ? Number(statusMatch[1]) : 0;

        detachProxyListeners();

        if (statusCode !== 200) {
          clearTimeout(handshakeTimer);
          const err = new Error(`Proxy CONNECT failed: ${statusLine || 'invalid response'}`);
          err.code = 'EPROXYCONNECT';
          this._fail(err);
          return;
        }

        if (isSecure) {
          const tlsOpts = {
            socket: rawSocket,
            rejectUnauthorized,
          };
          if (!isIpHost) tlsOpts.servername = cleanHost;
          if (alpnProtocols) tlsOpts.ALPNProtocols = alpnProtocols;
          const tlsSocket = tls.connect(tlsOpts);
          attachWsSocket(tlsSocket, false);
        } else {
          if (remainder.length > 0) {
            this._buffer.push(remainder);
          }
          attachWsSocket(rawSocket, true);
        }
      };

      const onProxyError = (err) => {
        detachProxyListeners();
        clearTimeout(handshakeTimer);
        this._fail(err);
      };

      const onProxyClose = () => {
        detachProxyListeners();
        clearTimeout(handshakeTimer);
        this._emitClose(1006, '');
      };

      rawSocket.once('connect', onProxyConnect);
      rawSocket.on('data', onProxyData);
      rawSocket.on('error', onProxyError);
      rawSocket.on('close', onProxyClose);
      return;
    }

    const connectOpts = {
      host: cleanHost,
      port,
      rejectUnauthorized,
    };
    if (isSecure && !isIpHost) {
      connectOpts.servername = cleanHost;
    }
    if (isSecure && alpnProtocols) {
      connectOpts.ALPNProtocols = alpnProtocols;
    }

    const socket = isSecure ? tls.connect(connectOpts) : net.connect(connectOpts);
    attachWsSocket(socket, false);
  }

  _fail(err) {
    if (this._failed) return;
    this._failed = true;
    this._buffer.clear();
    this._fragments = [];
    this._fragmentOpcode = 0;
    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
    this.readyState = 3;
    if (this.listenerCount('error') > 0) {
      this.emit('error', err);
    }
    this._emitClose(1006, err ? err.message : '');
  }

  _emitClose(code, reason) {
    if (this._closeEmitted) return;
    this._closeEmitted = true;
    this._buffer.clear();
    this._fragments = [];
    this._fragmentOpcode = 0;
    this.readyState = 3;
    this.emit('close', { code, reason });
  }

  _drainFrames() {
    while (this._buffer.length >= 2) {
      const b0 = this._buffer.peekUInt8(0);
      const b1 = this._buffer.peekUInt8(1);
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this._buffer.length < 4) return;
        payloadLen = this._buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this._buffer.length < 10) return;
        const bigLen = this._buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(Number.MAX_SAFE_INTEGER)) {
          this._fail(new Error('WebSocket frame too large'));
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (this._buffer.length < offset + maskLen + payloadLen) return;

      this._buffer.skip(offset);
      const maskKey = masked ? this._buffer.consume(4) : null;
      const payload = this._buffer.consume(payloadLen);

      if (maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i % 4];
        }
      }

      if (opcode === 0x8) {
        let code = 1005;
        let reason = '';
        if (payload.length >= 2) {
          code = payload.readUInt16BE(0);
          reason = payload.subarray(2).toString('utf8');
        }
        if (this.readyState === 1) {
          this._sendFrame(0x8, payload.subarray(0, 2));
        }
        this.readyState = 3;
        if (this.socket && !this.socket.destroyed) {
          this.socket.end();
        }
        this._emitClose(code, reason);
        return;
      }

      if (opcode === 0x9) {
        this._sendFrame(0xa, payload);
        continue;
      }

      if (opcode === 0xa) {
        this.emit('pong', payload);
        continue;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          this.emit('message', opcode === 0x1 ? payload.toString('utf8') : payload);
        } else {
          this._fragmentOpcode = opcode;
          this._fragments = [payload];
        }
      } else if (opcode === 0x0 && this._fragments.length > 0) {
        this._fragments.push(payload);
        if (fin) {
          const full = Buffer.concat(this._fragments);
          const origOp = this._fragmentOpcode;
          this._fragments = [];
          this._fragmentOpcode = 0;
          this.emit('message', origOp === 0x1 ? full.toString('utf8') : full);
        }
      }
    }
  }

  _sendFrame(opcode, payloadBuf) {
    if (!this.socket || this.socket.destroyed || this.readyState >= 3) return false;
    const len = payloadBuf.length;
    let headerLen = 2;
    if (len >= 126 && len <= 65535) headerLen = 4;
    else if (len > 65535) headerLen = 10;

    const mask = crypto.randomBytes(4);
    const frame = Buffer.allocUnsafe(headerLen + 4 + len);
    frame[0] = 0x80 | (opcode & 0x0f);

    if (headerLen === 2) {
      frame[1] = 0x80 | len;
    } else if (headerLen === 4) {
      frame[1] = 0x80 | 126;
      frame.writeUInt16BE(len, 2);
    } else {
      frame[1] = 0x80 | 127;
      frame.writeBigUInt64BE(BigInt(len), 2);
    }

    mask.copy(frame, headerLen);
    for (let i = 0; i < len; i++) {
      frame[headerLen + 4 + i] = payloadBuf[i] ^ mask[i % 4];
    }

    this.socket.write(frame);
    return true;
  }

  /**
   * Send UTF-8 text or Buffer payload.
   * @param {string|Buffer} data
   */
  send(data) {
    if (this.readyState !== 1) {
      throw new Error('WebSocket is not open');
    }
    if (Buffer.isBuffer(data)) {
      return this._sendFrame(0x2, data);
    }
    return this._sendFrame(0x1, Buffer.from(String(data), 'utf8'));
  }

  /**
   * Gracefully close WebSocket connection.
   * @param {number} [code]
   * @param {string} [reason]
   */
  close(code = 1000, reason = '') {
    if (this.readyState >= 2) return;
    this._closed = true;
    if (this._handshakeTimer) {
      clearTimeout(this._handshakeTimer);
      this._handshakeTimer = null;
    }
    if (!this._handshakeDone) {
      this.readyState = 3;
      if (this.socket && !this.socket.destroyed) {
        try {
          this.socket.destroy();
        } catch (_) {}
      }
      this._emitClose(code, reason);
      return;
    }
    this.readyState = 2;
    const reasonBuf = Buffer.from(reason || '', 'utf8');
    const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    try {
      this._sendFrame(0x8, payload);
    } catch (_) {
      // ignore write error during close
    }
    setTimeout(() => {
      if (this.socket && !this.socket.destroyed) {
        this.socket.destroy();
      }
      this._emitClose(code, reason);
    }, 150).unref();
  }
}

module.exports = { SimpleWebSocket, parseProxyUrl };
