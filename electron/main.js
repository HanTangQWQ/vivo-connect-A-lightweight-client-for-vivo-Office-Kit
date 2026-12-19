'use strict';

const os = require('os');
const path = require('path');
const { app, BrowserWindow, ipcMain, clipboard, shell, nativeImage, dialog, screen, session } = require('electron');
const { resolveOfficialPcDeviceId } = require('../src/vivo-connector');
const { VivoEsBridge } = require('../src/vivoes-bridge');
const { VivoEsAuthServer } = require('../src/vivoes-auth');
const { VivoEsServiceManager } = require('../src/service-manager');
const { VivoAccountManager } = require('../src/vivo-account');
const { createAppServer, listenWithRetry } = require('../src/server');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let relayPopupWindow = null;
let runtime = null;
let serverPort = 18380;
let isQuitting = false;
let currentAppPrefs = { closeBehavior: 'exit', mirrorAlwaysOnTop: false };
const mirrorWindows = new Map();
const mirrorWindowStates = new Map();
const noteWindows = new Map();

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

function applyMirrorAspectBounds(win, state, { resizeWindow = true, preferredLongSide = 0 } = {}) {
  if (!win || win.isDestroyed() || !state) return false;
  if (win.isMaximized() || win.isFullScreen()) return false;
  const b = win.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const ratio = Math.max(0.35, Math.min(2.8, state.contentRatio || (state.isPad ? 16 / 10 : 9 / 20)));
  const isLandscape = ratio > 1.05;
  const desiredLong = preferredLongSide || (isLandscape ? state.lastLandscapeLong : state.lastPortraitLong);
  const next = computeMirrorTargetBounds({
    currentBounds: b,
    workArea: wa,
    contentRatio: ratio,
    chromeHeight: state.chromeHeight,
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
    if (state.lastInTop || state.lastInBottom) {
      state.lastInTop = false;
      state.lastInBottom = false;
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
    if (win.isVisible() && !win.isMinimized()) {
      const pt = screen.getCursorScreenPoint();
      const b = win.getBounds();
      inside = pt.x >= b.x && pt.x <= b.x + b.width && pt.y >= b.y && pt.y <= b.y + b.height;
      const topThresh = state.lastInTop ? 48 : 42;
      const botThresh = state.lastInBottom ? 50 : 44;
      inTop = state.watchTopbar && inside && (pt.y - b.y) <= topThresh;
      inBottom = state.watchNavbar && inside && (b.y + b.height - pt.y) <= botThresh;
    }
    if (inTop !== state.lastInTop || inBottom !== state.lastInBottom) {
      state.lastInTop = inTop;
      state.lastInBottom = inBottom;
      win.webContents.send('mirror-hover-zone', { inTop, inBottom, inside });
    }
  }, 40);
}

const vivoesAuthServer = new VivoEsAuthServer();
const vivoesBridge = new VivoEsBridge('http://127.0.0.1:9197/', { authServer: vivoesAuthServer });
const serviceManager = new VivoEsServiceManager();

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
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
    title,
    webPreferences: {
      preload: path.join(__dirname, 'mirror-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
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
    syncingBounds: false,
    resizeSnapTimer: null,
  };
  mirrorWindowStates.set(win, mState);
  if (typeof win.setAspectRatio === 'function') {
    win.setAspectRatio(initW / initH);
  }

  win.on('resized', () => {
    if (mState.syncingBounds || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
    if (mState.resizeSnapTimer) clearTimeout(mState.resizeSnapTimer);
    mState.resizeSnapTimer = setTimeout(() => {
      mState.resizeSnapTimer = null;
      if (mState.syncingBounds || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
      const b = win.getBounds();
      const wa = screen.getDisplayMatching(b).workArea;
      const stageH = Math.max(200, b.height - mState.chromeHeight);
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
          chromeHeight: mState.chromeHeight,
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
  const win = new BrowserWindow({
    width: 920,
    height: 740,
    minWidth: 640,
    minHeight: 500,
    x: 120 + cascade,
    y: 80 + cascade,
    autoHideMenuBar: true,
    backgroundColor: '#111318',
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

/**
 * Open vivo passport login modal and resolve once OAuth cookie callback completes.
 * @param {BrowserWindow|null} parentWin
 * @param {VivoAccountManager} accountManager
 */
function openVivoLoginWindow(parentWin, accountManager) {
  return new Promise(async (resolve, reject) => {
    let settled = false;
    const partition = 'persist:vivo-login';
    const loginWin = new BrowserWindow({
      width: 480,
      height: 660,
      parent: parentWin || undefined,
      modal: Boolean(parentWin),
      autoHideMenuBar: true,
      backgroundColor: '#111827',
      title: '登录 vivo 账号',
      webPreferences: {
        partition,
        preload: path.join(__dirname, 'login-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    const cleanup = () => {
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

    const onIpcCallback = (_event, val) => {
      handleCallbackValue(val);
    };

    ipcMain.on('vivo-login-callback', onIpcCallback);

    loginWin.webContents.on('did-finish-load', async () => {
      if (settled || loginWin.isDestroyed()) return;
      const url = loginWin.webContents.getURL();
      if (url.includes('vbusiness/account/cookie/getHtml?openid=')) {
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

    loginWin.loadURL(accountManager.buildLoginUrl('dark'));
  });
}

ipcMain.on('win-ctl', (event, action) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  if (action === 'minimize') win.minimize();
  else if (action === 'toggle-maximize') (win.isMaximized() ? win.unmaximize() : win.maximize());
  else if (action === 'quit') app.quit();
  else if (action === 'close') {
    if (win === mainWindow && currentAppPrefs && currentAppPrefs.closeBehavior === 'minimize') {
      win.minimize();
    } else {
      win.close();
    }
  }
});

ipcMain.handle('mirror-set-always-on-top', (event, enabled) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return false;
  const flag = Boolean(enabled);
  win.setAlwaysOnTop(flag, flag ? 'floating' : 'normal');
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

ipcMain.on('mirror-set-auto-hide-watch', (event, { topbar = false, navbar = false } = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  const state = mirrorWindowStates.get(win);
  if (!state) return;
  state.watchTopbar = Boolean(topbar);
  state.watchNavbar = Boolean(navbar);
  startMirrorHoverWatch(win, state);
});

ipcMain.handle('vivo-login-device-info', () => ({
  pcDeviceId: resolveOfficialPcDeviceId(),
  pcDeviceName: os.hostname(),
  client_id: 130,
}));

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

ipcMain.on('relay-show-in-folder', (_event, filePath) => {
  if (filePath) shell.showItemInFolder(String(filePath));
});

ipcMain.handle('shell-open-external', async (_event, url) => {
  const target = String(url || '').trim();
  if (!EXTERNAL_URL_SCHEMES.test(target)) return false;
  await shell.openExternal(target);
  return true;
});

app.whenReady().then(async () => {
  await vivoesAuthServer.start();
  await vivoesBridge.notifyUpdateAuthStatus().catch(() => {});

  const accountManager = new VivoAccountManager({
    storePath: path.join(app.getPath('userData'), 'account.json'),
  });

  await serviceManager.ensureRunning(vivoesBridge, {
    appDataDir: app.getPath('appData'),
    account: accountManager.getRawAccount(),
  });

  const appServer = createAppServer({
    callbackPort: 9199,
    accountManager,
    serviceManager,
    vivoesBridge,
    vivoesAuthServer,
    appPrefsPath: path.join(app.getPath('userData'), 'app-prefs.json'),
    onAppPrefsChanged: (nextPrefs) => {
      currentAppPrefs = nextPrefs || { closeBehavior: 'exit', mirrorAlwaysOnTop: false };
    },
    relayConfigPath: path.join(app.getPath('userData'), 'relay-config.json'),
    getPrimaryScreenSize: () => {
      try {
        const s = screen.getPrimaryDisplay().size;
        return { width: Number(s.width) || 1920, height: Number(s.height) || 1080 };
      } catch (_) {
        return { width: 1920, height: 1080 };
      }
    },
    keyMouseOptions: {
      configPath: path.join(app.getPath('userData'), 'keymouse-positions.json'),
    },
    cameraShareOptions: {
      configPath: path.join(app.getPath('userData'), 'camera-config.json'),
    },
    pcModeOptions: {
      configPath: path.join(app.getPath('userData'), 'pcmode-config.json'),
    },
    clipboardAdapter: {
      readText: () => clipboard.readText() || '',
      writeText: (text) => {
        clipboard.writeText(String(text || ''));
        return true;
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
    onFocusMainWindow: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    },
    onOpenNoteWindow: (opts) => openNoteEditorWindow(opts),
  });
  await appServer.callbackServer.start();
  const basePort = Number(process.env.PORT) || 18380;
  const port = await listenWithRetry(appServer.server, basePort);
  serverPort = port;
  runtime = appServer;
  if (appServer.appPrefs) {
    currentAppPrefs = appServer.appPrefs.get();
  }

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    try {
      const url = webContents ? webContents.getURL() : '';
      if (permission === 'media' && url.startsWith(`http://127.0.0.1:${port}`)) {
        callback(true);
        return;
      }
    } catch (_) {
      // ignore
    }
    callback(false);
  });

  const workArea = (() => {
    try {
      return screen.getPrimaryDisplay().workArea;
    } catch (_) {
      return { width: 1440, height: 960 };
    }
  })();
  const defaultWidth = Math.min(1320, Math.max(1000, (Number(workArea.width) || 1440) - 40));
  const defaultHeight = Math.min(960, Math.max(760, (Number(workArea.height) || 960) - 24));

  mainWindow = new BrowserWindow({
    width: defaultWidth,
    height: defaultHeight,
    center: true,
    minWidth: 1000,
    minHeight: 680,
    show: false,
    frame: false,
    autoHideMenuBar: true,
    backgroundColor: '#111318',
    title: 'vivo 轻连 · 跨端互联',
    webPreferences: {
      preload: path.join(__dirname, 'main-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const revealMainWin = () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show();
    }
  };
  mainWindow.once('ready-to-show', revealMainWin);
  setTimeout(revealMainWin, 1500);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (EXTERNAL_URL_SCHEMES.test(String(url || ''))) {
      shell.openExternal(String(url)).catch(() => {});
    }
    return { action: 'deny' };
  });
  mainWindow.on('maximize', () => mainWindow && mainWindow.webContents.send('win-maximized', true));
  mainWindow.on('unmaximize', () => mainWindow && mainWindow.webContents.send('win-maximized', false));

  mainWindow.loadURL(`http://127.0.0.1:${port}/`);
  createRelayPopupWindow(port);
  mainWindow.on('closed', () => {
    mainWindow = null;
    if (relayPopupWindow && !relayPopupWindow.isDestroyed()) {
      relayPopupWindow.destroy();
      relayPopupWindow = null;
    }
  });
});

app.on('before-quit', async (event) => {
  if (isQuitting) return;
  event.preventDefault();
  isQuitting = true;
  try {
    if (runtime) {
      closeMirrorWindow('all');
      for (const nw of noteWindows.values()) {
        if (nw && !nw.isDestroyed()) nw.destroy();
      }
      noteWindows.clear();
      if (relayPopupWindow && !relayPopupWindow.isDestroyed()) {
        relayPopupWindow.destroy();
        relayPopupWindow = null;
      }
      if (runtime.pcMode) runtime.pcMode.stop('all', 'app-quit');
      if (runtime.vivoTws) runtime.vivoTws.stop();
      if (runtime.cameraShare) runtime.cameraShare.stop('app-quit');
      if (runtime.keyMouse) await runtime.keyMouse.stopProcess();
      if (runtime.taskRelay) runtime.taskRelay.stop();
      if (runtime.clipboardSync) runtime.clipboardSync.stop();
      if (runtime.webMirror) runtime.webMirror.stop('all');
      runtime.screenMirror.stop('all');
      runtime.extScreen.stop('all');
      runtime.qrConnect.cancel();
      if (runtime.registry) {
        await Promise.all(runtime.registry.values().map((c) => c.disconnect(true)));
      } else if (runtime.connectors) {
        await Promise.all(Object.values(runtime.connectors).map((c) => c.disconnect(true)));
      } else {
        await runtime.connector.disconnect(true);
      }
      await runtime.callbackServer.stop();
      if (typeof runtime.server.closeAllConnections === 'function') {
        runtime.server.closeAllConnections();
      }
      await new Promise((r) => runtime.server.close(r));
    }
  } catch (_) {
    // ignore cleanup errors on quit
  } finally {
    await vivoesAuthServer.stop().catch(() => {});
    serviceManager.stop();
    app.quit();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
