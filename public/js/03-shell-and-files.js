    /* ===== Material You shell: navigation & hero ===== */
    function navTo(page, { force = false, onProceed = null, immediate = false, forceTransition = false, onCommit = null } = {}) {
      if (!force && currentPage === 'notes' && page !== 'notes' && isCurrentNoteDirty()) {
        guardNoteUnsaved('离开笔记页面前', () => {
          navTo(page, { force: true });
          if (typeof onProceed === 'function') onProceed();
        });
        return false;
      }
      const prevEl = Array.from(document.querySelectorAll('.page')).find((p) => p && p.classList && p.classList.contains('active')) || null;
      const nextEl = document.getElementById(`page-${page}`);
      if (page !== 'stylus' && typeof cancelStylusHotkeyCapture === 'function') cancelStylusHotkeyCapture();
      currentPage = page;
      syncNav();

      if (page === 'files') {
        const slot = (state.connections && state.connections.activeSlot) || 'phone';
        const conn = state.connections && state.connections[slot];
        const searchVal = (document.getElementById('fmSearchInput')?.value || '').trim();
        if (conn && conn.status === 'connected' && !searchVal) {
          loadFmFiles({ silent: true }).catch(() => {});
        }
      }

      const commitSwitch = () => {
        const wasHidden = Boolean(nextEl && nextEl.classList && !nextEl.classList.contains('active'));
        const prevVis = nextEl && nextEl.style ? nextEl.style.visibility : '';
        if (nextEl && nextEl.style) nextEl.style.visibility = 'hidden';
        try {
          document.querySelectorAll('.page').forEach((p) => {
            clearPageExitClasses(p);
            p.classList.toggle('active', p.id === `page-${page}`);
          });
          const mainEl = document.querySelector('.main');
          if (mainEl && mainEl.classList) {
            mainEl.classList.toggle('cloud-svc-active', page === 'cloud-service');
            if (typeof mainEl.scrollTop === 'number') mainEl.scrollTop = 0;
          }
          if (typeof syncMainScrollEdges === 'function') syncMainScrollEdges();
          if (typeof onCommit === 'function') onCommit();
          animatePageCards(page, { preAttach: wasHidden });
        } finally {
          if (nextEl && nextEl.style) nextEl.style.visibility = prevVis;
        }
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(() => {
            if (typeof syncMainScrollEdges === 'function') syncMainScrollEdges();
          });
        }
        if (page === 'cloud-service' && typeof scheduleCloudWebviewFit === 'function') {
          scheduleCloudWebviewFit();
        }
      };

      if (!forceTransition && prevEl && nextEl && prevEl === nextEl && !_navTransitionTimer) {
        const mainEl = document.querySelector('.main');
        if (mainEl && mainEl.classList) {
          mainEl.classList.toggle('cloud-svc-active', page === 'cloud-service');
        }
        if (typeof syncMainScrollEdges === 'function') syncMainScrollEdges();
        if (typeof onCommit === 'function') onCommit();
        if (page === 'cloud-service' && typeof scheduleCloudWebviewFit === 'function') {
          scheduleCloudWebviewFit();
        }
        return true;
      }

      if (_navTransitionTimer) {
        clearTimeout(_navTransitionTimer);
        _navTransitionTimer = null;
      }
      const seq = ++_navTransitionSeq;
      const reduced = isMotionReduced();
      if (!immediate && prevEl && (prevEl !== nextEl || forceTransition) && !reduced && typeof window.requestAnimationFrame === 'function') {
        if (prevEl.classList.contains('page-leaving')) {
          commitSwitch();
          return true;
        }
        const waitMs = animatePageExit(prevEl);
        _navTransitionTimer = setTimeout(() => {
          _navTransitionTimer = null;
          if (seq !== _navTransitionSeq) return;
          commitSwitch();
        }, waitMs);
        return true;
      }

      commitSwitch();
      return true;
    }

    (function initFmAutoRefresh() {
      const triggerIfActive = (minAgeMs) => {
        if (currentPage !== 'files') return;
        if (document.visibilityState !== 'visible') return;
        const slot = (state.connections && state.connections.activeSlot) || 'phone';
        const conn = state.connections && state.connections[slot];
        const hasCloud = typeof getCloudPeerForSlot === 'function' && Boolean(getCloudPeerForSlot(slot));
        if ((!conn || conn.status !== 'connected') && !hasCloud) return;
        if (state.fm.loading) return;
        const searchVal = (document.getElementById('fmSearchInput')?.value || '').trim();
        if (searchVal) return;
        if (Date.now() - (state.fm.lastRefreshAt || 0) < minAgeMs) return;
        loadFmFiles({ silent: true }).catch(() => {});
      };
      window.addEventListener('focus', () => triggerIfActive(1500));
      document.addEventListener('visibilitychange', () => triggerIfActive(1500));
      setInterval(() => triggerIfActive(4500), 5000);
    })();
    function syncSlidingIndicator(containerEl, activeEl, indicatorId, { className = '', instant = false } = {}) {
      if (!containerEl || typeof containerEl.querySelector !== 'function') return null;
      let ind = indicatorId ? document.getElementById(indicatorId) : containerEl.querySelector('.ui-slide-indicator');
      if (!ind && typeof document !== 'undefined' && typeof document.createElement === 'function') {
        ind = document.createElement('div');
        if (indicatorId) ind.id = indicatorId;
        ind.className = `ui-slide-indicator ${className}`.trim();
        ind.setAttribute('aria-hidden', 'true');
        containerEl.insertBefore(ind, containerEl.firstChild || null);
      }
      if (!ind) return null;
      if (!activeEl) {
        containerEl.classList.remove('has-slide-ind');
        ind.style.opacity = '0';
        return ind;
      }
      const cRect = typeof containerEl.getBoundingClientRect === 'function' ? containerEl.getBoundingClientRect() : null;
      const aRect = typeof activeEl.getBoundingClientRect === 'function' ? activeEl.getBoundingClientRect() : null;
      if (!cRect || !aRect || (!aRect.width && !aRect.height)) {
        return ind;
      }
      const x = aRect.left - cRect.left + (containerEl.scrollLeft || 0);
      const y = aRect.top - cRect.top + (containerEl.scrollTop || 0);
      const w = aRect.width;
      const h = aRect.height;
      const nextRect = { x, y, w, h };
      const prevRect = containerEl._slideRect || null;
      const reduced = instant || !prevRect || (typeof isMotionReduced === 'function' && isMotionReduced());

      containerEl.classList.add('has-slide-ind');
      if (reduced) {
        const prevTr = ind.style.transition;
        ind.style.transition = 'none';
        ind.style.width = `${w}px`;
        ind.style.height = `${h}px`;
        ind.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        ind.style.opacity = '1';
        void ind.offsetWidth;
        ind.style.transition = prevTr || '';
      } else {
        // Re-seed from previous rect if indicator element was just recreated after innerHTML rebuild
        if (ind._seededFromPrev !== true && prevRect) {
          const prevTr = ind.style.transition;
          ind.style.transition = 'none';
          ind.style.width = `${prevRect.w}px`;
          ind.style.height = `${prevRect.h}px`;
          ind.style.transform = `translate3d(${prevRect.x}px, ${prevRect.y}px, 0)`;
          ind.style.opacity = '1';
          void ind.offsetWidth;
          ind.style.transition = prevTr || '';
        }
        ind.style.width = `${w}px`;
        ind.style.height = `${h}px`;
        ind.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        ind.style.opacity = '1';
      }
      ind._seededFromPrev = true;
      containerEl._slideRect = nextRect;
      return ind;
    }

    function syncDrawerNavIndicator(opts = {}) {
      const box = document.getElementById('drawerScroll');
      if (!box) return;
      const active = box.querySelector('button.nav.active');
      syncSlidingIndicator(box, active, 'drawerNavIndicator', { className: 'nav-ind', ...opts });
    }

    function syncCalViewIndicator(opts = {}) {
      const box = document.getElementById('calViewSeg');
      if (!box) return;
      const active = box.querySelector('button.active');
      syncSlidingIndicator(box, active, 'calViewIndicator', { className: 'seg-ind', ...opts });
    }

    function syncNoteBookSlideIndicator(opts = {}) {
      const box = document.getElementById('noteBookList');
      if (!box) return;
      const active = box.querySelector('.note-book-btn.active');
      syncSlidingIndicator(box, active, 'noteBookIndicator', { className: 'notebook-ind', ...opts });
    }

    function syncGlobalSearchTabIndicator(opts = {}) {
      const box = document.getElementById('globalSearchTabs');
      if (!box) return;
      const active = box.querySelector('.gs-tab.active');
      syncSlidingIndicator(box, active, 'gsTabsIndicator', { className: 'gs-ind', ...opts });
    }

    function syncNav() {
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      document.querySelectorAll('.nav').forEach((n) => {
        const pg = n.getAttribute('data-page');
        const s = n.getAttribute('data-slot');
        const cs = n.getAttribute('data-cloud-service');
        n.classList.toggle('active', pg === currentPage && (!s || s === slot) && (!cs || cs === activeCloudService));
      });
      syncDrawerNavIndicator();
      const t = document.getElementById('filesTitle');
      if (t) t.textContent = `${slotName(slot)} · 文件管理`;
    }

    const CLOUD_SERVICE_META = {
      clouddisk: { title: 'vivo 云盘', subtitle: '云端文件管理、在线预览与跨端下载', url: 'https://yun.vivo.com.cn/clouddisk/all' },
      findphone: { title: '查找设备', subtitle: '远程定位、响铃、锁定与设备安全管理', url: 'https://yun.vivo.com.cn/findphone/bound' },
    };
    var activeCloudService = 'clouddisk';
    var cloudSvcBypassLogin = false;
    var cloudSvcPreloadUrl = '';
    var cloudWebviewCache = {};

    function setCloudSvcOverlay(mode, detail = '') {
      const map = {
        loading: document.getElementById('cloudSvcLoading'),
        error: document.getElementById('cloudSvcError'),
        login: document.getElementById('cloudSvcLoginPrompt'),
        fallback: document.getElementById('cloudSvcBrowserFallback'),
      };
      Object.entries(map).forEach(([k, el]) => {
        if (el) el.classList.toggle('show', k === mode);
      });
      if (mode === 'loading' && detail) {
        const t = document.getElementById('cloudSvcLoadingText');
        if (t) t.textContent = detail;
      }
      if (mode === 'error' && detail) {
        const t = document.getElementById('cloudSvcErrorText');
        if (t) t.textContent = detail;
      }
    }

    function sendCommonDataToCloudWebview(wv, themeMode) {
      if (!wv || typeof wv.send !== 'function') return;
      const mode = themeMode || document.documentElement.getAttribute('data-theme') || 'dark';
      const isDark = mode !== 'light' ? 1 : 0;
      const payload = {
        isDark,
        lang: 'zh_CN',
        version: String((state.appInfo && state.appInfo.version) || '1.3.7'),
      };
      try {
        wv.send('theme-change', { isDark });
        wv.send('common-data-update', payload);
        if (typeof wv.executeJavaScript === 'function') {
          const msg = JSON.stringify({ type: 'themeChange', data: { isDark } });
          wv.executeJavaScript(`window.postMessage(${msg}, '*')`).catch(() => {});
        }
      } catch (_) {}
    }

    function syncCloudWebviewTheme(themeMode) {
      if (!cloudWebviewCache) return;
      Object.values(cloudWebviewCache).forEach((entry) => {
        if (entry && entry.el) sendCommonDataToCloudWebview(entry.el, themeMode);
      });
    }

    function resetCloudWebviewCache() {
      if (!cloudWebviewCache) return;
      const host = document.getElementById('cloudSvcWebviewHost');
      Object.keys(cloudWebviewCache).forEach((k) => {
        const entry = cloudWebviewCache[k];
        if (entry && entry.el && entry.el.parentNode) {
          entry.el.parentNode.removeChild(entry.el);
        }
        delete cloudWebviewCache[k];
      });
      if (host) host.innerHTML = '';
      if (window.vivoCloudWebview && typeof window.vivoCloudWebview.clearSession === 'function') {
        window.vivoCloudWebview.clearSession().catch(() => {});
      }
      cloudSvcBypassLogin = false;
    }

    function cloudServiceGoBack() {
      const entry = cloudWebviewCache[activeCloudService];
      if (entry && entry.el && typeof entry.el.canGoBack === 'function' && entry.el.canGoBack()) {
        entry.el.goBack();
      }
    }

    function openCloudServiceExternal() {
      const entry = cloudWebviewCache[activeCloudService];
      const meta = CLOUD_SERVICE_META[activeCloudService] || CLOUD_SERVICE_META.clouddisk;
      const url = (entry && entry.targetUrl) || meta.url;
      if (typeof openExternalUrl === 'function') openExternalUrl(url);
      else window.open(url, '_blank', 'noopener');
    }

    var _cloudResizeObserver = null;
    var _cloudFitTimer = null;

    function fitCloudWebviewZoom(wv, entry) {
      if (!wv || !entry || typeof wv.executeJavaScript !== 'function' || typeof wv.setZoomFactor !== 'function') return;
      const host = document.getElementById('cloudSvcWebviewHost');
      const stageW = host ? Math.round(host.clientWidth || 0) : 0;
      if (stageW < 100) return;
      wv.executeJavaScript('({ scrollW: Math.max(document.documentElement.scrollWidth || 0, document.body ? document.body.scrollWidth || 0 : 0), clientW: document.documentElement.clientWidth || window.innerWidth || 0 })')
        .then((metrics) => {
          if (!metrics || !metrics.clientW) return;
          const curZoom = Number(entry.lastZoom) > 0 ? Number(entry.lastZoom) : 1;
          if (metrics.scrollW > metrics.clientW + 6) {
            const detected = Math.round(metrics.scrollW * curZoom);
            entry.naturalMinWidth = Math.max(960, Math.min(1360, Math.max(entry.naturalMinWidth || 0, detected)));
          }
          const targetNatural = entry.naturalMinWidth || 0;
          const nextZoom = targetNatural > 0 && stageW < targetNatural
            ? Math.max(0.72, Math.min(1, (stageW - 6) / targetNatural))
            : 1;
          if (Math.abs(nextZoom - curZoom) > 0.015) {
            entry.lastZoom = nextZoom;
            wv.setZoomFactor(nextZoom);
          }
        })
        .catch(() => {});
    }

    function scheduleCloudWebviewFit() {
      if (_cloudFitTimer) clearTimeout(_cloudFitTimer);
      _cloudFitTimer = setTimeout(() => {
        _cloudFitTimer = null;
        if (currentPage !== 'cloud-service') return;
        const entry = cloudWebviewCache && cloudWebviewCache[activeCloudService];
        if (entry && entry.el) fitCloudWebviewZoom(entry.el, entry);
      }, 120);
    }

    function ensureCloudResizeObserver() {
      if (_cloudResizeObserver || typeof ResizeObserver === 'undefined') return;
      const host = document.getElementById('cloudSvcWebviewHost');
      if (!host) return;
      _cloudResizeObserver = new ResizeObserver(() => scheduleCloudWebviewFit());
      _cloudResizeObserver.observe(host);
    }

    async function ensureCloudWebviewEntry(serviceKey, targetUrl) {
      const host = document.getElementById('cloudSvcWebviewHost');
      if (!host) return null;
      ensureCloudResizeObserver();
      if (cloudWebviewCache[serviceKey] && cloudWebviewCache[serviceKey].el) {
        return cloudWebviewCache[serviceKey];
      }
      if (!cloudSvcPreloadUrl && window.vivoCloudWebview && typeof window.vivoCloudWebview.getPreloadUrl === 'function') {
        try {
          cloudSvcPreloadUrl = await window.vivoCloudWebview.getPreloadUrl();
        } catch (_) {}
      }
      const wv = document.createElement('webview');
      wv.className = 'cloud-svc-webview';
      wv.setAttribute('partition', 'persist:vivo-cloud');
      wv.setAttribute('allowpopups', '');
      wv.setAttribute('webpreferences', 'contextIsolation=yes,nodeIntegration=no,sandbox=yes');
      if (cloudSvcPreloadUrl) wv.setAttribute('preload', cloudSvcPreloadUrl);

      const entry = { el: wv, loadedAccountId: '', lastUrl: '', targetUrl, loading: false, failed: false, lastZoom: 1, naturalMinWidth: 0 };
      cloudWebviewCache[serviceKey] = entry;

      wv.addEventListener('dom-ready', () => {
        if (typeof wv.executeJavaScript === 'function') {
          wv.executeJavaScript(`(function(){
            if (window.__vivoStunGuard) return;
            window.__vivoStunGuard = true;
            var Orig = window.RTCPeerConnection;
            if (!Orig) return;
            function Wrapped(cfg, constraints) {
              if (cfg && Array.isArray(cfg.iceServers)) {
                var filtered = cfg.iceServers.map(function(s) {
                  if (!s || !s.urls) return s;
                  var urls = Array.isArray(s.urls) ? s.urls : [s.urls];
                  var kept = urls.filter(function(u) { return String(u || '').indexOf('mozilla1.com') === -1; });
                  if (!kept.length) return null;
                  return Object.assign({}, s, { urls: Array.isArray(s.urls) ? kept : kept[0] });
                }).filter(Boolean);
                cfg = Object.assign({}, cfg, { iceServers: filtered });
              }
              return arguments.length > 1 ? new Orig(cfg, constraints) : new Orig(cfg);
            }
            Wrapped.prototype = Orig.prototype;
            Object.setPrototypeOf(Wrapped, Orig);
            window.RTCPeerConnection = Wrapped;
            if (window.webkitRTCPeerConnection === Orig) window.webkitRTCPeerConnection = Wrapped;
          })();`).catch(() => {});
        }
        sendCommonDataToCloudWebview(wv);
        fitCloudWebviewZoom(wv, entry);
      });
      wv.addEventListener('did-finish-load', () => {
        entry.loading = false;
        entry.failed = false;
        sendCommonDataToCloudWebview(wv);
        fitCloudWebviewZoom(wv, entry);
        setTimeout(() => fitCloudWebviewZoom(wv, entry), 450);
        if (activeCloudService === serviceKey && currentPage === 'cloud-service') {
          setCloudSvcOverlay('');
        }
      });
      wv.addEventListener('did-fail-load', (ev) => {
        if (ev && Number(ev.errorCode) === -3) return;
        entry.loading = false;
        entry.failed = true;
        if (activeCloudService === serviceKey && currentPage === 'cloud-service') {
          setCloudSvcOverlay('error', `加载失败 (${ev && ev.errorDescription ? ev.errorDescription : ev && ev.errorCode ? ev.errorCode : '网络错误'})`);
        }
      });
      wv.addEventListener('ipc-message', async (ev) => {
        const ch = ev && ev.channel;
        const payload = ev && Array.isArray(ev.args) ? ev.args[0] : null;
        if (ch === 'cloud-open-external' && payload && payload.url) {
          if (typeof openExternalUrl === 'function') openExternalUrl(payload.url);
        } else if (ch === 'cloud-download' && payload && window.vivoCloudWebview && typeof window.vivoCloudWebview.downloadFile === 'function') {
          try {
            const dlRes = await window.vivoCloudWebview.downloadFile(payload);
            if (dlRes && dlRes.ok) {
              showToast(`已保存文件: ${payload.fileName || ''}`, '', null, 'success');
            } else if (dlRes && !dlRes.canceled) {
              showErrorToast('下载失败', new Error(dlRes.error || '未知错误'));
            }
          } catch (err) {
            showErrorToast('下载失败', err);
          }
        }
      });
      host.appendChild(wv);
      return entry;
    }

    async function openCloudServicePage(serviceKey, { forceReload = false, bypassLoginPrompt = false } = {}) {
      const key = CLOUD_SERVICE_META[serviceKey] ? serviceKey : 'clouddisk';
      const prevService = activeCloudService;
      const isSubServiceSwitch = (currentPage === 'cloud-service' && prevService !== key && !forceReload && !bypassLoginPrompt);
      activeCloudService = key;
      if (bypassLoginPrompt) cloudSvcBypassLogin = true;
      const meta = CLOUD_SERVICE_META[key];

      const titleEl = document.getElementById('cloudSvcTitle');
      const subEl = document.getElementById('cloudSvcSub');
      const badgeEl = document.getElementById('cloudSvcAuthBadge');
      const backBtn = document.getElementById('btnCloudSvcBack');
      const hasNativeWebview = Boolean(window.vivoCloudWebview && typeof window.vivoCloudWebview.getPreloadUrl === 'function');

      let committed = false;
      let pendingStateApply = null;
      const applyCloudViewOnCommit = () => {
        if (activeCloudService !== key) return;
        if (titleEl) titleEl.textContent = meta.title;
        if (subEl) subEl.textContent = meta.subtitle;
        if (backBtn) backBtn.style.display = hasNativeWebview ? '' : 'none';
        Object.entries(cloudWebviewCache).forEach(([k, entry]) => {
          if (entry && entry.el && entry.el.style) {
            entry.el.style.display = k === key ? '' : 'none';
          }
        });
        if (typeof pendingStateApply === 'function') {
          const fn = pendingStateApply;
          pendingStateApply = null;
          fn();
        }
      };
      const setOrDeferCloudState = (fn) => {
        if (activeCloudService !== key) return;
        if (committed) fn();
        else pendingStateApply = fn;
      };

      if (navTo('cloud-service', {
        forceTransition: isSubServiceSwitch,
        onCommit: () => {
          committed = true;
          applyCloudViewOnCommit();
        },
      }) === false) return;
      syncNav();

      const existing = cloudWebviewCache[key];
      const curOpenId = (state.account && state.account.loggedIn && state.account.openId) || '';
      if (hasNativeWebview && existing && existing.lastUrl && !forceReload && !existing.failed && existing.loadedAccountId === curOpenId) {
        setOrDeferCloudState(() => {
          if (badgeEl) {
            badgeEl.textContent = curOpenId ? '已复用登录态' : '网页登录态';
            badgeEl.className = curOpenId ? 'badge connected' : 'badge';
          }
          setCloudSvcOverlay(existing.loading ? 'loading' : '');
        });
        return;
      }

      setOrDeferCloudState(() => {
        if (badgeEl) {
          badgeEl.textContent = '获取会话中...';
          badgeEl.className = 'badge connecting';
        }
        if (hasNativeWebview) {
          setCloudSvcOverlay('loading', `正在打开 ${meta.title}...`);
        }
      });

      let res;
      try {
        res = await api('/api/account/cloud-sso-url', 'POST', { service: key });
      } catch (err) {
        setOrDeferCloudState(() => {
          if (badgeEl) {
            badgeEl.textContent = '请求失败';
            badgeEl.className = 'badge error';
          }
          if (hasNativeWebview) setCloudSvcOverlay('error', err && err.message ? err.message : '无法获取云服务地址');
          else setCloudSvcOverlay('fallback');
        });
        return;
      }

      if (activeCloudService !== key) return;
      const updateBadge = () => {
        if (!badgeEl) return;
        if (res.sso) {
          badgeEl.textContent = 'SSO 免密已就绪';
          badgeEl.className = 'badge connected';
        } else if (res.loggedIn) {
          badgeEl.textContent = '已回退网页登录';
          badgeEl.className = 'badge connecting';
        } else {
          badgeEl.textContent = '未登录';
          badgeEl.className = 'badge';
        }
      };

      if (!res.loggedIn && !cloudSvcBypassLogin) {
        setOrDeferCloudState(() => {
          updateBadge();
          setCloudSvcOverlay('login');
        });
        return;
      }

      if (!hasNativeWebview) {
        const entry = cloudWebviewCache[key] || { targetUrl: res.targetUrl || meta.url };
        entry.targetUrl = res.url || res.targetUrl || meta.url;
        cloudWebviewCache[key] = entry;
        setOrDeferCloudState(() => {
          updateBadge();
          setCloudSvcOverlay('fallback');
        });
        return;
      }

      const entry = await ensureCloudWebviewEntry(key, res.targetUrl || meta.url);
      if (!entry || !entry.el || activeCloudService !== key) return;
      entry.targetUrl = res.targetUrl || meta.url;
      entry.loadedAccountId = curOpenId;
      entry.loading = true;
      entry.failed = false;
      if (!committed && entry.el.style) {
        entry.el.style.display = 'none';
      }
      const nextUrl = res.url || res.targetUrl || meta.url;
      if (forceReload && entry.lastUrl === nextUrl && typeof entry.el.reload === 'function') {
        entry.el.reload();
      } else {
        entry.lastUrl = nextUrl;
        entry.el.setAttribute('src', nextUrl);
      }
      setOrDeferCloudState(() => {
        updateBadge();
        Object.entries(cloudWebviewCache).forEach(([k, item]) => {
          if (item && item.el && item.el.style) item.el.style.display = k === key ? '' : 'none';
        });
        setCloudSvcOverlay(entry.loading ? 'loading' : '', `正在加载 ${meta.title}...`);
      });
    }
    async function navDevice(slot) {
      const proceed = async () => {
        await switchActiveSlot(slot);
        syncNav();
      };
      if (navTo('files', { onProceed: proceed }) === false) return;
      await proceed();
    }
    function heroMirror() {
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      const running = state.features && state.features.screenMirror && state.features.screenMirror.slots
        && state.features.screenMirror.slots[slot] && state.features.screenMirror.slots[slot].running;
      return running ? stopMirror(slot) : startMirror(slot);
    }
    function heroKeyMouse() {
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      const kmSlot = state.features && state.features.keyMouse && state.features.keyMouse.slots
        && state.features.keyMouse.slots[slot];
      if (kmSlot && kmSlot.opening) return;
      return (kmSlot && kmSlot.active) ? stopKeyMouse(slot) : startKeyMouse(slot);
    }
    function heroPcMode() {
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      const pmSlot = state.features && state.features.pcMode && state.features.pcMode.slots
        && state.features.pcMode.slots[slot];
      if (pmSlot && pmSlot.starting) return;
      return (pmSlot && pmSlot.running) ? stopPcMode(slot) : startPcMode(slot);
    }
    async function heroVdfs(allowElevation = false, targetSlot = '') {
      const slot = String(targetSlot || (state.connections && state.connections.activeSlot) || 'phone').trim() || 'phone';
      const vdfs = (state.features && state.features.vdfs) || state.vdfs || {};
      const vSlot = (vdfs.slots && vdfs.slots[slot]) || {};
      const drive = (state.features && state.features.drive) || state.drive || {};
      const dSlot = (drive.slots && drive.slots[slot]) || {};
      if (vSlot.starting || dSlot.mounting) return;

      if (dSlot.mounted || vSlot.active) {
        try {
          if (dSlot.mounted) {
            const res = await api('/api/drive/unmount', 'POST', { slot });
            if (!state.features) state.features = {};
            state.features.drive = res.drive;
            state.drive = res.drive;
          }
          if (vSlot.active) {
            const res = await api('/api/vdfs/stop', 'POST', { slot });
            if (!state.features) state.features = {};
            state.features.vdfs = res.vdfs;
            state.vdfs = res.vdfs;
          }
          renderHero();
          renderCloudCard();
          showToast('虚拟磁盘已卸载');
        } catch (err) {
          showErrorToast(`卸载虚拟磁盘失败: ${err.message}`);
        }
        return;
      }

      const cloud = (state.features && state.features.cloud) || state.cloud || {};
      const conn = state.connections && state.connections[slot];
      const nearConnected = Boolean(conn && conn.status === 'connected');
      const isAdb = Boolean(conn && isAdbOnlyConn(conn));

      if (nearConnected) {
        try {
          const driveRes = await api('/api/drive/mount', 'POST', { slot, allowElevation: Boolean(allowElevation) });
          if (!state.features) state.features = {};
          state.features.drive = driveRes.drive;
          state.drive = driveRes.drive;
          const nextDriveSlot = (driveRes.drive && driveRes.drive.slots && driveRes.drive.slots[slot]) || {};

          // Best-effort start official VDFS alongside WebDAV drive for vivo Near devices
          if (!isAdb && vdfs.available !== false) {
            api('/api/vdfs/start', 'POST', { slot })
              .then((vRes) => {
                if (!state.features) state.features = {};
                state.features.vdfs = vRes.vdfs;
                state.vdfs = vRes.vdfs;
                renderHero();
                renderCloudCard();
              })
              .catch(() => {});
          }

          renderHero();
          renderCloudCard();

          if (nextDriveSlot.needsWebClientElevation) {
            showToast('需要启用 Windows WebClient 服务才能挂载本地盘符', '管理员启用并挂载', () => heroVdfs(true, slot), 'warn', 8000);
          } else if (nextDriveSlot.mounted) {
            const lbl = nextDriveSlot.driveLabel ? `${nextDriveSlot.driveLabel} · ` : '';
            showToast(`虚拟磁盘已挂载 (${lbl}${nextDriveSlot.driveLetter}\\)`, '打开磁盘', () => openVdfsFolder(slot), 'success');
          } else {
            showToast('虚拟磁盘服务已就绪', '打开磁盘', () => openVdfsFolder(slot), 'success');
          }
        } catch (err) {
          appendLog({ time: new Date().toISOString(), level: 'error', tag: 'DRIVE', message: err.message });
          showErrorToast(`虚拟磁盘挂载失败: ${err.message}`);
        }
        return;
      }

      try {
        const cloudPeer = (typeof getCloudPeerForSlot === 'function' ? getCloudPeerForSlot(slot) : null)
          || (Array.isArray(cloud.peers) ? cloud.peers.find((p) => p && p.status === 'connected') : null);
        if (!cloudPeer) {
          showToast('请先连接设备后再挂载虚拟磁盘');
          return;
        }
        const driveRes = await api('/api/drive/mount', 'POST', {
          slot,
          cloudDeviceId: cloudPeer.cloudDeviceId,
          allowElevation: Boolean(allowElevation),
        });
        if (!state.features) state.features = {};
        state.features.drive = driveRes.drive;
        state.drive = driveRes.drive;
        const nextDriveSlot = (driveRes.drive && driveRes.drive.slots && driveRes.drive.slots[slot]) || {};

        // Best-effort start official VDFS alongside WebDAV drive
        if (vdfs.available !== false) {
          api('/api/vdfs/start', 'POST', { slot, cloudDeviceId: cloudPeer.cloudDeviceId })
            .then((vRes) => {
              if (!state.features) state.features = {};
              state.features.vdfs = vRes.vdfs;
              state.vdfs = vRes.vdfs;
              renderHero();
              renderCloudCard();
            })
            .catch(() => {});
        }

        renderHero();
        renderCloudCard();

        if (nextDriveSlot.needsWebClientElevation) {
          showToast('需要启用 Windows WebClient 服务才能在「此电脑」显示盘符', '管理员启用并挂载', () => heroVdfs(true, slot), 'warn', 8000);
        } else if (nextDriveSlot.mounted) {
          const lbl = nextDriveSlot.driveLabel ? `${nextDriveSlot.driveLabel} · ` : '';
          showToast(`跨网虚拟磁盘已挂载 (${lbl}${nextDriveSlot.driveLetter}\\)`, '打开磁盘', () => openVdfsFolder(slot), 'success');
        } else {
          showToast('跨网虚拟磁盘已挂载', '打开磁盘', () => openVdfsFolder(slot), 'success');
        }
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'VDFS', message: err.message });
        showErrorToast(`虚拟磁盘挂载失败: ${err.message}`);
      }
    }
    async function openVdfsFolder(targetSlot = '') {
      const slot = String(targetSlot || (state.connections && state.connections.activeSlot) || 'phone').trim() || 'phone';
      const drive = (state.features && state.features.drive) || state.drive || {};
      const dSlot = (drive.slots && drive.slots[slot]) || {};
      try {
        if (dSlot.mounted) {
          await api('/api/drive/open', 'POST', { slot });
          return;
        }
        if (dSlot.needsWebClientElevation) {
          showToast('Windows WebClient 服务未启动，启用后才能打开本地虚拟盘符', '管理员启用并挂载', () => heroVdfs(true, slot), 'warn', 8000);
          return;
        }
        const conn = state.connections && state.connections[slot];
        const nearConnected = Boolean(conn && conn.status === 'connected');
        const cloudPeer = !nearConnected && typeof getCloudPeerForSlot === 'function' ? getCloudPeerForSlot(slot) : null;
        if (nearConnected || cloudPeer) {
          const mountBody = cloudPeer ? { slot, cloudDeviceId: cloudPeer.cloudDeviceId } : { slot };
          const driveRes = await api('/api/drive/mount', 'POST', mountBody);
          if (!state.features) state.features = {};
          state.features.drive = driveRes.drive;
          state.drive = driveRes.drive;
          const nextSlot = (driveRes.drive && driveRes.drive.slots && driveRes.drive.slots[slot]) || {};
          renderHero();
          renderCloudCard();
          if (nextSlot.mounted) {
            await api('/api/drive/open', 'POST', { slot });
            return;
          }
          if (nextSlot.needsWebClientElevation) {
            showToast('需要启用 Windows WebClient 服务才能在「此电脑」打开盘符', '管理员启用并挂载', () => heroVdfs(true, slot), 'warn', 8000);
            return;
          }
        }
        await api('/api/vdfs/open-folder', 'POST', { slot });
      } catch (err) {
        showErrorToast(`打开虚拟磁盘目录失败: ${err.message}`);
      }
    }
    function renderCloudCard() {
      const cloud = (state.features && state.features.cloud) || state.cloud || {};
      const badge = document.getElementById('cloudGatewayBadge');
      const toggleBtn = document.getElementById('btnCloudToggleWs');
      const statusHint = document.getElementById('cloudStatusHint');
      const trafficRow = document.getElementById('cloudTrafficRow');
      const listEl = document.getElementById('cloudDeviceList');
      if (!badge || !toggleBtn || !statusHint || !listEl) return;

      if (cloud.wsConnected) {
        badge.className = 'tag ok';
        badge.textContent = '网关在线';
        toggleBtn.textContent = '断开网关';
      } else if (cloud.wsState === 'connecting') {
        badge.className = 'tag warn';
        badge.textContent = '连接中…';
        toggleBtn.textContent = '断开网关';
      } else {
        badge.className = 'tag';
        badge.textContent = '未连接';
        toggleBtn.textContent = '连接云端网关';
      }

      const demoMode = isDemoMode();
      const loginTxt = cloud.loggedIn
        ? (demoMode ? '账号已登录' : `账号已登录 (${escapeHtml(cloud.openId || '')})`)
        : '未登录 vivo 账号';
      const errTxt = cloud.lastError ? ` · 最近错误: ${escapeHtml(cloud.lastError)}` : '';
      statusHint.innerHTML = demoMode
        ? `${loginTxt}${cloud.wsConnected ? ` · 心跳 ${Number(cloud.pingCount) || 0}` : ''}${errTxt}`
        : `${loginTxt} · 本机云端 ID: <code>${escapeHtml(cloud.pcDeviceId || '-')}</code>${cloud.wsConnected ? ` · 心跳 ${Number(cloud.pingCount) || 0}` : ''}${errTxt}`;

      if (trafficRow) {
        const tf = cloud.traffic;
        const lt = cloud.lastTransfer;
        const parts = [];
        if (tf && tf.total > 0) {
          const remain = tf.remaining !== undefined ? Number(tf.remaining) : Math.max(0, tf.total - (tf.used || 0));
          parts.push(`中转流量 (${tf.module || 'vdfs'}): 已用 ${formatBytes(tf.used || 0)} / 总额度 ${formatBytes(tf.total)}（剩余 ${formatBytes(remain)}）${tf.fileTotal ? ` · 单文件上限 ${formatBytes(tf.fileTotal)}` : ''}`);
        } else if (cloud.wsConnected) {
          parts.push('点击「刷新流量与设备」查询剩余中转流量');
        }
        if (lt && lt.fileName) {
          const lastBase = `最近传输: ${lt.fileName} (${formatBytes(lt.bytes || 0)})`;
          parts.push(
            lt.hasTraffic
              ? `${lastBase} · 传输后已用 ${formatBytes(lt.used || 0)} / 剩余 ${formatBytes(lt.remaining || 0)}`
              : lastBase
          );
        }
        trafficRow.textContent = parts.join(' ｜ ');
      }

      const peers = Array.isArray(cloud.peers) ? cloud.peers : [];
      const known = Array.isArray(cloud.knownDevices) ? cloud.knownDevices : [];
      const seenIds = new Set();
      const merged = [];
      for (const p of peers) {
        if (!p || !p.cloudDeviceId) continue;
        seenIds.add(p.cloudDeviceId);
        merged.push({ ...p, connected: p.status === 'connected' });
      }
      for (const k of known) {
        if (!k || !k.cloudDeviceId || seenIds.has(k.cloudDeviceId)) continue;
        seenIds.add(k.cloudDeviceId);
        merged.push({ ...k, status: 'offline', connected: false });
      }

      if (!merged.length) {
        listEl.innerHTML = '<div class="empty">暂无已记录的云端设备。先在局域网或 PreConnect 连接过 vivo 设备后会自动记录，也可在下方手动输入 cloudDeviceId 唤醒。</div>';
        return;
      }

      listEl.innerHTML = merged.map((dev) => {
        const cid = escapeHtml(dev.cloudDeviceId);
        const typeLabel = dev.deviceType === 'pad' ? '平板' : '手机';
        const stTag = dev.connected
          ? '<span class="tag ok">跨网已连接</span>'
          : dev.status === 'waking'
            ? '<span class="tag warn">VPush 唤醒中…</span>'
            : dev.status === 'connecting'
              ? '<span class="tag warn">连接中…</span>'
              : '<span class="tag">待唤醒</span>';
        const safeName = escapeHtml(dev.deviceName || dev.cloudDeviceId);
        const dispName = escapeHtml(demoMode ? maskDeviceName(dev.deviceName || dev.cloudDeviceId, { isPad: dev.deviceType === 'pad' }) : (dev.deviceName || dev.cloudDeviceId));
        const metaRow = demoMode
          ? ''
          : `<div class="device-meta">cloudDeviceId: ${cid}${dev.mobileDeviceId ? ` · deviceId: ${escapeHtml(dev.mobileDeviceId)}` : ''}</div>`;
        return `
          <div class="device-item">
            <div>
              <div class="device-name">${dispName} <span class="tag">${typeLabel}</span>${stTag}</div>
              ${metaRow}
            </div>
            <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
              ${dev.connected
                ? `<button class="sm" onclick="mountCloudVdfs('${cid}', '${escapeHtml(dev.deviceType || 'phone')}')">挂载虚拟磁盘</button><button class="danger sm" onclick="disconnectCloudDevice('${cid}')">断开</button>`
                : `<button class="primary sm" data-safe-action="cloud-connect" data-cid="${cid}" data-name="${escapeHtml(dev.deviceName || dev.cloudDeviceId || '')}" data-device-type="${escapeHtml(dev.deviceType || 'phone')}">跨网唤醒连接</button>`}
            </div>
          </div>
        `;
      }).join('');
    }
    async function toggleCloudWs() {
      const cloud = (state.features && state.features.cloud) || state.cloud || {};
      try {
        const endpoint = cloud.wsConnected ? '/api/cloud/disconnect-ws' : '/api/cloud/connect-ws';
        const res = await api(endpoint, 'POST', {});
        if (!state.features) state.features = {};
        state.features.cloud = res.cloud;
        state.cloud = res.cloud;
        renderCloudCard();
        renderHero();
        showToast(res.cloud.wsConnected ? '云端跨网网关已连接' : '已断开云端网关');
      } catch (err) {
        showToast(`云端网关操作失败: ${err.message}`);
      }
    }
    async function refreshCloudInfo() {
      try {
        const stRes = await api('/api/cloud/status');
        if (!state.features) state.features = {};
        state.features.cloud = stRes.cloud;
        state.cloud = stRes.cloud;
        if (stRes.cloud && stRes.cloud.wsConnected) {
          await api('/api/cloud/devices').catch(() => {});
          await api('/api/cloud/traffic?module=vdfs').catch(() => {});
        }
        renderCloudCard();
      } catch (err) {
        showToast(`刷新云端状态失败: ${err.message}`);
      }
    }
    async function connectCloudDevice(cloudDeviceId, deviceName = '', deviceType = 'phone') {
      try {
        showToast('正在连接云端网关并唤醒目标设备…');
        const res = await api('/api/cloud/connect-device', 'POST', { cloudDeviceId, deviceName, deviceType });
        if (!state.features) state.features = {};
        state.features.cloud = res.cloud;
        state.cloud = res.cloud;
        if (res.connections) state.connections = res.connections;
        renderCloudCard();
        if (state.connections && typeof renderConnections === 'function') renderConnections(state.connections);
        else renderHero();
        const curSlot = (state.connections && state.connections.activeSlot) || 'phone';
        const curConn = state.connections && state.connections[curSlot];
        const curCloud = typeof getCloudPeerForSlot === 'function' ? getCloudPeerForSlot(curSlot) : null;
        if ((!curConn || curConn.status !== 'connected') && !curCloud && typeof _getCloudPeerSlotMap === 'function') {
          for (const [slotKey, peerObj] of _getCloudPeerSlotMap().entries()) {
            if (peerObj && peerObj.cloudDeviceId === ((res.peer && res.peer.cloudDeviceId) || cloudDeviceId)) {
              if (typeof switchActiveSlot === 'function') switchActiveSlot(slotKey, { skipFmLoad: true }).catch(() => {});
              break;
            }
          }
        }
        showToast(`跨网连接成功: ${isDemoMode() ? maskDeviceName(deviceName || cloudDeviceId, { isPad: deviceType === 'pad' }) : ((res.peer && res.peer.deviceName) || cloudDeviceId)}`, '', null, 'success');
      } catch (err) {
        showToast(`跨网连接失败: ${err.message}`);
      }
    }
    async function connectCloudDeviceManual() {
      const inp = document.getElementById('cloudTargetDeviceId');
      const cid = inp ? inp.value.trim() : '';
      if (!cid) {
        showToast('请输入目标设备 cloudDeviceId');
        return;
      }
      await connectCloudDevice(cid, cid, 'phone');
    }
    async function disconnectCloudDevice(cloudDeviceId) {
      try {
        const res = await api('/api/cloud/disconnect-device', 'POST', { cloudDeviceId });
        if (!state.features) state.features = {};
        state.features.cloud = res.cloud;
        state.cloud = res.cloud;
        if (res.connections) state.connections = res.connections;
        renderCloudCard();
        if (state.connections && typeof renderConnections === 'function') renderConnections(state.connections);
        else renderHero();
        showToast('已断开跨网设备');
      } catch (err) {
        showToast(`断开跨网设备失败: ${err.message}`);
      }
    }
    async function mountCloudVdfs(cloudDeviceId, deviceType = 'phone', allowElevation = false) {
      let slot = deviceType === 'pad' ? 'pad' : 'phone';
      if (typeof _getCloudPeerSlotMap === 'function') {
        for (const [k, p] of _getCloudPeerSlotMap().entries()) {
          if (p && p.cloudDeviceId === cloudDeviceId) { slot = k; break; }
        }
      }
      try {
        const driveRes = await api('/api/drive/mount', 'POST', { slot, cloudDeviceId, allowElevation: Boolean(allowElevation) });
        if (!state.features) state.features = {};
        state.features.drive = driveRes.drive;
        state.drive = driveRes.drive;
        const nextDriveSlot = (driveRes.drive && driveRes.drive.slots && driveRes.drive.slots[slot]) || {};
        api('/api/vdfs/start', 'POST', { slot, cloudDeviceId })
          .then((res) => {
            if (!state.features) state.features = {};
            state.features.vdfs = res.vdfs;
            state.vdfs = res.vdfs;
            renderHero();
            renderCloudCard();
          })
          .catch(() => {});
        renderHero();
        renderCloudCard();
        if (nextDriveSlot.needsWebClientElevation) {
          showToast('需要启用 Windows WebClient 服务才能在「此电脑」显示盘符', '管理员启用并挂载', () => mountCloudVdfs(cloudDeviceId, deviceType, true), 'warn', 8000);
        } else if (nextDriveSlot.mounted) {
          const lbl = nextDriveSlot.driveLabel ? `${nextDriveSlot.driveLabel} · ` : '';
          showToast(`跨网虚拟磁盘已挂载 (${lbl}${nextDriveSlot.driveLetter}\\)`, '打开磁盘', () => openVdfsFolder(slot), 'success');
        } else {
          showToast('跨网虚拟磁盘已挂载', '打开磁盘', () => openVdfsFolder(slot), 'success');
        }
      } catch (err) {
        showToast(`跨网挂载虚拟磁盘失败: ${err.message}`);
      }
    }
    async function probeCloudDevice() {
      const inp = document.getElementById('cloudTargetDeviceId');
      const cloud = (state.features && state.features.cloud) || state.cloud || {};
      const cid = (inp && inp.value.trim()) || (cloud.peers && cloud.peers[0] && cloud.peers[0].cloudDeviceId) || '';
      if (!cid) {
        showToast('请先连接云端设备或输入 cloudDeviceId');
        return;
      }
      try {
        const res = await api('/api/cloud/probe', 'POST', { cloudDeviceId: cid, router: '/baseinfo', params: {} });
        appendLog({ time: new Date().toISOString(), level: 'info', tag: 'CLOUD', message: `/baseinfo 响应: ${JSON.stringify(res.result)}` });
        showToast('跨网探测成功，详情已写入日志', '', null, 'success');
      } catch (err) {
        showToast(`跨网探测失败: ${err.message}`);
      }
    }
    async function startPcMode(slot = 'phone') {
      try {
        const quality = Number(document.getElementById('mirrorQualitySelect')?.value ?? 2);
        const res = await api('/api/pcmode/start', 'POST', { slot, quality });
        if (!state.features) state.features = {};
        if (res.pcMode) state.features.pcMode = res.pcMode;
        renderFeatureButtons();
        renderHero();
        showToast(`${slotName(slot)} 电脑模式已开启`);
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'PCMODE', message: err.message });
        showToast(`电脑模式开启失败: ${err.message}`);
      }
    }
    async function stopPcMode(slot = 'all') {
      try {
        const res = await api('/api/pcmode/stop', 'POST', { slot });
        if (!state.features) state.features = {};
        if (res.pcMode) state.features.pcMode = res.pcMode;
        renderFeatureButtons();
        renderHero();
        showToast('已关闭手机端电脑模式');
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'PCMODE', message: err.message });
        showErrorToast('关闭电脑模式失败', err);
      }
    }
    function syncPcModeSettingsUi() {
      const pm = (state.features && state.features.pcMode) || {};
      const audioVal = Number(pm.audioOutputDevice || 0);
      const pcBtn = document.getElementById('pcModeAudioPc');
      const phoneBtn = document.getElementById('pcModeAudioPhone');
      if (pcBtn) pcBtn.classList.toggle('active', audioVal !== 1);
      if (phoneBtn) phoneBtn.classList.toggle('active', audioVal === 1);
      const fileSel = document.getElementById('pcModeFileMethodSelect');
      if (fileSel && pm.fileOpenMethod !== undefined) {
        fileSel.value = String(pm.fileOpenMethod);
      }
    }
    async function setPcModeAudio(val) {
      try {
        const res = await api('/api/pcmode/settings', 'POST', { audioOutputDevice: Number(val) === 1 ? 1 : 0 });
        if (!state.features) state.features = {};
        if (res.pcMode) state.features.pcMode = res.pcMode;
        syncPcModeSettingsUi();
        showToast(Number(val) === 1 ? '电脑模式声音将从手机播放' : '电脑模式声音将从电脑播放');
      } catch (err) {
        showToast(`设置失败: ${err.message}`);
      }
    }
    async function setPcModeFileMethod(val) {
      try {
        const res = await api('/api/pcmode/settings', 'POST', { fileOpenMethod: Number(val) });
        if (!state.features) state.features = {};
        if (res.pcMode) state.features.pcMode = res.pcMode;
        syncPcModeSettingsUi();
      } catch (err) {
        showToast(`设置失败: ${err.message}`);
      }
    }
    function renderHero() {
      const c = state.connections || {};
      const slot = c.activeSlot || 'phone';
      const conn = c[slot] || state.connection || {};
      const ok = conn.status === 'connected';
      const cloudPeer = !ok ? getCloudPeerForSlot(slot) : null;
      const effOk = ok || Boolean(cloudPeer);
      const adbOnly = ok && isAdbOnlyConn(conn);
      const d = ok ? (conn.deviceInfo || {}) : ((cloudPeer && cloudPeer.deviceInfo) || {});
      const isPad = isPadSlot(slot);
      const label = isPad ? '平板' : '手机';
      const vdfs = (state.features && state.features.vdfs) || state.vdfs || {};
      const vdfsSlot = (vdfs.slots && vdfs.slots[slot]) || {};
      const drive = (state.features && state.features.drive) || state.drive || {};
      const driveSlot = (drive.slots && drive.slots[slot]) || {};
      const vdfsActive = Boolean(vdfsSlot.active);
      const driveMounted = Boolean(driveSlot.mounted);
      const driveSuffix = driveMounted && driveSlot.driveLetter
        ? ` · 虚拟盘 ${driveSlot.driveLetter}\\${driveSlot.driveLabel ? ` (${driveSlot.driveLabel})` : ''}`
        : (vdfsActive ? ' · VDFS 已挂载' : '');

      const nameEl = document.getElementById('heroName');
      if (nameEl) {
        const rawHeroName = ok
          ? (d.mobileDeviceName || conn.ip || `已连接${label}`)
          : cloudPeer
            ? (cloudPeer.deviceName || d.mobileDeviceName || `云端 vivo ${label}`)
            : '';
        nameEl.textContent = ok || cloudPeer
          ? (isDemoMode() ? maskDeviceName(rawHeroName, { slot, isPad }) : rawHeroName)
          : conn.status === 'connecting'
            ? `正在连接${label}…`
            : `${label}未连接`;
      }

      const connBadge = document.getElementById('connBadge');
      const connStateText = document.getElementById('connStateText');
      const protoBadge = document.getElementById('protoBadge');
      const hbBadge = document.getElementById('hbBadge');
      if (cloudPeer) {
        if (connBadge) connBadge.className = 'badge connected';
        if (connStateText) connStateText.textContent = '已连接';
        if (protoBadge) {
          protoBadge.style.display = 'inline-flex';
          protoBadge.textContent = `云端跨网 · x-trans${driveSuffix}`;
        }
        renderHomeBatteryBadge(hbBadge, d, true);
        if (typeof renderFmControls === 'function') renderFmControls(true);
        const cells = buildDeviceInfoCells(d, cloudPeer.deviceName || d.mobileDeviceName || '');
        renderDeviceInfoGrid(cells);
      } else if (ok && protoBadge && driveSuffix) {
        const baseProto = isDemoMode()
          ? (adbOnly ? 'ADB · 通用安卓' : conn.mode === 'demo' ? '演示设备' : `${(conn.mode || '').toUpperCase() || 'LAN'} · 已连接`)
          : (conn.mode === 'demo'
            ? '演示设备'
            : adbOnly
              ? `ADB · 通用安卓 · ${conn.serial || '-'}`
              : `${(conn.mode || '').toUpperCase()} · ${conn.scheme}/${conn.wsScheme} · ${conn.ip}:${conn.port}`);
        protoBadge.style.display = 'inline-flex';
        protoBadge.textContent = `${baseProto}${driveSuffix}`;
        renderHomeBatteryBadge(hbBadge, d, true);
      } else if (ok) {
        renderHomeBatteryBadge(hbBadge, d, true);
      } else {
        renderHomeBatteryBadge(hbBadge, null, false);
      }

      const dcBtn = document.getElementById('disconnectBtn');
      if (dcBtn) {
        dcBtn.textContent = `断开此${label}`;
        dcBtn.disabled = !(conn.status === 'connected' || conn.status === 'connecting' || cloudPeer);
      }
      const dcAllBtn = document.getElementById('disconnectAllBtn');
      if (dcAllBtn) {
        const cloudInfoAll = (state.features && state.features.cloud) || state.cloud || {};
        const anyCloudAlive = Array.isArray(cloudInfoAll.peers) && cloudInfoAll.peers.some((p) => p && p.status === 'connected');
        const anyAlive = anyCloudAlive || getAllDeviceEntries().some((x) => x && (x.status === 'connected' || x.status === 'connecting'));
        dcAllBtn.disabled = !anyAlive;
      }
      const { availByte: avail, totalByte: total } = resolveDeviceStorageBytes(d);
      const stEl = document.getElementById('heroStorage');
      const bar = document.getElementById('heroStorageBar');
      if (effOk && total > 0) {
        const used = Math.max(0, total - (avail || 0));
        stEl.textContent = '';
        stEl.style.display = 'none';
        bar.style.width = `${Math.min(100, (used / total) * 100).toFixed(1)}%`;
      } else if (ok && adbOnly) {
        const brandTxt = d.brandLabel || d.mobileBrand || 'Android';
        stEl.textContent = `${brandTxt} · 通用 ADB 已连接`;
        stEl.style.display = '';
        bar.style.width = '0';
      } else if (cloudPeer) {
        const cloudInfo = (state.features && state.features.cloud) || state.cloud || {};
        const tr = cloudInfo.traffic;
        const remainTxt = tr && tr.total > 0 ? ` · 剩余流量 ${formatBytes(Math.max(0, tr.total - (tr.used || 0)))}` : '';
        stEl.textContent = `vivo 云端跨网互联${remainTxt}${driveSuffix}`;
        stEl.style.display = '';
        bar.style.width = '0';
      } else {
        if (ok) {
          stEl.textContent = '';
          stEl.style.display = 'none';
        } else {
          stEl.textContent = '前往「连接中心」建立连接';
          stEl.style.display = '';
        }
        bar.style.width = '0';
      }
      const art = document.getElementById('heroArt');
      if (art) {
        renderHeroArt(art, { effOk, isPad, deviceInfo: d });
      }
      const mBtn = document.getElementById('heroMirrorBtn');
      if (mBtn) {
        const sl = state.features && state.features.screenMirror && state.features.screenMirror.slots;
        const run = Boolean(sl && sl[slot] && sl[slot].running);
        const adb = Boolean(findAdbForSlot(slot));
        const mirrorEngine = (document.getElementById('mirrorEngineSelect') && document.getElementById('mirrorEngineSelect').value) || 'web';
        mBtn.lastChild.textContent = run ? '关闭投屏' : '投屏';
        mBtn.disabled = !ok && !adb && !run && mirrorEngine !== 'adb';
      }
      const pmBtn = document.getElementById('heroPcModeBtn');
      const pmSlots = state.features && state.features.pcMode && state.features.pcMode.slots;
      const pm = (pmSlots && pmSlots[slot]) || {};
      const pmRunning = Boolean(pm.running);
      const pmStarting = Boolean(pm.starting);
      if (pmBtn) {
        pmBtn.style.display = (!isPad && !adbOnly) ? '' : 'none';
        pmBtn.classList.toggle('km-active', pmRunning);
        pmBtn.lastChild.textContent = pmStarting ? '开启中…' : pmRunning ? '关闭电脑模式' : '电脑模式';
        pmBtn.disabled = isPad || adbOnly || pmStarting || (!ok && !pmRunning);
      }
      const kmBtn = document.getElementById('heroKeyMouseBtn');
      const kmSetBtn = document.getElementById('heroKeyMouseSettingsBtn');
      const kmSlots = state.features && state.features.keyMouse && state.features.keyMouse.slots;
      const km = (kmSlots && kmSlots[slot]) || {};
      const kmActive = Boolean(km.active);
      const kmOpening = Boolean(km.opening);
      if (kmBtn) {
        kmBtn.style.display = (isPad && !adbOnly) ? '' : 'none';
        kmBtn.classList.toggle('km-active', kmActive);
        kmBtn.lastChild.textContent = kmOpening ? '开启中…' : kmActive ? '关闭键鼠协同' : '键鼠协同';
        kmBtn.disabled = !isPad || adbOnly || kmOpening || (!ok && !kmActive);
      }
      if (kmSetBtn) {
        kmSetBtn.style.display = (isPad && !adbOnly && kmActive) ? '' : 'none';
      }
      const vdfsBtn = document.getElementById('heroVdfsBtn');
      const vdfsOpenBtn = document.getElementById('heroVdfsOpenBtn');
      const anyMounted = driveMounted || vdfsActive;
      const anyStarting = Boolean(vdfsSlot.starting || driveSlot.mounting);
      const cloudInfo = (state.features && state.features.cloud) || state.cloud || {};
      const anyCloudConnected = Array.isArray(cloudInfo.peers) && cloudInfo.peers.some((p) => p && p.status === 'connected');
      if (vdfsBtn) {
        vdfsBtn.style.display = '';
        vdfsBtn.classList.toggle('km-active', anyMounted);
        vdfsBtn.lastChild.textContent = anyStarting
          ? '挂载中…'
          : driveMounted && driveSlot.driveLetter
            ? `关闭虚拟磁盘 (${driveSlot.driveLetter})`
            : vdfsActive
              ? '关闭虚拟磁盘'
              : '虚拟磁盘';
        vdfsBtn.disabled = anyStarting || (!ok && !anyCloudConnected && !anyMounted);
      }
      if (vdfsOpenBtn) {
        vdfsOpenBtn.style.display = anyMounted ? '' : 'none';
        if (vdfsOpenBtn.lastChild) {
          vdfsOpenBtn.lastChild.textContent = driveMounted && driveSlot.driveLetter ? `打开 ${driveSlot.driveLetter}\\` : '打开磁盘';
        }
      }
      const sub = document.getElementById('profileSub');
      const av = document.getElementById('avatarLetter');
      if (state.account && state.account.loggedIn) {
        if (isDemoMode()) {
          if (sub) sub.textContent = getMaskedProfileSub();
          if (av) av.textContent = 'V';
        } else {
          const nick = state.account.nickName || state.account.phone || state.account.openId || 'V';
          if (sub) sub.textContent = nick;
          if (av) {
            const initial = escapeHtml(String(nick).slice(0, 1).toUpperCase() || 'V');
            if (state.account.avatar) {
              av.innerHTML = `<img src="${escapeHtml(state.account.avatar)}" alt="" style="width:100%;height:100%;border-radius:50%;object-fit:cover;" data-fallback-initial="${initial}" />`;
            } else {
              av.textContent = String(nick).slice(0, 1).toUpperCase();
            }
          }
        }
      } else {
        if (sub) sub.textContent = '游客模式 · 点击登录';
        if (av) av.textContent = 'V';
      }
      syncNav();
    }
    let _batchRenderDepth = 0;
    (function wrapRenderers() {
      for (const name of ['renderConnections', 'renderConnection', 'renderFeatureButtons', 'renderAccount', 'renderUsbDevices']) {
        const orig = window[name];
        window[name] = function () {
          const r = orig.apply(this, arguments);
          if (_batchRenderDepth === 0) {
            try { renderHero(); } catch (_) {}
          }
          return r;
        };
      }
    })();

    (function initTips() {
      const tip = document.getElementById('tip');
      const truncSel = '.hero-name, .feature-label, .info-v, .device-name, .seg-label';
      const skipTitleTags = new Set(['SVG', 'TITLE', 'SCRIPT', 'STYLE', 'IFRAME']);
      let activeTarget = null;
      let showTimer = null;
      let isVisible = false;

      function promoteNativeTitle(el) {
        if (!el || el.nodeType !== 1) return;
        if (skipTitleTags.has(el.tagName)) return;
        if (!el.hasAttribute('title')) return;
        const raw = (el.getAttribute('title') || '').trim();
        el.removeAttribute('title');
        if (raw) {
          el.setAttribute('data-tip', raw);
        } else {
          el.removeAttribute('data-tip');
        }
      }

      function promoteSubtreeTitles(root) {
        if (!root || root.nodeType !== 1) return;
        promoteNativeTitle(root);
        if (root.querySelectorAll) {
          root.querySelectorAll('[title]').forEach(promoteNativeTitle);
        }
      }

      promoteSubtreeTitles(document.body);
      if (typeof MutationObserver === 'function' && document.body) {
        const obs = new MutationObserver((mutations) => {
          for (const m of mutations) {
            if (m.type === 'attributes' && m.attributeName === 'title') {
              promoteNativeTitle(m.target);
            } else if (m.type === 'childList' && m.addedNodes && m.addedNodes.length) {
              for (const n of m.addedNodes) {
                promoteSubtreeTitles(n);
              }
            }
          }
        });
        obs.observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['title'],
        });
      }

      function hideTip() {
        clearTimeout(showTimer);
        showTimer = null;
        activeTarget = null;
        isVisible = false;
        tip.classList.remove('show', 'tip-right');
      }

      function positionTip(el, isRight) {
        const r = el.getBoundingClientRect();
        const w = tip.offsetWidth;
        const h = tip.offsetHeight;
        if (isRight) {
          tip.classList.add('tip-right');
          let left = r.right + 10;
          if (left + w > window.innerWidth - 8) {
            left = Math.max(8, r.left);
            tip.classList.remove('tip-right');
            tip.style.left = `${left}px`;
            tip.style.top = `${Math.max(8, Math.min(window.innerHeight - h - 8, r.bottom + 6))}px`;
            return;
          }
          tip.style.left = `${left}px`;
          tip.style.top = `${Math.max(8, Math.min(window.innerHeight - h - 8, r.top + (r.height - h) / 2))}px`;
        } else {
          tip.classList.remove('tip-right');
          const centeredLeft = r.left + (r.width - w) / 2;
          const left = Math.max(8, Math.min(window.innerWidth - w - 8, centeredLeft));
          let top = r.bottom + 6;
          if (top + h > window.innerHeight - 8) {
            top = Math.max(8, r.top - h - 6);
          }
          tip.style.left = `${left}px`;
          tip.style.top = `${top}px`;
        }
      }

      function showForTarget(el, text, isRight) {
        clearTimeout(showTimer);
        const run = () => {
          if (activeTarget !== el) return;
          tip.textContent = text;
          tip.classList.toggle('tip-right', isRight);
          positionTip(el, isRight);
          tip.classList.add('show');
          isVisible = true;
        };
        if (isVisible && isRight) {
          run();
        } else {
          showTimer = setTimeout(run, 160);
        }
      }

      document.addEventListener('pointerover', (e) => {
        const navBtn = e.target.closest && e.target.closest('.drawer .nav');
        if (navBtn) {
          if (activeTarget === navBtn) return;
          activeTarget = navBtn;
          const text = (navBtn.getAttribute('data-tip') || navBtn.getAttribute('data-full-name') || navBtn.textContent || '').trim();
          if (!text) { hideTip(); return; }
          showForTarget(navBtn, text, true);
          return;
        }
        const drawerTip = e.target.closest && e.target.closest('.drawer [data-tip]');
        if (drawerTip) {
          if (activeTarget === drawerTip) return;
          const text = (drawerTip.getAttribute('data-tip') || '').trim();
          if (!text) { hideTip(); return; }
          activeTarget = drawerTip;
          showForTarget(drawerTip, text, true);
          return;
        }
        const titled = e.target.closest && e.target.closest('[title]');
        if (titled) promoteNativeTitle(titled);
        const tipEl = e.target.closest && e.target.closest('[data-tip]');
        if (tipEl) {
          if (activeTarget === tipEl) return;
          const text = (tipEl.getAttribute('data-tip') || '').trim();
          if (!text) return;
          activeTarget = tipEl;
          showForTarget(tipEl, text, false);
          return;
        }
        const el = e.target.closest && e.target.closest(truncSel);
        if (!el) return;
        if (el.scrollWidth <= el.clientWidth + 1) return;
        if (activeTarget === el) return;
        const text = (el.textContent || '').trim();
        if (!text) return;
        activeTarget = el;
        showForTarget(el, text, false);
      });

      document.addEventListener('pointerout', (e) => {
        if (!activeTarget) return;
        const related = e.relatedTarget;
        if (related && activeTarget.contains(related)) return;
        hideTip();
      });

      document.addEventListener('pointerdown', hideTip);
      document.addEventListener('change', hideTip);
      document.addEventListener('mousedown', hideTip);
      document.addEventListener('scroll', hideTip, true);
      window.addEventListener('blur', hideTip);
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') hideTip();
      });
    })();

    function formatSavedStrategyLabel(strategy) {
      const map = {
        'already-connected': '已在连接中',
        'usb-10380': '有线 vivo USB',
        'adb-usb': '有线 ADB',
        'adb-wireless-online': '在线无线 ADB',
        'adb-mdns': 'mDNS 自动发现无线调试',
        'adb-wireless': '无线 ADB',
        'es-preconnect': 'vivo 近场预连接',
        'lan': 'vivo 局域网',
      };
      return map[strategy] || '快捷连接';
    }

    function findConnectedEntryForSaved(saved) {
      if (!saved) return null;
      return getAllDeviceEntries().find((c) => {
        if (!c || c.status !== 'connected') return false;
        const d = c.deviceInfo || {};
        if (saved.hardwareId && (c.hardwareId === saved.hardwareId || d.hardwareId === saved.hardwareId)) return true;
        if (saved.deviceId && (c.connectedDeviceId === saved.deviceId || d.phoneBleId === saved.deviceId)) return true;
        if (saved.usbSerial && c.serial === saved.usbSerial) return true;
        if (saved.wirelessSerial && c.serial === saved.wirelessSerial) return true;
        if (saved.lanIp && c.ip === saved.lanIp && c.mode !== 'adb') return true;
        return false;
      }) || null;
    }

    function renderSavedDevices(devices) {
      state.savedDevices = Array.isArray(devices) ? devices : [];
      renderEsDevices();
    }

    async function quickConnectSavedDevice(id, openMirror = false) {
      try {
        showToast('正在尝试快捷连接常用设备...', '', null, 'success', 3000);
        const res = await api('/api/devices/quick-connect', 'POST', { id });
        if (res.connections) renderConnections(res.connections);
        if (Array.isArray(res.savedDevices)) renderSavedDevices(res.savedDevices);
        const name = (res.connection && res.connection.deviceInfo && res.connection.deviceInfo.mobileDeviceName) || res.slot;
        showToast(`已连接「${isDemoMode() ? slotName(res.slot) : name}」(${formatSavedStrategyLabel(res.strategy)})`, '', null, 'success');
        if (openMirror && res.slot) {
          await startMirror(res.slot, true);
        }
      } catch (err) {
        appendLog({ time: new Date().toISOString(), level: 'error', tag: 'QUICK', message: err.message });
        showToast(err.message, '连接中心', () => navTo('connect'), undefined, 10000);
      }
    }

    async function toggleSavedDeviceProp(id, patch) {
      try {
        const res = await api('/api/devices/saved/update', 'POST', { id, ...(patch || {}) });
        if (Array.isArray(res.devices)) renderSavedDevices(res.devices);
      } catch (err) {
        showToast(`更新设备设置失败: ${err.message}`);
      }
    }

    async function deleteSavedDevice(id) {
      try {
        const res = await api('/api/devices/saved/delete', 'POST', { id });
        if (Array.isArray(res.devices)) renderSavedDevices(res.devices);
      } catch (err) {
        showToast(`移除失败: ${err.message}`);
      }
    }

    async function setAutoClip(on) {
      const next = Boolean(on);
      try { localStorage.setItem('vivo_auto_clip', next ? '1' : '0'); } catch (_) {}
      try {
        const res = await api('/api/app/prefs', 'POST', { autoClipboardSync: next });
        if (res && res.prefs) applyAppPrefs(res.prefs);
        showToast(next ? '已开启连接后自动同步剪贴板' : '已关闭连接后自动同步剪贴板', '', null, 'info', 3000);
      } catch (err) {
        const el = document.getElementById('autoClipCheck');
        if (el) el.checked = !(state.appPrefs && state.appPrefs.autoClipboardSync === false);
        showErrorToast('保存剪贴板自动开启设置失败', err);
      }
    }

    /* ===== Cloud Documents (原子笔记云端文档) ===== */
    function formatDocTime(ts) {
      const n = Number(ts) || 0;
      if (n <= 0) return '-';
      const dt = new Date(n);
      if (Number.isNaN(dt.getTime())) return '-';
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const d = String(dt.getDate()).padStart(2, '0');
      const hh = String(dt.getHours()).padStart(2, '0');
      const mm = String(dt.getMinutes()).padStart(2, '0');
      return `${y}-${m}-${d} ${hh}:${mm}`;
    }

    function setDocFilter(filterKey) {
      if (!state.docs) return;
      state.docs.filter = filterKey || 'all';
      document.querySelectorAll('#docsFilterTabs .docs-tab').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-doc-filter') === state.docs.filter);
      });
      renderDocsList();
    }

    function renderDocsList() {
      const body = document.getElementById('docsTableBody');
      const loginPrompt = document.getElementById('docsLoginPrompt');
      const tableWrap = document.getElementById('docsTableWrap');
      const uploadBtn = document.getElementById('btnDocsUpload');
      const demo = isDemoMode();
      const loggedIn = demo || Boolean(state.account && state.account.loggedIn);
      if (loginPrompt) loginPrompt.style.display = loggedIn ? 'none' : '';
      if (tableWrap) tableWrap.style.display = loggedIn ? '' : 'none';
      if (uploadBtn) uploadBtn.disabled = !loggedIn;
      const sumHint = document.getElementById('docsSummaryHint');
      if (sumHint && demo && state.docs && state.docs.counts) {
        sumHint.textContent = `演示模式 · 模拟云端文档 · 共 ${state.docs.counts.all || 0} 份`;
      }
      if (!loggedIn) return;

      const docsState = state.docs || { documents: [], counts: {}, filter: 'all' };
      const cnts = docsState.counts || {};
      const cntMap = {
        docCntAll: cnts.all || 0,
        docCntPdf: cnts.pdf || 0,
        docCntWord: cnts.word || 0,
        docCntExcel: cnts.excel || 0,
        docCntPpt: cnts.ppt || 0,
        docCntTxt: cnts.txt || 0,
      };
      Object.entries(cntMap).forEach(([id, val]) => {
        const el = document.getElementById(id);
        if (el) el.textContent = String(val);
      });

      if (!body) return;
      if (docsState.loading) {
        body.innerHTML = '<tr><td colspan="4" style="text-align:center; color:var(--muted); padding:28px;">正在同步云端文档...</td></tr>';
        return;
      }

      const query = String(document.getElementById('docSearchInput')?.value || '').trim().toLowerCase();
      const sortMode = String(document.getElementById('docSortSelect')?.value || 'time_desc');
      const filter = docsState.filter || 'all';

      let items = (Array.isArray(docsState.documents) ? docsState.documents : []).filter((d) => {
        if (filter !== 'all' && d.docType !== filter) return false;
        if (query && !String(d.fileName || d.name || '').toLowerCase().includes(query)) return false;
        return true;
      });
      items = items.slice().sort((a, b) => {
        if (sortMode === 'name_asc') return String(a.fileName || '').localeCompare(String(b.fileName || ''));
        if (sortMode === 'size_desc') return (Number(b.documentSize) || 0) - (Number(a.documentSize) || 0);
        return (Number(b.sortTime) || 0) - (Number(a.sortTime) || 0);
      });

      if (!items.length) {
        body.innerHTML = `<tr><td colspan="4" style="text-align:center; color:var(--muted); padding:32px;">${docsState.loaded ? '当前分类暂无云端文档' : '点击右上角「同步文档」加载云端文档'}</td></tr>`;
        return;
      }

      body.innerHTML = items.map((d) => {
        const typeCls = ['pdf', 'word', 'excel', 'ppt', 'txt'].includes(d.docType) ? d.docType : 'other';
        const badgeTxt = d.displayExt ? d.displayExt.slice(0, 4) : 'DOC';
        const guidEsc = escapeHtml(d.guid);
        const nameEsc = escapeHtml(d.fileName || d.name);
        return `
          <tr class="doc-row" onclick="openCloudDoc('${guidEsc}')">
            <td>
              <div class="doc-name-cell">
                <span class="doc-type-badge ${typeCls}">${escapeHtml(badgeTxt)}</span>
                <span class="doc-title-text" title="${nameEsc}">${nameEsc}</span>
              </div>
            </td>
            <td style="color:var(--md-on-surface-variant);">${escapeHtml(formatBytes(d.documentSize))}</td>
            <td style="color:var(--md-on-surface-variant);">${escapeHtml(formatDocTime(d.sortTime))}</td>
            <td class="doc-ops-cell" onclick="event.stopPropagation()">
              <button type="button" class="sm text" onclick="downloadCloudDoc('${guidEsc}')">下载</button>
              <button type="button" class="sm text" onclick="renameCloudDoc('${guidEsc}')">重命名</button>
              <button type="button" class="sm text" style="color:var(--md-error);" onclick="deleteCloudDoc('${guidEsc}')">删除</button>
            </td>
          </tr>
        `;
      }).join('');
    }

    async function syncDocs(showFeedback = false) {
      if (isDemoMode()) {
        if (!state.docs.loaded || !_demoRealAppBackup) enterDemoAppMocks();
        renderDocsList();
        if (showFeedback) showToast('演示模式：已加载模拟文档', '', null, 'success');
        return;
      }
      if (!state.account || !state.account.loggedIn) {
        renderDocsList();
        return;
      }
      const btn = document.getElementById('btnDocsSync');
      if (btn) { btn.disabled = true; btn.textContent = '同步中...'; }
      state.docs.loading = true;
      renderDocsList();
      try {
        const res = await api('/api/docs/sync', 'POST', {});
        state.docs.documents = Array.isArray(res.documents) ? res.documents : [];
        state.docs.counts = res.counts || { all: 0, pdf: 0, word: 0, excel: 0, ppt: 0, txt: 0 };
        state.docs.lastSyncAt = res.lastSyncAt || new Date().toISOString();
        state.docs.loaded = true;
        const hint = document.getElementById('docsSummaryHint');
        if (hint) hint.textContent = `原子笔记云端同步文档 · 共 ${state.docs.counts.all || 0} 份 · 上次同步 ${new Date(state.docs.lastSyncAt).toLocaleTimeString()}`;
        if (showFeedback) showToast(`已同步 ${state.docs.counts.all || 0} 份云端文档`, '', null, 'success');
      } catch (err) {
        showErrorToast('同步云端文档失败', err);
      } finally {
        state.docs.loading = false;
        if (btn) { btn.disabled = false; btn.textContent = '同步文档'; }
        renderDocsList();
      }
    }

    function triggerDocUpload() {
      if (isDemoMode()) {
        showToast('演示模式：模拟文档不支持真实云端传输', '', null, 'warn');
        return;
      }
      if (!state.account || !state.account.loggedIn) {
        showToast('请先登录 vivo 账号', '', null, 'warn');
        return;
      }
      const inp = document.getElementById('docUploadInput');
      if (inp) { inp.value = ''; inp.click(); }
    }

    async function handleDocUploadSelected(input) {
      const files = Array.from((input && input.files) || []);
      if (!files.length) return;
      const btn = document.getElementById('btnDocsUpload');
      if (btn) { btn.disabled = true; btn.textContent = '上传中...'; }
      let okCount = 0;
      try {
        for (const f of files) {
          const resp = await fetch('/api/docs/upload', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-File-Name': encodeURIComponent(f.name),
              'X-Last-Modified': String(f.lastModified || Date.now()),
            },
            body: f,
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok || data.ok === false) {
            throw new Error(data.error || `上传 ${f.name} 失败`);
          }
          if (Array.isArray(data.documents)) state.docs.documents = data.documents;
          if (data.counts) state.docs.counts = data.counts;
          okCount += 1;
        }
        state.docs.loaded = true;
        showToast(`已上传 ${okCount} 份文档到云端`, '', null, 'success');
      } catch (err) {
        showErrorToast('上传云端文档失败', err);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '+ 上传文档'; }
        if (input) input.value = '';
        renderDocsList();
      }
    }

    function downloadCloudDoc(guid) {
      if (isDemoMode()) {
        showToast('演示模式：模拟文档不支持真实云端传输', '', null, 'warn');
        return;
      }
      if (!guid) return;
      const url = `/api/docs/download?guid=${encodeURIComponent(guid)}&disposition=attachment`;
      const a = document.createElement('a');
      a.href = url;
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }

    function closeDocPreviewModal() {
      closeModalEl('docPreviewModal', {
        onClosed: () => {
          const body = document.getElementById('docPreviewBody');
          if (body) body.innerHTML = '';
        },
      });
    }

    async function openCloudDoc(guid) {
      const doc = (state.docs.documents || []).find((d) => d.guid === guid);
      if (!doc) return;
      if (isDemoMode() || doc._demoPreviewHtml || doc._demoPreviewText) {
        const modal = document.getElementById('docPreviewModal');
        const title = document.getElementById('docPreviewTitle');
        const body = document.getElementById('docPreviewBody');
        const dlBtn = document.getElementById('docPreviewDownloadBtn');
        if (title) title.textContent = doc.fileName || doc.name;
        if (dlBtn) dlBtn.onclick = () => showToast('演示模式：模拟文档不支持真实云端传输', '', null, 'warn');
        if (body) {
          body.innerHTML = doc._demoPreviewHtml
            ? doc._demoPreviewHtml
            : `<pre style="margin:0;padding:18px;white-space:pre-wrap;word-break:break-word;font-size:13px;line-height:1.65;color:var(--md-on-surface);">${escapeHtml(doc._demoPreviewText || '（演示文档预览内容）')}</pre>`;
        }
        openModalEl(modal);
        return;
      }
      if (doc.docType === 'pdf') {
        const modal = document.getElementById('docPreviewModal');
        const title = document.getElementById('docPreviewTitle');
        const body = document.getElementById('docPreviewBody');
        const dlBtn = document.getElementById('docPreviewDownloadBtn');
        if (title) title.textContent = doc.fileName || doc.name;
        if (dlBtn) dlBtn.onclick = () => downloadCloudDoc(guid);
        if (body) body.innerHTML = `<iframe src="/api/docs/download?guid=${encodeURIComponent(guid)}&disposition=inline" style="width:100%;height:100%;border:none;border-radius:12px;"></iframe>`;
        openModalEl(modal);
        return;
      }
      if (doc.docType === 'txt') {
        try {
          const resp = await fetch(`/api/docs/download?guid=${encodeURIComponent(guid)}&disposition=inline`);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const text = await resp.text();
          const modal = document.getElementById('docPreviewModal');
          const title = document.getElementById('docPreviewTitle');
          const body = document.getElementById('docPreviewBody');
          const dlBtn = document.getElementById('docPreviewDownloadBtn');
          if (title) title.textContent = doc.fileName || doc.name;
          if (dlBtn) dlBtn.onclick = () => downloadCloudDoc(guid);
          if (body) body.innerHTML = `<pre style="margin:0;padding:18px;white-space:pre-wrap;word-break:break-word;font-size:13px;line-height:1.65;color:var(--md-on-surface);">${escapeHtml(text)}</pre>`;
          openModalEl(modal);
        } catch (err) {
          showErrorToast('预览文档失败', err);
        }
        return;
      }
      try {
        const res = await api('/api/docs/open-url', 'POST', { guid });
        if (res && res.editUrl) {
          openExternalUrl(res.editUrl);
          return;
        }
      } catch (_) {}
      downloadCloudDoc(guid);
    }

    async function renameCloudDoc(guid) {
      const doc = (state.docs.documents || []).find((d) => d.guid === guid);
      if (!doc) return;
      const next = await showInputModal({
        title: '重命名文档',
        defaultValue: doc.fileName || doc.name || '',
        placeholder: '请输入新的文档名称',
        confirmText: '重命名',
        selectStem: true,
      });
      if (next === null || !next.trim()) return;
      if (isDemoMode()) {
        doc.fileName = next.trim();
        doc.name = next.trim();
        doc.sortTime = Date.now();
        renderDocsList();
        showToast('演示模式：文档已重命名', '', null, 'success');
        return;
      }
      try {
        const res = await api('/api/docs/rename', 'POST', { guid, name: next.trim() });
        if (Array.isArray(res.documents)) state.docs.documents = res.documents;
        if (res.counts) state.docs.counts = res.counts;
        renderDocsList();
        showToast('文档已重命名', '', null, 'success');
      } catch (err) {
        showErrorToast('重命名失败', err);
      }
    }

    async function deleteCloudDoc(guid) {
      const doc = (state.docs.documents || []).find((d) => d.guid === guid);
      if (!doc) return;
      if (!confirm(`确认从云端删除文档「${doc.fileName || doc.name}」吗？`)) return;
      if (isDemoMode()) {
        state.docs.documents = (state.docs.documents || []).filter((d) => d.guid !== guid);
        state.docs.counts = computeDemoDocCounts(state.docs.documents);
        renderDocsList();
        showToast('演示模式：文档已删除', '', null, 'success');
        return;
      }
      try {
        const res = await api('/api/docs/delete', 'POST', { guid });
        if (Array.isArray(res.documents)) state.docs.documents = res.documents;
        if (res.counts) state.docs.counts = res.counts;
        renderDocsList();
        showToast('文档已删除', '', null, 'success');
      } catch (err) {
        showErrorToast('删除失败', err);
      }
    }

    /* ===== 全局演示模式模拟数据与状态切换 ===== */
    var _demoRealAppBackup = null;
    var _demoAudioWavUrl = '';

    function createDemoAlbumSvgDataUrl(title, subtitle, c1, c2, c3 = '#ffffff', isVideo = false) {
      const safeTitle = String(title || '').replace(/[<>&'"]/g, '');
      const safeSub = String(subtitle || '').replace(/[<>&'"]/g, '');
      const badge = isVideo
        ? `<g transform="translate(300 185)"><circle r="34" fill="rgba(15,23,42,0.58)" stroke="rgba(255,255,255,0.8)" stroke-width="3"/><polygon points="-10,-15 18,0 -10,15" fill="#fff"/></g>`
        : '';
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 400" width="600" height="400">
        <defs>
          <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="${c1}"/>
            <stop offset="100%" stop-color="${c2}"/>
          </linearGradient>
        </defs>
        <rect width="600" height="400" fill="url(#g)"/>
        <circle cx="470" cy="110" r="88" fill="${c3}" fill-opacity="0.18"/>
        <path d="M0 315 Q160 220 320 295 T600 260 L600 400 L0 400 Z" fill="rgba(15,23,42,0.22)"/>
        <path d="M0 345 Q210 275 400 340 T600 320 L600 400 L0 400 Z" fill="rgba(15,23,42,0.34)"/>
        ${badge}
        <text x="34" y="346" fill="#fff" font-size="24" font-weight="700" font-family="Microsoft YaHei,Segoe UI,sans-serif">${safeTitle}</text>
        <text x="34" y="374" fill="rgba(255,255,255,0.84)" font-size="14" font-family="Microsoft YaHei,Segoe UI,sans-serif">${safeSub}</text>
      </svg>`;
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    }

    function createDemoAudioWavDataUrl() {
      if (_demoAudioWavUrl) return _demoAudioWavUrl;
      const sampleRate = 8000;
      const durationSec = 2.0;
      const numSamples = Math.floor(sampleRate * durationSec);
      const dataSize = numSamples * 2;
      const buffer = new ArrayBuffer(44 + dataSize);
      const view = new DataView(buffer);
      const writeStr = (offset, str) => {
        for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i));
      };
      writeStr(0, 'RIFF');
      view.setUint32(4, 36 + dataSize, true);
      writeStr(8, 'WAVE');
      writeStr(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      writeStr(36, 'data');
      view.setUint32(40, dataSize, true);
      for (let i = 0; i < numSamples; i += 1) {
        const t = i / sampleRate;
        const env = Math.sin(Math.PI * Math.min(1, t / durationSec)) * 0.25;
        const f = t < 0.7 ? 523.25 : t < 1.3 ? 659.25 : 783.99;
        const s = Math.sin(2 * Math.PI * f * t) * env;
        view.setInt16(44 + i * 2, Math.max(-32767, Math.min(32767, Math.round(s * 32767))), true);
      }
      const bytes = new Uint8Array(buffer);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
      _demoAudioWavUrl = `data:audio/wav;base64,${btoa(bin)}`;
      return _demoAudioWavUrl;
    }

    function computeDemoDocCounts(docs) {
      const counts = { all: 0, pdf: 0, word: 0, excel: 0, ppt: 0, txt: 0 };
      for (const d of (docs || [])) {
        counts.all += 1;
        if (counts[d.docType] !== undefined) counts[d.docType] += 1;
      }
      return counts;
    }

    function buildDemoNotesDataset() {
      const now = Date.now();
      const books = [
        { guid: 'demo-nb-work', name: '工作项目', nameNew: '工作项目', count: 2 },
        { guid: 'demo-nb-study', name: '学习笔记', nameNew: '学习笔记', count: 2 },
        { guid: 'demo-nb-life', name: '生活灵感', nameNew: '生活灵感', count: 1 },
      ];
      const notes = [
        {
          guid: 'demo-note-1',
          noteBookGuid: 'demo-nb-work',
          title: '跨端办公套件演示清单',
          titleText: '跨端办公套件演示清单',
          previewText: '展示首页概览、笔记连续互通、云端文档、相册分类浏览、日历多视图与录音转写...',
          isPinned: true,
          stickTop: 1,
          stickTopTime: now,
          type: 0,
          encryptType: 0,
          isLocked: false,
          isHandwrite: false,
          createTime: now - 3600000 * 12,
          updateTime: now - 600000,
          contentUpdateTime: now - 600000,
          content: `<h2>跨端办公套件演示清单</h2><p>用于快速展示 <b>vivo 轻连</b> 的核心协同能力：</p><ul><li>首页：设备状态、存储与快捷功能卡片</li><li>原子笔记：富文本 / Markdown 双模式编辑</li><li>云端文档：分类筛选、在线预览与整理</li><li>设备相册：两级相册卡片与缩略图预览</li><li>日历：年 / 月 / 周 / 列表四视图与农历节日</li><li>录音机：设备与云端双来源回放与 AI 纪要</li></ul><blockquote>提示：演示模式下所有账户、设备标识、云端 ID 与真实耳机 MAC 均已隐藏。</blockquote>`,
        },
        {
          guid: 'demo-note-2',
          noteBookGuid: 'demo-nb-work',
          title: 'Q4 产品迭代评审纪要',
          titleText: 'Q4 产品迭代评审纪要',
          previewText: '重点优化文件拖拽体验、双设备切换动效与弱网重连提示...',
          isPinned: false,
          stickTop: 0,
          type: 0,
          encryptType: 0,
          isLocked: false,
          isHandwrite: false,
          createTime: now - 86400000 * 2,
          updateTime: now - 86400000,
          contentUpdateTime: now - 86400000,
          content: `<h3>Q4 产品迭代评审纪要</h3><p>参会：设计、客户端、测试团队</p><table border="1" style="border-collapse:collapse;width:100%;"><tr><th>模块</th><th>优先级</th><th>说明</th></tr><tr><td>跨端文件</td><td>P0</td><td>优化大文件进度提示</td></tr><tr><td>主题壁纸</td><td>P1</td><td>自动取色与暗色对比度微调</td></tr><tr><td>蓝牙耳机</td><td>P1</td><td>降噪档位与 EQ 卡片精简</td></tr></table><p>下一步：下周三完成回归验证。</p>`,
        },
        {
          guid: 'demo-note-3',
          noteBookGuid: 'demo-nb-study',
          title: 'Material You 配色与圆角规范',
          titleText: 'Material You 配色与圆角规范',
          previewText: '使用 tonal surface 层次替代重边框，卡片圆角统一 20px-28px...',
          isPinned: false,
          stickTop: 0,
          type: 0,
          encryptType: 0,
          isLocked: false,
          isHandwrite: false,
          createTime: now - 86400000 * 5,
          updateTime: now - 86400000 * 3,
          contentUpdateTime: now - 86400000 * 3,
          content: `<h3>Material You 配色与圆角规范</h3><p>核心设计原则：</p><p>• 容器层级：surface → surface-container → surface-high</p><p>• 强调色：主色与容器色自动派生，确保文本对比度</p><pre><code>--radius-card: 24px;\n--radius-pill: 999px;</code></pre>`,
        },
        {
          guid: 'demo-note-4',
          noteBookGuid: 'demo-nb-study',
          title: '每周英语阅读摘录',
          titleText: '每周英语阅读摘录',
          previewText: 'Clarity precedes mastery. Design tools that disappear into the workflow...',
          isPinned: false,
          stickTop: 0,
          type: 0,
          encryptType: 0,
          isLocked: false,
          isHandwrite: false,
          createTime: now - 86400000 * 7,
          updateTime: now - 86400000 * 4,
          contentUpdateTime: now - 86400000 * 4,
          content: `<h3>每周英语阅读摘录</h3><blockquote>"Good software feels like a quiet, capable room where everything is within reach."</blockquote><p>关键词汇：seamless（无缝的）、latency（延迟）、cohesive（统一的）。</p>`,
        },
        {
          guid: 'demo-note-5',
          noteBookGuid: 'demo-nb-life',
          title: '周末短途摄影路线',
          titleText: '周末短途摄影路线',
          previewText: '清晨湖畔日出 → 老街咖啡馆 → 山顶观景台日落延时...',
          isPinned: false,
          stickTop: 0,
          type: 0,
          encryptType: 0,
          isLocked: false,
          isHandwrite: false,
          createTime: now - 86400000 * 10,
          updateTime: now - 86400000 * 6,
          contentUpdateTime: now - 86400000 * 6,
          content: `<h3>周末短途摄影路线</h3><p>1. 06:30 湖畔栈道（拍摄蓝调与倒影）</p><p>2. 10:00 老街手冲咖啡馆（休整与整理照片）</p><p>3. 16:40 山顶观景台（日落逆光与延时摄影）</p><p>记得带好备用电池与便携三脚架。</p>`,
        },
      ];
      return { books, notes };
    }

    function buildDemoDocsDataset() {
      const now = Date.now();
      const documents = [
        {
          guid: 'demo-doc-1',
          fileName: '2026 年度产品规划白皮书.pdf',
          name: '2026 年度产品规划白皮书.pdf',
          docType: 'pdf',
          displayExt: 'PDF',
          documentSize: 4823449,
          sortTime: now - 3600000 * 4,
          _demoPreviewHtml: `<div style="padding:24px;line-height:1.75;"><h3>2026 年度产品规划白皮书（演示预览）</h3><p>本文件为演示模式内置模拟 PDF 预览，用于展示文档列表筛选、排序及弹窗浏览体验。</p><ul><li>第一章：跨端互联愿景与核心体验指标</li><li>第二章：多设备并发架构与局域网直传</li><li>第三章：无障碍与隐私演示模式设计</li></ul></div>`,
        },
        {
          guid: 'demo-doc-2',
          fileName: '视觉设计系统规范 v3.2.pdf',
          name: '视觉设计系统规范 v3.2.pdf',
          docType: 'pdf',
          displayExt: 'PDF',
          documentSize: 7340032,
          sortTime: now - 86400000 * 2,
          _demoPreviewHtml: `<div style="padding:24px;line-height:1.75;"><h3>视觉设计系统规范 v3.2（演示预览）</h3><p>涵盖色彩 Token、圆角层级、字号梯队、聚焦环与动效曲线规范。</p></div>`,
        },
        {
          guid: 'demo-doc-3',
          fileName: '项目需求评审会议记录.docx',
          name: '项目需求评审会议记录.docx',
          docType: 'word',
          displayExt: 'DOCX',
          documentSize: 524288,
          sortTime: now - 86400000,
          _demoPreviewHtml: `<div style="padding:24px;line-height:1.75;"><h3>项目需求评审会议记录（演示预览）</h3><p>会议结论：确认新版演示模式开关位于「设置 → 关于与更新」，覆盖笔记、文档、相册、日历、录音五大模块。</p></div>`,
        },
        {
          guid: 'demo-doc-4',
          fileName: '跨平台互联测试报告.docx',
          name: '跨平台互联测试报告.docx',
          docType: 'word',
          displayExt: 'DOCX',
          documentSize: 1245184,
          sortTime: now - 86400000 * 4,
          _demoPreviewHtml: `<div style="padding:24px;line-height:1.75;"><h3>跨平台互联测试报告（演示预览）</h3><p>各项协议与回归测试全部通过，文件传输、投屏与耳机演示逻辑稳定。</p></div>`,
        },
        {
          guid: 'demo-doc-5',
          fileName: '季度预算与资源排期.xlsx',
          name: '季度预算与资源排期.xlsx',
          docType: 'excel',
          displayExt: 'XLSX',
          documentSize: 891289,
          sortTime: now - 86400000 * 3,
          _demoPreviewHtml: `<div style="padding:24px;line-height:1.75;"><h3>季度预算与资源排期（演示预览）</h3><p>表格示例：Q1 研发 45% · Q2 测试 20% · Q3 体验优化 20% · Q4 发布运维 15%。</p></div>`,
        },
        {
          guid: 'demo-doc-6',
          fileName: 'vivo 轻连方案分享.pptx',
          name: 'vivo 轻连方案分享.pptx',
          docType: 'ppt',
          displayExt: 'PPTX',
          documentSize: 9437184,
          sortTime: now - 86400000 * 5,
          _demoPreviewHtml: `<div style="padding:24px;line-height:1.75;"><h3>vivo 轻连方案分享（演示预览）</h3><p>共 18 页演示文稿，涵盖协议逆向思路、轻量客户端架构与 Material You UI 实践。</p></div>`,
        },
        {
          guid: 'demo-doc-7',
          fileName: '快捷操作与排查备忘.txt',
          name: '快捷操作与排查备忘.txt',
          docType: 'txt',
          displayExt: 'TXT',
          documentSize: 18432,
          sortTime: now - 86400000 * 7,
          _demoPreviewText: '1. 按 Ctrl+K 可打开全局快捷搜索\n2. 在设置中可切换深浅主题与自定义壁纸\n3. 开启演示模式后不会向屏幕渲染真实账号信息、设备 ID 与非演示耳机 MAC\n4. 笔记、文档、相册、日历与录音均使用内置模拟数据展示',
        },
      ];
      return { documents, counts: computeDemoDocCounts(documents) };
    }

    function buildDemoAlbumDataset() {
      const now = Date.now();
      const defs = [
        { name: 'IMG_20261225_071520.jpg', bucket: 'Camera', type: 'image', w: 4096, h: 2730, size: 4210000, ago: 3600000 * 2, t: '晨曦湖畔', sub: '相机 · 演示照片', c1: '#2563eb', c2: '#7c3aed', c3: '#fde68a' },
        { name: 'IMG_20261224_173210.jpg', bucket: 'Camera', type: 'image', w: 4096, h: 2730, size: 3890000, ago: 86400000, t: '晚霞山脊', sub: '相机 · 演示照片', c1: '#ea580c', c2: '#db2777', c3: '#fef08a' },
        { name: 'IMG_20261222_142008.jpg', bucket: 'Camera', type: 'image', w: 4096, h: 3072, size: 3560000, ago: 86400000 * 2, t: '林间光影', sub: '相机 · 演示照片', c1: '#059669', c2: '#0f766e', c3: '#bbf7d0' },
        { name: 'IMG_20261220_093514.jpg', bucket: 'Camera', type: 'image', w: 3072, h: 4096, size: 3120000, ago: 86400000 * 4, t: '海风栈道', sub: '相机 · 演示照片', c1: '#0284c7', c2: '#1e3a8a', c3: '#bae6fd' },
        { name: 'IMG_20261218_201105.jpg', bucket: 'Camera', type: 'image', w: 4096, h: 2730, size: 4680000, ago: 86400000 * 6, t: '城市夜景', sub: '相机 · 演示照片', c1: '#312e81', c2: '#0f172a', c3: '#60a5fa' },
        { name: 'Screenshot_20261225_091000.png', bucket: 'Screenshots', type: 'image', w: 1260, h: 2800, size: 920000, ago: 3600000 * 5, t: '桌面布局截屏', sub: '截屏 · 演示图片', c1: '#4f46e5', c2: '#06b6d4', c3: '#e0e7ff' },
        { name: 'Screenshot_20261223_164512.png', bucket: 'Screenshots', type: 'image', w: 1260, h: 2800, size: 840000, ago: 86400000 * 3, t: '配色参考截屏', sub: '截屏 · 演示图片', c1: '#9333ea', c2: '#ec4899', c3: '#fae8ff' },
        { name: 'Screenshot_20261221_110327.png', bucket: 'Screenshots', type: 'image', w: 1260, h: 2800, size: 780000, ago: 86400000 * 5, t: '行程路线截屏', sub: '截屏 · 演示图片', c1: '#0d9488', c2: '#2563eb', c3: '#ccfbf1' },
        { name: 'ScreenRecord_20261224.mp4', bucket: 'ScreenRecorder', type: 'video', w: 1080, h: 2400, size: 28400000, duration: 42000, ago: 86400000 + 7200000, t: '界面交互录屏', sub: '录屏 · 00:42 · 演示视频', c1: '#1d4ed8', c2: '#0f172a', c3: '#93c5fd' },
        { name: 'VID_20261219_174500.mp4', bucket: 'Camera', type: 'video', w: 3840, h: 2160, size: 64200000, duration: 86000, ago: 86400000 * 7, t: '海岸延时摄影', sub: '视频 · 01:26 · 演示视频', c1: '#b45309', c2: '#7c2d12', c3: '#fcd34d' },
      ];
      return defs.map((d) => {
        const p = `/demo/DCIM/${d.bucket}/${d.name}`;
        const thumb = createDemoAlbumSvgDataUrl(d.t, d.sub, d.c1, d.c2, d.c3, d.type === 'video');
        return {
          fileName: d.name,
          name: d.name,
          savePath: p,
          path: p,
          mediaType: d.type,
          bucketName: d.bucket,
          date: now - d.ago,
          fileSize: d.size,
          size: d.size,
          width: d.w,
          height: d.h,
          duration: d.duration || 0,
          _demoThumbUrl: thumb,
        };
      });
    }

    function buildDemoCalendarDataset() {
      const now = new Date();
      const mkTime = (dayOffset, h, m = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, h, m, 0, 0).getTime();
      const calendars = [
        { guid: 'demo-cal-work', calendarId: 'demo-cal-work', id: 'demo-cal-work', displayName: '工作', accountName: 'demo_work', colorHex: '#3F92FF', friendlyName: '工作' },
        { guid: 'demo-cal-life', calendarId: 'demo-cal-life', id: 'demo-cal-life', displayName: '个人', accountName: 'local account', colorHex: '#5BCC77', friendlyName: '个人' },
        { guid: 'demo-cal-study', calendarId: 'demo-cal-study', id: 'demo-cal-study', displayName: '学习与成长', accountName: 'demo_study', colorHex: '#7979D9', friendlyName: '学习与成长' },
        { guid: 'demo-cal-rem', calendarId: 'demo-cal-rem', id: 'demo-cal-rem', displayName: '重要提醒', accountName: 'demo_rem', colorHex: '#FF9D58', friendlyName: '重要提醒' },
      ];
      const rawEvents = [
        { guid: 'demo-ev-1', cal: 'demo-cal-work', title: '产品演示与体验评审', start: mkTime(0, 10, 0), end: mkTime(0, 11, 30), loc: 'A3 会议室', desc: '演示跨端互联与隐私保护模式' },
        { guid: 'demo-ev-2', cal: 'demo-cal-life', title: '午间咖啡与散步', start: mkTime(0, 12, 30), end: mkTime(0, 13, 15), loc: '园区中庭', desc: '' },
        { guid: 'demo-ev-3', cal: 'demo-cal-study', title: '阅读与笔记整理', start: mkTime(0, 20, 0), end: mkTime(0, 21, 0), loc: '书房', desc: '整理本周原子笔记重点' },
        { guid: 'demo-ev-4', cal: 'demo-cal-work', title: '跨端同步周例会', start: mkTime(1, 14, 0), end: mkTime(1, 15, 0), loc: '线上会议', desc: '每周围绕稳定性与体验复盘', rule: 'FREQ=WEEKLY' },
        { guid: 'demo-ev-5', cal: 'demo-cal-rem', title: '版本发布检查日', start: mkTime(2, 0, 0), end: mkTime(2, 23, 59), allDay: true, loc: '', desc: '确认打包校验和与更新日志' },
        { guid: 'demo-ev-6', cal: 'demo-cal-life', title: '周末户外摄影', start: mkTime(3, 7, 0), end: mkTime(3, 11, 0), loc: '湖畔公园', desc: '携带广角与长焦镜头' },
        { guid: 'demo-ev-7', cal: 'demo-cal-work', title: '设计走查与细节打磨', start: mkTime(-1, 15, 30), end: mkTime(-1, 16, 30), loc: '设计工位', desc: '优化侧边栏焦点环与过渡动效' },
        { guid: 'demo-ev-8', cal: 'demo-cal-study', title: '前端动画性能优化笔记', start: mkTime(-3, 19, 30), end: mkTime(-3, 21, 0), loc: '书房', desc: '整理 CSS transform 与合成层技巧' },
        { guid: 'demo-ev-9', cal: 'demo-cal-rem', title: '月度备份提醒', start: mkTime(5, 9, 0), end: mkTime(5, 9, 30), loc: '', desc: '备份本地重要文档与笔记导出' },
      ];
      const calMap = new Map(calendars.map((c) => [c.guid, c]));
      const events = rawEvents.map((e) => {
        const c = calMap.get(e.cal);
        return {
          guid: e.guid,
          id: e.guid,
          calendarId: e.cal,
          calendarGuid: e.cal,
          colorHex: c ? c.colorHex : '#3F92FF',
          friendlyName: c ? c.friendlyName : '个人',
          displayName: c ? c.displayName : '个人',
          title: e.title,
          dtStart: e.start,
          dtEnd: e.end,
          startTime: e.start,
          dtstart: e.start,
          allDay: Boolean(e.allDay),
          location: e.loc || '',
          description: e.desc || '',
          rule: e.rule || '',
        };
      });
      return { calendars, events };
    }

    function buildDemoRecorderDataset() {
      const now = Date.now();
      const wavUrl = createDemoAudioWavDataUrl();
      return [
        {
          id: 'demo-rec-1',
          guid: 'demo-rec-1',
          title: '产品方案评审会议纪要',
          fileName: '会议纪要_20261225.m4a',
          source: 'cloud',
          slot: 'phone',
          category: 'record',
          size: 12451840,
          fileSize: 12451840,
          modifiedAt: now - 3600000 * 3,
          createTime: now - 3600000 * 3,
          streamUrl: wavUrl,
          summaryText: '1. 确认在设置「关于与更新」中新增全局演示模式开关。\n2. 演示模式隐藏账户名称、头像、设备具体名称、设备 ID、云端 ID 与非演示耳机 MAC。\n3. 笔记、文档、相册、日历与录音直接加载内置模拟界面。',
          transcriptText: '[00:00 主持人] 今天的评审主要确认演示模式的隐藏范围。\n[00:18 产品] 关于与更新底下增加开关，开启后替换隐私字段。\n[00:42 开发] 同时修复侧边栏顶部聚焦环被裁切的问题。',
          hasSummary: true,
          hasTranscript: true,
          transcript: '【AI 摘要】\n1. 确认在设置「关于与更新」中新增全局演示模式开关。\n2. 演示模式隐藏账户名称、头像、设备具体名称、设备 ID、云端 ID 与非演示耳机 MAC。\n3. 笔记、文档、相册、日历与录音直接加载内置模拟界面。\n\n【待办事项】\n- 修复侧边栏顶部聚焦环被裁切的问题。',
        },
        {
          id: 'demo-rec-2',
          guid: 'demo-rec-2',
          title: '设计灵感口述备忘',
          fileName: '设计灵感_20261224.m4a',
          source: 'device',
          slot: 'phone',
          category: 'record',
          size: 4820480,
          fileSize: 4820480,
          modifiedAt: now - 86400000,
          createTime: now - 86400000,
          streamUrl: wavUrl,
          transcript: '深色模式下卡片层级通过明度差区分，避免过重描边；侧边栏顶部与底部预留充足呼吸空间。',
        },
        {
          id: 'demo-rec-3',
          guid: 'demo-rec-3',
          title: '客户沟通通话录音（演示）',
          fileName: '通话录音_演示联系人.m4a',
          source: 'device',
          slot: 'phone',
          category: 'call',
          size: 6291456,
          fileSize: 6291456,
          modifiedAt: now - 86400000 * 2,
          createTime: now - 86400000 * 2,
          streamUrl: wavUrl,
          transcript: '双方确认了演示环境准备时间，以及离线展示所需的模拟数据范围。',
        },
        {
          id: 'demo-rec-4',
          guid: 'demo-rec-4',
          title: '线上分享会语音回放',
          fileName: '应用录音_分享会.m4a',
          source: 'cloud',
          slot: 'phone',
          category: 'app',
          size: 18874368,
          fileSize: 18874368,
          modifiedAt: now - 86400000 * 3,
          createTime: now - 86400000 * 3,
          streamUrl: wavUrl,
          summaryText: '分享主题：轻量桌面客户端与 Material You 动效实践，重点介绍了渲染优化与资源清理。',
          hasSummary: true,
          hasTranscript: false,
          transcript: '分享主题：轻量桌面客户端与 Material You 动效实践，重点介绍了渲染优化与资源清理。',
        },
        {
          id: 'demo-rec-5',
          guid: 'demo-rec-5',
          title: '采访提纲练习录音',
          fileName: '采访练习_20261221.m4a',
          source: 'cloud',
          slot: 'phone',
          category: 'record',
          size: 8388608,
          fileSize: 8388608,
          modifiedAt: now - 86400000 * 4,
          createTime: now - 86400000 * 4,
          streamUrl: wavUrl,
          transcript: '整理了开场白、三个核心问题与总结语，语速控制平稳自然。',
        },
        {
          id: 'demo-rec-6',
          guid: 'demo-rec-6',
          title: '项目周报通话记录（演示）',
          fileName: '通话录音_周报同步.m4a',
          source: 'cloud',
          slot: 'phone',
          category: 'call',
          size: 5242880,
          fileSize: 5242880,
          modifiedAt: now - 86400000 * 6,
          createTime: now - 86400000 * 6,
          streamUrl: wavUrl,
          transcript: '本周重点：完成核心模块演示态切换与跨模块一致性检查。',
        },
      ];
    }

    function cloneStateForDemoBackup(obj) {
      if (!obj || typeof obj !== 'object') return obj;
      const out = { ...obj };
      if (Array.isArray(obj.books)) out.books = obj.books.slice();
      if (Array.isArray(obj.notes)) out.notes = obj.notes.slice();
      if (Array.isArray(obj.documents)) out.documents = obj.documents.slice();
      if (obj.counts && typeof obj.counts === 'object') out.counts = { ...obj.counts };
      if (Array.isArray(obj.items)) out.items = obj.items.slice();
      if (Array.isArray(obj.displayItems)) out.displayItems = obj.displayItems.slice();
      if (Array.isArray(obj.filtered)) out.filtered = obj.filtered.slice();
      if (Array.isArray(obj.calendars)) out.calendars = obj.calendars.slice();
      if (Array.isArray(obj.events)) out.events = obj.events.slice();
      if (obj.selectedPaths instanceof Set) out.selectedPaths = new Set(obj.selectedPaths);
      if (obj.hiddenCalendars instanceof Set) out.hiddenCalendars = new Set(obj.hiddenCalendars);
      return out;
    }

    function renderAllDemoAffectedApps() {
      if (typeof renderNoteBookList === 'function') renderNoteBookList();
      if (typeof renderNotesList === 'function') renderNotesList();
      if (typeof renderDocsList === 'function') renderDocsList();
      if (typeof syncAlbumSlotSelect === 'function') syncAlbumSlotSelect();
      if (typeof renderAlbumViewMode === 'function') renderAlbumViewMode();
      if (typeof renderCalendarFilters === 'function') renderCalendarFilters();
      if (typeof renderCalendar === 'function') renderCalendar();
      if (typeof renderRecorderList === 'function') renderRecorderList();
    }

    function enterDemoAppMocks() {
      if (!state.notes || !state.docs || !state.album || !state.calendar || !state.recorder) return;
      if (_demoRealAppBackup === null) {
        _demoRealAppBackup = {
          notes: cloneStateForDemoBackup(state.notes),
          docs: cloneStateForDemoBackup(state.docs),
          album: cloneStateForDemoBackup(state.album),
          calendar: cloneStateForDemoBackup(state.calendar),
          recorder: cloneStateForDemoBackup(state.recorder),
        };
      }
      const notesDs = buildDemoNotesDataset();
      state.notes.books = notesDs.books;
      state.notes.notes = notesDs.notes;
      state.notes.stats = { totalNotes: notesDs.notes.length };
      state.notes.selectedBook = '__all__';
      state.notes.savedSnapshot = null;
      state.notes.loaded = true;

      const docsDs = buildDemoDocsDataset();
      state.docs.documents = docsDs.documents;
      state.docs.counts = docsDs.counts;
      state.docs.filter = 'all';
      state.docs.loading = false;
      state.docs.lastSyncAt = new Date().toISOString();
      state.docs.loaded = true;

      const albumItems = buildDemoAlbumDataset();
      state.album.slot = 'demo-phone';
      state.album.loadedSlot = 'demo-phone';
      state.album.mode = 'folders';
      state.album.bucket = '__all__';
      state.album.mediaType = 'all';
      state.album.query = '';
      state.album.selectedPaths = new Set();
      state.album.items = albumItems;
      state.album.displayItems = albumItems;
      state.album.loading = false;
      for (const it of albumItems) {
        if (it.mediaType === 'video' && it._demoThumbUrl && typeof _albumVideoPosterCache !== 'undefined') {
          _albumVideoPosterCache.set(getAlbumVideoPosterKey('demo-phone', it.savePath), it._demoThumbUrl);
        }
      }
      const albSumEl = document.getElementById('albumSummaryHint');
      if (albSumEl) {
        const imgCnt = albumItems.filter((x) => x.mediaType !== 'video').length;
        const vidCnt = albumItems.filter((x) => x.mediaType === 'video').length;
        albSumEl.textContent = `演示手机 · 模拟相册共 ${albumItems.length} 项（图片 ${imgCnt} / 视频 ${vidCnt}）`;
      }

      const calDs = buildDemoCalendarDataset();
      state.calendar.calendars = calDs.calendars;
      state.calendar.events = calDs.events;
      state.calendar.hiddenCalendars = new Set();
      state.calendar.lastSyncAt = new Date().toISOString();
      state.calendar.loaded = true;

      const recItems = buildDemoRecorderDataset();
      state.recorder.category = 'all';
      state.recorder.items = recItems;
      state.recorder.filtered = recItems;
      state.recorder.loaded = true;

      renderAllDemoAffectedApps();
      if (notesDs.notes[0] && typeof openNoteDetail === 'function') {
        openNoteDetail(notesDs.notes[0].guid, { force: true }).catch(() => {});
      }
    }

    function exitDemoAppMocks() {
      if (_demoRealAppBackup === null) return;
      const b = _demoRealAppBackup;
      _demoRealAppBackup = null;
      const audio = document.getElementById('recAudioPlayer');
      if (audio) {
        try { audio.pause(); audio.removeAttribute('src'); } catch (_) {}
      }
      if (typeof closeAlbumLightbox === 'function') {
        try { closeAlbumLightbox(); } catch (_) {}
      }
      if (typeof closeDocPreviewModal === 'function') {
        try { closeDocPreviewModal(); } catch (_) {}
      }
      state.notes = b.notes;
      state.notes.savedSnapshot = null;
      state.docs = b.docs;
      state.album = b.album;
      state.calendar = b.calendar;
      state.recorder = b.recorder;
      renderAllDemoAffectedApps();
      if (typeof showRichNoteEditor === 'function') showRichNoteEditor();
      const tInp = document.getElementById('noteTitleInput');
      if (tInp) tInp.value = '';
      const ed = document.getElementById('noteEditorBody');
      if (ed) ed.innerHTML = '';
      const transBox = document.getElementById('recTranscriptBox');
      if (transBox) { transBox.style.display = 'none'; transBox.innerHTML = ''; }
      _activeCloudTranscriptItem = null;
      const pTitle = document.getElementById('recPlayerTitle');
      if (pTitle) pTitle.textContent = '未选择录音';
      const pMeta = document.getElementById('recPlayerMeta');
      if (pMeta) pMeta.textContent = '点击列表中的「播放」在线试听';
    }

    function syncDemoModeState({ forceRefresh = false } = {}) {
      const demo = isDemoMode();
      if (demo) {
        if (forceRefresh || !_demoRealAppBackup) {
          if (state.notes && state.docs && state.album && state.calendar && state.recorder) {
            enterDemoAppMocks();
          }
        }
      } else if (_demoRealAppBackup) {
        exitDemoAppMocks();
      }
      if (forceRefresh) {
        _lastConnRenderSig = '';
        _lastUsbRenderSig = '';
        prevSidebarListSig = '';
        prevNavEarbudSig = '';
        prevNavStylusSig = '';
        _lastStylusModalSig = '';
      }
      try { if (typeof renderAccount === 'function') renderAccount(state.account); } catch (_) {}
      try { if (typeof renderConnections === 'function' && state.connections) renderConnections(state.connections); } catch (_) {}
      try { if (typeof renderConnection === 'function' && state.connection) renderConnection(state.connection); } catch (_) {}
      try { if (typeof renderHero === 'function') renderHero(); } catch (_) {}
      try { if (typeof renderUsbDevices === 'function') renderUsbDevices(state.usbDevices || []); } catch (_) {}
      try { if (typeof renderLanDevices === 'function') renderLanDevices(state.lanDevices || []); } catch (_) {}
      try { if (typeof renderEsDevices === 'function') renderEsDevices(state.esDevices || []); } catch (_) {}
      try { if (typeof renderCloudCard === 'function') renderCloudCard(); } catch (_) {}
      try { if (typeof renderEarbudsPage === 'function') renderEarbudsPage(); } catch (_) {}
      try { if (typeof renderRelayPage === 'function') renderRelayPage(); } catch (_) {}
      try { if (typeof renderKeyMousePositionBar === 'function') renderKeyMousePositionBar(); } catch (_) {}
      try { if (typeof renderTransferDock === 'function') renderTransferDock(); } catch (_) {}
      try { if (typeof renderNoteRelayBanner === 'function' && state.notes) renderNoteRelayBanner(state.notes.relay); } catch (_) {}
      try {
        if (typeof api === 'function' && typeof applyMusicState === 'function') {
          api('/api/adb/music/state').then((r) => {
            if (r && r.music) applyMusicState(r.music);
          }).catch(() => {});
        }
      } catch (_) {}
    }

    /* ===== 软件导航入口 (笔记 / 文档 / 相册 / 日历 / 录音) ===== */
    function openAppPage(page) {
      const loadPage = () => {
        if (isDemoMode()) {
          if (_demoRealAppBackup === null) enterDemoAppMocks();
          if (page === 'album') {
            syncAlbumSlotSelect();
            renderAlbumViewMode();
          } else if (page === 'docs') {
            renderDocsList();
          } else if (page === 'calendar') {
            renderCalendarFilters();
            renderCalendar();
          } else if (page === 'recorder') {
            renderRecorderList();
          } else if (page === 'notes') {
            renderNoteBookList();
            renderNotesList();
          }
          if (page === 'relay') loadRelayStatus().catch(() => {});
          if (page === 'camera') loadCameraStatus(false).catch(() => {});
          if (page === 'earbuds') loadTwsStatus(true).catch(() => {});
          if (page === 'stylus') loadStylusStatus().catch(() => {});
        if (page === 'remote-pc') refreshRemotePcStatus(false).catch(() => {});
          return;
        }
        if (page === 'notes' && !state.notes.loaded) syncNotes(false).catch(() => {});
        if (page === 'docs') {
          renderDocsList();
          if (state.account && state.account.loggedIn && !state.docs.loaded) syncDocs(false).catch(() => {});
        }
        if (page === 'album') {
          syncAlbumSlotSelect();
          const targetSlot = getAlbumTargetSlot();
          if (targetSlot && state.album.loadedSlot !== targetSlot) {
            state.album.mode = 'folders';
            loadAlbumMedia({ silent: false }).catch(() => {});
          } else {
            renderAlbumViewMode();
          }
        }
        if (page === 'calendar' && !state.calendar.loaded) {
          renderCalendarMonth();
          syncCalendar(false).catch(() => {});
        }
        if (page === 'recorder' && !state.recorder.loaded) syncRecorder(false).catch(() => {});
        if (page === 'relay') loadRelayStatus().catch(() => {});
        if (page === 'camera') loadCameraStatus(false).catch(() => {});
        if (page === 'earbuds') loadTwsStatus(true).catch(() => {});
        if (page === 'stylus') loadStylusStatus().catch(() => {});
        if (page === 'remote-pc') refreshRemotePcStatus(false).catch(() => {});
      };
      if (navTo(page, { onProceed: loadPage }) === false) return;
      loadPage();
    }

    function openAlbumPage() {
      openAppPage('album');
    }

    /* ===== 文件管理 & 相册原生拖出到外部（电脑文件夹 / 聊天框 / 文档） ===== */
    const _dragReadyCache = new Map();
    const _dragPrefetchPromises = new Map();
    let _internalDragOutActive = false;

    function buildDragBatchKey(slot, items) {
      return `${slot}|${items.map((it) => `${it.path}|${it.size || 0}|${it.mtime || 0}`).join(';')}`;
    }

    function prefetchDragOutItems(slot, items) {
      if (!slot || !Array.isArray(items) || !items.length) return Promise.resolve([]);
      if (items.length > 30) return Promise.reject(new Error('单次最多同时拖出 30 项'));
      const totalBytes = items.reduce((sum, it) => sum + (Number(it && it.size) || 0), 0);
      if (totalBytes > LARGE_FILE_WARN_BYTES) return Promise.resolve([]);
      const key = buildDragBatchKey(slot, items);
      if (_dragReadyCache.has(key)) return Promise.resolve(_dragReadyCache.get(key));
      if (_dragPrefetchPromises.has(key)) return _dragPrefetchPromises.get(key);
      const p = api('/api/fm/prepare-drag', 'POST', { slot, items })
        .then((res) => {
          const files = Array.isArray(res && res.files) ? res.files : [];
          if (files.length) _dragReadyCache.set(key, files);
          return files;
        })
        .finally(() => {
          _dragPrefetchPromises.delete(key);
        });
      _dragPrefetchPromises.set(key, p);
      return p;
    }

    async function handleExternalDragStart(ev, slot, items) {
      if (!ev || !slot || !Array.isArray(items) || !items.length) return;
      ev.preventDefault();
      if (!window.vivoFiles || typeof window.vivoFiles.startDragOut !== 'function') {
        showToast('拖出到电脑文件夹 / 聊天框仅在桌面客户端 (.exe) 中可用');
        return;
      }
      const totalDragBytes = items.reduce((sum, it) => sum + (Number(it && it.size) || 0), 0);
      if (totalDragBytes > LARGE_FILE_WARN_BYTES) {
        const ok = await confirmLargeFileTransfer({ direction: 'receive', targetLabel: slotName(slot), items });
        if (!ok) return;
      }
      _internalDragOutActive = true;
      const clearFlag = () => { setTimeout(() => { _internalDragOutActive = false; }, 120); };
      const key = buildDragBatchKey(slot, items);
      const cached = _dragReadyCache.get(key);
      if (cached && cached.length) {
        try {
          const res = await window.vivoFiles.startDragOut({ files: cached });
          if (res && res.ok !== false) {
            clearFlag();
            return;
          }
          _dragReadyCache.delete(key);
        } catch (err) {
          _dragReadyCache.delete(key);
        }
      }
      let slowTimer = setTimeout(() => {
        showToast(`正在准备拖出 (${items.length} 项)，稍候请再拖一次或保持拖动...`, '', null, 'success', 3000);
      }, 260);
      try {
        const files = await prefetchDragOutItems(slot, items);
        clearTimeout(slowTimer);
        slowTimer = null;
        if (files && files.length) {
          const res = await window.vivoFiles.startDragOut({ files });
          if (res && res.ok === false) showToast(res.error || '拖出失败');
        }
      } catch (err) {
        if (slowTimer) clearTimeout(slowTimer);
        showToast(`准备拖出失败: ${err.message}`);
      } finally {
        clearFlag();
      }
    }

    function collectFmDragItems(idx) {
      const list = state.fm.items || [];
      const clicked = list[idx];
      if (!clicked) return [];
      const checked = Array.from(document.querySelectorAll('.fm-row-check:checked'))
        .map((el) => list[Number(el.getAttribute('data-idx'))])
        .filter(Boolean);
      const targets = checked.includes(clicked) && checked.length > 1 ? checked : [clicked];
      return targets.map((it) => ({
        path: getFmItemFullPath(it),
        name: it.fileName || it.name || '',
        isDirectory: Boolean(it.isDirectory || it.isDir || it.fileType === 1 || it.type === 'dir'),
        size: Number(it.fileSize || it.size || 0) || 0,
        mtime: Number(it.date || it.modifyTime || it.modifiedTime || 0) || 0,
      })).filter((it) => Boolean(it.path));
    }

    function prefetchFmDragIdx(idx) {
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      const items = collectFmDragItems(idx);
      if (items.length && items.length <= 10) prefetchDragOutItems(slot, items).catch(() => {});
    }

    function onFmRowDragStart(ev, idx) {
      const slot = (state.connections && state.connections.activeSlot) || 'phone';
      handleExternalDragStart(ev, slot, collectFmDragItems(idx));
    }

    function collectAlbumDragItems(idx) {
      const list = state.album.displayItems || [];
      const clicked = list[idx];
      if (!clicked) return [];
      const clickedPath = getAlbumItemPath(clicked);
      let targets = [clicked];
      if (state.album.selectedPaths.has(clickedPath) && state.album.selectedPaths.size > 1) {
        targets = (state.album.items || []).filter((it) => state.album.selectedPaths.has(getAlbumItemPath(it)));
      }
      return targets.map((it) => ({
        path: getAlbumItemPath(it),
        name: it.fileName || it.name || '',
        isDirectory: false,
        size: Number(it.fileSize || it.size || 0) || 0,
        mtime: Number(it.date || it.modifyTime || 0) || 0,
      })).filter((it) => Boolean(it.path));
    }

    function prefetchAlbumDragIdx(idx) {
      if (isDemoMode() || isCloudAlbumSlot(getAlbumTargetSlot())) return;
      const slot = getAlbumTargetSlot();
      const items = collectAlbumDragItems(idx);
      if (items.length && items.length <= 10) prefetchDragOutItems(slot, items).catch(() => {});
    }

    function onAlbumItemDragStart(ev, idx) {
      if (isDemoMode()) {
        if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
        showToast('演示模式：模拟相册暂不支持拖出到外部', '', null, 'warn');
        return;
      }
      if (isCloudAlbumSlot(getAlbumTargetSlot())) {
        if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
        showToast('云相册暂不支持直接拖出，请使用「保存到电脑」或「下载」', '', null, 'info');
        return;
      }
      const slot = getAlbumTargetSlot();
      handleExternalDragStart(ev, slot, collectAlbumDragItems(idx));
    }

    /* ===== 独立设备相册（两级相册卡片 + 缩略图 + 分页懒加载 + 大图灯箱预览） ===== */
    const ALBUM_PAGE_SIZE = 36;
    const ALBUM_BUCKET_LABELS = {
      Camera: '相机',
      Screenshots: '截屏',
      WeiXin: '微信',
      WeChat: '微信',
      ScreenRecorder: '录屏',
      Pictures: '图片',
      Download: '下载',
      Movies: '影片',
      DCIM: '相册',
      QQ_Images: 'QQ 图片',
      'vivo轻连': 'vivo轻连',
    };
    let _albumLoadMoreObserver = null;
    let _albumPendingTransition = '';
    const _albumVideoPosterCache = new Map();
    const _albumVideoPosterPending = new Set();
    const _albumVideoPosterQueue = [];
    let _albumVideoPosterRunning = false;
    let _albumVideoObserver = null;
    let _albumPosterVideoEl = null;
    let _albumPosterCanvasEl = null;

    function getAlbumVideoPosterKey(slot, itemPath) {
      return `${slot || ''}::${itemPath || ''}`;
    }

    function getAlbumVideoInlineUrl(slot, item) {
      if (item && (item.source === 'cloud' || isCloudAlbumSlot(slot)) && item.metaId) {
        const name = item.fileName || item.name || `${item.metaId}.mp4`;
        return `/api/album/cloud/file?metaId=${encodeURIComponent(item.metaId)}&inline=1&name=${encodeURIComponent(name)}`;
      }
      const p = getAlbumItemPath(item);
      return `/api/fm/download?slot=${encodeURIComponent(slot)}&path=${encodeURIComponent(p)}&inline=1`;
    }

    function resetAlbumVideoPosterQueue() {
      _albumVideoPosterQueue.length = 0;
      _albumVideoPosterPending.clear();
      if (_albumVideoObserver) {
        try { _albumVideoObserver.disconnect(); } catch (_) {}
      }
    }

    function setAlbumVideoPosterCache(key, dataUrl) {
      if (_albumVideoPosterCache.has(key)) _albumVideoPosterCache.delete(key);
      _albumVideoPosterCache.set(key, dataUrl);
      if (_albumVideoPosterCache.size > 200) {
        const oldestKey = _albumVideoPosterCache.keys().next().value;
        if (oldestKey !== undefined) _albumVideoPosterCache.delete(oldestKey);
      }
    }

    function applyAlbumVideoPosterToDom(key, dataUrl) {
      if (!dataUrl) return;
      const safeKey = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(key) : key.replace(/["\\]/g, '\\$&');
      document.querySelectorAll(`[data-video-poster-key="${safeKey}"]`).forEach((slotEl) => {
        const variant = slotEl.getAttribute('data-video-poster-variant') || 'card';
        const alt = slotEl.getAttribute('data-video-poster-alt') || '视频';
        const img = document.createElement('img');
        img.alt = alt;
        img.src = dataUrl;
        if (variant === 'folder') {
          img.className = 'album-folder-cover album-media-img';
          slotEl.innerHTML = '';
          slotEl.appendChild(img);
        } else if (variant === 'mini') {
          img.className = 'album-thumb-mini album-media-img';
          slotEl.innerHTML = '';
          slotEl.appendChild(img);
        } else {
          img.className = 'album-media-img';
          const play = document.createElement('span');
          play.className = 'album-play';
          play.textContent = '▶';
          slotEl.innerHTML = '';
          slotEl.appendChild(img);
          slotEl.appendChild(play);
        }
        requestAnimationFrame(() => img.classList.add('loaded'));
      });
    }

    function extractVideoPosterDataUrl(videoUrl, targetWidth = 320) {
      return new Promise((resolve) => {
        if (!videoUrl || typeof document === 'undefined') {
          resolve('');
          return;
        }
        if (!_albumPosterVideoEl) {
          _albumPosterVideoEl = document.createElement('video');
          _albumPosterVideoEl.muted = true;
          _albumPosterVideoEl.playsInline = true;
          _albumPosterVideoEl.preload = 'metadata';
          _albumPosterVideoEl.crossOrigin = 'same-origin';
        }
        const vid = _albumPosterVideoEl;
        let done = false;
        let seekAttempted = false;
        const timer = setTimeout(() => finish(''), 7000);

        const cleanup = () => {
          clearTimeout(timer);
          vid.onloadedmetadata = null;
          vid.onloadeddata = null;
          vid.onseeked = null;
          vid.onerror = null;
          try {
            vid.pause();
            vid.removeAttribute('src');
            vid.load();
          } catch (_) {}
        };
        const finish = (dataUrl) => {
          if (done) return;
          done = true;
          cleanup();
          resolve(dataUrl || '');
        };
        const capture = () => {
          if (done) return;
          const vw = vid.videoWidth || 0;
          const vh = vid.videoHeight || 0;
          if (!vw || !vh) {
            finish('');
            return;
          }
          try {
            if (!_albumPosterCanvasEl) _albumPosterCanvasEl = document.createElement('canvas');
            const scale = Math.min(1, targetWidth / vw);
            const cw = Math.max(1, Math.round(vw * scale));
            const ch = Math.max(1, Math.round(vh * scale));
            _albumPosterCanvasEl.width = cw;
            _albumPosterCanvasEl.height = ch;
            const ctx = _albumPosterCanvasEl.getContext('2d');
            if (!ctx) {
              finish('');
              return;
            }
            ctx.drawImage(vid, 0, 0, cw, ch);
            finish(_albumPosterCanvasEl.toDataURL('image/jpeg', 0.72));
          } catch (_) {
            finish('');
          }
        };

        vid.onerror = () => finish('');
        vid.onloadedmetadata = () => {
          if (done) return;
          const dur = Number.isFinite(vid.duration) ? vid.duration : 0;
          const targetTime = dur > 0.3 ? Math.min(0.25, dur * 0.08) : 0;
          if (targetTime > 0 && !seekAttempted) {
            seekAttempted = true;
            try {
              vid.currentTime = targetTime;
              return;
            } catch (_) {}
          }
          if (vid.readyState >= 2) capture();
        };
        vid.onseeked = () => capture();
        vid.onloadeddata = () => {
          if (!seekAttempted || vid.readyState >= 2) capture();
        };
        try {
          vid.src = videoUrl;
        } catch (_) {
          finish('');
        }
      });
    }

    function enqueueAlbumVideoPoster(slot, itemPath, videoUrl, targetWidth = 320) {
      const key = getAlbumVideoPosterKey(slot, itemPath);
      if (!slot || !itemPath || !videoUrl) return;
      if (_albumVideoPosterCache.has(key)) {
        const cached = _albumVideoPosterCache.get(key);
        if (cached) applyAlbumVideoPosterToDom(key, cached);
        return;
      }
      if (_albumVideoPosterPending.has(key)) return;
      _albumVideoPosterPending.add(key);
      _albumVideoPosterQueue.push({ key, slot, videoUrl, targetWidth });
      pumpAlbumVideoPosterQueue();
    }

    async function pumpAlbumVideoPosterQueue() {
      if (_albumVideoPosterRunning) return;
      _albumVideoPosterRunning = true;
      try {
        while (_albumVideoPosterQueue.length > 0) {
          const job = _albumVideoPosterQueue.shift();
          if (!job) continue;
          const albumPage = document.getElementById('page-album');
          if (!albumPage || !albumPage.classList.contains('active') || getAlbumTargetSlot() !== job.slot) {
            _albumVideoPosterPending.delete(job.key);
            continue;
          }
          const safeKey = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(job.key) : job.key.replace(/["\\]/g, '\\$&');
          if (!document.querySelector(`[data-video-poster-key="${safeKey}"]`)) {
            _albumVideoPosterPending.delete(job.key);
            continue;
          }
          if (_albumVideoPosterCache.has(job.key)) {
            applyAlbumVideoPosterToDom(job.key, _albumVideoPosterCache.get(job.key));
            _albumVideoPosterPending.delete(job.key);
            continue;
          }
          const dataUrl = await extractVideoPosterDataUrl(job.videoUrl, job.targetWidth);
          setAlbumVideoPosterCache(job.key, dataUrl || '');
          _albumVideoPosterPending.delete(job.key);
          if (dataUrl) applyAlbumVideoPosterToDom(job.key, dataUrl);
        }
      } finally {
        _albumVideoPosterRunning = false;
      }
    }

    function observeAlbumVideoPosters(container) {
      if (!container) return;
      const slots = Array.from(container.querySelectorAll('[data-video-poster-url]'));
      if (!slots.length) return;
      if (typeof IntersectionObserver !== 'function') {
        slots.forEach((el) => {
          enqueueAlbumVideoPoster(
            el.getAttribute('data-video-poster-slot'),
            el.getAttribute('data-video-poster-path'),
            el.getAttribute('data-video-poster-url'),
            Number(el.getAttribute('data-video-poster-w')) || 320
          );
        });
        return;
      }
      if (!_albumVideoObserver) {
        _albumVideoObserver = new IntersectionObserver((entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const el = entry.target;
            _albumVideoObserver.unobserve(el);
            enqueueAlbumVideoPoster(
              el.getAttribute('data-video-poster-slot'),
              el.getAttribute('data-video-poster-path'),
              el.getAttribute('data-video-poster-url'),
              Number(el.getAttribute('data-video-poster-w')) || 320
            );
          }
        }, { rootMargin: '120px' });
      }
      slots.forEach((el) => {
        const key = el.getAttribute('data-video-poster-key');
        if (key && _albumVideoPosterCache.has(key)) {
          const cached = _albumVideoPosterCache.get(key);
          if (cached) applyAlbumVideoPosterToDom(key, cached);
          return;
        }
        _albumVideoObserver.observe(el);
      });
    }

    function formatAlbumBucketLabel(raw) {
      const key = String(raw || '').trim();
      if (key === '__all__') return '全部项目';
      if (key === '__videos__') return '视频';
      if (!key) return '其他';
      return ALBUM_BUCKET_LABELS[key] || key;
    }

    function isCloudAlbumSlot(slot) {
      return slot === '__cloud__';
    }

    function getAlbumConnectedEntries() {
      return getAllDeviceEntries().filter((d) => d && d.status === 'connected');
    }

    function getAlbumTargetSlot() {
      if (isDemoMode()) return 'demo-phone';
      if (isCloudAlbumSlot(state.album.slot) && state.album.userSelectedCloud) return '__cloud__';
      const connected = getAlbumConnectedEntries();
      if (!connected.length) return '';
      if (state.album.slot && connected.some((d) => d.slot === state.album.slot)) return state.album.slot;
      const active = (state.connections && state.connections.activeSlot) || '';
      if (active && connected.some((d) => d.slot === active)) return active;
      return connected[0].slot;
    }

    function syncAlbumSlotSelect() {
      const sel = document.getElementById('albumSlotSelect');
      if (!sel) return;
      if (isDemoMode()) {
        state.album.slot = 'demo-phone';
        sel.innerHTML = '<option value="demo-phone">演示手机</option>';
        sel.value = 'demo-phone';
        sel.disabled = true;
        updateAlbumActionButtons();
        return;
      }
      const connected = getAlbumConnectedEntries();
      const target = getAlbumTargetSlot();
      state.album.slot = target;
      const opts = connected.length
        ? connected.map((d) => `<option value="${escapeHtml(d.slot)}">${escapeHtml(slotName(d.slot))}</option>`)
        : ['<option value="">未连接设备</option>'];
      opts.push('<option value="__cloud__">☁️ vivo 云相册</option>');
      sel.innerHTML = opts.join('');
      sel.value = target || '';
      sel.disabled = false;
      updateAlbumActionButtons();
    }

    function onAlbumSlotChange() {
      const sel = document.getElementById('albumSlotSelect');
      state.album.slot = sel ? String(sel.value || '') : '';
      state.album.userSelectedCloud = isCloudAlbumSlot(state.album.slot);
      state.album.bucket = '__all__';
      state.album.mode = 'folders';
      state.album.renderLimit = ALBUM_PAGE_SIZE;
      state.album.selectedPaths.clear();
      resetAlbumVideoPosterQueue();
      loadAlbumMedia({ silent: false }).catch(() => {});
    }

    function switchToCloudAlbum() {
      state.album.slot = '__cloud__';
      state.album.userSelectedCloud = true;
      state.album.bucket = '__all__';
      state.album.mode = 'folders';
      state.album.renderLimit = ALBUM_PAGE_SIZE;
      state.album.selectedPaths.clear();
      resetAlbumVideoPosterQueue();
      syncAlbumSlotSelect();
      loadAlbumMedia({ silent: false }).catch(() => {});
    }

    function getAlbumItemPath(item) {
      if (!item) return '';
      return String(item.savePath || item.path || item.filePath || '').trim();
    }

    function isAlbumVideoItem(item) {
      if (!item) return false;
      if (item.mediaType === 'video') return true;
      const name = String(item.fileName || item.name || getAlbumItemPath(item));
      return /\.(mp4|mkv|mov|avi|webm|3gp|flv|m4v)$/i.test(name);
    }

    function getAlbumBucket(item) {
      if (!item) return '其他';
      if (item.bucketName) return String(item.bucketName).trim() || '其他';
      const p = getAlbumItemPath(item).replace(/\\/g, '/');
      const parts = p.split('/').filter(Boolean);
      if (parts.length >= 2) return parts[parts.length - 2];
      return '其他';
    }

    function normalizeAlbumDirPath(raw) {
      let s = String(raw || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
      if (!s) return '';
      s = s.replace(/^\/storage\/emulated\/\d+(?=\/|$)/i, '');
      s = s.replace(/^\/sdcard(?=\/|$)/i, '');
      if (!s) return '/';
      return s.startsWith('/') ? s : `/${s}`;
    }

    function getAlbumItemDirPath(item) {
      if (!item) return '';
      const rawPath = getAlbumItemPath(item);
      if (rawPath && /^(\/storage\/|\/sdcard(\/|$)|\/)/i.test(rawPath)) {
        const clean = rawPath.replace(/\\/g, '/').replace(/\/+$/, '');
        const lastSlash = clean.lastIndexOf('/');
        if (lastSlash >= 0) {
          return normalizeAlbumDirPath(clean.slice(0, lastSlash) || '/');
        }
      }
      if (item.clientPath) {
        return normalizeAlbumDirPath(item.clientPath);
      }
      return '';
    }

    function getAlbumFolderKey(item) {
      const dirPath = getAlbumItemDirPath(item);
      if (dirPath) return `dir:${dirPath.toLowerCase()}`;
      return `bucket:${getAlbumBucket(item)}`;
    }

    function getAlbumFolderInfo(folderKey) {
      const key = String(folderKey || '__all__');
      if (key === '__all__' || key === 'all') return { key: '__all__', name: '全部项目', dirPath: '' };
      if (key === '__videos__') return { key: '__videos__', name: '视频', dirPath: '' };
      const cached = state.album.folderMap && state.album.folderMap[key];
      if (cached) return cached;
      if (key.startsWith('dir:')) {
        const dirPath = key.slice(4);
        const leaf = dirPath.split('/').filter(Boolean).pop() || dirPath;
        return { key, name: formatAlbumBucketLabel(leaf), dirPath };
      }
      if (key.startsWith('bucket:')) {
        const b = key.slice(7);
        return { key, name: formatAlbumBucketLabel(b), dirPath: '' };
      }
      return { key, name: formatAlbumBucketLabel(key), dirPath: '' };
    }

    function openCurrentAlbumPathInFm() {
      const slot = getAlbumTargetSlot();
      if (!slot || isCloudAlbumSlot(slot) || isDemoMode()) return;
      const info = getAlbumFolderInfo(state.album.bucket);
      if (!info || !info.dirPath) return;
      const targetDir = info.dirPath;
      if (state.connections && state.connections.activeSlot !== slot && typeof switchActiveSlot === 'function') {
        try { switchActiveSlot(slot); } catch (_) {}
      }
      navTo('files');
      setTimeout(() => {
        if (typeof fmOpenDir === 'function') fmOpenDir(targetDir);
      }, 60);
    }

    function getAlbumThumbUrl(slot, item, w = 320) {
      if (item && item._demoThumbUrl) return item._demoThumbUrl;
      if (item && (item.source === 'cloud' || isCloudAlbumSlot(slot)) && item.metaId) {
        return `/api/album/cloud/thumb?metaId=${encodeURIComponent(item.metaId)}&w=${w}`;
      }
      const p = getAlbumItemPath(item);
      return `/api/fm/thumb?slot=${encodeURIComponent(slot)}&path=${encodeURIComponent(p)}&w=${w}`;
    }

    function getAlbumThumbFallbackUrl(slot, item) {
      if (!item || item._demoThumbUrl || item.source === 'cloud' || isCloudAlbumSlot(slot)) return '';
      const p = getAlbumItemPath(item);
      if (!p) return '';
      return `/api/fm/download?slot=${encodeURIComponent(slot)}&path=${encodeURIComponent(p)}&inline=1`;
    }

    function handleAlbumThumbError(img) {
      if (!img) return;
      const tried = img.getAttribute('data-fb-tried') === '1';
      const fallback = img.getAttribute('data-fallback-src') || '';
      if (!tried && fallback) {
        img.setAttribute('data-fb-tried', '1');
        img.src = fallback;
        return;
      }
      img.classList.add('is-broken');
    }

    function updateAlbumActionButtons() {
      const slot = getAlbumTargetSlot();
      const isCloud = isCloudAlbumSlot(slot);
      const hasSource = Boolean(slot);
      const selCount = state.album.selectedPaths.size;
      const upBtn = document.getElementById('btnAlbumUpload');
      const zipBtn = document.getElementById('btnAlbumBatchZip');
      const saveBtn = document.getElementById('btnAlbumSavePc');
      const delBtn = document.getElementById('btnAlbumDeleteSel');
      const refBtn = document.getElementById('btnAlbumRefresh');
      const hint = document.getElementById('albumSelectionHint');
      if (upBtn) upBtn.disabled = !hasSource || isCloud;
      if (refBtn) refBtn.disabled = !hasSource || state.album.loading;
      if (zipBtn) zipBtn.disabled = !hasSource || isCloud || selCount === 0;
      if (saveBtn) saveBtn.disabled = !hasSource || selCount === 0;
      if (delBtn) delBtn.disabled = !hasSource || selCount === 0;
      if (hint) {
        hint.textContent = selCount > 0 ? `· 已选择 ${selCount} 项` : '';
      }
    }

    function renderAlbumViewMode() {
      const foldersView = document.getElementById('albumFoldersView');
      const detailView = document.getElementById('albumDetailView');
      const inDetail = state.album.mode === 'detail';
      if (foldersView) foldersView.style.display = inDetail ? 'none' : '';
      if (detailView) detailView.style.display = inDetail ? '' : 'none';
      const pending = _albumPendingTransition;
      _albumPendingTransition = '';
      if (inDetail) {
        if (detailView && pending === 'forward') {
          detailView.classList.remove('album-anim-forward', 'album-anim-back');
          void detailView.offsetWidth;
          detailView.classList.add('album-anim-forward');
        }
        renderAlbumItems({ animate: true });
      } else {
        if (foldersView && pending === 'back') {
          foldersView.classList.remove('album-anim-forward', 'album-anim-back');
          void foldersView.offsetWidth;
          foldersView.classList.add('album-anim-back');
        }
        renderAlbumFolders();
      }
    }

    function openAlbumFolder(folderKey) {
      resetAlbumVideoPosterQueue();
      state.album.bucket = folderKey || '__all__';
      state.album.mode = 'detail';
      state.album.mediaType = folderKey === '__videos__' ? 'video' : 'all';
      state.album.query = '';
      state.album.renderLimit = ALBUM_PAGE_SIZE;
      state.album.selectedPaths.clear();
      _albumPendingTransition = 'forward';
      const sInp = document.getElementById('albumSearchInput');
      if (sInp) sInp.value = '';
      document.querySelectorAll('#page-album .fm-tab').forEach((el) => {
        el.classList.toggle('active', el.getAttribute('data-album-type') === state.album.mediaType);
      });
      renderAlbumViewMode();
    }

    function backToAlbumFolders() {
      resetAlbumVideoPosterQueue();
      state.album.mode = 'folders';
      state.album.selectedPaths.clear();
      _albumPendingTransition = 'back';
      renderAlbumViewMode();
    }

    function renderAlbumFolders() {
      const grid = document.getElementById('albumFoldersGrid');
      if (!grid) return;
      const slot = getAlbumTargetSlot();
      const items = state.album.items || [];
      if (!slot) {
        grid.innerHTML = '<div class="empty" style="grid-column:1/-1; padding:36px;"><div style="margin-bottom:12px;">请先在「连接中心」连接手机或平板，或切换至云相册</div><button class="sm" type="button" onclick="switchToCloudAlbum()">查看 ☁️ vivo 云相册</button></div>';
        return;
      }
      if (!items.length) {
        if (state.album.loading) {
          grid.innerHTML = `<div class="empty" style="grid-column:1/-1; padding:36px;">${isCloudAlbumSlot(slot) ? '正在读取 vivo 云相册...' : '正在读取设备相册索引...'}</div>`;
        } else if (isCloudAlbumSlot(slot)) {
          const meta = state.album.cloudMeta || {};
          if (meta.loggedIn === false) {
            grid.innerHTML = '<div class="empty" style="grid-column:1/-1; padding:36px;"><div style="margin-bottom:12px;">请先登录 vivo 账号以查看云相册</div><button class="primary sm" type="button" onclick="openAccountLogin()">登录 vivo 账号</button></div>';
          } else {
            grid.innerHTML = '<div class="empty" style="grid-column:1/-1; padding:36px;">vivo 云相册暂无照片（若旧手机照片在云端，请在手机「设置 → 云服务 → 相册」开启云同步）</div>';
          }
        } else {
          grid.innerHTML = '<div class="empty" style="grid-column:1/-1; padding:36px;">暂未发现图片或视频</div>';
        }
        return;
      }
      const newestFirst = items.slice().sort((a, b) => (Number(b.date || 0) - Number(a.date || 0)));
      const findCoverImg = (arr) => arr.find((x) => !isAlbumVideoItem(x)) || null;
      const findCoverVid = (arr) => arr.find(isAlbumVideoItem) || null;
      const videos = newestFirst.filter(isAlbumVideoItem);
      const folderMap = new Map();
      for (const it of newestFirst) {
        const fKey = getAlbumFolderKey(it);
        const dirPath = getAlbumItemDirPath(it);
        const bucket = getAlbumBucket(it);
        const leaf = dirPath ? (dirPath.split('/').filter(Boolean).pop() || dirPath) : bucket;
        if (!folderMap.has(fKey)) {
          folderMap.set(fKey, {
            key: fKey,
            dirPath,
            leaf,
            name: formatAlbumBucketLabel(leaf),
            items: [],
          });
        }
        const entry = folderMap.get(fKey);
        if (!entry.dirPath && dirPath) entry.dirPath = dirPath;
        if (entry.dirPath && /^\/[a-z]/.test(entry.dirPath) && /^\/[A-Z]/.test(dirPath)) {
          entry.dirPath = dirPath;
        }
        entry.items.push(it);
      }

      const nameCounts = new Map();
      for (const entry of folderMap.values()) {
        nameCounts.set(entry.name, (nameCounts.get(entry.name) || 0) + 1);
      }

      const stateFolderMap = {};
      for (const [k, entry] of folderMap.entries()) {
        stateFolderMap[k] = { key: k, name: entry.name, dirPath: entry.dirPath };
      }
      state.album.folderMap = stateFolderMap;

      const cards = [];
      cards.push({ key: '__all__', name: '全部项目', dirPath: '', showPath: false, count: newestFirst.length, cover: findCoverImg(newestFirst), videoCover: findCoverVid(newestFirst), isVideoOnly: false });
      const priorityMatch = (entry) => {
        const dl = (entry.dirPath || '').toLowerCase();
        if (dl === '/dcim/camera' || entry.leaf === 'Camera') return 0;
        if (dl === '/pictures/screenshots' || entry.leaf === 'Screenshots') return 1;
        if (dl.endsWith('/screenrecorder') || entry.leaf === 'ScreenRecorder') return 2;
        return -1;
      };
      const priorityEntries = Array.from(folderMap.values())
        .filter((e) => priorityMatch(e) >= 0)
        .sort((a, b) => priorityMatch(a) - priorityMatch(b));
      const priorityKeys = new Set(priorityEntries.map((e) => e.key));
      for (const entry of priorityEntries) {
        const imgCover = findCoverImg(entry.items);
        cards.push({
          key: entry.key,
          name: entry.name,
          dirPath: entry.dirPath,
          showPath: Boolean(entry.dirPath && (nameCounts.get(entry.name) || 0) > 1),
          count: entry.items.length,
          cover: imgCover,
          videoCover: imgCover ? null : findCoverVid(entry.items),
          isVideoOnly: !imgCover,
        });
      }
      if (videos.length) {
        cards.push({ key: '__videos__', name: '视频', dirPath: '', showPath: false, count: videos.length, cover: null, videoCover: videos[0], isVideoOnly: true });
      }
      const others = Array.from(folderMap.values())
        .filter((e) => !priorityKeys.has(e.key))
        .sort((a, b) => b.items.length - a.items.length);
      for (const entry of others) {
        const imgCover = findCoverImg(entry.items);
        cards.push({
          key: entry.key,
          name: entry.name,
          dirPath: entry.dirPath,
          showPath: Boolean(entry.dirPath && (nameCounts.get(entry.name) || 0) > 1),
          count: entry.items.length,
          cover: imgCover,
          videoCover: imgCover ? null : findCoverVid(entry.items),
          isVideoOnly: !imgCover,
        });
      }

      grid.innerHTML = cards.map((c, idx) => {
        const safeKey = escapeHtml(c.key).replace(/'/g, '&#39;');
        let coverHtml = '';
        if (c.cover) {
          const fb = getAlbumThumbFallbackUrl(slot, c.cover);
          const fbAttr = fb ? ` data-fallback-src="${escapeHtml(fb)}"` : '';
          coverHtml = `<img class="album-folder-cover album-media-img" src="${escapeHtml(getAlbumThumbUrl(slot, c.cover, 360))}"${fbAttr} loading="lazy" decoding="async" onload="this.classList.add('loaded')" onerror="handleAlbumThumbError(this)" alt="${escapeHtml(c.name)}" />`;
        } else if (c.videoCover) {
          const vp = getAlbumItemPath(c.videoCover);
          const vKey = getAlbumVideoPosterKey(slot, vp);
          const vUrl = getAlbumVideoInlineUrl(slot, c.videoCover);
          const cachedPoster = _albumVideoPosterCache.get(vKey) || '';
          coverHtml = cachedPoster
            ? `<div class="album-video-poster-slot" data-video-poster-key="${escapeHtml(vKey)}" data-video-poster-variant="folder" data-video-poster-alt="${escapeHtml(c.name)}"><img class="album-folder-cover album-media-img loaded" src="${cachedPoster}" alt="${escapeHtml(c.name)}" /></div>`
            : `<div class="album-video-poster-slot" data-video-poster-key="${escapeHtml(vKey)}" data-video-poster-slot="${escapeHtml(slot)}" data-video-poster-path="${escapeHtml(vp)}" data-video-poster-url="${escapeHtml(vUrl)}" data-video-poster-w="360" data-video-poster-variant="folder" data-video-poster-alt="${escapeHtml(c.name)}"><div class="album-folder-placeholder"><span>🎬</span></div></div>`;
        } else {
          coverHtml = `<div class="album-folder-placeholder"><span>${c.isVideoOnly ? '🎬' : '🖼️'}</span></div>`;
        }
        const tip = c.dirPath ? `${c.name} · ${c.dirPath} (${c.count})` : `${c.name} (${c.count})`;
        const subPathHtml = c.showPath ? `<div class="album-folder-subpath">${escapeHtml(c.dirPath)}</div>` : '';
        return `
          <div class="album-folder-card album-enter" style="--stagger-i:${idx};" onclick="openAlbumFolder('${safeKey}')" title="${escapeHtml(tip)}">
            ${coverHtml}
            <div class="album-folder-overlay">
              <div class="album-folder-count">${c.count.toLocaleString()}</div>
              <div class="album-folder-name">${escapeHtml(c.name)}</div>
              ${subPathHtml}
            </div>
          </div>
        `;
      }).join('');
      observeAlbumVideoPosters(grid);
    }

    async function loadAlbumMedia({ silent = false } = {}) {
      if (isDemoMode()) {
        if (!state.album.items || !state.album.items.length || _demoRealAppBackup === null) {
          enterDemoAppMocks();
        } else {
          syncAlbumSlotSelect();
          renderAlbumViewMode();
        }
        if (!silent) showToast('演示模式：已加载模拟相册', '', null, 'success');
        return;
      }
      syncAlbumSlotSelect();
      const slot = getAlbumTargetSlot();
      const sumEl = document.getElementById('albumSummaryHint');
      if (!slot) {
        state.album.items = [];
        state.album.displayItems = [];
        state.album.loadedSlot = '';
        state.album.selectedPaths.clear();
        if (sumEl) sumEl.textContent = '先选择相册分类进入浏览，采用缩略图与分页懒加载';
        renderAlbumViewMode();
        updateAlbumActionButtons();
        return;
      }

      const albumSeq = (state.album._loadSeq || 0) + 1;
      state.album._loadSeq = albumSeq;
      state.album.loading = true;
      updateAlbumActionButtons();
      if (!silent && !state.album.items.length) renderAlbumViewMode();
      try {
        if (isCloudAlbumSlot(slot)) {
          const res = await api('/api/album/cloud/list', 'GET');
          if (state.album._loadSeq !== albumSeq) return;
          state.album.cloudMeta = { loggedIn: res.loggedIn !== false, storage: res.storage || null };
          state.album.items = Array.isArray(res.items) ? res.items : [];
          state.album.loadedSlot = slot;
          state.album.selectedPaths.clear();
          const imgCount = state.album.items.filter((x) => !isAlbumVideoItem(x)).length;
          const vidCount = state.album.items.filter((x) => isAlbumVideoItem(x)).length;
          const usedBytes = Number(res.storage && res.storage.albumUsedSize) || 0;
          if (sumEl) {
            sumEl.textContent = res.loggedIn === false
              ? 'vivo 云相册 · 未登录账号'
              : `vivo 云相册 · 共 ${state.album.items.length} 项（图片 ${imgCount} / 视频 ${vidCount}）${usedBytes > 0 ? ` · 已用 ${formatBytes(usedBytes)}` : ''}`;
          }
          renderAlbumViewMode();
          return;
        }
        const results = await Promise.all(
          ['REQUEST_POSTS_IMAGELIST', 'REQUEST_POSTS_VIDEOLIST'].map((type) =>
            api('/api/fm/list', 'POST', { slot, type, pageIndex: 0, pageNumber: 500, fetchAll: true }).then((res) => ({
              type,
              items: Array.isArray(res.items) ? res.items : [],
            }))
          )
        );
        if (state.album._loadSeq !== albumSeq) return;
        const dedup = new Map();
        for (const r of results) {
          const isVid = r.type === 'REQUEST_POSTS_VIDEOLIST';
          for (const raw of r.items) {
            const p = getAlbumItemPath(raw);
            if (!p || dedup.has(p)) continue;
            dedup.set(p, {
              ...raw,
              mediaType: raw.mediaType || (isVid ? 'video' : 'image'),
              bucketName: getAlbumBucket(raw),
            });
          }
        }
        state.album.cloudMeta = null;
        state.album.items = Array.from(dedup.values());
        state.album.loadedSlot = slot;
        state.album.selectedPaths.clear();
        const imgCount = state.album.items.filter((x) => !isAlbumVideoItem(x)).length;
        const vidCount = state.album.items.filter((x) => isAlbumVideoItem(x)).length;
        if (sumEl) {
          sumEl.textContent = `${slotName(slot)} · 共 ${state.album.items.length} 项（图片 ${imgCount} / 视频 ${vidCount}）`;
        }
        renderAlbumViewMode();
      } catch (err) {
        if (state.album._loadSeq !== albumSeq) return;
        if (!silent) showToast(`读取${isCloudAlbumSlot(slot) ? '云' : '设备'}相册失败: ${err.message}`);
        const foldersGrid = document.getElementById('albumFoldersGrid');
        if (foldersGrid && state.album.mode !== 'detail') {
          foldersGrid.innerHTML = `<div class="empty" style="grid-column:1/-1; padding:32px;">读取失败：${escapeHtml(err.message)}</div>`;
        }
      } finally {
        if (state.album._loadSeq === albumSeq) {
          state.album.loading = false;
          updateAlbumActionButtons();
        }
      }
    }

    function switchAlbumMediaType(type, btn) {
      document.querySelectorAll('#page-album .fm-tab').forEach((el) => el.classList.remove('active'));
      if (btn) btn.classList.add('active');
      state.album.mediaType = type || 'all';
      state.album.renderLimit = ALBUM_PAGE_SIZE;
      state.album.selectedPaths.clear();
      renderAlbumItems();
    }

    function onAlbumSearchInput() {
      const inp = document.getElementById('albumSearchInput');
      state.album.query = String((inp && inp.value) || '').trim().toLowerCase();
      state.album.renderLimit = ALBUM_PAGE_SIZE;
      renderAlbumItems();
    }

    function onAlbumSortChange() {
      const sel = document.getElementById('albumSortSelect');
      state.album.sort = sel ? String(sel.value || 'date_desc') : 'date_desc';
      state.album.renderLimit = ALBUM_PAGE_SIZE;
      renderAlbumItems();
    }

    function setAlbumView(mode) {
      state.album.view = mode === 'list' ? 'list' : 'grid';
      localStorage.setItem('vivo_album_view', state.album.view);
      const gb = document.getElementById('albumViewGridBtn');
      const lb = document.getElementById('albumViewListBtn');
      if (gb) gb.classList.toggle('active', state.album.view === 'grid');
      if (lb) lb.classList.toggle('active', state.album.view === 'list');
      renderAlbumItems();
    }

    function getFilteredAlbumItems() {
      const bucket = state.album.bucket || '__all__';
      const mType = state.album.mediaType || 'all';
      const q = state.album.query || '';
      const sort = state.album.sort || 'date_desc';
      const list = (state.album.items || []).filter((it) => {
        const isVid = isAlbumVideoItem(it);
        if (bucket === '__videos__' && !isVid) return false;
        if (bucket !== '__all__' && bucket !== 'all' && bucket !== '__videos__') {
          if (bucket.startsWith('dir:') || bucket.startsWith('bucket:')) {
            if (getAlbumFolderKey(it) !== bucket) return false;
          } else if (getAlbumBucket(it) !== bucket) {
            return false;
          }
        }
        if (mType === 'image' && isVid) return false;
        if (mType === 'video' && !isVid) return false;
        if (!q) return true;
        const name = String(it.fileName || it.name || getAlbumItemPath(it)).toLowerCase();
        const b = formatAlbumBucketLabel(getAlbumBucket(it)).toLowerCase();
        const dir = getAlbumItemDirPath(it).toLowerCase();
        return name.includes(q) || b.includes(q) || dir.includes(q);
      });
      list.sort((a, b) => {
        const da = Number(a.date || a.modifyTime || 0) || 0;
        const db = Number(b.date || b.modifyTime || 0) || 0;
        const sa = Number(a.fileSize || a.size || 0) || 0;
        const sb = Number(b.fileSize || b.size || 0) || 0;
        const na = String(a.fileName || a.name || '');
        const nb = String(b.fileName || b.name || '');
        if (sort === 'date_asc') return da - db;
        if (sort === 'size_desc') return sb - sa;
        if (sort === 'name_asc') return na.localeCompare(nb, 'zh-CN');
        return db - da;
      });
      return list;
    }

    function ensureAlbumLoadMoreObserver() {
      if (_albumLoadMoreObserver || typeof IntersectionObserver !== 'function') return;
      const wrap = document.getElementById('albumLoadMoreWrap');
      if (!wrap) return;
      _albumLoadMoreObserver = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting) && state.album.mode === 'detail') {
          if ((state.album.displayItems || []).length > state.album.renderLimit) {
            loadMoreAlbumItems();
          }
        }
      }, { rootMargin: '200px' });
      _albumLoadMoreObserver.observe(wrap);
    }

    function loadMoreAlbumItems() {
      state.album.renderLimit = (state.album.renderLimit || ALBUM_PAGE_SIZE) + ALBUM_PAGE_SIZE;
      renderAlbumItems();
    }

    function renderAlbumItems({ animate = true } = {}) {
      const gridEl = document.getElementById('albumGrid');
      const tableWrap = document.getElementById('albumTableWrap');
      const tbody = document.getElementById('albumListBody');
      const titleEl = document.getElementById('albumCurrentFolderTitle');
      const metaEl = document.getElementById('albumFolderMeta');
      const moreWrap = document.getElementById('albumLoadMoreWrap');
      const moreBtn = document.getElementById('btnAlbumLoadMore');
      const gb = document.getElementById('albumViewGridBtn');
      const lb = document.getElementById('albumViewListBtn');
      const typeTabs = document.getElementById('albumMediaTypeTabs');
      if (typeTabs) typeTabs.style.display = state.album.bucket === '__videos__' ? 'none' : '';
      if (gb) gb.classList.toggle('active', state.album.view !== 'list');
      if (lb) lb.classList.toggle('active', state.album.view === 'list');

      const displayItems = getFilteredAlbumItems();
      state.album.displayItems = displayItems;
      const visibleItems = displayItems.slice(0, state.album.renderLimit || ALBUM_PAGE_SIZE);
      const slot = getAlbumTargetSlot();
      const folderInfo = getAlbumFolderInfo(state.album.bucket);
      if (titleEl) titleEl.textContent = folderInfo.name;
      const pathBadge = document.getElementById('albumFolderPathBadge');
      if (pathBadge) {
        if (folderInfo.dirPath) {
          const canJump = Boolean(slot && !isCloudAlbumSlot(slot) && !isDemoMode());
          pathBadge.textContent = `📁 ${folderInfo.dirPath}`;
          pathBadge.style.display = 'inline-flex';
          pathBadge.classList.toggle('is-clickable', canJump);
          pathBadge.title = canJump
            ? `当前路径：${folderInfo.dirPath}（点击在文件管理中打开）`
            : `当前路径：${folderInfo.dirPath}`;
        } else {
          pathBadge.textContent = '';
          pathBadge.style.display = 'none';
          pathBadge.classList.remove('is-clickable');
          pathBadge.title = '';
        }
      }
      if (metaEl) metaEl.textContent = `已加载 ${visibleItems.length} / ${displayItems.length} 项`;
      const selAll = document.getElementById('albumSelectAll');
      if (selAll) {
        selAll.checked = displayItems.length > 0 && displayItems.every((it) => state.album.selectedPaths.has(getAlbumItemPath(it)));
      }
      updateAlbumActionButtons();

      const useList = state.album.view === 'list';
      if (gridEl) gridEl.style.display = useList ? 'none' : 'grid';
      if (tableWrap) tableWrap.style.display = useList ? 'block' : 'none';

      if (moreWrap && moreBtn) {
        const hasMore = displayItems.length > visibleItems.length;
        moreWrap.style.display = hasMore ? 'flex' : 'none';
        if (hasMore) {
          moreBtn.textContent = `加载更多（已显示 ${visibleItems.length} / ${displayItems.length} 项）`;
          ensureAlbumLoadMoreObserver();
        }
      }

      if (!visibleItems.length) {
        if (gridEl) gridEl.innerHTML = '<div class="empty" style="grid-column:1/-1; padding:32px;">当前筛选条件下暂无图片或视频</div>';
        if (tbody) tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:var(--muted); padding:24px;">当前筛选条件下暂无图片或视频</td></tr>';
        return;
      }

      if (useList && tbody) {
        tbody.innerHTML = visibleItems.map((item, idx) => {
          const p = getAlbumItemPath(item);
          const name = item.fileName || item.name || p.split('/').pop() || '媒体';
          const isVideo = isAlbumVideoItem(item);
          const ext = (name.split('.').pop() || 'VID').slice(0, 4);
          const checked = state.album.selectedPaths.has(p);
          const specParts = [];
          if (item.width && item.height) specParts.push(`${item.width}×${item.height}`);
          if (isVideo && item.duration) specParts.push(formatAudioDurationMs(item.duration));
          specParts.push(formatBytes(item.fileSize || item.size || 0));
          const ts = Number(item.date || item.modifyTime || 0);
          let thumbHtml = '';
          if (isVideo) {
            const vKey = getAlbumVideoPosterKey(slot, p);
            const vUrl = getAlbumVideoInlineUrl(slot, item);
            const cachedPoster = _albumVideoPosterCache.get(vKey) || '';
            thumbHtml = cachedPoster
              ? `<div class="album-video-poster-slot mini" data-video-poster-key="${escapeHtml(vKey)}" data-video-poster-variant="mini" data-video-poster-alt="${escapeHtml(name)}"><img class="album-thumb-mini album-media-img loaded" src="${cachedPoster}" alt="${escapeHtml(name)}" /></div>`
              : `<div class="album-video-poster-slot mini" data-video-poster-key="${escapeHtml(vKey)}" data-video-poster-slot="${escapeHtml(slot)}" data-video-poster-path="${escapeHtml(p)}" data-video-poster-url="${escapeHtml(vUrl)}" data-video-poster-w="160" data-video-poster-variant="mini" data-video-poster-alt="${escapeHtml(name)}"><div class="album-thumb-mini" style="display:flex;align-items:center;justify-content:center;background:#1e293b;color:#fff;font-size:10px;">▶ ${escapeHtml(ext)}</div></div>`;
          } else {
            const fb = getAlbumThumbFallbackUrl(slot, item);
            const fbAttr = fb ? ` data-fallback-src="${escapeHtml(fb)}"` : '';
            thumbHtml = `<img class="album-thumb-mini album-media-img" src="${escapeHtml(getAlbumThumbUrl(slot, item, 120))}"${fbAttr} loading="lazy" decoding="async" onload="this.classList.add('loaded')" onerror="handleAlbumThumbError(this)" alt="${escapeHtml(name)}" />`;
          }
          const isCloudItem = item.source === 'cloud' || isCloudAlbumSlot(slot);
          return `
            <tr ${isCloudItem ? 'draggable="false"' : `draggable="true" onmousedown="prefetchAlbumDragIdx(${idx})" ondragstart="onAlbumItemDragStart(event, ${idx})" style="cursor:grab;"`}>
              <td class="fm-check-col"><input type="checkbox" ${checked ? 'checked' : ''} onchange="toggleAlbumSelectIdx(${idx}, this.checked)" /></td>
              <td><div class="row" style="gap:10px; align-items:center; flex-wrap:nowrap; cursor:pointer;" onclick="openAlbumLightbox(${idx})">
                ${thumbHtml}
                <span style="min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(name)}</span>
              </div></td>
              <td>${escapeHtml(formatAlbumBucketLabel(getAlbumBucket(item)))}</td>
              <td>${escapeHtml(specParts.join(' · '))}</td>
              <td>${escapeHtml(ts ? new Date(ts).toLocaleString() : '-')}</td>
              <td class="fm-actions-col"><div class="row fm-actions-row">
                <button class="sm" type="button" onclick="openAlbumLightbox(${idx})">预览</button>
                <button class="sm" type="button" onclick="albumOpenNativeByIdx(${idx})">打开</button>
                <button class="sm primary" type="button" onclick="albumDownloadSingleIdx(${idx})">下载</button>
                <button class="sm danger" type="button" onclick="albumDeleteSingleIdx(${idx})">删除</button>
              </div></td>
            </tr>
          `;
        }).join('');
        observeAlbumVideoPosters(tbody);
        return;
      }

      if (gridEl) {
        const enterCls = animate ? ' album-enter' : '';
        gridEl.innerHTML = visibleItems.map((item, idx) => {
          const p = getAlbumItemPath(item);
          const name = item.fileName || item.name || p.split('/').pop() || '媒体';
          const isVideo = isAlbumVideoItem(item);
          const ext = (name.split('.').pop() || 'MP4').slice(0, 4);
          const checked = state.album.selectedPaths.has(p);
          const badgeTxt = isVideo && item.duration
            ? formatAudioDurationMs(item.duration)
            : formatAlbumBucketLabel(getAlbumBucket(item));
          let mediaHtml = '';
          if (isVideo) {
            const vKey = getAlbumVideoPosterKey(slot, p);
            const vUrl = getAlbumVideoInlineUrl(slot, item);
            const cachedPoster = _albumVideoPosterCache.get(vKey) || '';
            mediaHtml = cachedPoster
              ? `<div class="album-video-poster-slot" data-video-poster-key="${escapeHtml(vKey)}" data-video-poster-variant="card" data-video-poster-alt="${escapeHtml(name)}"><img class="album-media-img loaded" src="${cachedPoster}" alt="${escapeHtml(name)}" /><span class="album-play">▶</span></div>`
              : `<div class="album-video-poster-slot" data-video-poster-key="${escapeHtml(vKey)}" data-video-poster-slot="${escapeHtml(slot)}" data-video-poster-path="${escapeHtml(p)}" data-video-poster-url="${escapeHtml(vUrl)}" data-video-poster-w="320" data-video-poster-variant="card" data-video-poster-alt="${escapeHtml(name)}"><div class="album-video-tile"><div class="v-play">▶</div><div class="v-ext">${escapeHtml(ext)}</div></div></div>`;
          } else {
            const fb = getAlbumThumbFallbackUrl(slot, item);
            const fbAttr = fb ? ` data-fallback-src="${escapeHtml(fb)}"` : '';
            mediaHtml = `<img class="album-media-img" src="${escapeHtml(getAlbumThumbUrl(slot, item, 320))}"${fbAttr} loading="lazy" decoding="async" onload="this.classList.add('loaded')" onerror="handleAlbumThumbError(this)" alt="${escapeHtml(name)}" />`;
          }
          const isCloudItem = item.source === 'cloud' || isCloudAlbumSlot(slot);
          return `
            <div class="album-card${enterCls} ${checked ? 'selected' : ''}" style="--stagger-i:${idx % 18};" ${isCloudItem ? 'draggable="false"' : `draggable="true" onmousedown="prefetchAlbumDragIdx(${idx})" ondragstart="onAlbumItemDragStart(event, ${idx})"`} onclick="openAlbumLightbox(${idx})" title="${escapeHtml(name)}">
              <input type="checkbox" class="album-check" ${checked ? 'checked' : ''} onclick="event.stopPropagation();" onchange="toggleAlbumSelectIdx(${idx}, this.checked)" />
              <span class="album-badge">${escapeHtml(badgeTxt)}</span>
              ${mediaHtml}
              <div class="album-meta">${escapeHtml(name)}</div>
            </div>
          `;
        }).join('');
        observeAlbumVideoPosters(gridEl);
      }
    }

    function toggleAlbumSelectIdx(idx, checked) {
      const item = (state.album.displayItems || [])[idx];
      if (!item) return;
      const p = getAlbumItemPath(item);
      if (!p) return;
      if (checked) state.album.selectedPaths.add(p);
      else state.album.selectedPaths.delete(p);
      updateAlbumActionButtons();
      renderAlbumItems({ animate: false });
    }

    function toggleAlbumSelectAll(checked) {
      const list = state.album.displayItems || [];
      if (checked) {
        for (const it of list) {
          const p = getAlbumItemPath(it);
          if (p) state.album.selectedPaths.add(p);
        }
      } else {
        for (const it of list) {
          state.album.selectedPaths.delete(getAlbumItemPath(it));
        }
      }
      renderAlbumItems({ animate: false });
    }

    async function albumDownloadSingleIdx(idx) {
      if (isDemoMode()) {
        showToast('演示模式：模拟媒体不支持真实下载', '', null, 'warn');
        return;
      }
      const item = (state.album.displayItems || [])[idx];
      const slot = getAlbumTargetSlot();
      if (!item || !slot) return;
      const p = getAlbumItemPath(item);
      const name = item.fileName || item.name || p.split('/').pop() || 'media';
      const isCloud = item.source === 'cloud' || isCloudAlbumSlot(slot);
      const sizeNum = Number(item.fileSize || item.size || 0) || 0;
      if (!(await confirmLargeFileTransfer({ direction: 'receive', targetLabel: isCloud ? 'vivo 云相册' : slotName(slot), items: [{ name, size: sizeNum }] }))) return;
      const a = document.createElement('a');
      a.href = isCloud && item.metaId
        ? `/api/album/cloud/file?metaId=${encodeURIComponent(item.metaId)}&name=${encodeURIComponent(name)}`
        : `/api/fm/download?slot=${encodeURIComponent(slot)}&path=${encodeURIComponent(p)}`;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }

    async function albumDeleteSingleIdx(idx) {
      const item = (state.album.displayItems || [])[idx];
      const slot = getAlbumTargetSlot();
      if (!item || !slot) return;
      const p = getAlbumItemPath(item);
      const name = item.fileName || item.name || p.split('/').pop() || '媒体';
      const isCloud = item.source === 'cloud' || isCloudAlbumSlot(slot);
      if (!confirm(`确认从${isCloud ? ' vivo 云相册' : '设备'}删除「${name}」？`)) return;
      if (isDemoMode()) {
        state.album.items = state.album.items.filter((x) => getAlbumItemPath(x) !== p);
        state.album.selectedPaths.delete(p);
        renderAlbumItems({ animate: false });
        showToast('演示模式：已从模拟相册移除', '', null, 'success');
        return;
      }
      try {
        if (isCloud && item.metaId) {
          await api('/api/album/cloud/delete', 'POST', { items: [{ metaId: item.metaId, version: item.version }] });
        } else {
          await api('/api/fm/delete', 'POST', { slot, paths: [p] });
        }
        state.album.items = state.album.items.filter((x) => getAlbumItemPath(x) !== p);
        state.album.selectedPaths.delete(p);
        renderAlbumItems({ animate: false });
        showToast('已删除', '', null, 'success');
      } catch (err) {
        showToast(`删除失败: ${err.message}`);
      }
    }

    async function albumBatchDownloadZip() {
      if (isDemoMode()) {
        showToast('演示模式：模拟媒体不支持打包下载', '', null, 'warn');
        return;
      }
      const slot = getAlbumTargetSlot();
      const paths = Array.from(state.album.selectedPaths);
      if (!slot || !paths.length) return;
      const items = paths.map((p) => {
        const hit = (state.album.items || []).find((x) => getAlbumItemPath(x) === p);
        return { name: (hit && (hit.fileName || hit.name)) || p.split('/').pop() || 'media', size: Number(hit && (hit.fileSize || hit.size)) || 0 };
      });
      if (!(await confirmLargeFileTransfer({ direction: 'receive', targetLabel: slotName(slot), items }))) return;
      try {
        const res = await fetch('/api/fm/download-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slot, paths }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || `HTTP ${res.status}`);
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `album-${Date.now()}.zip`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      } catch (err) {
        showToast(`打包下载失败: ${err.message}`);
      }
    }

    async function albumBatchSaveToPc(explicitPaths = null) {
      if (isDemoMode()) {
        showToast('演示模式：模拟媒体不支持保存到电脑', '', null, 'warn');
        return;
      }
      const slot = getAlbumTargetSlot();
      const paths = Array.isArray(explicitPaths) ? explicitPaths : Array.from(state.album.selectedPaths);
      if (!slot || !paths.length) return;
      const isCloud = isCloudAlbumSlot(slot);
      const items = paths.map((p) => {
        const hit = (state.album.items || []).find((x) => getAlbumItemPath(x) === p);
        return { name: (hit && (hit.fileName || hit.name)) || p.split('/').pop() || 'media', size: Number(hit && (hit.fileSize || hit.size)) || 0 };
      });
      if (!(await confirmLargeFileTransfer({ direction: 'receive', targetLabel: isCloud ? 'vivo 云相册' : slotName(slot), items }))) return;
      try {
        if (isCloud) {
          const metaIds = paths.map((p) => {
            const hit = (state.album.items || []).find((x) => getAlbumItemPath(x) === p);
            return (hit && hit.metaId) || p.replace(/^cloud:\/\//, '');
          }).filter(Boolean);
          const res = await api('/api/album/cloud/save-to-pc', 'POST', { metaIds });
          showToast(`已保存 ${metaIds.length} 项到 ${res.targetDir || res.saveDir || '电脑接收目录'}`, '', null, 'success');
          return;
        }
        const res = await api('/api/fm/save-to-pc', 'POST', { slot, paths });
        showToast(`已保存 ${paths.length} 项到 ${res.targetDir || res.saveDir || '电脑接收目录'}`, '', null, 'success');
      } catch (err) {
        showToast(`保存到电脑失败: ${err.message}`);
      }
    }

    async function albumBatchDelete() {
      const slot = getAlbumTargetSlot();
      const paths = Array.from(state.album.selectedPaths);
      if (!slot || !paths.length) return;
      const isCloud = isCloudAlbumSlot(slot);
      if (!confirm(`确认从${isCloud ? ' vivo 云相册' : '设备'}删除选中的 ${paths.length} 个媒体文件？`)) return;
      if (isDemoMode()) {
        const delSet = new Set(paths);
        state.album.items = state.album.items.filter((x) => !delSet.has(getAlbumItemPath(x)));
        state.album.selectedPaths.clear();
        renderAlbumItems({ animate: false });
        showToast(`演示模式：已移除 ${paths.length} 项模拟媒体`, '', null, 'success');
        return;
      }
      try {
        if (isCloud) {
          const items = paths.map((p) => {
            const hit = (state.album.items || []).find((x) => getAlbumItemPath(x) === p);
            return { metaId: (hit && hit.metaId) || p.replace(/^cloud:\/\//, ''), version: hit && hit.version };
          }).filter((x) => x.metaId);
          await api('/api/album/cloud/delete', 'POST', { items });
        } else {
          await api('/api/fm/delete', 'POST', { slot, paths });
        }
        const delSet = new Set(paths);
        state.album.items = state.album.items.filter((x) => !delSet.has(getAlbumItemPath(x)));
        state.album.selectedPaths.clear();
        renderAlbumItems({ animate: false });
        showToast(`已删除 ${paths.length} 项`, '', null, 'success');
      } catch (err) {
        showToast(`批量删除失败: ${err.message}`);
      }
    }

    function triggerAlbumUpload() {
      if (isDemoMode()) {
        showToast('演示模式：模拟相册不支持真实上传', '', null, 'warn');
        return;
      }
      const inp = document.getElementById('albumFileInput');
      if (inp) inp.click();
    }

    async function handleAlbumFileSelected(input) {
      const files = Array.from((input && input.files) || []);
      const slot = getAlbumTargetSlot();
      if (!files.length || !slot) return;
      if (!(await confirmLargeFileTransfer({ direction: 'send', targetLabel: slotName(slot), items: files.map((f) => ({ name: f.name, size: f.size || 0 })) }))) {
        if (input) input.value = '';
        return;
      }
      const btn = document.getElementById('btnAlbumUpload');
      if (btn) { btn.disabled = true; btn.textContent = '上传中...'; }
      try {
        const localPaths = [];
        if (window.vivoFiles && typeof window.vivoFiles.getPathForFile === 'function') {
          for (const f of files) {
            const p = window.vivoFiles.getPathForFile(f);
            if (p) localPaths.push(p);
          }
        }
        if (localPaths.length === files.length && localPaths.length > 0) {
          await api('/api/fm/drop-send', 'POST', { slot, targetDir: '/Download/vivo办公套件', paths: localPaths });
        } else {
          for (const file of files) {
            const res = await fetch(
              `/api/fm/upload?slot=${encodeURIComponent(slot)}&targetDir=${encodeURIComponent('/Download/vivo办公套件')}&fileName=${encodeURIComponent(file.name)}`,
              { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file }
            );
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
          }
        }
        showToast(`已上传 ${files.length} 个媒体文件到 /Download/vivo办公套件`, '', null, 'success');
        await loadAlbumMedia({ silent: true });
      } catch (err) {
        showToast(`上传失败: ${err.message}`);
      } finally {
        if (input) input.value = '';
        if (btn) { btn.disabled = !getAlbumTargetSlot(); btn.textContent = '上传'; }
      }
    }

    function openAlbumLightbox(idx) {
      const list = state.album.displayItems || [];
      if (!list.length || idx < 0 || idx >= list.length) return;
      state.album.lightboxIdx = idx;
      const item = list[idx];
      const slot = getAlbumTargetSlot();
      const fullPath = getAlbumItemPath(item);
      const isCloud = item.source === 'cloud' || isCloudAlbumSlot(slot);
      const inlineUrl = isCloud && item.metaId
        ? `/api/album/cloud/file?metaId=${encodeURIComponent(item.metaId)}&inline=1&name=${encodeURIComponent(item.fileName || item.name || item.metaId)}`
        : `/api/fm/download?slot=${encodeURIComponent(slot)}&path=${encodeURIComponent(fullPath)}&inline=1`;
      const isVideo = isAlbumVideoItem(item);

      const modal = document.getElementById('albumMediaLightbox');
      const img = document.getElementById('albumLightboxImg');
      const vid = document.getElementById('albumLightboxVideo');
      const titleEl = document.getElementById('albumLightboxTitle');
      const metaEl = document.getElementById('albumLightboxMeta');
      const countEl = document.getElementById('albumLightboxCount');
      if (!modal || !img || !vid) return;

      if (titleEl) titleEl.textContent = item.fileName || item.name || '媒体预览';
      const metaParts = [formatAlbumBucketLabel(getAlbumBucket(item))];
      if (item.width && item.height) metaParts.push(`${item.width}×${item.height}`);
      if (isVideo && item.duration) metaParts.push(formatAudioDurationMs(item.duration));
      if (item.fileSize || item.size) metaParts.push(formatBytes(item.fileSize || item.size));
      if (item.date) metaParts.push(new Date(Number(item.date)).toLocaleString());
      if (item._demoThumbUrl && isVideo) metaParts.push('演示视频封面预览');
      if (metaEl) metaEl.textContent = metaParts.join(' · ');
      if (countEl) countEl.textContent = `${idx + 1} / ${list.length}`;

      if (item._demoThumbUrl) {
        vid.pause();
        vid.style.display = 'none';
        vid.removeAttribute('src');
        img.style.display = 'block';
        img.src = item._demoThumbUrl;
      } else if (isVideo) {
        img.style.display = 'none';
        img.removeAttribute('src');
        vid.style.display = 'block';
        vid.src = inlineUrl;
        vid.play().catch(() => {});
      } else {
        vid.pause();
        vid.style.display = 'none';
        vid.removeAttribute('src');
        img.style.display = 'block';
        img.src = inlineUrl;
      }
      modal.classList.add('open');
    }

    function closeAlbumLightbox() {
      const modal = document.getElementById('albumMediaLightbox');
      const vid = document.getElementById('albumLightboxVideo');
      if (vid) { vid.pause(); vid.removeAttribute('src'); }
      if (modal) modal.classList.remove('open');
      state.album.lightboxIdx = -1;
    }

    function stepAlbumLightbox(delta) {
      const list = state.album.displayItems || [];
      if (!list.length || state.album.lightboxIdx < 0) return;
      const next = (state.album.lightboxIdx + delta + list.length) % list.length;
      openAlbumLightbox(next);
    }

    function albumOpenNativeByIdx(idx) {
      if (isDemoMode()) {
        showToast('演示模式：模拟媒体不支持外部打开', '', null, 'warn');
        return;
      }
      const item = (state.album.displayItems || [])[idx];
      const slot = getAlbumTargetSlot();
      if (!item || !slot) return;
      if (item.source === 'cloud' || isCloudAlbumSlot(slot)) {
        openAlbumLightbox(idx);
        return;
      }
      const p = getAlbumItemPath(item);
      const name = item.fileName || item.name || p.split('/').pop() || '';
      openRemoteFileNative(slot, p, name);
    }

    function openCurrentAlbumLightboxNative() {
      if (state.album.lightboxIdx >= 0) albumOpenNativeByIdx(state.album.lightboxIdx);
    }

    function downloadCurrentAlbumLightbox() {
      if (state.album.lightboxIdx >= 0) albumDownloadSingleIdx(state.album.lightboxIdx);
    }

    function saveCurrentAlbumLightboxToPc() {
      const item = (state.album.displayItems || [])[state.album.lightboxIdx];
      if (item) albumBatchSaveToPc([getAlbumItemPath(item)]);
    }

    async function deleteCurrentAlbumLightbox() {
      const idx = state.album.lightboxIdx;
      if (idx < 0) return;
      closeAlbumLightbox();
      await albumDeleteSingleIdx(idx);
    }

    document.addEventListener('keydown', (ev) => {
      const modal = document.getElementById('albumMediaLightbox');
      if (!modal || !modal.classList.contains('open')) return;
      if (ev.key === 'Escape') closeAlbumLightbox();
      else if (ev.key === 'ArrowLeft') stepAlbumLightbox(-1);
      else if (ev.key === 'ArrowRight') stepAlbumLightbox(1);
    });

    /* ===== 拖拽任意文件到设备 /Download/vivo办公套件 与悬浮传输队列 ===== */
    state.transfers = [];
    let pendingDropTargetSlot = 'phone';

    function upsertTransferTask(task) {
      if (!task || !task.id) return;
      const idx = state.transfers.findIndex((t) => t.id === task.id);
      if (idx >= 0) state.transfers[idx] = { ...state.transfers[idx], ...task };
      else state.transfers.unshift(task);
      if (state.transfers.length > 20) state.transfers.length = 20;
      renderTransferDock();
    }

    function renderTransferDock() {
      const dock = document.getElementById('transferDock');
      const listEl = document.getElementById('transferDockList');
      if (!dock || !listEl) return;
      if (!state.transfers.length) {
        dock.classList.remove('open');
        listEl.innerHTML = '';
        return;
      }
      dock.classList.add('open');
      listEl.innerHTML = state.transfers.map((t) => {
        const pct = Math.max(0, Math.min(100, Number(t.percent) || 0));
        const speed = t.speedBps > 0 ? (t.speedBps >= 1048576 ? `${(t.speedBps / 1048576).toFixed(1)} MB/s` : `${Math.round(t.speedBps / 1024)} KB/s`) : '';
        const isRecv = t.direction === 'receive';
        const statusTag = t.status === 'completed'
          ? '<span class="tag ok">已完成</span>'
          : t.status === 'error'
            ? `<span class="tag err" title="${escapeHtml(t.error || '')}">失败</span>`
            : `<span class="tag warn">${isRecv ? '接收 ' : ''}${pct}% ${escapeHtml(speed)}</span>`;
        const title = t.fileCount > 1 ? `${t.fileName} 等 ${t.fileCount} 项` : t.fileName;
        const devLabel = isDemoMode() ? slotName(t.slot) : (t.deviceName || slotName(t.slot));
        const dirText = isRecv
          ? `${formatBytes(t.sentBytes || 0)} / ${formatBytes(t.totalBytes || 0)} ← ${devLabel}${t.targetDir ? ` · ${t.targetDir}` : ''}`
          : `${formatBytes(t.sentBytes || 0)} / ${formatBytes(t.totalBytes || 0)} → ${devLabel}${t.targetDir ? ` (${t.targetDir})` : ''}`;
        return `
          <div class="transfer-item">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
              <span style="font-weight:600; font-size:12px; min-width:0; flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${escapeHtml(title)}">${escapeHtml(title)}</span>
              ${statusTag}
            </div>
            <div style="font-size:11px; color:var(--md-on-surface-var); margin-top:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${escapeHtml(dirText)}">${escapeHtml(dirText)}</div>
            ${t.error ? `<div style="font-size:11px; color:var(--md-err); margin-top:2px;">${escapeHtml(t.error)}</div>` : ''}
            <div class="transfer-bar ${t.status === 'completed' ? 'ok' : t.status === 'error' ? 'err' : ''}"><i style="width:${pct}%;"></i></div>
          </div>
        `;
      }).join('');
    }

    function clearFinishedTransfers() {
      state.transfers = state.transfers.filter((t) => t.status === 'uploading' || t.status === 'downloading');
      renderTransferDock();
    }

    function resolveDropSlot(attrVal) {
      if (!attrVal || attrVal === 'active' || attrVal === 'fm-current') {
        return (state.connections && state.connections.activeSlot) || 'phone';
      }
      return attrVal;
    }

    function resolveDropTargetDir(rawAttr) {
      if (rawAttr === 'fm-current' && state.fm && state.fm.type === 'REQUEST_POSTS_FILELIST') {
        return (document.getElementById('fmPathInput')?.value || '/').trim() || '/';
      }
      return '/Download/vivo办公套件';
    }

    function triggerDropPicker(slot) {
      pendingDropTargetSlot = slot || 'active';
      const inp = document.getElementById('dropFileInput');
      if (inp) inp.click();
    }

    function handleDropPickerSelected(input) {
      const files = Array.from((input && input.files) || []);
      if (!files.length) return;
      sendFilesToDevice(pendingDropTargetSlot, files);
      input.value = '';
    }

    async function sendFilesToDevice(targetSlotAttr, fileList) {
      const files = Array.from(fileList || []);
      if (!files.length) return;
      const slot = resolveDropSlot(targetSlotAttr);
      const conn = state.connections && state.connections[slot];
      if (!conn || conn.status !== 'connected') {
        showToast(`${slotName(slot)}尚未连接，请先在连接中心完成连接`, '去连接', () => navTo('connect'));
        return;
      }
      if (!(await confirmLargeFileTransfer({ direction: 'send', targetLabel: slotName(slot), items: files.map((f) => ({ name: f.name, size: f.size || 0 })) }))) {
        return;
      }

      const targetDir = resolveDropTargetDir(targetSlotAttr);
      const localPaths = [];
      if (window.vivoFiles && typeof window.vivoFiles.getPathForFile === 'function') {
        for (const f of files) {
          const p = window.vivoFiles.getPathForFile(f);
          if (p) localPaths.push(p);
        }
      }

      if (localPaths.length === files.length && localPaths.length > 0) {
        try {
          const res = await api('/api/fm/drop-send', 'POST', { slot, targetDir, paths: localPaths });
          appendLog({ time: new Date().toISOString(), level: 'info', tag: 'SEND', message: `已发送到 ${slotName(slot)} ${res.targetDir || targetDir}: ${files.map((f) => f.name).join(', ')}` });
          if (currentPage === 'files' && state.connections.activeSlot === slot) {
            const matchHere = state.fm.type !== 'REQUEST_POSTS_FILELIST' || String(targetDir).replace(/\/+$/, '') === String(state.fm.path || '/').replace(/\/+$/, '');
            scheduleFmMutationRefresh({ slot, expectedNames: matchHere ? files.map((f) => f.name) : null });
          } else {
            state.fm.dirty = true;
          }
          return res;
        } catch (err) {
          appendLog({ time: new Date().toISOString(), level: 'error', tag: 'SEND', message: `发送失败: ${err.message}` });
          showToast(`发送失败: ${err.message}`);
          return;
        }
      }

      // 浏览器回退模式：XHR 流式上传并更新本地进度条
      for (const file of files) {
        const localId = `xhr_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
        upsertTransferTask({
          id: localId,
          slot,
          deviceName: slotName(slot),
          fileName: file.name,
          fileCount: 1,
          sentBytes: 0,
          totalBytes: file.size || 0,
          percent: 0,
          speedBps: 0,
          status: 'uploading',
          targetDir,
        });
        await new Promise((resolve) => {
          const xhr = new XMLHttpRequest();
          const startedAt = Date.now();
          xhr.open('POST', `/api/fm/drop-send?slot=${encodeURIComponent(slot)}&targetDir=${encodeURIComponent(targetDir)}&fileName=${encodeURIComponent(file.name)}`);
          xhr.setRequestHeader('Content-Type', 'application/octet-stream');
          xhr.upload.onprogress = (ev) => {
            if (!ev.lengthComputable) return;
            const elapsed = Math.max(0.1, (Date.now() - startedAt) / 1000);
            upsertTransferTask({
              id: localId,
              sentBytes: ev.loaded,
              totalBytes: ev.total,
              percent: Math.round((ev.loaded / ev.total) * 100),
              speedBps: Math.round(ev.loaded / elapsed),
            });
          };
          xhr.onload = () => {
            let ok = xhr.status >= 200 && xhr.status < 300;
            let errMsg = '';
            try {
              const j = JSON.parse(xhr.responseText || '{}');
              if (j.ok === false) { ok = false; errMsg = j.error || '发送失败'; }
            } catch (_) {}
            upsertTransferTask({
              id: localId,
              percent: ok ? 100 : 0,
              sentBytes: ok ? (file.size || 0) : 0,
              status: ok ? 'completed' : 'error',
              error: errMsg || (ok ? '' : `HTTP ${xhr.status}`),
            });
            resolve();
          };
          xhr.onerror = () => {
            upsertTransferTask({ id: localId, status: 'error', error: '网络错误' });
            resolve();
          };
          xhr.send(file);
        });
      }
      if (currentPage === 'files' && state.connections.activeSlot === slot) {
        const matchHere = state.fm.type !== 'REQUEST_POSTS_FILELIST' || String(targetDir).replace(/\/+$/, '') === String(state.fm.path || '/').replace(/\/+$/, '');
        scheduleFmMutationRefresh({ slot, expectedNames: matchHere ? files.map((f) => f.name) : null });
      } else {
        state.fm.dirty = true;
      }
    }

    (function initDragAndDrop() {
      let currentHover = null;
      const clearHover = () => {
        if (currentHover) { currentHover.classList.remove('drop-over'); currentHover = null; }
      };
      window.addEventListener('dragover', (e) => {
        if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
          e.preventDefault();
        }
      });
      window.addEventListener('drop', (e) => {
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
          e.preventDefault();
        }
      });
      document.addEventListener('dragover', (e) => {
        if (_internalDragOutActive) { clearHover(); return; }
        if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) { clearHover(); return; }
        const zone = e.target.closest && e.target.closest('[data-drop-slot]');
        if (!zone) { clearHover(); return; }
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        if (currentHover !== zone) {
          clearHover();
          currentHover = zone;
          zone.classList.add('drop-over');
        }
      });
      document.addEventListener('dragleave', (e) => {
        if (currentHover && (!e.relatedTarget || !currentHover.contains(e.relatedTarget))) {
          clearHover();
        }
      });
      document.addEventListener('drop', (e) => {
        if (_internalDragOutActive) { clearHover(); return; }
        const zone = e.target.closest && e.target.closest('[data-drop-slot]');
        clearHover();
        if (!zone) return;
        const files = e.dataTransfer && e.dataTransfer.files;
        if (!files || !files.length) return;
        e.preventDefault();
        sendFilesToDevice(zone.getAttribute('data-drop-slot'), files);
      });
    })();

