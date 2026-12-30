'use strict';

const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');

const CLOUD_TRANSFER_URL = 'https://passport.vivo.com.cn/thirdpart/productivity/transfer';
const PC_CLIENT_ID = '130';
const CLOUD_SERVICE_PAGES = Object.freeze({
  clouddisk: Object.freeze({
    key: 'clouddisk',
    title: 'vivo 云盘',
    subtitle: '云端文件管理、在线预览与跨端下载',
    url: 'https://yun.vivo.com.cn/clouddisk/all',
  }),
  findphone: Object.freeze({
    key: 'findphone',
    title: '查找设备',
    subtitle: '远程定位、响铃、锁定与设备安全管理',
    url: 'https://yun.vivo.com.cn/findphone/bound',
  }),
});

/**
 * Manages vivo account OAuth/webView login state, profile lookup, persistence,
 * and synchronization with local vivoesService via accountChange.
 */
class VivoAccountManager {
  constructor({ storePath = '', gatewayBaseUrl = 'https://psuite.vivo.com.cn/vbusiness' } = {}) {
    this.storePath = storePath || VivoAccountManager.defaultStorePath();
    this.gatewayBaseUrl = gatewayBaseUrl.replace(/\/+$/, '');
    this.account = this._loadFromDisk();
  }

  static defaultStorePath() {
    const base = process.env.APPDATA || os.homedir();
    return path.join(base, 'vivo-connect', 'account.json');
  }

  _loadFromDisk() {
    try {
      if (!this.storePath || !fs.existsSync(this.storePath)) return null;
      const raw = fs.readFileSync(this.storePath, 'utf8');
      const parsed = JSON.parse(raw);
      return parsed && parsed.openId ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  _saveToDisk(account) {
    if (!this.storePath) return;
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    fs.writeFileSync(this.storePath, JSON.stringify(account, null, 2), 'utf8');
  }

  /**
   * Official pcsuite passport login URL (pcClientId=130 -> /vbusiness/account/cookie/getHtml).
   * @param {'dark'|'default'} [theme]
   * @returns {string}
   */
  buildLoginUrl(theme = 'dark') {
    const redirectUri = `${this.gatewayBaseUrl}/account/cookie/getHtml`;
    return `https://passport.vivo.com.cn/#/login?client_id=130&redirect_uri=${encodeURIComponent(redirectUri)}&type=1&theme=${encodeURIComponent(theme)}&lang=zh_CN`;
  }

  /**
   * Parse hidden input value from /vbusiness/account/cookie/getHtml?openid=...
   * Format: openId&vivotoken&deviceId&regionCode&cloudChecksum&cloudOpenId&csrfToken
   * @param {string} rawValue
   */
  parseCookieCallbackValue(rawValue) {
    const parts = String(rawValue || '').trim().split('&');
    const [
      openId = '',
      token = '',
      deviceId = '',
      regionCode = '',
      cloudChecksum = '',
      cloudOpenId = '',
      csrfToken = '',
    ] = parts;
    if (!openId || !token) {
      throw new Error('登录回调缺少 openId 或 vivotoken');
    }
    return {
      openId,
      token,
      deviceId,
      regionCode,
      cloudChecksum,
      cloudOpenId,
      csrfToken,
    };
  }

  buildCookieHeader(auth) {
    if (!auth) return '';
    const pairs = [
      ['vivo_account_cookie_iqoo_openid', auth.openId],
      ['vivo_account_cookie_iqoo_vivotoken', auth.token],
      ['vivo_account_cookie_iqoo_deviceid', auth.deviceId],
      ['vivo_account_cookie_iqoo_regioncode', auth.regionCode],
      ['vivo_account_cookie_cloud_checksum', auth.cloudChecksum],
      ['vivo_account_cookie_cloud_openid', auth.cloudOpenId],
      ['vivo_yun_csrftoken', auth.csrfToken],
    ];
    return pairs
      .filter(([, v]) => Boolean(v) && v !== 'null' && v !== 'undefined')
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  /**
   * Best-effort fetch of nickName, masked phone, and avatar via /account/getUserInfo.
   * Non-fatal if the gateway returns an error or times out.
   * @param {object} auth
   * @returns {Promise<{ nickName?: string, phone?: string, avatar?: string }>}
   */
  fetchUserProfile(auth) {
    return new Promise((resolve) => {
      try {
        const target = new URL(`${this.gatewayBaseUrl}/account/getUserInfo`);
        const lib = target.protocol === 'http:' ? http : https;
        const payload = '{}';
        const headers = {
          Accept: 'application/json, text/plain, */*',
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          openId: auth.openId || '',
          token: auth.token || '',
        };
        const cookieStr = this.buildCookieHeader(auth);
        if (cookieStr) headers.Cookie = cookieStr;
        if (auth.csrfToken && auth.csrfToken !== 'null' && auth.csrfToken !== 'undefined') {
          headers.vivo_yun_csrftoken = auth.csrfToken;
        }
        const req = lib.request(
          {
            hostname: target.hostname,
            port: target.port || (target.protocol === 'http:' ? 80 : 443),
            path: target.pathname + target.search,
            method: 'POST',
            headers,
            timeout: 8000,
          },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              try {
                const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                const d = (parsed && parsed.data && typeof parsed.data === 'object') ? parsed.data : parsed;
                resolve({
                  nickName: (d && (d.nickName || d.nickname || d.name || d.userName || d.accountName)) || '',
                  phone: (d && (d.phone || d.mobile || d.email || d.account)) || '',
                  avatar: (d && (d.smallAvatar || d.avatar)) || '',
                  userId: (d && (d.userId || d.uid || d.id)) ? String(d.userId || d.uid || d.id) : '',
                });
              } catch (_) {
                resolve({});
              }
            });
          }
        );
        req.on('timeout', () => {
          req.destroy();
          resolve({});
        });
        req.on('error', () => resolve({}));
        req.write(payload);
        req.end();
      } catch (_) {
        resolve({});
      }
    });
  }

  /**
   * Complete login from the getHtml callback string, persist locally, and notify vivoesService.
   * @param {string} rawCallbackValue
   * @param {{ vivoesBridge?: import('./vivoes-bridge').VivoEsBridge|null, storageDir?: string }} [opts]
   */
  async completeLogin(rawCallbackValue, { vivoesBridge = null, storageDir = '' } = {}) {
    const auth = this.parseCookieCallbackValue(rawCallbackValue);
    const profile = await this.fetchUserProfile(auth);
    this.account = {
      ...auth,
      nickName: profile.nickName || '',
      phone: profile.phone || '',
      avatar: profile.avatar || '',
      userId: profile.userId || '',
      loggedInAt: Date.now(),
    };
    this._saveToDisk(this.account);
    if (vivoesBridge) {
      await vivoesBridge.sendAccountChange({
        openId: this.account.openId,
        token: this.account.token,
        phone: this.account.phone || '',
        storageDir: storageDir || '',
      });
    }
    return this.getPublicAccount();
  }

  /**
   * Fetch and persist missing user profile fields (nickName/avatar/phone/userId) for an existing session.
   * @param {{ force?: boolean }} [opts]
   */
  async refreshProfile({ force = false } = {}) {
    if (!this.account || !this.account.openId) {
      return { updated: false, account: this.getPublicAccount() };
    }
    if (!force && this.account.nickName) {
      return { updated: false, account: this.getPublicAccount() };
    }
    const profile = await this.fetchUserProfile(this.account);
    const nextNick = profile.nickName || this.account.nickName || '';
    const nextPhone = profile.phone || this.account.phone || '';
    const nextAvatar = profile.avatar || this.account.avatar || '';
    const nextUid = profile.userId || this.account.userId || '';
    const changed =
      nextNick !== (this.account.nickName || '') ||
      nextPhone !== (this.account.phone || '') ||
      nextAvatar !== (this.account.avatar || '') ||
      nextUid !== (this.account.userId || '');
    if (changed) {
      this.account = {
        ...this.account,
        nickName: nextNick,
        phone: nextPhone,
        avatar: nextAvatar,
        userId: nextUid,
      };
      this._saveToDisk(this.account);
    }
    return { updated: changed, account: this.getPublicAccount() };
  }

  /**
   * Backfill nickName from connected phone/tablet `deviceInfo` when matching openId.
   * @param {object} deviceInfo
   * @returns {boolean}
   */
  updateProfileFromDeviceInfo(deviceInfo) {
    if (!this.account || !this.account.openId || !deviceInfo || typeof deviceInfo !== 'object') {
      return false;
    }
    if (deviceInfo.openid && String(deviceInfo.openid) !== String(this.account.openId)) {
      return false;
    }
    const nick = String(deviceInfo.nickName || deviceInfo.nickname || '').trim();
    if (!nick || nick === this.account.nickName) {
      return false;
    }
    this.account = { ...this.account, nickName: nick };
    this._saveToDisk(this.account);
    return true;
  }

  async logout({ vivoesBridge = null } = {}) {
    this.account = null;
    try {
      if (this.storePath && fs.existsSync(this.storePath)) {
        fs.unlinkSync(this.storePath);
      }
    } catch (_) {
      // ignore delete error
    }
    if (vivoesBridge) {
      await vivoesBridge.sendAccountChange({ openId: '', token: '', phone: '', storageDir: '' });
    }
    return this.getPublicAccount();
  }

  /**
   * Request a one-time SSO transfer ticket for yun.vivo.com.cn web services.
   * Official endpoint: POST /vbusiness/account/getTokenByVivoTokenAndOpenid
   * @param {object} auth
   * @returns {Promise<{ ok: boolean, token: string, error?: string }>}
   */
  fetchCloudTransferToken(auth) {
    return new Promise((resolve) => {
      if (!auth || !auth.openId || !auth.token) {
        resolve({ ok: false, token: '', error: '未登录 vivo 账号' });
        return;
      }
      try {
        const target = new URL(`${this.gatewayBaseUrl}/account/getTokenByVivoTokenAndOpenid`);
        const lib = target.protocol === 'http:' ? http : https;
        const payload = '{}';
        const headers = {
          Accept: 'application/json, text/plain, */*',
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          openId: auth.openId || '',
          token: auth.token || '',
        };
        const cookieStr = this.buildCookieHeader(auth);
        if (cookieStr) headers.Cookie = cookieStr;
        if (auth.csrfToken && auth.csrfToken !== 'null' && auth.csrfToken !== 'undefined') {
          headers.vivo_yun_csrftoken = auth.csrfToken;
        }
        const req = lib.request(
          {
            hostname: target.hostname,
            port: target.port || (target.protocol === 'http:' ? 80 : 443),
            path: target.pathname + target.search,
            method: 'POST',
            headers,
            timeout: 8000,
          },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              try {
                const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                const d = (parsed && parsed.data && typeof parsed.data === 'object') ? parsed.data : {};
                const transferToken = String(
                  d.token ||
                  (parsed && parsed.token) ||
                  (d.data && typeof d.data === 'object' ? d.data.token : '') ||
                  ''
                ).trim();
                if (res.statusCode >= 200 && res.statusCode < 300 && transferToken) {
                  resolve({ ok: true, token: transferToken });
                  return;
                }
                resolve({
                  ok: false,
                  token: '',
                  error: String((parsed && (parsed.msg || parsed.message || parsed.error)) || `HTTP ${res.statusCode}`),
                });
              } catch (err) {
                resolve({ ok: false, token: '', error: err && err.message ? err.message : 'Invalid JSON' });
              }
            });
          }
        );
        req.on('timeout', () => {
          req.destroy();
          resolve({ ok: false, token: '', error: '请求 SSO 票据超时' });
        });
        req.on('error', (err) => {
          resolve({ ok: false, token: '', error: err && err.message ? err.message : '网络错误' });
        });
        req.write(payload);
        req.end();
      } catch (err) {
        resolve({ ok: false, token: '', error: err && err.message ? err.message : '请求失败' });
      }
    });
  }

  /**
   * Build either an SSO transfer URL or direct target URL for an allowlisted yun.vivo.com.cn service page.
   * @param {string} serviceKey
   * @param {{ transferToken?: string, openId?: string }} [opts]
   * @returns {string|null}
   */
  buildCloudServiceUrl(serviceKey, { transferToken = '', openId = '' } = {}) {
    const page = CLOUD_SERVICE_PAGES[String(serviceKey || '').trim()];
    if (!page) return null;
    const tok = String(transferToken || '').trim();
    const oid = String(openId || '').trim();
    if (tok && oid) {
      return `${CLOUD_TRANSFER_URL}?token=${encodeURIComponent(tok)}&clientId=${PC_CLIENT_ID}&openid=${encodeURIComponent(oid)}&redirectUri=${encodeURIComponent(page.url)}`;
    }
    return page.url;
  }

  getStatus() {
    return this.getPublicAccount();
  }

  getRawAccount() {
    return this.account;
  }

  /**
   * Return sanitized account fields safe for UI and logs (no token or cookie material).
   */
  getPublicAccount() {
    if (!this.account || !this.account.openId) {
      return {
        loggedIn: false,
        openId: '',
        userId: '',
        phone: '',
        nickName: '',
        avatar: '',
        loggedInAt: null,
      };
    }
    return {
      loggedIn: true,
      openId: this.account.openId,
      userId: this.account.userId || '',
      phone: this.account.phone || '',
      nickName: this.account.nickName || '',
      avatar: this.account.avatar || '',
      loggedInAt: this.account.loggedInAt || null,
    };
  }
}

module.exports = { VivoAccountManager, CLOUD_SERVICE_PAGES };
