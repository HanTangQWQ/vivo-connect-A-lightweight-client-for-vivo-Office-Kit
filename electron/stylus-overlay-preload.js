'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vivoStylusOverlay', {
  onState: (cb) => {
    if (typeof cb === 'function') {
      ipcRenderer.on('stylus-overlay-state', (_e, val) => cb(val || {}));
    }
  },
  onCursor: (cb) => {
    if (typeof cb === 'function') {
      ipcRenderer.on('stylus-overlay-cursor', (_e, val) => cb(val || {}));
    }
  },
});
