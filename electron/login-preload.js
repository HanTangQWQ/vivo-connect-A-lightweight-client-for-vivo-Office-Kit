'use strict';

const { ipcRenderer } = require('electron');

window.addEventListener('DOMContentLoaded', () => {
  ipcRenderer
    .invoke('vivo-login-device-info')
    .then((info) => {
      const el = document.getElementById('originSuite_device_info');
      if (el && info) {
        el.setAttribute('value', JSON.stringify(info));
      }
    })
    .catch(() => {});

  let isCallbackUrl = false;
  try {
    const u = new URL(window.location.href);
    isCallbackUrl =
      u.protocol === 'https:' &&
      u.hostname.toLowerCase() === 'psuite.vivo.com.cn' &&
      u.pathname === '/vbusiness/account/cookie/getHtml' &&
      u.searchParams.has('openid');
  } catch (_) {}
  if (isCallbackUrl) {
    const inputEl = document.querySelector('input[type="hidden"]');
    const val = (inputEl && inputEl.getAttribute('value')) || '';
    if (val) {
      ipcRenderer.send('vivo-login-callback', val);
    }
  }
});
