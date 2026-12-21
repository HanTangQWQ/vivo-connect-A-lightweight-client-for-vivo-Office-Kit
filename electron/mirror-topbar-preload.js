'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vivoMirrorTopbar', {
  action: (name) => ipcRenderer.send('mirror-topbar-action', String(name || '')),
  dragDelta: (delta) => ipcRenderer.send('mirror-topbar-drag', delta || { dx: 0, dy: 0 }),
  dragStart: () => ipcRenderer.send('mirror-topbar-drag-start'),
  dragEnd: () => ipcRenderer.send('mirror-topbar-drag-end'),
  onState: (cb) => {
    if (typeof cb === 'function') {
      ipcRenderer.on('mirror-topbar-state', (_e, state) => cb(state || {}));
    }
  },
  onVisible: (cb) => {
    if (typeof cb === 'function') {
      ipcRenderer.on('mirror-topbar-visible', (_e, vis) => cb(Boolean(vis)));
    }
  },
});
