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
  toggleFullscreen: () => ipcRenderer.send('win-ctl', 'toggle-fullscreen'),
  close: () => ipcRenderer.send('win-ctl', 'close'),
  adaptOrientation: (opts) => ipcRenderer.invoke('mirror-adapt-orientation', opts || {}),
  syncAspectRatio: (opts) => ipcRenderer.invoke('mirror-sync-aspect', opts || {}),
  setAutoHideWatch: (opts) => ipcRenderer.send('mirror-set-auto-hide-watch', opts || {}),
  setAutoHideExpand: (opts) => ipcRenderer.invoke('mirror-set-auto-hide-expand', opts || {}),
  syncTopbarState: (state) => ipcRenderer.send('mirror-topbar-sync', state || {}),
  setCanvasDragging: (dragging) => ipcRenderer.send('mirror-canvas-dragging', Boolean(dragging)),
  onWindowInteracting: (cb) => {
    if (typeof cb === 'function') {
      ipcRenderer.on('mirror-window-interacting', (_e, val) => cb(val || {}));
    }
  },
  onWindowMaximized: (cb) => {
    if (typeof cb === 'function') {
      ipcRenderer.on('mirror-window-maximized', (_e, val) => cb(Boolean(val)));
    }
  },
  onTopbarAction: (cb) => {
    if (typeof cb === 'function') {
      ipcRenderer.on('mirror-topbar-action', (_e, action) => cb(String(action || '')));
    }
  },
  onNavbarAction: (cb) => {
    if (typeof cb === 'function') {
      ipcRenderer.on('mirror-navbar-action', (_e, kc) => cb(Number(kc) || 0));
    }
  },
  onHoverZone: (cb) => {
    if (typeof cb === 'function') {
      ipcRenderer.on('mirror-hover-zone', (_e, val) => cb(val || {}));
    }
  },
  onStylusAction: (cb) => {
    if (typeof cb === 'function') {
      ipcRenderer.on('mirror-stylus-action', (_e, val) => cb(val || {}));
    }
  },
});
