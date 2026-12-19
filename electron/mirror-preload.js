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
  minimize: () => ipcRenderer.send('win-ctl', 'minimize'),
  toggleMaximize: () => ipcRenderer.send('win-ctl', 'toggle-maximize'),
  close: () => ipcRenderer.send('win-ctl', 'close'),
  adaptOrientation: (opts) => ipcRenderer.invoke('mirror-adapt-orientation', opts || {}),
  syncAspectRatio: (opts) => ipcRenderer.invoke('mirror-sync-aspect', opts || {}),
  setAutoHideWatch: (opts) => ipcRenderer.send('mirror-set-auto-hide-watch', opts || {}),
  onHoverZone: (cb) => {
    if (typeof cb === 'function') {
      ipcRenderer.on('mirror-hover-zone', (_e, val) => cb(val || {}));
    }
  },
});
