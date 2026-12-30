'use strict';

const { contextBridge, ipcRenderer, webFrame } = require('electron');

// Inject STUN filter into the main world before any page script executes
try {
  if (webFrame && typeof webFrame.executeJavaScript === 'function') {
    webFrame.executeJavaScript(`(function(){
      if (window.__vivoStunGuard) return;
      window.__vivoStunGuard = true;
      var Orig = window.RTCPeerConnection;
      if (!Orig) return;
      function Wrapped(cfg, constraints) {
        if (cfg && Array.isArray(cfg.iceServers)) {
          var filtered = cfg.iceServers.map(function(s) {
            if (!s || !s.urls) return s;
            var urls = Array.isArray(s.urls) ? s.urls : [s.urls];
            var kept = urls.filter(function(u) { return String(u || '').indexOf('mozilla1.com') === -1; });
            if (!kept.length) return null;
            return Object.assign({}, s, { urls: Array.isArray(s.urls) ? kept : kept[0] });
          }).filter(Boolean);
          cfg = Object.assign({}, cfg, { iceServers: filtered });
        }
        return arguments.length > 1 ? new Orig(cfg, constraints) : new Orig(cfg);
      }
      Wrapped.prototype = Orig.prototype;
      Object.setPrototypeOf(Wrapped, Orig);
      window.RTCPeerConnection = Wrapped;
      if (window.webkitRTCPeerConnection === Orig) window.webkitRTCPeerConnection = Wrapped;
    })();`).catch(() => {});
  }
} catch (_) {}

let _pkgVersion = '1.3.6';
try {
  const pkg = require('../package.json');
  if (pkg && pkg.version) _pkgVersion = String(pkg.version);
} catch (_) {}

let commonData = { isDark: 0, lang: 'zh_CN', version: _pkgVersion };
let commonReady = false;
let readyPromise = null;
let readyResolve = null;

function markReady() {
  if (commonReady) return;
  commonReady = true;
  if (readyResolve) {
    const fn = readyResolve;
    readyResolve = null;
    fn();
  }
}

function mergeCommonData(next) {
  if (!next || typeof next !== 'object') return;
  commonData = { ...commonData, ...next };
  markReady();
}

contextBridge.exposeInMainWorld('CloudSuiteServer', {
  get commonData() {
    return { ...commonData };
  },
  waitForCommonDataReady() {
    if (commonReady) return Promise.resolve({ ...commonData });
    if (!readyPromise) {
      readyPromise = new Promise((resolve) => {
        readyResolve = resolve;
      });
    }
    return readyPromise.then(() => ({ ...commonData }));
  },
  isCommonDataReady() {
    return commonReady;
  },
  openViewer(payload) {
    ipcRenderer.sendToHost('cloud-preview-media', payload);
  },
  onThemeChange(cb) {
    if (typeof cb === 'function') {
      ipcRenderer.on('theme-change', (_e, data) => {
        if (data && typeof data === 'object') mergeCommonData(data);
        cb(data);
      });
    }
  },
  onLangChange(cb) {
    if (typeof cb === 'function') {
      ipcRenderer.on('lang-change', (_e, data) => {
        if (data && typeof data === 'object') mergeCommonData(data);
        cb(data);
      });
    }
  },
  onCommonDataChange(cb) {
    if (typeof cb === 'function') {
      ipcRenderer.on('common-data-update', (_e, data) => {
        mergeCommonData(data);
        cb(data);
      });
    }
  },
});

ipcRenderer.on('common-data-update', (_e, data) => {
  mergeCommonData(data);
});

setTimeout(() => {
  if (!commonReady) markReady();
}, 5000);

document.addEventListener(
  'click',
  (ev) => {
    const target = ev.target && typeof ev.target.closest === 'function' ? ev.target : null;
    if (!target) return;

    const dlAnchor = target.closest('a[download]');
    if (dlAnchor && dlAnchor.href) {
      ev.preventDefault();
      ev.stopPropagation();
      const fileName = dlAnchor.getAttribute('download') || dlAnchor.download || 'download';
      if (dlAnchor.href.startsWith('blob:')) {
        fetch(dlAnchor.href)
          .then((r) => r.arrayBuffer())
          .then((buf) => {
            const bytes = new Uint8Array(buf);
            const parts = [];
            for (let i = 0; i < bytes.length; i += 8192) {
              parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)));
            }
            ipcRenderer.sendToHost('cloud-download', {
              fileName,
              data: btoa(parts.join('')),
            });
          })
          .catch(() => {});
      } else {
        ipcRenderer.sendToHost('cloud-download', {
          fileName,
          url: dlAnchor.href,
        });
      }
      return;
    }

    const extAnchor = target.closest('a[target="_blank"]');
    if (extAnchor && extAnchor.href && !extAnchor.hasAttribute('download')) {
      ev.preventDefault();
      ev.stopPropagation();
      ipcRenderer.sendToHost('cloud-open-external', { url: extAnchor.href });
    }
  },
  true
);

function isAllowedCloudPostMessageOrigin(origin) {
  const raw = String(origin || '').trim();
  if (!raw) return false;
  if (raw === 'file://') return true;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return (
      h === 'yun.vivo.com' ||
      h.endsWith('.yun.vivo.com') ||
      h === 'yun.vivo.com.cn' ||
      h.endsWith('.yun.vivo.com.cn')
    );
  } catch (_) {
    return false;
  }
}

window.addEventListener('message', (ev) => {
  if (!ev || !ev.data || typeof ev.data !== 'object') return;
  if (!isAllowedCloudPostMessageOrigin(ev.origin)) return;
  if (ev.data.type === 'cloud-preview-media') {
    ipcRenderer.sendToHost('cloud-preview-media', ev.data.data);
  }
});
