'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');
const zlib = require('zlib');
const { app, BrowserWindow, ipcMain, clipboard, shell, nativeImage, dialog, screen, session, desktopCapturer, Tray, Menu, Notification, systemPreferences } = require('electron');
const { resolveOfficialPcDeviceId } = require('../src/vivo-connector');
const { VivoEsBridge } = require('../src/vivoes-bridge');
const { VivoEsAuthServer } = require('../src/vivoes-auth');
const { VivoEsServiceManager } = require('../src/service-manager');
const { VivoAccountManager } = require('../src/vivo-account');
const { launchDetachedWindowsExe } = require('../src/remote-pc');
const { readStartupGpuDisabled } = require('../src/app-prefs');
const { DataDirManager, resolveDefaultInstallDataDir, filterAllowedDragOutFiles } = require('../src/data-dir');
const { createAppServer, listenWithRetry } = require('../src/server');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

if (process.platform === 'win32' && typeof app.setAppUserModelId === 'function') {
  app.setAppUserModelId('vivo 轻连');
}

const dataDirManager = new DataDirManager({
  bootstrapDir: app.getPath('userData'),
  defaultInstallDir: resolveDefaultInstallDataDir({
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    appPath: app.getAppPath(),
  }),
  fallbackDir: app.getPath('userData'),
});
dataDirManager.resolveAtStartup();
const dataPaths = dataDirManager.getPaths();
const startupAppPrefsPath = dataPaths.appPrefsPath;
const gpuDisabledAtLaunch = readStartupGpuDisabled(startupAppPrefsPath);
if (gpuDisabledAtLaunch) {
  app.disableHardwareAcceleration();
}
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (process.platform === 'win32') {
  app.commandLine.appendSwitch(
    'disable-features',
    'AllowWgcScreenCapturer,AllowWgcScreenZeroHz,AllowWgcWindowCapturer,AllowWgcWindowZeroHz'
  );
}

let mainWindow = null;
let loginWindowRef = null;
let lastNormalMainBounds = null;
let lastMainMaximized = false;
let pendingRestoreMaximize = false;
let relayPopupWindow = null;
let stylusOverlayWindow = null;
let stylusOverlayBoundsMode = '';
let stylusOverlayCursorTimer = null;
let stylusOverlayLastState = { mode: 'off', timerRunning: false, timerStartedAt: 0, spotlightRadius: 120, imuActive: false };
let stylusImuCursor = null;
let appTray = null;
let trayIconCache = null;
let lastTraySummary = { tooltip: 'vivo 轻连 · 跨端互联\n暂无已连接设备', lines: ['暂无已连接设备'] };
let runtime = null;
let serverPort = 18380;
let isQuitting = false;
let currentAppPrefs = { closeBehavior: 'exit', mirrorAlwaysOnTop: false };
const mirrorWindows = new Map();
const mirrorWindowStates = new Map();
const topbarToMirrorWin = new WeakMap();
const navbarToMirrorWin = new WeakMap();
const noteWindows = new Map();
let aiAssistantWindow = null;
let cameraPreviewWindow = null;

function computeMirrorTargetBounds({
  currentBounds,
  workArea,
  contentRatio,
  chromeHeight = 82,
  preferredLongSide = 0,
}) {
  const ratio = Math.max(0.35, Math.min(2.8, Number(contentRatio) || (9 / 20)));
  const chromeH = Math.max(0, Math.min(120, Math.round(Number(chromeHeight) || 0)));
  const isLandscape = ratio > 1.05;
  const minStageW = 240;
  const minStageH = 220;
  const maxStageW = Math.max(minStageW, workArea.width - 40);
  const maxStageH = Math.max(minStageH, workArea.height - 40 - chromeH);

  let stageW;
  let stageH;
  const baseLong = Math.max(minStageW, Number(preferredLongSide) || (isLandscape ? 820 : 820));
  if (isLandscape) {
    stageW = baseLong;
    stageH = stageW / ratio;
  } else {
    stageH = baseLong;
    stageW = stageH * ratio;
  }

  if (stageW > maxStageW) {
    const s = maxStageW / stageW;
    stageW *= s;
    stageH *= s;
  }
  if (stageH > maxStageH) {
    const s = maxStageH / stageH;
    stageW *= s;
    stageH *= s;
  }
  if (stageW < minStageW) {
    const s = minStageW / stageW;
    stageW *= s;
    stageH *= s;
  }
  if (stageH < minStageH) {
    const s = minStageH / stageH;
    stageW *= s;
    stageH *= s;
  }
  if (stageW > maxStageW) {
    stageW = maxStageW;
    stageH = stageW / ratio;
  }
  if (stageH > maxStageH) {
    stageH = maxStageH;
    stageW = stageH * ratio;
  }

  const targetW = Math.max(240, Math.round(stageW));
  const targetH = Math.max(240, Math.round(stageH + chromeH));
  const cx = currentBounds.x + currentBounds.width / 2;
  const cy = currentBounds.y + currentBounds.height / 2;
  let x = Math.round(cx - targetW / 2);
  let y = Math.round(cy - targetH / 2);
  x = Math.max(workArea.x, Math.min(workArea.x + workArea.width - targetW, x));
  y = Math.max(workArea.y, Math.min(workArea.y + workArea.height - targetH, y));
  return { x, y, width: targetW, height: targetH };
}

const MIRROR_TOPBAR_HEIGHT = 40;
const MIRROR_NAVBAR_HEIGHT = 42;

function computeMirrorOutwardBounds({
  currentBounds,
  workArea,
  prevTopPx = 0,
  prevBottomPx = 0,
  prevTopClampShiftPx = 0,
  prevBottomClampShiftPx = 0,
  savedStageH = 0,
  nextTopPx = 0,
  nextBottomPx = 0,
}) {
  const stageH = (savedStageH > 0 && (prevTopPx > 0 || prevBottomPx > 0))
    ? savedStageH
    : Math.max(200, currentBounds.height - prevTopPx - prevBottomPx);
  const stageY = currentBounds.y + prevTopPx - prevTopClampShiftPx + prevBottomClampShiftPx;
  const nextH = Math.min(workArea.height, stageH + nextTopPx + nextBottomPx);
  let idealY = stageY - nextTopPx;
  let topClampShiftPx = 0;
  let bottomClampShiftPx = 0;

  if (idealY < workArea.y) {
    topClampShiftPx = workArea.y - idealY;
    idealY = workArea.y;
  }
  const maxY = workArea.y + workArea.height - nextH;
  if (idealY > maxY) {
    bottomClampShiftPx = idealY - maxY;
    idealY = maxY;
  }

  return {
    bounds: {
      x: currentBounds.x,
      y: Math.round(idealY),
      width: currentBounds.width,
      height: Math.round(nextH),
    },
    topClampShiftPx,
    bottomClampShiftPx,
    nextSavedStageH: (nextTopPx > 0 || nextBottomPx > 0) ? stageH : 0,
  };
}

function notifyMirrorInteracting(win, state, reason = '') {
  if (!win || win.isDestroyed() || !state) return;
  const interacting = Boolean(state.isResizing || state.isMoving || state.isTopbarDragging);
  if (interacting === Boolean(state.lastInteractingSent)) return;
  state.lastInteractingSent = interacting;
  try {
    win.webContents.send('mirror-window-interacting', { interacting, reason });
  } catch (_) {}
}

function stopDetachedTopbarDrag(win, state) {
  if (!state) return;
  if (state.topbarDragTimer) {
    clearInterval(state.topbarDragTimer);
    state.topbarDragTimer = null;
  }
  const wasDragging = Boolean(state.isTopbarDragging);
  state.isTopbarDragging = false;
  state.topbarDragOrigin = null;
  if (wasDragging) {
    state.syncingBounds = false;
    notifyMirrorInteracting(win, state, 'topbar-drag-end');
  }
}

function positionMirrorTopbarWindow(win, state) {
  if (!win || win.isDestroyed() || !state || !state.topbarWin || state.topbarWin.isDestroyed()) return;
  const b = win.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const tbY = Math.max(wa.y, b.y - MIRROR_TOPBAR_HEIGHT);
  state.topbarWin.setBounds({
    x: b.x,
    y: tbY,
    width: b.width,
    height: MIRROR_TOPBAR_HEIGHT,
  }, false);
  const pinned = win.isAlwaysOnTop();
  if (state.topbarWin.isAlwaysOnTop() !== pinned) {
    state.topbarWin.setAlwaysOnTop(pinned, pinned ? 'floating' : 'normal');
  }
}

function ensureMirrorTopbarWindow(win, state) {
  if (!win || win.isDestroyed() || !state) return null;
  if (state.topbarWin && !state.topbarWin.isDestroyed()) return state.topbarWin;
  const b = win.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const tbY = Math.max(wa.y, b.y - MIRROR_TOPBAR_HEIGHT);
  const pinned = win.isAlwaysOnTop();
  const tbWin = new BrowserWindow({
    width: b.width,
    height: MIRROR_TOPBAR_HEIGHT,
    x: b.x,
    y: tbY,
    parent: win,
    frame: false,
    transparent: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    hasShadow: false,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'mirror-topbar-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (pinned) tbWin.setAlwaysOnTop(true, 'floating');
  tbWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  state.topbarWin = tbWin;
  topbarToMirrorWin.set(tbWin, win);
  tbWin.webContents.on('did-finish-load', () => {
    if (tbWin.isDestroyed()) return;
    if (state.lastTopbarState) {
      tbWin.webContents.send('mirror-topbar-state', state.lastTopbarState);
    }
    tbWin.webContents.send('mirror-topbar-visible', Boolean(state.topbarExpanded));
  });
  tbWin.on('blur', () => {
    stopDetachedTopbarDrag(win, state);
  });
  tbWin.on('closed', () => {
    stopDetachedTopbarDrag(win, state);
    if (state.topbarWin === tbWin) state.topbarWin = null;
  });
  tbWin.loadURL(`http://127.0.0.1:${serverPort}/mirror-topbar.html`);
  return tbWin;
}

function destroyMirrorTopbarWindow(state) {
  if (!state) return;
  if (state.topbarDragTimer) {
    clearInterval(state.topbarDragTimer);
    state.topbarDragTimer = null;
  }
  state.isTopbarDragging = false;
  state.topbarDragOrigin = null;
  if (state.topbarHideTimer) {
    clearTimeout(state.topbarHideTimer);
    state.topbarHideTimer = null;
  }
  const tbWin = state.topbarWin;
  state.topbarWin = null;
  state.topbarExpanded = false;
  if (tbWin && !tbWin.isDestroyed()) {
    try { tbWin.destroy(); } catch (_) {}
  }
}

function setMirrorTopbarVisible(win, state, visible, { immediate = false } = {}) {
  if (!win || win.isDestroyed() || !state) return;
  if (visible && (win.isMaximized() || win.isFullScreen() || win.isMinimized())) return;
  if (visible) {
    if (state.topbarHideTimer) {
      clearTimeout(state.topbarHideTimer);
      state.topbarHideTimer = null;
    }
    const tbWin = ensureMirrorTopbarWindow(win, state);
    if (!tbWin || tbWin.isDestroyed()) return;
    if (typeof tbWin.setIgnoreMouseEvents === 'function') tbWin.setIgnoreMouseEvents(false);
    positionMirrorTopbarWindow(win, state);
    state.topbarExpanded = true;
    if (!tbWin.isVisible()) {
      tbWin.showInactive();
    }
    tbWin.webContents.send('mirror-topbar-visible', true);
    return;
  }
  state.topbarExpanded = false;
  if (!state.topbarWin || state.topbarWin.isDestroyed()) return;
  if (typeof state.topbarWin.setIgnoreMouseEvents === 'function') state.topbarWin.setIgnoreMouseEvents(true);
  if (state.topbarHideTimer) {
    clearTimeout(state.topbarHideTimer);
    state.topbarHideTimer = null;
  }
  state.topbarWin.webContents.send('mirror-topbar-visible', false);
  if (immediate) {
    if (state.topbarWin.isVisible()) state.topbarWin.hide();
    return;
  }
  state.topbarHideTimer = setTimeout(() => {
    state.topbarHideTimer = null;
    if (!state.topbarExpanded && state.topbarWin && !state.topbarWin.isDestroyed() && state.topbarWin.isVisible()) {
      state.topbarWin.hide();
    }
  }, 130);
}

function positionMirrorNavbarWindow(win, state) {
  if (!win || win.isDestroyed() || !state || !state.navbarWin || state.navbarWin.isDestroyed()) return;
  const b = win.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const nbY = Math.min(wa.y + wa.height - MIRROR_NAVBAR_HEIGHT, b.y + b.height);
  state.navbarWin.setBounds({
    x: b.x,
    y: nbY,
    width: b.width,
    height: MIRROR_NAVBAR_HEIGHT,
  }, false);
  const pinned = win.isAlwaysOnTop();
  if (state.navbarWin.isAlwaysOnTop() !== pinned) {
    state.navbarWin.setAlwaysOnTop(pinned, pinned ? 'floating' : 'normal');
  }
}

function ensureMirrorNavbarWindow(win, state) {
  if (!win || win.isDestroyed() || !state) return null;
  if (state.navbarWin && !state.navbarWin.isDestroyed()) return state.navbarWin;
  const b = win.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const nbY = Math.min(wa.y + wa.height - MIRROR_NAVBAR_HEIGHT, b.y + b.height);
  const pinned = win.isAlwaysOnTop();
  const nbWin = new BrowserWindow({
    width: b.width,
    height: MIRROR_NAVBAR_HEIGHT,
    x: b.x,
    y: nbY,
    parent: win,
    frame: false,
    transparent: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    hasShadow: false,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'mirror-navbar-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (pinned) nbWin.setAlwaysOnTop(true, 'floating');
  if (typeof nbWin.setIgnoreMouseEvents === 'function') nbWin.setIgnoreMouseEvents(true);
  nbWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  state.navbarWin = nbWin;
  navbarToMirrorWin.set(nbWin, win);
  nbWin.webContents.on('did-finish-load', () => {
    if (nbWin.isDestroyed()) return;
    nbWin.webContents.send('mirror-navbar-visible', Boolean(state.navbarExpanded));
  });
  nbWin.on('closed', () => {
    if (state.navbarWin === nbWin) state.navbarWin = null;
  });
  nbWin.loadURL(`http://127.0.0.1:${serverPort}/mirror-navbar.html`);
  return nbWin;
}

function destroyMirrorNavbarWindow(state) {
  if (!state) return;
  if (state.navbarHideTimer) {
    clearTimeout(state.navbarHideTimer);
    state.navbarHideTimer = null;
  }
  const nbWin = state.navbarWin;
  state.navbarWin = null;
  state.navbarExpanded = false;
  if (nbWin && !nbWin.isDestroyed()) {
    try { nbWin.destroy(); } catch (_) {}
  }
}

function setMirrorNavbarVisible(win, state, visible, { immediate = false } = {}) {
  if (!win || win.isDestroyed() || !state) return;
  if (visible && (win.isMaximized() || win.isFullScreen() || win.isMinimized())) return;
  if (visible) {
    if (state.navbarHideTimer) {
      clearTimeout(state.navbarHideTimer);
      state.navbarHideTimer = null;
    }
    const nbWin = ensureMirrorNavbarWindow(win, state);
    if (!nbWin || nbWin.isDestroyed()) return;
    if (typeof nbWin.setIgnoreMouseEvents === 'function') nbWin.setIgnoreMouseEvents(false);
    positionMirrorNavbarWindow(win, state);
    state.navbarExpanded = true;
    if (!nbWin.isVisible()) {
      nbWin.showInactive();
    }
    nbWin.webContents.send('mirror-navbar-visible', true);
    return;
  }
  state.navbarExpanded = false;
  if (!state.navbarWin || state.navbarWin.isDestroyed()) return;
  if (typeof state.navbarWin.setIgnoreMouseEvents === 'function') state.navbarWin.setIgnoreMouseEvents(true);
  if (state.navbarHideTimer) {
    clearTimeout(state.navbarHideTimer);
    state.navbarHideTimer = null;
  }
  state.navbarWin.webContents.send('mirror-navbar-visible', false);
  if (immediate) {
    if (state.navbarWin.isVisible()) state.navbarWin.hide();
    return;
  }
  state.navbarHideTimer = setTimeout(() => {
    state.navbarHideTimer = null;
    if (!state.navbarExpanded && state.navbarWin && !state.navbarWin.isDestroyed() && state.navbarWin.isVisible()) {
      state.navbarWin.hide();
    }
  }, 130);
}

function applyMirrorOutwardExpand(win, state, { top = false, bottom = false } = {}) {
  if (!win || win.isDestroyed() || !state) {
    return { topPx: 0, bottomPx: 0, overlayFallback: false, detachedTopbar: false, detachedNavbar: false };
  }
  if (win.isMaximized() || win.isFullScreen()) {
    setMirrorTopbarVisible(win, state, false, { immediate: true });
    setMirrorNavbarVisible(win, state, false, { immediate: true });
    state.expandedTopPx = 0;
    state.expandedBottomPx = 0;
    state.topClampShiftPx = 0;
    state.bottomClampShiftPx = 0;
    state.savedStageH = 0;
    return { topPx: 0, bottomPx: 0, overlayFallback: true, detachedTopbar: false, detachedNavbar: false };
  }

  if (state.isResizing || state.isMoving || state.isTopbarDragging) {
    return {
      topPx: 0,
      bottomPx: 0,
      overlayFallback: false,
      detachedTopbar: Boolean(state.watchTopbar),
      detachedNavbar: Boolean(state.watchNavbar),
    };
  }

  // Topbar and navbar use detached companion BrowserWindows — mirrorWin NEVER moves or resizes (physically 0px jitter!)
  if (state.watchTopbar) {
    setMirrorTopbarVisible(win, state, Boolean(top));
  } else if (state.topbarExpanded || (state.topbarWin && !state.topbarWin.isDestroyed() && state.topbarWin.isVisible())) {
    setMirrorTopbarVisible(win, state, false);
  }

  if (state.watchNavbar) {
    setMirrorNavbarVisible(win, state, Boolean(bottom));
  } else if (state.navbarExpanded || (state.navbarWin && !state.navbarWin.isDestroyed() && state.navbarWin.isVisible())) {
    setMirrorNavbarVisible(win, state, false);
  }

  const nextTopPx = 0;
  const nextBottomPx = 0;
  if (nextTopPx === (state.expandedTopPx || 0) && nextBottomPx === (state.expandedBottomPx || 0)) {
    return {
      topPx: 0,
      bottomPx: 0,
      overlayFallback: false,
      detachedTopbar: Boolean(state.watchTopbar),
      detachedNavbar: Boolean(state.watchNavbar),
    };
  }

  const b = win.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const res = computeMirrorOutwardBounds({
    currentBounds: b,
    workArea: wa,
    prevTopPx: state.expandedTopPx || 0,
    prevBottomPx: state.expandedBottomPx || 0,
    prevTopClampShiftPx: state.topClampShiftPx || 0,
    prevBottomClampShiftPx: state.bottomClampShiftPx || 0,
    savedStageH: state.savedStageH || 0,
    nextTopPx,
    nextBottomPx,
  });

  state.syncingBounds = true;
  if (state.resizeSnapTimer) {
    clearTimeout(state.resizeSnapTimer);
    state.resizeSnapTimer = null;
  }
  try {
    if (typeof win.setAspectRatio === 'function') win.setAspectRatio(0);
    win.setBounds(res.bounds, false);
    if (nextTopPx === 0 && nextBottomPx === 0 && typeof win.setAspectRatio === 'function') {
      win.setAspectRatio(res.bounds.width / Math.max(1, res.bounds.height));
    }
  } finally {
    state.expandedTopPx = nextTopPx;
    state.expandedBottomPx = nextBottomPx;
    state.topClampShiftPx = res.topClampShiftPx;
    state.bottomClampShiftPx = res.bottomClampShiftPx;
    state.savedStageH = res.nextSavedStageH;
    setTimeout(() => {
      state.syncingBounds = false;
    }, 80);
  }
  return {
    topPx: 0,
    bottomPx: nextBottomPx,
    overlayFallback: false,
    detachedTopbar: Boolean(state.watchTopbar),
    detachedNavbar: Boolean(state.watchNavbar),
  };
}

function applyMirrorAspectBounds(win, state, { resizeWindow = true, preferredLongSide = 0 } = {}) {
  if (!win || win.isDestroyed() || !state) return false;
  if (win.isMaximized() || win.isFullScreen()) return false;
  const b = win.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const ratio = Math.max(0.35, Math.min(2.8, state.contentRatio || (state.isPad ? 16 / 10 : 9 / 20)));
  const isLandscape = ratio > 1.05;
  const desiredLong = preferredLongSide || (isLandscape ? state.lastLandscapeLong : state.lastPortraitLong);
  const effectiveChromeHeight = (state.chromeHeight || 0) + (state.expandedTopPx || 0) + (state.expandedBottomPx || 0);
  const next = computeMirrorTargetBounds({
    currentBounds: b,
    workArea: wa,
    contentRatio: ratio,
    chromeHeight: effectiveChromeHeight,
    preferredLongSide: desiredLong,
  });

  state.syncingBounds = true;
  if (state.resizeSnapTimer) {
    clearTimeout(state.resizeSnapTimer);
    state.resizeSnapTimer = null;
  }
  try {
    if (typeof win.setAspectRatio === 'function') win.setAspectRatio(0);
    if (resizeWindow) {
      win.setBounds(next, false);
    }
    positionMirrorTopbarWindow(win, state);
    positionMirrorNavbarWindow(win, state);
    const finalBounds = resizeWindow ? next : win.getBounds();
    if (typeof win.setAspectRatio === 'function') {
      win.setAspectRatio(finalBounds.width / Math.max(1, finalBounds.height));
    }
  } finally {
    setTimeout(() => {
      state.syncingBounds = false;
    }, 60);
  }
  return { width: next.width, height: next.height };
}

function stopMirrorHoverWatch(state) {
  if (!state) return;
  if (state.hoverTimer) {
    clearInterval(state.hoverTimer);
    state.hoverTimer = null;
  }
}

function startMirrorHoverWatch(win, state) {
  if (!win || win.isDestroyed() || !state) return;
  if (!state.watchTopbar && !state.watchNavbar) {
    stopMirrorHoverWatch(state);
    if (state.lastInTop || state.lastInBottom || state.lastInside) {
      state.lastInTop = false;
      state.lastInBottom = false;
      state.lastInside = false;
      if (!win.isDestroyed()) {
        win.webContents.send('mirror-hover-zone', { inTop: false, inBottom: false, inside: false });
      }
    }
    return;
  }
  if (state.hoverTimer) return;
  state.hoverTimer = setInterval(() => {
    if (!win || win.isDestroyed()) {
      stopMirrorHoverWatch(state);
      return;
    }
    let inTop = false;
    let inBottom = false;
    let inside = false;
    if (state.isTopbarDragging) {
      inTop = true;
      inBottom = false;
      inside = true;
    } else if (state.isResizing || state.isMoving || state.isCanvasDragging) {
      return;
    } else if (win.isVisible() && !win.isMinimized()) {
      const CORNER_GUARD_PX = 20;
      const TOP_RESIZE_INSET_PX = 4;
      const pt = screen.getCursorScreenPoint();
      const b = win.getBounds();
      const wa = screen.getDisplayMatching(b).workArea;
      const isMaxOrFull = win.isMaximized() || win.isFullScreen();
      const stageTop = b.y + (state.expandedTopPx || 0);
      const stageBottom = b.y + b.height - (state.expandedBottomPx || 0);
      const inX = pt.x >= b.x && pt.x <= b.x + b.width;
      const inInnerX = pt.x >= b.x + CORNER_GUARD_PX && pt.x <= b.x + b.width - CORNER_GUARD_PX;
      let inTopbarWin = false;
      if (state.topbarExpanded && state.topbarWin && !state.topbarWin.isDestroyed() && state.topbarWin.isVisible()) {
        const tb = state.topbarWin.getBounds();
        inTopbarWin = pt.x >= tb.x && pt.x <= tb.x + tb.width && pt.y >= tb.y && pt.y <= tb.y + tb.height;
      }
      let inNavbarWin = false;
      if (state.navbarExpanded && state.navbarWin && !state.navbarWin.isDestroyed() && state.navbarWin.isVisible()) {
        const nb = state.navbarWin.getBounds();
        inNavbarWin = pt.x >= nb.x && pt.x <= nb.x + nb.width && pt.y >= nb.y && pt.y <= nb.y + nb.height;
      }
      // Match outer bar bands AND a tight inner rim with strict positive hysteresis (keepDepth > innerDepth) to eliminate flicker
      const outerTopMinY = Math.max(wa.y, stageTop - MIRROR_TOPBAR_HEIGHT);
      const inOuterTopBarZone = !isMaxOrFull && stageTop > wa.y + 4 && inX && pt.y >= outerTopMinY && pt.y < stageTop;
      const outerBotMaxY = Math.min(wa.y + wa.height, stageBottom + MIRROR_NAVBAR_HEIGHT);
      const inOuterBottomBarZone = !isMaxOrFull && stageBottom < wa.y + wa.height - 4 && inX && pt.y > stageBottom && pt.y <= outerBotMaxY;
      const topInnerDepth = (isMaxOrFull || stageTop <= wa.y + 8) ? 14 : 10;
      const botInnerDepth = (isMaxOrFull || stageBottom >= wa.y + wa.height - 8) ? 14 : 10;
      const topKeepDepth = Math.max(topInnerDepth + 8, 18);
      const botKeepDepth = Math.max(botInnerDepth + 8, 18);
      const inMirrorTopEdge = (state.topbarExpanded || (state.expandedTopPx || 0) > 0)
        ? (inX && pt.y >= b.y && pt.y <= stageTop + topKeepDepth)
        : (inInnerX && pt.y >= stageTop + TOP_RESIZE_INSET_PX && pt.y <= stageTop + topInnerDepth);
      const inMirrorBottomEdge = (state.navbarExpanded || (state.expandedBottomPx || 0) > 0)
        ? (inX && pt.y >= stageBottom - botKeepDepth && pt.y <= b.y + b.height)
        : (inInnerX && pt.y >= stageBottom - botInnerDepth && pt.y <= stageBottom - TOP_RESIZE_INSET_PX);
      inTop = state.watchTopbar && (inTopbarWin || inOuterTopBarZone || inMirrorTopEdge);
      inBottom = state.watchNavbar && (inNavbarWin || inOuterBottomBarZone || inMirrorBottomEdge);
      inside =
        (inX && pt.y >= b.y && pt.y <= b.y + b.height) ||
        inTopbarWin ||
        inNavbarWin ||
        (state.watchTopbar && inOuterTopBarZone) ||
        (state.watchNavbar && inOuterBottomBarZone);
    }
    if (inTop !== state.lastInTop || inBottom !== state.lastInBottom || inside !== state.lastInside) {
      state.lastInTop = inTop;
      state.lastInBottom = inBottom;
      state.lastInside = inside;
      win.webContents.send('mirror-hover-zone', { inTop, inBottom, inside });
    }
  }, 40);
}

const vivoesAuthServer = new VivoEsAuthServer();
const vivoesBridge = new VivoEsBridge('http://127.0.0.1:9197/', { authServer: vivoesAuthServer });
const serviceManager = new VivoEsServiceManager();

function crc32Bytes(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32Bytes(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createTrayIconPngBuffer() {
  const size = 32;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const rowOff = y * (size * 4 + 1);
    raw[rowOff] = 0; // filter None
    for (let x = 0; x < size; x += 1) {
      const px = rowOff + 1 + x * 4;
      const r = 7;
      const dx = x < r ? r - x : x > size - 1 - r ? x - (size - 1 - r) : 0;
      const dy = y < r ? r - y : y > size - 1 - r ? y - (size - 1 - r) : 0;
      const inside = dx * dx + dy * dy <= r * r + 0.5;
      if (!inside) {
        raw[px] = 0; raw[px + 1] = 0; raw[px + 2] = 0; raw[px + 3] = 0;
        continue;
      }
      // White stylized 'V' inside Material You blue rounded square
      const cx = x + 0.5;
      const cy = y + 0.5;
      const leftSlope = Math.abs(cx - (8.5 + (cy - 9.0) * 0.47));
      const rightSlope = Math.abs(cx - (23.5 - (cy - 9.0) * 0.47));
      const isV = cy >= 8.5 && cy <= 24.0 && (leftSlope < 2.15 || rightSlope < 2.15);
      if (isV) {
        raw[px] = 255; raw[px + 1] = 255; raw[px + 2] = 255; raw[px + 3] = 255;
      } else {
        raw[px] = 59; raw[px + 1] = 130; raw[px + 2] = 246; raw[px + 3] = 255;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', zlib.deflateSync(raw)),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function resolveAppIconPath() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'icon.ico') : '',
    path.join(__dirname, '..', 'assets', 'icon.ico'),
    path.join(__dirname, '..', 'public', 'icon.png'),
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch (_) {}
  }
  return '';
}

function createTrayIconImage() {
  if (trayIconCache) return trayIconCache;
  const iconPath = resolveAppIconPath();
  if (iconPath) {
    try {
      const img = nativeImage.createFromPath(iconPath);
      if (img && !img.isEmpty()) {
        trayIconCache = img;
        return img;
      }
    } catch (_) {}
  }
  trayIconCache = nativeImage.createFromBuffer(createTrayIconPngBuffer());
  return trayIconCache;
}

function resolveInitialMainWindowBounds(prefs, workArea) {
  const waW = Math.max(1000, Number(workArea && workArea.width) || 1440);
  const waH = Math.max(680, Number(workArea && workArea.height) || 960);
  const defaultWidth = Math.min(1320, Math.max(1000, waW - 40));
  const defaultHeight = Math.min(960, Math.max(760, waH - 24));
  const savedW = Number(prefs && prefs.mainWindowWidth);
  const savedH = Number(prefs && prefs.mainWindowHeight);
  const width = Number.isFinite(savedW) && savedW >= 1000
    ? Math.max(1000, Math.min(waW, Math.round(savedW)))
    : defaultWidth;
  const height = Number.isFinite(savedH) && savedH >= 680
    ? Math.max(680, Math.min(waH, Math.round(savedH)))
    : defaultHeight;
  return {
    width,
    height,
    maximized: Boolean(prefs && prefs.mainWindowMaximized),
  };
}

function captureMainWindowSize(win) {
  if (!win || win.isDestroyed()) return;
  try {
    if (win.isVisible() && !win.isMinimized()) {
      lastMainMaximized = Boolean(win.isMaximized());
    }
    const raw = (typeof win.getNormalBounds === 'function' ? win.getNormalBounds() : win.getBounds()) || null;
    if (raw && Number.isFinite(Number(raw.width)) && Number.isFinite(Number(raw.height))) {
      const w = Math.round(Number(raw.width));
      const h = Math.round(Number(raw.height));
      if (w >= 1000 && h >= 680) {
        lastNormalMainBounds = { width: w, height: h };
      }
    }
  } catch (_) {}
}

function persistMainWindowSize(win) {
  captureMainWindowSize(win);
  if (!runtime || !runtime.appPrefs) return;
  const patch = { mainWindowMaximized: Boolean(lastMainMaximized) };
  if (lastNormalMainBounds && lastNormalMainBounds.width >= 1000 && lastNormalMainBounds.height >= 680) {
    patch.mainWindowWidth = lastNormalMainBounds.width;
    patch.mainWindowHeight = lastNormalMainBounds.height;
  }
  try {
    currentAppPrefs = runtime.appPrefs.update(patch);
  } catch (_) {}
}

function createMainWindow(port, { showImmediately = false } = {}) {
  const workArea = (() => {
    try {
      return screen.getPrimaryDisplay().workArea;
    } catch (_) {
      return { width: 1440, height: 960 };
    }
  })();
  const initBounds = resolveInitialMainWindowBounds(currentAppPrefs, workArea);
  lastNormalMainBounds = { width: initBounds.width, height: initBounds.height };
  lastMainMaximized = initBounds.maximized;
  pendingRestoreMaximize = initBounds.maximized;

  const appIcon = createTrayIconImage();
  const win = new BrowserWindow({
    width: initBounds.width,
    height: initBounds.height,
    center: true,
    minWidth: 1000,
    minHeight: 680,
    show: false,
    frame: false,
    autoHideMenuBar: true,
    backgroundColor: '#111318',
    icon: appIcon && !appIcon.isEmpty() ? appIcon : undefined,
    title: 'vivo 轻连 · 跨端互联',
    webPreferences: {
      preload: path.join(__dirname, 'main-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });
  mainWindow = win;
  if (currentAppPrefs && currentAppPrefs.mainWindowAlwaysOnTop) {
    applyMainWindowAlwaysOnTop(win, true);
  }

  const launchedMinimized = !showImmediately && process.argv.includes('--autostart-minimized');
  const revealMainWin = () => {
    if (win && !win.isDestroyed()) {
      if (!win.isVisible()) win.show();
      if (pendingRestoreMaximize && !win.isMaximized()) {
        pendingRestoreMaximize = false;
        win.maximize();
      }
      if (showImmediately) {
        if (typeof win.moveTop === 'function') win.moveTop();
        win.focus();
      }
    }
  };
  if (launchedMinimized) {
    try {
      ensureAppTray();
    } catch (err) {
      console.warn('[main] create tray for silent startup failed:', err && err.message ? err.message : err);
      win.once('ready-to-show', revealMainWin);
      setTimeout(revealMainWin, 1500);
    }
  } else {
    win.once('ready-to-show', revealMainWin);
    setTimeout(revealMainWin, showImmediately ? 800 : 1500);
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (EXTERNAL_URL_SCHEMES.test(String(url || ''))) {
      shell.openExternal(String(url)).catch(() => {});
    }
    return { action: 'deny' };
  });
  win.on('resize', () => captureMainWindowSize(win));
  win.on('maximize', () => {
    lastMainMaximized = true;
    if (win && !win.isDestroyed()) win.webContents.send('win-maximized', true);
  });
  win.on('unmaximize', () => {
    lastMainMaximized = false;
    captureMainWindowSize(win);
    if (win && !win.isDestroyed()) win.webContents.send('win-maximized', false);
  });

  win.loadURL(`http://127.0.0.1:${port}/`);
  try {
    ensureAppTray();
  } catch (err) {
    console.warn('[main] create resident tray failed:', err && err.message ? err.message : err);
  }
  createRelayPopupWindow(port);
  win.on('close', (event) => {
    persistMainWindowSize(win);
    if (!isQuitting && currentAppPrefs && currentAppPrefs.closeBehavior === 'minimize') {
      event.preventDefault();
      hideMainWindowToTray(win);
    }
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
    if (relayPopupWindow && !relayPopupWindow.isDestroyed()) {
      relayPopupWindow.destroy();
      relayPopupWindow = null;
    }
    if (!isQuitting) {
      app.quit();
    }
  });
  return win;
}

function showMainWindowFromTray() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    if (pendingRestoreMaximize && !mainWindow.isMaximized()) {
      pendingRestoreMaximize = false;
      mainWindow.maximize();
    }
    if (typeof mainWindow.moveTop === 'function') mainWindow.moveTop();
    mainWindow.focus();
    return;
  }
  if (!isQuitting && runtime && serverPort) {
    createMainWindow(serverPort, { showImmediately: true });
  }
}

function rebuildTrayMenu() {
  if (!appTray || appTray.isDestroyed()) return;
  const lines = (lastTraySummary && Array.isArray(lastTraySummary.lines) && lastTraySummary.lines.length)
    ? lastTraySummary.lines
    : ['暂无已连接设备'];
  const statusItems = lines.slice(0, 6).map((line) => ({
    label: String(line || ''),
    enabled: false,
  }));
  appTray.setToolTip(String((lastTraySummary && lastTraySummary.tooltip) || 'vivo 轻连 · 跨端互联').slice(0, 127));
  appTray.setContextMenu(
    Menu.buildFromTemplate([
      ...statusItems,
      { type: 'separator' },
      { label: '打开主面板', click: () => showMainWindowFromTray() },
      { type: 'separator' },
      { label: '退出 vivo 轻连', click: () => app.quit() },
    ])
  );
}

function updateTraySummary(summary) {
  if (!summary || typeof summary !== 'object') return;
  lastTraySummary = {
    tooltip: String(summary.tooltip || 'vivo 轻连 · 跨端互联').slice(0, 127),
    lines: Array.isArray(summary.lines) && summary.lines.length ? summary.lines : ['暂无已连接设备'],
  };
  rebuildTrayMenu();
}

function showDesktopNotification(alert) {
  if (!alert || typeof alert !== 'object') return;
  if (typeof Notification !== 'function' || !Notification.isSupported()) return;
  try {
    const icon = createTrayIconImage();
    const n = new Notification({
      title: String(alert.title || 'vivo 轻连'),
      body: String(alert.body || ''),
      icon: icon && !icon.isEmpty() ? icon : undefined,
      silent: false,
    });
    n.on('click', () => {
      showMainWindowFromTray();
      if (alert.kind === 'calendar-reminder' && mainWindow && !mainWindow.isDestroyed()) {
        try {
          mainWindow.webContents.send('app-navigate', 'calendar');
        } catch (_) {}
      }
    });
    n.show();
  } catch (err) {
    console.warn('[main] desktop notification failed:', err && err.message ? err.message : err);
  }
}

function ensureAppTray() {
  if (appTray && !appTray.isDestroyed()) return appTray;
  const icon = createTrayIconImage();
  const tray = new Tray(icon);
  tray.on('click', () => showMainWindowFromTray());
  tray.on('double-click', () => showMainWindowFromTray());
  appTray = tray;
  rebuildTrayMenu();
  return tray;
}

function hideMainWindowToTray(win) {
  if (!win || win.isDestroyed()) return;
  try {
    ensureAppTray();
  } catch (err) {
    console.warn('[main] create tray failed, falling back to minimize:', err && err.message ? err.message : err);
    win.minimize();
    return;
  }
  win.hide();
}

function applyAutoLaunchSettings(prefs) {
  const enabled = Boolean(prefs && prefs.autoLaunch);
  const minimized = Boolean(prefs && prefs.autoLaunchMinimized);
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    return { ok: false, supported: false, error: '当前操作系统不支持应用内开机自启设置' };
  }
  const baseArgs = app.isPackaged ? [] : [path.resolve(__dirname, '..')];
  const launchArgs = minimized ? [...baseArgs, '--autostart-minimized'] : baseArgs;
  app.setLoginItemSettings({
    openAtLogin: enabled,
    openAsHidden: minimized,
    path: process.execPath,
    args: launchArgs,
  });
  return { ok: true, supported: true, openAtLogin: enabled, minimized };
}

app.on('second-instance', () => {
  showMainWindowFromTray();
});

function openMirrorWindow({
  slot = 'phone',
  parentSlot = '',
  isSubWindow = false,
  deviceType = '',
  url = '/mirror.html?slot=phone',
  title = 'vivo 投屏',
} = {}) {
  const effectiveSlot = String(slot || '').trim() || 'phone';
  const existing = mirrorWindows.get(effectiveSlot);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return existing;
  }

  const isPad = !isSubWindow && (String(deviceType || '').toLowerCase() === 'pad' || /^pad/i.test(effectiveSlot));
  const cascade = (mirrorWindows.size % 5) * 32;
  const pinnedOnTop = Boolean(currentAppPrefs && currentAppPrefs.mirrorAlwaysOnTop);
  const demoModeActive = Boolean(currentAppPrefs && currentAppPrefs.demoMode);
  const effectiveTitle = demoModeActive
    ? (isPad ? '演示平板 · 投屏' : '演示手机 · 投屏')
    : title;
  let initW = isPad ? 780 : 420;
  let initH = isPad ? 560 : 860;
  let initX = (isPad ? 540 : 100) + cascade;
  let initY = 80 + cascade;

  if (isSubWindow && parentSlot) {
    const parentWin = mirrorWindows.get(parentSlot);
    if (parentWin && !parentWin.isDestroyed()) {
      const pb = parentWin.getBounds();
      const wa = screen.getDisplayMatching(pb).workArea;
      const subCount = Array.from(mirrorWindows.keys()).filter((k) => k.startsWith(`${parentSlot}::app::`)).length;
      initW = Math.min(pb.width, 460);
      initH = pb.height;
      initX = pb.x + pb.width + 8 + (subCount * (initW + 8));
      initY = pb.y;
      if (initX + initW > wa.x + wa.width) {
        initX = Math.max(wa.x, wa.x + wa.width - initW - (subCount % 3) * 24);
      }
      initY = Math.max(wa.y, Math.min(wa.y + wa.height - initH, initY));
    }
  }

  const mirrorIcon = createTrayIconImage();
  const win = new BrowserWindow({
    width: initW,
    height: initH,
    x: initX,
    y: initY,
    minWidth: 240,
    minHeight: 240,
    frame: false,
    hasShadow: true,
    alwaysOnTop: pinnedOnTop,
    autoHideMenuBar: true,
    backgroundColor: '#090d16',
    icon: mirrorIcon && !mirrorIcon.isEmpty() ? mirrorIcon : undefined,
    title: effectiveTitle,
    webPreferences: {
      preload: path.join(__dirname, 'mirror-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (typeof win.removeMenu === 'function') {
    win.removeMenu();
  }
  if (pinnedOnTop) {
    win.setAlwaysOnTop(true, 'floating');
  }

  const mState = {
    isPad,
    contentRatio: isPad ? 16 / 10 : 9 / 20,
    chromeHeight: 82,
    lastPortraitLong: isPad ? 760 : 820,
    lastLandscapeLong: isPad ? 860 : 820,
    watchTopbar: false,
    watchNavbar: false,
    hoverTimer: null,
    lastInTop: false,
    lastInBottom: false,
    lastInside: false,
    expandedTopPx: 0,
    expandedBottomPx: 0,
    topClampShiftPx: 0,
    bottomClampShiftPx: 0,
    savedStageH: 0,
    topbarWin: null,
    topbarExpanded: false,
    topbarHideTimer: null,
    navbarWin: null,
    navbarExpanded: false,
    navbarHideTimer: null,
    lastTopbarState: null,
    isResizing: false,
    resizeEndTimer: null,
    isMoving: false,
    moveEndTimer: null,
    isTopbarDragging: false,
    topbarDragTimer: null,
    topbarDragOrigin: null,
    isCanvasDragging: false,
    lastInteractingSent: false,
    syncingBounds: false,
    resizeSnapTimer: null,
  };
  mirrorWindowStates.set(win, mState);
  if (typeof win.setAspectRatio === 'function') {
    win.setAspectRatio(initW / initH);
  }

  const markResizing = () => {
    if (mState.syncingBounds || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
    mState.isResizing = true;
    setMirrorTopbarVisible(win, mState, false, { immediate: true });
    setMirrorNavbarVisible(win, mState, false, { immediate: true });
    notifyMirrorInteracting(win, mState, 'resize');
    if (mState.resizeEndTimer) clearTimeout(mState.resizeEndTimer);
    mState.resizeEndTimer = setTimeout(() => {
      mState.resizeEndTimer = null;
      mState.isResizing = false;
      notifyMirrorInteracting(win, mState, 'resize-end');
    }, 220);
  };

  const markMoving = () => {
    if (mState.syncingBounds || mState.isTopbarDragging || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
    mState.isMoving = true;
    setMirrorTopbarVisible(win, mState, false, { immediate: true });
    setMirrorNavbarVisible(win, mState, false, { immediate: true });
    notifyMirrorInteracting(win, mState, 'move');
    if (mState.moveEndTimer) clearTimeout(mState.moveEndTimer);
    mState.moveEndTimer = setTimeout(() => {
      mState.moveEndTimer = null;
      mState.isMoving = false;
      notifyMirrorInteracting(win, mState, 'move-end');
    }, 220);
  };

  const notifyMaximized = () => {
    if (win.isDestroyed()) return;
    try {
      win.webContents.send('mirror-window-maximized', win.isMaximized() || win.isFullScreen());
    } catch (_) {}
  };

  win.on('will-resize', markResizing);
  win.on('resize', markResizing);
  win.on('will-move', markMoving);
  win.on('move', markMoving);
  win.on('moved', () => {
    if (mState.moveEndTimer) {
      clearTimeout(mState.moveEndTimer);
      mState.moveEndTimer = null;
    }
    mState.isMoving = false;
    notifyMirrorInteracting(win, mState, 'moved');
    if (!mState.syncingBounds) {
      mState.topClampShiftPx = 0;
      mState.bottomClampShiftPx = 0;
      if (mState.topbarWin && !mState.topbarWin.isDestroyed() && mState.topbarWin.isVisible()) {
        positionMirrorTopbarWindow(win, mState);
      }
      if (mState.navbarWin && !mState.navbarWin.isDestroyed() && mState.navbarWin.isVisible()) {
        positionMirrorNavbarWindow(win, mState);
      }
    }
  });
  win.on('minimize', () => {
    setMirrorTopbarVisible(win, mState, false, { immediate: true });
    setMirrorNavbarVisible(win, mState, false, { immediate: true });
  });
  win.on('hide', () => {
    setMirrorTopbarVisible(win, mState, false, { immediate: true });
    setMirrorNavbarVisible(win, mState, false, { immediate: true });
  });
  win.on('maximize', () => {
    setMirrorTopbarVisible(win, mState, false, { immediate: true });
    setMirrorNavbarVisible(win, mState, false, { immediate: true });
    notifyMaximized();
  });
  win.on('unmaximize', notifyMaximized);
  win.on('enter-full-screen', () => {
    if (typeof win.setAspectRatio === 'function') win.setAspectRatio(0);
    setMirrorTopbarVisible(win, mState, false, { immediate: true });
    setMirrorNavbarVisible(win, mState, false, { immediate: true });
    notifyMaximized();
  });
  win.on('leave-full-screen', () => {
    if (!win.isDestroyed() && typeof win.setAspectRatio === 'function') {
      const b = win.getBounds();
      if (b && b.height > 0) win.setAspectRatio(b.width / b.height);
    }
    notifyMaximized();
  });

  win.on('resized', () => {
    if (mState.topbarWin && !mState.topbarWin.isDestroyed() && mState.topbarWin.isVisible()) {
      positionMirrorTopbarWindow(win, mState);
    }
    if (mState.navbarWin && !mState.navbarWin.isDestroyed() && mState.navbarWin.isVisible()) {
      positionMirrorNavbarWindow(win, mState);
    }
    if (mState.syncingBounds || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
    mState.savedStageH = 0;
    mState.topClampShiftPx = 0;
    mState.bottomClampShiftPx = 0;
    if (mState.resizeSnapTimer) clearTimeout(mState.resizeSnapTimer);
    mState.resizeSnapTimer = setTimeout(() => {
      mState.resizeSnapTimer = null;
      if (mState.syncingBounds || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
      const b = win.getBounds();
      const wa = screen.getDisplayMatching(b).workArea;
      const effectiveChromeHeight = (mState.chromeHeight || 0) + (mState.expandedTopPx || 0) + (mState.expandedBottomPx || 0);
      const stageH = Math.max(200, b.height - effectiveChromeHeight);
      const exactW = Math.round(stageH * mState.contentRatio);
      const isLandscape = mState.contentRatio > 1.05;
      const chosenLong = Math.max(exactW, stageH);
      if (isLandscape) mState.lastLandscapeLong = Math.max(320, chosenLong);
      else mState.lastPortraitLong = Math.max(320, chosenLong);
      if (Math.abs(b.width - exactW) > 2) {
        const clamped = computeMirrorTargetBounds({
          currentBounds: b,
          workArea: wa,
          contentRatio: mState.contentRatio,
          chromeHeight: effectiveChromeHeight,
          preferredLongSide: chosenLong,
        });
        mState.syncingBounds = true;
        try {
          if (typeof win.setAspectRatio === 'function') win.setAspectRatio(0);
          win.setBounds(clamped, false);
          if (typeof win.setAspectRatio === 'function') {
            win.setAspectRatio(clamped.width / Math.max(1, clamped.height));
          }
        } finally {
          setTimeout(() => {
            mState.syncingBounds = false;
          }, 60);
        }
      } else if (typeof win.setAspectRatio === 'function') {
        win.setAspectRatio(b.width / Math.max(1, b.height));
      }
    }, 40);
  });

  mirrorWindows.set(effectiveSlot, win);
  win.on('closed', () => {
    stopDetachedTopbarDrag(win, mState);
    if (mState.resizeEndTimer) {
      clearTimeout(mState.resizeEndTimer);
      mState.resizeEndTimer = null;
    }
    if (mState.moveEndTimer) {
      clearTimeout(mState.moveEndTimer);
      mState.moveEndTimer = null;
    }
    destroyMirrorTopbarWindow(mState);
    destroyMirrorNavbarWindow(mState);
    stopMirrorHoverWatch(mState);
    if (mState.resizeSnapTimer) {
      clearTimeout(mState.resizeSnapTimer);
      mState.resizeSnapTimer = null;
    }
    mirrorWindowStates.delete(win);
    if (mirrorWindows.get(effectiveSlot) === win) {
      mirrorWindows.delete(effectiveSlot);
    }
    if (runtime && runtime.webMirror) {
      runtime.webMirror.stop(effectiveSlot);
    }
  });
  win.loadURL(`http://127.0.0.1:${serverPort}${url}`);
  return win;
}

function openNoteEditorWindow({ guid = '', title = '' } = {}) {
  const key = String(guid || '').trim() || `new-${Date.now()}`;
  const existing = noteWindows.get(key);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return existing;
  }

  const cascade = (noteWindows.size % 5) * 28;
  const noteIcon = createTrayIconImage();
  const win = new BrowserWindow({
    width: 920,
    height: 740,
    minWidth: 640,
    minHeight: 500,
    x: 120 + cascade,
    y: 80 + cascade,
    autoHideMenuBar: true,
    backgroundColor: '#111318',
    icon: noteIcon && !noteIcon.isEmpty() ? noteIcon : undefined,
    title: title ? `${title} - 原子笔记` : '原子笔记',
    webPreferences: {
      preload: path.join(__dirname, 'main-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  noteWindows.set(key, win);
  win.on('closed', () => {
    if (noteWindows.get(key) === win) {
      noteWindows.delete(key);
    }
  });
  win.loadURL(`http://127.0.0.1:${serverPort}/?mode=note-window&guid=${encodeURIComponent(String(guid || ''))}`);
  return win;
}

function computeAiAssistantWindowBounds(mainWin, {
  preferredWidth = 440,
  minWidth = 360,
  preferredHeight = 780,
  minHeight = 560,
  gap = 10,
} = {}) {
  const clamp = (val, lo, hi) => Math.max(lo, Math.min(hi, val));
  if (mainWin && !mainWin.isDestroyed()) {
    const mb = mainWin.getBounds();
    const disp = screen.getDisplayMatching(mb);
    const wa = disp.workArea;
    const height = Math.max(minHeight, Math.min(mb.height || preferredHeight, wa.height));
    const y = clamp(mb.y, wa.y, wa.y + wa.height - height);
    const rightSpace = (wa.x + wa.width) - (mb.x + mb.width) - gap;
    const isMaxOrFull = mainWin.isMaximized() || mainWin.isFullScreen();

    // 1. Enough space directly on the right side of main window
    if (rightSpace >= preferredWidth) {
      return { x: mb.x + mb.width + gap, y, width: preferredWidth, height, shiftMainX: null };
    }
    // 2. Shift main window left so both fit side-by-side at preferred width
    if (!isMaxOrFull && wa.width >= mb.width + preferredWidth + gap) {
      const shiftMainX = Math.max(wa.x, wa.x + wa.width - preferredWidth - gap - mb.width);
      return { x: shiftMainX + mb.width + gap, y, width: preferredWidth, height, shiftMainX };
    }
    // 3. Shift main window to left edge and fit AI at >= minWidth on the right
    if (!isMaxOrFull && wa.width >= mb.width + minWidth + gap) {
      const width = Math.min(preferredWidth, wa.width - mb.width - gap);
      return { x: wa.x + mb.width + gap, y, width, height, shiftMainX: wa.x };
    }
    // 4. Right space fits >= minWidth without moving main window
    if (rightSpace >= minWidth) {
      return { x: mb.x + mb.width + gap, y, width: rightSpace, height, shiftMainX: null };
    }
    // 5. Place on another monitor to the right if available
    const allDisplays = screen.getAllDisplays();
    const rightDisplays = allDisplays
      .filter((d) => d && d.workArea && d.workArea.x >= wa.x + wa.width - 10)
      .sort((a, b) => a.workArea.x - b.workArea.x);
    if (rightDisplays.length > 0) {
      const rwa = rightDisplays[0].workArea;
      const rh = Math.max(minHeight, Math.min(height, rwa.height));
      return {
        x: rwa.x + gap,
        y: clamp(mb.y, rwa.y, rwa.y + rwa.height - rh),
        width: Math.min(preferredWidth, Math.max(minWidth, rwa.width - gap * 2)),
        height: rh,
        shiftMainX: null,
      };
    }
    // 6. Fit on the left side without overlap if available
    const leftSpace = mb.x - wa.x - gap;
    if (leftSpace >= minWidth) {
      const width = Math.min(preferredWidth, leftSpace);
      return { x: mb.x - gap - width, y, width, height, shiftMainX: null };
    }
    // 7. Single-screen maximized fallback: dock right edge
    const width = Math.min(preferredWidth, wa.width);
    return { x: wa.x + wa.width - width, y, width, height, shiftMainX: null };
  }

  const pwa = screen.getPrimaryDisplay().workArea;
  const width = Math.min(preferredWidth, pwa.width);
  const height = Math.max(minHeight, Math.min(preferredHeight, pwa.height));
  return {
    x: pwa.x + pwa.width - width - gap,
    y: pwa.y + Math.max(0, Math.round((pwa.height - height) / 2)),
    width,
    height,
    shiftMainX: null,
  };
}

function openAiAssistantWindow() {
  if (aiAssistantWindow && !aiAssistantWindow.isDestroyed()) {
    if (aiAssistantWindow.isMinimized()) aiAssistantWindow.restore();
    aiAssistantWindow.show();
    aiAssistantWindow.focus();
    return aiAssistantWindow;
  }
  const placement = computeAiAssistantWindowBounds(mainWindow);
  if (placement.shiftMainX !== null && mainWindow && !mainWindow.isDestroyed()) {
    const mb = mainWindow.getBounds();
    mainWindow.setBounds({ x: placement.shiftMainX, y: mb.y, width: mb.width, height: mb.height });
  }
  const aiIcon = createTrayIconImage();
  const win = new BrowserWindow({
    x: placement.x,
    y: placement.y,
    width: placement.width,
    height: placement.height,
    minWidth: 360,
    minHeight: 560,
    frame: false,
    hasShadow: true,
    autoHideMenuBar: true,
    backgroundColor: '#111318',
    icon: aiIcon && !aiIcon.isEmpty() ? aiIcon : undefined,
    title: 'AI 助手 · vivo 轻连',
    webPreferences: {
      preload: path.join(__dirname, 'main-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  aiAssistantWindow = win;
  win.on('closed', () => {
    if (aiAssistantWindow === win) {
      aiAssistantWindow = null;
    }
  });
  win.loadURL(`http://127.0.0.1:${serverPort}/ai-assistant.html`);
  return win;
}

function openCameraPreviewWindow() {
  if (cameraPreviewWindow && !cameraPreviewWindow.isDestroyed()) {
    if (cameraPreviewWindow.isMinimized()) cameraPreviewWindow.restore();
    cameraPreviewWindow.show();
    cameraPreviewWindow.focus();
    return cameraPreviewWindow;
  }
  const width = 780;
  const height = 540;
  const disp = (mainWindow && !mainWindow.isDestroyed())
    ? screen.getDisplayMatching(mainWindow.getBounds())
    : screen.getPrimaryDisplay();
  const wa = disp.workArea;
  const x = wa.x + Math.max(0, Math.round((wa.width - width) / 2));
  const y = wa.y + Math.max(0, Math.round((wa.height - height) / 2));
  const camIcon = createTrayIconImage();
  const win = new BrowserWindow({
    x,
    y,
    width,
    height,
    minWidth: 460,
    minHeight: 340,
    frame: false,
    hasShadow: true,
    autoHideMenuBar: true,
    backgroundColor: '#111318',
    icon: camIcon && !camIcon.isEmpty() ? camIcon : undefined,
    title: '本地画面预览与调用状态 · vivo 轻连',
    webPreferences: {
      preload: path.join(__dirname, 'main-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  cameraPreviewWindow = win;
  win.on('maximize', () => {
    if (!win.isDestroyed()) win.webContents.send('win-maximized', true);
  });
  win.on('unmaximize', () => {
    if (!win.isDestroyed()) win.webContents.send('win-maximized', false);
  });
  win.on('closed', () => {
    if (cameraPreviewWindow === win) {
      cameraPreviewWindow = null;
    }
  });
  win.loadURL(`http://127.0.0.1:${serverPort}/camera-preview.html`);
  return win;
}

function closeMirrorWindow(slot = 'all') {
  const targets = slot && slot !== 'all' ? [slot] : Array.from(mirrorWindows.keys());
  for (const s of targets) {
    const win = mirrorWindows.get(s);
    if (win && !win.isDestroyed()) {
      win.close();
    }
    mirrorWindows.delete(s);
  }
}

function getFocusedMirrorSlot() {
  try {
    const focused = BrowserWindow.getFocusedWindow();
    if (!focused || focused.isDestroyed()) return '';
    const directMirror = topbarToMirrorWin.get(focused) || navbarToMirrorWin.get(focused) || focused;
    for (const [slot, win] of mirrorWindows.entries()) {
      if (win && !win.isDestroyed() && win === directMirror) {
        return slot;
      }
    }
  } catch (_) {}
  return '';
}

function dispatchMirrorStylusAction(slot, payload) {
  const win = mirrorWindows.get(slot);
  if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) {
    return false;
  }
  try {
    win.webContents.send('mirror-stylus-action', payload || {});
    return true;
  } catch (_) {
    return false;
  }
}

function stopStylusOverlayWindow() {
  if (stylusOverlayCursorTimer) {
    clearInterval(stylusOverlayCursorTimer);
    stylusOverlayCursorTimer = null;
  }
  if (stylusOverlayWindow && !stylusOverlayWindow.isDestroyed()) {
    stylusOverlayWindow.destroy();
  }
  stylusOverlayWindow = null;
  stylusOverlayBoundsMode = '';
}

function syncStylusOverlayWindow(overlayState) {
  const st = overlayState && typeof overlayState === 'object' ? overlayState : {};
  stylusOverlayLastState = { ...stylusOverlayLastState, ...st };
  const needPointer = Boolean(stylusOverlayLastState.mode && stylusOverlayLastState.mode !== 'off');
  const needWin = needPointer || Boolean(stylusOverlayLastState.timerRunning);
  if (!needWin) {
    stopStylusOverlayWindow();
    return;
  }
  try {
    const disp = screen.getPrimaryDisplay();
    const bounds = (disp && disp.bounds) || { x: 0, y: 0, width: 1920, height: 1080 };
    if (st.recenter || !stylusImuCursor) {
      stylusImuCursor = { x: Math.round(bounds.width / 2), y: Math.round(bounds.height / 2) };
    }
    const desiredBoundsMode = needPointer ? 'full' : 'timer';
    if (stylusOverlayWindow && !stylusOverlayWindow.isDestroyed() && stylusOverlayBoundsMode !== desiredBoundsMode) {
      stopStylusOverlayWindow();
    }
    if (!stylusOverlayWindow || stylusOverlayWindow.isDestroyed()) {
      const winBounds = desiredBoundsMode === 'full'
        ? { x: bounds.x, y: bounds.y, width: bounds.width, height: Math.max(100, bounds.height - 1) }
        : { x: bounds.x + Math.max(0, bounds.width - 196), y: bounds.y + 16, width: 176, height: 64 };
      const ovWin = new BrowserWindow({
        ...winBounds,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        thickFrame: false,
        roundedCorners: false,
        type: 'toolbar',
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        focusable: false,
        skipTaskbar: true,
        hasShadow: false,
        alwaysOnTop: true,
        show: false,
        webPreferences: {
          preload: path.join(__dirname, 'stylus-overlay-preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      stylusOverlayWindow = ovWin;
      stylusOverlayBoundsMode = desiredBoundsMode;
      try { ovWin.setIgnoreMouseEvents(true, { forward: false }); } catch (_) {}
      try { ovWin.setAlwaysOnTop(true, 'screen-saver'); } catch (_) {}
      try { ovWin.setVisibleOnAllWorkspaces(true); } catch (_) {}
      ovWin.webContents.once('did-finish-load', () => {
        if (ovWin && !ovWin.isDestroyed()) {
          ovWin.webContents.send('stylus-overlay-state', stylusOverlayLastState);
          try { ovWin.setIgnoreMouseEvents(true, { forward: false }); } catch (_) {}
          try { ovWin.showInactive(); } catch (_) {}
        }
      });
      ovWin.on('closed', () => {
        if (stylusOverlayWindow === ovWin) stylusOverlayWindow = null;
      });
      ovWin.on('closed', () => {
        if (stylusOverlayCursorTimer) {
          clearInterval(stylusOverlayCursorTimer);
          stylusOverlayCursorTimer = null;
        }
        if (stylusOverlayWindow === ovWin) stylusOverlayWindow = null;
      });
      ovWin.loadURL(`http://127.0.0.1:${serverPort}/stylus-overlay.html`);
    } else if (!stylusOverlayWindow.webContents.isDestroyed()) {
      stylusOverlayWindow.webContents.send('stylus-overlay-state', stylusOverlayLastState);
    }

    if (stylusOverlayLastState.mode && stylusOverlayLastState.mode !== 'off' && !stylusOverlayLastState.imuActive) {
      if (!stylusOverlayCursorTimer) {
        stylusOverlayCursorTimer = setInterval(() => {
          if (!stylusOverlayWindow || stylusOverlayWindow.isDestroyed() || stylusOverlayLastState.imuActive) return;
          try {
            const pt = screen.getCursorScreenPoint();
            const b = screen.getPrimaryDisplay().bounds;
            stylusOverlayWindow.webContents.send('stylus-overlay-cursor', {
              x: pt.x - b.x,
              y: pt.y - b.y,
            });
          } catch (_) {}
        }, 16);
      }
    } else if (stylusOverlayCursorTimer) {
      clearInterval(stylusOverlayCursorTimer);
      stylusOverlayCursorTimer = null;
    }
  } catch (err) {
    console.warn('[main] syncStylusOverlayWindow failed:', err && err.message ? err.message : err);
  }
}

function handleStylusImuDelta({ dx = 0, dy = 0, sensitivity = 5 } = {}) {
  if (!stylusOverlayWindow || stylusOverlayWindow.isDestroyed()) return;
  try {
    const b = screen.getPrimaryDisplay().bounds;
    if (!stylusImuCursor) {
      stylusImuCursor = { x: Math.round(b.width / 2), y: Math.round(b.height / 2) };
    }
    const scale = Math.max(0.4, Number(sensitivity || 5) * 0.45);
    stylusImuCursor.x = Math.max(0, Math.min(b.width, stylusImuCursor.x + dx * scale));
    stylusImuCursor.y = Math.max(0, Math.min(b.height, stylusImuCursor.y + dy * scale));
    stylusOverlayWindow.webContents.send('stylus-overlay-cursor', {
      x: Math.round(stylusImuCursor.x),
      y: Math.round(stylusImuCursor.y),
    });
  } catch (_) {}
}

/**
 * Open vivo passport login modal and resolve once OAuth cookie callback completes.
 * @param {BrowserWindow|null} parentWin
 * @param {VivoAccountManager} accountManager
 */
function openVivoLoginWindow(parentWin, accountManager) {
  return new Promise(async (resolve, reject) => {
    let settled = false;
    const partition = 'persist:vivo-login';
    const loginIcon = createTrayIconImage();
    const loginWin = new BrowserWindow({
      width: 480,
      height: 660,
      parent: parentWin || undefined,
      modal: Boolean(parentWin),
      autoHideMenuBar: true,
      backgroundColor: '#111827',
      icon: loginIcon && !loginIcon.isEmpty() ? loginIcon : undefined,
      title: '登录 vivo 账号',
      webPreferences: {
        partition,
        preload: path.join(__dirname, 'login-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    loginWindowRef = loginWin;

    const cleanup = () => {
      if (loginWindowRef === loginWin) loginWindowRef = null;
      ipcMain.removeListener('vivo-login-callback', onIpcCallback);
    };

    const handleCallbackValue = async (rawVal) => {
      if (settled || !rawVal) return;
      settled = true;
      cleanup();
      try {
        const pub = await accountManager.completeLogin(rawVal, {
          vivoesBridge,
          storageDir: app.getPath('appData'),
        });
        if (!loginWin.isDestroyed()) loginWin.close();
        resolve(pub);
      } catch (err) {
        if (!loginWin.isDestroyed()) loginWin.close();
        reject(err);
      }
    };

    const onIpcCallback = (event, val) => {
      if (loginWin.isDestroyed() || event.sender !== loginWin.webContents) return;
      handleCallbackValue(val);
    };

    ipcMain.on('vivo-login-callback', onIpcCallback);

    loginWin.webContents.on('did-finish-load', async () => {
      if (settled || loginWin.isDestroyed()) return;
      const url = loginWin.webContents.getURL();
      let isCallbackUrl = false;
      try {
        const u = new URL(url);
        isCallbackUrl =
          u.protocol === 'https:' &&
          u.hostname.toLowerCase() === 'psuite.vivo.com.cn' &&
          u.pathname === '/vbusiness/account/cookie/getHtml' &&
          u.searchParams.has('openid');
      } catch (_) {}
      if (isCallbackUrl) {
        try {
          const val = await loginWin.webContents.executeJavaScript(
            '(document.querySelector(\'input[type="hidden"]\') || {}).value || (document.querySelector(\'input[type="hidden"]\') && document.querySelector(\'input[type="hidden"]\').getAttribute("value")) || ""'
          );
          if (val) await handleCallbackValue(val);
        } catch (_) {
          // ignore DOM read error
        }
      }
    });

    loginWin.on('closed', () => {
      cleanup();
      if (!settled) {
        settled = true;
        reject(new Error('已取消登录'));
      }
    });

    try {
      const ses = loginWin.webContents.session;
      const cookies = await ses.cookies.get({});
      await Promise.all(
        cookies
          .filter((c) => /passport\.vivo\.com|psuite\.vivo\.com/i.test(c.domain || ''))
          .map((c) => {
            const domain = (c.domain || '').replace(/^\./, '');
            return ses.cookies.remove(`https://${domain}${c.path || '/'}`, c.name).catch(() => {});
          })
      );
    } catch (_) {
      // ignore cookie cleanup errors
    }

    loginWin.loadURL(accountManager.buildLoginUrl('dark')).catch((err) => {
      if (!settled) {
        settled = true;
        cleanup();
        if (!loginWin.isDestroyed()) loginWin.close();
        reject(new Error(`打开登录页面失败: ${(err && err.message) || err}`));
      }
    });
  });
}

function applyMainWindowAlwaysOnTop(win, enabled) {
  if (!win || win.isDestroyed()) return false;
  const flag = Boolean(enabled);
  win.setAlwaysOnTop(flag, flag ? 'floating' : 'normal');
  if (win.webContents && !win.webContents.isDestroyed()) {
    win.webContents.send('win-always-on-top', flag);
  }
  return flag;
}

ipcMain.on('win-ctl', (event, action) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  if (action === 'minimize') win.minimize();
  else if (action === 'toggle-maximize') (win.isMaximized() ? win.unmaximize() : win.maximize());
  else if (action === 'toggle-fullscreen') win.setFullScreen(!win.isFullScreen());
  else if (action === 'quit') app.quit();
  else if (action === 'close') {
    if (win === mainWindow && currentAppPrefs && currentAppPrefs.closeBehavior === 'minimize') {
      hideMainWindowToTray(win);
    } else {
      win.close();
    }
  }
});

ipcMain.handle('win-set-always-on-top', (event, enabled) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return applyMainWindowAlwaysOnTop(win, enabled);
});

ipcMain.handle('win-get-always-on-top', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return Boolean(win && !win.isDestroyed() && win.isAlwaysOnTop());
});

ipcMain.handle('win-select-directory', async (_event, { title = '选择目录', defaultPath = '' } = {}) => {
  const opts = {
    title: String(title || '选择目录'),
    properties: ['openDirectory', 'createDirectory'],
  };
  if (defaultPath) opts.defaultPath = String(defaultPath);
  const res = await dialog.showOpenDialog(mainWindow || undefined, opts);
  return res.canceled ? '' : (res.filePaths && res.filePaths[0]) || '';
});

ipcMain.handle('mirror-set-always-on-top', (event, enabled) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return false;
  const flag = Boolean(enabled);
  win.setAlwaysOnTop(flag, flag ? 'floating' : 'normal');
  const state = mirrorWindowStates.get(win);
  if (state && state.topbarWin && !state.topbarWin.isDestroyed()) {
    state.topbarWin.setAlwaysOnTop(flag, flag ? 'floating' : 'normal');
  }
  if (state && state.navbarWin && !state.navbarWin.isDestroyed()) {
    state.navbarWin.setAlwaysOnTop(flag, flag ? 'floating' : 'normal');
  }
  win.webContents.send('mirror-always-on-top', flag);
  return flag;
});

ipcMain.handle('mirror-get-always-on-top', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return Boolean(win && !win.isDestroyed() && win.isAlwaysOnTop());
});

ipcMain.handle('mirror-sync-aspect', (event, { contentWidth = 0, contentHeight = 0, chromeHeight, resizeWindow = true } = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return false;
  const state = mirrorWindowStates.get(win);
  if (!state) return false;
  const cw = Number(contentWidth) || 0;
  const ch = Number(contentHeight) || 0;
  if (cw > 0 && ch > 0) {
    state.contentRatio = Math.max(0.35, Math.min(2.8, cw / ch));
  }
  if (chromeHeight !== undefined && Number.isFinite(Number(chromeHeight))) {
    state.chromeHeight = Math.max(0, Math.min(120, Math.round(Number(chromeHeight))));
  }
  return applyMirrorAspectBounds(win, state, { resizeWindow: Boolean(resizeWindow) });
});

ipcMain.handle('mirror-adapt-orientation', (event, { mode = 'default', contentWidth = 0, contentHeight = 0 } = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return false;
  const state = mirrorWindowStates.get(win);
  const cw = Number(contentWidth) || 0;
  const ch = Number(contentHeight) || 0;
  const ratio = cw > 0 && ch > 0
    ? cw / ch
    : (mode === 'default' ? 9 / 20 : 20 / 9);
  if (state) {
    state.contentRatio = Math.max(0.35, Math.min(2.8, ratio));
    return applyMirrorAspectBounds(win, state, { resizeWindow: true });
  }
  const b = win.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const next = computeMirrorTargetBounds({
    currentBounds: b,
    workArea: wa,
    contentRatio: ratio,
    chromeHeight: 82,
    preferredLongSide: Math.max(b.width, b.height),
  });
  win.setBounds(next, false);
  return { width: next.width, height: next.height };
});

ipcMain.on('mirror-set-auto-hide-watch', (event, { topbar = false, navbar = false, keepTopExpanded = false, keepBottomExpanded = false } = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  const state = mirrorWindowStates.get(win);
  if (!state) return;
  const prevWatchTop = Boolean(state.watchTopbar);
  const prevWatchBottom = Boolean(state.watchNavbar);
  state.watchTopbar = Boolean(topbar);
  state.watchNavbar = Boolean(navbar);

  if (prevWatchTop && !state.watchTopbar) {
    setMirrorTopbarVisible(win, state, false);
    state.expandedTopPx = 0;
    state.topClampShiftPx = 0;
    state.savedStageH = 0;
  } else if (state.watchTopbar && !win.isMaximized() && !win.isFullScreen()) {
    ensureMirrorTopbarWindow(win, state);
    if (keepTopExpanded) {
      setMirrorTopbarVisible(win, state, true);
    }
  }

  if (prevWatchBottom && !state.watchNavbar) {
    setMirrorNavbarVisible(win, state, false);
    state.expandedBottomPx = 0;
    state.bottomClampShiftPx = 0;
    state.savedStageH = 0;
  } else if (state.watchNavbar && !win.isMaximized() && !win.isFullScreen()) {
    ensureMirrorNavbarWindow(win, state);
    if (keepBottomExpanded) {
      setMirrorNavbarVisible(win, state, true);
    }
  }

  startMirrorHoverWatch(win, state);
});

ipcMain.handle('mirror-set-auto-hide-expand', (event, { top = false, bottom = false } = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return { topPx: 0, bottomPx: 0, overlayFallback: false, detachedTopbar: false, detachedNavbar: false };
  const state = mirrorWindowStates.get(win);
  if (!state) return { topPx: 0, bottomPx: 0, overlayFallback: false, detachedTopbar: false, detachedNavbar: false };
  return applyMirrorOutwardExpand(win, state, { top, bottom });
});

ipcMain.on('mirror-topbar-sync', (event, payload) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  const state = mirrorWindowStates.get(win);
  if (!state) return;
  state.lastTopbarState = payload && typeof payload === 'object' ? payload : null;
  if (state.topbarWin && !state.topbarWin.isDestroyed()) {
    state.topbarWin.webContents.send('mirror-topbar-state', state.lastTopbarState);
  }
});

ipcMain.on('mirror-topbar-action', (event, action) => {
  const tbWin = BrowserWindow.fromWebContents(event.sender);
  if (!tbWin || tbWin.isDestroyed()) return;
  const win = topbarToMirrorWin.get(tbWin);
  if (!win || win.isDestroyed()) return;
  const act = String(action || '');
  if (act === 'minimize') {
    win.minimize();
    return;
  }
  if (act === 'toggle-maximize') {
    win.isMaximized() ? win.unmaximize() : win.maximize();
    return;
  }
  if (act === 'close') {
    win.close();
    return;
  }
  if (act === 'toggle-more' || act === 'toggle-app-win' || act === 'open-app-win-menu') {
    win.focus();
  }
  win.webContents.send('mirror-topbar-action', act);
});

ipcMain.on('mirror-navbar-action', (event, keycode) => {
  const nbWin = BrowserWindow.fromWebContents(event.sender);
  if (!nbWin || nbWin.isDestroyed()) return;
  const win = navbarToMirrorWin.get(nbWin);
  if (!win || win.isDestroyed()) return;
  const kc = Number(keycode) || 0;
  if (kc > 0) {
    win.webContents.send('mirror-navbar-action', kc);
  }
});

ipcMain.on('mirror-canvas-dragging', (event, dragging) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  const state = mirrorWindowStates.get(win);
  if (!state) return;
  state.isCanvasDragging = Boolean(dragging);
});

ipcMain.on('mirror-topbar-drag-start', (event) => {
  const tbWin = BrowserWindow.fromWebContents(event.sender);
  if (!tbWin || tbWin.isDestroyed()) return;
  const win = topbarToMirrorWin.get(tbWin);
  if (!win || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
  const state = mirrorWindowStates.get(win);
  if (!state) return;
  stopDetachedTopbarDrag(win, state);
  const startCursor = screen.getCursorScreenPoint();
  const startWinBounds = win.getBounds();
  state.isTopbarDragging = true;
  state.topbarDragOrigin = { startCursor, startWinBounds };
  notifyMirrorInteracting(win, state, 'topbar-drag-start');

  state.topbarDragTimer = setInterval(() => {
    if (!state.isTopbarDragging || win.isDestroyed() || tbWin.isDestroyed()) {
      stopDetachedTopbarDrag(win, state);
      return;
    }
    const cur = screen.getCursorScreenPoint();
    const dx = cur.x - startCursor.x;
    const dy = cur.y - startCursor.y;
    const nextX = startWinBounds.x + dx;
    const rawNextY = startWinBounds.y + dy;
    const wa = screen.getDisplayNearestPoint(cur).workArea;
    const nextY = Math.max(wa.y + MIRROR_TOPBAR_HEIGHT, rawNextY);
    const curBounds = win.getBounds();
    if (curBounds.x === nextX && curBounds.y === nextY) return;
    state.syncingBounds = true;
    try {
      win.setBounds({ x: nextX, y: nextY, width: curBounds.width, height: curBounds.height }, false);
      state.topClampShiftPx = 0;
      state.bottomClampShiftPx = 0;
      positionMirrorTopbarWindow(win, state);
      positionMirrorNavbarWindow(win, state);
    } catch (_) {
      stopDetachedTopbarDrag(win, state);
    }
  }, 16);
});

ipcMain.on('mirror-topbar-drag-end', (event) => {
  const tbWin = BrowserWindow.fromWebContents(event.sender);
  if (!tbWin || tbWin.isDestroyed()) return;
  const win = topbarToMirrorWin.get(tbWin);
  if (!win || win.isDestroyed()) return;
  const state = mirrorWindowStates.get(win);
  if (!state) return;
  stopDetachedTopbarDrag(win, state);
});

ipcMain.on('mirror-topbar-drag', (event, { dx = 0, dy = 0 } = {}) => {
  const tbWin = BrowserWindow.fromWebContents(event.sender);
  if (!tbWin || tbWin.isDestroyed()) return;
  const win = topbarToMirrorWin.get(tbWin);
  if (!win || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
  const state = mirrorWindowStates.get(win);
  const ddx = Math.round(Number(dx) || 0);
  const ddy = Math.round(Number(dy) || 0);
  if (ddx === 0 && ddy === 0) return;
  const b = win.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const nextX = b.x + ddx;
  const nextY = Math.max(wa.y + MIRROR_TOPBAR_HEIGHT, b.y + ddy);
  if (state) state.syncingBounds = true;
  try {
    win.setBounds({ x: nextX, y: nextY, width: b.width, height: b.height }, false);
    if (state) {
      state.topClampShiftPx = 0;
      state.bottomClampShiftPx = 0;
      positionMirrorTopbarWindow(win, state);
      positionMirrorNavbarWindow(win, state);
    }
  } finally {
    if (state) {
      setTimeout(() => { state.syncingBounds = false; }, 16);
    }
  }
});

ipcMain.handle('vivo-login-device-info', (event) => {
  if (!loginWindowRef || loginWindowRef.isDestroyed() || event.sender !== loginWindowRef.webContents) {
    return null;
  }
  return {
    pcDeviceId: resolveOfficialPcDeviceId(),
    pcDeviceName: os.hostname(),
    client_id: 130,
  };
});

function isLocalUiOrigin(rawUrl, port = serverPort) {
  if (!rawUrl || !port) return false;
  try {
    const u = new URL(String(rawUrl));
    const host = u.hostname.toLowerCase();
    const uPort = Number(u.port || 80);
    return u.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost') && uPort === Number(port);
  } catch (_) {
    return false;
  }
}

function isAllowedVivoHttpsUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl));
    const host = u.hostname.toLowerCase();
    return u.protocol === 'https:' && (host === 'vivo.com.cn' || host.endsWith('.vivo.com.cn'));
  } catch (_) {
    return false;
  }
}

function isPublicHttpsDownloadUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl));
  } catch (_) {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host === '::1') return false;
  if (/^127\.|^10\.|^169\.254\.|^192\.168\.|^0\./.test(host)) return false;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(host)) return false;
  if (/^fe80:|^fc|^fd/i.test(host)) return false;
  return true;
}

const EXTERNAL_URL_SCHEMES = /^(ms-settings:|https?:\/\/)/i;

function positionRelayPopupWindow(win, reqWidth = 392, reqHeight = 220) {
  if (!win || win.isDestroyed()) return;
  const wa = screen.getPrimaryDisplay().workArea;
  const w = Math.min(Math.max(Number(reqWidth) || 392, 300), wa.width - 32);
  const h = Math.min(Math.max(Number(reqHeight) || 120, 96), wa.height - 32);
  const x = Math.round(wa.x + wa.width - w - 16);
  const y = Math.round(wa.y + wa.height - h - 16);
  win.setResizable(true);
  win.setBounds({ x, y, width: w, height: h }, false);
  win.setResizable(false);
}

function createRelayPopupWindow(port) {
  if (relayPopupWindow && !relayPopupWindow.isDestroyed()) return relayPopupWindow;
  const win = new BrowserWindow({
    width: 392,
    height: 220,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    show: false,
    hasShadow: false,
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, 'relay-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  positionRelayPopupWindow(win, 392, 220);
  win.on('closed', () => {
    if (relayPopupWindow === win) relayPopupWindow = null;
  });
  win.loadURL(`http://127.0.0.1:${port}/relay-popup.html`);
  relayPopupWindow = win;
  return win;
}

ipcMain.on('relay-popup-show', (_event, { width, height } = {}) => {
  if (!relayPopupWindow || relayPopupWindow.isDestroyed()) return;
  positionRelayPopupWindow(relayPopupWindow, width, height);
  if (!relayPopupWindow.isVisible()) {
    relayPopupWindow.showInactive();
  }
  relayPopupWindow.setAlwaysOnTop(true, 'screen-saver');
});

ipcMain.on('relay-popup-resize', (_event, { width, height } = {}) => {
  if (!relayPopupWindow || relayPopupWindow.isDestroyed()) return;
  positionRelayPopupWindow(relayPopupWindow, width, height);
});

ipcMain.on('relay-popup-hide', () => {
  if (!relayPopupWindow || relayPopupWindow.isDestroyed()) return;
  if (relayPopupWindow.isVisible()) {
    relayPopupWindow.hide();
  }
});

ipcMain.on('relay-focus-main', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

ipcMain.on('relay-show-in-folder', (event, filePath) => {
  const senderUrl = (event && event.senderFrame && event.senderFrame.url) || '';
  if (senderUrl && !isLocalUiOrigin(senderUrl, serverPort)) return;
  const p = String(filePath || '').trim();
  if (!p || p.includes('\0') || /^\\\\|^\/\//.test(p) || !path.isAbsolute(p)) return;
  try {
    if (fs.existsSync(p)) shell.showItemInFolder(p);
  } catch (_) {}
});

function normalizeElectronAccentHex(raw) {
  const s = String(raw || '').trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6,8}$/i.test(s)) return '';
  return `#${s.slice(0, 6).toLowerCase()}`;
}

function readElectronSystemAccentHex() {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return '';
  try {
    if (systemPreferences && typeof systemPreferences.getAccentColor === 'function') {
      return normalizeElectronAccentHex(systemPreferences.getAccentColor());
    }
  } catch (_) {}
  return '';
}

ipcMain.handle('shell-open-external', async (event, url) => {
  const senderUrl = (event && event.senderFrame && event.senderFrame.url) || '';
  if (senderUrl && !isLocalUiOrigin(senderUrl, serverPort)) return false;
  const target = String(url || '').trim();
  if (target.toLowerCase() === 'ms-settings:display') {
    await shell.openExternal(target);
    return true;
  }
  try {
    const parsed = new URL(target);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    await shell.openExternal(parsed.toString());
    return true;
  } catch (_) {
    return false;
  }
});

ipcMain.handle('win-get-accent-color', () => readElectronSystemAccentHex());

async function getCloudCookieHeaderForUrl(targetUrl) {
  try {
    const cookies = await session.fromPartition('persist:vivo-cloud').cookies.get({ url: targetUrl });
    if (Array.isArray(cookies) && cookies.length) {
      return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    }
  } catch (_) {}
  return '';
}

function downloadCloudUrlToFile(urlStr, destPath, redirectsLeft = 3) {
  return new Promise(async (resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch (err) {
      reject(err);
      return;
    }
    if (!isPublicHttpsDownloadUrl(parsed.toString())) {
      reject(new Error('仅允许从安全的公网 HTTPS 地址下载'));
      return;
    }
    const headers = {};
    const cookieHeader = await getCloudCookieHeaderForUrl(parsed.toString());
    if (cookieHeader) headers.Cookie = cookieHeader;
    const req = https.get(parsed, { headers, timeout: 60000 }, (res) => {
      const code = Number(res.statusCode || 0);
      if ([301, 302, 303, 307, 308].includes(code) && res.headers.location && redirectsLeft > 0) {
        res.resume();
        const nextUrl = new URL(res.headers.location, parsed).toString();
        downloadCloudUrlToFile(nextUrl, destPath, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      if (code < 200 || code >= 300) {
        res.resume();
        reject(new Error(`下载失败: HTTP ${code}`));
        return;
      }
      const ws = fs.createWriteStream(destPath);
      ws.on('finish', () => {
        ws.close(() => resolve());
      });
      ws.on('error', (err) => {
        fs.unlink(destPath, () => {});
        reject(err);
      });
      res.on('error', (err) => {
        ws.destroy();
        fs.unlink(destPath, () => {});
        reject(err);
      });
      res.pipe(ws);
    });
    req.on('timeout', () => {
      req.destroy(new Error('下载超时'));
    });
    req.on('error', reject);
  });
}

ipcMain.handle('cloud-webview-preload-url', () => (
  pathToFileURL(path.join(__dirname, 'cloud-webview-preload.js')).href
));

ipcMain.handle('cloud-webview-clear-session', async () => {
  try {
    await session.fromPartition('persist:vivo-cloud').clearStorageData({
      storages: ['cookies', 'localstorage', 'sessionstorage'],
    });
  } catch (_) {}
  return true;
});

ipcMain.handle('cloud-webview-download', async (event, { fileName = 'download', url = '', data = '' } = {}) => {
  if (mainWindow && !mainWindow.isDestroyed() && event.sender !== mainWindow.webContents) {
    return { ok: false, error: '未授权的下载来源' };
  }
  const safeName = path.basename(String(fileName || 'download')).replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_') || 'download';
  const dlg = await dialog.showSaveDialog(mainWindow || undefined, {
    title: '保存云服务文件',
    defaultPath: safeName,
  });
  if (dlg.canceled || !dlg.filePath) {
    return { ok: false, canceled: true };
  }
  try {
    if (data) {
      const rawData = String(data);
      const maxB64Len = Math.ceil((50 * 1024 * 1024 * 4) / 3) + 64;
      if (rawData.length > maxB64Len) {
        return { ok: false, error: '文件过大（超过 50MB 内联下载限制）' };
      }
      await fs.promises.writeFile(dlg.filePath, Buffer.from(rawData, 'base64'));
      return { ok: true, filePath: dlg.filePath };
    }
    const target = String(url || '').trim();
    if (!isPublicHttpsDownloadUrl(target)) {
      return { ok: false, error: '无效或不安全的下载链接' };
    }
    await downloadCloudUrlToFile(target, dlg.filePath);
    return { ok: true, filePath: dlg.filePath };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : '下载失败' };
  }
});

ipcMain.handle('ext-get-capture-sources', async () => {
  const displays = screen.getAllDisplays().map((d, idx) => {
    const sf = d.scaleFactor || 1;
    let physicalBounds = null;
    try {
      if (typeof screen.dipToScreenRect === 'function') {
        physicalBounds = screen.dipToScreenRect(null, d.bounds);
      }
    } catch (_) {}
    if (!physicalBounds) {
      physicalBounds = {
        x: Math.round(d.bounds.x * sf),
        y: Math.round(d.bounds.y * sf),
        width: Math.round(d.bounds.width * sf),
        height: Math.round(d.bounds.height * sf),
      };
    }
    return {
      id: String(d.id),
      label: d.label || `显示器 ${idx + 1}`,
      bounds: d.bounds,
      physicalBounds,
      size: d.size,
      scaleFactor: sf,
      primary: Boolean(screen.getPrimaryDisplay().id === d.id),
    };
  });
  const rawSources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 320, height: 200 },
  });
  const sources = rawSources.map((s) => {
    const isScreen = String(s.id || '').startsWith('screen:');
    const displayId = s.display_id || '';
    const matchedDisp = isScreen ? displays.find((d) => String(d.id) === String(displayId)) : null;
    return {
      id: s.id,
      name: s.name,
      displayId,
      kind: isScreen ? 'screen' : 'window',
      physicalBounds: matchedDisp ? matchedDisp.physicalBounds : null,
      thumbnail: s.thumbnail ? s.thumbnail.toDataURL() : '',
    };
  });
  return { displays, sources };
});

let extCaptureWin = null;
const extCaptureActiveSlots = new Set();

function closeExtCaptureWindow() {
  extCaptureActiveSlots.clear();
  if (extCaptureWin && !extCaptureWin.isDestroyed()) {
    try { extCaptureWin.close(); } catch (_) {}
  }
  extCaptureWin = null;
}

async function ensureExtCaptureWindow() {
  if (extCaptureWin && !extCaptureWin.isDestroyed()) return extCaptureWin;
  const addr = runtime && runtime.server && runtime.server.address ? runtime.server.address() : null;
  const portNum = (addr && typeof addr === 'object' && addr.port) ? addr.port : 18380;
  extCaptureWin = new BrowserWindow({
    show: false,
    width: 320,
    height: 180,
    webPreferences: {
      preload: path.join(__dirname, 'main-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  extCaptureWin.on('closed', () => {
    extCaptureWin = null;
    extCaptureActiveSlots.clear();
  });
  await extCaptureWin.loadURL(`http://127.0.0.1:${portNum}/ext-capture.html`);
  return extCaptureWin;
}

ipcMain.handle('ext-start-bg-capture', async (_event, opts = {}) => {
  const slot = String((opts && opts.slot) || 'pad').trim();
  const win = await ensureExtCaptureWindow();
  extCaptureActiveSlots.add(slot);
  win.webContents.send('ext-capture-cmd', { cmd: 'start', ...opts, slot });
  return { ok: true, slot, background: true };
});

ipcMain.handle('ext-stop-bg-capture', async (_event, slot = 'all') => {
  const clean = String(slot || 'all').trim();
  if (extCaptureWin && !extCaptureWin.isDestroyed()) {
    try {
      extCaptureWin.webContents.send('ext-capture-cmd', { cmd: 'stop', slot: clean });
    } catch (_) {}
  }
  if (clean === 'all') {
    extCaptureActiveSlots.clear();
  } else {
    extCaptureActiveSlots.delete(clean);
  }
  if (extCaptureActiveSlots.size === 0) {
    closeExtCaptureWindow();
  }
  return { ok: true };
});

ipcMain.handle('fm-start-drag-out', (event, { files = [] } = {}) => {
  const allowedRoots = [
    runtime && runtime.dragOutRoot,
    dataPaths && dataPaths.dragOutRoot,
    path.resolve(os.tmpdir(), 'vivo-connect-dragout'),
  ].filter(Boolean);
  const safeFiles = filterAllowedDragOutFiles(files, allowedRoots);
  if (!safeFiles.length) {
    return { ok: false, error: '没有可拖出的本地缓存文件' };
  }
  let icon = null;
  if (safeFiles.length === 1 && /\.(jpe?g|png|webp|gif|bmp)$/i.test(safeFiles[0])) {
    try {
      const img = nativeImage.createFromPath(safeFiles[0]);
      if (img && !img.isEmpty()) {
        icon = img.resize({ width: 64 });
      }
    } catch (_) {
      icon = null;
    }
  }
  if (!icon || icon.isEmpty()) {
    icon = createTrayIconImage();
  }
  if (safeFiles.length > 1) {
    event.sender.startDrag({ files: safeFiles, icon });
  } else {
    event.sender.startDrag({ file: safeFiles[0], icon });
  }
  return { ok: true, count: safeFiles.length };
});

app.whenReady().then(async () => {
  if (process.platform === 'win32' && systemPreferences && typeof systemPreferences.on === 'function') {
    try {
      systemPreferences.on('accent-color-changed', (_event, newColor) => {
        const hex = normalizeElectronAccentHex(newColor);
        if (hex && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('win-accent-color-changed', hex);
        }
      });
    } catch (_) {}
  }
  try {
    await vivoesAuthServer.start();
  } catch (err) {
    console.warn('[main] vivoesAuthServer start failed:', err && err.message ? err.message : err);
  }
  await vivoesBridge.notifyUpdateAuthStatus().catch(() => {});

  const accountManager = new VivoAccountManager({
    storePath: dataPaths.accountPath,
  });

  try {
    await serviceManager.ensureRunning(vivoesBridge, {
      appDataDir: app.getPath('appData'),
      account: accountManager.getRawAccount(),
      allowElevation: false,
    });
  } catch (err) {
    console.warn('[main] serviceManager.ensureRunning failed:', err && err.message ? err.message : err);
  }

  const appServer = createAppServer({
    callbackPort: 9199,
    accountManager,
    serviceManager,
    vivoesBridge,
    vivoesAuthServer,
    dataDirManager,
    appPrefsPath: dataPaths.appPrefsPath,
    dragOutRoot: dataPaths.dragOutRoot,
    openCacheDir: dataPaths.openCacheDir,
    gpuDisabledAtLaunch,
    canToggleGpuAcceleration: true,
    getSystemAccentColor: () => readElectronSystemAccentHex(),
    aiConfigPath: dataPaths.aiConfigPath,
    savedDevicesPath: dataPaths.savedDevicesPath,
    cloudOptions: { storePath: dataPaths.cloudDevicesPath },
    createThumbnailBuffer: (buf, { maxSize = 320, quality = 72 } = {}) => {
      try {
        const img = nativeImage.createFromBuffer(buf);
        if (!img || img.isEmpty()) return null;
        const sz = img.getSize();
        if (!sz || !sz.width || !sz.height) return null;
        let resized = img;
        if (Math.max(sz.width, sz.height) > maxSize) {
          resized = sz.width >= sz.height
            ? img.resize({ width: maxSize, quality: 'good' })
            : img.resize({ height: maxSize, quality: 'good' });
        }
        return resized.toJPEG(quality);
      } catch (_) {
        return null;
      }
    },
    onAppPrefsChanged: (nextPrefs) => {
      currentAppPrefs = nextPrefs || { closeBehavior: 'exit', mirrorAlwaysOnTop: false, mainWindowAlwaysOnTop: false };
      applyMainWindowAlwaysOnTop(mainWindow, Boolean(currentAppPrefs.mainWindowAlwaysOnTop));
    },
    onApplyAutoLaunch: (nextPrefs) => applyAutoLaunchSettings(nextPrefs),
    onBatteryStateChange: (summary) => updateTraySummary(summary),
    onDesktopNotify: (alert) => showDesktopNotification(alert),
    relayConfigPath: dataPaths.relayConfigPath,
    getPrimaryScreenSize: () => {
      try {
        const s = screen.getPrimaryDisplay().size;
        return { width: Number(s.width) || 1920, height: Number(s.height) || 1080 };
      } catch (_) {
        return { width: 1920, height: 1080 };
      }
    },
    keyMouseOptions: {
      configPath: dataPaths.keyMouseConfigPath,
    },
    cameraShareOptions: {
      configPath: dataPaths.cameraConfigPath,
      pcsuiteConfigPath: path.join(app.getPath('appData'), 'pcsuite', 'config.json'),
    },
    pcModeOptions: {
      configPath: dataPaths.pcModeConfigPath,
    },
    stylusOptions: {
      configPath: dataPaths.stylusConfigPath,
    },
    getFocusedMirrorSlot,
    enableAutoSuperClipboard: true,
    onMirrorStylusAction: dispatchMirrorStylusAction,
    onStylusOverlayChange: syncStylusOverlayWindow,
    onStylusImuDelta: handleStylusImuDelta,
    clipboardAdapter: {
      readText: () => clipboard.readText() || '',
      writeText: (text) => {
        clipboard.writeText(String(text || ''));
        return true;
      },
      readImage: (lastHash = '', opts = undefined) => {
        try {
          const formats = typeof clipboard.availableFormats === 'function'
            ? clipboard.availableFormats()
            : [];
          const hasImgFormat = Array.isArray(formats)
            && formats.some((f) => String(f || '').toLowerCase().startsWith('image/'));
          if (!hasImgFormat) return null;
          const img = clipboard.readImage();
          if (!img || img.isEmpty()) return null;
          const sz = typeof img.getSize === 'function' ? img.getSize() : { width: 0, height: 0 };
          const width = Number(sz && sz.width) || 0;
          const height = Number(sz && sz.height) || 0;
          const bitmap = typeof img.toBitmap === 'function' ? img.toBitmap() : null;
          const hash = crypto
            .createHash('sha256')
            .update(`${width}x${height}:`)
            .update(Buffer.isBuffer(bitmap) ? bitmap : img.toPNG())
            .digest('hex');
          if (opts && opts.hashOnly) {
            return { hash, width, height };
          }
          if (lastHash && hash === lastHash) {
            return { unchanged: true, hash, width, height };
          }
          const png = img.toPNG();
          if (!Buffer.isBuffer(png) || png.length === 0) return null;
          return {
            buffer: png,
            mimeType: 'image/png',
            width,
            height,
            hash,
          };
        } catch (_) {
          return null;
        }
      },
      writeImage: (buf) => {
        if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
        const img = nativeImage.createFromBuffer(buf);
        if (!img || img.isEmpty()) return false;
        clipboard.writeImage(img);
        return true;
      },
    },
    onOpenLoginWindow: () => openVivoLoginWindow(mainWindow, accountManager),
    onAccountLogout: () => Promise.allSettled([
      session.fromPartition('persist:vivo-cloud').clearStorageData({
        storages: ['cookies', 'localstorage', 'sessionstorage'],
      }),
      session.fromPartition('persist:vivo-login').clearStorageData({
        storages: ['cookies', 'localstorage', 'sessionstorage'],
      }),
    ]),
    onOpenMirrorWindow: (opts) => openMirrorWindow(opts),
    onCloseMirrorWindow: (slot) => closeMirrorWindow(slot),
    onSaveFileDialog: async (defaultPath) => {
      const res = await dialog.showSaveDialog(mainWindow || undefined, {
        title: '保存图片',
        defaultPath,
      });
      return res.canceled ? '' : res.filePath || '';
    },
    onShowItemInFolder: (filePath) => {
      if (filePath) shell.showItemInFolder(String(filePath));
    },
    onFocusMainWindow: () => showMainWindowFromTray(),
    onOpenNoteWindow: (opts) => openNoteEditorWindow(opts),
    onOpenAiWindow: () => openAiAssistantWindow(),
    onOpenCameraPreviewWindow: () => openCameraPreviewWindow(),
    onRestartApp: ({ mode = 'app' } = {}) => {
      console.log(`[main] restarting app (mode=${mode})`);
      try {
        const cleanArgs = process.argv.slice(1).filter((a) => a !== '--autostart-minimized');
        app.relaunch({ args: cleanArgs });
      } catch (err) {
        console.warn('[main] app.relaunch failed:', err && err.message ? err.message : err);
      }
      setTimeout(() => {
        app.quit();
      }, 180);
    },
    onRestartDependencies: async () => {
      try { serviceManager.stop(); } catch (_) {}
      try {
        await vivoesAuthServer.stop().catch(() => {});
        await vivoesAuthServer.start();
      } catch (err) {
        console.warn('[main] vivoesAuthServer restart failed:', err && err.message ? err.message : err);
      }
      try {
        await serviceManager.ensureRunning(vivoesBridge, {
          appDataDir: app.getPath('appData'),
          account: accountManager.getRawAccount(),
          allowElevation: false,
        });
      } catch (err) {
        console.warn('[main] serviceManager restart failed:', err && err.message ? err.message : err);
      }
      await vivoesBridge.notifyUpdateAuthStatus().catch(() => {});
      return { ok: true };
    },
    onFactoryReset: async () => {
      try {
        closeMirrorWindow('all');
        stopStylusOverlayWindow();
        if (runtime && runtime.vivoStylus) runtime.vivoStylus.stop();
        for (const nw of noteWindows.values()) {
          if (nw && !nw.isDestroyed()) nw.destroy();
        }
        noteWindows.clear();
        if (aiAssistantWindow && !aiAssistantWindow.isDestroyed()) {
          aiAssistantWindow.destroy();
          aiAssistantWindow = null;
        }
        if (cameraPreviewWindow && !cameraPreviewWindow.isDestroyed()) {
          cameraPreviewWindow.destroy();
          cameraPreviewWindow = null;
        }
      } catch (_) {}
      try { app.setLoginItemSettings({ openAtLogin: false }); } catch (_) {}
      await Promise.allSettled([
        session.defaultSession.clearCache(),
        session.defaultSession.clearStorageData(),
        session.fromPartition('persist:vivo-cloud').clearCache(),
        session.fromPartition('persist:vivo-cloud').clearStorageData(),
        session.fromPartition('persist:vivo-login').clearCache(),
        session.fromPartition('persist:vivo-login').clearStorageData(),
      ]);
      return { ok: true };
    },
    onClearElectronCache: async () => {
      await Promise.allSettled([
        session.defaultSession.clearCache(),
        session.fromPartition('persist:vivo-cloud').clearCache(),
        session.fromPartition('persist:vivo-login').clearCache(),
      ]);
      return true;
    },
    remotePcOptions: {
      openPathFn: async (exePath) => {
        const target = String(exePath || '').trim();
        if (!target) return '远控 PC 路径为空';
        if (process.platform === 'win32') {
          try {
            await launchDetachedWindowsExe(target);
            return '';
          } catch (_) {
            // fall back to shell.openPath
          }
        }
        return shell.openPath(target);
      },
    },
  });
  try {
    await appServer.callbackServer.start();
  } catch (err) {
    console.warn('[main] callbackServer start failed:', err && err.message ? err.message : err);
  }
  const basePort = Number(process.env.PORT) || 18380;
  const port = await listenWithRetry(appServer.server, basePort);
  serverPort = port;
  runtime = appServer;
  if (appServer.appPrefs) {
    currentAppPrefs = appServer.appPrefs.get();
    if (currentAppPrefs && currentAppPrefs.autoLaunch) {
      try {
        applyAutoLaunchSettings(currentAppPrefs);
      } catch (err) {
        console.warn('[main] sync autoLaunch failed:', err && err.message ? err.message : err);
      }
    }
  }

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    try {
      const url = webContents ? webContents.getURL() : '';
      if (permission === 'media' && isLocalUiOrigin(url, port)) {
        callback(true);
        return;
      }
    } catch (_) {
      // ignore
    }
    callback(false);
  });

  if (typeof session.defaultSession.setDisplayMediaRequestHandler === 'function') {
    session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
      try {
        const frameUrl = request && request.frame ? request.frame.url : '';
        if (!isLocalUiOrigin(frameUrl, port)) {
          callback({});
          return;
        }
        const sources = await desktopCapturer.getSources({ types: ['screen'] });
        if (!sources || !sources.length) {
          callback({});
          return;
        }
        callback({ video: sources[0], audio: 'loopback' });
      } catch (_) {
        callback({});
      }
    });
  }

  const workArea = (() => {
    try {
      return screen.getPrimaryDisplay().workArea;
    } catch (_) {
      return { width: 1440, height: 960 };
    }
  })();
  const defaultWidth = Math.min(1320, Math.max(1000, (Number(workArea.width) || 1440) - 40));
  const defaultHeight = Math.min(960, Math.max(760, (Number(workArea.height) || 960) - 24));

  const cloudSession = session.fromPartition('persist:vivo-cloud');
  const ALLOWED_CLOUD_PERMISSIONS = new Set(['geolocation', 'notifications', 'clipboard-read', 'clipboard-sanitized-write']);
  cloudSession.setPermissionRequestHandler((webContents, permission, callback) => {
    try {
      const rawUrl = webContents ? webContents.getURL() : '';
      const parsed = rawUrl ? new URL(rawUrl) : null;
      const host = parsed ? parsed.hostname.toLowerCase() : '';
      const isVivoHost = Boolean(parsed && parsed.protocol === 'https:' && (host === 'vivo.com.cn' || host.endsWith('.vivo.com.cn')));
      if (isVivoHost && ALLOWED_CLOUD_PERMISSIONS.has(permission)) {
        callback(true);
        return;
      }
    } catch (_) {}
    callback(false);
  });
  cloudSession.on('will-download', (_event, item) => {
    try {
      const rawName = path.basename(String((item && item.getFilename && item.getFilename()) || 'download'));
      item.setSaveDialogOptions({
        title: '保存云服务文件',
        defaultPath: rawName || 'download',
      });
    } catch (_) {}
  });
  const allowedCloudPreload = path.resolve(__dirname, 'cloud-webview-preload.js').toLowerCase();
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event, webPreferences, params) => {
      webPreferences.nodeIntegration = false;
      webPreferences.nodeIntegrationInSubFrames = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
      webPreferences.webSecurity = true;
      webPreferences.allowRunningInsecureContent = false;
      if (webPreferences.preload) {
        let preloadPath = String(webPreferences.preload);
        if (/^file:/i.test(preloadPath)) {
          try {
            preloadPath = fileURLToPath(preloadPath);
          } catch (_) {
            preloadPath = '';
          }
        }
        const normalized = preloadPath ? path.resolve(preloadPath).toLowerCase() : '';
        if (normalized !== allowedCloudPreload) {
          delete webPreferences.preload;
        }
      }
      const targetSrc = String((params && params.src) || '').trim();
      if (targetSrc && targetSrc !== 'about:blank') {
        try {
          const u = new URL(targetSrc);
          const okHost = u.hostname === 'vivo.com.cn' || u.hostname.endsWith('.vivo.com.cn');
          if (u.protocol !== 'https:' || !okHost) {
            event.preventDefault();
          }
        } catch (_) {
          event.preventDefault();
        }
      }
    });
    if (contents && typeof contents.getType === 'function' && contents.getType() === 'webview') {
      if (typeof contents.setWebRTCIPHandlingPolicy === 'function') {
        try {
          contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
        } catch (_) {}
      }
      contents.setWindowOpenHandler(({ url }) => {
        try {
          const parsed = new URL(String(url || ''));
          if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            shell.openExternal(parsed.toString()).catch(() => {});
          }
        } catch (_) {}
        return { action: 'deny' };
      });
      contents.on('will-navigate', (event, targetUrl) => {
        if (!isAllowedVivoHttpsUrl(targetUrl)) {
          event.preventDefault();
        }
      });
    } else if (contents) {
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('will-navigate', (event, targetUrl) => {
        if (loginWindowRef && !loginWindowRef.isDestroyed() && contents === loginWindowRef.webContents) {
          if (!isAllowedVivoHttpsUrl(targetUrl)) {
            event.preventDefault();
          }
          return;
        }
        if (!isLocalUiOrigin(targetUrl, serverPort)) {
          event.preventDefault();
        }
      });
    }
  });

  createMainWindow(port, { showImmediately: false });
  if (runtime && runtime.remotePcService && typeof runtime.remotePcService.isAutoStartEnabled === 'function' && runtime.remotePcService.isAutoStartEnabled()) {
    runtime.remotePcService.start().catch((err) => {
      console.warn('[main] remotePcService auto-start skipped:', (err && err.message) || err);
    });
  }
}).catch(async (err) => {
  console.error('[main] startup error:', err);
  try {
    const cb = runtime && runtime.callbackServer;
    if (cb) await cb.stop().catch(() => {});
  } catch (_) {}
  try {
    if (runtime && runtime.server) runtime.server.close();
  } catch (_) {}
  try {
    await vivoesAuthServer.stop().catch(() => {});
  } catch (_) {}
  try {
    serviceManager.stop();
  } catch (_) {}
  try {
    dialog.showErrorBox('vivo 轻连启动失败', (err && err.message) ? String(err.message) : String(err));
  } catch (_) {}
  app.exit(1);
});

app.on('before-quit', async (event) => {
  if (isQuitting) return;
  event.preventDefault();
  isQuitting = true;
  try {
    if (mainWindow && !mainWindow.isDestroyed()) persistMainWindowSize(mainWindow);
  } catch (_) {}
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
  } catch (_) {}
  const quitWatchdog = setTimeout(() => {
    app.exit(0);
  }, 6000);
  if (typeof quitWatchdog.unref === 'function') quitWatchdog.unref();

  const safeStep = async (fn, timeoutMs = 2000) => {
    let t = null;
    try {
      await Promise.race([
        Promise.resolve().then(fn),
        new Promise((r) => {
          t = setTimeout(r, timeoutMs);
          if (typeof t.unref === 'function') t.unref();
        }),
      ]);
    } catch (_) {
      // isolate cleanup errors per step
    } finally {
      if (t) clearTimeout(t);
    }
  };

  try {
    if (runtime) {
      await safeStep(() => closeMirrorWindow('all'), 800);
      await safeStep(() => {
        for (const nw of noteWindows.values()) {
          if (nw && !nw.isDestroyed()) nw.destroy();
        }
        noteWindows.clear();
      }, 500);
      await safeStep(() => {
        if (aiAssistantWindow && !aiAssistantWindow.isDestroyed()) {
          aiAssistantWindow.destroy();
          aiAssistantWindow = null;
        }
        if (cameraPreviewWindow && !cameraPreviewWindow.isDestroyed()) {
          cameraPreviewWindow.destroy();
          cameraPreviewWindow = null;
        }
        if (relayPopupWindow && !relayPopupWindow.isDestroyed()) {
          relayPopupWindow.destroy();
          relayPopupWindow = null;
        }
        stopStylusOverlayWindow();
        if (appTray && !appTray.isDestroyed()) {
          appTray.destroy();
          appTray = null;
        }
      }, 500);
      await safeStep(() => {
        if (runtime.dragOutRoot) {
          fs.rmSync(runtime.dragOutRoot, { recursive: true, force: true });
        }
      }, 800);
      await safeStep(() => {
        fs.rmSync(path.join(os.tmpdir(), 'vivo-connect-dragout'), { recursive: true, force: true });
      }, 800);
      await safeStep(() => { if (runtime.pcMode) runtime.pcMode.stop('all', 'app-quit'); }, 800);
      await safeStep(() => { if (runtime.vivoTws) runtime.vivoTws.stop(); }, 800);
      await safeStep(() => { if (runtime.vivoStylus) runtime.vivoStylus.stop(); }, 800);
      await safeStep(() => { if (runtime.cameraShare) runtime.cameraShare.stop('app-quit'); }, 800);
      if (runtime.keyMouse) await safeStep(() => runtime.keyMouse.stopProcess(), 1200);
      await safeStep(() => { if (runtime.taskRelay) runtime.taskRelay.stop(); }, 800);
      await safeStep(() => { if (runtime.clipboardSync) runtime.clipboardSync.stop(); }, 800);
      await safeStep(() => { if (runtime.webMirror) runtime.webMirror.stop('all'); }, 800);
      await safeStep(() => { if (runtime.webExtScreen) runtime.webExtScreen.stop('all'); }, 800);
      await safeStep(() => { if (runtime.extTouchInput) runtime.extTouchInput.stop(); }, 800);
      await safeStep(() => { if (runtime.reverseAudio) return runtime.reverseAudio.stop(); }, 800);
      await safeStep(() => {
        if (runtime.cacheManager && currentAppPrefs && currentAppPrefs.autoCleanCacheOnExit) {
          return runtime.cacheManager.clear({ includeElectronCache: true });
        }
      }, 1500);
      await safeStep(() => closeExtCaptureWindow(), 500);
      await safeStep(() => { if (runtime.adbTaskRelay) runtime.adbTaskRelay.stopAll(); }, 800);
      await safeStep(() => { if (runtime.adbClipboard) runtime.adbClipboard.stopAll(); }, 800);
      await safeStep(() => { if (runtime.adbMusicVisualizer) runtime.adbMusicVisualizer.stop(); }, 800);
      await safeStep(() => { if (runtime.adbMusic) runtime.adbMusic.stop(); }, 800);
      await safeStep(() => runtime.screenMirror.stop('all'), 800);
      await safeStep(() => runtime.extScreen.stop('all'), 800);
      await safeStep(() => runtime.qrConnect.cancel(), 500);
      await safeStep(() => {
        if (runtime.registry) {
          return Promise.allSettled(runtime.registry.values().map((c) => c.disconnect(true)));
        } else if (runtime.connectors) {
          return Promise.allSettled(Object.values(runtime.connectors).map((c) => c.disconnect(true)));
        }
        return runtime.connector.disconnect(true);
      }, 2000);
      if (typeof runtime.disconnectWirelessAdbOnExit === 'function') {
        await safeStep(() => runtime.disconnectWirelessAdbOnExit({ timeoutMs: 3000 }), 3500);
      }
      if (runtime.remotePcService) await safeStep(() => runtime.remotePcService.stop().catch(() => {}), 2000);
      if (runtime.remotePcDetector) await runtime.remotePcDetector.close().catch(() => {});
      await safeStep(() => runtime.callbackServer.stop(), 1500);
      if (typeof runtime.server.closeAllConnections === 'function') {
        try { runtime.server.closeAllConnections(); } catch (_) {}
      }
      await safeStep(() => new Promise((r) => runtime.server.close(r)), 1500);
    }
  } catch (_) {
    // ignore cleanup errors on quit
  } finally {
    await safeStep(() => vivoesAuthServer.stop().catch(() => {}), 1000);
    try { serviceManager.stop(); } catch (_) {}
    clearTimeout(quitWatchdog);
    app.quit();
  }
});

app.on('window-all-closed', () => {
  if (
    !isQuitting &&
    currentAppPrefs &&
    currentAppPrefs.closeBehavior === 'minimize' &&
    mainWindow &&
    !mainWindow.isDestroyed()
  ) {
    return;
  }
  app.quit();
});
