'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vivoMirrorWin', {
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke('mirror-set-always-on-top', Boolean(enabled)),
  getAlwaysOnTop: () => ipcRenderer.invoke('mirror-get-always-on-top'),
  onAlwaysOnTopChange: (cb) => {
    if (typeof cb === 'function') {
      ipcRenderer.on('mirror-always-on-top', (_e, val) => cb(Boolean(val)));
    }
  },
});
