    async function setAutoWirelessAdb(enabled) {
      try {
        const res = await api('/api/app/prefs', 'POST', { autoWirelessAdb: Boolean(enabled) });
        if (res && res.prefs) applyAppPrefs(res.prefs);
        showToast(enabled ? '已开启预连接后自动无线 ADB' : '已关闭自动无线 ADB', '', null, 'info', 3000);
      } catch (err) {
        showErrorToast('设置自动无线 ADB 失败', err);
      }
    }

    async function refreshUsbDevices() {
      const btn = document.getElementById('refreshUsbBtn');
      btn.disabled = true;
      btn.textContent = '扫描中...';
      try {
        const res = await api('/api/usb/devices');
        document.getElementById('adbPathHint').textContent = `ADB 路径: ${res.adbPath}`;
        renderUsbDevices(res.devices);
        if (Array.isArray(res.mdnsServices)) {
          state.adbMdns = res.mdnsServices;
          syncWirelessAdbMdnsUi();
        }
        if (res.connections) renderConnections(res.connections);
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'ADB', message: err.message });
        showErrorToast('刷新 ADB 设备失败', err);
      } finally {
        btn.disabled = false;
        btn.textContent = '刷新 USB 设备';
      }
    }

    function slotOfType(t) { return t === 'pad' ? 'pad' : 'phone'; }
    function isPadSlot(s) {
      const sl = String(s || '').toLowerCase();
      const c = state.connections && state.connections[s];
      const dt = String((c && ((c.deviceInfo && c.deviceInfo.deviceType) || c.deviceType)) || '').toLowerCase();
      if (dt === 'pad' || dt === 'tablet') return true;
      if (dt === 'phone') return false;
      return sl === 'pad' || sl.startsWith('pad-') || sl.startsWith('pad_');
    }
    function isDemoMode() {
      return Boolean(state.appPrefs && state.appPrefs.demoMode);
    }
    function maskDeviceName(rawName, { isPad = false, slot = '', isDemo = false, kind = '', disconnectedFallback = '' } = {}) {
      if (!isDemoMode() || isDemo) {
        return rawName || disconnectedFallback || (isPad ? '平板' : '手机');
      }
      if (kind === 'earbud') return '蓝牙耳机';
      if (kind === 'pc') return '本机电脑';
      const pad = isPad || (slot ? isPadSlot(slot) : false);
      const slotStr = String(slot || '');
      const suffixMatch = slotStr.match(/[-_](\d+)$/);
      const suffix = suffixMatch ? ` ${suffixMatch[1]}` : '';
      if (!rawName && disconnectedFallback) return disconnectedFallback;
      return `${pad ? '演示平板' : '演示手机'}${suffix}`;
    }
    function getMaskedAccountBadgeText() {
      if (state.account && state.account.loggedIn) {
        return isDemoMode() ? 'vivo 账号: 已登录（演示）' : `vivo 账号: ${state.account.nickName || state.account.phone || state.account.openId}`;
      }
      return '游客模式 (可扫码/USB)';
    }
    function getMaskedProfileSub() {
      if (state.account && state.account.loggedIn) {
        return isDemoMode() ? '已登录（演示）' : (state.account.nickName || state.account.phone || state.account.openId || 'V');
      }
      return '游客模式 · 点击登录';
    }
    function slotName(s) {
      const c = state.connections && state.connections[s];
      const nm = c && c.deviceInfo && c.deviceInfo.mobileDeviceName;
      if (isDemoMode()) {
        return maskDeviceName(nm, { slot: s, isPad: isPadSlot(s), disconnectedFallback: isPadSlot(s) ? '平板' : '手机' });
      }
      if (nm) return nm;
      return isPadSlot(s) ? '平板' : '手机';
    }
    function getAllDeviceEntries() {
      const cs = state.connections || {};
      if (Array.isArray(cs.devices) && cs.devices.length) {
        return cs.devices;
      }
      const list = [];
      for (const s of ['phone', 'pad']) {
        if (cs[s]) list.push({ slot: s, baseType: s, ...cs[s] });
      }
      return list;
    }
    function getVisibleDeviceSlots() {
      const all = getAllDeviceEntries();
      const active = all.filter((d) => (
        d.status === 'connected' ||
        d.status === 'connecting' ||
        d.status === 'error' ||
        (typeof getCloudPeerForSlot === 'function' && Boolean(getCloudPeerForSlot(d.slot)))
      ));
      return active.length ? active : all.filter((d) => d.slot === 'phone' || d.slot === 'pad');
    }
    function showToast(message, actionText, actionFn, variant, durationMs = 9000) {
      const text = String(message ?? '').trim();
      if (!text) return;
      const el = document.getElementById('toast');
      const iconUse = document.querySelector('#toastIcon use');
      let resolvedVariant = variant || '';
      if (!resolvedVariant && /失败|出错|错误|异常|超时|无法|不可用/.test(text)) {
        resolvedVariant = 'error';
      }
      document.getElementById('toastMsg').textContent = text;
      el.classList.toggle('success', resolvedVariant === 'success');
      el.classList.toggle('error', resolvedVariant === 'error');
      el.classList.toggle('warn', resolvedVariant === 'warn');
      if (iconUse) {
        const iconHref = resolvedVariant === 'error' ? '#i-error' : resolvedVariant === 'warn' ? '#i-warn' : '#i-check';
        iconUse.setAttribute('href', iconHref);
      }
      const btn = document.getElementById('toastAction');
      btn.style.display = actionText ? 'inline-block' : 'none';
      btn.textContent = actionText || '';
      btn.onclick = () => { hideToast(); if (actionFn) actionFn(); };
      el.classList.add('show');
      showToast._lastText = text;
      showToast._lastTime = Date.now();
      clearTimeout(showToast._t);
      showToast._t = setTimeout(hideToast, durationMs);
    }
    function showErrorToast(prefix, err, actionText = '', actionFn = null) {
      const raw = err && typeof err === 'object' && 'message' in err ? err.message : err;
      const msg = String(raw || '').trim() || '未知错误';
      const p = String(prefix || '').trim();
      const fullText = p && !msg.startsWith(p) && !msg.includes(p) ? `${p}: ${msg}` : msg;
      const now = Date.now();
      if (
        showToast._lastTime &&
        now - showToast._lastTime < 2000 &&
        (showToast._lastText === fullText || showToast._lastText.includes(msg) || fullText.includes(showToast._lastText))
      ) {
        return;
      }
      showToast(fullText, actionText, actionFn, 'error', 7000);
    }
    function hideToast() { document.getElementById('toast').classList.remove('show'); }

    function openAdbRequiredModal(targetLabel = '') {
      const modal = document.getElementById('adbRequiredModal');
      const desc = document.getElementById('adbRequiredDesc');
      if (desc) {
        const prefix = targetLabel ? `${targetLabel}尚未连接 ADB，` : '';
        desc.textContent = `${prefix}请先连接 ADB（可前往「连接中心 → USB 有线互联 (ADB)」插入 USB 数据线或连接无线调试）后再开启投屏。`;
      }
      if (modal) openModalEl(modal);
      else showToast('请先连接 ADB', '前往连接中心', () => navTo('connect'));
    }
    function closeAdbRequiredModal() {
      closeModalEl('adbRequiredModal');
    }

    function findAdbForSlot(slot) {
      const online = (state.usbDevices || []).filter((d) => d.state === 'device');
      const entry = getAllDeviceEntries().find((d) => d.slot === slot);
      const binding = entry && entry.adb;
      if (binding && binding.serial) {
        const exact = online.find((d) => d.serial === binding.serial);
        if (exact) return exact;
      }
      const c = state.connections && state.connections[slot];
      const otherIps = new Set(
        getAllDeviceEntries()
          .filter((d) => d.slot !== slot && d.ip)
          .map((d) => d.ip)
      );
      // 同一台设备同时存在有线和无线通道时，默认优先有线
      const preferUsb = (candidates) => {
        const wireless = candidates.find((d) => d.transport === 'wireless');
        const hardwareId = wireless && wireless.hardwareId;
        if (hardwareId) {
          const usb = online.find((d) => d.transport === 'usb' && d.hardwareId === hardwareId);
          if (usb) return usb;
        }
        return candidates.find((d) => d.transport === 'usb') || candidates[0];
      };
      if (c && c.status === 'connected') {
        if (c.serial) { const m = online.find((d) => d.serial === c.serial); if (m) return m; }
        if (c.ip) {
          const matched = online.filter((d) => String(d.serial || '').startsWith(`${c.ip}:`));
          return matched.length ? preferUsb(matched) : null;
        }
        return null;
      }
      const baseType = isPadSlot(slot) ? 'pad' : 'phone';
      const candidates = online.filter((d) => {
        if (d.deviceType !== baseType) return false;
        const serIp = String(d.serial || '').split(':')[0];
        return !otherIps.has(serIp);
      });
      return candidates.length ? preferUsb(candidates) : null;
    }

    function adbTransportLabel(dev) {
      if (!dev) return '';
      return dev.transport === 'wireless' ? '无线' : '有线';
    }

    function currentAdbBinding() {
      const sel = document.getElementById('adbTargetSlotSelect');
      const slot = sel ? sel.value : 'phone';
      const entry = getAllDeviceEntries().find((d) => d.slot === slot);
      return { slot, adb: (entry && entry.adb) || null };
    }

    function updateAdbTransportControls() {
      const btn = document.getElementById('btnAdbTransport');
      const hint = document.getElementById('adbTransportHint');
      if (!btn || !hint) return;
      const { slot, adb } = currentAdbBinding();
      const name = slotName(slot);
      if (!adb || !adb.transport) {
        btn.disabled = true;
        btn.textContent = '切换无线 ADB';
        btn.title = '';
        hint.textContent = `${name}：未检测到 ADB 通道`;
        return;
      }
      const wireless = adb.transport === 'wireless';
      hint.textContent = `${name}：当前 ${wireless ? '无线' : '有线'} ADB · ${adb.serial}`;
      if (wireless) {
        btn.disabled = !adb.usbSerial;
        btn.textContent = '切换有线 ADB';
        btn.title = adb.usbSerial ? `切换为有线 ${adb.usbSerial}` : '请先插入 USB 数据线';
      } else {
        btn.disabled = !adb.wirelessSerial;
        btn.textContent = '切换无线 ADB';
        btn.title = adb.wirelessSerial ? `切换为无线 ${adb.wirelessSerial}` : '未检测到同一设备的无线 ADB';
      }
    }

    async function toggleAdbTransport() {
      const { slot, adb } = currentAdbBinding();
      if (!adb || !adb.transport) return;
      const next = adb.transport === 'wireless' ? 'auto' : 'wireless';
      try {
        const res = await api('/api/adb/transport', 'POST', { slot, transport: next });
        if (res.connections) renderConnections(res.connections);
        if (Array.isArray(res.usbDevices)) renderUsbDevices(res.usbDevices);
        updateAdbTransportControls();
        showToast(
          next === 'wireless' ? `已切换 ${slotName(slot)} 为无线 ADB` : `已切换 ${slotName(slot)} 为有线优先`,
          '',
          null,
          'success'
        );
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'ADB', message: err.message });
        showToast(`ADB 切换失败：${err.message}`);
      }
    }

    async function ensureAdbForSlot(slot) {
      try {
        const r = await api('/api/usb/devices');
        renderUsbDevices(r.devices || []);
      } catch (_) {}
      let m = findAdbForSlot(slot);
      if (m) return m;
      const c = state.connections && state.connections[slot];
      const ips = [];
      if (c && c.ip) ips.push(c.ip);
      const sel = document.getElementById('adbTargetSlotSelect');
      const typed = (document.getElementById('adbTargetIp').value || '').trim();
      if (typed && sel && sel.value === slot) ips.push(typed);
      if (!(c && c.status === 'connected')) {
        const baseType = isPadSlot(slot) ? 'pad' : 'phone';
        for (const d of state.lanDevices || []) if (slotOfType(d.deviceType) === baseType && d.ip) ips.push(d.ip);
      }
      for (const ip of Array.from(new Set(ips))) {
        try {
          const r = await api('/api/adb/wireless-auto', 'POST', { slot, ip });
          if (Array.isArray(r.devices)) renderUsbDevices(r.devices);
          if (Array.isArray(r.mdnsServices)) {
            state.adbMdns = r.mdnsServices;
            syncWirelessAdbMdnsUi();
          }
          m = findAdbForSlot(slot);
          if (m) return m;
        } catch (err) {
          appendLog({ time: new Date().toISOString(), level: 'warn', tag: 'ADB', message: `${slotName(slot)}无线 ADB 自动连接 ${ip} 失败: ${err.message}` });
        }
      }
      return null;
    }

    async function connectUsb(serial, deviceType = '') {
      const scheme = document.getElementById('schemeSelect').value;
      const token = document.getElementById('manualToken').value.trim();
      try {
        await api('/api/usb/connect', 'POST', { serial, scheme, token, deviceType, mode: 'usb' });
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'USB', message: err.message });
        showToast(`USB 连接失败: ${err.message}`);
      }
    }

    async function connectAdbDevice(serial, deviceType = '') {
      try {
        const res = await api('/api/adb/connect', 'POST', { serial, deviceType });
        if (res.connections) renderConnections(res.connections);
        const name = (res.connection && res.connection.deviceInfo && res.connection.deviceInfo.mobileDeviceName) || serial;
        showToast(`通用 ADB 设备已连接: ${isDemoMode() ? maskDeviceName(name, { slot: res.slot, isPad: deviceType === 'pad' }) : name}`, '', null, 'success');
        return res;
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'ADB', message: err.message });
        showToast(`ADB 连接失败: ${err.message}`);
        return null;
      }
    }

    async function connectAndMirrorAdb(serial, deviceType = '') {
      const res = await connectAdbDevice(serial, deviceType);
      if (res && res.slot) {
        await startMirror(res.slot, true);
      }
    }

    function renderLocalIps(ips) {
      state.localIps = Array.isArray(ips) ? ips.slice() : [];
      const formatted = state.localIps.map((ip) => ip.startsWith('198.18.') ? `${ip} (代理TUN)` : ip);
      document.getElementById('localIpHint').textContent = `本机 IP: ${formatted.join(', ') || '未检测到'}`;
      if (typeof renderClipboardSection === 'function') renderClipboardSection();
    }

    function canUseSuperClipboardNet(conn) {
      if (!conn || conn.status !== 'connected') {
        return { ok: false, reason: '设备未连接' };
      }
      const mode = String(conn.mode || '').toLowerCase();
      const targetIp = String(conn.ip || '').trim();
      if (mode === 'usb' || !targetIp || targetIp === '127.0.0.1') {
        return { ok: true, reason: '' };
      }
      const targetParts = targetIp.split('.');
      if (targetParts.length !== 4) {
        return { ok: true, reason: '' };
      }
      const rawLocals = Array.isArray(state.localIps) && state.localIps.length
        ? state.localIps
        : (conn.deviceInfo && conn.deviceInfo.pcIp ? [String(conn.deviceInfo.pcIp)] : []);
      const lanLocals = rawLocals
        .map((ip) => String(ip || '').trim())
        .filter((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip) && !ip.startsWith('198.18.') && !ip.startsWith('169.254.'));
      if (!lanLocals.length) {
        return { ok: true, reason: '' };
      }
      const sameSubnet = lanLocals.some((loc) => {
        const lp = loc.split('.');
        if (lp[0] !== targetParts[0] || lp[1] !== targetParts[1]) return false;
        if (lp[0] === '192' && lp[1] === '168') return lp[2] === targetParts[2];
        return true;
      });
      if (sameSubnet) {
        return { ok: true, reason: '' };
      }
      return {
        ok: false,
        reason: `设备 (${targetIp}) 与电脑 (${lanLocals.join(' / ')}) 不在同一网段且未通过 USB 连接，无法直连 8904 超级剪贴板（当前已使用 10380 图文同步）`,
      };
    }

    function renderCallbackStatus(cb) {
      const el = document.getElementById('cbStatusHint');
      if (!cb) return;
      if (cb.listening) {
        el.innerHTML = `<span class="tag ok">9199 回调就绪</span> 手机端搜到电脑后可直接点击连接`;
      } else {
        el.innerHTML = `<span class="tag err">9199 监听失败</span> ${escapeHtml(cb.error || '端口被占用')}`;
      }
    }

    function renderEsStatus(es) {
      const el = document.getElementById('esStatusHint');
      const preBtn = document.getElementById('esScanPreBtn');
      const ssdpBtn = document.getElementById('esScanSsdpBtn');
      const bleBtn = document.getElementById('esScanBleBtn');
      if (!es || !es.available) {
        el.innerHTML = `<span class="tag err">vivoesService 未连接</span> ${escapeHtml((es && es.error) || '请确认 vivoesService 系统服务正在运行')}`;
        preBtn.disabled = true;
        ssdpBtn.disabled = true;
        bleBtn.disabled = true;
        return;
      }
      const wlanTag = es.wlanEnable ? '<span class="tag ok">WLAN 就绪</span>' : '<span class="tag warn">WLAN 未开</span>';
      const bleTag = es.bleEnable ? '<span class="tag ok">蓝牙就绪</span>' : '<span class="tag warn">蓝牙未开</span>';
      el.innerHTML = `<span class="tag ok">服务在线 (:9197)</span> ${wlanTag} ${bleTag}`;
      preBtn.disabled = false;
      ssdpBtn.disabled = false;
      bleBtn.disabled = false;
    }

    function isVivoSavedDevice(dev) {
      if (!dev) return false;
      const b = String(dev.brand || '').trim().toLowerCase();
      const bl = String(dev.brandLabel || '').trim().toLowerCase();
      if (b === 'vivo' || b === 'iqoo' || bl === 'vivo' || bl === 'iqoo') return true;
      if (dev.pcsuiteInstalled === true) return true;
      const mode = String(dev.lastMode || '').trim().toLowerCase();
      if (mode === 'es-preconnect' || mode === 'es-ble' || mode === 'es-ssdp' || mode === 'lan' || mode === 'passive') return true;
      return false;
    }

    function renderEsDevices(devices) {
      if (devices !== undefined) {
        state.esDevices = Array.isArray(devices) ? devices : [];
      }
      const box = document.getElementById('esList');
      if (!box) return;
      const esIds = new Set(state.esDevices.map((d) => d && d.deviceId).filter(Boolean));
      const otherBrandSaved = (state.savedDevices || []).filter(
        (dev) => dev && !isVivoSavedDevice(dev) && !(dev.deviceId && esIds.has(dev.deviceId))
      );
      if (!state.esDevices.length && !otherBrandSaved.length) {
        setHtmlIfChanged(box, '<div class="empty">未发现可唤醒的 vivo 设备。请确保手机开启蓝牙/同局域网并打开互联开关，点击上方按钮扫描。</div>');
        return;
      }
      const demoMode = isDemoMode();
      const esHtml = state.esDevices.map((dev) => {
        const matchedEntry = getAllDeviceEntries().find(
          (c) => c.connectedDeviceId === dev.deviceId || (c.deviceInfo && c.deviceInfo.phoneBleId === dev.deviceId)
        );
        const isSlotConnecting = Boolean(matchedEntry && matchedEntry.status === 'connecting');
        const isThisConnected = Boolean(matchedEntry && matchedEntry.status === 'connected');
        const typeLabel = dev.deviceType === 'pad' ? '平板' : '手机';
        const srcLabel = dev.source === 'es-preconnect'
          ? `PreConnect${dev.connectType ? ` (${dev.connectType})` : ''}`
          : dev.source === 'es-ble'
            ? 'BLE 蓝牙'
            : 'SSDP 局域网';
        const onlineTag = isThisConnected
          ? `<span class="tag ok">已连接 (${escapeHtml(matchedEntry.slot)})</span>`
          : dev.source === 'es-preconnect'
            ? (dev.isConnected ? '<span class="tag ok">已预连</span>' : '<span class="tag warn">待唤醒</span>')
            : '';
        const dispName = demoMode ? maskDeviceName(dev.deviceName, { isPad: dev.deviceType === 'pad' }) : dev.deviceName;
        const dispMeta = demoMode
          ? '近场发现设备'
          : `ID: ${escapeHtml(dev.deviceId)}${dev.account ? ` · 账号: ${escapeHtml(dev.account)}` : ''}`;
        return `
          <div class="device-item">
            <div>
              <div class="device-name">${escapeHtml(dispName)} <span class="tag">${typeLabel}</span><span class="tag ok">${escapeHtml(srcLabel)}</span>${onlineTag}</div>
              <div class="device-meta">${dispMeta}</div>
            </div>
            <button class="primary" onclick="connectEs('${escapeHtml(dev.source)}', '${escapeHtml(dev.deviceId)}')" ${isSlotConnecting ? 'disabled' : ''}>${isSlotConnecting ? '建链中...' : isThisConnected ? '重新连接' : '唤醒并连接'}</button>
          </div>
        `;
      }).join('');
      const onlineUsb = (state.usbDevices || []).filter((d) => d && d.state === 'device');
      const savedHtml = otherBrandSaved.map((dev) => {
        const linked = findConnectedEntryForSaved(dev);
        const usbReady = !linked && onlineUsb.some((u) => (dev.hardwareId && u.hardwareId === dev.hardwareId) || (dev.usbSerial && u.serial === dev.usbSerial));
        const typeLabel = dev.deviceType === 'pad' ? '平板' : '手机';
        const brandTag = dev.brandLabel ? `<span class="tag">${escapeHtml(dev.brandLabel)}</span>` : '';
        const statusTag = linked
          ? `<span class="tag ok">已连接 (${escapeHtml(linked.slot)})</span>`
          : usbReady
            ? `<span class="tag ok">USB 就绪</span>`
            : `<span class="tag">已记录</span>`;
        const pinTag = dev.pinned ? '<span class="tag ok">置顶</span>' : '';
        const addrHint = dev.wirelessSerial || (dev.wlanIp ? `${dev.wlanIp}${dev.wirelessPort ? ':' + dev.wirelessPort : ''}` : '') || dev.usbSerial || '-';
        const timeText = dev.lastConnectedAt ? new Date(dev.lastConnectedAt).toLocaleString() : '-';
        const dispName = demoMode ? maskDeviceName(dev.name, { isPad: dev.deviceType === 'pad' }) : dev.name;
        const dispMeta = demoMode
          ? `上次通道: ${escapeHtml(dev.lastMode || 'adb')} · 上次连接: ${escapeHtml(timeText)}`
          : `上次通道: ${escapeHtml(dev.lastMode || 'adb')} · 地址/序列号: ${escapeHtml(addrHint)} · 上次连接: ${escapeHtml(timeText)}`;
        return `
          <div class="device-item">
            <div>
              <div class="device-name">${escapeHtml(dispName)} ${demoMode ? '' : brandTag}<span class="tag">${typeLabel}</span>${pinTag}${statusTag}</div>
              <div class="device-meta">${dispMeta}</div>
            </div>
            <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
              ${linked
                ? `<button class="sm" onclick="switchActiveSlot('${escapeHtml(linked.slot)}')">切换查看</button>`
                : `<button class="primary sm" onclick="quickConnectSavedDevice('${escapeHtml(dev.id)}', false)">一键连接</button>`}
              <button class="sm" onclick="quickConnectSavedDevice('${escapeHtml(dev.id)}', true)">连接并投屏</button>
              <button class="sm ${dev.autoReconnect !== false ? 'km-active' : ''}" onclick="toggleSavedDeviceProp('${escapeHtml(dev.id)}', { autoReconnect: ${dev.autoReconnect === false ? 'true' : 'false'} })" title="启动时自动尝试重连">${dev.autoReconnect !== false ? '自动重连: 开' : '自动重连: 关'}</button>
              <button class="sm" onclick="toggleSavedDeviceProp('${escapeHtml(dev.id)}', { pinned: ${dev.pinned ? 'false' : 'true'} })">${dev.pinned ? '取消置顶' : '置顶'}</button>
              <button class="danger sm" onclick="deleteSavedDevice('${escapeHtml(dev.id)}')">移除</button>
            </div>
          </div>
        `;
      }).join('');
      setHtmlIfChanged(box, esHtml + savedHtml);
    }

    function dismissServiceWarnBanner() {
      state.serviceWarnDismissed = true;
      const banner = document.getElementById('serviceWarnBanner');
      if (banner) banner.classList.remove('show');
    }

    function dismissComponentWarnBanner() {
      state.componentWarnDismissed = true;
      const banner = document.getElementById('componentWarnBanner');
      if (banner) banner.classList.remove('show');
    }

    async function revealSetupScript() {
      try {
        const res = await api('/api/app/reveal-setup-script', 'POST', {});
        if (res && res.ok) {
          showToast(res.revealed ? '已在资源管理器中定位 setup-components.ps1，请右键使用 PowerShell 运行' : `脚本路径: ${res.path}`, '', null, 'success', 7000);
        } else {
          showToast((res && res.error) || '当前目录未找到 setup-components.ps1', '', null, 'warn', 6000);
        }
      } catch (err) {
        showErrorToast('定位同步脚本失败', err);
      }
    }

    function renderComponentHealth(health, service, es) {
      if (health && typeof health === 'object') {
        state.lastComponentHealth = health;
      }
      const ch = state.lastComponentHealth;
      const banner = document.getElementById('componentWarnBanner');
      const titleEl = document.getElementById('componentWarnTitle');
      const msgEl = document.getElementById('componentWarnMsg');
      const revealBtn = document.getElementById('btnRevealSetupScript');
      const camBtn = document.getElementById('btnComponentGoCamera');
      const aboutText = document.getElementById('aboutComponentHealthText');
      const aboutRevealBtn = document.getElementById('btnRevealSetupScriptAbout');

      if (!ch) return;

      const missingCore = Array.isArray(ch.missingCore) ? ch.missingCore : [];
      const missingOpt = Array.isArray(ch.missingOptional) ? ch.missingOptional : [];
      const hasScript = Boolean(ch.setupScriptPath);

      if (aboutText) {
        if (missingCore.length > 0) {
          const names = missingCore.map((x) => x.label).join('、');
          aboutText.textContent = `缺少 ${missingCore.length} 项核心组件（${names}）${missingOpt.length > 0 ? `；另缺 ${missingOpt.length} 项可选组件` : ''}`;
        } else if (ch.cameraDriverPathMissing) {
          aboutText.textContent = '核心组件完整；共享摄像头驱动注册路径已失效，可在「共享摄像头」页重新注册';
        } else if (ch.serviceBinPathMissing) {
          aboutText.textContent = '核心组件完整；vivoesService 服务路径已失效，授权启动即可自动修复';
        } else if (missingOpt.length > 0) {
          const optNames = missingOpt.map((x) => x.label).join('、');
          aboutText.textContent = `核心组件完整；缺少 ${missingOpt.length} 项可选组件（${optNames}）`;
        } else {
          aboutText.textContent = '核心组件与可选组件均完整，可独立于官方套件运行';
        }
      }
      if (aboutRevealBtn) {
        aboutRevealBtn.style.display = hasScript && (missingCore.length > 0 || missingOpt.length > 0) ? '' : 'none';
      }

      if (!banner) return;
      banner.classList.remove('is-error', 'is-info');

      const showStates = new Set(['missing_after_uninstall', 'unsynced_nobin_relying_on_official', 'stale_camera_driver']);
      if (!showStates.has(ch.state) || state.componentWarnDismissed) {
        banner.classList.remove('show');
        return;
      }

      if (ch.severity === 'error') banner.classList.add('is-error');
      else if (ch.severity === 'info') banner.classList.add('is-info');

      if (titleEl) {
        const icon = ch.severity === 'error' ? '⛔ ' : ch.severity === 'info' ? 'ℹ ' : '⚠ ';
        titleEl.textContent = `${icon}${ch.title || '官方组件完整度提示'}`;
      }
      if (msgEl) {
        const solText = Array.isArray(ch.solutions) && ch.solutions.length > 0 ? ` ${ch.solutions.join(' ')}` : '';
        msgEl.textContent = `${ch.message || ''}${solText}`.trim();
      }
      if (revealBtn) revealBtn.style.display = hasScript && missingCore.length > 0 ? '' : 'none';
      if (camBtn) camBtn.style.display = ch.state === 'stale_camera_driver' ? '' : 'none';
      banner.classList.add('show');
      if (typeof document !== 'undefined') {
        const compModal = document.getElementById('componentHealthModal');
        if (compModal && compModal.classList && compModal.classList.contains('open')) {
          renderComponentHealthModal();
        }
      }
    }

    function openComponentHealthModal() {
      const modal = document.getElementById('componentHealthModal');
      if (!modal) return;
      renderComponentHealthModal();
      openModalEl(modal);
    }

    function closeComponentHealthModal() {
      closeModalEl('componentHealthModal');
    }

    async function refreshComponentHealthModal() {
      const btn = document.getElementById('btnRefreshComponentHealth');
      if (btn) { btn.disabled = true; btn.textContent = '检测中...'; }
      try {
        const status = await api('/api/status');
        if (status && status.componentHealth) {
          renderComponentHealth(status.componentHealth, status.service, status.es);
        }
        renderComponentHealthModal();
        showToast('组件完整度已刷新', '', null, 'success', 2500);
      } catch (err) {
        showErrorToast('刷新组件完整度失败', err);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '重新检测'; }
      }
    }

    function renderComponentHealthModal() {
      const body = document.getElementById('componentHealthModalBody');
      const revealBtn = document.getElementById('btnRevealSetupScriptModal');
      if (!body) return;
      const ch = state.lastComponentHealth;
      if (!ch) {
        body.innerHTML = '<div class="empty" style="padding:20px;">暂未获取到组件检测信息，请点击「重新检测」</div>';
        if (revealBtn) revealBtn.style.display = 'none';
        return;
      }
      const comps = ch.components && typeof ch.components === 'object' ? Object.entries(ch.components) : [];
      const coreTotal = comps.filter(([, v]) => v && v.required).length;
      const coreOk = comps.filter(([, v]) => v && v.required && v.present).length;
      const optTotal = comps.filter(([, v]) => v && !v.required).length;
      const optOk = comps.filter(([, v]) => v && !v.required && v.present).length;
      const sevCls = ch.severity === 'error' ? 'err' : ch.severity === 'warn' ? 'warn' : ch.severity === 'info' ? '' : 'ok';
      const sevTxt = ch.severity === 'error' ? '缺少核心组件' : ch.severity === 'warn' ? '需留意' : ch.severity === 'info' ? '提示' : '完整';

      const rowsHtml = comps.map(([key, v]) => {
        const reqTag = v && v.required ? '<span class="tag">核心</span>' : '<span class="tag">可选</span>';
        const stTag = v && v.present ? '<span class="tag ok">已就绪</span>' : (v && v.required ? '<span class="tag err">缺失</span>' : '<span class="tag warn">未安装</span>');
        const pTxt = v && v.path ? `<div class="comp-health-path" title="${escapeHtml(v.path)}">${escapeHtml(v.path)}</div>` : '';
        return `
          <div class="comp-health-row">
            <div style="min-width:0; flex:1;">
              <div class="comp-health-name">${escapeHtml((v && v.label) || key)} ${reqTag}</div>
              ${pTxt}
            </div>
            <div>${stTag}</div>
          </div>
        `;
      }).join('');

      const metaBadges = [
        `<span class="tag ${sevCls}">${sevTxt}</span>`,
        `<span class="tag">${ch.isNobinPackage ? 'nobin 无组件包' : '完整/本地环境'}</span>`,
        `<span class="tag">核心 ${coreOk}/${coreTotal}</span>`,
        `<span class="tag">可选 ${optOk}/${optTotal}</span>`,
      ];
      if (ch.serviceBinPathMissing) metaBadges.push('<span class="tag warn">vivoesService 路径失效</span>');
      if (ch.cameraDriverPathMissing) metaBadges.push('<span class="tag warn">摄像头驱动路径失效</span>');

      const solHtml = Array.isArray(ch.solutions) && ch.solutions.length > 0
        ? `<div class="comp-health-sols"><div style="font-weight:600; margin-bottom:4px;">处理建议</div>${ch.solutions.map((s) => `<div>• ${escapeHtml(s)}</div>`).join('')}</div>`
        : '';

      body.innerHTML = `
        <div class="comp-health-summary">
          <div style="font-size:15px; font-weight:700; margin-bottom:6px;">${escapeHtml(ch.title || '官方组件完整度')}</div>
          <div class="row" style="gap:6px; flex-wrap:wrap; margin-bottom:8px;">${metaBadges.join('')}</div>
          <div class="hint" style="margin:0; line-height:1.55;">${escapeHtml(ch.message || '')}</div>
        </div>
        <div class="comp-health-list">${rowsHtml || '<div class="empty">无组件项</div>'}</div>
        ${solHtml}
      `;
      if (revealBtn) {
        revealBtn.style.display = ch.setupScriptPath ? '' : 'none';
      }
    }

    function renderServiceWarnBanner(service, es) {
      const banner = document.getElementById('serviceWarnBanner');
      const msgEl = document.getElementById('serviceWarnMsg');
      const retryBtn = document.getElementById('btnRetryVivoService');
      if (!banner) return;
      const isAvail = Boolean(es && es.available);
      if (isAvail) {
        state.serviceWarnDismissed = false;
        banner.classList.remove('show');
        return;
      }
      if (state.serviceWarnDismissed) {
        banner.classList.remove('show');
        return;
      }
      const needsElev = Boolean(service && service.needsElevation);
      if (retryBtn && !retryBtn.disabled) {
        retryBtn.textContent = needsElev ? '管理员授权启动（设为自启）' : '重试启动服务';
      }
      const isRepairableAfterUninstall = Boolean(
        state.lastComponentHealth && state.lastComponentHealth.state === 'stale_service_repairable'
      ) || Boolean(service && service.serviceBinPathMissing && service.bundledAvailable);
      const detail = isRepairableAfterUninstall
        ? '本地核心组件已就绪，但系统服务 vivoesService 仍指向已卸载的官方套件目录。点击「管理员授权启动（设为自启）」即可自动修复路径并启动。'
        : ((service && service.lastError) || (es && es.error) || '未检测到正在运行的 vivoesService 服务');
      if (msgEl) {
        msgEl.textContent = isRepairableAfterUninstall
          ? `${detail}（近场发现 / 蓝牙唤醒暂不可用；USB / 无线 ADB、扫码与局域网互联仍可正常使用）`
          : `原因：${detail}。近场发现 / 蓝牙唤醒暂不可用；USB / 无线 ADB、扫码与局域网互联仍可正常使用。`;
      }
      banner.classList.add('show');
    }

    async function retryStartVivoService() {
      const opts = arguments[0] && typeof arguments[0] === 'object' ? arguments[0] : {};
      const auto = Boolean(opts.auto);
      const btn = document.getElementById('btnRetryVivoService');
      if (btn) { btn.disabled = true; btn.textContent = '正在启动...'; }
      try {
        const res = await api('/api/es/start-service', 'POST', { allowElevation: true, setAutoStart: true });
        state.serviceWarnDismissed = false;
        renderServiceBadge(res.service, res.es);
        renderEsStatus(res.es);
        if (res.es && res.es.available) {
          showToast(
            res.result && res.result.elevated
              ? 'vivo 后台服务已启动并设为开机自启，后续启动将自动就绪'
              : 'vivo 后台服务已启动就绪',
            '',
            null,
            'success'
          );
          await refreshEsStatus().catch(() => {});
        } else if (res.result && res.result.canceled) {
          showToast('已取消管理员授权，可随时点击首页横幅中的「管理员授权启动（设为自启）」', '', null, 'warn', 7000);
        } else {
          const reason = (res.result && res.result.error) || (res.service && res.service.lastError) || (res.es && res.es.error) || '服务仍未就绪';
          if (!auto) {
            showToast(`启动未成功: ${reason}`, '连接中心', () => navTo('connect'), 'error', 8000);
          }
        }
      } catch (err) {
        showErrorToast('重试启动服务失败', err);
      } finally {
        if (btn) {
          btn.disabled = false;
          const needsElev = Boolean(state.lastServiceStatus && state.lastServiceStatus.needsElevation);
          btn.textContent = needsElev ? '管理员授权启动（设为自启）' : '重试启动服务';
        }
      }
    }

    function renderServiceBadge(service, es) {
      state.lastServiceStatus = service || null;
      const el = document.getElementById('serviceBadge');
      if (el) {
        const mode = (service && service.mode) || (es && es.available ? 'external' : 'none');
        if (mode === 'bundled') {
          el.textContent = '服务: 精简内置';
          el.className = 'badge connected';
        } else if (mode === 'external') {
          el.textContent = '服务: 系统复用';
          el.className = 'badge connected';
        } else {
          el.textContent = '服务: 未启动';
          el.className = 'badge';
        }
      }
      renderServiceWarnBanner(service, es);
      renderComponentHealth(null, service, es);
    }

    function renderAccount(acc, canNativeLogin) {
      const prevOpenId = (state.account && state.account.openId) || '';
      if (typeof canNativeLogin === 'boolean') state.canNativeLogin = canNativeLogin;
      if (acc) state.account = acc;
      const nextOpenId = (state.account && state.account.openId) || '';
      if (prevOpenId !== nextOpenId) {
        if (typeof resetCloudWebviewCache === 'function') resetCloudWebviewCache();
        if (state.docs) {
          state.docs.loaded = false;
          state.docs.documents = [];
          state.docs.counts = { all: 0, pdf: 0, word: 0, excel: 0, ppt: 0, txt: 0 };
          state.docs.lastSyncAt = null;
          if (typeof renderDocsList === 'function') renderDocsList();
        }
      }
      const profileBtn = document.getElementById('sidebarProfileBtn');
      const badge = document.getElementById('accountBadge');
      const loginBtn = document.getElementById('loginBtn');
      const logoutBtn = document.getElementById('logoutBtn');
      const qrHint = document.getElementById('qrModeTag');
      if (state.account && state.account.loggedIn) {
        const demo = isDemoMode();
        const label = demo ? '已登录（演示模式）' : (state.account.nickName || state.account.phone || state.account.openId);
        if (badge) {
          badge.textContent = getMaskedAccountBadgeText();
          badge.className = 'badge connected';
        }
        if (loginBtn) loginBtn.style.display = 'none';
        if (logoutBtn) logoutBtn.style.display = 'inline-block';
        if (profileBtn) profileBtn.setAttribute('data-tip', demo ? '已登录（演示模式） · 点击退出账号' : `已登录 (${label}) · 点击退出账号`);
        if (qrHint) qrHint.textContent = demo
          ? '当前模式: 已登录（演示模式），扫码或近场均可自动携带账号态'
          : `当前模式: 已登录 (${label})，扫码或近场均可自动携带账号态`;
      } else {
        if (badge) {
          badge.textContent = '游客模式 (可扫码/USB)';
          badge.className = 'badge';
        }
        if (loginBtn) {
          loginBtn.style.display = 'inline-block';
          loginBtn.disabled = !state.canNativeLogin;
          loginBtn.title = state.canNativeLogin ? '打开 vivo 官方登录窗口' : '请通过 vivo-connect.exe 桌面端使用内置账号登录';
        }
        if (logoutBtn) logoutBtn.style.display = 'none';
        if (profileBtn) profileBtn.setAttribute('data-tip', '游客模式 · 点击登录 vivo 账号');
        if (qrHint) qrHint.textContent = '当前模式: 游客模式 (免登录也可扫码/USB直连；登录账号后支持控制中心同步)';
      }
      if (typeof syncOnboardingUi === 'function') syncOnboardingUi();
    }

    function renderQrStatus(st) {
      if (!st) return;
      state.qrStatus = st;
      const textEl = document.getElementById('qrStatusText');
      const cancelBtn = document.getElementById('qrCancelBtn');
      const createBtn = document.getElementById('qrCreateBtn');
      if (st.status === 'waiting') {
        textEl.textContent = '二维码已生成，等待手机端扫码确认...';
        textEl.style.color = '#fcd34d';
        cancelBtn.style.display = 'inline-block';
        createBtn.textContent = '刷新二维码';
      } else if (st.status === 'scanned') {
        textEl.textContent = isDemoMode()
          ? '已扫码: 演示设备，正在建链...'
          : `已扫码: ${st.deviceName || 'vivo 设备'} (${st.ip || ''})，正在建链...`;
        textEl.style.color = '#86efac';
        cancelBtn.style.display = 'none';
        createBtn.textContent = '生成连接二维码';
      } else if (st.status === 'expired') {
        textEl.textContent = st.message || '二维码已过期，请重新生成';
        textEl.style.color = '#fca5a5';
        cancelBtn.style.display = 'none';
        createBtn.textContent = '重新生成二维码';
      } else {
        textEl.textContent = '等待生成二维码';
        textEl.style.color = 'var(--text)';
        cancelBtn.style.display = 'none';
        createBtn.textContent = '生成连接二维码';
      }
    }

    async function openAccountLogin() {
      const btn = document.getElementById('loginBtn');
      if (btn) {
        btn.disabled = true;
        btn.textContent = '登录窗口已打开...';
      }
      try {
        const res = await api('/api/account/login', 'POST', {});
        renderAccount(res.account, true);
        await refreshEsStatus();
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'warn', tag: 'ACCOUNT', message: err.message });
        showErrorToast('打开登录窗口失败', err);
      } finally {
        if (btn) {
          btn.disabled = !state.canNativeLogin;
          btn.textContent = '登录 vivo 账号';
        }
      }
    }

    function handleSidebarProfileClick() {
      if (state.account && state.account.loggedIn) {
        openLogoutConfirmModal();
        return;
      }
      if (!state.canNativeLogin) {
        showToast('请通过桌面客户端（vivo-connect.exe）登录 vivo 账号', '', null, 'warn');
        return;
      }
      openAccountLogin();
    }

    function openLogoutConfirmModal() {
      const modal = document.getElementById('logoutConfirmModal');
      const txt = document.getElementById('logoutConfirmAccountText');
      if (txt && state.account && state.account.loggedIn) {
        if (isDemoMode()) {
          txt.textContent = '确认退出当前登录的 vivo 账号吗？退出后云端同步、云盘与查找设备登录态将被清除。';
        } else {
          const label = state.account.nickName || state.account.phone || state.account.openId || '';
          txt.textContent = `确认退出当前登录的 vivo 账号「${label}」吗？退出后云端同步、云盘与查找设备登录态将被清除。`;
        }
      }
      openModalEl(modal);
    }

    function closeLogoutConfirmModal() {
      closeModalEl('logoutConfirmModal');
    }

    async function confirmLogoutAccount() {
      closeLogoutConfirmModal();
      await logoutAccount();
    }

    async function logoutAccount() {
      try {
        const res = await api('/api/account/logout', 'POST', {});
        renderAccount(res.account);
        await refreshEsStatus();
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'ACCOUNT', message: err.message });
        showErrorToast('退出账号失败', err);
      }
    }

    async function createQrCode() {
      const btn = document.getElementById('qrCreateBtn');
      const box = document.getElementById('qrBox');
      btn.disabled = true;
      btn.textContent = '生成中...';
      try {
        const res = await api('/api/qr/create', 'POST', {});
        box.innerHTML = `<img src="${escapeHtml(res.qrDataUrl)}" alt="vivo 连接二维码" />`;
        renderQrStatus({ status: 'waiting', sid: res.sid, loggedIn: res.loggedIn });
      } catch (err) {
        renderQrStatus({ status: 'expired', message: err.message });
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'QR', message: err.message });
        showErrorToast('生成二维码失败', err);
      } finally {
        btn.disabled = false;
      }
    }

    async function cancelQrCode() {
      try {
        await api('/api/qr/cancel', 'POST', {});
        document.getElementById('qrBox').innerHTML = '<span style="font-size:12px; color:var(--muted); text-align:center; padding:8px;">已取消</span>';
        renderQrStatus({ status: 'idle' });
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'QR', message: err.message });
        showErrorToast('取消扫码失败', err);
      }
    }

    async function refreshEsStatus() {
      try {
        const res = await api('/api/status');
        renderServiceBadge(res.service, res.es);
        renderAccount(res.account, res.canNativeLogin);
        renderEsStatus(res.es);
        renderCallbackStatus(res.callbackServer);
      } catch (err) {
        renderEsStatus({ available: false, error: err.message });
      }
    }

    function _diagLevelTag(level) {
      if (level === 'ok') return { cls: 'tag ok', label: '正常' };
      if (level === 'warn') return { cls: 'tag warn', label: '注意' };
      if (level === 'error') return { cls: 'tag err', label: '异常' };
      return { cls: 'tag', label: '提示' };
    }

    function closeConnectDiagCard() {
      const card = document.getElementById('connectDiagCard');
      if (card) card.style.display = 'none';
    }

    function renderConnectionDiagnostics(diag) {
      const card = document.getElementById('connectDiagCard');
      const listEl = document.getElementById('connectDiagList');
      const badgeEl = document.getElementById('connectDiagBadge');
      const actionsEl = document.getElementById('connectDiagActions');
      if (!card || !listEl) return;
      card.style.display = '';
      if (badgeEl) {
        const lv = _diagLevelTag(diag && diag.summaryLevel);
        badgeEl.className = lv.cls;
        badgeEl.textContent = diag && diag.summaryLevel === 'ok'
          ? '体检通过'
          : diag && diag.summaryLevel === 'warn'
            ? '发现风险项'
            : '发现异常';
      }
      const checks = Array.isArray(diag && diag.checks) ? diag.checks : [];
      listEl.innerHTML = checks.map((c) => {
        const lv = _diagLevelTag(c.level);
        return `
          <div class="connect-diag-row">
            <div class="connect-diag-row-main">
              <div class="connect-diag-row-title">${escapeHtml(c.label || '')}</div>
              <div class="connect-diag-row-sum">${escapeHtml(c.summary || '')}</div>
              ${c.detail ? `<div class="connect-diag-row-detail">${escapeHtml(c.detail)}</div>` : ''}
            </div>
            <span class="${lv.cls}" style="flex-shrink:0;">${lv.label}</span>
          </div>
        `;
      }).join('');
      if (actionsEl) {
        const btns = [];
        if (diag && diag.actions && diag.actions.canRestartVivoes) {
          btns.push('<button type="button" class="sm primary" onclick="restartDependenciesAndRediagnose()">重启/同步依赖服务</button>');
        }
        if (diag && diag.actions && diag.actions.canAdbWakeDirect) {
          const ser = (diag.adbAssist && diag.adbAssist.serial) ? String(diag.adbAssist.serial) : '';
          const safeSer = escapeHtml(ser.replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
          btns.push(`<button type="button" class="sm primary" onclick="runAdbWakeDirectConnect('${safeSer}')">通过 ADB 唤醒并直连 10380</button>`);
        }
        btns.push('<button type="button" class="sm" onclick="runConnectionDiagnostics()">重新体检</button>');
        btns.push('<button type="button" class="sm text" onclick="closeConnectDiagCard()">收起</button>');
        actionsEl.innerHTML = btns.join('');
      }
    }

    async function runConnectionDiagnostics() {
      const btn = document.getElementById('btnRunConnectDiag');
      if (btn) {
        btn.disabled = true;
        btn.textContent = '体检中...';
      }
      try {
        const ipInput = document.getElementById('adbTargetIp');
        const selSlot = document.getElementById('adbTargetSlotSelect');
        const targetIp = (ipInput && ipInput.value ? ipInput.value : '').trim();
        const slot = (selSlot && selSlot.value ? selSlot.value : '').trim();
        const diag = await api('/api/connect/diagnose', 'POST', { targetIp, slot });
        renderConnectionDiagnostics(diag);
        if (diag && diag.summaryLevel === 'ok') {
          showToast('连接体检完成，各项通道正常', '', null, 'success', 3500);
        } else if (diag && diag.actions && diag.actions.canAdbWakeDirect && diag.adbAssist && diag.adbAssist.ipMismatch) {
          showToast(`检测到云端 IP 缓存与 ADB 真实 IP (${diag.adbAssist.realWlanIp}) 不一致`, 'ADB 直连', () => runAdbWakeDirectConnect(diag.adbAssist.serial), 'warn', 7000);
        }
      } catch (err) {
        showErrorToast('连接体检失败', err);
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = '一键连接体检';
        }
      }
    }

    async function restartDependenciesAndRediagnose() {
      try {
        showToast('正在重启/同步依赖服务...', '', null, 'info', 3000);
        await api('/api/app/restart-dependencies', 'POST', {});
        await new Promise((r) => setTimeout(r, 900));
        await refreshEsStatus();
        await runConnectionDiagnostics();
      } catch (err) {
        showErrorToast('重启依赖服务失败', err);
      }
    }

    async function runAdbWakeDirectConnect(serial = '') {
      try {
        const selSlot = document.getElementById('adbTargetSlotSelect');
        const slot = (selSlot && selSlot.value ? selSlot.value : '').trim();
        showToast('正在通过 ADB 唤醒手机 10380 服务并直连...', '', null, 'info', 4000);
        const res = await api('/api/connect/adb-wake-direct', 'POST', { serial, slot });
        if (res && res.connections) renderConnections(res.connections);
        showToast(`已通过 ADB 唤醒并直连 10380 (${res.serial || serial})`, '', null, 'success', 4500);
        await runConnectionDiagnostics();
      } catch (err) {
        showErrorToast('ADB 唤醒直连失败', err);
      }
    }

    async function scanEs(kind) {
      const btnMap = {
        preconnect: 'esScanPreBtn',
        ssdp: 'esScanSsdpBtn',
        ble: 'esScanBleBtn',
      };
      const endpointMap = {
        preconnect: '/api/es/scan-preconnect',
        ssdp: '/api/es/scan-ssdp',
        ble: '/api/es/scan-ble',
      };
      const tagMap = {
        preconnect: 'ES-PRE',
        ssdp: 'ES-SSDP',
        ble: 'ES-BLE',
      };
      const btn = document.getElementById(btnMap[kind]);
      const origText = btn.textContent;
      btn.disabled = true;
      btn.textContent = kind === 'preconnect' ? '扫描预连接中...' : kind === 'ble' ? '蓝牙扫描中 (4.5s)...' : '局域网扫描中 (3.5s)...';
      try {
        const res = await api(endpointMap[kind], 'POST', { durationMs: kind === 'ble' ? 4500 : 3500 });
        renderEsDevices(res.devices);
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: tagMap[kind], message: err.message });
        showErrorToast('近场扫描失败', err);
      } finally {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }

    async function connectEs(mode, deviceId) {
      const scheme = document.getElementById('schemeSelect').value;
      const token = document.getElementById('manualToken').value.trim();
      try {
        const res = await api('/api/es/connect', 'POST', { mode, deviceId, scheme, token });
        return { ok: true, connection: res && res.connection };
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'ES', message: err.message });
        showErrorToast('近场连接失败', err);
        return { ok: false, error: err.message };
      }
    }

    function isPreconnectTargetConnected(target) {
      if (!target || !target.deviceId) return false;
      return getAllDeviceEntries().some(
        (c) =>
          c &&
          c.status === 'connected' &&
          (c.connectedDeviceId === target.deviceId || (c.deviceInfo && c.deviceInfo.phoneBleId === target.deviceId))
      );
    }

    async function tryConnectPreconnectTargetOnce(target, attempt, maxAttempts, { labelUnit = '次', deferHint = false } = {}) {
      const typeLabel = target && target.deviceType === 'pad' ? '平板' : '手机';
      const devName = (target && target.deviceName) || (target && target.deviceId) || typeLabel;
      const deviceId = target && target.deviceId;
      if (state.autoConnectSuspended) {
        return { ok: false, skipped: true, name: devName, error: '已暂停自动连接' };
      }
      if (isPreconnectTargetConnected(target)) {
        return { ok: true, alreadyConnected: true, name: devName };
      }
      appendLog({
        time: new Date().toISOString(),
        level: 'info',
        tag: 'AUTO',
        message: `自动发起预连接 (${typeLabel}，第 ${attempt}/${maxAttempts} ${labelUnit}): ${devName} (${deviceId})`,
      });
      const res = await connectEs((target && target.source) || 'es-preconnect', deviceId);
      if ((res && res.ok && (!res.connection || res.connection.status === 'connected')) || isPreconnectTargetConnected(target)) {
        return { ok: true, name: devName };
      }
      const lastError = (res && res.error) || '连接未就绪';
      appendLog({
        time: new Date().toISOString(),
        level: 'warn',
        tag: 'AUTO',
        message: `${devName} 自动预连接第 ${attempt}/${maxAttempts} ${labelUnit}失败: ${lastError}${deferHint ? '，优先尝试其他设备' : ''}`,
      });
      return { ok: false, name: devName, error: lastError };
    }

    var _onboardingStep = 0;
    var _onboardingIsTest = false;

    function syncOnboardingUi() {
      const theme = (document.documentElement && document.documentElement.getAttribute('data-theme')) === 'light' ? 'light' : 'dark';
      const darkBtn = document.getElementById('obThemeDark');
      const lightBtn = document.getElementById('obThemeLight');
      if (darkBtn) darkBtn.classList.toggle('active', theme === 'dark');
      if (lightBtn) lightBtn.classList.toggle('active', theme === 'light');

      const p = state.appPrefs || {};
      const canAutoLaunch = state.canAutoLaunch !== false && Boolean(window.vivoWin || state.canAutoLaunch);
      const launchChk = document.getElementById('obAutoLaunchCheck');
      const launchMinChk = document.getElementById('obAutoLaunchMinCheck');
      const launchSub = document.getElementById('obAutoLaunchSub');
      if (launchChk) {
        launchChk.checked = Boolean(p.autoLaunch);
        launchChk.disabled = !canAutoLaunch;
      }
      if (launchMinChk) {
        launchMinChk.checked = Boolean(p.autoLaunchMinimized);
        launchMinChk.disabled = !canAutoLaunch || !p.autoLaunch;
      }
      if (launchSub) {
        launchSub.textContent = canAutoLaunch
          ? '登录 Windows 时自动启动 vivo 轻连'
          : '仅桌面客户端 (.exe) 支持开机自启动';
      }

      const exitBtn = document.getElementById('obCloseExit');
      const minBtn = document.getElementById('obCloseMinimize');
      const closeMode = p.closeBehavior === 'minimize' ? 'minimize' : 'exit';
      if (exitBtn) exitBtn.classList.toggle('active', closeMode === 'exit');
      if (minBtn) minBtn.classList.toggle('active', closeMode === 'minimize');

      const obLoginTitle = document.getElementById('obAccountStatusTitle');
      const obLoginSub = document.getElementById('obAccountStatusSub');
      const obLoginTag = document.getElementById('obAccountStatusTag');
      const obLoginBtn = document.getElementById('btnOnboardingLogin');
      const isLoggedIn = Boolean(state.account && state.account.loggedIn);
      const demoOn = typeof isDemoMode === 'function' && isDemoMode();
      if (isLoggedIn) {
        const acctLabel = demoOn ? '演示账号' : (state.account.nickName || state.account.phone || state.account.openId || 'vivo 账号');
        if (obLoginTitle) obLoginTitle.textContent = `已登录：${acctLabel}`;
        if (obLoginSub) obLoginSub.textContent = '云端同步与跨网互联已就绪，可直接点击「下一步」继续';
        if (obLoginTag) {
          obLoginTag.textContent = demoOn ? '已登录（演示）' : '已登录';
          obLoginTag.style.display = '';
        }
        if (obLoginBtn) obLoginBtn.style.display = 'none';
      } else {
        if (obLoginTitle) obLoginTitle.textContent = '当前为游客模式';
        if (obLoginSub) {
          obLoginSub.textContent = state.canNativeLogin
            ? '点击右侧按钮打开 vivo 官方登录窗口'
            : '请通过桌面客户端（vivo-connect.exe）使用内置账号登录，当前可先点击「下一步」跳过';
        }
        if (obLoginTag) obLoginTag.style.display = 'none';
        if (obLoginBtn) {
          obLoginBtn.style.display = '';
          obLoginBtn.disabled = !state.canNativeLogin;
          obLoginBtn.title = state.canNativeLogin ? '打开 vivo 官方登录窗口' : '请通过 vivo-connect.exe 桌面端使用内置账号登录';
        }
      }

      const testBadge = document.getElementById('obTestBadge');
      if (testBadge) testBadge.style.display = _onboardingIsTest ? '' : 'none';
    }

    async function triggerOnboardingAccountLogin() {
      if (state.account && state.account.loggedIn) {
        syncOnboardingUi();
        return;
      }
      if (!state.canNativeLogin) {
        showToast('请通过桌面客户端（vivo-connect.exe）登录 vivo 账号', '', null, 'warn');
        return;
      }
      const btn = document.getElementById('btnOnboardingLogin');
      if (btn) {
        btn.disabled = true;
        btn.textContent = '登录窗口已打开...';
      }
      try {
        await openAccountLogin();
      } finally {
        if (btn) {
          btn.textContent = '登录 vivo 账号';
          btn.disabled = !state.canNativeLogin;
        }
        syncOnboardingUi();
      }
    }

    function renderOnboardingStep(stepIdx) {
      const clamped = Math.max(0, Math.min(4, Number(stepIdx) || 0));
      _onboardingStep = clamped;
      document.querySelectorAll('#onboardingModal [data-ob-pane]').forEach((el) => {
        el.classList.toggle('active', Number(el.getAttribute('data-ob-pane')) === clamped);
      });
      document.querySelectorAll('#onboardingModal [data-ob-dot]').forEach((el) => {
        const idx = Number(el.getAttribute('data-ob-dot'));
        el.classList.toggle('active', idx === clamped);
        el.classList.toggle('done', idx < clamped);
      });
      const prevBtn = document.getElementById('btnOnboardingPrev');
      const nextBtn = document.getElementById('btnOnboardingNext');
      const finishBtn = document.getElementById('btnOnboardingFinish');
      const finishConnBtn = document.getElementById('btnOnboardingFinishConnect');
      if (prevBtn) prevBtn.disabled = clamped === 0;
      if (nextBtn) nextBtn.style.display = clamped < 4 ? '' : 'none';
      if (finishBtn) finishBtn.style.display = clamped === 4 ? '' : 'none';
      if (finishConnBtn) finishConnBtn.style.display = clamped === 4 ? '' : 'none';
    }

    function onboardingStepTo(stepIdx) {
      renderOnboardingStep(stepIdx);
    }

    function openOnboardingTutorial({ isTest = false } = {}) {
      _onboardingIsTest = Boolean(isTest);
      syncOnboardingUi();
      renderOnboardingStep(0);
      openModalEl('onboardingModal');
    }

    function setOnboardingTheme(theme) {
      setTheme(theme === 'light' ? 'light' : 'dark');
      syncOnboardingUi();
    }

    async function setOnboardingCloseBehavior(mode) {
      await setCloseBehavior(mode === 'minimize' ? 'minimize' : 'exit');
      syncOnboardingUi();
    }

    async function markOnboardingCompleteIfNeeded() {
      if (_onboardingIsTest) return;
      try { localStorage.setItem('vivo_onboarding_done', '1'); } catch (_) {}
      if (state.appPrefs) state.appPrefs.onboardingCompleted = true;
      try {
        await updateAppPrefs({ onboardingCompleted: true });
      } catch (_) {}
    }

    async function skipOnboardingTutorial() {
      closeModalEl('onboardingModal');
      await markOnboardingCompleteIfNeeded();
      if (_onboardingIsTest) {
        showToast('已退出教程测试预览');
      }
    }

    async function finishOnboardingTutorial({ goConnect = false } = {}) {
      closeModalEl('onboardingModal');
      await markOnboardingCompleteIfNeeded();
      if (goConnect && typeof navTo === 'function') {
        navTo('connect');
      } else if (!_onboardingIsTest) {
        showToast('设置已完成，欢迎使用 vivo 轻连', '连接设备', () => navTo('connect'));
      } else {
        showToast('首次使用教程测试完成');
      }
    }

    async function autoConnectPreconnectDevice(target, { maxAttempts = 5, retryDelayMs = 0 } = {}) {
      const typeLabel = target && target.deviceType === 'pad' ? '平板' : '手机';
      const devName = (target && target.deviceName) || (target && target.deviceId) || typeLabel;
      if (state.autoConnectSuspended) {
        return { ok: false, skipped: true, attempts: 0, name: devName, error: '已暂停自动连接' };
      }
      let lastError = '';

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const r = await tryConnectPreconnectTargetOnce(target, attempt, maxAttempts, { labelUnit: '次' });
        if (r.skipped) {
          return { ok: false, skipped: true, attempts: attempt - 1, name: devName, error: r.error };
        }
        if (r.ok) {
          return { ok: true, attempts: r.alreadyConnected ? attempt - 1 : attempt, name: devName };
        }
        lastError = r.error || '连接未就绪';
        if (attempt < maxAttempts && retryDelayMs > 0) {
          await new Promise((res) => setTimeout(res, retryDelayMs));
        }
      }
      return { ok: false, attempts: maxAttempts, name: devName, error: lastError };
    }

    async function autoConnectPreconnectDevices(targets, { maxRounds = 5, retryDelayMs = 0 } = {}) {
      const seen = new Set();
      let pending = [];
      for (const target of Array.isArray(targets) ? targets : []) {
        const id = target && target.deviceId;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const typeLabel = target.deviceType === 'pad' ? '平板' : '手机';
        pending.push({
          target,
          name: target.deviceName || id || typeLabel,
          attempts: 0,
          lastError: '',
        });
      }
      const results = [];
      let suspended = false;
      let roundsRun = 0;

      for (let round = 1; round <= maxRounds && pending.length > 0; round += 1) {
        if (state.autoConnectSuspended) {
          suspended = true;
          break;
        }
        roundsRun = round;
        const nextPending = [];
        for (let idx = 0; idx < pending.length; idx += 1) {
          if (state.autoConnectSuspended) {
            suspended = true;
            break;
          }
          const item = pending[idx];
          const hasNextPeer = idx < pending.length - 1;
          const r = await tryConnectPreconnectTargetOnce(item.target, round, maxRounds, {
            labelUnit: '轮',
            deferHint: hasNextPeer,
          });
          if (r.skipped) {
            suspended = true;
            break;
          }
          if (r.ok) {
            results.push({ ok: true, deviceId: item.target.deviceId, name: r.name, attempts: r.alreadyConnected ? item.attempts : item.attempts + 1 });
            continue;
          }
          item.attempts += 1;
          item.lastError = r.error || '连接未就绪';
          nextPending.push(item);
        }
        if (suspended) break;
        pending = nextPending;
        if (pending.length > 0 && round < maxRounds && retryDelayMs > 0) {
          await new Promise((res) => setTimeout(res, retryDelayMs));
        }
      }

      if (!suspended) {
        for (const item of pending) {
          results.push({ ok: false, deviceId: item.target.deviceId, name: item.name, attempts: item.attempts, error: item.lastError });
        }
      }
      const failedNames = suspended ? [] : pending.map((item) => item.name);
      return { ok: failedNames.length === 0, suspended, roundsRun, failedNames, results };
    }

    async function scanLanDevices() {
      const btn = document.getElementById('scanLanBtn');
      btn.disabled = true;
      btn.textContent = '广播扫描中 (3.5s)...';
      try {
        const res = await api('/api/lan/scan', 'POST', { durationMs: 3500 });
        if (res.localIps) renderLocalIps(res.localIps);
        renderLanDevices(res.devices);
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'SSDP', message: err.message });
        showErrorToast('局域网扫描失败', err);
      } finally {
        btn.disabled = false;
        btn.textContent = '扫描局域网设备';
      }
    }

    async function connectLan(ip, port = 10380, deviceType = '', slot = '') {
      document.getElementById('manualIp').value = ip;
      document.getElementById('manualPort').value = port;
      const scheme = document.getElementById('schemeSelect').value;
      const token = document.getElementById('manualToken').value.trim();
      try {
        await api('/api/lan/connect', 'POST', { ip, port, scheme, token, deviceType, slot: slot || undefined });
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'LAN', message: err.message });
        showErrorToast('局域网连接失败', err);
      }
    }

    function connectManualLan() {
      const ip = document.getElementById('manualIp').value.trim();
      const port = Number(document.getElementById('manualPort').value) || 10380;
      if (!ip) {
        showToast('请先输入手机或平板的局域网 IP', '', null, 'warn', 4000);
        return;
      }
      connectLan(ip, port, '', document.getElementById('manualSlotSelect').value);
    }

    function _isCloudPeerPad(peer) {
      const dt = String((peer && peer.deviceType) || '').trim().toLowerCase();
      return dt === 'pad' || dt === '2';
    }

    function _getCloudPeerSlotMap() {
      const map = new Map();
      const cloud = (state.features && state.features.cloud) || state.cloud || {};
      const peers = Array.isArray(cloud.peers) ? cloud.peers.filter((p) => p && p.status === 'connected') : [];
      if (!peers.length) return map;
      const all = getAllDeviceEntries();
      const nearAliveIds = new Set();
      const nearAliveBySlot = new Set();
      for (const d of all) {
        if (!d || !d.slot) continue;
        if (d.status === 'connected' || d.status === 'connecting') {
          nearAliveBySlot.add(d.slot);
          const id = String((d.deviceInfo && (d.deviceInfo.mobileDeviceId || d.deviceInfo.deviceId)) || '').trim();
          if (id) nearAliveIds.add(id);
        }
      }
      const unmapped = peers.filter((p) => {
        const pid = String(p.mobileDeviceId || '').trim();
        return !pid || !nearAliveIds.has(pid);
      });
      const candidateSlots = [];
      for (const base of ['phone', 'pad']) {
        if (!all.some((d) => d && d.slot === base)) candidateSlots.push(base);
      }
      for (const d of all) {
        if (d && d.slot && !candidateSlots.includes(d.slot)) candidateSlots.push(d.slot);
      }
      const usedSlots = new Set(nearAliveBySlot);
      for (const p of unmapped) {
        const wantPad = _isCloudPeerPad(p);
        const freeSlot = candidateSlots.find((s) => !usedSlots.has(s) && isPadSlot(s) === wantPad);
        if (freeSlot) {
          map.set(freeSlot, p);
          usedSlots.add(freeSlot);
        }
      }
      return map;
    }

    function getCloudPeerForSlot(slot) {
      const s = String(slot || '').trim();
      if (!s) return null;
      return _getCloudPeerSlotMap().get(s) || null;
    }

    async function disconnect(slot = 'all') {
      try {
        if (slot && slot !== 'all') {
          const conn = (state.connections && state.connections[slot]) || null;
          const nearAlive = conn && (conn.status === 'connected' || conn.status === 'connecting');
          const cPeer = !nearAlive ? getCloudPeerForSlot(slot) : null;
          if (cPeer) {
            await disconnectCloudDevice(cPeer.cloudDeviceId);
            return;
          }
        }
        await api('/api/disconnect', 'POST', { slot });
        if (slot === 'all') {
          const cloud = (state.features && state.features.cloud) || state.cloud || {};
          const peers = Array.isArray(cloud.peers) ? cloud.peers.filter((p) => p && p.status === 'connected') : [];
          for (const p of peers) {
            await disconnectCloudDevice(p.cloudDeviceId).catch(() => {});
          }
        }
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'CONN', message: err.message });
        showErrorToast('断开连接失败', err);
      }
    }

    async function switchActiveSlot(slot, { skipFmLoad = false } = {}) {
      try {
        const res = await api('/api/active-slot', 'POST', { slot });
        if (res.connections) renderConnections(res.connections);
        if (!skipFmLoad) {
          state.fm.path = '/';
          state.fm.lastSignature = '';
          state.fm.loadSeq = (state.fm.loadSeq || 0) + 1;
          const fmPathInput = document.getElementById('fmPathInput');
          if (fmPathInput) fmPathInput.value = '/';
          const conn = state.connections[slot];
          if ((conn && conn.status === 'connected') || (typeof getCloudPeerForSlot === 'function' && Boolean(getCloudPeerForSlot(slot)))) {
            loadFmFiles().catch(() => {});
          }
        }
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'UI', message: err.message });
        showErrorToast('切换设备失败', err);
      }
    }

    let sidebarSlotsInitialized = false;
    let prevSidebarListSig = '';
    const prevSidebarSlots = new Set();
    const prevSidebarStatuses = new Map();

    function scheduleNavAnimCleanup(container) {
      if (!container || typeof container.querySelectorAll !== 'function') return;
      container.querySelectorAll('.nav-enter, .nav-just-connected').forEach((el) => {
        if (!el || !el.classList) return;
        const clear = () => {
          if (el._navAnimTimer) {
            clearTimeout(el._navAnimTimer);
            el._navAnimTimer = null;
          }
          el.classList.remove('nav-enter', 'nav-just-connected');
        };
        if (el._navAnimTimer) clearTimeout(el._navAnimTimer);
        const onEnd = (ev) => {
          if (ev && ev.target && ev.target !== el) return;
          if (ev && ev.animationName && ev.animationName !== 'navConnectPulse' && ev.animationName !== 'navSlideIn') return;
          clear();
        };
        if (typeof el.addEventListener === 'function') {
          el.addEventListener('animationend', onEnd);
        }
        el._navAnimTimer = setTimeout(clear, 850);
      });
    }

    function renderConnections(payload) {
      if (!payload) return;
      _batchRenderDepth += 1;
      try {
      state.connections = payload;
      if (payload.autoConnectSuspended !== undefined) {
        state.autoConnectSuspended = Boolean(payload.autoConnectSuspended);
      }
      const activeSlot = payload.activeSlot || 'phone';
      const entries = getAllDeviceEntries();
      const visible = getVisibleDeviceSlots();

      const demoMode = isDemoMode();
      // 侧边栏动态设备列表（均支持拖拽文件发送，新增条目与连接成功带过渡动效）
      const navList = document.getElementById('navDeviceList');
      if (navList) {
        const listSig = visible.map((d) => {
          const nearOn = d.status === 'connected';
          const cPeer = !nearOn ? getCloudPeerForSlot(d.slot) : null;
          const rawNm = (d.deviceInfo && d.deviceInfo.mobileDeviceName) || d.ip || (cPeer && cPeer.deviceName) || '';
          const name = demoMode
            ? maskDeviceName(rawNm, { slot: d.slot, isPad: isPadSlot(d.slot), disconnectedFallback: d.slot === 'phone' ? '手机' : d.slot === 'pad' ? '平板' : d.slot })
            : (rawNm || (d.slot === 'phone' ? '手机' : d.slot === 'pad' ? '平板' : d.slot));
          return `${demoMode ? '1' : '0'}|${d.slot}|${isPadSlot(d.slot) ? '1' : '0'}|${d.status || ''}|${cPeer ? 'cloud' : ''}|${name}`;
        }).join('\n');
        if (listSig !== prevSidebarListSig || !sidebarSlotsInitialized) {
          prevSidebarListSig = listSig;
          navList.innerHTML = visible.map((d) => {
            const icon = isPadSlot(d.slot) ? '#i-tablet' : '#i-phone';
            const nearOn = d.status === 'connected';
            const cPeer = !nearOn ? getCloudPeerForSlot(d.slot) : null;
            const on = nearOn || Boolean(cPeer);
            const busy = d.status === 'connecting';
            const dotCls = 'nav-dot' + (on ? ' on' : busy ? ' busy' : '');
            const rawNm = (d.deviceInfo && d.deviceInfo.mobileDeviceName) || d.ip || (cPeer && cPeer.deviceName) || '';
            const name = demoMode
              ? maskDeviceName(rawNm, { slot: d.slot, isPad: isPadSlot(d.slot), disconnectedFallback: d.slot === 'phone' ? '手机' : d.slot === 'pad' ? '平板' : d.slot })
              : (rawNm || (d.slot === 'phone' ? '手机' : d.slot === 'pad' ? '平板' : d.slot));
            const isNewSlot = sidebarSlotsInitialized && !prevSidebarSlots.has(d.slot);
            const justConnected = on && prevSidebarStatuses.get(d.slot) !== 'connected';
            const animCls = `${isNewSlot ? ' nav-enter' : ''}${justConnected ? ' nav-just-connected' : ''}`;
            const navTip = `${name} · ${nearOn ? '已连接' : cPeer ? '云端跨网已连接' : busy ? '连接中' : '未连接'}`;
            return `<button class="nav${animCls}" data-page="files" data-slot="${escapeHtml(d.slot)}" data-drop-slot="${escapeHtml(d.slot)}" data-full-name="${escapeHtml(name)}" data-tip="${escapeHtml(navTip)}" onclick="navDevice('${escapeHtml(d.slot)}')"><svg class="ic"><use href="${icon}"/></svg><span class="grow">${escapeHtml(name)}</span><span class="${dotCls}"></span></button>`;
          }).join('');
          scheduleNavAnimCleanup(navList);
          sidebarSlotsInitialized = true;
        }
        prevSidebarSlots.clear();
        prevSidebarStatuses.clear();
        for (const d of visible) {
          const cPeer = d.status !== 'connected' ? getCloudPeerForSlot(d.slot) : null;
          prevSidebarSlots.add(d.slot);
          prevSidebarStatuses.set(d.slot, d.status === 'connected' || cPeer ? 'connected' : (d.status || ''));
        }
      }
      renderNavStylusList();

      // Hero 与文件页动态设备分段器
      const segHtml = visible.map((d, idx) => {
        const fallback = isPadSlot(d.slot) ? '平板' : '手机';
        const cPeer = d.status !== 'connected' ? getCloudPeerForSlot(d.slot) : null;
        const nm = (d.deviceInfo && d.deviceInfo.mobileDeviceName) || (cPeer && cPeer.deviceName) || '';
        const label = demoMode
          ? (nm ? maskDeviceName(nm, { slot: d.slot, isPad: isPadSlot(d.slot) }) : `${fallback}${d.slot.includes('-') ? ' ' + d.slot.split('-')[1] : ''}`)
          : (nm || `${fallback}${d.slot.includes('-') ? ' ' + d.slot.split('-')[1] : ''}`);
        return `<button class="${d.slot === activeSlot ? 'active' : ''}" data-slot-tab="${escapeHtml(d.slot)}" onclick="switchActiveSlot('${escapeHtml(d.slot)}')"><span class="seg-label">${escapeHtml(label)}</span></button>`;
      }).join('');
      const heroSeg = document.getElementById('heroSlotSeg');
      if (heroSeg) setHtmlIfChanged(heroSeg, segHtml);
      const fmSeg = document.getElementById('fmSlotSeg');
      if (fmSeg) setHtmlIfChanged(fmSeg, segHtml);

      // 同步连接中心/笔记页面的设备下拉选择
      const adbSel = document.getElementById('adbTargetSlotSelect');
      if (adbSel) {
        const cur = adbSel.value;
        adbSel.innerHTML = visible.map((d) => `<option value="${escapeHtml(d.slot)}">${escapeHtml(slotName(d.slot))} (${escapeHtml(d.slot)})</option>`).join('');
        if (visible.some((d) => d.slot === cur)) adbSel.value = cur;
        recordConnectedDeviceWirelessIps();
        recordOnlineWirelessAdbDevices();
        const curConn = state.connections && state.connections[adbSel.value];
        if (!_adbTargetSlotManual && !(curConn && curConn.status === 'connected' && getConnectedSlotLanIp(adbSel.value))) {
          const preferredSlot = (state.connections[activeSlot] && state.connections[activeSlot].status === 'connected' && getConnectedSlotLanIp(activeSlot))
            ? activeSlot
            : (visible.find((d) => d.status === 'connected' && getConnectedSlotLanIp(d.slot)) || {}).slot || '';
          if (preferredSlot && visible.some((d) => d.slot === preferredSlot)) {
            adbSel.value = preferredSlot;
          }
        }
        fillWirelessAdbInputsForSlot(adbSel.value, { force: false });
        syncWirelessAdbMdnsUi();
        updateWirelessAdbActionButtons();
      renderEsDevices();
      }
      const manualSel = document.getElementById('manualSlotSelect');
      if (manualSel) {
        const cur = manualSel.value;
        manualSel.innerHTML = '<option value="">自动分配通道</option>' + visible.map((d) => `<option value="${escapeHtml(d.slot)}">${escapeHtml(slotName(d.slot))} (${escapeHtml(d.slot)})</option>`).join('');
        if (cur === '' || visible.some((d) => d.slot === cur)) manualSel.value = cur;
      }
      const noteSel = document.getElementById('noteContSlotSelect');
      if (noteSel) {
        const cur = noteSel.value;
        const connectedList = entries.filter((d) => d.status === 'connected' && !isAdbOnlyConn(d));
        noteSel.innerHTML = connectedList.length
          ? connectedList.map((d) => `<option value="${escapeHtml(d.slot)}">${escapeHtml(slotName(d.slot))}</option>`).join('')
          : '<option value="phone">无已连接设备</option>';
        if (connectedList.some((d) => d.slot === cur)) noteSel.value = cur;
      }
      const camSel = document.getElementById('camSlotSelect');
      if (camSel) {
        const curCam = camSel.value;
        const phoneList = entries.filter((d) => !isPadSlot(d.slot) && !isAdbOnlyConn(d));
        const connectedPhone = phoneList.find((d) => d.status === 'connected');
        camSel.innerHTML = phoneList.length
          ? phoneList.map((d) => `<option value="${escapeHtml(d.slot)}">${escapeHtml(slotName(d.slot))}${d.status === 'connected' ? ' (在线)' : ' (未连接)'}</option>`).join('')
          : '<option value="phone">无手机设备</option>';
        if (phoneList.some((d) => d.slot === curCam && d.status === 'connected')) camSel.value = curCam;
        else if (connectedPhone) camSel.value = connectedPhone.slot;
      }
      if (typeof syncAlbumSlotSelect === 'function') {
        syncAlbumSlotSelect();
      }

      const cloudInfoAll = (state.features && state.features.cloud) || state.cloud || {};
      const anyCloudConnected = Array.isArray(cloudInfoAll.peers) && cloudInfoAll.peers.some((p) => p && p.status === 'connected');
      const anyBusyOrConnected = anyCloudConnected || entries.some((c) => c && (c.status === 'connected' || c.status === 'connecting'));
      const activeConn = payload[activeSlot] || entries.find((c) => c.status === 'connected') || payload.phone || payload.pad;
      if (activeConn) renderConnection(activeConn);
      const disconnectBtn = document.getElementById('disconnectBtn');
      if (disconnectBtn) {
        const actCloud = Boolean(typeof getCloudPeerForSlot === 'function' && getCloudPeerForSlot(activeSlot));
        const actOk = actCloud || (activeConn && (activeConn.status === 'connected' || activeConn.status === 'connecting'));
        disconnectBtn.disabled = !actOk && !anyBusyOrConnected;
      }
      const disconnectAllBtn = document.getElementById('disconnectAllBtn');
      if (disconnectAllBtn) {
        disconnectAllBtn.disabled = !anyBusyOrConnected;
      }
      if (state.esDevices && state.esDevices.length) renderEsDevices(state.esDevices);
      if (state.lanDevices && state.lanDevices.length) renderLanDevices(state.lanDevices);
      if (state.savedDevices && state.savedDevices.length) renderSavedDevices(state.savedDevices);
      renderFeatureButtons();
      if (typeof renderRelayDeviceSwitches === 'function') renderRelayDeviceSwitches();

      const newlyConnected = [];
      for (const d of entries) {
        if (!d || !d.slot) continue;
        const prevSt = _prevNearConnStatus.get(d.slot);
        if (_nearConnBaselineReady && prevSt !== 'connected' && d.status === 'connected') {
          newlyConnected.push(d);
        }
        _prevNearConnStatus.set(d.slot, d.status || '');
      }
      _nearConnBaselineReady = true;
      for (const d of newlyConnected) {
        maybeAutoMirrorOnConnect(d.slot, d);
      }
      } finally {
        _batchRenderDepth = Math.max(0, _batchRenderDepth - 1);
      }
    }

    const _prevNearConnStatus = new Map();
    let _nearConnBaselineReady = false;
    const _autoMirrorTriggeredAt = new Map();

    function maybeAutoMirrorOnConnect(slot, conn) {
      if (!slot || isNoteWindow || isDemoMode()) return;
      if (!(state.appPrefs && state.appPrefs.autoMirrorOnConnect)) return;
      const mSlots = (state.features && state.features.screenMirror && state.features.screenMirror.slots) || {};
      if (mSlots[slot] && mSlots[slot].running) return;
      const now = Date.now();
      const lastAt = _autoMirrorTriggeredAt.get(slot) || 0;
      if (now - lastAt < 5000) return;
      _autoMirrorTriggeredAt.set(slot, now);
      setTimeout(async () => {
        try {
          if (isDemoMode() || !(state.appPrefs && state.appPrefs.autoMirrorOnConnect)) return;
          const liveConn = state.connections && state.connections[slot];
          if (!liveConn || liveConn.status !== 'connected') return;
          const liveMirror = (state.features && state.features.screenMirror && state.features.screenMirror.slots) || {};
          if (liveMirror[slot] && liveMirror[slot].running) return;
          if (isPadSlot(slot) || isAdbOnlyConn(liveConn || conn)) {
            const adbMatch = findAdbForSlot(slot);
            if (!adbMatch) return;
            await startMirror(slot, true);
            return;
          }
          const eng = (state.appPrefs && ['web', 'adb', 'native'].includes(state.appPrefs.defaultMirrorEngine))
            ? state.appPrefs.defaultMirrorEngine
            : (document.getElementById('mirrorEngineSelect')?.value || 'web');
          if (eng === 'adb') {
            const adbReady = findAdbForSlot(slot) || await ensureAdbForSlot(slot);
            if (!adbReady) {
              showToast(`${slotName(slot)} 已连接，但 ADB 未就绪，已跳过自动投屏`, '前往连接中心', () => navTo('connect'));
              return;
            }
          }
          await startMirror(slot, false);
        } catch (err) {
          appendLog({ time: new Date().toISOString(), level: 'warn', tag: 'MIRROR', message: `自动投屏失败 (${slot}): ${err.message}` });
        }
      }, 450);
    }

    async function sendHeartbeat() {
      try {
        await api('/api/ws/send', 'POST', { heartbeat: true });
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'WS', message: err.message });
        showErrorToast('发送心跳失败', err);
      }
    }

    async function sendCustomWs() {
      const input = document.getElementById('customWsInput');
      const message = input.value.trim();
      if (!message) return;
      try {
        await api('/api/ws/send', 'POST', { message });
        input.value = '';
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'WS', message: err.message });
        showErrorToast('发送 WS 消息失败', err);
      }
    }

    async function probe(reqPath) {
      try {
        await api('/api/http/probe', 'POST', { path: reqPath, method: 'POST', body: {} });
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'PROBE', message: err.message });
        showErrorToast('接口探测失败', err);
      }
    }

    function clearLogs() {
      state.logs = [];
      hbLines = {};
      document.getElementById('logBox').innerHTML = '';
    }

    function copyLogs() {
      const text = state.logs.map((e) => `[${e.time}] [${e.tag}] ${e.message}`).join('\n');
      navigator.clipboard.writeText(text).then(() => {
        appendLog({ time: new Date().toISOString(), level: 'info', tag: 'UI', message: '已复制全部日志到剪贴板' });
      }).catch(() => {});
    }

    async function exportAppLogs() {
      try {
        const res = await api('/api/logs/export', 'POST', { choosePath: true });
        if (res && res.canceled) return;
        if (res && res.ok && res.filePath) {
          showToast(
            `已导出运行日志 (${res.count || 0} 条)`,
            '打开位置',
            () => api('/api/relay/picture/open-location', 'POST', { filePath: res.filePath }).catch(() => {}),
            'success'
          );
          return;
        }
        if (res && res.ok && res.downloadUrl) {
          const a = document.createElement('a');
          a.href = res.downloadUrl;
          a.download = res.filename || 'vivo-connect-logs.log';
          document.body.appendChild(a);
          a.click();
          a.remove();
          showToast(`已导出运行日志 (${res.count || 0} 条)`, '', null, 'success');
        }
      } catch (err) {
        showErrorToast('导出日志失败', err);
      }
    }

    function initSse() {
      const es = new EventSource('/api/events');
      window._mainEventSource = es;
      if (!window._mainSseUnloadBound) {
        window._mainSseUnloadBound = true;
        window.addEventListener('beforeunload', () => {
          try { if (window._mainEventSource) window._mainEventSource.close(); } catch (_) {}
          try { if (typeof stopWebExtCapture === 'function') stopWebExtCapture('all'); } catch (_) {}
        });
      }
      const parseSseJson = (ev) => {
        try {
          return JSON.parse((ev && ev.data) || '{}');
        } catch (_) {
          return null;
        }
      };
      es.addEventListener('connections', (ev) => {
        const d = parseSseJson(ev);
        if (d === null) return;
        renderConnections(d);
        if (typeof renderReverseAudioStatus === 'function') renderReverseAudioStatus();
      });
      es.addEventListener('adb-devices', (ev) => {
        const d = parseSseJson(ev);
        if (d === null) return;
        renderUsbDevices(d || []);
        updateAdbTransportControls();
        if (typeof renderReverseAudioStatus === 'function') renderReverseAudioStatus();
      });
      es.addEventListener('adb-mdns', (ev) => {
        const d = parseSseJson(ev);
        if (d === null) return;
        state.adbMdns = d || [];
        syncWirelessAdbMdnsUi();
      });
      es.addEventListener('wireless-adb-hint', (ev) => {
        if (document.body.classList.contains('note-standalone') || (state.appPrefs && state.appPrefs.demoMode)) return;
        const d = parseSseJson(ev);
        if (!d || !d.message) return;
        showToast(d.message, '连接中心', () => navTo('connect'), undefined, 9000);
      });
      es.addEventListener('state', (ev) => { const d = parseSseJson(ev); if (d !== null) renderConnection(d); });
      es.addEventListener('step', () => {
        if (state.connection) renderConnection(state.connection);
      });
      es.addEventListener('log', (ev) => {
        const entry = parseSseJson(ev);
        if (entry === null) return;
        appendLog(entry);
        if (entry && entry.level === 'error' && entry.tag !== 'API' && entry.message) {
          showErrorToast(entry.tag || '功能出错', entry.message);
        }
      });
      es.addEventListener('init-logs', (ev) => {
        const list = parseSseJson(ev);
        if (!Array.isArray(list)) return;
        clearLogs();
        for (const item of list) appendLog(item);
      });
      es.addEventListener('lan-device', (ev) => {
        const dev = parseSseJson(ev);
        if (!dev) return;
        const idx = state.lanDevices.findIndex((d) => d.ip === dev.ip && d.deviceId === dev.deviceId);
        if (idx >= 0) state.lanDevices[idx] = dev;
        else state.lanDevices.push(dev);
        renderLanDevices(state.lanDevices);
      });
      es.addEventListener('es-devices', (ev) => {
        const d = parseSseJson(ev);
        if (d !== null) renderEsDevices(d);
      });
      es.addEventListener('saved-devices', (ev) => {
        const d = parseSseJson(ev);
        if (d !== null) renderSavedDevices(Array.isArray(d) ? d : []);
      });
      es.addEventListener('account', (ev) => {
        const d = parseSseJson(ev);
        if (d !== null) renderAccount(d);
      });
      es.addEventListener('qr-status', (ev) => {
        const d = parseSseJson(ev);
        if (d !== null) renderQrStatus(d);
      });
      es.addEventListener('features', (ev) => {
        const d = parseSseJson(ev);
        if (d === null) return;
        state.features = d;
        renderFeatureButtons();
        renderCameraPage();
        if (typeof syncCameraPreviewFormat === 'function' && state.features && state.features.cameraShare) {
          syncCameraPreviewFormat(state.features.cameraShare);
        }
        renderHero();
        if (typeof renderCloudCard === 'function') renderCloudCard();
      });
      es.addEventListener('camera-status', (ev) => {
        const cam = parseSseJson(ev);
        if (cam === null) return;
        if (!state.features) state.features = {};
        state.features.cameraShare = cam;
        if (cam && !cam.running && !cam.starting && (state.camera && state.camera.previewStream || _camPreviewReopening)) {
          stopCameraPreviewStream();
        } else if (typeof syncCameraPreviewFormat === 'function') {
          syncCameraPreviewFormat(cam);
        }
        renderCameraPage();
      });
      es.addEventListener('pcmode-status', (ev) => {
        const pm = parseSseJson(ev);
        if (pm === null) return;
        if (!state.features) state.features = {};
        state.features.pcMode = pm;
        renderFeatureButtons();
        renderHero();
        syncPcModeSettingsUi();
      });
      es.addEventListener('tws-status', (ev) => {
        const tws = parseSseJson(ev);
        if (tws === null) return;
        if (!state.features) state.features = {};
        state.features.tws = tws;
        renderEarbudsPage();
      });
      es.addEventListener('stylus-status', (ev) => {
        const st = parseSseJson(ev);
        if (st === null) return;
        if (!state.features) state.features = {};
        state.features.stylus = st;
        renderNavStylusList();
      });
      es.addEventListener('stylus-gesture', (ev) => {
        const g = parseSseJson(ev);
        if (g === null) return;
        if (!state.features) state.features = {};
        if (!state.features.stylus) state.features.stylus = {};
        state.features.stylus.lastGesture = g;
        renderStylusGestureFeedback(g);
      });
      es.addEventListener('stylus-learn', () => {
        if (typeof renderStylusLearnSection === 'function') renderStylusLearnSection(getBleStylusState());
      });
      es.addEventListener('remote-pc', (ev) => {
        const info = parseSseJson(ev);
        if (info !== null) applyRemotePcStatus(info);
      });
      es.addEventListener('vdfs-status', (ev) => {
        const vdfs = parseSseJson(ev);
        if (vdfs === null) return;
        if (!state.features) state.features = {};
        state.features.vdfs = vdfs;
        state.vdfs = vdfs;
        renderHero();
        if (typeof renderCloudCard === 'function') renderCloudCard();
      });
      es.addEventListener('drive-status', (ev) => {
        const drive = parseSseJson(ev);
        if (drive === null) return;
        if (!state.features) state.features = {};
        state.features.drive = drive;
        state.drive = drive;
        renderHero();
      });
      es.addEventListener('cloud-status', (ev) => {
        const cloud = parseSseJson(ev);
        if (cloud === null) return;
        if (!state.features) state.features = {};
        state.features.cloud = cloud;
        state.cloud = cloud;
        if (state.connections) renderConnections(state.connections);
        else renderHero();
        if (typeof renderCloudCard === 'function') renderCloudCard();
      });
      let _lastCloudTransferToastKey = '';
      let _lastCloudTransferToastAt = 0;
      es.addEventListener('cloud-transfer-complete', (ev) => {
        const info = parseSseJson(ev);
        if (!info) return;
        if (!state.features) state.features = {};
        if (!state.cloud) state.cloud = {};
        if (!state.features.cloud) state.features.cloud = state.cloud;
        state.cloud.lastTransfer = info;
        state.features.cloud.lastTransfer = info;
        if (info.hasTraffic) {
          const tfPatch = {
            module: 'vdfs',
            used: Number(info.used) || 0,
            total: Number(info.total) || 0,
            remaining: Number(info.remaining) || 0,
            fileTotal: Number(info.fileTotal) || 0,
            updatedAt: Number(info.completedAt) || Date.now(),
          };
          state.cloud.traffic = tfPatch;
          state.features.cloud.traffic = tfPatch;
        }
        if (typeof renderCloudCard === 'function') renderCloudCard();
        const dedupKey = `${info.cloudDeviceId || ''}|${info.remotePath || ''}`;
        const now = Date.now();
        if (dedupKey === _lastCloudTransferToastKey && now - _lastCloudTransferToastAt < 1500) return;
        _lastCloudTransferToastKey = dedupKey;
        _lastCloudTransferToastAt = now;
        const fname = info.fileName || '文件';
        const sizeTxt = formatBytes(info.bytes || 0);
        if (info.hasTraffic) {
          showToast(
            `跨网传输完成：${fname} (${sizeTxt}) · 已用 ${formatBytes(info.used || 0)} / 剩余 ${formatBytes(info.remaining || 0)}（总额 ${formatBytes(info.total || 0)}）`,
            '',
            null,
            'success',
            6000
          );
        } else {
          showToast(`跨网传输完成：${fname} (${sizeTxt})`, '', null, 'success', 4000);
        }
      });
      es.addEventListener('note-action-status', (ev) => {
        const evt = parseSseJson(ev);
        const st = document.getElementById('noteContStatus');
        if (st && evt && evt.message) {
          st.textContent = evt.message;
        }
      });
      es.addEventListener('keymouse-status', (ev) => {
        const km = parseSseJson(ev);
        if (km === null) return;
        if (!state.features) state.features = {};
        state.features.keyMouse = km;
        renderFeatureButtons();
        renderHero();
      });
      es.addEventListener('transfer-progress', (ev) => {
        const d = parseSseJson(ev);
        if (d !== null) upsertTransferTask(d);
      });
      es.addEventListener('transfer-list', (ev) => {
        const d = parseSseJson(ev);
        if (d === null) return;
        state.transfers = Array.isArray(d) ? d : [];
        renderTransferDock();
      });
      es.addEventListener('large-incoming-transfer', async (ev) => {
        const payload = parseSseJson(ev);
        if (!payload || !payload.transferId) return;
        const ok = await confirmLargeFileTransfer({
          direction: 'receive',
          targetLabel: payload.devName || slotName(payload.slot || 'phone'),
          items: Array.isArray(payload.items) ? payload.items : [],
        });
        try {
          const res = await api('/api/fm/incoming-decision', 'POST', {
            transferId: payload.transferId,
            accept: Boolean(ok),
          });
          if (res && res.prefs) applyAppPrefs(res.prefs);
        } catch (err) {
          showToast(`响应大文件接收请求失败: ${err.message}`);
        }
      });
      es.addEventListener('note-relay', (ev) => {
        const d = parseSseJson(ev);
        if (d !== null) renderNoteRelayBanner(d);
      });
      es.addEventListener('note-sync-complete', (ev) => {
        if (isDemoMode()) return;
        const d = parseSseJson(ev);
        if (!d) return;
        appendLog({ time: new Date().toISOString(), level: 'info', tag: 'NOTES', message: `收到设备笔记变更通知 (${d.slot || ''})` });
        if (currentPage === 'notes' || state.notes.loaded) {
          syncNotes(true).catch(() => {});
        }
      });
      es.addEventListener('notes-updated', () => {
        if (isDemoMode()) return;
        if (currentPage === 'notes' || state.notes.loaded) {
          syncNotes(true).catch(() => {});
        }
      });
      es.addEventListener('calendar-updated', () => {
        if (isDemoMode()) return;
        if (currentPage === 'calendar' || (state.calendar && state.calendar.loaded)) {
          syncCalendar(true).catch(() => {});
        }
      });
      es.addEventListener('calendar-reminder', (ev) => {
        const alert = parseSseJson(ev);
        if (alert && alert.title) {
          showToast(`${alert.title}${alert.body ? ` · ${alert.body}` : ''}`, '查看日历', () => navTo('calendar'), 'info', 8000);
        }
      });
      es.addEventListener('app-prefs', (ev) => {
        const p = parseSseJson(ev);
        if (p !== null) applyAppPrefs(p);
      });
      es.addEventListener('relay-status', (ev) => {
        const st = parseSseJson(ev);
        if (st !== null) applyRelayStatus(st);
      });
      es.addEventListener('relay-config', (ev) => {
        const cfg = parseSseJson(ev);
        if (cfg === null) return;
        state.relay.config = cfg;
        renderRelayPage();
      });
      es.addEventListener('relay-call', (ev) => {
        const call = parseSseJson(ev);
        if (call && call.slot) {
          if (call.ended) delete state.relay.activeCalls[call.slot];
          else state.relay.activeCalls[call.slot] = call;
        }
        renderRelayPage();
        renderBrowserRelayDock();
      });
      es.addEventListener('relay-verify-code', (ev) => {
        const item = parseSseJson(ev);
        if (item && item.smsCode && !window.vivoWin) pushBrowserRelayCard(item, 12000);
      });
      es.addEventListener('relay-notification', (ev) => {
        const item = parseSseJson(ev);
        if (item && item.id && !window.vivoWin) pushBrowserRelayCard(item, 8000);
      });
      es.addEventListener('relay-picture', (ev) => {
        const item = parseSseJson(ev);
        if (item && item.id && !window.vivoWin) pushBrowserRelayCard(item, 15000);
      });
      es.addEventListener('relay-picture-updated', (ev) => {
        const item = parseSseJson(ev);
        if (item && item.id) {
          const idx = state.relay.history.findIndex((h) => h.id === item.id);
          if (idx >= 0) {
            state.relay.history[idx] = { ...state.relay.history[idx], ...item };
            renderRelayPage();
          }
        }
      });
      es.addEventListener('relay-history', (ev) => {
        const entry = parseSseJson(ev);
        if (entry && entry.id) {
          const idx = state.relay.history.findIndex((h) => h.id === entry.id);
          if (idx >= 0) state.relay.history[idx] = entry;
          else state.relay.history.unshift(entry);
          if (state.relay.history.length > 60) state.relay.history.length = 60;
          renderRelayPage();
        }
      });
      es.addEventListener('relay-history-updated', (ev) => {
        const entry = parseSseJson(ev);
        if (entry && entry.id) {
          const idx = state.relay.history.findIndex((h) => h.id === entry.id);
          if (idx >= 0) state.relay.history[idx] = entry;
          else state.relay.history.unshift(entry);
          renderRelayPage();
        }
      });
      es.addEventListener('adb-music', (ev) => {
        const st = parseSseJson(ev);
        if (st !== null && typeof applyMusicState === 'function') applyMusicState(st);
      });
      es.addEventListener('reverse-audio', (ev) => {
        const st = parseSseJson(ev);
        if (st !== null && typeof renderReverseAudioStatus === 'function') renderReverseAudioStatus(st);
      });
      es.addEventListener('reverse-audio-vu', (ev) => {
        const vu = parseSseJson(ev);
        if (vu !== null && typeof renderReverseAudioVu === 'function') renderReverseAudioVu(vu.peak);
      });
      es.addEventListener('fm-changed', (ev) => {
        const info = parseSseJson(ev) || {};
        const activeSlot = (state.connections && state.connections.activeSlot) || 'phone';
        if (info.slot && info.slot !== activeSlot) return;
        if (currentPage === 'files') {
          scheduleFmEventRefresh();
        } else {
          state.fm.dirty = true;
        }
      });
    }

    function toggleAutoConnect(checked) {
      localStorage.setItem('vivo_auto_connect', checked ? '1' : '0');
    }

    function renderFeatureButtons() {
      const entries = getVisibleDeviceSlots();
      const onlineEntries = entries.filter((d) => d.status === 'connected');
      const mSlots = (state.features && state.features.screenMirror && state.features.screenMirror.slots) || {};
      const eSlots = (state.features && state.features.extScreen && state.features.extScreen.slots) || {};
      const kmSlots = (state.features && state.features.keyMouse && state.features.keyMouse.slots) || {};
      const pcModeSt = (state.features && state.features.pcMode) || {};
      const pcSlots = pcModeSt.slots || {};

      const mirrorEngine = (document.getElementById('mirrorEngineSelect') && document.getElementById('mirrorEngineSelect').value) || 'web';
      const rowsEl = document.getElementById('featureDeviceRows');
      if (rowsEl) {
        if (!entries.length) {
          setHtmlIfChanged(rowsEl, '<div class="empty">暂无设备，请前往连接中心连接手机或平板</div>');
        } else {
          const rowItems = entries.map((d) => {
            const slot = d.slot;
            const pad = isPadSlot(slot);
            const ok = d.status === 'connected';
            const adbOnly = isAdbOnlyConn(d);
            const adbMatch = findAdbForSlot(slot);
            const mRun = Boolean(mSlots[slot] && mSlots[slot].running);
            const eRun = Boolean(eSlots[slot] && eSlots[slot].running);
            const kmState = kmSlots[slot] || {};
            const kmActive = Boolean(kmState.active);
            const kmOpening = Boolean(kmState.opening);
            const pcState = pcSlots[slot] || {};
            const pcRun = Boolean(pcState.running);
            const pcStarting = Boolean(pcState.starting);
            const title = isDemoMode()
          ? maskDeviceName((d.deviceInfo && d.deviceInfo.mobileDeviceName) || d.ip || '', { slot, isPad: pad, disconnectedFallback: pad ? '平板' : '手机' })
          : ((d.deviceInfo && d.deviceInfo.mobileDeviceName) || d.ip || (pad ? '平板' : '手机'));
            const badgeText = ok ? title : (adbMatch ? `${title} (仅ADB在线)` : `${pad ? '平板' : '手机'} (未连接)`);
            const brandLabel = (d.deviceInfo && d.deviceInfo.brandLabel) || '';
            const genericTag = adbOnly ? `<span class="tag" style="margin-left:4px;">${escapeHtml(brandLabel ? `${brandLabel} · 通用ADB` : '通用ADB')}</span>` : '';
            const subTag = `<span class="tag">${escapeHtml(pad ? '平板' : '手机')}</span>${genericTag}${adbMatch ? `<span class="tag ok" style="margin-left:4px;">ADB ${adbTransportLabel(adbMatch)}</span>` : ''}${kmActive ? '<span class="tag ok" style="margin-left:4px;">键鼠协同中</span>' : ''}${pcRun ? '<span class="tag ok" style="margin-left:4px;">电脑模式中</span>' : ''}`;
            const kmButtons = (!adbOnly && (pad || kmActive)) ? `
                  <span style="width:1px; height:22px; background:var(--border);"></span>
                  <button class="sm" onclick="startKeyMouse('${escapeHtml(slot)}')" ${!ok || kmActive || kmOpening ? 'disabled' : ''}>${kmOpening ? '协同开启中…' : '键鼠协同'}</button>
                  <button class="danger sm" onclick="stopKeyMouse('${escapeHtml(slot)}')" style="display:${kmActive ? 'inline-block' : 'none'};">关闭键鼠</button>
                  ${kmActive ? `<button class="sm" onclick="openKeyMouseSettingsModal()">协同设置</button>` : ''}` : '';
            const pcModeButtons = (!adbOnly && !pad) ? `
                  <span style="width:1px; height:22px; background:var(--border);"></span>
                  <button class="sm ${pcRun ? 'km-active' : ''}" onclick="${pcRun ? `stopPcMode('${escapeHtml(slot)}')` : `startPcMode('${escapeHtml(slot)}')`}" ${pcStarting || (!ok && !pcRun) ? 'disabled' : ''}>${pcStarting ? '启动中…' : pcRun ? '关闭电脑模式' : '电脑模式'}</button>` : '';
            const extBtns = adbOnly
              ? `<button class="sm" onclick="openWebExtScreenModal('${escapeHtml(slot)}')" ${(!ok && !adbMatch) || eRun ? 'disabled' : ''}>ADB扩展</button>`
              : `<button class="sm" onclick="startExtScreen('${escapeHtml(slot)}')" ${!ok || eRun ? 'disabled' : ''}>扩展屏</button><button class="sm" onclick="openWebExtScreenModal('${escapeHtml(slot)}')" ${(!ok && !adbMatch) || eRun ? 'disabled' : ''}>ADB扩展</button>`;
            const innerHtml = `
                <div class="feature-label">${escapeHtml(badgeText)} ${subTag}</div>
                <div class="toolbar" style="margin:0;">
                  <button class="primary sm" data-mirror-btn="${escapeHtml(slot)}" onclick="startMirror('${escapeHtml(slot)}')" ${(!ok && !adbMatch && mirrorEngine !== 'adb') || mRun ? 'disabled' : ''}>投屏</button>
                  <button class="sm" data-adb-mirror-btn="${escapeHtml(slot)}" onclick="startMirror('${escapeHtml(slot)}', true)" ${mRun ? 'disabled' : ''}>ADB直投</button>
                  <button class="danger sm" onclick="stopMirror('${escapeHtml(slot)}')" style="display:${mRun ? 'inline-block' : 'none'};">关闭投屏</button>
                  <span style="width:1px; height:22px; background:var(--border);"></span>
                  ${extBtns}
                  <button class="danger sm" onclick="stopExtScreen('${escapeHtml(slot)}')" style="display:${eRun ? 'inline-block' : 'none'};">关闭扩展</button>${kmButtons}${pcModeButtons}
                </div>
            `;
            return { slot, innerHtml };
          });
          const kids = rowsEl.children;
          const canPatch = Boolean(
            kids &&
            kids.length === rowItems.length &&
            rowItems.every((item, i) => (
              kids[i] &&
              kids[i].classList &&
              kids[i].classList.contains('feature-row') &&
              kids[i].getAttribute('data-drop-slot') === item.slot
            ))
          );
          if (canPatch) {
            for (let i = 0; i < rowItems.length; i += 1) {
              setHtmlIfChanged(kids[i], rowItems[i].innerHtml);
            }
          } else {
            rowsEl.__lastRenderedHtml = '';
            rowsEl.innerHTML = rowItems.map((r) => `<div class="feature-row" data-drop-slot="${escapeHtml(r.slot)}">${r.innerHtml}</div>`).join('');
            if (rowsEl.children) {
              for (let i = 0; i < rowItems.length; i += 1) {
                if (rowsEl.children[i]) rowsEl.children[i].__lastRenderedHtml = rowItems[i].innerHtml;
              }
            }
          }
        }
      }

      const phoneConn = state.connections && state.connections.phone;
      const padConn = state.connections && state.connections.pad;
      const phoneAdbMatch = findAdbForSlot('phone');
      const padAdbMatch = findAdbForSlot('pad');

      const adbSlotSel = document.getElementById('adbTargetSlotSelect');
      const selSlot = adbSlotSel ? adbSlotSel.value : 'pad';
      fillWirelessAdbInputsForSlot(selSlot, { force: false });
      updateWirelessAdbActionButtons();
      renderEsDevices();

      const phoneAdbTag = document.getElementById('phoneAdbStatusTag');
      if (phoneAdbTag) {
        phoneAdbTag.className = phoneAdbMatch ? 'tag ok' : 'tag';
        phoneAdbTag.textContent = phoneAdbMatch
          ? `手机 ADB: ${adbTransportLabel(phoneAdbMatch)} · ${phoneAdbMatch.serial}`
          : '手机 ADB: 未连接';
      }
      const padAdbTag = document.getElementById('padAdbStatusTag');
      if (padAdbTag) {
        padAdbTag.className = padAdbMatch ? 'tag ok' : 'tag';
        padAdbTag.textContent = padAdbMatch
          ? `平板 ADB: ${adbTransportLabel(padAdbMatch)} · ${padAdbMatch.serial}`
          : '平板 ADB: 未连接';
      }
      updateAdbTransportControls();

      const mirrorCapable = entries.filter((d) => d.status === 'connected' || findAdbForSlot(d.slot));
      const anyPhone = entries.find((d) => !isPadSlot(d.slot) && (d.status === 'connected' || findAdbForSlot(d.slot)));
      const anyPad = entries.find((d) => isPadSlot(d.slot) && (d.status === 'connected' || findAdbForSlot(d.slot)));
      const dualBtn = document.getElementById('btnDualMirror');
      if (dualBtn) dualBtn.disabled = mirrorCapable.length < 2;
      const combo1 = document.getElementById('btnComboMirrorExt');
      if (combo1) combo1.disabled = !(anyPhone && anyPad && anyPad.status === 'connected');
      const combo2 = document.getElementById('btnComboPadMirrorPhoneExt');
      if (combo2) combo2.disabled = !(anyPad && anyPhone && anyPhone.status === 'connected');

      const runningM = Object.keys(mSlots).filter((k) => mSlots[k] && mSlots[k].running);
      const runningE = Object.keys(eSlots).filter((k) => eSlots[k] && eSlots[k].running);
      const runningKm = Object.keys(kmSlots).filter((k) => kmSlots[k] && kmSlots[k].active);
      const anyRunning = runningM.length > 0 || runningE.length > 0 || runningKm.length > 0;
      const stopAllBtn = document.getElementById('btnStopAllFeatures');
      if (stopAllBtn) stopAllBtn.style.display = anyRunning ? 'inline-block' : 'none';

      const hint = document.getElementById('featureStateHint');
      if (hint) {
        if (!onlineEntries.length && !mirrorCapable.length) hint.textContent = '连接设备后可用';
        else if (anyRunning) {
          const parts = [];
          if (runningM.length) parts.push(`投屏:${runningM.map((s) => slotName(s)).join(',')}`);
          if (runningE.length) parts.push(`扩展:${runningE.map((s) => slotName(s)).join(',')}`);
          if (runningKm.length) parts.push(`键鼠:${runningKm.map((s) => slotName(s)).join(',')}`);
          hint.textContent = `运行中 (${parts.join(' / ')})`;
        } else hint.textContent = `已就绪 (${onlineEntries.length} 台设备在线)`;
      }

      renderKeyMousePositionBar();
      renderClipboardSection(entries);
    }

    function getKeyMouseDisplayOrder() {
      const km = (state.features && state.features.keyMouse) || {};
      const kmSlots = km.slots || {};
      const activeSlots = Object.keys(kmSlots).filter((s) => kmSlots[s] && kmSlots[s].active);
      const rawPos = Array.isArray(km.positions) ? km.positions : [];
      const nodes = [];
      const seen = new Set();

      for (const item of rawPos) {
        const s = item.deviceType === 64 ? 'pc' : (item.slot || (item.deviceType === 256 ? 'pad' : 'phone'));
        if (s !== 'pc' && !activeSlots.includes(s)) continue;
        if (seen.has(s)) continue;
        seen.add(s);
        nodes.push({
          slot: s,
          label: s === 'pc' ? '本机电脑' : (isDemoMode() ? slotName(s) : (item.deviceName || slotName(s))),
          isPc: s === 'pc',
        });
      }
      if (!seen.has('pc')) {
        nodes.unshift({ slot: 'pc', label: '本机电脑', isPc: true });
      }
      for (const s of activeSlots) {
        if (!seen.has(s)) {
          const conn = state.connections && state.connections[s];
          const name = isDemoMode() ? slotName(s) : ((conn && conn.deviceInfo && conn.deviceInfo.mobileDeviceName) || slotName(s));
          nodes.push({ slot: s, label: name, isPc: false });
        }
      }
      return nodes;
    }

    function renderKeyMousePositionBar() {
      const bar = document.getElementById('keyMousePositionBar');
      const track = document.getElementById('keyMousePositionTrack');
      if (!bar || !track) return;
      const kmSlots = (state.features && state.features.keyMouse && state.features.keyMouse.slots) || {};
      const anyKmActive = Object.values(kmSlots).some((s) => Boolean(s && s.active));
      bar.classList.toggle('open', anyKmActive);
      if (!anyKmActive) {
        setHtmlIfChanged(track, '');
        return;
      }
      const nodes = getKeyMouseDisplayOrder();
      setHtmlIfChanged(track, nodes.map((n, idx) => `
        <div class="km-pos-chip ${n.isPc ? 'is-pc' : ''}">
          <button class="sm" type="button" onclick="moveKeyMousePosition(${idx}, -1)" ${idx === 0 ? 'disabled' : ''} title="左移">←</button>
          <span>${escapeHtml(n.label)}</span>
          <button class="sm" type="button" onclick="moveKeyMousePosition(${idx}, 1)" ${idx === nodes.length - 1 ? 'disabled' : ''} title="右移">→</button>
        </div>
      `).join(''));
      const modal = document.getElementById('keyMouseSettingsModal');
      if (modal && modal.classList.contains('open')) {
        renderKeyMouseSettingsStage();
      }
    }

    let _kmDragIndex = -1;

    function renderKeyMouseSettingsStage() {
      const stage = document.getElementById('kmSettingsStage');
      if (!stage) return;
      const nodes = getKeyMouseDisplayOrder();
      const kmSlots = (state.features && state.features.keyMouse && state.features.keyMouse.slots) || {};
      const anyKmActive = Object.values(kmSlots).some((s) => Boolean(s && s.active));
      if (!anyKmActive) {
        stage.innerHTML = '<div class="empty" style="width:100%;">当前没有正在协同的设备，请先为平板开启键鼠协同。</div>';
        return;
      }
      stage.innerHTML = nodes.map((n, idx) => {
        const label = n.isPc ? '本设备' : n.label;
        const iconSvg = n.isPc
          ? '<svg viewBox="0 0 96 68" width="92" height="68" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="14" y="8" width="68" height="44" rx="5"/><path d="M6 56h84a2 2 0 0 1-2 4H8a2 2 0 0 1-2-4z" fill="currentColor" stroke="none" opacity=".65"/></svg>'
          : '<svg viewBox="0 0 88 68" width="84" height="68" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="10" y="10" width="68" height="48" rx="7"/><circle cx="44" cy="15" r="1.5" fill="currentColor" stroke="none"/></svg>';
        return `
          <div class="km-dev-card ${n.isPc ? 'is-pc' : ''}" draggable="true" data-km-idx="${idx}"
               ondragstart="onKmCardDragStart(event, ${idx})"
               ondragover="onKmCardDragOver(event)"
               ondragleave="onKmCardDragLeave(event)"
               ondrop="onKmCardDrop(event, ${idx})"
               ondragend="onKmCardDragEnd()">
            ${!n.isPc ? `<button class="km-dev-remove" type="button" onclick="event.stopPropagation(); stopKeyMouse('${escapeHtml(n.slot)}')" title="断开该设备键鼠协同">−</button>` : ''}
            <div class="km-dev-icon">${iconSvg}</div>
            <div class="km-dev-name" title="${escapeHtml(label)}">${escapeHtml(label)}</div>
            <div class="km-dev-arrows">
              <button class="sm" type="button" onclick="event.stopPropagation(); moveKeyMousePosition(${idx}, -1)" ${idx === 0 ? 'disabled' : ''}>←</button>
              <button class="sm" type="button" onclick="event.stopPropagation(); moveKeyMousePosition(${idx}, 1)" ${idx === nodes.length - 1 ? 'disabled' : ''}>→</button>
            </div>
          </div>
        `;
      }).join('');
    }

    function openKeyMouseSettingsModal() {
      const modal = document.getElementById('keyMouseSettingsModal');
      if (!modal) return;
      renderKeyMouseSettingsStage();
      openModalEl(modal);
    }

    function closeKeyMouseSettingsModal() {
      closeModalEl('keyMouseSettingsModal');
      _kmDragIndex = -1;
    }

    function onKmCardDragStart(ev, idx) {
      _kmDragIndex = idx;
      if (ev && ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = 'move';
        ev.dataTransfer.setData('text/plain', String(idx));
      }
      if (ev && ev.currentTarget) ev.currentTarget.classList.add('dragging');
    }

    function onKmCardDragOver(ev) {
      ev.preventDefault();
      if (ev && ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
      if (ev && ev.currentTarget) ev.currentTarget.classList.add('drag-over');
    }

    function onKmCardDragLeave(ev) {
      if (ev && ev.currentTarget) ev.currentTarget.classList.remove('drag-over');
    }

    async function onKmCardDrop(ev, targetIdx) {
      ev.preventDefault();
      if (ev && ev.currentTarget) ev.currentTarget.classList.remove('drag-over');
      const fromIdx = _kmDragIndex;
      _kmDragIndex = -1;
      if (fromIdx < 0 || fromIdx === targetIdx) return;
      const nodes = getKeyMouseDisplayOrder();
      if (fromIdx >= nodes.length || targetIdx >= nodes.length) return;
      const reordered = nodes.slice();
      const [moved] = reordered.splice(fromIdx, 1);
      reordered.splice(targetIdx, 0, moved);
      try {
        const res = await api('/api/keymouse/positions', 'POST', { order: reordered.map((n) => n.slot) });
        if (!state.features) state.features = {};
        state.features.keyMouse = res.keyMouse;
        renderFeatureButtons();
        renderHero();
        renderKeyMouseSettingsStage();
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'KEYMOUSE', message: err.message });
        showErrorToast('调整键鼠位置失败', err);
      }
    }

    function onKmCardDragEnd() {
      _kmDragIndex = -1;
      document.querySelectorAll('.km-dev-card').forEach((el) => {
        el.classList.remove('dragging', 'drag-over');
      });
    }

    async function moveKeyMousePosition(idx, delta) {
      const nodes = getKeyMouseDisplayOrder();
      const targetIdx = idx + delta;
      if (targetIdx < 0 || targetIdx >= nodes.length) return;
      const swapped = nodes.slice();
      const tmp = swapped[idx];
      swapped[idx] = swapped[targetIdx];
      swapped[targetIdx] = tmp;
      try {
        const res = await api('/api/keymouse/positions', 'POST', { order: swapped.map((n) => n.slot) });
        if (!state.features) state.features = {};
        state.features.keyMouse = res.keyMouse;
        renderFeatureButtons();
        renderHero();
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'KEYMOUSE', message: err.message });
        showErrorToast('调整键鼠位置失败', err);
      }
    }

    let _kmDialogCtx = null;

    function openKeyMouseDialog(slot, dialog) {
      _kmDialogCtx = { slot, dialog };
      const titleEl = document.getElementById('kmDialogTitle');
      const descEl = document.getElementById('kmDialogDesc');
      const actEl = document.getElementById('kmDialogActions');
      const modal = document.getElementById('keyMouseDialogModal');
      if (!modal || !actEl) return;
      if (titleEl) titleEl.textContent = dialog.title || '开启键鼠协同';
      if (descEl) descEl.textContent = dialog.desc || '';

      const btns = [];
      if (dialog.cancelText) {
        btns.push(`<button class="sm text" data-safe-action="km-dialog" data-slot="${escapeHtml(slot)}" data-dialog-name="${escapeHtml(dialog.dialogName)}" data-user-select="${escapeHtml(dialog.cancelMsg || 'cancel')}">${escapeHtml(dialog.cancelText)}</button>`);
      }
      if (dialog.subBtnText) {
        btns.push(`<button class="sm" data-safe-action="km-dialog" data-slot="${escapeHtml(slot)}" data-dialog-name="${escapeHtml(dialog.dialogName)}" data-user-select="${escapeHtml(dialog.subBtnMsg || '')}">${escapeHtml(dialog.subBtnText)}</button>`);
      }
      btns.push(`<button class="primary" data-safe-action="km-dialog" data-slot="${escapeHtml(slot)}" data-dialog-name="${escapeHtml(dialog.dialogName)}" data-user-select="${escapeHtml(dialog.confirmMsg || 'iknow')}">${escapeHtml(dialog.confirmText || '确定')}</button>`);
      actEl.innerHTML = btns.join('');
      openModalEl(modal);
    }

    function closeKeyMouseDialog(notifyCancel = false) {
      closeModalEl('keyMouseDialogModal');
      if (notifyCancel && _kmDialogCtx && _kmDialogCtx.dialog && _kmDialogCtx.dialog.cancelMsg) {
        const { slot, dialog } = _kmDialogCtx;
        _kmDialogCtx = null;
        api('/api/keymouse/dialog-select', 'POST', {
          slot,
          dialogName: dialog.dialogName,
          userSelect: dialog.cancelMsg,
        }).catch(() => {});
        return;
      }
      _kmDialogCtx = null;
    }

    async function respondKeyMouseDialog(slot, dialogName, userSelect) {
      closeKeyMouseDialog(false);
      try {
        const res = await api('/api/keymouse/dialog-select', 'POST', { slot, dialogName, userSelect });
        if (!state.features) state.features = {};
        if (res.keyMouse) state.features.keyMouse = res.keyMouse;
        renderFeatureButtons();
        renderHero();
        if (res.dialog && !res.active && !res.cancelled) {
          openKeyMouseDialog(slot, res.dialog);
        } else if (res.active) {
          showToast(`${slotName(slot)} 键鼠协同已开启`);
        }
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'KEYMOUSE', message: err.message });
        showToast(err.message);
      }
    }

    async function startKeyMouse(slot = 'phone') {
      try {
        const res = await api('/api/keymouse/start', 'POST', { slot });
        if (!state.features) state.features = {};
        if (res.keyMouse) state.features.keyMouse = res.keyMouse;
        renderFeatureButtons();
        renderHero();
        if (res.active) {
          showToast(`${slotName(slot)} 键鼠协同已开启`);
        } else if (res.dialog) {
          openKeyMouseDialog(slot, res.dialog);
        }
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'KEYMOUSE', message: err.message });
        showToast(`键鼠协同开启失败: ${err.message}`);
      }
    }

    async function stopKeyMouse(slot = 'all') {
      try {
        const res = await api('/api/keymouse/stop', 'POST', { slot });
        if (!state.features) state.features = {};
        if (res.keyMouse) state.features.keyMouse = res.keyMouse;
        renderFeatureButtons();
        renderHero();
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'KEYMOUSE', message: err.message });
        showErrorToast('关闭键鼠协同失败', err);
      }
    }

    function renderClipboardHistoryModal() {
      const histBox = document.getElementById('clipboardHistoryList');
      if (!histBox) return;
      const clip = (state.features && state.features.clipboard) || { history: [] };
      const hist = Array.isArray(clip.history) ? clip.history.slice(0, 10) : [];
      const anyConnected = getVisibleDeviceSlots().some((d) => d.status === 'connected');
      if (!hist.length) {
        const emptyHtml = '<div class="clip-history-empty">暂无同步记录 · 复制文本或截图后将自动出现在这里</div>';
        if (histBox.__lastRenderedHtml !== emptyHtml) {
          histBox.innerHTML = emptyHtml;
          histBox.__lastRenderedHtml = emptyHtml;
        }
        return;
      }
      const dirMap = {
        'pc->device': '电脑 → 设备',
        'device->pc': '设备 → 电脑',
        relay: '跨端转发',
        super: '超级剪贴板',
      };
      const html = hist.map((entry, idx) => {
        const dirLabel = dirMap[entry.direction] || entry.direction || '';
        const slotLabel = Array.isArray(entry.slots) && entry.slots.length
          ? entry.slots.map((s) => slotName(s)).join('、')
          : slotName(entry.slot);
        const timeStr = entry.time ? new Date(entry.time).toLocaleTimeString('zh-CN', { hour12: false }) : '';
        if (entry.kind === 'image' && entry.imageId) {
          const dim = entry.width && entry.height ? `${entry.width}×${entry.height}` : '';
          const sizeText = entry.sizeKb ? `${entry.sizeKb} KB` : '';
          const subParts = [dirLabel, slotLabel, dim, sizeText, timeStr].filter(Boolean).join(' · ');
          const imgUrl = `/api/clipboard/image/${encodeURIComponent(entry.imageId)}`;
          return `
            <div class="clip-history-item" data-clip-img-id="${escapeHtml(entry.imageId)}">
              <img class="clip-history-thumb" src="${escapeHtml(imgUrl)}" alt="${escapeHtml(entry.fileName || '剪贴板图片')}" loading="lazy" />
              <div class="clip-history-meta">
                <div class="clip-history-text">${escapeHtml(entry.fileName || '剪贴板图片')}</div>
                <div class="clip-history-sub">${escapeHtml(subParts)}</div>
              </div>
              <div class="clip-history-actions">
                <button class="sm" type="button" onclick="copyClipboardHistoryImage('${escapeHtml(entry.imageId)}')">复制</button>
                <button class="sm" type="button" onclick="repushClipboardHistoryImage('${escapeHtml(entry.imageId)}')" ${!anyConnected ? 'disabled' : ''}>重推</button>
              </div>
            </div>`;
        }
        const subParts = [dirLabel, slotLabel, `${entry.length || 0} 字符`, timeStr].filter(Boolean).join(' · ');
        return `
          <div class="clip-history-item">
            <div class="clip-history-meta">
              <div class="clip-history-text">${escapeHtml(entry.preview || '')}</div>
              <div class="clip-history-sub">${escapeHtml(subParts)}</div>
            </div>
            <div class="clip-history-actions">
              <button class="sm" type="button" onclick="copyClipboardHistoryText(${idx})">复制</button>
            </div>
          </div>`;
      }).join('');
      if (histBox.__lastRenderedHtml !== html) {
        histBox.innerHTML = html;
        histBox.__lastRenderedHtml = html;
      }
    }

    function openClipboardHistoryModal() {
      renderClipboardHistoryModal();
      openModalEl('clipboardHistoryModal');
    }

    function closeClipboardHistoryModal() {
      closeModalEl('clipboardHistoryModal');
    }

    async function copyClipboardHistoryText(idx) {
      const clip = (state.features && state.features.clipboard) || { history: [] };
      const entry = Array.isArray(clip.history) ? clip.history[idx] : null;
      const text = entry && (entry.text || entry.preview) ? String(entry.text || entry.preview) : '';
      if (!text) return;
      try {
        try {
          await api('/api/clipboard/copy-text', 'POST', { text });
          showToast('已复制到电脑剪贴板', '', null, 'success');
          return;
        } catch (_) {}
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text);
          showToast('已复制到电脑剪贴板', '', null, 'success');
        } else {
          showToast('当前环境不支持直接写入剪贴板', '', null, 'warning');
        }
      } catch (err) {
        showErrorToast('复制文本失败', err);
      }
    }

    function renderClipboardSection(entries) {
      const listDevices = Array.isArray(entries) ? entries : getVisibleDeviceSlots();
      const clip = (state.features && state.features.clipboard) || { slots: {}, history: [], imageSyncEnabled: true };
      const slotsMap = clip.slots || {};
      const kmState = (state.features && state.features.keyMouse) || { available: false, slots: {} };
      const kmSlots = kmState.slots || {};
      const globalImgOn = clip.imageSyncEnabled !== undefined
        ? clip.imageSyncEnabled !== false
        : !(state.appPrefs && state.appPrefs.clipboardImageSync === false);

      const imgSettingChk = document.getElementById('clipImageSyncSettingCheck');
      if (imgSettingChk && imgSettingChk.checked !== globalImgOn) imgSettingChk.checked = globalImgOn;

      const box = document.getElementById('clipboardDeviceRows');
      if (box) {
        const items = listDevices.map((d) => {
          const s = d.slot;
          const st = slotsMap[s] || {};
          const kmSt = kmSlots[s] || {};
          const adbOnly = isAdbOnlyConn(d);
          const ok = d.status === 'connected';
          const count = st.syncCount || 0;
          const slotImgOn = st.imageEnabled !== undefined ? Boolean(st.imageEnabled) : globalImgOn;
          const isRelay = Boolean(st.relayConnected);
          const canSuper = Boolean(ok && !adbOnly && slotImgOn && st.enabled && kmState.available && !isRelay && kmSt.superClipboardSupported !== false);
          const superNet = canSuper ? canUseSuperClipboardNet(d) : { ok: true, reason: '' };
          const canDowngrade = Boolean(ok && !adbOnly && isRelay);
          const baseModeLabel = isRelay
            ? '超级剪贴板 8904 图文'
            : adbOnly
              ? (slotImgOn ? 'ADB 图文双向' : 'ADB 文本双向')
              : (slotImgOn ? '10380 图文同步' : '10380 文本同步');
          const modeLabel = (canSuper && !superNet.ok) ? `${baseModeLabel} · 跨网段` : baseModeLabel;
          const sub = st.enabled ? `已开启 (${modeLabel}) · 同步 ${count} 次` : (ok ? '未开启同步' : '等待设备连接');
          return {
            slot: s,
            enabled: Boolean(st.enabled),
            imageEnabled: slotImgOn,
            ok,
            canSuper,
            superDisabled: canSuper && !superNet.ok,
            superTitle: superNet.ok
              ? '尝试启用官方 vivorelay 8904 超级剪贴板（需与电脑同局域网或 USB 连接且设备亮屏）'
              : superNet.reason,
            canDowngrade,
            title: `${slotName(s)}剪贴板`,
            sub,
          };
        });
        const kids = box.children;
        const canPatch = Boolean(
          kids &&
          kids.length === items.length &&
          items.every((item, i) => (
            kids[i] &&
            kids[i].classList &&
            kids[i].classList.contains('switch-row') &&
            kids[i].getAttribute('data-clip-slot') === item.slot &&
            Boolean(kids[i].querySelector('.btn-super-clip')) === item.canSuper &&
            Boolean(kids[i].querySelector('.btn-downgrade-clip')) === item.canDowngrade &&
            (!item.canSuper || Boolean(kids[i].querySelector('.btn-super-clip').disabled) === item.superDisabled)
          ))
        );
        if (canPatch) {
          for (let i = 0; i < items.length; i += 1) {
            const item = items[i];
            const row = kids[i];
            const chk = row.querySelector('input[type="checkbox"]');
            if (chk && chk.checked !== item.enabled) chk.checked = item.enabled;
            const imgChkEl = row.querySelector('input.clip-slot-img-chk');
            if (imgChkEl && imgChkEl.checked !== item.imageEnabled) imgChkEl.checked = item.imageEnabled;
            const titleEl = row.querySelector('.clip-slot-title');
            if (titleEl && titleEl.textContent !== item.title) titleEl.textContent = item.title;
            const subEl = row.querySelector('.sw-sub');
            if (subEl && subEl.textContent !== item.sub) subEl.textContent = item.sub;
            const btn = row.querySelector('button.btn-clip-push');
            if (btn && btn.disabled !== !item.ok) btn.disabled = !item.ok;
            const tipWrap = row.querySelector('.clip-btn-tip-wrap');
            if (tipWrap && tipWrap.getAttribute('title') !== item.superTitle) tipWrap.setAttribute('title', item.superTitle);
            const superBtn = row.querySelector('.btn-super-clip');
            if (superBtn && !tipWrap && superBtn.getAttribute('title') !== item.superTitle) superBtn.setAttribute('title', item.superTitle);
            const imgLbl = row.querySelector('.clip-img-toggle');
            const imgTitle = `为${slotName(item.slot)}开启或关闭图片自动同步`;
            if (imgLbl && imgLbl.getAttribute('title') !== imgTitle) imgLbl.setAttribute('title', imgTitle);
          }
        } else {
          box.__lastRenderedHtml = '';
          box.innerHTML = items.map((item) => {
            const superBtnHtml = item.canSuper
              ? (item.superDisabled
                ? `<span class="clip-btn-tip-wrap" title="${escapeHtml(item.superTitle)}"><button class="sm btn-super-clip" type="button" disabled>超级剪贴板</button></span>`
                : `<button class="sm btn-super-clip" type="button" onclick="toggleSuperClipboard('${escapeHtml(item.slot)}', true)" title="${escapeHtml(item.superTitle)}">超级剪贴板</button>`)
              : '';
            const downgradeBtnHtml = item.canDowngrade
              ? `<button class="sm btn-downgrade-clip" type="button" onclick="toggleSuperClipboard('${escapeHtml(item.slot)}', false)" title="关闭 8904 超级剪贴板并降级回 10380 图文通道">降级 10380</button>`
              : '';
            return `
            <div class="switch-row" data-clip-slot="${escapeHtml(item.slot)}">
              <label class="lead">
                <span class="switch"><input type="checkbox" ${item.enabled ? 'checked' : ''} onchange="toggleClipboardSync('${escapeHtml(item.slot)}', this.checked)" /><span class="track"></span></span>
                <span><span class="clip-slot-title">${escapeHtml(item.title)}</span><div class="sw-sub">${escapeHtml(item.sub)}</div></span>
              </label>
              <div class="clip-row-controls">
                <label class="clip-img-toggle" title="为${escapeHtml(slotName(item.slot))}开启或关闭图片自动同步">
                  <span class="switch switch-sm"><input class="clip-slot-img-chk" type="checkbox" ${item.imageEnabled ? 'checked' : ''} onchange="toggleSlotClipboardImageSync('${escapeHtml(item.slot)}', this.checked)" /><span class="track"></span></span>
                  <span>图片</span>
                </label>
                ${superBtnHtml}
                ${downgradeBtnHtml}
                <button class="sm btn-clip-push" type="button" onclick="pushClipboardNow('${escapeHtml(item.slot)}')" ${!item.ok ? 'disabled' : ''}>推送到设备</button>
              </div>
            </div>`;
          }).join('');
        }
      }

      const anyConnected = listDevices.some((d) => d.status === 'connected');
      const pushAllBtn = document.getElementById('btnPushClipboardAll');
      if (pushAllBtn) pushAllBtn.disabled = !anyConnected;

      const histLen = Array.isArray(clip.history) ? clip.history.length : 0;
      const badge = document.getElementById('clipHistoryCountBadge');
      if (badge) {
        badge.textContent = String(histLen);
        badge.style.display = histLen > 0 ? '' : 'none';
      }
      const modal = document.getElementById('clipboardHistoryModal');
      if (modal && modal.classList && modal.classList.contains('open')) {
        renderClipboardHistoryModal();
      }
    }

    function syncMirrorFpsUi({ notify = false } = {}) {
      const engEl = document.getElementById('mirrorEngineSelect');
      const fEl = document.getElementById('mirrorFpsSelect');
      if (!fEl || !fEl.options) return;
      const eng = (engEl && engEl.value) || (state.appPrefs && state.appPrefs.defaultMirrorEngine) || 'web';
      const isWeb10381 = eng === 'web';
      for (const opt of Array.from(fEl.options)) {
        const val = Number(opt.value);
        if (val > 60) {
          opt.disabled = isWeb10381;
          opt.textContent = isWeb10381 ? `${val} FPS (仅 ADB)` : `${val} FPS`;
        }
      }
      if (isWeb10381 && Number(fEl.value) > 60) {
        fEl.value = '60';
        if (notify && typeof showToast === 'function') {
          showToast('WebCodecs (10381) 最高仅支持 60 FPS，已自动切换为 60 FPS；如需 90/120 FPS 请使用 ADB Scrcpy 投屏', '', null, 'info', 4500);
        }
      } else if (!isWeb10381) {
        try {
          const savedFps = localStorage.getItem('vivo_mirror_fps');
          if (savedFps === '90' || savedFps === '120') {
            fEl.value = savedFps;
          }
        } catch (_) {}
      }
      fEl.title = isWeb10381
        ? 'WebCodecs (10381) 最高仅支持 60 FPS，如需 90/120 FPS 请切换 ADB Scrcpy 投屏'
        : '目标帧率（ADB 支持最高 120 FPS）';
    }

    function getMirrorOptions() {
      const engEl = document.getElementById('mirrorEngineSelect');
      const qEl = document.getElementById('mirrorQualitySelect');
      const fEl = document.getElementById('mirrorFpsSelect');
      const sEl = document.getElementById('mirrorScreenOffCheck');
      const eng = (engEl && engEl.value) || (state.appPrefs && state.appPrefs.defaultMirrorEngine) || 'web';
      const rawFps = Number(fEl ? fEl.value : 60);
      return {
        quality: Number(qEl ? qEl.value : 2),
        fps: eng === 'web' ? Math.min(rawFps, 60) : rawFps,
        screenOff: Boolean(sEl && sEl.checked),
        screenPrivacy: Boolean((state.appPrefs && state.appPrefs.mirrorScreenPrivacy) || localStorage.getItem('vivo_mirror_screen_privacy') === '1'),
        audioOutput: localStorage.getItem('vivo_mirror_audio') === 'pc' ? 'pc' : 'phone',
      };
    }

    function onMirrorEngineChanged() {
      const engEl = document.getElementById('mirrorEngineSelect');
      const next = engEl && ['web', 'adb', 'native'].includes(engEl.value) ? engEl.value : 'web';
      const defEl = document.getElementById('defaultMirrorEngineSelect');
      if (defEl) defEl.value = next;
      try { localStorage.setItem('vivo_mirror_engine', next); } catch (_) {}
      syncMirrorFpsUi({ notify: true });
      updateAppPrefs({ defaultMirrorEngine: next }).catch(() => {});
      renderFeatureButtons();
      renderHero();
    }

    async function onMirrorConfigChanged() {
      const { quality, fps } = getMirrorOptions();
      localStorage.setItem('vivo_mirror_quality', String(quality));
      localStorage.setItem('vivo_mirror_fps', String(fps));
      const defQEl = document.getElementById('defaultMirrorQualitySelect');
      if (defQEl && [0, 1, 2, 3].includes(quality)) defQEl.value = String(quality);
      if ([0, 1, 2, 3].includes(quality)) {
        updateAppPrefs({ defaultMirrorQuality: quality }).catch(() => {});
      }
      const mSlots = (state.features && state.features.screenMirror && state.features.screenMirror.slots) || {};
      for (const slot of Object.keys(mSlots)) {
        if (mSlots[slot] && mSlots[slot].running) {
          try {
            const res = await api('/api/mirror/reconfigure', 'POST', { slot, quality, fps });
            state.features.screenMirror = res.screenMirror;
            renderFeatureButtons();
          } catch (err) {
            appendLog({ time: new Date().toISOString(), level: 'warn', tag: 'MIRROR', message: `热切换参数失败 (${slot}): ${err.message}` });
            showErrorToast('切换投屏参数失败', err);
          }
        }
      }
    }

    const ADB_WIRELESS_HISTORY_KEY = 'vivo_adb_wireless_history';

    function loadAdbWirelessHistory() {
      try {
        const raw = localStorage.getItem(ADB_WIRELESS_HISTORY_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed && typeof parsed === 'object') {
          return {
            bySlot: parsed.bySlot && typeof parsed.bySlot === 'object' ? parsed.bySlot : {},
            byDevice: parsed.byDevice && typeof parsed.byDevice === 'object' ? parsed.byDevice : {},
          };
        }
      } catch (_) {}
      return { bySlot: {}, byDevice: {} };
    }

    function getDeviceHistoryKeyForSlot(slot) {
      const entry = getAllDeviceEntries().find((d) => d.slot === slot);
      const info = (entry && entry.deviceInfo) || {};
      const id = (entry && entry.connectedDeviceId) || info.phoneBleId || info.mobileDeviceId || info.mobileDeviceName || '';
      return id ? String(id).trim() : '';
    }

    function splitWirelessSerial(serial) {
      const raw = String(serial || '').trim();
      const m = raw.match(/^(.+):(\d+)$/);
      if (!m) return null;
      return { ip: m[1], port: m[2] };
    }

    function saveAdbWirelessRecord(slot, ip, port) {
      const cleanIp = String(ip || '').trim();
      const cleanPort = String(port || '5555').trim() || '5555';
      if (!cleanIp) return;
      const hist = loadAdbWirelessHistory();
      const rec = { ip: cleanIp, port: cleanPort, updatedAt: Date.now() };
      if (slot) hist.bySlot[slot] = rec;
      const devKey = slot ? getDeviceHistoryKeyForSlot(slot) : '';
      if (devKey) hist.byDevice[devKey] = rec;
      try {
        localStorage.setItem(ADB_WIRELESS_HISTORY_KEY, JSON.stringify(hist));
      } catch (_) {}
    }

    function getAdbWirelessRecord(slot) {
      const hist = loadAdbWirelessHistory();
      const devKey = slot ? getDeviceHistoryKeyForSlot(slot) : '';
      if (devKey && hist.byDevice[devKey] && hist.byDevice[devKey].ip) {
        return hist.byDevice[devKey];
      }
      if (slot && hist.bySlot[slot] && hist.bySlot[slot].ip) {
        return hist.bySlot[slot];
      }
      return null;
    }

    function findWirelessAdbForSlot(slot) {
      const online = (state.usbDevices || []).filter((d) => d && d.state === 'device' && (d.transport === 'wireless' || String(d.serial || '').includes(':')));
      if (!online.length) return null;
      const entry = getAllDeviceEntries().find((d) => d.slot === slot);
      if (entry && entry.adb && entry.adb.wirelessSerial) {
        const bound = online.find((d) => d.serial === entry.adb.wirelessSerial);
        if (bound) return bound;
      }
      const m = findAdbForSlot(slot);
      if (m) {
        if (m.transport === 'wireless' || String(m.serial || '').includes(':')) return m;
        if (m.hardwareId) {
          const sameHw = online.find((d) => d.hardwareId && d.hardwareId === m.hardwareId);
          if (sameHw) return sameHw;
        }
      }
      if (entry && entry.ip) {
        const byIp = online.find((d) => String(d.serial || '').startsWith(`${entry.ip}:`));
        if (byIp) return byIp;
      }
      const rec = getAdbWirelessRecord(slot);
      if (rec && rec.ip) {
        const byHist = online.find((d) => d.serial === `${rec.ip}:${rec.port || '5555'}`) || online.find((d) => String(d.serial || '').startsWith(`${rec.ip}:`));
        if (byHist) return byHist;
      }
      return null;
    }

    var _adbTargetSlotManual = false;

    function isLanIpv4(ip) {
      const s = String(ip || '').trim();
      if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s)) return false;
      if (s.startsWith('127.') || s === '0.0.0.0') return false;
      return s.split('.').every((p) => {
        const n = Number(p);
        return Number.isInteger(n) && n >= 0 && n <= 255;
      });
    }

    function getConnectedSlotLanIp(slot) {
      const conn = state.connections && state.connections[slot];
      if (!conn || conn.status !== 'connected') return '';
      if (isLanIpv4(conn.ip)) return String(conn.ip).trim();
      const info = conn.deviceInfo && typeof conn.deviceInfo === 'object' ? conn.deviceInfo : null;
      if (info && isLanIpv4(info.wlanIp)) return String(info.wlanIp).trim();
      return '';
    }

    function findMdnsServiceForIp(ip) {
      const cleanIp = String(ip || '').trim();
      if (!cleanIp || !Array.isArray(state.adbMdns)) return null;
      return state.adbMdns.find((s) => s && s.ip === cleanIp && Number(s.port) > 0) || null;
    }

    function recordConnectedDeviceWirelessIps() {
      const slots = getVisibleDeviceSlots().map((d) => d.slot);
      for (const s of slots) {
        const liveIp = getConnectedSlotLanIp(s);
        if (!liveIp) continue;
        const wl = findWirelessAdbForSlot(s);
        const wlParts = wl ? splitWirelessSerial(wl.serial) : null;
        const mdns = findMdnsServiceForIp(liveIp);
        const prev = getAdbWirelessRecord(s);
        const port = (wlParts && wlParts.port)
          || (mdns && String(mdns.port))
          || (prev && prev.ip === liveIp && prev.port ? prev.port : '5555');
        saveAdbWirelessRecord(s, liveIp, port);
      }
    }

    function _formatMdnsSourceLabel(source) {
      if (source === 'online') return '已在线';
      if (source === 'tcp-probe') return '端口探测';
      if (source === 'tcp-scan') return '深度扫描';
      return 'mDNS';
    }

    function syncWirelessAdbMdnsUi(diagnostic = null) {
      const sel = document.getElementById('adbTargetSlotSelect');
      if (sel && sel.value) {
        fillWirelessAdbInputsForSlot(sel.value, { force: false });
      }
      const hint = document.getElementById('adbMdnsHint');
      const deepBtn = document.getElementById('btnDeepScanAdbPort');
      const list = Array.isArray(state.adbMdns) ? state.adbMdns : [];
      const curIp = (document.getElementById('adbTargetIp')?.value || '').trim();
      const matched = curIp ? list.filter((s) => s && s.ip === curIp) : [];
      const isCrossSubnet = Boolean(diagnostic && diagnostic.crossSubnet && diagnostic.targetIp);
      const canDeepScan = Boolean(diagnostic && diagnostic.canDeepScan && diagnostic.targetIp);

      if (deepBtn) {
        const showDeep = matched.length === 0 && (isCrossSubnet || canDeepScan);
        deepBtn.style.display = showDeep ? 'inline-block' : 'none';
      }
      if (!hint) return;
      if (matched.length) {
        const sources = Array.from(new Set(matched.map((s) => _formatMdnsSourceLabel(s.source)))).join('/');
        hint.textContent = `已通过 ${sources} 自动匹配端口：${matched.map((s) => `${s.ip}:${s.port}`).join('、')}`;
        return;
      }
      if (isCrossSubnet) {
        hint.textContent = `本机 ${diagnostic.preferredLocalIp} 与设备 ${diagnostic.targetIp} 不在同一网段，组播 mDNS 无法跨网段发现动态端口；可点「深度扫描」探测或手动输入端口。`;
        return;
      }
      if (canDeepScan) {
        hint.textContent = `未收到 ${diagnostic.targetIp} 的 mDNS 广播（可能被路由器隔离或防火墙丢包）；可点「深度扫描」直接探测无线调试端口。`;
        return;
      }
      if (!list.length) {
        hint.textContent = 'Android 11+ 无线调试使用动态端口（非固定 5555）；点「发现端口」可通过 mDNS 自动获取。';
        return;
      }
      const sources = Array.from(new Set(list.map((s) => _formatMdnsSourceLabel(s.source)))).join('/');
      hint.textContent = `已发现无线调试设备 (${sources})：${list.slice(0, 3).map((s) => `${s.ip}:${s.port}`).join('、')}${list.length > 3 ? ` 等 ${list.length} 个` : ''}`;
    }

    async function discoverWirelessAdbPorts({ deepScan = false } = {}) {
      const btn = document.getElementById('btnDiscoverMdnsPorts');
      const deepBtn = document.getElementById('btnDeepScanAdbPort');
      const ipInput = document.getElementById('adbTargetIp');
      const portInput = document.getElementById('adbTargetPort');
      const targetIp = (ipInput?.value || '').trim();
      if (btn) {
        btn.disabled = true;
        if (!deepScan) btn.textContent = '发现中...';
      }
      if (deepBtn) {
        deepBtn.disabled = true;
        if (deepScan) deepBtn.textContent = '深度扫描中...';
      }
      try {
        const params = new URLSearchParams();
        if (targetIp) params.set('ip', targetIp);
        if (deepScan) params.set('deepScan', '1');
        const qs = params.toString();
        if (deepScan && targetIp) {
          showToast(`正在绕过代理 TUN 扫描 ${targetIp} 的无线调试端口（约 5-25 秒）...`, '', null, 'info', 4000);
        }
        const res = await api(`/api/adb/mdns${qs ? `?${qs}` : ''}`);
        const diagnostic = res && res.diagnostic ? res.diagnostic : null;
        state.adbMdns = Array.isArray(res && res.services) ? res.services : [];
        const matched = targetIp
          ? state.adbMdns.filter((s) => s && s.ip === targetIp && Number(s.port) > 0)
          : state.adbMdns;
        if (matched.length && portInput) {
          portInput.dataset.userEdited = '';
          portInput.value = String(matched[0].port);
          if (ipInput && !targetIp && matched[0].ip) {
            ipInput.dataset.userEdited = '';
            ipInput.value = String(matched[0].ip);
          }
        }
        syncWirelessAdbMdnsUi(diagnostic);
        if (matched.length) {
          const first = matched[0];
          const srcLabel = _formatMdnsSourceLabel(first.source);
          showToast(
            `已发现无线调试端口 (${srcLabel})：${matched.map((s) => `${s.ip}:${s.port}`).join('、')}`,
            '立即连接',
            () => connectTargetWirelessAdb(),
            'success',
            6000
          );
        } else if (state.adbMdns.length && !targetIp) {
          showToast(`发现 ${state.adbMdns.length} 个无线调试端口：${state.adbMdns.map((s) => `${s.ip}:${s.port}`).join('、')}`, '', null, 'success', 4500);
        } else if (diagnostic && diagnostic.crossSubnet && !deepScan) {
          showToast(
            `本机 (${diagnostic.preferredLocalIp}) 与设备 (${diagnostic.targetIp}) 不在同一网段，组播 mDNS 无法跨网段发现动态端口。`,
            '深度扫描端口',
            () => discoverWirelessAdbPorts({ deepScan: true }),
            'warn',
            7500
          );
        } else if (diagnostic && diagnostic.canDeepScan && !deepScan) {
          showToast(
            `未收到 ${diagnostic.targetIp} 的 mDNS 广播（可能受路由器组播隔离或防火墙影响）。`,
            '深度扫描端口',
            () => discoverWirelessAdbPorts({ deepScan: true }),
            'warn',
            7500
          );
        } else if (deepScan && res && res.scanned && res.scanned.firewallMode === 'proxy-tun-hijack') {
          showToast('检测到代理 TUN 拦截了 TCP 探测流量，请暂时关闭代理 TUN 模式或手动输入端口。', '', null, 'warn', 6500);
        } else {
          showToast(
            deepScan
              ? '深度扫描未发现可用的无线调试端口，请确认设备已开启「无线调试」并核对 IP 地址。'
              : '未发现 mDNS 无线调试端口，请确认设备已开启「无线调试」',
            '',
            null,
            'warn',
            5000
          );
        }
      } catch (err) {
        showErrorToast(deepScan ? '深度扫描无线调试端口失败' : '发现无线调试端口失败', err);
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = '发现端口';
        }
        if (deepBtn) {
          deepBtn.disabled = false;
          deepBtn.textContent = '深度扫描';
        }
      }
    }

    function recordOnlineWirelessAdbDevices() {
      const online = (state.usbDevices || []).filter((d) => d && d.state === 'device' && (d.transport === 'wireless' || String(d.serial || '').includes(':')));
      if (!online.length) return;
      const slots = getVisibleDeviceSlots().map((d) => d.slot);
      for (const s of slots) {
        const wl = findWirelessAdbForSlot(s);
        if (wl) {
          const parts = splitWirelessSerial(wl.serial);
          if (parts) saveAdbWirelessRecord(s, parts.ip, parts.port);
        }
      }
    }

    function fillWirelessAdbInputsForSlot(slot, { force = false } = {}) {
      const ipInput = document.getElementById('adbTargetIp');
      const portInput = document.getElementById('adbTargetPort');
      if (!ipInput || !portInput) return;
      const wl = findWirelessAdbForSlot(slot);
      const wlParts = wl ? splitWirelessSerial(wl.serial) : null;
      const rec = getAdbWirelessRecord(slot);
      const liveIp = getConnectedSlotLanIp(slot);
      const nextIp = (wlParts && wlParts.ip) || liveIp || (rec && rec.ip) || '';
      const mdns = findMdnsServiceForIp(nextIp);
      const recSameIpPort = rec && (!nextIp || rec.ip === nextIp) && rec.port ? rec.port : '';
      const nextPort = (wlParts && wlParts.port) || (mdns && String(mdns.port)) || recSameIpPort || '5555';
      if (force) {
        ipInput.dataset.userEdited = '';
        portInput.dataset.userEdited = '';
      }
      if (force || (document.activeElement !== ipInput && ipInput.dataset.userEdited !== '1' && nextIp)) {
        ipInput.value = nextIp;
      }
      if (force || (document.activeElement !== portInput && portInput.dataset.userEdited !== '1' && (nextPort !== '5555' || !portInput.value.trim()))) {
        portInput.value = nextPort;
      }
    }

    function updateWirelessAdbActionButtons() {
      const btn = document.getElementById('btnDisconnectWirelessAdb');
      if (!btn) return;
      const sel = document.getElementById('adbTargetSlotSelect');
      const slot = sel ? sel.value : 'phone';
      const wl = findWirelessAdbForSlot(slot);
      btn.style.display = wl ? 'inline-block' : 'none';
      if (wl) {
        btn.dataset.serial = wl.serial;
        btn.title = `断开无线 ADB (${wl.serial})`;
      } else {
        delete btn.dataset.serial;
        btn.title = '';
      }
    }

    function onAdbTargetSlotChange() {
      _adbTargetSlotManual = true;
      const selSlot = document.getElementById('adbTargetSlotSelect').value;
      fillWirelessAdbInputsForSlot(selSlot, { force: true });
      syncWirelessAdbMdnsUi();
      updateAdbTransportControls();
      updateWirelessAdbActionButtons();
      renderEsDevices();
    }

    function toggleAdbPairRow() {
      const row = document.getElementById('adbPairRow');
      if (row) row.style.display = row.style.display === 'none' ? 'flex' : 'none';
    }

    async function pairTargetWirelessAdb() {
      const ip = (document.getElementById('adbTargetIp').value || '').trim();
      const port = (document.getElementById('adbPairPort').value || '').trim();
      const code = (document.getElementById('adbPairCode').value || '').trim();
      try {
        const res = await api('/api/adb/wireless-pair', 'POST', { ip, port, code });
        appendLog({ time: new Date().toISOString(), level: 'info', tag: 'ADB', message: res.message || '配对成功' });
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'ADB', message: err.message });
        showErrorToast('无线 ADB 配对失败', err);
      }
    }

    async function connectTargetWirelessAdb() {
      const sel = document.getElementById('adbTargetSlotSelect');
      const slot = sel ? sel.value : '';
      const ipInput = document.getElementById('adbTargetIp');
      const portInput = document.getElementById('adbTargetPort');
      const ip = (ipInput.value || '').trim();
      const rawPort = (portInput.value || '').trim();
      try {
        let res;
        let usedPort = rawPort;
        if (!rawPort) {
          res = await api('/api/adb/wireless-auto', 'POST', { slot, ip });
          usedPort = String(res.port || '');
          if (usedPort) portInput.value = usedPort;
        } else {
          res = await api('/api/adb/wireless-connect', 'POST', { ip, port: rawPort });
        }
        ipInput.dataset.userEdited = '';
        portInput.dataset.userEdited = '';
        saveAdbWirelessRecord(slot, ip, usedPort || '5555');
        if (Array.isArray(res.mdnsServices)) state.adbMdns = res.mdnsServices;
        if (res.connections) renderConnections(res.connections);
        if (Array.isArray(res.devices)) renderUsbDevices(res.devices);
        syncWirelessAdbMdnsUi();
        updateAdbTransportControls();
        updateWirelessAdbActionButtons();
      renderEsDevices();
        renderFeatureButtons();
        showToast(`无线 ADB 已连接 (${ip}:${usedPort || 'auto'})`, '', null, 'success');
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'ADB', message: err.message });
        showToast(`无线 ADB 连接失败: ${err.message}`);
      }
    }

    async function disconnectWirelessAdb(serial, slot = '') {
      const cleanSerial = String(serial || '').trim();
      if (!cleanSerial && !slot) return;
      try {
        const res = await api('/api/adb/wireless-disconnect', 'POST', { serial: cleanSerial, slot });
        if (res.connections) renderConnections(res.connections);
        if (Array.isArray(res.devices)) renderUsbDevices(res.devices);
        updateAdbTransportControls();
        updateWirelessAdbActionButtons();
      renderEsDevices();
        renderFeatureButtons();
        showToast(`已断开无线 ADB (${res.serial || cleanSerial})`);
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'ADB', message: err.message });
        showToast(`断开无线 ADB 失败: ${err.message}`);
      }
    }

    function disconnectTargetWirelessAdb() {
      const sel = document.getElementById('adbTargetSlotSelect');
      const slot = sel ? sel.value : 'phone';
      const btn = document.getElementById('btnDisconnectWirelessAdb');
      const wl = findWirelessAdbForSlot(slot);
      const serial = (wl && wl.serial) || (btn && btn.dataset.serial) || '';
      if (!serial) {
        const ip = (document.getElementById('adbTargetIp')?.value || '').trim();
        const port = (document.getElementById('adbTargetPort')?.value || '5555').trim();
        if (!ip) {
          showToast('当前设备未连接无线 ADB');
          return;
        }
        return disconnectWirelessAdb(`${ip}:${port}`, slot);
      }
      return disconnectWirelessAdb(serial, slot);
    }

    async function enableDeviceTcpip(serial) {
      try {
        const res = await api('/api/adb/tcpip', 'POST', { serial, port: 5555 });
        appendLog({ time: new Date().toISOString(), level: 'info', tag: 'ADB', message: res.message || '已开启无线 ADB 5555 端口' });
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'ADB', message: err.message });
        showErrorToast('开启无线 ADB 端口失败', err);
      }
    }

    async function toggleClipboardSync(slot, enabled) {
      try {
        const res = await api('/api/clipboard/toggle', 'POST', { slot, enabled });
        state.features.clipboard = res.clipboard;
        renderFeatureButtons();
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'CLIPBOARD', message: err.message });
        showErrorToast('切换剪贴板同步失败', err);
      }
    }

    async function toggleClipboardImageSync(enabled) {
      const next = Boolean(enabled);
      try {
        const res = await api('/api/clipboard/config', 'POST', { imageSyncEnabled: next });
        if (res.clipboard) state.features.clipboard = res.clipboard;
        if (res.prefs && state.appPrefs) {
          state.appPrefs.clipboardImageSync = res.prefs.clipboardImageSync;
          state.appPrefs.clipboardImageSyncSlots = { ...(res.prefs.clipboardImageSyncSlots || {}) };
        }
        renderFeatureButtons();
        showToast(next ? '已开启全局剪贴板图片同步' : '已关闭全局剪贴板图片同步', '', null, 'success');
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'CLIPBOARD', message: err.message });
        showErrorToast('切换剪贴板图片同步失败', err);
      }
    }

    async function toggleSlotClipboardImageSync(slot, enabled) {
      const next = Boolean(enabled);
      try {
        const res = await api('/api/clipboard/config', 'POST', { slot, imageEnabled: next });
        if (res.clipboard) state.features.clipboard = res.clipboard;
        if (res.prefs && state.appPrefs) {
          state.appPrefs.clipboardImageSyncSlots = { ...(res.prefs.clipboardImageSyncSlots || {}) };
        }
        renderFeatureButtons();
        showToast(next ? `已开启${slotName(slot)}剪贴板图片同步` : `已关闭${slotName(slot)}剪贴板图片同步`, '', null, 'success');
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'CLIPBOARD', message: err.message });
        showErrorToast('切换设备图片同步失败', err);
      }
    }

    async function toggleSuperClipboard(slot, enabled) {
      try {
        const res = await api('/api/clipboard/super', 'POST', { slot, enabled: Boolean(enabled) });
        if (res.clipboard) state.features.clipboard = res.clipboard;
        if (res.keyMouse) state.features.keyMouse = res.keyMouse;
        renderFeatureButtons();
        showToast(enabled ? `已向${slotName(slot)}请求启用超级剪贴板 (8904)` : `已将${slotName(slot)}降级回 10380 图文通道`, '', null, 'success');
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'warn', tag: 'CLIPBOARD', message: err.message });
        showErrorToast('切换超级剪贴板失败', err);
      }
    }

    function measureDataUrlImageSize(dataUrl) {
      if (typeof Image === 'undefined' || !dataUrl) {
        return Promise.resolve({ width: 0, height: 0 });
      }
      return new Promise((resolve) => {
        let done = false;
        const finish = (w, h) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve({ width: Number(w) || 0, height: Number(h) || 0 });
        };
        const timer = setTimeout(() => finish(0, 0), 800);
        const img = new Image();
        img.onload = () => finish(img.naturalWidth, img.naturalHeight);
        img.onerror = () => finish(0, 0);
        img.src = dataUrl;
      });
    }

    async function transcodeImageDataUrlIfNeeded(dataUrl, fileName = '') {
      const m = String(dataUrl || '').match(/^data:([^;,]+)?/i);
      const mime = String((m && m[1]) || '').toLowerCase();
      if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/jpg') {
        return { dataUrl, fileName };
      }
      if (typeof Image === 'undefined' || typeof document === 'undefined') {
        return { dataUrl, fileName };
      }
      return new Promise((resolve) => {
        const img = new Image();
        const timer = setTimeout(() => resolve({ dataUrl, fileName }), 1500);
        img.onload = () => {
          clearTimeout(timer);
          try {
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth || img.width || 1;
            canvas.height = img.naturalHeight || img.height || 1;
            const ctx = canvas.getContext('2d');
            if (!ctx) { resolve({ dataUrl, fileName }); return; }
            ctx.drawImage(img, 0, 0);
            const pngUrl = canvas.toDataURL('image/png');
            const nextName = fileName ? String(fileName).replace(/\.(webp|gif|bmp)$/i, '.png') : fileName;
            resolve({ dataUrl: pngUrl, fileName: nextName });
          } catch (_) {
            resolve({ dataUrl, fileName });
          }
        };
        img.onerror = () => {
          clearTimeout(timer);
          resolve({ dataUrl, fileName });
        };
        img.src = dataUrl;
      });
    }

    async function pushClipboardImageDataUrl(dataUrl, fileName = '', slot = 'both') {
      try {
        const prepared = await transcodeImageDataUrlIfNeeded(dataUrl, fileName);
        const size = await measureDataUrlImageSize(prepared.dataUrl);
        const res = await api('/api/clipboard/push-image', 'POST', {
          slot,
          dataUrl: prepared.dataUrl,
          fileName: prepared.fileName,
          width: size.width,
          height: size.height,
        });
        if (res.clipboard) state.features.clipboard = res.clipboard;
        renderFeatureButtons();
        const pushed = Array.isArray(res.pushedSlots) ? res.pushedSlots : [];
        showToast(`已发送图片到 ${pushed.length > 1 ? `${pushed.length} 台设备` : slotName(pushed[0] || slot)}`, res.savedPath || '', null, 'success');
        return res;
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'CLIPBOARD', message: err.message });
        showErrorToast('发送剪贴板图片失败', err);
      }
    }

    async function copyClipboardHistoryImage(id) {
      try {
        await api('/api/clipboard/copy-image', 'POST', { id });
        showToast('已重新复制到电脑剪贴板', '', null, 'success');
      } catch (err) {
        showErrorToast('复制历史图片失败', err);
      }
    }

    async function repushClipboardHistoryImage(id) {
      try {
        const res = await api('/api/clipboard/push-image', 'POST', { slot: 'both', id });
        if (res.clipboard) state.features.clipboard = res.clipboard;
        renderFeatureButtons();
        const pushed = Array.isArray(res.pushedSlots) ? res.pushedSlots : [];
        showToast(`已重推图片到 ${pushed.length > 1 ? `${pushed.length} 台设备` : slotName(pushed[0] || 'both')}`, res.savedPath || '', null, 'success');
      } catch (err) {
        showErrorToast('重推图片失败', err);
      }
    }

    async function pushClipboardNow(slot) {
      try {
        const res = await api('/api/clipboard/push', 'POST', { slot });
        state.features.clipboard = res.clipboard;
        renderFeatureButtons();
        const pushed = Array.isArray(res.pushedSlots) ? res.pushedSlots : [];
        const label = res.kind === 'image' ? '剪贴板图片' : '电脑剪贴板';
        if (slot === 'both' || slot === 'all') {
          showToast(`已推送${label}到 ${pushed.length} 台设备`, '', null, 'success');
        } else {
          showToast(`已推送${label}到 ${slotName(pushed[0] || slot)}`, '', null, 'success');
        }
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'CLIPBOARD', message: err.message });
        showErrorToast('推送剪贴板失败', err);
      }
    }

    (function initClipboardCardPaste() {
      if (typeof document === 'undefined' || !document.getElementById) return;
      const onPaste = (ev) => {
        const target = ev.target;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
        const items = ev.clipboardData && ev.clipboardData.items;
        if (!items || !items.length) return;
        for (const item of items) {
          if (item && item.type && item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (!file) continue;
            ev.preventDefault();
            if (file.size > 15 * 1024 * 1024) {
              showToast('粘贴的图片过大（上限 15 MB）', '', null, 'warning');
              return;
            }
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result === 'string') {
                pushClipboardImageDataUrl(reader.result, file.name || '', 'both');
              }
            };
            reader.readAsDataURL(file);
            return;
          }
        }
      };
      const bind = () => {
        for (const id of ['clipboardCard', 'clipboardHistoryModal']) {
          const el = document.getElementById(id);
          if (!el || el.__pasteBound) continue;
          el.__pasteBound = true;
          el.addEventListener('paste', onPaste);
        }
      };
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind, { once: true });
      } else {
        bind();
      }
    })();

    (function initClipboardDragAndDrop() {
      if (typeof document === 'undefined' || !document.getElementById) return;
      const isImageFile = (f) => Boolean(
        f && ((f.type && f.type.startsWith('image/')) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(String(f.name || '')))
      );
      const hasDraggedFiles = (dt) => {
        if (!dt || !dt.types) return false;
        return Array.from(dt.types).includes('Files');
      };
      const clearHighlights = (card) => {
        if (card) card.classList.remove('clip-card-drop-active');
        if (document.querySelectorAll) {
          document.querySelectorAll('#clipboardDeviceRows .switch-row.clip-drop-active').forEach((row) => {
            row.classList.remove('clip-drop-active');
          });
        }
      };
      const bind = () => {
        const card = document.getElementById('clipboardCard');
        if (!card || card.__clipDndBound) return;
        card.__clipDndBound = true;

        const highlightTarget = (ev) => {
          const row = ev.target && typeof ev.target.closest === 'function'
            ? ev.target.closest('#clipboardDeviceRows .switch-row[data-clip-slot]')
            : null;
          clearHighlights(card);
          if (row) {
            row.classList.add('clip-drop-active');
          } else {
            card.classList.add('clip-card-drop-active');
          }
          return row;
        };

        card.addEventListener('dragenter', (ev) => {
          if (!hasDraggedFiles(ev.dataTransfer)) return;
          ev.preventDefault();
          ev.stopPropagation();
          highlightTarget(ev);
        });
        card.addEventListener('dragover', (ev) => {
          if (!hasDraggedFiles(ev.dataTransfer)) return;
          ev.preventDefault();
          ev.stopPropagation();
          if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
          highlightTarget(ev);
        });
        card.addEventListener('dragleave', (ev) => {
          if (!card.contains(ev.relatedTarget)) {
            clearHighlights(card);
          }
        });
        card.addEventListener('drop', (ev) => {
          if (!hasDraggedFiles(ev.dataTransfer)) return;
          ev.preventDefault();
          ev.stopPropagation();
          const row = ev.target && typeof ev.target.closest === 'function'
            ? ev.target.closest('#clipboardDeviceRows .switch-row[data-clip-slot]')
            : null;
          const targetSlot = row ? (row.getAttribute('data-clip-slot') || '') : 'both';
          clearHighlights(card);

          const files = Array.from((ev.dataTransfer && ev.dataTransfer.files) || []).filter(isImageFile).slice(0, 5);
          if (!files.length) {
            showToast('请拖入图片文件 (PNG/JPG/WEBP/GIF/BMP)', '', null, 'warning');
            return;
          }
          const visible = getVisibleDeviceSlots();
          if (targetSlot !== 'both') {
            const dev = visible.find((d) => d.slot === targetSlot);
            if (!dev || dev.status !== 'connected') {
              showToast(`${slotName(targetSlot)}未连接，无法推送图片`, '', null, 'warning');
              return;
            }
          } else if (!visible.some((d) => d.status === 'connected')) {
            showToast('当前没有已连接的设备', '', null, 'warning');
            return;
          }
          for (const file of files) {
            if (file.size > 15 * 1024 * 1024) {
              showToast(`图片 ${file.name || ''} 过大（上限 15 MB）`, '', null, 'warning');
              continue;
            }
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result === 'string') {
                pushClipboardImageDataUrl(reader.result, file.name || '', targetSlot);
              }
            };
            reader.readAsDataURL(file);
          }
        });
        if (typeof window !== 'undefined' && window.addEventListener) {
          window.addEventListener('dragend', () => clearHighlights(card));
        }
      };
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind, { once: true });
      } else {
        bind();
      }
    })();

    function openWindowsDisplaySettings() {
      const bridge = window.vivoWin;
      if (bridge && typeof bridge.openExternal === 'function') {
        Promise.resolve(bridge.openExternal('ms-settings:display')).catch(() => {
          showToast('无法自动打开系统设置，请手动打开 Windows 设置 → 系统 → 屏幕');
        });
        return;
      }
      showToast('请手动打开 Windows 设置 → 系统 → 屏幕');
    }

    async function startMirror(slot = 'phone', preferAdb = false) {
      const isAuto = preferAdb === 'auto';
      const isMulti = slot === 'both' || slot === 'all';
      const slotConn = !isMulti && state.connections ? state.connections[slot] : null;
      const isAdbOnlySlot = isAdbOnlyConn(slotConn);
      const engineEl = document.getElementById('mirrorEngineSelect');
      const explicitAdb = !isAuto && (Boolean(preferAdb) || isAdbOnlySlot || (engineEl && engineEl.value === 'adb'));
      const engine = isAuto ? 'auto' : explicitAdb ? 'adb' : (engineEl ? engineEl.value : 'web');
      const btn = isMulti
        ? document.getElementById('btnDualMirror')
        : (!isAuto && preferAdb
          ? document.querySelector(`[data-adb-mirror-btn="${slot}"]`)
          : document.querySelector(`[data-mirror-btn="${slot}"]`));
      const origText = btn ? btn.textContent : '';
      const { quality, fps, screenOff, screenPrivacy, audioOutput } = getMirrorOptions();
      if (btn) {
        btn.disabled = true;
        btn.textContent = isPadSlot(slot) ? '启动平板投屏...' : '等待授权...';
      }
      let adbSerial = '';
      if (isAuto) {
        // 快捷组合：先尝试 ADB，失败时由服务端依次回退 WebCodecs / 原生 vivoScreen
        preferAdb = true;
        const targets = isMulti
          ? getVisibleDeviceSlots().filter((d) => d.status === 'connected' || findAdbForSlot(d.slot)).map((d) => d.slot)
          : [slot];
        for (const s of targets) {
          const m = await ensureAdbForSlot(s);
          if (m && !isMulti) adbSerial = m.serial;
        }
      } else if (explicitAdb) {
        preferAdb = true;
        try {
          const r = await api('/api/usb/devices');
          renderUsbDevices(r.devices || []);
        } catch (_) {}
        const targets = isMulti
          ? getVisibleDeviceSlots().filter((d) => d.status === 'connected' || findAdbForSlot(d.slot)).map((d) => d.slot)
          : [slot];
        const failed = [];
        for (const s of targets) {
          const m = findAdbForSlot(s);
          if (m) { if (!isMulti) adbSerial = m.serial; } else failed.push(s);
        }
        if (!targets.length || failed.length === targets.length) {
          if (btn) btn.textContent = origText;
          renderFeatureButtons();
          renderHero();
          openAdbRequiredModal(failed.map(slotName).join('、'));
          return;
        }
        if (failed.length) {
          showToast(`${failed.map(slotName).join('、')}的 ADB 未连接，已跳过；可在连接中心手动连接`, '前往连接中心', () => navTo('connect'));
        }
      }
      try {
        const res = await api('/api/mirror/start', 'POST', { slot, engine, quality, fps, preferAdb, screenOff, screenPrivacy, audioOutput, adbSerial });
        state.features.screenMirror = res.screenMirror;
        if (res.openInBrowser && Array.isArray(res.mirrorUrls)) {
          for (const item of res.mirrorUrls) {
            window.open(item.url, `vivo_mirror_${item.slot}`, isPadSlot(item.slot) ? 'width=780,height=560' : 'width=420,height=860');
          }
        }
        renderFeatureButtons();
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'MIRROR', message: err.message });
        if (explicitAdb && /请先连接\s*ADB|未检测到.*ADB/i.test(err.message)) {
          openAdbRequiredModal(slotName(slot));
        } else {
          showErrorToast('开启投屏失败', err);
        }
        renderFeatureButtons();
      } finally {
        if (btn && document.body.contains(btn)) btn.textContent = origText;
      }
    }

    async function stopMirror(slot = 'all') {
      try {
        const res = await api('/api/mirror/stop', 'POST', { slot });
        state.features.screenMirror = res.screenMirror;
        renderFeatureButtons();
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'MIRROR', message: err.message });
        showErrorToast('关闭投屏失败', err);
      }
    }

    async function startExtScreen(slot = 'pad') {
      const conn = state.connections && state.connections[slot];
      if (isAdbOnlyConn(conn)) {
        return openWebExtScreenModal(slot);
      }
      // 扩展屏方向与模式已固定为默认（平板左侧扩展 / 手机上方竖屏，扩展模式）
      const direction = isPadSlot(slot) ? 90 : 0;
      const isClone = false;
      try {
        const res = await api('/api/extscreen/start', 'POST', { slot, direction, isClone });
        state.features.extScreen = res.extScreen;
        renderFeatureButtons();
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'EXTSCR', message: err.message });
        if (/VivoExtScreen|未找到|不可用/i.test(err.message)) {
          openWebExtScreenModal(slot);
        } else {
          showErrorToast('开启扩展屏失败', err);
          renderFeatureButtons();
        }
      }
    }

    let _webExtModalSlot = 'pad';
    let _webExtSourcesCache = [];
    const _webExtCaptures = new Map(); // slot -> { stream, ws, encoder, timer, stopped }

    function updateWebExtSourceThumb() {
      const sel = document.getElementById('webExtSourceSelect');
      const img = document.getElementById('webExtSourceThumb');
      if (!sel || !img) return;
      const found = _webExtSourcesCache.find((s) => s && s.id === sel.value);
      if (found && found.thumbnail) {
        img.src = found.thumbnail;
        img.style.display = 'block';
      } else {
        img.style.display = 'none';
      }
    }

    async function refreshWebExtSources() {
      const sel = document.getElementById('webExtSourceSelect');
      if (!sel) return;
      if (!window.vivoExt || typeof window.vivoExt.getCaptureSources !== 'function') {
        _webExtSourcesCache = [];
        sel.innerHTML = '<option value="">当前浏览器模式不支持桌面捕获（请使用客户端 .exe）</option>';
        updateWebExtSourceThumb();
        return;
      }
      try {
        const data = await window.vivoExt.getCaptureSources();
        const sources = (data && data.sources) || [];
        const displays = (data && data.displays) || [];
        _webExtSourcesCache = sources.map((s) => {
          const disp = s.kind === 'screen' ? displays.find((d) => String(d.id) === String(s.displayId)) : null;
          return {
            ...s,
            physicalBounds: s.physicalBounds || (disp && disp.physicalBounds) || null,
          };
        });
        sel.innerHTML = _webExtSourcesCache.map((s) => {
          let label = s.name || s.id;
          if (s.kind === 'screen') {
            const disp = displays.find((d) => String(d.id) === String(s.displayId));
            const tag = disp ? (disp.primary ? ' [主屏幕]' : ' [扩展显示器]') : ' [屏幕]';
            label = `${label}${tag}`;
          } else {
            label = `[窗口] ${label}`;
          }
          return `<option value="${escapeHtml(s.id)}">${escapeHtml(label)}</option>`;
        }).join('');
        updateWebExtSourceThumb();
      } catch (err) {
        _webExtSourcesCache = [];
        sel.innerHTML = `<option value="">获取画面源失败: ${escapeHtml(err.message)}</option>`;
        updateWebExtSourceThumb();
      }
    }

    async function openWebExtScreenModal(slot = 'pad') {
      _webExtModalSlot = slot || 'pad';
      const lbl = document.getElementById('webExtTargetLabel');
      if (lbl) lbl.textContent = slotName(_webExtModalSlot);
      openModalEl('webExtScreenModal');
      await refreshWebExtSources();
      syncWebExtModalUi();
    }

    function closeWebExtScreenModal() {
      closeModalEl('webExtScreenModal');
    }

    function syncWebExtModalUi() {
      const extSt = state.features && state.features.extScreen && state.features.extScreen.slots && state.features.extScreen.slots[_webExtModalSlot];
      const running = Boolean(extSt && extSt.running && extSt.mode === 'webcodecs');
      const panel = document.getElementById('webExtActivePanel');
      const btnStart = document.getElementById('btnStartWebExt');
      const btnStop = document.getElementById('btnStopWebExt');
      const statusTxt = document.getElementById('webExtStatusText');
      const transBadge = document.getElementById('webExtTransportBadge');
      const urlTxt = document.getElementById('webExtUrlText');
      const qrImg = document.getElementById('webExtQrImg');
      const chkTouch = document.getElementById('chkWebExtAllowTouch');
      if (panel) panel.style.display = running ? 'block' : 'none';
      if (btnStop) btnStop.style.display = running ? 'inline-block' : 'none';
      if (btnStart) btnStart.textContent = running ? '切换画面源' : '开始扩展投送';
      if (running) {
        if (chkTouch) chkTouch.checked = extSt.allowTouch !== false;
        if (statusTxt) statusTxt.textContent = `扩展屏运行中 (${extSt.sourceName || '桌面'}) · 接收端: ${extSt.viewers || 0}`;
        if (transBadge) {
          transBadge.style.display = '';
          transBadge.textContent = extSt.adbReversed ? 'ADB 隧道直连' : '局域网';
          transBadge.className = `tag ${extSt.adbReversed ? 'ok' : ''}`;
        }
        if (urlTxt) urlTxt.textContent = `设备访问地址: ${extSt.url || extSt.lanUrl || ''}`;
        if (qrImg) {
          if (extSt.qrDataUrl) {
            qrImg.src = extSt.qrDataUrl;
            qrImg.style.display = 'block';
          } else {
            qrImg.style.display = 'none';
          }
        }
      }
    }

    const _webExtCaptureSeq = new Map();

    function stopWebExtCapture(slot) {
      if (window.vivoExt && typeof window.vivoExt.stopBackgroundCapture === 'function') {
        window.vivoExt.stopBackgroundCapture(slot || 'all').catch(() => {});
      }
      const target = slot && slot !== 'all'
        ? [slot]
        : Array.from(new Set([..._webExtCaptures.keys(), ..._webExtCaptureSeq.keys()]));
      for (const s of target) {
        _webExtCaptureSeq.set(s, (_webExtCaptureSeq.get(s) || 0) + 1);
        const cap = _webExtCaptures.get(s);
        if (!cap) continue;
        cap.stopped = true;
        _webExtCaptures.delete(s);
        if (cap.timer) clearInterval(cap.timer);
        if (cap.encoder) { try { cap.encoder.close(); } catch (_) {} }
        if (cap.stream) { try { cap.stream.getTracks().forEach((t) => t.stop()); } catch (_) {} }
        if (cap.ws && cap.ws.readyState < 2) { try { cap.ws.close(); } catch (_) {} }
      }
    }

    async function startWebExtCapture(slot, { sourceId, sourceName, width, height, fps }) {
      stopWebExtCapture(slot);
      const mySeq = (_webExtCaptureSeq.get(slot) || 0) + 1;
      _webExtCaptureSeq.set(slot, mySeq);
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('当前环境不支持桌面视频捕获');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          mandatory: {
            chromeMediaSource: 'desktop',
            chromeMediaSourceId: sourceId,
            maxWidth: width,
            maxHeight: height,
            maxFrameRate: fps,
          },
        },
      });
      if (_webExtCaptureSeq.get(slot) !== mySeq) {
        try { stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
        return;
      }
      const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${wsProto}//${location.host}/api/extscreen/ingest?slot=${encodeURIComponent(slot)}`);
      ws.binaryType = 'arraybuffer';
      const cap = { stream, ws, encoder: null, timer: null, stopped: false, seq: mySeq };
      _webExtCaptures.set(slot, cap);

      await new Promise((resolve, reject) => {
        ws.onopen = resolve;
        ws.onerror = () => reject(new Error('扩展屏推流通道连接失败'));
      }).catch((err) => {
        if (_webExtCaptures.get(slot) === cap) stopWebExtCapture(slot);
        throw err;
      });
      if (cap.stopped || _webExtCaptureSeq.get(slot) !== mySeq) {
        if (_webExtCaptures.get(slot) === cap) stopWebExtCapture(slot);
        return;
      }
      ws.onclose = () => {
        if (_webExtCaptures.get(slot) === cap) stopWebExtCapture(slot);
      };
      ws.onerror = () => {
        if (_webExtCaptures.get(slot) === cap) stopWebExtCapture(slot);
      };

      ws.send(JSON.stringify({ type: 'meta', sourceName, width, height, fps }));

      const track = stream.getVideoTracks()[0];
      const settings = track.getSettings ? track.getSettings() : {};
      const encW = Math.max(320, Math.min(width, Number(settings.width) || width)) & ~1;
      const encH = Math.max(240, Math.min(height, Number(settings.height) || height)) & ~1;

      if (typeof VideoEncoder !== 'undefined' && typeof MediaStreamTrackProcessor !== 'undefined') {
        const codec = 'avc1.42002a';
        ws.send(JSON.stringify({ type: 'config', codec, width: encW, height: encH, sourceName }));
        const encoder = new VideoEncoder({
          output(chunk) {
            if (cap.stopped || ws.readyState !== 1) return;
            const buf = new Uint8Array(1 + chunk.byteLength);
            buf[0] = chunk.type === 'key' ? 1 : 0;
            chunk.copyTo(buf.subarray(1));
            ws.send(buf);
          },
          error(err) {
            appendLog({ time: new Date().toISOString(), level: 'warn', tag: 'WEB-EXT', message: `编码器异常: ${err.message}` });
          },
        });
        encoder.configure({
          codec,
          width: encW,
          height: encH,
          bitrate: 6000000,
          framerate: fps,
          avc: { format: 'annexb' },
          latencyMode: 'realtime',
        });
        cap.encoder = encoder;
        const processor = new MediaStreamTrackProcessor({ track });
        const reader = processor.readable.getReader();
        let frameIdx = 0;
        (async () => {
          while (!cap.stopped) {
            const { value: frame, done } = await reader.read();
            if (done || !frame) break;
            if (cap.stopped) { frame.close(); break; }
            if (encoder.encodeQueueSize <= 3) {
              encoder.encode(frame, { keyFrame: frameIdx % (fps * 2) === 0 });
              frameIdx += 1;
            }
            frame.close();
          }
        })().catch(() => {});
      } else {
        const video = document.createElement('video');
        video.srcObject = stream;
        video.muted = true;
        await video.play();
        const cvs = document.createElement('canvas');
        cvs.width = encW;
        cvs.height = encH;
        const ctx2d = cvs.getContext('2d');
        cap.timer = setInterval(() => {
          if (cap.stopped || ws.readyState !== 1) return;
          ctx2d.drawImage(video, 0, 0, encW, encH);
          cvs.toBlob((blob) => {
            if (!blob || cap.stopped || ws.readyState !== 1) return;
            blob.arrayBuffer().then((ab) => {
              if (cap.stopped || ws.readyState !== 1) return;
              const out = new Uint8Array(1 + ab.byteLength);
              out[0] = 3;
              out.set(new Uint8Array(ab), 1);
              ws.send(out);
            }).catch(() => {});
          }, 'image/jpeg', 0.78);
        }, Math.round(1000 / Math.min(30, fps)));
      }
    }

    async function startWebExtFromModal() {
      const sel = document.getElementById('webExtSourceSelect');
      const resSel = document.getElementById('webExtResSelect');
      const fpsSel = document.getElementById('webExtFpsSelect');
      const brSel = document.getElementById('webExtBitrateSelect');
      const chkTouch = document.getElementById('chkWebExtAllowTouch');
      const sourceId = sel ? sel.value : '';
      const sourceObj = _webExtSourcesCache.find((s) => s && s.id === sourceId) || null;
      const sourceName = sel && sel.selectedOptions && sel.selectedOptions[0] ? sel.selectedOptions[0].textContent : '桌面扩展屏';
      if (!sourceId) {
        showToast('请先选择要投送的显示器或应用窗口');
        return;
      }
      const [w, h] = String((resSel && resSel.value) || '1920x1080').split('x').map(Number);
      const fps = Number((fpsSel && fpsSel.value) || 60);
      const bitrate = Number((brSel && brSel.value) || 8000000);
      const allowTouch = chkTouch ? Boolean(chkTouch.checked) : true;
      const sourceKind = sourceObj ? sourceObj.kind : (/^window:/i.test(sourceId) ? 'window' : 'screen');
      const targetBounds = sourceObj && sourceObj.physicalBounds ? sourceObj.physicalBounds : null;
      try {
        const res = await api('/api/extscreen/web/start', 'POST', {
          slot: _webExtModalSlot,
          sourceId,
          sourceName,
          sourceKind,
          targetBounds,
          width: w || 1920,
          height: h || 1080,
          fps,
          bitrate,
          allowTouch,
        });
        state.features.extScreen = res.extScreen;
        if (window.vivoExt && typeof window.vivoExt.startBackgroundCapture === 'function') {
          await window.vivoExt.startBackgroundCapture({
            slot: _webExtModalSlot,
            sourceId,
            sourceName,
            width: w || 1920,
            height: h || 1080,
            fps,
            bitrate,
          });
        } else {
          await startWebExtCapture(_webExtModalSlot, { sourceId, sourceName, width: w || 1920, height: h || 1080, fps });
        }
        renderFeatureButtons();
        syncWebExtModalUi();
        showToast('ADB 扩展屏已启动，手机/平板正在自动打开接收端', '', null, 'success');
      } catch (err) {
        showToast(`启动 ADB 扩展屏失败: ${err.message}`);
      }
    }

    async function reopenWebExtOnDevice() {
      try {
        const res = await api('/api/extscreen/web/reopen', 'POST', { slot: _webExtModalSlot });
        if (res && res.extScreen) state.features.extScreen = res.extScreen;
        syncWebExtModalUi();
        showToast(res && res.ok ? '已在设备上重新打开扩展屏接收页' : ((res && res.error) || '重新打开失败'), '', null, res && res.ok ? 'success' : 'error');
      } catch (err) {
        showToast(`重新打开失败: ${err.message}`, '', null, 'error');
      }
    }

    async function stopWebExtFromModal() {
      await stopExtScreen(_webExtModalSlot);
      syncWebExtModalUi();
    }

    async function stopExtScreen(slot = 'all') {
      stopWebExtCapture(slot);
      try {
        const res = await api('/api/extscreen/stop', 'POST', { slot });
        state.features.extScreen = res.extScreen;
        renderFeatureButtons();
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'EXTSCR', message: err.message });
        showErrorToast('关闭扩展屏失败', err);
      }
    }

    async function startComboMirrorAndExt() {
      const list = getVisibleDeviceSlots();
      const phone = list.find((d) => !isPadSlot(d.slot) && (d.status === 'connected' || findAdbForSlot(d.slot)));
      const pad = list.find((d) => isPadSlot(d.slot) && d.status === 'connected');
      if (phone) await startMirror(phone.slot, 'auto');
      if (pad) await startExtScreen(pad.slot);
    }

    async function startComboPadMirrorAndPhoneExt() {
      const list = getVisibleDeviceSlots();
      const pad = list.find((d) => isPadSlot(d.slot) && (d.status === 'connected' || findAdbForSlot(d.slot)));
      const phone = list.find((d) => !isPadSlot(d.slot) && d.status === 'connected');
      if (pad) await startMirror(pad.slot, 'auto');
      if (phone) await startExtScreen(phone.slot);
    }

    async function stopAllFeatures() {
      await stopMirror('all');
      await stopExtScreen('all');
      await stopKeyMouse('all');
    }

    function renderFmControls(isConnected) {
      for (const id of ['btnFmAuth', 'btnFmRefresh', 'btnFmRoot', 'btnFmUp', 'btnFmGo', 'fmSortSelect', 'btnFmMkdir', 'btnFmBatchZip', 'btnFmSavePc', 'btnFmUpload', 'btnFmSearch']) {
        const el = document.getElementById(id);
        if (el) el.disabled = !isConnected;
      }
    }

    function getActiveInnerRoot() {
      const raw = (state.connection && state.connection.deviceInfo && state.connection.deviceInfo.innerRoot) || '/storage/emulated/0';
      return String(raw).trim().replace(/\/+$/, '') || '/storage/emulated/0';
    }

    function onFmSortChange() {
      const sel = document.getElementById('fmSortSelect');
      const val = sel ? String(sel.value || '5') : '5';
      state.fm.sortCondition = val;
      state.fm.lastSignature = '';
      localStorage.setItem('vivo_fm_sort', val);
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      const conn = state.connections && state.connections[slot];
      if (conn && conn.status === 'connected') {
        loadFmFiles({ silent: false }).catch(() => {});
      }
    }

    function switchFmTab(btn) {
      document.querySelectorAll('#page-files .fm-tab').forEach((el) => el.classList.remove('active'));
      btn.classList.add('active');
      state.fm.type = btn.getAttribute('data-type') || 'REQUEST_POSTS_FILELIST';
      state.fm.lastSignature = '';
      if (state.fm.type === 'REQUEST_POSTS_FILELIST') {
        document.getElementById('fmPathInput').value = state.fm.path || '/';
      }
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      const conn = state.connections && state.connections[slot];
      if (conn && conn.status === 'connected') {
        loadFmFiles({ silent: false }).catch(() => {});
      }
    }

    async function requestFmAuth() {
      try {
        await api('/api/fm/auth', 'POST', {});
        appendLog({ time: new Date().toISOString(), level: 'info', tag: 'FM', message: '已发送文件管理权限请求' });
        await loadFmFiles({ silent: false });
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'FM', message: err.message });
        showErrorToast('申请文件管理权限失败', err);
      }
    }

    function sortFmDisplayItems(items) {
      const list = Array.isArray(items) ? [...items] : [];
      const sortCond = String(state.fm.sortCondition || '5');
      const isFolderView = state.fm.type === 'REQUEST_POSTS_FILELIST';
      const getName = (it) => String(it.fileName || it.name || (it.savePath ? it.savePath.split('/').pop() : '') || '');
      const getTime = (it) => Number(it.date || it.modifyTime || it.modifiedTime || 0) || 0;
      const getSize = (it) => Number(it.fileSize || it.size || 0) || 0;
      const isDirFn = (it) => Boolean(it.isDirectory || it.isDir || it.fileType === 1 || it.type === 'dir');

      list.sort((a, b) => {
        if (isFolderView) {
          const da = isDirFn(a);
          const db = isDirFn(b);
          if (da !== db) return da ? -1 : 1;
        }
        if (sortCond === '0') {
          return getName(a).localeCompare(getName(b), 'zh-CN');
        }
        if (sortCond === '1') {
          return getName(b).localeCompare(getName(a), 'zh-CN');
        }
        if (sortCond === '7') {
          const ds = getSize(b) - getSize(a);
          if (ds !== 0) return ds;
          return getName(a).localeCompare(getName(b), 'zh-CN');
        }
        // '5' 最新修改优先
        const dt = getTime(b) - getTime(a);
        if (dt !== 0) return dt;
        return getName(a).localeCompare(getName(b), 'zh-CN');
      });
      return list;
    }

    function buildFmItemsSignature(items) {
      const parts = items.map((it) => {
        const key = it.savePath || it.path || it.fileName || it.name || '';
        const sz = it.fileSize || it.size || 0;
        const mt = it.date || it.modifyTime || it.modifiedTime || 0;
        return `${key}|${sz}|${mt}`;
      });
      return `${state.fm.type}::${state.fm.path}::${state.fm.sortCondition}::${state.fm.listSource || 'mediastore'}::${parts.length}::${parts.join(';')}`;
    }

    function renderFmItems(items, { silent = false } = {}) {
      const sorted = sortFmDisplayItems(items || []);
      const sig = buildFmItemsSignature(sorted);
      state.fm.items = sorted;
      const tbody = document.getElementById('fmListBody');
      if (!tbody) return false;
      if (silent && state.fm.lastSignature && sig === state.fm.lastSignature) {
        return false;
      }
      state.fm.lastSignature = sig;

      const selAll = document.getElementById('fmSelectAll');
      if (selAll) selAll.checked = false;

      if (!sorted.length) {
        let emptyText = '当前目录为空（若首次访问请先点击「请求权限」并在手机端允许）';
        if (state.fm.type === 'REQUEST_POSTS_FILELIST') {
          emptyText = state.fm.listSource === 'adb'
            ? '当前目录为空'
            : '当前目录在手机媒体库索引中为空（vivo 10380 协议仅查询 Android MediaStore，第三方应用新建文件、.apk/.apks 或含 .nomedia 的目录需在「连接中心」为当前设备连接有线/无线 ADB 以启用实时文件系统读取；若首次访问请先点击「请求权限」）';
        }
        tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--muted); padding:20px;">${emptyText}</td></tr>`;
        return true;
      }
      tbody.innerHTML = sorted.map((item, idx) => {
        const isDir = Boolean(item.isDirectory || item.isDir || item.fileType === 1 || item.type === 'dir');
        const name = item.fileName || item.name || (item.savePath ? item.savePath.split('/').pop() : '未知');
        const sizeText = isDir ? '-' : formatBytes(item.fileSize || item.size || 0);
        const mtime = item.date || item.modifyTime || item.modifiedTime;
        const timeText = mtime ? new Date(Number(mtime) || mtime).toLocaleString() : '-';
        const actionHtml = isDir
          ? `<button class="sm" onclick="fmOpenByIdx(${idx})">进入</button><button class="sm" onclick="fmDownloadZipByIdx(${idx})">打包下载</button>`
          : `<button class="sm" onclick="fmOpenNativeByIdx(${idx})">打开</button><button class="sm primary" onclick="fmDownloadByIdx(${idx})">下载</button>`;
        return `
          <tr draggable="true" onmousedown="prefetchFmDragIdx(${idx})" ondragstart="onFmRowDragStart(event, ${idx})" style="cursor:grab;">
            <td class="fm-check-col"><input type="checkbox" class="fm-row-check" data-idx="${idx}" /></td>
            <td>${isDir ? '📁' : '📄'} ${escapeHtml(name)}</td>
            <td>${escapeHtml(sizeText)}</td>
            <td>${escapeHtml(timeText)}</td>
            <td class="fm-actions-col"><div class="row fm-actions-row">
              ${actionHtml}
              <button class="sm" onclick="fmRenameByIdx(${idx})">重命名</button>
              <button class="sm danger" onclick="fmDeleteByIdx(${idx})">删除</button>
            </div></td>
          </tr>
        `;
      }).join('');
      return true;
    }

    function fmToggleSelectAll(checked) {
      document.querySelectorAll('.fm-row-check').forEach((el) => {
        el.checked = Boolean(checked);
      });
    }

    function getSelectedFmPaths() {
      const paths = [];
      document.querySelectorAll('.fm-row-check:checked').forEach((el) => {
        const idx = Number(el.getAttribute('data-idx'));
        const full = getFmItemFullPath((state.fm.items || [])[idx]);
        if (full) paths.push(full);
      });
      return paths;
    }

    async function fmDownloadZipPaths(paths, zipName = '') {
      if (!paths || !paths.length) {
        showToast('请先勾选要下载的文件或文件夹');
        return;
      }
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      const fmItems = paths.map((p) => {
        const hit = (state.fm.items || []).find((x) => getFmItemFullPath(x) === p);
        return { name: (hit && (hit.fileName || hit.name)) || p.split('/').pop() || '文件', size: Number(hit && (hit.fileSize || hit.size)) || 0 };
      });
      if (!(await confirmLargeFileTransfer({ direction: 'receive', targetLabel: slotName(slot), items: fmItems }))) return;
      try {
        showToast(`正在打包下载 (${paths.length} 项)...`, '', null, 'success', 3000);
        const res = await fetch('/api/fm/download-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slot, paths, zipName: zipName || `vivo-files-${Date.now()}.zip` }),
        });
        if (!res.ok) {
          let errMsg = `HTTP ${res.status}`;
          try { const j = await res.json(); if (j && j.error) errMsg = j.error; } catch (_) {}
          throw new Error(errMsg);
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = zipName || `vivo-files-${Date.now()}.zip`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch (err) {
        showToast(`打包下载失败: ${err.message}`);
      }
    }

    function fmDownloadZipByIdx(idx) {
      const item = (state.fm.items || [])[idx];
      const fullPath = getFmItemFullPath(item);
      if (!fullPath) return;
      const name = (item && (item.fileName || item.name)) || 'folder';
      fmDownloadZipPaths([fullPath], `${name}.zip`);
    }

    function fmBatchDownloadZip() {
      return fmDownloadZipPaths(getSelectedFmPaths());
    }

    async function fmBatchSaveToPc() {
      const paths = getSelectedFmPaths();
      if (!paths.length) {
        showToast('请先勾选要保存到电脑的文件或文件夹');
        return;
      }
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      const fmItems = paths.map((p) => {
        const hit = (state.fm.items || []).find((x) => getFmItemFullPath(x) === p);
        return { name: (hit && (hit.fileName || hit.name)) || p.split('/').pop() || '文件', size: Number(hit && (hit.fileSize || hit.size)) || 0 };
      });
      if (!(await confirmLargeFileTransfer({ direction: 'receive', targetLabel: slotName(slot), items: fmItems }))) return;
      try {
        const res = await api('/api/fm/save-to-pc', 'POST', { slot, paths });
        showToast(`已保存 ${res.savedPaths ? res.savedPaths.length : paths.length} 项到 ${res.saveDir}`, '', null, 'success');
      } catch (err) {
        showToast(`保存失败: ${err.message}`);
      }
    }

    let _appInputModalResolver = null;

    function resolveAppInputModal(value) {
      const modal = document.getElementById('appInputModal');
      if (modal) modal.classList.remove('open');
      const r = _appInputModalResolver;
      _appInputModalResolver = null;
      if (typeof r === 'function') r(value === null || value === undefined ? null : String(value));
    }

    function showInputModal({ title = '请输入', hint = '', placeholder = '', defaultValue = '', confirmText = '确定', selectStem = false } = {}) {
      if (_appInputModalResolver) resolveAppInputModal(null);
      return new Promise((resolve) => {
        const modal = document.getElementById('appInputModal');
        const titleEl = document.getElementById('appInputModalTitle');
        const hintEl = document.getElementById('appInputModalHint');
        const field = document.getElementById('appInputModalField');
        const confirmBtn = document.getElementById('appInputModalConfirmBtn');
        if (!modal || !field) {
          resolve(null);
          return;
        }
        _appInputModalResolver = resolve;
        if (titleEl) titleEl.textContent = title;
        if (hintEl) {
          hintEl.textContent = hint || '';
          hintEl.style.display = hint ? '' : 'none';
        }
        if (confirmBtn) confirmBtn.textContent = confirmText || '确定';
        field.placeholder = placeholder || '';
        field.value = defaultValue || '';
        modal.classList.add('open');
        requestAnimationFrame(() => {
          field.focus();
          const val = field.value;
          const dotIdx = selectStem ? val.lastIndexOf('.') : -1;
          if (dotIdx > 0) {
            try { field.setSelectionRange(0, dotIdx); } catch (_) { field.select(); }
          } else {
            field.select();
          }
        });
      });
    }

    async function fmRenameByIdx(idx) {
      const item = (state.fm.items || [])[idx];
      const fullPath = getFmItemFullPath(item);
      if (!fullPath) return;
      const isDir = Boolean(item && (item.isDirectory || item.isDir || item.fileType === 1 || item.type === 'dir'));
      const oldName = (item && (item.fileName || item.name)) || '';
      const newName = await showInputModal({
        title: isDir ? '重命名文件夹' : '重命名文件',
        defaultValue: oldName,
        placeholder: '输入新名称',
        confirmText: '重命名',
        selectStem: !isDir,
      });
      if (!newName || !newName.trim() || newName.trim() === oldName) return;
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      try {
        await api('/api/fm/rename', 'POST', { slot, oldPath: fullPath, newName: newName.trim() });
        showToast(`已重命名为「${newName.trim()}」`, '', null, 'success');
        scheduleFmMutationRefresh({ slot, expectedNames: [newName.trim()] });
      } catch (err) {
        showToast(`重命名失败: ${err.message}`);
      }
    }

    function getFmItemFullPath(item) {
      if (!item) return '';
      if (item.savePath || item.path) return item.savePath || item.path;
      const name = item.fileName || item.name || '';
      const base = (state.fm.path || '/').replace(/\/$/, '');
      return `${base}/${name}`;
    }

    function fmOpenByIdx(idx) {
      const fullPath = getFmItemFullPath((state.fm.items || [])[idx]);
      if (fullPath) fmOpenDir(fullPath);
    }

    function fmDownloadByIdx(idx) {
      const item = (state.fm.items || [])[idx];
      if (!item) return;
      const fullPath = getFmItemFullPath(item);
      const name = item.fileName || item.name || (fullPath ? fullPath.split('/').pop() : 'download.bin');
      fmDownload(fullPath, name, item.fileSize || item.size || 0);
    }

    async function openRemoteFileNative(slot, filePath, displayName = '') {
      if (!filePath) return;
      try {
        showToast(`正在打开「${displayName || filePath.split('/').pop()}」…`, '', null, 'info', 2000);
        const res = await api('/api/fm/open-native', 'POST', { slot, path: filePath });
        if (res.mode === 'vdfs') {
          showToast('VDFS 虚拟磁盘打开（支持保存回手机）', '', null, 'success');
        } else if (res.mode === 'webdav') {
          showToast(`虚拟盘 ${res.driveLetter ? res.driveLetter + '\\' : ''} 打开（支持保存回手机）`, '', null, 'success');
        } else {
          showToast('已用本机默认程序打开（挂载虚拟磁盘后可原地保存回手机）', '', null, 'info');
        }
      } catch (err) {
        showErrorToast(`打开文件失败: ${err.message}`);
      }
    }

    function fmOpenNativeByIdx(idx) {
      const item = (state.fm.items || [])[idx];
      if (!item) return;
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      const fullPath = getFmItemFullPath(item);
      const name = item.fileName || item.name || (fullPath ? fullPath.split('/').pop() : '');
      openRemoteFileNative(slot, fullPath, name);
    }

    function fmDeleteByIdx(idx) {
      const fullPath = getFmItemFullPath((state.fm.items || [])[idx]);
      if (fullPath) fmDelete(fullPath);
    }

    function checkFmExpectedState(items, expectedNames, expectAbsent) {
      const list = Array.isArray(items) ? items : [];
      if (Array.isArray(expectedNames) && expectedNames.length > 0) {
        const names = list.map((it) => String(it.fileName || it.name || (it.savePath ? it.savePath.split('/').pop() : '') || '').toLowerCase());
        const allPresent = expectedNames.every((raw) => {
          const want = String(raw || '').trim().toLowerCase();
          if (!want) return true;
          const dot = want.lastIndexOf('.');
          const stem = dot > 0 ? want.slice(0, dot) : want;
          const ext = dot > 0 ? want.slice(dot) : '';
          return names.some((n) => n === want || (n.startsWith(`${stem} (`) && n.endsWith(ext)));
        });
        if (!allPresent) return false;
      }
      if (Array.isArray(expectAbsent) && expectAbsent.length > 0) {
        const paths = new Set(list.map((it) => String(getFmItemFullPath(it) || '').toLowerCase()));
        const noneLeft = expectAbsent.every((p) => !paths.has(String(p || '').toLowerCase()));
        if (!noneLeft) return false;
      }
      return Boolean((expectedNames && expectedNames.length) || (expectAbsent && expectAbsent.length));
    }

    let _fmMutationTimers = [];
    let _fmEventTimers = [];

    function clearFmPendingTimers(which = 'all') {
      if (which === 'all' || which === 'mutation') {
        for (const t of _fmMutationTimers) clearTimeout(t);
        _fmMutationTimers = [];
      }
      if (which === 'all' || which === 'event') {
        for (const t of _fmEventTimers) clearTimeout(t);
        _fmEventTimers = [];
      }
    }

    function scheduleFmMutationRefresh({ slot, expectedNames = null, expectAbsent = null } = {}) {
      clearFmPendingTimers('mutation');
      const delays = [450, 1200, 2600];
      let settled = false;
      delays.forEach((ms) => {
        const timer = setTimeout(async () => {
          if (settled) return;
          const curSlot = (state.connections && state.connections.activeSlot) || 'phone';
          const conn = state.connections && state.connections[curSlot];
          if (slot && curSlot !== slot) return;
          if (!conn || conn.status !== 'connected') return;
          if (currentPage !== 'files') {
            state.fm.dirty = true;
            return;
          }
          const r = await loadFmFiles({ silent: true, expectedNames, expectAbsent });
          if (r && r.ok && r.matchedExpected) {
            settled = true;
            clearFmPendingTimers('mutation');
          }
        }, ms);
        _fmMutationTimers.push(timer);
      });
    }

    function scheduleFmEventRefresh() {
      clearFmPendingTimers('event');
      const runSilent = () => {
        const activeSlot = (state.connections && state.connections.activeSlot) || 'phone';
        const conn = state.connections && state.connections[activeSlot];
        if (!conn || conn.status !== 'connected' || currentPage !== 'files') return;
        const searchVal = (document.getElementById('fmSearchInput')?.value || '').trim();
        if (searchVal) return;
        loadFmFiles({ silent: true }).catch(() => {});
      };
      _fmEventTimers.push(setTimeout(runSilent, 350));
      _fmEventTimers.push(setTimeout(runSilent, 1400));
    }

    async function loadFmFiles({ silent = false, expectedNames = null, expectAbsent = null, forceRefresh = false } = {}) {
      const pathVal = document.getElementById('fmPathInput').value.trim() || '/';
      state.fm.path = pathVal;
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      const conn = state.connections && state.connections[slot];
      const hasCloud = typeof getCloudPeerForSlot === 'function' && Boolean(getCloudPeerForSlot(slot));
      if ((!conn || conn.status !== 'connected') && !hasCloud) {
        return { ok: false, disconnected: true };
      }
      const seq = ++state.fm.loadSeq;
      state.fm._searchSeq = (state.fm._searchSeq || 0) + 1;
      state.fm.loading = true;
      const refBtn = document.getElementById('btnFmRefresh');
      if (!silent && refBtn) {
        refBtn.disabled = true;
        refBtn.textContent = '刷新中...';
      }
      const reqBody = {
        slot,
        type: state.fm.type,
        pageIndex: 0,
        pageNumber: 500,
        sortCondition: Number(state.fm.sortCondition || 5),
        forceRefresh: Boolean(forceRefresh),
      };
      if (state.fm.type === 'REQUEST_POSTS_FILELIST') {
        reqBody.path = pathVal;
      }
      try {
        const res = await api('/api/fm/list', 'POST', reqBody);
        if (seq !== state.fm.loadSeq) {
          return { ok: false, stale: true };
        }
        if (state.fm.type === 'REQUEST_POSTS_FILELIST' && res.resolvedPath) {
          state.fm.path = res.resolvedPath;
          document.getElementById('fmPathInput').value = res.resolvedPath;
        }
        state.fm.listSource = res.listSource || 'mediastore';
        state.fm.adbBound = Boolean(res.adbBound);
        const items = res.items || [];
        const changed = renderFmItems(items, { silent });
        state.fm.lastRefreshAt = Date.now();
        state.fm.dirty = false;
        const hint = document.getElementById('fmLastRefreshHint');
        if (hint) {
          const tStr = new Date(state.fm.lastRefreshAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
          const srcSuffix = state.fm.type === 'REQUEST_POSTS_FILELIST'
            ? (state.fm.listSource === 'adb' ? ' · ADB实时目录' : ' · 媒体库索引')
            : '';
          hint.textContent = `已同步 ${tStr} (${items.length})${srcSuffix}`;
        }
        const matchedExpected = checkFmExpectedState(items, expectedNames, expectAbsent);
        return { ok: true, items, changed, matchedExpected };
      } catch (err) {
        if (!silent) {
          appendLog({ time: new Date().toISOString(), level: 'error', tag: 'FM', message: err.message });
          showErrorToast('加载文件列表失败', err);
        }
        return { ok: false, error: err.message };
      } finally {
        if (seq === state.fm.loadSeq) {
          state.fm.loading = false;
        }
        if (!silent && refBtn) {
          const curSlot = (state.connections && state.connections.activeSlot) || 'phone';
          const curConn = state.connections && state.connections[curSlot];
          const curCloud = typeof getCloudPeerForSlot === 'function' && Boolean(getCloudPeerForSlot(curSlot));
          refBtn.disabled = !(curConn && curConn.status === 'connected') && !curCloud;
          refBtn.textContent = '刷新';
        }
      }
    }

    function fmOpenDir(dirPath) {
      document.querySelectorAll('#page-files .fm-tab').forEach((el) => el.classList.remove('active'));
      const fileTab = document.querySelector('#page-files .fm-tab[data-type="REQUEST_POSTS_FILELIST"]');
      if (fileTab) fileTab.classList.add('active');
      state.fm.type = 'REQUEST_POSTS_FILELIST';
      state.fm.lastSignature = '';
      document.getElementById('fmPathInput').value = dirPath;
      loadFmFiles({ silent: false }).catch(() => {});
    }

    function fmGoUp() {
      const cur = (document.getElementById('fmPathInput').value.trim() || '/').replace(/\/+$/, '');
      const innerRoot = getActiveInnerRoot();
      if (!cur || cur === '/' || cur === innerRoot || innerRoot.startsWith(cur + '/')) {
        fmOpenDir('/');
        return;
      }
      const idx = cur.lastIndexOf('/');
      let parent = idx <= 0 ? '/' : cur.slice(0, idx);
      if (parent === innerRoot || innerRoot.startsWith(parent + '/')) {
        parent = '/';
      }
      fmOpenDir(parent);
    }

    async function fmSearch() {
      const key = document.getElementById('fmSearchInput').value.trim();
      if (!key) {
        state.fm.lastSignature = '';
        return loadFmFiles({ silent: false });
      }
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      const searchSeq = (state.fm._searchSeq || 0) + 1;
      state.fm._searchSeq = searchSeq;
      try {
        const res = await api(`/api/fm/search?slot=${encodeURIComponent(slot)}&key=${encodeURIComponent(key)}`);
        if (state.fm._searchSeq !== searchSeq) return;
        state.fm.lastSignature = '';
        renderFmItems(res.items || [], { silent: false });
        const hint = document.getElementById('fmLastRefreshHint');
        if (hint) hint.textContent = `搜索结果 (${(res.items || []).length})`;
      } catch (err) {
        if (state.fm._searchSeq !== searchSeq) return;
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'FM', message: err.message });
        showErrorToast('搜索文件失败', err);
      }
    }

    async function fmMkdir() {
      const name = await showInputModal({
        title: '新建文件夹',
        placeholder: '请输入文件夹名称',
        confirmText: '创建',
      });
      if (!name || !name.trim()) return;
      const folderName = name.trim();
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      let base = (document.getElementById('fmPathInput').value.trim() || '/').replace(/\/+$/, '');
      if (!base || base === '/') {
        base = getActiveInnerRoot();
      }
      const target = `${base}/${folderName}`.replace(/^\/\//, '/');
      try {
        await api('/api/fm/mkdir', 'POST', { slot, path: target });
        scheduleFmMutationRefresh({ slot, expectedNames: [folderName] });
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'FM', message: err.message });
        showErrorToast('新建文件夹失败', err);
      }
    }

    async function fmDownload(filePath, fileName = '', fileSize = 0) {
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      const name = fileName || String(filePath || 'download.bin').split('/').pop() || 'download.bin';
      const sizeNum = Number(fileSize) || 0;
      if (!(await confirmLargeFileTransfer({ direction: 'receive', targetLabel: slotName(slot), items: [{ name, size: sizeNum }] }))) {
        return;
      }
      const url = `/api/fm/download?slot=${encodeURIComponent(slot)}&path=${encodeURIComponent(filePath)}`;
      if (sizeNum > 256 * 1024 * 1024) {
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        showToast(`已开始流式下载「${name}」（${formatBytes(sizeNum)}）`, '', null, 'success', 5000);
        return;
      }
      const taskId = `dl_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
      const startedAt = Date.now();
      upsertTransferTask({
        id: taskId,
        direction: 'receive',
        slot,
        deviceName: slotName(slot),
        fileName: name,
        fileCount: 1,
        sentBytes: 0,
        totalBytes: Number(fileSize) || 0,
        percent: 0,
        speedBps: 0,
        status: 'downloading',
      });
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const total = Number(res.headers.get('content-length')) || Number(fileSize) || 0;
        const chunks = [];
        let received = 0;
        let lastEmit = 0;
        if (res.body && res.body.getReader) {
          const reader = res.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              chunks.push(value);
              received += value.length;
              const now = Date.now();
              if (now - lastEmit >= 80) {
                lastEmit = now;
                const elapsed = Math.max(0.1, (now - startedAt) / 1000);
                upsertTransferTask({
                  id: taskId,
                  sentBytes: received,
                  totalBytes: total || received,
                  percent: total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 50,
                  speedBps: Math.round(received / elapsed),
                  status: 'downloading',
                });
              }
            }
          }
        } else {
          const ab = await res.arrayBuffer();
          chunks.push(new Uint8Array(ab));
          received = ab.byteLength;
        }
        const blob = new Blob(chunks);
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
        const elapsed = Math.max(0.1, (Date.now() - startedAt) / 1000);
        upsertTransferTask({
          id: taskId,
          sentBytes: received,
          totalBytes: total || received,
          percent: 100,
          speedBps: Math.round(received / elapsed),
          status: 'completed',
        });
      } catch (err) {
        upsertTransferTask({ id: taskId, status: 'error', error: err.message });
        showToast(`下载失败: ${err.message}`);
      }
    }

    async function fmDelete(filePath) {
      if (!confirm(`确认删除手机端文件？\n${filePath}`)) return;
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      try {
        await api('/api/fm/delete', 'POST', { slot, paths: [filePath] });
        scheduleFmMutationRefresh({ slot, expectAbsent: [filePath] });
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'FM', message: err.message });
        showErrorToast('删除文件失败', err);
      }
    }

    function triggerFmUpload() {
      document.getElementById('fmFileInput').click();
    }

    async function handleFmFileSelected(input) {
      const files = Array.from((input && input.files) || []);
      if (!files.length) return;
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      if (!(await confirmLargeFileTransfer({ direction: 'send', targetLabel: slotName(slot), items: files.map((f) => ({ name: f.name, size: f.size || 0 })) }))) {
        input.value = '';
        return;
      }
      const targetDir = state.fm.type === 'REQUEST_POSTS_FILELIST'
        ? (document.getElementById('fmPathInput').value.trim() || '/')
        : '/Download/vivo办公套件';
      const btn = document.getElementById('btnFmUpload');
      btn.disabled = true;
      btn.textContent = '上传中...';
      const uploadedNames = [];
      try {
        const localPaths = [];
        if (window.vivoFiles && typeof window.vivoFiles.getPathForFile === 'function') {
          for (const f of files) {
            const p = window.vivoFiles.getPathForFile(f);
            if (p) localPaths.push(p);
          }
        }
        if (localPaths.length === files.length && localPaths.length > 0) {
          const data = await api('/api/fm/drop-send', 'POST', { slot, targetDir, paths: localPaths });
          uploadedNames.push(...files.map((f) => f.name));
          appendLog({ time: new Date().toISOString(), level: 'info', tag: 'FM', message: `文件上传成功: ${uploadedNames.join(', ')} -> ${data.targetDir || targetDir}` });
        } else {
          for (const file of files) {
            const res = await fetch(`/api/fm/upload?slot=${encodeURIComponent(slot)}&targetDir=${encodeURIComponent(targetDir)}&fileName=${encodeURIComponent(file.name)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: file,
            });
            const data = await res.json();
            if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
            uploadedNames.push(file.name);
            appendLog({ time: new Date().toISOString(), level: 'info', tag: 'FM', message: `文件上传成功: ${file.name} -> ${data.targetDir || targetDir}` });
          }
        }
        const matchHere = state.fm.type !== 'REQUEST_POSTS_FILELIST' || String(targetDir).replace(/\/+$/, '') === String(state.fm.path || '/').replace(/\/+$/, '');
        scheduleFmMutationRefresh({ slot, expectedNames: matchHere ? uploadedNames : null });
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'FM', message: `上传失败: ${err.message}` });
        showErrorToast('文件上传失败', err);
      } finally {
        input.value = '';
        btn.disabled = false;
        btn.textContent = '上传文件';
      }
    }

    async function boot() {
      const urlParams = new URLSearchParams(window.location.search || '');
      const isNoteWindow = urlParams.get('mode') === 'note-window';
      const noteWindowGuid = urlParams.get('guid') || '';
      if (isNoteWindow) {
        document.body.classList.add('note-standalone');
        navTo('notes', { immediate: true });
      } else {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => animatePageCards(currentPage));
        } else {
          animatePageCards(currentPage);
        }
      }

      const autoSaved = localStorage.getItem('vivo_auto_connect');
      const autoEnabled = autoSaved === null ? true : autoSaved === '1';
      const autoCheck = document.getElementById('autoConnectCheck');
      if (autoCheck) autoCheck.checked = autoEnabled;

      const savedEng = localStorage.getItem('vivo_mirror_engine');
      const savedQ = localStorage.getItem('vivo_mirror_quality');
      const savedFps = localStorage.getItem('vivo_mirror_fps');
      const savedScreenOff = localStorage.getItem('vivo_mirror_screen_off');
      const eEl = document.getElementById('mirrorEngineSelect');
      const qEl = document.getElementById('mirrorQualitySelect');
      const fEl = document.getElementById('mirrorFpsSelect');
      const sEl = document.getElementById('mirrorScreenOffCheck');
      const fmSortEl = document.getElementById('fmSortSelect');
      if (eEl && savedEng && ['web', 'adb', 'native'].includes(savedEng)) eEl.value = savedEng;
      if (qEl && savedQ !== null) qEl.value = savedQ;
      if (fEl && savedFps !== null) fEl.value = savedFps;
      syncMirrorFpsUi({ notify: false });
      if (sEl && savedScreenOff !== null) sEl.checked = savedScreenOff === '1';
      if (fmSortEl) fmSortEl.value = state.fm.sortCondition || '5';

      initSse();
      try {
        const status = await api('/api/status');
        if (typeof status.canAutoLaunch === 'boolean') state.canAutoLaunch = status.canAutoLaunch;
        if (typeof status.canToggleGpuAcceleration === 'boolean') state.canToggleGpuAcceleration = status.canToggleGpuAcceleration;
        if (typeof status.gpuDisabledAtLaunch === 'boolean') state.gpuDisabledAtLaunch = status.gpuDisabledAtLaunch;
        if (status.appVersion) syncAboutUi({ version: status.appVersion, prefs: status.appPrefs });
        else if (status.appPrefs) applyAppPrefs(status.appPrefs);
        if (status.remotePc) applyRemotePcStatus(status.remotePc);
        document.getElementById('adbPathHint').textContent = `ADB 路径: ${status.adbPath}`;
        if (status.features) state.features = status.features;
        if (status.vdfs) state.vdfs = status.vdfs;
        if (status.drive) state.drive = status.drive;
        else if (status.features && status.features.drive) state.drive = status.features.drive;
        if (status.cloud) state.cloud = status.cloud;
        renderCameraPage();
        renderEarbudsPage();
        if (typeof renderNavStylusList === 'function') renderNavStylusList();
        if (typeof renderCloudCard === 'function') renderCloudCard();
        if (status.componentHealth) renderComponentHealth(status.componentHealth, status.service, status.es);
        renderServiceBadge(status.service, status.es);
        renderAccount(status.account, status.canNativeLogin);
        renderQrStatus(status.qrStatus);
        renderLocalIps(status.localIps);
        renderEsStatus(status.es);
        renderCallbackStatus(status.callbackServer);
        renderEsDevices(status.esDevices);
        state.transfers = status.transfers || [];
        renderTransferDock();
        if (status.relay) applyRelayStatus(status.relay);
        if (status.music && typeof applyMusicState === 'function') applyMusicState(status.music);
        if (status.connections) renderConnections(status.connections);
        else renderConnection(status.connection);
        renderUsbDevices(status.usbDevices);
        renderLanDevices(status.lanDevices);
        renderSavedDevices(status.savedDevices || []);
        refreshUsbDevices();
        loadDataDirConfig().catch(() => {});
        finishStartupSplash();
        if (
          !isNoteWindow &&
          state.appPrefs &&
          state.appPrefs.onboardingCompleted !== true &&
          localStorage.getItem('vivo_onboarding_done') !== '1'
        ) {
          setTimeout(() => {
            openOnboardingTutorial({ isTest: false });
          }, 350);
        }
        if (!isNoteWindow && state.appPrefs && state.appPrefs.autoCheckUpdate !== false) {
          setTimeout(async () => {
            try {
              const upd = await api('/api/app/check-update');
              if (upd && upd.ok && upd.hasUpdate) {
                openAppUpdateModal(upd);
              }
            } catch (_) {}
          }, 1800);
        }

        if (isNoteWindow) {
          await syncNotes(true);
          if (noteWindowGuid) {
            await openNoteDetail(noteWindowGuid, { force: true });
          } else {
            createNewNote({ force: true });
          }
          const ti = document.getElementById('noteTitleInput');
          const syncDocTitle = () => {
            const v = (ti && ti.value ? ti.value.trim() : '');
            document.title = v ? `${v} - 原子笔记` : '原子笔记';
          };
          syncDocTitle();
          if (ti) ti.addEventListener('input', syncDocTitle);
          return;
        }

        if (autoEnabled && status.es && status.es.available) {
          try {
            appendLog({ time: new Date().toISOString(), level: 'info', tag: 'AUTO', message: '正在自动扫描预连接设备...' });
            let devs = [];
            for (let attempt = 0; attempt < 3; attempt++) {
              const scanRes = await api('/api/es/scan-preconnect', 'POST', {});
              devs = scanRes.devices || [];
              if (devs.length > 0 || attempt === 2) break;
              await new Promise((r) => setTimeout(r, 1500));
            }
            renderEsDevices(devs);
            const targets = devs.filter((d) => d.isConnected && !isPreconnectTargetConnected(d));
            const batchRes = await autoConnectPreconnectDevices(targets, { maxRounds: 5, retryDelayMs: 0 });
            const failedNames = batchRes.failedNames || [];
            if (failedNames.length > 0) {
              const summary = `${failedNames.join('、')} 自动连接失败（已轮询尝试 5 轮，请先解锁手机屏幕后重试），请前往连接中心手动连接`;
              appendLog({ time: new Date().toISOString(), level: 'warn', tag: 'AUTO', message: summary });
              showToast(summary, '前往连接中心', () => navTo('connect'), undefined, 12000);
            }
          } catch (autoErr) {
            appendLog({ time: new Date().toISOString(), level: 'warn', tag: 'AUTO', message: `自动预连接跳过: ${autoErr.message}` });
          }
        } else if (!status.es || !status.es.available) {
          const chState = status.componentHealth && status.componentHealth.state;
          if (chState === 'missing_after_uninstall') {
            showToast(
              '检测到缺少核心官方组件（可能已卸载官方套件），请查看首页顶部提示进行同步或改用完整版',
              '查看提示',
              () => navTo('overview'),
              'error',
              11000
            );
          } else if (status.service && status.service.needsElevation && !sessionStorage.getItem('vivo_svc_auto_elev_tried')) {
            sessionStorage.setItem('vivo_svc_auto_elev_tried', '1');
            retryStartVivoService({ auto: true }).catch(() => {});
          } else {
            showToast(
              status.service && status.service.needsElevation
                ? 'vivo 后台服务需要管理员授权启动一次（设为开机自启后不再报错）'
                : 'vivo 后台服务未能自动启动，近场唤醒暂不可用（ADB / 扫码互联仍可正常使用）',
              status.service && status.service.needsElevation ? '授权启动' : '重试启动',
              () => retryStartVivoService(),
              status.service && status.service.needsElevation ? 'warn' : undefined,
              9000
            );
          }
        }
        if (autoEnabled && Array.isArray(status.savedDevices) && status.savedDevices.some((d) => d.autoReconnect !== false && !isVivoSavedDevice(d))) {
          api('/api/devices/auto-reconnect', 'POST', {})
            .then((ar) => {
              if (ar && ar.connections) renderConnections(ar.connections);
              if (ar && Array.isArray(ar.savedDevices)) renderSavedDevices(ar.savedDevices);
              const okCount = Array.isArray(ar && ar.results) ? ar.results.filter((x) => x.ok && !x.alreadyConnected).length : 0;
              if (okCount > 0) {
                showToast(`已自动快捷重连 ${okCount} 台常用设备`, '', null, 'success');
              }
            })
            .catch(() => {});
        }
      } catch (err) {
        finishStartupSplash();
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'BOOT', message: err.message });
        showErrorToast('初始化失败', err);
      }
    }

    function finishStartupSplash(immediate = false) {
      if (window.__vivoSplashDismissed) return;
      const splash = document.getElementById('appSplash');
      if (!splash || splash.classList.contains('is-hidden')) {
        window.__vivoSplashDismissed = true;
        return;
      }
      const elapsed = Date.now() - (Number(window.__vivoSplashStart) || 0);
      const minShowMs = 1080;
      const waitMs = immediate ? 0 : Math.max(0, minShowMs - elapsed);
      const runHide = () => {
        if (window.__vivoSplashDismissed) return;
        window.__vivoSplashDismissed = true;
        if (window.__vivoSplashFallbackTimer) {
          clearTimeout(window.__vivoSplashFallbackTimer);
          window.__vivoSplashFallbackTimer = null;
        }
        if (immediate || isMotionReduced()) {
          splash.classList.add('is-hidden');
          return;
        }
        splash.classList.add('is-leaving');
        setTimeout(() => {
          splash.classList.add('is-hidden');
        }, 400);
      };
      if (waitMs > 0) {
        setTimeout(runHide, waitMs);
      } else {
        runHide();
      }
    }
    window.finishStartupSplash = finishStartupSplash;

    function animateSpringElements(elements, { startDelayMs = 0, stepMs = 55, maxDelayMs = 330, skipReflow = false } = {}) {
      if (!Array.isArray(elements) || !elements.length) return;
      if (isMotionReduced()) {
        return;
      }
      for (const el of elements) {
        el.classList.remove('spring-card-in');
        el.style.animationDelay = '';
        if (el._springCleanTimer) {
          clearTimeout(el._springCleanTimer);
          el._springCleanTimer = null;
        }
        if (el._springAnimEndHandler && typeof el.removeEventListener === 'function') {
          el.removeEventListener('animationend', el._springAnimEndHandler);
          el._springAnimEndHandler = null;
        }
      }
      if (!skipReflow && elements[0] && elements[0].offsetWidth !== undefined) void elements[0].offsetWidth;
      elements.forEach((el, idx) => {
        const delayMs = Math.min(startDelayMs + idx * stepMs, maxDelayMs);
        el.style.animationDelay = `${delayMs}ms`;
        el.classList.add('spring-card-in');
        const cleanup = () => {
          el.classList.remove('spring-card-in');
          el.style.animationDelay = '';
          if (el._springCleanTimer) {
            clearTimeout(el._springCleanTimer);
            el._springCleanTimer = null;
          }
          if (el._springAnimEndHandler && typeof el.removeEventListener === 'function') {
            el.removeEventListener('animationend', el._springAnimEndHandler);
            el._springAnimEndHandler = null;
          }
        };
        const onAnimEnd = (ev) => {
          if (ev && ev.target && ev.target !== el) return;
          if (ev && ev.animationName && ev.animationName !== 'cardSpringUp') return;
          cleanup();
        };
        el._springAnimEndHandler = onAnimEnd;
        if (typeof el.addEventListener === 'function') {
          el.addEventListener('animationend', onAnimEnd);
        }
        el._springCleanTimer = setTimeout(cleanup, delayMs + 760);
      });
    }

    function collectPageAnimBoxes(pageEl) {
      const selector = '.hero, .drop-zone, .card, .settings-cat-card, .notes-col, .player-bar, .relay-banner.on, .cam-alert.show, #relayActiveCallsBox > *';
      const candidates = Array.from(pageEl.querySelectorAll(selector));
      return candidates.filter((el) => {
        if (!el || !el.classList || !el.style) return false;
        if (el.style.display === 'none') return false;
        if (typeof el.closest === 'function') {
          const hiddenParent = el.closest('[style*="display:none"], [style*="display: none"], .settings-view-hidden');
          if (hiddenParent && pageEl.contains(hiddenParent)) return false;
          const outer = el.parentElement && el.parentElement.closest ? el.parentElement.closest(selector) : null;
          if (outer && pageEl.contains(outer)) return false;
        }
        if (el.hasAttribute && (el.hasAttribute('data-settings-cat') || el.hasAttribute('data-extras-cat')) && !el.classList.contains('cat-active')) {
          return false;
        }
        return true;
      });
    }

    function clearPageExitClasses(pageEl) {
      if (!pageEl || !pageEl.classList) return;
      pageEl.classList.remove('page-leaving');
      if (typeof pageEl.querySelectorAll === 'function') {
        pageEl.querySelectorAll('.spring-card-out, .topbar-fade-out').forEach((el) => {
          el.classList.remove('spring-card-out', 'topbar-fade-out');
          el.style.animationDelay = '';
        });
      }
    }

    function animatePageExit(pageEl) {
      if (!pageEl || !pageEl.classList) return 0;
      pageEl.classList.add('page-leaving');
      const topbar = pageEl.querySelector ? pageEl.querySelector('.topbar') : null;
      if (topbar && topbar.classList) {
        topbar.classList.remove('topbar-fade-in');
        if (topbar._topbarCleanTimer) {
          clearTimeout(topbar._topbarCleanTimer);
          topbar._topbarCleanTimer = null;
        }
        topbar.classList.add('topbar-fade-out');
      }
      const boxes = pageEl.querySelectorAll ? collectPageAnimBoxes(pageEl) : [];
      boxes.forEach((el, idx) => {
        el.classList.remove('spring-card-in');
        if (el._springCleanTimer) {
          clearTimeout(el._springCleanTimer);
          el._springCleanTimer = null;
        }
        el.style.animationDelay = `${Math.min(idx * 16, 48)}ms`;
        el.classList.add('spring-card-out');
      });
      return boxes.length ? 155 : 130;
    }

    function animatePageCards(page, { preAttach = false } = {}) {
      const pageEl = document.getElementById(`page-${page}`);
      if (!pageEl || typeof pageEl.querySelectorAll !== 'function') return;
      clearPageExitClasses(pageEl);
      if (isMotionReduced()) {
        return;
      }
      const topbar = pageEl.querySelector('.topbar');
      if (topbar && topbar.classList) {
        topbar.classList.remove('topbar-fade-in');
        if (topbar._topbarCleanTimer) {
          clearTimeout(topbar._topbarCleanTimer);
          topbar._topbarCleanTimer = null;
        }
        if (!preAttach) void topbar.offsetWidth;
        topbar.classList.add('topbar-fade-in');
        topbar._topbarCleanTimer = setTimeout(() => {
          topbar.classList.remove('topbar-fade-in');
          topbar._topbarCleanTimer = null;
        }, 340);
      }
      const boxes = collectPageAnimBoxes(pageEl);
      if (!boxes.length) return;
      animateSpringElements(boxes, { skipReflow: preAttach });
    }

    var _navTransitionTimer = null;
    var _navTransitionSeq = 0;

