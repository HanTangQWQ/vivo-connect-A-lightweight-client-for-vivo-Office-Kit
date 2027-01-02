'use strict';

async function handleConnectionAndRelayRoutes(req, res, urlObj, pathname, ctx) {
  const {
    VivoEsServiceManager,
    activeAccountMgr,
    activeMdnsWatcher,
    adbBindings,
    adbManager,
    appPrefs,
    applyAdbBatteryToConnector,
    applyAdbDevices,
    broadcastConnections,
    broadcastFeatures,
    broadcastSse,
    clipboardAdapter,
    clipboardSync,
    cloudManager,
    connectSavedViaAdbSerial,
    connectors,
    findConnectedSlotForIdentity,
    getActiveAuth,
    getActiveConnector,
    getConnectionsPayload,
    getLocalIpv4s,
    getTargetConnector,
    isUncPath,
    isVivoSavedEntry,
    manualDisconnectedIds,
    mergeMdnsServiceLists,
    onCloseMirrorWindow,
    onFocusMainWindow,
    onOpenMirrorWindow,
    onSaveFileDialog,
    onShowItemInFolder,
    path,
    pollAdbBatteryLevels,
    pushLog,
    readJsonBody,
    refreshAdbDevices,
    refreshMdnsServices,
    registry,
    releaseFailedSlot,
    resetDemoConnector,
    resolvePcReceiveDir,
    resolveSlotAdbSerial,
    resolveSlotAllocation,
    runConnectionDiagnostics,
    savedDevices,
    sendJson,
    spawn,
    ssdpScanner,
    taskRelay,
    vivoesBridge,
    webMirror,
  } = ctx;

  if (req.method === 'POST' && pathname === '/api/connect/diagnose') {
    const body = await readJsonBody(req);
    if (typeof runConnectionDiagnostics !== 'function') {
      sendJson(res, 501, { ok: false, error: '连接体检不可用' });
      return true;
    }
    const result = await runConnectionDiagnostics({
      targetIp: String((body && body.targetIp) || '').trim(),
      slot: String((body && body.slot) || '').trim(),
    });
    sendJson(res, 200, result);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/connect/adb-wake-direct') {
    const body = await readJsonBody(req);
    const reqSerial = String((body && body.serial) || '').trim();
    const reqSlot = String((body && body.slot) || '').trim();
    let online = [];
    try {
      const list = typeof adbManager.listDevices === 'function'
        ? await adbManager.listDevices({ quick: true })
        : [];
      online = (Array.isArray(list) ? list : []).filter((d) => d && d.state === 'device');
    } catch (_) {
      online = [];
    }
    let serial = reqSerial;
    let hintDevice = serial ? online.find((d) => d.serial === serial) || null : null;
    if (!serial && reqSlot && typeof resolveSlotAdbSerial === 'function') {
      const boundSer = resolveSlotAdbSerial(reqSlot, registry.has(reqSlot) ? registry.get(reqSlot) : null);
      if (boundSer) {
        serial = boundSer;
        hintDevice = online.find((d) => d.serial === boundSer) || null;
      }
    }
    if (!serial && online.length > 0) {
      hintDevice = online.find((d) => d.isVivoBrand !== false && d.pcsuiteInstalled !== false) || online[0];
      serial = hintDevice.serial;
    }
    if (!serial) {
      sendJson(res, 400, { ok: false, error: '未检测到在线的 USB 或无线 ADB 设备，无法执行 ADB 唤醒直连' });
      return true;
    }

    const activeAuth = getActiveAuth ? getActiveAuth() : {};
    const queriedInfo = typeof adbManager.queryDeviceInfo === 'function'
      ? await adbManager.queryDeviceInfo(serial, hintDevice).catch(() => null)
      : null;
    const hwId = (queriedInfo && queriedInfo.hardwareId) || (hintDevice && hintDevice.hardwareId) || '';
    const existing = findConnectedSlotForIdentity({
      hardwareId: hwId,
      serial,
      ip: (queriedInfo && queriedInfo.wlanIp) || '',
    });
    const alloc = existing
      ? { slot: existing.slot, connector: existing.connector, isNew: false }
      : resolveSlotAllocation({
        slot: reqSlot,
        deviceType: (queriedInfo && queriedInfo.deviceType) || (hintDevice && hintDevice.deviceType) || 'phone',
        serial,
        deviceId: hwId || serial,
        hardwareId: hwId,
      });
    const targetConn = alloc.connector;
    try {
      const snap = await targetConn.connect({
        mode: 'usb',
        serial,
        deviceType: (queriedInfo && queriedInfo.deviceType) || (hintDevice && hintDevice.deviceType) || '',
        adbManager,
        deviceHint: hintDevice,
        preQueriedDeviceInfo: queriedInfo,
        vivoesBridge,
        openid: activeAuth.openid || '',
        pcLoginAccount: activeAuth.pcLoginAccount || '',
      });
      if (hwId || serial) {
        const isWireless = serial.includes(':');
        adbBindings.set(alloc.slot, {
          hardwareId: hwId,
          serial,
          transport: isWireless ? 'wireless' : 'usb',
          usbSerial: isWireless ? '' : serial,
          wirelessSerial: isWireless ? serial : '',
        });
      }
      if (queriedInfo && typeof applyAdbBatteryToConnector === 'function') {
        applyAdbBatteryToConnector(targetConn, queriedInfo);
      }
      if (savedDevices && typeof savedDevices.recordConnected === 'function') {
        savedDevices.recordConnected(snap, { adbBinding: adbBindings.get(alloc.slot) || null });
        broadcastSse('saved-devices', savedDevices.list());
      }
      if (typeof pollAdbBatteryLevels === 'function') {
        pollAdbBatteryLevels({ force: true, slots: [alloc.slot] }).catch(() => {});
      }
      broadcastConnections();
      pushLog({
        time: new Date().toISOString(),
        level: 'info',
        tag: 'ADB-WAKE',
        message: `已通过 ADB 唤醒并直连 10380 (${alloc.slot} · ${serial})`,
      });
      sendJson(res, 200, {
        ok: true,
        slot: alloc.slot,
        serial,
        connection: targetConn.getSnapshot(),
        connections: getConnectionsPayload(),
      });
    } catch (err) {
      if (alloc.isNew && typeof releaseFailedSlot === 'function') {
        await releaseFailedSlot(alloc.slot, targetConn);
      }
      sendJson(res, 502, {
        ok: false,
        serial,
        error: err && err.message ? err.message : String(err),
      });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/es/status') {
    const esStatus = await vivoesBridge.queryAdapter();
    sendJson(res, 200, {
      ok: true,
      es: esStatus,
      service: ctx.activeServiceManager
        ? ctx.activeServiceManager.getStatus()
        : {
          mode: esStatus.available ? 'external' : 'none',
          running: Boolean(esStatus.available),
          lastError: esStatus.available ? '' : (esStatus.error || ''),
        },
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/es/start-service') {
    const body = await readJsonBody(req);
    if (!ctx.activeServiceManager) {
      ctx.activeServiceManager = new VivoEsServiceManager();
    }
    const allowElevation = body && body.allowElevation !== undefined ? Boolean(body.allowElevation) : true;
    const setAutoStart = body && body.setAutoStart !== undefined ? Boolean(body.setAutoStart) : true;
    const result = await ctx.activeServiceManager.ensureRunning(vivoesBridge, {
      account: activeAccountMgr.getRawAccount(),
      allowElevation,
      setAutoStart,
      onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'ES-SVC', message }),
    });
    const esStatus = await vivoesBridge.queryAdapter();
    sendJson(res, 200, {
      ok: true,
      result,
      es: esStatus,
      service: ctx.activeServiceManager.getStatus(),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/es/scan-preconnect') {
    const devices = await vivoesBridge.scanPreconnect((level, message) => {
      pushLog({ time: new Date().toISOString(), level, tag: 'ES-PRE', message });
    });
    ctx.lastEsDevices = devices;
    for (const dev of devices || []) {
      const cid = String((dev && dev.raw && dev.raw.cloudDeviceId) || '').trim();
      if (cid) {
        cloudManager.rememberDevice({
          cloudDeviceId: cid,
          mobileDeviceId: String((dev && dev.deviceId) || ''),
          deviceName: String((dev && dev.deviceName) || 'vivo 设备'),
          deviceType: String((dev && dev.deviceType) || 'phone'),
        });
      }
    }
    broadcastSse('es-devices', ctx.lastEsDevices);
    sendJson(res, 200, { ok: true, devices });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/es/scan-ssdp') {
    const body = await readJsonBody(req);
    const durationMs = Math.min(Math.max(Number(body.durationMs) || 3500, 1000), 10000);
    const devices = await vivoesBridge.scanSsdp(durationMs, (level, message) => {
      pushLog({ time: new Date().toISOString(), level, tag: 'ES-SSDP', message });
    });
    ctx.lastEsDevices = devices;
    sendJson(res, 200, { ok: true, devices });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/es/scan-ble') {
    const body = await readJsonBody(req);
    const durationMs = Math.min(Math.max(Number(body.durationMs) || 4500, 1000), 10000);
    const devices = await vivoesBridge.scanBle(durationMs, (level, message) => {
      pushLog({ time: new Date().toISOString(), level, tag: 'ES-BLE', message });
    });
    ctx.lastEsDevices = devices;
    sendJson(res, 200, { ok: true, devices });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/es/connect') {
    ctx.autoConnectSuspended = false;
    const body = await readJsonBody(req);
    if (!body.deviceId || !['es-preconnect', 'es-ssdp', 'es-ble'].includes(body.mode)) {
      sendJson(res, 400, { ok: false, error: '缺少参数 mode (es-preconnect/es-ssdp/es-ble) 或 deviceId' });
      return true;
    }
    const cached = ctx.lastEsDevices.find((d) => d.deviceId === String(body.deviceId));
    const { slot, connector: targetConn } = resolveSlotAllocation({
      slot: body.slot,
      deviceType: body.deviceType || (cached && cached.deviceType) || '',
      deviceId: String(body.deviceId),
    });
    if (targetConn.status === 'connecting') {
      sendJson(res, 409, {
        ok: false,
        error: `${slot} 通道正在建链中，请等待响应完成（或先断开后再试）`,
      });
      return true;
    }
    ctx.activeSlot = slot;
    const auth = getActiveAuth();
    let snapshot;
    try {
      snapshot = await targetConn.connect({
        mode: body.mode,
        deviceId: String(body.deviceId),
        deviceType: body.deviceType || (cached && cached.deviceType) || registry.inferBaseType({ slot }),
        connectType: body.connectType !== undefined ? String(body.connectType) : ((cached && cached.connectType) || ''),
        isConnected: body.isConnected !== undefined ? Boolean(body.isConnected) : (cached ? cached.isConnected : true),
        openid: auth.openid || (cached && cached.raw && cached.raw.openId) || '',
        pcLoginAccount: auth.pcLoginAccount || (cached && cached.account) || '',
        vivoesBridge,
        preferredScheme: body.scheme || 'auto',
        token: body.token || '',
      });
    } catch (err) {
      await releaseFailedSlot(slot, targetConn);
      throw err;
    }
    sendJson(res, 200, { ok: true, slot, connection: snapshot });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/usb/devices') {
    const devices = await adbManager.listDevices();
    applyAdbDevices(devices);
    const mdnsServices = await refreshMdnsServices().catch(() => ctx.lastMdnsServices);
    pushLog({
      time: new Date().toISOString(),
      level: 'info',
      tag: 'ADB',
      message: `刷新 USB 设备完成，发现 ${devices.length} 台设备`,
    });
    sendJson(res, 200, { ok: true, adbPath: adbManager.adbPath, devices, mdnsServices, connections: getConnectionsPayload() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/connect') {
    const body = await readJsonBody(req);
    let serial = String(body.serial || '').trim();
    if (!serial && body.ip) {
      const wlRes = await adbManager.connectWireless(body.ip, body.port || 5555);
      serial = wlRes.serial;
    }
    if (!serial) {
      sendJson(res, 400, { ok: false, error: '缺少参数 serial 或 ip' });
      return true;
    }
    let cached = ctx.lastUsbDevices.find((d) => d.serial === serial) || null;
    if (!cached) {
      const devices = await adbManager.listDevices().catch(() => []);
      if (devices.length) applyAdbDevices(devices);
      cached = devices.find((d) => d.serial === serial) || null;
    }
    let queriedInfo = null;
    if (typeof adbManager.queryDeviceInfo === 'function') {
      queriedInfo = await adbManager.queryDeviceInfo(serial, cached);
      const idx = ctx.lastUsbDevices.findIndex((d) => d.serial === serial);
      if (idx >= 0) {
        ctx.lastUsbDevices[idx] = {
          ...ctx.lastUsbDevices[idx],
          model: queriedInfo.mobileDeviceName || ctx.lastUsbDevices[idx].model,
          rawModel: queriedInfo.product || ctx.lastUsbDevices[idx].rawModel,
          brand: queriedInfo.brand || ctx.lastUsbDevices[idx].brand,
          brandLabel: queriedInfo.brandLabel || ctx.lastUsbDevices[idx].brandLabel,
          deviceType: queriedInfo.deviceType || ctx.lastUsbDevices[idx].deviceType,
          hardwareId: queriedInfo.hardwareId || ctx.lastUsbDevices[idx].hardwareId,
          androidVersion: queriedInfo.androidVersion || ctx.lastUsbDevices[idx].androidVersion,
          sdkVer: queriedInfo.sdkVer || ctx.lastUsbDevices[idx].sdkVer,
          _enriched: true,
        };
      }
    }
    if (!body.slot) {
      const hw = (queriedInfo && queriedInfo.hardwareId) || (cached && cached.hardwareId) || '';
      const matched = findConnectedSlotForIdentity({
        hardwareId: hw,
        serial,
        wirelessSerial: /:\d+$/.test(serial) ? serial : '',
        usbSerial: !/:\d+$/.test(serial) ? serial : '',
        ip: (queriedInfo && queriedInfo.wlanIp) || '',
      });
      if (matched && matched.connector.mode !== 'adb' && queriedInfo && queriedInfo.isVivoBrand) {
        ctx.activeSlot = matched.slot;
        if (typeof queriedInfo.batteryLevel === 'number') {
          applyAdbBatteryToConnector(matched.connector, queriedInfo);
        }
        if (ctx.lastUsbDevices.length) applyAdbDevices(ctx.lastUsbDevices);
        broadcastConnections();
        sendJson(res, 200, {
          ok: true,
          alreadyConnected: true,
          slot: matched.slot,
          connection: matched.connector.getSnapshot(),
          connections: getConnectionsPayload(),
        });
        return true;
      }
    }
    const { slot, connector: targetConn } = resolveSlotAllocation({
      slot: body.slot,
      deviceType: body.deviceType || (queriedInfo && queriedInfo.deviceType) || (cached && cached.deviceType) || '',
      serial,
      deviceId: (queriedInfo && queriedInfo.hardwareId) || (cached && cached.hardwareId) || serial,
      hardwareId: (queriedInfo && queriedInfo.hardwareId) || (cached && cached.hardwareId) || '',
      product: (queriedInfo && (queriedInfo.product || queriedInfo.mobileDeviceName)) || (cached && cached.model) || '',
    });
    ctx.activeSlot = slot;
    let snapshot;
    try {
      snapshot = await targetConn.connect({
        mode: 'adb',
        serial,
        deviceType: body.deviceType || (queriedInfo && queriedInfo.deviceType) || (cached && cached.deviceType) || registry.inferBaseType({ slot }),
        adbManager,
        deviceHint: cached,
        preQueriedDeviceInfo: queriedInfo,
      });
    } catch (err) {
      await releaseFailedSlot(slot, targetConn);
      throw err;
    }
    if (ctx.lastUsbDevices.length) {
      applyAdbDevices(ctx.lastUsbDevices);
    }
    sendJson(res, 200, { ok: true, slot, connection: snapshot, connections: getConnectionsPayload() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/usb/connect') {
    ctx.autoConnectSuspended = false;
    const body = await readJsonBody(req);
    if (!body.serial) {
      sendJson(res, 400, { ok: false, error: '缺少参数 serial' });
      return true;
    }
    const serialStr = String(body.serial);
    const cached = ctx.lastUsbDevices.find((d) => d.serial === serialStr) || null;
    const useGenericAdb =
      body.mode === 'adb' || (cached && cached.pcsuiteInstalled === false && body.mode !== 'usb');
    let queriedInfo = null;
    if (useGenericAdb && typeof adbManager.queryDeviceInfo === 'function') {
      queriedInfo = await adbManager.queryDeviceInfo(serialStr, cached);
      const idx = ctx.lastUsbDevices.findIndex((d) => d.serial === serialStr);
      if (idx >= 0) {
        ctx.lastUsbDevices[idx] = {
          ...ctx.lastUsbDevices[idx],
          model: queriedInfo.mobileDeviceName || ctx.lastUsbDevices[idx].model,
          rawModel: queriedInfo.product || ctx.lastUsbDevices[idx].rawModel,
          brand: queriedInfo.brand || ctx.lastUsbDevices[idx].brand,
          brandLabel: queriedInfo.brandLabel || ctx.lastUsbDevices[idx].brandLabel,
          deviceType: queriedInfo.deviceType || ctx.lastUsbDevices[idx].deviceType,
          hardwareId: queriedInfo.hardwareId || ctx.lastUsbDevices[idx].hardwareId,
          androidVersion: queriedInfo.androidVersion || ctx.lastUsbDevices[idx].androidVersion,
          sdkVer: queriedInfo.sdkVer || ctx.lastUsbDevices[idx].sdkVer,
          _enriched: true,
        };
      }
    }
    const { slot, connector: targetConn } = resolveSlotAllocation({
      slot: body.slot,
      deviceType: body.deviceType || (queriedInfo && queriedInfo.deviceType) || (cached && cached.deviceType) || '',
      serial: serialStr,
      deviceId: (queriedInfo && queriedInfo.hardwareId) || (cached && cached.hardwareId) || serialStr,
      hardwareId: (queriedInfo && queriedInfo.hardwareId) || (cached && cached.hardwareId) || '',
      product: (queriedInfo && (queriedInfo.product || queriedInfo.mobileDeviceName)) || (cached && cached.model) || '',
    });
    ctx.activeSlot = slot;
    const auth = getActiveAuth();
    let snapshot;
    try {
      snapshot = await targetConn.connect(
        useGenericAdb
          ? {
              mode: 'adb',
              serial: serialStr,
              deviceType: body.deviceType || (queriedInfo && queriedInfo.deviceType) || (cached && cached.deviceType) || registry.inferBaseType({ slot }),
              adbManager,
              deviceHint: cached,
              preQueriedDeviceInfo: queriedInfo,
            }
          : {
              mode: 'usb',
              serial: serialStr,
              deviceType: body.deviceType || registry.inferBaseType({ slot }),
              openid: auth.openid,
              pcLoginAccount: auth.pcLoginAccount,
              adbManager,
              preferredScheme: body.scheme || 'auto',
              token: body.token || '',
            }
      );
    } catch (err) {
      await releaseFailedSlot(slot, targetConn);
      throw err;
    }
    if (ctx.lastUsbDevices.length) {
      applyAdbDevices(ctx.lastUsbDevices);
    }
    sendJson(res, 200, { ok: true, slot, connection: snapshot, connections: getConnectionsPayload() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/lan/scan') {
    const body = await readJsonBody(req);
    const durationMs = Math.min(Math.max(Number(body.durationMs) || 3500, 1000), 10000);
    ctx.lastLanDevices = [];
    const devices = await ssdpScanner.scan({
      durationMs,
      pcDeviceId: connectors.phone.pcDeviceId,
      onLog: (level, message) => {
        pushLog({
          time: new Date().toISOString(),
          level,
          tag: 'SSDP',
          message: message.replace(/^\[SSDP\]\s*/, ''),
        });
      },
    });
    ctx.lastLanDevices = devices;
    sendJson(res, 200, { ok: true, devices, localIps: getLocalIpv4s() });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/lan/devices') {
    sendJson(res, 200, { ok: true, devices: ctx.lastLanDevices });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/lan/connect') {
    const body = await readJsonBody(req);
    if (!body.ip) {
      sendJson(res, 400, { ok: false, error: '请输入手机/平板 IP 地址' });
      return true;
    }
    const { slot, connector: targetConn } = resolveSlotAllocation({
      slot: body.slot,
      deviceType: body.deviceType,
      ip: body.ip,
      port: Number(body.port) || 10380,
    });
    ctx.activeSlot = slot;
    const auth = getActiveAuth();
    let snapshot;
    try {
      snapshot = await targetConn.connect({
        mode: 'lan',
        ip: String(body.ip).trim(),
        port: Number(body.port) || 10380,
        deviceType: body.deviceType || registry.inferBaseType({ slot }),
        openid: auth.openid,
        pcLoginAccount: auth.pcLoginAccount,
        token: body.token || '',
        preferredScheme: body.scheme || 'auto',
      });
    } catch (err) {
      await releaseFailedSlot(slot, targetConn);
      throw err;
    }
    sendJson(res, 200, { ok: true, slot, connection: snapshot });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/disconnect') {
    const body = await readJsonBody(req);
    const markManualDisconnect = (connObj) => {
      if (!connObj) return;
      const d = connObj.deviceInfo || {};
      const matched = savedDevices.findMatching({
        hardwareId: connObj.hardwareId || d.hardwareId || '',
        deviceId: connObj.connectedDeviceId || d.phoneBleId || '',
        serial: connObj.serial || '',
        ip: connObj.ip || d.wlanIp || '',
      });
      if (matched && matched.id) manualDisconnectedIds.add(matched.id);
    };
    if (body.slot === 'all') {
      for (const [k, c] of registry.entries()) {
        if (c && c.status === 'connected') markManualDisconnect(c);
        resetDemoConnector(k, c);
      }
      await Promise.all(registry.values().map((c) => c.disconnect(false)));
      for (const key of registry.keys()) {
        registry.removeExtraSlot(key);
      }
      if (!registry.has(ctx.activeSlot)) ctx.activeSlot = 'phone';
      broadcastConnections();
      sendJson(res, 200, { ok: true, connections: getConnectionsPayload(), connection: getActiveConnector().getSnapshot() });
      return true;
    }
    const targetSlot = body.slot || ctx.activeSlot;
    const targetConn = getTargetConnector(targetSlot);
    if (targetConn && targetConn.status === 'connected') markManualDisconnect(targetConn);
    const snapBefore = targetConn ? targetConn.getSnapshot() : { status: 'disconnected' };
    if (targetConn && !resetDemoConnector(targetSlot, targetConn)) {
      await targetConn.disconnect(false);
      registry.removeExtraSlot(targetSlot);
    }
    if (!registry.has(ctx.activeSlot)) {
      const nextConnected = registry.entries().find(([, c]) => c && c.status === 'connected');
      ctx.activeSlot = nextConnected ? nextConnected[0] : 'phone';
    }
    broadcastConnections();
    sendJson(res, 200, {
      ok: true,
      connections: getConnectionsPayload(),
      connection: (targetConn ? targetConn.getSnapshot() : snapBefore),
    });
    return true;
  }

  const quickConnectSavedDevice = async (savedId, { fastOnly = false } = {}) => {
    const entry = savedDevices.get(savedId);
    if (!entry) throw new Error('未找到该历史设备记录');
    manualDisconnectedIds.delete(entry.id);

    const matchedConnected = findConnectedSlotForIdentity({
      hardwareId: entry.hardwareId,
      deviceId: entry.deviceId,
      usbSerial: entry.usbSerial,
      wirelessSerial: entry.wirelessSerial,
      ip: entry.lanIp || entry.wlanIp,
    });
    if (matchedConnected) {
      ctx.activeSlot = matchedConnected.slot;
      broadcastConnections();
      return {
        ok: true,
        alreadyConnected: true,
        slot: matchedConnected.slot,
        connection: matchedConnected.connector.getSnapshot(),
        strategy: 'already-connected',
      };
    }
    if (fastOnly && isVivoSavedEntry(entry)) {
      return {
        ok: false,
        skipped: true,
        reason: 'vivo-managed-by-preconnect',
      };
    }

    const devices = await adbManager.listDevices().catch(() => ctx.lastUsbDevices);
    if (Array.isArray(devices) && devices.length) {
      applyAdbDevices(devices);
    }
    const online = (devices || []).filter((d) => d && d.state === 'device');

    // 1. Live wired USB
    const usbDev = online.find(
      (d) => d.transport === 'usb' && ((entry.hardwareId && d.hardwareId === entry.hardwareId) || (entry.usbSerial && d.serial === entry.usbSerial))
    );
    if (usbDev) {
      if (entry.lastMode === 'usb' && entry.pcsuiteInstalled === true) {
        const { slot, connector: targetConn } = resolveSlotAllocation({
          deviceType: entry.deviceType || usbDev.deviceType,
          serial: usbDev.serial,
          deviceId: usbDev.hardwareId || usbDev.serial,
          hardwareId: usbDev.hardwareId || '',
          product: usbDev.model || entry.product || '',
        });
        ctx.activeSlot = slot;
        const auth = getActiveAuth();
        try {
          const snap = await targetConn.connect({
            mode: 'usb',
            serial: usbDev.serial,
            deviceType: entry.deviceType || usbDev.deviceType || registry.inferBaseType({ slot }),
            openid: auth.openid,
            pcLoginAccount: auth.pcLoginAccount,
            adbManager,
            preferredScheme: 'auto',
          });
          return { ok: true, slot, connection: snap, strategy: 'usb-10380' };
        } catch (_) {
          await releaseFailedSlot(slot, targetConn);
        }
      }
      const r = await connectSavedViaAdbSerial(usbDev.serial, usbDev, entry.deviceType);
      return { ok: true, ...r, strategy: 'adb-usb' };
    }

    // 2. Live online wireless ADB
    const wlDev = online.find(
      (d) => d.transport === 'wireless' && ((entry.hardwareId && d.hardwareId === entry.hardwareId) || (entry.wirelessSerial && d.serial === entry.wirelessSerial))
    );
    if (wlDev) {
      const r = await connectSavedViaAdbSerial(wlDev.serial, wlDev, entry.deviceType);
      return { ok: true, ...r, strategy: 'adb-wireless-online' };
    }

    // 3. Android 11+ mDNS wireless debugging auto-discovery (handles dynamic IP & ports)
    if (typeof adbManager.listMdnsConnectServices === 'function' || activeMdnsWatcher) {
      const watched =
        activeMdnsWatcher && typeof activeMdnsWatcher.getKnownServices === 'function'
          ? activeMdnsWatcher.getKnownServices()
          : [];
      const liveMdns =
        typeof adbManager.listMdnsConnectServices === 'function'
          ? await adbManager.listMdnsConnectServices().catch(() => [])
          : [];
      const mdnsList = mergeMdnsServiceLists(liveMdns, watched);
      const rankMdns = (svc) => {
        if (entry.hardwareId && svc.hardwareId && svc.hardwareId === entry.hardwareId) return 0;
        if (entry.wlanIp && svc.ip === entry.wlanIp) return 1;
        return 2;
      };
      const sortedMdns = mdnsList.slice().sort((a, b) => rankMdns(a) - rankMdns(b));
      for (const svc of sortedMdns.slice(0, 4)) {
        try {
          await adbManager.connectWireless(svc.ip, svc.port);
          const qInfo = await adbManager.queryDeviceInfo(svc.serial, { model: entry.name, deviceType: entry.deviceType }).catch(() => null);
          const matched = qInfo && (
            (entry.hardwareId && qInfo.hardwareId && qInfo.hardwareId === entry.hardwareId) ||
            (!entry.hardwareId && entry.wlanIp && svc.ip === entry.wlanIp)
          );
          if (matched) {
            const r = await connectSavedViaAdbSerial(svc.serial, qInfo, entry.deviceType);
            return { ok: true, ...r, strategy: 'adb-mdns' };
          }
          if (qInfo && entry.hardwareId && qInfo.hardwareId && qInfo.hardwareId !== entry.hardwareId) {
            await adbManager.disconnectWireless(svc.serial).catch(() => {});
          }
        } catch (_) {
          // ignore unreachable mDNS endpoint
        }
      }
    }

    // 4. Saved wireless serial or <wlanIp>:5555
    const wlCandidates = [];
    if (entry.wirelessSerial && /:\d+$/.test(entry.wirelessSerial)) wlCandidates.push(entry.wirelessSerial);
    if (entry.wlanIp) {
      const p5555 = `${entry.wlanIp}:5555`;
      if (!wlCandidates.includes(p5555)) wlCandidates.push(p5555);
    }
    for (const cand of wlCandidates) {
      const parts = cand.split(':');
      const cPort = Number(parts.pop()) || 5555;
      const cIp = parts.join(':');
      if (!cIp) continue;
      try {
        const wlRes = await adbManager.connectWireless(cIp, cPort);
        const qInfo = await adbManager.queryDeviceInfo(wlRes.serial, { model: entry.name, deviceType: entry.deviceType }).catch(() => null);
        if (qInfo && entry.hardwareId && qInfo.hardwareId && qInfo.hardwareId !== entry.hardwareId) {
          await adbManager.disconnectWireless(wlRes.serial).catch(() => {});
          continue;
        }
        const r = await connectSavedViaAdbSerial(wlRes.serial, qInfo, entry.deviceType);
        return { ok: true, ...r, strategy: 'adb-wireless' };
      } catch (_) {
        // continue to next candidate
      }
    }

    // 5. vivo ES PreConnect / Direct LAN 10380
    if (!fastOnly && entry.deviceId && vivoesBridge) {
      try {
        const esSt = await vivoesBridge.queryAdapter();
        if (esSt && esSt.available) {
          const { slot, connector: targetConn } = resolveSlotAllocation({
            deviceType: entry.deviceType,
            deviceId: entry.deviceId,
            product: entry.product || entry.name,
          });
          ctx.activeSlot = slot;
          const auth = getActiveAuth();
          try {
            const snap = await targetConn.connect({
              mode: 'es-preconnect',
              deviceId: entry.deviceId,
              deviceType: entry.deviceType || registry.inferBaseType({ slot }),
              openid: auth.openid,
              pcLoginAccount: auth.pcLoginAccount,
              vivoesBridge,
              preferredScheme: 'auto',
            });
            return { ok: true, slot, connection: snap, strategy: 'es-preconnect' };
          } catch (_) {
            await releaseFailedSlot(slot, targetConn);
          }
        }
      } catch (_) {}
    }

    if (!fastOnly && entry.lanIp && ['lan', 'passive', 'es-ssdp', 'es-ble'].includes(entry.lastMode)) {
      const { slot, connector: targetConn } = resolveSlotAllocation({
        deviceType: entry.deviceType,
        deviceId: entry.deviceId,
        ip: entry.lanIp,
        port: entry.lanPort || 10380,
      });
      ctx.activeSlot = slot;
      const auth = getActiveAuth();
      try {
        const snap = await targetConn.connect({
          mode: 'lan',
          ip: entry.lanIp,
          port: entry.lanPort || 10380,
          deviceType: entry.deviceType || registry.inferBaseType({ slot }),
          openid: auth.openid,
          pcLoginAccount: auth.pcLoginAccount,
          preferredScheme: 'auto',
        });
        return { ok: true, slot, connection: snap, strategy: 'lan' };
      } catch (_) {
        await releaseFailedSlot(slot, targetConn);
      }
    }

    throw new Error(
      `无法快捷连接「${entry.name}」：设备未插 USB 数据线且无线通道未响应。请插入数据线，或在手机「开发者选项 → 无线调试」打开开关（若手机重启过，5555 端口需插线重开一次）。`
    );
  };

  if (req.method === 'GET' && pathname === '/api/devices/saved') {
    sendJson(res, 200, { ok: true, devices: savedDevices.list() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/devices/saved/update') {
    const body = await readJsonBody(req);
    const updated = savedDevices.update(body && body.id, body || {});
    if (!updated) {
      sendJson(res, 404, { ok: false, error: '未找到该历史设备记录' });
      return true;
    }
    const list = savedDevices.list();
    broadcastSse('saved-devices', list);
    sendJson(res, 200, { ok: true, device: updated, devices: list });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/devices/saved/delete') {
    const body = await readJsonBody(req);
    const removed = savedDevices.remove(body && body.id);
    const list = savedDevices.list();
    broadcastSse('saved-devices', list);
    sendJson(res, 200, { ok: true, deleted: removed, devices: list });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/devices/quick-connect') {
    ctx.autoConnectSuspended = false;
    const body = await readJsonBody(req);
    if (body && body.all) {
      const list = savedDevices.list();
      const results = [];
      for (const item of list) {
        try {
          const r = await quickConnectSavedDevice(item.id, { fastOnly: false });
          results.push({ id: item.id, name: item.name, ...r });
        } catch (err) {
          results.push({ id: item.id, name: item.name, ok: false, error: err.message });
        }
      }
      sendJson(res, 200, {
        ok: true,
        results,
        connections: getConnectionsPayload(),
        savedDevices: savedDevices.list(),
      });
      return true;
    }
    const id = String((body && body.id) || '').trim();
    if (!id) {
      sendJson(res, 400, { ok: false, error: '缺少设备 id' });
      return true;
    }
    const resConn = await quickConnectSavedDevice(id, { fastOnly: false });
    sendJson(res, 200, {
      ...resConn,
      connections: getConnectionsPayload(),
      savedDevices: savedDevices.list(),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/devices/auto-reconnect') {
    const body = await readJsonBody(req);
    const maxRounds = Math.max(1, Math.min(10, Number(body && body.maxRounds) || 5));
    if (ctx.autoConnectSuspended) {
      sendJson(res, 200, {
        ok: true,
        suspended: true,
        roundsRun: 0,
        results: [],
        connections: getConnectionsPayload(),
        savedDevices: savedDevices.list(),
      });
      return true;
    }
    let pending = savedDevices
      .list()
      .filter((d) => d.autoReconnect !== false && !manualDisconnectedIds.has(d.id) && !isVivoSavedEntry(d));
    const finalResults = new Map();
    let roundsRun = 0;
    let suspended = false;
    for (let round = 1; round <= maxRounds && pending.length > 0; round += 1) {
      if (ctx.autoConnectSuspended) {
        suspended = true;
        break;
      }
      roundsRun = round;
      const nextPending = [];
      for (const item of pending) {
        if (ctx.autoConnectSuspended) {
          suspended = true;
          break;
        }
        try {
          const r = await quickConnectSavedDevice(item.id, { fastOnly: true });
          const entry = { id: item.id, name: item.name, ...r, rounds: round };
          finalResults.set(item.id, entry);
          if (!r || !r.ok) {
            nextPending.push(item);
          }
        } catch (err) {
          finalResults.set(item.id, { id: item.id, name: item.name, ok: false, error: err.message, rounds: round });
          nextPending.push(item);
        }
      }
      if (suspended) break;
      pending = nextPending;
    }
    const results = Array.from(finalResults.values());
    sendJson(res, 200, {
      ok: true,
      suspended,
      roundsRun,
      results,
      connections: getConnectionsPayload(),
      savedDevices: savedDevices.list(),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/ws/send') {
    const body = await readJsonBody(req);
    const targetConn = getTargetConnector(body.slot);
    if (body.heartbeat) {
      const hb = targetConn.sendHeartbeatNow();
      sendJson(res, 200, { ok: true, heartbeat: hb });
      return true;
    }
    if (!body.message) {
      sendJson(res, 400, { ok: false, error: '缺少 message 内容' });
      return true;
    }
    targetConn.sendWsMessage(body.message);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/http/probe') {
    const body = await readJsonBody(req);
    const targetConn = getTargetConnector(body.slot);
    const probeRes = await targetConn.probeEndpoint(body.path || '/test', body.method || 'POST', body.body || {});
    sendJson(res, 200, {
      ok: true,
      statusCode: probeRes.statusCode,
      data: probeRes.data,
      rawText: probeRes.rawText,
    });
    return true;
  }

  // ===== 任务接力 API (电话 / 验证码 / 通知 / 图片) =====
  if (req.method === 'GET' && pathname === '/api/relay/status') {
    sendJson(res, 200, { ok: true, ...taskRelay.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/relay/config') {
    const body = await readJsonBody(req);
    const config = taskRelay.updateConfig(body || {});
    sendJson(res, 200, { ok: true, config });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/relay/device-toggle') {
    const body = await readJsonBody(req);
    const config = taskRelay.setDeviceEnabled(body && body.slot, body && body.enabled);
    sendJson(res, 200, { ok: true, config });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/relay/call/action') {
    const body = await readJsonBody(req);
    const slot = String(body.slot || ctx.activeSlot || 'phone');
    const resCall = await taskRelay.performCallAction(slot, String(body.action || ''), {
      muted: body.muted,
    });
    sendJson(res, 200, resCall);
    return true;
  }

  async function openNotificationSubWindowOrFallback({ id = '', slot = '', packageName = '', appName = '' } = {}) {
    const rec = id && typeof taskRelay.getNotificationRecord === 'function'
      ? taskRelay.getNotificationRecord(id)
      : null;
    const targetSlot = String(slot || (rec && rec.slot) || ctx.activeSlot || 'phone').trim() || 'phone';
    const targetPkg = String(packageName || (rec && rec.packageName) || '').trim();
    const targetAppName = String(appName || (rec && rec.appName) || targetPkg || '应用窗口').trim();
    const targetConn = getTargetConnector(targetSlot);
    if (!targetConn || targetConn.status !== 'connected') {
      sendJson(res, 409, { ok: false, error: '对应设备未连接，无法拉起应用小窗' });
      return;
    }

    const onLog = (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'MIRROR', message });
    let subErr = null;
    let openedSub = null;
    if (targetPkg && webMirror && typeof webMirror.openSubWindow === 'function') {
      try {
        const existingSession = webMirror.sessions && typeof webMirror.sessions.get === 'function'
          ? webMirror.sessions.get(targetSlot)
          : null;
        if (!existingSession || !existingSession.running) {
          const boundSer = typeof resolveSlotAdbSerial === 'function'
            ? resolveSlotAdbSerial(targetSlot, targetConn)
            : '';
          const prefs = appPrefs && typeof appPrefs.get === 'function' ? appPrefs.get() : {};
          const preferAdb = targetConn.mode === 'adb' || (Boolean(boundSer) && prefs.defaultMirrorEngine === 'adb');
          await webMirror.start(targetConn, {
            slot: targetSlot,
            preferAdb,
            adbSerial: boundSer || targetConn.serial || '',
            adbManager,
            onLog,
            onStateChange: broadcastFeatures,
          });
        }
        openedSub = await webMirror.openSubWindow(targetSlot, {
          packageName: targetPkg,
          appName: targetAppName,
          adbManager,
          onLog,
          onStateChange: broadcastFeatures,
          onSubWindowClosed: (subSlot) => {
            if (onCloseMirrorWindow) onCloseMirrorWindow(subSlot);
            broadcastFeatures();
          },
        });
      } catch (err) {
        subErr = err;
        pushLog({
          time: new Date().toISOString(),
          level: 'warn',
          tag: 'RELAY',
          message: `拉起通知应用小窗失败 (${targetPkg})，回退到主投屏打开: ${err.message}`,
        });
      }
    }

    if (openedSub) {
      const url = `/mirror.html?slot=${encodeURIComponent(openedSub.slot)}&sub=1&appName=${encodeURIComponent(openedSub.appName || targetAppName)}`;
      if (onOpenMirrorWindow) {
        const dInfo = targetConn.deviceInfo || {};
        onOpenMirrorWindow({
          slot: openedSub.slot,
          parentSlot: targetSlot,
          isSubWindow: true,
          deviceType: dInfo.deviceType || targetConn.deviceType || 'phone',
          url,
          title: openedSub.appName || targetAppName || targetPkg,
        });
      }
      broadcastFeatures();
      sendJson(res, 200, {
        ok: true,
        mode: 'subwindow',
        ...openedSub,
        url,
      });
      return;
    }

    let clickRes = { ok: true, slot: targetSlot, packageName: targetPkg, appName: targetAppName };
    if (id && rec) {
      try {
        clickRes = taskRelay.clickNotification(id);
      } catch (_) {}
    }
    let fallbackErr = null;
    try {
      const boundSer = typeof resolveSlotAdbSerial === 'function'
        ? resolveSlotAdbSerial(targetSlot, targetConn)
        : '';
      const prefs = appPrefs && typeof appPrefs.get === 'function' ? appPrefs.get() : {};
      const preferAdb = targetConn.mode === 'adb' || (Boolean(boundSer) && prefs.defaultMirrorEngine === 'adb');
      await webMirror.start(targetConn, {
        slot: targetSlot,
        preferAdb,
        adbSerial: boundSer || targetConn.serial || '',
        adbManager,
        onLog,
        onStateChange: broadcastFeatures,
      });
      if (onOpenMirrorWindow) {
        const dInfo = targetConn.deviceInfo || {};
        onOpenMirrorWindow({
          slot: targetSlot,
          deviceType: dInfo.deviceType || targetConn.deviceType || '',
          url: `/mirror.html?slot=${encodeURIComponent(targetSlot)}`,
          title: `${dInfo.mobileDeviceName || (String(targetSlot).startsWith('pad') ? '平板' : '手机')} · 投屏`,
        });
      }
      broadcastFeatures();
    } catch (err) {
      fallbackErr = err;
    }
    if (fallbackErr) {
      sendJson(res, 500, {
        ...clickRes,
        ok: false,
        mode: 'mirror-fallback',
        error: fallbackErr.message || '打开投屏失败',
        fallbackReason: subErr ? subErr.message : (!targetPkg ? 'missing-package' : ''),
      });
      return;
    }
    sendJson(res, 200, {
      ...clickRes,
      ok: true,
      mode: 'mirror-fallback',
      fallbackReason: subErr ? subErr.message : (!targetPkg ? 'missing-package' : ''),
    });
  }

  if (req.method === 'POST' && pathname === '/api/relay/notification/open-subwindow') {
    const body = await readJsonBody(req);
    await openNotificationSubWindowOrFallback({
      id: String((body && body.id) || '').trim(),
      slot: String((body && body.slot) || '').trim(),
      packageName: String((body && body.packageName) || '').trim(),
      appName: String((body && body.appName) || '').trim(),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/relay/notification/click') {
    const body = await readJsonBody(req);
    if (body && body.openSubWindow) {
      await openNotificationSubWindowOrFallback({
        id: String(body.id || '').trim(),
        slot: String(body.slot || '').trim(),
        packageName: String(body.packageName || '').trim(),
        appName: String(body.appName || '').trim(),
      });
      return true;
    }
    const clickRes = taskRelay.clickNotification(body.id);
    if (body.openMirror) {
      const targetSlot = clickRes.slot || ctx.activeSlot || 'phone';
      const targetConn = getTargetConnector(targetSlot);
      if (targetConn && targetConn.status === 'connected') {
        try {
          await webMirror.start(targetConn, {
            slot: targetSlot,
            onLog: (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'MIRROR', message }),
            onStateChange: broadcastFeatures,
          });
          if (onOpenMirrorWindow) {
            const dInfo = targetConn.deviceInfo || {};
            onOpenMirrorWindow({
              slot: targetSlot,
              deviceType: dInfo.deviceType || targetConn.deviceType || '',
              url: `/mirror.html?slot=${encodeURIComponent(targetSlot)}`,
              title: `${dInfo.mobileDeviceName || (String(targetSlot).startsWith('pad') ? '平板' : '手机')} · 投屏`,
            });
          }
          broadcastFeatures();
        } catch (_) {
          // ignore mirror start error when clicking notification
        }
      }
    }
    sendJson(res, 200, clickRes);
    return true;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/relay/icon/')) {
    const pkg = decodeURIComponent(pathname.slice('/api/relay/icon/'.length));
    const cached = taskRelay.getIcon(pkg);
    if (!cached || !cached.buffer) {
      sendJson(res, 404, { ok: false, error: 'Icon not found' });
      return true;
    }
    res.writeHead(200, {
      'Content-Type': cached.contentType || 'image/png',
      'Content-Length': cached.buffer.length,
      'Cache-Control': 'no-store',
    });
    res.end(cached.buffer);
    return true;
  }

  if (req.method === 'GET' && /^\/api\/relay\/picture\/[^/]+\/(thumb|full)$/.test(pathname)) {
    const parts = pathname.split('/');
    const picId = decodeURIComponent(parts[4] || '');
    const kind = parts[5];
    if (kind === 'thumb') {
      const thumb = taskRelay.getPictureThumb(picId);
      if (!thumb || !thumb.buffer) {
        sendJson(res, 404, { ok: false, error: 'Picture thumb not found' });
        return true;
      }
      res.writeHead(200, {
        'Content-Type': thumb.contentType || 'image/jpeg',
        'Content-Length': thumb.buffer.length,
        'Cache-Control': 'no-store',
      });
      res.end(thumb.buffer);
      return true;
    }
    const full = await taskRelay.downloadPictureFull(picId);
    res.writeHead(200, {
      'Content-Type': full.contentType || 'image/jpeg',
      'Content-Length': full.buffer.length,
      'Cache-Control': 'no-store',
    });
    res.end(full.buffer);
    return true;
  }

  if (req.method === 'POST' && /^\/api\/relay\/picture\/[^/]+\/copy$/.test(pathname)) {
    const picId = decodeURIComponent(pathname.split('/')[4] || '');
    const copyRes = await taskRelay.copyPicture(picId);
    sendJson(res, 200, copyRes);
    return true;
  }

  if (req.method === 'POST' && /^\/api\/relay\/picture\/[^/]+\/save$/.test(pathname)) {
    const picId = decodeURIComponent(pathname.split('/')[4] || '');
    const body = await readJsonBody(req);
    let targetPath = String(body.targetPath || '').trim();
    if (!targetPath && body.choosePath && onSaveFileDialog) {
      const thumb = taskRelay.getPictureThumb(picId);
      const defaultDir = resolvePcReceiveDir(ctx.customReceiveDir).saveDir;
      const defaultName = (thumb && thumb.fileName) || `vivo_${Date.now()}.jpg`;
      const chosen = await onSaveFileDialog(path.join(defaultDir, defaultName));
      if (!chosen) {
        sendJson(res, 200, { ok: false, canceled: true });
        return true;
      }
      targetPath = chosen;
    }
    if (targetPath && (isUncPath(targetPath) || targetPath.includes('\0'))) {
      sendJson(res, 400, { ok: false, error: '拒绝写入网络 UNC 或非法路径' });
      return true;
    }
    const saveRes = await taskRelay.savePicture(picId, { targetPath });
    sendJson(res, 200, saveRes);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/relay/picture/open-location') {
    const body = await readJsonBody(req);
    const filePath = String(body.filePath || '').trim();
    if (!filePath) {
      sendJson(res, 400, { ok: false, error: '缺少 filePath 参数' });
      return true;
    }
    if (onShowItemInFolder) {
      onShowItemInFolder(filePath);
    } else {
      const child = spawn('explorer.exe', [`/select,${filePath}`], { detached: true, stdio: 'ignore' });
      child.unref();
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/relay/copy-text') {
    const body = await readJsonBody(req);
    const text = String((body && body.text) || '');
    if (!text) {
      sendJson(res, 400, { ok: false, error: '缺少复制内容' });
      return true;
    }
    clipboardSync.suppressNextEcho(text);
    const copied = clipboardAdapter && clipboardAdapter.writeText ? Boolean(clipboardAdapter.writeText(text)) : false;
    sendJson(res, 200, { ok: true, copied });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/relay/history/clear') {
    const st = taskRelay.clearHistory();
    sendJson(res, 200, { ok: true, ...st });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/relay/history/delete') {
    const body = await readJsonBody(req);
    const st = taskRelay.deleteHistoryItem(body && body.id);
    sendJson(res, 200, { ok: true, ...st });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/relay/test') {
    const body = await readJsonBody(req);
    const result = taskRelay.triggerTestEvent(body.type);
    sendJson(res, 200, result);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/window/focus') {
    if (onFocusMainWindow) onFocusMainWindow();
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/restart-server') {
    const restartRes = await adbManager.restartServer({ forceKillOnHang: true, ignoreCooldown: true });
    let devices = [];
    if (typeof refreshAdbDevices === 'function') {
      devices = await refreshAdbDevices({ quick: false }).catch(() => []);
    } else if (typeof adbManager.listDevices === 'function') {
      devices = await adbManager.listDevices({ quick: true }).catch(() => []);
    }
    if (typeof broadcastConnections === 'function') broadcastConnections();
    sendJson(res, restartRes && restartRes.ok ? 200 : 500, {
      ok: Boolean(restartRes && restartRes.ok),
      error: (restartRes && restartRes.error) || '',
      devices,
    });
    return true;
  }

  return false;
}

module.exports = { handleConnectionAndRelayRoutes };
