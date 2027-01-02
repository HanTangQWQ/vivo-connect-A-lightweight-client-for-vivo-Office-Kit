'use strict';

const {
  ROOT_DIR,
  readFrontendBundle,
  APP_FUNCTION_PKG,
  AdbManager,
  AdbMirrorSession,
  AdbMusicMonitor,
  AdbMusicVisualizer,
  AnnexBStreamSplitter,
  CALL_STATE,
  CameraShareManager,
  ClipboardSyncManager,
  DEVICE_TYPES,
  DIALOG_TYPES,
  DeviceRegistry,
  ES_ERROR_MAP,
  EventEmitter,
  ExtScreenManager,
  FileManagerClient,
  HANDOFF_PC_ACTION,
  MEDIA_CONTROL_PREFIX,
  NOTE_ACTION_CODE,
  NOTE_WS_CODE,
  NoteMaodunCipher,
  PC_MODE_HASH_ID,
  PcModeManager,
  PcsuiteCallbackServer,
  QrConnectManager,
  SavedDevicesStore,
  ScrcpyAudioParser,
  ScrcpyMirrorSession,
  computeEffectiveScrcpyBitRate,
  buildScrcpyHighFpsCodecOptions,
  MAX_WEB10381_MIRROR_FPS,
  ScrcpyVideoParser,
  ScreenMirrorManager,
  SimpleWebSocket,
  TELECOM_EVENT,
  TaskRelayManager,
  VCAM_FRIENDLY_NAME,
  VivoAccountManager,
  VivoCalendarManager,
  VivoConnector,
  VivoEsAuthServer,
  VivoEsBridge,
  VivoEsServiceManager,
  VivoNotesManager,
  VivoRecorderManager,
  WebMirrorManager,
  analyzePcmSpectrum,
  assert,
  buildAvcCodecString,
  buildCalendarContentHash,
  buildEvdevGrabDex,
  buildNoteDocxBuffer,
  buildNoteMarkdownZipBuffer,
  buildPcConfigPayload,
  buildTouchGuardShellScript,
  buildTrackKey,
  buildWsServerFrame,
  classifyRecordCategory,
  classifyScrcpyError,
  compareNotesForDisplay,
  computeAlignedSize,
  createAppServer,
  createSingleFileTar,
  createZipBuffer,
  crypto,
  decodeEsFrame,
  decodeMaskedClientFrame,
  decodeStepTrace,
  encodeEsFrame,
  encodeScrcpyKeycode,
  encodeScrcpyScroll,
  encodeScrcpySetDisplayPower,
  encodeScrcpyStartApp,
  encodeScrcpyText,
  encodeScrcpyTouch,
  extractAdtsPayload,
  extractAnnexBPayload,
  extractMirrorAdtsPayload,
  extractH264Nalus,
  extractNotePlainText,
  extractTarResponseStream,
  formatBrandLabel,
  formatCalendarDisplayName,
  fs,
  generateToken,
  getActiveLanInterfaces,
  hasActiveTaskOnDisplay,
  hasVisibleWindowOnDisplay,
  http,
  inferAdbDeviceType,
  isCloudEventUuid,
  isDisplayPowerOffSupportedOutput,
  isLikelyImageBuffer,
  isPadModelHint,
  isPhysicalPowerKeyDownLine,
  isVivoFamilyBrand,
  listenWithRetry,
  mapPcModeAuthError,
  markdownToVnoteHtml,
  maskHostName,
  mergeLrcWithTranslation,
  net,
  normalizeFileItems,
  normalizeListPath,
  os,
  parseAdbDisplaySize,
  parseAdbForegroundPackage,
  parseAdbMdnsServices,
  parseAppFunctionOutput,
  parseCandidateIps,
  parseDeviceLyricsPayload,
  parseDfStorageOutput,
  parseDumpsysMediaSession,
  parseIncomingClipboardPayload,
  parseLrcLyrics,
  parsePlaybackStateData,
  parseScrcpyAppList,
  parseScrcpyNewDisplayIdFromLog,
  parseScrcpyVirtualDisplayId,
  parseSsdpPacket,
  parseTouchscreenEventPaths,
  parseWlanIpOutput,
  parseWmDensityOutput,
  parseWmSizeOutput,
  parseWsClientFrames,
  parseZipEntries,
  path,
  pickBestApkIconEntry,
  readImageDimensions,
  resolveAppDisplayName,
  resolveCalendarColorHex,
  resolveMarketName,
  resolveNextLoopModeAfterSwitch,
  resolveOfficialPcDeviceId,
  resolvePcReceiveDir,
  resolvePhysicalDir,
  rsaEncryptPid,
  sanitizeExportFileName,
  sendWsTextFrame,
  vnoteHtmlToMarkdown,
  vnoteHtmlToPlainText,
  zlib,
} = require('../helpers/test-utils');

async function testFmTableActionAndCheckboxColumns() {
  const indexHtml = readFrontendBundle();

  assert.ok(
    /\.fm-table td button\s*\{[^}]*white-space:\s*nowrap;[^}]*flex-shrink:\s*0;/.test(indexHtml),
    '.fm-table td button must prevent wrapping and shrinking'
  );
  for (const needle of [
    '.fm-table th.fm-check-col,',
    '.fm-table td.fm-check-col {',
    '.fm-table th.fm-actions-col,',
    '.fm-table td.fm-actions-col {',
    '.fm-table td.fm-actions-col .fm-actions-row {',
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing .fm-table column rule: ${needle}`);
  }

  for (const widthExpr of [
    'clamp(272px, calc(280px * var(--app-font-scale, 1)), 360px)',
    'clamp(238px, calc(246px * var(--app-font-scale, 1)), 316px)',
    'clamp(262px, calc(270px * var(--app-font-scale, 1)), 348px)',
  ]) {
    const matches = indexHtml.split(widthExpr).length - 1;
    assert.strictEqual(matches, 2, `both header and body <colgroup> must use ${widthExpr}`);
  }

  assert.ok(
    indexHtml.includes('<th class="fm-check-col"><input type="checkbox" id="fmSelectAll"') &&
    indexHtml.includes('<td class="fm-check-col"><input type="checkbox" class="fm-row-check"'),
    'File Manager checkbox column must use fm-check-col'
  );
  assert.ok(
    indexHtml.includes('<th class="fm-check-col"></th><th>名称</th><th>相册</th>') &&
    indexHtml.includes('<td class="fm-check-col"><input type="checkbox" ${checked ?'),
    'Album List checkbox column must use fm-check-col'
  );
  assert.strictEqual(
    (indexHtml.match(/<td class="fm-actions-col"><div class="row fm-actions-row">/g) || []).length,
    3,
    'File Manager, Album List, and Recorder row renderers must use fm-actions-col and fm-actions-row'
  );
  assert.strictEqual(
    (indexHtml.match(/<th class="fm-actions-col">操作<\/th>/g) || []).length,
    3,
    'File Manager, Album List, and Recorder headers must use fm-actions-col'
  );
}

async function testRenameModalAndOfficialProtocol() {
  const rootDir = path.join(__dirname, '..', '..');
  const indexHtml = readFrontendBundle();
  assert.ok(!/\bprompt\s*\(/.test(indexHtml), 'index.html must not use Electron-unsupported window.prompt()');
  for (const needle of [
    'id="appInputModal"',
    'id="appInputModalField"',
    'function showInputModal(',
    'function resolveAppInputModal(',
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing reusable input modal hook: ${needle}`);
  }
  for (const fnName of ['fmRenameByIdx', 'fmMkdir', 'renameCloudDoc', 'createNewNoteBook']) {
    const start = indexHtml.indexOf(`async function ${fnName}(`);
    assert.ok(start > 0, `missing ${fnName}`);
    const body = indexHtml.slice(start, start + 900);
    assert.ok(body.includes('await showInputModal('), `${fnName} must use await showInputModal(...)`);
  }

  // Verify FileManagerClient.renameFile sends official { srcPath, newPath, newName }
  const fm = new FileManagerClient();
  const calls = [];
  const mockConn = {
    status: 'connected',
    connectMode: 'WLAN',
    deviceInfo: { innerRoot: '/storage/emulated/0' },
    probeEndpoint: async (endpoint, method, body) => {
      calls.push({ endpoint, method, body });
      if (body.newName === 'exists.txt') {
        return { data: { code: '0014', data: false, msg: 'exists' } };
      }
      if (body.newName === 'fallback.txt') {
        return { data: { code: '0015', data: false, msg: 'missing' } };
      }
      return { data: { code: '0000', data: true } };
    },
  };
  await fm.renameFile(mockConn, '/storage/emulated/0/Download/a.txt', 'b.txt');
  assert.strictEqual(calls[0].endpoint, '/pc_file_manager/file_rename');
  assert.deepStrictEqual(calls[0].body, {
    srcPath: '/storage/emulated/0/Download/a.txt',
    newPath: '/storage/emulated/0/Download/b.txt',
    newName: 'b.txt',
  });

  // Rejects 0014 without invoking ADB mv fallback
  let adbRenamed = false;
  const mockAdb = {
    renamePath: async (_ser, oldP, newP) => {
      adbRenamed = true;
      return { ok: true, oldPath: oldP, newPath: newP };
    },
    scanMediaPath: async () => {},
  };
  await assert.rejects(
    () => fm.renameFile(mockConn, '/storage/emulated/0/Download/a.txt', 'exists.txt', { adbManager: mockAdb, adbSerial: 'SER1' }),
    /已存在/
  );
  assert.strictEqual(adbRenamed, false, '0014 conflict must not fall back to ADB mv');

  // Falls back to ADB renamePath on non-0014 failure when ADB is bound
  const fbRes = await fm.renameFile(mockConn, '/storage/emulated/0/Download/a.txt', 'fallback.txt', { adbManager: mockAdb, adbSerial: 'SER1' });
  assert.strictEqual(adbRenamed, true, 'non-0014 failure should fall back to ADB renamePath');
  assert.strictEqual(fbRes.newPath, '/storage/emulated/0/Download/fallback.txt');

  // Rejects leading dot filename
  await assert.rejects(
    () => fm.renameFile(mockConn, '/storage/emulated/0/Download/a.txt', '.hidden'),
    /不能以/
  );

  // Verify webdav-drive cloud MOVE uses official payload
  const webdavSrc = fs.readFileSync(path.join(rootDir, 'src', 'webdav-drive.js'), 'utf8');
  assert.ok(
    webdavSrc.includes('{ srcPath: remotePath, newPath: dstRemotePath, newName: dstBaseName }'),
    'webdav-drive.js cloud MOVE must send { srcPath, newPath, newName }'
  );
}

async function testFullAlbumPaginationAndCloudAlbum() {
  const { PassThrough } = require('stream');
  const { VivoAlbumManager, assertAllowedAlbumDomain } = require('../../src/vivo-album');
  const rootDir = path.join(__dirname, '..', '..');
  const indexHtml = readFrontendBundle();

  // 1. UI hooks for full album loading & cloud source
  assert.ok(indexHtml.includes('value="__cloud__"'), 'albumSlotSelect must include __cloud__ option');
  assert.ok(indexHtml.includes("fetchAll: true"), 'loadAlbumMedia must request fetchAll: true');
  assert.ok(indexHtml.includes("api('/api/album/cloud/list', 'GET')"), 'loadAlbumMedia must fetch /api/album/cloud/list for cloud slot');

  // 2. FileManager.listFiles with fetchAll paginates beyond 4 pages and stops on repeated page
  const fm = new FileManagerClient();
  const pagedPages = [];
  const pagedConn = {
    status: 'connected',
    connectMode: 'WLAN',
    deviceInfo: { innerRoot: '/storage/emulated/0' },
    probeEndpoint: async (_ep, _m, body) => {
      pagedPages.push(body.pageIndex);
      const totalPages = 6;
      const count = body.pageIndex < totalPages ? body.pageNumber : 12;
      const list = Array.from({ length: count }, (_, i) => ({
        fileName: `img_${body.pageIndex}_${i}.jpg`,
        savePath: `/storage/emulated/0/DCIM/Camera/img_${body.pageIndex}_${i}.jpg`,
        fileSize: 1000,
        date: 1700000000000 + body.pageIndex * 1000 + i,
      }));
      return { data: { code: '0000', data: { fileList: list, totalCount: totalPages * body.pageNumber + 12 } } };
    },
  };
  const allRes = await fm.listFiles(pagedConn, { type: 'REQUEST_POSTS_IMAGELIST', pageIndex: 0, pageNumber: 50, fetchAll: true });
  assert.strictEqual(pagedPages.length, 7, 'fetchAll must paginate past the old 4-page cap');
  assert.strictEqual(allRes.items.length, 6 * 50 + 12);

  // Stop early if device ignores pageIndex and repeats items
  const dupPages = [];
  const dupConn = {
    status: 'connected',
    connectMode: 'WLAN',
    deviceInfo: { innerRoot: '/storage/emulated/0' },
    probeEndpoint: async (_ep, _m, body) => {
      dupPages.push(body.pageIndex);
      const list = Array.from({ length: 50 }, (_, i) => ({
        fileName: `dup_${i}.jpg`,
        savePath: `/storage/emulated/0/DCIM/Camera/dup_${i}.jpg`,
        fileSize: 500,
        date: 1700000000000 + i,
      }));
      return { data: { code: '0000', data: { fileList: list, totalCount: 999 } } };
    },
  };
  const dupRes = await fm.listFiles(dupConn, { type: 'REQUEST_POSTS_IMAGELIST', pageIndex: 0, pageNumber: 50, fetchAll: true });
  assert.strictEqual(dupPages.length, 2, 'must stop immediately when next page yields zero new items');
  assert.strictEqual(dupRes.items.length, 50);

  // 2b. Live vivo 10380 bug: isGroup header rows + totalCount === currentPageCount must NOT stop at page 0
  const groupConn = {
    status: 'connected',
    connectMode: 'WLAN',
    deviceInfo: { innerRoot: '/storage/emulated/0' },
    probeEndpoint: async (_ep, _m, body) => {
      const count = body.pageIndex < 2 ? body.pageNumber : 15;
      const rows = [
        { groupCount: count, groupName: '12月26日', isGroup: true, date: -1, fileName: '', savePath: '' },
        ...Array.from({ length: count }, (_, i) => ({
          fileName: `p${body.pageIndex}_${i}.jpg`,
          savePath: `/storage/emulated/0/DCIM/Camera/p${body.pageIndex}_${i}.jpg`,
          fileSize: 100,
          date: 1700000000000 + body.pageIndex * 100 + i,
        })),
      ];
      return { data: { dataList: rows, totalCount: count } };
    },
  };
  const mockFsAdb = {
    scanAlbumFilesystemDirs: async () => [
      { fileName: 'p0_0.jpg', savePath: '/sdcard/dcim/camera/p0_0.jpg', fileSize: 100, date: 1700000000000, mediaType: 'image', source: 'adb-fs' },
      { fileName: 'unindexed.png', savePath: '/storage/emulated/0/Pictures/SubDir/unindexed.png', fileSize: 222, date: 1700000099999, mediaType: 'image', source: 'adb-fs' },
    ],
  };
  const groupRes = await fm.listFiles(groupConn, {
    type: 'REQUEST_POSTS_IMAGELIST',
    pageIndex: 0,
    pageNumber: 50,
    fetchAll: true,
    adbManager: mockFsAdb,
    adbSerial: 'SER_FS',
  });
  assert.strictEqual(groupRes.items.length, 50 + 50 + 15 + 1, 'must strip isGroup headers, paginate past totalCount===perPage, merge unindexed fs items, and dedup /sdcard vs /storage/emulated/0');
  assert.ok(!groupRes.items.some((x) => x.isGroup), 'isGroup rows must be excluded');
  assert.ok(groupRes.items.some((x) => x.fileName === 'unindexed.png'), 'unindexed DCIM/Pictures files must be merged');
  for (const needle of [
    'id="albumFolderPathBadge"',
    'function getAlbumItemDirPath(',
    'function getAlbumFolderKey(',
    'function openCurrentAlbumPathInFm(',
    'userSelectedCloud',
    'function switchToCloudAlbum(',
    'id="tbPinBtn"',
    'id="mainWindowAlwaysOnTopCheck"',
    'function toggleMainWindowAlwaysOnTop(',
    'async function setMainWindowAlwaysOnTop(',
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing album/pin hook: ${needle}`);
  }
  const mainJsSrc = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  const preloadJsSrc = fs.readFileSync(path.join(rootDir, 'electron', 'main-preload.js'), 'utf8');
  assert.ok(mainJsSrc.includes('function applyMainWindowAlwaysOnTop(') && mainJsSrc.includes("'win-set-always-on-top'") && mainJsSrc.includes("'win-get-always-on-top'"), 'main.js must wire main window always-on-top IPC');
  assert.ok(preloadJsSrc.includes("ipcRenderer.invoke('win-set-always-on-top'") && preloadJsSrc.includes("ipcRenderer.invoke('win-get-always-on-top'"), 'main-preload.js must expose always-on-top bridge');

  // 3. AdbManager.listCategoryFiles supports limit > 800
  const adb = new AdbManager();
  let seenCmd = '';
  let seenBuf = 0;
  adb.runAdb = async (args, _t, maxBuf) => {
    seenCmd = args[args.length - 1];
    seenBuf = maxBuf;
    return {
      stdout: 'Row: 0 _id=1, _display_name=a.jpg, bucket_display_name=vivo互传, _data=/storage/emulated/0/Pictures/vivo互传/a.jpg, _size=123, date_modified=1700000000, width=100, height=100, mime_type=image/jpeg\n',
      stderr: '',
    };
  };
  const adbItems = await adb.listCategoryFiles('SER1', 'REQUEST_POSTS_IMAGELIST', '/storage/emulated/0', 20000);
  assert.strictEqual(adbItems.length, 1);
  assert.strictEqual(adbItems[0].bucketName, 'vivo互传');
  assert.ok(seenCmd.includes('head -n 20020'), `expected expanded limit in command, got: ${seenCmd}`);
  assert.ok(seenBuf >= 16 * 1024 * 1024, `expected larger maxBuffer, got: ${seenBuf}`);

  // 4. SSRF domain allowlist check
  assert.strictEqual(assertAllowedAlbumDomain('https://album-cdn.vivo.com.cn/foo'), 'https://album-cdn.vivo.com.cn');
  assert.throws(() => assertAllowedAlbumDomain('https://evil.example.com'), /白名单/);

  // 5. VivoAlbumManager + HTTP routes end-to-end with mocked requestFn
  let stsCalls = 0;
  const deletedBodies = [];
  const fakeAccountMgr = {
    getRawAccount: () => ({ openId: 'oid-test', token: 'tok-test' }),
    getPublicAccount: () => ({ loggedIn: true, openId: 'oid-test', nickName: 'Tester' }),
    refreshProfile: async () => ({ updated: false }),
  };
  const albumMgr = new VivoAlbumManager({
    accountManager: fakeAccountMgr,
    requestFn: async (opts) => {
      if (opts.stream) {
        const s = new PassThrough();
        s.statusCode = 200;
        s.headers = { 'content-type': 'image/jpeg' };
        process.nextTick(() => {
          s.end(opts.url.includes('/thumb/') ? Buffer.from('THUMB_BYTES') : Buffer.from('ORIG_BYTES'));
        });
        return s;
      }
      if (opts.url.endsWith('/folder/folderList.do')) {
        return { statusCode: 200, json: { code: 0, data: { folderList: [{ folderId: 'f1', folderName: '旧手机相册', count: 2 }] } } };
      }
      if (opts.url.endsWith('/storage/storageDetailNew.do')) {
        return { statusCode: 200, json: { code: 0, data: { usedSize: 999, totalSize: 5000, available: 4001, usedDetails: [{ key: '01', usedSize: 456 }] } } };
      }
      if (opts.url.endsWith('/meta/getStsToken.do')) {
        stsCalls += 1;
        return { statusCode: 200, json: { code: 0, data: { stsToken: `sts-${stsCalls}`, stsRemaining: 1800000 } } };
      }
      if (opts.url.endsWith('/meta/list.do')) {
        if (!opts.body.preMetaId) {
          return {
            statusCode: 200,
            json: {
              code: 0,
              data: {
                count: 2,
                hasMore: true,
                preMetaId: 'm1',
                preCreateTime: 1700000001000,
                fileList: [{ metaId: 'm1', fileName: 'old1.jpg', mediaType: 1, folderId: 'f1', size: 100, width: 10, height: 10, createTime: 1700000001000, version: 3, domain: 'https://cdn.vivo.com.cn' }],
              },
            },
          };
        }
        return {
          statusCode: 200,
          json: {
            code: 0,
            data: {
              count: 2,
              hasMore: false,
              fileList: [{ metaId: 'm2', fileName: 'clip.mp4', mediaType: 3, folderId: 'f1', size: 500, duration: 4000, createTime: 1700000002000, version: 4, domain: 'https://cdn.vivo.com.cn' }],
            },
          },
        };
      }
      if (opts.url.endsWith('/meta/removeMetas.do')) {
        deletedBodies.push(opts.body);
        return { statusCode: 200, json: { code: 0, data: { taskId: 't1' } } };
      }
      throw new Error(`Unexpected URL: ${opts.url}`);
    },
  });

  const app = createAppServer({ callbackPort: 0, accountManager: fakeAccountMgr, albumManager: albumMgr });
  const port = await listenWithRetry(app.server, 0);
  const reqRaw = (reqPath, method = 'GET', bodyObj = null) =>
    new Promise((resolve, reject) => {
      const data = bodyObj ? JSON.stringify(bodyObj) : null;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: reqPath,
          method,
          headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
        }
      );
      req.on('error', reject);
      if (data) req.end(data);
      else req.end();
    });

  try {
    const listRes = await reqRaw('/api/album/cloud/list');
    assert.strictEqual(listRes.statusCode, 200);
    const listJson = JSON.parse(listRes.buf.toString('utf8'));
    assert.strictEqual(listJson.loggedIn, true);
    assert.strictEqual(listJson.items.length, 2);
    assert.strictEqual(listJson.items[0].bucketName, '旧手机相册');
    assert.strictEqual(listJson.items[1].mediaType, 'video');
    assert.strictEqual(listJson.storage.albumUsedSize, 456);

    const thumbRes = await reqRaw('/api/album/cloud/thumb?metaId=m1&w=320');
    assert.strictEqual(thumbRes.statusCode, 200);
    assert.strictEqual(thumbRes.buf.toString('utf8'), 'THUMB_BYTES');

    const fileRes = await reqRaw('/api/album/cloud/file?metaId=m1&inline=1');
    assert.strictEqual(fileRes.statusCode, 200);
    assert.strictEqual(fileRes.buf.toString('utf8'), 'ORIG_BYTES');
    assert.strictEqual(stsCalls, 1, 'STS token must be cached across thumb and file requests');

    const delRes = await reqRaw('/api/album/cloud/delete', 'POST', { items: [{ metaId: 'm1', version: 3 }] });
    assert.strictEqual(delRes.statusCode, 200);
    assert.deepStrictEqual(deletedBodies[0], { metaIds: [{ metaId: 'm1', version: 3 }], forever: 0 });
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
}

async function testPeriodicRerenderPreservesTouchGlowNodes() {
  const vm = require('vm');
  const indexHtml = readFrontendBundle();

  // Verify source wiring across periodically-refreshed Touch Glow containers
  assert.ok(indexHtml.includes('function setHtmlIfChanged(el, html)'), 'setHtmlIfChanged helper must exist');
  assert.ok(indexHtml.includes('function renderDeviceInfoGrid(cells)'), 'renderDeviceInfoGrid helper must exist');
  assert.ok(indexHtml.includes('function renderConnectionSteps(steps)'), 'renderConnectionSteps helper must exist');
  assert.ok(indexHtml.includes('data-clip-slot='), 'clipboard rows must be keyed by data-clip-slot');
  assert.ok(indexHtml.includes('if (heroSeg) setHtmlIfChanged(heroSeg, segHtml);'), 'heroSlotSeg must use setHtmlIfChanged');
  assert.ok(indexHtml.includes('if (fmSeg) setHtmlIfChanged(fmSeg, segHtml);'), 'fmSlotSeg must use setHtmlIfChanged');

  const esFn = indexHtml.slice(indexHtml.indexOf('function renderEsDevices('), indexHtml.indexOf('function dismissServiceWarnBanner('));
  assert.ok(esFn.includes('setHtmlIfChanged(box,'), 'renderEsDevices must use setHtmlIfChanged(box, ...)');
  const lanFn = indexHtml.slice(indexHtml.indexOf('function renderLanDevices('), indexHtml.indexOf('let hbLines ='));
  assert.ok(lanFn.includes('setHtmlIfChanged(box,'), 'renderLanDevices must use setHtmlIfChanged(box, ...)');
  const relayFn = indexHtml.slice(indexHtml.indexOf('function renderRelayDeviceSwitches('), indexHtml.indexOf('async function relayCallAction('));
  assert.ok(relayFn.includes('setHtmlIfChanged(box,'), 'renderRelayDeviceSwitches must use setHtmlIfChanged(box, ...)');

  const extractFn = (name) => {
    const start = indexHtml.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `Could not find function ${name}`);
    const open = indexHtml.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < indexHtml.length; i += 1) {
      const ch = indexHtml[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) return indexHtml.slice(start, i + 1);
      }
    }
    throw new Error(`Unclosed function ${name}`);
  };

  function makeMockEl(tag = 'div', cls = '', attrs = {}) {
    const classSet = new Set(String(cls || '').split(/\s+/).filter(Boolean));
    const attrMap = { ...attrs };
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      children,
      __innerHtmlWrites: 0,
      textContent: '',
      checked: false,
      disabled: false,
      get className() {
        return Array.from(classSet).join(' ');
      },
      set className(val) {
        classSet.clear();
        for (const c of String(val || '').split(/\s+/).filter(Boolean)) classSet.add(c);
      },
      classList: {
        contains: (c) => classSet.has(c),
        add: (c) => classSet.add(c),
        remove: (c) => classSet.delete(c),
        toggle: (c, force) => (force === undefined ? (classSet.has(c) ? (classSet.delete(c), false) : (classSet.add(c), true)) : (force ? classSet.add(c) : classSet.delete(c), Boolean(force))),
      },
      getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrMap, k) ? attrMap[k] : null),
      setAttribute: (k, v) => { attrMap[k] = String(v); },
      _subMap: {},
      querySelector(sel) {
        return this._subMap[sel] || null;
      },
      _html: '',
      get innerHTML() {
        return this._html;
      },
      set innerHTML(val) {
        this.__innerHtmlWrites += 1;
        this._html = String(val == null ? '' : val);
        if (this._onInnerHtml) this._onInnerHtml(this._html, children);
      },
    };
    return el;
  }

  const infoGridEl = makeMockEl('div', 'info-grid');
  infoGridEl._onInnerHtml = (html, kids) => {
    kids.length = 0;
    const re = /<div class="info-cell">[\s\S]*?<div class="info-k">([\s\S]*?)<\/div>[\s\S]*?<div class="info-v">([\s\S]*?)<\/div>[\s\S]*?<\/div>/g;
    let m;
    while ((m = re.exec(html))) {
      const cell = makeMockEl('div', 'info-cell');
      const kEl = makeMockEl('div', 'info-k');
      kEl.textContent = m[1];
      const vEl = makeMockEl('div', 'info-v');
      vEl.textContent = m[2];
      cell._subMap = { '.info-k': kEl, '.info-v': vEl };
      kids.push(cell);
    }
  };

  const stepsBoxEl = makeMockEl('div', 'steps');
  stepsBoxEl._onInnerHtml = (html, kids) => {
    kids.length = 0;
    const re = /<div class="step ([^"]*)">[\s\S]*?<div class="step-title">([\s\S]*?)<\/div>[\s\S]*?<div class="step-detail">([\s\S]*?)<\/div>[\s\S]*?<\/div>/g;
    let m;
    while ((m = re.exec(html))) {
      const step = makeMockEl('div', `step ${m[1]}`);
      const tEl = makeMockEl('div', 'step-title');
      tEl.textContent = m[2];
      const dEl = makeMockEl('div', 'step-detail');
      dEl.textContent = m[3];
      step._subMap = { '.step-title': tEl, '.step-detail': dEl };
      kids.push(step);
    }
  };

  const clipBoxEl = makeMockEl('div');
  clipBoxEl._onInnerHtml = (html, kids) => {
    kids.length = 0;
    const re = /<div class="switch-row" data-clip-slot="([^"]*)">([\s\S]*?)<\/div>\s*(?=<div class="switch-row"|$)/g;
    let m;
    while ((m = re.exec(html))) {
      const body = m[2];
      const row = makeMockEl('div', 'switch-row', { 'data-clip-slot': m[1] });
      const chk = makeMockEl('input');
      chk.checked = /<input type="checkbox"\s+checked/.test(body);
      const tEl = makeMockEl('span', 'clip-slot-title');
      const tm = body.match(/<span class="clip-slot-title">([\s\S]*?)<\/span>/);
      tEl.textContent = tm ? tm[1] : '';
      const sEl = makeMockEl('div', 'sw-sub');
      const sm = body.match(/<div class="sw-sub">([\s\S]*?)<\/div>/);
      sEl.textContent = sm ? sm[1] : '';
      const btn = makeMockEl('button', 'sm');
      btn.disabled = /<button class="sm"[^>]*disabled/.test(body);
      row._subMap = {
        'input[type="checkbox"]': chk,
        '.clip-slot-title': tEl,
        '.sw-sub': sEl,
        'button.sm': btn,
      };
      kids.push(row);
    }
  };

  const featureRowsEl = makeMockEl('div');
  featureRowsEl._onInnerHtml = (html, kids) => {
    kids.length = 0;
    const re = /<div class="feature-row" data-drop-slot="([^"]*)">/g;
    let m;
    while ((m = re.exec(html))) {
      kids.push(makeMockEl('div', 'feature-row', { 'data-drop-slot': m[1] }));
    }
  };

  const els = {
    deviceInfoGrid: infoGridEl,
    stepsBox: stepsBoxEl,
    clipboardDeviceRows: clipBoxEl,
    featureDeviceRows: featureRowsEl,
    btnPushClipboardAll: makeMockEl('button'),
    mirrorEngineSelect: { value: 'web' },
    adbTargetSlotSelect: null,
    phoneAdbStatusTag: null,
    padAdbStatusTag: null,
    btnDualMirror: null,
    btnComboMirrorExt: null,
    btnComboPadMirrorPhoneExt: null,
    btnStopAllFeatures: null,
    featureStateHint: null,
  };

  const sandbox = {
    console,
    state: {
      connections: { activeSlot: 'phone' },
      features: {
        clipboard: { slots: { phone: { enabled: true, syncCount: 1 }, pad: { enabled: false, syncCount: 0 } } },
        screenMirror: { slots: {} },
        extScreen: { slots: {} },
        keyMouse: { slots: {} },
        pcMode: { slots: {} },
      },
    },
    document: { getElementById: (id) => els[id] || null },
    escapeHtml: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    slotName: (s) => (s === 'pad' ? '平板' : '手机'),
    isPadSlot: (s) => s === 'pad',
    isAdbOnlyConn: () => false,
    isDemoMode: () => false,
    maskDeviceName: (n) => n,
    findAdbForSlot: () => null,
    adbTransportLabel: () => '无线',
    getVisibleDeviceSlots: () => [
      { slot: 'phone', status: 'connected', deviceInfo: { mobileDeviceName: 'vivo X300' } },
      { slot: 'pad', status: 'connected', deviceInfo: { mobileDeviceName: 'iQOO Pad5' } },
    ],
    fillWirelessAdbInputsForSlot: () => {},
    updateWirelessAdbActionButtons: () => {},
    renderEsDevices: () => {},
    updateAdbTransportControls: () => {},
    renderKeyMousePositionBar: () => {},
  };

  vm.createContext(sandbox);
  vm.runInContext(
    [
      extractFn('setHtmlIfChanged'),
      extractFn('renderDeviceInfoGrid'),
      extractFn('renderConnectionSteps'),
      extractFn('renderClipboardSection'),
      extractFn('renderFeatureButtons'),
    ].join('\n'),
    sandbox
  );

  // 1. deviceInfoGrid reuses .info-cell nodes across unchanged & changed renders
  sandbox.renderDeviceInfoGrid([
    ['设备名称', 'vivo X300'],
    ['可用 / 总存储', '100 GB / 512 GB'],
  ]);
  const cell0 = infoGridEl.children[0];
  const cell1 = infoGridEl.children[1];
  const infoWritesAfterFirst = infoGridEl.__innerHtmlWrites;
  sandbox.renderDeviceInfoGrid([
    ['设备名称', 'vivo X300'],
    ['可用 / 总存储', '100 GB / 512 GB'],
  ]);
  sandbox.renderDeviceInfoGrid([
    ['设备名称', 'vivo X300'],
    ['可用 / 总存储', '99 GB / 512 GB'],
  ]);
  assert.strictEqual(infoGridEl.__innerHtmlWrites, infoWritesAfterFirst, 'deviceInfoGrid must not rewrite innerHTML on updates');
  assert.strictEqual(infoGridEl.children[0], cell0, 'first .info-cell node identity must be preserved');
  assert.strictEqual(infoGridEl.children[1], cell1, 'second .info-cell node identity must be preserved');
  assert.strictEqual(cell1.querySelector('.info-v').textContent, '99 GB / 512 GB', 'storage value must update in place');

  // 2. stepsBox reuses .step nodes across heartbeat updates
  sandbox.renderConnectionSteps([{ label: '心跳', status: 'ok', detail: '已发送 #1' }]);
  const step0 = stepsBoxEl.children[0];
  const stepWritesAfterFirst = stepsBoxEl.__innerHtmlWrites;
  sandbox.renderConnectionSteps([{ label: '心跳', status: 'ok', detail: '已发送 #2' }]);
  assert.strictEqual(stepsBoxEl.__innerHtmlWrites, stepWritesAfterFirst, 'stepsBox must not rewrite innerHTML on heartbeat update');
  assert.strictEqual(stepsBoxEl.children[0], step0, '.step node identity must be preserved');
  assert.strictEqual(step0.querySelector('.step-detail').textContent, '已发送 #2', 'heartbeat detail must update in place');

  // 3. clipboardDeviceRows reuses .switch-row nodes across unchanged & changed renders
  const devEntries = sandbox.getVisibleDeviceSlots();
  sandbox.renderClipboardSection(devEntries);
  const clip0 = clipBoxEl.children[0];
  const clip1 = clipBoxEl.children[1];
  const clipWritesAfterFirst = clipBoxEl.__innerHtmlWrites;
  sandbox.state.features.clipboard.slots.phone.syncCount = 5;
  sandbox.state.features.clipboard.slots.pad.enabled = true;
  sandbox.renderClipboardSection(devEntries);
  assert.strictEqual(clipBoxEl.__innerHtmlWrites, clipWritesAfterFirst, 'clipboardDeviceRows must not rewrite innerHTML on state updates');
  assert.strictEqual(clipBoxEl.children[0], clip0, 'phone .switch-row node identity must be preserved');
  assert.strictEqual(clipBoxEl.children[1], clip1, 'pad .switch-row node identity must be preserved');
  assert.strictEqual(clip0.querySelector('.sw-sub').textContent, '已开启 (10380 图文同步) · 同步 5 次');
  assert.strictEqual(clip1.querySelector('input[type="checkbox"]').checked, true);

  // 4. featureDeviceRows reuses .feature-row nodes and performs zero writes on unchanged state
  sandbox.renderFeatureButtons();
  assert.strictEqual(featureRowsEl.children.length, 2);
  const fRow0 = featureRowsEl.children[0];
  const fRow1 = featureRowsEl.children[1];
  const fWritesAfterFirst = featureRowsEl.__innerHtmlWrites;
  const r0WritesAfterFirst = fRow0.__innerHtmlWrites;
  const r1WritesAfterFirst = fRow1.__innerHtmlWrites;
  sandbox.renderFeatureButtons();
  assert.strictEqual(featureRowsEl.__innerHtmlWrites, fWritesAfterFirst, 'featureDeviceRows container must not rewrite innerHTML');
  assert.strictEqual(featureRowsEl.children[0], fRow0, 'phone .feature-row identity must be preserved');
  assert.strictEqual(featureRowsEl.children[1], fRow1, 'pad .feature-row identity must be preserved');
  assert.strictEqual(fRow0.__innerHtmlWrites, r0WritesAfterFirst, 'unchanged phone .feature-row must perform zero innerHTML writes');
  assert.strictEqual(fRow1.__innerHtmlWrites, r1WritesAfterFirst, 'unchanged pad .feature-row must perform zero innerHTML writes');
}

async function testCameraPreviewWindowAndAutoPreviewPref() {
  const rootDir = path.join(__dirname, '..', '..');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-cam-preview-test-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');
  let openedCount = 0;

  const appNative = createAppServer({
    callbackPort: 0,
    appPrefsPath: prefsPath,
    onOpenCameraPreviewWindow: () => {
      openedCount += 1;
    },
  });
  const portNative = await listenWithRetry(appNative.server, 0);

  const req = (port, reqPath, method = 'GET', bodyObj = null) =>
    new Promise((resolve, reject) => {
      const data = bodyObj !== null ? JSON.stringify(bodyObj) : null;
      const r = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: reqPath,
          method,
          headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
        }
      );
      r.on('error', reject);
      if (data) r.end(data);
      else r.end();
    });

  let appFallback = null;
  try {
    // 1. cameraAutoPreviewOnStart defaults to true and persists false/true
    const p0 = await req(portNative, '/api/app/prefs');
    assert.strictEqual(p0.statusCode, 200);
    assert.strictEqual(JSON.parse(p0.text).prefs.cameraAutoPreviewOnStart, true);

    const pOff = await req(portNative, '/api/app/prefs', 'POST', { cameraAutoPreviewOnStart: false });
    assert.strictEqual(pOff.statusCode, 200);
    assert.strictEqual(JSON.parse(pOff.text).prefs.cameraAutoPreviewOnStart, false);
    assert.strictEqual(JSON.parse(fs.readFileSync(prefsPath, 'utf8')).cameraAutoPreviewOnStart, false);

    const pOn = await req(portNative, '/api/app/prefs', 'POST', { cameraAutoPreviewOnStart: true });
    assert.strictEqual(pOn.statusCode, 200);
    assert.strictEqual(JSON.parse(pOn.text).prefs.cameraAutoPreviewOnStart, true);

    // 2. GET /camera-preview.html serves standalone preview page with required hooks
    const htmlRes = await req(portNative, '/camera-preview.html');
    assert.strictEqual(htmlRes.statusCode, 200);
    assert.ok(String(htmlRes.headers['content-type'] || '').includes('text/html'));
    for (const needle of [
      'id="cameraPreviewVideo"',
      'id="camUsersList"',
      'id="camSpecSummary"',
      'id="camRunBadge"',
      'id="btnCamWinPin"',
      'id="btnCamWinPreview"',
      '/api/events',
    ]) {
      assert.ok(htmlRes.text.includes(needle), `camera-preview.html missing: ${needle}`);
    }

    // 3. POST /api/camera/open-preview-window invokes Electron callback when available
    const openNative = await req(portNative, '/api/camera/open-preview-window', 'POST', {});
    assert.strictEqual(openNative.statusCode, 200);
    assert.deepStrictEqual(JSON.parse(openNative.text), { ok: true, native: true, url: '/camera-preview.html' });
    assert.strictEqual(openedCount, 1);

    // 4. Fallback mode when no Electron callback is wired
    appFallback = createAppServer({ callbackPort: 0 });
    const portFallback = await listenWithRetry(appFallback.server, 0);
    const openFallback = await req(portFallback, '/api/camera/open-preview-window', 'POST', {});
    assert.strictEqual(openFallback.statusCode, 200);
    assert.deepStrictEqual(JSON.parse(openFallback.text), { ok: true, native: false, url: '/camera-preview.html' });

    // 5. Static wiring guards across main.js and index.html
    const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
    assert.ok(mainJs.includes('function openCameraPreviewWindow()'), 'main.js must define openCameraPreviewWindow');
    assert.ok(mainJs.includes('onOpenCameraPreviewWindow: () => openCameraPreviewWindow()'), 'main.js must pass onOpenCameraPreviewWindow');
    assert.ok(mainJs.includes('cameraPreviewWindow.destroy()'), 'main.js must destroy cameraPreviewWindow on cleanup');

    const indexHtml = readFrontendBundle();
    for (const needle of [
      'id="btnCameraPreviewWindow"',
      'async function openCameraPreviewWindow()',
      'id="cameraAutoPreviewCheck"',
      'async function setCameraAutoPreviewOnStart(',
      'async function startCameraPreview(',
      'getCameraPreviewTargetSpec',
      'buildCameraPreviewConstraints',
      'scheduleCameraPreviewReopen',
      'aspectRatio: { ideal:',
    ]) {
      assert.ok(indexHtml.includes(needle), `index.html missing camera preview hook: ${needle}`);
    }
    for (const needle of [
      'getCameraPreviewTargetSpec',
      'buildCameraPreviewConstraints',
      'scheduleCameraPreviewReopen',
      'aspectRatio: { ideal:',
    ]) {
      assert.ok(htmlRes.text.includes(needle), `camera-preview.html missing orientation hook: ${needle}`);
    }

    // 6. Orientation-aware camera constraint calculation (landscape 0 vs portrait 90)
    const vm = require('vm');
    const extractFn = (src, name) => {
      const start = src.indexOf(`function ${name}(`);
      assert.ok(start >= 0, `Could not find ${name}`);
      const sigEnd = src.indexOf(') {', start);
      const open = sigEnd >= 0 ? sigEnd + 2 : src.indexOf('{', start);
      let depth = 0;
      for (let i = open; i < src.length; i += 1) {
        if (src[i] === '{') depth += 1;
        else if (src[i] === '}') {
          depth -= 1;
          if (depth === 0) return src.slice(start, i + 1);
        }
      }
      throw new Error(`Unclosed ${name}`);
    };
    const camCtx = vm.createContext({});
    vm.runInContext(
      [
        extractFn(htmlRes.text, 'getActiveCameraConfig'),
        extractFn(htmlRes.text, 'getCameraPreviewTargetSpec'),
        extractFn(htmlRes.text, 'buildCameraPreviewConstraints'),
      ].join('\n'),
      camCtx
    );
    const landSpec = camCtx.getCameraPreviewTargetSpec({
      config: { cameraShareMode: 1, normalCameraConfig: { streamInfo: { width: 1280, height: 720 }, frameRate: 30, videoOrientation: 0 } },
    });
    assert.strictEqual(landSpec.width, 1280);
    assert.strictEqual(landSpec.height, 720);
    assert.strictEqual(landSpec.formatSig, '0|1280x720@30');
    const landConstraints = camCtx.buildCameraPreviewConstraints('dev-1', landSpec);
    assert.strictEqual(landConstraints.video.aspectRatio.ideal, 1280 / 720);

    const portSpec = camCtx.getCameraPreviewTargetSpec({
      config: { cameraShareMode: 1, normalCameraConfig: { streamInfo: { width: 1280, height: 720 }, frameRate: 30, videoOrientation: 90 } },
    });
    assert.strictEqual(portSpec.width, 720);
    assert.strictEqual(portSpec.height, 1280);
    assert.strictEqual(portSpec.formatSig, '90|720x1280@30');
    const portConstraints = camCtx.buildCameraPreviewConstraints('dev-1', portSpec);
    assert.strictEqual(portConstraints.video.aspectRatio.ideal, 720 / 1280);
    assert.notStrictEqual(portSpec.formatSig, landSpec.formatSig);

    // 7. CameraShareManager syncs SHARE_CAMERA_CONFIG into pcsuite config.json additively & safely
    const isolatedMgr = new CameraShareManager({ configPath: path.join(tmpDir, 'isolated.json') });
    assert.strictEqual(isolatedMgr.pcsuiteConfigPath, '', 'temp configPath must isolate tests from real pcsuite config.json');
    const prodLikeMgr = new CameraShareManager({ configPath: path.join(rootDir, 'fake-userData', 'camera-config.json') });
    assert.strictEqual(
      prodLikeMgr.pcsuiteConfigPath,
      CameraShareManager.defaultPcsuiteConfigPath(),
      'non-temp custom configPath must still default to syncing pcsuite config.json'
    );
    assert.ok(mainJs.includes("pcsuiteConfigPath: path.join(app.getPath('appData'), 'pcsuite', 'config.json')"), 'main.js must pass pcsuiteConfigPath in cameraShareOptions');

    const fakePcsuiteCfgPath = path.join(tmpDir, 'pcsuite', 'config.json');
    fs.mkdirSync(path.dirname(fakePcsuiteCfgPath), { recursive: true });
    fs.writeFileSync(
      fakePcsuiteCfgPath,
      JSON.stringify({
        deviceId: 'keep-me',
        receiveFilesPath: 'D:\\Recv',
        SHARE_CAMERA_CONFIG: {
          version: 1,
          normalCameraConfig: {
            videoOrientation: 90,
            hdrType: 2,
            streamInfo: { width: 1920, height: 1080 },
          },
        },
      }),
      'utf8'
    );
    const syncMgr = new CameraShareManager({
      configPath: path.join(tmpDir, 'sync-camera-config.json'),
      pcsuiteConfigPath: fakePcsuiteCfgPath,
    });
    syncMgr.updateConfig({ videoOrientation: 0, width: 1280, height: 720, frameRate: 60 });
    const synced1 = JSON.parse(fs.readFileSync(fakePcsuiteCfgPath, 'utf8'));
    assert.strictEqual(synced1.deviceId, 'keep-me');
    assert.strictEqual(synced1.receiveFilesPath, 'D:\\Recv');
    assert.strictEqual(synced1.SHARE_CAMERA_CONFIG.version, 1);
    assert.strictEqual(synced1.SHARE_CAMERA_CONFIG.normalCameraConfig.hdrType, 2);
    assert.strictEqual(synced1.SHARE_CAMERA_CONFIG.normalCameraConfig.videoOrientation, 0);
    assert.deepStrictEqual(synced1.SHARE_CAMERA_CONFIG.normalCameraConfig.streamInfo, { width: 1280, height: 720 });
    assert.strictEqual(synced1.SHARE_CAMERA_CONFIG.normalCameraConfig.frameRate, 60);

    syncMgr.updateConfig({ videoOrientation: 90 });
    const synced2 = JSON.parse(fs.readFileSync(fakePcsuiteCfgPath, 'utf8'));
    assert.strictEqual(synced2.SHARE_CAMERA_CONFIG.normalCameraConfig.videoOrientation, 90);

    // Missing pcsuite config.json should be created cleanly
    const missingPcsuiteCfgPath = path.join(tmpDir, 'pcsuite-missing', 'config.json');
    const missingMgr = new CameraShareManager({
      configPath: path.join(tmpDir, 'missing-cam.json'),
      pcsuiteConfigPath: missingPcsuiteCfgPath,
    });
    missingMgr.updateConfig({ videoOrientation: 0, width: 1920, height: 1080 });
    const createdDoc = JSON.parse(fs.readFileSync(missingPcsuiteCfgPath, 'utf8'));
    assert.strictEqual(createdDoc.SHARE_CAMERA_CONFIG.normalCameraConfig.videoOrientation, 0);

    // Corrupted pcsuite config.json must NOT be overwritten
    const corruptPcsuiteCfgPath = path.join(tmpDir, 'pcsuite-corrupt', 'config.json');
    fs.mkdirSync(path.dirname(corruptPcsuiteCfgPath), { recursive: true });
    fs.writeFileSync(corruptPcsuiteCfgPath, '{bad json', 'utf8');
    const corruptMgr = new CameraShareManager({
      configPath: path.join(tmpDir, 'corrupt-cam.json'),
      pcsuiteConfigPath: corruptPcsuiteCfgPath,
    });
    corruptMgr.updateConfig({ videoOrientation: 0 });
    assert.strictEqual(fs.readFileSync(corruptPcsuiteCfgPath, 'utf8'), '{bad json');

    // 8. Preview aspect ratio controls removed (default object-fit: contain preserves native ratio)
    const camJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', '05-relay-camera-peripherals.js'), 'utf8');
    const removedHooks = [
      'camAspectSeg',
      'camAspectFitSeg',
      'camAspectScaleRange',
      'btnCamWinAspect',
      'camAspectPopover',
      'setCameraPreviewAspect',
      'computeCameraPreviewBoxLayout',
    ];
    for (const needle of removedHooks) {
      assert.ok(!indexHtml.includes(needle), `index.html should not contain removed aspect hook: ${needle}`);
      assert.ok(!camJs.includes(needle), `05-relay-camera-peripherals.js should not contain removed aspect hook: ${needle}`);
      assert.ok(!htmlRes.text.includes(needle), `camera-preview.html should not contain removed aspect hook: ${needle}`);
    }
  } finally {
    await appNative.callbackServer.stop();
    if (typeof appNative.server.closeAllConnections === 'function') appNative.server.closeAllConnections();
    await new Promise((r) => appNative.server.close(r));
    if (appFallback) {
      await appFallback.callbackServer.stop();
      if (typeof appFallback.server.closeAllConnections === 'function') appFallback.server.closeAllConnections();
      await new Promise((r) => appFallback.server.close(r));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testNotesFindReplaceSortWordCountAndFontSize() {
  const {
    AppPrefsStore,
    DEFAULT_NOTE_FONT_SIZE,
    MIN_NOTE_FONT_SIZE,
    MAX_NOTE_FONT_SIZE,
  } = require('../../src/app-prefs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-note-feats-test-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');

  // 1. AppPrefsStore defaults, clamping, validation, persistence & reset
  const store = new AppPrefsStore({ configPath: prefsPath });
  assert.strictEqual(store.get().noteFontSize, DEFAULT_NOTE_FONT_SIZE);
  assert.strictEqual(store.get().noteFontSize, 15);
  assert.strictEqual(store.get().noteSortBy, 'update');
  assert.strictEqual(store.get().noteSortOrder, 'desc');

  store.update({ noteFontSize: 4, noteSortBy: 'create', noteSortOrder: 'asc' });
  assert.strictEqual(store.get().noteFontSize, MIN_NOTE_FONT_SIZE);
  assert.strictEqual(store.get().noteSortBy, 'create');
  assert.strictEqual(store.get().noteSortOrder, 'asc');

  store.update({ noteFontSize: 99, noteSortBy: 'invalid', noteSortOrder: 'random' });
  assert.strictEqual(store.get().noteFontSize, MAX_NOTE_FONT_SIZE);
  assert.strictEqual(store.get().noteSortBy, 'create', 'invalid noteSortBy must keep previous valid value');
  assert.strictEqual(store.get().noteSortOrder, 'asc', 'invalid noteSortOrder must keep previous valid value');

  const reloaded = new AppPrefsStore({ configPath: prefsPath }).get();
  assert.strictEqual(reloaded.noteFontSize, MAX_NOTE_FONT_SIZE);
  assert.strictEqual(reloaded.noteSortBy, 'create');
  assert.strictEqual(reloaded.noteSortOrder, 'asc');

  store.reset();
  assert.strictEqual(store.get().noteFontSize, 15);
  assert.strictEqual(store.get().noteSortBy, 'update');
  assert.strictEqual(store.get().noteSortOrder, 'desc');

  // 2. compareNotesForDisplay across update/create & desc/asc with pinned notes
  const sampleNotes = [
    { guid: 'n-old-upd-new-cre', createTime: 300, updateTime: 100, isPinned: false },
    { guid: 'n-new-upd-old-cre', createTime: 100, updateTime: 300, isPinned: false },
    { guid: 'n-mid', createTime: 200, updateTime: 200, isPinned: false },
    { guid: 'n-pin', createTime: 50, updateTime: 50, isPinned: true, stickTop: 1, stickTopTime: 999 },
    { guid: 'n-pin-2', createTime: 60, updateTime: 60, isPinned: true, stickTop: 1, stickTopTime: 1000 },
  ];
  const sortIds = (opts) => [...sampleNotes].sort((a, b) => compareNotesForDisplay(a, b, opts)).map((n) => n.guid);
  assert.deepStrictEqual(sortIds({ sortBy: 'update', sortOrder: 'desc' }), [
    'n-pin-2', 'n-pin', 'n-new-upd-old-cre', 'n-mid', 'n-old-upd-new-cre',
  ]);
  assert.deepStrictEqual(sortIds({ sortBy: 'update', sortOrder: 'asc' }), [
    'n-pin-2', 'n-pin', 'n-old-upd-new-cre', 'n-mid', 'n-new-upd-old-cre',
  ]);
  assert.deepStrictEqual(sortIds({ sortBy: 'create', sortOrder: 'desc' }), [
    'n-pin-2', 'n-pin', 'n-old-upd-new-cre', 'n-mid', 'n-new-upd-old-cre',
  ]);
  assert.deepStrictEqual(sortIds({ sortBy: 'create', sortOrder: 'asc' }), [
    'n-pin-2', 'n-pin', 'n-new-upd-old-cre', 'n-mid', 'n-old-upd-new-cre',
  ]);

  // 3. HTTP /api/app/prefs end-to-end persistence
  const app = createAppServer({
    callbackPort: 0,
    appPrefsPath: prefsPath,
    savedDevicesPath: path.join(tmpDir, 'saved.json'),
  });
  const port = await listenWithRetry(app.server, 0);
  const reqJson = (method, reqPath, bodyObj = null) => new Promise((resolve, reject) => {
    const body = bodyObj !== null ? JSON.stringify(bodyObj) : null;
    const r = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    r.on('error', reject);
    if (body) r.end(body);
    else r.end();
  });

  try {
    const upd = await reqJson('POST', '/api/app/prefs', { noteFontSize: 20, noteSortBy: 'create', noteSortOrder: 'asc' });
    assert.strictEqual(upd.statusCode, 200);
    assert.strictEqual(upd.data.prefs.noteFontSize, 20);
    assert.strictEqual(upd.data.prefs.noteSortBy, 'create');
    assert.strictEqual(upd.data.prefs.noteSortOrder, 'asc');

    const getRes = await reqJson('GET', '/api/app/prefs');
    assert.strictEqual(getRes.statusCode, 200);
    assert.strictEqual(getRes.data.prefs.noteFontSize, 20);
    assert.strictEqual(getRes.data.prefs.noteSortBy, 'create');
    assert.strictEqual(getRes.data.prefs.noteSortOrder, 'asc');

    const clamped = await reqJson('POST', '/api/app/prefs', { noteFontSize: 100 });
    assert.strictEqual(clamped.data.prefs.noteFontSize, 28);
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 4. public/index.html structure, serialization guards & pure helper behavior
  const indexHtml = readFrontendBundle();
  for (const needle of [
    '--note-font-size: 15px;',
    'id="noteSortSelect"',
    'id="btnNoteSortOrder"',
    'id="btnNoteFindReplace"',
    'id="noteFindBar"',
    'id="noteFindInput"',
    'id="noteFindCount"',
    'id="btnNoteFindCase"',
    'id="noteReplaceInput"',
    'id="btnNoteReplaceOne"',
    'id="btnNoteReplaceAll"',
    'id="noteStatusBar"',
    'id="noteWordCountTotal"',
    'id="noteWordCountDetail"',
    'id="btnNoteFontSizeHint"',
    'data-settings-open="notes"',
    'data-settings-cat="notes"',
    'id="noteFontSizeRange"',
    'id="noteFontSizePreview"',
    'id="settingsNoteSortBySelect"',
    'id="settingsNoteSortDesc"',
    'id="settingsNoteSortAsc"',
    'mark[data-vnote-find="1"]',
    '[data-vnote-orig-fs]',
    'scaleInlineFontSize: false',
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing required marker: ${needle}`);
  }

  // Pure function extraction via vm
  const vm = require('vm');
  const extractFn = (src, name) => {
    const start = src.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `Could not find ${name}`);
    const sigEnd = src.indexOf(') {', start);
    const open = sigEnd >= 0 ? sigEnd + 2 : src.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') {
        depth -= 1;
        if (depth === 0) return src.slice(start, i + 1);
      }
    }
    throw new Error(`Unclosed ${name}`);
  };
  const ctx = vm.createContext({});
  vm.runInContext(
    [
      extractFn(indexHtml, 'countNoteTextStats'),
      extractFn(indexHtml, 'findLiteralRanges'),
    ].join('\n'),
    ctx
  );

  // Word count checks (CJK + English + whitespace + zero-width chars + empty)
  assert.deepStrictEqual({ ...ctx.countNoteTextStats('') }, { chars: 0, charsWithSpaces: 0 });
  assert.deepStrictEqual({ ...ctx.countNoteTextStats('   \n\t\u200B\uFEFF ') }, { chars: 0, charsWithSpaces: 5 });
  assert.deepStrictEqual({ ...ctx.countNoteTextStats('你好\u200B世界 Hello 123') }, { chars: 12, charsWithSpaces: 14 });

  // Literal find ranges (case-insensitive / sensitive / empty / overlapping / special regex chars)
  const normRanges = (arr) => Array.from(arr, (r) => ({ start: r.start, end: r.end }));
  assert.deepStrictEqual(normRanges(ctx.findLiteralRanges('Hello hello HELLO', 'hello', false)), [
    { start: 0, end: 5 },
    { start: 6, end: 11 },
    { start: 12, end: 17 },
  ]);
  assert.deepStrictEqual(normRanges(ctx.findLiteralRanges('Hello hello HELLO', 'hello', true)), [
    { start: 6, end: 11 },
  ]);
  assert.deepStrictEqual(normRanges(ctx.findLiteralRanges('a.b*c a.b*c', 'a.b*c', true)), [
    { start: 0, end: 5 },
    { start: 6, end: 11 },
  ]);
  assert.deepStrictEqual(normRanges(ctx.findLiteralRanges('aaaa', 'aa', false)), [
    { start: 0, end: 2 },
    { start: 2, end: 4 },
  ]);
  assert.deepStrictEqual(normRanges(ctx.findLiteralRanges('abc', '', false)), []);
}

async function testMirrorScreenPrivacyProtocolAndMenu() {
  const { AppPrefsStore } = require('../../src/app-prefs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-mirror-privacy-test-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');

  // 1. AppPrefsStore default, toggle, persistence & reset
  const store = new AppPrefsStore({ configPath: prefsPath });
  assert.strictEqual(store.get().mirrorScreenPrivacy, false);
  store.update({ mirrorScreenPrivacy: true });
  assert.strictEqual(new AppPrefsStore({ configPath: prefsPath }).get().mirrorScreenPrivacy, true);
  store.update({ mirrorScreenPrivacy: false });
  assert.strictEqual(new AppPrefsStore({ configPath: prefsPath }).get().mirrorScreenPrivacy, false);
  store.update({ mirrorScreenPrivacy: true });
  store.reset();
  assert.strictEqual(store.get().mirrorScreenPrivacy, false);

  // 2. ScreenMirrorManager.buildArgs screenPrivacy arg
  const nativeMirror = new ScreenMirrorManager();
  const snap = { ip: '192.168.1.2', mirrorPort: 10381, mode: 'wifi', deviceInfo: { deviceType: 'phone', mobileDeviceName: 'vivo X' } };
  const argsOff = nativeMirror.buildArgs(snap, { slot: 'phone' });
  const argsOn = nativeMirror.buildArgs(snap, { slot: 'phone', screenPrivacy: true });
  assert.ok(argsOff.includes('screenPrivacy:0'), 'default native mirror args must include screenPrivacy:0');
  assert.ok(argsOn.includes('screenPrivacy:1'), 'enabled native mirror args must include screenPrivacy:1');

  // 3. WebMirrorManager 10381 SCREEN_START + PC_MIRROR_CONFIG + reconfigure + subwindow + ADB guard
  const wm = new WebMirrorManager();
  const sentVideo = [];
  const sentCtrl = [];
  const viewerFrames = [];
  const makeFakeWs = (sentArr) => {
    const { EventEmitter } = require('events');
    const em = new EventEmitter();
    em.readyState = 1;
    em.protocol = 'v1.hc.vivo.com.cn';
    em.send = (msg) => sentArr.push(String(msg));
    em.close = () => {
      em.readyState = 3;
      em.emit('close', { code: 1000, reason: 'closed' });
    };
    return em;
  };
  wm._waitForAuthority = async () => true;
  wm._connectDeviceWsWithFallback = async ({ path: wsPath }) => {
    if (wsPath === '/mirror/screen' || wsPath === '/mirror/app_screens') {
      return { ws: makeFakeWs(sentVideo), scheme: 'ws', url: `ws://mock${wsPath}` };
    }
    return { ws: makeFakeWs(sentCtrl), scheme: 'ws', url: 'ws://mock/mirror/control' };
  };
  const fakeConnector = {
    status: 'connected',
    mode: 'wifi',
    getSnapshot: () => ({ ip: '192.168.1.2', mirrorPort: 10381, token: 'tok', deviceInfo: { deviceType: 'phone', mobileDeviceName: 'vivo X', widthPixels: 1260, heightPixels: 2800 } }),
  };

  await wm.start(fakeConnector, { slot: 'phone', quality: 2, fps: 60, screenPrivacy: true });
  assert.ok(sentVideo.length >= 1 && sentVideo[0].startsWith('SCREEN_START:'));
  const startJson = JSON.parse(sentVideo[0].slice('SCREEN_START:'.length));
  assert.strictEqual(startJson.screenPrivacy, true, 'SCREEN_START must encode screenPrivacy as boolean true');
  assert.strictEqual(wm.getStatus().slots.phone.screenPrivacy, true);

  const sess = wm.sessions.get('phone');
  sess.sessionId = 42;
  sess.viewers.add({
    destroyed: false,
    writable: true,
    write: (buf) => viewerFrames.push(buf),
    end: () => {},
  });

  // Toggle off via setScreenPrivacy -> sends exact PC_MIRROR_CONFIG string boolean
  await wm.setScreenPrivacy('phone', false);
  assert.strictEqual(sentCtrl[0], 'PC_MIRROR_CONFIG:{"screenPrivacy":"false","sessionId":42}');
  assert.strictEqual(wm.getStatus().slots.phone.screenPrivacy, false);
  assert.ok(viewerFrames.some((b) => b.toString('utf8').includes('"screenPrivacy":false')));

  // Toggle on via setScreenPrivacy
  await wm.setScreenPrivacy('phone', true);
  assert.strictEqual(sentCtrl[1], 'PC_MIRROR_CONFIG:{"screenPrivacy":"true","sessionId":42}');
  assert.strictEqual(wm.getStatus().slots.phone.screenPrivacy, true);

  // sendControl direct protocol check
  assert.strictEqual(wm.sendControl('phone', { type: 'screen_privacy', enabled: false }), true);
  assert.strictEqual(sentCtrl[2], 'PC_MIRROR_CONFIG:{"screenPrivacy":"false","sessionId":42}');
  assert.strictEqual(wm.sessions.get('phone').screenPrivacy, false);

  // Reconfigure preserves screenPrivacy state on 10381 reconnect
  await wm.setScreenPrivacy('phone', true);
  sentVideo.length = 0;
  await wm.reconfigure('phone', { quality: 3, fps: 60 });
  const reconJson = JSON.parse(sentVideo[0].slice('SCREEN_START:'.length));
  assert.strictEqual(reconJson.screenPrivacy, true, 'reconfigure must preserve screenPrivacy');

  // openSubWindow inherits parent screenPrivacy
  sentVideo.length = 0;
  await wm.openSubWindow('phone', { packageName: 'com.example.app', appName: '示例' });
  const subJson = JSON.parse(sentVideo[0].slice('SCREEN_START:'.length));
  assert.strictEqual(subJson.screenPrivacy, true, '10381 subwindow must inherit parent screenPrivacy');
  wm.stop('all');

  // ADB session rejects setScreenPrivacy with clear Chinese error
  wm.sessions.set('phone', { slot: 'phone', running: true, source: 'adb', screenPrivacy: false, viewers: new Set() });
  await assert.rejects(
    () => wm.setScreenPrivacy('phone', true),
    /ADB 投屏通道.*WebCodecs \(10381\)/
  );
  wm.sessions.delete('phone');

  // 4. HTTP /api/mirror/screen-privacy & /api/app/prefs end-to-end
  const app = createAppServer({
    callbackPort: 0,
    appPrefsPath: prefsPath,
    savedDevicesPath: path.join(tmpDir, 'saved.json'),
  });
  const port = await listenWithRetry(app.server, 0);
  const reqJson = (method, reqPath, bodyObj = null) => new Promise((resolve, reject) => {
    const body = bodyObj !== null ? JSON.stringify(bodyObj) : null;
    const r = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    r.on('error', reject);
    if (body) r.end(body);
    else r.end();
  });

  try {
    const ctrlSent = [];
    app.webMirror.sessions.set('phone', {
      slot: 'phone',
      running: true,
      source: '10381',
      quality: 2,
      targetFps: 60,
      sessionId: 7,
      screenOff: false,
      screenOffMode: '',
      screenPrivacy: false,
      audioOutput: 'phone',
      deviceName: 'vivo X',
      width: 1260,
      height: 2800,
      codec: 'avc1.42e01f',
      controlWs: makeFakeWs(ctrlSent),
      viewers: new Set(),
    });
    const resOn = await reqJson('POST', '/api/mirror/screen-privacy', { slot: 'phone', enabled: true });
    assert.strictEqual(resOn.statusCode, 200);
    assert.strictEqual(resOn.data.ok, true);
    assert.strictEqual(resOn.data.screenPrivacy, true);
    assert.strictEqual(ctrlSent[0], 'PC_MIRROR_CONFIG:{"screenPrivacy":"true","sessionId":7}');
    assert.strictEqual(new AppPrefsStore({ configPath: prefsPath }).get().mirrorScreenPrivacy, true);

    const resOff = await reqJson('POST', '/api/mirror/screen-privacy', { slot: 'phone', enabled: false });
    assert.strictEqual(resOff.statusCode, 200);
    assert.strictEqual(resOff.data.screenPrivacy, false);
    assert.strictEqual(ctrlSent[1], 'PC_MIRROR_CONFIG:{"screenPrivacy":"false","sessionId":7}');
    assert.strictEqual(new AppPrefsStore({ configPath: prefsPath }).get().mirrorScreenPrivacy, false);
    app.webMirror.sessions.delete('phone');
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. public/mirror.html & public/index.html structure guards
  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'mirror.html'), 'utf8');
  const menuStart = mirrorHtml.indexOf('id="moreMenu"');
  const menuEnd = mirrorHtml.indexOf('id="mirrorWinCtls"');
  assert.ok(menuStart > 0 && menuEnd > menuStart, 'moreMenu block must exist in mirror.html');
  const menuHtml = mirrorHtml.slice(menuStart, menuEnd);
  for (const needle of [
    'id="screenPrivacyRow"',
    'id="screenPrivacyCheck"',
    'id="screenPrivacyHint"',
    'onScreenPrivacyChange()',
    '隐藏通知/来电/状态栏',
  ]) {
    assert.ok(menuHtml.includes(needle), `mirror.html #moreMenu missing ${needle}`);
  }
  assert.ok(mirrorHtml.includes('/api/mirror/screen-privacy'));
  assert.ok(mirrorHtml.includes('function syncScreenPrivacyUi()'));

  const indexHtml = readFrontendBundle();
  assert.ok(indexHtml.includes('mirrorScreenPrivacy'));
  assert.ok(indexHtml.includes('vivo_mirror_screen_privacy'));
}

async function testVirtualDriveLabelCloudTrafficAndCloudRecorderAudio() {
  const { WebDavDriveManager, sanitizeDriveLabel, buildMountPoints2Key } = require('../../src/webdav-drive');
  const { CloudConnectManager } = require('../../src/cloud-connect');
  const { VivoRecorderManager, inferRecorderAudioMime, assertAllowedRecorderDomain } = require('../../src/vivo-recorder');
  const { VivoAccountManager } = require('../../src/vivo-account');
  const proto = require('../../src/cloud-proto');

  // 1. Virtual drive label sanitization, MountPoints2 reg write & cleanup on unmount
  assert.strictEqual(sanitizeDriveLabel('vivo X200: Pro/Test*?', 'fallback'), 'vivo X200 Pro Test');
  assert.strictEqual(sanitizeDriveLabel('   /\\:*?   ', 'vivo 手机'), 'vivo 手机');
  assert.strictEqual(
    buildMountPoints2Key(51234, 'phone'),
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\MountPoints2\\##127.0.0.1@51234#DavWWWRoot#phone'
  );

  const labelExecs = [];
  const labelDav = new WebDavDriveManager({
    connectors: {
      phone: {
        status: 'connected',
        mode: 'lan',
        deviceInfo: { innerRoot: '/storage/emulated/0', mobileDeviceName: 'vivo X300 Pro' },
      },
    },
    cloudManager: {
      peers: new Map([
        ['CLOUD-PAD-1', { cloudDeviceId: 'CLOUD-PAD-1', deviceName: 'iQOO Pad5 Pro', deviceType: 'pad', status: 'connected' }],
      ]),
      resolveCloudPeer(id) { return this.peers.get(id) || null; },
    },
    execCmdFn: async (cmd, args) => {
      labelExecs.push({ cmd, args });
      return { ok: true, code: 0, stdout: 'The command completed successfully.', stderr: '' };
    },
  });
  try {
    const mPhone = await labelDav.mount('phone', { driveLetter: 'V:', allowElevation: true });
    assert.strictEqual(mPhone.slots.phone.driveLabel, 'vivo X300 Pro');
    assert.strictEqual(mPhone.slots.phone._mountLabelRegKey, undefined, 'internal reg key must not leak in getStatus()');
    const regAddPhone = labelExecs.find((e) => e.cmd === 'reg.exe' && e.args[0] === 'add');
    if (process.platform === 'win32') {
      assert.ok(regAddPhone, 'win32 mount must write _LabelFromReg via reg.exe add');
      assert.strictEqual(regAddPhone.args[1], buildMountPoints2Key(labelDav.port, 'phone'));
      assert.strictEqual(regAddPhone.args[3], '_LabelFromReg');
      assert.strictEqual(regAddPhone.args[7], 'vivo X300 Pro');
    }

    const mPad = await labelDav.mount('pad', { driveLetter: 'W:', cloudDeviceId: 'CLOUD-PAD-1', allowElevation: true });
    assert.strictEqual(mPad.slots.pad.driveLabel, 'iQOO Pad5 Pro');

    await labelDav.unmount('phone');
    assert.strictEqual(labelDav.getStatus().slots.phone.driveLabel, '');
    if (process.platform === 'win32') {
      const regDelPhone = labelExecs.find((e) => e.cmd === 'reg.exe' && e.args[0] === 'delete' && e.args[1] === buildMountPoints2Key(labelDav.port, 'phone'));
      assert.ok(regDelPhone, 'win32 unmount must delete temporary MountPoints2 key');
    }
  } finally {
    await labelDav.stopAll();
  }

  // 2. Cloud cross-network transfer completion reports used & remaining traffic quota
  const filePayload = Buffer.from('CROSS_NETWORK_PAYLOAD_1234567890', 'utf8');
  const mockForwardSrv = http.createServer((req, res) => {
    if (req.url && req.url.startsWith('/forward?')) {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': filePayload.length,
      });
      res.end(filePayload);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const fwPort = await listenWithRetry(mockForwardSrv, 0);
  const cloudMgr = new CloudConnectManager({
    wsUrl: `ws://127.0.0.1:${fwPort}/trans/v2/ws`,
    accountManager: {
      getRawAccount: () => ({ openId: 'OID_TF', token: 'TOK_TF', loggedIn: true }),
    },
    pcDeviceId: 'PC-TF-1',
    proxyResolver: () => '',
  });
  cloudMgr.peers.set('DEV-TF-1', {
    cloudDeviceId: 'DEV-TF-1',
    deviceName: 'vivo X200 Ultra',
    deviceType: 'phone',
    status: 'connected',
  });
  cloudMgr._wsState = 'connected';
  let queryTrafficCalls = 0;
  cloudMgr._ws = {
    readyState: 1,
    send: (frame) => {
      const base = proto.decodeMessageBase(frame);
      if (base.type === proto.MessageType.QUERY_TRAFFIC_REQUEST) {
        queryTrafficCalls += 1;
        setImmediate(() => {
          const w = cloudMgr._trafficWaiters.shift();
          if (w) {
            clearTimeout(w.timer);
            cloudMgr.traffic = {
              module: 'vdfs',
              used: 2048,
              total: 10240,
              fileTotal: 5120,
              updatedAt: Date.now(),
            };
            w.resolve(cloudMgr.traffic);
          }
        });
      }
    },
  };
  let localRecvSrv = null;
  try {
    const transferDonePromise = new Promise((resolve) => {
      cloudMgr.once('transfer-complete', resolve);
    });
    localRecvSrv = http.createServer((_req, res) => {
      cloudMgr.streamForwardFile('DEV-TF-1', '/storage/emulated/0/Docs/report.pdf', res, { inline: false });
    });
    const lrPort = await listenWithRetry(localRecvSrv, 0);
    const dlBuf = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${lrPort}/dl`, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => resolve(Buffer.concat(chunks)));
      }).on('error', reject);
    });
    assert.ok(dlBuf.equals(filePayload));
    const evt = await transferDonePromise;
    assert.strictEqual(queryTrafficCalls, 1, 'streamForwardFile must refresh traffic quota after transfer finishes');
    assert.strictEqual(evt.fileName, 'report.pdf');
    assert.strictEqual(evt.bytes, filePayload.length);
    assert.strictEqual(evt.used, 2048);
    assert.strictEqual(evt.total, 10240);
    assert.strictEqual(evt.remaining, 8192);
    assert.strictEqual(evt.hasTraffic, true);
    assert.strictEqual(cloudMgr.getStatus().traffic.remaining, 8192);
    assert.strictEqual(cloudMgr.getStatus().lastTransfer.fileName, 'report.pdf');
    assert.strictEqual(cloudMgr.getStatus().lastTransfer.remaining, 8192);
  } finally {
    if (localRecvSrv) {
      if (typeof localRecvSrv.closeAllConnections === 'function') localRecvSrv.closeAllConnections();
      await new Promise((r) => localRecvSrv.close(r));
    }
    if (typeof mockForwardSrv.closeAllConnections === 'function') mockForwardSrv.closeAllConnections();
    await new Promise((r) => mockForwardSrv.close(r));
  }

  // 3. Cloud Recorder audio playback & download (fileDomain.do + getStsToken tokenType=2 + Range + 401 refresh)
  assert.strictEqual(inferRecorderAudioMime('meeting.flac', 'application/octet-stream'), 'audio/flac');
  assert.strictEqual(inferRecorderAudioMime('call.mp3', ''), 'audio/mpeg');
  assert.throws(() => assertAllowedRecorderDomain('https://evil.example.com', 'https://psuite.vivo.com.cn'), /不支持/);
  assert.strictEqual(assertAllowedRecorderDomain('https://yun-cdn.vivo.com.cn/foo', 'https://psuite.vivo.com.cn'), 'https://yun-cdn.vivo.com.cn');

  const audioBytes = Buffer.from('0123456789ABCDEF_AUDIO_CONTENT_END', 'utf8');
  let stsIssued = 0;
  let stsSawCookie = false;
  let domainCalls = 0;
  const seenAudioTokens = [];
  const mockRecSrv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'POST' && u.pathname === '/vclouddisk/api/suite/web/meta/fileDomain.do') {
      domainCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        code: 0,
        data: { fileDomain: [{ metaId: 'META_REC_1', domain: `http://127.0.0.1:${mockRecPort}` }] },
      }));
      return;
    }
    if (req.method === 'POST' && u.pathname === '/vclouddisk/api/suite/web/meta/getStsToken.do') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        assert.strictEqual(body.tokenType, 2, 'cloud recorder STS request must pass tokenType: 2');
        if (req.headers.cookie) stsSawCookie = true;
        stsIssued += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          data: { stsToken: `STS_REC_${stsIssued}`, stsRemaining: 600000 },
        }));
      });
      return;
    }
    if (req.method === 'GET' && u.pathname === '/api/file/webdisk/download.do') {
      assert.strictEqual(u.searchParams.get('asMedia'), 'true');
      const tok = String(req.headers['x-yun-ststoken'] || '');
      seenAudioTokens.push(tok);
      assert.strictEqual(req.headers['x-yun-openid'], 'OID_REC_PLAY');
      assert.strictEqual(req.headers['x-yun-metaid'], 'META_REC_1');
      if (tok === 'STS_REC_1') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 401 }));
        return;
      }
      const range = String(req.headers.range || '');
      if (range === 'bytes=0-9') {
        const slice = audioBytes.subarray(0, 10);
        res.writeHead(206, {
          'Content-Type': 'application/octet-stream',
          'Content-Range': `bytes 0-9/${audioBytes.length}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': slice.length,
        });
        res.end(slice);
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Content-Length': audioBytes.length,
      });
      res.end(audioBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const mockRecPort = await listenWithRetry(mockRecSrv, 0);

  const tmpRecDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-rec-audio-test-'));
  const recAcc = new VivoAccountManager({ storePath: path.join(tmpRecDir, 'acct.json') });
  recAcc.account = { openId: 'OID_REC_PLAY', token: 'TOK_REC_PLAY', userId: 'UID_REC_PLAY', loggedIn: true };
  recAcc.buildCookieHeader = () => 'cloudChecksum=null';

  const recMgr = new VivoRecorderManager({
    gatewayOrigin: `http://127.0.0.1:${mockRecPort}`,
    accountManager: recAcc,
  });
  const norm = recMgr._normalizeCloudItem({
    guid: 'g1',
    localId: 'l1',
    metaList: [{ metaId: 'META_REC_1', file_name: '会议录音.m4a' }],
    moduleData: JSON.stringify({ mAudioBean: { mTitle: '会议录音', mSize: audioBytes.length, mDateModified: 1765340000 } }),
  });
  assert.strictEqual(norm.metaId, 'META_REC_1');
  assert.ok(norm.streamUrl.includes('/api/recorder/cloud-audio?') && norm.streamUrl.includes('inline=1'));
  assert.ok(norm.downloadUrl.includes('/api/recorder/cloud-audio?') && norm.downloadUrl.includes('inline=0'));

  const app = createAppServer({
    callbackPort: 0,
    accountManager: recAcc,
    recorderManager: recMgr,
  });
  const appPort = await listenWithRetry(app.server, 0);
  const httpGetRaw = (urlPath, headers = {}) => new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port: appPort, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });

  try {
    // Inline playback with Range triggers 401 refresh & returns 206 partial audio
    const rPlay = await httpGetRaw(norm.streamUrl, { Range: 'bytes=0-9' });
    assert.strictEqual(rPlay.status, 206);
    assert.strictEqual(rPlay.headers['content-type'], 'audio/mp4');
    assert.strictEqual(rPlay.headers['content-range'], `bytes 0-9/${audioBytes.length}`);
    assert.strictEqual(rPlay.headers['content-disposition'], undefined);
    assert.ok(rPlay.body.equals(audioBytes.subarray(0, 10)));
    assert.strictEqual(stsSawCookie, false, 'getStsToken must not send Cookie header');
    assert.strictEqual(domainCalls, 1);
    assert.deepStrictEqual(seenAudioTokens, ['STS_REC_1', 'STS_REC_2']);

    // Attachment download reuses cached domain & refreshed STS token
    const rDl = await httpGetRaw(norm.downloadUrl);
    assert.strictEqual(rDl.status, 200);
    assert.ok(String(rDl.headers['content-disposition'] || '').startsWith('attachment;'));
    assert.ok(rDl.body.equals(audioBytes));
    assert.strictEqual(domainCalls, 1, 'domain should be cached after first resolve');

    // UI markers check
    const indexHtml = readFrontendBundle();
    assert.ok(indexHtml.includes("es.addEventListener('cloud-transfer-complete'"));
    assert.ok(indexHtml.includes('driveSlot.driveLabel'));
    assert.ok(indexHtml.includes('正在下载云端录音：'));
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    if (typeof mockRecSrv.closeAllConnections === 'function') mockRecSrv.closeAllConnections();
    await new Promise((r) => mockRecSrv.close(r));
    fs.rmSync(tmpRecDir, { recursive: true, force: true });
  }
}

async function testMirrorSettingsShortcutsAndDataDirStorage() {
  const { AppPrefsStore } = require('../../src/app-prefs');
  const {
    DataDirManager,
    resolveDefaultInstallDataDir,
    POINTER_FILE_NAME,
  } = require('../../src/data-dir');

  // 1. AppPrefsStore defaults, valid updates, and invalid value rejection
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-mirror-datadir-test-'));
  const bootstrapDir = path.join(tmpDir, 'bootstrap');
  const installDir = path.join(tmpDir, 'install-data');
  const customDir = path.join(tmpDir, 'custom-data');
  fs.mkdirSync(bootstrapDir, { recursive: true });
  // Seed legacy data in bootstrapDir to verify first-run non-destructive migration to installDir
  fs.writeFileSync(path.join(bootstrapDir, 'app-prefs.json'), JSON.stringify({ closeBehavior: 'minimize' }), 'utf8');
  fs.writeFileSync(path.join(bootstrapDir, 'account.json'), JSON.stringify({ openId: 'OID_MIG' }), 'utf8');
  fs.mkdirSync(path.join(bootstrapDir, 'wallpapers'), { recursive: true });
  fs.writeFileSync(path.join(bootstrapDir, 'wallpapers', 'bg.png'), 'IMG_BYTES', 'utf8');

  let app = null;
  try {
    const prefsStore = new AppPrefsStore({ configPath: path.join(tmpDir, 'prefs-unit.json') });
    const d0 = prefsStore.get();
    assert.strictEqual(d0.autoMirrorOnConnect, false);
    assert.strictEqual(d0.defaultMirrorEngine, 'web');
    assert.strictEqual(d0.defaultMirrorQuality, 2);

    const d1 = prefsStore.update({
      autoMirrorOnConnect: true,
      defaultMirrorEngine: 'adb',
      defaultMirrorQuality: 3,
    });
    assert.strictEqual(d1.autoMirrorOnConnect, true);
    assert.strictEqual(d1.defaultMirrorEngine, 'adb');
    assert.strictEqual(d1.defaultMirrorQuality, 3);

    const dBad = prefsStore.update({
      defaultMirrorEngine: 'invalid-engine',
      defaultMirrorQuality: 99,
    });
    assert.strictEqual(dBad.defaultMirrorEngine, 'adb');
    assert.strictEqual(dBad.defaultMirrorQuality, 3);

    // 2. DataDirManager default resolution & migration
    assert.strictEqual(
      resolveDefaultInstallDataDir({ isPackaged: true, execPath: 'C:\\Apps\\vivo\\vivo-connect.exe' }),
      path.join('C:\\Apps\\vivo', 'data'),
    );
    const mgr = new DataDirManager({
      bootstrapDir,
      defaultInstallDir: installDir,
      fallbackDir: bootstrapDir,
    });
    const st0 = mgr.resolveAtStartup();
    assert.strictEqual(st0.source, 'install-dir');
    assert.strictEqual(path.resolve(st0.activeDir), path.resolve(installDir));
    assert.strictEqual(st0.needsRestart, false);
    // Legacy data migrated non-destructively into installDir
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(installDir, 'app-prefs.json'), 'utf8')).closeBehavior, 'minimize');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(installDir, 'account.json'), 'utf8')).openId, 'OID_MIG');
    assert.strictEqual(fs.readFileSync(path.join(installDir, 'wallpapers', 'bg.png'), 'utf8'), 'IMG_BYTES');

    // Create cache files under activeDir before migrating to customDir
    const paths0 = mgr.getPaths();
    fs.mkdirSync(paths0.openCacheDir, { recursive: true });
    fs.writeFileSync(path.join(paths0.openCacheDir, 'sample.txt'), 'CACHE_OK', 'utf8');
    fs.mkdirSync(paths0.dragOutRoot, { recursive: true });
    fs.writeFileSync(path.join(paths0.dragOutRoot, 'drag.txt'), 'DRAG_OK', 'utf8');

    // 3. HTTP API for /api/app/data-dir
    app = createAppServer({
      callbackPort: 0,
      dataDirManager: mgr,
      appPrefsPath: paths0.appPrefsPath,
      dragOutRoot: paths0.dragOutRoot,
      openCacheDir: paths0.openCacheDir,
      savedDevicesPath: paths0.savedDevicesPath,
    });
    const port = await listenWithRetry(app.server, 0);
    const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        });
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });

    const g0 = await reqJson('GET', '/api/app/data-dir');
    assert.strictEqual(g0.status, 200);
    assert.strictEqual(g0.data.source, 'install-dir');
    assert.strictEqual(path.resolve(g0.data.activeDir), path.resolve(installDir));

    // Reject relative path without changing pointer
    const badRes = await reqJson('POST', '/api/app/data-dir', { dirPath: 'relative/path' });
    assert.strictEqual(badRes.status, 400);
    assert.strictEqual(badRes.data.ok, false);
    assert.strictEqual(fs.existsSync(path.join(bootstrapDir, POINTER_FILE_NAME)), false);

    // Move to customDir with migration
    const setRes = await reqJson('POST', '/api/app/data-dir', { dirPath: customDir, migrate: true });
    assert.strictEqual(setRes.status, 200);
    assert.strictEqual(setRes.data.ok, true);
    assert.strictEqual(setRes.data.needsRestart, true);
    assert.strictEqual(path.resolve(setRes.data.customDir), path.resolve(customDir));
    assert.strictEqual(path.resolve(setRes.data.pendingDir), path.resolve(customDir));
    assert.strictEqual(fs.readFileSync(path.join(customDir, 'cache', 'open', 'sample.txt'), 'utf8'), 'CACHE_OK');
    assert.strictEqual(fs.readFileSync(path.join(customDir, 'cache', 'dragout', 'drag.txt'), 'utf8'), 'DRAG_OK');
    assert.strictEqual(fs.readFileSync(path.join(customDir, 'wallpapers', 'bg.png'), 'utf8'), 'IMG_BYTES');

    // Re-instantiating DataDirManager resolves customDir directly
    const mgr2 = new DataDirManager({
      bootstrapDir,
      defaultInstallDir: installDir,
      fallbackDir: bootstrapDir,
    });
    const st2 = mgr2.resolveAtStartup();
    assert.strictEqual(st2.source, 'custom');
    assert.strictEqual(path.resolve(st2.activeDir), path.resolve(customDir));
    assert.strictEqual(st2.needsRestart, false);

    // Reset to default install dir
    const resetRes = mgr2.setCustomDir('', { migrate: true });
    assert.strictEqual(resetRes.ok, true);
    assert.strictEqual(resetRes.customDir, '');
    assert.strictEqual(path.resolve(resetRes.pendingDir), path.resolve(installDir));
    assert.strictEqual(resetRes.needsRestart, true);

    // 4. Electron IPC & shortcut guards
    const rootDir = path.resolve(__dirname, '..', '..');
    const mirrorHtml = fs.readFileSync(path.join(rootDir, 'public', 'mirror.html'), 'utf8');
    const mirrorPreload = fs.readFileSync(path.join(rootDir, 'electron', 'mirror-preload.js'), 'utf8');
    const mainPreload = fs.readFileSync(path.join(rootDir, 'electron', 'main-preload.js'), 'utf8');
    const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
    const indexHtml = readFrontendBundle();

    assert.ok(mirrorPreload.includes("toggleFullscreen: () => ipcRenderer.send('win-ctl', 'toggle-fullscreen')"));
    assert.ok(mainPreload.includes("selectDirectory: (opts) => ipcRenderer.invoke('win-select-directory'"));
    assert.ok(mainJs.includes("action === 'toggle-fullscreen'"));
    assert.ok(mainJs.includes("win.setFullScreen(!win.isFullScreen())"));
    assert.ok(mainJs.includes("ipcMain.handle('win-select-directory'"));
    assert.ok(mainJs.includes('win.removeMenu()'));
    assert.ok(mainJs.includes('DataDirManager'));

    // Mirror shortcuts behavioral checks
    assert.ok(mirrorHtml.includes("key === 'F11'"));
    assert.ok(mirrorHtml.includes('toggleMirrorFullscreen()'));
    assert.ok(mirrorHtml.includes("key === 'F4'"));
    assert.ok(mirrorHtml.includes('closeMirrorWindowShortcut()'));
    assert.ok(mirrorHtml.includes("lk === 'h'") && mirrorHtml.includes('tapKey(3)'));
    assert.ok(mirrorHtml.includes("lk === 'm'") && mirrorHtml.includes('tapKey(187)'));
    assert.ok(mirrorHtml.includes("key === 'Escape'") && mirrorHtml.includes('tapKey(4)'));
    assert.ok(mirrorHtml.includes("lk === 's'") && mirrorHtml.includes('takePhoneScreenshot()'));
    assert.ok(mirrorHtml.includes("lk === 'a'") && mirrorHtml.includes('takePcScreenshot()'));
    assert.ok(mirrorHtml.includes("key === 'ArrowUp'") && mirrorHtml.includes('tapKey(24)'));
    assert.ok(mirrorHtml.includes("key === 'ArrowDown'") && mirrorHtml.includes('tapKey(25)'));
    assert.ok(mirrorHtml.includes('a: 29, c: 31, x: 52, z: 54'));
    assert.ok(mirrorHtml.includes('sendCtrlComboKey(50)'));

    // Settings UI & auto-mirror guards
    assert.ok(indexHtml.includes('id="autoMirrorOnConnectCheck"'));
    assert.ok(indexHtml.includes('id="defaultMirrorEngineSelect"'));
    assert.ok(indexHtml.includes('id="defaultMirrorQualitySelect"'));
    assert.ok(indexHtml.includes('id="mirrorShortcutsInfo"'));
    assert.ok(indexHtml.includes('function maybeAutoMirrorOnConnect('));
    assert.ok(indexHtml.includes('id="dataDirInput"'));
    assert.ok(indexHtml.includes('async function saveDataDir()'));
    assert.ok(indexHtml.includes('async function resetDataDir()'));
    assert.ok(!indexHtml.includes('id="mirrorAudioSelect"'));
  } finally {
    if (app) {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testCalendarTimezoneRemindersAiClearAndHomeCleanup() {
  const { AppPrefsStore } = require('../../src/app-prefs');
  const { CalendarReminderScheduler, formatTimeInTimeZone } = require('../../src/calendar-reminder');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-cal-tz-ai-clear-test-'));
  let app = null;
  try {
    // 1. AppPrefsStore calendar timezone & reminder prefs validation
    const store = new AppPrefsStore({ configPath: path.join(tmpDir, 'prefs.json') });
    const d0 = store.get();
    assert.strictEqual(d0.calendarTimezone, 'auto');
    assert.strictEqual(d0.calendarNotifyEnabled, true);
    assert.strictEqual(d0.calendarNotifyLeadMinutes, 15);

    const d1 = store.update({
      calendarTimezone: 'Asia/Tokyo',
      calendarNotifyEnabled: false,
      calendarNotifyLeadMinutes: 30,
    });
    assert.strictEqual(d1.calendarTimezone, 'Asia/Tokyo');
    assert.strictEqual(d1.calendarNotifyEnabled, false);
    assert.strictEqual(d1.calendarNotifyLeadMinutes, 30);

    const dBad = store.update({
      calendarTimezone: 'Mars/Olympus',
      calendarNotifyLeadMinutes: 17,
    });
    assert.strictEqual(dBad.calendarTimezone, 'Asia/Tokyo');
    assert.strictEqual(dBad.calendarNotifyLeadMinutes, 30);

    // 2. CalendarReminderScheduler behavior
    const sched = new CalendarReminderScheduler({ fireGraceWindowMs: 90000 });
    const baseMs = Date.UTC(2026, 11, 28, 10, 0, 0); // 10:00 UTC = 19:00 Asia/Tokyo
    const events = [
      {
        guid: 'ev-1',
        title: '产品评审会',
        location: '302 会议室',
        dtStart: baseMs + 15 * 60000, // 10:15 UTC = 19:15 Tokyo
        dtEnd: baseMs + 75 * 60000,
        allDay: false,
        hasAlarm: false,
        reminderList: [],
      },
      {
        guid: 'ev-2',
        title: '自定义提前提醒',
        dtStart: baseMs + 10 * 60000,
        dtEnd: baseMs + 40 * 60000,
        allDay: false,
        hasAlarm: true,
        reminderList: [{ minutes: 10, method: 1 }],
      },
      {
        guid: 'ev-daily',
        title: '每日站会',
        dtStart: baseMs - 2 * 86400000 + 15 * 60000,
        dtEnd: baseMs - 2 * 86400000 + 45 * 60000,
        allDay: false,
        rule: 'FREQ=DAILY;INTERVAL=1',
      },
    ];
    // Suppressed when disabled or demoMode
    assert.strictEqual(sched.checkNow({ events, nowMs: baseMs, enabled: false, timezone: 'Asia/Tokyo' }).length, 0);
    assert.strictEqual(sched.checkNow({ events, nowMs: baseMs, demoMode: true, timezone: 'Asia/Tokyo' }).length, 0);

    const alerts = sched.checkNow({ events, nowMs: baseMs, enabled: true, defaultLeadMinutes: 15, timezone: 'Asia/Tokyo' });
    assert.strictEqual(alerts.length, 3);
    const ev1Alert = alerts.find((a) => a.guid === 'ev-1');
    assert.ok(ev1Alert);
    assert.strictEqual(ev1Alert.kind, 'calendar-reminder');
    assert.ok(ev1Alert.title.includes('产品评审会'));
    assert.ok(ev1Alert.body.includes('19:15–20:15'));
    assert.ok(ev1Alert.body.includes('302 会议室'));
    assert.strictEqual(formatTimeInTimeZone(baseMs + 15 * 60000, 'Asia/Tokyo'), '19:15');
    // Deduplication
    assert.strictEqual(sched.checkNow({ events, nowMs: baseMs + 1000, enabled: true, defaultLeadMinutes: 15, timezone: 'Asia/Tokyo' }).length, 0);

    // 3. Server APIs: DELETE /api/ai/sessions & POST /api/calendar/reminder/test
    const notified = [];
    app = createAppServer({
      callbackPort: 0,
      appPrefsPath: path.join(tmpDir, 'srv-prefs.json'),
      aiConfigPath: path.join(tmpDir, 'ai-config.json'),
      onDesktopNotify: (alert) => notified.push(alert),
    });
    app.appPrefs.update({ calendarTimezone: 'Asia/Tokyo' });
    app.aiAssistant.updateConfig({ baseUrl: 'https://example.invalid/v1', apiKey: 'sk-keep-me', model: 'gpt-test' });
    app.aiAssistant.createSession({ title: '旧会话 A' });
    app.aiAssistant.createSession({ title: '旧会话 B' });
    assert.ok(app.aiAssistant.listSessions().length >= 2);

    const port = await listenWithRetry(app.server, 0);
    const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });

    const clearRes = await reqJson('DELETE', '/api/ai/sessions');
    assert.strictEqual(clearRes.status, 200);
    assert.strictEqual(clearRes.data.ok, true);
    assert.ok(clearRes.data.clearedCount >= 2);
    assert.strictEqual(app.aiAssistant.listSessions().length, 1);
    assert.strictEqual(clearRes.data.displayItems.length, 0);
    // API config must be preserved!
    assert.strictEqual(app.aiAssistant.configStore.getRaw().apiKey, 'sk-keep-me');
    assert.strictEqual(app.aiAssistant.configStore.getRaw().model, 'gpt-test');

    const testNotifyRes = await reqJson('POST', '/api/calendar/reminder/test', {});
    assert.strictEqual(testNotifyRes.status, 200);
    assert.strictEqual(testNotifyRes.data.ok, true);
    assert.strictEqual(testNotifyRes.data.nativeNotified, true);
    assert.strictEqual(notified.length, 1);
    assert.strictEqual(notified[0].kind, 'calendar-reminder');
    assert.strictEqual(notified[0].timezone, 'Asia/Tokyo');

    // 4. UI & Electron guards
    const rootDir = path.resolve(__dirname, '..', '..');
    const aiHtml = fs.readFileSync(path.join(rootDir, 'public', 'ai-assistant.html'), 'utf8');
    const indexHtml = readFrontendBundle();
    const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
    const mainPreload = fs.readFileSync(path.join(rootDir, 'electron', 'main-preload.js'), 'utf8');

    assert.ok(aiHtml.includes('id="btnClearAllChats"') && aiHtml.includes('async function clearAllChats()'));
    assert.ok(aiHtml.includes("api('/api/ai/sessions', 'DELETE')"));
    assert.ok(aiHtml.includes('@media (max-width: 460px)'));
    assert.ok(indexHtml.includes('id="calTimezoneSelect"'));
    assert.ok(indexHtml.includes('id="calNotifyEnabledCheck"'));
    assert.ok(indexHtml.includes('id="calNotifyLeadMinutesSelect"'));
    assert.ok(indexHtml.includes('id="btnTestCalNotify"'));
    assert.ok(indexHtml.includes("es.addEventListener('calendar-reminder'"));
    assert.ok(mainJs.includes("alert.kind === 'calendar-reminder'") && mainJs.includes("'app-navigate', 'calendar'"));
    assert.ok(mainPreload.includes("onNavigate: (cb) => ipcRenderer.on('app-navigate'"));
    assert.ok(indexHtml.includes('if (badge)') && indexHtml.includes('if (loginBtn)') && indexHtml.includes('if (logoutBtn)'));
  } finally {
    if (app) {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testFastFiveRoundConnectOnboardingAndDragOutFix() {
  const vm = require('vm');
  const { AppPrefsStore } = require('../../src/app-prefs');
  const { filterAllowedDragOutFiles } = require('../../src/data-dir');
  const { SavedDevicesStore } = require('../../src/device-history');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-5round-ob-drag-test-'));
  let app = null;
  try {
    // 1. Drag-out path allowlist across custom dataDir/cache/dragout + ADB dirs + traversal guard
    const customDragRoot = path.join(tmpDir, 'custom-data', 'cache', 'dragout');
    const legacyDragRoot = path.join(tmpDir, 'legacy-dragout');
    const siblingRoot = path.join(tmpDir, 'custom-data', 'cache', 'dragout2');
    const validFile = path.join(customDragRoot, 'batch1', 'photo.jpg');
    const validDir = path.join(customDragRoot, 'batch2', 'MyFolder');
    const legacyFile = path.join(legacyDragRoot, 'b', 'doc.pdf');
    const siblingFile = path.join(siblingRoot, 'evil.txt');
    const missingFile = path.join(customDragRoot, 'batch1', 'missing.jpg');

    fs.mkdirSync(path.dirname(validFile), { recursive: true });
    fs.writeFileSync(validFile, 'img');
    fs.mkdirSync(validDir, { recursive: true });
    fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
    fs.writeFileSync(legacyFile, 'pdf');
    fs.mkdirSync(path.dirname(siblingFile), { recursive: true });
    fs.writeFileSync(siblingFile, 'evil');

    const testCandidates = [
      validFile,
      validDir,
      legacyFile,
      siblingFile,
      path.join(customDragRoot, '..', 'dragout2', 'evil.txt'),
      missingFile,
    ];
    if (process.platform === 'win32') {
      testCandidates.push(validFile.toLowerCase());
    }
    const allowed = filterAllowedDragOutFiles(testCandidates, [customDragRoot, legacyDragRoot]);
    assert.ok(allowed.includes(path.resolve(validFile)));
    assert.ok(allowed.includes(path.resolve(validDir)));
    assert.ok(allowed.includes(path.resolve(legacyFile)));
    assert.ok(!allowed.includes(path.resolve(siblingFile)));
    assert.ok(!allowed.includes(path.resolve(missingFile)));

    // 2. Onboarding preference default & update
    const prefStore = new AppPrefsStore({ configPath: path.join(tmpDir, 'prefs.json') });
    assert.strictEqual(prefStore.get().onboardingCompleted, false);
    assert.strictEqual(prefStore.update({ onboardingCompleted: true }).onboardingCompleted, true);

    // 3. 5-round zero-delay round-robin in index.html
    const rootDir = path.resolve(__dirname, '..', '..');
    const indexHtml = readFrontendBundle();
    const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
    const vcSrc = fs.readFileSync(path.join(rootDir, 'src', 'vivo-connector.js'), 'utf8');

    assert.ok(mainJs.includes('filterAllowedDragOutFiles(') && mainJs.includes('runtime && runtime.dragOutRoot'));
    assert.ok(vcSrc.includes('isEsMode ? 1'));

    const fnStart = indexHtml.indexOf('async function tryConnectPreconnectTargetOnce(');
    const fnEnd = indexHtml.indexOf('async function scanLanDevices(');
    assert.ok(fnStart > 0 && fnEnd > fnStart);
    const idxCtx = {
      state: { autoConnectSuspended: false },
      isPreconnectTargetConnected: () => false,
      appendLog: () => {},
      connectEs: async () => ({ ok: false, error: 'busy' }),
      Date,
      Set,
      Array,
      Promise,
      setTimeout,
    };
    vm.createContext(idxCtx);
    vm.runInContext(indexHtml.slice(fnStart, fnEnd), idxCtx);
    const rrSeq = [];
    const rrHits = {};
    idxCtx.connectEs = async (_src, id) => {
      rrSeq.push(id);
      rrHits[id] = (rrHits[id] || 0) + 1;
      if (id === 'p-b' && rrHits[id] === 3) return { ok: true, connection: { status: 'connected' } };
      return { ok: false, error: 'busy' };
    };
    const t0 = Date.now();
    const res5 = await idxCtx.autoConnectPreconnectDevices([
      { deviceId: 'p-a', deviceName: 'Phone A', deviceType: 'phone', source: 'es-preconnect' },
      { deviceId: 'p-b', deviceName: 'Phone B', deviceType: 'phone', source: 'es-preconnect' },
    ]);
    const elapsed = Date.now() - t0;
    assert.deepStrictEqual(rrSeq, ['p-a', 'p-b', 'p-a', 'p-b', 'p-a', 'p-b', 'p-a', 'p-a']);
    assert.strictEqual(res5.roundsRun, 5);
    assert.deepStrictEqual(Array.from(res5.failedNames), ['Phone A']);
    assert.ok(elapsed < 500, `5-round zero-delay loop should finish immediately, took ${elapsed}ms`);

    // 4. Server POST /api/devices/auto-reconnect round-robin 5 rounds
    const savedPath = path.join(tmpDir, 'saved-devices.json');
    const savedStore = new SavedDevicesStore({ configPath: savedPath });
    savedStore.recordConnected({ status: 'connected', mode: 'adb', ip: '192.168.1.21', deviceType: 'phone', serial: '192.168.1.21:5555', deviceInfo: { mobileDeviceName: 'Dev1', hardwareId: 'HW-1', brand: 'xiaomi', pcsuiteInstalled: false } });
    savedStore.recordConnected({ status: 'connected', mode: 'adb', ip: '192.168.1.22', deviceType: 'pad', serial: '192.168.1.22:5555', deviceInfo: { mobileDeviceName: 'Dev2', hardwareId: 'HW-2', brand: 'oppo', pcsuiteInstalled: false } });

    const calls = [];
    app = createAppServer({
      callbackPort: 0,
      savedDevicesPath: savedPath,
      appPrefsPath: path.join(tmpDir, 'srv-prefs.json'),
    });
    app.adbManager.listDevices = async () => [];
    app.adbManager.findMdnsWirelessEndpoints = async () => {
      calls.push('scan');
      throw new Error('offline');
    };
    const port = await listenWithRetry(app.server, 0);
    const arRes = await new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: '/api/devices/auto-reconnect', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 2 } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      req.on('error', reject);
      req.write('{}');
      req.end();
    });
    assert.strictEqual(arRes.status, 200);
    assert.strictEqual(arRes.data.roundsRun, 5);
    assert.strictEqual(arRes.data.results.length, 2);

    // 5. Onboarding UI & About test button guards
    assert.ok(indexHtml.includes('id="onboardingModal"'));
    assert.ok(indexHtml.includes('id="btnTestOnboarding"'));
    assert.ok(indexHtml.includes('id="btnOnboardingSkip"'));
    assert.ok(indexHtml.includes('id="obThemeDark"') && indexHtml.includes('id="obThemeLight"'));
    assert.ok(indexHtml.includes('id="obAutoLaunchCheck"') && indexHtml.includes('id="obAutoLaunchMinCheck"'));
    assert.ok(indexHtml.includes('id="obCloseExit"') && indexHtml.includes('id="obCloseMinimize"'));
    assert.ok(indexHtml.includes('游客模式 · 点击登录'));
    assert.ok(indexHtml.includes('data-ob-dot="4"') && indexHtml.includes('data-ob-pane="4"'));
    assert.ok(indexHtml.includes('id="btnOnboardingLogin"') && indexHtml.includes('function triggerOnboardingAccountLogin('));
    assert.ok(indexHtml.includes('无线调试') && indexHtml.includes('连接中心'));
    assert.ok(indexHtml.includes('function openOnboardingTutorial('));
    assert.ok(indexHtml.includes('button.ob-choice-card, .ob-choice-card'));
    const obChoiceBlockMatch = indexHtml.match(/button\.ob-choice-card,\s*\.ob-choice-card\s*\{([\s\S]*?)\}/);
    assert.ok(obChoiceBlockMatch, 'expected .ob-choice-card override block');
    assert.ok(obChoiceBlockMatch[1].includes('height: auto;'), '.ob-choice-card must override global button height');
    assert.ok(obChoiceBlockMatch[1].includes('white-space: normal;'), '.ob-choice-card must allow wrapping');
  } finally {
    if (app) {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testStylusAdbParsingMonitorAndUiGuards() {
  const { parseStylusOutput } = require('../../src/adb-manager');
  const { BatteryAlertTracker, buildTrayBatterySummary } = require('../../src/battery-monitor');
  const { createAppServer } = require('../../src/server');
  const indexHtml = readFrontendBundle();

  // 1. parseStylusOutput: real iQOO Pencil 2s sample
  const parsed = parseStylusOutput([
    'name=iQOO Pencil 2s',
    'addr=47:9B',
    'state=5',
    'has=1',
    'typeId=4113',
    'fw=v1.0.18',
    'minBat=94',
    'bat=94',
    'batInfo=',
    'txEn=0',
  ].join('\n'));
  assert.ok(parsed);
  assert.strictEqual(parsed.name, 'iQOO Pencil 2s');
  assert.strictEqual(parsed.address, '47:9B');
  assert.strictEqual(parsed.connected, true);
  assert.strictEqual(parsed.active, false);
  assert.strictEqual(parsed.attached, true);
  assert.strictEqual(parsed.charging, false);
  assert.strictEqual(parsed.batteryLevel, 94);
  assert.strictEqual(parsed.dailyMinBattery, 94);
  assert.strictEqual(parsed.firmwareVersion, 'v1.0.18');
  assert.strictEqual(parsed.typeId, '4113');

  // 2. Charging state via txEn=1
  const chg = parseStylusOutput('name=vivo Pencil3\nstate=5\nbat=45\ntxEn=1\n');
  assert.ok(chg);
  assert.strictEqual(chg.charging, true);
  assert.strictEqual(chg.batteryLevel, 45);

  // 3. Offline paired stylus
  const off = parseStylusOutput('name=vivo Pencil2\naddr=AA:BB\nstate=0\nhas=0\nbat=null\n');
  assert.ok(off);
  assert.strictEqual(off.connected, false);
  assert.strictEqual(off.attached, false);
  assert.strictEqual(off.batteryLevel, null);

  // 4. Empty / no stylus device returns null
  assert.strictEqual(parseStylusOutput('name=null\naddr=null\nstate=null\nhas=null\nbat=\n'), null);

  // 5. BatteryAlertTracker & buildTrayBatterySummary
  const tracker = new BatteryAlertTracker();
  const lowAlerts = tracker.evaluateDevices([{
    slot: 'pad',
    connected: true,
    deviceType: 'pad',
    deviceName: 'iQOO Pad5 Pro',
    deviceInfo: {
      batteryLevel: 80,
      batteryCharging: false,
      stylus: { name: 'iQOO Pencil 2s', connected: true, batteryLevel: 15, charging: false },
    },
  }], { demoMode: false });
  assert.strictEqual(lowAlerts.length, 1);
  assert.strictEqual(lowAlerts[0].kind, 'stylus-low-battery');
  assert.ok(lowAlerts[0].title.includes('iQOO Pencil 2s'));
  // Hysteresis: still low => no duplicate
  const dupAlerts = tracker.evaluateDevices([{
    slot: 'pad',
    connected: true,
    deviceType: 'pad',
    deviceName: 'iQOO Pad5 Pro',
    deviceInfo: {
      batteryLevel: 80,
      batteryCharging: false,
      stylus: { name: 'iQOO Pencil 2s', connected: true, batteryLevel: 18, charging: false },
    },
  }], { demoMode: false });
  assert.strictEqual(dupAlerts.length, 0);
  // Demo mode tray masking
  const summary = buildTrayBatterySummary({
    devices: [{
      slot: 'pad',
      connected: true,
      deviceType: 'pad',
      deviceName: 'iQOO Pad5 Pro',
      deviceInfo: {
        batteryLevel: 60,
        batteryCharging: false,
        stylus: { name: 'iQOO Pencil 2s', connected: true, batteryLevel: 94, charging: true },
      },
    }],
    demoMode: true,
  });
  assert.ok(summary.lines.includes('演示平板: 60%'));
  assert.ok(summary.lines.includes('手写笔: 94% ⚡'));

  // 6. Server polling fills deviceInfo.stylus, POST /api/adb/stylus/refresh works, and ADB drop clears it
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-stylus-'));
  let app = null;
  try {
    app = createAppServer({
      callbackPort: 0,
      savedDevicesPath: path.join(tmpDir, 'saved-devices.json'),
      appPrefsPath: path.join(tmpDir, 'srv-prefs.json'),
    });
    const padConn = app.registry.get('pad');
    padConn.status = 'connected';
    padConn.mode = 'lan';
    padConn.ip = '192.168.6.240';
    padConn.deviceInfo = { mobileDeviceName: 'iQOO Pad5 Pro', deviceType: 'pad' };

    let adbList = [{
      serial: '192.168.6.240:43423',
      state: 'device',
      transport: 'wireless',
      hardwareId: 'HW_PAD_1',
      deviceType: 'pad',
      model: 'iPA2575',
      marketName: 'iQOO Pad5 Pro',
      brandLabel: 'iQOO',
      ip: '192.168.6.240',
    }];
    let currentStylus = { ...parsed };
    app.adbManager.getBatteryStatus = async () => ({ batteryLevel: 58, batteryCharging: false });
    app.adbManager.getStylusStatus = async () => currentStylus;
    app.applyAdbDevices(adbList);
    await new Promise((r) => setTimeout(r, 80));

    assert.ok(padConn.deviceInfo.stylus);
    assert.strictEqual(padConn.deviceInfo.stylus.name, 'iQOO Pencil 2s');
    assert.strictEqual(padConn.deviceInfo.stylus.batteryLevel, 94);
    assert.strictEqual(padConn.deviceInfo._stylusSource, 'adb');

    // Refresh endpoint picks up updated level
    currentStylus = { ...parsed, batteryLevel: 92, charging: true, txEnabled: true };
    const port = await listenWithRetry(app.server, 0);
    const res = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/api/adb/stylus/refresh',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      }, (resp) => {
        let raw = '';
        resp.on('data', (c) => { raw += c; });
        resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(raw) }));
      });
      req.on('error', reject);
      req.write(JSON.stringify({ slot: 'pad' }));
      req.end();
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.ok, true);
    assert.strictEqual(res.data.connections.pad.deviceInfo.stylus.batteryLevel, 92);
    assert.strictEqual(res.data.connections.pad.deviceInfo.stylus.charging, true);

    // ADB drop clears stylus
    app.applyAdbDevices([]);
    assert.strictEqual(padConn.deviceInfo.stylus, undefined);
    assert.strictEqual(padConn.deviceInfo._stylusSource, undefined);
  } finally {
    if (app) {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 7. UI guards (shown directly inside existing device list, no separate nav section)
  assert.ok(indexHtml.includes('id="navStylusList"'));
  assert.ok(indexHtml.includes('id="i-stylus"'));
  assert.ok(indexHtml.includes('id="stylusDetailModal"'));
  assert.ok(indexHtml.includes('function openStylusDetailModal('));
  assert.ok(indexHtml.includes('function renderNavStylusList('));

  // 8. Touch Glow node preservation: in-place DOM patching for stylus modal grid & sidebar list
  const vm = require('vm');
  const extractFn = (name) => {
    const start = indexHtml.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `Could not find function ${name}`);
    const open = indexHtml.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < indexHtml.length; i += 1) {
      if (indexHtml[i] === '{') depth += 1;
      else if (indexHtml[i] === '}') {
        depth -= 1;
        if (depth === 0) return indexHtml.slice(start, i + 1);
      }
    }
    throw new Error(`Unclosed function ${name}`);
  };
  function makeMockNode(cls = '', attrs = {}) {
    const attrMap = { ...attrs };
    const subMap = {};
    const node = {
      className: cls,
      textContent: '',
      style: {},
      children: [],
      __html: '',
      __innerHtmlWrites: 0,
      classList: {
        contains: (c) => String(node.className || '').split(/\s+/).includes(c),
      },
      getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrMap, k) ? attrMap[k] : null),
      setAttribute: (k, v) => { attrMap[k] = String(v); },
      querySelector: (sel) => subMap[sel] || null,
      _subMap: subMap,
      get innerHTML() { return this.__html; },
      set innerHTML(val) {
        this.__innerHtmlWrites += 1;
        this.__html = String(val);
      },
    };
    return node;
  }
  const elements = {
    navStylusList: makeMockNode(),
    stylusModalName: makeMockNode(),
    stylusModalBadge: makeMockNode('tag'),
    stylusModalPct: makeMockNode(),
    stylusModalSub: makeMockNode(),
    stylusModalBar: makeMockNode(),
    stylusModalGrid: makeMockNode(),
  };
  let mockItems = [{
    slot: 'pad',
    status: 'connected',
    deviceInfo: {
      mobileDeviceName: 'iQOO Pad5 Pro',
      stylus: { ...parsed },
    },
  }];
  const ctx = {
    document: { getElementById: (id) => elements[id] || null },
    isDemoMode: () => false,
    getAllDeviceEntries: () => mockItems,
    escapeHtml: (s) => String(s ?? ''),
    scheduleNavAnimCleanup: () => {},
    prevNavStylusSig: '',
    _stylusModalSlot: 'pad',
    _lastStylusModalSig: '',
  };
  vm.createContext(ctx);
  vm.runInContext(
    `${extractFn('setHtmlIfChanged')}\n${extractFn('getBleStylusState')}\n${extractFn('getConnectedStylusItems')}\n${extractFn('renderNavStylusList')}\n${extractFn('renderStylusDetailModal')}`,
    ctx,
  );
  // First render creates innerHTML once for sidebar and modal grid
  ctx.renderNavStylusList();
  assert.strictEqual(elements.navStylusList.__innerHtmlWrites, 1);
  assert.strictEqual(elements.stylusModalGrid.__innerHtmlWrites, 1);

  // Populate mock child nodes to simulate mounted DOM for in-place patching
  const navBtn = makeMockNode('nav', { 'data-stylus-slot': 'pad', 'data-full-name': 'iQOO Pencil 2s', 'data-tip': '' });
  navBtn._subMap['.grow'] = makeMockNode('grow');
  navBtn._subMap['.nav-meta-pill'] = makeMockNode('nav-meta-pill');
  navBtn._subMap['.nav-dot'] = makeMockNode('nav-dot on');
  elements.navStylusList.children.push(navBtn);

  const infoCells = Array.from({ length: 6 }, () => {
    const cell = makeMockNode('info-cell');
    cell._subMap['.info-k'] = makeMockNode('info-k');
    cell._subMap['.info-v'] = makeMockNode('info-v');
    return cell;
  });
  elements.stylusModalGrid.children.push(...infoCells);

  // Repeat identical render => zero innerHTML writes
  ctx.renderNavStylusList();
  assert.strictEqual(elements.navStylusList.__innerHtmlWrites, 1);
  assert.strictEqual(elements.stylusModalGrid.__innerHtmlWrites, 1);

  // Battery changes 94 -> 93 => still zero extra innerHTML writes, nodes patched in place
  mockItems[0].deviceInfo.stylus = { ...parsed, batteryLevel: 93, dailyMinBattery: 93 };
  ctx.renderNavStylusList();
  assert.strictEqual(elements.navStylusList.__innerHtmlWrites, 1, 'navStylusList must patch in place without rewriting innerHTML');
  assert.strictEqual(elements.stylusModalGrid.__innerHtmlWrites, 1, 'stylusModalGrid must patch in place without rewriting innerHTML');
  assert.strictEqual(elements.navStylusList.children[0], navBtn);
  assert.strictEqual(navBtn._subMap['.nav-meta-pill'].textContent, '93%');
  assert.ok(navBtn.getAttribute('data-tip').includes('93%'));
  assert.strictEqual(elements.stylusModalGrid.children[1], infoCells[1]);
  assert.strictEqual(infoCells[1]._subMap['.info-v'].textContent, '93%');

  // Disconnected BLE stylus with saved lastMac must NOT appear in sidebar device list
  mockItems = [];
  ctx.state = { features: { stylus: { connected: false, connecting: false, mac: '1C:11:2F:9B:47:9B', config: { lastMac: '1C:11:2F:9B:47:9B' } } } };
  assert.strictEqual(ctx.getConnectedStylusItems().length, 0);
  ctx.renderNavStylusList();
  assert.strictEqual(elements.navStylusList.innerHTML, '');

  // Disconnected ADB stylus (hasConnected=true, connected=false, attached=false) must NOT appear in sidebar device list
  ctx.state = {};
  mockItems = [{
    slot: 'pad',
    status: 'connected',
    deviceInfo: {
      mobileDeviceName: 'iQOO Pad5 Pro',
      stylus: { ...parsed, connected: false, attached: false, hasConnected: true },
    },
  }];
  assert.strictEqual(ctx.getConnectedStylusItems().length, 0);
  ctx.renderNavStylusList();
  assert.strictEqual(elements.navStylusList.innerHTML, '');
}

async function testStylusBleManagerRoutesAndMirrorLinkage() {
  const { EventEmitter } = require('events');
  const { Writable } = require('stream');
  const {
    VivoStylusManager,
    decodeStylusButtonCode,
    resolveStylusActionSpec,
    normalizeCustomHotkeyAction,
    formatHotkeyLabel,
    detectStylusCapabilities,
    STYLUS_PRESETS,
  } = require('../../src/vivo-stylus-manager');
  const { BatteryAlertTracker, buildTrayBatterySummary } = require('../../src/battery-monitor');
  const { createAppServer } = require('../../src/server');
  const rootDir = path.join(__dirname, '..', '..');
  const indexHtml = readFrontendBundle();
  const mirrorHtml = fs.readFileSync(path.join(rootDir, 'public', 'mirror.html'), 'utf8');
  const mirrorPreload = fs.readFileSync(path.join(rootDir, 'electron', 'mirror-preload.js'), 'utf8');
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');

  // 1. Live-verified button codes + legacy aliases
  assert.strictEqual(decodeStylusButtonCode(0x20), 'release');
  assert.strictEqual(decodeStylusButtonCode(0x21), 'btn1_single');
  assert.strictEqual(decodeStylusButtonCode(0x22), 'btn2_single');
  assert.strictEqual(decodeStylusButtonCode(0x23), 'btn1_double');
  assert.strictEqual(decodeStylusButtonCode(0x24), 'btn2_double');
  assert.strictEqual(decodeStylusButtonCode(0x25), 'btn1_long');
  assert.strictEqual(decodeStylusButtonCode(0x26), 'btn2_long');
  assert.strictEqual(decodeStylusButtonCode(0x11), 'btn1_single');
  assert.strictEqual(decodeStylusButtonCode(0x10), 'btn2_single');
  assert.strictEqual(decodeStylusButtonCode(0x19), 'btn1_long');
  assert.strictEqual(decodeStylusButtonCode(0x18), 'btn2_long');
  assert.strictEqual(decodeStylusButtonCode(0x1a), 'btn2_double');
  assert.strictEqual(decodeStylusButtonCode(0x99), '');

  const np = resolveStylusActionSpec('next_page');
  assert.strictEqual(np.winSpec, 'KEY:PAGEDOWN');
  assert.strictEqual(np.mirrorAction, 'next_page');

  // Custom single-key & multi-key hotkey normalization, formatting, and resolution
  assert.strictEqual(normalizeCustomHotkeyAction('hotkey:f8'), 'hotkey:F8');
  assert.strictEqual(normalizeCustomHotkeyAction('hotkey:p+shift+control'), 'hotkey:CTRL+SHIFT+P');
  assert.strictEqual(normalizeCustomHotkeyAction('hotkey:a+s'), 'hotkey:A+S');
  assert.strictEqual(normalizeCustomHotkeyAction('hotkey:ctrl+oem_4'), 'hotkey:CTRL+OEM_4');
  assert.strictEqual(normalizeCustomHotkeyAction('hotkey:meta+d'), 'hotkey:WIN+D');
  assert.strictEqual(normalizeCustomHotkeyAction('hotkey:'), '');
  assert.strictEqual(normalizeCustomHotkeyAction('hotkey:BADKEY'), '');
  assert.strictEqual(formatHotkeyLabel('hotkey:CTRL+SHIFT+P'), 'Ctrl + Shift + P');
  assert.strictEqual(formatHotkeyLabel('hotkey:CTRL+OEM_4'), 'Ctrl + [');
  const hkSpec = resolveStylusActionSpec('hotkey:CTRL+SHIFT+P');
  assert.strictEqual(hkSpec.winSpec, 'KEY:CTRL+SHIFT+P');
  assert.ok(hkSpec.label.includes('Ctrl + Shift + P'));
  const hkMirror = resolveStylusActionSpec('hotkey:pagedown');
  assert.strictEqual(hkMirror.mirrorAction, 'next_page');

  // Capability detection across vivo / iQOO models
  assert.deepStrictEqual(
    detectStylusCapabilities({ name: 'iQOO Pencil 2s', hasImuService: true, hasPressureChar: false }),
    { supportsMotor: false, supportsPressure: false, supportsImu: false },
  );
  assert.deepStrictEqual(
    detectStylusCapabilities({ name: 'vivo Pencil3', hasImuService: true, hasPressureChar: true }),
    { supportsMotor: true, supportsPressure: true, supportsImu: true },
  );
  assert.deepStrictEqual(
    detectStylusCapabilities({ name: 'vivo Pencil2', hasImuService: true, hasPressureChar: false }),
    { supportsMotor: true, supportsPressure: false, supportsImu: true },
  );

  // 2. VivoStylusManager mock helper lifecycle: connect, telemetry, PC SendInput, focused mirror routing, config persistence, stop
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-stylus-ble-'));
  const cfgPath = path.join(tmpDir, 'stylus-config.json');
  const fakeHelper = path.join(tmpDir, 'vivo-stylus-helper.exe');
  fs.writeFileSync(fakeHelper, 'stub');

  const writtenLines = [];
  let lastChild = null;
  let focusedMirror = '';
  const mirrorEvents = [];

  const mockSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = false;
    child.kill = () => { child.killed = true; };
    child.stdin = new Writable({
      write(chunk, _enc, cb) {
        writtenLines.push(chunk.toString('utf8').trim());
        cb();
      },
    });
    child.stdin.writable = true;
    lastChild = child;
    setImmediate(() => {
      child.stdout.emit('data', Buffer.from(JSON.stringify({
        event: 'connected',
        mac: '1C:11:2F:9B:47:9B',
        name: 'iQOO Pencil 2s',
        model: 'iQOO Pencil 2s',
        serial: '1E1ECZ028C00815',
        firmwareVersion: '1.0.18',
        manufacturer: 'Maxeye',
        batteryLevel: 99,
        charging: false,
        hasImuService: true,
      }) + '\n'));
    });
    return child;
  };

  try {
    const mgr = new VivoStylusManager({
      configPath: cfgPath,
      helperPath: fakeHelper,
      spawnFn: mockSpawn,
      execFileFn: (_exe, args, _opts, cb) => {
        if (args[0] === 'scan') {
          cb(null, JSON.stringify({
            event: 'scan-result',
            devices: [{ mac: '1C:11:2F:9B:47:9B', name: 'iQOO Pencil 2s', rssi: -58, mfgId: 0x0837, mfgHex: '03000001', isLikelyStylus: true }],
          }) + '\n', '');
        } else if (args[0] === 'send-input') {
          cb(null, JSON.stringify({ event: 'input-ok', spec: args[1] }) + '\n', '');
        }
      },
      getFocusedMirrorSlot: () => focusedMirror,
      onMirrorStylusAction: (slot, payload) => {
        mirrorEvents.push({ slot, payload });
        return true;
      },
      reconnectBackoffMs: [30],
    });

    const scanRes = await mgr.scan(1500);
    assert.strictEqual(scanRes.ok, true);
    assert.strictEqual(scanRes.devices.length, 1);
    assert.strictEqual(scanRes.devices[0].isLikelyStylus, true);

    const st = await mgr.connect({ mac: '1C:11:2F:9B:47:9B' });
    assert.strictEqual(st.connected, true);
    assert.strictEqual(st.batteryLevel, 99);
    assert.strictEqual(st.firmwareVersion, '1.0.18');
    assert.strictEqual(st.hasImuService, true);

    // Telemetry + battery update
    lastChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'telemetry', battery: 98, voltageMv: 4240, tempC: 29 }) + '\n'));
    assert.strictEqual(mgr.getStatus().batteryLevel, 98);
    assert.strictEqual(mgr.getStatus().voltageMv, 4240);
    assert.strictEqual(mgr.getStatus().tempC, 29);

    // Default preset is PPT: btn1_single -> next_page (KEY:PAGEDOWN) when no mirror focused
    const g1 = mgr.handleButtonCode(0x21);
    assert.strictEqual(g1.handled, true);
    assert.strictEqual(g1.target, 'pc');
    assert.ok(writtenLines.includes('SEND_INPUT KEY:PAGEDOWN'));

    // Release event is ignored
    const gRel = mgr.handleButtonCode(0x20);
    assert.strictEqual(gRel.handled, false);

    // Focused mirror routes to mirror window instead of Win32 SendInput
    focusedMirror = 'pad';
    const countBefore = writtenLines.length;
    const gMirror = mgr.handleButtonCode(0x22);
    assert.strictEqual(gMirror.handled, true);
    assert.strictEqual(gMirror.target, 'mirror');
    assert.strictEqual(writtenLines.length, countBefore);
    assert.strictEqual(mirrorEvents.length, 1);
    assert.strictEqual(mirrorEvents[0].slot, 'pad');
    assert.strictEqual(mirrorEvents[0].payload.mirrorAction, 'prev_page');

    // Preset switch & custom bindings (including arbitrary multi-key hotkeys) persist across reload
    mgr.updateConfig({ preset: 'browse' });
    assert.strictEqual(mgr.getStatus().effectiveBindings.btn1_double, STYLUS_PRESETS.browse.bindings.btn1_double);
    mgr.updateConfig({
      preset: 'custom',
      customBindings: { btn1_single: 'hotkey:p+shift+ctrl', btn2_single: 'hotkey:win+d' },
      mirrorFlipMode: 'swipe_horizontal',
    });
    const reloaded = new VivoStylusManager({ configPath: cfgPath, helperPath: fakeHelper });
    assert.strictEqual(reloaded.getStatus().config.preset, 'custom');
    assert.strictEqual(reloaded.getStatus().effectiveBindings.btn1_single, 'hotkey:CTRL+SHIFT+P');
    assert.strictEqual(reloaded.getStatus().effectiveBindings.btn2_single, 'hotkey:WIN+D');
    assert.strictEqual(reloaded.getStatus().config.mirrorFlipMode, 'swipe_horizontal');

    // Triggering button 0x21 with custom multi-key hotkey sends KEY:CTRL+SHIFT+P
    focusedMirror = '';
    const gHk = mgr.handleButtonCode(0x21);
    assert.strictEqual(gHk.handled, true);
    assert.strictEqual(gHk.target, 'pc');
    assert.ok(writtenLines.includes('SEND_INPUT KEY:CTRL+SHIFT+P'));
    const tHk = await mgr.testAction('hotkey:CTRL+SHIFT+P');
    assert.strictEqual(tHk.ok, true);
    assert.strictEqual(tHk.via, 'active-helper');

    // Manual disconnect does not trigger reconnect
    mgr.disconnect();
    assert.strictEqual(mgr.getStatus().connected, false);

    // 2b. Self-service button learning mode, noise ignores, dynamic learned gestures & profile export/import
    await mgr.connect({ mac: '1C:11:2F:9B:47:9B' });
    const countBeforeLearn = writtenLines.length;
    mgr.setLearnMode(true);
    assert.ok(writtenLines.includes('LEARN ON'));
    assert.strictEqual(mgr.getStatus().learn.active, true);

    // Raw notify events are captured with mute flags, and button actions are suppressed during learn mode
    const sentBeforeRaw = writtenLines.length;
    lastChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'raw-notify', svc: '165b0001-b5a3-f393-e0a9-e50e24dcca9e', char: '165b0006-b5a3-f393-e0a9-e50e24dcca9e', hex: '21', len: 1 }) + '\n'));
    lastChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'raw-notify', svc: '165b0001-b5a3-f393-e0a9-e50e24dcca9e', char: '165b0004-b5a3-f393-e0a9-e50e24dcca9e', hex: '20', len: 1 }) + '\n'));
    lastChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'raw-notify', svc: '165b0001-b5a3-f393-e0a9-e50e24dcca9e', char: '165b0005-b5a3-f393-e0a9-e50e24dcca9e', hex: '40', len: 1 }) + '\n'));
    lastChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'button', code: 0x21, hex: '21' }) + '\n'));
    assert.strictEqual(writtenLines.length, sentBeforeRaw, 'must not emit SEND_INPUT during learn mode');
    const learnEvs = mgr.getStatus().learn.events;
    assert.strictEqual(learnEvs.length, 3);
    assert.strictEqual(learnEvs.find((e) => e.charUuid.startsWith('165b0006')).muted, true);
    assert.strictEqual(learnEvs.find((e) => e.charUuid.startsWith('165b0004') && e.hex === '20').muted, true);
    assert.strictEqual(learnEvs.find((e) => e.charUuid.startsWith('165b0005') && e.hex === '40').muted, false);

    // Save learned gesture on non-default char 165b0005 -> sends SUBSCRIBE + persists
    const savedLearn = mgr.upsertLearnedGesture({
      label: '笔杆长捏',
      charUuid: '165b0005-b5a3-f393-e0a9-e50e24dcca9e',
      matchHex: '40',
      action: 'hotkey:CTRL+SHIFT+K',
    });
    assert.strictEqual(savedLearn.ok, true);
    assert.ok(writtenLines.includes('SUBSCRIBE 165b0005-b5a3-f393-e0a9-e50e24dcca9e'));

    // Exit learn mode: raw-notify on 165b0005 dispatches custom hotkey
    mgr.setLearnMode(false);
    assert.ok(writtenLines.includes('LEARN OFF'));
    lastChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'raw-notify', svc: '165b0001-b5a3-f393-e0a9-e50e24dcca9e', char: '165b0005-b5a3-f393-e0a9-e50e24dcca9e', hex: '40', len: 1 }) + '\n'));
    assert.ok(writtenLines.includes('SEND_INPUT KEY:CTRL+SHIFT+K'));

    // Learned gesture on default button char 165b0004 overrides built-in mapping
    mgr.upsertLearnedGesture({
      label: '覆盖主键单击',
      charUuid: '165b0004-b5a3-f393-e0a9-e50e24dcca9e',
      matchHex: '21',
      action: 'hotkey:F9',
    });
    lastChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'button', code: 0x21, hex: '21' }) + '\n'));
    assert.ok(writtenLines.includes('SEND_INPUT KEY:F9'));

    // Export / import profile round-trip & delete
    const exported = mgr.exportProfile();
    assert.strictEqual(exported.version, 1);
    assert.strictEqual(exported.learnedGestures.length, 2);
    const otherMgr = new VivoStylusManager({ configPath: path.join(tmpDir, 'other-stylus.json'), helperPath: fakeHelper });
    const imp = otherMgr.importProfile(exported);
    assert.strictEqual(imp.ok, true);
    assert.strictEqual(imp.importedCount, 2);
    assert.strictEqual(otherMgr.getStatus().learnedGestures.length, 2);
    otherMgr.deleteLearnedGesture(savedLearn.gesture.id);
    assert.strictEqual(otherMgr.getStatus().learnedGestures.length, 1);
    assert.ok(countBeforeLearn >= 0);

    // 2c. App-aware auto switch, overlay/IMU/timer, and motor/pressure capabilities
    const overlayUpdates = [];
    const imuDeltas = [];
    const proMgr = new VivoStylusManager({
      configPath: path.join(tmpDir, 'pro-stylus.json'),
      helperPath: fakeHelper,
      spawnFn: () => {
        const c = new EventEmitter();
        c.stdout = new EventEmitter();
        c.stderr = new EventEmitter();
        c.killed = false;
        c.kill = () => { c.killed = true; };
        c.stdin = new Writable({ write(chunk, _enc, cb) { writtenLines.push(chunk.toString('utf8').trim()); cb(); } });
        c.stdin.writable = true;
        setImmediate(() => {
          c.stdout.emit('data', Buffer.from(JSON.stringify({
            event: 'connected',
            mac: 'AA:BB:CC:DD:EE:FF',
            name: 'vivo Pencil3',
            model: 'vivo Pencil3',
            hasImuService: true,
            hasPressureChar: true,
          }) + '\n'));
        });
        c._emit = (obj) => c.stdout.emit('data', Buffer.from(JSON.stringify(obj) + '\n'));
        proMgr._testChild = c;
        return c;
      },
      onOverlayChange: (st) => overlayUpdates.push(st),
      onImuDelta: (d) => imuDeltas.push(d),
    });
    await proMgr.connect({ mac: 'AA:BB:CC:DD:EE:FF' });
    assert.strictEqual(proMgr.getStatus().capabilities.supportsMotor, true);
    assert.strictEqual(proMgr.getStatus().capabilities.supportsPressure, true);
    assert.strictEqual(proMgr.getStatus().capabilities.supportsImu, true);

    proMgr.updateAppProfileRules({ autoAppSwitchEnabled: true });
    assert.ok(writtenLines.includes('FG_WATCH ON'));
    proMgr._testChild._emit({ event: 'fg-app', process: 'POWERPNT', title: 'Deck.pptx' });
    assert.strictEqual(proMgr.getStatus().activePreset, 'ppt');
    proMgr._testChild._emit({ event: 'fg-app', process: 'chrome', title: 'Docs' });
    assert.strictEqual(proMgr.getStatus().activePreset, 'browse');
    proMgr._testChild._emit({ event: 'fg-app', process: 'vivo-connect', title: 'Settings' });
    assert.strictEqual(proMgr.getStatus().activePreset, 'browse', 'must ignore self window focus');
    proMgr._testChild._emit({ event: 'fg-app', process: 'cloudmusic', title: 'Song' });
    assert.strictEqual(proMgr.getStatus().activePreset, 'media');

    // Overlay, timer, recenter & IMU stream
    proMgr.setOverlayState({ mode: 'laser', timerRunning: true, spotlightRadius: 150 });
    assert.strictEqual(proMgr.getStatus().overlay.mode, 'laser');
    assert.strictEqual(proMgr.getStatus().overlay.timerRunning, true);
    assert.strictEqual(proMgr.getStatus().overlay.spotlightRadius, 150);
    assert.ok(overlayUpdates.length >= 1);

    proMgr.setHardwareOptions({ motorMode: 2, pressureLevel: 4, vibrationIntensity: 100, imuPointerEnabled: true, pressureBindings: { pinch_long: 'overlay_spotlight' } });
    assert.ok(writtenLines.includes('SET_MOTOR 2'));
    assert.ok(writtenLines.includes('SET_PRESSURE_LEVEL 4'));
    assert.ok(writtenLines.includes('SET_VIBRATION 100'));
    assert.ok(writtenLines.includes('IMU ON'));
    proMgr._testChild._emit({ event: 'imu', dx: 6, dy: -4 });
    assert.strictEqual(imuDeltas.length, 1);
    assert.strictEqual(imuDeltas[0].dx, 6);
    assert.strictEqual(imuDeltas[0].dy, -4);
    proMgr._testChild._emit({ event: 'pressure', code: 0x40, hex: '40' });
    assert.strictEqual(proMgr.getStatus().overlay.mode, 'spotlight');

    const proExp = proMgr.exportProfile();
    assert.strictEqual(proExp.autoAppSwitchEnabled, true);
    assert.strictEqual(proExp.pressureBindings.pinch_long, 'overlay_spotlight');
    proMgr.stop();

    // 2d. Stylus Demo Mode: models, no helper needed, does not pollute lastMac, simulateDemoEvent, clean disconnect
    const demoImuDeltas = [];
    const demoOverlayUpdates = [];
    const demoMgr = new VivoStylusManager({
      configPath: path.join(tmpDir, 'demo-stylus.json'),
      helperPath: path.join(tmpDir, 'nonexistent-helper.exe'),
      onOverlayChange: (st) => demoOverlayUpdates.push(st),
      onImuDelta: (d) => demoImuDeltas.push(d),
    });
    demoMgr.updateConfig({ lastMac: '11:22:33:44:55:66', lastName: 'Real Stylus' });
    const vp3 = await demoMgr.connect({ demo: true, demoModel: 'vivo_pencil3' });
    assert.strictEqual(vp3.isDemo, true);
    assert.strictEqual(vp3.demoModel, 'vivo_pencil3');
    assert.strictEqual(vp3.connected, true);
    assert.strictEqual(vp3.capabilities.supportsMotor, true);
    assert.strictEqual(vp3.capabilities.supportsPressure, true);
    assert.strictEqual(vp3.capabilities.supportsImu, true);
    assert.strictEqual(vp3.config.lastMac, '11:22:33:44:55:66', 'demo mode must not overwrite saved lastMac');
    assert.strictEqual(vp3.config.lastName, 'Real Stylus', 'demo mode must not overwrite saved lastName');
    assert.ok(Array.isArray(vp3.demoModels) && vp3.demoModels.length === 5);

    const demoBtnRes = demoMgr.simulateDemoEvent({ kind: 'button', code: 0x21 });
    assert.strictEqual(demoBtnRes.ok, true);
    assert.strictEqual(demoBtnRes.stylus.lastGesture.target, 'demo');

    const demoPinchRes = demoMgr.simulateDemoEvent({ kind: 'pressure', code: 0x01 });
    assert.strictEqual(demoPinchRes.ok, true);
    assert.strictEqual(demoPinchRes.stylus.overlay.mode, 'laser');

    const demoImuRes = demoMgr.simulateDemoEvent({ kind: 'imu-sweep' });
    assert.strictEqual(demoImuRes.ok, true);
    assert.ok(demoImuDeltas.length >= 1);
    assert.ok(demoOverlayUpdates.length >= 1);

    const demoFgPpt = demoMgr.simulateDemoEvent({ kind: 'fg-app', process: 'powerpnt' });
    assert.strictEqual(demoFgPpt.ok, true);
    assert.strictEqual(demoFgPpt.stylus.activePreset, 'ppt');
    const demoFgChrome = demoMgr.simulateDemoEvent({ kind: 'fg-app', process: 'chrome' });
    assert.strictEqual(demoFgChrome.ok, true);
    assert.strictEqual(demoFgChrome.stylus.activePreset, 'browse');

    const demoTestRes = await demoMgr.testAction('next_page');
    assert.strictEqual(demoTestRes.ok, true);
    assert.strictEqual(demoTestRes.via, 'demo');

    const vp2 = await demoMgr.connect({ demo: true, demoModel: 'vivo_pencil2' });
    assert.strictEqual(vp2.capabilities.supportsMotor, true);
    assert.strictEqual(vp2.capabilities.supportsPressure, false);
    assert.strictEqual(vp2.capabilities.supportsImu, true);

    const tp = await demoMgr.connect({ demo: true, demoModel: 'third_party_ble' });
    assert.strictEqual(tp.capabilities.supportsMotor, false);
    assert.strictEqual(tp.capabilities.supportsPressure, false);
    assert.strictEqual(tp.capabilities.supportsImu, false);
    const tpImuBlocked = demoMgr.simulateDemoEvent({ kind: 'imu-sweep' });
    assert.strictEqual(tpImuBlocked.ok, false);
    const tpLearn = demoMgr.simulateDemoEvent({ kind: 'learn-packet' });
    assert.strictEqual(tpLearn.ok, true);
    assert.strictEqual(tpLearn.stylus.learn.active, true);
    assert.ok(tpLearn.stylus.learn.events.length >= 1);
    assert.strictEqual(tpLearn.stylus.learn.events[0].hex, 'A1');

    const demoExited = demoMgr.disconnect();
    assert.strictEqual(demoExited.isDemo, false);
    assert.strictEqual(demoExited.connected, false);
    assert.strictEqual(demoExited.mac, '11:22:33:44:55:66');
    assert.strictEqual(demoExited.capabilities.supportsMotor, false);
    assert.strictEqual(demoMgr.simulateDemoEvent({ kind: 'button', code: 0x21 }).ok, false);
    demoMgr.stop();

    mgr.disconnect();
    mgr.stop();

    // 3. BatteryAlertTracker.evaluateBleStylus + buildTrayBatterySummary deduplication
    const bt = new BatteryAlertTracker();
    assert.strictEqual(bt.evaluateBleStylus({ connected: true, isDemo: true, name: 'vivo Pencil3', batteryLevel: 10, charging: false }).length, 0);
    const lowBle = bt.evaluateBleStylus({ connected: true, name: 'iQOO Pencil 2s', batteryLevel: 12, charging: false });
    assert.strictEqual(lowBle.length, 1);
    assert.strictEqual(lowBle[0].slot, '__ble__');
    assert.strictEqual(bt.evaluateBleStylus({ connected: true, name: 'iQOO Pencil 2s', batteryLevel: 14, charging: false }).length, 0);
    assert.strictEqual(bt.evaluateBleStylus({ connected: true, name: 'iQOO Pencil 2s', batteryLevel: 30, charging: false }).length, 0);
    assert.strictEqual(bt.evaluateBleStylus({ connected: true, name: 'iQOO Pencil 2s', batteryLevel: 15, charging: false }).length, 1);

    const dedupTray = buildTrayBatterySummary({
      devices: [{
        slot: 'pad',
        connected: true,
        deviceType: 'pad',
        deviceName: 'iQOO Pad5 Pro',
        deviceInfo: { batteryLevel: 60, stylus: { name: 'iQOO Pencil 2s', address: '47:9B', connected: true, batteryLevel: 94 } },
      }],
      bleStylus: { connected: true, mac: '1C:11:2F:9B:47:9B', name: 'iQOO Pencil 2s', batteryLevel: 98 },
    });
    assert.strictEqual(dedupTray.lines.filter((l) => l.includes('iQOO Pencil 2s')).length, 1);

    const bleOnlyTray = buildTrayBatterySummary({
      devices: [],
      bleStylus: { connected: true, mac: '1C:11:2F:9B:47:9B', name: 'iQOO Pencil 2s', batteryLevel: 98 },
    });
    assert.ok(bleOnlyTray.lines.includes('iQOO Pencil 2s: 98%'));

    // 4. Server routes: /api/stylus/status, /api/stylus/config, /api/stylus/connect, /api/stylus/disconnect
    const app = createAppServer({
      callbackPort: 0,
      savedDevicesPath: path.join(tmpDir, 'saved-devices.json'),
      appPrefsPath: path.join(tmpDir, 'srv-prefs.json'),
      stylusOptions: { configPath: path.join(tmpDir, 'srv-stylus.json'), helperPath: fakeHelper, spawnFn: mockSpawn },
    });
    try {
      const port = await listenWithRetry(app.server, 0);
      const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port,
          path: urlPath,
          method,
          headers: body ? { 'Content-Type': 'application/json' } : {},
        }, (resp) => {
          let raw = '';
          resp.on('data', (c) => { raw += c; });
          resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(raw) }));
        });
        req.on('error', reject);
        if (body) req.write(JSON.stringify(body));
        req.end();
      });

      const s0 = await reqJson('GET', '/api/stylus/status');
      assert.strictEqual(s0.status, 200);
      assert.strictEqual(s0.data.ok, true);
      assert.strictEqual(s0.data.stylus.config.preset, 'ppt');

      const sc = await reqJson('POST', '/api/stylus/config', { preset: 'media', mirrorFlipMode: 'keycode' });
      assert.strictEqual(sc.status, 200);
      assert.strictEqual(sc.data.stylus.config.preset, 'media');
      assert.strictEqual(sc.data.stylus.config.mirrorFlipMode, 'keycode');

      const scon = await reqJson('POST', '/api/stylus/connect', { mac: '1C:11:2F:9B:47:9B' });
      assert.strictEqual(scon.status, 200);
      assert.strictEqual(scon.data.stylus.connected, true);

      const sdis = await reqJson('POST', '/api/stylus/disconnect');
      assert.strictEqual(sdis.status, 200);
      assert.strictEqual(sdis.data.stylus.connected, false);

      // Learn / ignore / learned CRUD / export / import routes
      const sln = await reqJson('POST', '/api/stylus/learn', { active: true });
      assert.strictEqual(sln.status, 200);
      assert.strictEqual(sln.data.stylus.learn.active, true);

      const sig = await reqJson('POST', '/api/stylus/learn/ignore', { charUuid: '165b0003-b5a3-f393-e0a9-e50e24dcca9e', hex: '01' });
      assert.strictEqual(sig.status, 200);
      assert.ok(sig.data.stylus.config.ignoredLearnPayloads.includes('165b0003-b5a3-f393-e0a9-e50e24dcca9e:01'));

      const lsave = await reqJson('POST', '/api/stylus/learned/save', {
        label: '新笔侧键',
        charUuid: '165b0005-b5a3-f393-e0a9-e50e24dcca9e',
        matchHex: '40',
        action: 'hotkey:CTRL+B',
      });
      assert.strictEqual(lsave.status, 200);
      assert.strictEqual(lsave.data.ok, true);
      assert.strictEqual(lsave.data.gesture.action, 'hotkey:CTRL+B');

      const lexp = await reqJson('GET', '/api/stylus/profile/export');
      assert.strictEqual(lexp.status, 200);
      assert.strictEqual(lexp.data.profile.learnedGestures.length, 1);

      const limp = await reqJson('POST', '/api/stylus/profile/import', { profile: lexp.data.profile });
      assert.strictEqual(limp.status, 200);
      assert.strictEqual(limp.data.importedCount, 1);

      const ldel = await reqJson('POST', '/api/stylus/learned/delete', { id: lsave.data.gesture.id });
      assert.strictEqual(ldel.status, 200);
      assert.strictEqual(ldel.data.stylus.learnedGestures.length, 0);

      // Extended overlay, hardware, app-rules endpoints & static overlay HTML
      const sov = await reqJson('POST', '/api/stylus/overlay', { mode: 'spotlight', timerRunning: true, spotlightRadius: 160 });
      assert.strictEqual(sov.status, 200);
      assert.strictEqual(sov.data.stylus.overlay.mode, 'spotlight');
      assert.strictEqual(sov.data.stylus.overlay.spotlightRadius, 160);

      const shw = await reqJson('POST', '/api/stylus/hardware', { motorMode: 2, pressureLevel: 4, imuSensitivity: 7 });
      assert.strictEqual(shw.status, 200);
      assert.strictEqual(shw.data.stylus.config.motorMode, 2);
      assert.strictEqual(shw.data.stylus.config.imuSensitivity, 7);

      const sar = await reqJson('POST', '/api/stylus/app-rules', {
        autoAppSwitchEnabled: true,
        appProfileRules: [{ process: 'powerpnt', preset: 'ppt', label: 'PPT' }],
      });
      assert.strictEqual(sar.status, 200);
      assert.strictEqual(sar.data.stylus.config.autoAppSwitchEnabled, true);
      assert.strictEqual(sar.data.stylus.config.appProfileRules.length, 1);

      const ovHtml = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/stylus-overlay.html`, (resp) => {
          let raw = '';
          resp.on('data', (c) => { raw += c; });
          resp.on('end', () => resolve({ status: resp.statusCode, raw }));
        }).on('error', reject);
      });
      assert.strictEqual(ovHtml.status, 200);
      assert.ok(ovHtml.raw.includes('laserDot') && ovHtml.raw.includes('spotlightMask') && ovHtml.raw.includes('timerPill'));

      // Demo mode HTTP endpoints
      const sdemo = await reqJson('POST', '/api/stylus/connect', { demo: true, demoModel: 'vivo_pencil3' });
      assert.strictEqual(sdemo.status, 200);
      assert.strictEqual(sdemo.data.stylus.isDemo, true);
      assert.strictEqual(sdemo.data.stylus.capabilities.supportsPressure, true);

      const ssim = await reqJson('POST', '/api/stylus/demo-simulate', { kind: 'pressure', code: 0x01 });
      assert.strictEqual(ssim.status, 200);
      assert.strictEqual(ssim.data.ok, true);
      assert.strictEqual(ssim.data.stylus.overlay.mode, 'laser');

      const sdemoExit = await reqJson('POST', '/api/stylus/disconnect');
      assert.strictEqual(sdemoExit.status, 200);
      assert.strictEqual(sdemoExit.data.stylus.isDemo, false);
    } finally {
      if (app.vivoStylus) app.vivoStylus.stop();
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. UI / Electron / Mirror preload wiring guards (dedicated 手写笔专区 page + fixed api() calls)
  const { DEFAULT_SIDEBAR_VISIBLE, DEFAULT_SIDEBAR_ORDER } = require('../../src/app-prefs');
  assert.strictEqual(DEFAULT_SIDEBAR_VISIBLE.stylus, true);
  assert.ok(DEFAULT_SIDEBAR_ORDER.items.tools.includes('stylus'));
  assert.ok(indexHtml.includes('id="page-stylus"'));
  assert.ok(indexHtml.includes('data-page="stylus"'));
  assert.ok(indexHtml.includes('data-sidebar-key="stylus"'));
  assert.ok(indexHtml.includes('data-sidebar-toggle="stylus"'));
  assert.ok(indexHtml.includes('id="navStylusPageDot"'));
  assert.ok(indexHtml.includes('function renderStylusPage('));
  assert.ok(indexHtml.includes('function loadStylusStatus('));
  assert.ok(indexHtml.includes('id="stylusBleSection"'));
  assert.ok(indexHtml.includes('id="stylusControlSection"'));
  assert.ok(indexHtml.includes('id="stylusHotkeyCaptureBar"'));
  assert.ok(indexHtml.includes('id="btnStylusRec_btn1_single"'));
  assert.ok(indexHtml.includes('id="btnStylusRec_pinch_single"'));
  assert.ok(indexHtml.includes('id="btnStylusCapConfirm"'));
  assert.ok(indexHtml.includes('id="btnStylusCapUndo"'));
  assert.ok(indexHtml.includes('id="btnStylusCapClear"'));
  assert.ok(indexHtml.includes('label.lead { display: inline-flex; align-items: center;'));
  assert.ok(indexHtml.includes('function toggleStylusHotkeyCapture('));
  assert.ok(indexHtml.includes('function confirmStylusCapturedHotkey('));
  assert.ok(indexHtml.includes('function undoStylusCaptureLastKey('));
  assert.ok(indexHtml.includes('function mapKeyboardEventToStylusToken('));
  assert.ok(indexHtml.includes('id="stylusLearnCard"'));
  assert.ok(indexHtml.includes('id="btnStylusLearnToggle"'));
  assert.ok(indexHtml.includes('id="stylusLearnedList"'));
  assert.ok(indexHtml.includes('id="chkStylusScanAll"'));
  assert.ok(indexHtml.includes('id="stylusAppSwitchCard"'));
  assert.ok(indexHtml.includes('id="stylusOverlayCard"'));
  assert.ok(indexHtml.includes('id="stylusHardwareCard"'));
  assert.ok(indexHtml.includes('id="stylusConnectedPanel"'));
  assert.ok(indexHtml.includes('id="stylusAlertBanner"'));
  assert.ok(indexHtml.includes('id="stylusDiscoveryTitle"'));
  assert.ok(indexHtml.includes('id="stylusOtherDevicesDetails"'));
  assert.ok(indexHtml.includes('id="stylusDemoSelect"'));
  assert.ok(indexHtml.includes('id="btnStylusDemo"'));
  assert.ok(indexHtml.includes('id="stylusDemoSimBar"'));
  assert.ok(indexHtml.includes('function connectStylusDemo('));
  assert.ok(indexHtml.includes('function simulateStylusDemo('));
  assert.ok(indexHtml.includes('/api/stylus/demo-simulate'));
  assert.ok(indexHtml.includes("es.addEventListener('stylus-learn'"));
  assert.ok(indexHtml.includes('id="stylusMirrorSection"'));
  assert.ok(indexHtml.includes("es.addEventListener('stylus-status'"));
  assert.ok(indexHtml.includes("es.addEventListener('stylus-gesture'"));
  assert.ok(!/api\(\s*['"]\/api\/stylus\/[^'"]+['"]\s*,\s*\{/.test(indexHtml), 'stylus api() calls must pass method string, not fetch options object');
  assert.ok(!/api\(\s*['"]\/api\/adb\/stylus\/refresh['"]\s*,\s*\{/.test(indexHtml), 'adb stylus refresh api() call must pass method string, not fetch options object');
  assert.ok(mirrorPreload.includes('onStylusAction:'));
  assert.ok(mirrorHtml.includes('handleMirrorStylusAction'));
  assert.ok(mirrorHtml.includes('performStylusSwipe'));
  assert.ok(mainJs.includes('getFocusedMirrorSlot'));
  assert.ok(mainJs.includes('dispatchMirrorStylusAction'));
  assert.ok(mainJs.includes('thickFrame: false'));
  assert.ok(mainJs.includes("type: 'toolbar'"));
  assert.ok(mainJs.includes('showInactive'));
  assert.ok(mainJs.includes('stylusOverlayBoundsMode'));
  assert.ok(indexHtml.includes('hideStylusDemo'));
  assert.ok(indexHtml.includes('hideTwsDemo'));
  assert.ok(indexHtml.includes('id="stylusAdbOnlyBanner"'));
  assert.ok(indexHtml.includes('id="stylusPcOnlyControls"'));
  assert.ok(indexHtml.includes('stylus-pc-locked'));
  assert.ok(indexHtml.includes('isAdbOnlyStylus'));
  assert.ok(indexHtml.includes('function syncStylusBleSectionPlacement('));
  assert.ok(indexHtml.includes('_lastStylusBlePlacement'));
  const twsDiscoveryCardIdx = indexHtml.indexOf('id="twsDiscoveryCard"');
  const twsDiscoveryTitleIdx = indexHtml.indexOf('id="twsDiscoveryTitle"');
  const twsDiscoverBtnIdx = indexHtml.indexOf('id="btnTwsDiscover"');
  assert.ok(twsDiscoveryCardIdx > 0 && twsDiscoveryTitleIdx > twsDiscoveryCardIdx && twsDiscoverBtnIdx > twsDiscoveryTitleIdx, 'btnTwsDiscover should sit inside twsDiscoveryCard header right of twsDiscoveryTitle');
  assert.ok(twsDiscoverBtnIdx < indexHtml.indexOf('id="twsDeviceList"'), 'btnTwsDiscover should be inside twsDiscoveryCard .card-head');
  const stylusBleSectionIdx = indexHtml.indexOf('id="stylusBleSection"');
  const stylusDiscoveryTitleIdx = indexHtml.indexOf('id="stylusDiscoveryTitle"');
  const stylusBleScanBtnIdx = indexHtml.indexOf('id="btnStylusBleScan"');
  assert.ok(stylusBleSectionIdx > 0 && stylusDiscoveryTitleIdx > stylusBleSectionIdx && stylusBleScanBtnIdx > stylusDiscoveryTitleIdx, 'btnStylusBleScan should sit inside stylusBleSection header right of stylusDiscoveryTitle');
  assert.ok(stylusBleScanBtnIdx < indexHtml.indexOf('id="stylusBleDiscList"'), 'btnStylusBleScan should be inside stylusBleSection .card-head');
  assert.ok(indexHtml.includes('autoClipboardSync'), 'frontend must sync autoClipboardSync pref');
  assert.ok(indexHtml.includes('id="autoClipCheck" type="checkbox" checked'), '#autoClipCheck should default to checked');
  assert.ok(!indexHtml.includes('wrapAutoClip'), 'legacy frontend wrapAutoClip wrapper should be removed');
}

async function testRemotePcOption2ServiceIpcAndApi() {
  const net = require('net');
  const { EventEmitter } = require('events');
  const {
    RemotePcMaodunCipher,
    aesEncryptRemoteInfo,
    aesDecryptRemoteInfo,
    formatDeviceNo,
    NodeIpcPipeServer,
    VivoRemotePcService,
    VivoRemotePcDetector,
  } = require('../../src/remote-pc');
  const { PROPRIETARY_RESOURCE_DIRS } = require('../../scripts/pack-release');

  // 1. Crypto & formatting helpers
  const cipher = new RemotePcMaodunCipher();
  const encSample = cipher.encrypt('hello-remote-pc');
  assert.ok(typeof encSample === 'string' && encSample.length > 40);
  assert.strictEqual(cipher.decrypt(encSample), 'hello-remote-pc');

  const aesEnc = aesEncryptRemoteInfo('A1B2C3');
  assert.ok(/^[0-9a-f]+$/.test(aesEnc) && aesEnc.length >= 32);
  assert.strictEqual(aesDecryptRemoteInfo(aesEnc), 'A1B2C3');
  assert.strictEqual(formatDeviceNo('123456789'), '123 456 789');

  // 2. NodeIpcPipeServer \f-delimited framing round-trip on isolated pipe
  const uniquePipe = NodeIpcPipeServer.resolvePipePath({
    serverId: `vivoRemoteIpcTest_${process.pid}_${Date.now()}`,
  });
  const pipeSrv = new NodeIpcPipeServer({ pipePath: uniquePipe });
  await pipeSrv.start();
  try {
    const srvReceived = [];
    const srvConnected = new Promise((r) => pipeSrv.once('service-connect', r));
    pipeSrv.on('service-message', (data) => srvReceived.push(data));

    const cli = net.connect(uniquePipe);
    await new Promise((r, j) => {
      cli.once('connect', r);
      cli.once('error', j);
    });
    await srvConnected;

    const cliReceived = [];
    let cliBuf = '';
    cli.setEncoding('utf8');
    cli.on('data', (chunk) => {
      cliBuf += chunk;
      let i;
      while ((i = cliBuf.indexOf('\f')) !== -1) {
        cliReceived.push(JSON.parse(cliBuf.slice(0, i)));
        cliBuf = cliBuf.slice(i + 1);
      }
    });

    cli.write(`${JSON.stringify({ type: 'vivoRemoteService.message', data: { id: 'checkServiceAck', value: 'ok' } })}\f`);
    pipeSrv.sendToService('setAduioState', 1);
    await new Promise((r) => setTimeout(r, 80));

    assert.strictEqual(srvReceived.length, 1);
    assert.strictEqual(srvReceived[0].id, 'checkServiceAck');
    assert.strictEqual(cliReceived.length, 1);
    assert.strictEqual(cliReceived[0].type, 'vivoRemoteIpcServer.message');
    assert.strictEqual(cliReceived[0].data.id, 'setAduioState');
    assert.strictEqual(cliReceived[0].data.value, 1);
    cli.destroy();
  } finally {
    await pipeSrv.stop();
  }

  // 3. Full VivoRemotePcService lifecycle + 1002 token refresh retry + REST API routes
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-rc-opt2-'));
  const fakeDepends = path.join(tmpDir, 'depends');
  fs.mkdirSync(path.join(fakeDepends, 'x64'), { recursive: true });
  fs.writeFileSync(path.join(fakeDepends, 'vivo_remote_service.exe'), 'fake-exe');
  fs.writeFileSync(path.join(fakeDepends, 'x64', 'vivo_rtc.dll'), 'fake-rtc');
  fs.writeFileSync(path.join(fakeDepends, 'eXosip.dll'), 'fake-sip');

  let registCalls = 0;
  let refreshCalls = 0;
  let svcCipherRef = cipher;
  const mockHttp = async (urlStr) => {
    if (urlStr.includes('/remote-desk/v1/device/maodun/regist')) {
      registCalls += 1;
      return {
        statusCode: 200,
        json: {
          code: 0,
          data: {
            deviceNo: '987654321',
            deviceToken: `tok-${registCalls}`,
            priDeviceToken: `pri-${registCalls}`,
            tempPassword: svcCipherRef.encrypt(registCalls === 1 ? '111222' : '333444'),
          },
        },
      };
    }
    if (urlStr.includes('/remote-desk/v1/device/maodun/refreshTempPassword')) {
      refreshCalls += 1;
      if (refreshCalls === 1) {
        return { statusCode: 200, json: { code: 1002, msg: 'token expired' } };
      }
      return { statusCode: 200, json: { code: 0, data: { tempPassword: svcCipherRef.encrypt('555666') } } };
    }
    if (urlStr.includes('/remote-desk/v1/device/safety/setting')) {
      return { statusCode: 200, json: { code: 0, data: true } };
    }
    return { statusCode: 404, json: { code: -1, msg: 'not found' } };
  };

  class MockPipeServer extends EventEmitter {
    constructor() {
      super();
      this.sent = [];
      this.listening = false;
    }
    async start() {
      this.listening = true;
      return '\\\\.\\pipe\\mock-rc';
    }
    sendToService(id, value) {
      this.sent.push({ id, value });
      if (id === 'destroyApp') {
        setTimeout(() => this.emit('service-message', { id: 'destroyAppAck' }), 15);
      }
      return true;
    }
    async stop() {
      this.listening = false;
    }
  }

  let activePipe = null;
  let activeChild = null;
  const testDetector = new VivoRemotePcDetector({
    platform: 'win32',
    existsSync: () => false,
    queryRegistryFn: async () => [],
  });
  const svc = new VivoRemotePcService({
    detector: testDetector,
    dataDir: tmpDir,
    env: { VIVO_REMOTE_PC_DEPENDS_DIR: fakeDepends },
    httpRequestFn: mockHttp,
    pipeServerFactory: () => {
      activePipe = new MockPipeServer();
      return activePipe;
    },
    spawnFn: (exe, args) => {
      assert.strictEqual(exe, path.join(fakeDepends, 'vivo_remote_service.exe'));
      assert.ok(args[0].startsWith(`${fakeDepends}|`));
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.kill = () => {
        child.killed = true;
        child.exitCode = 0;
        child.emit('exit', 0, null);
      };
      activeChild = child;
      setTimeout(() => {
        activePipe.emit('service-connect');
        activePipe.emit('service-message', { id: 'checkServiceAck', value: svc.dataBasePath });
        activePipe.emit('service-message', { id: 'deviceReadyState', value: { type: 'updateState', value: 'success' } });
      }, 20);
      return child;
    },
  });
  svcCipherRef = svc._cipher;

  try {
    const startSt = await svc.start();
    assert.strictEqual(startSt.running, true);
    assert.strictEqual(startSt.dependsAvailable, true);
    assert.strictEqual(startSt.deviceNo, '987654321');
    assert.strictEqual(startSt.deviceNoFormatted, '987 654 321');
    assert.strictEqual(startSt.tempPassword, '111222');
    assert.strictEqual(registCalls, 1);
    assert.ok(fs.existsSync(path.join(svc.dataBasePath, 'vivocontrol', 'init.json')));
    assert.ok(fs.existsSync(path.join(svc.dataBasePath, 'init.json')));
    assert.ok(fs.existsSync(svc.configJsonPath));

    await new Promise((r) => setTimeout(r, 80));
    let st = await svc.getStatus();
    assert.strictEqual(st.ipcConnected, true);
    assert.strictEqual(st.ipcReady, true);
    assert.strictEqual(st.readyState, 'ready');
    assert.ok(activePipe.sent.some((m) => m.id === 'checkService'));
    assert.ok(!activePipe.sent.some((m) => m.id === 'setAduioState'), 'must not send setAduioState while idle');
    assert.ok(activePipe.sent.some((m) => m.id === 'deviceReadyStateAck'));

    // Simulate incoming remote control & live audio toggle while controlled
    activePipe.emit('service-message', {
      id: 'deviceReadyState',
      value: { type: 'controlled', value: JSON.stringify({ targetDeviceName: 'iQOO 13', targetDeviceNo: '100200300' }), connectionType: 1 },
    });
    st = await svc.getStatus();
    assert.strictEqual(st.readyState, 'controlled');
    assert.strictEqual(st.controlledBy.targetDeviceName, 'iQOO 13');

    // Update live config while controlled (exact setAduioState typo + integer vivoav_control codes 1/4)
    st = svc.updateConfig({ audioEnabled: false, autoLockScreen: true, verificationType: 3, customPassword: 'MySecret99' });
    assert.strictEqual(st.audioEnabled, false);
    assert.strictEqual(st.autoLockScreen, true);
    assert.strictEqual(st.verificationType, 3);
    assert.strictEqual(st.hasCustomPassword, true);
    assert.ok(activePipe.sent.some((m) => m.id === 'setAduioState' && m.value === 1));
    svc.updateConfig({ audioEnabled: true });
    assert.ok(activePipe.sent.some((m) => m.id === 'setAduioState' && m.value === 4));

    const disc = svc.disconnectSession();
    assert.strictEqual(disc.ok, true);
    assert.ok(activePipe.sent.some((m) => m.id === 'cancelRemoteControl'));

    activePipe.emit('service-message', { id: 'deviceReadyState', value: { type: 'stopControl', value: 'success' } });
    st = await svc.getStatus();
    assert.strictEqual(st.readyState, 'ready');
    assert.strictEqual(st.controlledBy, null);

    // Refresh password triggers 1002 re-registration retry
    const refSt = await svc.refreshTempPassword();
    assert.strictEqual(registCalls, 2);
    assert.strictEqual(refreshCalls, 2);
    assert.strictEqual(refSt.tempPassword, '555666');

    // Graceful stop sends destroyApp
    const stopSt = await svc.stop();
    assert.strictEqual(stopSt.running, false);
    assert.strictEqual(stopSt.readyState, 'stopped');
    assert.ok(activePipe.sent.some((m) => m.id === 'destroyApp'));
    assert.ok(activeChild);
  } finally {
    await svc.stop().catch(() => {});
  }

  // 4. REST API routes via createAppServer
  const app = createAppServer({
    remotePcOptions: {
      platform: 'win32',
      existsSync: () => false,
      queryRegistryFn: async () => [],
    },
    remotePcServiceOptions: {
      dataDir: tmpDir,
      env: { VIVO_REMOTE_PC_DEPENDS_DIR: fakeDepends },
      httpRequestFn: mockHttp,
      pipeServerFactory: () => new MockPipeServer(),
      spawnFn: () => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.killed = false;
        child.exitCode = null;
        child.kill = () => { child.killed = true; child.exitCode = 0; child.emit('exit', 0, null); };
        return child;
      },
    },
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  svcCipherRef = app.remotePcService._cipher;
  const port = app.server.address().port;
  const callApi = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  };
  try {
    const st1 = await callApi('GET', '/api/remote-pc/status');
    assert.strictEqual(st1.status, 200);
    assert.strictEqual(st1.data.dependsAvailable, true);
    const start1 = await callApi('POST', '/api/remote-pc/start', {});
    assert.strictEqual(start1.status, 200);
    assert.strictEqual(start1.data.running, true);
    const cfg1 = await callApi('POST', '/api/remote-pc/config', { audioEnabled: false, verificationType: 2 });
    assert.strictEqual(cfg1.status, 200);
    assert.strictEqual(cfg1.data.audioEnabled, false);
    assert.strictEqual(cfg1.data.verificationType, 2);
    const stop1 = await callApi('POST', '/api/remote-pc/stop', {});
    assert.strictEqual(stop1.status, 200);
    assert.strictEqual(stop1.data.running, false);
  } finally {
    await app.remotePcService.stop().catch(() => {});
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. UI & packaging guards
  assert.ok(PROPRIETARY_RESOURCE_DIRS.includes('vivoControl'), 'pack-release must exclude vivoControl in nobin builds');
  const { generateInnoScript } = require('../../scripts/pack-installer');
  const issOut = generateInnoScript({
    appVersion: '1.3.7',
    tag: 'v1.3.7',
    sourceDir: 'C:\\tmp\\app',
    outputDir: 'C:\\tmp\\out',
    outputBaseName: 'test-setup',
    isFull: true,
  });
  assert.ok(issOut.includes("'vivo_remote_service'") || issOut.includes("''vivo_remote_service''"), 'installer script must stop vivo_remote_service');
  const indexHtml = readFrontendBundle();
  assert.ok(!indexHtml.includes('复用官方无头远控内核'), 'should not expose internal headless wording in UI');
  assert.ok(!indexHtml.includes('内置无头远控内核'), 'should not expose internal headless wording in sidebar tip');
  assert.ok(indexHtml.includes('.seg-label') && indexHtml.includes("truncSel = '.hero-name, .feature-label, .info-v, .device-name, .seg-label'"), 'segmented switcher should support ellipsis and overflow tooltip');
  assert.ok(!indexHtml.includes('nm.slice(0, 10)'), 'hero/files device switcher must not hard-truncate names at 10 chars');
  for (const needle of [
    'id="page-remote-pc"',
    'id="rcDeviceNo"',
    'id="rcTempPassword"',
    'id="rcToggleServiceBtn"',
    'id="rcLaunchLegacyBtn"',
    'id="navRemotePcDot"',
    'function refreshRemotePcPassword(',
    'function toggleRemotePcService(',
    'function disconnectRemotePcSession(',
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing Remote PC UI hook: ${needle}`);
  }
}

async function testServiceEarlyExitAndQrCloudFallback() {
  const { parseCandidateIps, isSameSubnet } = require('../../src/qr-connect');
  const { EventEmitter } = require('events');

  // 1. parseCandidateIps prioritizes PC's /24 subnet over cellular/unrelated IPv4
  assert.strictEqual(isSameSubnet('192.168.6.215', '192.168.6.100', 3), true);
  assert.strictEqual(isSameSubnet('10.23.199.165', '192.168.6.100', 3), false);
  assert.deepStrictEqual(
    parseCandidateIps('10.23.199.165,192.168.6.215,fe80::1', ['192.168.6.100']),
    ['192.168.6.215', '10.23.199.165', 'fe80::1']
  );

  // 2. Unregistered vivoesService_x64.exe exiting immediately -> needsElevation + SCM register hint
  const tmpSvcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-svc-exit-'));
  const fakeExe = path.join(tmpSvcDir, 'vivoesService_x64.exe');
  // A minimal node script isn't executable on Win32, so test with node.exe exiting immediately via stubbed exePath
  fs.writeFileSync(fakeExe, 'stub');
  try {
    let online = false;
    const bridge = {
      baseUrl: 'http://127.0.0.1:9197/',
      queryAdapter: async () => (online ? { available: true, serviceReachable: true } : { available: false, serviceReachable: false, error: 'refused' }),
      sendAccountChange: async () => {},
    };
    const mgr = new VivoEsServiceManager(fakeExe);
    mgr._execSc = async () => ({ ok: false, code: 1060, stdout: '', stderr: 'The specified service does not exist', message: '' });

    // 2a. Stale binPath repair when service IS installed
    const mgrRepair = new VivoEsServiceManager(fakeExe);
    mgrRepair._execSc = async (args) => {
      if (args[0] === 'query') return { ok: true, code: 0, stdout: 'SERVICE_NAME: vivoesService\nSTATE: 1 STOPPED\n', stderr: '', message: '' };
      if (args[0] === 'qc') return { ok: true, code: 0, stdout: 'BINARY_PATH_NAME : "Z:\\nonexistent_old_pcsuite\\vivoesService_x64.exe"\n', stderr: '', message: '' };
      return { ok: false, code: 2, stdout: '', stderr: 'cannot find file', message: '' };
    };
    const repNoElev = await mgrRepair.ensureRunning(bridge, { allowElevation: false });
    assert.strictEqual(repNoElev.running, false);
    assert.strictEqual(repNoElev.needsElevation, true);
    assert.strictEqual(mgrRepair.serviceBinPathMissing, true);
    assert.ok(repNoElev.error.includes('已失效'));

    let capturedRepairOpts = null;
    mgrRepair._startElevated = async (opts) => {
      capturedRepairOpts = opts;
      online = true;
      return { ok: true, canceled: false };
    };
    const repOk = await mgrRepair.ensureRunning(bridge, { allowElevation: true, setAutoStart: true });
    assert.strictEqual(repOk.running, true);
    assert.strictEqual(capturedRepairOpts.useWindowsService, true);
    assert.strictEqual(capturedRepairOpts.repairBinPath, true);

    // 2b. Unregistered service where spawned vivoesService_x64.exe exits immediately -> needsElevation: true + SCM register hint
    online = false;
    const mgrExit = new VivoEsServiceManager(fakeExe, {
      spawnFn: () => {
        const fakeChild = new EventEmitter();
        fakeChild.pid = 4321;
        fakeChild.killed = false;
        fakeChild.kill = () => { fakeChild.killed = true; };
        setTimeout(() => fakeChild.emit('exit', 0, null), 10);
        return fakeChild;
      },
    });
    mgrExit._execSc = async () => ({ ok: false, code: 1060, stdout: '', stderr: '1060', message: '' });
    const resExit = await mgrExit.ensureRunning(bridge, { allowElevation: false });
    assert.strictEqual(resExit.running, false);
    assert.strictEqual(resExit.needsElevation, true);
    assert.ok(resExit.error.includes('Windows 系统服务') && resExit.error.includes('管理员授权启动'));

    let capturedCreateOpts = null;
    mgrExit._startElevated = async (opts) => {
      capturedCreateOpts = opts;
      online = true;
      return { ok: true, canceled: false };
    };
    const resCreateOk = await mgrExit.ensureRunning(bridge, { allowElevation: true, setAutoStart: true });
    assert.strictEqual(resCreateOk.running, true);
    assert.strictEqual(capturedCreateOpts.useWindowsService, false);
    assert.strictEqual(capturedCreateOpts.setAutoStart, true);
  } finally {
    fs.rmSync(tmpSvcDir, { recursive: true, force: true });
  }

  // 3. QR scan in logged-in mode falls back to cloudManager when 10380 direct LAN fails
  const mockQr = new EventEmitter();
  mockQr.cancel = () => {};
  mockQr.status = 'idle';
  const mockAcct = {
    account: { openId: 'oid-qr-1', token: 'tok-qr-1', nickName: 'TestUser' },
    getRawAccount: () => ({ openId: 'oid-qr-1', token: 'tok-qr-1' }),
    getPublicAccount: () => ({ loggedIn: true, openId: 'oid-qr-1', nickName: 'TestUser' }),
    refreshProfile: async () => ({ updated: false }),
  };
  let cloudConnectedCid = '';
  const mockCloud = new EventEmitter();
  mockCloud.wsConnected = true;
  mockCloud.remoteDeviceIds = ['cloud-dev-x300'];
  mockCloud.knownDevices = new Map([
    ['cloud-dev-x300', { cloudDeviceId: 'cloud-dev-x300', mobileDeviceId: 'ble-x300', deviceName: 'vivo X300 Pro', deviceType: 'phone' }],
  ]);
  mockCloud.peers = new Map();
  mockCloud.connectWs = async () => {};
  mockCloud.queryConnectedDevices = async () => ['cloud-dev-x300'];
  mockCloud.connectDevice = async (cid, opts) => {
    cloudConnectedCid = cid;
    return { cloudDeviceId: cid, deviceName: opts.deviceName, deviceType: opts.deviceType };
  };
  mockCloud.getStatus = () => ({ wsConnected: true, peers: [], knownDevices: [] });
  mockCloud.disconnectWs = () => {};

  const app = createAppServer({
    qrConnect: mockQr,
    accountManager: mockAcct,
    cloudManager: mockCloud,
  });
  try {
    // Force passive connector failure immediately
    const phoneConn = app.registry.get('phone');
    if (phoneConn) {
      phoneConn.connect = async () => { throw new Error('socket hang up'); };
    }
    mockQr.emit('scanned', {
      sid: 'sid-test',
      ip: '10.23.199.165',
      ips: ['10.23.199.165'],
      deviceName: 'vivo X300 Pro',
      deviceType: 'phone',
      bleId: 'ble-x300',
      token: 'tok-1',
    });
    await new Promise((r) => setTimeout(r, 120));
    assert.strictEqual(cloudConnectedCid, 'cloud-dev-x300', 'QR scan must fall back to cloudManager when LAN 10380 fails in logged-in mode');
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }

  // 4. Single-line expandable logs & log export endpoints + Settings About button
  const tmpLogDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-log-exp-'));
  let dialogReturnPath = path.join(tmpLogDir, 'exported-test.log');
  const logApp = createAppServer({
    onSaveFileDialog: async () => dialogReturnPath,
  });
  await new Promise((r) => logApp.server.listen(0, '127.0.0.1', r));
  const logPort = logApp.server.address().port;
  try {
    const getRes = await fetch(`http://127.0.0.1:${logPort}/api/logs/export`);
    assert.strictEqual(getRes.status, 200);
    assert.ok((getRes.headers.get('content-type') || '').includes('text/plain'));
    assert.ok((getRes.headers.get('content-disposition') || '').includes('attachment;'));
    const txt = await getRes.text();
    assert.ok(txt.includes('vivo 轻连 运行诊断日志'));
    assert.ok(txt.includes('vivoesService:'));

    const postSave = await fetch(`http://127.0.0.1:${logPort}/api/logs/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ choosePath: true }),
    });
    const saveJson = await postSave.json();
    assert.strictEqual(postSave.status, 200);
    assert.strictEqual(saveJson.ok, true);
    assert.strictEqual(saveJson.filePath, dialogReturnPath);
    assert.ok(fs.existsSync(dialogReturnPath));
    assert.ok(fs.readFileSync(dialogReturnPath, 'utf8').includes('vivo 轻连 运行诊断日志'));

    dialogReturnPath = '';
    const postCancel = await fetch(`http://127.0.0.1:${logPort}/api/logs/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ choosePath: true }),
    });
    const cancelJson = await postCancel.json();
    assert.strictEqual(cancelJson.ok, false);
    assert.strictEqual(cancelJson.canceled, true);
  } finally {
    await logApp.callbackServer.stop();
    if (typeof logApp.server.closeAllConnections === 'function') logApp.server.closeAllConnections();
    await new Promise((r) => logApp.server.close(r));
    fs.rmSync(tmpLogDir, { recursive: true, force: true });
  }

  const idxHtml = readFrontendBundle();
  assert.ok(idxHtml.includes('.log-line.expanded'));
  assert.ok(idxHtml.includes('id="btnExportLogsAbout"'));
  assert.ok(idxHtml.includes('id="btnExportLogsPage"'));
  assert.ok(idxHtml.includes('async function exportAppLogs('));
  assert.ok(/\.seg::before\s*\{[^}]*z-index:\s*2/.test(idxHtml), '.seg::before must sit above active button fill for uniform border/glow');
  const aboutStart = idxHtml.indexOf('data-settings-cat="about"');
  assert.ok(aboutStart > 0 && idxHtml.indexOf('id="btnExportLogsAbout"', aboutStart) > aboutStart);
}

async function testOfficialPcsuiteUninstallAndNobinDiagnostics() {
  const { buildComponentHealthSummary } = require('../../src/server');
  const { CameraShareManager } = require('../../src/camera-share');
  const { buildSetupComponentsScript, buildReleaseReadmeText } = require('../../scripts/pack-release');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-nobin-diag-'));
  try {
    const fakeExe = path.join(tmpDir, 'vivoesService_x64.exe');
    const missingExe = path.join(tmpDir, 'missing', 'vivoesService_x64.exe');
    const mockBridge = {
      baseUrl: 'http://127.0.0.1:9197',
      queryAdapter: async () => ({ available: false, serviceReachable: false, error: 'down' }),
    };

    // 1. serviceInstalled && serviceBinPathMissing && !bundledAvailable => no UAC loop
    const svcMissing = new VivoEsServiceManager(missingExe);
    svcMissing._queryWindowsService = async () => ({
      installed: true,
      running: false,
      raw: '',
      binPath: 'C:\\deleted\\pcsuite\\vivoesService_x64.exe',
      binPathMissing: true,
    });
    svcMissing._tryStartWindowsService = async () => ({
      attempted: true,
      ok: false,
      accessDenied: true,
      binPathMissing: true,
      error: '系统服务 vivoesService 指向的原路径已失效',
    });
    const r1 = await svcMissing.ensureRunning(mockBridge, { allowElevation: false });
    assert.strictEqual(r1.running, false);
    assert.strictEqual(r1.needsElevation, false, 'Must not trigger UAC loop when local vivoesService_x64.exe is missing');
    assert.strictEqual(svcMissing.getStatus().serviceBinPathMissing, true);
    assert.strictEqual(svcMissing.getStatus().serviceBinPath, 'C:\\deleted\\pcsuite\\vivoesService_x64.exe');
    assert.ok(r1.error.includes('setup-components.ps1'), 'Error message must guide user to setup-components.ps1');

    // 2. serviceInstalled && serviceBinPathMissing && bundledAvailable => offer UAC repair
    fs.writeFileSync(fakeExe, 'MZ');
    const svcRepairable = new VivoEsServiceManager(fakeExe);
    svcRepairable._queryWindowsService = async () => ({
      installed: true,
      running: false,
      raw: '',
      binPath: 'C:\\deleted\\pcsuite\\vivoesService_x64.exe',
      binPathMissing: true,
    });
    svcRepairable._tryStartWindowsService = async () => ({
      attempted: true,
      ok: false,
      accessDenied: true,
      binPathMissing: true,
      error: '系统服务 vivoesService 指向的原路径已失效',
    });
    const r2 = await svcRepairable.ensureRunning(mockBridge, { allowElevation: false });
    assert.strictEqual(r2.running, false);
    assert.strictEqual(r2.needsElevation, true, 'Must offer UAC repair when local vivoesService_x64.exe exists');
    assert.strictEqual(svcRepairable.getStatus().serviceBinPathMissing, true);
    assert.ok(r2.error.includes('自动修复'));

    // 3. CameraShareManager detects stale InprocServer32 registration when DLL deleted
    const cam = new CameraShareManager({ exePath: fakeExe, configPath: path.join(tmpDir, 'cam.json'), pcsuiteConfigPath: '' });
    const origExecFile = require('child_process').execFile;
    if (process.platform === 'win32') {
      cam._queryRegisteredFilterDllEntries = async () => [
        { key: 'HKLM\\SOFTWARE\\Classes\\CLSID\\...\\InprocServer32', path: path.join(tmpDir, 'deleted-Filters.dll'), exists: false },
      ];
      // Stub reg query via temporary child_process.execFile patch
      const cp = require('child_process');
      cp.execFile = (file, args, opts, cb) => {
        if (file === 'reg' && Array.isArray(args) && args.includes('FriendlyName')) {
          cb(null, '    FriendlyName    REG_SZ    vivo办公套件摄像头\r\n', '');
          return;
        }
        return origExecFile(file, args, opts, cb);
      };
      try {
        const camCheck = await cam.checkVirtualCameraInstalled({ force: true });
        assert.strictEqual(camCheck.installed, false);
        assert.strictEqual(camCheck.driverPathMissing, true);
        assert.strictEqual(cam.getStatus().driverPathMissing, true);
        assert.ok(cam.getStatus().staleDriverPath.includes('deleted-Filters.dll'));
      } finally {
        cp.execFile = origExecFile;
      }
    }

    // 4. buildComponentHealthSummary covers all 5 states
    const allPresent = {
      serviceStatus: { bundledAvailable: true, running: true, serviceBinPathMissing: false },
      esStatus: { available: true },
      adbPath: 'C:\\ok\\adb.exe',
      screenMirrorExePath: 'C:\\ok\\vivoScreen.exe',
      extScreenExePath: 'C:\\ok\\VivoExtScreen.exe',
      keyMouseExePath: 'C:\\ok\\vivorelay.exe',
      pcModeExePath: 'C:\\ok\\PCMode.exe',
      cameraShareStatus: { available: true, driverPathMissing: false },
      remotePcStatus: { dependsAvailable: true },
      vdfsStatus: { available: true },
      existsSyncFn: (p) => String(p).startsWith('C:\\ok\\'),
    };
    assert.strictEqual(buildComponentHealthSummary(allPresent).state, 'ok');

    const staleCam = buildComponentHealthSummary({
      ...allPresent,
      cameraShareStatus: { available: true, driverPathMissing: true },
    });
    assert.strictEqual(staleCam.state, 'stale_camera_driver');
    assert.strictEqual(staleCam.severity, 'info');

    const staleSvc = buildComponentHealthSummary({
      ...allPresent,
      serviceStatus: { bundledAvailable: true, running: false, serviceBinPathMissing: true },
      esStatus: { available: false },
    });
    assert.strictEqual(staleSvc.state, 'stale_service_repairable');
    assert.strictEqual(staleSvc.severity, 'warn');

    const unsyncedNobin = buildComponentHealthSummary({
      ...allPresent,
      isNobinPackage: true,
      serviceStatus: { bundledAvailable: false, running: true, serviceBinPathMissing: false },
      esStatus: { available: true },
      screenMirrorExePath: '',
    });
    assert.strictEqual(unsyncedNobin.state, 'unsynced_nobin_relying_on_official');
    assert.strictEqual(unsyncedNobin.severity, 'warn');
    assert.ok(unsyncedNobin.missingCore.some((x) => x.key === 'vivoesService'));
    assert.ok(unsyncedNobin.missingCore.some((x) => x.key === 'vivoScreen'));

    const missingAfterUninstall = buildComponentHealthSummary({
      ...allPresent,
      isNobinPackage: true,
      serviceStatus: { bundledAvailable: false, running: false, serviceBinPathMissing: true },
      esStatus: { available: false },
      adbPath: 'adb',
      screenMirrorExePath: '',
    });
    assert.strictEqual(missingAfterUninstall.state, 'missing_after_uninstall');
    assert.strictEqual(missingAfterUninstall.severity, 'error');
    assert.ok(missingAfterUninstall.solutions.length >= 2);

    // 5. Release script and README contain uninstall official pcsuite guidance
    const setupScript = buildSetupComponentsScript();
    const readmeText = buildReleaseReadmeText('v1.3.7');
    assert.ok(setupScript.includes('卸载官方 vivo 办公套件注意事项'));
    assert.ok(setupScript.includes('管理员授权启动（设为自启）'));
    assert.ok(readmeText.includes('卸载官方套件注意事项'));
    assert.ok(readmeText.includes('setup-components.ps1'));
    assert.ok(readmeText.includes('WebDAV'));

    // 6. UI contains componentWarnBanner, renderComponentHealth, and aboutComponentHealthText
    const idxHtml = readFrontendBundle();
    assert.ok(idxHtml.includes('id="componentWarnBanner"'));
    assert.ok(idxHtml.includes('function renderComponentHealth('));
    assert.ok(idxHtml.includes('id="aboutComponentHealthText"'));
    assert.ok(idxHtml.includes('/api/app/reveal-setup-script'));

    // 7. Recorder source badge keeps rounded corners and ellipsis truncation
    assert.ok(/\.tag\.rec-src-tag\s*\{[^}]*display:\s*inline-block[^}]*max-width:\s*100%[^}]*border-radius:\s*999px[^}]*text-overflow:\s*ellipsis/s.test(idxHtml));
    assert.ok(idxHtml.includes('class="tag rec-src-tag"'));
    assert.ok(!idxHtml.includes('max-width:136px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; display:inline-flex;'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testMdnsRebootAutoReconnectAndHardwareIdMatch() {
  const {
    extractHardwareIdFromMdnsName,
    getMdnsIpv4Interfaces,
    MdnsAdbWatcher,
    extractMdnsConnectServices,
  } = require('../../src/adb-manager');

  const filteredIfaces = getMdnsIpv4Interfaces({
    Meta: [{ family: 'IPv4', internal: false, address: '198.18.0.1' }],
    Apipa: [{ family: 'IPv4', internal: false, address: '169.254.1.2' }],
    Loopback: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    Ethernet: [{ family: 'IPv4', internal: false, address: '192.168.6.219' }],
    WLAN: [{ family: 'IPv4', internal: false, address: '10.23.221.61' }],
  });
  assert.deepStrictEqual(filteredIfaces, ['192.168.6.219', '10.23.221.61']);

  const encodeDnsName = (name) => {
    const parts = String(name).replace(/\.$/, '').split('.');
    const bufs = [];
    for (const p of parts) {
      const b = Buffer.from(p, 'utf8');
      bufs.push(Buffer.from([b.length]), b);
    }
    bufs.push(Buffer.from([0]));
    return Buffer.concat(bufs);
  };
  const buildMdnsPacket = ({ instance, host, ip, port }) => {
    const header = Buffer.alloc(12);
    header.writeUInt16BE(0x8400, 2); // response
    header.writeUInt16BE(3, 6); // 3 answer records
    const svcType = encodeDnsName('_adb-tls-connect._tcp.local');
    const instName = encodeDnsName(`${instance}._adb-tls-connect._tcp.local`);
    const hostName = encodeDnsName(host);
    const rrHeader = (nameBuf, type, rdlen) => {
      const h = Buffer.alloc(10);
      h.writeUInt16BE(type, 0);
      h.writeUInt16BE(1, 2);
      h.writeUInt32BE(120, 4);
      h.writeUInt16BE(rdlen, 8);
      return Buffer.concat([nameBuf, h]);
    };
    const ptrRr = Buffer.concat([rrHeader(svcType, 12, instName.length), instName]);
    const srvData = Buffer.alloc(6);
    srvData.writeUInt16BE(port, 4);
    const srvRr = Buffer.concat([rrHeader(instName, 33, srvData.length + hostName.length), srvData, hostName]);
    const ipBytes = Buffer.from(ip.split('.').map((n) => Number(n)));
    const aRr = Buffer.concat([rrHeader(hostName, 1, 4), ipBytes]);
    return Buffer.concat([header, ptrRr, srvRr, aRr]);
  };

  // 1. Hardware ID extraction across helpers
  assert.strictEqual(extractHardwareIdFromMdnsName('adb-10AD99123456-ab12CD'), '10AD99123456');
  assert.strictEqual(extractHardwareIdFromMdnsName('adb-10AD99123456-ab12CD._adb-tls-connect._tcp.local'), '10AD99123456');
  assert.strictEqual(extractHardwareIdFromMdnsName('adb-SN-998877-xyz123'), 'SN-998877');
  assert.strictEqual(extractHardwareIdFromMdnsName('custom-device'), '');

  const parsedLines = parseAdbMdnsServices(
    'List of discovered mdns services\nadb-10AD99123456-ab12CD\t_adb-tls-connect._tcp.\t192.168.1.99:41234\n'
  );
  assert.strictEqual(parsedLines.length, 1);
  assert.strictEqual(parsedLines[0].hardwareId, '10AD99123456');

  const extracted = extractMdnsConnectServices([
    { type: 'PTR', name: '_adb-tls-connect._tcp.local', ptr: 'adb-HW998877-zz1122._adb-tls-connect._tcp.local' },
    { type: 'SRV', name: 'adb-HW998877-zz1122._adb-tls-connect._tcp.local', port: 43210, target: 'phone.local' },
    { type: 'A', name: 'phone.local', ip: '192.168.2.55' },
  ]);
  assert.strictEqual(extracted.length, 1);
  assert.strictEqual(extracted[0].hardwareId, 'HW998877');
  assert.strictEqual(extracted[0].serial, '192.168.2.55:43210');

  // 2. MdnsAdbWatcher._handleMessage binary packet parsing & cooldown dedup
  const watcher = new MdnsAdbWatcher({ emitCooldownMs: 60000 });
  const emitted = [];
  watcher.on('service', (s) => emitted.push(s));
  const pkt = buildMdnsPacket({
    instance: 'adb-HWREBOOT01-k9m2',
    host: 'vivo-x300.local',
    ip: '192.168.10.222',
    port: 39876,
  });
  const e1 = watcher._handleMessage(pkt, { address: '192.168.10.222' });
  const e2 = watcher._handleMessage(pkt, { address: '192.168.10.222' });
  assert.strictEqual(e1.length, 1);
  assert.strictEqual(e2.length, 0, 'Duplicate packet inside cooldown must not re-emit');
  assert.strictEqual(emitted.length, 1);
  assert.strictEqual(emitted[0].serial, '192.168.10.222:39876');
  assert.strictEqual(emitted[0].hardwareId, 'HWREBOOT01');
  watcher.stop();

  // 3. Server integration: saved device rebooted with new IP & port, slot rebind, guards & hint SSE
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-mdns-reboot-'));
  const prefsPath = path.join(tmpDir, 'prefs.json');
  const savedPath = path.join(tmpDir, 'saved.json');
  const connectedSerials = [];
  const disconnectedSerials = [];
  let liveDevices = [];

  const mockWatcher = new EventEmitter();
  mockWatcher.getKnownServices = () => [];
  mockWatcher.sendQuery = () => true;
  mockWatcher.stop = () => {};

  const app = createAppServer({
    callbackPort: 0,
    appPrefsPath: prefsPath,
    savedDevicesPath: savedPath,
    mdnsWatcher: mockWatcher,
    enableMdnsWatcher: false,
  });

  // Stub adbManager methods cleanly
  app.adbManager.listMdnsConnectServices = async () => [];
  app.adbManager.connectWireless = async (ip, port) => {
    const serial = `${ip}:${port}`;
    connectedSerials.push(serial);
    liveDevices = [
      {
        serial,
        state: 'device',
        transport: 'wireless',
        hardwareId: 'HWREBOOT01',
        deviceType: 'phone',
        model: 'vivo X300 Pro',
        brand: 'vivo',
        brandLabel: 'vivo',
        isVivoBrand: true,
        pcsuiteInstalled: true,
        wlanIp: ip,
      },
    ];
    return { serial };
  };
  app.adbManager.disconnectWireless = async (serial) => {
    disconnectedSerials.push(serial);
    liveDevices = liveDevices.filter((d) => d.serial !== serial);
    return { ok: true };
  };
  app.adbManager.listDevices = async () => liveDevices;
  app.adbManager.queryDeviceInfo = async (serial) => ({
    serial,
    hardwareId: 'HWREBOOT01',
    deviceType: 'phone',
    mobileDeviceName: 'vivo X300 Pro',
    wlanIp: serial.split(':')[0],
    batteryLevel: 88,
    batteryCharging: false,
  });

  const phoneConn = app.connectors.phone;
  const origConnect = phoneConn.connect.bind(phoneConn);
  phoneConn.connect = async (opts) => {
    if (opts && opts.mode === 'adb') {
      phoneConn.status = 'connected';
      phoneConn.mode = 'adb';
      phoneConn.serial = opts.serial;
      phoneConn.hardwareId = 'HWREBOOT01';
      phoneConn.ip = opts.serial.split(':')[0];
      phoneConn.deviceType = 'phone';
      phoneConn.deviceInfo = {
        mobileDeviceName: 'vivo X300 Pro',
        hardwareId: 'HWREBOOT01',
        deviceType: 'phone',
        wlanIp: phoneConn.ip,
      };
      return phoneConn.getSnapshot();
    }
    return origConnect(opts);
  };

  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  // Capture SSE wireless-adb-hint
  let sseRaw = '';
  const sseReq = http.get(`http://127.0.0.1:${port}/api/events`, (res) => {
    res.on('data', (chunk) => { sseRaw += chunk.toString('utf8'); });
  });
  await new Promise((r) => setTimeout(r, 80));

  try {
    // Seed saved device with OLD IP and OLD port
    app.savedDevices.recordConnected(
      {
        status: 'connected',
        mode: 'adb',
        serial: '192.168.10.101:31111',
        hardwareId: 'HWREBOOT01',
        ip: '192.168.10.101',
        deviceType: 'phone',
        deviceInfo: {
          mobileDeviceName: 'vivo X300 Pro',
          hardwareId: 'HWREBOOT01',
          deviceType: 'phone',
          wlanIp: '192.168.10.101',
        },
      },
      { adbBinding: { hardwareId: 'HWREBOOT01', serial: '192.168.10.101:31111', wirelessSerial: '192.168.10.101:31111', transport: 'wireless' } }
    );

    // 3a. Guard: autoWirelessAdb=false must skip auto-reconnect
    await new Promise((resolve) => {
      const data = Buffer.from(JSON.stringify({ autoWirelessAdb: false }));
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/api/app/prefs', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } },
        (res) => { res.resume(); res.on('end', resolve); }
      );
      req.write(data);
      req.end();
    });
    const skippedDisabled = await app.handleDiscoveredMdnsService({
      name: 'adb-HWREBOOT01-r1',
      ip: '192.168.10.222',
      port: 44444,
      serial: '192.168.10.222:44444',
      hardwareId: 'HWREBOOT01',
    });
    assert.strictEqual(skippedDisabled.reason, 'disabled');
    assert.strictEqual(connectedSerials.length, 0);

    // Re-enable autoWirelessAdb
    await new Promise((resolve) => {
      const data = Buffer.from(JSON.stringify({ autoWirelessAdb: true }));
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/api/app/prefs', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } },
        (res) => { res.resume(); res.on('end', resolve); }
      );
      req.write(data);
      req.end();
    });

    // 3b. Saved device offline after reboot (NEW IP & NEW port) -> auto reconnect + stale cleanup + saved update
    const rSaved = await app.handleDiscoveredMdnsService({
      name: 'adb-HWREBOOT01-r2',
      ip: '192.168.10.222',
      port: 44444,
      serial: '192.168.10.222:44444',
      hardwareId: 'HWREBOOT01',
    });
    assert.strictEqual(rSaved.ok, true);
    assert.strictEqual(rSaved.path, 'saved-reconnect');
    assert.strictEqual(rSaved.serial, '192.168.10.222:44444');
    assert.ok(disconnectedSerials.includes('192.168.10.101:31111'), 'Old wireless serial must be cleaned up');
    const updatedSaved = app.savedDevices.list().find((d) => d.hardwareId === 'HWREBOOT01');
    assert.strictEqual(updatedSaved.wlanIp, '192.168.10.222');
    assert.strictEqual(updatedSaved.wirelessSerial, '192.168.10.222:44444');

    // 3c. Already-connected 10380 slot rebinds onto new IP/port without duplicate slot
    liveDevices = [];
    app.adbBindings.delete('phone');
    phoneConn.status = 'connected';
    phoneConn.mode = 'lan';
    phoneConn.ip = '192.168.10.233';
    phoneConn.hardwareId = 'HWREBOOT01';
    phoneConn.deviceInfo = { mobileDeviceName: 'vivo X300 Pro', hardwareId: 'HWREBOOT01', deviceType: 'phone', wlanIp: '192.168.10.233' };
    const rRebind = await app.handleDiscoveredMdnsService({
      name: 'adb-HWREBOOT01-r3',
      ip: '192.168.10.233',
      port: 45555,
      serial: '192.168.10.233:45555',
      hardwareId: 'HWREBOOT01',
    });
    assert.strictEqual(rRebind.ok, true);
    assert.strictEqual(rRebind.path, 'slot-rebind');
    assert.strictEqual(rRebind.slot, 'phone');
    assert.strictEqual(app.adbBindings.get('phone').wirelessSerial, '192.168.10.233:45555');

    // 3d. 10380 connected with NO mDNS broadcast emits wireless-adb-hint capped at MAX_WIRELESS_ADB_NOT_FOUND_HINTS (2)
    liveDevices = [];
    app.adbBindings.delete('phone');
    app.adbManager.connectWireless = async () => { throw new Error('ECONNREFUSED'); };
    await app.autoConnectWirelessAdbForSlot('phone', phoneConn, { force: false, bypassThrottle: true });
    await app.autoConnectWirelessAdbForSlot('phone', phoneConn, { force: false, bypassThrottle: true });
    await new Promise((r) => setTimeout(r, 80));
    const hintCount = (sseRaw.match(/event:\s*wireless-adb-hint/g) || []).length;
    assert.strictEqual(hintCount, 1, 'wireless-adb-hint must be emitted once per connection session');
    assert.strictEqual(app.appPrefs.get().wirelessAdbNotFoundHintCount, 1);

    // 3d-1. Reconnect emits 2nd time, then 3rd+ reconnect must be silently muted while persisted count stays at 2
    app.clearWirelessAdbHintsForSlot?.('phone');
    // Simulate disconnect/reconnect clearing session hints
    phoneConn.status = 'disconnected';
    phoneConn.emit('state', phoneConn.getSnapshot());
    phoneConn.status = 'connected';
    await app.autoConnectWirelessAdbForSlot('phone', phoneConn, { force: false, bypassThrottle: true });
    await new Promise((r) => setTimeout(r, 60));
    assert.strictEqual((sseRaw.match(/event:\s*wireless-adb-hint/g) || []).length, 2, '2nd not-found reconnect must still emit');
    assert.strictEqual(app.appPrefs.get().wirelessAdbNotFoundHintCount, 2);

    phoneConn.status = 'disconnected';
    phoneConn.emit('state', phoneConn.getSnapshot());
    phoneConn.status = 'connected';
    await app.autoConnectWirelessAdbForSlot('phone', phoneConn, { force: false, bypassThrottle: true });
    await new Promise((r) => setTimeout(r, 60));
    assert.strictEqual((sseRaw.match(/event:\s*wireless-adb-hint/g) || []).length, 2, '3rd not-found reconnect must be suppressed');
    assert.strictEqual(app.appPrefs.get().wirelessAdbNotFoundHintCount, 2);

    // 3d-2. When mDNS DOES discover a port but connectWireless fails (TLS unpaired), emit unpaired hint even after not-found cap
    sseRaw = '';
    app.adbManager.listMdnsConnectServices = async () => [
      {
        name: 'adb-HWREBOOT01-r9',
        serviceType: '_adb-tls-connect._tcp',
        ip: '192.168.10.233',
        port: 49999,
        serial: '192.168.10.233:49999',
        hardwareId: 'HWREBOOT01',
      },
    ];
    await app.autoConnectWirelessAdbForSlot('phone', phoneConn, { force: false, bypassThrottle: true });
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(sseRaw.includes('"kind":"unpaired"'), 'Must emit unpaired hint when mDNS port exists but TLS handshake fails');
    assert.ok(sseRaw.includes('配对码'), 'Unpaired hint must instruct user to pair with pairing code');
    assert.ok(!sseRaw.includes('未发现无线调试端口'), 'Must NOT falsely say not found when mDNS discovered a port');

    // 3d-3. Toggling autoWirelessAdb false -> true resets wirelessAdbNotFoundHintCount back to 0
    await new Promise((resolve) => {
      const data = Buffer.from(JSON.stringify({ autoWirelessAdb: false }));
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/api/app/prefs', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } },
        (res) => { res.resume(); res.on('end', resolve); }
      );
      req.write(data);
      req.end();
    });
    await new Promise((resolve) => {
      const data = Buffer.from(JSON.stringify({ autoWirelessAdb: true }));
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/api/app/prefs', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } },
        (res) => { res.resume(); res.on('end', resolve); }
      );
      req.write(data);
      req.end();
    });
    assert.strictEqual(app.appPrefs.get().wirelessAdbNotFoundHintCount, 0, 'Re-enabling autoWirelessAdb must reset not-found hint count');

    // 3e. Guard: autoConnectSuspended blocks passive mDNS reconnect
    await new Promise((resolve) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: '/api/app/command/disconnect-all', method: 'POST' }, (res) => {
        res.resume();
        res.on('end', resolve);
      });
      req.end();
    });
    const skippedSusp = await app.handleDiscoveredMdnsService({
      name: 'adb-HWREBOOT01-r4',
      ip: '192.168.10.244',
      port: 46666,
      serial: '192.168.10.244:46666',
      hardwareId: 'HWREBOOT01',
    });
    assert.strictEqual(skippedSusp.reason, 'auto-connect-suspended');

    // 3f. UI SSE listener exists and does not duplicate backend pushLog
    const idxHtml = readFrontendBundle();
    const hintIdx = idxHtml.indexOf("es.addEventListener('wireless-adb-hint'");
    assert.ok(hintIdx > 0);
    const hintBlock = idxHtml.slice(hintIdx, hintIdx + 420);
    assert.ok(hintBlock.includes('showToast('));
    assert.ok(!hintBlock.includes('appendLog('), 'wireless-adb-hint listener must not duplicate backend pushLog');
    assert.ok(!idxHtml.includes('存储：已用 ${formatBytes(used)}'), 'heroStorage must not duplicate storage/battery text');
  } finally {
    sseReq.destroy();
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testCodeReviewBatch1Fixes() {
  const rootDir = path.join(__dirname, '..', '..');
  const { AiAssistantService } = require('../../src/ai-assistant');
  const { searchLocalCaches } = require('../../src/global-search');
  const { buildContentDisposition } = require('../../src/note-export');

  // 1. public/index.html: zero broken toast() calls and safe webview attributes
  const idxHtml = readFrontendBundle();
  assert.strictEqual((idxHtml.match(/\btoast\(/g) || []).length, 0, 'Stylus must not call undefined toast()');
  assert.ok(idxHtml.includes('function showStylusToast('));
  assert.ok(!idxHtml.includes("setAttribute('nodeintegration', 'false')"), 'Must not use boolean nodeintegration attribute');
  assert.ok(idxHtml.includes("setAttribute('webpreferences', 'contextIsolation=yes,nodeIntegration=no,sandbox=yes')"));

  // 2. electron/main.js: will-attach-webview guard
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  assert.ok(mainJs.includes("contents.on('will-attach-webview'"));
  assert.ok(mainJs.includes('webPreferences.sandbox = true'));
  assert.ok(mainJs.includes('webPreferences.nodeIntegration = false'));

  // 3. VivoBtHelper.cs: x64-safe WSADATA buffer and WSACleanup
  const btCs = fs.readFileSync(path.join(rootDir, 'scripts', 'bt-helper', 'VivoBtHelper.cs'), 'utf8');
  assert.ok(btCs.includes('new byte[512]'), 'WSADATA buffer must be >= 408 bytes on x64');
  assert.ok(!btCs.includes('new byte[400]'));
  assert.ok(btCs.includes('WSACleanup()'));

  // 4. scripts/build-exe.js: packager fallback ignores sensitive dirs
  const buildExeJs = fs.readFileSync(path.join(rootDir, 'scripts', 'build-exe.js'), 'utf8');
  assert.ok(/dist\|test\|scripts\|vendor\|data\|release/.test(buildExeJs), 'packager fallback must ignore data and release');

  // 5. src/server.js: main() destructures extTouchInput
  const serverJs = fs.readFileSync(path.join(rootDir, 'src', 'server.js'), 'utf8');
  const mainIdx = serverJs.indexOf('async function main()');
  assert.ok(mainIdx > 0);
  const mainTail = serverJs.slice(mainIdx, mainIdx + 1200);
  assert.ok(mainTail.includes('extTouchInput'), 'main() must destructure extTouchInput for shutdown()');

  // 6. VivoAccountManager.getStatus()
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-batch1-'));
  try {
    const acct = new VivoAccountManager({ storePath: path.join(tmpDir, 'account.json') });
    const loggedOut = acct.getStatus();
    assert.strictEqual(loggedOut.loggedIn, false);
    assert.strictEqual(loggedOut.userId, '');
    acct.account = { openId: 'oid-1', userId: 'uid-1', phone: '13800000000', nickName: 'tester', token: 'secret' };
    const loggedIn = acct.getStatus();
    assert.strictEqual(loggedIn.loggedIn, true);
    assert.strictEqual(loggedIn.openId, 'oid-1');
    assert.strictEqual(loggedIn.token, undefined);

    // 7. buildContentDisposition inline vs attachment & escaping
    assert.ok(buildContentDisposition('demo.pdf', 'inline').startsWith('inline;'));
    assert.ok(buildContentDisposition('demo.pdf', 'attachment').startsWith('attachment;'));
    assert.ok(buildContentDisposition('demo.pdf', 'evil').startsWith('attachment;'));
    const trickyDisp = buildContentDisposition('a\\b;c.pdf', 'inline');
    assert.ok(!/filename="[^"]*\\[^"]*"/.test(trickyDisp), 'asciiFallback must escape backslashes');
    assert.ok(!/filename="[^"]*;[^"]*"/.test(trickyDisp), 'asciiFallback must escape semicolons');

    // 8. searchLocalCaches: ev.dtStart, n.noteBookGuid, recorder transcriptText/summaryText
    const searchRes = await searchLocalCaches({
      query: '会议',
      notesManager: {
        notes: [{ guid: 'n1', title: '会议纪要', content: '内容', noteBookGuid: 'nb-99', updateTime: 2000 }],
        documents: [],
      },
      calendarManager: {
        events: [{ guid: 'e1', title: '会议提醒', dtStart: 1735550000000 }],
      },
      recorderManager: {
        getList: () => [{ id: 'r1', title: '录音1', fileName: 'rec.m4a', transcriptText: '今天的会议安排', summaryText: '总结' }],
      },
    });
    assert.strictEqual(searchRes.notes[0].notebookGuid, 'nb-99');
    assert.strictEqual(searchRes.calendar[0].startTime, 1735550000000);
    assert.strictEqual(searchRes.recorder.length, 1);
    assert.ok(searchRes.recorder[0].snippet.includes('总结'));

    // 9. AiAssistantService: OriginOS attachment guard + apiKey exfiltration + SSRF guard
    let seenAuthHeader = null;
    const aiSvc = new AiAssistantService({
      configPath: path.join(tmpDir, 'ai-config.json'),
      fetchImpl: async (_url, opts) => {
        seenAuthHeader = (opts && opts.headers && opts.headers.Authorization) || null;
        return {
          ok: true,
          headers: { get: () => 'application/json' },
          text: async () => JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }),
        };
      },
      notesManager: {
        getNoteDetail: async (guid) => {
          if (guid === 'with-img') return { guid, title: 'T', content: '<vnote-image id="1"></vnote-image>', noteBookGuid: '0' };
          if (guid === 'with-res') return { guid, title: 'T', content: '<p>hi</p>', resources: [{ id: 'r1' }], noteBookGuid: '0' };
          return { guid, title: 'T', content: '<p>plain</p>', noteBookGuid: '0' };
        },
        saveNote: async (p) => p,
      },
    });
    aiSvc.updateConfig({ baseUrl: 'https://primary.invalid/v1', apiKey: 'sk-saved-secret', model: 'm1' });
    // Different origin without explicit apiKey MUST NOT leak saved apiKey
    seenAuthHeader = 'sentinel';
    await aiSvc.testConnection({ baseUrl: 'https://other.invalid/v1' });
    assert.strictEqual(seenAuthHeader, null, 'Must not send saved apiKey to a different origin');
    // Same origin without explicit apiKey keeps saved apiKey
    seenAuthHeader = null;
    await aiSvc.testConnection({ baseUrl: 'https://primary.invalid/v2' });
    assert.strictEqual(seenAuthHeader, 'Bearer sk-saved-secret');
    // Metadata IP rejected
    await assert.rejects(() => aiSvc.testConnection({ baseUrl: 'http://169.254.169.254/latest/meta-data' }), /HTTPS|链路本地/);
    await assert.rejects(() => aiSvc.testConnection({ baseUrl: 'https://169.254.169.254' }), /链路本地/);
    // Changing config baseUrl origin clears stored apiKey unless explicitly provided
    aiSvc.updateConfig({ baseUrl: 'https://moved.invalid/v1' });
    assert.strictEqual(aiSvc.configStore.getRaw().apiKey, '');
    // OriginOS attachment guard
    const readImg = await aiSvc.tools.find((t) => t.name === 'read_note').execute({ guid: 'with-img' });
    assert.strictEqual(readImg.hasAttachments, true);
    const editTool = aiSvc.tools.find((t) => t.name === 'edit_note');
    await assert.rejects(() => editTool.prepare({ guid: 'with-img', mode: 'replace', markdown: 'new' }), /附件/);
    await assert.rejects(() => editTool.prepare({ guid: 'with-res', mode: 'replace', markdown: 'new' }), /附件/);

    // 10. DeviceRegistry.ensureSlot sets conn.slot + createAppServer wiring + malformed URL
    const pcModeStartCalls = [];
    const app = createAppServer({
      callbackPort: 0,
      appPrefsPath: path.join(tmpDir, 'prefs.json'),
      aiConfigPath: path.join(tmpDir, 'srv-ai.json'),
      savedDevicesPath: path.join(tmpDir, 'saved.json'),
      relayConfigPath: path.join(tmpDir, 'relay.json'),
      cloudOptions: { storePath: path.join(tmpDir, 'cloud.json') },
      keyMouseOptions: { configPath: path.join(tmpDir, 'km.json') },
      cameraShareOptions: { configPath: path.join(tmpDir, 'cam.json') },
      pcModeOptions: { configPath: path.join(tmpDir, 'pm.json') },
      stylusOptions: { configPath: path.join(tmpDir, 'stylus.json') },
      enableMdnsWatcher: false,
    });
    app.pcMode.start = async (conn, opts) => {
      pcModeStartCalls.push({ conn, opts });
      return { running: true, slots: {} };
    };
    const dyn = app.registry.ensureSlot('phone-2');
    assert.strictEqual(dyn.connector.slot, 'phone-2');
    const st = app.aiAssistant.getAppStatus();
    const entry2 = st.devices.find((d) => d.slot === 'phone-2');
    assert.ok(entry2, 'aiAssistant.getAppStatus must expose real slot names');
    await app.aiAssistant.featureActions.toggleFeature({ feature: 'pcmode', enabled: true, slot: 'phone' });
    assert.strictEqual(pcModeStartCalls.length, 1);
    assert.strictEqual(pcModeStartCalls[0].conn, app.connectors.phone, 'toggleFeature(pcmode) must pass VivoConnector');

    const port = await listenWithRetry(app.server, 0);
    try {
      const logRes = await new Promise((resolve, reject) => {
        http.get({ hostname: '127.0.0.1', port, path: '/api/logs/export' }, (res) => {
          let buf = '';
          res.on('data', (c) => { buf += c; });
          res.on('end', () => resolve({ status: res.statusCode, content: buf }));
        }).on('error', reject);
      });
      assert.strictEqual(logRes.status, 200);
      assert.ok(logRes.content.includes('phone-2:'), 'exported logs must include real slot name');
      assert.ok(!logRes.content.includes('设备槽位: ?:'), 'exported logs must not emit ?: slot');

      // Malformed request URL returns 400 instead of unhandled rejection
      const badUrlResp = await new Promise((resolve, reject) => {
        const s = net.connect(port, '127.0.0.1', () => {
          s.write('GET http://[invalid/path HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
        });
        let raw = '';
        s.on('data', (c) => { raw += c.toString('utf8'); });
        s.on('end', () => resolve(raw));
        s.on('error', reject);
      });
      assert.ok(badUrlResp.includes('400 Bad Request'), `Expected 400 for malformed URL, got: ${badUrlResp.slice(0, 80)}`);
    } finally {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testCodeReviewBatch2SecurityFixes() {
  const rootDir = path.join(__dirname, '..', '..');
  const { isAllowedLoopbackHost, isAllowedSameOriginRequest } = require('../../src/server');
  const { AppPrefsStore } = require('../../src/app-prefs');
  const { ensureWritableDir, filterAllowedDragOutFiles } = require('../../src/data-dir');
  const { WebDavDriveManager, sanitizeDriveLabel, buildMountPoints2Key } = require('../../src/webdav-drive');
  const { VdfsManager } = require('../../src/vdfs-manager');
  const { sanitizeFileName } = require('../../src/file-manager');
  const { createZipBuffer, sanitizeExportFileName } = require('../../src/note-export');
  const { AiAssistantService } = require('../../src/ai-assistant');
  const { VivoAlbumManager, assertAllowedAlbumDomain } = require('../../src/vivo-album');
  const { VivoRecorderManager } = require('../../src/vivo-recorder');
  const { VivoCalendarManager } = require('../../src/vivo-calendar');
  const { VivoNotesManager } = require('../../src/vivo-notes');
  const { VivoEsServiceManager } = require('../../src/service-manager');
  const { generateInnoScript } = require('../../scripts/pack-installer');
  const { buildSetupComponentsScript } = require('../../scripts/pack-release');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-batch2-'));
  try {
    // 1. Host / Origin / Same-Origin checks
    assert.strictEqual(isAllowedLoopbackHost('127.0.0.1:18380'), true);
    assert.strictEqual(isAllowedLoopbackHost('localhost:18380'), true);
    assert.strictEqual(isAllowedLoopbackHost('[::1]:18380'), true);
    assert.strictEqual(isAllowedLoopbackHost('evil.example:18380'), false);
    assert.strictEqual(isAllowedSameOriginRequest({ headers: { host: '127.0.0.1:18380', origin: 'https://evil.example' } }), false);
    assert.strictEqual(isAllowedSameOriginRequest({ headers: { host: '127.0.0.1:18380', 'sec-fetch-site': 'cross-site' } }), false);
    assert.strictEqual(isAllowedSameOriginRequest({ headers: { host: '127.0.0.1:18380', origin: 'http://127.0.0.1:18380' } }), true);
    assert.strictEqual(isAllowedSameOriginRequest({ headers: { host: '127.0.0.1:18380', origin: 'http://127.0.0.1:9999' } }), false);

    // 2. Server enforces Host/Origin/WS-Origin & requireApiAuth & open-native blocklist
    const app = createAppServer({
      callbackPort: 0,
      appPrefsPath: path.join(tmpDir, 'prefs.json'),
      aiConfigPath: path.join(tmpDir, 'ai.json'),
      savedDevicesPath: path.join(tmpDir, 'saved.json'),
      relayConfigPath: path.join(tmpDir, 'relay.json'),
      cloudOptions: { storePath: path.join(tmpDir, 'cloud.json') },
      keyMouseOptions: { configPath: path.join(tmpDir, 'km.json') },
      cameraShareOptions: { configPath: path.join(tmpDir, 'cam.json') },
      pcModeOptions: { configPath: path.join(tmpDir, 'pm.json') },
      stylusOptions: { configPath: path.join(tmpDir, 'stylus.json') },
      enableMdnsWatcher: false,
      requireApiAuth: true,
    });
    const port = await listenWithRetry(app.server, 0);
    try {
      const sendRawHttp = (rawReq) => new Promise((resolve, reject) => {
        const s = net.connect(port, '127.0.0.1', () => s.write(rawReq));
        let out = '';
        s.on('data', (c) => { out += c.toString('utf8'); });
        s.on('end', () => resolve(out));
        s.on('error', reject);
      });
      const evilHost = await sendRawHttp(`GET /api/status HTTP/1.1\r\nHost: evil.example:${port}\r\nConnection: close\r\n\r\n`);
      assert.ok(evilHost.startsWith('HTTP/1.1 403'), `Expected 403 for evil Host, got: ${evilHost.slice(0, 40)}`);
      const evilOrigin = await sendRawHttp(`POST /api/status HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: https://evil.example\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      assert.ok(evilOrigin.startsWith('HTTP/1.1 403'), `Expected 403 for evil Origin, got: ${evilOrigin.slice(0, 40)}`);
      const evilWs = await sendRawHttp(`GET /api/mirror/stream?slot=phone HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: https://evil.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      assert.ok(evilWs.startsWith('HTTP/1.1 403'), `Expected 403 for evil WS Origin, got: ${evilWs.slice(0, 40)}`);
      const unauth = await sendRawHttp(`GET /api/status HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
      assert.ok(unauth.startsWith('HTTP/1.1 401'), `Expected 401 without token, got: ${unauth.slice(0, 40)}`);
      const authed = await sendRawHttp(`GET /api/status HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Vivo-Token: ${app.apiToken}\r\nConnection: close\r\n\r\n`);
      assert.ok(authed.startsWith('HTTP/1.1 200'), `Expected 200 with valid token, got: ${authed.slice(0, 40)}`);
      const exeBody = JSON.stringify({ slot: 'phone', path: '/storage/emulated/0/Download/evil.bat' });
      const exeOpen = await sendRawHttp(`POST /api/fm/open-native HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Vivo-Token: ${app.apiToken}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(exeBody)}\r\nConnection: close\r\n\r\n${exeBody}`);
      assert.ok(exeOpen.startsWith('HTTP/1.1 400'), `Expected 400 for .bat open-native, got: ${exeOpen.slice(0, 40)}`);
      const uncLogBody = JSON.stringify({ targetPath: '\\\\evil.example\\share\\x.log', choosePath: false });
      const uncLog = await sendRawHttp(`POST /api/logs/export HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Vivo-Token: ${app.apiToken}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(uncLogBody)}\r\nConnection: close\r\n\r\n${uncLogBody}`);
      assert.ok(uncLog.startsWith('HTTP/1.1 400'), `Expected 400 for UNC log export, got: ${uncLog.slice(0, 40)}`);

      // Callback server rejects browser Origin
      await app.callbackServer.start();
      const cbPort = app.callbackServer.port;
      if (app.callbackServer.listening && cbPort) {
        const cbEvil = await new Promise((resolve, reject) => {
          const s = net.connect(cbPort, '127.0.0.1', () => {
            s.write(`POST /disconnectDevice HTTP/1.1\r\nHost: 127.0.0.1:${cbPort}\r\nOrigin: https://evil.example\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
          });
          let out = '';
          s.on('data', (c) => { out += c.toString('utf8'); });
          s.on('end', () => resolve(out));
          s.on('error', reject);
        });
        assert.ok(cbEvil.startsWith('HTTP/1.1 403'), `Callback server must reject Origin, got: ${cbEvil.slice(0, 40)}`);
      }
    } finally {
      await app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }

    // 3. AppPrefs MIME allowlist + UNC data dir rejection + dragout check
    const prefs = new AppPrefsStore({ filePath: path.join(tmpDir, 'prefs-mime.json') });
    const updatedPrefs = prefs.update({ wallpaperMime: 'text/html', customFontFile: 'a.ttf', customFontMime: 'text/html' });
    assert.strictEqual(updatedPrefs.wallpaperMime, '');
    assert.strictEqual(updatedPrefs.customFontMime, '');
    assert.strictEqual(ensureWritableDir('\\\\attacker\\share\\dir').ok, false);
    const allowedDir = path.join(tmpDir, 'allowed-drag');
    fs.mkdirSync(allowedDir, { recursive: true });
    const okDrag = path.join(allowedDir, 'ok.txt');
    fs.writeFileSync(okDrag, 'hi', 'utf8');
    assert.strictEqual(filterAllowedDragOutFiles([okDrag, path.join(tmpDir, 'outside.txt')], [allowedDir]).length, 1);

    // 4. WebDAV & VDFS traversal & smart-quote sanitization
    assert.ok(!sanitizeDriveLabel("Alice’s Phone").includes('’'));
    assert.ok(!buildMountPoints2Key(1234, 'a\\b\\c').includes('\\c'));
    const davSrc = fs.readFileSync(path.join(rootDir, 'src', 'webdav-drive.js'), 'utf8');
    assert.ok(!davSrc.includes("spawn('cmd.exe', ['/c', 'start'"), 'webdav-drive must not use cmd.exe /c start');
    assert.ok(davSrc.includes('VIVO_DRV_LABEL'), 'webdav-drive must pass drive label via env var');
    const dav = new WebDavDriveManager({ port: 0 });
    dav.slots.phone = { mounted: true, driveLetter: 'V:' };
    assert.throws(() => dav.mapRemotePathToDrivePath('phone', '/storage/emulated/0/../../Windows/win.ini'), /非法虚拟盘路径/);
    const vdfs = new VdfsManager({ desPath: path.join(tmpDir, 'vdfs') });
    assert.throws(() => vdfs.buildVirtualFilePath('phone', '../../etc/passwd'), /非法 VDFS 路径/);

    // 5. ADB storage guard & adb-music shell metachar rejection
    const adb = new AdbManager();
    await assert.rejects(() => adb.deletePaths('FAKE', ['/storage/']), /安全保护/);
    await assert.rejects(() => adb.deletePaths('FAKE', ['/storage/emulated/']), /安全保护/);

    // 6. FileManager sanitizeFileName & Zip Slip
    assert.notStrictEqual(sanitizeFileName('..'), '..');
    assert.ok(/^_CON/i.test(sanitizeFileName('CON.txt')));
    assert.ok(/^_NUL/i.test(sanitizeExportFileName('NUL.md')));
    assert.throws(() => createZipBuffer([{ name: '../evil.txt', data: Buffer.from('x') }]), /穿越/);

    // 7. AI blocked patterns (.env / *.pem) + Demo mode execute guard
    const aiSvc = new AiAssistantService({
      configPath: path.join(tmpDir, 'ai-sec.json'),
      appPrefs: { get: () => ({ demoMode: false }) },
    });
    const aiDir = path.join(tmpDir, 'ai-root');
    fs.mkdirSync(aiDir, { recursive: true });
    aiSvc.updateConfig({ allowedPcDirs: [aiDir] });
    assert.throws(() => aiSvc.resolveAllowedPcPath(path.join(aiDir, '.env')), /敏感/);
    assert.throws(() => aiSvc.resolveAllowedPcPath(path.join(aiDir, 'cert.pem')), /敏感/);
    let demoFlag = false;
    let execRan = false;
    const aiDemo = new AiAssistantService({
      configPath: path.join(tmpDir, 'ai-demo.json'),
      appPrefs: { get: () => ({ demoMode: demoFlag }) },
    });
    aiDemo.pendingActions.set('act-1', {
      actionId: 'act-1',
      sessionId: 'default',
      toolCallId: 'tc-1',
      toolName: 'pc_delete',
      args: { path: 'x' },
      status: 'pending',
      expiresAt: Date.now() + 60000,
    });
    aiDemo.tools = [{ name: 'pc_delete', execute: async () => { execRan = true; return { ok: true }; } }];
    aiDemo._runToolLoop = async () => ({});
    demoFlag = true;
    await aiDemo._executeDecision({ sessionId: 'default', actionId: 'act-1', decision: 'approve' });
    assert.strictEqual(execRan, false, 'Demo mode must block pre-queued action execution');
    assert.strictEqual(aiDemo.pendingActions.get('act-1').status, 'failed');

    // 8. Cloud account isolation & domain allowlist
    assert.throws(() => assertAllowedAlbumDomain('http://album-cdn.vivo.com.cn/foo'), /HTTPS/);
    const notesMgr = new VivoNotesManager({ gatewayOrigin: 'https://psuite.vivo.com.cn' });
    notesMgr.notes = [{ guid: 'n1' }];
    notesMgr._stsCache = { openId: 'o1', token: 't1', expiresAt: Date.now() + 60000 };
    notesMgr.clearAccountState();
    assert.strictEqual(notesMgr.notes.length, 0);
    assert.strictEqual(notesMgr._stsCache.token, '');
    const albumMgr = new VivoAlbumManager({ gatewayOrigin: 'https://psuite.vivo.com.cn' });
    albumMgr._stsToken = 'tok';
    albumMgr._itemMap.set('m1', { metaId: 'm1' });
    albumMgr.clearAccountState();
    assert.strictEqual(albumMgr._stsToken, '');
    assert.strictEqual(albumMgr._itemMap.size, 0);
    const recMgr = new VivoRecorderManager({ gatewayOrigin: 'https://psuite.vivo.com.cn' });
    await assert.rejects(() => recMgr.resolveAudioDomain('rec1', 'https://evil.example'), /不支持的云端录音域名/);
    assert.strictEqual(recMgr._domainCache.has('rec1'), false, 'Rejected domain must not poison _domainCache');
    recMgr.cloudRecords = [{ id: '1' }];
    recMgr.clearAccountState();
    assert.strictEqual(recMgr.cloudRecords.length, 0);
    const calMgr = new VivoCalendarManager({ gatewayOrigin: 'https://psuite.vivo.com.cn' });
    calMgr.events = [{ guid: 'e1' }];
    calMgr.clearAccountState();
    assert.strictEqual(calMgr.events.length, 0);

    // 9. ServiceManager, packaging scripts, and frontend XSS hardening checks
    const svcSrc = fs.readFileSync(path.join(rootDir, 'src', 'service-manager.js'), 'utf8');
    assert.ok(!svcSrc.includes('E:\\\\vivo\\\\pcsuite'), 'Must remove hardcoded E:\\vivo\\pcsuite fallback');
    assert.ok(svcSrc.includes('-EncodedCommand'));
    const setupPs = buildSetupComponentsScript();
    assert.ok(setupPs.includes('-LiteralPath $src'));
    assert.ok(setupPs.includes('winmemorycleaner.exe'));
    const iss = generateInnoScript({
      appVersion: '1.3.7\r\nEvilDirective=1',
      tag: 'v1.3.7',
      sourceDir: tmpDir,
      outputDir: tmpDir,
      outputBaseName: 'test',
    });
    assert.ok(!/^\s*EvilDirective=/m.test(iss), 'Newlines must be stripped so EvilDirective cannot become its own INI directive');

    const mainSrc = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
    assert.ok(mainSrc.includes("contents.on('will-navigate'"));
    const mirrorHtml = fs.readFileSync(path.join(rootDir, 'public', 'mirror.html'), 'utf8');
    assert.ok(!mirrorHtml.includes('overlayMsg.innerHTML = `<div>解码器重置中'));
    const indexHtml = readFrontendBundle();
    assert.ok(indexHtml.includes('function sanitizeNoteDomTree('));
    assert.ok(indexHtml.includes("new DOMParser().parseFromString(raw, 'text/html')"));
    assert.ok(!indexHtml.includes("onclick=\"relayCopyCode("));
    assert.ok(!indexHtml.includes("onclick=\"connectStylusBle("));
    assert.ok(!indexHtml.includes("onclick=\"connectTwsDevice("));
    const relayHtml = fs.readFileSync(path.join(rootDir, 'public', 'relay-popup.html'), 'utf8');
    assert.ok(!relayHtml.includes("onclick=\"copyCode("));
    const aiHtml = fs.readFileSync(path.join(rootDir, 'public', 'ai-assistant.html'), 'utf8');
    assert.ok(!aiHtml.includes("onclick=\"decideAction("));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testCodeReviewBatch3StabilityAndLeaks() {
  const rootDir = path.join(__dirname, '..', '..');
  const { EventEmitter } = require('events');
  const { Readable } = require('stream');
  const net = require('net');
  const { VivoConnector } = require('../../src/vivo-connector');
  const { SimpleWebSocket } = require('../../src/ws-client');
  const { WebMirrorManager, parseWsClientFrames, buildWsServerFrame } = require('../../src/web-mirror');
  const { WebExtScreenManager } = require('../../src/web-ext-screen');
  const { ScrcpyAudioParser } = require('../../src/scrcpy-mirror');
  const { ExtTouchInputBridge } = require('../../src/ext-touch-input');
  const { VivoRemotePcService } = require('../../src/remote-pc');
  const { parseMdnsResponsePacket, extractMdnsConnectServices } = require('../../src/adb-manager');
  const { extractTarResponseStream } = require('../../src/file-manager');
  const { TaskRelayManager } = require('../../src/task-relay');
  const { expandUpcomingOccurrences, zonedLocalToUtcMs } = require('../../src/calendar-reminder');
  const { VivoCalendarManager } = require('../../src/vivo-calendar');
  const { AiAssistantService } = require('../../src/ai-assistant');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-batch3-'));
  try {
    // 1. VivoConnector: resetState() must NOT reset _connectSeq
    const conn = new VivoConnector();
    conn._connectSeq = 5;
    conn.resetState();
    assert.strictEqual(conn._connectSeq, 5, 'resetState() must preserve monotonic _connectSeq');

    // 2. SimpleWebSocket: pre-handshake close() destroys socket without WS close frame;
    //    piggybacked frame in 101 packet delivered via microtask after open listener
    await new Promise((resolve, reject) => {
      const srv = net.createServer((sock) => {
        sock.once('data', (reqBuf) => {
          const m = /Sec-WebSocket-Key:\s*(\S+)/i.exec(reqBuf.toString('utf8'));
          if (!m) return sock.destroy();
          const accept = crypto.createHash('sha1').update(`${m[1]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
          const httpResp = Buffer.from(
            `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
            'utf8'
          );
          const firstFrame = buildWsServerFrame(0x1, Buffer.from('piggyback-ok', 'utf8'));
          sock.write(Buffer.concat([httpResp, firstFrame]));
        });
      });
      srv.listen(0, '127.0.0.1', () => {
        const port = srv.address().port;
        const ws = new SimpleWebSocket(`ws://127.0.0.1:${port}/`);
        let gotMsg = '';
        ws.once('open', () => {
          // Attach message listener inside open (simulates async caller)
          ws.on('message', (msg) => {
            gotMsg = String(msg);
            ws.close();
            srv.close(() => {
              if (gotMsg === 'piggyback-ok') resolve();
              else reject(new Error(`Unexpected piggyback msg: ${gotMsg}`));
            });
          });
        });
        ws.once('error', (err) => srv.close(() => reject(err)));
      });
    });

    await new Promise((resolve, reject) => {
      let received = Buffer.alloc(0);
      const srv = net.createServer((sock) => {
        sock.on('data', (d) => { received = Buffer.concat([received, d]); });
        sock.on('close', () => {
          srv.close(() => {
            // Must NOT contain a masked RFC 6455 close frame (0x88 0x82 ...)
            const hasCloseFrame = received.includes(Buffer.from([0x88, 0x82]));
            if (hasCloseFrame) reject(new Error('Pre-handshake close() sent WS close frame over HTTP'));
            else resolve();
          });
        });
      });
      srv.listen(0, '127.0.0.1', () => {
        const port = srv.address().port;
        const ws = new SimpleWebSocket(`ws://127.0.0.1:${port}/`);
        setTimeout(() => ws.close(1000, 'cancel'), 20);
      });
    });

    // 3. parseWsClientFrames rejects oversized payload with 1009 (0x03, 0xf1)
    {
      const state = { buf: Buffer.alloc(0) };
      const oversizedHdr = Buffer.alloc(10);
      oversizedHdr[0] = 0x82;
      oversizedHdr[1] = 0xff; // masked + 64-bit length
      oversizedHdr.writeBigUInt64BE(BigInt(9 * 1024 * 1024), 2);
      const frames = [];
      parseWsClientFrames(state, oversizedHdr, (op, payload) => frames.push({ op, payload }));
      assert.strictEqual(frames.length, 1);
      assert.strictEqual(frames[0].op, 0x8);
      assert.strictEqual(frames[0].payload.readUInt16BE(0), 1009);
    }

    // 4. WebMirrorManager & WebExtScreenManager backpressure & pendingViewers cleanup
    {
      const wm = new WebMirrorManager();
      const slowSock = { destroyed: false, writable: true, writableLength: 3 * 1024 * 1024, wrote: 0, write() { this.wrote++; }, destroy() { this.destroyed = true; }, end() { this.destroyed = true; } };
      const stalledSock = { destroyed: false, writable: true, writableLength: 17 * 1024 * 1024, wrote: 0, write() { this.wrote++; }, destroy() { this.destroyed = true; }, end() { this.destroyed = true; } };
      const fakeSess = { viewers: new Set([slowSock, stalledSock]) };
      wm._broadcastBinary(fakeSess, Buffer.from([0, 1, 2, 3])); // delta frame
      assert.strictEqual(slowSock.wrote, 0, 'Delta frame must be dropped when writableLength > 2MB');
      assert.strictEqual(stalledSock.destroyed, true, 'Stalled viewer > 16MB must be destroyed');
      assert.strictEqual(fakeSess.viewers.has(stalledSock), false);
      wm._broadcastBinary(fakeSess, Buffer.from([2, 1, 2, 3])); // audio frame
      assert.strictEqual(slowSock.wrote, 0, 'Audio frame must be dropped when writableLength > 512KB');
      const pendSock = { destroyed: false, ended: false, end() { this.ended = true; this.destroyed = true; } };
      wm.pendingViewers.set('phone', new Set([pendSock]));
      wm.stop('phone');
      assert.strictEqual(pendSock.ended, true, 'WebMirrorManager.stop must close pendingViewers');

      const wext = new WebExtScreenManager();
      const extSlow = { destroyed: false, writable: true, writableLength: 3 * 1024 * 1024, wrote: 0, write() { this.wrote++; }, destroy() { this.destroyed = true; } };
      const extSess = { viewers: new Set([extSlow]) };
      wext._broadcastBinary(extSess, Buffer.from([0, 9, 9]));
      assert.strictEqual(extSlow.wrote, 0, 'WebExtScreenManager must drop delta > 2MB');
      const extPend = { destroyed: false, ended: false, end() { this.ended = true; this.destroyed = true; } };
      wext.pendingViewers.set('pad', new Set([extPend]));
      wext.stop('pad');
      assert.strictEqual(extPend.ended, true, 'WebExtScreenManager.stop must close pendingViewers');
    }

    // 5. ScrcpyAudioParser disables & clears buffer on oversized packet
    {
      let errSeen = null;
      const parser = new ScrcpyAudioParser({ onError: (e) => { errSeen = e; } });
      const hdr = Buffer.alloc(16);
      hdr.writeUInt32BE(0x6f707573, 0); // codecId
      hdr.writeBigUInt64BE(0n, 4); // ptsAndFlags
      hdr.writeUInt32BE(20 * 1024 * 1024, 12); // oversized packetSize
      parser.push(hdr);
      assert.ok(errSeen, 'Oversized audio packet must trigger onError');
      assert.strictEqual(parser._disabled, true);
      assert.strictEqual(parser._buf.length, 0);
    }

    // 6. ExtTouchInputBridge serializes down before up even when down awaits rect query
    {
      const writes = [];
      const bridge = new ExtTouchInputBridge({ helperPath: 'nonexistent.exe' });
      bridge._ensureChild = () => true;
      bridge._child = { stdin: { writable: true, write: (line) => writes.push(line.trim()) } };
      bridge._queryWinRect = async () => {
        await new Promise((r) => setTimeout(r, 30));
        return { x: 0, y: 0, width: 1000, height: 1000 };
      };
      bridge._winRectCache.set(42, { rect: { x: 0, y: 0, width: 1000, height: 1000 }, ts: Date.now() });
      const sess = { allowTouch: true, windowHwnd: 42, targetBounds: { x: 0, y: 0, width: 1000, height: 1000 } };
      await Promise.all([
        bridge.handleTouchEvent('pad', sess, { action: 'down', x: 0.5, y: 0.5 }),
        bridge.handleTouchEvent('pad', sess, { action: 'up', x: 0.5, y: 0.5 }),
      ]);
      assert.ok(writes[0].startsWith('DOWN '), `Expected DOWN first, got: ${JSON.stringify(writes)}`);
      assert.ok(writes[1].startsWith('UP '), `Expected UP second, got: ${JSON.stringify(writes)}`);
    }

    // 7. VivoRemotePcService: stop() mid-start cancels spawn; old child exit does not kill new pipe
    {
      let spawnedCount = 0;
      const svc = new VivoRemotePcService({
        dataDir: tmpDir,
        spawnFn: () => {
          spawnedCount += 1;
          const c = new EventEmitter();
          c.kill = () => {};
          c.killed = false;
          c.exitCode = null;
          return c;
        },
      });
      svc.detectDepends = async () => {
        await new Promise((r) => setTimeout(r, 40));
        return { dependsAvailable: true, dependsDir: tmpDir, serviceExePath: path.join(tmpDir, 'svc.exe') };
      };
      svc.registerDevice = async () => ({ deviceNo: '123' });
      const startP = svc.start();
      await new Promise((r) => setTimeout(r, 10));
      await svc.stop();
      await startP;
      assert.strictEqual(spawnedCount, 0, 'stop() during start() must prevent spawning child');
    }

    // 8. mDNS parser TTL & SRV rdlen > 6; extractMdnsConnectServices filters strict ttl===0
    {
      const encName = (name) => {
        const parts = [];
        for (const lbl of name.split('.')) {
          const b = Buffer.from(lbl, 'utf8');
          parts.push(Buffer.from([b.length]), b);
        }
        parts.push(Buffer.from([0]));
        return Buffer.concat(parts);
      };
      const hdr = Buffer.alloc(12);
      hdr.writeUInt16BE(2, 6); // anCount = 2
      const ptrName = encName('_adb-tls-connect._tcp.local');
      const ptrTarget = encName('dev1._adb-tls-connect._tcp.local');
      const ptrRr = Buffer.concat([ptrName, Buffer.from([0, 12, 0, 1, 0, 0, 0, 0]), (() => { const l = Buffer.alloc(2); l.writeUInt16BE(ptrTarget.length); return l; })(), ptrTarget]);
      const srvRr = Buffer.concat([ptrTarget, Buffer.from([0, 33, 0, 1, 0, 0, 0, 120, 0, 6, 0, 0, 0, 0, 0x99, 0x99])]); // rdlen === 6 (invalid)
      const recs = parseMdnsResponsePacket(Buffer.concat([hdr, ptrRr, srvRr]));
      assert.strictEqual(recs.length, 1, 'SRV with rdlen===6 must be skipped');
      assert.strictEqual(recs[0].ttl, 0, 'PTR TTL must be parsed as 0');

      const filtered = extractMdnsConnectServices([
        { type: 'PTR', name: '_adb-tls-connect._tcp.local', ptr: 'a._adb-tls-connect._tcp.local', ttl: 0 },
        { type: 'SRV', name: 'a._adb-tls-connect._tcp.local', port: 5555, target: 'a.local', ttl: 0 },
        { type: 'A', name: 'a.local', ip: '192.168.1.10', ttl: 0 },
        { type: 'PTR', name: '_adb-tls-connect._tcp.local', ptr: 'b._adb-tls-connect._tcp.local' }, // undefined TTL stays live
        { type: 'SRV', name: 'b._adb-tls-connect._tcp.local', port: 5556, target: 'b.local' },
        { type: 'A', name: 'b.local', ip: '192.168.1.11' },
      ]);
      assert.strictEqual(filtered.length, 1);
      assert.strictEqual(filtered[0].ip, '192.168.1.11');
    }

    // 9. TAR parser rejects negative/invalid octal size
    {
      const badHdr = Buffer.alloc(512);
      Buffer.from('evil.txt').copy(badHdr, 0);
      Buffer.from('ustar\x0000').copy(badHdr, 257);
      Buffer.from('-1').copy(badHdr, 124);
      let cksum = 0;
      badHdr.fill(0x20, 148, 156);
      for (let i = 0; i < 512; i++) cksum += badHdr[i];
      Buffer.from(cksum.toString(8).padStart(6, '0') + '\0 ').copy(badHdr, 148);
      await assert.rejects(
        () => extractTarResponseStream(Readable.from([badHdr]), { saveDir: tmpDir }),
        /TAR/
      );
    }

    // 10. TaskRelayManager audio bridge: stale wss close does not tear down fallback ws
    {
      const trSrc = fs.readFileSync(path.join(rootDir, 'src', 'task-relay.js'), 'utf8');
      assert.ok(trSrc.includes('if (bridge.outputWs !== ws || bridge.closed) return;'));
      assert.ok(trSrc.includes('MAX_AUDIO_WS_BYTES'));
    }

    // 11. Calendar WEEKLY;COUNT=2 + Asia/Shanghai all-day ICS export
    {
      const startMs = zonedLocalToUtcMs(2026, 5, 4, 10, 0, 0, 'Asia/Shanghai'); // Mon
      const ev = { dtStart: startMs, dtEnd: startMs + 3600000, rule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=2', timezone: 'Asia/Shanghai' };
      const occ = expandUpcomingOccurrences(ev, startMs, startMs + 60 * 86400000, { timeZone: 'Asia/Shanghai' });
      assert.strictEqual(occ.length, 2, `WEEKLY;COUNT=2 must emit exactly 2 occurrences, got ${occ.length}`);
      const occAfter = expandUpcomingOccurrences(ev, startMs + 30 * 86400000, startMs + 60 * 86400000, { timeZone: 'Asia/Shanghai' });
      assert.strictEqual(occAfter.length, 0, 'WEEKLY;COUNT=2 must NOT fire after count exhausted');

      const calMgr = new VivoCalendarManager({ gatewayOrigin: 'https://psuite.vivo.com.cn' });
      const shMidnight = zonedLocalToUtcMs(2026, 5, 10, 0, 0, 0, 'Asia/Shanghai'); // 2026-05-09T16:00:00Z
      calMgr.events = [{
        guid: 'ev-ics-1',
        title: '测试全天',
        dtStart: shMidnight,
        dtEnd: shMidnight + 86400000 - 1,
        allDay: true,
        timezone: 'Asia/Shanghai',
        rule: 'FREQ=DAILY',
        hasAlarm: true,
        reminderList: [{ minutes: 15 }],
      }];
      const ics = calMgr.exportIcs();
      assert.ok(ics.includes('DTSTART;VALUE=DATE:20260510'), `ICS all-day date must use event TZ, got: ${ics}`);
      assert.ok(ics.includes('DTEND;VALUE=DATE:20260511'), `ICS all-day DTEND must be exclusive +1 day, got: ${ics}`);
      assert.ok(ics.includes('RRULE:FREQ=DAILY'));
      assert.ok(ics.includes('TRIGGER:-PT15M'));
    }

    // 12. AI Assistant: expired pending action answered before new turn; concurrent chat throws 409 without mutating history
    {
      const ai = new AiAssistantService({
        configPath: path.join(tmpDir, 'ai-b3.json'),
        appPrefs: { get: () => ({ demoMode: false }) },
      });
      const sess = ai._getOrCreateSession('s-exp');
      sess.messages.push({ role: 'assistant', content: '', tool_calls: [{ id: 'tc-exp', type: 'function', function: { name: 'create_note', arguments: '{}' } }] });
      ai.pendingActions.set('act-exp', {
        actionId: 'act-exp',
        sessionId: 's-exp',
        toolCallId: 'tc-exp',
        toolName: 'create_note',
        status: 'pending',
        expiresAt: Date.now() - 1000,
      });
      sess.activeTurnActionIds = ['act-exp'];
      ai._prepareChatTurn('s-exp', '继续新话题');
      assert.ok(sess.messages.some((m) => m.role === 'tool' && m.tool_call_id === 'tc-exp'), 'Expired action must be answered with tool message');
      assert.strictEqual(sess.activeTurnActionIds.length, 0);

      // Concurrent run must throw 409 without appending user message
      const run = ai._registerRun('s-busy');
      const busySess = ai._getOrCreateSession('s-busy');
      const beforeLen = busySess.messages.length;
      await assert.rejects(() => ai.chat({ sessionId: 's-busy', message: 'should-not-append' }), (err) => err && err.statusCode === 409);
      assert.strictEqual(busySess.messages.length, beforeLen, '409 busy error must not mutate session history');
      run.cleanup();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testCodeReviewBatch4PolishFixes() {
  const rootDir = path.join(__dirname, '..', '..');
  const http = require('http');
  const { buildComponentHealthSummary } = require('../../src/server');
  const { ClipboardSyncManager, parseIncomingClipboardPayload } = require('../../src/clipboard-sync');
  const { parseHuaweiPackage } = require('../../src/huawei-tws-protocol');
  const { OppoDecoder } = require('../../src/oppo-tws-protocol');
  const { GaiaDecoder, buildFrame, CONTROL_VERSION, FLAG_CHECKSUM } = require('../../src/vivo-tws-protocol');
  const { BatteryAlertTracker } = require('../../src/battery-monitor');
  const { AiAssistantService } = require('../../src/ai-assistant');
  const { vnoteHtmlToMarkdown, buildNoteDocxBuffer } = require('../../src/note-export');
  const { checkForUpdates, fetchJson } = require('../../src/app-updater');
  const { VivoEsBridge } = require('../../src/vivoes-bridge');
  const { FileManagerClient } = require('../../src/file-manager');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-batch4-'));
  try {
    // 1. buildComponentHealthSummary reports partial_missing when vivoesService bundled but adb/vivoScreen missing
    const partial = buildComponentHealthSummary({
      serviceStatus: { bundledAvailable: true, running: true },
      adbPath: '',
      screenMirrorExePath: '',
      existsSyncFn: () => false,
    });
    assert.strictEqual(partial.state, 'partial_missing');
    assert.strictEqual(partial.severity, 'warn');
    assert.ok(partial.missingCore.length > 0);

    // 2. Clipboard: arbitrary JSON preserved, CRLF echo suppressed, failed writeText rolls back _lastPcText
    assert.strictEqual(parseIncomingClipboardPayload('CLIPBOARD_TEXT:{"id":1}'), '{"id":1}');
    assert.strictEqual(parseIncomingClipboardPayload('CLIPBOARD_TEXT:{"text":"hello"}'), 'hello');
    {
      let pcText = 'line1\r\nline2';
      let writeOk = false;
      const mgr = new ClipboardSyncManager({
        connectors: { phone: { status: 'connected', mode: 'wifi', sendWsMessage() {} } },
        readText: () => pcText,
        writeText: () => writeOk,
      });
      mgr.setSlotEnabled('phone', true);
      assert.strictEqual(mgr.handleDeviceMessage('phone', 'CLIPBOARD_TEXT:line1\nline2'), false, 'CRLF equivalent must not echo');
      assert.strictEqual(mgr.handleDeviceMessage('phone', 'CLIPBOARD_TEXT:new-from-phone'), false, 'Failed writeText must return false');
      assert.strictEqual(mgr._lastPcText, 'line1\r\nline2', 'Failed writeText must preserve previous _lastPcText');
      writeOk = true;
      assert.strictEqual(mgr.handleDeviceMessage('phone', 'CLIPBOARD_TEXT:new-from-phone'), true);
    }

    // 3. TWS protocol bounds & 1-byte checksum resync
    assert.strictEqual(parseHuaweiPackage(Buffer.from([0x5a, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]), false), null);
    {
      const oDec = new OppoDecoder();
      // Start byte 0xaa, body len 7, ctrl 0x00 0x00, cmd 0x0001, seq 0, plen 0x00ff (exceeds app length!)
      const badOppo = Buffer.from([0xaa, 0x07, 0x00, 0x00, 0x01, 0x00, 0x00, 0xff, 0x00]);
      assert.strictEqual(oDec.offer(badOppo).length, 0);
    }
    {
      const valid = buildFrame(CONTROL_VERSION, 0x001d, 0x0001, Buffer.from([0x42]), FLAG_CHECKSUM);
      // Craft a false 0xFF header whose declared frame spans into `valid`; 1-byte resync on checksum mismatch recovers `valid`
      const fake = Buffer.concat([
        Buffer.from([0xff, 0x01, FLAG_CHECKSUM, valid.length - 4, 0x00, 0x00, 0x00, 0x00]),
        valid,
      ]);
      const dec = new GaiaDecoder();
      const got = dec.offer(fake);
      assert.strictEqual(got.length, 1, 'GaiaDecoder must resync by 1 byte to recover following valid frame');
      assert.strictEqual(got[0].command, 0x0001);
    }

    // 4. BatteryAlertTracker: stale preserves dedup; fresh 100% charging does not falsely fire full
    {
      const tr = new BatteryAlertTracker();
      assert.strictEqual(tr.evaluateEarbuds({ connected: true, left: { level: 100, charging: true, isStale: false } }).length, 0);
      assert.strictEqual(tr.evaluateEarbuds({ connected: true, left: { level: 15, charging: false, isStale: false } }).length, 1);
      // Briefly stale -> still connected, dedup kept
      assert.strictEqual(tr.evaluateEarbuds({ connected: true, left: { level: 15, charging: false, isStale: true } }).length, 0);
      assert.strictEqual(tr.evaluateEarbuds({ connected: true, left: { level: 15, charging: false, isStale: false } }).length, 0);
      // Now reaches 100% after being seen below full -> fires full once
      const fullAlerts = tr.evaluateEarbuds({ connected: true, left: { level: 100, charging: true, isStale: false } });
      assert.strictEqual(fullAlerts.length, 1);
      assert.strictEqual(fullAlerts[0].kind, 'earbud-full-battery');
    }

    // 5. AiAssistant list_recordings reads transcriptText
    {
      const ai = new AiAssistantService({
        configPath: path.join(tmpDir, 'ai-b4.json'),
        recorderManager: {
          getList: () => [{ title: '会议', fileName: 'a.m4a', transcriptText: '关键纪要内容', summaryText: '总结' }],
        },
        appPrefs: { get: () => ({ demoMode: false }) },
      });
      const listTool = ai.tools.find((t) => t.name === 'list_recordings');
      const res = await listTool.execute({ keyword: '关键纪要' });
      assert.strictEqual(res.items.length, 1);
      assert.strictEqual(res.items[0].transcriptPreview, '关键纪要内容');
    }

    // 6. note-export: justify -> w:jc w:val="both", image with parens wrapped in <...>
    {
      const mdRes = vnoteHtmlToMarkdown('<img src="https://example.com/a (1).png" alt="pic" />');
      assert.ok(mdRes.markdown.includes('(<https://example.com/a (1).png>)'), `Expected angle-bracketed URL, got: ${mdRes.markdown}`);
      const docxBuf = buildNoteDocxBuffer({
        title: '测试',
        html: '<p style="text-align:justify;">正文</p>',
      });
      assert.ok(Buffer.isBuffer(docxBuf) && docxBuf.length > 0);
      assert.ok(fs.readFileSync(path.join(rootDir, 'src', 'note-export.js'), 'utf8').includes("block.align === 'justify' ? 'both' : block.align"));
    }

    // 7. file-manager: suffix Range bytes=-100 returns 206 bytes 900-999/1000
    {
      const fm = new FileManagerClient();
      let headCode = 0;
      let headHeaders = null;
      const fakeRes = {
        headersSent: false,
        writeHead(c, h) { headCode = c; headHeaders = h; this.headersSent = true; },
        write() { return true; },
        end() {},
        on() {},
        removeListener() {},
      };
      const fakeAdb = {
        statPath: async () => ({ exists: true, isDirectory: false, size: 1000 }),
        spawnFileRangeStream: () => {
          const { EventEmitter } = require('events');
          const child = new EventEmitter();
          child.stdout = new EventEmitter();
          child.kill = () => {};
          process.nextTick(() => {
            child.stdout.emit('data', Buffer.alloc(100, 0x41));
            child.emit('close', 0);
          });
          return { child, offsetInFirst: 0 };
        },
      };
      const fakeConn = { status: 'connected', mode: 'adb', serial: 'TEST', deviceInfo: {} };
      await fm.streamDownload(fakeConn, '/storage/emulated/0/Download/test.bin', fakeRes, {
        rangeHeader: 'bytes=-100',
        adbManager: fakeAdb,
        adbSerial: 'TEST',
      });
      assert.strictEqual(headCode, 206);
      assert.strictEqual(headHeaders['Content-Range'], 'bytes 900-999/1000');
    }

    // 8. app-updater: non-GitHub releaseUrl rejected; fetchJson rejects oversized/downgrade
    {
      const updSrc = fs.readFileSync(path.join(rootDir, 'src', 'app-updater.js'), 'utf8');
      assert.ok(updSrc.includes('Refusing insecure redirect downgrade'));
      assert.ok(updSrc.includes('isAllowedGithubReleaseUrl'));
      assert.strictEqual(typeof fetchJson, 'function');
      assert.strictEqual(typeof checkForUpdates, 'function');
    }

    // 9. cloud-webview-preload origin hardening & version from package.json
    {
      const preloadSrc = fs.readFileSync(path.join(rootDir, 'electron', 'cloud-webview-preload.js'), 'utf8');
      assert.ok(preloadSrc.includes("require('../package.json')"));
      assert.ok(preloadSrc.includes('function isAllowedCloudPostMessageOrigin('));
      assert.ok(!preloadSrc.includes("origin.includes('yun.vivo.com')"));
    }

    // 10. vivoes-bridge reportConnectCenterEvent sends Authorization Bearer
    {
      let gotAuth = '';
      const srv = http.createServer((req, res) => {
        gotAuth = String(req.headers.authorization || '');
        req.resume();
        req.on('end', () => { res.writeHead(200); res.end(''); });
      });
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      try {
        const port = srv.address().port;
        const br = new VivoEsBridge(`http://127.0.0.1:${port}/`, { getCredential: () => 'test-cred-123' });
        await br.reportConnectCenterEvent('12345678-1234-4234-8234-1234567890ab', 0, 'ok');
        assert.strictEqual(gotAuth, 'Bearer test-cred-123');
      } finally {
        await new Promise((r) => srv.close(r));
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testCodeReviewBatch5P3PerfAndWorklet() {
  const rootDir = path.join(__dirname, '..', '..');
  const { BufferQueue } = require('../../src/buffer-queue');
  const { ScrcpyVideoParser, ScrcpyAudioParser } = require('../../src/scrcpy-mirror');
  const { AnnexBStreamSplitter } = require('../../src/adb-mirror');
  const { parseWsClientFrames } = require('../../src/web-mirror');

  // 1. BufferQueue cross-chunk reads, indexOf, skip, unpinned consume & slab release
  {
    const q = new BufferQueue();
    const srcA = Buffer.from([0x12, 0x34, 0x56]);
    const srcB = Buffer.from([0x78, 0x9a, 0xbc, 0xde, 0xf0]);
    const srcC = Buffer.from([0x01, 0x02, 0x0d, 0x0a]);
    const srcD = Buffer.from([0x0d, 0x0a, 0xff]);
    q.push(srcA);
    q.push(srcB);
    q.push(srcC);
    q.push(srcD);
    assert.strictEqual(q.length, 15);
    assert.strictEqual(q.peekUInt8(0), 0x12);
    assert.strictEqual(q.peekUInt8(3), 0x78);
    assert.strictEqual(q.readUInt16BE(2), 0x5678);
    assert.strictEqual(q.readUInt32BE(1), 0x3456789a);
    assert.strictEqual(q.readBigUInt64BE(0), 0x123456789abcdef0n);
    assert.strictEqual(q.indexOf('\r\n\r\n'), 10);
    assert.strictEqual(q.indexOf('\r\n\r\n', 11), -1);

    const first4 = q.consume(4);
    assert.deepStrictEqual(first4, Buffer.from([0x12, 0x34, 0x56, 0x78]));
    srcA[0] = 0xee; // mutating original chunk must not mutate consumed Buffer
    assert.strictEqual(first4[0], 0x12);
    assert.strictEqual(q.length, 11);

    q.skip(6);
    assert.strictEqual(q.length, 5);
    assert.strictEqual(q.indexOf('\r\n\r\n'), 0);
    const rest = q.consume(5);
    assert.deepStrictEqual(rest, Buffer.from([0x0d, 0x0a, 0x0d, 0x0a, 0xff]));
    assert.strictEqual(q.length, 0);
    assert.strictEqual(q._chunks.length, 0);
    assert.strictEqual(q._headOffset, 0);
  }

  // 2. ScrcpyVideoParser & ScrcpyAudioParser with fragmented chunks
  {
    const metas = [];
    const frames = [];
    const vParser = new ScrcpyVideoParser({
      expectDummyByte: true,
      onMeta: (m) => metas.push(m),
      onFrame: (f) => frames.push(f),
      onError: (e) => { throw e; },
    });
    const sessionHdr = Buffer.alloc(12);
    sessionHdr.writeBigUInt64BE(1n << 63n, 0);
    sessionHdr.writeUInt32BE(1080, 4);
    sessionHdr.writeUInt32BE(2400, 8);
    const spsPps = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0xe0, 0x1f, 0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x38, 0x80]);
    const cfgHdr = Buffer.alloc(12);
    cfgHdr.writeBigUInt64BE(1n << 62n, 0);
    cfgHdr.writeUInt32BE(spsPps.length, 8);
    const idrPayload = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84, 0x00]);
    const idrHdr = Buffer.alloc(12);
    idrHdr.writeBigUInt64BE(1n << 61n, 0);
    idrHdr.writeUInt32BE(idrPayload.length, 8);

    const stream = Buffer.concat([Buffer.from([0x00]), Buffer.from('h264'), sessionHdr, cfgHdr, spsPps, idrHdr, idrPayload]);
    for (let i = 0; i < stream.length; i += 3) {
      vParser.push(stream.subarray(i, Math.min(stream.length, i + 3)));
    }
    assert.deepStrictEqual(metas, [{ width: 1080, height: 2400 }]);
    assert.strictEqual(frames.length, 1);
    assert.strictEqual(frames[0].isKey, true);
    assert.strictEqual(vParser._buf.length, 0);
    assert.strictEqual(vParser._buf._chunks.length, 0);

    const audioFrames = [];
    const aParser = new ScrcpyAudioParser({
      expectDummyByte: false,
      onAudioFrame: (p) => audioFrames.push(p),
      onError: (e) => { throw e; },
    });
    const pcm = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
    const aHdr = Buffer.alloc(12);
    aHdr.writeBigUInt64BE(123n, 0);
    aHdr.writeUInt32BE(pcm.length, 8);
    const aStream = Buffer.concat([Buffer.from('raw\x00'), aHdr, pcm]);
    for (let i = 0; i < aStream.length; i += 2) {
      aParser.push(aStream.subarray(i, Math.min(aStream.length, i + 2)));
    }
    assert.strictEqual(audioFrames.length, 1);
    assert.deepStrictEqual(audioFrames[0], pcm);
    assert.strictEqual(aParser._buf.length, 0);
  }

  // 3. AnnexBStreamSplitter with start codes split across chunk boundaries
  {
    const emitted = [];
    const splitter = new AnnexBStreamSplitter((f) => emitted.push(f));
    const parts = [
      Buffer.from([0x00, 0x00]),
      Buffer.from([0x00, 0x01, 0x67, 0x42, 0xe0, 0x1f, 0x00, 0x00]),
      Buffer.from([0x00, 0x01, 0x68, 0xce, 0x38, 0x80, 0x00, 0x00]),
      Buffer.from([0x01, 0x65, 0xaa, 0xbb, 0xcc, 0x00, 0x00]),
      Buffer.from([0x00, 0x01, 0x41, 0x01, 0x02]),
    ];
    for (const p of parts) splitter.push(p);
    assert.strictEqual(emitted.length, 1);
    assert.strictEqual(emitted[0].isKey, true);
    assert.ok(Buffer.isBuffer(emitted[0].sps) && emitted[0].sps[0] === 0x67);
    assert.ok(Buffer.isBuffer(emitted[0].pps) && emitted[0].pps[0] === 0x68);
  }

  // 4. parseWsClientFrames with legacy initial state.buf & oversized frame close (1009)
  {
    const msg = Buffer.from('hello-buffer-queue', 'utf8');
    const mask = Buffer.from([0x37, 0xfa, 0x21, 0x3d]);
    const masked = Buffer.alloc(msg.length);
    for (let i = 0; i < msg.length; i += 1) masked[i] = msg[i] ^ mask[i % 4];
    const frame = Buffer.concat([Buffer.from([0x81, 0x80 | msg.length]), mask, masked]);

    const got = [];
    const state = { buf: frame.subarray(0, 3) };
    parseWsClientFrames(state, frame.subarray(3, 9), (op, p) => got.push({ op, p }));
    assert.strictEqual(got.length, 0);
    parseWsClientFrames(state, frame.subarray(9), (op, p) => got.push({ op, p }));
    assert.strictEqual(got.length, 1);
    assert.strictEqual(got[0].op, 0x1);
    assert.strictEqual(got[0].p.toString('utf8'), 'hello-buffer-queue');
    assert.strictEqual(state.queue.length, 0);

    const closed = [];
    const badHdr = Buffer.alloc(10);
    badHdr[0] = 0x82;
    badHdr[1] = 0x80 | 127;
    badHdr.writeBigUInt64BE(BigInt(9 * 1024 * 1024), 2);
    parseWsClientFrames(state, badHdr, (op, p) => closed.push({ op, p }));
    assert.strictEqual(closed.length, 1);
    assert.strictEqual(closed[0].op, 0x8);
    assert.deepStrictEqual(closed[0].p, Buffer.from([0x03, 0xf1]));
    assert.strictEqual(state.queue.length, 0);
  }

  // 5. relay-popup.html AudioWorkletNode upgrade with fallback and proper teardown
  {
    const relayHtml = fs.readFileSync(path.join(rootDir, 'public', 'relay-popup.html'), 'utf8');
    assert.ok(relayHtml.includes('AudioWorkletNode'));
    assert.ok(relayHtml.includes('audioWorklet.addModule'));
    assert.ok(relayHtml.includes('vivo-call-mic-processor'));
    assert.ok(relayHtml.includes('URL.revokeObjectURL'));
    assert.ok(relayHtml.includes('createScriptProcessor'));
  }

  // 6. createAppServer exports idempotent dispose()
  {
    const app = createAppServer({ callbackPort: 0 });
    assert.strictEqual(typeof app.dispose, 'function');
    app.adbManager.disconnectAllWireless = async () => ({ ok: true, disconnected: [], failed: [] });
    await app.dispose({ stopServiceManager: false });
    await app.dispose({ stopServiceManager: false }); // idempotent second call
  }
}

async function testRemotePcOfficialSettingsParity() {
  const { EventEmitter } = require('events');
  const rootDir = path.join(__dirname, '..', '..');
  const {
    validateCustomRemotePassword,
    VivoRemotePcService,
    VivoRemotePcDetector,
  } = require('../../src/remote-pc');

  // 1. No powershell substring anywhere in src/remote-pc.js
  const remotePcSrc = fs.readFileSync(path.join(rootDir, 'src', 'remote-pc.js'), 'utf8');
  assert.ok(!/powershell/i.test(remotePcSrc), 'src/remote-pc.js must not contain powershell');

  // 2. Password validator rules matching official vivoControl
  assert.strictEqual(validateCustomRemotePassword('').ok, false);
  assert.strictEqual(validateCustomRemotePassword('Abc123').ok, false); // < 8
  assert.strictEqual(validateCustomRemotePassword('Abcd123456789012').ok, false); // > 15
  assert.strictEqual(validateCustomRemotePassword('12345678').ok, false); // digits only
  assert.strictEqual(validateCustomRemotePassword('abcdefgh').ok, false); // letters only
  assert.strictEqual(validateCustomRemotePassword('Abcd123!').ok, false); // symbol
  assert.strictEqual(validateCustomRemotePassword('Abcd1234').ok, true);

  // 3. Full VivoRemotePcService cloud safety APIs, IPC preventSleep & auto-refresh on stopControl
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-rc-settings-'));
  const fakeDepends = path.join(tmpDir, 'depends');
  fs.mkdirSync(path.join(fakeDepends, 'x64'), { recursive: true });
  fs.writeFileSync(path.join(fakeDepends, 'vivo_remote_service.exe'), 'fake-exe');
  fs.writeFileSync(path.join(fakeDepends, 'x64', 'vivo_rtc.dll'), 'fake-rtc');
  fs.writeFileSync(path.join(fakeDepends, 'eXosip.dll'), 'fake-sip');

  const apiCalls = [];
  let refreshPwdCalls = 0;
  let svcRef = null;
  const mockHttp = async (urlStr, opts = {}) => {
    apiCalls.push({ urlStr, method: opts.method || 'GET', body: opts.body });
    if (urlStr.includes('/remote-desk/v1/device/maodun/regist')) {
      return {
        statusCode: 200,
        json: {
          code: 0,
          data: {
            deviceNo: '112233445',
            deviceToken: 'tok-init',
            priDeviceToken: 'pri-init',
            tempPassword: svcRef._cipher.encrypt('Aa1234'),
          },
        },
      };
    }
    if (urlStr.includes('/remote-desk/v1/device/maodun/config')) {
      return { statusCode: 200, json: { code: 0, data: { verificationType: 1, updateFrequency: 1, password: null } } };
    }
    if (urlStr.includes('/remote-desk/v1/device/maodun/refreshTempPassword')) {
      refreshPwdCalls += 1;
      return { statusCode: 200, json: { code: 0, data: { tempPassword: svcRef._cipher.encrypt(`New${refreshPwdCalls}23`) } } };
    }
    if (
      urlStr.includes('/remote-desk/v1/device/maodun/passwordV2') ||
      urlStr.includes('/remote-desk/v1/device/safety/setting') ||
      urlStr.includes('/remote-desk/v1/device/tempPassword/frequency')
    ) {
      return { statusCode: 200, json: { code: 0, data: true } };
    }
    return { statusCode: 404, json: { code: -1, msg: 'not found' } };
  };

  class MockPipe extends EventEmitter {
    constructor() {
      super();
      this.sent = [];
    }
    async start() { return '\\\\.\\pipe\\mock-rc-settings'; }
    sendToService(id, value) {
      this.sent.push({ id, value });
      if (id === 'destroyApp') setTimeout(() => this.emit('service-message', { id: 'destroyAppAck' }), 10);
      return true;
    }
    async stop() {}
  }

  let activePipe = null;
  const svc = new VivoRemotePcService({
    detector: new VivoRemotePcDetector({ platform: 'win32', existsSync: () => false, queryRegistryFn: async () => [] }),
    dataDir: tmpDir,
    env: { VIVO_REMOTE_PC_DEPENDS_DIR: fakeDepends },
    httpRequestFn: mockHttp,
    pipeServerFactory: () => { activePipe = new MockPipe(); return activePipe; },
    spawnFn: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.kill = () => { child.killed = true; child.exitCode = 0; child.emit('exit', 0, null); };
      setTimeout(() => {
        activePipe.emit('service-connect');
        activePipe.emit('service-message', { id: 'checkServiceAck', value: 'ok' });
        activePipe.emit('service-message', { id: 'deviceReadyState', value: { type: 'updateState', value: 'success' } });
      }, 15);
      return child;
    },
  });
  svcRef = svc;

  try {
    await svc.start();
    await new Promise((r) => setTimeout(r, 60));

    // Reject verificationType=2 without custom password
    let rejected = false;
    try {
      await svc.updateConfigAsync({ verificationType: 2 });
    } catch (err) {
      rejected = err.statusCode === 400;
    }
    assert.strictEqual(rejected, true, 'should reject safety-only mode without custom password');

    // Full settings update hits all 3 official cloud endpoints + IPC changePowerBatterySetting
    const st = await svc.updateConfigAsync({
      customPassword: 'Abcd1234',
      verificationType: 3,
      updateFrequency: 3,
      autoStart: true,
      preventSleep: true,
      autoLockScreen: true,
    });
    assert.strictEqual(st.autoStart, true);
    assert.strictEqual(st.preventSleep, true);
    assert.strictEqual(st.verificationType, 3);
    assert.strictEqual(st.updateFrequency, 3);
    assert.strictEqual(st.autoLockScreen, true);
    assert.strictEqual(st.hasCustomPassword, true);
    assert.strictEqual(svc.isAutoStartEnabled(), true);

    const pwdCall = apiCalls.find((c) => c.urlStr.includes('/remote-desk/v1/device/maodun/passwordV2'));
    assert.ok(pwdCall && pwdCall.method === 'PUT' && pwdCall.body && pwdCall.body.cipherText && pwdCall.body.password);
    assert.strictEqual(svc._cipher.decrypt(pwdCall.body.password), 'Abcd1234');
    const safeCall = apiCalls.find((c) => c.urlStr.includes('/remote-desk/v1/device/safety/setting'));
    assert.ok(safeCall && safeCall.method === 'PUT' && safeCall.body.safetyType === 3);
    const freqCall = apiCalls.find((c) => c.urlStr.includes('/remote-desk/v1/device/tempPassword/frequency'));
    assert.ok(freqCall && freqCall.method === 'PUT' && freqCall.body.frequency === 3);
    assert.ok(activePipe.sent.some((m) => m.id === 'changePowerBatterySetting' && m.value === true));

    // checkServiceAck checks power battery setting; false ack sets warning; failed result rolls back
    activePipe.sent.length = 0;
    activePipe.emit('service-message', { id: 'checkServiceAck', value: 'ok' });
    assert.ok(activePipe.sent.some((m) => m.id === 'checkPowerBatterySetting'));
    activePipe.emit('service-message', { id: 'checkPowerBatterySettingAck', value: false });
    assert.strictEqual((await svc.getStatus()).powerBatteryModifiedWarning, true);
    activePipe.emit('service-message', { id: 'checkPowerBatterySettingAck', value: true });
    assert.strictEqual((await svc.getStatus()).powerBatteryModifiedWarning, false);

    activePipe.emit('service-message', { id: 'setAllPowerBatterySettingsResult', value: { type: 'setting', result: 0 } });
    assert.strictEqual((await svc.getStatus()).preventSleep, false);

    // stopControl refreshes temp password when updateFrequency===3 and verificationType!==2
    const beforeRef = refreshPwdCalls;
    activePipe.emit('service-message', { id: 'deviceReadyState', value: { type: 'stopControl', value: 'success' } });
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(refreshPwdCalls, beforeRef + 1);

    // verificationType===2 (safety password only) must NOT auto-refresh temp password on stopControl
    await svc.updateConfigAsync({ verificationType: 2 });
    const beforeRef2 = refreshPwdCalls;
    activePipe.emit('service-message', { id: 'deviceReadyState', value: { type: 'stopControl', value: 'success' } });
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(refreshPwdCalls, beforeRef2);
    await svc.stop();

    // 4. REST route POST /api/remote-pc/config returns 400 for invalid password and 200 for valid settings
    const app = createAppServer({ callbackPort: 0, remotePcServiceOptions: { dataDir: path.join(tmpDir, 'srv') } });
    const port = await listenWithRetry(app.server, 0);
    const postJson = (p, body) =>
      new Promise((resolve, reject) => {
        const data = JSON.stringify(body || {});
        const req = http.request(
          { hostname: '127.0.0.1', port, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
          (res) => {
            let raw = '';
            res.on('data', (c) => (raw += c));
            res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(raw) }));
          }
        );
        req.on('error', reject);
        req.end(data);
      });
    try {
      const bad = await postJson('/api/remote-pc/config', { customPassword: '123' });
      assert.strictEqual(bad.statusCode, 400);
      const ok = await postJson('/api/remote-pc/config', {
        autoStart: true,
        preventSleep: true,
        updateFrequency: 2,
        autoLockScreen: true,
      });
      assert.strictEqual(ok.statusCode, 200);
      assert.strictEqual(ok.data.autoStart, true);
      assert.strictEqual(ok.data.preventSleep, true);
      assert.strictEqual(ok.data.updateFrequency, 2);
      assert.strictEqual(ok.data.autoLockScreen, true);
    } finally {
      app.adbManager.disconnectAllWireless = async () => ({ ok: true, disconnected: [], failed: [] });
      await app.dispose({ stopServiceManager: false });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. UI & Electron auto-start checks
  const indexHtml = readFrontendBundle();
  for (const needle of [
    'id="rcAutoStartToggle"',
    'id="rcPreventSleepToggle"',
    'name="rcVerifyType"',
    'name="rcUpdateFreq"',
    'id="rcAutoLockToggle"',
    '开机自动启动远控PC',
    '插入电源时，电脑将不会休眠，以便可随时控制电脑',
    '仅使用临时密码',
    '仅使用安全密码',
    '临时密码和安全密码都可以使用',
    '每日（每日凌晨自动更新）',
    '每次远控后',
    '自动锁定屏幕',
  ]) {
    assert.ok(indexHtml.includes(needle), `public/index.html missing Remote PC setting: ${needle}`);
  }
  const mainJs = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf8');
  assert.ok(mainJs.includes('runtime.remotePcService.isAutoStartEnabled()'));
}

async function testP3MonolithSplitArchitecture() {
  const vm = require('vm');
  const rootDir = ROOT_DIR;

  // 1. Verify backend split modules exist & export handlers
  const httpUtils = require('../../src/server-http-utils');
  assert.strictEqual(typeof httpUtils.sendJson, 'function');
  assert.strictEqual(typeof httpUtils.readJsonBody, 'function');
  assert.strictEqual(typeof httpUtils.buildComponentHealthSummary, 'function');
  assert.ok(httpUtils.DANGEROUS_OPEN_EXT_RE instanceof RegExp);

  const routeSpecs = [
    ['ai-and-app-routes.js', 'handleAiAndAppRoutes'],
    ['media-and-mirror-routes.js', 'handleMediaAndMirrorRoutes'],
    ['peripherals-routes.js', 'handlePeripheralsRoutes'],
    ['files-and-cloud-apps-routes.js', 'handleFilesAndCloudAppsRoutes'],
    ['connection-and-relay-routes.js', 'handleConnectionAndRelayRoutes'],
  ];
  for (const [file, fnName] of routeSpecs) {
    const mod = require(`../../src/routes/${file}`);
    assert.strictEqual(typeof mod[fnName], 'function', `route module ${file} must export ${fnName}`);
  }

  // 2. Verify frontend CSS/JS split assets exist, are linked in index.html, and compile cleanly
  const rawHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  assert.ok(rawHtml.includes('href="/css/app.css"'), 'index.html must link /css/app.css');
  assert.ok(fs.existsSync(path.join(rootDir, 'public', 'css', 'app.css')), 'public/css/app.css must exist');
  const jsFiles = [
    '01-core-state-and-settings.js',
    '02-connections-and-devices.js',
    '03-shell-and-files.js',
    '04-notes-calendar-recorder.js',
    '05-relay-camera-peripherals.js',
    '06-search-and-music-island.js',
    '07-festival-theme.js',
    '08-extras-and-cache.js',
  ];
  const combined = [];
  for (const jf of jsFiles) {
    assert.ok(rawHtml.includes(`src="/js/${jf}"`), `index.html must reference /js/${jf}`);
    const full = path.join(rootDir, 'public', 'js', jf);
    assert.ok(fs.existsSync(full), `public/js/${jf} must exist`);
    const code = fs.readFileSync(full, 'utf8');
    new vm.Script(code, { filename: jf });
    combined.push(code);
  }
  new vm.Script(combined.join('\n'), { filename: 'combined-app.js' });

  // 3. Verify live HTTP static serving for /css/* and /js/* plus traversal rejection
  const app = createAppServer({ callbackPort: 0 });
  const port = await listenWithRetry(app.server, 0);
  const httpGet = (urlPath) =>
    new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port, path: urlPath }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c.toString('utf8')));
        res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body }));
      }).on('error', reject);
    });
  try {
    const cssRes = await httpGet('/css/app.css');
    assert.strictEqual(cssRes.statusCode, 200);
    assert.ok(String(cssRes.headers['content-type'] || '').includes('text/css'));
    assert.ok(cssRes.body.length > 10000);

    const jsRes = await httpGet('/js/01-core-state-and-settings.js');
    assert.strictEqual(jsRes.statusCode, 200);
    assert.ok(String(jsRes.headers['content-type'] || '').includes('application/javascript'));
    assert.ok(jsRes.body.length > 10000);

    const travJs = await httpGet('/js/..%2F..%2Fsrc%2Fserver.js');
    assert.notStrictEqual(travJs.statusCode, 200, 'path traversal under /js/ must be blocked');
    const travCss = await httpGet('/css/..%2Findex.html');
    assert.notStrictEqual(travCss.statusCode, 200, 'path traversal under /css/ must be blocked');
  } finally {
    app.adbManager.disconnectAllWireless = async () => ({ ok: true, disconnected: [], failed: [] });
    await app.dispose({ stopServiceManager: false });
  }
}

async function testWebCodecs10381AudioProtocolAndPlayback() {
  const { AppPrefsStore, MAX_WIRELESS_ADB_NOT_FOUND_HINTS, normalizeWirelessAdbNotFoundHintCount } = require('../../src/app-prefs');

  // 0. AppPrefsStore hint count clamping & persistence
  assert.strictEqual(MAX_WIRELESS_ADB_NOT_FOUND_HINTS, 2);
  assert.strictEqual(normalizeWirelessAdbNotFoundHintCount(-5), 0);
  assert.strictEqual(normalizeWirelessAdbNotFoundHintCount(999), 100);
  assert.strictEqual(normalizeWirelessAdbNotFoundHintCount('bad', 1), 1);

  const buildAdtsFrame = (rawLen = 8, crcAbsent = true, freqIdx = 3, chCfg = 2) => {
    const headerLen = crcAbsent ? 7 : 9;
    const totalLen = headerLen + rawLen;
    const hdr = Buffer.alloc(headerLen, 0xaa);
    hdr[0] = 0xff;
    hdr[1] = crcAbsent ? 0xf1 : 0xf0;
    hdr[2] = (1 << 6) | ((freqIdx & 0x0f) << 2) | ((chCfg >> 2) & 0x01);
    hdr[3] = ((chCfg & 0x03) << 6) | ((totalLen >> 11) & 0x03);
    hdr[4] = (totalLen >> 3) & 0xff;
    hdr[5] = ((totalLen & 0x07) << 5) | 0x1f;
    hdr[6] = 0xfc;
    return Buffer.concat([hdr, Buffer.alloc(rawLen, 0x55)]);
  };

  // 1. extractMirrorAdtsPayload: single ADTS, multi-frame ADTS, raw ADTS, and H.264 Annex-B rejection
  const hdr16 = Buffer.concat([Buffer.from('FRAME:', 'latin1'), Buffer.from('000001a25b12a1720018', 'hex')]);
  const adts1 = buildAdtsFrame(10, true, 3, 2);
  const adts2 = buildAdtsFrame(6, false, 4, 2);
  const adtsPkt = Buffer.concat([hdr16, adts1]);
  const multiAdtsPkt = Buffer.concat([hdr16, adts1, adts2]);
  assert.deepStrictEqual(extractMirrorAdtsPayload(adtsPkt), adts1);
  assert.deepStrictEqual(extractMirrorAdtsPayload(multiAdtsPkt), Buffer.concat([adts1, adts2]));
  assert.deepStrictEqual(extractMirrorAdtsPayload(adts1), adts1);

  const videoPkt = Buffer.concat([hdr16, Buffer.from('00000001674d0033', 'hex')]);
  assert.strictEqual(extractMirrorAdtsPayload(videoPkt), null, 'H.264 packet with 2026 timestamp must return null');

  // 2. WebMirrorManager 10381 SCREEN_START, demux, PC_MIRROR_CONFIG toggle, reconfigure & subwindow
  const wm = new WebMirrorManager();
  const sentVideo = [];
  const sentCtrl = [];
  const wsMap = {};
  const viewerFrames = [];
  const makeFakeWs = (sentArr, key) => {
    const em = new EventEmitter();
    em.readyState = 1;
    em.protocol = 'v1.hc.vivo.com.cn';
    em.send = (msg) => sentArr.push(String(msg));
    em.close = () => {
      em.readyState = 3;
      em.emit('close', { code: 1000, reason: 'closed' });
    };
    wsMap[key] = em;
    return em;
  };
  wm._waitForAuthority = async () => true;
  wm._connectDeviceWsWithFallback = async ({ path: wsPath }) => {
    if (wsPath === '/mirror/screen' || wsPath === '/mirror/app_screens') {
      return { ws: makeFakeWs(sentVideo, wsPath), scheme: 'ws', url: `ws://mock${wsPath}` };
    }
    return { ws: makeFakeWs(sentCtrl, wsPath), scheme: 'ws', url: 'ws://mock/mirror/control' };
  };
  const fakeConnector = {
    status: 'connected',
    mode: 'wifi',
    getSnapshot: () => ({
      ip: '192.168.1.2',
      mirrorPort: 10381,
      token: 'tok',
      deviceInfo: { deviceType: 'phone', mobileDeviceName: 'vivo X', widthPixels: 1260, heightPixels: 2800 },
    }),
  };

  // Start with audioOutput='pc' -> SCREEN_START no_audio:false (boolean)
  await wm.start(fakeConnector, { slot: 'phone', quality: 2, fps: 60, audioOutput: 'pc' });
  const startPc = JSON.parse(sentVideo[0].slice('SCREEN_START:'.length));
  assert.strictEqual(startPc.no_audio, false, 'SCREEN_START must send boolean no_audio:false for PC audio');

  const sess = wm.sessions.get('phone');
  sess.sessionId = 42;
  sess.viewers.add({
    destroyed: false,
    writable: true,
    write: (buf) => viewerFrames.push(buf),
    end: () => {},
  });

  // Incoming FRAME:+ADTS packet broadcasts pktType=3 and does NOT increment video frameCount
  wsMap['/mirror/screen'].emit('message', adtsPkt);
  assert.strictEqual(sess.frameCount, 0, 'ADTS audio packet must not be fed to video pipeline');
  const audioFrames = viewerFrames.filter((b) => b[0] === 0x82 && b[2] === 3);
  assert.strictEqual(audioFrames.length, 1, 'Expected 1 binary pktType=3 ADTS frame');
  assert.deepStrictEqual(audioFrames[0].subarray(3), adts1);

  // Runtime toggle -> phone via setAudioOutput sends exact PC_MIRROR_CONFIG with NO stream_reset
  viewerFrames.length = 0;
  await wm.setAudioOutput('phone', 'phone');
  assert.strictEqual(sentCtrl[0], 'PC_MIRROR_CONFIG:{"sessionId":42,"no_audio":"true","update_place":"no_audio"}');
  assert.strictEqual(wm.getStatus().slots.phone.audioOutput, 'phone');
  assert.ok(!viewerFrames.some((b) => b.toString('utf8').includes('"type":"stream_reset"')), 'audio toggle must not trigger stream_reset');

  // When audioOutput='phone', incoming ADTS packets are dropped
  viewerFrames.length = 0;
  wsMap['/mirror/screen'].emit('message', adtsPkt);
  assert.strictEqual(viewerFrames.length, 0, 'ADTS must be dropped when audioOutput=phone');

  // Audio-only reconfigure switches back to PC without reconnect
  sentVideo.length = 0;
  viewerFrames.length = 0;
  await wm.reconfigure('phone', { quality: 2, fps: 60, audioOutput: 'pc' });
  assert.strictEqual(sentVideo.length, 0, 'audio-only reconfigure must not restart /mirror/screen');
  assert.strictEqual(sentCtrl[1], 'PC_MIRROR_CONFIG:{"sessionId":42,"no_audio":"false","update_place":"no_audio"}');
  assert.ok(!viewerFrames.some((b) => b.toString('utf8').includes('"type":"stream_reset"')));

  // setScreenOff preserves audioOutput='pc'
  sentVideo.length = 0;
  await wm.setScreenOff('phone', true);
  const screenOffStart = JSON.parse(sentVideo[0].slice('SCREEN_START:'.length));
  assert.strictEqual(screenOffStart.no_audio, false, 'setScreenOff must preserve audioOutput=pc');

  // Sub-window keeps no_audio:true and rejects setAudioOutput
  sentVideo.length = 0;
  const subInfo = await wm.openSubWindow('phone', { packageName: 'com.example.app', appName: '示例' });
  const subStart = JSON.parse(sentVideo[0].slice('SCREEN_START:'.length));
  assert.strictEqual(subStart.no_audio, true, '10381 subwindow must keep no_audio:true');
  await assert.rejects(() => wm.setAudioOutput(subInfo.slot, 'pc'), /子窗口/);
  wm.stop('all');

  // 3. HTTP POST /api/mirror/audio-output end-to-end
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-audio-10381-test-'));
  const prefsPath = path.join(tmpDir, 'app-prefs.json');
  const app = createAppServer({
    callbackPort: 0,
    appPrefsPath: prefsPath,
    savedDevicesPath: path.join(tmpDir, 'saved.json'),
  });
  const port = await listenWithRetry(app.server, 0);
  const reqJson = (method, reqPath, bodyObj) => new Promise((resolve, reject) => {
    const body = JSON.stringify(bodyObj);
    const r = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    r.on('error', reject);
    r.end(body);
  });
  try {
    const ctrlSent = [];
    app.webMirror.sessions.set('phone', {
      slot: 'phone',
      running: true,
      source: '10381',
      quality: 2,
      targetFps: 60,
      sessionId: 9,
      screenOff: false,
      screenOffMode: '',
      screenPrivacy: false,
      audioOutput: 'phone',
      deviceName: 'vivo X',
      width: 1260,
      height: 2800,
      codec: 'avc1.42e01f',
      controlWs: makeFakeWs(ctrlSent, 'http-ctrl'),
      viewers: new Set(),
    });
    const resPc = await reqJson('POST', '/api/mirror/audio-output', { slot: 'phone', audioOutput: 'pc' });
    assert.strictEqual(resPc.statusCode, 200);
    assert.strictEqual(resPc.data.ok, true);
    assert.strictEqual(resPc.data.audioOutput, 'pc');
    assert.strictEqual(ctrlSent[0], 'PC_MIRROR_CONFIG:{"sessionId":9,"no_audio":"false","update_place":"no_audio"}');
    const resPhone = await reqJson('POST', '/api/mirror/audio-output', { slot: 'phone', audioOutput: 'phone' });
    assert.strictEqual(resPhone.data.audioOutput, 'phone');
    assert.strictEqual(ctrlSent[1], 'PC_MIRROR_CONFIG:{"sessionId":9,"no_audio":"true","update_place":"no_audio"}');
    app.webMirror.sessions.delete('phone');

    // Verify AppPrefsStore persists count across instances
    const pStore = new AppPrefsStore({ configPath: prefsPath });
    pStore.update({ wirelessAdbNotFoundHintCount: 2 });
    assert.strictEqual(new AppPrefsStore({ configPath: prefsPath }).get().wirelessAdbNotFoundHintCount, 2);
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 4. public/mirror.html & electron/main.js structure guards
  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'mirror.html'), 'utf8');
  assert.ok(mirrorHtml.includes('function parseAdtsHeader('));
  assert.ok(mirrorHtml.includes('function playAdtsAudioChunk('));
  assert.ok(mirrorHtml.includes('new AudioDecoder('));
  assert.ok(mirrorHtml.includes('pktType === 3'));
  assert.ok(mirrorHtml.includes('audioOutputSelect.disabled = Boolean(isSubWindow)'));
  assert.ok(!mirrorHtml.includes('仅 ADB 低延迟投屏支持切换电脑播放'));

  const mainJs = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.ok(mainJs.includes("appendSwitch('autoplay-policy', 'no-user-gesture-required')"));
}

async function testMirrorFpsAdbHighRefreshAndWeb10381Lock() {
  // 1. Helper functions for ADB scrcpy high-FPS encoding
  assert.strictEqual(MAX_WEB10381_MIRROR_FPS, 60);
  assert.strictEqual(buildScrcpyHighFpsCodecOptions(30), '');
  assert.strictEqual(buildScrcpyHighFpsCodecOptions(60), '');
  assert.strictEqual(buildScrcpyHighFpsCodecOptions(90), 'frame-rate:int=90,operating-rate:int=90');
  assert.strictEqual(buildScrcpyHighFpsCodecOptions(120), 'frame-rate:int=120,operating-rate:int=120');
  assert.strictEqual(computeEffectiveScrcpyBitRate(12000000, 60), 12000000);
  assert.strictEqual(computeEffectiveScrcpyBitRate(12000000, 90), 13800000);
  assert.strictEqual(computeEffectiveScrcpyBitRate(12000000, 120), 15000000);
  assert.strictEqual(computeEffectiveScrcpyBitRate(16000000, 120), 20000000);
  assert.strictEqual(computeEffectiveScrcpyBitRate(24000000, 120), 24000000);

  // 2. WebMirrorManager 10381 clamps fps > 60 to 60 and warns on reconfigure without reconnecting
  const wm = new WebMirrorManager();
  const sentVideo = [];
  const viewerMsgs = [];
  const makeFakeWs = (arr) => {
    const em = new EventEmitter();
    em.readyState = 1;
    em.protocol = 'v1.hc.vivo.com.cn';
    em.send = (m) => arr.push(String(m));
    em.close = () => { em.readyState = 3; em.emit('close', { code: 1000, reason: 'closed' }); };
    return em;
  };
  wm._waitForAuthority = async () => true;
  wm._connectDeviceWsWithFallback = async ({ path: p }) => ({
    ws: makeFakeWs(p === '/mirror/screen' ? sentVideo : []),
    scheme: 'ws',
    url: `ws://mock${p}`,
  });
  const fakeConn = {
    status: 'connected',
    mode: 'wifi',
    getSnapshot: () => ({
      ip: '192.168.1.9',
      mirrorPort: 10381,
      token: 't',
      deviceInfo: { deviceType: 'phone', mobileDeviceName: 'vivo Test', widthPixels: 1260, heightPixels: 2800 },
    }),
  };
  await wm.start(fakeConn, { slot: 'phone', quality: 2, fps: 120 });
  const startJson = JSON.parse(sentVideo[0].slice('SCREEN_START:'.length));
  assert.strictEqual(startJson.refresh_rate, 60, '10381 SCREEN_START must clamp refresh_rate to 60');
  assert.strictEqual(wm.getStatus().slots.phone.targetFps, 60);

  const sess = wm.sessions.get('phone');
  sess.viewers.add({ destroyed: false, writable: true, write: (b) => viewerMsgs.push(b.toString('utf8')), end: () => {} });
  sentVideo.length = 0;
  await wm.reconfigure('phone', { quality: 2, fps: 120 });
  assert.strictEqual(sentVideo.length, 0, '10381 reconfigure requesting 120fps when already at 60fps must not reconnect');
  assert.ok(viewerMsgs.some((m) => m.includes('"type":"notice"') && m.includes('60 FPS')));
  wm.stop('all');

  // 3. 10381 -> ADB auto-fallback preserves original requested 120 FPS
  let fallbackAdbFps = 0;
  const wmFallback = new WebMirrorManager();
  wmFallback._waitForAuthority = async () => true;
  wmFallback._connectDeviceWsWithFallback = async () => { throw new Error('ECONNREFUSED'); };
  wmFallback._startAdbSession = async (opts) => {
    fallbackAdbFps = opts.fps;
    return { running: true, slots: {} };
  };
  const fakeAdbMgr = {
    listDevices: async () => [{ serial: '192.168.1.9:5555', state: 'device', deviceType: 'phone' }],
    findMatchingDevice: (devs) => devs[0],
  };
  await wmFallback.start(fakeConn, { slot: 'phone', quality: 2, fps: 120, adbManager: fakeAdbMgr });
  assert.strictEqual(fallbackAdbFps, 120, 'ADB fallback must keep requested 120 FPS');

  // 4. ScrcpyMirrorSession fallback when encoder rejects high-fps video_codec_options
  const sc = new ScrcpyMirrorSession({
    adbManager: { adbPath: 'adb', runAdb: async () => ({ stdout: '' }) },
    serial: 'mock:5555',
    fps: 120,
    adbBitRate: 16000000,
  });
  let launchCount = 0;
  const seenSkipFlags = [];
  sc._teardownTransportAndWait = async () => {};
  sc._launchServerAndConnect = async () => {
    launchCount += 1;
    seenSkipFlags.push(sc._skipHighFpsCodecOptions);
    if (launchCount === 1) throw new Error('codec option rejected');
  };
  await sc.start();
  assert.strictEqual(launchCount, 2, 'ScrcpyMirrorSession must retry once without high-fps codec options');
  assert.deepStrictEqual(seenSkipFlags, [false, true]);
  assert.strictEqual(sc._skipHighFpsCodecOptions, true);
  sc.stop();

  // 5. Verify ScrcpyMirrorSession wires bitrate scaling and high-fps codec options into serverArgs
  const scrcpySrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'scrcpy-mirror.js'), 'utf8');
  assert.ok(scrcpySrc.includes('computeEffectiveScrcpyBitRate(this.adbBitRate, this.fps)'));
  assert.ok(scrcpySrc.includes('buildScrcpyHighFpsCodecOptions(this.fps)'));
  assert.ok(scrcpySrc.includes('video_codec_options=${highFpsCodecOpts}'));

  // 6. UI structure guards in mirror.html & home bundle
  const mirrorHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'mirror.html'), 'utf8');
  assert.ok(mirrorHtml.includes('id="fpsLimitHint"'));
  assert.ok(mirrorHtml.includes('function syncFpsOptionsUi()'));
  assert.ok(mirrorHtml.includes('(仅 ADB)'));

  const indexBundle = readFrontendBundle();
  assert.ok(indexBundle.includes('function syncMirrorFpsUi('));
  assert.ok(indexBundle.includes('WebCodecs (10381) 最高支持 60 FPS'));
}

async function testExtClientNavigationAndWgcCapturerGuards() {
  const { isAllowedExtClientPageRequest } = require('../../src/server');

  // 1. Unit checks for isAllowedExtClientPageRequest
  assert.strictEqual(
    isAllowedExtClientPageRequest(
      { method: 'GET', headers: { host: '127.0.0.1:18380', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } },
      '/ext-client.html'
    ),
    true,
    'Android Intent navigation to /ext-client.html must be allowed'
  );
  assert.strictEqual(
    isAllowedExtClientPageRequest(
      { method: 'GET', headers: { host: '127.0.0.1:18380', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' } },
      '/icon.svg'
    ),
    true
  );
  assert.strictEqual(
    isAllowedExtClientPageRequest(
      { method: 'GET', headers: { host: 'evil.example:18380', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } },
      '/ext-client.html'
    ),
    false,
    'Evil Host must remain rejected'
  );
  assert.strictEqual(
    isAllowedExtClientPageRequest(
      { method: 'GET', headers: { host: '127.0.0.1:18380', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } },
      '/ext-client.html'
    ),
    false,
    'Explicit Origin header must remain rejected'
  );
  assert.strictEqual(
    isAllowedExtClientPageRequest(
      { method: 'POST', headers: { host: '127.0.0.1:18380', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } },
      '/ext-client.html'
    ),
    false,
    'Non-GET requests must remain rejected'
  );
  assert.strictEqual(
    isAllowedExtClientPageRequest(
      { method: 'GET', headers: { host: '127.0.0.1:18380', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' } },
      '/api/status'
    ),
    false,
    '/api/* cross-site requests must remain rejected'
  );

  // 2. HTTP integration check against createAppServer({ requireApiAuth: true })
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-ext-nav-'));
  const app = createAppServer({
    callbackPort: 0,
    appPrefsPath: path.join(tmpDir, 'prefs.json'),
    savedDevicesPath: path.join(tmpDir, 'saved.json'),
    enableMdnsWatcher: false,
    requireApiAuth: true,
  });
  const port = await listenWithRetry(app.server, 0);
  const sendRawHttp = (rawReq) => new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(rawReq));
    let out = '';
    s.on('data', (c) => { out += c.toString('utf8'); });
    s.on('end', () => resolve(out));
    s.on('error', reject);
  });
  try {
    const extOk = await sendRawHttp(
      `GET /ext-client.html?slot=phone HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\nConnection: close\r\n\r\n`
    );
    assert.ok(extOk.startsWith('HTTP/1.1 200'), `Expected 200 for Android Intent /ext-client.html, got: ${extOk.slice(0, 60)}`);
    assert.ok(/set-cookie:\s*vivo_session=/i.test(extOk), 'Expected session cookie on /ext-client.html');

    const apiBlocked = await sendRawHttp(
      `GET /api/status HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: cors\r\nConnection: close\r\n\r\n`
    );
    assert.ok(apiBlocked.startsWith('HTTP/1.1 403'), `Expected 403 for cross-site /api/status, got: ${apiBlocked.slice(0, 60)}`);
  } finally {
    await app.callbackServer.stop();
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3. Structure guards for Electron WGC workaround & ext-capture.html fallback
  const mainJs = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.ok(mainJs.includes('AllowWgcScreenCapturer'));
  assert.ok(mainJs.includes('AllowWgcWindowCapturer'));

  const extCaptureHtml = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'ext-capture.html'), 'utf8');
  assert.ok(extCaptureHtml.includes("encW * encH > 2073600 ? 'avc1.420033' : 'avc1.42002a'"));
  assert.ok(extCaptureHtml.includes('prefer-software'));
  assert.ok(extCaptureHtml.includes('startJpegFallback'));
}

async function testFestivalThemePrefsDetectionAndRendering() {
  const {
    AppPrefsStore,
    VALID_FESTIVAL_THEMES,
    normalizeFestivalThemeOverride,
  } = require('../../src/app-prefs');
  const fest = require('../../public/js/07-festival-theme');

  // 1. AppPrefsStore defaults, persistence, and allowlist normalization
  assert.ok(VALID_FESTIVAL_THEMES.has('auto'));
  assert.ok(VALID_FESTIVAL_THEMES.has('spring'));
  assert.ok(VALID_FESTIVAL_THEMES.has('halloween'));
  assert.strictEqual(normalizeFestivalThemeOverride('SPRING'), 'spring');
  assert.strictEqual(normalizeFestivalThemeOverride('not-a-festival', 'auto'), 'auto');
  assert.strictEqual(normalizeFestivalThemeOverride('', 'spring'), 'spring');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-fest-prefs-'));
  try {
    const cfgPath = path.join(tmpDir, 'app-prefs.json');
    const store = new AppPrefsStore({ configPath: cfgPath });
    assert.strictEqual(store.get().festivalThemeEnabled, true);
    assert.strictEqual(store.get().festivalThemeOverride, 'auto');

    store.update({ festivalThemeEnabled: false, festivalThemeOverride: 'halloween' });
    const reloaded = new AppPrefsStore({ configPath: cfgPath });
    assert.strictEqual(reloaded.get().festivalThemeEnabled, false);
    assert.strictEqual(reloaded.get().festivalThemeOverride, 'halloween');

    reloaded.update({ festivalThemeOverride: 'invalid-xyz' });
    assert.strictEqual(reloaded.get().festivalThemeOverride, 'halloween');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2. Festival date detection (Gregorian + Chinese Lunar)
  assert.strictEqual(fest.detectFestivalForDate('2027-01-01')?.id, 'newyear');
  assert.strictEqual(fest.detectFestivalForDate('2026-02-14')?.id, 'valentine');
  assert.strictEqual(fest.detectFestivalForDate('2026-02-16')?.id, 'spring', '除夕 should match spring');
  assert.strictEqual(fest.detectFestivalForDate('2026-02-17')?.id, 'spring', '正月初一 should match spring');
  assert.strictEqual(fest.detectFestivalForDate('2026-02-17')?.reason, '农历正月初一（春节）', 'should format lunar day with Chinese numeral');
  assert.strictEqual(fest.detectFestivalForDate('2026-03-03')?.id, 'lantern', '正月十五 should match lantern');
  assert.strictEqual(fest.detectFestivalForDate('2026-06-19')?.id, 'dragonboat', '五月初五 should match dragonboat');
  assert.strictEqual(fest.detectFestivalForDate('2026-08-19')?.id, 'valentine', '七月初七 should match valentine');
  assert.strictEqual(fest.detectFestivalForDate('2026-09-25')?.id, 'midautumn', '八月十五 should match midautumn');
  assert.strictEqual(fest.detectFestivalForDate('2026-10-01')?.id, 'national');
  assert.strictEqual(fest.detectFestivalForDate('2026-10-31')?.id, 'halloween');
  assert.strictEqual(fest.detectFestivalForDate('2026-12-25')?.id, 'christmas');
  assert.strictEqual(fest.detectFestivalForDate('2026-04-15'), null, 'ordinary date should not match festival');

  // 3. Resolution precedence: disabled > date-test > preview > auto
  assert.deepStrictEqual(
    fest.resolveEffectiveFestival({ enabled: false, override: 'spring', date: '2027-01-01' }).active,
    false
  );
  const simRes = fest.resolveEffectiveFestival({
    enabled: true,
    override: 'halloween',
    date: '2026-04-15',
    simulatedDate: '2026-02-17',
  });
  assert.strictEqual(simRes.mode, 'date-test');
  assert.strictEqual(simRes.id, 'spring');
  const prevRes = fest.resolveEffectiveFestival({
    enabled: true,
    override: 'midautumn',
    date: '2026-04-15',
  });
  assert.strictEqual(prevRes.mode, 'preview');
  assert.strictEqual(prevRes.id, 'midautumn');
  const autoRes = fest.resolveEffectiveFestival({
    enabled: true,
    override: 'auto',
    date: '2027-01-01',
  });
  assert.strictEqual(autoRes.mode, 'auto');
  assert.strictEqual(autoRes.id, 'newyear');

  // 4. SVG decoration rendering for all 9 festivals
  assert.strictEqual(fest.FESTIVAL_ORDER.length, 9);
  for (const id of fest.FESTIVAL_ORDER) {
    const html = fest.renderFestivalDecorHtml(id);
    assert.ok(html.includes('<svg'), `festival ${id} should render SVG elements`);
    assert.ok(html.includes('festival-top-wash'), `festival ${id} should include top wash`);
    assert.ok(html.includes('festival-hang-row'), `festival ${id} should include hang row`);
    assert.ok(html.includes('slot-l1') && html.includes('slot-r1'), `festival ${id} should include flank slots`);
  }
  const springHtml = fest.renderFestivalDecorHtml('spring');
  assert.ok(springHtml.includes('福'), 'spring festival should render 福');
  assert.ok(springHtml.includes('fest-sp-l2'), 'spring festival should render firecrackers');
  const hwHtml = fest.renderFestivalDecorHtml('halloween');
  assert.ok(hwHtml.includes('fest-hw-l1'), 'halloween should render pumpkin');
  assert.ok(hwHtml.includes('#1e1b4b') && hwHtml.includes('#f8fafc'), 'halloween should render bat and ghost');
  assert.strictEqual(fest.renderFestivalDecorHtml('unknown-fest'), '');

  // 5. HTML/CSS structure guards
  const idxHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.ok(idxHtml.includes('id="festivalThemeLayer"'));
  assert.ok(idxHtml.includes('id="festivalThemeEnabledCheck"'));
  assert.ok(idxHtml.includes('id="festivalThemeGrid"'));
  assert.ok(idxHtml.includes('id="festivalTestDateInput"'));
  assert.ok(idxHtml.includes('src="/js/07-festival-theme.js"'));

  const appCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'css', 'app.css'), 'utf8');
  assert.ok(appCss.includes('body.note-standalone .festival-theme-layer'));
  assert.ok(appCss.includes('@media (prefers-reduced-motion: no-preference)'));
  assert.ok(appCss.includes(':root[data-reduce-motion="1"] .festival-hang-swing'));
  assert.ok(appCss.includes('.festival-theme-layer'));
  const chipBlockMatch = appCss.match(/button\.festival-chip,\s*\.festival-chip\s*\{([\s\S]*?)\}/);
  assert.ok(chipBlockMatch, 'expected button.festival-chip override block');
  assert.ok(chipBlockMatch[1].includes('height: auto;'));
  assert.ok(chipBlockMatch[1].includes('white-space: normal;'));
  const tmIdx = idxHtml.indexOf('data-settings-subgroup="titlebar-music"');
  const festIdx = idxHtml.indexOf('data-settings-subgroup="festival"');
  assert.ok(tmIdx > 0 && festIdx > tmIdx, 'festival subgroup should sit at the bottom of appearance settings after titlebar-music');
}

async function testCloudDevicesVirtualDriveThumbStylusAndUiFixes() {
  const vm = require('vm');
  const { FileManagerClient } = require('../../src/file-manager');
  const { buildComponentHealthSummary } = require('../../src/server-http-utils');

  // 1. fileManager.fetchImageBuffer over :10380 HTTP must resolve safeRemotePath properly
  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  let requestedUrl = '';
  const mockPhone = http.createServer((req, res) => {
    requestedUrl = req.url || '';
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': fakeJpeg.length });
    res.end(fakeJpeg);
  });
  await listenWithRetry(mockPhone, 0);
  try {
    const fmPort = mockPhone.address().port;
    const fm = new FileManagerClient();
    const got = await fm.fetchImageBuffer(
      {
        status: 'connected',
        mode: 'lan',
        scheme: 'http',
        ip: '127.0.0.1',
        port: fmPort,
        token: 'tok-123',
        deviceInfo: { innerRoot: '/storage/emulated/0' },
      },
      '/DCIM/Camera/test.jpg'
    );
    assert.deepStrictEqual(got, fakeJpeg, 'fetchImageBuffer over 10380 must return exact image bytes');
    assert.ok(requestedUrl.includes('/download/down_files?path='), 'must call /download/down_files');
    assert.ok(requestedUrl.includes(encodeURIComponent('/storage/emulated/0/DCIM/Camera/test.jpg')));
  } finally {
    await new Promise((r) => mockPhone.close(r));
  }

  // 2. POST /api/vdfs/open-folder must prefer mounted WebDAV drive letter over VDFS temp dir
  let openedDriveSlot = '';
  let openedVdfsFolderSlot = '';
  const app = createAppServer({ callbackPort: 0 });
  app.webdavDrive.getStatus = () => ({
    running: true,
    slots: {
      phone: { mounted: true, driveLetter: 'V:', mountPath: 'V:\\' },
    },
  });
  app.webdavDrive.openDrive = (slot) => {
    openedDriveSlot = slot;
    return 'V:\\';
  };
  app.vdfsManager.openMountFolder = (slot) => {
    openedVdfsFolderSlot = slot;
    return 'C:\\Users\\test\\AppData\\Roaming\\pcsuite\\VDFS';
  };
  const port = await listenWithRetry(app.server, 0);
  try {
    const res = await new Promise((resolve, reject) => {
      const payload = JSON.stringify({ slot: 'phone' });
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/api/vdfs/open-folder',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      }, (r) => {
        let body = '';
        r.on('data', (c) => (body += c.toString('utf8')));
        r.on('end', () => resolve({ status: r.statusCode, data: JSON.parse(body) }));
      });
      req.on('error', reject);
      req.end(payload);
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.mode, 'webdav');
    assert.strictEqual(res.data.path, 'V:\\');
    assert.strictEqual(openedDriveSlot, 'phone');
    assert.strictEqual(openedVdfsFolderSlot, '');
  } finally {
    app.adbManager.disconnectAllWireless = async () => ({ ok: true, disconnected: [], failed: [] });
    await app.dispose({ stopServiceManager: false });
  }

  // 3. Frontend cloud device visibility: local phone + cloud pad must both be visible
  const js02 = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', '02-connections-and-devices.js'), 'utf8');
  const extractFnLocal = (src, name) => {
    const start = src.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `missing function ${name}`);
    let brace = src.indexOf('{', start);
    let depth = 0;
    for (let i = brace; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') {
        depth -= 1;
        if (depth === 0) return src.slice(start, i + 1);
      }
    }
    throw new Error(`unclosed function ${name}`);
  };
  const cloudCtx = {
    state: {
      connections: {
        activeSlot: 'phone',
        devices: [
          { slot: 'phone', baseType: 'phone', status: 'connected', deviceInfo: { mobileDeviceId: 'm-phone-1' } },
          { slot: 'pad', baseType: 'pad', status: 'disconnected', deviceInfo: {} },
        ],
      },
      cloud: {
        peers: [
          { cloudDeviceId: 'c-pad-1', mobileDeviceId: 'm-pad-1', deviceType: 'pad', deviceName: 'iQOO Pad5 Pro', status: 'connected' },
        ],
      },
    },
    isPadSlot: (s) => String(s || '').toLowerCase().startsWith('pad'),
  };
  vm.createContext(cloudCtx);
  vm.runInContext(
    [
      extractFnLocal(js02, 'getAllDeviceEntries'),
      extractFnLocal(js02, '_isCloudPeerPad'),
      extractFnLocal(js02, '_getCloudPeerSlotMap'),
      extractFnLocal(js02, 'getCloudPeerForSlot'),
      extractFnLocal(js02, 'getVisibleDeviceSlots'),
    ].join('\n'),
    cloudCtx
  );
  const vis = cloudCtx.getVisibleDeviceSlots();
  assert.deepStrictEqual(vis.map((x) => x.slot), ['phone', 'pad'], 'cloud pad must stay visible alongside connected phone');
  assert.strictEqual(cloudCtx.getCloudPeerForSlot('pad')?.cloudDeviceId, 'c-pad-1');
  assert.strictEqual(cloudCtx.getCloudPeerForSlot('phone'), null);

  // 4. Stylus nav button carries data-page="stylus" matching earbuds highlight behavior
  const js05 = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', '05-relay-camera-peripherals.js'), 'utf8');
  assert.ok(js05.includes('data-page="stylus" data-stylus-slot='), 'renderNavStylusList must set data-page="stylus"');

  // 5. Component health detail modal & paths + Update modal test button
  const ch = buildComponentHealthSummary({
    serviceStatus: { bundledAvailable: true, exePath: 'C:\\res\\vivoesService_x64.exe' },
    adbPath: 'C:\\res\\adb.exe',
    screenMirrorExePath: 'C:\\res\\vivoScreen.exe',
    existsSyncFn: () => true,
  });
  assert.strictEqual(ch.components.vivoesService.path, 'C:\\res\\vivoesService_x64.exe');
  assert.strictEqual(ch.components.adb.path, 'C:\\res\\adb.exe');
  assert.strictEqual(ch.components.vivoScreen.path, 'C:\\res\\vivoScreen.exe');

  const idxHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.ok(idxHtml.includes('id="btnShowComponentHealthDetail"'));
  assert.ok(idxHtml.includes('id="componentHealthModal"'));
  assert.ok(idxHtml.includes('id="btnTestAppUpdate"'));
  assert.ok(idxHtml.includes('onclick="testAppUpdateModal()"'));

  const js01 = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', '01-core-state-and-settings.js'), 'utf8');
  assert.ok(js01.includes('function testAppUpdateModal('));

  const js03 = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', '03-shell-and-files.js'), 'utf8');
  assert.ok(js03.includes('function handleAlbumThumbError('));
  assert.ok(js03.includes('onerror="handleAlbumThumbError(this)"'));
  assert.ok(js03.includes('renderConnections(state.connections)'));

  // 6. .log-box must be excluded from touch-glow pseudo borders and wallpaper border rules
  const js06 = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', '06-search-and-music-island.js'), 'utf8');
  assert.ok(!js06.includes("'.log-box'"), 'TOUCH_GLOW_SELECTOR must not include .log-box');
  const appCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'css', 'app.css'), 'utf8');
  assert.ok(!appCss.includes('.rec-summary-panel, .log-box'), 'touch-glow CSS must not include .log-box');
  assert.ok(!appCss.includes(':root[data-has-wallpaper="1"] .log-box,'), 'wallpaper border CSS must not group .log-box');
  assert.ok(appCss.includes('.album-media-img.is-broken'), 'broken album thumb CSS rule must exist');

  // 7. Code-review regression guards
  const { VivoEsServiceManager } = require('../../src/service-manager');
  const svcMgr = new VivoEsServiceManager('C:\\mock\\vivoesService_x64.exe');
  assert.strictEqual(svcMgr.getStatus().exePath, 'C:\\mock\\vivoesService_x64.exe');
  const chFromBin = buildComponentHealthSummary({
    serviceStatus: { bundledAvailable: false, serviceBinPath: 'C:\\legacy\\vivoesService_x64.exe' },
    existsSyncFn: () => false,
  });
  assert.strictEqual(chFromBin.components.vivoesService.path, 'C:\\legacy\\vivoesService_x64.exe');

  assert.ok(js03.includes('async function heroVdfs(allowElevation = false, targetSlot = \'\')'));
  assert.ok(js03.includes('heroVdfs(true, slot)'));
  assert.ok(!js03.includes('heroVdfs(true)'));
  assert.ok(js03.includes('if (res.connections) state.connections = res.connections;'));

  const mediaRoutes = fs.readFileSync(path.join(ROOT_DIR, 'src', 'routes', 'media-and-mirror-routes.js'), 'utf8');
  assert.ok(/broadcastConnections,/.test(mediaRoutes), 'media-and-mirror-routes must destructure broadcastConnections');
  assert.ok(mediaRoutes.includes('connections: getConnectionsPayload()'));

  const { WebDavDriveManager } = require('../../src/webdav-drive');
  const dav2 = new WebDavDriveManager({
    connectors: {
      phone: { status: 'connected', deviceInfo: { mobileDeviceId: 'm-phone-a' } },
      'phone-2': { status: 'disconnected', deviceInfo: {} },
    },
    cloudManager: {
      peers: new Map([
        ['c-a', { cloudDeviceId: 'c-a', mobileDeviceId: 'm-phone-a', deviceType: 'phone', status: 'connected' }],
        ['c-b', { cloudDeviceId: 'c-b', mobileDeviceId: 'm-phone-b', deviceType: 'phone', status: 'connected' }],
      ]),
    },
  });
  assert.strictEqual(dav2._findCloudPeerForSlot('phone-2')?.cloudDeviceId, 'c-b', 'phone-2 must resolve to cloud-only phone B');

  const extCap = fs.readFileSync(path.join(ROOT_DIR, 'public', 'ext-capture.html'), 'utf8');
  assert.ok(extCap.includes('cap.reader.cancel()'));
  assert.ok(extCap.includes('cap.video.pause()'));
  assert.ok(extCap.includes('let inFlight = false;'));
  assert.ok(extCap.includes('ws.bufferedAmount > 2 * 1024 * 1024'));

  const mirrorHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'mirror.html'), 'utf8');
  assert.ok(mirrorHtml.includes('ensureAudioContext(info.sampleRate)'));
  assert.ok(mirrorHtml.includes('`mp4a.40.${info.profile || 2}`'));
  const webMirrorSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'web-mirror.js'), 'utf8');
  assert.strictEqual((webMirrorSrc.match(/update_place: 'no_audio'/g) || []).length, 3, 'dead duplicate audio_output branch in _handleControlCmd must be removed');

  const js07 = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', '07-festival-theme.js'), 'utf8');
  assert.ok(js07.includes('function _isFestivalStandaloneNoteWindow()'));
  assert.ok(js07.includes('async function testFestivalByDateInput()'));
  assert.ok(js07.includes('await setFestivalThemeEnabled(true)'));
}

async function testMdnsSubnetDetectionUnicastAndTcpPortProbe() {
  const net = require('net');
  const {
    ipv4ToInt,
    isSameIpv4Subnet,
    getMdnsIpv4InterfaceDetails,
    getMdnsIpv4Interfaces,
    classifyTargetSubnet,
    buildAdbCnxnProbePacket,
    verifyAdbProtocolBanner,
    probeKnownAdbPorts,
    discoverWirelessAdbPortsByTcpScan,
  } = require('../../src/adb-manager');

  const fakeIfaces = {
    Meta: [{ family: 'IPv4', internal: false, address: '198.18.0.1', netmask: '255.255.255.252' }],
    Apipa: [{ family: 'IPv4', internal: false, address: '169.254.10.2', netmask: '255.255.0.0' }],
    Loopback: [{ family: 'IPv4', internal: true, address: '127.0.0.1', netmask: '255.0.0.0' }],
    Ethernet: [{ family: 'IPv4', internal: false, address: '192.168.6.219', netmask: '255.255.255.0' }],
    Corp: [{ family: 'IPv4', internal: false, address: '10.23.221.61', netmask: '255.255.255.0' }],
  };

  assert.strictEqual(ipv4ToInt('192.168.6.219'), 0xc0a806db);
  assert.strictEqual(ipv4ToInt('999.0.0.1'), null);
  assert.strictEqual(isSameIpv4Subnet('192.168.6.219', '192.168.6.88', '255.255.255.0'), true);
  assert.strictEqual(isSameIpv4Subnet('192.168.6.219', '192.168.5.4', '255.255.255.0'), false);

  const details = getMdnsIpv4InterfaceDetails(fakeIfaces);
  assert.deepStrictEqual(details.map((d) => d.address), ['192.168.6.219', '10.23.221.61']);
  assert.deepStrictEqual(getMdnsIpv4Interfaces(fakeIfaces), ['192.168.6.219', '10.23.221.61']);

  const cross = classifyTargetSubnet('192.168.5.4', fakeIfaces);
  assert.strictEqual(cross.valid, true);
  assert.strictEqual(cross.crossSubnet, true);
  assert.strictEqual(cross.sameSubnet, false);
  assert.strictEqual(cross.preferredLocalIp, '192.168.6.219');

  const same = classifyTargetSubnet('192.168.6.88', fakeIfaces);
  assert.strictEqual(same.sameSubnet, true);
  assert.strictEqual(same.crossSubnet, false);
  assert.strictEqual(same.matchedLocalIp, '192.168.6.219');

  const loopback = classifyTargetSubnet('127.0.0.1', fakeIfaces);
  assert.strictEqual(loopback.valid, false);
  assert.strictEqual(loopback.preferredLocalIp, '');

  const cnxnPkt = buildAdbCnxnProbePacket();
  assert.ok(cnxnPkt.length > 24);
  assert.strictEqual(cnxnPkt.subarray(0, 4).toString('ascii'), 'CNXN');
  assert.strictEqual(cnxnPkt.readUInt32LE(20), (cnxnPkt.readUInt32LE(0) ^ 0xffffffff) >>> 0);

  const startMockServer = (replyTag) => new Promise((resolve, reject) => {
    const srv = net.createServer((sock) => {
      sock.once('data', () => {
        if (replyTag === 'HTTP') {
          sock.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        } else {
          const resp = Buffer.alloc(24);
          resp.write(replyTag, 0, 'ascii');
          sock.write(resp);
        }
      });
      sock.on('error', () => {});
    });
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve({ server: srv, port: srv.address().port }));
  });

  const stlsSrv = await startMockServer('STLS');
  const authSrv = await startMockServer('AUTH');
  const httpSrv = await startMockServer('HTTP');
  try {
    const bStls = await verifyAdbProtocolBanner('127.0.0.1', stlsSrv.port, { timeoutMs: 400 });
    assert.deepStrictEqual(bStls, { open: true, isAdb: true, protocol: 'stls' });

    const bAuth = await verifyAdbProtocolBanner('127.0.0.1', authSrv.port, { timeoutMs: 400 });
    assert.deepStrictEqual(bAuth, { open: true, isAdb: true, protocol: 'adb' });

    const bHttp = await verifyAdbProtocolBanner('127.0.0.1', httpSrv.port, { timeoutMs: 400 });
    assert.strictEqual(bHttp.open, true);
    assert.strictEqual(bHttp.isAdb, false);

    const knownHits = await probeKnownAdbPorts('127.0.0.1', [stlsSrv.port, httpSrv.port], { timeoutMs: 400 });
    assert.strictEqual(knownHits.length, 1);
    assert.strictEqual(knownHits[0].port, stlsSrv.port);
    assert.strictEqual(knownHits[0].protocol, 'stls');

    const minPort = Math.min(stlsSrv.port, httpSrv.port);
    const maxPort = Math.max(stlsSrv.port, httpSrv.port);
    const scanRes = await discoverWirelessAdbPortsByTcpScan('127.0.0.1', {
      rangeStart: minPort,
      rangeEnd: maxPort,
      priorityPorts: [httpSrv.port],
      concurrency: 16,
      timeoutMs: 250,
      maxResults: 2,
      verifyAdbBanner: true,
      canaryPorts: [1, 2],
    });
    assert.ok(scanRes.ports.some((p) => p.port === stlsSrv.port && p.protocol === 'stls'));
    assert.ok(!scanRes.ports.some((p) => p.port === httpSrv.port));

    // Server /api/adb/mdns integration: online wireless devices + diagnostic + deepScan helper
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-mdns-diag-'));
    const app = createAppServer({
      callbackPort: 0,
      appPrefsPath: path.join(tmpDir, 'prefs.json'),
      savedDevicesPath: path.join(tmpDir, 'saved.json'),
      enableMdnsWatcher: false,
    });
    app.adbManager.listMdnsConnectServices = async () => [];
    app.applyAdbDevices([
      {
        serial: '192.168.5.28:5555',
        state: 'device',
        transport: 'wireless',
        hardwareId: 'HW_PAD_1',
        deviceType: 'pad',
        model: 'iQOO Pad5 Pro',
      },
    ]);
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    const apiPort = app.server.address().port;
    try {
      const mdnsResp = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${apiPort}/api/adb/mdns?ip=192.168.5.28`, (resp) => {
          let raw = '';
          resp.on('data', (c) => { raw += c; });
          resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(raw) }));
        }).on('error', reject);
      });
      assert.strictEqual(mdnsResp.status, 200);
      assert.strictEqual(mdnsResp.data.ok, true);
      assert.ok(mdnsResp.data.services.some((s) => s.serial === '192.168.5.28:5555' && s.source === 'online'));
      assert.strictEqual(mdnsResp.data.diagnostic.targetIp, '192.168.5.28');
      assert.strictEqual(mdnsResp.data.diagnostic.matchedCount, 1);

      const deepRes = await app.discoverWirelessAdbWithDiagnostics({
        targetIp: '127.0.0.1',
        deepScan: true,
        scanOptions: {
          rangeStart: stlsSrv.port,
          rangeEnd: stlsSrv.port,
          priorityPorts: [stlsSrv.port],
          concurrency: 4,
          timeoutMs: 250,
          maxResults: 1,
          canaryPorts: [1, 2],
        },
      });
      assert.ok(deepRes.services.some((s) => s.port === stlsSrv.port && s.source === 'tcp-scan'));
      assert.strictEqual(deepRes.diagnostic.matchedCount, 1);
    } finally {
      app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } finally {
    await new Promise((r) => stlsSrv.server.close(r));
    await new Promise((r) => authSrv.server.close(r));
    await new Promise((r) => httpSrv.server.close(r));
  }

  // Static UI guards
  const idxHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.ok(idxHtml.includes('id="btnDeepScanAdbPort"'));
  assert.ok(idxHtml.includes('discoverWirelessAdbPorts({ deepScan: true })'));
  const js02 = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', '02-connections-and-devices.js'), 'utf8');
  assert.ok(js02.includes('diagnostic.crossSubnet'));
  assert.ok(js02.includes('deepScan'));
  assert.ok(js02.includes('立即连接'));
}

async function testConnectDiagnosticsBatteryWattsRelaySubwindowAndSettingsGroups() {
  const { parseBatteryOutput } = require('../../src/adb-manager');
  const { TaskRelayManager, evaluateRelaySuppression, normalizeKeywordMuteList } = require('../../src/task-relay');

  // 1. Charging wattage parsing
  const dischg = parseBatteryOutput('level: 55\nscale: 100\nstatus: 3\nAC powered: false\nUSB powered: false\nadapter power: 44\n');
  assert.deepStrictEqual(dischg, { batteryLevel: 55, batteryCharging: false, batteryChargingWatts: null });

  const vivoAdapter = parseBatteryOutput('level: 68\nscale: 100\nstatus: 2\nAC powered: true\nadapter power: 44\n');
  assert.deepStrictEqual(vivoAdapter, { batteryLevel: 68, batteryCharging: true, batteryChargingWatts: 44 });

  const realTime = parseBatteryOutput('level: 40\nscale: 100\nstatus: 2\nUSB powered: true\nvoltage: 4200\ncurrent now: -2500000\n');
  assert.deepStrictEqual(realTime, { batteryLevel: 40, batteryCharging: true, batteryChargingWatts: 10.5 });

  const stdMax = parseBatteryOutput('level: 20\nscale: 100\nstatus: 2\nAC powered: true\nMax charging current: 5000000\nMax charging voltage: 9000000\n');
  assert.deepStrictEqual(stdMax, { batteryLevel: 20, batteryCharging: true, batteryChargingWatts: 45 });

  // 2. TaskRelay keyword mute + 24h verify-code vault + history cap + getNotificationRecord
  assert.deepStrictEqual(normalizeKeywordMuteList([' 广告 ', '广告', '', '推广']), ['广告', '推广']);
  const supRes = evaluateRelaySuppression(
    { notify: true, keywordMuteList: ['推广'] },
    { type: 'notification', appName: '商城', title: '限时推广', content: '点击领取' }
  );
  assert.strictEqual(supRes.suppressed, true);
  assert.strictEqual(supRes.reason, 'keyword-mute');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-4feat-'));
  try {
    const mockPhoneConn = new EventEmitter();
    mockPhoneConn.status = 'connected';
    mockPhoneConn.mode = 'lan';
    mockPhoneConn.ip = '192.168.5.4';
    mockPhoneConn.port = 10380;
    mockPhoneConn.deviceInfo = { mobileDeviceName: 'vivo X300 Pro', deviceType: 'phone' };
    mockPhoneConn.sendWsMessage = () => {};

    const relay = new TaskRelayManager({
      configPath: path.join(tmpDir, 'relay.json'),
      connectors: { phone: mockPhoneConn },
      writeText: () => true,
    });
    relay.updateConfig({ keywordMuteList: ['广告'] });
    // Muted keyword notification must be dropped
    await relay._handleNotification('phone', mockPhoneConn, {
      appName: '测试应用',
      packageName: 'com.test.ad',
      title: '精选广告',
      content: '促销',
      isTest: true,
    });
    assert.strictEqual(relay.history.length, 0);

    // Allowed notification + verify code vault
    relay._handleVerifyCode('phone', mockPhoneConn, { smsCode: '654321', smsSign: 'vivo账号', isTest: true });
    assert.strictEqual(relay.getStatus().verifyCodes.length, 1);
    assert.strictEqual(relay.getStatus().verifyCodes[0].smsCode, '654321');
    // Stale >24h code pruned
    relay.verifyCodeVault.push({
      id: 'old_sms',
      slot: 'phone',
      smsCode: '111111',
      smsSign: '旧',
      time: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
    });
    assert.strictEqual(relay.getStatus().verifyCodes.length, 1);

    // History cap > 60 (up to 200)
    for (let i = 0; i < 75; i += 1) {
      relay._addHistory({ id: `n_${i}`, type: 'notification', slot: 'phone', packageName: 'com.tencent.mm', appName: '微信', title: `t${i}`, content: `c${i}`, time: new Date().toISOString() });
    }
    assert.strictEqual(relay.history.length, 76);
    assert.ok(relay.getNotificationRecord('n_10'));

    // Delete verify code removes from both history and vault
    const codeId = relay.getStatus().verifyCodes[0].id;
    relay.deleteHistoryItem(codeId);
    assert.strictEqual(relay.getStatus().verifyCodes.length, 0);
    relay.clearHistory();
    assert.strictEqual(relay.history.length, 0);
    assert.strictEqual(relay.getStatus().verifyCodes.length, 0);
    relay.stop();

    // 3. Server integration: /api/connect/diagnose, /api/connect/adb-wake-direct, /api/relay/notification/open-subwindow
    const openedWindows = [];
    const app = createAppServer({
      callbackPort: 0,
      appPrefsPath: path.join(tmpDir, 'prefs.json'),
      savedDevicesPath: path.join(tmpDir, 'saved.json'),
      relayConfigPath: path.join(tmpDir, 'srv-relay.json'),
      enableMdnsWatcher: false,
      onOpenMirrorWindow: (info) => openedWindows.push(info),
    });
    app.adbManager.listDevices = async () => [];
    app.vivoesBridge.queryAdapter = async () => ({
      available: false,
      serviceReachable: true,
      authError: 'invalid-hmac',
    });

    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    const port = app.server.address().port;
    const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
      const data = body ? Buffer.from(JSON.stringify(body)) : null;
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
      }, (resp) => {
        let raw = '';
        resp.on('data', (c) => { raw += c; });
        resp.on('end', () => resolve({ status: resp.statusCode, data: JSON.parse(raw) }));
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });

    try {
      const diag = await reqJson('POST', '/api/connect/diagnose', { targetIp: '' });
      assert.strictEqual(diag.status, 200);
      assert.strictEqual(diag.data.ok, true);
      assert.strictEqual(diag.data.actions.canRestartVivoes, true);
      assert.strictEqual(diag.data.actions.canAdbWakeDirect, false);
      const ids = diag.data.checks.map((c) => c.id);
      assert.ok(ids.includes('network') && ids.includes('vivoes') && ids.includes('adbAssist') && ids.includes('target'));

      const wakeFail = await reqJson('POST', '/api/connect/adb-wake-direct', {});
      assert.strictEqual(wakeFail.status, 400);
      assert.strictEqual(wakeFail.data.ok, false);

      // Stub online ADB device and verify adb-wake-direct connects & binds
      app.adbManager.listDevices = async () => [{
        serial: '192.168.5.4:38535',
        state: 'device',
        transport: 'wireless',
        hardwareId: 'HW_DIAG_1',
        deviceType: 'phone',
        isVivoBrand: true,
        pcsuiteInstalled: true,
        model: 'vivo X300 Pro',
      }];
      app.adbManager.queryDeviceInfo = async (serial) => ({
        serial,
        hardwareId: 'HW_DIAG_1',
        deviceType: 'phone',
        mobileDeviceName: 'vivo X300 Pro',
        wlanIp: '192.168.5.4',
        batteryLevel: 72,
        batteryCharging: true,
        batteryChargingWatts: 55,
      });
      const phoneConn = app.connectors.phone;
      phoneConn.connect = async (opts) => {
        phoneConn.status = 'connected';
        phoneConn.mode = opts.mode;
        phoneConn.serial = opts.serial;
        phoneConn.hardwareId = 'HW_DIAG_1';
        phoneConn.ip = '127.0.0.1';
        phoneConn.port = 10380;
        phoneConn.deviceType = 'phone';
        phoneConn.deviceInfo = {
          mobileDeviceName: 'vivo X300 Pro',
          deviceType: 'phone',
          hardwareId: 'HW_DIAG_1',
          batteryLevel: 72,
          batteryCharging: true,
          batteryChargingWatts: 55,
        };
        return phoneConn.getSnapshot();
      };
      const wakeOk = await reqJson('POST', '/api/connect/adb-wake-direct', {});
      assert.strictEqual(wakeOk.status, 200);
      assert.strictEqual(wakeOk.data.ok, true);
      assert.strictEqual(wakeOk.data.serial, '192.168.5.4:38535');

      // Test /api/relay/notification/open-subwindow auto-starts host mirror & opens app sub-window
      let hostStarted = false;
      app.webMirror.start = async () => {
        hostStarted = true;
        app.webMirror.sessions.set('phone', { slot: 'phone', running: true, source: 'adb', viewers: new Set() });
      };
      app.webMirror.openSubWindow = async (_slot, opts) => ({
        ok: true,
        slot: 'phone::app::1',
        parentSlot: 'phone',
        source: 'adb',
        packageName: opts.packageName,
        appName: opts.appName,
        winId: '101',
      });
      const subRes = await reqJson('POST', '/api/relay/notification/open-subwindow', {
        slot: 'phone',
        packageName: 'com.tencent.mm',
        appName: '微信',
      });
      assert.strictEqual(subRes.status, 200);
      assert.strictEqual(subRes.data.mode, 'subwindow');
      assert.strictEqual(hostStarted, true);
      assert.ok(openedWindows.some((w) => w.isSubWindow && w.slot === 'phone::app::1'));
    } finally {
      app.callbackServer.stop();
      if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 4. Static UI guards (battery watts, diagnostics card, verify vault, no direct reply, settings subgroups)
  const js01 = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', '01-core-state-and-settings.js'), 'utf8');
  assert.ok(js01.includes('batteryChargingWatts'));
  assert.ok(js01.includes('wattsText'));

  const idxHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.ok(idxHtml.includes('id="btnRunConnectDiag"'));
  assert.ok(idxHtml.includes('id="connectDiagCard"'));
  assert.ok(idxHtml.includes('id="relayVerifyVaultCard"'));
  assert.ok(idxHtml.includes('id="relayHistorySearch"'));
  assert.ok(idxHtml.includes('id="relayGroupByAppBtn"'));
  assert.ok(idxHtml.includes('id="relayKeywordMuteInput"'));
  assert.ok(!idxHtml.includes('directReply'), 'Must not include direct reply controls');

  const js05 = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', '05-relay-camera-peripherals.js'), 'utf8');
  assert.ok(js05.includes('relayOpenNotificationSubWindow'));
  assert.ok(js05.includes('小窗打开'));
  assert.ok(!js05.includes('directReply'));

  const relayPopup = fs.readFileSync(path.join(ROOT_DIR, 'public', 'relay-popup.html'), 'utf8');
  assert.ok(relayPopup.includes('/api/relay/notification/open-subwindow'));
  assert.ok(relayPopup.includes('小窗打开'));

  const subGroups = idxHtml.match(/data-settings-subgroup="[^"]+"/g) || [];
  assert.ok(subGroups.length >= 16, `Expected >=16 settings subgroups, got ${subGroups.length}`);
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'css', 'app.css'), 'utf8');
  assert.ok(css.includes('.settings-subgroup') && css.includes('.settings-subgroup-title'));
}

async function testClipboardImageSyncAndSuperClipboard() {
  const http = require('http');
  const { ClipboardSyncManager, computeImageHash } = require('../../src/clipboard-sync');
  const { KeyMouseManager } = require('../../src/keymouse-manager');
  const { createAppServer, listenWithRetry } = require('../../src/server');
  const { WebSocketServer } = require('../../src/ws-client');

  const png1 = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082', 'hex');
  const png2 = Buffer.concat([png1, Buffer.from([1, 2, 3, 4])]);
  const png3 = Buffer.concat([png1, Buffer.from([9, 8, 7, 6])]);

  // 1. Unit test ClipboardSyncManager auto-polling, dedup, rich-text guard, oversize guard, and incoming relay
  let pcText = '';
  let pcImg = null;
  let lastWrittenImg = null;
  const pushedToPhone = [];
  const pushedToPad = [];

  const mgr = new ClipboardSyncManager({
    connectors: {
      phone: { status: 'connected', mode: 'lan', sendWsMessage: () => {} },
      pad: { status: 'connected', mode: 'lan', sendWsMessage: () => {} },
    },
    readText: () => pcText,
    writeText: (t) => { pcText = t; return true; },
    readImage: (lastHash) => {
      if (!pcImg) return null;
      const hash = computeImageHash(pcImg);
      if (lastHash && lastHash === hash) return { unchanged: true, hash, width: 100, height: 80 };
      return { buffer: pcImg, mimeType: 'image/png', width: 100, height: 80, hash };
    },
    writeImage: (buf) => {
      lastWrittenImg = Buffer.from(buf);
      pcImg = Buffer.from(buf);
      return true;
    },
    pushImageToSlot: async (slot, _conn, imgObj) => {
      const target = slot === 'pad' ? pushedToPad : pushedToPhone;
      target.push(imgObj);
      return { ok: true, fileName: imgObj.fileName, savedPath: `/Pictures/vivo-connect/${imgObj.fileName}` };
    },
    imageSyncEnabled: true,
    maxImageBytes: 64 * 1024,
    pollIntervalMs: 60000,
  });

  try {
    mgr.setSlotEnabled('phone', true);
    // Rich text guard: when plain text exists, image must NOT be auto-pushed
    pcText = 'hello from word';
    pcImg = png1;
    mgr._pollPcClipboard();
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(pushedToPhone.length, 0, 'Must not auto-push bitmap when plain text is present');

    // Plain text cleared -> image auto-pushed once, deduped on next poll
    pcText = '';
    mgr._pollPcClipboard();
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(pushedToPhone.length, 1, 'Expected auto-push of PC clipboard image');
    mgr._pollPcClipboard();
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(pushedToPhone.length, 1, 'Same image hash must not push twice');

    // Oversize guard
    pcImg = Buffer.alloc(70 * 1024, 0xaa);
    mgr._pollPcClipboard();
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(pushedToPhone.length, 1, 'Oversize image must be skipped');

    // pushNow auto-selects image when text is empty
    pcImg = png2;
    const pushRes = await mgr.pushNow('phone');
    assert.strictEqual(pushRes.kind, 'image');
    assert.deepStrictEqual(pushRes.pushedSlots, ['phone']);
    assert.ok(pushRes.imageId && mgr.getImage(pushRes.imageId));

    // Incoming device image writes PC clipboard, relays to enabled pad, suppresses echo
    mgr.setSlotEnabled('pad', true);
    const applied = await mgr.applyIncomingDeviceImage('phone', {
      buffer: png3,
      mimeType: 'image/png',
      width: 320,
      height: 240,
      fileName: 'shot.png',
      source: 'picture-relay',
    });
    assert.strictEqual(applied, true);
    assert.ok(lastWrittenImg && lastWrittenImg.equals(png3));
    assert.strictEqual(pushedToPad.length, 1, 'Expected incoming phone image relayed to pad');
    const prevPhoneCount = pushedToPhone.length;
    mgr._pollPcClipboard();
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(pushedToPhone.length, prevPhoneCount, 'Must not echo incoming image back to phone');

    // relayConnected yields auto image sync
    mgr.setRelayConnected('phone', true);
    assert.strictEqual(mgr.shouldAutoSyncIncomingImage('phone'), false);
    mgr.setRelayConnected('phone', false);
    assert.strictEqual(mgr.shouldAutoSyncIncomingImage('phone'), true);

    // copyHistoryImageToPc works and suppresses echo
    lastWrittenImg = null;
    const copyRes = mgr.copyHistoryImageToPc(pushRes.imageId);
    assert.strictEqual(copyRes.ok, true);
    assert.ok(lastWrittenImg && lastWrittenImg.equals(png2));

    // Per-device image sync toggle: phone ON, pad OFF -> only phone receives auto-pushed image
    mgr.setSlotImageEnabled('phone', true);
    mgr.setSlotImageEnabled('pad', false);
    assert.strictEqual(mgr.isSlotImageEnabled('phone'), true);
    assert.strictEqual(mgr.isSlotImageEnabled('pad'), false);
    assert.strictEqual(mgr.shouldAutoSyncIncomingImage('phone'), true);
    assert.strictEqual(mgr.shouldAutoSyncIncomingImage('pad'), false);
    const phoneBefore = pushedToPhone.length;
    const padBefore = pushedToPad.length;
    pcText = '';
    pcImg = Buffer.concat([png1, Buffer.from([7, 7, 7, 7])]);
    mgr._pollPcClipboard();
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(pushedToPhone.length, phoneBefore + 1, 'Phone with imageEnabled=true should receive image');
    assert.strictEqual(pushedToPad.length, padBefore, 'Pad with imageEnabled=false must NOT receive image');
    mgr.setSlotImageEnabled('pad', true);
  } finally {
    mgr.stop();
  }

  // 2. HTTP routes + TaskRelay _handlePicture auto-sync + KeyMouse super_clipboard flow
  let pcClipText = '';
  let pcClipImg = null;
  const uploadedFiles = [];
  const app = createAppServer({
    callbackPort: 0,
    pictureThumbDelayMs: 0,
    clipboardAdapter: {
      readText: () => pcClipText,
      writeText: (t) => { pcClipText = t; return true; },
      readImage: () => (pcClipImg ? { buffer: pcClipImg, mimeType: 'image/png', width: 1, height: 1, hash: computeImageHash(pcClipImg) } : null),
      writeImage: (buf) => { pcClipImg = Buffer.from(buf); return true; },
    },
  });
  const port = await listenWithRetry(app.server, 0);
  const reqJson = (method, reqPath, bodyObj = null) => new Promise((resolve, reject) => {
    const raw = bodyObj ? JSON.stringify(bodyObj) : '';
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: raw ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const ct = String(res.headers['content-type'] || '');
        resolve({
          statusCode: res.statusCode,
          contentType: ct,
          buffer: buf,
          data: ct.includes('json') ? JSON.parse(buf.toString('utf8')) : null,
        });
      });
    });
    req.on('error', reject);
    if (raw) req.write(raw);
    req.end();
  });

  // Mock 10380 HTTP server for TaskRelay _handlePicture download
  const mock10380 = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(png1);
  });
  const mock10380Port = await new Promise((resolve) => mock10380.listen(0, '127.0.0.1', () => resolve(mock10380.address().port)));
  const origUpload = app.fileManager.uploadFilesWithProgress.bind(app.fileManager);
  app.fileManager.uploadFilesWithProgress = async (conn, opts) => {
    uploadedFiles.push(...(opts.files || []));
    return { statusCode: 200, data: { source: 'mock' } };
  };

  try {
    const phoneConn = app.registry.get('phone');
    phoneConn.status = 'connected';
    phoneConn.mode = 'lan';
    phoneConn.ip = '127.0.0.1';
    phoneConn.port = mock10380Port;
    phoneConn.scheme = 'http';
    phoneConn.sendWsMessage = () => true;

    app.clipboardSync.setSlotEnabled('phone', true);

    // POST /api/clipboard/config toggles imageSyncEnabled and persists to prefs
    const cfgOff = await reqJson('POST', '/api/clipboard/config', { imageSyncEnabled: false });
    assert.strictEqual(cfgOff.statusCode, 200);
    assert.strictEqual(cfgOff.data.clipboard.imageSyncEnabled, false);
    assert.strictEqual(app.appPrefs.get().clipboardImageSync, false);
    const cfgOn = await reqJson('POST', '/api/clipboard/config', { imageSyncEnabled: true });
    assert.strictEqual(cfgOn.data.clipboard.imageSyncEnabled, true);
    assert.strictEqual(app.appPrefs.get().clipboardImageSync, true);

    // Per-slot image sync toggle via API persists into clipboardImageSyncSlots
    const cfgPadOff = await reqJson('POST', '/api/clipboard/config', { slot: 'pad', imageEnabled: false });
    assert.strictEqual(cfgPadOff.statusCode, 200);
    assert.strictEqual(cfgPadOff.data.clipboard.slots.pad.imageEnabled, false);
    assert.strictEqual(cfgPadOff.data.clipboard.slots.phone.imageEnabled, true);
    assert.strictEqual(app.appPrefs.get().clipboardImageSyncSlots.pad, false);

    // Verify UI uses popup modal for clipboard history instead of inline list in clipboardCard
    const idxHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    assert.ok(idxHtml.includes('id="btnClipboardHistory"'), 'Expected clipboard history button in card header');
    assert.ok(idxHtml.includes('id="clipboardHistoryModal"'), 'Expected clipboard history popup modal');
    const cardStart = idxHtml.indexOf('id="clipboardCard"');
    const cardEnd = idxHtml.indexOf('</div>\n        </div>', cardStart);
    assert.ok(cardStart >= 0);
    const modalStart = idxHtml.indexOf('id="clipboardHistoryModal"');
    const histListPos = idxHtml.indexOf('id="clipboardHistoryList"');
    assert.ok(histListPos > modalStart, 'clipboardHistoryList must live inside clipboardHistoryModal');
    assert.ok(!idxHtml.includes('id="btnSendClipboardImage"'), 'Send image button must be removed in favor of drag-and-drop');
    assert.ok(!idxHtml.includes('id="clipImageFileInput"'), 'Hidden image file input must be removed');
    const js02 = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', '02-connections-and-devices.js'), 'utf8');
    assert.ok(js02.includes('canUseSuperClipboardNet'), 'Must check subnet/USB before enabling 8904 super clipboard');
    assert.ok(js02.includes('btn-downgrade-clip') && js02.includes('降级 10380'), 'Must provide downgrade-to-10380 button');
    assert.ok(js02.includes('initClipboardDragAndDrop') && js02.includes('clip-drop-active') && js02.includes('clip-card-drop-active'), 'Must support drag-and-drop image push to single device or all');

    // POST /api/clipboard/push-image with dataUrl (preserving dimensions)
    const dataUrl = `data:image/png;base64,${png2.toString('base64')}`;
    const pushImgRes = await reqJson('POST', '/api/clipboard/push-image', { slot: 'phone', dataUrl, fileName: 'demo.png', width: 640, height: 480 });
    assert.strictEqual(pushImgRes.statusCode, 200);
    assert.strictEqual(pushImgRes.data.ok, true);
    assert.strictEqual(pushImgRes.data.kind, 'image');
    assert.strictEqual(pushImgRes.data.width, 640);
    assert.strictEqual(pushImgRes.data.height, 480);
    assert.strictEqual(uploadedFiles.length, 1);
    assert.strictEqual(uploadedFiles[0].fileName, 'demo.png');

    // POST /api/clipboard/push-image with cached id repushes directly and preserves width/height/fileName
    const repushRes = await reqJson('POST', '/api/clipboard/push-image', { slot: 'phone', id: pushImgRes.data.imageId });
    assert.strictEqual(repushRes.statusCode, 200);
    assert.strictEqual(repushRes.data.ok, true);
    assert.strictEqual(repushRes.data.width, 640);
    assert.strictEqual(repushRes.data.height, 480);
    assert.strictEqual(repushRes.data.fileName, 'demo.png');
    assert.strictEqual(uploadedFiles.length, 2);

    const repushMissing = await reqJson('POST', '/api/clipboard/push-image', { slot: 'phone', id: 'cimg_nonexistent' });
    assert.strictEqual(repushMissing.statusCode, 404);

    // GET /api/clipboard/image/:id returns raw image bytes
    const getImgRes = await reqJson('GET', `/api/clipboard/image/${encodeURIComponent(pushImgRes.data.imageId)}`);
    assert.strictEqual(getImgRes.statusCode, 200);
    assert.ok(getImgRes.contentType.includes('image/png'));
    assert.ok(getImgRes.buffer.equals(png2));

    // POST /api/clipboard/copy-image writes back to PC clipboard
    pcClipImg = null;
    const copyImgRes = await reqJson('POST', '/api/clipboard/copy-image', { id: pushImgRes.data.imageId });
    assert.strictEqual(copyImgRes.statusCode, 200);
    assert.ok(pcClipImg && pcClipImg.equals(png2));

    // TaskRelay _handlePicture auto-syncs device screenshot to PC clipboard
    pcClipImg = null;
    await app.taskRelay._handlePicture('phone', phoneConn, {
      path: '/storage/emulated/0/Pictures/Screenshots/auto_clip.png',
      type: 1,
      width: 1080,
      height: 2400,
      size: png1.length,
    });
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(pcClipImg && pcClipImg.equals(png1), 'TaskRelay _handlePicture should auto-sync image to PC clipboard');

    // Reject unsupported dataUrl mime
    const badMimeRes = await reqJson('POST', '/api/clipboard/push-image', {
      slot: 'phone',
      dataUrl: `data:text/plain;base64,${Buffer.from('hi').toString('base64')}`,
    });
    assert.strictEqual(badMimeRes.statusCode, 400);

    // 3. KeyMouseManager.setSuperClipboardEnabled independent of anywhere_control (+ VDFS ensure & forceHandshake)
    const sentMsgs = [];
    const sentWs10380 = [];
    let vdfsEnsureCalls = 0;
    const mockPeer = { open: true, sendText: (m) => sentMsgs.push(m) };
    const km = new KeyMouseManager({
      connectors: {
        phone: {
          status: 'connected',
          mode: 'lan',
          ip: '127.0.0.1',
          port: 10380,
          deviceInfo: { mobileDeviceName: 'TestPhone', mobileDeviceId: 'sc_phone_1' },
          sendWsMessage: (m) => { sentWs10380.push(m); return true; },
        },
      },
      clipboardSync: app.clipboardSync,
      vdfsManager: {
        ensureProcessesReady: async () => {
          vdfsEnsureCalls += 1;
          return { ok: true, clientConnected: true, serverConnected: true };
        },
      },
      exePath: __filename,
    });
    km._wsPeer = mockPeer;
    km.slots.phone = {
      active: false,
      opening: false,
      supported: false,
      superClipboardActive: false,
      superClipboardSupported: true,
      shadowReady: true,
      relayConnected: false,
      bizAppConnected: false,
      appMobileDeviceId: 'sc_phone_1',
      pendingDialog: null,
    };
    const openRes = await km.setSuperClipboardEnabled('phone', true);
    assert.strictEqual(openRes.ok, true);
    assert.strictEqual(openRes.active, true);
    assert.strictEqual(vdfsEnsureCalls, 1, 'setSuperClipboardEnabled must invoke vdfsManager.ensureProcessesReady');
    assert.ok(sentMsgs.some((m) => m.includes('"name":"bizAction"') && m.includes('clipboard') && m.includes('open')));

    // Watchdog timeout (isConnected=false while inactive) resets shadowReady so next open re-handshakes
    km._handleIncomingEvent('on_relay_connect_status', JSON.stringify({ isConnected: false, mobileDeviceId: 'sc_phone_1' }));
    assert.strictEqual(km.slots.phone.shadowReady, false, 'on_relay_connect_status false must reset shadowReady when inactive');

    // forceHandshake re-sends SHADOW_LIKE:startup even if shadowReady was true
    km.slots.phone.shadowReady = true;
    sentWs10380.length = 0;
    const forcePromise = km.setSuperClipboardEnabled('phone', true, { forceHandshake: true });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(sentWs10380.some((m) => m.startsWith('SHADOW_LIKE:') && m.includes('"type":"startup"')), 'forceHandshake must resend SHADOW_LIKE:startup');
    const waiter = km._shadowWaiters.get('phone');
    if (waiter) {
      km._shadowWaiters.delete('phone');
      waiter.resolve(true);
    }
    const forceRes = await forcePromise;
    assert.strictEqual(forceRes.ok, true);
    assert.strictEqual(vdfsEnsureCalls, 2);

    // Simulate relayConnected then close super clipboard
    km.slots.phone.relayConnected = true;
    app.clipboardSync.setRelayConnected('phone', true);
    const closeRes = await km.setSuperClipboardEnabled('phone', false);
    assert.strictEqual(closeRes.ok, true);
    assert.strictEqual(closeRes.active, false);
    assert.strictEqual(app.clipboardSync.isRelayConnected('phone'), false);
    assert.ok(sentMsgs.some((m) => m.includes('"name":"bizAction"') && m.includes('clipboard') && m.includes('close')));

    // Re-enabling super clipboard when bizAppConnected=true immediately restores relayConnected
    km.slots.phone.bizAppConnected = true;
    km.slots.phone.shadowReady = true;
    const reopenRes = await km.setSuperClipboardEnabled('phone', true);
    assert.strictEqual(reopenRes.ok, true);
    assert.strictEqual(km.slots.phone.relayConnected, true);
    assert.strictEqual(app.clipboardSync.isRelayConnected('phone'), true);
    km.slots.phone.bizAppConnected = false;
    await km.setSuperClipboardEnabled('phone', false);

    // Stopping keyMouse while superClipboardActive is true must keep relayConnected
    km.slots.phone.active = true;
    km.slots.phone.superClipboardActive = true;
    km.slots.phone.relayConnected = true;
    app.clipboardSync.setRelayConnected('phone', true);
    const stopPromise = km.stop('phone');
    await new Promise((r) => setTimeout(r, 20));
    km._handleIncomingEvent('bizActionResult', JSON.stringify({ mobileDeviceId: 'sc_phone_1', keyMouseCooperationInService: false }));
    await stopPromise;
    assert.strictEqual(km.slots.phone.active, false);
    assert.strictEqual(km.slots.phone.relayConnected, true, 'Must preserve relayConnected while superClipboardActive is true');
    assert.strictEqual(app.clipboardSync.isRelayConnected('phone'), true);
    app.clipboardSync.setRelayConnected('phone', false);

    // 4. Dual-device superClipboardActive: closing pad must NOT send global clipboard:close while phone is active
    km.connectors.pad = {
      status: 'connected',
      mode: 'lan',
      ip: '127.0.0.1',
      port: 10380,
      deviceInfo: { mobileDeviceName: 'TestPad', mobileDeviceId: 'sc_pad_1' },
      sendWsMessage: () => true,
    };
    km.slots.pad = {
      active: false,
      opening: false,
      supported: true,
      superClipboardActive: true,
      superClipboardSupported: true,
      shadowReady: true,
      relayConnected: false,
      bizAppConnected: false,
      appMobileDeviceId: 'sc_pad_1',
      pendingDialog: null,
    };
    km.slots.phone.active = false;
    km.slots.phone.superClipboardActive = true;
    km.slots.phone.relayConnected = true;
    sentMsgs.length = 0;
    const hasCloseClipboard = () => sentMsgs.some((m) => {
      if (!m.startsWith('msg:')) return false;
      const outer = JSON.parse(m.slice(4));
      if (outer.name !== 'bizAction') return false;
      const inner = JSON.parse(outer.payload || '{}');
      return Boolean(inner.clipboard && inner.clipboard.action === 'close');
    });
    await km.setSuperClipboardEnabled('pad', false);
    assert.strictEqual(km.slots.pad.superClipboardActive, false);
    assert.strictEqual(hasCloseClipboard(), false, 'Must NOT send global clipboard:close while phone superClipboardActive is true');
    await km.setSuperClipboardEnabled('phone', false);
    assert.strictEqual(hasCloseClipboard(), true, 'Must send global clipboard:close once last device disables super clipboard');

    // 5. createAppServer shares identical session key/iv between KeyMouseManager and VdfsManager
    const kmInit = app.keyMouse._ensureInitData();
    const vdfsInit = app.vdfsManager._buildStartupParameters();
    assert.strictEqual(kmInit.key, vdfsInit.key, 'KeyMouseManager and VdfsManager must share identical session key');
    assert.strictEqual(kmInit.iv, vdfsInit.iv, 'KeyMouseManager and VdfsManager must share identical session iv');

    // 6. Manual pushNow image override works even when relayConnected is true (auto-poll still skips)
    app.clipboardSync.setRelayConnected('phone', true);
    const beforeManual = uploadedFiles.length;
    pcClipText = '';
    pcClipImg = png3;
    app.clipboardSync._pollPcClipboard();
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(uploadedFiles.length, beforeManual, 'Auto-poll must still skip relayConnected slot');
    const manualRelayRes = await app.clipboardSync.pushNow('phone', '', { imageBuffer: png3, mimeType: 'image/png', fileName: 'manual_relay.png' });
    assert.strictEqual(manualRelayRes.kind, 'image');
    assert.deepStrictEqual(manualRelayRes.pushedSlots, ['phone']);
    assert.strictEqual(uploadedFiles.length, beforeManual + 1, 'Manual pushNow must penetrate relayConnected');
    app.clipboardSync.setRelayConnected('phone', false);

    // 7. CallbackServer 9199 forward: point-to-point routing & serviceList broadcast without error listeners
    const { PcsuiteCallbackServer } = require('../../src/callback-server');
    const { SimpleWebSocket } = require('../../src/ws-client');
    const fwdCb = new PcsuiteCallbackServer({ port: 0 });
    await fwdCb.start();
    let wsKm = null;
    let wsVdfs = null;
    try {
      const kmRecv = [];
      const vdfsRecv = [];
      wsKm = new SimpleWebSocket(`ws://127.0.0.1:${fwdCb.port}/keyboardMouseCoordination?hashId=keyboardMouseCoordination`, ['ipc']);
      wsVdfs = new SimpleWebSocket(`ws://127.0.0.1:${fwdCb.port}/vdfsClient?hashId=vdfsClient`, ['ipc']);
      wsKm.on('message', (m) => kmRecv.push(m));
      wsVdfs.on('message', (m) => vdfsRecv.push(m));
      await Promise.all([
        new Promise((resolve, reject) => { wsKm.once('open', resolve); wsKm.once('error', reject); }),
        new Promise((resolve, reject) => { wsVdfs.once('open', resolve); wsVdfs.once('error', reject); }),
      ]);
      await new Promise((r) => setTimeout(r, 40));
      assert.ok(kmRecv.some((m) => m.includes('serviceList') && m.includes('vdfsclient$-$vdfsClient')), 'Expected serviceList broadcast with vdfsClient');
      const regPkt = `forward:${JSON.stringify({
        from: 'keyboardMouseCoordination$-$keyboardMouseCoordination',
        to: ['vdfsClient$-$vdfsClient'],
        payload: JSON.stringify({ moduleName: 'vivoRelay', type: 'on_pc_vdfs_module_function_registration' }),
      })}`;
      wsKm.send(regPkt);
      await new Promise((r) => setTimeout(r, 40));
      assert.ok(vdfsRecv.some((m) => m.includes('on_pc_vdfs_module_function_registration')), 'Expected forward: routed to vdfsClient');
      const ackPkt = `forward:${JSON.stringify({
        from: 'vdfsClient$-$vdfsClient',
        to: ['keyboardMouseCoordination$-$keyboardMouseCoordination'],
        payload: JSON.stringify({ registeredName: ['vivoRelay_drag', 'vivoRelay_paste'], registrationSuccessful: true }),
      })}`;
      wsVdfs.send(ackPkt);
      await new Promise((r) => setTimeout(r, 40));
      assert.ok(kmRecv.some((m) => m.includes('vivoRelay_paste')), 'Expected forward: reply routed to keyboardMouseCoordination');
      for (const p of fwdCb._wsPeers) {
        assert.strictEqual(p.listenerCount('error'), 0, 'CallbackServer forward bus must not attach error listener to peers');
      }
    } finally {
      if (wsKm) wsKm.close();
      if (wsVdfs) wsVdfs.close();
      await fwdCb.stop();
    }

    // 8. Super clipboard (8904 relayConnected) text sync counting, history recording, manual push & full-text copy
    const padWsSent = [];
    const phoneWsSent = [];
    const origPhoneSend = phoneConn.sendWsMessage;
    phoneConn.sendWsMessage = (m) => { phoneWsSent.push(m); return true; };
    const padConn = app.registry.get('pad');
    padConn.status = 'connected';
    padConn.mode = 'lan';
    padConn.ip = '127.0.0.1';
    padConn.port = mock10380Port;
    padConn.scheme = 'http';
    padConn.sendWsMessage = (m) => { padWsSent.push(m); return true; };
    try {
      app.clipboardSync.setSlotEnabled('phone', true);
      app.clipboardSync.setSlotEnabled('pad', true);
      app.clipboardSync.setRelayConnected('phone', true);
      app.clipboardSync.setRelayConnected('pad', true);

      const phoneCount0 = app.clipboardSync.getStatus().slots.phone.syncCount;
      const padCount0 = app.clipboardSync.getStatus().slots.pad.syncCount;
      const hist0 = app.clipboardSync.getStatus().history.length;

      const longText = 'hello-relay-text\r\nline2-' + 'X'.repeat(80);
      const fwdSent = app.clipboardSync.forwardExternalClipboardText(longText, ['phone', 'pad']);
      assert.strictEqual(fwdSent, 0, 'Must NOT forward over 10380 when both slots are relayConnected');
      assert.strictEqual(phoneWsSent.filter((m) => m.startsWith('CLIPBOARD_TEXT:')).length, 0);
      assert.strictEqual(padWsSent.filter((m) => m.startsWith('CLIPBOARD_TEXT:')).length, 0);
      const stAfterFwd = app.clipboardSync.getStatus();
      assert.strictEqual(stAfterFwd.slots.phone.syncCount, phoneCount0 + 1, 'Phone syncCount must increment for 8904 PC text');
      assert.strictEqual(stAfterFwd.slots.pad.syncCount, padCount0 + 1, 'Pad syncCount must increment for 8904 PC text');
      assert.strictEqual(stAfterFwd.history[0].kind, 'text');
      assert.strictEqual(stAfterFwd.history[0].direction, 'pc->device');
      assert.deepStrictEqual(stAfterFwd.history[0].slots, ['phone', 'pad']);
      assert.strictEqual(stAfterFwd.history[0].text, longText, 'Full text must be stored for history copy');
      assert.ok(stAfterFwd.history.length >= Math.min(10, hist0 + 1));

      // CRLF/LF duplicate must be ignored
      const countBeforeDupPhone = stAfterFwd.slots.phone.syncCount;
      const countBeforeDupPad = stAfterFwd.slots.pad.syncCount;
      const timeBeforeDup = stAfterFwd.history[0].time;
      app.clipboardSync.forwardExternalClipboardText(longText.replace(/\r\n/g, '\n'), ['phone', 'pad']);
      const stAfterDup = app.clipboardSync.getStatus();
      assert.strictEqual(stAfterDup.slots.phone.syncCount, countBeforeDupPhone, 'CRLF/LF equivalent text must dedupe');
      assert.strictEqual(stAfterDup.slots.pad.syncCount, countBeforeDupPad, 'CRLF/LF equivalent text must dedupe');
      assert.strictEqual(stAfterDup.history[0].time, timeBeforeDup);

      // Device -> PC text while all enabled slots are relayConnected (observed via _pollPcClipboard)
      pcClipText = 'from-phone-via-8904';
      app.clipboardSync._pollPcClipboard();
      assert.strictEqual(phoneWsSent.filter((m) => m.startsWith('CLIPBOARD_TEXT:')).length, 0, 'Must NOT echo super clipboard text over 10380');
      assert.strictEqual(padWsSent.filter((m) => m.startsWith('CLIPBOARD_TEXT:')).length, 0);
      const stAfterSuperPoll = app.clipboardSync.getStatus();
      assert.strictEqual(stAfterSuperPoll.slots.phone.syncCount, countBeforeDupPhone + 1);
      assert.strictEqual(stAfterSuperPoll.slots.pad.syncCount, countBeforeDupPad + 1);
      assert.strictEqual(stAfterSuperPoll.history[0].kind, 'text');
      assert.strictEqual(stAfterSuperPoll.history[0].direction, 'super');
      assert.strictEqual(stAfterSuperPoll.history[0].text, 'from-phone-via-8904');
      assert.deepStrictEqual(stAfterSuperPoll.history[0].slots, ['phone', 'pad']);

      // Manual pushNow text override succeeds while relayConnected
      const manualTextRes = await app.clipboardSync.pushNow('phone', 'manual-relay-text');
      assert.strictEqual(manualTextRes.kind, 'text');
      assert.deepStrictEqual(manualTextRes.pushedSlots, ['phone']);
      assert.ok(phoneWsSent.includes('CLIPBOARD_TEXT:manual-relay-text'));
      const stAfterManualText = app.clipboardSync.getStatus();
      assert.strictEqual(stAfterManualText.slots.phone.syncCount, countBeforeDupPhone + 2);
      assert.strictEqual(stAfterManualText.history[0].kind, 'text');
      assert.strictEqual(stAfterManualText.history[0].text, 'manual-relay-text');

      // Frontend history modal supports super label, multi-slot labels, and full-text copy
      assert.ok(js02.includes("super: '超级剪贴板'"), 'History modal must label super clipboard direction');
      assert.ok(js02.includes('entry.slots'), 'History modal must render multi-slot labels');
      assert.ok(js02.includes('entry.text || entry.preview'), 'History copy must prefer full text over truncated preview');
    } finally {
      app.clipboardSync.setRelayConnected('phone', false);
      app.clipboardSync.setRelayConnected('pad', false);
      phoneConn.sendWsMessage = origPhoneSend;
      padConn.status = 'disconnected';
    }
  } finally {
    app.fileManager.uploadFilesWithProgress = origUpload;
    app.taskRelay.stop();
    app.clipboardSync.stop();
    await new Promise((r) => mock10380.close(r));
    if (typeof app.server.closeAllConnections === 'function') app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
}

async function testExtrasSidebarReverseAudioAndCacheManager() {
  const { ReverseAudioManager } = require('../../src/reverse-audio');
  const { CacheManager } = require('../../src/cache-manager');
  const { isAllowedExtClientPageRequest } = require('../../src/server-http-utils');

  // 1. UI markup assertions: sidebar rename, 其他 -> 其他功能 hub/detail, reverse audio, storage cache UI
  const rawHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.ok(!rawHtml.includes('更多云服务'), 'sidebar must rename 更多云服务 to 云服务');
  assert.ok(rawHtml.includes('data-sidebar-group="cloud">云服务<'));
  assert.ok(rawHtml.includes('data-sidebar-group-wrap="other"'));
  assert.ok(rawHtml.includes('data-page="extras"'));
  assert.ok(rawHtml.includes('id="page-extras"'));
  assert.ok(rawHtml.includes('id="extrasHomeView"'));
  assert.ok(rawHtml.includes('id="extrasDetailView"'));
  assert.ok(rawHtml.includes('data-extras-cat="reverse-audio"'));
  assert.ok(rawHtml.includes('data-settings-subgroup="storage-cache"'));
  assert.ok(rawHtml.includes('id="autoCleanCacheOnExitCheck"'));
  assert.ok(rawHtml.includes('id="autoCleanCacheMaxAgeSelect"'));
  assert.ok(rawHtml.includes('id="autoCleanCacheMaxSizeSelect"'));
  assert.ok(rawHtml.includes('src="/js/08-extras-and-cache.js"'));
  assert.ok(rawHtml.includes('id="reverseAudioVolumeSlider"'));
  assert.ok(rawHtml.includes('id="btnReverseAudioMute"'));
  assert.ok(fs.existsSync(path.join(ROOT_DIR, 'public', 'audio-client.html')));
  const js08 = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', '08-extras-and-cache.js'), 'utf8');
  assert.ok(js08.includes('autoGainControl: false'));
  assert.ok(js08.includes('noiseSuppression: false'));
  assert.ok(js08.includes('echoCancellation: false'));
  assert.ok(js08.includes("contentHint = 'music'"));
  assert.ok(js08.includes('AudioWorkletProcessor'));
  assert.ok(js08.includes('state.usbDevices'));
  assert.ok(!js08.includes('state.adbDevices'), 'must not reference nonexistent state.adbDevices');
  const audioClientHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'audio-client.html'), 'utf8');
  assert.ok(audioClientHtml.includes("type: 'control'"));
  assert.ok(audioClientHtml.includes('ReverseAudioRingProcessor'));

  // 2. isAllowedExtClientPageRequest allows /audio-client.html over loopback
  assert.strictEqual(
    isAllowedExtClientPageRequest({ method: 'GET', headers: { host: '127.0.0.1:18380', 'sec-fetch-mode': 'navigate' } }, '/audio-client.html'),
    true
  );

  // 3. ReverseAudioManager ephemeral LAN server auth, WS config & binary PCM fan-out
  const ra = new ReverseAudioManager();
  const wsConnect = (port, urlPath) => new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
      },
    });
    req.on('upgrade', (res, socket, head) => resolve({ status: 101, res, socket, head }));
    req.on('response', (res) => {
      res.resume();
      resolve({ status: res.statusCode });
    });
    req.on('error', reject);
    req.end();
  });
  const makeMaskedBinaryFrame = (payload) => {
    const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
    const header = Buffer.from([0x82, 0x80 | payload.length]);
    const masked = Buffer.from(payload);
    for (let i = 0; i < masked.length; i += 1) masked[i] ^= mask[i & 3];
    return Buffer.concat([header, mask, masked]);
  };
  const makeMaskedTextFrame = (text) => {
    const payload = Buffer.from(text, 'utf8');
    const mask = Buffer.from([0x55, 0x66, 0x77, 0x88]);
    const header = Buffer.from([0x81, 0x80 | payload.length]);
    const masked = Buffer.from(payload);
    for (let i = 0; i < masked.length; i += 1) masked[i] ^= mask[i & 3];
    return Buffer.concat([header, mask, masked]);
  };
  const decodeServerFrame = (buf) => {
    if (buf.length < 2) return null;
    const opcode = buf[0] & 0x0f;
    let len = buf[1] & 0x7f;
    let off = 2;
    if (len === 126) {
      if (buf.length < 4) return null;
      len = buf.readUInt16BE(2);
      off = 4;
    }
    if (buf.length < off + len) return null;
    return { opcode, payload: buf.subarray(off, off + len), rest: buf.subarray(off + len) };
  };

  try {
    const st = await ra.start({
      mainPort: 18380,
      localIps: ['192.168.1.50'],
      sampleRate: 48000,
      channels: 2,
      bufferMs: 80,
      source: 'tone',
      enableLan: true,
    });
    assert.strictEqual(st.running, true);
    assert.ok(st.lanPort > 0 && st.token.length >= 16);
    assert.ok(st.qrDataUrl.startsWith('data:image/png;base64,'));

    // Reject missing / wrong token on LAN HTTP
    const httpGet = (port, urlPath) => new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port, path: urlPath }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c.toString('utf8')));
        res.on('end', () => resolve({ status: res.statusCode, body }));
      }).on('error', reject);
    });
    assert.strictEqual((await httpGet(st.lanPort, '/audio-client.html')).status, 403);
    assert.strictEqual((await httpGet(st.lanPort, '/audio-client.html?token=bad')).status, 403);
    const okPage = await httpGet(st.lanPort, `/audio-client.html?token=${st.token}`);
    assert.strictEqual(okPage.status, 200);
    assert.ok(okPage.body.includes('反向音频流'));

    // Reject invalid token on WS listen
    const badWs = await wsConnect(st.lanPort, '/api/reverse-audio/listen?token=bad');
    assert.strictEqual(badWs.status, 403);

    // Valid listener receives JSON config frame and fanned-out PCM frame
    const listener = await wsConnect(st.lanPort, `/api/reverse-audio/listen?token=${st.token}`);
    assert.strictEqual(listener.status, 101);
    const received = [];
    let acc = listener.head && listener.head.length ? Buffer.from(listener.head) : Buffer.alloc(0);
    const gotFrames = new Promise((resolve) => {
      const check = () => {
        while (true) {
          const f = decodeServerFrame(acc);
          if (!f) break;
          acc = f.rest;
          received.push(f);
        }
        if (received.length >= 2) resolve();
      };
      listener.socket.on('data', (c) => {
        acc = Buffer.concat([acc, c]);
        check();
      });
      check();
    });

    // Simulate masked ingest client pushing a 16-byte PCM chunk over handleIngestUpgrade
    const samplePcm = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    const mockIngestReq = { url: `/api/reverse-audio/ingest?token=${st.token}`, headers: { 'sec-websocket-key': crypto.randomBytes(16).toString('base64') } };
    const ingestSock = new EventEmitter();
    ingestSock.destroyed = false;
    ingestSock.write = () => true;
    ingestSock.end = () => { ingestSock.destroyed = true; };
    ingestSock.destroy = () => { ingestSock.destroyed = true; };
    ra.handleIngestUpgrade(mockIngestReq, ingestSock, Buffer.alloc(0));
    ingestSock.emit('data', makeMaskedBinaryFrame(samplePcm));

    await gotFrames;
    assert.strictEqual(received[0].opcode, 0x01);
    const cfg = JSON.parse(received[0].payload.toString('utf8'));
    assert.strictEqual(cfg.type, 'config');
    assert.strictEqual(cfg.sampleRate, 48000);
    assert.strictEqual(received[1].opcode, 0x02);
    assert.deepStrictEqual(received[1].payload, samplePcm);

    // Bidirectional phone -> server -> listener/PC control sync
    const gotControlAck = new Promise((resolve) => {
      const check = () => {
        if (received.length >= 3) resolve();
      };
      listener.socket.on('data', check);
      check();
    });
    listener.socket.write(makeMaskedTextFrame(JSON.stringify({
      type: 'control',
      bufferMs: 160,
      volume: 65,
      muted: true,
    })));
    await gotControlAck;
    const syncedStatus = ra.getStatus();
    assert.strictEqual(syncedStatus.bufferMs, 160);
    assert.strictEqual(syncedStatus.clientVolume, 65);
    assert.strictEqual(syncedStatus.clientMuted, true);
    const ackCfg = JSON.parse(received[2].payload.toString('utf8'));
    assert.strictEqual(ackCfg.type, 'config');
    assert.strictEqual(ackCfg.bufferMs, 160);
    assert.strictEqual(ackCfg.volume, 65);
    assert.strictEqual(ackCfg.muted, true);

    listener.socket.destroy();
    const stopped = await ra.stop();
    assert.strictEqual(stopped.running, false);
    assert.strictEqual(stopped.lanPort, 0);
  } finally {
    await ra.stop();
  }

  // 4. CacheManager safety, age filter, size trim, memory + electron HTTP cache hook
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-cache-test-'));
  const openCacheDir = path.join(tmpRoot, 'open-cache');
  const dragOutRoot = path.join(tmpRoot, 'drag-out');
  const fakeTmp = path.join(tmpRoot, 'tmp');
  const userDataDir = path.join(tmpRoot, 'data');
  fs.mkdirSync(openCacheDir, { recursive: true });
  fs.mkdirSync(dragOutRoot, { recursive: true });
  fs.mkdirSync(fakeTmp, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  try {
    const prefsFile = path.join(userDataDir, 'app-prefs.json');
    const accountFile = path.join(userDataDir, 'account.json');
    fs.writeFileSync(prefsFile, '{"ok":true}', 'utf8');
    fs.writeFileSync(accountFile, '{"token":"keep"}', 'utf8');

    const oldFile = path.join(openCacheDir, 'old.bin');
    const newFile = path.join(dragOutRoot, 'new.bin');
    const tmpLogDir = path.join(fakeTmp, 'vivo-connect-logs');
    fs.mkdirSync(tmpLogDir, { recursive: true });
    const tmpLog = path.join(tmpLogDir, 'app.log');
    const unrelatedTmp = path.join(fakeTmp, 'someone-else.tmp');
    fs.writeFileSync(oldFile, Buffer.alloc(1024, 1));
    fs.writeFileSync(newFile, Buffer.alloc(2048, 2));
    fs.writeFileSync(tmpLog, Buffer.alloc(512, 3));
    fs.writeFileSync(unrelatedTmp, Buffer.alloc(256, 4));
    const tenDaysAgo = (Date.now() - 10 * 86400 * 1000) / 1000;
    fs.utimesSync(oldFile, tenDaysAgo, tenDaysAgo);

    const thumbMap = new Map([['k1', { buf: Buffer.alloc(300) }]]);
    let electronClearCalls = 0;
    const cm = new CacheManager({
      openCacheDir,
      dragOutRoot,
      tmpDir: fakeTmp,
      thumbCache: thumbMap,
      onClearElectronCache: async () => { electronClearCalls += 1; },
    });

    const statsBefore = cm.getStats();
    assert.strictEqual(statsBefore.categories.openCache.bytes, 1024);
    assert.strictEqual(statsBefore.categories.dragOut.bytes, 2048);
    assert.strictEqual(statsBefore.categories.tempArtifacts.bytes, 512);
    assert.strictEqual(statsBefore.categories.memoryCache.bytes, 300);

    // Age-based clean deletes only >7d oldFile
    await cm.clear({ maxAgeDays: 7, includeElectronCache: false });
    assert.strictEqual(fs.existsSync(oldFile), false);
    assert.strictEqual(fs.existsSync(newFile), true);
    assert.strictEqual(electronClearCalls, 0);

    // Size-based trim deletes oldest file first when exceeding maxSizeMb
    const bigOld = path.join(openCacheDir, 'big-old.bin');
    const bigNew = path.join(openCacheDir, 'big-new.bin');
    fs.writeFileSync(bigOld, Buffer.alloc(600 * 1024, 5));
    fs.writeFileSync(bigNew, Buffer.alloc(600 * 1024, 6));
    const twoDaysAgo = (Date.now() - 2 * 86400 * 1000) / 1000;
    fs.utimesSync(bigOld, twoDaysAgo, twoDaysAgo);
    await cm.clear({ maxSizeMb: 1, includeElectronCache: false });
    assert.strictEqual(fs.existsSync(bigOld), false);
    assert.strictEqual(fs.existsSync(bigNew), true);

    // Manual full clean clears remaining caches + thumbCache + calls Electron clearCache hook
    const fullRes = await cm.clear({ includeElectronCache: true });
    assert.strictEqual(fullRes.ok, true);
    assert.strictEqual(fullRes.electronCacheCleared, true);
    assert.strictEqual(electronClearCalls, 1);
    assert.strictEqual(fs.existsSync(newFile), false);
    assert.strictEqual(fs.existsSync(bigNew), false);
    assert.strictEqual(fs.existsSync(tmpLog), false);
    assert.strictEqual(thumbMap.size, 0);

    // Never touch unrelated temp files or user data files
    assert.strictEqual(fs.existsSync(unrelatedTmp), true);
    assert.strictEqual(fs.existsSync(prefsFile), true);
    assert.strictEqual(fs.existsSync(accountFile), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  // 5. Main server routes integration (/api/reverse-audio/*, /api/cache/*, /api/app/prefs)
  const appTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-srv-extras-'));
  const app = createAppServer({
    callbackPort: 0,
    appPrefsPath: path.join(appTmp, 'app-prefs.json'),
    openCacheDir: path.join(appTmp, 'open-cache'),
    dragOutRoot: path.join(appTmp, 'drag-out'),
    disableAutoCacheClean: true,
  });
  const srvPort = await listenWithRetry(app.server, 0);
  const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port: srvPort,
      path: urlPath,
      method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
  try {
    const raSt = await reqJson('GET', '/api/reverse-audio/status');
    assert.strictEqual(raSt.status, 200);
    assert.strictEqual(raSt.data.status.running, false);
    const raStart = await reqJson('POST', '/api/reverse-audio/start', { source: 'tone', enableLan: false });
    assert.strictEqual(raStart.status, 200);
    assert.strictEqual(raStart.data.status.running, true);
    const raCfg = await reqJson('POST', '/api/reverse-audio/config', { bufferMs: 40, volume: 82, muted: true });
    assert.strictEqual(raCfg.status, 200);
    assert.strictEqual(raCfg.data.status.bufferMs, 40);
    assert.strictEqual(raCfg.data.status.clientVolume, 82);
    assert.strictEqual(raCfg.data.status.clientMuted, true);
    const raStop = await reqJson('POST', '/api/reverse-audio/stop', {});
    assert.strictEqual(raStop.status, 200);
    assert.strictEqual(raStop.data.status.running, false);

    const cacheSt = await reqJson('GET', '/api/cache/status');
    assert.strictEqual(cacheSt.status, 200);
    assert.strictEqual(cacheSt.data.ok, true);
    const cacheClr = await reqJson('POST', '/api/cache/clear', { includeElectronCache: false });
    assert.strictEqual(cacheClr.status, 200);
    assert.strictEqual(cacheClr.data.ok, true);

    const pRes = await reqJson('POST', '/api/app/prefs', {
      autoCleanCacheOnExit: true,
      autoCleanCacheMaxAgeDays: 14,
      autoCleanCacheMaxSizeMb: 200,
    });
    assert.strictEqual(pRes.status, 200);
    assert.strictEqual(pRes.data.prefs.autoCleanCacheOnExit, true);
    assert.strictEqual(pRes.data.prefs.autoCleanCacheMaxAgeDays, 14);
    assert.strictEqual(pRes.data.prefs.autoCleanCacheMaxSizeMb, 200);
  } finally {
    await app.dispose({ closeServer: true, stopServiceManager: false });
    fs.rmSync(appTmp, { recursive: true, force: true });
  }
}

async function testAdbDaemonRecoveryAndPcMusicCoverFix() {
  const { ReverseAudioManager } = require('../../src/reverse-audio');
  const { CacheManager } = require('../../src/cache-manager');
  const { isReverseAudioReceiverTrack } = require('../../src/adb-music');

  // 1. pc-music.js uses AsStreamForRead reflection and never calls COM GetInputStreamAt directly
  const pcMusicSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'pc-music.js'), 'utf8');
  assert.ok(pcMusicSrc.includes("GetMethod('AsStreamForRead'"));
  assert.ok(!pcMusicSrc.includes('.GetInputStreamAt('));

  // 2. audio-client.html clears mediaSession instead of publishing a fake track
  const audioClientHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'audio-client.html'), 'utf8');
  assert.ok(!audioClientHtml.includes('new MediaMetadata('));
  assert.ok(audioClientHtml.includes('navigator.mediaSession.metadata = null'));

  // 3. AdbManager.listDevices() & connectWireless() restart daemon once and retry on timeout
  {
    const mgr = new AdbManager('adb');
    let restartCalls = 0;
    let devCalls = 0;
    let connCalls = 0;
    let daemonWedged = true;
    mgr.restartServer = async () => {
      restartCalls += 1;
      daemonWedged = false;
      return { ok: true };
    };
    mgr.runAdb = async (args) => {
      if (args[0] === 'devices') {
        devCalls += 1;
        if (daemonWedged) {
          const err = new Error('Command timed out');
          err.killed = true;
          throw err;
        }
        return { stdout: 'List of devices attached\n192.168.1.9:5555\tdevice product:p model:m\n', stderr: '' };
      }
      if (args[0] === 'connect') {
        connCalls += 1;
        if (connCalls === 1) {
          daemonWedged = true;
          const err = new Error('Command timed out');
          err.killed = true;
          throw err;
        }
        return { stdout: 'connected to 192.168.1.9:5555\n', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    };
    const devs = await mgr.listDevices({ quick: true });
    assert.strictEqual(devs.length, 1);
    assert.strictEqual(restartCalls, 1);
    const conn = await mgr.connectWireless('192.168.1.9', 5555);
    assert.strictEqual(conn.ok, true);
    assert.strictEqual(restartCalls, 2);

    // Remote timeout with healthy local daemon must NOT restart adb.exe
    let healthyConnCalls = 0;
    mgr.runAdb = async (args) => {
      if (args[0] === 'devices') return { stdout: 'List of devices attached\n', stderr: '' };
      if (args[0] === 'connect') {
        healthyConnCalls += 1;
        const err = new Error('Command timed out');
        err.killed = true;
        throw err;
      }
      return { stdout: '', stderr: '' };
    };
    await assert.rejects(() => mgr.connectWireless('192.168.1.99', 5555), /超时/);
    assert.strictEqual(restartCalls, 2, 'healthy local daemon must not be restarted on remote IP timeout');
    assert.strictEqual(healthyConnCalls, 1);
  }

  // 4. ReverseAudioManager.openOnDevice single-quotes query URL for Android sh
  {
    const ra = new ReverseAudioManager();
    const calls = [];
    const mockAdb = {
      runAdb: async (args) => {
        calls.push(args);
        return { stdout: '', stderr: '' };
      },
    };
    const stRa = await ra.start({ mainPort: 18380, enableLan: false });
    try {
      assert.ok(stRa.audioPort > 0 && stRa.audioPort !== 18380, 'ADB reverse must use isolated audio port, not mainPort 18380');
      assert.strictEqual(stRa.lanPort, 0, 'enableLan: false must bind loopback only');
      await ra.openOnDevice('192.168.6.215:38381', { adbManager: mockAdb });
      const revCall = calls.find((a) => a.includes('reverse') && !a.includes('--remove'));
      assert.deepStrictEqual(revCall, ['-s', '192.168.6.215:38381', 'reverse', `tcp:${stRa.audioPort}`, `tcp:${stRa.audioPort}`]);
      const amCall = calls.find((a) => a.includes('am'));
      assert.ok(amCall, 'am start must be called');
      const dIdx = amCall.indexOf('-d');
      assert.ok(dIdx > 0 && amCall[dIdx + 1].startsWith(`'http://127.0.0.1:${stRa.audioPort}/audio-client.html?token=`));
      assert.ok(amCall[dIdx + 1].endsWith("'"));
    } finally {
      await ra.stop();
    }
    const removeCall = calls.find((a) => a.includes('reverse') && a.includes('--remove'));
    assert.deepStrictEqual(removeCall, ['-s', '192.168.6.215:38381', 'reverse', '--remove', `tcp:${stRa.audioPort}`], 'stop() must remove ADB reverse tunnel');
  }

  // 5. AdbMusicMonitor ignores reverse-audio receiver MediaSession and prioritizes pc:local when preferPcMusic is true
  {
    assert.strictEqual(isReverseAudioReceiverTrack({ trackName: '电脑音频实时串流', artistName: 'vivo 轻连', albumName: '' }), true);
    assert.strictEqual(isReverseAudioReceiverTrack({ trackName: 'http://127.0.0.1:18380/audio-client.html?token=abc', artistName: '', albumName: '' }), true);
    assert.strictEqual(isReverseAudioReceiverTrack({ trackName: '零れる光の波紋', artistName: 'VISUAL ARTS / Key', albumName: '' }), false);

    const probed = [];
    const mockAdb = {
      runAdb: async (args) => {
        if (args.includes('shell')) {
          probed.push(args[1]);
          return {
            stdout: 'package=com.android.chrome\nstate=PlaybackState {state=PLAYING(3), position=1000, updated=1}\nmetadata: size=2, description=电脑音频实时串流, vivo 轻连, null\n',
            stderr: '',
          };
        }
        return { stdout: '', stderr: '' };
      },
    };
    const mockPc = {
      isSupported: () => true,
      poll: async () => {
        probed.push('pc:local');
        return {
          ok: true,
          hasTrack: true,
          isPlaying: true,
          sourceAppId: 'cloudmusic.exe',
          trackName: 'Test Song',
          artistName: 'Test Artist',
          positionMs: 1000,
          durationMs: 100000,
        };
      },
      stop: () => {},
    };
    const mon = new AdbMusicMonitor({
      adbManager: mockAdb,
      getTargetSerials: () => ['phone-1', 'pc:local'],
      preferPcMusic: () => true,
      pcMusicProvider: mockPc,
    });
    const st = await mon.pollOnce();
    assert.strictEqual(st.serial, 'pc:local');
    assert.strictEqual(probed[0], 'pc:local', 'pc:local must be polled first when preferPcMusic is true');

    // Without preferPcMusic, reverse-audio browser MediaSession on phone must be ignored
    const mon2 = new AdbMusicMonitor({
      adbManager: mockAdb,
      getTargetSerials: () => ['phone-1'],
    });
    const st2 = await mon2.pollOnce();
    assert.strictEqual(st2.hasTrack, false);
  }

  // 6. CacheManager protects active process SMTC worker script while cleaning stale PID script
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-smtc-protect-'));
    try {
      const activeFile = path.join(tmpDir, `vivo-pc-music-smtc-${process.pid}-aaaa1111.ps1`);
      const staleFile = path.join(tmpDir, 'vivo-pc-music-smtc-999999-bbbb2222.ps1');
      fs.writeFileSync(activeFile, '# active', 'utf8');
      fs.writeFileSync(staleFile, '# stale', 'utf8');
      const cm = new CacheManager({ tmpDir });
      await cm.clear({ includeElectronCache: false });
      assert.strictEqual(fs.existsSync(activeFile), true, 'active process SMTC script must be preserved');
      assert.strictEqual(fs.existsSync(staleFile), false, 'stale SMTC script must be cleaned');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

async function testNativeWindowsProcessLoopbackHelper() {
  const { ReverseAudioManager } = require('../../src/reverse-audio');

  // 1. Source, build script & compiled helper exist; UI has process loopback controls
  assert.ok(fs.existsSync(path.join(ROOT_DIR, 'scripts', 'audio-helper', 'VivoAudioLoopbackHelper.cs')));
  assert.ok(fs.existsSync(path.join(ROOT_DIR, 'scripts', 'build-audio-helper.js')));
  const helperExe = path.join(ROOT_DIR, 'vendor', 'audio', 'vivo-audio-loopback-helper.exe');
  assert.ok(fs.existsSync(helperExe), 'compiled vivo-audio-loopback-helper.exe must exist');
  const html = readFrontendBundle();
  assert.ok(html.includes('value="wasapi-system"'));
  assert.ok(html.includes('value="wasapi-process"'));
  assert.ok(html.includes('id="reverseAudioProcessRow"'));
  assert.ok(html.includes('id="reverseAudioProcessSelect"'));
  assert.ok(html.includes('reverse-audio-vu'));

  // 2. Native capture framing, VU event emission & clean stdin stop using mock child process
  {
    const fakeProc = new EventEmitter();
    fakeProc.stdout = new EventEmitter();
    fakeProc.stderr = new EventEmitter();
    const stdinWrites = [];
    fakeProc.stdin = {
      destroyed: false,
      write: (d) => { stdinWrites.push(String(d)); return true; },
      end: () => { fakeProc.stdin.destroyed = true; },
    };
    fakeProc.killed = false;
    fakeProc.kill = () => { fakeProc.killed = true; fakeProc.emit('exit', 0); };

    const spawnArgs = [];
    const ra = new ReverseAudioManager({
      helperPath: helperExe,
      spawnImpl: (_cmd, args) => {
        spawnArgs.push(...args);
        setTimeout(() => {
          fakeProc.stderr.emit('data', Buffer.from('{"type":"ready","mode":"process","pid":4242,"sampleRate":48000,"channels":2}\n'));
        }, 10);
        return fakeProc;
      },
    });
    const vuEvents = [];
    ra.on('vu', (v) => vuEvents.push(v));
    const st = await ra.start({
      source: 'wasapi-process',
      targetPid: 4242,
      targetProcessName: '网易云音乐',
      sampleRate: 48000,
      channels: 2,
      enableLan: false,
    });
    assert.strictEqual(st.running, true);
    assert.strictEqual(st.nativeCapture, true);
    assert.strictEqual(st.targetPid, 4242);
    assert.strictEqual(st.targetProcessName, '网易云音乐');
    assert.ok(spawnArgs.includes('--mode=process'));
    assert.ok(spawnArgs.includes('--pid=4242'));

    // Emit exact 20ms PCM chunk (3840 bytes @ 48kHz stereo 16-bit) & VU line
    fakeProc.stdout.emit('data', Buffer.alloc(3840, 7));
    fakeProc.stderr.emit('data', Buffer.from('{"type":"vu","peak":0.42}\n'));
    assert.strictEqual(ra.getStatus().stats.framesSent, 1);
    assert.strictEqual(ra.getStatus().stats.bytesSent, 3840);
    assert.strictEqual(vuEvents.length, 1);
    assert.strictEqual(vuEvents[0].peak, 0.42);

    const stopped = await ra.stop();
    assert.strictEqual(stopped.running, false);
    assert.strictEqual(stopped.nativeCapture, false);
    assert.ok(stdinWrites.some((s) => s.includes('stop')));
    fakeProc.emit('exit', 0);
  }

  // 3. Live Windows session enumeration & /api/reverse-audio/sessions route
  if (process.platform === 'win32') {
    const app = createAppServer({ callbackPort: 0, disableAutoCacheClean: true });
    const port = await listenWithRetry(app.server, 0);
    try {
      const liveSessions = await app.reverseAudio.listAudioSessions();
      assert.strictEqual(liveSessions.ok, true);
      assert.strictEqual(typeof liveSessions.processLoopbackSupported, 'boolean');
      assert.ok(Array.isArray(liveSessions.sessions));

      const httpRes = await new Promise((resolve, reject) => {
        http.get({ hostname: '127.0.0.1', port, path: '/api/reverse-audio/sessions' }, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
        }).on('error', reject);
      });
      assert.strictEqual(httpRes.status, 200);
      assert.strictEqual(httpRes.data.ok, true);
      assert.ok(Array.isArray(httpRes.data.sessions));
    } finally {
      await app.dispose({ closeServer: true, stopServiceManager: false });
    }
  }
}

async function testPcMusicLocalNeteaseCacheAndCloudSearchFix() {
  const { lookupLocalNeteaseTrack } = require('../../src/pc-music');

  // 1. Local NetEase webdata history + lyric file resolves songId & bilingual lyrics offline
  const fakeLocalAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-ncm-local-'));
  try {
    const fileDir = path.join(fakeLocalAppData, 'NetEase', 'CloudMusic', 'webdata', 'file');
    const lyrDir = path.join(fakeLocalAppData, 'NetEase', 'CloudMusic', 'webdata', 'lyric');
    fs.mkdirSync(fileDir, { recursive: true });
    fs.mkdirSync(lyrDir, { recursive: true });
    fs.writeFileSync(
      path.join(fileDir, 'history'),
      JSON.stringify([
        {
          track: {
            id: 1311346849,
            name: '夜奏花',
            artists: [{ name: 'YURiKA' }, { name: 'VISUAL ARTS / Key' }],
            album: { name: 'Summer Pockets OST' },
            duration: 352960,
          },
        },
      ]),
      'utf8'
    );
    fs.writeFileSync(
      path.join(lyrDir, '1311346849'),
      JSON.stringify({
        lrc: { lyric: '[00:01.344]夜空を見上げて\n' },
        tlyric: { lyric: '[00:01.344]仰望夜空\n' },
      }),
      'utf8'
    );
    const hit = lookupLocalNeteaseTrack({
      trackName: '夜奏花',
      artistName: 'YURiKA / VISUAL ARTS / Key',
      durationMs: 352000,
      localAppData: fakeLocalAppData,
    });
    assert.ok(hit, 'local NetEase cache should match track');
    assert.strictEqual(hit.songId, '1311346849');
    assert.strictEqual(hit.localLyricHit, true);
    assert.ok(hit.mainLrc.includes('夜空を見上げて'));
    assert.ok(hit.transLrc.includes('仰望夜空'));
  } finally {
    fs.rmSync(fakeLocalAppData, { recursive: true, force: true });
  }

  // 2. _lookupNeteaseSong uses POST /api/cloudsearch/pc (ar/al/dt) even when search/get/web returns code=405
  const seenUrls = [];
  const mon = new AdbMusicMonitor({
    fetchImpl: async (url, opts) => {
      seenUrls.push({ url, method: (opts && opts.method) || 'GET' });
      if (url.includes('/api/cloudsearch/pc')) {
        return {
          ok: true,
          json: async () => ({
            code: 200,
            result: {
              songs: [
                {
                  id: 1311346849,
                  name: '夜奏花',
                  ar: [{ name: 'YURiKA' }, { name: 'VISUAL ARTS / Key' }],
                  al: { name: 'Summer Pockets OST', picUrl: 'https://example.com/p.jpg' },
                  dt: 352960,
                },
              ],
            },
          }),
        };
      }
      return { ok: true, json: async () => ({ code: 405, result: {} }) };
    },
  });
  const song = await mon._lookupNeteaseSong('夜奏花', 'YURiKA / VISUAL ARTS / Key', 352000, '');
  assert.ok(song && String(song.id) === '1311346849');
  assert.strictEqual(song.duration, 352960);
  assert.strictEqual(song.album.name, 'Summer Pockets OST');
  assert.strictEqual(seenUrls[0].method, 'POST');
  assert.ok(seenUrls[0].url.includes('/api/cloudsearch/pc'));
}

async function testYrcWordByWordKaraokeLyrics() {
  const { parseYrcLyrics, mergeYrcWithTranslation } = require('../../src/adb-music');
  const { lookupLocalNeteaseTrack } = require('../../src/pc-music');
  const rootDir = path.join(__dirname, '..', '..');

  // 1. parseYrcLyrics parses NetEase YRC lines, skips JSON metadata, handles (0,0,0), and sorts by timeMs
  const sampleYrc = [
    '{"t":0,"c":[{"tx":"作词: 魁"}]}',
    '[10170,5810](10170,1310,0)花(11480,300,0)火(11780,1710,0)に',
    '[0,0](0,0,0)作词 : 魁',
    '[1220,7590](1220,490,0)夜(1710,1060,0)空(2770,2700,0)を',
  ].join('\n');
  const parsed = parseYrcLyrics(sampleYrc);
  assert.strictEqual(parsed.length, 3, 'JSON metadata line must be ignored');
  assert.strictEqual(parsed[0].timeMs, 0);
  assert.strictEqual(parsed[0].durationMs, 0);
  assert.deepStrictEqual(parsed[0].words, [{ timeMs: 0, durationMs: 0, text: '作词 : 魁' }]);
  assert.strictEqual(parsed[1].timeMs, 1220);
  assert.strictEqual(parsed[1].durationMs, 7590);
  assert.strictEqual(parsed[1].text, '夜空を');
  assert.deepStrictEqual(parsed[1].words, [
    { timeMs: 1220, durationMs: 490, text: '夜' },
    { timeMs: 1710, durationMs: 1060, text: '空' },
    { timeMs: 2770, durationMs: 2700, text: 'を' },
  ]);
  assert.strictEqual(parsed[2].timeMs, 10170);
  assert.strictEqual(parsed[2].text, '花火に');

  // 2. mergeYrcWithTranslation aligns translation LRC within 800ms tolerance while preserving words[]
  const sampleTrans = [
    '[00:01.600]仰望夜空',
    '[00:12.000]超出容差不应匹配',
  ].join('\n');
  const merged = mergeYrcWithTranslation(sampleYrc, sampleTrans);
  assert.strictEqual(merged[1].translation, '仰望夜空');
  assert.strictEqual(merged[1].words.length, 3);
  assert.strictEqual(merged[2].translation, undefined);

  // 3. lookupLocalNeteaseTrack reads yrc.lyric and ytlrc.lyric from local NetEase webdata
  const fakeLocalAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-ncm-yrc-'));
  try {
    const fileDir = path.join(fakeLocalAppData, 'NetEase', 'CloudMusic', 'webdata', 'file');
    const lyrDir = path.join(fakeLocalAppData, 'NetEase', 'CloudMusic', 'webdata', 'lyric');
    fs.mkdirSync(fileDir, { recursive: true });
    fs.mkdirSync(lyrDir, { recursive: true });
    fs.writeFileSync(
      path.join(fileDir, 'history'),
      JSON.stringify([
        {
          track: {
            id: 1311346849,
            name: '夜奏花',
            artists: [{ name: 'YURiKA' }],
            album: { name: 'Summer Pockets OST' },
            duration: 352960,
          },
        },
      ]),
      'utf8'
    );
    fs.writeFileSync(
      path.join(lyrDir, '1311346849'),
      JSON.stringify({
        yrc: { lyric: '[1220,7590](1220,490,0)夜(1710,1060,0)空\n' },
        ytlrc: { lyric: '[00:01.220]夜空\n' },
        lrc: { lyric: '[00:01.220]夜空\n' },
      }),
      'utf8'
    );
    const localHit = lookupLocalNeteaseTrack({
      trackName: '夜奏花',
      artistName: 'YURiKA',
      durationMs: 352000,
      localAppData: fakeLocalAppData,
    });
    assert.ok(localHit, 'local NetEase YRC cache should match track');
    assert.strictEqual(localHit.localLyricHit, true);
    assert.ok(localHit.yrcLrc.includes('(1220,490,0)夜'));
    assert.ok(localHit.ytransLrc.includes('夜空'));
  } finally {
    fs.rmSync(fakeLocalAppData, { recursive: true, force: true });
  }

  // 4. AdbMusicMonitor._resolveOnlineEnrichment prefers interface3 yrc.lyric and falls back to plain LRC
  const makeEnrichMon = (lyricPayload) => {
    const requestedUrls = [];
    const mon = new AdbMusicMonitor({
      fetchImpl: async (url) => {
        requestedUrls.push(String(url));
        if (String(url).includes('/api/song/lyric')) {
          return { ok: true, json: async () => lyricPayload };
        }
        return { ok: true, json: async () => ({ code: 200, songs: [] }) };
      },
    });
    return { mon, requestedUrls };
  };

  const yrcCase = makeEnrichMon({
    code: 200,
    yrc: { lyric: '[1220,7590](1220,490,0)夜(1710,1060,0)空\n' },
    ytlrc: { lyric: '[00:01.220]夜空翻译\n' },
    lrc: { lyric: '[00:01.220]夜空\n' },
  });
  await yrcCase.mon._resolveOnlineEnrichment(
    '__pc__',
    'yrc-key-1',
    '夜奏花',
    'YURiKA',
    '',
    352960,
    true,
    '1311346849',
    'cloudmusic.exe'
  );
  const yrcCached = yrcCase.mon._enrichCache.get('yrc-key-1');
  assert.ok(yrcCase.requestedUrls.some((u) => u.includes('interface3.music.163.com/api/song/lyric') && u.includes('yv=1')));
  assert.strictEqual(yrcCached.lyricsSource, 'netease_yrc');
  assert.ok(Array.isArray(yrcCached.lyrics) && yrcCached.lyrics.length === 1);
  assert.ok(Array.isArray(yrcCached.lyrics[0].words) && yrcCached.lyrics[0].words.length === 2);
  assert.strictEqual(yrcCached.lyrics[0].translation, '夜空翻译');

  const lrcFallbackCase = makeEnrichMon({
    code: 200,
    lrc: { lyric: '[00:01.220]普通歌词\n' },
    tlyric: { lyric: '[00:01.220]普通翻译\n' },
  });
  await lrcFallbackCase.mon._resolveOnlineEnrichment(
    '__pc__',
    'lrc-key-1',
    'PlainSong',
    'Artist',
    '',
    180000,
    true,
    '999001',
    'cloudmusic.exe'
  );
  const lrcCached = lrcFallbackCase.mon._enrichCache.get('lrc-key-1');
  assert.strictEqual(lrcCached.lyricsSource, 'netease');
  assert.ok(Array.isArray(lrcCached.lyrics) && lrcCached.lyrics.length === 1);
  assert.strictEqual(lrcCached.lyrics[0].text, '普通歌词');
  assert.strictEqual(lrcCached.lyrics[0].translation, '普通翻译');
  assert.strictEqual(lrcCached.lyrics[0].words, undefined);

  // 5. Static wiring checks for karaoke CSS & JS hooks
  const css = fs.readFileSync(path.join(rootDir, 'public', 'css', 'app.css'), 'utf8');
  assert.ok(css.includes('@property --kw-g'), 'app.css must register typed @property --kw-g for smooth glow transition');
  assert.ok(css.includes('.mi-kword'), 'app.css must style .mi-kword');
  assert.ok(css.includes('.mi-kword.is-sung'), 'app.css must keep persistent glow on .mi-kword.is-sung');
  assert.ok(css.includes('--kw-p'), 'app.css must use --kw-p variable');
  assert.ok(
    /\.mi-stage-line\.is-karaoke[\s\S]{0,200}text-shadow:\s*none;/.test(css),
    'app.css must disable whole-line text-shadow on karaoke stage lines'
  );
  assert.ok(
    /\.mi-stage-line\.is-karaoke\s+\.mi-kword\s*\{[^}]*transition:\s*--kw-g\s/.test(css),
    'app.css must smoothly transition --kw-g on karaoke words'
  );
  assert.ok(
    !/\.mi-lyric-line\.active\s+\.mi-kword[^{]*\{[^}]*drop-shadow/.test(css),
    'app.css must not apply drop-shadow glow to top expanded-panel lyrics'
  );
  assert.ok(
    /\.mi-lyric-line\.active\s+\.mi-kword\s*\{[^}]*--kw-lit:\s*var\(--mi-accent-text/.test(css),
    'app.css active lyric line must fill from dim neutral to accent color'
  );

  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="musicWordLyricsCheck"'), 'index.html must include musicWordLyricsCheck toggle');
  assert.ok(indexHtml.includes('setMusicWordLyricsEnabled'), 'index.html must wire setMusicWordLyricsEnabled');

  const islandJs = fs.readFileSync(path.join(rootDir, 'public', 'js', '06-search-and-music-island.js'), 'utf8');
  for (const needle of [
    'buildKaraokeWordsHtml',
    'fillKaraokeMainSpan',
    'updateKaraokeWordSweep',
    'syncKaraokeRaf',
    'isMusicWordLyricsEnabled',
    'isEffectiveWordLyricsActive',
    'is-karaoke',
    'is-sung',
  ]) {
    assert.ok(islandJs.includes(needle), `06-search-and-music-island.js missing: ${needle}`);
  }

  // 6. AppPrefs defaults musicWordLyricsEnabled=true and persists false/true
  const { AppPrefsStore } = require('../../src/app-prefs');
  const tmpPrefsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-word-lyr-prefs-'));
  try {
    const store = new AppPrefsStore({ filePath: path.join(tmpPrefsDir, 'app-prefs.json') });
    assert.strictEqual(store.get().musicWordLyricsEnabled, true);
    assert.strictEqual(store.update({ musicWordLyricsEnabled: false }).musicWordLyricsEnabled, false);
    assert.strictEqual(store.update({ musicWordLyricsEnabled: true }).musicWordLyricsEnabled, true);
  } finally {
    fs.rmSync(tmpPrefsDir, { recursive: true, force: true });
  }
}

async function testMusicLyricsStyle2RnpArcAndSettings() {
  const vm = require('vm');
  const { AppPrefsStore } = require('../../src/app-prefs');
  const rootDir = path.join(__dirname, '..', '..');

  // 1. AppPrefs defaults, clamping, enum guards, and persistence for Style 2 prefs
  const tmpPrefsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-style2-prefs-'));
  try {
    const store = new AppPrefsStore({ filePath: path.join(tmpPrefsDir, 'app-prefs.json') });
    const d0 = store.get();
    assert.strictEqual(d0.musicLyricsStyle, 'style1');
    assert.strictEqual(d0.musicRnpZoom, true);
    assert.strictEqual(d0.musicRnpRotate, true);
    assert.strictEqual(d0.musicRnpCurvature, 30);
    assert.strictEqual(d0.musicRnpKaraokeAnim, 'float');
    assert.strictEqual(d0.musicRnpStagger, true);
    assert.strictEqual(d0.musicRnpFontSize, 51);
    assert.strictEqual(d0.musicRnpGap, 208);
    assert.strictEqual(d0.musicBackdropDim, 50);

    const u1 = store.update({
      musicLyricsStyle: 'style2',
      musicRnpZoom: false,
      musicRnpRotate: false,
      musicRnpCurvature: 999,
      musicRnpKaraokeAnim: 'slide',
      musicRnpStagger: false,
      musicRnpFontSize: 5,
      musicRnpGap: 500,
      musicBackdropDim: -10,
    });
    assert.strictEqual(u1.musicLyricsStyle, 'style2');
    assert.strictEqual(u1.musicRnpZoom, false);
    assert.strictEqual(u1.musicRnpRotate, false);
    assert.strictEqual(u1.musicRnpCurvature, 80, 'curvature must clamp to max 80');
    assert.strictEqual(u1.musicRnpKaraokeAnim, 'slide');
    assert.strictEqual(u1.musicRnpStagger, false);
    assert.strictEqual(u1.musicRnpFontSize, 16, 'fontSize must clamp to min 16');
    assert.strictEqual(u1.musicRnpGap, 360, 'gap must clamp to max 360');
    assert.strictEqual(u1.musicBackdropDim, 0, 'backdropDim must clamp to min 0');

    const uInvalid = store.update({
      musicLyricsStyle: 'bogus',
      musicRnpKaraokeAnim: 'bounce',
      musicRnpCurvature: 1,
      musicRnpFontSize: 200,
      musicRnpGap: -20,
      musicBackdropDim: 150,
    });
    assert.strictEqual(uInvalid.musicLyricsStyle, 'style2');
    assert.strictEqual(uInvalid.musicRnpKaraokeAnim, 'slide');
    assert.strictEqual(uInvalid.musicRnpCurvature, 10, 'curvature must clamp to min 10');
    assert.strictEqual(uInvalid.musicRnpFontSize, 84, 'fontSize must clamp to max 84');
    assert.strictEqual(uInvalid.musicRnpGap, 0, 'gap must clamp to min 0');
    assert.strictEqual(uInvalid.musicBackdropDim, 100, 'backdropDim must clamp to max 100');
  } finally {
    fs.rmSync(tmpPrefsDir, { recursive: true, force: true });
  }

  // 2. Extract and verify computeMusicRnpTransforms math via vm
  const islandJs = fs.readFileSync(path.join(rootDir, 'public', 'js', '06-search-and-music-island.js'), 'utf8');
  assert.ok(islandJs.includes('panel.offsetWidth'), 'syncMusicRnpLayout must use untransformed panel.offsetWidth');
  assert.ok(islandJs.includes('[panel, pill, stage, rnpStage]'), 'applyMusicAccentColor must propagate --mi-accent to #musicRnpStage');
  const fnStart = islandJs.indexOf('function computeMusicRnpTransforms(');
  assert.ok(fnStart >= 0, '06-search-and-music-island.js must define computeMusicRnpTransforms');
  const openBrace = islandJs.indexOf('{', islandJs.indexOf(')', fnStart));
  let depth = 0;
  let fnEnd = -1;
  for (let i = openBrace; i < islandJs.length; i += 1) {
    if (islandJs[i] === '{') depth += 1;
    else if (islandJs[i] === '}') {
      depth -= 1;
      if (depth === 0) { fnEnd = i + 1; break; }
    }
  }
  assert.ok(fnEnd > fnStart, 'computeMusicRnpTransforms must be well-formed');
  const ctx = vm.createContext({});
  vm.runInContext(islandJs.slice(fnStart, fnEnd), ctx);

  const heights = [44, 44, 44, 44, 44, 44];
  const resArc = ctx.computeMusicRnpTransforms({
    heights,
    focusIdx: 2,
    containerHeight: 600,
    viewportHeight: 900,
    fontSize: 32,
    zoom: true,
    rotate: true,
    curvature: 30,
    stagger: true,
    prevFocusIdx: 1,
    scrollingMode: false,
  });
  assert.strictEqual(resArc.length, heights.length);
  assert.strictEqual(resArc[2].scale, 1);
  assert.ok(resArc[1].scale < 1 && resArc[0].scale < resArc[1].scale, 'scale must decay monotonically away from focus');
  assert.strictEqual(resArc[2].rotate, 0);
  assert.ok(resArc[1].rotate < 0, 'lines above focus must tilt upward (negative deg)');
  assert.ok(resArc[3].rotate > 0, 'lines below focus must tilt downward (positive deg)');
  assert.ok(resArc[1].delay < resArc[2].delay && resArc[2].delay < resArc[3].delay, 'stagger delays must ripple forward');

  const resSteep = ctx.computeMusicRnpTransforms({
    heights,
    focusIdx: 2,
    containerHeight: 600,
    viewportHeight: 900,
    fontSize: 32,
    zoom: false,
    rotate: true,
    curvature: 60,
    stagger: false,
    prevFocusIdx: 1,
    scrollingMode: false,
  });
  assert.strictEqual(resSteep[0].scale, 1, 'zoom=false must keep scale=1');
  assert.ok(Math.abs(resSteep[3].rotate) > Math.abs(resArc[3].rotate), 'higher curvature must increase rotation angle');
  assert.strictEqual(resSteep[3].delay, 0, 'stagger=false must emit delay=0');

  // 3. Static HTML / CSS / JS wiring checks
  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  for (const needle of [
    'id="musicRnpStage"',
    'id="miRnpLyrics"',
    'id="musicLyricsStyle1Btn"',
    'id="musicLyricsStyle2Btn"',
    'id="musicStyle1Options"',
    'id="musicStyle2Options"',
    'id="musicRnpZoomCheck"',
    'id="musicRnpRotateCheck"',
    'id="musicRnpCurvatureRange"',
    'id="musicRnpKaraokeOff"',
    'id="musicRnpKaraokeFloat"',
    'id="musicRnpKaraokeSlide"',
    'id="musicRnpStaggerCheck"',
    'id="musicRnpFontSizeRange"',
    'id="musicRnpGapRange"',
    'id="musicBackdropDimRange"',
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing Style 2 element: ${needle}`);
  }

  const css = fs.readFileSync(path.join(rootDir, 'public', 'css', 'app.css'), 'utf8');
  for (const needle of [
    '.mi-panel.style2-mode',
    '.mi-backdrop.style2-mode',
    '--mi-dim-k',
    '.mi-rnp-stage',
    '.mi-rnp-lyrics',
    '.mi-rnp-line',
    '.mi-rnp-kword',
    '.rnp-karaoke-slide',
  ]) {
    assert.ok(css.includes(needle), `app.css missing Style 2 rule: ${needle}`);
  }
}

async function testGlobalScrollEdgeFadeAndBlur() {
  const rootDir = path.join(__dirname, '..', '..');
  const indexHtml = fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8');
  for (const needle of [
    'id="mainScrollWrap"',
    'class="main-edge-blur main-edge-blur-top"',
    'class="main-edge-blur main-edge-blur-bottom"',
  ]) {
    assert.ok(indexHtml.includes(needle), `index.html missing scroll edge element: ${needle}`);
  }

  const css = fs.readFileSync(path.join(rootDir, 'public', 'css', 'app.css'), 'utf8');
  assert.ok(css.includes('@property --edge-fade-top'), 'app.css must register @property --edge-fade-top');
  assert.ok(css.includes('@property --edge-fade-bottom'), 'app.css must register @property --edge-fade-bottom');
  assert.ok(
    /\.main-edge-blur-top\s*\{[^}]*backdrop-filter:\s*blur\(/.test(css),
    'app.css .main-edge-blur-top must apply progressive backdrop-filter blur'
  );
  assert.ok(
    /\.main-edge-blur-bottom\s*\{[^}]*backdrop-filter:\s*blur\(/.test(css),
    'app.css .main-edge-blur-bottom must apply progressive backdrop-filter blur'
  );

  const islandJs = fs.readFileSync(path.join(rootDir, 'public', 'js', '06-search-and-music-island.js'), 'utf8');
  assert.ok(islandJs.includes('function syncMainScrollEdges()'), '06-search-and-music-island.js must define syncMainScrollEdges');
  assert.ok(islandJs.includes('function initScrollEdgeFades()'), '06-search-and-music-island.js must define initScrollEdgeFades');
}

async function testLyricsInterludeDotsAndExtrasCardSpringAnim() {
  const vm = require('vm');
  const rootDir = path.join(__dirname, '..', '..');
  const islandJs = fs.readFileSync(path.join(rootDir, 'public', 'js', '06-search-and-music-island.js'), 'utf8');

  const extractFn = (src, name) => {
    const start = src.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `Could not find ${name}`);
    const open = src.indexOf('{', src.indexOf(')', start));
    let depth = 0;
    for (let i = open; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') {
        depth -= 1;
        if (depth === 0) return src.slice(start, i + 1);
      }
    }
    throw new Error(`Unclosed ${name}`);
  };

  const ctx = vm.createContext({});
  vm.runInContext(
    [
      extractFn(islandJs, 'buildDisplayLinesWithInterludes'),
      extractFn(islandJs, 'computeMusicRnpTransforms'),
    ].join('\n'),
    ctx
  );

  // 1. Intro (>5s), YRC gap (>=5s), no duplicate consecutive interludes
  const yrcRes = ctx.buildDisplayLinesWithInterludes([
    { timeMs: 8000, durationMs: 3000, text: '第一句' },
    { timeMs: 20000, durationMs: 2000, text: '第二句' },
    { timeMs: 22500, durationMs: 1500, text: '' },
    { timeMs: 29000, durationMs: 2000, text: '第三句' },
  ]);
  assert.strictEqual(yrcRes[0].isInterlude, true, 'intro >5s must insert interlude');
  assert.strictEqual(yrcRes[0].timeMs, 500);
  assert.strictEqual(yrcRes[1].text, '第一句');
  assert.strictEqual(yrcRes[2].isInterlude, true, 'YRC gap >=5s must insert interlude');
  assert.strictEqual(yrcRes[3].text, '第二句');
  assert.strictEqual(yrcRes[4].isInterlude, true, 'explicit blank gap >5s must insert interlude');
  assert.strictEqual(yrcRes[5].text, '第三句');

  // 2. Plain LRC without durationMs uses >=10s gap threshold
  const lrcRes = ctx.buildDisplayLinesWithInterludes([
    { timeMs: 1000, text: 'A' },
    { timeMs: 9000, text: 'B' },
    { timeMs: 22000, text: 'C' },
  ]);
  assert.strictEqual(lrcRes.length, 4, '8s LRC gap must not insert interlude; 13s gap must');
  assert.strictEqual(lrcRes[2].isInterlude, true);
  assert.strictEqual(lrcRes[3].text, 'C');

  // 3. Single-line pure music notice must skip interlude
  const pureRes = ctx.buildDisplayLinesWithInterludes([
    { timeMs: 12000, text: '纯音乐，请欣赏' },
  ]);
  assert.strictEqual(pureRes.length, 1);
  assert.strictEqual(pureRes[0].isInterlude, false);

  // 4. computeMusicRnpTransforms collapses inactive interlude and expands active interlude
  const heights = [44, 0, 44];
  const flags = [false, true, false];
  const trInactive = ctx.computeMusicRnpTransforms({
    heights,
    interludeFlags: flags,
    focusIdx: 0,
    containerHeight: 600,
    viewportHeight: 900,
    fontSize: 32,
    zoom: false,
    rotate: false,
    curvature: 30,
    stagger: false,
    prevFocusIdx: 0,
    scrollingMode: false,
  });
  const trActive = ctx.computeMusicRnpTransforms({
    heights,
    interludeFlags: flags,
    focusIdx: 1,
    containerHeight: 600,
    viewportHeight: 900,
    fontSize: 32,
    zoom: false,
    rotate: false,
    curvature: 30,
    stagger: false,
    prevFocusIdx: 1,
    scrollingMode: false,
  });
  const spanInactive = trInactive[2].top - trInactive[0].top;
  const spanActive = trActive[2].top - trActive[0].top;
  assert.ok(spanActive > spanInactive + 30, `active interlude must expand spacing (active=${spanActive}, inactive=${spanInactive})`);

  // 5. CSS & JS wiring guards
  const css = fs.readFileSync(path.join(rootDir, 'public', 'css', 'app.css'), 'utf8');
  for (const needle of [
    '@keyframes miInterludeBreath',
    '.mi-interlude-dot',
    '.mi-rnp-line.is-interlude',
    '.mi-stage-line.is-interlude',
  ]) {
    assert.ok(css.includes(needle), `app.css missing interlude rule: ${needle}`);
  }

  assert.ok(
    /\.mi-rnp-line\.is-interlude\s*\{[^}]*height:\s*1\.4em;/.test(css),
    'app.css .mi-rnp-line.is-interlude must reserve height: 1.4em so dots sit dead-center'
  );
  assert.ok(
    /\.mi-progress-bar\.dragging\s+\.mi-progress-fill\s*\{[^}]*transition:\s*background/.test(css),
    'app.css must disable width transition lag while dragging progress bar'
  );
  assert.ok(
    islandJs.includes('seekHoldUntil'),
    '06-search-and-music-island.js must guard seekHoldUntil to prevent snap-back after drag'
  );

  const connJs = fs.readFileSync(path.join(rootDir, 'public', 'js', '02-connections-and-devices.js'), 'utf8');
  assert.ok(
    /function collectPageAnimBoxes[\s\S]{0,450}\.settings-cat-card/.test(connJs),
    'collectPageAnimBoxes must include .settings-cat-card for Extras/Settings hub fly-in animation'
  );
  assert.ok(
    /function collectPageAnimBoxes[\s\S]{0,650}\.settings-view-hidden/.test(connJs),
    'collectPageAnimBoxes must ignore cards inside .settings-view-hidden'
  );
}

async function testPostV137CodeReviewAllFixes() {
  const { ReverseAudioManager } = require('../../src/reverse-audio');
  const {
    ClipboardSyncManager,
    detectImageMimeFromBuffer,
    sanitizeImageFileName,
  } = require('../../src/clipboard-sync');
  const { CacheManager } = require('../../src/cache-manager');
  const { AppPrefsStore } = require('../../src/app-prefs');
  const { parseYrcLyrics } = require('../../src/adb-music');
  const { lookupLocalNeteaseTrack } = require('../../src/pc-music');
  const { PcsuiteCallbackServer } = require('../../src/callback-server');
  const { decodeDataUrlBuffer } = require('../../src/server-http-utils');
  const { MdnsAdbWatcher } = require('../../src/adb-manager');

  // 1. ReverseAudioManager: stdin error listener, 96kHz ready, concurrent start/stop cancellation
  {
    const { PassThrough } = require('stream');
    const ra = new ReverseAudioManager({
      helperPath: __filename,
      spawnImpl: () => {
        const proc = new EventEmitter();
        proc.stdin = new PassThrough();
        proc.stdout = new PassThrough();
        proc.stderr = new PassThrough();
        proc.exitCode = null;
        proc.signalCode = null;
        proc.killed = false;
        proc.kill = () => {
          proc.killed = true;
          proc.exitCode = 1;
          setImmediate(() => proc.emit('exit', 1));
        };
        setImmediate(() => {
          proc.stderr.write(JSON.stringify({ type: 'ready', sampleRate: 96000, channels: 2 }) + '\n');
        });
        return proc;
      },
    });
    const st = await ra.start({ source: 'wasapi-system', enableLan: false });
    assert.strictEqual(st.running, true);
    assert.strictEqual(st.sampleRate, 96000, '96kHz WASAPI mix format must be accepted');
    assert.strictEqual(ra._captureProc.stdin.listenerCount('error') >= 1, true, 'stdin must have error listener to prevent EPIPE crash');
    await ra.stop();
    assert.strictEqual(ra.getStatus().running, false);

    // Concurrent stop cancels pending start without leaving state running
    const pStart = ra.start({ source: 'tone', enableLan: false });
    const pStop = ra.stop();
    await Promise.all([pStart, pStop]);
    assert.strictEqual(ra.getStatus().running, false, 'Cancelled start must not overwrite subsequent stop');
  }

  // 2. audio-client.html fallback safety fixes
  {
    const ac = fs.readFileSync(path.join(ROOT_DIR, 'public', 'audio-client.html'), 'utf8');
    assert.ok(ac.includes('createScriptProcessor(512, 0, 2)'), 'ScriptProcessor fallback must use 512 frames for 40ms mode');
    assert.ok(ac.includes('if (outR) outR[i] = lastR * fadeGain;'), 'Mono output must guard outR');
    assert.ok(ac.includes('arrayBuf.byteLength >> 1'), 'Odd-byte Int16Array framing must be guarded');
    assert.ok(ac.includes('if (ws !== sock) return;'), 'Stale WebSocket callbacks must be ignored');
  }

  // 3. Clipboard magic-byte validation, filename truncation, decodeDataUrlBuffer & copyHistoryTextToPc
  {
    const pngHdr = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    assert.strictEqual(detectImageMimeFromBuffer(pngHdr), 'image/png');
    assert.strictEqual(detectImageMimeFromBuffer(Buffer.from('<svg></svg>')), '');
    assert.strictEqual(decodeDataUrlBuffer('data:text/plain,%ZZ'), null, 'Malformed percent encoding must return null instead of throwing');
    const longName = `${'a'.repeat(120)}.png`;
    const san = sanitizeImageFileName(longName, 'image/png');
    assert.ok(san.length <= 96 && san.endsWith('.png'), `sanitizeImageFileName must keep extension: ${san}`);

    let pcTxt = '';
    const sent = [];
    const mgr = new ClipboardSyncManager({
      connectors: { phone: { status: 'connected', mode: 'lan', sendWsMessage: (m) => sent.push(m) } },
      readText: () => pcTxt,
      writeText: (t) => { pcTxt = t; return true; },
    });
    try {
      mgr.setRelayConnected('phone', true);
      mgr.setSlotEnabled('phone', true);
      assert.strictEqual(sent.includes('RELAY_CONNECT_STATUS:0'), false, 'setSlotEnabled must not emit RELAY_CONNECT_STATUS:0 while relayConnected');
      mgr.copyHistoryTextToPc('copied-from-history');
      assert.strictEqual(pcTxt, 'copied-from-history');
      mgr._pollPcClipboard();
      assert.strictEqual(sent.filter((m) => m.startsWith('CLIPBOARD_TEXT:')).length, 0, 'copyHistoryTextToPc must suppress echo');
    } finally {
      mgr.stop();
    }
  }

  // 4. KeyMouseManager _onRelayDisconnected resets superClipboardActive and shadowReady
  {
    const { KeyMouseManager } = require('../../src/keymouse-manager');
    const km = new KeyMouseManager({ connectors: {}, exePath: __filename });
    km.slots.phone = {
      active: true,
      opening: false,
      superClipboardActive: true,
      shadowReady: true,
      relayConnected: true,
      bizAppConnected: true,
      pendingDialog: null,
    };
    km._onRelayDisconnected();
    assert.strictEqual(km.slots.phone.superClipboardActive, false);
    assert.strictEqual(km.slots.phone.shadowReady, false);
    assert.strictEqual(km.slots.phone.relayConnected, false);
  }

  // 5. CallbackServer rejects non-object JSON in forward:
  {
    const cb = new PcsuiteCallbackServer({ port: 0 });
    let sent = 0;
    const peerA = { open: true, pathname: '/a', hashId: 'a', sendText: () => { sent += 1; } };
    const peerB = { open: true, pathname: '/b', hashId: 'b', sendText: () => { sent += 1; } };
    cb._wsPeers.add(peerA);
    cb._wsPeers.add(peerB);
    assert.strictEqual(cb._routeForwardMessage(peerA, 'forward:123'), false);
    assert.strictEqual(cb._routeForwardMessage(peerA, 'forward:[]'), false);
    assert.strictEqual(sent, 0, 'Non-object forward JSON must not broadcast');
  }

  // 6. MdnsAdbWatcher._pruneKnown caps _recordsBySender at 64
  {
    const watcher = new MdnsAdbWatcher();
    const now = Date.now();
    for (let i = 0; i < 80; i += 1) {
      watcher._recordsBySender.set(`192.168.1.${i}`, { ts: now, records: [] });
    }
    watcher._pruneKnown(now);
    assert.strictEqual(watcher._recordsBySender.size, 64, '_recordsBySender must be capped at 64');
  }

  // 7. CacheManager protects recent files during auto-clean & AppPrefs rejects null/boolean coercion
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-cr-cache-'));
    try {
      const openDir = path.join(tmp, 'open');
      fs.mkdirSync(openDir, { recursive: true });
      const bigRecent = path.join(openDir, 'active.bin');
      fs.writeFileSync(bigRecent, Buffer.alloc(1024 * 128));
      const cm = new CacheManager({ openCacheDir: openDir, dragOutRoot: path.join(tmp, 'drag'), tmpDir: path.join(tmp, 'tmp') });
      const res = await cm.clear({ maxAgeDays: 7, maxSizeMb: 0.05, includeElectronCache: false });
      assert.strictEqual(fs.existsSync(bigRecent), true, 'Recent file must be protected during auto-clean');
      assert.strictEqual(res.deletedFiles, 0);

      const prefs = new AppPrefsStore(path.join(tmp, 'prefs.json'));
      prefs.update({ autoCleanCacheMaxAgeDays: 14, autoCleanCacheMaxSizeMb: 1024, clipboardImageSyncSlots: { phone: true } });
      prefs.update({ autoCleanCacheMaxAgeDays: null, autoCleanCacheMaxSizeMb: false, clipboardImageSyncSlots: { pad: false } });
      const got = prefs.get();
      assert.strictEqual(got.autoCleanCacheMaxAgeDays, 14, 'null must not coerce to 0');
      assert.strictEqual(got.autoCleanCacheMaxSizeMb, 1024, 'false must not coerce to 0');
      assert.deepStrictEqual(got.clipboardImageSyncSlots, { phone: true, pad: false }, 'clipboardImageSyncSlots must merge');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // 8. YRC parenthesized words, derived durationMs & pc-music non-numeric ID rejection
  {
    const yrc = parseYrcLyrics('[1000,0](1000,400,0)Hi(1400,600,0)(baby)(2000,500,0)合唱(男)');
    assert.strictEqual(yrc.length, 1);
    assert.strictEqual(yrc[0].text, 'Hi(baby)合唱(男)');
    assert.strictEqual(yrc[0].durationMs, 1500, 'durationMs must derive from last word when lineDur is 0');
    assert.strictEqual(yrc[0].words.length, 3);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-cr-pc-'));
    try {
      const webdata = path.join(tmp, 'NetEase', 'CloudMusic', 'webdata');
      fs.mkdirSync(path.join(webdata, 'file'), { recursive: true });
      fs.writeFileSync(path.join(webdata, 'file', 'history'), JSON.stringify([
        { track: { id: '..\\..\\secret', name: 'BadTrack', artists: [{ name: 'A' }], duration: 10000 } },
      ]));
      const hit = lookupLocalNeteaseTrack({ trackName: 'BadTrack', artistName: 'A', localAppData: tmp });
      assert.strictEqual(hit, null, 'Non-numeric NetEase track.id must be rejected');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // 9. Server endpoint check: POST /api/app/restart-dependencies & clipboard image security headers & malformed id 400
  {
    const app = createAppServer({
      callbackPort: 0,
      onRestartDependencies: async () => {},
    });
    const port = await listenWithRetry(app.server, 0);
    const reqRaw = (method, reqPath, bodyObj = null) => new Promise((resolve, reject) => {
      const raw = bodyObj ? JSON.stringify(bodyObj) : '';
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: raw ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw) } : {},
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      if (raw) req.write(raw);
      req.end();
    });
    try {
      const depRes = await reqRaw('POST', '/api/app/restart-dependencies', {});
      assert.strictEqual(depRes.statusCode, 200);
      assert.strictEqual(JSON.parse(depRes.body).ok, true);

      const badPct = await reqRaw('GET', '/api/clipboard/image/%E0%A4%A');
      assert.strictEqual(badPct.statusCode, 400);

      const fakeImg = await reqRaw('POST', '/api/clipboard/push-image', {
        slot: 'phone',
        dataUrl: `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`,
      });
      assert.strictEqual(fakeImg.statusCode, 400, 'Non-image magic bytes must be rejected');

      const png1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      const entry = app.clipboardSync._storeImage({ buffer: png1, mimeType: 'image/png', fileName: 'sec.png', slot: 'phone', direction: 'pc->device' });
      const getImg = await reqRaw('GET', `/api/clipboard/image/${entry.id}`);
      assert.strictEqual(getImg.statusCode, 200);
      assert.strictEqual(getImg.headers['x-content-type-options'], 'nosniff');
      assert.ok(String(getImg.headers['content-security-policy'] || '').includes('sandbox'));
    } finally {
      await app.dispose({ closeServer: true, stopServiceManager: false });
    }
  }

  // 10. UI/CSS invariants: Style 2 click-outside, extras grid/hide CSS, pointercancel abort, non-rotate culling
  {
    const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'css', 'app.css'), 'utf8');
    const js06 = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', '06-search-and-music-island.js'), 'utf8');
    assert.ok(html.includes("!event.target.closest('.mi-rnp-line')"), 'Style 2 empty space click must close music island');
    assert.ok(!html.includes('settings-hub-grid'), 'extrasHomeView must use defined settings-cat-grid class');
    assert.ok(css.includes('.settings-stack > .card[data-extras-cat] { display: none; }'), 'CSS must hide inactive extras cards');
    assert.ok(js06.includes("bar.addEventListener('pointercancel', cancelDrag);"), 'pointercancel must abort drag without seeking');
    assert.ok(js06.includes('line.hidden = Math.abs(yOffset) > vh * 1.2;'), 'Style 2 must cull offscreen lines when rotate is off');
    assert.ok(js06.includes("new MutationObserver("), 'Inner scroll containers must observe dynamic DOM mutations');
  }
}

async function testMultiSourceLyricsProviderAndStrictScoring() {
  const zlib = require('zlib');
  const {
    AdbMusicMonitor,
    normalizeTrackMatchText,
    scoreTrackCandidate,
    decryptKrcBuffer,
    parseKrcLyrics,
  } = require('../../src/adb-music');
  const { lookupLocalNeteaseTrack } = require('../../src/pc-music');
  const { AppPrefsStore } = require('../../src/app-prefs');

  // 1. Full-width/half-width normalization & strict version/artist/duration scoring
  assert.strictEqual(normalizeTrackMatchText('罗生门（Follow）'), normalizeTrackMatchText('罗生门 (Follow)'));
  const score = (cand) => scoreTrackCandidate({
    targetTitle: '罗生门 (Follow)',
    targetArtist: '梨冻紧 / Wiz_H张子豪',
    targetDurationMs: 243000,
    ...cand,
  });
  const sExact = score({ candTitle: '罗生门（Follow）', candArtist: '梨冻紧 / Wiz_H张子豪', candDurationMs: 243754 });
  const sInst = score({ candTitle: '罗生门（伴奏）', candArtist: '梨冻紧 / Wiz_H张子豪', candDurationMs: 243754 });
  const s2024 = score({ candTitle: '罗生门2024', candArtist: 'Wiz_H张子豪 / 梨冻紧', candDurationMs: 220781 });
  const sWrong = score({ candTitle: '罗生门', candArtist: '麦浚龙 / 谢安琪', candDurationMs: 262000 });
  assert.ok(sExact > sInst, 'Original must beat instrumental');
  assert.ok(sExact > s2024, 'Original must beat 2024 remix');
  assert.ok(sExact > sWrong && sWrong < 8, 'Wrong artist must score below threshold');

  // 2. lookupLocalNeteaseTrack matches full-width history name with half-width query
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-ms-netease-'));
  try {
    const webdata = path.join(tmp, 'NetEase', 'CloudMusic', 'webdata');
    fs.mkdirSync(path.join(webdata, 'file'), { recursive: true });
    fs.mkdirSync(path.join(webdata, 'lyric'), { recursive: true });
    fs.writeFileSync(path.join(webdata, 'file', 'history'), JSON.stringify([
      { track: { id: 1456890009, name: '罗生门（Follow）', artists: [{ name: '梨冻紧' }, { name: 'Wiz_H张子豪' }], album: { name: '罗生门（Follow）' }, duration: 243754 } },
      { track: { id: 1889155784, name: '罗生门（伴奏）', artists: [{ name: '梨冻紧' }, { name: 'Wiz_H张子豪' }], album: { name: '罗生门（Follow）' }, duration: 243754 } },
    ]));
    fs.writeFileSync(path.join(webdata, 'lyric', '1456890009'), JSON.stringify({
      lrc: { lyric: '[00:30.60]我没转身\n[00:31.71]一直走一直梦' },
    }));
    const hit = lookupLocalNeteaseTrack({
      trackName: '罗生门 (Follow)',
      artistName: '梨冻紧 / Wiz_H张子豪',
      durationMs: 243000,
      localAppData: tmp,
    });
    assert.ok(hit && hit.songId === '1456890009', 'Full-width/half-width local NetEase lookup must match original track');
    assert.ok(hit.localLyricHit);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // 3. KRC XOR+zlib decrypt + word timing + bilingual translation
  const langPayload = Buffer.from(JSON.stringify({
    content: [{ type: 1, lyricContent: [[''], ['夜空中'], ['花火']] }],
  }), 'utf8').toString('base64');
  const krcPlain = [
    `[language:${langPayload}]`,
    '[0,500]<0,500,0>作词 : 魁',
    '[1000,2000]<0,800,0>夜<800,1200,0>空',
    '[4000,1500]<0,1500,0>花火',
  ].join('\n');
  const key = Buffer.from([64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105]);
  const deflated = zlib.deflateSync(Buffer.from(krcPlain, 'utf8'));
  const krcEnc = Buffer.alloc(4 + deflated.length);
  krcEnc.write('krc1', 0, 'ascii');
  for (let i = 0; i < deflated.length; i += 1) krcEnc[4 + i] = deflated[i] ^ key[i & 15];
  const krcDec = decryptKrcBuffer(krcEnc);
  const krcLines = parseKrcLyrics(krcDec);
  assert.strictEqual(krcLines.length, 3);
  assert.strictEqual(krcLines[1].text, '夜空');
  assert.strictEqual(krcLines[1].translation, '夜空中');
  assert.deepStrictEqual(krcLines[1].words, [
    { timeMs: 1000, durationMs: 800, text: '夜' },
    { timeMs: 1800, durationMs: 1200, text: '空' },
  ]);

  // 4. AdbMusicMonitor respects selectable lyrics provider ('kugou', 'qq', 'lrclib') & invalidateLyricsCacheAndRefresh keeps cover
  let curProvider = 'kugou';
  const makeResp = (obj) => ({ ok: true, json: async () => obj });
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('mobileservice.kugou.com')) {
      return makeResp({ data: { info: [{ hash: 'h1', songname: '罗生门', singername: '梨冻紧、Wiz_H张子豪', duration: 243 }] } });
    }
    if (u.includes('krcs.kugou.com/search')) {
      return makeResp({ candidates: [{ id: 'c1', accesskey: 'ak1', duration: 243000 }] });
    }
    if (u.includes('krcs.kugou.com/download') && u.includes('fmt=krc')) {
      return makeResp({ content: krcEnc.toString('base64') });
    }
    if (u.includes('smartbox_new.fcg')) {
      return makeResp({ data: { song: { itemlist: [{ mid: 'm1', name: '罗生门 (Follow)', singer: '梨冻紧/Wiz_H张子豪', album: '罗生门' }] } } });
    }
    if (u.includes('fcg_query_lyric_new.fcg')) {
      return makeResp({ lyric: '[00:01.00]QQ &apos;Lyric&apos; Line', trans: '[00:01.00]QQ 翻译' });
    }
    if (u.includes('lrclib.net')) {
      return makeResp([{ trackName: '罗生门 (Follow)', artistName: '梨冻紧 / Wiz_H张子豪', duration: 243, syncedLyrics: '[00:02.00]LRCLIB Line' }]);
    }
    return { ok: false, json: async () => ({}) };
  };
  const mon = new AdbMusicMonitor({
    fetchImpl: mockFetch,
    getLyricsProvider: () => curProvider,
  });
  mon._putCoverCache('tk1', Buffer.from([1, 2, 3]), 'image/png');
  await mon._resolveOnlineEnrichment('s1', 'tk1', '罗生门 (Follow)', '梨冻紧 / Wiz_H张子豪', '', 243000, true);
  assert.strictEqual(mon._enrichCache.get('tk1').lyricsSource, 'kugou_krc');
  assert.strictEqual(mon._coverCache.has('tk1'), true);

  curProvider = 'qq';
  mon._state = { ...mon._state, hasTrack: true, serial: 's1', trackKey: 'tk1', trackName: '罗生门 (Follow)', artistName: '梨冻紧 / Wiz_H张子豪', durationMs: 243000, lyrics: mon._enrichCache.get('tk1').lyrics, lyricsSource: 'kugou_krc' };
  mon.invalidateLyricsCacheAndRefresh();
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(mon._coverCache.has('tk1'), true, 'Switching provider must preserve cover cache');
  assert.strictEqual(mon._state.lyricsSource, 'qq');
  assert.strictEqual(mon._state.lyrics[0].text, "QQ 'Lyric' Line");
  assert.strictEqual(mon._state.lyrics[0].translation, 'QQ 翻译');

  curProvider = 'lrclib';
  mon.invalidateLyricsCacheAndRefresh();
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(mon._state.lyricsSource, 'lrclib');
  assert.strictEqual(mon._state.lyrics[0].text, 'LRCLIB Line');

  // 5. AppPrefs validation + UI markup
  const pTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-ms-prefs-'));
  try {
    const store = new AppPrefsStore(path.join(pTmp, 'prefs.json'));
    assert.strictEqual(store.get().musicLyricsProvider, 'auto');
    store.update({ musicLyricsProvider: 'kugou' });
    assert.strictEqual(store.get().musicLyricsProvider, 'kugou');
    store.update({ musicLyricsProvider: 'invalid_source' });
    assert.strictEqual(store.get().musicLyricsProvider, 'kugou', 'Invalid provider must be ignored');
  } finally {
    fs.rmSync(pTmp, { recursive: true, force: true });
  }
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.ok(html.includes('id="musicLyricsProviderSelect"'));
  assert.ok(html.includes('id="musicLyricsSourceHint"'));

  // 6. Review fixes: out-of-range numeric entities, KRC plain/derived duration, 1-char artist, LRCLIB threshold, neg cache & generation race
  const qqBadEntityMon = new AdbMusicMonitor({
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('smartbox_new.fcg')) {
        return makeResp({ data: { song: { itemlist: [{ mid: 'm2', name: 'SafeEntity', singer: 'Tester' }] } } });
      }
      if (u.includes('fcg_query_lyric_new.fcg')) {
        return makeResp({ lyric: '[00:01.00]A&#9999999;B&#x1234567;C&apos;D' });
      }
      return { ok: false, json: async () => ({}) };
    },
    getLyricsProvider: () => 'qq',
  });
  const qqBadRes = await qqBadEntityMon._fetchQqMusicLyrics('SafeEntity', 'Tester', 0, '');
  assert.ok(qqBadRes && qqBadRes.lyrics[0].text === "ABC'D", 'Out-of-range numeric HTML entities must not throw');

  const krcPlainAndDerived = parseKrcLyrics([
    '[1000,3000]纯文本行',
    '[5000,0]<0,400,0>你<400,600,0>好',
  ].join('\n'));
  assert.strictEqual(krcPlainAndDerived.length, 2);
  assert.strictEqual(krcPlainAndDerived[0].text, '纯文本行');
  assert.strictEqual(krcPlainAndDerived[0].words, undefined);
  assert.strictEqual(krcPlainAndDerived[1].durationMs, 1000, 'Missing KRC line duration must be derived from words');

  const oneCharScore = scoreTrackCandidate({
    targetTitle: 'SameSong',
    targetArtist: 'A',
    candTitle: 'SameSong',
    candArtist: 'Jay Chou',
  });
  assert.ok(oneCharScore < 8, `1-char artist must not match arbitrary substring (got ${oneCharScore})`);

  const lrclibRejectMon = new AdbMusicMonitor({
    fetchImpl: async () => makeResp([
      { trackName: 'SameSong', artistName: 'Totally Different', duration: 206, syncedLyrics: '[00:01.00]Wrong' },
    ]),
    getLyricsProvider: () => 'lrclib',
  });
  const lrclibRes = await lrclibRejectMon._fetchLrclibLyrics('SameSong', 'Original Artist', 200000, '');
  assert.strictEqual(lrclibRes, null, 'LRCLIB candidate below baseScore 8 must be rejected even with syncedLyrics');

  // Negative lyrics cache stops repeated pollOnce spam, and provider switch generation beats slower stale fetch
  let negFetchCalls = 0;
  const negMon = new AdbMusicMonitor({
    fetchImpl: async (url) => {
      if (String(url).includes('lrclib.net')) {
        negFetchCalls += 1;
        return makeResp([]);
      }
      return { ok: false, json: async () => ({}) };
    },
    getLyricsProvider: () => 'lrclib',
    pcMusicProvider: {
      isSupported: () => true,
      poll: async () => ({ ok: true, hasTrack: true, trackName: 'NoLyricSong', artistName: 'Nobody', durationMs: 180000, isPlaying: true, sourceAppId: 'test.player' }),
    },
  });
  negMon._putCoverCache('test.player|nolyricsong|nobody', Buffer.from([1, 2, 3]), 'image/png');
  await negMon.pollOnce({ force: false });
  await new Promise((r) => setTimeout(r, 20));
  const callsAfterFirst = negFetchCalls;
  assert.ok(callsAfterFirst >= 1);
  assert.ok(negMon._lyricsNegCache.has('test.player|nolyricsong|nobody'), 'Missing lyrics must be negatively cached');
  await negMon.pollOnce({ force: false });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(negFetchCalls, callsAfterFirst, 'Repeated pollOnce must respect _lyricsNegCache');

  let releaseStaleQq;
  const staleGate = new Promise((r) => { releaseStaleQq = r; });
  let raceProvider = 'qq';
  const raceMon = new AdbMusicMonitor({
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('smartbox_new.fcg')) {
        await staleGate;
        return makeResp({ data: { song: { itemlist: [{ mid: 'm-stale', name: 'RaceSong', singer: 'Tester' }] } } });
      }
      if (u.includes('fcg_query_lyric_new.fcg')) {
        return makeResp({ lyric: '[00:01.00]STALE QQ' });
      }
      if (u.includes('lrclib.net')) {
        return makeResp([{ trackName: 'RaceSong', artistName: 'Tester', duration: 200, syncedLyrics: '[00:01.00]FRESH LRCLIB' }]);
      }
      return { ok: false, json: async () => ({}) };
    },
    getLyricsProvider: () => raceProvider,
  });
  raceMon._state = { ...raceMon._state, hasTrack: true, serial: 's1', trackKey: 'tk-race', trackName: 'RaceSong', artistName: 'Tester', durationMs: 200000, lyrics: [], lyricsSource: '' };
  const stalePromise = raceMon._resolveOnlineEnrichment('s1', 'tk-race', 'RaceSong', 'Tester', '', 200000, true);
  raceProvider = 'lrclib';
  raceMon.invalidateLyricsCacheAndRefresh();
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(raceMon._state.lyricsSource, 'lrclib');
  assert.strictEqual(raceMon._state.lyrics[0].text, 'FRESH LRCLIB');
  releaseStaleQq();
  await stalePromise;
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(raceMon._state.lyricsSource, 'lrclib', 'Stale in-flight fetch must not overwrite newly switched provider');
  assert.strictEqual(raceMon._enrichCache.get('tk-race').lyricsSource, 'lrclib');
}

const tests = [
  ['testFmTableActionAndCheckboxColumns', testFmTableActionAndCheckboxColumns],
  ['testRenameModalAndOfficialProtocol', testRenameModalAndOfficialProtocol],
  ['testFullAlbumPaginationAndCloudAlbum', testFullAlbumPaginationAndCloudAlbum],
  ['testPeriodicRerenderPreservesTouchGlowNodes', testPeriodicRerenderPreservesTouchGlowNodes],
  ['testCameraPreviewWindowAndAutoPreviewPref', testCameraPreviewWindowAndAutoPreviewPref],
  ['testNotesFindReplaceSortWordCountAndFontSize', testNotesFindReplaceSortWordCountAndFontSize],
  ['testMirrorScreenPrivacyProtocolAndMenu', testMirrorScreenPrivacyProtocolAndMenu],
  ['testVirtualDriveLabelCloudTrafficAndCloudRecorderAudio', testVirtualDriveLabelCloudTrafficAndCloudRecorderAudio],
  ['testMirrorSettingsShortcutsAndDataDirStorage', testMirrorSettingsShortcutsAndDataDirStorage],
  ['testCalendarTimezoneRemindersAiClearAndHomeCleanup', testCalendarTimezoneRemindersAiClearAndHomeCleanup],
  ['testFastFiveRoundConnectOnboardingAndDragOutFix', testFastFiveRoundConnectOnboardingAndDragOutFix],
  ['testStylusAdbParsingMonitorAndUiGuards', testStylusAdbParsingMonitorAndUiGuards],
  ['testStylusBleManagerRoutesAndMirrorLinkage', testStylusBleManagerRoutesAndMirrorLinkage],
  ['testRemotePcOption2ServiceIpcAndApi', testRemotePcOption2ServiceIpcAndApi],
  ['testServiceEarlyExitAndQrCloudFallback', testServiceEarlyExitAndQrCloudFallback],
  ['testOfficialPcsuiteUninstallAndNobinDiagnostics', testOfficialPcsuiteUninstallAndNobinDiagnostics],
  ['testMdnsRebootAutoReconnectAndHardwareIdMatch', testMdnsRebootAutoReconnectAndHardwareIdMatch],
  ['testMdnsSubnetDetectionUnicastAndTcpPortProbe', testMdnsSubnetDetectionUnicastAndTcpPortProbe],
  ['testConnectDiagnosticsBatteryWattsRelaySubwindowAndSettingsGroups', testConnectDiagnosticsBatteryWattsRelaySubwindowAndSettingsGroups],
  ['testWebCodecs10381AudioProtocolAndPlayback', testWebCodecs10381AudioProtocolAndPlayback],
  ['testMirrorFpsAdbHighRefreshAndWeb10381Lock', testMirrorFpsAdbHighRefreshAndWeb10381Lock],
  ['testExtClientNavigationAndWgcCapturerGuards', testExtClientNavigationAndWgcCapturerGuards],
  ['testCodeReviewBatch1Fixes', testCodeReviewBatch1Fixes],
  ['testCodeReviewBatch2SecurityFixes', testCodeReviewBatch2SecurityFixes],
  ['testCodeReviewBatch3StabilityAndLeaks', testCodeReviewBatch3StabilityAndLeaks],
  ['testCodeReviewBatch4PolishFixes', testCodeReviewBatch4PolishFixes],
  ['testCodeReviewBatch5P3PerfAndWorklet', testCodeReviewBatch5P3PerfAndWorklet],
  ['testRemotePcOfficialSettingsParity', testRemotePcOfficialSettingsParity],
  ['testFestivalThemePrefsDetectionAndRendering', testFestivalThemePrefsDetectionAndRendering],
  ['testCloudDevicesVirtualDriveThumbStylusAndUiFixes', testCloudDevicesVirtualDriveThumbStylusAndUiFixes],
  ['testClipboardImageSyncAndSuperClipboard', testClipboardImageSyncAndSuperClipboard],
  ['testExtrasSidebarReverseAudioAndCacheManager', testExtrasSidebarReverseAudioAndCacheManager],
  ['testAdbDaemonRecoveryAndPcMusicCoverFix', testAdbDaemonRecoveryAndPcMusicCoverFix],
  ['testNativeWindowsProcessLoopbackHelper', testNativeWindowsProcessLoopbackHelper],
  ['testPcMusicLocalNeteaseCacheAndCloudSearchFix', testPcMusicLocalNeteaseCacheAndCloudSearchFix],
  ['testYrcWordByWordKaraokeLyrics', testYrcWordByWordKaraokeLyrics],
  ['testMusicLyricsStyle2RnpArcAndSettings', testMusicLyricsStyle2RnpArcAndSettings],
  ['testGlobalScrollEdgeFadeAndBlur', testGlobalScrollEdgeFadeAndBlur],
  ['testLyricsInterludeDotsAndExtrasCardSpringAnim', testLyricsInterludeDotsAndExtrasCardSpringAnim],
  ['testPostV137CodeReviewAllFixes', testPostV137CodeReviewAllFixes],
  ['testMultiSourceLyricsProviderAndStrictScoring', testMultiSourceLyricsProviderAndStrictScoring],
  ['testP3MonolithSplitArchitecture', testP3MonolithSplitArchitecture],
];

module.exports = { tests };

if (require.main === module) {
  (async () => {
    for (const [name, fn] of tests) {
      await fn();
      console.log('[PASS] ' + name);
    }
    console.log('SUITE PASSED (' + tests.length + '/' + tests.length + ')');
  })().catch((err) => {
    console.error('SUITE FAILED:', err);
    process.exit(1);
  });
}
