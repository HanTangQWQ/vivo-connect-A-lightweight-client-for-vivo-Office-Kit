'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('vivoWin', {
  minimize: () => ipcRenderer.send('win-ctl', 'minimize'),
  toggleMaximize: () => ipcRenderer.send('win-ctl', 'toggle-maximize'),
  close: () => ipcRenderer.send('win-ctl', 'close'),
  quit: () => ipcRenderer.send('win-ctl', 'quit'),
  onMaximizeChange: (cb) => ipcRenderer.on('win-maximized', (_e, v) => cb(Boolean(v))),
  openExternal: (url) => ipcRenderer.invoke('shell-open-external', String(url || '')),
});

contextBridge.exposeInMainWorld('vivoFiles', {
  getPathForFile: (file) => {
    try {
      return webUtils && typeof webUtils.getPathForFile === 'function' ? webUtils.getPathForFile(file) : '';
    } catch (_) {
      return '';
    }
  },
  startDragOut: (opts) => ipcRenderer.invoke('fm-start-drag-out', opts || {}),
});

contextBridge.exposeInMainWorld('vivoExt', {
  getCaptureSources: () => ipcRenderer.invoke('ext-get-capture-sources'),
});
