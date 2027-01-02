
    let currentPage = 'home';
    const state = {
      connection: null,
      connections: { activeSlot: 'phone', phone: null, pad: null },
      adbMdns: [],
      music: null,
      account: null,
      canNativeLogin: false,
      qrStatus: { status: 'idle' },
      features: {
        screenMirror: { running: false, slots: { phone: { running: false }, pad: { running: false } } },
        extScreen: { running: false, slots: { phone: { running: false }, pad: { running: false } } },
        clipboard: { slots: { phone: { enabled: false }, pad: { enabled: false } }, history: [] },
        keyMouse: { available: false, processRunning: false, wsConnected: false, slots: {}, positions: [] },
        cameraShare: { available: false, running: false, starting: false, paused: false, driverInstalled: false, thirdPartyApps: [], config: null, capabilities: null },
        pcMode: { available: false, running: false, starting: false, firstFrameReady: false, ipcConnected: false, activeSlot: '', audioOutputDevice: 0, fileOpenMethod: 0, quality: 2, slots: {} },
      },
      camera: {
        previewStream: null,
      },
      noteContinuity: {
        activeAction: '',
        slot: 'phone',
      },
      fm: {
        type: 'REQUEST_POSTS_FILELIST',
        path: '/',
        items: [],
        sortCondition: localStorage.getItem('vivo_fm_sort') || '5',
        listSource: 'mediastore',
        adbBound: false,
        loadSeq: 0,
        lastSignature: '',
        lastRefreshAt: 0,
        loading: false,
        dirty: false,
      },
      album: {
        slot: '',
        mediaType: 'all',
        mode: 'folders', // folders | detail
        view: localStorage.getItem('vivo_album_view') || 'grid',
        bucket: '__all__',
        sort: 'date_desc',
        query: '',
        items: [],
        displayItems: [],
        pageSize: 36,
        renderLimit: 36,
        selectedPaths: new Set(),
        lightboxIdx: -1,
        loading: false,
        loadedSlot: '',
        userSelectedCloud: false,
      },
      docs: {
        loaded: false,
        loading: false,
        filter: 'all',
        documents: [],
        counts: { all: 0, pdf: 0, word: 0, excel: 0, ppt: 0, txt: 0 },
        lastSyncAt: null,
      },
      remotePc: {
        installed: false,
        dependsAvailable: false,
        legacyExeInstalled: false,
        exePath: '',
        source: 'unknown',
        deviceNo: '',
        deviceNoFormatted: '',
        tempPassword: '',
        hasCustomPassword: false,
        verificationType: 1,
        audioEnabled: true,
        autoLockScreen: false,
        accountBound: false,
        running: false,
        starting: false,
        ipcConnected: false,
        ipcReady: false,
        readyState: 'stopped',
        controlledBy: null,
        rtcStats: null,
        lastError: '',
      },
      serviceWarnDismissed: false,
      componentWarnDismissed: false,
      lastComponentHealth: null,
      usbDevices: [],
      lanDevices: [],
      esDevices: [],
      savedDevices: [],
      logs: [],
      relay: {
        config: {
          phoneCall: true,
          verifyCode: true,
          verifyCodeAutoCopy: true,
          notify: true,
          picture: true,
          suppressNotifyWhileMirroring: true,
          appFilterMode: 'blacklist',
          appFilterList: [],
          keywordMuteList: [],
          dndEnabled: false,
          dndScheduleEnabled: false,
          dndStart: '23:00',
          dndEnd: '08:00',
          dndAllowCalls: true,
          dndAllowVerifyCode: true,
        },
        activeCalls: {},
        history: [],
        verifyCodes: [],
        seenApps: [],
        dndActive: false,
        filter: 'all',
        search: '',
        groupByApp: false,
        browserCards: [],
      },
    };

    function escapeHtml(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    document.addEventListener('click', (ev) => {
      const el = ev.target && ev.target.closest ? ev.target.closest('[data-safe-action]') : null;
      if (!el) return;
      const act = el.dataset.safeAction;
      if (act === 'open-external') {
        openExternalUrl(el.dataset.url || '');
      } else if (act === 'km-dialog') {
        respondKeyMouseDialog(el.dataset.slot || '', el.dataset.dialogName || '', el.dataset.userSelect || '');
      } else if (act === 'cloud-connect') {
        connectCloudDevice(el.dataset.cid || '', el.dataset.name || '', el.dataset.deviceType || 'phone');
      } else if (act === 'relay-copy-code') {
        relayCopyCode(el.dataset.code || '');
      } else if (act === 'relay-open-location') {
        openRelayPictureLocation(el.dataset.path || '');
      } else if (act === 'stylus-connect') {
        connectStylusBle(el.dataset.mac || '', el.dataset.name || '');
      } else if (act === 'tws-connect') {
        const useNull = el.dataset.brandNull === '1';
        connectTwsDevice(el.dataset.mac || '', el.dataset.name || '', el.dataset.enableLocal === '1', useNull ? null : (el.dataset.brand || ''));
      }
    });

    document.addEventListener('error', (ev) => {
      const img = ev.target;
      if (img && img.tagName === 'IMG' && img.dataset.fallbackInitial !== undefined && img.parentNode) {
        img.parentNode.textContent = img.dataset.fallbackInitial;
      }
    }, true);

    async function api(url, method = 'GET', body = null) {
      const opts = { method, headers: {} };
      if (body !== null) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }
      let res;
      try {
        res = await fetch(url, opts);
      } catch (_) {
        throw new Error('无法连接到本地服务，请检查程序状态');
      }
      let data;
      try {
        data = await res.json();
      } catch (_) {
        throw new Error(`服务器响应异常 (HTTP ${res.status})`);
      }
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      return data;
    }

    function formatBytes(val) {
      const n = Number(val);
      if (!Number.isFinite(n) || n <= 0) return '-';
      if (n < 1024) return `${Math.round(n)} B`;
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
      const gb = n / (1024 * 1024 * 1024);
      return gb >= 1 ? `${gb.toFixed(1)} GB` : `${(n / (1024 * 1024)).toFixed(1)} MB`;
    }

    function parseStorageBytesClient(raw) {
      if (raw === null || raw === undefined || raw === '') return 0;
      if (typeof raw === 'number') {
        return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 1024 * 1024 * 1024) : 0;
      }
      const s = String(raw).trim();
      const m = s.match(/^(\d+(?:\.\d+)?)\s*(tb|t|gb|g|mb|m|kb|k|b)?$/i);
      if (!m) return 0;
      const val = parseFloat(m[1]);
      if (!Number.isFinite(val) || val <= 0) return 0;
      const unit = (m[2] || 'gb').toLowerCase();
      let mult = 1024 * 1024 * 1024;
      if (unit === 'tb' || unit === 't') mult = 1024 * 1024 * 1024 * 1024;
      else if (unit === 'mb' || unit === 'm') mult = 1024 * 1024;
      else if (unit === 'kb' || unit === 'k') mult = 1024;
      else if (unit === 'b') mult = 1;
      return Math.round(val * mult);
    }

    function resolveDeviceStorageBytes(d) {
      const obj = d && typeof d === 'object' ? d : {};
      const availByte = Number(obj.availableByte) > 0 ? Number(obj.availableByte) : parseStorageBytesClient(obj.availableStorage);
      const totalByte = Number(obj.totalByte) > 0 ? Number(obj.totalByte) : parseStorageBytesClient(obj.totalStorage);
      return { availByte, totalByte };
    }

    function buildDeviceInfoCells(d, fallbackName = '') {
      const obj = d && typeof d === 'object' ? d : {};
      const demo = isDemoMode();
      const brandPart = obj.mobileBrand || '';
      const modelCode = obj.product || obj.model || '';
      const osPart = obj.androidVersion ? `Android ${obj.androidVersion}` : '';
      const brandSummary = demo
        ? (['演示设备', osPart].filter(Boolean).join(' / ') || '-')
        : ([brandPart, modelCode, osPart].filter(Boolean).join(' / ') || '-');
      const swVer = obj.systemVersionName || obj.osVersion || obj.romVersion || '-';
      const rawName = fallbackName || obj.mobileDeviceName || '';
      const displayName = rawName
        ? (demo ? maskDeviceName(rawName, { isPad: obj.deviceType === 'pad' }) : rawName)
        : '-';
      const rows = [
        ['设备名称', displayName],
        ['品牌 / 代号 / 系统', brandSummary],
        ['软件版本号', swVer],
        ['可用 / 总存储', formatDeviceStorageText(obj)],
      ];
      const stylus = obj.stylus && typeof obj.stylus === 'object' ? obj.stylus : null;
      if (stylus && (stylus.connected || stylus.attached)) {
        const sName = demo ? '手写笔' : (stylus.name || 'vivo 手写笔');
        const hasPct = typeof stylus.batteryLevel === 'number' && Number.isFinite(stylus.batteryLevel);
        const pctPart = hasPct ? `${Math.max(0, Math.min(100, Math.round(stylus.batteryLevel)))}%${stylus.charging ? ' ⚡' : ''}` : '';
        const stateParts = [];
        if (stylus.attached) stateParts.push('已磁吸');
        else if (stylus.connected) stateParts.push('已连接');
        rows.push(['手写笔', [sName, pctPart, stateParts.join('/')].filter(Boolean).join(' · ')]);
      }
      return rows;
    }

    function formatDeviceStorageText(d) {
      const obj = d && typeof d === 'object' ? d : {};
      const { availByte, totalByte } = resolveDeviceStorageBytes(obj);
      const availText = availByte > 0 ? formatBytes(availByte) : (obj.availableStorage ? String(obj.availableStorage) : '');
      const totalText = totalByte > 0 ? formatBytes(totalByte) : (obj.totalStorage ? String(obj.totalStorage) : '');
      if (!availText && !totalText) return '-';
      return `${availText || '-'} / ${totalText || '-'}`;
    }

    function setHtmlIfChanged(el, html) {
      if (!el) return false;
      const next = String(html == null ? '' : html);
      if (el.__lastRenderedHtml === next) return false;
      el.__lastRenderedHtml = next;
      el.innerHTML = next;
      return true;
    }

    function renderDeviceInfoGrid(cells) {
      const infoGrid = document.getElementById('deviceInfoGrid');
      if (!infoGrid) return;
      const list = Array.isArray(cells) ? cells : [];
      const kids = infoGrid.children;
      const canPatch = Boolean(
        kids &&
        kids.length === list.length &&
        Array.from(kids).every((el) => (
          el &&
          el.classList &&
          el.classList.contains('info-cell') &&
          el.querySelector('.info-k') &&
          el.querySelector('.info-v')
        ))
      );
      if (canPatch) {
        for (let i = 0; i < list.length; i += 1) {
          const el = kids[i];
          const kEl = el.querySelector('.info-k');
          const vEl = el.querySelector('.info-v');
          const nextK = String(list[i][0] ?? '');
          const nextV = String(list[i][1] ?? '');
          if (kEl && kEl.textContent !== nextK) kEl.textContent = nextK;
          if (vEl && vEl.textContent !== nextV) vEl.textContent = nextV;
        }
        return;
      }
      const html = list.map(([k, v]) => `
        <div class="info-cell">
          <div class="info-k">${escapeHtml(k)}</div>
          <div class="info-v">${escapeHtml(v)}</div>
        </div>
      `).join('');
      infoGrid.__lastRenderedHtml = html;
      infoGrid.innerHTML = html;
    }

    function renderConnectionSteps(steps) {
      const stepsBox = document.getElementById('stepsBox');
      if (!stepsBox) return;
      const list = Array.isArray(steps) ? steps : [];
      const kids = stepsBox.children;
      const canPatch = Boolean(
        kids &&
        kids.length === list.length &&
        Array.from(kids).every((el) => (
          el &&
          el.classList &&
          el.classList.contains('step') &&
          el.querySelector('.step-title') &&
          el.querySelector('.step-detail')
        ))
      );
      if (canPatch) {
        for (let i = 0; i < list.length; i += 1) {
          const s = list[i] || {};
          const el = kids[i];
          const nextClass = `step ${String(s.status || '')}`;
          if (el.className !== nextClass) el.className = nextClass;
          const titleEl = el.querySelector('.step-title');
          const detailEl = el.querySelector('.step-detail');
          const nextTitle = String(s.label ?? '');
          const nextDetail = String(s.detail || '等待执行');
          if (titleEl && titleEl.textContent !== nextTitle) titleEl.textContent = nextTitle;
          if (detailEl && detailEl.textContent !== nextDetail) detailEl.textContent = nextDetail;
        }
        return;
      }
      const html = list.map((s) => `
        <div class="step ${escapeHtml(s.status)}">
          <div class="step-title">${escapeHtml(s.label)}</div>
          <div class="step-detail">${escapeHtml(s.detail || '等待执行')}</div>
        </div>
      `).join('');
      stepsBox.__lastRenderedHtml = html;
      stepsBox.innerHTML = html;
    }

    function isAdbOnlyConn(conn) {
      if (!conn || typeof conn !== 'object') return false;
      if (conn.mode === 'adb' || conn.isAdbOnly) return true;
      return Boolean(conn.deviceInfo && conn.deviceInfo.isGenericAdb);
    }

    let _lastConnRenderSig = '';
    function renderHomeBatteryBadge(badgeEl, deviceInfo, visible) {
      if (!badgeEl) return;
      if (!visible) {
        badgeEl.style.display = 'none';
        badgeEl.className = 'badge';
        badgeEl.innerHTML = '';
        return;
      }
      const d = deviceInfo && typeof deviceInfo === 'object' ? deviceInfo : {};
      const lvl = d.batteryLevel;
      const hasNumeric = typeof lvl === 'number' && Number.isFinite(lvl);
      const charging = d.batteryCharging === true || d.charging === true;
      const rawWatts = d.batteryChargingWatts;
      const hasWatts = charging && typeof rawWatts === 'number' && Number.isFinite(rawWatts) && rawWatts > 0;
      const wattsText = hasWatts ? (Number.isInteger(rawWatts) ? `${rawWatts}W` : `${rawWatts.toFixed(1)}W`) : '';
      const isLowFlag = d.isLowBattery === true || d.isLowBattery === 1;
      badgeEl.style.display = 'inline-flex';
      if (hasNumeric) {
        const pct = Math.max(0, Math.min(100, Math.round(lvl)));
        badgeEl.className = pct <= 20 && !charging ? 'badge warn' : 'badge';
        badgeEl.textContent = `电量: ${pct}%${charging ? (wattsText ? ` ⚡ ${wattsText}` : ' ⚡') : ''}`;
      } else if (isLowFlag) {
        badgeEl.className = 'badge warn';
        badgeEl.textContent = '电量: 低电量';
      } else {
        badgeEl.className = 'badge';
        badgeEl.innerHTML = '电量: <span class="bat-q" data-tip="仅 ADB 连接时可读取">?</span>';
      }
    }

    function renderConnection(conn) {
      if (!conn) return;
      const wasConnected = state.connection && state.connection.status === 'connected';
      state.connection = conn;

      const d0 = conn.deviceInfo || {};
      const demoFlag = isDemoMode() ? '1' : '0';
      const connSig = JSON.stringify([
        demoFlag,
        conn.status,
        conn.mode,
        conn.serial,
        conn.ip,
        conn.port,
        conn.scheme,
        conn.wsScheme,
        conn.connectionId,
        conn.heartbeatCount,
        conn.lastError,
        d0.mobileDeviceName,
        d0.deviceType,
        d0.batteryLevel,
        d0.batteryCharging,
        d0.batteryChargingWatts,
        d0.isLowBattery,
        d0.availableByte,
        d0.totalByte,
        d0.stylus ? `${d0.stylus.name || ''}|${d0.stylus.connected ? 1 : 0}|${d0.stylus.attached ? 1 : 0}|${d0.stylus.charging ? 1 : 0}|${d0.stylus.batteryLevel ?? ''}|${d0.stylus.firmwareVersion || ''}` : '',
        (conn.steps || []).map((s) => `${s.id}:${s.status}:${s.detail}`).join('|'),
      ]);
      if (connSig === _lastConnRenderSig) {
        return;
      }
      _lastConnRenderSig = connSig;

      const badge = document.getElementById('connBadge');
      const stateText = document.getElementById('connStateText');
      const protoBadge = document.getElementById('protoBadge');
      const hbBadge = document.getElementById('hbBadge');
      const disconnectBtn = document.getElementById('disconnectBtn');
      const errorBanner = document.getElementById('errorBanner');
      const durationHint = document.getElementById('durationHint');

      badge.className = 'badge ' + (conn.status || '');
      const statusMap = {
        disconnected: '未连接',
        connecting: '连接中...',
        connected: '已连接',
        error: '连接失败',
      };
      stateText.textContent = statusMap[conn.status] || conn.status;

      const adbOnly = isAdbOnlyConn(conn);
      const isConnected = conn.status === 'connected';
      const isBusy = conn.status === 'connecting';
      disconnectBtn.disabled = !isConnected && !isBusy;
      document.getElementById('btnHb').disabled = !isConnected || adbOnly;
      document.getElementById('btnBaseInfo').disabled = !isConnected || adbOnly;
      document.getElementById('btnTest').disabled = !isConnected || adbOnly;
      document.getElementById('btnWsSend').disabled = !isConnected || adbOnly;
      if (_batchRenderDepth === 0) {
        renderFeatureButtons(isConnected);
      }
      renderFmControls(isConnected);
      if (isConnected && !wasConnected) {
        if (currentPage === 'files') {
          loadFmFiles().catch(() => {});
        } else {
          state.fm.dirty = true;
        }
      }
      if (_batchRenderDepth === 0 && state.esDevices && state.esDevices.length) {
        renderEsDevices(state.esDevices);
      }

      if (isConnected || isBusy) {
        protoBadge.style.display = 'inline-flex';
        if (isDemoMode()) {
          protoBadge.textContent = adbOnly
            ? 'ADB · 通用安卓'
            : `${(conn.mode || '').toUpperCase() || 'LAN'} · 已连接`;
        } else {
          protoBadge.textContent = adbOnly
            ? `ADB · 通用安卓 · ${conn.serial || '-'}`
            : `${(conn.mode || '').toUpperCase()} · ${conn.scheme}/${conn.wsScheme} · ${conn.ip}:${conn.port}`;
        }
        renderHomeBatteryBadge(hbBadge, d0, isConnected);
      } else {
        protoBadge.style.display = 'none';
        renderHomeBatteryBadge(hbBadge, null, false);
      }

      durationHint.textContent = conn.connectDurationMs ? `建链耗时 ${conn.connectDurationMs} ms` : '';

      if (conn.lastError) {
        errorBanner.style.display = 'block';
        errorBanner.textContent = conn.lastError;
      } else {
        errorBanner.style.display = 'none';
      }

      // Steps
      renderConnectionSteps(conn.steps || []);

      // Device info
      const d = conn.deviceInfo || {};
      const cells = buildDeviceInfoCells(d);
      renderDeviceInfoGrid(cells);
    }

    let _lastUsbRenderSig = '';
    function renderUsbDevices(devices) {
      state.usbDevices = (Array.isArray(devices) ? devices : []).filter(
        (d) => !(d && (d.transport === 'wireless' || String(d.serial || '').includes(':')) && d.state === 'offline')
      );
      const box = document.getElementById('usbList');
      if (!box) return;
      if (!state.usbDevices.length) {
        if (_lastUsbRenderSig !== '__EMPTY__') {
          _lastUsbRenderSig = '__EMPTY__';
          box.innerHTML = '<div class="empty">未检测到 ADB 设备（支持 vivo 与其他品牌 Android）。请用数据线连接设备并开启「开发者选项 -> USB 调试」，或在下方连接无线调试。</div>';
        }
        return;
      }
      const activeEntries = getAllDeviceEntries().filter((c) => c && c.status === 'connected');
      const demoMode = isDemoMode();
      const usbSig = JSON.stringify([
        demoMode ? '1' : '0',
        state.usbDevices.map((dev) => `${dev.serial}|${dev.state}|${dev.model}|${dev.brandLabel}|${dev.deviceType}|${dev.transport}|${dev.pcsuiteInstalled}|${dev.screenLocked}|${dev.hardwareId}`),
        activeEntries.map((c) => `${c.slot}|${c.serial}|${c.hardwareId}`),
      ]);
      if (usbSig === _lastUsbRenderSig) {
        return;
      }
      _lastUsbRenderSig = usbSig;
      box.innerHTML = state.usbDevices.map((dev) => {
        const online = dev.state === 'device';
        const vivoReady = online && dev.pcsuiteInstalled === true;
        const typeLabel = dev.deviceType === 'pad' ? '平板' : '手机';
        const brandTag = dev.brandLabel ? `<span class="tag">${escapeHtml(dev.brandLabel)}</span>` : '';
        let stateTag = `<span class="tag ok">ADB 已授权</span>`;
        if (dev.state === 'unauthorized') stateTag = `<span class="tag warn">请在设备上允许 USB 调试</span>`;
        else if (dev.state !== 'device') stateTag = `<span class="tag err">${escapeHtml(dev.state)}</span>`;

        const pkgTag = dev.pcsuiteInstalled === false
          ? `<span class="tag">通用 Android (ADB)</span>`
          : dev.pcsuiteInstalled === true
            ? `<span class="tag ok">pcsuite 已安装</span>`
            : '';
        const lockTag = dev.screenLocked === true ? `<span class="tag warn">当前锁屏</span>` : '';
        const linkedSlot = activeEntries.find(
          (c) =>
            c.serial === dev.serial ||
            (dev.hardwareId && (c.hardwareId === dev.hardwareId || (c.deviceInfo && c.deviceInfo.hardwareId === dev.hardwareId))) ||
            (c.adb && (c.adb.serial === dev.serial || (dev.hardwareId && c.adb.hardwareId === dev.hardwareId)))
        );
        const connectedTag = linkedSlot ? `<span class="tag ok">已连接 (${escapeHtml(linkedSlot.slot)})</span>` : '';

        const isWireless = dev.transport ? dev.transport === 'wireless' : String(dev.serial || '').includes(':');
        const transportTag = `<span class="tag ${isWireless ? 'warn' : 'ok'}">${isWireless ? '无线 ADB' : '有线 ADB'}</span>`;
        const devTypeArg = dev.deviceType === 'pad' ? 'pad' : 'phone';
        const dispName = demoMode ? maskDeviceName(dev.model || dev.serial, { isPad: dev.deviceType === 'pad' }) : (dev.model || dev.serial);
        const dispMeta = demoMode
          ? (dev.androidVersion ? `Android ${escapeHtml(dev.androidVersion)}` : 'ADB 设备')
          : `序列号: ${escapeHtml(dev.serial)}${dev.androidVersion ? ` · Android ${escapeHtml(dev.androidVersion)}` : ''}${dev.connbaseId ? ` · connbase_id: ${escapeHtml(dev.connbaseId)}` : ''}`;
        return `
          <div class="device-item">
            <div>
              <div class="device-name">${escapeHtml(dispName)} ${demoMode ? '' : brandTag}<span class="tag">${typeLabel}</span>${transportTag}${connectedTag}</div>
              <div class="device-meta">${dispMeta}</div>
              <div class="device-meta" style="margin-top:4px;">${stateTag}${pkgTag}${lockTag}</div>
            </div>
            <div class="usb-dev-actions">
              ${!isWireless && online ? `<button class="sm" onclick="enableDeviceTcpip('${escapeHtml(dev.serial)}')" title="开启 5555 无线 ADB 端口">转无线 5555</button>` : ''}
              ${isWireless ? `<button class="danger sm" onclick="disconnectWirelessAdb('${escapeHtml(dev.serial)}')" title="断开此无线 ADB 连接">断开无线</button>` : ''}
              ${dev.pcsuiteInstalled === true
                ? `<button class="primary sm" onclick="connectUsb('${escapeHtml(dev.serial)}', '${devTypeArg}')" ${vivoReady ? '' : 'disabled'}>USB 连接</button>`
                : `<button class="primary sm" onclick="connectAdbDevice('${escapeHtml(dev.serial)}', '${devTypeArg}')" ${online ? '' : 'disabled'}>ADB 连接</button>`}
            </div>
          </div>
        `;
      }).join('');
      recordOnlineWirelessAdbDevices();
      const adbSel = document.getElementById('adbTargetSlotSelect');
      if (adbSel && adbSel.value) {
        fillWirelessAdbInputsForSlot(adbSel.value, { force: false });
      }
      updateWirelessAdbActionButtons();
      renderEsDevices();
      renderFeatureButtons();
    }

    function renderLanDevices(devices) {
      state.lanDevices = devices || [];
      const box = document.getElementById('lanList');
      if (!state.lanDevices.length) {
        setHtmlIfChanged(box, '<div class="empty">未收到 SSDP 设备广播（请确保手机在「vivo 办公套件 / 互联」页面且与电脑同网段）</div>');
        return;
      }
      const demoMode = isDemoMode();
      setHtmlIfChanged(box, state.lanDevices.map((dev) => {
        const cs = state.connections || {};
        const devices = Array.isArray(cs.devices) ? cs.devices : ['phone', 'pad'].map((s) => ({ slot: s, ...(cs[s] || {}) }));
        const isOn = devices.some((c) => c && c.status === 'connected' && c.ip === dev.ip);
        const dispName = demoMode ? maskDeviceName(dev.deviceName, { isPad: dev.deviceType === 'pad' }) : dev.deviceName;
        const dispMeta = demoMode
          ? '局域网设备'
          : `${escapeHtml(dev.ip)}:${dev.port} · ID: ${escapeHtml(dev.deviceId || '-')}`;
        return `
        <div class="device-item">
          <div>
            <div class="device-name">${escapeHtml(dispName)} <span class="tag">${dev.deviceType === 'pad' ? '平板' : '手机'}</span>${isOn ? '<span class="tag ok">已连接</span>' : ''}</div>
            <div class="device-meta">${dispMeta}</div>
          </div>
          <button class="primary" onclick="connectLan('${escapeHtml(dev.ip)}', ${Number(dev.port) || 10380}, '${dev.deviceType === 'pad' ? 'pad' : 'phone'}')">${isOn ? '重新连接' : '连接'}</button>
        </div>`;
      }).join(''));
    }

    function toggleLogLineExpanded(el) {
      if (!el) return;
      const sel = window.getSelection ? String(window.getSelection() || '') : '';
      if (sel) return;
      el.classList.toggle('expanded');
    }
    let hbLines = {};
    const HB_RE = /^\s*\{\s*"state"\s*:\s*"normal"\s*\}\s*$/;
    function appendLog(entry) {
      const box = document.getElementById('logBox');
      const time = (entry.time || '').slice(11, 19);
      const slotLabel = isPadSlot(entry.slot) ? '平板' : entry.slot ? '手机' : '';
      const isWs = /^WS[←→]/.test(entry.tag || '');
      const tagText = (entry.tag || 'SYS') + (isWs && slotLabel ? ` · ${slotLabel}` : '');
      const msg = String(entry.message ?? '');
      if (isWs && HB_RE.test(msg)) {
        const key = `${entry.slot || '-'}|${entry.tag}`;
        const h = hbLines[key];
        if (h && h.el.isConnected) {
          h.count += 1;
          h.entry.time = entry.time;
          h.timeEl.textContent = `[${time}]`;
          h.cntEl.textContent = `×${h.count}`;
          return;
        }
        state.logs.push(entry);
        const el = document.createElement('div');
        el.className = 'log-line log-info';
        el.innerHTML = `<span class="log-time">[${escapeHtml(time)}]</span> <span class="log-tag">[${escapeHtml(tagText)}]</span> <span class="log-msg">${escapeHtml(msg)}</span> <span class="tag" style="margin-left:6px;">×1</span>`;
        el.addEventListener('click', () => toggleLogLineExpanded(el));
        box.appendChild(el);
        hbLines[key] = { el, entry, count: 1, timeEl: el.querySelector('.log-time'), cntEl: el.querySelector('.tag') };
        box.scrollTop = box.scrollHeight;
        return;
      }
      state.logs.push(entry);
      if (state.logs.length > 300) state.logs.shift();
      const div = document.createElement('div');
      div.className = `log-line log-${entry.level || 'info'}`;
      const head = `<span class="log-time">[${escapeHtml(time)}]</span> <span class="log-tag">[${escapeHtml(tagText)}]</span> `;
      if (/^WS[←→]/.test(entry.tag || '')) {
        let pretty = msg;
        try { pretty = JSON.stringify(JSON.parse(msg), null, 2); } catch (_) {}
        const preview = msg.replace(/\s+/g, ' ');
        div.classList.add('has-details');
        div.innerHTML = `<details class="log-details"><summary>${head}<span class="log-msg">${escapeHtml(preview)}</span></summary><pre>${escapeHtml(pretty)}</pre></details>`;
      } else {
        const oneLine = msg.replace(/\s+/g, ' ');
        div.innerHTML = `${head}<span class="log-msg">${escapeHtml(oneLine)}</span>`;
        div.addEventListener('click', () => {
          const sel = window.getSelection ? String(window.getSelection() || '') : '';
          if (sel) return;
          const expanded = div.classList.toggle('expanded');
          const msgEl = div.querySelector('.log-msg');
          if (msgEl) msgEl.textContent = expanded ? msg : oneLine;
        });
      }
      box.appendChild(div);
      box.scrollTop = box.scrollHeight;
    }

    const DEFAULT_ACCENT_COLOR = '#4f8cff';

    function normalizeHexColor(hex) {
      const raw = String(hex || '').trim();
      const m = raw.match(/^#?([0-9a-fA-F]{6})$/);
      return m ? `#${m[1].toLowerCase()}` : DEFAULT_ACCENT_COLOR;
    }

    function hexToHsl(hex) {
      const clean = normalizeHexColor(hex).slice(1);
      const r = parseInt(clean.slice(0, 2), 16) / 255;
      const g = parseInt(clean.slice(2, 4), 16) / 255;
      const b = parseInt(clean.slice(4, 6), 16) / 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      let h = 0, s = 0;
      const l = (max + min) / 2;
      if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h /= 6;
      }
      return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
    }

    function hslStr(h, s, l) {
      const hh = ((Math.round(h) % 360) + 360) % 360;
      const ss = Math.max(0, Math.min(100, Math.round(s)));
      const ll = Math.max(0, Math.min(100, Math.round(l)));
      return `hsl(${hh} ${ss}% ${ll}%)`;
    }

    function syncAccentUi(hex) {
      const norm = normalizeHexColor(hex);
      const source = (state.appPrefs && state.appPrefs.accentSource) || localStorage.getItem('vivo_accent_source') || 'manual';
      const defaultHex = normalizeHexColor(
        (state.appPrefs && state.appPrefs.manualAccent) ||
        localStorage.getItem('vivo_manual_accent') ||
        DEFAULT_ACCENT_COLOR
      );
      const curSwatch = document.getElementById('accentCurrentSwatch');
      const curHexLbl = document.getElementById('accentCurrentHex');
      const curTag = document.getElementById('accentCurrentSourceTag');
      if (curSwatch) curSwatch.style.background = norm;
      if (curHexLbl) curHexLbl.textContent = norm.toUpperCase();
      if (curTag) {
        const srcLabels = {
          manual: '默认主题色',
          wallpaper: '自定义壁纸',
          music: '音乐封面',
          windows: 'Windows 强调色',
        };
        curTag.textContent = srcLabels[source] || '默认主题色';
      }
      const picker = document.getElementById('accentColorPicker');
      const hexLbl = document.getElementById('accentColorHex');
      if (picker) picker.value = defaultHex;
      if (hexLbl) hexLbl.textContent = defaultHex.toUpperCase();
      document.querySelectorAll('#accentPalette .accent-swatch').forEach((el) => {
        const c = normalizeHexColor(el.getAttribute('data-accent') || '');
        el.classList.toggle('active', c === defaultHex);
      });
      document.querySelectorAll('#wpExtractedPaletteRow .accent-swatch').forEach((el) => {
        const c = normalizeHexColor(el.getAttribute('data-accent') || '');
        el.classList.toggle('active', source === 'wallpaper' && c === norm);
      });
      const manualBtn = document.getElementById('btnAccentManual');
      if (manualBtn) manualBtn.classList.toggle('active', source === 'manual');
      const wpBtn = document.getElementById('btnAccentFromWallpaper');
      if (wpBtn) wpBtn.classList.toggle('active', source === 'wallpaper');
      const musicBtn = document.getElementById('btnAccentFromMusic');
      if (musicBtn) musicBtn.classList.toggle('active', source === 'music');
      const winBtn = document.getElementById('btnAccentFromWindows');
      if (winBtn) winBtn.classList.toggle('active', source === 'windows');
      if (typeof updateSettingsCategorySummaries === 'function') updateSettingsCategorySummaries();
    }

    function applyAccentColor(hex, themeMode, opts = {}) {
      const norm = normalizeHexColor(hex);
      const root = document.documentElement;
      const mode = themeMode || root.getAttribute('data-theme') || 'dark';
      const skipMusicSync = Boolean(opts && opts.skipMusicSync);
      const musicTint = opts && opts.musicTint ? opts.musicTint : null;
      const keys = [
        '--md-primary', '--md-on-primary', '--md-primary-container', '--md-on-primary-container',
        '--md-secondary-container', '--md-on-secondary-container',
        '--md-tertiary', '--md-tertiary-container', '--md-on-tertiary-container',
        '--tg-accent',
      ];
      if (!musicTint && norm === DEFAULT_ACCENT_COLOR) {
        keys.forEach((k) => root.style.removeProperty(k));
        syncAccentUi(norm);
        if (!skipMusicSync && typeof window !== 'undefined' && window.__miReady && typeof applyMusicAccentColor === 'function') applyMusicAccentColor();
        return;
      }
      if (musicTint) {
        const neutral = Boolean(musicTint.isNeutral);
        if (mode === 'light') {
          root.style.setProperty('--md-primary', musicTint.accentTextHex);
          root.style.setProperty('--md-on-primary', '#ffffff');
          root.style.setProperty('--md-primary-container', neutral ? '#e6e8f0' : hslStr(musicTint.h, Math.max(26, Math.min(72, Math.round(musicTint.outS * 0.9))), 91));
          root.style.setProperty('--md-on-primary-container', neutral ? '#242834' : hslStr(musicTint.h, Math.max(24, Math.min(64, Math.round(musicTint.outS * 0.85))), 20));
          root.style.setProperty('--md-secondary-container', neutral ? '#eaecf3' : hslStr(musicTint.h, Math.max(16, Math.min(42, Math.round(musicTint.outS * 0.45))), 91));
          root.style.setProperty('--md-on-secondary-container', neutral ? '#262a36' : hslStr(musicTint.h, Math.max(16, Math.min(42, Math.round(musicTint.outS * 0.45))), 20));
          root.style.setProperty('--md-tertiary', neutral ? '#6b7185' : hslStr(musicTint.secH, Math.max(22, Math.min(62, Math.round(musicTint.secS * 0.82))), 50));
          root.style.setProperty('--md-tertiary-container', neutral ? '#e8eaf2' : hslStr(musicTint.secH, Math.max(24, Math.min(68, Math.round(musicTint.secS * 0.85))), 91));
          root.style.setProperty('--md-on-tertiary-container', neutral ? '#252936' : hslStr(musicTint.secH, Math.max(22, Math.min(60, Math.round(musicTint.secS * 0.8))), 20));
          root.style.setProperty('--tg-accent', musicTint.glowHex);
        } else {
          root.style.setProperty('--md-primary', musicTint.accentHex);
          root.style.setProperty('--md-on-primary', musicTint.onAccentHex);
          root.style.setProperty('--md-primary-container', neutral ? '#2d313b' : hslStr(musicTint.h, Math.max(22, Math.min(54, Math.round(musicTint.outS * 0.65))), 28));
          root.style.setProperty('--md-on-primary-container', neutral ? '#e4e6ee' : hslStr(musicTint.h, Math.min(72, Math.round(musicTint.outS)), 90));
          root.style.setProperty('--md-secondary-container', neutral ? '#2a2d36' : hslStr(musicTint.h, Math.max(14, Math.min(34, Math.round(musicTint.outS * 0.34))), 27));
          root.style.setProperty('--md-on-secondary-container', neutral ? '#dde0ea' : hslStr(musicTint.h, Math.max(18, Math.min(44, Math.round(musicTint.outS * 0.42))), 90));
          root.style.setProperty('--md-tertiary', neutral ? '#cfd3e0' : hslStr(musicTint.secH, Math.round(musicTint.secS), 80));
          root.style.setProperty('--md-tertiary-container', neutral ? '#313540' : hslStr(musicTint.secH, Math.max(18, Math.min(46, Math.round(musicTint.secS * 0.55))), 28));
          root.style.setProperty('--md-on-tertiary-container', neutral ? '#e4e6ee' : hslStr(musicTint.secH, Math.min(72, Math.round(musicTint.secS)), 90));
          root.style.setProperty('--tg-accent', musicTint.glowHex);
        }
        syncAccentUi(norm);
        if (!skipMusicSync && typeof window !== 'undefined' && window.__miReady && typeof applyMusicAccentColor === 'function') applyMusicAccentColor();
        return;
      }
      const { h, s } = hexToHsl(norm);
      const sat = Math.max(36, Math.min(92, s));
      if (mode === 'light') {
        root.style.setProperty('--md-primary', hslStr(h, Math.min(82, sat), 42));
        root.style.setProperty('--md-on-primary', '#ffffff');
        root.style.setProperty('--md-primary-container', hslStr(h, Math.min(90, sat + 8), 90));
        root.style.setProperty('--md-on-primary-container', hslStr(h, sat, 16));
        root.style.setProperty('--md-secondary-container', hslStr(h, Math.max(18, Math.round(sat * 0.48)), 90));
        root.style.setProperty('--md-on-secondary-container', hslStr(h, Math.max(20, Math.round(sat * 0.5)), 16));
        root.style.setProperty('--md-tertiary', hslStr(h + 42, Math.max(28, Math.round(sat * 0.6)), 42));
        root.style.setProperty('--md-tertiary-container', hslStr(h + 42, Math.max(35, Math.round(sat * 0.7)), 90));
        root.style.setProperty('--md-on-tertiary-container', hslStr(h + 42, Math.max(30, Math.round(sat * 0.6)), 18));
        root.style.setProperty('--tg-accent', hslStr(h, Math.min(88, sat + 6), 46));
      } else {
        root.style.setProperty('--md-primary', hslStr(h, Math.min(94, sat + 10), 78));
        root.style.setProperty('--md-on-primary', hslStr(h, sat, 18));
        root.style.setProperty('--md-primary-container', hslStr(h, Math.max(30, Math.round(sat * 0.75)), 28));
        root.style.setProperty('--md-on-primary-container', hslStr(h, Math.min(95, sat + 10), 91));
        root.style.setProperty('--md-secondary-container', hslStr(h, Math.max(16, Math.round(sat * 0.32)), 29));
        root.style.setProperty('--md-on-secondary-container', hslStr(h, Math.max(24, Math.round(sat * 0.45)), 90));
        root.style.setProperty('--md-tertiary', hslStr(h + 42, Math.max(28, Math.round(sat * 0.65)), 78));
        root.style.setProperty('--md-tertiary-container', hslStr(h + 42, Math.max(22, Math.round(sat * 0.45)), 29));
        root.style.setProperty('--md-on-tertiary-container', hslStr(h + 42, Math.max(35, Math.round(sat * 0.7)), 91));
        root.style.setProperty('--tg-accent', hslStr(h, Math.max(72, Math.min(96, sat + 14)), 56));
      }
      syncAccentUi(norm);
      if (!skipMusicSync && typeof window !== 'undefined' && window.__miReady && typeof applyMusicAccentColor === 'function') applyMusicAccentColor();
    }

    let _manualAccentPendingHex = '';
    let _manualAccentLockUntil = 0;

    function captureManualAccentBeforeSourceSwitch() {
      const p = state.appPrefs || {};
      const curSource = p.accentSource || localStorage.getItem('vivo_accent_source') || 'manual';
      let manualHex = normalizeHexColor(p.manualAccent || localStorage.getItem('vivo_manual_accent') || '');
      if (curSource === 'manual') {
        manualHex = normalizeHexColor(localStorage.getItem('vivo_accent_color') || DEFAULT_ACCENT_COLOR);
        localStorage.setItem('vivo_manual_accent', manualHex);
      } else if (!manualHex) {
        manualHex = DEFAULT_ACCENT_COLOR;
      }
      return manualHex;
    }

    function setAccentColor(hex, { source = '', fromWallpaper = false, persistSource = true } = {}) {
      const norm = normalizeHexColor(hex);
      const validSources = ['manual', 'wallpaper', 'music', 'windows'];
      const resolvedSource = validSources.includes(source) ? source : (fromWallpaper ? 'wallpaper' : 'manual');
      localStorage.setItem('vivo_accent_color', norm);
      localStorage.setItem('vivo_accent_source', resolvedSource);
      if (resolvedSource === 'manual') {
        if (typeof clearMusicAccentFallbackTimer === 'function') clearMusicAccentFallbackTimer();
        localStorage.setItem('vivo_manual_accent', norm);
        if (state.appPrefs) state.appPrefs.manualAccent = norm;
        if (persistSource) {
          _manualAccentPendingHex = norm;
          _manualAccentLockUntil = Date.now() + 2000;
        }
      } else {
        if (resolvedSource !== 'music' && typeof clearMusicAccentFallbackTimer === 'function') {
          clearMusicAccentFallbackTimer();
        }
        _manualAccentPendingHex = '';
        _manualAccentLockUntil = 0;
      }
      if (state.appPrefs) state.appPrefs.accentSource = resolvedSource;
      applyAccentColor(norm);
      if (persistSource && typeof updateAppPrefs === 'function') {
        const patch = resolvedSource === 'manual' ? { accentSource: resolvedSource, manualAccent: norm } : { accentSource: resolvedSource };
        updateAppPrefs(patch).catch(() => {});
      }
    }

    function resetAccentColor() {
      setAccentColor(DEFAULT_ACCENT_COLOR, { fromWallpaper: false });
      showToast('已恢复默认星辰蓝主题色');
    }

    function setDefaultAccentColor(hex, { persist = true } = {}) {
      const norm = normalizeHexColor(hex);
      localStorage.setItem('vivo_manual_accent', norm);
      if (state.appPrefs) state.appPrefs.manualAccent = norm;
      const curSource = (state.appPrefs && state.appPrefs.accentSource) || localStorage.getItem('vivo_accent_source') || 'manual';
      if (curSource === 'manual') {
        setAccentColor(norm, { source: 'manual', persistSource: persist });
        return;
      }
      if (persist && typeof updateAppPrefs === 'function') {
        updateAppPrefs({ manualAccent: norm }).catch(() => {});
      }
      const hasHeldCover = typeof window !== 'undefined' && window.__miReady && (
        (typeof getCurrentMusicCoverPalette === 'function' && Boolean(getCurrentMusicCoverPalette())) ||
        Boolean(typeof musicLastCoverPalette !== 'undefined' && musicLastCoverPalette)
      );
      if (curSource === 'music' && !hasHeldCover && typeof syncGlobalAccentFromMusicCover === 'function') {
        syncGlobalAccentFromMusicCover(undefined, { allowHold: false });
      } else {
        syncAccentUi(localStorage.getItem('vivo_accent_color') || norm);
      }
    }

    function useManualAccent() {
      const defaultHex = normalizeHexColor(
        (state.appPrefs && state.appPrefs.manualAccent) ||
        localStorage.getItem('vivo_manual_accent') ||
        DEFAULT_ACCENT_COLOR
      );
      setAccentColor(defaultHex, { source: 'manual', persistSource: true });
      showToast(`已切换为默认主题色: ${defaultHex.toUpperCase()}`);
    }

    function rgbToHex(r, g, b) {
      return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
    }

    function rgbToHslRaw(r, g, b) {
      const rn = r / 255, gn = g / 255, bn = b / 255;
      const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
      let h = 0, s = 0;
      const l = (max + min) / 2;
      if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
        else if (max === gn) h = (bn - rn) / d + 2;
        else h = (rn - gn) / d + 4;
        h /= 6;
      }
      return { h: h * 360, s, l };
    }

    function extractWallpaperPalette(imgUrl) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          try {
            const size = 72;
            const canvas = document.createElement('canvas');
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('无法创建画布上下文');
            ctx.drawImage(img, 0, 0, size, size);
            const data = ctx.getImageData(0, 0, size, size).data;
            const buckets = new Map();
            let totalR = 0, totalG = 0, totalB = 0, validCount = 0;
            for (let i = 0; i < data.length; i += 4) {
              const a = data[i + 3];
              if (a < 180) continue;
              const r = data[i], g = data[i + 1], b = data[i + 2];
              totalR += r; totalG += g; totalB += b; validCount += 1;
              const { h, s, l } = rgbToHslRaw(r, g, b);
              if (l < 0.08 || l > 0.92) continue;
              const hueBin = Math.floor(h / 18) % 20;
              const satBin = Math.min(3, Math.floor(s * 4));
              const key = `${hueBin}:${satBin}`;
              let entry = buckets.get(key);
              if (!entry) {
                entry = { count: 0, rSum: 0, gSum: 0, bSum: 0, sSum: 0, lSum: 0, h };
                buckets.set(key, entry);
              }
              entry.count += 1;
              entry.rSum += r;
              entry.gSum += g;
              entry.bSum += b;
              entry.sSum += s;
              entry.lSum += l;
            }
            const ranked = Array.from(buckets.values()).map((entry) => {
              const avgS = entry.sSum / entry.count;
              const avgL = entry.lSum / entry.count;
              const score = entry.count * (0.35 + avgS * 1.45) * Math.max(0.2, 1 - Math.abs(avgL - 0.52) * 1.4);
              const hex = rgbToHex(entry.rSum / entry.count, entry.gSum / entry.count, entry.bSum / entry.count);
              const { h } = hexToHsl(hex);
              return { hex, h, score };
            }).sort((a, b) => b.score - a.score);

            const palette = [];
            for (const cand of ranked) {
              const farEnough = palette.every((p) => {
                const diff = Math.abs(p.h - cand.h);
                return Math.min(diff, 360 - diff) >= 24;
              });
              if (farEnough) palette.push(cand);
              if (palette.length >= 5) break;
            }
            if (!palette.length && validCount > 0) {
              const fallbackHex = rgbToHex(totalR / validCount, totalG / validCount, totalB / validCount);
              resolve({ dominant: fallbackHex, palette: [fallbackHex] });
              return;
            }
            const hexList = palette.map((x) => x.hex);
            resolve({ dominant: hexList[0] || DEFAULT_ACCENT_COLOR, palette: hexList });
          } catch (err) {
            reject(err);
          }
        };
        img.onerror = () => reject(new Error('壁纸图片加载失败'));
        img.src = imgUrl;
      });
    }

    function applyWallpaperAlphaVars(opacityVal, themeMode) {
      const opacity = Math.max(25, Math.min(90, Number.isFinite(Number(opacityVal)) ? Math.round(Number(opacityVal)) : 50));
      const root = document.documentElement;
      const mode = themeMode || root.getAttribute('data-theme') || 'dark';
      const cardAlpha = mode === 'light' ? Math.min(88, opacity + 12) : opacity;
      const chromeAlpha = Math.max(18, cardAlpha - 10);
      const subAlpha = Math.max(16, Math.round(cardAlpha * 0.62));
      root.style.setProperty('--wp-card-alpha', `${cardAlpha}%`);
      root.style.setProperty('--wp-chrome-alpha', `${chromeAlpha}%`);
      root.style.setProperty('--wp-sub-alpha', `${subAlpha}%`);
      return opacity;
    }

    function applyWallpaperUi(prefs) {
      const p = prefs || state.appPrefs || {};
      const file = String(p.wallpaperFile || '').trim();
      const hasFile = Boolean(file);
      const enabled = Boolean(p.wallpaperEnabled && hasFile);
      const blur = Math.max(0, Math.min(40, Number.isFinite(Number(p.wallpaperBlur)) ? Math.round(Number(p.wallpaperBlur)) : 12));
      const brightness = Math.max(20, Math.min(140, Number.isFinite(Number(p.wallpaperBrightness)) ? Math.round(Number(p.wallpaperBrightness)) : 75));
      const opacity = applyWallpaperAlphaVars(p.wallpaperOpacity);
      const palette = Array.isArray(p.wallpaperPalette) ? p.wallpaperPalette : [];
      const root = document.documentElement;

      root.style.setProperty('--wp-blur', `${blur}px`);
      root.style.setProperty('--wp-preview-blur', `${Math.round(blur * 0.45)}px`);
      root.style.setProperty('--wp-brightness', String((brightness / 100).toFixed(2)));
      if (enabled) root.setAttribute('data-has-wallpaper', '1');
      else if (typeof root.removeAttribute === 'function') root.removeAttribute('data-has-wallpaper');
      else root.setAttribute('data-has-wallpaper', '0');

      localStorage.setItem('vivo_wp_enabled', enabled ? '1' : '0');
      localStorage.setItem('vivo_wp_file', file);
      localStorage.setItem('vivo_wp_blur', String(blur));
      localStorage.setItem('vivo_wp_brightness', String(brightness));
      localStorage.setItem('vivo_wp_opacity', String(opacity));
      if (p.wallpaperAccent) localStorage.setItem('vivo_wp_accent', p.wallpaperAccent);
      if (p.accentSource) localStorage.setItem('vivo_accent_source', p.accentSource);

      const url = hasFile ? `/api/app/wallpaper?v=${encodeURIComponent(file)}` : '';
      const bgImg = document.getElementById('appBgImg');
      if (bgImg) {
        bgImg.style.backgroundImage = enabled && url ? `url("${url}")` : '';
      }
      const prevImg = document.getElementById('wallpaperPreviewImg');
      const prevEmpty = document.getElementById('wallpaperPreviewEmpty');
      if (prevImg) {
        prevImg.style.display = hasFile ? '' : 'none';
        prevImg.style.opacity = enabled ? '1' : '0.55';
        prevImg.style.backgroundImage = hasFile && url ? `url("${url}")` : '';
      }
      if (prevEmpty) prevEmpty.style.display = hasFile ? 'none' : '';

      const chk = document.getElementById('wallpaperEnabledCheck');
      if (chk) { chk.checked = enabled; chk.disabled = !hasFile; }
      const clrBtn = document.getElementById('btnClearWallpaper');
      if (clrBtn) clrBtn.disabled = !hasFile;
      const blurEl = document.getElementById('wallpaperBlurRange');
      const blurVal = document.getElementById('wallpaperBlurVal');
      if (blurEl) blurEl.value = String(blur);
      if (blurVal) blurVal.textContent = `${blur} px`;
      const briEl = document.getElementById('wallpaperBrightnessRange');
      const briVal = document.getElementById('wallpaperBrightnessVal');
      if (briEl) briEl.value = String(brightness);
      if (briVal) briVal.textContent = `${brightness}%`;
      const opEl = document.getElementById('wallpaperOpacityRange');
      const opVal = document.getElementById('wallpaperOpacityVal');
      if (opEl) opEl.value = String(opacity);
      if (opVal) opVal.textContent = `${opacity}%`;

      const row = document.getElementById('wpExtractedPaletteRow');
      if (row) {
        if (hasFile && palette.length > 0) {
          row.style.display = 'flex';
          row.innerHTML = `<span class="wp-palette-label">壁纸取色:</span>` + palette.map((hex) => {
            const norm = normalizeHexColor(hex);
            return `<button type="button" class="accent-swatch" data-accent="${norm}" style="background:${norm}; width:24px; height:24px;" title="使用壁纸色 ${norm.toUpperCase()}" onclick="useWallpaperAccent('${norm}')"></button>`;
          }).join('');
        } else {
          row.style.display = 'none';
          row.innerHTML = '';
        }
      }
      syncAccentUi(localStorage.getItem('vivo_accent_color') || DEFAULT_ACCENT_COLOR);
    }

    function triggerWallpaperPicker() {
      const inp = document.getElementById('wallpaperFileInput');
      if (inp) inp.click();
    }

    async function handleWallpaperSelected(input) {
      const file = input && input.files && input.files[0];
      if (!file) return;
      try {
        const mime = file.type || 'image/png';
        const res = await fetch('/api/app/wallpaper', {
          method: 'POST',
          headers: { 'Content-Type': mime },
          body: file,
        });
        const data = await res.json();
        if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
        let prefs = data.prefs || {};
        state.appPrefs = { ...(state.appPrefs || {}), ...prefs };
        applyWallpaperUi(state.appPrefs);
        try {
          const { dominant, palette } = await extractWallpaperPalette(data.url);
          const next = await updateAppPrefs({ wallpaperAccent: dominant, wallpaperPalette: palette });
          prefs = (next && next.prefs) || state.appPrefs;
          if (state.appPrefs.accentSource === 'wallpaper') {
            setAccentColor(dominant, { fromWallpaper: true, persistSource: false });
          }
          applyWallpaperUi(state.appPrefs);
        } catch (_) {}
        showToast('自定义背景壁纸已更新', '', null, 'success');
      } catch (err) {
        showErrorToast('设置壁纸失败', err);
      } finally {
        input.value = '';
      }
    }

    function onWallpaperSliderInput() {
      const blurEl = document.getElementById('wallpaperBlurRange');
      const briEl = document.getElementById('wallpaperBrightnessRange');
      const opEl = document.getElementById('wallpaperOpacityRange');
      const blur = Math.max(0, Math.min(40, Math.round(Number(blurEl ? blurEl.value : 12) || 0)));
      const brightness = Math.max(20, Math.min(140, Math.round(Number(briEl ? briEl.value : 75) || 75)));
      const opacity = applyWallpaperAlphaVars(opEl ? opEl.value : 50);
      const root = document.documentElement;
      root.style.setProperty('--wp-blur', `${blur}px`);
      root.style.setProperty('--wp-preview-blur', `${Math.round(blur * 0.45)}px`);
      root.style.setProperty('--wp-brightness', String((brightness / 100).toFixed(2)));
      const blurVal = document.getElementById('wallpaperBlurVal');
      const briVal = document.getElementById('wallpaperBrightnessVal');
      const opVal = document.getElementById('wallpaperOpacityVal');
      if (blurVal) blurVal.textContent = `${blur} px`;
      if (briVal) briVal.textContent = `${brightness}%`;
      if (opVal) opVal.textContent = `${opacity}%`;
      if (state.appPrefs) {
        state.appPrefs.wallpaperBlur = blur;
        state.appPrefs.wallpaperBrightness = brightness;
        state.appPrefs.wallpaperOpacity = opacity;
      }
      localStorage.setItem('vivo_wp_blur', String(blur));
      localStorage.setItem('vivo_wp_brightness', String(brightness));
      localStorage.setItem('vivo_wp_opacity', String(opacity));
    }

    async function commitWallpaperSliders() {
      onWallpaperSliderInput();
      const blur = Number(document.getElementById('wallpaperBlurRange')?.value ?? 12);
      const brightness = Number(document.getElementById('wallpaperBrightnessRange')?.value ?? 75);
      const opacity = Number(document.getElementById('wallpaperOpacityRange')?.value ?? 50);
      try {
        await updateAppPrefs({ wallpaperBlur: blur, wallpaperBrightness: brightness, wallpaperOpacity: opacity });
      } catch (err) {
        showErrorToast('保存壁纸参数失败', err);
      }
    }

    async function setWallpaperEnabled(enabled) {
      try {
        const res = await updateAppPrefs({ wallpaperEnabled: Boolean(enabled) });
        const prefs = (res && res.prefs) || state.appPrefs;
        applyWallpaperUi(prefs);
        showToast(enabled ? '已开启自定义背景壁纸并恢复原预设' : '已关闭自定义背景壁纸（已保存当前壁纸与预设）');
      } catch (err) {
        showErrorToast('切换壁纸开关失败', err);
      }
    }

    async function clearWallpaper() {
      try {
        const wasWallpaperAccent = localStorage.getItem('vivo_accent_source') === 'wallpaper';
        const restoreHex = normalizeHexColor(
          (state.appPrefs && state.appPrefs.manualAccent) ||
          localStorage.getItem('vivo_manual_accent') ||
          DEFAULT_ACCENT_COLOR
        );
        const res = await api('/api/app/wallpaper', 'DELETE');
        if (res.prefs) state.appPrefs = { ...(state.appPrefs || {}), ...res.prefs };
        if (wasWallpaperAccent) {
          setAccentColor(restoreHex, { fromWallpaper: false, persistSource: false });
        }
        applyWallpaperUi(state.appPrefs);
        showToast('已清除自定义背景壁纸');
      } catch (err) {
        showErrorToast('清除壁纸失败', err);
      }
    }

    async function useWallpaperAccent(specificHex = '') {
      const p = state.appPrefs || {};
      const file = String(p.wallpaperFile || localStorage.getItem('vivo_wp_file') || '').trim();
      if (!file) {
        showToast('请先选择一张自定义背景壁纸', '', null, 'warn', 4000);
        return;
      }
      try {
        const manualHex = captureManualAccentBeforeSourceSwitch();
        let chosen = specificHex ? normalizeHexColor(specificHex) : normalizeHexColor(p.wallpaperAccent || '');
        let palette = Array.isArray(p.wallpaperPalette) ? p.wallpaperPalette : [];
        if (!specificHex && (!p.wallpaperAccent || palette.length === 0)) {
          const extracted = await extractWallpaperPalette(`/api/app/wallpaper?v=${encodeURIComponent(file)}`);
          chosen = extracted.dominant;
          palette = extracted.palette;
          await updateAppPrefs({ wallpaperAccent: chosen, wallpaperPalette: palette, accentSource: 'wallpaper', manualAccent: manualHex });
        } else {
          await updateAppPrefs({ wallpaperAccent: chosen, accentSource: 'wallpaper', manualAccent: manualHex });
        }
        setAccentColor(chosen, { source: 'wallpaper', persistSource: false });
        applyWallpaperUi(state.appPrefs);
        showToast(`已从自定义背景取色: ${chosen.toUpperCase()}`, '', null, 'success', 3500);
      } catch (err) {
        showErrorToast('壁纸取色失败', err);
      }
    }

    async function useMusicCoverAccent() {
      try {
        const manualHex = captureManualAccentBeforeSourceSwitch();
        if (state.appPrefs) {
          state.appPrefs.accentSource = 'music';
          state.appPrefs.manualAccent = manualHex;
        }
        localStorage.setItem('vivo_accent_source', 'music');
        _manualAccentPendingHex = '';
        _manualAccentLockUntil = 0;
        await updateAppPrefs({ accentSource: 'music', manualAccent: manualHex });
        const res = typeof syncGlobalAccentFromMusicCover === 'function'
          ? syncGlobalAccentFromMusicCover()
          : { appliedFromCover: false, hex: manualHex };
        if (typeof applyMusicAccentColor === 'function') applyMusicAccentColor();
        if (res.appliedFromCover) {
          showToast(`已开启以音乐封面取色: ${res.hex.toUpperCase()}`, '', null, 'success', 3500);
        } else {
          showToast('已开启以音乐封面取色（当前未播放，播放音乐后自动随封面变色）', '', null, 'info', 4000);
        }
      } catch (err) {
        showErrorToast('开启音乐封面取色失败', err);
      }
    }

    async function fetchWindowsAccentColor() {
      try {
        if (window.vivoWin && typeof window.vivoWin.getWindowsAccentColor === 'function') {
          const raw = String(await window.vivoWin.getWindowsAccentColor() || '').trim();
          const m = raw.match(/^#?([0-9a-f]{6})/i);
          if (m) return `#${m[1].toLowerCase()}`;
        }
      } catch (_) {}
      try {
        const res = await api('/api/system/accent-color', 'GET');
        if (res && res.supported && res.color) {
          const m = String(res.color).trim().match(/^#?([0-9a-f]{6})/i);
          if (m) return `#${m[1].toLowerCase()}`;
        }
      } catch (_) {}
      return '';
    }

    async function refreshWindowsAccentColor({ silent = true } = {}) {
      const hex = await fetchWindowsAccentColor();
      if (!hex) return '';
      const curSource = (state.appPrefs && state.appPrefs.accentSource) || localStorage.getItem('vivo_accent_source') || 'manual';
      if (curSource === 'windows') {
        localStorage.setItem('vivo_accent_color', hex);
        localStorage.setItem('vivo_accent_source', 'windows');
        applyAccentColor(hex);
      } else if (!silent) {
        showToast(`当前 Windows 强调色: ${hex.toUpperCase()}`, '', null, 'info', 3000);
      }
      return hex;
    }

    async function useWindowsAccent() {
      try {
        const hex = await fetchWindowsAccentColor();
        if (!hex) {
          showToast('当前环境未能读取 Windows 系统强调色', '', null, 'warn', 4000);
          return;
        }
        const manualHex = captureManualAccentBeforeSourceSwitch();
        await updateAppPrefs({ accentSource: 'windows', manualAccent: manualHex });
        setAccentColor(hex, { source: 'windows', persistSource: false });
        showToast(`已切换为 Windows 系统强调色: ${hex.toUpperCase()}`, '', null, 'success', 3500);
      } catch (err) {
        showErrorToast('读取 Windows 系统强调色失败', err);
      }
    }

    const DEFAULT_FONT_STACK = '"Google Sans", "Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
    const FONT_PRESETS = Object.freeze([
      '',
      'Microsoft YaHei UI',
      'PingFang SC',
      'Noto Sans SC',
      'HarmonyOS Sans SC',
      'MiSans',
      'SimSun',
      'KaiTi',
      'FangSong',
    ]);

    function applyTypographyUi(prefs = null) {
      const p = prefs && typeof prefs === 'object' ? prefs : (state.appPrefs || {});
      const rawFamily = p.fontFamily !== undefined ? String(p.fontFamily || '') : String(localStorage.getItem('vivo_font_family') || '');
      const rawSize = p.fontSize !== undefined ? Number(p.fontSize) : Number(localStorage.getItem('vivo_font_size') || 14);
      const customFile = p.customFontFile !== undefined ? String(p.customFontFile || '') : String(localStorage.getItem('vivo_custom_font_file') || '');
      const customName = p.customFontName !== undefined ? String(p.customFontName || '') : String(localStorage.getItem('vivo_custom_font_name') || '');
      const customMime = p.customFontMime !== undefined ? String(p.customFontMime || '') : String(localStorage.getItem('vivo_custom_font_mime') || '');
      const fontSize = Math.max(12, Math.min(20, Math.round(Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 14)));
      const fontScale = Number((fontSize / 14).toFixed(4));
      const cleanFamily = rawFamily.replace(/[{};<>\\"\r\n]/g, '').trim();
      const effectiveFamily = (cleanFamily === 'custom' && !customFile) ? '' : cleanFamily;

      try {
        localStorage.setItem('vivo_font_family', effectiveFamily);
        localStorage.setItem('vivo_font_size', String(fontSize));
        localStorage.setItem('vivo_custom_font_file', customFile);
        localStorage.setItem('vivo_custom_font_name', customName);
        localStorage.setItem('vivo_custom_font_mime', customMime);
      } catch (_) {}

      let styleEl = document.getElementById('vivoCustomFontStyle');
      if (customFile) {
        const fontUrl = `/api/app/font?v=${encodeURIComponent(customFile)}`;
        const fmt = /woff2/i.test(customMime) || /\.woff2$/i.test(customFile) ? 'woff2'
          : /woff/i.test(customMime) || /\.woff$/i.test(customFile) ? 'woff'
          : /otf|opentype/i.test(customMime) || /\.otf$/i.test(customFile) ? 'opentype'
          : 'truetype';
        if (!styleEl) {
          styleEl = document.createElement('style');
          styleEl.id = 'vivoCustomFontStyle';
          document.head.appendChild(styleEl);
        }
        styleEl.textContent = `@font-face { font-family: "VivoConnectCustomFont"; src: url("${fontUrl}") format("${fmt}"); font-display: swap; }`;
      } else if (styleEl) {
        styleEl.textContent = '';
      }

      let stack = DEFAULT_FONT_STACK;
      if (effectiveFamily === 'custom' && customFile) {
        stack = `"VivoConnectCustomFont", ${DEFAULT_FONT_STACK}`;
      } else if (effectiveFamily) {
        stack = `"${effectiveFamily}", ${DEFAULT_FONT_STACK}`;
      }
      const root = document.documentElement;
      root.style.setProperty('--app-font-family', stack);
      root.style.setProperty('--app-font-size', `${fontSize}px`);
      root.style.setProperty('--app-font-scale', String(fontScale));
      if (fontSize === 14) {
        if (typeof root.removeAttribute === 'function') root.removeAttribute('data-font-scaled');
      } else if (typeof root.setAttribute === 'function') {
        root.setAttribute('data-font-scaled', '1');
      }

      const sel = document.getElementById('fontFamilySelect');
      const customOpt = document.getElementById('fontOptionCustom');
      const statusTag = document.getElementById('customFontStatusTag');
      const clearBtn = document.getElementById('btnClearCustomFont');
      const manualWrap = document.getElementById('manualFontFamilyWrap');
      const manualInput = document.getElementById('manualFontFamilyInput');
      if (customOpt) {
        customOpt.disabled = !customFile;
        customOpt.style.display = customFile ? '' : 'none';
        customOpt.textContent = customFile ? `已导入：${customName || '自定义字体'}` : '已导入字体';
      }
      if (statusTag) {
        if (customFile) {
          statusTag.style.display = '';
          statusTag.textContent = `已导入：${customName || '自定义字体'}`;
        } else {
          statusTag.style.display = 'none';
          statusTag.textContent = '';
        }
      }
      if (clearBtn) clearBtn.disabled = !customFile;
      if (sel) {
        if (effectiveFamily === 'custom' && customFile) {
          sel.value = 'custom';
          if (manualWrap) manualWrap.style.display = 'none';
        } else if (FONT_PRESETS.includes(effectiveFamily)) {
          sel.value = effectiveFamily;
          if (manualWrap) manualWrap.style.display = 'none';
        } else {
          sel.value = '__manual__';
          if (manualWrap) manualWrap.style.display = 'flex';
          if (manualInput && !manualInput.matches(':focus')) manualInput.value = effectiveFamily;
        }
      }

      const sizeEl = document.getElementById('fontSizeRange');
      const sizeVal = document.getElementById('fontSizeVal');
      if (sizeEl) sizeEl.value = String(fontSize);
      if (sizeVal) sizeVal.textContent = fontSize === 14 ? '14 px (默认)' : `${fontSize} px`;
      const resetBtn = document.getElementById('btnResetTypography');
      if (resetBtn) resetBtn.disabled = (effectiveFamily === '' && fontSize === 14);
    }

    function triggerFontPicker() {
      const inp = document.getElementById('fontFileInput');
      if (inp) inp.click();
    }

    async function handleFontSelected(input) {
      const file = input && input.files && input.files[0];
      if (!file) return;
      try {
        const res = await fetch('/api/app/font', {
          method: 'POST',
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'X-Font-Name': encodeURIComponent(file.name || 'custom-font.ttf'),
          },
          body: file,
        });
        const data = await res.json();
        if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
        if (data.prefs) applyAppPrefs(data.prefs);
        showToast(`已导入并应用字体：${(data.prefs && data.prefs.customFontName) || file.name}`, '', null, 'success');
      } catch (err) {
        showErrorToast('导入字体失败', err);
      } finally {
        input.value = '';
      }
    }

    async function onFontFamilySelectChange() {
      const sel = document.getElementById('fontFamilySelect');
      const manualWrap = document.getElementById('manualFontFamilyWrap');
      const manualInput = document.getElementById('manualFontFamilyInput');
      if (!sel) return;
      const val = sel.value;
      if (val === '__manual__') {
        if (manualWrap) manualWrap.style.display = 'flex';
        if (manualInput) manualInput.focus();
        return;
      }
      if (manualWrap) manualWrap.style.display = 'none';
      try {
        const res = await updateAppPrefs({ fontFamily: val });
        if (res && res.prefs) applyAppPrefs(res.prefs);
        showToast(val === '' ? '已恢复系统默认字体' : val === 'custom' ? '已切换为已导入字体' : `已切换字体：${val}`);
      } catch (err) {
        showErrorToast('切换字体失败', err);
      }
    }

    async function applyManualFontFamily() {
      const inp = document.getElementById('manualFontFamilyInput');
      const raw = String((inp && inp.value) || '').replace(/[{};<>\\"\r\n]/g, '').trim();
      if (!raw) {
        showToast('请输入有效的系统字体名称', '', null, 'warn', 3500);
        return;
      }
      try {
        const res = await updateAppPrefs({ fontFamily: raw });
        if (res && res.prefs) applyAppPrefs(res.prefs);
        showToast(`已应用系统字体：${raw}`);
      } catch (err) {
        showErrorToast('应用字体失败', err);
      }
    }

    function onFontSizeSliderInput() {
      const sizeEl = document.getElementById('fontSizeRange');
      const sizeVal = document.getElementById('fontSizeVal');
      const fontSize = Math.max(12, Math.min(20, Math.round(Number(sizeEl ? sizeEl.value : 14) || 14)));
      const fontScale = Number((fontSize / 14).toFixed(4));
      const root = document.documentElement;
      root.style.setProperty('--app-font-size', `${fontSize}px`);
      root.style.setProperty('--app-font-scale', String(fontScale));
      if (fontSize === 14) {
        if (typeof root.removeAttribute === 'function') root.removeAttribute('data-font-scaled');
      } else if (typeof root.setAttribute === 'function') {
        root.setAttribute('data-font-scaled', '1');
      }
      if (sizeVal) sizeVal.textContent = fontSize === 14 ? '14 px (默认)' : `${fontSize} px`;
      if (state.appPrefs) state.appPrefs.fontSize = fontSize;
      try { localStorage.setItem('vivo_font_size', String(fontSize)); } catch (_) {}
      const resetBtn = document.getElementById('btnResetTypography');
      if (resetBtn) {
        const fam = (state.appPrefs && state.appPrefs.fontFamily) || '';
        resetBtn.disabled = (fam === '' && fontSize === 14);
      }
    }

    async function commitFontSizeSlider() {
      onFontSizeSliderInput();
      const fontSize = Number(document.getElementById('fontSizeRange')?.value ?? 14);
      try {
        await updateAppPrefs({ fontSize });
      } catch (err) {
        showErrorToast('保存字号失败', err);
      }
    }

    async function clearCustomFont() {
      try {
        const res = await api('/api/app/font', 'DELETE');
        if (res && res.prefs) applyAppPrefs(res.prefs);
        showToast('已移除导入的字体');
      } catch (err) {
        showErrorToast('移除字体失败', err);
      }
    }

    async function resetTypography() {
      try {
        const res = await updateAppPrefs({ fontFamily: '', fontSize: 14 });
        if (res && res.prefs) applyAppPrefs(res.prefs);
        showToast('已恢复默认字体与字号 (14 px)', '', null, 'success');
      } catch (err) {
        showErrorToast('恢复默认失败', err);
      }
    }

    const DEFAULT_NOTE_FONT_SIZE = 15;
    const MIN_NOTE_FONT_SIZE = 12;
    const MAX_NOTE_FONT_SIZE = 28;

    function getEffectiveNoteFontSize() {
      const raw = (state.appPrefs && state.appPrefs.noteFontSize !== undefined)
        ? Number(state.appPrefs.noteFontSize)
        : Number(localStorage.getItem('vivo_note_font_size') || DEFAULT_NOTE_FONT_SIZE);
      return Math.max(MIN_NOTE_FONT_SIZE, Math.min(MAX_NOTE_FONT_SIZE, Math.round(Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_NOTE_FONT_SIZE)));
    }

    function applyNotePrefsUi(prefs = null) {
      const p = prefs && typeof prefs === 'object' ? prefs : (state.appPrefs || {});
      const rawSize = p.noteFontSize !== undefined
        ? Number(p.noteFontSize)
        : Number(localStorage.getItem('vivo_note_font_size') || DEFAULT_NOTE_FONT_SIZE);
      const noteFontSize = Math.max(MIN_NOTE_FONT_SIZE, Math.min(MAX_NOTE_FONT_SIZE, Math.round(Number.isFinite(rawSize) && rawSize > 0 ? rawSize : DEFAULT_NOTE_FONT_SIZE)));
      const rawSortBy = p.noteSortBy !== undefined ? p.noteSortBy : localStorage.getItem('vivo_note_sort_by');
      const noteSortBy = rawSortBy === 'create' ? 'create' : 'update';
      const rawSortOrder = p.noteSortOrder !== undefined ? p.noteSortOrder : localStorage.getItem('vivo_note_sort_order');
      const noteSortOrder = rawSortOrder === 'asc' ? 'asc' : 'desc';

      try {
        localStorage.setItem('vivo_note_font_size', String(noteFontSize));
        localStorage.setItem('vivo_note_sort_by', noteSortBy);
        localStorage.setItem('vivo_note_sort_order', noteSortOrder);
      } catch (_) {}

      const root = document.documentElement;
      if (root && root.style) {
        root.style.setProperty('--note-font-size', `${noteFontSize}px`);
      }

      if (state.notes) {
        state.notes.sortBy = noteSortBy;
        state.notes.sortOrder = noteSortOrder;
      }

      const rangeEl = document.getElementById('noteFontSizeRange');
      const valEl = document.getElementById('noteFontSizeVal');
      const resetBtn = document.getElementById('btnResetNoteFontSize');
      const hintBtn = document.getElementById('btnNoteFontSizeHint');
      if (rangeEl) rangeEl.value = String(noteFontSize);
      if (valEl) valEl.textContent = noteFontSize === DEFAULT_NOTE_FONT_SIZE ? `${noteFontSize} px (默认)` : `${noteFontSize} px`;
      if (resetBtn) resetBtn.disabled = (noteFontSize === DEFAULT_NOTE_FONT_SIZE);
      if (hintBtn) hintBtn.textContent = `默认字号 ${noteFontSize}px`;

      const noteSortSel = document.getElementById('noteSortSelect');
      const settingsSortSel = document.getElementById('settingsNoteSortBySelect');
      const orderBtn = document.getElementById('btnNoteSortOrder');
      const descBtn = document.getElementById('settingsNoteSortDesc');
      const ascBtn = document.getElementById('settingsNoteSortAsc');
      if (noteSortSel) noteSortSel.value = noteSortBy;
      if (settingsSortSel) settingsSortSel.value = noteSortBy;
      if (orderBtn) {
        orderBtn.textContent = noteSortOrder === 'asc' ? '↑ 最早' : '↓ 最新';
        orderBtn.title = noteSortOrder === 'asc' ? '当前升序（最早优先），点击切换为降序' : '当前降序（最新优先），点击切换为升序';
      }
      if (descBtn) descBtn.classList.toggle('active', noteSortOrder !== 'asc');
      if (ascBtn) ascBtn.classList.toggle('active', noteSortOrder === 'asc');
    }

    function onNoteFontSizeSliderInput() {
      const rangeEl = document.getElementById('noteFontSizeRange');
      const valEl = document.getElementById('noteFontSizeVal');
      const resetBtn = document.getElementById('btnResetNoteFontSize');
      const hintBtn = document.getElementById('btnNoteFontSizeHint');
      const noteFontSize = Math.max(MIN_NOTE_FONT_SIZE, Math.min(MAX_NOTE_FONT_SIZE, Math.round(Number(rangeEl ? rangeEl.value : DEFAULT_NOTE_FONT_SIZE) || DEFAULT_NOTE_FONT_SIZE)));
      document.documentElement.style.setProperty('--note-font-size', `${noteFontSize}px`);
      if (valEl) valEl.textContent = noteFontSize === DEFAULT_NOTE_FONT_SIZE ? `${noteFontSize} px (默认)` : `${noteFontSize} px`;
      if (resetBtn) resetBtn.disabled = (noteFontSize === DEFAULT_NOTE_FONT_SIZE);
      if (hintBtn) hintBtn.textContent = `默认字号 ${noteFontSize}px`;
      if (state.appPrefs) state.appPrefs.noteFontSize = noteFontSize;
      try { localStorage.setItem('vivo_note_font_size', String(noteFontSize)); } catch (_) {}
      if (typeof updateSettingsCategorySummaries === 'function') updateSettingsCategorySummaries();
    }

    async function commitNoteFontSizeSlider() {
      onNoteFontSizeSliderInput();
      const noteFontSize = Number(document.getElementById('noteFontSizeRange')?.value ?? DEFAULT_NOTE_FONT_SIZE);
      try {
        const res = await updateAppPrefs({ noteFontSize });
        if (res && res.prefs) applyAppPrefs(res.prefs);
      } catch (err) {
        showErrorToast('保存笔记默认字号失败', err);
      }
    }

    async function resetNoteFontSize() {
      try {
        const res = await updateAppPrefs({ noteFontSize: DEFAULT_NOTE_FONT_SIZE });
        if (res && res.prefs) applyAppPrefs(res.prefs);
        showToast(`已恢复笔记默认字号 (${DEFAULT_NOTE_FONT_SIZE} px)`, '', null, 'success');
      } catch (err) {
        showErrorToast('恢复笔记默认字号失败', err);
      }
    }

    async function setNoteSortBy(sortBy) {
      const next = sortBy === 'create' ? 'create' : 'update';
      if (state.notes) state.notes.sortBy = next;
      if (state.appPrefs) state.appPrefs.noteSortBy = next;
      applyNotePrefsUi({ ...(state.appPrefs || {}), noteSortBy: next });
      if (typeof renderNotesList === 'function') renderNotesList();
      if (typeof updateSettingsCategorySummaries === 'function') updateSettingsCategorySummaries();
      try {
        await updateAppPrefs({ noteSortBy: next });
      } catch (err) {
        showErrorToast('保存笔记排序方式失败', err);
      }
    }

    async function setNoteSortOrder(sortOrder) {
      const next = sortOrder === 'asc' ? 'asc' : 'desc';
      if (state.notes) state.notes.sortOrder = next;
      if (state.appPrefs) state.appPrefs.noteSortOrder = next;
      applyNotePrefsUi({ ...(state.appPrefs || {}), noteSortOrder: next });
      if (typeof renderNotesList === 'function') renderNotesList();
      if (typeof updateSettingsCategorySummaries === 'function') updateSettingsCategorySummaries();
      try {
        await updateAppPrefs({ noteSortOrder: next });
      } catch (err) {
        showErrorToast('保存笔记排序顺序失败', err);
      }
    }

    function toggleNoteSortOrder() {
      const cur = (state.notes && state.notes.sortOrder) || (state.appPrefs && state.appPrefs.noteSortOrder) || 'desc';
      return setNoteSortOrder(cur === 'asc' ? 'desc' : 'asc');
    }

    function applyTheme(t) {
      document.documentElement.setAttribute('data-theme', t);
      const d = document.getElementById('themeDark'), l = document.getElementById('themeLight');
      if (d) d.classList.toggle('active', t === 'dark');
      if (l) l.classList.toggle('active', t === 'light');
      const curSource = (state.appPrefs && state.appPrefs.accentSource) || localStorage.getItem('vivo_accent_source') || 'manual';
      if (curSource === 'music' && typeof window !== 'undefined' && window.__miReady && typeof syncGlobalAccentFromMusicCover === 'function') {
        syncGlobalAccentFromMusicCover(t);
        if (typeof applyMusicAccentColor === 'function') applyMusicAccentColor();
      } else {
        applyAccentColor(localStorage.getItem('vivo_accent_color') || DEFAULT_ACCENT_COLOR, t);
      }
      if (typeof applyWallpaperAlphaVars === 'function') {
        applyWallpaperAlphaVars(
          (state.appPrefs && state.appPrefs.wallpaperOpacity !== undefined)
            ? state.appPrefs.wallpaperOpacity
            : (localStorage.getItem('vivo_wp_opacity') ?? 50),
          t
        );
      }
      if (typeof syncCloudWebviewTheme === 'function') {
        syncCloudWebviewTheme(t);
      }
      if (typeof updateSettingsCategorySummaries === 'function') updateSettingsCategorySummaries();
    }
    function setTheme(t) { localStorage.setItem('vivo_theme', t); applyTheme(t); }

    var DEFAULT_SIDEBAR_VISIBLE = {
      devices: true,
      notes: true,
      docs: true,
      album: true,
      calendar: true,
      recorder: true,
      connect: true,
      relay: true,
      camera: true,
      earbuds: true,
      stylus: true,
      logs: false,
      clouddisk: true,
      findphone: true,
      remotepc: true,
      extras: true,
    };

    function getEffectiveSidebarVisible() {
      const base = { ...DEFAULT_SIDEBAR_VISIBLE };
      if (state.appPrefs && state.appPrefs.sidebarVisible && typeof state.appPrefs.sidebarVisible === 'object') {
        Object.keys(DEFAULT_SIDEBAR_VISIBLE).forEach((k) => {
          if (state.appPrefs.sidebarVisible[k] !== undefined) {
            base[k] = Boolean(state.appPrefs.sidebarVisible[k]);
          }
        });
      } else {
        try {
          const raw = localStorage.getItem('vivo_sidebar_visible');
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
              Object.keys(DEFAULT_SIDEBAR_VISIBLE).forEach((k) => {
                if (parsed[k] !== undefined) base[k] = Boolean(parsed[k]);
              });
            }
          }
        } catch (_) {}
        if (localStorage.getItem('vivo_show_logs') === '1') {
          base.logs = true;
        }
      }
      return base;
    }

    var _sidebarGroupPrevState = {};
    const SIDEBAR_GROUP_DEFS = {
      devices: ['devices'],
      apps: ['notes', 'docs', 'album', 'calendar', 'recorder'],
      tools: ['connect', 'relay', 'camera', 'earbuds', 'stylus', 'logs'],
      cloud: ['clouddisk', 'findphone', 'remotepc'],
      other: ['extras'],
    };

    function applySidebarVisibility() {
      const vis = getEffectiveSidebarVisible();
      const remoteInstalled = Boolean(state.remotePc && (state.remotePc.dependsAvailable || state.remotePc.installed));
      document.querySelectorAll('[data-sidebar-key]').forEach((el) => {
        const key = el.getAttribute('data-sidebar-key');
        if (!key) return;
        let show = vis[key] !== false;
        if (key === 'remotepc') show = show && remoteInstalled;
        el.style.display = show ? '' : 'none';
      });
      const navLogs = document.getElementById('navLogsBtn');
      if (navLogs) navLogs.style.display = vis.logs ? '' : 'none';
      const remoteHint = document.getElementById('sidebarRemotePcHint');
      const remoteToggle = document.getElementById('sidebarToggleRemotePc');
      if (remoteHint) remoteHint.textContent = remoteInstalled ? '（已检测）' : '（未检测到安装）';
      if (remoteToggle) remoteToggle.disabled = !remoteInstalled;

      document.querySelectorAll('[data-sidebar-toggle]').forEach((inp) => {
        const key = inp.getAttribute('data-sidebar-toggle');
        if (key && inp.type === 'checkbox') {
          inp.checked = vis[key] !== false;
        }
      });

      Object.entries(SIDEBAR_GROUP_DEFS).forEach(([group, keys]) => {
        const anyVisible = keys.some((k) => {
          if (k === 'remotepc') return remoteInstalled && vis[k] !== false;
          return vis[k] !== false;
        });
        const label = document.querySelector(`[data-sidebar-group="${group}"]`);
        if (label) label.style.display = anyVisible ? '' : 'none';
        const wrap = document.querySelector(`[data-sidebar-group-wrap="${group}"]`);
        if (wrap) wrap.style.display = anyVisible ? '' : 'none';
        const grpToggle = document.querySelector(`input[data-sidebar-group-toggle="${group}"]`);
        if (grpToggle) grpToggle.checked = anyVisible;
        const grpCard = document.querySelector(`.sidebar-cust-group[data-cust-group="${group}"]`);
        if (grpCard && grpCard.classList) grpCard.classList.toggle('is-group-hidden', !anyVisible);
      });
      if (typeof applySidebarOrder === 'function') applySidebarOrder();

      const summary = document.getElementById('sidebarCustomizeSummary');
      if (summary) {
        const keys = Object.keys(DEFAULT_SIDEBAR_VISIBLE);
        const shown = keys.filter((k) => (k === 'remotepc' ? remoteInstalled && vis[k] !== false : vis[k] !== false)).length;
        const total = remoteInstalled ? keys.length : keys.length - 1;
        summary.textContent = `显示 ${shown} / ${total}`;
      }

      if (!vis.logs && currentPage === 'logs' && typeof navTo === 'function') {
        navTo('settings');
      }
      if (currentPage === 'cloud-service' && !vis[activeCloudService] && typeof navTo === 'function') {
        navTo('home');
      } else if (vis[currentPage] === false && typeof navTo === 'function') {
        navTo('home');
      }
      if (typeof updateDrawerScrollHints === 'function') updateDrawerScrollHints();
    }

    async function persistSidebarVisible(nextVis) {
      const merged = { ...DEFAULT_SIDEBAR_VISIBLE, ...(nextVis || {}) };
      if (!state.appPrefs) state.appPrefs = {};
      state.appPrefs.sidebarVisible = merged;
      localStorage.setItem('vivo_sidebar_visible', JSON.stringify(merged));
      localStorage.setItem('vivo_show_logs', merged.logs ? '1' : '0');
      applySidebarVisibility();
      try {
        const res = await api('/api/app/prefs', 'POST', { sidebarVisible: merged });
        if (res && res.prefs) applyAppPrefs(res.prefs);
      } catch (err) {
        showErrorToast('保存侧边栏设置失败', err);
      }
    }

    function toggleSidebarItem(key, on) {
      const vis = getEffectiveSidebarVisible();
      vis[key] = Boolean(on);
      persistSidebarVisible(vis);
    }

    function toggleSidebarGroup(group, on) {
      const keys = SIDEBAR_GROUP_DEFS[group];
      if (!Array.isArray(keys) || !keys.length) return;
      const vis = getEffectiveSidebarVisible();
      if (!on) {
        const hasAnyOn = keys.some((k) => vis[k] !== false);
        if (hasAnyOn) {
          const snap = {};
          keys.forEach((k) => { snap[k] = vis[k] !== false; });
          _sidebarGroupPrevState[group] = snap;
        }
        keys.forEach((k) => { vis[k] = false; });
      } else {
        const prev = _sidebarGroupPrevState[group];
        if (prev && keys.some((k) => prev[k])) {
          keys.forEach((k) => { vis[k] = Boolean(prev[k]); });
        } else {
          const anyDefaultOn = keys.some((k) => DEFAULT_SIDEBAR_VISIBLE[k] !== false);
          keys.forEach((k) => { vis[k] = anyDefaultOn ? (DEFAULT_SIDEBAR_VISIBLE[k] !== false) : true; });
        }
      }
      persistSidebarVisible(vis);
    }

    const SIDEBAR_ORDER_VERSION = 2;
    var DEFAULT_SIDEBAR_ORDER = {
      groups: ['devices', 'apps', 'tools', 'cloud', 'other'],
      items: {
        devices: ['devices'],
        apps: ['notes', 'docs', 'album', 'calendar', 'recorder'],
        tools: ['connect', 'relay', 'camera', 'earbuds', 'stylus', 'logs'],
        cloud: ['clouddisk', 'findphone', 'remotepc'],
        other: ['extras'],
      },
    };
    var _sidebarDnDBound = false;
    var _sidebarDragState = { kind: '', key: '', parent: '' };

    function _placeStylusWithEarbudsClient(toolsList) {
      const withoutStylus = toolsList.filter((k) => k !== 'stylus');
      const earbudsIdx = withoutStylus.indexOf('earbuds');
      if (earbudsIdx >= 0) {
        withoutStylus.splice(earbudsIdx + 1, 0, 'stylus');
        return withoutStylus;
      }
      const logsIdx = withoutStylus.indexOf('logs');
      if (logsIdx >= 0) {
        withoutStylus.splice(logsIdx, 0, 'stylus');
        return withoutStylus;
      }
      withoutStylus.push('stylus');
      return withoutStylus;
    }

    function _normalizeOrderListClient(input, defaults) {
      const valid = new Set(defaults);
      const out = [];
      if (Array.isArray(input)) {
        input.forEach((k) => {
          if (typeof k === 'string' && valid.has(k) && !out.includes(k)) out.push(k);
        });
      }
      defaults.forEach((k) => {
        if (!out.includes(k)) out.push(k);
      });
      return out;
    }

    function normalizeSidebarOrderClient(raw, opts) {
      const migrateLegacyStylus = Boolean(opts && opts.migrateLegacyStylus);
      const src = raw && typeof raw === 'object' ? raw : {};
      const srcItems = src.items && typeof src.items === 'object' ? src.items : {};
      const groups = _normalizeOrderListClient(src.groups, DEFAULT_SIDEBAR_ORDER.groups);
      const items = {};
      DEFAULT_SIDEBAR_ORDER.groups.forEach((g) => {
        if (g === 'tools') {
          const hadExplicitStylus = Array.isArray(srcItems.tools) && srcItems.tools.includes('stylus');
          let tools = _normalizeOrderListClient(srcItems.tools, DEFAULT_SIDEBAR_ORDER.items.tools);
          if (
            !hadExplicitStylus
            || (migrateLegacyStylus && tools.length >= 2 && tools[tools.length - 1] === 'stylus' && tools[tools.length - 2] === 'logs')
          ) {
            tools = _placeStylusWithEarbudsClient(tools);
          }
          items.tools = tools;
        } else {
          items[g] = _normalizeOrderListClient(srcItems[g], DEFAULT_SIDEBAR_ORDER.items[g]);
        }
      });
      return { groups, items };
    }

    function getEffectiveSidebarOrder() {
      if (state.appPrefs && state.appPrefs.sidebarOrder && typeof state.appPrefs.sidebarOrder === 'object') {
        return normalizeSidebarOrderClient(state.appPrefs.sidebarOrder);
      }
      try {
        const raw = localStorage.getItem('vivo_sidebar_order');
        if (raw) {
          const lsVer = Number(localStorage.getItem('vivo_sidebar_order_v') || '0');
          const migrated = normalizeSidebarOrderClient(JSON.parse(raw), {
            migrateLegacyStylus: lsVer < SIDEBAR_ORDER_VERSION,
          });
          if (lsVer < SIDEBAR_ORDER_VERSION) {
            localStorage.setItem('vivo_sidebar_order', JSON.stringify(migrated));
            localStorage.setItem('vivo_sidebar_order_v', String(SIDEBAR_ORDER_VERSION));
          }
          return migrated;
        }
      } catch (_) {}
      return normalizeSidebarOrderClient(DEFAULT_SIDEBAR_ORDER);
    }

    function _syncChildOrder(parent, desiredNodes) {
      if (!parent || typeof parent.appendChild !== 'function' || !Array.isArray(desiredNodes)) return;
      const nodes = desiredNodes.filter((n) => n && n.parentNode === parent);
      if (nodes.length <= 1) return;
      const desiredSet = new Set(nodes);
      const current = Array.from(parent.children || []).filter((c) => desiredSet.has(c));
      if (current.length === nodes.length && current.every((c, i) => c === nodes[i])) {
        return;
      }
      nodes.forEach((n) => parent.appendChild(n));
    }

    function applySidebarOrder() {
      const order = getEffectiveSidebarOrder();
      const drawerScroll = document.querySelector('.drawer-scroll');
      if (drawerScroll && typeof drawerScroll.appendChild === 'function') {
        const wraps = order.groups
          .map((g) => drawerScroll.querySelector(`[data-sidebar-group-wrap="${g}"]`))
          .filter(Boolean);
        _syncChildOrder(drawerScroll, wraps);
      }
      order.groups.forEach((g) => {
        const container = document.querySelector(`[data-sidebar-group-items="${g}"]`);
        if (container && typeof container.appendChild === 'function') {
          const items = [];
          (order.items[g] || []).forEach((k) => {
            container.querySelectorAll(`[data-sidebar-key="${k}"]`).forEach((el) => items.push(el));
          });
          _syncChildOrder(container, items);
        }
      });

      const custGroups = document.getElementById('sidebarCustomizeGroups');
      if (custGroups && typeof custGroups.appendChild === 'function') {
        const grps = order.groups
          .map((g) => custGroups.querySelector(`.sidebar-cust-group[data-cust-group="${g}"]`))
          .filter(Boolean);
        _syncChildOrder(custGroups, grps);
      }
      order.groups.forEach((g) => {
        const custItems = document.querySelector(`[data-cust-group-items="${g}"]`);
        if (custItems && typeof custItems.appendChild === 'function') {
          const rows = (order.items[g] || [])
            .map((k) => custItems.querySelector(`.sidebar-cust-row[data-cust-item="${k}"]`))
            .filter(Boolean);
          _syncChildOrder(custItems, rows);
        }
      });
      if (typeof updateDrawerScrollHints === 'function') updateDrawerScrollHints();
    }

    var _drawerScrollHintsBound = false;

    function updateDrawerScrollHints() {
      const el = document.querySelector('.drawer-scroll');
      const upBtn = document.getElementById('drawerScrollHintUp');
      const downBtn = document.getElementById('drawerScrollHintDown');
      if (!el) return;
      const canUp = el.scrollTop > 4;
      const canDown = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
      el.classList.toggle('has-scroll-top', canUp);
      el.classList.toggle('has-scroll-bottom', canDown);
      if (upBtn) upBtn.classList.toggle('show', canUp);
      if (downBtn) downBtn.classList.toggle('show', canDown);
    }

    function scrollDrawerBy(deltaY) {
      const el = document.querySelector('.drawer-scroll');
      if (!el) return;
      if (typeof el.scrollBy === 'function') {
        el.scrollBy({ top: deltaY, behavior: 'smooth' });
      } else {
        el.scrollTop += deltaY;
      }
    }

    function initDrawerScrollHints() {
      if (_drawerScrollHintsBound) {
        updateDrawerScrollHints();
        return;
      }
      const el = document.querySelector('.drawer-scroll');
      if (!el) return;
      _drawerScrollHintsBound = true;
      el.addEventListener('scroll', updateDrawerScrollHints, { passive: true });
      if (typeof ResizeObserver === 'function') {
        const ro = new ResizeObserver(() => updateDrawerScrollHints());
        ro.observe(el);
      }
      if (typeof MutationObserver === 'function') {
        const mo = new MutationObserver(() => updateDrawerScrollHints());
        mo.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
      }
      if (typeof window.addEventListener === 'function') {
        window.addEventListener('resize', updateDrawerScrollHints);
      }
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(updateDrawerScrollHints);
      } else {
        updateDrawerScrollHints();
      }
    }
    initDrawerScrollHints();

    async function persistSidebarOrder(nextOrder) {
      const norm = normalizeSidebarOrderClient(nextOrder);
      if (!state.appPrefs) state.appPrefs = {};
      state.appPrefs.sidebarOrder = norm;
      try {
        localStorage.setItem('vivo_sidebar_order', JSON.stringify(norm));
        localStorage.setItem('vivo_sidebar_order_v', String(SIDEBAR_ORDER_VERSION));
      } catch (_) {}
      applySidebarOrder();
      try {
        const res = await api('/api/app/prefs', 'POST', { sidebarOrder: norm });
        if (res && res.prefs) applyAppPrefs(res.prefs);
      } catch (err) {
        showErrorToast('保存侧边栏顺序失败', err);
      }
    }

    function clearSidebarDragClasses() {
      document.querySelectorAll('#sidebarCustomizeGroups .dragging, #sidebarCustomizeGroups .drag-over-top, #sidebarCustomizeGroups .drag-over-bottom').forEach((el) => {
        el.classList.remove('dragging', 'drag-over-top', 'drag-over-bottom');
      });
    }

    function initSidebarCustomizeDnD() {
      if (_sidebarDnDBound) return;
      const root = document.getElementById('sidebarCustomizeGroups');
      if (!root || typeof root.querySelectorAll !== 'function') return;
      _sidebarDnDBound = true;

      root.querySelectorAll('.sidebar-cust-row[draggable="true"]').forEach((row) => {
        row.addEventListener('dragstart', (ev) => {
          if (ev.target && ev.target.closest && ev.target.closest('.switch, input')) {
            ev.preventDefault();
            return;
          }
          ev.stopPropagation();
          const key = row.getAttribute('data-cust-item') || '';
          const parent = row.getAttribute('data-cust-parent') || '';
          if (!key || !parent) return;
          _sidebarDragState = { kind: 'item', key, parent };
          row.classList.add('dragging');
          if (ev.dataTransfer) {
            ev.dataTransfer.effectAllowed = 'move';
            try { ev.dataTransfer.setData('text/plain', `item:${parent}:${key}`); } catch (_) {}
          }
        });
        row.addEventListener('dragover', (ev) => {
          if (_sidebarDragState.kind !== 'item') return;
          const targetKey = row.getAttribute('data-cust-item') || '';
          const targetParent = row.getAttribute('data-cust-parent') || '';
          if (targetParent !== _sidebarDragState.parent || targetKey === _sidebarDragState.key) return;
          ev.preventDefault();
          ev.stopPropagation();
          const rect = row.getBoundingClientRect();
          const after = ev.clientY > rect.top + rect.height / 2;
          row.classList.toggle('drag-over-top', !after);
          row.classList.toggle('drag-over-bottom', after);
          if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
        });
        row.addEventListener('dragleave', () => {
          row.classList.remove('drag-over-top', 'drag-over-bottom');
        });
        row.addEventListener('drop', (ev) => {
          if (_sidebarDragState.kind !== 'item') return;
          const targetKey = row.getAttribute('data-cust-item') || '';
          const targetParent = row.getAttribute('data-cust-parent') || '';
          if (targetParent !== _sidebarDragState.parent || targetKey === _sidebarDragState.key) return;
          ev.preventDefault();
          ev.stopPropagation();
          const rect = row.getBoundingClientRect();
          const after = ev.clientY > rect.top + rect.height / 2;
          const order = getEffectiveSidebarOrder();
          const list = (order.items[targetParent] || []).filter((k) => k !== _sidebarDragState.key);
          const idx = list.indexOf(targetKey);
          if (idx >= 0) {
            list.splice(after ? idx + 1 : idx, 0, _sidebarDragState.key);
            order.items[targetParent] = list;
            persistSidebarOrder(order);
          }
          _sidebarDragState = { kind: '', key: '', parent: '' };
          clearSidebarDragClasses();
        });
        row.addEventListener('dragend', () => {
          _sidebarDragState = { kind: '', key: '', parent: '' };
          clearSidebarDragClasses();
        });
      });

      root.querySelectorAll('.sidebar-cust-group[draggable="true"]').forEach((grp) => {
        grp.addEventListener('dragstart', (ev) => {
          if (ev.target && ev.target.closest && ev.target.closest('.sidebar-cust-row, .switch, input')) {
            if (!_sidebarDragState.kind) ev.preventDefault();
            return;
          }
          const groupKey = grp.getAttribute('data-cust-group') || '';
          if (!groupKey) return;
          _sidebarDragState = { kind: 'group', key: groupKey, parent: '' };
          grp.classList.add('dragging');
          if (ev.dataTransfer) {
            ev.dataTransfer.effectAllowed = 'move';
            try { ev.dataTransfer.setData('text/plain', `group:${groupKey}`); } catch (_) {}
          }
        });
        grp.addEventListener('dragover', (ev) => {
          if (_sidebarDragState.kind !== 'group') return;
          const targetGroup = grp.getAttribute('data-cust-group') || '';
          if (!targetGroup || targetGroup === _sidebarDragState.key) return;
          ev.preventDefault();
          const rect = grp.getBoundingClientRect();
          const after = ev.clientY > rect.top + rect.height / 2;
          grp.classList.toggle('drag-over-top', !after);
          grp.classList.toggle('drag-over-bottom', after);
          if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
        });
        grp.addEventListener('dragleave', () => {
          grp.classList.remove('drag-over-top', 'drag-over-bottom');
        });
        grp.addEventListener('drop', (ev) => {
          if (_sidebarDragState.kind !== 'group') return;
          const targetGroup = grp.getAttribute('data-cust-group') || '';
          if (!targetGroup || targetGroup === _sidebarDragState.key) return;
          ev.preventDefault();
          const rect = grp.getBoundingClientRect();
          const after = ev.clientY > rect.top + rect.height / 2;
          const order = getEffectiveSidebarOrder();
          const list = order.groups.filter((g) => g !== _sidebarDragState.key);
          const idx = list.indexOf(targetGroup);
          if (idx >= 0) {
            list.splice(after ? idx + 1 : idx, 0, _sidebarDragState.key);
            order.groups = list;
            persistSidebarOrder(order);
          }
          _sidebarDragState = { kind: '', key: '', parent: '' };
          clearSidebarDragClasses();
        });
        grp.addEventListener('dragend', () => {
          _sidebarDragState = { kind: '', key: '', parent: '' };
          clearSidebarDragClasses();
        });
      });
    }

    async function resetSidebarVisibility() {
      const defVis = { ...DEFAULT_SIDEBAR_VISIBLE };
      const defOrder = normalizeSidebarOrderClient(DEFAULT_SIDEBAR_ORDER);
      if (!state.appPrefs) state.appPrefs = {};
      state.appPrefs.sidebarVisible = defVis;
      state.appPrefs.sidebarOrder = defOrder;
      localStorage.setItem('vivo_sidebar_visible', JSON.stringify(defVis));
      localStorage.setItem('vivo_show_logs', defVis.logs ? '1' : '0');
      try {
        localStorage.setItem('vivo_sidebar_order', JSON.stringify(defOrder));
        localStorage.setItem('vivo_sidebar_order_v', String(SIDEBAR_ORDER_VERSION));
      } catch (_) {}
      applySidebarVisibility();
      try {
        const res = await api('/api/app/prefs', 'POST', { sidebarVisible: defVis, sidebarOrder: defOrder });
        if (res && res.prefs) applyAppPrefs(res.prefs);
      } catch (err) {
        showErrorToast('恢复默认设置失败', err);
      }
      showToast('已恢复默认侧边栏显示与顺序', '', null, 'success');
    }

    function _resolveModalEl(target) {
      return typeof target === 'string' ? document.getElementById(target) : target;
    }
    function openModalEl(target) {
      const el = _resolveModalEl(target);
      if (!el || !el.classList) return;
      if (el._modalCloseTimer) {
        clearTimeout(el._modalCloseTimer);
        el._modalCloseTimer = null;
      }
      el.classList.remove('closing');
      el.classList.add('open');
    }
    function closeModalEl(target, { onClosed = null } = {}) {
      const el = _resolveModalEl(target);
      if (!el || !el.classList) {
        if (typeof onClosed === 'function') onClosed();
        return;
      }
      if (el._modalCloseTimer) {
        clearTimeout(el._modalCloseTimer);
        el._modalCloseTimer = null;
      }
      const wasOpen = el.classList.contains('open');
      el.classList.remove('open');
      const reduced = isMotionReduced();
      if (!wasOpen || reduced || typeof window.requestAnimationFrame !== 'function') {
        el.classList.remove('closing');
        if (typeof onClosed === 'function') onClosed();
        return;
      }
      el.classList.add('closing');
      el._modalCloseTimer = setTimeout(() => {
        el._modalCloseTimer = null;
        el.classList.remove('closing');
        if (typeof onClosed === 'function') onClosed();
      }, 185);
    }

    function openSidebarCustomizeModal() {
      initSidebarCustomizeDnD();
      applySidebarVisibility();
      openModalEl('sidebarCustomizeModal');
    }

    function closeSidebarCustomizeModal() {
      closeModalEl('sidebarCustomizeModal');
    }

    function isShowLogsEnabled() {
      const vis = getEffectiveSidebarVisible();
      return Boolean(vis.logs);
    }
    function applyLogsVisibility() {
      applySidebarVisibility();
    }
    function setShowLogs(on) {
      localStorage.setItem('vivo_show_logs', on ? '1' : '0');
      toggleSidebarItem('logs', Boolean(on));
    }

    let _rcPwdVisible = false;
    let _rcPendingVerifyType = null;
    function applyRemotePcStatus(info) {
      if (info && typeof info === 'object') {
        state.remotePc = {
          ...(state.remotePc || {}),
          ...info,
          installed: Boolean(info.dependsAvailable || info.installed),
          dependsAvailable: Boolean(info.dependsAvailable),
          legacyExeInstalled: Boolean(info.legacyExeInstalled),
          exePath: String(info.exePath || ''),
          source: String(info.source || 'unknown'),
        };
      }
      applySidebarVisibility();
      if (typeof renderRemotePcPage === 'function') renderRemotePcPage();
    }

    function renderRemotePcPage() {
      const rc = state.remotePc || {};
      const dot = document.getElementById('navRemotePcDot');
      if (dot) {
        if (rc.readyState === 'controlled') {
          dot.className = 'nav-dot on';
          dot.style.background = 'var(--md-primary)';
          dot.style.display = '';
        } else if (rc.readyState === 'ready') {
          dot.className = 'nav-dot on';
          dot.style.background = 'var(--md-ok, #6dd58c)';
          dot.style.display = '';
        } else if (rc.readyState === 'connecting' || rc.starting) {
          dot.className = 'nav-dot on';
          dot.style.background = 'var(--md-warn, #f7c948)';
          dot.style.display = '';
        } else {
          dot.className = 'nav-dot';
          dot.style.background = '';
          dot.style.display = 'none';
        }
      }

      const badge = document.getElementById('rcStateBadge');
      const toggleBtn = document.getElementById('rcToggleServiceBtn');
      const legacyBtn = document.getElementById('rcLaunchLegacyBtn');
      const missCard = document.getElementById('rcMissingDependsCard');
      const mainGrid = document.getElementById('rcMainContent');
      const ctrlBanner = document.getElementById('rcControlledBanner');
      const ctrlText = document.getElementById('rcControlledText');
      const ctrlMeta = document.getElementById('rcControlledMeta');
      const errBanner = document.getElementById('rcErrorBanner');
      const errText = document.getElementById('rcErrorText');

      const stateLabels = {
        stopped: '未启动',
        connecting: '连接云端中...',
        ready: '已就绪 · 等待连接',
        controlled: '正在被控制',
        offline: '网络离线',
        error: '启动异常',
      };
      const stKey = rc.starting ? 'connecting' : String(rc.readyState || 'stopped');
      if (badge) {
        badge.textContent = stateLabels[stKey] || stKey;
        badge.className = 'badge' + (stKey === 'ready' || stKey === 'controlled' ? ' ok' : (stKey === 'error' ? ' err' : ''));
      }
      if (toggleBtn) {
        const busy = Boolean(rc.starting);
        toggleBtn.disabled = busy || !rc.dependsAvailable;
        toggleBtn.textContent = rc.running ? '停止服务' : (busy ? '启动中...' : '开启远控服务');
        toggleBtn.className = rc.running ? 'danger sm' : 'primary sm';
      }
      if (legacyBtn) {
        legacyBtn.style.display = rc.legacyExeInstalled ? '' : 'none';
      }
      if (missCard) missCard.style.display = rc.dependsAvailable ? 'none' : '';
      if (mainGrid) mainGrid.style.display = rc.dependsAvailable ? '' : 'none';

      if (ctrlBanner) {
        const isCtrl = stKey === 'controlled';
        ctrlBanner.style.display = isCtrl ? '' : 'none';
        if (isCtrl && ctrlText) {
          const who = (rc.controlledBy && (rc.controlledBy.targetDeviceName || rc.controlledBy.targetDeviceNo)) || '未知设备';
          ctrlText.textContent = `正在被 ${who} 远程控制`;
        }
        if (isCtrl && ctrlMeta) {
          const stats = rc.rtcStats;
          if (stats && typeof stats === 'object' && (stats.fps || stats.bitrate)) {
            ctrlMeta.textContent = `帧率 ${stats.fps || '--'} fps · 码率 ${stats.bitrate || '--'}`;
          } else {
            ctrlMeta.textContent = '如需终止当前远控会话，请点击右侧按钮。';
          }
        }
      }

      if (errBanner && errText) {
        const errMsg = String(rc.lastError || '').trim();
        errBanner.style.display = errMsg ? '' : 'none';
        if (errMsg) errText.textContent = errMsg;
      }

      const devEl = document.getElementById('rcDeviceNo');
      if (devEl) devEl.textContent = rc.deviceNoFormatted || rc.deviceNo || '--- --- ---';

      const connHint = document.getElementById('rcServiceConnHint');
      if (connHint) {
        if (rc.readyState === 'controlled') connHint.textContent = '控制中';
        else if (rc.readyState === 'ready') connHint.textContent = '云端在线';
        else if (rc.ipcConnected) connHint.textContent = '管道已连接';
        else if (rc.running) connHint.textContent = '正在建立通道...';
        else connHint.textContent = '服务未启动';
      }

      const srcTag = document.getElementById('rcDependsSourceTag');
      if (srcTag) {
        const srcMap = {
          bundled: '内置组件',
          workspace: '工作区组件',
          env: '环境变量指定',
          'standard-path': '本机套件',
          'legacy-registry': '本机套件',
          'legacy-pcsuite-registry': '本机套件',
          'legacy-standard-path': '本机套件',
        };
        srcTag.textContent = srcMap[rc.dependsSource] || (rc.dependsAvailable ? '已就绪' : '未安装');
      }

      const pwdEl = document.getElementById('rcTempPassword');
      const pwdBtn = document.getElementById('rcTogglePwdBtn');
      const rawPwd = String(rc.tempPassword || '');
      if (pwdEl) {
        pwdEl.textContent = rawPwd ? (_rcPwdVisible ? rawPwd : '•'.repeat(Math.max(6, rawPwd.length))) : '------';
      }
      if (pwdBtn) pwdBtn.textContent = _rcPwdVisible ? '隐藏密码' : '显示密码';

      const pwdHint = document.getElementById('rcPwdModeHint');
      if (pwdHint) {
        const vt = Number(rc.verificationType || 1);
        pwdHint.textContent = vt === 2 ? '仅使用安全密码' : (vt === 3 ? '临时或安全密码' : '仅使用临时密码');
      }

      const autoStartChk = document.getElementById('rcAutoStartToggle');
      if (autoStartChk) autoStartChk.checked = Boolean(rc.autoStart);
      const preventSleepChk = document.getElementById('rcPreventSleepToggle');
      if (preventSleepChk) preventSleepChk.checked = Boolean(rc.preventSleep);
      const powerWarnEl = document.getElementById('rcPowerBatteryWarn');
      if (powerWarnEl) powerWarnEl.style.display = rc.powerBatteryModifiedWarning ? '' : 'none';

      const effectiveVt = _rcPendingVerifyType || Number(rc.verificationType || 1);
      document.querySelectorAll('input[name="rcVerifyType"]').forEach((el) => {
        el.checked = Number(el.value) === effectiveVt;
      });
      const ufVal = Number(rc.updateFrequency || 1);
      document.querySelectorAll('input[name="rcUpdateFreq"]').forEach((el) => {
        el.checked = Number(el.value) === ufVal;
      });
      const ufGroup = document.getElementById('rcUpdateFreqGroup');
      const ufHint = document.getElementById('rcUpdateFreqHint');
      if (ufGroup) ufGroup.classList.toggle('disabled', effectiveVt === 2);
      if (ufHint) {
        ufHint.textContent = effectiveVt === 2
          ? '当前仅使用安全密码，临时密码更新策略暂不生效'
          : '控制本机临时连接密码的自动刷新时机';
      }

      const audioChk = document.getElementById('rcAudioToggle');
      if (audioChk) audioChk.checked = rc.audioEnabled !== false;
      const lockChk = document.getElementById('rcAutoLockToggle');
      if (lockChk) lockChk.checked = Boolean(rc.autoLockScreen);
      const customPwdStatus = document.getElementById('rcCustomPwdStatus');
      if (customPwdStatus) {
        if (_rcPendingVerifyType === 2 || _rcPendingVerifyType === 3) {
          customPwdStatus.textContent = '请先设置 8-15 位包含字母和数字的安全密码以启用所选验证方式';
        } else {
          customPwdStatus.textContent = rc.hasCustomPassword
            ? '已设置自定义安全密码（重新输入可覆盖，点击清除可恢复仅临时密码）'
            : '未设置（8-15 位，同时包含字母和数字）';
        }
      }
      const clearPwdBtn = document.getElementById('rcClearCustomPwdBtn');
      if (clearPwdBtn) clearPwdBtn.style.display = rc.hasCustomPassword ? '' : 'none';
      const acctChip = document.getElementById('rcAccountChip');
      if (acctChip) {
        acctChip.textContent = rc.accountBound ? '已同步 vivo 账号' : '游客模式 · 设备码直连';
      }
    }

    async function refreshRemotePcStatus(force = false) {
      try {
        const res = await api(`/api/remote-pc/status${force ? '?refresh=1' : ''}`);
        if (res && res.ok) applyRemotePcStatus(res);
      } catch (err) {
        showErrorToast('读取远控 PC 状态失败', err);
      }
    }

    async function toggleRemotePcService() {
      const rc = state.remotePc || {};
      const btn = document.getElementById('rcToggleServiceBtn');
      if (btn) btn.disabled = true;
      try {
        if (rc.running) {
          const res = await api('/api/remote-pc/stop', 'POST', {});
          if (res && res.ok) {
            applyRemotePcStatus(res);
            showToast('已停止远控 PC 服务', '', null, 'info');
          }
        } else {
          const res = await api('/api/remote-pc/start', 'POST', {});
          if (res && res.ok) {
            applyRemotePcStatus(res);
            showToast('远控 PC 服务已启动', '等待云端就绪后即可连接', null, 'success');
          }
        }
      } catch (err) {
        showErrorToast(rc.running ? '停止远控服务失败' : '启动远控服务失败', err);
        await refreshRemotePcStatus(false);
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    async function refreshRemotePcPassword() {
      const btn = document.getElementById('rcRefreshPwdBtn');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/remote-pc/refresh-password', 'POST', {});
        if (res && res.ok) {
          applyRemotePcStatus(res);
          showToast('临时密码已刷新', '', null, 'success');
        }
      } catch (err) {
        showErrorToast('刷新临时密码失败', err);
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    function toggleRemotePcPwdVisible() {
      _rcPwdVisible = !_rcPwdVisible;
      renderRemotePcPage();
    }

    async function copyRemotePcField(kind) {
      const rc = state.remotePc || {};
      let text = '';
      if (kind === 'deviceNo') text = rc.deviceNo || '';
      else if (kind === 'password') text = rc.tempPassword || '';
      else if (kind === 'all') {
        text = `设备代码: ${rc.deviceNoFormatted || rc.deviceNo || ''}\n临时密码: ${rc.tempPassword || ''}`;
      }
      if (!text) {
        showToast('暂无可复制内容', '请先开启远控服务获取设备代码与临时密码', null, 'warn');
        return;
      }
      try {
        await navigator.clipboard.writeText(text);
        showToast('已复制到剪贴板', '', null, 'success');
      } catch (err) {
        showErrorToast('复制失败', err);
      }
    }

    async function disconnectRemotePcSession() {
      try {
        const res = await api('/api/remote-pc/disconnect-session', 'POST', {});
        if (res && res.ok) showToast('已断开当前远控会话', '', null, 'info');
        else showErrorToast('断开远控失败', res && res.error);
      } catch (err) {
        showErrorToast('断开远控失败', err);
      }
    }

    function onRemotePcVerifyTypeChange(val) {
      const vt = Number(val);
      if ((vt === 2 || vt === 3) && !(state.remotePc && state.remotePc.hasCustomPassword)) {
        _rcPendingVerifyType = vt;
        renderRemotePcPage();
        const inp = document.getElementById('rcCustomPwdInput');
        if (inp) inp.focus();
        showToast('请先设置安全密码', '安全密码需为 8-15 位，同时包含字母和数字', null, 'warn');
        return;
      }
      _rcPendingVerifyType = null;
      saveRemotePcSetting({ verificationType: vt });
    }

    async function saveRemotePcSetting(patch) {
      try {
        const res = await api('/api/remote-pc/config', 'POST', patch || {});
        if (res && res.ok) applyRemotePcStatus(res);
      } catch (err) {
        showErrorToast('保存远控设置失败', err);
        renderRemotePcPage();
      }
    }

    async function saveRemotePcCustomPassword() {
      const inp = document.getElementById('rcCustomPwdInput');
      const confirmInp = document.getElementById('rcCustomPwdConfirmInput');
      const val = inp ? String(inp.value || '').trim() : '';
      const confirmVal = confirmInp ? String(confirmInp.value || '').trim() : '';
      if (!val) {
        showToast('请输入安全密码', '长度 8-15 位，需同时包含字母和数字', null, 'warn');
        return;
      }
      if (val.length < 8 || val.length > 15 || !/^(?![0-9]+$)(?![a-zA-Z]+$)[0-9a-zA-Z]{8,15}$/.test(val)) {
        showToast('安全密码格式不符合要求', '长度 8-15 位，需同时包含字母和数字，且仅支持字母和数字', null, 'warn');
        return;
      }
      if (confirmVal && confirmVal !== val) {
        showToast('两次输入的安全密码不一致', '', null, 'warn');
        return;
      }
      if (confirmInp && !confirmVal) {
        showToast('请再次输入安全密码进行确认', '', null, 'warn');
        confirmInp.focus();
        return;
      }
      const payload = { customPassword: val };
      if (_rcPendingVerifyType === 2 || _rcPendingVerifyType === 3) {
        payload.verificationType = _rcPendingVerifyType;
      }
      try {
        const res = await api('/api/remote-pc/config', 'POST', payload);
        if (res && res.ok) {
          if (inp) inp.value = '';
          if (confirmInp) confirmInp.value = '';
          _rcPendingVerifyType = null;
          applyRemotePcStatus(res);
          showToast('安全密码已保存', '', null, 'success');
        }
      } catch (err) {
        showErrorToast('保存安全密码失败', err);
      }
    }

    async function clearRemotePcCustomPassword() {
      try {
        const res = await api('/api/remote-pc/config', 'POST', { customPassword: '' });
        if (res && res.ok) {
          _rcPendingVerifyType = null;
          const inp = document.getElementById('rcCustomPwdInput');
          const confirmInp = document.getElementById('rcCustomPwdConfirmInput');
          if (inp) inp.value = '';
          if (confirmInp) confirmInp.value = '';
          applyRemotePcStatus(res);
          showToast('已清除安全密码，已切换为仅使用临时密码', '', null, 'info');
        }
      } catch (err) {
        showErrorToast('清除安全密码失败', err);
      }
    }

    async function openAiAssistantWindow() {
      const w = 620;
      const h = Math.min(780, Math.max(560, Number(window.outerHeight) || 780));
      const left = Math.max(0, (Number(window.screenX) || 0) + (Number(window.outerWidth) || 0) + 10);
      const top = Math.max(0, Number(window.screenY) || 0);
      const features = `width=${w},height=${h},left=${left},top=${top}`;
      try {
        const res = await api('/api/ai/open-window', 'POST', {});
        if (res && res.native === false) {
          window.open(res.url || '/ai-assistant.html', 'vivo-ai-assistant', features);
        }
      } catch (err) {
        try {
          window.open('/ai-assistant.html', 'vivo-ai-assistant', features);
        } catch (_) {
          showErrorToast('打开 AI 助手失败', err);
        }
      }
    }

    async function launchVivoRemotePc() {
      try {
        const theme = document.documentElement.getAttribute('data-theme') || 'dark';
        const res = await api('/api/remote-pc/launch', 'POST', { theme });
        if (res && res.ok) {
          showToast('已打开 vivo 远控 PC', '', null, 'success');
        }
      } catch (err) {
        showErrorToast('启动远控 PC 失败', err);
      }
    }

    var _pendingUpdateReleaseUrl = '';
    function openAppUpdateModal(res) {
      const modal = document.getElementById('appUpdateModal');
      const body = document.getElementById('appUpdateModalBody');
      if (!modal || !body || !res) return;
      _pendingUpdateReleaseUrl = String(res.releaseUrl || (state.appInfo && state.appInfo.repoUrl + '/releases') || '');
      const testBadge = res.isTest ? ' <span class="tag warn" style="vertical-align:middle; margin-left:6px;">测试预览</span>' : '';
      const notesHtml = res.notes
        ? `<div class="hint" style="margin:10px 0 0; padding:10px 12px; border-radius:10px; background:var(--md-surface-low); white-space:pre-wrap; max-height:180px; overflow-y:auto;">${escapeHtml(res.notes)}</div>`
        : '';
      body.innerHTML = `<div style="font-weight:700; color:var(--md-ok); font-size:15px;">发现新版本 v${escapeHtml(res.latestVersion)}${testBadge}</div><div class="hint" style="margin:4px 0 0;">当前版本：v${escapeHtml(res.currentVersion)} · 最新版本：v${escapeHtml(res.latestVersion)}</div>${notesHtml}`;
      openModalEl(modal);
    }
    function testAppUpdateModal() {
      const cur = String((state.appInfo && state.appInfo.version) || '1.3.7').replace(/^v/i, '');
      const parts = cur.split('.').map((n) => parseInt(n, 10));
      const next = parts.length === 3 && parts.every(Number.isFinite)
        ? `${parts[0]}.${parts[1]}.${parts[2] + 1}`
        : `${cur}.1`;
      const mockRes = {
        ok: true,
        hasUpdate: true,
        isTest: true,
        currentVersion: cur,
        latestVersion: next,
        releaseUrl: (state.appInfo && state.appInfo.repoUrl ? `${state.appInfo.repoUrl}/releases` : 'https://github.com/HanTangQWQ/vivo-connect-A-lightweight-client-for-vivo-Office-Kit/releases'),
        notes: [
          '• [测试示例] 修复跨网设备展示与虚拟磁盘盘符打开体验',
          '• [测试示例] 新增官方组件完整度详情弹窗与节日顶部装饰',
          '• [测试示例] 优化相册缩略图加载、手写笔侧边栏高亮与日志界面视觉',
        ].join('\n'),
      };
      const box = document.getElementById('updateCheckResult');
      if (box) {
        box.className = 'update-box show';
        box.innerHTML = `<div style="color:var(--md-ok); font-weight:700;">发现新版本 v${escapeHtml(mockRes.latestVersion)}（当前 v${escapeHtml(mockRes.currentVersion)}） <span class="tag warn">测试预览</span></div><div class="hint" style="margin:6px 0 8px; white-space:pre-wrap; max-height:140px; overflow-y:auto;">${escapeHtml(mockRes.notes)}</div><div class="row" style="margin-top:8px; gap:8px;"><button type="button" class="sm primary" data-safe-action="open-external" data-url="${escapeHtml(mockRes.releaseUrl)}">前往 GitHub 下载</button></div>`;
      }
      openAppUpdateModal(mockRes);
    }
    function closeAppUpdateModal() {
      closeModalEl('appUpdateModal');
    }
    function openAppUpdateReleaseUrl() {
      if (_pendingUpdateReleaseUrl) openExternalUrl(_pendingUpdateReleaseUrl);
      closeAppUpdateModal();
    }
    async function setAutoCheckUpdate(enabled) {
      const on = Boolean(enabled);
      if (!state.appPrefs) state.appPrefs = {};
      state.appPrefs.autoCheckUpdate = on;
      try {
        const res = await api('/api/app/prefs', 'POST', { autoCheckUpdate: on });
        if (res && res.prefs) applyAppPrefs(res.prefs);
      } catch (err) {
        showErrorToast('保存更新设置失败', err);
      }
    }

    async function setDemoMode(enabled) {
      const on = Boolean(enabled);
      if (!state.appPrefs) state.appPrefs = {};
      state.appPrefs.demoMode = on;
      try { localStorage.setItem('vivo_demo_mode', on ? '1' : '0'); } catch (_) {}
      document.documentElement.setAttribute('data-demo-mode', on ? '1' : '0');
      syncDemoModeState({ forceRefresh: true });
      try {
        const res = await api('/api/app/prefs', 'POST', { demoMode: on });
        if (res && res.prefs) applyAppPrefs(res.prefs);
        showToast(on ? '已开启演示模式' : '已关闭演示模式', '', null, 'success');
      } catch (err) {
        showErrorToast('保存演示模式设置失败', err);
      }
    }

    async function setAutoLaunch(enabled) {
      const on = Boolean(enabled);
      const chk = document.getElementById('autoLaunchCheck');
      try {
        await updateAppPrefs({ autoLaunch: on });
        showToast(on ? '已开启开机自启动' : '已关闭开机自启动', '', null, 'success');
      } catch (err) {
        if (chk) chk.checked = Boolean(state.appPrefs && state.appPrefs.autoLaunch);
        showErrorToast('设置开机自启动失败', err);
      }
    }

    async function setAutoLaunchMinimized(enabled) {
      const on = Boolean(enabled);
      const chk = document.getElementById('autoLaunchMinimizedCheck');
      try {
        await updateAppPrefs({ autoLaunchMinimized: on });
        showToast(on ? '已开启开机自启后最小化到托盘' : '已关闭开机自启后最小化到托盘', '', null, 'success');
      } catch (err) {
        if (chk) chk.checked = Boolean(state.appPrefs && state.appPrefs.autoLaunchMinimized);
        showErrorToast('设置开机静默启动失败', err);
      }
    }

    state.canAutoLaunch = Boolean(window.vivoWin);
    state.canToggleGpuAcceleration = Boolean(window.vivoWin);
    state.gpuDisabledAtLaunch = false;
    state.appInfo = {
      version: '1.3.7',
      author: 'HanTangQWQ',
      authorUrl: 'https://github.com/HanTangQWQ',
      repoUrl: 'https://github.com/HanTangQWQ/vivo-connect-A-lightweight-client-for-vivo-Office-Kit',
    };
    state.appPrefs = {
      closeBehavior: 'exit',
      mirrorAlwaysOnTop: false,
      mirrorScreenPrivacy: false,
      cameraAutoPreviewOnStart: true,
      mainWindowAlwaysOnTop: false,
      largeFileWarnEnabled: true,
      autoCheckUpdate: true,
      autoLaunch: false,
      autoLaunchMinimized: false,
      animationsEnabled: localStorage.getItem('vivo_animations_enabled') !== '0',
      touchGlowEnabled: localStorage.getItem('vivo_touch_glow_enabled') !== '0',
      gpuAccelerationDisabled: false,
      festivalThemeEnabled: localStorage.getItem('vivo_festival_theme_enabled') !== '0',
      festivalThemeOverride: localStorage.getItem('vivo_festival_theme_override') || 'auto',
      demoMode: localStorage.getItem('vivo_demo_mode') === '1',
      sidebarVisible: { ...DEFAULT_SIDEBAR_VISIBLE },
      sidebarOrder: normalizeSidebarOrderClient(DEFAULT_SIDEBAR_ORDER),
    };

    function isMotionReduced() {
      try {
        if (document.documentElement && typeof document.documentElement.getAttribute === 'function' && document.documentElement.getAttribute('data-reduce-motion') === '1') {
          return true;
        }
      } catch (_) {}
      return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    function applyPerformanceUi(prefs) {
      const root = document.documentElement;
      const animOn = prefs && prefs.animationsEnabled !== undefined
        ? Boolean(prefs.animationsEnabled)
        : (localStorage.getItem('vivo_animations_enabled') !== '0');
      const glowOn = prefs && prefs.touchGlowEnabled !== undefined
        ? Boolean(prefs.touchGlowEnabled)
        : (localStorage.getItem('vivo_touch_glow_enabled') !== '0');
      const gpuOff = prefs && prefs.gpuAccelerationDisabled !== undefined
        ? Boolean(prefs.gpuAccelerationDisabled)
        : Boolean(state.appPrefs && state.appPrefs.gpuAccelerationDisabled);

      if (root) {
        if (animOn) {
          if (typeof root.removeAttribute === 'function') root.removeAttribute('data-reduce-motion');
        } else if (typeof root.setAttribute === 'function') {
          root.setAttribute('data-reduce-motion', '1');
        }
        if (glowOn) {
          if (typeof root.removeAttribute === 'function') root.removeAttribute('data-touch-glow-off');
        } else if (typeof root.setAttribute === 'function') {
          root.setAttribute('data-touch-glow-off', '1');
        }
      }
      try {
        localStorage.setItem('vivo_animations_enabled', animOn ? '1' : '0');
        localStorage.setItem('vivo_touch_glow_enabled', glowOn ? '1' : '0');
      } catch (_) {}

      const animChk = document.getElementById('animationsEnabledCheck');
      if (animChk) animChk.checked = animOn;
      const glowChk = document.getElementById('touchGlowEnabledCheck');
      if (glowChk) glowChk.checked = glowOn;
      const canGpu = Boolean(state.canToggleGpuAcceleration || window.vivoWin);
      const gpuChk = document.getElementById('gpuAccelerationDisabledCheck');
      if (gpuChk) {
        gpuChk.checked = gpuOff;
        gpuChk.disabled = !canGpu;
      }
      const needsRestart = canGpu && (Boolean(gpuOff) !== Boolean(state.gpuDisabledAtLaunch));
      const vizChk = document.getElementById('musicRealtimeVisualizerCheck');
      if (vizChk) {
        vizChk.checked = prefs && prefs.musicRealtimeVisualizer !== undefined
          ? Boolean(prefs.musicRealtimeVisualizer)
          : (state.appPrefs ? state.appPrefs.musicRealtimeVisualizer !== false : true);
      }
      if (typeof window !== 'undefined' && window.__miReady && typeof syncMusicVisualizer === 'function') syncMusicVisualizer();
      if (typeof window !== 'undefined' && window.__miReady && typeof applyMusicAccentColor === 'function') applyMusicAccentColor();
      const badge = document.getElementById('gpuAccelRestartBadge');
      if (badge) badge.style.display = needsRestart ? '' : 'none';
      const restartBtn = document.getElementById('btnRestartForGpu');
      if (restartBtn) restartBtn.style.display = needsRestart ? '' : 'none';
      const gpuSub = document.getElementById('gpuAccelSub');
      if (gpuSub) {
        if (!canGpu) {
          gpuSub.textContent = '仅桌面客户端 (.exe) 支持关闭 Chromium GPU 硬件加速';
        } else if (needsRestart) {
          gpuSub.textContent = `当前启动状态：${state.gpuDisabledAtLaunch ? '已关闭 GPU 加速（软件渲染）' : '已启用 GPU 加速'}；新设置将在重启软件后生效`;
        } else {
          gpuSub.textContent = `禁用 Chromium GPU 进程并回退软件渲染，可降低显存占用或排查花屏/闪退（当前：${state.gpuDisabledAtLaunch ? '已关闭' : '已启用'}；关闭后毛玻璃与高帧率投屏可能略增 CPU 占用）`;
        }
      }
    }
    applyPerformanceUi(state.appPrefs);

    const LARGE_FILE_WARN_BYTES = 5 * 1024 * 1024 * 1024;
    let _largeFileConfirmResolver = null;

    function applyAppPrefs(prefs) {
      if (!prefs || typeof prefs !== 'object') return;
      const prevDemoMode = Boolean(state.appPrefs && state.appPrefs.demoMode);
      const nextDemoMode = prefs.demoMode !== undefined ? Boolean(prefs.demoMode) : prevDemoMode;
      state.appPrefs = {
        closeBehavior: prefs.closeBehavior === 'minimize' ? 'minimize' : 'exit',
        mirrorAlwaysOnTop: Boolean(prefs.mirrorAlwaysOnTop),
        mirrorScreenPrivacy: prefs.mirrorScreenPrivacy !== undefined
          ? Boolean(prefs.mirrorScreenPrivacy)
          : Boolean(state.appPrefs && state.appPrefs.mirrorScreenPrivacy),
        autoMirrorOnConnect: prefs.autoMirrorOnConnect !== undefined
          ? Boolean(prefs.autoMirrorOnConnect)
          : Boolean(state.appPrefs && state.appPrefs.autoMirrorOnConnect),
        defaultMirrorEngine: ['web', 'adb', 'native'].includes(prefs.defaultMirrorEngine)
          ? prefs.defaultMirrorEngine
          : ((state.appPrefs && state.appPrefs.defaultMirrorEngine) || 'web'),
        defaultMirrorQuality: Number.isInteger(Number(prefs.defaultMirrorQuality)) && [0, 1, 2, 3].includes(Number(prefs.defaultMirrorQuality))
          ? Number(prefs.defaultMirrorQuality)
          : (state.appPrefs && Number.isInteger(Number(state.appPrefs.defaultMirrorQuality)) ? Number(state.appPrefs.defaultMirrorQuality) : 2),
        cameraAutoPreviewOnStart: prefs.cameraAutoPreviewOnStart !== undefined
          ? Boolean(prefs.cameraAutoPreviewOnStart)
          : (state.appPrefs ? state.appPrefs.cameraAutoPreviewOnStart !== false : true),
        mainWindowAlwaysOnTop: prefs.mainWindowAlwaysOnTop !== undefined
          ? Boolean(prefs.mainWindowAlwaysOnTop)
          : Boolean(state.appPrefs && state.appPrefs.mainWindowAlwaysOnTop),
        largeFileWarnEnabled: prefs.largeFileWarnEnabled !== false,
        autoCleanCacheOnExit: prefs.autoCleanCacheOnExit !== undefined
          ? Boolean(prefs.autoCleanCacheOnExit)
          : Boolean(state.appPrefs && state.appPrefs.autoCleanCacheOnExit),
        autoCleanCacheMaxAgeDays: [0, 1, 3, 7, 14, 30].includes(Number(prefs.autoCleanCacheMaxAgeDays))
          ? Number(prefs.autoCleanCacheMaxAgeDays)
          : (state.appPrefs && [0, 1, 3, 7, 14, 30].includes(Number(state.appPrefs.autoCleanCacheMaxAgeDays)) ? Number(state.appPrefs.autoCleanCacheMaxAgeDays) : 7),
        autoCleanCacheMaxSizeMb: [0, 200, 500, 1024, 2048].includes(Number(prefs.autoCleanCacheMaxSizeMb))
          ? Number(prefs.autoCleanCacheMaxSizeMb)
          : (state.appPrefs && [0, 200, 500, 1024, 2048].includes(Number(state.appPrefs.autoCleanCacheMaxSizeMb)) ? Number(state.appPrefs.autoCleanCacheMaxSizeMb) : 500),
        autoCheckUpdate: prefs.autoCheckUpdate !== false,
        onboardingCompleted: prefs.onboardingCompleted !== undefined
          ? Boolean(prefs.onboardingCompleted)
          : Boolean(state.appPrefs && state.appPrefs.onboardingCompleted),
        autoLaunch: prefs.autoLaunch !== undefined ? Boolean(prefs.autoLaunch) : Boolean(state.appPrefs && state.appPrefs.autoLaunch),
        autoLaunchMinimized: prefs.autoLaunchMinimized !== undefined ? Boolean(prefs.autoLaunchMinimized) : Boolean(state.appPrefs && state.appPrefs.autoLaunchMinimized),
        autoWirelessAdb: prefs.autoWirelessAdb !== undefined ? Boolean(prefs.autoWirelessAdb) : (state.appPrefs ? state.appPrefs.autoWirelessAdb !== false : true),
        autoClipboardSync: prefs.autoClipboardSync !== undefined ? Boolean(prefs.autoClipboardSync) : (state.appPrefs ? state.appPrefs.autoClipboardSync !== false : true),
        clipboardImageSync: prefs.clipboardImageSync !== undefined ? Boolean(prefs.clipboardImageSync) : (state.appPrefs ? state.appPrefs.clipboardImageSync !== false : true),
        clipboardImageSyncSlots: prefs.clipboardImageSyncSlots && typeof prefs.clipboardImageSyncSlots === 'object'
          ? { ...prefs.clipboardImageSyncSlots }
          : (state.appPrefs && state.appPrefs.clipboardImageSyncSlots ? { ...state.appPrefs.clipboardImageSyncSlots } : {}),
        animationsEnabled: prefs.animationsEnabled !== undefined ? Boolean(prefs.animationsEnabled) : (state.appPrefs ? state.appPrefs.animationsEnabled !== false : true),
        touchGlowEnabled: prefs.touchGlowEnabled !== undefined ? Boolean(prefs.touchGlowEnabled) : (state.appPrefs ? state.appPrefs.touchGlowEnabled !== false : true),
        gpuAccelerationDisabled: prefs.gpuAccelerationDisabled !== undefined ? Boolean(prefs.gpuAccelerationDisabled) : Boolean(state.appPrefs && state.appPrefs.gpuAccelerationDisabled),
        festivalThemeEnabled: prefs.festivalThemeEnabled !== undefined ? Boolean(prefs.festivalThemeEnabled) : (state.appPrefs ? state.appPrefs.festivalThemeEnabled !== false : true),
        festivalThemeOverride: typeof prefs.festivalThemeOverride === 'string' && prefs.festivalThemeOverride.trim()
          ? prefs.festivalThemeOverride.trim().toLowerCase()
          : ((state.appPrefs && state.appPrefs.festivalThemeOverride) || 'auto'),
        musicAccentMode: prefs.musicAccentMode === 'app' || prefs.musicAccentMode === 'cover'
          ? prefs.musicAccentMode
          : ((state.appPrefs && state.appPrefs.musicAccentMode) || 'cover'),
        musicPillTextMode: prefs.musicPillTextMode === 'title' || prefs.musicPillTextMode === 'lyric'
          ? prefs.musicPillTextMode
          : ((state.appPrefs && state.appPrefs.musicPillTextMode) || 'lyric'),
        musicPillStyle: prefs.musicPillStyle === 'compact' || prefs.musicPillStyle === 'detailed'
          ? prefs.musicPillStyle
          : ((state.appPrefs && state.appPrefs.musicPillStyle) || 'detailed'),
        musicStageLyricsEnabled: prefs.musicStageLyricsEnabled !== undefined
          ? Boolean(prefs.musicStageLyricsEnabled)
          : (state.appPrefs ? state.appPrefs.musicStageLyricsEnabled !== false : true),
        musicWordLyricsEnabled: prefs.musicWordLyricsEnabled !== undefined
          ? Boolean(prefs.musicWordLyricsEnabled)
          : (state.appPrefs ? state.appPrefs.musicWordLyricsEnabled !== false : true),
        musicRealtimeVisualizer: prefs.musicRealtimeVisualizer !== undefined
          ? Boolean(prefs.musicRealtimeVisualizer)
          : (state.appPrefs ? state.appPrefs.musicRealtimeVisualizer !== false : true),
        musicPillWidth: Number.isFinite(Number(prefs.musicPillWidth))
          ? Math.max(160, Math.min(380, Math.round(Number(prefs.musicPillWidth))))
          : (state.appPrefs && Number.isFinite(Number(state.appPrefs.musicPillWidth)) ? Number(state.appPrefs.musicPillWidth) : 240),
        musicPanelScale: Number.isFinite(Number(prefs.musicPanelScale))
          ? Math.max(80, Math.min(135, Math.round(Number(prefs.musicPanelScale))))
          : (state.appPrefs && Number.isFinite(Number(state.appPrefs.musicPanelScale)) ? Number(state.appPrefs.musicPanelScale) : 100),
        musicStageLyricsScale: Number.isFinite(Number(prefs.musicStageLyricsScale))
          ? Math.max(70, Math.min(160, Math.round(Number(prefs.musicStageLyricsScale))))
          : (state.appPrefs && Number.isFinite(Number(state.appPrefs.musicStageLyricsScale)) ? Number(state.appPrefs.musicStageLyricsScale) : 100),
        musicStageLyricsInset: Number.isFinite(Number(prefs.musicStageLyricsInset))
          ? Math.max(0, Math.min(100, Math.round(Number(prefs.musicStageLyricsInset))))
          : (state.appPrefs && Number.isFinite(Number(state.appPrefs.musicStageLyricsInset)) ? Number(state.appPrefs.musicStageLyricsInset) : 0),
        musicStageLyricsVInset: Number.isFinite(Number(prefs.musicStageLyricsVInset))
          ? Math.max(0, Math.min(100, Math.round(Number(prefs.musicStageLyricsVInset))))
          : (state.appPrefs && Number.isFinite(Number(state.appPrefs.musicStageLyricsVInset)) ? Number(state.appPrefs.musicStageLyricsVInset) : 0),
        musicStageLyricsWrap: prefs.musicStageLyricsWrap === 'nowrap' || prefs.musicStageLyricsWrap === 'wrap'
          ? prefs.musicStageLyricsWrap
          : ((state.appPrefs && state.appPrefs.musicStageLyricsWrap) || 'wrap'),
        musicLyricsStyle: prefs.musicLyricsStyle === 'style2' || prefs.musicLyricsStyle === 'style1'
          ? prefs.musicLyricsStyle
          : ((state.appPrefs && state.appPrefs.musicLyricsStyle) || 'style1'),
        musicRnpZoom: prefs.musicRnpZoom !== undefined
          ? Boolean(prefs.musicRnpZoom)
          : (state.appPrefs ? state.appPrefs.musicRnpZoom !== false : true),
        musicRnpRotate: prefs.musicRnpRotate !== undefined
          ? Boolean(prefs.musicRnpRotate)
          : (state.appPrefs ? state.appPrefs.musicRnpRotate !== false : true),
        musicRnpCurvature: Number.isFinite(Number(prefs.musicRnpCurvature))
          ? Math.max(10, Math.min(80, Math.round(Number(prefs.musicRnpCurvature))))
          : (state.appPrefs && Number.isFinite(Number(state.appPrefs.musicRnpCurvature)) ? Number(state.appPrefs.musicRnpCurvature) : 30),
        musicRnpKaraokeAnim: prefs.musicRnpKaraokeAnim === 'off' || prefs.musicRnpKaraokeAnim === 'float' || prefs.musicRnpKaraokeAnim === 'slide'
          ? prefs.musicRnpKaraokeAnim
          : ((state.appPrefs && state.appPrefs.musicRnpKaraokeAnim) || 'float'),
        musicRnpStagger: prefs.musicRnpStagger !== undefined
          ? Boolean(prefs.musicRnpStagger)
          : (state.appPrefs ? state.appPrefs.musicRnpStagger !== false : true),
        musicRnpFontSize: Number.isFinite(Number(prefs.musicRnpFontSize))
          ? Math.max(16, Math.min(84, Math.round(Number(prefs.musicRnpFontSize))))
          : (state.appPrefs && Number.isFinite(Number(state.appPrefs.musicRnpFontSize)) ? Number(state.appPrefs.musicRnpFontSize) : 51),
        musicRnpGap: Number.isFinite(Number(prefs.musicRnpGap))
          ? Math.max(0, Math.min(360, Math.round(Number(prefs.musicRnpGap))))
          : (state.appPrefs && Number.isFinite(Number(state.appPrefs.musicRnpGap)) ? Number(state.appPrefs.musicRnpGap) : 208),
        musicBackdropDim: Number.isFinite(Number(prefs.musicBackdropDim))
          ? Math.max(0, Math.min(100, Math.round(Number(prefs.musicBackdropDim))))
          : (state.appPrefs && Number.isFinite(Number(state.appPrefs.musicBackdropDim)) ? Number(state.appPrefs.musicBackdropDim) : 50),
        musicLyricsOffsetMs: Number.isFinite(Number(prefs.musicLyricsOffsetMs))
          ? (Math.round(Math.max(-5000, Math.min(5000, Number(prefs.musicLyricsOffsetMs))) / 100) * 100 || 0)
          : (state.appPrefs && Number.isFinite(Number(state.appPrefs.musicLyricsOffsetMs)) ? Number(state.appPrefs.musicLyricsOffsetMs) : 0),
        titlebarSearchVisible: prefs.titlebarSearchVisible !== undefined
          ? Boolean(prefs.titlebarSearchVisible)
          : (state.appPrefs ? state.appPrefs.titlebarSearchVisible !== false : true),
        titlebarSearchWidth: Number.isFinite(Number(prefs.titlebarSearchWidth))
          ? Math.max(220, Math.min(540, Math.round(Number(prefs.titlebarSearchWidth))))
          : (state.appPrefs && Number.isFinite(Number(state.appPrefs.titlebarSearchWidth)) ? Number(state.appPrefs.titlebarSearchWidth) : 380),
        titlebarAiVisible: prefs.titlebarAiVisible !== undefined
          ? Boolean(prefs.titlebarAiVisible)
          : (state.appPrefs ? state.appPrefs.titlebarAiVisible !== false : true),
        titlebarMusicVisible: prefs.titlebarMusicVisible !== undefined
          ? Boolean(prefs.titlebarMusicVisible)
          : (state.appPrefs ? state.appPrefs.titlebarMusicVisible !== false : true),
        demoMode: nextDemoMode,
        sidebarVisible: prefs.sidebarVisible && typeof prefs.sidebarVisible === 'object'
          ? { ...DEFAULT_SIDEBAR_VISIBLE, ...prefs.sidebarVisible }
          : getEffectiveSidebarVisible(),
        sidebarOrder: prefs.sidebarOrder && typeof prefs.sidebarOrder === 'object'
          ? normalizeSidebarOrderClient(prefs.sidebarOrder, {
              migrateLegacyStylus: (Number(prefs.sidebarOrderVersion) || 0) < SIDEBAR_ORDER_VERSION,
            })
          : getEffectiveSidebarOrder(),
        wallpaperEnabled: Boolean(prefs.wallpaperEnabled),
        wallpaperFile: typeof prefs.wallpaperFile === 'string' ? prefs.wallpaperFile : '',
        wallpaperMime: typeof prefs.wallpaperMime === 'string' ? prefs.wallpaperMime : '',
        wallpaperBlur: Number.isFinite(Number(prefs.wallpaperBlur)) ? Math.round(Number(prefs.wallpaperBlur)) : 12,
        wallpaperBrightness: Number.isFinite(Number(prefs.wallpaperBrightness)) ? Math.round(Number(prefs.wallpaperBrightness)) : 75,
        wallpaperOpacity: Number.isFinite(Number(prefs.wallpaperOpacity)) ? Math.round(Number(prefs.wallpaperOpacity)) : 50,
        accentSource: ['manual', 'wallpaper', 'music', 'windows'].includes(prefs.accentSource) ? prefs.accentSource : 'manual',
        manualAccent: typeof prefs.manualAccent === 'string' ? prefs.manualAccent : '',
        wallpaperAccent: typeof prefs.wallpaperAccent === 'string' ? prefs.wallpaperAccent : '',
        wallpaperPalette: Array.isArray(prefs.wallpaperPalette) ? prefs.wallpaperPalette : [],
        wallpaperPreset: prefs.wallpaperPreset && typeof prefs.wallpaperPreset === 'object' ? prefs.wallpaperPreset : null,
        fontFamily: typeof prefs.fontFamily === 'string' ? prefs.fontFamily : (state.appPrefs ? String(state.appPrefs.fontFamily || '') : ''),
        fontSize: Number.isFinite(Number(prefs.fontSize)) ? Math.round(Number(prefs.fontSize)) : (state.appPrefs && Number.isFinite(Number(state.appPrefs.fontSize)) ? Math.round(Number(state.appPrefs.fontSize)) : 14),
        noteFontSize: Number.isFinite(Number(prefs.noteFontSize)) ? Math.round(Number(prefs.noteFontSize)) : (state.appPrefs && Number.isFinite(Number(state.appPrefs.noteFontSize)) ? Math.round(Number(state.appPrefs.noteFontSize)) : 15),
        noteSortBy: prefs.noteSortBy === 'create' || prefs.noteSortBy === 'update'
          ? prefs.noteSortBy
          : ((state.appPrefs && state.appPrefs.noteSortBy) || 'update'),
        noteSortOrder: prefs.noteSortOrder === 'asc' || prefs.noteSortOrder === 'desc'
          ? prefs.noteSortOrder
          : ((state.appPrefs && state.appPrefs.noteSortOrder) || 'desc'),
        calendarTimezone: typeof prefs.calendarTimezone === 'string' && prefs.calendarTimezone.trim()
          ? prefs.calendarTimezone.trim()
          : ((state.appPrefs && state.appPrefs.calendarTimezone) || 'auto'),
        calendarNotifyEnabled: prefs.calendarNotifyEnabled !== undefined
          ? Boolean(prefs.calendarNotifyEnabled)
          : (state.appPrefs ? state.appPrefs.calendarNotifyEnabled !== false : true),
        calendarNotifyLeadMinutes: [0, 5, 10, 15, 30, 60].includes(Number(prefs.calendarNotifyLeadMinutes))
          ? Number(prefs.calendarNotifyLeadMinutes)
          : (state.appPrefs && [0, 5, 10, 15, 30, 60].includes(Number(state.appPrefs.calendarNotifyLeadMinutes)) ? Number(state.appPrefs.calendarNotifyLeadMinutes) : 15),
        customFontFile: typeof prefs.customFontFile === 'string' ? prefs.customFontFile : (state.appPrefs ? String(state.appPrefs.customFontFile || '') : ''),
        customFontName: typeof prefs.customFontName === 'string' ? prefs.customFontName : (state.appPrefs ? String(state.appPrefs.customFontName || '') : ''),
        customFontMime: typeof prefs.customFontMime === 'string' ? prefs.customFontMime : (state.appPrefs ? String(state.appPrefs.customFontMime || '') : ''),
      };
      if (prefs.sidebarOrder && typeof prefs.sidebarOrder === 'object') {
        try {
          localStorage.setItem('vivo_sidebar_order', JSON.stringify(state.appPrefs.sidebarOrder));
          localStorage.setItem('vivo_sidebar_order_v', String(SIDEBAR_ORDER_VERSION));
        } catch (_) {}
      }
      if (state.appPrefs.manualAccent) {
        localStorage.setItem('vivo_manual_accent', state.appPrefs.manualAccent);
      }
      const minBtn = document.getElementById('closeBehaviorMinimize');
      const exitBtn = document.getElementById('closeBehaviorExit');
      if (minBtn) minBtn.classList.toggle('active', state.appPrefs.closeBehavior === 'minimize');
      if (exitBtn) exitBtn.classList.toggle('active', state.appPrefs.closeBehavior === 'exit');
      const pinChk = document.getElementById('mirrorAlwaysOnTopCheck');
      if (pinChk) pinChk.checked = Boolean(state.appPrefs.mirrorAlwaysOnTop);
      const autoMirrorChk = document.getElementById('autoMirrorOnConnectCheck');
      if (autoMirrorChk) autoMirrorChk.checked = Boolean(state.appPrefs.autoMirrorOnConnect);
      const defEng = ['web', 'adb', 'native'].includes(state.appPrefs.defaultMirrorEngine) ? state.appPrefs.defaultMirrorEngine : 'web';
      const defQual = [0, 1, 2, 3].includes(Number(state.appPrefs.defaultMirrorQuality)) ? String(Number(state.appPrefs.defaultMirrorQuality)) : '2';
      const defEngEl = document.getElementById('defaultMirrorEngineSelect');
      if (defEngEl) defEngEl.value = defEng;
      const defQualEl = document.getElementById('defaultMirrorQualitySelect');
      if (defQualEl) defQualEl.value = defQual;
      const devEngEl = document.getElementById('mirrorEngineSelect');
      const devEngChanged = Boolean(devEngEl && devEngEl.value !== defEng);
      if (devEngEl) devEngEl.value = defEng;
      if (typeof syncMirrorFpsUi === 'function') syncMirrorFpsUi({ notify: false });
      const devQualEl = document.getElementById('mirrorQualitySelect');
      if (devQualEl) devQualEl.value = defQual;
      try {
        localStorage.setItem('vivo_mirror_engine', defEng);
        localStorage.setItem('vivo_mirror_quality', defQual);
      } catch (_) {}
      if (devEngChanged && typeof renderFeatureButtons === 'function') renderFeatureButtons();
      try { localStorage.setItem('vivo_mirror_screen_privacy', state.appPrefs.mirrorScreenPrivacy ? '1' : '0'); } catch (_) {}
      try {
        localStorage.setItem('vivo_cal_timezone', state.appPrefs.calendarTimezone || 'auto');
        localStorage.setItem('vivo_cal_notify_enabled', state.appPrefs.calendarNotifyEnabled !== false ? '1' : '0');
        localStorage.setItem('vivo_cal_notify_lead', String(state.appPrefs.calendarNotifyLeadMinutes ?? 15));
      } catch (_) {}
      if (typeof syncCalSettingsUi === 'function') syncCalSettingsUi();
      const camAutoPreviewChk = document.getElementById('cameraAutoPreviewCheck');
      if (camAutoPreviewChk) camAutoPreviewChk.checked = state.appPrefs.cameraAutoPreviewOnStart !== false;
      if (typeof syncMainWindowAlwaysOnTopUi === 'function') syncMainWindowAlwaysOnTopUi(Boolean(state.appPrefs.mainWindowAlwaysOnTop));
      const warnChk = document.getElementById('largeFileWarnCheck');
      if (warnChk) warnChk.checked = state.appPrefs.largeFileWarnEnabled !== false;
      const cacheExitChk = document.getElementById('autoCleanCacheOnExitCheck');
      if (cacheExitChk) cacheExitChk.checked = Boolean(state.appPrefs.autoCleanCacheOnExit);
      const cacheAgeSel = document.getElementById('autoCleanCacheMaxAgeSelect');
      if (cacheAgeSel) cacheAgeSel.value = String(state.appPrefs.autoCleanCacheMaxAgeDays ?? 7);
      const cacheSizeSel = document.getElementById('autoCleanCacheMaxSizeSelect');
      if (cacheSizeSel) cacheSizeSel.value = String(state.appPrefs.autoCleanCacheMaxSizeMb ?? 500);
      const autoUpdChk = document.getElementById('autoCheckUpdateCheck');
      if (autoUpdChk) autoUpdChk.checked = state.appPrefs.autoCheckUpdate !== false;
      if (state.appPrefs.onboardingCompleted) {
        try { localStorage.setItem('vivo_onboarding_done', '1'); } catch (_) {}
      }
      if (typeof syncOnboardingUi === 'function') syncOnboardingUi();
      const canAutoLaunch = state.canAutoLaunch !== false && Boolean(window.vivoWin || state.canAutoLaunch);
      const autoLaunchChk = document.getElementById('autoLaunchCheck');
      if (autoLaunchChk) {
        autoLaunchChk.checked = Boolean(state.appPrefs.autoLaunch);
        autoLaunchChk.disabled = !canAutoLaunch;
      }
      const autoWlChk = document.getElementById('autoWirelessAdbCheck');
      if (autoWlChk) {
        autoWlChk.checked = state.appPrefs.autoWirelessAdb !== false;
      }
      const autoClipChk = document.getElementById('autoClipCheck');
      if (autoClipChk) {
        autoClipChk.checked = state.appPrefs.autoClipboardSync !== false;
      }
      const clipImgOn = state.appPrefs.clipboardImageSync !== false;
      const clipImgSettingChk = document.getElementById('clipImageSyncSettingCheck');
      if (clipImgSettingChk) clipImgSettingChk.checked = clipImgOn;
      try {
        localStorage.setItem('vivo_auto_clip', state.appPrefs.autoClipboardSync !== false ? '1' : '0');
      } catch (_) {}
      const autoLaunchMinChk = document.getElementById('autoLaunchMinimizedCheck');
      if (autoLaunchMinChk) {
        autoLaunchMinChk.checked = Boolean(state.appPrefs.autoLaunchMinimized);
        autoLaunchMinChk.disabled = !canAutoLaunch || !state.appPrefs.autoLaunch;
      }
      const autoLaunchSub = document.getElementById('autoLaunchSub');
      if (autoLaunchSub) {
        autoLaunchSub.textContent = canAutoLaunch
          ? '登录 Windows 时自动启动 vivo 轻连'
          : '仅桌面客户端 (.exe) 支持开机自启动';
      }
      const demoChk = document.getElementById('demoModeCheck');
      if (demoChk) demoChk.checked = Boolean(state.appPrefs.demoMode);
      try { localStorage.setItem('vivo_demo_mode', state.appPrefs.demoMode ? '1' : '0'); } catch (_) {}
      document.documentElement.setAttribute('data-demo-mode', state.appPrefs.demoMode ? '1' : '0');
      if (typeof syncDemoModeState === 'function') {
        syncDemoModeState({ forceRefresh: prevDemoMode !== state.appPrefs.demoMode });
      }
      if (typeof applySidebarVisibility === 'function') applySidebarVisibility();
      const quitBtn = document.getElementById('btnQuitAppNow');
      if (quitBtn) quitBtn.style.display = window.vivoWin ? '' : 'none';
      if (state.appPrefs.accentSource === 'manual' && (!_manualAccentPendingHex || normalizeHexColor(state.appPrefs.manualAccent || '') === _manualAccentPendingHex)) {
        _manualAccentPendingHex = '';
        _manualAccentLockUntil = 0;
      }
      if (state.appPrefs.wallpaperEnabled && state.appPrefs.accentSource === 'wallpaper' && state.appPrefs.wallpaperAccent) {
        if (_manualAccentPendingHex && Date.now() < _manualAccentLockUntil) {
          state.appPrefs.accentSource = 'manual';
          state.appPrefs.manualAccent = _manualAccentPendingHex;
        } else {
          localStorage.setItem('vivo_accent_color', state.appPrefs.wallpaperAccent);
          localStorage.setItem('vivo_accent_source', 'wallpaper');
          applyAccentColor(state.appPrefs.wallpaperAccent);
        }
      } else if (state.appPrefs.accentSource === 'music') {
        if (_manualAccentPendingHex && Date.now() < _manualAccentLockUntil) {
          state.appPrefs.accentSource = 'manual';
          state.appPrefs.manualAccent = _manualAccentPendingHex;
        } else {
          localStorage.setItem('vivo_accent_source', 'music');
          if (typeof syncGlobalAccentFromMusicCover === 'function') syncGlobalAccentFromMusicCover();
        }
      } else if (state.appPrefs.accentSource === 'windows') {
        if (_manualAccentPendingHex && Date.now() < _manualAccentLockUntil) {
          state.appPrefs.accentSource = 'manual';
          state.appPrefs.manualAccent = _manualAccentPendingHex;
        } else {
          localStorage.setItem('vivo_accent_source', 'windows');
          if (typeof refreshWindowsAccentColor === 'function') refreshWindowsAccentColor({ silent: true });
        }
      } else if (state.appPrefs.accentSource === 'manual' && localStorage.getItem('vivo_accent_source') !== 'manual') {
        const restoreHex = normalizeHexColor(
          state.appPrefs.manualAccent ||
          localStorage.getItem('vivo_manual_accent') ||
          DEFAULT_ACCENT_COLOR
        );
        localStorage.setItem('vivo_accent_color', restoreHex);
        localStorage.setItem('vivo_accent_source', 'manual');
        applyAccentColor(restoreHex);
      }
      if (typeof applyWallpaperUi === 'function') applyWallpaperUi(state.appPrefs);
      if (typeof applyTypographyUi === 'function') applyTypographyUi(state.appPrefs);
      if (typeof applyNotePrefsUi === 'function') {
        const prevSortSig = state.notes ? `${state.notes.sortBy || 'update'}:${state.notes.sortOrder || 'desc'}` : '';
        applyNotePrefsUi(state.appPrefs);
        const nextSortSig = state.notes ? `${state.notes.sortBy || 'update'}:${state.notes.sortOrder || 'desc'}` : '';
        if (prevSortSig && prevSortSig !== nextSortSig && typeof renderNotesList === 'function') {
          renderNotesList();
        }
      }
      if (typeof applyPerformanceUi === 'function') applyPerformanceUi(state.appPrefs);
      if (typeof applyFestivalThemeUi === 'function') applyFestivalThemeUi(state.appPrefs);
      const miAccentSel = document.getElementById('musicAccentModeSelect');
      if (miAccentSel) miAccentSel.value = state.appPrefs.musicAccentMode || 'cover';
      const miPillTextSel = document.getElementById('musicPillTextModeSelect');
      if (miPillTextSel) miPillTextSel.value = state.appPrefs.musicPillTextMode || 'lyric';
      try { localStorage.setItem('vivo_mi_pill_text_mode', state.appPrefs.musicPillTextMode || 'lyric'); } catch (_) {}
      const miStageChk = document.getElementById('musicStageLyricsCheck');
      if (miStageChk) miStageChk.checked = state.appPrefs.musicStageLyricsEnabled !== false;
      try { localStorage.setItem('vivo_mi_stage_lyrics', state.appPrefs.musicStageLyricsEnabled !== false ? '1' : '0'); } catch (_) {}
      const miWordChk = document.getElementById('musicWordLyricsCheck');
      if (miWordChk) miWordChk.checked = state.appPrefs.musicWordLyricsEnabled !== false;
      try { localStorage.setItem('vivo_mi_word_lyrics', state.appPrefs.musicWordLyricsEnabled !== false ? '1' : '0'); } catch (_) {}
      const miStageWrapSel = document.getElementById('musicStageLyricsWrapSelect');
      if (miStageWrapSel) miStageWrapSel.value = state.appPrefs.musicStageLyricsWrap || 'wrap';
      try { localStorage.setItem('vivo_mi_stage_lyrics_wrap', state.appPrefs.musicStageLyricsWrap || 'wrap'); } catch (_) {}
      if (typeof window !== 'undefined' && window.__miReady && typeof updateMusicProgressUi === 'function') {
        updateMusicProgressUi();
      }
      const miVizChk = document.getElementById('musicRealtimeVisualizerCheck');
      if (miVizChk) miVizChk.checked = state.appPrefs.musicRealtimeVisualizer !== false;
      if (typeof applyMusicAccentColor === 'function') applyMusicAccentColor();
      if (typeof applyTitlebarDisplayUi === 'function') applyTitlebarDisplayUi(state.appPrefs);
      if (typeof applyMusicPillStyleUi === 'function') applyMusicPillStyleUi(state.appPrefs);
      if (typeof applyMusicDisplaySizeUi === 'function') applyMusicDisplaySizeUi(state.appPrefs);
      if (typeof applyMusicLyricsStyleUi === 'function') applyMusicLyricsStyleUi(state.appPrefs);
      if (typeof applyMusicLyricsProviderUi === 'function') applyMusicLyricsProviderUi(state.appPrefs);
      if (typeof applyMusicLyricsOffsetUi === 'function') applyMusicLyricsOffsetUi(state.appPrefs.musicLyricsOffsetMs);
      if (typeof syncMusicVisualizer === 'function') syncMusicVisualizer();
      if (typeof updateSettingsCategorySummaries === 'function') updateSettingsCategorySummaries();
    }

    function applyTitlebarDisplayUi(prefs = null) {
      const p = prefs && typeof prefs === 'object' ? prefs : (state.appPrefs || {});
      const searchVisible = p.titlebarSearchVisible !== undefined
        ? Boolean(p.titlebarSearchVisible)
        : (localStorage.getItem('vivo_tb_search_visible') !== '0');
      const aiVisible = p.titlebarAiVisible !== undefined
        ? Boolean(p.titlebarAiVisible)
        : (localStorage.getItem('vivo_tb_ai_visible') !== '0');
      const musicVisible = p.titlebarMusicVisible !== undefined
        ? Boolean(p.titlebarMusicVisible)
        : (localStorage.getItem('vivo_tb_music_visible') !== '0');
      const rawW = p.titlebarSearchWidth !== undefined
        ? Number(p.titlebarSearchWidth)
        : Number(localStorage.getItem('vivo_tb_search_width') || 380);
      const searchWidth = Math.max(220, Math.min(540, Math.round(Number.isFinite(rawW) && rawW > 0 ? rawW : 380)));
      if (state.appPrefs) {
        state.appPrefs.titlebarSearchVisible = searchVisible;
        state.appPrefs.titlebarSearchWidth = searchWidth;
        state.appPrefs.titlebarAiVisible = aiVisible;
        state.appPrefs.titlebarMusicVisible = musicVisible;
      }
      const root = document.documentElement;
      if (root && root.style) {
        root.style.setProperty('--tb-search-width', `${searchWidth}px`);
      }
      try {
        localStorage.setItem('vivo_tb_search_visible', searchVisible ? '1' : '0');
        localStorage.setItem('vivo_tb_search_width', String(searchWidth));
        localStorage.setItem('vivo_tb_ai_visible', aiVisible ? '1' : '0');
        localStorage.setItem('vivo_tb_music_visible', musicVisible ? '1' : '0');
      } catch (_) {}
      const wrap = document.getElementById('globalSearchWrap');
      if (wrap) {
        wrap.classList.toggle('hide-search', !searchVisible);
        wrap.classList.toggle('hide-ai', !aiVisible);
        wrap.classList.toggle('hide-music', !musicVisible);
      }
      const sChk = document.getElementById('titlebarSearchVisibleCheck');
      const aChk = document.getElementById('titlebarAiVisibleCheck');
      const mChk = document.getElementById('titlebarMusicVisibleCheck');
      const wEl = document.getElementById('titlebarSearchWidthRange');
      const wVal = document.getElementById('titlebarSearchWidthVal');
      if (sChk) sChk.checked = searchVisible;
      if (aChk) aChk.checked = aiVisible;
      if (mChk) mChk.checked = musicVisible;
      if (wEl) {
        wEl.value = String(searchWidth);
        wEl.disabled = !searchVisible;
      }
      if (wVal) wVal.textContent = searchWidth === 380 ? '380 px (默认)' : `${searchWidth} px`;
      if (!searchVisible && typeof globalSearchState !== 'undefined' && globalSearchState && globalSearchState.open && typeof closeGlobalSearch === 'function') {
        closeGlobalSearch();
      }
      if (!musicVisible && typeof musicIslandUi !== 'undefined' && musicIslandUi && musicIslandUi.open && typeof closeMusicIsland === 'function') {
        closeMusicIsland();
      }
      if (typeof window !== 'undefined' && window.__miReady && typeof syncMusicPillMarquee === 'function') {
        syncMusicPillMarquee(true);
      }
    }

    function onTitlebarSearchWidthInput() {
      const searchWidth = Number(document.getElementById('titlebarSearchWidthRange')?.value ?? 380);
      applyTitlebarDisplayUi({ titlebarSearchWidth: searchWidth });
    }

    async function commitTitlebarSearchWidth() {
      const searchWidth = Number(document.getElementById('titlebarSearchWidthRange')?.value ?? 380);
      try {
        const res = await updateAppPrefs({ titlebarSearchWidth: searchWidth });
        if (res && res.prefs) applyTitlebarDisplayUi(res.prefs);
      } catch (err) {
        showErrorToast('保存全局搜索栏宽度失败', err);
      }
    }

    async function setTitlebarVisibility(kind, enabled) {
      const on = Boolean(enabled);
      const map = {
        search: { key: 'titlebarSearchVisible', chkId: 'titlebarSearchVisibleCheck', label: '全局搜索栏' },
        ai: { key: 'titlebarAiVisible', chkId: 'titlebarAiVisibleCheck', label: 'AI 助手按钮' },
        music: { key: 'titlebarMusicVisible', chkId: 'titlebarMusicVisibleCheck', label: '音乐显示横条' },
      };
      const entry = map[kind];
      if (!entry) return;
      const chk = document.getElementById(entry.chkId);
      try {
        const res = await updateAppPrefs({ [entry.key]: on });
        applyTitlebarDisplayUi((res && res.prefs) || { [entry.key]: on });
        showToast(on ? `已显示${entry.label}` : `已隐藏${entry.label}`);
      } catch (err) {
        if (chk) chk.checked = state.appPrefs ? state.appPrefs[entry.key] !== false : true;
        showErrorToast(`保存${entry.label}显示设置失败`, err);
      }
    }

    async function resetTitlebarDisplay() {
      try {
        const defaults = {
          titlebarSearchVisible: true,
          titlebarAiVisible: true,
          titlebarMusicVisible: true,
        };
        const res = await updateAppPrefs(defaults);
        applyTitlebarDisplayUi((res && res.prefs) || defaults);
        showToast('已恢复标题栏功能默认显示');
      } catch (err) {
        showErrorToast('恢复标题栏功能默认显示失败', err);
      }
    }

    async function resetTitlebarSearchWidth() {
      try {
        const res = await updateAppPrefs({ titlebarSearchWidth: 380 });
        applyTitlebarDisplayUi((res && res.prefs) || { titlebarSearchWidth: 380 });
        showToast('已恢复全局搜索栏默认宽度');
      } catch (err) {
        showErrorToast('恢复全局搜索栏默认宽度失败', err);
      }
    }

    function applyMusicDisplaySizeUi(prefs = null) {
      const p = prefs && typeof prefs === 'object' ? prefs : (state.appPrefs || {});
      const rawW = p.musicPillWidth !== undefined ? Number(p.musicPillWidth) : Number(localStorage.getItem('vivo_mi_pill_width') || 240);
      const rawS = p.musicPanelScale !== undefined ? Number(p.musicPanelScale) : Number(localStorage.getItem('vivo_mi_panel_scale') || 100);
      const rawLS = p.musicStageLyricsScale !== undefined ? Number(p.musicStageLyricsScale) : Number(localStorage.getItem('vivo_mi_stage_lyrics_scale') || 100);
      const rawIn = p.musicStageLyricsInset !== undefined ? Number(p.musicStageLyricsInset) : Number(localStorage.getItem('vivo_mi_stage_lyrics_inset') || 0);
      const rawVIn = p.musicStageLyricsVInset !== undefined ? Number(p.musicStageLyricsVInset) : Number(localStorage.getItem('vivo_mi_stage_lyrics_v_inset') || 0);
      const pillWidth = Math.max(160, Math.min(380, Math.round(Number.isFinite(rawW) && rawW > 0 ? rawW : 240)));
      const panelScale = Math.max(80, Math.min(135, Math.round(Number.isFinite(rawS) && rawS > 0 ? rawS : 100)));
      const stageLyricsScale = Math.max(70, Math.min(160, Math.round(Number.isFinite(rawLS) && rawLS > 0 ? rawLS : 100)));
      const stageLyricsInset = Math.max(0, Math.min(100, Math.round(Number.isFinite(rawIn) ? rawIn : 0)));
      const stageLyricsVInset = Math.max(0, Math.min(100, Math.round(Number.isFinite(rawVIn) ? rawVIn : 0)));
      if (state.appPrefs) {
        state.appPrefs.musicPillWidth = pillWidth;
        state.appPrefs.musicPanelScale = panelScale;
        state.appPrefs.musicStageLyricsScale = stageLyricsScale;
        state.appPrefs.musicStageLyricsInset = stageLyricsInset;
        state.appPrefs.musicStageLyricsVInset = stageLyricsVInset;
      }
      const root = document.documentElement;
      if (root && root.style) {
        root.style.setProperty('--mi-pill-width', `${pillWidth}px`);
        root.style.setProperty('--mi-panel-scale', String((panelScale / 100).toFixed(2)));
      }
      try {
        localStorage.setItem('vivo_mi_pill_width', String(pillWidth));
        localStorage.setItem('vivo_mi_panel_scale', String(panelScale));
        localStorage.setItem('vivo_mi_stage_lyrics_scale', String(stageLyricsScale));
        localStorage.setItem('vivo_mi_stage_lyrics_inset', String(stageLyricsInset));
        localStorage.setItem('vivo_mi_stage_lyrics_v_inset', String(stageLyricsVInset));
      } catch (_) {}
      const wEl = document.getElementById('musicPillWidthRange');
      const wVal = document.getElementById('musicPillWidthVal');
      const sEl = document.getElementById('musicPanelScaleRange');
      const sVal = document.getElementById('musicPanelScaleVal');
      const lsEl = document.getElementById('musicStageLyricsScaleRange');
      const lsVal = document.getElementById('musicStageLyricsScaleVal');
      const inEl = document.getElementById('musicStageLyricsInsetRange');
      const inVal = document.getElementById('musicStageLyricsInsetVal');
      const vinEl = document.getElementById('musicStageLyricsVInsetRange');
      const vinVal = document.getElementById('musicStageLyricsVInsetVal');
      if (wEl) wEl.value = String(pillWidth);
      if (wVal) wVal.textContent = pillWidth === 240 ? '240 px (默认)' : `${pillWidth} px`;
      if (sEl) sEl.value = String(panelScale);
      if (sVal) sVal.textContent = panelScale === 100 ? '100% (默认)' : `${panelScale}%`;
      if (lsEl) lsEl.value = String(stageLyricsScale);
      if (lsVal) lsVal.textContent = stageLyricsScale === 100 ? '100% (默认)' : `${stageLyricsScale}%`;
      if (inEl) inEl.value = String(stageLyricsInset);
      if (inVal) inVal.textContent = stageLyricsInset === 0 ? '0% (默认)' : `${stageLyricsInset}%`;
      if (vinEl) vinEl.value = String(stageLyricsVInset);
      if (vinVal) vinVal.textContent = stageLyricsVInset === 0 ? '0% (默认)' : `${stageLyricsVInset}%`;
      if (typeof window !== 'undefined' && window.__miReady) {
        if (typeof syncMusicPillMarquee === 'function') syncMusicPillMarquee(true);
        if (typeof syncMusicTitleMarquee === 'function') syncMusicTitleMarquee(true);
        if (typeof syncMusicStageLayout === 'function') syncMusicStageLayout();
        if (typeof syncMusicRnpLayout === 'function') syncMusicRnpLayout();
      }
    }

    function onMusicDisplaySizeInput() {
      const pillWidth = Number(document.getElementById('musicPillWidthRange')?.value ?? 240);
      const panelScale = Number(document.getElementById('musicPanelScaleRange')?.value ?? 100);
      const stageLyricsScale = Number(document.getElementById('musicStageLyricsScaleRange')?.value ?? 100);
      const stageLyricsInset = Number(document.getElementById('musicStageLyricsInsetRange')?.value ?? 0);
      const stageLyricsVInset = Number(document.getElementById('musicStageLyricsVInsetRange')?.value ?? 0);
      applyMusicDisplaySizeUi({
        musicPillWidth: pillWidth,
        musicPanelScale: panelScale,
        musicStageLyricsScale: stageLyricsScale,
        musicStageLyricsInset: stageLyricsInset,
        musicStageLyricsVInset: stageLyricsVInset,
      });
    }

    async function commitMusicDisplaySize() {
      const pillWidth = Number(document.getElementById('musicPillWidthRange')?.value ?? 240);
      const panelScale = Number(document.getElementById('musicPanelScaleRange')?.value ?? 100);
      const stageLyricsScale = Number(document.getElementById('musicStageLyricsScaleRange')?.value ?? 100);
      const stageLyricsInset = Number(document.getElementById('musicStageLyricsInsetRange')?.value ?? 0);
      const stageLyricsVInset = Number(document.getElementById('musicStageLyricsVInsetRange')?.value ?? 0);
      try {
        const res = await updateAppPrefs({
          musicPillWidth: pillWidth,
          musicPanelScale: panelScale,
          musicStageLyricsScale: stageLyricsScale,
          musicStageLyricsInset: stageLyricsInset,
          musicStageLyricsVInset: stageLyricsVInset,
        });
        if (res && res.prefs) applyMusicDisplaySizeUi(res.prefs);
      } catch (err) {
        showErrorToast('保存音乐显示大小失败', err);
      }
    }

    async function resetMusicDisplaySize() {
      try {
        const defaults = {
          musicPillWidth: 240,
          musicPanelScale: 100,
          musicStageLyricsScale: 100,
          musicStageLyricsInset: 0,
          musicStageLyricsVInset: 0,
          musicRnpCurvature: 30,
          musicRnpFontSize: 51,
          musicRnpGap: 208,
          musicBackdropDim: 50,
        };
        const res = await updateAppPrefs(defaults);
        const applied = (res && res.prefs) || { ...(state.appPrefs || {}), ...defaults };
        applyMusicDisplaySizeUi(applied);
        if (typeof applyMusicLyricsStyleUi === 'function') applyMusicLyricsStyleUi(applied);
        showToast('已恢复音乐显示默认大小');
      } catch (err) {
        showErrorToast('恢复默认大小失败', err);
      }
    }

    function applyMusicLyricsStyleUi(prefs = null) {
      const p = prefs && typeof prefs === 'object' ? prefs : (state.appPrefs || {});
      const style = p.musicLyricsStyle === 'style2' ? 'style2' : 'style1';
      const isStyle2 = style === 'style2';
      const zoom = p.musicRnpZoom !== false;
      const rotate = p.musicRnpRotate !== false;
      const stagger = p.musicRnpStagger !== false;
      const curvature = Math.max(10, Math.min(80, Math.round(Number.isFinite(Number(p.musicRnpCurvature)) ? Number(p.musicRnpCurvature) : 30)));
      const fontSize = Math.max(16, Math.min(84, Math.round(Number.isFinite(Number(p.musicRnpFontSize)) ? Number(p.musicRnpFontSize) : 51)));
      const gap = Math.max(0, Math.min(360, Math.round(Number.isFinite(Number(p.musicRnpGap)) ? Number(p.musicRnpGap) : 208)));
      const backdropDim = Math.max(0, Math.min(100, Math.round(Number.isFinite(Number(p.musicBackdropDim)) ? Number(p.musicBackdropDim) : 50)));
      const karaokeAnim = (p.musicRnpKaraokeAnim === 'off' || p.musicRnpKaraokeAnim === 'slide' || p.musicRnpKaraokeAnim === 'float')
        ? p.musicRnpKaraokeAnim
        : 'float';

      if (typeof document !== 'undefined' && document.documentElement && document.documentElement.style) {
        document.documentElement.style.setProperty('--mi-dim-k', (backdropDim / 100).toFixed(3));
      }

      try {
        localStorage.setItem('vivo_mi_lyrics_style', style);
        localStorage.setItem('vivo_mi_rnp_zoom', zoom ? '1' : '0');
        localStorage.setItem('vivo_mi_rnp_rotate', rotate ? '1' : '0');
        localStorage.setItem('vivo_mi_rnp_curvature', String(curvature));
        localStorage.setItem('vivo_mi_rnp_karaoke_anim', karaokeAnim);
        localStorage.setItem('vivo_mi_rnp_stagger', stagger ? '1' : '0');
        localStorage.setItem('vivo_mi_rnp_font_size', String(fontSize));
        localStorage.setItem('vivo_mi_rnp_gap', String(gap));
        localStorage.setItem('vivo_mi_backdrop_dim', String(backdropDim));
      } catch (_) {}

      const b1 = document.getElementById('musicLyricsStyle1Btn');
      const b2 = document.getElementById('musicLyricsStyle2Btn');
      if (b1) b1.classList.toggle('active', !isStyle2);
      if (b2) b2.classList.toggle('active', isStyle2);

      const g1 = document.getElementById('musicStyle1Options');
      const g2 = document.getElementById('musicStyle2Options');
      if (g1) g1.style.display = isStyle2 ? 'none' : '';
      if (g2) g2.style.display = isStyle2 ? '' : 'none';

      const zoomChk = document.getElementById('musicRnpZoomCheck');
      if (zoomChk) zoomChk.checked = zoom;
      const rotChk = document.getElementById('musicRnpRotateCheck');
      if (rotChk) rotChk.checked = rotate;
      const stagChk = document.getElementById('musicRnpStaggerCheck');
      if (stagChk) stagChk.checked = stagger;

      const curvRow = document.getElementById('musicRnpCurvatureRow');
      if (curvRow) curvRow.classList.toggle('is-disabled', !rotate);
      const curvRange = document.getElementById('musicRnpCurvatureRange');
      if (curvRange && String(curvRange.value) !== String(curvature)) curvRange.value = String(curvature);
      const curvVal = document.getElementById('musicRnpCurvatureVal');
      if (curvVal) curvVal.textContent = curvature === 30 ? '30 (默认)' : String(curvature);

      const fsRange = document.getElementById('musicRnpFontSizeRange');
      if (fsRange && String(fsRange.value) !== String(fontSize)) fsRange.value = String(fontSize);
      const fsVal = document.getElementById('musicRnpFontSizeVal');
      if (fsVal) fsVal.textContent = fontSize === 51 ? '51 px (默认)' : `${fontSize} px`;

      const gapRange = document.getElementById('musicRnpGapRange');
      if (gapRange && String(gapRange.value) !== String(gap)) gapRange.value = String(gap);
      const gapVal = document.getElementById('musicRnpGapVal');
      if (gapVal) gapVal.textContent = gap === 208 ? '208 px (默认)' : `${gap} px`;

      const dimRange = document.getElementById('musicBackdropDimRange');
      if (dimRange && String(dimRange.value) !== String(backdropDim)) dimRange.value = String(backdropDim);
      const dimVal = document.getElementById('musicBackdropDimVal');
      if (dimVal) dimVal.textContent = backdropDim === 50 ? '50% (默认)' : `${backdropDim}%`;

      const kOff = document.getElementById('musicRnpKaraokeOff');
      const kFloat = document.getElementById('musicRnpKaraokeFloat');
      const kSlide = document.getElementById('musicRnpKaraokeSlide');
      if (kOff) kOff.classList.toggle('active', karaokeAnim === 'off');
      if (kFloat) kFloat.classList.toggle('active', karaokeAnim === 'float');
      if (kSlide) kSlide.classList.toggle('active', karaokeAnim === 'slide');

      if (typeof window !== 'undefined' && window.__miReady && typeof syncMusicDisplayModeUi === 'function') {
        syncMusicDisplayModeUi();
      }
    }

    function applyMusicLyricsProviderUi(prefs = null) {
      const p = prefs && typeof prefs === 'object' ? prefs : (state.appPrefs || {});
      const raw = String(p.musicLyricsProvider || localStorage.getItem('vivo_mi_lyrics_provider') || 'auto').trim().toLowerCase();
      const valid = ['auto', 'netease', 'kugou', 'qq', 'lrclib'];
      const provider = valid.includes(raw) ? raw : 'auto';
      try {
        localStorage.setItem('vivo_mi_lyrics_provider', provider);
      } catch (_) {}
      const sel = document.getElementById('musicLyricsProviderSelect');
      if (sel && sel.value !== provider) sel.value = provider;
      if (typeof updateMusicLyricsSourceHint === 'function') updateMusicLyricsSourceHint();
    }

    async function setMusicLyricsProvider(provider) {
      const raw = String(provider || 'auto').trim().toLowerCase();
      const valid = ['auto', 'netease', 'kugou', 'qq', 'lrclib'];
      const next = valid.includes(raw) ? raw : 'auto';
      try {
        const res = await updateAppPrefs({ musicLyricsProvider: next });
        applyMusicLyricsProviderUi((res && res.prefs) || { ...(state.appPrefs || {}), musicLyricsProvider: next });
        const labelMap = {
          auto: '自动匹配',
          netease: '网易云音乐',
          kugou: '酷狗音乐',
          qq: 'QQ 音乐',
          lrclib: 'LRCLIB',
        };
        showToast(`已切换歌词搜索源为「${labelMap[next] || next}」，正在重新匹配`);
      } catch (err) {
        applyMusicLyricsProviderUi(state.appPrefs);
        showErrorToast('保存歌词搜索源失败', err);
      }
    }

    async function setMusicLyricsStyle(style) {
      const next = style === 'style2' ? 'style2' : 'style1';
      try {
        const res = await updateAppPrefs({ musicLyricsStyle: next });
        applyMusicLyricsStyleUi((res && res.prefs) || { ...(state.appPrefs || {}), musicLyricsStyle: next });
        showToast(next === 'style2' ? '已切换为展开歌词样式 2（弧形滚动）' : '已切换为展开歌词样式 1');
      } catch (err) {
        applyMusicLyricsStyleUi(state.appPrefs);
        showErrorToast('保存展开歌词样式失败', err);
      }
    }

    async function setMusicRnpOption(key, val) {
      if (!['musicRnpZoom', 'musicRnpRotate', 'musicRnpStagger'].includes(key)) return;
      const on = Boolean(val);
      try {
        const res = await updateAppPrefs({ [key]: on });
        applyMusicLyricsStyleUi((res && res.prefs) || { ...(state.appPrefs || {}), [key]: on });
      } catch (err) {
        applyMusicLyricsStyleUi(state.appPrefs);
        showErrorToast('保存歌词样式 2 选项失败', err);
      }
    }

    async function setMusicRnpKaraokeAnim(mode) {
      const next = (mode === 'off' || mode === 'slide' || mode === 'float') ? mode : 'float';
      try {
        const res = await updateAppPrefs({ musicRnpKaraokeAnim: next });
        applyMusicLyricsStyleUi((res && res.prefs) || { ...(state.appPrefs || {}), musicRnpKaraokeAnim: next });
      } catch (err) {
        applyMusicLyricsStyleUi(state.appPrefs);
        showErrorToast('保存逐字动画设置失败', err);
      }
    }

    function onMusicRnpSliderInput() {
      const curv = Math.max(10, Math.min(80, Math.round(Number(document.getElementById('musicRnpCurvatureRange')?.value ?? 30))));
      const fs = Math.max(16, Math.min(84, Math.round(Number(document.getElementById('musicRnpFontSizeRange')?.value ?? 51))));
      const gap = Math.max(0, Math.min(360, Math.round(Number(document.getElementById('musicRnpGapRange')?.value ?? 208))));
      const curvVal = document.getElementById('musicRnpCurvatureVal');
      if (curvVal) curvVal.textContent = curv === 30 ? '30 (默认)' : String(curv);
      const fsVal = document.getElementById('musicRnpFontSizeVal');
      if (fsVal) fsVal.textContent = fs === 51 ? '51 px (默认)' : `${fs} px`;
      const gapVal = document.getElementById('musicRnpGapVal');
      if (gapVal) gapVal.textContent = gap === 208 ? '208 px (默认)' : `${gap} px`;
      if (state.appPrefs) {
        state.appPrefs.musicRnpCurvature = curv;
        state.appPrefs.musicRnpFontSize = fs;
        state.appPrefs.musicRnpGap = gap;
      }
      try {
        localStorage.setItem('vivo_mi_rnp_curvature', String(curv));
        localStorage.setItem('vivo_mi_rnp_font_size', String(fs));
        localStorage.setItem('vivo_mi_rnp_gap', String(gap));
      } catch (_) {}
      if (typeof window !== 'undefined' && window.__miReady) {
        if (typeof syncMusicRnpLayout === 'function') syncMusicRnpLayout();
        if (typeof renderMusicRnpLyrics === 'function') {
          renderMusicRnpLyrics(getInterpolatedMusicPosMs(), { instant: true, force: true });
        }
      }
    }

    async function commitMusicRnpSliders() {
      const curv = Math.max(10, Math.min(80, Math.round(Number(document.getElementById('musicRnpCurvatureRange')?.value ?? 30))));
      const fs = Math.max(16, Math.min(84, Math.round(Number(document.getElementById('musicRnpFontSizeRange')?.value ?? 51))));
      const gap = Math.max(0, Math.min(360, Math.round(Number(document.getElementById('musicRnpGapRange')?.value ?? 208))));
      try {
        const res = await updateAppPrefs({ musicRnpCurvature: curv, musicRnpFontSize: fs, musicRnpGap: gap });
        if (res && res.prefs) applyMusicLyricsStyleUi(res.prefs);
      } catch (err) {
        showErrorToast('保存歌词样式 2 参数失败', err);
      }
    }

    function onMusicBackdropDimInput() {
      const dim = Math.max(0, Math.min(100, Math.round(Number(document.getElementById('musicBackdropDimRange')?.value ?? 50))));
      const dimVal = document.getElementById('musicBackdropDimVal');
      if (dimVal) dimVal.textContent = dim === 50 ? '50% (默认)' : `${dim}%`;
      if (typeof document !== 'undefined' && document.documentElement && document.documentElement.style) {
        document.documentElement.style.setProperty('--mi-dim-k', (dim / 100).toFixed(3));
      }
      if (state.appPrefs) state.appPrefs.musicBackdropDim = dim;
      try { localStorage.setItem('vivo_mi_backdrop_dim', String(dim)); } catch (_) {}
    }

    async function commitMusicBackdropDim() {
      const dim = Math.max(0, Math.min(100, Math.round(Number(document.getElementById('musicBackdropDimRange')?.value ?? 50))));
      try {
        const res = await updateAppPrefs({ musicBackdropDim: dim });
        if (res && res.prefs) applyMusicLyricsStyleUi(res.prefs);
      } catch (err) {
        showErrorToast('保存背景渐晕强度失败', err);
      }
    }

    function getMusicLyricsOffsetMs() {
      let raw = 0;
      if (state.appPrefs && state.appPrefs.musicLyricsOffsetMs !== undefined && Number.isFinite(Number(state.appPrefs.musicLyricsOffsetMs))) {
        raw = Number(state.appPrefs.musicLyricsOffsetMs);
      } else {
        try {
          const saved = Number(localStorage.getItem('vivo_mi_lyrics_offset_ms'));
          if (Number.isFinite(saved)) raw = saved;
        } catch (_) {}
      }
      const clamped = Math.max(-5000, Math.min(5000, raw));
      const snapped = Math.round(clamped / 100) * 100;
      return snapped === 0 ? 0 : snapped;
    }

    function getLyricSyncedPosMs(rawPosMs) {
      return Math.max(0, (Number(rawPosMs) || 0) - getMusicLyricsOffsetMs());
    }

    function formatMusicLyricsOffsetLabel(ms) {
      const snapped = Math.round(Math.max(-5000, Math.min(5000, Number(ms) || 0)) / 100) * 100 || 0;
      if (snapped === 0) return '0.0 s (默认)';
      const sec = (snapped / 1000).toFixed(1);
      return snapped > 0 ? `+${sec} s (延后)` : `${sec} s (提前)`;
    }

    function applyMusicLyricsOffsetUi(offsetMs) {
      const raw = offsetMs !== undefined && Number.isFinite(Number(offsetMs))
        ? Number(offsetMs)
        : getMusicLyricsOffsetMs();
      const snapped = Math.round(Math.max(-5000, Math.min(5000, raw)) / 100) * 100 || 0;
      if (state.appPrefs) state.appPrefs.musicLyricsOffsetMs = snapped;
      try { localStorage.setItem('vivo_mi_lyrics_offset_ms', String(snapped)); } catch (_) {}
      const rng = document.getElementById('musicLyricsOffsetRange');
      const valEl = document.getElementById('musicLyricsOffsetVal');
      if (rng) rng.value = String(snapped);
      if (valEl) valEl.textContent = formatMusicLyricsOffsetLabel(snapped);
      if (typeof window !== 'undefined' && window.__miReady) {
        const curPos = getInterpolatedMusicPosMs();
        if (typeof renderMusicLyrics === 'function') renderMusicLyrics(curPos, { instant: true });
        if (typeof syncMusicStageLyrics === 'function') syncMusicStageLyrics(curPos, { force: true });
        if (typeof updateMusicProgressUi === 'function') updateMusicProgressUi();
      }
    }

    function onMusicLyricsOffsetInput() {
      const val = Number(document.getElementById('musicLyricsOffsetRange')?.value ?? 0);
      applyMusicLyricsOffsetUi(val);
    }

    async function commitMusicLyricsOffset(explicitMs = undefined) {
      const raw = explicitMs !== undefined
        ? Number(explicitMs)
        : Number(document.getElementById('musicLyricsOffsetRange')?.value ?? 0);
      const snapped = Math.round(Math.max(-5000, Math.min(5000, Number.isFinite(raw) ? raw : 0)) / 100) * 100 || 0;
      try {
        const res = await updateAppPrefs({ musicLyricsOffsetMs: snapped });
        applyMusicLyricsOffsetUi((res && res.prefs && res.prefs.musicLyricsOffsetMs !== undefined) ? res.prefs.musicLyricsOffsetMs : snapped);
      } catch (err) {
        showErrorToast('保存歌词延迟设置失败', err);
      }
    }

    async function stepMusicLyricsOffset(deltaMs) {
      const next = Math.max(-5000, Math.min(5000, getMusicLyricsOffsetMs() + (Number(deltaMs) || 0)));
      applyMusicLyricsOffsetUi(next);
      await commitMusicLyricsOffset(next);
    }

    async function resetMusicLyricsOffset() {
      applyMusicLyricsOffsetUi(0);
      await commitMusicLyricsOffset(0);
      showToast('已恢复默认歌词延迟 (0.0 s)');
    }

    async function setMusicStageLyricsWrap(mode) {
      const next = mode === 'nowrap' ? 'nowrap' : 'wrap';
      try {
        await updateAppPrefs({ musicStageLyricsWrap: next });
        if (typeof window !== 'undefined' && window.__miReady && typeof syncMusicStageLayout === 'function') {
          syncMusicStageLayout();
        }
        showToast(next === 'nowrap' ? '底部超长歌词已设为单行横向显示' : '底部超长歌词已设为往下多行换行');
      } catch (err) {
        showErrorToast('保存底部歌词换行方式失败', err);
      }
    }

    async function setMusicAccentMode(mode) {
      const next = mode === 'app' ? 'app' : 'cover';
      try {
        await updateAppPrefs({ musicAccentMode: next });
        if (typeof applyMusicAccentColor === 'function') applyMusicAccentColor();
        showToast(next === 'cover' ? '音乐显示配色已设为歌曲封面取色' : '音乐显示配色已跟随软件主题色');
      } catch (err) {
        showErrorToast('保存音乐显示配色失败', err);
      }
    }

    function applyMusicPillStyleUi(prefs = null) {
      const p = prefs && typeof prefs === 'object' ? prefs : (state.appPrefs || {});
      const raw = p.musicPillStyle !== undefined
        ? p.musicPillStyle
        : localStorage.getItem('vivo_mi_pill_style');
      const style = raw === 'compact' ? 'compact' : 'detailed';
      if (state.appPrefs) state.appPrefs.musicPillStyle = style;
      try { localStorage.setItem('vivo_mi_pill_style', style); } catch (_) {}
      const wrap = document.getElementById('globalSearchWrap');
      if (wrap) wrap.classList.toggle('mi-pill-compact', style === 'compact');
      const detBtn = document.getElementById('musicPillStyleDetailed');
      const cmpBtn = document.getElementById('musicPillStyleCompact');
      if (detBtn) detBtn.classList.toggle('active', style !== 'compact');
      if (cmpBtn) cmpBtn.classList.toggle('active', style === 'compact');
      const wEl = document.getElementById('musicPillWidthRange');
      if (wEl) wEl.disabled = style === 'compact';
      if (typeof window !== 'undefined' && window.__miReady && style === 'detailed' && typeof syncMusicPillMarquee === 'function') {
        syncMusicPillMarquee(true);
      }
    }

    async function setMusicPillStyle(style) {
      const next = style === 'compact' ? 'compact' : 'detailed';
      try {
        const res = await updateAppPrefs({ musicPillStyle: next });
        applyMusicPillStyleUi((res && res.prefs) || { musicPillStyle: next });
        showToast(next === 'compact' ? '音乐显示方式已设为简洁' : '音乐显示方式已设为详细');
      } catch (err) {
        showErrorToast('保存音乐显示方式失败', err);
      }
    }

    async function setMusicPillTextMode(mode) {
      const next = mode === 'title' ? 'title' : 'lyric';
      try {
        await updateAppPrefs({ musicPillTextMode: next });
        if (typeof window !== 'undefined' && window.__miReady && typeof updateMusicProgressUi === 'function') {
          updateMusicProgressUi();
        }
        showToast(next === 'title' ? '顶部音乐显示已设为显示歌名' : '顶部音乐显示已设为显示歌词');
      } catch (err) {
        showErrorToast('保存顶部音乐显示内容失败', err);
      }
    }

    async function setMusicStageLyricsEnabled(enabled) {
      const on = Boolean(enabled);
      const chk = document.getElementById('musicStageLyricsCheck');
      try {
        await updateAppPrefs({ musicStageLyricsEnabled: on });
        if (typeof window !== 'undefined' && window.__miReady && typeof syncMusicStageLyrics === 'function') {
          syncMusicStageLyrics(getInterpolatedMusicPosMs(), { force: true });
        }
        showToast(on ? '已开启展开底部交替歌词' : '已关闭展开底部交替歌词');
      } catch (err) {
        if (chk) chk.checked = state.appPrefs ? state.appPrefs.musicStageLyricsEnabled !== false : true;
        showErrorToast('保存展开底部交替歌词设置失败', err);
      }
    }

    async function setMusicWordLyricsEnabled(enabled) {
      const on = Boolean(enabled);
      const chk = document.getElementById('musicWordLyricsCheck');
      try {
        await updateAppPrefs({ musicWordLyricsEnabled: on });
        if (typeof window !== 'undefined' && window.__miReady) {
          const posMs = typeof getInterpolatedMusicPosMs === 'function' ? getInterpolatedMusicPosMs() : 0;
          if (typeof renderMusicLyrics === 'function') renderMusicLyrics(posMs, { instant: true });
          if (typeof syncMusicStageLyrics === 'function') syncMusicStageLyrics(posMs, { force: true });
          if (typeof syncKaraokeRaf === 'function') syncKaraokeRaf();
        }
        showToast(on ? '已开启逐字歌词显示' : '已关闭逐字歌词显示');
      } catch (err) {
        if (chk) chk.checked = state.appPrefs ? state.appPrefs.musicWordLyricsEnabled !== false : true;
        showErrorToast('保存逐字歌词显示设置失败', err);
      }
    }

    async function setMusicRealtimeVisualizer(enabled) {
      const on = Boolean(enabled);
      const chk = document.getElementById('musicRealtimeVisualizerCheck');
      try {
        await updateAppPrefs({ musicRealtimeVisualizer: on });
        if (typeof syncMusicVisualizer === 'function') syncMusicVisualizer();
        showToast(on ? '已开启音乐显示实时音频频谱' : '已切换为柔和拟真波浪');
      } catch (err) {
        if (chk) chk.checked = state.appPrefs ? state.appPrefs.musicRealtimeVisualizer !== false : true;
        showErrorToast('保存频谱设置失败', err);
      }
    }

    async function setLargeFileWarnEnabled(enabled) {
      try {
        await updateAppPrefs({ largeFileWarnEnabled: Boolean(enabled) });
        showToast(enabled ? '已开启 > 5 GB 大文件传输提醒' : '已关闭大文件传输提醒');
      } catch (err) {
        showToast(`保存失败: ${err.message}`);
      }
    }

    function resolveLargeFileConfirm(accepted) {
      const noRemindEl = document.getElementById('largeFileNoRemindCheck');
      const disableFuture = Boolean(accepted && noRemindEl && noRemindEl.checked);
      if (noRemindEl) noRemindEl.checked = false;
      closeModalEl('largeFileConfirmModal');
      const fn = _largeFileConfirmResolver;
      _largeFileConfirmResolver = null;
      if (disableFuture) {
        state.appPrefs.largeFileWarnEnabled = false;
        const warnChk = document.getElementById('largeFileWarnCheck');
        if (warnChk) warnChk.checked = false;
        updateAppPrefs({ largeFileWarnEnabled: false }).catch(() => {});
      }
      if (fn) fn(Boolean(accepted));
    }

    function confirmLargeFileTransfer({ direction = 'send', targetLabel = '', items = [] } = {}) {
      if (state.appPrefs && state.appPrefs.largeFileWarnEnabled === false) {
        return Promise.resolve(true);
      }
      const list = Array.isArray(items) ? items : [];
      const totalBytes = list.reduce((sum, it) => sum + (Number(it && (it.size || it.fileSize)) || 0), 0);
      const maxBytes = list.reduce((mx, it) => Math.max(mx, Number(it && (it.size || it.fileSize)) || 0), 0);
      if (Math.max(totalBytes, maxBytes) <= LARGE_FILE_WARN_BYTES) {
        return Promise.resolve(true);
      }
      const modal = document.getElementById('largeFileConfirmModal');
      const sumEl = document.getElementById('largeFileConfirmSummary');
      const listEl = document.getElementById('largeFileConfirmList');
      const noRemindEl = document.getElementById('largeFileNoRemindCheck');
      const dirText = direction === 'receive'
        ? `即将从「${targetLabel || '设备'}」接收大文件`
        : `即将发送大文件至「${targetLabel || '设备'}」`;
      if (!modal) {
        return Promise.resolve(confirm(`${dirText}（共 ${formatBytes(totalBytes)}，${list.length} 项），确认继续传输？`));
      }
      if (sumEl) {
        sumEl.textContent = `${dirText}（共 ${list.length} 项，总计 ${formatBytes(totalBytes)}）`;
      }
      if (listEl) {
        const preview = list.slice(0, 8).map((it) => {
          const nm = (it && (it.name || it.fileName || it.path)) || '文件';
          const sz = Number(it && (it.size || it.fileSize)) || 0;
          return `<div>• ${escapeHtml(nm)}${sz > 0 ? ` (${escapeHtml(formatBytes(sz))})` : ''}</div>`;
        });
        if (list.length > 8) preview.push(`<div>…等共 ${list.length} 项</div>`);
        listEl.innerHTML = preview.join('');
      }
      if (noRemindEl) noRemindEl.checked = false;
      openModalEl(modal);
      return new Promise((resolve) => {
        if (_largeFileConfirmResolver) {
          _largeFileConfirmResolver(false);
        }
        _largeFileConfirmResolver = resolve;
      });
    }

    async function updateAppPrefs(patch) {
      const res = await api('/api/app/prefs', 'POST', patch);
      if (res && typeof res.canToggleGpuAcceleration === 'boolean') state.canToggleGpuAcceleration = res.canToggleGpuAcceleration;
      if (res && typeof res.gpuDisabledAtLaunch === 'boolean') state.gpuDisabledAtLaunch = res.gpuDisabledAtLaunch;
      if (res && res.prefs) applyAppPrefs(res.prefs);
      return res;
    }

    async function setAnimationsEnabled(enabled) {
      const on = Boolean(enabled);
      const chk = document.getElementById('animationsEnabledCheck');
      try {
        await updateAppPrefs({ animationsEnabled: on });
        showToast(on ? '已开启软件动画' : '已关闭软件动画');
      } catch (err) {
        if (chk) chk.checked = state.appPrefs ? state.appPrefs.animationsEnabled !== false : true;
        showErrorToast('保存动画设置失败', err);
      }
    }

    async function setTouchGlowEnabled(enabled) {
      const on = Boolean(enabled);
      const chk = document.getElementById('touchGlowEnabledCheck');
      try {
        await updateAppPrefs({ touchGlowEnabled: on });
        showToast(on ? '已开启背景板触摸光效' : '已关闭背景板触摸光效');
      } catch (err) {
        if (chk) chk.checked = state.appPrefs ? state.appPrefs.touchGlowEnabled !== false : true;
        showErrorToast('保存触摸光效设置失败', err);
      }
    }

    async function setCameraAutoPreviewOnStart(enabled) {
      const on = Boolean(enabled);
      const chk = document.getElementById('cameraAutoPreviewCheck');
      try {
        await updateAppPrefs({ cameraAutoPreviewOnStart: on });
        showToast(on ? '已开启：共享摄像头后自动打开本地预览' : '已关闭：共享摄像头后需手动开启本地预览');
      } catch (err) {
        if (chk) chk.checked = state.appPrefs ? state.appPrefs.cameraAutoPreviewOnStart !== false : true;
        showErrorToast('保存摄像头预览设置失败', err);
      }
    }

    async function setGpuAccelerationDisabled(disabled) {
      const off = Boolean(disabled);
      const chk = document.getElementById('gpuAccelerationDisabledCheck');
      try {
        await updateAppPrefs({ gpuAccelerationDisabled: off });
        const needsRestart = Boolean(state.canToggleGpuAcceleration || window.vivoWin) && (off !== Boolean(state.gpuDisabledAtLaunch));
        if (needsRestart) {
          showToast(
            off ? '已设为关闭 GPU 硬件加速，重启软件后生效' : '已设为启用 GPU 硬件加速，重启软件后生效',
            '立即重启',
            () => restartAppForGpuSetting(),
            'warn',
            6000
          );
        } else {
          showToast(off ? '当前已处于关闭 GPU 加速状态' : '当前已处于启用 GPU 加速状态');
        }
      } catch (err) {
        if (chk) chk.checked = Boolean(state.appPrefs && state.appPrefs.gpuAccelerationDisabled);
        showErrorToast('保存 GPU 加速设置失败', err);
      }
    }

    async function restartAppForGpuSetting() {
      try {
        showToast('正在重启软件以应用 GPU 加速设置…', '', null, 'info', 4000);
        await api('/api/app/command/restart', 'POST', { mode: 'app' });
      } catch (err) {
        showErrorToast('重启失败，请手动重新打开软件', err);
      }
    }

    async function setCloseBehavior(mode) {
      try {
        await updateAppPrefs({ closeBehavior: mode === 'minimize' ? 'minimize' : 'exit' });
        showToast(mode === 'minimize' ? '关闭主面板时将最小化到任务栏右下角系统托盘' : '关闭主面板时将退出应用');
      } catch (err) {
        showToast(`保存失败: ${err.message}`);
      }
    }

    function syncMainWindowAlwaysOnTopUi(pinned) {
      const flag = Boolean(pinned);
      if (state.appPrefs) state.appPrefs.mainWindowAlwaysOnTop = flag;
      const chk = document.getElementById('mainWindowAlwaysOnTopCheck');
      if (chk) chk.checked = flag;
      const btn = document.getElementById('tbPinBtn');
      if (btn) {
        btn.classList.toggle('active', flag);
        btn.setAttribute('aria-pressed', flag ? 'true' : 'false');
        btn.title = flag ? '取消固定窗口置顶（已开启）' : '固定窗口置顶（已关闭）';
      }
    }

    async function setMainWindowAlwaysOnTop(enabled) {
      const flag = Boolean(enabled);
      syncMainWindowAlwaysOnTopUi(flag);
      try {
        if (window.vivoWin && typeof window.vivoWin.setAlwaysOnTop === 'function') {
          await window.vivoWin.setAlwaysOnTop(flag);
        }
        await updateAppPrefs({ mainWindowAlwaysOnTop: flag });
        showToast(flag ? '主窗口已固定置顶' : '已取消主窗口置顶', '', null, 'info', 1800);
      } catch (err) {
        showToast(`设置置顶失败: ${err.message}`);
      }
    }

    function toggleMainWindowAlwaysOnTop() {
      const cur = Boolean(state.appPrefs && state.appPrefs.mainWindowAlwaysOnTop);
      setMainWindowAlwaysOnTop(!cur);
    }

    async function setMirrorDefaultAlwaysOnTop(enabled) {
      try {
        await updateAppPrefs({ mirrorAlwaysOnTop: Boolean(enabled) });
      } catch (err) {
        showToast(`保存失败: ${err.message}`);
      }
    }

    async function setAutoMirrorOnConnect(enabled) {
      try {
        await updateAppPrefs({ autoMirrorOnConnect: Boolean(enabled) });
        showToast(enabled ? '已开启连接设备后自动投屏' : '已关闭连接设备后自动投屏');
      } catch (err) {
        const chk = document.getElementById('autoMirrorOnConnectCheck');
        if (chk) chk.checked = Boolean(state.appPrefs && state.appPrefs.autoMirrorOnConnect);
        showToast(`保存失败: ${err.message}`);
      }
    }

    async function setDefaultMirrorEngine(engine) {
      const next = ['web', 'adb', 'native'].includes(engine) ? engine : 'web';
      const devEl = document.getElementById('mirrorEngineSelect');
      if (devEl) devEl.value = next;
      if (typeof syncMirrorFpsUi === 'function') syncMirrorFpsUi({ notify: false });
      try { localStorage.setItem('vivo_mirror_engine', next); } catch (_) {}
      try {
        await updateAppPrefs({ defaultMirrorEngine: next });
        if (typeof renderFeatureButtons === 'function') renderFeatureButtons();
        if (typeof renderHero === 'function') renderHero();
        const labelMap = { web: 'WebCodecs (10381)', adb: 'ADB Scrcpy', native: '原生 vivoScreen' };
        showToast(`默认投屏方式已设为：${labelMap[next] || next}`);
      } catch (err) {
        showToast(`保存失败: ${err.message}`);
      }
    }

    async function setDefaultMirrorQuality(quality) {
      const n = Number(quality);
      const next = Number.isInteger(n) && [0, 1, 2, 3].includes(n) ? n : 2;
      const devEl = document.getElementById('mirrorQualitySelect');
      if (devEl) devEl.value = String(next);
      try { localStorage.setItem('vivo_mirror_quality', String(next)); } catch (_) {}
      try {
        await updateAppPrefs({ defaultMirrorQuality: next });
        const labelMap = { 0: '流畅 480P', 1: '标清 720P', 2: '高清 1080P', 3: '原画 2K' };
        showToast(`默认投屏画质已设为：${labelMap[next] || next}`);
      } catch (err) {
        showToast(`保存失败: ${err.message}`);
      }
    }

    function quitAppNow() {
      if (window.vivoWin && typeof window.vivoWin.quit === 'function') {
        window.vivoWin.quit();
      }
    }

    function openExternalUrl(url) {
      const target = String(url || '').trim();
      if (!target) return;
      if (window.vivoWin && typeof window.vivoWin.openExternal === 'function') {
        window.vivoWin.openExternal(target).catch(() => window.open(target, '_blank', 'noopener'));
      } else {
        window.open(target, '_blank', 'noopener');
      }
    }

    function syncAboutUi(info) {
      if (info && typeof info === 'object') {
        state.appInfo = { ...state.appInfo, ...info };
        if (info.prefs) applyAppPrefs(info.prefs);
      }
      const ver = `v${String(state.appInfo.version || '1.3.7').replace(/^v/i, '')}`;
      const b1 = document.getElementById('aboutVersionBadge');
      const b2 = document.getElementById('settingsTopVerBadge');
      if (b1) b1.textContent = ver;
      if (b2) b2.textContent = ver;
    }

    async function loadAppInfo() {
      const res = await api('/api/app/info');
      syncAboutUi(res);
    }

    async function checkAppUpdate({ notifyToast = false } = {}) {
      const btn = document.getElementById('btnCheckUpdate');
      const box = document.getElementById('updateCheckResult');
      if (btn) { btn.disabled = true; btn.textContent = '检测中...'; }
      if (notifyToast) showToast('正在检查更新…', '', null, 'info', 2500);
      if (box) {
        box.className = 'update-box show';
        box.textContent = '正在连接 GitHub Releases 检查最新版本...';
      }
      try {
        const res = await api('/api/app/check-update');
        if (!res.ok) {
          if (box) {
            box.innerHTML = `<div style="color:var(--md-warn); font-weight:600;">检测更新失败</div><div class="hint" style="margin:4px 0 8px;">${escapeHtml(res.error || '无法连接 GitHub，请稍后重试')}</div><button type="button" class="sm" data-safe-action="open-external" data-url="${escapeHtml(res.releaseUrl || state.appInfo.repoUrl + '/releases')}">打开 GitHub Releases 页面</button>`;
          }
          if (notifyToast) showToast(`检测更新失败：${res.error || '无法连接 GitHub'}`, '', null, 'warn', 4500);
          return res;
        }
        if (res.hasUpdate) {
          const notesPreview = res.notes ? `<div class="hint" style="margin:6px 0 8px; white-space:pre-wrap; max-height:140px; overflow-y:auto;">${escapeHtml(res.notes)}</div>` : '';
          if (box) {
            box.innerHTML = `<div style="color:var(--md-ok); font-weight:700;">发现新版本 v${escapeHtml(res.latestVersion)}（当前 v${escapeHtml(res.currentVersion)}）</div>${notesPreview}<div class="row" style="margin-top:8px; gap:8px;"><button type="button" class="sm primary" data-safe-action="open-external" data-url="${escapeHtml(res.releaseUrl)}">前往 GitHub 下载</button></div>`;
          }
          if (notifyToast) {
            openAppUpdateModal(res);
          }
        } else {
          const msg = res.message || `当前 v${res.currentVersion} 已是最新版本`;
          if (box) {
            box.innerHTML = `<div style="color:var(--md-ok); font-weight:600;">${escapeHtml(msg)}</div><div class="hint" style="margin:4px 0 0;">当前版本：v${escapeHtml(res.currentVersion)} · 线上版本：v${escapeHtml(res.latestVersion || res.currentVersion)}</div>`;
          }
          if (notifyToast) showToast(msg, '', null, 'success', 3500);
        }
        return res;
      } catch (err) {
        if (box) {
          box.className = 'update-box show';
          box.innerHTML = `<div style="color:var(--md-warn);">检测更新失败：${escapeHtml(err.message)}</div>`;
        }
        if (notifyToast) showToast(`检测更新失败：${err.message}`, '', null, 'warn', 4500);
        return { ok: false, error: err.message };
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '检测更新'; }
      }
    }
    function getSavedCalWeekStart() {
      return localStorage.getItem('vivo_cal_week_start') === '0' ? 0 : 1;
    }
    function getSavedCalShowLunar() {
      return localStorage.getItem('vivo_cal_show_lunar') !== '0';
    }
    function getSavedCalTimezone() {
      return (state.appPrefs && state.appPrefs.calendarTimezone) || localStorage.getItem('vivo_cal_timezone') || 'auto';
    }
    function getEffectiveCalTimeZone() {
      const pref = String(getSavedCalTimezone() || 'auto').trim();
      if (pref && pref !== 'auto') {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: pref });
          return pref;
        } catch (_) {}
      }
      try {
        const sys = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (sys) return sys;
      } catch (_) {}
      return 'Asia/Shanghai';
    }
    function getCalTimeZoneOffsetLabel(tz = getEffectiveCalTimeZone(), dateObj = new Date()) {
      try {
        const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(dateObj);
        const namePart = parts.find((p) => p.type === 'timeZoneName');
        if (namePart && namePart.value) return namePart.value;
      } catch (_) {}
      return 'GMT+8';
    }
    function getDatePartsInCalTz(ts, tz = getEffectiveCalTimeZone()) {
      const d = ts instanceof Date ? ts : new Date(Number(ts) || ts);
      if (Number.isNaN(d.getTime())) return null;
      try {
        const parts = new Intl.DateTimeFormat('en-US', {
          timeZone: tz,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hourCycle: 'h23',
        }).formatToParts(d);
        const out = {};
        for (const p of parts) {
          if (p.type !== 'literal') out[p.type] = Number(p.value);
        }
        return {
          year: out.year,
          month: out.month,
          day: out.day,
          hour: out.hour === 24 ? 0 : out.hour,
          minute: out.minute,
          second: out.second,
        };
      } catch (_) {
        return {
          year: d.getFullYear(),
          month: d.getMonth() + 1,
          day: d.getDate(),
          hour: d.getHours(),
          minute: d.getMinutes(),
          second: d.getSeconds(),
        };
      }
    }
    function fmtCalTimeHm(ts, tz = getEffectiveCalTimeZone()) {
      const p = getDatePartsInCalTz(ts, tz);
      if (!p) return '--:--';
      return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
    }
    function parseDatetimeLocalInCalTz(valStr, tz = getEffectiveCalTimeZone()) {
      const m = String(valStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
      if (!m) return NaN;
      const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]), h = Number(m[4]), mi = Number(m[5]), s = Number(m[6] || 0);
      const targetAsUtc = Date.UTC(y, mo - 1, d, h, mi, s);
      let guess = targetAsUtc;
      for (let i = 0; i < 3; i += 1) {
        const actual = getDatePartsInCalTz(guess, tz);
        if (!actual) return new Date(y, mo - 1, d, h, mi, s).getTime();
        const actualAsUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second || 0);
        const diff = targetAsUtc - actualAsUtc;
        if (diff === 0) break;
        guess += diff;
      }
      return guess;
    }
    function syncCalSettingsUi() {
      const ws = getSavedCalWeekStart();
      const monBtn = document.getElementById('calWeekStartMon');
      const sunBtn = document.getElementById('calWeekStartSun');
      if (monBtn) monBtn.classList.toggle('active', ws === 1);
      if (sunBtn) sunBtn.classList.toggle('active', ws === 0);
      const lunarChk = document.getElementById('calShowLunarCheck');
      if (lunarChk) lunarChk.checked = getSavedCalShowLunar();
      const tzPref = getSavedCalTimezone();
      const tzSel = document.getElementById('calTimezoneSelect');
      if (tzSel) {
        if (tzPref && tzPref !== 'auto' && !Array.from(tzSel.options).some((o) => o.value === tzPref)) {
          const opt = document.createElement('option');
          opt.value = tzPref;
          opt.textContent = tzPref;
          tzSel.appendChild(opt);
        }
        tzSel.value = tzPref || 'auto';
      }
      const tzHint = document.getElementById('calTimezoneHint');
      if (tzHint) {
        const effTz = getEffectiveCalTimeZone();
        const offLbl = getCalTimeZoneOffsetLabel(effTz);
        tzHint.textContent = `当前生效时区：${effTz}（${offLbl}）· 控制视图时间展示与日程创建基准`;
      }
      const notifyOn = state.appPrefs ? state.appPrefs.calendarNotifyEnabled !== false : (localStorage.getItem('vivo_cal_notify_enabled') !== '0');
      const notifyChk = document.getElementById('calNotifyEnabledCheck');
      if (notifyChk) notifyChk.checked = notifyOn;
      const leadVal = state.appPrefs && [0, 5, 10, 15, 30, 60].includes(Number(state.appPrefs.calendarNotifyLeadMinutes))
        ? String(Number(state.appPrefs.calendarNotifyLeadMinutes))
        : (localStorage.getItem('vivo_cal_notify_lead') || '15');
      const leadSel = document.getElementById('calNotifyLeadMinutesSelect');
      if (leadSel) {
        leadSel.value = leadVal;
        leadSel.disabled = !notifyOn;
      }
    }
    async function setCalTimezone(tz) {
      const next = String(tz || 'auto').trim() || 'auto';
      try { localStorage.setItem('vivo_cal_timezone', next); } catch (_) {}
      try {
        await updateAppPrefs({ calendarTimezone: next });
        if (state.calendar && typeof renderCalendar === 'function') renderCalendar();
        syncCalSettingsUi();
        const eff = getEffectiveCalTimeZone();
        showToast(`日历时区已设为 ${eff}（${getCalTimeZoneOffsetLabel(eff)}）`);
      } catch (err) {
        showToast(`保存时区失败: ${err.message}`);
      }
    }
    async function setCalNotifyEnabled(enabled) {
      const flag = Boolean(enabled);
      try { localStorage.setItem('vivo_cal_notify_enabled', flag ? '1' : '0'); } catch (_) {}
      try {
        await updateAppPrefs({ calendarNotifyEnabled: flag });
        syncCalSettingsUi();
        showToast(flag ? '已开启日程 Windows 通知提醒' : '已关闭日程 Windows 通知提醒');
      } catch (err) {
        showToast(`保存提醒设置失败: ${err.message}`);
      }
    }
    async function setCalNotifyLeadMinutes(val) {
      const n = Number(val);
      const next = [0, 5, 10, 15, 30, 60].includes(n) ? n : 15;
      try { localStorage.setItem('vivo_cal_notify_lead', String(next)); } catch (_) {}
      try {
        await updateAppPrefs({ calendarNotifyLeadMinutes: next });
        syncCalSettingsUi();
        showToast(next === 0 ? '已设为日程开始时提醒' : `已设为提前 ${next} 分钟提醒`);
      } catch (err) {
        showToast(`保存提醒时间失败: ${err.message}`);
      }
    }
    async function testCalReminderNotification() {
      try {
        const res = await api('/api/calendar/reminder/test', 'POST', {});
        showToast(res.nativeNotified ? '已发送 Windows 日程测试通知' : '当前为浏览器模式，已推送应用内提醒', '查看日历', () => navTo('calendar'));
      } catch (err) {
        showToast(`测试通知失败: ${err.message}`);
      }
    }
    function setCalWeekStart(ws) {
      const val = ws === 0 ? 0 : 1;
      localStorage.setItem('vivo_cal_week_start', String(val));
      if (state.calendar) {
        state.calendar.weekStart = val;
        if (typeof renderCalendar === 'function') renderCalendar();
      }
      syncCalSettingsUi();
    }
    function setCalShowLunar(on) {
      const val = Boolean(on);
      localStorage.setItem('vivo_cal_show_lunar', val ? '1' : '0');
      if (state.calendar) {
        state.calendar.showLunar = val;
        if (typeof renderCalendar === 'function') renderCalendar();
      }
      syncCalSettingsUi();
    }
    const SETTINGS_CATEGORIES = Object.freeze({
      appearance: { title: '外观与主题', sub: '明暗模式、全局取色、壁纸、字体与音乐配色' },
      performance: { title: '性能', sub: '动画、触摸光效、GPU 加速与音频频谱' },
      general: { title: '通用与窗口行为', sub: '自启、托盘、侧边栏、自动连接与投屏偏好' },
      notes: { title: '笔记', sub: '默认字号与列表默认排序方式' },
      calendar: { title: '日历显示', sub: '每周起始日、农历、时区与 Windows 日程通知' },
      pcmode: { title: '手机端电脑模式', sub: '声音输出设备与默认文件打开方式' },
      storage: { title: '存储与缓存目录', sub: '文件接收目录与同步数据 / 缓存存储位置' },
      about: { title: '关于与更新', sub: '版本检测、自动更新、演示模式与项目链接' },
    });
    let activeSettingsCategory = '';

    function _playSettingsViewAnim(el, cls) {
      if (!el) return;
      el.classList.remove('settings-anim-forward', 'settings-anim-back');
      if (typeof isMotionReduced === 'function' && isMotionReduced()) return;
      void el.offsetWidth;
      el.classList.add(cls);
      const onEnd = () => {
        el.classList.remove('settings-anim-forward', 'settings-anim-back');
      };
      el.addEventListener('animationend', onEnd, { once: true });
    }

    function openSettingsCategory(catId, { animate = true } = {}) {
      const meta = SETTINGS_CATEGORIES[catId];
      if (!meta) return;
      const homeView = document.getElementById('settingsHomeView');
      const detailView = document.getElementById('settingsDetailView');
      const titleEl = document.getElementById('settingsDetailTitle');
      const subEl = document.getElementById('settingsDetailSub');
      activeSettingsCategory = catId;
      if (homeView) {
        homeView.classList.remove('settings-anim-forward', 'settings-anim-back');
        homeView.classList.add('settings-view-hidden');
      }
      if (detailView) detailView.classList.remove('settings-view-hidden');
      document.querySelectorAll('#settingsDetailView .settings-stack > .card[data-settings-cat]').forEach((card) => {
        card.classList.toggle('cat-active', card.getAttribute('data-settings-cat') === catId);
      });
      if (titleEl) titleEl.textContent = meta.title;
      if (subEl) subEl.textContent = meta.sub;
      if (catId === 'storage' && typeof loadCacheStatus === 'function') {
        loadCacheStatus().catch(() => {});
      }
      if (animate) _playSettingsViewAnim(detailView, 'settings-anim-forward');
      else if (detailView) detailView.classList.remove('settings-anim-forward', 'settings-anim-back');
      const mainEl = document.querySelector('main.main');
      if (mainEl && typeof mainEl.scrollTop === 'number') mainEl.scrollTop = 0;
    }

    function closeSettingsCategory({ animate = true } = {}) {
      const homeView = document.getElementById('settingsHomeView');
      const detailView = document.getElementById('settingsDetailView');
      const wasInCat = Boolean(activeSettingsCategory);
      activeSettingsCategory = '';
      if (detailView) {
        detailView.classList.remove('settings-anim-forward', 'settings-anim-back');
        detailView.classList.add('settings-view-hidden');
      }
      if (homeView) homeView.classList.remove('settings-view-hidden');
      if (animate && wasInCat) _playSettingsViewAnim(homeView, 'settings-anim-back');
      else if (homeView) homeView.classList.remove('settings-anim-forward', 'settings-anim-back');
      updateSettingsCategorySummaries();
    }

    function updateSettingsCategorySummaries() {
      const p = state.appPrefs || {};
      const theme = (document.documentElement && document.documentElement.getAttribute('data-theme')) === 'light' ? '亮色' : '暗色';
      const srcMap = { manual: '手动取色', wallpaper: '壁纸取色', music: '音乐封面取色', windows: 'Windows 强调色' };
      const src = srcMap[p.accentSource || localStorage.getItem('vivo_accent_source') || 'manual'] || '手动取色';
      const wpText = p.wallpaperEnabled ? ' · 壁纸开启' : '';
      const festTag = typeof getFestivalSummaryTag === 'function' ? getFestivalSummaryTag(p) : '';
      const festText = festTag ? ` · ${festTag}` : '';
      const setTxt = (id, txt) => {
        const el = document.getElementById(id);
        if (el) el.textContent = txt;
      };
      setTxt('settingsSummaryAppearance', `${theme} · ${src}${wpText}${festText}`);
      const animTxt = p.animationsEnabled !== false ? '动画开启' : '动画关闭';
      const glowTxt = p.touchGlowEnabled !== false ? '光效开启' : '光效关闭';
      const gpuTxt = p.gpuAccelerationDisabled ? ' · GPU 已禁用' : '';
      setTxt('settingsSummaryPerf', `${animTxt} · ${glowTxt}${gpuTxt}`);
      const closeTxt = p.closeBehavior === 'minimize' ? '关闭时最小化到托盘' : '关闭时退出';
      const launchTxt = p.autoLaunch ? ' · 开机自启' : '';
      const mirrorQualLabel = { 0: '480P', 1: '720P', 2: '1080P', 3: '2K' }[Number(p.defaultMirrorQuality ?? 2)] || '1080P';
      const autoMirTxt = p.autoMirrorOnConnect ? ' · 自动投屏' : '';
      setTxt('settingsSummaryGeneral', `${closeTxt}${launchTxt}${autoMirTxt} · ${mirrorQualLabel}`);
      const noteFs = Math.max(12, Math.min(28, Math.round(Number(p.noteFontSize || localStorage.getItem('vivo_note_font_size') || 15) || 15)));
      const noteSortLabel = (p.noteSortBy || localStorage.getItem('vivo_note_sort_by')) === 'create' ? '按创建时间' : '按修改日期';
      const noteOrderLabel = (p.noteSortOrder || localStorage.getItem('vivo_note_sort_order')) === 'asc' ? ' · 最早优先' : '';
      setTxt('settingsSummaryNotes', `${noteFs} px · ${noteSortLabel}${noteOrderLabel}`);
      const wk = localStorage.getItem('vivo_cal_week_start') === '0' ? '周日开始' : '周一开始';
      const lunar = localStorage.getItem('vivo_cal_show_lunar') !== '0' ? ' · 农历' : '';
      const tzLabel = getCalTimeZoneOffsetLabel(getEffectiveCalTimeZone());
      const notifyLbl = (p.calendarNotifyEnabled !== false) ? ' · 提醒开' : '';
      setTxt('settingsSummaryCalendar', `${wk}${lunar} · ${tzLabel}${notifyLbl}`);
      const pmAudio = document.getElementById('pcModeAudioPhone')?.classList.contains('active') ? '手机播放' : '电脑播放';
      const pmFileEl = document.getElementById('pcModeFileMethodSelect');
      const pmFileMap = { '0': '每次询问', '1': '优先电脑', '2': '优先手机' };
      setTxt('settingsSummaryPcmode', `${pmAudio} · ${pmFileMap[pmFileEl ? pmFileEl.value : '0'] || '每次询问'}`);
      const recv = state.receiveConfig;
      const dataCfg = state.dataDirConfig;
      const cacheSuffix = (state.cacheStatus && Number.isFinite(Number(state.cacheStatus.totalBytes)))
        ? ` · 缓存 ${formatBytes(state.cacheStatus.totalBytes) === '-' ? '0 B' : formatBytes(state.cacheStatus.totalBytes)}`
        : '';
      if (dataCfg && dataCfg.configuredDir) {
        const dBase = String(dataCfg.configuredDir).split(/[\\/]/).filter(Boolean).pop() || dataCfg.configuredDir;
        setTxt('settingsSummaryStorage', `${dataCfg.source === 'custom' ? '自定义' : '安装目录'} · ${dBase}${dataCfg.needsRestart ? ' (待重启)' : ''}${cacheSuffix}`);
      } else if (recv && recv.saveDir) {
        const base = String(recv.saveDir).split(/[\\/]/).filter(Boolean).pop() || recv.saveDir;
        setTxt('settingsSummaryStorage', `${recv.source === 'custom' ? '自定义' : '默认'} · ${base}${cacheSuffix}`);
      }
      const ver = (state.appInfo && state.appInfo.version) || document.getElementById('aboutVersionBadge')?.textContent || 'v1.3.7';
      const demo = p.demoMode ? ' · 演示模式' : '';
      setTxt('settingsSummaryAbout', `${String(ver).startsWith('v') ? ver : 'v' + ver}${demo}`);
    }

    function openSettings(catId = '') {
      const autoConnEl = document.getElementById('autoConnectCheck');
      if (autoConnEl) autoConnEl.checked = localStorage.getItem('vivo_auto_connect') !== '0';
      const autoEl = document.getElementById('autoClipCheck');
      if (autoEl) {
        autoEl.checked = (state.appPrefs && state.appPrefs.autoClipboardSync !== undefined)
          ? state.appPrefs.autoClipboardSync !== false
          : (localStorage.getItem('vivo_auto_clip') !== '0');
      }
      const scrOffEl = document.getElementById('mirrorScreenOffCheck');
      if (scrOffEl) scrOffEl.checked = localStorage.getItem('vivo_mirror_screen_off') === '1';
      applyLogsVisibility();
      applyTheme(localStorage.getItem('vivo_theme') || 'dark');
      applyAppPrefs(state.appPrefs);
      syncAboutUi();
      syncCalSettingsUi();
      syncPcModeSettingsUi();
      loadReceiveConfig().catch(() => {});
      loadDataDirConfig().catch(() => {});
      if (typeof loadCacheStatus === 'function') loadCacheStatus().catch(() => {});
      loadAppInfo().catch(() => {});
      if (catId && SETTINGS_CATEGORIES[catId]) {
        openSettingsCategory(catId, { animate: currentPage === 'settings' });
      } else {
        closeSettingsCategory({ animate: currentPage === 'settings' && Boolean(activeSettingsCategory) });
      }
      updateSettingsCategorySummaries();
      navTo('settings');
    }
    function closeSettings() { navTo('home'); }
    async function loadReceiveConfig() {
      const res = await api('/api/fm/receive-config');
      state.receiveConfig = res;
      const inp = document.getElementById('receiveDirInput');
      const hint = document.getElementById('receiveDirSourceHint');
      const pickBtn = document.getElementById('btnPickReceiveDir');
      if (pickBtn) pickBtn.style.display = (window.vivoWin && typeof window.vivoWin.selectDirectory === 'function') ? '' : 'none';
      if (inp) inp.value = res.customDir || res.saveDir || '';
      if (hint) {
        const srcMap = { custom: '自定义目录', 'pcsuite-config': '已自动读取 vivo 办公套件配置', default: '系统默认 Downloads\\vivo办公套件' };
        hint.textContent = `当前保存目录: ${res.saveDir} (${srcMap[res.source] || res.source})`;
      }
      if (typeof updateSettingsCategorySummaries === 'function') updateSettingsCategorySummaries();
    }
    async function pickReceiveDir() {
      if (!window.vivoWin || typeof window.vivoWin.selectDirectory !== 'function') return;
      try {
        const cur = (document.getElementById('receiveDirInput')?.value || '').trim();
        const picked = await window.vivoWin.selectDirectory({ title: '选择文件接收目录', defaultPath: cur });
        if (picked) {
          const inp = document.getElementById('receiveDirInput');
          if (inp) inp.value = picked;
        }
      } catch (err) {
        showToast(`选择目录失败: ${err.message}`);
      }
    }
    async function saveReceiveDir() {
      const val = (document.getElementById('receiveDirInput')?.value || '').trim();
      try {
        await api('/api/fm/receive-config', 'POST', { saveDir: val });
        await loadReceiveConfig();
        showToast('已更新文件接收目录');
      } catch (err) {
        showToast(`保存失败: ${err.message}`);
      }
    }
    async function openReceiveFolder() {
      try {
        await api('/api/fm/open-folder', 'POST', {});
      } catch (err) {
        showToast(`打开目录失败: ${err.message}`);
      }
    }
    async function loadDataDirConfig() {
      const res = await api('/api/app/data-dir');
      state.dataDirConfig = res;
      const inp = document.getElementById('dataDirInput');
      const hint = document.getElementById('dataDirSourceHint');
      const pickBtn = document.getElementById('btnPickDataDir');
      const restartBtn = document.getElementById('btnRestartForDataDir');
      if (pickBtn) pickBtn.style.display = (window.vivoWin && typeof window.vivoWin.selectDirectory === 'function') ? '' : 'none';
      if (restartBtn) restartBtn.style.display = res.needsRestart ? '' : 'none';
      if (inp) inp.value = res.customDir || res.activeDir || res.defaultDir || '';
      if (hint) {
        const srcMap = {
          custom: '自定义目录',
          'install-dir': '默认（软件安装路径）',
          fallback: '回退目录（安装路径不可写）',
          default: '默认目录',
        };
        let txt = `当前生效目录: ${res.activeDir} (${srcMap[res.source] || res.source})`;
        if (res.needsRestart && res.pendingDir) {
          txt += ` · 待生效新目录: ${res.pendingDir}（重启软件后切换）`;
        } else if (res.fallbackReason) {
          txt += ` · ${res.fallbackReason}`;
        }
        hint.textContent = txt;
      }
      if (typeof updateSettingsCategorySummaries === 'function') updateSettingsCategorySummaries();
    }
    async function pickDataDir() {
      if (!window.vivoWin || typeof window.vivoWin.selectDirectory !== 'function') return;
      try {
        const cur = (document.getElementById('dataDirInput')?.value || '').trim();
        const picked = await window.vivoWin.selectDirectory({ title: '选择同步数据与缓存存储目录', defaultPath: cur });
        if (picked) {
          const inp = document.getElementById('dataDirInput');
          if (inp) inp.value = picked;
        }
      } catch (err) {
        showToast(`选择目录失败: ${err.message}`);
      }
    }
    async function saveDataDir() {
      const val = (document.getElementById('dataDirInput')?.value || '').trim();
      try {
        const res = await api('/api/app/data-dir', 'POST', { dirPath: val, migrate: true });
        await loadDataDirConfig();
        const count = Array.isArray(res.migrated) ? res.migrated.length : 0;
        const msg = res.needsRestart
          ? `已保存并迁移 ${count} 项数据，重启软件后生效`
          : `已更新存储位置（${count} 项数据已同步）`;
        showToast(msg, res.needsRestart ? '立即重启' : '', res.needsRestart ? () => restartAppForDataDir() : null, res.needsRestart ? 'warn' : 'info', 6000);
      } catch (err) {
        showErrorToast('修改存储位置失败', err);
      }
    }
    async function resetDataDir() {
      try {
        const res = await api('/api/app/data-dir', 'POST', { dirPath: '', migrate: true });
        await loadDataDirConfig();
        showToast(
          res.needsRestart ? '已恢复为默认软件安装路径，重启软件后生效' : '当前已使用默认软件安装路径',
          res.needsRestart ? '立即重启' : '',
          res.needsRestart ? () => restartAppForDataDir() : null,
          res.needsRestart ? 'warn' : 'info',
          6000
        );
      } catch (err) {
        showErrorToast('恢复默认存储位置失败', err);
      }
    }
    async function openDataDirFolder() {
      try {
        const target = (state.dataDirConfig && state.dataDirConfig.activeDir) || '';
        await api('/api/app/data-dir/open', 'POST', { dirPath: target });
      } catch (err) {
        showToast(`打开目录失败: ${err.message}`);
      }
    }
    async function restartAppForDataDir() {
      try {
        showToast('正在重启软件以应用新存储目录…', '', null, 'info', 4000);
        await api('/api/app/command/restart', 'POST', { mode: 'app' });
      } catch (err) {
        showErrorToast('重启失败，请手动重新打开软件', err);
      }
    }
    applyTheme(localStorage.getItem('vivo_theme') || 'dark');
    applyLogsVisibility();
    applyWallpaperUi({
      wallpaperEnabled: localStorage.getItem('vivo_wp_enabled') === '1',
      wallpaperFile: localStorage.getItem('vivo_wp_file') || '',
      wallpaperBlur: Number(localStorage.getItem('vivo_wp_blur') ?? 12),
      wallpaperBrightness: Number(localStorage.getItem('vivo_wp_brightness') ?? 75),
      wallpaperOpacity: Number(localStorage.getItem('vivo_wp_opacity') ?? 50),
      accentSource: localStorage.getItem('vivo_accent_source') || 'manual',
      wallpaperAccent: localStorage.getItem('vivo_wp_accent') || '',
      wallpaperPalette: [],
    });
    applyTypographyUi({
      fontFamily: localStorage.getItem('vivo_font_family') || '',
      fontSize: Number(localStorage.getItem('vivo_font_size') || 14),
      customFontFile: localStorage.getItem('vivo_custom_font_file') || '',
      customFontName: localStorage.getItem('vivo_custom_font_name') || '',
      customFontMime: localStorage.getItem('vivo_custom_font_mime') || '',
    });
    applyNotePrefsUi({
      noteFontSize: Number(localStorage.getItem('vivo_note_font_size') || DEFAULT_NOTE_FONT_SIZE),
      noteSortBy: localStorage.getItem('vivo_note_sort_by') || 'update',
      noteSortOrder: localStorage.getItem('vivo_note_sort_order') || 'desc',
    });
    applyAppPrefs(state.appPrefs);
    if (window.vivoWin) {
      document.getElementById('tbCtl').classList.add('on');
      if (typeof window.vivoWin.onAlwaysOnTopChange === 'function') {
        window.vivoWin.onAlwaysOnTopChange((flag) => syncMainWindowAlwaysOnTopUi(flag));
      }
      if (typeof window.vivoWin.onNavigate === 'function') {
        window.vivoWin.onNavigate((page) => {
          if (page && typeof navTo === 'function') navTo(page);
        });
      }
      if (typeof window.vivoWin.onWindowsAccentColorChange === 'function') {
        window.vivoWin.onWindowsAccentColorChange((hex) => {
          const m = String(hex || '').trim().match(/^#?([0-9a-f]{6})/i);
          if (!m) return;
          const norm = `#${m[1].toLowerCase()}`;
          const curSource = (state.appPrefs && state.appPrefs.accentSource) || localStorage.getItem('vivo_accent_source') || 'manual';
          if (curSource === 'windows') {
            localStorage.setItem('vivo_accent_color', norm);
            applyAccentColor(norm);
          }
        });
      }
    }

