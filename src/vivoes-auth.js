'use strict';

const crypto = require('crypto');
const http = require('http');
const net = require('net');

const DEFAULT_PIPE_NAME = process.platform === 'win32'
  ? '\\\\.\\pipe\\vivo_auth_server'
  : '/tmp/vivo_auth_server';
const DEFAULT_AUTH_PORT = 9200;
const API_VERSION = '1.1.0';

function isLocalAddress(remoteAddress) {
  const addr = String(remoteAddress || '').trim();
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function extractAuthToken(req) {
  const rawHeader = req.headers.authorization || req.headers.Authorization;
  if (rawHeader) {
    const first = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    const trimmed = String(first || '').trim();
    if (/^Bearer\s+/i.test(trimmed)) {
      return trimmed.replace(/^Bearer\s+/i, '').trim();
    }
    return trimmed;
  }
  const queryStr = String(req.url || '').split('?')[1] || '';
  if (!queryStr) return null;
  const authParam = new URLSearchParams(queryStr).get('auth');
  return authParam ? String(authParam).trim() : null;
}

/**
 * Emulates pcsuite VClawHttpServer + named pipe (\\.\pipe\vivo_auth_server)
 * required by vivoesService_x64.exe v7.2.1+ VivoesAuthMiddleware.
 */
class VivoEsAuthServer {
  constructor({
    pipeName = DEFAULT_PIPE_NAME,
    port = DEFAULT_AUTH_PORT,
    appVersion = '7.2.1',
    masterKey = '',
    onLog = () => {},
  } = {}) {
    this.pipeName = pipeName || DEFAULT_PIPE_NAME;
    this.preferredPort = Number.isInteger(Number(port)) ? Number(port) : DEFAULT_AUTH_PORT;
    this.port = this.preferredPort;
    this.appVersion = String(appVersion || '7.2.1');
    this.masterKey = masterKey ? String(masterKey) : crypto.randomBytes(32).toString('hex');
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this.tokenMap = new Map();
    this._seenNonces = new Map();
    this._pipeSockets = new Set();
    this.httpServer = null;
    this.pipeServer = null;
    this.pipeReady = false;
    this._running = false;
  }

  getMasterKey() {
    return this.masterKey;
  }

  getMasterKeyHash() {
    return crypto.createHash('sha256').update(this.masterKey).digest('hex').slice(-10);
  }

  /**
   * Generate `<timestampMs>.<nonce16BytesHex>.<hmacSha256Hex>` credential for 127.0.0.1:9197.
   * @param {number} [nowMs]
   * @returns {string}
   */
  generateCredential(nowMs = Date.now()) {
    const ts = String(Math.trunc(Number(nowMs)));
    const nonce = crypto.randomBytes(16).toString('hex');
    const payload = `${ts}.${nonce}`;
    const hmac = crypto.createHmac('sha256', this.masterKey).update(payload).digest('hex');
    return `${payload}.${hmac}`;
  }

  /**
   * Verify a Bearer token or header value formatted as `<ts>.<nonce>.<hmacHex>`.
   * @param {string} headerOrToken
   * @param {{ nowMs?: number, maxSkewMs?: number }} [opts]
   * @returns {{ ok: boolean, error?: string }}
   */
  verifyCredential(headerOrToken, { nowMs = Date.now(), maxSkewMs = 60000 } = {}) {
    if (!this.masterKey) {
      return { ok: false, error: 'masterkey-unavailable' };
    }
    const raw = String(headerOrToken || '').trim();
    if (!raw) {
      return { ok: false, error: 'no-credential' };
    }
    let token = raw;
    if (/^Bearer\b/i.test(raw)) {
      const m = raw.match(/^Bearer\s+(.+)$/i);
      if (!m || !m[1].trim()) {
        return { ok: false, error: 'no-credential' };
      }
      token = m[1].trim();
    } else if (raw.includes(' ')) {
      return { ok: false, error: 'no-credential' };
    }

    const parts = token.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      return { ok: false, error: 'bad-format' };
    }
    const [tsStr, nonce, hmacHex] = parts;
    if (!/^\d+$/.test(tsStr)) {
      return { ok: false, error: 'bad-format' };
    }
    const ts = Number(tsStr);
    if (!Number.isSafeInteger(ts)) {
      return { ok: false, error: 'bad-format' };
    }
    if (Math.abs(nowMs - ts) > maxSkewMs) {
      return { ok: false, error: 'timestamp-expired' };
    }
    if (!/^[0-9a-f]{64}$/i.test(hmacHex)) {
      return { ok: false, error: 'bad-format' };
    }

    const expectedHex = crypto.createHmac('sha256', this.masterKey).update(`${tsStr}.${nonce}`).digest('hex');
    const actualBuf = Buffer.from(hmacHex.toLowerCase(), 'utf8');
    const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'utf8');
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return { ok: false, error: 'invalid-hmac' };
    }
    const nonceKey = `${tsStr}:${nonce}`;
    if (this._seenNonces.has(nonceKey)) {
      return { ok: false, error: 'nonce-replayed' };
    }
    if (this._seenNonces.size > 2048) {
      for (const [k, exp] of this._seenNonces.entries()) {
        if (exp <= nowMs) this._seenNonces.delete(k);
      }
      if (this._seenNonces.size > 4096) this._seenNonces.clear();
    }
    this._seenNonces.set(nonceKey, nowMs + maxSkewMs + 5000);
    return { ok: true };
  }

  _probePort(port) {
    return new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.unref();
      srv.once('error', (err) => reject(err));
      srv.once('listening', () => {
        const addr = srv.address();
        const resolvedPort = addr && typeof addr === 'object' ? addr.port : port;
        srv.close(() => resolve(resolvedPort));
      });
      srv.listen(port, '127.0.0.1');
    });
  }

  async _findAvailablePort(startPort, retries = 6) {
    if (startPort === 0) return 0;
    for (let i = 0; i <= retries; i += 1) {
      const candidate = startPort + i * 100;
      try {
        return await this._probePort(candidate);
      } catch (err) {
        if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES') && i < retries) {
          continue;
        }
        if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
          break;
        }
        throw err;
      }
    }
    return 0;
  }

  _checkMasterKeyRequest(req) {
    const code = extractAuthToken(req);
    if (!code) return false;
    const candidate = code.includes(':') ? code.split(':')[0] : code;
    const a = Buffer.from(candidate, 'utf8');
    const b = Buffer.from(this.masterKey, 'utf8');
    if (a.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  _handleHttpRequest(req, res) {
    const remoteAddress = req.socket && req.socket.remoteAddress;
    if (!isLocalAddress(remoteAddress)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    const pathname = (String(req.url || '/').split('?')[0]) || '/';
    if (pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('hello, this is VClawHttpServer!');
      return;
    }

    if (pathname === '/health') {
      const payload = JSON.stringify({
        status: 'ok',
        version: API_VERSION,
        appVersion: this.appVersion,
        port: this.port,
        masterKeyHash: this.getMasterKeyHash(),
        pipeVerifyDisabled: false,
      });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(payload);
      return;
    }

    if (pathname === '/token/create') {
      if (!this._checkMasterKeyRequest(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ code: 401, data: 'Unauthorized' }));
        return;
      }
      const now = Date.now();
      for (const [k, exp] of this.tokenMap.entries()) {
        if (now > exp) this.tokenMap.delete(k);
      }
      const token = crypto.randomBytes(32).toString('hex');
      const expireAt = now + 1800000;
      this.tokenMap.set(token, expireAt);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ code: 0, data: { token, expireAt } }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ code: 404, data: '404 Not Found' }));
  }

  async _startHttpServer() {
    const chosenPort = await this._findAvailablePort(this.preferredPort, 6);
    const srv = http.createServer((req, res) => {
      try {
        this._handleHttpRequest(req, res);
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ code: 500, data: err.message }));
        }
      }
    });

    await new Promise((resolve, reject) => {
      const onErr = (err) => reject(err);
      srv.once('error', onErr);
      srv.listen(chosenPort, '127.0.0.1', () => {
        srv.removeListener('error', onErr);
        const addr = srv.address();
        this.port = addr && typeof addr === 'object' ? addr.port : chosenPort;
        resolve();
      });
    });

    srv.on('error', (err) => {
      this.onLog('warn', `Auth HTTP 服务异常: ${err.message}`);
    });
    this.httpServer = srv;
  }

  async _startPipeServer() {
    const pipeSrv = net.createServer((socket) => {
      this._pipeSockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => {
        this._pipeSockets.delete(socket);
      });
      socket.on('data', (chunk) => {
        try {
          if (!socket.destroyed && socket.writable) {
            socket.write(`data:${chunk.toString('utf8')}:===ack===`);
          }
        } catch (_) {
          // ignore write error after client disconnect
        }
      });

      try {
        if (!socket.destroyed && socket.writable) {
          socket.write(`${API_VERSION}:trusted:${this.masterKey}:${this.port}:===ack===`);
        }
      } catch (_) {
        // ignore handshake write error
      }
    });

    const listened = await new Promise((resolve, reject) => {
      const onErr = (err) => {
        if (err && err.code === 'EADDRINUSE') {
          this.pipeReady = false;
          this.onLog('warn', `认证命名管道 ${this.pipeName} 已被占用（可能已有官方 pcsuite.exe 或另一实例在运行）`);
          resolve(false);
          return;
        }
        reject(err);
      };
      pipeSrv.once('error', onErr);
      pipeSrv.listen(this.pipeName, () => {
        pipeSrv.removeListener('error', onErr);
        if (process.platform !== 'win32') {
          try { fs.chmodSync(this.pipeName, 0o600); } catch (_) {}
        }
        this.pipeReady = true;
        resolve(true);
      });
    });

    if (listened) {
      pipeSrv.on('error', (err) => {
        this.onLog('warn', `认证命名管道异常: ${err.message}`);
      });
      this.pipeServer = pipeSrv;
    } else {
      try {
        pipeSrv.close();
      } catch (_) {
        // ignore
      }
      this.pipeServer = null;
    }
  }

  async start() {
    if (this._running) {
      return {
        port: this.port,
        pipeName: this.pipeName,
        pipeReady: this.pipeReady,
        masterKeyHash: this.getMasterKeyHash(),
      };
    }

    await this._startHttpServer();
    await this._startPipeServer();
    this._running = true;
    this.onLog(
      'info',
      `9197 认证服务已就绪: http://127.0.0.1:${this.port} (pipe=${this.pipeReady ? this.pipeName : 'occupied'}, hash=${this.getMasterKeyHash()})`
    );
    return {
      port: this.port,
      pipeName: this.pipeName,
      pipeReady: this.pipeReady,
      masterKeyHash: this.getMasterKeyHash(),
    };
  }

  async stop() {
    this._running = false;
    this.pipeReady = false;
    this.tokenMap.clear();

    for (const sock of Array.from(this._pipeSockets)) {
      try {
        sock.destroy();
      } catch (_) {
        // ignore
      }
    }
    this._pipeSockets.clear();

    if (this.pipeServer) {
      const pSrv = this.pipeServer;
      this.pipeServer = null;
      await new Promise((resolve) => {
        try {
          pSrv.close(() => resolve());
        } catch (_) {
          resolve();
        }
      });
    }

    if (this.httpServer) {
      const hSrv = this.httpServer;
      this.httpServer = null;
      if (typeof hSrv.closeAllConnections === 'function') {
        try {
          hSrv.closeAllConnections();
        } catch (_) {
          // ignore
        }
      }
      await new Promise((resolve) => {
        try {
          hSrv.close(() => resolve());
        } catch (_) {
          resolve();
        }
      });
    }
  }
}

module.exports = {
  VivoEsAuthServer,
  DEFAULT_PIPE_NAME,
  DEFAULT_AUTH_PORT,
  API_VERSION,
};
