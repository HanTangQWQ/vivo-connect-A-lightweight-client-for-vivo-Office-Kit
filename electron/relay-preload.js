'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('relayWin', {
  show: (width, height) => ipcRenderer.send('relay-popup-show', { width, height }),
  resize: (width, height) => ipcRenderer.send('relay-popup-resize', { width, height }),
  hide: () => ipcRenderer.send('relay-popup-hide'),
  focusMain: () => ipcRenderer.send('relay-focus-main'),
  showInFolder: (filePath) => ipcRenderer.send('relay-show-in-folder', String(filePath || '')),
});
