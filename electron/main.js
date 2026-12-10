'use strict';

const os = require('os');
const path = require('path');
const { app, BrowserWindow, ipcMain, clipboard, shell } = require('electron');
const { resolveOfficialPcDeviceId } = require('../src/vivo-connector');
const { VivoEsBridge } = require('../src/vivoes-bridge');
const { VivoEsServiceManager } = require('../src/service-manager');
const { VivoAccountManager } = require('../src/vivo-account');
const { createAppServer, listenWithRetry } = require('../src/server');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let runtime = null;
let serverPort = 18380;
let isQuitting = false;
const mirrorWindows = new Map();

const vivoesBridge = new VivoEsBridge();
const serviceManager = new VivoEsServiceManager();

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

function openMirrorWindow({ slot = 'phone', deviceType = '', url = '/mirror.html?slot=phone', title = 'vivo 投屏' } = {}) {
  const effectiveSlot = String(slot || '').trim() || 'phone';
  const existing = mirrorWindows.get(effectiveSlot);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return existing;
  }

  const isPad = String(deviceType || '').toLowerCase() === 'pad' || /^pad/i.test(effectiveSlot);
  const cascade = (mirrorWindows.size % 5) * 32;
  const win = new BrowserWindow({
    width: isPad ? 780 : 420,
    height: isPad ? 560 : 860,
    x: (isPad ? 540 : 100) + cascade,
    y: 80 + cascade,
    minWidth: 320,
    minHeight: 420,
    autoHideMenuBar: true,
    backgroundColor: '#090d16',
    title,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mirrorWindows.set(effectiveSlot, win);
  win.on('closed', () => {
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
  else if (action === 'close') win.close();
});

ipcMain.handle('vivo-login-device-info', () => ({
  pcDeviceId: resolveOfficialPcDeviceId(),
  pcDeviceName: os.hostname(),
  client_id: 130,
}));

const EXTERNAL_URL_SCHEMES = /^(ms-settings:|https?:\/\/)/i;

ipcMain.handle('shell-open-external', async (_event, url) => {
  const target = String(url || '').trim();
  if (!EXTERNAL_URL_SCHEMES.test(target)) return false;
  await shell.openExternal(target);
  return true;
});

app.whenReady().then(async () => {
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
    clipboardAdapter: {
      readText: () => clipboard.readText() || '',
      writeText: (text) => {
        clipboard.writeText(String(text || ''));
        return true;
      },
    },
    onOpenLoginWindow: () => openVivoLoginWindow(mainWindow, accountManager),
    onOpenMirrorWindow: (opts) => openMirrorWindow(opts),
    onCloseMirrorWindow: (slot) => closeMirrorWindow(slot),
  });
  await appServer.callbackServer.start();
  const basePort = Number(process.env.PORT) || 18380;
  const port = await listenWithRetry(appServer.server, basePort);
  serverPort = port;
  runtime = appServer;

  mainWindow = new BrowserWindow({
    width: 1240,
    height: 840,
    minWidth: 1000,
    minHeight: 680,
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
  mainWindow.on('maximize', () => mainWindow && mainWindow.webContents.send('win-maximized', true));
  mainWindow.on('unmaximize', () => mainWindow && mainWindow.webContents.send('win-maximized', false));

  mainWindow.loadURL(`http://127.0.0.1:${port}/`);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
});

app.on('before-quit', async (event) => {
  if (isQuitting) return;
  event.preventDefault();
  isQuitting = true;
  try {
    if (runtime) {
      closeMirrorWindow('all');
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
    serviceManager.stop();
    app.quit();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
