'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('vivoWin', {
  minimize: () => ipcRenderer.send('win-ctl', 'minimize'),
  toggleMaximize: () => ipcRenderer.send('win-ctl', 'toggle-maximize'),
  close: () => ipcRenderer.send('win-ctl', 'close'),
  quit: () => ipcRenderer.send('win-ctl', 'quit'),
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke('win-set-always-on-top', Boolean(enabled)),
  getAlwaysOnTop: () => ipcRenderer.invoke('win-get-always-on-top'),
  onAlwaysOnTopChange: (cb) => ipcRenderer.on('win-always-on-top', (_e, v) => cb(Boolean(v))),
  onMaximizeChange: (cb) => ipcRenderer.on('win-maximized', (_e, v) => cb(Boolean(v))),
  openExternal: (url) => ipcRenderer.invoke('shell-open-external', String(url || '')),
  getWindowsAccentColor: () => ipcRenderer.invoke('win-get-accent-color'),
  onWindowsAccentColorChange: (cb) => ipcRenderer.on('win-accent-color-changed', (_e, hex) => cb(String(hex || ''))),
  selectDirectory: (opts) => ipcRenderer.invoke('win-select-directory', opts || {}),
  onNavigate: (cb) => ipcRenderer.on('app-navigate', (_e, page) => cb(String(page || ''))),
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
  startBackgroundCapture: (opts) => ipcRenderer.invoke('ext-start-bg-capture', opts || {}),
  stopBackgroundCapture: (slot) => ipcRenderer.invoke('ext-stop-bg-capture', slot || 'all'),
  onCaptureCommand: (cb) => {
    const handler = (_e, data) => {
      if (typeof cb === 'function') cb(data);
    };
    ipcRenderer.on('ext-capture-cmd', handler);
    return () => ipcRenderer.removeListener('ext-capture-cmd', handler);
  },
});

contextBridge.exposeInMainWorld('vivoCloudWebview', {
  getPreloadUrl: () => ipcRenderer.invoke('cloud-webview-preload-url'),
  downloadFile: (opts) => ipcRenderer.invoke('cloud-webview-download', opts || {}),
  clearSession: () => ipcRenderer.invoke('cloud-webview-clear-session'),
});
