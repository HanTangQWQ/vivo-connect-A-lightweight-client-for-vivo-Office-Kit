    /* ===== 任务接力页面与浏览器模式降级浮窗 ===== */
    function applyRelayStatus(st) {
      if (!st || typeof st !== 'object') return;
      if (st.config) state.relay.config = st.config;
      state.relay.activeCalls = st.activeCalls || {};
      state.relay.history = Array.isArray(st.history) ? st.history : [];
      state.relay.verifyCodes = Array.isArray(st.verifyCodes) ? st.verifyCodes : [];
      state.relay.seenApps = Array.isArray(st.seenApps) ? st.seenApps : (state.relay.seenApps || []);
      if (st.dndActive !== undefined) state.relay.dndActive = Boolean(st.dndActive);
      renderRelayPage();
      renderBrowserRelayDock();
    }

    async function loadRelayStatus() {
      const st = await api('/api/relay/status');
      applyRelayStatus(st);
    }

    async function updateRelayConfig(patch) {
      try {
        const res = await api('/api/relay/config', 'POST', patch);
        if (res && res.config) state.relay.config = res.config;
        renderRelayPage();
        showToast('任务接力配置已更新', '', null, 'success');
      } catch (err) {
        showToast(`更新接力配置失败: ${err.message}`);
        renderRelayPage();
      }
    }

    async function clearRelayHistory() {
      try {
        const st = await api('/api/relay/history/clear', 'POST', {});
        applyRelayStatus(st);
      } catch (err) {
        showToast(`清空历史失败: ${err.message}`);
      }
    }

    async function deleteRelayHistoryItem(id) {
      try {
        const st = await api('/api/relay/history/delete', 'POST', { id });
        applyRelayStatus(st);
      } catch (err) {
        showToast(`删除记录失败: ${err.message}`);
      }
    }

    async function toggleRelayDevice(slot, enabled) {
      try {
        const res = await api('/api/relay/device-toggle', 'POST', { slot, enabled });
        if (res && res.config) state.relay.config = res.config;
        renderRelayDeviceSwitches();
      } catch (err) {
        showToast(`切换设备接力失败: ${err.message}`);
        renderRelayDeviceSwitches();
      }
    }

    function renderRelayDeviceSwitches() {
      const box = document.getElementById('relayDeviceSwitches');
      if (!box) return;
      const entries = getVisibleDeviceSlots();
      const devMap = (state.relay.config && state.relay.config.deviceEnabled) || {};
      if (!entries.length) {
        setHtmlIfChanged(box, '<div class="hint" style="margin:0;">暂无设备</div>');
        return;
      }
      setHtmlIfChanged(box, entries.map((d) => {
        const slot = d.slot;
        const pad = isPadSlot(slot);
        const adbOnly = isAdbOnlyConn(d);
        const ok = d.status === 'connected';
        const title = isDemoMode()
          ? maskDeviceName((d.deviceInfo && d.deviceInfo.mobileDeviceName) || d.ip || '', { slot, isPad: pad, disconnectedFallback: pad ? '平板' : '手机' })
          : ((d.deviceInfo && d.deviceInfo.mobileDeviceName) || d.ip || (pad ? '平板' : '手机'));
        const enabled = devMap[slot] !== false;
        const subText = `${pad ? '平板' : '手机'}${adbOnly ? ' (ADB免装)' : ''} · ${ok ? '在线' : '未连接'}`;
        return `
          <div class="relay-dev-pill">
            <label class="lead" style="margin:0; width:100%; justify-content:space-between;">
              <span style="min-width:0;">
                <div style="font-weight:600; font-size:13px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(title)}</div>
                <div class="sw-sub">${escapeHtml(subText)}</div>
              </span>
              <span class="switch"><input type="checkbox" ${enabled ? 'checked' : ''} onchange="toggleRelayDevice('${escapeHtml(slot)}', this.checked)" /><span class="track"></span></span>
            </label>
          </div>
        `;
      }).join(''));
    }

    async function relayCallAction(slot, action) {
      try {
        const res = await api('/api/relay/call/action', 'POST', { slot, action });
        if (res && res.call) {
          if (res.call.ended) delete state.relay.activeCalls[slot];
          else state.relay.activeCalls[slot] = res.call;
          renderRelayPage();
          renderBrowserRelayDock();
        }
      } catch (err) {
        showToast(`通话操作失败: ${err.message}`);
      }
    }

    async function relayCopyCode(code) {
      try {
        await api('/api/relay/copy-text', 'POST', { text: code });
        showToast(`已复制验证码 ${code}`, '', null, 'success');
      } catch (err) {
        showToast(`复制失败: ${err.message}`);
      }
    }

    async function relayClickNotification(id) {
      try {
        await api('/api/relay/notification/click', 'POST', { id, openMirror: true });
        showToast('已在手机端打开通知', '', null, 'success');
      } catch (err) {
        showToast(`打开通知失败: ${err.message}`);
      }
    }

    async function relayOpenNotificationSubWindow(id, slot = '', packageName = '', appName = '') {
      try {
        const res = await api('/api/relay/notification/open-subwindow', 'POST', {
          id,
          slot,
          packageName,
          appName,
        });
        if (res && res.mode === 'subwindow') {
          showToast(`已拉起「${res.appName || appName || packageName}」独立小窗`, '', null, 'success');
        } else {
          showToast('已回退到投屏窗口打开通知', '', null, 'info');
        }
      } catch (err) {
        showErrorToast('拉起应用小窗失败', err);
      }
    }

    function onRelayHistorySearchInput() {
      const inp = document.getElementById('relayHistorySearch');
      state.relay.search = inp ? inp.value.trim() : '';
      renderRelayPage();
    }

    function toggleRelayGroupByApp() {
      state.relay.groupByApp = !state.relay.groupByApp;
      renderRelayPage();
    }

    async function relayCopyPicture(id) {
      try {
        await api(`/api/relay/picture/${encodeURIComponent(id)}/copy`, 'POST', {});
        showToast('已复制原图到剪贴板', '', null, 'success');
      } catch (err) {
        showToast(`复制图片失败: ${err.message}`);
      }
    }

    async function relaySavePicture(id, choosePath = false) {
      try {
        const res = await api(`/api/relay/picture/${encodeURIComponent(id)}/save`, 'POST', { choosePath });
        if (res && res.canceled) return;
        showToast(`已保存图片: ${res.fileName || ''}`, '打开目录', () => openRelayPictureLocation(res.savedPath), 'success');
      } catch (err) {
        showToast(`保存图片失败: ${err.message}`);
      }
    }

    async function openRelayPictureLocation(filePath) {
      if (!filePath) return;
      try {
        await api('/api/relay/picture/open-location', 'POST', { filePath });
      } catch (err) {
        showToast(`打开位置失败: ${err.message}`);
      }
    }

    async function testRelayPopup(type) {
      try {
        const res = await api('/api/relay/test', 'POST', { type });
        if (res && res.suppressed) {
          showToast(res.detail || '当前规则已拦截此模拟弹窗', '查看设置', () => openRelayRulesModal(), 'warn', 5000);
        }
      } catch (err) {
        showToast(`模拟失败: ${err.message}`);
      }
    }

    const RELAY_PRESET_APPS = ['微信', 'QQ', '企业微信', '钉钉', '飞书', '淘宝', '抖音', '小红书', '微博', '美团'];
    var _relayRulesDraft = null;

    function isLocalDndActive(cfg) {
      if (!cfg || !cfg.dndEnabled) return false;
      if (!cfg.dndScheduleEnabled) return true;
      const toMin = (s) => {
        const m = String(s || '').match(/^(\d{1,2}):(\d{1,2})$/);
        return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
      };
      const st = toMin(cfg.dndStart || '23:00');
      const en = toMin(cfg.dndEnd || '08:00');
      if (st < 0 || en < 0) return false;
      if (st === en) return true;
      const now = new Date();
      const cur = now.getHours() * 60 + now.getMinutes();
      return st < en ? (cur >= st && cur < en) : (cur >= st || cur < en);
    }

    function openRelayRulesModal() {
      const cfg = (state.relay && state.relay.config) || {};
      _relayRulesDraft = {
        appFilterMode: ['off', 'blacklist', 'whitelist'].includes(cfg.appFilterMode) ? cfg.appFilterMode : 'blacklist',
        appFilterList: Array.isArray(cfg.appFilterList) ? cfg.appFilterList.slice() : [],
        keywordMuteList: Array.isArray(cfg.keywordMuteList) ? cfg.keywordMuteList.slice() : [],
        dndEnabled: Boolean(cfg.dndEnabled),
        dndScheduleEnabled: Boolean(cfg.dndScheduleEnabled),
        dndStart: cfg.dndStart || '23:00',
        dndEnd: cfg.dndEnd || '08:00',
        dndAllowCalls: cfg.dndAllowCalls !== false,
        dndAllowVerifyCode: cfg.dndAllowVerifyCode !== false,
      };
      const el = (id) => document.getElementById(id);
      if (el('relayDndEnabled')) el('relayDndEnabled').checked = _relayRulesDraft.dndEnabled;
      if (el('relayDndScheduleEnabled')) el('relayDndScheduleEnabled').checked = _relayRulesDraft.dndScheduleEnabled;
      if (el('relayDndStart')) el('relayDndStart').value = _relayRulesDraft.dndStart;
      if (el('relayDndEnd')) el('relayDndEnd').value = _relayRulesDraft.dndEnd;
      if (el('relayDndAllowCalls')) el('relayDndAllowCalls').checked = _relayRulesDraft.dndAllowCalls;
      if (el('relayDndAllowVerifyCode')) el('relayDndAllowVerifyCode').checked = _relayRulesDraft.dndAllowVerifyCode;
      if (el('relayAppFilterInput')) el('relayAppFilterInput').value = '';
      if (el('relayKeywordMuteInput')) el('relayKeywordMuteInput').value = '';
      syncRelayRulesModalUi();
      openModalEl('relayRulesModal');
    }

    function closeRelayRulesModal() {
      closeModalEl('relayRulesModal', {
        onClosed: () => {
          _relayRulesDraft = null;
        },
      });
    }

    function setRelayFilterModeDraft(mode) {
      if (!_relayRulesDraft) return;
      _relayRulesDraft.appFilterMode = ['off', 'blacklist', 'whitelist'].includes(mode) ? mode : 'blacklist';
      syncRelayRulesModalUi();
    }

    function addRelayFilterAppFromInput() {
      if (!_relayRulesDraft) return;
      const inp = document.getElementById('relayAppFilterInput');
      if (!inp) return;
      const val = inp.value.trim();
      if (!val) return;
      const lower = val.toLowerCase();
      if (!_relayRulesDraft.appFilterList.some((x) => String(x).toLowerCase() === lower)) {
        _relayRulesDraft.appFilterList.push(val);
      }
      inp.value = '';
      syncRelayRulesModalUi();
    }

    function toggleRelayFilterApp(entry) {
      if (!_relayRulesDraft) return;
      const val = String(entry || '').trim();
      if (!val) return;
      const lower = val.toLowerCase();
      const idx = _relayRulesDraft.appFilterList.findIndex((x) => String(x).toLowerCase() === lower);
      if (idx >= 0) _relayRulesDraft.appFilterList.splice(idx, 1);
      else _relayRulesDraft.appFilterList.push(val);
      syncRelayRulesModalUi();
    }

    function removeRelayFilterApp(entry) {
      if (!_relayRulesDraft) return;
      const lower = String(entry || '').trim().toLowerCase();
      _relayRulesDraft.appFilterList = _relayRulesDraft.appFilterList.filter((x) => String(x).toLowerCase() !== lower);
      syncRelayRulesModalUi();
    }

    function clearRelayFilterAppsDraft() {
      if (!_relayRulesDraft) return;
      _relayRulesDraft.appFilterList = [];
      syncRelayRulesModalUi();
    }

    function addRelayKeywordMuteFromInput() {
      if (!_relayRulesDraft) return;
      const inp = document.getElementById('relayKeywordMuteInput');
      if (!inp) return;
      const val = inp.value.trim();
      if (!val) return;
      const lower = val.toLowerCase();
      if (!Array.isArray(_relayRulesDraft.keywordMuteList)) _relayRulesDraft.keywordMuteList = [];
      if (!_relayRulesDraft.keywordMuteList.some((x) => String(x).toLowerCase() === lower)) {
        _relayRulesDraft.keywordMuteList.push(val.slice(0, 40));
      }
      inp.value = '';
      syncRelayRulesModalUi();
    }

    function removeRelayKeywordMute(word) {
      if (!_relayRulesDraft) return;
      const lower = String(word || '').trim().toLowerCase();
      _relayRulesDraft.keywordMuteList = (_relayRulesDraft.keywordMuteList || []).filter((x) => String(x).toLowerCase() !== lower);
      syncRelayRulesModalUi();
    }

    function clearRelayKeywordMuteDraft() {
      if (!_relayRulesDraft) return;
      _relayRulesDraft.keywordMuteList = [];
      syncRelayRulesModalUi();
    }

    function resetRelayRulesDraft() {
      if (!_relayRulesDraft) return;
      _relayRulesDraft = {
        appFilterMode: 'blacklist',
        appFilterList: [],
        keywordMuteList: [],
        dndEnabled: false,
        dndScheduleEnabled: false,
        dndStart: '23:00',
        dndEnd: '08:00',
        dndAllowCalls: true,
        dndAllowVerifyCode: true,
      };
      const el = (id) => document.getElementById(id);
      if (el('relayDndEnabled')) el('relayDndEnabled').checked = false;
      if (el('relayDndScheduleEnabled')) el('relayDndScheduleEnabled').checked = false;
      if (el('relayDndStart')) el('relayDndStart').value = '23:00';
      if (el('relayDndEnd')) el('relayDndEnd').value = '08:00';
      if (el('relayDndAllowCalls')) el('relayDndAllowCalls').checked = true;
      if (el('relayDndAllowVerifyCode')) el('relayDndAllowVerifyCode').checked = true;
      syncRelayRulesModalUi();
    }

    function syncRelayRulesModalUi() {
      if (!_relayRulesDraft) return;
      const el = (id) => document.getElementById(id);
      const dndEnabled = Boolean(el('relayDndEnabled')?.checked);
      const schedEnabled = Boolean(el('relayDndScheduleEnabled')?.checked);
      const dndStart = el('relayDndStart')?.value || '23:00';
      const dndEnd = el('relayDndEnd')?.value || '08:00';
      _relayRulesDraft.dndEnabled = dndEnabled;
      _relayRulesDraft.dndScheduleEnabled = schedEnabled;
      _relayRulesDraft.dndStart = dndStart;
      _relayRulesDraft.dndEnd = dndEnd;
      if (el('relayDndScheduleEnabled')) el('relayDndScheduleEnabled').disabled = !dndEnabled;
      if (el('relayDndStart')) el('relayDndStart').disabled = !dndEnabled || !schedEnabled;
      if (el('relayDndEnd')) el('relayDndEnd').disabled = !dndEnabled || !schedEnabled;
      if (el('relayDndAllowCalls')) el('relayDndAllowCalls').disabled = !dndEnabled;
      if (el('relayDndAllowVerifyCode')) el('relayDndAllowVerifyCode').disabled = !dndEnabled;
      const timeRow = el('relayDndTimeRow');
      if (timeRow) timeRow.style.opacity = dndEnabled && schedEnabled ? '1' : '0.55';

      const liveHint = el('relayDndLiveHint');
      if (liveHint) {
        const activeNow = isLocalDndActive(_relayRulesDraft);
        if (!dndEnabled) {
          liveHint.className = 'tag';
          liveHint.textContent = '已关闭';
        } else if (activeNow) {
          liveHint.className = 'tag warn';
          liveHint.textContent = schedEnabled ? `时段勿扰中 (${dndStart}-${dndEnd})` : '全天勿扰中';
        } else {
          liveHint.className = 'tag ok';
          liveHint.textContent = `未到时段 (${dndStart}-${dndEnd})`;
        }
      }

      const mode = _relayRulesDraft.appFilterMode || 'blacklist';
      document.querySelectorAll('#relayAppFilterModeSeg button').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-mode') === mode);
      });
      const modeHint = el('relayAppFilterModeHint');
      if (modeHint) {
        modeHint.textContent = mode === 'off'
          ? '不过滤：接收所有已开启设备的应用通知'
          : mode === 'whitelist'
            ? '白名单：仅接收下方列表内应用的通知（列表为空时会拦截全部应用通知）'
            : '黑名单：屏蔽下方所选应用的通知推送';
      }
      const list = _relayRulesDraft.appFilterList || [];
      const lowerSet = new Set(list.map((x) => String(x).toLowerCase()));
      const cntTag = el('relayFilterCountTag');
      if (cntTag) cntTag.textContent = `${list.length} 个应用`;

      const chipsBox = el('relayAppFilterChips');
      if (chipsBox) {
        chipsBox.innerHTML = list.length
          ? list.map((name) => `<span class="relay-rule-chip">${escapeHtml(name)}<button type="button" aria-label="移除" onclick="removeRelayFilterApp('${escapeHtml(name.replace(/\\/g, '\\\\').replace(/'/g, "\\'"))}')">&times;</button></span>`).join('')
          : '<span class="hint" style="margin:0;">暂无条目，可在上方输入或点击下方快速添加</span>';
      }

      const seenApps = Array.isArray(state.relay.seenApps) ? state.relay.seenApps : [];
      const seenWrap = el('relaySeenAppsWrap');
      const seenRow = el('relaySeenAppsRow');
      if (seenWrap && seenRow) {
        if (seenApps.length) {
          seenWrap.style.display = '';
          seenRow.innerHTML = seenApps.slice(0, 16).map((a) => {
            const val = a.appName || a.packageName || '';
            const active = lowerSet.has(val.toLowerCase()) || (a.packageName && lowerSet.has(a.packageName.toLowerCase()));
            const safeVal = escapeHtml(val.replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
            return `<button type="button" class="relay-quick-chip${active ? ' active' : ''}" data-tip="${escapeHtml(a.packageName || val)}" onclick="toggleRelayFilterApp('${safeVal}')">${escapeHtml(val)}</button>`;
          }).join('');
        } else {
          seenWrap.style.display = 'none';
          seenRow.innerHTML = '';
        }
      }

      const presetRow = el('relayPresetAppsRow');
      if (presetRow) {
        presetRow.innerHTML = RELAY_PRESET_APPS.map((name) => {
          const active = lowerSet.has(name.toLowerCase());
          const safe = escapeHtml(name.replace(/'/g, "\\'"));
          return `<button type="button" class="relay-quick-chip${active ? ' active' : ''}" onclick="toggleRelayFilterApp('${safe}')">${escapeHtml(name)}</button>`;
        }).join('');
      }

      const muteList = Array.isArray(_relayRulesDraft.keywordMuteList) ? _relayRulesDraft.keywordMuteList : [];
      const muteCntTag = el('relayKeywordMuteCountTag');
      if (muteCntTag) muteCntTag.textContent = `${muteList.length} 个关键词`;
      const muteChips = el('relayKeywordMuteChips');
      if (muteChips) {
        muteChips.innerHTML = muteList.length
          ? muteList.map((w) => `<span class="relay-rule-chip">${escapeHtml(w)}<button type="button" aria-label="移除" onclick="removeRelayKeywordMute('${escapeHtml(w.replace(/\\/g, '\\\\').replace(/'/g, "\\'"))}')">&times;</button></span>`).join('')
          : '<span class="hint" style="margin:0;">暂无屏蔽关键词，例如：广告 / 推广 / 促销</span>';
      }
    }

    async function saveRelayRulesModal() {
      if (!_relayRulesDraft) return;
      const el = (id) => document.getElementById(id);
      const patch = {
        appFilterMode: _relayRulesDraft.appFilterMode,
        appFilterList: _relayRulesDraft.appFilterList.slice(),
        keywordMuteList: Array.isArray(_relayRulesDraft.keywordMuteList) ? _relayRulesDraft.keywordMuteList.slice() : [],
        dndEnabled: Boolean(el('relayDndEnabled')?.checked),
        dndScheduleEnabled: Boolean(el('relayDndScheduleEnabled')?.checked),
        dndStart: el('relayDndStart')?.value || '23:00',
        dndEnd: el('relayDndEnd')?.value || '08:00',
        dndAllowCalls: Boolean(el('relayDndAllowCalls')?.checked),
        dndAllowVerifyCode: Boolean(el('relayDndAllowVerifyCode')?.checked),
      };
      try {
        const res = await api('/api/relay/config', 'POST', patch);
        if (res && res.config) state.relay.config = res.config;
        state.relay.dndActive = isLocalDndActive(state.relay.config);
        closeRelayRulesModal();
        renderRelayPage();
        showToast('过滤与勿扰设置已保存', '', null, 'success');
      } catch (err) {
        showErrorToast('保存过滤与勿扰设置失败', err);
      }
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const modal = document.getElementById('relayRulesModal');
        if (modal && modal.classList && modal.classList.contains('open')) closeRelayRulesModal();
      }
    });

    function switchRelayFilter(btn) {
      document.querySelectorAll('[data-relay-filter]').forEach((b) => b.classList.remove('active'));
      if (btn) btn.classList.add('active');
      state.relay.filter = (btn && btn.getAttribute('data-relay-filter')) || 'all';
      renderRelayPage();
    }

    function renderRelayPage() {
      const cfg = state.relay.config || {};
      const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
      setChk('relayCfgPhoneCall', cfg.phoneCall);
      setChk('relayCfgVerifyCode', cfg.verifyCode);
      setChk('relayCfgVerifyAutoCopy', cfg.verifyCodeAutoCopy);
      setChk('relayCfgNotify', cfg.notify);
      setChk('relayCfgSuppressMirror', cfg.suppressNotifyWhileMirroring);
      setChk('relayCfgPicture', cfg.picture);
      renderRelayDeviceSwitches();

      const ruleTag = document.getElementById('relayRuleStatusTag');
      if (ruleTag) {
        const parts = [];
        const dndOn = isLocalDndActive(cfg);
        if (dndOn) {
          parts.push(cfg.dndScheduleEnabled ? `勿扰中 (${cfg.dndStart || '23:00'}-${cfg.dndEnd || '08:00'})` : '勿扰生效中');
        } else if (cfg.dndEnabled && cfg.dndScheduleEnabled) {
          parts.push(`定时勿扰 ${cfg.dndStart || '23:00'}-${cfg.dndEnd || '08:00'}`);
        }
        const fList = Array.isArray(cfg.appFilterList) ? cfg.appFilterList : [];
        if (cfg.appFilterMode === 'whitelist') {
          parts.push(`白名单 · ${fList.length} 个应用`);
        } else if (cfg.appFilterMode === 'blacklist' && fList.length > 0) {
          parts.push(`黑名单 · ${fList.length} 个应用`);
        }
        const mList = Array.isArray(cfg.keywordMuteList) ? cfg.keywordMuteList : [];
        if (mList.length > 0) {
          parts.push(`屏蔽词 · ${mList.length}`);
        }
        if (parts.length) {
          ruleTag.style.display = 'inline-flex';
          ruleTag.className = dndOn ? 'tag warn' : 'tag';
          ruleTag.textContent = parts.join(' · ');
        } else {
          ruleTag.style.display = 'none';
          ruleTag.textContent = '';
        }
      }

      const callsBox = document.getElementById('relayActiveCallsBox');
      if (callsBox) {
        const activeList = Object.values(state.relay.activeCalls || {}).filter((c) => c && !c.ended);
        callsBox.innerHTML = activeList.map((c) => {
          const devName = isDemoMode() ? slotName(c.slot) : (c.deviceName || '');
          return `
          <div class="relay-call-banner">
            <div>
              <div style="font-weight:700; font-size:15px;">📞 ${escapeHtml(c.name || c.number)} · ${escapeHtml(c.statusText || '')}</div>
              <div class="hint" style="margin:2px 0 0;">${escapeHtml(c.number)} ${c.location ? `· ${escapeHtml(c.location)}` : ''} · ${escapeHtml(devName)}</div>
            </div>
            <div class="row" style="gap:8px;">
              ${c.callState === 2 ? `
                <button class="sm primary" onclick="relayCallAction('${escapeHtml(c.slot)}','answer')">接听</button>
                <button class="sm danger" onclick="relayCallAction('${escapeHtml(c.slot)}','reject')">拒接</button>
              ` : `
                <button class="sm" onclick="relayCallAction('${escapeHtml(c.slot)}','mute')">${c.isMuted ? '取消静音' : '静音'}</button>
                <button class="sm" onclick="relayCallAction('${escapeHtml(c.slot)}','switchToPhone')">切回手机</button>
                <button class="sm danger" onclick="relayCallAction('${escapeHtml(c.slot)}','hangup')">挂断</button>
              `}
            </div>
          </div>
        `;
        }).join('');
      }

      // 24h verify-code vault
      const vaultCard = document.getElementById('relayVerifyVaultCard');
      const vaultCount = document.getElementById('relayVerifyVaultCount');
      const vaultList = document.getElementById('relayVerifyVaultList');
      const cutoff24h = Date.now() - 24 * 60 * 60 * 1000;
      const vaultItems = (Array.isArray(state.relay.verifyCodes) && state.relay.verifyCodes.length
        ? state.relay.verifyCodes
        : (state.relay.history || []).filter((h) => h && h.type === 'verify-code' && new Date(h.time).getTime() >= cutoff24h)
      ).filter((v) => v && v.smsCode);
      if (vaultCount) vaultCount.textContent = `${vaultItems.length} 条`;
      if (vaultCard) vaultCard.style.display = vaultItems.length ? '' : 'none';
      if (vaultList) {
        vaultList.innerHTML = vaultItems.map((v) => {
          const tStr = v.time ? new Date(v.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
          return `
            <div class="relay-vault-chip">
              <div class="relay-vault-main">
                <span class="relay-vault-code">${escapeHtml(v.smsCode)}</span>
                <span class="relay-vault-meta">${v.smsSign ? `【${escapeHtml(v.smsSign)}】` : '验证码'} · ${escapeHtml(tStr)}</span>
              </div>
              <div class="row" style="gap:4px;">
                <button type="button" class="sm primary" data-safe-action="relay-copy-code" data-code="${escapeHtml(v.smsCode)}">复制</button>
                <button type="button" class="relay-del-btn" title="删除" aria-label="删除验证码" onclick="deleteRelayHistoryItem('${escapeHtml(v.id)}')">×</button>
              </div>
            </div>
          `;
        }).join('');
      }

      const grpBtn = document.getElementById('relayGroupByAppBtn');
      if (grpBtn) {
        grpBtn.classList.toggle('active', Boolean(state.relay.groupByApp));
        grpBtn.textContent = state.relay.groupByApp ? '取消分组' : '按应用分组';
      }

      const listEl = document.getElementById('relayHistoryList');
      if (!listEl) return;
      const filter = state.relay.filter || 'all';
      const q = String(state.relay.search || '').trim().toLowerCase();
      const rows = (state.relay.history || []).filter((item) => {
        if (filter !== 'all' && item.type !== filter) return false;
        if (!q) return true;
        const hay = [
          item.appName, item.packageName, item.title, item.content,
          item.smsCode, item.smsSign, item.name, item.number, item.fileName,
        ].filter(Boolean).join(' ').toLowerCase();
        return hay.includes(q);
      });
      if (!rows.length) {
        listEl.innerHTML = q
          ? '<div class="hint" style="text-align:center; padding:18px;">未找到匹配的接力记录</div>'
          : '<div class="hint" style="text-align:center; padding:18px;">暂无接力记录，连接手机后收到的来电、验证码、通知与截屏/拍照将显示在此处</div>';
        return;
      }

      const escJsAttr = (v) => escapeHtml(
        String(v || '')
          .replace(/\\/g, '\\\\')
          .replace(/'/g, "\\'")
          .replace(/\r/g, '\\r')
          .replace(/\n/g, '\\n')
          .replace(/\u2028/g, '\\u2028')
          .replace(/\u2029/g, '\\u2029')
      );
      const renderHistoryRow = (h) => {
        const tStr = h.time ? new Date(h.time).toLocaleTimeString() : '';
        const hDevName = isDemoMode() ? maskDeviceName(h.deviceName || '', { slot: h.slot || 'phone' }) : (h.deviceName || '');
        const delBtn = `<button class="relay-del-btn" title="删除记录" aria-label="删除记录" onclick="deleteRelayHistoryItem('${escJsAttr(h.id)}')">×</button>`;
        if (h.type === 'call') {
          return `
            <div class="relay-hist-item">
              <div class="relay-hist-icon">📞</div>
              <div style="flex:1; min-width:180px;">
                <div style="font-weight:600;">${escapeHtml(h.name || h.number)} <span class="badge">${escapeHtml(h.statusText || '电话')}</span></div>
                <div class="hint" style="margin:2px 0 0;">${escapeHtml(h.number)}${h.location ? ` · ${escapeHtml(h.location)}` : ''} · ${escapeHtml(hDevName)} · ${escapeHtml(tStr)}</div>
              </div>
              ${delBtn}
            </div>
          `;
        }
        if (h.type === 'verify-code') {
          return `
            <div class="relay-hist-item">
              <div class="relay-hist-icon">💬</div>
              <div style="flex:1; min-width:180px;">
                <div style="font-weight:700; font-family:Consolas, var(--app-font-family), monospace; font-size:16px;">${escapeHtml(h.smsCode)} ${h.smsSign ? `<span class="badge">【${escapeHtml(h.smsSign)}】</span>` : ''}</div>
                <div class="hint" style="margin:2px 0 0;">${h.copied ? '已自动复制 · ' : ''}${escapeHtml(hDevName)} · ${escapeHtml(tStr)}</div>
              </div>
              <button class="sm primary" data-safe-action="relay-copy-code" data-code="${escapeHtml(h.smsCode)}">复制验证码</button>
              ${delBtn}
            </div>
          `;
        }
        if (h.type === 'notification') {
          const safeId = escJsAttr(h.id);
          const safeSlot = escJsAttr(h.slot);
          const safePkg = escJsAttr(h.packageName);
          const safeApp = escJsAttr(h.appName);
          return `
            <div class="relay-hist-item">
              <div class="relay-hist-icon">${h.iconUrl ? `<img src="${escapeHtml(h.iconUrl)}" onerror="this.remove()" />` : '🔔'}</div>
              <div style="flex:1; min-width:180px;">
                <div style="font-weight:600;">【${escapeHtml(h.appName || '通知')}】${escapeHtml(h.title || '')} ${h.deviceCount > 1 ? `<span class="badge">${escapeHtml(hDevName)}</span>` : ''}</div>
                <div class="hint" style="margin:2px 0 0;">${escapeHtml(h.content || '')} · ${escapeHtml(hDevName)} · ${escapeHtml(tStr)}</div>
              </div>
              <div class="row" style="gap:6px; flex-wrap:wrap;">
                ${h.packageName ? `<button class="sm primary" onclick="relayOpenNotificationSubWindow('${safeId}','${safeSlot}','${safePkg}','${safeApp}')">小窗打开</button>` : ''}
                ${h.pendingIntentId ? `<button class="sm" onclick="relayClickNotification('${safeId}')">在手机打开</button>` : ''}
                ${delBtn}
              </div>
            </div>
          `;
        }
        if (h.type === 'picture') {
          const safePicId = escJsAttr(h.id);
          return `
            <div class="relay-hist-item">
              <img class="relay-hist-thumb" src="${escapeHtml(h.thumbUrl)}" />
              <div style="flex:1; min-width:180px;">
                <div style="font-weight:600;">${escapeHtml(h.fileName)} <span class="badge">${escapeHtml(h.kindLabel || '图片')}</span></div>
                <div class="hint" style="margin:2px 0 0;">${escapeHtml(h.width)}×${escapeHtml(h.height)} · ${formatBytes(h.size)} · ${escapeHtml(hDevName)} · ${escapeHtml(tStr)}</div>
              </div>
              <div class="row" style="gap:6px;">
                <button class="sm primary" onclick="relayCopyPicture('${safePicId}')">复制</button>
                <button class="sm" onclick="relaySavePicture('${safePicId}', false)">保存</button>
                <button class="sm" onclick="relaySavePicture('${safePicId}', true)">另存为</button>
                ${h.savedPath ? `<button class="sm text" data-safe-action="relay-open-location" data-path="${escapeHtml(h.savedPath)}">打开位置</button>` : ''}
                ${delBtn}
              </div>
            </div>
          `;
        }
        return '';
      };

      if (state.relay.groupByApp) {
        const groups = new Map();
        for (const h of rows) {
          const gKey = h.type === 'notification'
            ? (h.appName || h.packageName || '通知')
            : h.type === 'verify-code'
              ? '验证码'
              : h.type === 'call'
                ? '电话'
                : '图片';
          if (!groups.has(gKey)) groups.set(gKey, []);
          groups.get(gKey).push(h);
        }
        listEl.innerHTML = Array.from(groups.entries()).map(([label, items]) => `
          <div class="relay-group-block">
            <div class="relay-group-head">
              <span>${escapeHtml(label)}</span>
              <span class="tag">${items.length}</span>
            </div>
            ${items.map(renderHistoryRow).join('')}
          </div>
        `).join('');
      } else {
        listEl.innerHTML = rows.map(renderHistoryRow).join('');
      }
    }

    function pushBrowserRelayCard(item, ttlMs) {
      if (window.vivoWin || !item || !item.id) return;
      if (!state.relay.browserCardTimers) state.relay.browserCardTimers = new Map();
      const timers = state.relay.browserCardTimers;
      const ttl = Math.max(1000, Number(ttlMs) || 8000);
      const prevTimer = timers.get(item.id);
      if (prevTimer) {
        clearTimeout(prevTimer);
        timers.delete(item.id);
      }
      item._expiresAt = Date.now() + ttl;
      state.relay.browserCards = state.relay.browserCards.filter((c) => c.id !== item.id);
      state.relay.browserCards.push(item);
      if (state.relay.browserCards.length > 3) {
        const dropped = state.relay.browserCards.shift();
        if (dropped && timers.has(dropped.id)) {
          clearTimeout(timers.get(dropped.id));
          timers.delete(dropped.id);
        }
      }
      renderBrowserRelayDock();
      const t = setTimeout(() => {
        timers.delete(item.id);
        state.relay.browserCards = state.relay.browserCards.filter((c) => c.id !== item.id);
        renderBrowserRelayDock();
      }, ttl);
      timers.set(item.id, t);
    }

    function dismissBrowserRelayCard(id) {
      if (state.relay.browserCardTimers && state.relay.browserCardTimers.has(id)) {
        clearTimeout(state.relay.browserCardTimers.get(id));
        state.relay.browserCardTimers.delete(id);
      }
      state.relay.browserCards = state.relay.browserCards.filter((c) => c.id !== id);
      renderBrowserRelayDock();
    }

    function renderBrowserRelayDock() {
      const dock = document.getElementById('browserRelayDock');
      if (!dock) return;
      if (window.vivoWin) {
        dock.innerHTML = '';
        return;
      }
      const blocks = [];
      for (const c of Object.values(state.relay.activeCalls || {})) {
        if (!c || c.ended) continue;
        blocks.push(`
          <div class="browser-relay-card">
            <div style="font-weight:700;">📞 ${escapeHtml(c.name || c.number)} · ${escapeHtml(c.statusText || '')}</div>
            <div class="hint" style="margin:0;">${escapeHtml(c.number)} ${c.location ? `· ${escapeHtml(c.location)}` : ''}</div>
            <div class="row" style="justify-content:flex-end; gap:6px;">
              ${c.callState === 2 ? `
                <button class="sm danger" onclick="relayCallAction('${escapeHtml(c.slot)}','reject')">拒接</button>
                <button class="sm primary" onclick="relayCallAction('${escapeHtml(c.slot)}','answer')">接听</button>
              ` : `
                <button class="sm" onclick="relayCallAction('${escapeHtml(c.slot)}','mute')">${c.isMuted ? '取消静音' : '静音'}</button>
                <button class="sm" onclick="relayCallAction('${escapeHtml(c.slot)}','switchToPhone')">切回手机</button>
                <button class="sm danger" onclick="relayCallAction('${escapeHtml(c.slot)}','hangup')">挂断</button>
              `}
            </div>
          </div>
        `);
      }
      const escJsAttrDock = (v) => escapeHtml(
        String(v || '')
          .replace(/\\/g, '\\\\')
          .replace(/'/g, "\\'")
          .replace(/\r/g, '\\r')
          .replace(/\n/g, '\\n')
          .replace(/\u2028/g, '\\u2028')
          .replace(/\u2029/g, '\\u2029')
      );
      for (const c of state.relay.browserCards) {
        const safeCardId = escJsAttrDock(c.id);
        if (c.type === 'verify-code') {
          blocks.push(`
            <div class="browser-relay-card">
              <div class="row" style="justify-content:space-between;"><strong>验证码接力</strong><button class="sm text" onclick="dismissBrowserRelayCard('${safeCardId}')">×</button></div>
              <div style="font-size:20px; font-weight:700; font-family:Consolas,monospace;">${escapeHtml(c.smsCode)}</div>
              <div class="row" style="justify-content:space-between;">
                <span class="hint" style="margin:0;">${c.smsSign ? `【${escapeHtml(c.smsSign)}】` : ''}</span>
                <button class="sm primary" data-safe-action="relay-copy-code" data-code="${escapeHtml(c.smsCode)}">复制</button>
              </div>
            </div>
          `);
        } else if (c.type === 'notification') {
          const safeId = safeCardId;
          const safeSlot = escJsAttrDock(c.slot);
          const safePkg = escJsAttrDock(c.packageName);
          const safeApp = escJsAttrDock(c.appName);
          blocks.push(`
            <div class="browser-relay-card">
              <div class="row" style="justify-content:space-between;"><strong>【${escapeHtml(c.appName)}】</strong><button class="sm text" onclick="dismissBrowserRelayCard('${safeId}')">×</button></div>
              <div style="font-weight:600;">${escapeHtml(c.title || '')}</div>
              <div class="hint" style="margin:0;">${escapeHtml(c.content || '')}</div>
              <div class="row" style="justify-content:flex-end; gap:6px;">
                ${c.packageName ? `<button class="sm primary" onclick="relayOpenNotificationSubWindow('${safeId}','${safeSlot}','${safePkg}','${safeApp}');dismissBrowserRelayCard('${safeId}')">小窗打开</button>` : `<button class="sm primary" onclick="relayClickNotification('${safeId}')">查看</button>`}
              </div>
            </div>
          `);
        } else if (c.type === 'picture') {
          blocks.push(`
            <div class="browser-relay-card">
              <div class="row" style="justify-content:space-between;"><strong>${escapeHtml(c.kindLabel || '图片接力')}</strong><button class="sm text" onclick="dismissBrowserRelayCard('${safeCardId}')">×</button></div>
              <img src="${escapeHtml(c.thumbUrl)}" style="max-height:140px; object-fit:contain; border-radius:8px; background:var(--md-surface-low);" />
              <div class="row" style="justify-content:flex-end; gap:6px;">
                <button class="sm" onclick="relaySavePicture('${safeCardId}', false)">保存</button>
                <button class="sm primary" onclick="relayCopyPicture('${safeCardId}')">复制</button>
              </div>
            </div>
          `);
        }
      }
      dock.innerHTML = blocks.join('');
    }

    /* ===== 共享摄像头 (vivo办公套件摄像头) ===== */
    const CAM_DIRECTION_LABELS = {
      Back: '后置摄像头',
      Master: '后置主摄',
      frontMaster: '前置摄像头',
      Wide: '后置超广角',
      Tele3P5x: '后置长焦',
      Tele3P5xExternal: '长焦增距镜',
    };
    const CAM_BITRATE_LABELS = ['低（流畅）', '中（均衡）', '高（高清）'];

    async function loadCameraStatus(refreshDriver = false) {
      try {
        const res = await api(`/api/camera/status${refreshDriver ? '?refreshDriver=1' : ''}`);
        if (res && res.cameraShare) {
          if (!state.features) state.features = {};
          state.features.cameraShare = res.cameraShare;
          renderCameraPage();
        }
      } catch (err) {
        showToast(`获取摄像头状态失败: ${err.message}`);
      }
    }

    function renderCameraPage() {
      const cam = (state.features && state.features.cameraShare) || {};
      const dot = document.getElementById('navCameraDot');
      if (dot) {
        dot.classList.toggle('on', Boolean(cam.running));
        dot.classList.toggle('busy', Boolean(cam.starting && !cam.running));
      }

      const driverBadge = document.getElementById('camDriverBadge');
      const driverBtn = document.getElementById('camDriverBtn');
      if (driverBadge) {
        if (!cam.driverChecked) {
          driverBadge.className = 'tag';
          driverBadge.textContent = '检测虚拟摄像头...';
        } else if (cam.driverInstalled) {
          driverBadge.className = 'tag ok';
          driverBadge.textContent = '虚拟摄像头驱动已注册';
        } else {
          driverBadge.className = 'tag err';
          driverBadge.textContent = '未检测到虚拟摄像头驱动';
        }
      }
      if (driverBtn) {
        driverBtn.style.display = cam.driverChecked && !cam.driverInstalled ? 'inline-block' : 'none';
      }
      const uninstallDriverBtn = document.getElementById('camUninstallDriverBtn');
      if (uninstallDriverBtn) {
        uninstallDriverBtn.style.display = cam.driverChecked && cam.driverInstalled ? 'inline-block' : 'none';
      }

      const runBadge = document.getElementById('camRunBadge');
      const toggleBtn = document.getElementById('btnCameraToggle');
      const pauseBtn = document.getElementById('btnCameraPause');
      if (runBadge) {
        if (cam.running && cam.paused) {
          runBadge.className = 'tag warn';
          runBadge.textContent = '已暂停';
        } else if (cam.running) {
          runBadge.className = 'tag ok';
          runBadge.textContent = cam.vcamReady ? '共享推流中' : '已启动';
        } else if (cam.starting) {
          runBadge.className = 'tag warn';
          runBadge.textContent = '等待手机授权...';
        } else {
          runBadge.className = 'tag';
          runBadge.textContent = '未开启';
        }
      }

      const selectedSlot = document.getElementById('camSlotSelect')?.value || cam.phoneSlot || 'phone';
      const targetConn = state.connections && state.connections[selectedSlot];
      const targetOnline = Boolean(targetConn && targetConn.status === 'connected');
      const phoneHint = document.getElementById('camPhoneStatusHint');
      if (phoneHint) {
        if (!targetOnline) phoneHint.textContent = '未连接手机';
        else if (cam.cameraServerState === false) phoneHint.textContent = '手机端开关未开启';
        else if (cam.cameraServerState === true) phoneHint.textContent = '手机端已就绪';
        else phoneHint.textContent = '手机已连接';
      }

      if (toggleBtn) {
        toggleBtn.disabled = Boolean(cam.starting) || (!cam.running && !targetOnline);
        if (cam.running) {
          toggleBtn.className = 'danger';
          toggleBtn.textContent = '停止共享';
        } else if (cam.starting) {
          toggleBtn.className = 'primary';
          toggleBtn.textContent = '请求手机授权中...';
        } else {
          toggleBtn.className = 'primary';
          toggleBtn.textContent = '开启共享';
        }
      }
      if (pauseBtn) {
        pauseBtn.style.display = cam.running ? 'inline-block' : 'none';
        pauseBtn.textContent = cam.paused ? '恢复画面' : '暂停画面';
      }

      const alertEl = document.getElementById('camAlertBanner');
      const alertText = document.getElementById('camAlertText');
      const enableBtn = document.getElementById('camEnablePhoneBtn');
      if (alertEl && alertText) {
        let msg = '';
        let isErr = false;
        let showEnable = false;
        if (cam.lastError) {
          msg = cam.lastError;
          isErr = true;
          showEnable = targetOnline;
        } else if (cam.driverChecked && !cam.driverInstalled) {
          msg = '当前系统尚未注册「vivo办公套件摄像头」DirectShow 组件，请点击右上角「注册虚拟摄像头驱动」后即可被 OBS/腾讯会议/微信识别。';
        } else if (!targetOnline) {
          msg = '请先在「连接中心」连接一台 vivo 手机（摄像头共享目前支持手机端）。';
        } else if (cam.cameraServerState === false) {
          msg = '手机端「跨端互联 / 摄像头共享」权限开关未打开，请点击右侧按钮通知手机开启。';
          showEnable = true;
        }
        alertEl.classList.toggle('show', Boolean(msg));
        alertEl.classList.toggle('err', isErr);
        alertText.textContent = msg;
        if (enableBtn) enableBtn.style.display = showEnable ? 'inline-block' : 'none';
      }

      const cfg = (cam.config && (cam.config.cameraShareMode === 2 ? cam.config.liveCameraConfig : cam.config.normalCameraConfig)) || {
        cameraType: 'Back',
        streamInfo: { width: 1920, height: 1080 },
        frameRate: 30,
        bitRate: 1,
        videoMirrored: true,
        videoOrientation: 0,
      };
      const cap = (cam.capabilities && cam.capabilities.normalCameraCapability) || {};

      // Direction buttons
      const dirSeg = document.getElementById('camDirectionSeg');
      if (dirSeg) {
        const infos = Array.isArray(cap.cameraInfos) && cap.cameraInfos.length
          ? cap.cameraInfos
          : ['Back', 'frontMaster'];
        const curType = cfg.cameraType || 'Back';
        const effectiveList = infos.includes(curType) ? infos : [curType, ...infos];
        dirSeg.innerHTML = effectiveList.map((val) => {
          const label = CAM_DIRECTION_LABELS[val] || val;
          const active = val === curType || (curType === 'Back' && val === 'Master') || (curType === 'Master' && val === 'Back');
          return `<button type="button" class="${active ? 'active' : ''}" onclick="updateCameraSetting({ cameraType: '${escapeHtml(val)}' })">${escapeHtml(label)}</button>`;
        }).join('');
      }

      // Resolution buttons (always keep 1080P & 720P; include 4K if supported)
      const resSeg = document.getElementById('camResSeg');
      if (resSeg) {
        const curW = (cfg.streamInfo && cfg.streamInfo.width) || 1920;
        const curH = (cfg.streamInfo && cfg.streamInfo.height) || 1080;
        const resOpts = [
          { width: 1920, height: 1080, label: '1080P (1920×1080)' },
          { width: 1280, height: 720, label: '720P (1280×720)' },
        ];
        if (Array.isArray(cap.streamInfo) && cap.streamInfo.some((s) => Number(s.width) === 3840)) {
          resOpts.unshift({ width: 3840, height: 2160, label: '4K (3840×2160)' });
        }
        resSeg.innerHTML = resOpts.map((opt) => {
          const active = Number(curW) === opt.width && Number(curH) === opt.height;
          return `<button type="button" class="${active ? 'active' : ''}" onclick="updateCameraSetting({ width: ${opt.width}, height: ${opt.height} })">${escapeHtml(opt.label)}</button>`;
        }).join('');
      }

      // FPS buttons
      document.querySelectorAll('#camFpsSeg button').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.getAttribute('data-cam-fps')) === Number(cfg.frameRate || 30));
      });

      // Bitrate buttons
      const brVal = cfg.bitRate !== undefined ? Number(cfg.bitRate) : 1;
      document.querySelectorAll('#camBitrateSeg button').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.getAttribute('data-cam-br')) === brVal);
      });
      const brHint = document.getElementById('camBitrateHint');
      if (brHint) brHint.textContent = CAM_BITRATE_LABELS[brVal] || '中（均衡）';

      // Orientation buttons
      const orientVal = Number(cfg.videoOrientation || 0);
      document.querySelectorAll('#camOrientSeg button').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.getAttribute('data-cam-orient')) === orientVal);
      });

      const mirrorCheck = document.getElementById('camMirrorCheck');
      if (mirrorCheck) mirrorCheck.checked = cfg.videoMirrored !== false;

      const usersEl = document.getElementById('camUsersList');
      if (usersEl) {
        const apps = Array.isArray(cam.thirdPartyApps) ? cam.thirdPartyApps : [];
        usersEl.textContent = apps.length ? apps.join(' · ') : '暂无';
        usersEl.className = apps.length ? 'tag ok' : 'tag';
      }
      const specEl = document.getElementById('camSpecSummary');
      if (specEl) {
        const curW = (cfg.streamInfo && cfg.streamInfo.width) || 1920;
        const curH = (cfg.streamInfo && cfg.streamInfo.height) || 1080;
        const dirText = CAM_DIRECTION_LABELS[cfg.cameraType] || '后置摄像头';
        specEl.textContent = `${dirText} · ${curW}×${curH} @ ${cfg.frameRate || 30}fps · 码率:${['低', '中', '高'][brVal] || '中'} · ${cfg.videoMirrored !== false ? '镜像' : '原画向'}`;
      }
    }

    async function toggleCameraShare() {
      const cam = (state.features && state.features.cameraShare) || {};
      const slot = document.getElementById('camSlotSelect')?.value || cam.phoneSlot || 'phone';
      try {
        if (cam.running) {
          stopCameraPreviewStream();
          const res = await api('/api/camera/stop', 'POST', { reason: 'user' });
          if (res && res.cameraShare) state.features.cameraShare = res.cameraShare;
          showToast('已停止摄像头共享');
          renderCameraPage();
        } else {
          const res = await api('/api/camera/start', 'POST', { slot });
          if (res && res.cameraShare) state.features.cameraShare = res.cameraShare;
          showToast('摄像头共享已开启，可在会议/直播软件中选择「vivo办公套件摄像头」');
          renderCameraPage();
          const startedCam = (res && res.cameraShare) || (state.features && state.features.cameraShare) || {};
          if (
            startedCam.running &&
            (!state.appPrefs || state.appPrefs.cameraAutoPreviewOnStart !== false) &&
            !(startedCam.driverChecked && !startedCam.driverInstalled) &&
            !_camStandaloneWindowOpen
          ) {
            startCameraPreview({ silent: false }).catch(() => {});
          }
        }
      } catch (err) {
        showToast(err.message);
        await loadCameraStatus(false).catch(() => {});
      }
    }

    async function toggleCameraPause() {
      const cam = (state.features && state.features.cameraShare) || {};
      const nextState = cam.paused ? 1 : 0;
      try {
        const res = await api('/api/camera/state', 'POST', { state: nextState });
        if (res && res.cameraShare) state.features.cameraShare = res.cameraShare;
        renderCameraPage();
      } catch (err) {
        showToast(`切换画面状态失败: ${err.message}`);
      }
    }

    async function updateCameraSetting(patch) {
      if (!state.features) state.features = {};
      const curCam = state.features.cameraShare || {};
      const curCfg = curCam.config || {
        cameraShareMode: 1,
        normalCameraConfig: {
          cameraType: 'Back',
          videoOrientation: 0,
          streamInfo: { width: 1920, height: 1080 },
          frameRate: 30,
          bitRate: 1,
          videoMirrored: true,
        },
      };
      const target = { ...(curCfg.normalCameraConfig || {}) };
      if (patch.cameraType !== undefined) target.cameraType = patch.cameraType;
      if (patch.width !== undefined || patch.height !== undefined) {
        target.streamInfo = {
          width: Number(patch.width || (target.streamInfo && target.streamInfo.width) || 1920),
          height: Number(patch.height || (target.streamInfo && target.streamInfo.height) || 1080),
        };
      }
      if (patch.frameRate !== undefined) target.frameRate = Number(patch.frameRate);
      if (patch.bitRate !== undefined) target.bitRate = Number(patch.bitRate);
      if (patch.videoMirrored !== undefined) target.videoMirrored = Boolean(patch.videoMirrored);
      if (patch.videoOrientation !== undefined) target.videoOrientation = Number(patch.videoOrientation);
      curCam.config = { ...curCfg, normalCameraConfig: target };
      state.features.cameraShare = curCam;
      renderCameraPage();

      try {
        const res = await api('/api/camera/config', 'POST', patch);
        if (res && res.cameraShare) {
          state.features.cameraShare = res.cameraShare;
          renderCameraPage();
          syncCameraPreviewFormat(res.cameraShare);
        }
      } catch (err) {
        showToast(`更新摄像头参数失败: ${err.message}`);
      }
    }

    async function enablePhoneCameraAuth() {
      const slot = document.getElementById('camSlotSelect')?.value || 'phone';
      try {
        await api('/api/camera/enable-phone', 'POST', { slot });
        showToast('已向手机发送开启摄像头共享权限请求，请在手机上确认');
      } catch (err) {
        showToast(err.message);
      }
    }

    async function installCameraDriver() {
      const btn = document.getElementById('camDriverBtn');
      if (btn) { btn.disabled = true; btn.textContent = '注册中...'; }
      try {
        const res = await api('/api/camera/install-driver', 'POST', {});
        if (res && res.cameraShare) state.features.cameraShare = res.cameraShare;
        renderCameraPage();
        if (res && res.driver && res.driver.installed) {
          showToast('虚拟摄像头驱动「vivo办公套件摄像头」注册成功');
        } else {
          showToast('驱动注册命令已执行，若仍未显示请刷新或以管理员权限运行');
        }
      } catch (err) {
        showToast(err.message);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '注册虚拟摄像头驱动'; }
      }
    }

    async function uninstallCameraDriver() {
      if (typeof confirm === 'function' && !confirm('确定取消注册「vivo办公套件摄像头」虚拟摄像头驱动吗？取消后 OBS/腾讯会议/微信将无法识别该虚拟摄像头。')) {
        return;
      }
      const btn = document.getElementById('camUninstallDriverBtn');
      if (btn) { btn.disabled = true; btn.textContent = '取消注册中...'; }
      try {
        stopCameraPreviewStream();
        const res = await api('/api/camera/uninstall-driver', 'POST', {});
        if (res && res.cameraShare) state.features.cameraShare = res.cameraShare;
        renderCameraPage();
        if (res && res.driver && !res.driver.installed) {
          showToast('已取消注册虚拟摄像头驱动「vivo办公套件摄像头」', '', null, 'success');
        } else {
          showToast('取消注册命令已执行，若仍显示已注册请以管理员权限重试或刷新状态');
        }
      } catch (err) {
        showToast(err.message);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '取消注册驱动'; }
      }
    }

    async function resetCameraEffects() {
      try {
        const cam = (state.features && state.features.cameraShare) || {};
        const slot = document.getElementById('camSlotSelect')?.value || cam.phoneSlot || 'phone';
        // Trigger reset via stopping & re-sending or log feedback if connected
        const conn = state.connections && state.connections[slot];
        if (!conn || conn.status !== 'connected') {
          showToast('请先连接手机');
          return;
        }
        await api('/api/ws/send', 'POST', { slot, message: 'PC_TO_PHONE_RESET_EFFECT_PARAM:' });
        showToast('已发送重置手机端美颜/特效指令');
      } catch (err) {
        showToast(`重置特效失败: ${err.message}`);
      }
    }

    let _camPreviewStarting = false;
    let _camPreviewActiveFormatSig = '';
    let _camPreviewReopenTimer = null;
    let _camPreviewReopening = false;
    let _camPreviewGen = 0;
    let _camOrientMismatchRetries = 0;
    let _camOrientMismatchSig = '';
    let _camStandaloneWindowOpen = false;
    let _camPreviewSyncChannel = null;

    function getActiveCameraConfig(cam) {
      const cfgRoot = cam && cam.config && typeof cam.config === 'object' ? cam.config : null;
      const cfg = cfgRoot && (Number(cfgRoot.cameraShareMode) === 2 ? cfgRoot.liveCameraConfig : cfgRoot.normalCameraConfig);
      return cfg && typeof cfg === 'object' ? cfg : {
        cameraType: 'Back',
        streamInfo: { width: 1920, height: 1080 },
        frameRate: 30,
        bitRate: 1,
        videoMirrored: true,
        videoOrientation: 0,
      };
    }

    function getCameraPreviewTargetSpec(cam) {
      const cfg = getActiveCameraConfig(cam);
      const baseW = Number(cfg.streamInfo && cfg.streamInfo.width) || 1920;
      const baseH = Number(cfg.streamInfo && cfg.streamInfo.height) || 1080;
      const orient = Number(cfg.videoOrientation || 0) === 90 ? 90 : 0;
      const width = orient === 90 ? Math.min(baseW, baseH) : Math.max(baseW, baseH);
      const height = orient === 90 ? Math.max(baseW, baseH) : Math.min(baseW, baseH);
      const frameRate = Number(cfg.frameRate || 30);
      return {
        orient,
        width,
        height,
        frameRate,
        formatSig: `${orient}|${width}x${height}@${frameRate}`,
      };
    }

    function buildCameraPreviewConstraints(deviceId, spec) {
      return {
        video: {
          deviceId: { exact: deviceId },
          width: { ideal: spec.width },
          height: { ideal: spec.height },
          aspectRatio: { ideal: spec.width / spec.height },
          frameRate: { ideal: spec.frameRate },
        },
        audio: false,
      };
    }

    if (typeof BroadcastChannel === 'function') {
      try {
        _camPreviewSyncChannel = new BroadcastChannel('vivo_camera_preview_sync');
        _camPreviewSyncChannel.addEventListener('message', (ev) => {
          const data = ev && ev.data;
          if (!data || typeof data !== 'object') return;
          if (data.type === 'standalone-open' || data.type === 'standalone-stream-active') {
            _camStandaloneWindowOpen = true;
            stopCameraPreviewStream();
          } else if (data.type === 'standalone-closed') {
            _camStandaloneWindowOpen = false;
          }
        });
        _camPreviewSyncChannel.postMessage({ type: 'ping-standalone' });
      } catch (_) {}
    }

    function stopCameraPreviewStream({ keepReopening = false } = {}) {
      if (!keepReopening && _camPreviewReopenTimer) {
        clearTimeout(_camPreviewReopenTimer);
        _camPreviewReopenTimer = null;
      }
      if (!keepReopening) {
        _camPreviewGen += 1;
        _camPreviewReopening = false;
        _camPreviewActiveFormatSig = '';
      }
      const stream = state.camera && state.camera.previewStream;
      if (stream) {
        try {
          stream.getTracks().forEach((t) => t.stop());
        } catch (_) {}
        state.camera.previewStream = null;
      }
      const video = document.getElementById('cameraPreviewVideo');
      if (video) {
        video.onloadedmetadata = null;
        video.onresize = null;
        video.srcObject = null;
      }
      const box = document.getElementById('camPreviewBox');
      if (box) box.classList.remove('has-stream');
      const btn = document.getElementById('btnCameraPreview');
      if (btn) btn.textContent = keepReopening ? '正在切换画面...' : '开启本地预览';
      if (keepReopening) {
        const emptyText = document.getElementById('camPreviewEmptyText');
        if (emptyText) emptyText.textContent = '正在切换画面方向 / 分辨率…';
      }
    }

    function scheduleCameraPreviewReopen(reason, { delayMs = 280, isMismatchRetry = false } = {}) {
      if (_camPreviewReopenTimer) {
        clearTimeout(_camPreviewReopenTimer);
        _camPreviewReopenTimer = null;
      }
      const cam = (state.features && state.features.cameraShare) || {};
      const spec = getCameraPreviewTargetSpec(cam);
      if (!isMismatchRetry) {
        _camOrientMismatchRetries = 0;
        _camOrientMismatchSig = spec.formatSig;
      }
      _camPreviewReopening = true;
      _camPreviewGen += 1;
      stopCameraPreviewStream({ keepReopening: true });
      _camPreviewReopenTimer = setTimeout(() => {
        _camPreviewReopenTimer = null;
        const latestCam = (state.features && state.features.cameraShare) || {};
        if (!_camPreviewReopening || !latestCam.running) return;
        startCameraPreview({ silent: true }).catch(() => {});
      }, delayMs);
    }

    function checkEmbeddedCameraOrientationMatch() {
      if (!(state.camera && state.camera.previewStream)) return;
      const cam = (state.features && state.features.cameraShare) || {};
      if (!cam.running) return;
      const video = document.getElementById('cameraPreviewVideo');
      if (!video) return;
      const vw = Number(video.videoWidth || 0);
      const vh = Number(video.videoHeight || 0);
      if (!(vw > 0 && vh > 0)) return;
      const spec = getCameraPreviewTargetSpec(cam);
      const mismatched = (spec.orient === 0 && vw < vh) || (spec.orient === 90 && vw > vh);
      if (!mismatched) {
        _camOrientMismatchRetries = 0;
        _camOrientMismatchSig = spec.formatSig;
        return;
      }
      if (_camOrientMismatchSig !== spec.formatSig) {
        _camOrientMismatchSig = spec.formatSig;
        _camOrientMismatchRetries = 0;
      }
      if (_camOrientMismatchRetries < 2) {
        _camOrientMismatchRetries += 1;
        scheduleCameraPreviewReopen('orientation-mismatch', { delayMs: 500, isMismatchRetry: true });
      }
    }

    function syncCameraPreviewFormat(cam) {
      const target = cam && typeof cam === 'object' ? cam : {};
      if (!target.running) return;
      const hasPreview = Boolean((state.camera && state.camera.previewStream) || _camPreviewReopening);
      if (!hasPreview || !_camPreviewActiveFormatSig) return;
      const nextSpec = getCameraPreviewTargetSpec(target);
      if (nextSpec.formatSig !== _camPreviewActiveFormatSig) {
        scheduleCameraPreviewReopen('format-change', { delayMs: 280 });
      }
    }

    async function startCameraPreview({ silent = false } = {}) {
      if ((state.camera && state.camera.previewStream) || _camPreviewStarting) {
        return Boolean(state.camera && state.camera.previewStream);
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (!silent) showToast('当前环境不支持浏览器媒体设备预览');
        return false;
      }
      const cam = (state.features && state.features.cameraShare) || {};
      const spec = getCameraPreviewTargetSpec(cam);
      const gen = ++_camPreviewGen;
      _camPreviewStarting = true;
      const btn = document.getElementById('btnCameraPreview');
      if (btn) { btn.disabled = true; btn.textContent = _camPreviewReopening ? '正在切换画面...' : '正在连接画面...'; }
      try {
        let devices = await navigator.mediaDevices.enumerateDevices();
        let camDev = devices.find((d) => d.kind === 'videoinput' && /vivo办公套件|vivo Virtual Camera|JOVI Virtual Camera/i.test(d.label || ''));
        if (!camDev) {
          // Request permission briefly if device labels are masked before first grant
          try {
            const temp = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
            temp.getTracks().forEach((t) => t.stop());
            devices = await navigator.mediaDevices.enumerateDevices();
            camDev = devices.find((d) => d.kind === 'videoinput' && /vivo办公套件|vivo Virtual Camera|JOVI Virtual Camera/i.test(d.label || ''));
          } catch (_) {}
        }
        if (gen !== _camPreviewGen) return false;
        if (!camDev) {
          throw new Error('未在系统视频设备中找到「vivo办公套件摄像头」，请先确认虚拟摄像头驱动已注册');
        }
        let stream = null;
        try {
          stream = await navigator.mediaDevices.getUserMedia(buildCameraPreviewConstraints(camDev.deviceId, spec));
        } catch (constraintErr) {
          if (constraintErr && (constraintErr.name === 'OverconstrainedError' || constraintErr.name === 'ConstraintNotSatisfiedError')) {
            stream = await navigator.mediaDevices.getUserMedia({
              video: { deviceId: { exact: camDev.deviceId } },
              audio: false,
            });
          } else {
            throw constraintErr;
          }
        }
        if (gen !== _camPreviewGen) {
          try { stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
          return false;
        }
        state.camera.previewStream = stream;
        _camPreviewActiveFormatSig = spec.formatSig;
        _camPreviewReopening = false;
        const video = document.getElementById('cameraPreviewVideo');
        if (video) {
          video.onloadedmetadata = checkEmbeddedCameraOrientationMatch;
          video.onresize = checkEmbeddedCameraOrientationMatch;
          video.srcObject = stream;
          video.play().catch(() => {});
        }
        const box = document.getElementById('camPreviewBox');
        if (box) box.classList.add('has-stream');
        if (btn) btn.textContent = '关闭本地预览';
        if (_camPreviewSyncChannel) {
          try { _camPreviewSyncChannel.postMessage({ type: 'main-stream-active' }); } catch (_) {}
        }
        return true;
      } catch (err) {
        if (gen === _camPreviewGen) {
          stopCameraPreviewStream();
          if (!silent) showToast(`本地预览失败: ${err.message}`);
        }
        return false;
      } finally {
        _camPreviewStarting = false;
        if (btn) btn.disabled = false;
      }
    }

    async function toggleCameraPreview() {
      if ((state.camera && state.camera.previewStream) || _camPreviewReopening) {
        stopCameraPreviewStream();
        return;
      }
      await startCameraPreview({ silent: false });
    }

    async function openCameraPreviewWindow() {
      stopCameraPreviewStream();
      try {
        const res = await api('/api/camera/open-preview-window', 'POST', {});
        if (res && res.native === false) {
          const url = (res && res.url) || '/camera-preview.html';
          window.open(url, 'vivo-camera-preview', 'width=780,height=540');
        }
        _camStandaloneWindowOpen = true;
      } catch (err) {
        showToast(`打开独立预览窗口失败: ${err.message}`);
      }
    }

    (function initNoteEditorCaretAssist() {
      const editor = document.getElementById('noteEditorBody');
      if (!editor || editor.dataset.caretAssistBound) return;
      editor.dataset.caretAssistBound = '1';

      const findTopBlock = (node) => {
        let cur = node;
        while (cur && cur.parentElement !== editor) cur = cur.parentElement;
        return cur && cur.parentElement === editor ? cur : null;
      };

      const ensureEditableAfter = (blockEl) => {
        let next = blockEl ? blockEl.nextElementSibling : null;
        if (!next || !next.tagName || next.tagName.toLowerCase() !== 'p' || isNonEditableNoteMediaBlock(next)) {
          next = createNoteEmptyParagraph(false);
          if (blockEl && blockEl.parentNode === editor) {
            editor.insertBefore(next, blockEl.nextSibling);
          } else {
            editor.appendChild(next);
          }
        }
        return next;
      };

      editor.addEventListener('click', (e) => {
        if (editor.getAttribute('contenteditable') === 'false') return;
        const t = e.target;
        if (!t || (t.closest && t.closest('.vnote-img-preview, video, audio, .vnote-todo-box, button, a, input'))) {
          return;
        }

        // 1. Clicked blank area directly on editor (below last block or between blocks)
        if (t === editor) {
          const children = Array.from(editor.children);
          if (!children.length) {
            const p = ensureNoteTrailingEditableParagraph(editor, false);
            placeCaretInNoteParagraph(editor, p, false);
            return;
          }
          const last = children[children.length - 1];
          const lastRect = last.getBoundingClientRect();
          if (e.clientY >= lastRect.bottom - 2) {
            const trailingP = ensureNoteTrailingEditableParagraph(editor, false);
            placeCaretInNoteParagraph(editor, trailingP, true);
            return;
          }
          for (const child of children) {
            const r = child.getBoundingClientRect();
            if (e.clientY >= r.top - 4 && e.clientY <= r.bottom + 8) {
              if (isNonEditableNoteMediaBlock(child)) {
                const nextP = ensureEditableAfter(child);
                placeCaretInNoteParagraph(editor, nextP, false);
              }
              return;
            }
          }
          return;
        }

        // 2. Clicked outer container of a non-editable vnote media block (e.g. blank right side of <vnote-image>)
        const nonEditBlock = t.closest && t.closest('vnote-image, vnote-audio2, vnote-audio, vnote-divider, vnote-doc');
        if (nonEditBlock && editor.contains(nonEditBlock)) {
          const topBlock = findTopBlock(nonEditBlock) || nonEditBlock;
          const nextP = ensureEditableAfter(topBlock);
          placeCaretInNoteParagraph(editor, nextP, false);
          return;
        }

        // 3. Clicked blank area beside/below a regular <img> or <video> inside a paragraph
        const topP = findTopBlock(t);
        if (topP && topP.querySelector) {
          const imgs = Array.from(topP.querySelectorAll('img, video'));
          if (imgs.length) {
            const lastMedia = imgs[imgs.length - 1];
            const mr = lastMedia.getBoundingClientRect();
            if (t !== lastMedia && e.clientX >= mr.right - 2 && e.clientY <= mr.bottom + 4) {
              placeCaretRightAfterNode(editor, lastMedia);
            } else if (e.clientY > mr.bottom + 2) {
              const nextP = ensureEditableAfter(topP);
              placeCaretInNoteParagraph(editor, nextP, false);
            }
          }
        }
      });

      editor.addEventListener('keydown', (e) => {
        if (editor.getAttribute('contenteditable') === 'false') return;
        if (e.key !== 'ArrowDown' && e.key !== 'Enter') return;
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
        const topBlock = findTopBlock(sel.anchorNode);
        if (!topBlock || topBlock.nextElementSibling) return;
        if (e.key === 'ArrowDown' && isNonEditableNoteMediaBlock(topBlock)) {
          e.preventDefault();
          const trailingP = ensureNoteTrailingEditableParagraph(editor, true);
          placeCaretInNoteParagraph(editor, trailingP, false);
        }
      });
    })();

    (function initNoteDirtyAndMediaAssist() {
      const editor = document.getElementById('noteEditorBody');
      const titleInput = document.getElementById('noteTitleInput');
      const bookSelect = document.getElementById('noteBookSelect');
      const lightboxStage = document.getElementById('noteLightboxStage');

      if (titleInput) titleInput.addEventListener('input', updateNoteDirtyIndicator);
      if (bookSelect) bookSelect.addEventListener('change', updateNoteDirtyIndicator);
      if (editor) {
        editor.addEventListener('input', updateNoteDirtyIndicator);
        editor.addEventListener('click', (e) => {
          const btn = e.target && e.target.closest ? e.target.closest('[data-img-act]') : null;
          if (btn) {
            e.preventDefault();
            e.stopPropagation();
            const act = btn.getAttribute('data-img-act');
            const src = btn.getAttribute('data-note-img-src') || '';
            const name = btn.getAttribute('data-note-img-name') || 'note-image';
            if (act === 'download') downloadNoteImage(src, name);
            else openNoteImageLightbox(src, name);
            return;
          }
          const img = e.target && e.target.tagName === 'IMG' ? e.target : null;
          if (img && editor.contains(img)) {
            const src = img.getAttribute('data-note-img-src') || img.currentSrc || img.src || '';
            const name = img.getAttribute('data-note-img-name') || img.alt || '笔记图片';
            if (src) {
              e.preventDefault();
              openNoteImageLightbox(src, name);
            }
          }
        });
      }

      if (lightboxStage) {
        lightboxStage.addEventListener('wheel', (e) => {
          if (noteLightboxState.mode === 'hdw' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            const step = e.deltaY < 0 ? 25 : -25;
            setNoteLightboxHdwZoom((noteLightboxState.zoom || 100) + step);
          }
        }, { passive: false });
      }

      const findInput = document.getElementById('noteFindInput');
      const replaceInput = document.getElementById('noteReplaceInput');
      if (findInput) {
        findInput.addEventListener('input', () => {
          runNoteFind({ preserveIndex: false, scroll: true, selectTextarea: false });
        });
        findInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            noteFindStep(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            closeNoteFindBar();
          }
        });
      }
      if (replaceInput) {
        replaceInput.addEventListener('input', () => {
          if (state.notes && state.notes.find) state.notes.find.replaceText = replaceInput.value || '';
        });
        replaceInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            noteReplaceCurrent();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            closeNoteFindBar();
          }
        });
      }

      window.addEventListener('keydown', (e) => {
        const isNotesActive = currentPage === 'notes' || (document.body && document.body.classList.contains('note-standalone'));
        if (isNotesActive && (e.ctrlKey || e.metaKey) && !e.altKey) {
          const k = String(e.key || '').toLowerCase();
          if (k === 'f') {
            e.preventDefault();
            openNoteFindBar({ focusReplace: false });
            return;
          }
          if (k === 'h') {
            e.preventDefault();
            openNoteFindBar({ focusReplace: true });
            return;
          }
        }
        if (e.key === 'Escape') {
          const lb = document.getElementById('noteMediaLightbox');
          if (lb && lb.classList.contains('open')) {
            closeNoteLightbox();
            return;
          }
          const anyModal = document.querySelector('.modal-back.open');
          closeNoteMdExportModal();
          closeNoteExportMenu();
          if (!anyModal && state.notes && state.notes.find && state.notes.find.open) {
            closeNoteFindBar();
          }
        }
      });

      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('click', (e) => {
          const wrap = document.getElementById('noteExportWrap');
          if (wrap && !wrap.contains(e.target)) closeNoteExportMenu();
        });
      }

      window.addEventListener('beforeunload', (e) => {
        if (isCurrentNoteDirty()) {
          e.preventDefault();
          e.returnValue = '';
        }
      });
    })();

    /* ===== Material You 耳机专区 (TWS) ===== */
    function formatTwsWearBadge(wear) {
      if (!wear) return '';
      const mapLabel = (s) => (s === 'worn' ? '佩戴中' : s === 'in_case' ? '在盒中' : '未佩戴');
      if (wear.left === 'worn' && wear.right === 'worn') return '双耳佩戴中';
      if (wear.left === 'in_case' && wear.right === 'in_case') return '双耳在盒中';
      return `左耳${mapLabel(wear.left)} · 右耳${mapLabel(wear.right)}`;
    }

    function renderTwsBatteryCard(idPrefix, reading) {
      const card = document.getElementById(`${idPrefix}Card`);
      const badge = document.getElementById(`${idPrefix}Badge`);
      const val = document.getElementById(`${idPrefix}Val`);
      const fill = document.getElementById(`${idPrefix}Fill`);
      if (!card || !val || !fill) return;
      const lvl = reading && typeof reading.level === 'number' ? reading.level : null;
      const stale = !reading || reading.isStale || lvl === null;
      card.classList.toggle('stale', stale);
      if (lvl === null) {
        val.textContent = '--';
        fill.style.width = '0%';
        fill.className = 'tws-bat-fill';
        if (badge) badge.textContent = '';
        return;
      }
      val.innerHTML = `${lvl}%${reading.charging ? ' <span title="正在充电" style="color:var(--md-ok); font-size:15px;">⚡</span>' : ''}`;
      fill.style.width = `${Math.max(4, Math.min(100, lvl))}%`;
      fill.className = `tws-bat-fill${lvl <= 10 ? ' low' : lvl <= 20 ? ' warn' : ''}`;
      if (badge) badge.textContent = reading.charging ? '充电中' : stale ? '旧读数' : '';
    }

    let prevNavEarbudSig = '';
    let prevNavEarbudConnected = false;
    var prevNavStylusSig = '';
    var _stylusModalSlot = '';
    var _lastStylusModalSig = '';
    var _lastStylusBleDiscSig = '';
    var _stylusActionOptionsReady = false;

    function getBleStylusState() {
      if (typeof state !== 'undefined' && state && state.features && state.features.stylus && typeof state.features.stylus === 'object') {
        return state.features.stylus;
      }
      return null;
    }

    function getConnectedStylusItems() {
      const entries = typeof getAllDeviceEntries === 'function' ? getAllDeviceEntries() : [];
      const ble = getBleStylusState();
      const bleVisible = Boolean(ble && (ble.connected || ble.connecting));
      const bleTail = ble && ble.mac ? String(ble.mac).replace(/[^0-9a-fA-F]/g, '').toUpperCase().slice(-4) : '';
      const bleName = ble && (ble.name || ble.model) ? String(ble.name || ble.model).trim().toLowerCase() : '';
      let bleMatched = false;

      const items = [];
      for (const d of entries) {
        if (!d || d.status !== 'connected') continue;
        const st = d.deviceInfo && d.deviceInfo.stylus;
        if (!st || typeof st !== 'object') continue;
        if (!(st.connected || st.attached)) continue;
        const adbTail = st.address ? String(st.address).replace(/[^0-9a-fA-F]/g, '').toUpperCase().slice(-4) : '';
        const adbName = st.name ? String(st.name).trim().toLowerCase() : '';
        const isMatch = bleVisible && Boolean((bleTail && adbTail && bleTail === adbTail) || (bleName && adbName && bleName === adbName));
        if (isMatch) {
          bleMatched = true;
          const merged = {
            ...st,
            source: ble.connected ? 'dual' : 'adb',
            connected: Boolean(st.connected || ble.connected),
            bleConnected: Boolean(ble.connected),
            bleConnecting: Boolean(ble.connecting),
            batteryLevel: (ble.connected && typeof ble.batteryLevel === 'number') ? ble.batteryLevel : st.batteryLevel,
            charging: ble.connected ? Boolean(ble.charging || st.charging) : Boolean(st.charging),
            firmwareVersion: (ble.connected && ble.firmwareVersion) ? ble.firmwareVersion : (st.firmwareVersion || ''),
            address: (ble.mac || st.address || ''),
            voltageMv: ble.voltageMv ?? null,
            tempC: ble.tempC ?? null,
            moving: Boolean(ble.moving),
            hasImuService: Boolean(ble.hasImuService),
          };
          items.push({ slot: d.slot, conn: d, stylus: merged, ble: ble });
        } else {
          items.push({ slot: d.slot, conn: d, stylus: { ...st, source: 'adb' }, ble: null });
        }
      }
      if (bleVisible && !bleMatched) {
        items.push({
          slot: '__ble__',
          conn: { slot: '__ble__', status: ble.connected ? 'connected' : 'connecting', deviceInfo: { mobileDeviceName: '电脑蓝牙直连' } },
          stylus: {
            source: 'ble',
            name: ble.name || ble.model || 'vivo/iQOO 手写笔',
            connected: Boolean(ble.connected),
            bleConnected: Boolean(ble.connected),
            bleConnecting: Boolean(ble.connecting),
            attached: false,
            charging: Boolean(ble.charging),
            batteryLevel: typeof ble.batteryLevel === 'number' ? ble.batteryLevel : null,
            firmwareVersion: ble.firmwareVersion || '',
            address: ble.mac || '',
            typeId: ble.serial || '',
            voltageMv: ble.voltageMv ?? null,
            tempC: ble.tempC ?? null,
            moving: Boolean(ble.moving),
            hasImuService: Boolean(ble.hasImuService),
          },
          ble,
        });
      }
      return items;
    }

    function renderNavStylusList() {
      const box = document.getElementById('navStylusList');
      if (!box) return;
      const demoMode = isDemoMode();
      const items = getConnectedStylusItems();
      const sig = items.map(({ slot, conn, stylus }) => {
        const hasPct = typeof stylus.batteryLevel === 'number' && Number.isFinite(stylus.batteryLevel);
        const pct = hasPct ? Math.max(0, Math.min(100, Math.round(stylus.batteryLevel))) : '';
        const hostName = (conn.deviceInfo && conn.deviceInfo.mobileDeviceName) || slot;
        return `${demoMode ? '1' : '0'}|${slot}|${hostName}|${stylus.source || 'adb'}|${stylus.name || ''}|${stylus.connected ? 1 : 0}|${stylus.bleConnecting ? 1 : 0}|${stylus.attached ? 1 : 0}|${stylus.charging ? 1 : 0}|${pct}|${stylus.firmwareVersion || ''}`;
      }).join('\n');
      if (sig !== prevNavStylusSig) {
        const wasEmpty = !prevNavStylusSig;
        prevNavStylusSig = sig;
        if (!items.length) {
          setHtmlIfChanged(box, '');
        } else {
          const rows = items.map(({ slot, conn, stylus }) => {
            const label = demoMode ? '手写笔' : (stylus.name || 'vivo 手写笔');
            const hasPct = typeof stylus.batteryLevel === 'number' && Number.isFinite(stylus.batteryLevel);
            const pct = hasPct ? Math.max(0, Math.min(100, Math.round(stylus.batteryLevel))) : null;
            const pctText = pct !== null ? `${pct}%${stylus.charging ? '⚡' : ''}` : '';
            const isLow = pct !== null && pct <= 20 && !stylus.charging;
            const dotCls = `nav-dot ${stylus.connected ? 'on' : (stylus.attached || stylus.bleConnecting) ? 'busy' : ''}`;
            const rawHost = (conn.deviceInfo && conn.deviceInfo.mobileDeviceName) || slot;
            const hostLabel = demoMode ? '演示设备' : (stylus.source === 'ble' ? '电脑蓝牙直连' : rawHost);
            const stateDesc = stylus.source === 'dual'
              ? '电脑直连 · 平板已磁吸'
              : stylus.source === 'ble'
                ? (stylus.connected ? '电脑直连' : stylus.bleConnecting ? '正在连接…' : '待连接（点击管理）')
                : (stylus.connected
                  ? (stylus.attached ? '已连接 · 已磁吸' : '已连接')
                  : (stylus.attached ? '已磁吸' : '未连接'));
            const tipParts = [label, stateDesc];
            if (pct !== null) tipParts.push(`电量 ${pct}%${stylus.charging ? '（充电中）' : ''}`);
            if (!demoMode && stylus.firmwareVersion) tipParts.push(`固件 ${stylus.firmwareVersion}`);
            if (stylus.source !== 'ble') tipParts.push(`所属 ${hostLabel}`);
            return { slot, label, pctText, isLow, dotCls, tip: tipParts.join(' · ') };
          });
          const kids = box.children;
          const canPatch = Boolean(
            kids &&
            kids.length === rows.length &&
            Array.from(kids).every((el, idx) => (
              el &&
              el.getAttribute &&
              el.getAttribute('data-stylus-slot') === rows[idx].slot &&
              el.querySelector &&
              el.querySelector('.grow') &&
              el.querySelector('.nav-meta-pill') &&
              el.querySelector('.nav-dot')
            ))
          );
          if (canPatch) {
            for (let i = 0; i < rows.length; i += 1) {
              const r = rows[i];
              const el = kids[i];
              if (el.getAttribute('data-page') !== 'stylus') el.setAttribute('data-page', 'stylus');
              if (el.getAttribute('data-full-name') !== r.label) el.setAttribute('data-full-name', r.label);
              if (el.getAttribute('data-tip') !== r.tip) el.setAttribute('data-tip', r.tip);
              const growEl = el.querySelector('.grow');
              if (growEl && growEl.textContent !== r.label) growEl.textContent = r.label;
              const pillEl = el.querySelector('.nav-meta-pill');
              if (pillEl) {
                const nextPillCls = `nav-meta-pill${r.isLow ? ' low' : ''}`;
                if (pillEl.className !== nextPillCls) pillEl.className = nextPillCls;
                if (pillEl.textContent !== r.pctText) pillEl.textContent = r.pctText;
                const nextDisp = r.pctText ? '' : 'none';
                if (pillEl.style && pillEl.style.display !== nextDisp) pillEl.style.display = nextDisp;
              }
              const dotEl = el.querySelector('.nav-dot');
              if (dotEl && dotEl.className !== r.dotCls) dotEl.className = r.dotCls;
            }
          } else {
            const animCls = wasEmpty ? ' nav-enter' : '';
            const html = rows.map((r) => `<button type="button" class="nav${animCls}" data-page="stylus" data-stylus-slot="${escapeHtml(r.slot)}" data-full-name="${escapeHtml(r.label)}" data-tip="${escapeHtml(r.tip)}" onclick="openAppPage('stylus')"><svg class="ic"><use href="#i-stylus"/></svg><span class="grow">${escapeHtml(r.label)}</span><span class="nav-meta-pill${r.isLow ? ' low' : ''}"${r.pctText ? '' : ' style="display:none;"'}>${escapeHtml(r.pctText)}</span><span class="${r.dotCls}"></span></button>`).join('');
            box.__lastRenderedHtml = html;
            box.innerHTML = html;
            scheduleNavAnimCleanup(box);
          }
        }
      }
      if (typeof syncNav === 'function') syncNav();
      if (typeof renderStylusPage === 'function') {
        renderStylusPage();
      }
      if (_stylusModalSlot) {
        renderStylusDetailModal(_stylusModalSlot);
      }
    }

    const FALLBACK_STYLUS_ACTIONS = [
      { id: 'none', label: '无动作' },
      { id: 'next_page', label: '下一页 (PageDown)' },
      { id: 'prev_page', label: '上一页 (PageUp)' },
      { id: 'arrow_right', label: '右方向键 (→)' },
      { id: 'arrow_left', label: '左方向键 (←)' },
      { id: 'arrow_down', label: '下方向键 (↓)' },
      { id: 'arrow_up', label: '上方向键 (↑)' },
      { id: 'scroll_down', label: '向下滚动' },
      { id: 'scroll_up', label: '向上滚动' },
      { id: 'ppt_start_current', label: 'PPT 从当前页放映 (Shift+F5)' },
      { id: 'ppt_start', label: 'PPT 从头放映 (F5)' },
      { id: 'ppt_black', label: 'PPT 黑屏 (B)' },
      { id: 'ppt_white', label: 'PPT 白屏 (W)' },
      { id: 'ppt_laser', label: 'PPT 激光笔 (Ctrl+L)' },
      { id: 'esc', label: '退出 / 返回 (Esc)' },
      { id: 'space', label: '空格 / 暂停 (Space)' },
      { id: 'enter', label: '回车 / 确认 (Enter)' },
      { id: 'browser_back', label: '后退 (Alt+←)' },
      { id: 'browser_forward', label: '前进 (Alt+→)' },
      { id: 'media_play_pause', label: '播放 / 暂停' },
      { id: 'media_next', label: '下一曲' },
      { id: 'media_prev', label: '上一曲' },
      { id: 'volume_up', label: '音量加' },
      { id: 'volume_down', label: '音量减' },
      { id: 'screenshot', label: '截屏 (Win+Shift+S)' },
      { id: 'mirror_home', label: '返回桌面 (投屏)' },
      { id: 'mirror_fullscreen', label: '投屏全屏切换 (F11)' },
      { id: 'overlay_laser', label: '开关屏幕激光红点' },
      { id: 'overlay_spotlight', label: '开关屏幕聚光灯' },
      { id: 'overlay_timer', label: '开关演讲计时器' },
      { id: 'imu_recenter', label: '隔空指针回中 (IMU)' },
    ];

    const STYLUS_PRESET_DESCS = {
      ppt: { tag: 'PPT 演示', desc: '单击下一页 / 上一页，双击从当前页放映 / 退出，长按黑屏 / 激光笔。' },
      browse: { tag: '应用翻页', desc: '适合浏览器、PDF、电子书：单击翻页，双击上下滚动，长按前进 / 后退。' },
      media: { tag: '影音控制', desc: '单击播放暂停 / 下一曲，双击音量加减，长按上一曲 / 返回。' },
      custom: { tag: '自定义', desc: '可自由修改下方 6 个手势的按键或投屏动作，改动自动保存并立即生效。' },
    };

    const STYLUS_DEFAULT_PPT_BINDINGS = {
      btn1_single: 'next_page',
      btn2_single: 'prev_page',
      btn1_double: 'ppt_start_current',
      btn2_double: 'esc',
      btn1_long: 'ppt_black',
      btn2_long: 'ppt_laser',
    };

    function ensureStylusActionSelectOptions(ble) {
      if (_stylusActionOptionsReady) return;
      const actions = (ble && Array.isArray(ble.actions) && ble.actions.length) ? ble.actions : FALLBACK_STYLUS_ACTIONS;
      const gestureIds = ['btn1_single', 'btn1_double', 'btn1_long', 'btn2_single', 'btn2_double', 'btn2_long'];
      const optHtml = actions.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.label)}</option>`).join('');
      for (const gid of gestureIds) {
        const sel = document.getElementById(`selStylus_${gid}`);
        if (sel) sel.innerHTML = optHtml;
      }
      _stylusActionOptionsReady = true;
    }

    function renderStylusGestureFeedback(g) {
      const el = document.getElementById('stylusLastGesture');
      if (!el) return;
      if (!g || !g.gesture) {
        if (el.textContent !== '等待按键事件…') el.textContent = '等待按键事件…';
        return;
      }
      const targetMap = { pc: '电脑按键', mirror: '投屏窗口', overlay: '屏幕指示器', demo: '演示模拟', disabled: '已禁用', none: '无动作', 'helper-unavailable': '助手未就绪' };
      const tLabel = targetMap[g.target] || g.target || '';
      const txt = `最近触发：${g.gestureLabel || g.gesture} → ${g.actionLabel || g.action || '无动作'}${tLabel ? `（${tLabel}）` : ''}`;
      if (el.textContent !== txt) el.textContent = txt;
    }

    function renderStylusBleControls(ble) {
      const bleTag = document.getElementById('stylusBleStatusTag');
      const scanBtn = document.getElementById('btnStylusBleScan');
      const toggleBtn = document.getElementById('btnStylusBleToggle');
      const errEl = document.getElementById('stylusBleErr');
      const discBox = document.getElementById('stylusBleDiscList');
      const chkAuto = document.getElementById('chkStylusAutoReconnect');
      const chkCtrl = document.getElementById('chkStylusCtrlEnable');
      const chkMirror = document.getElementById('chkStylusMirrorLink');
      const selFlip = document.getElementById('selStylusMirrorFlip');
      const presetTag = document.getElementById('stylusPresetDescTag');
      const presetText = document.getElementById('stylusPresetDescText');
      const resetCustomBtn = document.getElementById('btnStylusResetCustom');
      if (!bleTag && !scanBtn && !discBox) return;

      const safeBle = ble || {};
      const cfg = safeBle.config || {};
      if (bleTag) {
        const cls = `tag ${safeBle.connected ? 'ok' : (safeBle.connecting || safeBle.scanning) ? 'warn' : ''}`;
        const txt = (safeBle.isDemo && safeBle.connected)
          ? '演示模式'
          : (safeBle.connected ? '已直连' : safeBle.connecting ? '连接中…' : safeBle.scanning ? '扫描中…' : (safeBle.available === false ? '助手缺失' : '未连接'));
        if (bleTag.className !== cls) bleTag.className = cls;
        if (bleTag.textContent !== txt) bleTag.textContent = txt;
      }
      if (scanBtn) {
        scanBtn.disabled = Boolean(safeBle.scanning);
        const sTxt = safeBle.scanning ? '扫描中…' : '扫描手写笔';
        if (scanBtn.textContent !== sTxt) scanBtn.textContent = sTxt;
      }
      if (toggleBtn) {
        const showToggle = Boolean(safeBle.connected || safeBle.connecting);
        toggleBtn.style.display = showToggle ? '' : 'none';
        const btnTxt = (safeBle.isDemo && safeBle.connected)
          ? '退出演示'
          : (safeBle.connected ? '断开控制' : safeBle.connecting ? '连接中…' : '断开控制');
        if (toggleBtn.textContent !== btnTxt) toggleBtn.textContent = btnTxt;
        toggleBtn.disabled = Boolean(safeBle.connecting);
      }
      if (errEl) {
        const msg = safeBle.lastError || '';
        errEl.style.display = msg ? '' : 'none';
        if (errEl.textContent !== msg) errEl.textContent = msg;
      }
      if (chkAuto) chkAuto.checked = cfg.autoReconnect !== false;
      if (chkCtrl) chkCtrl.checked = cfg.controlEnabled !== false;
      if (chkMirror) chkMirror.checked = cfg.mirrorLinkEnabled !== false;
      if (selFlip && document.activeElement !== selFlip && cfg.mirrorFlipMode) {
        selFlip.value = cfg.mirrorFlipMode;
      }

      const activePreset = cfg.preset || 'ppt';
      const presetBtns = document.querySelectorAll ? document.querySelectorAll('#stylusPresetRow [data-stylus-preset]') : [];
      if (presetBtns && presetBtns.forEach) {
        presetBtns.forEach((b) => {
          const isActive = b.getAttribute('data-stylus-preset') === activePreset;
          if (b.classList && b.classList.toggle) b.classList.toggle('active', isActive);
        });
      }
      const pMeta = STYLUS_PRESET_DESCS[activePreset] || STYLUS_PRESET_DESCS.ppt;
      if (presetTag && presetTag.textContent !== pMeta.tag) presetTag.textContent = pMeta.tag;
      if (presetText && presetText.textContent !== pMeta.desc) presetText.textContent = pMeta.desc;
      if (resetCustomBtn) resetCustomBtn.style.display = activePreset === 'custom' ? '' : 'none';

      ensureStylusActionSelectOptions(safeBle);
      const eff = safeBle.effectiveBindings || STYLUS_DEFAULT_PPT_BINDINGS;
      for (const gid of ['btn1_single', 'btn1_double', 'btn1_long', 'btn2_single', 'btn2_double', 'btn2_long']) {
        const sel = document.getElementById(`selStylus_${gid}`);
        if (sel && document.activeElement !== sel && eff[gid]) {
          ensureStylusSelectHasValue(sel, eff[gid]);
        }
      }
      renderStylusGestureFeedback(safeBle.lastGesture || null);

      if (discBox) {
        const rawList = Array.isArray(safeBle.discoveredDevices) ? safeBle.discoveredDevices : [];
        const list = rawList.slice();
        const savedMac = String(cfg.lastMac || '').trim();
        const curMac = safeBle.connected ? String(safeBle.mac || '').trim() : '';
        if (savedMac && savedMac !== curMac && !list.some((d) => d && d.mac === savedMac)) {
          list.unshift({
            mac: savedMac,
            name: cfg.lastName || '已保存手写笔',
            rssi: null,
            isLikelyStylus: true,
            isSaved: true,
          });
        }
        const dSig = JSON.stringify([curMac, safeBle.connected && !safeBle.isDemo ? 1 : 0, list.map((d) => [d.mac, d.name, d.rssi, d.isLikelyStylus, d.isSaved ? 1 : 0])]);
        if (dSig !== _lastStylusBleDiscSig) {
          _lastStylusBleDiscSig = dSig;
          if (!list.length) {
            const emptyMsg = (safeBle.connected && !safeBle.isDemo)
              ? '点击右上角「扫描手写笔」搜索其他附近的 vivo / iQOO 手写笔'
              : '点击右上角「扫描手写笔」搜索附近的 vivo / iQOO 手写笔，或使用「演示模式」体验全部功能';
            setHtmlIfChanged(discBox, `<div class="empty">${emptyMsg}</div>`);
          } else {
            const html = list.map((d) => {
              const isCur = Boolean(safeBle.connected && safeBle.mac === d.mac);
              const meta = d.isSaved
                ? `上次直连 · ${d.mac}`
                : `${d.mac}${d.rssi !== null && d.rssi !== undefined ? ` · ${d.rssi} dBm` : ''}${d.isLikelyStylus ? ' · 疑似手写笔' : ''}`;
              return `<div class="tws-dev-row"><div style="min-width:0;"><div style="font-weight:500;">${escapeHtml(d.name || 'vivo/iQOO 手写笔')}</div><div class="hint" style="margin:2px 0 0;font-size:12px;">${escapeHtml(meta)}</div></div><button type="button" class="sm${isCur ? '' : ' primary'}" data-safe-action="stylus-connect" data-mac="${escapeHtml(d.mac)}" data-name="${escapeHtml(d.name || '')}">${isCur ? '已连接' : '连接'}</button></div>`;
            }).join('');
            discBox.__lastRenderedHtml = html;
            discBox.innerHTML = html;
          }
        }
      }
    }

    var _lastStylusBlePlacement = '';

    function _playStylusFlipSlide(el, prevTop) {
      if (!el || prevTop === null || typeof el.getBoundingClientRect !== 'function') return;
      const nextTop = el.getBoundingClientRect().top;
      const rawDy = prevTop - nextTop;
      if (!Number.isFinite(rawDy) || Math.abs(rawDy) < 4) return;
      const dy = Math.max(-420, Math.min(420, Math.round(rawDy)));
      if (typeof el.animate === 'function') {
        try {
          el.animate(
            [
              { transform: `translateY(${dy}px)`, opacity: 0.72 },
              { transform: 'translateY(0)', opacity: 1 },
            ],
            { duration: 360, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
          );
          return;
        } catch (_) {}
      }
      el.style.transition = 'none';
      el.style.transform = `translateY(${dy}px)`;
      void el.offsetWidth;
      el.style.transition = 'transform 360ms cubic-bezier(0.22, 1, 0.36, 1)';
      el.style.transform = 'translateY(0)';
      setTimeout(() => {
        el.style.transition = '';
        el.style.transform = '';
      }, 390);
    }

    function syncStylusBleSectionPlacement(isAdbOnlyStylus) {
      const pageEl = document.getElementById('page-stylus');
      const bleSec = document.getElementById('stylusBleSection');
      const pcWrap = document.getElementById('stylusPcOnlyControls');
      const banner = document.getElementById('stylusAdbOnlyBanner');
      const connPanel = document.getElementById('stylusConnectedPanel');
      if (!pageEl || !bleSec) return;
      const desired = isAdbOnlyStylus ? 'top' : 'bottom';
      if (_lastStylusBlePlacement === desired) return;

      const shouldAnim = Boolean(
        typeof currentPage !== 'undefined' &&
        currentPage === 'stylus' &&
        !(typeof isMotionReduced === 'function' && isMotionReduced()) &&
        _lastStylusBlePlacement !== ''
      );
      const prevBleTop = (shouldAnim && typeof bleSec.getBoundingClientRect === 'function')
        ? bleSec.getBoundingClientRect().top
        : null;
      const prevPcTop = (shouldAnim && pcWrap && typeof pcWrap.getBoundingClientRect === 'function')
        ? pcWrap.getBoundingClientRect().top
        : null;

      if (desired === 'top' && connPanel && pcWrap) {
        connPanel.insertBefore(bleSec, pcWrap);
        bleSec.style.marginTop = '0';
        bleSec.style.marginBottom = '16px';
      } else {
        pageEl.appendChild(bleSec);
        bleSec.style.marginTop = '16px';
        bleSec.style.marginBottom = '0';
      }
      _lastStylusBlePlacement = desired;

      if (shouldAnim) {
        _playStylusFlipSlide(bleSec, prevBleTop);
        if (pcWrap) _playStylusFlipSlide(pcWrap, prevPcTop);
        if (typeof animateSpringElements === 'function') {
          const targets = desired === 'top'
            ? [banner, bleSec].filter(Boolean)
            : [bleSec];
          animateSpringElements(targets);
        }
      }
    }

    function renderStylusPage() {
      const pageEl = document.getElementById('page-stylus');
      const navDot = document.getElementById('navStylusPageDot');
      const items = getConnectedStylusItems();
      const ble = getBleStylusState() || {};
      const primary = items.find((it) => it.ble) || items[0] || null;
      const isAnyConnected = Boolean(ble.connected || (primary && primary.stylus && primary.stylus.connected));
      const showPanel = Boolean(ble.connected || ble.connecting || (primary && primary.stylus && (primary.stylus.connected || primary.stylus.attached)));

      if (navDot && navDot.classList) {
        navDot.classList.toggle('on', isAnyConnected);
        navDot.classList.toggle('busy', Boolean(ble.connecting && !isAnyConnected));
      }
      if (!pageEl) return;

      const refreshBtn = document.getElementById('btnStylusPageRefresh');
      if (refreshBtn) refreshBtn.style.display = isAnyConnected ? '' : 'none';

      const alertBox = document.getElementById('stylusAlertBanner');
      const alertText = document.getElementById('stylusAlertText');
      if (alertBox && alertText) {
        if (ble.lastError) {
          alertBox.className = 'cam-alert show err';
          alertText.textContent = ble.lastError;
        } else if (ble.available === false) {
          alertBox.className = 'cam-alert show';
          alertText.textContent = '未检测到手写笔蓝牙助手 vivo-stylus-helper.exe，当前可使用「演示模式」体验全部功能。';
        } else {
          alertBox.className = 'cam-alert';
        }
      }

      const mainPanel = document.getElementById('stylusConnectedPanel');
      if (mainPanel) {
        const wasHidden = mainPanel.style.display === 'none';
        mainPanel.style.display = showPanel ? '' : 'none';
        if (wasHidden && showPanel && currentPage === 'stylus' && typeof mainPanel.querySelectorAll === 'function' && typeof animateSpringElements === 'function') {
          const revealedCards = Array.from(mainPanel.querySelectorAll('.card')).filter((el) => el && el.style && el.style.display !== 'none');
          animateSpringElements(revealedCards);
        }
      }

      const discTitle = document.getElementById('stylusDiscoveryTitle');
      if (discTitle) {
        const isAdbOnlyHint = Boolean(!ble.connected && primary && primary.stylus && (primary.stylus.connected || primary.stylus.attached));
        const nextTitle = isAdbOnlyHint
          ? '附近手写笔（BLE 免系统配对 · 点击直连电脑）'
          : (showPanel ? '切换其他附近手写笔（BLE 免系统配对）' : '附近手写笔（BLE 免系统配对）');
        if (discTitle.textContent !== nextTitle) discTitle.textContent = nextTitle;
      }

      const demoMode = isDemoMode();
      const st = primary ? primary.stylus : null;
      const pageBadge = document.getElementById('stylusPageStatusBadge');
      const heroTitle = document.getElementById('stylusHeroTitle');
      const srcPill = document.getElementById('stylusHeroSourcePill');
      const fwPill = document.getElementById('stylusHeroFwPill');
      const motionPill = document.getElementById('stylusHeroMotionPill');
      const macText = document.getElementById('stylusHeroMacText');
      const subText = document.getElementById('stylusHeroSubText');

      const batCard = document.getElementById('stylusBatCard');
      const batVal = document.getElementById('stylusBatVal');
      const batBadge = document.getElementById('stylusBatBadge');
      const batFill = document.getElementById('stylusBatFill');

      const chgCard = document.getElementById('stylusChargeCard');
      const chgVal = document.getElementById('stylusChargeVal');
      const chgBadge = document.getElementById('stylusChargeBadge');
      const chgSub = document.getElementById('stylusChargeSub');

      const telCard = document.getElementById('stylusTelemetryCard');
      const telLabel = document.getElementById('stylusTelemetryLabel');
      const telVal = document.getElementById('stylusTelemetryVal');
      const telSub = document.getElementById('stylusTelemetrySub');
      const imuTag = document.getElementById('stylusImuSupportTag');

      const pct = st && typeof st.batteryLevel === 'number' && Number.isFinite(st.batteryLevel)
        ? Math.max(0, Math.min(100, Math.round(st.batteryLevel)))
        : (typeof ble.batteryLevel === 'number' && Number.isFinite(ble.batteryLevel)
          ? Math.max(0, Math.min(100, Math.round(ble.batteryLevel)))
          : null);
      const charging = Boolean((st && st.charging) || ble.charging);
      const attached = Boolean(st && st.attached);
      const source = st ? st.source : (ble.connected ? 'ble' : '');
      const displayName = demoMode ? '手写笔' : ((st && st.name) || ble.name || ble.model || 'vivo / iQOO 手写笔');

      const isStylusDemo = Boolean(ble.isDemo && ble.connected);
      const hideStylusDemo = Boolean((isAnyConnected || ble.connecting) && !ble.isDemo);
      const demoBtn = document.getElementById('btnStylusDemo');
      const demoSel = document.getElementById('stylusDemoSelect');
      const demoBar = document.getElementById('stylusDemoSimBar');
      const demoSimTitle = document.getElementById('stylusDemoSimTitle');
      const demoPinchBtn = document.getElementById('btnStylusDemoPinch');
      const demoImuBtn = document.getElementById('btnStylusDemoImu');
      const caps = ble.capabilities || {};
      if (demoBtn) {
        demoBtn.style.display = hideStylusDemo ? 'none' : '';
        const dTxt = isStylusDemo ? '重启演示' : '演示模式';
        if (demoBtn.textContent !== dTxt) demoBtn.textContent = dTxt;
      }
      if (demoSel) {
        demoSel.style.display = hideStylusDemo ? 'none' : '';
        if (isStylusDemo && ble.demoModel && document.activeElement !== demoSel) {
          demoSel.value = ble.demoModel;
        }
      }
      if (demoBar) {
        demoBar.style.display = isStylusDemo ? '' : 'none';
      }
      if (demoSimTitle && isStylusDemo) {
        const stTxt = `当前虚拟设备：${ble.name || ble.model || '演示手写笔'}（无需蓝牙硬件即可体验全部能力）`;
        if (demoSimTitle.textContent !== stTxt) demoSimTitle.textContent = stTxt;
      }
      if (demoPinchBtn) demoPinchBtn.style.display = caps.supportsPressure ? '' : 'none';
      if (demoImuBtn) demoImuBtn.style.display = caps.supportsImu ? '' : 'none';

      const isAdbOnlyStylus = Boolean(!ble.connected && primary && primary.stylus && (primary.stylus.connected || primary.stylus.attached));
      const adbOnlyBanner = document.getElementById('stylusAdbOnlyBanner');
      const adbOnlyTitle = document.getElementById('stylusAdbOnlyTitle');
      const pcOnlyWrap = document.getElementById('stylusPcOnlyControls');
      if (adbOnlyBanner) {
        adbOnlyBanner.style.display = isAdbOnlyStylus ? '' : 'none';
      }
      if (adbOnlyTitle && isAdbOnlyStylus) {
        const hostName = (!demoMode && primary && primary.conn && primary.conn.deviceInfo && primary.conn.deviceInfo.mobileDeviceName && primary.slot !== '__ble__')
          ? primary.conn.deviceInfo.mobileDeviceName
          : '平板';
        const nextTitle = `当前手写笔正连接在「${hostName}」上，以下功能需断开平板并直连电脑后才能使用`;
        if (adbOnlyTitle.textContent !== nextTitle) adbOnlyTitle.textContent = nextTitle;
      }
      if (pcOnlyWrap) {
        if (pcOnlyWrap.classList && pcOnlyWrap.classList.toggle) {
          pcOnlyWrap.classList.toggle('stylus-pc-locked', isAdbOnlyStylus);
        }
        if (pcOnlyWrap.setAttribute) {
          pcOnlyWrap.setAttribute('aria-disabled', isAdbOnlyStylus ? 'true' : 'false');
        }
        pcOnlyWrap.inert = isAdbOnlyStylus;
      }
      syncStylusBleSectionPlacement(isAdbOnlyStylus);

      if (pageBadge) {
        const cls = `tag ${isAnyConnected ? 'ok' : (ble.connecting || ble.scanning) ? 'warn' : ''}`;
        const txt = isStylusDemo
          ? '演示模式 · 已连接'
          : ble.connected
            ? (attached ? '双通道 · 已连接' : 'BLE 已直连')
            : ble.connecting
              ? '正在连接…'
              : ble.scanning
                ? '扫描中…'
                : (st && st.connected ? '平板 ADB 已连接' : '未连接');
        if (pageBadge.className !== cls) pageBadge.className = cls;
        if (pageBadge.textContent !== txt) pageBadge.textContent = txt;
      }

      if (heroTitle && heroTitle.textContent !== displayName) heroTitle.textContent = displayName;
      if (srcPill) {
        const sMap = { dual: '电脑直连 + 平板 ADB', ble: '电脑 BLE 直连', adb: '平板 ADB 通道' };
        const sTxt = isStylusDemo ? '演示模式' : (sMap[source] || '');
        srcPill.style.display = sTxt ? '' : 'none';
        if (sTxt && srcPill.textContent !== sTxt) srcPill.textContent = sTxt;
      }
      if (fwPill) {
        const fw = demoMode ? '' : ((st && st.firmwareVersion) || ble.firmwareVersion || '');
        const fwTxt = fw ? `固件 ${fw}` : '';
        fwPill.style.display = fwTxt ? '' : 'none';
        if (fwTxt && fwPill.textContent !== fwTxt) fwPill.textContent = fwTxt;
      }
      if (motionPill) {
        const showMotion = Boolean(ble.connected);
        motionPill.style.display = showMotion ? '' : 'none';
        if (showMotion) {
          const mTxt = ble.moving ? '拿起 / 移动中' : '静置';
          if (motionPill.textContent !== mTxt) motionPill.textContent = mTxt;
        }
      }
      if (macText) {
        const mac = demoMode ? '' : ((ble.mac || (st && st.address)) || '');
        const mLine = isStylusDemo
          ? `演示虚拟设备 · ${mac}${ble.manufacturer ? ` · ${ble.manufacturer}` : ''}`
          : (mac
            ? `MAC: ${mac}${ble.manufacturer ? ` · ${ble.manufacturer}` : ''}`
            : '尚未连接手写笔，请在下方扫描并直连电脑蓝牙');
        if (macText.textContent !== mLine) macText.textContent = mLine;
      }
      if (subText) {
        const hostName = (!demoMode && primary && primary.conn && primary.conn.deviceInfo && primary.conn.deviceInfo.mobileDeviceName && primary.slot !== '__ble__')
          ? `所属平板：${primary.conn.deviceInfo.mobileDeviceName}`
          : '';
        subText.style.display = hostName ? '' : 'none';
        if (hostName && subText.textContent !== hostName) subText.textContent = hostName;
      }

      if (batCard && batCard.classList) batCard.classList.toggle('stale', pct === null);
      if (batVal) {
        const v = pct !== null ? `${pct}%` : '--';
        if (batVal.textContent !== v) batVal.textContent = v;
      }
      if (batBadge) {
        const b = charging ? '充电中 ⚡' : (pct !== null && pct <= 20 ? '低电量' : '');
        if (batBadge.textContent !== b) batBadge.textContent = b;
      }
      if (batFill && batFill.style) {
        const w = pct !== null ? `${pct}%` : '0%';
        const bg = (pct !== null && pct <= 20 && !charging) ? 'var(--md-warn)' : '';
        if (batFill.style.width !== w) batFill.style.width = w;
        if (batFill.style.background !== bg) batFill.style.background = bg;
      }

      if (chgCard && chgCard.classList) chgCard.classList.toggle('stale', !isAnyConnected && !attached);
      if (chgVal) {
        const cv = charging ? '充电中' : (attached ? '已磁吸' : (isAnyConnected ? '正常使用中' : '未连接'));
        if (chgVal.textContent !== cv) chgVal.textContent = cv;
      }
      if (chgBadge) {
        const cb = charging ? '⚡' : '';
        if (chgBadge.textContent !== cb) chgBadge.textContent = cb;
      }
      if (chgSub) {
        const cs = isStylusDemo
          ? '演示模式虚拟连接（无需蓝牙硬件）'
          : (ble.connected ? '通过电脑 WinRT BLE 直连保持控制' : (attached ? '已吸附在平板侧边' : '支持 BLE 与平板 ADB 双通道读取'));
        if (chgSub.textContent !== cs) chgSub.textContent = cs;
      }

      const hasBleTel = Boolean(ble.connected && (ble.voltageMv !== null && ble.voltageMv !== undefined));
      if (telCard && telCard.classList) telCard.classList.toggle('stale', !hasBleTel && !(st && typeof st.dailyMinBattery === 'number'));
      if (telLabel) {
        const tl = hasBleTel ? '电压 / 温度' : '当日最低电量';
        if (telLabel.textContent !== tl) telLabel.textContent = tl;
      }
      if (telVal) {
        const tv = hasBleTel
          ? `${ble.voltageMv} mV${ble.tempC !== null && ble.tempC !== undefined ? ` / ${ble.tempC}°C` : ''}`
          : (st && typeof st.dailyMinBattery === 'number' ? `${st.dailyMinBattery}%` : '--');
        if (telVal.textContent !== tv) telVal.textContent = tv;
      }
      if (telSub) {
        const ts = hasBleTel ? '实时来自 Nordic UART 遥测通道' : '直连电脑蓝牙后可接收电压与温度遥测';
        if (telSub.textContent !== ts) telSub.textContent = ts;
      }
      if (imuTag) {
        const it = ble.hasImuService ? '双按键 · 含 IMU 服务' : '双按键';
        if (imuTag.textContent !== it) imuTag.textContent = it;
      }

      renderStylusBleControls(ble);
      if (typeof renderStylusLearnSection === 'function') renderStylusLearnSection(ble);
      if (typeof renderStylusExtendedSections === 'function') renderStylusExtendedSections(ble);
    }

    var _lastStylusAppRulesSig = '';
    var _stylusPinchOptionsReady = false;

    function renderStylusExtendedSections(ble) {
      const safeBle = ble || {};
      const cfg = safeBle.config || {};
      const caps = safeBle.capabilities || {};
      const fg = safeBle.foregroundApp || {};
      const ov = safeBle.overlay || {};

      // App-aware auto switch
      const chkAutoApp = document.getElementById('chkStylusAutoAppSwitch');
      const fgBadge = document.getElementById('stylusFgAppBadge');
      const rulesBox = document.getElementById('stylusAppRulesList');
      if (chkAutoApp) chkAutoApp.checked = Boolean(cfg.autoAppSwitchEnabled);
      if (fgBadge) {
        const pName = (STYLUS_PRESET_DESCS[fg.matchedPreset] && STYLUS_PRESET_DESCS[fg.matchedPreset].tag) || fg.matchedPreset || '';
        const cls = `tag ${cfg.autoAppSwitchEnabled && fg.matchedPreset ? 'ok' : ''}`;
        const txt = !cfg.autoAppSwitchEnabled
          ? '未开启'
          : (fg.process ? `前台: ${fg.process}${pName ? ` → ${pName}` : '（默认）'}` : '监听中…');
        if (fgBadge.className !== cls) fgBadge.className = cls;
        if (fgBadge.textContent !== txt) fgBadge.textContent = txt;
      }
      if (rulesBox) {
        const rules = Array.isArray(cfg.appProfileRules) ? cfg.appProfileRules : [];
        const sig = JSON.stringify(rules.map((r) => [r.process, r.preset]));
        if (sig !== _lastStylusAppRulesSig) {
          _lastStylusAppRulesSig = sig;
          const html = rules.map((r) => {
            const pLbl = (STYLUS_PRESET_DESCS[r.preset] && STYLUS_PRESET_DESCS[r.preset].tag) || r.preset;
            return `<span class="tag" style="display:inline-flex;align-items:center;gap:5px;padding-right:6px;">${escapeHtml(r.process)} → ${escapeHtml(pLbl)}<button type="button" style="border:0;background:transparent;color:inherit;cursor:pointer;padding:0 2px;font-size:13px;line-height:1;" title="删除规则" onclick="removeStylusAppRule('${escapeHtml(r.process)}')">×</button></span>`;
          }).join('');
          rulesBox.__lastRenderedHtml = html;
          rulesBox.innerHTML = html;
        }
      }

      // Overlay & timer & IMU pointer
      const ovMode = ov.mode || 'off';
      const ovBadge = document.getElementById('stylusOverlayBadge');
      const timerBtn = document.getElementById('btnStylusTimerToggle');
      const radRng = document.getElementById('rngStylusSpotlightRadius');
      const radLbl = document.getElementById('lblStylusSpotlightRadius');
      const imuWrap = document.getElementById('stylusImuControls');
      const chkImu = document.getElementById('chkStylusImuEnable');
      const rngImu = document.getElementById('rngStylusImuSens');
      if (ovBadge) {
        const ovMap = { off: '已关闭', laser: '激光红点', spotlight: '聚光灯' };
        const txt = `${ovMap[ovMode] || '已关闭'}${ov.timerRunning ? ' · 计时中' : ''}`;
        const cls = `tag ${(ovMode !== 'off' || ov.timerRunning) ? 'ok' : ''}`;
        if (ovBadge.className !== cls) ovBadge.className = cls;
        if (ovBadge.textContent !== txt) ovBadge.textContent = txt;
      }
      if (document.querySelectorAll) {
        document.querySelectorAll('#stylusOverlaySeg [data-ov-mode]').forEach((b) => {
          if (b.classList && b.classList.toggle) b.classList.toggle('active', b.getAttribute('data-ov-mode') === ovMode);
        });
      }
      if (timerBtn) {
        const tTxt = ov.timerRunning ? '停止演讲计时器' : '开启演讲计时器';
        if (timerBtn.textContent !== tTxt) timerBtn.textContent = tTxt;
      }
      const rad = Number(cfg.overlaySpotlightRadius || ov.spotlightRadius || 120);
      if (radRng && document.activeElement !== radRng) radRng.value = String(rad);
      if (radLbl) radLbl.textContent = `${rad}px`;
      if (imuWrap) imuWrap.style.display = caps.supportsImu ? '' : 'none';
      if (chkImu) chkImu.checked = Boolean(cfg.imuPointerEnabled);
      if (rngImu && document.activeElement !== rngImu) rngImu.value = String(cfg.imuSensitivity || 5);

      // Adaptive motor & pressure hardware
      const mTag = document.getElementById('stylusCapMotorTag');
      const pTag = document.getElementById('stylusCapPressureTag');
      const iTag = document.getElementById('stylusCapImuTag');
      const unHint = document.getElementById('stylusHardwareUnsupportedHint');
      const hwCtrl = document.getElementById('stylusHardwareControls');
      const motorWrap = document.getElementById('stylusMotorWrap');
      const pressWrap = document.getElementById('stylusPressureWrap');
      if (mTag) {
        mTag.className = `tag ${caps.supportsMotor ? 'ok' : ''}`;
        mTag.textContent = `马达: ${caps.supportsMotor ? '支持' : '不支持'}`;
      }
      if (pTag) {
        pTag.className = `tag ${caps.supportsPressure ? 'ok' : ''}`;
        pTag.textContent = `压感: ${caps.supportsPressure ? '支持' : '不支持'}`;
      }
      if (iTag) {
        iTag.className = `tag ${caps.supportsImu ? 'ok' : ''}`;
        iTag.textContent = `IMU: ${caps.supportsImu ? '支持' : '不支持'}`;
      }
      const anyHw = Boolean(caps.supportsMotor || caps.supportsPressure);
      if (unHint) unHint.style.display = anyHw ? 'none' : '';
      if (hwCtrl) hwCtrl.style.display = anyHw ? '' : 'none';
      if (motorWrap) motorWrap.style.display = caps.supportsMotor ? '' : 'none';
      if (pressWrap) pressWrap.style.display = caps.supportsPressure ? '' : 'none';
      const selMotor = document.getElementById('selStylusMotorMode');
      if (selMotor && document.activeElement !== selMotor && cfg.motorMode !== undefined) selMotor.value = String(cfg.motorMode);
      const chkHap = document.getElementById('chkStylusHapticTrigger');
      if (chkHap) chkHap.checked = Boolean(cfg.hapticOnTrigger);
      const rngPress = document.getElementById('rngStylusPressureLevel');
      if (rngPress && document.activeElement !== rngPress && cfg.pressureLevel !== undefined) rngPress.value = String(cfg.pressureLevel);

      if (caps.supportsPressure) {
        const actions = (Array.isArray(safeBle.actions) && safeBle.actions.length) ? safeBle.actions : FALLBACK_STYLUS_ACTIONS;
        if (!_stylusPinchOptionsReady) {
          const optHtml = actions.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.label)}</option>`).join('');
          for (const pid of ['pinch_single', 'pinch_double', 'pinch_long']) {
            const sel = document.getElementById(`selStylusPinch_${pid}`);
            if (sel) sel.innerHTML = optHtml;
          }
          _stylusPinchOptionsReady = true;
        }
        const pb = cfg.pressureBindings || {};
        for (const pid of ['pinch_single', 'pinch_double', 'pinch_long']) {
          const sel = document.getElementById(`selStylusPinch_${pid}`);
          if (sel && document.activeElement !== sel && pb[pid]) ensureStylusSelectHasValue(sel, pb[pid]);
        }
      }
    }

    function showStylusToast(message, level = '') {
      const variant = level === 'ok' ? 'success' : level === 'err' ? 'error' : level === 'warn' ? 'warn' : '';
      showToast(message, '', null, variant);
    }

    async function updateStylusAppSwitchEnabled(enabled) {
      try {
        const res = await api('/api/stylus/app-rules', 'POST', { autoAppSwitchEnabled: Boolean(enabled) });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderStylusPage();
      } catch (err) {
        showStylusToast('切换自动预设失败：' + (err && err.message ? err.message : err), 'err');
      }
    }

    async function addStylusAppRule() {
      const inp = document.getElementById('inpStylusRuleProc');
      const sel = document.getElementById('selStylusRulePreset');
      const proc = String((inp && inp.value) || '').trim().toLowerCase().replace(/\.exe$/i, '');
      const preset = (sel && sel.value) || 'ppt';
      if (!proc) { showStylusToast('请输入进程名（例如 powerpnt）', 'err'); return; }
      const ble = getBleStylusState();
      const cur = (ble && ble.config && Array.isArray(ble.config.appProfileRules)) ? [...ble.config.appProfileRules] : [];
      const idx = cur.findIndex((r) => r.process === proc);
      if (idx >= 0) cur[idx] = { ...cur[idx], preset };
      else cur.push({ process: proc, preset, label: proc });
      try {
        const res = await api('/api/stylus/app-rules', 'POST', { appProfileRules: cur });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        if (inp) inp.value = '';
        renderStylusPage();
      } catch (err) {
        showStylusToast('添加规则失败：' + (err && err.message ? err.message : err), 'err');
      }
    }

    async function removeStylusAppRule(proc) {
      const ble = getBleStylusState();
      const cur = (ble && ble.config && Array.isArray(ble.config.appProfileRules)) ? ble.config.appProfileRules.filter((r) => r.process !== proc) : [];
      try {
        const res = await api('/api/stylus/app-rules', 'POST', { appProfileRules: cur });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderStylusPage();
      } catch (_) {}
    }

    async function setStylusOverlayMode(mode) {
      try {
        const res = await api('/api/stylus/overlay', 'POST', { mode });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderStylusPage();
      } catch (err) {
        showStylusToast('切换屏幕指示器失败：' + (err && err.message ? err.message : err), 'err');
      }
    }

    async function toggleStylusOverlayTimer() {
      const ble = getBleStylusState();
      const next = !(ble && ble.overlay && ble.overlay.timerRunning);
      try {
        const res = await api('/api/stylus/overlay', 'POST', { timerRunning: next });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderStylusPage();
      } catch (_) {}
    }

    async function setStylusSpotlightRadius(val) {
      try {
        const res = await api('/api/stylus/overlay', 'POST', { spotlightRadius: Number(val) });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderStylusPage();
      } catch (_) {}
    }

    async function recenterStylusImu() {
      try {
        await api('/api/stylus/overlay', 'POST', { recenter: true });
        showStylusToast('已回中隔空指针', 'ok');
      } catch (_) {}
    }

    async function updateStylusHardwarePatch(patch) {
      try {
        const res = await api('/api/stylus/hardware', 'POST', patch || {});
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderStylusPage();
      } catch (err) {
        showStylusToast('更新硬件参数失败：' + (err && err.message ? err.message : err), 'err');
      }
    }

    async function updateStylusPressureBinding(pinchId, actionId) {
      await updateStylusHardwarePatch({ pressureBindings: { [pinchId]: actionId } });
    }

    async function testStylusPressureGesture(pinchId) {
      const ble = getBleStylusState();
      const act = (ble && ble.config && ble.config.pressureBindings && ble.config.pressureBindings[pinchId]) || 'none';
      if (act === 'none') { showStylusToast('当前捏合手势未绑定动作'); return; }
      try {
        const res = await api('/api/stylus/test-action', 'POST', { action: act });
        if (res && res.ok) showStylusToast(`已触发：${res.label || act}`, 'ok');
        else showStylusToast((res && res.error) || '测试失败', 'err');
      } catch (_) {}
    }

    function renderStylusDetailModal(slot) {
      const items = getConnectedStylusItems();
      const ble = getBleStylusState();
      const target = items.find((it) => it.slot === slot) || (slot === '__ble__' ? items.find((it) => it.ble) : null) || null;
      const nameEl = document.getElementById('stylusModalName');
      const badgeEl = document.getElementById('stylusModalBadge');
      const pctEl = document.getElementById('stylusModalPct');
      const subEl = document.getElementById('stylusModalSub');
      const barEl = document.getElementById('stylusModalBar');
      const gridEl = document.getElementById('stylusModalGrid');
      if (!target) {
        const emptySig = `empty|${slot || ''}`;
        if (_lastStylusModalSig === emptySig) return;
        _lastStylusModalSig = emptySig;
        if (nameEl && nameEl.textContent !== '手写笔') nameEl.textContent = '手写笔';
        if (badgeEl) {
          if (badgeEl.className !== 'tag') badgeEl.className = 'tag';
          if (badgeEl.textContent !== '未连接') badgeEl.textContent = '未连接';
        }
        if (pctEl && pctEl.textContent !== '-') pctEl.textContent = '-';
        const emptySub = slot === '__ble__' ? '点击下方「扫描手写笔」直连电脑蓝牙' : '所属设备已断开或未检测到手写笔';
        if (subEl && subEl.textContent !== emptySub) subEl.textContent = emptySub;
        if (barEl && barEl.style && barEl.style.width !== '0%') barEl.style.width = '0%';
        if (gridEl) setHtmlIfChanged(gridEl, '');
        return;
      }
      const demoMode = isDemoMode();
      const st = target.stylus;
      const rawHost = (target.conn.deviceInfo && target.conn.deviceInfo.mobileDeviceName) || target.slot;
      const label = demoMode ? '手写笔' : (st.name || 'vivo 手写笔');
      const hasPct = typeof st.batteryLevel === 'number' && Number.isFinite(st.batteryLevel);
      const pct = hasPct ? Math.max(0, Math.min(100, Math.round(st.batteryLevel))) : null;
      const statusParts = [];
      if (st.source === 'dual') statusParts.push('双通道');
      else if (st.source === 'ble') statusParts.push('电脑直连');
      if (st.connected) statusParts.push('已连接');
      else if (st.bleConnecting) statusParts.push('连接中');
      if (st.attached) statusParts.push('已磁吸');
      if (st.charging) statusParts.push('充电中');
      const statusText = statusParts.length ? statusParts.join(' · ') : '未连接';
      const modalSig = JSON.stringify([
        slot,
        demoMode ? 1 : 0,
        st.source || 'adb',
        label,
        statusText,
        pct,
        st.charging ? 1 : 0,
        st.connected ? 1 : 0,
        st.attached ? 1 : 0,
        typeof st.dailyMinBattery === 'number' ? st.dailyMinBattery : null,
        st.voltageMv ?? null,
        st.tempC ?? null,
        rawHost,
        st.firmwareVersion || '',
        st.address || '',
        st.typeId || '',
        st.hasImuService ? 1 : 0,
        st.moving ? 1 : 0,
      ]);
      if (modalSig === _lastStylusModalSig) return;
      _lastStylusModalSig = modalSig;

      const nextBadgeCls = `tag ${st.connected ? 'ok' : (st.attached || st.bleConnecting) ? 'warn' : ''}`;
      const nextPctText = pct !== null ? `${pct}%${st.charging ? ' ⚡' : ''}` : '-';
      const nextSubText = demoMode ? '所属：演示设备' : (st.source === 'ble' ? '来源：电脑 WinRT BLE 直连' : `所属：${rawHost}`);
      const nextBarW = pct !== null ? `${pct}%` : '0%';
      const nextBarBg = pct !== null && pct <= 20 && !st.charging ? 'var(--md-warn)' : '';

      if (nameEl && nameEl.textContent !== label) nameEl.textContent = label;
      if (badgeEl) {
        if (badgeEl.className !== nextBadgeCls) badgeEl.className = nextBadgeCls;
        if (badgeEl.textContent !== statusText) badgeEl.textContent = statusText;
      }
      if (pctEl && pctEl.textContent !== nextPctText) pctEl.textContent = nextPctText;
      if (subEl && subEl.textContent !== nextSubText) subEl.textContent = nextSubText;
      if (barEl && barEl.style) {
        if (barEl.style.width !== nextBarW) barEl.style.width = nextBarW;
        if (barEl.style.background !== nextBarBg) barEl.style.background = nextBarBg;
      }
      if (gridEl) {
        const secondLabel = st.source === 'ble' ? '电压 / 温度' : '当日最低电量';
        const secondVal = st.source === 'ble'
          ? (st.voltageMv ? `${st.voltageMv} mV${st.tempC !== null && st.tempC !== undefined ? ` / ${st.tempC}°C` : ''}` : '-')
          : (typeof st.dailyMinBattery === 'number' ? `${st.dailyMinBattery}%` : '-');
        const sixthLabel = st.source === 'ble' ? '传感器状态' : '型号 ID';
        const sixthVal = st.source === 'ble'
          ? (st.moving ? '移动中' : '静置')
          : (demoMode ? '-' : (st.typeId || '-'));
        const rows = [
          ['连接状态', statusText],
          [secondLabel, secondVal],
          ['所属设备', demoMode ? '演示设备' : (st.source === 'ble' ? '本机电脑 BLE' : rawHost)],
          ['固件版本', demoMode ? '-' : (st.firmwareVersion || '-')],
          ['蓝牙标识', demoMode ? '-' : (st.address || '-')],
          [sixthLabel, sixthVal],
        ];
        const kids = gridEl.children;
        const canPatch = Boolean(
          kids &&
          kids.length === rows.length &&
          Array.from(kids).every((el) => (
            el &&
            el.classList &&
            el.classList.contains('info-cell') &&
            el.querySelector &&
            el.querySelector('.info-k') &&
            el.querySelector('.info-v')
          ))
        );
        if (canPatch) {
          for (let i = 0; i < rows.length; i += 1) {
            const el = kids[i];
            const kEl = el.querySelector('.info-k');
            const vEl = el.querySelector('.info-v');
            const nextK = String(rows[i][0] ?? '');
            const nextV = String(rows[i][1] ?? '');
            if (kEl && kEl.textContent !== nextK) kEl.textContent = nextK;
            if (vEl && vEl.textContent !== nextV) vEl.textContent = nextV;
          }
        } else {
          const html = rows.map(([k, v]) => `
            <div class="info-cell">
              <div class="info-k">${escapeHtml(k)}</div>
              <div class="info-v">${escapeHtml(v)}</div>
            </div>
          `).join('');
          gridEl.__lastRenderedHtml = html;
          gridEl.innerHTML = html;
        }
      }
    }

    async function loadStylusStatus() {
      const res = await api('/api/stylus/status');
      if (res && res.stylus) {
        if (!state.features) state.features = {};
        state.features.stylus = res.stylus;
      }
      renderNavStylusList();
      renderStylusPage();
      return res;
    }

    async function scanStylusBle() {
      const btn = document.getElementById('btnStylusBleScan');
      const chkAll = document.getElementById('chkStylusScanAll');
      const includeAll = Boolean(chkAll && chkAll.checked);
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/stylus/scan', 'POST', { timeoutMs: 5000, includeAll });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderNavStylusList();
        if (res && !res.ok && res.error) showStylusToast('扫描手写笔失败：' + res.error, 'err');
      } catch (err) {
        showStylusToast('扫描手写笔失败：' + (err && err.message ? err.message : err), 'err');
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    async function connectStylusDemo() {
      const sel = document.getElementById('stylusDemoSelect');
      const demoModel = (sel && sel.value) || 'vivo_pencil3';
      try {
        const res = await api('/api/stylus/connect', 'POST', { demo: true, demoModel });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderNavStylusList();
        renderStylusPage();
        showToast(`已进入 ${(res && res.stylus && res.stylus.name) || demoModel} 演示模式`, '', null, 'success');
      } catch (err) {
        showToast('进入手写笔演示模式失败：' + (err && err.message ? err.message : err), '', null, 'error');
      }
    }

    async function simulateStylusDemo(payload) {
      try {
        const res = await api('/api/stylus/demo-simulate', 'POST', payload || {});
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderNavStylusList();
        renderStylusPage();
        if (res && res.ok) {
          const kindLabelMap = {
            button: '已模拟实体按键触发',
            pressure: '已模拟笔杆捏合压感触发',
            'imu-sweep': '已启动 IMU 隔空指针轨迹演示',
            'learn-packet': '已模拟上报新按键特征码（查看学习列表）',
            'fg-app': `已模拟切换前台应用：${(payload && payload.process) || ''}`,
          };
          showToast(kindLabelMap[res.kind] || '已发送演示事件', '', null, 'success');
        } else if (res && res.error) {
          showToast(res.error, '', null, 'error');
        }
      } catch (err) {
        showToast('模拟事件失败：' + (err && err.message ? err.message : err), '', null, 'error');
      }
    }

    async function connectStylusBle(mac, name) {
      try {
        const res = await api('/api/stylus/connect', 'POST', { mac: mac || '', name: name || '' });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderNavStylusList();
        showStylusToast('手写笔 BLE 已连接', 'ok');
      } catch (err) {
        showStylusToast('连接手写笔失败：' + (err && err.message ? err.message : err), 'err');
      }
    }

    async function toggleStylusBleConnect() {
      const ble = getBleStylusState();
      if (ble && ble.connected) {
        const wasDemo = Boolean(ble.isDemo);
        try {
          const res = await api('/api/stylus/disconnect', 'POST');
          if (res && res.stylus) {
            if (!state.features) state.features = {};
            state.features.stylus = res.stylus;
          }
          renderNavStylusList();
          renderStylusPage();
          showStylusToast(wasDemo ? '已退出演示模式' : '已断开手写笔 BLE 直连');
        } catch (err) {
          showStylusToast('断开失败：' + (err && err.message ? err.message : err), 'err');
        }
      } else {
        await connectStylusBle((ble && ble.mac) || '', (ble && ble.name) || '');
      }
    }

    async function updateStylusConfigPatch(patch) {
      try {
        const res = await api('/api/stylus/config', 'POST', patch || {});
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderStylusPage();
        renderNavStylusList();
      } catch (err) {
        renderStylusPage();
        showStylusToast('保存手写笔设置失败：' + (err && err.message ? err.message : err), 'err');
      }
    }

    async function selectStylusPreset(presetId) {
      if (!state.features) state.features = {};
      if (!state.features.stylus) state.features.stylus = {};
      if (!state.features.stylus.config) state.features.stylus.config = {};
      state.features.stylus.config.preset = presetId;
      renderStylusPage();
      await updateStylusConfigPatch({ preset: presetId });
    }

    async function resetStylusCustomBindings() {
      await updateStylusConfigPatch({ preset: 'custom', customBindings: { ...STYLUS_DEFAULT_PPT_BINDINGS } });
      showStylusToast('已恢复默认自定义映射', 'ok');
    }

    async function onStylusGestureBindingChange(gestureId, actionId) {
      if (String(gestureId || '').startsWith('pinch_')) {
        await updateStylusPressureBinding(gestureId, actionId);
        return;
      }
      const ble = getBleStylusState();
      if (String(gestureId || '').startsWith('learned_')) {
        const g = (ble && Array.isArray(ble.learnedGestures))
          ? ble.learnedGestures.find((it) => it && it.id === gestureId)
          : null;
        if (!g) return;
        try {
          const res = await api('/api/stylus/learned/save', 'POST', { ...g, action: actionId });
          if (res && res.stylus) {
            if (!state.features) state.features = {};
            state.features.stylus = res.stylus;
          }
          renderStylusPage();
        } catch (err) {
          showStylusToast('保存自定义手势失败：' + (err && err.message ? err.message : err), 'err');
        }
        return;
      }
      const base = (ble && ble.effectiveBindings) ? { ...ble.effectiveBindings } : { ...STYLUS_DEFAULT_PPT_BINDINGS };
      base[gestureId] = actionId;
      if (!state.features) state.features = {};
      if (!state.features.stylus) state.features.stylus = {};
      if (!state.features.stylus.config) state.features.stylus.config = {};
      state.features.stylus.config.preset = 'custom';
      state.features.stylus.config.customBindings = base;
      state.features.stylus.effectiveBindings = base;
      await updateStylusConfigPatch({ preset: 'custom', customBindings: base });
    }

    var _stylusHotkeyCap = {
      activeGesture: '',
      recordedTokens: [],
      bound: false,
    };

    const STYLUS_GESTURE_LABELS_MAP = {
      btn1_single: '主按键 · 单击',
      btn1_double: '主按键 · 双击',
      btn1_long: '主按键 · 长按',
      btn2_single: '副按键 · 单击',
      btn2_double: '副按键 · 双击',
      btn2_long: '副按键 · 长按',
      pinch_single: '捏合 · 单击',
      pinch_double: '捏合 · 双击',
      pinch_long: '捏合 · 长按',
    };

    const STYLUS_HOTKEY_MOD_ORDER = ['CTRL', 'SHIFT', 'ALT', 'WIN'];
    const STYLUS_HOTKEY_LABELS = {
      CTRL: 'Ctrl', SHIFT: 'Shift', ALT: 'Alt', WIN: 'Win',
      PAGEDOWN: 'PageDown', PAGEUP: 'PageUp',
      LEFT: '←', RIGHT: '→', UP: '↑', DOWN: '↓',
      HOME: 'Home', END: 'End', INSERT: 'Insert', DELETE: 'Delete',
      ESC: 'Esc', SPACE: 'Space', ENTER: 'Enter', TAB: 'Tab', BACKSPACE: 'Backspace',
      CAPS_LOCK: 'CapsLock', NUM_LOCK: 'NumLock', SCROLL_LOCK: 'ScrollLock',
      PRINT_SCREEN: 'PrtSc', PAUSE: 'Pause', APPS: 'Menu',
      MULTIPLY: 'Num *', ADD: 'Num +', SUBTRACT: 'Num -', DECIMAL: 'Num .', DIVIDE: 'Num /',
      OEM_1: ';', OEM_PLUS: '=', OEM_COMMA: ',', OEM_MINUS: '-', OEM_PERIOD: '.',
      OEM_2: '/', OEM_3: '`', OEM_4: '[', OEM_5: '\\', OEM_6: ']', OEM_7: "'",
      MEDIA_PLAY_PAUSE: '播放/暂停', MEDIA_NEXT: '下一曲', MEDIA_PREV: '上一曲', MEDIA_STOP: '停止',
      VOLUME_UP: '音量+', VOLUME_DOWN: '音量-', VOLUME_MUTE: '静音',
    };

    function formatStylusHotkeyLabelClient(actionId) {
      const s = String(actionId || '');
      if (!/^hotkey:/i.test(s)) return s;
      return s.slice(7).split('+').filter(Boolean).map((tok) => {
        const u = tok.toUpperCase();
        if (Object.prototype.hasOwnProperty.call(STYLUS_HOTKEY_LABELS, u)) return STYLUS_HOTKEY_LABELS[u];
        if (/^NUMPAD(\d)$/.test(u)) return `Num ${u.slice(6)}`;
        if (/^VK_0X([0-9A-F]{2})$/.test(u)) return `0x${u.slice(5)}`;
        return u;
      }).join(' + ');
    }

    function ensureStylusSelectHasValue(sel, actionId) {
      if (!sel) return;
      const val = String(actionId || '');
      const existing = sel.querySelector ? sel.querySelector('option[data-custom-hotkey="1"]') : null;
      if (/^hotkey:/i.test(val)) {
        const label = `快捷键：${formatStylusHotkeyLabelClient(val)}`;
        if (existing) {
          if (existing.value !== val) existing.value = val;
          if (existing.textContent !== label) existing.textContent = label;
        } else {
          const opt = document.createElement('option');
          opt.setAttribute('data-custom-hotkey', '1');
          opt.value = val;
          opt.textContent = label;
          sel.appendChild(opt);
        }
      } else if (existing && existing.parentNode) {
        existing.parentNode.removeChild(existing);
      }
      if (sel.value !== val) sel.value = val;
    }

    function mapKeyboardEventToStylusToken(ev) {
      if (!ev) return '';
      const code = String(ev.code || '');
      const key = String(ev.key || '');
      if (/^Key([A-Z])$/.test(code)) return code.slice(3);
      if (/^Digit([0-9])$/.test(code)) return code.slice(5);
      if (/^Numpad([0-9])$/.test(code)) return `NUMPAD${code.slice(6)}`;
      if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
      const codeMap = {
        ControlLeft: 'CTRL', ControlRight: 'CTRL',
        ShiftLeft: 'SHIFT', ShiftRight: 'SHIFT',
        AltLeft: 'ALT', AltRight: 'ALT',
        MetaLeft: 'WIN', MetaRight: 'WIN',
        Escape: 'ESC', Space: 'SPACE', Enter: 'ENTER', NumpadEnter: 'ENTER',
        Tab: 'TAB', Backspace: 'BACKSPACE',
        ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT',
        PageUp: 'PAGEUP', PageDown: 'PAGEDOWN', Home: 'HOME', End: 'END',
        Insert: 'INSERT', Delete: 'DELETE',
        CapsLock: 'CAPS_LOCK', NumLock: 'NUM_LOCK', ScrollLock: 'SCROLL_LOCK',
        PrintScreen: 'PRINT_SCREEN', Pause: 'PAUSE', ContextMenu: 'APPS',
        NumpadMultiply: 'MULTIPLY', NumpadAdd: 'ADD', NumpadSubtract: 'SUBTRACT',
        NumpadDecimal: 'DECIMAL', NumpadDivide: 'DIVIDE',
        Semicolon: 'OEM_1', Equal: 'OEM_PLUS', Comma: 'OEM_COMMA',
        Minus: 'OEM_MINUS', Period: 'OEM_PERIOD', Slash: 'OEM_2',
        Backquote: 'OEM_3', BracketLeft: 'OEM_4', Backslash: 'OEM_5',
        BracketRight: 'OEM_6', Quote: 'OEM_7',
        MediaPlayPause: 'MEDIA_PLAY_PAUSE', MediaTrackNext: 'MEDIA_NEXT',
        MediaTrackPrevious: 'MEDIA_PREV', MediaStop: 'MEDIA_STOP',
        AudioVolumeUp: 'VOLUME_UP', AudioVolumeDown: 'VOLUME_DOWN', AudioVolumeMute: 'VOLUME_MUTE',
      };
      if (codeMap[code]) return codeMap[code];
      const upperKey = key.toUpperCase();
      if (upperKey === 'CONTROL') return 'CTRL';
      if (upperKey === 'META') return 'WIN';
      if (/^[A-Z0-9]$/.test(upperKey)) return upperKey;
      if (/^F([1-9]|1[0-9]|2[0-4])$/.test(upperKey)) return upperKey;
      return '';
    }

    function orderStylusHotkeyTokens(tokens) {
      const seen = new Set();
      const mods = [];
      const keys = [];
      for (const t of tokens || []) {
        if (!t || seen.has(t)) continue;
        seen.add(t);
        if (STYLUS_HOTKEY_MOD_ORDER.includes(t)) mods.push(t);
        else keys.push(t);
        if (mods.length + keys.length >= 6) break;
      }
      mods.sort((a, b) => STYLUS_HOTKEY_MOD_ORDER.indexOf(a) - STYLUS_HOTKEY_MOD_ORDER.indexOf(b));
      return [...mods, ...keys];
    }

    function getStylusGestureLabelAny(gestureId) {
      if (STYLUS_GESTURE_LABELS_MAP[gestureId]) return STYLUS_GESTURE_LABELS_MAP[gestureId];
      const ble = getBleStylusState();
      const found = (ble && Array.isArray(ble.learnedGestures))
        ? ble.learnedGestures.find((it) => it && it.id === gestureId)
        : null;
      return found ? found.label : gestureId;
    }

    function renderStylusCaptureBar() {
      const bar = document.getElementById('stylusHotkeyCaptureBar');
      const hint = document.getElementById('stylusCaptureHint');
      const preview = document.getElementById('stylusCapturePreview');
      const undoBtn = document.getElementById('btnStylusCapUndo');
      const clearBtn = document.getElementById('btnStylusCapClear');
      const confirmBtn = document.getElementById('btnStylusCapConfirm');
      const active = Boolean(_stylusHotkeyCap.activeGesture);
      const tokens = orderStylusHotkeyTokens(_stylusHotkeyCap.recordedTokens);
      if (bar && bar.classList) bar.classList.toggle('active', active);
      const recBtns = document.querySelectorAll ? document.querySelectorAll('.stylus-rec-btn[id^="btnStylusRec_"]') : [];
      if (recBtns && recBtns.forEach) {
        recBtns.forEach((btn) => {
          const gid = btn.id.slice('btnStylusRec_'.length);
          const isRec = _stylusHotkeyCap.activeGesture === gid;
          if (btn.classList) btn.classList.toggle('recording', isRec);
          const txt = isRec ? '取消' : '录键';
          if (btn.textContent !== txt) btn.textContent = txt;
        });
      }
      if (hint && active) {
        const gLabel = getStylusGestureLabelAny(_stylusHotkeyCap.activeGesture);
        hint.textContent = `正在录制「${gLabel}」快捷键：请逐个按下按键（最多 6 个），按完点击「确认保存」`;
      }
      if (undoBtn) undoBtn.disabled = tokens.length === 0;
      if (clearBtn) clearBtn.disabled = tokens.length === 0;
      if (confirmBtn) confirmBtn.disabled = tokens.length === 0;
      if (preview && active) {
        if (!tokens.length) {
          preview.innerHTML = '等待按键…（可逐个按下，如先按 Ctrl 再按 C）';
        } else {
          const pills = tokens.map((tok, i) => {
            const lbl = formatStylusHotkeyLabelClient(`hotkey:${tok}`);
            const sep = i > 0 ? '<span class="stylus-cap-plus">+</span>' : '';
            const safeTok = escapeHtml(tok);
            return `${sep}<span class="stylus-cap-key"><span>${escapeHtml(lbl)}</span><button type="button" class="stylus-cap-key-del" title="移除此键" onclick="removeStylusCaptureToken('${safeTok}')">×</button></span>`;
          }).join('');
          preview.innerHTML = `<span class="stylus-cap-keys">${pills}</span>`;
        }
      }
      if (document.querySelectorAll) {
        document.querySelectorAll('#stylusHotkeyCaptureBar [data-cap-mod]').forEach((chip) => {
          const m = chip.getAttribute('data-cap-mod');
          if (chip.classList) chip.classList.toggle('active', tokens.includes(m));
        });
      }
    }

    function removeStylusCaptureToken(tok) {
      if (!_stylusHotkeyCap.activeGesture) return;
      _stylusHotkeyCap.recordedTokens = _stylusHotkeyCap.recordedTokens.filter((t) => t !== tok);
      renderStylusCaptureBar();
    }

    function undoStylusCaptureLastKey() {
      if (!_stylusHotkeyCap.activeGesture || !_stylusHotkeyCap.recordedTokens.length) return;
      _stylusHotkeyCap.recordedTokens = _stylusHotkeyCap.recordedTokens.slice(0, -1);
      renderStylusCaptureBar();
    }

    function clearStylusCaptureKeys() {
      if (!_stylusHotkeyCap.activeGesture) return;
      _stylusHotkeyCap.recordedTokens = [];
      renderStylusCaptureBar();
    }

    function confirmStylusCapturedHotkey() {
      const gid = _stylusHotkeyCap.activeGesture;
      const merged = orderStylusHotkeyTokens(_stylusHotkeyCap.recordedTokens);
      if (!gid || !merged.length) return;
      const actionId = `hotkey:${merged.join('+')}`;
      cancelStylusHotkeyCapture();
      onStylusGestureBindingChange(gid, actionId).then(() => {
        showStylusToast(`已绑定自定义快捷键：${formatStylusHotkeyLabelClient(actionId)}`, 'ok');
      }).catch(() => {});
    }

    function _onStylusCaptureKeyDown(ev) {
      if (!_stylusHotkeyCap.activeGesture) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.repeat) return;
      const tok = mapKeyboardEventToStylusToken(ev);
      if (!tok) return;
      if (!_stylusHotkeyCap.recordedTokens.includes(tok) && _stylusHotkeyCap.recordedTokens.length < 6) {
        _stylusHotkeyCap.recordedTokens = orderStylusHotkeyTokens([..._stylusHotkeyCap.recordedTokens, tok]);
      }
      renderStylusCaptureBar();
    }

    function _onStylusCaptureKeyUp(ev) {
      if (!_stylusHotkeyCap.activeGesture) return;
      ev.preventDefault();
      ev.stopPropagation();
    }

    function toggleStylusCapturePresetMod(mod) {
      if (!_stylusHotkeyCap.activeGesture) return;
      if (_stylusHotkeyCap.recordedTokens.includes(mod)) {
        _stylusHotkeyCap.recordedTokens = _stylusHotkeyCap.recordedTokens.filter((t) => t !== mod);
      } else if (_stylusHotkeyCap.recordedTokens.length < 6) {
        _stylusHotkeyCap.recordedTokens = orderStylusHotkeyTokens([..._stylusHotkeyCap.recordedTokens, mod]);
      }
      renderStylusCaptureBar();
    }

    function toggleStylusHotkeyCapture(gestureId) {
      if (_stylusHotkeyCap.activeGesture === gestureId) {
        cancelStylusHotkeyCapture();
        return;
      }
      if (typeof document !== 'undefined' && document.activeElement && typeof document.activeElement.blur === 'function') {
        try { document.activeElement.blur(); } catch (_) {}
      }
      _stylusHotkeyCap.activeGesture = String(gestureId || '');
      _stylusHotkeyCap.recordedTokens = [];
      if (!_stylusHotkeyCap.bound && typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('keydown', _onStylusCaptureKeyDown, true);
        window.addEventListener('keyup', _onStylusCaptureKeyUp, true);
        _stylusHotkeyCap.bound = true;
      }
      renderStylusCaptureBar();
      const bar = document.getElementById('stylusHotkeyCaptureBar');
      if (bar && typeof bar.scrollIntoView === 'function') {
        try { bar.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (_) {}
      }
    }

    function cancelStylusHotkeyCapture() {
      _stylusHotkeyCap.activeGesture = '';
      _stylusHotkeyCap.recordedTokens = [];
      if (_stylusHotkeyCap.bound && typeof window !== 'undefined' && window.removeEventListener) {
        window.removeEventListener('keydown', _onStylusCaptureKeyDown, true);
        window.removeEventListener('keyup', _onStylusCaptureKeyUp, true);
        _stylusHotkeyCap.bound = false;
      }
      renderStylusCaptureBar();
    }

    var _lastStylusLearnEventsSig = '';
    var _lastStylusLearnedSig = '';

    function shortStylusUuid(u) {
      const s = String(u || '');
      return s.length >= 8 ? s.slice(0, 8) : s;
    }

    function renderStylusLearnSection(ble) {
      const safeBle = ble || {};
      const learn = safeBle.learn || {};
      const badge = document.getElementById('stylusLearnBadge');
      const toggleBtn = document.getElementById('btnStylusLearnToggle');
      const panel = document.getElementById('stylusLearnPanel');
      const subInfo = document.getElementById('stylusLearnSubInfo');
      const evBox = document.getElementById('stylusLearnEventList');
      const formActionSel = document.getElementById('selStylusLearnAction');
      const learnedBox = document.getElementById('stylusLearnedList');
      if (!badge && !evBox && !learnedBox) return;

      const actions = (Array.isArray(safeBle.actions) && safeBle.actions.length) ? safeBle.actions : FALLBACK_STYLUS_ACTIONS;
      if (formActionSel && !formActionSel.options.length) {
        formActionSel.innerHTML = actions.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.label)}</option>`).join('');
        formActionSel.value = 'next_page';
      }

      const active = Boolean(learn.active);
      if (badge) {
        const cls = `tag ${active ? 'warn' : ''}`;
        const txt = active ? '识别中 · 已暂停按键触发' : '未开启';
        if (badge.className !== cls) badge.className = cls;
        if (badge.textContent !== txt) badge.textContent = txt;
      }
      if (toggleBtn) {
        const bTxt = active ? '停止识别' : '开始识别按键';
        if (toggleBtn.textContent !== bTxt) toggleBtn.textContent = bTxt;
      }
      const events = Array.isArray(learn.events) ? learn.events : [];
      if (panel) {
        panel.style.display = (active || events.length > 0) ? '' : 'none';
      }
      if (subInfo) {
        const subCount = Array.isArray(learn.subscribedChars) ? learn.subscribedChars.length : 0;
        const infoTxt = safeBle.connected
          ? (active ? `已监听 ${subCount || '全部'} 个 Notify 特征，请按一下手写笔按键…` : `共保留 ${events.length} 条最近捕获`)
          : '提示：请先在下方连接一台 BLE 手写笔再点击「开始识别按键」';
        if (subInfo.textContent !== infoTxt) subInfo.textContent = infoTxt;
      }

      if (evBox) {
        const evSig = JSON.stringify(events.map((e) => [e.charUuid, e.hex, e.count, e.muted ? 1 : 0, e.matchedGestureLabel || '']));
        if (evSig !== _lastStylusLearnEventsSig) {
          _lastStylusLearnEventsSig = evSig;
          if (!events.length) {
            setHtmlIfChanged(evBox, '<div class="empty">暂未捕获到原始 Notify 数据，请按一下手写笔上的按键</div>');
          } else {
            const html = events.map((e) => {
              const cls = `stylus-learn-ev${e.muted ? ' muted' : ''}`;
              const shortC = shortStylusUuid(e.charUuid);
              const tags = [];
              if (e.muted) tags.push('<span class="tag">已屏蔽</span>');
              if (e.matchedGestureLabel) tags.push(`<span class="tag ok">${escapeHtml(e.matchedGestureLabel)}</span>`);
              return `<div class="${cls}"><div class="row" style="gap:6px;align-items:center;flex-wrap:wrap;"><span class="stylus-code-pill">${escapeHtml(shortC)}</span><span class="stylus-code-pill">0x${escapeHtml(e.hex)}</span><span class="hint" style="margin:0;">×${Number(e.count) || 1}</span>${tags.join('')}</div><div class="row" style="gap:6px;flex-wrap:wrap;"><button type="button" class="sm primary" style="height:24px;padding:0 9px;font-size:12px;" onclick="pickStylusLearnEvent('${escapeHtml(e.charUuid)}','${escapeHtml(e.hex)}')">选用此码</button><button type="button" class="sm" style="height:24px;padding:0 9px;font-size:12px;" onclick="ignoreStylusLearnPayload('${escapeHtml(e.charUuid)}','${escapeHtml(e.hex)}')">${e.muted ? '取消屏蔽' : '忽略此码'}</button><button type="button" class="sm" style="height:24px;padding:0 9px;font-size:12px;" onclick="ignoreStylusLearnChar('${escapeHtml(e.charUuid)}')">屏蔽通道</button></div></div>`;
            }).join('');
            evBox.__lastRenderedHtml = html;
            evBox.innerHTML = html;
          }
        }
      }

      if (learnedBox) {
        const list = Array.isArray(safeBle.learnedGestures) ? safeBle.learnedGestures : [];
        const lSig = JSON.stringify(list.map((g) => [g.id, g.label, g.charUuid, g.matchHex, g.action]));
        if (lSig !== _lastStylusLearnedSig) {
          _lastStylusLearnedSig = lSig;
          if (!list.length) {
            setHtmlIfChanged(learnedBox, '<div class="hint" style="margin:0;">暂无自定义学习手势，识别按键后点击「添加手势」即可出现在此处。</div>');
          } else {
            const optHtml = actions.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.label)}</option>`).join('');
            const html = list.map((g) => `<div class="stylus-learned-row" data-learned-id="${escapeHtml(g.id)}"><div style="min-width:0;"><div style="font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(g.label)}">${escapeHtml(g.label)}</div><div class="hint" style="margin:0;font-size:11px;">${escapeHtml(shortStylusUuid(g.charUuid))}:0x${escapeHtml(g.matchHex)}</div></div><select id="selStylus_${escapeHtml(g.id)}" onchange="onStylusGestureBindingChange('${escapeHtml(g.id)}', this.value)">${optHtml}</select><button id="btnStylusRec_${escapeHtml(g.id)}" type="button" class="sm stylus-rec-btn" onclick="toggleStylusHotkeyCapture('${escapeHtml(g.id)}')">录键</button><button type="button" class="sm" onclick="testStylusGesture('${escapeHtml(g.id)}')">测试</button><button type="button" class="sm danger" onclick="deleteLearnedStylusGesture('${escapeHtml(g.id)}')">删除</button></div>`).join('');
            learnedBox.__lastRenderedHtml = html;
            learnedBox.innerHTML = html;
            for (const g of list) {
              const sel = document.getElementById(`selStylus_${g.id}`);
              if (sel) ensureStylusSelectHasValue(sel, g.action);
            }
          }
        } else {
          for (const g of list) {
            const sel = document.getElementById(`selStylus_${g.id}`);
            if (sel && document.activeElement !== sel) ensureStylusSelectHasValue(sel, g.action);
          }
        }
      }
    }

    async function toggleStylusLearnMode() {
      const ble = getBleStylusState();
      const next = !(ble && ble.learn && ble.learn.active);
      if (next && !(ble && ble.connected)) {
        showStylusToast('请先连接一台 BLE 手写笔设备后再开始识别', 'err');
        return;
      }
      try {
        const res = await api('/api/stylus/learn', 'POST', { active: next });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderStylusPage();
        showStylusToast(next ? '已开启学习模式，请按一下手写笔按键' : '已退出学习模式', 'ok');
      } catch (err) {
        showStylusToast('切换学习模式失败：' + (err && err.message ? err.message : err), 'err');
      }
    }

    async function clearStylusLearnEvents() {
      try {
        const res = await api('/api/stylus/learn', 'POST', { clear: true });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderStylusLearnSection(getBleStylusState());
      } catch (_) {}
    }

    function pickStylusLearnEvent(charUuid, hex) {
      const c = document.getElementById('inpStylusLearnChar');
      const h = document.getElementById('inpStylusLearnHex');
      const l = document.getElementById('inpStylusLearnLabel');
      if (c) c.value = charUuid;
      if (h) h.value = hex;
      if (l && !l.value.trim()) l.value = `新按键 0x${hex}`;
      if (l && l.focus) l.focus();
    }

    async function ignoreStylusLearnPayload(charUuid, hex) {
      const ble = getBleStylusState();
      const key = `${String(charUuid || '').toLowerCase()}:${String(hex || '').toUpperCase()}`;
      const exists = Boolean(ble && ble.config && Array.isArray(ble.config.ignoredLearnPayloads) && ble.config.ignoredLearnPayloads.includes(key));
      try {
        const res = await api('/api/stylus/learn/ignore', 'POST', { charUuid, hex, remove: exists });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderStylusLearnSection(getBleStylusState());
      } catch (_) {}
    }

    async function ignoreStylusLearnChar(charUuid) {
      const ble = getBleStylusState();
      const norm = String(charUuid || '').toLowerCase();
      const exists = Boolean(ble && ble.config && Array.isArray(ble.config.ignoredLearnChars) && ble.config.ignoredLearnChars.includes(norm));
      try {
        const res = await api('/api/stylus/learn/ignore', 'POST', { charUuid: norm, remove: exists });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderStylusLearnSection(getBleStylusState());
        showStylusToast(exists ? '已取消屏蔽该特征通道' : '已屏蔽该特征通道', 'ok');
      } catch (_) {}
    }

    async function resetStylusLearnIgnores() {
      try {
        const res = await api('/api/stylus/learn/ignore', 'POST', { reset: true });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderStylusLearnSection(getBleStylusState());
        showStylusToast('已恢复默认屏蔽规则', 'ok');
      } catch (_) {}
    }

    async function saveLearnedStylusGesture() {
      const label = (document.getElementById('inpStylusLearnLabel') || {}).value || '';
      const charUuid = (document.getElementById('inpStylusLearnChar') || {}).value || '';
      const matchHex = (document.getElementById('inpStylusLearnHex') || {}).value || '';
      const action = (document.getElementById('selStylusLearnAction') || {}).value || 'next_page';
      try {
        const res = await api('/api/stylus/learned/save', 'POST', { label, charUuid, matchHex, action });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        if (res && res.ok) {
          const lEl = document.getElementById('inpStylusLearnLabel');
          const hEl = document.getElementById('inpStylusLearnHex');
          if (lEl) lEl.value = '';
          if (hEl) hEl.value = '';
          renderStylusLearnSection(getBleStylusState());
          showStylusToast(`已添加自定义手势：${(res.gesture && res.gesture.label) || label}`, 'ok');
        } else {
          showStylusToast((res && res.error) || '添加失败，请检查特征 UUID 与 Hex', 'err');
        }
      } catch (err) {
        showStylusToast('添加失败：' + (err && err.message ? err.message : err), 'err');
      }
    }

    async function deleteLearnedStylusGesture(id) {
      try {
        const res = await api('/api/stylus/learned/delete', 'POST', { id });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderStylusLearnSection(getBleStylusState());
        showStylusToast('已删除自定义手势');
      } catch (err) {
        showStylusToast('删除失败：' + (err && err.message ? err.message : err), 'err');
      }
    }

    async function exportStylusProfile() {
      try {
        const res = await api('/api/stylus/profile/export');
        const profile = (res && res.profile) || null;
        if (!profile) throw new Error('导出数据为空');
        const blob = new Blob([JSON.stringify(profile, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `stylus-profile-${(profile.model || 'custom').replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showStylusToast('已导出手写笔配置文件', 'ok');
      } catch (err) {
        showStylusToast('导出失败：' + (err && err.message ? err.message : err), 'err');
      }
    }

    function triggerImportStylusProfile() {
      const inp = document.getElementById('stylusImportFile');
      if (inp) {
        inp.value = '';
        inp.click();
      }
    }

    async function handleImportStylusProfileFile(inp) {
      const file = inp && inp.files && inp.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const res = await api('/api/stylus/profile/import', 'POST', { profile: parsed });
        if (res && res.stylus) {
          if (!state.features) state.features = {};
          state.features.stylus = res.stylus;
        }
        renderStylusPage();
        showStylusToast(`已导入配置（含 ${res.importedCount || 0} 条自定义手势）`, 'ok');
      } catch (err) {
        showStylusToast('导入配置失败：' + (err && err.message ? err.message : err), 'err');
      }
    }

    async function testStylusGesture(gestureId) {
      const ble = getBleStylusState();
      let act = '';
      if (String(gestureId || '').startsWith('learned_')) {
        const g = (ble && Array.isArray(ble.learnedGestures))
          ? ble.learnedGestures.find((it) => it && it.id === gestureId)
          : null;
        act = (g && g.action) || 'none';
      } else {
        act = (ble && ble.effectiveBindings && ble.effectiveBindings[gestureId]) || STYLUS_DEFAULT_PPT_BINDINGS[gestureId] || 'none';
      }
      if (act === 'none') {
        showStylusToast('当前手势未绑定动作');
        return;
      }
      try {
        const res = await api('/api/stylus/test-action', 'POST', { action: act });
        if (res && res.ok) showStylusToast(`已发送测试动作：${res.label || act}`, 'ok');
        else showStylusToast((res && res.error) || '测试失败', 'err');
      } catch (err) {
        showStylusToast('测试失败：' + (err && err.message ? err.message : err), 'err');
      }
    }

    async function refreshStylusPage() {
      const btn = document.getElementById('btnStylusPageRefresh');
      if (btn) btn.disabled = true;
      try {
        const tasks = [loadStylusStatus().catch(() => {})];
        const ble = getBleStylusState();
        if (ble && ble.connected) {
          tasks.push(api('/api/stylus/refresh', 'POST').then((res) => {
            if (res && res.stylus) {
              if (!state.features) state.features = {};
              state.features.stylus = res.stylus;
            }
          }).catch(() => {}));
        }
        const adbItems = getConnectedStylusItems().filter((it) => it.slot && it.slot !== '__ble__');
        if (adbItems.length) {
          tasks.push(api('/api/adb/stylus/refresh', 'POST', { slot: adbItems[0].slot }).then((res) => {
            if (res && res.connections && typeof renderConnections === 'function') {
              renderConnections(res.connections);
            }
          }).catch(() => {}));
        }
        await Promise.all(tasks);
        renderNavStylusList();
        renderStylusPage();
      } catch (err) {
        showStylusToast('刷新手写笔失败：' + (err && err.message ? err.message : err), 'err');
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    function openStylusDetailModal(slot) {
      _stylusModalSlot = String(slot || '');
      _lastStylusModalSig = '';
      _lastStylusBleDiscSig = '';
      renderStylusDetailModal(_stylusModalSlot);
      openModalEl('stylusDetailModal');
    }

    function closeStylusDetailModal() {
      _stylusModalSlot = '';
      _lastStylusModalSig = '';
      closeModalEl('stylusDetailModal');
    }

    async function refreshStylusStatusFromModal() {
      const btn = document.getElementById('btnStylusRefresh');
      if (btn) btn.disabled = true;
      try {
        const tasks = [];
        if (_stylusModalSlot && _stylusModalSlot !== '__ble__') {
          tasks.push(api('/api/adb/stylus/refresh', 'POST', { slot: _stylusModalSlot }).then((res) => {
            if (res && res.connections && typeof renderConnections === 'function') {
              renderConnections(res.connections);
            }
          }));
        }
        const ble = getBleStylusState();
        if (ble && ble.connected) {
          tasks.push(api('/api/stylus/refresh', 'POST').then((res) => {
            if (res && res.stylus) {
              if (!state.features) state.features = {};
              state.features.stylus = res.stylus;
            }
          }));
        }
        await Promise.all(tasks);
        if (_stylusModalSlot) renderStylusDetailModal(_stylusModalSlot);
      } catch (err) {
        showStylusToast('刷新手写笔失败：' + (err && err.message ? err.message : err), 'err');
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    function renderEarbudsPage() {
      const tws = (state.features && state.features.tws) || {};
      const dot = document.getElementById('navEarbudsDot');
      if (dot) {
        dot.classList.toggle('on', Boolean(tws.connected));
        dot.classList.toggle('busy', Boolean(tws.connecting && !tws.connected));
      }

      // 侧边栏「设备」列表显示已连接 / 连接中的耳机，点击直接跳转到耳机专区
      const demoMode = isDemoMode();
      const navEarbudList = document.getElementById('navEarbudList');
      if (navEarbudList) {
        if (tws.connected || tws.connecting) {
          const dev = tws.device || {};
          const isDemoEarbud = Boolean(dev.isDemo);
          const label = demoMode && !isDemoEarbud ? '蓝牙耳机' : (dev.displayName || dev.name || '蓝牙耳机');
          const ebSig = `${demoMode ? '1' : '0'}|${isDemoEarbud ? 'd' : 'r'}|${dev.mac || ''}|${label}|${tws.connected ? 'on' : 'busy'}`;
          if (ebSig !== prevNavEarbudSig) {
            const isNewEb = !prevNavEarbudSig;
            const justEbConn = Boolean(tws.connected) && !prevNavEarbudConnected;
            const animCls = `${isNewEb ? ' nav-enter' : ''}${justEbConn ? ' nav-just-connected' : ''}`;
            const dotCls = `nav-dot ${tws.connected ? 'on' : 'busy'}`;
            const ebTip = `${label} · ${tws.connected ? '蓝牙已连接' : '连接中'}`;
            navEarbudList.innerHTML = `<button class="nav${animCls}" data-page="earbuds" data-full-name="${escapeHtml(label)}" data-tip="${escapeHtml(ebTip)}" onclick="openAppPage('earbuds')"><svg class="ic"><use href="#i-earbuds"/></svg><span class="grow">${escapeHtml(label)}</span><span class="${dotCls}"></span></button>`;
            scheduleNavAnimCleanup(navEarbudList);
            prevNavEarbudSig = ebSig;
          }
          prevNavEarbudConnected = Boolean(tws.connected);
        } else {
          if (prevNavEarbudSig) {
            navEarbudList.innerHTML = '';
            prevNavEarbudSig = '';
          }
          prevNavEarbudConnected = false;
        }
        syncNav();
      }

      const badge = document.getElementById('twsStatusBadge');
      if (badge) {
        badge.textContent = tws.statusText || (tws.connected ? '已连接' : '未连接');
        badge.className = `tag ${tws.connected ? 'ok' : tws.connecting ? 'warn' : ''}`;
      }

      const btnRefresh = document.getElementById('btnTwsRefresh');
      const btnDisconnect = document.getElementById('btnTwsDisconnect');
      const selDemo = document.getElementById('twsDemoSelect');
      const btnDemo = document.getElementById('btnTwsDemo');
      const isDemoEarbud = Boolean(tws.device && tws.device.isDemo);
      const hideTwsDemo = Boolean((tws.connected || tws.connecting) && !isDemoEarbud);
      if (btnRefresh) btnRefresh.style.display = tws.connected ? '' : 'none';
      if (btnDisconnect) btnDisconnect.style.display = tws.connected || tws.connecting ? '' : 'none';
      if (selDemo) selDemo.style.display = hideTwsDemo ? 'none' : '';
      if (btnDemo) {
        btnDemo.style.display = hideTwsDemo ? 'none' : '';
        btnDemo.textContent = isDemoEarbud && tws.connected ? '重启演示' : '演示模式';
      }

      const alertBox = document.getElementById('twsAlertBanner');
      const alertText = document.getElementById('twsAlertText');
      if (alertBox && alertText) {
        if (tws.lastError) {
          alertBox.className = 'cam-alert show err';
          alertText.textContent = tws.lastError;
        } else if (tws.platformSupported === false) {
          alertBox.className = 'cam-alert show';
          alertText.textContent = 'Windows 原生蓝牙控制仅支持 Windows 平台，当前可使用「演示模式」体验全部交互界面。';
        } else {
          alertBox.className = 'cam-alert';
        }
      }

      const mainPanel = document.getElementById('twsConnectedPanel');
      if (mainPanel) {
        const wasHidden = mainPanel.style.display === 'none';
        const showPanel = Boolean(tws.connected || tws.connecting);
        mainPanel.style.display = showPanel ? '' : 'none';
        if (wasHidden && showPanel && currentPage === 'earbuds' && typeof mainPanel.querySelectorAll === 'function') {
          const revealedCards = Array.from(mainPanel.querySelectorAll('.card')).filter((el) => el && el.style && el.style.display !== 'none');
          animateSpringElements(revealedCards);
        }
      }

      const discTitle = document.getElementById('twsDiscoveryTitle');
      if (discTitle) {
        discTitle.textContent = tws.connected || tws.connecting ? '切换其他已配对耳机' : '已配对支持耳机（vivo / 华为 / OPPO 系）';
      }

      const radioSummary = document.getElementById('twsRadioSummary');
      if (radioSummary) {
        const radios = Array.isArray(tws.localRadios) ? tws.localRadios : [];
        if (demoMode && radios.length) {
          radioSummary.textContent = '本机蓝牙已就绪（演示模式已隐藏适配器信息）';
        } else {
          radioSummary.textContent = radios.length
            ? `本机蓝牙：${radios.map((r) => r.name || r.mac).join(' / ')}`
            : '若未检测到本机蓝牙或未打开，请检查 Windows 蓝牙开关';
        }
      }

      if (tws.connected || tws.connecting) {
        const dev = tws.device || {};
        const isDemoEarbud = Boolean(dev.isDemo);
        const maskThisEarbud = demoMode && !isDemoEarbud;
        const art = document.getElementById('twsArtIcon');
        if (art) {
          art.innerHTML = dev.isHeadphones
            ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 1a9 9 0 0 0-9 9v7c0 1.66 1.34 3 3 3h3v-8H5v-2c0-3.87 3.13-7 7-7s7 3.13 7 7v2h-4v8h3c1.66 0 3-1.34 3-3v-7a9 9 0 0 0-9-9z"/></svg>'
            : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5a3.5 3.5 0 0 0-3.5 3.5v2.2a2.8 2.8 0 0 0 2 2.68V19a1.5 1.5 0 0 0 3 0v-6.5h-1a1.5 1.5 0 0 1-1.5-1.5V8.5a1.5 1.5 0 0 1 3 0V11h2V8.5A3.5 3.5 0 0 0 7 5zm10 0a3.5 3.5 0 0 0-3.5 3.5V11h2V8.5a1.5 1.5 0 0 1 3 0V11a1.5 1.5 0 0 1-1.5 1.5h-1V19a1.5 1.5 0 0 0 3 0v-5.62a2.8 2.8 0 0 0 2-2.68V8.5A3.5 3.5 0 0 0 17 5z"/></svg>';
        }
        const titleEl = document.getElementById('twsDeviceTitle');
        if (titleEl) titleEl.textContent = maskThisEarbud ? '蓝牙耳机' : (dev.displayName || dev.name || '蓝牙耳机');
        const brandPill = document.getElementById('twsBrandPill');
        if (brandPill) {
          brandPill.style.display = tws.brandLabel ? '' : 'none';
          brandPill.textContent = tws.brandLabel || '';
        }
        const hifiPill = document.getElementById('twsHiFiPill');
        if (hifiPill) {
          hifiPill.style.display = tws.isHiFi ? '' : 'none';
          hifiPill.textContent = tws.hardwareProject ? `Hi-Fi · ${tws.hardwareProject}` : 'Hi-Fi';
        }
        const macEl = document.getElementById('twsMacText');
        if (macEl) {
          if (maskThisEarbud) {
            macEl.textContent = '';
            macEl.style.display = 'none';
          } else {
            macEl.style.display = '';
            macEl.textContent = dev.mac ? `MAC: ${dev.mac}` : '';
          }
        }
        const fwPill = document.getElementById('twsFirmwarePill');
        if (fwPill) {
          fwPill.style.display = tws.firmware ? '' : 'none';
          fwPill.textContent = tws.firmware ? `固件 ${tws.firmware}` : '';
        }
        const profPill = document.getElementById('twsProfilePill');
        if (profPill) {
          const pLabel = tws.profile && tws.profile.label ? tws.profile.label : '';
          profPill.style.display = pLabel ? '' : 'none';
          profPill.textContent = pLabel;
        }
        const wearEl = document.getElementById('twsWearText');
        const wearStr = formatTwsWearBadge(tws.wear);
        if (wearEl) {
          wearEl.style.display = wearStr ? '' : 'none';
          wearEl.textContent = wearStr;
        }

        const feats = tws.features || {};
        const showFind = Boolean(feats.find && feats.find.visible);
        const btnFind = document.getElementById('btnTwsFind');
        if (btnFind) {
          btnFind.style.display = showFind ? '' : 'none';
          btnFind.textContent = tws.finding ? '停止响铃' : '查找耳机（响铃中可点停）';
          btnFind.className = tws.finding ? 'sm danger' : 'sm';
          btnFind.disabled = !tws.connected;
        }

        const bat = tws.battery || {};
        renderTwsBatteryCard('twsBatLeft', bat.left);
        renderTwsBatteryCard('twsBatRight', bat.right);
        renderTwsBatteryCard('twsBatCase', bat.case);

        // 噪声控制
        const showNoise = Boolean(feats.noise && feats.noise.visible);
        const noiseCard = document.getElementById('twsNoiseCard');
        if (noiseCard) noiseCard.style.display = showNoise ? '' : 'none';
        const noiseBadge = document.getElementById('twsNoiseBadge');
        if (noiseBadge) {
          const modeMap = { 0: '降噪', 1: '关闭', 2: '通透' };
          const curModeStr = tws.noiseMode !== null && tws.noiseMode !== undefined ? modeMap[tws.noiseMode] || '' : '待上报';
          noiseBadge.textContent = tws.noiseMode === 0 && tws.noiseLevelLabel ? `${curModeStr} · ${tws.noiseLevelLabel}` : curModeStr;
        }
        document.querySelectorAll('#twsNoiseSeg button[data-noise]').forEach((btn) => {
          btn.classList.toggle('active', Number(btn.getAttribute('data-noise')) === tws.noiseMode);
          btn.disabled = !tws.connected;
        });

        const choices = Array.isArray(tws.noiseLevelChoices) ? tws.noiseLevelChoices : [];
        const levelWrap = document.getElementById('twsNoiseLevelWrap');
        const levelHeading = document.getElementById('twsNoiseLevelHeading');
        const priChips = document.getElementById('twsNoisePrimaryChips');
        const sceneWrap = document.getElementById('twsNoiseSceneWrap');
        const sceneChips = document.getElementById('twsNoiseSceneChips');
        const levelCur = document.getElementById('twsNoiseLevelCur');
        const descBox = document.getElementById('twsNoiseDescBox');
        const descTitle = document.getElementById('twsNoiseDescTitle');
        const descTag = document.getElementById('twsNoiseDescTag');
        const descText = document.getElementById('twsNoiseDescText');
        const showLevels = showNoise && tws.noiseMode === 0 && choices.length > 0;
        if (descBox) {
          descBox.style.display = showNoise && !showLevels ? '' : 'none';
          if (descBox.style.display !== 'none' && descTitle && descTag && descText) {
            if (tws.noiseMode === 0) {
              descTitle.textContent = '主动降噪已开启';
              descTag.textContent = tws.noiseLevelLabel || '标准降噪';
              descText.textContent = '主动发射反向声波削减环境低频噪声，当前型号未提供细分场景档位。';
            } else if (tws.noiseMode === 2) {
              descTitle.textContent = '通透模式说明';
              descTag.textContent = '通透';
              descText.textContent = '通过外向麦克风拾取周围人声与环境音，无需摘下耳机即可清晰交谈与感知路况。';
            } else {
              descTitle.textContent = '当前模式说明';
              descTag.textContent = tws.noiseMode === 1 ? '关闭' : '待同步';
              descText.textContent = '关闭主动降噪与通透监听，保持自然被动隔音与更长续航表现。';
            }
          }
        }
        if (levelWrap && priChips && sceneWrap && sceneChips) {
          levelWrap.style.display = showLevels ? '' : 'none';
          if (levelCur) levelCur.textContent = tws.noiseLevelLabel || '默认';
          if (levelHeading) {
            const totalLevels = choices.reduce((acc, c) => acc + (Array.isArray(c.children) && c.children.length ? c.children.length : 1), 0);
            levelHeading.textContent = `降噪强度档位（共 ${totalLevels} 档）`;
          }
          if (showLevels) {
            const deepGroup = choices.find((c) => Array.isArray(c.children) && c.children.length > 0);
            const activeIsDeepScene = Boolean(deepGroup && deepGroup.children.some((k) => k.code === tws.noiseLevel));
            priChips.innerHTML = choices
              .map((c) => {
                const isActive = c.code === tws.noiseLevel || (Array.isArray(c.children) && activeIsDeepScene);
                return `<button type="button" class="tws-chip ${isActive ? 'active' : ''}" onclick="setTwsNoiseLevel(${c.code})" ${tws.connected ? '' : 'disabled'}>${escapeHtml(c.label)}</button>`;
              })
              .join('');
            if (deepGroup && activeIsDeepScene) {
              sceneWrap.style.display = '';
              sceneChips.innerHTML = deepGroup.children
                .map((k) => `<button type="button" class="tws-chip ${k.code === tws.noiseLevel ? 'active' : ''}" onclick="setTwsNoiseLevel(${k.code})" ${tws.connected ? '' : 'disabled'}>${escapeHtml(k.label)}</button>`)
                .join('');
            } else {
              sceneWrap.style.display = 'none';
              sceneChips.innerHTML = '';
            }
          }
        }

        // EQ 与体验开关
        const eqOpts = Array.isArray(tws.eqOptions) ? tws.eqOptions : [];
        const showEq = Boolean((!feats.eq || feats.eq.visible) && eqOpts.length > 0);
        const eqSec = document.getElementById('twsEqSection');
        const eqTitle = document.getElementById('twsEqTitle');
        const eqChips = document.getElementById('twsEqChips');
        const eqBadge = document.getElementById('twsEqBadge');
        if (eqSec) eqSec.style.display = showEq ? '' : 'none';
        if (eqTitle) {
          eqTitle.textContent = tws.brand === 'oppo' ? '大师调音 EQ 预设' : tws.brand === 'huawei' ? '华为音效 EQ 预设' : 'DeepX / 官方音效预设';
        }
        if (eqChips) {
          eqChips.innerHTML = eqOpts
            .map((opt) => {
              const tip = opt.description ? `${opt.label} · ${opt.description}` : opt.label;
              const prefix = opt.exclusive ? '✦ ' : '';
              return `<button type="button" class="tws-chip ${opt.code === tws.eqMode ? 'active' : ''}" title="${escapeHtml(tip)}" onclick="setTwsEq(${opt.code})" ${tws.connected ? '' : 'disabled'}>${prefix}${escapeHtml(opt.label)}</button>`;
            })
            .join('');
        }
        const eqDesc = document.getElementById('twsEqDesc');
        if (eqDesc) {
          const hitEq = eqOpts.find((o) => o.code === tws.eqMode);
          const exclusiveOpt = eqOpts.find((o) => o.exclusive && o.description);
          const descText = (hitEq && hitEq.description)
            ? `${hitEq.label}：${hitEq.description}`
            : (exclusiveOpt ? `已识别专属音效「${exclusiveOpt.label}」：${exclusiveOpt.description}` : '');
          eqDesc.style.display = descText ? '' : 'none';
          eqDesc.textContent = descText;
        }
        if (eqBadge) {
          const hitEq = eqOpts.find((o) => o.code === tws.eqMode);
          eqBadge.textContent = !showEq ? '不支持 EQ' : hitEq ? hitEq.label : '待同步';
        }

        const bindFeatureSwitch = (rowId, checkId, expId, featKey, curVal) => {
          const f = feats[featKey] || {};
          const row = document.getElementById(rowId);
          const chk = document.getElementById(checkId);
          const exp = document.getElementById(expId);
          if (row) row.style.display = f.visible ? '' : 'none';
          if (chk) {
            chk.checked = Boolean(curVal);
            chk.disabled = !tws.connected;
          }
          if (exp) exp.style.display = f.experimental ? '' : 'none';
        };
        bindFeatureSwitch('twsSpatialRow', 'twsSpatialCheck', 'twsSpatialExp', 'spatial', tws.spatial);
        bindFeatureSwitch('twsGameRow', 'twsGameCheck', 'twsGameExp', 'game', tws.gameMode);
        bindFeatureSwitch('twsWearRow', 'twsWearCheck', null, 'wear', tws.wearDetection);

        // 双连列表
        const mcList = Array.isArray(tws.multipoint) ? tws.multipoint : [];
        const showMc = Boolean((feats.dual && feats.dual.visible) || mcList.length > 0);
        const mcCard = document.getElementById('twsMultiCard');
        const mcHint = document.getElementById('twsMultiHint');
        const mcContainer = document.getElementById('twsMultiList');
        if (mcHint) {
          mcHint.textContent = tws.brand === 'huawei'
            ? '本机走 Windows 蓝牙服务；其它已配对设备支持华为官方双连指令切换'
            : '本机走 Windows 官方蓝牙服务；远端设备切换为实验性 0x014A 指令';
        }
        if (mcCard && mcContainer) {
          mcCard.style.display = showMc ? '' : 'none';
          if (!mcList.length) {
            setHtmlIfChanged(mcContainer, '<div class="hint" style="margin:4px 0;">暂无双连设备记录（耳机主动上报后将自动刷新）</div>');
          } else {
            setHtmlIfChanged(mcContainer, mcList
              .map((d) => {
                const stTag = d.status === 2 ? '<span class="tag ok">正在使用</span>' : d.status === 1 ? '<span class="tag warn">已连接待机</span>' : '<span class="tag">未连接</span>';
                const localTag = d.isLocal ? '<span class="tag">本机</span>' : '';
                const nextAction = d.status === 0 ? 'connect' : 'disconnect';
                const isExp = !d.isLocal && tws.brand !== 'huawei';
                const btnText = d.status === 0
                  ? (d.isLocal ? '本机连接' : isExp ? '尝试切换 (实验)' : '连接')
                  : (d.isLocal ? '本机断开' : isExp ? '尝试断开 (实验)' : '断开');
                const mcName = maskThisEarbud
                  ? (d.isLocal ? '本机电脑' : '已连接设备')
                  : (d.name || d.mac);
                const mcMacHtml = maskThisEarbud ? '' : `<div class="hint" style="margin:2px 0 0;">${escapeHtml(d.mac)}</div>`;
                return `<div class="tws-mc-row">
                  <div>
                    <div class="row" style="gap:8px; flex-wrap:wrap;"><strong>${escapeHtml(mcName)}</strong>${localTag}${stTag}</div>
                    ${mcMacHtml}
                  </div>
                  <button class="sm ${d.status === 0 ? 'primary' : ''}" onclick="triggerTwsMultipoint('${escapeHtml(d.mac)}','${nextAction}',${d.isLocal ? 'true' : 'false'})">${btnText}</button>
                </div>`;
              })
              .join(''));
          }
        }
      }

      // 已配对列表渲染
      const renderPairedRows = (list, emptyMsg, useFallbackBrand = false) => {
        if (!list.length) return `<div class="hint" style="margin:4px 0;">${escapeHtml(emptyMsg)}</div>`;
        return list
          .map((d) => {
            const itemIsDemo = Boolean(d && d.isDemo);
            const maskRow = demoMode && !itemIsDemo;
            const isCurrent = Boolean(tws.connected && tws.device && tws.device.mac === d.mac);
            const btTag = d.connected ? '<span class="tag ok">系统已连接</span>' : '<span class="tag">已配对未连接</span>';
            const brandTag = d.brandLabel ? `<span class="tag">${escapeHtml(d.brandLabel)}</span>` : '';
            const modelTag = !maskRow && d.isSupportedEarbud && d.displayName && d.displayName !== d.name ? `<span class="tag">${escapeHtml(d.displayName)}</span>` : '';
            const rowTitle = maskRow
              ? (d.isSupportedEarbud ? (d.brandLabel ? `${d.brandLabel} 蓝牙耳机` : '蓝牙耳机') : '蓝牙设备')
              : (d.name || d.mac);
            const rowMacHtml = maskRow ? '' : `<div class="hint" style="margin:2px 0 0;">MAC: ${escapeHtml(d.mac)}</div>`;
            const brandArg = useFallbackBrand ? 'null' : `'${escapeHtml(d.brand || '')}'`;
            const primaryAction = isCurrent
              ? '<button class="sm danger" onclick="disconnectTws()">断开控制</button>'
              : `<button class="sm primary" data-safe-action="tws-connect" data-mac="${escapeHtml(d.mac)}" data-name="${escapeHtml(d.name)}" data-enable-local="${!d.connected ? '1' : '0'}" data-brand-null="${useFallbackBrand ? '1' : '0'}" data-brand="${escapeHtml(d.brand || '')}">${d.connected ? '接管控制' : '连接并接管'}</button>`;
            const secondaryAction = d.connected
              ? `<button class="sm" onclick="triggerTwsLocalBt('${escapeHtml(d.mac)}','disconnect')">断开蓝牙</button>`
              : '';
            return `<div class="tws-dev-row">
              <div>
                <div class="row" style="gap:8px; flex-wrap:wrap;"><strong>${escapeHtml(rowTitle)}</strong>${brandTag}${modelTag}${btTag}</div>
                ${rowMacHtml}
              </div>
              <div class="row" style="gap:8px;">${secondaryAction}${primaryAction}</div>
            </div>`;
          })
          .join('');
      };

      const supportedDevs = Array.isArray(tws.devices) ? tws.devices : [];
      const otherDevs = (Array.isArray(tws.allPairedDevices) ? tws.allPairedDevices : []).filter((d) => !d.isSupportedEarbud);
      const listEl = document.getElementById('twsDeviceList');
      const otherEl = document.getElementById('twsOtherDeviceList');
      const otherDetails = document.getElementById('twsOtherDevicesDetails');
      if (listEl) {
        setHtmlIfChanged(listEl, renderPairedRows(
          supportedDevs,
          '暂未发现名称匹配 vivo / iQOO / 华为 / HONOR / OPPO / 一加 / realme 的已配对耳机（请先在 Windows 蓝牙中配对；若耳机已改名可展开下方全部蓝牙设备列表，或选择右上角品牌「演示模式」）',
          false
        ));
      }
      if (otherEl && otherDetails) {
        otherDetails.style.display = otherDevs.length ? '' : 'none';
        setHtmlIfChanged(otherEl, renderPairedRows(otherDevs, '暂无其他已配对蓝牙设备', true));
      }
    }

    async function loadTwsStatus(autoDiscover = false) {
      try {
        const res = autoDiscover
          ? await api('/api/tws/discover', 'POST', {})
          : await api('/api/tws/status');
        if (res && res.tws) {
          if (!state.features) state.features = {};
          state.features.tws = res.tws;
          renderEarbudsPage();
        }
      } catch (err) {
        const stRes = await api('/api/tws/status').catch(() => null);
        if (stRes && stRes.tws) {
          if (!state.features) state.features = {};
          state.features.tws = stRes.tws;
          renderEarbudsPage();
        }
      }
    }

    async function discoverTwsDevices(showFeedback = false) {
      const btn = document.getElementById('btnTwsDiscover');
      if (btn) { btn.disabled = true; btn.textContent = '扫描中...'; }
      try {
        const res = await api('/api/tws/discover', 'POST', {});
        if (res && res.tws) {
          if (!state.features) state.features = {};
          state.features.tws = res.tws;
          renderEarbudsPage();
          if (showFeedback) {
            const count = (res.devices || []).length;
            showToast(count > 0 ? `已扫描到 ${count} 台 vivo / iQOO 耳机` : '已完成系统蓝牙扫描，未发现名称匹配的 vivo / iQOO 耳机');
          }
        }
      } catch (err) {
        showToast(`扫描耳机失败: ${err.message}`);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '扫描已配对耳机'; }
      }
    }

    async function connectTwsDevice(mac, name, enableLocalService = false, explicitBrand = null) {
      const selectedBrand = explicitBrand === null
        ? (document.getElementById('twsOtherBrandSelect')?.value || 'vivo')
        : (explicitBrand || '');
      try {
        const res = await api('/api/tws/connect', 'POST', { mac, name, brand: selectedBrand, enableLocalService });
        if (res && res.tws) {
          if (!state.features) state.features = {};
          state.features.tws = res.tws;
          renderEarbudsPage();
          const toastDevName = isDemoMode() && !(res.tws.device && res.tws.device.isDemo)
            ? '蓝牙耳机'
            : (res.tws.device ? res.tws.device.displayName : name);
          showToast(`已连接 ${toastDevName}`);
        }
      } catch (err) {
        showToast(err.message);
      }
    }

    async function connectTwsDemo() {
      const brand = document.getElementById('twsDemoSelect')?.value || 'vivo';
      try {
        const res = await api('/api/tws/connect', 'POST', { demo: true, brand });
        if (res && res.tws) {
          if (!state.features) state.features = {};
          state.features.tws = res.tws;
          renderEarbudsPage();
          showToast(`已进入 ${res.tws.device ? res.tws.device.displayName : brand} 演示模式`);
        }
      } catch (err) {
        showToast(err.message);
      }
    }

    async function disconnectTws() {
      try {
        const res = await api('/api/tws/disconnect', 'POST', {});
        if (res && res.tws) {
          if (!state.features) state.features = {};
          state.features.tws = res.tws;
          renderEarbudsPage();
        }
      } catch (err) {
        showToast(err.message);
      }
    }

    async function refreshTwsState() {
      try {
        const res = await api('/api/tws/refresh', 'POST', {});
        if (res && res.tws) {
          if (!state.features) state.features = {};
          state.features.tws = res.tws;
          renderEarbudsPage();
        }
      } catch (err) {
        showToast(err.message);
      }
    }

    async function setTwsNoiseMode(mode) {
      try {
        const res = await api('/api/tws/noise', 'POST', { mode });
        if (res && res.tws) { state.features.tws = res.tws; renderEarbudsPage(); }
      } catch (err) { showToast(err.message); }
    }

    async function setTwsNoiseLevel(level) {
      try {
        const res = await api('/api/tws/noise', 'POST', { mode: 0, level });
        if (res && res.tws) { state.features.tws = res.tws; renderEarbudsPage(); }
      } catch (err) { showToast(err.message); }
    }

    async function setTwsEq(code) {
      try {
        const res = await api('/api/tws/eq', 'POST', { code });
        if (res && res.tws) { state.features.tws = res.tws; renderEarbudsPage(); }
      } catch (err) { showToast(err.message); }
    }

    async function setTwsSpatial(enabled) {
      try {
        const res = await api('/api/tws/spatial', 'POST', { enabled });
        if (res && res.tws) { state.features.tws = res.tws; renderEarbudsPage(); }
      } catch (err) { showToast(err.message); }
    }

    async function setTwsGameMode(enabled) {
      try {
        const res = await api('/api/tws/game', 'POST', { enabled });
        if (res && res.tws) { state.features.tws = res.tws; renderEarbudsPage(); }
      } catch (err) { showToast(err.message); }
    }

    async function setTwsWearDetection(enabled) {
      try {
        const res = await api('/api/tws/wear-detection', 'POST', { enabled });
        if (res && res.tws) { state.features.tws = res.tws; renderEarbudsPage(); }
      } catch (err) { showToast(err.message); }
    }

    async function toggleTwsFind() {
      const tws = (state.features && state.features.tws) || {};
      const next = !tws.finding;
      try {
        const res = await api('/api/tws/find', 'POST', { start: next });
        if (res && res.tws) { state.features.tws = res.tws; renderEarbudsPage(); }
      } catch (err) { showToast(err.message); }
    }

    async function triggerTwsMultipoint(mac, action, isLocal) {
      try {
        const res = await api('/api/tws/multipoint', 'POST', { mac, action, isLocal });
        if (res && res.tws) { state.features.tws = res.tws; renderEarbudsPage(); }
        showToast(isLocal ? '已下发本机蓝牙切换请求' : '已下发双连切换指令，等待耳机回包确认');
      } catch (err) { showToast(err.message); }
    }

    async function triggerTwsLocalBt(mac, action) {
      try {
        const res = await api('/api/tws/local-bt', 'POST', { mac, action });
        if (res && res.tws) { state.features.tws = res.tws; renderEarbudsPage(); }
        showToast(action === 'disconnect' ? '已断开本机蓝牙连接' : '已连接本机蓝牙音频服务');
      } catch (err) { showToast(err.message); }
    }

    function initAnimatedSelects() {
      if (typeof document === 'undefined' || !document.body || typeof document.createElement !== 'function') return;
      if (document.getElementById('animatedSelectMenu')) return;
      const menu = document.createElement('div');
      menu.id = 'animatedSelectMenu';
      menu.className = 'ui-select-menu';
      menu.setAttribute('role', 'listbox');
      menu.hidden = true;
      const inner = document.createElement('div');
      inner.className = 'ui-select-menu-inner';
      const list = document.createElement('div');
      list.className = 'ui-select-menu-list';
      inner.appendChild(list);
      menu.appendChild(inner);
      document.body.appendChild(menu);

      let activeSelect = null;
      let focusedIdx = -1;
      let closeTimer = null;

      const isReducedMotion = () => (
        typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
      );

      const getOptionNodes = () => Array.from(list.querySelectorAll('.ui-select-opt'));

      const setFocusedIndex = (idx, { scroll = true } = {}) => {
        const nodes = getOptionNodes();
        if (!nodes.length) { focusedIdx = -1; return; }
        focusedIdx = Math.max(0, Math.min(idx, nodes.length - 1));
        nodes.forEach((n, i) => n.classList.toggle('focused', i === focusedIdx));
        if (scroll && nodes[focusedIdx] && typeof nodes[focusedIdx].scrollIntoView === 'function') {
          nodes[focusedIdx].scrollIntoView({ block: 'nearest' });
        }
      };

      const moveFocus = (delta) => {
        const nodes = getOptionNodes();
        if (!nodes.length) return;
        let next = focusedIdx;
        for (let step = 0; step < nodes.length; step += 1) {
          next = (next + delta + nodes.length) % nodes.length;
          if (!nodes[next].classList.contains('disabled')) {
            setFocusedIndex(next);
            return;
          }
        }
      };

      const finishClose = () => {
        if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
        if (!menu.classList.contains('open')) {
          menu.hidden = true;
          menu.classList.remove('flip-up');
        }
      };

      const closeMenu = ({ restoreFocus = false, immediate = false } = {}) => {
        const prev = activeSelect;
        if (prev && prev.dataset) delete prev.dataset.dropdownOpen;
        activeSelect = null;
        focusedIdx = -1;
        if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
        menu.classList.remove('open');
        if (immediate || isReducedMotion()) {
          menu.hidden = true;
          menu.classList.remove('flip-up');
        } else {
          closeTimer = setTimeout(finishClose, 220);
        }
        if (restoreFocus && prev && typeof prev.focus === 'function') prev.focus();
      };

      const commitIndex = (idx) => {
        if (!activeSelect) return;
        const sel = activeSelect;
        const opt = sel.options && sel.options[idx];
        if (!opt || opt.disabled) return;
        const changed = sel.selectedIndex !== idx;
        sel.selectedIndex = idx;
        closeMenu({ restoreFocus: true });
        if (changed && typeof sel.dispatchEvent === 'function' && typeof Event === 'function') {
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
      };

      const openMenu = (sel) => {
        if (!sel || sel.disabled || sel.multiple || (Number(sel.size) || 0) > 1) return;
        const opts = Array.from(sel.options || []);
        if (!opts.length) return;
        if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
        if (activeSelect && activeSelect !== sel && activeSelect.dataset) {
          delete activeSelect.dataset.dropdownOpen;
        }
        activeSelect = sel;
        if (sel.dataset) sel.dataset.dropdownOpen = 'true';

        list.innerHTML = '';
        opts.forEach((opt, idx) => {
          const item = document.createElement('div');
          item.className = 'ui-select-opt'
            + (idx === sel.selectedIndex ? ' selected' : '')
            + (opt.disabled ? ' disabled' : '');
          item.setAttribute('role', 'option');
          item.setAttribute('aria-selected', idx === sel.selectedIndex ? 'true' : 'false');
          item.dataset.optIndex = String(idx);
          const label = document.createElement('span');
          label.textContent = opt.textContent || '';
          const check = document.createElement('span');
          check.className = 'ui-select-check';
          check.textContent = '✓';
          item.appendChild(label);
          item.appendChild(check);
          item.addEventListener('mouseenter', () => {
            if (!opt.disabled) setFocusedIndex(idx, { scroll: false });
          });
          item.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (!opt.disabled) commitIndex(idx);
          });
          list.appendChild(item);
        });

        menu.classList.remove('open', 'flip-up');
        menu.hidden = false;

        const rect = sel.getBoundingClientRect();
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 800;
        const minW = Math.max(Math.round(rect.width), 120);
        menu.style.minWidth = `${minW}px`;
        menu.style.maxWidth = `${Math.min(Math.max(minW + 120, 260), vw - 16)}px`;

        const estH = Math.min(list.scrollHeight || 160, Math.min(280, Math.floor(vh * 0.5))) + 4;
        const spaceBelow = vh - rect.bottom - 10;
        const spaceAbove = rect.top - 10;
        const flipUp = spaceBelow < estH && spaceAbove > spaceBelow;
        menu.classList.toggle('flip-up', flipUp);

        const measuredW = Math.max(menu.offsetWidth || minW, minW);
        const left = Math.max(8, Math.min(Math.round(rect.left), vw - measuredW - 8));
        menu.style.left = `${left}px`;
        if (flipUp) {
          menu.style.top = 'auto';
          menu.style.bottom = `${Math.max(8, Math.round(vh - rect.top + 6))}px`;
        } else {
          menu.style.bottom = 'auto';
          menu.style.top = `${Math.max(8, Math.round(rect.bottom + 6))}px`;
        }

        const startIdx = sel.selectedIndex >= 0 ? sel.selectedIndex : 0;
        setFocusedIndex(startIdx, { scroll: true });
        void menu.offsetHeight;
        menu.classList.add('open');
      };

      menu.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      });
      menu.addEventListener('click', (ev) => ev.stopPropagation());
      menu.addEventListener('transitionend', (ev) => {
        if (ev && ev.target === menu && !menu.classList.contains('open')) finishClose();
      });

      document.addEventListener('mousedown', (ev) => {
        if (menu.contains(ev.target)) return;
        const sel = ev.target && ev.target.closest ? ev.target.closest('select') : null;
        if (sel && ev.button === 0 && !sel.disabled && !sel.multiple && (Number(sel.size) || 0) <= 1) {
          ev.preventDefault();
          if (typeof sel.focus === 'function') sel.focus();
          if (activeSelect === sel && menu.classList.contains('open')) {
            closeMenu();
          } else {
            openMenu(sel);
          }
          return;
        }
        if (activeSelect) closeMenu();
      });

      document.addEventListener('keydown', (ev) => {
        if (activeSelect && menu.classList.contains('open')) {
          if (ev.key === 'Escape') {
            ev.preventDefault();
            closeMenu({ restoreFocus: true });
          } else if (ev.key === 'Tab') {
            closeMenu();
          } else if (ev.key === 'ArrowDown') {
            ev.preventDefault();
            moveFocus(1);
          } else if (ev.key === 'ArrowUp') {
            ev.preventDefault();
            moveFocus(-1);
          } else if (ev.key === 'Home') {
            ev.preventDefault();
            setFocusedIndex(0);
          } else if (ev.key === 'End') {
            ev.preventDefault();
            setFocusedIndex(getOptionNodes().length - 1);
          } else if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            if (focusedIdx >= 0) commitIndex(focusedIdx);
          }
          return;
        }
        const el = document.activeElement;
        if (el && el.tagName === 'SELECT' && !el.disabled && !el.multiple && (Number(el.size) || 0) <= 1) {
          if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
            ev.preventDefault();
            openMenu(el);
          }
        }
      });

      window.addEventListener('resize', () => { if (activeSelect) closeMenu(); });
      window.addEventListener('blur', () => { if (activeSelect) closeMenu(); });
      document.addEventListener('scroll', (ev) => {
        if (!activeSelect) return;
        if (ev.target && menu.contains(ev.target)) return;
        closeMenu();
      }, true);
    }

