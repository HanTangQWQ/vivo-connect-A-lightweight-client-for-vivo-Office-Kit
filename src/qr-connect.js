'use strict';

const EventEmitter = require('events');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const os = require('os');
const QRCode = require('qrcode');
const { generateToken, getLocalIpv4s } = require('./vivo-connector');

const PROD_RSA_PUBLIC_KEY_B64 =
  'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDD/1z/ZaMFv7uz1kvqGjJpw8B8tHWukJIey5Y4RRpBiBesxPhcfXFqaYA3OnamQAoJnCY+7Vrmk6j6x8px7Tq4iF8Ebim77dfFEpqvfJaVXdg8gzIVoGO/5L6ucSx9NDEl7T3CiFOCy4mPlTQ4nOksidxvLi9mpNAaKSdvtGw01wIDAQAB';

const PROD_RSA_PUBLIC_KEY_PEM = [
  '-----BEGIN PUBLIC KEY-----',
  ...PROD_RSA_PUBLIC_KEY_B64.match(/.{1,64}/g),
  '-----END PUBLIC KEY-----',
].join('\n');

/**
 * Encrypt deviceId using official pcsuite PROD RSA public key (PKCS#1 v1.5).
 * @param {string} text
 * @returns {string}
 */
function rsaEncryptPid(text) {
  return crypto
    .publicEncrypt(
      {
        key: PROD_RSA_PUBLIC_KEY_PEM,
        padding: crypto.constants.RSA_PKCS1_PADDING,
      },
      Buffer.from(String(text || ''), 'utf8')
    )
    .toString('base64');
}

/**
 * Mirror official components-connection.js hostName masking rule.
 * @param {string} name
 * @returns {string}
 */
function maskHostName(name) {
  let s = String(name || 'PC').replace(/[\ud800-\udbff][\udc00-\udfff]/g, '口');
  if (s.length > 6) {
    return `${s.slice(0, 3)}****${s.slice(-3)}`;
  }
  return s;
}

function isIpv4(ip) {
  return /^\d+\.\d+\.\d+\.\d+$/.test(String(ip || '').trim());
}

function isSameSubnet(ipA, ipB, prefixOctets = 3) {
  const a = String(ipA || '').trim();
  const b = String(ipB || '').trim();
  if (!isIpv4(a) || !isIpv4(b)) return false;
  const pa = a.split('.');
  const pb = b.split('.');
  for (let i = 0; i < prefixOctets; i += 1) {
    if (pa[i] !== pb[i]) return false;
  }
  return true;
}

function candidateIpRank(ip, localIps = []) {
  const clean = String(ip || '').trim();
  if (!isIpv4(clean)) return 10;
  const locals = Array.isArray(localIps) ? localIps.filter(isIpv4) : [];
  if (locals.some((loc) => isSameSubnet(clean, loc, 3))) return 0;
  if (locals.some((loc) => isSameSubnet(clean, loc, 2))) return 1;
  if (/^192\.168\./.test(clean)) return 2;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(clean)) return 3;
  if (/^10\./.test(clean)) return 4;
  return 5;
}

/**
 * Parse comma/semicolon-separated IP lists from phone responses (e.g. "192.168.6.215,").
 * Prioritizes IPv4 addresses matching the PC's local subnet, then RFC1918 IPv4, then IPv6.
 * @param {string} rawIp
 * @param {string[]} [localIps]
 * @returns {string[]}
 */
function parseCandidateIps(rawIp, localIps = null) {
  const locals = Array.isArray(localIps) ? localIps : getLocalIpv4s();
  const parts = String(rawIp || '')
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  parts.sort((a, b) => candidateIpRank(a, locals) - candidateIpRank(b, locals));
  return parts;
}

/**
 * Manages official vivo pcsuite LAN QR code scan sessions (/scan/sid + /scan/getPhone).
 * Works both with a logged-in account and in guest mode (empty account).
 */
class QrConnectManager extends EventEmitter {
  constructor({ baseUrl = 'https://psuite.vivo.com.cn/vbusiness' } = {}) {
    super();
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this._seq = 0;
    this._activeReq = null;
    this.status = 'idle'; // idle | waiting | scanned | expired
  }

  _requestJson({ path, method = 'GET', headers = {}, body = null, timeout = 10000 }) {
    return new Promise((resolve, reject) => {
      const target = new URL(`${this.baseUrl}${path}`);
      const lib = target.protocol === 'http:' ? http : https;
      const payload = body !== null && body !== undefined ? JSON.stringify(body) : '';
      const reqHeaders = Object.assign(
        {
          Accept: 'application/json, text/plain, */*',
        },
        headers
      );
      if (payload) {
        reqHeaders['Content-Type'] = 'application/json';
        reqHeaders['Content-Length'] = Buffer.byteLength(payload, 'utf8');
      }

      const req = lib.request(
        {
          hostname: target.hostname,
          port: target.port || (target.protocol === 'http:' ? 80 : 443),
          path: target.pathname + target.search,
          method,
          headers: reqHeaders,
          timeout,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            if (this._activeReq === req) this._activeReq = null;
            const rawText = Buffer.concat(chunks).toString('utf8');
            try {
              resolve({ statusCode: res.statusCode, data: rawText ? JSON.parse(rawText) : {} });
            } catch (err) {
              reject(new Error(`解析 QR 接口响应失败 (${path}): ${err.message}`));
            }
          });
        }
      );

      this._activeReq = req;
      req.on('timeout', () => {
        req.destroy(new Error(`QR 接口超时 (${path}, ${timeout}ms)`));
      });
      req.on('error', (err) => {
        if (this._activeReq === req) this._activeReq = null;
        reject(err);
      });
      if (payload) req.write(payload, 'utf8');
      req.end();
    });
  }

  /**
   * Create a new QR session, return DataURL image, and start background /scan/getPhone polling.
   * @param {object} opts
   */
  async createSession({
    pcDeviceId,
    account = '',
    mac = '',
    token = '',
    hostName = os.hostname(),
    onLog = () => {},
  }) {
    this.cancel();
    const seq = ++this._seq;
    const pid = rsaEncryptPid(pcDeviceId);
    const localIps = getLocalIpv4s();
    const effectiveToken = (token && String(token).trim()) || generateToken(localIps[0] || '127.0.0.1');

    onLog('info', `正在向服务器申请扫码会话 (/scan/sid)... (${account ? '已登录模式' : '免登录游客模式'})`);
    const sidRes = await this._requestJson({
      path: '/scan/sid',
      method: 'GET',
      headers: { pid },
      timeout: 10000,
    });

    if (seq !== this._seq) {
      throw new Error('扫码会话已被取消');
    }

    const body = sidRes.data || {};
    if (sidRes.statusCode !== 200 || Number(body.code) !== 0 || !body.data || !body.data.sid) {
      throw new Error(`获取扫码会话失败: ${body.msg || `code=${body.code || sidRes.statusCode}`}`);
    }

    const sid = String(body.data.sid);
    const timeout = Number(body.data.timeout) || 60000;
    const maskedHost = maskHostName(hostName);
    const qrUrl =
      `${this.baseUrl}?s=${encodeURIComponent(sid)}` +
      `&f=pc&t=${encodeURIComponent(effectiveToken)}` +
      `&u=${encodeURIComponent(account || '')}` +
      `&d=${encodeURIComponent(maskedHost)}` +
      `&mac=${encodeURIComponent(mac || '')}` +
      `&ls=false&pb=0&id=${encodeURIComponent(pcDeviceId)}`;

    const qrDataUrl = await QRCode.toDataURL(qrUrl, {
      width: 220,
      margin: 1,
      errorCorrectionLevel: 'Q',
    });

    this.status = 'waiting';
    onLog('info', `二维码已就绪 (sid=${sid})，请用手机「vivo 办公套件」右上角扫码`);

    this._pollGetPhone({ seq, sid, pid, timeoutMs: timeout, token: effectiveToken, onLog }).catch((err) => {
      if (seq === this._seq) {
        this.status = 'expired';
        onLog('warn', `扫码轮询结束: ${err.message}`);
        this.emit('expired', { sid, message: err.message });
      }
    });

    return {
      sid,
      timeout,
      qrUrl,
      qrDataUrl,
      token: effectiveToken,
      loggedIn: Boolean(account),
    };
  }

  async _pollGetPhone({ seq, sid, pid, timeoutMs, token, onLog }) {
    while (seq === this._seq) {
      const res = await this._requestJson({
        path: '/scan/getPhone',
        method: 'POST',
        headers: {
          userId: '71f6033b2caa9784',
          pid,
        },
        body: { sid },
        timeout: Math.max(timeoutMs || 60000, 15000) + 3000,
      });

      if (seq !== this._seq) return;

      const body = res.data || {};
      const code = Number(body.code);
      if (res.statusCode === 200 && code === 0 && body.data) {
        const parsed = typeof body.data === 'string' ? JSON.parse(body.data) : body.data;
        const devTypeStr = String(parsed.deviceType || '').toLowerCase();
        const deviceType = parsed.deviceType === 2 || devTypeStr === 'pad' ? 'pad' : 'phone';
        const ips = parseCandidateIps(parsed.ip);
        this.status = 'scanned';
        const evt = {
          sid,
          ip: ips[0] || '',
          ips,
          deviceName: String(parsed.deviceName || 'vivo 设备'),
          userName: String(parsed.userName || ''),
          deviceType,
          connectionId: String(parsed.connectionId || ''),
          bleId: String(parsed.bleId || ''),
          openId: String(parsed.openId || ''),
          token,
        };
        onLog('info', `手机扫码成功: ${evt.deviceName} (${evt.ip})`);
        this.emit('scanned', evt);
        return;
      }

      if (code === 10003) {
        continue;
      }

      const reason = code === 10005 ? '二维码已过期，请重新生成' : (body.msg || `code=${code}`);
      this.status = 'expired';
      onLog('warn', reason);
      this.emit('expired', { sid, code, message: reason });
      return;
    }
  }

  cancel() {
    this._seq += 1;
    this.status = 'idle';
    if (this._activeReq) {
      try {
        this._activeReq.destroy();
      } catch (_) {
        // ignore abort error
      }
      this._activeReq = null;
    }
  }
}

module.exports = { QrConnectManager, rsaEncryptPid, maskHostName, parseCandidateIps, isSameSubnet };
