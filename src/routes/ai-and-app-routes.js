'use strict';

async function handleAiAndAppRoutes(req, res, urlObj, pathname, ctx) {
  const {
    APP_VERSION,
    AUTHOR_URL,
    CLOUD_SERVICE_PAGES,
    EXT_CAPTURE_HTML_PATH,
    EXT_CLIENT_HTML_PATH,
    REPO_URL,
    WALLPAPER_MIME_EXT,
    activeAccountMgr,
    activeQrConnect,
    adbBindings,
    adbManager,
    adbMusic,
    adbMusicVisualizer,
    aiAssistant,
    albumManager,
    appPrefs,
    autoConnectWirelessAdbForSlot,
    autoWirelessAttempted,
    broadcastConnections,
    broadcastSse,
    buildDefaultLogFileName,
    calendarManager,
    callbackServer,
    cameraShare,
    cameraShareOptions,
    cacheManager,
    canToggleGpuAcceleration,
    checkForUpdates,
    clipboardSync,
    cloudManager,
    cloudOptions,
    connectors,
    dataDirManager,
    decodeDataUrlBuffer,
    detectFontFormat,
    dragOutRoot,
    evaluateBatteryAndTray,
    extScreen,
    extTouchInput,
    fontDir,
    formatLogsExportText,
    fs,
    getActiveConnector,
    getCombinedExtScreenStatus,
    getCombinedMirrorStatus,
    getComponentHealthSnapshot,
    getConnectionsPayload,
    getDataDirStatus,
    getLocalIpv4s,
    getSystemAccentColor,
    gpuDisabledAtLaunch,
    isUncPath,
    keyMouse,
    keyMouseOptions,
    logs,
    manualDisconnectedIds,
    notesManager,
    onAccountLogout,
    onAppPrefsChanged,
    onApplyAutoLaunch,
    onFactoryReset,
    onOpenAiWindow,
    onOpenLoginWindow,
    onRestartApp,
    onRestartDependencies,
    onSaveFileDialog,
    onShowItemInFolder,
    openCacheDir,
    path,
    pcMode,
    pcModeOptions,
    pushLog,
    readBinaryBody,
    readJsonBody,
    readWindowsRegistryAccentColor,
    recorderManager,
    registry,
    relayConfigPath,
    remotePcDetector,
    remotePcService,
    resetDemoConnector,
    resolvePcReceiveDir,
    resolveSetupScriptPath,
    savedDevices,
    screenMirror,
    sendHtmlWithSession,
    sendJson,
    spawn,
    sseClients,
    taskRelay,
    thumbCache,
    transferTasks,
    updateApiBaseUrl,
    vdfsManager,
    vivoStylus,
    vivoTws,
    vivoesAuthServer,
    vivoesBridge,
    wallpaperDir,
    webExtScreen,
    webMirror,
    webdavDrive,
  } = ctx;

  // ===== AI 助手 API（独立窗口 + 强制操作确认） =====
  if (req.method === 'POST' && pathname === '/api/ai/open-window') {
    if (typeof onOpenAiWindow === 'function') {
      onOpenAiWindow();
      sendJson(res, 200, { ok: true, native: true, url: '/ai-assistant.html' });
      return true;
    }
    sendJson(res, 200, { ok: true, native: false, url: '/ai-assistant.html' });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/ai/config') {
    sendJson(res, 200, { ok: true, config: aiAssistant.getPublicConfig() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/ai/config') {
    const body = await readJsonBody(req);
    const config = aiAssistant.updateConfig(body || {});
    sendJson(res, 200, { ok: true, config });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/ai/test') {
    const body = await readJsonBody(req);
    const override = body && typeof body === 'object' && (body.baseUrl || body.model || body.apiKey)
      ? {
        ...(body.baseUrl !== undefined ? { baseUrl: String(body.baseUrl).trim() } : {}),
        ...(body.model !== undefined ? { model: String(body.model).trim() } : {}),
        ...(body.apiKey !== undefined && String(body.apiKey).trim() !== '' ? { apiKey: String(body.apiKey).trim() } : {}),
      }
      : null;
    const result = await aiAssistant.testConnection(override);
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/ai/session') {
    const sessionId = urlObj.searchParams.get('sessionId') || 'default';
    sendJson(res, 200, { ok: true, ...aiAssistant.getSessionState(sessionId) });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/ai/sessions') {
    sendJson(res, 200, { ok: true, sessions: aiAssistant.listSessions() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/ai/sessions') {
    const body = await readJsonBody(req);
    sendJson(res, 200, { ok: true, ...aiAssistant.createSession(body || {}) });
    return true;
  }

  if (req.method === 'PATCH' && pathname.startsWith('/api/ai/sessions/')) {
    const sid = decodeURIComponent(pathname.slice('/api/ai/sessions/'.length));
    const body = await readJsonBody(req);
    try {
      const session = aiAssistant.renameSession(sid, body && body.title);
      sendJson(res, 200, { ok: true, session, sessions: aiAssistant.listSessions() });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'DELETE' && pathname === '/api/ai/sessions') {
    const result = aiAssistant.clearAllSessions();
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  if (req.method === 'DELETE' && pathname.startsWith('/api/ai/sessions/')) {
    const sid = decodeURIComponent(pathname.slice('/api/ai/sessions/'.length));
    try {
      const result = aiAssistant.deleteSession(sid);
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/ai/chat/abort') {
    const body = await readJsonBody(req);
    sendJson(res, 200, aiAssistant.abortSession((body && body.sessionId) || 'default'));
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/ai/chat') {
    const body = await readJsonBody(req);
    try {
      const result = await aiAssistant.chat({
        sessionId: (body && body.sessionId) || 'default',
        message: (body && body.message) || '',
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/ai/chat/stream') {
    const body = await readJsonBody(req);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    const reqAbort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        try { reqAbort.abort(new Error('CLIENT_DISCONNECTED')); } catch (_) {}
      }
    });
    const sendEvent = (ev, data) => {
      if (res.writableEnded || res.destroyed) return;
      try {
        res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch (_) {}
    };
    try {
      const result = await aiAssistant.chatStream({
        sessionId: (body && body.sessionId) || 'default',
        message: (body && body.message) || '',
        signal: reqAbort.signal,
        onEvent: (ev, data) => sendEvent(ev, data),
      });
      sendEvent('done', { ok: true, ...result, sessions: aiAssistant.listSessions() });
    } catch (err) {
      sendEvent('error', { ok: false, error: err.message || String(err) });
    } finally {
      if (!res.writableEnded) res.end();
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/ai/action/decide') {
    const body = await readJsonBody(req);
    try {
      const result = await aiAssistant.decideAction({
        sessionId: (body && body.sessionId) || 'default',
        actionId: (body && body.actionId) || '',
        decision: (body && body.decision) || '',
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/ai/action/decide/stream') {
    const body = await readJsonBody(req);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    const reqAbort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        try { reqAbort.abort(new Error('CLIENT_DISCONNECTED')); } catch (_) {}
      }
    });
    const sendEvent = (ev, data) => {
      if (res.writableEnded || res.destroyed) return;
      try {
        res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch (_) {}
    };
    try {
      const result = await aiAssistant.decideActionStream({
        sessionId: (body && body.sessionId) || 'default',
        actionId: (body && body.actionId) || '',
        decision: (body && body.decision) || '',
        signal: reqAbort.signal,
        onEvent: (ev, data) => sendEvent(ev, data),
      });
      sendEvent('done', { ok: true, ...result, sessions: aiAssistant.listSessions() });
    } catch (err) {
      sendEvent('error', { ok: false, error: err.message || String(err) });
    } finally {
      if (!res.writableEnded) res.end();
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/ai/session/clear') {
    const body = await readJsonBody(req);
    sendJson(res, 200, { ok: true, ...aiAssistant.clearSession((body && body.sessionId) || 'default') });
    return true;
  }

  if (req.method === 'GET' && pathname === '/ext-client.html') {
    const html = await fs.promises.readFile(EXT_CLIENT_HTML_PATH, 'utf8');
    sendHtmlWithSession(res, html);
    return true;
  }

  if (req.method === 'GET' && pathname === '/ext-capture.html') {
    const html = await fs.promises.readFile(EXT_CAPTURE_HTML_PATH, 'utf8');
    sendHtmlWithSession(res, html);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    sseClients.add(res);
    res.write(`event: connections\ndata: ${JSON.stringify(getConnectionsPayload())}\n\n`);
    res.write(`event: state\ndata: ${JSON.stringify(getActiveConnector().getSnapshot())}\n\n`);
    res.write(`event: saved-devices\ndata: ${JSON.stringify(savedDevices.list())}\n\n`);
    if (ctx.lastUsbDevices.length > 0) {
      res.write(`event: adb-devices\ndata: ${JSON.stringify(ctx.lastUsbDevices)}\n\n`);
    }
    if (ctx.lastMdnsServices.length > 0) {
      res.write(`event: adb-mdns\ndata: ${JSON.stringify(ctx.lastMdnsServices)}\n\n`);
    }
    res.write(`event: account\ndata: ${JSON.stringify(activeAccountMgr.getPublicAccount())}\n\n`);
    res.write(`event: qr-status\ndata: ${JSON.stringify(ctx.qrStatus)}\n\n`);
    res.write(
      `event: features\ndata: ${JSON.stringify({
        screenMirror: getCombinedMirrorStatus(),
        extScreen: getCombinedExtScreenStatus(),
        clipboard: clipboardSync.getStatus(),
        keyMouse: keyMouse.getStatus(),
        cameraShare: cameraShare.getStatus(),
        pcMode: pcMode.getStatus(),
        tws: vivoTws.getStatus(),
        stylus: vivoStylus.getStatus(),
        vdfs: vdfsManager.getStatus(),
        drive: webdavDrive.getStatus(),
        cloud: cloudManager.getStatus(),
      })}\n\n`
    );
    res.write(`event: keymouse-status\ndata: ${JSON.stringify(keyMouse.getStatus())}\n\n`);
    res.write(`event: camera-status\ndata: ${JSON.stringify(cameraShare.getStatus())}\n\n`);
    res.write(`event: pcmode-status\ndata: ${JSON.stringify(pcMode.getStatus())}\n\n`);
    res.write(`event: tws-status\ndata: ${JSON.stringify(vivoTws.getStatus())}\n\n`);
    res.write(`event: stylus-status\ndata: ${JSON.stringify(vivoStylus.getStatus())}\n\n`);
    res.write(`event: vdfs-status\ndata: ${JSON.stringify(vdfsManager.getStatus())}\n\n`);
    res.write(`event: drive-status\ndata: ${JSON.stringify(webdavDrive.getStatus())}\n\n`);
    res.write(`event: cloud-status\ndata: ${JSON.stringify(cloudManager.getStatus())}\n\n`);
    if (notesManager.activeRelay) {
      res.write(`event: note-relay\ndata: ${JSON.stringify(notesManager.activeRelay)}\n\n`);
    }
    res.write(`event: relay-status\ndata: ${JSON.stringify(taskRelay.getStatus())}\n\n`);
    if (transferTasks.length) {
      res.write(`event: transfer-list\ndata: ${JSON.stringify(transferTasks)}\n\n`);
    }
    res.write(`event: adb-music\ndata: ${JSON.stringify(adbMusic.getState())}\n\n`);
    res.write(`event: init-logs\ndata: ${JSON.stringify(logs)}\n\n`);
    const removeSseClient = () => {
      sseClients.delete(res);
    };
    req.on('close', removeSseClient);
    res.on('close', removeSseClient);
    res.on('error', removeSseClient);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/status') {
    if (activeAccountMgr.account && activeAccountMgr.account.openId && !activeAccountMgr.account.nickName) {
      await Promise.race([
        activeAccountMgr
          .refreshProfile()
          .then((r) => {
            if (r && r.updated) broadcastSse('account', r.account);
          })
          .catch(() => {}),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
    }
    const esStatus = await vivoesBridge.queryAdapter();
    const remotePcStatus = await remotePcService.getStatus().catch(() => ({ installed: false, dependsAvailable: false, exePath: '', source: 'error', running: false, readyState: 'stopped' }));
    ctx.lastRemotePcStatus = remotePcStatus;
    const componentHealth = getComponentHealthSnapshot({ esStatus, remotePcStatus });
    sendJson(res, 200, {
      ok: true,
      appVersion: APP_VERSION,
      appPrefs: appPrefs.get(),
      autoConnectSuspended: ctx.autoConnectSuspended,
      canAutoLaunch: typeof onApplyAutoLaunch === 'function',
      gpuDisabledAtLaunch: Boolean(gpuDisabledAtLaunch),
      canToggleGpuAcceleration: Boolean(canToggleGpuAcceleration),
      remotePc: remotePcStatus,
      componentHealth,
      adbPath: adbManager.adbPath,
      localIps: getLocalIpv4s(),
      es: esStatus,
      service: ctx.activeServiceManager
        ? ctx.activeServiceManager.getStatus()
        : {
          mode: esStatus.available ? 'external' : 'none',
          running: Boolean(esStatus.available),
          lastError: esStatus.available ? '' : (esStatus.error || ''),
        },
      account: activeAccountMgr.getPublicAccount(),
      canNativeLogin: Boolean(onOpenLoginWindow),
      qrStatus: ctx.qrStatus,
      features: {
        screenMirror: getCombinedMirrorStatus(),
        extScreen: getCombinedExtScreenStatus(),
        clipboard: clipboardSync.getStatus(),
        keyMouse: keyMouse.getStatus(),
        cameraShare: cameraShare.getStatus(),
        pcMode: pcMode.getStatus(),
        tws: vivoTws.getStatus(),
        stylus: vivoStylus.getStatus(),
        vdfs: vdfsManager.getStatus(),
        drive: webdavDrive.getStatus(),
        cloud: cloudManager.getStatus(),
      },
      vdfs: vdfsManager.getStatus(),
      drive: webdavDrive.getStatus(),
      cloud: cloudManager.getStatus(),
      callbackServer: callbackServer.getStatus(),
      activeSlot: ctx.activeSlot,
      connections: getConnectionsPayload(),
      connection: getActiveConnector().getSnapshot(),
      transfers: transferTasks,
      notesStatus: notesManager.getStatus(),
      calendarStatus: calendarManager.getStatus(),
      relay: taskRelay.getStatus(),
      usbDevices: ctx.lastUsbDevices,
      lanDevices: ctx.lastLanDevices,
      esDevices: ctx.lastEsDevices,
      savedDevices: savedDevices.list(),
      music: adbMusic.getState(),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/active-slot') {
    const body = await readJsonBody(req);
    const reqSlot = String(body.slot || '').trim();
    if (!reqSlot || (!registry.has(reqSlot) && reqSlot !== 'phone' && reqSlot !== 'pad')) {
      sendJson(res, 400, { ok: false, error: `未知设备通道: ${reqSlot || '(空)'}` });
      return true;
    }
    registry.ensureSlot(reqSlot);
    ctx.activeSlot = reqSlot;
    broadcastConnections();
    if (adbMusic) adbMusic.notifyDevicesChanged();
    sendJson(res, 200, { ok: true, activeSlot: ctx.activeSlot, connections: getConnectionsPayload() });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/app/info') {
    sendJson(res, 200, {
      ok: true,
      name: 'vivo 轻连',
      version: APP_VERSION,
      author: 'HanTangQWQ',
      authorUrl: AUTHOR_URL,
      repoUrl: REPO_URL,
      releasesUrl: `${REPO_URL}/releases`,
      prefs: appPrefs.get(),
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/app/prefs') {
    sendJson(res, 200, {
      ok: true,
      prefs: appPrefs.get(),
      canAutoLaunch: typeof onApplyAutoLaunch === 'function',
      gpuDisabledAtLaunch: Boolean(gpuDisabledAtLaunch),
      canToggleGpuAcceleration: Boolean(canToggleGpuAcceleration),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/app/prefs') {
    const body = await readJsonBody(req);
    const prev = appPrefs.get();
    const next = appPrefs.update(body || {});
    const touchesAutoLaunch = Boolean(body && (body.autoLaunch !== undefined || body.autoLaunchMinimized !== undefined));
    let autoLaunchResult = null;
    if (touchesAutoLaunch && typeof onApplyAutoLaunch === 'function') {
      try {
        autoLaunchResult = await onApplyAutoLaunch(next);
        if (autoLaunchResult && autoLaunchResult.ok === false) {
          throw new Error(autoLaunchResult.error || '设置开机自启动失败');
        }
      } catch (err) {
        appPrefs.update({
          autoLaunch: prev.autoLaunch,
          autoLaunchMinimized: prev.autoLaunchMinimized,
        });
        sendJson(res, 500, {
          ok: false,
          error: err && err.message ? err.message : '设置开机自启动失败',
          prefs: appPrefs.get(),
          canAutoLaunch: true,
          gpuDisabledAtLaunch: Boolean(gpuDisabledAtLaunch),
          canToggleGpuAcceleration: Boolean(canToggleGpuAcceleration),
        });
        return true;
      }
    }
    if (typeof onAppPrefsChanged === 'function') {
      try {
        onAppPrefsChanged(next);
      } catch (_) {
        // ignore observer error
      }
    }
    broadcastSse('app-prefs', next);
    if (Boolean(next.demoMode) !== Boolean(prev.demoMode)) {
      evaluateBatteryAndTray();
      if (adbMusic) adbMusic.setDemoMode(Boolean(next.demoMode));
    }
    if (next.musicLyricsProvider !== prev.musicLyricsProvider && adbMusic && typeof adbMusic.invalidateLyricsCacheAndRefresh === 'function') {
      adbMusic.invalidateLyricsCacheAndRefresh();
    }
    if (adbMusicVisualizer) adbMusicVisualizer.syncState();
    if (next.autoWirelessAdb && !prev.autoWirelessAdb) {
      if ((Number(next.wirelessAdbNotFoundHintCount) || 0) > 0) {
        const resetPrefs = appPrefs.update({ wirelessAdbNotFoundHintCount: 0 });
        broadcastSse('app-prefs', resetPrefs);
      }
      for (const [s, c] of registry.entries()) {
        if (c && c.status === 'connected' && c.mode !== 'adb' && !(adbBindings.get(s)?.wirelessSerial)) {
          autoConnectWirelessAdbForSlot(s, c, { force: false }).catch(() => {});
        }
      }
    }
    if (next.autoClipboardSync && !prev.autoClipboardSync) {
      const clipSt = clipboardSync.getStatus();
      for (const [s, c] of registry.entries()) {
        const isDemoConn = c && (c.mode === 'demo' || Boolean(c.deviceInfo && c.deviceInfo.isDemoDevice));
        const enabled = Boolean(clipSt && clipSt.slots && clipSt.slots[s] && clipSt.slots[s].enabled);
        if (c && c.status === 'connected' && !isDemoConn && !enabled) {
          clipboardSync.setSlotEnabled(s, true);
        }
      }
    }
    if (next.clipboardImageSync !== prev.clipboardImageSync) {
      clipboardSync.setImageSyncEnabled(next.clipboardImageSync !== false);
    }
    if (body.clipboardImageSyncSlots && typeof body.clipboardImageSyncSlots === 'object') {
      const slotMap = next.clipboardImageSyncSlots || {};
      for (const [s, enabled] of Object.entries(slotMap)) {
        clipboardSync.setSlotImageEnabled(s, Boolean(enabled));
      }
    }
    sendJson(res, 200, {
      ok: true,
      prefs: next,
      canAutoLaunch: typeof onApplyAutoLaunch === 'function',
      gpuDisabledAtLaunch: Boolean(gpuDisabledAtLaunch),
      canToggleGpuAcceleration: Boolean(canToggleGpuAcceleration),
      ...(autoLaunchResult ? { autoLaunchResult } : {}),
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/system/accent-color') {
    let color = '';
    let source = '';
    if (typeof getSystemAccentColor === 'function') {
      try {
        const raw = String(await getSystemAccentColor() || '').trim();
        const m = raw.match(/^#?([0-9a-f]{6})/i);
        if (m) {
          color = `#${m[1].toLowerCase()}`;
          source = 'electron';
        }
      } catch (_) {}
    }
    if (!color && process.platform === 'win32') {
      color = await readWindowsRegistryAccentColor();
      if (color) source = 'registry';
    }
    sendJson(res, 200, { ok: true, supported: Boolean(color), color: color || '', source });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/app/wallpaper') {
    const prefs = appPrefs.get();
    if (!prefs.wallpaperFile) {
      sendJson(res, 404, { ok: false, error: '未设置自定义壁纸' });
      return true;
    }
    const targetPath = path.join(wallpaperDir, path.basename(prefs.wallpaperFile));
    if (!fs.existsSync(targetPath)) {
      sendJson(res, 404, { ok: false, error: '壁纸文件不存在' });
      return true;
    }
    const buf = await fs.promises.readFile(targetPath);
    const safeMime = WALLPAPER_MIME_EXT[String(prefs.wallpaperMime || '').toLowerCase()]
      ? String(prefs.wallpaperMime).toLowerCase()
      : 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': safeMime,
      'Content-Length': buf.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    res.end(buf);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/app/wallpaper') {
    const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    let buffer = null;
    let mime = '';
    if (contentType === 'application/json') {
      const body = await readJsonBody(req, 42 * 1024 * 1024);
      const decoded = decodeDataUrlBuffer(body && body.dataUrl);
      if (!decoded || !decoded.buffer || !decoded.buffer.length) {
        sendJson(res, 400, { ok: false, error: '无效的壁纸图片数据' });
        return true;
      }
      buffer = decoded.buffer;
      mime = String(decoded.mimeType || '').toLowerCase();
    } else {
      mime = contentType;
      buffer = await readBinaryBody(req, 30 * 1024 * 1024);
    }
    if (mime === 'image/jpg') mime = 'image/jpeg';
    const ext = WALLPAPER_MIME_EXT[mime];
    if (!ext || !buffer || !buffer.length) {
      sendJson(res, 400, { ok: false, error: '仅支持 PNG / JPG / WebP / GIF / BMP / AVIF 图片格式' });
      return true;
    }
    fs.mkdirSync(wallpaperDir, { recursive: true });
    const prevFile = appPrefs.get().wallpaperFile;
    const fileName = `wallpaper-${Date.now()}.${ext}`;
    const destPath = path.join(wallpaperDir, fileName);
    await fs.promises.writeFile(destPath, buffer);
    if (prevFile && prevFile !== fileName) {
      const oldPath = path.join(wallpaperDir, path.basename(prevFile));
      fs.promises.unlink(oldPath).catch(() => {});
    }
    const prefs = appPrefs.update({
      wallpaperEnabled: true,
      wallpaperFile: fileName,
      wallpaperMime: mime,
    });
    sendJson(res, 200, { ok: true, url: `/api/app/wallpaper?v=${encodeURIComponent(fileName)}`, prefs });
    return true;
  }

  if (req.method === 'DELETE' && pathname === '/api/app/wallpaper') {
    const prevFile = appPrefs.get().wallpaperFile;
    if (prevFile) {
      const oldPath = path.join(wallpaperDir, path.basename(prevFile));
      await fs.promises.unlink(oldPath).catch(() => {});
    }
    const curPrefs = appPrefs.get();
    const delPatch = {
      wallpaperEnabled: false,
      wallpaperFile: '',
      wallpaperMime: '',
      wallpaperAccent: '',
      wallpaperPalette: [],
      wallpaperPreset: null,
    };
    if (curPrefs.accentSource === 'wallpaper') {
      delPatch.accentSource = 'manual';
    }
    const prefs = appPrefs.update(delPatch);
    sendJson(res, 200, { ok: true, prefs });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/app/font') {
    const prefs = appPrefs.get();
    if (!prefs.customFontFile) {
      sendJson(res, 404, { ok: false, error: '未导入自定义字体' });
      return true;
    }
    const targetPath = path.join(fontDir, path.basename(prefs.customFontFile));
    if (!fs.existsSync(targetPath)) {
      sendJson(res, 404, { ok: false, error: '字体文件不存在' });
      return true;
    }
    const buf = await fs.promises.readFile(targetPath);
    const allowedFontMimes = new Set(['font/ttf', 'font/otf', 'font/woff', 'font/woff2', 'application/font-woff', 'application/font-woff2']);
    const rawFontMime = String(prefs.customFontMime || '').toLowerCase();
    const safeFontMime = allowedFontMimes.has(rawFontMime) ? rawFontMime : 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': safeFontMime,
      'Content-Length': buf.length,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buf);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/app/font') {
    const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    let buffer = null;
    let mime = '';
    let rawName = '';
    if (contentType === 'application/json') {
      const body = await readJsonBody(req, 48 * 1024 * 1024);
      const decoded = decodeDataUrlBuffer(body && body.dataUrl);
      if (!decoded || !decoded.buffer || !decoded.buffer.length) {
        sendJson(res, 400, { ok: false, error: '无效的字体文件数据' });
        return true;
      }
      buffer = decoded.buffer;
      mime = String(decoded.mimeType || '').toLowerCase();
      rawName = String((body && body.fileName) || '').trim();
    } else {
      mime = contentType;
      const hdrName = String(req.headers['x-font-name'] || '').trim();
      try { rawName = hdrName ? decodeURIComponent(hdrName) : ''; } catch (_) { rawName = hdrName; }
      buffer = await readBinaryBody(req, 35 * 1024 * 1024);
    }
    const detected = detectFontFormat(buffer, rawName, mime);
    if (!detected || !buffer || !buffer.length) {
      sendJson(res, 400, { ok: false, error: '仅支持 TTF / OTF / WOFF / WOFF2 字体文件' });
      return true;
    }
    fs.mkdirSync(fontDir, { recursive: true });
    const prevFile = appPrefs.get().customFontFile;
    const fileName = `custom-font-${Date.now()}.${detected.ext}`;
    const destPath = path.join(fontDir, fileName);
    await fs.promises.writeFile(destPath, buffer);
    if (prevFile && prevFile !== fileName) {
      const oldPath = path.join(fontDir, path.basename(prevFile));
      fs.promises.unlink(oldPath).catch(() => {});
    }
    const baseName = rawName ? path.basename(rawName, path.extname(rawName)).trim() : '';
    const displayName = baseName || '自定义字体';
    const prefs = appPrefs.update({
      fontFamily: 'custom',
      customFontFile: fileName,
      customFontName: displayName,
      customFontMime: detected.mime,
    });
    broadcastSse('app-prefs', prefs);
    sendJson(res, 200, { ok: true, url: `/api/app/font?v=${encodeURIComponent(fileName)}`, prefs });
    return true;
  }

  if (req.method === 'DELETE' && pathname === '/api/app/font') {
    const prev = appPrefs.get();
    if (prev.customFontFile) {
      const oldPath = path.join(fontDir, path.basename(prev.customFontFile));
      await fs.promises.unlink(oldPath).catch(() => {});
    }
    const prefs = appPrefs.update({
      customFontFile: '',
      customFontName: '',
      customFontMime: '',
      ...(prev.fontFamily === 'custom' ? { fontFamily: '' } : {}),
    });
    broadcastSse('app-prefs', prefs);
    sendJson(res, 200, { ok: true, prefs });
    return true;
  }

  const disconnectAllAndStopFeatures = async ({ markManual = true } = {}) => {
    const disconnectedSlots = [];
    const disconnectedWireless = [];
    const wirelessSerials = new Set();

    for (const [s, binding] of adbBindings.entries()) {
      if (binding && binding.wirelessSerial) wirelessSerials.add(String(binding.wirelessSerial));
    }
    for (const d of ctx.lastUsbDevices) {
      if (d && d.serial && (/:\d+$/.test(String(d.serial)) || d.transport === 'wireless')) {
        wirelessSerials.add(String(d.serial));
      }
    }
    for (const [s, c] of registry.entries()) {
      if (c && c.status === 'connected') {
        disconnectedSlots.push(s);
        if (c.serial && /:\d+$/.test(String(c.serial))) wirelessSerials.add(String(c.serial));
        if (markManual) {
          const di = c.deviceInfo || {};
          const matched = savedDevices.findMatching({
            hardwareId: c.hardwareId || di.hardwareId || '',
            deviceId: c.connectedDeviceId || di.phoneBleId || '',
            serial: c.serial || '',
            ip: c.ip || di.wlanIp || '',
          });
          if (matched && matched.id) manualDisconnectedIds.add(matched.id);
        }
      }
    }
    if (markManual) {
      for (const d of savedDevices.list()) {
        if (d && d.id) manualDisconnectedIds.add(d.id);
      }
    }

    try { if (pcMode && typeof pcMode.stop === 'function') pcMode.stop('all', 'disconnect-all'); } catch (_) {}
    try { if (cameraShare && typeof cameraShare.stop === 'function') cameraShare.stop('disconnect-all'); } catch (_) {}
    try { if (keyMouse && typeof keyMouse.stopProcess === 'function') await keyMouse.stopProcess(); } catch (_) {}
    try { if (webMirror && typeof webMirror.stop === 'function') webMirror.stop('all'); } catch (_) {}
    try { if (screenMirror && typeof screenMirror.stop === 'function') screenMirror.stop('all'); } catch (_) {}
    try { if (extScreen && typeof extScreen.stop === 'function') extScreen.stop('all'); } catch (_) {}
    try { if (webExtScreen && typeof webExtScreen.stop === 'function') webExtScreen.stop('all'); } catch (_) {}
    try { if (extTouchInput && typeof extTouchInput.stop === 'function') extTouchInput.stop(); } catch (_) {}
    try { if (activeQrConnect && typeof activeQrConnect.cancel === 'function') activeQrConnect.cancel(); } catch (_) {}
    try { if (vivoTws && typeof vivoTws.disconnect === 'function') await vivoTws.disconnect(); } catch (_) {}

    await Promise.all(registry.values().map((c) => c.disconnect(false).catch(() => {})));
    for (const key of registry.keys()) {
      registry.removeExtraSlot(key);
    }
    ctx.activeSlot = 'phone';

    for (const ser of wirelessSerials) {
      try {
        if (typeof adbManager.disconnectWireless === 'function') {
          await adbManager.disconnectWireless(ser);
        }
        disconnectedWireless.push(ser);
      } catch (_) {}
    }
    adbBindings.clear();

    if (cloudManager && typeof cloudManager.disconnectAll === 'function') {
      await cloudManager.disconnectAll().catch(() => {});
    }
    broadcastConnections();
    broadcastSse('saved-devices', savedDevices.list());
    return { disconnectedSlots, disconnectedWireless };
  };

  if (req.method === 'POST' && pathname === '/api/app/command/demo-device') {
    const body = await readJsonBody(req);
    const action = String((body && body.action) || 'add').trim().toLowerCase();
    if (action === 'remove') {
      const removedSlots = [];
      for (const [slotKey, c] of registry.entries()) {
        if (resetDemoConnector(slotKey, c)) removedSlots.push(slotKey);
      }
      if (!registry.has(ctx.activeSlot) || removedSlots.includes(ctx.activeSlot)) {
        const nextConnected = registry.entries().find(([, c]) => c && c.status === 'connected');
        ctx.activeSlot = nextConnected ? nextConnected[0] : 'phone';
      }
      broadcastConnections();
      sendJson(res, 200, {
        ok: true,
        action: 'remove',
        removedSlots,
        activeSlot: ctx.activeSlot,
        connections: getConnectionsPayload(),
      });
      return true;
    }

    const rawKind = String((body && body.kind) || 'phone').trim().toLowerCase();
    const kind = (rawKind === 'pad' || rawKind === 'fold' || rawKind === 'flip') ? rawKind : 'phone';
    const rawFs = String((body && body.foldState) || '').trim().toLowerCase();
    const foldState = kind === 'fold'
      ? (rawFs === 'closed' || rawFs === 'close' || rawFs === 'off' || rawFs === 'folded' ? 'closed' : 'open')
      : (kind === 'flip' ? (rawFs === 'closed' || rawFs === 'close' || rawFs === 'off' ? 'closed' : 'open') : '');

    const GB = 1024 * 1024 * 1024;
    const presets = {
      phone: {
        mobileDeviceName: 'vivo X200 Pro（演示）',
        mobileBrand: 'vivo',
        brand: 'vivo',
        brandLabel: 'vivo',
        product: 'V2405A',
        androidVersion: '15',
        deviceType: 'phone',
        formFactor: 'phone',
        foldState: '',
        widthPixels: 1260,
        heightPixels: 2800,
        batteryLevel: 86,
        batteryCharging: false,
        totalByte: 512 * GB,
        availableByte: 298 * GB,
      },
      pad: {
        mobileDeviceName: 'iQOO Pad5 Pro（演示）',
        mobileBrand: 'iQOO',
        brand: 'iQOO',
        brandLabel: 'iQOO',
        product: 'iPA2575',
        androidVersion: '15',
        deviceType: 'pad',
        formFactor: 'pad',
        foldState: '',
        widthPixels: 3096,
        heightPixels: 2064,
        batteryLevel: 78,
        batteryCharging: false,
        totalByte: 256 * GB,
        availableByte: 164 * GB,
      },
      fold_open: {
        mobileDeviceName: 'vivo X Fold5（展开 · 演示）',
        mobileBrand: 'vivo',
        brand: 'vivo',
        brandLabel: 'vivo',
        product: 'V2436A',
        androidVersion: '15',
        deviceType: 'phone',
        formFactor: 'fold',
        foldState: 'open',
        widthPixels: 2200,
        heightPixels: 2480,
        batteryLevel: 91,
        batteryCharging: false,
        totalByte: 512 * GB,
        availableByte: 340 * GB,
      },
      fold_closed: {
        mobileDeviceName: 'vivo X Fold5（折叠 · 演示）',
        mobileBrand: 'vivo',
        brand: 'vivo',
        brandLabel: 'vivo',
        product: 'V2436A',
        androidVersion: '15',
        deviceType: 'phone',
        formFactor: 'fold',
        foldState: 'closed',
        widthPixels: 1172,
        heightPixels: 2748,
        batteryLevel: 91,
        batteryCharging: false,
        totalByte: 512 * GB,
        availableByte: 340 * GB,
      },
      flip: {
        mobileDeviceName: 'vivo X Flip（演示）',
        mobileBrand: 'vivo',
        brand: 'vivo',
        brandLabel: 'vivo',
        product: 'V2256A',
        androidVersion: '15',
        deviceType: 'phone',
        formFactor: 'flip',
        foldState: 'open',
        widthPixels: 1080,
        heightPixels: 2520,
        batteryLevel: 82,
        batteryCharging: false,
        totalByte: 256 * GB,
        availableByte: 148 * GB,
      },
    };
    const presetKey = kind === 'fold' ? (foldState === 'closed' ? 'fold_closed' : 'fold_open') : kind;
    const info = { ...presets[presetKey], isDemoDevice: true };

    const ratioRaw = String((body && body.ratio) || '').trim();
    const rm = ratioRaw.match(/^(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)$/i);
    if (rm) {
      const a = Number(rm[1]);
      const b = Number(rm[2]);
      if (a > 0 && b > 0) {
        const minR = Math.min(a, b);
        const maxR = Math.max(a, b);
        const aspect = Math.max(1.0, Math.min(2.6, maxR / minR));
        if (kind === 'pad') {
          info.heightPixels = 2000;
          info.widthPixels = Math.round(2000 * aspect);
        } else {
          info.widthPixels = 1080;
          info.heightPixels = Math.round(1080 * aspect);
        }
      }
    }

    const { slot, connector: demoConn } = registry.allocateSlot({ deviceType: info.deviceType });
    demoConn.status = 'connected';
    demoConn.mode = 'demo';
    demoConn.scheme = 'demo';
    demoConn.wsScheme = 'demo';
    demoConn.isAdbOnly = false;
    demoConn.deviceType = info.deviceType;
    demoConn.ip = '127.0.0.1';
    demoConn.port = 0;
    demoConn.serial = '';
    demoConn.hardwareId = '';
    demoConn.connectedAt = Date.now();
    demoConn.connectedDeviceId = `demo_${slot}_${Date.now()}`;
    demoConn.deviceInfo = info;
    ctx.activeSlot = slot;
    broadcastConnections();
    sendJson(res, 200, {
      ok: true,
      action: 'add',
      slot,
      activeSlot: ctx.activeSlot,
      device: info,
      connections: getConnectionsPayload(),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/app/command/disconnect-all') {
    ctx.autoConnectSuspended = true;
    const { disconnectedSlots, disconnectedWireless } = await disconnectAllAndStopFeatures({ markManual: true });
    pushLog({
      time: new Date().toISOString(),
      level: 'info',
      tag: 'CMD',
      message: `已执行 /disconnect：断开 ${disconnectedSlots.length} 个设备通道，${disconnectedWireless.length} 个无线 ADB，已暂停自动连接`,
    });
    sendJson(res, 200, {
      ok: true,
      autoConnectSuspended: true,
      disconnectedSlots,
      disconnectedWireless,
      connections: getConnectionsPayload(),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/app/restart-dependencies') {
    const steps = [];
    if (typeof onRestartDependencies === 'function') {
      try {
        await onRestartDependencies();
        steps.push('已重启本地服务与鉴权桥接');
      } catch (err) {
        sendJson(res, 500, { ok: false, error: (err && err.message) || '重启依赖服务失败', steps });
        return true;
      }
    } else {
      try {
        if (ctx.activeServiceManager && typeof ctx.activeServiceManager.stop === 'function') {
          ctx.activeServiceManager.stop();
        }
        if (vivoesAuthServer && typeof vivoesAuthServer.stop === 'function') {
          await vivoesAuthServer.stop().catch(() => {});
          if (typeof vivoesAuthServer.start === 'function') await vivoesAuthServer.start();
        }
        if (callbackServer && typeof callbackServer.stop === 'function') {
          await callbackServer.stop().catch(() => {});
          if (typeof callbackServer.start === 'function') await callbackServer.start();
        }
        steps.push('已重启内置依赖服务');
      } catch (err) {
        sendJson(res, 500, { ok: false, error: (err && err.message) || '重启内置依赖服务失败', steps });
        return true;
      }
    }
    pushLog({
      time: new Date().toISOString(),
      level: 'info',
      tag: 'ES',
      message: `已执行依赖服务重启/同步（${steps.join('；')}）`,
    });
    sendJson(res, 200, { ok: true, steps });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/app/command/restart') {
    const body = await readJsonBody(req);
    const mode = body && body.mode === 'all' ? 'all' : 'app';
    ctx.autoConnectSuspended = false;
    const steps = [];

    if (mode === 'all') {
      await disconnectAllAndStopFeatures({ markManual: false });
      steps.push('已断开所有设备并停止投屏/协同组件');
      try {
        if (typeof adbManager.runAdb === 'function') {
          await adbManager.runAdb(['kill-server'], 6000);
          await adbManager.runAdb(['start-server'], 8000);
          steps.push('已重启 ADB 服务');
        }
      } catch (err) {
        steps.push(`ADB 重启跳过/失败: ${err.message}`);
      }
      if (typeof onRestartDependencies === 'function') {
        try {
          await onRestartDependencies();
          steps.push('已重启本地服务与鉴权桥接');
        } catch (err) {
          steps.push(`依赖重启异常: ${err.message}`);
        }
      } else {
        try {
          if (ctx.activeServiceManager && typeof ctx.activeServiceManager.stop === 'function') ctx.activeServiceManager.stop();
          if (vivoesAuthServer && typeof vivoesAuthServer.stop === 'function') {
            await vivoesAuthServer.stop().catch(() => {});
            if (typeof vivoesAuthServer.start === 'function') await vivoesAuthServer.start();
          }
          steps.push('已重启内置依赖');
        } catch (err) {
          steps.push(`内置依赖重启异常: ${err.message}`);
        }
      }
      thumbCache.clear();
      autoWirelessAttempted.clear();
      manualDisconnectedIds.clear();
      steps.push('已清理运行时缓存');
      if (typeof onRestartApp !== 'function' && callbackServer) {
        try {
          await callbackServer.stop().catch(() => {});
          await callbackServer.start();
          steps.push('已重启回调服务');
        } catch (err) {
          steps.push(`回调服务重启异常: ${err.message}`);
        }
      }
    }

    pushLog({
      time: new Date().toISOString(),
      level: 'info',
      tag: 'CMD',
      message: `已执行 /restart${mode === 'all' ? ' all' : ''}（${steps.join('；') || '准备重启主程序'}）`,
    });
    const restarting = typeof onRestartApp === 'function';
    if (restarting) onRestartApp({ mode });
    sendJson(res, 200, { ok: true, mode, steps, restarting });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/app/data-dir') {
    sendJson(res, 200, { ok: true, ...getDataDirStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/app/data-dir') {
    const body = await readJsonBody(req);
    if (!dataDirManager || typeof dataDirManager.setCustomDir !== 'function') {
      sendJson(res, 501, { ok: false, error: '当前运行模式不支持修改存储目录' });
      return true;
    }
    const dirPath = String((body && body.dirPath) || '').trim();
    const migrate = body && body.migrate === false ? false : true;
    const result = dataDirManager.setCustomDir(dirPath, { migrate });
    if (!result.ok) {
      sendJson(res, 400, result);
      return true;
    }
    pushLog({
      time: new Date().toISOString(),
      level: 'info',
      tag: 'STORAGE',
      message: result.customDir
        ? `已设置同步数据与缓存目录为: ${result.customDir}（重启后生效）`
        : `已恢复同步数据与缓存目录为默认安装目录: ${result.defaultDir}（重启后生效）`,
    });
    sendJson(res, 200, result);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/app/data-dir/open') {
    const body = await readJsonBody(req);
    const targetDir = String((body && body.dirPath) || '').trim() || getDataDirStatus().activeDir;
    try {
      fs.mkdirSync(targetDir, { recursive: true });
      const child = spawn('explorer.exe', [targetDir], { detached: true, stdio: 'ignore' });
      child.unref();
      sendJson(res, 200, { ok: true, dirPath: targetDir });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err && err.message ? err.message : String(err) });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/app/command/factory-reset') {
    const body = await readJsonBody(req);
    if (!body || body.confirm !== true) {
      sendJson(res, 400, { ok: false, error: '必须明确确认后才能恢复出厂默认' });
      return true;
    }
    const preservedTransferDir = resolvePcReceiveDir(ctx.customReceiveDir).saveDir;
    const cleared = [];

    await disconnectAllAndStopFeatures({ markManual: false });
    try { if (vivoTws && typeof vivoTws.stop === 'function') vivoTws.stop(); } catch (_) {}
    try { if (vivoStylus && typeof vivoStylus.stop === 'function') vivoStylus.stop(); } catch (_) {}

    // Reset preferences, wallpapers, and imported fonts (NEVER touch transferred files!)
    appPrefs.reset();
    if (adbMusic) adbMusic.setDemoMode(false);
    if (adbMusicVisualizer) adbMusicVisualizer.syncState();
    cleared.push('app-prefs');
    const removeDirSafe = (dir) => {
      try {
        if (dir && fs.existsSync(dir)) {
          fs.rmSync(dir, { recursive: true, force: true });
          return true;
        }
      } catch (_) {}
      return false;
    };
    if (removeDirSafe(wallpaperDir)) cleared.push('wallpapers');
    if (removeDirSafe(fontDir)) cleared.push('fonts');
    if (removeDirSafe(dragOutRoot)) cleared.push('dragout-temp');
    if (removeDirSafe(openCacheDir)) cleared.push('open-cache');

    // Clear saved devices & caches
    savedDevices.clear();
    cleared.push('saved-devices');
    manualDisconnectedIds.clear();
    autoWirelessAttempted.clear();
    thumbCache.clear();
    ctx.autoConnectSuspended = false;
    ctx.customReceiveDir = '';

    // Reset AI assistant config & persisted sessions
    if (aiAssistant && typeof aiAssistant.resetAll === 'function') {
      aiAssistant.resetAll();
      cleared.push('ai-assistant');
    }

    // Logout & delete local account credentials
    if (activeAccountMgr && typeof activeAccountMgr.logout === 'function') {
      await activeAccountMgr.logout({ vivoesBridge }).catch(() => {});
      cleared.push('account');
    }
    if (notesManager && typeof notesManager.clearAccountState === 'function') notesManager.clearAccountState();
    if (calendarManager && typeof calendarManager.clearAccountState === 'function') calendarManager.clearAccountState();
    if (albumManager && typeof albumManager.clearAccountState === 'function') albumManager.clearAccountState();
    if (recorderManager && typeof recorderManager.clearAccountState === 'function') recorderManager.clearAccountState();

    // Reset task relay in-memory config BEFORE deleting config files so updateConfig does not recreate relay-config.json
    if (taskRelay && typeof taskRelay.updateConfig === 'function') {
      try { taskRelay.updateConfig({ ...DEFAULT_RELAY_CONFIG }); } catch (_) {}
    }
    const unlinkSafe = (p, label) => {
      try {
        if (p && fs.existsSync(p)) {
          fs.unlinkSync(p);
          cleared.push(label);
        }
      } catch (_) {}
    };
    unlinkSafe(relayConfigPath, 'relay-config');
    unlinkSafe(cloudOptions && cloudOptions.storePath, 'cloud-devices');
    unlinkSafe(keyMouseOptions && keyMouseOptions.configPath, 'keymouse-config');
    unlinkSafe(cameraShareOptions && cameraShareOptions.configPath, 'camera-config');
    unlinkSafe(pcModeOptions && pcModeOptions.configPath, 'pcmode-config');

    if (typeof onFactoryReset === 'function') {
      await onFactoryReset().catch(() => {});
      cleared.push('electron-caches');
    }

    const freshPrefs = appPrefs.get();
    broadcastSse('app-prefs', freshPrefs);
    broadcastConnections();
    broadcastSse('saved-devices', savedDevices.list());

    const restarting = typeof onRestartApp === 'function';
    if (restarting) onRestartApp({ mode: 'factory-reset' });
    sendJson(res, 200, {
      ok: true,
      preservedTransferDir,
      cleared,
      prefs: freshPrefs,
      restarting,
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/app/reveal-setup-script') {
    const scriptPath = resolveSetupScriptPath();
    if (!scriptPath) {
      sendJson(res, 404, { ok: false, error: '当前目录未找到 setup-components.ps1' });
      return true;
    }
    if (onShowItemInFolder) {
      try {
        onShowItemInFolder(scriptPath);
      } catch (_) {
        // best-effort reveal
      }
    }
    sendJson(res, 200, { ok: true, path: scriptPath, revealed: Boolean(onShowItemInFolder) });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/app/check-update') {
    const result = await checkForUpdates({
      currentVersion: APP_VERSION,
      apiBaseUrl: updateApiBaseUrl,
    });
    sendJson(res, 200, result);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/logs/export') {
    const defaultName = buildDefaultLogFileName();
    const content = formatLogsExportText();
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${defaultName}"`,
      'Cache-Control': 'no-store',
    });
    res.end(content, 'utf8');
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/logs/export') {
    const body = await readJsonBody(req).catch(() => ({}));
    const choosePath = body.choosePath !== false;
    let targetPath = String(body.targetPath || '').trim();
    const defaultName = buildDefaultLogFileName();
    const content = formatLogsExportText();
    if (!targetPath && choosePath && onSaveFileDialog) {
      const defaultDir = resolvePcReceiveDir(ctx.customReceiveDir).saveDir;
      const chosen = await onSaveFileDialog(path.join(defaultDir, defaultName));
      if (!chosen) {
        sendJson(res, 200, { ok: false, canceled: true });
        return true;
      }
      targetPath = chosen;
    }
    if (targetPath) {
      if (isUncPath(targetPath) || targetPath.includes('\0')) {
        sendJson(res, 400, { ok: false, error: '拒绝写入网络 UNC 或非法路径' });
        return true;
      }
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, content, 'utf8');
      sendJson(res, 200, {
        ok: true,
        filePath: targetPath,
        filename: path.basename(targetPath),
        count: logs.length,
      });
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      downloadUrl: '/api/logs/export',
      filename: defaultName,
      count: logs.length,
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/remote-pc/status') {
    const force = urlObj.searchParams.get('refresh') === '1';
    const status = await remotePcService.getStatus({ force });
    sendJson(res, 200, { ok: true, ...status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/remote-pc/start') {
    try {
      const status = await remotePcService.start();
      sendJson(res, 200, { ok: true, ...status });
    } catch (err) {
      sendJson(res, err.statusCode === 404 ? 404 : 500, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/remote-pc/stop') {
    try {
      const status = await remotePcService.stop();
      sendJson(res, 200, { ok: true, ...status });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/remote-pc/refresh-password') {
    try {
      const status = await remotePcService.refreshTempPassword();
      sendJson(res, 200, { ok: true, ...status });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/remote-pc/disconnect-session') {
    const result = remotePcService.disconnectSession();
    sendJson(res, result.ok ? 200 : 400, result);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/remote-pc/config') {
    const body = await readJsonBody(req).catch(() => ({}));
    try {
      const status = await remotePcService.updateConfigAsync({
        audioEnabled: body.audioEnabled,
        autoLockScreen: body.autoLockScreen,
        verificationType: body.verificationType,
        updateFrequency: body.updateFrequency,
        customPassword: body.customPassword,
        receiveFilesPath: body.receiveFilesPath,
        autoStart: body.autoStart,
        preventSleep: body.preventSleep,
      });
      sendJson(res, 200, { ok: true, ...status });
    } catch (err) {
      sendJson(res, err.statusCode === 400 ? 400 : 500, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/remote-pc/launch') {
    const body = await readJsonBody(req).catch(() => ({}));
    try {
      const result = await remotePcDetector.launch({ theme: body.theme || 'dark' });
      pushLog({
        time: new Date().toISOString(),
        level: 'info',
        tag: 'REMOTE-PC',
        message: `已启动 vivo 远控 PC: ${result.exePath}`,
      });
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, err.statusCode === 404 ? 404 : 500, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/account') {
    sendJson(res, 200, {
      ok: true,
      account: activeAccountMgr.getPublicAccount(),
      canNativeLogin: Boolean(onOpenLoginWindow),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/account/login') {
    if (!onOpenLoginWindow) {
      sendJson(res, 400, {
        ok: false,
        error: '内置账号登录仅在桌面客户端 (.exe) 中可用，当前浏览器模式下请使用免登录「局域网扫码连接」或「USB 有线」。',
      });
      return true;
    }
    await onOpenLoginWindow();
    const pub = activeAccountMgr.getPublicAccount();
    remotePcService.syncAccount(activeAccountMgr.account);
    broadcastSse('account', pub);
    pushLog({
      time: new Date().toISOString(),
      level: 'info',
      tag: 'ACCOUNT',
      message: `vivo 账号已登录: ${pub.nickName || pub.phone || pub.openId}`,
    });
    sendJson(res, 200, { ok: true, account: pub });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/account/logout') {
    const pub = await activeAccountMgr.logout({ vivoesBridge });
    remotePcService.syncAccount(null);
    if (notesManager && typeof notesManager.clearAccountState === 'function') notesManager.clearAccountState();
    else notesManager.clearDocumentsState();
    if (calendarManager && typeof calendarManager.clearAccountState === 'function') calendarManager.clearAccountState();
    if (albumManager && typeof albumManager.clearAccountState === 'function') albumManager.clearAccountState();
    if (recorderManager && typeof recorderManager.clearAccountState === 'function') recorderManager.clearAccountState();
    if (typeof onAccountLogout === 'function') {
      try {
        Promise.resolve(onAccountLogout()).catch(() => {});
      } catch (_) {}
    }
    broadcastSse('account', pub);
    pushLog({
      time: new Date().toISOString(),
      level: 'info',
      tag: 'ACCOUNT',
      message: '已退出 vivo 账号登录',
    });
    sendJson(res, 200, { ok: true, account: pub });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/account/cloud-sso-url') {
    const body = await readJsonBody(req);
    const serviceKey = String((body && body.service) || '').trim();
    const page = CLOUD_SERVICE_PAGES[serviceKey];
    if (!page) {
      sendJson(res, 400, { ok: false, error: '不支持的云服务页面' });
      return true;
    }
    const raw = activeAccountMgr.getRawAccount();
    const loggedIn = Boolean(raw && raw.openId && raw.token);
    let transferToken = '';
    if (loggedIn) {
      const tokRes = await activeAccountMgr.fetchCloudTransferToken(raw);
      if (tokRes && tokRes.ok && tokRes.token) {
        transferToken = tokRes.token;
      } else if (tokRes && tokRes.error) {
        pushLog({
          time: new Date().toISOString(),
          level: 'warn',
          tag: 'CLOUD-SVC',
          message: `获取 ${page.title} SSO 票据失败，回退直开网页: ${tokRes.error}`,
        });
      }
    }
    const url = activeAccountMgr.buildCloudServiceUrl(page.key, {
      transferToken,
      openId: loggedIn ? raw.openId : '',
    });
    sendJson(res, 200, {
      ok: true,
      service: page.key,
      title: page.title,
      subtitle: page.subtitle,
      loggedIn,
      sso: Boolean(transferToken),
      url,
      targetUrl: page.url,
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/qr/create') {
    let mac = '';
    try {
      const adapter = await vivoesBridge.queryAdapter();
      if (adapter && adapter.raw && adapter.raw.data && adapter.raw.data.mac) {
        mac = String(adapter.raw.data.mac);
      }
    } catch (_) {
      // adapter optional for QR code creation
    }
    const rawAcc = activeAccountMgr.getRawAccount();
    const session = await activeQrConnect.createSession({
      pcDeviceId: connectors.phone.pcDeviceId,
      account: (rawAcc && rawAcc.phone) || '',
      mac,
      onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'QR', message }),
    });
    ctx.qrStatus = { status: 'waiting', sid: session.sid, loggedIn: session.loggedIn };
    broadcastSse('qr-status', ctx.qrStatus);
    sendJson(res, 200, { ok: true, ...session });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/qr/cancel') {
    activeQrConnect.cancel();
    ctx.qrStatus = { status: 'idle' };
    broadcastSse('qr-status', ctx.qrStatus);
    sendJson(res, 200, { ok: true });
    return true;
  }

  // ===== 缓存统计与安全清理 =====
  if (req.method === 'GET' && pathname === '/api/cache/status') {
    if (!cacheManager) {
      sendJson(res, 200, { ok: true, totalBytes: 0, totalFiles: 0, categories: {} });
      return true;
    }
    sendJson(res, 200, { ok: true, ...cacheManager.getStats() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/cache/clear') {
    const body = await readJsonBody(req);
    if (!cacheManager) {
      sendJson(res, 200, { ok: true, freedBytes: 0, deletedFiles: 0, skippedFiles: 0, electronCacheCleared: false });
      return true;
    }
    const result = await cacheManager.clear({
      categories: body && Array.isArray(body.categories) ? body.categories : null,
      includeElectronCache: body && body.includeElectronCache !== undefined ? Boolean(body.includeElectronCache) : true,
    });
    sendJson(res, 200, result);
    return true;
  }

  return false;
}

module.exports = { handleAiAndAppRoutes };
