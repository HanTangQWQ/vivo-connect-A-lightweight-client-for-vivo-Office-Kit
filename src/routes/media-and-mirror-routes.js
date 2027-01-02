'use strict';

async function handleMediaAndMirrorRoutes(req, res, urlObj, pathname, ctx) {
  const {
    DANGEROUS_OPEN_EXT_RE,
    adbBindings,
    adbManager,
    adbMusic,
    adbMusicVisualizer,
    adbPrefs,
    appPrefs,
    applyAdbDevices,
    autoConnectWirelessAdbForSlot,
    broadcastConnections,
    broadcastFeatures,
    broadcastSse,
    callbackServer,
    cameraShare,
    classifyTargetSubnet,
    clipboardSync,
    cloudManager,
    decodeDataUrlBuffer,
    discoverWirelessAdbWithDiagnostics,
    enableAutoSuperClipboard,
    extScreen,
    extTouchInput,
    findWirelessPortCandidatesForIp,
    getCombinedExtScreenStatus,
    getCombinedMirrorStatus,
    getConnectionsPayload,
    getLocalIpv4s,
    getTargetConnector,
    isLanIpv4,
    keyMouse,
    onCloseMirrorWindow,
    onOpenCameraPreviewWindow,
    onOpenMirrorWindow,
    path,
    pcMode,
    pollAdbBatteryLevels,
    pushLog,
    readJsonBody,
    refreshAdbDevices,
    refreshMdnsServices,
    registry,
    releaseFailedSlot,
    resolveSlotAllocation,
    resolveSlotLanIp,
    reverseAudio,
    screenMirror,
    sendJson,
    server,
    vdfsManager,
    vivoesBridge,
    webExtScreen,
    webMirror,
    webdavDrive,
  } = ctx;

  if (req.method === 'POST' && pathname === '/api/mirror/start') {
    const body = await readJsonBody(req);
    const requestedSlot = body.slot || '';
    const preferAdb = Boolean(body.preferAdb) || body.engine === 'adb';
    const engine = body.engine === 'auto'
      ? 'auto'
      : preferAdb
        ? 'adb'
        : body.engine === 'native'
          ? 'native'
          : 'web';
    const quality = body.quality !== undefined ? Number(body.quality) : 2;
    const fps = body.fps !== undefined ? Number(body.fps) : 60;
    const screenOff = Boolean(body.screenOff);
    const screenPrivacy = body.screenPrivacy !== undefined
      ? Boolean(body.screenPrivacy)
      : Boolean(appPrefs.get().mirrorScreenPrivacy);
    const audioOutput = body.audioOutput === 'pc' ? 'pc' : 'phone';
    const adbSerial = body.adbSerial ? String(body.adbSerial) : '';
    const onLog = (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'MIRROR', message });

    let effectiveTargets;
    if (!requestedSlot && adbSerial) {
      const matchedConnEntry = registry.entries().find(([, c]) => {
        if (!c || c.status !== 'connected') return false;
        return c.serial === adbSerial;
      });
      if (matchedConnEntry) {
        effectiveTargets = [matchedConnEntry[0]];
      } else {
        const devices = await adbManager.listDevices().catch(() => ctx.lastUsbDevices);
        const matchedDev = adbManager.findMatchingDevice(devices, { serial: adbSerial });
        const alloc = resolveSlotAllocation({
          deviceType: (matchedDev && matchedDev.deviceType) || '',
          serial: adbSerial,
          deviceId: (matchedDev && matchedDev.hardwareId) || adbSerial,
          hardwareId: (matchedDev && matchedDev.hardwareId) || '',
          product: (matchedDev && matchedDev.model) || '',
        });
        const s = alloc.slot;
        const autoConn = alloc.connector;
        try {
          await autoConn.connect({
            mode: 'adb',
            serial: adbSerial,
            deviceType: (matchedDev && matchedDev.deviceType) || registry.inferBaseType({ slot: s }),
            adbManager,
            deviceHint: matchedDev || null,
          });
          applyAdbDevices(devices);
        } catch (autoErr) {
          await releaseFailedSlot(s, autoConn).catch(() => {});
          onLog('warn', `ADB 自动建槽失败 (${adbSerial}): ${autoErr.message}`);
        }
        effectiveTargets = [s];
      }
    } else if (requestedSlot === 'both' || requestedSlot === 'all') {
      const allSlots = registry.keys();
      if (preferAdb) {
        const devs = await adbManager.listDevices().catch(() => []);
        effectiveTargets = allSlots.filter((s) => {
          const c = registry.get(s);
          return (c && c.status === 'connected') || Boolean(adbManager.findMatchingDevice(devs, { slot: s }));
        });
      } else {
        effectiveTargets = allSlots.filter((s) => {
          const c = registry.get(s);
          return c && c.status === 'connected';
        });
      }
    } else {
      const s = requestedSlot && registry.has(requestedSlot)
        ? requestedSlot
        : (() => {
            const c = getTargetConnector(requestedSlot);
            const found = registry.entries().find(([, conn]) => conn === c);
            return found ? found[0] : (registry.inferBaseType({ slot: requestedSlot }) || 'phone');
          })();
      const targetConn = registry.get(s);
      effectiveTargets = ((targetConn && targetConn.status === 'connected') || preferAdb || adbSerial) ? [s] : [];
    }

    if (!effectiveTargets.length) {
      throw new Error('请先连接至少一台手机或平板后再开启投屏');
    }

    const mirrorUrls = [];
    const engines = {};
    let openInBrowser = false;

    const startWebMirror = (s, targetConn, { preferAdb: useAdb = false, adbSerial: serial = adbSerial } = {}) =>
      webMirror.start(targetConn, {
        slot: s,
        quality,
        fps,
        preferAdb: useAdb,
        screenOff,
        screenPrivacy,
        audioOutput,
        adbSerial: serial,
        adbManager,
        onLog,
        onStateChange: broadcastFeatures,
      });

    for (const s of effectiveTargets) {
      pcMode.stop(s, 'switch-display');
      const targetConn = registry.get(s);
      const isAdbOnlySlot = Boolean(targetConn && targetConn.mode === 'adb');
      const slotBinding = adbBindings.get(s);
      const resolvedSerial =
        (effectiveTargets.length === 1 && adbSerial) ||
        (slotBinding && slotBinding.serial) ||
        (targetConn && targetConn.serial) ||
        '';
      let usedEngine = isAdbOnlySlot ? 'adb' : engine;
      if (isAdbOnlySlot) {
        await startWebMirror(s, targetConn, { preferAdb: true, adbSerial: resolvedSerial });
        usedEngine = 'adb';
      } else if (engine === 'auto') {
        try {
          await startWebMirror(s, targetConn, { preferAdb: true, adbSerial: resolvedSerial });
          usedEngine = 'adb';
        } catch (adbErr) {
          webMirror.stop(s);
          onLog('warn', `[${s}] ADB 投屏不可用：${adbErr.message}，改用 WebCodecs 投屏`);
          try {
            await startWebMirror(s, targetConn);
            usedEngine = 'web';
          } catch (webErr) {
            webMirror.stop(s);
            onLog('warn', `[${s}] WebCodecs 投屏不可用：${webErr.message}，改用原生 vivoScreen 投屏`);
            await screenMirror.start(targetConn, { slot: s, screenPrivacy, onLog, onStateChange: broadcastFeatures });
            usedEngine = 'native';
          }
        }
      } else if (engine === 'native') {
        await screenMirror.start(targetConn, { slot: s, screenPrivacy, onLog, onStateChange: broadcastFeatures });
      } else {
        await startWebMirror(s, targetConn, { preferAdb, adbSerial: resolvedSerial });
      }

      engines[s] = usedEngine;
      if (usedEngine === 'adb' || usedEngine === 'web') {
        const url = `/mirror.html?slot=${encodeURIComponent(s)}`;
        mirrorUrls.push({ slot: s, url });
        if (onOpenMirrorWindow) {
          const dInfo = (targetConn && targetConn.deviceInfo) || {};
          const wmSess = webMirror.sessions && webMirror.sessions.get(s);
          const winTitleName =
            dInfo.mobileDeviceName ||
            (wmSess && wmSess.deviceName) ||
            (String(s).startsWith('pad') ? '平板' : '手机');
          onOpenMirrorWindow({
            slot: s,
            deviceType: dInfo.deviceType || (targetConn && targetConn.deviceType) || '',
            url,
            title: `${winTitleName} · 投屏`,
          });
        } else {
          openInBrowser = true;
        }
      }
    }
    broadcastFeatures();
    sendJson(res, 200, {
      ok: true,
      engine,
      engines,
      mirrorUrls,
      openInBrowser,
      screenMirror: getCombinedMirrorStatus(),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/mirror/reconfigure') {
    const body = await readJsonBody(req);
    const slot = String(body.slot || '').trim() || ctx.activeSlot || 'phone';
    const status = await webMirror.reconfigure(slot, {
      quality: body.quality !== undefined ? Number(body.quality) : undefined,
      fps: body.fps !== undefined ? Number(body.fps) : undefined,
      audioOutput: body.audioOutput !== undefined ? (body.audioOutput === 'pc' ? 'pc' : 'phone') : undefined,
    });
    broadcastFeatures();
    sendJson(res, 200, { ok: true, screenMirror: getCombinedMirrorStatus(), webMirror: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/mirror/screen-off') {
    const body = await readJsonBody(req);
    const slot = String(body.slot || '').trim() || ctx.activeSlot || 'phone';
    const status = await webMirror.setScreenOff(slot, Boolean(body.enabled));
    broadcastFeatures();
    sendJson(res, 200, { ok: true, screenMirror: getCombinedMirrorStatus(), webMirror: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/mirror/screen-privacy') {
    const body = await readJsonBody(req);
    const slot = String(body.slot || '').trim() || ctx.activeSlot || 'phone';
    const enabled = Boolean(body.enabled);
    const status = await webMirror.setScreenPrivacy(slot, enabled);
    const nextPrefs = appPrefs.update({ mirrorScreenPrivacy: enabled });
    broadcastSse('app-prefs', nextPrefs);
    broadcastFeatures();
    sendJson(res, 200, { ok: true, screenPrivacy: enabled, screenMirror: getCombinedMirrorStatus(), webMirror: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/mirror/audio-output') {
    const body = await readJsonBody(req);
    const slot = String(body.slot || '').trim() || ctx.activeSlot || 'phone';
    const next = body.audioOutput === 'pc' ? 'pc' : 'phone';
    const status = await webMirror.setAudioOutput(slot, next);
    broadcastFeatures();
    sendJson(res, 200, { ok: true, audioOutput: next, screenMirror: getCombinedMirrorStatus(), webMirror: status });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/mirror/apps') {
    const slot = String(urlObj.searchParams.get('slot') || '').trim() || ctx.activeSlot || 'phone';
    const result = await webMirror.listLaunchableApps(slot, { adbManager });
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/mirror/subwindow/open') {
    const body = await readJsonBody(req);
    const slot = String(body.slot || '').trim() || ctx.activeSlot || 'phone';
    const packageName = String(body.packageName || '').trim();
    const appName = String(body.appName || '').trim();
    const onLog = (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'MIRROR', message });
    const sub = await webMirror.openSubWindow(slot, {
      packageName,
      appName,
      adbManager,
      onLog,
      onStateChange: broadcastFeatures,
      onSubWindowClosed: (subSlot) => {
        if (onCloseMirrorWindow) onCloseMirrorWindow(subSlot);
        broadcastFeatures();
      },
    });
    const url = `/mirror.html?slot=${encodeURIComponent(sub.slot)}&sub=1&appName=${encodeURIComponent(sub.appName || '')}`;
    let openInBrowser = false;
    if (onOpenMirrorWindow) {
      onOpenMirrorWindow({
        slot: sub.slot,
        parentSlot: slot,
        isSubWindow: true,
        deviceType: 'phone',
        url,
        title: sub.appName || sub.packageName || '应用窗口',
      });
    } else {
      openInBrowser = true;
    }
    broadcastFeatures();
    sendJson(res, 200, {
      ok: true,
      ...sub,
      url,
      openInBrowser,
      screenMirror: getCombinedMirrorStatus(),
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/adb/mdns') {
    const targetIp = String(urlObj.searchParams.get('ip') || '').trim();
    const deepScan = urlObj.searchParams.get('deepScan') === '1';
    if (typeof discoverWirelessAdbWithDiagnostics === 'function') {
      const result = await discoverWirelessAdbWithDiagnostics({ targetIp, deepScan });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }
    const services = await refreshMdnsServices({ targetIps: targetIp ? [targetIp] : [], probeKnown: true });
    sendJson(res, 200, { ok: true, services, scanned: null, diagnostic: null });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/adb/music/state') {
    sendJson(res, 200, { ok: true, music: adbMusic.getState() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/music/refresh') {
    const music = await adbMusic.refresh();
    sendJson(res, 200, { ok: true, music });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/music/device') {
    const body = await readJsonBody(req);
    const serial = String((body && body.serial) || 'auto').trim() || 'auto';
    const music = await adbMusic.setSelectedSerial(serial);
    sendJson(res, 200, { ok: true, music });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/music/control') {
    const body = await readJsonBody(req);
    const result = await adbMusic.control(body && body.action, body || {});
    const statusCode = result.ok ? 200 : result.unsupported ? 501 : 400;
    sendJson(res, statusCode, { ...result, music: adbMusic.getState() });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/adb/music/cover') {
    const key = String(urlObj.searchParams.get('key') || '').trim();
    const cover = adbMusic.getCover(key);
    if (!cover) {
      sendJson(res, 404, { ok: false, error: '封面未缓存' });
      return true;
    }
    res.writeHead(200, {
      'Content-Type': cover.contentType || 'image/jpeg',
      'Content-Length': cover.buffer.length,
      'Cache-Control': 'public, max-age=300',
    });
    res.end(cover.buffer);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/adb/music/app-icon') {
    const pkg = String(urlObj.searchParams.get('pkg') || '').trim();
    const icon = adbMusic.getAppIcon(pkg);
    if (!icon) {
      sendJson(res, 404, { ok: false, error: '应用图标未缓存' });
      return true;
    }
    res.writeHead(200, {
      'Content-Type': icon.contentType || 'image/png',
      'Content-Length': icon.buffer.length,
      'Cache-Control': 'public, max-age=600',
    });
    res.end(icon.buffer);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/adb/music/spectrum') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    adbMusicVisualizer.attachClient(res);
    req.on('close', () => {
      adbMusicVisualizer.detachClient(res);
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/wireless-auto') {
    ctx.autoConnectSuspended = false;
    const body = await readJsonBody(req);
    const slot = String((body && body.slot) || '').trim();
    const rawIp = String((body && body.ip) || '').trim();
    const targetConn = slot && registry.has(slot) ? registry.get(slot) : null;
    if (targetConn && targetConn.status === 'connected' && targetConn.mode !== 'adb') {
      const autoRes = await autoConnectWirelessAdbForSlot(slot, targetConn, { force: true, fallback5555: true });
      sendJson(res, autoRes.ok ? 200 : 409, autoRes);
      return true;
    }
    const effectiveIp = isLanIpv4(rawIp) ? rawIp : resolveSlotLanIp(targetConn);
    if (!effectiveIp) {
      sendJson(res, 400, { ok: false, error: '缺少有效的设备局域网 IP 地址', mdnsServices: ctx.lastMdnsServices });
      return true;
    }
    const { mdnsServices, candidates } = await findWirelessPortCandidatesForIp(effectiveIp, slot);
    for (const cand of candidates) {
      try {
        await adbManager.connectWireless(cand.ip, cand.port);
        const devices = await adbManager.listDevices().catch(() => ctx.lastUsbDevices);
        applyAdbDevices(devices);
        await pollAdbBatteryLevels({ force: true }).catch(() => {});
        pushLog({
          time: new Date().toISOString(),
          level: 'info',
          tag: 'ADB',
          message: `自动连接无线 ADB 成功: ${cand.serial} (${cand.source})`,
        });
        sendJson(res, 200, {
          ok: true,
          serial: cand.serial,
          ip: cand.ip,
          port: cand.port,
          source: cand.source,
          mdnsServices,
          devices,
          connections: getConnectionsPayload(),
        });
        return true;
      } catch (_) {
        // continue to next candidate
      }
    }
    const sub = typeof classifyTargetSubnet === 'function' ? classifyTargetSubnet(effectiveIp) : null;
    const isCrossSubnet = Boolean(sub && sub.crossSubnet);
    sendJson(res, 409, {
      ok: false,
      ip: effectiveIp,
      crossSubnet: isCrossSubnet,
      localIp: isCrossSubnet ? sub.preferredLocalIp : '',
      mdnsServices,
      error: isCrossSubnet
        ? `设备 (${effectiveIp}) 与本机 (${sub.preferredLocalIp}) 不在同一网段，组播 mDNS 无法跨网段发现动态端口；请点击「发现端口 / 深度扫描」或手动输入无线调试端口`
        : '未发现可用的无线调试端口（请确认设备已开启无线调试并完成过一次配对）',
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/wireless-pair') {
    const body = await readJsonBody(req);
    const result = await adbManager.pairWireless(body.ip, body.port, body.code);
    pushLog({ time: new Date().toISOString(), level: 'info', tag: 'ADB', message: `无线 ADB 配对成功: ${body.ip}:${body.port}` });
    sendJson(res, 200, result);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/wireless-connect') {
    ctx.autoConnectSuspended = false;
    const body = await readJsonBody(req);
    let result;
    try {
      result = await adbManager.connectWireless(body.ip, body.port);
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      const cleanIp = String(body.ip || '').trim();
      const cleanPort = Number(body.port) || 5555;
      const targetSer = `${cleanIp}:${cleanPort}`;
      const isMdnsDiscovered =
        cleanPort !== 5555 &&
        Array.isArray(ctx.lastMdnsServices) &&
        ctx.lastMdnsServices.some((s) => s && s.serial === targetSer);
      if (/failed to connect/i.test(msg) && isMdnsDiscovered) {
        throw new Error(`${msg}（该动态端口已通过 mDNS 发现但被设备拒绝，请先在「配对」中用手机配对码配对一次）`);
      }
      throw err;
    }
    const devices = await adbManager.listDevices().catch(() => ctx.lastUsbDevices);
    applyAdbDevices(devices);
    await pollAdbBatteryLevels({ force: true }).catch(() => {});
    pushLog({ time: new Date().toISOString(), level: 'info', tag: 'ADB', message: `无线 ADB 已连接: ${result.serial}` });
    sendJson(res, 200, { ...result, devices, connections: getConnectionsPayload() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/wireless-disconnect') {
    const body = await readJsonBody(req);
    const slot = String(body.slot || '').trim();
    const binding = slot ? adbBindings.get(slot) : null;
    const target = String(body.serial || '').trim()
      || (body.ip ? `${String(body.ip).trim()}:${Number(body.port) || 5555}` : '')
      || (binding && binding.wirelessSerial)
      || '';
    if (!target) {
      throw new Error('当前设备未连接无线 ADB');
    }
    const result = await adbManager.disconnectWireless(target);
    if (slot && adbPrefs.get(slot)?.mode === 'wireless') {
      adbPrefs.delete(slot);
    }
    const devices = await adbManager.listDevices().catch(() => ctx.lastUsbDevices);
    applyAdbDevices(devices);
    pushLog({ time: new Date().toISOString(), level: 'info', tag: 'ADB', message: `无线 ADB 已断开: ${result.serial}` });
    sendJson(res, 200, { ...result, devices, connections: getConnectionsPayload() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/stylus/refresh') {
    const body = await readJsonBody(req).catch(() => ({}));
    const slot = String((body && body.slot) || '').trim();
    await pollAdbBatteryLevels({ force: true, slots: slot ? [slot] : null });
    sendJson(res, 200, { ok: true, connections: getConnectionsPayload() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/tcpip') {
    const body = await readJsonBody(req);
    const result = await adbManager.enableTcpip(body.serial, body.port || 5555);
    pushLog({ time: new Date().toISOString(), level: 'info', tag: 'ADB', message: `已开启设备 TCP/IP ADB (${body.serial}:${result.port})` });
    sendJson(res, 200, result);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/transport') {
    const body = await readJsonBody(req);
    const slot = String(body.slot || '').trim() || ctx.activeSlot || 'phone';
    const target = registry.get(slot);
    if (!target) {
      sendJson(res, 404, { ok: false, error: `未知设备通道: ${slot}` });
      return true;
    }
    const mode = body.transport === 'wireless' ? 'wireless' : 'auto';
    if (mode === 'wireless') {
      let binding = adbBindings.get(slot);
      if (!binding || !binding.wirelessSerial) {
        await autoConnectWirelessAdbForSlot(slot, target, { force: true, fallback5555: true }).catch((err) => {
          pushLog({
            time: new Date().toISOString(),
            level: 'warn',
            tag: 'ADB',
            message: `${slot} 无线 ADB 自动连接失败: ${err.message}`,
          });
        });
        await refreshAdbDevices({ quick: false });
        binding = adbBindings.get(slot);
      }
      if (!binding || !binding.wirelessSerial) {
        sendJson(res, 409, {
          ok: false,
          error: '未找到该设备可用的无线 ADB 连接，请先在连接中心完成无线调试配对',
        });
        return true;
      }
      adbPrefs.set(slot, { mode: 'wireless', hardwareId: (binding && binding.hardwareId) || '' });
    } else {
      adbPrefs.delete(slot);
    }
    // Apply the choice to the current device list immediately, then refresh from adb.
    applyAdbDevices(ctx.lastUsbDevices);
    await refreshAdbDevices({ quick: false });
    await pollAdbBatteryLevels({ force: true }).catch(() => {});
    sendJson(res, 200, {
      ok: true,
      adb: adbBindings.get(slot) || null,
      usbDevices: ctx.lastUsbDevices,
      connections: getConnectionsPayload(),
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/clipboard/status') {
    sendJson(res, 200, { ok: true, clipboard: clipboardSync.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/clipboard/toggle') {
    const body = await readJsonBody(req);
    const slot = String(body.slot || '').trim() || ctx.activeSlot || 'phone';
    const enabled = Boolean(body.enabled);
    const status = clipboardSync.setSlotEnabled(slot, enabled);
    if (keyMouse) {
      const kmSt = keyMouse.getStatus();
      const slotSt = kmSt && kmSt.slots && kmSt.slots[slot];
      const conn = registry.get(slot);
      if (!enabled && slotSt && (slotSt.superClipboardActive || slotSt.relayConnected)) {
        keyMouse.setSuperClipboardEnabled(slot, false).catch(() => {});
      } else if (
        enabled &&
        enableAutoSuperClipboard &&
        clipboardSync.isSlotImageEnabled(slot) &&
        kmSt && kmSt.available &&
        conn && conn.status === 'connected' && conn.mode !== 'adb' &&
        !(conn.mode === 'demo' || (conn.deviceInfo && conn.deviceInfo.isDemoDevice))
      ) {
        keyMouse.setSuperClipboardEnabled(slot, true, { ipcPort: callbackServer.port || 9199 }).catch(() => {});
      }
    }
    sendJson(res, 200, { ok: true, clipboard: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/clipboard/config') {
    const body = await readJsonBody(req);
    const slot = body.slot ? String(body.slot).trim() : '';
    const hasSlotVal = body.imageEnabled !== undefined || body.imageSyncEnabled !== undefined;
    if (slot && hasSlotVal) {
      const next = Boolean(body.imageEnabled !== undefined ? body.imageEnabled : body.imageSyncEnabled);
      clipboardSync.setSlotImageEnabled(slot, next);
      const curSlots = { ...(appPrefs.get().clipboardImageSyncSlots || {}) };
      curSlots[slot] = next;
      appPrefs.update({ clipboardImageSyncSlots: curSlots });
      if (!next && keyMouse) {
        const kmSt = keyMouse.getStatus();
        const slotSt = kmSt && kmSt.slots && kmSt.slots[slot];
        if (slotSt && slotSt.superClipboardActive && !slotSt.active) {
          keyMouse.setSuperClipboardEnabled(slot, false).catch(() => {});
        }
      }
      broadcastSse('app-prefs', appPrefs.get());
    } else if (body.imageSyncEnabled !== undefined) {
      const next = Boolean(body.imageSyncEnabled);
      appPrefs.update({ clipboardImageSync: next, clipboardImageSyncSlots: {} });
      clipboardSync.setImageSyncEnabled(next);
      if (!next && keyMouse) {
        const kmSt = keyMouse.getStatus();
        for (const [s, slotSt] of Object.entries((kmSt && kmSt.slots) || {})) {
          if (slotSt && slotSt.superClipboardActive && !slotSt.active) {
            keyMouse.setSuperClipboardEnabled(s, false).catch(() => {});
          }
        }
      }
      broadcastSse('app-prefs', appPrefs.get());
    }
    sendJson(res, 200, { ok: true, clipboard: clipboardSync.getStatus(), prefs: appPrefs.get() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/clipboard/push') {
    const body = await readJsonBody(req);
    const result = await clipboardSync.pushNow(body.slot || 'both', body.text || '', {
      preferImage: Boolean(body.preferImage),
    });
    sendJson(res, 200, { ok: true, ...result, clipboard: clipboardSync.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/clipboard/push-image') {
    const body = await readJsonBody(req, 22 * 1024 * 1024);
    const slot = body.slot || 'both';
    let result;
    if (body.id) {
      const id = String(body.id).trim();
      if (!/^[A-Za-z0-9_-]+$/.test(id)) {
        sendJson(res, 400, { ok: false, error: '无效的图片 ID' });
        return true;
      }
      const cached = clipboardSync.getImage(id);
      if (!cached || !Buffer.isBuffer(cached.buffer) || cached.buffer.length === 0) {
        sendJson(res, 404, { ok: false, error: '剪贴板图片记录不存在或已过期' });
        return true;
      }
      result = await clipboardSync.pushNow(slot, '', {
        imageBuffer: cached.buffer,
        mimeType: cached.mimeType || 'image/png',
        width: Number(cached.width) || 0,
        height: Number(cached.height) || 0,
        fileName: body.fileName ? String(body.fileName) : (cached.fileName || ''),
      });
    } else if (body.dataUrl) {
      const decoded = decodeDataUrlBuffer(body.dataUrl);
      if (!decoded || !Buffer.isBuffer(decoded.buffer) || decoded.buffer.length === 0) {
        sendJson(res, 400, { ok: false, error: '无效的图片数据' });
        return true;
      }
      const { detectImageMimeFromBuffer } = require('../clipboard-sync');
      const detectedMime = detectImageMimeFromBuffer(decoded.buffer);
      const declaredMime = String(decoded.mimeType || '').split(';')[0].trim().toLowerCase();
      if (!detectedMime) {
        sendJson(res, 400, { ok: false, error: `不支持的图片格式或内容无效: ${declaredMime || 'unknown'}` });
        return true;
      }
      if (declaredMime && declaredMime !== 'application/octet-stream' && !/^image\/(png|jpeg|jpg|webp|gif|bmp)$/.test(declaredMime)) {
        sendJson(res, 400, { ok: false, error: `不支持的图片格式: ${declaredMime}` });
        return true;
      }
      const mime = detectedMime;
      if (decoded.buffer.length > clipboardSync.maxImageBytes) {
        sendJson(res, 413, { ok: false, error: `图片过大（上限 ${Math.round(clipboardSync.maxImageBytes / 1024 / 1024)} MB）` });
        return true;
      }
      result = await clipboardSync.pushNow(slot, '', {
        imageBuffer: decoded.buffer,
        mimeType: mime,
        width: Number(body.width) || 0,
        height: Number(body.height) || 0,
        fileName: body.fileName ? String(body.fileName) : '',
      });
    } else {
      result = await clipboardSync.pushNow(slot, '', { preferImage: true });
    }
    sendJson(res, 200, { ok: true, ...result, clipboard: clipboardSync.getStatus() });
    return true;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/clipboard/image/')) {
    let id = '';
    try {
      id = decodeURIComponent(pathname.slice('/api/clipboard/image/'.length)).split('/')[0];
    } catch (_) {
      sendJson(res, 400, { ok: false, error: '无效的图片 ID 编码' });
      return true;
    }
    if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) {
      sendJson(res, 400, { ok: false, error: '无效的图片 ID' });
      return true;
    }
    const entry = clipboardSync.getImage(id);
    if (!entry || !Buffer.isBuffer(entry.buffer)) {
      sendJson(res, 404, { ok: false, error: '剪贴板图片不存在或已过期' });
      return true;
    }
    const safeMime = /^image\/(png|jpeg|webp|gif|bmp)$/.test(String(entry.mimeType || ''))
      ? entry.mimeType
      : 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': safeMime,
      'Content-Length': entry.buffer.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    res.end(entry.buffer);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/clipboard/copy-text') {
    const body = await readJsonBody(req);
    const result = clipboardSync.copyHistoryTextToPc(body && body.text ? String(body.text) : '');
    sendJson(res, 200, { ok: true, ...result, clipboard: clipboardSync.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/clipboard/copy-image') {
    const body = await readJsonBody(req);
    const result = clipboardSync.copyHistoryImageToPc(body.id || '');
    sendJson(res, 200, { ok: true, ...result, clipboard: clipboardSync.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/clipboard/super') {
    const body = await readJsonBody(req);
    const slot = String(body.slot || '').trim() || ctx.activeSlot || 'phone';
    const enabled = Boolean(body.enabled);
    if (!keyMouse || typeof keyMouse.setSuperClipboardEnabled !== 'function') {
      sendJson(res, 400, { ok: false, error: '当前环境不支持超级剪贴板' });
      return true;
    }
    const kmSt = keyMouse.getStatus();
    const slotSt = kmSt && kmSt.slots && kmSt.slots[slot];
    const result = await keyMouse.setSuperClipboardEnabled(slot, enabled, {
      ipcPort: callbackServer.port || 9199,
      forceHandshake: Boolean(enabled && !(slotSt && slotSt.relayConnected)),
    });
    sendJson(res, 200, { ok: true, ...result, clipboard: clipboardSync.getStatus(), keyMouse: keyMouse.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/mirror/stop') {
    const body = await readJsonBody(req);
    const stopSlot = body.slot || 'all';
    webMirror.stop(stopSlot);
    screenMirror.stop(stopSlot);
    if (onCloseMirrorWindow) onCloseMirrorWindow(stopSlot);
    broadcastFeatures();
    sendJson(res, 200, { ok: true, screenMirror: getCombinedMirrorStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/extscreen/start') {
    const body = await readJsonBody(req);
    const requestedSlot = body.slot || '';
    const direction = body.direction !== undefined ? Number(body.direction) : 90;
    const isClone = Boolean(body.isClone);
    const ipcPort = callbackServer.port || 9199;
    const onLog = (level, message) => pushLog({ time: new Date().toISOString(), level, tag: 'EXTSCR', message });
    if (requestedSlot === 'both' || requestedSlot === 'all') {
      const targets = registry
        .entries()
        .filter(([, c]) => c && c.status === 'connected' && c.mode !== 'adb')
        .map(([s]) => s);
      if (!targets.length) throw new Error('请先连接至少一台支持扩展屏的 vivo 平板或手机后再开启屏幕扩展');
      for (const s of targets) {
        pcMode.stop(s, 'switch-display');
        await extScreen.start(registry.get(s), {
          slot: s,
          direction,
          isClone,
          ipcPort,
          vivoesBridge,
          onLog,
          onStateChange: broadcastFeatures,
        });
      }
      broadcastFeatures();
      sendJson(res, 200, { ok: true, extScreen: extScreen.getStatus() });
      return true;
    }
    const padConn = registry.get('pad');
    const fallbackSlot = padConn && padConn.status === 'connected' && padConn.mode !== 'adb' ? 'pad' : ctx.activeSlot;
    const targetSlot = requestedSlot && registry.has(requestedSlot) ? requestedSlot : fallbackSlot;
    pcMode.stop(targetSlot, 'switch-display');
    const targetConn = getTargetConnector(targetSlot);
    if (targetConn && targetConn.mode === 'adb') {
      throw new Error('通用 ADB 设备暂不支持扩展屏（需 vivo 办公套件 10380 协议）');
    }
    const status = await extScreen.start(targetConn, {
      slot: targetSlot,
      direction,
      isClone,
      ipcPort,
      vivoesBridge,
      onLog,
      onStateChange: broadcastFeatures,
    });
    broadcastFeatures();
    sendJson(res, 200, { ok: true, extScreen: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/extscreen/stop') {
    const body = await readJsonBody(req);
    const stopSlot = body.slot || 'all';
    extScreen.stop(stopSlot);
    webExtScreen.stop(stopSlot);
    if (webExtScreen.sessions.size === 0) extTouchInput.stop();
    broadcastFeatures();
    sendJson(res, 200, { ok: true, extScreen: getCombinedExtScreenStatus() });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/extscreen/web/status') {
    sendJson(res, 200, { ok: true, webExtScreen: webExtScreen.getStatus(), extScreen: getCombinedExtScreenStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/extscreen/web/start') {
    const body = await readJsonBody(req);
    const slot = String((body && body.slot) || ctx.activeSlot || 'pad').trim();
    const targetConn = getTargetConnector(slot);
    const binding = adbBindings.get(slot);
    const adbSerial = String((body && body.adbSerial) || (binding && binding.serial) || (targetConn && targetConn.serial) || '').trim();
    const addr = server.address();
    const portNum = (addr && typeof addr === 'object' && addr.port) ? addr.port : 18380;
    pcMode.stop(slot, 'switch-display');
    await webExtScreen.start(slot, {
      connector: targetConn,
      adbManager,
      adbSerial,
      serverPort: portNum,
      localIps: getLocalIpv4s(),
      sourceId: (body && body.sourceId) || '',
      sourceName: (body && body.sourceName) || '桌面扩展屏',
      sourceKind: (body && body.sourceKind) || '',
      targetBounds: (body && body.targetBounds) || null,
      windowHwnd: Number((body && body.windowHwnd) || 0),
      width: Number((body && body.width) || 1920),
      height: Number((body && body.height) || 1080),
      fps: Number((body && body.fps) || 60),
      bitrate: Number((body && body.bitrate) || 8000000),
      allowTouch: body && body.allowTouch !== undefined ? Boolean(body.allowTouch) : true,
      autoOpenBrowserOnDevice: body && body.autoOpenBrowserOnDevice !== undefined ? Boolean(body.autoOpenBrowserOnDevice) : true,
    });
    broadcastFeatures();
    sendJson(res, 200, { ok: true, webExtScreen: webExtScreen.getStatus(), extScreen: getCombinedExtScreenStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/extscreen/web/reopen') {
    const body = await readJsonBody(req);
    const slot = String((body && body.slot) || ctx.activeSlot || 'pad').trim();
    const result = await webExtScreen.reopenOnDevice(slot);
    broadcastFeatures();
    sendJson(res, result.ok ? 200 : 400, { ...result, webExtScreen: webExtScreen.getStatus(), extScreen: getCombinedExtScreenStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/extscreen/web/stop') {
    const body = await readJsonBody(req);
    webExtScreen.stop((body && body.slot) || 'all');
    if (webExtScreen.sessions.size === 0) extTouchInput.stop();
    broadcastFeatures();
    sendJson(res, 200, { ok: true, webExtScreen: webExtScreen.getStatus(), extScreen: getCombinedExtScreenStatus() });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/keymouse/status') {
    sendJson(res, 200, { ok: true, keyMouse: keyMouse.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/keymouse/start') {
    const body = await readJsonBody(req);
    const slot = String((body && body.slot) || ctx.activeSlot || 'phone').trim();
    const kmTarget = registry.get(slot);
    if (kmTarget && kmTarget.mode === 'adb') {
      throw new Error('通用 ADB 设备暂不支持键鼠协同（需 vivo 办公套件 10380 协议）');
    }
    const result = await keyMouse.start(slot, { ipcPort: callbackServer.port || 9199 });
    broadcastFeatures();
    sendJson(res, 200, {
      ok: true,
      started: Boolean(result.ok),
      active: Boolean(result.active),
      showWindow: result.showWindow || '',
      dialog: result.dialog || null,
      keyMouse: result.status || keyMouse.getStatus(),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/keymouse/stop') {
    const body = await readJsonBody(req);
    const result = await keyMouse.stop((body && body.slot) || 'all');
    broadcastFeatures();
    sendJson(res, 200, { ok: true, keyMouse: result.status || keyMouse.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/keymouse/dialog-select') {
    const body = await readJsonBody(req);
    const slot = String((body && body.slot) || ctx.activeSlot || 'phone').trim();
    const result = await keyMouse.respondDialog(slot, {
      dialogName: (body && body.dialogName) || '',
      userSelect: (body && body.userSelect) || '',
    });
    broadcastFeatures();
    sendJson(res, 200, {
      ok: true,
      started: Boolean(result.ok),
      active: Boolean(result.active),
      cancelled: Boolean(result.cancelled),
      showWindow: result.showWindow || '',
      dialog: result.dialog || null,
      keyMouse: result.status || keyMouse.getStatus(),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/keymouse/positions') {
    const body = await readJsonBody(req);
    const kmStatus = keyMouse.updatePositions((body && body.order) || []);
    broadcastFeatures();
    sendJson(res, 200, { ok: true, keyMouse: kmStatus });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/camera/status') {
    if (urlObj.searchParams.get('refreshDriver') === '1') {
      await cameraShare.checkVirtualCameraInstalled({ force: true });
    }
    sendJson(res, 200, { ok: true, cameraShare: cameraShare.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/camera/start') {
    const body = await readJsonBody(req);
    const slot = String((body && body.slot) || '').trim();
    const camTarget = slot ? registry.get(slot) : getTargetConnector(slot);
    if (camTarget && camTarget.mode === 'adb') {
      throw new Error('通用 ADB 设备暂不支持共享摄像头（需 vivo 办公套件 10380 协议）');
    }
    const status = await cameraShare.start(slot, {
      from: (body && body.from) || undefined,
      timeoutMs: Number((body && body.timeoutMs) || 15000),
    });
    broadcastFeatures();
    sendJson(res, 200, { ok: true, cameraShare: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/camera/stop') {
    const body = await readJsonBody(req);
    const status = cameraShare.stop((body && body.reason) || 'user');
    broadcastFeatures();
    sendJson(res, 200, { ok: true, cameraShare: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/camera/config') {
    const body = await readJsonBody(req);
    const status = cameraShare.updateConfig(body || {});
    broadcastFeatures();
    sendJson(res, 200, { ok: true, cameraShare: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/camera/state') {
    const body = await readJsonBody(req);
    const stateNum = Number(body && body.state);
    const status = cameraShare.setPaused(stateNum === 0);
    broadcastFeatures();
    sendJson(res, 200, { ok: true, cameraShare: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/camera/enable-phone') {
    const body = await readJsonBody(req);
    const result = cameraShare.requestEnableOnPhone((body && body.slot) || '');
    sendJson(res, 200, { ok: true, ...result, cameraShare: cameraShare.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/camera/install-driver') {
    const check = await cameraShare.installVirtualCameraDriver();
    broadcastFeatures();
    sendJson(res, 200, { ok: true, driver: check, cameraShare: cameraShare.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/camera/uninstall-driver') {
    const check = await cameraShare.uninstallVirtualCameraDriver();
    broadcastFeatures();
    sendJson(res, 200, { ok: true, driver: check, cameraShare: cameraShare.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/camera/open-preview-window') {
    if (typeof onOpenCameraPreviewWindow === 'function') {
      onOpenCameraPreviewWindow();
      sendJson(res, 200, { ok: true, native: true, url: '/camera-preview.html' });
      return true;
    }
    sendJson(res, 200, { ok: true, native: false, url: '/camera-preview.html' });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/pcmode/status') {
    sendJson(res, 200, { ok: true, pcMode: pcMode.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/pcmode/start') {
    const body = await readJsonBody(req);
    const slot = String((body && body.slot) || ctx.activeSlot || 'phone').trim();
    const targetConn = getTargetConnector(slot);
    if (targetConn && targetConn.mode === 'adb') {
      throw new Error('通用 ADB 设备暂不支持手机端电脑模式（需 vivo 办公套件 10380 协议）');
    }
    const clipSt = clipboardSync.getStatus();
    const clipEnabled =
      clipSt && clipSt.slots && clipSt.slots[slot] ? Boolean(clipSt.slots[slot].enabled) : true;
    const status = await pcMode.start(targetConn, {
      slot,
      quality: body && body.quality !== undefined ? Number(body.quality) : undefined,
      audioOutputDevice: body && body.audioOutputDevice !== undefined ? Number(body.audioOutputDevice) : undefined,
      fileOpenMethod: body && body.fileOpenMethod !== undefined ? Number(body.fileOpenMethod) : undefined,
      clipboardEnabled: clipEnabled,
      timeoutMs: Number((body && body.timeoutMs) || 10000),
    });
    broadcastFeatures();
    sendJson(res, 200, { ok: true, pcMode: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/pcmode/stop') {
    const body = await readJsonBody(req);
    const status = pcMode.stop((body && body.slot) || 'all', (body && body.reason) || 'user');
    broadcastFeatures();
    sendJson(res, 200, { ok: true, pcMode: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/pcmode/settings') {
    const body = await readJsonBody(req);
    const status = pcMode.updateSettings(body || {});
    broadcastFeatures();
    sendJson(res, 200, { ok: true, pcMode: status });
    return true;
  }

  // ===== VDFS 虚拟磁盘 =====
  if (req.method === 'GET' && pathname === '/api/vdfs/status') {
    if (urlObj.searchParams.get('refresh') === '1') {
      await vdfsManager.checkDriver({ force: true });
    }
    sendJson(res, 200, { ok: true, vdfs: vdfsManager.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/vdfs/start') {
    const body = await readJsonBody(req);
    const slot = String((body && body.slot) || ctx.activeSlot || 'phone').trim();
    const cloudDeviceId = String((body && body.cloudDeviceId) || '').trim();
    const targetConn = cloudDeviceId ? null : getTargetConnector(slot);
    const vdfs = await vdfsManager.start(slot, targetConn, { cloudDeviceId });
    broadcastSse('vdfs-status', vdfs);
    broadcastFeatures();
    sendJson(res, 200, { ok: true, vdfs });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/vdfs/stop') {
    const body = await readJsonBody(req);
    const slot = body && body.all ? 'all' : String((body && body.slot) || 'all').trim();
    const vdfs = await vdfsManager.stop(slot);
    broadcastSse('vdfs-status', vdfs);
    broadcastFeatures();
    sendJson(res, 200, { ok: true, vdfs });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/vdfs/open-folder') {
    const body = await readJsonBody(req).catch(() => ({}));
    const slot = String((body && body.slot) || ctx.activeSlot || 'phone').trim() || 'phone';
    const driveSt = webdavDrive && typeof webdavDrive.getStatus === 'function' ? webdavDrive.getStatus() : null;
    const dSlot = driveSt && driveSt.slots && driveSt.slots[slot];
    if (dSlot && dSlot.mounted && (dSlot.mountPath || dSlot.driveLetter)) {
      const mountPath = webdavDrive.openDrive(slot);
      sendJson(res, 200, { ok: true, path: mountPath, mode: 'webdav' });
      return true;
    }
    const mountPath = vdfsManager.openMountFolder(slot);
    sendJson(res, 200, { ok: true, path: mountPath, mode: 'vdfs' });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/vdfs/open-file') {
    const body = await readJsonBody(req);
    const slot = String((body && body.slot) || ctx.activeSlot || 'phone').trim();
    const filePath = String((body && body.path) || '').trim();
    const cloudDeviceId = String((body && body.cloudDeviceId) || '').trim();
    if (!filePath) {
      sendJson(res, 400, { ok: false, error: '缺少 path 参数' });
      return true;
    }
    if (DANGEROUS_OPEN_EXT_RE.test(path.basename(filePath))) {
      sendJson(res, 400, { ok: false, error: '出于安全原因，禁止直接打开可执行文件或脚本，请先下载到电脑' });
      return true;
    }
    const targetConn = cloudDeviceId ? null : getTargetConnector(slot);
    const opened = await vdfsManager.openFile(slot, targetConn, filePath, { cloudDeviceId });
    sendJson(res, 200, opened);
    return true;
  }

  // ===== 可浏览虚拟盘 (WebDAV) =====
  if (req.method === 'GET' && pathname === '/api/drive/status') {
    sendJson(res, 200, { ok: true, drive: webdavDrive.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/drive/mount') {
    const body = await readJsonBody(req);
    const slot = String((body && body.slot) || ctx.activeSlot || 'phone').trim();
    const driveLetter = String((body && body.driveLetter) || '').trim();
    const cloudDeviceId = String((body && body.cloudDeviceId) || '').trim();
    const allowElevation = Boolean(body && body.allowElevation);
    const drive = await webdavDrive.mount(slot, { driveLetter, allowElevation, cloudDeviceId });
    broadcastSse('drive-status', drive);
    broadcastFeatures();
    sendJson(res, 200, { ok: true, drive });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/drive/unmount') {
    const body = await readJsonBody(req);
    const slot = body && body.all ? 'all' : String((body && body.slot) || 'all').trim();
    const drive = await webdavDrive.unmount(slot);
    broadcastSse('drive-status', drive);
    broadcastFeatures();
    sendJson(res, 200, { ok: true, drive });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/drive/open') {
    const body = await readJsonBody(req).catch(() => ({}));
    const slot = String((body && body.slot) || ctx.activeSlot || 'phone').trim();
    const mountPath = webdavDrive.openDrive(slot);
    sendJson(res, 200, { ok: true, path: mountPath });
    return true;
  }

  // ===== 云端跨网远程互联 (x-trans) =====
  if (req.method === 'GET' && pathname === '/api/cloud/status') {
    sendJson(res, 200, { ok: true, cloud: cloudManager.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/cloud/connect-ws') {
    const cloud = await cloudManager.connectWs();
    broadcastSse('cloud-status', cloud);
    broadcastFeatures();
    sendJson(res, 200, { ok: true, cloud });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/cloud/disconnect-ws') {
    const cloud = cloudManager.disconnectWs();
    broadcastSse('cloud-status', cloud);
    broadcastFeatures();
    sendJson(res, 200, { ok: true, cloud });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/cloud/connect-device') {
    const body = await readJsonBody(req);
    const cloudDeviceId = String((body && body.cloudDeviceId) || '').trim();
    const peer = await cloudManager.connectDevice(cloudDeviceId, {
      deviceName: String((body && body.deviceName) || '').trim(),
      deviceType: String((body && body.deviceType) || 'phone').trim(),
      timeout: Number((body && body.timeout) || 15),
      skipHandshake: Boolean(body && body.skipHandshake),
    });
    const baseType = String((peer && peer.deviceType) || 'phone').toLowerCase() === 'pad' ? 'pad' : 'phone';
    const primaryConn = registry.has(baseType) ? getTargetConnector(baseType) : null;
    const primaryDeviceId = String(
      (primaryConn && primaryConn.deviceInfo && (primaryConn.deviceInfo.mobileDeviceId || primaryConn.deviceInfo.deviceId)) || ''
    ).trim();
    const peerDeviceId = String((peer && (peer.mobileDeviceId || peer.cloudDeviceId)) || cloudDeviceId).trim();
    if (
      primaryConn &&
      primaryConn.status === 'connected' &&
      (!primaryDeviceId || !peerDeviceId || primaryDeviceId !== peerDeviceId)
    ) {
      if (typeof registry.allocateSlot === 'function') {
        registry.allocateSlot({
          deviceType: baseType,
          deviceId: peerDeviceId,
        });
      }
    }
    const cloud = cloudManager.getStatus();
    broadcastSse('cloud-status', cloud);
    if (typeof broadcastConnections === 'function') broadcastConnections();
    broadcastFeatures();
    sendJson(res, 200, {
      ok: true,
      peer,
      cloud,
      ...(typeof getConnectionsPayload === 'function' ? { connections: getConnectionsPayload() } : {}),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/cloud/disconnect-device') {
    const body = await readJsonBody(req);
    const cloudDeviceId = String((body && body.cloudDeviceId) || '').trim();
    const cloud = await cloudManager.disconnectDevice(cloudDeviceId);
    broadcastSse('cloud-status', cloud);
    broadcastFeatures();
    sendJson(res, 200, { ok: true, cloud });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/cloud/traffic') {
    const mod = urlObj.searchParams.get('module') || 'vdfs';
    const traffic = await cloudManager.queryTraffic(mod);
    sendJson(res, 200, { ok: true, traffic, cloud: cloudManager.getStatus() });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/cloud/devices') {
    const remoteDeviceIds = cloudManager.wsConnected
      ? await cloudManager.queryConnectedDevices()
      : cloudManager.remoteDeviceIds;
    const cloud = cloudManager.getStatus();
    sendJson(res, 200, {
      ok: true,
      remoteDeviceIds,
      knownDevices: cloud.knownDevices,
      peers: cloud.peers,
      cloud,
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/cloud/probe') {
    const body = await readJsonBody(req);
    const cloudDeviceId = String((body && body.cloudDeviceId) || '').trim();
    const router = String((body && body.router) || '/baseinfo').trim();
    const params = (body && body.params) || {};
    const result = await cloudManager.request(cloudDeviceId, router, params);
    sendJson(res, 200, { ok: true, result });
    return true;
  }

  // ===== 反向音频流（电脑系统声音 -> 手机/平板网页播放） =====
  if (req.method === 'GET' && pathname === '/api/reverse-audio/status') {
    sendJson(res, 200, {
      ok: true,
      status: reverseAudio ? reverseAudio.getStatus() : { running: false },
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/reverse-audio/sessions') {
    const data = reverseAudio
      ? await reverseAudio.listAudioSessions()
      : { ok: false, processLoopbackSupported: false, sessions: [] };
    sendJson(res, 200, data);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/reverse-audio/start') {
    const body = await readJsonBody(req);
    const addr = server && typeof server.address === 'function' ? server.address() : null;
    const mainPort = addr && typeof addr === 'object' ? Number(addr.port) || 0 : 0;
    const byKey = new Map();
    const seenSerials = new Set();
    const addOnline = (d) => {
      if (!d || d.state !== 'device' || !d.serial) return;
      const ser = String(d.serial).trim();
      if (!ser || seenSerials.has(ser)) return;
      const isWireless = d.transport === 'wireless' || ser.includes(':');
      const key = d.hardwareId ? `hw:${d.hardwareId}` : `ser:${ser}`;
      const prev = byKey.get(key);
      if (prev) {
        if (prev.isWireless && !isWireless) {
          seenSerials.add(ser);
          byKey.set(key, { serial: ser, isWireless: false });
        }
        return;
      }
      seenSerials.add(ser);
      byKey.set(key, { serial: ser, isWireless });
    };
    if (Array.isArray(ctx.lastUsbDevices)) {
      for (const d of ctx.lastUsbDevices) addOnline(d);
    }
    const adbSerials = Array.from(byKey.values()).map((x) => x.serial);
    const status = await reverseAudio.start({
      mainPort,
      localIps: typeof getLocalIpv4s === 'function' ? getLocalIpv4s() : [],
      adbManager,
      adbSerials,
      sampleRate: body && body.sampleRate !== undefined ? Number(body.sampleRate) : 48000,
      channels: body && body.channels !== undefined ? Number(body.channels) : 2,
      bufferMs: body && body.bufferMs !== undefined ? Number(body.bufferMs) : 80,
      volume: body && body.volume !== undefined ? Number(body.volume) : undefined,
      muted: body && body.muted !== undefined ? Boolean(body.muted) : undefined,
      source: body && body.source ? String(body.source) : 'wasapi-system',
      targetPid: body && body.targetPid !== undefined ? Number(body.targetPid) : 0,
      targetProcessName: body && body.targetProcessName ? String(body.targetProcessName) : '',
      enableLan: body && body.enableLan !== undefined ? Boolean(body.enableLan) : true,
    });
    sendJson(res, 200, { ok: true, status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/reverse-audio/config') {
    const body = await readJsonBody(req);
    const status = reverseAudio.updateConfig({
      bufferMs: body && body.bufferMs !== undefined ? Number(body.bufferMs) : undefined,
      volume: body && body.volume !== undefined ? Number(body.volume) : undefined,
      muted: body && body.muted !== undefined ? Boolean(body.muted) : undefined,
    });
    sendJson(res, 200, { ok: true, status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/reverse-audio/stop') {
    const status = await reverseAudio.stop();
    sendJson(res, 200, { ok: true, status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/reverse-audio/open-device') {
    const body = await readJsonBody(req);
    let serial = String((body && body.serial) || '').trim();
    if (!serial && body && body.slot) {
      const slot = String(body.slot);
      const binding = adbBindings && typeof adbBindings.get === 'function' ? adbBindings.get(slot) : null;
      const conn = getTargetConnector(slot);
      serial = String(
        (binding && (binding.serial || binding.usbSerial || binding.wirelessSerial))
        || (conn && (conn.serial || conn.adbSerial || (conn.deviceInfo && conn.deviceInfo.adbSerial)))
        || ''
      ).trim();
    }
    if (!serial) {
      sendJson(res, 400, { ok: false, error: '未找到可用的 ADB 设备序列号' });
      return true;
    }
    const result = await reverseAudio.openOnDevice(serial, { adbManager });
    sendJson(res, 200, result);
    return true;
  }

  return false;
}

module.exports = { handleMediaAndMirrorRoutes };
