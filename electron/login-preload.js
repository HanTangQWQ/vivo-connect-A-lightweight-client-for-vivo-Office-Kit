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

  if (window.location.href.includes('vbusiness/account/cookie/getHtml?openid=')) {
    const inputEl = document.querySelector('input[type="hidden"]');
    const val = (inputEl && inputEl.getAttribute('value')) || '';
    if (val) {
      ipcRenderer.send('vivo-login-callback', val);
    }
  }
});
