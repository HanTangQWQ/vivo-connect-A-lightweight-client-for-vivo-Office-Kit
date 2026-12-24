'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vivoMirrorNavbar', {
  action: (keycode) => ipcRenderer.send('mirror-navbar-action', Number(keycode) || 0),
  onVisible: (cb) => {
    if (typeof cb === 'function') {
      ipcRenderer.on('mirror-navbar-visible', (_e, vis) => cb(Boolean(vis)));
    }
  },
});
