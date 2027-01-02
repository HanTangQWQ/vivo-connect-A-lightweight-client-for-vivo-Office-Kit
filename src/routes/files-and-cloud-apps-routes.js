'use strict';

async function handleFilesAndCloudAppsRoutes(req, res, urlObj, pathname, ctx) {
  const {
    CLOUD_MODULES,
    DANGEROUS_OPEN_EXT_RE,
    THUMB_CACHE_MAX,
    activeAccountMgr,
    adbBindings,
    adbManager,
    albumManager,
    appPrefs,
    broadcastFmChanged,
    broadcastSse,
    buildContentDisposition,
    buildNoteDocxBuffer,
    buildNoteMarkdownZipBuffer,
    calendarManager,
    cloudManager,
    collectNoteExportAssets,
    createThumbnailBuffer,
    crypto,
    dragOutRoot,
    dragPrepareInFlight,
    evaluateCalendarReminders,
    fileManager,
    formatTimeInTimeZone,
    fs,
    getTargetConnector,
    guessInlineMimeType,
    markdownToVnoteHtml,
    normalizeFileItems,
    normalizeListPath,
    notesManager,
    onAppPrefsChanged,
    onDesktopNotify,
    onOpenNoteWindow,
    openCacheDir,
    path,
    pendingIncomingTransfers,
    performGlobalSearch,
    pruneOldDragStaging,
    pushLog,
    readBinaryBody,
    readJsonBody,
    recorderManager,
    refreshAdbDevices,
    registry,
    resolveEffectiveTimeZone,
    resolvePcReceiveDir,
    resolveSlotAdbSerial,
    runWithThumbSlot,
    sanitizeExportFileName,
    sendJson,
    spawn,
    streamReqToTempFile,
    thumbCache,
    thumbInFlight,
    upsertTransferProgress,
    vdfsManager,
    vnoteHtmlToMarkdown,
    vnoteHtmlToPlainText,
    webdavDrive,
  } = ctx;

  const isDemoConnector = (conn) => Boolean(conn && (conn.mode === 'demo' || (conn.deviceInfo && conn.deviceInfo.isDemoDevice)));

  if (req.method === 'POST' && pathname === '/api/fm/auth') {
    const body = await readJsonBody(req);
    const targetConn = getTargetConnector(body.slot);
    if (isDemoConnector(targetConn)) {
      sendJson(res, 200, { ok: true, granted: true, demo: true });
      return true;
    }
    const authRes = await fileManager.requestPermission(targetConn);
    sendJson(res, 200, { ok: true, ...authRes });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fm/list') {
    const body = await readJsonBody(req);
    const targetConn = getTargetConnector(body.slot);
    if (isDemoConnector(targetConn)) {
      sendJson(res, 200, {
        ok: true,
        items: [],
        raw: null,
        listSource: 'demo',
        resolvedPath: String(body.path || body.data || '/'),
        innerRoot: '/storage/emulated/0',
        adbBound: false,
        demo: true,
      });
      return true;
    }
    const targetSlot =
      String(body.slot || '').trim() ||
      (registry.entries().find(([, c]) => c === targetConn) || [])[0] ||
      ctx.activeSlot ||
      'phone';
    if (!targetConn || targetConn.status !== 'connected') {
      const peers = Array.from((cloudManager && cloudManager.peers ? cloudManager.peers.values() : [])).filter(
        (p) => p && p.status === 'connected'
      );
      let cPeer = null;
      if (peers.length > 0) {
        const regEntries = typeof registry.entries === 'function' ? registry.entries() : [];
        const nearAliveIds = new Set();
        const nearAliveBySlot = new Set();
        for (const [s, c] of regEntries) {
          if (!c || (c.status !== 'connected' && c.status !== 'connecting')) continue;
          nearAliveBySlot.add(s);
          const id = String((c.deviceInfo && (c.deviceInfo.mobileDeviceId || c.deviceInfo.deviceId)) || '').trim();
          if (id) nearAliveIds.add(id);
        }
        const unmapped = peers.filter((p) => {
          const pid = String(p.mobileDeviceId || '').trim();
          return !pid || !nearAliveIds.has(pid);
        });
        const candidateSlots = ['phone', 'pad'];
        for (const [s] of regEntries) {
          if (s && !candidateSlots.includes(s)) candidateSlots.push(s);
        }
        if (targetSlot && !candidateSlots.includes(targetSlot)) candidateSlots.push(targetSlot);
        const usedSlots = new Set(nearAliveBySlot);
        for (const p of unmapped) {
          const dt = String(p.deviceType || '').trim().toLowerCase();
          const wantPad = dt === 'pad' || dt === '2';
          const freeSlot = candidateSlots.find(
            (s) => !usedSlots.has(s) && String(s).toLowerCase().startsWith('pad') === wantPad
          );
          if (freeSlot) {
            if (freeSlot === targetSlot) {
              cPeer = p;
              break;
            }
            usedSlots.add(freeSlot);
          }
        }
      }
      if (cPeer) {
        const reqType = body.type || 'REQUEST_POSTS_FILELIST';
        const reqData =
          reqType === 'REQUEST_POSTS_FILELIST'
            ? normalizeListPath(body.path || body.data || '/', '/storage/emulated/0')
            : (body.path || body.data || '');
        const resp = await cloudManager.request(
          cPeer.cloudDeviceId,
          '/pc_file_manager/channel',
          {
            category: body.category || '',
            type: reqType,
            data: reqData,
            fileCount: Number(body.fileCount) || 0,
            pageIndex: Number(body.pageIndex) || 0,
            pageNumber: Number(body.pageNumber) || 100,
            sortCondition: body.sortCondition !== undefined ? Number(body.sortCondition) : 0,
            groupBy: body.groupBy !== undefined ? Number(body.groupBy) : 0,
            firstFlag: Boolean(body.firstFlag),
          },
          {
            sourceModule: CLOUD_MODULES.FM_PC,
            targetModule: CLOUD_MODULES.CONNECT_MOBILE,
            timeoutMs: 12000,
          }
        );
        sendJson(res, 200, {
          ok: true,
          raw: resp && resp.data,
          items: normalizeFileItems(resp && resp.data),
          listSource: 'cloud',
          innerRoot: '/storage/emulated/0',
          adbBound: false,
        });
        return true;
      }
    }
    let binding = adbBindings.get(targetSlot);
    if ((!binding || !binding.serial) && body.forceRefresh && body.type === 'REQUEST_POSTS_FILELIST') {
      await refreshAdbDevices({ quick: true }).catch(() => {});
      binding = adbBindings.get(targetSlot);
    }
    const adbSerial = (binding && binding.serial) || '';
    const listRes = await fileManager.listFiles(targetConn, {
      ...body,
      adbManager,
      adbSerial,
      triggerMediaScan: Boolean(body.forceRefresh),
    });
    if (listRes.adbFallbackError) {
      pushLog({
        time: new Date().toISOString(),
        level: 'warn',
        tag: 'FM',
        message: `ADB 实时目录读取回退至 10380 媒体库: ${listRes.adbFallbackError}`,
      });
    }
    sendJson(res, 200, { ok: true, ...listRes, adbBound: Boolean(adbSerial) });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/fm/search') {
    const key = urlObj.searchParams.get('key') || '';
    const slot = urlObj.searchParams.get('slot') || ctx.activeSlot || 'phone';
    const targetConn = getTargetConnector(slot);
    if (isDemoConnector(targetConn)) {
      sendJson(res, 200, { ok: true, items: [], raw: null, demo: true });
      return true;
    }
    const searchRes = await fileManager.searchFiles(targetConn, key, 100, {
      adbManager,
      adbSerial: resolveSlotAdbSerial(slot, targetConn),
    });
    sendJson(res, 200, { ok: true, ...searchRes });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/search/global') {
    const q = urlObj.searchParams.get('q') || '';
    const rawLimit = Number(urlObj.searchParams.get('limit'));
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.round(rawLimit)) : 12;
    const includeDevices = urlObj.searchParams.get('includeDevices') !== '0';
    const searchRes = await performGlobalSearch({
      query: q,
      limit,
      includeDevices,
      notesManager,
      calendarManager,
      recorderManager,
      registry,
      fileManager,
      adbManager,
      resolveSlotAdbSerial,
    });
    sendJson(res, 200, searchRes);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fm/mkdir') {
    const body = await readJsonBody(req);
    const targetSlot = body.slot || ctx.activeSlot;
    const targetConn = getTargetConnector(targetSlot);
    const data = await fileManager.createDirectory(targetConn, body.path || '', {
      adbManager,
      adbSerial: resolveSlotAdbSerial(targetSlot, targetConn),
    });
    broadcastFmChanged(targetSlot, 'mkdir', { targetDir: body.path || '' });
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fm/rename') {
    const body = await readJsonBody(req);
    const targetSlot = body.slot || ctx.activeSlot;
    const targetConn = getTargetConnector(targetSlot);
    const data = await fileManager.renameFile(targetConn, body.oldPath || '', body.newName || '', {
      adbManager,
      adbSerial: resolveSlotAdbSerial(targetSlot, targetConn),
    });
    broadcastFmChanged(targetSlot, 'rename', { oldPath: body.oldPath || '', newName: body.newName || '' });
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fm/delete') {
    const body = await readJsonBody(req);
    const targetSlot = body.slot || ctx.activeSlot;
    const targetConn = getTargetConnector(targetSlot);
    const delPaths = Array.isArray(body.paths) ? body.paths : [];
    const data = await fileManager.deleteFiles(targetConn, delPaths, {
      adbManager,
      adbSerial: resolveSlotAdbSerial(targetSlot, targetConn),
    });
    broadcastFmChanged(targetSlot, 'delete', { paths: delPaths });
    sendJson(res, 200, { ok: true, data });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fm/open-native') {
    const body = await readJsonBody(req);
    const slot = String((body && body.slot) || ctx.activeSlot || 'phone').trim();
    const filePath = String((body && body.path) || '').trim();
    if (!filePath) {
      sendJson(res, 400, { ok: false, error: '缺少 path 参数' });
      return true;
    }
    if (DANGEROUS_OPEN_EXT_RE.test(path.basename(filePath))) {
      sendJson(res, 400, { ok: false, error: '出于安全原因，禁止直接打开可执行文件或脚本，请先下载到电脑' });
      return true;
    }
    const targetConn = getTargetConnector(slot);
    if (!targetConn || targetConn.status !== 'connected') {
      sendJson(res, 400, { ok: false, error: '设备未连接' });
      return true;
    }
    const isAdb = String(targetConn.mode || '').toLowerCase() === 'adb';
    const vdfsSt = vdfsManager.getStatus();
    const vdfsSlotActive = Boolean(vdfsSt.slots && vdfsSt.slots[slot] && vdfsSt.slots[slot].active);
    const vdfsDriverReady = Boolean(vdfsSt.driver && vdfsSt.driver.running);

    // Tier 1: Official VDFS direct-open (vivo Near + vdfs.exe + Dokan2)
    if (!isAdb && vdfsSt.available && (vdfsSlotActive || vdfsDriverReady)) {
      try {
        const vdfsRes = await vdfsManager.openFile(slot, targetConn, filePath, { autoStart: true });
        sendJson(res, 200, vdfsRes);
        return true;
      } catch (err) {
        pushLog({
          time: new Date().toISOString(),
          level: 'warn',
          tag: 'VDFS',
          message: `VDFS 直开失败，自动降级: ${err.message}`,
        });
      }
    }

    // Tier 2: Mounted WebDAV virtual drive (all Near devices, supports save-back)
    const drivePath = webdavDrive.mapRemotePathToDrivePath(slot, filePath);
    if (drivePath) {
      const dSt = webdavDrive.getStatus();
      const dSlot = (dSt.slots && dSt.slots[slot]) || {};
      webdavDrive.openFile(drivePath);
      sendJson(res, 200, {
        ok: true,
        mode: 'webdav',
        path: drivePath,
        driveLetter: dSlot.driveLetter || '',
        saveBackSupported: true,
      });
      return true;
    }

    // Tier 3: Temporary local cache download & open with default app
    const cacheDir = openCacheDir;
    fs.mkdirSync(cacheDir, { recursive: true });
    const safeBase = path.basename(filePath).replace(/[<>:"/\\|?*\x00-\x1f&^%;!]/g, '_') || 'file.bin';
    const hashPrefix = crypto.createHash('md5').update(`${slot}:${filePath}`).digest('hex').slice(0, 8);
    const tempDest = path.join(cacheDir, `${hashPrefix}_${safeBase}`);
    await fileManager.streamDownloadToFile(targetConn, filePath, tempDest, {
      adbManager,
      adbSerial: resolveSlotAdbSerial(slot, targetConn),
    });
    webdavDrive.openFile(tempDest);
    sendJson(res, 200, {
      ok: true,
      mode: 'temp',
      path: tempDest,
      saveBackSupported: false,
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/fm/download') {
    const filePath = urlObj.searchParams.get('path') || '';
    const slot = urlObj.searchParams.get('slot') || ctx.activeSlot || 'phone';
    const inline = urlObj.searchParams.get('inline') === '1';
    if (!filePath) {
      sendJson(res, 400, { ok: false, error: '缺少 path 参数' });
      return true;
    }
    if (DANGEROUS_OPEN_EXT_RE.test(path.basename(filePath))) {
      sendJson(res, 400, { ok: false, error: '出于安全原因，禁止直接打开可执行文件或脚本，请先下载到电脑' });
      return true;
    }
    const targetConn = getTargetConnector(slot);
    if (!targetConn || targetConn.status !== 'connected') {
      const isPad = String(slot).toLowerCase().startsWith('pad');
      const cPeers = Array.from((cloudManager && cloudManager.peers ? cloudManager.peers.values() : [])).filter(
        (p) => p && p.status === 'connected'
      );
      const cPeer = cPeers.find((p) => (String(p.deviceType || '').toLowerCase() === 'pad') === isPad);
      if (cPeer) {
        await cloudManager.streamForwardFile(cPeer.cloudDeviceId, filePath, res, {
          inline,
          rangeHeader: req.headers.range || '',
        });
        return true;
      }
    }
    await fileManager.streamDownload(targetConn, filePath, res, {
      inline,
      rangeHeader: req.headers.range || '',
      adbManager,
      adbSerial: resolveSlotAdbSerial(slot, targetConn),
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/fm/thumb') {
    const filePath = urlObj.searchParams.get('path') || '';
    const slot = urlObj.searchParams.get('slot') || ctx.activeSlot || 'phone';
    const rawW = Number(urlObj.searchParams.get('w')) || 320;
    const maxW = Math.max(80, Math.min(640, Math.round(rawW)));
    if (!filePath) {
      sendJson(res, 400, { ok: false, error: '缺少 path 参数' });
      return true;
    }
    if (DANGEROUS_OPEN_EXT_RE.test(path.basename(filePath))) {
      sendJson(res, 400, { ok: false, error: '出于安全原因，禁止直接打开可执行文件或脚本，请先下载到电脑' });
      return true;
    }
    if (/\.(mp4|mkv|mov|avi|webm|3gp|flv|m4v)$/i.test(filePath)) {
      res.writeHead(204, { 'Cache-Control': 'private, max-age=600' });
      res.end();
      return true;
    }
    const cacheKey = `${slot}|${maxW}|${filePath}`;
    if (thumbCache.has(cacheKey)) {
      const hit = thumbCache.get(cacheKey);
      thumbCache.delete(cacheKey);
      thumbCache.set(cacheKey, hit);
      res.writeHead(200, {
        'Content-Type': hit.contentType,
        'Content-Length': hit.buf.length,
        'Cache-Control': 'private, max-age=600',
      });
      res.end(hit.buf);
      return true;
    }
    let pending = thumbInFlight.get(cacheKey);
    if (!pending) {
      const targetConn = getTargetConnector(slot);
      const adbSerial = resolveSlotAdbSerial(slot, targetConn);
      pending = runWithThumbSlot(async () => {
        const rawBuf = await fileManager.fetchImageBuffer(targetConn, filePath, { adbManager, adbSerial });
        let outBuf = rawBuf;
        let contentType = guessInlineMimeType(filePath);
        if (typeof createThumbnailBuffer === 'function') {
          try {
            const resized = createThumbnailBuffer(rawBuf, { maxSize: maxW, quality: 72 });
            if (Buffer.isBuffer(resized) && resized.length > 0) {
              outBuf = resized;
              contentType = 'image/jpeg';
            }
          } catch (_) {}
        }
        const entry = { buf: outBuf, contentType };
        thumbCache.set(cacheKey, entry);
        while (thumbCache.size > THUMB_CACHE_MAX) {
          const oldestKey = thumbCache.keys().next().value;
          thumbCache.delete(oldestKey);
        }
        return entry;
      }).finally(() => {
        thumbInFlight.delete(cacheKey);
      });
      thumbInFlight.set(cacheKey, pending);
    }
    try {
      const entry = await pending;
      res.writeHead(200, {
        'Content-Type': entry.contentType,
        'Content-Length': entry.buf.length,
        'Cache-Control': 'private, max-age=600',
      });
      res.end(entry.buf);
    } catch (err) {
      sendJson(res, 404, { ok: false, error: err && err.message ? err.message : '生成缩略图失败' });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fm/prepare-drag') {
    const body = await readJsonBody(req);
    const slot = String((body && body.slot) || ctx.activeSlot || 'phone');
    const rawItems = Array.isArray(body && body.items) ? body.items : [];
    if (!rawItems.length) {
      sendJson(res, 400, { ok: false, error: '缺少要拖出的文件列表' });
      return true;
    }
    if (rawItems.length > 30) {
      sendJson(res, 400, { ok: false, error: '单次最多同时拖出 30 项' });
      return true;
    }
    const targetConn = getTargetConnector(slot);
    const adbSerial = resolveSlotAdbSerial(slot, targetConn);
    pruneOldDragStaging();
    fs.mkdirSync(dragOutRoot, { recursive: true });
    const stagedFiles = [];
    let allCached = true;
    for (const raw of rawItems) {
      const itemPath = String((raw && (raw.path || raw.savePath)) || '').trim();
      if (!itemPath) continue;
      const isDir = Boolean(raw && raw.isDirectory);
      const rawName = String((raw && raw.name) || path.posix.basename(itemPath) || 'file.bin');
      const safeName = rawName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').trim() || 'file.bin';
      const size = Number(raw && raw.size) || 0;
      const mtime = Number(raw && raw.mtime) || 0;
      const hashKey = crypto.createHash('sha1').update(`${slot}|${itemPath}|${size}|${mtime}`).digest('hex').slice(0, 16);
      const subDir = path.join(dragOutRoot, hashKey);
      const targetName = isDir && targetConn.mode !== 'adb' && !safeName.toLowerCase().endsWith('.zip') ? `${safeName}.zip` : safeName;
      const destPath = path.join(subDir, targetName);
      if (fs.existsSync(destPath)) {
        try {
          const st = fs.statSync(destPath);
          if (st.isDirectory() || st.size > 0) {
            stagedFiles.push(destPath);
            continue;
          }
        } catch (_) {}
      }
      allCached = false;
      let inflight = dragPrepareInFlight.get(destPath);
      if (!inflight) {
        inflight = (async () => {
          fs.mkdirSync(subDir, { recursive: true });
          if (isDir && targetConn.mode !== 'adb') {
            const zipBuf = await fileManager.downloadBatchAsZip(targetConn, [itemPath], { adbManager, adbSerial });
            fs.writeFileSync(destPath, zipBuf);
          } else {
            await fileManager.streamDownloadToFile(targetConn, itemPath, destPath, {
              adbManager,
              adbSerial,
              maxBytes: 0,
              timeoutMs: 0,
            });
          }
          return destPath;
        })().finally(() => {
          dragPrepareInFlight.delete(destPath);
        });
        dragPrepareInFlight.set(destPath, inflight);
      }
      stagedFiles.push(await inflight);
    }
    sendJson(res, 200, { ok: true, files: stagedFiles, cached: allCached });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fm/download-batch') {
    const body = await readJsonBody(req);
    const slot = String((body && body.slot) || ctx.activeSlot || 'phone');
    const pathsList = Array.isArray(body && body.paths) ? body.paths.map(String).filter(Boolean) : [];
    const targetConn = getTargetConnector(slot);
    const zipBuf = await fileManager.downloadBatchAsZip(targetConn, pathsList, {
      adbManager,
      adbSerial: resolveSlotAdbSerial(slot, targetConn),
    });
    const rawZipName = String((body && body.zipName) || `vivo-files-${Date.now()}.zip`).replace(/[<>:"/\\|?*\r\n]/g, '_');
    const zipName = rawZipName.toLowerCase().endsWith('.zip') ? rawZipName : `${rawZipName}.zip`;
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`,
      'Content-Length': zipBuf.length,
      'Cache-Control': 'no-store',
    });
    res.end(zipBuf);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fm/save-to-pc') {
    const body = await readJsonBody(req);
    const slot = String((body && body.slot) || ctx.activeSlot || 'phone');
    const pathsList = Array.isArray(body && body.paths) ? body.paths.map(String).filter(Boolean) : [];
    if (!pathsList.length) {
      sendJson(res, 400, { ok: false, error: '请选择要保存到电脑的文件或文件夹' });
      return true;
    }
    const targetConn = getTargetConnector(slot);
    const serial = resolveSlotAdbSerial(slot, targetConn);
    const { saveDir } = resolvePcReceiveDir(ctx.customReceiveDir);
    fs.mkdirSync(saveDir, { recursive: true });
    const savedPaths = [];
    for (const p of pathsList) {
      const baseName = path.posix.basename(String(p));
      const dest = path.join(saveDir, baseName.replace(/[<>:"/\\|?*\r\n]/g, '_') || 'download.bin');
      await fileManager.streamDownloadToFile(targetConn, p, dest, {
        adbManager,
        adbSerial: serial,
        maxBytes: 0,
        timeoutMs: 0,
      });
      savedPaths.push(dest);
    }
    sendJson(res, 200, { ok: true, saveDir, savedPaths });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fm/incoming-decision') {
    const body = await readJsonBody(req);
    const transferId = String((body && body.transferId) || '').trim();
    const accept = Boolean(body && body.accept);
    const disableFutureWarn = Boolean(body && body.disableFutureWarn);
    const entry = transferId ? pendingIncomingTransfers.get(transferId) : null;
    if (!entry) {
      sendJson(res, 404, { ok: false, error: '未找到待确认的传输请求或已过期' });
      return true;
    }
    pendingIncomingTransfers.delete(transferId);
    let prefs = null;
    if (disableFutureWarn) {
      prefs = appPrefs.update({ largeFileWarnEnabled: false });
      if (typeof onAppPrefsChanged === 'function') onAppPrefsChanged(prefs);
    }
    if (accept) {
      entry.startIncomingTransfer();
      sendJson(res, 200, { ok: true, accepted: true, ...(prefs ? { prefs } : {}) });
      return true;
    }
    if (entry.conn && typeof entry.conn.sendWsMessage === 'function') {
      try {
        entry.conn.sendWsMessage(`TRANS_FILE_FAIL:${JSON.stringify({ failCount: entry.items.length, successCount: 0, failCode: 0 })}`);
      } catch (_) {}
    }
    sendJson(res, 200, { ok: true, accepted: false, ...(prefs ? { prefs } : {}) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fm/upload') {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (ct.includes('application/json')) {
      const body = await readJsonBody(req);
      const slot = String((body && body.slot) || ctx.activeSlot || 'phone');
      const targetDir = String((body && body.targetDir) || '/');
      const pathsList = Array.isArray(body && body.paths) ? body.paths.map(String).filter(Boolean) : [];
      if (!pathsList.length) {
        sendJson(res, 400, { ok: false, error: '缺少本地文件路径列表' });
        return true;
      }
      const targetConn = getTargetConnector(slot);
      const taskId = crypto.randomUUID().replace(/-/g, '');
      const devName = (targetConn && targetConn.deviceInfo && targetConn.deviceInfo.mobileDeviceName) || slot;
      const filesPayload = pathsList.map((p) => ({ fileName: path.basename(p), filePath: p }));
      const uploadRes = await fileManager.uploadFilesWithProgress(targetConn, {
        files: filesPayload,
        targetDir,
        taskId,
        adbManager,
        adbSerial: resolveSlotAdbSerial(slot, targetConn),
        onProgress: (p) => upsertTransferProgress({ ...p, slot, deviceName: devName }),
      });
      broadcastFmChanged(slot, 'upload', { targetDir: uploadRes.targetDir || targetDir, fileNames: filesPayload.map((f) => f.fileName) });
      sendJson(res, 200, { ok: true, ...uploadRes });
      return true;
    }
    const targetDir = urlObj.searchParams.get('targetDir') || '/';
    const fileName = urlObj.searchParams.get('fileName') || 'upload.bin';
    const slot = urlObj.searchParams.get('slot') || ctx.activeSlot;
    const targetConn = getTargetConnector(slot);
    const staged = await streamReqToTempFile(req, fileName);
    const taskId = crypto.randomUUID().replace(/-/g, '');
    const devName = (targetConn && targetConn.deviceInfo && targetConn.deviceInfo.mobileDeviceName) || slot;
    try {
      const uploadRes = await fileManager.uploadFilesWithProgress(targetConn, {
        files: [{ fileName, filePath: staged.filePath }],
        targetDir,
        taskId,
        adbManager,
        adbSerial: resolveSlotAdbSerial(slot, targetConn),
        onProgress: (p) => upsertTransferProgress({ ...p, slot, deviceName: devName }),
      });
      broadcastFmChanged(slot, 'upload', { targetDir: uploadRes.targetDir || targetDir, fileNames: [fileName] });
      sendJson(res, 200, { ok: true, ...uploadRes });
    } finally {
      try { fs.rmSync(staged.filePath, { force: true }); } catch (_) {}
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fm/drop-send') {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    const taskId = urlObj.searchParams.get('taskId') || crypto.randomUUID().replace(/-/g, '');

    if (ct.includes('application/json')) {
      const body = await readJsonBody(req);
      const slot = String(body.slot || ctx.activeSlot || 'phone');
      const targetConn = getTargetConnector(slot);
      const targetDir = String(body.targetDir || '/Download/vivo办公套件');
      const pathsList = Array.isArray(body.paths) ? body.paths.map(String).filter(Boolean) : [];
      if (!pathsList.length) {
        sendJson(res, 400, { ok: false, error: '缺少本地文件路径列表' });
        return true;
      }
      const devName = (targetConn && targetConn.deviceInfo && targetConn.deviceInfo.mobileDeviceName) || slot;
      const filesPayload = pathsList.map((p) => ({
        fileName: path.basename(p),
        filePath: p,
      }));
      const uploadRes = await fileManager.uploadFilesWithProgress(targetConn, {
        files: filesPayload,
        targetDir,
        taskId,
        adbManager,
        adbSerial: resolveSlotAdbSerial(slot, targetConn),
        onProgress: (p) => upsertTransferProgress({ ...p, slot, deviceName: devName }),
      });
      pushLog({
        time: new Date().toISOString(),
        level: 'info',
        tag: 'DROP-SEND',
        message: `已发送 ${uploadRes.fileCount} 个文件至 ${devName} (${uploadRes.targetDir})`,
      });
      broadcastFmChanged(slot, 'drop-send', {
        targetDir: uploadRes.targetDir || targetDir,
        fileNames: filesPayload.map((f) => f.fileName),
      });
      sendJson(res, 200, { ok: true, taskId, ...uploadRes });
      return true;
    }

    const slot = urlObj.searchParams.get('slot') || ctx.activeSlot || 'phone';
    const targetDir = urlObj.searchParams.get('targetDir') || '/Download/vivo办公套件';
    const fileName = urlObj.searchParams.get('fileName') || 'upload.bin';
    const targetConn = getTargetConnector(slot);
    const devName = (targetConn && targetConn.deviceInfo && targetConn.deviceInfo.mobileDeviceName) || slot;
    const staged = await streamReqToTempFile(req, fileName);
    try {
      const uploadRes = await fileManager.uploadFilesWithProgress(targetConn, {
        files: [{ fileName, filePath: staged.filePath }],
        targetDir,
        taskId,
        adbManager,
        adbSerial: resolveSlotAdbSerial(slot, targetConn),
        onProgress: (p) => upsertTransferProgress({ ...p, slot, deviceName: devName }),
      });
      pushLog({
        time: new Date().toISOString(),
        level: 'info',
        tag: 'DROP-SEND',
        message: `已发送 ${fileName} 至 ${devName} (${uploadRes.targetDir})`,
      });
      broadcastFmChanged(slot, 'drop-send', { targetDir: uploadRes.targetDir || targetDir, fileNames: [fileName] });
      sendJson(res, 200, { ok: true, taskId, ...uploadRes });
    } finally {
      try { fs.rmSync(staged.filePath, { force: true }); } catch (_) {}
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/fm/receive-config') {
    const resolved = resolvePcReceiveDir(ctx.customReceiveDir);
    sendJson(res, 200, { ok: true, customDir: ctx.customReceiveDir, ...resolved });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fm/receive-config') {
    const body = await readJsonBody(req);
    const nextDir = String((body && body.saveDir) || '').trim();
    ctx.customReceiveDir = nextDir;
    const resolved = resolvePcReceiveDir(ctx.customReceiveDir);
    try {
      fs.mkdirSync(resolved.saveDir, { recursive: true });
    } catch (_) {}
    sendJson(res, 200, { ok: true, customDir: ctx.customReceiveDir, ...resolved });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/fm/open-folder') {
    const body = await readJsonBody(req);
    const targetDir = String((body && body.dirPath) || '').trim() || resolvePcReceiveDir(ctx.customReceiveDir).saveDir;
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

  // ===== 原子笔记连续互通 API =====
  if (req.method === 'GET' && pathname === '/api/notes/status') {
    sendJson(res, 200, { ok: true, ...notesManager.getStatus() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/notes/sync') {
    const data = await notesManager.syncNotesAndBooks();
    sendJson(res, 200, { ok: true, ...data });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/notes/detail') {
    const guid = urlObj.searchParams.get('guid') || '';
    const note = await notesManager.getNoteDetail(guid);
    sendJson(res, 200, { ok: true, note });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/notes/notebook/create') {
    const body = await readJsonBody(req);
    const result = await notesManager.createNoteBook(body.name || '');
    broadcastSse('notes-updated', { action: 'notebook-create', guid: '' });
    sendJson(res, 200, { ok: true, result, notebooks: notesManager.notebooks });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/notes/save') {
    const body = await readJsonBody(req);
    const saved = await notesManager.saveNote(body);
    broadcastSse('notes-updated', { action: 'save', guid: saved.guid || '' });
    sendJson(res, 200, { ok: true, ...saved, notes: notesManager.notes });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/notes/delete') {
    const body = await readJsonBody(req);
    const guids = Array.isArray(body.guids) ? body.guids : [];
    const result = await notesManager.deleteNotes(guids);
    broadcastSse('notes-updated', { action: 'delete', guid: String(guids[0] || '') });
    sendJson(res, 200, { ok: true, result, notes: notesManager.notes });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/notes/open-window') {
    const body = await readJsonBody(req);
    const guid = String(body.guid || '');
    const title = String(body.title || '');
    if (typeof onOpenNoteWindow === 'function') {
      onOpenNoteWindow({ guid, title });
      sendJson(res, 200, { ok: true, opened: true, native: true, guid });
      return true;
    }
    const url = `/?mode=note-window&guid=${encodeURIComponent(guid)}`;
    sendJson(res, 200, { ok: true, opened: false, native: false, guid, url });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/notes/take-action') {
    const body = await readJsonBody(req);
    const slot = String(body.slot || ctx.activeSlot || 'phone');
    const targetConn = getTargetConnector(slot);
    const action = String(body.action || 'takePhoto');
    pushLog({
      time: new Date().toISOString(),
      level: 'info',
      tag: 'NOTE-CONT',
      message: `发起笔记连续互通 (${slot}): ${action}，请在手机/平板上完成操作...`,
    });
    const actionRes = await notesManager.triggerDeviceAction(targetConn, slot, {
      action,
      requestCode: body.requestCode !== undefined ? Number(body.requestCode) : undefined,
      isSave: body.isSave !== undefined ? Boolean(body.isSave) : undefined,
      isContinue: body.isContinue !== undefined ? Boolean(body.isContinue) : undefined,
      timeoutMs: Number(body.timeoutMs) || 180000,
    });
    sendJson(res, 200, { ok: true, ...actionRes });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/notes/cancel-action') {
    const body = await readJsonBody(req);
    const slot = String(body.slot || ctx.activeSlot || 'phone');
    const targetConn = getTargetConnector(slot);
    const result = notesManager.cancelDeviceAction(targetConn, slot, String(body.action || ''));
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/notes/graffiti-save') {
    const body = await readJsonBody(req);
    const slot = String(body.slot || ctx.activeSlot || 'phone');
    const targetConn = getTargetConnector(slot);
    const actionRes = await notesManager.finishGraffitiAction(targetConn, slot, {
      isSave: body.isSave !== false,
      timeoutMs: Number(body.timeoutMs) || 15000,
    });
    sendJson(res, 200, { ok: true, ...actionRes });
    return true;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/notes/media/')) {
    const mediaId = pathname.slice('/api/notes/media/'.length);
    const item = notesManager.getCachedMedia(mediaId);
    if (!item) {
      sendJson(res, 404, { ok: false, error: '媒体文件不存在或已过期' });
      return true;
    }
    res.writeHead(200, {
      'Content-Type': item.mimeType || 'application/octet-stream',
      'Content-Length': item.buffer.length,
      'Cache-Control': 'no-store',
    });
    res.end(item.buffer);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/notes/cloud-resource') {
    const noteGuid = urlObj.searchParams.get('noteGuid') || '';
    const resGuid = urlObj.searchParams.get('guid') || urlObj.searchParams.get('resGuid') || '';
    const filename = urlObj.searchParams.get('name') || urlObj.searchParams.get('filename') || '';
    try {
      const item = await notesManager.fetchCloudResource({ noteGuid, resGuid, filename });
      const total = item.buffer.length;
      const mime = item.contentType || 'application/octet-stream';
      const rangeHdr = String(req.headers.range || '').trim();
      if (rangeHdr && rangeHdr.startsWith('bytes=') && total > 0) {
        const spec = rangeHdr.slice(6).split(',')[0].trim();
        const parts = spec.split('-');
        let start = parts[0] === '' ? Math.max(0, total - Number(parts[1] || 0)) : Number(parts[0]);
        let end = parts[1] === '' ? total - 1 : Number(parts[1]);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return true;
        }
        end = Math.min(end, total - 1);
        const slice = item.buffer.subarray(start, end + 1);
        res.writeHead(206, {
          'Content-Type': mime,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Content-Length': slice.length,
          'Cache-Control': 'private, max-age=300',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        });
        res.end(slice);
        return true;
      }
      res.writeHead(200, {
        'Content-Type': mime,
        'Accept-Ranges': 'bytes',
        'Content-Length': total,
        'Cache-Control': 'private, max-age=300',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      });
      res.end(item.buffer);
    } catch (err) {
      sendJson(res, err.statusCode === 404 ? 404 : 500, { ok: false, error: err.message });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/notes/hdw-pages') {
    const guid = urlObj.searchParams.get('guid') || '';
    const hdw = await notesManager.getHandwritingPages(guid);
    sendJson(res, 200, { ok: true, ...hdw });
    return true;
  }

  /* ===== Cloud Documents API (原子笔记云端文档) ===== */
  if (req.method === 'GET' && pathname === '/api/docs/status') {
    sendJson(res, 200, {
      ok: true,
      loggedIn: Boolean(activeAccountMgr.getRawAccount()),
      ...notesManager.getDocumentsState(),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/docs/sync') {
    const data = await notesManager.syncDocuments();
    sendJson(res, 200, { ok: true, ...data });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/docs/download') {
    const guid = urlObj.searchParams.get('guid') || '';
    const disposition = urlObj.searchParams.get('disposition') === 'inline' ? 'inline' : 'attachment';
    try {
      const item = await notesManager.downloadCloudDocument(guid);
      const safeName = sanitizeExportFileName(item.fileName, 'document');
      const docMime = String(item.contentType || 'application/octet-stream');
      const docHeaders = {
        'Content-Type': docMime,
        'Content-Length': item.buffer.length,
        'Content-Disposition': buildContentDisposition(safeName, disposition),
        'Cache-Control': 'private, max-age=120',
        'X-Content-Type-Options': 'nosniff',
      };
      if (/svg|html|xhtml|xml/i.test(docMime)) {
        docHeaders['Content-Security-Policy'] = "default-src 'none'; sandbox";
      }
      res.writeHead(200, docHeaders);
      res.end(item.buffer);
    } catch (err) {
      sendJson(res, err.statusCode === 404 ? 404 : err.statusCode === 400 ? 400 : 500, {
        ok: false,
        error: err.message,
      });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/docs/open-url') {
    const body = await readJsonBody(req);
    const guid = String(body.guid || '').trim();
    if (!guid) {
      sendJson(res, 400, { ok: false, error: '缺少文档 guid' });
      return true;
    }
    let editUrl = '';
    let doc = null;
    let docType = 'other';
    try {
      const resUrl = await notesManager.getDocumentEditUrl(guid);
      editUrl = resUrl.url || '';
      doc = resUrl.doc || null;
      docType = resUrl.docType || 'other';
    } catch (_) {
      doc = await notesManager.getDocumentDetail(guid).catch(() => null);
      docType = (doc && doc.docType) || 'other';
    }
    if (!doc) {
      sendJson(res, 404, { ok: false, error: '未找到对应的云端文档' });
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      editUrl,
      downloadUrl: `/api/docs/download?guid=${encodeURIComponent(guid)}&disposition=inline`,
      docType,
      doc,
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/docs/upload') {
    const rawFileName = req.headers['x-file-name'] || urlObj.searchParams.get('name') || '';
    let fileName = '';
    try {
      fileName = decodeURIComponent(String(rawFileName));
    } catch (_) {
      fileName = String(rawFileName);
    }
    const lastModified = Number(req.headers['x-last-modified']) || Date.now();
    const buffer = await readBinaryBody(req, 100 * 1024 * 1024);
    const result = await notesManager.uploadCloudDocument({ fileName, buffer, lastModified });
    sendJson(res, 200, result);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/docs/rename') {
    const body = await readJsonBody(req);
    const result = await notesManager.renameCloudDocument(body.guid, body.name);
    sendJson(res, 200, result);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/docs/delete') {
    const body = await readJsonBody(req);
    const result = await notesManager.deleteCloudDocument(body.guid);
    sendJson(res, 200, result);
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/notes/markdown/convert') {
    const body = await readJsonBody(req, 10 * 1024 * 1024);
    const direction = String(body.direction || 'md2html').toLowerCase();
    const raw = String(body.content || '');
    if (direction === 'html2md') {
      const converted = vnoteHtmlToMarkdown(raw, {
        title: body.title || '',
        includeTitle: Boolean(body.includeTitle),
      });
      sendJson(res, 200, {
        ok: true,
        markdown: converted.markdown,
        html: raw,
        attachments: converted.attachments,
      });
      return true;
    }
    const html = markdownToVnoteHtml(raw);
    sendJson(res, 200, { ok: true, html, markdown: raw });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/notes/export') {
    const body = await readJsonBody(req, 20 * 1024 * 1024);
    const format = String(body.format || '').toLowerCase();
    const guid = String(body.guid || '');
    const title = String(body.title || '').trim() || '无标题笔记';
    const safeBase = sanitizeExportFileName(title, 'note');
    const isHandwrite = Boolean(body.isHandwrite);
    const updatedAt = body.updatedAt ? String(body.updatedAt) : '';
    let html = String(body.content || '');
    if (isHandwrite && !html.trim() && body.plainText && String(body.plainText).trim() && String(body.plainText).trim() !== '[手写笔记]') {
      html = String(body.plainText)
        .split(/\r?\n/)
        .map((line) => `<p style="text-align:left;"><span style="font-size:16px;">${line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</span></p>`)
        .join('');
    }

    if (format === 'txt') {
      const txt = vnoteHtmlToPlainText(html, { title, includeTitle: true });
      const buf = Buffer.from(txt, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': buildContentDisposition(`${safeBase}.txt`),
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
      });
      res.end(buf);
      return true;
    }

    if (format === 'md') {
      const converted = vnoteHtmlToMarkdown(html, { title, includeTitle: true });
      const buf = Buffer.from(converted.markdown, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': buildContentDisposition(`${safeBase}.md`),
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
      });
      res.end(buf);
      return true;
    }

    if (format === 'md-preview') {
      const converted = vnoteHtmlToMarkdown(html, { title, includeTitle: true });
      const renderedHtml = markdownToVnoteHtml(converted.markdown);
      const attachmentCount = (converted.attachments || []).length + (isHandwrite ? 1 : 0);
      sendJson(res, 200, {
        ok: true,
        title,
        fileName: `${safeBase}.md`,
        zipFileName: `${safeBase}.zip`,
        markdown: converted.markdown,
        renderedHtml,
        attachmentCount,
        hasAttachments: attachmentCount > 0,
      });
      return true;
    }

    if (format === 'md-zip') {
      const assets = await collectNoteExportAssets(notesManager, {
        guid,
        html,
        isHandwrite,
        includeNonImages: true,
      });
      const assetMap = new Map();
      for (const a of assets) assetMap.set(a.key, a);
      const converted = vnoteHtmlToMarkdown(html, {
        title,
        includeTitle: true,
        resolveAttachment(blk) {
          const key = `${blk.guid || ''}|${blk.filename || ''}|${blk.src || ''}`;
          const hit = assetMap.get(key);
          if (hit) return { mdPath: hit.zipPath, alt: hit.alt, name: hit.name };
          return null;
        },
      });
      let mdText = converted.markdown;
      if (isHandwrite) {
        const pageAssets = assets.filter((a) => String(a.key || '').startsWith('hdw-page-'));
        if (pageAssets.length) {
          mdText += '\n' + pageAssets.map((p) => `![${p.alt}](${p.zipPath})`).join('\n\n') + '\n';
        }
      }
      const zipBuf = buildNoteMarkdownZipBuffer({
        title: safeBase,
        markdown: mdText,
        attachments: assets,
      });
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': buildContentDisposition(`${safeBase}.zip`),
        'Content-Length': zipBuf.length,
        'Cache-Control': 'no-store',
      });
      res.end(zipBuf);
      return true;
    }

    if (format === 'docx') {
      const assets = await collectNoteExportAssets(notesManager, {
        guid,
        html,
        isHandwrite,
        includeNonImages: false,
      });
      const docxBuf = buildNoteDocxBuffer({
        title,
        html,
        updatedAt,
        images: assets.filter((a) => a.isImage),
      });
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Disposition': buildContentDisposition(`${safeBase}.docx`),
        'Content-Length': docxBuf.length,
        'Cache-Control': 'no-store',
      });
      res.end(docxBuf);
      return true;
    }

    sendJson(res, 400, { ok: false, error: `不支持的导出格式: ${format}` });
    return true;
  }

  // ===== 日历同步 API =====
  if ((req.method === 'GET' || req.method === 'POST') && pathname === '/api/calendar/sync') {
    const data = await calendarManager.syncAll();
    try { evaluateCalendarReminders(); } catch (_) {}
    sendJson(res, 200, { ok: true, ...data });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/calendar/event/save') {
    const body = await readJsonBody(req);
    const result = await calendarManager.saveEvent(body);
    try { evaluateCalendarReminders(); } catch (_) {}
    broadcastSse('calendar-updated', { action: 'save', guid: String((body && body.guid) || (result && result.guid) || '') });
    sendJson(res, 200, {
      ok: true,
      result,
      calendars: calendarManager.calendars,
      events: calendarManager.events,
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/calendar/reminder/test') {
    const prefs = appPrefs.get();
    const tz = resolveEffectiveTimeZone(prefs.calendarTimezone);
    const nowMs = Date.now();
    const alert = {
      kind: 'calendar-reminder',
      guid: '',
      title: '日程提醒测试 · vivo 轻连',
      body: `当前时间 ${formatTimeInTimeZone(nowMs, tz)}（${tz}）· Windows 日程通知工作正常`,
      startTime: nowMs,
      leadMinutes: 0,
      timezone: tz,
    };
    if (typeof onDesktopNotify === 'function') {
      try { onDesktopNotify(alert); } catch (_) {}
    }
    broadcastSse('calendar-reminder', alert);
    sendJson(res, 200, {
      ok: true,
      alert,
      nativeNotified: typeof onDesktopNotify === 'function',
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/calendar/event/delete') {
    const body = await readJsonBody(req);
    const result = await calendarManager.deleteEvent(body.guid || '');
    broadcastSse('calendar-updated', { action: 'delete', guid: String((body && body.guid) || '') });
    sendJson(res, 200, { ok: true, result, events: calendarManager.events });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/calendar/export.ics') {
    const ics = calendarManager.exportIcs();
    res.writeHead(200, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="vivo-calendar-${Date.now()}.ics"`,
      'Content-Length': Buffer.byteLength(ics, 'utf8'),
    });
    res.end(ics);
    return true;
  }

  // ===== 录音机同步 API =====
  if (req.method === 'POST' && pathname === '/api/recorder/sync') {
    const result = await recorderManager.syncAll({ registry });
    sendJson(res, 200, { ok: true, ...result, items: recorderManager.getList() });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/recorder/list') {
    const category = urlObj.searchParams.get('category') || 'all';
    const source = urlObj.searchParams.get('source') || 'all';
    const slot = urlObj.searchParams.get('slot') || '';
    const items = recorderManager.getList({ category, source, slot });
    sendJson(res, 200, {
      ok: true,
      items,
      cloudCount: recorderManager.cloudRecords.length,
      deviceCount: recorderManager.deviceRecords.length,
      lastSyncAt: recorderManager.lastSyncAt,
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/recorder/cloud-audio') {
    const metaId = String(urlObj.searchParams.get('metaId') || '').trim();
    const name = String(urlObj.searchParams.get('name') || '').trim();
    const domain = String(urlObj.searchParams.get('domain') || '').trim();
    const inline = urlObj.searchParams.get('inline') !== '0';
    if (!metaId) {
      sendJson(res, 400, { ok: false, error: '缺少 metaId 参数' });
      return true;
    }
    try {
      const { upstream, fileName, contentType } = await recorderManager.fetchCloudAudioStream(metaId, {
        domain,
        fileName: name,
        rangeHeader: String(req.headers.range || ''),
        asMedia: true,
      });
      const status = Number(upstream && upstream.statusCode) || 200;
      const upHeaders = (upstream && upstream.headers) || {};
      const safeName = String(fileName || `${metaId}.m4a`).replace(/[<>:"/\\|?*\r\n]/g, '_') || `${metaId}.m4a`;
      const outHeaders = {
        'Content-Type': contentType || guessInlineMimeType(safeName),
        'Accept-Ranges': upHeaders['accept-ranges'] || 'bytes',
      };
      if (upHeaders['content-length']) outHeaders['Content-Length'] = upHeaders['content-length'];
      if (upHeaders['content-range']) outHeaders['Content-Range'] = upHeaders['content-range'];
      if (!inline) {
        outHeaders['Content-Disposition'] = buildContentDisposition(safeName);
      }
      res.writeHead(status, outHeaders);
      if (upstream && typeof upstream.pipe === 'function') {
        upstream.on('error', () => {
          if (!res.writableEnded) res.end();
        });
        res.on('close', () => {
          if (upstream && !upstream.destroyed && typeof upstream.destroy === 'function') {
            upstream.destroy();
          }
        });
        upstream.pipe(res);
      } else {
        res.end();
      }
    } catch (err) {
      const sc = err && err.statusCode ? Number(err.statusCode) : 502;
      sendJson(res, sc, { ok: false, error: err && err.message ? err.message : String(err) });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/recorder/delete') {
    const body = await readJsonBody(req);
    if (body.source === 'cloud') {
      const result = await recorderManager.deleteCloudRecord(body.localId, body.guid);
      sendJson(res, 200, { ok: true, result });
      return true;
    }
    const slot = String(body.slot || ctx.activeSlot || 'phone');
    const targetConn = getTargetConnector(slot);
    const result = await fileManager.deleteFiles(targetConn, [body.filePath]);
    recorderManager.deviceRecords = recorderManager.deviceRecords.filter(
      (r) => !(r.slot === slot && r.filePath === body.filePath)
    );
    sendJson(res, 200, { ok: true, result });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/album/cloud/list') {
    const mediaType = urlObj.searchParams.get('mediaType') || '';
    const rawMaxPages = Number(urlObj.searchParams.get('maxPages'));
    const maxPages = Number.isFinite(rawMaxPages) && rawMaxPages > 0 ? Math.min(60, Math.round(rawMaxPages)) : 30;
    const result = await albumManager.listMedia({ maxPages, pageSize: 200, mediaType });
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  if (req.method === 'GET' && (pathname === '/api/album/cloud/thumb' || pathname === '/api/album/cloud/file')) {
    const isThumb = pathname === '/api/album/cloud/thumb';
    const metaId = String(urlObj.searchParams.get('metaId') || '').trim();
    if (!metaId) {
      sendJson(res, 400, { ok: false, error: '缺少 metaId' });
      return true;
    }
    const rawW = Number(urlObj.searchParams.get('w'));
    const width = Number.isFinite(rawW) && rawW > 0 ? Math.min(1600, Math.round(rawW)) : 360;
    const inline = urlObj.searchParams.get('inline') === '1';
    const rangeHeader = !isThumb ? String(req.headers.range || '') : '';
    try {
      const { upstream, meta } = await albumManager.fetchMediaStream(metaId, { thumb: isThumb, width, rangeHeader });
      const status = Number(upstream && upstream.statusCode) || 200;
      const upHeaders = (upstream && upstream.headers) || {};
      const reqName = String(urlObj.searchParams.get('name') || (meta && meta.fileName) || `${metaId}.bin`).trim();
      const safeName = reqName.replace(/[<>:"/\\|?*\r\n]/g, '_') || `${metaId}.bin`;
      const outHeaders = {
        'Content-Type': upHeaders['content-type'] || guessInlineMimeType(safeName),
      };
      if (upHeaders['content-length']) outHeaders['Content-Length'] = upHeaders['content-length'];
      if (upHeaders['content-range']) outHeaders['Content-Range'] = upHeaders['content-range'];
      if (upHeaders['accept-ranges']) outHeaders['Accept-Ranges'] = upHeaders['accept-ranges'];
      if (isThumb) {
        outHeaders['Cache-Control'] = 'private, max-age=600';
      } else if (!inline) {
        outHeaders['Content-Disposition'] = buildContentDisposition(safeName);
      }
      res.writeHead(status, outHeaders);
      if (upstream && typeof upstream.pipe === 'function') {
        upstream.on('error', () => {
          if (!res.writableEnded) res.end();
        });
        res.on('close', () => {
          if (upstream && !upstream.destroyed && typeof upstream.destroy === 'function') {
            upstream.destroy();
          }
        });
        upstream.pipe(res);
      } else {
        res.end();
      }
    } catch (err) {
      const sc = err && err.statusCode ? Number(err.statusCode) : 502;
      sendJson(res, sc, { ok: false, error: err && err.message ? err.message : String(err) });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/album/cloud/delete') {
    const body = await readJsonBody(req);
    const list = Array.isArray(body && body.items)
      ? body.items
      : (Array.isArray(body && body.metaIds) ? body.metaIds : []);
    const forever = Boolean(body && body.forever);
    const result = await albumManager.removeMetas(list, { forever });
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/album/cloud/save-to-pc') {
    const body = await readJsonBody(req);
    const metaIds = Array.isArray(body && body.metaIds) ? body.metaIds.map(String).filter(Boolean) : [];
    if (!metaIds.length) {
      sendJson(res, 400, { ok: false, error: '请选择要保存到电脑的云相册文件' });
      return true;
    }
    const { saveDir } = resolvePcReceiveDir(ctx.customReceiveDir);
    fs.mkdirSync(saveDir, { recursive: true });
    const savedPaths = [];
    for (const metaId of metaIds) {
      const { upstream, meta } = await albumManager.fetchMediaStream(metaId, { thumb: false });
      const status = Number(upstream && upstream.statusCode) || 200;
      if (status >= 400) {
        if (upstream && typeof upstream.resume === 'function') upstream.resume();
        throw new Error(`下载云相册文件失败 (HTTP ${status})`);
      }
      const rawName = String((meta && meta.fileName) || `${metaId}.bin`);
      const safeBase = rawName.replace(/[<>:"/\\|?*\r\n]/g, '_').replace(/^\.+/, '') || `${metaId}.bin`;
      const ext = path.extname(safeBase);
      const stem = ext ? safeBase.slice(0, -ext.length) : safeBase;
      let dest = path.join(saveDir, safeBase);
      let seq = 1;
      while (fs.existsSync(dest)) {
        dest = path.join(saveDir, `${stem} (${seq})${ext}`);
        seq += 1;
      }
      await new Promise((resolve, reject) => {
        const ws = fs.createWriteStream(dest);
        ws.on('finish', resolve);
        ws.on('error', reject);
        upstream.on('error', reject);
        upstream.pipe(ws);
      });
      savedPaths.push(dest);
    }
    sendJson(res, 200, { ok: true, saveDir, targetDir: saveDir, savedPaths });
    return true;
  }


  return false;
}

module.exports = { handleFilesAndCloudAppsRoutes };
