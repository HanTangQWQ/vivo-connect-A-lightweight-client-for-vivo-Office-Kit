'use strict';

async function handlePeripheralsRoutes(req, res, urlObj, pathname, ctx) {
  const {
    readJsonBody,
    sendJson,
    vivoStylus,
    vivoTws,
  } = ctx;

  // ===== 耳机专区（vivo / iQOO TWS & Headphones GAIA/RFCOMM） =====
  if (req.method === 'GET' && pathname === '/api/tws/status') {
    sendJson(res, 200, { ok: true, tws: vivoTws.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tws/discover') {
    const result = await vivoTws.discoverDevices();
    sendJson(res, 200, { ...result, tws: vivoTws.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tws/connect') {
    const body = await readJsonBody(req);
    const status = await vivoTws.connect({
      mac: (body && body.mac) || '',
      name: (body && body.name) || '',
      brand: (body && body.brand) || '',
      demo: Boolean(body && body.demo),
      enableLocalService: Boolean(body && body.enableLocalService),
    });
    sendJson(res, 200, { ok: true, tws: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tws/disconnect') {
    const status = vivoTws.disconnect();
    sendJson(res, 200, { ok: true, tws: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tws/refresh') {
    const status = vivoTws.refreshState();
    sendJson(res, 200, { ok: true, tws: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tws/noise') {
    const body = await readJsonBody(req);
    let status;
    if (body && body.level !== undefined && body.level !== null && body.mode === undefined) {
      status = vivoTws.setNoiseLevel(Number(body.level));
    } else if (body && body.level !== undefined && body.level !== null && Number(body.mode) === 0) {
      status = vivoTws.setNoiseLevel(Number(body.level));
    } else {
      status = vivoTws.setNoiseMode(Number(body && body.mode));
    }
    sendJson(res, 200, { ok: true, tws: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tws/eq') {
    const body = await readJsonBody(req);
    const status = vivoTws.setEq(Number(body && body.code));
    sendJson(res, 200, { ok: true, tws: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tws/spatial') {
    const body = await readJsonBody(req);
    const status = vivoTws.setSpatial(Boolean(body && body.enabled));
    sendJson(res, 200, { ok: true, tws: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tws/game') {
    const body = await readJsonBody(req);
    const status = vivoTws.setGameMode(Boolean(body && body.enabled));
    sendJson(res, 200, { ok: true, tws: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tws/wear-detection') {
    const body = await readJsonBody(req);
    const status = vivoTws.setWearDetection(Boolean(body && body.enabled));
    sendJson(res, 200, { ok: true, tws: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tws/find') {
    const body = await readJsonBody(req);
    const status = vivoTws.setFindDevice(Boolean(body && body.start));
    sendJson(res, 200, { ok: true, tws: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tws/multipoint') {
    const body = await readJsonBody(req);
    const resMc = await vivoTws.setMultiConnectAction({
      mac: (body && body.mac) || '',
      action: (body && body.action) || 'disconnect',
      isLocal: body && body.isLocal !== undefined ? Boolean(body.isLocal) : undefined,
    });
    sendJson(res, 200, { ok: true, result: resMc, tws: vivoTws.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tws/local-bt') {
    const body = await readJsonBody(req);
    const action = String((body && body.action) || 'connect').toLowerCase();
    const mac = String((body && body.mac) || '');
    const resBt = action === 'disconnect' ? await vivoTws.disconnectLocalBluetooth(mac) : await vivoTws.connectLocalBluetooth(mac);
    sendJson(res, 200, { ok: true, result: resBt, tws: vivoTws.getStatus() });
    return true;
  }

  // ===== 手写笔直连与按键遥控（Windows WinRT BLE GATT + SendInput） =====
  if (req.method === 'GET' && pathname === '/api/stylus/status') {
    sendJson(res, 200, { ok: true, stylus: vivoStylus.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/stylus/scan') {
    const body = await readJsonBody(req);
    const result = await vivoStylus.scan(
      body && body.timeoutMs ? Number(body.timeoutMs) : 5000,
      { includeAll: Boolean(body && body.includeAll) }
    );
    sendJson(res, 200, { ...result, stylus: vivoStylus.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/stylus/connect') {
    const body = await readJsonBody(req);
    const status = await vivoStylus.connect({
      mac: (body && body.mac) || '',
      name: (body && body.name) || '',
      demo: Boolean(body && body.demo),
      demoModel: (body && body.demoModel) ? String(body.demoModel) : '',
    });
    sendJson(res, 200, { ok: true, stylus: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/stylus/demo-simulate') {
    const body = await readJsonBody(req);
    const result = vivoStylus.simulateDemoEvent(body || {});
    sendJson(res, result.ok ? 200 : 400, result.ok ? result : { ...result, stylus: vivoStylus.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/stylus/disconnect') {
    const status = vivoStylus.disconnect();
    sendJson(res, 200, { ok: true, stylus: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/stylus/refresh') {
    const triggered = vivoStylus.refresh();
    sendJson(res, 200, { ok: true, triggered, stylus: vivoStylus.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/stylus/config') {
    const body = await readJsonBody(req);
    const status = vivoStylus.updateConfig(body || {});
    sendJson(res, 200, { ok: true, stylus: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/stylus/test-action') {
    const body = await readJsonBody(req);
    const result = await vivoStylus.testAction(body && body.action ? String(body.action) : '');
    sendJson(res, result.ok ? 200 : 400, { ...result, stylus: vivoStylus.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/stylus/learn') {
    const body = await readJsonBody(req);
    const status = body && body.clear
      ? vivoStylus.clearLearnEvents()
      : vivoStylus.setLearnMode(Boolean(body && body.active));
    sendJson(res, 200, { ok: true, stylus: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/stylus/learn/ignore') {
    const body = await readJsonBody(req);
    const status = vivoStylus.updateLearnIgnores({
      charUuid: body && body.charUuid ? String(body.charUuid) : '',
      hex: body && body.hex ? String(body.hex) : '',
      remove: Boolean(body && body.remove),
      reset: Boolean(body && body.reset),
    });
    sendJson(res, 200, { ok: true, stylus: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/stylus/learned/save') {
    const body = await readJsonBody(req);
    const result = vivoStylus.upsertLearnedGesture(body || {});
    sendJson(res, result.ok ? 200 : 400, result.ok ? result : { ...result, stylus: vivoStylus.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/stylus/learned/delete') {
    const body = await readJsonBody(req);
    const result = vivoStylus.deleteLearnedGesture(body && body.id ? String(body.id) : '');
    sendJson(res, 200, result);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/stylus/profile/export') {
    sendJson(res, 200, { ok: true, profile: vivoStylus.exportProfile() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/stylus/profile/import') {
    const body = await readJsonBody(req);
    const payload = body && body.profile && typeof body.profile === 'object' ? body.profile : body;
    const result = vivoStylus.importProfile(payload);
    sendJson(res, result.ok ? 200 : 400, result.ok ? result : { ...result, stylus: vivoStylus.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/stylus/overlay') {
    const body = await readJsonBody(req);
    const status = vivoStylus.setOverlayState(body || {});
    sendJson(res, 200, { ok: true, stylus: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/stylus/hardware') {
    const body = await readJsonBody(req);
    const status = vivoStylus.setHardwareOptions(body || {});
    sendJson(res, 200, { ok: true, stylus: status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/stylus/app-rules') {
    const body = await readJsonBody(req);
    const status = vivoStylus.updateAppProfileRules(body || {});
    sendJson(res, 200, { ok: true, stylus: status });
    return true;
  }


  return false;
}

module.exports = { handlePeripheralsRoutes };
